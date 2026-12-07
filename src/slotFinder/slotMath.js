// Pure helpers for the Slot Finder: the jobs around a slot, the driving it adds,
// and which day a "home by" time falls on.
import { addDays } from "./time.js";

// The located event with the latest end at or before the slot start; on a tie,
// the one that started later.
export function previousEvent(located, slotStart) {
  let best = null;
  for (const event of located) {
    if (event.end > slotStart) continue;
    if (!best || event.end > best.end || (event.end.getTime() === best.end.getTime() && event.start > best.start)) {
      best = event;
    }
  }
  return best;
}

// Every located event sharing the earliest start at or after the slot end.
export function nextEvents(located, slotEnd) {
  let earliest = null;
  for (const event of located) {
    if (event.start >= slotEnd && (earliest === null || event.start < earliest)) earliest = event.start;
  }
  return earliest === null ? [] : located.filter((event) => event.start.getTime() === earliest.getTime());
}

// The driving a slot adds to the day: in from PREV and on to NEXT (or home),
// less the drive from PREV to NEXT it replaces. With two NEXT events at once,
// the larger. Null when a replaced drive could not be priced. Never below zero:
// traffic can make a detour look a minute shorter than the direct drive.
export function addedDrive(plan) {
  const onward = plan.next.length ? plan.outMinutes : [plan.driveHome];
  if (plan.direct.some((minutes) => minutes === null)) return null;
  return Math.max(0, ...onward.map((out, i) => plan.driveIn + out - plan.direct[i]));
}

// "Home by" times after midnight (before 5 AM) belong to the following morning.
export function homeByDate(date, settings) {
  return settings.homeBy < "05:00" ? addDays(date, 1) : date;
}
