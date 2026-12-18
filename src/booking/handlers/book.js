// POST /book: book a held window (Idempotency-Key header).
import { deleteEvent, insertEvent } from "../../services/googleCalendar.js";
import { chicagoTime, toChicagoRfc3339 } from "../../slotFinder/time.js";
import { context, fittingWindow, freshSlots, waitForNotify } from "../http/context.js";
import { addOnsShort, addOnsText } from "../addOns.js";
import { HttpError, log } from "../http/errors.js";
import { rateLimit, requireTurnstile } from "../http/guards.js";
import { customerLinks } from "../http/links.js";
import { Booking } from "../models.js";
import { maskPhone, notifyBooking } from "../notify.js";
import { beginRequest, capReason, claimHold, endRequest, getHold, markBooked, releaseHold } from "../store.js";
import { bookingCode } from "../text.js";
import { validateBooking } from "../validate.js";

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
  const fit = await fittingWindow(ctx, area, date, hhmm, { exceptHoldId: claim.holdId });
  if (!fit) {
    await releaseHold(accountId, claim.holdId);
    claim.holdId = null;
    log("booking_rejected", { route: "book", reason: "no_longer_fits" });
    throw new HttpError(409, "slot_taken", { slots: await freshSlots(ctx, area, date) });
  }
  return { details, hold, area, date, hhmm, route: fit.route };
}

// The Google Calendar event for a booking (new, or moved to another time).
export function calendarEventFor({ details, area, start, end, bookingId, config }) {
  const extras = details.addOns?.length ? ` + ${addOnsShort(details.addOns)}` : "";
  return {
    summary: `${details.serviceLabel}${extras} - ${details.name}`,
    location: area.a,
    start: { dateTime: toChicagoRfc3339(start), timeZone: "America/Chicago" },
    end: { dateTime: toChicagoRfc3339(end), timeZone: "America/Chicago" },
    description: [
      `Phone: <a href="tel:${details.phone}">${details.phone}</a>`,
      `Device: ${details.device}`,
      `Service: ${details.serviceLabel}`,
      ...(details.addOns?.length ? [`Added on the booking page: ${addOnsText(details.addOns)}`] : []),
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
async function recordBooking(ctx, { details, hold, area, date, route }) {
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
      calendarLink: event.htmlLink,
      route: route ?? null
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
    const result = {
      bookingId,
      start: toChicagoRfc3339(start),
      end: toChicagoRfc3339(end),
      address: area.a,
      service: details.serviceLabel,
      console: details.device,
      // What was saved, so the confirmed screen shows exactly what the customer got.
      addOns: details.addOns.map(({ id, qty, price }) => ({ id, qty, price }))
    };
    const links = customerLinks(req, ctx, bookingId, end);
    await endRequest(idempotencyKey, result);
    log("booking_confirmed", { bookingId, date, time: hhmm, service: details.service, addOns: details.addOns.map((item) => item.id), phone: maskPhone(details.phone) });

    await waitForNotify(notifyBooking(booking.toObject(), ctx.config, links));
    return res.json(result);
  } catch (error) {
    if (claim.holdId) await releaseHold(accountId, claim.holdId).catch(() => {});
    await endRequest(idempotencyKey, null).catch(() => {});
    throw error;
  }
}
