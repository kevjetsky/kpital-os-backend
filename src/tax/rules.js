// The tax figures the Tax Report works from, by year, and the due-date rules.
// Federal figures: IRS Rev. Proc. 2025-32 (brackets, standard deduction), SSA
// (Social Security wage base), IRS Notice 2026-10 (mileage). Texas: Comptroller
// sales tax rules (20th of the month after the period, 0.5% timely filing
// discount). A year without its own figures uses the latest known year, and
// says so.

const BRACKET_RATES = [0.1, 0.12, 0.22, 0.24, 0.32, 0.35, 0.37];

export const FEDERAL = {
  2026: {
    // Upper edge of each bracket but the last (37% above).
    brackets: {
      single: [12400, 50400, 105700, 201775, 256225, 640600],
      married: [24800, 100800, 211400, 403550, 512450, 768700],
      separate: [12400, 50400, 105700, 201775, 256225, 384350],
      head: [17700, 67450, 105700, 201750, 256200, 640600]
    },
    standardDeduction: { single: 16100, married: 32200, separate: 16100, head: 24150 },
    socialSecurityWageBase: 184500,
    // Additional 0.9% Medicare tax above these (not indexed).
    additionalMedicareOver: { single: 200000, married: 250000, separate: 125000, head: 200000 },
    // Qualified business income deduction: 20%, in full below these taxable incomes.
    qbiRate: 0.2,
    qbiFullBelow: { single: 201750, married: 403500, separate: 201750, head: 201750 },
    mileageRate: 0.725
  }
};

export const MILEAGE_RATES = { 2024: 0.67, 2025: 0.7, 2026: 0.725 };

export const FILING_STATUSES = ["single", "married", "separate", "head"];
export const FILING_STATUS_LABELS = {
  single: "Single",
  married: "Married filing jointly",
  separate: "Married filing separately",
  head: "Head of household"
};

export const TEXAS = {
  // Off the tax due when the return is filed and paid by the due date.
  timelyDiscount: 0.005,
  // A further discount for paying early; the Comptroller's rules decide who qualifies.
  prepaymentDiscount: 0.0125,
  webFileUrl: "https://comptroller.texas.gov/taxes/file-pay/",
  directPayUrl: "https://www.irs.gov/payments/direct-pay"
};

/** The federal figures for a year, or the latest year known with a note. */
export function federalFor(year) {
  if (FEDERAL[year]) return { year, params: FEDERAL[year], fallback: false };
  const known = Object.keys(FEDERAL).map(Number).sort((a, b) => a - b);
  const use = known.filter((y) => y <= year).pop() ?? known[0];
  return { year: use, params: FEDERAL[use], fallback: true };
}

export function mileageRateFor(year) {
  if (MILEAGE_RATES[year]) return { rate: MILEAGE_RATES[year], fallback: false };
  const known = Object.keys(MILEAGE_RATES).map(Number).sort((a, b) => a - b);
  return { rate: MILEAGE_RATES[known.filter((y) => y <= year).pop() ?? known[0]], fallback: true };
}

/** Income tax on taxable income, from the brackets. */
export function bracketTax(taxable, edges) {
  let tax = 0;
  let lower = 0;
  for (let i = 0; i < BRACKET_RATES.length; i += 1) {
    const upper = i < edges.length ? edges[i] : Infinity;
    if (taxable <= lower) break;
    tax += (Math.min(taxable, upper) - lower) * BRACKET_RATES[i];
    lower = upper;
  }
  return tax;
}

/** The marginal rate at a taxable income. */
export function marginalRate(taxable, edges) {
  const index = edges.findIndex((edge) => taxable <= edge);
  return BRACKET_RATES[index === -1 ? BRACKET_RATES.length - 1 : index];
}

// --- Due dates ----------------------------------------------------------------
// A due date on a weekend or a federal holiday moves to the next business day.

const iso = (y, m, d) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
const weekday = (y, m, d) => new Date(Date.UTC(y, m - 1, d)).getUTCDay();
const daysIn = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();

// The nth (1-based) weekday of a month, or the last one when n is -1.
function nthWeekday(y, m, dow, n) {
  if (n === -1) {
    for (let d = daysIn(y, m); d > 0; d -= 1) if (weekday(y, m, d) === dow) return d;
  }
  let count = 0;
  for (let d = 1; d <= daysIn(y, m); d += 1) {
    if (weekday(y, m, d) === dow && (count += 1) === n) return d;
  }
  return null;
}

// A fixed-date holiday on a weekend is observed on the Friday before or the Monday after.
function observed(y, m, d) {
  const day = weekday(y, m, d);
  const shift = day === 6 ? -1 : day === 0 ? 1 : 0;
  const date = new Date(Date.UTC(y, m - 1, d + shift));
  return date.toISOString().slice(0, 10);
}

export function federalHolidays(year) {
  return new Set([
    observed(year, 1, 1),
    iso(year, 1, nthWeekday(year, 1, 1, 3)),
    iso(year, 2, nthWeekday(year, 2, 1, 3)),
    iso(year, 5, nthWeekday(year, 5, 1, -1)),
    observed(year, 6, 19),
    observed(year, 7, 4),
    iso(year, 9, nthWeekday(year, 9, 1, 1)),
    iso(year, 10, nthWeekday(year, 10, 1, 2)),
    observed(year, 11, 11),
    iso(year, 11, nthWeekday(year, 11, 4, 4)),
    observed(year, 12, 25)
  ]);
}

/** A due date (YYYY-MM-DD) moved off weekends and holidays. */
export function businessDay(dateString) {
  let date = new Date(`${dateString}T00:00:00Z`);
  for (let i = 0; i < 10; i += 1) {
    const text = date.toISOString().slice(0, 10);
    const day = date.getUTCDay();
    if (day !== 0 && day !== 6 && !federalHolidays(date.getUTCFullYear()).has(text)) return text;
    date = new Date(date.getTime() + 86400000);
  }
  return date.toISOString().slice(0, 10);
}

export { iso as isoDate };
