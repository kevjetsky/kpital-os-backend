// Drive times for the booking page: the Slot Finder's Google Routes matrix,
// priced for a "typical day" and capped per day.
//
// The booking page checks a whole week for every customer. Asked as-is, each
// day's legs leave on a different date, so nothing repeats and a single
// customer would cost hundreds of Routes elements. Instead every leg borrows
// the traffic of one of two days, at the same time of day (see trafficDate):
// the next weekday for weekday visits, the next Saturday for weekend ones. The
// days then share answers and a new customer costs a few dozen elements. The
// slot arithmetic keeps the real times; only the traffic forecast is borrowed.
// (Until 2026-12 every leg borrowed tomorrow's traffic, so a booking made on a
// Friday priced weekday drives with Saturday's lighter traffic.)
//
// What is not already known is counted against BOOKING_MAPS_DAILY_CAP before
// it is asked, because the booking page shares the Google project's daily
// Routes limit with the Slot Finder.
//
// When that allowance or Google's own daily limit is used up, or Routes is
// down, the page does not stop taking bookings: the missing legs are estimated
// from the straight-line distance, padded so a visit is never offered too
// tight, until Google answers again. The logs say when that happens.
import { getDriveMatrix, normalizeAddress } from "../services/driveTime.js";
import { metresBetween, resolveAddress } from "../services/geoService.js";
import { SlotFinderError } from "../slotFinder/errors.js";
import { addDays, chicagoDateString, chicagoInstant, chicagoTime, weekdayOf } from "../slotFinder/time.js";
import { spendRoutes } from "./store.js";

const BUCKET_MS = 15 * 60 * 1000;
const TTL_MS = 3 * 60 * 60 * 1000;
const CACHE_MAX = 3000;
const cache = new Map();

// After Google says no, it is not asked again for a while: its daily limit
// stays used up until 2 AM Houston time, and an outage rarely ends in seconds.
const PAUSE_MS = { google_daily_limit: 15 * 60 * 1000, routes_failed: 2 * 60 * 1000 };
let routesPausedUntil = 0;

export function clearBookingDriveCache() {
  cache.clear();
  routesPausedUntil = 0;
}

export class RoutesBudgetError extends SlotFinderError {
  constructor() {
    super("The booking page used up today's drive-time allowance.", 503);
    this.code = "maps_budget";
  }
}

function remembered(key, nowMs) {
  const hit = cache.get(key);
  if (!hit) return null;
  if (hit.expiresAt < nowMs) {
    cache.delete(key);
    return null;
  }
  return hit.result;
}

function remember(key, result, nowMs) {
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
  cache.set(key, { result, expiresAt: nowMs + TTL_MS });
}

// Test copies only (BOOKING_DRIVE_ESTIMATE=true): drive minutes from the
// straight-line distance between the two addresses (looked up with the free
// Census geocoder), so a load test costs no Google Routes money and gives the
// same answer every run. Never for real customers: it ignores roads and traffic.
export function estimateMinutes(a, b) {
  const miles = metresBetween(a, b) / 1609.344;
  return miles < 0.05 ? 0 : Math.round(6 + (miles * 1.3 * 60) / 38);
}

// Real customers, when Google Routes can't answer: the estimate with a quarter
// more time on top, for traffic it cannot see.
const FALLBACK_PADDING = 1.25;

async function estimateLeg(leg, padding = 1) {
  if (normalizeAddress(leg.from) === normalizeAddress(leg.to)) return { minutes: 0 };
  const [from, to] = await Promise.all([resolveAddress(leg.from), resolveAddress(leg.to)]);
  if (!Number.isFinite(from?.lat) || !Number.isFinite(to?.lat)) return { unreachable: true };
  return { minutes: Math.round(estimateMinutes(from, to) * padding), estimated: true };
}

function makeEstimateDrive() {
  return async function estimatedDriveMatrix(legs) {
    return Promise.all(legs.map((leg) => estimateLeg(leg)));
  };
}

const isWeekend = (date) => [0, 6].includes(weekdayOf(date));

/**
 * The date whose traffic a drive on `date` is priced with: a weekday visit
 * (today's included) borrows the first weekday after today, since a Friday is
 * a Monday as far as rush hour goes; a Saturday or Sunday visit borrows the
 * first Saturday after today, the busier of the two. Both are always ahead,
 * so every hour of them can still be forecast.
 */
export function trafficDate(date, today) {
  const weekend = isWeekend(date);
  let day = addDays(today, 1);
  while (weekend ? weekdayOf(day) !== 6 : isWeekend(day)) day = addDays(day, 1);
  return day;
}

// A getDriveMatrix(legs, { now }) for findSlots.
export function makeBookingDrive({ config, now }) {
  if (config.driveEstimate) return makeEstimateDrive();
  const today = chicagoDateString(now);
  const typical = (departAt) => {
    const at = new Date(departAt);
    return chicagoInstant(trafficDate(chicagoDateString(at), today), chicagoTime(at));
  };

  return async function bookingDriveMatrix(legs) {
    const nowMs = now.getTime();
    const prepared = legs.map((leg) => {
      const departAt = typical(leg.departAt);
      const key = `${normalizeAddress(leg.from)}\n${normalizeAddress(leg.to)}\n${Math.floor(departAt.getTime() / BUCKET_MS)}`;
      return { leg: { from: leg.from, to: leg.to, departAt }, key, hit: remembered(key, nowMs) };
    });

    const missing = new Map();
    for (const item of prepared) {
      if (item.hit || missing.has(item.key)) continue;
      if (!normalizeAddress(item.leg.from) || !normalizeAddress(item.leg.to)) continue;
      // The same place at both ends is no drive; Google is not asked.
      if (normalizeAddress(item.leg.from) === normalizeAddress(item.leg.to)) {
        item.hit = { minutes: 0 };
        continue;
      }
      missing.set(item.key, item.leg);
    }

    // Estimated legs are answered for this request only, never remembered, so
    // Google is asked again as soon as it can answer.
    const estimated = new Map();
    if (missing.size > 0) {
      let reason = "";
      if (Date.now() < routesPausedUntil) reason = "paused";
      else if (!(await spendRoutes(chicagoDateString(now), missing.size, config.mapsDailyCap))) reason = "booking_cap";
      else {
        try {
          const answers = await getDriveMatrix([...missing.values()], { now });
          [...missing.keys()].forEach((key, index) => remember(key, answers[index], nowMs));
        } catch (error) {
          reason = String(error?.message || "").includes("limit is used up") ? "google_daily_limit" : "routes_failed";
          routesPausedUntil = Date.now() + PAUSE_MS[reason];
        }
      }
      if (reason) {
        if (config.noDriveFallback) throw new RoutesBudgetError();
        console.log(JSON.stringify({ event: "booking_drive_fallback", reason, legs: missing.size }));
        await Promise.all([...missing].map(async ([key, leg]) => estimated.set(key, await estimateLeg(leg, FALLBACK_PADDING))));
      }
    }

    return prepared.map((item) => {
      if (item.hit) return item.hit;
      if (!normalizeAddress(item.leg.from) || !normalizeAddress(item.leg.to)) return { unreachable: true };
      return remembered(item.key, nowMs) || estimated.get(item.key) || { unreachable: true };
    });
  };
}
