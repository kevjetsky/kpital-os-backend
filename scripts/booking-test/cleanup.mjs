// After a test run: cancels every booking in the TEST database (which removes
// its event from the test calendar), then deletes the test database.
//
//   node scripts/booking-test/cleanup.mjs      (with the test copy's environment)
import mongoose from "mongoose";
import { cancelBooking } from "../../src/booking/cancel.js";
import { Booking } from "../../src/booking/models.js";

const dbName = new URL(process.env.MONGODB_URI).pathname.replace(/^\//, "");
if (!dbName || dbName === (process.env.SOURCE_DB || "test")) {
  console.error("MONGODB_URI must name the separate test database.");
  process.exit(1);
}
const accountId = process.env.GOOGLE_CALENDAR_ACCOUNT_ID;
await mongoose.connect(process.env.MONGODB_URI);
try {
  const open = await Booking.find({ accountId, status: "booked" }).select("bookingId").lean();
  const outcomes = {};
  for (const { bookingId } of open) {
    const result = await cancelBooking(accountId, bookingId, { by: "owner" });
    outcomes[result.calendarEvent] = (outcomes[result.calendarEvent] || 0) + 1;
  }
  console.log(`cancelled ${open.length} test bookings; calendar events: ${JSON.stringify(outcomes)}`);
  await mongoose.connection.db.dropDatabase();
  console.log(`test database "${dbName}" deleted.`);
} finally {
  await mongoose.disconnect();
}
