// "Log record" on a Stick Drift work order: one tap makes the Repair record the owner used to type by
// hand (saved stick drift service x controllers, postage line, TMR sticks from inventory), once.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import jwt from "jsonwebtoken";
import { MongoMemoryReplSet } from "mongodb-memory-server";

const { default: app } = await import("../app.js");
const { Settings } = await import("../models/Settings.js");
const { Entry } = await import("../models/Entry.js");
const { InventoryItem } = await import("../models/InventoryItem.js");
const { ReferenceOption } = await import("../models/ReferenceOption.js");
const { StickDriftWorkOrder, StickDriftCounter } = await import("../models/StickDriftWorkOrder.js");

const SITE = "https://we-fix-stick-drift.com";
const RECEIVING = { name: "We Fix Stick Drift", street: "500 Repair Ln", city: "Houston", state: "TX", zip: "77002" };

let mongod;
let account;
let token;
let ipSeq = 0;
let service;
let cheapSticks;
let otherSticks;

const body = (quantity = 2, extra = {}) => ({
  customer: { firstName: "Jane", lastName: "Gamer", phone: "(512) 555-0142", email: "jane@example.com" },
  returnAddress: { street1: "100 Congress Ave", street2: "Apt 4", city: "Austin", state: "TX", zip: "78701" },
  controller: { model: "PS5 DualSense", quantity },
  ...extra,
});

const freshIp = () => `10.8.${(ipSeq >> 8) & 255}.${ipSeq++ & 255}`;
const pub = (method, path = "") =>
  request(app)[method](`/api/public/stick-drift/work-orders${path}`).set("X-Forwarded-For", freshIp());
const admin = (method, path = "") =>
  request(app)[method](`/api/stick-drift/work-orders${path}`).set("Authorization", `Bearer ${token}`);
const setStatus = (number, status) => admin("post", `/${number}/status`).send({ status });
const scoped = (filter = {}) => ({ accountId: account._id, ...filter });

// A work order that has been fixed (status repaired).
async function fixedOrder(extra) {
  const { workOrderNumber } = (await pub("post").send(body(2, extra))).body;
  await setStatus(workOrderNumber, "arrived");
  await setStatus(workOrderNumber, "repaired");
  return workOrderNumber;
}

beforeAll(async () => {
  mongod = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  process.env.JWT_SECRET = "test-secret-for-tests-only";
  process.env.SITE_URL = SITE;
  await mongoose.connect(mongod.getUri());
});

afterAll(async () => {
  await mongoose.connection.close();
  await mongod.stop();
});

beforeEach(async () => {
  await mongoose.connection.dropDatabase();
  await Promise.all([StickDriftWorkOrder.syncIndexes(), StickDriftCounter.syncIndexes(), Entry.syncIndexes()]);
  process.env.RECEIVING_ADDRESS = JSON.stringify(RECEIVING);
  process.env.STICK_DRIFT_FAKE_LABELS = "1";
  delete process.env.SHIPPO_API_KEY;
  delete process.env.PRICE_CENTS;
  account = await Settings.create({ key: "main", email: "kev@example.com", emailVerified: true, passwordHash: "x" });
  process.env.STICK_DRIFT_ACCOUNT_ID = String(account._id);
  token = jwt.sign({ role: "owner", accountId: String(account._id) }, process.env.JWT_SECRET);
  const named = (name) => ({ accountId: account._id, kind: "product_service", name, normalizedName: name.toLowerCase(), optionType: "service", price: 30, cost: 0 });
  [service] = await ReferenceOption.create([
    named("Controllers Stick Drift Repair (Gaming Console )"),
    named("Full Cleaning"),
  ]);
  [cheapSticks, otherSticks] = await InventoryItem.create([
    { accountId: account._id, name: "TMR Sticks for PS5 (Blue) Aliexpress", sku: "TMR-PS5-ALI", quantity: 20, costPerUnit: 1.27 },
    { accountId: account._id, name: "TMR Sticks for PS5 (Blue)", sku: "107183138484", quantity: 30, costPerUnit: 3.22 },
    { accountId: account._id, name: "HDMI Port PS5", sku: "HDMI-V21", quantity: 9, costPerUnit: 2 },
  ]);
});

describe("record preview", () => {
  it("can't log before the controller is fixed", async () => {
    const { workOrderNumber } = (await pub("post").send(body())).body;
    const res = await admin("get", `/${workOrderNumber}/record`);
    expect(res.status).toBe(200);
    expect(res.body.canLog).toBe(false);
    expect((await admin("post", `/${workOrderNumber}/record`).send({})).status).toBe(409);
  });

  it("shows the lines, the postage and the suggested sticks", async () => {
    const number = await fixedOrder();
    const res = await admin("get", `/${number}/record`);
    expect(res.body).toMatchObject({
      canLog: true,
      logged: null,
      serviceFound: true,
      expense: 7.12,
      paidAlready: false,
      lines: [
        { productServiceOptionId: String(service._id), name: "Controllers Stick Drift Repair (Gaming Console )", quantity: 2, unitPrice: 40 },
        { name: "USPS postage to us (prepaid label)", quantity: 1, unitPrice: 7.12 },
      ],
    });
    // Only stick parts are offered; with no history, the PS5 sticks with the most in stock.
    expect(res.body.parts.choices.map((c) => c.sku)).toEqual(["107183138484", "TMR-PS5-ALI"]);
    expect(res.body.parts.suggested).toEqual({ itemId: String(otherSticks._id), quantity: 4 });
  });

  it("suggests the sticks last used on a record", async () => {
    await Entry.create({ accountId: account._id, date: new Date("2026-11-01"), type: "Repair", income: 30, inventoryUsage: [{ itemId: cheapSticks._id, quantity: 2, costPerUnit: 1.27, totalCost: 2.54 }] });
    const number = await fixedOrder();
    expect((await admin("get", `/${number}/record`)).body.parts.suggested).toEqual({ itemId: String(cheapSticks._id), quantity: 4 });
  });
});

describe("log record", () => {
  it("makes the Repair record with the service, postage, sticks and customer, once", async () => {
    const number = await fixedOrder();
    const res = await admin("post", `/${number}/record`).send({ inventoryItemId: String(cheapSticks._id) });
    expect(res.status).toBe(201);
    expect(res.body.record).toMatchObject({ invoiceNumber: expect.stringMatching(/^INV-\d+$/), income: 87.12, status: "Completed" });
    expect(res.body.workOrder.record).toMatchObject({ invoiceNumber: res.body.record.invoiceNumber, entryId: res.body.record.entryId });

    const entry = await Entry.findOne(scoped({ _id: res.body.record.entryId })).lean();
    expect(entry).toMatchObject({
      type: "Repair",
      income: 87.12,
      inventoryCost: 5.08,
      status: "Completed",
      jobStatus: "Done",
      customerName: "Jane Gamer",
      customerPhone: "+1 (512) 555-0142",
      customerEmail: "jane@example.com",
      customerReference: "We Fix Stick Drift",
      customerAddress: "",
      deviceModel: "PS5 DualSense",
      problemReported: "Stick drift",
      suppressSms: true,
      productServiceOptionId: service._id,
    });
    expect(entry.expense).toBeCloseTo(12.2, 2);
    expect(entry.items).toHaveLength(2);
    expect(entry.notes).toMatch(/WFSD-1001/);
    expect(entry.notes).toMatch(/100 Congress Ave Apt 4, Austin, TX 78701/);
    expect(entry.warrantyNumber).toMatch(/^[A-Z0-9]{6}$/);
    expect(entry.customerOptionId).toBeTruthy();
    expect((await InventoryItem.findOne(scoped({ _id: cheapSticks._id })).lean()).quantity).toBe(16);

    const again = await admin("post", `/${number}/record`).send({ inventoryItemId: String(cheapSticks._id) });
    expect(again.status).toBe(409);
    expect(again.body.message).toMatch(/Already logged as INV-/);
    expect(await Entry.countDocuments(scoped())).toBe(1);
    expect((await admin("get", `/${number}/record`)).body).toMatchObject({ canLog: false, logged: { invoiceNumber: entry.invoiceNumber } });
  });

  it("logs it Paid with the payment method", async () => {
    const number = await fixedOrder();
    await setStatus(number, "paid");
    expect((await admin("get", `/${number}/record`)).body.paidAlready).toBe(true);
    const res = await admin("post", `/${number}/record`).send({ inventoryItemId: null, paymentMethod: "Zelle" });
    expect(res.status).toBe(201);
    const entry = await Entry.findOne(scoped({ _id: res.body.record.entryId })).lean();
    expect(entry).toMatchObject({ status: "Paid", paymentMethod: "Zelle", inventoryCost: 0 });
    expect(entry.inventoryUsage).toEqual([]);
  });

  it("refuses a payment method the app doesn't know", async () => {
    const number = await fixedOrder();
    expect((await admin("post", `/${number}/record`).send({ paymentMethod: "Bitcoin" })).status).toBe(400);
    expect(await Entry.countDocuments(scoped())).toBe(0);
  });

  it("has no postage line when the customer shipped it themselves", async () => {
    const number = await fixedOrder({ shipping: "self" });
    const res = await admin("post", `/${number}/record`).send({});
    const entry = await Entry.findOne(scoped({ _id: res.body.record.entryId })).lean();
    expect(entry.items.map((i) => i.name)).toEqual(["Controllers Stick Drift Repair (Gaming Console )"]);
    expect(entry).toMatchObject({ income: 80, expense: 0 });
  });

  it("adds the return label bought in the app to the expense", async () => {
    const number = await fixedOrder();
    expect((await admin("post", `/${number}/return-label`).send({})).status).toBe(200);
    const res = await admin("post", `/${number}/record`).send({});
    const entry = await Entry.findOne(scoped({ _id: res.body.record.entryId })).lean();
    expect(entry.expense).toBeCloseTo(14.24, 2);
    expect(entry.notes).toMatch(/Return tracking: USPS 9400TEST/);
  });

  it("says when there aren't enough sticks, and can log after", async () => {
    const number = await fixedOrder();
    const res = await admin("post", `/${number}/record`).send({ inventoryItemId: String(cheapSticks._id), partsQuantity: 50 });
    expect(res.status).toBe(400);
    expect(res.body.message).toBeTruthy();
    expect(await Entry.countDocuments(scoped())).toBe(0);
    expect((await admin("post", `/${number}/record`).send({ inventoryItemId: String(cheapSticks._id) })).status).toBe(201);
  });

  it("can log again after the record was deleted from Records", async () => {
    const number = await fixedOrder();
    const first = await admin("post", `/${number}/record`).send({});
    await Entry.deleteOne(scoped({ _id: first.body.record.entryId }));
    expect((await admin("get", `/${number}/record`)).body.canLog).toBe(true);
    expect((await admin("post", `/${number}/record`).send({})).status).toBe(201);
  });

  it("names the line itself when no stick drift service is saved", async () => {
    await ReferenceOption.deleteOne(scoped({ _id: service._id }));
    const number = await fixedOrder();
    const res = await admin("post", `/${number}/record`).send({});
    const entry = await Entry.findOne(scoped({ _id: res.body.record.entryId })).lean();
    expect(entry.items[0]).toMatchObject({ name: "Stick drift repair (mail-in)", quantity: 2, unitPrice: 40 });
  });

  it("logs only one record on a double tap", async () => {
    const number = await fixedOrder();
    const [a, b] = await Promise.all([admin("post", `/${number}/record`).send({}), admin("post", `/${number}/record`).send({})]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect(await Entry.countDocuments(scoped())).toBe(1);
  });
});
