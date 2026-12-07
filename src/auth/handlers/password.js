import bcrypt from "bcryptjs";
import { issueAuthToken, setAuthCookie, findAccountByEmail, asyncHandler } from "../../utils.js";
import { rememberSessionEpoch } from "../../middleware/auth.js";
import { checkPendingCode, clearPendingCode, issueVerificationCode } from "../verificationCode.js";
import { authResponse } from "../responses.js";

export const forgotPassword = asyncHandler(async (req, res) => {
  const { email } = req.body ?? {};

  const settings = await findAccountByEmail(email);
  if (!settings) {
    return res.json({ ok: true, requiresReset: true });
  }

  await issueVerificationCode(settings, "reset");
  return res.json({ ok: true, requiresReset: true });
});

export const resetPassword = asyncHandler(async (req, res) => {
  const { email, code, newPassword } = req.body ?? {};

  const settings = await findAccountByEmail(email);
  if (!settings) {
    return res.status(401).json({ message: "Invalid request." });
  }

  const codeError = await checkPendingCode(settings, code, "reset");
  if (codeError) {
    return res.status(codeError.status).json({ message: codeError.message });
  }

  settings.passwordHash = await bcrypt.hash(String(newPassword), 10);
  // Receiving the reset code proves ownership of the address.
  settings.emailVerified = true;
  // A new password ends every other session (and the MCP server's token).
  settings.sessionEpoch = (settings.sessionEpoch || 0) + 1;
  clearPendingCode(settings);
  await settings.save();
  rememberSessionEpoch(settings._id, settings.sessionEpoch);

  const token = issueAuthToken(settings._id, settings.sessionEpoch);
  setAuthCookie(res, token);
  return res.json(authResponse(req, token));
});
