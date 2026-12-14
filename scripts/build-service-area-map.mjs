// Builds src/booking/service-area-map.json: the outline of the ZIP codes we
// serve (the "in" list of src/booking/service-zips.json), shown on the booking
// page's "we aren't serving this area" screen. Run it after changing the ZIP
// list, then commit the file (a test fails while the two disagree):
//
//   node scripts/build-service-area-map.mjs
//
// ZIP code shapes: US Census Bureau TIGERweb, 2020 Census ZIP Code Tabulation
// Areas (public domain). Needs no key.
import { readFileSync, writeFileSync } from "node:fs";
import { boundsOf, dissolve, squareKm } from "../src/booking/areaOutline.js";

const LAYER = "https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/PUMA_TAD_TAZ_UGA_ZCTA/MapServer/1/query";
const zipsFile = new URL("../src/booking/service-zips.json", import.meta.url);
const outFile = new URL("../src/booking/service-area-map.json", import.meta.url);

const zips = [...new Set(JSON.parse(readFileSync(zipsFile, "utf8")).in.map((entry) => String(entry.zip)))].sort();
const shapes = [];
for (let i = 0; i < zips.length; i += 25) {
  const chunk = zips.slice(i, i + 25);
  const query = new URLSearchParams({
    where: `ZCTA5 IN (${chunk.map((zip) => `'${zip}'`).join(",")})`,
    outFields: "ZCTA5",
    outSR: "4326",
    returnGeometry: "true",
    f: "geojson"
  });
  const response = await fetch(`${LAYER}?${query}`);
  if (!response.ok) throw new Error(`TIGERweb answered ${response.status}`);
  shapes.push(...(await response.json()).features);
}
const found = new Set(shapes.map((shape) => shape.properties.ZCTA5));
const missing = zips.filter((zip) => !found.has(zip));
if (missing.length) throw new Error(`No Census shape for ${missing.join(", ")}`);

const outline = dissolve(shapes.map((shape) => shape.geometry));
const map = {
  about: "Outline of the ZIP codes in service-zips.json \"in\", for the booking page map. Rebuild with scripts/build-service-area-map.mjs.",
  source: "US Census Bureau TIGERweb, 2020 ZIP Code Tabulation Areas",
  zips,
  bounds: boundsOf(outline),
  outline
};
writeFileSync(outFile, `${JSON.stringify(map)}\n`);
const points = outline.coordinates.flat().reduce((total, ring) => total + ring.length, 0);
const km2 = outline.coordinates.reduce((total, polygon) => total + squareKm(polygon[0]), 0);
console.log(`${zips.length} ZIP codes -> ${outline.coordinates.length} piece(s), ${points} points, about ${Math.round(km2)} km², ${JSON.stringify(map).length} bytes`);
