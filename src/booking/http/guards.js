// What every booking request must get past: Turnstile, the per-address rate
// limit and a valid area token.
import { verifyAreaToken } from "../area.js";
import { countRequest } from "../store.js";
import { HttpError, log } from "./errors.js";

export async function verifyTurnstile(token, ip, config) {
  if (!config.turnstileSecret) {
    // In production a missing secret is a mistake, not a choice: refuse rather
    // than let every bot through. A test copy that really runs without
    // Turnstile says so with BOOKING_TURNSTILE_OPTIONAL=true.
    if (process.env.NODE_ENV === "production" && String(process.env.BOOKING_TURNSTILE_OPTIONAL || "").toLowerCase() !== "true") {
      log("booking_turnstile_refused", { reason: "BOOKING_TURNSTILE_SECRET not set" });
      return false;
    }
    log("booking_turnstile_skipped", { reason: "BOOKING_TURNSTILE_SECRET not set" });
    return true;
  }
  if (typeof token !== "string" || !token || token.length > 4096) return false;
  const body = new URLSearchParams({ secret: config.turnstileSecret, response: token });
  if (ip) body.set("remoteip", ip);
  try {
    const response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body });
    const data = await response.json();
    return Boolean(data?.success);
  } catch {
    return false;
  }
}

export async function requireTurnstile(token, ctx) {
  if (!(await verifyTurnstile(token, ctx.ip, ctx.config))) throw new HttpError(403, "turnstile_failed");
}

// With peek, refuses only when the limit is already used up and counts nothing.
export async function rateLimit(ctx, bucket, { peek = false } = {}) {
  const rule = ctx.config.rates[bucket];
  const result = await countRequest({ bucket, subject: ctx.ip || "unknown", limit: rule.limit, windowSec: rule.windowSec, peek }, ctx.now);
  if (!result.ok) {
    log("booking_rejected", { route: bucket, reason: "rate_limit" });
    throw new HttpError(429, "rate_limited", { retryAfterSec: result.retryAfterSec });
  }
}

export function requireArea(ctx, token) {
  const area = verifyAreaToken(token, ctx.config.areaTokenSecret, { now: ctx.now.getTime() });
  if (!area) throw new HttpError(401, "area_token_invalid");
  return area;
}
