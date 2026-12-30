// Which music a venue plays and who plays it: inside, the venue's own track; outside, the nearest bar / pub door
// within 12 m plays it muffled and quieter (one at a time). Styles come from src/audio/music.ts.
import { startMusic, type MusicHandle, type MusicStyle } from '../audio/music';
import type { VenueDef, VenueType } from './schema';

export const OUTSIDE_M = 12;

export function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

const BAR_STYLES: MusicStyle[] = ['bar_rock', 'pub_retro', 'lounge_house'];
const CAFE_STYLES: MusicStyle[] = ['cafe_lofi', 'cafe_acoustic'];

/** Pure mapping; undefined = no music (pharmacy, bank). */
export function musicStyleFor(type: VenueType | undefined, seed: number): MusicStyle | undefined {
  switch (type) {
    case 'bar': return BAR_STYLES[seed % BAR_STYLES.length];
    case 'cafe': case 'bakery': return CAFE_STYLES[seed % CAFE_STYLES.length];
    case 'restaurant': return 'restaurant_instrumental';
    case 'fast_food': return 'fastfood_pop';
    case 'clothing': case 'electronics': case 'grocery': case 'salon': return 'shop_pop';
    default: return undefined;
  }
}

export function venueMusicStyle(def: VenueDef): MusicStyle | undefined {
  if (def.music?.none) return undefined;
  const seed = hashString(def.id);
  return (def.music?.style as MusicStyle | undefined) ?? musicStyleFor(def.venueType, seed);
}

const GAIN: Partial<Record<VenueType, number>> = { bar: 0.9, fast_food: 0.55, restaurant: 0.4, cafe: 0.45, bakery: 0.4 };
export const insideGain = (type: VenueType | undefined) => (type && GAIN[type]) ?? 0.5;

/** Track for one venue while the player is inside. */
export class InsideMusic {
  private h?: MusicHandle;
  get playing() { return !!this.h; }
  start(def: VenueDef): boolean {
    this.stop(0.2);
    const style = venueMusicStyle(def);
    if (!style) return false;
    this.h = startMusic(style, { seed: hashString(def.id), gain: insideGain(def.venueType) });
    return !!this.h;
  }
  stop(fade = 0.8) { this.h?.stop(fade); this.h = undefined; }
}

export interface MusicSource { id: string; def: VenueDef; door: [number, number]; active: boolean }

/** Muffled bar music from the nearest bar door while the player stands outside. */
export class OutsideMusic {
  private cur?: { id: string; h: MusicHandle };
  private failed?: string;
  update(player: { x: number; z: number }, inside: boolean, sources: MusicSource[]) {
    let best: MusicSource | undefined, bd = OUTSIDE_M;
    if (!inside) for (const s of sources) {
      if (s.active || s.def.venueType !== 'bar') continue;
      const d = Math.hypot(player.x - s.door[0], player.z - s.door[1]);
      if (d < bd && venueMusicStyle(s.def)) { bd = d; best = s; }
    }
    if (this.cur && this.cur.id !== best?.id) { this.cur.h.stop(0.6); this.cur = undefined; }
    if (!best) return;
    if (!this.cur) {
      const style = venueMusicStyle(best.def)!;
      if (this.failed === best.id) return;
      const h = startMusic(style, { seed: hashString(best.def.id), gain: 0.2, muffled: true });
      if (!h) { this.failed = best.id; return; }
      this.cur = { id: best.id, h };
    }
    const k = 1 - bd / OUTSIDE_M;
    this.cur.h.setGain(0.5 * k * k);
  }
  stop() { this.cur?.h.stop(0.4); this.cur = undefined; }
}
