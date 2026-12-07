import mongoose from "mongoose";
import { ENTRY_STATUSES, PAYMENT_METHODS, PRODUCT_SERVICE_TYPES } from "../constants.js";

// Crockford-style base32 minus I, L, O and U: the customer reads this code back
// over the phone, so it must not contain characters that are ambiguous when
// spoken or written (I/1, O/0), and dropping U avoids accidental profanity.
const WARRANTY_CODE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const WARRANTY_CODE_LENGTH = 6;

export function generateWarrantyNumber(randomInt = (max) => Math.floor(Math.random() * max)) {
  let code = "";
  for (let i = 0; i < WARRANTY_CODE_LENGTH; i += 1) {
    code += WARRANTY_CODE_ALPHABET[randomInt(WARRANTY_CODE_ALPHABET.length)];
  }
  return code;
}

// Accepts what a customer might read back — lowercase, spaces, dashes, and the
// classic O/0 and I/1 mix-ups — and returns the canonical stored form.
export function normalizeWarrantyNumber(value) {
  return String(value || "")
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, "")
    .replace(/O/g, "0")
    .replace(/[IL]/g, "1")
    .replace(/U/g, "V");
}

export function toPaymentMethod(value) {
  const key = String(value || "").trim().toLowerCase().replace(/[\s_-]+/g, "");
  if (!key) return "";
  return PAYMENT_METHODS.find((method) => method.toLowerCase().replace(/\s+/g, "") === key) || "";
}

export function toProductServiceType(value) {
  const next = String(value || "").trim().toLowerCase();
  return PRODUCT_SERVICE_TYPES.includes(next) ? next : "";
}

export function toStatus(value) {
  const next = String(value || "").trim();
  return ENTRY_STATUSES.includes(next) ? next : "";
}

export function parsePaginationValue(rawValue, fallback) {
  if (rawValue === undefined) {
    return fallback;
  }

  const parsed = Number.parseInt(String(rawValue), 10);
  if (!Number.isFinite(parsed) || parsed < 1) {
    return null;
  }

  return parsed;
}

export function parseOptionalObjectId(rawValue) {
  if (rawValue === undefined) {
    return undefined;
  }

  if (rawValue === null || String(rawValue).trim() === "") {
    return null;
  }

  const value = String(rawValue).trim();
  if (!mongoose.Types.ObjectId.isValid(value)) {
    return "invalid";
  }

  return value;
}
