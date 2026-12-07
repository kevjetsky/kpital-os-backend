import mongoose from "mongoose";

// Whether the request named a field at all, even to clear it. On an update a
// field left out keeps its stored value; one sent empty is cleared.
export function bodyHas(body, key) {
  return Object.prototype.hasOwnProperty.call(body || {}, key);
}

export function isObjectId(value) {
  return mongoose.Types.ObjectId.isValid(value);
}

// The record id from the URL, or null when it is not a valid id.
export function entryIdParam(req) {
  const entryId = String(req.params?.id || "").trim();
  return isObjectId(entryId) ? entryId : null;
}

// "true" and "1" switch a query flag on.
export function isTruthyFlag(value) {
  return ["true", "1"].includes(String(value || "").toLowerCase());
}

// Escapes typed search text so it is matched literally, case ignored.
export function searchRegex(text) {
  return new RegExp(String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
}
