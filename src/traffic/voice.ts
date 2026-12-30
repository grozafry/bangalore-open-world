// Street speech: one speaker at a time, heard through the browser's speech voices (Kannada / Hindi / Indian English,
// best voice per language and gender) and shown as one subtitle line at the bottom of the screen. No bubbles over heads.
import type { GameContext } from '../core/context';
import { hideSubtitle, readSecs, showSubtitle } from '../app/subtitles';
import { isMuted } from '../environment/ambience';
import { StreetChatter, SHOP_RANGE, type Nearby } from './callouts';
import { SPEAKER, pickLine, type Line, type LineCat } from './lines';

export { isMuted };

export type Gender = 'm' | 'f';
/** Who is talking: subtitle tag and voice gender. `look` = avatar name from src/characters/catalog.ts ("Female_Adult_06"). */
export interface Speaker { tag?: string; gender?: Gender; look?: string }

export const genderOfLook = (look: string): Gender | undefined => (/female/i.test(look) ? 'f' : /male/i.test(look) ? 'm' : undefined);

const HEAR_M = 30; // farther than this a line is not heard (and not shown)

// ---------- voices ----------

function synth(): SpeechSynthesis | undefined {
  return typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined' ? window.speechSynthesis : undefined;
}

let voiceList: SpeechSynthesisVoice[] = [];
function voices(): SpeechSynthesisVoice[] {
  if (!voiceList.length) voiceList = synth()?.getVoices() ?? [];
  return voiceList;
}
{
  // Chrome fills the voice list late: refresh it when it arrives.
  const s = synth();
  if (s) { s.addEventListener?.('voiceschanged', () => { voiceList = s.getVoices(); }); voices(); }
}

/** Chrome refuses speech until the page has had a click / key press: until then lines are only shown. */
function activated(): boolean {
  const ua = typeof navigator !== 'undefined' ? (navigator as Navigator & { userActivation?: { hasBeenActive: boolean } }).userActivation : undefined;
  return !ua || ua.hasBeenActive;
}

const FEMALE = /female|woman|lekha|veena|isha|kiyara|soumya|heera|neerja|swara|kalpana|sapna|aditi|raveena|priya|google हिन्दी/i;
const MALE = /\bmale\b|\bman\b|rishi|ravi|prabhat|madhur|hemant|gagan|aarav|kunal|rehaan/i;
const voiceGender = (v: SpeechSynthesisVoice): Gender | undefined => (FEMALE.test(v.name) ? 'f' : MALE.test(v.name) ? 'm' : undefined);
const tag = (v: SpeechSynthesisVoice) => v.lang.replace('_', '-').toLowerCase();

/** Best voice for a language code ("kn-IN"): natural / online voices first, then the wanted gender. */
function bestVoice(code: string, gender?: Gender): SpeechSynthesisVoice | undefined {
  const want = code.toLowerCase(), base = want.slice(0, 2);
  let best: SpeechSynthesisVoice | undefined, bestScore = -1;
  for (const v of voices()) {
    const t = tag(v);
    if (t !== want && t !== base) continue;
    let sc = t === want ? 10 : 6;
    if (/natural|neural|online|google|premium|enhanced|siri/i.test(v.name)) sc += 3;
    if (gender && voiceGender(v) === gender) sc += 2;
    if (!v.localService) sc += 1;
    if (sc > bestScore) { best = v; bestScore = sc; }
  }
  return best;
}

/** Voice and the text it should read: native script for a native voice, the romanised line otherwise. */
export function chooseVoice(line: Pick<Line, 'lang' | 'text' | 'tts'>, gender?: Gender): { voice?: SpeechSynthesisVoice; lang: string; text: string } {
  const order = line.lang === 'kn' ? ['kn-IN', 'en-IN', 'hi-IN'] : line.lang === 'hi' ? ['hi-IN', 'en-IN'] : ['en-IN', 'en-GB', 'en-US'];
  for (const code of order) {
    const v = bestVoice(code, gender);
    if (!v) continue;
    const native = tag(v).startsWith(line.lang);
    return { voice: v, lang: v.lang, text: native && line.tts ? line.tts : line.text };
  }
  return { lang: 'en-IN', text: line.text };
}

let current: SpeechSynthesisUtterance | undefined; // kept so Chrome does not garbage-collect it mid-line (onend would never fire)

export interface SpeakOpts { volume?: number; gender?: Gender; pitch?: number; rate?: number; onEnd?: () => void }

/** Say one line now, cutting off any line still playing. Silent when muted, unsupported or before the first click. */
export function speakLine(line: Pick<Line, 'lang' | 'text' | 'tts'>, o: SpeakOpts = {}): boolean {
  const s = synth();
  if (!s || isMuted() || !activated()) return false;
  try {
    const { voice, lang, text } = chooseVoice(line, o.gender);
    const u = new SpeechSynthesisUtterance(text);
    if (voice) u.voice = voice;
    u.lang = lang;
    // A voice of the other gender is shifted in pitch so a man still sounds like a man.
    const vg = voice ? voiceGender(voice) : undefined;
    const shift = o.gender && vg && vg !== o.gender ? (o.gender === 'm' ? -0.25 : 0.25) : o.gender === 'm' ? -0.08 : o.gender === 'f' ? 0.08 : 0;
    u.pitch = Math.min(2, Math.max(0.1, (o.pitch ?? 1) + shift));
    u.rate = o.rate ?? 1;
    u.volume = Math.min(1, Math.max(0, o.volume ?? 1));
    u.onend = u.onerror = () => { if (current === u) current = undefined; o.onEnd?.(); };
    if (s.speaking || s.pending) s.cancel();
    if (s.paused) s.resume();
    current = u;
    s.speak(u);
    return true;
  } catch { return false; }
}

export function stopSpeech() { current = undefined; try { synth()?.cancel(); } catch { /* ignore */ } }

// ---------- one street speaker at a time ----------

type At = { x: number; y?: number; z: number };

/** One speaker at a time for traffic, pedestrians, bouncers and street reactions: subtitle plus voice. */
export class Voice {
  private left = 0; // s the current subtitle stays
  private talking = false;
  private subId = -1;
  private cat?: LineCat; // category of the line being said
  private muteT = 0;
  private hornWas = false;
  private hornCd = 0;
  private chatter = new StreetChatter();
  constructor(private ctx: GameContext) {}

  get busy(): boolean { return this.left > 0 || this.talking; }

  /**
   * Speak `line` from wherever `follow` says the speaker is (read once, for loudness). volume 0..1 at close range.
   * Returns false when someone is already talking or the speaker is too far to be heard.
   */
  say(line: Line, follow: () => At | undefined, volume = 1, who: Speaker = {}): boolean {
    if (this.busy) return false;
    const p = follow();
    const pl = this.ctx.player.position;
    const d = p ? Math.hypot(p.x - pl.x, p.z - pl.z) : 0;
    if (d > HEAR_M) return false;
    const info = SPEAKER[line.cat];
    const gender = who.gender ?? (who.look ? genderOfLook(who.look) : undefined) ?? (Math.random() < info.male ? 'm' : 'f');
    const secs = readSecs(line.text + line.gloss);
    this.subId = showSubtitle(line.text, { speaker: who.tag ?? info.tag, gloss: line.gloss, secs });
    this.left = secs; this.cat = line.cat;
    const fall = Math.min(1, Math.max(0.15, 1 - (d - 4) / (HEAR_M - 4)));
    this.talking = speakLine(line, {
      volume: volume * fall, gender,
      pitch: 0.92 + Math.random() * 0.2, rate: 0.95 + Math.random() * 0.18,
      onEnd: () => { this.talking = false; },
    });
    return true;
  }

  /** A reaction line from someone at `at` (punched, shot near, scared, honked at). */
  react(kind: LineCat, at: At, who: Speaker = {}): boolean {
    if (this.ctx.player.venueId) return false;
    const urgent = (k?: LineCat) => k === 'punched' || k === 'shot_near';
    if (this.busy && urgent(kind) && !urgent(this.cat)) { this.left = 0; this.talking = false; } // these cut in over chatter, not over each other
    return this.say(pickLine(kind), () => at, 1, who);
  }

  update(dt: number) {
    if (this.left > 0 && (this.left -= dt) <= 0) hideSubtitle(this.subId);
    else if (this.left <= 0 && this.talking && (this.left -= dt) < -4) this.talking = false; // a voice that never reported its end
    if (this.talking && (this.muteT -= dt) <= 0) { this.muteT = 0.5; if (isMuted()) { stopSpeech(); this.talking = false; } }
    this.street(dt);
  }

  /** Background talk near a player on foot, and people reacting to the player's horn. */
  private street(dt: number) {
    const c = this.ctx, pl = c.player.position;
    if (c.player.venueId) return;
    this.hornCd -= dt;
    const horn = c.player.mode === 'driving' && c.input.horn;
    if (horn && !this.hornWas && this.hornCd <= 0 && !this.busy) {
      const p = this.people(12)[0];
      if (p && Math.random() < 0.6) { this.hornCd = 6; this.react('honked', p); }
    }
    this.hornWas = horn;
    if (c.player.mode !== 'foot') return;
    const pick = this.chatter.update(dt, this.busy, () => ({
      people: this.people(15),
      shops: (c.api.world?.loadedPois() ?? [])
        .filter((p) => p.tags.shop || /^(cafe|restaurant|fast_food|ice_cream|pharmacy|bakery)$/.test(p.category))
        .map((p) => ({ x: p.x, z: p.z, dist: Math.hypot(p.x - pl.x, p.z - pl.z) }))
        .filter((p) => p.dist <= SHOP_RANGE),
    }));
    if (pick) this.say(pickLine(pick.cat), () => pick.at, pick.cat === 'shop' ? 0.9 : 0.7);
  }

  /** Pedestrians within r of the player, nearest first. */
  private people(r: number): Nearby[] {
    const pl = this.ctx.player.position;
    return this.ctx.collision.obstaclesNear(pl.x, pl.z, r)
      .filter((o) => o.kind === 'pedestrian')
      .map((o) => ({ x: o.x, z: o.z, dist: Math.hypot(o.x - pl.x, o.z - pl.z) }))
      .sort((a, b) => a.dist - b.dist);
  }

  dispose() { this.left = 0; this.talking = false; hideSubtitle(this.subId); stopSpeech(); }
}

const voicesByCtx = new WeakMap<GameContext, Voice>();
let shared: Voice | undefined;
/** The one Voice shared by traffic, pedestrians and bouncers. */
export function voiceFor(ctx: GameContext): Voice {
  let v = voicesByCtx.get(ctx);
  if (!v) voicesByCtx.set(ctx, (v = new Voice(ctx)));
  shared = v;
  return v;
}

/**
 * For combat: someone at `at` reacts out loud (subtitle + voice), if the player is within 30 m and outdoors.
 * 'punched' = the person was hit; 'shot_near' = a shot went off near them; 'scared' = they are threatened or watch a fight.
 * Punched / shot lines cut in over street chatter; 'scared' waits its turn. `who.look` (avatar name) picks a male / female voice.
 * Returns whether the line was said.
 */
export function sayReaction(kind: 'punched' | 'shot_near' | 'scared', at: { x: number; y?: number; z: number }, who: Speaker = {}): boolean {
  return shared?.react(kind, at, who) ?? false;
}
