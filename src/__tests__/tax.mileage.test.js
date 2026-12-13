import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { Entry } from "../models/Entry.js";
import { MileageLeg } from "../models/MileageLeg.js";
import { Settings } from "../models/Settings.js";

vi.mock("../services/geoService.js", async (importOriginal) => ({
  ...(await importOriginal()),
  resolveAddress: async () => ({ lat: 29.7, lng: -95.5 })
}));

const { getMileageLog, measureLegs, legKey } = await import("../tax/mileage.js");

let mongod;
const accountId = new mongoose.Types.ObjectId();
const HOME = { lat: 29.7, lng: -95.5 };
const A = { lat: 29.75, lng: -95.45 };
const B = { lat: 29.8, lng: -95.4 };

beforeAll(async () => {
  mongod = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(mongod.getUri());
});

afterAll(async () => {
  await mongoose.connection.close();
  await mongod.stop();
});

beforeEach(async () => {
  await mongoose.connection.dropDatabase();
  await MileageLeg.syncIndexes();
  await Settings.collection.insertOne({ _id: accountId, email: "owner@example.com", passwordHash: "x" });
  const job = (date, point, time, extra = {}) => ({
    accountId,
    type: "Repair",
    date: new Date(`${date}T00:00:00Z`),
    income: 100,
    expense: 0,
    salesTax: 0,
    netProfit: 100,
    status: "Paid",
    scheduledTime: time,
    addressLat: point?.lat ?? null,
    addressLng: point?.lng ?? null,
    addressCity: "Houston",
    addressZip: "77036",
    customerAddress: point ? "1 Main St" : "",
    ...extra
  });
  await Entry.collection.insertMany([
    job("2026-05-01", B, "14:00"),
    job("2026-05-01", A, "10:00"),
    // A second job at the same place right after is the same stop.
    job("2026-05-01", { lat: B.lat + 0.0001, lng: B.lng }, "15:00"),
    job("2026-05-02", A, ""),
    // A mail-in has no address and is not a drive.
    job("2026-05-02", null, ""),
    // A day of shop work only: counted as a day with no address.
    job("2026-05-03", null, ""),
    // An address placed in Dallas is out of reach, not a 500-mile day.
    job("2026-05-04", { lat: 32.78, lng: -96.8 }, "")
  ]);
});

describe("mileage log", () => {
  it("builds each day as home, stops in order, home", async () => {
    const log = await getMileageLog(accountId, 2026, { odometer: { 2026: { start: 1000, end: 2000 } } });
    expect(log.ready).toBe(true);
    expect(log.days.map((d) => [d.date, d.stops, d.jobs])).toEqual([["2026-05-01", 2, 3], ["2026-05-02", 1, 1]]);
    expect(log.totals.legs).toBe(5);
    expect(log.totals.measuredLegs).toBe(0);
    expect(log.totals.jobsWithoutPlace).toBe(0);
    expect(log.totals.jobs).toBe(4);
    expect(log.totals.jobsTooFar).toBe(1);
    expect(log.totals.daysWithoutAddress).toBe(1);
    expect(log.totals.businessMiles).toBeGreaterThan(10);
    expect(log.totals.deduction).toBeCloseTo(log.totals.businessMiles * 0.725, 1);
    expect(log.totals.businessShare).toBeCloseTo(log.totals.businessMiles / 1000, 3);
  });

  it("measures legs with Google once and uses them", async () => {
    process.env.GOOGLE_MAPS_API_KEY = "test-key";
    const calls = [];
    const fetchImpl = async (_url, init) => {
      const body = JSON.parse(init.body);
      calls.push(body);
      return { ok: true, json: async () => body.destinations.map((_d, i) => ({ originIndex: 0, destinationIndex: i, distanceMeters: 16093.44, condition: "ROUTE_EXISTS" })) };
    };
    const first = await measureLegs(accountId, 2026, { budget: 50, fetchImpl });
    // Home-A, A-B, B-home; day 2 reuses Home-A both ways.
    expect(first.measured).toBe(3);
    expect(calls[0].routingPreference).toBe("TRAFFIC_UNAWARE");
    expect(await MileageLeg.countDocuments({ accountId, key: legKey(HOME, A) })).toBe(1);

    const again = await measureLegs(accountId, 2026, { budget: 50, fetchImpl });
    expect(again.measured).toBe(0);

    const log = await getMileageLog(accountId, 2026, {});
    expect(log.totals.measuredLegs).toBe(5);
    expect(log.totals.businessMiles).toBeCloseTo(50, 1);
    delete process.env.GOOGLE_MAPS_API_KEY;
  });

  it("stops at Google's first refusal", async () => {
    process.env.GOOGLE_MAPS_API_KEY = "test-key";
    const result = await measureLegs(accountId, 2026, { budget: 50, fetchImpl: async () => ({ ok: false, status: 429 }) });
    expect(result).toMatchObject({ measured: 0, stopped: 429 });
    delete process.env.GOOGLE_MAPS_API_KEY;
  });
});
