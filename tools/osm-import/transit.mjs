#!/usr/bin/env node
// OSM transit snapshot -> data/generated/transit/transit.json (metro line + stations, footbridges, bus stops, bus routes).
// Input:  data/source/osm/transit_<date>.json (+ .meta.json). Same projection/anchor as import.mjs.
// Deterministic: same input -> byte-identical output.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SNAPSHOT = process.argv[2] ?? 'data/source/osm/transit_2026-12-05.json';
const OUT = path.join(ROOT, 'data/generated/transit');

// Copied from import.mjs (importing it would run the world import).
const ANCHOR = { lat: 12.9695, lon: 77.639 };
const M_PER_DEG_LAT = 110574;
const M_PER_DEG_LON = 111320 * Math.cos((ANCHOR.lat * Math.PI) / 180);
const round = (v) => Math.round(v * 100) / 100;
function project(lat, lon) {
  return [round((lon - ANCHOR.lon) * M_PER_DEG_LON), round(-(lat - ANCHOR.lat) * M_PER_DEG_LAT)];
}

const raw = JSON.parse(fs.readFileSync(path.join(ROOT, SNAPSHOT), 'utf8'));
const meta = JSON.parse(fs.readFileSync(path.join(ROOT, SNAPSHOT.replace(/\.json$/, '.meta.json')), 'utf8'));
const world = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/generated/world/manifest.json'), 'utf8'));
const B = world.bounds;
const nodes = new Map(), ways = new Map(), rels = [];
for (const e of raw.elements) {
  if (e.type === 'node') { if (!nodes.has(e.id) || e.tags) nodes.set(e.id, e); }
  else if (e.type === 'way') { if (!ways.has(e.id) || e.tags) ways.set(e.id, e); }
  else if (e.type === 'relation') rels.push(e);
}
const P = (id) => { const n = nodes.get(id); return n ? project(n.lat, n.lon) : null; };
const wayPts = (w) => w.nodes.map(P).filter(Boolean);
const len = (pts) => pts.reduce((s, p, i) => (i ? s + Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) : 0), 0);
const notes = [];

// ---------- Metro: chain the viaduct track ways (crossovers excluded) into continuous tracks ----------
const trackWays = [...ways.values()].filter((w) => w.tags?.railway === 'subway' && w.tags.service !== 'crossover');
const chains = [];
const used = new Set();
for (const w of trackWays) {
  if (used.has(w.id)) continue;
  used.add(w.id);
  let ids = [...w.nodes];
  let grew = true;
  while (grew) {
    grew = false;
    for (const o of trackWays) {
      if (used.has(o.id)) continue;
      const a = o.nodes[0], b = o.nodes[o.nodes.length - 1];
      if (a === ids[ids.length - 1]) ids = ids.concat(o.nodes.slice(1));
      else if (b === ids[0]) ids = o.nodes.slice(0, -1).concat(ids);
      else if (b === ids[ids.length - 1]) ids = ids.concat([...o.nodes].reverse().slice(1));
      else if (a === ids[0]) ids = [...o.nodes].reverse().slice(0, -1).concat(ids);
      else continue;
      used.add(o.id); grew = true;
    }
  }
  let pts = ids.map(P).filter(Boolean);
  if (pts[0][0] > pts[pts.length - 1][0]) pts = pts.reverse(); // west -> east
  chains.push({ pts, ways: trackWays.filter((t) => ids.includes(t.nodes[1])).map((t) => t.id) });
}
chains.sort((a, b) => len(b.pts) - len(a.pts));
const tracks = chains.slice(0, 2).map((c) => c.pts);
if (chains.length !== 2) notes.push(`metro: expected 2 track chains, found ${chains.length}`);
const layer = Math.max(...trackWays.map((w) => +w.tags.layer || 0));

// station = railway=station + station=subway nodes; platform extent from railway=platform ways near it
const platforms = [...ways.values()].filter((w) => w.tags?.railway === 'platform');
const entrances = [...nodes.values()].filter((n) => n.tags?.railway === 'subway_entrance');
const stations = [...nodes.values()].filter((n) => n.tags?.railway === 'station' && n.tags.station === 'subway').map((n) => {
  const [x, z] = project(n.lat, n.lon);
  const near = platforms.filter((w) => wayPts(w).some((p) => Math.hypot(p[0] - x, p[1] - z) < 120));
  const platformLength = near.length ? round(Math.max(...near.map((w) => len(wayPts(w))))) : undefined;
  if (!platformLength) notes.push(`station ${n.tags.name}: no platform way, length estimated`);
  return {
    id: `stn_${n.id}`, osmId: n.id, name: n.tags.name, nameKn: n.tags['name:kn'], code: n.tags.code, x, z,
    platformLength: platformLength ?? 140,
    entrances: entrances.filter((e) => { const [ex, ez] = project(e.lat, e.lon); return Math.hypot(ex - x, ez - z) < 150; })
      .map((e) => { const [ex, ez] = project(e.lat, e.lon); return { ref: e.tags.ref, name: e.tags.name, x: ex, z: ez, lift: e.tags.highway === 'elevator' || e.tags.wheelchair === 'yes' }; }),
  };
});
// station buildings (elevated box + ground entry blocks): the game hides the plain extruded blocks and draws the stations instead
const stationBuildings = [...ways.values()].filter((w) => w.tags?.building === 'train_station' && wayPts(w).some((p) => stations.some((s) => Math.hypot(p[0] - s.x, p[1] - s.z) < 200)))
  .map((w) => `bld_w${w.id}`).sort();

// ---------- Footbridges: elevated footways (layer >= 1), not flyover sidewalks / crossings / station interiors ----------
const stepsWays = [...ways.values()].filter((w) => w.tags?.highway === 'steps');
const footbridges = [];
for (const w of ways.values()) {
  const t = w.tags;
  if (!t || t.highway !== 'footway' || !t.bridge || t.bridge === 'no') continue;
  if (!(+t.layer >= 1) || t.footway === 'sidewalk' || t.footway === 'crossing' || t.indoor === 'yes') continue;
  const pts = wayPts(w);
  const L = len(pts);
  if (L < 12) continue;
  // links into a metro station's concourse are drawn with the station
  const mid = pts[Math.floor(pts.length / 2)];
  if (stations.some((s) => Math.hypot(s.x - mid[0], s.z - mid[1]) < 60)) { notes.push(`footbridge way/${w.id}: metro station link, drawn with the station`); continue; }
  const endIds = [w.nodes[0], w.nodes[w.nodes.length - 1]];
  const ends = endIds.map((nid, k) => {
    const [x, z] = P(nid);
    // a mapped flight of steps starting at this end gives the stair direction
    const st = stepsWays.find((s) => s.nodes[0] === nid || s.nodes[s.nodes.length - 1] === nid);
    let dir = null;
    if (st) {
      const other = P(st.nodes[0] === nid ? st.nodes[st.nodes.length - 1] : st.nodes[0]);
      const d = Math.hypot(other[0] - x, other[1] - z);
      if (d > 0.5) dir = [round((other[0] - x) / d), round((other[1] - z) / d)];
    }
    if (!dir) {
      const q = k === 0 ? pts[1] : pts[pts.length - 2];
      const d = Math.hypot(x - q[0], z - q[1]);
      dir = [round((x - q[0]) / d), round((z - q[1]) / d)];
      notes.push(`footbridge way/${w.id} end ${k}: no mapped steps, stairs continue the deck line`);
    }
    return { x, z, stairs: dir, stepsWay: st?.id };
  });
  footbridges.push({ id: `fob_${w.id}`, osmId: w.id, points: pts, length: round(L), covered: t.covered === 'yes', surface: t.surface ?? null, lit: t.lit === 'yes', ends });
}
footbridges.sort((a, b) => a.osmId - b.osmId);

// ---------- Bus stops (waiting points), merged within 6 m ----------
const busStops = [];
for (const n of nodes.values()) {
  const t = n.tags;
  if (!t || t.highway !== 'bus_stop') continue;
  const [x, z] = project(n.lat, n.lon);
  if (x < B.minX || x > B.maxX || z < B.minZ || z > B.maxZ) continue;
  if (busStops.some((s) => Math.hypot(s.x - x, s.z - z) < 6)) continue;
  busStops.push({ id: `bs_${n.id}`, osmId: n.id, name: t.name ?? null, nameKn: t['name:kn'] ?? null, x, z, shelter: t.shelter === 'yes', bench: t.bench === 'yes', routes: [] });
}
busStops.sort((a, b) => a.osmId - b.osmId);

// ---------- Bus routes ----------
const busRoutes = rels.filter((r) => r.tags?.route === 'bus').map((r) => ({
  id: `rt_${r.id}`, osmId: r.id, ref: r.tags.ref ?? (r.tags.name?.match(/^([\w-]+):/)?.[1] ?? null), from: r.tags.from ?? null, to: r.tags.to ?? null,
  ways: r.members.filter((m) => m.type === 'way' && (m.role === '' || m.role === 'forward' || m.role === 'backward')).map((m) => m.ref),
})).sort((a, b) => a.osmId - b.osmId);
for (const r of busRoutes) for (const m of rels.find((x) => x.id === r.osmId).members) {
  const s = busStops.find((b) => b.osmId === m.ref);
  if (s && r.ref && !s.routes.includes(r.ref)) s.routes.push(r.ref);
}
for (const s of busStops) s.routes.sort();

const out = {
  generator: 'tools/osm-import/transit.mjs', sourceFile: meta.file, sourceSha256: meta.sha256, generatedAt: meta.acquiredAt, license: meta.license,
  metro: { layer, tracks, trackWays: chains.slice(0, 2).map((c) => c.ways), stations, stationBuildings },
  footbridges, busStops, busRoutes,
  counts: { metroTracks: tracks.length, metroStations: stations.length, footbridges: footbridges.length, busStops: busStops.length, busRoutes: busRoutes.length },
  notes,
};
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, 'transit.json'), JSON.stringify(out));
console.log('transit:', JSON.stringify(out.counts));
for (const n of notes) console.log('  note:', n);
