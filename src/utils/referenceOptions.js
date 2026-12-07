import { ReferenceOption } from "../models/ReferenceOption.js";
import { formatCustomerAddress } from "./contacts.js";
import { roundMoney } from "./money.js";
import { parseOptionalObjectId, toProductServiceType } from "./values.js";

function addressParts(option) {
  return {
    addressLine1: option.addressLine1 || "",
    addressLine2: option.addressLine2 || "",
    city: option.city || "",
    state: option.state || "",
    postalCode: option.postalCode || ""
  };
}

// Surfaced so detail screens can show audit timestamps. Mongoose sets these via
// `timestamps: true`; documents created before that may lack them, hence the
// null fallback.
const timestamps = (option) => ({ createdAt: option.createdAt || null, updatedAt: option.updatedAt || null });

function serializeCustomer(option) {
  const parts = addressParts(option);
  return {
    _id: String(option._id),
    name: option.name,
    firstName: option.firstName || "",
    lastName: option.lastName || "",
    phone: option.phone || "",
    instagram: option.instagram || "",
    email: option.email || "",
    address: formatCustomerAddress(parts) || option.address || "",
    ...parts,
    reference: option.reference || "",
    notes: option.notes || "",
    ...timestamps(option)
  };
}

function serializeBusiness(option) {
  const parts = addressParts(option);
  return {
    _id: String(option._id),
    name: option.name,
    contactName: option.contactName || "",
    phone: option.phone || "",
    email: option.email || "",
    address: formatCustomerAddress(parts) || option.address || "",
    ...parts,
    taxExempt: Boolean(option.taxExempt),
    taxExemptId: option.taxExemptId || "",
    taxExemptExpiresAt: option.taxExemptExpiresAt || null,
    paymentTermsDays: Number(option.paymentTermsDays) || 0,
    notes: option.notes || "",
    ...timestamps(option)
  };
}

function serializeProductService(option) {
  return {
    _id: String(option._id),
    name: option.name,
    optionType: toProductServiceType(option.optionType),
    price: roundMoney(option.price || 0),
    cost: roundMoney(option.cost || 0),
    b2bPrice: option.b2bPrice === null || option.b2bPrice === undefined ? null : roundMoney(option.b2bPrice),
    ...timestamps(option)
  };
}

export function serializeReferenceOption(option) {
  if (option.kind === "customer") return serializeCustomer(option);
  if (option.kind === "business") return serializeBusiness(option);
  return serializeProductService(option);
}

export async function resolveReferenceOption(accountId, kind, rawOptionId) {
  const parsed = parseOptionalObjectId(rawOptionId);
  if (parsed === undefined) {
    return { optionId: undefined, option: undefined, error: null };
  }

  if (parsed === "invalid") {
    return { optionId: null, option: null, error: "Invalid reference option id." };
  }

  if (parsed === null) {
    return { optionId: null, option: null, error: null };
  }

  const option = await ReferenceOption.findOne({ _id: parsed, accountId, kind }).lean();
  if (!option) {
    return { optionId: null, option: null, error: "Reference option not found." };
  }

  return { optionId: String(option._id), option, error: null };
}
