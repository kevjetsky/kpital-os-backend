import { ReferenceOption } from "../../models/ReferenceOption.js";
import { parseMoneyInput, priceForRecord, roundMoney, toProductServiceType } from "../../utils.js";
import { LINE_ITEM_ENTRY_TYPES, MAX_LINE_ITEMS } from "../../constants.js";
import { bodyHas, isObjectId } from "../body.js";

const lineTotal = (item) => roundMoney(item.quantity * item.unitPrice);
const itemsTotal = (items) => roundMoney(items.reduce((sum, item) => sum + lineTotal(item), 0));
const plainItems = (items) => (items || []).map((item) => (item.toObject ? item.toObject() : { ...item }));
const blank = (value) => value === undefined || value === null || value === "";

// The saved products the lines name, by id.
async function productsById(accountId, rawItems) {
  const ids = rawItems.map((item) => String(item?.productServiceOptionId || "").trim()).filter(isObjectId);
  const options = ids.length
    ? await ReferenceOption.find({ accountId, kind: "product_service", _id: { $in: ids } }).lean()
    : [];
  return new Map(options.map((option) => [String(option._id), option]));
}

// Lines already on the record, by the product they were saved against. A
// product deleted since then is no reason to refuse an edit: the line keeps the
// name, type and price it was saved with and simply loses the link.
function savedLinesById(existing) {
  return new Map(
    plainItems(existing?.items)
      .filter((line) => line.productServiceOptionId)
      .map((line) => [String(line.productServiceOptionId), line])
  );
}

// Returns { unitPrice } or { error }.
function readUnitPrice(raw, { option, saved, isB2B }) {
  if (blank(raw?.unitPrice)) {
    return { unitPrice: option ? priceForRecord(option, isB2B) : saved ? saved.unitPrice : 0, error: null };
  }
  const parsed = parseMoneyInput(raw.unitPrice, "Line item price");
  return parsed.error ? { error: parsed.error } : { unitPrice: parsed.value, error: null };
}

// One line from the request. Returns { item } or { error }.
function readLine(raw, { byId, savedLines, isB2B }) {
  const optionId = String(raw?.productServiceOptionId || "").trim();
  if (optionId && !isObjectId(optionId)) return { error: "Invalid product/service id on a line item." };
  const option = optionId ? byId.get(optionId) : null;
  const saved = optionId && !option ? savedLines.get(optionId) : null;
  if (optionId && !option && !saved) return { error: "A line item's product/service was not found." };

  const name = (String(raw?.name ?? "").trim() || option?.name || saved?.name || "").slice(0, 160);
  if (!name) return { error: "Each line item needs a name or a product/service." };

  const quantity = blank(raw?.quantity) ? 1 : Number(raw.quantity);
  if (!Number.isFinite(quantity) || quantity <= 0 || quantity > 999) {
    return { error: "A line item's quantity must be more than 0 and at most 999." };
  }
  const price = readUnitPrice(raw, { option, saved, isB2B });
  if (price.error) return { error: price.error };

  return {
    item: {
      productServiceOptionId: option ? option._id : null,
      name,
      optionType: option ? toProductServiceType(option.optionType) : toProductServiceType(raw?.optionType || saved?.optionType),
      quantity: roundMoney(quantity),
      unitPrice: roundMoney(price.unitPrice)
    },
    error: null
  };
}

// What was charged, line by line, on a sale or repair. A line can name a saved
// product/service, whose name and price (its B2B price on a B2B record) fill in
// whatever the line leaves out. `provided` is false when the request did not
// send lines, so the record keeps the ones it has.
export async function resolveLineItems(accountId, body, { type, isB2B, existing = null } = {}) {
  if (!LINE_ITEM_ENTRY_TYPES.includes(type)) return { items: [], provided: true, error: null };
  if (!bodyHas(body, "items")) return { items: plainItems(existing?.items), provided: false, error: null };
  if (!Array.isArray(body.items)) {
    return { error: "items must be a list of { productServiceOptionId, name, quantity, unitPrice }." };
  }
  if (body.items.length > MAX_LINE_ITEMS) return { error: `A record can have at most ${MAX_LINE_ITEMS} line items.` };

  const context = { byId: await productsById(accountId, body.items), savedLines: savedLinesById(existing), isB2B };
  const items = [];
  for (const raw of body.items) {
    const line = readLine(raw, context);
    if (line.error) return { error: line.error };
    items.push(line.item);
  }
  return { items, provided: true, error: null };
}

// The lines are the price; the record's own product fields name the first one,
// for the screens and reports that show a single product. A new total with no
// new lines: one line simply takes the new price; several cannot be split up
// without being told how. Returns { income, product } or { error }.
export function priceFromLines(lines, { body, income, product }) {
  if (!lines.provided && lines.items.length > 0 && bodyHas(body, "income")) {
    if (lines.items.length > 1) {
      return { error: "This record has several line items. Change their prices (items) rather than the total." };
    }
    lines.items[0].unitPrice = roundMoney(income / lines.items[0].quantity);
  }
  if (lines.items.length === 0) return { income, product, error: null };

  const primary = lines.items.find((item) => item.productServiceOptionId) || lines.items[0];
  return {
    income: itemsTotal(lines.items),
    product: {
      productServiceName: primary.name,
      productServiceType: primary.optionType,
      productServicePrice: primary.unitPrice,
      productServiceOptionId: primary.productServiceOptionId ? String(primary.productServiceOptionId) : null
    },
    error: null
  };
}
