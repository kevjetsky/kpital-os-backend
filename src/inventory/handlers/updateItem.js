import mongoose from "mongoose";
import { InventoryItem } from "../../models/InventoryItem.js";
import { asyncHandler, roundMoney } from "../../utils.js";

export const updateItem = asyncHandler(async (req, res) => {
  const id = String(req.params?.id || "").trim();
  if (!mongoose.Types.ObjectId.isValid(id)) {
    return res.status(400).json({ message: "Invalid item id." });
  }

  const body = req.body ?? {};

  const item = await InventoryItem.findOne({ _id: id, accountId: req.accountId });
  if (!item) return res.status(404).json({ message: "Item not found." });

  if (Object.prototype.hasOwnProperty.call(body, "name")) {
    const name = String(body.name || "").trim();
    if (!name) return res.status(400).json({ message: "Name is required." });
    item.name = name;
  }

  if (Object.prototype.hasOwnProperty.call(body, "sku")) {
    const sku = String(body.sku || "").trim();
    if (!sku) return res.status(400).json({ message: "SKU is required." });
    const conflict = await InventoryItem.findOne({ sku, _id: { $ne: id }, accountId: req.accountId });
    if (conflict) return res.status(409).json({ message: "An item with this SKU already exists." });
    item.sku = sku;
  }

  if (Object.prototype.hasOwnProperty.call(body, "category")) {
    item.category = String(body.category || "").trim();
  }

  if (Object.prototype.hasOwnProperty.call(body, "supplier")) {
    item.supplier = String(body.supplier || "").trim();
  }

  if (Object.prototype.hasOwnProperty.call(body, "costPerUnit")) {
    const costPerUnit = Number(body.costPerUnit ?? 0);
    if (!Number.isFinite(costPerUnit) || costPerUnit < 0) {
      return res.status(400).json({ message: "Cost per unit must be a non-negative number." });
    }
    item.costPerUnit = roundMoney(costPerUnit);
  }

  if (Object.prototype.hasOwnProperty.call(body, "lowStockThreshold")) {
    const threshold = Number(body.lowStockThreshold ?? 0);
    if (!Number.isFinite(threshold) || threshold < 0) {
      return res.status(400).json({ message: "Low stock threshold must be a non-negative number." });
    }
    item.lowStockThreshold = Math.round(threshold);
  }

  if (Object.prototype.hasOwnProperty.call(body, "lastRestockedAt")) {
    const d = body.lastRestockedAt ? new Date(body.lastRestockedAt) : null;
    if (d && Number.isNaN(d.getTime())) {
      return res.status(400).json({ message: "Invalid last restocked date." });
    }
    item.lastRestockedAt = d;
  }

  try {
    await item.save();
  } catch (error) {
    if (error?.code === 11000) {
      return res.status(409).json({ message: "An item with this SKU already exists." });
    }
    throw error;
  }
  return res.json(item);
});
