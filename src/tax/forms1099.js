// The information returns around the business:
//  - 1099-K forms it will receive: money taken through card processors and
//    payment apps, by method, so the totals can be checked against the forms.
//  - 1099-NEC forms it may have to send: people paid for work (Payroll records
//    and Contract labor expenses) at or over the year's threshold.
import { Entry } from "../models/Entry.js";
import { roundMoney } from "../utils.js";

// Payment card processors report every card sale, whatever the amount; payment
// apps report business payments over $20,000 and 200 payments in the year.
// Zelle, Chime and cash do not send a 1099-K.
const K_RULES = {
  Card: { issuer: "card processor", always: true },
  "Apple Pay": { issuer: "card processor", always: true },
  PayPal: { issuer: "PayPal" },
  Venmo: { issuer: "Venmo (business profile)" },
  "Cash App": { issuer: "Cash App (business account)" }
};
const K_THRESHOLD = { amount: 20000, count: 200 };
// 1099-NEC: $600 for payments made through 2025, $2,000 from 2026 (indexed after 2026).
export const necThreshold = (year) => (year >= 2026 ? 2000 : 600);
const INCOME_TYPES = ["Repair", "Sales"];

const yearRange = (year) => ({ $gte: new Date(Date.UTC(year, 0, 1)), $lt: new Date(Date.UTC(year + 1, 0, 1)) });
const inYear = (date, year) => date && new Date(date).getUTCFullYear() === year;

/** Money received in the year, by how it was paid. */
export async function incomeByMethod(accountId, year) {
  // A payment logged on a job counts on the day it came in, which can be a
  // year after the job; a job marked Paid with no payments logged counts on
  // the job's date for its full amount.
  const from = new Date(Date.UTC(year - 1, 0, 1));
  const entries = await Entry.find({ accountId, type: { $in: INCOME_TYPES }, date: { $gte: from, $lt: yearRange(year).$lt } })
    .select("date income salesTax status paymentMethod payments")
    .lean();

  const byMethod = new Map();
  const add = (method, amount) => {
    const key = method || "Not recorded";
    const row = byMethod.get(key) || { method: key, amount: 0, count: 0 };
    row.amount += amount;
    row.count += 1;
    byMethod.set(key, row);
  };
  for (const entry of entries) {
    const payments = (entry.payments || []).filter((p) => inYear(p.date, year));
    if ((entry.payments || []).length > 0) {
      for (const payment of payments) add(payment.method || entry.paymentMethod, payment.amount || 0);
    } else if (entry.status === "Paid" && inYear(entry.date, year)) {
      add(entry.paymentMethod, (entry.income || 0) + (entry.salesTax || 0));
    }
  }

  const rows = [...byMethod.values()]
    .map((row) => {
      const rule = K_RULES[row.method];
      const over = row.amount > K_THRESHOLD.amount && row.count > K_THRESHOLD.count;
      return {
        method: row.method,
        amount: roundMoney(row.amount),
        count: row.count,
        issuer: rule?.issuer || null,
        expect1099K: Boolean(rule && (rule.always || over))
      };
    })
    .sort((a, b) => b.amount - a.amount);
  return {
    year,
    rows,
    total: roundMoney(rows.reduce((sum, row) => sum + row.amount, 0)),
    expected1099KTotal: roundMoney(rows.filter((row) => row.expect1099K).reduce((sum, row) => sum + row.amount, 0)),
    threshold: K_THRESHOLD
  };
}

// Methods that a card processor or app already reports for the payee; those
// payments go on the processor's 1099-K, not on a 1099-NEC from the business.
const REPORTED_BY_PROCESSOR = ["Card", "Apple Pay", "PayPal", "Venmo", "Cash App"];

/** People paid for work in the year, with who reaches the 1099-NEC threshold. */
export async function contractorPayees(accountId, year) {
  const entries = await Entry.find({
    accountId,
    date: yearRange(year),
    $or: [{ type: "Payroll" }, { type: "Expenses", category: "Contract labor" }]
  })
    .select("type description customerName businessName expense paymentMethod")
    .lean();

  const byName = new Map();
  for (const entry of entries) {
    const name = (entry.customerName || entry.businessName || entry.description || "Unnamed").trim();
    const key = name.toLowerCase();
    const row = byName.get(key) || { name, total: 0, reportable: 0, count: 0 };
    row.total += entry.expense || 0;
    if (!REPORTED_BY_PROCESSOR.includes(entry.paymentMethod)) row.reportable += entry.expense || 0;
    row.count += 1;
    byName.set(key, row);
  }
  const threshold = necThreshold(year);
  const payees = [...byName.values()]
    .map((row) => ({
      name: row.name,
      total: roundMoney(row.total),
      reportable: roundMoney(row.reportable),
      count: row.count,
      needs1099: row.reportable >= threshold
    }))
    .sort((a, b) => b.total - a.total);
  return { year, threshold, payees, needed: payees.filter((p) => p.needs1099).length };
}
