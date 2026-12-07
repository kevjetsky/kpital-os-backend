// The box we tell USPS about. Weight is generous on purpose: a heavier box than declared is billed
// extra afterwards, a lighter one is not. About 1 lb per packed controller plus the box.
export function parcelFor(quantity) {
  const count = Math.max(1, Math.floor(Number(quantity) || 1));
  const [length, width, height] =
    count <= 2 ? [10, 8, 5] : count <= 4 ? [12, 10, 6] : count <= 8 ? [14, 12, 8] : [18, 14, 10];
  return { length, width, height, distanceUnit: "in", weightLb: Math.min(0.5 + count, 70), massUnit: "lb" };
}

export function boxSizeText(parcel) {
  return `${parcel.length} x ${parcel.width} x ${parcel.height} in`;
}

export function toCents(amount) {
  const value = Number(amount);
  return Number.isFinite(value) ? Math.round(value * 100) : 0;
}
