// Short-lived links to a work order's label PDF.
//
// The customer's order token is the key to their name and home address, so it
// travels in POST bodies, never in a URL (URLs land in request logs and
// browser history). The label PDF has to open as a plain link, though, so a
// phone's PDF viewer can show it. The label page therefore gets a ticket: a
// signed note naming the work order that runs out after 30 minutes, signed
// with a key of its own (derived from JWT_SECRET) so it can never pass as a
// sign-in token. A ticket in a log is useless by the time anyone reads it.
import crypto from "node:crypto";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";

const AUDIENCE = "stick-drift-label-pdf";
export const LABEL_TICKET_TTL = "30m";

const signingKey = () => crypto.createHmac("sha256", String(process.env.JWT_SECRET || "")).update(AUDIENCE).digest();

export function signLabelTicket(workOrder) {
  return jwt.sign({ wo: String(workOrder._id) }, signingKey(), { expiresIn: LABEL_TICKET_TTL, audience: AUDIENCE, algorithm: "HS256" });
}

/** The work order id the ticket names, or null when it is forged, malformed or expired. */
export function verifyLabelTicket(ticket) {
  try {
    const { wo } = jwt.verify(String(ticket || ""), signingKey(), { audience: AUDIENCE, algorithms: ["HS256"] });
    return mongoose.isValidObjectId(wo) ? String(wo) : null;
  } catch {
    return null;
  }
}
