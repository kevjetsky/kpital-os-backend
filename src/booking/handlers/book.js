// POST /book: book a held window (Idempotency-Key header).
import { deleteEvent, insertEvent } from "../../services/googleCalendar.js";
import { addMinutes, chicagoTime, toChicagoRfc3339 } from "../../slotFinder/time.js";
import { signCancelToken } from "../area.js";
import { allowedOrigin } from "../http/cors.js";
import { context, freshSlots, waitForNotify, windowFits } from "../http/context.js";
import { HttpError, log } from "../http/errors.js";
import { rateLimit, requireTurnstile } from "../http/guards.js";
import { Booking } from "../models.js";
import { maskPhone, notifyBooking } from "../notify.js";
import { beginRequest, capReason, claimHold, endRequest, getHold, markBooked, releaseHold } from "../store.js";
import { bookingCode } from "../text.js";
import { validateBooking } from "../validate.js";

// The cancel link keeps opening (to say the visit is over) this long after it.
const CANCEL_LINK_DAYS_AFTER = 14;

function readIdempotencyKey(req) {
  const idempotencyKey = String(req.get("Idempotency-Key") || "");
  if (!/^[\w-]{8,100}$/.test(idempotencyKey)) throw new HttpError(400, "idempotency_key_required");
  return idempotencyKey;
}

// Checks the form and the hold, then claims the held window. claim.holdId is
// set while the window is ours, so a failure later can let it go.
async function claimWindow(ctx, body, claim) {
  const accountId = ctx.config.ownerAccountId;
  const details = validateBooking(body);
  const hold = await getHold(accountId, body.holdId, ctx.now);
  if (!hold) throw new HttpError(409, "hold_expired");
  // Counted here, so a replay, a typo or a hold that ran out does not use up
  // one of the day's bookings for this client address.
  await rateLimit(ctx, "book");
  const area = { a: hold.area.address, p: { lat: hold.area.lat, lng: hold.area.lng }, k: hold.area.key };
  const { date } = hold;
  const hhmm = chicagoTime(new Date(hold.start));

  const cap = await capReason(accountId, { phone: details.phone, addressKey: area.k, date }, ctx.config, ctx.now);
  if (cap) {
    log("booking_rejected", { route: "book", reason: cap, phone: maskPhone(details.phone) });
    throw new HttpError(409, cap);
  }
  const claimed = await claimHold(accountId, body.holdId, ctx.now);
  if (!claimed.ok) {
    log("booking_rejected", { route: "book", reason: claimed.reason });
    throw new HttpError(409, claimed.reason === "hold_claimed" ? "slot_taken" : "hold_expired", { slots: await freshSlots(ctx, area, date) });
  }
  claim.holdId = body.holdId;

  // Last look at the calendar and the route before writing anything.
  if (!(await windowFits(ctx, area, date, hhmm, { exceptHoldId: claim.holdId }))) {
    await releaseHold(accountId, claim.holdId);
    claim.holdId = null;
    log("booking_rejected", { route: "book", reason: "no_longer_fits" });
    throw new HttpError(409, "slot_taken", { slots: await freshSlots(ctx, area, date) });
  }
  return { details, hold, area, date, hhmm };
}

function calendarEventFor({ details, area, start, end, bookingId, config }) {
  return {
    summary: `${details.serviceLabel} - ${details.name}`,
    location: area.a,
    start: { dateTime: toChicagoRfc3339(start), timeZone: "America/Chicago" },
    end: { dateTime: toChicagoRfc3339(end), timeZone: "America/Chicago" },
    description: [
      `Phone: <a href="tel:${details.phone}">${details.phone}</a>`,
      `Device: ${details.device}`,
      `Service: ${details.serviceLabel}`,
      ...(details.issue ? [`What's wrong: ${details.issue}`] : []),
      `Notes: ${details.notes || "none"}`,
      `Booking ID: ${bookingId}`,
      `Lead source: ${details.leadSource}`,
      "Booked online"
    ].join("\n"),
    colorId: config.eventColorId,
    reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 60 }] },
    extendedProperties: { private: { bookingId, source: "web" } }
  };
}

// Puts the visit on the calendar, then saves the booking record.
async function recordBooking(ctx, { details, hold, area, date }) {
  const accountId = ctx.config.ownerAccountId;
  const start = new Date(hold.start);
  const end = new Date(hold.end);
  const bookingId = bookingCode();
  const event = await insertEvent(calendarEventFor({ details, area, start, end, bookingId, config: ctx.config }), {
    calendarId: ctx.config.calendarId
  });

  try {
    const booking = await Booking.create({
      accountId,
      bookingId,
      date,
      start,
      end,
      ...details,
      address: area.a,
      addressKey: area.k,
      lat: area.p.lat,
      lng: area.p.lng,
      calendarId: ctx.config.calendarId,
      eventId: event.id,
      calendarLink: event.htmlLink
    });
    return { booking, bookingId, start, end };
  } catch (error) {
    // No record, no event: take the calendar event back off so the time
    // is not blocked by a booking nobody can see.
    await deleteEvent(event.id, { calendarId: ctx.config.calendarId }).catch((undo) =>
      log("booking_event_orphaned", { bookingId, eventId: event.id, error: String(undo?.message || undo) })
    );
    throw error;
  }
}

// The cancel link points back to the site the customer booked on (the live
// site, or a preview while testing).
function cancelUrlFor(req, ctx, bookingId, end) {
  const origin = String(req.headers.origin || "").replace(/\/+$/, "");
  const site = origin && allowedOrigin(origin, ctx.config) ? origin : ctx.config.siteUrl;
  const cancelToken = signCancelToken(bookingId, ctx.config.areaTokenSecret, { expiresAt: addMinutes(end, CANCEL_LINK_DAYS_AFTER * 24 * 60) });
  return `${site}/book/cancel#t=${cancelToken}`;
}

export async function book(req, res) {
  const ctx = await context(req);
  const idempotencyKey = readIdempotencyKey(req);
  const body = req.body || {};
  await requireTurnstile(body.turnstileToken, ctx);

  const begun = await beginRequest(idempotencyKey, ctx.now);
  if (begun.state === "done") {
    res.set("Idempotent-Replay", "true");
    return res.json(begun.result);
  }
  if (begun.state === "pending") throw new HttpError(409, "in_progress");

  const accountId = ctx.config.ownerAccountId;
  const claim = { holdId: null };
  try {
    const window = await claimWindow(ctx, body, claim);
    const { booking, bookingId, start, end } = await recordBooking(ctx, window);
    await markBooked(accountId, claim.holdId, bookingId, ctx.now);
    claim.holdId = null;

    const { details, area, date, hhmm } = window;
    const result = { bookingId, start: toChicagoRfc3339(start), end: toChicagoRfc3339(end), address: area.a, service: details.serviceLabel, console: details.device };
    const cancelUrl = cancelUrlFor(req, ctx, bookingId, end);
    await endRequest(idempotencyKey, result);
    log("booking_confirmed", { bookingId, date, time: hhmm, service: details.service, phone: maskPhone(details.phone) });

    await waitForNotify(notifyBooking(booking.toObject(), ctx.config, { cancelUrl }));
    return res.json(result);
  } catch (error) {
    if (claim.holdId) await releaseHold(accountId, claim.holdId).catch(() => {});
    await endRequest(idempotencyKey, null).catch(() => {});
    throw error;
  }
}
