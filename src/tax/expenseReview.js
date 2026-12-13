// Sorting the year's "Other" and uncategorized expenses into the lines of the
// tax return. Each one gets a suggested category from its description and
// notes, with the reason, for the owner to accept or change; nothing changes
// until they do.
import mongoose from "mongoose";
import { Entry } from "../models/Entry.js";
import { FederalTaxPayment } from "../models/FederalTaxPayment.js";
import { EXPENSE_CATEGORIES } from "../constants.js";
import { roundMoney } from "../utils.js";
import { deleteEntryRecord } from "../entries/records.js";

// First match wins, so the specific rules come before the general ones.
const RULES = [
  [/\b(car|van|auto|truck|vehicle)\s+(monthly\s+)?payment|\bvan monthly\b|auto loan|car note/i, "Vehicle payment", "A vehicle loan payment"],
  [/insurance/i, (text) => (/\b(car|van|auto|vehicle|progressive|geico|state farm|allstate)\b/i.test(text) ? "Vehicle insurance" : "Business insurance"), "Insurance"],
  [/\b(ez ?tag|txtag|toll|parking)\b/i, "Parking & tolls", "Tolls and parking count with either vehicle method"],
  [/\bsales tax|comptroller\b/i, "Sales tax paid", "Sales tax sent to Texas"],
  [/\b(late (tax )?fee|penalt|late \w+ payment)/i, "Penalties & fines", "A late fee or penalty"],
  [/\b(tax expectation|estimated tax|irs\b|1040|federal tax|income tax)/i, "Income tax paid", "Looks like a federal tax payment"],
  [/\btaxes? payment\b/i, "Sales tax paid", "A tax payment (check whether it was Texas or the IRS)"],
  [/\b(oil change|tire|alignment|brake|body work|bumper|windshield|vent glass|headlight|autozone|o'?reilly|take 5|roadside|transmission|van |vehicle|car parts|locksmith)/i, "Vehicle repairs", "Upkeep of the van"],
  [/\b(gas|fuel|shell|exxon|chevron|valero|buc-?ee'?s|murphy usa)\b/i, "Gas", "Fuel"],
  [/\b(llc|s\.?o\.?s\.?|secretary of state|license|permit|registration|franchise)\b/i, "Licenses & fees", "A state fee or license"],
  [/\b(cpa|accountant|attorney|lawyer|legal|bookkeep)/i, "Legal & professional", "Professional services"],
  [/\b(marketplace|for resale|to resell|we buy|that we buy|banned ps5|(ps5|playstation|xbox|switch)\b.*purchase|dualsense|controllers?)\b/i, "Devices to resell", "A console or controller bought to fix and sell (cost of goods)"],
  [/\b(drill|hot air|soldering station|station|multimeter|screwdriver|microscope|tool)/i, "Tools & Equipment", "A tool"],
  [/\b(thermal|flux|gloves|wick|paste|pads|q-?tips|consumable|supplies|flex seal|cleaning|fan|tape|alcohol)/i, "Supplies", "Shop supplies"],
  [/\b(instagram|facebook|meta ads|google ads|tiktok|boost|flyer|business cards|ads?)\b/i, "Marketing", "Advertising"],
  [/\b(t-?mobile|verizon|at&t|phone bill|internet|comcast|xfinity|spectrum|mint mobile)\b/i, "Phone & internet", "Phone or internet"],
  [/\b(adobe|google workspace|subscription|software|chatgpt|openai|claude|icloud|canva|domain|hosting|cloudflare|shopify|wix|squarespace|apple\.com)\b/i, "Software & subscriptions", "Software"],
  [/\b(stripe|square fee|processing fee|paypal fee|bank fee|checks|overdraft|wire fee)\b/i, "Bank & card fees", "Bank or payment fees"],
  [/\b(usps|ups|fedex|shipping|postage|label)\b/i, "Shipping", "Shipping"],
  [/\b(storage unit|storage|rent)\b/i, "Rent", "Rent"],
  [/\b(lunch|dinner|breakfast|restaurant|meal|mcdonald|chick-?fil|taco|starbucks|whataburger)\b/i, "Meals", "A meal (half is deductible)"],
  [/\b(hotel|airbnb|flight|airline)\b/i, "Travel", "Travel away from home"],
  [/\b(helper|assistant|contractor|subcontract)\b/i, "Contract labor", "Paid to someone who helped"]
];

// Things that are not an expense at all, with what to do instead.
const ADVICE = [
  [/\brefund\b/i, "Money back to a customer is better recorded as a Refund on the original job, so it comes off the sales tax too."],
  [/\b(aliexpress|stock lands|inventory)\b/i, "If these parts went into Inventory, they are already counted when used on a job; buying them here too would count them twice."],
  [/\b(damaged|to cover|replacement for customer)\b/i, "A customer's device you replaced: keep it as Other with a clear description."]
];

export function suggestCategory(description = "", notes = "") {
  const text = `${description} ${notes}`;
  for (const [pattern, category, reason] of RULES) {
    if (pattern.test(text)) {
      const value = typeof category === "function" ? category(text) : category;
      return { category: value, reason };
    }
  }
  return { category: "", reason: "" };
}

export function adviceFor(description = "", notes = "") {
  const text = `${description} ${notes}`;
  return ADVICE.find(([pattern]) => pattern.test(text))?.[1] || "";
}

const yearRange = (year) => ({ $gte: new Date(Date.UTC(year, 0, 1)), $lt: new Date(Date.UTC(year + 1, 0, 1)) });

/** The year's expenses still on Other or no category, each with a suggestion. */
export async function getExpenseReview(accountId, year) {
  const rows = await Entry.find({
    accountId,
    type: "Expenses",
    date: yearRange(year),
    $or: [{ category: { $in: ["Other", "", null] } }, { category: { $exists: false } }]
  })
    .select("date description notes expense category receipt")
    .sort({ date: -1 })
    .lean();

  const items = rows.map((row) => {
    const suggestion = suggestCategory(row.description, row.notes);
    return {
      _id: String(row._id),
      date: row.date,
      description: row.description || "",
      notes: String(row.notes || "").slice(0, 200),
      amount: roundMoney(row.expense || 0),
      category: row.category || "",
      hasReceipt: Boolean(row.receipt?.path),
      suggestion: suggestion.category,
      reason: suggestion.reason,
      advice: adviceFor(row.description, row.notes)
    };
  });
  return {
    year,
    categories: EXPENSE_CATEGORIES,
    items,
    total: roundMoney(items.reduce((sum, item) => sum + item.amount, 0)),
    withSuggestion: items.filter((item) => item.suggestion && item.suggestion !== item.category).length
  };
}

/** Sets categories on expenses: changes = [{ id, category }]. */
export async function applyCategories(accountId, changes) {
  if (!Array.isArray(changes) || changes.length === 0) return { error: "changes must list at least one { id, category }." };
  if (changes.length > 500) return { error: "At most 500 changes at a time." };
  for (const change of changes) {
    if (!mongoose.Types.ObjectId.isValid(String(change?.id))) return { error: "Every change needs a valid expense id." };
    if (!EXPENSE_CATEGORIES.includes(change.category)) return { error: `Unknown category "${change.category}".` };
  }
  const writes = changes.map((change) => ({
    updateOne: { filter: { _id: change.id, accountId, type: "Expenses" }, update: { $set: { category: change.category } } }
  }));
  const result = await Entry.bulkWrite(writes);
  return { updated: result.modifiedCount ?? 0, matched: result.matchedCount ?? 0 };
}

/**
 * Turns an expense that was really a federal tax payment into a federal
 * payment for its year, and removes the expense, so it stops lowering the
 * profit and starts counting toward the estimate.
 */
export async function moveToFederalPayment(accountId, entryId) {
  if (!mongoose.Types.ObjectId.isValid(String(entryId))) return { error: "Invalid expense id.", status: 400 };
  const entry = await Entry.findOne({ _id: entryId, accountId, type: "Expenses" }).lean();
  if (!entry) return { error: "Expense not found.", status: 404 };
  // Removing the expense would take its receipt photo with it.
  if (entry.receipt?.path) return { error: "This expense has a receipt photo. Remove the photo first, or keep it as Income tax paid.", status: 409 };
  const payment = await FederalTaxPayment.create({
    accountId,
    taxYear: entry.date.getUTCFullYear(),
    kind: "estimate",
    amount: roundMoney(entry.expense || 0),
    datePaid: entry.date,
    note: `Moved from expense: ${entry.description || "no description"}`.slice(0, 300)
  });
  await deleteEntryRecord(accountId, entryId);
  return { payment: { _id: String(payment._id), taxYear: payment.taxYear, amount: payment.amount, datePaid: payment.datePaid } };
}
