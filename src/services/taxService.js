import { Entry } from "../models/Entry.js";
import { PROFIT_NEUTRAL_ENTRY_TYPES } from "../constants.js";
import { frequencyFor, getTaxProfile } from "../tax/profile.js";
import { getSalesTaxYear } from "../tax/salesTax.js";
import { roundMoney, toAccountObjectId } from "../utils.js";

// Quarters use the entry's calendar date in UTC. Entries store date-only values
// at UTC midnight, so UTC month/year here matches how the frontend groups the
// tax report (Q1 = Jan–Mar, Q2 = Apr–Jun, Q3 = Jul–Sep, Q4 = Oct–Dec).
export function quarterOfMonth(monthIndex0) {
  return Math.floor(monthIndex0 / 3) + 1;
}

export function periodLabel(year, quarter) {
  return `${year}-Q${quarter}`;
}

export function quarterOfDate(date) {
  const d = date instanceof Date ? date : new Date(date);
  return { year: d.getUTCFullYear(), quarter: quarterOfMonth(d.getUTCMonth()) };
}

// The year's sales tax by quarter (and by the period the business files at),
// collected vs. paid to the state and the timely-filing discount kept, plus the
// payment records. See src/tax/salesTax.js.
export async function getLiability(accountId, year) {
  const { profile, salesTaxRate } = await getTaxProfile(accountId);
  const data = await getSalesTaxYear(accountId, year, { frequency: frequencyFor(profile, year), rate: salesTaxRate });
  return {
    year,
    frequency: data.frequency,
    quarters: data.quarters,
    periods: data.periods,
    totals: data.totals,
    remittances: data.remittances
  };
}

// Collected minus paid for a single quarter, for the reminder when one closes.
export async function getQuarterOwed(accountId, year, quarter) {
  const data = await getSalesTaxYear(accountId, year);
  const q = data.quarters[quarter - 1];
  return { period: q.period, collected: q.collected, remitted: q.remitted, owed: q.owed };
}

const JOB_TYPES = ["Repair", "Sales"];
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// Everything an accountant asks for at year end, in one answer: a profit and
// loss for the calendar year, the sales tax position by quarter, and the same
// figures month by month.
//
// Profit is worked out here from income and costs rather than summed from the
// stored netProfit: records saved under the old rule had sales tax taken out of
// that figure, and a tax return wants one rule applied to the whole year.
export async function getYearEndPackage(accountId, year) {
  const match = {
    accountId: toAccountObjectId(accountId),
    date: { $gte: new Date(Date.UTC(year, 0, 1)), $lt: new Date(Date.UTC(year + 1, 0, 1)) }
  };

  const [byMonthAndType, byCategory, liability, years] = await Promise.all([
    Entry.aggregate([
      { $match: match },
      {
        $group: {
          _id: { month: { $month: { date: "$date", timezone: "UTC" } }, type: "$type" },
          income: { $sum: "$income" },
          expense: { $sum: "$expense" },
          parts: { $sum: "$inventoryCost" },
          exemptIncome: { $sum: { $cond: ["$taxExempt", "$income", 0] } },
          exemptExpense: { $sum: { $cond: ["$taxExempt", "$expense", 0] } },
          count: { $sum: 1 }
        }
      }
    ]),
    Entry.aggregate([
      { $match: { ...match, type: "Expenses" } },
      // No category and an empty one are the same thing: one Uncategorized row.
      { $group: { _id: { $ifNull: ["$category", ""] }, amount: { $sum: "$expense" }, count: { $sum: 1 } } }
    ]),
    getLiability(accountId, year),
    Entry.aggregate([
      { $match: { accountId: toAccountObjectId(accountId) } },
      { $group: { _id: { $year: { date: "$date", timezone: "UTC" } } } }
    ])
  ]);

  const blank = () => ({
    repairs: 0, sales: 0, refunds: 0, parts: 0, otherJobCosts: 0, operatingExpenses: 0, payroll: 0, ownerDraws: 0, exempt: 0, records: 0
  });
  const months = MONTH_NAMES.map(() => blank());
  const counts = { jobs: 0, refunds: 0, expenses: 0, payroll: 0, ownerDraws: 0 };

  for (const row of byMonthAndType) {
    const month = months[row._id.month - 1];
    const type = row._id.type;
    month.records += row.count;
    if (JOB_TYPES.includes(type)) {
      month[type === "Repair" ? "repairs" : "sales"] += row.income;
      month.parts += row.parts;
      // A job's expense is the parts it used plus anything else spent on it.
      month.otherJobCosts += row.expense - row.parts;
      month.exempt += row.exemptIncome;
      counts.jobs += row.count;
    } else if (type === "Refund") {
      month.refunds += row.expense;
      month.exempt -= row.exemptExpense;
      counts.refunds += row.count;
    } else if (type === "Expenses") {
      month.operatingExpenses += row.expense;
      counts.expenses += row.count;
    } else if (type === "Payroll") {
      month.payroll += row.expense;
      counts.payroll += row.count;
    } else if (PROFIT_NEUTRAL_ENTRY_TYPES.includes(type)) {
      month.ownerDraws += row.expense;
      counts.ownerDraws += row.count;
    }
  }

  const figures = (m) => {
    const grossIncome = roundMoney(m.repairs + m.sales);
    const netIncome = roundMoney(grossIncome - m.refunds);
    const costOfGoods = roundMoney(m.parts + m.otherJobCosts);
    const expenses = roundMoney(m.operatingExpenses + m.payroll);
    return { grossIncome, netIncome, costOfGoods, expenses, netProfit: roundMoney(netIncome - costOfGoods - expenses) };
  };

  const total = months.reduce((sum, month) => {
    for (const key of Object.keys(sum)) sum[key] += month[key];
    return sum;
  }, blank());
  const yearFigures = figures(total);
  const exemptSales = roundMoney(total.exempt);

  return {
    year,
    generatedAt: new Date().toISOString(),
    counts,
    income: {
      repairs: roundMoney(total.repairs),
      sales: roundMoney(total.sales),
      gross: yearFigures.grossIncome,
      refunds: roundMoney(total.refunds),
      net: yearFigures.netIncome
    },
    costOfGoods: {
      parts: roundMoney(total.parts),
      otherJobCosts: roundMoney(total.otherJobCosts),
      total: yearFigures.costOfGoods
    },
    grossProfit: roundMoney(yearFigures.netIncome - yearFigures.costOfGoods),
    expenses: {
      byCategory: byCategory
        .map((row) => ({ category: row._id || "Uncategorized", amount: roundMoney(row.amount), count: row.count }))
        .sort((a, b) => b.amount - a.amount),
      operating: roundMoney(total.operatingExpenses),
      payroll: roundMoney(total.payroll),
      total: yearFigures.expenses
    },
    netProfit: yearFigures.netProfit,
    // Money the owner took out. Not deductible, so it is not in the profit above.
    ownerDraws: roundMoney(total.ownerDraws),
    salesTax: {
      taxableSales: roundMoney(yearFigures.netIncome - exemptSales),
      exemptSales,
      quarters: liability.quarters,
      totals: liability.totals
    },
    // The sales tax return, quarter by quarter: what was sold, what came back,
    // what was exempt, and so what tax was due on.
    taxReport: [1, 2, 3, 4].map((quarter) => {
      const sum = months.slice((quarter - 1) * 3, quarter * 3).reduce((total, month) => {
        for (const key of Object.keys(total)) total[key] += month[key];
        return total;
      }, blank());
      const grossIncome = roundMoney(sum.repairs + sum.sales);
      const refunds = roundMoney(sum.refunds);
      const exempt = roundMoney(sum.exempt);
      return {
        quarter,
        records: sum.records,
        grossIncome,
        refunds,
        exempt,
        taxable: roundMoney(grossIncome - refunds - exempt),
        salesTax: liability.quarters[quarter - 1].collected
      };
    }),
    // Every year the account has records in, newest first, for the year picker.
    availableYears: years.map((row) => row._id).filter(Number.isInteger).sort((a, b) => b - a),
    months: months.map((month, index) => ({
      month: index + 1,
      label: MONTH_NAMES[index],
      ...figures(month),
      refunds: roundMoney(month.refunds),
      ownerDraws: roundMoney(month.ownerDraws)
    }))
  };
}
