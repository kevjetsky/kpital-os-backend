import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import { sendVerificationEmail, sendPasswordResetEmail } from "../services/emailService.js";

const VERIFICATION_CODE_TTL_MS = 10 * 60 * 1000;
const MAX_VERIFICATION_ATTEMPTS = 5;

export async function issueVerificationCode(settings, purpose = "email") {
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
  settings.verificationCodeHash = await bcrypt.hash(code, 10);
  settings.verificationCodeExpiresAt = new Date(Date.now() + VERIFICATION_CODE_TTL_MS);
  settings.verificationAttempts = 0;
  settings.verificationPurpose = purpose;
  await settings.save();
  if (purpose === "reset") {
    await sendPasswordResetEmail(settings.email, code);
  } else {
    await sendVerificationEmail(settings.email, code);
  }
}

// Checks the pending code for the given purpose. Returns an error response
// descriptor or null when the code is valid; the caller clears the code.
export async function checkPendingCode(settings, code, purpose) {
  const expired =
    settings.verificationPurpose !== purpose ||
    !settings.verificationCodeHash ||
    !settings.verificationCodeExpiresAt ||
    settings.verificationCodeExpiresAt.getTime() < Date.now();
  if (expired) {
    return { status: 410, message: "Code expired. Request a new one." };
  }

  if (settings.verificationAttempts >= MAX_VERIFICATION_ATTEMPTS) {
    return { status: 429, message: "Too many attempts. Request a new code." };
  }

  const codeValid = await bcrypt.compare(String(code || ""), settings.verificationCodeHash);
  if (!codeValid) {
    settings.verificationAttempts += 1;
    await settings.save();
    return { status: 401, message: "Incorrect code." };
  }

  return null;
}

export function clearPendingCode(settings) {
  settings.verificationCodeHash = "";
  settings.verificationCodeExpiresAt = null;
  settings.verificationAttempts = 0;
  settings.verificationPurpose = "";
}
