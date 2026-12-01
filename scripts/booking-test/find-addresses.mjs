// Finds real street addresses in every ZIP code of the owner's list (in and
// out) from the Census TIGER address-range files (street name, house number
// range and ZIP code for each side of every street), then confirms each one
// with the Census geocoder, the same lookup the booking page uses.
//   node find-addresses-tiger.mjs <service-zips.json> <dir with *_addrfeat.dbf> <out.json>
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [zipsPath, dbfDir, outPath] = process.argv.slice(2);
const list = JSON.parse(readFileSync(zipsPath, "utf8"));
const wanted = new Map([...list.in.map((e) => [e.zip, { ...e, listed: "in" }]), ...list.out.map((e) => [e.zip, { ...e, listed: "out" }])]);

function* readDbf(path) {
  const buf = readFileSync(path);
  const count = buf.readUInt32LE(4);
  const headerLength = buf.readUInt16LE(8);
  const recordLength = buf.readUInt16LE(10);
  const fields = [];
  for (let at = 32; buf[at] !== 0x0d; at += 32) {
    fields.push({ name: buf.toString("latin1", at, at + 11).replace(/\0.*$/, ""), length: buf[at + 16] });
  }
  for (let i = 0; i < count; i++) {
    const start = headerLength + i * recordLength;
    if (buf[start] === 0x2a) continue; // deleted
    let at = start + 1;
    const row = {};
    for (const f of fields) {
      row[f.name] = buf.toString("latin1", at, at + f.length).trim();
      at += f.length;
    }
    yield row;
  }
}

// Every street side in a wanted ZIP with a plain numeric range.
const byZip = new Map();
for (const file of readdirSync(dbfDir).filter((f) => f.endsWith("_addrfeat.dbf"))) {
  for (const row of readDbf(join(dbfDir, file))) {
    for (const side of ["L", "R"]) {
      const zip = row[`ZIP${side}`];
      if (!wanted.has(zip)) continue;
      const from = row[`${side}FROMHN`];
      const to = row[`${side}TOHN`];
      if (!/^\d+$/.test(from) || !/^\d+$/.test(to) || !row.FULLNAME) continue;
      if (!byZip.has(zip)) byZip.set(zip, []);
      byZip.get(zip).push({ street: row.FULLNAME, from: Number(from), to: Number(to), local: row.ROAD_MTFCC === "S1400" });
    }
  }
}

// A house number in the middle of the range, on the same odd/even side.
const middle = ({ from, to }) => {
  const lo = Math.min(from, to);
  const hi = Math.max(from, to);
  let n = Math.round((lo + hi) / 2);
  if (n % 2 !== lo % 2) n += n + 1 <= hi ? 1 : -1;
  return n;
};

async function census(address) {
  const params = new URLSearchParams({ address, benchmark: "Public_AR_Current", format: "json" });
  for (let i = 0; i < 3; i++) {
    try {
      const res = await fetch(`https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?${params}`, { signal: AbortSignal.timeout(20000) });
      if (!res.ok) throw new Error(String(res.status));
      const m = (await res.json())?.result?.addressMatches?.[0];
      return m ? { matched: m.matchedAddress, zip: m.addressComponents?.zip || "" } : null;
    } catch {
      await new Promise((r) => setTimeout(r, 2000 * (i + 1)));
    }
  }
  return null;
}

const results = {};
const queue = [...wanted.values()];
let done = 0;
async function worker() {
  while (queue.length) {
    const entry = queue.shift();
    const sides = (byZip.get(entry.zip) || [])
      .filter((s) => Math.abs(s.to - s.from) >= 4 && !/^(I-|US Hwy|State Hwy|Interstate|FM |Hwy )/i.test(s.street))
      .sort((a, b) => Number(b.local) - Number(a.local));
    const seen = new Set();
    const picks = [];
    // Different streets, spread through the list.
    for (let i = 0; i < sides.length && picks.length < 5; i += Math.max(1, Math.floor(sides.length / 7))) {
      if (!seen.has(sides[i].street)) { seen.add(sides[i].street); picks.push(sides[i]); }
    }
    let found = null;
    let tried = 0;
    for (const side of picks) {
      const address = `${middle(side)} ${side.street}, ${entry.city}, TX ${entry.zip}`;
      tried++;
      const hit = await census(address);
      if (hit && hit.zip === entry.zip) { found = { address, writtenZip: entry.zip, census: hit }; break; }
      if (hit) found ||= { address, writtenZip: entry.zip, census: hit };
    }
    results[entry.zip] = { ...entry, ...(found || { address: null, why: sides.length ? `no Census match in ${tried} tries` : "no streets in the Census file" }), tried };
    done++;
    console.log(`${done}/${wanted.size} ${entry.zip} ${entry.listed} ${found ? `${found.address} -> ${found.census.zip}` : `NO ADDRESS (${results[entry.zip].why})`}`);
  }
}
await Promise.all([worker(), worker(), worker(), worker()]);
writeFileSync(outPath, JSON.stringify(results, null, 1));
const all = Object.values(results);
console.log(`done: ${all.filter((r) => r.address).length}/${all.length} with an address; ${all.filter((r) => r.address && r.census.zip !== r.zip).length} put in a different ZIP by the lookup`);
