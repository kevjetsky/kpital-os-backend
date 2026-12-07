// What the website's shipping label page may show about a work order.
import { postageMode, receivingAddress } from "../config.js";
import { boxSizeText, parcelFor } from "../postage.js";

// What the website and the app show about a label: never the Shippo link or ids.
function labelSummary(label, quantity) {
  const status = label?.status || "none";
  return {
    status,
    carrier: status === "ready" ? label.carrier : "",
    service: status === "ready" ? label.service : "",
    trackingNumber: status === "ready" ? label.trackingNumber : "",
    trackingUrl: status === "ready" ? label.trackingUrl : "",
    amountCents: status === "ready" ? label.amountCents : 0,
    test: Boolean(label?.test),
    boxSize: boxSizeText(parcelFor(quantity)),
  };
}

// Only what the shipping label page needs: no phone, email, notes or history.
export function labelView(workOrder) {
  return {
    workOrderNumber: workOrder.workOrderNumber,
    customerName: `${workOrder.customer.firstName} ${workOrder.customer.lastName}`,
    returnAddress: {
      street1: workOrder.returnAddress.street1,
      street2: workOrder.returnAddress.street2,
      city: workOrder.returnAddress.city,
      state: workOrder.returnAddress.state,
      zip: workOrder.returnAddress.zip,
    },
    model: workOrder.controller.model,
    quantity: workOrder.controller.quantity,
    priceCents: workOrder.priceCents,
    status: workOrder.status,
    createdAt: workOrder.createdAt,
    shipTo: publicShipTo(),
    shipping: workOrder.shipping || "prepaid",
    // Whether the page may offer a prepaid label at all (Shippo is set up).
    prepaidAvailable: Boolean(postageMode()),
    postage: labelSummary(workOrder.postage, workOrder.controller.quantity),
  };
}

// The receiving address as the label page prints it (no phone).
function publicShipTo() {
  const shop = receivingAddress();
  return shop ? { name: shop.name, street: shop.street, city: shop.city, state: shop.state, zip: shop.zip } : null;
}
