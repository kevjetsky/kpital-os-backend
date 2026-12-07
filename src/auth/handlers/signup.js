import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import { Settings } from "../../models/Settings.js";
import { findAccountByEmail, normalizeEmail, asyncHandler } from "../../utils.js";
import { issueVerificationCode } from "../verificationCode.js";

// POST /api/auth/signup — provision an additional business account.
//
// Gated by SIGNUP_INVITE_CODE: this app holds real financial records, so it is
// not open registration. With no code configured the route stays closed rather
// than defaulting to open, so a missing env var can never silently expose it.
export const signup = asyncHandler(async (req, res) => {
  const { email, password, inviteCode } = req.body ?? {};

  const expected = String(process.env.SIGNUP_INVITE_CODE || "");
  if (!expected) {
    return res.status(403).json({ message: "Account creation is disabled." });
  }

  // Constant-time compare so the code cannot be recovered byte-by-byte from
  // response timings.
  const supplied = String(inviteCode || "");
  const expectedBuf = Buffer.from(expected);
  const suppliedBuf = Buffer.from(supplied);
  const codeValid =
    expectedBuf.length === suppliedBuf.length && crypto.timingSafeEqual(expectedBuf, suppliedBuf);
  if (!codeValid) {
    return res.status(403).json({ message: "Invalid invite code." });
  }

  const normalized = normalizeEmail(email);
  const existing = await findAccountByEmail(normalized);
  if (existing) {
    return res.status(409).json({ message: "An account with this email already exists." });
  }

  const passwordHash = await bcrypt.hash(String(password), 10);
  let settings;
  try {
    settings = await Settings.create({ passwordHash, email: normalized });
  } catch (error) {
    // Unique index on email: two simultaneous signups for the same address.
    if (error?.code === 11000) {
      return res.status(409).json({ message: "An account with this email already exists." });
    }
    throw error;
  }

  // A new account starts empty and isolated — no data is copied from any other
  // account, and every query is scoped by its accountId.
  //
  // The account is already persisted, so a failed send must not surface as an
  // error: the caller would retry and hit "email already exists" forever, locked
  // out of an account they just created. Report it and let them request a new
  // code instead.
  try {
    await issueVerificationCode(settings);
  } catch (error) {
    console.error("Signup verification email failed:", error?.message || error);
    return res.status(201).json({
      ok: true,
      requiresVerification: true,
      emailSent: false,
      message: "Account created, but the verification email could not be sent. Request a new code."
    });
  }

  return res.status(201).json({ ok: true, requiresVerification: true, emailSent: true });
});
