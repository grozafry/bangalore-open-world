// Loads the vehicle models built by tools/vehicles/build.mjs (data/generated/vehicles/*.glb) once, for traffic, parked
// vehicles and the player's vehicles. Each .glb holds 'body' (near), 'body_far' (far, wheels baked in) and 'wheel' (one
// right-hand wheel, hub at the origin). Vertex attribute _KIND marks paint, glass and lamps (KIND below).
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { sharedUniforms } from '../core/context';
import { loadRiders, type Rider, type RiderSeat } from './riders';
import { VEHICLE_CATALOG, type VehicleCatalogEntry } from './vehicle-catalog';

/** Lamp state bits (per instance attribute aState): headlights, brake lights, left / right indicator (blinking). */
export const LAMP = { head: 1, brake: 2, left: 4, right: 8 } as const;

export interface VehicleArt {
  entry: VehicleCatalogEntry;
  /** Near model: group 0 opaque (material body), group 1 glass (material glass). */
  near: THREE.BufferGeometry;
  /** Far model (glass drawn opaque). */
  far: THREE.BufferGeometry;
  /** One right-hand wheel, hub at the origin (left wheels are turned half a turn about Y). */
  wheel: THREE.BufferGeometry;
  body: THREE.MeshStandardMaterial;
  glass: THREE.MeshStandardMaterial;
}

export interface VehicleAssets {
  art: VehicleArt[];
  /** Seated drivers / riders per seat type, hip at the origin (vehicle-local axes): see riders.ts. */
  riders: Record<RiderSeat, Rider[]>;
}

let loading: Promise<VehicleAssets> | undefined;
let loaded: VehicleAssets | undefined;

/** The loaded vehicle models, or undefined until loadVehicleAssets() has finished. */
export const vehicleAssets = () => loaded;

/** Loads every catalog vehicle once; later calls return the same promise. */
export function loadVehicleAssets(): Promise<VehicleAssets> {
  loading ??= loadAll().then((a) => (loaded = a));
  return loading;
}

async function loadAll(): Promise<VehicleAssets> {
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const env = reflectionMap();
  const ridersP = loadRiders();
  const art = await Promise.all(VEHICLE_CATALOG.map(async (entry) => {
    const gltf = await loader.loadAsync('/vehicles/' + entry.file);
    gltf.scene.updateMatrixWorld(true);
    const meshOf = (name: string) => {
      const m = gltf.scene.getObjectByName(name) as THREE.Mesh | undefined;
      if (!m?.isMesh) throw new Error(`vehicle ${entry.id}: no mesh '${name}'`);
      return m;
    };
    const bodyMesh = meshOf('body');
    const map = (bodyMesh.material as THREE.MeshStandardMaterial).map;
    const near = bake(bodyMesh), far = bake(meshOf('body_far')), wheel = bake(meshOf('wheel'));
    // glass is stored last in the near model
    const kind = near.getAttribute('aKind'), idx = near.index!;
    let g = idx.count;
    while (g >= 3 && kind.getX(idx.getX(g - 3)) === 2) g -= 3;
    near.addGroup(0, g, 0);
    near.addGroup(g, idx.count - g, 1);
    const side = entry.twoSided ? THREE.DoubleSide : THREE.FrontSide;
    const body = vehicleMaterial(new THREE.MeshStandardMaterial({ map, vertexColors: true, roughness: 0.62, metalness: 0, envMap: env, envMapIntensity: 0.5, side }));
    const glass = vehicleMaterial(new THREE.MeshStandardMaterial({
      map, vertexColors: true, color: 0x7d8a96, roughness: 0.06, metalness: 0, envMap: env, envMapIntensity: 1,
      transparent: true, opacity: 0.55, depthWrite: false, side,
    }));
    return { entry, near, far, wheel, body, glass };
  }));
  return { art, riders: await ridersP };
}

/** Geometry of a loaded mesh in its file's vehicle frame, as plain float attributes (the file stores them quantized). */
export function bake(mesh: THREE.Mesh): THREE.BufferGeometry {
  const src = mesh.geometry, g = new THREE.BufferGeometry();
  for (const [name, a] of Object.entries(src.attributes)) {
    const n = a.itemSize, out = new Float32Array(a.count * n);
    for (let i = 0; i < a.count; i++) {
      out[i * n] = a.getX(i);
      if (n > 1) out[i * n + 1] = a.getY(i);
      if (n > 2) out[i * n + 2] = a.getZ(i);
      if (n > 3) out[i * n + 3] = a.getW(i);
    }
    g.setAttribute(name === '_kind' ? 'aKind' : name, new THREE.BufferAttribute(out, n));
  }
  g.setIndex(src.index!.clone());
  g.applyMatrix4(mesh.matrixWorld);
  return g;
}

/**
 * Vehicle shading: paint (kind 1) takes the instance colour and a glossier finish; lamps (kinds 3-5) glow from the
 * per-instance lamp state (LAMP bits in aState): headlights, tail / brake lights, indicators blinking on their side.
 */
function vehicleMaterial(m: THREE.MeshStandardMaterial): THREE.MeshStandardMaterial {
  m.onBeforeCompile = (s) => {
    s.uniforms.uNight = sharedUniforms.uNight;
    s.uniforms.uTime = sharedUniforms.uTime;
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aKind;\nattribute float aState;\nvarying float vKind;\nvarying float vState;\nvarying float vSide;')
      .replace('#include <color_vertex>', `// three r187: vColor is always vec4 (see color_vertex); the instance colour tints the paint only
#if defined( USE_COLOR ) || defined( USE_COLOR_ALPHA ) || defined( USE_INSTANCING_COLOR ) || defined( USE_BATCHING_COLOR )
vColor = vec4(1.0);
#endif
#ifdef USE_COLOR_ALPHA
vColor *= color;
#elif defined( USE_COLOR )
vColor.rgb *= color;
#endif
#ifdef USE_INSTANCING_COLOR
if (aKind > 0.5 && aKind < 1.5) vColor.rgb *= abs(instanceColor.rgb);
#endif
vKind = aKind; vState = aState; vSide = position.x;`);
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vKind;\nvarying float vState;\nvarying float vSide;\nuniform float uNight;\nuniform float uTime;')
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nif (vKind > 0.5 && vKind < 1.5) roughnessFactor = 0.3;')
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nif (vKind > 0.5 && vKind < 1.5) metalnessFactor = 0.25;')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
float lHead = mod(vState, 2.0), lBrake = mod(floor(vState / 2.0), 2.0);
float lTurn = mod(floor(vState / (vSide < 0.0 ? 4.0 : 8.0)), 2.0) * step(0.5, fract(uTime * 1.5));
if (vKind > 2.5 && vKind < 3.5) totalEmissiveRadiance += vec3(1.7, 1.6, 1.3) * lHead;
if (vKind > 3.5 && vKind < 4.5) totalEmissiveRadiance += vec3(1.5, 0.06, 0.04) * (0.45 * lHead + 1.3 * lBrake);
if (vKind > 4.5) totalEmissiveRadiance += vec3(1.7, 0.75, 0.05) * lTurn;`);
  };
  m.customProgramCacheKey = () => 'vehicle_glb_' + (m.transparent ? 'g' : 'b');
  return m;
}

/** Small sky / street reflection cube for paint and glass. */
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
      g.fillStyle = 'rgba(40,40,45,0.55)';
      for (let x = 0; x < 64; x += 9) g.fillRect(x, 18 + ((x * 7) % 11), 7, 20);
    }
    return c;
  };
  const t = new THREE.CubeTexture([face('side'), face('side'), face('up'), face('down'), face('side'), face('side')]);
  t.colorSpace = THREE.SRGBColorSpace;
  t.needsUpdate = true;
  return t;
}

/** Reflections dimmed at night (call once per frame). */
export function setVehicleDaylight(a: VehicleAssets, night: number) {
  const k = 1 - 0.85 * night;
  for (const v of a.art) { v.body.envMapIntensity = 0.5 * k; v.glass.envMapIntensity = k; }
}
