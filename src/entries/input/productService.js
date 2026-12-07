import { parseMoneyInput, priceForRecord, resolveReferenceOption, toProductServiceType } from "../../utils.js";
import { bodyHas } from "../body.js";

const NO_PRODUCT = { productServiceType: "", productServicePrice: 0, productServiceOptionId: null };

function startingProduct(existing) {
  return {
    productServiceName: existing?.productServiceName || "",
    productServiceType: toProductServiceType(existing?.productServiceType),
    productServicePrice: Number.isFinite(existing?.productServicePrice) ? existing.productServicePrice : 0,
    productServiceOptionId: existing?.productServiceOptionId ? String(existing.productServiceOptionId) : null
  };
}

// What the request typed. Renaming the product without naming a saved one
// unlinks the old one. Returns { error } on a bad price.
function applyTyped(product, body) {
  const has = (key) => bodyHas(body, key);
  if (has("productServiceName")) {
    product.productServiceName = String(body.productServiceName || "").trim();
    if (!has("productServiceOptionId")) product.productServiceOptionId = null;
  }
  if (has("productServiceType")) product.productServiceType = toProductServiceType(body.productServiceType);
  if (has("productServicePrice")) {
    const parsedPrice = parseMoneyInput(body.productServicePrice ?? 0, "Product/service price");
    if (parsedPrice.error) return { error: parsedPrice.error };
    product.productServicePrice = parsedPrice.value;
  }
  return { error: null };
}

// The saved product the request picked (or cleared). A picked product sets the
// name, type and price (its B2B price on a B2B record). Returns { error }.
async function applyPicked(accountId, product, body, isB2B) {
  const has = (key) => bodyHas(body, key);
  const picked = await resolveReferenceOption(accountId, "product_service", body.productServiceOptionId);
  if (picked.error) return { error: picked.error };
  if (!picked.option) {
    product.productServiceOptionId = null;
    if (!has("productServiceName")) product.productServiceName = "";
    if (!has("productServiceType")) product.productServiceType = "";
    if (!has("productServicePrice")) product.productServicePrice = 0;
    return { error: null };
  }
  product.productServiceOptionId = picked.optionId;
  product.productServiceName = picked.option.name;
  product.productServiceType = toProductServiceType(picked.option.optionType);
  product.productServicePrice = priceForRecord(picked.option, isB2B);
  return { error: null };
}

// The single product or service the record names. Returns its four fields as
// { product }, or { error }.
export async function resolveProductServiceFields(accountId, body, { isB2B, existing = null }) {
  const product = startingProduct(existing);
  const typed = applyTyped(product, body);
  if (typed.error) return { error: typed.error };
  if (bodyHas(body, "productServiceOptionId")) {
    const picked = await applyPicked(accountId, product, body, isB2B);
    if (picked.error) return { error: picked.error };
  }
  // No name means no product: the rest goes with it.
  return { product: product.productServiceName ? product : { ...product, ...NO_PRODUCT }, error: null };
}
