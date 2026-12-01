// End-to-end test of online booking against a TEST copy of the backend (never
// the live site or the beta: it books dozens of visits). See README.md.
//
//   node scripts/booking-test/run.mjs --api <test copy URL>/api/public/booking \
//     --origin https://booking-beta.we-fix-consoles.pages.dev \
//     --addresses scripts/booking-test/addresses.json --out results.json [--rush 100] [--only area]
//
// Needs the test copy's environment (MONGODB_URI of the TEST database,
// GOOGLE_CALENDAR_* with GOOGLE_CALENDAR_ID = the test calendar,
// GOOGLE_CALENDAR_ACCOUNT_ID, BOOKING_AREA_TOKEN_SECRET) to sign cancel links
// and to check the database and the calendar after the rush.
//
// Three parts, every case with the answer it should get:
//   1. Address checks: one real address in every ZIP code of the owner's list,
//      plus other states, typos and made-up addresses.
//   2. Booking rules: confirmations that should go through and refusals that
//      should happen (caps, bad details, expired holds, cancel links).
//   3. Rush: N customers try to book the same day at the same moment.
import { readFileSync, writeFileSync } from "node:fs";
import mongoose from "mongoose";
import { signCancelToken } from "../../src/booking/area.js";
import { estimateMinutes } from "../../src/booking/drive.js";
import { Booking } from "../../src/booking/models.js";
import { zipVerdict } from "../../src/booking/zips.js";
import { resolveAddress } from "../../src/services/geoService.js";
import { listDayEvents } from "../../src/services/googleCalendar.js";
import { getSlotFinderSettings } from "../../src/slotFinder/settings.js";

const args = Object.fromEntries(
  process.argv.slice(2).reduce((pairs, arg, i, all) => (arg.startsWith("--") ? [...pairs, [arg.slice(2), all[i + 1]]] : pairs), [])
);
const API = String(args.api || "").replace(/\/+$/, "");
const ORIGIN = args.origin || "https://booking-beta.we-fix-consoles.pages.dev";
const RUSH = Number(args.rush || 100);
const OUT = args.out || "results.json";
if (!API || /we-fix-consoles\.com|booking-beta-dot|api\.kpitaltech\.com/.test(API)) {
  console.error("--api must be a TEST copy of the backend (not the live site or the beta).");
  process.exit(1);
}
const SECRET = process.env.BOOKING_AREA_TOKEN_SECRET;
const ACCOUNT = process.env.GOOGLE_CALENDAR_ACCOUNT_ID;
const RUN = Date.now().toString(36);
const TURNSTILE = "XXXX.DUMMY.TOKEN.XXXX";

// ── HTTP with timing ──
const calls = [];
async function api(method, path, body, headers = {}) {
  const started = Date.now();
  let status = 0;
  let data = {};
  let replay = false;
  try {
    const res = await fetch(`${API}${path}`, {
      method,
      headers: { Origin: ORIGIN, ...(body ? { "Content-Type": "application/json" } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(90000)
    });
    status = res.status;
    replay = res.headers.get("idempotent-replay") === "true";
    data = await res.json().catch(() => ({}));
  } catch (error) {
    data = { error: `network: ${error.name}` };
  }
  calls.push({ route: path.split("?")[0], status, ms: Date.now() - started });
  return { status, data, replay };
}
const enc = encodeURIComponent;
const pool = async (items, size, fn) => {
  const queue = [...items];
  const results = [];
  await Promise.all(Array.from({ length: size }, async () => {
    while (queue.length) {
      const item = queue.shift();
      results.push(await fn(item));
    }
  }));
  return results;
};
// The same "random" picks every run.
let seed = 42;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);

const checkArea = (address) => api("POST", "/check-area", { address, turnstileToken: TURNSTILE });
const outcomeOf = (res) =>
  res.status !== 200 ? `error ${res.status} ${res.data.error || ""}`.trim() : res.data.inside ? "inside" : res.data.reason === "address_not_found" ? "not_found" : "outside";

// ── 1. address checks ──
async function addressChecks(addresses) {
  const cases = [];
  for (const entry of Object.values(addresses)) {
    if (!entry.address) continue;
    const verdict = zipVerdict(entry.writtenZip);
    cases.push({
      group: entry.listed === "in" ? "ZIP codes you serve" : "ZIP codes you don't serve",
      name: `${entry.zip} ${entry.city}`,
      address: entry.address,
      expected: verdict?.served ? "inside" : "outside",
      censusZip: entry.census?.zip || ""
    });
  }
  const extra = [
    ["Other ways of typing", "all lowercase, no commas", "2200 post oak blvd houston tx 77056", "inside"],
    ["Other ways of typing", "ZIP+4", "2200 Post Oak Blvd, Houston, TX 77056-1234", "inside"],
    ["Other ways of typing", "no city or ZIP", "2200 Post Oak Blvd", "inside"],
    ["Other ways of typing", "with an apartment number", "1600 Smith St Apt 5, Houston, TX 77002", "inside"],
    ["Other ways of typing", "Street spelled out", "1600 Smith Street, Houston, TX 77002", "inside"],
    ["Other places", "Dallas", "1500 Marilla St, Dallas, TX 75201", "outside"],
    ["Other places", "Austin", "1100 Congress Ave, Austin, TX 78701", "outside"],
    ["Other places", "New Orleans (another state)", "1 Canal St, New Orleans, LA 70130", "outside"],
    ["Other places", "Friendswood (your out list)", "910 S Friendswood Dr, Friendswood, TX 77546", "outside"],
    ["Other places", "Downtown 77010 (your out list)", "1001 Avenida De Las Americas, Houston, TX 77010", "outside"],
    ["Not real addresses", "random letters", "asdfgh", "not_found"],
    ["Not real addresses", "made-up street", "12 Nowhere Rd Zzzz", "not_found"],
    ["Not real addresses", "street without a house number", "Post Oak Blvd, Houston, TX", "not_found"],
    ["Not real addresses", "empty", "", "error 400 address_required"]
  ];
  for (const [group, name, address, expected] of extra) cases.push({ group, name, address, expected });
  // Typos: reported, not scored (a miss is a nice-to-have, not a wrong answer).
  for (const [name, address] of [["typo in the city", "2200 Post Oak Blvd, Houstn, TX 77056"], ["typo in the street type", "2200 Post Oak Bvld, Houston, TX 77056"]]) {
    cases.push({ group: "Typos (not scored)", name, address, expected: "inside", unscored: true });
  }

  await pool(cases, 8, async (c) => {
    const res = await checkArea(c.address);
    c.actual = outcomeOf(res);
    c.pass = c.actual === c.expected;
    if (res.data.zip) c.answeredZip = res.data.zip;
    if (!c.pass && c.censusZip && c.censusZip !== c.address.match(/(\d{5})(-\d{4})?\s*$/)?.[1]) c.note = `the lookup puts this address in ${c.censusZip}`;
  });
  return cases;
}

// ── 2. booking rules ──
let phoneNumber = 100;
const nextPhone = () => `713555${String(phoneNumber++).padStart(4, "0")}`;
const details = (extra = {}) => ({ name: `TEST rule ${RUN}`, phone: nextPhone(), service: "hdmi", console: "ps5", turnstileToken: TURNSTILE, language: "en", ...extra });
const bookingKey = () => `rule-${RUN}-${Math.random().toString(36).slice(2, 10)}`;
const cancelLink = (bookingId, end) => signCancelToken(bookingId, SECRET, { expiresAt: new Date(new Date(end).getTime() + 14 * 86400000) });

async function bookingRules(addressPool, dates) {
  const results = [];
  const rule = async (name, expected, fn) => {
    let actual;
    try {
      actual = await fn();
    } catch (error) {
      actual = `script error: ${error.message}`;
    }
    results.push({ group: "Booking rules", name, expected, actual, pass: actual === expected });
  };
  const nextAddress = () => addressPool.shift();
  const area = async (address) => (await checkArea(address)).data.areaToken;
  const slots = async (token, date) => (await api("GET", `/slots?areaToken=${enc(token)}&date=${date}`)).data;
  const hold = (token, start) => api("POST", "/hold", { areaToken: token, start });
  const book = (holdId, extra = {}, key = bookingKey()) => api("POST", "/book", { ...details(extra), holdId }, { "Idempotency-Key": key });
  const said = (res) => (res.status === 200 ? (res.data.bookingId ? "confirmed" : "ok") : `${res.status} ${res.data.error || ""}`.trim());
  // Holds the first open window on that day (or, if none fits there, the next
  // day that has one) and returns everything needed to book it.
  const holdFirst = async (address, date) => {
    const token = await area(address);
    const order = [date, ...dates.filter((d) => d !== date)];
    for (const day of order) {
      const open = await slots(token, day);
      if (!Array.isArray(open) || open.length === 0) continue;
      const held = await hold(token, open[0].start);
      if (held.status === 200) return { token, start: open[0].start, date: day, holdId: held.data.holdId, held };
    }
    throw new Error(`no open time for ${address}`);
  };

  // Each rule on the next day in turn, so no single day fills up.
  let turn = 0;
  const day = () => dates[turn++ % dates.length];
  const [d1, d2, d3] = [dates[0], dates[1 % dates.length], dates[2 % dates.length]];
  let firstBooking = null;

  await rule("a normal booking is confirmed", "confirmed", async () => {
    const address = nextAddress();
    const h = await holdFirst(address, day());
    const res = await book(h.holdId);
    if (res.status === 200) firstBooking = { ...res.data, token: h.token, date: h.date, address };
    return said(res);
  });
  await rule("a booking in Spanish (deep clean, Xbox Series X) is confirmed", "confirmed", async () =>
    said(await book((await holdFirst(nextAddress(), day())).holdId, { language: "es", service: "deep_clean", console: "xbox_series_x" }))
  );
  await rule("\"Other\" with a description is confirmed", "confirmed", async () =>
    said(await book((await holdFirst(nextAddress(), day())).holdId, { service: "other", console: "ps4", issue: "Turns on but no picture" }))
  );
  await rule("\"Other\" without saying what's wrong is refused", "400 issue_required", async () =>
    said(await book((await holdFirst(nextAddress(), day())).holdId, { service: "other", console: "ps4" }))
  );
  await rule("stick drift on a console (controllers only) is refused", "400 invalid_console", async () =>
    said(await book((await holdFirst(nextAddress(), day())).holdId, { service: "stick_drift", console: "ps5" }))
  );
  await rule("a phone number that isn't a US mobile is refused", "400 invalid_phone", async () =>
    said(await book((await holdFirst(nextAddress(), day())).holdId, { phone: "123" }))
  );
  await rule("a one-letter name is refused", "400 invalid_name", async () => said(await book((await holdFirst(nextAddress(), day())).holdId, { name: "A" })));
  await rule("a broken email is refused", "400 invalid_email", async () => said(await book((await holdFirst(nextAddress(), day())).holdId, { email: "bob@" })));
  await rule("booking with a hold that doesn't exist is refused", "409 hold_expired", async () => said(await book("aaaaaaaaaaaaaaaaaaaaaaaa")));
  await rule("pressing Confirm twice books once (same booking back)", "same booking", async () => {
    const h = await holdFirst(nextAddress(), day());
    const key = bookingKey();
    const first = await book(h.holdId, {}, key);
    const again = await book(h.holdId, {}, key);
    return first.data.bookingId && first.data.bookingId === again.data.bookingId && again.replay ? "same booking" : `${said(first)} / ${said(again)}`;
  });
  await rule("a time someone else is holding can't be held", "409 slot_taken", async () => {
    const a = await holdFirst(nextAddress(), day());
    const otherToken = await area(nextAddress());
    return said(await hold(otherToken, a.start));
  });
  await rule("letting go of a hold frees the time for the next customer", "released, then held", async () => {
    const a = await holdFirst(nextAddress(), day());
    const released = await api("POST", "/release", { areaToken: a.token, holdId: a.holdId });
    const next = await hold(await area(nextAddress()), a.start);
    return released.data.released && next.status === 200 ? "released, then held" : `${JSON.stringify(released.data)} / ${said(next)}`;
  });
  await rule("a third upcoming visit on one phone is refused", "confirmed, confirmed, 409 phone_cap", async () => {
    const phone = nextPhone();
    const out = [];
    for (const date of [d1, d2, d3]) out.push(said(await book((await holdFirst(nextAddress(), date)).holdId, { phone })));
    return out.join(", ");
  });
  await rule("a second visit at one address on the same day is refused", "confirmed, 409 address_cap", async () => {
    const address = nextAddress();
    const firstHold = await holdFirst(address, day());
    const first = said(await book(firstHold.holdId));
    const second = said(await book((await holdFirst(address, firstHold.date)).holdId));
    return `${first}, ${second}`;
  });
  await rule("a time that isn't on the schedule is refused", "400 invalid_start", async () =>
    said(await hold(await area(nextAddress()), `${day()}T10:30:00-06:00`))
  );
  await rule("a made-up area pass is refused", "401 area_token_invalid", async () => said(await api("GET", `/days?areaToken=forged.token`)));
  await rule("the cancel link shows the booking", "booked, can cancel", async () => {
    const res = await api("POST", "/manage", { token: cancelLink(firstBooking.bookingId, firstBooking.end) });
    return res.status === 200 ? `${res.data.status}${res.data.canCancel ? ", can cancel" : ""}` : said(res);
  });
  await rule("a changed cancel link is refused", "401 link_invalid", async () => {
    const token = cancelLink(firstBooking.bookingId, firstBooking.end);
    return said(await api("POST", "/manage", { token: `${token.slice(0, -3)}abc` }));
  });
  await rule("cancelling from the link works once, then says it's already cancelled", "cancelled, already cancelled", async () => {
    const token = cancelLink(firstBooking.bookingId, firstBooking.end);
    const first = await api("POST", "/cancel", { token });
    const again = await api("POST", "/cancel", { token });
    return `${first.data.status === "cancelled" && first.data.alreadyCancelled === false ? "cancelled" : said(first)}, ${again.data.alreadyCancelled ? "already cancelled" : said(again)}`;
  });
  await rule("the cancelled time can be booked again", "confirmed", async () => {
    const token = await area(firstBooking.address);
    const open = await slots(token, firstBooking.date);
    if (!open.some((s) => s.start === firstBooking.start)) return "the time did not open up";
    return said(await book((await hold(token, firstBooking.start)).data.holdId));
  });
  return results;
}

// ── 3. rush ──
async function rush(customers, date) {
  const state = customers.map((c, i) => ({ ...c, i, outcome: null, tries: 0 }));
  const started = Date.now();
  for (let round = 1; round <= 10 && state.some((s) => !s.outcome); round++) {
    await Promise.all(
      state.filter((s) => !s.outcome).map(async (s) => {
        s.tries++;
        const open = await api("GET", `/slots?areaToken=${enc(s.token)}&date=${date}`);
        if (open.status !== 200) return void (s.outcome = `error ${open.status}`);
        if (open.data.length === 0) return void (s.outcome = "no time left that fits");
        const start = open.data[Math.floor(rand() * open.data.length)].start;
        const held = await api("POST", "/hold", { areaToken: s.token, start });
        if (held.status === 409) return void (s.refusal = held.data.error);
        if (held.status !== 200) return void (s.outcome = `error ${held.status}`);
        const booked = await api(
          "POST",
          "/book",
          { name: `TEST rush ${RUN}`, phone: `832555${String(1000 + s.i).padStart(4, "0")}`, service: "hdmi", console: "ps5", holdId: held.data.holdId, turnstileToken: TURNSTILE },
          { "Idempotency-Key": `rush-${RUN}-${s.i}-${round}` }
        );
        if (booked.status === 200) {
          s.outcome = "confirmed";
          s.bookingId = booked.data.bookingId;
          s.start = booked.data.start;
        } else if (booked.status === 409) s.refusal = booked.data.error;
        else s.outcome = `error ${booked.status}`;
      })
    );
  }
  for (const s of state) if (!s.outcome) s.outcome = `still refused (${s.refusal})`;
  return { state, seconds: Math.round((Date.now() - started) / 100) / 10 };
}

// ── main ──
const addresses = JSON.parse(readFileSync(args.addresses, "utf8"));
console.log("1/3 address checks…");
const areaCases = await addressChecks(addresses);
if (args.only === "area") {
  const scoredOnly = areaCases.filter((c) => !c.unscored);
  const partial = { ranAt: new Date().toISOString(), api: API, score: { passed: scoredOnly.filter((c) => c.pass).length, total: scoredOnly.length }, areaCases, ruleCases: [], rush: null };
  writeFileSync(OUT, JSON.stringify(partial, null, 1));
  console.log(`address checks: ${partial.score.passed}/${partial.score.total}`);
  for (const c of areaCases.filter((c) => !c.pass)) console.log(`${c.unscored ? "MISS (not scored)" : "FAIL"} [${c.group}] ${c.name}: expected ${c.expected}, got ${c.actual}${c.note ? ` (${c.note})` : ""} — ${c.address}`);
  process.exit(0);
}

// In-area addresses that passed, for the bookings (one per ZIP, and nearby
// house numbers on the same streets for the rush: one visit per address a day).
// The rush takes one customer from every ZIP first, so it spans the whole area.
const inside = areaCases.filter((c) => c.group === "ZIP codes you serve" && c.actual === "inside").map((c) => c.address);
const firstToken = (await checkArea(inside[0])).data.areaToken;
const dates = (await api("GET", `/days?areaToken=${enc(firstToken)}`)).data.map((d) => d.date);
const rushDate = dates[dates.length - 1];
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
const ruleDates = dates.filter((d) => d !== rushDate && d !== today);

console.log("2/3 booking rules…");
const ruleCases = await bookingRules([...inside.slice(0, 40)], ruleDates);

console.log(`3/3 rush: ${RUSH} customers on ${rushDate}…`);
const variants = [2, 4, 6].flatMap((step) => inside.map((address) => address.replace(/^(\d+)/, (n) => String(Number(n) + step))));
const customers = [];
for (let i = 0; i < variants.length && customers.length < RUSH; i += 20) {
  const batch = await Promise.all(variants.slice(i, i + 20).map(async (address) => ({ address, res: await checkArea(address) })));
  for (const { address, res } of batch) if (res.data.inside && customers.length < RUSH) customers.push({ address, token: res.data.areaToken });
}
const rushCalls = calls.length;
const { state, seconds } = await rush(customers, rushDate);
const rushStats = calls.slice(rushCalls);

await mongoose.connect(process.env.MONGODB_URI);
const booked = await Booking.find({ accountId: ACCOUNT, date: rushDate, status: "booked" }).sort({ start: 1 }).lean();
const settings = await getSlotFinderSettings(ACCOUNT);
await mongoose.disconnect();
// Back-to-back visits booked at the same moment must still leave the drive
// (same estimate the test copy uses) plus the buffer between them.
const home = await resolveAddress(settings.homeBase);
const legs = [];
for (let i = 0; i < booked.length; i++) {
  const from = i === 0 ? home : booked[i - 1];
  const free = i === 0 ? null : (new Date(booked[i].start) - new Date(booked[i - 1].end)) / 60000;
  const needed = estimateMinutes(from, booked[i]) + (i === 0 ? 0 : settings.bufferMinutes);
  legs.push({ at: booked[i].start, zip: booked[i].address.match(/\d{5}$/)?.[0] || "", needed, free, ok: free === null || needed <= free });
}
const events = (await listDayEvents(rushDate)).filter((e) => e.status !== "cancelled");
const confirmed = state.filter((s) => s.outcome === "confirmed");
const starts = confirmed.map((s) => s.start);
const eventStarts = events.map((e) => e.start?.dateTime);
const sorted = [...rushStats].map((c) => c.ms).sort((a, b) => a - b);
const pct = (p) => sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] || 0;
const serverErrors = rushStats.filter((c) => c.status === 0 || c.status >= 500).length;
const rushChecks = [
  { name: "no server errors or timeouts", pass: serverErrors === 0, actual: `${serverErrors} of ${rushStats.length} requests` },
  { name: "no time booked twice", pass: new Set(starts).size === starts.length, actual: `${confirmed.length} confirmed, ${new Set(starts).size} different times` },
  { name: "every confirmed booking has exactly one calendar event", pass: eventStarts.length === confirmed.length && new Set(eventStarts).size === eventStarts.length, actual: `${eventStarts.length} events for ${confirmed.length} bookings` },
  { name: "the database agrees", pass: booked.length === confirmed.length, actual: `${booked.length} booked records` },
  { name: "back-to-back visits leave enough drive time", pass: legs.every((l) => l.ok), actual: legs.filter((l) => l.free !== null).map((l) => `${l.zip}: needs ${l.needed} of ${l.free} min`).join("; ") || "one visit" },
  { name: "every customer got a clear answer", pass: state.every((s) => s.outcome === "confirmed" || s.outcome.startsWith("no time") || s.outcome.startsWith("still refused")), actual: summarize(state.map((s) => s.outcome)) }
];

function summarize(items) {
  const counts = {};
  for (const item of items) counts[item] = (counts[item] || 0) + 1;
  return Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(", ");
}

const scored = [...areaCases.filter((c) => !c.unscored), ...ruleCases];
const report = {
  ranAt: new Date().toISOString(),
  api: API,
  score: { passed: scored.filter((c) => c.pass).length, total: scored.length },
  areaCases,
  ruleCases,
  rush: {
    date: rushDate,
    customers: customers.length,
    seconds,
    confirmed: confirmed.length,
    times: [...new Set(starts)].sort(),
    route: legs,
    outcomes: summarize(state.map((s) => s.outcome)),
    retries: state.reduce((n, s) => n + s.tries - 1, 0),
    requests: rushStats.length,
    latencyMs: { p50: pct(50), p95: pct(95), max: sorted[sorted.length - 1] || 0 },
    checks: rushChecks
  }
};
writeFileSync(OUT, JSON.stringify(report, null, 1));
console.log(`score: ${report.score.passed}/${report.score.total}; rush: ${confirmed.length} confirmed of ${customers.length}, checks ${rushChecks.filter((c) => c.pass).length}/${rushChecks.length}`);
for (const c of scored.filter((c) => !c.pass)) console.log(`FAIL [${c.group}] ${c.name}: expected ${c.expected}, got ${c.actual}${c.note ? ` (${c.note})` : ""}`);
for (const c of rushChecks.filter((c) => !c.pass)) console.log(`FAIL [rush] ${c.name}: ${c.actual}`);
