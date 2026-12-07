import { Entry } from "../models/Entry.js";
import { nextInvoiceNumber } from "../models/InvoiceCounter.js";
import { isCompletionStatus } from "../services/warrantySmsService.js";
import { deleteReceipt } from "../services/receiptService.js";
import { withTransaction } from "../utils.js";
import { INVOICED_ENTRY_TYPES } from "../constants.js";
import { resolveEntryInput } from "./input/resolveEntryInput.js";
import { reconcileInventoryUsage } from "./inventoryUsage.js";
import { assignWarrantyOnCompletion, dispatchWarrantySms, smsSettingsFor } from "./warranty.js";

// Taken inside the save's transaction, so a save that fails gives its number
// back instead of leaving a gap.
const invoiceNumberFor = (accountId, type, session) =>
  INVOICED_ENTRY_TYPES.includes(type) ? nextInvoiceNumber(accountId, session) : Promise.resolve("");

// A record can be booked straight to Completed/Paid (walk-in paid on the
// spot), so the warranty has to be assigned on create too, not only on update.
async function warrantyForNewRecord(accountId, values) {
  const warranty = { warrantyNumber: "", warrantyStartsAt: null, warrantyEndsAt: null };
  const smsSettings = await smsSettingsFor(accountId);
  if (!isCompletionStatus(values.status)) return warranty;
  const draft = { type: values.type, warrantyNumber: "" };
  await assignWarrantyOnCompletion(accountId, draft, smsSettings);
  return {
    warrantyNumber: draft.warrantyNumber,
    warrantyStartsAt: draft.warrantyStartsAt || null,
    warrantyEndsAt: draft.warrantyEndsAt || null
  };
}

// Creates a record exactly as the record form does (invoice number, warranty, customer, parts), so
// other features can log one too, such as Stick Drift's "Log record". Returns { entry } or { error }.
export async function createEntryRecord(accountId, body) {
  const input = await resolveEntryInput(accountId, body ?? {});
  if (input.error) return { error: input.error };
  const { values } = input;
  const warranty = await warrantyForNewRecord(accountId, values);

  let entry;
  await withTransaction(async (session) => {
    const invoiceNumber = await invoiceNumberFor(accountId, values.type, session);
    [entry] = await Entry.create([{ accountId, ...values, ...warranty, invoiceNumber }], { session });
    await reconcileInventoryUsage(accountId, [], values.inventoryUsage, `Used on record ${entry._id}`, session);
  });

  if (isCompletionStatus(values.status)) {
    await dispatchWarrantySms(accountId, entry);
  }

  return { entry };
}

// Applies an edit to a loaded record and saves it. Returns { entry } or { error }.
export async function updateEntryRecord(accountId, existing, body, entryId = String(existing._id)) {
  // Captured before the document is mutated below: this is the only point at
  // which the pre-update status is still readable, and it decides whether this
  // save is the transition that starts the warranty.
  const wasComplete = isCompletionStatus(existing.status);

  const input = await resolveEntryInput(accountId, body ?? {}, { existing, entryId });
  if (input.error) return { error: input.error };
  const { values, previousUsage } = input;

  // A new due date is a new deadline, so it earns its own overdue reminder.
  if (String(existing.dueDate || "") !== String(values.dueDate || "")) {
    existing.overdueNotified = false;
  }
  // suppressSms is applied before the dispatch below, so unticking the box on
  // the same save that completes the job lets the text go out.
  Object.assign(existing, values);

  const nowComplete = isCompletionStatus(existing.status);
  const smsSettings = await smsSettingsFor(accountId);
  if (nowComplete) {
    // Runs on any save while complete, not just the transition, so a record
    // that was completed before this feature existed picks up a warranty code
    // the next time it is touched. assignWarrantyOnCompletion is a no-op once
    // a code exists, so the number and dates never move.
    await assignWarrantyOnCompletion(accountId, existing, smsSettings);
  }

  await withTransaction(async (session) => {
    // A record that becomes a sale, repair or refund gets its invoice number then.
    if (!existing.invoiceNumber) {
      existing.invoiceNumber = await invoiceNumberFor(accountId, existing.type, session);
    }
    existing.$session(session);
    await existing.save({ session });
    await reconcileInventoryUsage(accountId, previousUsage, values.inventoryUsage, `Updated record ${existing._id}`, session);
  });

  // Only the crossing into a finished status texts the customer. Later edits to
  // an already-complete record must stay silent; the SmsMessage unique index is
  // the backstop if this condition is ever wrong.
  if (nowComplete && !wasComplete) {
    await dispatchWarrantySms(accountId, existing);
  }

  return { entry: existing };
}

// Deletes a record, puts its parts back in stock and unlinks refunds that
// pointed at it. Returns the deleted record, or null when there was none.
export async function deleteEntryRecord(accountId, entryId) {
  let deleted;
  await withTransaction(async (session) => {
    deleted = await Entry.findOneAndDelete({ _id: entryId, accountId }, { session });
    if (!deleted) return;
    await reconcileInventoryUsage(accountId, deleted.inventoryUsage || [], [], `Deleted record ${deleted._id}`, session);
    // Any refund that pointed at this record would otherwise reference a
    // record that no longer exists. The refund itself stays — the money did
    // leave — it just loses the link.
    await Entry.updateMany({ accountId, refundOf: deleted._id }, { $set: { refundOf: null } }, { session });
  });
  // The record is gone; its receipt photo goes with it.
  if (deleted?.receipt?.path) await deleteReceipt(deleted.receipt.path);
  return deleted || null;
}
