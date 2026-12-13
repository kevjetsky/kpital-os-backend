// The day's bookings, and where they are, for the Slot Finder.
import { normalizeEvents } from "../services/googleCalendar.js";
import { metresBetween, resolveAddress } from "../services/geoService.js";
import { formatClock } from "./time.js";

const METRES_PER_MILE = 1609.344;

// Where an address is, or null; never throws.
export async function locateAddress(address) {
  try {
    const place = await resolveAddress(address);
    return Number.isFinite(place?.lat) && Number.isFinite(place?.lng) ? { lat: place.lat, lng: place.lng } : null;
  } catch {
    return null;
  }
}

// The located booking nearest the customer, as the crow flies, or null.
export async function nearestBooking(customerPoint, events, locate) {
  if (!customerPoint) return null;
  const located = events.filter((event) => event.location);
  const points = await Promise.all(located.map((event) => locate(event.location)));
  let best = null;
  located.forEach((event, index) => {
    if (!points[index]) return;
    const miles = metresBetween(customerPoint, points[index]) / METRES_PER_MILE;
    if (!best || miles < best.miles) best = { miles, time: formatClock(event.start), summary: event.summary || "Booking" };
  });
  return best && { ...best, miles: Math.round(best.miles * 10) / 10 };
}

export const overlaps = (event, start, end) => event.start < end && event.end > start;

/**
 * Where a booking is, in a few words: "810 Brooks Ave, Rosenberg, TX 77471"
 * is "Rosenberg 77471". Empty when the location has no city or ZIP (a bare
 * street line typed into the calendar).
 */
export function placeLabel(location) {
  const parts = String(location ?? "").split(",").map((part) => part.trim()).filter(Boolean);
  const stateAt = parts.findIndex((part, index) => index > 0 && /^[A-Za-z]{2}\s+\d{5}\b/.test(part));
  if (stateAt === -1) return parts.length >= 3 ? parts[1] : "";
  const zip = /\d{5}/.exec(parts[stateAt])[0];
  return stateAt > 1 ? `${parts[stateAt - 1]} ${zip}` : zip;
}

export const noBookedJobs = async () => [];

// The day's bookings: Google Calendar's, plus jobs booked in the app with a time.
export async function dayEvents(date, fetchCalendarItems, fetchBookedJobs) {
  const [items, jobs] = await Promise.all([fetchCalendarItems(date), fetchBookedJobs(date)]);
  return [...normalizeEvents(items), ...jobs].sort((a, b) => a.start - b.start || a.end - b.end);
}
