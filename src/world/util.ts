import * as THREE from 'three';
import type { Vec2 } from '../core/types';

export type RGB = [number, number, number];
export type P3 = [number, number, number];

export function mulberry32(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Deterministic float 0..1 from two integers. */
export function hash2(x: number, y: number): number {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

const tmpC = new THREE.Color();
/** sRGB hex -> linear working-space rgb (vertex colours are interpreted as linear by three). */
export function rgb(hex: number): RGB {
  tmpC.setHex(hex);
  return [tmpC.r, tmpC.g, tmpC.b];
}
export function parseColour(s: string): RGB | undefined {
  try {
    tmpC.set(s);
    return [tmpC.r, tmpC.g, tmpC.b];
  } catch {
    return undefined;
  }
}
export function mixC(a: RGB, b: RGB, t: number): RGB {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}
export function scaleC(a: RGB, f: number): RGB {
  return [a[0] * f, a[1] * f, a[2] * f];
}

export function signedArea(ring: Vec2[]): number {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
  return a / 2;
}

/** Reusable vertex template (positions relative to origin, y up). */
export interface Template {
  pos: Float32Array;
  nor: Float32Array;
  col: Float32Array;
  prop: Float32Array; // sway, glow, texture code per vertex
  uv: Float32Array;
  idx: Uint32Array;
}

export interface BuilderOpts {
  uv?: boolean; // 2 floats
  ab?: boolean; // 4 floats
  prop?: boolean; // 3 floats: sway, glow, texture code (see materials.ts propsMaterial)
  surf?: boolean; // 1 float: ground surface id (see materials.ts SURF)
  /** attribute name for uv (default aWuv) */
  uvName?: string;
}

/** Flat-shaded merged geometry builder (every face has its own vertices). */
export class MeshBuilder {
  pos: number[] = [];
  nor: number[] = [];
  col: number[] = [];
  idx: number[] = [];
  uv: number[] | undefined;
  ab: number[] | undefined;
  prp: number[] | undefined;
  srf: number[] | undefined;
  /** extras attached to every vertex pushed next */
  curAB: [number, number, number, number] = [0, 0, 0, 0];
  curProp: [number, number, number] = [0, 0, 0];
  curSurf = 0;
  private uvName: string;

  constructor(opts: BuilderOpts = {}) {
    if (opts.uv) this.uv = [];
    if (opts.ab) this.ab = [];
    if (opts.prop) this.prp = [];
    if (opts.surf) this.srf = [];
    this.uvName = opts.uvName ?? 'aWuv';
  }

  get vertexCount() {
    return this.pos.length / 3;
  }

  vert(x: number, y: number, z: number, nx: number, ny: number, nz: number, c: RGB, u = 0, w = 0): number {
    const i = this.pos.length / 3;
    this.pos.push(x, y, z);
    this.nor.push(nx, ny, nz);
    this.col.push(c[0], c[1], c[2]);
    if (this.uv) this.uv.push(u, w);
    if (this.ab) this.ab.push(this.curAB[0], this.curAB[1], this.curAB[2], this.curAB[3]);
    if (this.prp) this.prp.push(this.curProp[0], this.curProp[1], this.curProp[2]);
    if (this.srf) this.srf.push(this.curSurf);
    return i;
  }

  /** Quad a,b,c,d counter-clockwise seen from the front. */
  quad(a: P3, b: P3, c: P3, d: P3, col: RGB, uvs?: [number, number][], colTop?: RGB): void {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = d[0] - a[0], vy = d[1] - a[1], vz = d[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l; ny /= l; nz /= l;
    const ct = colTop ?? col;
    const i0 = this.vert(a[0], a[1], a[2], nx, ny, nz, col, uvs?.[0][0], uvs?.[0][1]);
    this.vert(b[0], b[1], b[2], nx, ny, nz, col, uvs?.[1][0], uvs?.[1][1]);
    this.vert(c[0], c[1], c[2], nx, ny, nz, ct, uvs?.[2][0], uvs?.[2][1]);
    this.vert(d[0], d[1], d[2], nx, ny, nz, ct, uvs?.[3][0], uvs?.[3][1]);
    this.idx.push(i0, i0 + 1, i0 + 2, i0, i0 + 2, i0 + 3);
  }

  /** Quad that is flipped if needed so its normal points along (fx,fy,fz). */
  quadF(a: P3, b: P3, c: P3, d: P3, col: RGB, fx: number, fy: number, fz: number, colTop?: RGB): void {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = d[0] - a[0], vy = d[1] - a[1], vz = d[2] - a[2];
    const dot = (uy * vz - uz * vy) * fx + (uz * vx - ux * vz) * fy + (ux * vy - uy * vx) * fz;
    if (dot >= 0) this.quad(a, b, c, d, col, undefined, colTop);
    else this.quad(a, d, c, b, col, undefined, colTop ? col : undefined);
  }

  tri(a: P3, b: P3, c: P3, col: RGB): void {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l; ny /= l; nz /= l;
    const i0 = this.vert(a[0], a[1], a[2], nx, ny, nz, col);
    this.vert(b[0], b[1], b[2], nx, ny, nz, col);
    this.vert(c[0], c[1], c[2], nx, ny, nz, col);
    this.idx.push(i0, i0 + 1, i0 + 2);
  }

  /** Axis-aligned-then-rotated box standing on y0 (no bottom face). */
  box(cx: number, y0: number, cz: number, sx: number, sy: number, sz: number, col: RGB, rotY = 0, colTop?: RGB): void {
    const c = Math.cos(rotY), s = Math.sin(rotY);
    const hx = sx / 2, hz = sz / 2;
    const corner = (lx: number, lz: number, y: number): P3 => [cx + lx * c + lz * s, y, cz - lx * s + lz * c];
    const y1 = y0 + sy;
    const a = corner(-hx, -hz, y0), b = corner(hx, -hz, y0), cc = corner(hx, hz, y0), d = corner(-hx, hz, y0);
    const a1 = corner(-hx, -hz, y1), b1 = corner(hx, -hz, y1), c1 = corner(hx, hz, y1), d1 = corner(-hx, hz, y1);
    const top = colTop ?? col;
    this.quad(b, a, a1, b1, col); // -z
    this.quad(cc, b, b1, c1, col); // +x
    this.quad(d, cc, c1, d1, col); // +z
    this.quad(a, d, d1, a1, col); // -x
    this.quad(a1, d1, c1, b1, top); // +y
  }

  /** Tapered prism (cylinder-ish) with flat sides and optional top cap. */
  prism(cx: number, y0: number, cz: number, r0: number, r1: number, h: number, seg: number, col: RGB, colTop?: RGB, cap = true, lean: [number, number] = [0, 0]): void {
    const ct = colTop ?? col;
    const ring = (r: number, y: number, ox: number, oz: number, k: number): P3 => {
      const a = (k / seg) * Math.PI * 2;
      return [cx + ox + Math.cos(a) * r, y, cz + oz + Math.sin(a) * r];
    };
    for (let k = 0; k < seg; k++) {
      const a = ring(r0, y0, 0, 0, k), b = ring(r0, y0, 0, 0, k + 1);
      const c = ring(r1, y0 + h, lean[0], lean[1], k + 1), d = ring(r1, y0 + h, lean[0], lean[1], k);
      // outward = counter-clockwise from outside: b->a order depends on angle direction
      this.quad(b, a, d, c, col, undefined, ct);
    }
    if (cap && r1 > 0.001) {
      const top: P3[] = [];
      for (let k = 0; k < seg; k++) top.push(ring(r1, y0 + h, lean[0], lean[1], k));
      const centre: P3 = [cx + lean[0], y0 + h, cz + lean[1]];
      for (let k = 0; k < seg; k++) this.tri(centre, top[(k + 1) % seg], top[k], ct);
    }
  }

  toTemplate(): Template {
    return {
      pos: new Float32Array(this.pos),
      nor: new Float32Array(this.nor),
      col: new Float32Array(this.col),
      prop: new Float32Array(this.prp ?? new Array(this.pos.length).fill(0)),
      uv: new Float32Array(this.uv ?? new Array((this.pos.length / 3) * 2).fill(0)),
      idx: new Uint32Array(this.idx),
    };
  }

  /** Append a template with yaw rotation, translation, per-axis scale, and colour tint. */
  append(t: Template, x: number, y: number, z: number, yaw = 0, sx = 1, sy = sx, sz = sx, tint?: RGB): void {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const base = this.pos.length / 3;
    const n = t.pos.length / 3;
    for (let i = 0; i < n; i++) {
      const px = t.pos[i * 3] * sx, py = t.pos[i * 3 + 1] * sy, pz = t.pos[i * 3 + 2] * sz;
      this.pos.push(x + px * c + pz * s, y + py, z - px * s + pz * c);
      const nx = t.nor[i * 3], nz = t.nor[i * 3 + 2];
      this.nor.push(nx * c + nz * s, t.nor[i * 3 + 1], -nx * s + nz * c);
      if (tint) this.col.push(t.col[i * 3] * tint[0], t.col[i * 3 + 1] * tint[1], t.col[i * 3 + 2] * tint[2]);
      else this.col.push(t.col[i * 3], t.col[i * 3 + 1], t.col[i * 3 + 2]);
      if (this.uv) this.uv.push(t.uv[i * 2], t.uv[i * 2 + 1]);
      if (this.ab) this.ab.push(this.curAB[0], this.curAB[1], this.curAB[2], this.curAB[3]);
      if (this.prp) this.prp.push(t.prop[i * 3], t.prop[i * 3 + 1], t.prop[i * 3 + 2]);
      if (this.srf) this.srf.push(this.curSurf);
    }
    for (let i = 0; i < t.idx.length; i++) this.idx.push(base + t.idx[i]);
  }

  toGeometry(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.pos), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(this.nor), 3));
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(this.col), 3));
    if (this.uv) g.setAttribute(this.uvName, new THREE.BufferAttribute(new Float32Array(this.uv), 2));
    if (this.ab) g.setAttribute('aB', new THREE.BufferAttribute(new Float32Array(this.ab), 4));
    if (this.prp) g.setAttribute('aProp', new THREE.BufferAttribute(new Float32Array(this.prp), 3));
    if (this.srf) g.setAttribute('aSurf', new THREE.BufferAttribute(new Float32Array(this.srf), 1));
    g.setIndex(new THREE.BufferAttribute(new Uint32Array(this.idx), 1));
    g.computeBoundingSphere();
    g.computeBoundingBox();
    return g;
  }
}

/** Small spatial bin store (16 m bins) for per-cell point/box queries. */
export class Bins<T> {
  private m = new Map<number, T[]>();
  constructor(private size = 16) {}
  private k(bx: number, bz: number) {
    return bx * 65536 + bz;
  }
  add(x0: number, z0: number, x1: number, z1: number, item: T) {
    const s = this.size;
    for (let bx = Math.floor(x0 / s); bx <= Math.floor(x1 / s); bx++)
      for (let bz = Math.floor(z0 / s); bz <= Math.floor(z1 / s); bz++) {
        const k = this.k(bx, bz);
        const a = this.m.get(k);
        if (a) a.push(item);
        else this.m.set(k, [item]);
      }
  }
  at(x: number, z: number): T[] | undefined {
    return this.m.get(this.k(Math.floor(x / this.size), Math.floor(z / this.size)));
  }
  /** items in the bins overlapping the square around (x,z) with half-size r (may contain duplicates). */
  near(x: number, z: number, r: number): T[] {
    const s = this.size;
    const out: T[] = [];
    for (let bx = Math.floor((x - r) / s); bx <= Math.floor((x + r) / s); bx++)
      for (let bz = Math.floor((z - r) / s); bz <= Math.floor((z + r) / s); bz++) {
        const a = this.m.get(this.k(bx, bz));
        if (a) for (const it of a) out.push(it);
      }
    return out;
  }
}

export function distPointSeg(px: number, pz: number, ax: number, az: number, bx: number, bz: number): { d: number; t: number; x: number; z: number } {
  const dx = bx - ax, dz = bz - az;
  const l2 = dx * dx + dz * dz || 1e-9;
  let t = ((px - ax) * dx + (pz - az) * dz) / l2;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const x = ax + dx * t, z = az + dz * t;
  return { d: Math.hypot(px - x, pz - z), t, x, z };
}

export function yawFor(dx: number, dz: number): number {
  return Math.atan2(-dz, dx);
}
