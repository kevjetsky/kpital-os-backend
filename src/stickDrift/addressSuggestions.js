// Return-address suggestions for the We Fix Stick Drift order form, from the
// same two free lookups the booking page uses (US Census for the exact address,
// Photon/OpenStreetMap for street names), searched across the whole US because
// customers mail controllers in from anywhere.
import { autocomplete, resolveAddress } from "../services/geoService.js";

const MIN_LENGTH = 4;
const MAX_LENGTH = 120;

// "123 Main St, Austin TX", "123 Main St 78701": the text says where, so the
// Census can find the exact address. "123 Main St" alone could be in any town,
// and its first match would be a guess.
const namesPlace = (text) => /^\d+[A-Za-z]?\s+\S{2}/.test(text) && (/,\s*\S/.test(text) || /\b\d{5}(-\d{4})?\s*$/.test(text));

const exactOf = (match) => ({
  label: match.address,
  street1: match.line1,
  city: match.city,
  state: match.state,
  zip: match.zip,
});

const streetOf = (street) => ({
  label: street.label,
  street1: street.line1,
  city: street.city,
  state: street.state,
  hasNumber: /^\d/.test(street.line1),
});

// { exact, streets }. When the Census finds the address as typed it is the only
// answer: streets beside it are other places with the same house number.
export async function suggestReturnAddresses(query) {
  const text = String(query ?? "").replace(/[<>]/g, "").trim().replace(/\s+/g, " ").slice(0, MAX_LENGTH);
  if (text.length < MIN_LENGTH) return { exact: null, streets: [] };

  const [match, found] = await Promise.all([
    namesPlace(text) ? resolveAddress(text, { nationwide: true }) : null,
    autocomplete(text, { nationwide: true }),
  ]);
  if (match?.zip && match.state) return { exact: exactOf(match), streets: [] };
  return { exact: null, streets: found.filter((street) => street.state && street.city).map(streetOf) };
}
