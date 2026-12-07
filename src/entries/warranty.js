import { Entry } from "../models/Entry.js";
import { generateWarrantyNumber } from "../utils.js";
import { WARRANTY_DAYS, WARRANTY_ENTRY_TYPES } from "../constants.js";

// Statuses that mean the work is finished and the warranty clock should start.
const COMPLETION_STATUSES = ["Completed", "Paid"];

export function isCompletionStatus(status) {
  return COMPLETION_STATUSES.includes(String(status || ""));
}

/** Warranty window for a job completed on `completedAt`. */
export function warrantyWindow(completedAt, days = WARRANTY_DAYS) {
  const start = new Date(completedAt);
  const end = new Date(start.getTime());
  end.setUTCDate(end.getUTCDate() + days);
  return { start, end };
}

// Codes are random, so a collision is possible if rare. Retry a few times
// rather than failing the customer's record save over it. Returns "" when out
// of attempts.
async function unusedWarrantyNumber(accountId) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const candidate = generateWarrantyNumber();
    const taken = await Entry.findOne({ accountId, warrantyNumber: candidate }).select("_id").lean();
    if (!taken) return candidate;
  }
  return "";
}

// Assigns the warranty code and window the first time a job reaches a finished
// status. The code is what the customer quotes when they call, and it is
// printed on the invoice.
//
// The code is only minted on completion, not at booking, so records that are
// created and cancelled don't burn codes, and the warranty clock starts when
// the work actually finished.
export async function assignWarrantyOnCompletion(accountId, entry) {
  if (entry.warrantyNumber) return entry;
  if (!WARRANTY_ENTRY_TYPES.includes(entry.type)) return entry;

  const { start, end } = warrantyWindow(new Date(), WARRANTY_DAYS);
  entry.warrantyStartsAt = start;
  entry.warrantyEndsAt = end;

  // Out of attempts leaves the code empty rather than blocking the save.
  const number = await unusedWarrantyNumber(accountId);
  if (number) entry.warrantyNumber = number;
  return entry;
}
