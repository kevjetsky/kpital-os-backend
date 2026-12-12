import { describe, it, expect } from "vitest";
import {
  roundMoney,
  computeAmounts,
  parseMoneyInput,
  normalizePhoneKey,
  normalizeInstagramHandle,
  toPaymentMethod,
  deriveCustomerName,
  formatPhone,
  isPlaceholderName
} from "../utils.js";

describe("roundMoney", () => {
  it("rounds to two decimal places", () => {
    expect(roundMoney(1.005)).toBe(1.01);
    expect(roundMoney(10.125)).toBe(10.13);
  });
  it("handles zero", () => {
    expect(roundMoney(0)).toBe(0);
  });
});

describe("computeAmounts", () => {
  it("computes salesTax as 8.25% of income", () => {
    const result = computeAmounts(100, 0);
    expect(result.salesTax).toBe(8.25);
  });
  it("computes netProfit correctly", () => {
    const result = computeAmounts(100, 20);
    // Tax is charged on top of the price, so it does not come out of profit: 100 - 20.
    expect(result.netProfit).toBe(80);
  });
  it("handles non-finite values as zero", () => {
    const result = computeAmounts(NaN, undefined);
    expect(result.income).toBe(0);
    expect(result.expense).toBe(0);
  });
  it("reverses salesTax on a Refund so it nets against the sale that collected it", () => {
    const sale = computeAmounts(100, 0, "Sales");
    const refund = computeAmounts(0, 100, "Refund");
    expect(refund.salesTax).toBe(-8.25);
    expect(sale.salesTax + refund.salesTax).toBe(0);
    // The $8.25 was collected on top of the $100 and goes back with it, so the
    // refund costs the business exactly the $100 price it had kept.
    expect(refund.netProfit).toBe(-100);
    expect(sale.netProfit + refund.netProfit).toBe(0);
  });
  it("taxes Payroll like any other outflow: nothing, since no income came in", () => {
    const result = computeAmounts(0, 500, "Payroll");
    expect(result.salesTax).toBe(0);
    expect(result.netProfit).toBe(-500);
  });
  it("leaves profit untouched on an Owner Draw: the cash leaves, the P&L does not move", () => {
    const result = computeAmounts(0, 650, "Owner Draw");
    // The money really is gone from the account...
    expect(result.expense).toBe(650);
    // ...but a member distribution is not a deductible business expense, so it
    // must not read as a loss. This is the whole reason the type exists.
    expect(result.netProfit).toBe(0);
    expect(result.salesTax).toBe(0);
  });
  it("distinguishes an Owner Draw from the Payroll it used to be logged as", () => {
    const asPayroll = computeAmounts(0, 300, "Payroll");
    const asDraw = computeAmounts(0, 300, "Owner Draw");
    expect(asPayroll.expense).toBe(asDraw.expense);
    expect(asPayroll.netProfit).toBe(-300);
    expect(asDraw.netProfit).toBe(0);
  });
});

describe("parseMoneyInput", () => {
  it("returns rounded value for valid input", () => {
    const { value, error } = parseMoneyInput(10.555, "Amount");
    expect(error).toBeNull();
    expect(value).toBe(10.56);
  });
  it("rejects negative numbers", () => {
    const { error } = parseMoneyInput(-1, "Amount");
    expect(error).toBeTruthy();
  });
  it("rejects non-numeric input", () => {
    const { error } = parseMoneyInput("abc", "Amount");
    expect(error).toBeTruthy();
  });
  it("accepts zero", () => {
    const { value, error } = parseMoneyInput(0, "Amount");
    expect(error).toBeNull();
    expect(value).toBe(0);
  });
});

describe("normalizePhoneKey", () => {
  it("strips formatting", () => {
    expect(normalizePhoneKey("(555) 123-4567")).toBe("5551234567");
  });
  it("drops a leading US country code", () => {
    expect(normalizePhoneKey("+1 555 123 4567")).toBe("5551234567");
  });
  it("returns empty string for no digits", () => {
    expect(normalizePhoneKey("")).toBe("");
    expect(normalizePhoneKey("n/a")).toBe("");
  });
});

describe("formatPhone", () => {
  it("saves every US number the one way: (346) 555-0123", () => {
    for (const typed of ["3465550123", "346-555-0123", "346.555.0123", "+13465550123", "+1 (346) 555-0123", " (346)555-0123 "]) {
      expect(formatPhone(typed), typed).toBe("(346) 555-0123");
    }
  });

  it("keeps anything else as typed", () => {
    expect(formatPhone("")).toBe("");
    expect(formatPhone(undefined)).toBe("");
    expect(formatPhone("555-0199")).toBe("555-0199");
    expect(formatPhone("+52 55 1234 5678")).toBe("+52 55 1234 5678");
    expect(formatPhone("346-555-0123 ext 4")).toBe("346-555-0123 ext 4");
  });

  it("still knows a customer saved under their number has no name yet", () => {
    expect(isPlaceholderName("3465550123", "(346) 555-0123", "")).toBe(true);
    expect(isPlaceholderName("(346) 555-0123", "(346) 555-0123", "")).toBe(true);
    expect(isPlaceholderName("Ana", "(346) 555-0123", "")).toBe(false);
    expect(isPlaceholderName("Pawn 346", "(346) 555-0123", "")).toBe(false);
  });
});

describe("normalizeInstagramHandle", () => {
  it("strips a leading @ and lowercases", () => {
    expect(normalizeInstagramHandle("@Jane.Doe")).toBe("jane.doe");
  });
  it("unwraps profile URLs", () => {
    expect(normalizeInstagramHandle("https://www.instagram.com/jane.doe/")).toBe("jane.doe");
    expect(normalizeInstagramHandle("instagram.com/jane")).toBe("jane");
  });
  it("returns empty string for blank input", () => {
    expect(normalizeInstagramHandle("")).toBe("");
    expect(normalizeInstagramHandle("@")).toBe("");
  });
});

describe("toPaymentMethod", () => {
  it("matches case-insensitively", () => {
    expect(toPaymentMethod("cash")).toBe("Cash");
    expect(toPaymentMethod("ZELLE")).toBe("Zelle");
  });
  it("matches spaced variants", () => {
    expect(toPaymentMethod("cashapp")).toBe("Cash App");
    expect(toPaymentMethod("cash_app")).toBe("Cash App");
    expect(toPaymentMethod("apple pay")).toBe("Apple Pay");
  });
  it("rejects unknown methods", () => {
    expect(toPaymentMethod("bitcoin")).toBe("");
    expect(toPaymentMethod("")).toBe("");
  });
});

describe("deriveCustomerName", () => {
  it("prefers the given name", () => {
    expect(deriveCustomerName("Jane", "555", "jane")).toBe("Jane");
  });
  it("falls back to phone, then instagram", () => {
    expect(deriveCustomerName("", "555-1234", "jane")).toBe("555-1234");
    expect(deriveCustomerName("", "", "@Jane")).toBe("@jane");
  });
  it("returns empty string when nothing is provided", () => {
    expect(deriveCustomerName("", "", "")).toBe("");
  });
});
