// Machine tokens with a scope (the label printer) reach only the calls their
// scope lists; the owner's own token still reaches everything.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import jwt from "jsonwebtoken";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { scopeAllows } from "../auth/scopes.js";

const { default: app } = await import("../app.js");
const { Settings } = await import("../models/Settings.js");

let mongod;
let owner;
let printer;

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
  const account = await Settings.create({ key: "main", email: "kev@example.com", emailVerified: true, passwordHash: "x" });
  process.env.STICK_DRIFT_ACCOUNT_ID = String(account._id);
  owner = jwt.sign({ role: "owner", accountId: String(account._id) }, process.env.JWT_SECRET);
  printer = jwt.sign({ role: "printer", accountId: String(account._id), scope: ["stickdrift:printer"] }, process.env.JWT_SECRET);
});

const as = (token, method, path) => request(app)[method](path).set("Authorization", `Bearer ${token}`);

describe("scopeAllows", () => {
  it("lets the printer list, read, note and print, and nothing else", () => {
    const printerScope = ["stickdrift:printer"];
    expect(scopeAllows(printerScope, "GET", "/api/stick-drift/work-orders?limit=20")).toBe(true);
    expect(scopeAllows(printerScope, "GET", "/api/stick-drift/work-orders/WFSD-1004")).toBe(true);
    expect(scopeAllows(printerScope, "POST", "/api/stick-drift/work-orders/WFSD-1004/notes")).toBe(true);
    expect(scopeAllows(printerScope, "GET", "/api/stick-drift/work-orders/WFSD-1004/return-label.pdf")).toBe(true);
    expect(scopeAllows(printerScope, "DELETE", "/api/stick-drift/work-orders/WFSD-1004")).toBe(false);
    expect(scopeAllows(printerScope, "POST", "/api/stick-drift/work-orders/WFSD-1004/status")).toBe(false);
    expect(scopeAllows(printerScope, "GET", "/api/entries")).toBe(false);
    expect(scopeAllows(printerScope, "GET", "/api/stick-drift/work-orders/../../entries")).toBe(false);
    expect(scopeAllows(printerScope, "GET", "/API/STICK-DRIFT/work-orders")).toBe(false);
  });

  it("treats no scope as the owner and an unknown or empty scope as nothing", () => {
    expect(scopeAllows(undefined, "GET", "/api/entries")).toBe(true);
    expect(scopeAllows([], "GET", "/api/stick-drift/work-orders")).toBe(false);
    expect(scopeAllows(["admin"], "GET", "/api/entries")).toBe(false);
    expect(scopeAllows("stickdrift:printer", "GET", "/api/stick-drift/work-orders")).toBe(false);
    expect(scopeAllows(["__proto__"], "GET", "/api/entries")).toBe(false);
  });
});

describe("requireAuth with a scoped token", () => {
  it("reaches the work order list", async () => {
    const res = await as(printer, "get", "/api/stick-drift/work-orders");
    expect(res.status).toBe(200);
  });

  it("is refused everywhere else", async () => {
    for (const [method, path] of [
      ["get", "/api/entries"],
      ["get", "/api/backup"],
      ["post", "/api/auth/logout-all"],
      ["get", "/api/stick-drift/config"],
      ["delete", "/api/stick-drift/work-orders/WFSD-1001"]
    ]) {
      const res = await as(printer, method, path);
      expect(res.status, `${method} ${path}`).toBe(403);
    }
  });

  it("leaves the owner's token alone", async () => {
    expect((await as(owner, "get", "/api/entries")).status).toBe(200);
    expect((await as(owner, "get", "/api/stick-drift/config")).status).toBe(200);
  });
});
