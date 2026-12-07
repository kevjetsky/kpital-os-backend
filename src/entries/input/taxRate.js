import { Entry } from "../../models/Entry.js";
import { Settings } from "../../models/Settings.js";
import { SALES_TAX_RATE } from "../../constants.js";

async function accountTaxRate(accountId) {
  const account = await Settings.findById(accountId).select("salesTaxRate").lean();
  return typeof account?.salesTaxRate === "number" ? account.salesTaxRate : SALES_TAX_RATE;
}

// The rate an existing record was taxed at. Records saved before the rate was
// stored have it worked back from their amounts; the rounding in those is
// smoothed by snapping to the account's rate when it is that close.
function ownTaxRate(entry, accountRate) {
  if (typeof entry?.taxRate === "number") return entry.taxRate;
  if (!entry || entry.taxExempt || !(entry.income > 0) || !(entry.salesTax > 0)) return null;
  const implied = entry.salesTax / entry.income;
  return Math.abs(implied - accountRate) < 0.0005 ? accountRate : Math.min(1, implied);
}

// The rate to reverse on a refund. A linked original gives back exactly the tax
// it charged — prorated when only part of the sale is refunded — which stays
// correct even if the account's tax rate changed since. Unlinked refunds fall
// back to the current rate.
async function resolveRefundTaxRate(accountId, refundOf, fallbackRate) {
  if (!refundOf) return fallbackRate;
  const original = await Entry.findOne({ _id: refundOf, accountId }).select("income salesTax").lean();
  if (!original || !(original.income > 0)) return fallbackRate;
  return Math.min(1, Math.max(0, (original.salesTax || 0) / original.income));
}

// A new record is taxed at the account's rate unless the request names one.
// An edit keeps the record's own rate, so changing the account's rate later
// does not quietly re-tax old work.
export async function resolveTaxRate(accountId, body, { existing = null, refundOf = null }) {
  const accountRate = await accountTaxRate(accountId);
  const rawTaxRate = body.taxRate !== undefined
    ? Number(body.taxRate)
    : existing ? ownTaxRate(existing, accountRate) ?? accountRate : accountRate;
  return resolveRefundTaxRate(accountId, refundOf, rawTaxRate);
}
