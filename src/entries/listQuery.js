import { ENTRY_STATUSES, ENTRY_TYPES, JOB_STATUSES } from "../constants.js";
import { overdueFilter } from "./billing.js";
import { isObjectId, isTruthyFlag, searchRegex } from "./body.js";
import { hasRange, parseDayRange } from "./dateRange.js";

// Which record types each list screen shows. Mirrors JOB_TYPES and
// EXPENSE_LIST_TYPES in the frontend's lib/entry-types.ts.
const LIST_KIND_TYPES = {
  jobs: ["Repair", "Sales", "Refund"],
  expenses: ["Expenses", "Payroll", "Owner Draw"]
};

const SEARCH_FIELDS = [
  "description", "notes", "customerName", "customerPhone", "customerInstagram", "customerEmail",
  "customerReference", "customerAddress", "addressNeighborhood", "invoiceNumber", "deviceModel",
  "deviceSerial", "problemReported", "businessName", "workOrderNumber", "productServiceName",
  "items.name", "category"
];

const and = (query, ...conditions) => {
  query.$and = [...(query.$and || []), ...conditions];
};

// "true"/"1" sets the field, "false"/"0" excludes it, anything else is ignored.
function applyFlag(query, field, raw) {
  if (raw === undefined) return;
  const flag = String(raw).toLowerCase();
  if (flag === "true" || flag === "1") query[field] = true;
  else if (flag === "false" || flag === "0") query[field] = { $ne: true };
}

// Each filter adds its condition to the query and returns an error message for
// a value it cannot use. They run in a fixed order, so a request with several
// bad values always gets the same error.
const FILTERS = [
  // The two record lists: jobs (work billed to a customer) and expenses (money
  // paid out). An explicit type filter, applied further down, narrows this.
  (query, { kind }) => {
    if (!kind) return null;
    const types = LIST_KIND_TYPES[String(kind)];
    if (!types) return "kind must be jobs or expenses.";
    query.type = { $in: types };
    return null;
  },
  (query, { from, to }) => {
    const { range, error } = parseDayRange(from, to);
    if (error) return error;
    if (hasRange(range)) query.date = range;
    return null;
  },
  // Mirrors paymentStatusOf on the client: a refund is neither paid nor owed,
  // and a record with money against it that is not yet Paid is partly paid.
  (query, { payment }) => {
    if (!payment) return null;
    const somePayment = { payments: { $elemMatch: { amount: { $gt: 0 } } } };
    const conditions = {
      Paid: [{ status: "Paid" }],
      // Unpaid and partly paid together: everything money is still owed on.
      Owed: [{ status: { $ne: "Paid" } }],
      "Partly paid": [{ status: { $ne: "Paid" } }, somePayment],
      Unpaid: [{ status: { $ne: "Paid" } }, { $nor: [somePayment] }]
    }[String(payment)];
    if (!conditions) return "payment must be Paid, Owed, Partly paid or Unpaid.";
    and(query, { type: { $ne: "Refund" } }, ...conditions);
    return null;
  },
  // Records saved before job status existed have none; they count by the
  // status they carry, the same way jobStatusOf reads them.
  (query, { jobStatus }) => {
    if (!jobStatus) return null;
    const wanted = String(jobStatus).split(",").map((value) => value.trim()).filter(Boolean);
    if (wanted.some((value) => !JOB_STATUSES.includes(value))) {
      return `jobStatus filter must be one of: ${JOB_STATUSES.join(", ")}.`;
    }
    const legacy = [];
    if (wanted.includes("In progress")) legacy.push("Pending");
    if (wanted.includes("Done")) legacy.push("Completed", "Paid");
    const legacyMatch = legacy.length ? [{ jobStatus: { $exists: false }, status: { $in: legacy } }] : [];
    and(query, { $or: [{ jobStatus: { $in: wanted } }, ...legacyMatch] });
    return null;
  },
  (query, { zip }) => {
    if (!zip) return null;
    const zipFilter = String(zip).trim();
    if (!/^\d{5}$/.test(zipFilter)) return "zip must be a 5-digit ZIP code.";
    query.addressZip = zipFilter;
    return null;
  },
  // Combined with $and so it narrows, rather than replaces, a type or status
  // filter given alongside it.
  (query, { overdue }) => {
    if (isTruthyFlag(overdue)) {
      and(query, ...Object.entries(overdueFilter()).map(([field, condition]) => ({ [field]: condition })));
    }
    return null;
  },
  (query, { b2b }) => {
    applyFlag(query, "isB2B", b2b);
    return null;
  },
  (query, { businessOptionId }) => {
    if (!businessOptionId) return null;
    const businessFilter = String(businessOptionId).trim();
    if (!isObjectId(businessFilter)) return "Invalid businessOptionId.";
    query.businessOptionId = businessFilter;
    return null;
  },
  (query, { callbacks }) => {
    applyFlag(query, "isWarrantyCallback", callbacks);
    return null;
  },
  (query, { type, kind }) => {
    if (!type) return null;
    const typeFilter = String(type);
    if (!ENTRY_TYPES.includes(typeFilter)) return `Type filter must be one of: ${ENTRY_TYPES.join(", ")}.`;
    if (query.type && !query.type.$in.includes(typeFilter)) return `Type ${typeFilter} is not in the ${kind} list.`;
    query.type = typeFilter;
    return null;
  },
  (query, { status }) => {
    if (!status) return null;
    const statusFilter = String(status);
    if (!ENTRY_STATUSES.includes(statusFilter)) return "Status filter must be Pending, Completed, or Paid.";
    query.status = statusFilter;
    return null;
  },
  (query, { search }) => {
    const searchText = String(search || "").trim();
    if (searchText) {
      const pattern = searchRegex(searchText);
      query.$or = SEARCH_FIELDS.map((field) => ({ [field]: pattern }));
      const phone = phonePattern(searchText);
      if (phone) query.$or.push({ customerPhone: phone });
    }
    return null;
  }
];

// A search that is a phone number, or part of one ("3465550123", "346-555"),
// finds it however the number was saved: "(346) 555-0123", "346.555.0123".
function phonePattern(text) {
  if (!/^[\d\s().+-]+$/.test(text)) return null;
  const digits = text.replace(/\D/g, "").slice(0, 15);
  return digits.length >= 3 ? new RegExp(digits.split("").join("\\D*")) : null;
}

// The Mongo filter for GET /api/entries from its query string.
// Returns { query } or { error }.
export function buildListQuery(accountId, params) {
  const query = { accountId };
  for (const filter of FILTERS) {
    const error = filter(query, params);
    if (error) return { error };
  }
  return { query, error: null };
}
