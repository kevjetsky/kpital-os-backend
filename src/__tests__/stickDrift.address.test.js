// Return-address suggestions for the We Fix Stick Drift order form: the same free lookups the booking
// page uses (Census exact match, Photon streets), but across the whole US. The services are stubbed.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import request from "supertest";
import app from "../app.js";
import { clearGeoCache } from "../services/geoService.js";
import { suggestReturnAddresses } from "../stickDrift/addressSuggestions.js";

const SITE = "https://stick-drift.test";

const censusMatch = (matchedAddress, city, state, zip) => ({
  result: { addressMatches: [{ matchedAddress, coordinates: { x: -87.6, y: 41.9 }, addressComponents: { city, state, zip } }] },
});
const noCensusMatch = { result: { addressMatches: [] } };
const photonFeature = (properties) => ({
  type: "Feature",
  geometry: { type: "Point", coordinates: [-84.38, 33.76] },
  properties: { countrycode: "US", ...properties },
});

// Stands in for both public services; `calls` records every URL asked for.
function stubLookups({ census = noCensusMatch, photon = { features: [] } } = {}) {
  const calls = [];
  process.env.GEO_LOOKUP = "on";
  vi.stubGlobal("fetch", async (url) => {
    calls.push(String(url));
    const body = String(url).includes("census.gov") ? census : photon;
    return { ok: true, status: 200, json: async () => body };
  });
  return calls;
}

beforeEach(() => {
  process.env.SITE_URL = SITE;
  clearGeoCache();
});

afterEach(() => {
  vi.unstubAllGlobals();
  process.env.GEO_LOOKUP = "off";
});

describe("suggestReturnAddresses", () => {
  it("returns the exact address, with state and ZIP, when the text names the place", async () => {
    const calls = stubLookups({ census: censusMatch("350 5TH AVE, NEW YORK, NY, 10118", "NEW YORK", "NY", "10118") });
    const result = await suggestReturnAddresses("350 5th Ave, New York, NY");
    expect(result).toEqual({
      exact: { label: "350 5th Ave, New York, NY 10118", street1: "350 5th Ave", city: "New York", state: "NY", zip: "10118" },
      streets: [],
    });
    // Nationwide: the lookup never falls back to the business's home city.
    expect(calls.filter((url) => url.includes("census.gov")).every((url) => !url.includes("Houston"))).toBe(true);
  });

  it("offers streets anywhere in the US, with two-letter states, and leaves out what is not a US street", async () => {
    const calls = stubLookups({
      photon: {
        features: [
          photonFeature({ street: "Peachtree Street Northwest", city: "Atlanta", state: "Georgia" }),
          photonFeature({ type: "street", name: "Peachtree Road", city: "Atlanta", state: "Georgia" }),
          photonFeature({ street: "Peachtree Street", city: "Toronto", state: "Ontario", countrycode: "CA" }),
          photonFeature({ name: "Peachtree Park" }),
          photonFeature({ street: "Peachtree Lane", state: "Georgia" }),
        ],
      },
    });
    const result = await suggestReturnAddresses("12 Peachtree St");
    expect(result.exact).toBeNull();
    expect(result.streets).toEqual([
      { label: "12 Peachtree Street Northwest, Atlanta, GA", street1: "12 Peachtree Street Northwest", city: "Atlanta", state: "GA", hasNumber: true },
      { label: "12 Peachtree Road, Atlanta, GA", street1: "12 Peachtree Road", city: "Atlanta", state: "GA", hasNumber: true },
    ]);
    const photonUrl = calls.find((url) => url.includes("photon"));
    expect(photonUrl).not.toMatch(/bbox=|lat=|lon=/);
    // "12 Peachtree St" names no town, so the Census is not asked to guess one.
    expect(calls.some((url) => url.includes("census.gov"))).toBe(false);
  });

  it("asks nothing for fewer than four characters", async () => {
    const calls = stubLookups();
    expect(await suggestReturnAddresses("12 ")).toEqual({ exact: null, streets: [] });
    expect(calls).toEqual([]);
  });

  it("answers empty, not with an error, when both services are down", async () => {
    process.env.GEO_LOOKUP = "on";
    vi.stubGlobal("fetch", async () => {
      throw new Error("offline");
    });
    expect(await suggestReturnAddresses("350 5th Ave, New York, NY")).toEqual({ exact: null, streets: [] });
  });
});

describe("POST /api/public/stick-drift/address-suggestions", () => {
  it("answers the Stick Drift site", async () => {
    stubLookups({ census: censusMatch("233 S WACKER DR, CHICAGO, IL, 60606", "CHICAGO", "IL", "60606") });
    const res = await request(app)
      .post("/api/public/stick-drift/address-suggestions")
      .set("Origin", SITE)
      .send({ q: "233 South Wacker Drive, Chicago, IL" })
      .expect(200);
    expect(res.headers["access-control-allow-origin"]).toBe(SITE);
    expect(res.body.exact).toMatchObject({ street1: "233 S Wacker Dr", city: "Chicago", state: "IL", zip: "60606" });
  });

  it("refuses another website", async () => {
    await request(app)
      .post("/api/public/stick-drift/address-suggestions")
      .set("Origin", "https://elsewhere.example")
      .send({ q: "233 South Wacker Drive, Chicago, IL" })
      .expect(403);
  });

  it("refuses an over-long query", async () => {
    await request(app)
      .post("/api/public/stick-drift/address-suggestions")
      .set("Origin", SITE)
      .send({ q: "x".repeat(201) })
      .expect(400);
  });
});
