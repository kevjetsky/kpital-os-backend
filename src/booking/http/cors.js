// CORS for the public booking API: the website origins only, no cookies.
import { loadBookingConfig } from "../config.js";

export function allowedOrigin(origin, config) {
  const normalized = String(origin || "").replace(/\/+$/, "");
  if (config.allowedOrigins.includes(normalized)) return true;
  try {
    const url = new URL(normalized);
    return url.protocol === "https:" && config.allowedOriginSuffixes.some((suffix) => url.hostname.endsWith(suffix));
  } catch {
    return false;
  }
}

// Loads the booking config onto the request, then answers or refuses the origin.
export function bookingCors(req, res, next) {
  const config = loadBookingConfig();
  req.bookingConfig = config;
  res.set("Cache-Control", "no-store");
  res.set("X-Robots-Tag", "noindex");
  const origin = req.headers.origin;
  if (origin) {
    if (!allowedOrigin(origin, config)) return res.status(403).json({ error: "origin_not_allowed" });
    res.set("Access-Control-Allow-Origin", origin);
    res.set("Vary", "Origin");
  }
  if (req.method === "OPTIONS") {
    res.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type, Idempotency-Key");
    res.set("Access-Control-Max-Age", "600");
    return res.status(204).end();
  }
  return next();
}
