import { Entry } from "../../models/Entry.js";
import { asyncHandler, parseMoneyInput, toPaymentMethod } from "../../utils.js";
import { PAYMENT_METHODS } from "../../constants.js";
import { entryIdParam, isObjectId } from "../body.js";

// A payment line from the request. Returns { payment } or { error }.
function readPayment(body) {
  const parsedAmount = parseMoneyInput(body?.amount, "Amount");
  if (parsedAmount.error) return { error: parsedAmount.error };

  const date = new Date(body?.date);
  if (Number.isNaN(date.getTime())) return { error: "Invalid payment date." };

  const method = toPaymentMethod(body?.method);
  if (!method) return { error: `A payment method is required (${PAYMENT_METHODS.join(", ")}).` };

  const note = String(body?.note || "").trim();
  return { payment: { amount: parsedAmount.value, date, method, note, createdAt: new Date() }, error: null };
}

export const addPayment = asyncHandler(async (req, res) => {
  const entryId = entryIdParam(req);
  if (!entryId) return res.status(400).json({ message: "Invalid entry id." });

  const entry = await Entry.findOne({ _id: entryId, accountId: req.accountId });
  if (!entry) return res.status(404).json({ message: "Entry not found." });

  const { payment, error } = readPayment(req.body);
  if (error) return res.status(400).json({ message: error });

  entry.payments.push(payment);
  if (!entry.paymentMethod) entry.paymentMethod = payment.method;
  await entry.save();
  return res.json(entry);
});

export const deletePayment = asyncHandler(async (req, res) => {
  const entryId = entryIdParam(req);
  const paymentId = String(req.params?.paymentId || "").trim();
  if (!entryId) return res.status(400).json({ message: "Invalid entry id." });
  if (!isObjectId(paymentId)) return res.status(400).json({ message: "Invalid payment id." });

  const entry = await Entry.findOne({ _id: entryId, accountId: req.accountId });
  if (!entry) return res.status(404).json({ message: "Entry not found." });

  const paymentIndex = entry.payments.findIndex((p) => String(p._id) === paymentId);
  if (paymentIndex === -1) return res.status(404).json({ message: "Payment not found." });

  entry.payments.splice(paymentIndex, 1);
  await entry.save();
  return res.json(entry);
});
