// GET /text?t=…: the page behind the "Text …" buttons in the booking emails.
// Gmail and most mail apps drop sms: links, so the email button is a web link
// to here. This page opens Messages with the text already written, and shows
// a big button for the phones that need a tap.
import { verifyTextToken } from "../area.js";
import { rateLimit } from "../http/guards.js";
import { Booking, bookingIndexesReady } from "../models.js";
import { EMAIL_WORDS } from "../notify/brand.js";
import { escapeHtml as e } from "../notify/format.js";
import { firstName, onMyWayText, receivedText, smsHref } from "../notify/ownerTexts.js";

const WORDS = {
  en: { opening: "Opening Messages…", hint: "If Messages didn't open, tap the button.", open: "Open Messages", gone: "This link has expired." },
  es: { opening: "Abriendo Mensajes…", hint: "Si Mensajes no se abrió, toque el botón.", open: "Abrir Mensajes", gone: "Este enlace ya venció." }
};

function page(lang, { title, body = "", href = "", button = "" }) {
  const refresh = href ? `<meta http-equiv="refresh" content="0;url=${e(href)}">` : "";
  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${e(title)}</title>
${refresh}
<style>
body{margin:0;background:#f6f6f8;color:#0d121b;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif}
main{max-width:420px;margin:0 auto;padding:48px 20px}
h1{font-size:20px;margin:0 0 8px}
p{margin:0 0 20px;color:#4c669a;font-size:15px;line-height:1.4}
.bubble{padding:12px 16px;background:#e9e9eb;border-radius:18px 18px 18px 4px;color:#111;font-size:15px;line-height:1.4;margin:0 0 20px}
a.btn{display:block;text-align:center;text-decoration:none;padding:16px;border-radius:12px;background:#135bec;color:#fff;font-size:17px;font-weight:600}
</style>
</head>
<body><main>
<h1>${e(title)}</h1>
${body}
${href ? `<a class="btn" href="${e(href)}">${e(button)}</a>` : ""}
</main></body>
</html>`;
}

export async function textLink(req, res) {
  const config = req.bookingConfig;
  const now = new Date();
  res.type("html");
  const link = verifyTextToken(String(req.query.t || ""), config.areaTokenSecret, { now: now.getTime() });
  if (!link || !config.ownerAccountId) return res.status(404).send(page("en", { title: WORDS.en.gone }));

  await bookingIndexesReady();
  await rateLimit({ config, now, ip: req.ip || "" }, "manage");
  const booking = await Booking.findOne({ accountId: config.ownerAccountId, bookingId: link.bookingId }).lean();
  if (!booking) return res.status(404).send(page("en", { title: WORDS.en.gone }));

  // The owner reads English; the customer reads the language they booked in.
  const lang = link.kind === "us" && booking.language === "es" ? "es" : "en";
  const words = WORDS[lang];
  const toCustomer = link.kind !== "us";
  const message =
    link.kind === "owner"
      ? receivedText(booking, config)
      : link.kind === "onmyway"
        ? onMyWayText(booking, config)
        : EMAIL_WORDS[lang].textBody(booking.bookingId);
  const href = toCustomer ? smsHref(booking.phone, message) : smsHref(config.businessPhone, message);
  const button = toCustomer ? `Text ${firstName(booking.name) || "customer"}` : words.open;
  res.send(
    page(lang, {
      title: words.opening,
      body: `<p>${e(words.hint)}</p><div class="bubble">${e(message)}</div>`,
      href,
      button
    })
  );
}
