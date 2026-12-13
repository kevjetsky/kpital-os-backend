// Texas sales tax by filing period: what was sold and collected, what was paid
// to the state, the timely-filing discount kept, and what is still owed.
//
// Texas assigns each business a filing frequency (monthly, quarterly or
// yearly); the account keeps one per year (see profile.js), quarterly unless
// told otherwise. Every period is due on the 20th of the month after it ends,
// moved to the next business day.
import { Entry } from "../models/Entry.js";
import { TaxRemittance } from "../models/TaxRemittance.js";
import { roundMoney, toAccountObjectId } from "../utils.js";
import { TEXAS, businessDay, isoDate } from "./rules.js";

export const FREQUENCIES = ["quarterly", "monthly", "yearly"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const INCOME_TYPES = ["Repair", "Sales"];

export const quarterLabel = (year, quarter) => `${year}-Q${quarter}`;
export const monthLabel = (year, month) => `${year}-${String(month).padStart(2, "0")}`;

// The 20th of the month after the period's last month.
function dueAfter(year, lastMonth) {
  const y = lastMonth === 12 ? year + 1 : year;
  const m = lastMonth === 12 ? 1 : lastMonth + 1;
  return businessDay(isoDate(y, m, 20));
}

/** One year's filing periods for a frequency, with their months and due dates. */
export function salesTaxPeriods(year, frequency = "quarterly") {
  if (frequency === "monthly") {
    return MONTHS.map((name, index) => ({
      period: monthLabel(year, index + 1),
      periodType: "month",
      label: `${name} ${year}`,
      year,
      quarter: Math.floor(index / 3) + 1,
      month: index + 1,
      months: [index + 1],
      dueDate: dueAfter(year, index + 1)
    }));
  }
  if (frequency === "yearly") {
    return [{
      period: String(year),
      periodType: "year",
      label: String(year),
      year,
      quarter: 4,
      month: null,
      months: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
      dueDate: dueAfter(year, 12)
    }];
  }
  return [1, 2, 3, 4].map((quarter) => ({
    period: quarterLabel(year, quarter),
    periodType: "quarter",
    label: `Q${quarter} ${year}`,
    year,
    quarter,
    month: null,
    months: [quarter * 3 - 2, quarter * 3 - 1, quarter * 3],
    dueDate: dueAfter(year, quarter * 3)
  }));
}

/** The period of a frequency that a date falls in. */
export function periodOfDate(date, frequency = "quarterly") {
  const d = date instanceof Date ? date : new Date(date);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth() + 1;
  return salesTaxPeriods(year, frequency).find((p) => p.months.includes(month));
}

/** The months (1-12) a stored remittance covers. */
export function remittanceMonths(remittance) {
  if (remittance.periodType === "month" && remittance.month) return [remittance.month];
  if (remittance.periodType === "year") return [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
  const q = remittance.quarter;
  return [q * 3 - 2, q * 3 - 1, q * 3];
}

// What each month of a year sold and collected: the lines of the state return.
// income is before tax; refunds carry their amount in expense and their tax as
// a negative salesTax, so summing salesTax nets refunds out.
export async function salesByMonth(accountId, year) {
  const rows = await Entry.aggregate([
    {
      $match: {
        accountId: toAccountObjectId(accountId),
        date: { $gte: new Date(Date.UTC(year, 0, 1)), $lt: new Date(Date.UTC(year + 1, 0, 1)) }
      }
    },
    {
      $group: {
        _id: { $month: { date: "$date", timezone: "UTC" } },
        gross: { $sum: { $cond: [{ $in: ["$type", INCOME_TYPES] }, "$income", 0] } },
        exempt: {
          $sum: {
            $cond: [
              "$taxExempt",
              { $cond: [{ $in: ["$type", INCOME_TYPES] }, "$income", { $cond: [{ $eq: ["$type", "Refund"] }, { $multiply: ["$expense", -1] }, 0] }] },
              0
            ]
          }
        },
        refunds: { $sum: { $cond: [{ $eq: ["$type", "Refund"] }, "$expense", 0] } },
        collected: { $sum: "$salesTax" },
        // Sales that charged no tax but are not marked tax-exempt: Texas still
        // works out tax on them, so they are why a return can come out higher.
        untaxed: {
          $sum: {
            $cond: [{ $and: [{ $in: ["$type", INCOME_TYPES] }, { $not: ["$taxExempt"] }, { $gt: ["$income", 0] }, { $lte: [{ $ifNull: ["$salesTax", 0] }, 0] }] }, 1, 0]
          }
        },
        untaxedSales: {
          $sum: {
            $cond: [{ $and: [{ $in: ["$type", INCOME_TYPES] }, { $not: ["$taxExempt"] }, { $gt: ["$income", 0] }, { $lte: [{ $ifNull: ["$salesTax", 0] }, 0] }] }, "$income", 0]
          }
        }
      }
    }
  ]);
  const months = Array.from({ length: 12 }, () => ({ gross: 0, refunds: 0, exempt: 0, collected: 0, untaxed: 0, untaxedSales: 0 }));
  for (const row of rows) {
    const m = months[row._id - 1];
    if (!m) continue;
    m.gross = row.gross || 0;
    m.refunds = row.refunds || 0;
    m.exempt = row.exempt || 0;
    m.collected = row.collected || 0;
    m.untaxed = row.untaxed || 0;
    m.untaxedSales = row.untaxedSales || 0;
  }
  return months;
}

/** The return's numbers for a period, from the months it covers. */
export function returnLines(months, period, rate) {
  const sum = period.months.reduce(
    (acc, m) => {
      const row = months[m - 1];
      acc.gross += row.gross;
      acc.refunds += row.refunds;
      acc.exempt += row.exempt;
      acc.collected += row.collected;
      acc.untaxed += row.untaxed || 0;
      acc.untaxedSales += row.untaxedSales || 0;
      return acc;
    },
    { gross: 0, refunds: 0, exempt: 0, collected: 0, untaxed: 0, untaxedSales: 0 }
  );
  const totalSales = roundMoney(sum.gross - sum.refunds);
  const taxableSales = roundMoney(totalSales - sum.exempt);
  return {
    totalSales,
    taxableSales,
    exemptSales: roundMoney(sum.exempt),
    refunds: roundMoney(sum.refunds),
    // What the return will work out at the account's rate, to check against
    // what was collected on the records.
    taxAtRate: roundMoney(taxableSales * rate),
    collected: roundMoney(sum.collected),
    untaxedCount: sum.untaxed,
    untaxedSales: roundMoney(sum.untaxedSales)
  };
}

/**
 * The tax the return works out: taxable sales at the rate. A few cents of
 * rounding between the records and that figure follow the records; a real gap
 * (a sale that charged no tax, or another rate) follows the return, and tax
 * collected beyond it is owed too.
 */
function taxOnReturn(lines) {
  return Math.abs(lines.taxAtRate - lines.collected) < 1 ? lines.collected : Math.max(lines.taxAtRate, lines.collected);
}

const serializeRemittance = (r) => ({
  _id: String(r._id),
  period: r.period,
  periodType: r.periodType || "quarter",
  year: r.year,
  quarter: r.quarter,
  month: r.month ?? null,
  amount: roundMoney(r.amount || 0),
  discount: roundMoney(r.discount || 0),
  confirmation: r.confirmation || "",
  dateFiled: r.dateFiled,
  note: r.note || ""
});

/**
 * A year's sales tax, period by period, for the frequency the business files
 * at. `quarters` is the same year by calendar quarter, which older screens and
 * the MCP read; a monthly filer's payments count toward the quarter they fall in.
 */
export async function getSalesTaxYear(accountId, year, { frequency = "quarterly", rate = 0.0825, today = new Date() } = {}) {
  const [months, remittances] = await Promise.all([
    salesByMonth(accountId, year),
    TaxRemittance.find({ accountId, year }).sort({ dateFiled: 1 }).lean()
  ]);
  const todayIso = today.toISOString().slice(0, 10);

  const paidFor = (months_) => {
    const mine = remittances.filter((r) => remittanceMonths(r).every((m) => months_.includes(m)));
    return {
      remitted: roundMoney(mine.reduce((s, r) => s + (r.amount || 0), 0)),
      discount: roundMoney(mine.reduce((s, r) => s + (r.discount || 0), 0)),
      filed: mine.length > 0,
      records: mine
    };
  };

  const periods = salesTaxPeriods(year, frequency).map((period) => {
    const lines = returnLines(months, period, rate);
    const paid = paidFor(period.months);
    const returnTax = taxOnReturn(lines);
    const owed = roundMoney(returnTax - paid.remitted - paid.discount);
    const lastMonth = period.months[period.months.length - 1];
    const endIso = isoDate(lastMonth === 12 ? year + 1 : year, lastMonth === 12 ? 1 : lastMonth + 1, 1);
    const open = todayIso < endIso;
    const onTime = todayIso <= period.dueDate;
    const discount = onTime && owed > 0 ? roundMoney(owed * TEXAS.timelyDiscount) : 0;
    let status = "paid";
    if (open) status = "open";
    else if (paid.filed && owed <= 0.005) status = "paid";
    else if (owed > 0.005 || !paid.filed) status = todayIso > period.dueDate ? "overdue" : "due";
    return {
      ...period,
      months: undefined,
      ...lines,
      returnTax: roundMoney(returnTax),
      remitted: paid.remitted,
      discountTaken: paid.discount,
      owed: Math.max(0, owed),
      filed: paid.filed,
      status,
      // What to pay if it is filed by the due date: the owed tax less the discount.
      timelyDiscount: discount,
      payIfOnTime: roundMoney(Math.max(0, owed) - discount),
      confirmations: paid.records.map((r) => r.confirmation).filter(Boolean)
    };
  });

  const quarters = [1, 2, 3, 4].map((quarter) => {
    const lines = returnLines(months, { months: [quarter * 3 - 2, quarter * 3 - 1, quarter * 3] }, rate);
    const returnTax = roundMoney(taxOnReturn(lines));
    const inQuarter = remittances.filter((r) => r.quarter === quarter);
    const remitted = roundMoney(inQuarter.reduce((s, r) => s + (r.amount || 0), 0));
    const discount = roundMoney(inQuarter.reduce((s, r) => s + (r.discount || 0), 0));
    const owed = Math.max(0, roundMoney(returnTax - remitted - discount));
    return { period: quarterLabel(year, quarter), quarter, collected: lines.collected, returnTax, remitted, discount, owed };
  });

  const totals = quarters.reduce(
    (acc, q) => ({
      collected: roundMoney(acc.collected + q.collected),
      remitted: roundMoney(acc.remitted + q.remitted),
      discount: roundMoney(acc.discount + q.discount),
      owed: roundMoney(acc.owed + q.owed)
    }),
    { collected: 0, remitted: 0, discount: 0, owed: 0 }
  );

  return { year, frequency, rate, periods, quarters, totals, remittances: remittances.map(serializeRemittance), months };
}

export { serializeRemittance };
