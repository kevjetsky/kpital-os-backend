import { parseAddressText, resolveAddress } from "../../services/geoService.js";
import { bodyHas } from "../body.js";

const ADDRESS_FIELDS = ["addressZip", "addressCity", "addressState", "addressNeighborhood", "addressLat", "addressLng"];
const NO_LOCATION = {
  addressZip: "",
  addressCity: "",
  addressState: "",
  addressNeighborhood: "",
  addressLat: null,
  addressLng: null
};

const zip5 = (value) => (String(value || "").match(/\b\d{5}\b/) || [""])[0];

function cleanCoordinate(value, limit) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) && Math.abs(number) <= limit ? number : null;
}

// What the record form looked up for this very address, or null. It only
// counts when it is about this address (the text can also come from the
// customer's profile) and it actually found something; a form that sends the
// fields blank has not looked anything up.
function sentLocation(body, text) {
  const sentForThisAddress =
    ADDRESS_FIELDS.some((field) => bodyHas(body, field)) && String(body.customerAddress ?? "").trim() === text;
  if (!sentForThisAddress) return null;
  const zip = String(body.addressZip || "").trim();
  const sent = {
    addressZip: /^\d{5}$/.test(zip) ? zip : "",
    addressCity: String(body.addressCity || "").trim().slice(0, 80),
    addressState: String(body.addressState || "").trim().slice(0, 20),
    addressNeighborhood: String(body.addressNeighborhood || "").trim().slice(0, 80),
    addressLat: cleanCoordinate(body.addressLat, 90),
    addressLng: cleanCoordinate(body.addressLng, 180)
  };
  return sent.addressZip || sent.addressLat !== null ? sent : null;
}

// The same address as before keeps what is already known about it.
function keptLocation(existing, text) {
  const unchanged = existing && text === String(existing.customerAddress || "").trim();
  if (!unchanged || !(existing.addressZip || existing.addressLat != null)) return null;
  return Object.fromEntries(ADDRESS_FIELDS.map((field) => [field, existing[field] ?? NO_LOCATION[field]]));
}

async function lookedUpLocation(text) {
  const found = await resolveAddress(text);
  if (!found) return null;
  return {
    addressZip: found.zip,
    addressCity: found.city,
    addressState: found.state,
    addressNeighborhood: "",
    addressLat: found.lat,
    addressLng: found.lng
  };
}

// What the text itself says. On a B2B record the address is the business's
// own, so its profile fills in what the text does not spell out.
function parsedLocation(text, business) {
  const parsed = parseAddressText(text);
  return {
    ...NO_LOCATION,
    addressZip: parsed.zip || zip5(business?.postalCode),
    addressCity: parsed.city || business?.city || "",
    addressState: parsed.state || business?.state || ""
  };
}

// Where the job was, as area fields: ZIP code, city, neighborhood, coordinates.
// `customerAddress` is the address already settled on for the record.
//
// The record form looks the address up as it is picked and sends what it found.
// Anything else (the MCP, an address typed freehand) is looked up here, and when
// that finds nothing the fields fall back to what the text itself says.
export async function resolveAddressFields(body, { customerAddress, existing = null, business = null } = {}) {
  const text = String(customerAddress || "").trim();
  if (!text) return { ...NO_LOCATION };
  return (
    sentLocation(body, text) ??
    keptLocation(existing, text) ??
    (await lookedUpLocation(text)) ??
    parsedLocation(text, business)
  );
}
