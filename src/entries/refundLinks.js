import { Entry } from "../models/Entry.js";
import { roundMoney } from "../utils.js";

const SUMMARY_FIELDS = "date description productServiceName type income expense customerName invoiceNumber";

function groupByOriginal(refunds) {
  const refundsByOriginal = new Map();
  for (const refund of refunds) {
    const key = String(refund.refundOf);
    if (!refundsByOriginal.has(key)) refundsByOriginal.set(key, []);
    refundsByOriginal.get(key).push(refund);
  }
  return refundsByOriginal;
}

// Hydrates both ends of the refund link on a page of lean entries, so the table
// can badge a refunded sale and a refund can name what it reversed without the
// client hunting for records that may not even be on the same page.
//
// Two indexed queries per page rather than a stored counter on the original:
// refunds are rare, and a denormalized total would have to be maintained on
// every refund create, retype, relink and delete to avoid drifting.
export async function attachRefundLinks(accountId, entries) {
  if (!Array.isArray(entries) || entries.length === 0) return entries;

  const pageIds = entries.map((entry) => entry._id);
  const originalIds = Array.from(new Set(entries.map((entry) => entry.refundOf).filter(Boolean).map(String)));

  const [refunds, originals] = await Promise.all([
    Entry.find({ accountId, refundOf: { $in: pageIds } }).select(`${SUMMARY_FIELDS} refundOf`).lean(),
    originalIds.length
      ? Entry.find({ accountId, _id: { $in: originalIds } }).select(SUMMARY_FIELDS).lean()
      : []
  ]);

  const refundsByOriginal = groupByOriginal(refunds);
  const originalsById = new Map(originals.map((original) => [String(original._id), original]));

  for (const entry of entries) {
    const linked = refundsByOriginal.get(String(entry._id)) || [];
    entry.refunds = linked;
    entry.refundedTotal = roundMoney(linked.reduce((sum, refund) => sum + (refund.expense || 0), 0));
    entry.refundOfEntry = entry.refundOf ? originalsById.get(String(entry.refundOf)) || null : null;
  }

  return entries;
}

// How much of each record has already been handed back, by record id.
export async function refundedTotals(accountId, originalIds) {
  const refunds = await Entry.find({ accountId, refundOf: { $in: originalIds } }).select("refundOf expense").lean();
  const refundedByOriginal = new Map();
  for (const refund of refunds) {
    const key = String(refund.refundOf);
    refundedByOriginal.set(key, roundMoney((refundedByOriginal.get(key) || 0) + (refund.expense || 0)));
  }
  return refundedByOriginal;
}
