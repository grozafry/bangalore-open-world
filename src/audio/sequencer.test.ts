import { describe, expect, it } from 'vitest';
import { ALL_STYLES, BAR_STEPS, generateSong } from './sequencer';

describe('sequencer', () => {
  it('same style and seed give the same song', () => {
    for (const s of ALL_STYLES) expect(generateSong(s, 7)).toEqual(generateSong(s, 7));
  });
  it('different seeds give different tunes', () => {
    for (const s of ALL_STYLES) expect(JSON.stringify(generateSong(s, 1).bars)).not.toEqual(JSON.stringify(generateSong(s, 2).bars));
  });
  it('every style makes a long, well-formed song', () => {
    for (const s of ALL_STYLES) {
      const song = generateSong(s, 3);
      expect(song.bars.length).toBeGreaterThanOrEqual(24);
      expect(song.loopStart).toBeLessThan(song.bars.length);
      expect(song.bpm).toBeGreaterThan(60);
      expect(song.bars.some((b) => b.drums.length > 0)).toBe(true);
      expect(song.bars.some((b) => b.notes.length > 0)).toBe(true);
      for (const b of song.bars) {
        for (const h of b.drums) { expect(h.step).toBeGreaterThanOrEqual(0); expect(h.step).toBeLessThan(BAR_STEPS); }
        for (const n of b.notes) { expect(n.step).toBeGreaterThan(-1); expect(n.step).toBeLessThan(BAR_STEPS); expect(Number.isFinite(n.midi)).toBe(true); expect(n.dur).toBeGreaterThan(0); }
      }
    }
  });
});
