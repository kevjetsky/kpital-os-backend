import { parseMoneyInput, roundMoney } from "../../utils.js";
import { bodyHas } from "../body.js";
import { normalizeInventoryUsage } from "../inventoryUsage.js";

// Income and the expense typed by hand (the record's expense less its parts).
// Returns { income, manualExpense } or { error }.
export function readAmounts(body, existing) {
  const parsedIncome = body.income !== undefined || !existing
    ? parseMoneyInput(body.income ?? 0, "Income")
    : { value: existing.income, error: null };
  if (parsedIncome.error) return { error: parsedIncome.error };
  const parsedExpense = body.expense !== undefined || !existing
    ? parseMoneyInput(body.expense ?? 0, "Expense")
    : { value: roundMoney((existing.expense || 0) - (existing.inventoryCost || 0)), error: null };
  if (parsedExpense.error) return { error: parsedExpense.error };
  return { income: parsedIncome.value, manualExpense: parsedExpense.value, error: null };
}

const plainUsage = (existing) => (existing?.inventoryUsage || []).map((item) => (item.toObject ? item.toObject() : item));

// The parts list the request asks for, or undefined when it leaves the parts
// alone. inventoryUsage replaces the parts on the record; addInventoryUsage adds
// to them, so a caller that only knows the new part does not have to send the
// whole list back (and cannot drop the others by leaving them out).
function requestedParts(body, previousUsage) {
  if (bodyHas(body, "inventoryUsage")) return { input: body.inventoryUsage, error: null };
  if (!bodyHas(body, "addInventoryUsage")) return { input: undefined, error: null };
  if (!Array.isArray(body.addInventoryUsage)) {
    return { error: "addInventoryUsage must be a list of { itemId, quantity }." };
  }
  const kept = previousUsage.map((item) => ({ itemId: String(item.itemId), quantity: item.quantity }));
  return { input: [...kept, ...body.addInventoryUsage], error: null };
}

// The parts used on the record and what they cost.
// Returns { previousUsage, usage, inventoryCost } or { error }.
export async function resolveInventory(accountId, body, existing) {
  const previousUsage = plainUsage(existing);
  const parts = requestedParts(body, previousUsage);
  if (parts.error) return { error: parts.error };
  const inventory = parts.input !== undefined || !existing
    ? await normalizeInventoryUsage(accountId, parts.input, previousUsage)
    : { usage: existing.inventoryUsage || [], inventoryCost: Number(existing.inventoryCost || 0), error: null };
  if (inventory.error) return { error: inventory.error };
  return { previousUsage, usage: inventory.usage, inventoryCost: inventory.inventoryCost, error: null };
}
