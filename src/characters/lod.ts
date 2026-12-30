// Near / far level of detail for crowds.
//   selectNear: which people get a full skinned character (the nearest, with hysteresis so nobody flickers at the edge).
//   FarCrowd:   everyone else, one InstancedMesh per avatar of its ~1.5k-triangle LOD, animated by a vertex-animation
//               texture (8 walk frames + 1 idle frame baked by tools/characters/build.mjs). Same atlas colours as the
//               near character, so the swap at the LOD distance is not visible as a change of person.
import * as THREE from 'three';
import type { CharacterTemplate } from './library';

/**
 * Picks up to `max` indices with the smallest squared distance. People already near (in `current`) stay until rOut;
 * others enter inside rIn. Infinite / NaN distances never qualify. Result is sorted nearest first.
 */
export function selectNear(d2: ArrayLike<number>, current: ReadonlySet<number>, max: number, rIn: number, rOut: number): number[] {
  const in2 = rIn * rIn, out2 = rOut * rOut;
  const cand: number[] = [];
  for (let i = 0; i < d2.length; i++) {
    const d = d2[i];
    if (!(d < Infinity)) continue;
    if (d < in2 || (current.has(i) && d < out2)) cand.push(i);
  }
  // current members win ties within 15 % so two people at the cap boundary do not swap every frame
  const key = (i: number) => d2[i] * (current.has(i) ? 0.85 * 0.85 : 1);
  cand.sort((a, b) => key(a) - key(b));
  if (cand.length > max) cand.length = max;
  return cand;
}

/** Far-crowd frame for a locomotion phase (0..1) or -1 for the idle frame. */
export function farFrame(phase: number, moving: boolean, frames = 8): number {
  return moving ? (((phase % 1) + 1) % 1) * frames : -1;
}

const VERT_DECL = `#include <common>
uniform highp sampler2D uVat;
uniform float uVatFrames;
attribute float iFrame;
vec3 vatPos; vec3 vatNor;
void vatFetch() {
  int f0, f1; float t = 0.0;
  if (iFrame < 0.0) { f0 = int(uVatFrames); f1 = f0; }
  else { float ff = mod(iFrame, uVatFrames); f0 = int(floor(ff)); f1 = (f0 + 1) % int(uVatFrames); t = fract(ff); }
  vatPos = mix(texelFetch(uVat, ivec2(gl_VertexID, f0 * 2), 0).xyz, texelFetch(uVat, ivec2(gl_VertexID, f1 * 2), 0).xyz, t);
  vatNor = normalize(mix(texelFetch(uVat, ivec2(gl_VertexID, f0 * 2 + 1), 0).xyz, texelFetch(uVat, ivec2(gl_VertexID, f1 * 2 + 1), 0).xyz, t));
}`;

class FarSet {
  readonly mesh: THREE.InstancedMesh;
  readonly frame: THREE.InstancedBufferAttribute;
  n = 0;
  constructor(t: CharacterTemplate, cap: number) {
    const g = t.lod.geometry.clone();
    this.frame = new THREE.InstancedBufferAttribute(new Float32Array(cap), 1);
    this.frame.setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('iFrame', this.frame);
    const mat = new THREE.MeshLambertMaterial({ map: t.lod.map, alphaTest: 0.5, side: THREE.DoubleSide });
    const uniforms = { uVat: { value: t.lod.vat }, uVatFrames: { value: t.lod.frames } };
    mat.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, uniforms);
      s.vertexShader = s.vertexShader
        .replace('#include <common>', VERT_DECL)
        .replace('#include <beginnormal_vertex>', 'vatFetch();\nvec3 objectNormal = vatNor;')
        .replace('#include <begin_vertex>', 'vec3 transformed = vatPos;');
    };
    mat.customProgramCacheKey = () => 'far_crowd_vat';
    this.mesh = new THREE.InstancedMesh(g, mat, cap);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false;
    this.mesh.count = 0;
  }
  dispose() { this.mesh.geometry.dispose(); (this.mesh.material as THREE.Material).dispose(); }
}

/** Far people: call begin(), add() each one, end() once per frame. */
export class FarCrowd {
  readonly group = new THREE.Group();
  private sets = new Map<string, FarSet>();
  constructor(private cap: number) { this.group.name = 'far-crowd'; }

  begin() { for (const s of this.sets.values()) s.n = 0; }

  /** matrix: world transform of the person (feet at origin, facing -Z); frame from farFrame(). */
  add(t: CharacterTemplate, matrix: THREE.Matrix4, frame: number) {
    let s = this.sets.get(t.name);
    if (!s) { s = new FarSet(t, this.cap); this.sets.set(t.name, s); this.group.add(s.mesh); }
    if (s.n >= this.cap) return;
    s.mesh.setMatrixAt(s.n, matrix);
    s.frame.array[s.n] = frame;
    s.n++;
  }

  end() {
    for (const s of this.sets.values()) {
      s.mesh.count = s.n;
      s.mesh.visible = s.n > 0;
      if (s.n) { s.mesh.instanceMatrix.needsUpdate = true; s.frame.needsUpdate = true; }
    }
  }

  /** Draw calls this frame (one per avatar in view range). */
  drawCalls() { let n = 0; for (const s of this.sets.values()) if (s.n) n++; return n; }

  dispose() { for (const s of this.sets.values()) s.dispose(); this.sets.clear(); this.group.removeFromParent(); }
}
