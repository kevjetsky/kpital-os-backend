import mongoose from "mongoose";
import { tenantGuard } from "./tenantGuard.js";

// A federal income tax payment the owner made: a quarterly estimate (1040-ES),
// the balance due with the return, or an extension payment. The Tax Report
// sets these against the year's estimated tax.
const federalTaxPaymentSchema = new mongoose.Schema(
  {
    accountId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    // The tax year the payment is for, which is not always the year it was paid
    // (the fourth estimate for 2026 is paid in January 2027).
    taxYear: { type: Number, required: true },
    kind: { type: String, enum: ["estimate", "balance", "extension"], default: "estimate" },
    amount: { type: Number, required: true },
    datePaid: { type: Date, required: true },
    // The IRS confirmation number (Direct Pay gives one for every payment).
    confirmation: { type: String, default: "", trim: true },
    note: { type: String, default: "", trim: true }
  },
  { timestamps: true }
);

federalTaxPaymentSchema.index({ accountId: 1, taxYear: 1, datePaid: 1 });

tenantGuard(federalTaxPaymentSchema, { modelName: "FederalTaxPayment" });

export const FederalTaxPayment = mongoose.model("FederalTaxPayment", federalTaxPaymentSchema);
