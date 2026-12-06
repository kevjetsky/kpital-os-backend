// Prepaid USPS labels for Stick Drift, bought through Shippo.
//
// Inbound (customer -> us): a USPS scan-based return label. It costs nothing to create and Shippo
// only charges for it once USPS scans the package, so a form filled in and never shipped costs
// nothing. Its price goes on the customer's invoice. Return (us -> customer): an ordinary label the
// owner buys from the work order screen; it is charged right away.
//
// In "fake" mode (STICK_DRIFT_FAKE_LABELS=1) nothing reaches Shippo: labels are made up and the PDF
// says TEST. Everything else in the flow is the same.
import crypto from "node:crypto";
import { postageMode, shippoApiKey, uspsService } from "./config.js";

const SHIPPO_BASE = "https://api.goshippo.com";
const TIMEOUT_MS = 25_000;
const FAKE_AMOUNT_CENTS = 712;

export class PostageError extends Error {
  // kind: "address" (USPS can't ship to the customer's address: the customer should fix it),
  // "unavailable" (Shippo down, our setup, or refused: fix it or try again later).
  constructor(message, kind = "unavailable") {
    super(message);
    this.kind = kind;
  }
}

let fetchImpl = (...args) => globalThis.fetch(...args);
// Tests swap the network out; pass nothing to restore the real fetch.
export function setPostageFetch(fn) {
  fetchImpl = fn || ((...args) => globalThis.fetch(...args));
}

// The box we tell USPS about. Weight is generous on purpose: a heavier box than declared is billed
// extra afterwards, a lighter one is not. About 1 lb per packed controller plus the box.
export function parcelFor(quantity) {
  const count = Math.max(1, Math.floor(Number(quantity) || 1));
  const [length, width, height] =
    count <= 2 ? [10, 8, 5] : count <= 4 ? [12, 10, 6] : count <= 8 ? [14, 12, 8] : [18, 14, 10];
  return { length, width, height, distanceUnit: "in", weightLb: Math.min(0.5 + count, 70), massUnit: "lb" };
}

export function boxSizeText(parcel) {
  return `${parcel.length} x ${parcel.width} x ${parcel.height} in`;
}

function toCents(amount) {
  const value = Number(amount);
  return Number.isFinite(value) ? Math.round(value * 100) : 0;
}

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

function messagesText(messages) {
  return (Array.isArray(messages) ? messages : [])
    .map((m) => String(m?.text || "").trim())
    .filter(Boolean)
    .join(" ")
    .slice(0, 300);
}

const ADDRESS_HINT = /address|street|zip|postal|city|state|not found|undeliverable|invalid/i;

// Is Shippo's complaint about the customer's address (theirs to fix), rather than ours? Every label
// goes in with our shop as address_from, so a message naming address_from is our setup, never theirs.
function isCustomerAddressProblem(text) {
  return ADDRESS_HINT.test(text) && !/address_from/i.test(text);
}

async function shippo(method, path, body) {
  const key = shippoApiKey();
  if (!key) throw new PostageError("Shippo is not configured (SHIPPO_API_KEY).");
  let response;
  try {
    response = await fetchImpl(`${SHIPPO_BASE}${path}`, {
      method,
      headers: { Authorization: `ShippoToken ${key}`, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    throw new PostageError(`Couldn't reach Shippo (${err?.name || "network error"}).`);
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = typeof data === "object" && data ? JSON.stringify(data).slice(0, 300) : "";
    // 4xx on a shipment means Shippo rejected what we sent, which in practice is the address.
    const kind = response.status >= 400 && response.status < 500 && isCustomerAddressProblem(detail) ? "address" : "unavailable";
    throw new PostageError(`Shippo answered ${response.status}. ${detail}`.trim(), kind);
  }
  return data;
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
async function createShipment({ from, to, parcel, isReturn }) {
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

async function buyRate(rate, shipmentId, metadata) {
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

function fakeLabel(kind, workOrderNumber) {
  const digits = crypto.randomInt(10 ** 9, 10 ** 10 - 1);
  return {
    shipmentId: `fake_shipment_${kind}`,
    transactionId: `fake_${kind}_${workOrderNumber}_${digits}`,
    rateId: "",
    carrier: "USPS",
    service: "Ground Advantage",
    serviceToken: "usps_ground_advantage",
    trackingNumber: `9400TEST${digits}`,
    trackingUrl: "",
    labelUrl: "",
    amountCents: FAKE_AMOUNT_CENTS,
    test: true,
  };
}

// Who the label is between. `shop` is receivingAddress(); the work order number rides in the company
// line under our name, so the box says which order it is before it is opened.
function shopParty(shop, workOrderNumber) {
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

function customerParty(workOrder) {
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
      const response = await fetchImpl(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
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

// A one-page 4x6 PDF that plainly says it is not postage, for fake mode.
function fakeLabelPdf(label, workOrderNumber) {
  const lines = [
    ["TEST LABEL - NOT POSTAGE", 20, 380],
    [`USPS ${label.service || ""}`, 14, 340],
    [`Tracking ${label.trackingNumber || ""}`, 12, 315],
    [workOrderNumber, 28, 250],
    ["STICK_DRIFT_FAKE_LABELS is on.", 10, 60],
  ];
  const ops = lines
    .map(([text, size, y]) => `BT /F1 ${size} Tf 24 ${y} Td (${String(text).replace(/[()\\]/g, "\\$&")}) Tj ET`)
    .join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 288 432] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${ops.length} >>\nstream\n${ops}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((body, i) => {
    const offset = pdf.length;
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return offset;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("");
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return pdf;
}
