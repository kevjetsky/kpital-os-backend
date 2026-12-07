// Entries store date-only values at UTC midnight, so day arithmetic stays in UTC.
export function startOfUtcDay(date) {
  const d = new Date(date);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

export function addUtcDays(date, days) {
  return new Date(startOfUtcDay(date).getTime() + days * 24 * 60 * 60 * 1000);
}

// Whether a business's tax-exempt certificate covers the given day. A business
// that is not tax exempt is never covered; one with no expiry always is.
export function isTaxExemptOn(business, date) {
  if (!business?.taxExempt) return false;
  if (!business.taxExemptExpiresAt) return true;
  return startOfUtcDay(business.taxExemptExpiresAt).getTime() >= startOfUtcDay(date).getTime();
}
