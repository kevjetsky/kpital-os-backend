import bcrypt from "bcryptjs";
import { Settings } from "../../models/Settings.js";
import { getMainSettings, normalizeEmail, asyncHandler } from "../../utils.js";
import { issueVerificationCode } from "../verificationCode.js";
import { emailMatches } from "../responses.js";

export const setup = asyncHandler(async (req, res) => {
  const { email, password } = req.body ?? {};
  const existing = await getMainSettings();

  if (!existing) {
    const passwordHash = await bcrypt.hash(String(password), 10);
    const settings = await Settings.create({
      key: "main",
      passwordHash,
      email: normalizeEmail(email)
    });
    await issueVerificationCode(settings);
    return res.status(201).json({ ok: true, requiresVerification: true });
  }

  const passwordValid = await bcrypt.compare(String(password || ""), existing.passwordHash);

  // Legacy document without an email: attach one, keeping the existing
  // password. Requires that password so a stranger can't claim the account.
  if (!existing.email) {
    if (!passwordValid) {
      return res.status(401).json({ message: "Invalid password." });
    }
    existing.email = normalizeEmail(email);
    existing.emailVerified = false;
    await issueVerificationCode(existing);
    return res.status(200).json({ ok: true, requiresVerification: true });
  }

  // Unverified account retrying setup (e.g. the first email failed to send):
  // same credentials get a fresh code instead of a conflict.
  if (!existing.emailVerified && emailMatches(existing, email) && passwordValid) {
    await issueVerificationCode(existing);
    return res.status(200).json({ ok: true, requiresVerification: true });
  }

  return res.status(409).json({ message: "Account already set up." });
});
