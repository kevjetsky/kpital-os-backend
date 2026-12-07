import { bodyHas } from "../body.js";
import { readLinkedRecord } from "./linkedRecord.js";

// Validates the warranty-callback fields on create/update. Returns
// { isWarrantyCallback, callbackOf, callbackReason, error }.
export async function resolveCallbackFields(accountId, body, { selfId = null, existing = null } = {}) {
  let isWarrantyCallback = existing ? !!existing.isWarrantyCallback : false;
  let callbackOf = existing?.callbackOf ? String(existing.callbackOf) : null;
  let callbackReason = existing?.callbackReason || "";

  if (bodyHas(body, "callbackReason")) {
    callbackReason = String(body.callbackReason || "").trim();
  }
  if (bodyHas(body, "isWarrantyCallback")) {
    isWarrantyCallback = Boolean(body.isWarrantyCallback);
  }

  const link = await readLinkedRecord(accountId, body, "callbackOf", {
    selfId,
    selfError: "An entry cannot be a callback of itself."
  });
  if (link.error) return { error: link.error };
  if (link.linked) {
    callbackOf = link.id;
    // Linking to an original job implies this record is a callback.
    if (link.id) isWarrantyCallback = true;
  }

  if (!isWarrantyCallback) {
    callbackOf = null;
    callbackReason = "";
  }

  return { isWarrantyCallback, callbackOf, callbackReason, error: null };
}
