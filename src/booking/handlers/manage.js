// POST /manage and POST /cancel: the customer's cancel link.
import { toChicagoRfc3339 } from "../../slotFinder/time.js";
import { cancelBooking } from "../cancel.js";
import { linkContext, waitForNotify } from "../http/context.js";
import { HttpError } from "../http/errors.js";
import { Booking } from "../models.js";
import { notifyCancellation } from "../notify.js";

const publicBooking = (booking, now) => ({
  bookingId: booking.bookingId,
  status: booking.status,
  start: toChicagoRfc3339(new Date(booking.start)),
  end: toChicagoRfc3339(new Date(booking.end)),
  address: booking.address,
  service: booking.service,
  serviceLabel: booking.serviceLabel,
  device: booking.device,
  language: booking.language,
  canCancel: booking.status === "booked" && new Date(booking.start) > now
});

// The booking a customer's cancel link is for.
export async function manage(req, res) {
  const ctx = await linkContext(req);
  const booking = await Booking.findOne({ accountId: ctx.config.ownerAccountId, bookingId: ctx.bookingId }).lean();
  if (!booking) throw new HttpError(404, "booking_not_found");
  res.json(publicBooking(booking, ctx.now));
}

// The customer cancels it from that link.
export async function cancel(req, res) {
  const ctx = await linkContext(req);
  const accountId = ctx.config.ownerAccountId;
  const existing = await Booking.findOne({ accountId, bookingId: ctx.bookingId }).lean();
  if (!existing) throw new HttpError(404, "booking_not_found");
  if (existing.status === "cancelled") return res.json({ ...publicBooking(existing, ctx.now), alreadyCancelled: true });
  if (new Date(existing.start) <= ctx.now) throw new HttpError(409, "too_late", publicBooking(existing, ctx.now));

  const result = await cancelBooking(accountId, ctx.bookingId, { by: "customer", now: ctx.now });
  if (!result.found) throw new HttpError(404, "booking_not_found");
  if (!result.alreadyCancelled) {
    await waitForNotify(notifyCancellation(result.booking, ctx.config, { calendarEvent: result.calendarEvent }));
  }
  res.json({ ...publicBooking(result.booking, ctx.now), alreadyCancelled: result.alreadyCancelled });
}
