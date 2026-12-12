import { formatPhone, normalizeInstagramHandle, resolveReferenceOption } from "../../utils.js";
import { CUSTOMER_REQUIRED_ENTRY_TYPES } from "../../constants.js";
import { bodyHas } from "../body.js";
import { backfillCustomerContact, linkOrCreateCustomer } from "../customerLink.js";
import { businessAsCustomer } from "./b2b.js";

const TEXT_FIELDS = ["customerName", "customerPhone", "customerEmail", "customerAddress", "customerReference"];
const TOUCHING_FIELDS = ["customerOptionId", "customerName", "customerPhone", "customerInstagram", "customerEmail"];

// The customer fields the record starts from: what it already has (unless it
// is leaving B2B, which drops the business's details), or the business's own.
function startingCustomer(existing, b2b) {
  const leavingB2B = Boolean(existing?.isB2B) && !b2b.isB2B;
  const kept = existing && !leavingB2B ? existing : {};
  const customer = {
    customerName: kept.customerName || "",
    customerPhone: kept.customerPhone || "",
    customerInstagram: normalizeInstagramHandle(kept.customerInstagram),
    customerEmail: kept.customerEmail || "",
    customerAddress: kept.customerAddress || "",
    customerReference: kept.customerReference || "",
    customerOptionId: !b2b.isB2B && existing?.customerOptionId ? String(existing.customerOptionId) : null
  };
  return b2b.business ? { ...customer, ...businessAsCustomer(b2b.business) } : customer;
}

// What the request typed over the stored values. Renaming the customer without
// naming a profile unlinks the old profile.
function applyTyped(customer, body, sent) {
  for (const key of TEXT_FIELDS) {
    if (sent(key)) customer[key] = String(body[key] || "").trim();
  }
  if (sent("customerPhone")) customer.customerPhone = formatPhone(customer.customerPhone);
  if (sent("customerInstagram")) customer.customerInstagram = normalizeInstagramHandle(body.customerInstagram);
  if (sent("customerName") && !sent("customerOptionId")) customer.customerOptionId = null;
}

// Unlinked: whatever the request did not restate goes with the link.
function unlink(customer, sent) {
  customer.customerOptionId = null;
  for (const key of [...TEXT_FIELDS, "customerInstagram"]) {
    if (!sent(key)) customer[key] = "";
  }
}

// Typed values win over the profile's; the profile fills the blanks.
function fillFromProfile(customer, option, optionId, sent) {
  const typed = (key) => sent(key) && customer[key];
  customer.customerOptionId = optionId;
  customer.customerName = typed("customerName") ? customer.customerName : option.name;
  customer.customerPhone = typed("customerPhone") ? customer.customerPhone : option.phone || "";
  customer.customerInstagram = typed("customerInstagram")
    ? customer.customerInstagram
    : normalizeInstagramHandle(option.instagram);
  customer.customerEmail = typed("customerEmail") ? customer.customerEmail : option.email || "";
  customer.customerAddress = typed("customerAddress") ? customer.customerAddress : option.address || "";
  customer.customerReference = typed("customerReference") ? customer.customerReference : option.reference || "";
}

// The profile the request picked (or cleared). Returns { error } on a bad id.
async function applyPickedProfile(accountId, customer, body, sent) {
  const picked = await resolveReferenceOption(accountId, "customer", body.customerOptionId);
  if (picked.error) return { error: picked.error };
  if (!picked.option) {
    unlink(customer, sent);
    return { error: null };
  }
  fillFromProfile(customer, picked.option, picked.optionId, sent);
  await backfillCustomerContact(accountId, picked.option, {
    phone: customer.customerPhone,
    instagram: customer.customerInstagram
  });
  return { error: null };
}

// A phone or Instagram with no profile links to (or creates) one; the profile
// fills in whatever the record left blank.
async function linkByContact(accountId, customer) {
  const linked = await linkOrCreateCustomer(accountId, {
    name: customer.customerName,
    phone: customer.customerPhone,
    instagram: customer.customerInstagram,
    email: customer.customerEmail,
    address: customer.customerAddress,
    reference: customer.customerReference
  });
  customer.customerOptionId = String(linked._id);
  customer.customerName = customer.customerName || linked.name;
  customer.customerPhone = customer.customerPhone || linked.phone || "";
  customer.customerInstagram = customer.customerInstagram || normalizeInstagramHandle(linked.instagram);
  customer.customerEmail = customer.customerEmail || linked.email || "";
  customer.customerAddress = customer.customerAddress || linked.address || "";
  customer.customerReference = customer.customerReference || linked.reference || "";
}

// With no name and no way to reach them there is no customer: the rest goes.
function dropOrphanDetails(customer) {
  if (customer.customerName || customer.customerPhone || customer.customerInstagram) return;
  customer.customerEmail = "";
  customer.customerAddress = "";
  customer.customerReference = "";
  customer.customerOptionId = null;
}

// The customer on the record. On a B2B record the customer fields come from the
// business, so whatever the request says about the customer is ignored.
// Returns the seven customer fields, or { error }.
export async function resolveCustomerFields(accountId, body, { type, b2b, existing = null }) {
  const customerBody = b2b.isB2B ? {} : body;
  const sent = (key) => bodyHas(customerBody, key);
  const customer = startingCustomer(existing, b2b);
  const touched = TOUCHING_FIELDS.some(sent);

  applyTyped(customer, customerBody, sent);
  if (sent("customerOptionId")) {
    const picked = await applyPickedProfile(accountId, customer, customerBody, sent);
    if (picked.error) return { error: picked.error };
  }
  if (!b2b.isB2B && !customer.customerOptionId && (customer.customerPhone || customer.customerInstagram)) {
    await linkByContact(accountId, customer);
  }

  // A new record always needs a way to reach the customer. An update only
  // checks when it touches customer data, so status/amount tweaks on legacy
  // records keep working.
  const unreachable = !customer.customerPhone && !customer.customerInstagram;
  if (!b2b.isB2B && (!existing || touched) && CUSTOMER_REQUIRED_ENTRY_TYPES.includes(type) && unreachable) {
    return { error: `A customer phone number or Instagram username is required for ${type} records.` };
  }

  dropOrphanDetails(customer);
  return { customer, error: null };
}
