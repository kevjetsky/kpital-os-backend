// The confirmation text message (logged until sent.dm is wired).
import { serviceName } from "../catalog.js";
import { prettyPhone, whenLabel, windowLabel } from "./format.js";

export function customerSms(booking, config) {
  const win = windowLabel(booking.start, booking.end);
  const day = whenLabel(booking.start, booking.language).split(",")[0];
  return booking.language === "es"
    ? `We-Fix-Consoles: su cita está confirmada para ${day}, llegando entre ${win.start} y ${win.end}. Servicio: ${serviceName(booking)}. ¿Preguntas? Escríbanos al ${prettyPhone(config.businessPhone)}. Responda STOP para no recibir mensajes.`
    : `We-Fix-Consoles: you're booked for ${day}, arriving between ${win.start} and ${win.end}. Service: ${booking.serviceLabel}. Questions? Text ${prettyPhone(config.businessPhone)}. Reply STOP to opt out.`;
}
