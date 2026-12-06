// Prepaid USPS labels on Stick Drift work orders, with Shippo replaced by a stub: the inbound label is
// a scan-based return label bought when the form is sent, the owner can buy the label back, unused
// labels are never refunded (Shippo charges them only if scanned), a return label that never shipped is
// refunded on delete, and the PDFs come through our own routes.
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import jwt from "jsonwebtoken";
import { MongoMemoryReplSet } from "mongodb-memory-server";

const { default: app } = await import("../app.js");
const { Settings } = await import("../models/Settings.js");
const { StickDriftWorkOrder, StickDriftCounter } = await import("../models/StickDriftWorkOrder.js");
const { setPostageFetch, parcelFor } = await import("../stickDrift/postage.js");
const { postageMode } = await import("../stickDrift/config.js");

const SITE = "https://we-fix-stick-drift.com";
const RECEIVING = { name: "We Fix Stick Drift", street: "500 Repair Ln", city: "Houston", state: "TX", zip: "77002" };
const PDF = Buffer.from("%PDF-1.4 real label");

let mongod;
let account;
let token;
let ipSeq = 0;
let calls;
let shippo;

const body = (quantity = 1) => ({
  customer: { firstName: "Jane", lastName: "Gamer", phone: "(512) 555-0142", email: "jane@example.com" },
  returnAddress: { street1: "100 Congress Ave", street2: "Apt 4", city: "Austin", state: "TX", zip: "78701" },
  controller: { model: "PS5 DualSense", quantity },
});

const freshIp = () => `10.9.${(ipSeq >> 8) & 255}.${ipSeq++ & 255}`;
const pub = (method, path = "") =>
  request(app)[method](`/api/public/stick-drift/work-orders${path}`).set("X-Forwarded-For", freshIp());
const admin = (method, path = "") =>
  request(app)[method](`/api/stick-drift/work-orders${path}`).set("Authorization", `Bearer ${token}`);
const setStatus = (number, status, extra = {}) => admin("post", `/${number}/status`).send({ status, ...extra });

const json = (status, data) => ({ ok: status < 400, status, json: async () => data, arrayBuffer: async () => new ArrayBuffer(0) });
const rate = (token, amount, id = `rate_${token}`) => ({
  object_id: id,
  amount,
  currency: "USD",
  provider: "USPS",
  servicelevel: { token, name: token === "usps_ground_advantage" ? "Ground Advantage" : "Priority Mail" },
  estimated_days: 3,
});

// A Shippo stand-in. Each test can change what it answers through `shippo`.
function stubShippo() {
  calls = [];
  let labels = 0;
  shippo = {
    rates: [rate("usps_priority", "9.80"), rate("usps_ground_advantage", "7.12")],
    shipmentMessages: [],
    transactionStatus: "SUCCESS",
    transactionMessages: [{ text: "Carrier timeout" }],
    labelDownload: 200,
    failNetwork: false,
  };
  setPostageFetch(async (url, init = {}) => {
    const parsed = new URL(url);
    const sent = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method: init.method || "GET", path: parsed.pathname, body: sent, auth: init.headers?.Authorization });
    if (shippo.failNetwork) throw new TypeError("fetch failed");
    if (parsed.hostname === "labels.example") {
      if (shippo.labelDownload !== 200) return json(shippo.labelDownload, {});
      return { ok: true, status: 200, arrayBuffer: async () => PDF.buffer.slice(PDF.byteOffset, PDF.byteOffset + PDF.length) };
    }
    if (parsed.pathname === "/shipments/") {
      return json(201, { object_id: "shp_1", rates: shippo.rates, messages: shippo.shipmentMessages });
    }
    if (parsed.pathname === "/transactions/") {
      labels += 1;
      if (shippo.transactionStatus !== "SUCCESS") {
        return json(201, { object_id: `txn_${labels}`, status: "ERROR", messages: shippo.transactionMessages });
      }
      return json(201, {
        object_id: `txn_${labels}`,
        status: "SUCCESS",
        tracking_number: `92055000000000000000${labels}`,
        tracking_url_provider: `https://tools.usps.com/go/TrackConfirmAction?tLabels=${labels}`,
        label_url: `https://labels.example/label-${labels}.pdf`,
        test: false,
      });
    }
    if (parsed.pathname.startsWith("/transactions/txn_")) {
      return json(200, { object_id: parsed.pathname.split("/")[2], label_url: "https://labels.example/fresh.pdf" });
    }
    if (parsed.pathname.startsWith("/rates/")) {
      return json(200, rate("usps_ground_advantage", "6.95", parsed.pathname.split("/")[2]));
    }
    if (parsed.pathname === "/refunds/") return json(201, { status: shippo.refundStatus || "QUEUED", transaction: sent.transaction });
    return json(404, { detail: "not stubbed" });
  });
}

const shippoCalls = (path) => calls.filter((c) => c.path === path);

beforeAll(async () => {
  mongod = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  process.env.JWT_SECRET = "test-secret-for-tests-only";
  process.env.SITE_URL = SITE;
  await mongoose.connect(mongod.getUri());
});

afterAll(async () => {
  setPostageFetch();
  await mongoose.connection.close();
  await mongod.stop();
});

beforeEach(async () => {
  await mongoose.connection.dropDatabase();
  await Promise.all([StickDriftWorkOrder.syncIndexes(), StickDriftCounter.syncIndexes()]);
  process.env.RECEIVING_ADDRESS = JSON.stringify({ ...RECEIVING, phone: "+13465550100", email: "shop@example.com" });
  process.env.SHIPPO_API_KEY = "shippo_test_key";
  delete process.env.STICK_DRIFT_FAKE_LABELS;
  delete process.env.STICK_DRIFT_PREPAID_LABELS;
  delete process.env.PRICE_CENTS;
  account = await Settings.create({ key: "main", email: "kev@example.com", emailVerified: true, passwordHash: "x" });
  process.env.STICK_DRIFT_ACCOUNT_ID = String(account._id);
  token = jwt.sign({ role: "owner", accountId: String(account._id) }, process.env.JWT_SECRET);
  stubShippo();
});

afterEach(() => setPostageFetch());

describe("postage mode", () => {
  it("is on with a Shippo key, off without one or when switched off, and fake when asked", () => {
    expect(postageMode({ SHIPPO_API_KEY: "k" })).toBe("shippo");
    expect(postageMode({})).toBe("");
    expect(postageMode({ SHIPPO_API_KEY: "k", STICK_DRIFT_PREPAID_LABELS: "false" })).toBe("");
    expect(postageMode({ STICK_DRIFT_FAKE_LABELS: "1" })).toBe("fake");
  });

  it("sizes the box and weight by how many controllers", () => {
    expect(parcelFor(1)).toMatchObject({ length: 10, width: 8, height: 5, weightLb: 1.5 });
    expect(parcelFor(3)).toMatchObject({ length: 12, width: 10, height: 6, weightLb: 3.5 });
    expect(parcelFor(6)).toMatchObject({ length: 14, width: 12, height: 8 });
    expect(parcelFor(20)).toMatchObject({ length: 18, width: 14, height: 10, weightLb: 20.5 });
  });
});

describe("inbound prepaid label", () => {
  it("buys a scan-based USPS Ground Advantage return label when the form is sent", async () => {
    const res = await pub("post").set("Origin", SITE).send(body(2));
    expect(res.status).toBe(201);

    const [shipment] = shippoCalls("/shipments/");
    expect(shipment.auth).toBe("ShippoToken shippo_test_key");
    expect(shipment.body.extra).toEqual({ is_return: true });
    // Shippo swaps the addresses on return labels, so they go in as us -> customer.
    // USPS labels need an email on our side: Shippo refuses the label without one.
    expect(shipment.body.address_from).toMatchObject({ name: "We Fix Stick Drift", company: "WFSD-1001", street1: "500 Repair Ln", zip: "77002", country: "US", email: "shop@example.com" });
    expect(shipment.body.address_to).toMatchObject({ name: "Jane Gamer", street1: "100 Congress Ave", street2: "Apt 4", zip: "78701", phone: "+15125550142" });
    expect(shipment.body.parcels).toEqual([{ length: "10", width: "8", height: "5", distance_unit: "in", weight: "2.5", mass_unit: "lb" }]);

    const [transaction] = shippoCalls("/transactions/");
    expect(transaction.body).toEqual({ rate: "rate_usps_ground_advantage", label_file_type: "PDF_4x6", metadata: "WFSD-1001 inbound", async: false });

    const saved = await StickDriftWorkOrder.findOne({ accountId: account._id }).lean();
    expect(saved.postage).toMatchObject({
      status: "ready",
      carrier: "USPS",
      service: "Ground Advantage",
      trackingNumber: "920550000000000000001",
      transactionId: "txn_1",
      amountCents: 712,
      test: false,
    });
  });

  it("shows the label on the label page without Shippo links or ids", async () => {
    const created = (await pub("post").send(body())).body;
    const res = await pub("get", `/${created.token}`).set("Origin", SITE);
    expect(res.body.postage).toEqual({
      status: "ready",
      carrier: "USPS",
      service: "Ground Advantage",
      trackingNumber: "920550000000000000001",
      trackingUrl: "https://tools.usps.com/go/TrackConfirmAction?tLabels=1",
      amountCents: 712,
      test: false,
      boxSize: "10 x 8 x 5 in",
    });
    expect(JSON.stringify(res.body)).not.toMatch(/txn_|labels\.example|shp_/);
    // The receiving phone is for USPS, not the public page.
    expect(res.body.shipTo).toEqual(RECEIVING);
  });

  it("serves the label PDF by token, and refreshes an expired Shippo link", async () => {
    const created = (await pub("post").send(body())).body;
    const res = await pub("get", `/${created.token}/label.pdf`).buffer(true).parse((r, cb) => {
      const chunks = [];
      r.on("data", (c) => chunks.push(c));
      r.on("end", () => cb(null, Buffer.concat(chunks)));
    });
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toBe("application/pdf");
    expect(res.headers["content-disposition"]).toBe('inline; filename="usps-label-WFSD-1001.pdf"');
    expect(res.headers["content-security-policy"]).toBeUndefined();
    expect(res.body.equals(PDF)).toBe(true);

    shippo.labelDownload = 403;
    calls = [];
    const again = await pub("get", `/${created.token}/label.pdf`);
    // Stored link refused, so the transaction is read for a fresh one (also refused here).
    expect(calls.map((c) => c.path)).toEqual(["/label-1.pdf", "/transactions/txn_1", "/fresh.pdf"]);
    expect(again.status).toBe(502);
    expect(again.body.code).toBe("label_unavailable");

    shippo.labelDownload = 200;
    calls = [];
    const fresh = await pub("get", `/${created.token}/label.pdf`);
    expect(fresh.status).toBe(200);
    // Downloads work again straight from the stored link, which is kept.
    const saved = await StickDriftWorkOrder.findOne({ accountId: account._id }).lean();
    expect(saved.postage.labelUrl).toBe("https://labels.example/label-1.pdf");
  });

  it("answers 404 for the PDF when there is no prepaid label", async () => {
    process.env.STICK_DRIFT_PREPAID_LABELS = "false";
    const created = (await pub("post").send(body())).body;
    expect(calls).toEqual([]);
    expect((await pub("get", `/${created.token}/label.pdf`)).status).toBe(404);
    expect((await pub("get", `/${created.token}`)).body.postage.status).toBe("none");
  });

  it("refuses an address USPS has no rate for, without saving anything", async () => {
    shippo.rates = [];
    shippo.shipmentMessages = [{ text: "Address not found" }];
    const res = await pub("post").send(body());
    expect(res.status).toBe(422);
    expect(res.body.code).toBe("address_rejected");
    expect(res.body.message).toMatch(/street, city, state and ZIP/);
    expect(await StickDriftWorkOrder.countDocuments({ accountId: account._id })).toBe(0);
  });

  it("falls back to the cheapest USPS rate when Ground Advantage is not offered", async () => {
    shippo.rates = [rate("usps_priority_express", "31.00"), rate("usps_priority", "9.80")];
    await pub("post").send(body());
    expect(shippoCalls("/transactions/")[0].body.rate).toBe("rate_usps_priority");
  });

  it("keeps the order when Shippo is down, and the customer can try the label again", async () => {
    shippo.failNetwork = true;
    const created = await pub("post").send(body());
    expect(created.status).toBe(201);
    const page = await pub("get", `/${created.body.token}`);
    expect(page.body.postage.status).toBe("failed");

    shippo.failNetwork = false;
    const retried = await pub("post", `/${created.body.token}/label`).set("Origin", SITE);
    expect(retried.status).toBe(200);
    expect(retried.body.postage).toMatchObject({ status: "ready", amountCents: 712 });

    // A working label cannot be bought twice.
    expect((await pub("post", `/${created.body.token}/label`)).status).toBe(409);
    expect(shippoCalls("/transactions/")).toHaveLength(1);
  });

  it("records a label Shippo refused as failed, and the owner can make it again", async () => {
    shippo.transactionStatus = "ERROR";
    const { workOrderNumber } = (await pub("post").send(body())).body;
    const order = (await admin("get", `/${workOrderNumber}`)).body;
    expect(order.postage).toMatchObject({ status: "failed", error: expect.stringMatching(/Carrier timeout/) });

    const stillFailing = await admin("post", `/${workOrderNumber}/label`);
    expect(stillFailing.status).toBe(502);

    shippo.transactionStatus = "SUCCESS";
    const made = await admin("post", `/${workOrderNumber}/label`);
    expect(made.status).toBe(200);
    expect(made.body.postage.status).toBe("ready");
    expect((await admin("post", `/${workOrderNumber}/label`)).status).toBe(409);
  });

  it("doesn't blame the customer's address when Shippo complains about ours", async () => {
    shippo.transactionStatus = "ERROR";
    shippo.transactionMessages = [{ source: "USPS", code: "user_input_problem", text: 'Attribute "address_from.email" must not be empty.' }];
    const created = await pub("post").send(body());
    expect(created.status).toBe(201);
    const order = (await admin("get", `/${created.body.workOrderNumber}`)).body;
    expect(order.postage).toMatchObject({ status: "failed", error: expect.stringMatching(/address_from\.email/) });

    const retry = await pub("post", `/${created.body.token}/label`);
    expect(retry.status).not.toBe(422);
    expect(retry.body.message || "").not.toMatch(/address on this order/);
  });

  // Shippo charges a return label only if USPS scans it, and refuses refunds for them.
  it("never asks Shippo to refund the inbound label, on cancel or delete", async () => {
    const { workOrderNumber } = (await pub("post").send(body())).body;
    const res = await setStatus(workOrderNumber, "cancelled");
    expect(res.status).toBe(200);
    expect(res.body.postage.status).toBe("ready");
    expect((await admin("delete", `/${workOrderNumber}`)).body).toEqual({ deleted: true, workOrderNumber, labelsRefunded: false });
    expect(shippoCalls("/refunds/")).toHaveLength(0);
  });

  it("refunds a return label that never shipped when the order is deleted", async () => {
    const { workOrderNumber } = (await pub("post").send(body())).body;
    await setStatus(workOrderNumber, "arrived");
    await setStatus(workOrderNumber, "repaired");
    expect((await admin("post", `/${workOrderNumber}/return-label`).send({})).status).toBe(200);
    const res = await admin("delete", `/${workOrderNumber}`);
    expect(res.body).toEqual({ deleted: true, workOrderNumber, labelsRefunded: true });
    expect(shippoCalls("/refunds/").map((c) => c.body.transaction)).toEqual(["txn_2"]);
  });

  it("doesn't report a refund Shippo refused", async () => {
    const { workOrderNumber } = (await pub("post").send(body())).body;
    await setStatus(workOrderNumber, "arrived");
    await setStatus(workOrderNumber, "repaired");
    await admin("post", `/${workOrderNumber}/return-label`).send({});
    shippo.refundStatus = "ERROR";
    expect((await admin("delete", `/${workOrderNumber}`)).body.labelsRefunded).toBe(false);
  });

  it("makes fake labels without calling Shippo when STICK_DRIFT_FAKE_LABELS is on", async () => {
    process.env.STICK_DRIFT_FAKE_LABELS = "1";
    delete process.env.SHIPPO_API_KEY;
    const created = (await pub("post").send(body())).body;
    const page = await pub("get", `/${created.token}`);
    expect(page.body.postage).toMatchObject({ status: "ready", test: true, amountCents: 712 });
    const pdf = await pub("get", `/${created.token}/label.pdf`);
    expect(pdf.status).toBe(200);
    expect(calls).toEqual([]);
  });
});

describe("shipping choice", () => {
  it("defaults to the prepaid label when the form sends no choice", async () => {
    const created = (await pub("post").send(body())).body;
    const page = (await pub("get", `/${created.token}`)).body;
    expect(page).toMatchObject({ shipping: "prepaid", prepaidAvailable: true, postage: { status: "ready" } });
  });

  it("buys no label when the customer ships it themselves", async () => {
    const created = await pub("post").send({ ...body(), shipping: "self" });
    expect(created.status).toBe(201);
    const page = (await pub("get", `/${created.body.token}`)).body;
    expect(page).toMatchObject({ shipping: "self", prepaidAvailable: true, postage: { status: "none", amountCents: 0 } });
    expect(calls).toEqual([]);
    const order = (await admin("get", `/${created.body.workOrderNumber}`)).body;
    expect(order.shipping).toBe("self");
  });

  it("refuses a choice that is neither", async () => {
    const res = await pub("post").send({ ...body(), shipping: "drone" });
    expect(res.status).toBe(400);
    expect(await StickDriftWorkOrder.countDocuments({ accountId: account._id })).toBe(0);
  });

  it("lets a customer who chose to ship it themselves get the prepaid label instead", async () => {
    const { token: t } = (await pub("post").send({ ...body(), shipping: "self" })).body;
    const switched = await pub("post", `/${t}/label`).set("Origin", SITE);
    expect(switched.status).toBe(200);
    expect(switched.body).toMatchObject({ shipping: "prepaid", postage: { status: "ready", amountCents: 712 } });
    expect(shippoCalls("/transactions/")).toHaveLength(1);
  });

  it("tells the customer to message us when USPS rejects the address of an order that had no label", async () => {
    const { token: t } = (await pub("post").send({ ...body(), shipping: "self" })).body;
    shippo.rates = [];
    shippo.shipmentMessages = [{ source: "USPS", code: "Address Not Found", text: "Address not found" }];
    const res = await pub("post", `/${t}/label`);
    expect(res.status).toBe(422);
    expect(res.body.message).toMatch(/Message us/);
    expect((await pub("get", `/${t}`)).body).toMatchObject({ shipping: "self", postage: { status: "none" } });
  });

  it("lets a customer switch to shipping it themselves and back, keeping the one label", async () => {
    const { token: t, workOrderNumber } = (await pub("post").send(body())).body;
    const res = await pub("post", `/${t}/self-ship`).set("Origin", SITE);
    expect(res.status).toBe(200);
    expect(res.body.shipping).toBe("self");
    // Nothing to cancel: the label costs nothing unless USPS scans it.
    expect(shippoCalls("/refunds/")).toHaveLength(0);
    // Asking twice changes nothing more.
    expect((await pub("post", `/${t}/self-ship`)).status).toBe(200);
    // And they can change their mind back to the same label, without buying another.
    const again = await pub("post", `/${t}/label`);
    expect(again.body).toMatchObject({ shipping: "prepaid", postage: { status: "ready" } });
    expect((await admin("get", `/${workOrderNumber}`)).body.postage.transactionId).toBe("txn_1");
    expect(shippoCalls("/transactions/")).toHaveLength(1);
  });

  it("switches to shipping it themselves and back even while Shippo is down", async () => {
    const { token: t, workOrderNumber } = (await pub("post").send(body())).body;
    shippo.failNetwork = true;
    const res = await pub("post", `/${t}/self-ship`);
    expect(res.status).toBe(200);
    expect(res.body.shipping).toBe("self");
    expect((await admin("get", `/${workOrderNumber}`)).body.postage.status).toBe("ready");

    const back = await pub("post", `/${t}/label`);
    expect(back.status).toBe(200);
    expect(back.body).toMatchObject({ shipping: "prepaid", postage: { status: "ready" } });
    expect(shippoCalls("/transactions/")).toHaveLength(1);
    expect((await pub("post", `/${t}/label`)).status).toBe(409);
  });

  it("can't change how it ships once the controller has arrived", async () => {
    const { token: t, workOrderNumber } = (await pub("post").send({ ...body(), shipping: "self" })).body;
    await setStatus(workOrderNumber, "arrived");
    expect((await pub("post", `/${t}/label`)).status).toBe(409);
    expect((await pub("post", `/${t}/self-ship`)).status).toBe(409);
    expect(calls).toEqual([]);
  });

  it("lets the owner make a label for an order the customer was shipping themselves", async () => {
    const { workOrderNumber } = (await pub("post").send({ ...body(), shipping: "self" })).body;
    const made = await admin("post", `/${workOrderNumber}/label`);
    expect(made.status).toBe(200);
    expect(made.body).toMatchObject({ shipping: "prepaid", postage: { status: "ready" } });
  });

  it("offers no prepaid label on the page when prepaid labels are off", async () => {
    process.env.STICK_DRIFT_PREPAID_LABELS = "false";
    const { token: t } = (await pub("post").send(body())).body;
    expect((await pub("get", `/${t}`)).body).toMatchObject({ prepaidAvailable: false, postage: { status: "none" } });
    expect(calls).toEqual([]);
  });
});

describe("return label (owner)", () => {
  async function repairedOrder(quantity = 1) {
    const { workOrderNumber } = (await pub("post").send(body(quantity))).body;
    await setStatus(workOrderNumber, "arrived");
    await setStatus(workOrderNumber, "repaired");
    calls = [];
    return workOrderNumber;
  }

  it("is refused before the repair", async () => {
    const { workOrderNumber } = (await pub("post").send(body())).body;
    const res = await admin("post", `/${workOrderNumber}/return-label/quote`);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("return_label_too_early");
  });

  it("quotes without buying, then buys the quoted rate and saves the return tracking", async () => {
    const workOrderNumber = await repairedOrder(3);
    const quote = await admin("post", `/${workOrderNumber}/return-label/quote`);
    expect(quote.status).toBe(200);
    expect(quote.body).toEqual({ rateId: "rate_usps_ground_advantage", amountCents: 712, service: "Ground Advantage", estimatedDays: 3 });
    const [shipment] = shippoCalls("/shipments/");
    expect(shipment.body.extra).toEqual({});
    expect(shipment.body.address_from).toMatchObject({ name: "We Fix Stick Drift", company: "", zip: "77002" });
    expect(shipment.body.address_to).toMatchObject({ name: "Jane Gamer", zip: "78701" });
    expect(shipment.body.parcels[0]).toMatchObject({ length: "12", weight: "3.5" });
    expect(shippoCalls("/transactions/")).toHaveLength(0);

    const bought = await admin("post", `/${workOrderNumber}/return-label`).send({ rateId: quote.body.rateId });
    expect(bought.status).toBe(200);
    expect(calls.map((c) => c.path)).toContain("/rates/rate_usps_ground_advantage");
    expect(bought.body.returnPostage).toMatchObject({ status: "ready", amountCents: 695, carrier: "USPS" });
    expect(bought.body.returnTracking).toEqual({ carrier: "USPS", number: bought.body.returnPostage.trackingNumber });
    expect(bought.body.returnLabelBuyingAt).toBeNull();

    // Paid, then shipped back on the saved tracking with no extra input.
    await setStatus(workOrderNumber, "paid");
    expect((await setStatus(workOrderNumber, "shipped_back")).status).toBe(200);
  });

  it("buys only one return label, even on a double tap", async () => {
    const workOrderNumber = await repairedOrder();
    const [a, b] = await Promise.all([
      admin("post", `/${workOrderNumber}/return-label`).send({}),
      admin("post", `/${workOrderNumber}/return-label`).send({}),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(shippoCalls("/transactions/")).toHaveLength(1);
    expect((await admin("post", `/${workOrderNumber}/return-label`).send({})).body.code).toBe("return_label_exists");
  });

  it("reports a Shippo failure and lets the owner try again", async () => {
    const workOrderNumber = await repairedOrder();
    shippo.transactionStatus = "ERROR";
    const failed = await admin("post", `/${workOrderNumber}/return-label`).send({});
    expect(failed.status).toBe(502);
    expect(failed.body.code).toBe("label_failed");
    shippo.transactionStatus = "SUCCESS";
    expect((await admin("post", `/${workOrderNumber}/return-label`).send({})).status).toBe(200);
  });

  it("serves the return label PDF to the owner only", async () => {
    const workOrderNumber = await repairedOrder();
    expect((await admin("get", `/${workOrderNumber}/return-label.pdf`)).status).toBe(404);
    await admin("post", `/${workOrderNumber}/return-label`).send({});
    const pdf = await admin("get", `/${workOrderNumber}/return-label.pdf`);
    expect(pdf.status).toBe(200);
    expect(pdf.headers["content-disposition"]).toBe(`inline; filename="usps-return-${workOrderNumber}.pdf"`);
    expect((await request(app).get(`/api/stick-drift/work-orders/${workOrderNumber}/return-label.pdf`)).status).toBe(401);
  });

  it("lists through POST /query with the search in the body", async () => {
    await pub("post").send(body());
    const res = await admin("post", "/query").send({ q: "Jane 555" });
    expect(res.status).toBe(200);
    expect(res.body.workOrders).toHaveLength(1);
    expect(res.body.counts.label_created).toBe(1);
  });
});
