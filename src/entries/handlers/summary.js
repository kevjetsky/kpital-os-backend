import { Entry } from "../../models/Entry.js";
import { asyncHandler, roundMoney, toAccountObjectId } from "../../utils.js";
import { PROFIT_NEUTRAL_ENTRY_TYPES } from "../../constants.js";

// The from/to range, `to` widened to the end of its day when it arrives as a
// calendar day (2026-06-30, which parses to that day's midnight; without this
// the last day of the range would be excluded). Returns { fromDate, rangeEnd } or { error }.
function readSummaryRange(from, to, now) {
  const toDate = to ? new Date(String(to)) : now;
  const fromDate = from ? new Date(String(from)) : new Date(toDate.getFullYear(), 0, 1);
  if (Number.isNaN(fromDate.getTime()) || Number.isNaN(toDate.getTime())) return { error: "Invalid from/to date." };
  if (fromDate > toDate) return { error: "'from' must be before 'to'." };
  const rangeEnd = new Date(toDate.getTime());
  if (rangeEnd.getUTCHours() === 0 && rangeEnd.getUTCMinutes() === 0 && rangeEnd.getUTCSeconds() === 0) {
    rangeEnd.setUTCHours(23, 59, 59, 999);
  }
  return { fromDate, rangeEnd, error: null };
}

// The quarter whose sales tax is shown, defaulting to the current UTC quarter.
// Returns { year, quarter, start, end } or { error }.
function readQuarter(year, quarter, now) {
  const quarterYear = year === undefined ? now.getUTCFullYear() : Number(year);
  const quarterNumber = quarter === undefined ? Math.floor(now.getUTCMonth() / 3) + 1 : Number(quarter);
  if (!Number.isInteger(quarterYear) || quarterYear < 1970 || quarterYear > 9999) return { error: "Invalid year." };
  if (!Number.isInteger(quarterNumber) || quarterNumber < 1 || quarterNumber > 4) {
    return { error: "Quarter must be between 1 and 4." };
  }
  return {
    year: quarterYear,
    quarter: quarterNumber,
    start: new Date(Date.UTC(quarterYear, (quarterNumber - 1) * 3, 1)),
    end: new Date(Date.UTC(quarterYear, quarterNumber * 3, 1)),
    error: null
  };
}

const isDraw = { $in: ["$type", PROFIT_NEUTRAL_ENTRY_TYPES] };

const rangeTotals = (accountId, fromDate, rangeEnd) =>
  Entry.aggregate([
    { $match: { accountId, date: { $gte: fromDate, $lte: rangeEnd } } },
    {
      $group: {
        _id: null,
        income: { $sum: "$income" },
        // Owner draws are cash out but not a business expense, so they are
        // split into their own total instead of inflating this one. They
        // already carry netProfit: 0, so `net` needs no special handling.
        expense: { $sum: { $cond: [isDraw, 0, "$expense"] } },
        ownerDraws: { $sum: { $cond: [isDraw, "$expense", 0] } },
        salesTax: { $sum: "$salesTax" },
        net: { $sum: "$netProfit" },
        count: { $sum: 1 }
      }
    }
  ]);

// Account-wide, deliberately not range-scoped: the action cards count every
// open record, not just the ones in the selected period.
const statusCounts = (accountId) =>
  Entry.aggregate([{ $match: { accountId } }, { $group: { _id: "$status", count: { $sum: 1 } } }]);

const quarterTax = (accountId, quarter) =>
  Entry.aggregate([
    { $match: { accountId, date: { $gte: quarter.start, $lt: quarter.end } } },
    { $group: { _id: null, salesTax: { $sum: "$salesTax" } } }
  ]);

// Jobs (sales and repairs) whose work is not done, and that are not paid.
// Expenses are left out: nobody owes the business for them.
const openJobCounts = (accountId) =>
  Entry.aggregate([
    { $match: { accountId, type: { $in: ["Sales", "Repair"] } } },
    {
      $project: {
        status: 1,
        jobStatus: { $ifNull: ["$jobStatus", { $cond: [{ $eq: ["$status", "Pending"] }, "In progress", "Done"] }] }
      }
    },
    {
      $group: {
        _id: null,
        open: { $sum: { $cond: [{ $in: ["$jobStatus", ["Booked", "In progress", "Ready"]] }, 1, 0] } },
        unpaid: { $sum: { $cond: [{ $ne: ["$status", "Paid"] }, 1, 0] } }
      }
    }
  ]);

function countByStatus(statusRows) {
  const counts = { Pending: 0, Completed: 0, Paid: 0 };
  let total = 0;
  for (const row of statusRows) {
    if (row._id in counts) counts[row._id] = row.count;
    total += row.count;
  }
  return { counts, total };
}

// GET /api/entries/summary?from&to[&year&quarter]
//
// The dashboard's headline numbers used to be derived in the browser from the
// full entry list, which meant downloading every record the account has ever
// had just to render four totals. This computes them in Mongo instead; the
// { accountId, date } index covers the range match.
//
// The quarter defaults to the server's current UTC quarter, but the client
// should pass its own year/quarter so "this quarter" means the same thing on a
// phone west of UTC as it does on the server.
export const summary = asyncHandler(async (req, res) => {
  const { from, to, year, quarter } = req.query;
  const now = new Date();
  const range = readSummaryRange(from, to, now);
  if (range.error) return res.status(400).json({ message: range.error });
  const period = readQuarter(year, quarter, now);
  if (period.error) return res.status(400).json({ message: period.error });

  const accountId = toAccountObjectId(req.accountId);
  const [rangeRows, statusRows, quarterRows, jobRows] = await Promise.all([
    rangeTotals(accountId, range.fromDate, range.rangeEnd),
    statusCounts(accountId),
    quarterTax(accountId, period),
    openJobCounts(accountId)
  ]);

  const totals = rangeRows[0] || {};
  const { counts, total } = countByStatus(statusRows);

  return res.json({
    range: {
      from: range.fromDate.toISOString(),
      to: range.rangeEnd.toISOString(),
      income: roundMoney(totals.income || 0),
      expense: roundMoney(totals.expense || 0),
      ownerDraws: roundMoney(totals.ownerDraws || 0),
      salesTax: roundMoney(totals.salesTax || 0),
      net: roundMoney(totals.net || 0),
      count: totals.count || 0
    },
    statusCounts: counts,
    totalRecords: total,
    // Derived here so the client does not have to know that "unpaid" means
    // anything that is not Paid.
    pendingRecords: counts.Pending,
    unpaidRecords: total - counts.Paid,
    openJobs: jobRows[0]?.open || 0,
    unpaidJobs: jobRows[0]?.unpaid || 0,
    quarter: {
      year: period.year,
      quarter: period.quarter,
      salesTax: roundMoney(quarterRows[0]?.salesTax || 0)
    }
  });
});
