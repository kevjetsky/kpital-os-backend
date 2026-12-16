// Cancelling a booking, the same way for the owner (Kpital OS, the cancel
// script) and the customer (the link in their email): the record is switched
// to cancelled first, in one step, so two cancels at once cannot both go
// through; then the calendar event comes off and the time is freed.
import { Booking, BookingLock } from "./models.js";
import { deleteEvent } from "../services/googleCalendar.js";

// { found: false } | { found: true, alreadyCancelled, booking, calendarEvent }
// calendarEvent: "deleted", "none" or "delete_failed" (the record is cancelled
// anyway; the owner removes the event by hand).
export async function cancelBooking(accountId, bookingId, { by, now = new Date() }) {
  const booking = await Booking.findOneAndUpdate(
    { accountId, bookingId, status: "booked" },
    { $set: { status: "cancelled", cancelledAt: now, cancelledBy: by } },
    { returnDocument: "after" }
  ).lean();
  if (!booking) {
    const existing = await Booking.findOne({ accountId, bookingId }).lean();
    return existing ? { found: true, alreadyCancelled: true, booking: existing, calendarEvent: "none" } : { found: false };
  }

  let calendarEvent = "none";
  if (booking.eventId) {
    calendarEvent = await deleteEvent(booking.eventId, { calendarId: booking.calendarId })
      .then(() => "deleted")
      .catch((error) => {
        console.error(JSON.stringify({ event: "booking_cancel_calendar_failed", bookingId, error: String(error?.message || error) }));
        return "delete_failed";
      });
  }
  await BookingLock.deleteOne({ accountId, bookingId });
  console.log(JSON.stringify({ event: "booking_cancelled", bookingId, by, calendarEvent }));
  return { found: true, alreadyCancelled: false, booking, calendarEvent };
}
