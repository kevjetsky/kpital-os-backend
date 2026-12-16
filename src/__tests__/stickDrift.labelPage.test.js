// The label page with the order token in POST bodies (never in a URL), the
// short-lived PDF ticket, and Turnstile on the order form.
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";

const { default: app } = await import("../app.js");
const { Settings } = await import("../models/Settings.js");
const { StickDriftWorkOrder, StickDriftCounter } = await import("../models/StickDriftWorkOrder.js");
const { signLabelTicket, verifyLabelTicket } = await import("../stickDrift/workOrders/labelTicket.js");

const RECEIVING = { name: "We Fix Stick Drift", street: "500 Repair Ln", city: "Houston", state: "TX", zip: "77002", email: "shop@example.com" };

let mongod;
let ipSeq = 0;
const freshIp = () => `10.9.${(ipSeq >> 8) & 255}.${ipSeq++ & 255}`;
const pub = (method, path) => request(app)[method](`/api/public/stick-drift${path}`).set("X-Forwarded-For", freshIp());

const body = () => ({
  customer: { firstName: "Jane", lastName: "Gamer", phone: "(512) 555-0142", email: "jane@example.com" },
  returnAddress: { street1: "100 Congress Ave", city: "Austin", state: "TX", zip: "78701" },
  controller: { model: "PS5 DualSense", quantity: 1 },
});

beforeAll(async () => {
  mongod = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  process.env.JWT_SECRET = "test-secret-for-tests-only";
  await mongoose.connect(mongod.getUri());
});

afterAll(async () => {
  await mongoose.connection.close();
  await mongod.stop();
});

beforeEach(async () => {
  await mongoose.connection.dropDatabase();
  await Promise.all([StickDriftWorkOrder.syncIndexes(), StickDriftCounter.syncIndexes()]);
  const account = await Settings.create({ key: "main", email: "kev@example.com", emailVerified: true, passwordHash: "x" });
  process.env.STICK_DRIFT_ACCOUNT_ID = String(account._id);
  process.env.RECEIVING_ADDRESS = JSON.stringify(RECEIVING);
  process.env.STICK_DRIFT_FAKE_LABELS = "1";
  delete process.env.SHIPPO_API_KEY;
  delete process.env.STICK_DRIFT_TURNSTILE_SECRET;
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.STICK_DRIFT_FAKE_LABELS;
  delete process.env.STICK_DRIFT_TURNSTILE_SECRET;
});

describe("label page by token in the body", () => {
  it("shows the order and a PDF link that does not carry the token", async () => {
    const { token } = (await pub("post", "/work-orders").send(body())).body;
    const page = await pub("post", "/label/view").send({ token });
    expect(page.status).toBe(200);
    expect(page.body.postage.status).toBe("ready");
    expect(page.body.labelPdfPath).toMatch(/^\/public\/stick-drift\/label\/pdf\/[\w-]+\.[\w-]+\.[\w-]+$/);
    expect(page.body.labelPdfPath).not.toContain(token);

    const pdf = await request(app).get(`/api${page.body.labelPdfPath}`).set("X-Forwarded-For", freshIp());
    expect(pdf.status).toBe(200);
    expect(pdf.headers["content-type"]).toBe("application/pdf");
  });

  it("answers 404 for a token that is not an order", async () => {
    const res = await pub("post", "/label/view").send({ token: "x".repeat(43) });
    expect(res.status).toBe(404);
  });

  it("switches to self-ship and back by token in the body", async () => {
    const { token } = (await pub("post", "/work-orders").send(body())).body;
    const self = await pub("post", "/label/self-ship").send({ token });
    expect(self.status).toBe(200);
    expect(self.body.shipping).toBe("self");
    expect(self.body.labelPdfPath).toBeUndefined();
    const back = await pub("post", "/label/make").send({ token });
    expect(back.status).toBe(200);
    expect(back.body.shipping).toBe("prepaid");
  });
});

describe("label PDF tickets", () => {
  it("refuses forged, tampered and session-key-signed tickets", async () => {
    const { token } = (await pub("post", "/work-orders").send(body())).body;
    const order = await StickDriftWorkOrder.findOne({ token }).setOptions({ allowCrossAccount: true });
    const ticket = signLabelTicket(order);
    expect(verifyLabelTicket(ticket)).toBe(String(order._id));
    expect(verifyLabelTicket(`${ticket}x`)).toBeNull();
    const jwt = (await import("jsonwebtoken")).default;
    const withSessionKey = jwt.sign({ wo: String(order._id) }, process.env.JWT_SECRET, { audience: "stick-drift-label-pdf" });
    expect(verifyLabelTicket(withSessionKey)).toBeNull();
    const res = await pub("get", `/label/pdf/${withSessionKey}`);
    expect(res.status).toBe(404);
  });

  it("refuses an expired ticket", async () => {
    const { token } = (await pub("post", "/work-orders").send(body())).body;
    const order = await StickDriftWorkOrder.findOne({ token }).setOptions({ allowCrossAccount: true });
    vi.useFakeTimers({ now: Date.now(), toFake: ["Date"] });
    const ticket = signLabelTicket(order);
    vi.setSystemTime(Date.now() + 31 * 60 * 1000);
    expect(verifyLabelTicket(ticket)).toBeNull();
    vi.useRealTimers();
  });
});

describe("Turnstile on the order form", () => {
  it("takes orders without a check while no secret is set", async () => {
    expect((await pub("post", "/work-orders").send(body())).status).toBe(201);
  });

  it("requires a passing check once the secret is set", async () => {
    process.env.STICK_DRIFT_TURNSTILE_SECRET = "secret";
    const siteverify = vi.fn(async (_url, init) => ({
      json: async () => ({ success: new URLSearchParams(init.body).get("response") === "good" }),
    }));
    vi.stubGlobal("fetch", siteverify);
    expect((await pub("post", "/work-orders").send(body())).status).toBe(403);
    expect((await pub("post", "/work-orders").send({ ...body(), turnstileToken: "bad" })).status).toBe(403);
    expect((await pub("post", "/work-orders").send({ ...body(), turnstileToken: "good" })).status).toBe(201);
    expect(siteverify).toHaveBeenCalledWith("https://challenges.cloudflare.com/turnstile/v0/siteverify", expect.anything());
  });
});
