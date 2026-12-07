// Formatting shared by the booking emails and messages: phones, times, links.
import { TIME_ZONE } from "../../slotFinder/time.js";

export const escapeHtml = (text) =>
  String(text ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);

export function maskPhone(phone) {
  const digits = String(phone || "").replace(/\D/g, "");
  return digits.length >= 4 ? `***${digits.slice(-4)}` : "***";
}

// "+13466674364" -> "(346) 667-4364"
export function prettyPhone(e164) {
  const digits = String(e164 || "").replace(/\D/g, "").replace(/^1/, "");
  return digits.length === 10 ? `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}` : String(e164 || "");
}

export const mapsLink = (address) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`;
export const clock = (at) =>
  new Intl.DateTimeFormat("en-US", { timeZone: TIME_ZONE, hour: "numeric", minute: "2-digit" }).format(new Date(at)).replace(/\u202f/g, " ");

// "Tue Nov 24, 3:00 PM" / "mar 24 nov, 3:00 PM"
export function whenLabel(start, language = "en") {
  const at = new Date(start);
  const locale = language === "es" ? "es-US" : "en-US";
  const part = (options) => new Intl.DateTimeFormat(locale, { timeZone: TIME_ZONE, ...options }).format(at).replace(/\.$/, "");
  const day =
    language === "es"
      ? `${part({ weekday: "short" })} ${part({ day: "numeric" })} ${part({ month: "short" })}`
      : `${part({ weekday: "short" })} ${part({ month: "short" })} ${part({ day: "numeric" })}`;
  return `${day}, ${clock(at)}`;
}

export function windowLabel(start, end) {
  const [from, to] = [clock(start), clock(end)];
  return { start: from.slice(-2) === to.slice(-2) ? from.replace(/ (AM|PM)$/, "") : from, end: to };
}
