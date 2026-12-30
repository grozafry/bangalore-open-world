import type { Interactable } from './types';

/**
 * Registry of things the player can use with the interact button.
 * Systems register/unregister; the core picks the nearest enabled one in range each frame,
 * shows its label as the on-screen prompt and calls onInteract when the button is pressed.
 */
export class Interactions {
  private items = new Map<string, Interactable>();
  current: Interactable | undefined;

  register(i: Interactable) {
    this.items.set(i.id, i);
  }

  unregister(id: string) {
    this.items.delete(id);
  }

  /** Pick nearest usable item to (x,y,z). Vertical distance counts double so floors do not leak. */
  pick(x: number, y: number, z: number): Interactable | undefined {
    let best: Interactable | undefined, bestD = Infinity;
    for (const i of this.items.values()) {
      if (!i.enabled()) continue;
      const d = Math.hypot(i.position.x - x, (i.position.y - y) * 2, i.position.z - z);
      if (d < i.radius && d < bestD) { best = i; bestD = d; }
    }
    this.current = best;
    return best;
  }
}
