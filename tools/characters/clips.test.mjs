import { describe, expect, it } from 'vitest';
import { CLIP_NAMES, LOCOMOTION, clipNameFor } from './clips.mjs';

describe('clip name mapping', () => {
  it('normalises Rocketbox file names per gender', () => {
    expect(clipNameFor('m_walk_neutral_01.max.fbx')).toEqual({ gender: 'm', name: 'walk' });
    expect(clipNameFor('f_run_fast_01.max.fbx')).toEqual({ gender: 'f', name: 'sprint' });
    expect(clipNameFor('anims/m_cell_phone_textmessage.max.fbx')).toEqual({ gender: 'm', name: 'phone' });
    expect(clipNameFor('f_sit_table_idle_relaxed_01.max.fbx')).toEqual({ gender: 'f', name: 'sit_relaxed' });
  });
  it('skips files that are not in the list', () => {
    expect(clipNameFor('m_dance_01.max.fbx')).toBeUndefined();
    expect(clipNameFor('readme.txt')).toBeUndefined();
  });
  it('has the 20 game clip names, unique, with the 5 locomotion cycles among them', () => {
    const names = Object.values(CLIP_NAMES);
    expect(new Set(names).size).toBe(20);
    expect(names).toEqual(expect.arrayContaining(['walk', 'walk_slow', 'stroll', 'run', 'sprint', 'idle', 'look_around', 'wait', 'sit_chair', 'sit_table',
      'sit_relaxed', 'drink', 'drink_idle', 'talk', 'talk_angry', 'angry', 'phone', 'work_table', 'wave', 'shrug']));
    for (const l of LOCOMOTION) expect(names).toContain(l);
  });
});
