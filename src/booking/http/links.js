// The customer's own links in their confirmation email: cancel the visit, or
// move it to another time. Both open on the site the customer booked on (the
// live site, or a preview while testing) and carry the same signed token in
// the URL fragment.
import { addMinutes } from "../../slotFinder/time.js";
import { signCancelToken, signTextToken } from "../area.js";
import { allowedOrigin } from "./cors.js";

// The links keep opening (to say the visit is over) this long after it.
const LINK_DAYS_AFTER = 14;

export function customerLinks(req, ctx, bookingId, end) {
  const origin = String(req.headers.origin || "").replace(/\/+$/, "");
  const site = origin && allowedOrigin(origin, ctx.config) ? origin : ctx.config.siteUrl;
  const token = signCancelToken(bookingId, ctx.config.areaTokenSecret, { expiresAt: addMinutes(end, LINK_DAYS_AFTER * 24 * 60) });
  return { cancelUrl: `${site}/book/cancel#t=${token}`, changeUrl: `${site}/book/change#t=${token}` };
}

// The web link behind a "Text …" button ("owner": the owner's "we got your
// appointment"; "onmyway": the owner's "I'm on my way"; "us": the customer
// texts the business). Gmail and chat apps drop sms: links, so the button
// opens GET /text, which hands the text to Messages. Empty when links can't
// be signed (a test copy without the secret) or the visit is long over.
export function textLinkUrl(booking, config, kind, now = new Date()) {
  if (!config.areaTokenSecret || !config.apiUrl) return "";
  const expiresAt = addMinutes(new Date(booking.end), LINK_DAYS_AFTER * 24 * 60);
  if (!(expiresAt > now)) return "";
  const token = signTextToken(booking.bookingId, kind, config.areaTokenSecret, { expiresAt });
  return `${config.apiUrl}/api/public/booking/text?t=${token}`;
}
