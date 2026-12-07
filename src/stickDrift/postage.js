// Prepaid USPS labels for Stick Drift, bought through Shippo.
//
// Inbound (customer -> us): a USPS scan-based return label. It costs nothing to create and Shippo
// only charges for it once USPS scans the package, so a form filled in and never shipped costs
// nothing. Its price goes on the customer's invoice. Return (us -> customer): an ordinary label the
// owner buys from the work order screen; it is charged right away.
//
// In "fake" mode (STICK_DRIFT_FAKE_LABELS=1) nothing reaches Shippo: labels are made up and the PDF
// says TEST. Everything else in the flow is the same.
import { postageMode } from "./config.js";
import { PostageError, TIMEOUT_MS, postageFetch, shippo } from "./postage/shippo.js";
import { parcelFor, toCents } from "./postage/parcel.js";
import { buyRate, createShipment, customerParty, shopParty } from "./postage/shipments.js";
import { FAKE_AMOUNT_CENTS, fakeLabel, fakeLabelPdf } from "./postage/fake.js";

export { PostageError, setPostageFetch } from "./postage/shippo.js";
export { boxSizeText, parcelFor } from "./postage/parcel.js";

// The inbound label: a scan-based return label, charged only if it is used. Shippo swaps the two
// addresses itself for return labels, so they go in as for a shipment from us to the customer.
export async function buyInboundLabel(workOrder, shop) {
  const mode = postageMode();
  if (mode === "fake") return fakeLabel("in", workOrder.workOrderNumber);
  const { shipmentId, rate } = await createShipment({
    from: shopParty(shop, workOrder.workOrderNumber),
    to: customerParty(workOrder),
    parcel: parcelFor(workOrder.controller.quantity),
    isReturn: true,
  });
  return buyRate(rate, shipmentId, `${workOrder.workOrderNumber} inbound`);
}

// What sending it back would cost, without buying anything.
export async function quoteReturnLabel(workOrder, shop) {
  if (postageMode() === "fake") {
    return { rateId: "fake_rate", amountCents: FAKE_AMOUNT_CENTS, service: "Ground Advantage", estimatedDays: 3 };
  }
  const { rate } = await createShipment({
    from: shopParty(shop, ""),
    to: customerParty(workOrder),
    parcel: parcelFor(workOrder.controller.quantity),
    isReturn: false,
  });
  return {
    rateId: rate.object_id,
    amountCents: toCents(rate.amount),
    service: rate?.servicelevel?.name || "",
    estimatedDays: Number.isFinite(Number(rate.estimated_days)) ? Number(rate.estimated_days) : null,
  };
}

// Buys the label back to the customer. Charged right away. With a rateId from quoteReturnLabel the
// price is the one the owner saw; without one a fresh rate is taken.
export async function buyReturnLabel(workOrder, shop, rateId) {
  if (postageMode() === "fake") return fakeLabel("out", workOrder.workOrderNumber);
  const metadata = `${workOrder.workOrderNumber} return`;
  if (rateId) {
    const rate = await shippo("GET", `/rates/${encodeURIComponent(rateId)}`);
    return buyRate(rate, "", metadata);
  }
  const { shipmentId, rate } = await createShipment({
    from: shopParty(shop, ""),
    to: customerParty(workOrder),
    parcel: parcelFor(workOrder.controller.quantity),
    isReturn: false,
  });
  return buyRate(rate, shipmentId, metadata);
}

// Asks Shippo to refund a bought label that will not be used. Never throws: returns the refund status
// (QUEUED, PENDING or SUCCESS), or "error: ..." when Shippo refused or couldn't be reached. Return
// (inbound) labels can't be refunded: Shippo only charges them if USPS scans them.
export async function refundLabel(transactionId) {
  if (!transactionId) return "";
  if (postageMode() === "fake" || transactionId.startsWith("fake_")) return "SUCCESS";
  try {
    const refund = await shippo("POST", "/refunds/", { transaction: transactionId, async: false });
    const status = String(refund?.status || "QUEUED").toUpperCase();
    return status === "ERROR" ? "error: Shippo refused the refund" : status;
  } catch (err) {
    return `error: ${err.message}`.slice(0, 200);
  }
}

// The label PDF bytes. Shippo's label links can expire, so on a failed download the transaction is
// read again for a fresh link. Returns { pdf: Buffer, labelUrl } (labelUrl is the link that worked).
export async function labelPdf(label, { workOrderNumber = "" } = {}) {
  if (!label?.transactionId) throw new PostageError("This work order has no prepaid label.", "missing");
  if (label.transactionId.startsWith("fake_")) {
    return { pdf: Buffer.from(fakeLabelPdf(label, workOrderNumber), "latin1"), labelUrl: "" };
  }
  const download = async (url) => {
    if (!/^https:\/\//.test(String(url || ""))) return null;
    try {
      const response = await postageFetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!response.ok) return null;
      return Buffer.from(await response.arrayBuffer());
    } catch {
      return null;
    }
  };
  let pdf = await download(label.labelUrl);
  if (pdf) return { pdf, labelUrl: label.labelUrl };
  const transaction = await shippo("GET", `/transactions/${encodeURIComponent(label.transactionId)}`);
  pdf = await download(transaction?.label_url);
  if (!pdf) throw new PostageError("Couldn't download the label from Shippo.");
  return { pdf, labelUrl: transaction.label_url };
}
