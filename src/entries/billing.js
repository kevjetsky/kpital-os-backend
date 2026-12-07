import { roundMoney, startOfUtcDay } from "../utils.js";

// A record is overdue once its due date has passed and it has not been paid.
// Refunds hand money back, so they are never owed.
export function overdueFilter(now = new Date()) {
  return {
    dueDate: { $ne: null, $lt: startOfUtcDay(now) },
    status: { $ne: "Paid" },
    type: { $ne: "Refund" }
  };
}

const paymentsTotal = (entry) =>
  roundMoney((entry.payments || []).reduce((sum, payment) => sum + (payment.amount || 0), 0));

// What the customer was billed and still owes on one record, tax on top.
export function billingFor(entry, now = new Date()) {
  const isRefund = entry.type === "Refund";
  const subtotal = roundMoney(isRefund ? -(entry.expense || 0) : entry.income || 0);
  const salesTax = roundMoney(entry.salesTax || 0);
  const total = roundMoney(subtotal + salesTax);
  const payments = paymentsTotal(entry);
  // Marking a record Paid settles it even when no payment lines were logged.
  const settled = isRefund || entry.status === "Paid";
  const balance = settled ? 0 : roundMoney(Math.max(0, total - payments));
  const paid = isRefund ? 0 : entry.status === "Paid" ? total : roundMoney(Math.min(payments, total));
  const overdue = balance > 0 && Boolean(entry.dueDate) && new Date(entry.dueDate) < startOfUtcDay(now);
  return { subtotal, salesTax, total, paid, balance, overdue };
}
