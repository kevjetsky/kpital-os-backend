// The service-area outline for the booking page map (booking/areaOutline.js).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { boundsOf, dissolve } from "../booking/areaOutline.js";

// A 0.1° square with its lower-left corner at (x, y), with a point midway on
// each side, the way neighbouring ZIP code shapes share their border points.
// (Rounded, so neighbours share the very same numbers, as the Census shapes do.)
const square = (x, y, size = 0.1) => {
  const h = size / 2;
  const ring = [[x, y], [x + h, y], [x + size, y], [x + size, y + h], [x + size, y + size], [x + h, y + size], [x, y + size], [x, y + h], [x, y]];
  return { type: "Polygon", coordinates: [ring.map(([px, py]) => [Math.round(px * 1e6) / 1e6, Math.round(py * 1e6) / 1e6])] };
};
const round = (ring) => ring.map(([x, y]) => [Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000]);

describe("dissolve", () => {
  it("drops the border two shapes share, whichever way each ring runs", () => {
    const left = square(-95.5, 29.7);
    const right = square(-95.4, 29.7);
    right.coordinates[0].reverse();
    const outline = dissolve([left, right]);
    expect(outline.type).toBe("MultiPolygon");
    expect(outline.coordinates).toHaveLength(1);
    const [ring] = outline.coordinates[0];
    // One rectangle: the shared side and the points along straight sides are gone.
    expect(ring).toHaveLength(5);
    expect(new Set(round(ring).map(String))).toEqual(new Set(["-95.5,29.7", "-95.3,29.7", "-95.3,29.8", "-95.5,29.8"]));
    expect(boundsOf(outline)).toEqual([
      [29.7, -95.5],
      [29.8, -95.3]
    ]);
  });

  it("keeps a large gap in the middle as a hole, and leaves out small gaps and specks", () => {
    const ring = [];
    for (let i = 0; i < 3; i += 1) for (let j = 0; j < 3; j += 1) if (i !== 1 || j !== 1) ring.push(square(-95.6 + i * 0.1, 29.6 + j * 0.1));
    // The middle gap is 0.1° square, about 107 km² at this latitude.
    expect(dissolve(ring).coordinates[0]).toHaveLength(2);
    expect(dissolve(ring, { minHoleKm2: 200 }).coordinates[0]).toHaveLength(1);
    // A separate speck of about 0.1 km² is left out.
    expect(dissolve([...ring, square(-90, 30, 0.003)]).coordinates).toHaveLength(1);
  });
});

describe("the committed service-area map", () => {
  it("outlines exactly the ZIP codes the booking page serves (rebuild it after changing the list)", () => {
    const read = (name) => JSON.parse(readFileSync(new URL(`../booking/${name}`, import.meta.url), "utf8"));
    const served = [...new Set(read("service-zips.json").in.map((entry) => String(entry.zip)))].sort();
    const map = read("service-area-map.json");
    expect(map.zips).toEqual(served);
    expect(map.outline.coordinates.length).toBeGreaterThan(0);
  });
});
