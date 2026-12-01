// Turns the beta config into the TEST copy's config (prints nothing secret).
//   node scripts/booking-test/make-test-config.mjs <beta.yaml> <test.yaml> <test calendar id>
// (the beta config comes from Secret Manager: backend-booking-beta-app-yaml)
import { readFileSync, writeFileSync, chmodSync } from "node:fs";
import { randomBytes } from "node:crypto";
const [src, out, calendar] = process.argv.slice(2);
const lines = readFileSync(src, "utf8").split("\n");
const drop = new Set(["RESEND_API_KEY", "RESEND_FROM_EMAIL", "VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT", "BOOKING_EMAIL_SUBJECT_PREFIX", "BOOKING_MAPS_DAILY_CAP", "GOOGLE_CALENDAR_ID", "BOOKING_AREA_TOKEN_SECRET"]);
const set = {
  GOOGLE_CALENDAR_ID: calendar === "none" ? "not-set-yet@group.calendar.google.com" : calendar,
  BOOKING_CALENDAR_ID: calendar === "none" ? "not-set-yet@group.calendar.google.com" : calendar,
  BOOKING_AREA_TOKEN_SECRET: randomBytes(36).toString("base64url"),
  BOOKING_DRIVE_ESTIMATE: "true",
  BOOKING_EMAIL_SUBJECT_PREFIX: "[TEST] ",
  BOOKING_RATE_CHECK_AREA_PER_HOUR: "100000",
  BOOKING_RATE_SUGGEST_PER_HOUR: "100000",
  BOOKING_RATE_SLOTS_PER_HOUR: "100000",
  BOOKING_RATE_HOLD_PER_HOUR: "100000",
  BOOKING_RATE_BOOK_PER_DAY: "100000",
  BOOKING_RATE_MANAGE_PER_HOUR: "100000"
};
const result = [];
let inEnv = false;
for (const line of lines) {
  if (/^env_variables:/.test(line)) { inEnv = true; result.push(line); continue; }
  if (inEnv && /^\S/.test(line)) {
    for (const [k, v] of Object.entries(set)) result.push(`  ${k}: "${v}"`);
    inEnv = false;
  }
  if (inEnv) {
    const m = line.match(/^\s+([A-Z0-9_]+):\s*(.*)$/);
    if (m && drop.has(m[1])) continue;
    if (m && m[1] === "MONGODB_URI") {
      const raw = m[2].replace(/^"|"$/g, "");
      const uri = new URL(raw);
      uri.pathname = "/kpital-booking-test";
      result.push(`  MONGODB_URI: "${uri.toString()}"`);
      continue;
    }
  }
  result.push(line);
}
if (inEnv) for (const [k, v] of Object.entries(set)) result.push(`  ${k}: "${v}"`);
writeFileSync(out, result.join("\n"));
chmodSync(out, 0o600);
console.log(`test config written (calendar: ${calendar === "none" ? "not set yet" : "set"}; ${Object.keys(set).length} settings changed, ${drop.size} removed)`);
