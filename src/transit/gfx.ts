import * as THREE from 'three';
import { sharedUniforms } from '../core/context';
import type { MeshBuilder, RGB } from './mesh';

/**
 * Shared look for transit structures. Geometry is built with the traffic MeshBuilder; its per-vertex `aTint`
 * is used here as a texture tile id (TILE below) and `aGlow` as night emissive. Detail textures are painted
 * once on canvas into a 4x2 atlas and sampled with world-space planar uvs (object space for moving trains).
 */
export const TILE = { none: 0, concrete: 1, steel: 2, roof: 3, floor: 4, panel: 5, glazing: 6, rubber: 7, ballast: 8 } as const;

type C2D = CanvasRenderingContext2D;

// ---------------------------------------------------------------- periodic noise for seamless tiles
function lattice(seed: number, n: number): Float32Array {
  let s = seed >>> 0;
  const g = new Float32Array(n * n);
  for (let i = 0; i < g.length; i++) { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; g[i] = s / 4294967296; }
  return g;
}
function pnoise(g: Float32Array, n: number, u: number, v: number): number {
  const x = (((u % 1) + 1) % 1) * n, y = (((v % 1) + 1) % 1) * n;
  const ix = Math.floor(x), iy = Math.floor(y);
  let fx = x - ix, fy = y - iy;
  fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy);
  const x1 = (ix + 1) % n, y1 = (iy + 1) % n;
  const a = g[iy * n + ix], b = g[iy * n + x1], c = g[y1 * n + ix], d = g[y1 * n + x1];
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
}
function fbm(seed: number) {
  const L = [4, 8, 16, 32, 64].map((n, i) => ({ n, g: lattice(seed + i * 977, n) }));
  return (u: number, v: number) => { let s = 0, w = 0.5, t = 0; for (const l of L) { s += pnoise(l.g, l.n, u, v) * w; t += w; w *= 0.5; } return s / t; };
}

/** Paint a seamless grey-ish tile: value(u,v) returns an RGB multiplier around 0.5 (0.5 = unchanged). */
function paintTile(S: number, fn: (u: number, v: number) => RGB): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const x2 = c.getContext('2d')!;
  const img = x2.createImageData(S, S);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const [r, g, b] = fn(x / S, y / S);
    const k = (y * S + x) * 4;
    img.data[k] = Math.max(0, Math.min(255, r * 255)); img.data[k + 1] = Math.max(0, Math.min(255, g * 255)); img.data[k + 2] = Math.max(0, Math.min(255, b * 255)); img.data[k + 3] = 255;
  }
  x2.putImageData(img, 0, 0);
  return c;
}

const S = 256, PAD = 8;
function atlasTexture(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = S * 4; c.height = S * 2;
  const x2 = c.getContext('2d')!;
  const n1 = fbm(11), n2 = fbm(23), n3 = fbm(37), n4 = fbm(51);
  const grey = (v: number): RGB => [v, v, v];
  const tiles: HTMLCanvasElement[] = [
    // 1 concrete: mottled, fine pits, faint formwork joints every 1/2 tile (2 m)
    paintTile(S, (u, v) => {
      let g = 0.5 + (n1(u, v) - 0.5) * 0.35 + (n2(u * 4, v * 4) - 0.5) * 0.12;
      if (n3(u * 8, v * 8) > 0.78) g -= 0.08;
      if (Math.abs(((v * 2) % 1) - 0.5) > 0.495) g -= 0.06;
      return grey(g);
    }),
    // 2 painted steel: smooth with light brush marks and rare rust specks
    paintTile(S, (u, v) => {
      const g = 0.5 + (n2(u, v * 0.25) - 0.5) * 0.08 + (n4(u * 2, v * 16) - 0.5) * 0.05;
      const rust = n3(u * 4, v * 4) > 0.8 ? 0.12 : 0;
      return [g + rust * 0.4, g - rust * 0.2, g - rust * 0.6];
    }),
    // 3 corrugated roof sheet: 10 ridges per tile along u, weathering along v
    paintTile(S, (u, v) => grey(0.5 + Math.cos(u * Math.PI * 20) * 0.12 + (n1(u, v) - 0.5) * 0.12)),
    // 4 floor: 4x4 granite tiles with grout and speckle
    paintTile(S, (u, v) => {
      const gu = (u * 4) % 1, gv = (v * 4) % 1;
      if (gu < 0.025 || gv < 0.025) return grey(0.3);
      const t = Math.floor(u * 4) + Math.floor(v * 4) * 4;
      return grey(0.5 + ((t * 0.37) % 0.1) - 0.05 + (n4(u * 8, v * 8) > 0.7 ? -0.08 : 0) + (Math.random() - 0.5) * 0.08);
    }),
    // 5 cladding panels: 3x2 panels with dark joints
    paintTile(S, (u, v) => {
      const gu = (u * 3) % 1, gv = (v * 2) % 1;
      if (gu < 0.012 || gv < 0.012) return grey(0.22);
      return grey(0.5 + (n2(u, v) - 0.5) * 0.06 + gv * 0.04);
    }),
    // 6 glazing: 4 bays with mullions and a transom, sky-ish reflection gradient
    paintTile(S, (u, v) => {
      const gu = (u * 4) % 1;
      if (gu < 0.03 || Math.abs(v - 0.3) < 0.012) return grey(0.18);
      const r = 0.5 + (1 - v) * 0.25 + (n1(u * 0.5, v) - 0.5) * 0.2;
      return [r * 0.95, r * 1.0, r * 1.08];
    }),
    // 7 ribbed rubber / tactile strip
    paintTile(S, (u) => grey(0.5 + (((u * 16) % 1) < 0.5 ? 0.1 : -0.1))),
    // 8 ballast-free track bed: speckled concrete
    paintTile(S, (u, v) => grey(0.5 + (n4(u * 2, v * 2) - 0.5) * 0.25 + (Math.random() - 0.5) * 0.15)),
  ];
  // each slot: the tile plus a wrapped pad (clipped to the slot) so mip sampling at tile edges stays inside the tile
  tiles.forEach((t, i) => {
    const col = i % 4, row = Math.floor(i / 4);
    const inner = S - PAD * 2;
    x2.save();
    x2.beginPath(); x2.rect(col * S, row * S, S, S); x2.clip();
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) x2.drawImage(t, col * S + PAD + dx * inner, row * S + PAD + dy * inner, inner, inner);
    x2.restore();
  });
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = 8;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  return tex;
}

const GLSL = /* glsl */ `
float th21(vec2 p){ p = fract(p*vec2(123.34,456.21)); p += dot(p,p+45.32); return fract(p.x*p.y); }
float tvnoise(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
  return mix(mix(th21(i),th21(i+vec2(1,0)),f.x), mix(th21(i+vec2(0,1)),th21(i+vec2(1,1)),f.x), f.y); }
vec4 tAtlasTex(float tile, vec2 uv, vec2 gx, vec2 gy) {
  float k = tile - 1.0;
  vec2 ts = vec2(0.25, 0.5);
  vec2 org = vec2(mod(k, 4.0), 1.0 - floor(k / 4.0)) * ts;
  float pad = ${PAD / S};
  vec2 inner = ts * (1.0 - 2.0 * pad);
  return textureGrad(tAtlas, org + ts * pad + fract(uv) * inner, gx * inner, gy * inner);
}
`;

const cache = new Map<string, THREE.MeshStandardMaterial>();
let atlas: THREE.Texture | undefined;

/** The structure material. objectSpace = texture follows the object (trains); otherwise world-space planar mapping. */
export function structureMaterial(objectSpace = false): THREE.MeshStandardMaterial {
  const key = objectSpace ? 'o' : 'w';
  const hit = cache.get(key);
  if (hit) return hit;
  atlas ??= atlasTexture();
  const tex = atlas;
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.86, metalness: 0 });
  m.onBeforeCompile = (s) => {
    s.uniforms.uNight = sharedUniforms.uNight;
    s.uniforms.uRain = sharedUniforms.uRain;
    s.uniforms.tAtlas = { value: tex };
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aTint;\nattribute vec3 aGlow;\nvarying float vTile;\nvarying vec3 vGlow2;\nvarying vec3 vTP;\nvarying vec3 vTN;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
vTile = aTint; vGlow2 = aGlow;
${objectSpace ? 'vTP = position; vTN = normal;' : `vec4 tp4 = vec4(position, 1.0); vec3 tn3 = normal;
#ifdef USE_INSTANCING
tp4 = instanceMatrix * tp4; tn3 = mat3(instanceMatrix) * tn3;
#endif
vTP = (modelMatrix * tp4).xyz; vTN = normalize(mat3(modelMatrix) * tn3);`}`);
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>\nuniform sampler2D tAtlas; uniform float uNight; uniform float uRain;\nvarying float vTile;\nvarying vec3 vGlow2;\nvarying vec3 vTP;\nvarying vec3 vTN;\n${GLSL}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
float tile = floor(vTile + 0.5);
vec3 tn = normalize(vTN);
vec2 tdir = normalize(vec2(-tn.z, tn.x) + vec2(1e-5));
vec2 wuv = abs(tn.y) > 0.6 ? vTP.xz : vec2(dot(vTP.xz, tdir), vTP.y);
float tsc = tile < 1.5 ? 0.25 : tile < 2.5 ? 0.5 : tile < 3.5 ? 0.6 : tile < 4.5 ? 0.5 : tile < 5.5 ? 0.25 : tile < 6.5 ? 0.22 : tile < 7.5 ? 1.0 : 0.5;
vec2 tuv = wuv * tsc;
vec2 tgx = dFdx(tuv), tgy = dFdy(tuv);
if (tile > 0.5) {
  vec3 tt = tAtlasTex(tile, tuv, tgx, tgy).rgb;
  diffuseColor.rgb *= tt * 2.0;
  if (tile < 1.5 && abs(tn.y) < 0.6) {
    // concrete: vertical rain streaks and darker footing band
    float streak = tvnoise(vec2(dot(vTP.xz, tdir) * 1.3, vTP.y * 0.06));
    diffuseColor.rgb *= 0.82 + 0.18 * smoothstep(0.2, 0.8, streak);
    diffuseColor.rgb *= mix(0.78, 1.0, smoothstep(0.0, 1.2, vTP.y));
  }
}
diffuseColor.rgb *= 1.0 - 0.28 * uRain * step(0.5, abs(tn.y));`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
roughnessFactor = tile > 5.5 && tile < 6.5 ? 0.18 : tile > 1.5 && tile < 2.5 ? 0.5 : tile > 3.5 && tile < 4.5 ? 0.55 : roughnessFactor;
roughnessFactor = mix(roughnessFactor, 0.25, uRain * step(0.5, tn.y));`)
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += vGlow2 * uNight;');
  };
  m.customProgramCacheKey = () => 'transit-struct-' + key;
  cache.set(key, m);
  return m;
}

/** Board / sign material: the texture as-is by day, brighter (backlit) at night. */
export function signMaterial(map: THREE.Texture, lit = true): THREE.MeshBasicMaterial {
  const m = new THREE.MeshBasicMaterial({ map });
  m.onBeforeCompile = (s) => {
    s.uniforms.uNight = sharedUniforms.uNight;
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uNight;')
      .replace('#include <map_fragment>', `#include <map_fragment>\n diffuseColor.rgb *= ${lit ? 'mix(0.92, 1.7, uNight)' : 'mix(0.9, 0.35, uNight)'};`);
  };
  m.customProgramCacheKey = () => 'transit-sign-' + (lit ? 'l' : 'u');
  return m;
}

export const KANNADA_FONT = "'Noto Sans Kannada', 'Kannada Sangam MN', 'Kannada MN', Tunga, sans-serif";
export const LATIN_FONT = "'Helvetica Neue', Arial, sans-serif";

export function canvasTexture(w: number, h: number, paint: (c: C2D) => void): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  paint(c.getContext('2d')!);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

/** Fit text into a width by shrinking the font size. */
export function fitText(c: C2D, text: string, x: number, y: number, maxW: number, size: number, font: string, weight = '700') {
  let s = size;
  c.font = `${weight} ${s}px ${font}`;
  while (s > 8 && c.measureText(text).width > maxW) { s -= 1; c.font = `${weight} ${s}px ${font}`; }
  c.fillText(text, x, y);
}

// ---------------------------------------------------------------- geometry helpers on the traffic MeshBuilder
export type P3 = [number, number, number];

/** Box whose long axis runs along the horizontal unit (ux,uz): length L, width W (across), height H, centred at (cx,cy,cz). */
export function obox(b: MeshBuilder, cx: number, cy: number, cz: number, ux: number, uz: number, L: number, W: number, H: number, col: RGB, tile = 0, glow?: RGB) {
  const vx = -uz, vz = ux;
  const c: number[][] = [];
  for (const y of [cy - H / 2, cy + H / 2])
    for (const [a, w] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) c.push([cx + ux * a * L / 2 + vx * w * W / 2, y, cz + uz * a * L / 2 + vz * w * W / 2]);
  b.hex(c, col, tile, glow);
}

/** Straight member from p0 to p1 with a w x h rectangular section (w horizontal, h in the vertical plane through the axis). */
export function beam(b: MeshBuilder, p0: P3, p1: P3, w: number, h: number, col: RGB, tile = 0, glow?: RGB) {
  const dx = p1[0] - p0[0], dy = p1[1] - p0[1], dz = p1[2] - p0[2];
  const L = Math.hypot(dx, dy, dz) || 1;
  const d = [dx / L, dy / L, dz / L];
  // side = d x up (horizontal), up2 = side x d
  let sx = -d[2], sz = d[0];
  const sl = Math.hypot(sx, sz);
  if (sl < 1e-4) { sx = 1; sz = 0; } else { sx /= sl; sz /= sl; }
  const ux = -sz * d[1], uy = sz * d[0] - sx * d[2], uz = sx * d[1];
  const ring = (p: P3) => [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, c]) => [p[0] + sx * a * w / 2 + ux * c * h / 2, p[1] + uy * c * h / 2, p[2] + sz * a * w / 2 + uz * c * h / 2]);
  b.hex([...ring(p0), ...ring(p1)], col, tile, glow);
}

/** A point on a centreline with its unit left vector (mitred) and height. */
export interface PathPt { x: number; y: number; z: number; lx: number; lz: number }

/**
 * Sweep a closed 2D profile (u = metres to the left, v = metres up) along a path. Flat-shaded quads, no end caps.
 * `open` = profile is a polyline (not closed).
 */
export function sweep(b: MeshBuilder, profile: [number, number][], path: PathPt[], col: RGB, tile = 0, open = false, glow?: RGB) {
  const n = profile.length;
  // profile orientation: outward normal of edge (a->b) is (dv, -du) for a clockwise (u right-handed) polygon; detect by area
  let area = 0;
  for (let i = 0; i < n; i++) { const a = profile[i], c = profile[(i + 1) % n]; area += a[0] * c[1] - c[0] * a[1]; }
  const sgn = area > 0 ? 1 : -1;
  const at = (p: PathPt, q: [number, number]): [number, number, number] => [p.x + p.lx * q[0], p.y + q[1], p.z + p.lz * q[0]];
  for (let k = 0; k + 1 < path.length; k++) {
    const p0 = path[k], p1 = path[k + 1];
    const mlx = (p0.lx + p1.lx) / 2, mlz = (p0.lz + p1.lz) / 2;
    for (let i = 0; i < (open ? n - 1 : n); i++) {
      const a = profile[i], c = profile[(i + 1) % n];
      const du = c[0] - a[0], dv = c[1] - a[1];
      const nu = sgn * dv, nv = -sgn * du;
      const out: [number, number, number] = [mlx * nu, nv, mlz * nu];
      b.quad(at(p0, a), at(p0, c), at(p1, c), at(p1, a), col, tile, glow, out);
    }
  }
}

/** Flat textured boards: each faces (nx,nz) horizontally; centre c, size w x h. `back` adds a mirrored back face. */
export function boardGeometry(items: { c: P3; nx: number; nz: number; w: number; h: number; back?: boolean; v0?: number; v1?: number }[]): THREE.BufferGeometry {
  const pos: number[] = [], nor: number[] = [], uv: number[] = [], idx: number[] = [];
  const face = (c: P3, nx: number, nz: number, w: number, h: number, v0: number, v1: number) => {
    const ax = -nz, az = nx; // right-hand direction seen from the front (facing -n)
    const ax2 = -ax, az2 = -az;
    const base = pos.length / 3;
    const corners: [number, number, number, number][] = [[-1, -1, 0, v0], [1, -1, 1, v0], [1, 1, 1, v1], [-1, 1, 0, v1]];
    for (const [a, b2, u, v] of corners) {
      pos.push(c[0] + ax2 * a * w / 2, c[1] + b2 * h / 2, c[2] + az2 * a * w / 2);
      nor.push(nx, 0, nz);
      uv.push(u, v);
    }
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  for (const it of items) {
    const v0 = it.v0 ?? 0, v1 = it.v1 ?? 1;
    face([it.c[0] + it.nx * 0.01, it.c[1], it.c[2] + it.nz * 0.01], it.nx, it.nz, it.w, it.h, v0, v1);
    if (it.back) face([it.c[0] - it.nx * 0.01, it.c[1], it.c[2] - it.nz * 0.01], -it.nx, -it.nz, it.w, it.h, v0, v1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeBoundingSphere();
  return g;
}
