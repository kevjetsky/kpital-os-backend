import { Entry } from "../../models/Entry.js";
import { asyncHandler } from "../../utils.js";
import { WARRANTY_DAYS } from "../../constants.js";
import { searchRegex } from "../body.js";
import { customerIdByContact, excludeRecord, readContact, readOwnerIds } from "../contactMatch.js";
import { normalizeSerial } from "../input/jobDetails.js";
import { refundedTotals } from "../refundLinks.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const WARRANTY_FIELDS =
  "date description productServiceName income status isWarrantyCallback callbackOf customerName deviceModel deviceSerial invoiceNumber";
const REFUND_FIELDS = "date type description productServiceName income salesTax status customerName";

// Returns { windowDays, referenceDate } or { error }.
function readWarrantyWindow({ windowDays, date }) {
  const parsedWindow = windowDays !== undefined ? Number(windowDays) : WARRANTY_DAYS;
  if (!Number.isFinite(parsedWindow) || parsedWindow <= 0 || parsedWindow > 365) {
    return { error: "windowDays must be a number between 1 and 365." };
  }
  const referenceDate = date ? new Date(String(date)) : new Date();
  if (Number.isNaN(referenceDate.getTime())) return { error: "Invalid date." };
  return { windowDays: parsedWindow, referenceDate, error: null };
}

// What the repairs are matched by: the console's serial (whoever brings it in),
// the business a B2B repair was done for, or the customer profile.
function warrantyMatch({ serialNumber, businessId, optionId }) {
  if (serialNumber) return { filter: { deviceSerial: serialNumber }, matchedBy: "serial" };
  if (businessId) return { filter: { businessOptionId: businessId }, matchedBy: "business" };
  return { filter: { customerOptionId: optionId }, matchedBy: "customer" };
}

// GET /api/entries/warranty-candidates
// Given a customer (customerOptionId, or phone/instagram to match), returns
// their recent Repair entries inside the warranty window — the jobs a new
// visit could be a callback on.
export const warrantyCandidates = asyncHandler(async (req, res) => {
  const window = readWarrantyWindow(req.query);
  if (window.error) return res.status(400).json({ message: window.error });

  // A serial number is the console itself, whoever brings it in: the surest
  // sign a repair is coming back.
  const serialNumber = normalizeSerial(req.query.serial);
  // A B2B repair belongs to a business, not a customer profile, so its recent
  // jobs are found by the business it was done for.
  const owner = readOwnerIds(req.query);
  if (owner.error) return res.status(400).json({ message: owner.error });
  let { optionId } = owner;
  const { businessId } = owner;

  if (!serialNumber && !businessId && !optionId) {
    const contact = readContact(req.query);
    if (!contact.phone && !contact.instagram) {
      return res.status(400).json({ message: "Provide customerOptionId, businessOptionId, serial, phone, or instagram." });
    }
    optionId = await customerIdByContact(req.accountId, contact);
    if (!optionId) {
      return res.json({ windowDays: window.windowDays, customerOptionId: null, candidates: [] });
    }
  }

  const { filter, matchedBy } = warrantyMatch({ serialNumber, businessId, optionId });
  const windowStart = new Date(window.referenceDate.getTime() - window.windowDays * DAY_MS);
  const query = { accountId: req.accountId, ...filter, type: "Repair", date: { $gte: windowStart, $lte: window.referenceDate } };
  excludeRecord(query, req.query.excludeId);

  const candidates = await Entry.find(query).sort({ date: -1 }).select(WARRANTY_FIELDS).lean();

  return res.json({
    windowDays: window.windowDays,
    customerOptionId: matchedBy === "customer" ? optionId : null,
    matchedBy,
    candidates
  });
});

// GET /api/entries/refund-candidates
// Records a refund can point at: anything that actually took money in. Scoped
// to one customer when contact details are known (refunding the person in front
// of you), otherwise the most recent money-in records, searchable by hand for
// the case where the refund is booked without customer details.
export const refundCandidates = asyncHandler(async (req, res) => {
  const { search, excludeId, limit } = req.query;

  const parsedLimit = limit !== undefined ? Number(limit) : 20;
  if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 100) {
    return res.status(400).json({ message: "limit must be an integer between 1 and 100." });
  }

  const query = { accountId: req.accountId, income: { $gt: 0 } };
  const owner = readOwnerIds(req.query);
  if (owner.error) return res.status(400).json({ message: owner.error });
  let { optionId } = owner;
  const { businessId } = owner;

  if (!businessId && !optionId) {
    const contact = readContact(req.query);
    if (contact.phone || contact.instagram) optionId = await customerIdByContact(req.accountId, contact);
  }
  if (businessId) query.businessOptionId = businessId;
  else if (optionId) query.customerOptionId = optionId;

  const searchText = String(search || "").trim();
  if (searchText) {
    const pattern = searchRegex(searchText);
    query.$or = ["description", "productServiceName", "customerName", "notes"].map((field) => ({ [field]: pattern }));
  }
  excludeRecord(query, excludeId);

  const candidates = await Entry.find(query).sort({ date: -1, createdAt: -1 }).limit(parsedLimit).select(REFUND_FIELDS).lean();

  // How much of each has already been handed back, so a partial refund can be
  // topped up without refunding the same job twice over by accident.
  const refunded = await refundedTotals(req.accountId, candidates.map((candidate) => candidate._id));
  for (const candidate of candidates) {
    candidate.refundedTotal = refunded.get(String(candidate._id)) || 0;
  }

  return res.json({ customerOptionId: optionId || null, candidates });
});
