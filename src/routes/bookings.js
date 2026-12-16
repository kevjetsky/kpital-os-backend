// The owner's view of online bookings (signed in to Kpital OS), behind the
// Appointments screen:
//   GET  /api/bookings                      recent bookings, newest first, with
//                                           the ready-made texts and the job logged
//   GET  /api/bookings/turned-away          addresses turned away, by ZIP
//   POST /api/bookings/:bookingId/cancel    cancel one: removes its Google
//                                           Calendar event and frees the time
//   POST /api/bookings/:bookingId/logged    the job record logged for this visit
//                                           { entryId, askForReview }
//   POST /api/bookings/:bookingId/review    email the customer asking for a review
// Only the business whose calendar takes the bookings (GOOGLE_CALENDAR_ACCOUNT_ID).
import mongoose from "mongoose";
import { Router } from "express";
import { requireAuth } from "../middleware/auth.js";
import { cancelBooking } from "../booking/cancel.js";
import { loadBookingConfig } from "../booking/config.js";
import { Booking } from "../booking/models.js";
import { sendReviewRequest } from "../booking/notify.js";
import { ownerTexts } from "../booking/notify/ownerTexts.js";
import { textLinkUrl } from "../booking/http/links.js";
import { turnedAwaySummary } from "../booking/turnedAway.js";
import { Entry } from "../models/Entry.js";

const router = Router();
router.use(requireAuth);

router.use((req, res, next) => {
  const owner = String(process.env.GOOGLE_CALENDAR_ACCOUNT_ID || "").trim();
  if (!owner || owner !== String(req.accountId)) {
    return res.status(403).json({ message: "Online booking is not available on this account." });
  }
  return next();
});

// The job records logged for these bookings: { entryId: { invoiceNumber, status, jobStatus } }.
async function loggedEntries(accountId, bookings) {
  const ids = bookings.map((booking) => booking.entryId).filter(Boolean);
  if (ids.length === 0) return new Map();
  const entries = await Entry.find({ accountId, _id: { $in: ids } })
    .select("invoiceNumber status jobStatus income salesTax")
    .lean();
  return new Map(entries.map((entry) => [String(entry._id), entry]));
}

// Each text as an sms: link (the app's buttons) and as a web link that opens
// Messages from anywhere sms: links are dropped (email, a chat with Claude).
function textsOf(booking, config) {
  const texts = ownerTexts(booking, config);
  return {
    received: { ...texts.received, link: textLinkUrl(booking, config, "owner") },
    onMyWay: { ...texts.onMyWay, link: textLinkUrl(booking, config, "onmyway") }
  };
}

function ownerView(booking, config, entries) {
  const entry = booking.entryId ? entries.get(String(booking.entryId)) : null;
  return {
    ...booking,
    texts: textsOf(booking, config),
    // A logged record that was deleted since shows as not logged.
    entry: entry
      ? { _id: String(entry._id), invoiceNumber: entry.invoiceNumber, status: entry.status, jobStatus: entry.jobStatus, total: (entry.income || 0) + (entry.salesTax || 0) }
      : null
  };
}

router.get("/", async (req, res, next) => {
  try {
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 100));
    const bookings = await Booking.find({ accountId: req.accountId }).sort({ start: -1 }).limit(limit).lean();
    const config = loadBookingConfig();
    const entries = await loggedEntries(req.accountId, bookings);
    res.set("Cache-Control", "no-store");
    res.json(bookings.map((booking) => ownerView(booking, config, entries)));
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

// Sends the review request once per booking. "sent", "logged" (no customer
// sender set up), "no_email", "already_sent" or "failed".
async function askForReview(booking, config, now) {
  if (!booking.email) return "no_email";
  if (booking.reviewRequestedAt) return "already_sent";
  // Claimed first, so two taps cannot send it twice.
  const claimed = await Booking.findOneAndUpdate(
    { accountId: booking.accountId, bookingId: booking.bookingId, reviewRequestedAt: null },
    { $set: { reviewRequestedAt: now } },
    { returnDocument: "after" }
  ).lean();
  if (!claimed) return "already_sent";
  const result = await sendReviewRequest(claimed, config);
  if (result) return result;
  await Booking.updateOne({ accountId: booking.accountId, bookingId: booking.bookingId }, { $set: { reviewRequestedAt: null } });
  return "failed";
}

const findBooking = (accountId, bookingId) => Booking.findOne({ accountId, bookingId: String(bookingId || "") }).lean();

router.post("/:bookingId/logged", async (req, res, next) => {
  try {
    const entryId = String(req.body?.entryId || "");
    if (!mongoose.isValidObjectId(entryId)) return res.status(400).json({ message: "Missing the job record." });
    const booking = await findBooking(req.accountId, req.params.bookingId);
    if (!booking) return res.status(404).json({ message: "Booking not found." });
    const entry = await Entry.exists({ accountId: req.accountId, _id: entryId });
    if (!entry) return res.status(404).json({ message: "Job record not found." });

    const now = new Date();
    const updated = await Booking.findOneAndUpdate(
      { accountId: req.accountId, bookingId: booking.bookingId },
      { $set: { entryId, loggedAt: now } },
      { returnDocument: "after" }
    ).lean();
    const review = req.body?.askForReview === true ? await askForReview(updated, loadBookingConfig(), now) : "not_asked";
    console.log(JSON.stringify({ event: "booking_logged", bookingId: booking.bookingId, review }));
    res.json({ ok: true, review });
  } catch (error) {
    next(error);
  }
});

router.post("/:bookingId/review", async (req, res, next) => {
  try {
    const booking = await findBooking(req.accountId, req.params.bookingId);
    if (!booking) return res.status(404).json({ message: "Booking not found." });
    const review = await askForReview(booking, loadBookingConfig(), new Date());
    console.log(JSON.stringify({ event: "booking_review_requested", bookingId: booking.bookingId, review }));
    res.json({ ok: review === "sent" || review === "logged", review });
  } catch (error) {
    next(error);
  }
});

export default router;
