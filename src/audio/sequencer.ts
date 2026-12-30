/**
 * Pure, deterministic song generator for the procedural music (no AudioContext here, so it is unit-testable).
 * generateSong(style, seed) -> bars of drum hits and note events. Same style + seed = same song.
 * Time is in 16th-note "steps"; one bar = 16 steps.
 */
export type MusicStyle =
  | 'bar_rock' | 'pub_retro' | 'lounge_house' | 'cafe_lofi' | 'cafe_acoustic' | 'restaurant_instrumental'
  | 'fastfood_pop' | 'shop_pop' | 'radio_filmi' | 'radio_kannada_folk' | 'radio_carnatic' | 'radio_edm' | 'radio_classic_rock';

export type Lane = 'k' | 's' | 'h' | 'o' | 'c' | 't' | 'T' | 'd' | 'n' | 'D' | 'g' | 'N' | 'm' | 'M' | 'r' | 'x';
export type Kit = 'rock' | 'funk' | 'house' | 'lofi' | 'acoustic' | 'pop' | 'edm' | 'indian';
export type VoiceName =
  | 'bass_saw' | 'bass_sub' | 'bass_pluck' | 'bass_sq' | 'power' | 'dist_lead' | 'stab' | 'pad' | 'strings' | 'supersaw'
  | 'rhodes' | 'gtr' | 'sitar' | 'veena' | 'flute' | 'shehnai' | 'nadaswaram' | 'violin' | 'synth_lead' | 'bell'
  | 'tanpura' | 'riser' | 'epiano';

export interface DrumHit { step: number; lane: Lane; vel: number }
export interface NoteEv { step: number; dur: number; midi: number; vel: number; voice: VoiceName; from?: number }
export interface Bar { section: string; drums: DrumHit[]; notes: NoteEv[] }
export interface Song { style: MusicStyle; bpm: number; swing: number; swingGrid: number; kit: Kit; pump: boolean; tonic: number; crackle: boolean; bars: Bar[]; loopStart: number }

export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function hashStr(s: string) { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; }

// ------------------------------------------------------------------ scales
const MAJOR = [0, 2, 4, 5, 7, 9, 11], MINOR = [0, 2, 3, 5, 7, 8, 10], DORIAN = [0, 2, 3, 5, 7, 9, 10], MIXO = [0, 2, 4, 5, 7, 9, 10];
const HMINOR = [0, 2, 3, 5, 7, 8, 11], YAMAN = [0, 2, 4, 6, 7, 9, 11], BHAIRAVI = [0, 1, 3, 5, 7, 8, 10];
const MAYAMALAVA = [0, 1, 4, 5, 7, 8, 11], KALYANI = [0, 2, 4, 6, 7, 9, 11];
const MINOR_PENT = [0, 3, 5, 7, 10], MAJOR_PENT = [0, 2, 4, 7, 9], BLUES = [0, 3, 5, 6, 7, 10], MOHANAM = [0, 2, 4, 7, 9];

export function semis(scale: number[], idx: number): number {
  const n = scale.length;
  return scale[((idx % n) + n) % n] + 12 * Math.floor(idx / n);
}
function fold(m: number, lo: number, hi: number) { while (m < lo) m += 12; while (m > hi) m -= 12; return m; }

// ------------------------------------------------------------------ style specs
type Mode = 'none' | 'hats' | 'light' | 'full' | 'build';
interface Plan { name: string; bars: number; prog: 'A' | 'B'; d: Mode; b: boolean; c: boolean; l: boolean; p: boolean; r: boolean }
const P = (name: string, bars: number, prog: 'A' | 'B', d: Mode, flags: string): Plan => ({ name, bars, prog, d, b: flags.includes('b'), c: flags.includes('c'), l: flags.includes('l'), p: flags.includes('p'), r: flags.includes('r') });
type Hits = number[][]; // [step, dur, toneIdx?]
interface Spec {
  bpm: [number, number]; swing: number; swingGrid: number; kit: Kit; pump?: boolean; crackle?: boolean;
  tonics: number[]; scales: number[][]; leadScales?: number[][];
  progsA: number[][]; progsB: number[][];
  drums: Partial<Record<Lane, string | string[]>>; lightLanes?: Lane[]; fillLanes?: Lane[]; ghostKick?: boolean;
  bass?: { voice: VoiceName; pats: string[]; gate: number };
  chords?: { voice: VoiceName; hits: Hits[]; fold: [number, number]; ext7?: boolean; ext9?: boolean; vel: number; strum?: number; power?: boolean };
  pad?: { voice: VoiceName; fold: [number, number]; ext7?: boolean; vel: number };
  drone?: boolean;
  lead?: { voices: VoiceName[]; rhythms: number[][]; rest: number; range: [number, number]; start: number; oct: number; glide: number; grace: number; vel: number };
  plan: Plan[]; loopFrom: number;
}

const FOUR = 'x...x...x...x...';
const SPECS: Record<MusicStyle, Spec> = {
  bar_rock: {
    bpm: [96, 118], swing: 0.2, swingGrid: 4, kit: 'rock', tonics: [4, 7, 9, 2, 0], scales: [MIXO, MAJOR], leadScales: [BLUES],
    progsA: [[0, 0, 0, 0, 3, 3, 0, 0, 4, 3, 0, 4], [0, 3, 4, 3, 0, 3, 4, 4]], progsB: [[0, 4, 5, 3], [3, 3, 0, 0, 4, 4, 0, 4]],
    drums: { k: ['x.......x.x.....', 'x.....x.x.......'], s: '....x.......x...', h: 'x.x.x.x.x.x.x.x.', o: '..............x.' },
    bass: { voice: 'bass_saw', pats: ['x.x.x.x.x.x.x.x.', 'x.x.o.x.x.x.o.x.'], gate: 0.85 },
    chords: { voice: 'power', hits: [[[0, 1.7], [2, 1.7], [4, 1.7], [6, 1.7], [8, 1.7], [10, 1.7], [12, 1.7], [14, 1.7]], [[0, 3], [3, 3], [6, 2], [8, 3], [11, 3], [14, 2]], [[0, 8], [8, 8]]], fold: [40, 54], vel: 0.9, power: true },
    lead: { voices: ['dist_lead'], rhythms: [[0, 3, 6, 8, 12], [0, 2, 4, 8, 10, 12], [0, 6, 8, 14], [2, 4, 6, 10, 12, 14]], rest: 0.18, range: [2, 11], start: 5, oct: 2, glide: 0.35, grace: 0.1, vel: 0.9 },
    plan: [P('intro', 4, 'A', 'hats', 'bc'), P('A', 12, 'A', 'full', 'bcl'), P('B', 8, 'B', 'full', 'bcl'), P('A', 12, 'A', 'full', 'bcl'), P('B', 8, 'B', 'full', 'bcl')], loopFrom: 1,
  },
  radio_classic_rock: {
    bpm: [104, 132], swing: 0, swingGrid: 4, kit: 'rock', tonics: [4, 9, 2, 7], scales: [MINOR, DORIAN], leadScales: [MINOR_PENT],
    progsA: [[0, 6, 5, 6], [0, 5, 2, 6], [0, 2, 3, 4]], progsB: [[5, 6, 0, 0], [3, 4, 0, 0]],
    drums: { k: ['x.....x.x.x.....', 'x.......x.x...x.', 'x.x.....x.x.....'], s: '....x.......x...', h: 'x.x.x.x.x.x.x.x.', o: ['.............x..', '......x.......x.'] },
    bass: { voice: 'bass_saw', pats: ['x.x.x.x.x.x.x.x.', 'x..x..x.x.x.x...', 'x.x.xfx.x.x.xfx.'], gate: 0.8 },
    chords: { voice: 'power', hits: [[[0, 1.6], [2, 1.6], [3, 1.6], [6, 1.6], [8, 1.6], [10, 1.6], [11, 1.6], [14, 1.6]], [[0, 6], [6, 2], [8, 8]], [[0, 4], [4, 4], [8, 4], [12, 4]]], fold: [38, 52], vel: 1, power: true },
    lead: { voices: ['dist_lead'], rhythms: [[0, 4, 6, 8, 12, 14], [0, 3, 6, 10], [0, 2, 4, 6, 8, 10, 12, 14], [0, 8, 10, 12]], rest: 0.15, range: [3, 13], start: 7, oct: 2, glide: 0.5, grace: 0.12, vel: 0.95 },
    plan: [P('intro', 4, 'A', 'hats', 'bc'), P('A', 8, 'A', 'full', 'bcl'), P('B', 8, 'B', 'full', 'bcl'), P('A', 8, 'A', 'full', 'bcl'), P('solo', 8, 'A', 'full', 'bcl'), P('B', 8, 'B', 'full', 'bc')], loopFrom: 1,
  },
  pub_retro: {
    bpm: [104, 116], swing: 0.1, swingGrid: 2, kit: 'funk', tonics: [9, 2, 4, 7], scales: [DORIAN, MINOR],
    progsA: [[0, 3, 0, 3], [0, 3, 0, 4], [5, 3, 0, 4]], progsB: [[3, 4, 2, 5], [1, 4, 0, 0]],
    drums: { k: [FOUR, 'x.....x.x..x....'], c: '....x.......x...', h: 'xoxoxoxoxoxoxoxo', o: '..x...x...x...x.' }, fillLanes: ['c', 't', 'T'],
    bass: { voice: 'bass_pluck', pats: ['x..xo.x.x.xo..x.', 'x.xo.xx.x..xo.x.', 'x..x.fx.x..x.fxo'], gate: 0.55 },
    chords: { voice: 'stab', hits: [[[2, 0.8], [3, 0.8], [6, 0.8], [8, 0.8], [11, 0.8], [14, 0.8]], [[0, 0.8], [2, 0.8], [3, 0.8], [5, 0.8], [8, 0.8], [10, 0.8], [11, 0.8], [13, 0.8]]], fold: [53, 72], ext7: true, vel: 0.75 },
    pad: { voice: 'strings', fold: [55, 79], ext7: true, vel: 0.7 },
    lead: { voices: ['synth_lead'], rhythms: [[0, 3, 6, 10], [2, 6, 8, 11, 14], [0, 4, 8, 12]], rest: 0.25, range: [4, 12], start: 7, oct: 1, glide: 0.1, grace: 0.15, vel: 0.7 },
    plan: [P('intro', 4, 'A', 'hats', 'bc'), P('A', 8, 'A', 'full', 'bcpl'), P('B', 8, 'B', 'full', 'bcpl'), P('A', 8, 'A', 'full', 'bcpl'), P('break', 4, 'B', 'light', 'bp')], loopFrom: 1,
  },
  lounge_house: {
    bpm: [118, 123], swing: 0.06, swingGrid: 2, kit: 'house', pump: true, tonics: [9, 0, 5, 2, 7], scales: [MINOR, DORIAN],
    progsA: [[0, 5, 3, 4], [0, 3, 5, 4], [0, 0, 5, 6]], progsB: [[3, 4, 0, 0], [5, 6, 0, 2]],
    drums: { k: FOUR, c: '....x.......x...', o: '..x...x...x...x.', h: 'o.o.o.o.o.o.o.o.', r: '.o.o.o.o.o.o.o.o' }, lightLanes: ['k', 'o', 'r'],
    bass: { voice: 'bass_sub', pats: ['..x...x...x...x.', '..x..ox...x..o.x', '..x...xo..x...x.'], gate: 0.5 },
    chords: { voice: 'epiano', hits: [[[0, 2.5], [3, 2], [6, 1.5], [10, 3], [14, 1.5]], [[2, 2], [5, 1.5], [8, 2.5], [11, 2]], [[0, 3], [6, 3], [10, 2]]], fold: [55, 76], ext7: true, ext9: true, vel: 0.7, strum: 0.12 },
    pad: { voice: 'pad', fold: [55, 79], ext7: true, vel: 0.6 },
    lead: { voices: ['bell', 'synth_lead'], rhythms: [[2, 6, 10, 13], [0, 3, 8, 11], [4, 10, 14]], rest: 0.35, range: [3, 11], start: 6, oct: 2, glide: 0, grace: 0.05, vel: 0.5 },
    plan: [P('intro', 4, 'A', 'light', 'bp'), P('A', 8, 'A', 'full', 'bcp'), P('B', 8, 'B', 'full', 'bcpl'), P('A', 8, 'A', 'full', 'bcpl'), P('break', 4, 'B', 'none', 'cp')], loopFrom: 1,
  },
  cafe_lofi: {
    bpm: [70, 84], swing: 0.28, swingGrid: 2, kit: 'lofi', crackle: true, tonics: [0, 5, 7, 2, 9], scales: [MINOR, DORIAN], leadScales: [MINOR_PENT],
    progsA: [[1, 4, 0, 0], [0, 5, 3, 4], [5, 1, 4, 0]], progsB: [[3, 4, 0, 5], [2, 5, 1, 4]],
    drums: { k: ['x.....x...x.....', 'x......xx.x.....', 'x.....x....x..x.'], s: ['....x.......x...', '....x..o....x..o'], h: 'xoxoxoxoxoxoxoxo' }, lightLanes: ['h', 'k'], ghostKick: true,
    bass: { voice: 'bass_sub', pats: ['x.....x.x.......', 'x.......f.x.....', 'x.....o...x.f...'], gate: 0.9 },
    chords: { voice: 'rhodes', hits: [[[0, 10], [10, 6]], [[0, 6], [6, 10]], [[0, 16]], [[0, 7], [8, 8]]], fold: [53, 77], ext7: true, ext9: true, vel: 0.75, strum: 0.2 },
    lead: { voices: ['epiano', 'bell'], rhythms: [[0, 6, 10], [2, 8, 12], [0, 3, 8, 11], [6, 14]], rest: 0.35, range: [3, 10], start: 6, oct: 2, glide: 0, grace: 0.08, vel: 0.55 },
    plan: [P('intro', 2, 'A', 'none', 'c'), P('A', 8, 'A', 'full', 'bcl'), P('B', 8, 'B', 'full', 'bcl'), P('A', 8, 'A', 'full', 'bc'), P('B', 8, 'B', 'light', 'bcl')], loopFrom: 1,
  },
  cafe_acoustic: {
    bpm: [84, 104], swing: 0.1, swingGrid: 2, kit: 'acoustic', tonics: [7, 0, 2, 9, 4], scales: [MAJOR, MIXO], leadScales: [MAJOR_PENT],
    progsA: [[0, 4, 5, 3], [0, 5, 3, 4], [0, 3, 0, 4]], progsB: [[5, 3, 0, 4], [3, 0, 4, 5]],
    drums: { k: ['x.......x.......', 'x.......x.x.....'], x: '....x.......x...', r: 'x.o.x.o.x.o.x.o.' }, lightLanes: ['r'],
    chords: { voice: 'gtr', hits: [[[0, 3, 0], [2, 2, 2], [4, 2, 3], [6, 2, 2], [8, 3, 1], [10, 2, 2], [12, 2, 3], [14, 2, 2]], [[0, 4, 0], [3, 2, 2], [4, 2, 3], [7, 1, 2], [8, 4, 1], [11, 2, 2], [12, 2, 3], [14, 2, 2]], [[0, 3, 0], [2, 2, 1], [4, 2, 2], [6, 2, 3], [8, 3, 0], [10, 2, 1], [12, 2, 2], [14, 2, 3]]], fold: [52, 76], vel: 0.8, strum: 0.1 },
    lead: { voices: ['flute', 'bell'], rhythms: [[0, 4, 6, 10, 12], [2, 6, 8, 14], [0, 6, 8, 12]], rest: 0.3, range: [2, 10], start: 5, oct: 2, glide: 0.15, grace: 0.1, vel: 0.6 },
    plan: [P('intro', 4, 'A', 'none', 'c'), P('A', 8, 'A', 'full', 'cl'), P('B', 8, 'B', 'full', 'cl'), P('A', 8, 'A', 'full', 'cl'), P('B', 4, 'B', 'light', 'c')], loopFrom: 1,
  },
  restaurant_instrumental: {
    bpm: [84, 98], swing: 0, swingGrid: 4, kit: 'indian', tonics: [0, 2, 5, 7, 9], scales: [YAMAN, BHAIRAVI, DORIAN],
    progsA: [[0, 0, 0, 0]], progsB: [[0, 0, 0, 0]],
    drums: { g: 'xooxxooxx....oox', N: 'xooxxooxxxxxxoox', r: '.o.o.o.o.o.o.o.o' }, lightLanes: ['N'], fillLanes: ['N', 'g'],
    drone: true,
    lead: { voices: ['flute', 'sitar'], rhythms: [[0, 2, 4, 6, 8, 10, 12], [0, 4, 6, 8, 12], [0, 3, 4, 8, 11, 12], [0, 8]], rest: 0.2, range: [3, 14], start: 7, oct: 2, glide: 0.6, grace: 0.25, vel: 0.65 },
    plan: [P('alap', 4, 'A', 'none', 'rl'), P('gat', 8, 'A', 'light', 'l'), P('A', 8, 'A', 'full', 'l'), P('B', 8, 'B', 'full', 'l'), P('A', 8, 'A', 'full', 'l')], loopFrom: 1,
  },
  fastfood_pop: {
    bpm: [118, 128], swing: 0, swingGrid: 2, kit: 'pop', pump: true, tonics: [0, 7, 5, 2, 9], scales: [MAJOR], leadScales: [MAJOR_PENT, MAJOR],
    progsA: [[0, 4, 5, 3], [5, 3, 0, 4], [0, 5, 3, 4]], progsB: [[3, 0, 4, 5], [5, 4, 3, 4]],
    drums: { k: [FOUR, 'x.......x.x.....'], c: '....x.......x...', h: 'x.x.x.x.x.x.x.x.', o: '..x...x...x...x.' },
    bass: { voice: 'bass_sq', pats: ['x.x.x.x.x.x.x.x.', 'x.xox.xox.xox.xo', 'x..x..x.x..x..x.'], gate: 0.6 },
    chords: { voice: 'stab', hits: [[[0, 1.5], [3, 1.5], [6, 1.5], [8, 1.5], [11, 1.5], [14, 1.5]], [[0, 3], [4, 3], [8, 3], [12, 3]]], fold: [57, 76], vel: 0.7 },
    pad: { voice: 'supersaw', fold: [55, 79], vel: 0.6 },
    lead: { voices: ['synth_lead'], rhythms: [[0, 2, 4, 8, 10, 12], [0, 3, 6, 8, 11, 14], [0, 4, 6, 8, 12]], rest: 0.15, range: [4, 13], start: 8, oct: 2, glide: 0, grace: 0, vel: 0.75 },
    plan: [P('intro', 2, 'A', 'hats', 'bc'), P('A', 8, 'A', 'full', 'bcpl'), P('B', 8, 'B', 'full', 'bcpl'), P('A', 8, 'A', 'full', 'bcpl'), P('break', 4, 'B', 'none', 'cp')], loopFrom: 1,
  },
  shop_pop: {
    bpm: [96, 108], swing: 0.08, swingGrid: 2, kit: 'pop', tonics: [0, 7, 5, 9], scales: [MAJOR], leadScales: [MAJOR_PENT],
    progsA: [[0, 5, 3, 4], [0, 3, 4, 3], [0, 2, 3, 4]], progsB: [[5, 3, 0, 4], [3, 4, 2, 5]],
    drums: { k: 'x.......x.......', x: '....x.......x...', r: 'x.x.x.x.x.x.x.x.', h: '..o...o...o...o.' }, lightLanes: ['r', 'k'],
    bass: { voice: 'bass_sub', pats: ['x.....x.x.....f.', 'x...x...x...f...'], gate: 0.8 },
    chords: { voice: 'epiano', hits: [[[0, 3], [4, 2], [8, 3], [12, 2]], [[0, 6], [8, 6]], [[2, 2], [6, 2], [10, 2], [14, 2]]], fold: [57, 78], ext7: false, vel: 0.65, strum: 0.08 },
    lead: { voices: ['bell', 'epiano'], rhythms: [[0, 4, 6, 8, 12], [0, 3, 6, 10, 12], [2, 6, 10, 14]], rest: 0.25, range: [3, 12], start: 7, oct: 2, glide: 0, grace: 0.05, vel: 0.55 },
    plan: [P('intro', 2, 'A', 'none', 'c'), P('A', 8, 'A', 'full', 'bcl'), P('B', 8, 'B', 'full', 'bcl'), P('A', 8, 'A', 'full', 'bcl'), P('B', 4, 'B', 'light', 'bc')], loopFrom: 1,
  },
  radio_filmi: {
    bpm: [92, 108], swing: 0, swingGrid: 4, kit: 'indian', tonics: [0, 2, 5, 7, 9, 4], scales: [HMINOR, MAJOR, DORIAN], leadScales: [BHAIRAVI, HMINOR],
    progsA: [[0, 5, 3, 4], [0, 3, 4, 0], [0, 2, 5, 4]], progsB: [[5, 3, 0, 4], [3, 4, 2, 5]],
    drums: { d: ['x.x.........x...', 'x.....x.x.......'], n: ['....x.x.x.x...x.', '..x.x...x.x.x...'], r: 'xoxoxoxoxoxoxoxo' }, lightLanes: ['r', 'd'], fillLanes: ['n', 'D'],
    bass: { voice: 'bass_sub', pats: ['x.......x.......', 'x.....f.x.......', 'x.x...x.x.......'], gate: 0.8 },
    chords: { voice: 'strings', hits: [[[0, 16]], [[0, 8], [8, 8]]], fold: [53, 77], vel: 0.65 },
    pad: { voice: 'strings', fold: [60, 84], vel: 0.35 },
    lead: { voices: ['shehnai', 'flute', 'violin'], rhythms: [[0, 3, 4, 6, 8, 12], [0, 2, 4, 6, 8, 10, 12, 14], [0, 6, 8, 10, 12], [0, 4, 8, 11]], rest: 0.12, range: [3, 15], start: 8, oct: 2, glide: 0.5, grace: 0.2, vel: 0.7 },
    plan: [P('intro', 4, 'A', 'none', 'cpl'), P('mukhda', 8, 'A', 'full', 'bcpl'), P('antara', 8, 'B', 'full', 'bcpl'), P('mukhda', 8, 'A', 'full', 'bcpl'), P('interlude', 4, 'B', 'light', 'bcp')], loopFrom: 1,
  },
  radio_kannada_folk: {
    bpm: [112, 128], swing: 0, swingGrid: 4, kit: 'indian', tonics: [2, 7, 9, 4], scales: [MIXO, DORIAN], leadScales: [MOHANAM, MIXO],
    progsA: [[0, 0, 4, 0]], progsB: [[0, 6, 0, 4]],
    drums: { d: 'x..x..x.x..x..x.', D: '.x..x..x.x..x..x', r: 'x.x.x.x.x.x.x.x.' }, lightLanes: ['d', 'r'], fillLanes: ['D', 'n'],
    drone: true,
    bass: { voice: 'bass_sub', pats: ['x..x..x.x..x..x.', 'x.....x.x.......'], gate: 0.7 },
    lead: { voices: ['nadaswaram'], rhythms: [[0, 3, 6, 8, 11, 14], [0, 2, 3, 6, 8, 10, 11, 14], [0, 3, 6, 8, 12], [0, 2, 4, 6, 8, 10, 12, 14]], rest: 0.1, range: [3, 15], start: 8, oct: 2, glide: 0.55, grace: 0.35, vel: 0.7 },
    plan: [P('intro', 4, 'A', 'light', 'l'), P('A', 8, 'A', 'full', 'bl'), P('B', 8, 'B', 'full', 'bl'), P('A', 8, 'A', 'full', 'bl'), P('break', 4, 'B', 'light', 'b')], loopFrom: 1,
  },
  radio_carnatic: {
    bpm: [76, 92], swing: 0, swingGrid: 4, kit: 'indian', tonics: [0, 2, 5, 7, 9], scales: [MAYAMALAVA, KALYANI, MAJOR], leadScales: [MAYAMALAVA, KALYANI, MOHANAM],
    progsA: [[0, 0, 0, 0]], progsB: [[0, 0, 0, 0]],
    drums: { m: 'x.......x.x.....', M: '..o.x.o...o.x.o.', N: 'o.o.o.o.o.o.o.o.' }, lightLanes: ['m', 'N'], fillLanes: ['M', 'm'],
    drone: true,
    lead: { voices: ['veena', 'violin'], rhythms: [[0, 3, 4, 6, 8, 10, 12], [0, 4, 6, 8, 12, 14], [0, 2, 4, 8], [0, 6, 8, 11]], rest: 0.12, range: [3, 15], start: 7, oct: 2, glide: 0.65, grace: 0.3, vel: 0.65 },
    plan: [P('alapana', 4, 'A', 'none', 'l'), P('kriti', 8, 'A', 'light', 'l'), P('kriti', 8, 'A', 'full', 'l'), P('swara', 8, 'B', 'full', 'l'), P('kriti', 8, 'A', 'full', 'l')], loopFrom: 1,
  },
  radio_edm: {
    bpm: [124, 130], swing: 0, swingGrid: 2, kit: 'edm', pump: true, tonics: [9, 0, 5, 7, 2], scales: [MINOR], leadScales: [MINOR_PENT, MINOR],
    progsA: [[0, 5, 2, 6], [0, 6, 5, 6], [5, 6, 0, 0]], progsB: [[3, 4, 0, 0], [5, 3, 0, 6]],
    drums: { k: FOUR, c: '....x.......x...', o: '..x...x...x...x.', h: 'o.o.o.o.o.o.o.o.', r: '.o.o.o.o.o.o.o.o' }, lightLanes: ['k', 'h'],
    bass: { voice: 'bass_saw', pats: ['.xxx.xxx.xxx.xxx', '.xxo.xxx.xoo.xxx'], gate: 0.5 },
    chords: { voice: 'supersaw', hits: [[[0, 3], [3, 3], [6, 2], [8, 3], [11, 3], [14, 2]], [[0, 16]], [[0, 4], [4, 4], [8, 4], [12, 4]]], fold: [57, 79], ext7: false, vel: 0.65 },
    pad: { voice: 'pad', fold: [57, 81], vel: 0.5 },
    lead: { voices: ['synth_lead'], rhythms: [[0, 3, 6, 8, 11, 14], [0, 2, 4, 6, 8, 10, 12, 14], [0, 6, 10, 12]], rest: 0.15, range: [5, 14], start: 9, oct: 2, glide: 0, grace: 0, vel: 0.7 },
    plan: [P('intro', 4, 'A', 'light', 'p'), P('build', 4, 'A', 'build', 'cr'), P('drop', 8, 'A', 'full', 'bcl'), P('break', 4, 'B', 'none', 'p'), P('build', 4, 'B', 'build', 'cr'), P('drop', 8, 'B', 'full', 'bcl')], loopFrom: 1,
  },
};

// ------------------------------------------------------------------ generator
export const BAR_STEPS = 16;
const DRUM_LANES: Lane[] = ['k', 's', 'h', 'o', 'c', 't', 'T', 'd', 'n', 'D', 'g', 'N', 'm', 'M', 'r', 'x'];

export function generateSong(style: MusicStyle, seed = 1): Song {
  const sp = SPECS[style];
  const rng = mulberry32(Math.imul(seed | 0, 2654435761) ^ hashStr(style));
  const pick = <T>(a: T[]): T => a[Math.floor(rng() * a.length)];
  const bpm = Math.round(sp.bpm[0] + rng() * (sp.bpm[1] - sp.bpm[0]));
  const tonic = 48 + pick(sp.tonics);
  const scale = pick(sp.scales);
  const leadScale = sp.leadScales ? pick(sp.leadScales) : scale;
  const progA = pick(sp.progsA);
  const progB = sp.progsB.length > 1 ? pick(sp.progsB.filter((p) => p !== progA).length ? sp.progsB.filter((p) => p !== progA) : sp.progsB) : sp.progsB[0];
  const pats: Partial<Record<Lane, string>> = {};
  for (const l of DRUM_LANES) { const v = sp.drums[l]; if (v) pats[l] = Array.isArray(v) ? pick(v) : v; }
  const bassPat = sp.bass ? pick(sp.bass.pats) : '';
  const leadCache = new Map<string, Frag[]>();

  const bars: Bar[] = [];
  let loopStart = 0;
  sp.plan.forEach((pl, pi) => {
    if (pi === sp.loopFrom) loopStart = bars.length;
    const prog = pl.prog === 'A' ? progA : progB;
    const hits = sp.chords ? pick(sp.chords.hits) : [];
    const leadVoice = sp.lead ? pick(sp.lead.voices) : undefined;
    const frags = sp.lead && pl.l ? getFrags(`${pl.name}${pl.prog}`) : [];
    function getFrags(key: string) {
      let f = leadCache.get(key);
      if (!f) { f = [0, 1, 2].map(() => makeFrag(rng, sp.lead!, leadScale)); leadCache.set(key, f); }
      return f;
    }
    for (let bi = 0; bi < pl.bars; bi++) {
      const deg = sp.drone ? 0 : prog[bi % prog.length];
      const notes: NoteEv[] = [];
      const tones = chordTones(scale, tonic, deg, !!sp.chords?.ext7 || !!sp.pad?.ext7, !!sp.chords?.ext9);
      const first = bi === 0, last = bi === pl.bars - 1;
      const drums = pl.d === 'none' ? [] : drumBar(sp, pats, pl.d, bi, pl.bars, rng);
      if (pl.d === 'build') notes.push(...(bi === 0 ? [{ step: 0, dur: pl.bars * BAR_STEPS, midi: 60, vel: 0.7, voice: 'riser' as VoiceName }] : []));

      if (pl.b && sp.bass) notes.push(...bassBar(sp.bass, bassPat, scale, tonic, deg, last && pl.bars >= 4 && rng() < 0.5));
      if (pl.c && sp.chords) notes.push(...chordBar(sp.chords, hits, tones, rng));
      if (pl.p && sp.pad) tones.slice(0, sp.pad.ext7 ? 4 : 3).forEach((m, i) => notes.push({ step: 0, dur: BAR_STEPS + 0.5, midi: fold(m + (i === 0 ? 12 : 0), sp.pad!.fold[0], sp.pad!.fold[1]), vel: sp.pad!.vel * 0.8, voice: sp.pad!.voice }));
      if (sp.drone && (pl.l || pl.d !== 'none' || pl.r)) {
        [tonic - 5, tonic, tonic, tonic - 12].forEach((m, i) => notes.push({ step: i * 4, dur: 14, midi: m, vel: 0.5, voice: 'tanpura' }));
      }
      if (sp.lead && pl.l && leadVoice) notes.push(...leadBar(sp.lead, leadVoice, frags, leadScale, tonic, tones, bi, last, first, rng));
      bars.push({ section: pl.name, drums, notes });
    }
  });
  return { style, bpm, swing: sp.swing, swingGrid: sp.swingGrid, kit: sp.kit, pump: !!sp.pump, tonic, crackle: !!sp.crackle, bars, loopStart };
}

function chordTones(scale: number[], tonic: number, deg: number, ext7: boolean, ext9: boolean): number[] {
  const t = [deg, deg + 2, deg + 4];
  if (ext7) t.push(deg + 6);
  if (ext9) t.push(deg + 8);
  return t.map((d) => tonic + semis(scale, d));
}

function drumBar(sp: Spec, pats: Partial<Record<Lane, string>>, mode: Mode, bi: number, total: number, rng: () => number): DrumHit[] {
  const out: DrumHit[] = [];
  const lanes: Lane[] = mode === 'hats' ? ['h', 'r', 'g', 'N'].filter((l) => !!pats[l as Lane]) as Lane[] : mode === 'light' ? (sp.lightLanes ?? ['k', 'h', 'r']) : mode === 'build' ? ['r', 'h'] : (Object.keys(pats) as Lane[]);
  if (mode === 'build') {
    // snare roll that speeds up, no kick
    const q = bi / Math.max(1, total - 1);
    const stepGap = q < 0.25 ? 8 : q < 0.5 ? 4 : q < 0.75 ? 2 : 1;
    for (let s = 0; s < BAR_STEPS; s += stepGap) out.push({ step: s, lane: 's', vel: 0.4 + 0.5 * q + (s / BAR_STEPS) * 0.1 });
    for (const l of lanes) for (let s = 0; s < BAR_STEPS; s++) if (pats[l]?.[s] && pats[l]![s] !== '.') out.push({ step: s, lane: l, vel: 0.5 });
    return out;
  }
  const fill = mode === 'full' && total >= 4 && bi % 4 === 3 && (bi === total - 1 || rng() < 0.3);
  for (const l of lanes) {
    const pat = pats[l];
    if (!pat) continue;
    for (let s = 0; s < BAR_STEPS; s++) {
      const ch = pat[s];
      if (!ch || ch === '.') continue;
      if (fill && s >= 12 && (l === 'k' || l === 's' || l === 'c' || l === 'd' || l === 'n' || l === 'M' || l === 'm')) continue;
      out.push({ step: s, lane: l, vel: (ch === 'x' ? 1 : 0.5) * (0.9 + 0.1 * rng()) });
    }
  }
  if (fill) {
    const fl = sp.fillLanes ?? ['s', 't', 'T'];
    for (let s = 12; s < BAR_STEPS; s++) out.push({ step: s, lane: fl[Math.floor(rng() * fl.length)], vel: 0.55 + (s - 12) * 0.1 });
  }
  if (mode === 'full' && sp.ghostKick && bi > 0 && rng() < 0.3 && pats.k) out.push({ step: [7, 10, 11, 13][Math.floor(rng() * 4)], lane: 'k', vel: 0.45 });
  return out;
}

function bassBar(b: NonNullable<Spec['bass']>, pat: string, scale: number[], tonic: number, deg: number, _: boolean): NoteEv[] {
  const out: NoteEv[] = [];
  const root = fold(tonic + semis(scale, deg), 28, 40);
  const third = root + semis(scale, deg + 2) - semis(scale, deg);
  const onsets: number[] = [];
  for (let s = 0; s < BAR_STEPS; s++) if (pat[s] && pat[s] !== '.') onsets.push(s);
  onsets.forEach((s, i) => {
    const ch = pat[s];
    const midi = ch === 'o' ? root + 12 : ch === 'f' ? root + 7 : ch === 't' ? third : root;
    const next = i + 1 < onsets.length ? onsets[i + 1] : BAR_STEPS;
    out.push({ step: s, dur: Math.max(0.5, Math.min(8, (next - s) * b.gate)), midi, vel: ch === 'o' ? 0.75 : 0.9, voice: b.voice });
  });
  return out;
}

function chordBar(c: NonNullable<Spec['chords']>, hits: Hits, tones: number[], rng: () => number): NoteEv[] {
  const out: NoteEv[] = [];
  const [lo, hi] = c.fold;
  for (const [step, dur, ti] of hits) {
    const vel = c.vel * (0.85 + 0.15 * rng());
    if (c.power) {
      const r = fold(tones[0], lo, hi);
      for (const m of [r, r + 7, r + 12]) out.push({ step, dur, midi: m, vel, voice: c.voice });
      continue;
    }
    const idxs = ti === undefined ? tones.map((_, i) => i) : [Math.min(ti, tones.length - 1)];
    idxs.forEach((i, k) => {
      const m = i === 0 && ti !== undefined ? fold(tones[0], 40, 52) : fold(tones[i], lo, hi);
      out.push({ step: step + k * (c.strum ?? 0), dur, midi: m, vel, voice: c.voice });
    });
  }
  return out;
}

// ------------------------------------------------------------------ melody
interface FragNote { bar: number; step: number; dur: number; idx: number; cad?: boolean }
type Frag = FragNote[];
function makeFrag(rng: () => number, L: NonNullable<Spec['lead']>, scale: number[]): Frag {
  const [lo, hi] = L.range;
  const out: Frag = [];
  let idx = L.start + Math.floor(rng() * 3) - 1;
  const move = () => {
    const r = rng();
    let m = r < 0.2 ? 0 : r < 0.5 ? 1 : r < 0.8 ? -1 : r < 0.9 ? 2 : r < 0.97 ? -2 : (rng() < 0.5 ? 3 : -3);
    if (idx + m > hi - 1) m = -Math.abs(m || 1);
    if (idx + m < lo + 1) m = Math.abs(m || 1);
    return m;
  };
  let bar0: FragNote[] = [];
  for (let bar = 0; bar < 2; bar++) {
    if (bar === 1 && rng() < 0.45) { // melodic sequence: repeat bar 0 shifted
      const shift = rng() < 0.5 ? 1 : -1;
      bar0.forEach((n) => out.push({ ...n, bar: 1, idx: Math.max(lo, Math.min(hi, n.idx + shift)) }));
      continue;
    }
    const onsets = L.rhythms[Math.floor(rng() * L.rhythms.length)];
    onsets.forEach((step, k) => {
      if (k > 0 && rng() < L.rest) return;
      idx = Math.max(lo, Math.min(hi, idx + move()));
      const next = k + 1 < onsets.length ? onsets[k + 1] : BAR_STEPS;
      out.push({ bar, step, dur: Math.max(1, next - step), idx });
    });
    if (bar === 0) bar0 = out.filter((n) => n.bar === 0);
  }
  if (out.length) out[out.length - 1].cad = true;
  void scale;
  return out;
}

function leadBar(L: NonNullable<Spec['lead']>, voice: VoiceName, frags: Frag[], scale: number[], tonic: number, chord: number[], bi: number, lastBar: boolean, _first: boolean, rng: () => number): NoteEv[] {
  if (!frags.length) return [];
  const block = Math.floor(bi / 2) % 4;
  const frag = frags[block === 1 ? 1 : block === 3 ? 2 : 0];
  const inBar = frag.filter((n) => n.bar === bi % 2);
  const pcs = chord.map((m) => ((m % 12) + 12) % 12);
  const out: NoteEv[] = [];
  const base = tonic + 12 * L.oct;
  const snap = (idx: number, strong: boolean) => {
    if (!strong) return idx;
    for (const d of [0, 1, -1, 2, -2]) if (pcs.includes((((base + semis(scale, idx + d)) % 12) + 12) % 12)) return idx + d;
    return idx;
  };
  let prev: number | undefined;
  inBar.forEach((n, i) => {
    const idx = lastBar && n.cad && i === inBar.length - 1 ? snap(Math.round(n.idx / scale.length) * scale.length, true) : snap(n.idx, n.step % 8 === 0);
    const midi = base + semis(scale, idx);
    const dur = lastBar && n.cad ? Math.max(n.dur, 8) : n.dur;
    const vel = L.vel * (0.85 + 0.15 * rng());
    const from = prev !== undefined && Math.abs(midi - prev) <= 4 && midi !== prev && rng() < L.glide ? prev : undefined;
    if (rng() < L.grace && n.step > 0 && !from) out.push({ step: n.step - 0.35, dur: 0.35, midi: base + semis(scale, idx + (rng() < 0.5 ? 1 : -1)), vel: vel * 0.6, voice });
    out.push({ step: n.step, dur, midi, vel, voice, from });
    prev = midi;
  });
  return out;
}

export const ALL_STYLES = Object.keys(SPECS) as MusicStyle[];
