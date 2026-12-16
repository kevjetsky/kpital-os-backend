// Cancel an online booking from the command line: removes its Google Calendar
// event, marks it cancelled and frees the time. The same as
// POST /api/bookings/:bookingId/cancel, for when no one is signed in.
//
//   node scripts/cancel-booking.mjs WFC-ABC123
//
// Needs MONGODB_URI, GOOGLE_CALENDAR_ACCOUNT_ID and the GOOGLE_CALENDAR_*
// variables of the deployment that took the booking.
import "dotenv/config";
import mongoose from "mongoose";
import { cancelBooking } from "../src/booking/cancel.js";
import { confirmDatabaseTarget } from "../src/dbTarget.js";

const bookingId = String(process.argv[2] || "").trim();
if (!/^WFC-[A-Z2-9]{6}$/.test(bookingId)) {
  console.error("Usage: node scripts/cancel-booking.mjs WFC-XXXXXX");
  process.exit(1);
}
const accountId = String(process.env.GOOGLE_CALENDAR_ACCOUNT_ID || "").trim();
if (!accountId || !process.env.MONGODB_URI) {
  console.error("MONGODB_URI and GOOGLE_CALENDAR_ACCOUNT_ID are required.");
  process.exit(1);
}

confirmDatabaseTarget(process.env.MONGODB_URI);

await mongoose.connect(process.env.MONGODB_URI);
try {
  const result = await cancelBooking(accountId, bookingId, { by: "owner" });
  if (!result.found) {
    console.log(`${bookingId}: not found.`);
    process.exitCode = 1;
  } else if (result.alreadyCancelled) {
    console.log(`${bookingId}: already cancelled.`);
  } else {
    const calendar = { deleted: "event removed", none: "no event", delete_failed: "the calendar event could NOT be removed, delete it by hand" }[result.calendarEvent];
    console.log(`${bookingId}: cancelled (${calendar}).`);
    if (result.calendarEvent === "delete_failed") process.exitCode = 1;
  }
} finally {
  await mongoose.disconnect();
}
