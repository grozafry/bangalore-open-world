#!/usr/bin/env node
// OSM snapshot -> normalized, projected, cell-partitioned runtime world data.
// Input:  data/source/osm/<snapshot>.json (+ .meta.json), data/curated/locations/location_registry.yaml (optional)
// Output: data/generated/world/{manifest,roads,graph}.json and cells/<cx>_<cz>.json
// Deterministic: same inputs -> byte-identical outputs (generatedAt comes from the snapshot meta).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SNAPSHOT = process.argv[2] ?? 'data/source/osm/overpass_2026-12-05.json';
const OUT = path.join(ROOT, 'data/generated/world');
const CELL = 128;
export const ANCHOR = { lat: 12.9695, lon: 77.639 };

// Local tangent-plane projection (equirectangular about the anchor). Error < 0.1 m over this 4 km area.
const M_PER_DEG_LAT = 110574;
const M_PER_DEG_LON = 111320 * Math.cos((ANCHOR.lat * Math.PI) / 180);
export function project(lat, lon) {
  const x = (lon - ANCHOR.lon) * M_PER_DEG_LON;
  const z = -(lat - ANCHOR.lat) * M_PER_DEG_LAT;
  return [round(x), round(z)];
}
const round = (v) => Math.round(v * 100) / 100;

function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

const raw = JSON.parse(fs.readFileSync(path.join(ROOT, SNAPSHOT), 'utf8'));
const meta = JSON.parse(fs.readFileSync(path.join(ROOT, SNAPSHOT.replace(/\.json$/, '.meta.json')), 'utf8'));
const nodes = new Map();
const ways = [];
const tagged = [];
for (const e of raw.elements) {
  if (e.type === 'node') {
    if (!nodes.has(e.id) || e.tags) nodes.set(e.id, e);
    if (e.tags) tagged.push(e);
  } else if (e.type === 'way' && e.tags) ways.push(e);
}
const pt = (id) => { const n = nodes.get(id); return n ? project(n.lat, n.lon) : null; };
const osmVerification = (note) => ({ status: 'unverified', confidence: 0.5, notes: note });
const issues = [];

// ---------- Roads ----------
const KIND = {
  trunk: 'trunk', primary: 'primary', secondary: 'secondary', tertiary: 'tertiary', residential: 'residential',
  living_street: 'living_street', service: 'service', unclassified: 'unclassified',
  trunk_link: 'link', primary_link: 'link', secondary_link: 'link', tertiary_link: 'link',
  footway: 'footway', path: 'path', steps: 'steps', pedestrian: 'pedestrian',
};
const DRIVABLE = new Set(['trunk', 'primary', 'secondary', 'tertiary', 'residential', 'living_street', 'unclassified', 'link']);
// Carriageway widths (m). Named corridors use their known right-of-way minus footpaths. Estimates, not survey values.
function roadWidth(t, kind) {
  const name = t.name ?? '';
  // One side of a dual carriageway (OSM maps each direction as its own one-way line): width = its lanes only.
  if (t.oneway === 'yes' && ['trunk', 'primary', 'secondary', 'tertiary', 'link'].includes(kind)) return Math.max(2, +t.lanes || 2) * 3.6;
  if (/100 Feet|Double Road/i.test(name)) return 18;
  if (/HAL Old Airport|Inner Ring/i.test(name)) return 18;
  if (/Domlur Flyover/i.test(name) && t.bridge) return 15;
  if (/80 Feet/i.test(name)) return 14;
  if (t.lanes && !isNaN(+t.lanes)) return Math.max(6, +t.lanes * 3.3);
  return { trunk: 16, primary: 12, secondary: 10, tertiary: 8, residential: 6, living_street: 5, unclassified: 6, link: 7, service: 4, footway: 2, path: 1.6, steps: 2, pedestrian: 5 }[kind] ?? 5;
}
function footpathWidth(kind, name = '') {
  if (/100 Feet|Double Road|HAL Old Airport|80 Feet|Inner Ring/i.test(name)) return 3;
  return { trunk: 2.5, primary: 2.5, secondary: 2, tertiary: 1.8, residential: 1.2, living_street: 0, unclassified: 1, link: 0 }[kind] ?? 0;
}
const SPEED = { trunk: 50, primary: 45, secondary: 40, tertiary: 35, residential: 25, living_street: 15, unclassified: 25, link: 30 };

const roads = [];
const roadWays = [];
for (const w of ways) {
  const t = w.tags;
  const kind = KIND[t.highway];
  if (!kind) continue;
  const pts = w.nodes.map(pt).filter(Boolean);
  if (pts.length < 2) { issues.push(`road way/${w.id}: fewer than 2 resolvable nodes`); continue; }
  const layer = parseInt(t.layer ?? '0', 10) || 0;
  const bridge = t.bridge === 'yes' || t.bridge === 'viaduct';
  roads.push({
    id: `road_${w.id}`, osmId: w.id, name: t.name, kind,
    width: round(roadWidth({ ...t, bridge }, kind)), footpath: bridge ? 0 : footpathWidth(kind, t.name),
    lanes: t.lanes ? +t.lanes || 2 : kind === 'residential' ? 2 : 2,
    oneway: t.oneway === 'yes' || t.junction === 'roundabout', bridge, layer,
    ...(t.surface === 'concrete' ? { surface: 'concrete' } : {}),
    points: pts.map(([x, z]) => [x, 0, z]),
    drivable: DRIVABLE.has(kind) && t.access !== 'no',
    verification: osmVerification('OSM geometry; widths estimated by road class'),
  });
  roadWays.push(w);
}

// ---------- Flyover / elevated road heights ----------
// Everything here comes from OSM tags or is flagged as estimated in the road's verification notes.
//  - Elevated network = drivable ways with layer>=1 (bridge=yes carriageways/ramps) plus the embankment=yes approach ways.
//  - Deck height: `height` tag when mapped (none in this snapshot), otherwise DECK m per layer (ESTIMATE: ~6.5 m clearance + 1 m slab).
//  - Approach incline: way `incline=N%` when mapped (none in this snapshot), otherwise ESTIMATED_GRADE (6 %).
//  - Height of every node = min(deck height, cheapest climb from the ground along the elevated network). Ground contact points are
//    nodes where an elevated way meets a non-elevated drivable way. Breakpoints are inserted so the profile is exact when polylines are drawn.
//  - Isolated short bridges that never get above CULVERT_MAX (drain culverts, minor road bridges) stay at ground level.
const DECK = 7.5;
const ESTIMATED_GRADE = 0.06;
const CULVERT_MAX = 3;
const synth = new Map(); // synthetic node id -> [x, z]
const ptAny = (id) => synth.get(id) ?? pt(id);
const parseIncline = (v) => { const m = /^(-?\d+(?:\.\d+)?)\s*%$/.exec(v ?? ''); return m ? Math.max(0.01, Math.abs(+m[1]) / 100) : undefined; };
const inNet = (i) => roads[i].drivable && (roads[i].layer >= 1 || roadWays[i].tags.embankment === 'yes');
const netIdx = roadWays.map((_, i) => i).filter(inNet);
const nodeWays = new Map();
roadWays.forEach((w, i) => w.nodes.forEach((n) => { if (!nodeWays.has(n)) nodeWays.set(n, []); nodeWays.get(n).push(i); }));
const wayGrade = (i) => parseIncline(roadWays[i].tags.incline) ?? ESTIMATED_GRADE;
const wayHeight = (i) => {
  const h = parseFloat(roadWays[i].tags.height);
  return !isNaN(h) && h > 0 ? h : DECK * Math.max(1, roads[i].layer);
};
const nodeCap = new Map();
const nodeEdges = new Map();
const nodeIsGround = new Set();
for (const i of netIdx) {
  const w = roadWays[i];
  const ns = w.nodes.filter((n) => nodes.has(n));
  for (let k = 0; k < ns.length; k++) {
    nodeCap.set(ns[k], Math.max(nodeCap.get(ns[k]) ?? 0, wayHeight(i)));
    if ((nodeWays.get(ns[k]) ?? []).some((j) => !inNet(j) && roads[j].drivable)) nodeIsGround.add(ns[k]);
    if (k + 1 < ns.length) {
      const a = pt(ns[k]), b = pt(ns[k + 1]);
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const wgt = wayGrade(i) * L;
      for (const [u, v] of [[ns[k], ns[k + 1]], [ns[k + 1], ns[k]]]) {
        if (!nodeEdges.has(u)) nodeEdges.set(u, []);
        nodeEdges.get(u).push([v, wgt]);
      }
    }
  }
}
// Dijkstra (small graph: linear scan is fine) from every ground contact, cost = grade * length
const climb = new Map();
for (const n of nodeIsGround) climb.set(n, 0);
const open = new Set(nodeIsGround);
while (open.size) {
  let u, bu = Infinity;
  for (const n of open) if (climb.get(n) < bu) { bu = climb.get(n); u = n; }
  open.delete(u);
  for (const [v, wgt] of nodeEdges.get(u) ?? []) {
    if (bu + wgt < (climb.get(v) ?? Infinity)) { climb.set(v, bu + wgt); open.add(v); }
  }
}
const nodeY = new Map();
for (const n of nodeCap.keys()) nodeY.set(n, Math.min(nodeCap.get(n), climb.get(n) ?? 0));
// connected components of the elevated network: flatten the ones that never rise above culvert height
const comp = new Map();
const ufFind = (n) => { while (comp.get(n) !== n) { comp.set(n, comp.get(comp.get(n))); n = comp.get(n); } return n; };
for (const n of nodeCap.keys()) comp.set(n, n);
for (const i of netIdx) { const ns = roadWays[i].nodes.filter((n) => nodes.has(n)); for (let k = 1; k < ns.length; k++) comp.set(ufFind(ns[k]), ufFind(ns[0])); }
const compPeak = new Map();
for (const n of nodeCap.keys()) { const c = ufFind(n); compPeak.set(c, Math.max(compPeak.get(c) ?? 0, nodeY.get(n))); }
const flatWays = new Set();
for (const i of netIdx) { const n0 = roadWays[i].nodes.find((n) => nodes.has(n)); if (n0 && compPeak.get(ufFind(n0)) < CULVERT_MAX) flatWays.add(i); }
for (const n of nodeCap.keys()) if (compPeak.get(ufFind(n)) < CULVERT_MAX) nodeY.set(n, 0);
// insert breakpoints so the drawn polyline follows min(cap, climb from either end) exactly
let synthN = 0;
for (const i of netIdx) {
  if (flatWays.has(i)) continue;
  const w = roadWays[i];
  const G = wayGrade(i);
  const ns = w.nodes.filter((n) => nodes.has(n));
  const out = [ns[0]];
  for (let k = 0; k + 1 < ns.length; k++) {
    const a = ns[k], b = ns[k + 1];
    const pa = pt(a), pb = pt(b);
    const L = Math.hypot(pb[0] - pa[0], pb[1] - pa[1]);
    const ya = nodeY.get(a), yb = nodeY.get(b), cap = Math.max(nodeCap.get(a), nodeCap.get(b));
    const cand = [];
    if (L > 3 && G > 0) {
      cand.push((cap - ya) / G, L - (cap - yb) / G, (yb - ya + G * L) / (2 * G));
    }
    const ss = cand.filter((s) => s > 1 && s < L - 1).sort((p, q) => p - q).filter((s, j, arr) => j === 0 || s - arr[j - 1] > 1);
    for (const s of ss) {
      const id = `v${w.id}_${synthN++}`;
      const t = s / L;
      synth.set(id, [round(pa[0] + (pb[0] - pa[0]) * t), round(pa[1] + (pb[1] - pa[1]) * t)]);
      nodeY.set(id, Math.min(cap, ya + G * s, yb + G * (L - s)));
      out.push(id);
    }
    out.push(b);
  }
  w.nodes = out;
}
const tagSrc = (i) => {
  const t = roadWays[i].tags;
  const bits = [];
  bits.push(t.bridge ? `bridge=${t.bridge}` : t.embankment ? 'embankment=yes (earth approach)' : 'no bridge tag');
  if (t.layer) bits.push(`layer=${t.layer}`);
  return bits.join(', ');
};
roadWays.forEach((w, i) => {
  const r = roads[i];
  r.points = w.nodes.map((n) => { const p = ptAny(n); return p ? [p[0], r.drivable && inNet(i) ? round(nodeY.get(n) ?? 0) : 0, p[1]] : null; }).filter(Boolean);
  if (!inNet(i)) return;
  const t = w.tags;
  const peak = Math.max(...r.points.map((p) => p[1]));
  if (flatWays.has(i)) { r.verification = { status: 'unverified', confidence: 0.5, notes: `OSM geometry (${tagSrc(i)}); short bridge/culvert, kept at ground level; width estimated` }; return; }
  const hTag = !isNaN(parseFloat(t.height)), gTag = !!parseIncline(t.incline);
  r.flyover = { deckHeight: round(wayHeight(i)), deckHeightSource: hTag ? 'osm:height' : 'estimated', grade: round(wayGrade(i)), gradeSource: gTag ? 'osm:incline' : 'estimated', peak: round(peak) };
  r.verification = {
    status: 'estimated', confidence: 0.4,
    notes: `Flyover: path, direction and one-way from OSM way ${w.id} (${tagSrc(i)}); ` +
      `deck height ${r.flyover.deckHeight} m ${hTag ? 'from OSM height tag' : 'ESTIMATED (no height tag; layer-based, ~6.5 m clearance + 1 m slab)'}; ` +
      `approach grade ${(r.flyover.grade * 100).toFixed(0)}% ${gTag ? 'from OSM incline tag' : 'ESTIMATED (no incline tag)'}; ` +
      `${t.lanes ? `lanes=${t.lanes} from OSM` : 'lane count/width ESTIMATED (no lanes tag)'}`,
  };
});

// ---------- Drivable graph ----------
const gIndex = new Map();
const gNodes = [];
const gEdges = [];
const gid = (n) => {
  if (!gIndex.has(n)) { const p = ptAny(n); gIndex.set(n, gNodes.length); gNodes.push([p[0], round(nodeY.get(n) ?? 0), p[1]]); }
  return gIndex.get(n);
};
roadWays.forEach((w, i) => {
  const r = roads[i];
  if (!r.drivable) return;
  const ns = w.nodes.filter((n) => nodes.has(n) || synth.has(n));
  const fwdLanes = r.oneway ? r.lanes : Math.max(1, Math.floor(r.lanes / 2));
  const back = w.tags.oneway === '-1';
  for (let k = 0; k + 1 < ns.length; k++) {
    const a = gid(ns[k]), b = gid(ns[k + 1]);
    if (!back) gEdges.push([a, b, i, fwdLanes, SPEED[r.kind] ?? 30]);
    if (!r.oneway || back) gEdges.push([b, a, i, fwdLanes, SPEED[r.kind] ?? 30]);
  }
});

// ---------- Buildings ----------
const buildings = [];
const bIndexById = new Map();
const namedRoadSegs = [];
for (const r of roads) if (r.name && r.drivable && r.layer < 1) for (let k = 0; k + 1 < r.points.length; k++) namedRoadSegs.push([r.points[k], r.points[k + 1], r.name]);
const segGrid = new Map();
for (const s of namedRoadSegs) {
  const gx = Math.floor((s[0][0] + s[1][0]) / 2 / 64), gz = Math.floor((s[0][2] + s[1][2]) / 2 / 64);
  for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
    const k = `${gx + dx},${gz + dz}`;
    if (!segGrid.has(k)) segGrid.set(k, []);
    segGrid.get(k).push(s);
  }
}
function nearestRoadName(x, z, maxD) {
  let best, bd = maxD;
  for (const [a, b, name] of segGrid.get(`${Math.floor(x / 64)},${Math.floor(z / 64)}`) ?? []) {
    const dx = b[0] - a[0], dz = b[2] - a[2];
    const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[2]) * dz) / (dx * dx + dz * dz || 1)));
    const d = Math.hypot(x - a[0] - dx * t, z - a[2] - dz * t);
    if (d < bd) { bd = d; best = name; }
  }
  return best;
}
function signedArea(ring) {
  let s = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) s += (ring[j][0] - ring[i][0]) * (ring[j][1] + ring[i][1]);
  return s / 2;
}
const MAIN = /100 Feet|Double Road|HAL Old Airport|80 Feet|Chinmaya Mission|Inner Ring|12th Main/i;
// commercial / retail landuse areas: buildings inside them get open paved shop forecourts in the game
const shopLanduse = ways.filter((w) => w.tags.landuse === 'commercial' || w.tags.landuse === 'retail')
  .map((w) => ({ kind: w.tags.landuse, ring: w.nodes.map(pt).filter(Boolean) })).filter((l) => l.ring.length >= 4);
function ringContains(ring, x, z) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i], [xj, zj] = ring[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}
for (const w of ways) {
  const t = w.tags;
  if (!t.building || t.building === 'roof' && !t['building:levels']) continue;
  let ring = w.nodes.map(pt).filter(Boolean);
  if (ring.length < 4) { issues.push(`building way/${w.id}: too few nodes`); continue; }
  const [fx, fz] = ring[0], [lx, lz] = ring[ring.length - 1];
  if (fx !== lx || fz !== lz) { issues.push(`building way/${w.id}: ring not closed; closed automatically`); } else ring = ring.slice(0, -1);
  // Three.js convention here: x east, z south. Viewed from above (+y), CCW in (x,-z) == CW in (x,z). Normalise to area>0 in our formula.
  if (signedArea(ring) < 0) ring.reverse();
  const area = Math.abs(signedArea(ring));
  if (area < 4) { issues.push(`building way/${w.id}: area ${area.toFixed(1)} m2 too small, skipped`); continue; }
  const cx = ring.reduce((s, p) => s + p[0], 0) / ring.length, cz = ring.reduce((s, p) => s + p[1], 0) / ring.length;
  const seed = hash(`way/${w.id}`);
  const frontage = nearestRoadName(cx, cz, 30);
  let levels = parseFloat(t['building:levels']);
  let height = parseFloat(t.height);
  const estimated = isNaN(levels) && isNaN(height);
  if (isNaN(levels)) {
    if (!isNaN(height)) levels = Math.max(1, Math.round(height / 3.3));
    else {
      // Deterministic estimate: commercial frontage on main roads is taller; residential 1–3 floors.
      const r = (seed % 1000) / 1000;
      const main = frontage && MAIN.test(frontage);
      levels = main ? 2 + Math.floor(r * 4) : 1 + Math.floor(r * 3);
      if (area > 1500) levels += 2;
      if (t.building === 'house' || t.building === 'garage' || t.building === 'shed') levels = Math.min(levels, 2);
    }
  }
  if (isNaN(height)) height = levels * 3.3 + (t['roof:shape'] && t['roof:shape'] !== 'flat' ? 1.5 : 0.6);
  if (height > 150 || height <= 0) { issues.push(`building way/${w.id}: invalid height ${height}`); height = 6; }
  const b = {
    id: `bld_w${w.id}`, osmId: w.id, name: t.name, footprint: ring, height: round(height), levels,
    minHeight: parseFloat(t.min_height) || 0, kind: t.building, colour: t['building:colour'], roofShape: t['roof:shape'],
    seed, frontage, landuse: shopLanduse.find((l) => ringContains(l.ring, cx, cz))?.kind,
    verification: estimated ? { status: 'estimated', confidence: 0.3, notes: 'Footprint from OSM; height estimated (no levels/height tag)' } : osmVerification('Footprint and levels from OSM'),
    sources: [{ kind: 'osm', sourceId: `way/${w.id}`, capturedAt: meta.acquiredAt, license: 'ODbL' }],
  };
  bIndexById.set(b.id, buildings.length);
  buildings.push(b);
}

// ---------- Registry ----------
let registry = [];
const regPath = path.join(ROOT, 'data/curated/locations/location_registry.yaml');
if (fs.existsSync(regPath)) {
  const y = parseYaml(fs.readFileSync(regPath, 'utf8'));
  registry = y.locations ?? y;
}
const norm = (s) => (s ?? '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ' ').replace(/\b(the|indiranagar|bengaluru|bangalore)\b/g, '').trim();
const regByName = new Map();
for (const loc of registry) for (const n of [loc.public_name, ...(loc.aliases ?? [])]) if (n) regByName.set(norm(n), loc.location_id);

// ---------- POIs ----------
const bGrid = new Map();
buildings.forEach((b, i) => {
  const xs = b.footprint.map((p) => p[0]), zs = b.footprint.map((p) => p[1]);
  for (let gx = Math.floor(Math.min(...xs) / 32); gx <= Math.floor(Math.max(...xs) / 32); gx++)
    for (let gz = Math.floor(Math.min(...zs) / 32); gz <= Math.floor(Math.max(...zs) / 32); gz++) {
      const k = `${gx},${gz}`; if (!bGrid.has(k)) bGrid.set(k, []); bGrid.get(k).push(i);
    }
});
function pip(x, z, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i], [xj, zj] = poly[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}
function buildingAt(x, z) {
  const cand = bGrid.get(`${Math.floor(x / 32)},${Math.floor(z / 32)}`) ?? [];
  for (const i of cand) if (pip(x, z, buildings[i].footprint)) return buildings[i].id;
  // nearest within 12 m (POI nodes often sit on the footpath in front)
  let best, bd = 12;
  for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++)
    for (const i of bGrid.get(`${Math.floor(x / 32) + dx},${Math.floor(z / 32) + dz}`) ?? []) {
      for (const [px, pz] of buildings[i].footprint) { const d = Math.hypot(px - x, pz - z); if (d < bd) { bd = d; best = buildings[i].id; } }
    }
  return best;
}
const KEEP_TAGS = ['amenity', 'shop', 'cuisine', 'addr:street', 'addr:housenumber', 'opening_hours', 'brand', 'level', 'building:levels', 'website'];
const pois = [];
const poiSources = [...tagged.map((n) => ({ e: n, p: project(n.lat, n.lon), type: 'n' })), ...ways.filter((w) => w.tags.amenity || w.tags.shop).map((w) => {
  const ring = w.nodes.map(pt).filter(Boolean);
  return { e: w, p: [round(ring.reduce((s, q) => s + q[0], 0) / ring.length), round(ring.reduce((s, q) => s + q[1], 0) / ring.length)], type: 'w' };
})];
for (const { e, p, type } of poiSources) {
  const t = e.tags;
  if (!t.name || !(t.amenity || t.shop)) continue;
  const registryId = regByName.get(norm(t.name));
  pois.push({
    id: `poi_${type}${e.id}`, osmId: e.id, name: t.name, category: t.amenity ?? t.shop, x: p[0], z: p[1],
    buildingId: type === 'w' && t.building ? `bld_w${e.id}` : buildingAt(p[0], p[1]), registryId,
    tags: Object.fromEntries(KEEP_TAGS.filter((k) => t[k]).map((k) => [k, t[k]])),
    verification: osmVerification('Name/category from OSM; storefront not field-verified'),
  });
}
// Building names fallback from contained POI (for signage)
const trees = tagged.filter((n) => n.tags.natural === 'tree').map((n) => project(n.lat, n.lon));
// grass is drawn only where OSM maps it
const GREEN = (t) => t.leisure === 'park' || t.leisure === 'garden' || ['grass', 'recreation_ground', 'village_green', 'meadow'].includes(t.landuse);
const parks = ways.filter((w) => GREEN(w.tags)).map((w) => ({ id: `park_w${w.id}`, name: w.tags.name, polygon: w.nodes.map(pt).filter(Boolean) })).filter((p) => p.polygon.length >= 3);
// paved open areas: car parks, fuel station forecourts, markets, squares
const paved = ways.filter((w) => {
  const t = w.tags;
  if (t.building || t.parking === 'multi-storey' || t.parking === 'underground' || w.nodes[0] !== w.nodes[w.nodes.length - 1]) return false;
  return ['parking', 'fuel', 'marketplace'].includes(t.amenity) || !!t['area:highway'] || t.place === 'square';
}).map((w) => ({ id: `paved_w${w.id}`, kind: w.tags.amenity ?? w.tags['area:highway'] ?? 'square', surface: w.tags.surface, polygon: w.nodes.map(pt).filter(Boolean) }))
  .filter((p) => p.polygon.length >= 4);

// ---------- Cells ----------
const cells = new Map();
const cellOf = (x, z) => `${Math.floor(x / CELL)}_${Math.floor(z / CELL)}`;
const cellGet = (k) => {
  if (!cells.has(k)) { const [cx, cz] = k.split('_').map(Number); cells.set(k, { key: k, cx, cz, buildings: [], pois: [], trees: [], parks: [], paved: [] }); }
  return cells.get(k);
};
const buildingCell = new Map();
for (const b of buildings) {
  const cx = b.footprint.reduce((s, p) => s + p[0], 0) / b.footprint.length, cz = b.footprint.reduce((s, p) => s + p[1], 0) / b.footprint.length;
  buildingCell.set(b.id, cellOf(cx, cz));
  cellGet(cellOf(cx, cz)).buildings.push(b);
}
// a place goes in its building's cell, so its sign is drawn on its own building (Bob's Bar's map point is in the next cell)
for (const p of pois) cellGet((p.buildingId && buildingCell.get(p.buildingId)) || cellOf(p.x, p.z)).pois.push(p);
for (const t of trees) cellGet(cellOf(t[0], t[1])).trees.push(t);
for (const p of parks) { const c = p.polygon[0]; cellGet(cellOf(c[0], c[1])).parks.push(p); }
for (const p of paved) { const c = p.polygon[0]; cellGet(cellOf(c[0], c[1])).paved.push(p); }

// ---------- Bounds, spawn ----------
let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
for (const r of roads) for (const [x, , z] of r.points) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z); }
// Spawn: on the 100 Feet Road footpath in front of Bob's Bar (Visual Benchmark Cell candidate, pending product approval).
const bob = pois.find((p) => /bob'?s bar/i.test(p.name));
let spawn = { x: 0, z: 0, heading: 0, note: 'anchor' };
if (bob) {
  // nearest point on 100 Feet Road centreline, then step back toward the POI onto the footpath
  let best, bd = Infinity;
  for (const r of roads) if (/100 Feet|Double Road/i.test(r.name ?? '') && r.layer < 1)
    for (let k = 0; k + 1 < r.points.length; k++) {
      const a = r.points[k], b = r.points[k + 1];
      const dx = b[0] - a[0], dz = b[2] - a[2];
      const t = Math.max(0, Math.min(1, ((bob.x - a[0]) * dx + (bob.z - a[2]) * dz) / (dx * dx + dz * dz || 1)));
      const px = a[0] + dx * t, pz = a[2] + dz * t, d = Math.hypot(bob.x - px, bob.z - pz);
      if (d < bd) { bd = d; best = { px, pz, dx, dz, r }; }
    }
  if (best) {
    const len = Math.hypot(best.dx, best.dz);
    const nx = (bob.x - best.px) / (bd || 1), nz = (bob.z - best.pz) / (bd || 1);
    const off = best.r.width / 2 + 1.5;
    spawn = { x: round(best.px + nx * off), z: round(best.pz + nz * off), heading: round(Math.atan2(-best.dx / len, -best.dz / len)), note: "100 Feet Road footpath outside Bob's Bar" };
  }
}

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(path.join(OUT, 'cells'), { recursive: true });
const keys = [...cells.keys()].sort();
for (const k of keys) fs.writeFileSync(path.join(OUT, 'cells', `${k}.json`), JSON.stringify(cells.get(k)));
fs.writeFileSync(path.join(OUT, 'roads.json'), JSON.stringify(roads));
fs.writeFileSync(path.join(OUT, 'graph.json'), JSON.stringify({ nodes: gNodes, edges: gEdges }));
const manifest = {
  generator: 'tools/osm-import/import.mjs', sourceFile: SNAPSHOT, sourceSha256: meta.sha256, generatedAt: meta.acquiredAt,
  license: 'Map data © OpenStreetMap contributors, ODbL 1.0', anchor: ANCHOR, cellSize: CELL,
  bounds: { minX: round(minX), minZ: round(minZ), maxX: round(maxX), maxZ: round(maxZ) },
  cells: keys, spawn,
  counts: { roads: roads.length, buildings: buildings.length, pois: pois.length, registryMatched: pois.filter((p) => p.registryId).length, trees: trees.length, parks: parks.length, graphNodes: gNodes.length, graphEdges: gEdges.length, cells: keys.length, issues: issues.length },
};
fs.writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 2));
fs.mkdirSync(path.join(ROOT, 'data/generated/reports'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'data/generated/reports/osm-import-issues.txt'), issues.join('\n') + '\n');
console.log(JSON.stringify(manifest.counts), 'spawn', spawn);
