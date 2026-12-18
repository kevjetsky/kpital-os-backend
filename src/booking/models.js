// MongoDB collections for online booking.
//
//  - bookinglocks: one document per arrival window that is held, being booked,
//    or was just booked. A unique index on (accountId, slotKey) is what makes
//    two customers unable to take the same time, across every server instance.
//    A lock expires: a hold after its 10 minutes, a booking after 5 minutes (by
//    then the Google Calendar event exists and the calendar decides).
//  - bookings: the booking records (customer details, calendar event id).
//  - bookingrequests: Idempotency-Key replays for POST /book, kept 24 hours.
//  - bookingcounters: rate-limit windows and the daily Routes allowance.
//  - bookingturnedaways: addresses the booking page turned away (outside the
//    service area, or not found), one document per address with a count, so
//    the owner can see where people ask for visits the area does not cover.
import mongoose from "mongoose";
import { tenantGuard } from "../models/tenantGuard.js";

const lockSchema = new mongoose.Schema(
  {
    accountId: { type: mongoose.Schema.Types.ObjectId, required: true },
    // "2026-11-27T09:00" in Chicago time.
    slotKey: { type: String, required: true },
    date: { type: String, required: true },
    start: { type: Date, required: true },
    end: { type: Date, required: true },
    kind: { type: String, enum: ["hold", "claimed", "booked"], required: true },
    expiresAt: { type: Date, required: true },
    area: {
      address: { type: String, default: "" },
      lat: { type: Number, default: null },
      lng: { type: Number, default: null },
      key: { type: String, default: "" }
    },
    bookingId: { type: String, default: "" }
  },
  { timestamps: true }
);
lockSchema.index({ accountId: 1, slotKey: 1 }, { unique: true });
lockSchema.index({ accountId: 1, date: 1 });
// Mongo removes expired locks within a minute or so; every read also ignores
// them, so nothing depends on how quickly that happens.
lockSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
tenantGuard(lockSchema, { modelName: "BookingLock" });

const bookingSchema = new mongoose.Schema(
  {
    accountId: { type: mongoose.Schema.Types.ObjectId, required: true },
    bookingId: { type: String, required: true },
    status: { type: String, enum: ["booked", "cancelled"], default: "booked" },
    date: { type: String, required: true },
    start: { type: Date, required: true },
    end: { type: Date, required: true },
    service: { type: String, required: true },
    serviceLabel: { type: String, required: true },
    device: { type: String, default: "" },
    issue: { type: String, default: "" },
    // Extras added on the booking page, at the price shown then (booking/addOns.js).
    addOns: {
      type: [
        {
          _id: false,
          id: { type: String, required: true },
          label: { type: String, required: true },
          qty: { type: Number, default: 1 },
          price: { type: Number, required: true },
          regularPrice: { type: Number, default: null }
        }
      ],
      default: []
    },
    name: { type: String, required: true },
    phone: { type: String, required: true },
    email: { type: String, default: "" },
    notes: { type: String, default: "" },
    address: { type: String, required: true },
    addressKey: { type: String, required: true },
    lat: { type: Number, default: null },
    lng: { type: Number, default: null },
    smsConsent: { type: Boolean, default: false },
    language: { type: String, enum: ["en", "es"], default: "en" },
    utm: {
      source: { type: String, default: "" },
      medium: { type: String, default: "" },
      campaign: { type: String, default: "" },
      referrer: { type: String, default: "" }
    },
    leadSource: { type: String, default: "direct" },
    calendarId: { type: String, default: "" },
    eventId: { type: String, default: "" },
    calendarLink: { type: String, default: "" },
    cancelledAt: { type: Date, default: null },
    // "owner" (Kpital OS or the cancel script) or "customer" (their email link).
    cancelledBy: { type: String, enum: ["", "owner", "customer"], default: "" },
    // Times the customer moved the visit from their email link, and the last time.
    changeCount: { type: Number, default: 0 },
    changedAt: { type: Date, default: null },
    // The job record the owner logged for this visit (Appointments screen).
    entryId: { type: mongoose.Schema.Types.ObjectId, default: null },
    loggedAt: { type: Date, default: null },
    // When the review request email went out (once per booking).
    reviewRequestedAt: { type: Date, default: null },
    // The drives around the visit when it was booked or moved, for the owner's
    // email (booking/availability.js routeOf): fromJobAt/fromPlace/driveInMin
    // or leaveHomeBy, toJobAt/toPlace/driveOutMin or driveHomeMin/homeAt, longMin.
    route: { type: mongoose.Schema.Types.Mixed, default: null }
  },
  { timestamps: true }
);
bookingSchema.index({ accountId: 1, bookingId: 1 }, { unique: true });
bookingSchema.index({ accountId: 1, phone: 1, status: 1, start: 1 });
bookingSchema.index({ accountId: 1, addressKey: 1, date: 1, status: 1 });
bookingSchema.index({ accountId: 1, start: -1 });
tenantGuard(bookingSchema, { modelName: "Booking" });

const requestSchema = new mongoose.Schema({
  _id: { type: String },
  state: { type: String, enum: ["pending", "done"], required: true },
  result: { type: mongoose.Schema.Types.Mixed, default: null },
  createdAt: { type: Date, default: Date.now }
});
requestSchema.index({ createdAt: 1 }, { expireAfterSeconds: 24 * 3600 });

const counterSchema = new mongoose.Schema({
  _id: { type: String },
  count: { type: Number, default: 0 },
  expiresAt: { type: Date, required: true }
});
counterSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const turnedAwaySchema = new mongoose.Schema(
  {
    accountId: { type: mongoose.Schema.Types.ObjectId, required: true },
    // addressKeyOf(address); "nf:<key>" for typed text that was not found;
    // "log:<zip>" for the counts recovered from the server logs (no address).
    key: { type: String, required: true },
    kind: { type: String, enum: ["outside", "not_found"], required: true },
    // not_texas, zip_out, zip_not_listed, outside_polygon, unreachable, drive_cap, not_found
    reason: { type: String, default: "" },
    // The address as looked up (outside), or as typed (not found).
    address: { type: String, default: "" },
    zip: { type: String, default: "" },
    city: { type: String, default: "" },
    state: { type: String, default: "" },
    county: { type: String, default: "" },
    lat: { type: Number, default: null },
    lng: { type: Number, default: null },
    // How many times it was checked, and the lead source of the latest check.
    count: { type: Number, default: 0 },
    leadSource: { type: String, default: "" },
    fromLogs: { type: Boolean, default: false },
    firstSeenAt: { type: Date, required: true },
    lastSeenAt: { type: Date, required: true }
  },
  { timestamps: true }
);
turnedAwaySchema.index({ accountId: 1, key: 1 }, { unique: true });
turnedAwaySchema.index({ accountId: 1, lastSeenAt: -1 });
tenantGuard(turnedAwaySchema, { modelName: "BookingTurnedAway" });

export const BookingLock = mongoose.models.BookingLock || mongoose.model("BookingLock", lockSchema);
export const Booking = mongoose.models.Booking || mongoose.model("Booking", bookingSchema);
export const BookingRequest = mongoose.models.BookingRequest || mongoose.model("BookingRequest", requestSchema);
export const BookingCounter = mongoose.models.BookingCounter || mongoose.model("BookingCounter", counterSchema);
export const BookingTurnedAway = mongoose.models.BookingTurnedAway || mongoose.model("BookingTurnedAway", turnedAwaySchema);

// The unique slot index is what stops double booking, so booking routes wait
// until Mongo confirms the indexes exist (mongoose builds them in the
// background, and the first request could otherwise beat it). Retried on the
// next request if it failed.
let indexesReady = null;
export function bookingIndexesReady() {
  if (!indexesReady) {
    indexesReady = Promise.all([BookingLock.init(), Booking.init(), BookingRequest.init(), BookingCounter.init(), BookingTurnedAway.init()]).catch((error) => {
      indexesReady = null;
      throw error;
    });
  }
  return indexesReady;
}
