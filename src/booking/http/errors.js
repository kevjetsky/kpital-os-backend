// Errors and logging for the public booking API. Every error answers
// { error: "<code>" } with the codes the booking page knows.
import { SlotFinderError } from "../../slotFinder/errors.js";
import { RoutesBudgetError } from "../drive.js";

export class HttpError extends Error {
  constructor(status, code, extra = {}) {
    super(code);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export const log = (event, fields = {}) => console.log(JSON.stringify({ event, ...fields }));

// Wraps an async handler so a thrown error reaches the error handler below.
export const route = (handler) => async (req, res, next) => {
  try {
    await handler(req, res);
  } catch (error) {
    next(error);
  }
};

export const notFound = (_req, res) => res.status(404).json({ error: "not_found" });

// eslint-disable-next-line no-unused-vars
export function errorHandler(error, _req, res, _next) {
  if (error instanceof HttpError) {
    if (error.extra.retryAfterSec) res.set("Retry-After", String(error.extra.retryAfterSec));
    return res.status(error.status).json({ error: error.code, ...error.extra });
  }
  if (error?.type === "entity.parse.failed") return res.status(400).json({ error: "invalid_json" });
  if (error?.type === "entity.too.large") return res.status(413).json({ error: "too_large" });
  if (error instanceof RoutesBudgetError) return res.status(503).json({ error: "maps_budget" });
  if (error instanceof SlotFinderError) {
    log("booking_error", { status: error.status, error: error.message });
    if (error.status === 400) return res.status(400).json({ error: "address_unreachable" });
    return res.status(error.status === 503 ? 503 : 502).json({ error: "upstream_failed" });
  }
  console.error("Booking failed:", error?.stack || error);
  return res.status(500).json({ error: "server_error" });
}
