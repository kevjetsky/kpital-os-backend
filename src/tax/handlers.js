// HTTP handlers for the Tax Report's planner: what's due, the year overview,
// the owner's tax profile, federal payments, the mileage log, the expense
// review and the receipts download.
import mongoose from "mongoose";
import { Entry } from "../models/Entry.js";
import { FederalTaxPayment } from "../models/FederalTaxPayment.js";
import { asyncHandler, parseMoneyInput, roundMoney } from "../utils.js";
import { readReceipt } from "../services/receiptService.js";
import { getTaxDue } from "./due.js";
import { applyCategories, getExpenseReview, moveToFederalPayment } from "./expenseReview.js";
import { getMileageLog } from "./mileage.js";
import { getTaxOverview } from "./overview.js";
import { getTaxProfile, updateTaxProfile } from "./profile.js";
import { buildZip } from "./zip.js";

const MAX_RECEIPTS = 600;

function yearParam(req, res) {
  const raw = req.query.year;
  const year = raw === undefined ? new Date().getUTCFullYear() : Number(raw);
  if (!Number.isInteger(year) || year < 2000 || year > 2100) {
    res.status(400).json({ message: "A valid year is required." });
    return null;
  }
  return year;
}

// GET /api/tax/due
export const due = asyncHandler(async (req, res) => res.json(await getTaxDue(req.accountId)));

// GET /api/tax/overview?year=
export const overview = asyncHandler(async (req, res) => {
  const year = yearParam(req, res);
  if (year === null) return undefined;
  return res.json(await getTaxOverview(req.accountId, year));
});

// GET /api/tax/profile, PUT /api/tax/profile
export const profile = asyncHandler(async (req, res) => res.json(await getTaxProfile(req.accountId)));
export const saveProfile = asyncHandler(async (req, res) => {
  const result = await updateTaxProfile(req.accountId, req.body ?? {});
  if (result.error) return res.status(400).json({ message: result.error });
  return res.json(await getTaxProfile(req.accountId));
});

// GET /api/tax/mileage?year=
export const mileage = asyncHandler(async (req, res) => {
  const year = yearParam(req, res);
  if (year === null) return undefined;
  const { profile: taxProfile } = await getTaxProfile(req.accountId);
  return res.json(await getMileageLog(req.accountId, year, taxProfile));
});

// POST /api/tax/federal-payments { taxYear, amount, datePaid?, kind?, confirmation?, note? }
export const createFederalPayment = asyncHandler(async (req, res) => {
  const body = req.body ?? {};
  const taxYear = Number.parseInt(String(body.taxYear ?? ""), 10);
  if (!Number.isInteger(taxYear) || taxYear < 2000 || taxYear > 2100) return res.status(400).json({ message: "A valid tax year is required." });
  const { value: amount, error } = parseMoneyInput(body.amount, "Amount");
  if (error) return res.status(400).json({ message: error });
  if (!(amount > 0)) return res.status(400).json({ message: "Amount must be more than 0." });
  const kind = body.kind ?? "estimate";
  if (!["estimate", "balance", "extension"].includes(kind)) return res.status(400).json({ message: "kind must be estimate, balance or extension." });
  const datePaid = body.datePaid ? new Date(body.datePaid) : new Date();
  if (Number.isNaN(datePaid.getTime())) return res.status(400).json({ message: "datePaid is not a valid date." });
  const created = await FederalTaxPayment.create({
    accountId: req.accountId,
    taxYear,
    kind,
    amount,
    datePaid,
    confirmation: String(body.confirmation || "").trim().slice(0, 80),
    note: String(body.note || "").trim().slice(0, 300)
  });
  return res.status(201).json({
    _id: String(created._id),
    taxYear: created.taxYear,
    kind: created.kind,
    amount: created.amount,
    datePaid: created.datePaid,
    confirmation: created.confirmation,
    note: created.note
  });
});

// DELETE /api/tax/federal-payments/:id
export const deleteFederalPayment = asyncHandler(async (req, res) => {
  if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(400).json({ message: "Invalid payment id." });
  const deleted = await FederalTaxPayment.findOneAndDelete({ _id: req.params.id, accountId: req.accountId });
  if (!deleted) return res.status(404).json({ message: "Payment not found." });
  return res.json({ ok: true });
});

// GET /api/tax/expense-review?year=
export const expenseReview = asyncHandler(async (req, res) => {
  const year = yearParam(req, res);
  if (year === null) return undefined;
  return res.json(await getExpenseReview(req.accountId, year));
});

// POST /api/tax/expense-review { changes: [{ id, category }] }
export const applyExpenseReview = asyncHandler(async (req, res) => {
  const result = await applyCategories(req.accountId, req.body?.changes);
  if (result.error) return res.status(400).json({ message: result.error });
  return res.json(result);
});

// POST /api/tax/expense-review/:id/move-to-federal
export const moveExpenseToFederal = asyncHandler(async (req, res) => {
  const result = await moveToFederalPayment(req.accountId, req.params.id);
  if (result.error) return res.status(result.status || 400).json({ message: result.error });
  return res.status(201).json(result);
});

const safeName = (text) => String(text || "").replace(/[^A-Za-z0-9 &.,()-]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 50);
const csvCell = (value) => `"${String(value ?? "").replace(/"/g, '""')}"`;

// GET /api/tax/receipts.zip?year= : every receipt photo of the year's
// expenses, named by date, category and amount, with an index.csv.
export const receiptsZip = asyncHandler(async (req, res) => {
  const year = yearParam(req, res);
  if (year === null) return undefined;
  const rows = await Entry.find({
    accountId: req.accountId,
    "receipt.path": { $exists: true, $ne: "" },
    date: { $gte: new Date(Date.UTC(year, 0, 1)), $lt: new Date(Date.UTC(year + 1, 0, 1)) }
  })
    .select("date description category expense type receipt")
    .sort({ date: 1 })
    .limit(MAX_RECEIPTS)
    .lean();
  if (rows.length === 0) return res.status(404).json({ message: `No receipt photos for ${year}.` });

  const files = [];
  const index = [["File", "Date", "Type", "Category", "Description", "Amount"].map(csvCell).join(",")];
  const used = new Set();
  for (const row of rows) {
    const ext = row.receipt.contentType === "image/png" ? "png" : row.receipt.contentType === "image/webp" ? "webp" : "jpg";
    const base = `${row.date.toISOString().slice(0, 10)} ${safeName(row.category || row.type)} ${roundMoney(row.expense || 0).toFixed(2)}`;
    let name = `${base}.${ext}`;
    for (let n = 2; used.has(name); n += 1) name = `${base} (${n}).${ext}`;
    used.add(name);
    try {
      files.push({ name: `receipts-${year}/${name}`, data: await readReceipt(row.receipt.path) });
      index.push([name, row.date.toISOString().slice(0, 10), row.type, row.category || "", row.description || "", roundMoney(row.expense || 0).toFixed(2)].map(csvCell).join(","));
    } catch {
      index.push([`(missing) ${name}`, row.date.toISOString().slice(0, 10), row.type, row.category || "", row.description || "", roundMoney(row.expense || 0).toFixed(2)].map(csvCell).join(","));
    }
  }
  files.push({ name: `receipts-${year}/index.csv`, data: Buffer.from(`${index.join("\r\n")}\r\n`, "utf8") });
  const zip = buildZip(files);
  res.setHeader("Content-Type", "application/zip");
  res.setHeader("Content-Disposition", `attachment; filename="receipts-${year}.zip"`);
  res.setHeader("Cache-Control", "no-store");
  return res.send(zip);
});
