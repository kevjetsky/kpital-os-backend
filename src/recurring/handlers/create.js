import { RecurringEntry } from "../../models/RecurringEntry.js";
import {
  asyncHandler,
  formatPhone,
  parseMoneyInput,
  toStatus,
  toProductServiceType,
  resolveReferenceOption,
  normalizeInstagramHandle
} from "../../utils.js";
import { startOfUtcDay } from "../../services/recurringService.js";
import { ENTRY_TYPES, EXPENSE_CATEGORIES } from "../../constants.js";
import { FREQUENCIES, computeInitialNextRun } from "../schedule.js";

export const create = asyncHandler(async (req, res) => {
  const body = req.body ?? {};

  const name = String(body.name || "").trim();
  if (!name) {
    return res.status(400).json({ message: "Name is required." });
  }

  const type = String(body.type || "");
  if (!ENTRY_TYPES.includes(type)) {
    return res.status(400).json({ message: `Type must be one of: ${ENTRY_TYPES.join(", ")}.` });
  }

  const frequency = String(body.frequency || "monthly");
  if (!FREQUENCIES.includes(frequency)) {
    return res.status(400).json({ message: "Frequency must be daily, weekly, monthly, or yearly." });
  }

  const interval = Number.parseInt(body.interval, 10);
  const safeInterval = Number.isFinite(interval) && interval >= 1 ? interval : 1;

  const startDate = startOfUtcDay(new Date(body.startDate));
  if (Number.isNaN(startDate.getTime())) {
    return res.status(400).json({ message: "Invalid start date." });
  }

  let endDate = null;
  if (body.endDate) {
    endDate = startOfUtcDay(new Date(body.endDate));
    if (Number.isNaN(endDate.getTime())) {
      return res.status(400).json({ message: "Invalid end date." });
    }
  }

  const parsedIncome = parseMoneyInput(body.income ?? 0, "Income");
  if (parsedIncome.error) return res.status(400).json({ message: parsedIncome.error });
  const parsedExpense = parseMoneyInput(body.expense ?? 0, "Expense");
  if (parsedExpense.error) return res.status(400).json({ message: parsedExpense.error });

  const status = toStatus(body.status || "Paid");
  if (!status) {
    return res.status(400).json({ message: "Status must be Pending, Completed, or Paid." });
  }

  const description = String(body.description || "").trim();
  const notes = String(body.notes || "").trim();
  const rawCategory = String(body.category || "").trim();
  const category = type === "Expenses" && EXPENSE_CATEGORIES.includes(rawCategory) ? rawCategory : "";

  let maxOccurrences = null;
  if (body.maxOccurrences !== undefined && body.maxOccurrences !== null && body.maxOccurrences !== "") {
    const parsedMax = Number.parseInt(body.maxOccurrences, 10);
    if (!Number.isFinite(parsedMax) || parsedMax < 1) {
      return res.status(400).json({ message: "Max occurrences must be a positive integer." });
    }
    maxOccurrences = parsedMax;
  }

  // Reuse reference options the same way entries do, so a recurring template can
  // point at a saved customer / product-service.
  let customerName = String(body.customerName || "").trim();
  let customerPhone = formatPhone(body.customerPhone);
  let customerInstagram = normalizeInstagramHandle(body.customerInstagram);
  let customerEmail = String(body.customerEmail || "").trim();
  let customerAddress = String(body.customerAddress || "").trim();
  let customerReference = String(body.customerReference || "").trim();
  let customerOptionId = null;

  const customerRefOption = await resolveReferenceOption(req.accountId, "customer", body.customerOptionId);
  if (customerRefOption.error) return res.status(400).json({ message: customerRefOption.error });
  if (customerRefOption.option) {
    customerName = customerRefOption.option.name;
    customerPhone = customerRefOption.option.phone || "";
    customerInstagram = normalizeInstagramHandle(customerRefOption.option.instagram);
    customerEmail = customerRefOption.option.email || "";
    customerAddress = customerRefOption.option.address || "";
    customerReference = customerRefOption.option.reference || "";
    customerOptionId = customerRefOption.optionId;
  }

  let productServiceName = String(body.productServiceName || "").trim();
  let productServiceType = toProductServiceType(body.productServiceType);
  const parsedProductPrice = parseMoneyInput(body.productServicePrice ?? 0, "Product/service price");
  if (parsedProductPrice.error) return res.status(400).json({ message: parsedProductPrice.error });
  let productServicePrice = parsedProductPrice.value;
  let productServiceOptionId = null;

  const productServiceRef = await resolveReferenceOption(req.accountId, "product_service", body.productServiceOptionId);
  if (productServiceRef.error) return res.status(400).json({ message: productServiceRef.error });
  if (productServiceRef.option) {
    productServiceName = productServiceRef.option.name;
    productServiceType = toProductServiceType(productServiceRef.option.optionType);
    productServicePrice = Number(productServiceRef.option.price || 0);
    productServiceOptionId = productServiceRef.optionId;
  }

  if (!description && !productServiceName) {
    return res.status(400).json({ message: "Description is required when no product/service is selected." });
  }

  const nextRunDate = computeInitialNextRun(startDate, frequency, safeInterval);

  const recurring = await RecurringEntry.create({
    accountId: req.accountId,
    name,
    type,
    description,
    income: parsedIncome.value,
    expense: parsedExpense.value,
    category,
    notes,
    customerName,
    customerPhone,
    customerInstagram,
    customerEmail,
    customerAddress,
    customerReference,
    customerOptionId,
    productServiceName,
    productServiceType,
    productServicePrice,
    productServiceOptionId,
    status,
    frequency,
    interval: safeInterval,
    startDate,
    endDate,
    nextRunDate,
    maxOccurrences,
    active: body.active === undefined ? true : Boolean(body.active)
  });

  return res.status(201).json(recurring);
});
