// Speed limit where the car is: map tiles (~1 × 1 km) of OpenStreetMap roads
// from the voice Worker, and matching of GPS positions to the nearest road.
// The Worker is only told which tile is needed, never the exact position.

export const TILE_LAT = 0.01;
export const TILE_LON = 0.02;
const EDGE_M = 250;        // also load the neighbouring tile this close to its edge
const RETRY_MS = 30000;    // after a failed tile
const STABLE_FIXES = 3;    // a new limit must be seen this many times in a row

export function tileOf(lat, lon) {
  return { i: Math.floor(lat / TILE_LAT), j: Math.floor(lon / TILE_LON) };
}
const key = t => `${t.i}_${t.j}`;

/** Bearing in degrees (0 = north) from point a to b, in a local flat approximation. */
function bearing(lat1, lon1, lat2, lon2) {
  const dy = lat2 - lat1, dx = (lon2 - lon1) * Math.cos(lat1 * Math.PI / 180);
  return (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360;
}
const angle = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };

/**
 * Nearest road segment to (lat, lon) among the given compact ways, with the
 * limit for the direction of travel. Pure, for tests.
 * Returns {limit, dist (m), way} or null when no road is near enough.
 */
export function matchLimit(ways, lat, lon, heading = null, maxDist = 25) {
  const ky = 111320, kx = ky * Math.cos(lat * Math.PI / 180);
  let best = null;
  for (const w of ways) {
    const g = w.g;
    for (let k = 0; k + 3 < g.length; k += 2) {
      const ax = (g[k + 1] - lon) * kx, ay = (g[k] - lat) * ky;
      const bx = (g[k + 3] - lon) * kx, by = (g[k + 2] - lat) * ky;
      const dx = bx - ax, dy = by - ay;
      const len2 = dx * dx + dy * dy;
      const u = len2 > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
      const px = ax + u * dx, py = ay + u * dy;
      let d = Math.hypot(px, py);
      if (d > maxDist) continue;
      let forward = true;
      if (heading != null) {
        const segB = bearing(g[k], g[k + 1], g[k + 2], g[k + 3]);
        const diff = angle(segB, heading);
        forward = diff <= 90;
        // A road at right angles to the travel direction is a crossing street
        const across = Math.min(diff, 180 - diff);
        d += across > 50 ? 30 : across * 0.15;
        if (w.o && !forward) d += 15;   // against a one-way street: unlikely
      }
      if (!best || d < best.score) best = { score: d, dist: Math.hypot(px, py), way: w, forward };
    }
  }
  if (!best || best.score > maxDist + 10) return null;
  const limit = best.forward ? best.way.f : best.way.b;
  return { limit: limit ?? null, dist: Math.round(best.dist), way: best.way };
}

export class LimitMap {
  /** url = the Worker; fetchImpl for tests. */
  constructor({ url, fetchImpl = (...a) => fetch(...a) } = {}) {
    this.url = (url || '').replace(/\/$/, '');
    this.enabled = !!this.url;
    this.fetch = fetchImpl;
    this.tiles = new Map();     // key → {ways} | {failedAt} | {loading: Promise}
    this.current = null;        // limit shown now (km/h) or null
    this.candidate = null;
    this.candidateN = 0;
  }

  /** Make sure the tile under the car, and a neighbour near an edge, are loaded. */
  ensure(lat, lon) {
    if (!this.enabled) return;
    const t = tileOf(lat, lon);
    const need = [t];
    const fy = (lat / TILE_LAT - t.i) * TILE_LAT * 111320;
    const fx = (lon / TILE_LON - t.j) * TILE_LON * 111320 * Math.cos(lat * Math.PI / 180);
    const h = TILE_LAT * 111320, w = TILE_LON * 111320 * Math.cos(lat * Math.PI / 180);
    if (fy < EDGE_M) need.push({ i: t.i - 1, j: t.j });
    if (h - fy < EDGE_M) need.push({ i: t.i + 1, j: t.j });
    if (fx < EDGE_M) need.push({ i: t.i, j: t.j - 1 });
    if (w - fx < EDGE_M) need.push({ i: t.i, j: t.j + 1 });
    for (const n of need) this.load(n);
  }

  load(t) {
    const k = key(t);
    const have = this.tiles.get(k);
    if (have && (have.ways || have.loading || Date.now() - have.failedAt < RETRY_MS)) return have.loading;
    const loading = this.fetch(`${this.url}/limits?tile=${k}`)
      .then(r => { if (!r.ok) throw new Error(`limits ${r.status}`); return r.json(); })
      .then(d => { this.tiles.set(k, { ways: Array.isArray(d.ways) ? d.ways : [] }); })
      .catch(() => { this.tiles.set(k, { failedAt: Date.now() }); });
    this.tiles.set(k, { loading });
    return loading;
  }

  /** All roads loaded around a position (its tile and the eight neighbours). */
  waysNear(lat, lon) {
    const t = tileOf(lat, lon);
    const out = [];
    for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) {
      const tile = this.tiles.get(key({ i: t.i + di, j: t.j + dj }));
      if (tile?.ways) out.push(...tile.ways);
    }
    return out;
  }

  /**
   * The limit for a GPS fix ({lat, lon, heading, accuracy}), steadied so a
   * junction or a GPS jump does not flick it back and forth. null = unknown.
   */
  update(o) {
    if (!this.enabled || o.lat == null) return null;
    this.ensure(o.lat, o.lon);
    const maxDist = Math.min(40, 15 + (o.accuracy || 10));
    const m = matchLimit(this.waysNear(o.lat, o.lon), o.lat, o.lon, o.heading, maxDist);
    const lim = m ? m.limit : null;
    if (lim === this.current) { this.candidate = null; this.candidateN = 0; return this.current; }
    if (lim === this.candidate) this.candidateN++;
    else { this.candidate = lim; this.candidateN = 1; }
    if (this.candidateN >= STABLE_FIXES || this.current == null) {
      this.current = lim;
      this.candidate = null;
      this.candidateN = 0;
    }
    return this.current;
  }
}
