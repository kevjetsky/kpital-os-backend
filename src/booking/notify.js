// What happens after a booking: the owner hears about it (a push notification
// to their Kpital OS devices and an email to their login address), and the
// customer gets a confirmation email when they gave one, with a link to cancel.
// When the customer cancels from that link, the owner hears about that too.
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
import { customerEmail } from "./notify/customerEmail.js";
import { customerSms } from "./notify/customerSms.js";
import { maskPhone, whenLabel } from "./notify/format.js";
import { buildIcs } from "./notify/ics.js";
import { ownerCancelEmail, ownerEmail } from "./notify/ownerEmails.js";
import { ownerAddress, ownerSender, sendResend, withRetry } from "./notify/send.js";

export { customerEmail } from "./notify/customerEmail.js";
export { customerSms } from "./notify/customerSms.js";
export { maskPhone, prettyPhone, whenLabel } from "./notify/format.js";
export { buildIcs } from "./notify/ics.js";
export { ownerCancelEmail, ownerEmail } from "./notify/ownerEmails.js";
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

// Sends everything for one booking and says what happened. Never throws.
export async function notifyBooking(booking, config, { cancelUrl = "" } = {}) {
  const results = {};
  const resend = Boolean(String(process.env.RESEND_API_KEY || "").trim());

  results.push = await pushOwner(
    config,
    {
      title: `New booking: ${whenLabel(booking.start)}`,
      body: `${booking.serviceLabel} · ${booking.device} · ${booking.address}`,
      url: "/",
      tag: `booking-${booking.bookingId}`
    },
    "owner_push"
  );

  const owner = ownerEmail(booking, config);
  const to = await ownerAddress(config.ownerAccountId).catch(() => "");
  if (resend && to) {
    const from = ownerSender();
    results.ownerEmail = await withRetry("owner_email", () => sendResend({ from, to: [to], subject: owner.subject, text: owner.text, html: owner.html }));
  } else {
    console.log(JSON.stringify({ event: "booking_owner_email_logged", reason: resend ? "owner has no email" : "no RESEND_API_KEY", subject: owner.subject }));
    results.ownerEmail = "logged";
  }

  const customerFrom = String(process.env.BOOKING_EMAIL_FROM || "").trim();
  if (booking.email) {
    const mail = customerEmail(booking, config, { cancelUrl });
    if (resend && customerFrom) {
      const ics = Buffer.from(buildIcs(booking, config)).toString("base64");
      results.customerEmail = await withRetry("customer_email", () =>
        sendResend({
          from: customerFrom,
          to: [booking.email],
          subject: mail.subject,
          text: mail.text,
          html: mail.html,
          attachments: [{ filename: "we-fix-consoles.ics", content: ics }]
        })
      );
    } else {
      console.log(JSON.stringify({ event: "booking_customer_email_logged", reason: "BOOKING_EMAIL_FROM not set", subject: mail.subject }));
      results.customerEmail = "logged";
    }
  }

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
      url: "/",
      tag: `booking-${booking.bookingId}`
    },
    "owner_cancel_push"
  );

  const mail = ownerCancelEmail(booking, config, { calendarEvent });
  const to = await ownerAddress(config.ownerAccountId).catch(() => "");
  if (String(process.env.RESEND_API_KEY || "").trim() && to) {
    const from = ownerSender();
    results.ownerEmail = await withRetry("owner_cancel_email", () => sendResend({ from, to: [to], subject: mail.subject, text: mail.text, html: mail.html }));
  } else {
    console.log(JSON.stringify({ event: "booking_owner_email_logged", subject: mail.subject }));
    results.ownerEmail = "logged";
  }
  return results;
}
