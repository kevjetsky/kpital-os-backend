// What the Tax Report needs to know about the owner that the records cannot
// tell it: filing status and other income (for the federal estimate), whether
// the business is an LLC (Texas franchise report), the vehicle and its odometer
// (mileage), and how often Texas has the business file sales tax. Kept on the
// account's Settings as taxProfile. Nothing here is required: the screens work
// from defaults and say which ones they assumed.
import { Settings } from "../models/Settings.js";
import { SALES_TAX_RATE } from "../constants.js";
import { FILING_STATUSES } from "./rules.js";
import { FREQUENCIES } from "./salesTax.js";

const VEHICLE_METHODS = ["auto", "standard", "actual"];
const ENTITY_TYPES = ["", "sole", "llc"];
const MAX_MONEY = 10_000_000;
const MAX_FILED_KEYS = 200;

export function defaultTaxProfile() {
  return {
    filingStatus: "single",
    // Income on the same federal return besides this business: wages, a
    // spouse's income on a joint return. Used for the bracket only.
    otherIncome: 0,
    // Federal tax already withheld from that income this year.
    withholding: 0,
    // Last year's total federal tax and AGI, for the safe-harbor amount. Null
    // when not known (the estimate then uses 90% of this year's tax).
    priorYearTax: null,
    priorYearAgi: null,
    entityType: "",
    llcFormed: "",
    vehicleMethod: "auto",
    vehicleName: "",
    vehiclePlacedInService: "",
    // { "2026": { start: 120000, end: 143500 } }: odometer at the first and last
    // business day of the year, for total miles and business-use share.
    odometer: {},
    // { "2027": "monthly" }: Texas's filing frequency by year. Quarterly when unset.
    salesTaxFrequency: {},
    // Reports with no money attached that were done: "franchise-2027", "1099nec-2026".
    filed: [],
    reviewed: false
  };
}

export async function getTaxProfile(accountId) {
  const settings = await Settings.findById(accountId).select("taxProfile salesTaxRate").lean();
  const profile = { ...defaultTaxProfile(), ...(settings?.taxProfile || {}) };
  const rate = typeof settings?.salesTaxRate === "number" ? settings.salesTaxRate : SALES_TAX_RATE;
  return { profile, salesTaxRate: rate, salesTaxRateSet: typeof settings?.salesTaxRate === "number" };
}

export const frequencyFor = (profile, year) =>
  FREQUENCIES.includes(profile.salesTaxFrequency?.[String(year)]) ? profile.salesTaxFrequency[String(year)] : "quarterly";

class ProfileError extends Error {}

const money = (value, label, { nullable = false } = {}) => {
  if (nullable && (value === null || value === "")) return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > MAX_MONEY) throw new ProfileError(`${label} must be an amount of 0 or more.`);
  return Math.round(n * 100) / 100;
};
const dateText = (value, label) => {
  const text = String(value ?? "").trim();
  if (text && !/^\d{4}-\d{2}-\d{2}$/.test(text)) throw new ProfileError(`${label} must be a date (YYYY-MM-DD).`);
  return text;
};
const yearKey = (key) => /^\d{4}$/.test(String(key)) && Number(key) >= 2000 && Number(key) <= 2100;

/** Applies the fields given; returns { profile } or { error }. */
export async function updateTaxProfile(accountId, body = {}) {
  const { profile } = await getTaxProfile(accountId);
  const next = { ...profile };
  const has = (key) => Object.prototype.hasOwnProperty.call(body, key);
  try {
    if (has("filingStatus")) {
      if (!FILING_STATUSES.includes(body.filingStatus)) throw new ProfileError(`filingStatus must be one of: ${FILING_STATUSES.join(", ")}.`);
      next.filingStatus = body.filingStatus;
    }
    if (has("otherIncome")) next.otherIncome = money(body.otherIncome, "Other income");
    if (has("withholding")) next.withholding = money(body.withholding, "Withholding");
    if (has("priorYearTax")) next.priorYearTax = money(body.priorYearTax, "Last year's tax", { nullable: true });
    if (has("priorYearAgi")) next.priorYearAgi = money(body.priorYearAgi, "Last year's AGI", { nullable: true });
    if (has("entityType")) {
      if (!ENTITY_TYPES.includes(body.entityType)) throw new ProfileError("entityType must be sole or llc.");
      next.entityType = body.entityType;
    }
    if (has("llcFormed")) next.llcFormed = dateText(body.llcFormed, "LLC formed");
    if (has("vehicleMethod")) {
      if (!VEHICLE_METHODS.includes(body.vehicleMethod)) throw new ProfileError("vehicleMethod must be auto, standard or actual.");
      next.vehicleMethod = body.vehicleMethod;
    }
    if (has("vehicleName")) next.vehicleName = String(body.vehicleName ?? "").trim().slice(0, 80);
    if (has("vehiclePlacedInService")) next.vehiclePlacedInService = dateText(body.vehiclePlacedInService, "Placed in service");
    if (has("odometer")) {
      const odometer = { ...(profile.odometer || {}) };
      for (const [year, reading] of Object.entries(body.odometer || {})) {
        if (!yearKey(year)) throw new ProfileError("Odometer readings are keyed by year.");
        if (reading === null) {
          delete odometer[year];
          continue;
        }
        const start = reading.start === null || reading.start === "" || reading.start === undefined ? null : money(reading.start, "Odometer start");
        const end = reading.end === null || reading.end === "" || reading.end === undefined ? null : money(reading.end, "Odometer end");
        if (start !== null && end !== null && end < start) throw new ProfileError("The year-end odometer reading must be more than the start.");
        odometer[year] = { start, end };
      }
      next.odometer = odometer;
    }
    if (has("salesTaxFrequency")) {
      const frequency = { ...(profile.salesTaxFrequency || {}) };
      for (const [year, value] of Object.entries(body.salesTaxFrequency || {})) {
        if (!yearKey(year) || !FREQUENCIES.includes(value)) throw new ProfileError(`Sales tax frequency must be one of: ${FREQUENCIES.join(", ")}.`);
        frequency[year] = value;
      }
      next.salesTaxFrequency = frequency;
    }
    if (has("filed")) {
      const keys = Array.isArray(body.filed) ? body.filed : [];
      if (keys.some((key) => !/^[a-z0-9-]{3,40}$/.test(String(key)))) throw new ProfileError("filed must be a list of report keys.");
      next.filed = [...new Set(keys.map(String))].slice(-MAX_FILED_KEYS);
    }
    if (has("reviewed")) next.reviewed = Boolean(body.reviewed);
  } catch (error) {
    if (error instanceof ProfileError) return { error: error.message };
    throw error;
  }

  await Settings.updateOne({ _id: accountId }, { $set: { taxProfile: next } });
  return { profile: next };
}
