import { readLinkedRecord } from "./linkedRecord.js";

// A Refund points at the record it hands money back for. The link is optional —
// money refunded for work that predates the app has nothing to point at — but
// when present it must be a real record of this account that actually took money
// in, since you cannot refund an expense.
export async function resolveRefundOf(accountId, body, { type, selfId = null, existing = null } = {}) {
  let refundOf = existing?.refundOf ? String(existing.refundOf) : null;

  const link = await readLinkedRecord(accountId, body, "refundOf", {
    selfId,
    selfError: "A refund cannot refund itself."
  });
  if (link.error) return { error: link.error };
  if (link.linked) {
    if (link.original && !(link.original.income > 0)) {
      return { error: "Only a record that took money in can be refunded." };
    }
    refundOf = link.id;
  }

  // Retyping a refund into something else drops the link rather than leaving a
  // Sales record claiming to reverse another entry.
  if (type !== "Refund") {
    refundOf = null;
  }

  return { refundOf, error: null };
}
