// Lighting looks per kind of place: emissive fixtures (merged, vertex coloured), soft additive light pools on the floor
// and wall halos (baked-looking gradients), and the night spill outside the frontage. The real point lights stay the
// shared pool of 4 in venue.ts; this file decides their colours and everything that only looks lit.
import * as THREE from 'three';
import type { Vec2 } from '../core/types';
import { box, merge } from './builders';
import type { FloorDef, LightProfile, VenueDef, VenueType } from './schema';

export interface LightSpec {
  emissive: string; // base self-light of walls / floor (how bright the room reads without point lights)
  glow: number; // brightness scale of glowing fixtures
  tubes: boolean; // ceiling tube lights
  underCounter?: string; backBar?: string; sign: string;
  /** Height of the counter LED strip: absent = near the floor (kick light); set = under the top lip, washing the panels. */
  underCounterY?: number;
  spots: boolean; // spot fixtures over clothes racks
  accents: string[]; // neon / LED colours (moody places)
  pool: string; poolAlpha: number;
  spill: string; spillStrength: number;
}

export const LIGHT_SPEC: Record<LightProfile, LightSpec> = {
  warm_cafe: { emissive: '#2a1c12', glow: 1, tubes: false, underCounter: '#ffb868', backBar: '#ffcf8a', sign: '#ffcf8a', spots: false, accents: [], pool: '#ffb45a', poolAlpha: 0.5, spill: '#ffb45a', spillStrength: 0.55 },
  warm_dining: { emissive: '#241810', glow: 0.95, tubes: false, underCounter: '#ff9d4a', backBar: '#ffb868', sign: '#ffb35c', spots: false, accents: [], pool: '#ff9d4a', poolAlpha: 0.55, spill: '#ff9d4a', spillStrength: 0.6 },
  bright_fast: { emissive: '#32302a', glow: 1.1, tubes: true, underCounter: '#fff1d6', sign: '#ffe08a', spots: false, accents: [], pool: '#fff1d6', poolAlpha: 0.35, spill: '#fff1d6', spillStrength: 0.7 },
  warm_bakery: { emissive: '#2e2214', glow: 1, tubes: false, underCounter: '#ffe1a8', backBar: '#ffe1a8', sign: '#ffe1a8', spots: false, accents: [], pool: '#ffd890', poolAlpha: 0.5, spill: '#ffd890', spillStrength: 0.6 },
  moody_bar: { emissive: '#120b0e', glow: 0.8, tubes: false, underCounter: '#c0408a', backBar: '#ff9a3c', sign: '#ff5aa0', spots: false, accents: ['#d23a8c', '#3a6bff', '#ff9a3c'], pool: '#ff8a3a', poolAlpha: 0.4, spill: '#c0408a', spillStrength: 0.7 },
  boutique: { emissive: '#2c2a26', glow: 1, tubes: false, underCounter: '#fff4e0', sign: '#fff4e0', spots: true, accents: [], pool: '#fff4e0', poolAlpha: 0.6, spill: '#fff4e0', spillStrength: 0.6 },
  tube_white: { emissive: '#3a3a38', glow: 1.15, tubes: true, sign: '#f4fff4', spots: false, accents: [], pool: '#f4f6ff', poolAlpha: 0.2, spill: '#eef6ff', spillStrength: 0.65 },
  tech_cool: { emissive: '#2c2f36', glow: 1.1, tubes: true, underCounter: '#8ab8ff', sign: '#8ab8ff', spots: false, accents: ['#5a9aff'], pool: '#cfe2ff', poolAlpha: 0.3, spill: '#bcd6ff', spillStrength: 0.6 },
  warm_pub: { emissive: '#2a1e14', glow: 1, tubes: false, underCounter: '#ffb45e', underCounterY: 0.93, backBar: '#ffd39a', sign: '#ffcf8a', spots: false, accents: [], pool: '#ffd09a', poolAlpha: 0.42, spill: '#ffbf70', spillStrength: 0.6 },
  salon_soft: { emissive: '#30282a', glow: 1, tubes: false, underCounter: '#ffd0d8', sign: '#ffc4d4', spots: false, accents: [], pool: '#ffe0e4', poolAlpha: 0.4, spill: '#ffd8de', spillStrength: 0.55 },
};

const PROFILE_FOR: Record<VenueType, LightProfile> = {
  cafe: 'warm_cafe', restaurant: 'warm_dining', fast_food: 'bright_fast', bakery: 'warm_bakery', bar: 'moody_bar', clothing: 'boutique',
  grocery: 'tube_white', pharmacy: 'tube_white', electronics: 'tech_cool', bank: 'tube_white', salon: 'salon_soft',
  office: 'tech_cool', home: 'warm_cafe',
};
export const profileFor = (t: VenueType): LightProfile => PROFILE_FOR[t];

export function lightSpecFor(def: VenueDef): { profile: LightProfile; spec: LightSpec; accents: string[] } {
  const profile = def.lighting?.profile ?? (def.venueType ? PROFILE_FOR[def.venueType] : 'warm_cafe');
  const spec = LIGHT_SPEC[profile];
  return { profile, spec, accents: def.lighting?.accents ?? spec.accents };
}

export interface PoolDef { x: number; y: number; z: number; sx: number; sz: number; colour: string; alpha: number; rotY: number; vertical: boolean }
export interface Fixtures { glow?: THREE.BufferGeometry; pools: PoolDef[] }

const rot = (h: number, x: number, z: number): Vec2 => [x * Math.cos(h) + z * Math.sin(h), -x * Math.sin(h) + z * Math.cos(h)];
const tone = (c: string, k: number) => new THREE.Color(c).multiplyScalar(k);

/** Emissive fixtures and floor pools for one floor (venue-local coordinates). */
export function buildFixtures(def: VenueDef, f: FloorDef, spec: LightSpec, accents: string[]): Fixtures {
  const parts: THREE.BufferGeometry[] = [];
  const pools: PoolDef[] = [];
  const el = f.elevation;
  const acc = (i: number) => (accents.length ? accents[i % accents.length] : spec.pool);
  const add = (w: number, h: number, d: number, x: number, y: number, z: number, c: string, rotY = 0) => parts.push(box(w, h, d, x, y, z, tone(c, spec.glow), rotY));
  const pool = (x: number, z: number, sx: number, sz: number, colour: string, alpha = spec.poolAlpha, rotY = 0) =>
    pools.push({ x, y: el + 0.03, z, sx, sz, colour, alpha, rotY, vertical: false });

  let ti = 0;
  for (const fu of def.furniture) {
    if (fu.floor !== f.id) continue;
    const [px, pz] = fu.position, h = fu.heading;
    const at = (lx: number, lz: number): Vec2 => { const r = rot(h, lx, lz); return [px + r[0], pz + r[1]]; };
    switch (fu.family) {
      case 'lamp_pendant': pool(px, pz, 2.6, 2.6, accents.length ? acc(ti++) : spec.pool); break;
      case 'table_high': case 'table_square': if (accents.length) pool(px, pz, 1.8, 1.8, acc(ti++), spec.poolAlpha * 0.6); break;
      case 'bar_counter': {
        const [w, d] = fu.size ?? [4, 0.8];
        if (spec.underCounter) {
          const lip = spec.underCounterY;
          const c = at(0, d / 2 + (lip ? 0.08 : 0.03));
          add(w - 0.2, 0.03, 0.03, c[0], el + (lip ?? 0.22), c[1], spec.underCounter, h);
          const p = at(0, d / 2 + 0.7);
          pool(p[0], p[1], w + 0.6, 1.8, spec.underCounter, spec.poolAlpha * 0.7, h);
          if (lip) { const v = at(0, d / 2 + 0.09); pools.push({ x: v[0], y: el + lip - 0.35, z: v[1], sx: w + 0.4, sz: 0.9, colour: spec.underCounter, alpha: 0.5, rotY: h, vertical: true }); }
        }
        break;
      }
      case 'back_bar_shelf': {
        const [w, d] = fu.size ?? [3.4, 0.35];
        if (spec.backBar) for (const y of [0.88, 1.28, 1.68]) { const c = at(0, d / 2 + 0.01); add(w - 0.1, 0.025, 0.025, c[0], el + y, c[1], spec.backBar, h); }
        // warm wash on the back panel behind each bottle row, so the bottles stand out in silhouette
        if (spec.backBar) for (const y of [0.9, 1.3, 1.7]) { const v = at(0, -d / 2 + 0.06); pools.push({ x: v[0], y: el + y + 0.18, z: v[1], sx: w - 0.2, sz: 0.36, colour: spec.backBar, alpha: 0.55, rotY: h, vertical: true }); }
        if (accents.length) { const c = at(0, 0); add(w, 0.05, 0.05, c[0], el + 2.2, c[1], acc(ti++), h); }
        break;
      }
      case 'globe_post': pool(px, pz, 3.2, 3.2, spec.pool, spec.poolAlpha * 0.8); break;
      case 'awning': {
        const [w, d] = fu.size ?? [6, 3];
        for (let x = -w / 2 + 1.2; x < w / 2 - 0.5; x += 2.4) { const c = at(x, d / 2 - 0.6); pool(c[0], c[1], 2.4, 2.0, spec.pool, spec.poolAlpha * 0.7); }
        break;
      }
      case 'clothes_rack':
        if (spec.spots) {
          const c = at(0, 0);
          add(0.28, 0.07, 0.12, c[0], el + f.height - 0.3, c[1], '#fffbe8', h);
          pool(c[0], c[1], 1.7, 1.7, '#fff6dc', 0.7);
        }
        break;
      case 'display_case': {
        const [w, d] = fu.size ?? [1.4, 0.6];
        const c = at(0, 0);
        add(w - 0.2, 0.02, d - 0.2, c[0], el + 0.93, c[1], spec.pool, h);
        break;
      }
      default: break;
    }
  }
  if (spec.tubes && !f.openAir) {
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const poly of f.walkable) for (const [x, z] of poly) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
    let n = 0;
    for (let z = z0 + 1.2; z <= z1 - 0.6 && n < 40; z += 2.6)
      for (let x = x0 + 1.4; x <= x1 - 1.0 && n < 40; x += 2.4) { add(1.3, 0.05, 0.1, x, el + f.height - 0.07, z, '#f4f6ff'); n++; }
  }
  for (const s of def.signs ?? []) {
    if (s.floor !== f.id) continue;
    pools.push({ x: s.position[0] + Math.sin(s.heading) * 0.04, y: el + s.position[1], z: s.position[2] + Math.cos(s.heading) * 0.04, sx: s.width * 1.7, sz: s.height * 3, colour: spec.sign, alpha: 0.55, rotY: s.heading, vertical: true });
  }
  return { glow: merge(parts), pools };
}

// ---------- additive gradient quads ----------

let radialTex: THREE.CanvasTexture | undefined;
let fadeTex: THREE.CanvasTexture | undefined;

function canvasTex(draw: (c: CanvasRenderingContext2D, s: number) => void): THREE.CanvasTexture | undefined {
  if (typeof document === 'undefined') return undefined;
  const cv = document.createElement('canvas');
  cv.width = cv.height = 64;
  const c = cv.getContext('2d');
  if (!c) return undefined;
  draw(c, 64);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
export function radialTexture() {
  return radialTex ??= canvasTex((c, s) => {
    const g = c.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
    g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.45, 'rgba(255,255,255,0.35)'); g.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = g; c.fillRect(0, 0, s, s);
  });
}
/** Bright at the top edge (the wall), fading away and towards the sides. */
export function fadeTexture() {
  return fadeTex ??= canvasTex((c, s) => {
    const v = c.createLinearGradient(0, 0, 0, s);
    v.addColorStop(0, 'rgba(255,255,255,1)'); v.addColorStop(0.5, 'rgba(255,255,255,0.35)'); v.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = v; c.fillRect(0, 0, s, s);
    c.globalCompositeOperation = 'destination-in';
    const h = c.createLinearGradient(0, 0, s, 0);
    h.addColorStop(0, 'rgba(0,0,0,0)'); h.addColorStop(0.25, 'rgba(0,0,0,1)'); h.addColorStop(0.75, 'rgba(0,0,0,1)'); h.addColorStop(1, 'rgba(0,0,0,0)');
    c.fillStyle = h; c.fillRect(0, 0, s, s);
  });
}

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _qa = new THREE.Quaternion(), _e = new THREE.Euler(), _pv = new THREE.Vector3(), _sv = new THREE.Vector3(), _c = new THREE.Color();
const FLAT = new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0));

/** Instanced additive quads (pools, halos). Returns undefined when there is nothing to draw or no canvas (tests). */
export function buildGlowQuads(defs: PoolDef[], tex: THREE.Texture | undefined, own: <T extends { dispose(): void }>(o: T) => T): THREE.InstancedMesh | undefined {
  if (defs.length === 0 || !tex) return undefined;
  const geo = own(new THREE.PlaneGeometry(1, 1));
  const mat = own(new THREE.MeshBasicMaterial({ map: tex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }));
  const mesh = new THREE.InstancedMesh(geo, mat, defs.length);
  defs.forEach((d, i) => {
    if (d.vertical) _q.setFromEuler(_e.set(0, d.rotY, 0));
    else _q.copy(_qa.setFromEuler(_e.set(0, d.rotY, 0))).multiply(FLAT);
    _m.compose(_pv.set(d.x, d.y, d.z), _q, _sv.set(d.sx, d.sz, 1));
    mesh.setMatrixAt(i, _m);
    _c.set(d.colour).multiplyScalar(d.alpha);
    mesh.setColorAt(i, _c);
  });
  mesh.instanceMatrix.needsUpdate = true;
  mesh.renderOrder = 3;
  mesh.frustumCulled = false;
  return mesh;
}

// ---------- spill outside the frontage ----------

/** Light falling from doors and windows onto the footpath; strength follows the night level. */
export class Spill {
  readonly group = new THREE.Group();
  private mat?: THREE.MeshBasicMaterial;
  private geo?: THREE.PlaneGeometry;
  constructor(def: VenueDef, origin: Vec2, theta: number, edgeZ: number, spec: LightSpec) {
    this.group.position.set(origin[0], 0.16, origin[1]);
    this.group.rotation.y = theta;
    const tex = fadeTexture();
    if (!tex) return;
    this.geo = new THREE.PlaneGeometry(1, 1);
    this.mat = new THREE.MeshBasicMaterial({ map: tex, color: new THREE.Color(spec.spill), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0, toneMapped: false });
    for (const o of def.openings) {
      if (o.edge !== 'front' || o.sill > 1.2) continue;
      const door = o.kind === 'door';
      const depth = door ? 4.2 : 2.6, w = o.width * (door ? 2.2 : 1.7) + 0.6;
      const m = new THREE.Mesh(this.geo, this.mat);
      m.rotation.x = -Math.PI / 2;
      m.position.set(o.along, 0, edgeZ + depth / 2 + 0.05);
      m.scale.set(w, depth, 1);
      m.renderOrder = 3;
      this.group.add(m);
    }
    this.strength = spec.spillStrength;
  }
  private strength = 0.6;
  update(night: number) {
    if (!this.mat) return;
    const k = this.strength * (0.08 + 0.92 * Math.min(1, Math.max(0, (night - 0.15) / 0.6)));
    this.mat.opacity = k;
    this.group.visible = k > 0.03;
  }
  dispose() { this.geo?.dispose(); this.mat?.dispose(); this.group.clear(); }
}
