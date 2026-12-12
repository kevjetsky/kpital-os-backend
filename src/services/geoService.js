// Address lookup for records, so jobs can be grouped by area.
//
// Two free services, neither needing a key:
//  - The US Census geocoder turns a full address into its exact ZIP code and
//    coordinates. It is fast and dependable, and it is what the area numbers
//    are built on.
//  - Photon (OpenStreetMap) completes street names as the owner types. Its
//    public server is throttled and its house numbers and ZIP codes are patchy
//    in Houston, so it is only a typing aid: nothing depends on it answering.
//
// With GOOGLE_PLACES_API_KEY set, Google (googleGeo.js) takes over the
// suggestions, and places what the Census cannot (it is paid, so the free
// Census is still asked first for a typed address).
//
// Every call is best-effort: a slow or failing service returns nothing and the
// record is saved with whatever the address text itself says.
import { googleAutocomplete, googleGeoConfigured, googleGeocode, googlePlaceDetails } from "./googleGeo.js";
import { US_STATE_CODES } from "./usStates.js";

const PHOTON_URL = "https://photon.komoot.io";
const CENSUS_URL = "https://geocoding.geo.census.gov/geocoder/locations/onelineaddress";
const USER_AGENT = "KpitalOS/1.0 (address lookup)";

const CACHE_LIMIT = 300;
const CACHE_TTL_MS = 60 * 60 * 1000;
const cache = new Map();

// GEO_LOOKUP=off turns every outside call off (the test suite runs that way).
export function lookupEnabled() {
  return String(process.env.GEO_LOOKUP || "").toLowerCase() !== "off";
}

// Where the business works. Suggestions lean towards the center and stay inside
// the box, and an address typed without a city is tried in the default one.
// Defaults to Houston and the area around it.
export function geoConfig() {
  const lat = Number(process.env.GEO_CENTER_LAT);
  const lon = Number(process.env.GEO_CENTER_LON);
  return {
    lat: Number.isFinite(lat) && lat !== 0 ? lat : 29.7604,
    lon: Number.isFinite(lon) && lon !== 0 ? lon : -95.3698,
    bbox: process.env.GEO_BBOX || "-96.4,29.0,-94.6,30.6",
    defaultCity: process.env.GEO_DEFAULT_CITY || "Houston, TX"
  };
}

async function getJson(url, timeoutMs, { retries = 0 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    for (let attempt = 0; ; attempt += 1) {
      const response = await fetch(url, {
        headers: { Accept: "application/json", "User-Agent": USER_AGENT },
        signal: controller.signal
      });
      if (response.ok) return await response.json();
      // A throttled server usually answers the very next request.
      if (attempt >= retries || response.status < 500) return null;
      await new Promise((resolve) => setTimeout(resolve, 350));
    }
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function cached(key, load) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value;
  const value = await load();
  // Failures are not remembered, so a blip does not blank an address for an hour.
  if (value !== null && value !== undefined) {
    if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value);
    cache.set(key, { at: Date.now(), value });
  }
  return value;
}

export function clearGeoCache() {
  cache.clear();
}


function stateCode(value) {
  const text = String(value || "").trim();
  if (/^[A-Za-z]{2}$/.test(text)) return text.toUpperCase();
  return US_STATE_CODES[text.toLowerCase()] || text;
}

// Street words that read wrong in plain title case.
const KEEP_UPPER = new Set(["N", "S", "E", "W", "NE", "NW", "SE", "SW", "FM", "TX", "US", "IH", "SH", "CR", "PO"]);

export function titleCaseAddress(value) {
  return String(value || "")
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => {
      const bare = word.replace(/[^a-z0-9]/g, "");
      if (KEEP_UPPER.has(bare.toUpperCase())) return word.toUpperCase();
      if (/^\d/.test(word)) return word; // 1st, 2400, 4b
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(" ");
}

function zipOf(value) {
  return (String(value || "").match(/\b(\d{5})\b/) || [])[1] || "";
}

// "11822 Bandlon Dr" -> ["11822", "Bandlon Dr"]. Photon mostly knows streets,
// not houses, so it is asked for the street and the number is put back after.
function splitHouseNumber(text) {
  const match = String(text).match(/^(\d+[A-Za-z]?)\s+(.*)$/);
  return match ? [match[1], match[2]] : ["", String(text)];
}

// One Photon result as a street suggestion, or null when it is not a street a
// job could be on (a park with no street, a result outside the US).
function toStreetSuggestion(feature, houseNumber) {
  const p = feature?.properties || {};
  const [lng, lat] = feature?.geometry?.coordinates || [];
  if (p.countrycode && String(p.countrycode).toUpperCase() !== "US") return null;

  const street = p.street || (p.type === "street" ? p.name : "");
  if (!street) return null;

  const city = p.city || "";
  const state = stateCode(p.state);
  const line1 = [houseNumber, street].filter(Boolean).join(" ");
  // No ZIP: a street match can sit in any of the ZIP codes a long road crosses.
  // The exact address is looked up once it is picked.
  const line2 = [city, state].filter(Boolean).join(", ");
  return {
    label: [line1, line2].filter(Boolean).join(", "),
    line1,
    line2,
    city,
    state,
    zip: "",
    neighborhood: [p.locality, p.district].find((name) => name && name !== city) || "",
    lat: Number.isFinite(lat) ? lat : null,
    lng: Number.isFinite(lng) ? lng : null,
    verified: false
  };
}

// Nationwide searches all of the US with no lean towards the business; the
// default stays in the box around where the business works.
async function streetSuggestions(text, { nationwide = false } = {}) {
  const [houseNumber, street] = splitHouseNumber(text);
  if (street.trim().length < 3) return [];

  const { lat, lon, bbox } = geoConfig();
  const area = nationwide ? {} : { lat: String(lat), lon: String(lon), bbox };
  const params = new URLSearchParams({ q: street.trim(), limit: "10", lang: "en", ...area });
  const data = await getJson(`${PHOTON_URL}/api/?${params}`, 4000, { retries: 1 });

  const seen = new Set();
  const suggestions = [];
  for (const feature of data?.features || []) {
    const suggestion = toStreetSuggestion(feature, houseNumber);
    if (!suggestion) continue;
    // One line per street and city: the stretches of a long road look the same.
    const key = suggestion.label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    suggestions.push(suggestion);
  }
  return suggestions;
}

async function censusMatch(text) {
  const params = new URLSearchParams({ address: text, benchmark: "Public_AR_Current", format: "json" });
  const data = await getJson(`${CENSUS_URL}?${params}`, 4000, { retries: 1 });
  const match = data?.result?.addressMatches?.[0];
  if (!match) return null;

  const lat = Number(match.coordinates?.y);
  const lng = Number(match.coordinates?.x);
  const parts = match.addressComponents || {};
  const [street] = String(match.matchedAddress || "").split(",");
  const city = titleCaseAddress(parts.city);
  const state = stateCode(parts.state);
  const zip = zipOf(parts.zip);
  const line1 = titleCaseAddress(street);
  const line2 = [city, [state, zip].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  return {
    address: [line1, line2].filter(Boolean).join(", "),
    line1,
    line2,
    city,
    state,
    zip,
    lat: Number.isFinite(lat) ? lat : null,
    lng: Number.isFinite(lng) ? lng : null
  };
}

/** Straight-line metres between two { lat, lng } points (haversine). */
export function metresBetween(a, b) {
  const rad = (degrees) => (degrees * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h));
}

// "Apt 4B", "Unit 12", "Ste 200", "#4" in the street part of an address. The
// Census lookup fails on most of them, so it is asked without the unit and the
// unit is put back after. A unit is a number, or a letter on its own.
const UNIT_PATTERN =
  /\s*,?\s*(?:#\s*|\b(?:apt|apartment|unit|ste|suite|bldg|building|lot|rm|room|spc|space|trlr|trailer)\.?\s*#?\s*)([A-Za-z]?\d[A-Za-z0-9-]{0,6}|[A-Za-z])(?=\s|,|$)/i;

export function splitUnit(text) {
  let value = String(text || "");
  // "123 Main St, Apt 5, Houston": the unit as its own part goes back on the street.
  const parts = value.split(",");
  if (parts.length > 2 && new RegExp(`^${UNIT_PATTERN.source}\\s*$`, "i").test(` ${parts[1].trim()}`)) {
    value = [`${parts[0]} ${parts[1].trim()}`, ...parts.slice(2)].join(",");
  }
  const comma = value.indexOf(",");
  const street = comma === -1 ? value : value.slice(0, comma);
  const match = street.match(UNIT_PATTERN);
  // A unit comes after the house number and street name, never first.
  if (!match || match.index < 4) return { base: value, unit: "" };
  const word = match[0].replace(/^[\s,]+/, "");
  const unit = word.startsWith("#") ? `#${match[1]}` : `${titleCaseAddress(word.replace(match[1], "").replace(/[.#\s]+$/g, ""))} ${match[1].toUpperCase()}`;
  const base = (street.slice(0, match.index) + street.slice(match.index + match[0].length) + value.slice(street.length)).replace(/\s+/g, " ").trim();
  return { base, unit };
}

function withUnit(place, unit) {
  if (!place || !unit) return place;
  const line1 = `${place.line1} ${unit}`;
  return { ...place, line1, address: [line1, place.line2].filter(Boolean).join(", ") };
}

/**
 * The exact ZIP code, city and coordinates of an address, or null when it
 * cannot be placed (too little to go on, no such address, or the lookup is
 * down). An address typed with no city or ZIP is tried in the default city,
 * unless the lookup is nationwide.
 */
export async function resolveAddress(address, { nationwide = false } = {}) {
  const text = String(address || "").trim().replace(/\s+/g, " ");
  if (text.length < 6 || !/^\d/.test(text) || !/[A-Za-z]{2}/.test(text) || !lookupEnabled()) return null;

  return cached(`r${nationwide ? "us" : ""}:${text.toLowerCase()}`, async () => {
    const { base, unit } = splitUnit(text);
    const namesPlace = base.includes(",") || /\b\d{5}(-\d{4})?\s*$/.test(base);
    const census = (await censusMatch(base)) || (!nationwide && !namesPlace ? await censusMatch(`${base}, ${geoConfig().defaultCity}`) : null);
    if (census) return withUnit(census, unit);
    // Google knows new streets, typos and apartment numbers the Census does not.
    if (!googleGeoConfigured()) return null;
    const typed = nationwide || namesPlace ? text : `${text}, ${geoConfig().defaultCity}`;
    return googleGeocode(typed, { bbox: nationwide ? "" : geoConfig().bbox });
  });
}

/**
 * The exact address of a suggestion picked from Google's list, by its place
 * id, or null. The session token ties it to the suggestions that led to it.
 */
export async function placeById(placeId, { sessionToken = "" } = {}) {
  if (!lookupEnabled()) return null;
  return cached(`p:${placeId}`, () => googlePlaceDetails(placeId, { sessionToken }));
}

/**
 * Addresses (Google) or streets (Photon, without a Google key) that what has
 * been typed so far could be, with the typed house number kept in front.
 * Google's carry a placeId; pick one with placeById. Never throws; [] when
 * there is nothing to offer.
 */
export async function autocomplete(query, { nationwide = false, sessionToken = "" } = {}) {
  const text = String(query || "").trim().replace(/\s+/g, " ");
  if (text.length < 4 || !lookupEnabled()) return [];

  if (googleGeoConfigured()) {
    const { lat, lon } = geoConfig();
    const found = await cached(`g${nationwide ? "us" : ""}:${text.toLowerCase()}`, () =>
      googleAutocomplete(text, { center: { lat, lon }, nationwide, sessionToken })
    );
    if (found) return found.slice(0, 5);
  }

  const streets = await cached(`a${nationwide ? "us" : ""}:${text.toLowerCase()}`, async () => {
    const found = await streetSuggestions(text, { nationwide });
    return found.length > 0 ? found : null;
  });
  return (streets || []).slice(0, 5);
}

/** What the address text itself says, for when no lookup is available: "..., City, ST 77002". */
export function parseAddressText(address) {
  const text = String(address || "");
  const tail = text.match(/,\s*([^,]+?),?\s+([A-Za-z]{2})\s+(\d{5})(?:-\d{4})?\s*$/);
  if (tail) return { city: tail[1].trim(), state: tail[2].toUpperCase(), zip: tail[3] };
  const zips = text.match(/\b\d{5}\b/g) || [];
  // A leading 5-digit number is a house number, not a ZIP code.
  const zip = zips.length > 0 && !new RegExp(`^\\s*${zips[zips.length - 1]}\\b`).test(text) ? zips[zips.length - 1] : "";
  return { city: "", state: "", zip };
}
