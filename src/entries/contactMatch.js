import { findCustomerByContact, normalizeInstagramHandle } from "../utils.js";
import { isObjectId } from "./body.js";

// Who a lookup is about: a business (B2B work), or a customer profile named
// directly. Returns { businessId, optionId } or { error } for a bad id.
export function readOwnerIds({ businessOptionId, customerOptionId }) {
  const businessId = String(businessOptionId || "").trim();
  if (businessId && !isObjectId(businessId)) return { error: "Invalid businessOptionId." };
  const optionId = String(customerOptionId || "").trim();
  if (optionId && !isObjectId(optionId)) return { error: "Invalid customerOptionId." };
  return { businessId, optionId, error: null };
}

// The cleaned phone and Instagram handle a lookup was given.
export function readContact({ phone, instagram }) {
  return { phone: String(phone || "").trim(), instagram: normalizeInstagramHandle(instagram) };
}

// The id of the customer profile with that phone or Instagram, or "".
export async function customerIdByContact(accountId, { phone, instagram }) {
  const match = await findCustomerByContact(accountId, phone, instagram);
  return match ? String(match._id) : "";
}

// Leaves one record (the one being edited) out of a lookup.
export function excludeRecord(query, excludeId) {
  const cleanExcludeId = String(excludeId || "").trim();
  if (cleanExcludeId && isObjectId(cleanExcludeId)) query._id = { $ne: cleanExcludeId };
}
