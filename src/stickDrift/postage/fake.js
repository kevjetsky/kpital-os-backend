// Fake mode (STICK_DRIFT_FAKE_LABELS=1): made-up labels and a PDF that says TEST.
import crypto from "node:crypto";

export const FAKE_AMOUNT_CENTS = 712;

export function fakeLabel(kind, workOrderNumber) {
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

// A one-page 4x6 PDF that plainly says it is not postage, for fake mode.
export function fakeLabelPdf(label, workOrderNumber) {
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
