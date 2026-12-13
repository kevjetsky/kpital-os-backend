import { describe, expect, it } from "vitest";
import { buildIcs, customerEmail, customerSms, ownerSender } from "../booking/notify.js";

const config = { businessPhone: "+13466674364", emailSubjectPrefix: "" };
const booking = (extra = {}) => ({
  bookingId: "WFC-ABCDEF",
  service: "stick_drift",
  serviceLabel: "Stick drift repair",
  device: "PS5 controller",
  language: "en",
  start: new Date("2026-12-05T21:00:00Z"),
  end: new Date("2026-12-05T22:00:00Z"),
  address: "1350 Lee Ave, Pasadena, TX 77506",
  ...extra
});

describe("customer confirmation names", () => {
  it("uses Spanish service and device names for a Spanish booking", () => {
    const es = booking({ language: "es" });
    const mail = customerEmail(es, config, { cancelUrl: "https://we-fix-consoles.com/book/cancel#t=x" });
    expect(mail.text).toContain("Servicio: Reparación de joystick que se mueve solo (stick drift)");
    expect(mail.text).toContain("Equipo: Control de PS5");
    expect(mail.text).not.toContain("Stick drift repair");
    expect(mail.html).toContain("Control de PS5");
    expect(customerSms(es, config)).toContain("Servicio: Reparación de joystick que se mueve solo (stick drift)");
    const ics = buildIcs(es, config);
    expect(ics).toContain("SUMMARY:We-Fix-Consoles: Reparación de joystick que se mueve solo (stick drift)");
    expect(ics).toContain("Reserva WFC-ABCDEF");
  });

  it("keeps product names as they are in Spanish", () => {
    const mail = customerEmail(booking({ language: "es", service: "hdmi", serviceLabel: "HDMI port repair", device: "PS5 Slim" }), config);
    expect(mail.text).toContain("Servicio: Reparación de puerto HDMI");
    expect(mail.text).toContain("Equipo: PS5 Slim");
  });

  it("leaves an English booking in English", () => {
    const mail = customerEmail(booking(), config);
    expect(mail.text).toContain("Service: Stick drift repair");
    expect(mail.text).toContain("Device: PS5 controller");
    expect(buildIcs(booking(), config)).toContain("SUMMARY:We-Fix-Consoles: Stick drift repair");
  });
});

describe("customer confirmation look", () => {
  const cancelUrl = "https://we-fix-consoles.com/book/cancel#t=abc";

  it("makes the text button a web link when links can be signed (Gmail drops sms: links)", () => {
    const signed = { ...config, areaTokenSecret: "test-secret", apiUrl: "https://api.example.com" };
    const { html } = customerEmail(booking(), signed, { cancelUrl });
    expect(html).toMatch(/href="https:\/\/api\.example\.com\/api\/public\/booking\/text\?t=[\w.-]+"/);
    expect(html).not.toContain("sms:");
  });

  it("matches the website's booked screen, with calendar, text and cancel buttons", () => {
    const { html } = customerEmail(booking(), config, { cancelUrl });
    expect(html).toContain("You&#39;re booked!");
    expect(html).toContain("Saturday, December 5, 3:00 to 4:00 PM");
    expect(html).toContain("Stick drift repair · PS5 controller");
    expect(html).toContain("#135bec");
    expect(html).toContain("https://we-fix-consoles.com/apple-touch-icon.png");
    expect(html).toContain("https://calendar.google.com/calendar/render?action=TEMPLATE");
    expect(html).toContain(`sms:+13466674364?&amp;body=${encodeURIComponent("Hi! About my booking WFC-ABCDEF: ")}`);
    expect(html).toContain(`href="${cancelUrl}"`);
    expect(html).toContain("Cancel my visit");
  });

  it("is all Spanish for a Spanish booking", () => {
    const { html } = customerEmail(booking({ language: "es" }), config, { cancelUrl });
    expect(html).toContain('lang="es"');
    expect(html).toContain("¡Cita confirmada!");
    expect(html).toContain("sábado, 5 de diciembre, 3:00 a 4:00 PM");
    expect(html).toContain("Mensaje al (346) 667-4364");
    expect(html).toContain("Cancelar mi cita");
    expect(html).not.toContain("You&#39;re booked");
  });

  it("escapes what the customer typed and leaves out the cancel button without a link", () => {
    const { html } = customerEmail(booking({ address: '1 <b>Main</b> St "A"' }), config);
    expect(html).toContain("1 &lt;b&gt;Main&lt;/b&gt; St &quot;A&quot;");
    expect(html).not.toContain("<b>Main</b>");
    expect(html).not.toContain("Cancel my visit");
  });
});

describe("owner email sender", () => {
  it("uses the We-Fix-Consoles sender once it is set", () => {
    expect(ownerSender({ BOOKING_EMAIL_FROM: "We-Fix-Consoles <booking@we-fix-consoles.com>", RESEND_FROM_EMAIL: "Kpital OS <onboarding@resend.dev>" })).toBe(
      "We-Fix-Consoles <booking@we-fix-consoles.com>"
    );
  });

  it("falls back to the backend sender, then the Resend sandbox", () => {
    expect(ownerSender({ BOOKING_EMAIL_FROM: " ", RESEND_FROM_EMAIL: "Kpital OS <noreply@kpitaltech.com>" })).toBe("Kpital OS <noreply@kpitaltech.com>");
    expect(ownerSender({})).toBe("Kpital OS <onboarding@resend.dev>");
  });
});
