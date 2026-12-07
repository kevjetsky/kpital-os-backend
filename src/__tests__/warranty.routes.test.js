// Warranty codes: assigned once, when a job is first finished, and kept after.

import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import jwt from "jsonwebtoken";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import bcrypt from "bcryptjs";
import app from "../app.js";
import { Settings } from "../models/Settings.js";
import { Entry } from "../models/Entry.js";

let mongod;
let accountA;
let tokenA;

function tokenFor(accountId) {
  return jwt.sign({ role: "owner", accountId: String(accountId) }, process.env.JWT_SECRET, {
    expiresIn: "1h"
  });
}

const authed = (req) => req.set("Authorization", `Bearer ${tokenA}`);

function newRepair(overrides = {}) {
  const entry = {
    type: "Repair",
    date: "2026-07-25",
    description: "PS5 HDMI port replacement",
    income: 180,
    expense: 20,
    customerName: "Jordan Rivera",
    customerPhone: "512-555-0142",
    status: "Pending",
    ...overrides
  };
  // Marking a record Paid requires a payment method (pre-existing rule).
  if (entry.status === "Paid" && !entry.paymentMethod) entry.paymentMethod = "Cash";
  return entry;
}

beforeAll(async () => {
  mongod = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  process.env.JWT_SECRET = "test-secret-for-tests-only";
  process.env.MONGODB_URI = mongod.getUri();
  await mongoose.connect(mongod.getUri());

  const passwordHash = await bcrypt.hash("password123", 10);
  const a = await Settings.create({ key: "main", email: "a@test.com", passwordHash, emailVerified: true });
  accountA = a._id;
  tokenA = tokenFor(accountA);
});

afterAll(async () => {
  await mongoose.connection.close();
  await mongod.stop();
});

beforeEach(async () => {
  await Entry.deleteMany({}).setOptions({ allowCrossAccount: true });
});

describe("warranty number assignment", () => {
  it("assigns a code and a 40-day window on completion", async () => {
    const created = await authed(request(app).post("/api/entries")).send(newRepair());
    const res = await authed(request(app).put(`/api/entries/${created.body._id}`)).send({ status: "Completed" });

    expect(res.body.warrantyNumber).toMatch(/^[0-9A-Z]{6}$/);
    expect(res.body.warrantyNumber).not.toMatch(/[ILOU]/);

    const start = new Date(res.body.warrantyStartsAt);
    const end = new Date(res.body.warrantyEndsAt);
    const days = Math.round((end - start) / 86400000);
    expect(days).toBe(40);
  });

  it("keeps the same code and dates across later edits", async () => {
    const created = await authed(request(app).post("/api/entries")).send(newRepair());
    const first = await authed(request(app).put(`/api/entries/${created.body._id}`)).send({ status: "Completed" });
    const second = await authed(request(app).put(`/api/entries/${created.body._id}`)).send({ notes: "retested" });

    expect(second.body.warrantyNumber).toBe(first.body.warrantyNumber);
    expect(second.body.warrantyEndsAt).toBe(first.body.warrantyEndsAt);
  });

  it("backfills a code for a record completed before the feature existed", async () => {
    const legacy = await Entry.create({
      accountId: accountA,
      date: new Date("2026-05-01"),
      type: "Repair",
      description: "Switch joystick drift repair",
      income: 100,
      expense: 0,
      salesTax: 0,
      netProfit: 100,
      customerPhone: "512-555-0199",
      status: "Completed"
    });
    expect(legacy.warrantyNumber).toBe("");

    const res = await authed(request(app).put(`/api/entries/${legacy._id}`)).send({ notes: "touched" });
    expect(res.body.warrantyNumber).toMatch(/^[0-9A-Z]{6}$/);
  });

  it("issues distinct codes across many records", async () => {
    const codes = new Set();
    for (let i = 0; i < 25; i += 1) {
      const res = await authed(request(app).post("/api/entries")).send(
        newRepair({ status: "Paid", customerPhone: `512-555-${String(1000 + i).slice(-4)}` })
      );
      codes.add(res.body.warrantyNumber);
    }
    expect(codes.size).toBe(25);
  });

  it("gives no code to a record type the warranty does not cover", async () => {
    const res = await authed(request(app).post("/api/entries")).send(
      newRepair({ type: "Sales", status: "Paid", description: "Controller sale" })
    );
    expect(res.status).toBe(201);
    expect(res.body.warrantyNumber || "").toBe("");
  });
});
