// One year's tax picture: the Schedule C worksheet, the federal estimate and
// its quarterly payments, the mileage summary, Texas sales tax by filing
// period, and the 1099 checks. The Tax Report and the accountant package both
// read this.
import { Entry } from "../models/Entry.js";
import { getYearEndPackage } from "../services/taxService.js";
import { roundMoney } from "../utils.js";
import { businessShareOfTax, estimateFederalTax, federalPayments, installments, projectProfit, requiredAnnualPayment } from "./federal.js";
import { contractorPayees, incomeByMethod } from "./forms1099.js";
import { getMileageLog } from "./mileage.js";
import { frequencyFor, getTaxProfile } from "./profile.js";
import { getSalesTaxYear } from "./salesTax.js";
import { buildScheduleC } from "./scheduleC.js";

async function firstRecordDate(accountId, year) {
  const first = await Entry.findOne({
    accountId,
    date: { $gte: new Date(Date.UTC(year, 0, 1)), $lt: new Date(Date.UTC(year + 1, 0, 1)) }
  })
    .sort({ date: 1 })
    .select("date")
    .lean();
  return first?.date || null;
}

/** The federal side for a year, from its Schedule C profit. */
export async function federalYear(accountId, year, { profit, profile, today, firstDate }) {
  const payments = await federalPayments(accountId, year);
  const paid = roundMoney(payments.reduce((sum, p) => sum + p.amount, 0));
  const share = businessShareOfTax({ profit, year, profile });
  const { projected, projectedFromDays } = projectProfit({ profitToDate: profit, year, firstRecordDate: firstDate, today });
  const projectedEstimate = estimateFederalTax({ profit: projected, year, profile });
  const required = requiredAnnualPayment({ projectedTax: projectedEstimate.totalTax, profile });
  const yearOver = today.getTime() >= Date.UTC(year + 1, 0, 1);
  const withholding = Number(profile.withholding) || 0;
  return {
    year,
    estimate: share.estimate,
    businessTax: share.tax,
    setAsideRate: share.rate,
    projectedProfit: roundMoney(projected),
    projectedFromDays,
    projectedTax: projectedEstimate.totalTax,
    required,
    installments: installments({ year, required: required.required, payments, today }),
    payments,
    paid,
    withholding,
    // With the return: the year's tax less what was paid and withheld.
    balanceAtReturn: roundMoney(share.estimate.totalTax - paid - withholding),
    yearOver
  };
}

export async function getTaxOverview(accountId, year, { today = new Date() } = {}) {
  const { profile, salesTaxRate, salesTaxRateSet } = await getTaxProfile(accountId);
  const [pack, mileage, salesTax, methods, payees, firstDate] = await Promise.all([
    getYearEndPackage(accountId, year),
    getMileageLog(accountId, year, profile),
    getSalesTaxYear(accountId, year, { frequency: frequencyFor(profile, year), rate: salesTaxRate, today }),
    incomeByMethod(accountId, year),
    contractorPayees(accountId, year),
    firstRecordDate(accountId, year)
  ]);

  const scheduleC = buildScheduleC({
    pack,
    byCategory: pack.expenses.byCategory.map((row) => ({ category: row.category === "Uncategorized" ? "" : row.category, amount: row.amount })),
    mileage: { deduction: mileage.totals?.deduction || 0, businessShare: mileage.totals?.businessShare ?? 1 },
    method: profile.vehicleMethod
  });
  const federal = await federalYear(accountId, year, { profit: scheduleC.line31NetProfit, profile, today, firstDate });

  const { days, ...mileageSummary } = mileage;
  return {
    year,
    generatedAt: new Date().toISOString(),
    profile,
    salesTaxRate,
    salesTaxRateSet,
    pack,
    scheduleC,
    federal,
    mileage: { ...mileageSummary, dayCount: days.length },
    salesTax: { ...salesTax, months: undefined },
    incomeByMethod: methods,
    contractors: payees
  };
}
