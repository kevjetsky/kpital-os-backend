// The texts the owner sends a booked customer from their own phone: a button
// in the new-booking email and on the Appointments screen opens Messages with
// the text already written, in the customer's language.
import { TIME_ZONE } from "../../slotFinder/time.js";
import { windowLabel } from "./format.js";

export const firstName = (name) => String(name || "").trim().split(/\s+/)[0] || "";

// "Tuesday, Dec 15" / "martes 15 de dic"
function dayLabel(start, language) {
  const options = language === "es" ? { weekday: "long", day: "numeric", month: "short" } : { weekday: "long", month: "short", day: "numeric" };
  return new Intl.DateTimeFormat(language === "es" ? "es-US" : "en-US", { timeZone: TIME_ZONE, ...options })
    .format(new Date(start))
    .replace(/\.$/, "")
    .replace(/,? (\d+) de /, " $1 de ");
}

// "We got your appointment" (sent when the booking comes in).
export function receivedText(booking, config) {
  const name = firstName(booking.name);
  const win = windowLabel(booking.start, booking.end);
  const day = dayLabel(booking.start, booking.language);
  const owner = config.ownerName;
  return booking.language === "es"
    ? `¡Hola${name ? ` ${name}` : ""}! Soy ${owner} de We-Fix-Consoles. Ya recibimos su cita para el ${day} entre ${win.start} y ${win.end}. Le escribo cuando vaya en camino.`
    : `Hi${name ? ` ${name}` : ""}! This is ${owner} from We-Fix-Consoles. We got your appointment for ${day} between ${win.start} and ${win.end}. I'll text you when I'm on my way!`;
}

// "I'm on my way" (sent when leaving for the visit).
export function onMyWayText(booking, config) {
  const name = firstName(booking.name);
  const owner = config.ownerName;
  return booking.language === "es"
    ? `¡Hola${name ? ` ${name}` : ""}! Soy ${owner} de We-Fix-Consoles. Ya voy en camino a su cita.`
    : `Hi${name ? ` ${name}` : ""}! This is ${owner} from We-Fix-Consoles. I'm on my way to your appointment now.`;
}

// An sms: link with the text filled in. "?&body=" opens the text on both
// iPhone and Android Messages.
export const smsHref = (phone, body) => `sms:${String(phone || "").replace(/[^\d+]/g, "")}?&body=${encodeURIComponent(body)}`;

// Both texts as sms: links, for the owner's Appointments screen.
export function ownerTexts(booking, config) {
  const received = receivedText(booking, config);
  const onMyWay = onMyWayText(booking, config);
  return {
    received: { body: received, href: smsHref(booking.phone, received) },
    onMyWay: { body: onMyWay, href: smsHref(booking.phone, onMyWay) }
  };
}
