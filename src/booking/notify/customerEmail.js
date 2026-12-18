// The confirmation email the customer gets, in the website's style.
import { TIME_ZONE } from "../../slotFinder/time.js";
import { addOnsText } from "../addOns.js";
import { deviceName, serviceName } from "../catalog.js";
import { BRAND, EMAIL_WORDS } from "./brand.js";
import { textLinkUrl } from "../http/links.js";
import { escapeHtml, prettyPhone, whenLabel, windowLabel } from "./format.js";
import { smsHref as smsLink } from "./ownerTexts.js";

// "Saturday, December 5, 3:00 to 4:00 PM" / "sábado, 5 de diciembre, 3:00 a 4:00 PM",
// as on the website's "You're booked!" screen.
function longWhen(booking, words) {
  const day = new Intl.DateTimeFormat(booking.language === "es" ? "es-US" : "en-US", { timeZone: TIME_ZONE, weekday: "long", month: "long", day: "numeric" }).format(
    new Date(booking.start)
  );
  const win = windowLabel(booking.start, booking.end);
  return `${day}, ${words.window(win.start, win.end)}`;
}

function googleCalendarLink(booking, details) {
  const stamp = (at) => new Date(at).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const params = new URLSearchParams({
    action: "TEMPLATE",
    text: `We-Fix-Consoles: ${serviceName(booking)}`,
    dates: `${stamp(booking.start)}/${stamp(booking.end)}`,
    location: booking.address,
    details
  });
  return `https://calendar.google.com/calendar/render?${params}`;
}

// The confirmation in the website's style: table layout and inline styles, so
// it holds up in Gmail, Outlook and phone mail apps. Fredoka loads where the
// app allows web fonts; elsewhere it falls back to Trebuchet/Arial.
function customerEmailHtml(booking, config, { cancelUrl, changeUrl, moved, words }) {
  const e = escapeHtml;
  const phone = prettyPhone(config.businessPhone);
  const when = longWhen(booking, words);
  // A web link: Gmail drops sms: links (see handlers/textLink.js).
  const smsHref = textLinkUrl(booking, config, "us") || smsLink(config.businessPhone, words.textBody(booking.bookingId));
  const calendarHref = googleCalendarLink(booking, `${deviceName(booking)} - ${serviceName(booking)}. ${words.questions} ${phone}. ${words.booking} ${booking.bookingId}`);
  const row = (label, value, extra = "") =>
    `<tr><td valign="top" style="padding:5px 12px 5px 0;width:72px;color:${BRAND.muted};font-size:14px">${e(label)}</td><td valign="top" style="padding:5px 0;font-size:14px;font-weight:600;color:${BRAND.text};${extra}">${e(value)}</td></tr>`;
  const button = (href, label, style) =>
    `<a href="${e(href)}" style="display:block;text-align:center;text-decoration:none;border-radius:12px;font-family:${BRAND.font};${style}">${e(label)}</a>`;
  // "Change my time" and "Cancel my visit", side by side.
  const manageButtons = [
    changeUrl ? button(changeUrl, words.changeButton, `padding:12px 8px;border:1px solid ${BRAND.line};background:#ffffff;color:${BRAND.primary};font-size:15px;font-weight:600`) : "",
    cancelUrl ? button(cancelUrl, words.cancelButton, `padding:12px 8px;border:1px solid ${BRAND.line};background:#ffffff;color:#dc2626;font-size:15px;font-weight:600`) : ""
  ].filter(Boolean);
  const cancel = manageButtons.length
    ? `<tr><td style="padding:24px 0 0;border-top:1px solid ${BRAND.line}">
<p style="margin:0 0 10px;font-size:14px;color:${BRAND.muted};text-align:center">${e(manageButtons.length > 1 ? words.manageLine : changeUrl ? words.changeLine : words.cancelLine)}</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>${manageButtons
        .map((cell, i) => `<td width="${manageButtons.length > 1 ? 50 : 100}%" style="padding:0 ${i === 0 && manageButtons.length > 1 ? 6 : 0}px 0 ${i > 0 ? 6 : 0}px">${cell}</td>`)
        .join("")}</tr></table>
</td></tr>`
    : "";
  return `<!doctype html>
<html lang="${booking.language === "es" ? "es" : "en"}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${e(moved ? words.movedTitle : words.title)}</title>
<link href="https://fonts.googleapis.com/css2?family=Fredoka:wght@400;500;600;700&display=swap" rel="stylesheet">
</head>
<body style="margin:0;padding:0;background:${BRAND.page};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:${BRAND.page}">${e(words.preheader(when, booking.address))}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${BRAND.page};">
<tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:520px;font-family:${BRAND.font};color:${BRAND.text};">
<tr><td style="padding:0 4px 16px;">
<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
<td style="padding-right:10px"><a href="${BRAND.site}"><img src="${BRAND.logo}" width="40" height="40" alt="We-Fix-Consoles" style="display:block;border:0;border-radius:10px"></a></td>
<td><a href="${BRAND.site}" style="text-decoration:none;color:${BRAND.text};font-size:18px;font-weight:700">We-Fix-Consoles</a><div style="font-size:13px;color:${BRAND.muted}">Houston, TX</div></td>
</tr></table>
</td></tr>
<tr><td style="background:#ffffff;border:1px solid ${BRAND.line};border-radius:20px;padding:28px 24px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
<tr><td align="center" style="padding-bottom:20px;">
<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td width="64" height="64" align="center" valign="middle" style="width:64px;height:64px;border-radius:32px;background:#dcfce7;color:#16a34a;font-size:34px;font-weight:700;line-height:64px">&#10003;</td></tr></table>
<h1 style="margin:16px 0 4px;font-size:28px;line-height:1.2;font-weight:700;color:${BRAND.text}">${e(moved ? words.movedTitle : words.title)}</h1>
<p style="margin:0;font-size:15px;color:${BRAND.muted}">${e(moved ? words.movedSub : words.sub)}</p>
</td></tr>
<tr><td style="background:${BRAND.card};border:1px solid ${BRAND.line};border-radius:16px;padding:12px 16px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
${row(words.when, when)}
${row(words.where, booking.address)}
${row(words.what, `${serviceName(booking)} · ${deviceName(booking)}`)}
${booking.addOns?.length ? row(words.added, `${addOnsText(booking.addOns, booking.language)} + ${booking.language === "es" ? "impuestos" : "tax"}`) : ""}
${row(words.booking, booking.bookingId, "font-family:Menlo,Consolas,monospace")}
</table>
</td></tr>
<tr><td style="padding:22px 0 0;">
<p style="margin:0 0 8px;font-size:14px;font-weight:700;color:${BRAND.text}">&#128197;&nbsp; ${e(words.addToCalendar)}</p>
${button(calendarHref, words.googleCalendar, `padding:12px 16px;border:1px solid ${BRAND.line};background:#ffffff;color:${BRAND.text};font-size:15px;font-weight:600`)}
<p style="margin:8px 0 0;font-size:13px;color:${BRAND.muted};text-align:center">${e(words.ics)}</p>
</td></tr>
<tr><td style="padding:22px 0 24px;">
<p style="margin:0 0 8px;font-size:14px;color:${BRAND.muted};text-align:center">${e(words.questions)}</p>
${button(smsHref, words.textUs(phone), `padding:15px 16px;background:${BRAND.primary};color:#ffffff;font-size:16px;font-weight:700`)}
</td></tr>
${cancel}
</table>
</td></tr>
<tr><td align="center" style="padding:20px 8px 0;font-size:13px;color:${BRAND.muted};">
<p style="margin:0 0 6px">${e(words.badges)}</p>
<a href="${BRAND.site}" style="color:${BRAND.primary};font-weight:600;text-decoration:none">we-fix-consoles.com</a>
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}

// cancelUrl, changeUrl: the customer's own links (see http/links.js). moved:
// the visit was just moved to this time (a new confirmation).
export function customerEmail(booking, config, { cancelUrl = "", changeUrl = "", moved = false } = {}) {
  const es = booking.language === "es";
  const words = EMAIL_WORDS[es ? "es" : "en"];
  const when = whenLabel(booking.start, booking.language);
  const win = windowLabel(booking.start, booking.end);
  const day = when.split(",")[0];
  const subject = moved ? (es ? `Cita cambiada: ${when}` : `Visit moved: ${when}`) : es ? `Cita confirmada: ${when}` : `Booking confirmed: ${when}`;
  // Plain-text copy for mail apps that don't show HTML.
  const extras = booking.addOns?.length ? `\n${words.added}: ${addOnsText(booking.addOns, booking.language)} + ${es ? "impuestos" : "tax"}` : "";
  const body = es
    ? `Su cita con We-Fix-Consoles está confirmada.\n\nLlegada: entre ${win.start} y ${win.end}, ${day}\nServicio: ${serviceName(booking)}${extras}\nEquipo: ${deviceName(booking)}\nDirección: ${booking.address}\n\n¿Preguntas o cambios? Escríbanos un mensaje al ${prettyPhone(config.businessPhone)}.\nReserva ${booking.bookingId}`
    : `Your We-Fix-Consoles visit is booked.\n\nArriving: between ${win.start} and ${win.end}, ${day}\nService: ${booking.serviceLabel}${extras}\nDevice: ${booking.device}\nAddress: ${booking.address}\n\nQuestions or changes? Text us at ${prettyPhone(config.businessPhone)}.\nBooking ${booking.bookingId}`;
  const text = [body, changeUrl ? `${words.changeLine}\n${changeUrl}` : "", cancelUrl ? `${words.cancelLine}\n${cancelUrl}` : ""].filter(Boolean).join("\n\n");
  return { subject, text, html: customerEmailHtml(booking, config, { cancelUrl, changeUrl, moved, words }) };
}
