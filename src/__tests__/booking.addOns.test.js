// The extras a customer can add on the booking page (booking/addOns.js).
import { describe, expect, it } from "vitest";
import { addOnLine, addOnsFor, addOnsShort, addOnsText, addOnsTotal, readAddOns } from "../booking/addOns.js";
import { customerEmail } from "../booking/notify.js";
import { ownerEmail } from "../booking/notify/ownerEmails.js";
import { calendarEventFor } from "../booking/handlers/book.js";

describe("which extras are offered", () => {
  it("liquid metal only with an HDMI repair on a PS5; controllers with any console repair", () => {
    expect(addOnsFor("hdmi", "ps5_slim")).toEqual(["liquid_metal", "controller_drift"]);
    expect(addOnsFor("hdmi", "xbox_series_x")).toEqual(["controller_drift"]);
    expect(addOnsFor("hdmi_liquid_metal", "ps5")).toEqual(["controller_drift"]);
    expect(addOnsFor("hdmi_deep_clean_liquid_metal", "ps5_pro")).toEqual(["controller_drift"]);
    expect(addOnsFor("deep_clean", "ps4")).toEqual(["controller_drift"]);
    expect(addOnsFor("other", "other")).toEqual(["controller_drift"]);
    expect(addOnsFor("stick_drift", "dualsense")).toEqual([]);
  });
});

describe("reading the picked extras", () => {
  it("saves the list's own prices, whatever the page sent", () => {
    const { addOns, dropped } = readAddOns(
      [
        { id: "liquid_metal", price: 1 },
        { id: "controller_drift", qty: 2, price: 0 }
      ],
      "hdmi",
      "ps5"
    );
    expect(dropped).toEqual([]);
    expect(addOns).toEqual([
      { id: "liquid_metal", label: "Liquid metal", qty: 1, price: 30, regularPrice: 99.99 },
      { id: "controller_drift", label: "Controller stick drift", qty: 2, price: 40, regularPrice: 45 }
    ]);
    expect(addOnsTotal(addOns)).toBe(110);
  });

  it("leaves out what is not offered with the repair, repeats and bad counts", () => {
    const { addOns, dropped } = readAddOns(
      [{ id: "liquid_metal" }, { id: "controller_drift", qty: 9 }, { id: "nope" }, { id: "controller_drift", qty: 1 }, { id: "controller_drift", qty: 1 }],
      "hdmi",
      "xbox_one"
    );
    expect(addOns.map((item) => [item.id, item.qty])).toEqual([["controller_drift", 1]]);
    expect(dropped).toEqual(["liquid_metal", "controller_drift", "nope", "controller_drift"]);
  });

  it("no extras when none were sent, or junk was", () => {
    expect(readAddOns(undefined, "hdmi", "ps5").addOns).toEqual([]);
    expect(readAddOns("liquid_metal", "hdmi", "ps5").addOns).toEqual([]);
    expect(readAddOns([null, 3], "hdmi", "ps5").addOns).toEqual([]);
  });
});

const picked = readAddOns([{ id: "liquid_metal" }, { id: "controller_drift", qty: 2 }], "hdmi", "ps5").addOns;

describe("how the extras read", () => {
  it("one line per extra, in English and Spanish", () => {
    expect(addOnLine(picked[0])).toBe("Liquid metal $30");
    expect(addOnLine(picked[1])).toBe("2 × Controller stick drift $40 each ($80)");
    expect(addOnsText(picked, "es")).toBe("Metal líquido $30, 2 × Stick drift de control $40 c/u ($80)");
    expect(addOnsShort(picked)).toBe("liquid metal + 2 controllers");
  });

  it("on the calendar event, the owner's email and the customer's email", () => {
    const booking = {
      bookingId: "WFC-ABCDEF",
      service: "hdmi",
      serviceLabel: "HDMI port repair",
      device: "PS5",
      name: "Carlos Test",
      phone: "+13465550123",
      address: "200 Elm St, Houston, TX 77007",
      language: "en",
      leadSource: "direct",
      addOns: picked,
      start: new Date("2026-12-05T21:00:00Z"),
      end: new Date("2026-12-05T22:00:00Z")
    };
    const config = { businessPhone: "+13466674364", emailSubjectPrefix: "", ownerName: "Kevin", appUrl: "https://app.example.com", eventColorId: "9" };
    const event = calendarEventFor({ details: booking, area: { a: booking.address }, start: booking.start, end: booking.end, bookingId: booking.bookingId, config });
    expect(event.summary).toBe("HDMI port repair + liquid metal + 2 controllers - Carlos Test");
    expect(event.description).toContain("Added on the booking page: Liquid metal $30, 2 × Controller stick drift $40 each ($80)");

    const owner = ownerEmail(booking, config);
    expect(owner.subject).toMatch(/ - HDMI port repair \+ liquid metal \+ 2 controllers$/);
    expect(owner.text).toContain("Added on the booking page: Liquid metal $30");
    expect(owner.html).toContain("Extras total: $110 + tax");

    const customer = customerEmail(booking, config);
    expect(customer.text).toContain("Service: HDMI port repair\nAdded: Liquid metal $30, 2 × Controller stick drift $40 each ($80) + tax\nDevice: PS5");
    expect(customerEmail({ ...booking, language: "es" }, config).text).toContain("Extras: Metal líquido $30, 2 × Stick drift de control $40 c/u ($80) + impuestos\nEquipo: PS5");
    expect(customer.html).toContain("Liquid metal $30");
  });

  it("nothing extra when there are no extras", () => {
    const event = calendarEventFor({
      details: { serviceLabel: "HDMI port repair", name: "Ana", phone: "+13465550111", device: "PS5", addOns: [] },
      area: { a: "x" },
      start: new Date(),
      end: new Date(),
      bookingId: "WFC-XYZXYZ",
      config: {}
    });
    expect(event.summary).toBe("HDMI port repair - Ana");
    expect(event.description).not.toContain("Added");
  });
});
