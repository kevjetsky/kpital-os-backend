import { InventoryItem } from "../../models/InventoryItem.js";
import { InventoryTransaction } from "../../models/InventoryTransaction.js";
import { asyncHandler, roundMoney } from "../../utils.js";

export const createItem = asyncHandler(async (req, res) => {
  const body = req.body ?? {};

  const name = String(body.name || "").trim();
  if (!name) {
    return res.status(400).json({ message: "Name is required." });
  }

  const sku = String(body.sku || "").trim();
  if (!sku) {
    return res.status(400).json({ message: "SKU is required." });
  }

  const existing = await InventoryItem.findOne({ sku, accountId: req.accountId });
  if (existing) {
    return res.status(409).json({ message: "An item with this SKU already exists." });
  }

  const category = String(body.category || "").trim();
  const supplier = String(body.supplier || "").trim();

  const quantity = Number(body.quantity ?? 0);
  if (!Number.isFinite(quantity) || quantity < 0) {
    return res.status(400).json({ message: "Quantity must be a non-negative number." });
  }

  const costPerUnit = Number(body.costPerUnit ?? 0);
  if (!Number.isFinite(costPerUnit) || costPerUnit < 0) {
    return res.status(400).json({ message: "Cost per unit must be a non-negative number." });
  }

  const lowStockThreshold = Number(body.lowStockThreshold ?? 5);
  if (!Number.isFinite(lowStockThreshold) || lowStockThreshold < 0) {
    return res.status(400).json({ message: "Low stock threshold must be a non-negative number." });
  }

  const lastRestockedAt = body.lastRestockedAt ? new Date(body.lastRestockedAt) : null;
  if (lastRestockedAt && Number.isNaN(lastRestockedAt.getTime())) {
    return res.status(400).json({ message: "Invalid last restocked date." });
  }

  let item;
  try {
    item = await InventoryItem.create({
      accountId: req.accountId,
      name,
      sku,
      category,
      supplier,
      quantity: roundMoney(quantity),
      costPerUnit: roundMoney(costPerUnit),
      lowStockThreshold: Math.round(lowStockThreshold),
      lastRestockedAt
    });
  } catch (error) {
    if (error?.code === 11000) {
      return res.status(409).json({ message: "An item with this SKU already exists." });
    }
    throw error;
  }

  if (quantity > 0) {
    await InventoryTransaction.create({
      accountId: req.accountId,
      itemId: item._id,
      type: "in",
      quantity: roundMoney(quantity),
      reason: "Initial stock",
      quantityBefore: 0,
      quantityAfter: roundMoney(quantity)
    });
  }

  return res.status(201).json(item);
});
