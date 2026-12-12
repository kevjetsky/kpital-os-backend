// The "how did we do?" email the owner can send after a visit, asking for a
// Google review. Every star opens the same Google review page: the customer
// picks their own rating there (no steering of unhappy customers elsewhere,
// which Google does not allow). In the customer's language.
import { deviceName, serviceName } from "../catalog.js";
import { BRAND } from "./brand.js";
import { escapeHtml as e, prettyPhone } from "./format.js";
import { firstName } from "./ownerTexts.js";

const WORDS = {
  en: {
    subject: (name) => `${name ? `${name}, how` : "How"} did we do? ⭐`,
    preheader: "It takes 30 seconds and helps a small local business a lot.",
    hello: (name) => (name ? `Hi ${name}!` : "Hi there!"),
    thanks: (what) => `Thanks for letting us fix your ${what}. We hope it's running like new.`,
    ask: "We're a small Houston business, and most of our customers find us through Google reviews. If you have 30 seconds, would you tell others how it went?",
    tap: "Tap a star to leave your review",
    button: "Leave a Google review",
    warranty: (phone) => `Anything not right? Your repair has a 40-day warranty. Just text us at ${phone} and we'll make it right.`,
    sign: (owner) => `Thank you!<br>${owner}, We-Fix-Consoles`
  },
  es: {
    subject: (name) => `${name ? `${name}, ¿cómo` : "¿Cómo"} nos fue? ⭐`,
    preheader: "Toma 30 segundos y ayuda mucho a un pequeño negocio local.",
    hello: (name) => (name ? `¡Hola ${name}!` : "¡Hola!"),
    thanks: (what) => `Gracias por dejarnos reparar su ${what}. Esperamos que funcione como nuevo.`,
    ask: "Somos un pequeño negocio de Houston y la mayoría de nuestros clientes nos encuentran por las reseñas de Google. Si tiene 30 segundos, ¿nos ayuda contando cómo le fue?",
    tap: "Toque una estrella para dejar su reseña",
    button: "Dejar una reseña en Google",
    warranty: (phone) => `¿Algo no quedó bien? Su reparación tiene 40 días de garantía. Escríbanos al ${phone} y lo arreglamos.`,
    sign: (owner) => `¡Gracias!<br>${owner}, We-Fix-Consoles`
  }
};

// booking: a Booking record (name, language, service, device). Returns { subject, text, html }.
export function reviewEmail(booking, config) {
  const words = WORDS[booking.language === "es" ? "es" : "en"];
  const name = firstName(booking.name);
  const device = deviceName(booking) || booking.device || (booking.language === "es" ? "consola" : "console");
  const phone = prettyPhone(config.businessPhone);
  const url = config.reviewUrl;
  const star = `<a href="${e(url)}" style="text-decoration:none;color:#f59e0b;font-size:40px;line-height:44px;padding:0 3px">&#9733;</a>`;
  const subject = words.subject(name);
  const text = [
    words.hello(name),
    "",
    words.thanks(device),
    "",
    words.ask,
    "",
    `${words.button}: ${url}`,
    "",
    words.warranty(phone),
    "",
    words.sign(config.ownerName).replace("<br>", "\n")
  ].join("\n");
  const html = `<!doctype html>
<html lang="${booking.language === "es" ? "es" : "en"}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${e(subject)}</title>
<link href="https://fonts.googleapis.com/css2?family=Fredoka:wght@400;500;600;700&display=swap" rel="stylesheet">
</head>
<body style="margin:0;padding:0;background:${BRAND.page};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:${BRAND.page}">${e(words.preheader)}</div>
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
<h1 style="margin:0 0 12px;font-size:26px;line-height:1.2;font-weight:700;color:${BRAND.text}">${e(words.hello(name))} &#127918;</h1>
<p style="margin:0 0 12px;font-size:16px;line-height:1.5;color:${BRAND.text}">${e(words.thanks(device))}</p>
<p style="margin:0 0 22px;font-size:16px;line-height:1.5;color:${BRAND.text}">${e(words.ask)}</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#fffbeb;border:1px solid #fde68a;border-radius:16px;">
<tr><td align="center" style="padding:18px 12px 6px;font-size:14px;font-weight:600;color:#92400e">${e(words.tap)}</td></tr>
<tr><td align="center" style="padding:0 12px 6px;white-space:nowrap">${star.repeat(5)}</td></tr>
<tr><td style="padding:8px 16px 18px"><a href="${e(url)}" style="display:block;text-align:center;text-decoration:none;border-radius:12px;font-family:${BRAND.font};padding:15px 16px;background:${BRAND.primary};color:#ffffff;font-size:16px;font-weight:700">${e(words.button)}</a></td></tr>
</table>
<p style="margin:22px 0 0;font-size:14px;line-height:1.5;color:${BRAND.muted}">${e(words.warranty(phone))}</p>
<p style="margin:18px 0 0;font-size:16px;line-height:1.5;color:${BRAND.text};font-weight:600">${words.sign(e(config.ownerName))}</p>
</td></tr>
<tr><td align="center" style="padding:20px 8px 0;font-size:13px;color:${BRAND.muted};">
<p style="margin:0 0 6px">${e(serviceName(booking))} · ${e(booking.bookingId)}</p>
<a href="${BRAND.site}" style="color:${BRAND.primary};font-weight:600;text-decoration:none">we-fix-consoles.com</a>
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
  return { subject, text, html };
}
