import express, { Router } from "express";
import cors from "cors";
import { rateLimit, ipKeyGenerator } from "express-rate-limit";
import { z } from "zod";
import { requireAuth } from "../middleware/auth.js";
import { queryFromBody } from "../middleware/queryFromBody.js";
import { validate } from "../middleware/validate.js";
import { asyncHandler, toE164US } from "../utils.js";
import {
  CONTROLLER_MODELS,
  SHIPPING_CHOICES,
  MAX_QUANTITY,
  US_STATES,
  postageMode,
  priceCents,
  siteOrigin,
  stickDriftReadiness,
} from "../stickDrift/config.js";
import { STICK_DRIFT_STATUSES, StickDriftError } from "../stickDrift/statusMachine.js";
import { PostageError } from "../stickDrift/postage.js";
import * as stickDrift from "../stickDrift/service.js";
import { logRecord, recordPreview } from "../stickDrift/record.js";
import { suggestReturnAddresses } from "../stickDrift/addressSuggestions.js";
import { signLabelTicket } from "../stickDrift/workOrders/labelTicket.js";
import { verifyTurnstile } from "../booking/http/guards.js";

// ─── Shared ─────────────────────────────────────────────────────────────────

function handler(fn) {
  return asyncHandler(async (req, res) => {
    try {
      await fn(req, res);
    } catch (err) {
      if (err instanceof StickDriftError) {
        return res.status(err.status).json({ message: err.message, code: err.code });
      }
      if (err instanceof PostageError) {
        console.error(JSON.stringify({ event: "stick_drift_postage_error", path: req.path, error: err.message }));
        return res.status(502).json({ message: "Couldn't get the label from USPS right now. Try again in a minute.", code: "label_unavailable" });
      }
      throw err;
    }
  });
}

// Sends a label PDF inline, so a phone opens it in its viewer, ready to print or share.
function sendPdf(res, pdf, filename) {
  res.set("Content-Type", "application/pdf");
  res.set("Content-Disposition", `inline; filename="${filename}"`);
  res.set("Cache-Control", "private, no-store");
  // Helmet's page CSP has no business on a PDF and can upset built-in PDF viewers.
  res.removeHeader("Content-Security-Policy");
  res.send(pdf);
}

const returnTrackingSchema = z.object({
  carrier: z.string().trim().min(2, "Enter the carrier.").max(40),
  number: z.string().trim().min(4, "Enter the tracking number.").max(60),
});

const workOrderSchema = z.object({
  customer: z.object({
    firstName: z.string().trim().min(1, "Enter your first name.").max(50),
    lastName: z.string().trim().min(1, "Enter your last name.").max(50),
    phone: z.string().trim().max(30).transform((p, ctx) => {
      const e164 = toE164US(p);
      if (!e164) ctx.addIssue({ code: "custom", message: "Enter a valid US phone number." });
      return e164 || "";
    }),
    email: z.union([z.literal(""), z.string().trim().toLowerCase().email("Enter a valid email.").max(120)]).optional().default(""),
  }),
  returnAddress: z.object({
    street1: z.string().trim().min(3, "Enter your street address.").max(100),
    street2: z.string().trim().max(100).optional().default(""),
    city: z.string().trim().min(2, "Enter your city.").max(60),
    state: z.string().trim().toUpperCase().refine((s) => US_STATES.includes(s), "Choose a US state."),
    zip: z.string().trim().regex(/^\d{5}(-\d{4})?$/, "Enter a valid ZIP code."),
  }),
  controller: z.object({
    model: z.enum(CONTROLLER_MODELS, { message: "Choose a controller model." }),
    quantity: z.number({ message: "Choose how many controllers." }).int().min(1).max(MAX_QUANTITY),
  }),
  // Older site builds send no choice: they always offered the prepaid label.
  shipping: z.enum(SHIPPING_CHOICES, { message: "Choose how you'll ship it." }).optional().default("prepaid"),
  // Cloudflare Turnstile, checked when STICK_DRIFT_TURNSTILE_SECRET is set.
  turnstileToken: z.string().max(4096).optional(),
});

// ─── Public router: /api/public/stick-drift (website, no bearer token) ──────

export const publicStickDriftRouter = Router();

publicStickDriftRouter.use(
  cors({
    origin(origin, cb) {
      cb(null, Boolean(origin) && origin === siteOrigin());
    },
    methods: ["GET", "POST"],
    exposedHeaders: ["Content-Disposition"],
    allowedHeaders: ["Content-Type"],
  })
);
// CORS only stops a browser from reading the response; refuse cross-site writes outright.
publicStickDriftRouter.use((req, res, next) => {
  const origin = req.headers.origin;
  if (req.method === "POST" && origin && origin !== siteOrigin()) {
    return res.status(403).json({ message: "Request origin is not allowed." });
  }
  return next();
});

function limiter(limit) {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
    // req.ip is the real client (app.set("trust proxy", trustAppEngineProxy)).
    keyGenerator: (req) => ipKeyGenerator(req.ip || "unknown"),
    validate: { forwardedHeader: false },
    message: { message: "Too many requests. Please wait a few minutes and try again." },
  });
}

export const CREATE_LIMIT = 10;
export const READ_LIMIT = 60;
// Suggestions follow the customer's typing, a lookup every pause.
export const SUGGEST_LIMIT = 150;

publicStickDriftRouter.post(
  "/work-orders",
  limiter(CREATE_LIMIT),
  express.json({ limit: "10kb" }),
  validate(workOrderSchema),
  handler(async (req, res) => {
    // With a Turnstile secret configured, a bot cannot fill the order form in a
    // loop (each order notifies the owner's phone). Without one, orders are
    // taken as before, so the site and the API can be switched over in any order.
    const turnstileSecret = String(process.env.STICK_DRIFT_TURNSTILE_SECRET || "").trim();
    if (turnstileSecret && !(await verifyTurnstile(req.body.turnstileToken, req.ip, { turnstileSecret }))) {
      return res.status(403).json({ message: "Please confirm you're not a robot, then send it again.", code: "turnstile_failed" });
    }
    const workOrder = await stickDrift.createWorkOrder(req.body);
    res.status(201).json({ workOrderNumber: workOrder.workOrderNumber, token: workOrder.token });
  })
);

// ─── The label page, token in the body ──────────────────────────────────────
// The order token unlocks the customer's name and home address, so the
// current site sends it in POST bodies, never in a URL (URLs are kept in
// request logs). The label PDF opens from a 30-minute ticket instead
// (labelTicket.js). The token-in-path routes further down stay for older site
// builds and saved pages.

const tokenBody = [express.json({ limit: "1kb" }), validate(z.object({ token: z.string().max(100) }))];

function labelPage(workOrder) {
  const view = stickDrift.labelView(workOrder);
  if (view.postage?.status !== "ready" || view.shipping === "self") return view;
  return { ...view, labelPdfPath: `/public/stick-drift/label/pdf/${signLabelTicket(workOrder)}` };
}

publicStickDriftRouter.post("/label/view", limiter(READ_LIMIT), ...tokenBody, handler(async (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json(labelPage(await stickDrift.getWorkOrderByToken(req.body.token)));
}));

publicStickDriftRouter.post("/label/make", limiter(CREATE_LIMIT), ...tokenBody, handler(async (req, res) => {
  res.json(labelPage(await stickDrift.retryInboundLabelByToken(req.body.token)));
}));

publicStickDriftRouter.post("/label/self-ship", limiter(CREATE_LIMIT), ...tokenBody, handler(async (req, res) => {
  res.json(labelPage(await stickDrift.selfShipByToken(req.body.token)));
}));

publicStickDriftRouter.get("/label/pdf/:ticket", limiter(READ_LIMIT), handler(async (req, res) => {
  const { pdf, workOrderNumber } = await stickDrift.inboundLabelPdfByTicket(req.params.ticket);
  sendPdf(res, pdf, `usps-label-${workOrderNumber}.pdf`);
}));

// Older site builds: the token in the path.

publicStickDriftRouter.get("/work-orders/:token", limiter(READ_LIMIT), handler(async (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json(stickDrift.labelView(await stickDrift.getWorkOrderByToken(req.params.token)));
}));

// The prepaid USPS label, 4x6 PDF.
publicStickDriftRouter.get("/work-orders/:token/label.pdf", limiter(READ_LIMIT), handler(async (req, res) => {
  const { pdf, workOrderNumber } = await stickDrift.inboundLabelPdfByToken(req.params.token);
  sendPdf(res, pdf, `usps-label-${workOrderNumber}.pdf`);
}));

// Make the prepaid label: again after Shippo failed, or because the customer switched from shipping it
// themselves.
publicStickDriftRouter.post("/work-orders/:token/label", limiter(CREATE_LIMIT), handler(async (req, res) => {
  res.json(stickDrift.labelView(await stickDrift.retryInboundLabelByToken(req.params.token)));
}));

// The customer switches to shipping it themselves: an unused prepaid label is cancelled.
publicStickDriftRouter.post("/work-orders/:token/self-ship", limiter(CREATE_LIMIT), handler(async (req, res) => {
  res.json(stickDrift.labelView(await stickDrift.selfShipByToken(req.params.token)));
}));

// Return-address suggestions as the customer types (free lookups, nationwide).
publicStickDriftRouter.post(
  "/address-suggestions",
  limiter(SUGGEST_LIMIT),
  express.json({ limit: "2kb" }),
  validate(z.object({ q: z.string().max(200).optional().default("") })),
  handler(async (req, res) => {
    res.set("Cache-Control", "no-store");
    res.json(await suggestReturnAddresses(req.body.q));
  })
);

// ─── Admin router: /api/stick-drift (owner bearer auth) ─────────────────────

export const adminStickDriftRouter = Router();

adminStickDriftRouter.use(requireAuth);

adminStickDriftRouter.get("/config", handler(async (_req, res) => {
  res.json({ priceCents: priceCents(), siteUrl: siteOrigin(), postage: postageMode() || "off", readiness: stickDriftReadiness() });
}));

const listWorkOrders = handler(async (req, res) => {
  res.json(await stickDrift.listWorkOrders(req.accountId, req.query));
});
adminStickDriftRouter.get("/work-orders", listWorkOrders);
// The same list with the search (a customer's name or phone) in the body, out of URLs and Google's
// request log (see queryFromBody.js).
adminStickDriftRouter.post("/work-orders/query", queryFromBody, listWorkOrders);

adminStickDriftRouter.get("/work-orders/:workOrderNumber", handler(async (req, res) => {
  res.json(await stickDrift.getWorkOrder(req.accountId, req.params.workOrderNumber));
}));

adminStickDriftRouter.delete("/work-orders/:workOrderNumber", handler(async (req, res) => {
  res.json(await stickDrift.deleteWorkOrder(req.accountId, req.params.workOrderNumber));
}));

adminStickDriftRouter.post(
  "/work-orders/:workOrderNumber/status",
  validate(z.object({
    status: z.enum(STICK_DRIFT_STATUSES, { message: "Unknown status." }),
    note: z.string().trim().max(500).optional().default(""),
    returnTracking: returnTrackingSchema.optional(),
  })),
  handler(async (req, res) => {
    res.json(await stickDrift.changeStatus(req.accountId, req.params.workOrderNumber, req.body));
  })
);

adminStickDriftRouter.post(
  "/work-orders/:workOrderNumber/notes",
  validate(z.object({ text: z.string().trim().min(1, "Write a note first.").max(1000) })),
  handler(async (req, res) => {
    res.json(await stickDrift.addNote(req.accountId, req.params.workOrderNumber, req.body.text));
  })
);

// The inbound prepaid label: make it (after a failure, or for an order from before labels were on)
// and open it.
adminStickDriftRouter.post("/work-orders/:workOrderNumber/label", handler(async (req, res) => {
  res.json(await stickDrift.ownerMakeInboundLabel(req.accountId, req.params.workOrderNumber));
}));

adminStickDriftRouter.get("/work-orders/:workOrderNumber/label.pdf", handler(async (req, res) => {
  const pdf = await stickDrift.ownerInboundLabelPdf(req.accountId, req.params.workOrderNumber);
  sendPdf(res, pdf, `usps-label-${String(req.params.workOrderNumber).toUpperCase()}.pdf`);
}));

// The label back to the customer: see the price, then buy it (charged right away). Buying saves its
// tracking as the return tracking.
adminStickDriftRouter.post("/work-orders/:workOrderNumber/return-label/quote", handler(async (req, res) => {
  res.json(await stickDrift.ownerQuoteReturnLabel(req.accountId, req.params.workOrderNumber));
}));

adminStickDriftRouter.post(
  "/work-orders/:workOrderNumber/return-label",
  validate(z.object({ rateId: z.string().trim().max(64).optional().default("") })),
  handler(async (req, res) => {
    res.json(await stickDrift.ownerBuyReturnLabel(req.accountId, req.params.workOrderNumber, req.body));
  })
);

// "Log record": what it will save, then save it as a Repair record (once per order).
adminStickDriftRouter.get("/work-orders/:workOrderNumber/record", handler(async (req, res) => {
  res.json(await recordPreview(req.accountId, req.params.workOrderNumber));
}));

adminStickDriftRouter.post(
  "/work-orders/:workOrderNumber/record",
  validate(
    z.object({
      inventoryItemId: z.string().trim().regex(/^[a-f0-9]{24}$/i, "Choose a part from inventory.").nullable().optional().default(null),
      partsQuantity: z.number().int().min(1).max(500).optional(),
      paymentMethod: z.string().trim().max(30).optional().default(""),
    })
  ),
  handler(async (req, res) => {
    res.status(201).json(await logRecord(req.accountId, req.params.workOrderNumber, req.body));
  })
);

adminStickDriftRouter.get("/work-orders/:workOrderNumber/return-label.pdf", handler(async (req, res) => {
  const pdf = await stickDrift.ownerReturnLabelPdf(req.accountId, req.params.workOrderNumber);
  sendPdf(res, pdf, `usps-return-${String(req.params.workOrderNumber).toUpperCase()}.pdf`);
}));

adminStickDriftRouter.put(
  "/work-orders/:workOrderNumber/return-tracking",
  validate(returnTrackingSchema),
  handler(async (req, res) => {
    res.json(await stickDrift.setReturnTracking(req.accountId, req.params.workOrderNumber, req.body));
  })
);
