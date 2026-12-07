import { PROFIT_NEUTRAL_ENTRY_TYPES, SALES_TAX_RATE, TAX_REVERSING_ENTRY_TYPES } from "../constants.js";

export function roundMoney(value) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function parseMoneyInput(value, fieldName) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return { value: null, error: `${fieldName} must be a non-negative number.` };
  }
  return { value: roundMoney(parsed), error: null };
}

// The price a product/service sells for on a record: its B2B price on a B2B
// record when it has one, otherwise the normal price.
export function priceForRecord(option, isB2B) {
  const b2bPrice = option?.b2bPrice;
  if (isB2B && b2bPrice !== null && b2bPrice !== undefined) return roundMoney(b2bPrice);
  return roundMoney(option?.price || 0);
}

export function computeAmounts(income, expense, type = "", taxRate, { taxExempt = false } = {}) {
  const safeIncome = Number.isFinite(income) ? income : 0;
  const safeExpense = Number.isFinite(expense) ? expense : 0;
  // A tax-exempt record (a B2B sale under a resale/exemption certificate)
  // charges no sales tax, and a refund of one has none to give back.
  const rate = taxExempt
    ? 0
    : (Number.isFinite(taxRate) && taxRate >= 0 && taxRate <= 1) ? taxRate : SALES_TAX_RATE;

  // An Owner Draw is a capital distribution, not an expense the business can
  // deduct: the money leaves the account (it keeps its `expense` amount) but it
  // must not reduce profit, so netProfit is pinned to 0 rather than derived.
  // No revenue was booked either, so there is no sales tax on it.
  if (PROFIT_NEUTRAL_ENTRY_TYPES.includes(type)) {
    return {
      income: roundMoney(safeIncome),
      expense: roundMoney(safeExpense),
      salesTax: 0,
      netProfit: 0
    };
  }

  // Sales tax is charged on top of the price: `income` is the pre-tax price, the
  // customer pays income + salesTax, and the tax is money held for the state, so
  // it never reduces profit.
  //
  // A refund hands back the pre-tax amount in `expense` plus the tax collected on
  // it, so salesTax goes negative, cancelling what the original sale added.
  const salesTax = TAX_REVERSING_ENTRY_TYPES.includes(type)
    ? -roundMoney(safeExpense * rate)
    : roundMoney(safeIncome * rate);
  const netProfit = roundMoney(safeIncome - safeExpense);

  return {
    income: roundMoney(safeIncome),
    expense: roundMoney(safeExpense),
    salesTax,
    netProfit
  };
}
