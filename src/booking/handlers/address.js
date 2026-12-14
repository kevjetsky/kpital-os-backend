// POST /suggest and POST /check-area: the address steps of the booking page.
import { autocomplete, placeById, resolveAddress } from "../../services/geoService.js";
import { googleGeoConfigured, validPlaceId, validSessionToken } from "../../services/googleGeo.js";
import { addressKeyOf, pointInGeoJson, signAreaToken } from "../area.js";
import { context } from "../http/context.js";
import { HttpError, log } from "../http/errors.js";
import { rateLimit, requireTurnstile } from "../http/guards.js";
import { recordTurnedAway } from "../store.js";
import { sameStreetLine, stripHtml } from "../text.js";
import { leadSourceOf, readUtm } from "../validate.js";
import { zipVerdict } from "../zips.js";

// Address suggestions as the customer types. With Google, real addresses
// (each with a placeId to send to /check-area); without it, the free Census
// exact match and Photon street names.
export async function suggest(req, res) {
  const ctx = await context(req);
  await rateLimit(ctx, "suggest");
  const text = stripHtml(req.body?.q).slice(0, 120);
  if (text.length < 4) return res.json({ exact: null, streets: [] });
  const sessionToken = validSessionToken(req.body?.sessionToken);

  if (googleGeoConfigured()) {
    const found = await autocomplete(text, { sessionToken });
    if (found.some((place) => place.placeId)) {
      return res.json({
        exact: null,
        provider: "google",
        streets: found.map((place) => ({
          label: place.label,
          line1: place.line1,
          line2: place.line2,
          city: place.city,
          hasNumber: /^\d/.test(place.line1),
          placeId: place.placeId
        }))
      });
    }
  }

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
//
// Body: { address, turnstileToken, placeId?, sessionToken?, utm? }. A placeId
// (a suggestion picked from Google's list) is looked up by id; otherwise the
// typed address is. Addresses turned away are saved, so the owner can see
// where people ask for visits.
export async function checkArea(req, res) {
  const ctx = await context(req);
  // Only looks here: whether this check counts, and against which limit,
  // depends on whether the address is found.
  await rateLimit(ctx, "checkArea", { peek: true });
  await rateLimit(ctx, "checkAreaMiss", { peek: true });
  const body = req.body || {};
  await requireTurnstile(body.turnstileToken, ctx);
  const address = stripHtml(body.address).slice(0, 200);
  if (!address) throw new HttpError(400, "address_required");
  const leadSource = leadSourceOf(readUtm(body.utm));
  const accountId = ctx.config.ownerAccountId;

  // Client coordinates are never trusted: the address is looked up here.
  const placeId = validPlaceId(body.placeId);
  const place = (placeId && (await placeById(placeId, { sessionToken: validSessionToken(body.sessionToken) }))) || (await resolveAddress(address));
  if (!place || !Number.isFinite(place.lat)) {
    await rateLimit(ctx, "checkAreaMiss");
    log("booking_rejected", { route: "check-area", reason: "unparseable", picked: Boolean(placeId) });
    await recordTurnedAway(
      accountId,
      { key: `nf:${addressKeyOf(address)}`, kind: "not_found", reason: "not_found", address, leadSource },
      ctx.now
    );
    return res.json({ inside: false, reason: "address_not_found" });
  }
  await rateLimit(ctx, "checkArea");

  const point = { lat: place.lat, lng: place.lng };
  const rejected = await outsideReason(ctx, place, point);
  if (rejected) {
    log("booking_rejected", { route: "check-area", ...rejected, source: place.source || "census" });
    await recordTurnedAway(
      accountId,
      {
        key: addressKeyOf(place.address),
        kind: "outside",
        reason: rejected.reason,
        address: place.address,
        zip: place.zip,
        city: place.city,
        state: place.state,
        county: place.county,
        lat: place.lat,
        lng: place.lng,
        leadSource
      },
      ctx.now
    );
    // What the customer is told when we don't go there: the ZIP code and city,
    // so they can see which address we checked, and roughly where it is (about
    // 100 m), for the pin on the service-area map.
    const near = (value) => Math.round(value * 1000) / 1000;
    return res.json({
      inside: false,
      reason: "outside_area",
      zip: place.zip || "",
      city: place.city || "",
      near: { lat: near(place.lat), lng: near(place.lng) }
    });
  }
  const areaToken = signAreaToken({ a: place.address, p: point, k: addressKeyOf(place.address) }, ctx.config.areaTokenSecret, {
    now: ctx.now.getTime()
  });
  log("booking_area_inside", { zip: place.zip || "", polygon: Boolean(ctx.config.serviceArea), source: place.source || "census" });
  return res.json({ inside: true, areaToken, address: place.address });
}
