// Loads the character glTFs once (data/generated/characters, built by tools/characters/build.mjs), keeps one template
// per avatar and the clips per gender, and spawns CharacterInstances (SkeletonUtils.clone: geometry, materials and
// textures are shared by every clone).
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { OUTFITS, type CharactersManifest, type ClipName, type ClipMeta, type Gender, type Recolour } from './catalog';
import { CharacterInstance } from './instance';
import { sitMeasureOf, type SitMeasure } from './measure';

export interface CharacterTemplate {
  name: string;
  gender: Gender;
  /** Standing height, metres (unscaled). */
  height: number;
  /** Avatar hip height / clip hip height (children < 1): clips are re-rooted with it, strides shrink with it. */
  hipScale: number;
  model: THREE.Object3D;
  /** Far LOD: simplified geometry, its RGBA atlas, and the vertex-animation texture (rows: frame k position, frame k normal). */
  lod: { geometry: THREE.BufferGeometry; map: THREE.Texture; vat: THREE.DataTexture; frames: number };
}

const BASE = '/characters/';

class CharacterLibrary {
  manifest?: CharactersManifest;
  readonly templates = new Map<string, CharacterTemplate>();
  private clipsByGender = new Map<Gender, Map<string, THREE.AnimationClip>>();
  private scaled = new Map<string, Map<string, THREE.AnimationClip>>();
  private loading?: Promise<void>;
  private loaded = false;

  /** True once every avatar and clip is loaded. Until then nothing can be spawned (callers draw no one). */
  get ready() { return this.loaded; }

  /** Loads everything once; later calls return the same promise. */
  load(): Promise<void> {
    this.loading ??= this.loadAll().catch((e) => { console.error('[characters] load failed', e); this.loading = undefined; });
    return this.loading;
  }

  private async loadAll() {
    const r = await fetch(BASE + 'manifest.json');
    if (!r.ok) throw new Error(`manifest ${r.status}`);
    const manifest = (await r.json()) as CharactersManifest;
    const loader = new GLTFLoader();
    const [m, f, ...chars] = await Promise.all([
      loader.loadAsync(BASE + manifest.anims.m.file), loader.loadAsync(BASE + manifest.anims.f.file),
      ...Object.values(manifest.characters).map((info) => loader.loadAsync(BASE + info.file)),
    ]);
    this.ingest(manifest, { m: m.animations, f: f.animations }, Object.keys(manifest.characters).map((name, i) => [name, chars[i].scene]));
  }

  /** Takes the parsed glTFs (the browser loader above, or a test reading the files in node). */
  ingest(manifest: CharactersManifest, anims: Record<Gender, THREE.AnimationClip[]>, scenes: [name: string, scene: THREE.Object3D][]) {
    for (const g of ['m', 'f'] as Gender[]) {
      const map = new Map<string, THREE.AnimationClip>();
      for (const c of anims[g]) map.set(c.name, c);
      // jump: a frozen sprint stride (frame chosen by the instance)
      const sp = map.get('sprint');
      if (sp) { const j = sp.clone(); j.name = 'jump'; map.set('jump', j); }
      this.clipsByGender.set(g, map);
    }
    for (const [name, scene] of scenes) this.templates.set(name, this.makeTemplate(name, manifest.characters[name], scene));
    this.manifest = manifest;
    this.loaded = true;
  }

  private makeTemplate(name: string, info: CharactersManifest['characters'][string], scene: THREE.Object3D): CharacterTemplate {
    const model = scene.getObjectByName('Character')!;
    model.removeFromParent();
    model.updateMatrixWorld(true);
    model.traverse((o) => {
      const m = o as THREE.SkinnedMesh;
      if (!m.isSkinnedMesh) return;
      m.castShadow = true;
      m.receiveShadow = true;
      m.computeBoundingSphere();
      m.boundingSphere!.radius *= 1.6; // covers every clip (sitting, reaching) from the bind-pose sphere
      for (const mat of [m.material].flat() as THREE.MeshStandardMaterial[]) {
        if (mat.map) mat.map.anisotropy = 4;
        if (mat.alphaTest > 0) mat.side = THREE.DoubleSide;
        mat.envMapIntensity = 0;
      }
    });
    const lodMesh = scene.getObjectByName('lod') as THREE.Mesh;
    const lg = lodMesh.geometry;
    const pos = lg.getAttribute('position'), nor = lg.getAttribute('normal');
    const mp = lg.morphAttributes.position!, mn = lg.morphAttributes.normal!;
    const n = pos.count, frames = mp.length;
    const data = new Float32Array(n * frames * 2 * 4);
    for (let f = 0; f < frames; f++) {
      for (let i = 0; i < n; i++) {
        const o = ((f * 2) * n + i) * 4, on = ((f * 2 + 1) * n + i) * 4;
        data[o] = pos.getX(i) + mp[f].getX(i); data[o + 1] = pos.getY(i) + mp[f].getY(i); data[o + 2] = pos.getZ(i) + mp[f].getZ(i); data[o + 3] = 1;
        data[on] = nor.getX(i) + mn[f].getX(i); data[on + 1] = nor.getY(i) + mn[f].getY(i); data[on + 2] = nor.getZ(i) + mn[f].getZ(i);
      }
    }
    const vat = new THREE.DataTexture(data, n, frames * 2, THREE.RGBAFormat, THREE.FloatType);
    vat.needsUpdate = true;
    const geometry = new THREE.BufferGeometry();
    geometry.setIndex(lg.index);
    geometry.setAttribute('position', pos);
    geometry.setAttribute('normal', nor);
    geometry.setAttribute('uv', lg.getAttribute('uv'));
    geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.9, 0), 1.2);
    const map = (lodMesh.material as THREE.MeshStandardMaterial).map!;
    return { name, gender: info.gender, height: info.height, hipScale: info.hipScale, model, lod: { geometry, map, vat, frames: frames - 1 } };
  }

  has(name: string) { return this.templates.has(name); }
  template(name: string) { return this.templates.get(name); }

  clipMeta(gender: Gender, name: ClipName): ClipMeta { return this.manifest!.anims[gender].clips[name]; }

  private seats = new Map<string, SitMeasure>();
  /** A sit clip measured on the avatar's own skinned mesh at the clip's start, unscaled metres above the clip's floor. */
  sitMeasure(t: CharacterTemplate, clip: string): SitMeasure {
    const key = t.name + ':' + clip;
    let v = this.seats.get(key);
    if (!v) {
      const c = this.clip(t.gender, t.hipScale, clip);
      v = c ? sitMeasureOf(SkeletonUtils.clone(t.model), c) : { seat: 0.43 * t.hipScale, sole: 0, hip: 0.59 * t.hipScale };
      this.seats.set(key, v);
    }
    return v;
  }

  /** The clip for an avatar; children get a copy with the root height scaled to their hips. */
  clip(gender: Gender, hipScale: number, name: string): THREE.AnimationClip | undefined {
    const base = this.clipsByGender.get(gender);
    if (!base) return undefined;
    if (Math.abs(hipScale - 1) < 0.01) return base.get(name);
    const key = `${gender}:${hipScale.toFixed(3)}`;
    let m = this.scaled.get(key);
    if (!m) this.scaled.set(key, (m = new Map()));
    let c = m.get(name);
    if (!c) {
      const src = base.get(name);
      if (!src) return undefined;
      c = src.clone();
      for (const t of c.tracks) if (t.name === 'Bip01.position') t.values = t.values.map((v) => v * hipScale);
      m.set(name, c);
    }
    return c;
  }

  /** A new animated copy of an avatar (in a staff outfit, catalog OUTFITS), or undefined until load() has finished. */
  spawn(name: string, outfit?: string): CharacterInstance | undefined {
    const t = this.templates.get(name);
    if (!t) return undefined;
    const model = SkeletonUtils.clone(t.model);
    const rules = outfit ? OUTFITS[outfit]?.recolour[name] : undefined;
    if (rules) model.traverse((o) => {
      const m = o as THREE.SkinnedMesh;
      if (m.isSkinnedMesh && (m.material as THREE.Material).name === 'skin') m.material = this.outfitMaterial(name, outfit!, m.material as THREE.MeshStandardMaterial, rules);
    });
    const slim = outfit ? OUTFITS[outfit]?.slim?.[name] : undefined;
    if (slim) { model.scale.x *= slim; model.scale.z *= slim; }
    return new CharacterInstance(t, model, this);
  }

  private outfits = new Map<string, THREE.MeshStandardMaterial>();
  /** The avatar's body material with its white shirt recoloured, made once per avatar and outfit. */
  private outfitMaterial(name: string, outfit: string, base: THREE.MeshStandardMaterial, rules: Recolour[]): THREE.MeshStandardMaterial {
    const key = name + ':' + outfit;
    let mat = this.outfits.get(key);
    if (mat) return mat;
    const img = base.map!.image as CanvasImageSource & { width: number; height: number };
    const cv = document.createElement('canvas');
    cv.width = img.width; cv.height = img.height;
    const g = cv.getContext('2d')!;
    g.drawImage(img, 0, 0);
    const w = cv.width, h = Math.floor(cv.height);
    const data = g.getImageData(0, 0, w, h);
    const px = data.data;
    const cols = rules.map((r) => new THREE.Color(r.colour));
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const r = px[i] / 255, gg = px[i + 1] / 255, b = px[i + 2] / 255;
      const mx = Math.max(r, gg, b), mn = Math.min(r, gg, b);
      const white = mx >= 0.55 && mx - mn <= 0.16;
      const warm = r > 0.35 && r - b > 0.22 && r > gg + 0.08;
      const u = x / w, v = y / h;
      // clothing is the left half of every Rocketbox atlas
      const k = rules.findIndex((ru) => (ru.any || (ru.warm ? warm : white)) && (ru.zones ? ru.zones.some(([u0, v0, u1, v1]) => u >= u0 && u <= u1 && v >= v0 && v <= v1) : u < 0.5));
      if (k < 0) continue;
      const c = cols[k];
      if (rules[k].tint) { px[i] = Math.round(px[i] * Math.sqrt(c.r)); px[i + 1] = Math.round(px[i + 1] * Math.sqrt(c.g)); px[i + 2] = Math.round(px[i + 2] * Math.sqrt(c.b)); continue; }
      const shade = rules[k].hair
        ? 0.75 + 0.5 * Math.abs(Math.sin(x * 1.7 + Math.sin(y * 0.31) * 3)) * (0.6 + 0.4 * Math.sin(y * 2.3 + x * 0.2))
        : 0.45 + 0.55 * Math.min(1, mx / 0.92); // keeps the folds
      px[i] = Math.round(Math.sqrt(c.r) * 255 * shade); px[i + 1] = Math.round(Math.sqrt(c.g) * 255 * shade); px[i + 2] = Math.round(Math.sqrt(c.b) * 255 * shade);
    }
    g.putImageData(data, 0, 0);
    const map = new THREE.CanvasTexture(cv);
    map.flipY = base.map!.flipY; map.colorSpace = base.map!.colorSpace; map.anisotropy = 4;
    mat = base.clone();
    mat.map = map;
    this.outfits.set(key, mat);
    return mat;
  }
}

export { CharacterLibrary };
export const characters = new CharacterLibrary();
