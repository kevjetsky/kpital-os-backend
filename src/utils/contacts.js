import { ReferenceOption } from "../models/ReferenceOption.js";

export function normalizeOptionName(name) {
  return String(name || "").trim().toLowerCase();
}

export function normalizeAddressField(value) {
  return String(value || "").trim();
}

// Digits-only key used to match phone numbers regardless of formatting.
// A leading US country code is dropped so "+1 (555) 123-4567" matches "5551234567".
export function normalizePhoneKey(value) {
  const digits = String(value || "").replace(/\D+/g, "");
  if (digits.length === 11 && digits.startsWith("1")) {
    return digits.slice(1);
  }
  return digits;
}

// The one phone format used everywhere (Kpital OS, the booking site, emails):
// "(346) 555-0123". Anything that isn't a 10-digit US number (a number abroad,
// one with an extension) is kept as typed. Mirrors the app's lib/phone.ts.
export function formatPhone(value) {
  const raw = String(value ?? "").trim();
  if (/^\+\s*[02-9]/.test(raw)) return raw;
  const national = normalizePhoneKey(raw);
  return national.length === 10 ? `(${national.slice(0, 3)}) ${national.slice(3, 6)}-${national.slice(6)}` : raw;
}

// E.164 for US numbers (+15125550142). Returns "" if
// the number isn't a plausible US 10-digit line, so callers can skip rather than
// hand the carrier something it will reject and bill for.
export function toE164US(value) {
  const digits = String(value || "").replace(/\D+/g, "");
  const national = digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
  if (national.length !== 10) return "";
  // US area codes and exchange codes never start with 0 or 1.
  if (national[0] === "0" || national[0] === "1") return "";
  if (national[3] === "0" || national[3] === "1") return "";
  return `+1${national}`;
}

// Canonical Instagram handle: lowercase, no leading @, profile URLs unwrapped.
export function normalizeInstagramHandle(value) {
  let handle = String(value || "").trim().toLowerCase();
  handle = handle.replace(/^(https?:\/\/)?(www\.)?instagram\.com\//, "");
  handle = handle.replace(/^@+/, "");
  handle = handle.split(/[/?#\s]/)[0];
  return handle;
}

// Customers are identified by phone or Instagram; the name is only a label.
// When no name is given, fall back to whichever identifier exists.
// "Jordan Alvarez Jr" -> { firstName: "Jordan", lastName: "Alvarez Jr" }.
export function splitName(name) {
  const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
  return { firstName: parts[0] || "", lastName: parts.slice(1).join(" ") };
}

// A customer saved before anyone typed a name carries their phone or @handle in
// its place. That one may be replaced by a real name; a real one never is.
export function isPlaceholderName(name, phone, instagram) {
  const trimmed = String(name || "").trim();
  if (!trimmed) return true;
  if (trimmed === String(phone || "").trim()) return true;
  const phoneKey = normalizePhoneKey(phone);
  if (phoneKey && /^[\d\s().+-]+$/.test(trimmed) && normalizePhoneKey(trimmed) === phoneKey) return true;
  const handle = normalizeInstagramHandle(instagram);
  return Boolean(handle) && trimmed === `@${handle}`;
}

export function deriveCustomerName(name, phone, instagram) {
  const trimmedName = String(name || "").trim();
  if (trimmedName) return trimmedName;
  const trimmedPhone = String(phone || "").trim();
  if (trimmedPhone) return trimmedPhone;
  const handle = normalizeInstagramHandle(instagram);
  return handle ? `@${handle}` : "";
}

export function formatCustomerAddress(parts) {
  const line1 = normalizeAddressField(parts.addressLine1);
  const line2 = normalizeAddressField(parts.addressLine2);
  const city = normalizeAddressField(parts.city);
  const state = normalizeAddressField(parts.state);
  const postalCode = normalizeAddressField(parts.postalCode);

  const street = [line1, line2].filter(Boolean).join(", ");
  const locality = [city, [state, postalCode].filter(Boolean).join(" ")].filter(Boolean).join(", ");

  return [street, locality].filter(Boolean).join(", ");
}

// Finds an existing customer whose phone or Instagram matches the given
// contact info. Matching is done in memory with normalized keys so legacy
// records with formatted phone numbers still match.
export async function findCustomerByContact(accountId, phone, instagram, excludeId = null) {
  const phoneKey = normalizePhoneKey(phone);
  const instagramKey = normalizeInstagramHandle(instagram);
  if (!phoneKey && !instagramKey) return null;

  const directFilters = [];
  if (phoneKey) directFilters.push({ phoneKey });
  if (instagramKey) directFilters.push({ instagramKey });
  const direct = await ReferenceOption.findOne({
    accountId,
    kind: "customer",
    ...(excludeId ? { _id: { $ne: excludeId } } : {}),
    $or: directFilters
  }).lean();
  if (direct) return direct;

  // Compatibility fallback for customers created before normalized keys were
  // introduced. Updated records are backfilled and use the indexed path.
  const customers = await ReferenceOption.find({ accountId, kind: "customer" }).lean();
  return (
    customers.find((customer) => {
      if (excludeId && String(customer._id) === String(excludeId)) return false;
      const candidatePhone = normalizePhoneKey(customer.phone);
      const candidateInstagram = normalizeInstagramHandle(customer.instagram);
      if (phoneKey && candidatePhone && candidatePhone === phoneKey) return true;
      if (instagramKey && candidateInstagram && candidateInstagram === instagramKey) return true;
      return false;
    }) || null
  );
}
