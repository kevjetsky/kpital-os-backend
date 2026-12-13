// The year's figures laid out as federal Schedule C (Profit or Loss From
// Business), line by line, the way a sole proprietor or single-member LLC
// files them. This is a worksheet for the owner and the accountant: it shows
// which expense goes on which line, keeps what is not deductible out of the
// profit, and applies the vehicle choice (standard mileage or actual costs).

// vehicle: "actual" counts only with the actual-cost method; "always" counts
// with either method (parking and tolls). share: the deductible part (meals 50%).
export const CATEGORY_LINES = {
  Gas: { line: "9", vehicle: "actual" },
  "Vehicle repairs": { line: "9", vehicle: "actual" },
  "Vehicle insurance": { line: "9", vehicle: "actual" },
  "Vehicle payment": {
    line: null,
    vehicle: "payment",
    note: "A loan payment is not deductible. With actual costs, the accountant deducts the van's depreciation and the loan interest instead."
  },
  "Parking & tolls": { line: "9", vehicle: "always" },
  "Tools & Equipment": { line: "22", note: "Any one tool over $2,500 goes on line 13 (depreciation) instead." },
  Supplies: { line: "22" },
  "Devices to resell": { line: "cogs" },
  Marketing: { line: "8" },
  "Phone & internet": { line: "25" },
  "Software & subscriptions": { line: "18" },
  Utilities: { line: "25" },
  Rent: { line: "20b" },
  "Business insurance": { line: "15" },
  "Bank & card fees": { line: "10" },
  "Contract labor": { line: "11" },
  Meals: { line: "24b", share: 0.5 },
  Travel: { line: "24a" },
  "Legal & professional": { line: "17" },
  "Licenses & fees": { line: "23" },
  Shipping: { line: "27a" },
  "Sales tax paid": { line: null, note: "Sales tax collected from customers and paid to Texas is not income or an expense." },
  "Income tax paid": { line: null, note: "Federal income tax is not a business expense. Record it as a federal payment instead." },
  "Penalties & fines": { line: null, note: "Penalties paid to a government are not deductible." },
  Other: { line: "27a" },
  "": { line: "27a" }
};

export const LINE_NAMES = {
  8: "Advertising",
  9: "Car and truck expenses",
  10: "Commissions and fees",
  11: "Contract labor",
  13: "Depreciation and section 179",
  15: "Insurance (other than health)",
  17: "Legal and professional services",
  18: "Office expense",
  "20b": "Rent: other business property",
  22: "Supplies",
  23: "Taxes and licenses",
  "24a": "Travel",
  "24b": "Deductible meals",
  25: "Utilities",
  26: "Wages",
  "27a": "Other expenses"
};
const LINE_ORDER = ["8", "9", "10", "11", "13", "15", "17", "18", "20b", "22", "23", "24a", "24b", "25", "26", "27a"];

const round = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

export function lineFor(category) {
  return CATEGORY_LINES[category] ?? CATEGORY_LINES.Other;
}

/**
 * Picks the vehicle method: the one asked for, or with "auto" whichever gives
 * the bigger deduction from what the records show. Depreciation is not in the
 * records, so actual costs here leave it out (the accountant adds it).
 */
export function vehicleChoice({ method = "auto", mileageDeduction = 0, actualCosts = 0, businessShare = 1 }) {
  const actual = round(actualCosts * businessShare);
  const standard = round(mileageDeduction);
  if (method === "standard" || method === "actual") return { method, standard, actual, chosen: method === "standard" ? standard : actual };
  return standard >= actual ? { method: "standard", standard, actual, chosen: standard, auto: true } : { method: "actual", standard, actual, chosen: actual, auto: true };
}

/**
 * pack: the year-end package (getYearEndPackage). byCategory: [{ category, amount }].
 * mileage: { deduction, businessShare }. method: auto | standard | actual.
 */
export function buildScheduleC({ pack, byCategory, mileage = { deduction: 0, businessShare: 1 }, method = "auto" }) {
  const lines = Object.fromEntries(LINE_ORDER.map((line) => [line, 0]));
  const notDeductible = [];
  const vehicle = { actual: 0, always: 0, payments: 0 };
  let resale = 0;

  for (const { category, amount } of byCategory) {
    const rule = lineFor(category || "");
    if (rule.vehicle === "actual") vehicle.actual += amount;
    else if (rule.vehicle === "always") vehicle.always += amount;
    else if (rule.vehicle === "payment") {
      vehicle.payments += amount;
      notDeductible.push({ category, amount: round(amount), note: rule.note });
    } else if (rule.line === "cogs") resale += amount;
    else if (rule.line === null) notDeductible.push({ category, amount: round(amount), note: rule.note });
    else lines[rule.line] += amount * (rule.share ?? 1);
  }

  const car = vehicleChoice({
    method,
    mileageDeduction: mileage.deduction || 0,
    actualCosts: vehicle.actual,
    businessShare: mileage.businessShare ?? 1
  });
  lines["9"] = car.chosen + vehicle.always;
  lines["26"] = pack.expenses.payroll || 0;

  const grossReceipts = round(pack.income.gross);
  const returns = round(pack.income.refunds);
  const costOfGoods = round(pack.costOfGoods.total + resale);
  const grossProfit = round(grossReceipts - returns - costOfGoods);
  const expenseLines = LINE_ORDER.map((line) => ({ line, name: LINE_NAMES[line], amount: round(lines[line]) })).filter((row) => row.amount !== 0);
  const totalExpenses = round(expenseLines.reduce((sum, row) => sum + row.amount, 0));

  return {
    line1GrossReceipts: grossReceipts,
    line2Returns: returns,
    line3: round(grossReceipts - returns),
    line4CostOfGoods: costOfGoods,
    costOfGoods: { parts: round(pack.costOfGoods.parts), otherJobCosts: round(pack.costOfGoods.otherJobCosts), devicesToResell: round(resale) },
    line7GrossIncome: grossProfit,
    expenses: expenseLines,
    line28TotalExpenses: totalExpenses,
    line31NetProfit: round(grossProfit - totalExpenses),
    vehicle: {
      method: car.method,
      auto: Boolean(car.auto),
      standardMileage: car.standard,
      actualCosts: car.actual,
      actualBeforeShare: round(vehicle.actual),
      parkingAndTolls: round(vehicle.always),
      loanPayments: round(vehicle.payments),
      businessShare: mileage.businessShare ?? 1
    },
    notDeductible: mergeByCategory(notDeductible),
    notDeductibleTotal: round(notDeductible.reduce((sum, row) => sum + row.amount, 0))
  };
}

function mergeByCategory(rows) {
  const map = new Map();
  for (const row of rows) {
    const prev = map.get(row.category);
    map.set(row.category, prev ? { ...prev, amount: round(prev.amount + row.amount) } : row);
  }
  return [...map.values()];
}
