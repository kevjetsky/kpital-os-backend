// Checks and cleans the customer's booking form, or throws the first problem.
import { readAddOns } from "./addOns.js";
import { DEVICES, SERVICES } from "./catalog.js";
import { HttpError, log } from "./http/errors.js";
import { stripHtml, stripHtmlKeepLines, toE164 } from "./text.js";

export function readUtm(raw) {
  const utmIn = raw && typeof raw === "object" ? raw : {};
  const clip = (value) => stripHtml(value).slice(0, 200);
  return { source: clip(utmIn.source), medium: clip(utmIn.medium), campaign: clip(utmIn.campaign), referrer: clip(utmIn.referrer) };
}

export function leadSourceOf(utm) {
  if (utm.source) return [utm.source, utm.medium, utm.campaign].filter(Boolean).join(" / ");
  return utm.referrer ? `referral: ${utm.referrer}` : "direct";
}

export function validateBooking(body) {
  const name = stripHtml(body.name).slice(0, 60);
  if (name.length < 2) throw new HttpError(400, "invalid_name");
  const phone = toE164(body.phone);
  if (!phone) throw new HttpError(400, "invalid_phone");
  const email = String(body.email ?? "").trim();
  if (email && (email.length > 254 || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email))) throw new HttpError(400, "invalid_email");
  if (!Object.hasOwn(SERVICES, body.service)) throw new HttpError(400, "invalid_service");
  const service = SERVICES[body.service];
  const devices = DEVICES[service.devices];
  if (!Object.hasOwn(devices, body.console)) throw new HttpError(400, "invalid_console");
  let issue = "";
  if (service.describe) {
    issue = stripHtmlKeepLines(body.issue).slice(0, 300);
    if (issue.length < 3) throw new HttpError(400, "issue_required");
  }
  const notes = stripHtmlKeepLines(body.notes).slice(0, 500);
  const utm = readUtm(body.utm);
  const { addOns, dropped } = readAddOns(body.addOns, body.service, body.console);
  if (dropped.length) log("booking_add_ons_dropped", { service: body.service, console: body.console, dropped });
  return {
    name,
    phone,
    email,
    service: body.service,
    serviceLabel: service.label,
    issue,
    device: devices[body.console],
    addOns,
    notes,
    smsConsent: body.smsConsent === true,
    language: body.language === "es" ? "es" : "en",
    utm,
    leadSource: leadSourceOf(utm)
  };
}
