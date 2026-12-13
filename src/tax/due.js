// Every tax deadline that needs the owner now or soon, soonest first: Texas
// sales tax returns, federal estimated payments and the federal return, the
// Texas franchise report for an LLC, 1099-NEC forms, and setup the numbers
// depend on. Each says how much, by when, and exactly what to pick on the
// state's or the IRS's site.
import { Entry } from "../models/Entry.js";
import { getYearEndPackage } from "../services/taxService.js";
import { roundMoney } from "../utils.js";
import { contractorPayees } from "./forms1099.js";
import { getMileageLog } from "./mileage.js";
import { federalYear } from "./overview.js";
import { frequencyFor, getTaxProfile } from "./profile.js";
import { TEXAS, businessDay, isoDate } from "./rules.js";
import { getSalesTaxYear } from "./salesTax.js";
import { buildScheduleC } from "./scheduleC.js";

const DUE_SOON_DAYS = 14;
const SALES_TYPES = ["Repair", "Sales"];
const RECENTLY_PAID_DAYS = 45;
const IRS_ONLINE_ACCOUNT = "https://www.irs.gov/payments/your-online-account";
const FRANCHISE_URL = "https://comptroller.texas.gov/taxes/franchise/";
const IRIS_URL = "https://www.irs.gov/filing/e-file-information-returns-with-iris";

const money = (n) => `$${roundMoney(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const daysBetween = (fromIso, toIso) => Math.round((Date.parse(`${toIso}T00:00:00Z`) - Date.parse(`${fromIso}T00:00:00Z`)) / 86400000);

function timing(todayIso, dueDate, done) {
  const days = daysBetween(todayIso, dueDate);
  if (done) return { status: "done", daysLeft: days };
  if (days < 0) return { status: "overdue", daysLeft: days };
  return { status: days <= DUE_SOON_DAYS ? "due-soon" : "upcoming", daysLeft: days };
}

// The first day of a filing period.
function periodStart(p) {
  if (p.periodType === "month") return isoDate(p.year, p.month, 1);
  if (p.periodType === "year") return isoDate(p.year, 1, 1);
  return isoDate(p.year, p.quarter * 3 - 2, 1);
}

// Why the return comes out above the tax the records collected, when it does.
function salesGapNote(p) {
  const gap = roundMoney(p.taxAtRate - p.collected);
  if (Math.abs(gap) < 1 || p.status === "paid") return undefined;
  if (gap < 0) return `The records collected ${money(p.collected)}, more than ${money(p.taxAtRate)} at your rate. Tax collected is owed to Texas, so the amount here uses it.`;
  const untaxed = p.untaxedCount
    ? `${p.untaxedCount} sale${p.untaxedCount === 1 ? "" : "s"} (${money(p.untaxedSales)}) charged no tax but ${p.untaxedCount === 1 ? "is" : "are"} not marked tax-exempt. If ${p.untaxedCount === 1 ? "it was" : "they were"} exempt (resale certificate, out of state), mark ${p.untaxedCount === 1 ? "it" : "them"} tax-exempt before filing; otherwise Texas counts the tax on ${p.untaxedCount === 1 ? "it" : "them"}.`
    : "Some records charged a different rate than your current one.";
  return `WebFile works out ${money(p.taxAtRate)} on these sales; the records collected ${money(p.collected)}. ${untaxed}`;
}

// The last day of a filing period.
function periodEnd(p) {
  const lastMonth = p.periodType === "month" ? p.month : p.periodType === "year" ? 12 : p.quarter * 3;
  return new Date(Date.UTC(p.year, lastMonth, 0)).toISOString().slice(0, 10);
}

// firstSaleIso: the day of the first sale ever recorded. Periods that ended
// before it are from before the business collected tax, so nothing is due.
function salesItems(year, salesTax, todayIso, firstSaleIso) {
  const items = [];
  for (const p of salesTax.periods) {
    if (!firstSaleIso || periodEnd(p) < firstSaleIso) continue;
    const recentlyPaid = p.status === "paid" && p.filed && daysBetween(p.dueDate, todayIso) <= RECENTLY_PAID_DAYS && daysBetween(todayIso, p.dueDate) <= 60;
    if (!(p.status === "due" || p.status === "overdue" || p.status === "open" || recentlyPaid)) continue;
    // Only the period running now is shown while open; later ones are not news.
    if (p.status === "open" && periodStart(p) > todayIso) continue;
    const onTime = daysBetween(todayIso, p.dueDate) >= 0;
    items.push({
      id: `sales-${p.period}`,
      kind: "sales",
      title: `Texas sales tax · ${p.label}`,
      dueDate: p.dueDate,
      ...timing(todayIso, p.dueDate, p.status === "paid"),
      open: p.status === "open",
      amount: p.owed,
      discount: onTime ? p.timelyDiscount : 0,
      payAmount: onTime ? p.payIfOnTime : p.owed,
      lines: { totalSales: p.totalSales, taxableSales: p.taxableSales, taxablePurchases: 0, taxAtRate: p.taxAtRate, collected: p.collected },
      note: salesGapNote(p),
      record: { type: "sales", year, period: p.period, periodType: p.periodType, quarter: p.quarter, month: p.month },
      link: { label: "Open Texas WebFile", url: TEXAS.webFileUrl },
      steps: [
        "Sign in to Texas WebFile and choose Sales and Use Tax, then File/Pay.",
        `Pick the period ${p.label}. Total Texas sales: ${money(p.totalSales)}. Taxable sales: ${money(p.taxableSales)}. Taxable purchases: $0.00, unless you bought something for the business with no Texas tax charged.`,
        `WebFile works out the tax${onTime && p.timelyDiscount > 0 ? ` and takes the 0.5% discount (${money(p.timelyDiscount)}) for filing by ${p.dueDate}` : ""}. Check it matches ${money(p.owed)}.`,
        "Pay from your bank account, then save the confirmation number here."
      ]
    });
  }
  return items;
}

function federalItems(fed, todayIso) {
  const items = [];
  const next = fed.installments.find((slot) => slot.dueDate >= todayIso);
  if (next && next.toPayNow > 0.5) {
    const missed = fed.installments.filter((slot) => slot.dueDate < todayIso && slot.shortAtDue > 0.5);
    items.push({
      id: `irs-${fed.year}-es${next.installment}`,
      kind: "federal",
      title: `Federal estimated tax · ${fed.year} payment ${next.installment} of 4`,
      dueDate: next.dueDate,
      ...timing(todayIso, next.dueDate, false),
      amount: next.toPayNow,
      payAmount: next.toPayNow,
      note: missed.length
        ? `Includes ${missed.length === 1 ? "an earlier date" : `${missed.length} earlier dates`} that went unpaid. The IRS may add a small underpayment charge for those; paying now keeps it small.`
        : "",
      record: { type: "federal", taxYear: fed.year, kind: "estimate" },
      link: { label: "Open IRS Direct Pay", url: TEXAS.directPayUrl },
      steps: [
        "Open IRS Direct Pay and choose Make a Payment.",
        `Reason for payment: Estimated Tax. Apply payment to: 1040ES. Tax period: ${fed.year}.`,
        "Verify your identity with a past return you filed (name, SSN, address, filing status).",
        `Pay ${money(next.toPayNow)} from your bank account, then save the confirmation number here.`
      ],
      altLink: { label: "Or pay in your IRS Online Account", url: IRS_ONLINE_ACCOUNT }
    });
  }
  const returnDue = businessDay(isoDate(fed.year + 1, 4, 15));
  if (todayIso >= isoDate(fed.year + 1, 1, 1) && daysBetween(returnDue, todayIso) <= 180) {
    const balance = Math.max(0, fed.balanceAtReturn);
    items.push({
      id: `irs-${fed.year}-return`,
      kind: "federal-return",
      title: `${fed.year} federal return · Form 1040 with Schedule C and SE`,
      dueDate: returnDue,
      ...timing(todayIso, returnDue, false),
      amount: balance,
      payAmount: balance,
      note: "Your accountant files the return. The amount is the estimate less what you paid; their number is the real one.",
      record: { type: "federal", taxYear: fed.year, kind: "balance" },
      link: { label: "Open IRS Direct Pay", url: TEXAS.directPayUrl },
      steps: [
        "Send your accountant the package from the Tax Report.",
        `To pay the balance: IRS Direct Pay, Reason: Balance Due, Apply payment to: 1040, Tax period: ${fed.year}.`,
        "Save the confirmation number here."
      ]
    });
  }
  return items;
}

function franchiseItem(profile, todayIso) {
  if (profile.entityType !== "llc") return null;
  const thisYear = Number(todayIso.slice(0, 4));
  const formedYear = Number(String(profile.llcFormed || "").slice(0, 4)) || null;
  // The first report is due the May after the year the LLC was formed.
  const year = todayIso > businessDay(isoDate(thisYear, 5, 15)) ? thisYear + 1 : thisYear;
  if (formedYear && year <= formedYear) return null;
  const dueDate = businessDay(isoDate(year, 5, 15));
  const key = `franchise-${year}`;
  return {
    id: key,
    kind: "filed",
    title: `Texas franchise tax · ${year} Public Information Report`,
    dueDate,
    ...timing(todayIso, dueDate, profile.filed.includes(key)),
    amount: 0,
    payAmount: 0,
    note: "An LLC with under $2.65 million in revenue owes no franchise tax, but must still file its Public Information Report.",
    record: { type: "filed", key },
    link: { label: "Open Texas franchise tax", url: FRANCHISE_URL },
    steps: ["Sign in to Texas WebFile and choose Franchise Tax.", "File the Public Information Report (owners, managers, address).", "Come back and mark it filed."]
  };
}

export async function getTaxDue(accountId, { today = new Date() } = {}) {
  const todayIso = today.toISOString().slice(0, 10);
  const thisYear = today.getUTCFullYear();
  const { profile, salesTaxRate, salesTaxRateSet } = await getTaxProfile(accountId);
  const years = [thisYear - 1, thisYear];
  const items = [];
  const firstSale = await Entry.findOne({ accountId, type: { $in: SALES_TYPES } }).sort({ date: 1 }).select("date").lean();
  const firstSaleIso = firstSale ? firstSale.date.toISOString().slice(0, 10) : null;

  for (const year of years) {
    const salesTax = await getSalesTaxYear(accountId, year, { frequency: frequencyFor(profile, year), rate: salesTaxRate, today });
    items.push(...salesItems(year, salesTax, todayIso, firstSaleIso));

    const hasRecords = await Entry.exists({ accountId, date: { $gte: new Date(Date.UTC(year, 0, 1)), $lt: new Date(Date.UTC(year + 1, 0, 1)) } });
    if (!hasRecords) continue;
    const [pack, mileage] = await Promise.all([getYearEndPackage(accountId, year), getMileageLog(accountId, year, profile)]);
    const scheduleC = buildScheduleC({
      pack,
      byCategory: pack.expenses.byCategory.map((row) => ({ category: row.category === "Uncategorized" ? "" : row.category, amount: row.amount })),
      mileage: { deduction: mileage.totals?.deduction || 0, businessShare: mileage.totals?.businessShare ?? 1 },
      method: profile.vehicleMethod
    });
    const first = await Entry.findOne({ accountId, date: { $gte: new Date(Date.UTC(year, 0, 1)) } }).sort({ date: 1 }).select("date").lean();
    const fed = await federalYear(accountId, year, { profit: scheduleC.line31NetProfit, profile, today, firstDate: first?.date });
    items.push(...federalItems(fed, todayIso));

    if (year === thisYear - 1) {
      const payees = await contractorPayees(accountId, year);
      const key = `1099nec-${year}`;
      const dueDate = businessDay(isoDate(year + 1, 1, 31));
      if (payees.needed > 0 && daysBetween(dueDate, todayIso) <= 120) {
        items.push({
          id: key,
          kind: "filed",
          title: `1099-NEC forms for ${year} · ${payees.needed} ${payees.needed === 1 ? "person" : "people"}`,
          dueDate,
          ...timing(todayIso, dueDate, profile.filed.includes(key)),
          amount: 0,
          payAmount: 0,
          note: `Anyone paid ${money(payees.threshold)} or more for work (not by card or app) gets a 1099-NEC. Employees on payroll get a W-2 instead.`,
          record: { type: "filed", key },
          link: { label: "File free with IRS IRIS", url: IRIS_URL },
          steps: ["Get each person's W-9 (name, address, SSN or EIN).", "File the 1099-NEC forms in IRIS and send each person their copy.", "Come back and mark it filed."]
        });
      }
    }
  }

  const franchise = franchiseItem(profile, todayIso);
  if (franchise) items.push(franchise);

  const setup = [];
  if (!salesTaxRateSet) setup.push({ id: "setup-rate", kind: "setup", title: `Confirm your sales tax rate (${(salesTaxRate * 100).toFixed(2)}% now)` });
  if (!profile.reviewed) setup.push({ id: "setup-profile", kind: "setup", title: "Answer 4 questions so the federal estimate fits you" });

  items.sort((a, b) => (a.status === "done") - (b.status === "done") || a.dueDate.localeCompare(b.dueDate));
  return { today: todayIso, items, setup };
}
