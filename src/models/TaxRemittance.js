import mongoose from "mongoose";
import { tenantGuard } from "./tenantGuard.js";

// A record of sales tax actually filed/remitted to the state for a given
// quarter. The app already accrues "tax collected" from entries; this ledger
// tracks what has been paid out so we can show tax still owed per quarter.
const taxRemittanceSchema = new mongoose.Schema(
  {
    // Owning account (the Settings _id). Every query must be scoped by this;
    // without it one business would read another's data.
    accountId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    // "2026-Q2" for a quarter, "2027-03" for a month, "2027" for a whole year.
    period: { type: String, required: true, trim: true },
    periodType: { type: String, enum: ["quarter", "month", "year"], default: "quarter" },
    year: { type: Number, required: true },
    // The quarter the period ends in (a yearly return counts as Q4).
    quarter: { type: Number, required: true, min: 1, max: 4 },
    month: { type: Number, min: 1, max: 12, default: null },
    // What was paid to the state.
    amount: { type: Number, required: true, default: 0 },
    // The timely-filing discount kept (0.5% of the tax when filed on time). It is
    // part of the tax collected that the state lets the business keep, so it
    // counts toward the period like a payment does.
    discount: { type: Number, default: 0 },
    // The state's confirmation number for the filing or payment.
    confirmation: { type: String, default: "", trim: true },
    dateFiled: { type: Date, required: true },
    note: { type: String, default: "", trim: true }
  },
  { timestamps: true }
);

taxRemittanceSchema.index({ accountId: 1, year: 1, quarter: 1 });

tenantGuard(taxRemittanceSchema, { modelName: "TaxRemittance" });

export const TaxRemittance = mongoose.model("TaxRemittance", taxRemittanceSchema);
