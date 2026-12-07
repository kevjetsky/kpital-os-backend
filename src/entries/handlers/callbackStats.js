import { Entry } from "../../models/Entry.js";
import { asyncHandler, roundMoney, toAccountObjectId } from "../../utils.js";
import { PROFIT_NEUTRAL_ENTRY_TYPES, WARRANTY_DAYS } from "../../constants.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const UNSPECIFIED = "(unspecified)";
const typeLabel = (name) => (name || UNSPECIFIED).trim() || UNSPECIFIED;
const rate = (count, of) => (of > 0 ? Number((count / of).toFixed(4)) : null);

// Returns { fromDate, toDate } (default: the last 12 months) or { error }.
function readRange(from, to) {
  const toDate = to ? new Date(String(to)) : new Date();
  const fromDate = from ? new Date(String(from)) : new Date(toDate.getFullYear(), toDate.getMonth() - 11, 1);
  if (Number.isNaN(fromDate.getTime()) || Number.isNaN(toDate.getTime())) return { error: "Invalid from/to date." };
  if (fromDate > toDate) return { error: "'from' must be before 'to'." };
  return { fromDate, toDate, error: null };
}

// The callbacks in the range, how many repairs they came from, and the repairs
// by type. Repairs that are themselves callbacks are not counted as repairs.
async function loadRange(accountId, rangeQuery) {
  const repairs = { ...rangeQuery, type: "Repair", isWarrantyCallback: { $ne: true } };
  const [callbacks, totalRepairs, repairsByTypeAgg] = await Promise.all([
    Entry.find({ ...rangeQuery, isWarrantyCallback: true }).lean(),
    Entry.countDocuments(repairs),
    Entry.aggregate([
      { $match: { ...repairs, accountId: toAccountObjectId(accountId) } },
      { $group: { _id: { $ifNull: ["$productServiceName", ""] }, repairs: { $sum: 1 } } }
    ])
  ]);
  return { callbacks, totalRepairs, repairsByTypeAgg };
}

async function originalsOf(accountId, callbacks) {
  const originalIds = callbacks.map((cb) => cb.callbackOf).filter((id) => id).map((id) => String(id));
  const originals = originalIds.length
    ? await Entry.find({ accountId, _id: { $in: originalIds } })
        .select("date productServiceName productServiceOptionId inventoryUsage")
        .lean()
    : [];
  return new Map(originals.map((entry) => [String(entry._id), entry]));
}

// What the callbacks cost, how long each took to come back, and how many each
// repair type generated.
function tallyCallbacks(callbacks, originalsById) {
  let partsCost = 0;
  let totalExpense = 0;
  const daysToCallback = [];
  const byType = new Map();

  for (const cb of callbacks) {
    partsCost = roundMoney(partsCost + (cb.inventoryCost || 0));
    // Guard rather than assumption: a draw is never rework, but this figure is
    // "what callbacks cost the business", which a capital distribution is not.
    if (!PROFIT_NEUTRAL_ENTRY_TYPES.includes(cb.type)) {
      totalExpense = roundMoney(totalExpense + (cb.expense || 0));
    }

    const original = cb.callbackOf ? originalsById.get(String(cb.callbackOf)) : null;
    // Group by the original job's repair type when linked; otherwise fall back
    // to the callback's own service name.
    const typeName = typeLabel(original?.productServiceName || cb.productServiceName);
    byType.set(typeName, (byType.get(typeName) || 0) + 1);

    if (original?.date && cb.date) {
      const days = Math.round((new Date(cb.date) - new Date(original.date)) / DAY_MS);
      if (Number.isFinite(days) && days >= 0) daysToCallback.push(days);
    }
  }
  return { partsCost, totalExpense, daysToCallback, byType };
}

function daysStats(days) {
  const sorted = [...days].sort((a, b) => a - b);
  if (sorted.length === 0) return { median: null, avg: null };
  return {
    median: sorted[Math.floor((sorted.length - 1) / 2)],
    avg: Math.round(sorted.reduce((sum, d) => sum + d, 0) / sorted.length)
  };
}

function byRepairTypeRows(byType, repairsByTypeAgg) {
  const repairsByType = new Map(repairsByTypeAgg.map((row) => [typeLabel(row._id), row.repairs]));
  return Array.from(byType.entries())
    .map(([name, count]) => {
      const repairs = repairsByType.get(name) || 0;
      return { name, callbacks: count, repairs, rate: rate(count, repairs) };
    })
    .sort((a, b) => b.callbacks - a.callbacks);
}

const recentCallbacks = (callbacks) =>
  callbacks
    .sort((a, b) => new Date(b.date) - new Date(a.date))
    .slice(0, 20)
    .map((cb) => ({
      _id: cb._id,
      date: cb.date,
      customerName: cb.customerName,
      description: cb.description,
      productServiceName: cb.productServiceName,
      callbackOf: cb.callbackOf,
      callbackReason: cb.callbackReason,
      inventoryCost: cb.inventoryCost,
      expense: cb.expense
    }));

// GET /api/entries/callback-stats
// Meters warranty callbacks over a date range: rate, cost eaten, time to
// failure, and which repair types generate them.
export const callbackStats = asyncHandler(async (req, res) => {
  const range = readRange(req.query.from, req.query.to);
  if (range.error) return res.status(400).json({ message: range.error });

  const rangeQuery = { accountId: req.accountId, date: { $gte: range.fromDate, $lte: range.toDate } };
  const { callbacks, totalRepairs, repairsByTypeAgg } = await loadRange(req.accountId, rangeQuery);
  const tally = tallyCallbacks(callbacks, await originalsOf(req.accountId, callbacks));
  const days = daysStats(tally.daysToCallback);

  return res.json({
    from: range.fromDate,
    to: range.toDate,
    warrantyDays: WARRANTY_DAYS,
    totalRepairs,
    callbackCount: callbacks.length,
    callbackRate: rate(callbacks.length, totalRepairs),
    callbackPartsCost: tally.partsCost,
    callbackTotalExpense: tally.totalExpense,
    medianDaysToCallback: days.median,
    avgDaysToCallback: days.avg,
    byRepairType: byRepairTypeRows(tally.byType, repairsByTypeAgg),
    recentCallbacks: recentCallbacks(callbacks)
  });
});
