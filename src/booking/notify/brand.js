// The website's look (we-fix-consoles globals.css), for the customer email.
export const BRAND = {
  site: "https://we-fix-consoles.com",
  logo: "https://we-fix-consoles.com/apple-touch-icon.png",
  primary: "#135bec",
  text: "#0d121b",
  muted: "#4c669a",
  page: "#f6f6f8",
  card: "#f8fafc",
  line: "#e2e8f0",
  font: "'Fredoka','Trebuchet MS',Arial,sans-serif"
};

export const EMAIL_WORDS = {
  en: {
    preheader: (when, address) => `${when} at ${address}`,
    title: "You're booked!",
    sub: "See you soon. Here are your details:",
    when: "When",
    where: "Where",
    what: "What",
    booking: "Booking",
    window: (start, end) => `${start} to ${end}`,
    addToCalendar: "Add to calendar",
    googleCalendar: "Google Calendar",
    ics: "Apple or Outlook? Open the attached we-fix-consoles.ics file.",
    questions: "Questions or changes? Text us:",
    textUs: (phone) => `Text ${phone}`,
    textBody: (id) => `Hi! About my booking ${id}: `,
    cancelLine: "Can't make it? Cancel your visit here:",
    cancelButton: "Cancel my visit",
    changeLine: "Need another time?",
    changeButton: "Change my time",
    movedTitle: "Your visit was moved",
    movedSub: "Here's your new time:",
    manageLine: "Need another time, or can't make it?",
    badges: "40-day warranty · No fix, no fee · At your door"
  },
  es: {
    preheader: (when, address) => `${when} en ${address}`,
    title: "¡Cita confirmada!",
    sub: "Nos vemos pronto. Estos son sus datos:",
    when: "Cuándo",
    where: "Dónde",
    what: "Qué",
    booking: "Reserva",
    window: (start, end) => `${start} a ${end}`,
    addToCalendar: "Agregar al calendario",
    googleCalendar: "Google Calendar",
    ics: "¿Apple u Outlook? Abra el archivo adjunto we-fix-consoles.ics.",
    questions: "¿Preguntas o cambios? Escríbanos:",
    textUs: (phone) => `Mensaje al ${phone}`,
    textBody: (id) => `¡Hola! Sobre mi cita ${id}: `,
    cancelLine: "¿Ya no puede? Cancele su cita aquí:",
    cancelButton: "Cancelar mi cita",
    changeLine: "¿Necesita otro horario?",
    changeButton: "Cambiar mi horario",
    movedTitle: "Su cita cambió de horario",
    movedSub: "Este es su nuevo horario:",
    manageLine: "¿Necesita otro horario o ya no puede?",
    badges: "Garantía de 40 días · Sin reparación, no se cobra · En su puerta"
  }
};
