import { Entry } from "../../models/Entry.js";
import { ReferenceOption } from "../../models/ReferenceOption.js";
import { asyncHandler, roundMoney, serializeReferenceOption } from "../../utils.js";
import { billingFor } from "../billing.js";
import { isObjectId, isTruthyFlag } from "../body.js";
import { hasRange, parseDayRange, rangeEndDay } from "../dateRange.js";

const MONEY_TOTALS = ["subtotal", "salesTax", "total", "paid", "balance"];

function statementLine(entry, billing) {
  return {
    _id: String(entry._id),
    invoiceNumber: entry.invoiceNumber || "",
    workOrderNumber: entry.workOrderNumber || "",
    date: entry.date,
    type: entry.type,
    status: entry.status,
    description: entry.description || entry.productServiceName || entry.type,
    taxExempt: Boolean(entry.taxExempt),
    paymentTermsDays: Number(entry.paymentTermsDays) || 0,
    dueDate: entry.dueDate || null,
    ...billing
  };
}

// Every record's billing as a statement line, with the running totals.
function statementOf(entries, now) {
  const totals = { count: entries.length, subtotal: 0, salesTax: 0, total: 0, paid: 0, balance: 0, overdue: 0 };
  const lines = entries.map((entry) => {
    const billing = billingFor(entry, now);
    for (const key of MONEY_TOTALS) totals[key] = roundMoney(totals[key] + billing[key]);
    if (billing.overdue) totals.overdue = roundMoney(totals.overdue + billing.balance);
    return statementLine(entry, billing);
  });
  return { lines, totals };
}

// GET /api/entries/business-statement?businessOptionId[&from&to&unpaidOnly]
// One business's B2B records as a single statement: every record in the range
// (or only the unpaid ones) with what was billed, paid and is still owed. The
// dashboard prints this as one invoice for several jobs, and the MCP reads it
// to answer "what does this store owe?".
export const businessStatement = asyncHandler(async (req, res) => {
  const { businessOptionId, from, to, unpaidOnly } = req.query;

  const businessId = String(businessOptionId || "").trim();
  if (!isObjectId(businessId)) {
    return res.status(400).json({ message: "A valid businessOptionId is required." });
  }
  const business = await ReferenceOption.findOne({ _id: businessId, accountId: req.accountId, kind: "business" }).lean();
  if (!business) {
    return res.status(404).json({ message: "Business not found." });
  }

  const query = { accountId: req.accountId, isB2B: true, businessOptionId: businessId };
  const { range, error } = parseDayRange(from, to);
  if (error) return res.status(400).json({ message: error });
  if (hasRange(range)) query.date = range;

  const onlyUnpaid = isTruthyFlag(unpaidOnly);
  if (onlyUnpaid) {
    query.status = { $ne: "Paid" };
    query.type = { $ne: "Refund" };
  }

  const now = new Date();
  const entries = await Entry.find(query).sort({ date: 1, createdAt: 1 }).lean();
  const { lines, totals } = statementOf(entries, now);

  return res.json({
    business: serializeReferenceOption(business),
    from: range.$gte || null,
    to: rangeEndDay(to),
    unpaidOnly: onlyUnpaid,
    generatedAt: now,
    lines,
    totals
  });
});
