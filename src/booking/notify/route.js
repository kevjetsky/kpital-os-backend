// The drives around a booked visit, for the owner's emails: from the job
// before it (or from home) and on to the job after it (or home), as worked out
// in heavy traffic when the customer booked. A drive at or past the far-drive
// mark is marked long, so a stretched day is seen before it is driven.

/** [{ label, minutes, note, long }] from booking.route; [] when there is none. */
export function routeLines(route) {
  if (!route || !Number.isFinite(route.driveInMin)) return [];
  const where = (place) => (place ? ` (${place})` : "");
  const lines = [
    route.fromJobAt
      ? { label: `From your ${route.fromJobAt} job${where(route.fromPlace)}`, minutes: route.driveInMin, note: "" }
      : { label: "From home", minutes: route.driveInMin, note: route.leaveHomeBy ? `leave by ${route.leaveHomeBy}` : "" }
  ];
  if (route.toJobAt && Number.isFinite(route.driveOutMin)) {
    lines.push({ label: `On to your ${route.toJobAt} job${where(route.toPlace)}`, minutes: route.driveOutMin, note: "" });
  } else if (Number.isFinite(route.driveHomeMin)) {
    lines.push({ label: "Then home", minutes: route.driveHomeMin, note: route.homeAt ? `home around ${route.homeAt}` : "" });
  }
  const longMin = Number(route.longMin) > 0 ? Number(route.longMin) : 45;
  return lines.map((line) => ({ ...line, long: line.minutes >= longMin }));
}

// "From your 3:00 PM job (Houston 77086): about 47 min (long drive)"
export function routeText(route) {
  return routeLines(route).map(
    (line) => `${line.label}: about ${line.minutes} min${line.note ? `, ${line.note}` : ""}${line.long ? " (long drive)" : ""}`
  );
}
