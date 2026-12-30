// A compact 9 mm submachine gun in the classic Israeli-SMG layout, built procedurally (original model, no assets):
// stamped steel receiver with pressed side ribs, top cover with the cocking knob, protected front and rear sights,
// knurled barrel nut and short barrel, polymer handguard and grip panels with the magazine in the grip, big squared
// trigger guard, grip safety, selector, sling loop and the steel stock folded underneath. Bevelled edges everywhere,
// parkerised steel and stippled black polymer (PBR, with a small procedural reflection map so the steel reads as metal).
//
// Gun space: origin at the grip point the palm closes on, -Z forward (muzzle), +Y up, +X right. Metres.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/** Points of interest in gun space. */
export const GUN = {
  muzzle: new THREE.Vector3(0, 0.077, -0.228),
  port: new THREE.Vector3(0.03, 0.08, -0.005), // ejection port (right side)
  /** Where the shooting hand's middle finger closes round the grip. */
  grip: new THREE.Vector3(0, -0.045, 0.02),
  /** Support hand (left) under the handguard, and where it grabs the magazine base / cocking knob when reloading. */
  support: new THREE.Vector3(0, -0.004, -0.1),
  magBase: new THREE.Vector3(0, -0.168, 0.032),
  knob: new THREE.Vector3(0, 0.112, 0.03),
};

let shared: { steel: THREE.MeshStandardMaterial; poly: THREE.MeshStandardMaterial; dark: THREE.MeshStandardMaterial; brass: THREE.MeshStandardMaterial; env: THREE.CubeTexture } | undefined;

/** Materials shared by the gun, magazines and shells. */
export function gunMaterials() {
  if (shared) return shared;
  const env = reflectionMap();
  const steel = new THREE.MeshStandardMaterial({ color: 0x34373a, metalness: 0.82, roughness: 0.52, roughnessMap: speckle(0.42, 0.68, 11), envMap: env, envMapIntensity: 0.8 });
  const poly = new THREE.MeshStandardMaterial({ color: 0x151515, metalness: 0, roughness: 0.78, bumpMap: speckle(0, 1, 23), bumpScale: 0.6, envMap: env, envMapIntensity: 0.35 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x090909, metalness: 0.6, roughness: 0.6, envMap: env, envMapIntensity: 0.2 });
  const brass = new THREE.MeshStandardMaterial({ color: 0xc9953e, metalness: 1, roughness: 0.28, envMap: env, envMapIntensity: 1.1 });
  shared = { steel, poly, dark, brass, env };
  return shared;
}

/** Dims reflections at night so the steel does not glow in the dark. */
export function setGunDaylight(day: number) {
  const m = gunMaterials();
  const k = 0.15 + 0.85 * day;
  m.steel.envMapIntensity = 0.8 * k; m.poly.envMapIntensity = 0.35 * k; m.dark.envMapIntensity = 0.2 * k; m.brass.envMapIntensity = 1.1 * k;
}

export interface GunModel {
  root: THREE.Group;
  /** The magazine (moves during a reload). Rest position: magRest. */
  mag: THREE.Mesh;
  magRest: THREE.Vector3;
  /** The cocking knob (slides back when racked). */
  knob: THREE.Mesh;
}

type Part = THREE.BufferGeometry;

function rbox(w: number, h: number, d: number, r: number, x: number, y: number, z: number, rx = 0, seg = 2): Part {
  const g = new RoundedBoxGeometry(w, h, d, seg, Math.min(r, w / 2 - 1e-4, h / 2 - 1e-4, d / 2 - 1e-4));
  if (rx) g.rotateX(rx);
  g.translate(x, y, z);
  return g;
}
function cyl(r0: number, r1: number, len: number, seg: number, x: number, y: number, z: number, axis: 'x' | 'y' | 'z' = 'z'): Part {
  const g = new THREE.CylinderGeometry(r0, r1, len, seg);
  if (axis === 'z') g.rotateX(Math.PI / 2); else if (axis === 'x') g.rotateZ(Math.PI / 2);
  g.translate(x, y, z);
  return g;
}

export function buildGun(): GunModel {
  const m = gunMaterials();
  const steel: Part[] = [], poly: Part[] = [], dark: Part[] = [];

  // receiver: y 0.025..0.09 (centre 0.0575), z -0.15..0.11
  const RY = 0.0575, RZ = -0.02, RL = 0.26;
  steel.push(rbox(0.05, 0.062, RL, 0.007, 0, RY, RZ, 0, 3));
  // top cover, a little wider, with a raised centre rib
  steel.push(rbox(0.053, 0.012, RL - 0.012, 0.005, 0, RY + 0.033, RZ + 0.004));
  steel.push(rbox(0.012, 0.004, RL - 0.06, 0.0018, 0, RY + 0.04, RZ - 0.004));
  // pressed side ribs (both sides)
  for (const s of [-1, 1])
    for (const y of [0.04, 0.056, 0.072]) steel.push(rbox(0.004, 0.0055, RL - 0.05, 0.0019, s * 0.0255, y, RZ - 0.004));
  // ejection port (right side): dark recess with a steel frame
  dark.push(rbox(0.004, 0.017, 0.045, 0.001, 0.0262, 0.08, -0.005));
  steel.push(rbox(0.003, 0.003, 0.05, 0.001, 0.0272, 0.0905, -0.005));
  // rear end cap and front end plate
  steel.push(rbox(0.054, 0.066, 0.012, 0.005, 0, RY, 0.112));
  steel.push(rbox(0.054, 0.066, 0.008, 0.004, 0, RY, -0.151));
  // barrel nut (knurled) and barrel with crown and bore
  steel.push(cyl(0.0185, 0.0185, 0.02, 20, 0, 0.068, -0.165));
  for (let k = 0; k < 16; k++) {
    const a = (k / 16) * Math.PI * 2;
    const g = rbox(0.0035, 0.0035, 0.018, 0.0012, 0, 0, 0);
    g.translate(Math.cos(a) * 0.0188, 0.068 + Math.sin(a) * 0.0188, -0.165);
    steel.push(g);
  }
  steel.push(cyl(0.0098, 0.0098, 0.055, 16, 0, 0.077, -0.2));
  steel.push(cyl(0.0108, 0.0108, 0.006, 16, 0, 0.077, -0.225));
  dark.push(cyl(0.0046, 0.0046, 0.004, 12, 0, 0.077, -0.2275));
  // front sight: base, protective ears, post
  steel.push(rbox(0.026, 0.008, 0.02, 0.003, 0, 0.098, -0.138));
  for (const s of [-1, 1]) steel.push(rbox(0.004, 0.022, 0.016, 0.0015, s * 0.011, 0.11, -0.138));
  steel.push(rbox(0.003, 0.016, 0.004, 0.001, 0, 0.107, -0.138));
  // rear sight: flip aperture between ears
  steel.push(rbox(0.026, 0.008, 0.022, 0.003, 0, 0.098, 0.094));
  for (const s of [-1, 1]) steel.push(rbox(0.004, 0.02, 0.018, 0.0015, s * 0.011, 0.109, 0.094));
  steel.push(rbox(0.012, 0.014, 0.003, 0.0012, 0, 0.108, 0.094));
  dark.push(cyl(0.0022, 0.0022, 0.004, 8, 0, 0.11, 0.094));
  // cocking knob slot along the top cover (dark groove)
  dark.push(rbox(0.006, 0.003, 0.09, 0.001, 0, 0.0975, -0.01));
  // polymer handguard under the front of the receiver
  poly.push(rbox(0.054, 0.03, 0.095, 0.008, 0, 0.018, -0.1, 0, 3));
  for (let k = 0; k < 5; k++) dark.push(rbox(0.056, 0.003, 0.004, 0.001, 0, 0.012, -0.135 + k * 0.016)); // finger grooves
  // grip frame (steel, joins the receiver) and polymer grip panels, raked back a little
  const RAKE = -0.12;
  const gripFrame = rbox(0.027, 0.13, 0.046, 0.006, 0, -0.035, 0.014, 0, 2);
  gripFrame.rotateX(RAKE);
  steel.push(gripFrame);
  for (const s of [-1, 1]) {
    const pnl = rbox(0.007, 0.112, 0.044, 0.0032, s * 0.0155, -0.04, 0.016, 0, 2);
    pnl.rotateX(RAKE);
    poly.push(pnl);
  }
  // grip safety (back of the grip) and the trigger guard
  const gs = rbox(0.016, 0.05, 0.008, 0.003, 0, 0.002, 0.04);
  gs.rotateX(RAKE);
  steel.push(gs);
  const guard = new THREE.TubeGeometry(new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, 0.024, -0.072), new THREE.Vector3(0, -0.012, -0.074), new THREE.Vector3(0, -0.032, -0.06),
    new THREE.Vector3(0, -0.036, -0.03), new THREE.Vector3(0, -0.03, -0.01),
  ]), 20, 0.0035, 8);
  steel.push(guard);
  const guardW = new THREE.TubeGeometry(new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, 0.024, -0.072), new THREE.Vector3(0, -0.012, -0.074), new THREE.Vector3(0, -0.032, -0.06), new THREE.Vector3(0, -0.036, -0.03), new THREE.Vector3(0, -0.03, -0.01),
  ]), 20, 0.0035, 8);
  guardW.translate(0.006, 0, 0); steel.push(guardW);
  const guardW2 = guardW.clone(); guardW2.translate(-0.012, 0, 0); steel.push(guardW2);
  // trigger (curved blade)
  const trig = new THREE.TubeGeometry(new THREE.QuadraticBezierCurve3(new THREE.Vector3(0, 0.022, -0.036), new THREE.Vector3(0, 0.0, -0.046), new THREE.Vector3(0, -0.014, -0.036)), 8, 0.0028, 6);
  trig.scale(1.6, 1, 1);
  steel.push(trig);
  // selector lever (left, above the grip) and sling loop (left front)
  steel.push(rbox(0.004, 0.008, 0.02, 0.0015, -0.0272, 0.034, 0.03));
  steel.push(cyl(0.0045, 0.0045, 0.005, 10, -0.0272, 0.034, 0.022, 'x'));
  const loop = new THREE.TorusGeometry(0.009, 0.0018, 6, 14);
  loop.rotateY(Math.PI / 2);
  loop.translate(-0.028, 0.03, -0.142);
  steel.push(loop);
  // stock folded underneath: rear hinge, two flat arms along the bottom, butt plate down at the front
  steel.push(cyl(0.007, 0.007, 0.056, 12, 0, 0.026, 0.112, 'x'));
  for (const s of [-1, 1]) {
    steel.push(rbox(0.004, 0.011, 0.24, 0.0016, s * 0.0265, 0.021, -0.012));
    steel.push(cyl(0.0045, 0.0045, 0.006, 10, s * 0.027, 0.021, -0.128, 'x'));
  }
  const butt = rbox(0.056, 0.05, 0.008, 0.004, 0, -0.006, -0.142);
  steel.push(butt);
  steel.push(rbox(0.06, 0.012, 0.012, 0.005, 0, -0.03, -0.142)); // curved butt pad edge

  const root = new THREE.Group();
  root.name = 'uzi';
  const add = (parts: Part[], mat: THREE.Material) => {
    const g = merge(parts);
    g.computeBoundingSphere();
    const mesh = new THREE.Mesh(g, mat);
    mesh.castShadow = true;
    root.add(mesh);
    return mesh;
  };
  add(steel, m.steel);
  add(poly, m.poly);
  add(dark, m.dark);

  // magazine: separate so the reload can pull it out (inside the grip, base plate below)
  const mag = new THREE.Mesh(magazineGeometry(), m.steel);
  mag.castShadow = true;
  const magRest = new THREE.Vector3(0, 0, 0);
  mag.rotation.x = RAKE;
  root.add(mag);

  // cocking knob: stem + knurled mushroom head
  const knobGeo = merge([cyl(0.0035, 0.0035, 0.012, 10, 0, 0.102, 0, 'y'), cyl(0.0085, 0.0075, 0.009, 16, 0, 0.11, 0, 'y'), cyl(0.0075, 0.006, 0.003, 16, 0, 0.1158, 0, 'y')]);
  const knob = new THREE.Mesh(knobGeo, m.steel);
  knob.position.z = 0.03;
  root.add(knob);
  return { root, mag, magRest, knob };
}

/** The 32-round box magazine: body inside the grip, steel lips at the top, base plate below the grip. */
export function magazineGeometry(): THREE.BufferGeometry {
  const parts = [
    rbox(0.021, 0.2, 0.033, 0.004, 0, -0.06, 0.012, 0, 2),
    rbox(0.027, 0.01, 0.041, 0.0035, 0, -0.163, 0.012, 0, 2),
    rbox(0.023, 0.006, 0.03, 0.002, 0, -0.156, 0.012),
  ];
  return merge(parts);
}

/** Merges parts (rounded boxes are not indexed, the rest are: all are made non-indexed first). */
function merge(parts: Part[]): THREE.BufferGeometry {
  const flat = parts.map((p) => (p.index ? p.toNonIndexed() : p));
  const g = mergeGeometries(flat, false);
  parts.forEach((p) => p.dispose());
  flat.forEach((p) => p.dispose());
  if (!g) throw new Error('[combat] gun parts do not merge');
  return g;
}

/** A spent 9 mm case (a little oversized so it reads at third-person distance): rim, extractor groove, body, open mouth. */
export function shellGeometry(): THREE.BufferGeometry {
  const s = 1.35;
  const pts = [
    [0, 0], [0.0048, 0], [0.0049, 0.0012], [0.0041, 0.0016], [0.0041, 0.0028], [0.0049, 0.0034], [0.0048, 0.019], [0.0043, 0.0192], [0.0043, 0.017],
  ].map(([r, y]) => new THREE.Vector2(r * s, (y - 0.0095) * s));
  const g = new THREE.LatheGeometry(pts, 10);
  g.rotateX(Math.PI / 2); // axis along Z
  return g;
}

// ---------------------------------------------------------------- textures

function speckle(lo: number, hi: number, seed: number): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  const img = g.createImageData(128, 128);
  let s = seed;
  const r = () => { s = (s * 16807) % 2147483647; return (s - 1) / 2147483646; };
  for (let i = 0; i < 128 * 128; i++) {
    const v = Math.round((lo + (hi - lo) * (0.5 + (r() - 0.5) * (r() < 0.15 ? 1.6 : 0.7))) * 255);
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = Math.max(0, Math.min(255, v));
    img.data[i * 4 + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(3, 3);
  return t;
}

/** Six small gradient faces (bright sky above, warm street below, a hazy horizon) for metal reflections. */
function reflectionMap(): THREE.CubeTexture {
  const face = (kind: 'side' | 'up' | 'down') => {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d')!;
    if (kind === 'up') { g.fillStyle = '#c9d8e6'; g.fillRect(0, 0, 64, 64); }
    else if (kind === 'down') { g.fillStyle = '#3d3a35'; g.fillRect(0, 0, 64, 64); }
    else {
      const gr = g.createLinearGradient(0, 0, 0, 64);
      gr.addColorStop(0, '#b9cadb'); gr.addColorStop(0.45, '#e9e4d8'); gr.addColorStop(0.55, '#6d6a64'); gr.addColorStop(1, '#34312d');
      g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
      g.fillStyle = 'rgba(40,40,45,0.55)'; // building silhouettes
      for (let x = 0; x < 64; x += 9) g.fillRect(x, 18 + ((x * 7) % 11), 7, 20);
    }
    return c;
  };
  const t = new THREE.CubeTexture([face('side'), face('side'), face('up'), face('down'), face('side'), face('side')]);
  t.colorSpace = THREE.SRGBColorSpace;
  t.needsUpdate = true;
  return t;
}
