import { LINE_ITEM_ENTRY_TYPES } from "../../constants.js";
import { parseMoneyInput, roundMoney } from "../../utils.js";
import { bodyHas } from "../body.js";

// A discount on a sale or repair: dollars off the price before tax, so the
// record's income (and the sales tax on it) is what the customer was really
// charged. `income` on the record is always after the discount; the lines, or
// the income a request sends, are the price before it.
//
// Returns { income, discount } or { error }.
export function applyDiscount(body, { type, existing, linesUsed, income }) {
  if (!LINE_ITEM_ENTRY_TYPES.includes(type)) return { income, discount: 0, error: null };

  // The price before the discount. With lines it is their total. Without lines
  // it is the income the request sends, or else the record's own income, which
  // is already after its discount.
  const kept = Number(existing?.discount) || 0;
  const subtotal = linesUsed || bodyHas(body, "income") || !existing ? income : roundMoney(income + kept);

  if (bodyHas(body, "discount") && body.discount !== null && body.discount !== "") {
    const parsed = parseMoneyInput(body.discount, "Discount");
    if (parsed.error) return { error: parsed.error };
    if (parsed.value > subtotal) return { error: "The discount can't be more than the price." };
    return { income: roundMoney(subtotal - parsed.value), discount: parsed.value, error: null };
  }
  // Left out (or cleared): an edit keeps its discount, as far as the new price allows.
  const discount = bodyHas(body, "discount") ? 0 : Math.min(kept, subtotal);
  return { income: roundMoney(subtotal - discount), discount, error: null };
}
