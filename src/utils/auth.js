import jwt from "jsonwebtoken";
import { AUTH_COOKIE_NAME, COOKIE_MAX_AGE_MS } from "../constants.js";

export function getBearerToken(req) {
  const header = req.headers.authorization || "";
  if (!header.toLowerCase().startsWith("bearer ")) {
    return null;
  }

  const token = header.slice(7).trim();
  return token || null;
}

// The token carries the account it belongs to; requireAuth turns that into
// req.accountId, which every query scopes on. Tokens issued before tenancy have
// no accountId and are rejected, forcing a re-login. `se` is the account's
// session number, so ending sessions can invalidate it.
export function issueAuthToken(accountId, sessionEpoch = 0) {
  if (!accountId) throw new Error("issueAuthToken requires an accountId.");
  return jwt.sign({ role: "owner", accountId: String(accountId), se: sessionEpoch || 0 }, process.env.JWT_SECRET, {
    expiresIn: "7d"
  });
}

export function getAuthCookieOptions() {
  const sameSite = String(process.env.COOKIE_SAME_SITE || "lax").toLowerCase();
  const cookieSameSite = ["strict", "lax", "none"].includes(sameSite) ? sameSite : "lax";

  const secureFromEnv = process.env.COOKIE_SECURE;
  const secure =
    secureFromEnv === undefined
      ? process.env.NODE_ENV === "production"
      : String(secureFromEnv).toLowerCase() === "true";

  const options = {
    httpOnly: true,
    sameSite: cookieSameSite,
    secure
  };

  // When the API and the app live on sibling subdomains (e.g. api.kpitaltech.com
  // and os.kpitaltech.com), scope the cookie to the shared parent domain so it is
  // first-party for the whole site. Leave COOKIE_DOMAIN unset for a host-only
  // cookie (single-host or same-origin-proxy setups).
  const domain = String(process.env.COOKIE_DOMAIN || "").trim();
  if (domain) {
    options.domain = domain;
  }

  return options;
}

export function setAuthCookie(res, token) {
  res.cookie(AUTH_COOKIE_NAME, token, {
    ...getAuthCookieOptions(),
    maxAge: COOKIE_MAX_AGE_MS
  });
}

// Login email, normalized. Addresses are matched case-insensitively so
// "Kevin@x.com" and "kevin@x.com" cannot become two separate accounts.
export function normalizeEmail(email) {
  return String(email || "").trim().toLowerCase();
}
