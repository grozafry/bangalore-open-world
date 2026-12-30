// What the combat HUD shows (weapon, ammo, crosshair, health). A tiny store outside the main UI store so 10 changes a
// second while firing only re-render the HUD.

export interface CombatHudState {
  weapon: 'fists' | 'uzi';
  mag: number; reserve: number; reloading: boolean;
  /** Crosshair shown (gun aimed or firing); spread 0..1 widens it. */
  crosshair: boolean; spread: number;
  /** Counters that change on a hit / kill / being hurt (the HUD flashes on change). */
  hits: number; kills: number; hurts: number;
  hp: number; showHp: boolean;
  /** On foot (HUD hidden in vehicles). */
  visible: boolean;
}

let state: CombatHudState = { weapon: 'fists', mag: 32, reserve: 0, reloading: false, crosshair: false, spread: 0, hits: 0, kills: 0, hurts: 0, hp: 100, showHp: false, visible: true };
const listeners = new Set<() => void>();

export const combatHud = {
  get: () => state,
  subscribe(l: () => void) { listeners.add(l); return () => { listeners.delete(l); }; },
  /** Merges a patch; notifies only if something changed. */
  set(p: Partial<CombatHudState>) {
    let changed = false;
    for (const k in p) if ((p as Record<string, unknown>)[k] !== (state as unknown as Record<string, unknown>)[k]) { changed = true; break; }
    if (!changed) return;
    state = { ...state, ...p };
    listeners.forEach((l) => l());
  },
};
