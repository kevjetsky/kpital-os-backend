import { toPaymentMethod, toStatus } from "../../utils.js";
import { FINISHED_JOB_STATUSES, JOB_STATUSES, PAYMENT_METHODS } from "../../constants.js";
import { bodyHas } from "../body.js";

// A record saved before job status existed reads as In progress while Pending,
// and Done once it was completed or paid.
export function jobStatusOf(entry) {
  if (entry?.jobStatus && JOB_STATUSES.includes(entry.jobStatus)) return entry.jobStatus;
  return entry?.status === "Pending" ? "In progress" : "Done";
}

// The legacy `status` the request sent, or null. Returns { legacy } or { error }.
function readLegacyStatus(body) {
  if (!bodyHas(body, "status") || body.status === undefined || body.status === null || body.status === "") {
    return { legacy: null, error: null };
  }
  const legacy = toStatus(body.status);
  return legacy ? { legacy, error: null } : { error: "Status must be Pending, Completed, or Paid." };
}

// Where the work stands. Returns { jobStatus } or { error }.
function readJobStatus(body, legacy, current) {
  if (bodyHas(body, "jobStatus") && body.jobStatus) {
    const jobStatus = String(body.jobStatus).trim();
    if (!JOB_STATUSES.includes(jobStatus)) {
      return { error: `Job status must be one of: ${JOB_STATUSES.join(", ")}.` };
    }
    return { jobStatus, error: null };
  }
  if (legacy === "Pending") {
    return { jobStatus: current && !FINISHED_JOB_STATUSES.includes(current) ? current : "In progress", error: null };
  }
  if (legacy) {
    return { jobStatus: current && FINISHED_JOB_STATUSES.includes(current) ? current : "Done", error: null };
  }
  return { jobStatus: current || "In progress", error: null };
}

// Job status (where the work stands) and the stored `status`, which is kept in
// step for older callers and the warranty clock: Paid when paid, otherwise
// Completed once the job is Ready or Done, otherwise Pending.
//
// jobStatus sets the work's progress. `status` says whether it is paid; sent on
// its own, as older callers and the MCP do, Completed and Paid also mean the
// work is finished and Pending that it is not.
export function resolveStatus(body, { existing = null } = {}) {
  const { legacy, error } = readLegacyStatus(body);
  if (error) return { error };

  const current = existing ? jobStatusOf(existing) : null;
  const job = readJobStatus(body, legacy, current);
  if (job.error) return { error: job.error };
  const { jobStatus } = job;

  const paid = legacy ? legacy === "Paid" : bodyHas(body, "paid") ? Boolean(body.paid) : existing?.status === "Paid";
  const status = paid ? "Paid" : FINISHED_JOB_STATUSES.includes(jobStatus) ? "Completed" : "Pending";
  return { jobStatus, status, error: null };
}

// How the record was paid. A record marked Paid needs a method unless payment
// lines already say how. Returns { paymentMethod } or { error }.
export function resolvePaymentMethod(body, { status, existing = null }) {
  let paymentMethod = toPaymentMethod(existing?.paymentMethod) || "";
  if (bodyHas(body, "paymentMethod")) {
    const rawPaymentMethod = String(body.paymentMethod || "").trim();
    const parsedMethod = toPaymentMethod(rawPaymentMethod);
    if (rawPaymentMethod && !parsedMethod) {
      return { error: `Payment method must be one of: ${PAYMENT_METHODS.join(", ")}.` };
    }
    paymentMethod = parsedMethod;
  }
  if (status === "Paid" && !paymentMethod && (existing?.payments || []).length === 0) {
    return { error: "A payment method is required to mark a record as Paid." };
  }
  return { paymentMethod, error: null };
}
