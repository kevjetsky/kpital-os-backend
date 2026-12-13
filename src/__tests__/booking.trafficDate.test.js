// Which day's traffic a booking-page drive is priced with (booking/drive.js).
import { describe, expect, it } from "vitest";
import { trafficDate } from "../booking/drive.js";

// Friday Dec 11, 2026; Saturday 12; Sunday 13; Monday 14.
describe("trafficDate", () => {
  it("never prices a weekday visit with weekend traffic", () => {
    // Booked on a Friday for that Friday afternoon: Monday's traffic, not Saturday's.
    expect(trafficDate("2026-12-11", "2026-12-11")).toBe("2026-12-14");
    expect(trafficDate("2026-12-17", "2026-12-11")).toBe("2026-12-14");
    // Booked on a Saturday at 1 AM for Monday: Monday's own traffic, not Sunday's.
    expect(trafficDate("2026-12-14", "2026-12-12")).toBe("2026-12-14");
    // Booked midweek: the whole week shares tomorrow's.
    expect(trafficDate("2026-12-09", "2026-12-09")).toBe("2026-12-10");
    expect(trafficDate("2026-12-15", "2026-12-09")).toBe("2026-12-10");
  });

  it("prices a weekend visit with the next Saturday's traffic", () => {
    expect(trafficDate("2026-12-12", "2026-12-11")).toBe("2026-12-12");
    expect(trafficDate("2026-12-13", "2026-12-11")).toBe("2026-12-12");
    // On a Saturday, the next Saturday: every hour of it is still ahead.
    expect(trafficDate("2026-12-12", "2026-12-12")).toBe("2026-12-19");
    expect(trafficDate("2026-12-13", "2026-12-13")).toBe("2026-12-19");
  });
});
