import mongoose from "mongoose";
import { RecurringEntry } from "../../models/RecurringEntry.js";
import { Settings } from "../../models/Settings.js";
import { asyncHandler } from "../../utils.js";
import { sendToAccount } from "../../services/notificationService.js";
import { postDueForRecurring, postAllDue } from "../../services/recurringService.js";

// Manually post any occurrences due right now for a single template.
export const runOne = asyncHandler(async (req, res) => {
  const id = String(req.params?.id || "").trim();
  if (!mongoose.Types.ObjectId.isValid(id)) {
    return res.status(400).json({ message: "Invalid recurring entry id." });
  }
  const recurring = await RecurringEntry.findOne({ _id: id, accountId: req.accountId });
  if (!recurring) {
    return res.status(404).json({ message: "Recurring entry not found." });
  }
  const created = await postDueForRecurring(recurring);
  return res.json({ posted: created.length, recurring, entries: created });
});

// Cron-triggered: post everything due across all templates.
export const runDue = asyncHandler(async (_req, res) => {
  const summary = await postAllDue();

  // Notify each owner about their own auto-posted entries. Grouping by account
  // matters: a single broadcast would push one business's rent and payroll
  // template names to every other business's devices.
  if (summary.totalPosted > 0) {
    const postedByAccount = new Map();
    for (const detail of summary.details) {
      if (!detail.accountId) continue;
      const names = postedByAccount.get(detail.accountId) || [];
      names.push(detail.name);
      postedByAccount.set(detail.accountId, names);
    }

    for (const [accountId, names] of postedByAccount) {
      const settings = await Settings.findById(accountId).select("notificationPrefs");
      if (settings?.notificationPrefs?.recurringPosted === false) continue;

      const label = names.join(", ");
      await sendToAccount(accountId, {
        title: "Recurring entries posted",
        body: names.length === 1 ? `Auto-posted: ${label}.` : `Auto-posted ${names.length} entries: ${label}.`,
        url: "/",
        tag: "recurring-posted"
      });
    }
  }

  return res.json({ ok: true, ...summary });
});
