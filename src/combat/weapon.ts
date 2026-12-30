// Firearm state: magazine, reserve, fire rate and reload timing. Pure logic, unit tested.

export interface GunSpec {
  name: string;
  /** Rounds per magazine. */
  magSize: number;
  /** Rounds per second (full auto). */
  rate: number;
  /** Seconds a reload takes. */
  reloadTime: number;
  /** Seconds into the reload when the new magazine is seated (rounds become available). */
  reloadSeat: number;
}

export const UZI: GunSpec = { name: 'Uzi', magSize: 32, rate: 10, reloadTime: 1.9, reloadSeat: 1.2 };

export type GunEvent = 'shot' | 'dry' | 'reload_start' | 'reload_done' | undefined;

export class Gun {
  mag: number;
  reserve: number;
  /** Seconds since the reload began, or -1 when not reloading. */
  reloadT = -1;
  private cooldown = 0;
  private dryCd = 0;
  private seated = false;

  constructor(readonly spec: GunSpec, reserve = spec.magSize * 15) {
    this.mag = spec.magSize;
    this.reserve = reserve;
  }

  get reloading() { return this.reloadT >= 0; }
  get canReload() { return !this.reloading && this.mag < this.spec.magSize && this.reserve > 0; }

  startReload(): boolean {
    if (!this.canReload) return false;
    this.reloadT = 0;
    this.seated = false;
    return true;
  }

  /** Stops a reload (weapon put away). Rounds already seated stay in. */
  cancelReload() { this.reloadT = -1; }

  /**
   * Advance by dt with the trigger held or not. Returns how many shots were fired this step in `shots` (usually 0 or 1)
   * and an event for sounds / animation. An empty magazine with reserve left reloads by itself.
   */
  update(dt: number, trigger: boolean, out: { shots: number; event: GunEvent }) {
    out.shots = 0; out.event = undefined;
    this.cooldown = Math.max(-dt, this.cooldown - dt);
    this.dryCd = Math.max(0, this.dryCd - dt);
    if (this.reloading) {
      this.reloadT += dt;
      if (!this.seated && this.reloadT >= this.spec.reloadSeat) {
        this.seated = true;
        const take = Math.min(this.spec.magSize - this.mag, this.reserve);
        this.mag += take; this.reserve -= take;
      }
      if (this.reloadT >= this.spec.reloadTime) { this.reloadT = -1; out.event = 'reload_done'; }
      return;
    }
    if (!trigger) { this.cooldown = Math.max(0, this.cooldown); return; }
    if (this.mag <= 0) {
      if (this.reserve > 0) { this.startReload(); out.event = 'reload_start'; }
      else if (this.dryCd <= 0) { this.dryCd = 0.35; out.event = 'dry'; }
      return;
    }
    const period = 1 / this.spec.rate;
    while (this.cooldown <= 0 && this.mag > 0) {
      this.mag--; out.shots++;
      this.cooldown += period;
    }
    if (out.shots) out.event = 'shot';
  }
}
