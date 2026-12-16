import bcrypt from "bcryptjs";
import { Settings } from "../../models/Settings.js";
import {
  issueAuthToken,
  setAuthCookie,
  getAuthCookieOptions,
  findAccountByEmail,
  asyncHandler
} from "../../utils.js";
import { AUTH_COOKIE_NAME } from "../../constants.js";
import { rememberSessionEpoch } from "../../middleware/auth.js";
import { issueVerificationCode } from "../verificationCode.js";
import { authResponse } from "../responses.js";

// Compared against when no account matches the submitted email, so a wrong
// email costs the same bcrypt work as a wrong password and the response time
// does not reveal which addresses are registered.
const NO_ACCOUNT_HASH = bcrypt.hashSync("no-account-placeholder", 10);

export const login = asyncHandler(async (req, res) => {
  const { email, password } = req.body ?? {};

  const settings = await findAccountByEmail(email);
  // Hash a throwaway value when no account matches so a wrong email and a wrong
  // password take the same time, and neither reveals which one was wrong.
  const passwordValid = settings
    ? await bcrypt.compare(String(password || ""), settings.passwordHash)
    : await bcrypt.compare(String(password || ""), NO_ACCOUNT_HASH);

  if (!settings || !passwordValid) {
    return res.status(401).json({ message: "Invalid email or password." });
  }

  if (!settings.emailVerified) {
    await issueVerificationCode(settings);
    return res.json({ ok: true, requiresVerification: true });
  }

  const token = issueAuthToken(settings._id, settings.sessionEpoch);
  setAuthCookie(res, token);
  return res.json(authResponse(req, token));
});

export const logout = (_req, res) => {
  res.clearCookie(AUTH_COOKIE_NAME, getAuthCookieOptions());
  res.json({ ok: true });
};

// POST /api/auth/logout-all: ends every session of this account, this one
// included, along with the token the MCP server uses (it needs a new one).
export const logoutAll = asyncHandler(async (req, res) => {
  const account = await Settings.findByIdAndUpdate(req.accountId, { $inc: { sessionEpoch: 1 } }, { returnDocument: "after" })
    .select("sessionEpoch")
    .lean();
  if (account) rememberSessionEpoch(req.accountId, account.sessionEpoch);
  res.clearCookie(AUTH_COOKIE_NAME, getAuthCookieOptions());
  return res.json({ ok: true });
});
