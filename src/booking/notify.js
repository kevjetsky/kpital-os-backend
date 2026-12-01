// What happens after a booking: the owner hears about it (a push notification
// to their Kpital OS devices and an email to their login address), and the
// customer gets a confirmation email when they gave one, with a link to cancel.
// When the customer cancels from that link, the owner hears about that too.
//
// The customer email goes out only once BOOKING_EMAIL_FROM is set to a sender
// on a We-Fix-Consoles domain verified in Resend, so customers never get mail
// from "Kpital OS". The owner's booking emails use that sender too once it is
// set (Resend's onboarding@resend.dev sandbox only reaches the Resend account's
// own address), else the backend's RESEND_FROM_EMAIL. Customer SMS waits for sent.dm approval; its copy is logged.
// Nothing here can fail a booking.
import { Settings } from "../models/Settings.js";
import { sendToAccount } from "../services/notificationService.js";
import { TIME_ZONE } from "../slotFinder/time.js";
import { deviceName, serviceName } from "./catalog.js";

const RESEND_URL = "https://api.resend.com/emails";

const escapeHtml = (text) =>
  String(text ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);

// Who the owner's booking emails come from (see the note at the top).
export function ownerSender(env = process.env) {
  return String(env.BOOKING_EMAIL_FROM || "").trim() || String(env.RESEND_FROM_EMAIL || "").trim() || "Kpital OS <onboarding@resend.dev>";
}

export function maskPhone(phone) {
  const digits = String(phone || "").replace(/\D/g, "");
  return digits.length >= 4 ? `***${digits.slice(-4)}` : "***";
}

// "+13466674364" -> "(346) 667-4364"
export function prettyPhone(e164) {
  const digits = String(e164 || "").replace(/\D/g, "").replace(/^1/, "");
  return digits.length === 10 ? `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}` : String(e164 || "");
}

const mapsLink = (address) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`;
const clock = (at) =>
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

function windowLabel(start, end) {
  const [from, to] = [clock(start), clock(end)];
  return { start: from.slice(-2) === to.slice(-2) ? from.replace(/ (AM|PM)$/, "") : from, end: to };
}

export function ownerEmail(booking, config) {
  const when = whenLabel(booking.start);
  const subject = `${config.emailSubjectPrefix}New booking: ${when} - ${booking.serviceLabel}`;
  const lines = [
    `When: ${when}`,
    `Service: ${booking.serviceLabel}`,
    ...(booking.issue ? [`What's wrong: ${booking.issue}`] : []),
    `Device: ${booking.device}`,
    `Customer: ${booking.name}`,
    `Phone: ${prettyPhone(booking.phone)} (tel:${booking.phone})`,
    `Address: ${booking.address}`,
    `Map: ${mapsLink(booking.address)}`,
    booking.email ? `Email: ${booking.email}` : null,
    `Notes: ${booking.notes || "none"}`,
    `Lead source: ${booking.leadSource}`,
    `SMS consent: ${booking.smsConsent ? "yes" : "no"}`,
    booking.calendarLink ? `Calendar: ${booking.calendarLink}` : null,
    `Booking ID: ${booking.bookingId}`
  ].filter(Boolean);
  const row = (label, value) => `<tr><td style="padding:4px 12px 4px 0;color:#4c669a">${label}</td><td style="padding:4px 0">${value}</td></tr>`;
  const html = `<div style="font-family:system-ui,sans-serif;font-size:15px;color:#0d121b">
<p style="font-size:17px;margin:0 0 12px"><strong>${escapeHtml(when)}</strong> - ${escapeHtml(booking.serviceLabel)}</p>
<table style="border-collapse:collapse">
${row("Device", escapeHtml(booking.device))}
${row("Customer", escapeHtml(booking.name))}
${row("Phone", `<a href="tel:${escapeHtml(booking.phone)}">${escapeHtml(prettyPhone(booking.phone))}</a>`)}
${row("Address", `<a href="${escapeHtml(mapsLink(booking.address))}">${escapeHtml(booking.address)}</a>`)}
${booking.issue ? row("What's wrong", escapeHtml(booking.issue)) : ""}
${booking.email ? row("Email", escapeHtml(booking.email)) : ""}
${row("Notes", escapeHtml(booking.notes || "none"))}
${row("Lead source", escapeHtml(booking.leadSource))}
${row("SMS consent", booking.smsConsent ? "yes" : "no")}
${booking.calendarLink ? row("Calendar", `<a href="${escapeHtml(booking.calendarLink)}">Open event</a>`) : ""}
${row("Booking ID", escapeHtml(booking.bookingId))}
</table></div>`;
  return { subject, text: lines.join("\n"), html };
}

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

// The website's look (we-fix-consoles globals.css), for the customer email.
const BRAND = {
  site: "https://we-fix-consoles.com",
  logo: "https://we-fix-consoles.com/apple-touch-icon.png",
  primary: "#135bec",
  text: "#0d121b",
  muted: "#4c669a",
  page: "#f6f6f8",
  card: "#f8fafc",
  line: "#e2e8f0",
  font: "'Fredoka','Trebuchet MS',Arial,sans-serif"
};

const EMAIL_WORDS = {
  en: {
    preheader: (when, address) => `${when} at ${address}`,
    title: "You're booked!",
    sub: "See you soon. Here are your details:",
    when: "When",
    where: "Where",
    what: "What",
    booking: "Booking",
    window: (start, end) => `${start} to ${end}`,
    addToCalendar: "Add to calendar",
    googleCalendar: "Google Calendar",
    ics: "Apple or Outlook? Open the attached we-fix-consoles.ics file.",
    questions: "Questions or changes? Text us:",
    textUs: (phone) => `Text ${phone}`,
    textBody: (id) => `Hi! About my booking ${id}: `,
    cancelLine: "Can't make it? Cancel your visit here:",
    cancelButton: "Cancel my visit",
    badges: "40-day warranty · No fix, no fee · At your door"
  },
  es: {
    preheader: (when, address) => `${when} en ${address}`,
    title: "¡Cita confirmada!",
    sub: "Nos vemos pronto. Estos son sus datos:",
    when: "Cuándo",
    where: "Dónde",
    what: "Qué",
    booking: "Reserva",
    window: (start, end) => `${start} a ${end}`,
    addToCalendar: "Agregar al calendario",
    googleCalendar: "Google Calendar",
    ics: "¿Apple u Outlook? Abra el archivo adjunto we-fix-consoles.ics.",
    questions: "¿Preguntas o cambios? Escríbanos:",
    textUs: (phone) => `Mensaje al ${phone}`,
    textBody: (id) => `¡Hola! Sobre mi cita ${id}: `,
    cancelLine: "¿Ya no puede? Cancele su cita aquí:",
    cancelButton: "Cancelar mi cita",
    badges: "Garantía de 40 días · Sin reparación, no se cobra · En su puerta"
  }
};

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
function customerEmailHtml(booking, config, { cancelUrl, words }) {
  const e = escapeHtml;
  const phone = prettyPhone(config.businessPhone);
  const when = longWhen(booking, words);
  const smsHref = `sms:${config.businessPhone}?body=${encodeURIComponent(words.textBody(booking.bookingId))}`;
  const calendarHref = googleCalendarLink(booking, `${deviceName(booking)} - ${serviceName(booking)}. ${words.questions} ${phone}. ${words.booking} ${booking.bookingId}`);
  const row = (label, value, extra = "") =>
    `<tr><td valign="top" style="padding:5px 12px 5px 0;width:72px;color:${BRAND.muted};font-size:14px">${e(label)}</td><td valign="top" style="padding:5px 0;font-size:14px;font-weight:600;color:${BRAND.text};${extra}">${e(value)}</td></tr>`;
  const button = (href, label, style) =>
    `<a href="${e(href)}" style="display:block;text-align:center;text-decoration:none;border-radius:12px;font-family:${BRAND.font};${style}">${e(label)}</a>`;
  const cancel = cancelUrl
    ? `<tr><td style="padding:24px 0 0;border-top:1px solid ${BRAND.line}">
<p style="margin:0 0 10px;font-size:14px;color:${BRAND.muted};text-align:center">${e(words.cancelLine)}</p>
${button(cancelUrl, words.cancelButton, `padding:12px 16px;border:1px solid ${BRAND.line};background:#ffffff;color:#dc2626;font-size:15px;font-weight:600`)}
</td></tr>`
    : "";
  return `<!doctype html>
<html lang="${booking.language === "es" ? "es" : "en"}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${e(words.title)}</title>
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
<h1 style="margin:16px 0 4px;font-size:28px;line-height:1.2;font-weight:700;color:${BRAND.text}">${e(words.title)}</h1>
<p style="margin:0;font-size:15px;color:${BRAND.muted}">${e(words.sub)}</p>
</td></tr>
<tr><td style="background:${BRAND.card};border:1px solid ${BRAND.line};border-radius:16px;padding:12px 16px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
${row(words.when, when)}
${row(words.where, booking.address)}
${row(words.what, `${serviceName(booking)} · ${deviceName(booking)}`)}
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

// cancelUrl: the customer's own cancel link (see signCancelToken).
export function customerEmail(booking, config, { cancelUrl = "" } = {}) {
  const es = booking.language === "es";
  const words = EMAIL_WORDS[es ? "es" : "en"];
  const when = whenLabel(booking.start, booking.language);
  const win = windowLabel(booking.start, booking.end);
  const day = when.split(",")[0];
  const subject = es ? `Cita confirmada: ${when}` : `Booking confirmed: ${when}`;
  // Plain-text copy for mail apps that don't show HTML.
  const body = es
    ? `Su cita con We-Fix-Consoles está confirmada.\n\nLlegada: entre ${win.start} y ${win.end}, ${day}\nServicio: ${serviceName(booking)}\nEquipo: ${deviceName(booking)}\nDirección: ${booking.address}\n\n¿Preguntas o cambios? Escríbanos un mensaje al ${prettyPhone(config.businessPhone)}.\nReserva ${booking.bookingId}`
    : `Your We-Fix-Consoles visit is booked.\n\nArriving: between ${win.start} and ${win.end}, ${day}\nService: ${booking.serviceLabel}\nDevice: ${booking.device}\nAddress: ${booking.address}\n\nQuestions or changes? Text us at ${prettyPhone(config.businessPhone)}.\nBooking ${booking.bookingId}`;
  const text = cancelUrl ? `${body}\n\n${words.cancelLine}\n${cancelUrl}` : body;
  return { subject, text, html: customerEmailHtml(booking, config, { cancelUrl, words }) };
}

export function customerSms(booking, config) {
  const win = windowLabel(booking.start, booking.end);
  const day = whenLabel(booking.start, booking.language).split(",")[0];
  return booking.language === "es"
    ? `We-Fix-Consoles: su cita está confirmada para ${day}, llegando entre ${win.start} y ${win.end}. Servicio: ${serviceName(booking)}. ¿Preguntas? Escríbanos al ${prettyPhone(config.businessPhone)}. Responda STOP para no recibir mensajes.`
    : `We-Fix-Consoles: you're booked for ${day}, arriving between ${win.start} and ${win.end}. Service: ${booking.serviceLabel}. Questions? Text ${prettyPhone(config.businessPhone)}. Reply STOP to opt out.`;
}

async function sendResend(payload) {
  const response = await fetch(RESEND_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  if (!response.ok) throw Object.assign(new Error(`Resend answered ${response.status}`), { status: response.status });
  return true;
}

// A refusal (4xx, e.g. Resend's test sender writing to another address) is not
// retried; it would only be refused again. Network errors, 429 and 5xx are.
const retryable = (error) => !(error?.status >= 400 && error.status < 500 && error.status !== 429);

async function withRetry(label, fn) {
  try {
    return await fn();
  } catch (first) {
    if (!retryable(first)) {
      console.error(JSON.stringify({ event: "booking_notify_failed", label, error: String(first?.message || first) }));
      return false;
    }
    console.warn(JSON.stringify({ event: "booking_notify_retry", label, error: String(first?.message || first) }));
    try {
      return await fn();
    } catch (second) {
      console.error(JSON.stringify({ event: "booking_notify_failed", label, error: String(second?.message || second) }));
      return false;
    }
  }
}

async function ownerAddress(accountId) {
  const account = await Settings.findById(accountId).select("email").lean();
  return String(account?.email || "").trim();
}

// Sends everything for one booking and says what happened. Never throws.
export async function notifyBooking(booking, config, { cancelUrl = "" } = {}) {
  const results = {};
  const resend = Boolean(String(process.env.RESEND_API_KEY || "").trim());

  results.push = await sendToAccount(config.ownerAccountId, {
    title: `New booking: ${whenLabel(booking.start)}`,
    body: `${booking.serviceLabel} · ${booking.device} · ${booking.address}`,
    url: "/",
    tag: `booking-${booking.bookingId}`
  })
    .then((sent) => sent.sent > 0)
    .catch((error) => {
      console.error(JSON.stringify({ event: "booking_notify_failed", label: "owner_push", error: String(error?.message || error) }));
      return false;
    });

  const owner = ownerEmail(booking, config);
  const to = await ownerAddress(config.ownerAccountId).catch(() => "");
  if (resend && to) {
    const from = ownerSender();
    results.ownerEmail = await withRetry("owner_email", () => sendResend({ from, to: [to], subject: owner.subject, text: owner.text, html: owner.html }));
  } else {
    console.log(JSON.stringify({ event: "booking_owner_email_logged", reason: resend ? "owner has no email" : "no RESEND_API_KEY", subject: owner.subject }));
    results.ownerEmail = "logged";
  }

  const customerFrom = String(process.env.BOOKING_EMAIL_FROM || "").trim();
  if (booking.email) {
    const mail = customerEmail(booking, config, { cancelUrl });
    if (resend && customerFrom) {
      const ics = Buffer.from(buildIcs(booking, config)).toString("base64");
      results.customerEmail = await withRetry("customer_email", () =>
        sendResend({
          from: customerFrom,
          to: [booking.email],
          subject: mail.subject,
          text: mail.text,
          html: mail.html,
          attachments: [{ filename: "we-fix-consoles.ics", content: ics }]
        })
      );
    } else {
      console.log(JSON.stringify({ event: "booking_customer_email_logged", reason: "BOOKING_EMAIL_FROM not set", subject: mail.subject }));
      results.customerEmail = "logged";
    }
  }

  if (booking.smsConsent) {
    console.log(JSON.stringify({ event: "booking_customer_sms_logged", reason: "sent.dm not wired yet", to: maskPhone(booking.phone), body: customerSms(booking, config) }));
    results.sms = "logged";
  }
  return results;
}

export function ownerCancelEmail(booking, config, { calendarEvent }) {
  const when = whenLabel(booking.start);
  const subject = `${config.emailSubjectPrefix}Cancelled by customer: ${when} - ${booking.serviceLabel}`;
  const lines = [
    `${booking.name} cancelled their visit from the link in their confirmation email.`,
    "",
    `When: ${when}`,
    `Service: ${booking.serviceLabel}`,
    `Device: ${booking.device}`,
    `Phone: ${prettyPhone(booking.phone)}`,
    `Address: ${booking.address}`,
    `Booking ID: ${booking.bookingId}`,
    "",
    calendarEvent === "delete_failed"
      ? "The Google Calendar event could NOT be removed. Delete it by hand."
      : "The Google Calendar event was removed and the time is open again."
  ];
  const text = lines.join("\n");
  return { subject, text, html: `<pre style="font-family:system-ui,sans-serif;font-size:15px;white-space:pre-wrap">${escapeHtml(text)}</pre>` };
}

// The customer cancelled from their email link: tell the owner the same two
// ways as a new booking. Never throws.
export async function notifyCancellation(booking, config, { calendarEvent = "deleted" } = {}) {
  const results = {};
  const handBack = calendarEvent === "delete_failed" ? " Remove the calendar event by hand." : "";
  results.push = await sendToAccount(config.ownerAccountId, {
    title: `Cancelled: ${whenLabel(booking.start)}`,
    body: `${booking.name} cancelled ${booking.serviceLabel} · ${booking.address}.${handBack}`,
    url: "/",
    tag: `booking-${booking.bookingId}`
  })
    .then((sent) => sent.sent > 0)
    .catch((error) => {
      console.error(JSON.stringify({ event: "booking_notify_failed", label: "owner_cancel_push", error: String(error?.message || error) }));
      return false;
    });

  const mail = ownerCancelEmail(booking, config, { calendarEvent });
  const to = await ownerAddress(config.ownerAccountId).catch(() => "");
  if (String(process.env.RESEND_API_KEY || "").trim() && to) {
    const from = ownerSender();
    results.ownerEmail = await withRetry("owner_cancel_email", () => sendResend({ from, to: [to], subject: mail.subject, text: mail.text, html: mail.html }));
  } else {
    console.log(JSON.stringify({ event: "booking_owner_email_logged", subject: mail.subject }));
    results.ownerEmail = "logged";
  }
  return results;
}
