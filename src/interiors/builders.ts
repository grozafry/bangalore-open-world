// three.js mesh builders for interiors: vertex-coloured merged geometry, per-family furniture,
// patron figures, structure (walls, slabs, stairs). Flat palette colours, lit materials.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Vec2 } from '../core/types';
import { connectorAxis, type WallPiece } from './layout';
import type { ConnectorDef, FloorDef, FurnitureDef, VenueDef, WallDef } from './schema';

export type Palette = Record<string, string>;
const pc = (p: Palette, k: string, fallback: string) => p[k] ?? fallback;

// ---------- geometry helpers ----------

function tint(g: THREE.BufferGeometry, color: THREE.ColorRepresentation): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  g.deleteAttribute('uv');
  return g;
}

export function box(w: number, h: number, d: number, x: number, y: number, z: number, color: THREE.ColorRepresentation, rotY = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  if (rotY) g.rotateY(rotY);
  g.translate(x, y, z);
  return tint(g, color);
}

function cyl(rt: number, rb: number, h: number, x: number, y: number, z: number, color: THREE.ColorRepresentation, seg = 8): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(rt, rb, h, seg);
  g.translate(x, y, z);
  return tint(g, color);
}

/** Cylinder whose axis runs along Z (discs and rings facing forward). */
function cylZ(r: number, h: number, x: number, y: number, z: number, color: THREE.ColorRepresentation, seg = 12): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(r, r, h, seg);
  g.rotateX(Math.PI / 2);
  g.translate(x, y, z);
  return tint(g, color);
}

function blob(r: number, x: number, y: number, z: number, color: THREE.ColorRepresentation): THREE.BufferGeometry {
  const g = new THREE.IcosahedronGeometry(r, 0);
  g.translate(x, y, z);
  return tint(g, color);
}

export function merge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry | undefined {
  if (parts.length === 0) return undefined;
  const m = mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)), false);
  parts.forEach((p) => p.dispose());
  return m ?? undefined;
}

/** Wall segment (plan a->b, height range y0..y1 absolute) as a coloured box. */
export function wallBox(a: Vec2, b: Vec2, y0: number, y1: number, t: number, color: THREE.ColorRepresentation): THREE.BufferGeometry {
  const dx = b[0] - a[0], dz = b[1] - a[1];
  const len = Math.hypot(dx, dz);
  return box(len, y1 - y0, t, (a[0] + b[0]) / 2, (y0 + y1) / 2, (a[1] + b[1]) / 2, color, Math.atan2(-dz, dx));
}

// ---------- furniture families (built at origin, facing -Z, standing on y = 0) ----------

export interface FamilyGeo { lit?: THREE.BufferGeometry; glow?: THREE.BufferGeometry }

export function familyKey(f: { family: string; size?: [number, number]; y?: number; variant?: string }, floorHeight: number): string {
  const ceil = f.family === 'lamp_pendant' || f.family === 'ceiling_fan';
  return `${f.family}|${f.size ? f.size.join('x') : ''}|${f.y ?? ''}|${ceil ? floorHeight : ''}|${f.variant ?? ''}`;
}

/** Raised panels on the +Z face of a box front (x0..x1, y0..y1, face at z): frame, proud inner panel, pilasters between bays. */
function raisedPanels(x0: number, x1: number, y0: number, y1: number, z: number, bay: number, frame: string, panel: string, out: THREE.BufferGeometry[]) {
  const n = Math.max(1, Math.round((x1 - x0) / bay));
  const bw = (x1 - x0) / n;
  for (let i = 0; i < n; i++) {
    const cx = x0 + bw * (i + 0.5), cy = (y0 + y1) / 2;
    out.push(box(bw - 0.16, y1 - y0 - 0.12, 0.02, cx, cy, z + 0.01, frame));
    out.push(box(bw - 0.3, y1 - y0 - 0.3, 0.03, cx, cy, z + 0.025, panel));
    out.push(box(bw - 0.4, y1 - y0 - 0.4, 0.012, cx, cy, z + 0.045, frame));
  }
  for (let i = 0; i <= n; i++) out.push(box(0.07, y1 - y0, 0.05, x0 + bw * i, (y0 + y1) / 2, z + 0.025, frame));
}

export function buildFamily(f: Pick<FurnitureDef, 'family' | 'size' | 'y' | 'variant'> & { style?: string }, floorHeight: number, p: Palette): FamilyGeo {
  const wood = pc(p, 'wood', '#6b4423'), dark = pc(p, 'woodDark', '#3f2a1a'), metal = pc(p, 'metal', '#2b2b30');
  const cush = pc(p, 'cushion', '#7a2f2f'), cush2 = pc(p, 'cushionAlt', '#2f5a5a');
  const lamp = pc(p, 'lamp', '#ffd9a0');
  const [w, d] = f.size ?? [1, 1];
  const parts: THREE.BufferGeometry[] = [];
  const glow: THREE.BufferGeometry[] = [];
  switch (f.family) {
    case 'bar_stool':
      parts.push(cyl(0.2, 0.2, 0.07, 0, 0.62, 0, cush2), cyl(0.03, 0.03, 0.6, 0, 0.3, 0, metal), cyl(0.2, 0.2, 0.03, 0, 0.015, 0, metal), cyl(0.15, 0.15, 0.025, 0, 0.26, 0, metal));
      break;
    case 'chair':
      if (f.style === 'bistro') {
        // folding bistro chair: brown metal tube frame, slatted seat and curved slat back
        const fr = pc(p, 'chairMetal', '#3a2418'), sl = pc(p, 'chairSlat', '#4a2c1c');
        for (let i = 0; i < 4; i++) parts.push(box(0.4, 0.025, 0.085, 0, 0.45, -0.17 + i * 0.105, sl));
        for (let i = 0; i < 3; i++) parts.push(box(0.38, 0.07, 0.02, 0, 0.66 + i * 0.1, 0.21 + i * 0.01, sl));
        for (const sx of [-1, 1]) {
          parts.push(box(0.025, 0.88, 0.025, sx * 0.2, 0.44, 0.2, fr, 0), box(0.025, 0.46, 0.025, sx * 0.2, 0.23, -0.19, fr));
          parts.push(box(0.025, 0.025, 0.42, sx * 0.2, 0.43, 0, fr));
        }
        parts.push(box(0.4, 0.025, 0.025, 0, 0.12, -0.19, fr), box(0.4, 0.025, 0.025, 0, 0.87, 0.21, fr));
      } else if (f.style === 'cane') {
        // dark wooden chair with woven cane seat and back panel
        const cane = pc(p, 'cane', '#b8925a');
        parts.push(box(0.44, 0.05, 0.44, 0, 0.43, 0, dark), box(0.36, 0.02, 0.36, 0, 0.46, 0, cane));
        parts.push(box(0.34, 0.38, 0.02, 0, 0.72, 0.205, cane), box(0.44, 0.06, 0.05, 0, 0.94, 0.21, dark), box(0.44, 0.04, 0.05, 0, 0.5, 0.21, dark));
        for (const [x, z] of [[-0.19, -0.19], [0.19, -0.19]]) parts.push(box(0.045, 0.43, 0.045, x, 0.215, z, dark));
        for (const x of [-0.19, 0.19]) parts.push(box(0.045, 0.97, 0.045, x, 0.485, 0.21, dark));
        parts.push(box(0.4, 0.03, 0.03, 0, 0.15, -0.19, dark), box(0.4, 0.03, 0.03, 0, 0.15, 0.21, dark));
      } else if (f.style === 'office') {
        // mesh-back swivel task chair: five-star base on castors, gas lift, padded seat, curved mesh back, armrests
        const blk = '#1d1e22', mesh = pc(p, 'chairMesh', '#2c2f36');
        for (let i = 0; i < 5; i++) {
          const a = (i / 5) * Math.PI * 2;
          const g = new THREE.BoxGeometry(0.035, 0.03, 0.3); g.translate(0, 0.07, 0.15); g.rotateY(a);
          parts.push(tint(g, blk));
          parts.push(cyl(0.025, 0.025, 0.05, Math.sin(a) * 0.29, 0.025, Math.cos(a) * 0.29, blk, 6));
        }
        parts.push(cyl(0.025, 0.03, 0.34, 0, 0.25, 0, '#8d9196', 8));
        parts.push(box(0.48, 0.07, 0.46, 0, 0.45, 0, blk), box(0.44, 0.03, 0.42, 0, 0.495, -0.005, mesh));
        parts.push(box(0.44, 0.5, 0.04, 0, 0.82, 0.24, mesh), box(0.46, 0.04, 0.06, 0, 1.08, 0.24, blk), box(0.04, 0.55, 0.04, 0, 0.75, 0.25, blk));
        for (const sx of [-1, 1]) parts.push(box(0.04, 0.2, 0.04, sx * 0.24, 0.58, 0.02, blk), box(0.06, 0.03, 0.22, sx * 0.24, 0.69, 0.02, blk));
      } else if (f.style === 'stool_wood') {
        // round wooden stool with four splayed legs and a footring
        parts.push(cyl(0.19, 0.18, 0.05, 0, 0.555, 0, wood, 16), cyl(0.15, 0.15, 0.03, 0, 0.515, 0, dark, 16));
        for (const a of [0.785, 2.356, 3.927, 5.498]) {
          const g = new THREE.CylinderGeometry(0.022, 0.026, 0.54, 6);
          g.rotateZ(0.08); g.rotateY(a);
          g.translate(Math.cos(a) * 0.15, 0.27, -Math.sin(a) * 0.15);
          parts.push(tint(g, dark));
        }
        parts.push(cyl(0.16, 0.16, 0.02, 0, 0.2, 0, dark, 12));
      } else {
        parts.push(box(0.42, 0.05, 0.42, 0, 0.43, 0, wood), box(0.42, 0.45, 0.05, 0, 0.7, 0.2, dark));
        for (const [x, z] of [[-0.18, -0.18], [0.18, -0.18], [-0.18, 0.18], [0.18, 0.18]]) parts.push(box(0.04, 0.43, 0.04, x, 0.215, z, dark));
      }
      break;
    case 'table_high':
      parts.push(cyl(0.4, 0.4, 0.05, 0, 1.05, 0, wood), cyl(0.04, 0.04, 1.0, 0, 0.5, 0, metal), cyl(0.25, 0.25, 0.04, 0, 0.02, 0, metal));
      break;
    case 'table_square':
      if (f.variant === 'marble') {
        // white marble top on a dark iron frame; a yellow table-number disc on a stick and a small tin cutlery holder
        const marble = pc(p, 'marble', '#ebe9e4'), vein = pc(p, 'marbleEdge', '#c9c6c0'), iron = pc(p, 'metal', '#2b2b30');
        parts.push(box(w, 0.035, d, 0, 0.755, 0, marble), box(w - 0.02, 0.02, d - 0.02, 0, 0.728, 0, vein));
        parts.push(box(w - 0.12, 0.05, d - 0.12, 0, 0.69, 0, iron));
        for (const sx of [-1, 1]) for (const sz of [-1, 1]) parts.push(box(0.035, 0.7, 0.035, sx * (w / 2 - 0.08), 0.35, sz * (d / 2 - 0.08), iron));
        parts.push(box(w - 0.2, 0.025, 0.025, 0, 0.12, 0, iron));
        const tin = pc(p, 'tin', '#d8a822');
        parts.push(box(0.09, 0.1, 0.09, w / 2 - 0.16, 0.823, -d / 2 + 0.16, tin), box(0.07, 0.06, 0.004, w / 2 - 0.16, 0.85, -d / 2 + 0.111, '#f2f2ee'));
        parts.push(cyl(0.004, 0.004, 0.2, w / 2 - 0.3, 0.87, -d / 2 + 0.16, '#c9a227', 4), cylZ(0.055, 0.008, w / 2 - 0.3, 1.0, -d / 2 + 0.16, pc(p, 'tableNumber', '#f2b705'), 16));
        parts.push(cyl(0.035, 0.04, 0.02, w / 2 - 0.3, 0.783, -d / 2 + 0.16, '#c9a227', 8));
      } else {
        parts.push(box(w, 0.05, d, 0, 0.74, 0, wood));
        for (const sx of [-1, 1]) for (const sz of [-1, 1]) parts.push(box(0.05, 0.72, 0.05, sx * (w / 2 - 0.06), 0.36, sz * (d / 2 - 0.06), dark));
      }
      break;
    case 'bar_counter':
      if (f.variant === 'panelled') {
        // dark-wood counter with raised panels and pilasters, a thick wood lip and a light marble top
        parts.push(box(w, 0.98, d, 0, 0.49, 0, dark), box(w + 0.04, 0.1, d + 0.04, 0, 0.05, 0.0, '#1c120c'));
        parts.push(box(w + 0.12, 0.08, d + 0.16, 0, 1.0, 0.02, wood), box(w + 0.14, 0.04, d + 0.2, 0, 1.06, 0.02, pc(p, 'marble', '#ebe9e4')));
        raisedPanels(-w / 2 + 0.05, w / 2 - 0.05, 0.14, 0.9, d / 2, 0.95, dark, wood, parts);
        parts.push(box(w, 0.04, 0.05, 0, 0.18, d / 2 + 0.12, metal));
        for (let x = -w / 2 + 0.6; x < w / 2; x += 1.2) parts.push(box(0.04, 0.2, 0.08, x, 0.12, d / 2 + 0.08, metal));
        break;
      }
      parts.push(box(w, 1.05, d, 0, 0.525, 0, dark), box(w + 0.1, 0.06, d + 0.12, 0, 1.08, 0, wood), box(w, 0.04, 0.05, 0, 0.18, d / 2 + 0.08, metal));
      for (let x = -w / 2 + 0.6; x < w / 2; x += 1.2) parts.push(box(0.04, 0.2, 0.05, x, 0.12, d / 2 + 0.06, metal));
      break;
    case 'back_bar_shelf': {
      parts.push(box(w, 2.1, 0.05, 0, 1.05, -d / 2 + 0.025, dark));
      if (f.variant === 'panelled') {
        // closed panelled cabinet below the bottles, carved side columns and a cornice up to 2.9 m
        parts.push(box(w, 0.86, d + 0.15, 0, 0.43, 0.075, dark));
        raisedPanels(-w / 2 + 0.05, w / 2 - 0.05, 0.1, 0.8, d / 2 + 0.15, 0.8, dark, wood, parts);
        for (const sx of [-1, 1]) parts.push(box(0.14, 2.9, d + 0.1, sx * (w / 2 - 0.07), 1.45, 0.05, dark));
        parts.push(box(w, 0.8, 0.05, 0, 2.5, -d / 2 + 0.025, dark), box(w + 0.2, 0.12, d + 0.25, 0, 2.15, 0.06, wood), box(w + 0.3, 0.1, d + 0.3, 0, 2.86, 0.06, wood));
        raisedPanels(-w / 2 + 0.15, w / 2 - 0.15, 2.22, 2.8, -d / 2 + 0.05, 0.9, dark, wood, parts);
      }
      const colors = [pc(p, 'bottleA', '#2f6b3a'), pc(p, 'bottleB', '#8a5a1f'), pc(p, 'bottleC', '#c9c3a0'), pc(p, 'bottleD', '#6b2a2a')];
      [0.9, 1.3, 1.7].forEach((y, row) => {
        parts.push(box(w, 0.04, d, 0, y, 0, wood));
        const n = Math.floor(w / 0.15);
        for (let i = 0; i < n; i++) {
          const x = -w / 2 + 0.1 + i * ((w - 0.2) / Math.max(1, n - 1));
          const hgt = 0.2 + ((i * 7 + row * 3) % 5) * 0.025;
          const col = colors[(i * 5 + row * 2) % 4];
          parts.push(box(0.07, hgt, 0.07, x, y + 0.02 + hgt / 2, 0.0, col), box(0.03, 0.08, 0.03, x, y + 0.02 + hgt + 0.04, 0.0, col));
        }
      });
      break;
    }
    case 'shelf_unit': {
      const hgt = f.y ?? 1.7;
      parts.push(box(w, hgt, 0.04, 0, hgt / 2, d / 2 - 0.02, dark), box(w, 0.08, d, 0, 0.04, 0, dark));
      const cols = [pc(p, 'bottleA', '#2f6b3a'), pc(p, 'bottleB', '#8a5a1f'), pc(p, 'bottleC', '#c9c3a0'), pc(p, 'bottleD', '#6b2a2a'), cush2];
      for (const [row, y] of [0.12, 0.6, 1.1, 1.55].entries()) {
        if (y > hgt - 0.1) continue;
        parts.push(box(w, 0.04, d, 0, y, 0, wood));
        const n = Math.floor(w / 0.22);
        for (let i = 0; i < n; i++) parts.push(box(0.16, 0.2 + ((i * 3 + row) % 3) * 0.05, d * 0.7, -w / 2 + 0.15 + i * ((w - 0.3) / Math.max(1, n - 1)), y + 0.12, 0, cols[(i * 2 + row * 3) % 5]));
      }
      break;
    }
    case 'clothes_rack': {
      const cols = [cush, cush2, pc(p, 'bottleC', '#c9c3a0'), '#3d5a80', '#c9b458', '#5a7a4a'];
      parts.push(box(w, 0.04, 0.04, 0, 1.5, 0, metal), box(0.04, 1.5, 0.04, -w / 2 + 0.03, 0.75, 0, metal), box(0.04, 1.5, 0.04, w / 2 - 0.03, 0.75, 0, metal), box(w, 0.03, d, 0, 0.02, 0, metal));
      const n = Math.floor((w - 0.2) / 0.12);
      for (let i = 0; i < n; i++) parts.push(box(0.06, 0.8, 0.4, -w / 2 + 0.12 + i * 0.12, 1.05, 0, cols[(i * 5 + 1) % 6]));
      break;
    }
    case 'display_case':
      parts.push(box(w, 0.9, d, 0, 0.45, 0, dark), box(w - 0.1, 0.04, d - 0.1, 0, 0.92, 0, pc(p, 'glass', '#9fc4d8')));
      for (let i = 0; i < Math.floor(w / 0.3); i++) parts.push(box(0.18, 0.1, 0.18, -w / 2 + 0.25 + i * 0.3, 0.99, 0, [cush, cush2, metal][i % 3]));
      break;
    case 'booth_bench':
      parts.push(box(w, 0.4, d, 0, 0.2, 0, dark), box(w - 0.04, 0.09, d - 0.04, 0, 0.445, 0, cush), box(w, 0.7, 0.12, 0, 0.83, -d / 2 + 0.06, cush));
      break;
    case 'bench':
      parts.push(box(w, 0.06, d, 0, 0.42, 0, wood), box(w, 0.4, 0.06, 0, 0.2, 0, dark), box(w, 0.5, 0.06, 0, 0.7, -d / 2 + 0.03, wood));
      break;
    case 'tv': {
      const y = f.y ?? 2.2;
      parts.push(box(1.15, 0.7, 0.06, 0, y, 0, metal));
      glow.push(box(1.05, 0.6, 0.02, 0, y, -0.035, pc(p, 'screen', '#79a8d8')));
      break;
    }
    case 'lamp_pendant': {
      const y = f.y ?? 2.6;
      if (f.variant === 'dome') {
        // white enamel dome shade on a white rod
        parts.push(box(0.014, floorHeight - y - 0.22, 0.014, 0, (y + 0.22 + floorHeight) / 2, 0, '#f2f1ec'), cyl(0.05, 0.24, 0.2, 0, y + 0.1, 0, '#f4f3ee', 20), cyl(0.04, 0.04, 0.04, 0, y + 0.22, 0, '#d8d6cf'));
        glow.push(cyl(0.1, 0.1, 0.02, 0, y + 0.01, 0, lamp, 12));
        break;
      }
      parts.push(box(0.012, floorHeight - y - 0.2, 0.012, 0, (y + 0.2 + floorHeight) / 2, 0, metal), cyl(0.06, 0.2, 0.2, 0, y + 0.1, 0, metal));
      glow.push(blob(0.08, 0, y - 0.02, 0, lamp));
      break;
    }
    case 'plant':
      parts.push(cyl(0.2, 0.15, 0.35, 0, 0.175, 0, pc(p, 'pot', '#8a5a3a')), blob(0.34, 0, 0.7, 0, pc(p, 'plant', '#3f7a3f')), blob(0.24, 0.1, 1.05, 0.05, '#4b8c48'));
      break;
    case 'planter':
      parts.push(box(w, 0.5, d, 0, 0.25, 0, pc(p, 'pot', '#8a5a3a')), blob(Math.min(w, d) * 0.5, 0, 0.8, 0, pc(p, 'plant', '#3f7a3f')), blob(Math.min(w, d) * 0.35, 0.15, 1.1, 0.1, '#4b8c48'));
      break;
    case 'ceiling_fan': {
      // white three-blade ceiling fan hanging from the ceiling (y = blade height)
      const y = f.y ?? floorHeight - 0.45, white = '#f2f1ec';
      parts.push(box(0.03, floorHeight - y, 0.03, 0, (y + floorHeight) / 2, 0, white), cyl(0.07, 0.07, 0.04, 0, floorHeight - 0.02, 0, white));
      parts.push(cyl(0.11, 0.13, 0.12, 0, y, 0, white), cyl(0.06, 0.06, 0.05, 0, y - 0.08, 0, '#d8d6cf'));
      for (const a of [0, 2.094, 4.189]) parts.push(box(0.62, 0.012, 0.13, Math.cos(a) * 0.42, y - 0.01, -Math.sin(a) * 0.42, white, a));
      break;
    }
    case 'wall_fan': {
      // white wall-mounted fan: back on the wall at +Z, guard facing -Z; y = mount height
      const y = f.y ?? 2.5, white = '#eeede8', grey = '#bdbbb4';
      parts.push(box(0.12, 0.16, 0.04, 0, y, 0.02, white), box(0.04, 0.04, 0.18, 0, y - 0.05, -0.08, white), cyl(0.09, 0.09, 0.16, 0, y - 0.05, -0.2, white));
      // wire guard: outer ring and four spokes, three blades and a hub inside
      const ring = new THREE.TorusGeometry(0.24, 0.008, 4, 28); ring.translate(0, y - 0.05, -0.34); parts.push(tint(ring, grey));
      for (const a of [0, 0.785, 1.571, 2.356]) { const g = new THREE.BoxGeometry(0.48, 0.006, 0.006); g.rotateZ(a); g.translate(0, y - 0.05, -0.36); parts.push(tint(g, grey)); }
      for (const a of [0.3, 2.394, 4.489]) { const g = new THREE.BoxGeometry(0.17, 0.09, 0.006); g.translate(0.1, 0, 0); g.rotateZ(a); g.translate(0, y - 0.05, -0.33); parts.push(tint(g, white)); }
      parts.push(cylZ(0.045, 0.04, 0, y - 0.05, -0.33, white));
      break;
    }
    case 'globe_post': {
      // dark iron lamp post with a white glass globe (glows warm at night)
      const h = f.y ?? 2.5, iron = pc(p, 'rail', '#2b2b30');
      parts.push(cyl(0.1, 0.13, 0.12, 0, 0.06, 0, iron), cyl(0.035, 0.045, h - 0.1, 0, h / 2, 0, iron), cyl(0.07, 0.05, 0.08, 0, h - 0.02, 0, iron));
      const g = new THREE.SphereGeometry(0.17, 14, 10); g.translate(0, h + 0.15, 0);
      glow.push(tint(g, pc(p, 'globe', '#fff0d2')));
      break;
    }
    case 'wood_panel': {
      // tall dark-wood panelled wall unit (front on +Z), with a cornice; y = height
      const h = f.y ?? 3.0;
      parts.push(box(w, h, d, 0, h / 2, 0, dark), box(w + 0.06, 0.14, d + 0.08, 0, 0.07, 0.01, '#1c120c'), box(w + 0.1, 0.12, d + 0.12, 0, h - 0.06, 0.02, wood));
      raisedPanels(-w / 2 + 0.04, w / 2 - 0.04, 0.2, 1.0, d / 2, 0.6, dark, wood, parts);
      raisedPanels(-w / 2 + 0.04, w / 2 - 0.04, 1.1, h - 0.2, d / 2, 0.6, dark, wood, parts);
      break;
    }
    case 'awning': {
      // flat white canopy (underside at y) with a crenellated trim along the front (+Z) and sides, slim posts at the front
      const y = f.y ?? 3.0, white = '#f4f2ec', shade = '#e2dfd6';
      parts.push(box(w, 0.1, d, 0, y + 0.05, 0, white), box(w, 0.22, 0.06, 0, y + 0.01, d / 2, white));
      for (let x = -w / 2 + 0.12; x < w / 2; x += 0.3) parts.push(box(0.15, 0.13, 0.06, x, y - 0.165, d / 2, shade));
      for (const sx of [-1, 1]) {
        parts.push(box(0.06, 0.22, d, sx * w / 2, y + 0.01, 0, white));
        for (let z = -d / 2 + 0.12; z < d / 2; z += 0.3) parts.push(box(0.06, 0.13, 0.15, sx * w / 2, y - 0.165, z, shade));
        parts.push(box(0.1, y, 0.1, sx * (w / 2 - 0.08), y / 2, d / 2 - 0.1, white));
      }
      glow.push(box(w - 0.3, 0.025, 0.03, 0, y - 0.03, d / 2 - 0.08, lamp));
      break;
    }
    case 'tree_pit': {
      // stone ring around a tree trunk (the tree itself is placed by the street code)
      const r = (w || 1.5), stone = '#b9b3a6', soil = '#3d2c1f';
      parts.push(cyl(r - 0.12, r - 0.12, 0.06, 0, 0.03, 0, soil, 24));
      for (let i = 0; i < 20; i++) {
        const a = (i / 20) * Math.PI * 2;
        parts.push(box(0.5, 0.42, 0.24, Math.cos(a) * r, 0.21, -Math.sin(a) * r, stone, a + Math.PI / 2));
      }
      break;
    }
    case 'pole': {
      const h = f.y ?? 3;
      parts.push(box(0.07, h, 0.07, 0, h / 2, 0, metal), cyl(0.12, 0.12, 0.04, 0, 0.02, 0, metal));
      break;
    }
    case 'desk': {
      // office workstation (sitter faces -Z... the user sits at +Z): laminate top, steel legs, modesty panel,
      // two monitors on arms, keyboard, mouse, a low pedestal drawer unit
      const top = pc(p, 'deskTop', '#e4ddd1'), leg = pc(p, 'deskLeg', '#3a3c42'), scr = pc(p, 'screen', '#79a8d8');
      parts.push(box(w, 0.03, d, 0, 0.735, 0, top), box(w - 0.06, 0.025, d - 0.06, 0, 0.71, 0, '#cfc7b9'));
      for (const sx of [-1, 1]) {
        parts.push(box(0.05, 0.71, 0.05, sx * (w / 2 - 0.05), 0.355, -d / 2 + 0.08, leg), box(0.05, 0.71, 0.05, sx * (w / 2 - 0.05), 0.355, d / 2 - 0.08, leg));
        parts.push(box(0.05, 0.04, d - 0.1, sx * (w / 2 - 0.05), 0.04, 0, leg));
      }
      parts.push(box(w - 0.1, 0.38, 0.02, 0, 0.45, -d / 2 + 0.05, pc(p, 'deskPanel', '#6d7480')));
      // privacy screen along the back edge
      parts.push(box(w, 0.32, 0.03, 0, 0.91, -d / 2 + 0.015, pc(p, 'deskScreen', '#5f7f8c')));
      const mons = w >= 1.3 ? [-0.27, 0.27] : [0];
      for (const mx of mons) {
        const turn = mx === 0 ? 0 : -mx * 0.35;
        const g = new THREE.BoxGeometry(0.56, 0.34, 0.025);
        g.rotateY(turn); g.translate(mx, 1.06, -d / 2 + 0.2);
        parts.push(tint(g, '#151518'));
        const sg = new THREE.PlaneGeometry(0.52, 0.3);
        sg.rotateY(turn); sg.translate(mx + Math.sin(turn) * 0.014, 1.06, -d / 2 + 0.2 + Math.cos(turn) * 0.014);
        glow.push(tint(sg, scr));
        parts.push(box(0.05, 0.26, 0.04, mx, 0.86, -d / 2 + 0.17, '#1b1b1f'), box(0.22, 0.015, 0.16, mx, 0.757, -d / 2 + 0.17, '#1b1b1f'));
      }
      parts.push(box(0.44, 0.02, 0.14, 0, 0.76, 0.02, '#202024'), box(0.06, 0.02, 0.1, 0.33, 0.758, 0.03, '#202024'));
      parts.push(box(0.4, 0.58, d - 0.2, w / 2 - 0.3, 0.3, 0.02, pc(p, 'pedestal', '#9aa0a8')));
      for (let i = 0; i < 3; i++) parts.push(box(0.12, 0.015, 0.01, w / 2 - 0.3, 0.48 - i * 0.18, d / 2 - 0.075, '#55595f'));
      break;
    }
    case 'reception_desk': {
      // curved-front reception counter: white solid-surface front, wood top, a lit logo strip and a monitor
      const front = pc(p, 'receptionFront', '#f1efe9'), top = pc(p, 'wood', '#8a5a3a'), accent = pc(p, 'accent', '#2f7cf6');
      parts.push(box(w, 1.05, d, 0, 0.525, 0, front), box(w + 0.08, 0.05, d + 0.12, 0, 1.075, 0.02, top));
      parts.push(box(w - 0.4, 0.72, 0.4, 0, 0.36, -d / 2 - 0.2, front));
      glow.push(box(w - 0.3, 0.05, 0.01, 0, 0.82, d / 2 + 0.006, accent));
      parts.push(box(0.5, 0.32, 0.03, -w / 4, 1.32, -d / 2 + 0.05, '#151518'));
      glow.push(box(0.46, 0.28, 0.005, -w / 4, 1.32, -d / 2 + 0.068, pc(p, 'screen', '#79a8d8')));
      break;
    }
    case 'whiteboard': {
      const h = f.y ?? 1.1;
      parts.push(box(w, h, 0.03, 0, 0.95 + h / 2, 0, '#f7f7f5'), box(w + 0.04, 0.04, 0.05, 0, 0.93, 0.02, '#a9adb3'));
      parts.push(box(w + 0.04, 0.03, 0.04, 0, 0.95 + h + 0.015, 0, '#a9adb3'));
      // marker scribbles: boxes and arrows of a service diagram
      const ink = ['#2f5fb3', '#c0392b', '#1e1e1e'];
      for (let i = 0; i < 5; i++) parts.push(box(w * 0.14, 0.12, 0.004, -w * 0.36 + i * w * 0.18, 0.95 + h * 0.62, 0.017, ink[i % 3]));
      for (let i = 0; i < 4; i++) parts.push(box(w * 0.05, 0.012, 0.004, -w * 0.27 + i * w * 0.18, 0.95 + h * 0.62, 0.018, ink[2]));
      parts.push(box(w * 0.5, 0.012, 0.004, -w * 0.1, 0.95 + h * 0.3, 0.018, ink[0]), box(w * 0.3, 0.012, 0.004, w * 0.05, 0.95 + h * 0.22, 0.018, ink[1]));
      break;
    }
    case 'access_gate': {
      // speed-gate pedestal: brushed steel cabinet, badge reader with a status light, glass flap
      const steel = pc(p, 'steel', '#b9bec6');
      parts.push(box(0.22, 1.0, d, 0, 0.5, 0, steel), box(0.24, 0.03, d + 0.02, 0, 1.015, 0, '#2a2c31'));
      parts.push(box(0.12, 0.02, 0.14, 0, 1.04, -d / 2 + 0.12, '#1a1a1d'));
      glow.push(box(0.08, 0.012, 0.03, 0, 1.055, -d / 2 + 0.06, pc(p, 'gateLight', '#3ddc84')));
      parts.push(box(0.01, 0.55, 0.42, 0.13, 0.78, 0, '#cfe3ee'));
      break;
    }
    case 'sofa': {
      const fab = pc(p, 'sofa', '#5b6b7a'), fab2 = pc(p, 'sofaDark', '#45525e');
      parts.push(box(w, 0.22, d, 0, 0.2, 0, fab2), box(w - 0.3, 0.16, d - 0.25, 0, 0.39, 0.06, fab));
      parts.push(box(w, 0.48, 0.22, 0, 0.6, d / 2 - 0.11, fab2));
      for (const sx of [-1, 1]) parts.push(box(0.16, 0.42, d, sx * (w / 2 - 0.08), 0.47, 0, fab2));
      const n = Math.max(2, Math.round((w - 0.3) / 0.7));
      for (let i = 0; i < n; i++) parts.push(box((w - 0.36) / n - 0.03, 0.34, 0.12, -w / 2 + 0.18 + ((w - 0.36) / n) * (i + 0.5), 0.62, d / 2 - 0.27, fab));
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) parts.push(box(0.05, 0.09, 0.05, sx * (w / 2 - 0.1), 0.045, sz * (d / 2 - 0.1), '#2a1d14'));
      parts.push(box(0.36, 0.3, 0.12, -w / 2 + 0.45, 0.6, d / 2 - 0.3, pc(p, 'cushion', '#c98a2e')));
      break;
    }
    case 'bed': {
      // single bed: wooden frame and headboard (at +Z), mattress, crumpled sheet, pillow, a phone charger cable
      parts.push(box(w, 0.3, d, 0, 0.15, 0, wood), box(w, 0.75, 0.06, 0, 0.62, d / 2 - 0.03, dark));
      parts.push(box(w - 0.08, 0.2, d - 0.1, 0, 0.4, -0.02, '#f2efe8'));
      parts.push(box(w - 0.1, 0.06, d * 0.55, 0.04, 0.52, -d * 0.18, pc(p, 'sheet', '#4f6d8f')));
      parts.push(box(w * 0.6, 0.12, 0.35, -w * 0.1, 0.56, d / 2 - 0.28, '#fbfaf6'));
      break;
    }
    case 'wardrobe': {
      const body = pc(p, 'wardrobe', '#c8b79c');
      parts.push(box(w, 2.0, d, 0, 1.0, 0, body), box(0.01, 1.9, 0.01, 0, 1.0, -d / 2 - 0.005, '#7d6c55'));
      for (const sx of [-1, 1]) parts.push(box(0.02, 0.22, 0.03, sx * 0.06, 1.05, -d / 2 - 0.02, '#8e8e92'));
      parts.push(box(w * 0.42, 0.75, 0.005, w * 0.24, 1.25, -d / 2 - 0.004, '#b7c4cc'));
      break;
    }
    case 'kitchen_counter': {
      // granite top over cabinets, steel sink, two-burner stove with a pressure cooker, a tiled splashback
      parts.push(box(w, 0.86, d, 0, 0.43, 0, pc(p, 'cabinet', '#8c6a4c')), box(w + 0.02, 0.04, d + 0.02, 0, 0.88, 0, pc(p, 'granite', '#2b2b2e')));
      parts.push(box(w, 0.6, 0.02, 0, 1.2, d / 2 - 0.01, pc(p, 'tile', '#dfe6e6')));
      parts.push(box(0.5, 0.02, 0.36, -w / 2 + 0.45, 0.905, 0, '#c9ccd0'), box(0.42, 0.015, 0.3, -w / 2 + 0.45, 0.895, 0, '#8d9196'));
      parts.push(box(0.6, 0.06, 0.38, w / 2 - 0.5, 0.93, 0, '#1d1d20'));
      for (const sx of [-1, 1]) parts.push(cyl(0.08, 0.08, 0.012, w / 2 - 0.5 + sx * 0.15, 0.965, 0, '#444', 12));
      parts.push(cyl(0.11, 0.11, 0.2, w / 2 - 0.65, 1.07, 0, '#b8bcc2', 14), cyl(0.03, 0.03, 0.08, w / 2 - 0.65, 1.2, 0, '#222', 8));
      for (let i = 0; i < Math.floor(w / 0.6); i++) parts.push(box(0.1, 0.015, 0.01, -w / 2 + 0.3 + i * 0.6, 0.7, -d / 2 - 0.005, '#d6d6d6'));
      break;
    }
    case 'fridge':
      parts.push(box(w, 1.65, d, 0, 0.825, 0, pc(p, 'fridge', '#d9dde0')), box(w, 0.01, 0.01, 0, 1.15, -d / 2 - 0.005, '#9aa0a6'));
      parts.push(box(0.03, 0.4, 0.04, w / 2 - 0.08, 1.35, -d / 2 - 0.02, '#9aa0a6'), box(0.03, 0.3, 0.04, w / 2 - 0.08, 0.85, -d / 2 - 0.02, '#9aa0a6'));
      parts.push(box(0.12, 0.08, 0.005, -0.1, 1.4, -d / 2 - 0.004, '#e8b425'), box(0.09, 0.11, 0.005, 0.08, 1.3, -d / 2 - 0.004, '#c0392b'));
      break;
    case 'storage_cabinet':
      parts.push(box(w, 1.05, d, 0, 0.525, 0, pc(p, 'cabinetGrey', '#a6abb1')), box(0.005, 0.95, 0.01, 0, 0.52, -d / 2 - 0.004, '#6e7379'));
      for (let i = 0; i < 6; i++) parts.push(box(0.06 + (i % 3) * 0.02, 0.3, 0.22, -w / 2 + 0.15 + i * 0.12, 1.2, 0, ['#2f5fb3', '#c0392b', '#2b2b2e'][i % 3]));
      break;
  }
  return { lit: merge(parts), glow: merge(glow) };
}

// ---------- structure ----------

export function slabGeometries(footprint: Vec2[], holes: Vec2[][], elevation: number): { body: THREE.BufferGeometry; top: THREE.BufferGeometry } {
  const mk = () => {
    const shape = new THREE.Shape(footprint.map(([x, z]) => new THREE.Vector2(x, -z)));
    for (const h of holes) shape.holes.push(new THREE.Path(h.map(([x, z]) => new THREE.Vector2(x, -z))));
    return shape;
  };
  const depth = 0.25;
  const body = new THREE.ExtrudeGeometry(mk(), { depth, bevelEnabled: false });
  body.rotateX(-Math.PI / 2);
  body.translate(0, elevation - depth, 0);
  const top = new THREE.ShapeGeometry(mk());
  top.rotateX(-Math.PI / 2);
  top.translate(0, elevation + 0.02, 0);
  return { body, top };
}

function rail(a: Vec2, b: Vec2, y: number, color: THREE.ColorRepresentation, out: THREE.BufferGeometry[]) {
  out.push(wallBox(a, b, y + 0.95, y + 1.02, 0.05, color), wallBox(a, b, y + 0.45, y + 0.5, 0.04, color));
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const n = Math.max(1, Math.round(len / 1.3));
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    out.push(box(0.05, 1.0, 0.05, a[0] + (b[0] - a[0]) * t, y + 0.5, a[1] + (b[1] - a[1]) * t, color));
  }
}

export interface StructureOut { lit: THREE.BufferGeometry[]; glass: THREE.BufferGeometry[] }

export function envelopeGeometry(pieces: { solid: WallPiece[]; glass: WallPiece[] }, floor: FloorDef, p: Palette): StructureOut {
  const lit: THREE.BufferGeometry[] = [];
  const glass: THREE.BufferGeometry[] = [];
  const e = floor.elevation;
  const railed = floor.openAir && floor.edge === 'railing';
  if (!railed) for (const s of pieces.solid) lit.push(wallBox(s.a, s.b, e + s.y0, e + s.y1, 0.3, floor.surface.wall));
  for (const g of pieces.glass) {
    glass.push(wallBox(g.a, g.b, e + g.y0, e + g.y1, 0.04, pc(p, 'glass', '#9fc4d8')));
    // frame
    const frame = pc(p, 'woodDark', '#3f2a1a');
    lit.push(wallBox(g.a, g.b, e + g.y0 - 0.04, e + g.y0, 0.34, frame), wallBox(g.a, g.b, e + g.y1, e + g.y1 + 0.04, 0.34, frame));
    const mid: Vec2 = [(g.a[0] + g.b[0]) / 2, (g.a[1] + g.b[1]) / 2];
    lit.push(wallBox(mid, [mid[0] + (g.b[0] - g.a[0]) * 0.01, mid[1] + (g.b[1] - g.a[1]) * 0.01], e + g.y0, e + g.y1, 0.34, frame));
  }
  if (railed) {
    // low white plinth with a dark iron railing on it (top rail, bottom rail, close balusters); replaces the solid parapet
    const iron = pc(p, 'rail', '#2b2b30');
    for (const s of pieces.solid) {
      lit.push(wallBox(s.a, s.b, e, e + 0.3, 0.3, floor.surface.wall), wallBox(s.a, s.b, e + 0.3, e + 0.33, 0.34, '#d9d6cd'));
      lit.push(wallBox(s.a, s.b, e + 1.0, e + 1.06, 0.07, iron), wallBox(s.a, s.b, e + 0.38, e + 0.41, 0.04, iron));
      const len = Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]);
      const n = Math.max(1, Math.round(len / 0.14));
      for (let i = 0; i <= n; i++) {
        const t = i / n;
        lit.push(box(0.022, 0.68, 0.022, s.a[0] + (s.b[0] - s.a[0]) * t, e + 0.67, s.a[1] + (s.b[1] - s.a[1]) * t, iron));
      }
    }
  } else if (floor.openAir) {
    // parapet cap
    for (const s of pieces.solid) lit.push(wallBox(s.a, s.b, e + s.y1, e + s.y1 + 0.05, 0.4, pc(p, 'woodDark', '#3f2a1a')));
  }
  return { lit, glass };
}

export function partitionGeometry(w: WallDef, floor: FloorDef, p: Palette, glassOut?: THREE.BufferGeometry[]): THREE.BufferGeometry[] {
  const e = floor.elevation;
  const out: THREE.BufferGeometry[] = [];
  if (w.kind === 'railing') { rail(w.a, w.b, e, pc(p, 'rail', '#2b2b30'), out); return out; }
  if (w.kind === 'glass') {
    // full-height glazed office partition: slim aluminium head, base and mullions every ~1.2 m, a frosted band at eye height
    const al = pc(p, 'aluminium', '#9da3aa');
    glassOut?.push(wallBox(w.a, w.b, e + 0.06, e + w.height - 0.05, 0.02, pc(p, 'glass', '#9fc4d8')));
    out.push(wallBox(w.a, w.b, e, e + 0.06, 0.07, al), wallBox(w.a, w.b, e + w.height - 0.05, e + w.height, 0.07, al));
    out.push(wallBox(w.a, w.b, e + 1.2, e + 1.5, 0.025, pc(p, 'frost', '#e9eef0')));
    const len = Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]);
    const n = Math.max(1, Math.round(len / 1.2));
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      out.push(box(0.05, w.height, 0.07, w.a[0] + (w.b[0] - w.a[0]) * t, e + w.height / 2, w.a[1] + (w.b[1] - w.a[1]) * t, al));
    }
    return out;
  }
  out.push(wallBox(w.a, w.b, e, e + w.height, w.thickness, floor.surface.wall));
  if (w.kind === 'door_closed' && w.doorAt !== undefined) {
    const dw = w.doorWidth ?? 0.9;
    const horizontal = Math.abs(w.b[0] - w.a[0]) >= Math.abs(w.b[1] - w.a[1]);
    const zOff = w.thickness / 2 + 0.02;
    // closed door slab on the customer (+Z) face, with a plain blank plate above it (no invented signage)
    if (horizontal) {
      out.push(box(dw, 2.1, 0.05, w.doorAt, e + 1.05, w.a[1] + zOff, pc(p, 'door', '#3a3a40')));
      out.push(box(0.4, 0.14, 0.02, w.doorAt, e + 2.3, w.a[1] + zOff, '#d8d2c4'));
      out.push(box(0.05, 0.12, 0.07, w.doorAt + dw / 2 - 0.12, e + 1.0, w.a[1] + zOff + 0.03, '#b9b4a8'));
    }
  }
  return out;
}

export function connectorGeometry(c: ConnectorDef, v: VenueDef, p: Palette): THREE.BufferGeometry[] {
  const lo = v.floors.find((f) => f.id === c.fromFloor)!;
  const hi = v.floors.find((f) => f.id === c.toFloor)!;
  const ax = connectorAxis(c);
  const rise = hi.elevation - lo.elevation;
  const out: THREE.BufferGeometry[] = [];
  const stepRun = ax.len / c.steps, stepRise = rise / c.steps;
  const wood = pc(p, 'wood', '#6b4423'), dark = pc(p, 'woodDark', '#3f2a1a'), metal = pc(p, 'rail', '#2b2b30');
  const ang = Math.atan2(-ax.uz, ax.ux);
  for (let i = 0; i < c.steps; i++) {
    const t = (i + 0.5) / c.steps;
    const cx = c.bottom[0] + ax.ux * ax.len * t, cz = c.bottom[1] + ax.uz * ax.len * t;
    const top = lo.elevation + stepRise * (i + 0.5); // ramp height at the step middle, so feet and treads agree
    const h = top - lo.elevation;
    const g = new THREE.BoxGeometry(stepRun, h, c.width);
    g.rotateY(ang);
    g.translate(cx, lo.elevation + h / 2, cz);
    out.push(tint(g, i % 2 ? wood : dark));
  }
  // stringers + handrails on both sides
  for (const s of [1, -1]) {
    const ox = ax.nx * (c.width / 2 + 0.05) * s, oz = ax.nz * (c.width / 2 + 0.05) * s;
    const a3 = new THREE.Vector3(c.bottom[0] + ox, lo.elevation + 0.95, c.bottom[1] + oz);
    const b3 = new THREE.Vector3(c.top[0] + ox, hi.elevation + 0.95, c.top[1] + oz);
    const dir = b3.clone().sub(a3);
    const len = dir.length();
    const g = new THREE.BoxGeometry(0.05, 0.05, len);
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir.clone().normalize());
    g.applyMatrix4(new THREE.Matrix4().compose(a3.clone().add(b3).multiplyScalar(0.5), q, new THREE.Vector3(1, 1, 1)));
    out.push(tint(g, metal));
    const n = Math.max(2, Math.round(ax.len / 1.2));
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      out.push(box(0.04, 0.95, 0.04, c.bottom[0] + ox + ax.ux * ax.len * t, lo.elevation + rise * t + 0.475, c.bottom[1] + oz + ax.uz * ax.len * t, metal));
    }
  }
  return out;
}

/** Rails around the opening a connector leaves in the upper floor (built into that floor). */
export function holeRailGeometry(c: ConnectorDef, hi: FloorDef, p: Palette): THREE.BufferGeometry[] {
  const out: THREE.BufferGeometry[] = [];
  const metal = pc(p, 'rail', '#2b2b30');
  const ax = connectorAxis(c);
  const hw = c.width / 2 + 0.05;
  const e = hi.elevation;
  // low end of the opening
  rail([c.bottom[0] - ax.nx * hw, c.bottom[1] - ax.nz * hw], [c.bottom[0] + ax.nx * hw, c.bottom[1] + ax.nz * hw], e, metal, out);
  // sides are the stair handrails (already built), nothing more
  return out;
}

