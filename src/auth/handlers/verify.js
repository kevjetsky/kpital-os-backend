import { issueAuthToken, setAuthCookie, findAccountByEmail, asyncHandler } from "../../utils.js";
import { checkPendingCode, clearPendingCode, issueVerificationCode } from "../verificationCode.js";
import { authResponse } from "../responses.js";

export const verifyEmail = asyncHandler(async (req, res) => {
  const { email, code } = req.body ?? {};

  const settings = await findAccountByEmail(email);
  if (!settings) {
    return res.status(401).json({ message: "Invalid verification request." });
  }

  if (settings.emailVerified) {
    return res.status(400).json({ message: "Email is already verified. Please log in." });
  }

  const codeError = await checkPendingCode(settings, code, "email");
  if (codeError) {
    return res.status(codeError.status).json({ message: codeError.message });
  }

  settings.emailVerified = true;
  clearPendingCode(settings);
  await settings.save();

  const token = issueAuthToken(settings._id, settings.sessionEpoch);
  setAuthCookie(res, token);
  return res.json(authResponse(req, token));
});

export const resendCode = asyncHandler(async (req, res) => {
  const { email } = req.body ?? {};

  const settings = await findAccountByEmail(email);
  if (!settings) {
    return res.status(401).json({ message: "Invalid verification request." });
  }

  if (settings.emailVerified) {
    return res.status(400).json({ message: "Email is already verified. Please log in." });
  }

  if (!(await issueVerificationCode(settings))) {
    return res.status(429).json({ message: "Too many codes requested. Use the last code we sent, or try again in an hour." });
  }
  return res.json({ ok: true, requiresVerification: true });
});
