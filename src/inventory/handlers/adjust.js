import mongoose from "mongoose";
import { InventoryItem } from "../../models/InventoryItem.js";
import { InventoryTransaction } from "../../models/InventoryTransaction.js";
import { asyncHandler, roundMoney, withTransaction } from "../../utils.js";

export const adjustQuantity = asyncHandler(async (req, res) => {
  const id = String(req.params?.id || "").trim();
  if (!mongoose.Types.ObjectId.isValid(id)) {
    return res.status(400).json({ message: "Invalid item id." });
  }

  const body = req.body ?? {};
  const type = String(body.type || "").trim();
  if (!["in", "out", "adjustment"].includes(type)) {
    return res.status(400).json({ message: "Type must be in, out, or adjustment." });
  }

  const qty = Number(body.quantity);
  if (!Number.isFinite(qty) || qty <= 0) {
    return res.status(400).json({ message: "Quantity must be a positive number." });
  }

  const reason = String(body.reason || "").trim();
  let item;
  let transaction;
  await withTransaction(async (session) => {
    const filter = { _id: id, accountId: req.accountId };
    const update = type === "adjustment"
      ? { $set: { quantity: roundMoney(qty) } }
      : { $inc: { quantity: type === "in" ? roundMoney(qty) : -roundMoney(qty) } };
    if (type === "out") filter.quantity = { $gte: qty };
    if (type === "in") update.$set = { lastRestockedAt: new Date() };

    const previous = await InventoryItem.findOneAndUpdate(filter, update, { returnDocument: "before", session });
    if (!previous) {
      const exists = await InventoryItem.exists({ _id: id, accountId: req.accountId }).session(session);
      throw Object.assign(
        new Error(exists ? "Quantity cannot go below zero." : "Item not found."),
        { status: exists ? 400 : 404 }
      );
    }

    const quantityBefore = previous.quantity;
    const quantityAfter = type === "adjustment"
      ? roundMoney(qty)
      : roundMoney(quantityBefore + (type === "in" ? qty : -qty));
    item = await InventoryItem.findOne({ _id: id, accountId: req.accountId }).session(session);
    [transaction] = await InventoryTransaction.create([{
      accountId: req.accountId,
      itemId: previous._id,
      type,
      quantity: roundMoney(qty),
      reason,
      quantityBefore,
      quantityAfter
    }], { session });
  });

  return res.json({ item, transaction });
});
