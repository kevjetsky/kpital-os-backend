// What the owner does from the app (and the MCP tools): find, list, label, move and delete work orders.
import { StickDriftWorkOrder } from "../../models/StickDriftWorkOrder.js";
import { toAccountObjectId } from "../../utils.js";
import { planTransition, STICK_DRIFT_STATUSES, StickDriftError } from "../statusMachine.js";
import { hasWorkingLabel, inboundLabelPdf, makeInboundLabel } from "./inboundLabel.js";
import { refundUnshippedReturnLabel } from "./returnLabel.js";
import { getWorkOrder, normalizeNumber, notFound } from "./shared.js";

const MAX_LIST = 200;

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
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
    { returnDocument: "after", runValidators: true }
  );
  if (!updated) {
    throw new StickDriftError("This work order was just changed. Reload and try again.", "conflict", 409);
  }
  return updated;
}

export async function addNote(accountId, workOrderNumber, text, { now = new Date() } = {}) {
  const updated = await StickDriftWorkOrder.findOneAndUpdate(
    { accountId, workOrderNumber: normalizeNumber(workOrderNumber) },
    { $push: { notes: { text, at: now } } },
    { returnDocument: "after", runValidators: true }
  );
  if (!updated) throw notFound();
  return updated;
}

// Permanent, from any status. The number is not reused (the counter only goes up) and the
// customer's label link stops working. A return label that never shipped is refunded.
export async function deleteWorkOrder(accountId, workOrderNumber) {
  const deleted = await StickDriftWorkOrder.findOneAndDelete({ accountId, workOrderNumber: normalizeNumber(workOrderNumber) });
  if (!deleted) throw notFound();
  return { deleted: true, workOrderNumber: deleted.workOrderNumber, labelsRefunded: await refundUnshippedReturnLabel(deleted) };
}

export async function setReturnTracking(accountId, workOrderNumber, returnTracking) {
  const updated = await StickDriftWorkOrder.findOneAndUpdate(
    { accountId, workOrderNumber: normalizeNumber(workOrderNumber) },
    { $set: { returnTracking } },
    { returnDocument: "after", runValidators: true }
  );
  if (!updated) throw notFound();
  return updated;
}
