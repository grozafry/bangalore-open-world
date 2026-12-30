import * as THREE from 'three';
import { sharedUniforms } from '../core/context';

/** Tiny flat-shaded mesh builder: boxes / tapered boxes with per-vertex colour, tint flag and glow. */
export type RGB = [number, number, number];
export type V3 = [number, number, number];

export class MeshBuilder {
  pos: number[] = [];
  nor: number[] = [];
  col: number[] = [];
  tint: number[] = [];
  glow: number[] = [];
  /** When true, primitives are emitted inside-out (normals point inward): used for cabin linings seen through window holes. */
  inv = false;

  /** corners: 0-3 bottom ring, 4-7 top ring (same winding). */
  hex(c: number[][], colour: RGB, tint = 0, glow: RGB = [0, 0, 0]) {
    const cx = c.reduce((a, p) => a + p[0], 0) / 8;
    const cy = c.reduce((a, p) => a + p[1], 0) / 8;
    const cz = c.reduce((a, p) => a + p[2], 0) / 8;
    const faces = [[0, 1, 2, 3], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];
    for (const f of faces) {
      const a = c[f[0]], b = c[f[1]], d = c[f[2]], e = c[f[3]];
      const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
      const vx = d[0] - a[0], vy = d[1] - a[1], vz = d[2] - a[2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const fx = (a[0] + b[0] + d[0] + e[0]) / 4 - cx, fy = (a[1] + b[1] + d[1] + e[1]) / 4 - cy, fz = (a[2] + b[2] + d[2] + e[2]) / 4 - cz;
      const flip = (nx * fx + ny * fy + nz * fz < 0) !== this.inv;
      const l = Math.hypot(nx, ny, nz) || 1;
      nx /= l; ny /= l; nz /= l;
      if (flip) { nx = -nx; ny = -ny; nz = -nz; }
      const tri = flip ? [[a, e, d], [a, d, b]] : [[a, b, d], [a, d, e]];
      for (const t of tri) for (const p of t) {
        this.pos.push(p[0], p[1], p[2]);
        this.nor.push(nx, ny, nz);
        this.col.push(colour[0], colour[1], colour[2]);
        this.tint.push(tint);
        this.glow.push(glow[0], glow[1], glow[2]);
      }
    }
  }

  /** Axis-aligned box centred at (x,y,z) with size (sx,sy,sz). */
  box(x: number, y: number, z: number, sx: number, sy: number, sz: number, colour: RGB, tint = 0, glow?: RGB) {
    this.taper(y - sy / 2, y + sy / 2, x, z, sx, sz, x, z, sx, sz, colour, tint, glow);
  }

  /** Box whose bottom rect (centre x0,z0 size w0 x l0 at y0) differs from the top rect (y1). */
  taper(y0: number, y1: number, x0: number, z0: number, w0: number, l0: number, x1: number, z1: number, w1: number, l1: number, colour: RGB, tint = 0, glow?: RGB) {
    const r = (x: number, z: number, w: number, l: number, y: number) => [
      [x - w / 2, y, z - l / 2], [x + w / 2, y, z - l / 2], [x + w / 2, y, z + l / 2], [x - w / 2, y, z + l / 2],
    ];
    this.hex([...r(x0, z0, w0, l0, y0), ...r(x1, z1, w1, l1, y1)], colour, tint, glow);
  }

  /** One triangle; winding is fixed to agree with the given vertex normals (negated when `inv`). */
  tri(a: V3, b: V3, c: V3, na: V3, nb: V3, nc: V3, colour: RGB, tint = 0, glow: RGB = [0, 0, 0]) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx;
    const sg = this.inv ? -1 : 1;
    let A = a, B = b, C = c, NA = na, NB = nb, NC = nc;
    if (sg * (fx * (na[0] + nb[0] + nc[0]) + fy * (na[1] + nb[1] + nc[1]) + fz * (na[2] + nb[2] + nc[2])) < 0) { B = c; C = b; NB = nc; NC = nb; }
    for (const [p, n] of [[A, NA], [B, NB], [C, NC]] as [V3, V3][]) {
      this.pos.push(p[0], p[1], p[2]);
      this.nor.push(n[0] * sg, n[1] * sg, n[2] * sg);
      this.col.push(colour[0], colour[1], colour[2]);
      this.tint.push(tint);
      this.glow.push(glow[0], glow[1], glow[2]);
    }
  }

  /** Box rotated about X through its centre (seat backs, steering wheel...). */
  tbox(x: number, y: number, z: number, sx: number, sy: number, sz: number, rotX: number, colour: RGB, tint = 0, glow?: RGB) {
    const c = Math.cos(rotX), s = Math.sin(rotX);
    const pts: number[][] = [];
    for (const yy of [-sy / 2, sy / 2]) for (const [xx, zz] of [[-sx / 2, -sz / 2], [sx / 2, -sz / 2], [sx / 2, sz / 2], [-sx / 2, sz / 2]]) {
      pts.push([x + xx, y + yy * c - zz * s, z + yy * s + zz * c]);
    }
    this.hex(pts, colour, tint, glow);
  }

  /** Ellipsoid (optionally only the polar band t0..t1, radians from +Y). */
  sphere(cx: number, cy: number, cz: number, rx: number, ry: number, rz: number, sw: number, sh: number, colour: RGB, tint = 0, glow?: RGB, t0 = 0, t1 = Math.PI) {
    const P = (i: number, j: number): [V3, V3] => {
      const th = t0 + ((t1 - t0) * i) / sh, ph = (Math.PI * 2 * j) / sw;
      const dx = Math.sin(th) * Math.cos(ph), dy = Math.cos(th), dz = Math.sin(th) * Math.sin(ph);
      const nx = dx / rx, ny = dy / ry, nz = dz / rz, l = Math.hypot(nx, ny, nz) || 1;
      return [[cx + rx * dx, cy + ry * dy, cz + rz * dz], [nx / l, ny / l, nz / l]];
    };
    for (let i = 0; i < sh; i++) for (let j = 0; j < sw; j++) {
      const a = P(i, j), b = P(i + 1, j), c = P(i + 1, j + 1), d = P(i, j + 1);
      if (!(t0 <= 0 && i === 0)) this.tri(a[0], b[0], c[0], a[1], b[1], c[1], colour, tint, glow);
      if (!(t1 >= Math.PI && i === sh - 1)) this.tri(a[0], c[0], d[0], a[1], c[1], d[1], colour, tint, glow);
    }
  }

  private basis(d: V3): [V3, V3] {
    const up: V3 = Math.abs(d[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
    let ux = d[1] * up[2] - d[2] * up[1], uy = d[2] * up[0] - d[0] * up[2], uz = d[0] * up[1] - d[1] * up[0];
    const l = Math.hypot(ux, uy, uz) || 1; ux /= l; uy /= l; uz /= l;
    return [[ux, uy, uz], [d[1] * uz - d[2] * uy, d[2] * ux - d[0] * uz, d[0] * uy - d[1] * ux]];
  }

  /** Flat disc facing (nx,ny,nz). */
  disc(cx: number, cy: number, cz: number, nx: number, ny: number, nz: number, r: number, seg: number, colour: RGB, tint = 0, glow?: RGB) {
    const n: V3 = [nx, ny, nz];
    const [u, w] = this.basis(n);
    for (let k = 0; k < seg; k++) {
      const a0 = (k / seg) * Math.PI * 2, a1 = ((k + 1) / seg) * Math.PI * 2;
      const p = (a: number): V3 => [cx + r * (Math.cos(a) * u[0] + Math.sin(a) * w[0]), cy + r * (Math.cos(a) * u[1] + Math.sin(a) * w[1]), cz + r * (Math.cos(a) * u[2] + Math.sin(a) * w[2])];
      this.tri([cx, cy, cz], p(a0), p(a1), n, n, n, colour, tint, glow);
    }
  }

  /** Tapered cylinder between two points (limbs, wheels, tubes). Smooth radial normals. */
  limb(p0: V3, p1: V3, r0: number, r1: number, seg: number, colour: RGB, tint = 0, glow?: RGB, cap0 = true, cap1 = true) {
    const dx = p1[0] - p0[0], dy = p1[1] - p0[1], dz = p1[2] - p0[2];
    const len = Math.hypot(dx, dy, dz) || 1;
    const d: V3 = [dx / len, dy / len, dz / len];
    const [u, w] = this.basis(d);
    const ring = (p: V3, r: number, a: number): V3 => [p[0] + r * (Math.cos(a) * u[0] + Math.sin(a) * w[0]), p[1] + r * (Math.cos(a) * u[1] + Math.sin(a) * w[1]), p[2] + r * (Math.cos(a) * u[2] + Math.sin(a) * w[2])];
    const nrm = (a: number): V3 => [Math.cos(a) * u[0] + Math.sin(a) * w[0], Math.cos(a) * u[1] + Math.sin(a) * w[1], Math.cos(a) * u[2] + Math.sin(a) * w[2]];
    for (let k = 0; k < seg; k++) {
      const a0 = (k / seg) * Math.PI * 2, a1 = ((k + 1) / seg) * Math.PI * 2;
      const A = ring(p0, r0, a0), B = ring(p0, r0, a1), C = ring(p1, r1, a1), D = ring(p1, r1, a0);
      const n0 = nrm(a0), n1 = nrm(a1);
      this.tri(A, B, C, n0, n1, n1, colour, tint, glow);
      this.tri(A, C, D, n0, n1, n0, colour, tint, glow);
    }
    if (cap0) this.disc(p0[0], p0[1], p0[2], -d[0], -d[1], -d[2], r0, seg, colour, tint, glow);
    if (cap1) this.disc(p1[0], p1[1], p1[2], d[0], d[1], d[2], r1, seg, colour, tint, glow);
  }

  /**
   * Rounded body loft along Z (sections ordered front to back, local -Z = front). Each section is a chamfered
   * rectangle: width w, from yb to yt, corner radius c. Smooth shaded. Cap flags close the first/last section.
   */
  loft(secs: { z: number; w: number; yb: number; yt: number; c?: number; wt?: number }[], colour: RGB, tint = 0, glow?: RGB, capFront = true, capBack = true) {
    const N: V3[] = [[1, -0.3, 0], [1, 0.3, 0], [0.25, 1, 0], [-0.25, 1, 0], [-1, 0.3, 0], [-1, -0.3, 0], [-0.25, -1, 0], [0.25, -1, 0]];
    const nn = N.map((n) => { const l = Math.hypot(n[0], n[1]); return [n[0] / l, n[1] / l, 0] as V3; });
    const ringAt = (s: { z: number; w: number; yb: number; yt: number; c?: number; wt?: number }): V3[] => {
      const c = Math.min(s.c ?? 0.12, s.w / 4, (s.yt - s.yb) / 3), h = s.w / 2, ht = (s.wt ?? s.w) / 2;
      return [[h, s.yb + c, s.z], [ht, s.yt - c, s.z], [ht - c, s.yt, s.z], [-ht + c, s.yt, s.z], [-ht, s.yt - c, s.z], [-h, s.yb + c, s.z], [-h + c, s.yb, s.z], [h - c, s.yb, s.z]];
    };
    const rings = secs.map(ringAt);
    for (let k = 0; k + 1 < rings.length; k++) {
      for (let i = 0; i < 8; i++) {
        const j = (i + 1) % 8;
        this.tri(rings[k][i], rings[k][j], rings[k + 1][j], nn[i], nn[j], nn[j], colour, tint, glow);
        this.tri(rings[k][i], rings[k + 1][j], rings[k + 1][i], nn[i], nn[j], nn[i], colour, tint, glow);
      }
    }
    const cap = (r: V3[], s: { yb: number; yt: number; z: number }, nz: number) => {
      const c: V3 = [0, (s.yb + s.yt) / 2, s.z], n: V3 = [0, 0, nz];
      for (let i = 0; i < 8; i++) this.tri(c, r[i], r[(i + 1) % 8], n, n, n, colour, tint, glow);
    };
    if (capFront) cap(rings[0], secs[0], -1);
    if (capBack) cap(rings[rings.length - 1], secs[secs.length - 1], 1);
  }

  /** Smooth parametric surface (u along the first axis, v along the second), n x m quads. `sign` flips the facing. */
  surface(nu: number, nv: number, f: (u: number, v: number) => V3, colour: RGB, tint = 0, sign = 1, glow?: RGB) {
    const e = 1e-3;
    const P = (i: number, j: number): [V3, V3] => {
      const u = i / nu, v = j / nv;
      const p = f(u, v), pu = f(Math.min(1, u + e), v), pv = f(u, Math.min(1, v + e));
      const pu0 = f(Math.max(0, u - e), v), pv0 = f(u, Math.max(0, v - e));
      const du: V3 = [pu[0] - pu0[0], pu[1] - pu0[1], pu[2] - pu0[2]], dv: V3 = [pv[0] - pv0[0], pv[1] - pv0[1], pv[2] - pv0[2]];
      let nx = du[1] * dv[2] - du[2] * dv[1], ny = du[2] * dv[0] - du[0] * dv[2], nz = du[0] * dv[1] - du[1] * dv[0];
      const l = Math.hypot(nx, ny, nz) || 1;
      nx = (sign * nx) / l; ny = (sign * ny) / l; nz = (sign * nz) / l;
      return [p, [nx, ny, nz]];
    };
    for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
      const a = P(i, j), b = P(i + 1, j), c = P(i + 1, j + 1), d = P(i, j + 1);
      this.tri(a[0], b[0], c[0], a[1], b[1], c[1], colour, tint, glow);
      this.tri(a[0], c[0], d[0], a[1], c[1], d[1], colour, tint, glow);
    }
  }

  /** Flat quad a,b,c,d (counter-clockwise seen from the facing side). */
  quad(a: V3, b: V3, c: V3, d: V3, colour: RGB, tint = 0, glow?: RGB, outward?: V3) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = d[0] - a[0], vy = d[1] - a[1], vz = d[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
    if (outward && nx * outward[0] + ny * outward[1] + nz * outward[2] < 0) { nx = -nx; ny = -ny; nz = -nz; }
    const n: V3 = [nx, ny, nz];
    this.tri(a, b, c, n, n, n, colour, tint, glow);
    this.tri(a, c, d, n, n, n, colour, tint, glow);
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute('aTint', new THREE.Float32BufferAttribute(this.tint, 1));
    g.setAttribute('aGlow', new THREE.Float32BufferAttribute(this.glow, 3));
    g.computeBoundingSphere();
    return g;
  }
}

const cache: Record<string, THREE.MeshLambertMaterial> = {};

/**
 * One lit material for every vehicle. Vertex colour is the fixed colour; aTint 1 multiplies by the instance
 * colour, aTint 2 by a channel-rotated instance colour (rider shirt); aGlow adds emissive scaled by uNight.
 */
export function vehicleMat(glow = true): THREE.MeshLambertMaterial {
  const key = glow ? 'g' : 'n';
  if (cache[key]) return cache[key];
  const m = new THREE.MeshLambertMaterial({ vertexColors: true, transparent: true });
  m.onBeforeCompile = (s) => {
    s.uniforms.uNight = sharedUniforms.uNight;
    s.vertexShader = s.vertexShader
      .replace('#include <begin_vertex>', `#include <begin_vertex>
#ifdef USE_INSTANCING_COLOR
if (aTint > 2.5 && aTint < 4.5 && instanceColor.r < 0.0) transformed = vec3(0.0);
#endif`)
      .replace('#include <common>', '#include <common>\nattribute float aTint;\nattribute vec3 aGlow;\nvarying vec3 vGlow;\nvarying float vGlass;')
      .replace(
        '#include <color_vertex>',
        `vColor = vColor * 0.0 + 1.0;
vColor.rgb = color.rgb;
#ifdef USE_INSTANCING_COLOR
// aTint: 0 fixed, 1 body colour, 2 rider shirt, 3 driver fixed, 4 driver shirt. Drivers/riders (>2.5) are hidden per
// instance when instanceColor.r is written NEGATIVE (see DRIVER_HIDDEN in models.ts).
float tk = aTint < 2.5 ? aTint : (aTint > 3.5 && aTint < 4.5 ? 2.0 : 0.0);
vec3 ic0 = abs(instanceColor);
vec3 ic = tk > 1.5 ? ic0.brg : ic0;
vColor.rgb = mix(color.rgb, color.rgb * ic, step(0.5, tk));
#endif
vGlow = aGlow * ${glow ? '1.0' : '0.0'};
vGlass = aTint > 4.5 ? 1.0 : 0.0;
vColor.a = aTint > 4.5 ? 0.4 : 1.0;`,
      );
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vGlow;\nvarying float vGlass;\nuniform float uNight;')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
totalEmissiveRadiance += vGlow * uNight;
float frs = pow(1.0 - clamp(abs(dot(normalize(normal), normalize(vViewPosition))), 0.0, 1.0), 3.0) * vGlass;
totalEmissiveRadiance += frs * vec3(0.42, 0.55, 0.7) * (1.0 - 0.75 * uNight);
diffuseColor.a = mix(diffuseColor.a, 0.85, frs);`);
  };
  m.customProgramCacheKey = () => 'veh_g2_' + key;
  cache[key] = m;
  return m;
}

/** Tinted transparent glass with a cheap fresnel sheen, for meshes that cannot use the shared vehicle material (player car). */
export function glassMat(): THREE.MeshLambertMaterial {
  const m = new THREE.MeshLambertMaterial({ color: 0x1a2733, transparent: true, opacity: 0.4, depthWrite: false, side: THREE.DoubleSide });
  m.onBeforeCompile = (s) => {
    s.uniforms.uNight = sharedUniforms.uNight;
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uNight;')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
float frs = pow(1.0 - clamp(abs(dot(normalize(normal), normalize(vViewPosition))), 0.0, 1.0), 3.0);
totalEmissiveRadiance += frs * vec3(0.42, 0.55, 0.7) * (1.0 - 0.75 * uNight);
diffuseColor.a = mix(diffuseColor.a, 0.85, frs);`);
  };
  m.customProgramCacheKey = () => 'glass_veh';
  return m;
}
