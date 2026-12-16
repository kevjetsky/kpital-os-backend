// What the customer does from the website: place an order, then manage its label by token.
import crypto from "node:crypto";
import { StickDriftWorkOrder, nextWorkOrderNumber } from "../../models/StickDriftWorkOrder.js";
import { sendToAccount } from "../../services/notificationService.js";
import { postageMode, priceCents, stickDriftAccountId } from "../config.js";
import { StickDriftError } from "../statusMachine.js";
import { attachInboundLabel, hasWorkingLabel, inboundLabelPdf, makeInboundLabel } from "./inboundLabel.js";
import { verifyLabelTicket } from "./labelTicket.js";
import { getWorkOrderByToken, labelChanged, postageStatusIs, requireShop } from "./shared.js";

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

// The customer would rather pay postage at the counter. The prepaid label just stops being used, so its
// postage leaves the invoice. There is nothing to cancel: Shippo charges a return label only if USPS
// scans it (and refuses refunds for them). Switching back reuses the same label.
export async function selfShipByToken(token) {
  const workOrder = await getWorkOrderByToken(token);
  if (workOrder.status !== "label_created") {
    throw new StickDriftError("Your controller is already on its way, so this can't be changed.", "label_not_retryable", 409);
  }
  if (workOrder.shipping === "self") return workOrder;
  const before = workOrder.postage?.status || "none";
  const set = { shipping: "self" };
  const updated = await StickDriftWorkOrder.findOneAndUpdate(
    {
      _id: workOrder._id,
      accountId: workOrder.accountId,
      status: "label_created",
      shipping: { $ne: "self" },
      "postage.status": postageStatusIs(before),
    },
    { $set: set },
    { returnDocument: "after" }
  );
  if (!updated) throw labelChanged();
  return updated;
}

export async function inboundLabelPdfByToken(token) {
  const workOrder = await getWorkOrderByToken(token);
  return { pdf: await inboundLabelPdf(workOrder), workOrderNumber: workOrder.workOrderNumber };
}

// The label PDF behind a label ticket (labelTicket.js): the ticket already proved the token.
export async function inboundLabelPdfByTicket(ticket) {
  const id = verifyLabelTicket(ticket);
  const workOrder = id && (await StickDriftWorkOrder.findOne({ _id: id }).setOptions({ allowCrossAccount: true }));
  if (!workOrder) throw new StickDriftError("This label link has expired. Open your label page again.", "not_found", 404);
  return { pdf: await inboundLabelPdf(workOrder), workOrderNumber: workOrder.workOrderNumber };
}
