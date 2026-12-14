// The outline of the service area, for the map on the booking page's "we
// aren't serving this area" screen (built by scripts/build-service-area-map.mjs).
//
// The Census Bureau's ZIP code shapes share their borders point for point, so
// a border drawn by two neighbouring ZIP codes cancels out and what is left is
// the outline of the whole area: one ring around it, plus rings for any holes.
// The outline is then thinned so it loads quickly on a phone.

const KM_PER_DEGREE = 111.32;

const polygonsOf = (geometry) =>
  geometry?.type === "MultiPolygon" ? geometry.coordinates : geometry?.type === "Polygon" ? [geometry.coordinates] : [];

// Signed area in square degrees: positive when the ring runs counter-clockwise.
function signedArea(ring) {
  let sum = 0;
  for (let i = 0; i < ring.length - 1; i += 1) sum += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
  return sum / 2;
}

export function squareKm(ring) {
  const lat = ring.reduce((total, point) => total + point[1], 0) / ring.length;
  return Math.abs(signedArea(ring)) * KM_PER_DEGREE * KM_PER_DEGREE * Math.cos((lat * Math.PI) / 180);
}

const key = (point) => `${point[0]},${point[1]}`;

// Outer rings counter-clockwise, holes clockwise: a shared border then runs
// one way in one shape and the other way in its neighbour.
const oriented = (ring, counterClockwise) => ((signedArea(ring) > 0) === counterClockwise ? ring : [...ring].reverse());

function insideRing([x, y], ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// The borders no two shapes share, joined into closed rings.
function outlineRings(geometries) {
  const edges = new Map();
  for (const geometry of geometries) {
    for (const polygon of polygonsOf(geometry)) {
      polygon.forEach((ring, index) => {
        const points = oriented(ring, index === 0);
        for (let i = 0; i < points.length - 1; i += 1) {
          const [a, b] = [points[i], points[i + 1]];
          if (key(a) === key(b)) continue;
          const reverse = `${key(b)}|${key(a)}`;
          if (edges.has(reverse)) edges.delete(reverse);
          else edges.set(`${key(a)}|${key(b)}`, [a, b]);
        }
      });
    }
  }
  const next = new Map();
  for (const [a, b] of edges.values()) {
    if (!next.has(key(a))) next.set(key(a), { point: a, to: [] });
    next.get(key(a)).to.push(b);
  }
  const rings = [];
  for (const [start, { point }] of next) {
    while (next.get(start).to.length) {
      const ring = [point];
      let at = start;
      do {
        const to = next.get(at).to.pop();
        ring.push(to);
        at = key(to);
      } while (at !== start && next.get(at)?.to.length);
      if (at === start && ring.length >= 4) rings.push(ring);
    }
  }
  return rings;
}

// Douglas-Peucker: drops points closer than `tolerance` (degrees) to the line
// through their neighbours. A ring keeps its first point and at least a triangle.
function thin(ring, tolerance) {
  const keep = new Array(ring.length).fill(false);
  keep[0] = keep[ring.length - 1] = true;
  const stack = [[0, ring.length - 1]];
  while (stack.length) {
    const [first, last] = stack.pop();
    const [ax, ay] = ring[first];
    const [bx, by] = ring[last];
    const length = Math.hypot(bx - ax, by - ay);
    let farthest = -1;
    let distance = 0;
    for (let i = first + 1; i < last; i += 1) {
      const [px, py] = ring[i];
      const d = length === 0 ? Math.hypot(px - ax, py - ay) : Math.abs((bx - ax) * (ay - py) - (ax - px) * (by - ay)) / length;
      if (d > distance) [farthest, distance] = [i, d];
    }
    if (farthest !== -1 && (distance > tolerance || (first === 0 && last === ring.length - 1))) {
      keep[farthest] = true;
      stack.push([first, farthest], [farthest, last]);
    }
  }
  const thinned = ring.filter((_, index) => keep[index]);
  return thinned.length >= 4 ? thinned : ring;
}

const rounded = (ring, digits) => {
  const scale = 10 ** digits;
  const points = ring.map(([x, y]) => [Math.round(x * scale) / scale, Math.round(y * scale) / scale]);
  return points.filter((point, index) => index === 0 || key(point) !== key(points[index - 1]));
};

/**
 * One MultiPolygon outlining all the shapes given, thinned. Pieces smaller
 * than `minKm2` (slivers, specks of land) and holes smaller than `minHoleKm2`
 * (gaps between ZIP codes, small lakes) are left out.
 */
export function dissolve(geometries, { tolerance = 0.002, minKm2 = 1, minHoleKm2 = 5, digits = 4 } = {}) {
  const rings = outlineRings(geometries);
  const outers = rings.filter((ring) => signedArea(ring) > 0 && squareKm(ring) >= minKm2).map((ring) => [ring]);
  for (const hole of rings.filter((ring) => signedArea(ring) < 0 && squareKm(ring) >= minHoleKm2)) {
    const around = outers.find(([outer]) => insideRing(hole[0], outer));
    if (around) around.push(hole);
  }
  return {
    type: "MultiPolygon",
    coordinates: outers.map((polygon) => polygon.map((ring) => rounded(thin(ring, tolerance), digits)).filter((ring) => ring.length >= 4))
  };
}

// [[south, west], [north, east]], the order Leaflet takes.
export function boundsOf(geometry) {
  const points = polygonsOf(geometry).flatMap((polygon) => polygon[0]);
  const lngs = points.map((point) => point[0]);
  const lats = points.map((point) => point[1]);
  return [
    [Math.min(...lats), Math.min(...lngs)],
    [Math.max(...lats), Math.max(...lngs)]
  ];
}
