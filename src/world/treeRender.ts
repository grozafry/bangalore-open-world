// Draws the street trees and bushes with the downloaded models built by tools/trees/build.mjs
// (data/generated/trees/*.glb). Cells record instances (vegetation.ts addVeg) into a VegLayer; every frame the renderer
// skips cells outside the camera frustum or the detail distance and sorts the rest into instanced meshes per model:
//   near  full model (leaves + tiled bark), casts shadows
//   mid   far model, casts shadows (inside the sun's shadow box)
//   far   far model, no shadows
// Bushes have near and far only, and stop at BUSH_FAR_R.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { sharedUniforms } from '../core/context';
import { bake } from '../traffic/assets';
import { TREE_FILES, TREE_MODELS } from './tree-catalog';
import { VEG_STRIDE } from './vegetation';

/** Level-of-detail radii (metres from the camera, ground distance). */
const TREE_NEAR_R = 45, TREE_MID_R = 85, BUSH_NEAR_R = 28, BUSH_FAR_R = 120;

interface ModelArt {
  id: string;
  bush: boolean;
  /** largest reach from the trunk (canopy radius or height), for cell bounds */
  reach: number;
  near: { geo: THREE.BufferGeometry; mat: THREE.Material }[];
  far: THREE.BufferGeometry;
  farMat: THREE.Material;
}

let loading: Promise<ModelArt[]> | undefined;

/** Loads every tree file once (index = TREE_MODELS index); later calls return the same promise. */
export function loadTreeArt(): Promise<ModelArt[]> {
  loading ??= loadAll();
  return loading;
}

async function loadAll(): Promise<ModelArt[]> {
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const files = new Map<string, { scene: THREE.Object3D; leaf: THREE.Material; bark?: THREE.Material }>();
  await Promise.all(TREE_FILES.map(async (f) => {
    const gltf = await loader.loadAsync('/trees/' + f.file);
    gltf.scene.updateMatrixWorld(true);
    let leafMap: THREE.Texture | null = null, barkMap: THREE.Texture | null = null, projected = false;
    gltf.scene.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
      if (!m?.map) return;
      if (m.name.startsWith('bark')) { barkMap = m.map; projected = m.name === 'bark_projected'; }
      else leafMap = m.map;
    });
    if (!leafMap) throw new Error(`trees ${f.file}: no leaf atlas`);
    (leafMap as THREE.Texture).anisotropy = 4;
    const leaf = treeMaterial(new THREE.MeshLambertMaterial({ map: leafMap, vertexColors: true, alphaTest: 0.5, side: THREE.DoubleSide }), true);
    const bark = barkMap ? treeMaterial(new THREE.MeshLambertMaterial({ map: barkMap, vertexColors: true }), false, projected) : undefined;
    files.set(f.file, { scene: gltf.scene, leaf, bark });
  }));
  return TREE_MODELS.map((e) => {
    const f = files.get(e.file)!;
    const mesh = (name: string) => {
      const m = f.scene.getObjectByName(name) as THREE.Mesh | undefined;
      if (!m?.isMesh) throw new Error(`trees ${e.file}: no mesh '${name}'`);
      return bake(m);
    };
    const near = [{ geo: mesh(e.id), mat: f.leaf }];
    if (e.bark) near.push({ geo: mesh(`${e.id}_bark`), mat: f.bark! });
    return { id: e.id, bush: e.id.startsWith('bush'), reach: Math.max(e.radius, e.height), near, far: mesh(`${e.id}_far`), farMat: f.leaf };
  });
}

/** Share of street-lamp light that reaches leaves. */
const LEAF_LAMP = 0.3;

/** Bark photo repeats per metre of trunk (projected bark). */
const BARK_TILE = 0.8;

/**
 * Lambert tree material: a slight wind sway (grows with height above 1.5 m, phase from the tree's position) and, on
 * leaves, the same lighting on both faces of a card (normals point out of the canopy, not out of the card). Projected
 * bark samples its photo from the model-space position along the three axes, blended by the normal, so the trunk has
 * no uv seams or stretch.
 * Checked against three r187 chunks: begin_vertex declares `transformed`; instanceMatrix is declared by the program
 * prefix under USE_INSTANCING; normal_fragment_begin flips by faceDirection under DOUBLE_SIDED.
 */
function treeMaterial(m: THREE.MeshLambertMaterial, leaf: boolean, projected = false): THREE.MeshLambertMaterial {
  m.onBeforeCompile = (s) => {
    s.uniforms.uTime = sharedUniforms.uTime;
    s.uniforms.uRain = sharedUniforms.uRain;
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime;\nuniform float uRain;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
#ifdef USE_INSTANCING
{
  vec2 ip = instanceMatrix[3].xz;
  float sw = (0.004 + 0.006 * uRain) * max(0.0, position.y - 1.5);
  transformed.x += sin(uTime * 1.1 + ip.x * 0.31 + ip.y * 0.17 + position.y * 0.15) * sw;
  transformed.z += cos(uTime * 0.9 + ip.y * 0.29 + ip.x * 0.13 + position.y * 0.12) * sw * 0.7;
}
#endif`);
    if (projected) {
      s.vertexShader = s.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vBarkP;\nvarying vec3 vBarkN;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\n  vBarkP = position;\n  vBarkN = objectNormal;');
      s.fragmentShader = s.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vBarkP;\nvarying vec3 vBarkN;')
        .replace('#include <map_fragment>', `{
  vec3 bw = pow(abs(normalize(vBarkN)), vec3(4.0));
  bw /= bw.x + bw.y + bw.z;
  vec3 q = vBarkP * ${BARK_TILE.toFixed(2)};
  diffuseColor *= texture2D(map, q.zy) * bw.x + texture2D(map, q.xz) * bw.y + texture2D(map, q.xy) * bw.z;
}`);
    }
    if (leaf) {
      // street lamps sit in or under the crowns and cast no shadow, so every leaf facing one would glow; leaves take
      // LEAF_LAMP of the lamp light (lights_fragment_begin r187: the point-light loop calls getPointLightInfo once)
      s.fragmentShader = s.fragmentShader
        .replace('#include <normal_fragment_begin>', THREE.ShaderChunk.normal_fragment_begin.replace('normal *= faceDirection;', ''))
        .replace('#include <lights_fragment_begin>', THREE.ShaderChunk.lights_fragment_begin.replace(
          'getPointLightInfo( pointLight, geometryPosition, directLight );',
          `getPointLightInfo( pointLight, geometryPosition, directLight );\n\t\tdirectLight.color *= ${LEAF_LAMP.toFixed(2)};`));
    }
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uRain;')
      .replace('#include <color_fragment>', '#include <color_fragment>\n  diffuseColor.rgb *= 1.0 - 0.22 * uRain;');
  };
  m.customProgramCacheKey = () => 'tree_' + (leaf ? 'leaf' : projected ? 'bark_projected' : 'bark');
  return m;
}

/** Instances of one cell: VEG_STRIDE floats each (vegetation.ts), plus its bounds. */
interface VegCell { data: Float32Array; box: THREE.Box3; anchor: THREE.Object3D }

/** Every loaded cell's tree / bush instances (filled by cell building, read by the renderer). */
export class VegLayer {
  readonly cells = new Map<string, VegCell>();

  /** Registers a cell's instances; anchor.visible (the streamer's detail distance) switches them on and off. */
  add(key: string, veg: number[], anchor: THREE.Object3D) {
    const data = Float32Array.from(veg);
    const box = new THREE.Box3();
    const p = new THREE.Vector3();
    for (let i = 0; i < data.length; i += VEG_STRIDE) {
      const m = TREE_MODELS[data[i]], sxz = Math.max(data[i + 5], data[i + 7]), sy = data[i + 6];
      const r = m.radius * sxz;
      box.expandByPoint(p.set(data[i + 1] - r, data[i + 2], data[i + 3] - r));
      box.expandByPoint(p.set(data[i + 1] + r, data[i + 2] + m.height * sy, data[i + 3] + r));
    }
    this.cells.set(key, { data, box, anchor });
  }

  remove(key: string) {
    this.cells.delete(key);
  }
}

/** One instanced mesh that grows its capacity as needed. */
class Batch {
  mesh: THREE.InstancedMesh;
  n = 0;
  constructor(private root: THREE.Group, private geo: THREE.BufferGeometry, private mat: THREE.Material, private cast: boolean, cap: number) {
    this.mesh = this.make(cap);
  }
  private make(cap: number) {
    const mesh = new THREE.InstancedMesh(this.geo, this.mat, cap);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3).fill(1), 3);
    mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false; // culled per cell on the CPU
    mesh.castShadow = this.cast;
    mesh.receiveShadow = true;
    mesh.count = 0;
    mesh.visible = false;
    this.root.add(mesh);
    return mesh;
  }
  push(m: ArrayLike<number>, r: number, g: number, b: number) {
    if (this.n >= this.mesh.instanceMatrix.count) {
      const old = this.mesh, cap = old.instanceMatrix.count * 2;
      this.mesh = this.make(cap);
      (this.mesh.instanceMatrix.array as Float32Array).set((old.instanceMatrix.array as Float32Array).subarray(0, this.n * 16));
      (this.mesh.instanceColor!.array as Float32Array).set((old.instanceColor!.array as Float32Array).subarray(0, this.n * 3));
      this.root.remove(old);
      old.dispose();
    }
    (this.mesh.instanceMatrix.array as Float32Array).set(m, this.n * 16);
    const c = this.mesh.instanceColor!.array as Float32Array;
    c[this.n * 3] = r; c[this.n * 3 + 1] = g; c[this.n * 3 + 2] = b;
    this.n++;
  }
  end() {
    const mesh = this.mesh, n = this.n;
    mesh.count = n;
    mesh.visible = n > 0;
    if (!n) return;
    mesh.instanceMatrix.clearUpdateRanges();
    mesh.instanceMatrix.addUpdateRange(0, n * 16);
    mesh.instanceMatrix.needsUpdate = true;
    mesh.instanceColor!.clearUpdateRanges();
    mesh.instanceColor!.addUpdateRange(0, n * 3);
    mesh.instanceColor!.needsUpdate = true;
  }
  dispose() {
    this.root.remove(this.mesh);
    this.mesh.dispose();
  }
}

interface Slot { near: Batch[]; mid?: Batch; far: Batch; bush: boolean }

export class TreeRenderer {
  readonly root = new THREE.Group();
  private slots: Slot[];
  private frustum = new THREE.Frustum();
  private pv = new THREE.Matrix4();
  private m = new Float32Array(16);
  /** instances and triangles drawn last frame (main pass), for the debug overlay / checks */
  stats = { instances: 0, triangles: 0, drawCalls: 0 };

  constructor(art: ModelArt[], private layer: VegLayer, parent: THREE.Object3D) {
    this.root.name = 'trees';
    this.slots = art.map((a) => ({
      bush: a.bush,
      near: a.near.map((p) => new Batch(this.root, p.geo, p.mat, true, a.bush ? 512 : 32)),
      mid: a.bush ? undefined : new Batch(this.root, a.far, a.farMat, true, 64),
      far: new Batch(this.root, a.far, a.farMat, false, a.bush ? 1024 : 256),
    }));
    parent.add(this.root);
  }

  update(camera: THREE.Camera) {
    this.pv.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.pv);
    const cx = camera.position.x, cz = camera.position.z;
    for (const s of this.slots) { for (const b of s.near) b.n = 0; if (s.mid) s.mid.n = 0; s.far.n = 0; }
    const m = this.m;
    m[3] = 0; m[7] = 0; m[11] = 0; m[15] = 1; m[4] = 0; m[6] = 0;
    for (const cell of this.layer.cells.values()) {
      if (!cell.anchor.visible || !this.frustum.intersectsBox(cell.box)) continue;
      const d = cell.data;
      for (let i = 0; i < d.length; i += VEG_STRIDE) {
        const s = this.slots[d[i]];
        const x = d[i + 1], z = d[i + 3];
        const d2 = (x - cx) * (x - cx) + (z - cz) * (z - cz);
        let list: Batch[];
        if (s.bush) {
          if (d2 > BUSH_FAR_R * BUSH_FAR_R) continue;
          list = d2 < BUSH_NEAR_R * BUSH_NEAR_R ? s.near : [s.far];
        } else list = d2 < TREE_NEAR_R * TREE_NEAR_R ? s.near : d2 < TREE_MID_R * TREE_MID_R ? [s.mid!] : [s.far];
        // local x -> (cos, 0, -sin) * sx, y -> sy, z -> (sin, 0, cos) * sz (MeshBuilder.append's turn)
        const c = Math.cos(d[i + 4]), sn = Math.sin(d[i + 4]);
        m[0] = c * d[i + 5]; m[1] = 0; m[2] = -sn * d[i + 5];
        m[5] = d[i + 6];
        m[8] = sn * d[i + 7]; m[9] = 0; m[10] = c * d[i + 7];
        m[12] = x; m[13] = d[i + 2]; m[14] = z;
        for (const b of list) b.push(m, d[i + 8], d[i + 9], d[i + 10]);
      }
    }
    let inst = 0, tris = 0, calls = 0;
    for (const s of this.slots) for (const b of [...s.near, ...(s.mid ? [s.mid] : []), s.far]) {
      b.end();
      if (!b.n) continue;
      inst += b.n; calls++;
      tris += (b.mesh.geometry.index!.count / 3) * b.n;
    }
    this.stats = { instances: inst, triangles: tris, drawCalls: calls };
  }

  dispose() {
    this.root.parent?.remove(this.root);
    for (const s of this.slots) for (const b of [...s.near, ...(s.mid ? [s.mid] : []), s.far]) b.dispose();
  }
}
