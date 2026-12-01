// The service area by ZIP code: service-zips.json is the owner's list of the
// ZIP codes we serve ("in") and the ones we know we don't ("out"). Only "in"
// ZIP codes can book; "out" (and any ZIP on neither list) gets the "not
// serving this area" answer, and the logs say which it was. To change the
// area, replace the file and deploy.
import { readFileSync } from "node:fs";

const zipMap = (entries) =>
  new Map(
    (Array.isArray(entries) ? entries : [])
      .filter((entry) => /^\d{5}$/.test(String(entry?.zip ?? "")))
      .map((entry) => [String(entry.zip), String(entry.city || "")])
  );

export function parseServiceZips(data) {
  return { in: zipMap(data?.in), out: zipMap(data?.out) };
}

export const SERVICE_ZIPS = parseServiceZips(JSON.parse(readFileSync(new URL("./service-zips.json", import.meta.url), "utf8")));

// null when there is no ZIP list (the drive-time rule decides instead);
// otherwise { served, zip, listed: "in" | "out" | "none" }.
export function zipVerdict(zip, zips = SERVICE_ZIPS) {
  if (zips.in.size === 0) return null;
  const code = String(zip ?? "").trim().slice(0, 5);
  if (zips.in.has(code)) return { served: true, zip: code, listed: "in" };
  return { served: false, zip: code, listed: zips.out.has(code) ? "out" : "none" };
}
