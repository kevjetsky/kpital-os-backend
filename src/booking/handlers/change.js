// POST /change: the customer moves their visit to another time from the link
// in their confirmation email. The new time is picked and held the usual way
// (GET /days, GET /slots, POST /hold with the area token /manage gave them);
// this swaps the visit over: a new calendar event at the new time, the booking
// record moved, then the old event removed. Both sides get an email.
import { deleteEvent, insertEvent } from "../../services/googleCalendar.js";
import { chicagoTime } from "../../slotFinder/time.js";
import { context, fittingWindow, freshSlots, linkContext, waitForNotify } from "../http/context.js";
import { HttpError, log } from "../http/errors.js";
import { customerLinks } from "../http/links.js";
import { Booking, BookingLock } from "../models.js";
import { notifyChange } from "../notify.js";
import { claimHold, getHold, markBooked, releaseHold } from "../store.js";
import { calendarEventFor } from "./book.js";
import { canChange, publicBooking } from "./manage.js";

// Why this visit can't be moved, as an error code the site knows.
function refusal(booking, config, now) {
  if (booking.status !== "booked") return "booking_cancelled";
  if (new Date(booking.start) <= now) return "too_late";
  if ((booking.changeCount || 0) >= config.maxChanges) return "change_limit";
  return "cannot_change";
}

// Claims the customer's hold on the new time and checks it still fits.
async function claimNewTime(ctx, booking, holdId) {
  const accountId = ctx.config.ownerAccountId;
  const hold = await getHold(accountId, holdId, ctx.now);
  if (!hold || hold.area?.key !== booking.addressKey) throw new HttpError(409, "hold_expired");
  const area = { a: booking.address, p: { lat: booking.lat, lng: booking.lng }, k: booking.addressKey, b: booking.bookingId, e: booking.eventId || "" };

  const sameDay = await Booking.countDocuments({ accountId, addressKey: booking.addressKey, date: hold.date, status: "booked", bookingId: { $ne: booking.bookingId } });
  if (sameDay >= ctx.config.maxPerAddressPerDay) throw new HttpError(409, "address_cap");

  const claimed = await claimHold(accountId, holdId, ctx.now);
  if (!claimed.ok) throw new HttpError(409, claimed.reason === "hold_claimed" ? "slot_taken" : "hold_expired");
  const fit = await fittingWindow(ctx, area, hold.date, chicagoTime(new Date(hold.start)), { exceptHoldId: holdId });
  if (!fit) {
    await releaseHold(accountId, holdId);
    log("booking_rejected", { route: "change", reason: "no_longer_fits" });
    throw new HttpError(409, "slot_taken", { slots: await freshSlots(ctx, area, hold.date) });
  }
  return { hold, area, route: fit.route };
}

export async function change(req, res) {
  const link = await linkContext(req);
  const ctx = { ...(await context(req)), bookingId: link.bookingId };
  const accountId = ctx.config.ownerAccountId;
  const booking = await Booking.findOne({ accountId, bookingId: ctx.bookingId }).lean();
  if (!booking) throw new HttpError(404, "booking_not_found");
  if (!canChange(booking, ctx.config, ctx.now)) throw new HttpError(409, refusal(booking, ctx.config, ctx.now), publicBooking(booking, ctx.now, ctx.config));

  const holdId = typeof req.body?.holdId === "string" ? req.body.holdId : "";
  const { hold, area, route } = await claimNewTime(ctx, booking, holdId);
  const start = new Date(hold.start);
  const end = new Date(hold.end);

  let event;
  try {
    event = await insertEvent(calendarEventFor({ details: booking, area, start, end, bookingId: booking.bookingId, config: ctx.config }), {
      calendarId: booking.calendarId || ctx.config.calendarId
    });
  } catch (error) {
    await releaseHold(accountId, holdId);
    throw error;
  }

  // Moved only if it is still the same booked visit (not cancelled or moved meanwhile).
  const moved = await Booking.findOneAndUpdate(
    { accountId, bookingId: booking.bookingId, status: "booked", start: booking.start },
    { $set: { start, end, date: hold.date, eventId: event.id, calendarLink: event.htmlLink, changedAt: ctx.now, route: route ?? null }, $inc: { changeCount: 1 } },
    { returnDocument: "after" }
  ).lean();
  if (!moved) {
    await deleteEvent(event.id, { calendarId: booking.calendarId || ctx.config.calendarId }).catch(() => {});
    await releaseHold(accountId, holdId);
    throw new HttpError(409, "booking_changed");
  }
  await markBooked(accountId, holdId, booking.bookingId, ctx.now);
  await BookingLock.deleteMany({ accountId, bookingId: booking.bookingId, _id: { $ne: holdId } });

  let oldEvent = "none";
  if (booking.eventId) {
    oldEvent = await deleteEvent(booking.eventId, { calendarId: booking.calendarId || ctx.config.calendarId })
      .then(() => "deleted")
      .catch((error) => {
        log("booking_change_calendar_failed", { bookingId: booking.bookingId, error: String(error?.message || error) });
        return "delete_failed";
      });
  }
  log("booking_changed", { bookingId: booking.bookingId, date: hold.date, time: chicagoTime(start), changeCount: moved.changeCount, oldEvent });

  const links = customerLinks(req, ctx, booking.bookingId, end);
  await waitForNotify(notifyChange(moved, ctx.config, { from: { start: booking.start, end: booking.end }, oldEvent, ...links }));
  res.json(publicBooking(moved, ctx.now, ctx.config));
}
