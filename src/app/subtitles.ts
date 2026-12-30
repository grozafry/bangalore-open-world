// The one subtitle line at the bottom of the screen: who speaks, the line as said, its English meaning.
// A new line replaces the current one; each fades out after `secs`. Plain store (no React) so game systems can call it.

export interface Subtitle { id: number; speaker?: string; text: string; gloss?: string; fading: boolean; story?: boolean }

let cur: Subtitle | undefined;
let n = 0;
let hideT: ReturnType<typeof setTimeout> | undefined, dropT: ReturnType<typeof setTimeout> | undefined;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

const FADE_MS = 400;

/**
 * Show one line for `secs` seconds; returns its id (for hideSubtitle). A story line (`story`) is not replaced by street
 * chatter while it is up: the chatter line is dropped (returns -1).
 */
export function showSubtitle(text: string, opts: { speaker?: string; gloss?: string; secs?: number; story?: boolean } = {}): number {
  if (!opts.story && cur?.story && !cur.fading) return -1;
  clearTimeout(hideT); clearTimeout(dropT);
  const gloss = opts.gloss && opts.gloss.trim().toLowerCase() !== text.trim().toLowerCase() ? opts.gloss : undefined;
  cur = { id: ++n, speaker: opts.speaker, text, gloss, fading: false, story: opts.story };
  const id = cur.id;
  hideT = setTimeout(() => hideSubtitle(id), (opts.secs ?? readSecs(text + (gloss ?? ''))) * 1000);
  emit();
  return id;
}

/** Fade the line out (only if it is still the one with this id, when given). */
export function hideSubtitle(id?: number) {
  if (!cur || (id !== undefined && cur.id !== id) || cur.fading) return;
  const fid = cur.id;
  cur = { ...cur, fading: true };
  emit();
  dropT = setTimeout(() => { if (cur?.id === fid) { cur = undefined; emit(); } }, FADE_MS);
}

/** Seconds a line of this length stays up: enough to read it, never long. */
export function readSecs(s: string): number { return Math.min(6, Math.max(2.6, 1.4 + s.length * 0.045)); }

export const subtitleStore = {
  subscribe(f: () => void) { subs.add(f); return () => { subs.delete(f); }; },
  get: () => cur,
};
