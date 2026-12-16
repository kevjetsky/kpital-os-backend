// The prepaid label the customer ships the controller in with.
import { StickDriftWorkOrder } from "../../models/StickDriftWorkOrder.js";
import { postageMode } from "../config.js";
import { PostageError, buyInboundLabel, labelPdf } from "../postage.js";
import { StickDriftError } from "../statusMachine.js";
import { labelChanged, labelRecord, postageStatusIs, remember, requireShop } from "./shared.js";

const ADDRESS_REJECTED =
  "USPS can't make a label for that address. Check the street, city, state and ZIP, then try again.";

// Buys the inbound label onto `workOrder` (not saved). Address problems throw, so the customer can fix
// the form; anything else is recorded as a failed label that can be retried later.
export async function attachInboundLabel(workOrder, shop, now, { throwOnAddress }) {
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

// A label the order is using. A customer who switched to shipping it themselves isn't, even when
// Shippo wouldn't cancel the label. Its postage is the one that goes on the invoice.
export function hasWorkingLabel(workOrder) {
  return workOrder.postage?.status === "ready" && workOrder.shipping !== "self";
}

export async function makeInboundLabel(workOrder, { now, throwOnAddress }) {
  if (!postageMode()) throw new StickDriftError("Prepaid labels are off.", "postage_off", 409);
  if (workOrder.postage?.status === "ready") {
    // Switching back after Shippo wouldn't cancel the label: the same label still works.
    const updated = await StickDriftWorkOrder.findOneAndUpdate(
      { _id: workOrder._id, accountId: workOrder.accountId, shipping: "self", "postage.status": "ready" },
      { $set: { shipping: "prepaid" } },
      { returnDocument: "after" }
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
    { returnDocument: "after" }
  );
  if (!updated) throw labelChanged();
  return updated;
}

export async function inboundLabelPdf(workOrder) {
  if (workOrder.postage?.status !== "ready") throw new StickDriftError("This work order has no prepaid label.", "no_label", 404);
  return remember(workOrder, "postage", await labelPdf(workOrder.postage, { workOrderNumber: workOrder.workOrderNumber }));
}
