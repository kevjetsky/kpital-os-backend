// Warranty codes and windows, and the US phone formatting Stick Drift uses.
import { describe, it, expect } from "vitest";
import { isCompletionStatus, warrantyWindow } from "../entries/warranty.js";
import { toE164US, generateWarrantyNumber, normalizeWarrantyNumber } from "../utils.js";

describe("toE164US", () => {
  it("normalizes the formats a phone number actually gets typed in", () => {
    for (const input of ["512-555-0142", "(512) 555-0142", "512.555.0142", "+1 512 555 0142", "15125550142"]) {
      expect(toE164US(input), input).toBe("+15125550142");
    }
  });

  it("rejects numbers that are not plausible US lines", () => {
    expect(toE164US("")).toBe("");
    expect(toE164US("555-0142")).toBe(""); // too short
    expect(toE164US("012-555-0142")).toBe(""); // area code cannot start with 0
    expect(toE164US("112-555-0142")).toBe(""); // area code cannot start with 1
    expect(toE164US("512-055-0142")).toBe(""); // exchange cannot start with 0
    expect(toE164US("+44 20 7946 0000")).toBe(""); // not US
  });
});

describe("warranty numbers", () => {
  it("never contains characters that are ambiguous when read aloud", () => {
    // 400 codes is enough to hit every alphabet slot with high probability.
    for (let i = 0; i < 400; i += 1) {
      expect(generateWarrantyNumber()).not.toMatch(/[ILOU]/);
    }
  });

  it("generates a fixed-length alphanumeric code", () => {
    const code = generateWarrantyNumber();
    expect(code).toHaveLength(6);
    expect(code).toMatch(/^[0-9A-Z]{6}$/);
  });

  it("normalizes what a customer reads back over the phone", () => {
    expect(normalizeWarrantyNumber("k7x2m9")).toBe("K7X2M9");
    expect(normalizeWarrantyNumber("K7X-2M9")).toBe("K7X2M9");
    expect(normalizeWarrantyNumber(" k7x 2m9 ")).toBe("K7X2M9");
    // The classic mishearings map onto the canonical characters.
    expect(normalizeWarrantyNumber("KOX2M9")).toBe("K0X2M9");
    expect(normalizeWarrantyNumber("KIX2M9")).toBe("K1X2M9");
  });

  it("is deterministic under an injected generator", () => {
    expect(generateWarrantyNumber(() => 0)).toBe("000000");
  });
});

describe("warrantyWindow", () => {
  it("runs 40 days from completion", () => {
    const { start, end } = warrantyWindow(new Date("2026-07-25T00:00:00Z"), 40);
    expect(start.toISOString().slice(0, 10)).toBe("2026-07-25");
    expect(end.toISOString().slice(0, 10)).toBe("2026-09-03");
  });

  it("crosses a month boundary correctly", () => {
    const { end } = warrantyWindow(new Date("2026-12-20T00:00:00Z"), 40);
    expect(end.toISOString().slice(0, 10)).toBe("2027-01-29");
  });
});

describe("isCompletionStatus", () => {
  it("treats Completed and Paid as done, Pending as not", () => {
    expect(isCompletionStatus("Completed")).toBe(true);
    expect(isCompletionStatus("Paid")).toBe(true);
    expect(isCompletionStatus("Pending")).toBe(false);
    expect(isCompletionStatus("")).toBe(false);
  });
});
