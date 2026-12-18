// Online booking (/api/public/booking and /api/bookings) end to end: real
// routes, Slot Finder, Mongo and Routes/Calendar modules, with every outside
// service faked at the fetch level. now is frozen at 12:00 noon
// America/Chicago on Tuesday 2026-12-01.
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import bcrypt from "bcryptjs";
import app from "../app.js";
import { Settings } from "../models/Settings.js";
import { Entry } from "../models/Entry.js";
import { Booking, BookingLock, BookingTurnedAway } from "../booking/models.js";
import { clearBookingDriveCache } from "../booking/drive.js";
import { clearCalendarTokenCache } from "../services/googleCalendar.js";
import { clearGeoCache, resolveAddress, splitUnit } from "../services/geoService.js";
import { resetGoogleGeoSpend } from "../services/googleGeo.js";
import { parseServiceZips, zipVerdict } from "../booking/zips.js";
import { chicagoInstant, toChicagoRfc3339 } from "../slotFinder/time.js";

// Real clock, kept before any test fakes Date (see the heartbeat note in beforeAll).
const REAL_NOW = Date.now.bind(Date);

const TODAY = "2026-12-01";
const NOW = chicagoInstant(TODAY, "12:00");
const ORIGIN = "https://booking-beta.we-fix-consoles.pages.dev";

const HOME = "11822 Bandlon Dr, Houston, TX 77072";
const MAIN = "100 Main St, Houston, TX 77002";
const ELM = "200 Elm St, Houston, TX 77007";
// Census answers by what was typed (lowercase); Routes by the formatted address.
const PLACES = {
  "11822 bandlon dr, houston, tx 77072": { lat: 29.7, lng: -95.58, state: "TX", city: "HOUSTON", zip: "77072", street: "11822 BANDLON DR" },
  "100 main st, houston, tx 77002": { lat: 29.76, lng: -95.36, state: "TX", city: "HOUSTON", zip: "77002", street: "100 MAIN ST" },
  "200 elm st, houston, tx 77007": { lat: 29.77, lng: -95.4, state: "TX", city: "HOUSTON", zip: "77007", street: "200 ELM ST" },
  "1 canal st, new orleans, la 70130": { lat: 29.95, lng: -90.07, state: "LA", city: "NEW ORLEANS", zip: "70130", street: "1 CANAL ST" },
  "500 commerce st, dallas, tx 75202": { lat: 32.78, lng: -96.8, state: "TX", city: "DALLAS", zip: "75202", street: "500 COMMERCE ST" },
  // Friendswood: close to Houston, but on the owner's "out" list.
  "100 spreading oaks ave, friendswood, tx 77546": { lat: 29.53, lng: -95.2, state: "TX", city: "FRIENDSWOOD", zip: "77546", street: "100 SPREADING OAKS AVE" }
};
const point = (address) => PLACES[String(address).toLowerCase()];

// Google Places/Geocoding answers (only with GOOGLE_PLACES_API_KEY set).
const component = (longText, shortText, type) => ({ longText, shortText, types: [type] });
function googlePlace(id, { number, route, unit = "", city, county, zip, lat, lng }) {
  const line1 = `${number} ${route}${unit ? ` #${unit}` : ""}`;
  return {
    id,
    main: line1,
    secondary: `${city}, TX, USA`,
    formattedAddress: `${line1}, ${city}, TX ${zip}, USA`,
    location: { latitude: lat, longitude: lng },
    addressComponents: [
      component(number, number, "street_number"),
      component(route.replace(/St$/, "Street"), route, "route"),
      ...(unit ? [component(unit, unit, "subpremise")] : []),
      component(city, city, "locality"),
      component(county, county, "administrative_area_level_2"),
      component("Texas", "TX", "administrative_area_level_1"),
      component(zip, zip, "postal_code")
    ]
  };
}
const GOOGLE_PLACES = [
  googlePlace("ChIJmainApt4aaaa", { number: "100", route: "Main St", unit: "4", city: "Houston", county: "Harris County", zip: "77002", lat: 29.76, lng: -95.36 }),
  googlePlace("ChIJconroeOakbbbb", { number: "300", route: "Oak St", city: "Conroe", county: "Montgomery County", zip: "77301", lat: 30.31, lng: -95.46 })
];
// A new street the Census does not know yet; Google's Geocoding API does.
const GEOCODED = googlePlace("ChIJnewStreetcccc", { number: "77", route: "Newbuild Ln", city: "Houston", county: "Harris County", zip: "77007", lat: 29.775, lng: -95.41 });

// Drive minutes from straight-line distance, like a real road network.
function minutesBetween(a, b) {
  const rad = (d) => (d * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  const miles = (2 * 6371 * Math.asin(Math.sqrt(h))) / 1.609344;
  return Math.round(miles < 0.05 ? 0 : 6 + (miles * 1.3 * 60) / 38);
}

let mongod;
let passwordHash;
let token;
let accountId;
let google;

const reply = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

// Fakes Google (token, Calendar list/insert/delete, Routes), the Census and
// Photon address lookups, Turnstile and Resend.
function fakeServices({ events = [], routesStatus = 200, placesStatus = 200 } = {}) {
  const log = { routesCalls: 0, elements: 0, inserted: [], deleted: [], emails: [], calendarReads: 0, places: [] };
  let nextEvent = 1;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init = {}) => {
      const href = String(url);
      const parsed = new URL(href);
      if (href === "https://oauth2.googleapis.com/token") return reply(200, { access_token: "access-1", expires_in: 3599 });
      if (parsed.hostname === "www.googleapis.com") {
        const method = init.method || "GET";
        if (method === "POST") {
          const event = JSON.parse(init.body);
          const id = `evt${nextEvent++}`;
          log.inserted.push({ id, ...event });
          return reply(200, { id, htmlLink: `https://calendar.google.com/event?eid=${id}` });
        }
        if (method === "DELETE") {
          log.deleted.push(parsed.pathname.split("/").pop());
          return reply(204, null);
        }
        log.calendarReads += 1;
        const timeMin = new Date(parsed.searchParams.get("timeMin"));
        const timeMax = new Date(parsed.searchParams.get("timeMax"));
        const items = [...events, ...log.inserted.filter((e) => !log.deleted.includes(e.id))].filter((item) => {
          const start = new Date(item.start.dateTime);
          return start >= timeMin && start < timeMax;
        });
        return reply(200, { items });
      }
      if (href === "https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix") {
        log.routesCalls += 1;
        if (routesStatus !== 200) return reply(routesStatus, { error: { code: routesStatus } });
        const body = JSON.parse(init.body);
        const elements = [];
        body.origins.forEach((o, originIndex) => {
          body.destinations.forEach((d, destinationIndex) => {
            log.elements += 1;
            const [from, to] = [point(o.waypoint.address), point(d.waypoint.address)];
            if (!from || !to) elements.push({ originIndex, destinationIndex, condition: "ROUTE_NOT_FOUND" });
            else elements.push({ originIndex, destinationIndex, condition: "ROUTE_EXISTS", duration: `${minutesBetween(from, to) * 60}s` });
          });
        });
        return reply(200, elements);
      }
      if (parsed.hostname === "geocoding.geo.census.gov") {
        const place = point(parsed.searchParams.get("address"));
        const matches = place
          ? [{ matchedAddress: `${place.street}, ${place.city}, ${place.state}, ${place.zip}`, coordinates: { x: place.lng, y: place.lat }, addressComponents: { city: place.city, state: place.state, zip: place.zip } }]
          : [];
        return reply(200, { result: { addressMatches: matches } });
      }
      if (parsed.hostname === "photon.komoot.io") {
        const q = parsed.searchParams.get("q").toLowerCase();
        const features = q.startsWith("main")
          ? [
              { properties: { countrycode: "US", type: "street", name: "Main Street", city: "Houston", state: "Texas" }, geometry: { coordinates: [-95.36, 29.76] } },
              { properties: { countrycode: "US", type: "street", name: "Main Street", city: "Bellaire", state: "Texas" }, geometry: { coordinates: [-95.46, 29.7] } }
            ]
          : [];
        return reply(200, { features });
      }
      if (parsed.hostname === "places.googleapis.com") {
        expect(init.headers["X-Goog-Api-Key"]).toBe("places-key");
        if (placesStatus !== 200) return reply(placesStatus, { error: { code: placesStatus } });
        if (parsed.pathname === "/v1/places:autocomplete") {
          const body = JSON.parse(init.body);
          log.places.push({ api: "autocomplete", session: body.sessionToken || "" });
          const typed = body.input.toLowerCase();
          const suggestions = GOOGLE_PLACES.filter((place) => place.main.toLowerCase().startsWith(typed.slice(0, 8))).map((place) => ({
            placePrediction: { placeId: place.id, structuredFormat: { mainText: { text: place.main }, secondaryText: { text: place.secondary } }, types: ["premise"] }
          }));
          return reply(200, suggestions.length ? { suggestions } : {});
        }
        const id = decodeURIComponent(parsed.pathname.split("/").pop());
        log.places.push({ api: "details", session: parsed.searchParams.get("sessionToken") || "" });
        const place = GOOGLE_PLACES.find((item) => item.id === id);
        return place ? reply(200, place) : reply(404, { error: { status: "NOT_FOUND" } });
      }
      if (parsed.hostname === "maps.googleapis.com" && parsed.pathname === "/maps/api/geocode/json") {
        log.places.push({ api: "geocode" });
        const typed = parsed.searchParams.get("address").toLowerCase();
        if (!typed.startsWith("77 newbuild ln")) return reply(200, { status: "ZERO_RESULTS", results: [] });
        const asV3 = GEOCODED.addressComponents.map((c) => ({ long_name: c.longText, short_name: c.shortText, types: c.types }));
        return reply(200, {
          status: "OK",
          results: [{ types: ["street_address"], formatted_address: GEOCODED.formattedAddress, address_components: asV3, geometry: { location: { lat: 29.775, lng: -95.41 } }, place_id: GEOCODED.id }]
        });
      }
      if (href === "https://challenges.cloudflare.com/turnstile/v0/siteverify") {
        return reply(200, { success: new URLSearchParams(String(init.body)).get("response") === "good-token" });
      }
      if (href === "https://api.resend.com/emails") {
        log.emails.push(JSON.parse(init.body));
        return reply(200, { id: "email-1" });
      }
      throw new Error(`Unexpected fetch: ${href}`);
    })
  );
  return log;
}

beforeAll(async () => {
  mongod = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  process.env.JWT_SECRET = "test-secret-for-tests-only";
  process.env.MONGODB_URI = mongod.getUri();
  await mongoose.connect(mongod.getUri());
  // These tests freeze Date on a fixed day. Mongoose stamps each driver heartbeat
  // with that frozen Date but judges staleness by the real clock, so once the day
  // is in the past a heartbeat during a test makes the connection look dead and
  // every query times out. Stamp heartbeats with the real time instead.
  mongoose.connection.getClient().on("serverHeartbeatSucceeded", () => {
    mongoose.connection._lastHeartbeatAt = REAL_NOW();
  });
  // Holds, locks and rate-limit counters expire through TTL indexes stamped with
  // the frozen Date. Once that day is past, MongoDB's TTL sweep (every 60 s, real
  // clock) deletes them mid-test, so turn it off: the code checks expiry itself.
  await mongoose.connection.db.admin().command({ setParameter: 1, ttlMonitorEnabled: false });
  passwordHash = await bcrypt.hash("password123", 10);
});

afterAll(async () => {
  await mongoose.connection.close();
  await mongod.stop();
});

const BOOKING_ENV = {
  BOOKING_ENABLED: "true",
  BOOKING_AREA_TOKEN_SECRET: "test-area-secret",
  BOOKING_ALLOWED_ORIGINS: "https://we-fix-consoles.com",
  BOOKING_ALLOWED_ORIGIN_SUFFIXES: ".we-fix-consoles.pages.dev",
  GEO_LOOKUP: "on"
};

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  await mongoose.connection.dropDatabase();
  await Promise.all([Booking.syncIndexes(), BookingLock.syncIndexes()]);
  const account = await Settings.create({ key: "main", email: "owner@example.com", emailVerified: true, passwordHash });
  accountId = String(account._id);
  const login = await request(app).post("/api/auth/login").send({ email: "owner@example.com", password: "password123" });
  token = login.body.token;
  Object.assign(process.env, BOOKING_ENV, {
    GOOGLE_CALENDAR_CLIENT_ID: "client-id",
    GOOGLE_CALENDAR_CLIENT_SECRET: "client-secret",
    GOOGLE_CALENDAR_REFRESH_TOKEN: "refresh-token-secret",
    GOOGLE_CALENDAR_ACCOUNT_ID: accountId,
    GOOGLE_MAPS_API_KEY: "maps-key",
    RESEND_API_KEY: "re_test"
  });
  for (const name of ["GOOGLE_CALENDAR_ID", "BOOKING_TURNSTILE_SECRET", "BOOKING_MAPS_DAILY_CAP", "BOOKING_EMAIL_FROM", "GOOGLE_PLACES_API_KEY", "BOOKING_DRIVE_FALLBACK"])
    delete process.env[name];
  resetGoogleGeoSpend();
  clearCalendarTokenCache();
  clearGeoCache();
  clearBookingDriveCache();
  google = fakeServices();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  process.env.GEO_LOOKUP = "off";
});

let ipCounter = 0;
const call = (method, path, { body, headers = {}, ip, origin = ORIGIN } = {}) => {
  let req = request(app)[method](`/api/public/booking${path}`).set("X-Forwarded-For", ip || "203.0.113.7");
  if (origin) req = req.set("Origin", origin);
  for (const [name, value] of Object.entries(headers)) req = req.set(name, value);
  return body === undefined ? req : req.send(body);
};
const freshIp = () => `198.51.100.${++ipCounter % 250}`;
const authed = (req) => req.set("Authorization", `Bearer ${token}`);

const DETAILS = { name: "Carlos Test", phone: "(346) 555-0123", service: "hdmi", console: "ps5", smsConsent: false, utm: { source: "google", medium: "cpc" } };

async function checkArea(address = MAIN) {
  const res = await call("post", "/check-area", { body: { address }, ip: freshIp() });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  expect(res.body.inside, JSON.stringify(res.body)).toBe(true);
  return res.body;
}

async function holdFirstSlot(address = MAIN, { skipToday = true } = {}) {
  const area = await checkArea(address);
  const days = await call("get", `/days?areaToken=${encodeURIComponent(area.areaToken)}`, { ip: freshIp() });
  const day = days.body.find((d) => !skipToday || d.date !== TODAY) || days.body[0];
  const slots = await call("get", `/slots?areaToken=${encodeURIComponent(area.areaToken)}&date=${day.date}`, { ip: freshIp() });
  expect(slots.body.length).toBeGreaterThan(0);
  const hold = await call("post", "/hold", { body: { areaToken: area.areaToken, start: slots.body[0].start }, ip: freshIp() });
  expect(hold.status, JSON.stringify(hold.body)).toBe(200);
  return { areaToken: area.areaToken, day, slots: slots.body, hold: hold.body };
}

const book = (holdId, key, extra = {}, ip = freshIp()) =>
  call("post", "/book", { body: { ...DETAILS, holdId, ...extra }, headers: { "Idempotency-Key": key }, ip });

describe("the booking flow", () => {
  it("check-area, days, slots, hold, book: one calendar event, and the same Idempotency-Key twice books once", async () => {
    const area = await checkArea(MAIN);
    expect(area.address).toBe(MAIN);
    const days = await call("get", `/days?areaToken=${encodeURIComponent(area.areaToken)}`);
    expect(days.status).toBe(200);
    expect(days.body).toHaveLength(7);
    // ~34 minutes from home, and the 21:00 slot is still offered. Noon today
    // with a 90-minute lead leaves 15:00, 17:00, 19:00 and 21:00.
    expect(days.body[0]).toEqual({ date: TODAY, free: 4 });
    expect(days.body[1]).toEqual({ date: "2026-12-02", free: 7 });

    const { hold, slots } = await holdFirstSlot(ELM);
    expect(slots[0].start).toMatch(/^2026-12-0\dT\d\d:00:00-06:00$/);
    const first = await book(hold.holdId, "key-aaaaaaaa");
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body.bookingId).toMatch(/^WFC-[A-Z2-9]{6}$/);
    expect(first.body).toMatchObject({ start: hold.start, address: ELM, service: "HDMI port repair", console: "PS5" });
    const replay = await book(hold.holdId, "key-aaaaaaaa");
    expect(replay.status).toBe(200);
    expect(replay.body).toEqual(first.body);
    expect(replay.headers["idempotent-replay"]).toBe("true");

    expect(google.inserted).toHaveLength(1);
    expect(google.inserted[0]).toMatchObject({ summary: "HDMI port repair - Carlos Test", location: ELM, colorId: "9" });
    expect(google.inserted[0].start.dateTime).toBe(hold.start);
    expect(google.inserted[0].description).toContain(`Booking ID: ${first.body.bookingId}`);
    expect(google.inserted[0].description).toContain('<a href="tel:+13465550123">');

    const [saved] = await Booking.find({ accountId }).lean();
    expect(saved).toMatchObject({ phone: "+13465550123", leadSource: "google / cpc", eventId: "evt1", status: "booked" });
    // The booked time no longer shows.
    const after = await call("get", `/slots?areaToken=${encodeURIComponent((await checkArea(ELM)).areaToken)}&date=${first.body.start.slice(0, 10)}`);
    expect(after.body.some((s) => s.start === first.body.start)).toBe(false);
  });

  it("saves the extras picked on the page at the list's prices, and answers with what was saved", async () => {
    const { hold } = await holdFirstSlot(ELM);
    const res = await book(hold.holdId, "add-ons-key-1", {
      addOns: [
        { id: "liquid_metal", price: 0 },
        { id: "controller_drift", qty: 2 },
        { id: "made_up" }
      ]
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.addOns).toEqual([
      { id: "liquid_metal", qty: 1, price: 30 },
      { id: "controller_drift", qty: 2, price: 40 }
    ]);
    const [saved] = await Booking.find({ accountId }).lean();
    expect(saved.addOns).toEqual([
      { id: "liquid_metal", label: "Liquid metal", qty: 1, price: 30, regularPrice: 99.99 },
      { id: "controller_drift", label: "Controller stick drift", qty: 2, price: 40, regularPrice: 45 }
    ]);
    expect(google.inserted[0].summary).toBe("HDMI port repair + liquid metal + 2 controllers - Carlos Test");
    expect(google.emails[0].text).toContain("Added on the booking page: Liquid metal $30, 2 × Controller stick drift $40 each ($80)");
  });

  it("books the top HDMI package on a PS5 only, under its full name", async () => {
    const { hold } = await holdFirstSlot(ELM);
    const xbox = await book(hold.holdId, "package-key-1", { service: "hdmi_deep_clean_liquid_metal", console: "xbox_series_x" });
    expect(xbox.status).toBe(400);
    const res = await book(hold.holdId, "package-key-2", { service: "hdmi_deep_clean_liquid_metal", console: "ps5_slim", addOns: [{ id: "liquid_metal" }, { id: "controller_drift" }] });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.addOns).toEqual([{ id: "controller_drift", qty: 1, price: 40 }]);
    const [saved] = await Booking.find({ accountId }).lean();
    expect(saved.serviceLabel).toBe("HDMI port repair + full deep clean + liquid metal");
    expect(google.inserted[0].summary).toBe("HDMI port repair + full deep clean + liquid metal + 1 controller - Carlos Test");
  });

  it("tells the owner: a push attempt and an email to the owner's address; no customer email without BOOKING_EMAIL_FROM", async () => {
    const { hold } = await holdFirstSlot();
    const res = await book(hold.holdId, "notify-key-1", { email: "carlos@example.com" });
    expect(res.status).toBe(200);
    expect(google.emails).toHaveLength(1);
    expect(google.emails[0].to).toEqual(["owner@example.com"]);
    expect(google.emails[0].subject).toMatch(/^New booking: Wed Dec 2, 9:00 AM - HDMI port repair$/);

    process.env.BOOKING_EMAIL_FROM = "We-Fix-Consoles <bookings@we-fix-consoles.com>";
    const second = await holdFirstSlot(ELM);
    expect((await book(second.hold.holdId, "notify-key-2", { email: "ana@example.com", phone: "3465550111" })).status).toBe(200);
    const customer = google.emails.find((mail) => mail.to[0] === "ana@example.com");
    expect(customer.from).toBe("We-Fix-Consoles <bookings@we-fix-consoles.com>");
    expect(customer.attachments[0].filename).toBe("we-fix-consoles.ics");
  });

  it("two parallel /book calls on one hold: one 200, one 409, one calendar event", async () => {
    const { hold } = await holdFirstSlot();
    const [a, b] = await Promise.all([book(hold.holdId, "parallel-1"), book(hold.holdId, "parallel-2", { phone: "3465550199" })]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(await Booking.countDocuments({ accountId })).toBe(1);
    expect(google.inserted).toHaveLength(1);
  });

  it("a second customer cannot hold a time that is held; the holder still sees it", async () => {
    const { hold, areaToken, day } = await holdFirstSlot();
    const again = await call("post", "/hold", { body: { areaToken, start: hold.start }, ip: freshIp() });
    expect(again.status).toBe(409);
    expect(again.body.error).toBe("slot_taken");
    expect(again.body.slots.some((s) => s.start === hold.start)).toBe(false);
    const own = await call("get", `/slots?areaToken=${encodeURIComponent(areaToken)}&date=${day.date}&holdId=${hold.holdId}`);
    expect(own.body.some((s) => s.start === hold.start)).toBe(true);
  });

  it("the customer's own hold stays open for them in /days; /release and replaceHoldId only free their own hold", async () => {
    const { hold, areaToken, day } = await holdFirstSlot(MAIN);
    const free = async (token, holdId = "") =>
      (await call("get", `/days?areaToken=${encodeURIComponent(token)}${holdId ? `&holdId=${holdId}` : ""}`, { ip: freshIp() })).body.find(
        (d) => d.date === day.date
      )?.free ?? 0;
    const withOwn = await free(areaToken, hold.holdId);
    expect(await free(areaToken)).toBe(withOwn - 1);

    // Another address cannot see through it, release it or replace it.
    const other = await checkArea(ELM);
    expect(await free(other.areaToken, hold.holdId)).toBe(await free(other.areaToken));
    const stranger = await call("post", "/release", { body: { areaToken: other.areaToken, holdId: hold.holdId }, ip: freshIp() });
    expect(stranger.body).toEqual({ released: false });
    const elmSlots = (await call("get", `/slots?areaToken=${encodeURIComponent(other.areaToken)}&date=${day.date}`, { ip: freshIp() })).body;
    const swap = await call("post", "/hold", { body: { areaToken: other.areaToken, start: elmSlots[0].start, replaceHoldId: hold.holdId }, ip: freshIp() });
    expect(swap.status, JSON.stringify(swap.body)).toBe(200);
    expect(await BookingLock.countDocuments({ accountId, _id: hold.holdId })).toBe(1);
    const elmRelease = await call("post", "/release", { body: { areaToken: other.areaToken, holdId: swap.body.holdId }, ip: freshIp() });
    expect(elmRelease.body).toEqual({ released: true });

    // The customer lets go: the time is free again right away.
    const mine = await call("post", "/release", { body: { areaToken, holdId: hold.holdId }, ip: freshIp() });
    expect(mine.body).toEqual({ released: true });
    expect(await BookingLock.countDocuments({ accountId, _id: hold.holdId })).toBe(0);
    expect(await free(areaToken)).toBe(withOwn);
  });

  it("if the booking record cannot be saved, its calendar event is taken back off and the time is freed", async () => {
    const { hold } = await holdFirstSlot();
    vi.spyOn(Booking, "create").mockRejectedValueOnce(new Error("write failed"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await book(hold.holdId, "orphan-key-1");
    expect(res.status).toBe(500);
    expect(google.inserted).toHaveLength(1);
    expect(google.deleted).toEqual([google.inserted[0].id]);
    expect(await BookingLock.countDocuments({ accountId, _id: hold.holdId })).toBe(0);
  });

  it("an expired hold cannot be booked", async () => {
    const { hold } = await holdFirstSlot();
    vi.setSystemTime(new Date(NOW.getTime() + 11 * 60000));
    const res = await book(hold.holdId, "late-key-1");
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("hold_expired");
    expect(google.inserted).toHaveLength(0);
  });

  it("caps: two upcoming bookings per phone, one per address per day", async () => {
    const first = await holdFirstSlot(MAIN);
    expect((await book(first.hold.holdId, "cap-key-1")).status).toBe(200);
    const sameDay = first.slots.find((s) => s.start !== first.hold.start);
    const hold2 = await call("post", "/hold", { body: { areaToken: first.areaToken, start: sameDay.start }, ip: freshIp() });
    expect((await book(hold2.body.holdId, "cap-key-2", { phone: "3465550111" })).body.error).toBe("address_cap");
    const other = await holdFirstSlot(ELM);
    expect((await book(other.hold.holdId, "cap-key-3")).status).toBe(200);
    const days = await call("get", `/days?areaToken=${encodeURIComponent(other.areaToken)}`, { ip: freshIp() });
    const slot = (await call("get", `/slots?areaToken=${encodeURIComponent(other.areaToken)}&date=${days.body[3].date}`, { ip: freshIp() })).body[0];
    const hold3 = await call("post", "/hold", { body: { areaToken: other.areaToken, start: slot.start }, ip: freshIp() });
    expect((await book(hold3.body.holdId, "cap-key-4")).body.error).toBe("phone_cap");
  });

  it("input checks: US phone, each service takes its own devices, Other needs a description, HTML is stripped", async () => {
    const { hold } = await holdFirstSlot();
    const send = (extra, key) => book(hold.holdId, key, extra);
    expect((await send({ phone: "12345" }, "bad-phone-1")).body.error).toBe("invalid_phone");
    expect((await send({ service: "cleaning" }, "old-service-1")).body.error).toBe("invalid_service");
    expect((await send({ service: "stick_drift", console: "ps5" }, "drift-ps5-1")).body.error).toBe("invalid_console");
    expect((await send({ service: "hdmi_liquid_metal", console: "xbox_series_x" }, "lm-xbox-1")).body.error).toBe("invalid_console");
    expect((await send({ service: "other", console: "ps4" }, "other-empty-1")).body.error).toBe("issue_required");
    const ok = await send({ service: "other", console: "ps4", issue: "<i>Disc</i> won't eject", name: "<b>Ana</b> Lopez", notes: "<script>x</script>Gate 1234" }, "html-strip-1");
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const [saved] = await Booking.find({ accountId }).lean();
    expect(saved).toMatchObject({ name: "Ana Lopez", notes: "xGate 1234", serviceLabel: "Other", issue: "Disc won't eject", device: "PS4" });
    expect(google.inserted[0].description).toContain("What's wrong: Disc won't eject");
  });
});

describe("availability is the Slot Finder's", () => {
  it("calendar events and Kpital OS jobs block their time; a day where nothing fits is left out", async () => {
    const day = "2026-12-03";
    const busy = (start, end, location = "") => ({
      summary: "Job",
      location,
      status: "confirmed",
      start: { dateTime: toChicagoRfc3339(chicagoInstant(day, start)) },
      end: { dateTime: toChicagoRfc3339(chicagoInstant(day, end)) }
    });
    vi.unstubAllGlobals();
    google = fakeServices({ events: [busy("08:30", "12:30", MAIN), busy("13:00", "18:30", MAIN)] });
    // A job booked in Kpital OS at 19:00.
    const job = await authed(request(app).post("/api/entries")).send({
      type: "Repair",
      date: day,
      description: "HDMI port",
      income: 100,
      customerPhone: "555-0101",
      scheduledTime: "19:00",
      jobStatus: "Booked"
    });
    expect(job.status).toBe(201);

    const area = await checkArea(MAIN);
    const days = (await call("get", `/days?areaToken=${encodeURIComponent(area.areaToken)}`)).body;
    // 09-19 all taken: only the day's last slot, 21:00, is left, far from home or not.
    expect(days.find((d) => d.date === day)).toEqual({ date: day, free: 1 });
    expect(days.some((d) => d.date === "2026-12-04")).toBe(true);
    const near = await checkArea(HOME);
    const nearDays = (await call("get", `/days?areaToken=${encodeURIComponent(near.areaToken)}`)).body;
    expect(nearDays.find((d) => d.date === day)).toEqual({ date: day, free: 1 });

    // The owner's own "home by" still applies: 21:00 there gets this address
    // home after 22:20, so the day is left out; near home base it still fits.
    await Settings.updateOne({ _id: accountId }, { $set: { "slotFinder.homeBy": "22:20" } });
    const late = (await call("get", `/days?areaToken=${encodeURIComponent(area.areaToken)}`)).body;
    expect(late.some((d) => d.date === day)).toBe(false);
    const lateNear = (await call("get", `/days?areaToken=${encodeURIComponent(near.areaToken)}`)).body;
    expect(lateNear.find((d) => d.date === day)).toEqual({ date: day, free: 1 });
  });

  it("a week of days costs a few dozen Routes elements, a second look costs none, and the daily cap answers maps_budget", async () => {
    const area = await checkArea(MAIN);
    const before = google.elements;
    expect((await call("get", `/days?areaToken=${encodeURIComponent(area.areaToken)}`)).status).toBe(200);
    const week = google.elements - before;
    expect(week).toBeGreaterThan(0);
    // Weekday and weekend visits are priced on two different days' traffic
    // (booking/drive.js trafficDate), so the weekend adds its own few.
    expect(week).toBeLessThanOrEqual(45);
    const again = google.elements;
    await call("get", `/days?areaToken=${encodeURIComponent(area.areaToken)}`);
    expect(google.elements).toBe(again);

    // Allowance used up: the days still come, from straight-line estimates.
    clearBookingDriveCache();
    process.env.BOOKING_MAPS_DAILY_CAP = "5";
    const calls = google.routesCalls;
    const capped = await call("get", `/days?areaToken=${encodeURIComponent(area.areaToken)}`);
    expect(capped.status).toBe(200);
    expect(capped.body.length).toBeGreaterThan(0);
    expect(google.routesCalls).toBe(calls);

    // ...unless the fallback is switched off.
    process.env.BOOKING_DRIVE_FALLBACK = "false";
    const off = await call("get", `/days?areaToken=${encodeURIComponent(area.areaToken)}`);
    expect(off.status).toBe(503);
    expect(off.body.error).toBe("maps_budget");
  });

  it("Google's own daily Routes limit (429) does not stop bookings: estimates stand in", async () => {
    vi.unstubAllGlobals();
    google = fakeServices({ routesStatus: 429 });
    const { hold } = await holdFirstSlot(ELM);
    expect((await book(hold.holdId, "routes-429-key")).status).toBe(200);
    // Asked once; after the 429 Google is left alone for a while.
    expect(google.routesCalls).toBe(1);
  });
});

describe("the service area", () => {
  it("only the owner's ZIP codes: an \"out\" ZIP, an unlisted one or another state is outside, with the ZIP and city; no Routes call", async () => {
    const cases = [
      ["100 Spreading Oaks Ave, Friendswood, TX 77546", { zip: "77546", city: "Friendswood" }],
      ["500 Commerce St, Dallas, TX 75202", { zip: "75202", city: "Dallas" }],
      ["1 Canal St, New Orleans, LA 70130", { zip: "70130", city: "New Orleans" }]
    ];
    for (const [address, where] of cases) {
      const res = await call("post", "/check-area", { body: { address }, ip: freshIp() });
      const { lat, lng } = point(address);
      expect(res.body, address).toEqual({ inside: false, reason: "outside_area", ...where, near: { lat, lng } });
    }
    expect(google.routesCalls).toBe(0);
  });

  it("the area map: the outline of the served ZIP codes, cached by the browser", async () => {
    const res = await call("get", "/area-map");
    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toBe("public, max-age=3600");
    expect(res.body.outline.type).toBe("MultiPolygon");
    expect(res.body.outline.coordinates.length).toBeGreaterThan(0);
    const [[south, west], [north, east]] = res.body.bounds;
    // Around Houston.
    expect(south).toBeLessThan(29.76);
    expect(north).toBeGreaterThan(29.76);
    expect(west).toBeLessThan(-95.36);
    expect(east).toBeGreaterThan(-95.36);
  });

  it("an address the lookup can't find says so instead of \"outside\"", async () => {
    const res = await call("post", "/check-area", { body: { address: "asdfgh" }, ip: freshIp() });
    expect(res.body).toEqual({ inside: false, reason: "address_not_found" });
  });

  it("an apartment number does not stop the lookup, and stays on the address", async () => {
    const res = await call("post", "/check-area", { body: { address: "100 Main St Apt 4B, Houston, TX 77002" }, ip: freshIp() });
    expect(res.body).toMatchObject({ inside: true, address: "100 Main St Apt 4B, Houston, TX 77002" });
    expect(splitUnit("100 Main St, #12, Houston")).toEqual({ base: "100 Main St, Houston", unit: "#12" });
    expect(splitUnit("500 Parking Lot Rd, Houston")).toEqual({ base: "500 Parking Lot Rd, Houston", unit: "" });
  });

  it("a listed ZIP is in whatever the drive time, and /status says the ZIP list decides", async () => {
    process.env.BOOKING_MAX_DRIVE_MIN = "10";
    try {
      await checkArea(MAIN); // ~34 minutes from home, ZIP 77002 is on the list
    } finally {
      delete process.env.BOOKING_MAX_DRIVE_MIN;
    }
    expect((await call("get", "/status")).body.modes.serviceArea).toBe("zips");
  });

  it("test copies: BOOKING_DRIVE_ESTIMATE=true books without asking Google Routes", async () => {
    process.env.BOOKING_DRIVE_ESTIMATE = "true";
    try {
      const { hold } = await holdFirstSlot(ELM);
      expect((await book(hold.holdId, "estimate-key-1")).status).toBe(200);
      expect((await call("get", "/status")).body.modes.drive).toBe("estimate");
    } finally {
      delete process.env.BOOKING_DRIVE_ESTIMATE;
    }
    expect(google.routesCalls).toBe(0);
  });

  it("the ZIP list: in, out, unlisted; no list leaves it to the drive time", () => {
    expect(zipVerdict("77002")).toEqual({ served: true, zip: "77002", listed: "in" });
    expect(zipVerdict("77546")).toEqual({ served: false, zip: "77546", listed: "out" });
    expect(zipVerdict("75202")).toEqual({ served: false, zip: "75202", listed: "none" });
    expect(zipVerdict("")).toMatchObject({ served: false, listed: "none" });
    expect(zipVerdict("77002", parseServiceZips({}))).toBe(null);
  });

  it("a forged or missing areaToken is refused", async () => {
    expect((await call("get", "/days?areaToken=nope")).status).toBe(401);
    expect((await call("post", "/hold", { body: { start: "2026-12-02T15:00:00-06:00" } })).status).toBe(401);
  });
});

describe("addresses turned away", () => {
  it("saves each address outside the area once, with a count, ZIP, point and lead source; the owner sees them by ZIP", async () => {
    const friendswood = "100 Spreading Oaks Ave, Friendswood, TX 77546";
    await call("post", "/check-area", { body: { address: friendswood, utm: { source: "instagram" } }, ip: freshIp() });
    await call("post", "/check-area", { body: { address: friendswood }, ip: freshIp() });
    await call("post", "/check-area", { body: { address: "500 Commerce St, Dallas, TX 75202" }, ip: freshIp() });
    await call("post", "/check-area", { body: { address: "1 Canal St, New Orleans, LA 70130" }, ip: freshIp() });
    await call("post", "/check-area", { body: { address: "999 Nowhere Rd" }, ip: freshIp() });
    await checkArea(MAIN); // inside: not saved

    const rows = await BookingTurnedAway.find({ accountId }).sort({ count: -1 }).lean();
    expect(rows).toHaveLength(4);
    expect(rows[0]).toMatchObject({ kind: "outside", reason: "zip_out", zip: "77546", city: "Friendswood", count: 2, lat: 29.53, leadSource: "direct" });
    expect(rows.find((row) => row.zip === "75202")).toMatchObject({ reason: "zip_not_listed", count: 1 });
    expect(rows.find((row) => row.state === "LA")).toMatchObject({ reason: "not_texas", zip: "70130" });
    expect(rows.find((row) => row.kind === "not_found")).toMatchObject({ address: "999 Nowhere Rd", count: 1 });

    expect((await request(app).get("/api/bookings/turned-away")).status).toBe(401);
    const summary = await authed(request(app).get("/api/bookings/turned-away?days=30"));
    expect(summary.status).toBe(200);
    expect(summary.body.totals).toEqual({ checks: 4, addresses: 3, zips: 3, notFoundChecks: 1 });
    expect(summary.body.zips[0]).toMatchObject({ zip: "77546", city: "Friendswood", checks: 2, addresses: 1, reasonLabel: "ZIP we don't serve" });
    expect(summary.body.points).toHaveLength(3);
    expect(summary.body.notFound).toEqual([expect.objectContaining({ text: "999 Nowhere Rd", checks: 1 })]);
    expect(summary.body.leadSources).toEqual([{ source: "direct", checks: 4 }]);
  });

  it("addresses that are not found do not use up the hourly checks", async () => {
    const ip = "192.0.2.77";
    for (let i = 0; i < 12; i++) expect((await call("post", "/check-area", { body: { address: `${i + 1} Nowhere Rd` }, ip })).status).toBe(200);
    expect((await call("post", "/check-area", { body: { address: MAIN }, ip })).body.inside).toBe(true);
  });
});

describe("Google address lookups (GOOGLE_PLACES_API_KEY)", () => {
  beforeEach(() => {
    process.env.GOOGLE_PLACES_API_KEY = "places-key";
  });

  it("suggests real addresses with a placeId; picking one looks it up by id in the same session, apartment included", async () => {
    const session = "a1b2c3d4-e5f6-4789-a012-3456789abcde";
    const typed = await call("post", "/suggest", { body: { q: "100 Main St", sessionToken: session } });
    expect(typed.body).toMatchObject({ provider: "google", exact: null });
    expect(typed.body.streets[0]).toEqual({
      label: "100 Main St #4, Houston, TX",
      line1: "100 Main St #4",
      line2: "Houston, TX",
      city: "Houston",
      hasNumber: true,
      placeId: "ChIJmainApt4aaaa"
    });

    const picked = await call("post", "/check-area", {
      body: { address: typed.body.streets[0].label, placeId: "ChIJmainApt4aaaa", sessionToken: session },
      ip: freshIp()
    });
    expect(picked.body).toMatchObject({ inside: true, address: "100 Main St #4, Houston, TX 77002" });
    expect(google.places).toEqual([
      { api: "autocomplete", session },
      { api: "details", session }
    ]);
  });

  it("a picked address outside the area is saved with its county", async () => {
    const res = await call("post", "/check-area", { body: { address: "300 Oak St, Conroe, TX", placeId: "ChIJconroeOakbbbb" }, ip: freshIp() });
    expect(res.body).toMatchObject({ inside: false, reason: "outside_area", zip: "77301", city: "Conroe" });
    expect(Object.keys(res.body.near)).toEqual(["lat", "lng"]);
    expect(await BookingTurnedAway.findOne({ accountId }).lean()).toMatchObject({ zip: "77301", county: "Montgomery County", reason: "zip_out" });
  });

  it("a typed address the Census can't place is tried with Google's Geocoding API", async () => {
    const res = await call("post", "/check-area", { body: { address: "77 Newbuild Ln" }, ip: freshIp() });
    expect(res.body).toMatchObject({ inside: true, address: "77 Newbuild Ln, Houston, TX 77007" });
    expect(google.places).toEqual([{ api: "geocode" }]);
    // The Census still comes first: an address it knows costs nothing.
    expect((await resolveAddress(MAIN))?.zip).toBe("77002");
    expect(google.places).toHaveLength(1);
  });

  it("without Google's answer, the free suggestions still come", async () => {
    vi.unstubAllGlobals();
    google = fakeServices({ placesStatus: 503 });
    const res = await call("post", "/suggest", { body: { q: "100 Main" } });
    expect(res.body.provider).toBeUndefined();
    expect(res.body.streets[0]).toMatchObject({ label: "100 Main Street, Houston, TX", hasNumber: true });
  });
});

describe("address suggestions", () => {
  it("the exact Census match first, then Photon streets with the house number, without repeating the exact one", async () => {
    const exact = await call("post", "/suggest", { body: { q: MAIN } });
    expect(exact.status).toBe(200);
    expect(exact.body.exact).toMatchObject({ address: MAIN, zip: "77002" });
    expect(exact.body.streets.map((s) => s.label)).toEqual(["100 Main Street, Bellaire, TX"]);
    const typing = await call("post", "/suggest", { body: { q: "100 Main" } });
    expect(typing.body.exact).toBe(null);
    expect(typing.body.streets[0]).toMatchObject({ label: "100 Main Street, Houston, TX", hasNumber: true });
    expect((await call("post", "/suggest", { body: { q: "ab" } })).body).toEqual({ exact: null, streets: [] });
  });
});

describe("guards", () => {
  it("rate limit: the 11th /check-area from one address in an hour gets 429", async () => {
    for (let i = 0; i < 10; i++) expect((await call("post", "/check-area", { body: { address: MAIN }, ip: "192.0.2.1" })).status).toBe(200);
    const blocked = await call("post", "/check-area", { body: { address: MAIN }, ip: "192.0.2.1" });
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers["retry-after"])).toBeGreaterThan(0);
    expect((await call("post", "/check-area", { body: { address: MAIN }, ip: "192.0.2.2" })).status).toBe(200);
  });

  it("rate limit: 3 bookings a day from one address; replays and refused attempts do not count", async () => {
    const ip = "192.0.2.50";
    const first = await holdFirstSlot(MAIN);
    expect((await book(first.hold.holdId, "rl-book-1", { phone: "3465550101" }, ip)).status).toBe(200);
    expect((await book(first.hold.holdId, "rl-book-1", { phone: "3465550101" }, ip)).headers["idempotent-replay"]).toBe("true");
    expect((await book("0".repeat(24), "rl-book-2", {}, ip)).body.error).toBe("hold_expired");
    expect((await book(first.hold.holdId, "rl-book-3", { phone: "123" }, ip)).body.error).toBe("invalid_phone");
    const second = await holdFirstSlot(ELM);
    expect((await book(second.hold.holdId, "rl-book-4", { phone: "3465550102" }, ip)).status).toBe(200);
    const third = await holdFirstSlot(HOME);
    expect((await book(third.hold.holdId, "rl-book-5", { phone: "3465550103" }, ip)).status).toBe(200);
    const fourth = await holdFirstSlot(MAIN);
    const blocked = await book(fourth.hold.holdId, "rl-book-6", { phone: "3465550104" }, ip);
    expect(blocked.status).toBe(429);
    expect(blocked.body.error).toBe("rate_limited");
    // Refused, so the hold is untouched and the key can be used again later.
    expect(await BookingLock.countDocuments({ accountId, _id: fourth.hold.holdId, kind: "hold" })).toBe(1);
  });

  it("Turnstile is checked when its secret is set", async () => {
    process.env.BOOKING_TURNSTILE_SECRET = "test-secret";
    expect((await call("post", "/check-area", { body: { address: MAIN, turnstileToken: "bad" } })).status).toBe(403);
    expect((await call("post", "/check-area", { body: { address: MAIN, turnstileToken: "good-token" } })).status).toBe(200);
  });

  it("CORS: website origins only, no cookies, and the preflight answers", async () => {
    expect((await call("get", "/status", { origin: "https://evil.example" })).status).toBe(403);
    const ok = await call("get", "/status", { origin: "https://we-fix-consoles.com" });
    expect(ok.headers["access-control-allow-origin"]).toBe("https://we-fix-consoles.com");
    expect(ok.headers["access-control-allow-credentials"]).toBeUndefined();
    expect((await call("get", "/status", { origin: "http://abc.we-fix-consoles.pages.dev" })).status).toBe(403);
    const preflight = await call("options", "/book", { headers: { "Access-Control-Request-Method": "POST" } });
    expect(preflight.status).toBe(204);
    expect(preflight.headers["access-control-allow-headers"]).toContain("Idempotency-Key");
    // The rest of the API still refuses the website.
    expect((await request(app).post("/api/auth/login").set("Origin", ORIGIN).send({})).status).toBe(403);
  });

  it("kill switch: BOOKING_ENABLED=false answers 503 and /status says so", async () => {
    process.env.BOOKING_ENABLED = "false";
    const res = await call("post", "/check-area", { body: { address: MAIN } });
    expect(res.status).toBe(503);
    expect(res.body.error).toBe("booking_disabled");
    const status = await call("get", "/status");
    expect(status.body).toMatchObject({ enabled: false, modes: { calendar: "google", drive: "google", geocode: "census" } });
  });
});

describe("the customer's cancel link", () => {
  const linkOf = (mail) => {
    const match = mail.text.match(/(https:\/\/\S+\/book\/cancel#t=([\w.-]+))/);
    expect(match, mail.text).toBeTruthy();
    return { url: match[1], token: match[2] };
  };

  it("is in the confirmation email; opens the booking; cancels it once: event removed, time open, owner told", async () => {
    process.env.BOOKING_EMAIL_FROM = "We-Fix-Consoles <bookings@we-fix-consoles.com>";
    const { hold, areaToken, day } = await holdFirstSlot();
    const booked = await book(hold.holdId, "cancel-link-1", { email: "ana@example.com" });
    expect(booked.status).toBe(200);
    const mail = google.emails.find((m) => m.to[0] === "ana@example.com");
    const { url, token } = linkOf(mail);
    // Back to the site the customer booked on, the token in the fragment.
    expect(url.startsWith(`${ORIGIN}/book/cancel#t=`)).toBe(true);
    expect(mail.html).toContain("Cancel my visit");
    expect(mail.html).toContain(url);

    const opened = await call("post", "/manage", { body: { token } });
    expect(opened.status).toBe(200);
    expect(opened.body).toMatchObject({ bookingId: booked.body.bookingId, status: "booked", start: hold.start, serviceLabel: "HDMI port repair", device: "PS5", canCancel: true });

    // A changed token, an area token or nothing: refused.
    for (const bad of [`${token.slice(0, -2)}xx`, areaToken, "", undefined]) {
      const res = await call("post", "/manage", { body: { token: bad } });
      expect(res.status).toBe(401);
      expect(res.body.error).toBe("link_invalid");
    }

    const ownerMailsBefore = google.emails.filter((m) => m.to[0] === "owner@example.com").length;
    const cancelled = await call("post", "/cancel", { body: { token } });
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
    expect(cancelled.body).toMatchObject({ status: "cancelled", canCancel: false, alreadyCancelled: false });
    expect(google.deleted).toEqual(["evt1"]);
    const saved = await Booking.findOne({ accountId }).lean();
    expect(saved).toMatchObject({ status: "cancelled", cancelledBy: "customer" });
    expect(await BookingLock.countDocuments({ accountId, bookingId: booked.body.bookingId })).toBe(0);
    const ownerMails = google.emails.filter((m) => m.to[0] === "owner@example.com");
    expect(ownerMails).toHaveLength(ownerMailsBefore + 1);
    expect(ownerMails.at(-1).subject).toBe("Cancelled by customer: Wed Dec 2, 9:00 AM - HDMI port repair");

    // Again: nothing more happens.
    const again = await call("post", "/cancel", { body: { token } });
    expect(again.body).toMatchObject({ status: "cancelled", alreadyCancelled: true });
    expect(google.deleted).toEqual(["evt1"]);
    expect(google.emails.filter((m) => m.to[0] === "owner@example.com")).toHaveLength(ownerMailsBefore + 1);

    const slots = await call("get", `/slots?areaToken=${encodeURIComponent(areaToken)}&date=${day.date}`);
    expect(slots.body.some((s) => s.start === hold.start)).toBe(true);
  });

  it("can't cancel once the visit has started; a booking from no allowed origin links to the live site", async () => {
    process.env.BOOKING_EMAIL_FROM = "We-Fix-Consoles <bookings@we-fix-consoles.com>";
    const { hold } = await holdFirstSlot();
    const booked = await call("post", "/book", {
      body: { ...DETAILS, holdId: hold.holdId, email: "ana@example.com" },
      headers: { "Idempotency-Key": "cancel-link-2" },
      ip: freshIp(),
      origin: null
    });
    expect(booked.status).toBe(200);
    const { url, token } = linkOf(google.emails.find((m) => m.to[0] === "ana@example.com"));
    expect(url.startsWith("https://we-fix-consoles.com/book/cancel#t=")).toBe(true);

    vi.setSystemTime(new Date(new Date(hold.start).getTime() + 60000));
    const opened = await call("post", "/manage", { body: { token } });
    expect(opened.body).toMatchObject({ status: "booked", canCancel: false });
    const late = await call("post", "/cancel", { body: { token } });
    expect(late.status).toBe(409);
    expect(late.body.error).toBe("too_late");
    expect(google.deleted).toEqual([]);
    expect((await Booking.findOne({ accountId }).lean()).status).toBe("booked");
  });
});

describe("the owner's bookings", () => {
  it("lists bookings and cancels one: the calendar event is removed and the time opens again", async () => {
    const { hold, areaToken, day } = await holdFirstSlot();
    const booked = await book(hold.holdId, "owner-key-1");
    expect(booked.status).toBe(200);
    expect((await request(app).get("/api/bookings")).status).toBe(401);
    const list = await authed(request(app).get("/api/bookings"));
    expect(list.status).toBe(200);
    expect(list.body.map((b) => b.bookingId)).toEqual([booked.body.bookingId]);

    const cancel = await authed(request(app).post(`/api/bookings/${booked.body.bookingId}/cancel`));
    expect(cancel.body).toEqual({ ok: true, calendarEvent: "deleted" });
    expect(google.deleted).toEqual(["evt1"]);
    expect((await Booking.findOne({ accountId }).lean()).status).toBe("cancelled");
    const slots = await call("get", `/slots?areaToken=${encodeURIComponent(areaToken)}&date=${day.date}`);
    expect(slots.body.some((s) => s.start === hold.start)).toBe(true);
  });

  it("is only for the business whose calendar takes the bookings", async () => {
    process.env.GOOGLE_CALENDAR_ACCOUNT_ID = new mongoose.Types.ObjectId().toString();
    expect((await authed(request(app).get("/api/bookings"))).status).toBe(403);
  });
});

describe("the customer's change-time link", () => {
  const tokenOf = (mail, path) => {
    const match = mail.text.match(new RegExp(`https://\\S+/book/${path}#t=([\\w.-]+)`));
    expect(match, mail.text).toBeTruthy();
    return match[1];
  };
  const bookWithEmail = async (key) => {
    process.env.BOOKING_EMAIL_FROM = "We-Fix-Consoles <bookings@we-fix-consoles.com>";
    const picked = await holdFirstSlot();
    const booked = await book(picked.hold.holdId, key, { email: "ana@example.com" });
    expect(booked.status, JSON.stringify(booked.body)).toBe(200);
    const mail = google.emails.find((m) => m.to[0] === "ana@example.com");
    expect(mail.html).toContain("Change my time");
    expect(tokenOf(mail, "cancel")).toBe(tokenOf(mail, "change"));
    return { ...picked, booked: booked.body, token: tokenOf(mail, "change") };
  };
  const holdOn = async (areaToken, start) => {
    const held = await call("post", "/hold", { body: { areaToken, start }, ip: freshIp() });
    expect(held.status, JSON.stringify(held.body)).toBe(200);
    return held.body.holdId;
  };

  it("opens with its own area token, moves the visit to a held time: new event, old one removed, both told", async () => {
    const { hold, day, areaToken, booked, token } = await bookWithEmail("change-key-1");
    const opened = await call("post", "/manage", { body: { token } });
    expect(opened.body).toMatchObject({ bookingId: booked.bookingId, canChange: true, changesLeft: 3 });
    expect(opened.body.areaToken).toBeTruthy();

    // Their own visit is not in their way; for anyone else the time is taken.
    const mine = await call("get", `/slots?areaToken=${encodeURIComponent(opened.body.areaToken)}&date=${day.date}`, { ip: freshIp() });
    expect(mine.body.some((s) => s.start === hold.start)).toBe(true);
    const others = await call("get", `/slots?areaToken=${encodeURIComponent(areaToken)}&date=${day.date}`, { ip: freshIp() });
    expect(others.body.some((s) => s.start === hold.start)).toBe(false);

    const target = mine.body.find((s) => s.start !== hold.start).start;
    const holdId = await holdOn(opened.body.areaToken, target);
    const ownerMailsBefore = google.emails.filter((m) => m.to[0] === "owner@example.com").length;
    const moved = await call("post", "/change", { body: { token, holdId } });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(moved.body).toMatchObject({ start: target, status: "booked", changesLeft: 2 });

    expect(google.inserted.map((e) => e.id)).toEqual(["evt1", "evt2"]);
    expect(google.deleted).toEqual(["evt1"]);
    const saved = await Booking.findOne({ accountId }).lean();
    expect(saved).toMatchObject({ eventId: "evt2", changeCount: 1 });
    expect(saved.start.toISOString()).toBe(new Date(target).toISOString());
    const ownerMails = google.emails.filter((m) => m.to[0] === "owner@example.com");
    expect(ownerMails).toHaveLength(ownerMailsBefore + 1);
    expect(ownerMails.at(-1).subject).toMatch(/^Moved by customer: /);
    expect(ownerMails.at(-1).html).toContain("Visit moved");
    const customerMails = google.emails.filter((m) => m.to[0] === "ana@example.com");
    expect(customerMails).toHaveLength(2);
    expect(customerMails[1].subject).toMatch(/^Visit moved: /);
    expect(customerMails[1].html).toContain("Your visit was moved");

    // The old time is open again for others.
    const after = await call("get", `/slots?areaToken=${encodeURIComponent(areaToken)}&date=${day.date}`, { ip: freshIp() });
    expect(after.body.some((s) => s.start === hold.start)).toBe(true);
  });

  it("refuses a hold for another address, a cancelled visit, and more moves than allowed", async () => {
    process.env.BOOKING_MAX_CHANGES = "1";
    try {
      const { day, booked, token } = await bookWithEmail("change-key-2");
      const elsewhere = await holdFirstSlot(ELM);
      const wrong = await call("post", "/change", { body: { token, holdId: elsewhere.hold.holdId } });
      expect(wrong.status).toBe(409);
      expect(wrong.body.error).toBe("hold_expired");

      const opened = await call("post", "/manage", { body: { token } });
      const slots = await call("get", `/slots?areaToken=${encodeURIComponent(opened.body.areaToken)}&date=${day.date}`, { ip: freshIp() });
      const target = slots.body.find((s) => s.start !== opened.body.start).start;
      const first = await call("post", "/change", { body: { token, holdId: await holdOn(opened.body.areaToken, target) } });
      expect(first.status, JSON.stringify(first.body)).toBe(200);
      expect(first.body).toMatchObject({ canChange: false, changesLeft: 0 });
      const again = await call("post", "/manage", { body: { token } });
      expect(again.body.canChange).toBe(false);
      expect(again.body.areaToken).toBeUndefined();
      const limit = await call("post", "/change", { body: { token, holdId: "0".repeat(24) } });
      expect(limit.status).toBe(409);
      expect(limit.body.error).toBe("change_limit");

      await authed(request(app).post(`/api/bookings/${booked.bookingId}/cancel`));
      const cancelled = await call("post", "/change", { body: { token, holdId: "0".repeat(24) } });
      expect(cancelled.body.error).toBe("booking_cancelled");
    } finally {
      delete process.env.BOOKING_MAX_CHANGES;
    }
  });
});

describe("the owner's appointments", () => {
  const newEntry = (owner = accountId) =>
    Entry.create({ accountId: owner, date: new Date(NOW), type: "Repair", income: 120, customerName: "Carlos Test", customerPhone: "+13465550123" });

  it("new-booking email: the drive from the job before and on home, never shown on the booking page", async () => {
    const day = "2026-12-03";
    const at = (time) => ({ dateTime: toChicagoRfc3339(chicagoInstant(day, time)) });
    vi.unstubAllGlobals();
    google = fakeServices({ events: [{ summary: "Job", location: MAIN, status: "confirmed", start: at("09:00"), end: at("10:00") }] });
    const area = await checkArea(ELM);
    const slots = await call("get", `/slots?areaToken=${encodeURIComponent(area.areaToken)}&date=${day}`, { ip: freshIp() });
    expect(JSON.stringify(slots.body)).not.toMatch(/77002|fromJob|route/);
    const hold = await call("post", "/hold", { body: { areaToken: area.areaToken, start: toChicagoRfc3339(chicagoInstant(day, "11:00")) }, ip: freshIp() });
    expect(hold.status, JSON.stringify(hold.body)).toBe(200);
    const booked = await book(hold.body.holdId, "owner-route-1");
    expect(booked.status, JSON.stringify(booked.body)).toBe(200);
    expect(JSON.stringify(booked.body)).not.toContain("77002");

    const saved = await Booking.findOne({ accountId, bookingId: booked.body.bookingId }).lean();
    expect(saved.route).toMatchObject({ fromJobAt: "9:00 AM", fromPlace: "Houston 77002", toJobAt: null, longMin: 45 });
    expect(saved.route.driveInMin).toBeGreaterThan(0);
    expect(saved.route.driveHomeMin).toBeGreaterThan(0);
    const owner = google.emails.find((m) => m.to[0] === "owner@example.com");
    expect(owner.html).toContain("Your drive &middot; heavy traffic");
    expect(owner.html).toContain("From your 9:00 AM job (Houston 77002)");
    expect(owner.html).toContain("Then home");
    expect(owner.text).toContain("Your drive (heavy traffic):");
    expect(owner.text).toMatch(/- From your 9:00 AM job \(Houston 77002\): about \d+ min/);
  });

  it("new-booking email: a ready-made text to the customer, in their language", async () => {
    const { hold } = await holdFirstSlot();
    await book(hold.holdId, "owner-text-1", { language: "es" });
    const owner = google.emails.find((m) => m.to[0] === "owner@example.com");
    expect(owner.html).toContain("Text Carlos");
    // Gmail drops sms: links, so the button is a web link to a page that opens Messages.
    expect(owner.html).not.toContain("sms:");
    const link = owner.html.match(/https:\/\/api\.kpitaltech\.com(\/api\/public\/booking\/text\?t=[\w.-]+)/);
    expect(link).not.toBeNull();
    const opened = await request(app).get(link[1]);
    expect(opened.status).toBe(200);
    expect(opened.headers["content-type"]).toMatch(/text\/html/);
    expect(opened.text).toContain("sms:+13465550123?&amp;body=");
    expect(opened.text).toContain("Text Carlos");
    expect(opened.text).toContain("Ya recibimos su cita");
    const forged = await request(app).get(`${link[1].slice(0, -4)}AAAA`);
    expect(forged.status).toBe(404);
    expect(forged.text).not.toContain("sms:");
    const list = await authed(request(app).get("/api/bookings"));
    const { texts } = list.body[0];
    expect(texts.received.body).toMatch(/^¡Hola Carlos! Soy Kevin de We-Fix-Consoles\. Ya recibimos su cita para el /);
    expect(texts.onMyWay.href.startsWith("sms:+13465550123?&body=")).toBe(true);
    // The same texts as web links, for where sms: links are dropped (email, a chat with Claude).
    expect(texts.received.link).toMatch(/^https:\/\/api\.kpitaltech\.com\/api\/public\/booking\/text\?t=/);
    const onMyWay = await request(app).get(texts.onMyWay.link.replace("https://api.kpitaltech.com", ""));
    expect(onMyWay.status).toBe(200);
    expect(onMyWay.text).toContain("sms:+13465550123?&amp;body=");
    expect(onMyWay.text).toContain("Ya voy en camino a su cita");
    expect(onMyWay.text).toContain("Text Carlos");
  });

  it("logs a job record for a visit and asks for a review once; the list shows the record", async () => {
    process.env.BOOKING_EMAIL_FROM = "We-Fix-Consoles <bookings@we-fix-consoles.com>";
    const { hold } = await holdFirstSlot();
    const booked = await book(hold.holdId, "owner-log-1", { email: "ana@example.com" });
    const { bookingId } = booked.body;
    const entry = await newEntry();

    expect((await authed(request(app).post(`/api/bookings/${bookingId}/logged`).send({ entryId: "nope" }))).status).toBe(400);
    const otherAccount = await newEntry(new mongoose.Types.ObjectId());
    expect((await authed(request(app).post(`/api/bookings/${bookingId}/logged`).send({ entryId: String(otherAccount._id) }))).status).toBe(404);

    const logged = await authed(request(app).post(`/api/bookings/${bookingId}/logged`).send({ entryId: String(entry._id), askForReview: true }));
    expect(logged.body).toEqual({ ok: true, review: "sent" });
    const review = google.emails.filter((m) => m.subject === "Carlos, how did we do? ⭐");
    expect(review).toHaveLength(1);
    expect(review[0]).toMatchObject({ to: ["ana@example.com"], from: "We-Fix-Consoles <bookings@we-fix-consoles.com>", reply_to: "owner@example.com" });
    expect(review[0].html).toContain("https://g.page/r/Caxte1x8pJY0EBM/review");

    const list = await authed(request(app).get("/api/bookings"));
    expect(list.body[0].entry).toMatchObject({ _id: String(entry._id), total: 120 });
    expect(list.body[0].reviewRequestedAt).toBeTruthy();

    const again = await authed(request(app).post(`/api/bookings/${bookingId}/review`));
    expect(again.body).toEqual({ ok: false, review: "already_sent" });
    expect(google.emails.filter((m) => m.subject === "Carlos, how did we do? ⭐")).toHaveLength(1);
  });

  it("a visit without an email is logged without a review request", async () => {
    const { hold } = await holdFirstSlot();
    const booked = await book(hold.holdId, "owner-log-2");
    expect(booked.status, JSON.stringify(booked.body)).toBe(200);
    const entry = await newEntry();
    const logged = await authed(request(app).post(`/api/bookings/${booked.body.bookingId}/logged`).send({ entryId: String(entry._id), askForReview: true }));
    expect(logged.body).toEqual({ ok: true, review: "no_email" });
    expect((await Booking.findOne({ accountId }).lean()).entryId.toString()).toBe(String(entry._id));
  });
});

