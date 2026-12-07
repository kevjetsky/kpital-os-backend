import { advanceDate, startOfUtcDay, todayUtc } from "../services/recurringService.js";

export const FREQUENCIES = ["daily", "weekly", "monthly", "yearly"];

// First occurrence on or after today, derived from the user's start date so a
// past start date rolls forward instead of backfilling historical entries.
export function computeInitialNextRun(startDate, frequency, interval) {
  const anchorDay = startOfUtcDay(startDate).getUTCDate();
  let next = startOfUtcDay(startDate);
  const today = todayUtc();
  let guard = 0;
  while (next < today && guard < 1000) {
    next = advanceDate(next, frequency, interval, anchorDay);
    guard += 1;
  }
  return next;
}
