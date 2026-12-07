// The record (entry) endpoints. Each lives in its own module under
// src/entries/handlers; the business rules they share are in src/entries.
export { list } from "../entries/handlers/list.js";
export { summary } from "../entries/handlers/summary.js";
export { businessStatement } from "../entries/handlers/businessStatement.js";
export { areaStats } from "../entries/handlers/areaStats.js";
export { callbackStats } from "../entries/handlers/callbackStats.js";
export { warrantyCandidates, refundCandidates } from "../entries/handlers/candidates.js";
export { getOne, create, update, remove } from "../entries/handlers/records.js";
export { addPayment, deletePayment } from "../entries/handlers/payments.js";
export { createEntryRecord } from "../entries/records.js";
export { normalizeSerial } from "../entries/input/jobDetails.js";
