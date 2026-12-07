import mongoose from "mongoose";
import { InventoryItem } from "../../models/InventoryItem.js";
import { InventoryTransaction } from "../../models/InventoryTransaction.js";
import { asyncHandler } from "../../utils.js";

export const listItems = asyncHandler(async (req, res) => {
  const { category, lowStock, search } = req.query;
  const query = { accountId: req.accountId };

  // Lets a part be found by a few typed words instead of scanning the full list.
  const searchText = String(search || "").trim();
  if (searchText) {
    const searchRegex = new RegExp(searchText.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    query.$or = [{ name: searchRegex }, { sku: searchRegex }, { supplier: searchRegex }, { category: searchRegex }];
  }

  if (category) {
    query.category = String(category).trim();
  }

  if (lowStock === "true") {
    query.$expr = { $lte: ["$quantity", "$lowStockThreshold"] };
  }

  const items = await InventoryItem.find(query).sort({ name: 1 }).lean();
  return res.json(items);
});

export const getItem = asyncHandler(async (req, res) => {
  const id = String(req.params?.id || "").trim();
  if (!mongoose.Types.ObjectId.isValid(id)) {
    return res.status(400).json({ message: "Invalid item id." });
  }

  const item = await InventoryItem.findOne({ _id: id, accountId: req.accountId }).lean();
  if (!item) {
    return res.status(404).json({ message: "Item not found." });
  }

  return res.json(item);
});

export const deleteItem = asyncHandler(async (req, res) => {
  const id = String(req.params?.id || "").trim();
  if (!mongoose.Types.ObjectId.isValid(id)) {
    return res.status(400).json({ message: "Invalid item id." });
  }

  const deleted = await InventoryItem.findOneAndDelete({ _id: id, accountId: req.accountId });
  if (!deleted) {
    return res.status(404).json({ message: "Item not found." });
  }

  await InventoryTransaction.deleteMany({ itemId: id, accountId: req.accountId });

  return res.json({ ok: true });
});

export const listTransactions = asyncHandler(async (req, res) => {
  const id = String(req.params?.id || "").trim();
  if (!mongoose.Types.ObjectId.isValid(id)) {
    return res.status(400).json({ message: "Invalid item id." });
  }

  const exists = await InventoryItem.exists({ _id: id, accountId: req.accountId });
  if (!exists) {
    return res.status(404).json({ message: "Item not found." });
  }

  const transactions = await InventoryTransaction.find({ itemId: id, accountId: req.accountId })
    .sort({ createdAt: -1 })
    .lean();

  return res.json(transactions);
});
