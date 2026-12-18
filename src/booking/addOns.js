// Extras a customer can add to their visit while booking online ("While we're
// there" on the website), at a lower price than booking them on their own.
// The price saved on a booking always comes from this list, never from the page.
// The website shows the same list (we-fix-consoles lib/booking/addOns.js): keep
// the prices in step.
//
//  - liquid_metal: fresh liquid metal while the PS5 is open for its HDMI port
//    ($30 on top, usually $99.99 on its own).
//  - controller_drift: a controller's stick drift fixed on the same visit
//    ($40 each, usually $45), with any console repair.
import { DEVICES } from "./catalog.js";

const CONSOLE_REPAIRS = ["hdmi", "hdmi_liquid_metal", "hdmi_deep_clean_liquid_metal", "deep_clean", "deep_clean_liquid_metal", "fan_connector", "other"];

export const ADD_ONS = {
  liquid_metal: {
    label: "Liquid metal",
    labelEs: "Metal líquido",
    price: 30,
    regularPrice: 99.99,
    services: ["hdmi"],
    devices: Object.keys(DEVICES.ps5),
    maxQty: 1
  },
  controller_drift: {
    label: "Controller stick drift",
    labelEs: "Stick drift de control",
    price: 40,
    regularPrice: 45,
    services: CONSOLE_REPAIRS,
    devices: null,
    maxQty: 4
  }
};

// The extras offered with this repair on this device, in the order shown.
export function addOnsFor(service, consoleId) {
  return Object.keys(ADD_ONS).filter((id) => {
    const addOn = ADD_ONS[id];
    return addOn.services.includes(service) && (!addOn.devices || addOn.devices.includes(consoleId));
  });
}

// The extras the customer picked, as saved on the booking. Anything not offered
// with this repair, a repeat or a bad count is left out (and logged by the
// caller): the visit still books, at the prices from this list. The confirmed
// screen shows what was saved, so the customer sees exactly what they got.
export function readAddOns(raw, service, consoleId) {
  const picked = Array.isArray(raw) ? raw.slice(0, 10) : [];
  const offered = addOnsFor(service, consoleId);
  const saved = [];
  const dropped = [];
  for (const item of picked) {
    const id = String(item?.id ?? "");
    const qty = Number(item?.qty ?? 1);
    const addOn = ADD_ONS[id];
    if (!offered.includes(id) || saved.some((one) => one.id === id) || !Number.isInteger(qty) || qty < 1 || qty > addOn.maxQty) {
      dropped.push(id.slice(0, 40));
      continue;
    }
    saved.push({ id, label: addOn.label, qty, price: addOn.price, regularPrice: addOn.regularPrice });
  }
  return { addOns: saved, dropped };
}

const money = (amount) => `$${Number.isInteger(amount) ? amount : amount.toFixed(2)}`;
const nameOf = (item, language) => (language === "es" && ADD_ONS[item.id]?.labelEs) || item.label;

// "Liquid metal $30" / "2 × Controller stick drift $40 each ($80)"
export function addOnLine(item, language = "en") {
  const name = nameOf(item, language);
  if (item.qty > 1) return `${item.qty} × ${name} ${money(item.price)} ${language === "es" ? "c/u" : "each"} (${money(item.price * item.qty)})`;
  return `${name} ${money(item.price)}`;
}

// All the extras on one line, or "" when there are none.
export const addOnsText = (addOns, language = "en") => (addOns || []).map((item) => addOnLine(item, language)).join(", ");

// For the calendar title: "liquid metal", "2 controllers".
export function addOnsShort(addOns) {
  return (addOns || [])
    .map((item) => (item.id === "controller_drift" ? `${item.qty} controller${item.qty > 1 ? "s" : ""}` : item.label.toLowerCase()))
    .join(" + ");
}

export const addOnsTotal = (addOns) => (addOns || []).reduce((sum, item) => sum + item.price * item.qty, 0);
