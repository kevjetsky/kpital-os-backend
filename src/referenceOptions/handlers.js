// /api/reference-options: the saved customers, products/services and
// businesses the entry form picks from.
import mongoose from "mongoose";
import { REFERENCE_OPTION_KINDS } from "../constants.js";
import { Entry } from "../models/Entry.js";
import { ReferenceOption } from "../models/ReferenceOption.js";
import { asyncHandler, normalizeOptionName, serializeReferenceOption } from "../utils.js";
import { readBusinessFields } from "./businessFields.js";
import { applyCustomerChanges, newCustomerFields } from "./customerFields.js";
import { applyProductChanges, newProductFields } from "./productFields.js";

function duplicateMessage(kind) {
  return kind === "business" ? "A business with this name already exists." : "Reference option already exists.";
}

// Every field a new option starts with, before its kind fills some in.
function blankOption(accountId, kind, name) {
  return {
    accountId,
    kind,
    name,
    normalizedName: "",
    phone: "",
    phoneKey: "",
    instagram: "",
    instagramKey: "",
    email: "",
    address: "",
    addressLine1: "",
    addressLine2: "",
    city: "",
    state: "",
    postalCode: "",
    reference: "",
    optionType: "",
    price: 0,
    cost: 0
  };
}

// Saves the option, answering a clash on its unique name as a 409.
async function saveOrConflict(res, kind, save) {
  try {
    return await save();
  } catch (error) {
    if (error?.code === 11000) {
      return res.status(409).json({ message: duplicateMessage(kind) });
    }
    throw error;
  }
}

// The option named in the URL, or an answered 400/404 (then null).
async function findOption(req, res, find) {
  const optionId = String(req.params?.id || "").trim();
  if (!mongoose.Types.ObjectId.isValid(optionId)) {
    res.status(400).json({ message: "Invalid reference option id." });
    return null;
  }
  const option = await find({ _id: optionId, accountId: req.accountId });
  if (!option) res.status(404).json({ message: "Reference option not found." });
  return option;
}

export const list = asyncHandler(async (req, res) => {
  const options = await ReferenceOption.find({ accountId: req.accountId })
    .sort({ kind: 1, name: 1 })
    .lean();
  const customers = [];
  const productServices = [];
  const businesses = [];
  const listFor = { customer: customers, product_service: productServices, business: businesses };

  options.forEach((option) => {
    if (Object.hasOwn(listFor, option.kind)) listFor[option.kind].push(serializeReferenceOption(option));
  });

  res.json({ customers, productServices, businesses });
});

export const create = asyncHandler(async (req, res) => {
  const kind = String(req.body?.kind || "").trim();
  if (!REFERENCE_OPTION_KINDS.includes(kind)) {
    return res.status(400).json({ message: "Kind must be customer, product_service or business." });
  }

  const name = String(req.body?.name || "").trim();
  if (!name && kind !== "customer") {
    return res.status(400).json({ message: "Name is required." });
  }

  const payload = blankOption(req.accountId, kind, name);

  if (kind === "customer") {
    const customer = await newCustomerFields(req.accountId, req.body, name);
    if (customer.status) return res.status(customer.status).json({ message: customer.message });
    Object.assign(payload, customer.fields);
  }

  if (kind === "business") {
    const business = readBusinessFields(req.body);
    if (business.error) {
      return res.status(400).json({ message: business.error });
    }
    Object.assign(payload, business.fields);
  }

  if (kind === "product_service") {
    const product = newProductFields(req.body);
    if (product.message) return res.status(400).json({ message: product.message });
    Object.assign(payload, product.fields);
  }

  payload.normalizedName = normalizeOptionName(payload.name);

  return saveOrConflict(res, kind, async () => {
    const created = await ReferenceOption.create(payload);
    return res.status(201).json(serializeReferenceOption(created));
  });
});

export const update = asyncHandler(async (req, res) => {
  const existing = await findOption(req, res, (filter) => ReferenceOption.findOne(filter));
  if (!existing) return undefined;

  const hasOwn = (field) => Object.prototype.hasOwnProperty.call(req.body || {}, field);
  let name = hasOwn("name") ? String(req.body?.name || "").trim() : existing.name;
  if (!name && existing.kind !== "customer") {
    return res.status(400).json({ message: "Name is required." });
  }

  if (existing.kind === "customer") {
    const customer = await applyCustomerChanges(req.accountId, existing, req.body, name);
    if (customer.status) return res.status(customer.status).json({ message: customer.message });
    name = customer.name;
  }

  if (existing.kind === "business") {
    const business = readBusinessFields(req.body, existing);
    if (business.error) {
      return res.status(400).json({ message: business.error });
    }
    Object.assign(existing, business.fields);
  }

  existing.name = name;
  existing.normalizedName = normalizeOptionName(name);

  if (existing.kind === "product_service") {
    const product = applyProductChanges(existing, req.body);
    if (product.message) return res.status(400).json({ message: product.message });
  }

  return saveOrConflict(res, existing.kind, async () => {
    await existing.save();
    return res.json(serializeReferenceOption(existing));
  });
});

// What deleting an option unlinks from the records that used it. Records keep
// what they charged and their name snapshots; only the link goes.
async function unlinkRecords(accountId, deleted) {
  if (deleted.kind === "customer") {
    await Entry.updateMany(
      { accountId, customerOptionId: deleted._id },
      { $set: { customerOptionId: null } }
    );
  }

  // Each line holds its own name and price. Only the link to the deleted
  // product goes, on the record and on its lines, so an old job reads as a
  // custom item and can still be edited.
  if (deleted.kind === "product_service") {
    await Entry.updateMany(
      { accountId, productServiceOptionId: deleted._id },
      { $set: { productServiceOptionId: null } }
    );
    await Entry.updateMany(
      { accountId, "items.productServiceOptionId": deleted._id },
      { $set: { "items.$[line].productServiceOptionId": null } },
      { arrayFilters: [{ "line.productServiceOptionId": deleted._id }] }
    );
  }

  // Records sold to this business keep isB2B, the name snapshot and their tax
  // treatment; only the link to the deleted profile goes.
  if (deleted.kind === "business") {
    await Entry.updateMany(
      { accountId, businessOptionId: deleted._id },
      { $set: { businessOptionId: null } }
    );
  }
}

export const remove = asyncHandler(async (req, res) => {
  const deleted = await findOption(req, res, (filter) => ReferenceOption.findOneAndDelete(filter));
  if (!deleted) return undefined;
  await unlinkRecords(req.accountId, deleted);
  return res.json({ ok: true });
});
