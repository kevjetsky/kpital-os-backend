import mongoose from "mongoose";
import { RecurringEntry } from "../../models/RecurringEntry.js";
import { asyncHandler } from "../../utils.js";

export const list = asyncHandler(async (req, res) => {
  const items = await RecurringEntry.find({ accountId: req.accountId })
    .sort({ active: -1, nextRunDate: 1 })
    .lean();
  return res.json(items);
});

export const remove = asyncHandler(async (req, res) => {
  const id = String(req.params?.id || "").trim();
  if (!mongoose.Types.ObjectId.isValid(id)) {
    return res.status(400).json({ message: "Invalid recurring entry id." });
  }
  const deleted = await RecurringEntry.findOneAndDelete({ _id: id, accountId: req.accountId });
  if (!deleted) {
    return res.status(404).json({ message: "Recurring entry not found." });
  }
  return res.json({ ok: true });
});
