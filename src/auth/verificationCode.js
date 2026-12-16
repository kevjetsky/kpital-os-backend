import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import { sendVerificationEmail, sendPasswordResetEmail } from "../services/emailService.js";

const VERIFICATION_CODE_TTL_MS = 10 * 60 * 1000;
const MAX_VERIFICATION_ATTEMPTS = 5;

// Each new code resets its own 5 tries, so on their own the tries would renew
// with every "send me a code". These hold across codes, per account: at most
// this many wrong codes and this many codes sent in an hour. A six-digit code
// then takes years of guessing instead of weeks.
const GUARD_WINDOW_MS = 60 * 60 * 1000;
export const MAX_CODE_FAILURES_PER_HOUR = 10;
export const MAX_CODES_PER_HOUR = 5;

// How many this hour, given the count and when the hour started.
function inWindow(count, since, now) {
  return since && now - new Date(since).getTime() < GUARD_WINDOW_MS ? count || 0 : 0;
}

/**
 * Sends a fresh code. Returns false, and sends nothing, when this account has
 * already been sent MAX_CODES_PER_HOUR codes this hour (the last one still works).
 */
export async function issueVerificationCode(settings, purpose = "email", { now = Date.now() } = {}) {
  const issued = inWindow(settings.codeGuard?.issued, settings.codeGuard?.issuedSince, now);
  if (issued >= MAX_CODES_PER_HOUR) return false;
  settings.set("codeGuard.issued", issued + 1);
  if (issued === 0) settings.set("codeGuard.issuedSince", new Date(now));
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
  return true;
}

// Checks the pending code for the given purpose. Returns an error response
// descriptor or null when the code is valid; the caller clears the code.
export async function checkPendingCode(settings, code, purpose, { now = Date.now() } = {}) {
  const failures = inWindow(settings.codeGuard?.failures, settings.codeGuard?.failuresSince, now);
  if (failures >= MAX_CODE_FAILURES_PER_HOUR) {
    return { status: 429, message: "Too many incorrect codes. Try again in an hour." };
  }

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
    settings.set("codeGuard.failures", failures + 1);
    if (failures === 0) settings.set("codeGuard.failuresSince", new Date(now));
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
  settings.set("codeGuard.failures", 0);
  settings.set("codeGuard.failuresSince", null);
}
