import { addUtcDays, isTaxExemptOn, resolveReferenceOption } from "../../utils.js";
import { B2B_ENTRY_TYPES, MAX_PAYMENT_TERMS_DAYS } from "../../constants.js";
import { bodyHas } from "../body.js";

const MAX_WORK_ORDER_LENGTH = 60;

const NOT_B2B = {
  isB2B: false,
  businessOptionId: null,
  businessName: "",
  workOrderNumber: "",
  taxExempt: false,
  paymentTermsDays: 0,
  dueDate: null,
  business: null,
  error: null
};

const fail = (error) => ({ ...NOT_B2B, error });

// The business the request names, else the one the record already has.
async function resolveBusiness(accountId, body, existing) {
  const wasB2B = Boolean(existing?.isB2B);
  const previousBusinessId = wasB2B && existing.businessOptionId ? String(existing.businessOptionId) : null;
  const resolved = await resolveReferenceOption(accountId, "business", body?.businessOptionId);
  if (resolved.error) {
    return { error: resolved.error.includes("not found") ? "Business not found." : "Invalid business id." };
  }
  if (resolved.option) {
    return { business: resolved.option, businessOptionId: resolved.optionId, businessName: resolved.option.name, previousBusinessId };
  }
  return {
    business: null,
    businessOptionId: previousBusinessId,
    businessName: wasB2B ? existing.businessName || "" : "",
    previousBusinessId
  };
}

// The business's own work order number for the job. Left out, it keeps what
// the record already had.
function readWorkOrderNumber(body, existing) {
  if (bodyHas(body, "workOrderNumber")) {
    return String(body.workOrderNumber ?? "").trim().slice(0, MAX_WORK_ORDER_LENGTH);
  }
  return existing?.isB2B ? existing.workOrderNumber || "" : "";
}

// Returns { paymentTermsDays } or { error }.
function readPaymentTerms(body, { takesDefaults, business, existing }) {
  let paymentTermsDays = takesDefaults ? Number(business?.paymentTermsDays) || 0 : Number(existing.paymentTermsDays) || 0;
  if (bodyHas(body, "paymentTermsDays")) {
    const raw = body.paymentTermsDays;
    paymentTermsDays = raw === null || raw === "" ? 0 : Number(raw);
    if (!Number.isInteger(paymentTermsDays) || paymentTermsDays < 0 || paymentTermsDays > MAX_PAYMENT_TERMS_DAYS) {
      return { error: `Payment terms must be a whole number of days from 0 to ${MAX_PAYMENT_TERMS_DAYS}.` };
    }
  }
  return { paymentTermsDays, error: null };
}

// B2B: the record is sold to (or refunded to) a saved business rather than a
// walk-in customer. Returns the fields to store, plus the business document when
// this request named one (null when the stored link is simply being kept).
//
// A B2B record always names a business, so a missing or empty businessOptionId
// means "no change", never "remove"; unticking isB2B is how a record leaves B2B.
// That also keeps a record editable after its business was deleted: the link is
// gone but the name snapshot still says who it was for.
export async function resolveB2BFields(accountId, body, { type, date, existing = null } = {}) {
  const isB2B = bodyHas(body, "isB2B") ? Boolean(body.isB2B) : Boolean(existing?.isB2B);
  if (!isB2B || !B2B_ENTRY_TYPES.includes(type)) return NOT_B2B;

  const chosen = await resolveBusiness(accountId, body, existing);
  if (chosen.error) return fail(chosen.error);
  const { business, businessOptionId, businessName, previousBusinessId } = chosen;
  if (!businessOptionId && !businessName) {
    return fail("Choose the business this B2B record is for.");
  }

  const workOrderNumber = readWorkOrderNumber(body, existing);

  // Unless the request says otherwise, a record keeps its own tax treatment and
  // terms. A record that is only now becoming B2B, or is moving to a different
  // business, takes that business's defaults instead.
  const takesDefaults = !existing?.isB2B || (Boolean(business) && businessOptionId !== previousBusinessId);

  // An expired certificate no longer exempts anything, so the default follows
  // the certificate as of the record's own date. Ticking it by hand still works.
  const taxExempt = bodyHas(body, "taxExempt")
    ? Boolean(body.taxExempt)
    : takesDefaults ? isTaxExemptOn(business, date) : Boolean(existing.taxExempt);

  const terms = readPaymentTerms(body, { takesDefaults, business, existing });
  if (terms.error) return fail(terms.error);
  const { paymentTermsDays } = terms;

  return {
    isB2B: true,
    businessOptionId,
    businessName,
    workOrderNumber,
    taxExempt,
    paymentTermsDays,
    // No terms means no due date, so the record is never flagged overdue.
    dueDate: paymentTermsDays > 0 ? addUtcDays(date, paymentTermsDays) : null,
    business,
    error: null
  };
}

// On a B2B record the business is the customer: its details fill the customer
// fields so lists, search, receipts and refunds all show who paid. It is never
// linked to (or turned into) a walk-in customer profile.
export function businessAsCustomer(business) {
  return {
    customerName: business.name,
    customerPhone: business.phone || "",
    customerInstagram: "",
    customerEmail: business.email || "",
    customerAddress: business.address || "",
    customerReference: ""
  };
}
