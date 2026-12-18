// What a customer can book online, and which devices each service is for.
// Liquid metal is PS5 only and stick drift is controllers only; "other" needs a
// description. The website shows the same list (we-fix-consoles BookingFlow).

export const DEVICES = {
  console: {
    ps5: "PS5",
    ps5_slim: "PS5 Slim",
    ps5_pro: "PS5 Pro",
    xbox_series_x: "Xbox Series X",
    xbox_series_s: "Xbox Series S",
    ps4: "PS4",
    xbox_one: "Xbox One",
    other: "Other"
  },
  ps5: { ps5: "PS5", ps5_slim: "PS5 Slim", ps5_pro: "PS5 Pro" },
  controller: { dualsense: "PS5 controller", dualshock4: "PS4 controller", xbox_controller: "Xbox controller", other_controller: "Other controller" }
};

// labelEs: the name a Spanish-speaking customer sees in their confirmation.
export const SERVICES = {
  hdmi: { label: "HDMI port repair", labelEs: "Reparación de puerto HDMI", devices: "console" },
  hdmi_liquid_metal: { label: "HDMI port repair + liquid metal", labelEs: "Reparación de puerto HDMI + metal líquido", devices: "ps5" },
  // The top package on the website's HDMI choices (PS5 only).
  hdmi_deep_clean_liquid_metal: {
    label: "HDMI port repair + full deep clean + liquid metal",
    labelEs: "Reparación de puerto HDMI + limpieza profunda completa + metal líquido",
    devices: "ps5"
  },
  deep_clean: { label: "Full deep clean", labelEs: "Limpieza profunda completa", devices: "console" },
  deep_clean_liquid_metal: { label: "Full deep clean + liquid metal", labelEs: "Limpieza profunda completa + metal líquido", devices: "ps5" },
  stick_drift: { label: "Stick drift repair", labelEs: "Reparación de joystick que se mueve solo (stick drift)", devices: "controller" },
  fan_connector: { label: "Fan connector repair", labelEs: "Reparación del conector del ventilador", devices: "console" },
  other: { label: "Other", labelEs: "Diagnóstico", devices: "console", describe: true }
};

// Device names that change in Spanish (the rest are product names).
const DEVICES_ES = { other: "Otra", dualsense: "Control de PS5", dualshock4: "Control de PS4", xbox_controller: "Control de Xbox", other_controller: "Otro control" };

// A booking stores the English names; these give the customer's own.
export function serviceName(booking) {
  const service = SERVICES[booking.service];
  return booking.language === "es" && service?.labelEs ? service.labelEs : booking.serviceLabel;
}

export function deviceName(booking) {
  if (booking.language !== "es") return booking.device;
  const group = DEVICES[SERVICES[booking.service]?.devices] || {};
  const id = Object.keys(group).find((key) => group[key] === booking.device);
  return (id && DEVICES_ES[id]) || booking.device;
}
