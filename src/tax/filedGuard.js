// A record's sales tax belongs to the period its date falls in. Once that
// period's return is filed (a payment is recorded for it), changing the record
// would make the books disagree with the return, so the app asks first: the
// save is refused with code "filed_period" until it is sent again confirmed.
import { TaxRemittance } from "../models/TaxRemittance.js";
import { remittanceMonths } from "./salesTax.js";

const TAX_TYPES = ["Repair", "Sales", "Refund"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const dayOf = (date) => (date ? new Date(date).toISOString().slice(0, 10) : "");
const relevant = (record) => Boolean(record && TAX_TYPES.includes(record.type));
const amounts = (r) => [r.income || 0, r.expense || 0, r.salesTax || 0].map((n) => Math.round(n * 100));

function changed(before, after) {
  if (!before || !after) return true;
  if (before.type !== after.type || Boolean(before.taxExempt) !== Boolean(after.taxExempt)) return true;
  if (dayOf(before.date) !== dayOf(after.date)) return true;
  const [a, b] = [amounts(before), amounts(after)];
  return a.some((value, i) => value !== b[i]);
}

function label(remittance) {
  if (remittance.periodType === "month") return `${MONTHS[remittance.month - 1]} ${remittance.year}`;
  if (remittance.periodType === "year") return String(remittance.year);
  return `Q${remittance.quarter} ${remittance.year}`;
}

async function filedPeriodOf(accountId, date) {
  if (!date) return null;
  const d = new Date(date);
  if (Number.isNaN(d.getTime())) return null;
  const remittances = await TaxRemittance.find({ accountId, year: d.getUTCFullYear() }).select("period periodType year quarter month").lean();
  return remittances.find((r) => remittanceMonths(r).includes(d.getUTCMonth() + 1)) || null;
}

/**
 * before: the record as stored (null when creating). after: the record as it
 * would be saved (null when deleting). Returns null when nothing filed is
 * touched, else { period, message }.
 */
export async function checkFiledPeriod(accountId, { before = null, after = null }) {
  if (!relevant(before) && !relevant(after)) return null;
  if (!changed(before, after)) return null;
  const dates = [relevant(before) ? before.date : null, relevant(after) ? after.date : null];
  for (const date of dates) {
    const hit = await filedPeriodOf(accountId, date);
    if (hit) {
      const name = label(hit);
      return {
        period: hit.period,
        message: `Sales tax for ${name} was already filed. Changing this record changes that period's numbers, so the return would need to be amended. Send it again confirmed to save anyway.`
      };
    }
  }
  return null;
}
