// The Shippo API call, and how its errors are told apart.
import { shippoApiKey } from "../config.js";

export const SHIPPO_BASE = "https://api.goshippo.com";
export const TIMEOUT_MS = 25_000;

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

// The fetch in use (the real one, or a test's).
export const postageFetch = (...args) => fetchImpl(...args);

export function messagesText(messages) {
  return (Array.isArray(messages) ? messages : [])
    .map((m) => String(m?.text || "").trim())
    .filter(Boolean)
    .join(" ")
    .slice(0, 300);
}

const ADDRESS_HINT = /address|street|zip|postal|city|state|not found|undeliverable|invalid/i;

// Is Shippo's complaint about the customer's address (theirs to fix), rather than ours? Every label
// goes in with our shop as address_from, so a message naming address_from is our setup, never theirs.
export function isCustomerAddressProblem(text) {
  return ADDRESS_HINT.test(text) && !/address_from/i.test(text);
}

export async function shippo(method, path, body) {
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
