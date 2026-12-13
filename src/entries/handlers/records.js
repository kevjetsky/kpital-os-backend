import { Entry } from "../../models/Entry.js";
import { asyncHandler } from "../../utils.js";
import { entryIdParam } from "../body.js";
import { attachRefundLinks } from "../refundLinks.js";
import { createEntryRecord, deleteEntryRecord, updateEntryRecord } from "../records.js";
import { checkFiledPeriod } from "../../tax/filedGuard.js";

// Confirmed in the body on a save, or in the query on a delete (which has no body).
const confirmed = (req) => req.body?.confirmFiledPeriod === true || req.query?.confirmFiledPeriod === "1";
const guard = (req) => ({ guardFiled: true, confirmFiled: confirmed(req) });
const failed = (res, result) =>
  result.code === "filed_period"
    ? res.status(409).json({ message: result.error, code: "filed_period", period: result.period })
    : res.status(400).json({ message: result.error });

const invalidId = (res) => res.status(400).json({ message: "Invalid entry id." });
const notFound = (res) => res.status(404).json({ message: "Entry not found." });

// GET /api/entries/:id — one record, as the lists send it.
export const getOne = asyncHandler(async (req, res) => {
  const entryId = entryIdParam(req);
  if (!entryId) return invalidId(res);
  const entry = await Entry.findOne({ _id: entryId, accountId: req.accountId }).lean();
  if (!entry) return notFound(res);
  const [withLinks] = await attachRefundLinks(req.accountId, [entry]);
  return res.json(withLinks);
});

export const create = asyncHandler(async (req, res) => {
  const result = await createEntryRecord(req.accountId, req.body, guard(req));
  if (result.error) return failed(res, result);
  return res.status(201).json(result.entry);
});

export const update = asyncHandler(async (req, res) => {
  const entryId = entryIdParam(req);
  if (!entryId) return invalidId(res);
  const existing = await Entry.findOne({ _id: entryId, accountId: req.accountId });
  if (!existing) return notFound(res);
  const result = await updateEntryRecord(req.accountId, existing, req.body, entryId, guard(req));
  if (result.error) return failed(res, result);
  return res.json(result.entry);
});

export const remove = asyncHandler(async (req, res) => {
  const entryId = entryIdParam(req);
  if (!entryId) return invalidId(res);
  if (!confirmed(req)) {
    const existing = await Entry.findOne({ _id: entryId, accountId: req.accountId }).lean();
    const conflict = existing ? await checkFiledPeriod(req.accountId, { before: existing }) : null;
    if (conflict) return res.status(409).json({ message: conflict.message, code: "filed_period", period: conflict.period });
  }
  const deleted = await deleteEntryRecord(req.accountId, entryId);
  if (!deleted) return notFound(res);
  return res.json({ ok: true });
});
