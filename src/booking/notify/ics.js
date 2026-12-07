import { deviceName, serviceName } from "../catalog.js";
import { prettyPhone } from "./format.js";

// RFC 5545 calendar file for the customer.
export function buildIcs(booking, config) {
  const stamp = (at) => new Date(at).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const fold = (text) => String(text).replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\n/g, "\\n");
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//We-Fix-Consoles//Booking//EN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${booking.bookingId}@we-fix-consoles.com`,
    `DTSTAMP:${stamp(new Date())}`,
    `DTSTART:${stamp(booking.start)}`,
    `DTEND:${stamp(booking.end)}`,
    `SUMMARY:${fold(`We-Fix-Consoles: ${serviceName(booking)}`)}`,
    `LOCATION:${fold(booking.address)}`,
    `DESCRIPTION:${fold(booking.language === "es" ? `${deviceName(booking)} - ${serviceName(booking)}. ¿Preguntas? Escríbanos al ${prettyPhone(config.businessPhone)}. Reserva ${booking.bookingId}` : `${booking.device} - ${booking.serviceLabel}. Questions? Text ${prettyPhone(config.businessPhone)}. Booking ${booking.bookingId}`)}`,
    "END:VEVENT",
    "END:VCALENDAR",
    ""
  ].join("\r\n");
}
