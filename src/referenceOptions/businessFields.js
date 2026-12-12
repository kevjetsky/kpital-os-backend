// Business (B2B account) profile fields, read from a create or update request.
import { MAX_PAYMENT_TERMS_DAYS } from "../constants.js";
import { formatCustomerAddress, formatPhone, normalizeAddressField, normalizePhoneKey, startOfUtcDay } from "../utils.js";

// Business (B2B account) fields. Anything the request leaves out keeps the
// stored value, so a partial update never blanks the rest of the profile.
// Returns { fields, error }.
export function readBusinessFields(body, existing = {}) {
  const has = (field) => Object.prototype.hasOwnProperty.call(body || {}, field);
  const text = (field) => (has(field) ? String(body[field] || "").trim() : (existing[field] || ""));
  const addressPart = (field) => (has(field) ? normalizeAddressField(body[field]) : (existing[field] || ""));

  const addressLine1 = addressPart("addressLine1");
  const addressLine2 = addressPart("addressLine2");
  const city = addressPart("city");
  const state = addressPart("state");
  const postalCode = addressPart("postalCode");
  const phone = formatPhone(text("phone"));

  let paymentTermsDays = Number(existing.paymentTermsDays) || 0;
  if (has("paymentTermsDays")) {
    const raw = body.paymentTermsDays;
    paymentTermsDays = raw === null || raw === "" ? 0 : Number(raw);
    if (!Number.isInteger(paymentTermsDays) || paymentTermsDays < 0 || paymentTermsDays > MAX_PAYMENT_TERMS_DAYS) {
      return { fields: null, error: `Payment terms must be a whole number of days from 0 to ${MAX_PAYMENT_TERMS_DAYS}.` };
    }
  }

  let taxExemptExpiresAt = existing.taxExemptExpiresAt || null;
  if (has("taxExemptExpiresAt")) {
    const raw = body.taxExemptExpiresAt;
    if (raw === null || String(raw).trim() === "") {
      taxExemptExpiresAt = null;
    } else {
      const parsed = new Date(raw);
      if (Number.isNaN(parsed.getTime())) {
        return { fields: null, error: "Certificate expiry must be a valid date." };
      }
      taxExemptExpiresAt = startOfUtcDay(parsed);
    }
  }

  return {
    error: null,
    fields: {
      contactName: text("contactName"),
      phone,
      phoneKey: normalizePhoneKey(phone),
      email: text("email"),
      addressLine1,
      addressLine2,
      city,
      state,
      postalCode,
      address: formatCustomerAddress({ addressLine1, addressLine2, city, state, postalCode }) || text("address"),
      taxExempt: has("taxExempt") ? Boolean(body.taxExempt) : Boolean(existing.taxExempt),
      taxExemptId: text("taxExemptId"),
      taxExemptExpiresAt,
      paymentTermsDays,
      notes: text("notes")
    }
  };
}

