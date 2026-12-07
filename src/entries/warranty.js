import { Entry } from "../models/Entry.js";
import { Settings } from "../models/Settings.js";
import { sendWarrantySms, warrantyWindow } from "../services/warrantySmsService.js";
import { generateWarrantyNumber } from "../utils.js";
import { WARRANTY_DAYS } from "../constants.js";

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
// status. Deliberately independent of whether SMS is switched on: the code is
// what the customer quotes when they call, so it has to exist even for accounts
// that never text anyone.
//
// The code is only minted on completion, not at booking, so records that are
// created and cancelled don't burn codes, and the warranty clock starts when
// the work actually finished.
export async function assignWarrantyOnCompletion(accountId, entry, smsSettings) {
  if (entry.warrantyNumber) return entry;
  const types = smsSettings?.entryTypes?.length ? smsSettings.entryTypes : ["Repair"];
  if (!types.includes(entry.type)) return entry;

  const { start, end } = warrantyWindow(new Date(), WARRANTY_DAYS);
  entry.warrantyStartsAt = start;
  entry.warrantyEndsAt = end;

  // Out of attempts leaves the code empty rather than blocking the save. The
  // record still completes; the text is skipped and visible as such.
  const number = await unusedWarrantyNumber(accountId);
  if (number) entry.warrantyNumber = number;
  return entry;
}

// Fires the warranty text after a record is saved. Never throws and never
// blocks the response on a carrier error — the record save is the user's
// action, and a texting failure must not undo it.
export async function dispatchWarrantySms(accountId, entry) {
  try {
    const account = await Settings.findById(accountId).select("sms").lean();
    if (!account?.sms?.enabled) return;
    await sendWarrantySms(accountId, entry, account.sms);
  } catch (error) {
    console.error("Warranty SMS dispatch failed:", error);
  }
}

// The account's SMS settings, which decide which record types get a warranty.
export async function smsSettingsFor(accountId) {
  const account = await Settings.findById(accountId).select("sms").lean();
  return account?.sms;
}
