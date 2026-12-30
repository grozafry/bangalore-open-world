// Street fronts copied from photos of the real place, for venues whose entrance is not a shop board on the building.
// Bob's Bar (photos of the street side, 2023): a white compound wall with scalloped tops between square pillars, a white
// globe lamp on each pillar, a small marble-white plaque with "BOB'S BAR" in two-tone block letters and "A Byg Venture"
// under it, lit by a little spotlight, and a dark iron gate beside a pillar that opens onto the stairs up.
import * as THREE from 'three';
import { sharedUniforms } from '../core/context';
import type { Collider, Vec2 } from '../core/types';
import type { VenueFrame } from './frame';
import type { VenueDef } from './schema';
import { addVeg, type VegOut } from '../world/vegetation';

export interface StreetFront {
  group: THREE.Group;
  colliders: Collider[];
  /** Tree instances in world space (vegetation.ts addVeg layout): the venue's own tree, e.g. Bob's terrace banyan. */
  trees: number[];
  update(): void;
}

const WALL_T = 0.22, WALL_HI = 2.35, WALL_MID = 1.85, PILLAR = 0.42, PILLAR_H = 2.75, GATE_W = 1.6;
const WHITE = '#eeece6', IRON = '#2a1d17';

function plaqueTexture(): THREE.Texture | undefined {
  if (typeof document === 'undefined') return undefined;
  const W = 1024, H = 820;
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const c = cv.getContext('2d');
  if (!c) return undefined;
  // pale grey-white marble with faint veins
  c.fillStyle = '#e9e8e4'; c.fillRect(0, 0, W, H);
  let s = 7;
  const r = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  c.strokeStyle = 'rgba(150,150,150,0.18)';
  for (let i = 0; i < 26; i++) {
    c.lineWidth = 1 + r() * 2; c.beginPath();
    let x = r() * W, y = r() * H; c.moveTo(x, y);
    for (let k = 0; k < 8; k++) { x += (r() - 0.3) * 90; y += (r() - 0.5) * 60; c.lineTo(x, y); }
    c.stroke();
  }
  // two-tone geometric letters: left and right halves in different colours (maroon, brick red, mustard, brown)
  const MAROON = '#6e1f1c', RED = '#c2321f', MUSTARD = '#e3a52b', BROWN = '#4a2116';
  const rows: [string, [string, string]][][] = [
    [['B', [MAROON, RED]], ['O', [RED, MUSTARD]], ['B', [MAROON, MUSTARD]], ['’', [RED, RED]], ['S', [MUSTARD, RED]]],
    [['B', [BROWN, MUSTARD]], ['A', [MAROON, RED]], ['R', [BROWN, MUSTARD]]],
  ];
  // size the letters so the longer row fills the plaque, whatever font the system has
  const face = '"Futura", "Avenir Next", "Century Gothic", "Arial Black", sans-serif';
  let size = 340;
  const rowW = (row: [string, [string, string]][]) => row.reduce((w, [ch]) => w + c.measureText(ch).width + 6, 0);
  c.font = `900 ${size}px ${face}`;
  while (Math.max(...rows.map(rowW)) > 880 && size > 120) { size -= 10; c.font = `900 ${size}px ${face}`; }
  c.textBaseline = 'alphabetic';
  rows.forEach((row, ri) => {
    const x0 = 70, y = ri === 0 ? 345 : 665;
    let x = x0;
    for (const [ch, [a, b]] of row) {
      const w = c.measureText(ch).width;
      for (const [col, cx0, cw] of [[a, x, w / 2], [b, x + w / 2, w / 2]] as const) {
        c.save(); c.beginPath(); c.rect(cx0, y - size, cw, size * 1.15); c.clip();
        c.fillStyle = col; c.fillText(ch, x, y); c.restore();
      }
      x += w + 6;
    }
  });
  c.fillStyle = RED; c.font = '600 38px "Avenir Next", "Helvetica Neue", Arial, sans-serif';
  c.fillText('A Byg Venture', 600, 760);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** Bob's Bar: compound wall along the frontage, 1.1 m out from the building, with the gate at the street door. */
function bobsFront(def: VenueDef, frame: VenueFrame): StreetFront {
  const g = new THREE.Group();
  g.position.set(frame.origin[0], 0, frame.origin[1]);
  g.rotation.y = frame.theta;
  const fp = frame.footprintLocal;
  const zEdge = fp.reduce((m, q) => Math.max(m, q[1]), -Infinity);
  const front = fp.filter((q) => q[1] > zEdge - 0.6).map((q) => q[0]);
  const xA = Math.min(...front), xB = Math.max(...front);
  const door = def.openings.find((o) => o.kind === 'door' && o.edge === 'front');
  const portal = def.portals.find((p) => !p.interior);
  const gx = door?.along ?? (xA + xB) / 2;
  const zW = Math.min(zEdge + 1.1, (portal?.outside[1] ?? zEdge + 1.7) - 0.45);

  const white = new THREE.MeshStandardMaterial({ color: WHITE, roughness: 0.92 });
  const iron = new THREE.MeshStandardMaterial({ color: IRON, roughness: 0.6, metalness: 0.4 });
  const globe = new THREE.MeshStandardMaterial({ color: '#f4f1ea', roughness: 0.35, emissive: new THREE.Color('#ffcf8a'), emissiveIntensity: 0 });
  const tex = plaqueTexture();
  const plaque = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.55, emissive: new THREE.Color('#ffffff'), emissiveMap: tex ?? null, emissiveIntensity: 0 });
  const add = (geo: THREE.BufferGeometry, m: THREE.Material, x: number, y: number, z: number) => {
    const mesh = new THREE.Mesh(geo, m);
    mesh.position.set(x, y, z); mesh.castShadow = true; mesh.receiveShadow = true;
    g.add(mesh);
    return mesh;
  };

  // pillars: both ends, both sides of the gate, and in between at most 3.4 m apart
  const gl = gx - GATE_W / 2 - PILLAR / 2, gr = gx + GATE_W / 2 + PILLAR / 2;
  const xs: number[] = [];
  const run = (a: number, b: number) => {
    const n = Math.max(1, Math.ceil((b - a) / 3.4));
    for (let i = 0; i <= n; i++) xs.push(a + ((b - a) * i) / n);
  };
  if (gl - xA > 1) run(xA + PILLAR / 2, gl); else xs.push(gl);
  if (xB - gr > 1) run(gr, xB - PILLAR / 2); else xs.push(gr);
  const pillars = [...new Set(xs.map((x) => +x.toFixed(3)))].sort((p, q) => p - q);
  const pillarGeo = new THREE.BoxGeometry(PILLAR, PILLAR_H, PILLAR);
  const capGeo = new THREE.BoxGeometry(PILLAR + 0.1, 0.12, PILLAR + 0.1);
  const neckGeo = new THREE.CylinderGeometry(0.035, 0.05, 0.14, 8);
  const globeGeo = new THREE.SphereGeometry(0.19, 18, 12);
  for (const x of pillars) {
    add(pillarGeo, white, x, PILLAR_H / 2, zW);
    add(capGeo, white, x, PILLAR_H + 0.06, zW);
    add(neckGeo, iron, x, PILLAR_H + 0.19, zW);
    add(globeGeo, globe, x, PILLAR_H + 0.44, zW).castShadow = false;
  }

  // scalloped wall panels between neighbouring pillars (none across the gate)
  const colliders: Collider[] = [];
  const toW = (p: Vec2) => frame.toWorld(p);
  let plaqueAt: number | undefined, best = Infinity;
  for (let i = 0; i + 1 < pillars.length; i++) {
    const a = pillars[i] + PILLAR / 2, b = pillars[i + 1] - PILLAR / 2, L = b - a;
    if (L < 0.2 || (a < gx && b > gx)) continue;
    const sh = new THREE.Shape();
    sh.moveTo(0, 0); sh.lineTo(L, 0); sh.lineTo(L, WALL_HI);
    sh.quadraticCurveTo(L / 2, 2 * WALL_MID - WALL_HI, 0, WALL_HI); sh.closePath();
    const geo = new THREE.ExtrudeGeometry(sh, { depth: WALL_T, bevelEnabled: false, curveSegments: 16 });
    add(geo, white, a, 0, zW - WALL_T / 2);
    // coping: a slightly proud lip following the curved top
    const lip = new THREE.Shape();
    const lipPts = new THREE.QuadraticBezierCurve(new THREE.Vector2(L, WALL_HI), new THREE.Vector2(L / 2, 2 * WALL_MID - WALL_HI), new THREE.Vector2(0, WALL_HI)).getPoints(16);
    lip.moveTo(lipPts[0].x, lipPts[0].y - 0.07);
    for (const p of lipPts) lip.lineTo(p.x, p.y - 0.07);
    for (let k = lipPts.length - 1; k >= 0; k--) lip.lineTo(lipPts[k].x, lipPts[k].y + 0.02);
    add(new THREE.ExtrudeGeometry(lip, { depth: WALL_T + 0.08, bevelEnabled: false }), white, a, 0, zW - WALL_T / 2 - 0.04);
    const mid = (a + b) / 2;
    if (b <= gx && L > 1.5 && gx - mid < best) { best = gx - mid; plaqueAt = mid; }
  }
  for (let i = 0; i + 1 < pillars.length; i++) {
    const a = pillars[i] - PILLAR / 2, b = pillars[i + 1] + PILLAR / 2;
    if (pillars[i] < gx && pillars[i + 1] > gx) continue;
    colliders.push({ id: `front:${def.id}:${i}`, polygon: [[a, zW - 0.2], [b, zW - 0.2], [b, zW + 0.2], [a, zW + 0.2]].map((p) => toW(p as Vec2)), minY: 0, maxY: 2.6, enabled: true });
  }

  // the plaque, in a raised white frame, with its little spotlight
  if (plaqueAt !== undefined) {
    const zf = zW + WALL_T / 2;
    add(new THREE.BoxGeometry(1.2, 0.98, 0.04), white, plaqueAt, 1.42, zf + 0.02);
    add(new THREE.PlaneGeometry(1.06, 0.85), plaque, plaqueAt, 1.42, zf + 0.045).castShadow = false;
    add(new THREE.BoxGeometry(0.09, 0.07, 0.12), iron, plaqueAt, 1.98, zf + 0.07);
  }

  // iron gate, standing open on its hinge at the right-hand gate pillar
  const leaf = new THREE.Group();
  leaf.position.set(gx + GATE_W / 2, 0, zW);
  const lw = GATE_W - 0.04, lh = 2.25;
  for (const [w, h, x, y] of [[lw, 0.05, -lw / 2, 0.12], [lw, 0.05, -lw / 2, lh], [lw, 0.04, -lw / 2, 0.9], [0.05, lh, -0.03, lh / 2], [0.05, lh, -lw + 0.03, lh / 2]] as const) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.04), iron); m.position.set(x, y, 0); m.castShadow = true; leaf.add(m);
  }
  const barGeo = new THREE.BoxGeometry(0.022, lh - 0.1, 0.022);
  for (let x = -0.13; x > -lw + 0.08; x -= 0.12) { const m = new THREE.Mesh(barGeo, iron); m.position.set(x, lh / 2 + 0.06, 0); leaf.add(m); }
  leaf.rotation.y = -1.45; // swung inward against the wall
  g.add(leaf);

  // dark timber pergola over the stair court behind the wall: posts just inside the wall, a beam along their tops and
  // joists back to the building face (the photos show it standing above the wall)
  const timber = new THREE.MeshStandardMaterial({ color: '#3b2418', roughness: 0.8 });
  const zP = zW - 0.4, topY = 4.9;
  const postGeo = new THREE.BoxGeometry(0.16, topY, 0.16);
  const posts: number[] = [];
  for (let x = xA + 0.6; x <= xB - 0.6 + 1e-6; x += Math.max(2.4, (xB - xA - 1.2) / Math.max(1, Math.round((xB - xA - 1.2) / 3)))) posts.push(x);
  for (const x of posts) if (Math.abs(x - gx) > GATE_W / 2 + 0.2) add(postGeo, timber, x, topY / 2, zP);
  add(new THREE.BoxGeometry(xB - xA - 0.8, 0.22, 0.18), timber, (xA + xB) / 2, topY - 0.11, zP);
  const joistL = zP - zEdge + 0.1;
  if (joistL > 0.2) {
    const joistGeo = new THREE.BoxGeometry(0.1, 0.18, joistL);
    for (let x = xA + 0.5; x <= xB - 0.5; x += 0.9) add(joistGeo, timber, x, topY + 0.09, zEdge + joistL / 2 - 0.05);
  }

  // the banyan growing through the terrace, standing in the tree pit the interior leaves for it
  const trees: VegOut = { veg: [] };
  for (const f of def.furniture) {
    if (f.family !== 'tree_pit') continue;
    const [wx, wz] = frame.toWorld(f.position);
    const elev = def.floors.find((fl) => fl.id === f.floor)?.elevation ?? 0;
    addVeg(trees, 'banyan', wx, elev, wz, 0.7, 1);
  }

  return {
    group: g,
    colliders,
    trees: trees.veg,
    update() {
      const n = sharedUniforms.uNight.value;
      globe.emissiveIntensity = 0.15 + 2.6 * n;
      plaque.emissiveIntensity = 0.55 * n;
    },
  };
}

const FRONTS: Record<string, (def: VenueDef, frame: VenueFrame) => StreetFront> = {
  venue_bobs_bar: bobsFront,
};

export function streetFrontFor(def: VenueDef, frame: VenueFrame): StreetFront | undefined {
  return FRONTS[def.id]?.(def, frame);
}
