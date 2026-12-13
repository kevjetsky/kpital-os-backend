import mongoose from "mongoose";
import { TaxRemittance } from "../models/TaxRemittance.js";
import { asyncHandler, parseMoneyInput } from "../utils.js";
import { getLiability, getYearEndPackage, periodLabel } from "../services/taxService.js";
import { monthLabel, serializeRemittance } from "../tax/salesTax.js";

// GET /api/tax/liability?year=YYYY
// Per-quarter sales tax collected vs. remitted vs. still owed for a year.
export const liability = asyncHandler(async (req, res) => {
  const now = new Date();
  const year = Number.parseInt(String(req.query.year ?? ""), 10) || now.getUTCFullYear();
  const data = await getLiability(req.accountId, year);
  return res.json(data);
});

// GET /api/tax/year-end?year=YYYY
// The year's profit and loss, sales tax position and monthly figures, for the
// accountant. Defaults to last year, which is the one being filed.
export const yearEnd = asyncHandler(async (req, res) => {
  const raw = req.query.year;
  const year = raw === undefined ? new Date().getUTCFullYear() - 1 : Number(raw);
  if (!Number.isInteger(year) || year < 2000 || year > 2100) {
    return res.status(400).json({ message: "A valid year is required." });
  }
  return res.json(await getYearEndPackage(req.accountId, year));
});

// POST /api/tax/remittances
//   { year, quarter | month | periodType: "year", amount, discount?, confirmation?, dateFiled?, note? }
// Records a sales-tax filing/payment for a period: a quarter (the default), a
// month for a monthly filer, or the whole year for a yearly filer.
export const createRemittance = asyncHandler(async (req, res) => {
  const body = req.body ?? {};

  const year = Number.parseInt(String(body.year ?? ""), 10);
  if (!Number.isInteger(year) || year < 2000 || year > 2100) {
    return res.status(400).json({ message: "A valid year is required." });
  }

  const hasMonth = body.month !== undefined && body.month !== null && body.month !== "";
  const periodType = body.periodType === "year" ? "year" : hasMonth || body.periodType === "month" ? "month" : "quarter";
  let quarter = 4;
  let month = null;
  let period = String(year);
  if (periodType === "month") {
    month = Number.parseInt(String(body.month ?? ""), 10);
    if (!Number.isInteger(month) || month < 1 || month > 12) {
      return res.status(400).json({ message: "Month must be 1–12." });
    }
    quarter = Math.floor((month - 1) / 3) + 1;
    period = monthLabel(year, month);
  } else if (periodType === "quarter") {
    quarter = Number.parseInt(String(body.quarter ?? ""), 10);
    if (!Number.isInteger(quarter) || quarter < 1 || quarter > 4) {
      return res.status(400).json({ message: "Quarter must be 1–4." });
    }
    period = periodLabel(year, quarter);
  }

  const { value: amount, error } = parseMoneyInput(body.amount, "Amount");
  if (error) {
    return res.status(400).json({ message: error });
  }
  let discount = 0;
  if (body.discount !== undefined && body.discount !== null && body.discount !== "") {
    const parsed = parseMoneyInput(body.discount, "Discount");
    if (parsed.error) return res.status(400).json({ message: parsed.error });
    discount = parsed.value;
  }

  const dateFiled = body.dateFiled ? new Date(body.dateFiled) : new Date();
  if (Number.isNaN(dateFiled.getTime())) {
    return res.status(400).json({ message: "dateFiled is not a valid date." });
  }

  const created = await TaxRemittance.create({
    accountId: req.accountId,
    period,
    periodType,
    year,
    quarter,
    month,
    amount,
    discount,
    confirmation: String(body.confirmation || "").trim().slice(0, 80),
    dateFiled,
    note: String(body.note || "").trim()
  });

  return res.status(201).json(serializeRemittance(created.toObject()));
});

// DELETE /api/tax/remittances/:id
export const deleteRemittance = asyncHandler(async (req, res) => {
  const { id } = req.params;
  if (!mongoose.Types.ObjectId.isValid(id)) {
    return res.status(400).json({ message: "Invalid remittance id." });
  }

  // Scoped delete: findByIdAndDelete alone would let one account delete
  // another's remittance by guessing an id.
  const deleted = await TaxRemittance.findOneAndDelete({ _id: id, accountId: req.accountId });
  if (!deleted) {
    return res.status(404).json({ message: "Remittance not found." });
  }

  return res.json({ ok: true });
});
