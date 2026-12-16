// One-off: loads the booking page's out-of-area checks from before addresses
// were saved, from an export of the server logs. The logs only hold the ZIP
// code, so each ZIP code becomes one row ("log:<zip>") with its count, placed
// on the map at the middle of the ZIP code (approximate, marked fromLogs).
//
//   node scripts/backfill-turned-away.mjs <export.json> --from 2026-12-02 --before 2026-12-13T00:00:00Z
//
// The export is a JSON array of { at, reason, zip } (from `gcloud logging read`
// of jsonPayload.event="booking_rejected" AND jsonPayload.route="check-area").
// --from skips launch-day testing; --before should be when the address log went
// live, so no check is counted twice. Safe to run again: it sets the counts.
//
// Needs MONGODB_URI and GOOGLE_CALENDAR_ACCOUNT_ID; GOOGLE_PLACES_API_KEY to
// put the ZIP codes on the map.
import "dotenv/config";
import { readFileSync } from "node:fs";
import mongoose from "mongoose";
import { BookingTurnedAway } from "../src/booking/models.js";
import { SERVICE_ZIPS } from "../src/booking/zips.js";
import { confirmDatabaseTarget } from "../src/dbTarget.js";

const args = process.argv.slice(2);
const file = args.find((arg) => !arg.startsWith("--"));
const option = (name) => {
  const index = args.indexOf(`--${name}`);
  return index === -1 ? "" : args[index + 1] || "";
};
const from = new Date(option("from") || "1970-01-01");
const before = new Date(option("before") || Date.now());
const accountId = String(process.env.GOOGLE_CALENDAR_ACCOUNT_ID || "").trim();
if (!file || Number.isNaN(from.getTime()) || Number.isNaN(before.getTime()) || !accountId || !process.env.MONGODB_URI) {
  console.error("Usage: node scripts/backfill-turned-away.mjs <export.json> --from <date> --before <time>  (MONGODB_URI, GOOGLE_CALENDAR_ACCOUNT_ID set)");
  process.exit(1);
}

const OUTSIDE = new Set(["zip_out", "zip_not_listed", "not_texas"]);
const entries = JSON.parse(readFileSync(file, "utf8")).filter((entry) => {
  const at = new Date(entry.at);
  return at >= from && at < before;
});

const groups = new Map();
for (const entry of entries) {
  const outside = OUTSIDE.has(entry.reason);
  if (!outside && entry.reason !== "unparseable") continue;
  const key = outside ? `log:${entry.zip || entry.reason}` : "log:not_found";
  const group = groups.get(key) || { key, kind: outside ? "outside" : "not_found", reason: outside ? entry.reason : "not_found", zip: entry.zip || "", count: 0, first: null, last: null };
  const at = new Date(entry.at);
  group.count += 1;
  if (!group.first || at < group.first) group.first = at;
  if (!group.last || at > group.last) group.last = at;
  groups.set(key, group);
}

// The middle of a ZIP code and its town, from Google (a few dozen lookups at most).
async function zipCenter(zip) {
  const key = String(process.env.GOOGLE_PLACES_API_KEY || "").trim();
  if (!key || !/^\d{5}$/.test(zip)) return null;
  const params = new URLSearchParams({ components: `postal_code:${zip}|country:US`, key });
  const data = await fetch(`https://maps.googleapis.com/maps/api/geocode/json?${params}`).then((r) => r.json()).catch(() => null);
  const result = data?.results?.[0];
  if (!result) return null;
  const part = (type, short) => result.address_components.find((c) => c.types.includes(type))?.[short ? "short_name" : "long_name"] || "";
  return {
    lat: result.geometry.location.lat,
    lng: result.geometry.location.lng,
    city: part("locality") || part("neighborhood") || part("administrative_area_level_3"),
    state: part("administrative_area_level_1", true),
    county: part("administrative_area_level_2")
  };
}

confirmDatabaseTarget(process.env.MONGODB_URI);

await mongoose.connect(process.env.MONGODB_URI);
try {
  for (const group of groups.values()) {
    const center = group.kind === "outside" ? await zipCenter(group.zip) : null;
    await BookingTurnedAway.updateOne(
      { accountId, key: group.key },
      {
        $set: {
          kind: group.kind,
          reason: group.reason,
          address: group.kind === "not_found" ? "(from the logs: what was typed was not saved)" : "",
          zip: group.zip,
          city: center?.city || SERVICE_ZIPS.out.get(group.zip) || "",
          state: center?.state || (group.reason === "not_texas" ? "" : "TX"),
          county: center?.county || "",
          lat: center?.lat ?? null,
          lng: center?.lng ?? null,
          count: group.count,
          leadSource: "",
          fromLogs: true,
          firstSeenAt: group.first,
          lastSeenAt: group.last
        }
      },
      { upsert: true }
    );
    console.log(`${group.key}: ${group.count} check(s)${center ? ` (${center.city})` : ""}`);
  }
  console.log(`${entries.length} log entries between ${from.toISOString()} and ${before.toISOString()}; ${groups.size} rows written.`);
} finally {
  await mongoose.disconnect();
}
