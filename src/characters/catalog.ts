// The cast: which Rocketbox avatar (data/generated/characters/<name>.glb) plays whom, and the clip names.

export type Gender = 'm' | 'f';

/** Normalised clip names (tools/characters/clips.mjs), plus 'move' = the walk / run / sprint blend driven by setSpeed. */
export type ClipName =
  | 'walk' | 'walk_slow' | 'stroll' | 'run' | 'sprint' | 'idle' | 'look_around' | 'wait' | 'sit_chair' | 'sit_table'
  | 'sit_relaxed' | 'drink' | 'drink_idle' | 'talk' | 'talk_angry' | 'angry' | 'phone' | 'work_table' | 'wave' | 'shrug';
export type ActionName = ClipName | 'move' | 'jump';

export const PLAYER_CHARACTER = 'Male_Adult_17';

/** Street people and their relative frequency. Uniformed people are a small share. */
export const STREET_CAST: [name: string, weight: number][] = [
  ['Male_Adult_15', 10], // white kurta-pyjama
  ['Male_Adult_09', 8], ['Male_Adult_12', 8], ['Male_Adult_14', 7], ['Male_Adult_04', 6], ['Male_Adult_05', 6], ['Male_Adult_10', 6],
  ['Wood_Male_01', 5], ['Business_Male_07', 6], ['Business_Male_05', 3],
  ['Female_Adult_06', 7], ['Female_Adult_09', 7], ['Female_Adult_03', 6], ['Female_Adult_05', 6], ['Female_Adult_12', 5],
  ['Female_Adult_01', 4], ['Business_Female_01', 4],
  ['Delivery_Male_01', 3], ['Gardener_Male_01', 1.5], ['Construction_Male_07', 1.2], ['Security_Male_01', 1], ['Police_Male_01', 0.8],
  ['Chef_Female_01', 0.5],
];
export const CHILD_CAST = ['Female_Child_02', 'Male_Child_02'];
/** Drivers standing by their auto / arguing after a crash. */
export const DRIVER_CAST = ['Male_Adult_15', 'Male_Adult_12', 'Male_Adult_14', 'Male_Adult_09', 'Wood_Male_01', 'Delivery_Male_01'];
/** Venue staff by role; patrons use STREET_CAST without the uniforms. */
export const STAFF_CAST: Record<string, string[]> = {
  counter: ['Chef_Female_01', 'Business_Male_07', 'Male_Adult_12'],
  bartender: ['Business_Male_07', 'Male_Adult_12', 'Business_Female_01'],
  waiter: ['Male_Adult_12', 'Business_Male_07', 'Chef_Female_01'],
  floor: ['Security_Male_01', 'Business_Female_01', 'Business_Male_05'],
};
/**
 * Staff uniforms made by recolouring an avatar's texture. A rule recolours white fabric (light grey-white pixels) or,
 * with any, every pixel in its zones, with warm, strongly warm-coloured pixels (orange or brown trim); hair adds fine strands; tint multiplies the texture instead (skin tone). Zones are rectangles in texture fractions
 * [u0, v0, u1, v1] (no zones: the whole clothing half); the first matching rule wins. cast = the avatars that wear it.
 */
export interface Recolour { colour: string; zones?: [number, number, number, number][]; any?: boolean; warm?: boolean; hair?: boolean; tint?: boolean }
/** slim: width (x, z) factor per avatar for a leaner build. */
export const OUTFITS: Record<string, { cast: string[]; recolour: Record<string, Recolour[]>; slim?: Record<string, number> }> = {
  // Bob's Bar: black shirt with red collar and cuffs; the woman's black suit gets a red shirt
  black_red: {
    cast: ['Sports_Male_03', 'Business_Male_06', 'Business_Female_01', 'Male_Adult_07', 'Medical_Male_01', 'Male_Adult_15'],
    recolour: {
      Sports_Male_03: [
        { colour: '#a8231b', zones: [[0.14, 0, 0.36, 0.75]], warm: true },
        { colour: '#1b1b1e', zones: [[0, 0, 0.5, 0.58], [0.14, 0.58, 0.36, 1]], any: true },
        { colour: '#d9b69c', zones: [[0.5, 0, 1, 0.62], [0, 0.58, 0.14, 1], [0.36, 0.58, 0.5, 1]], any: true, tint: true },
      ],
      Business_Male_06: [
        { colour: '#a8231b', zones: [[0.215, 0.32, 0.29, 0.41], [0, 0.78, 0.15, 0.85], [0.35, 0.78, 0.5, 0.85]] },
        { colour: '#1b1b1e' },
        { colour: '#b88a6c', zones: [[0.5, 0, 1, 0.62], [0, 0.83, 0.13, 1], [0.37, 0.83, 0.5, 1]], any: true, tint: true },
      ],
      Male_Adult_07: [
        { colour: '#a8231b', zones: [[0.19, 0.42, 0.31, 0.8]], warm: true },
        { colour: '#1b1b1e', zones: [[0, 0, 0.5, 0.83]], any: true },
        { colour: '#b88a6c', zones: [[0.5, 0, 1, 0.62], [0, 0.83, 0.13, 1], [0.37, 0.83, 0.5, 1]], any: true, tint: true },
      ],
      Medical_Male_01: [
        { colour: '#a8231b', zones: [[0, 0.78, 0.15, 0.85], [0.35, 0.78, 0.5, 0.85]] },
        { colour: '#1b1b1e' },
        { colour: '#b88a6c', zones: [[0.5, 0, 1, 0.62], [0, 0.83, 0.13, 1], [0.37, 0.83, 0.5, 1]], any: true, tint: true },
      ],
      // black kurta-shirt with red cuffs; his skullcap becomes close-cropped black hair
      Male_Adult_15: [
        { colour: '#16110e', zones: [[0.555, 0.62, 0.94, 0.76], [0.845, 0.7, 1, 1]], any: true, hair: true },
        { colour: '#a8231b', zones: [[0, 0.77, 0.145, 0.83], [0.355, 0.77, 0.5, 0.83]] },
        { colour: '#1b1b1e' },
        // warmer, browner skin on the face and hands
        { colour: '#b88a6c', zones: [[0.5, 0, 1, 0.62], [0, 0.83, 0.13, 1], [0.37, 0.83, 0.5, 1]], any: true, tint: true },
      ],
      Business_Male_07: [
        { colour: '#a8231b', zones: [[0.215, 0.41, 0.275, 0.49], [0.01, 0.78, 0.155, 0.835], [0.345, 0.78, 0.495, 0.835]] },
        { colour: '#1b1b1e' },
      ],
      Business_Female_01: [{ colour: '#a8231b' }],
    },
    slim: { Male_Adult_15: 0.86, Business_Male_06: 0.92 },
  },
};
export const UNIFORMS = new Set(['Delivery_Male_01', 'Gardener_Male_01', 'Construction_Male_07', 'Security_Male_01', 'Police_Male_01', 'Chef_Female_01']);

/** Weighted pick from a cast list with r in [0,1). */
export function pickWeighted(cast: [string, number][], r: number): string {
  let total = 0;
  for (const [, w] of cast) total += w;
  let x = r * total;
  for (const [n, w] of cast) { x -= w; if (x < 0) return n; }
  return cast[cast.length - 1][0];
}

export interface ClipMeta { duration: number; speed: number; loop: boolean }
export interface CharactersManifest {
  anims: Record<Gender, { file: string; hipHeight: number; sit: Record<string, { seat: number; hip: number }>; clips: Record<ClipName, ClipMeta> }>;
  characters: Record<string, { file: string; gender: Gender; height: number; hipHeight: number; hipScale: number; hair: boolean; lodFrames: number }>;
}
