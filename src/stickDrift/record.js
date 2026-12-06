// "Log record": turns a fixed Stick Drift work order into a Repair record (a job in Records) with one
// tap, built the way the owner logs stick drift jobs by hand: the saved stick drift service x the
// controllers at the order's price, the prepaid postage as its own line, and the TMR sticks taken from
// inventory (2 per controller). The record is made by the record form's own code (createEntryRecord),
// so it gets an invoice number, a warranty and a linked customer like any other job.
import { Entry } from "../models/Entry.js";
import { InventoryItem } from "../models/InventoryItem.js";
import { ReferenceOption } from "../models/ReferenceOption.js";
import { StickDriftWorkOrder } from "../models/StickDriftWorkOrder.js";
import { createEntryRecord } from "../controllers/entriesController.js";
import { PAYMENT_METHODS } from "../constants.js";
import { chicagoDateString } from "../slotFinder/time.js";
import { getWorkOrder } from "./service.js";
import { StickDriftError } from "./statusMachine.js";

// Once it's fixed: from "repaired" on, cancelled orders never.
export const RECORD_STATUSES = ["repaired", "paid", "shipped_back", "delivered"];
export const PARTS_PER_CONTROLLER = 2;
// Shown in Records as "How they found us".
export const RECORD_REFERENCE = "We Fix Stick Drift";
const LOCK_MS = 60 * 1000;
const FALLBACK_SERVICE_NAME = "Stick drift repair (mail-in)";

const toDollars = (cents) => Math.round(Number(cents) || 0) / 100;

// The prepaid label the customer used (one they switched away from doesn't count).
function usedPrepaidLabel(workOrder) {
  return workOrder.postage?.status === "ready" && workOrder.shipping !== "self";
}

function formatPhone(e164) {
  const digits = String(e164 || "").replace(/\D/g, "");
  const ten = digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
  return ten.length === 10 ? `+1 (${ten.slice(0, 3)}) ${ten.slice(3, 6)}-${ten.slice(6)}` : String(e164 || "");
}

function returnAddressText({ street1, street2, city, state, zip }) {
  return [[street1, street2].filter(Boolean).join(" "), city, `${state} ${zip}`].filter(Boolean).join(", ");
}

// The owner's saved stick drift service, matched by name, so the job counts with their other stick
// drift jobs. The one with "repair" in its name wins over, say, a full controller refresh.
async function findStickDriftService(accountId) {
  const options = await ReferenceOption.find({ accountId, kind: "product_service" }).select("name price optionType").lean();
  const matches = options.filter((option) => /stick\s*drift/i.test(option.name));
  return matches.find((option) => /repair/i.test(option.name)) || matches[0] || null;
}

const matchesModel = (item, model) =>
  /xbox/i.test(model) ? /xbox/i.test(item.name) : /ps5|dualsense|playstation/i.test(item.name);

// Inventory that could be the sticks: anything named TMR or stick. The suggestion is the one last used
// on a record for this controller type, else the one for this type with the most in stock.
async function partChoices(accountId, workOrder) {
  const model = workOrder.controller.model;
  const needed = workOrder.controller.quantity * PARTS_PER_CONTROLLER;
  const items = await InventoryItem.find({ accountId, $or: [{ name: /tmr|stick/i }, { sku: /tmr/i }] })
    .select("name sku quantity costPerUnit")
    .lean();
  const choices = items
    .map((item) => ({
      itemId: String(item._id),
      name: item.name,
      sku: item.sku,
      inStock: item.quantity,
      costPerUnit: item.costPerUnit,
      matchesModel: matchesModel(item, model),
    }))
    .sort((a, b) => Number(b.matchesModel) - Number(a.matchesModel) || b.inStock - a.inStock);

  const forModel = choices.filter((choice) => choice.matchesModel);
  let suggested = null;
  if (forModel.length > 0) {
    const last = await Entry.findOne({ accountId, "inventoryUsage.itemId": { $in: forModel.map((choice) => choice.itemId) } })
      .sort({ date: -1, createdAt: -1 })
      .select("inventoryUsage")
      .lean();
    const lastUsed = last?.inventoryUsage?.map((usage) => String(usage.itemId)).find((id) => forModel.some((c) => c.itemId === id));
    const pick = forModel.find((choice) => choice.itemId === lastUsed && choice.inStock >= needed)
      || forModel.find((choice) => choice.inStock >= needed)
      || null;
    if (pick) suggested = { itemId: pick.itemId, quantity: needed };
  }
  return { choices, suggested, needed };
}

function recordLines(workOrder, service) {
  const quantity = workOrder.controller.quantity;
  const lines = [
    {
      ...(service ? { productServiceOptionId: String(service._id) } : {}),
      name: service ? service.name : FALLBACK_SERVICE_NAME,
      quantity,
      unitPrice: toDollars(workOrder.priceCents / quantity),
    },
  ];
  if (usedPrepaidLabel(workOrder)) {
    lines.push({ name: "USPS postage to us (prepaid label)", quantity: 1, unitPrice: toDollars(workOrder.postage.amountCents) });
  }
  return lines;
}

// What the owner pays out on this order besides parts: the prepaid postage (billed by Shippo when
// scanned, and charged back to the customer on the invoice) and the return label bought in the app.
function postageExpenseCents(workOrder) {
  const inbound = usedPrepaidLabel(workOrder) ? workOrder.postage.amountCents || 0 : 0;
  const outbound = workOrder.returnPostage?.status === "ready" ? workOrder.returnPostage.amountCents || 0 : 0;
  return inbound + outbound;
}

// Is the logged record still there? A record deleted from Records can be logged again.
async function loggedRecord(workOrder) {
  if (!workOrder.record?.entryId) return null;
  const entry = await Entry.findOne({ _id: workOrder.record.entryId, accountId: workOrder.accountId })
    .select("invoiceNumber income salesTax status jobStatus date")
    .lean();
  return entry;
}

function recordSummary(entry) {
  return entry
    ? {
        entryId: String(entry._id),
        invoiceNumber: entry.invoiceNumber,
        income: entry.income,
        salesTax: entry.salesTax,
        status: entry.status,
        date: entry.date,
      }
    : null;
}

// What "Log record" will save, so the app can show it before the tap.
export async function recordPreview(accountId, workOrderNumber) {
  const workOrder = await getWorkOrder(accountId, workOrderNumber);
  const logged = await loggedRecord(workOrder);
  const service = await findStickDriftService(accountId);
  const parts = await partChoices(accountId, workOrder);
  return {
    canLog: RECORD_STATUSES.includes(workOrder.status) && !logged,
    logged: recordSummary(logged),
    lines: recordLines(workOrder, service),
    serviceFound: Boolean(service),
    expense: toDollars(postageExpenseCents(workOrder)),
    parts,
    paymentMethods: PAYMENT_METHODS,
    // Paid on the work order already: the record should say how.
    paidAlready: ["paid", "shipped_back", "delivered"].includes(workOrder.status),
  };
}

// Logs the record. inventoryItemId: null for no parts; partsQuantity defaults to 2 per controller.
// paymentMethod: "" leaves the record Done but unpaid; one of PAYMENT_METHODS logs it Paid.
export async function logRecord(accountId, workOrderNumber, { inventoryItemId = null, partsQuantity, paymentMethod = "" } = {}, { now = new Date() } = {}) {
  const workOrder = await getWorkOrder(accountId, workOrderNumber);
  if (!RECORD_STATUSES.includes(workOrder.status)) {
    throw new StickDriftError("Log the record once the controller is fixed.", "record_too_early", 409);
  }
  const logged = await loggedRecord(workOrder);
  if (logged) {
    throw new StickDriftError(`Already logged as ${logged.invoiceNumber || "a record"}.`, "record_exists", 409);
  }
  const method = String(paymentMethod || "").trim();
  if (method && !PAYMENT_METHODS.includes(method)) {
    throw new StickDriftError(`Payment method must be one of: ${PAYMENT_METHODS.join(", ")}.`, "invalid", 400);
  }

  const scope = { _id: workOrder._id, accountId: workOrder.accountId };
  const claimed = await StickDriftWorkOrder.findOneAndUpdate(
    { ...scope, $or: [{ recordLoggingAt: null }, { recordLoggingAt: { $lt: new Date(now.getTime() - LOCK_MS) } }] },
    { $set: { recordLoggingAt: now } },
    { new: true }
  );
  if (!claimed) throw new StickDriftError("The record is already being logged. Reload in a moment.", "conflict", 409);

  try {
    const service = await findStickDriftService(accountId);
    const { customer, controller, returnAddress, returnTracking } = workOrder;
    const quantity = inventoryItemId ? Number(partsQuantity ?? controller.quantity * PARTS_PER_CONTROLLER) : 0;
    const notes = [
      `We Fix Stick Drift mail-in ${workOrder.workOrderNumber}.`,
      `Return address: ${returnAddressText(returnAddress)}`,
      returnTracking?.number ? `Return tracking: ${[returnTracking.carrier, returnTracking.number].filter(Boolean).join(" ")}` : "",
    ].filter(Boolean);

    const { entry, error } = await createEntryRecord(accountId, {
      type: "Repair",
      date: chicagoDateString(now),
      description: `Mail-in ${workOrder.workOrderNumber} · ${controller.quantity} x ${controller.model}`,
      items: recordLines(workOrder, service),
      expense: toDollars(postageExpenseCents(workOrder)),
      inventoryUsage: inventoryItemId ? [{ itemId: String(inventoryItemId), quantity }] : [],
      customerName: `${customer.firstName} ${customer.lastName}`.trim(),
      customerPhone: formatPhone(customer.phone),
      customerEmail: customer.email || "",
      customerReference: RECORD_REFERENCE,
      // The job was done at the shop, not at the customer's address, so the record has no job address
      // (it would land mail-in customers on the service-area map); the return address is in the notes.
      deviceModel: controller.model,
      problemReported: "Stick drift",
      notes: notes.join("\n"),
      jobStatus: "Done",
      status: method ? "Paid" : "Completed",
      paymentMethod: method,
      // The warranty text speaks for the business on the account, not for We Fix Stick Drift.
      suppressSms: true,
    });
    if (error) throw new StickDriftError(error, "record_invalid", 400);

    const updated = await StickDriftWorkOrder.findOneAndUpdate(
      scope,
      { $set: { record: { entryId: entry._id, invoiceNumber: entry.invoiceNumber, loggedAt: now }, recordLoggingAt: null } },
      { new: true }
    );
    return { workOrder: updated, record: recordSummary(entry) };
  } catch (err) {
    await StickDriftWorkOrder.updateOne(scope, { $set: { recordLoggingAt: null } });
    throw err;
  }
}
