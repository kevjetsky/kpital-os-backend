// What happens after a booking: the owner hears about it (a push notification
// to their Kpital OS devices and an email to their login address), and the
// customer gets a confirmation email when they gave one, with links to cancel
// or move the visit. When the customer cancels or moves it from those links,
// the owner hears about that too (and a moved visit gets a new confirmation).
//
// The customer email goes out only once BOOKING_EMAIL_FROM is set to a sender
// on a We-Fix-Consoles domain verified in Resend, so customers never get mail
// from "Kpital OS". The owner's booking emails use that sender too once it is
// set (Resend's onboarding@resend.dev sandbox only reaches the Resend account's
// own address), else the backend's RESEND_FROM_EMAIL. Customer SMS waits for sent.dm approval; its copy is logged.
// Nothing here can fail a booking.
//
// The messages themselves are built in ./notify; this file decides who gets what.
import { sendToAccount } from "../services/notificationService.js";
import { addOnsShort } from "./addOns.js";
import { customerEmail } from "./notify/customerEmail.js";
import { customerSms } from "./notify/customerSms.js";
import { maskPhone, whenLabel } from "./notify/format.js";
import { buildIcs } from "./notify/ics.js";
import { ownerCancelEmail, ownerEmail, ownerMovedEmail } from "./notify/ownerEmails.js";
import { reviewEmail } from "./notify/reviewEmail.js";
import { ownerAddress, ownerSender, sendResend, withRetry } from "./notify/send.js";

export { customerEmail } from "./notify/customerEmail.js";
export { customerSms } from "./notify/customerSms.js";
export { maskPhone, prettyPhone, whenLabel } from "./notify/format.js";
export { buildIcs } from "./notify/ics.js";
export { ownerCancelEmail, ownerEmail, ownerMovedEmail } from "./notify/ownerEmails.js";
export { reviewEmail } from "./notify/reviewEmail.js";
export { ownerSender } from "./notify/send.js";

// A push to the owner's devices: true when at least one device got it.
function pushOwner(config, message, label) {
  return sendToAccount(config.ownerAccountId, message)
    .then((sent) => sent.sent > 0)
    .catch((error) => {
      console.error(JSON.stringify({ event: "booking_notify_failed", label, error: String(error?.message || error) }));
      return false;
    });
}

async function emailOwner(config, mail, label) {
  const resend = Boolean(String(process.env.RESEND_API_KEY || "").trim());
  const to = await ownerAddress(config.ownerAccountId).catch(() => "");
  if (resend && to) {
    const from = ownerSender();
    return withRetry(label, () => sendResend({ from, to: [to], subject: mail.subject, text: mail.text, html: mail.html }));
  }
  console.log(JSON.stringify({ event: "booking_owner_email_logged", reason: resend ? "owner has no email" : "no RESEND_API_KEY", subject: mail.subject }));
  return "logged";
}

// The customer's confirmation (new or moved visit), with the calendar file.
async function emailCustomer(booking, config, links, { moved = false } = {}) {
  const resend = Boolean(String(process.env.RESEND_API_KEY || "").trim());
  const customerFrom = String(process.env.BOOKING_EMAIL_FROM || "").trim();
  const mail = customerEmail(booking, config, { ...links, moved });
  if (!(resend && customerFrom)) {
    console.log(JSON.stringify({ event: "booking_customer_email_logged", reason: "BOOKING_EMAIL_FROM not set", subject: mail.subject }));
    return "logged";
  }
  const ics = Buffer.from(buildIcs(booking, config)).toString("base64");
  return withRetry(moved ? "customer_moved_email" : "customer_email", () =>
    sendResend({
      from: customerFrom,
      to: [booking.email],
      subject: mail.subject,
      text: mail.text,
      html: mail.html,
      attachments: [{ filename: "we-fix-consoles.ics", content: ics }]
    })
  );
}

// Sends everything for one booking and says what happened. Never throws.
export async function notifyBooking(booking, config, { cancelUrl = "", changeUrl = "" } = {}) {
  const results = {};

  results.push = await pushOwner(
    config,
    {
      title: `New booking: ${whenLabel(booking.start)}`,
      body: `${booking.serviceLabel}${booking.addOns?.length ? ` + ${addOnsShort(booking.addOns)}` : ""} · ${booking.device} · ${booking.address}`,
      url: "/?section=appointments",
      tag: `booking-${booking.bookingId}`
    },
    "owner_push"
  );

  results.ownerEmail = await emailOwner(config, ownerEmail(booking, config), "owner_email");

  if (booking.email) results.customerEmail = await emailCustomer(booking, config, { cancelUrl, changeUrl });

  if (booking.smsConsent) {
    console.log(JSON.stringify({ event: "booking_customer_sms_logged", reason: "sent.dm not wired yet", to: maskPhone(booking.phone), body: customerSms(booking, config) }));
    results.sms = "logged";
  }
  return results;
}

// The customer cancelled from their email link: tell the owner the same two
// ways as a new booking. Never throws.
export async function notifyCancellation(booking, config, { calendarEvent = "deleted" } = {}) {
  const results = {};
  const handBack = calendarEvent === "delete_failed" ? " Remove the calendar event by hand." : "";
  results.push = await pushOwner(
    config,
    {
      title: `Cancelled: ${whenLabel(booking.start)}`,
      body: `${booking.name} cancelled ${booking.serviceLabel} · ${booking.address}.${handBack}`,
      url: "/?section=appointments",
      tag: `booking-${booking.bookingId}`
    },
    "owner_cancel_push"
  );

  results.ownerEmail = await emailOwner(config, ownerCancelEmail(booking, config, { calendarEvent }), "owner_cancel_email");
  return results;
}

// The customer moved their visit from their email link: the owner hears about
// it the same two ways, and the customer gets a new confirmation. Never throws.
export async function notifyChange(booking, config, { from, oldEvent = "deleted", cancelUrl = "", changeUrl = "" } = {}) {
  const results = {};
  const handBack = oldEvent === "delete_failed" ? " Remove the old calendar event by hand." : "";
  results.push = await pushOwner(
    config,
    {
      title: `Moved: ${whenLabel(booking.start)}`,
      body: `${booking.name} moved ${booking.serviceLabel} from ${whenLabel(from.start)}.${handBack}`,
      url: "/?section=appointments",
      tag: `booking-${booking.bookingId}`
    },
    "owner_change_push"
  );
  results.ownerEmail = await emailOwner(config, ownerMovedEmail(booking, config, { from, oldEvent }), "owner_change_email");
  if (booking.email) results.customerEmail = await emailCustomer(booking, config, { cancelUrl, changeUrl }, { moved: true });
  return results;
}

// The owner asks a customer for a Google review after the visit. Comes from
// the customer-facing sender, like their confirmation; replies go to the
// owner. "sent", "logged" (no sender set up) or false (Resend refused).
export async function sendReviewRequest(booking, config) {
  const mail = reviewEmail(booking, config);
  const from = String(process.env.BOOKING_EMAIL_FROM || "").trim();
  if (!String(process.env.RESEND_API_KEY || "").trim() || !from) {
    console.log(JSON.stringify({ event: "booking_review_email_logged", reason: "BOOKING_EMAIL_FROM not set", bookingId: booking.bookingId }));
    return "logged";
  }
  const replyTo = await ownerAddress(config.ownerAccountId).catch(() => "");
  const sent = await withRetry("review_email", () =>
    sendResend({ from, to: [booking.email], ...(replyTo ? { reply_to: replyTo } : {}), subject: mail.subject, text: mail.text, html: mail.html })
  );
  return sent === true ? "sent" : false;
}
