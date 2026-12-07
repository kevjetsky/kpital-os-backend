import { normalizeEmail } from "../utils.js";

export function emailMatches(settings, email) {
  return settings.email && settings.email === normalizeEmail(email);
}

export function authResponse(req, token) {
  // Browser sessions use the HttpOnly cookie. Non-browser clients such as the
  // MCP worker have no Origin header and receive the bearer token explicitly.
  return req.headers.origin ? { ok: true } : { ok: true, token };
}
