import * as THREE from 'three';
import type { GameContext } from '../core/context';
import type { Building, CellData, Poi, Vec2 } from '../core/types';
import { addBuilding, normalizeRing, pickPlaster, ringEdges, shopTileFor, type RingEdge, type ShopSpot } from './buildings';
import { SURF, uvTex, worldTex, type WorldMaterials } from './materials';
import { LANE_LAMP_Y, propsBuilder, type PropTemplates } from './props';
import { DETAIL } from './textures';
import { addStreetDetail, type DetailSpot, type WallRun } from './streetDetail';
import type { RoadIndex } from './roadData';
import { MAIN_NAMES } from './roadData';
import { buildRoads, FOOT_Y, type RoadOut, type TreeSpot } from './roadsBuild';
import { buildSignMesh, OWN_FRONT_BUILDINGS, placeSigns, type SignBuilding, type SignMesh, type SignPlacement } from './signs';
import { Bins, hash2, hashStr, MeshBuilder, mixC, mulberry32, type P3, type RGB } from './util';
import { addHedge, addShrub, addTree, pickSpecies, type TreeKind } from './vegetation';
import type { VegLayer } from './treeRender';
import { pointInPoly } from '../core/collision';
import { circleSolid, clearSpot, fitsAt, registerObstacleColliders, roomAt, trunkMax } from './obstacles-colliders';
import { buildForecourts, forecourtQuad, forecourtsFor, isCommercial, type Forecourt } from './forecourts';

export type CellState = 'queued' | 'loading' | 'loaded' | 'building' | 'ready' | 'disposed';

export interface BuildingRec {
  b: Building;
  ring: Vec2[];
  edges: RingEdge[];
  entry: CellEntry;
  idxStart: number;
  idxCount: number;
  minX: number; maxX: number; minZ: number; maxZ: number;
  pois: Poi[];
  hiddenBackup?: Uint32Array;
  signBackup?: { start: number; backup: Uint32Array }[];
}

export interface CellEntry {
  key: string;
  cx: number;
  cz: number;
  state: CellState;
  prio: number;
  urgent: boolean;
  data?: CellData;
  group?: THREE.Group;
  buildingMesh?: THREE.Mesh;
  sign?: SignMesh;
  signs: SignPlacement[];
  buildings: Map<string, BuildingRec>;
  bBins: Bins<BuildingRec>;
  /** registerRecords has run */
  registered?: boolean;
  poiBins: Bins<Poi>;
  treeBins: Bins<TreeSpot>;
  lamps: THREE.Vector3[];
  /** stylised procedural street detail (potholes, stalls, posters...) for the debug inspector */
  spots: Bins<DetailSpot>;
  /** small-detail objects (props, trees, markings, wires, signs, light pools) hidden beyond the detail distance */
  detail: THREE.Object3D[];
  foot: Float32Array;
  /** walkable surface height of each foot quad (footpaths, forecourts, shop-line steps) */
  footY: Float32Array;
  footBins: Bins<number>;
  colliderIds: string[];
  disposers: (() => void)[];
  loadPromise?: Promise<void>;
  readyPromise: Promise<void>;
  resolveReady: () => void;
  gen?: Generator<void>;
}

export function createEntry(cx: number, cz: number): CellEntry {
  let resolveReady!: () => void;
  const readyPromise = new Promise<void>((r) => (resolveReady = r));
  return {
    key: cx + '_' + cz, cx, cz, state: 'queued', prio: 0, urgent: false,
    signs: [], buildings: new Map(), bBins: new Bins(16), poiBins: new Bins(16), treeBins: new Bins(16),
    lamps: [], detail: [], spots: new Bins(16), foot: new Float32Array(0), footY: new Float32Array(0), footBins: new Bins(16), colliderIds: [], disposers: [],
    readyPromise, resolveReady,
  };
}

export interface WorldEnv {
  ctx: GameContext;
  mats: WorldMaterials;
  index: RoadIndex;
  tpl: PropTemplates;
  /** tree / bush instances of the loaded cells (drawn by the tree renderer) */
  veg: VegLayer;
  nonSolid: Set<string>;
  hidden: Set<string>;
  entries: Map<string, CellEntry>;
  blocked(x: number, z: number, margin: number): boolean;
  onBuilt(e: CellEntry): void;
}

const RETAIL = new Set(['retail', 'commercial', 'shop', 'supermarket', 'kiosk', 'mall', 'shopping_centre']);
const HOMES = new Set(['house', 'residential', 'apartments', 'detached', 'semidetached_house', 'bungalow', 'terrace']);
/** Lawn tints (the grass texture carries the colour). */
const GRASS: RGB[] = [[1, 1, 1], [0.92, 0.98, 0.9], [1.06, 1.04, 0.92]];
const POOL_SODIUM: RGB = [1.0, 0.55, 0.2];
const POOL_LED: RGB = [0.72, 0.82, 1.0];
const POOL_R = 7.5;

function groundMesh(entry: CellEntry, cs: number, mb: MeshBuilder) {
  const N = 8;
  const x0 = entry.cx * cs, z0 = entry.cz * cs, st = cs / N;
  mb.curSurf = SURF.ground;
  const colAt = (gx: number, gz: number): RGB => {
    const n = 0.92 + 0.16 * hash2(Math.round(gx / 24), Math.round(gz / 24));
    return [n, n * 0.99, n * 0.97];
  };
  for (let i = 0; i < N; i++)
    for (let j = 0; j < N; j++) {
      const xa = x0 + i * st, xb = xa + st, za = z0 + j * st, zb = za + st;
      const a = colAt(xa, za), b = colAt(xb, za), c = colAt(xb, zb), d = colAt(xa, zb);
      const base = mb.vert(xa, 0, za, 0, 1, 0, a);
      mb.vert(xa, 0, zb, 0, 1, 0, d);
      mb.vert(xb, 0, zb, 0, 1, 0, c);
      mb.vert(xb, 0, za, 0, 1, 0, b);
      mb.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
}

function parkMesh(mb: MeshBuilder, poly: Vec2[], seed: number) {
  flatPoly(mb, poly, 0.02, SURF.grass, GRASS[seed % GRASS.length]);
}

/** OSM car park / fuel forecourt / market / square outline (importer: cells[].paved). */
interface PavedArea { id: string; kind: string; surface?: string; polygon: Vec2[] }

/** Flat polygon on the ground, facing up. */
function flatPoly(mb: MeshBuilder, poly: Vec2[], y: number, surf: number, col: RGB = [1, 1, 1]) {
  const ring = poly.slice();
  if (ring.length > 1 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1]) ring.pop();
  if (ring.length < 3) return;
  mb.curSurf = surf;
  const tris = THREE.ShapeUtils.triangulateShape(ring.map((p) => new THREE.Vector2(p[0], p[1])), []);
  for (const t of tris) {
    const a: P3 = [ring[t[0]][0], y, ring[t[0]][1]], b: P3 = [ring[t[1]][0], y, ring[t[1]][1]], c: P3 = [ring[t[2]][0], y, ring[t[2]][1]];
    if ((b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]) >= 0) mb.tri(a, b, c, col);
    else mb.tri(a, c, b, col);
  }
}

function polyArea(ring: Vec2[]): number {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
  return Math.abs(a / 2);
}

/**
 * Building and place records + spatial bins of a cell, registered as soon as its data arrives, so neighbouring cells
 * built before it already see its buildings (forecourts, trees and poles keep out of them).
 */
export function registerRecords(entry: CellEntry): void {
  if (entry.registered) return;
  entry.registered = true;
  const data = entry.data;
  const poisByBuilding = new Map<string, Poi[]>();
  for (const p of data?.pois ?? []) {
    entry.poiBins.add(p.x, p.z, p.x, p.z, p);
    if (p.buildingId) {
      const l = poisByBuilding.get(p.buildingId);
      if (l) l.push(p);
      else poisByBuilding.set(p.buildingId, [p]);
    }
  }
  for (const b of data?.buildings ?? []) {
    const ring = normalizeRing(b.footprint);
    if (ring.length < 3) continue;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const p of ring) { minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]); minZ = Math.min(minZ, p[1]); maxZ = Math.max(maxZ, p[1]); }
    const rec: BuildingRec = {
      b, ring, edges: ringEdges(ring), entry, idxStart: 0, idxCount: 0, minX, maxX, minZ, maxZ,
      pois: poisByBuilding.get(b.id) ?? [],
    };
    entry.buildings.set(b.id, rec);
    entry.bBins.add(minX, minZ, maxX, maxZ, rec);
  }
}

export function* buildCell(entry: CellEntry, env: WorldEnv): Generator<void> {
  const { ctx, mats, index, tpl } = env;
  const cs = ctx.manifest.cellSize;
  const data = entry.data;
  const group = new THREE.Group();
  group.name = 'cell_' + entry.key;

  // ---- building records + spatial bins were registered when the data arrived (registerRecords)
  const sbMap = new Map<string, SignBuilding>();
  for (const rec of entry.buildings.values()) sbMap.set(rec.b.id, { b: rec.b, ring: rec.ring, edges: rec.edges });
  yield;

  // ---- signs placement (decides which walls become shopfronts)
  const nearbyBuildings = (x: number, z: number): SignBuilding[] => {
    const seen = new Set<BuildingRec>();
    for (const r of entry.bBins.near(x, z, 14)) seen.add(r);
    return [...seen].map((r) => ({ b: r.b, ring: r.ring, edges: r.edges }));
  };
  const signs = placeSigns(
    data?.pois ?? [], sbMap, nearbyBuildings,
    (x, z) => {
      const h = index.nearest(x, z, 60, { drivableOnly: true });
      return h ? { x: h.x, z: h.z } : undefined;
    }
  );
  entry.signs = signs;
  // shop walls and the trades along them (from the POI signs placed on each wall)
  const signWalls = new Map<string, Map<number, ShopSpot[]>>();
  for (const s of signs) {
    if (!s.buildingId || s.edgeIndex === undefined) continue;
    const rec = entry.buildings.get(s.buildingId);
    if (!rec) continue;
    const e = rec.edges[s.edgeIndex];
    let walls = signWalls.get(s.buildingId);
    if (!walls) signWalls.set(s.buildingId, (walls = new Map()));
    const list = walls.get(s.edgeIndex) ?? [];
    walls.set(s.edgeIndex, list);
    if (s.y > 4.6) continue; // upper-tier board: the shop is not at street level
    list.push({ u: (s.x - e.x0) * e.tx + (s.z - e.z0) * e.tz, tile: shopTileFor(s.poi, mulberry32(hashStr(s.poi.id))) });
  }
  yield;

  // ---- buildings geometry
  const bmb = new MeshBuilder({ uv: true, ab: true });
  let n = 0;
  for (const rec of entry.buildings.values()) {
    const b = rec.b;
    const shop = new Map<number, ShopSpot[]>(signWalls.get(b.id) ?? []);
    const mainFront = !!b.frontage && MAIN_NAMES.has(b.frontage);
    if ((mainFront || RETAIL.has(b.kind)) && b.height < 40 && !OWN_FRONT_BUILDINGS.has(b.id)) {
      rec.edges.forEach((e, i) => {
        if (e.len < 2.5) return;
        const mx = (e.x0 + e.x1) / 2, mz = (e.z0 + e.z1) / 2;
        const h = index.nearest(mx, mz, 26, { drivableOnly: true });
        if (!h) return;
        const dx = h.x - mx, dz = h.z - mz, l = Math.hypot(dx, dz) || 1;
        if ((e.nx * dx + e.nz * dz) / l < 0.6) return;
        const name = index.infos[h.ri].r.name;
        if ((mainFront ? name === b.frontage || (name && MAIN_NAMES.has(name)) : RETAIL.has(b.kind) && name === b.frontage) && !shop.has(i)) shop.set(i, []);
      });
    }
    const r = addBuilding(bmb, b, rec.ring, shop);
    rec.idxStart = r.idxStart;
    rec.idxCount = r.idxCount;
    if (++n % 8 === 0) yield;
  }
  yield;

  // ---- roads, footpaths, props
  const out: RoadOut = {
    road: new MeshBuilder({ surf: true }), mark: new MeshBuilder(), patch: new MeshBuilder({ surf: true }), props: propsBuilder(), veg: [],
    cables: [], lamps: [], foot: [], medianFoot: [], trees: [], poles: [], solids: [],
  };
  const treeScale = new Map<number, number>();
  Object.assign(out, { treeScale }); // addTree records scales here (VegOut.treeScale)
  yield* buildRoads(
    entry.key,
    { index, tpl, blocked: (x, z, m) => env.blocked(x, z, m) },
    out
  );

  // ---- ground + parks
  const gmb = new MeshBuilder({ surf: true });
  groundMesh(entry, cs, gmb);
  for (const p of data?.parks ?? []) {
    parkMesh(out.road, p.polygon, hashStr(p.id));
    parkHedges(out, env, p.polygon);
    // park trees
    const ring = p.polygon;
    const area = polyArea(ring);
    const want = Math.min(70, Math.floor(area / 240));
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const q of ring) { minX = Math.min(minX, q[0]); maxX = Math.max(maxX, q[0]); minZ = Math.min(minZ, q[1]); maxZ = Math.max(maxZ, q[1]); }
    const rnd = mulberry32(hashStr(p.id));
    let placed = 0;
    for (let t = 0; t < want * 4 && placed < want; t++) {
      const x = minX + rnd() * (maxX - minX), z = minZ + rnd() * (maxZ - minZ);
      if (!pointInPoly(x, z, ring) || env.blocked(x, z, 1)) continue;
      const kind = pickSpecies(rnd());
      if (!fitsAt(index, x, z, trunkMax(kind))) continue; // off park paths and roads
      addTree(out, kind, x, z, rnd);
      out.trees.push({ x, z, procedural: true, kind, room: roomAt(index, x, z) });
      if (rnd() < 0.5) addShrub(out, x + 2 + rnd() * 2, 0, z + rnd() * 3, rnd, 0.9 + rnd() * 0.6);
      placed++;
    }
  }
  yield;

  // ---- OSM-mapped trees
  // a mapped tree keeps its spot unless its trunk would stand on a carriageway or the walkers' line: then it moves up
  // to 1.5 m, or a slimmer species stands there instead
  const blockedR = (x: number, z: number, m: number) => env.blocked(x, z, m);
  for (const t of data?.trees ?? []) {
    const [x0, z0] = t;
    if (env.blocked(x0, z0, 0)) continue;
    const roll = hash2(Math.round(x0 * 10), Math.round(z0 * 10));
    const want = pickSpecies(roll);
    let kind: TreeKind | undefined, spot: Vec2 | undefined;
    for (const kd of [want, 'neem', 'ashoka'] as TreeKind[]) {
      if (trunkMax(kd) > trunkMax(want)) continue;
      spot = clearSpot(index, x0, z0, trunkMax(kd), blockedR);
      if (spot) { kind = kd; break; }
    }
    if (!kind || !spot) continue;
    const [x, z] = spot;
    addTree(out, kind, x, z, mulberry32(Math.round(x0 * 100) * 7919 + Math.round(z0 * 100)));
    out.trees.push({ x, z, procedural: false, kind, room: roomAt(index, x, z) });
  }
  for (const t of out.trees) entry.treeBins.add(t.x, t.z, t.x, t.z, t);

  // ---- free-standing sign posts + sign mesh
  for (const s of signs) {
    if (!s.freeStanding) continue;
    const px = s.x - s.nx * 0.12, pz = s.z - s.nz * 0.12;
    out.props.append(tpl.signPost, px, 0, pz, 0);
    for (const o of [-1, 1]) out.solids?.push(circleSolid(px + o, pz, 0.06, 2.65));
  }
  const signMesh = buildSignMesh(signs);
  yield;

  // ---- paved shop forecourts between commercial frontages and the footpath; OSM car parks, fuel stations, squares
  const parkPolys = (data?.parks ?? []).map((p) => p.polygon);
  const green = (x: number, z: number) => parkPolys.some((p) => pointInPoly(x, z, p));
  const forecourts: Forecourt[] = [];
  for (const rec of entry.buildings.values()) forecourts.push(...forecourtsFor(rec, index, (x, z) => env.blocked(x, z, 0), green));
  const fcFoot: number[] = [], fcY: number[] = [];
  buildForecourts(gmb, forecourts, fcFoot, fcY);
  out.forecourts = forecourts;
  for (const f of forecourts) {
    const q = forecourtQuad(f);
    const cx = (q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4, cz = (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4;
    const r = Math.max(...q.map((p) => Math.hypot(p[0] - cx, p[1] - cz)));
    entry.spots.add(cx - r, cz - r, cx + r, cz + r, { x: cx, z: cz, r, y0: -1, y1: 0.4, label: 'Paved shop forecourt (stylised slabs; commercial frontage from OSM shops / road)' });
  }
  for (const p of (data as (CellData & { paved?: PavedArea[] }) | undefined)?.paved ?? []) {
    flatPoly(out.road, p.polygon, 0.025, p.surface === 'asphalt' ? SURF.asphalt : SURF.forecourt);
  }
  yield;

  // ---- compound walls with gates in front of houses
  const walls: WallRun[] = [];
  const wallColliders = compoundWalls(entry, env, out.props, walls);
  yield;

  // ---- Bengaluru street detail (stylised, seeded per cell)
  addStreetDetail(entry, env, out, walls, treeScale);
  yield;

  // ---- light pools under street lamps (additive, night only)
  const pools = new MeshBuilder({ uv: true, uvName: 'uv' });
  for (const l of out.lamps) {
    const odd = (Math.floor(l.x * 3.1 + l.z * 7.7) & 1) === 1;
    const c0 = odd ? POOL_LED : POOL_SODIUM, lane = Math.abs(l.y - LANE_LAMP_Y) < 0.01;
    const c: RGB = lane ? [c0[0] * 0.55, c0[1] * 0.55, c0[2] * 0.55] : c0;
    const y = 0.145;
    const i0 = pools.vert(l.x - POOL_R, y, l.z - POOL_R, 0, 1, 0, c, -1, -1);
    pools.vert(l.x - POOL_R, y, l.z + POOL_R, 0, 1, 0, c, -1, 1);
    pools.vert(l.x + POOL_R, y, l.z + POOL_R, 0, 1, 0, c, 1, 1);
    pools.vert(l.x + POOL_R, y, l.z - POOL_R, 0, 1, 0, c, 1, -1);
    pools.idx.push(i0, i0 + 1, i0 + 2, i0, i0 + 2, i0 + 3);
  }

  // ---- create meshes
  const addMesh = (mb: MeshBuilder, mat: THREE.Material, shadows: 'cast' | 'recv' | 'both' | 'none', order = 0, detail = false): THREE.Mesh | undefined => {
    if (!mb.vertexCount) return undefined;
    const geo = mb.toGeometry();
    const mesh = new THREE.Mesh(geo, mat);
    mesh.matrixAutoUpdate = false;
    mesh.castShadow = shadows === 'cast' || shadows === 'both';
    mesh.receiveShadow = shadows === 'recv' || shadows === 'both';
    mesh.renderOrder = order;
    group.add(mesh);
    if (detail) entry.detail.push(mesh);
    entry.disposers.push(() => geo.dispose());
    return mesh;
  };
  addMesh(gmb, mats.ground, 'recv');
  addMesh(out.road, mats.road, 'recv');
  addMesh(out.patch, mats.patch, 'recv', 0, true);
  addMesh(out.mark, mats.mark, 'none', 0, true);
  entry.buildingMesh = addMesh(bmb, mats.building, 'both');
  addMesh(out.props, mats.props, 'both', 0, true);
  // trees and bushes: instances handed to the tree renderer; the anchor carries the cell's detail visibility
  const vegAnchor = new THREE.Object3D();
  group.add(vegAnchor);
  entry.detail.push(vegAnchor);
  env.veg.add(entry.key, out.veg, vegAnchor);
  entry.disposers.push(() => env.veg.remove(entry.key));
  addMesh(pools, mats.pool, 'none', 2, true);
  if (out.cables.length) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(out.cables), 3));
    g.computeBoundingSphere();
    const l = new THREE.LineSegments(g, mats.cable);
    l.matrixAutoUpdate = false;
    group.add(l);
    entry.detail.push(l);
    entry.disposers.push(() => g.dispose());
  }
  if (signMesh) {
    signMesh.mesh.matrixAutoUpdate = false;
    group.add(signMesh.mesh);
    entry.detail.push(signMesh.mesh);
    entry.sign = signMesh;
    entry.disposers.push(() => signMesh.dispose());
  }
  const foot = out.foot.concat(fcFoot);
  entry.foot = new Float32Array(foot);
  entry.footY = new Float32Array(foot.length / 8).fill(FOOT_Y);
  entry.footY.set(fcY, out.foot.length / 8);
  for (let i = 0; i < foot.length; i += 8) {
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (let k = 0; k < 4; k++) {
      x0 = Math.min(x0, foot[i + k * 2]); x1 = Math.max(x1, foot[i + k * 2]);
      z0 = Math.min(z0, foot[i + k * 2 + 1]); z1 = Math.max(z1, foot[i + k * 2 + 1]);
    }
    entry.footBins.add(x0, z0, x1, z1, i);
  }
  entry.lamps = out.lamps.map((l) => new THREE.Vector3(l.x, l.y, l.z));

  // ---- colliders
  for (const rec of entry.buildings.values()) {
    const id = rec.b.id;
    ctx.collision.add({
      id, polygon: rec.ring, minY: Math.max(0, rec.b.minHeight || 0), maxY: rec.b.height + 3, enabled: !env.nonSolid.has(id),
    });
    entry.colliderIds.push(id);
  }
  for (const c of wallColliders) {
    ctx.collision.add(c);
    entry.colliderIds.push(c.id);
  }

  registerObstacleColliders(env, entry, out, treeScale);

  entry.group = group;
  ctx.scene.add(group);
  env.onBuilt(entry);
}

/** Clipped hedges just inside a park boundary (skipped where a road or building is in the way). */
function parkHedges(out: RoadOut, env: WorldEnv, poly: Vec2[]) {
  const ring = poly.slice();
  if (ring.length > 1 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1]) ring.pop();
  if (ring.length < 3) return;
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
  const inward = a > 0 ? 1 : -1; // CCW (positive) -> left normal points inside
  const rnd = mulberry32(Math.round(ring[0][0] * 10) * 7919 + Math.round(ring[0][1] * 10));
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i], q = ring[(i + 1) % ring.length];
    const dx = q[0] - p[0], dz = q[1] - p[1], L = Math.hypot(dx, dz);
    if (L < 3) continue;
    const tx = dx / L, tz = dz / L;
    const nx = -tz * inward, nz = tx * inward;
    for (let s = 1.2; s < L - 1.2; s += 2.1) {
      const x = p[0] + tx * s + nx * 0.8, z = p[1] + tz * s + nz * 0.8;
      if (env.blocked(x, z, 0.5) || env.index.nearest(x, z, 2.5)) continue;
      addHedge(out, x, 0, z, Math.atan2(-tz, tx), rnd);
    }
  }
}

/**
 * Compound walls (1.5 m, plaster with coping) and an MS gate along the road-facing side of houses
 * that have a front setback. Stylised: real walls / gates are not mapped in OSM.
 */
function compoundWalls(entry: CellEntry, env: WorldEnv, mb: MeshBuilder, runsOut: WallRun[]): import('../core/types').Collider[] {
  const cols: import('../core/types').Collider[] = [];
  const wallTex = worldTex(DETAIL.wall);
  const H = 1.5, T = 0.2;
  for (const rec of entry.buildings.values()) {
    const b = rec.b;
    if (!HOMES.has(b.kind) && !(b.kind === 'yes' && b.levels <= 3 && b.height <= 11)) continue;
    if (rec.pois.length || b.height > 15 || isCommercial(b, rec.pois)) continue;
    const rnd = mulberry32(b.seed ^ 0x5bd1e995);
    if (rnd() < 0.35) continue;
    const tint = mixC([1, 1, 1], pickPlaster(rnd), 0.55);
    let n = 0;
    rec.edges.forEach((e, i) => {
      if (e.len < 5 || n >= 2) return;
      const mx = (e.x0 + e.x1) / 2, mz = (e.z0 + e.z1) / 2;
      const h = env.index.nearest(mx, mz, 16, { drivableOnly: true });
      if (!h) return;
      const dx = h.x - mx, dz = h.z - mz, d = Math.hypot(dx, dz) || 1;
      if ((e.nx * dx + e.nz * dz) / d < 0.75) return;
      const info = env.index.infos[h.ri];
      const gap = d - info.half - info.fw;
      if (gap < 2.4) return;
      let off = Math.min(gap - 0.4, 3.5);
      // the wall steps back behind street trees standing at the footpath's back edge
      for (const t of entry.treeBins.near(mx, mz, e.len / 2 + 2)) {
        const u = (t.x - e.x0) * e.tx + (t.z - e.z0) * e.tz, v = (t.x - e.x0) * e.nx + (t.z - e.z0) * e.nz;
        const R = trunkMax(t.kind as TreeKind) + 0.15;
        if (u > -R && u < e.len + R && Math.abs(v - off) < R) off = Math.min(off, v - R - 0.05);
      }
      if (off < 0.6) return;
      const P = (u: number): [number, number] => [e.x0 + e.tx * u + e.nx * off, e.z0 + e.tz * u + e.nz * off];
      // must stay clear of other buildings
      for (const u of [0.3, e.len / 2, e.len - 0.3]) {
        const [x, z] = P(u);
        if (env.blocked(x, z, 0.2)) return;
      }
      n++;
      const gateW = Math.min(3.2, e.len * 0.4);
      const g0 = e.len * (0.25 + rnd() * 0.5) - gateW / 2;
      const runs: [number, number][] = [[-0.1, g0], [g0 + gateW, e.len + 0.1]];
      mb.curProp = [0, 0, wallTex];
      for (const [u0, u1] of runs) {
        if (u1 - u0 < 0.3) continue;
        const [ax, az] = P(u0), [bx, bz] = P(u1);
        const len = u1 - u0;
        mb.box((ax + bx) / 2, 0, (az + bz) / 2, len, H, T, tint, Math.atan2(-e.tz, e.tx));
      }
      // gate pillars
      for (const u of [g0 - 0.18, g0 + gateW + 0.18]) {
        const [x, z] = P(u);
        mb.box(x, 0, z, 0.38, H + 0.25, 0.38, tint, Math.atan2(-e.tz, e.tx));
      }
      // gate leaves, both faces
      mb.curProp = [0, 0, uvTex(DETAIL.gate)];
      const [gx0, gz0] = P(g0), [gx1, gz1] = P(g0 + gateW);
      for (const side of [1, -1]) {
        const o = side * 0.03;
        const a: P3 = [gx0 + e.nx * o, 0.05, gz0 + e.nz * o], bq: P3 = [gx1 + e.nx * o, 0.05, gz1 + e.nz * o];
        const c: P3 = [bq[0], 1.45, bq[2]], dq: P3 = [a[0], 1.45, a[2]];
        if (side > 0) mb.quad(a, bq, c, dq, [1, 1, 1], [[0, 0], [1, 0], [1, 1], [0, 1]]);
        else mb.quad(bq, a, dq, c, [1, 1, 1], [[0, 0], [1, 0], [1, 1], [0, 1]]);
      }
      mb.curProp = [0, 0, 0];
      const [sx, sz] = P(-0.1), [ex, ez] = P(e.len + 0.1);
      runsOut.push({ x0: sx, z0: sz, x1: ex, z1: ez, tx: e.tx, tz: e.tz, nx: e.nx, nz: e.nz, len: e.len + 0.2, gateU: g0 + 0.1, gateW, half: T / 2, seed: b.seed + i });
      const h2 = T / 2 + 0.05;
      cols.push({
        id: `cwall_${b.id}_${i}`,
        polygon: [[sx - e.nx * h2, sz - e.nz * h2], [ex - e.nx * h2, ez - e.nz * h2], [ex + e.nx * h2, ez + e.nz * h2], [sx + e.nx * h2, sz + e.nz * h2]],
        minY: 0, maxY: H, enabled: true,
      });
    });
  }
  return cols;
}
