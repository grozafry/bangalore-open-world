import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type PointerEvent as RPointerEvent } from 'react';
import type { InputManager } from '../core/input';
import { combatHud } from '../combat/hud';

// Render-only DOM over the canvas: floating left stick -> input.touch.move, right-half drag -> input.touch.look,
// and thumb buttons whose set depends on the player mode. Every control tracks its own pointerId (multi-touch safe).

const STICK_R = 58;
const LOOK_GAIN = 1.1;

const CSS = `
.tc { position: absolute; inset: 0; z-index: 5; pointer-events: none; touch-action: none; -webkit-touch-callout: none; user-select: none; -webkit-user-select: none; font-family: ui-monospace, 'SF Mono', Menlo, monospace; }
.tc * { touch-action: none; -webkit-tap-highlight-color: transparent; }
.tc-zone { position: absolute; pointer-events: auto; }
.tc-left { left: 0; bottom: 0; width: 46%; height: 72%; }
.tc-right { right: 0; top: 0; width: 54%; height: 100%; }
.tc-base { position: absolute; width: ${STICK_R * 2}px; height: ${STICK_R * 2}px; margin: -${STICK_R}px 0 0 -${STICK_R}px; border: 3px solid rgba(244,236,216,.55); background: rgba(10,10,20,.22); box-shadow: 3px 3px 0 rgba(0,0,0,.35); border-radius: 50%; pointer-events: none; }
.tc-thumb { position: absolute; left: 50%; top: 50%; width: 52px; height: 52px; margin: -26px 0 0 -26px; background: rgba(255,207,110,.7); border: 3px solid #1a1020; box-shadow: 3px 3px 0 #b8432f; border-radius: 6px; }
.tc-btn { position: absolute; pointer-events: auto; display: flex; align-items: center; justify-content: center; text-align: center; color: #1a1020; font-weight: 700; letter-spacing: 1px; background: rgba(255,207,110,.62); border: 3px solid #1a1020; box-shadow: 4px 4px 0 #b8432f; image-rendering: pixelated; cursor: pointer; line-height: 1.1; }
.tc-btn.on { transform: translate(3px, 3px); box-shadow: 1px 1px 0 #b8432f; background: rgba(255,238,170,.9); }
.tc-btn.latched { background: rgba(120,230,200,.85); }
.tc-btn small { display: block; font-size: 9px; font-weight: 400; opacity: .75; letter-spacing: 0; }
`;

interface BtnProps {
  label: string;
  sub?: string;
  style: CSSProperties;
  onDown: () => boolean | void;
  onUp?: () => void;
  latched?: boolean;
}

function Btn({ label, sub, style, onDown, onUp, latched }: BtnProps) {
  const [on, setOn] = useState(false);
  const pid = useRef<number | null>(null);
  const down = (e: RPointerEvent<HTMLDivElement>) => {
    e.preventDefault(); e.stopPropagation();
    if (pid.current !== null) return;
    pid.current = e.pointerId;
    e.currentTarget.setPointerCapture(e.pointerId);
    setOn(true);
    onDown();
  };
  const up = (e: RPointerEvent<HTMLDivElement>) => {
    if (e.pointerId !== pid.current) return;
    pid.current = null;
    setOn(false);
    onUp?.();
  };
  return (
    <div className={`tc-btn${on ? ' on' : ''}${latched ? ' latched' : ''}`} style={style}
      onPointerDown={down} onPointerUp={up} onPointerCancel={up} onLostPointerCapture={up} onContextMenu={(e) => e.preventDefault()}>
      <span>{label}{sub && <small>{sub}</small>}</span>
    </div>
  );
}

export function TouchControls({ input, mode }: { input: InputManager; mode: string }) {
  const t = input.touch;
  const baseRef = useRef<HTMLDivElement>(null);
  const thumbRef = useRef<HTMLDivElement>(null);
  const leftRef = useRef<HTMLDivElement>(null);
  const stick = useRef<{ id: number; ox: number; oy: number } | null>(null);
  const look = useRef<{ id: number; x: number; y: number } | null>(null);
  const [sprint, setSprint] = useState(false);
  const [aim, setAim] = useState(false);
  const weapon = useSyncExternalStore(combatHud.subscribe, () => combatHud.get().weapon);

  const driving = mode === 'driving';
  const seated = mode === 'seated';

  // Reset latched / held inputs when the layout changes.
  useEffect(() => {
    t.throttle = 0; t.brake = 0; t.handbrake = false; t.horn = false; t.sprint = false; t.move.x = 0; t.move.y = 0; t.fire = false; t.aim = false;
    setSprint(false); setAim(false);
  }, [mode, t]);
  useEffect(() => () => {
    t.throttle = 0; t.brake = 0; t.handbrake = false; t.horn = false; t.sprint = false; t.move.x = 0; t.move.y = 0; t.fire = false; t.aim = false;
  }, [t]);

  const placeBase = (x: number, y: number) => {
    const b = baseRef.current;
    if (b) { b.style.left = x + 'px'; b.style.top = y + 'px'; b.style.opacity = '1'; }
  };
  const moveThumb = (dx: number, dy: number) => {
    if (thumbRef.current) thumbRef.current.style.transform = `translate(${dx}px, ${dy}px)`;
  };
  const resetStick = () => {
    stick.current = null; t.move.x = 0; t.move.y = 0;
    moveThumb(0, 0);
    const zone = leftRef.current?.getBoundingClientRect();
    if (zone) placeBase(100, zone.height - 90);
    if (baseRef.current) baseRef.current.style.opacity = '.45';
  };
  useEffect(() => { resetStick(); /* eslint-disable-next-line */ }, []);

  const stickDown = (e: RPointerEvent<HTMLDivElement>) => {
    if (stick.current) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const r = e.currentTarget.getBoundingClientRect();
    const ox = Math.min(Math.max(e.clientX - r.left, STICK_R + 12), r.width - STICK_R - 12);
    const oy = Math.min(Math.max(e.clientY - r.top, STICK_R + 12), r.height - STICK_R - 12);
    stick.current = { id: e.pointerId, ox: r.left + ox, oy: r.top + oy };
    placeBase(ox, oy);
    stickMove(e);
  };
  const stickMove = (e: RPointerEvent<HTMLDivElement>) => {
    const s = stick.current;
    if (!s || e.pointerId !== s.id) return;
    let dx = e.clientX - s.ox, dy = e.clientY - s.oy;
    const d = Math.hypot(dx, dy);
    if (d > STICK_R) { dx = (dx / d) * STICK_R; dy = (dy / d) * STICK_R; }
    moveThumb(dx, dy);
    const k = 1 / STICK_R;
    const mx = dx * k, my = -dy * k;
    // small dead zone, then rescale so the stick reaches full deflection
    const m = Math.hypot(mx, my);
    const dz = 0.12;
    if (m < dz) { t.move.x = 0; t.move.y = 0; }
    else { const sc = (m - dz) / (1 - dz) / m; t.move.x = mx * sc; t.move.y = my * sc; }
  };
  const stickUp = (e: RPointerEvent<HTMLDivElement>) => {
    if (stick.current && e.pointerId === stick.current.id) resetStick();
  };

  const lookDown = (e: RPointerEvent<HTMLDivElement>) => {
    if (look.current) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    look.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
  };
  const lookMove = (e: RPointerEvent<HTMLDivElement>) => {
    const l = look.current;
    if (!l || e.pointerId !== l.id) return;
    t.look.x += (e.clientX - l.x) * LOOK_GAIN;
    t.look.y += (e.clientY - l.y) * LOOK_GAIN;
    l.x = e.clientX; l.y = e.clientY;
  };
  const lookUp = (e: RPointerEvent<HTMLDivElement>) => {
    if (look.current && e.pointerId === look.current.id) look.current = null;
  };

  const sz = (w: number, h = w): CSSProperties => ({ width: w, height: h, fontSize: w > 80 ? 16 : 12 });

  return (
    <div className="tc" onContextMenu={(e) => e.preventDefault()}>
      <style>{CSS}</style>
      <div ref={leftRef} className="tc-zone tc-left" onPointerDown={stickDown} onPointerMove={stickMove} onPointerUp={stickUp} onPointerCancel={stickUp} onLostPointerCapture={stickUp}>
        <div ref={baseRef} className="tc-base"><div ref={thumbRef} className="tc-thumb" /></div>
      </div>
      <div className="tc-zone tc-right" onPointerDown={lookDown} onPointerMove={lookMove} onPointerUp={lookUp} onPointerCancel={lookUp} onLostPointerCapture={lookUp} />

      {driving ? (
        <>
          <Btn label="GAS" style={{ ...sz(92, 124), right: 22, bottom: 26 }} onDown={() => { t.throttle = 1; }} onUp={() => { t.throttle = 0; }} />
          <Btn label="BRAKE" sub="reverse" style={{ ...sz(84), right: 126, bottom: 26 }} onDown={() => { t.brake = 1; }} onUp={() => { t.brake = 0; }} />
          <Btn label="HAND" sub="brake" style={{ ...sz(64), right: 134, bottom: 122 }} onDown={() => { t.handbrake = true; }} onUp={() => { t.handbrake = false; }} />
          <Btn label="HORN" style={{ ...sz(58), right: 208, bottom: 120 }} onDown={() => { t.horn = true; }} onUp={() => { t.horn = false; }} />
          <Btn label="EXIT" style={{ ...sz(64), right: 22, bottom: 164 }} onDown={() => { t.interact = true; }} />
        </>
      ) : seated ? (
        <Btn label="STAND" style={{ ...sz(84), right: 24, bottom: 36 }} onDown={() => { t.interact = true; }} />
      ) : (
        <>
          <Btn label="USE" style={{ ...sz(86), right: 24, bottom: 30 }} onDown={() => { t.interact = true; }} />
          <Btn label="JUMP" style={{ ...sz(70), right: 30, bottom: 132 }} onDown={() => { t.jump = true; }} />
          <Btn label="SPRINT" sub={sprint ? 'on' : 'tap'} latched={sprint} style={{ ...sz(66), right: 128, bottom: 112 }}
            onDown={() => { t.sprint = !t.sprint; setSprint(t.sprint); }} />
          <Btn label={weapon === 'uzi' ? 'FIRE' : 'PUNCH'} style={{ ...sz(80), right: 124, bottom: 22 }} onDown={() => { t.fire = true; }} onUp={() => { t.fire = false; }} />
          <Btn label="AIM" sub={aim ? 'on' : 'tap'} latched={aim} style={{ ...sz(60), right: 214, bottom: 32 }}
            onDown={() => { t.aim = !t.aim; setAim(t.aim); }} />
          <Btn label={weapon === 'uzi' ? 'FISTS' : 'UZI'} sub="switch" style={{ ...sz(58), right: 30, bottom: 214 }} onDown={() => { t.weapon = true; }} />
          {weapon === 'uzi' && <Btn label="RELOAD" style={{ ...sz(58), right: 112, bottom: 196 }} onDown={() => { t.reload = true; }} />}
        </>
      )}
    </div>
  );
}
