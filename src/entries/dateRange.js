import { addUtcDays, startOfUtcDay } from "../utils.js";

// from/to are calendar days (2026-06-30); `to` includes that whole day.
// Returns { range }, a Mongo date condition that is empty when neither day is
// given, or { error } naming the day that does not parse.
export function parseDayRange(from, to) {
  const range = {};
  for (const [key, raw] of [["from", from], ["to", to]]) {
    if (!raw) continue;
    const parsed = new Date(String(raw));
    if (Number.isNaN(parsed.getTime())) {
      return { range: null, error: `Invalid ${key} date.` };
    }
    if (key === "from") range.$gte = startOfUtcDay(parsed);
    else range.$lt = addUtcDays(parsed, 1);
  }
  return { range, error: null };
}

export function hasRange(range) {
  return Object.keys(range).length > 0;
}

// The `to` day as a reply names it: the start of that day, or null.
export function rangeEndDay(to) {
  return to ? startOfUtcDay(new Date(String(to))) : null;
}
