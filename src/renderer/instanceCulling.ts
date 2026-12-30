import * as THREE from 'three';

// Per-copy culling for instanced meshes (trees, traffic, parked vehicles, far crowds, metro parts). three.js culls an
// instanced mesh as a whole, so every copy is drawn even when most of them are behind the camera. Just before the frame
// is drawn this packs, for each instanced mesh:
//   first  the copies inside the camera's view          (drawn in the main pass)
//   then   copies outside the view but inside the sun's  (drawn in the shadow pass only, so their shadows still fall
//          shadow box, if the mesh casts shadows           into view)
// and leaves out copies in neither. The packed data lives in mirror buffers swapped in for the draw and swapped back
// right after, so systems keep writing their own instance arrays unchanged. The picture is identical: only copies that
// cannot reach a pixel or a shadow texel are skipped. Bounds get a margin for vertex animation (tree sway, crowd
// frames), so nothing at a screen edge is lost.

const MARGIN = 1.0; // metres added to every copy's bounding radius

interface Packed {
  mesh: THREE.InstancedMesh;
  count: number;
  matrix: THREE.InstancedBufferAttribute;
  color: THREE.InstancedBufferAttribute | null;
  attrs: [string, THREE.BufferAttribute][];
  main: number;
  all: number;
}

const mirrors = new WeakMap<THREE.BufferAttribute, THREE.InstancedBufferAttribute>();
const hooked = new WeakSet<THREE.InstancedMesh>();
const live = new WeakMap<THREE.InstancedMesh, Packed>();
const camFrustum = new THREE.Frustum(), _pv = new THREE.Matrix4(), _m = new THREE.Matrix4(), _s = new THREE.Sphere();
let order = new Int32Array(1024);

function mirrorOf(a: THREE.BufferAttribute): THREE.InstancedBufferAttribute {
  let m = mirrors.get(a);
  if (!m || m.array.length !== a.array.length) {
    const Ctor = (a.array as Float32Array).constructor as new (n: number) => Float32Array;
    m = new THREE.InstancedBufferAttribute(new Ctor(a.array.length), a.itemSize, a.normalized, (a as THREE.InstancedBufferAttribute).meshPerAttribute ?? 1);
    m.setUsage(THREE.DynamicDrawUsage);
    mirrors.set(a, m);
  }
  return m;
}

function pack(src: THREE.BufferAttribute, idx: Int32Array, n: number): THREE.InstancedBufferAttribute {
  const dst = mirrorOf(src), k = src.itemSize, a = src.array, b = dst.array;
  for (let j = 0; j < n; j++) { const from = idx[j] * k, to = j * k; for (let e = 0; e < k; e++) b[to + e] = a[from + e]; }
  dst.clearUpdateRanges();
  dst.addUpdateRange(0, n * k);
  dst.needsUpdate = true;
  return dst;
}

/** Main pass draws only the on-screen copies; the shadow pass draws those plus the shadow-only ones. */
function hook(mesh: THREE.InstancedMesh) {
  if (hooked.has(mesh)) return;
  hooked.add(mesh);
  const before = mesh.onBeforeRender, shadow = mesh.onBeforeShadow;
  mesh.onBeforeRender = function (...args) { const p = live.get(mesh); if (p) mesh.count = p.main; before.apply(this, args); };
  mesh.onBeforeShadow = function (...args) { const p = live.get(mesh); if (p) mesh.count = p.all; shadow.apply(this, args); };
}

/**
 * Pack every visible instanced mesh for this frame; returns the undo to call right after the frame is drawn.
 * `shadows`: whether the shadow pass runs (shadow-only copies are kept only then).
 */
export function cullInstances(scene: THREE.Scene, camera: THREE.Camera, shadows: boolean): () => void {
  camera.updateMatrixWorld();
  camFrustum.setFromProjectionMatrix(_pv.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
  const meshes: THREE.InstancedMesh[] = [];
  const geoUse = new Map<THREE.BufferGeometry, number>();
  let sun: THREE.DirectionalLight | undefined;
  scene.traverseVisible((o) => {
    if ((o as THREE.InstancedMesh).isInstancedMesh) {
      const m = o as THREE.InstancedMesh;
      meshes.push(m);
      geoUse.set(m.geometry, (geoUse.get(m.geometry) ?? 0) + 1);
    } else if ((o as THREE.DirectionalLight).isDirectionalLight && (o as THREE.DirectionalLight).castShadow) sun = o as THREE.DirectionalLight;
  });
  let shadowFrustum: THREE.Frustum | undefined;
  if (shadows && sun) {
    // the same matrices the shadow pass computes for this frame
    sun.updateMatrixWorld();
    sun.target.updateMatrixWorld();
    sun.shadow.updateMatrices(sun);
    shadowFrustum = sun.shadow.getFrustum();
  }

  const done: Packed[] = [];
  for (const mesh of meshes) {
    const n = mesh.count;
    // a geometry shared by several meshes carries one set of per-copy attributes: leave those meshes alone
    if (n === 0 || geoUse.get(mesh.geometry)! > 1) continue;
    const geo = mesh.geometry;
    if (!geo.boundingSphere) geo.computeBoundingSphere();
    const bs = geo.boundingSphere!;
    // whole-mesh bounds (three's own culling and draw-order sorting) must come from all copies, before any packing
    if (mesh.boundingSphere === null) mesh.computeBoundingSphere();
    mesh.updateWorldMatrix(true, false);
    const casts = !!shadowFrustum && mesh.castShadow;
    if (order.length < n * 2) order = new Int32Array(n * 2);
    let a = 0, b = n; // on-screen copies fill from the front, shadow-only copies from the middle
    const im = mesh.instanceMatrix.array;
    for (let i = 0; i < n; i++) {
      _m.fromArray(im, i * 16).premultiply(mesh.matrixWorld);
      _s.center.copy(bs.center).applyMatrix4(_m);
      _s.radius = bs.radius * _m.getMaxScaleOnAxis() + MARGIN;
      if (camFrustum.intersectsSphere(_s)) order[a++] = i;
      else if (casts && shadowFrustum!.intersectsSphere(_s)) order[b++] = i;
    }
    const shadowOnly = b - n;
    if (a === n) continue; // everything on screen: nothing to save
    for (let j = 0; j < shadowOnly; j++) order[a + j] = order[n + j];
    const all = a + shadowOnly;
    const p: Packed = { mesh, count: n, matrix: mesh.instanceMatrix, color: mesh.instanceColor, attrs: [], main: a, all };
    mesh.instanceMatrix = pack(p.matrix, order, all);
    if (p.color) mesh.instanceColor = pack(p.color, order, all);
    for (const [k, attr] of Object.entries(geo.attributes)) {
      if (!(attr as THREE.InstancedBufferAttribute).isInstancedBufferAttribute) continue;
      p.attrs.push([k, attr as THREE.BufferAttribute]);
      geo.attributes[k] = pack(attr as THREE.BufferAttribute, order, all);
    }
    mesh.count = all;
    hook(mesh);
    live.set(mesh, p);
    done.push(p);
  }

  return () => {
    for (const p of done) {
      const { mesh } = p;
      mesh.instanceMatrix = p.matrix;
      mesh.instanceColor = p.color;
      for (const [k, attr] of p.attrs) mesh.geometry.attributes[k] = attr;
      mesh.count = p.count;
      live.delete(mesh);
    }
  };
}
