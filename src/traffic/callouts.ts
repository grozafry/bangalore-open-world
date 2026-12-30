import { pickLine, type Line, type LineCat } from './lines';

export const CALLOUT_RANGE = 6; // m: how close the player must be to an auto stand / slow auto
const GLOBAL_COOLDOWN = 7; // s between any two callouts
const SPEAKER_COOLDOWN = 30; // s before the same driver calls again
const REFUSE_CHANCE = 0.12;

export interface Caller { id: string; dist: number }

/** Decides when a nearby auto driver calls out. Pure: time is passed in, speech and subtitles are done by the caller. */
export class Callouts {
  private wait = 0;
  private last = new Map<string, number>();
  private clock = 0;
  constructor(private rand: () => number = Math.random) {}

  /** Call every frame. `busy` = someone is already speaking. Returns the line to say and who says it. */
  update(dt: number, busy: boolean, callers: Caller[]): { id: string; line: Line } | undefined {
    this.clock += dt;
    this.wait = Math.max(0, this.wait - dt);
    if (busy || this.wait > 0) return undefined;
    let best: Caller | undefined;
    for (const c of callers) {
      if (c.dist > CALLOUT_RANGE) continue;
      if (this.clock - (this.last.get(c.id) ?? -1e9) < SPEAKER_COOLDOWN) continue;
      if (!best || c.dist < best.dist) best = c;
    }
    if (!best) return undefined;
    this.last.set(best.id, this.clock);
    this.wait = GLOBAL_COOLDOWN + this.rand() * 4;
    const cat: LineCat = this.rand() < REFUSE_CHANCE ? 'refuse' : 'callout';
    return { id: best.id, line: pickLine(cat, this.rand) };
  }
}

export const CHAT_GAP: [number, number] = [8, 15]; // s between two street lines near the player
const CHAT_NEAR = 3.5, CHAT_FAR = 14; // m: people closer than this are bumping, not chatting; further are not heard
export const SHOP_RANGE = 10; // m from a shop front
const SHOP_CHANCE = 0.35;

export interface Nearby { x: number; z: number; dist: number }
export type Chatter = { cat: 'chat' | 'phone' | 'shop'; at: Nearby };

/**
 * Background street talk near a player on foot: a passer-by chatting or on the phone, or a shopkeeper calling out.
 * At most one line every 8-15 s; any other line (`busy`) pushes the next one back. Pure: speech is done by the caller.
 */
export class StreetChatter {
  private wait: number;
  constructor(private rand: () => number = Math.random) { this.wait = this.gap(); }
  private gap() { return CHAT_GAP[0] + this.rand() * (CHAT_GAP[1] - CHAT_GAP[0]); }

  /** `find` lists people and shops near the player; it is only called when a line is due. */
  update(dt: number, busy: boolean, find: () => { people: Nearby[]; shops: Nearby[] }): Chatter | undefined {
    if (busy) { this.wait = Math.max(this.wait, CHAT_GAP[0]); return undefined; }
    this.wait -= dt;
    if (this.wait > 0) return undefined;
    const { people, shops } = find();
    const shop = shops.filter((s) => s.dist <= SHOP_RANGE).sort((a, b) => a.dist - b.dist)[0];
    const heard = people.filter((p) => p.dist >= CHAT_NEAR && p.dist <= CHAT_FAR);
    let out: Chatter | undefined;
    if (shop && (this.rand() < SHOP_CHANCE || !heard.length)) out = { cat: 'shop', at: shop };
    else if (heard.length) out = { cat: this.rand() < 0.35 ? 'phone' : 'chat', at: heard[Math.floor(this.rand() * heard.length) % heard.length] };
    this.wait = out ? this.gap() : 2; // nobody around: look again shortly
    return out;
  }
}
