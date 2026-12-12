// The owner's view of online bookings (signed in to Kpital OS):
//   GET  /api/bookings                      recent bookings, newest first
//   GET  /api/bookings/turned-away          addresses turned away, by ZIP
//   POST /api/bookings/:bookingId/cancel    cancel one: removes its Google
//                                           Calendar event and frees the time
// Only the business whose calendar takes the bookings (GOOGLE_CALENDAR_ACCOUNT_ID).
import { Router } from "express";
import { requireAuth } from "../middleware/auth.js";
import { cancelBooking } from "../booking/cancel.js";
import { Booking } from "../booking/models.js";
import { turnedAwaySummary } from "../booking/turnedAway.js";

const router = Router();
router.use(requireAuth);

router.use((req, res, next) => {
  const owner = String(process.env.GOOGLE_CALENDAR_ACCOUNT_ID || "").trim();
  if (!owner || owner !== String(req.accountId)) {
    return res.status(403).json({ message: "Online booking is not available on this account." });
  }
  return next();
});

router.get("/", async (req, res, next) => {
  try {
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 100));
    const bookings = await Booking.find({ accountId: req.accountId }).sort({ start: -1 }).limit(limit).lean();
    res.set("Cache-Control", "no-store");
    res.json(bookings);
  } catch (error) {
    next(error);
  }
});

// GET /api/bookings/turned-away?days=90 — addresses the booking page turned
// away (outside the area, or not found), by ZIP code and on the map. days=0: all.
router.get("/turned-away", async (req, res, next) => {
  try {
    const raw = Number(req.query.days);
    const days = Number.isFinite(raw) ? Math.min(3650, Math.max(0, Math.round(raw))) : 90;
    res.set("Cache-Control", "no-store");
    res.json(await turnedAwaySummary(req.accountId, { days }));
  } catch (error) {
    next(error);
  }
});

router.post("/:bookingId/cancel", async (req, res, next) => {
  try {
    const result = await cancelBooking(req.accountId, String(req.params.bookingId || ""), { by: "owner" });
    if (!result.found) return res.status(404).json({ message: "Booking not found." });
    if (result.alreadyCancelled) return res.json({ ok: true, calendarEvent: "none", alreadyCancelled: true });
    res.json({ ok: true, calendarEvent: result.calendarEvent });
  } catch (error) {
    next(error);
  }
});

export default router;
