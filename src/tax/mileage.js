// The business mileage log, rebuilt from the jobs: every day with visits is a
// trip from home base to each job address in order and back home. The IRS
// wants each trip's date, destination, business purpose and miles; the jobs
// supply all four. From home base because it is the business's principal place
// of business, so the first drive of the day is business driving, not commuting.
//
// Distances are Google's driving distance once measured (a few hundred legs a
// night, see measureLegs) and, until then, the straight-line distance times
// 1.3, which is about what Houston streets add. Every leg says which it is.
import { Entry } from "../models/Entry.js";
import { MileageLeg } from "../models/MileageLeg.js";
import { VISIT_TYPES } from "../constants.js";
import { metresBetween, resolveAddress } from "../services/geoService.js";
import { getSlotFinderSettings } from "../slotFinder/settings.js";
import { roundMoney } from "../utils.js";
import { mileageRateFor } from "./rules.js";

const METRES_PER_MILE = 1609.344;
const ROAD_FACTOR = 1.3;
const SAME_PLACE_METRES = 75;
const MAX_STOP_METRES = 150 * METRES_PER_MILE;
const MATRIX_URL = "https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix";
const MAX_DESTINATIONS = 25;
const REQUEST_TIMEOUT_MS = 10000;

const placed = (p) => Number.isFinite(p?.lat) && Number.isFinite(p?.lng);
const pointKey = (p) => `${p.lat.toFixed(4)},${p.lng.toFixed(4)}`;
/** One key for a leg either way round: the drive there and back are the same length. */
export const legKey = (a, b) => [pointKey(a), pointKey(b)].sort().join("|");
const round1 = (n) => Math.round(n * 10) / 10;

export async function homePoint(accountId) {
  const { homeBase } = await getSlotFinderSettings(accountId);
  const place = homeBase ? await resolveAddress(homeBase) : null;
  return placed(place) ? { lat: place.lat, lng: place.lng, address: homeBase } : null;
}

/** A year's visit days, each as its ordered stops. */
async function visitDays(accountId, year) {
  const entries = await Entry.find({
    accountId,
    type: { $in: VISIT_TYPES },
    date: { $gte: new Date(Date.UTC(year, 0, 1)), $lt: new Date(Date.UTC(year + 1, 0, 1)) }
  })
    .select("date scheduledTime createdAt addressLat addressLng addressCity addressZip customerAddress")
    .lean();

  const days = new Map();
  const workDates = new Set();
  let unplaced = 0;
  for (const entry of entries) {
    workDates.add(entry.date.toISOString().slice(0, 10));
    const point = { lat: entry.addressLat, lng: entry.addressLng };
    if (!placed(point)) {
      // A record with no address is shop work or a mail-in, not a drive.
      if (String(entry.customerAddress || "").trim()) unplaced += 1;
      continue;
    }
    const date = entry.date.toISOString().slice(0, 10);
    if (!days.has(date)) days.set(date, []);
    days.get(date).push({
      ...point,
      order: entry.scheduledTime || "99:99",
      createdAt: entry.createdAt ? new Date(entry.createdAt).getTime() : 0,
      place: [entry.addressCity, entry.addressZip].filter(Boolean).join(" ")
    });
  }

  const ordered = [...days.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, jobs]) => {
    jobs.sort((a, b) => a.order.localeCompare(b.order) || a.createdAt - b.createdAt);
    // Two jobs at the same place one after the other are one stop.
    const stops = [];
    for (const job of jobs) {
      const last = stops[stops.length - 1];
      if (last && metresBetween(last, job) < SAME_PLACE_METRES) last.jobs += 1;
      else stops.push({ lat: job.lat, lng: job.lng, place: job.place, jobs: 1 });
    }
    return { date, stops, jobs: jobs.length };
  });
  return { days: ordered, unplaced, daysWithoutAddress: [...workDates].filter((date) => !days.has(date)).length };
}

// The days' stops within reach of home base. A stop farther than that is a
// mail-in or an address placed in the wrong city, not a drive to count.
function withinReach(home, days) {
  let farJobs = 0;
  const near = [];
  for (const day of days) {
    const stops = day.stops.filter((stop) => {
      const far = metresBetween(home, stop) > MAX_STOP_METRES;
      if (far) farJobs += stop.jobs;
      return !far;
    });
    if (stops.length) near.push({ ...day, stops, jobs: stops.reduce((n, stop) => n + stop.jobs, 0) });
  }
  return { days: near, farJobs };
}

const legsOfDay = (home, stops) => {
  const points = [home, ...stops, home];
  return points.slice(1).map((to, i) => ({ from: points[i], to }));
};

/** The log for a year: one row per day, and the totals the return needs. */
export async function getMileageLog(accountId, year, profile = {}) {
  const home = await homePoint(accountId);
  const { rate, fallback } = mileageRateFor(year);
  const visits = await visitDays(accountId, year);
  if (!home) {
    return { year, ready: false, reason: "no-home-base", rate, rateIsLastKnown: fallback, days: [], totals: null };
  }
  const { days, farJobs } = withinReach(home, visits.days);

  const keys = new Set();
  for (const day of days) for (const leg of legsOfDay(home, day.stops)) keys.add(legKey(leg.from, leg.to));
  const measured = new Map(
    (await MileageLeg.find({ accountId, key: { $in: [...keys] } }).lean()).map((leg) => [leg.key, leg])
  );

  let miles = 0;
  let legs = 0;
  let measuredLegs = 0;
  const rows = days.map((day) => {
    let dayMiles = 0;
    let dayMeasured = true;
    for (const leg of legsOfDay(home, day.stops)) {
      const known = measured.get(legKey(leg.from, leg.to));
      legs += 1;
      if (known && Number.isFinite(known.metres)) {
        measuredLegs += 1;
        dayMiles += known.metres / METRES_PER_MILE;
      } else {
        dayMeasured = false;
        dayMiles += (metresBetween(leg.from, leg.to) * ROAD_FACTOR) / METRES_PER_MILE;
      }
    }
    miles += dayMiles;
    const places = [...new Set(day.stops.map((s) => s.place).filter(Boolean))];
    return {
      date: day.date,
      jobs: day.jobs,
      stops: day.stops.length,
      places,
      purpose: `Customer visits: ${day.jobs} job${day.jobs === 1 ? "" : "s"}`,
      miles: round1(dayMiles),
      measured: dayMeasured
    };
  });

  const odometer = profile.odometer?.[String(year)] || {};
  const totalMiles = Number.isFinite(odometer.start) && Number.isFinite(odometer.end) && odometer.end > odometer.start ? odometer.end - odometer.start : null;
  const businessMiles = round1(miles);
  const businessShare = totalMiles ? Math.min(1, businessMiles / totalMiles) : null;

  return {
    year,
    ready: true,
    rate,
    rateIsLastKnown: fallback,
    homeBase: home.address,
    days: rows,
    totals: {
      days: rows.length,
      jobs: days.reduce((n, day) => n + day.jobs, 0),
      jobsWithoutPlace: visits.unplaced,
      jobsTooFar: farJobs,
      daysWithoutAddress: visits.daysWithoutAddress,
      businessMiles,
      deduction: roundMoney(businessMiles * rate),
      legs,
      measuredLegs,
      measuredShare: legs ? measuredLegs / legs : 1,
      totalMiles,
      businessShare,
      odometer: { start: odometer.start ?? null, end: odometer.end ?? null }
    }
  };
}

// --- Measuring with Google -------------------------------------------------------

function routesKey() {
  return String(process.env.GOOGLE_MAPS_API_KEY || "").trim();
}

const waypoint = (p) => ({ waypoint: { location: { latLng: { latitude: p.lat, longitude: p.lng } } } });

async function measureFromHub(hub, others, { fetchImpl = fetch } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetchImpl(MATRIX_URL, {
      method: "POST",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": routesKey(),
        "X-Goog-FieldMask": "originIndex,destinationIndex,distanceMeters,condition,status"
      },
      // Distance only, so no traffic: the cheapest kind of route matrix.
      body: JSON.stringify({ origins: [waypoint(hub)], destinations: others.map(waypoint), travelMode: "DRIVE", routingPreference: "TRAFFIC_UNAWARE" })
    });
    if (!res.ok) return { error: res.status };
    const elements = await res.json();
    return { elements: Array.isArray(elements) ? elements : [] };
  } catch {
    return { error: "network" };
  } finally {
    clearTimeout(timer);
  }
}

const parsePoint = (text) => {
  const [lat, lng] = text.split(",").map(Number);
  return { lat, lng };
};

/**
 * Measures up to `budget` legs of the year that have no Google distance yet.
 * Legs are sent hub and spokes: the point in the most unmeasured legs goes out
 * to up to 25 of the others in one call. Stops at the first error (the day's
 * quota used up answers 429), so a bad night costs nothing more.
 */
export async function measureLegs(accountId, year, { budget = 200, fetchImpl = fetch } = {}) {
  if (!routesKey() || budget <= 0) return { measured: 0, skipped: "not-configured" };
  const home = await homePoint(accountId);
  if (!home) return { measured: 0, skipped: "no-home-base" };
  const { days } = withinReach(home, (await visitDays(accountId, year)).days);
  const keys = new Set();
  for (const day of days) for (const leg of legsOfDay(home, day.stops)) keys.add(legKey(leg.from, leg.to));
  const done = new Set((await MileageLeg.find({ accountId, key: { $in: [...keys] } }).select("key").lean()).map((l) => l.key));
  let todo = [...keys].filter((key) => !done.has(key) && !key.split("|").every((p, _i, all) => p === all[0]));

  let measured = 0;
  while (todo.length && measured < budget) {
    const counts = new Map();
    for (const key of todo) for (const p of key.split("|")) counts.set(p, (counts.get(p) || 0) + 1);
    const hub = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
    const batch = todo.filter((key) => key.split("|").includes(hub)).slice(0, Math.min(MAX_DESTINATIONS, budget - measured));
    const spokes = batch.map((key) => key.split("|").find((p) => p !== hub));
    const answer = await measureFromHub(parsePoint(hub), spokes.map(parsePoint), { fetchImpl });
    if (answer.error) return { measured, stopped: answer.error, remaining: todo.length };
    const writes = batch.map((key, index) => {
      const element = answer.elements.find((e) => (e.destinationIndex ?? 0) === index) || {};
      const found = element.condition === "ROUTE_EXISTS" && Number.isFinite(element.distanceMeters);
      return {
        updateOne: {
          filter: { accountId, key },
          update: { $set: { metres: found ? element.distanceMeters : null, unreachable: !found } },
          upsert: true
        }
      };
    });
    await MileageLeg.bulkWrite(writes);
    measured += batch.length;
    const sent = new Set(batch);
    todo = todo.filter((key) => !sent.has(key));
  }
  return { measured, remaining: todo.length };
}
