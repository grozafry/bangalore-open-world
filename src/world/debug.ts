import type * as THREE from 'three';
import { pointInPoly } from '../core/collision';
import type { DebugInfo, Poi } from '../core/types';
import type { BuildingRec } from './cell';
import type { World } from './streamer';

const STEP = 0.6;
const MAX_T = 90;

function verification(v: { status: string; confidence: number; notes?: string }): string[] {
  const l = [`verification: ${v.status} (confidence ${v.confidence.toFixed(2)})`];
  if (v.notes) l.push(`notes: ${v.notes}`);
  return l;
}

function poiInfo(p: Poi): DebugInfo {
  const lines = [
    `id: ${p.id}`,
    `source: OpenStreetMap node/way ${p.osmId} (unverified name; storefront not field-checked)`,
    `category: ${p.category}`,
    p.registryId ? `registry: ${p.registryId}` : 'registry: not matched',
    ...verification(p.verification),
  ];
  const tags = Object.entries(p.tags).slice(0, 4).map(([k, v]) => `${k}=${v}`).join(', ');
  if (tags) lines.push(`osm tags: ${tags}`);
  lines.push('storefront: procedural sign from OSM name');
  return { title: p.name, lines };
}

function buildingInfo(rec: BuildingRec): DebugInfo {
  const b = rec.b;
  const lines = [
    `id: ${b.id}`,
    `source: ${b.sources.map((s) => `${s.kind}${s.sourceId ? ' ' + s.sourceId : ''}`).join(', ') || 'unknown'}`,
    `levels ${b.levels} | height ${b.height.toFixed(1)} m (estimated unless tagged) | kind ${b.kind}`,
    ...verification(b.verification),
    'facade: procedural (seeded) - NOT verified',
  ];
  if (b.frontage) lines.push(`frontage: ${b.frontage}`);
  if (b.colour) lines.push(`colour tag: ${b.colour}`);
  if (rec.pois.length) lines.push(`places: ${rec.pois.map((p) => p.name).slice(0, 5).join(', ')}`);
  return { title: b.name ?? `Building ${b.osmId}`, lines };
}

export function inspectRay(world: World, ray: THREE.Ray): DebugInfo | undefined {
  const o = ray.origin, d = ray.direction;
  const cs = world.ctx.manifest.cellSize;
  for (let t = 1; t < MAX_T; t += STEP) {
    const x = o.x + d.x * t, y = o.y + d.y * t, z = o.z + d.z * t;
    const e = world.entries.get(Math.floor(x / cs) + '_' + Math.floor(z / cs));
    if (e && e.state === 'ready') {
      // sign under the ray
      for (const s of e.signs) {
        if (Math.abs(y - s.y) < s.h && Math.hypot(x - s.x, z - s.z) < s.w * 0.6) return poiInfo(s.poi);
      }
      for (const sp of e.spots.near(x, z, 0.5)) {
        if (y > sp.y0 && y < sp.y1 && Math.hypot(sp.x - x, sp.z - z) < sp.r) {
          return { title: sp.label, lines: ['stylised procedural detail (not surveyed, not real)', `at ${sp.x.toFixed(1)}, ${sp.z.toFixed(1)}`] };
        }
      }
      const bl = e.bBins.at(x, z);
      if (bl) {
        for (const rec of bl) {
          if (y > rec.b.height + 1 || y < 0) continue;
          if (x < rec.minX || x > rec.maxX || z < rec.minZ || z > rec.maxZ) continue;
          if (world.hidden.has(rec.b.id)) continue;
          if (pointInPoly(x, z, rec.ring)) return buildingInfo(rec);
        }
      }
      for (const tr of e.treeBins.near(x, z, 1.5)) {
        if (y < 9 && Math.hypot(tr.x - x, tr.z - z) < 1.6 && y > 0.5) {
          return {
            title: `Tree (${tr.kind})`,
            lines: [tr.procedural ? 'procedural street/park tree (not surveyed)' : 'OSM-mapped tree (position unverified)', `at ${tr.x.toFixed(1)}, ${tr.z.toFixed(1)}`],
          };
        }
      }
    }
    const deck = y > 0.5; // flyover decks and ramps sit above the ground
    if (y < 0.15 || deck) {
      // ground or deck hit: road?
      const h = world.index.nearest(x, z, 14, { deck });
      if (h) {
        const info = world.index.infos[h.ri];
        if (h.d <= info.half + info.fw + 0.5) {
          const r = info.r;
          return {
            title: r.name ?? `${r.kind} (unnamed)`,
            lines: [
              `id: ${r.id}`,
              `source: OpenStreetMap way ${r.osmId}`,
              `kind ${r.kind} | rendered width ${info.rw.toFixed(1)} m (estimated) | footpath ${info.fw} m`,
              `lanes ${r.lanes} | ${r.oneway ? 'one-way' : 'two-way'} | ${info.deck ? 'elevated deck' : 'ground level'}`,
              ...verification(r.verification),
            ],
          };
        }
      }
      return { title: 'Ground', lines: [`at ${x.toFixed(1)}, ${z.toFixed(1)}`, 'procedural ground (no survey data)'] };
    }
  }
  return undefined;
}
