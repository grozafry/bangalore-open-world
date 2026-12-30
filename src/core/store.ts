import type { DebugInfo, EnvState, PlayerMode } from './types';

/** Minimal observable state the React UI renders. Game systems write, UI reads. */
export interface UiState {
  loading: { done: boolean; progress: number; message: string };
  prompt?: string; // e.g. "E  Enter car"
  mode: PlayerMode;
  speedKmh: number;
  env: EnvState;
  fps: number;
  debug: boolean;
  debugInfo?: DebugInfo;
  debugLines: string[]; // overlay text: cell, coords, counts
  location?: string; // nearest named road / venue, e.g. "100 Feet Road"
  toast?: string;
  touch: boolean;
}

export class UiStore {
  state: UiState = {
    loading: { done: false, progress: 0, message: 'Starting' },
    mode: 'foot',
    speedKmh: 0,
    env: { time: 'day', rain: false },
    fps: 0,
    debug: false,
    debugLines: [],
    touch: false,
  };
  private listeners = new Set<() => void>();

  set(patch: Partial<UiState>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((l) => l());
  }

  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };

  get = () => this.state;
}
