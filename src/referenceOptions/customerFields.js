// Customer fields for a new customer and for changes to one. A customer needs a
// phone or an Instagram username, and no other customer may have the same one.
// Each returns { status, message } when the request is refused.
import {
  deriveCustomerName,
  findCustomerByContact,
  formatCustomerAddress,
  normalizeAddressField,
  normalizeInstagramHandle,
  normalizePhoneKey,
  splitName
} from "../utils.js";

const CONTACT_REQUIRED = "A phone number or Instagram username is required.";
const duplicateContact = (duplicate) => ({
  status: 409,
  message: `A customer with this phone or Instagram already exists ("${duplicate.name}").`
});

// The fields of a new customer, or { status, message }.
export async function newCustomerFields(accountId, body, name) {
  const phone = String(body?.phone || "").trim();
  const instagram = normalizeInstagramHandle(body?.instagram);
  if (!phone && !instagram) return { status: 400, message: CONTACT_REQUIRED };

  const duplicate = await findCustomerByContact(accountId, phone, instagram);
  if (duplicate) return duplicateContact(duplicate);

  const email = String(body?.email || "").trim();
  const reference = String(body?.reference || "").trim();
  const addressLine1 = normalizeAddressField(body?.addressLine1);
  const addressLine2 = normalizeAddressField(body?.addressLine2);
  const city = normalizeAddressField(body?.city);
  const state = normalizeAddressField(body?.state);
  const postalCode = normalizeAddressField(body?.postalCode);
  const formattedAddress = formatCustomerAddress({ addressLine1, addressLine2, city, state, postalCode });
  const legacyAddress = String(body?.address || "").trim();

  const notes = String(body?.notes || "").trim();
  // First and last name build the display name; a lone `name` is split into them.
  const hasParts = ["firstName", "lastName"].some((key) => Object.prototype.hasOwnProperty.call(body || {}, key));
  const parts = hasParts
    ? { firstName: String(body?.firstName || "").trim(), lastName: String(body?.lastName || "").trim() }
    : splitName(name);
  let displayName = name;
  if (hasParts) displayName = [parts.firstName, parts.lastName].filter(Boolean).join(" ");
  displayName = deriveCustomerName(displayName, phone, instagram);
  return {
    fields: {
      firstName: parts.firstName,
      lastName: parts.lastName,
      name: displayName,
      phone,
      phoneKey: normalizePhoneKey(phone),
      instagram,
      instagramKey: normalizeInstagramHandle(instagram),
      email,
      address: formattedAddress || legacyAddress,
      addressLine1,
      addressLine2,
      city,
      state,
      postalCode,
      reference,
      notes
    }
  };
}

// Applies a customer update to `existing` (not saved). Anything the request
// leaves out keeps the stored value. Returns { name } or { status, message }.
export async function applyCustomerChanges(accountId, existing, body, name) {
  const hasOwn = (field) => Object.prototype.hasOwnProperty.call(body || {}, field);
  const phone = hasOwn("phone") ? String(body?.phone || "").trim() : (existing.phone || "");
  const instagram = hasOwn("instagram")
    ? normalizeInstagramHandle(body?.instagram)
    : normalizeInstagramHandle(existing.instagram);
  if (!phone && !instagram) return { status: 400, message: CONTACT_REQUIRED };

  const duplicate = await findCustomerByContact(accountId, phone, instagram, existing._id);
  if (duplicate) return duplicateContact(duplicate);

  existing.phone = phone;
  existing.phoneKey = normalizePhoneKey(phone);
  existing.instagram = instagram;
  existing.instagramKey = normalizeInstagramHandle(instagram);
  let displayName = name;
  if (hasOwn("firstName") || hasOwn("lastName")) {
    existing.firstName = hasOwn("firstName") ? String(body?.firstName || "").trim() : existing.firstName || "";
    existing.lastName = hasOwn("lastName") ? String(body?.lastName || "").trim() : existing.lastName || "";
    displayName = [existing.firstName, existing.lastName].filter(Boolean).join(" ");
  } else if (hasOwn("name")) {
    Object.assign(existing, splitName(name));
  }
  displayName = deriveCustomerName(displayName, phone, instagram);

  const kept = (field) => (hasOwn(field) ? normalizeAddressField(body?.[field]) : (existing[field] || ""));
  const addressLine1 = kept("addressLine1");
  const addressLine2 = kept("addressLine2");
  const city = kept("city");
  const state = kept("state");
  const postalCode = kept("postalCode");
  const legacyAddress = hasOwn("address") ? String(body?.address || "").trim() : (existing.address || "");
  const formattedAddress = formatCustomerAddress({ addressLine1, addressLine2, city, state, postalCode });

  const keptText = (field) => (hasOwn(field) ? String(body?.[field] || "").trim() : (existing[field] || ""));
  existing.email = keptText("email");
  existing.reference = keptText("reference");
  existing.notes = keptText("notes");
  existing.addressLine1 = addressLine1;
  existing.addressLine2 = addressLine2;
  existing.city = city;
  existing.state = state;
  existing.postalCode = postalCode;
  existing.address = formattedAddress || legacyAddress;
  return { name: displayName };
}
