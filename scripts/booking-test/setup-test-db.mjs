// Prepares the TEST database for a test copy: copies the owner's Slot Finder
// settings (home base, time grid, buffers) from the live database, so the test
// copy offers the same times. Nothing else is copied: no customers, no jobs,
// no push subscriptions (so the test copy can't notify anyone).
//
//   node scripts/booking-test/setup-test-db.mjs      (with the test copy's environment)
//
// MONGODB_URI must name the test database (e.g. .../kpital-booking-test);
// SOURCE_DB (default "test", the live database's name) is read from.
import mongoose from "mongoose";
import { Booking, BookingCounter, BookingLock, BookingRequest } from "../../src/booking/models.js";

const target = new URL(process.env.MONGODB_URI);
const dbName = target.pathname.replace(/^\//, "");
if (!dbName || dbName === (process.env.SOURCE_DB || "test")) {
  console.error("MONGODB_URI must name a separate test database.");
  process.exit(1);
}
const accountId = new mongoose.Types.ObjectId(process.env.GOOGLE_CALENDAR_ACCOUNT_ID);
const source = new URL(process.env.MONGODB_URI);
source.pathname = `/${process.env.SOURCE_DB || "test"}`;

const live = await mongoose.createConnection(source.toString()).asPromise();
const test = await mongoose.createConnection(target.toString()).asPromise();
try {
  const owner = await live.db.collection("settings").findOne({ _id: accountId }, { projection: { slotFinder: 1 } });
  if (!owner?.slotFinder) throw new Error("The owner's Slot Finder settings were not found.");
  await test.db.collection("settings").replaceOne({ _id: accountId }, { _id: accountId, key: "booking-test", slotFinder: owner.slotFinder }, { upsert: true });
} finally {
  await live.close();
  await test.close();
}
// The booking indexes, above all the unique one on (account, time) that makes
// double booking impossible. A running test copy builds them only once at
// start, so they must exist before it sees a fresh database.
await mongoose.connect(target.toString());
try {
  await Promise.all([BookingLock.syncIndexes(), Booking.syncIndexes(), BookingRequest.syncIndexes(), BookingCounter.syncIndexes()]);
  const lockIndexes = await BookingLock.collection.indexes();
  const unique = lockIndexes.some((index) => index.unique && index.key.accountId === 1 && index.key.slotKey === 1);
  console.log(`test database "${dbName}" ready: Slot Finder settings copied; booking indexes built (one-booking-per-time index: ${unique ? "yes" : "MISSING"}).`);
  if (!unique) process.exitCode = 1;
} finally {
  await mongoose.disconnect();
}
