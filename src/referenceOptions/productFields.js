// Product/service fields: its type, price, cost and B2B price.
// Each returns { message } when the request is refused.
import { parseMoneyInput, roundMoney, toProductServiceType } from "../utils.js";

const TYPE_REQUIRED = "Product/service type must be product or service.";

// The wholesale price charged on B2B records. Blank or null clears it, which
// puts B2B records back on the normal price. Returns { value, error }.
function parseB2BPrice(raw) {
  if (raw === null || raw === undefined || String(raw).trim() === "") return { value: null, error: null };
  return parseMoneyInput(raw, "B2B price");
}

// The fields of a new product or service, or { message }.
export function newProductFields(body) {
  const optionType = toProductServiceType(body?.optionType);
  if (!optionType) return { message: TYPE_REQUIRED };

  const parsedPrice = parseMoneyInput(body?.price, "Price");
  if (parsedPrice.error) return { message: parsedPrice.error };
  const parsedCost = parseMoneyInput(body?.cost ?? 0, "Cost");
  if (parsedCost.error) return { message: parsedCost.error };
  const parsedB2BPrice = parseB2BPrice(body?.b2bPrice);
  if (parsedB2BPrice.error) return { message: parsedB2BPrice.error };

  return { fields: { optionType, price: parsedPrice.value, cost: parsedCost.value, b2bPrice: parsedB2BPrice.value } };
}

// Applies a product/service update to `existing` (not saved). Anything the
// request leaves out keeps the stored value. Returns { message } or {}.
export function applyProductChanges(existing, body) {
  const hasOwn = (field) => Object.prototype.hasOwnProperty.call(body || {}, field);
  const nextType = hasOwn("optionType") ? toProductServiceType(body?.optionType) : toProductServiceType(existing.optionType);
  if (!nextType) return { message: TYPE_REQUIRED };
  existing.optionType = nextType;

  if (hasOwn("price")) {
    const parsedPrice = parseMoneyInput(body?.price, "Price");
    if (parsedPrice.error) return { message: parsedPrice.error };
    existing.price = parsedPrice.value;
  } else {
    existing.price = roundMoney(existing.price || 0);
  }

  if (hasOwn("cost")) {
    const parsedCost = parseMoneyInput(body?.cost, "Cost");
    if (parsedCost.error) return { message: parsedCost.error };
    existing.cost = parsedCost.value;
  } else {
    existing.cost = roundMoney(existing.cost || 0);
  }

  if (hasOwn("b2bPrice")) {
    const parsedB2BPrice = parseB2BPrice(body?.b2bPrice);
    if (parsedB2BPrice.error) return { message: parsedB2BPrice.error };
    existing.b2bPrice = parsedB2BPrice.value;
  }
  return {};
}
