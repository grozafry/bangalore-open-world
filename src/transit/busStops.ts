import * as THREE from 'three';
import type { Collider, Road } from '../core/types';
import type { BusStopData } from './data';
import { MeshBuilder, type RGB } from './mesh';
import { boardGeometry, canvasTexture, fitText, KANNADA_FONT, LATIN_FONT, obox, signMaterial, TILE } from './gfx';
import { rectPoly } from './metro';

export interface ShelterPlan { stop: BusStopData; x: number; z: number; /** unit vector from the shelter towards the road */ nx: number; nz: number; road: string }

const SH_L = 6.2, SH_D = 1.8;

/** Put each mapped stop's shelter on the footpath of the nearest ground road, its open side facing the road. */
export function placeShelters(stops: BusStopData[], roads: Road[]): ShelterPlan[] {
  const out: ShelterPlan[] = [];
  for (const st of stops) {
    let best: { d: number; px: number; pz: number; r: Road } | undefined;
    for (const r of roads) {
      if (!r.drivable || r.bridge || r.width < 5) continue;
      const p = r.points;
      for (let i = 1; i < p.length; i++) {
        if (p[i][1] > 1) continue;
        const ax = p[i - 1][0], az = p[i - 1][2], dx = p[i][0] - ax, dz = p[i][2] - az, l2 = dx * dx + dz * dz || 1e-9;
        const t = Math.max(0, Math.min(1, ((st.x - ax) * dx + (st.z - az) * dz) / l2));
        const px = ax + dx * t, pz = az + dz * t, d = Math.hypot(st.x - px, st.z - pz);
        if (d < 25 && (!best || d - r.width / 2 < best.d - best.r.width / 2)) best = { d, px, pz, r };
      }
    }
    if (!best) continue;
    const d = best.d || 1;
    const nx = -(st.x - best.px) / d, nz = -(st.z - best.pz) / d;
    const off = best.r.width / 2 + Math.max(0.5, Math.min(best.r.footpath, 3) - SH_D) + SH_D / 2 + 0.35;
    out.push({ stop: st, x: best.px - nx * off, z: best.pz - nz * off, nx, nz, road: best.r.name ?? best.r.kind });
  }
  return out;
}

const FRAME: RGB = [0.62, 0.66, 0.7];
const ROOFC: RGB = [0.55, 0.6, 0.66];
const BENCH: RGB = [0.7, 0.72, 0.74];
const GLOW: RGB = [1.3, 1.25, 1.1];

/** Shelter in its local frame: +X along the road, -Z towards the road (front, open), origin on the ground at its centre. */
export function shelterGeometry(): THREE.BufferGeometry {
  const b = new MeshBuilder();
  const hl = SH_L / 2, hd = SH_D / 2;
  for (const x of [-hl + 0.1, -hl / 3, hl / 3, hl - 0.1]) {
    b.limb([x, 0, hd - 0.1], [x, 2.75, hd - 0.1], 0.05, 0.05, 6, FRAME, TILE.steel, undefined, false, false);
    b.limb([x, 0, -hd + 0.25], [x, 2.55, -hd + 0.25], 0.045, 0.045, 6, FRAME, TILE.steel, undefined, false, false);
    b.limb([x, 2.55, -hd + 0.25], [x, 2.75, hd - 0.1], 0.04, 0.04, 5, FRAME, TILE.steel, undefined, false, false);
  }
  // roof sheet sloping to the back, fascia board at the front for the stop name
  b.quad([-hl - 0.2, 2.62, -hd - 0.15], [hl + 0.2, 2.62, -hd - 0.15], [hl + 0.2, 2.82, hd + 0.1], [-hl - 0.2, 2.82, hd + 0.1], ROOFC, TILE.roof, undefined, [0, 1, 0]);
  b.quad([-hl - 0.2, 2.6, -hd - 0.15], [-hl - 0.2, 2.8, hd + 0.1], [hl + 0.2, 2.8, hd + 0.1], [hl + 0.2, 2.6, -hd - 0.15], [0.4, 0.42, 0.45], 0, undefined, [0, -1, 0]);
  obox(b, 0, 2.82, -hd - 0.17, 1, 0, SH_L + 0.4, 0.06, 0.5, [0.15, 0.17, 0.4]);
  // back panel (perforated sheet) and a lit advert box at one end
  obox(b, -0.6, 1.25, hd - 0.05, 1, 0, SH_L - 1.6, 0.04, 1.9, [0.48, 0.52, 0.56], TILE.steel);
  obox(b, hl - 0.8, 1.35, hd - 0.05, 1, 0, 1.35, 0.22, 2.1, [0.25, 0.26, 0.28]);
  // bench: steel slats on legs
  for (const z of [0.05, 0.25, 0.45]) obox(b, -0.4, 0.46, z, 1, 0, 3.6, 0.16, 0.04, BENCH, TILE.steel);
  obox(b, -0.4, 0.75, 0.62, 1, 0, 3.6, 0.04, 0.25, BENCH, TILE.steel);
  for (const x of [-2.0, -0.4, 1.2]) obox(b, x, 0.23, 0.3, 1, 0, 0.06, 0.6, 0.46, FRAME, TILE.steel);
  // route board pole at the upstream end
  b.limb([-hl - 0.6, 0, -hd - 0.2], [-hl - 0.6, 2.6, -hd - 0.2], 0.04, 0.04, 6, FRAME, TILE.steel, undefined, false, true);
  obox(b, 0, 2.62, -hd + 0.2, 1, 0, SH_L - 0.6, 0.12, 0.04, [0.9, 0.9, 0.85], 0, GLOW); // tube light
  // concrete plinth
  obox(b, 0, 0.06, 0, 1, 0, SH_L + 0.3, SH_D + 0.3, 0.12, [0.62, 0.61, 0.58], TILE.concrete);
  return b.build();
}

const ADS = [
  { bg: '#d8402b', fg: '#fff6e0', a: 'Kaapi Corner', b: 'Filter coffee · 12 branches' },
  { bg: '#1f6f8b', fg: '#ffffff', a: 'Swift Recharge', b: 'Unlimited 5G plans' },
  { bg: '#f2c14e', fg: '#2b2118', a: 'Mysore Silks', b: 'Festive sale on now' },
];

export function adTexture(k: number): THREE.Texture {
  const ad = ADS[k % ADS.length];
  return canvasTexture(256, 384, (c) => {
    c.fillStyle = ad.bg; c.fillRect(0, 0, 256, 384);
    c.fillStyle = ad.fg; c.textAlign = 'center'; c.textBaseline = 'middle';
    fitText(c, ad.a, 128, 150, 230, 44, LATIN_FONT, '800');
    fitText(c, ad.b, 128, 220, 230, 22, LATIN_FONT, '500');
    c.globalAlpha = 0.25; c.beginPath(); c.arc(128, 300, 50, 0, Math.PI * 2); c.fill();
  });
}

export function stopBoardTexture(st: BusStopData): THREE.Texture {
  return canvasTexture(1024, 96, (c) => {
    c.fillStyle = '#1d2a6b'; c.fillRect(0, 0, 1024, 96);
    c.fillStyle = '#ffffff'; c.textAlign = 'center'; c.textBaseline = 'middle';
    const name = st.name ?? 'Bus Stop';
    const text = st.nameKn ? `${st.nameKn}   ·   ${name}` : name;
    fitText(c, text, 512, 50, 990, 54, KANNADA_FONT, '700');
  });
}

export function routeBoardTexture(st: BusStopData): THREE.Texture {
  return canvasTexture(256, 320, (c) => {
    c.fillStyle = '#f4f2ea'; c.fillRect(0, 0, 256, 320);
    c.fillStyle = '#1d2a6b'; c.fillRect(0, 0, 256, 64);
    c.fillStyle = '#ffffff'; c.textAlign = 'center'; c.textBaseline = 'middle';
    fitText(c, 'ಬಸ್ ನಿಲ್ದಾಣ  BUS STOP', 128, 33, 240, 26, KANNADA_FONT, '700');
    c.fillStyle = '#1b1b1f';
    const refs = st.routes.length ? st.routes.slice(0, 12) : ['—'];
    refs.forEach((r, i) => fitText(c, r, 64 + (i % 2) * 128, 92 + Math.floor(i / 2) * 38, 110, 28, LATIN_FONT, '700'));
  });
}

/** Board meshes for one shelter (stop name on the fascia, route list on the pole, advert in the box). */
export function shelterBoards(p: ShelterPlan, adK: number): THREE.Mesh[] {
  const ax = -p.nz, az = p.nx; // along the road (+X local)
  const at = (lx: number, y: number, lz: number): [number, number, number] => [p.x + ax * lx + p.nx * -lz, y, p.z + az * lx + p.nz * -lz];
  const hd = SH_D / 2;
  const name = new THREE.Mesh(boardGeometry([{ c: at(0, 2.82, -hd - 0.2), nx: p.nx, nz: p.nz, w: SH_L + 0.3, h: 0.46 }]), signMaterial(stopBoardTexture(p.stop)));
  const route = new THREE.Mesh(boardGeometry([{ c: at(-SH_L / 2 - 0.6, 2.2, -hd - 0.24), nx: p.nx, nz: p.nz, w: 0.6, h: 0.75, back: true }]), signMaterial(routeBoardTexture(p.stop), false));
  const ad = new THREE.Mesh(boardGeometry([{ c: at(SH_L / 2 - 0.8, 1.4, hd - 0.17), nx: p.nx, nz: p.nz, w: 1.2, h: 1.8 }, { c: at(SH_L / 2 - 0.8, 1.4, hd + 0.07), nx: -p.nx, nz: -p.nz, w: 1.2, h: 1.8 }]), signMaterial(adTexture(adK)));
  return [name, route, ad];
}

export function shelterMatrix(p: ShelterPlan): THREE.Matrix4 {
  // local -Z (front) -> towards the road (nx,nz)
  const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(-p.nx, -p.nz));
  return new THREE.Matrix4().compose(new THREE.Vector3(p.x, 0, p.z), q, new THREE.Vector3(1, 1, 1));
}

export function shelterColliders(p: ShelterPlan): Collider[] {
  const ax = -p.nz, az = p.nx;
  const hd = SH_D / 2;
  return [
    { id: `bus_${p.stop.id}_back`, polygon: rectPoly(p.x - p.nx * (hd - 0.05), p.z - p.nz * (hd - 0.05), ax, az, SH_L, 0.25), minY: 0, maxY: 2.8, enabled: true },
    { id: `bus_${p.stop.id}_bench`, polygon: rectPoly(p.x - p.nx * 0.3 - ax * 0.4, p.z - p.nz * 0.3 - az * 0.4, ax, az, 3.6, 0.7), minY: 0, maxY: 0.5, enabled: true },
  ];
}
