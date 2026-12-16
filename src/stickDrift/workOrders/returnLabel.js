// The label the repaired controller goes back to the customer with (bought, so charged now).
import { StickDriftWorkOrder } from "../../models/StickDriftWorkOrder.js";
import { postageMode } from "../config.js";
import { PostageError, buyReturnLabel, labelPdf, quoteReturnLabel, refundLabel } from "../postage.js";
import { StickDriftError } from "../statusMachine.js";
import { getWorkOrder, labelRecord, remember, requireShop } from "./shared.js";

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
    { returnDocument: "after" }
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
    { returnDocument: "after" }
  );
}

export async function ownerReturnLabelPdf(accountId, workOrderNumber) {
  const workOrder = await getWorkOrder(accountId, workOrderNumber);
  if (workOrder.returnPostage?.status !== "ready") throw new StickDriftError("No return label was bought.", "no_label", 404);
  return remember(workOrder, "returnPostage", await labelPdf(workOrder.returnPostage, { workOrderNumber: workOrder.workOrderNumber }));
}

// Asks for the money back on a return label (bought, so charged right away) that never shipped. The
// inbound label needs nothing: Shippo charges it only if USPS scans it. Never throws.
export async function refundUnshippedReturnLabel(workOrder) {
  if (workOrder.returnPostage?.status !== "ready" || !RETURN_LABEL_STATUSES.includes(workOrder.status)) return false;
  const refundStatus = await refundLabel(workOrder.returnPostage.transactionId);
  return !refundStatus.startsWith("error");
}
