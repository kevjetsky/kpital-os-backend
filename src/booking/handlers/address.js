// POST /suggest and POST /check-area: the address steps of the booking page.
import { autocomplete, resolveAddress } from "../../services/geoService.js";
import { addressKeyOf, pointInGeoJson, signAreaToken } from "../area.js";
import { context } from "../http/context.js";
import { HttpError, log } from "../http/errors.js";
import { rateLimit, requireTurnstile } from "../http/guards.js";
import { sameStreetLine, stripHtml } from "../text.js";
import { zipVerdict } from "../zips.js";

// Address suggestions as the customer types.
export async function suggest(req, res) {
  const ctx = await context(req);
  await rateLimit(ctx, "suggest");
  const text = stripHtml(req.body?.q).slice(0, 120);
  if (text.length < 4) return res.json({ exact: null, streets: [] });
  const [match, found] = await Promise.all([/^\d+[A-Za-z]?\s+\S{3}/.test(text) ? resolveAddress(text) : null, autocomplete(text)]);
  const exact = match ? { address: match.address, line1: match.line1, line2: match.line2, city: match.city, zip: match.zip } : null;
  const streets = found
    .filter((street) => !(exact && sameStreetLine(street.line1, exact.line1) && street.city.toLowerCase() === exact.city.toLowerCase()))
    .map((street) => ({ label: street.label, line1: street.line1, line2: street.line2, city: street.city, hasNumber: /^\d/.test(street.line1) }));
  return res.json({ exact, streets });
}

// Why a looked-up place is outside the service area, or null when it is inside.
// The owner's ZIP list decides. Without one, a drive-time cap from home base.
async function outsideReason(ctx, place, point) {
  if (place.state !== "TX") return { reason: "not_texas" };
  const zip = zipVerdict(place.zip);
  if (zip && !zip.served) return { reason: zip.listed === "out" ? "zip_out" : "zip_not_listed", zip: zip.zip };
  if (ctx.config.serviceArea && !pointInGeoJson(point, ctx.config.serviceArea)) return { reason: "outside_polygon", zip: place.zip || "" };
  if (!zip) {
    const [fromHome] = await ctx.drive([{ from: ctx.settings.homeBase, to: place.address, departAt: ctx.now }]);
    if (fromHome.unreachable || fromHome.minutes > ctx.config.maxDriveMin) return { reason: fromHome.unreachable ? "unreachable" : "drive_cap" };
  }
  return null;
}

// Is the address in the service area? -> areaToken
export async function checkArea(req, res) {
  const ctx = await context(req);
  await rateLimit(ctx, "checkArea");
  const body = req.body || {};
  await requireTurnstile(body.turnstileToken, ctx);
  const address = stripHtml(body.address).slice(0, 200);
  if (!address) throw new HttpError(400, "address_required");

  // Client coordinates are never trusted: the address is looked up here.
  const place = await resolveAddress(address);
  if (!place || !Number.isFinite(place.lat)) {
    log("booking_rejected", { route: "check-area", reason: "unparseable" });
    return res.json({ inside: false, reason: "address_not_found" });
  }
  const point = { lat: place.lat, lng: place.lng };
  const rejected = await outsideReason(ctx, place, point);
  if (rejected) {
    log("booking_rejected", { route: "check-area", ...rejected });
    // What the customer is told when we don't go there: the ZIP code and city,
    // so they can see which address we checked.
    return res.json({ inside: false, reason: "outside_area", zip: place.zip || "", city: place.city || "" });
  }
  const areaToken = signAreaToken({ a: place.address, p: point, k: addressKeyOf(place.address) }, ctx.config.areaTokenSecret, {
    now: ctx.now.getTime()
  });
  log("booking_area_inside", { zip: place.zip || "", polygon: Boolean(ctx.config.serviceArea) });
  return res.json({ inside: true, areaToken, address: place.address });
}
