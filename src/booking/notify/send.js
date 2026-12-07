// Sending mail through Resend, with one retry, and who the owner's mail is from and to.
import { Settings } from "../../models/Settings.js";

const RESEND_URL = "https://api.resend.com/emails";

// Who the owner's booking emails come from (see the note at the top of booking/notify.js).
export function ownerSender(env = process.env) {
  return String(env.BOOKING_EMAIL_FROM || "").trim() || String(env.RESEND_FROM_EMAIL || "").trim() || "Kpital OS <onboarding@resend.dev>";
}

export async function sendResend(payload) {
  const response = await fetch(RESEND_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  if (!response.ok) throw Object.assign(new Error(`Resend answered ${response.status}`), { status: response.status });
  return true;
}

// A refusal (4xx, e.g. Resend's test sender writing to another address) is not
// retried; it would only be refused again. Network errors, 429 and 5xx are.
const retryable = (error) => !(error?.status >= 400 && error.status < 500 && error.status !== 429);

export async function withRetry(label, fn) {
  try {
    return await fn();
  } catch (first) {
    if (!retryable(first)) {
      console.error(JSON.stringify({ event: "booking_notify_failed", label, error: String(first?.message || first) }));
      return false;
    }
    console.warn(JSON.stringify({ event: "booking_notify_retry", label, error: String(first?.message || first) }));
    try {
      return await fn();
    } catch (second) {
      console.error(JSON.stringify({ event: "booking_notify_failed", label, error: String(second?.message || second) }));
      return false;
    }
  }
}

export async function ownerAddress(accountId) {
  const account = await Settings.findById(accountId).select("email").lean();
  return String(account?.email || "").trim();
}
