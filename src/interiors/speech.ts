// Spoken lines inside venues (one at a time, Indian English voice, silent when unavailable or muted) and their subtitle:
// staff greetings and orders show as the one subtitle line at the bottom of the screen, not over heads.
import type * as THREE from 'three';
import { hideSubtitle, showSubtitle } from '../app/subtitles';
import { speakLine, stopSpeech as stop } from '../traffic/voice';
import { spokenText } from './greetings';

import { isMuted } from '../environment/ambience';
export { isMuted };

/** Speak one line; any line still playing is cut off so there is never more than one. pitch < 1 = the player (lower voice). */
export function speak(line: string, pitch = 1) {
  speakLine({ lang: 'en', text: spokenText(line) }, { volume: 0.9, pitch, rate: 1 });
}
export function stopSpeech() { stop(); }

/** "Enu beku? (What would you like?)" -> said "Enu beku?", meaning "What would you like?". */
export function splitGloss(text: string): { said: string; gloss?: string } {
  const m = /^(.*?)\s*\(([^)]*)\)\s*(.*)$/.exec(text);
  if (!m) return { said: text };
  return { said: (m[1] + (m[3] ? ' ' + m[3] : '')).trim(), gloss: m[2].trim() };
}

/** One speaker's lines (staff or the player): shown as the bottom subtitle. `sprite` stays empty (no bubble over the head). */
export class Bubble {
  readonly sprite: THREE.Sprite | undefined = undefined;
  private id = -1;
  private left = 0;
  constructor(_tint: string, private speaker?: string) {}
  show(text: string, secs = 3.6) {
    const { said, gloss } = splitGloss(text);
    this.id = showSubtitle(said, { speaker: this.speaker, gloss, secs });
    this.left = secs;
  }
  update(dt: number) { if (this.left > 0) this.left -= dt; }
  hide() { this.left = 0; hideSubtitle(this.id); }
  get visible() { return this.left > 0; }
  dispose() { this.hide(); }
}
