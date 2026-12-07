// Text helpers for what customers type into the booking page.
import { randomInt } from "node:crypto";

export const stripHtml = (value) =>
  String(value ?? "")
    .replace(/<[^>]*>/g, "")
    .replace(/[<>]/g, "")
    .replace(/\s+/g, " ")
    .trim();

export const stripHtmlKeepLines = (value) =>
  String(value ?? "")
    .replace(/<[^>]*>/g, "")
    .replace(/[<>]/g, "")
    .replace(/[ \t]+/g, " ")
    .trim();

export function toE164(raw) {
  const digits = String(raw ?? "").replace(/\D/g, "");
  const national = digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
  if (national.length !== 10 || /^[01]/.test(national) || /^\d{3}[01]/.test(national)) return null;
  return `+1${national}`;
}

export function bookingCode() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  return `WFC-${Array.from({ length: 6 }, () => alphabet[randomInt(alphabet.length)]).join("")}`;
}

// "1600 Smith Street" and "1600 Smith St" are the same line.
const STREET_WORDS = { street: "st", drive: "dr", avenue: "ave", road: "rd", boulevard: "blvd", lane: "ln", court: "ct", parkway: "pkwy", highway: "hwy", freeway: "fwy", place: "pl", circle: "cir", trail: "trl", north: "n", south: "s", east: "e", west: "w" };
export function sameStreetLine(a, b) {
  const norm = (text) =>
    String(text || "")
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter(Boolean)
      .map((word) => STREET_WORDS[word] || word)
      .join(" ");
  return norm(a) === norm(b);
}
