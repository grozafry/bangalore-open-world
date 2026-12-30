import type { InputState } from './types';

/**
 * Keyboard + mouse + gamepad into one InputState. Touch controls (owned by the player module's
 * TouchControls component) write into `touch` below, which is merged here each frame.
 *
 * Desktop: WASD/arrows move/steer, mouse look (pointer lock on click), Shift sprint, Alt/C walk,
 * Space jump (on foot) / handbrake (vehicle), F or E interact, H horn, L lights, R camera reset, Q look back.
 * Gamepad (standard mapping): LS move, RS look, RT throttle, LT brake, A jump, Y interact,
 * B handbrake, L3 sprint, R3 camera reset, LB horn, X lights, D-pad right next radio station (keyboard N).
 * Fighting on foot: left mouse / RT punch or fire, right mouse / LT aim, X / gamepad X reload, 1 fists, 2 gun,
 * mouse wheel / Tab / gamepad RB next weapon.
 */
export class InputManager {
  state: InputState = blank();
  /** Touch module writes here. Edge buttons: set true, InputManager clears after one frame. */
  touch = { move: { x: 0, y: 0 }, look: { x: 0, y: 0 }, sprint: false, jump: false, interact: false, throttle: 0, brake: 0, handbrake: false, horn: false, fire: false, aim: false, reload: false, weapon: false };
  private keys = new Set<string>();
  private pressed = new Set<string>();
  private mouse = { x: 0, y: 0 };
  private prevPad: boolean[] = [];
  private buttons = 0;
  private clicked = 0;
  private wheel = 0;

  constructor(canvas: HTMLCanvasElement) {
    window.addEventListener('keydown', (e) => {
      if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
      if (!this.keys.has(e.code)) this.pressed.add(e.code);
      this.keys.add(e.code);
      if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab'].includes(e.code)) e.preventDefault();
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => { this.keys.clear(); this.buttons = 0; });
    const locked = () => document.pointerLockElement === canvas;
    window.addEventListener('mousedown', (e) => {
      if (!locked()) return;
      this.buttons |= 1 << e.button;
      this.clicked |= 1 << e.button;
    });
    window.addEventListener('mouseup', (e) => { this.buttons &= ~(1 << e.button); });
    document.addEventListener('pointerlockchange', () => { if (!locked()) this.buttons = 0; });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('wheel', (e) => { if (locked() && e.deltaY) this.wheel += Math.sign(e.deltaY); }, { passive: true });
    canvas.addEventListener('click', () => {
      if (!matchMedia('(pointer: coarse)').matches) canvas.requestPointerLock?.();
    });
    window.addEventListener('mousemove', (e) => {
      if (document.pointerLockElement === canvas) {
        this.mouse.x += e.movementX;
        this.mouse.y += e.movementY;
      }
    });
  }

  /** Was this key pressed this frame (edge)? Used for UI toggles like the debug key. */
  justPressed(code: string) {
    return this.pressed.has(code);
  }

  update() {
    const k = (c: string) => this.keys.has(c);
    const p = (c: string) => this.pressed.has(c);
    const s = blank();
    s.move.x = (k('KeyD') || k('ArrowRight') ? 1 : 0) - (k('KeyA') || k('ArrowLeft') ? 1 : 0);
    s.move.y = (k('KeyW') || k('ArrowUp') ? 1 : 0) - (k('KeyS') || k('ArrowDown') ? 1 : 0);
    s.look.x = this.mouse.x;
    s.look.y = this.mouse.y;
    s.sprint = k('ShiftLeft') || k('ShiftRight');
    s.walk = k('AltLeft') || k('KeyC');
    s.jump = p('Space');
    s.interact = p('KeyF') || p('KeyE') || p('Enter');
    s.throttle = k('KeyW') || k('ArrowUp') ? 1 : 0;
    s.brake = k('KeyS') || k('ArrowDown') ? 1 : 0;
    s.steer = s.move.x;
    s.handbrake = k('Space');
    s.horn = k('KeyH');
    s.toggleLights = p('KeyL');
    s.cameraReset = p('KeyR');
    s.lookBack = k('KeyQ');
    s.nextStation = p('KeyN');
    s.fire = !!((this.buttons | this.clicked) & 1);
    s.aim = !!(this.buttons & 4);
    s.reload = p('KeyX');
    s.weaponNext = (p('Tab') ? (k('ShiftLeft') ? -1 : 1) : 0) || Math.sign(this.wheel);
    s.weaponSlot = p('Digit1') ? 1 : p('Digit2') ? 2 : 0;
    this.clicked = 0; this.wheel = 0;

    // Gamepad
    const pad = navigator.getGamepads?.().find((g) => g && g.connected);
    if (pad) {
      const dz = (v: number) => (Math.abs(v) < 0.15 ? 0 : v);
      const b = (i: number) => !!pad.buttons[i]?.pressed;
      const edge = (i: number) => b(i) && !this.prevPad[i];
      if (dz(pad.axes[0]) || dz(pad.axes[1])) { s.move.x = dz(pad.axes[0]); s.move.y = -dz(pad.axes[1]); s.steer = s.move.x; }
      s.look.x += dz(pad.axes[2] ?? 0) * 12;
      s.look.y += dz(pad.axes[3] ?? 0) * 12;
      s.throttle = Math.max(s.throttle, pad.buttons[7]?.value ?? 0);
      s.brake = Math.max(s.brake, pad.buttons[6]?.value ?? 0);
      s.jump ||= edge(0);
      s.interact ||= edge(3);
      s.handbrake ||= b(1);
      s.sprint ||= b(10) || b(0);
      s.cameraReset ||= edge(11);
      s.horn ||= b(4);
      s.toggleLights ||= edge(2);
      s.nextStation ||= edge(15);
      s.fire ||= (pad.buttons[7]?.value ?? 0) > 0.5;
      s.aim ||= (pad.buttons[6]?.value ?? 0) > 0.35;
      s.reload ||= edge(2);
      if (edge(5)) s.weaponNext = 1;
      this.prevPad = pad.buttons.map((x) => x.pressed);
    }

    // Touch
    const t = this.touch;
    if (t.move.x || t.move.y) { s.move.x = t.move.x; s.move.y = t.move.y; s.steer = t.move.x; }
    s.look.x += t.look.x;
    s.look.y += t.look.y;
    s.sprint ||= t.sprint;
    s.jump ||= t.jump;
    s.interact ||= t.interact;
    s.throttle = Math.max(s.throttle, t.throttle);
    s.brake = Math.max(s.brake, t.brake);
    s.handbrake ||= t.handbrake;
    s.horn ||= t.horn;
    s.fire ||= t.fire;
    s.aim ||= t.aim;
    s.reload ||= t.reload;
    if (t.weapon) s.weaponNext = 1;
    t.look.x = t.look.y = 0;
    t.jump = t.interact = t.reload = t.weapon = false;

    this.mouse.x = this.mouse.y = 0;
    this.pressed.clear();
    this.state = s;
    return s;
  }
}

function blank(): InputState {
  return {
    move: { x: 0, y: 0 }, look: { x: 0, y: 0 }, sprint: false, walk: false, jump: false, interact: false,
    throttle: 0, brake: 0, steer: 0, handbrake: false, horn: false, toggleLights: false, cameraReset: false, lookBack: false, nextStation: false,
    fire: false, aim: false, reload: false, weaponNext: 0, weaponSlot: 0,
  };
}
