import { TREE_MODELS } from './tree-catalog';
import { mixC, type RGB } from './util';

/**
 * Bengaluru street trees and bushes, drawn with the downloaded models (tools/trees, src/world/treeRender.ts).
 * Cell building only records instances here (model, position, turn, scale, tint); the tree renderer draws every
 * loaded cell's instances with one instanced mesh per model and level of detail.
 *
 * Species -> model: rain -> 'rain' (the mango tree reshaped wide and flat), banyan -> 'banyan', palm -> 'palm',
 * gulmohar / gulmoharFlower / neem / ashoka -> 'broadleaf' (the mango tree's natural shape) with their own
 * proportions and tint; shrubs and hedges -> the bush models.
 */

export type TreeKind = 'rain' | 'gulmohar' | 'gulmoharFlower' | 'palm' | 'neem' | 'ashoka' | 'banyan';
export type BushModel = 'bush_big_a' | 'bush_big_b' | 'bush_mid_a' | 'bush_mid_b' | 'bush_small_a' | 'bush_small_b';
export type VegModel = 'rain' | 'broadleaf' | 'banyan' | 'palm' | BushModel;

/** Model index of each model id (instances store the index). */
export const VEG_MODELS = TREE_MODELS.map((m) => m.id as VegModel);
const modelIndex = (id: VegModel) => {
  const i = VEG_MODELS.indexOf(id);
  if (i < 0) throw new Error(`vegetation: no model '${id}' in tree-catalog`);
  return i;
};

/** How each species uses its model: horizontal / vertical scale and leaf tint. */
const LOOK: Record<TreeKind, { model: VegModel; sxz: number; sy: number; tint: RGB }> = {
  rain: { model: 'rain', sxz: 1.2, sy: 1.1, tint: [0.76, 0.84, 0.7] },
  banyan: { model: 'banyan', sxz: 1, sy: 1, tint: [0.95, 1, 0.95] },
  palm: { model: 'palm', sxz: 1, sy: 1, tint: [1, 1, 1] },
  gulmohar: { model: 'broadleaf', sxz: 1.0, sy: 0.85, tint: [0.85, 0.82, 0.7] },
  gulmoharFlower: { model: 'broadleaf', sxz: 1.0, sy: 0.85, tint: [1.0, 0.74, 0.56] },
  neem: { model: 'broadleaf', sxz: 0.82, sy: 0.9, tint: [0.78, 0.82, 0.72] },
  ashoka: { model: 'broadleaf', sxz: 0.5, sy: 1.0, tint: [0.72, 0.78, 0.68] },
};

/** Trunk radius at the base of each species (before the per-tree scale), from the model's measured trunk. */
export const TRUNK_R = Object.fromEntries(
  (Object.keys(LOOK) as TreeKind[]).map((k) => [k, TREE_MODELS[modelIndex(LOOK[k].model)].trunkR * LOOK[k].sxz]),
) as Record<TreeKind, number>;

/** Instance records: model index, x, y, z, yaw, sx, sy, sz, r, g, b (STRIDE floats each). */
export const VEG_STRIDE = 11;

export interface VegOut {
  veg: number[];
  /** optional: records each tree's scale, keyed by treeKey(x, z) (street detail fits trunk bands with it) */
  treeScale?: Map<number, number>;
}
export const treeKey = (x: number, z: number) => Math.round(x * 10) * 100003 + Math.round(z * 10);

/** Records one model instance. */
export function addVeg(out: VegOut, model: VegModel, x: number, y: number, z: number, yaw: number, sx: number, sy = sx, sz = sx, tint: RGB = [1, 1, 1]) {
  const k = 1 / Math.max(1, tint[0], tint[1], tint[2]); // tints only darken: leaves never come out brighter than lit
  out.veg.push(modelIndex(model), x, y, z, yaw, sx, sy, sz, tint[0] * k, tint[1] * k, tint[2] * k);
}

/** Deterministic species choice from a 0..1 roll. */
export function pickSpecies(roll: number): TreeKind {
  if (roll < 0.34) return 'rain';
  if (roll < 0.52) return 'gulmohar';
  if (roll < 0.57) return 'gulmoharFlower';
  if (roll < 0.67) return 'palm';
  if (roll < 0.82) return 'ashoka';
  return 'neem';
}

/** One tree: random turn, scale 0.8-1.25 (times size: smaller where the street is narrow), height and dry-leaf tint. */
export function addTree(out: VegOut, kind: TreeKind, x: number, z: number, rnd: () => number, size = 1): void {
  const look = LOOK[kind];
  const sc = (0.8 + rnd() * 0.45) * size;
  const h = 0.95 + rnd() * 0.12;
  const dry = rnd();
  const tint = mixC(look.tint, [look.tint[0] * 1.08, look.tint[1] * 1.02, look.tint[2] * 0.8], dry * dry * 0.8);
  out.treeScale?.set(treeKey(x, z), sc);
  addVeg(out, look.model, x, 0, z, rnd() * Math.PI * 2, sc * look.sxz, sc * h * look.sy, sc * look.sxz, tint);
}

const SHRUBS: BushModel[] = ['bush_big_a', 'bush_big_b', 'bush_mid_a', 'bush_mid_b'];

/** Loose shrub (parks, medians). */
export function addShrub(out: VegOut, x: number, y: number, z: number, rnd: () => number, scale = 1) {
  addVeg(out, SHRUBS[Math.floor(rnd() * SHRUBS.length) % SHRUBS.length], x, y, z, rnd() * Math.PI * 2, scale * (0.85 + rnd() * 0.3));
}

/** Clipped hedge piece about 2 m long along yaw (park edges, medians): two bushes squeezed into a low box. */
export function addHedge(out: VegOut, x: number, y: number, z: number, yaw: number, rnd: () => number, height = 0.9) {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  for (const o of [-0.5, 0.5]) {
    const m: BushModel = rnd() < 0.5 ? 'bush_mid_a' : 'bush_mid_b';
    addVeg(out, m, x + c * o, y, z - s * o, yaw + rnd() * 0.6, 1.9, height * (0.9 + rnd() * 0.15), 1.4);
  }
}
