import { listDayEvents } from "../services/googleCalendar.js";
import { dayLabel, joinTimes } from "./messages.js";
import { addDays, addMinutes, chicagoDateString, chicagoInstant, formatSlotTime } from "./time.js";
import { dayEvents, locateAddress, nearestBooking, noBookedJobs, overlaps } from "./dayBookings.js";
import { findSlots } from "./findSlots.js";

const MAX_SEARCH_DAYS = 3;
const UPCOMING_DAYS = 4;

// Several days in one answer.
//
// `days` (1 to 3) are checked in full, drive times included, starting at
// `date`. The days after those are only looked up in the calendar, which costs
// no drive-time quota: each says how many slot times are still free of
// bookings, so the owner can see where the openings are before spending a full
// check on a day.
//
// The first day's answer stays at the top level, so callers that ask for one
// day read exactly what they always did.
export async function searchDays(
  { date, days = 1, address, durationMinutes, settings, now = new Date() },
  deps = {}
) {
  const { fetchCalendarItems = listDayEvents, fetchBookedJobs = noBookedJobs, locate = locateAddress } = deps;
  const today = chicagoDateString(now);
  const count = Math.min(Math.max(1, days), MAX_SEARCH_DAYS);

  const results = [];
  for (let offset = 0; offset < count; offset += 1) {
    results.push(await findSlots({ date: addDays(date, offset), address, durationMinutes, settings, now }, deps));
  }

  // A past date gets its plain answer and nothing else is looked up.
  const firstUpcoming = addDays(date, count);
  const customerPoint = firstUpcoming <= today ? null : await locate(address);
  const upcoming = firstUpcoming <= today ? [] : await Promise.all(
    Array.from({ length: UPCOMING_DAYS }, (_, index) => addDays(firstUpcoming, index)).map(async (day) => {
      const events = await dayEvents(day, fetchCalendarItems, fetchBookedJobs);
      const free = settings.slotStarts.filter((start) => {
        const at = chicagoInstant(day, start);
        return at > now && !events.some((event) => overlaps(event, at, addMinutes(at, durationMinutes)));
      });
      const nearby = free.length ? await nearestBooking(customerPoint, events, locate) : null;
      return { date: day, dayLabel: dayLabel(day, today, "en"), freeSlots: free.length, starts: free, nearby };
    })
  );

  const lines = (language) =>
    results
      .filter((result) => result.slots.length > 0)
      .map((result) => {
        const label = dayLabel(result.date, today, language);
        const times = joinTimes(result.slots.map((slot) => formatSlotTime(slot.start)), language);
        return `${label.charAt(0).toUpperCase()}${label.slice(1)}: ${times}`;
      })
      .join("\n");

  return {
    ...results[0],
    days: results.map(({ date: day, dayLabel: label, state, slots, farAway, nearby, warnings, messageEn, messageEs }) => ({
      date: day, dayLabel: label, state, slots, farAway, nearby, warnings, messageEn, messageEs
    })),
    // One line per day with openings, for a reply that covers them all.
    summaryEn: lines("en") || null,
    summaryEs: lines("es") || null,
    upcoming
  };
}
