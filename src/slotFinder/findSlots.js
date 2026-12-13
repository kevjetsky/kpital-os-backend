// The Slot Finder: which fixed slots can honestly be offered to a customer at
// an address on a date, given the bookings in Google Calendar and live-traffic
// drive times. Used by GET/POST /api/slot-finder, and through that by the
// find_slots MCP tool.
//
// Steps (all times America/Chicago):
//  1. Past date: answer "past_date" with no Google calls.
//  2. Drop slots that already started (today) or overlap any busy event.
//  3. Round 0: one call from home base to the customer and to every booking
//     location. A customer that cannot be reached is a 400; a booking that
//     cannot be reached is kept as a time block only, with a warning.
//  4. For each slot, PREV is the located event ending last at or before the
//     start (or home base) and NEXT the located event(s) starting first at or
//     after the end.
//  5. Round 1: drive in from PREV, drive out to each NEXT. Round 2: re-price a
//     home leg at the time the owner would actually leave.
//  6. Offer a slot only if the drive in and the drive out both fit with the
//     buffer, neither drive between two jobs is longer than the owner's limit
//     (maxDriveMinutes, in cautious traffic), and, today, the owner can still
//     leave home in time.
//  7. A slot with nothing booked after it is the day's last job: the drive home
//     is priced too, and the slot is dropped if it would end the day after the
//     owner's "home by" time.
//  8. Each offered slot says how much driving it adds to the day: the drive in
//     plus the drive on, less the drive it replaces (straight from PREV to
//     NEXT, or home). A customer on the way between two jobs adds almost
//     nothing. The slot that adds the least, by a clear margin, is recommended.
//  9. `nearby`: the day's booking closest to the customer as the crow flies,
//     from free address lookups, so a day already spent nearby stands out
//     without spending any drive-time allowance.
import { getDriveMatrix as routesDriveMatrix, normalizeAddress } from "../services/driveTime.js";
import { listDayEvents } from "../services/googleCalendar.js";
import { BAD_ADDRESS_MESSAGE, SlotFinderError } from "./errors.js";
import { buildMessages, dayLabel } from "./messages.js";
import { addMinutes, chicagoDateString, chicagoInstant, formatClock, formatSlotTime } from "./time.js";
import { dayEvents, locateAddress, nearestBooking, noBookedJobs, overlaps, placeLabel } from "./dayBookings.js";
import { addedDrive, homeByDate, nextEvents, previousEvent } from "./slotMath.js";

// The first-pass home leg is priced as if leaving an hour before the slot.
const HOME_FIRST_PASS_MINUTES = 60;
// A slot is only recommended when it saves at least this much driving over
// another; a minute or two is traffic noise.
const RECOMMEND_MARGIN_MINUTES = 5;

function neighbours(plan) {
  const farthest = plan.next.length ? plan.next[plan.outMinutes.indexOf(Math.max(...plan.outMinutes))] : null;
  return {
    prevStart: plan.prev ? formatClock(plan.prev.start) : null,
    prevPlace: plan.prev ? placeLabel(plan.prev.location) : null,
    nextStart: farthest ? formatClock(farthest.start) : null,
    nextPlace: farthest ? placeLabel(farthest.location) : null
  };
}

export async function findSlots(
  { date, address, durationMinutes, settings, now = new Date() },
  { fetchCalendarItems = listDayEvents, getDriveMatrix = routesDriveMatrix, fetchBookedJobs = noBookedJobs, locate = locateAddress } = {}
) {
  const today = chicagoDateString(now);
  const { bufferMinutes: buffer, homeBase } = settings;
  const customer = address;
  const warnings = [];
  let farAway = null;
  let nearby = null;

  const respond = (state, offered) => {
    const { messageEn, messageEs } = buildMessages({
      starts: offered.map((slot) => slot.start),
      date,
      today,
      templates: settings.messageTemplates
    });
    return {
      date,
      dayLabel: dayLabel(date, today, "en"),
      state,
      slots: offered,
      farAway,
      nearby,
      warnings,
      messageEn,
      messageEs,
      durationMinutes
    };
  };

  if (date < today) return respond("past_date", []);

  let candidates = settings.slotStarts.map((start) => {
    const at = chicagoInstant(date, start);
    return { start, at, end: addMinutes(at, durationMinutes) };
  });
  // A start time that has already gone is never offered.
  if (date === today) candidates = candidates.filter((slot) => slot.at > now);
  if (candidates.length === 0) return respond("no_slots", []);

  const events = await dayEvents(date, fetchCalendarItems, fetchBookedJobs);
  if (events.some((event) => event.location)) nearby = await nearestBooking(await locate(customer), events, locate);
  candidates = candidates.filter((slot) => !events.some((event) => overlaps(event, slot.at, slot.end)));
  if (candidates.length === 0) return respond("no_slots", []);

  // Round 0: is the customer reachable, and which bookings can be routed to?
  const locations = new Map();
  for (const event of events) {
    if (!event.location) continue;
    const key = normalizeAddress(event.location);
    if (!locations.has(key)) locations.set(key, event.location);
  }
  const locationKeys = [...locations.keys()];
  const round0 = await getDriveMatrix(
    [customer, ...locations.values()].map((to) => ({ from: homeBase, to, departAt: now })),
    { now }
  );
  if (round0[0].unreachable) throw new SlotFinderError(BAD_ADDRESS_MESSAGE, 400);
  if (settings.farDriveMinutes > 0 && round0[0].minutes > settings.farDriveMinutes) {
    farAway = { driveMinutes: round0[0].minutes, limitMinutes: settings.farDriveMinutes };
    warnings.push(
      `This address is about ${round0[0].minutes} minutes from home base, over your ${settings.farDriveMinutes}-minute mark. Consider a travel fee.`
    );
  }

  const unroutable = new Set(locationKeys.filter((_, index) => round0[index + 1].unreachable));
  for (const event of events) {
    if (event.location && unroutable.has(normalizeAddress(event.location))) {
      warnings.push(
        `Could not route to the ${formatClock(event.start)} booking (${event.summary || "No title"}), so it was treated as a time block only.`
      );
    }
  }
  // Events with no location, or one that cannot be routed, still block their
  // time (above) but are never PREV or NEXT.
  const located = events.filter((event) => event.location && !unroutable.has(normalizeAddress(event.location)));

  // Round 1: drive in from PREV (or home), drive out to every NEXT, and the
  // drive each slot would replace (PREV straight to NEXT, or home), all in one batch.
  const legs = [];
  const add = (leg) => legs.push(leg) - 1;
  const samePlace = (a, b) => normalizeAddress(a) === normalizeAddress(b);
  const plans = candidates.map((slot) => {
    const prev = previousEvent(located, slot.at);
    const next = nextEvents(located, slot.end);
    const inLeg = add(
      prev
        ? { from: prev.location, to: customer, departAt: prev.end }
        : { from: homeBase, to: customer, departAt: addMinutes(slot.at, -HOME_FIRST_PASS_MINUTES) }
    );
    const outLegs = next.map((event) => add({ from: customer, to: event.location, departAt: slot.end }));
    // Nothing located after it: this would be the last job, so price the way home.
    const homeLeg = next.length === 0 ? add({ from: customer, to: homeBase, departAt: slot.end }) : null;
    // What the day drives without this slot; the same place at both ends is no drive at all.
    const from = prev ? prev.location : homeBase;
    const directLegs = (next.length ? next.map((event) => event.location) : [homeBase]).map((to, i) =>
      samePlace(from, to)
        ? null
        : add({ from, to, departAt: prev ? prev.end : addMinutes(next[i]?.start ?? slot.at, -HOME_FIRST_PASS_MINUTES) })
    );
    return { ...slot, prev, next, inLeg, outLegs, homeLeg, directLegs, unreachable: false };
  });
  const round1 = await getDriveMatrix(legs, { now });

  for (const plan of plans) {
    const results = [round1[plan.inLeg], ...plan.outLegs.map((index) => round1[index])];
    if (plan.homeLeg !== null) results.push(round1[plan.homeLeg]);
    if (results.some((result) => result.unreachable)) {
      plan.unreachable = true;
      continue;
    }
    plan.driveIn = round1[plan.inLeg].minutes;
    plan.outMinutes = plan.outLegs.map((index) => round1[index].minutes);
    plan.driveOut = plan.outMinutes.length ? Math.max(...plan.outMinutes) : null;
    plan.driveHome = plan.homeLeg !== null ? round1[plan.homeLeg].minutes : null;
    plan.homeAt = plan.driveHome !== null ? addMinutes(plan.end, plan.driveHome) : null;
    // A replaced drive Google could not price leaves the added driving unknown.
    plan.direct = plan.directLegs.map((index) => (index === null ? 0 : round1[index].unreachable ? null : round1[index].minutes));
    plan.outFits = plan.next.every(
      (event, i) => addMinutes(plan.end, plan.outMinutes[i] + buffer) <= event.start
    );
    plan.inFits = plan.prev ? addMinutes(plan.prev.end, plan.driveIn + buffer) <= plan.at : true;
  }

  // The longest drive between two jobs; drives from and to home are not limited.
  const maxDrive = settings.maxDriveMinutes > 0 ? settings.maxDriveMinutes : null;
  const tooFar = (plan) => {
    if (!maxDrive) return null;
    if (plan.prev && plan.driveIn > maxDrive) return { minutes: plan.driveIn, from: plan.prev };
    const index = plan.outMinutes.findIndex((minutes) => minutes > maxDrive);
    return index === -1 ? null : { minutes: plan.outMinutes[index], to: plan.next[index] };
  };

  // Round 2: a home leg priced at an hour before the slot can miss rush hour.
  // Re-price it once at the time the owner would leave, for slots still in play.
  const refine = plans.filter((plan) => !plan.prev && !plan.unreachable && plan.outFits);
  if (refine.length > 0) {
    const round2 = await getDriveMatrix(
      refine.map((plan) => ({
        from: homeBase,
        to: customer,
        departAt: addMinutes(plan.at, -(plan.driveIn + buffer))
      })),
      { now }
    );
    refine.forEach((plan, index) => {
      if (round2[index].unreachable) {
        plan.unreachable = true;
        return;
      }
      plan.driveIn = round2[index].minutes;
      plan.leaveHomeBy = addMinutes(plan.at, -(plan.driveIn + buffer));
    });
  }

  const homeByInstant = settings.homeBy ? chicagoInstant(homeByDate(date, settings), settings.homeBy) : null;
  const offered = [];
  for (const plan of plans) {
    if (plan.unreachable) {
      warnings.push(`Could not calculate the drive for the ${formatSlotTime(plan.start)} slot, so it was not offered.`);
      continue;
    }
    if (!plan.outFits || !plan.inFits) continue;
    const far = tooFar(plan);
    if (far) {
      const job = far.from ? `from your ${formatClock(far.from.start)} job` : `to your ${formatClock(far.to.start)} job`;
      warnings.push(
        `The ${formatSlotTime(plan.start)} slot was not offered: the drive ${job} is about ${far.minutes} min, over your ${maxDrive}-minute limit.`
      );
      continue;
    }
    // From home the drive is never too long, but today the owner must still be
    // able to leave in time.
    if (!plan.prev && date === today && plan.leaveHomeBy < now) continue;
    if (homeByInstant && plan.homeAt && plan.homeAt > homeByInstant) {
      warnings.push(
        `The ${formatSlotTime(plan.start)} slot was not offered: it would get you home around ${formatClock(plan.homeAt)}, after your ${formatSlotTime(settings.homeBy)} limit.`
      );
      continue;
    }
    offered.push({
      start: plan.start,
      driveInMin: plan.driveIn,
      driveOutMin: plan.driveOut,
      leaveHomeBy: plan.prev ? null : formatClock(plan.leaveHomeBy),
      driveHomeMin: plan.driveHome,
      homeAt: plan.homeAt ? formatClock(plan.homeAt) : null,
      // All the driving around this slot: in, then on to the next job or home.
      driveTotalMin: plan.driveIn + (plan.driveOut ?? plan.driveHome ?? 0),
      addedDriveMin: addedDrive(plan),
      // The jobs either side (the farther one when two start together), for
      // the owner: when and roughly where.
      ...neighbours(plan),
      recommended: false
    });
  }

  // With a choice to make, point at the slot that adds the least driving to the
  // day (the drive around it when that cannot be worked out for every slot).
  if (offered.length > 1) {
    const measure = offered.every((slot) => slot.addedDriveMin !== null) ? "addedDriveMin" : "driveTotalMin";
    const least = Math.min(...offered.map((slot) => slot[measure]));
    if (offered.some((slot) => slot[measure] >= least + RECOMMEND_MARGIN_MINUTES)) {
      offered.find((slot) => slot[measure] === least).recommended = true;
    }
  }

  return respond(offered.length > 0 ? "ok" : "no_slots", offered);
}
