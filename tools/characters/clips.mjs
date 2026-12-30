// Rocketbox animation file name -> game clip name. Shared by build.mjs and its unit test.

/** Source animation base name (without the m_/f_ prefix and .max.fbx) -> normalised clip name. */
export const CLIP_NAMES = {
  walk_neutral_01: 'walk',
  walk_slow_01: 'walk_slow',
  walk_stroll_01: 'stroll',
  run_neutral_01: 'run',
  run_fast_01: 'sprint',
  idle_neutral_01: 'idle',
  idle_look_around_01: 'look_around',
  idle_waiting_01: 'wait',
  sit_chair_idle_neutral_01: 'sit_chair',
  sit_table_idle_neutral_01: 'sit_table',
  sit_table_idle_relaxed_01: 'sit_relaxed',
  drink_drinking: 'drink',
  drink_idle: 'drink_idle',
  gestic_talk_neutral_01: 'talk',
  gestic_talk_angry_01: 'talk_angry',
  idle_angry_01: 'angry',
  cell_phone_textmessage: 'phone',
  work_table: 'work_table',
  wave_01: 'wave',
  gestic_shrug_01: 'shrug',
};

/** Locomotion cycles: root motion is stripped and the cycle is rotated to start at the left foot's forward-most point. */
export const LOCOMOTION = new Set(['walk', 'walk_slow', 'stroll', 'run', 'sprint']);

/**
 * "m_walk_neutral_01.max.fbx" -> { gender: 'm', name: 'walk' }; undefined for files we do not use.
 * @param {string} file
 * @returns {{ gender: 'm' | 'f', name: string } | undefined}
 */
export function clipNameFor(file) {
  const base = file.split(/[\\/]/).pop() ?? '';
  const m = /^([mf])_(.+?)(\.max)?\.fbx$/i.exec(base);
  if (!m) return undefined;
  const name = CLIP_NAMES[m[2].toLowerCase()];
  return name ? { gender: /** @type {'m' | 'f'} */ (m[1].toLowerCase()), name } : undefined;
}
