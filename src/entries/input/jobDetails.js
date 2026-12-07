import { EXPENSE_CATEGORIES, LINE_ITEM_ENTRY_TYPES } from "../../constants.js";
import { bodyHas } from "../body.js";

const SCHEDULE_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const DEVICE_FIELDS = { deviceModel: 80, deviceSerial: 60, problemReported: 1000, deviceCondition: 1000, deviceAccessories: 300 };

// Serial numbers are compared as typed on the label: no spaces, upper case.
export function normalizeSerial(value) {
  return String(value || "").toUpperCase().replace(/\s+/g, "").slice(0, DEVICE_FIELDS.deviceSerial);
}

// The time of day a job is booked for and how long it should take. Only work
// done for a customer has an appointment; anything else drops it.
export function readSchedule(body, { type, existing = null } = {}) {
  if (!LINE_ITEM_ENTRY_TYPES.includes(type)) return { scheduledTime: "", scheduledMinutes: null, error: null };

  let scheduledTime = existing?.scheduledTime || "";
  if (bodyHas(body, "scheduledTime")) {
    scheduledTime = String(body.scheduledTime ?? "").trim();
    if (scheduledTime && !SCHEDULE_TIME.test(scheduledTime)) {
      return { error: 'scheduledTime must be a time like "15:00", or empty.' };
    }
  }

  let scheduledMinutes = existing?.scheduledMinutes ?? null;
  if (bodyHas(body, "scheduledMinutes")) {
    const raw = body.scheduledMinutes;
    scheduledMinutes = raw === null || raw === "" || raw === undefined ? null : Number(raw);
    if (scheduledMinutes !== null && (!Number.isInteger(scheduledMinutes) || scheduledMinutes < 15 || scheduledMinutes > 480)) {
      return { error: "scheduledMinutes must be a whole number from 15 to 480." };
    }
  }

  return { scheduledTime, scheduledMinutes: scheduledTime ? scheduledMinutes : null, error: null };
}

// The customer's device on a sale or repair. Anything the request leaves out
// keeps its stored value.
export function readDeviceFields(body, { type, existing = null } = {}) {
  return Object.fromEntries(
    Object.entries(DEVICE_FIELDS).map(([key, limit]) => {
      if (!LINE_ITEM_ENTRY_TYPES.includes(type)) return [key, ""];
      const value = bodyHas(body, key) ? String(body[key] ?? "").trim() : existing?.[key] || "";
      return [key, key === "deviceSerial" ? normalizeSerial(value) : value.slice(0, limit)];
    })
  );
}

// The free-text fields. A field the request leaves out keeps its value on an
// update and is empty on a create.
export function readTextFields(body, { type, existing = null }) {
  const sent = (key) => bodyHas(body, key) || !existing;
  const rawCategory = sent("category") ? String(body.category || "").trim() : existing.category || "";
  return {
    description: sent("description") ? String(body.description || "").trim() : existing.description || "",
    notes: sent("notes") ? String(body.notes || "").trim() : existing.notes || "",
    invoiceNote: sent("invoiceNote") ? String(body.invoiceNote || "").trim().slice(0, 1000) : existing.invoiceNote || "",
    category: type === "Expenses" && EXPENSE_CATEGORIES.includes(rawCategory) ? rawCategory : ""
  };
}
