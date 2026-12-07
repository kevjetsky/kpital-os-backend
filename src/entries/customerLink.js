import { ReferenceOption } from "../models/ReferenceOption.js";
import {
  deriveCustomerName,
  findCustomerByContact,
  isPlaceholderName,
  normalizeInstagramHandle,
  normalizeOptionName,
  normalizePhoneKey,
  splitName
} from "../utils.js";

// Contact details an existing customer was missing, plus the lookup keys for
// what was typed. Never overwrites what is already on file.
function missingContactFills(customer, { phone, instagram }) {
  const fills = {};
  if (phone && !customer.phone) fills.phone = phone;
  if (instagram && !customer.instagram) fills.instagram = instagram;
  if (phone) fills.phoneKey = normalizePhoneKey(phone);
  if (instagram) fills.instagramKey = normalizeInstagramHandle(instagram);
  return fills;
}

// A customer picked on the record gets the phone or Instagram it was missing.
export async function backfillCustomerContact(accountId, option, { phone, instagram }) {
  const fills = missingContactFills(option, { phone, instagram });
  if (Object.keys(fills).length > 0) {
    await ReferenceOption.updateOne({ _id: option._id, accountId }, { $set: fills });
  }
}

// Fills a matched customer's blanks. A customer first saved under their phone
// number gets their real name once one is typed; a real name is never replaced.
async function fillMatchedCustomer(accountId, match, { name, phone, instagram, email, address }) {
  const fills = missingContactFills(match, { phone, instagram });
  if (email && !match.email) fills.email = email;
  // Remembered so the customer's next record starts with their address (and
  // area) without it being typed again.
  if (address && !match.address) fills.address = address;
  const namesThem = name && !isPlaceholderName(name, phone, instagram);
  const nameFills =
    namesThem && isPlaceholderName(match.name, match.phone, match.instagram)
      ? { name, normalizedName: normalizeOptionName(name), ...splitName(name) }
      : {};
  if (Object.keys(fills).length > 0 || Object.keys(nameFills).length > 0) {
    try {
      await ReferenceOption.updateOne({ _id: match._id, accountId }, { $set: { ...fills, ...nameFills } });
    } catch (error) {
      // Another customer already has that name; keep the contact fills only.
      if (error?.code !== 11000) throw error;
      await ReferenceOption.updateOne({ _id: match._id, accountId }, { $set: fills });
      return { ...match, ...fills };
    }
  }
  return { ...match, ...fills, ...nameFills };
}

async function createCustomer(accountId, { name, phone, instagram, email, address, reference }) {
  const baseName = deriveCustomerName(name, phone, instagram);
  const payload = {
    accountId,
    kind: "customer",
    name: baseName,
    normalizedName: normalizeOptionName(baseName),
    ...(isPlaceholderName(baseName, phone, instagram) ? {} : splitName(baseName)),
    phone: phone || "",
    phoneKey: normalizePhoneKey(phone),
    instagram: instagram || "",
    instagramKey: normalizeInstagramHandle(instagram),
    email: email || "",
    address: address || "",
    reference: reference || ""
  };

  try {
    const created = await ReferenceOption.create(payload);
    return created.toObject();
  } catch (error) {
    if (error?.code !== 11000) throw error;
    // The typed name collides with a different customer; disambiguate it with
    // the contact info so the record can still be saved.
    const fallbackName = `${baseName} (${phone || `@${instagram}`})`;
    const created = await ReferenceOption.create({
      ...payload,
      name: fallbackName,
      normalizedName: normalizeOptionName(fallbackName)
    });
    return created.toObject();
  }
}

// Every phone number or Instagram handle that lands on a record becomes a
// customer: link to an existing match, otherwise create one automatically.
// Returns the (lean) customer document the record should link to.
export async function linkOrCreateCustomer(accountId, contact) {
  const match = await findCustomerByContact(accountId, contact.phone, contact.instagram);
  if (match) return fillMatchedCustomer(accountId, match, contact);
  return createCustomer(accountId, contact);
}
