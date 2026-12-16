import { InventoryItem } from "../models/InventoryItem.js";
import { InventoryTransaction } from "../models/InventoryTransaction.js";
import { parseMoneyInput, roundMoney } from "../utils.js";
import { isObjectId } from "./body.js";

const usageKey = (itemId) => String(itemId || "").trim();
const noUsage = (error = null) => ({ usage: [], inventoryCost: 0, error });

// The parts already on a record, by item id (first one wins).
function savedPartsById(previousUsage) {
  const saved = new Map();
  for (const part of previousUsage || []) {
    const key = usageKey(part.itemId);
    if (key && !saved.has(key)) saved.set(key, part);
  }
  return saved;
}

// The requested quantities, added up per item. Returns { quantities } or { error }.
function requestedQuantities(input) {
  const quantities = new Map();
  for (const raw of input) {
    const itemId = usageKey(raw?.itemId);
    if (!isObjectId(itemId)) return { error: "Invalid inventory item id." };
    const parsedQuantity = parseMoneyInput(raw?.quantity, "Inventory quantity");
    if (parsedQuantity.error || parsedQuantity.value <= 0) {
      return { error: "Inventory quantity must be a positive number." };
    }
    quantities.set(itemId, roundMoney((quantities.get(itemId) || 0) + parsedQuantity.value));
  }
  return { quantities, error: null };
}

// Parts already on the record keep the name, SKU and unit cost they were saved
// with: what a repair cost is what the part cost that day, so a later price
// change, rename or deletion of the part must not reach back into old jobs.
// Only a part new to the record is read from inventory at today's cost.
export async function normalizeInventoryUsage(accountId, input, previousUsage = []) {
  if (!Array.isArray(input)) return noUsage();
  const saved = savedPartsById(previousUsage);
  const { quantities, error } = requestedQuantities(input);
  if (error) return noUsage(error);
  if (quantities.size === 0) return noUsage();

  const items = await InventoryItem.find({ accountId, _id: { $in: Array.from(quantities.keys()) } });
  const itemsById = new Map(items.map((item) => [String(item._id), item]));
  const usage = [];
  let inventoryCost = 0;

  for (const [itemId, quantity] of quantities) {
    const item = saved.get(itemId) || itemsById.get(itemId);
    if (!item) return noUsage("Inventory item not found.");
    const costPerUnit = roundMoney(item.costPerUnit || 0);
    const totalCost = roundMoney(quantity * costPerUnit);
    inventoryCost = roundMoney(inventoryCost + totalCost);
    usage.push({ itemId, name: item.name, sku: item.sku, quantity, costPerUnit, totalCost });
  }

  return { usage, inventoryCost, error: null };
}

function usageQuantityMap(usage = []) {
  const map = new Map();
  for (const item of usage || []) {
    const itemId = usageKey(item.itemId);
    if (!itemId) continue;
    map.set(itemId, roundMoney((map.get(itemId) || 0) + Number(item.quantity || 0)));
  }
  return map;
}

// How much more (positive) or less (negative) of each item the record now uses.
function usageDeltas(previousUsage, nextUsage) {
  const previous = usageQuantityMap(previousUsage);
  const next = usageQuantityMap(nextUsage);
  const itemIds = Array.from(new Set([...previous.keys(), ...next.keys()]));
  return itemIds.map((itemId) => [itemId, roundMoney((next.get(itemId) || 0) - (previous.get(itemId) || 0))]);
}

const badRequest = (message) => Object.assign(new Error(message), { status: 400 });

// Moves stock to match the record's new parts and logs each movement.
export async function reconcileInventoryUsage(accountId, previousUsage, nextUsage, reason, session) {
  for (const [itemId, delta] of usageDeltas(previousUsage, nextUsage)) {
    if (delta === 0) continue;

    const quantityChange = -delta;
    const filter = { _id: itemId, accountId };
    if (delta > 0) filter.quantity = { $gte: delta };
    const item = await InventoryItem.findOneAndUpdate(
      filter,
      { $inc: { quantity: quantityChange } },
      { returnDocument: "before", session }
    );
    // Stock coming back from a job has nowhere to go once its part has been
    // deleted from inventory; the job can still be edited or deleted.
    if (!item && delta < 0) continue;
    if (!item) throw badRequest("Inventory item not found.");
    const quantityBefore = item.quantity;
    const quantityAfter = roundMoney(quantityBefore + quantityChange);
    await InventoryTransaction.create([{
      accountId,
      itemId: item._id,
      type: delta > 0 ? "out" : "in",
      quantity: Math.abs(delta),
      reason,
      quantityBefore,
      quantityAfter
    }], { session });
  }
}

// Refuses a save that would take more of a part than is in stock.
export async function assertInventoryUsageAvailable(accountId, previousUsage, nextUsage) {
  for (const [itemId, delta] of usageDeltas(previousUsage, nextUsage)) {
    if (delta <= 0) continue;
    const item = await InventoryItem.findOne({ _id: itemId, accountId }).lean();
    if (!item) throw badRequest("Inventory item not found.");
    if (roundMoney((item.quantity || 0) - delta) < 0) {
      throw badRequest(`Not enough stock for ${item.name}.`);
    }
  }
}
