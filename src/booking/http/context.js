// The request context every booking route works from, and the slot lookups
// that read it.
import { getSlotFinderSettings } from "../../slotFinder/settings.js";
import { addDays, chicagoDateString, chicagoInstant, chicagoTime } from "../../slotFinder/time.js";
import { verifyCancelToken } from "../area.js";
import { offeredByDate, publicSlots } from "../availability.js";
import { calendarConfigured, routesConfigured } from "../config.js";
import { makeBookingDrive } from "../drive.js";
import { bookingIndexesReady } from "../models.js";
import { HttpError, log } from "./errors.js";
import { rateLimit } from "./guards.js";

// Everything a booking route needs, or a 503 that says what is missing.
export async function context(req) {
  const config = req.bookingConfig;
  if (!config.enabled) throw new HttpError(503, "booking_disabled");
  const missing = [
    !config.areaTokenSecret && "BOOKING_AREA_TOKEN_SECRET",
    !config.ownerAccountId && "GOOGLE_CALENDAR_ACCOUNT_ID",
    !calendarConfigured() && "GOOGLE_CALENDAR_*",
    !config.driveEstimate && !routesConfigured() && "GOOGLE_MAPS_API_KEY"
  ].filter(Boolean);
  if (missing.length) throw new HttpError(503, "not_configured", { missing });
  await bookingIndexesReady();
  const now = new Date();
  return {
    config,
    now,
    ip: req.ip || "",
    settings: await getSlotFinderSettings(config.ownerAccountId),
    drive: makeBookingDrive({ config, now })
  };
}

// The customer's cancel link. The link is /book/cancel#t=<token> on the
// website: the token rides in the URL fragment (never sent to the website's
// server or analytics) and comes here in a POST body (never in a URL, so never
// in request logs). Works even while new bookings are switched off.
export async function linkContext(req) {
  const config = req.bookingConfig;
  if (!config.areaTokenSecret || !config.ownerAccountId) throw new HttpError(503, "not_configured");
  await bookingIndexesReady();
  const ctx = { config, now: new Date(), ip: req.ip || "" };
  await rateLimit(ctx, "manage");
  const bookingId = verifyCancelToken(req.body?.token, config.areaTokenSecret, { now: ctx.now.getTime() });
  if (!bookingId) {
    log("booking_rejected", { route: "manage", reason: "link_invalid" });
    throw new HttpError(401, "link_invalid");
  }
  return { ...ctx, bookingId };
}

export const windowDates = (ctx) => {
  const today = chicagoDateString(ctx.now);
  return Array.from({ length: ctx.config.windowDays }, (_, i) => addDays(today, i));
};

// An area token made for a customer moving their visit carries the booking
// (b) and its calendar event (e), so their own visit is not in the way.
const changingOf = (area) => (area?.b ? { bookingId: area.b, eventId: area.e || "" } : null);

export async function offered(ctx, area, dates, { exceptHoldId = null } = {}) {
  return offeredByDate({
    changing: changingOf(area),
    dates,
    address: area.a,
    accountId: ctx.config.ownerAccountId,
    settings: ctx.settings,
    config: ctx.config,
    now: ctx.now,
    drive: ctx.drive,
    exceptHoldId,
    addressKey: area.k
  });
}

// The window starting at hhmm on that date, with its drives, while it is
// still offered; null once it is not.
export async function fittingWindow(ctx, area, date, hhmm, options) {
  return ((await offered(ctx, area, [date], options)).get(date) || []).find((slot) => slot.start === hhmm) || null;
}

// Is the window starting at hhmm still offered on that date?
export async function windowFits(ctx, area, date, hhmm, options) {
  return Boolean(await fittingWindow(ctx, area, date, hhmm, options));
}

export async function freshSlots(ctx, area, date) {
  try {
    return publicSlots((await offered(ctx, area, [date])).get(date));
  } catch {
    return [];
  }
}

// An RFC 3339 slot start -> { at, date, hhmm } on the grid and in the window.
export function parseStart(ctx, start) {
  const at = new Date(String(start ?? ""));
  if (Number.isNaN(at.getTime())) throw new HttpError(400, "invalid_start");
  const date = chicagoDateString(at);
  const hhmm = chicagoTime(at);
  if (!ctx.settings.slotStarts.includes(hhmm) || !windowDates(ctx).includes(date)) throw new HttpError(400, "invalid_start");
  return { at: chicagoInstant(date, hhmm), date, hhmm };
}

// Waits for the notifications, but never longer than this: on App Engine work
// after the response is not guaranteed to run.
const NOTIFY_WAIT_MS = 6000;

export function waitForNotify(sending) {
  return Promise.race([
    sending.catch((error) => log("booking_notify_failed", { error: String(error?.message || error) })),
    new Promise((resolve) => setTimeout(resolve, NOTIFY_WAIT_MS))
  ]);
}
