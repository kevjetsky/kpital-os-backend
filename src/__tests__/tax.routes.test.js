import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import bcrypt from "bcryptjs";
import app from "../app.js";
import { Settings } from "../models/Settings.js";
import { Entry } from "../models/Entry.js";
import { FederalTaxPayment } from "../models/FederalTaxPayment.js";

let mongod;
let token;
let passwordHash;

beforeAll(async () => {
  mongod = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  process.env.JWT_SECRET = "test-secret-for-tests-only";
  process.env.MONGODB_URI = mongod.getUri();
  await mongoose.connect(mongod.getUri());
  passwordHash = await bcrypt.hash("password123", 10);
});

afterAll(async () => {
  await mongoose.connection.close();
  await mongod.stop();
});

beforeEach(async () => {
  await mongoose.connection.dropDatabase();
  await Entry.syncIndexes();
  await Settings.create({ key: "main", email: "owner@example.com", emailVerified: true, passwordHash });
  const login = await request(app).post("/api/auth/login").send({ email: "owner@example.com", password: "password123" });
  token = login.body.token;
});

const authed = (req) => req.set("Authorization", `Bearer ${token}`);
const postEntry = (body) => authed(request(app).post("/api/entries")).send(body);
const repair = (overrides = {}) => ({ type: "Repair", date: "2026-08-10", description: "HDMI port", income: 100, customerPhone: "555-0101", status: "Paid", paymentMethod: "Cash", ...overrides });
const expense = (overrides = {}) => ({ type: "Expenses", date: "2026-08-10", description: "Solder", expense: 20, ...overrides });

describe("sales tax periods and payments", () => {
  it("counts the timely discount toward the quarter and records the confirmation", async () => {
    await postEntry(repair()).expect(201);
    const before = await authed(request(app).get("/api/tax/liability?year=2026")).expect(200);
    const q3 = before.body.quarters[2];
    expect(q3.collected).toBeCloseTo(8.25, 2);
    expect(before.body.periods).toHaveLength(4);

    const paid = await authed(request(app).post("/api/tax/remittances"))
      .send({ year: 2026, quarter: 3, amount: 8.21, discount: 0.04, confirmation: "TX-123" })
      .expect(201);
    expect(paid.body).toMatchObject({ period: "2026-Q3", discount: 0.04, confirmation: "TX-123" });

    const after = await authed(request(app).get("/api/tax/liability?year=2026")).expect(200);
    expect(after.body.quarters[2].owed).toBe(0);
    expect(after.body.periods[2].status).toBe("paid");
  });

  it("records a month for a monthly filer", async () => {
    const res = await authed(request(app).post("/api/tax/remittances")).send({ year: 2027, month: 3, amount: 10 }).expect(201);
    expect(res.body).toMatchObject({ period: "2027-03", periodType: "month", quarter: 1, month: 3 });
    await authed(request(app).post("/api/tax/remittances")).send({ year: 2027, month: 13, amount: 10 }).expect(400);
  });

  it("lists the return's lines by the frequency set for the year", async () => {
    await authed(request(app).put("/api/tax/profile")).send({ salesTaxFrequency: { 2026: "monthly" } }).expect(200);
    await postEntry(repair({ income: 200 })).expect(201);
    await postEntry(repair({ income: 50, taxExempt: true, isB2B: false })).expect(201);
    const res = await authed(request(app).get("/api/tax/liability?year=2026")).expect(200);
    expect(res.body.frequency).toBe("monthly");
    const august = res.body.periods.find((p) => p.period === "2026-08");
    expect(august.totalSales).toBe(250);
    expect(august.dueDate).toBe("2026-09-21"); // the 20th is a Sunday
  });

  it("owes what the return works out when a sale charged no tax", async () => {
    await postEntry(repair({ income: 100 })).expect(201);
    await postEntry(repair({ income: 200, taxRate: 0 })).expect(201);
    const res = await authed(request(app).get("/api/tax/liability?year=2026")).expect(200);
    const q3 = res.body.periods[2];
    expect(q3.collected).toBeCloseTo(8.25, 2);
    expect(q3.taxAtRate).toBeCloseTo(24.75, 2);
    expect(q3.untaxedCount).toBe(1);
    expect(q3.untaxedSales).toBe(200);
    expect(q3.owed).toBeCloseTo(24.75, 2);
    // The year's summary agrees with the period.
    expect(res.body.quarters[2].owed).toBeCloseTo(24.75, 2);
    expect(res.body.totals.owed).toBeCloseTo(24.75, 2);
  });
});

describe("filed periods", () => {
  it("asks before changing a record in a quarter already filed", async () => {
    const created = await postEntry(repair()).expect(201);
    await authed(request(app).post("/api/tax/remittances")).send({ year: 2026, quarter: 3, amount: 8.25 }).expect(201);

    const blocked = await authed(request(app).put(`/api/entries/${created.body._id}`)).send({ ...repair(), income: 150 }).expect(409);
    expect(blocked.body).toMatchObject({ code: "filed_period", period: "2026-Q3" });

    // Notes alone do not touch the return.
    await authed(request(app).put(`/api/entries/${created.body._id}`)).send({ ...repair(), notes: "called back" }).expect(200);

    await authed(request(app).put(`/api/entries/${created.body._id}`)).send({ ...repair(), income: 150, confirmFiledPeriod: true }).expect(200);

    await postEntry(repair({ date: "2026-09-01" })).expect(409);
    await postEntry(repair({ date: "2026-10-01" })).expect(201);
    await postEntry(expense({ date: "2026-09-01" })).expect(201);

    await authed(request(app).delete(`/api/entries/${created.body._id}`)).expect(409);
    await authed(request(app).delete(`/api/entries/${created.body._id}?confirmFiledPeriod=1`)).expect(200);
  });
});

describe("tax profile", () => {
  it("validates and saves", async () => {
    await authed(request(app).put("/api/tax/profile")).send({ filingStatus: "widowed" }).expect(400);
    await authed(request(app).put("/api/tax/profile")).send({ odometer: { 2026: { start: 5000, end: 100 } } }).expect(400);
    const res = await authed(request(app).put("/api/tax/profile"))
      .send({ filingStatus: "married", otherIncome: 30000, entityType: "llc", llcFormed: "2026-06-18", odometer: { 2026: { start: 100000, end: 140000 } }, reviewed: true })
      .expect(200);
    expect(res.body.profile).toMatchObject({ filingStatus: "married", otherIncome: 30000, entityType: "llc", reviewed: true });
    expect(res.body.profile.odometer["2026"]).toEqual({ start: 100000, end: 140000 });
  });
});

describe("federal payments and the overview", () => {
  it("sets payments against the year's estimate", async () => {
    await postEntry(repair({ income: 20000, date: "2026-03-10" })).expect(201);
    await postEntry(expense({ expense: 2000, category: "Marketing" })).expect(201);
    await postEntry(expense({ expense: 1000, category: "Vehicle payment" })).expect(201);
    await authed(request(app).post("/api/tax/federal-payments")).send({ taxYear: 2026, amount: 0 }).expect(400);
    const paid = await authed(request(app).post("/api/tax/federal-payments"))
      .send({ taxYear: 2026, amount: 1500, datePaid: "2026-06-12", confirmation: "IRS-9" })
      .expect(201);

    const res = await authed(request(app).get("/api/tax/overview?year=2026")).expect(200);
    expect(res.body.scheduleC.line31NetProfit).toBe(18000);
    expect(res.body.scheduleC.notDeductibleTotal).toBe(1000);
    expect(res.body.federal.paid).toBe(1500);
    expect(res.body.federal.estimate.selfEmploymentTax).toBeGreaterThan(2500);
    expect(res.body.federal.installments).toHaveLength(4);
    expect(res.body.incomeByMethod.rows[0]).toMatchObject({ method: "Cash", expect1099K: false });

    await authed(request(app).delete(`/api/tax/federal-payments/${paid.body._id}`)).expect(200);
    await authed(request(app).delete(`/api/tax/federal-payments/${paid.body._id}`)).expect(404);
  });

  it("lists what is due with the steps to pay", async () => {
    await postEntry(repair({ date: new Date().toISOString().slice(0, 10), income: 5000 })).expect(201);
    const res = await authed(request(app).get("/api/tax/due")).expect(200);
    expect(Array.isArray(res.body.items)).toBe(true);
    expect(res.body.setup.map((s) => s.id)).toContain("setup-rate");
    for (const item of res.body.items) {
      expect(item.dueDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      if (item.kind === "sales" || item.kind === "federal") expect(item.steps.length).toBeGreaterThan(2);
    }
  });

  it("asks for no sales tax return from before the first sale", async () => {
    const today = new Date().toISOString().slice(0, 10);
    const empty = await authed(request(app).get("/api/tax/due")).expect(200);
    expect(empty.body.items.filter((item) => item.kind === "sales")).toEqual([]);

    await postEntry(repair({ date: today })).expect(201);
    const res = await authed(request(app).get("/api/tax/due")).expect(200);
    const sales = res.body.items.filter((item) => item.kind === "sales");
    expect(sales.length).toBeGreaterThan(0);
    expect(sales.every((item) => item.status !== "overdue")).toBe(true);
  });
});

describe("expense review", () => {
  it("suggests, applies and moves a tax payment out of expenses", async () => {
    const insurance = await postEntry(expense({ description: "Progressive car insurance", expense: 389.68, category: "Other" })).expect(201);
    const irs = await postEntry(expense({ description: "Tax expectations", expense: 2300, category: "Other", date: "2026-09-28" })).expect(201);
    await postEntry(expense({ description: "Flyers", expense: 40, category: "Marketing" })).expect(201);

    const review = await authed(request(app).get("/api/tax/expense-review?year=2026")).expect(200);
    expect(review.body.items).toHaveLength(2);
    const ins = review.body.items.find((i) => i._id === insurance.body._id);
    expect(ins.suggestion).toBe("Vehicle insurance");

    await authed(request(app).post("/api/tax/expense-review")).send({ changes: [{ id: insurance.body._id, category: "Nope" }] }).expect(400);
    const applied = await authed(request(app).post("/api/tax/expense-review"))
      .send({ changes: [{ id: insurance.body._id, category: "Vehicle insurance" }] })
      .expect(200);
    expect(applied.body.updated).toBe(1);

    const moved = await authed(request(app).post(`/api/tax/expense-review/${irs.body._id}/move-to-federal`)).expect(201);
    expect(moved.body.payment).toMatchObject({ taxYear: 2026, amount: 2300 });
    expect(await Entry.collection.countDocuments({ _id: new mongoose.Types.ObjectId(irs.body._id) })).toBe(0);
    expect(await FederalTaxPayment.collection.countDocuments({})).toBe(1);
  });

  it("puts empty and missing categories in one row", async () => {
    await postEntry(expense({ category: "" })).expect(201);
    await Entry.collection.insertOne({
      accountId: (await Settings.findOne({}))._id,
      type: "Expenses",
      date: new Date("2026-08-11T00:00:00Z"),
      description: "Old one",
      income: 0,
      expense: 5,
      salesTax: 0,
      netProfit: -5,
      status: "Paid"
    });
    const res = await authed(request(app).get("/api/tax/year-end?year=2026")).expect(200);
    const uncategorized = res.body.expenses.byCategory.filter((row) => row.category === "Uncategorized");
    expect(uncategorized).toHaveLength(1);
    expect(uncategorized[0].amount).toBe(25);
  });
});

describe("mileage", () => {
  it("answers without a home base it can place", async () => {
    const res = await authed(request(app).get("/api/tax/mileage?year=2026")).expect(200);
    expect(res.body).toMatchObject({ year: 2026, rate: 0.725 });
  });
});
