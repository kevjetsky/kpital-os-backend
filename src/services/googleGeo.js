// Google address lookups, used when GOOGLE_PLACES_API_KEY is set:
//  - Places API (New) Autocomplete: real addresses as the customer types,
//    apartment numbers included.
//  - Place Details: the exact ZIP code, county and point of the one they pick.
//  - Geocoding API: a typed address the free Census lookup could not place.
//
// These are paid per request after Google's free monthly allowance. A booking
// page search is one "session": the suggestions while typing and the Place
// Details call that ends it share a session token, which is how Google prices
// them. The key only works for these two APIs, and Google Cloud quotas on the
// kpital-os project cap each day (set 2026-12-12, loose on purpose so a busy
// day still gets Google): 15,000 suggestions, 3,000 Place Details and 3,000
// geocodes. Past a quota Google refuses, and the caller falls back to the free
// lookups. As a backstop that holds across every server instance, this app
// also counts its own calls per kind in MongoDB and stops at a daily cap
// (GOOGLE_GEO_CAP_AUTOCOMPLETE / _DETAILS / _GEOCODE, defaults below), well
// under the quotas, so a bot typing into the public booking page cannot run
// the bill up to them.
//
// Every call is best-effort: a slow or failing Google returns null or [], and
// the caller falls back to the free lookups.

import mongoose from "mongoose";
import { BookingCounter } from "../booking/models.js";

const AUTOCOMPLETE_URL = "https://places.googleapis.com/v1/places:autocomplete";
const DETAILS_URL = "https://places.googleapis.com/v1/places/";
const GEOCODE_URL = "https://maps.googleapis.com/maps/api/geocode/json";
const TIMEOUT_MS = 3000;
// Google calls a day, per kind, across all instances. A busy day for the shop
// is a few hundred of each; past the cap the free lookups answer instead.
const DEFAULT_DAILY_CAPS = { autocomplete: 3000, details: 600, geocode: 600 };

const apiKey = () => String(process.env.GOOGLE_PLACES_API_KEY || "").trim();

export function googleGeoConfigured() {
  return Boolean(apiKey());
}

function capOf(kind) {
  const raw = String(process.env[`GOOGLE_GEO_CAP_${kind.toUpperCase()}`] ?? "").trim();
  const value = Number(raw);
  return raw !== "" && Number.isFinite(value) && value >= 0 ? value : DEFAULT_DAILY_CAPS[kind];
}

// Used only when MongoDB is not connected (scripts, some tests): this process alone.
const localSpend = new Map();

function spendLocally(key) {
  const count = (localSpend.get(key) || 0) + 1;
  localSpend.set(key, count);
  return count;
}

// Counts one call of this kind today (UTC) and says whether it is under the cap.
async function spend(kind) {
  const day = new Date().toISOString().slice(0, 10);
  const key = `geo:${kind}:${day}`;
  const cap = capOf(kind);
  let count;
  if (mongoose.connection.readyState === 1) {
    try {
      const doc = await BookingCounter.findOneAndUpdate(
        { _id: key },
        { $inc: { count: 1 }, $setOnInsert: { expiresAt: new Date(Date.now() + 3 * 86400000) } },
        { upsert: true, returnDocument: "after" }
      ).lean();
      count = doc.count;
    } catch {
      count = spendLocally(key);
    }
  } else {
    count = spendLocally(key);
  }
  if (count === cap + 1) console.warn(JSON.stringify({ event: "google_geo_cap_reached", kind, cap }));
  return count <= cap;
}

export function resetGoogleGeoSpend() {
  localSpend.clear();
}

async function call(kind, url, init) {
  if (!googleGeoConfigured() || !(await spend(kind))) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      console.warn(JSON.stringify({ event: "google_geo_failed", api: new URL(url).hostname, status: response.status }));
      return null;
    }
    return data;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// A Google session token: what the booking page sends is checked, never trusted.
export function validSessionToken(value) {
  return typeof value === "string" && /^[A-Za-z0-9_-]{8,36}$/.test(value) ? value : "";
}

export function validPlaceId(value) {
  return typeof value === "string" && /^[A-Za-z0-9_-]{10,400}$/.test(value) ? value : "";
}

const withoutCountry = (text) => String(text || "").replace(/,\s*(USA|United States)\s*$/i, "").trim();

// "Houston, TX" -> { city: "Houston", state: "TX" }
function cityState(secondary) {
  const parts = withoutCountry(secondary)
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  const state = parts.length >= 2 && /^[A-Z]{2}$/.test(parts[parts.length - 1]) ? parts[parts.length - 1] : "";
  const city = state ? parts[parts.length - 2] : parts[parts.length - 1] || "";
  return { city, state };
}

/**
 * Addresses that what has been typed could be, in the street-suggestion shape
 * geoService uses, plus the Google place id. Leans towards `center` (within
 * 50 km) unless nationwide; never restricted to it, so an address outside the
 * service area is still found (and can be told so).
 */
export async function googleAutocomplete(text, { center, nationwide = false, sessionToken = "" } = {}) {
  const body = {
    input: text,
    includedRegionCodes: ["us"],
    includedPrimaryTypes: ["street_address", "premise", "subpremise", "route"],
    languageCode: "en"
  };
  if (!nationwide && center) body.locationBias = { circle: { center: { latitude: center.lat, longitude: center.lon }, radius: 50000 } };
  const token = validSessionToken(sessionToken);
  if (token) body.sessionToken = token;

  const data = await call("autocomplete", AUTOCOMPLETE_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": apiKey(),
      "X-Goog-FieldMask": "suggestions.placePrediction.placeId,suggestions.placePrediction.structuredFormat,suggestions.placePrediction.types"
    },
    body: JSON.stringify(body)
  });
  if (!data) return null;

  return (data.suggestions || [])
    .map((suggestion) => suggestion.placePrediction)
    .filter((prediction) => prediction?.placeId && prediction.structuredFormat?.mainText?.text)
    .map((prediction) => {
      const line1 = prediction.structuredFormat.mainText.text.trim();
      const line2 = withoutCountry(prediction.structuredFormat.secondaryText?.text);
      const { city, state } = cityState(line2);
      return {
        label: [line1, line2].filter(Boolean).join(", "),
        line1,
        line2,
        city,
        state,
        zip: "",
        neighborhood: "",
        lat: null,
        lng: null,
        verified: false,
        placeId: prediction.placeId
      };
    });
}

// Google's address parts -> the place shape resolveAddress returns.
function toPlace(components, formatted, location, placeId = "") {
  const get = (type, short = false) => {
    const part = (components || []).find((item) => (item.types || []).includes(type));
    if (!part) return "";
    return short ? part.shortText || part.short_name || "" : part.longText || part.long_name || "";
  };
  const number = get("street_number");
  const route = get("route", true);
  const unit = get("subpremise");
  const zip = get("postal_code");
  const state = get("administrative_area_level_1", true);
  const city = get("locality") || get("sublocality") || get("postal_town") || get("neighborhood") || get("administrative_area_level_3");
  const lat = Number(location?.latitude ?? location?.lat);
  const lng = Number(location?.longitude ?? location?.lng);
  if (!number || !route || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;

  const [firstLine] = withoutCountry(formatted).split(",");
  const line1 = firstLine?.trim() || [number, route, unit && `#${unit}`].filter(Boolean).join(" ");
  const line2 = [city, [state, zip].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  return {
    address: [line1, line2].filter(Boolean).join(", "),
    line1,
    line2,
    city,
    state,
    zip,
    county: get("administrative_area_level_2"),
    neighborhood: get("neighborhood"),
    lat,
    lng,
    placeId,
    source: "google"
  };
}

/** The exact address, ZIP code and point of a picked suggestion, or null. Ends the session. */
export async function googlePlaceDetails(placeId, { sessionToken = "" } = {}) {
  const id = validPlaceId(placeId);
  if (!id) return null;
  const params = new URLSearchParams({ languageCode: "en" });
  const token = validSessionToken(sessionToken);
  if (token) params.set("sessionToken", token);
  const data = await call("details", `${DETAILS_URL}${encodeURIComponent(id)}?${params}`, {
    headers: { "X-Goog-Api-Key": apiKey(), "X-Goog-FieldMask": "addressComponents,formattedAddress,location" }
  });
  return data ? toPlace(data.addressComponents, data.formattedAddress, data.location, id) : null;
}

/**
 * A typed address placed by Google, or null. Only a real street address
 * counts: a street, a town or a ZIP code on its own is not one a visit can go to.
 */
export async function googleGeocode(text, { bbox = "" } = {}) {
  const params = new URLSearchParams({ address: text, components: "country:US", key: apiKey() });
  const [west, south, east, north] = String(bbox).split(",").map(Number);
  if ([west, south, east, north].every(Number.isFinite)) params.set("bounds", `${south},${west}|${north},${east}`);
  const data = await call("geocode", `${GEOCODE_URL}?${params}`, { headers: { Accept: "application/json" } });
  const result = (data?.results || []).find((item) =>
    (item.types || []).some((type) => ["street_address", "premise", "subpremise"].includes(type))
  );
  return result ? toPlace(result.address_components, result.formatted_address, result.geometry?.location, result.place_id || "") : null;
}
