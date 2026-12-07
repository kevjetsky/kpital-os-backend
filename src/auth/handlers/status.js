import { getBearerToken, getMainSettings, countAccounts, asyncHandler } from "../../utils.js";
import { AUTH_COOKIE_NAME } from "../../constants.js";
import { verifySession } from "../../middleware/auth.js";

export const status = asyncHandler(async (req, res) => {
  // With multiple accounts, status can no longer describe "the" account: it only
  // reports whether this deployment has been initialised, plus whether the
  // caller's own token is still valid.
  const total = await countAccounts();
  const bootstrap = await getMainSettings();
  // Legacy documents predate email auth; setup attaches an email to them.
  const legacy = Boolean(total === 1 && bootstrap && !bootstrap.email);
  const requiresSetup = total === 0 || legacy;

  if (requiresSetup) {
    return res.json({ requiresSetup: true, legacy, authenticated: false });
  }

  const token = getBearerToken(req) || req.cookies[AUTH_COOKIE_NAME];
  if (!token) {
    return res.json({ requiresSetup: false, legacy: false, authenticated: false });
  }

  const { error } = await verifySession(token);
  return res.json({ requiresSetup: false, legacy: false, authenticated: !error });
});
