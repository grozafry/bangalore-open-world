import { useSyncExternalStore } from 'react';
import { subtitleStore } from './subtitles';
import './subtitle.css';

/** One line at the bottom centre: "Auto driver: Kidhar jaana hai saar? — Where to, sir?" */
export function Subtitle() {
  const s = useSyncExternalStore(subtitleStore.subscribe, subtitleStore.get);
  if (!s) return null;
  return (
    <div key={s.id} className={`subtitle${s.fading ? ' out' : ''}`}>
      {s.speaker && <span className="who">{s.speaker}: </span>}
      <span className="said">{s.text}</span>
      {s.gloss && <span className="gloss"> — {s.gloss}</span>}
    </div>
  );
}
