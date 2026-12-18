// The emails the owner gets: a new booking, a customer moving one, and a
// customer cancelling one. The HTML is in ./ownerEmailHtml.js.
import { addOnsShort, addOnsText } from "../addOns.js";
import { mapsLink, prettyPhone, whenLabel } from "./format.js";
import { ownerEmailHtml, sourceLabel } from "./ownerEmailHtml.js";
import { receivedText } from "./ownerTexts.js";
import { routeText } from "./route.js";

// "Your drive (heavy traffic):" and a line per drive, or nothing.
const driveLines = (booking) => {
  const lines = routeText(booking.route);
  return lines.length ? ["", "Your drive (heavy traffic):", ...lines.map((line) => `- ${line}`)] : [];
};

function plainDetails(booking) {
  return [
    `Service: ${booking.serviceLabel}`,
    ...(booking.addOns?.length ? [`Added on the booking page: ${addOnsText(booking.addOns)}`] : []),
    ...(booking.issue ? [`What's wrong: ${booking.issue}`] : []),
    `Device: ${booking.device}`,
    `Customer: ${booking.name}`,
    `Phone: ${prettyPhone(booking.phone)} (tel:${booking.phone})`,
    `Address: ${booking.address}`,
    `Map: ${mapsLink(booking.address)}`,
    booking.email ? `Email: ${booking.email}` : null,
    `Notes: ${booking.notes || "none"}`,
    `Found us: ${sourceLabel(booking.leadSource)}`,
    `Texts OK: ${booking.smsConsent ? "yes" : "not asked for"}`,
    booking.calendarLink ? `Calendar: ${booking.calendarLink}` : null,
    `Booking ID: ${booking.bookingId}`
  ].filter(Boolean);
}

export function ownerEmail(booking, config) {
  const when = whenLabel(booking.start);
  const extras = booking.addOns?.length ? ` + ${addOnsShort(booking.addOns)}` : "";
  const subject = `${config.emailSubjectPrefix}New booking: ${when} - ${booking.serviceLabel}${extras}`;
  const text = [`When: ${when}`, ...plainDetails(booking), ...driveLines(booking), "", `Text to send them: ${receivedText(booking, config)}`].join("\n");
  return { subject, text, html: ownerEmailHtml(booking, config, { kind: "new" }) };
}

// The customer moved their visit from the link in their email.
export function ownerMovedEmail(booking, config, { from, oldEvent = "deleted" }) {
  const when = whenLabel(booking.start);
  const was = whenLabel(from.start);
  const subject = `${config.emailSubjectPrefix}Moved by customer: ${when} - ${booking.serviceLabel}`;
  const text = [
    `${booking.name} moved their visit from the link in their confirmation email.`,
    "",
    `Now: ${when}`,
    `Was: ${was}`,
    ...plainDetails(booking),
    ...driveLines(booking),
    "",
    oldEvent === "delete_failed"
      ? "The new time is on Google Calendar, but the OLD event could NOT be removed. Delete it by hand."
      : "The Google Calendar event was moved to the new time.",
    "",
    `Text to send them: ${receivedText(booking, config)}`
  ].join("\n");
  const note = `Was ${was}${oldEvent === "delete_failed" ? ". Delete the old calendar event by hand." : ""}`;
  return { subject, text, html: ownerEmailHtml(booking, config, { kind: "moved", note }) };
}

export function ownerCancelEmail(booking, config, { calendarEvent }) {
  const when = whenLabel(booking.start);
  const subject = `${config.emailSubjectPrefix}Cancelled by customer: ${when} - ${booking.serviceLabel}`;
  const eventLine =
    calendarEvent === "delete_failed"
      ? "The Google Calendar event could NOT be removed. Delete it by hand."
      : "The Google Calendar event was removed and the time is open again.";
  const text = [
    `${booking.name} cancelled their visit from the link in their confirmation email.`,
    "",
    `When: ${when}`,
    `Service: ${booking.serviceLabel}`,
    `Device: ${booking.device}`,
    `Phone: ${prettyPhone(booking.phone)}`,
    `Address: ${booking.address}`,
    `Booking ID: ${booking.bookingId}`,
    "",
    eventLine
  ].join("\n");
  return { subject, text, html: ownerEmailHtml(booking, config, { kind: "cancelled", note: eventLine }) };
}
