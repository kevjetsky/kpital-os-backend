// Which arrival windows fit a customer, day by day. This is the Slot Finder
// itself (findSlots): the owner's grid, buffer, home base and "home by" time,
// Google Calendar, jobs booked in Kpital OS, and traffic-aware drive times. The
// booking page adds only its own customer-facing policies on top:
//  - a minimum lead time (no booking a slot that starts in under 90 minutes);
//  - online holds and just-made bookings block their time too.
// Every grid slot can be booked, the day's last one (21:00) included; the only
// limit on getting home late is the owner's own "home by" setting.
import { listDayEvents } from "../services/googleCalendar.js";
import { findSlots } from "../slotFinder/service.js";
import { listBookedJobEvents } from "../slotFinder/bookedJobs.js";
import { addMinutes, chicagoInstant, toChicagoRfc3339 } from "../slotFinder/time.js";
import { activeLocks } from "./store.js";

// Online holds block their time; a just-made booking is also a stop on the route.
function lockEvents(locks, date) {
  return locks
    .filter((lock) => lock.date === date)
    .map((lock) => ({
      summary: lock.kind === "hold" ? "Online hold" : "Online booking",
      start: new Date(lock.start),
      end: new Date(lock.end),
      location: lock.kind === "hold" ? "" : lock.area?.address || "",
      status: "confirmed",
      allDay: false
    }));
}

// The drives around a window, kept with the booking for the owner's email
// (never shown on the booking page: it names where other visits are).
// `longMin`: a drive this long or longer is pointed out (the far-drive mark).
function routeOf(slot, settings) {
  return {
    fromJobAt: slot.prevStart,
    fromPlace: slot.prevPlace || "",
    driveInMin: slot.driveInMin,
    leaveHomeBy: slot.leaveHomeBy,
    toJobAt: slot.nextStart,
    toPlace: slot.nextPlace || "",
    driveOutMin: slot.driveOutMin,
    driveHomeMin: slot.driveHomeMin,
    homeAt: slot.homeAt,
    longMin: settings.farDriveMinutes > 0 ? settings.farDriveMinutes : 45
  };
}

/**
 * Map of date -> [{ start: "HH:MM", at: Date, recommended, route }] for the customer at
 * `address`, checking the dates one after another so drive times repeat from
 * the cache. A customer moving their visit (`changing`: { bookingId, eventId })
 * does not have their own visit in the way.
 */
export async function offeredByDate({ dates, address, accountId, settings, config, now, drive, exceptHoldId = null, addressKey = null, changing = null }) {
  const locks = (await activeLocks(accountId, dates, now, { exceptHoldId, addressKey })).filter(
    (lock) => !(changing?.bookingId && lock.bookingId === changing.bookingId)
  );
  const fetchCalendarItems = changing?.eventId
    ? async (day) => (await listDayEvents(day)).filter((item) => item?.id !== changing.eventId)
    : listDayEvents;
  const earliest = addMinutes(now, config.minLeadMinutes);
  const out = new Map();
  for (const date of dates) {
    const slotStarts = settings.slotStarts.filter((start) => chicagoInstant(date, start) >= earliest);
    if (slotStarts.length === 0) {
      out.set(date, []);
      continue;
    }
    const result = await findSlots(
      { date, address, durationMinutes: config.jobMinutes, settings: { ...settings, slotStarts }, now },
      {
        fetchCalendarItems,
        getDriveMatrix: drive,
        fetchBookedJobs: async (day) => [...(await listBookedJobEvents(accountId, day)), ...lockEvents(locks, day)],
        // The Slot Finder's "nearby booking" hint is for the owner, not the customer.
        locate: async () => null
      }
    );
    out.set(
      date,
      result.slots.map((slot) => ({
        start: slot.start,
        at: chicagoInstant(date, slot.start),
        recommended: slot.recommended,
        route: routeOf(slot, settings)
      }))
    );
  }
  return out;
}

export const publicSlots = (slots) => slots.map((slot) => ({ start: toChicagoRfc3339(slot.at), recommended: slot.recommended }));
