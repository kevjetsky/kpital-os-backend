import { Entry } from "../../models/Entry.js";
import { bodyHas, isObjectId } from "../body.js";

// A link from this record to another of the account's records (the job a
// callback reworks, the sale a refund reverses), read from body[field].
// Returns { linked: true, id | null, original } when the request sets or clears
// it, { linked: false } when it leaves it alone, or { error }.
export async function readLinkedRecord(accountId, body, field, { selfId, selfError }) {
  if (!bodyHas(body, field)) return { linked: false, error: null };
  const raw = body[field] === null ? "" : String(body[field] || "").trim();
  if (!raw) return { linked: true, id: null, original: null, error: null };
  if (!isObjectId(raw)) return { error: `Invalid ${field} entry id.` };
  if (selfId && raw === String(selfId)) return { error: selfError };
  const original = await Entry.findOne({ _id: raw, accountId }).lean();
  if (!original) return { error: `Original entry for ${field} not found.` };
  return { linked: true, id: raw, original, error: null };
}
