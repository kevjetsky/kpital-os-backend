// Lookups and small rules every Stick Drift work order action shares.
import { StickDriftWorkOrder } from "../../models/StickDriftWorkOrder.js";
import { receivingAddress } from "../config.js";
import { StickDriftError } from "../statusMachine.js";

export function notFound() {
  return new StickDriftError("Work order not found.", "not_found", 404);
}

// Someone else changed the label between our read and our write (a double tap, or another tab).
export function labelChanged() {
  return new StickDriftError("This label was just changed. Reload and try again.", "conflict", 409);
}

// Work order numbers as stored: "wfsd-1001 " -> "WFSD-1001".
export function normalizeNumber(workOrderNumber) {
  return String(workOrderNumber || "").trim().toUpperCase();
}

// Matches the inbound label state a change started from, so two taps can't both apply it.
export function postageStatusIs(status) {
  return status === "none" ? { $in: ["none", null] } : status;
}

export function requireShop() {
  const shop = receivingAddress();
  if (!shop) throw new StickDriftError("Stick Drift is not configured (RECEIVING_ADDRESS).", "not_configured", 503);
  return shop;
}

export function labelRecord(label, now) {
  return { ...label, status: "ready", error: "", createdAt: now, refundStatus: "" };
}

// Keeps a refreshed Shippo link so the next download is one request.
export async function remember(workOrder, field, { pdf, labelUrl }) {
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

export async function getWorkOrder(accountId, workOrderNumber) {
  const workOrder = await StickDriftWorkOrder.findOne({ accountId, workOrderNumber: normalizeNumber(workOrderNumber) });
  if (!workOrder) throw notFound();
  return workOrder;
}
