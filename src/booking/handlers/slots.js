// GET /days, GET /slots, POST /hold and POST /release: picking a window.
import { addMinutes, isValidDateString, toChicagoRfc3339 } from "../../slotFinder/time.js";
import { publicSlots } from "../availability.js";
import { context, freshSlots, offered, parseStart, windowDates, windowFits } from "../http/context.js";
import { HttpError, log } from "../http/errors.js";
import { rateLimit, requireArea } from "../http/guards.js";
import { placeHold, releaseOwnHold } from "../store.js";

// The customer's own hold still counts as open for them.
const holdIdOf = (query) => (typeof query.holdId === "string" ? query.holdId : null);

// The days with a window that fits this address.
export async function days(req, res) {
  const ctx = await context(req);
  await rateLimit(ctx, "slots");
  const area = requireArea(ctx, req.query.areaToken);
  const byDate = await offered(ctx, area, windowDates(ctx), { exceptHoldId: holdIdOf(req.query) });
  res.json([...byDate].filter(([, slots]) => slots.length > 0).map(([date, slots]) => ({ date, free: slots.length })));
}

// A day's windows.
export async function slots(req, res) {
  const ctx = await context(req);
  await rateLimit(ctx, "slots");
  const area = requireArea(ctx, req.query.areaToken);
  const date = String(req.query.date || "");
  if (!isValidDateString(date) || !windowDates(ctx).includes(date)) throw new HttpError(400, "invalid_date");
  res.json(publicSlots((await offered(ctx, area, [date], { exceptHoldId: holdIdOf(req.query) })).get(date)));
}

// Hold a window for 10 minutes.
export async function hold(req, res) {
  const ctx = await context(req);
  await rateLimit(ctx, "hold");
  const body = req.body || {};
  const area = requireArea(ctx, body.areaToken);
  const { at, date, hhmm } = parseStart(ctx, body.start);
  const accountId = ctx.config.ownerAccountId;
  if (typeof body.replaceHoldId === "string" && body.replaceHoldId) await releaseOwnHold(accountId, body.replaceHoldId, area.k);

  if (!(await windowFits(ctx, area, date, hhmm))) {
    log("booking_rejected", { route: "hold", reason: "slot_unavailable" });
    throw new HttpError(409, "slot_taken", { slots: await freshSlots(ctx, area, date) });
  }
  const held = await placeHold(
    accountId,
    {
      slotKey: `${date}T${hhmm}`,
      date,
      start: at,
      end: addMinutes(at, ctx.config.jobMinutes),
      holdMinutes: ctx.config.holdMinutes,
      area: { address: area.a, lat: area.p.lat, lng: area.p.lng, key: area.k }
    },
    ctx.now
  );
  if (!held.ok) {
    log("booking_rejected", { route: "hold", reason: "conflict" });
    throw new HttpError(409, "slot_taken", { slots: await freshSlots(ctx, area, date) });
  }
  res.json({ holdId: held.holdId, start: toChicagoRfc3339(at), expiresAt: held.expiresAt.toISOString() });
}

// The customer changed their address or left: free their held time for others
// now instead of in 10 minutes. Only their own plain hold (same address).
export async function release(req, res) {
  const ctx = await context(req);
  await rateLimit(ctx, "slots");
  const body = req.body || {};
  const area = requireArea(ctx, body.areaToken);
  const released = await releaseOwnHold(ctx.config.ownerAccountId, body.holdId, area.k);
  res.json({ released });
}
