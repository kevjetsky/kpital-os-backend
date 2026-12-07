import { Entry } from "../../models/Entry.js";
import { asyncHandler } from "../../utils.js";
import { entryIdParam } from "../body.js";
import { attachRefundLinks } from "../refundLinks.js";
import { createEntryRecord, deleteEntryRecord, updateEntryRecord } from "../records.js";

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
  const { entry, error } = await createEntryRecord(req.accountId, req.body);
  if (error) return res.status(400).json({ message: error });
  return res.status(201).json(entry);
});

export const update = asyncHandler(async (req, res) => {
  const entryId = entryIdParam(req);
  if (!entryId) return invalidId(res);
  const existing = await Entry.findOne({ _id: entryId, accountId: req.accountId });
  if (!existing) return notFound(res);
  const { entry, error } = await updateEntryRecord(req.accountId, existing, req.body, entryId);
  if (error) return res.status(400).json({ message: error });
  return res.json(entry);
});

export const remove = asyncHandler(async (req, res) => {
  const entryId = entryIdParam(req);
  if (!entryId) return invalidId(res);
  const deleted = await deleteEntryRecord(req.accountId, entryId);
  if (!deleted) return notFound(res);
  return res.json({ ok: true });
});
