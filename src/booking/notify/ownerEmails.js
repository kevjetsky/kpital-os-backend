// The emails the owner gets: a new booking, and a customer cancelling one.
import { escapeHtml, mapsLink, prettyPhone, whenLabel } from "./format.js";

export function ownerEmail(booking, config) {
  const when = whenLabel(booking.start);
  const subject = `${config.emailSubjectPrefix}New booking: ${when} - ${booking.serviceLabel}`;
  const lines = [
    `When: ${when}`,
    `Service: ${booking.serviceLabel}`,
    ...(booking.issue ? [`What's wrong: ${booking.issue}`] : []),
    `Device: ${booking.device}`,
    `Customer: ${booking.name}`,
    `Phone: ${prettyPhone(booking.phone)} (tel:${booking.phone})`,
    `Address: ${booking.address}`,
    `Map: ${mapsLink(booking.address)}`,
    booking.email ? `Email: ${booking.email}` : null,
    `Notes: ${booking.notes || "none"}`,
    `Lead source: ${booking.leadSource}`,
    `SMS consent: ${booking.smsConsent ? "yes" : "no"}`,
    booking.calendarLink ? `Calendar: ${booking.calendarLink}` : null,
    `Booking ID: ${booking.bookingId}`
  ].filter(Boolean);
  const row = (label, value) => `<tr><td style="padding:4px 12px 4px 0;color:#4c669a">${label}</td><td style="padding:4px 0">${value}</td></tr>`;
  const html = `<div style="font-family:system-ui,sans-serif;font-size:15px;color:#0d121b">
<p style="font-size:17px;margin:0 0 12px"><strong>${escapeHtml(when)}</strong> - ${escapeHtml(booking.serviceLabel)}</p>
<table style="border-collapse:collapse">
${row("Device", escapeHtml(booking.device))}
${row("Customer", escapeHtml(booking.name))}
${row("Phone", `<a href="tel:${escapeHtml(booking.phone)}">${escapeHtml(prettyPhone(booking.phone))}</a>`)}
${row("Address", `<a href="${escapeHtml(mapsLink(booking.address))}">${escapeHtml(booking.address)}</a>`)}
${booking.issue ? row("What's wrong", escapeHtml(booking.issue)) : ""}
${booking.email ? row("Email", escapeHtml(booking.email)) : ""}
${row("Notes", escapeHtml(booking.notes || "none"))}
${row("Lead source", escapeHtml(booking.leadSource))}
${row("SMS consent", booking.smsConsent ? "yes" : "no")}
${booking.calendarLink ? row("Calendar", `<a href="${escapeHtml(booking.calendarLink)}">Open event</a>`) : ""}
${row("Booking ID", escapeHtml(booking.bookingId))}
</table></div>`;
  return { subject, text: lines.join("\n"), html };
}

export function ownerCancelEmail(booking, config, { calendarEvent }) {
  const when = whenLabel(booking.start);
  const subject = `${config.emailSubjectPrefix}Cancelled by customer: ${when} - ${booking.serviceLabel}`;
  const lines = [
    `${booking.name} cancelled their visit from the link in their confirmation email.`,
    "",
    `When: ${when}`,
    `Service: ${booking.serviceLabel}`,
    `Device: ${booking.device}`,
    `Phone: ${prettyPhone(booking.phone)}`,
    `Address: ${booking.address}`,
    `Booking ID: ${booking.bookingId}`,
    "",
    calendarEvent === "delete_failed"
      ? "The Google Calendar event could NOT be removed. Delete it by hand."
      : "The Google Calendar event was removed and the time is open again."
  ];
  const text = lines.join("\n");
  return { subject, text, html: `<pre style="font-family:system-ui,sans-serif;font-size:15px;white-space:pre-wrap">${escapeHtml(text)}</pre>` };
}
