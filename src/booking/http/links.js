// The customer's own links in their confirmation email: cancel the visit, or
// move it to another time. Both open on the site the customer booked on (the
// live site, or a preview while testing) and carry the same signed token in
// the URL fragment.
import { addMinutes } from "../../slotFinder/time.js";
import { signCancelToken } from "../area.js";
import { allowedOrigin } from "./cors.js";

// The links keep opening (to say the visit is over) this long after it.
const LINK_DAYS_AFTER = 14;

export function customerLinks(req, ctx, bookingId, end) {
  const origin = String(req.headers.origin || "").replace(/\/+$/, "");
  const site = origin && allowedOrigin(origin, ctx.config) ? origin : ctx.config.siteUrl;
  const token = signCancelToken(bookingId, ctx.config.areaTokenSecret, { expiresAt: addMinutes(end, LINK_DAYS_AFTER * 24 * 60) });
  return { cancelUrl: `${site}/book/cancel#t=${token}`, changeUrl: `${site}/book/change#t=${token}` };
}
