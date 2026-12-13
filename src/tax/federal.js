// The federal income tax the business's profit brings, and the quarterly
// estimated payments (Form 1040-ES) that cover it.
//
// An estimate, not a return: it uses the year's brackets and standard
// deduction, self-employment tax (Schedule SE), half of it deducted, and the
// 20% qualified business income deduction below its income limit. It does not
// know about credits, itemized deductions, health insurance or retirement
// contributions; the screens say so and point to the accountant.
import { FederalTaxPayment } from "../models/FederalTaxPayment.js";
import { roundMoney } from "../utils.js";
import { bracketTax, businessDay, federalFor, isoDate, marginalRate } from "./rules.js";

const SE_SHARE = 0.9235;
const SS_RATE = 0.124;
const MEDICARE_RATE = 0.029;
const ADDITIONAL_MEDICARE = 0.009;

/** Federal tax on a year's business profit plus the owner's other income. */
export function estimateFederalTax({ profit, year, profile }) {
  const { params, year: figuresYear, fallback } = federalFor(year);
  const status = profile.filingStatus || "single";
  const other = Number(profile.otherIncome) || 0;
  const seEarnings = profit > 0 ? profit * SE_SHARE : 0;
  // Under $400 of earnings owes no self-employment tax.
  const seBase = seEarnings >= 400 ? seEarnings : 0;
  const socialSecurity = Math.min(seBase, params.socialSecurityWageBase) * SS_RATE;
  const medicare = seBase * MEDICARE_RATE;
  const additionalMedicare = Math.max(0, seBase + other - params.additionalMedicareOver[status]) * ADDITIONAL_MEDICARE;
  const seTax = socialSecurity + medicare;
  const halfSeTax = seTax / 2;

  const agi = Math.max(0, profit + other - halfSeTax);
  const standardDeduction = params.standardDeduction[status];
  const beforeQbi = Math.max(0, agi - standardDeduction);
  const qbiEligible = beforeQbi <= params.qbiFullBelow[status];
  const qbi = qbiEligible && profit > 0 ? Math.min(params.qbiRate * (profit - halfSeTax), params.qbiRate * beforeQbi) : 0;
  const taxable = Math.max(0, beforeQbi - qbi);
  const incomeTax = bracketTax(taxable, params.brackets[status]);
  const total = incomeTax + seTax + additionalMedicare;

  return {
    figuresYear,
    figuresAreLastKnown: fallback,
    filingStatus: status,
    profit: roundMoney(profit),
    otherIncome: roundMoney(other),
    seEarnings: roundMoney(seBase),
    socialSecurityTax: roundMoney(socialSecurity),
    medicareTax: roundMoney(medicare),
    selfEmploymentTax: roundMoney(seTax),
    additionalMedicareTax: roundMoney(additionalMedicare),
    halfSeTaxDeduction: roundMoney(halfSeTax),
    agi: roundMoney(agi),
    standardDeduction,
    qbiDeduction: roundMoney(qbi),
    qbiLimited: !qbiEligible,
    taxableIncome: roundMoney(taxable),
    incomeTax: roundMoney(incomeTax),
    marginalRate: marginalRate(taxable, params.brackets[status]),
    totalTax: roundMoney(total)
  };
}

/**
 * The tax the business adds: the total with its profit less the total
 * without it. Divided by the profit, this is the share of each dollar of
 * profit to put aside.
 */
export function businessShareOfTax({ profit, year, profile }) {
  const withBusiness = estimateFederalTax({ profit, year, profile });
  const without = profile.otherIncome > 0 ? estimateFederalTax({ profit: 0, year, profile }).totalTax : 0;
  const tax = Math.max(0, withBusiness.totalTax - without);
  return { tax: roundMoney(tax), rate: profit > 0 ? tax / profit : 0, estimate: withBusiness };
}

/** The four 1040-ES due dates for a tax year, moved off weekends and holidays. */
export function estimateDueDates(year) {
  return [
    { installment: 1, dueDate: businessDay(isoDate(year, 4, 15)), covers: "Jan 1 to Mar 31" },
    { installment: 2, dueDate: businessDay(isoDate(year, 6, 15)), covers: "Apr 1 to May 31" },
    { installment: 3, dueDate: businessDay(isoDate(year, 9, 15)), covers: "Jun 1 to Aug 31" },
    { installment: 4, dueDate: businessDay(isoDate(year + 1, 1, 15)), covers: "Sep 1 to Dec 31" }
  ];
}

/**
 * The year's profit carried to Dec 31 at the pace it has been made since the
 * first record of the year. A finished year is its actual profit.
 */
export function projectProfit({ profitToDate, year, firstRecordDate, today }) {
  const yearStart = Date.UTC(year, 0, 1);
  const yearEnd = Date.UTC(year + 1, 0, 1);
  const now = today.getTime();
  if (now >= yearEnd || profitToDate <= 0) return { projected: profitToDate, projectedFromDays: null };
  const from = Math.max(yearStart, firstRecordDate ? new Date(firstRecordDate).getTime() : yearStart);
  const daysSoFar = Math.max(1, (now - from) / 86400000);
  const daysTotal = (yearEnd - from) / 86400000;
  // Under a month of records is too little to carry forward.
  if (daysSoFar < 30) return { projected: profitToDate, projectedFromDays: Math.round(daysSoFar) };
  return { projected: profitToDate * (daysTotal / daysSoFar), projectedFromDays: Math.round(daysSoFar) };
}

/**
 * What the year's estimated payments should add up to (the "required annual
 * payment"): the smaller of 90% of this year's tax and 100% of last year's
 * (110% when last year's AGI was over $150,000), less tax withheld.
 */
export function requiredAnnualPayment({ projectedTax, profile }) {
  const ninety = projectedTax * 0.9;
  const prior = profile.priorYearTax;
  const priorShare = typeof prior === "number" ? prior * ((profile.priorYearAgi ?? 0) > 150000 ? 1.1 : 1) : null;
  const basis = priorShare !== null && priorShare < ninety ? "prior-year" : "current-year";
  const required = Math.max(0, Math.min(ninety, priorShare ?? Infinity) - (Number(profile.withholding) || 0));
  return { required: roundMoney(required), basis, ninetyPercent: roundMoney(ninety), priorYearShare: priorShare === null ? null : roundMoney(priorShare) };
}

/** Each installment: what should have been paid by then, what was, and what is short. */
export function installments({ year, required, payments, today }) {
  const todayIso = today.toISOString().slice(0, 10);
  return estimateDueDates(year).map((slot) => {
    const target = roundMoney((required * slot.installment) / 4);
    const paidByDue = roundMoney(
      payments.filter((p) => p.datePaid.toISOString().slice(0, 10) <= slot.dueDate).reduce((sum, p) => sum + p.amount, 0)
    );
    const paidSoFar = roundMoney(payments.reduce((sum, p) => sum + p.amount, 0));
    const shortAtDue = roundMoney(Math.max(0, target - paidByDue));
    const toPayNow = roundMoney(Math.max(0, target - paidSoFar));
    const past = todayIso > slot.dueDate;
    let status = "upcoming";
    if (toPayNow <= 0.005 && (!past || shortAtDue <= 0.005)) status = "paid";
    else if (past) status = toPayNow <= 0.005 ? "paid-late" : "missed";
    return { ...slot, cumulativeTarget: target, paidByDue, shortAtDue, toPayNow, status };
  });
}

export async function federalPayments(accountId, year) {
  const rows = await FederalTaxPayment.find({ accountId, taxYear: year }).sort({ datePaid: 1 }).lean();
  return rows.map((p) => ({
    _id: String(p._id),
    taxYear: p.taxYear,
    kind: p.kind,
    amount: roundMoney(p.amount),
    datePaid: p.datePaid,
    confirmation: p.confirmation || "",
    note: p.note || ""
  }));
}
