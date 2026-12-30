// Combat effects, all pooled and capped (nothing is allocated per shot):
//   Billboards  - camera-facing quads in one instanced draw each (additive: muzzle flash, sparks, tracers;
//                 alpha: gun smoke, dust, chips, blood mist). Velocity-stretched for sparks and tracers.
//   Droplets    - glossy dark-red blood drops with gravity; they leave small splats where they land.
//   Decals      - bullet holes on walls / ground and blood splats / pools, instanced quads with a texture atlas,
//                 per-instance tile and opacity; pools grow slowly under the dead and everything fades after a while.
//   Shells      - brass cases that fly out of the port, bounce, tinkle and settle.
//   Mags        - dropped empty magazines.
//   Muzzle light- one point light kept in the scene (intensity 0 when idle, so no shader recompiles).
import * as THREE from 'three';
import { sharedUniforms } from '../core/context';
import type { CollisionWorld } from '../core/collision';
import { gunMaterials, magazineGeometry, shellGeometry } from './gun';
import { play } from './sound';

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3();
const _n = new THREE.Vector3(), _z = new THREE.Vector3(0, 0, 1), _e = new THREE.Euler();

/** 0 at night .. 1 by day: unlit particles are dimmed at night. */
const daylight = () => 1 - sharedUniforms.uNight.value;

// ---------------------------------------------------------------- textures

/** Particle sprites: soft glow, smoke, star, chip (TILE). */
export function atlas(): THREE.CanvasTexture {
  const S = 128;
  const c = document.createElement('canvas');
  c.width = c.height = S * 2;
  const g = c.getContext('2d')!;
  let seed = 7;
  const r = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
  // tile 0 (canvas top-left after flipY = uv row 1, see shader): soft glow
  const glow = (ox: number, oy: number) => {
    const gr = g.createRadialGradient(ox + S / 2, oy + S / 2, 0, ox + S / 2, oy + S / 2, S / 2);
    gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.25, 'rgba(255,255,255,0.75)'); gr.addColorStop(0.6, 'rgba(255,255,255,0.18)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr; g.fillRect(ox, oy, S, S);
  };
  const smoke = (ox: number, oy: number) => {
    for (let k = 0; k < 26; k++) {
      const a = r() * Math.PI * 2, d = r() * S * 0.22;
      const x = ox + S / 2 + Math.cos(a) * d, y = oy + S / 2 + Math.sin(a) * d, rad = S * (0.12 + r() * 0.16);
      const gr = g.createRadialGradient(x, y, 0, x, y, rad);
      gr.addColorStop(0, `rgba(255,255,255,${0.22 + r() * 0.15})`); gr.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = gr; g.beginPath(); g.arc(x, y, rad, 0, Math.PI * 2); g.fill();
    }
  };
  const star = (ox: number, oy: number) => {
    const cx = ox + S / 2, cy = oy + S / 2;
    g.save(); g.translate(cx, cy);
    g.globalCompositeOperation = 'lighter';
    const prongs = 5;
    for (let k = 0; k < prongs; k++) {
      g.rotate((Math.PI * 2) / prongs + (r() - 0.5) * 0.3);
      const len = S * (0.32 + r() * 0.16);
      const gr = g.createLinearGradient(0, 0, len, 0);
      gr.addColorStop(0, 'rgba(255,255,255,0.95)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = gr;
      g.beginPath(); g.moveTo(0, -S * 0.06); g.lineTo(len, 0); g.lineTo(0, S * 0.06); g.closePath(); g.fill();
    }
    g.restore();
    glow(ox + S * 0.2, oy + S * 0.2);
  };
  const chip = (ox: number, oy: number) => {
    g.fillStyle = 'rgba(255,255,255,1)';
    g.beginPath();
    for (let k = 0; k < 7; k++) {
      const a = (k / 7) * Math.PI * 2, d = S * (0.25 + r() * 0.17);
      const x = ox + S / 2 + Math.cos(a) * d, y = oy + S / 2 + Math.sin(a) * d;
      if (k) g.lineTo(x, y); else g.moveTo(x, y);
    }
    g.closePath(); g.fill();
  };
  glow(0, 0); smoke(S, 0); star(0, S); chip(S, S);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.NoColorSpace;
  return t;
}

/** Decal atlas, 4 x 2 tiles: 0-2 bullet holes, 3 scorch / dust ring, 4-6 blood splats, 7 blood pool. */
function decalAtlas(): THREE.CanvasTexture {
  const S = 128;
  const c = document.createElement('canvas');
  c.width = S * 4; c.height = S * 2;
  const g = c.getContext('2d')!;
  let seed = 99;
  const r = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
  // canvas row 0 = top = uv row 1 (flipY). Tile k -> col k % 4, uv row floor(k / 4) -> canvas row 1 - that.
  const at = (k: number) => [(k % 4) * S, (1 - Math.floor(k / 4)) * S];
  for (let k = 0; k < 3; k++) {
    const [ox, oy] = at(k); const cx = ox + S / 2, cy = oy + S / 2;
    // dusty ring
    const gr = g.createRadialGradient(cx, cy, S * 0.05, cx, cy, S * 0.45);
    gr.addColorStop(0, 'rgba(60,56,50,0.9)'); gr.addColorStop(0.35, 'rgba(120,112,100,0.45)'); gr.addColorStop(1, 'rgba(150,140,125,0)');
    g.fillStyle = gr; g.fillRect(ox, oy, S, S);
    // cracks
    g.strokeStyle = 'rgba(25,22,20,0.8)'; g.lineWidth = 1.5;
    for (let q = 0; q < 6; q++) {
      g.beginPath(); g.moveTo(cx, cy);
      let x = cx, y = cy, a = r() * Math.PI * 2;
      for (let s = 0; s < 4; s++) { a += (r() - 0.5) * 0.9; x += Math.cos(a) * S * (0.05 + r() * 0.06); y += Math.sin(a) * S * (0.05 + r() * 0.06); g.lineTo(x, y); }
      g.stroke();
    }
    // the hole: dark, ragged, with a lit lower lip
    g.fillStyle = 'rgba(8,7,6,1)';
    g.beginPath();
    for (let q = 0; q < 10; q++) { const a = (q / 10) * Math.PI * 2, d = S * (0.07 + r() * 0.04); const x = cx + Math.cos(a) * d, y = cy + Math.sin(a) * d; if (q) g.lineTo(x, y); else g.moveTo(x, y); }
    g.closePath(); g.fill();
    g.strokeStyle = 'rgba(190,180,160,0.5)'; g.lineWidth = 2;
    g.beginPath(); g.arc(cx, cy, S * 0.1, 0.2, Math.PI - 0.2); g.stroke();
  }
  { // scorch
    const [ox, oy] = at(3); const cx = ox + S / 2, cy = oy + S / 2;
    const gr = g.createRadialGradient(cx, cy, 0, cx, cy, S / 2);
    gr.addColorStop(0, 'rgba(20,18,16,0.8)'); gr.addColorStop(1, 'rgba(20,18,16,0)');
    g.fillStyle = gr; g.fillRect(ox, oy, S, S);
  }
  // blood: a dark core, droplets and streaks thrown outward
  for (let k = 4; k < 7; k++) {
    const [ox, oy] = at(k); const cx = ox + S / 2, cy = oy + S / 2;
    g.fillStyle = 'rgba(255,255,255,1)';
    const blob = (x: number, y: number, rad: number) => { g.beginPath(); g.arc(x, y, rad, 0, Math.PI * 2); g.fill(); };
    for (let q = 0; q < 9; q++) blob(cx + (r() - 0.5) * S * 0.2, cy + (r() - 0.5) * S * 0.2, S * (0.06 + r() * 0.08));
    for (let q = 0; q < 26; q++) {
      const a = r() * Math.PI * 2, d = S * (0.15 + r() * 0.32), rad = S * (0.008 + r() * 0.03);
      blob(cx + Math.cos(a) * d, cy + Math.sin(a) * d, rad);
      if (r() < 0.4) { g.lineWidth = rad * 1.2; g.strokeStyle = 'rgba(255,255,255,1)'; g.beginPath(); g.moveTo(cx + Math.cos(a) * d * 0.4, cy + Math.sin(a) * d * 0.4); g.lineTo(cx + Math.cos(a) * d, cy + Math.sin(a) * d); g.stroke(); }
    }
  }
  { // pool: lobed, smooth edge
    const [ox, oy] = at(7); const cx = ox + S / 2, cy = oy + S / 2;
    g.fillStyle = 'rgba(255,255,255,1)';
    g.beginPath();
    for (let q = 0; q <= 48; q++) {
      const a = (q / 48) * Math.PI * 2, d = S * (0.36 + 0.06 * Math.sin(a * 3 + 1) + 0.04 * Math.sin(a * 5 + 2) + r() * 0.015);
      const x = cx + Math.cos(a) * d, y = cy + Math.sin(a) * d;
      if (q) g.lineTo(x, y); else g.moveTo(x, y);
    }
    g.closePath(); g.fill();
    for (let q = 0; q < 6; q++) { const a = r() * Math.PI * 2, d = S * 0.42; g.beginPath(); g.arc(cx + Math.cos(a) * d, cy + Math.sin(a) * d, S * 0.04, 0, Math.PI * 2); g.fill(); }
  }
  // blood tiles carry shape only (white): tint the colour in the material; darken the edges a little for depth
  const img = g.getImageData(0, 0, S * 4, S * 2);
  for (let y = 0; y < S * 2; y++) for (let x = 0; x < S * 4; x++) {
    const k = Math.floor(x / S) + (1 - Math.floor(y / S)) * 4;
    if (k < 4) continue;
    const i = (y * S * 4 + x) * 4;
    const a = img.data[i + 3];
    // centre of each blob darker (thicker), edge brighter: use a blur-free approximation from alpha neighbours
    const nb = (dx: number, dy: number) => img.data[(Math.min(S * 2 - 1, Math.max(0, y + dy)) * S * 4 + Math.min(S * 4 - 1, Math.max(0, x + dx))) * 4 + 3];
    const inner = (nb(3, 0) + nb(-3, 0) + nb(0, 3) + nb(0, -3)) / 4;
    const v = 255 - Math.round((inner / 255) * 90);
    img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
    img.data[i + 3] = a;
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

// ---------------------------------------------------------------- billboards

const BB_VERT = /* glsl */ `
attribute vec3 iPos; attribute vec3 iVel; attribute vec4 iColor; attribute vec4 iParams;
varying vec2 vUv; varying vec4 vColor;
void main() {
  vec4 mv = viewMatrix * vec4(iPos, 1.0);
  vec2 c = position.xy;
  float size = iParams.x;
  vec2 off;
  if (iParams.z > 0.0) {
    vec3 vv = (viewMatrix * vec4(iVel, 0.0)).xyz;
    float l = length(vv.xy);
    vec2 dir = l > 1e-4 ? vv.xy / l : vec2(1.0, 0.0);
    vec2 nrm = vec2(-dir.y, dir.x);
    float len = size + iParams.z * l;
    off = dir * (c.x - 0.5) * len + nrm * c.y * size;
  } else {
    float s = sin(iParams.y), co = cos(iParams.y);
    off = vec2(co * c.x - s * c.y, s * c.x + co * c.y) * size;
  }
  mv.xy += off;
  gl_Position = projectionMatrix * mv;
  float t = iParams.w;
  vUv = (uv + vec2(mod(t, 2.0), 1.0 - floor(t / 2.0))) * 0.5;
  vColor = iColor;
}`;
const BB_FRAG = /* glsl */ `
uniform sampler2D map;
varying vec2 vUv; varying vec4 vColor;
void main() {
  vec4 tx = texture2D(map, vUv);
  gl_FragColor = vec4(vColor.rgb * tx.rgb, vColor.a * tx.a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

export const TILE = { glow: 0, smoke: 1, star: 2, chip: 3 } as const;

export interface BillboardSpec {
  x: number; y: number; z: number; vx?: number; vy?: number; vz?: number;
  life: number; size: number; grow?: number; r: number; g: number; b: number; a: number;
  tile: number; stretch?: number; gravity?: number; drag?: number; spin?: number; bounce?: boolean; fadeIn?: number;
}

export class Billboards {
  readonly mesh: THREE.Mesh;
  private n = 0;
  private next = 0;
  private pos: Float32Array; private vel: Float32Array; private par: Float32Array;
  private iPos: THREE.InstancedBufferAttribute; private iVel: THREE.InstancedBufferAttribute; private iCol: THREE.InstancedBufferAttribute; private iPar: THREE.InstancedBufferAttribute;
  private age: Float32Array; private life: Float32Array; private size0: Float32Array; private grow: Float32Array; private alpha0: Float32Array;
  private grav: Float32Array; private drag: Float32Array; private spin: Float32Array; private floor: Float32Array; private fadeIn: Float32Array;
  private rgb: Float32Array; private alive: Uint8Array;

  constructor(scene: THREE.Scene, private cap: number, additive: boolean, map: THREE.Texture, private dim: boolean) {
    const plane = new THREE.PlaneGeometry(1, 1);
    const g = new THREE.InstancedBufferGeometry();
    g.index = plane.index; g.setAttribute('position', plane.getAttribute('position')); g.setAttribute('uv', plane.getAttribute('uv'));
    this.pos = new Float32Array(cap * 3); this.vel = new Float32Array(cap * 3); this.par = new Float32Array(cap * 4);
    this.iPos = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.iVel = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.iCol = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.iPar = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('iPos', this.iPos); g.setAttribute('iVel', this.iVel); g.setAttribute('iColor', this.iCol); g.setAttribute('iParams', this.iPar);
    g.instanceCount = 0;
    const mat = new THREE.ShaderMaterial({
      uniforms: { map: { value: map } }, vertexShader: BB_VERT, fragmentShader: BB_FRAG,
      transparent: true, depthWrite: false, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    this.mesh = new THREE.Mesh(g, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = additive ? 12 : 11;
    scene.add(this.mesh);
    this.age = new Float32Array(cap); this.life = new Float32Array(cap); this.size0 = new Float32Array(cap); this.grow = new Float32Array(cap);
    this.alpha0 = new Float32Array(cap); this.grav = new Float32Array(cap); this.drag = new Float32Array(cap); this.spin = new Float32Array(cap);
    this.floor = new Float32Array(cap); this.fadeIn = new Float32Array(cap); this.rgb = new Float32Array(cap * 3); this.alive = new Uint8Array(cap);
  }

  spawn(o: BillboardSpec, floorY = -1e9) {
    // ring buffer over the whole capacity: the oldest particle is reused when full
    const i = this.next;
    this.next = (this.next + 1) % this.cap;
    if (!this.alive[i]) this.n++;
    this.alive[i] = 1;
    this.pos[i * 3] = o.x; this.pos[i * 3 + 1] = o.y; this.pos[i * 3 + 2] = o.z;
    this.vel[i * 3] = o.vx ?? 0; this.vel[i * 3 + 1] = o.vy ?? 0; this.vel[i * 3 + 2] = o.vz ?? 0;
    this.rgb[i * 3] = o.r; this.rgb[i * 3 + 1] = o.g; this.rgb[i * 3 + 2] = o.b;
    this.alpha0[i] = o.a; this.age[i] = 0; this.life[i] = o.life; this.size0[i] = o.size; this.grow[i] = o.grow ?? 0;
    this.grav[i] = o.gravity ?? 0; this.drag[i] = o.drag ?? 0; this.spin[i] = o.spin ?? 0; this.floor[i] = o.bounce ? floorY : -1e9;
    this.fadeIn[i] = o.fadeIn ?? 0;
    this.par[i * 4] = o.size; this.par[i * 4 + 1] = Math.random() * 6.28; this.par[i * 4 + 2] = o.stretch ?? 0; this.par[i * 4 + 3] = o.tile;
  }

  update(dt: number) {
    const day = this.dim ? 0.3 + 0.7 * daylight() : 1;
    let k = 0;
    const P = this.iPos.array as Float32Array, V = this.iVel.array as Float32Array, C = this.iCol.array as Float32Array, Q = this.iPar.array as Float32Array;
    for (let i = 0; i < this.cap; i++) {
      if (!this.alive[i]) continue;
      const a = (this.age[i] += dt);
      if (a >= this.life[i]) { this.alive[i] = 0; this.n--; continue; }
      const i3 = i * 3;
      const dr = Math.exp(-this.drag[i] * dt);
      this.vel[i3] *= dr; this.vel[i3 + 2] *= dr;
      this.vel[i3 + 1] = this.vel[i3 + 1] * dr - this.grav[i] * dt;
      this.pos[i3] += this.vel[i3] * dt; this.pos[i3 + 1] += this.vel[i3 + 1] * dt; this.pos[i3 + 2] += this.vel[i3 + 2] * dt;
      if (this.pos[i3 + 1] < this.floor[i]) { this.pos[i3 + 1] = this.floor[i]; this.vel[i3 + 1] *= -0.3; this.vel[i3] *= 0.5; this.vel[i3 + 2] *= 0.5; }
      const t = a / this.life[i];
      const fin = this.fadeIn[i] > 0 ? Math.min(1, a / this.fadeIn[i]) : 1;
      const alpha = this.alpha0[i] * fin * (1 - t) * (1 - t * 0.3);
      P[k * 3] = this.pos[i3]; P[k * 3 + 1] = this.pos[i3 + 1]; P[k * 3 + 2] = this.pos[i3 + 2];
      V[k * 3] = this.vel[i3]; V[k * 3 + 1] = this.vel[i3 + 1]; V[k * 3 + 2] = this.vel[i3 + 2];
      C[k * 4] = this.rgb[i3] * day; C[k * 4 + 1] = this.rgb[i3 + 1] * day; C[k * 4 + 2] = this.rgb[i3 + 2] * day; C[k * 4 + 3] = alpha;
      this.par[i * 4] = this.size0[i] + this.grow[i] * a;
      this.par[i * 4 + 1] += this.spin[i] * dt;
      Q[k * 4] = this.par[i * 4]; Q[k * 4 + 1] = this.par[i * 4 + 1]; Q[k * 4 + 2] = this.par[i * 4 + 2]; Q[k * 4 + 3] = this.par[i * 4 + 3];
      k++;
    }
    const g = this.mesh.geometry as THREE.InstancedBufferGeometry;
    g.instanceCount = k;
    this.mesh.visible = k > 0;
    if (k) {
      for (const at of [this.iPos, this.iVel, this.iCol, this.iPar]) { at.clearUpdateRanges(); at.addUpdateRange(0, k * at.itemSize); at.needsUpdate = true; }
    }
  }
}

// ---------------------------------------------------------------- decals

class Decals {
  readonly mesh: THREE.InstancedMesh;
  private next = 0;
  private attr: THREE.InstancedBufferAttribute;
  private born: Float32Array; private life: Float32Array; private size: Float32Array; private size1: Float32Array; private growT: Float32Array;
  private alpha: Float32Array; private used: Uint8Array;
  private px: Float32Array; private py: Float32Array; private pz: Float32Array; private qx: Float32Array; private qy: Float32Array; private qz: Float32Array; private qw: Float32Array;
  private t = 0;
  private dirty = false;

  constructor(scene: THREE.Scene, private cap: number, mat: THREE.MeshStandardMaterial) {
    const g = new THREE.PlaneGeometry(1, 1);
    this.attr = new THREE.InstancedBufferAttribute(new Float32Array(cap * 2), 2).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('aDecal', this.attr);
    mat.onBeforeCompile = (sh) => {
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nattribute vec2 aDecal;\nvarying float vDecalA;')
        .replace('#include <uv_vertex>', '#include <uv_vertex>\n vMapUv = vec2((uv.x + mod(aDecal.x, 4.0)) / 4.0, (uv.y + floor(aDecal.x / 4.0)) / 2.0);\n vDecalA = aDecal.y;');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying float vDecalA;')
        .replace('#include <map_fragment>', '#include <map_fragment>\n diffuseColor.a *= vDecalA;');
    };
    mat.customProgramCacheKey = () => 'combat-decal';
    this.mesh = new THREE.InstancedMesh(g, mat, cap);
    this.mesh.frustumCulled = false;
    this.mesh.receiveShadow = true;
    this.mesh.renderOrder = 2;
    this.mesh.count = cap;
    _m.makeScale(0, 0, 0);
    for (let i = 0; i < cap; i++) this.mesh.setMatrixAt(i, _m);
    scene.add(this.mesh);
    this.born = new Float32Array(cap); this.life = new Float32Array(cap); this.size = new Float32Array(cap); this.size1 = new Float32Array(cap);
    this.growT = new Float32Array(cap); this.alpha = new Float32Array(cap); this.used = new Uint8Array(cap);
    this.px = new Float32Array(cap); this.py = new Float32Array(cap); this.pz = new Float32Array(cap);
    this.qx = new Float32Array(cap); this.qy = new Float32Array(cap); this.qz = new Float32Array(cap); this.qw = new Float32Array(cap);
  }

  /** A decal at p facing normal n (unit), square of `size` metres, growing to size1 over growT seconds. */
  add(x: number, y: number, z: number, nx: number, ny: number, nz: number, size: number, tile: number, alpha: number, life: number, size1 = size, growT = 0) {
    const i = this.next;
    this.next = (this.next + 1) % this.cap;
    _n.set(nx, ny, nz);
    _q.setFromUnitVectors(_z, _n);
    _q2.setFromAxisAngle(_z, Math.random() * Math.PI * 2);
    _q.multiply(_q2);
    this.px[i] = x + nx * 0.006; this.py[i] = y + ny * 0.006; this.pz[i] = z + nz * 0.006;
    this.qx[i] = _q.x; this.qy[i] = _q.y; this.qz[i] = _q.z; this.qw[i] = _q.w;
    this.born[i] = this.t; this.life[i] = life; this.size[i] = size; this.size1[i] = size1; this.growT[i] = growT; this.alpha[i] = alpha; this.used[i] = 1;
    const A = this.attr.array as Float32Array;
    A[i * 2] = tile; A[i * 2 + 1] = alpha;
    this.write(i, size);
    this.attr.needsUpdate = true;
    this.dirty = true;
  }

  private write(i: number, s: number) {
    _q.set(this.qx[i], this.qy[i], this.qz[i], this.qw[i]);
    _m.compose(_p.set(this.px[i], this.py[i], this.pz[i]), _q, _s.set(s, s, s));
    this.mesh.setMatrixAt(i, _m);
  }

  update(dt: number) {
    this.t += dt;
    const A = this.attr.array as Float32Array;
    let attrDirty = false;
    for (let i = 0; i < this.cap; i++) {
      if (!this.used[i]) continue;
      const age = this.t - this.born[i];
      if (this.growT[i] > 0 && age < this.growT[i] + 0.5) {
        const k = Math.min(1, age / this.growT[i]);
        this.write(i, this.size[i] + (this.size1[i] - this.size[i]) * (1 - (1 - k) * (1 - k)));
        this.dirty = true;
      }
      const fade = 6;
      if (age > this.life[i] - fade) {
        const a = Math.max(0, (this.life[i] - age) / fade) * this.alpha[i];
        A[i * 2 + 1] = a; attrDirty = true;
        if (a <= 0) { this.used[i] = 0; _m.makeScale(0, 0, 0); this.mesh.setMatrixAt(i, _m); this.dirty = true; }
      }
    }
    if (attrDirty) this.attr.needsUpdate = true;
    if (this.dirty) { this.mesh.instanceMatrix.needsUpdate = true; this.dirty = false; }
  }
}

// ---------------------------------------------------------------- rigid bits (shells, magazines, droplets)

class Bits {
  readonly mesh: THREE.InstancedMesh;
  private next = 0;
  readonly x: Float32Array; readonly y: Float32Array; readonly z: Float32Array;
  readonly vx: Float32Array; readonly vy: Float32Array; readonly vz: Float32Array;
  private rx: Float32Array; private ry: Float32Array; private rz: Float32Array; private wx: Float32Array; private wy: Float32Array; private wz: Float32Array;
  private ground: Float32Array; private age: Float32Array; private life: Float32Array; private bounces: Uint8Array; private rest: Uint8Array;
  readonly scale: Float32Array; private stretch: Uint8Array; readonly used: Uint8Array;
  private dirty = false;
  onLand?: (i: number, speed: number) => boolean | void;

  constructor(scene: THREE.Scene, private cap: number, geo: THREE.BufferGeometry, mat: THREE.Material, private bounce = 0.35, shadows = true) {
    this.mesh = new THREE.InstancedMesh(geo, mat, cap);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = shadows;
    this.mesh.count = cap;
    _m.makeScale(0, 0, 0);
    for (let i = 0; i < cap; i++) this.mesh.setMatrixAt(i, _m);
    scene.add(this.mesh);
    const f = () => new Float32Array(cap);
    this.x = f(); this.y = f(); this.z = f(); this.vx = f(); this.vy = f(); this.vz = f();
    this.rx = f(); this.ry = f(); this.rz = f(); this.wx = f(); this.wy = f(); this.wz = f();
    this.ground = f(); this.age = f(); this.life = f(); this.scale = f();
    this.bounces = new Uint8Array(cap); this.rest = new Uint8Array(cap); this.stretch = new Uint8Array(cap); this.used = new Uint8Array(cap);
  }

  spawn(x: number, y: number, z: number, vx: number, vy: number, vz: number, ground: number, life: number, scale = 1, spin = 20, stretch = false, rot?: THREE.Euler): number {
    const i = this.next;
    this.next = (this.next + 1) % this.cap;
    this.x[i] = x; this.y[i] = y; this.z[i] = z; this.vx[i] = vx; this.vy[i] = vy; this.vz[i] = vz;
    this.rx[i] = rot ? rot.x : Math.random() * 6; this.ry[i] = rot ? rot.y : Math.random() * 6; this.rz[i] = rot ? rot.z : Math.random() * 6;
    this.wx[i] = (Math.random() - 0.5) * spin; this.wy[i] = (Math.random() - 0.5) * spin; this.wz[i] = (Math.random() - 0.5) * spin;
    this.ground[i] = ground; this.age[i] = 0; this.life[i] = life; this.bounces[i] = 0; this.rest[i] = 0; this.scale[i] = scale; this.stretch[i] = stretch ? 1 : 0; this.used[i] = 1;
    return i;
  }

  kill(i: number) { this.used[i] = 0; _m.makeScale(0, 0, 0); this.mesh.setMatrixAt(i, _m); this.dirty = true; }

  update(dt: number) {
    let any = false;
    for (let i = 0; i < this.cap; i++) {
      if (!this.used[i]) continue;
      any = true;
      this.age[i] += dt;
      if (this.age[i] > this.life[i]) { this.kill(i); continue; }
      if (this.rest[i] === 2) continue; // lying still, matrix already written
      if (!this.rest[i]) {
        this.vy[i] -= 9.8 * dt;
        this.x[i] += this.vx[i] * dt; this.y[i] += this.vy[i] * dt; this.z[i] += this.vz[i] * dt;
        this.rx[i] += this.wx[i] * dt; this.ry[i] += this.wy[i] * dt; this.rz[i] += this.wz[i] * dt;
        if (this.y[i] <= this.ground[i]) {
          const sp = -this.vy[i];
          this.y[i] = this.ground[i];
          if (this.onLand?.(i, sp) === true) { this.kill(i); continue; }
          this.bounces[i]++;
          if (sp < 0.6 || this.bounces[i] > 4) {
            this.rest[i] = 1; this.vx[i] = this.vy[i] = this.vz[i] = 0;
            // lie flat: keep the spin about the vertical, lay the long axis horizontal
            this.rx[i] = 0; this.rz[i] = Math.PI / 2 * Math.round(this.rz[i] / (Math.PI / 2)) % Math.PI;
          } else {
            this.vy[i] = sp * this.bounce; this.vx[i] *= 0.55; this.vz[i] *= 0.55;
            this.wx[i] *= 0.6; this.wy[i] *= 0.6; this.wz[i] *= 0.6;
          }
        }
      }
      let s = this.scale[i];
      if (this.stretch[i]) {
        // droplets: stretched along their velocity
        const sp = Math.hypot(this.vx[i], this.vy[i], this.vz[i]);
        _n.set(this.vx[i], this.vy[i], this.vz[i]);
        if (sp > 1e-3) _q.setFromUnitVectors(_z, _n.multiplyScalar(1 / sp)); else _q.identity();
        _m.compose(_p.set(this.x[i], this.y[i], this.z[i]), _q, _s.set(s, s, s * (1 + Math.min(2.5, sp * 0.35))));
      } else {
        _e.set(this.rx[i], this.ry[i], this.rz[i]);
        _q.setFromEuler(_e);
        _m.compose(_p.set(this.x[i], this.y[i], this.z[i]), _q, _s.set(s, s, s));
      }
      this.mesh.setMatrixAt(i, _m);
      this.dirty = true;
      if (this.rest[i] === 1) this.rest[i] = 2;
    }
    this.mesh.visible = any;
    if (this.dirty) { this.mesh.instanceMatrix.needsUpdate = true; this.dirty = false; }
  }
}

// ---------------------------------------------------------------- the effects system

const BLOOD = { r: 0.16, g: 0.008, b: 0.006 };

export class CombatFx {
  private add: Billboards;
  private alpha: Billboards;
  private holes: Decals;
  private blood: Decals;
  private pools: Decals;
  private shells: Bits;
  private drops: Bits;
  private mags: Bits;
  readonly light: THREE.PointLight;
  private lightT = 0;
  private shellSoundCd = 0;
  private splatBudget = 0;

  constructor(private scene: THREE.Scene, private col: CollisionWorld) {
    const map = atlas();
    this.add = new Billboards(scene, 384, true, map, false);
    this.alpha = new Billboards(scene, 384, false, map, true);
    const dmap = decalAtlas();
    this.holes = new Decals(scene, 120, new THREE.MeshStandardMaterial({ map: dmap, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4, roughness: 0.95 }));
    const gm = gunMaterials();
    const bloodMat = () => new THREE.MeshStandardMaterial({
      map: dmap, color: new THREE.Color(0.32, 0.015, 0.012), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -6,
      roughness: 0.14, metalness: 0.05, envMap: gm.env, envMapIntensity: 0.45,
    });
    this.blood = new Decals(scene, 96, bloodMat());
    this.pools = new Decals(scene, 16, bloodMat());
    this.shells = new Bits(scene, 48, shellGeometry(), gm.brass, 0.4);
    this.shells.onLand = (_i, sp) => {
      if (sp > 1 && this.shellSoundCd <= 0) { this.shellSoundCd = 0.07; play('shell', this.shells.x[_i], this.shells.y[_i], this.shells.z[_i], Math.min(1, sp / 3) * 0.8, 0.9 + Math.random() * 0.2); }
    };
    const dropGeo = new THREE.IcosahedronGeometry(1, 1);
    const dropMat = new THREE.MeshStandardMaterial({ color: new THREE.Color(0.22, 0.01, 0.008), roughness: 0.12, metalness: 0.1, envMap: gm.env, envMapIntensity: 0.9 });
    this.drops = new Bits(scene, 240, dropGeo, dropMat, 0, false);
    this.drops.onLand = (i) => {
      if (this.splatBudget > 0 && Math.random() < 0.45) {
        this.splatBudget--;
        this.blood.add(this.drops.x[i], this.drops.y[i], this.drops.z[i], 0, 1, 0, 0.05 + Math.random() * 0.1, 4 + Math.floor(Math.random() * 3), 0.9, 50 + Math.random() * 20);
      }
      return true;
    };
    this.mags = new Bits(scene, 4, magazineGeometry(), gm.steel, 0.25);
    this.light = new THREE.PointLight(0xffb366, 0, 9, 2);
    this.light.castShadow = false;
    scene.add(this.light);
  }

  /** Muzzle flash at the muzzle point m along gun direction d (unit), plus light and a wisp of smoke. */
  muzzle(mx: number, my: number, mz: number, dx: number, dy: number, dz: number) {
    const s = 0.8 + Math.random() * 0.5;
    this.add.spawn({ x: mx + dx * 0.03, y: my + dy * 0.03, z: mz + dz * 0.03, life: 0.045, size: 0.2 * s, r: 7, g: 4.6, b: 2.2, a: 1, tile: TILE.star });
    this.add.spawn({ x: mx, y: my, z: mz, life: 0.06, size: 0.12 * s, r: 5, g: 3.2, b: 1.4, a: 0.9, tile: TILE.glow });
    for (let k = 0; k < 3; k++) {
      const sp = 3 + Math.random() * 3;
      this.add.spawn({ x: mx + dx * 0.02, y: my + dy * 0.02, z: mz + dz * 0.02, vx: dx * sp, vy: dy * sp, vz: dz * sp, life: 0.04, size: 0.05 * s, r: 6, g: 3.6, b: 1.5, a: 0.9, tile: TILE.glow, stretch: 0.05 });
    }
    for (let k = 0; k < 2; k++) {
      const u = (Math.random() - 0.5) * 0.4;
      this.alpha.spawn({ x: mx + dx * 0.05, y: my + dy * 0.05, z: mz + dz * 0.05, vx: dx * (0.8 + k) + u, vy: dy * (0.8 + k) + 0.35, vz: dz * (0.8 + k) - u, life: 0.9 + Math.random() * 0.6, size: 0.06, grow: 0.35, r: 0.55, g: 0.55, b: 0.56, a: 0.22, tile: TILE.smoke, drag: 2.5, spin: (Math.random() - 0.5) * 1.5, fadeIn: 0.05 });
    }
    this.light.position.set(mx + dx * 0.1, my + dy * 0.1, mz + dz * 0.1);
    this.light.intensity = 26 + Math.random() * 14;
    this.lightT = 0.045;
  }

  /** A spent case out of the ejection port (p) thrown along right r (unit) and up. */
  shell(px: number, py: number, pz: number, rx: number, ry: number, rz: number, bx: number, bz: number, ground: number) {
    const sp = 2.2 + Math.random() * 1.2;
    this.shells.spawn(px, py, pz, rx * sp + bx * 0.6 + (Math.random() - 0.5) * 0.4, ry * sp + 1.6 + Math.random() * 0.8, rz * sp + bz * 0.6 + (Math.random() - 0.5) * 0.4, ground + 0.007, 14 + Math.random() * 4, 1, 35);
  }

  /** The empty magazine falling from the gun. */
  dropMag(x: number, y: number, z: number, rot: THREE.Euler, ground: number) {
    this.mags.spawn(x, y, z, (Math.random() - 0.5) * 0.4, -0.5, (Math.random() - 0.5) * 0.4, ground + 0.012, 20, 1, 6, false, rot);
  }

  /** A tracer streak from a to b. */
  tracer(ax: number, ay: number, az: number, bx: number, by: number, bz: number) {
    const dx = bx - ax, dy = by - ay, dz = bz - az, d = Math.hypot(dx, dy, dz);
    if (d < 2) return;
    const sp = 260;
    this.add.spawn({ x: ax + (dx / d) * 1.2, y: ay + (dy / d) * 1.2, z: az + (dz / d) * 1.2, vx: (dx / d) * sp, vy: (dy / d) * sp, vz: (dz / d) * sp, life: Math.min(0.25, (d - 1.2) / sp), size: 0.018, r: 4, g: 3, b: 1.8, a: 0.55, tile: TILE.glow, stretch: 0.012 });
  }

  /** Bullet into a wall / the ground / a parked thing: hole, sparks, chips, dust. */
  impact(x: number, y: number, z: number, nx: number, ny: number, nz: number, ground: boolean) {
    this.holes.add(x, y, z, nx, ny, nz, 0.07 + Math.random() * 0.03, Math.floor(Math.random() * 3), 1, 45 + Math.random() * 15);
    const gy = ground ? y : this.col.groundAt(x, z, y + 0.2, 0.5);
    for (let k = 0; k < 6; k++) {
      const sp = 3 + Math.random() * 5;
      this.add.spawn({ x, y, z, vx: (nx + (Math.random() - 0.5) * 1.4) * sp, vy: (ny + Math.random() * 0.8) * sp, vz: (nz + (Math.random() - 0.5) * 1.4) * sp, life: 0.12 + Math.random() * 0.15, size: 0.012, r: 5, g: 3.2, b: 1.2, a: 1, tile: TILE.glow, stretch: 0.025, gravity: 9 });
    }
    for (let k = 0; k < 5; k++) {
      const sp = 1.5 + Math.random() * 3;
      this.alpha.spawn({ x, y, z, vx: (nx + (Math.random() - 0.5)) * sp, vy: (ny + 0.5 + Math.random()) * sp, vz: (nz + (Math.random() - 0.5)) * sp, life: 0.6 + Math.random() * 0.4, size: 0.015 + Math.random() * 0.015, r: 0.32, g: 0.3, b: 0.27, a: 1, tile: TILE.chip, gravity: 9.8, bounce: true, spin: 8 }, gy);
    }
    for (let k = 0; k < 2; k++)
      this.alpha.spawn({ x: x + nx * 0.05, y: y + ny * 0.05, z: z + nz * 0.05, vx: nx * 0.8 + (Math.random() - 0.5) * 0.3, vy: ny * 0.8 + 0.25, vz: nz * 0.8 + (Math.random() - 0.5) * 0.3, life: 1.1 + Math.random() * 0.5, size: 0.08, grow: 0.45, r: 0.62, g: 0.58, b: 0.52, a: 0.4, tile: TILE.smoke, drag: 3, spin: 1, fadeIn: 0.04 });
  }

  /** Bullet on a vehicle: bright sparks, no hole (the vehicle moves). */
  metalHit(x: number, y: number, z: number, nx: number, nz: number, glass: boolean) {
    for (let k = 0; k < 10; k++) {
      const sp = 4 + Math.random() * 6;
      this.add.spawn({ x, y, z, vx: (nx + (Math.random() - 0.5) * 1.6) * sp, vy: (0.3 + Math.random()) * sp, vz: (nz + (Math.random() - 0.5) * 1.6) * sp, life: 0.15 + Math.random() * 0.2, size: 0.014, r: 6, g: 4, b: 1.6, a: 1, tile: TILE.glow, stretch: 0.03, gravity: 9 });
    }
    if (glass) {
      const gy = this.col.groundAt(x, z, y, 2);
      for (let k = 0; k < 12; k++) {
        const sp = 1 + Math.random() * 3;
        this.alpha.spawn({ x, y, z, vx: (nx + (Math.random() - 0.5) * 1.5) * sp, vy: Math.random() * sp, vz: (nz + (Math.random() - 0.5) * 1.5) * sp, life: 1.2, size: 0.02 + Math.random() * 0.02, r: 1.6, g: 1.8, b: 2, a: 0.7, tile: TILE.chip, gravity: 9.8, bounce: true, spin: 12 }, gy);
      }
    }
  }

  /**
   * Blood where a bullet / punch lands: a fine mist, glossy droplets thrown with the hit (an exit spray for bullets),
   * and splats on the ground under the person. `amount` 0..1.
   */
  bleed(x: number, y: number, z: number, dx: number, dy: number, dz: number, amount: number, ground: number) {
    for (let k = 0; k < 3 + amount * 3; k++) {
      const sp = 0.6 + Math.random() * 1.2, s = k % 2 ? 1 : -0.6;
      this.alpha.spawn({ x, y, z, vx: dx * sp * s + (Math.random() - 0.5) * 0.6, vy: dy * sp * s + Math.random() * 0.5, vz: dz * sp * s + (Math.random() - 0.5) * 0.6, life: 0.35 + Math.random() * 0.35, size: 0.05 + amount * 0.05, grow: 0.5, r: BLOOD.r * 2.2, g: BLOOD.g * 2, b: BLOOD.b * 2, a: 0.75, tile: TILE.smoke, drag: 4, gravity: 1.5 });
    }
    const n = Math.round(4 + amount * 16);
    for (let k = 0; k < n; k++) {
      const exit = k < n * 0.6;
      const sp = exit ? 2 + Math.random() * 4 : 0.8 + Math.random() * 1.8;
      const dir = exit ? 1 : -0.5;
      this.drops.spawn(x, y, z,
        dx * sp * dir + (Math.random() - 0.5) * 1.4, dy * sp * dir + Math.random() * 1.6, dz * sp * dir + (Math.random() - 0.5) * 1.4,
        ground + 0.01, 3, 0.005 + Math.random() * 0.009, 0, true);
    }
    this.splatBudget = Math.min(this.splatBudget + 3 + amount * 3, 10);
    // a splat on the ground behind the person
    const t = Math.max(0.3, (y - ground) * 0.7);
    this.blood.add(x + dx * t, ground + 0.004, z + dz * t, 0, 1, 0, 0.25 + amount * 0.35, 4 + Math.floor(Math.random() * 3), 0.95, 55 + Math.random() * 10);
  }

  /** A pool spreading slowly under a body. */
  pool(x: number, y: number, z: number, size: number) {
    this.pools.add(x, y + 0.008, z, 0, 1, 0, 0.12, 7, 0.97, 75, size, 22);
  }

  update(dt: number) {
    this.shellSoundCd -= dt;
    this.add.update(dt); this.alpha.update(dt);
    this.holes.update(dt); this.blood.update(dt); this.pools.update(dt);
    this.shells.update(dt); this.drops.update(dt); this.mags.update(dt);
    if (this.lightT > 0) { this.lightT -= dt; if (this.lightT <= 0) this.light.intensity = 0; else this.light.intensity *= 0.6; }
  }

  dispose() {
    for (const o of [this.add.mesh, this.alpha.mesh, this.holes.mesh, this.blood.mesh, this.pools.mesh, this.shells.mesh, this.drops.mesh, this.mags.mesh, this.light]) this.scene.remove(o);
  }
}
