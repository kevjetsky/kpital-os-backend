import { computeAmounts, roundMoney } from "../../utils.js";
import { ENTRY_TYPES, SALES_TAX_RATE } from "../../constants.js";
import { bodyHas } from "../body.js";
import { assertInventoryUsageAvailable } from "../inventoryUsage.js";
import { resolveAddressFields } from "./address.js";
import { resolveB2BFields } from "./b2b.js";
import { resolveCallbackFields } from "./callback.js";
import { resolveCustomerFields } from "./customer.js";
import { readDeviceFields, readSchedule, readTextFields } from "./jobDetails.js";
import { priceFromLines, resolveLineItems } from "./lineItems.js";
import { readAmounts, resolveInventory } from "./money.js";
import { resolveProductServiceFields } from "./productService.js";
import { resolveRefundOf } from "./refund.js";
import { resolvePaymentMethod, resolveStatus } from "./status.js";
import { resolveTaxRate } from "./taxRate.js";

// Returns { type, date } or { error }.
function readTypeAndDate(body, existing) {
  const type = body.type ? String(body.type) : existing?.type || "";
  if (!ENTRY_TYPES.includes(type)) return { error: `Type must be one of: ${ENTRY_TYPES.join(", ")}.` };
  const date = body.date ? new Date(body.date) : existing ? existing.date : new Date(NaN);
  if (Number.isNaN(date.getTime())) return { error: "Invalid date." };
  return { type, date, error: null };
}

// The warranty text asks for a review, which reads oddly sent to a store on
// every unit, so a new B2B record stays quiet unless the request says otherwise.
function readSuppressSms(body, { existing, isB2B }) {
  if (bodyHas(body, "suppressSms")) return Boolean(body.suppressSms);
  return existing ? !!existing.suppressSms : isB2B;
}

// The B2B fields as they are stored on the record.
function b2bValues(b2b) {
  return {
    isB2B: b2b.isB2B,
    businessOptionId: b2b.businessOptionId,
    businessName: b2b.businessName,
    workOrderNumber: b2b.workOrderNumber,
    taxExempt: b2b.taxExempt,
    paymentTermsDays: b2b.paymentTermsDays,
    dueDate: b2b.dueDate
  };
}

// Everything a create or an update decides about a record, from the request
// and (on an update) the record as it stands. A field the request leaves out
// keeps its current value on an update and its default on a create. Returns
// { error } for a request that cannot be saved, or { previousUsage, values }.
//
// The steps run in this order on purpose: it decides which error a request
// with several problems gets, and a customer is linked (or created) before the
// checks that come after it.
export async function resolveEntryInput(accountId, body, { existing = null, entryId = null } = {}) {
  const fail = (error) => ({ error });

  const basics = readTypeAndDate(body, existing);
  if (basics.error) return fail(basics.error);
  const { type, date } = basics;
  const text = readTextFields(body, { type, existing });

  const amounts = readAmounts(body, existing);
  if (amounts.error) return fail(amounts.error);
  const inventory = await resolveInventory(accountId, body, existing);
  if (inventory.error) return fail(inventory.error);

  const statuses = resolveStatus(body, { existing });
  if (statuses.error) return fail(statuses.error);
  const schedule = readSchedule(body, { type, existing });
  if (schedule.error) return fail(schedule.error);
  const device = readDeviceFields(body, { type, existing });

  const callback = await resolveCallbackFields(accountId, body, { selfId: entryId, existing });
  if (callback.error) return fail(callback.error);
  const b2b = await resolveB2BFields(accountId, body, { type, date, existing });
  if (b2b.error) return fail(b2b.error);
  const suppressSms = readSuppressSms(body, { existing, isB2B: b2b.isB2B });

  const payment = resolvePaymentMethod(body, { status: statuses.status, existing });
  if (payment.error) return fail(payment.error);

  const customer = await resolveCustomerFields(accountId, body, { type, b2b, existing });
  if (customer.error) return fail(customer.error);
  const product = await resolveProductServiceFields(accountId, body, { isB2B: b2b.isB2B, existing });
  if (product.error) return fail(product.error);

  const lines = await resolveLineItems(accountId, body, { type, isB2B: b2b.isB2B, existing });
  if (lines.error) return fail(lines.error);
  const priced = priceFromLines(lines, { body, income: amounts.income, product: product.product });
  if (priced.error) return fail(priced.error);

  if (!text.description && !priced.product.productServiceName) {
    return fail("Description is required when no product/service is selected.");
  }

  const location = await resolveAddressFields(body, {
    customerAddress: customer.customer.customerAddress,
    existing,
    business: b2b.business
  });

  const refund = await resolveRefundOf(accountId, body, { type, selfId: entryId, existing });
  if (refund.error) return fail(refund.error);

  const taxRate = await resolveTaxRate(accountId, body, { existing, refundOf: refund.refundOf });
  const expense = roundMoney(amounts.manualExpense + inventory.inventoryCost);
  const money = computeAmounts(priced.income, expense, type, taxRate, { taxExempt: b2b.taxExempt });
  await assertInventoryUsageAvailable(accountId, inventory.previousUsage, inventory.usage);

  return {
    error: null,
    previousUsage: inventory.previousUsage,
    values: {
      date,
      type,
      description: text.description,
      ...money,
      ...customer.customer,
      ...location,
      ...b2bValues(b2b),
      refundOf: refund.refundOf,
      ...priced.product,
      inventoryUsage: inventory.usage,
      inventoryCost: inventory.inventoryCost,
      status: statuses.status,
      jobStatus: statuses.jobStatus,
      scheduledTime: schedule.scheduledTime,
      scheduledMinutes: schedule.scheduledMinutes,
      items: lines.items,
      ...device,
      invoiceNote: text.invoiceNote,
      taxRate: Number.isFinite(taxRate) ? taxRate : SALES_TAX_RATE,
      paymentMethod: payment.paymentMethod,
      notes: text.notes,
      category: text.category,
      isWarrantyCallback: callback.isWarrantyCallback,
      callbackOf: callback.callbackOf,
      callbackReason: callback.callbackReason,
      suppressSms
    }
  };
}
