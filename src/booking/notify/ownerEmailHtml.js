// The look of the owner's booking emails (new, moved, cancelled): made to be
// read on a phone, with the actions as big buttons. Table layout and inline
// styles, so it holds up in Gmail, Outlook and phone mail apps.
import { TIME_ZONE } from "../../slotFinder/time.js";
import { addOnLine, addOnsTotal } from "../addOns.js";
import { BRAND } from "./brand.js";
import { escapeHtml as e, mapsLink, prettyPhone, windowLabel } from "./format.js";
import { textLinkUrl } from "../http/links.js";
import { firstName, receivedText, smsHref } from "./ownerTexts.js";
import { routeLines } from "./route.js";

const TONES = {
  new: { pill: "New booking", bg: "#dbeafe", fg: BRAND.primary },
  moved: { pill: "Visit moved", bg: "#fef3c7", fg: "#b45309" },
  cancelled: { pill: "Cancelled", bg: "#fee2e2", fg: "#dc2626" }
};

// "google / cpc" -> "Google ads", as on the Appointments screen.
export function sourceLabel(source) {
  const value = String(source || "direct").toLowerCase();
  if (value === "direct") return "Direct (typed the address)";
  if (value.startsWith("google / cpc") || value.startsWith("google / paid")) return "Google ads";
  if (value.startsWith("google")) return "Google";
  if (value.startsWith("instagram") || value.includes("instagram.com")) return "Instagram";
  if (value.startsWith("facebook") || value.includes("facebook.com")) return "Facebook";
  if (value.startsWith("referral: ")) return String(source).slice("referral: ".length);
  return String(source);
}

// "Tuesday, Dec 15" and "3:00 – 4:00 PM"
export function ownerWhen(start, end) {
  const day = new Intl.DateTimeFormat("en-US", { timeZone: TIME_ZONE, weekday: "long", month: "short", day: "numeric" }).format(new Date(start));
  const win = windowLabel(start, end);
  return { day, time: `${win.start} – ${win.end}` };
}

const button = (href, label, { primary = false, color = BRAND.text } = {}) =>
  `<a href="${e(href)}" style="display:block;text-align:center;text-decoration:none;border-radius:12px;font-family:${BRAND.font};${
    primary
      ? `padding:15px 12px;background:${BRAND.primary};color:#ffffff;font-size:16px;font-weight:700`
      : `padding:12px 8px;border:1px solid ${BRAND.line};background:#ffffff;color:${color};font-size:14px;font-weight:600`
  }">${label}</a>`;

// Up to three small buttons side by side.
const buttonRow = (cells) =>
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>${cells
    .map((cell, i) => `<td width="${Math.floor(100 / cells.length)}%" style="padding:0 ${i < cells.length - 1 ? 6 : 0}px 0 ${i > 0 ? 6 : 0}px">${cell}</td>`)
    .join("")}</tr></table>`;

const detailRow = (label, value) =>
  `<tr><td valign="top" style="padding:4px 12px 4px 0;width:96px;color:${BRAND.muted};font-size:13px">${e(label)}</td><td valign="top" style="padding:4px 0;font-size:13px;color:${BRAND.text}">${value}</td></tr>`;

function customerBlock(booking) {
  const lines = [
    `<div style="font-size:19px;font-weight:700;color:${BRAND.text}">${e(booking.name)}</div>`,
    `<div style="margin-top:4px;font-size:15px"><a href="tel:${e(booking.phone)}" style="color:${BRAND.primary};text-decoration:none;font-weight:600">${e(prettyPhone(booking.phone))}</a></div>`,
    `<div style="margin-top:4px;font-size:15px;line-height:1.35"><a href="${e(mapsLink(booking.address))}" style="color:${BRAND.text};text-decoration:none">&#128205; ${e(booking.address)}</a></div>`,
    booking.language === "es" ? `<div style="margin-top:6px;font-size:13px;color:#b45309;font-weight:600">Booked in Spanish</div>` : ""
  ];
  return `<tr><td style="background:${BRAND.card};border:1px solid ${BRAND.line};border-radius:16px;padding:14px 16px">${lines.join("")}</td></tr>`;
}

// The extras the customer added on the booking page, at the price they saw.
function addOnsBlock(booking) {
  const items = booking.addOns || [];
  if (items.length === 0) return "";
  const lines = items.map((item) => `<div style="margin-top:2px">&#10133; ${e(addOnLine(item))}</div>`).join("");
  const total = addOnsTotal(items);
  return `<tr><td style="padding:14px 0 0"><div style="padding:10px 12px;background:#f0fdf4;border:1px solid #bbf7d0;border-radius:10px;font-size:15px;line-height:1.4;color:#14532d"><div style="font-size:12px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:#15803d">Added on the booking page</div>${lines}<div style="margin-top:4px;font-size:13px;color:#15803d">Extras total: $${Number.isInteger(total) ? total : total.toFixed(2)} + tax</div></div></td></tr>`;
}

function problemBlock(booking) {
  const parts = [addOnsBlock(booking)];
  if (booking.issue) {
    parts.push(
      `<tr><td style="padding:14px 0 0"><div style="font-size:12px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:${BRAND.muted}">What's wrong</div><div style="margin-top:4px;padding:10px 12px;border-left:3px solid ${BRAND.primary};background:#f1f5ff;border-radius:0 10px 10px 0;font-size:15px;line-height:1.4;color:${BRAND.text}">${e(booking.issue)}</div></td></tr>`
    );
  }
  if (booking.notes) {
    parts.push(
      `<tr><td style="padding:12px 0 0"><div style="padding:10px 12px;background:#fffbeb;border:1px solid #fde68a;border-radius:10px;font-size:14px;line-height:1.4;color:#78350f"><strong>Notes:</strong> ${e(booking.notes)}</div></td></tr>`
    );
  }
  return parts.join("");
}

// The drives either side of the visit, as worked out when it was booked.
function routeBlock(booking) {
  const lines = routeLines(booking.route);
  if (lines.length === 0) return "";
  const rows = lines
    .map((line) => {
      const color = line.long ? "#b45309" : BRAND.text;
      const flag = line.long ? `<div style="font-size:12px;font-weight:700;color:#b45309">&#9888;&#65039; Long drive</div>` : "";
      const note = line.note ? `<div style="font-size:12px;color:${BRAND.muted}">${e(line.note)}</div>` : "";
      return `<tr><td valign="top" style="padding:6px 12px 6px 0;font-size:14px;color:${BRAND.text}">${e(line.label)}${note}</td><td valign="top" align="right" style="padding:6px 0;white-space:nowrap;font-size:15px;font-weight:700;color:${color}">${line.minutes} min${flag}</td></tr>`;
    })
    .join("");
  return `<tr><td style="padding:16px 0 0">
<div style="font-size:12px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:${BRAND.muted};margin-bottom:4px">Your drive &middot; heavy traffic</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-top:1px solid ${BRAND.line};border-bottom:1px solid ${BRAND.line}">${rows}</table>
</td></tr>`;
}

// The "text the customer" bubble and button (new and moved bookings).
function textBlock(booking, config) {
  const body = receivedText(booking, config);
  const name = firstName(booking.name) || "customer";
  return `<tr><td style="padding:20px 0 0">
<div style="font-size:12px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:${BRAND.muted};margin-bottom:6px">Let ${e(name)} know you got it</div>
<div style="padding:10px 14px;background:#e9e9eb;border-radius:18px 18px 18px 4px;font-family:-apple-system,'Segoe UI',Roboto,Arial,sans-serif;font-size:14px;line-height:1.4;color:#111111">${e(body)}</div>
<div style="height:10px;line-height:10px">&nbsp;</div>
${button(textLinkUrl(booking, config, "owner") || smsHref(booking.phone, body), `&#128172;&nbsp; Text ${e(name)}`, { primary: true })}
</td></tr>`;
}

function actionsBlock(booking, config) {
  const cells = [button(`tel:${booking.phone}`, "&#128222;&nbsp;Call"), button(mapsLink(booking.address), "&#128506;&nbsp;Directions")];
  if (booking.calendarLink) cells.push(button(booking.calendarLink, "&#128197;&nbsp;Calendar"));
  return `<tr><td style="padding:12px 0 0">${buttonRow(cells)}</td></tr>
<tr><td style="padding:12px 0 0">${button(`${config.appUrl}/?section=appointments`, "Open Appointments in Kpital OS &rarr;", { color: BRAND.primary })}</td></tr>`;
}

function detailsBlock(booking) {
  const rows = [
    detailRow("Found us", e(sourceLabel(booking.leadSource))),
    booking.email ? detailRow("Email", `<a href="mailto:${e(booking.email)}" style="color:${BRAND.primary};text-decoration:none">${e(booking.email)}</a>`) : "",
    detailRow("Texts OK", booking.smsConsent ? "Yes" : "Not asked for"),
    detailRow("Booking", `<span style="font-family:Menlo,Consolas,monospace">${e(booking.bookingId)}</span>`)
  ];
  return `<tr><td style="padding:20px 0 0"><div style="border-top:1px solid ${BRAND.line};padding-top:12px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${rows.join("")}</table></div></td></tr>`;
}

// kind: "new" | "moved" | "cancelled"; note: a line under the title (moved
// from when, or what happened to the calendar event).
export function ownerEmailHtml(booking, config, { kind = "new", note = "" } = {}) {
  const tone = TONES[kind] || TONES.new;
  const when = ownerWhen(booking.start, booking.end);
  const live = kind !== "cancelled";
  const what = [booking.serviceLabel, booking.device].filter(Boolean).join(" · ");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${e(tone.pill)}</title>
<link href="https://fonts.googleapis.com/css2?family=Fredoka:wght@400;500;600;700&display=swap" rel="stylesheet">
</head>
<body style="margin:0;padding:0;background:${BRAND.page};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:${BRAND.page}">${e(`${booking.name} · ${what} · ${booking.address}`)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${BRAND.page};">
<tr><td align="center" style="padding:20px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:520px;font-family:${BRAND.font};color:${BRAND.text};">
<tr><td style="background:#ffffff;border:1px solid ${BRAND.line};border-radius:20px;padding:22px 20px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
<tr><td style="padding-bottom:16px">
<span style="display:inline-block;padding:4px 10px;border-radius:999px;background:${tone.bg};color:${tone.fg};font-size:12px;font-weight:700;letter-spacing:.04em;text-transform:uppercase">${e(tone.pill)}</span>
<div style="margin-top:12px;font-size:26px;line-height:1.15;font-weight:700;color:${live ? BRAND.text : BRAND.muted};${live ? "" : "text-decoration:line-through"}">${e(when.day)}</div>
<div style="margin-top:2px;font-size:22px;line-height:1.2;font-weight:700;color:${live ? BRAND.primary : BRAND.muted};${live ? "" : "text-decoration:line-through"}">${e(when.time)}</div>
<div style="margin-top:6px;font-size:15px;color:${BRAND.muted}">${e(what)}</div>
${note ? `<div style="margin-top:8px;font-size:14px;font-weight:600;color:${tone.fg}">${e(note)}</div>` : ""}
</td></tr>
${customerBlock(booking)}
${live ? routeBlock(booking) : ""}
${live ? problemBlock(booking) : ""}
${live ? textBlock(booking, config) : ""}
${actionsBlock(booking, config)}
${detailsBlock(booking)}
</table>
</td></tr>
<tr><td align="center" style="padding:16px 8px 0;font-size:12px;color:${BRAND.muted};">Booked online at we-fix-consoles.com · sent by Kpital OS</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}
