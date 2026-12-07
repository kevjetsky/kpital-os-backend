import { Entry } from "../../models/Entry.js";
import { asyncHandler, roundMoney } from "../../utils.js";
import { hasRange, parseDayRange, rangeEndDay } from "../dateRange.js";

// The most common non-empty value, so an area is named the way most of its
// records name it.
function mostCommon(values) {
  const counts = new Map();
  for (const value of values) {
    if (value) counts.set(value, (counts.get(value) || 0) + 1);
  }
  let best = "";
  let bestCount = 0;
  for (const [value, count] of counts) {
    if (count > bestCount) {
      best = value;
      bestCount = count;
    }
  }
  return best;
}

const newGroup = (zip) => ({ zip, jobs: 0, revenue: 0, profit: 0, lastDate: null, cities: [], neighborhoods: [], customers: new Set() });

function addToGroup(group, entry, { jobs, revenue, isRefund }) {
  group.jobs += jobs;
  group.revenue += revenue;
  group.profit += entry.netProfit || 0;
  group.cities.push(entry.addressCity);
  group.neighborhoods.push(entry.addressNeighborhood);
  const customer = entry.businessOptionId || entry.customerOptionId;
  if (customer) group.customers.add(String(customer));
  if (!isRefund && (!group.lastDate || entry.date > group.lastDate)) group.lastDate = entry.date;
}

// Groups the records by ZIP code. Refunds come off the area they were refunded
// to; records with no address are totalled separately.
function groupByZip(entries) {
  const groups = new Map();
  const totals = { jobs: 0, revenue: 0, profit: 0 };
  const noAddress = { jobs: 0, revenue: 0 };
  for (const entry of entries) {
    const isRefund = entry.type === "Refund";
    const revenue = isRefund ? -(entry.expense || 0) : entry.income || 0;
    const jobs = isRefund ? 0 : 1;
    totals.jobs += jobs;
    totals.revenue += revenue;
    totals.profit += entry.netProfit || 0;

    if (!entry.addressZip) {
      noAddress.jobs += jobs;
      noAddress.revenue += revenue;
      continue;
    }
    const group = groups.get(entry.addressZip) || newGroup(entry.addressZip);
    addToGroup(group, entry, { jobs, revenue, isRefund });
    groups.set(entry.addressZip, group);
  }
  return { groups, totals, noAddress };
}

function areaRow(group, located) {
  return {
    zip: group.zip,
    city: mostCommon(group.cities),
    neighborhood: mostCommon(group.neighborhoods),
    jobs: group.jobs,
    revenue: roundMoney(group.revenue),
    profit: roundMoney(group.profit),
    avgTicket: group.jobs > 0 ? roundMoney(group.revenue / group.jobs) : 0,
    // Share of the revenue that has an address, so the shares add up to 1.
    share: located > 0 ? Number((group.revenue / located).toFixed(4)) : 0,
    customers: group.customers.size,
    lastDate: group.lastDate
  };
}

// GET /api/entries/area-stats[?from&to]
// Sales and repairs grouped by the ZIP code of the job's address: how many
// jobs, how much revenue and profit, and how many different customers each area
// brought in. Refunds come off the area they were refunded to. Records with no
// address are totalled separately so the coverage of the numbers is visible.
export const areaStats = asyncHandler(async (req, res) => {
  const { from, to } = req.query;
  const query = { accountId: req.accountId, type: { $in: ["Sales", "Repair", "Refund"] } };

  const { range, error } = parseDayRange(from, to);
  if (error) return res.status(400).json({ message: error });
  if (hasRange(range)) query.date = range;

  const entries = await Entry.find(query)
    .select("date type income expense netProfit addressZip addressCity addressNeighborhood customerOptionId businessOptionId")
    .lean();

  const { groups, totals, noAddress } = groupByZip(entries);
  const located = totals.revenue - noAddress.revenue;
  const areas = Array.from(groups.values())
    .map((group) => areaRow(group, located))
    .sort((a, b) => b.revenue - a.revenue || b.jobs - a.jobs);

  return res.json({
    from: range.$gte || null,
    to: rangeEndDay(to),
    areas,
    totals: { jobs: totals.jobs, revenue: roundMoney(totals.revenue), profit: roundMoney(totals.profit) },
    noAddress: { jobs: noAddress.jobs, revenue: roundMoney(noAddress.revenue) }
  });
});
