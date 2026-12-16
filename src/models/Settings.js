import mongoose from "mongoose";

const settingsSchema = new mongoose.Schema(
  {
    // Legacy discriminator from the single-account era. No longer unique: each
    // account is its own Settings document and is identified by email. Kept so
    // the original document (key: "main") still validates.
    key: { type: String, default: "" },
    passwordHash: { type: String, required: true },
    // Owner login email. Empty on legacy documents created before email auth;
    // those are upgraded through the setup flow.
    email: { type: String, default: "" },
    emailVerified: { type: Boolean, default: false },
    // Pending one-time code (bcrypt hash, never the raw code). Purpose says
    // what the code is for: "email" (verify address) or "reset" (password).
    verificationCodeHash: { type: String, default: "" },
    verificationCodeExpiresAt: { type: Date, default: null },
    verificationAttempts: { type: Number, default: 0 },
    verificationPurpose: { type: String, enum: ["", "email", "reset"], default: "" },
    // Limits across codes, so asking for a fresh code does not buy fresh
    // guesses: wrong codes and codes sent, each counted per rolling hour.
    codeGuard: {
      failures: { type: Number, default: 0 },
      failuresSince: { type: Date, default: null },
      issued: { type: Number, default: 0 },
      issuedSince: { type: Date, default: null }
    },
    // Bumped by a password reset or "sign out everywhere": tokens issued under
    // an older number stop working (see middleware/auth.js).
    sessionEpoch: { type: Number, default: 0 },
    // How the business appears on invoices, receipts and statements. Kept on the
    // account so every device prints the same thing. logo is a small data URL.
    businessProfile: {
      name: { type: String, default: "", trim: true },
      phone: { type: String, default: "", trim: true },
      email: { type: String, default: "", trim: true },
      address: { type: String, default: "", trim: true },
      website: { type: String, default: "", trim: true },
      logo: { type: String, default: "" }
    },
    // The sales tax rate new records are charged, as a fraction (0.0825).
    // Null until it is first set; SALES_TAX_RATE applies until then.
    salesTaxRate: { type: Number, default: null },
    // What the Tax Report knows about the owner (filing status, vehicle,
    // Texas filing frequency...). Unset until first saved; see src/tax/profile.js.
    taxProfile: { type: mongoose.Schema.Types.Mixed, default: undefined },
    // Which push notifications the owner wants. All on by default.
    notificationPrefs: {
      lowStock: { type: Boolean, default: true },
      quarterlyTax: { type: Boolean, default: true },
      recurringPosted: { type: Boolean, default: true },
      weeklySummary: { type: Boolean, default: true },
      // B2B: a tax-exempt certificate is about to lapse or has lapsed.
      certExpiry: { type: Boolean, default: true },
      // B2B: a record on payment terms has gone past its due date unpaid.
      overdueInvoices: { type: Boolean, default: true }
    },
    // Dedupe markers so periodic reminders fire once per period, not every run.
    notificationState: {
      lastWeeklySummaryAt: { type: Date, default: null },
      lastQuarterlyTaxPeriod: { type: String, default: "" }, // e.g. "2026-Q2"
      // Tax deadline reminders already sent, as "<item>:<stage>" keys.
      taxReminders: { type: [String], default: [] }
    },
    // Slot Finder: slot grid, service durations, drive buffer, home base and
    // customer message templates. Unset until the feature is first used, when
    // the defaults are written (src/slotFinder/settings.js).
    slotFinder: { type: mongoose.Schema.Types.Mixed, default: undefined }
  },
  { timestamps: true }
);

// Email is the account identifier and must be unique — but only among accounts
// that actually have one. The partial filter lets legacy/in-progress documents
// with an empty email coexist instead of colliding on "".
settingsSchema.index(
  { email: 1 },
  { unique: true, partialFilterExpression: { email: { $gt: "" } } }
);
settingsSchema.index(
  { key: 1 },
  { unique: true, partialFilterExpression: { key: "main" } }
);

export const Settings = mongoose.model("Settings", settingsSchema);
