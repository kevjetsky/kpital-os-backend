import { describe, it, expect } from "vitest";
import { bracketTax, businessDay, FEDERAL } from "../tax/rules.js";
import { estimateFederalTax, estimateDueDates, installments, projectProfit, requiredAnnualPayment } from "../tax/federal.js";
import { salesTaxPeriods } from "../tax/salesTax.js";
import { buildScheduleC, vehicleChoice } from "../tax/scheduleC.js";
import { suggestCategory } from "../tax/expenseReview.js";
import { buildZip, crc32 } from "../tax/zip.js";
import { defaultTaxProfile } from "../tax/profile.js";

describe("due dates", () => {
  it("moves a date off weekends and federal holidays", () => {
    expect(businessDay("2027-01-15")).toBe("2027-01-15"); // Friday
    expect(businessDay("2028-01-15")).toBe("2028-01-18"); // Saturday, and Monday the 17th is MLK Day
    expect(businessDay("2026-07-04")).toBe("2026-07-06"); // Saturday; Friday the 3rd is the observed holiday, so Monday
    expect(businessDay("2026-11-26")).toBe("2026-11-27"); // Thanksgiving
  });

  it("puts Texas sales tax on the 20th after each period", () => {
    const quarters = salesTaxPeriods(2026, "quarterly");
    expect(quarters.map((q) => q.dueDate)).toEqual(["2026-04-20", "2026-07-20", "2026-10-20", "2027-01-20"]);
    const months = salesTaxPeriods(2026, "monthly");
    expect(months).toHaveLength(12);
    expect(months[11].dueDate).toBe("2027-01-20");
    expect(months[1].period).toBe("2026-02");
    expect(salesTaxPeriods(2026, "yearly")[0].dueDate).toBe("2027-01-20");
  });

  it("gives the four 1040-ES dates", () => {
    expect(estimateDueDates(2026).map((d) => d.dueDate)).toEqual(["2026-04-15", "2026-06-15", "2026-09-15", "2027-01-15"]);
  });
});

describe("federal estimate", () => {
  it("adds up brackets", () => {
    expect(bracketTax(50000, FEDERAL[2026].brackets.single)).toBeCloseTo(5752, 2);
    expect(bracketTax(0, FEDERAL[2026].brackets.single)).toBe(0);
  });

  it("works out self-employment and income tax on a profit", () => {
    const e = estimateFederalTax({ profit: 45000, year: 2026, profile: defaultTaxProfile() });
    expect(e.seEarnings).toBeCloseTo(41557.5, 2);
    expect(e.selfEmploymentTax).toBeCloseTo(6358.3, 1);
    expect(e.agi).toBeCloseTo(41820.85, 1);
    expect(e.qbiDeduction).toBeCloseTo(5144.17, 1);
    expect(e.taxableIncome).toBeCloseTo(20576.68, 1);
    expect(e.incomeTax).toBeCloseTo(2221.2, 1);
    expect(e.totalTax).toBeCloseTo(8579.5, 0);
  });

  it("owes nothing on a loss", () => {
    const e = estimateFederalTax({ profit: -500, year: 2026, profile: defaultTaxProfile() });
    expect(e.totalTax).toBe(0);
  });

  it("uses last year's tax when it is the smaller safe harbor", () => {
    const required = requiredAnnualPayment({ projectedTax: 10000, profile: { ...defaultTaxProfile(), priorYearTax: 4000, priorYearAgi: 50000 } });
    expect(required).toMatchObject({ required: 4000, basis: "prior-year" });
    const high = requiredAnnualPayment({ projectedTax: 10000, profile: { ...defaultTaxProfile(), priorYearTax: 4000, priorYearAgi: 200000 } });
    expect(high.required).toBe(4400);
    expect(requiredAnnualPayment({ projectedTax: 10000, profile: defaultTaxProfile() }).required).toBe(9000);
  });

  it("carries the year's profit forward at its pace", () => {
    const { projected } = projectProfit({ profitToDate: 30000, year: 2026, firstRecordDate: "2026-04-01", today: new Date("2026-10-01T00:00:00Z") });
    expect(projected).toBeGreaterThan(44000);
    expect(projected).toBeLessThan(46000);
    expect(projectProfit({ profitToDate: 30000, year: 2025, today: new Date("2026-10-01T00:00:00Z") }).projected).toBe(30000);
  });

  it("splits the required payment into four and tracks what is short", () => {
    const payments = [{ amount: 1000, datePaid: new Date("2026-06-10T00:00:00Z") }];
    const slots = installments({ year: 2026, required: 8000, payments, today: new Date("2026-12-12T00:00:00Z") });
    expect(slots.map((s) => s.status)).toEqual(["missed", "missed", "missed", "upcoming"]);
    expect(slots[0].shortAtDue).toBe(2000);
    expect(slots[3].toPayNow).toBe(7000);
  });
});

describe("Schedule C worksheet", () => {
  const pack = {
    income: { gross: 50000, refunds: 1000 },
    costOfGoods: { total: 3000, parts: 2500, otherJobCosts: 500 },
    expenses: { payroll: 0 }
  };

  it("puts each category on its line and keeps non-deductibles out", () => {
    const sc = buildScheduleC({
      pack,
      byCategory: [
        { category: "Marketing", amount: 1000 },
        { category: "Meals", amount: 200 },
        { category: "Gas", amount: 3000 },
        { category: "Parking & tolls", amount: 100 },
        { category: "Vehicle payment", amount: 4000 },
        { category: "Income tax paid", amount: 2300 },
        { category: "Devices to resell", amount: 500 },
        { category: "", amount: 50 }
      ],
      mileage: { deduction: 10000, businessShare: 1 },
      method: "auto"
    });
    const line = (n) => sc.expenses.find((row) => row.line === n)?.amount;
    expect(line("8")).toBe(1000);
    expect(line("24b")).toBe(100);
    expect(line("27a")).toBe(50);
    // Standard mileage beats gas alone; tolls count either way.
    expect(sc.vehicle.method).toBe("standard");
    expect(line("9")).toBe(10100);
    expect(sc.line4CostOfGoods).toBe(3500);
    expect(sc.notDeductibleTotal).toBe(6300);
    expect(sc.line31NetProfit).toBe(50000 - 1000 - 3500 - (1000 + 100 + 50 + 10100));
  });

  it("follows the method asked for", () => {
    expect(vehicleChoice({ method: "actual", mileageDeduction: 9000, actualCosts: 5000, businessShare: 0.8 })).toMatchObject({ method: "actual", chosen: 4000 });
    expect(vehicleChoice({ mileageDeduction: 100, actualCosts: 5000 })).toMatchObject({ method: "actual", auto: true });
  });
});

describe("expense suggestions", () => {
  it("reads common descriptions", () => {
    expect(suggestCategory("car payment").category).toBe("Vehicle payment");
    expect(suggestCategory("Progressive car insurance").category).toBe("Vehicle insurance");
    expect(suggestCategory("EZ TAG toll payment").category).toBe("Parking & tolls");
    expect(suggestCategory("Q2 Sales Taxes", "Comptroller TX").category).toBe("Sales tax paid");
    expect(suggestCategory("Oil change - Take 5").category).toBe("Vehicle repairs");
    expect(suggestCategory("KPITAL TECH LLC S.O.S Fee").category).toBe("Licenses & fees");
    expect(suggestCategory("Xbox Series X purchase (Marketplace)").category).toBe("Devices to resell");
    expect(suggestCategory("Something odd").category).toBe("");
  });
});

describe("zip", () => {
  it("checksums like everyone else", () => {
    expect(crc32(Buffer.from("hello"))).toBe(0x3610a686);
  });

  it("writes a readable archive", () => {
    const zip = buildZip([{ name: "a.txt", data: Buffer.from("hello") }]);
    expect(zip.readUInt32LE(0)).toBe(0x04034b50);
    expect(zip.readUInt32LE(zip.length - 22)).toBe(0x06054b50);
    expect(zip.readUInt16LE(zip.length - 22 + 10)).toBe(1);
    expect(zip.includes(Buffer.from("hello"))).toBe(true);
  });
});
