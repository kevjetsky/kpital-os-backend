// GET /status: on/off and which parts are live.
import { isPushConfigured } from "../../services/notificationService.js";
import { calendarConfigured, routesConfigured } from "../config.js";
import { SERVICE_ZIPS } from "../zips.js";

export async function status(req, res) {
  const config = req.bookingConfig;
  res.json({
    enabled: config.enabled,
    modes: {
      calendar: calendarConfigured() ? "google" : "off",
      drive: config.driveEstimate ? "estimate" : routesConfigured() ? "google" : "off",
      geocode: "census",
      push: isPushConfigured() ? "on" : "off",
      email: String(process.env.RESEND_API_KEY || "").trim() ? "resend" : "log",
      customerEmail: String(process.env.BOOKING_EMAIL_FROM || "").trim() ? "resend" : "log",
      sms: "log",
      turnstile: config.turnstileSecret ? "on" : "off",
      serviceArea: [SERVICE_ZIPS.in.size > 0 ? "zips" : "drive", config.serviceArea ? "polygon" : null].filter(Boolean).join("+")
    }
  });
}
