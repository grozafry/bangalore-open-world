// Health of a person in a fight: hit points (0 = dead) and "stun" (punches add it, it wears off; enough of it in a
// short time knocks the person down). Pure logic, unit tested.

export type HitKind = 'punch' | 'bullet';
export type HitOutcome = 'none' | 'hurt' | 'knockdown' | 'dead';

export interface Health { hp: number; stun: number; dead: boolean }

export const MAX_HP = 100;
/** Stun at which a person goes down: jab 16 + jab 16 + hook 28 = 60, so the third punch of a combo floors them. */
export const KNOCKDOWN_STUN = 55;
/** Stun lost per second. */
export const STUN_DECAY = 14;

export function newHealth(): Health { return { hp: MAX_HP, stun: 0, dead: false }; }

export function resetHealth(h: Health) { h.hp = MAX_HP; h.stun = 0; h.dead = false; }

/** Applies a hit; `damage` in hit points. A punch also adds stun; bullets never knock down, they hurt or kill. */
export function applyHit(h: Health, kind: HitKind, damage: number): HitOutcome {
  if (h.dead) return 'none';
  h.hp -= damage;
  if (h.hp <= 0) { h.hp = 0; h.dead = true; return 'dead'; }
  if (kind === 'punch') {
    h.stun += damage;
    if (h.stun >= KNOCKDOWN_STUN) { h.stun = 0; return 'knockdown'; }
  }
  return 'hurt';
}

export function recover(h: Health, dt: number) { if (h.stun > 0) h.stun = Math.max(0, h.stun - STUN_DECAY * dt); }

/** Damage of one bullet: 40-60 to the body (2 or 3 kill), triple to the head. r in [0,1). */
export function bulletDamage(head: boolean, r: number): number { return Math.round((40 + r * 20) * (head ? 3 : 1)); }
