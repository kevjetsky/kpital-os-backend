// Building a Shippo shipment, picking its USPS rate and buying the label.
import { uspsService } from "../config.js";
import { PostageError, isCustomerAddressProblem, messagesText, shippo } from "./shippo.js";
import { toCents } from "./parcel.js";

function shippoAddress(address) {
  return {
    name: address.name,
    company: address.company || "",
    street1: address.street1,
    street2: address.street2 || "",
    city: address.city,
    state: address.state,
    zip: address.zip,
    country: "US",
    phone: address.phone || "",
    email: address.email || "",
  };
}

function pickRate(rates) {
  const usps = (Array.isArray(rates) ? rates : []).filter((r) => String(r?.provider || "").toUpperCase() === "USPS");
  const wanted = uspsService();
  return (
    usps.find((r) => r?.servicelevel?.token === wanted) ||
    [...usps].sort((a, b) => Number(a.amount) - Number(b.amount))[0] ||
    null
  );
}

// Creates the shipment and returns its rates (free; nothing is bought).
export async function createShipment({ from, to, parcel, isReturn }) {
  const shipment = await shippo("POST", "/shipments/", {
    address_from: shippoAddress(from),
    address_to: shippoAddress(to),
    parcels: [
      {
        length: String(parcel.length),
        width: String(parcel.width),
        height: String(parcel.height),
        distance_unit: parcel.distanceUnit,
        weight: String(parcel.weightLb),
        mass_unit: parcel.massUnit,
      },
    ],
    extra: isReturn ? { is_return: true } : {},
    async: false,
  });
  const rate = pickRate(shipment?.rates);
  if (!rate) {
    const why = messagesText(shipment?.messages);
    throw new PostageError(
      why ? `No USPS rate for this address: ${why}` : "No USPS rate for this address.",
      // No rate at all is almost always an address USPS can't deliver to.
      /address_from/i.test(why) ? "unavailable" : "address"
    );
  }
  return { shipmentId: shipment.object_id || "", rate };
}

function labelFromTransaction(transaction, rate, shipmentId) {
  return {
    shipmentId,
    transactionId: transaction.object_id || "",
    rateId: rate?.object_id || "",
    carrier: "USPS",
    service: rate?.servicelevel?.name || "",
    serviceToken: rate?.servicelevel?.token || "",
    trackingNumber: transaction.tracking_number || "",
    trackingUrl: transaction.tracking_url_provider || "",
    labelUrl: transaction.label_url || "",
    amountCents: toCents(rate?.amount),
    test: transaction.test === true || transaction.was_test === true,
  };
}

export async function buyRate(rate, shipmentId, metadata) {
  const transaction = await shippo("POST", "/transactions/", {
    rate: rate.object_id,
    label_file_type: "PDF_4x6",
    metadata: String(metadata || "").slice(0, 100),
    async: false,
  });
  if (transaction?.status !== "SUCCESS" || !transaction.label_url) {
    const why = messagesText(transaction?.messages) || `status ${transaction?.status || "unknown"}`;
    throw new PostageError(`Shippo couldn't make the label: ${why}`, isCustomerAddressProblem(why) ? "address" : "unavailable");
  }
  return labelFromTransaction(transaction, rate, shipmentId);
}

// Who the label is between. `shop` is receivingAddress(); the work order number rides in the company
// line under our name, so the box says which order it is before it is opened.
export function shopParty(shop, workOrderNumber) {
  return {
    name: shop.name,
    company: workOrderNumber,
    street1: shop.street,
    city: shop.city,
    state: shop.state,
    zip: shop.zip,
    phone: shop.phone,
    email: shop.email,
  };
}

export function customerParty(workOrder) {
  const { customer, returnAddress } = workOrder;
  return {
    name: `${customer.firstName} ${customer.lastName}`.trim(),
    street1: returnAddress.street1,
    street2: returnAddress.street2,
    city: returnAddress.city,
    state: returnAddress.state,
    zip: returnAddress.zip,
    phone: customer.phone,
    email: customer.email,
  };
}
