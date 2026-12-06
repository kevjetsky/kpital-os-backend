// Stick Drift work order workflow. The routes (and through them the MCP tools) all call into here.
// Nothing in this module touches entries, inventory, tax or reports: "Log record" (record.js) does,
// when the owner taps it.
import crypto from "node:crypto";
import { StickDriftWorkOrder, nextWorkOrderNumber } from "../models/StickDriftWorkOrder.js";
import { postageMode, priceCents, receivingAddress, stickDriftAccountId } from "./config.js";
import {
  PostageError,
  boxSizeText,
  buyInboundLabel,
  buyReturnLabel,
  labelPdf,
  parcelFor,
  quoteReturnLabel,
  refundLabel,
} from "./postage.js";
import { planTransition, STICK_DRIFT_STATUSES, StickDriftError } from "./statusMachine.js";
import { sendToAccount } from "../services/notificationService.js";
import { toAccountObjectId } from "../utils.js";

const MAX_LIST = 200;

function notFound() {
  return new StickDriftError("Work order not found.", "not_found", 404);
}

// Someone else changed the label between our read and our write (a double tap, or another tab).
function labelChanged() {
  return new StickDriftError("This label was just changed. Reload and try again.", "conflict", 409);
}

// Work order numbers as stored: "wfsd-1001 " -> "WFSD-1001".
function normalizeNumber(workOrderNumber) {
  return String(workOrderNumber || "").trim().toUpperCase();
}

// Matches the inbound label state a change started from, so two taps can't both apply it.
function postageStatusIs(status) {
  return status === "none" ? { $in: ["none", null] } : status;
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function requireShop() {
  const shop = receivingAddress();
  if (!shop) throw new StickDriftError("Stick Drift is not configured (RECEIVING_ADDRESS).", "not_configured", 503);
  return shop;
}

function labelRecord(label, now) {
  return { ...label, status: "ready", error: "", createdAt: now, refundStatus: "" };
}

const ADDRESS_REJECTED =
  "USPS can't make a label for that address. Check the street, city, state and ZIP, then try again.";

// Buys the inbound label onto `workOrder` (not saved). Address problems throw, so the customer can fix
// the form; anything else is recorded as a failed label that can be retried later.
async function attachInboundLabel(workOrder, shop, now, { throwOnAddress }) {
  try {
    workOrder.postage = labelRecord(await buyInboundLabel(workOrder, shop), now);
  } catch (err) {
    if (!(err instanceof PostageError)) throw err;
    if (err.kind === "address" && throwOnAddress) {
      throw new StickDriftError(ADDRESS_REJECTED, "address_rejected", 422);
    }
    console.error(JSON.stringify({ event: "stick_drift_label_failed", workOrderNumber: workOrder.workOrderNumber, error: err.message }));
    workOrder.postage = { status: "failed", error: err.message.slice(0, 300), createdAt: now };
  }
}

// A push to the owner's phone for each new order. Best effort: never fails the order.
async function notifyNewOrder(workOrder) {
  try {
    const { controller, returnAddress, postage } = workOrder;
    const label =
      workOrder.shipping === "self" ? " · ships it themselves" : postage?.status === "failed" ? " · label failed, tap to retry" : "";
    await sendToAccount(workOrder.accountId, {
      title: `New Stick Drift order ${workOrder.workOrderNumber}`,
      body: `${controller.quantity} x ${controller.model} · ${returnAddress.city}, ${returnAddress.state}${label}`,
      url: "/?section=stickDrift",
      tag: `stick-drift-${workOrder.workOrderNumber}`,
    });
  } catch (err) {
    console.error("Stick Drift push failed:", err?.message || err);
  }
}

// ─── Website ────────────────────────────────────────────────────────────────

export async function createWorkOrder(input, { now = new Date() } = {}) {
  const shop = requireShop();
  const accountId = stickDriftAccountId();
  const workOrder = new StickDriftWorkOrder({
    accountId,
    workOrderNumber: await nextWorkOrderNumber(accountId),
    token: crypto.randomBytes(32).toString("base64url"),
    customer: input.customer,
    returnAddress: input.returnAddress,
    controller: input.controller,
    shipping: input.shipping === "self" ? "self" : "prepaid",
    priceCents: priceCents() * input.controller.quantity,
    status: "label_created",
    statusHistory: [{ from: null, to: "label_created", at: now, note: "" }],
  });
  if (postageMode() && workOrder.shipping === "prepaid") {
    await attachInboundLabel(workOrder, shop, now, { throwOnAddress: true });
  }
  await workOrder.save();
  await notifyNewOrder(workOrder);
  return workOrder;
}

// What the website and the app show about a label: never the Shippo link or ids.
function labelSummary(label, quantity) {
  const status = label?.status || "none";
  return {
    status,
    carrier: status === "ready" ? label.carrier : "",
    service: status === "ready" ? label.service : "",
    trackingNumber: status === "ready" ? label.trackingNumber : "",
    trackingUrl: status === "ready" ? label.trackingUrl : "",
    amountCents: status === "ready" ? label.amountCents : 0,
    test: Boolean(label?.test),
    boxSize: boxSizeText(parcelFor(quantity)),
  };
}

// Only what the shipping label page needs: no phone, email, notes or history.
export function labelView(workOrder) {
  return {
    workOrderNumber: workOrder.workOrderNumber,
    customerName: `${workOrder.customer.firstName} ${workOrder.customer.lastName}`,
    returnAddress: {
      street1: workOrder.returnAddress.street1,
      street2: workOrder.returnAddress.street2,
      city: workOrder.returnAddress.city,
      state: workOrder.returnAddress.state,
      zip: workOrder.returnAddress.zip,
    },
    model: workOrder.controller.model,
    quantity: workOrder.controller.quantity,
    priceCents: workOrder.priceCents,
    status: workOrder.status,
    createdAt: workOrder.createdAt,
    shipTo: publicShipTo(),
    shipping: workOrder.shipping || "prepaid",
    // Whether the page may offer a prepaid label at all (Shippo is set up).
    prepaidAvailable: Boolean(postageMode()),
    postage: labelSummary(workOrder.postage, workOrder.controller.quantity),
  };
}

// The receiving address as the label page prints it (no phone).
function publicShipTo() {
  const shop = receivingAddress();
  return shop ? { name: shop.name, street: shop.street, city: shop.city, state: shop.state, zip: shop.zip } : null;
}

// The customer asks for the prepaid label: again after Shippo failed, or instead of shipping it
// themselves. Only while the controller has not been sent and there is no working label.
export async function retryInboundLabelByToken(token, { now = new Date() } = {}) {
  const workOrder = await getWorkOrderByToken(token);
  if (workOrder.status !== "label_created" || hasWorkingLabel(workOrder)) {
    throw new StickDriftError("This label can't be made again.", "label_not_retryable", 409);
  }
  try {
    return await makeInboundLabel(workOrder, { now, throwOnAddress: true });
  } catch (err) {
    // The label page can't edit the address (an order shipped by the customer never had it checked).
    if (err?.code === "address_rejected") {
      throw new StickDriftError(
        "USPS can't make a label for the address on this order. Message us and we'll fix it, or ship it yourself with the address label.",
        "address_rejected",
        422
      );
    }
    throw err;
  }
}

// The customer would rather pay postage at the counter. An unused prepaid label is cancelled, so its
// postage leaves the invoice; if Shippo won't cancel it, it still costs nothing unless USPS scans it.
export async function selfShipByToken(token) {
  const workOrder = await getWorkOrderByToken(token);
  if (workOrder.status !== "label_created") {
    throw new StickDriftError("Your controller is already on its way, so this can't be changed.", "label_not_retryable", 409);
  }
  if (workOrder.shipping === "self") return workOrder;
  const before = workOrder.postage?.status || "none";
  const set = { shipping: "self", ...(await refundUnusedLabels(workOrder, { includeReturn: false })) };
  const updated = await StickDriftWorkOrder.findOneAndUpdate(
    {
      _id: workOrder._id,
      accountId: workOrder.accountId,
      status: "label_created",
      shipping: { $ne: "self" },
      "postage.status": postageStatusIs(before),
    },
    { $set: set },
    { new: true }
  );
  if (!updated) throw labelChanged();
  return updated;
}

// A label the order is using. A customer who switched to shipping it themselves isn't, even when
// Shippo wouldn't cancel the label. Its postage is the one that goes on the invoice.
export function hasWorkingLabel(workOrder) {
  return workOrder.postage?.status === "ready" && workOrder.shipping !== "self";
}

async function makeInboundLabel(workOrder, { now, throwOnAddress }) {
  if (!postageMode()) throw new StickDriftError("Prepaid labels are off.", "postage_off", 409);
  if (workOrder.postage?.status === "ready") {
    // Switching back after Shippo wouldn't cancel the label: the same label still works.
    const updated = await StickDriftWorkOrder.findOneAndUpdate(
      { _id: workOrder._id, accountId: workOrder.accountId, shipping: "self", "postage.status": "ready" },
      { $set: { shipping: "prepaid" } },
      { new: true }
    );
    if (!updated) throw labelChanged();
    return updated;
  }
  const before = workOrder.postage?.status || "none";
  await attachInboundLabel(workOrder, requireShop(), now, { throwOnAddress });
  // Conditional on the label state it started from, so two taps cannot buy two labels.
  const postage = workOrder.postage?.toObject ? workOrder.postage.toObject() : workOrder.postage;
  // Asking for a label (customer or owner) makes it a prepaid order, even if this attempt failed.
  const updated = await StickDriftWorkOrder.findOneAndUpdate(
    { _id: workOrder._id, accountId: workOrder.accountId, "postage.status": postageStatusIs(before) },
    { $set: { postage, shipping: "prepaid" } },
    { new: true }
  );
  if (!updated) throw labelChanged();
  return updated;
}

export async function inboundLabelPdfByToken(token) {
  const workOrder = await getWorkOrderByToken(token);
  return { pdf: await inboundLabelPdf(workOrder), workOrderNumber: workOrder.workOrderNumber };
}

async function inboundLabelPdf(workOrder) {
  if (workOrder.postage?.status !== "ready") throw new StickDriftError("This work order has no prepaid label.", "no_label", 404);
  return remember(workOrder, "postage", await labelPdf(workOrder.postage, { workOrderNumber: workOrder.workOrderNumber }));
}

// Keeps a refreshed Shippo link so the next download is one request.
async function remember(workOrder, field, { pdf, labelUrl }) {
  if (labelUrl && labelUrl !== workOrder[field].labelUrl) {
    await StickDriftWorkOrder.updateOne(
      { _id: workOrder._id, accountId: workOrder.accountId },
      { $set: { [`${field}.labelUrl`]: labelUrl } }
    );
  }
  return pdf;
}

export async function getWorkOrderByToken(token) {
  // 32 random bytes in base64url is 43 characters; anything else cannot be a real token.
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token)) throw notFound();
  const workOrder = await StickDriftWorkOrder.findOne({ token }).setOptions({ allowCrossAccount: true });
  if (!workOrder) throw notFound();
  return workOrder;
}

// ─── Owner ──────────────────────────────────────────────────────────────────

export async function getWorkOrder(accountId, workOrderNumber) {
  const workOrder = await StickDriftWorkOrder.findOne({ accountId, workOrderNumber: normalizeNumber(workOrderNumber) });
  if (!workOrder) throw notFound();
  return workOrder;
}

function searchFilter(search) {
  const terms = String(search || "").trim().split(/\s+/).filter(Boolean).slice(0, 5);
  return terms.map((term) => {
    const text = new RegExp(escapeRegex(term), "i");
    const or = [{ workOrderNumber: text }, { "customer.firstName": text }, { "customer.lastName": text }];
    // Phones are stored as +1XXXXXXXXXX, so match on digits however the search was typed.
    const digits = term.replace(/\D+/g, "");
    if (digits.length >= 3) or.push({ "customer.phone": new RegExp(escapeRegex(digits)) });
    return { $or: or };
  });
}

export async function listWorkOrders(accountId, { status, q, limit = 50 } = {}) {
  const filter = { accountId };
  const statuses = String(status || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (statuses.some((s) => !STICK_DRIFT_STATUSES.includes(s))) {
    throw new StickDriftError("Unknown status filter.", "invalid_status", 400);
  }
  if (statuses.length) filter.status = { $in: statuses };
  const terms = searchFilter(q);
  if (terms.length) filter.$and = terms;

  const [workOrders, grouped] = await Promise.all([
    StickDriftWorkOrder.find(filter).sort({ createdAt: -1 }).limit(Math.min(Number(limit) || 50, MAX_LIST)),
    StickDriftWorkOrder.aggregate([
      { $match: { accountId: toAccountObjectId(accountId) } },
      { $group: { _id: "$status", count: { $sum: 1 } } },
    ]),
  ]);

  // Counts cover every work order on the account, so the tabs stay stable while filtering.
  const counts = Object.fromEntries(STICK_DRIFT_STATUSES.map((s) => [s, 0]));
  for (const row of grouped) counts[row._id] = row.count;
  return { workOrders, counts };
}

// The owner makes (or remakes, after a failure) the inbound label, e.g. for an order that came in
// while Shippo was down or before prepaid labels were on.
export async function ownerMakeInboundLabel(accountId, workOrderNumber, { now = new Date() } = {}) {
  const workOrder = await getWorkOrder(accountId, workOrderNumber);
  if (workOrder.status !== "label_created" || hasWorkingLabel(workOrder)) {
    throw new StickDriftError("Only a work order waiting for the controller, with no working label, can get a new label.", "label_not_retryable", 409);
  }
  const updated = await makeInboundLabel(workOrder, { now, throwOnAddress: false });
  if (updated.postage.status !== "ready") {
    throw new StickDriftError(`Shippo couldn't make the label: ${updated.postage.error}`, "label_failed", 502);
  }
  return updated;
}

export async function ownerInboundLabelPdf(accountId, workOrderNumber) {
  return inboundLabelPdf(await getWorkOrder(accountId, workOrderNumber));
}

const RETURN_LABEL_STATUSES = ["repaired", "paid"];

function assertCanBuyReturn(workOrder) {
  if (!postageMode()) throw new StickDriftError("Prepaid labels are off.", "postage_off", 409);
  if (!RETURN_LABEL_STATUSES.includes(workOrder.status)) {
    throw new StickDriftError("Buy the return label once the controller is repaired.", "return_label_too_early", 409);
  }
  if (workOrder.returnPostage?.status === "ready") {
    throw new StickDriftError("A return label was already bought for this work order.", "return_label_exists", 409);
  }
}

function postageFailure(err) {
  if (!(err instanceof PostageError)) return err;
  return new StickDriftError(`Shippo couldn't make the label: ${err.message}`, "label_failed", 502);
}

export async function ownerQuoteReturnLabel(accountId, workOrderNumber) {
  const workOrder = await getWorkOrder(accountId, workOrderNumber);
  assertCanBuyReturn(workOrder);
  try {
    return await quoteReturnLabel(workOrder, requireShop());
  } catch (err) {
    throw postageFailure(err);
  }
}

// Buys the label back to the customer (charged now) and saves its tracking as the return tracking.
const BUY_LOCK_MS = 2 * 60 * 1000;

export async function ownerBuyReturnLabel(accountId, workOrderNumber, { rateId } = {}, { now = new Date() } = {}) {
  const workOrder = await getWorkOrder(accountId, workOrderNumber);
  assertCanBuyReturn(workOrder);
  // Claim the purchase first so a double tap (or the app and the MCP at once) cannot buy two labels.
  const scope = { _id: workOrder._id, accountId: workOrder.accountId };
  const claimed = await StickDriftWorkOrder.findOneAndUpdate(
    {
      ...scope,
      "returnPostage.status": { $ne: "ready" },
      $or: [{ returnLabelBuyingAt: null }, { returnLabelBuyingAt: { $lt: new Date(now.getTime() - BUY_LOCK_MS) } }],
    },
    { $set: { returnLabelBuyingAt: now } },
    { new: true }
  );
  if (!claimed) throw new StickDriftError("A return label is already being bought. Reload in a moment.", "conflict", 409);
  let label;
  try {
    label = await buyReturnLabel(workOrder, requireShop(), rateId);
  } catch (err) {
    await StickDriftWorkOrder.updateOne(scope, {
      $set: { "returnPostage.status": "failed", "returnPostage.error": String(err.message || err).slice(0, 300), returnLabelBuyingAt: null },
    });
    throw postageFailure(err);
  }
  return StickDriftWorkOrder.findOneAndUpdate(
    scope,
    {
      $set: {
        returnPostage: labelRecord(label, now),
        returnTracking: { carrier: label.carrier, number: label.trackingNumber },
        returnLabelBuyingAt: null,
      },
    },
    { new: true }
  );
}

export async function ownerReturnLabelPdf(accountId, workOrderNumber) {
  const workOrder = await getWorkOrder(accountId, workOrderNumber);
  if (workOrder.returnPostage?.status !== "ready") throw new StickDriftError("No return label was bought.", "no_label", 404);
  return remember(workOrder, "returnPostage", await labelPdf(workOrder.returnPostage, { workOrderNumber: workOrder.workOrderNumber }));
}

// Gives back labels that will not be used: the inbound one while the controller was never sent, and
// a return label that never shipped. Records the outcome on the work order; never throws.
async function refundUnusedLabels(workOrder, { includeReturn }) {
  const unused = [
    ["postage", workOrder.status === "label_created"],
    ["returnPostage", includeReturn && RETURN_LABEL_STATUSES.includes(workOrder.status)],
  ];
  const set = {};
  for (const [field, unshipped] of unused) {
    if (!unshipped || workOrder[field]?.status !== "ready") continue;
    const refundStatus = await refundLabel(workOrder[field].transactionId);
    set[`${field}.refundStatus`] = refundStatus;
    if (!refundStatus.startsWith("error")) set[`${field}.status`] = "refunded";
  }
  return set;
}

// The update is conditional on the status the rules were checked against, so two taps (or the
// dashboard and the MCP at once) cannot both apply a change from the same status.
export async function changeStatus(accountId, workOrderNumber, { status, note = "", returnTracking } = {}, { now = new Date() } = {}) {
  const workOrder = await getWorkOrder(accountId, workOrderNumber);
  const entry = planTransition(workOrder, status, { note, returnTracking, at: now });

  const set = { status: entry.to };
  if (returnTracking) set.returnTracking = returnTracking;
  const updated = await StickDriftWorkOrder.findOneAndUpdate(
    { accountId, workOrderNumber: workOrder.workOrderNumber, status: entry.from },
    { $set: set, $push: { statusHistory: entry } },
    { new: true, runValidators: true }
  );
  if (!updated) {
    throw new StickDriftError("This work order was just changed. Reload and try again.", "conflict", 409);
  }
  if (entry.to === "cancelled") {
    const refunds = await refundUnusedLabels(workOrder, { includeReturn: false });
    if (Object.keys(refunds).length) {
      return StickDriftWorkOrder.findOneAndUpdate({ _id: updated._id, accountId }, { $set: refunds }, { new: true });
    }
  }
  return updated;
}

export async function addNote(accountId, workOrderNumber, text, { now = new Date() } = {}) {
  const updated = await StickDriftWorkOrder.findOneAndUpdate(
    { accountId, workOrderNumber: normalizeNumber(workOrderNumber) },
    { $push: { notes: { text, at: now } } },
    { new: true, runValidators: true }
  );
  if (!updated) throw notFound();
  return updated;
}

// Permanent, from any status. The number is not reused (the counter only goes up) and the
// customer's label link stops working.
export async function deleteWorkOrder(accountId, workOrderNumber) {
  const deleted = await StickDriftWorkOrder.findOneAndDelete({ accountId, workOrderNumber: normalizeNumber(workOrderNumber) });
  if (!deleted) throw notFound();
  const refunds = await refundUnusedLabels(deleted, { includeReturn: true });
  return { deleted: true, workOrderNumber: deleted.workOrderNumber, labelsRefunded: Object.keys(refunds).some((k) => k.endsWith(".status")) };
}

export async function setReturnTracking(accountId, workOrderNumber, returnTracking) {
  const updated = await StickDriftWorkOrder.findOneAndUpdate(
    { accountId, workOrderNumber: normalizeNumber(workOrderNumber) },
    { $set: { returnTracking } },
    { new: true, runValidators: true }
  );
  if (!updated) throw notFound();
  return updated;
}
