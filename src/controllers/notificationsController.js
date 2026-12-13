import { asyncHandler, getAccountById } from "../utils.js";
import { runNotifications } from "../services/notificationRunner.js";
import { measureLegs } from "../tax/mileage.js";

// Google driving distances for the mileage log, a few hundred a night. Only for
// the account whose Google key it is (the same one the Slot Finder serves), and
// kept well under the day's Routes allowance so the Slot Finder keeps its share.
const MILEAGE_LEGS_PER_NIGHT = 200;

async function measureMileage(now) {
  const accountId = String(process.env.GOOGLE_CALENDAR_ACCOUNT_ID || "").trim();
  if (!accountId) return { skipped: "no-owner-account" };
  const budget = Number(process.env.MILEAGE_LEGS_PER_NIGHT) || MILEAGE_LEGS_PER_NIGHT;
  const year = now.getUTCFullYear();
  const current = await measureLegs(accountId, year, { budget });
  // Early in the year, finish last year's log too: the return is filed from it.
  if (now.getUTCMonth() < 4 && current.measured < budget && !current.stopped) {
    const previous = await measureLegs(accountId, year - 1, { budget: budget - current.measured });
    return { [year]: current, [year - 1]: previous };
  }
  return { [year]: current };
}

const PREF_KEYS = ["lowStock", "quarterlyTax", "recurringPosted", "weeklySummary", "certExpiry", "overdueInvoices"];

// Every notification is on unless it was switched off, including ones added
// after the account's settings were first saved.
function serializePrefs(prefs = {}) {
  return Object.fromEntries(PREF_KEYS.map((key) => [key, prefs[key] !== false]));
}

// POST /api/notifications/cron/run — evaluates notification triggers. Called by
// the Cloudflare cron (shared secret), same as the recurring cron.
export const runDue = asyncHandler(async (_req, res) => {
  const now = new Date();
  const results = await runNotifications(now);
  let mileage;
  try {
    mileage = await measureMileage(now);
  } catch (error) {
    mileage = { error: error.message };
  }
  return res.json({ ok: true, results, mileage });
});

// GET /api/notifications/prefs
export const getPrefs = asyncHandler(async (req, res) => {
  const settings = await getAccountById(req.accountId);
  return res.json(serializePrefs(settings?.notificationPrefs));
});

// PUT /api/notifications/prefs — toggle which notifications the owner wants.
export const updatePrefs = asyncHandler(async (req, res) => {
  const settings = await getAccountById(req.accountId);
  if (!settings) {
    return res.status(404).json({ message: "Settings not initialized." });
  }

  const body = req.body ?? {};
  settings.notificationPrefs = settings.notificationPrefs || {};
  for (const key of PREF_KEYS) {
    if (Object.prototype.hasOwnProperty.call(body, key)) {
      settings.notificationPrefs[key] = Boolean(body[key]);
    }
  }
  await settings.save();

  return res.json(serializePrefs(settings.notificationPrefs));
});
