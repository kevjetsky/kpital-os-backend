// Where the booking page turns people away: the owner's view of demand outside
// the service area (GET /api/bookings/turned-away, the app's Areas screen and
// the MCP get_turned_away_demand tool).
import { BookingTurnedAway } from "./models.js";

const REASON_LABELS = {
  zip_out: "ZIP we don't serve",
  zip_not_listed: "ZIP not on the list",
  not_texas: "Outside Texas",
  outside_polygon: "Outside the area map",
  unreachable: "No route",
  drive_cap: "Too far to drive",
  not_found: "Address not found"
};

/**
 * { since, totals, zips, points, notFound } for the last `days` days (all time
 * when days is 0).
 *  - zips: ZIP codes by how often they were checked, busiest first.
 *  - points: one per address, for the map (one per ZIP code for log rows).
 *  - notFound: typed addresses the lookup could not place, latest first.
 */
export async function turnedAwaySummary(accountId, { days = 90, now = new Date() } = {}) {
  const since = days > 0 ? new Date(now.getTime() - days * 86400000) : null;
  const filter = { accountId, ...(since ? { lastSeenAt: { $gte: since } } : {}) };
  const rows = await BookingTurnedAway.find(filter).sort({ lastSeenAt: -1 }).limit(5000).lean();

  const outside = rows.filter((row) => row.kind === "outside");
  const byZip = new Map();
  for (const row of outside) {
    const zip = row.zip || "";
    const entry = byZip.get(zip) || { zip, city: "", state: "", county: "", checks: 0, addresses: 0, lastSeenAt: null, reason: row.reason };
    entry.checks += row.count || 0;
    if (!row.fromLogs) entry.addresses += 1;
    entry.city ||= row.city || "";
    entry.state ||= row.state || "";
    entry.county ||= row.county || "";
    if (!entry.lastSeenAt || row.lastSeenAt > entry.lastSeenAt) entry.lastSeenAt = row.lastSeenAt;
    byZip.set(zip, entry);
  }
  const zips = [...byZip.values()]
    .map((entry) => ({ ...entry, reasonLabel: REASON_LABELS[entry.reason] || entry.reason }))
    .sort((a, b) => b.checks - a.checks || b.addresses - a.addresses || String(a.zip).localeCompare(String(b.zip)));

  const points = outside
    .filter((row) => Number.isFinite(row.lat) && Number.isFinite(row.lng))
    // approx: a ZIP code's middle, for checks recovered from the logs.
    .map((row) => ({
      lat: row.lat,
      lng: row.lng,
      zip: row.zip,
      city: row.city,
      checks: row.count,
      reason: row.reason,
      lastSeenAt: row.lastSeenAt,
      approx: Boolean(row.fromLogs)
    }));

  const notFoundRows = rows.filter((row) => row.kind === "not_found");
  const notFound = notFoundRows.slice(0, 50).map((row) => ({ text: row.address, checks: row.count, lastSeenAt: row.lastSeenAt }));

  const bySource = new Map();
  for (const row of outside) {
    if (row.fromLogs) continue;
    const source = row.leadSource || "direct";
    bySource.set(source, (bySource.get(source) || 0) + (row.count || 0));
  }

  return {
    since,
    days,
    totals: {
      checks: outside.reduce((sum, row) => sum + (row.count || 0), 0),
      addresses: outside.filter((row) => !row.fromLogs).length,
      zips: zips.length,
      notFoundChecks: notFoundRows.reduce((sum, row) => sum + (row.count || 0), 0)
    },
    zips,
    points,
    notFound,
    leadSources: [...bySource].map(([source, checks]) => ({ source, checks })).sort((a, b) => b.checks - a.checks)
  };
}
