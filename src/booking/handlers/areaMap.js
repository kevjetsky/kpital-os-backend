// GET /area-map: the outline of the service area (service-area-map.json, built
// from the ZIP code list by scripts/build-service-area-map.mjs), for the map
// on the booking page's "we aren't serving this area" screen.
import { readFileSync } from "node:fs";

const MAP = JSON.parse(readFileSync(new URL("../service-area-map.json", import.meta.url), "utf8"));
const BODY = { bounds: MAP.bounds, outline: MAP.outline };

export async function areaMap(req, res) {
  res.set("Cache-Control", "public, max-age=3600");
  res.json(BODY);
}
