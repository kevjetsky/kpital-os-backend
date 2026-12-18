// POST /manage and POST /cancel: the customer's own links (cancel, change time).
import { toChicagoRfc3339 } from "../../slotFinder/time.js";
import { signAreaToken } from "../area.js";
import { cancelBooking } from "../cancel.js";
import { linkContext, waitForNotify } from "../http/context.js";
import { HttpError } from "../http/errors.js";
import { Booking } from "../models.js";
import { notifyCancellation } from "../notify.js";

// A visit can be moved while it is still ahead, a few times at most, and only
// when its address has a map point (the new times are checked from it).
export const canChange = (booking, config, now) =>
  booking.status === "booked" &&
  new Date(booking.start) > now &&
  (booking.changeCount || 0) < config.maxChanges &&
  Number.isFinite(booking.lat) &&
  Number.isFinite(booking.lng);

export const publicBooking = (booking, now, config) => ({
  bookingId: booking.bookingId,
  status: booking.status,
  start: toChicagoRfc3339(new Date(booking.start)),
  end: toChicagoRfc3339(new Date(booking.end)),
  address: booking.address,
  service: booking.service,
  serviceLabel: booking.serviceLabel,
  device: booking.device,
  addOns: (booking.addOns || []).map(({ id, qty, price }) => ({ id, qty, price })),
  language: booking.language,
  canCancel: booking.status === "booked" && new Date(booking.start) > now,
  canChange: canChange(booking, config, now),
  changesLeft: Math.max(0, config.maxChanges - (booking.changeCount || 0))
});

// The area token for picking a new time: the booking's own address, plus the
// booking and its calendar event so the customer's current visit is not in the way.
export const changeAreaToken = (booking, config, now) =>
  signAreaToken(
    { a: booking.address, p: { lat: booking.lat, lng: booking.lng }, k: booking.addressKey, b: booking.bookingId, e: booking.eventId || "" },
    config.areaTokenSecret,
    { now: now.getTime() }
  );

// The booking a customer's link is for.
export async function manage(req, res) {
  const ctx = await linkContext(req);
  const booking = await Booking.findOne({ accountId: ctx.config.ownerAccountId, bookingId: ctx.bookingId }).lean();
  if (!booking) throw new HttpError(404, "booking_not_found");
  const view = publicBooking(booking, ctx.now, ctx.config);
  res.json(view.canChange ? { ...view, areaToken: changeAreaToken(booking, ctx.config, ctx.now) } : view);
}

// The customer cancels it from that link.
export async function cancel(req, res) {
  const ctx = await linkContext(req);
  const accountId = ctx.config.ownerAccountId;
  const existing = await Booking.findOne({ accountId, bookingId: ctx.bookingId }).lean();
  if (!existing) throw new HttpError(404, "booking_not_found");
  if (existing.status === "cancelled") return res.json({ ...publicBooking(existing, ctx.now, ctx.config), alreadyCancelled: true });
  if (new Date(existing.start) <= ctx.now) throw new HttpError(409, "too_late", publicBooking(existing, ctx.now, ctx.config));

  const result = await cancelBooking(accountId, ctx.bookingId, { by: "customer", now: ctx.now });
  if (!result.found) throw new HttpError(404, "booking_not_found");
  if (!result.alreadyCancelled) {
    await waitForNotify(notifyCancellation(result.booking, ctx.config, { calendarEvent: result.calendarEvent }));
  }
  res.json({ ...publicBooking(result.booking, ctx.now, ctx.config), alreadyCancelled: result.alreadyCancelled });
}
