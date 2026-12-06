import "dotenv/config";
import express from "express";
import compression from "compression";
import cors from "cors";
import cookieParser from "cookie-parser";
import morgan from "morgan";
import helmet from "helmet";
import authRouter from "./routes/auth.js";
import entriesRouter from "./routes/entries.js";
import recurringRouter from "./routes/recurring.js";
import referenceOptionsRouter from "./routes/referenceOptions.js";
import inventoryRouter from "./routes/inventory.js";
import backupRouter from "./routes/backup.js";
import taxRouter from "./routes/tax.js";
import pushRouter from "./routes/push.js";
import notificationsRouter from "./routes/notifications.js";
import smsRouter from "./routes/sms.js";
import geoRouter from "./routes/geo.js";
import businessProfileRouter from "./routes/businessProfile.js";
import metaRouter from "./routes/meta.js";
import slotFinderRouter from "./routes/slotFinder.js";
import bookingsRouter from "./routes/bookings.js";
import publicBookingRouter from "./booking/routes.js";
import { publicStickDriftRouter, adminStickDriftRouter } from "./routes/stickDrift.js";
import { trustAppEngineProxy } from "./middleware/clientIp.js";

const DEFAULT_ALLOWED_ORIGINS = ["http://localhost:3000"];

function normalizeOrigin(value) {
  return String(value || "").trim().replace(/\/+$/, "");
}

function getAllowedOrigins() {
  const configuredOrigins = String(process.env.CLIENT_ORIGIN || "")
    .split(",")
    .map(normalizeOrigin)
    .filter(Boolean);

  const origins = configuredOrigins.length > 0 ? configuredOrigins : DEFAULT_ALLOWED_ORIGINS;
  return new Set(origins);
}

const allowedOrigins = getAllowedOrigins();

function isAllowedOrigin(origin) {
  const normalized = normalizeOrigin(origin);
  if (allowedOrigins.has(normalized)) {
    return true;
  }

  try {
    const url = new URL(normalized);
    return url.protocol === "https:" && url.hostname.endsWith(".kpital-os.pages.dev");
  } catch {
    return false;
  }
}

const app = express();

app.disable("x-powered-by");
// req.ip is the real client behind App Engine's proxy and load balancer (see clientIp.js).
app.set("trust proxy", trustAppEngineProxy);
// The dashboard pulls the full entry list on load; over cellular that response
// dominates load time, and JSON of this shape gzips to a fraction of its size.
// App Engine's Node runtime does not compress for us.
app.use(compression());
app.use(helmet());
// The app and the MCP server send customer details in request bodies (see
// queryFromBody.js), but an older client may still put them in a query string,
// so the access log keeps each parameter's name and never its value:
// "/api/geo/autocomplete?q=…".
export function loggedUrl(url) {
  const [path, query] = String(url || "").split("?");
  if (query === undefined) return path;
  const names = [...new URLSearchParams(query).keys()];
  return names.length ? `${path}?${names.map((name) => `${encodeURIComponent(name)}=…`).join("&")}` : path;
}
morgan.token("url", (req) => loggedUrl(req.originalUrl || req.url));
app.use(morgan("combined"));
// The We-Fix-Consoles booking page calls this from its own origin, so it has
// its own CORS (website origins, no cookies) and comes before the app's.
app.use("/api/public/booking", publicBookingRouter);
// Same for the We Fix Stick Drift site (SITE_URL): its router has its own CORS, body limit and rate limit.
app.use("/api/public/stick-drift", publicStickDriftRouter);
app.use(
  cors({
    origin(origin, callback) {
      if (!origin) {
        callback(null, true);
        return;
      }

      callback(null, isAllowedOrigin(origin));
    },
    credentials: true
  })
);
app.use((req, res, next) => {
  const origin = req.headers.origin;
  const unsafe = !["GET", "HEAD", "OPTIONS"].includes(req.method);
  if (unsafe && origin && !isAllowedOrigin(origin)) {
    return res.status(403).json({ message: "Request origin is not allowed." });
  }
  return next();
});
app.use(express.json({ limit: "256kb" }));
app.use(cookieParser());

app.get("/api/health", (_, res) => res.json({ ok: true }));
app.use("/api/meta", metaRouter);
app.use("/api/auth", authRouter);
app.use("/api/entries", entriesRouter);
app.use("/api/recurring", recurringRouter);
app.use("/api/reference-options", referenceOptionsRouter);
app.use("/api/inventory", inventoryRouter);
app.use("/api/backup", backupRouter);
app.use("/api/tax", taxRouter);
app.use("/api/push", pushRouter);
app.use("/api/notifications", notificationsRouter);
app.use("/api/sms", smsRouter);
app.use("/api/geo", geoRouter);
app.use("/api/business-profile", businessProfileRouter);
app.use("/api/slot-finder", slotFinderRouter);
app.use("/api/bookings", bookingsRouter);
app.use("/api/stick-drift", adminStickDriftRouter);

if (process.env.SENTRY_DSN) {
  const Sentry = await import("@sentry/node");
  Sentry.setupExpressErrorHandler(app);
}

app.use((_req, res) => {
  res.status(404).json({ message: "Not found." });
});

app.use((error, _req, res, next) => {
  if (res.headersSent) {
    return next(error);
  }

  console.error(error);

  if (error?.code === 11000) {
    return res.status(409).json({ message: "Duplicate value." });
  }

  if (error?.name === "CastError") {
    return res.status(400).json({ message: "Invalid id." });
  }

  const status = Number.isInteger(error?.status) ? error.status : 500;
  const message = status === 500 ? "Internal server error." : error.message;
  return res.status(status).json({ message });
});

export default app;
