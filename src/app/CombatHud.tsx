import { useSyncExternalStore } from 'react';
import { combatHud } from '../combat/hud';
import './combat.css';

// Weapon and ammo, crosshair with hit / kill markers, health bar and a red edge when the player is hit.

function UziIcon() {
  return (
    <svg viewBox="0 0 120 62" className="ch-icon" aria-hidden>
      <g fill="currentColor">
        <rect x="10" y="12" width="82" height="16" rx="2" />
        <rect x="92" y="14" width="8" height="12" rx="1" />
        <rect x="100" y="17" width="16" height="6" />
        <rect x="84" y="6" width="4" height="7" />
        <rect x="18" y="7" width="5" height="6" />
        <rect x="66" y="28" width="24" height="6" rx="2" />
        <path d="M44 28h16l-4 32H41z" />
        <rect x="12" y="29" width="50" height="3" />
      </g>
      <path d="M60 29h6q4 0 4 4v4q0 3-4 3h-8" stroke="currentColor" strokeWidth="2.5" fill="none" />
      <path d="M14 16h74M14 20h74M14 24h74" stroke="#0006" strokeWidth="1" />
    </svg>
  );
}

function FistIcon() {
  return (
    <svg viewBox="0 0 60 60" className="ch-icon fist" aria-hidden>
      <path d="M14 22c0-4 3-6 6-6s5 2 5 4c1-3 3-4 5-4 3 0 5 2 5 5 1-2 3-3 5-3 3 0 5 3 5 6v12c0 9-6 16-15 16h-4c-9 0-14-6-14-14V31c-2-1-3-3-3-5 0-3 2-5 5-5z" fill="currentColor" />
      <path d="M25 20v8M35 21v8M45 23v7" stroke="#0007" strokeWidth="2" />
    </svg>
  );
}

export function CombatHud() {
  const s = useSyncExternalStore(combatHud.subscribe, combatHud.get);
  if (!s.visible) return null;
  const gap = 7 + s.spread * 16;
  return (
    <>
      <div className="ch-weapon">
        {s.weapon === 'uzi' ? <UziIcon /> : <FistIcon />}
        {s.weapon === 'uzi' && (
          <div className="ch-ammo">
            {s.reloading ? <span className="ch-reload">RELOAD</span> : <b className={s.mag === 0 ? 'empty' : s.mag <= 8 ? 'low' : ''}>{s.mag}</b>}
            <small>/ {s.reserve}</small>
          </div>
        )}
      </div>
      {s.crosshair && (
        <div className="ch-cross" style={{ ['--gap' as string]: `${gap}px` }}>
          <i className="t" /><i className="b" /><i className="l" /><i className="r" /><i className="d" />
          {s.hits > 0 && <div key={s.hits} className="ch-hit" />}
          {s.kills > 0 && <div key={'k' + s.kills} className="ch-kill" />}
        </div>
      )}
      {!s.crosshair && s.weapon === 'fists' && s.hits > 0 && <div key={'f' + s.hits} className="ch-cross"><div className="ch-hit" /></div>}
      {s.showHp && (
        <div className="ch-hp"><div style={{ width: `${s.hp}%` }} className={s.hp < 30 ? 'low' : ''} /></div>
      )}
      {s.hurts > 0 && <div key={'h' + s.hurts} className="ch-hurt" />}
    </>
  );
}
