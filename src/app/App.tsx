import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Game } from '../game/Game';
import { UiStore } from '../core/store';
import { TouchControls } from '../player/TouchControls';
import { Subtitle } from './Subtitle';
import { CombatHud } from './CombatHud';
import type { QualityTier, TimePreset } from '../core/types';
import { VEHICLE_CATALOG } from '../traffic/vehicle-catalog';
import { TREE_FILES } from '../world/tree-catalog';
import HELMET from '../../data/generated/characters/helmet.json';
import './app.css';

const store = new UiStore();

/** CC BY credits for the vehicle models (one per source model). */
const VEHICLE_CREDITS = [...new Map(VEHICLE_CATALOG.map((e) => [e.credit.url, e.credit])).values()];

export function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [game, setGame] = useState<Game>();
  const [error, setError] = useState<string>();
  const [started, setStarted] = useState(false);
  const [credits, setCredits] = useState(false);
  const ui = useSyncExternalStore(store.subscribe, store.get);

  useEffect(() => {
    if (!canvasRef.current || game) return;
    const g = new Game(canvasRef.current, store);
    setGame(g);
    (window as unknown as { game: Game }).game = g;
    g.start().catch((e) => { console.error(e); setError(String(e?.message ?? e)); });
  }, [game]);

  // the corner map (src/minimap) shows only in play, and moves out of the way of the touch buttons
  const playing = started && ui.loading.done;
  useEffect(() => { document.body.classList.toggle('in-game', playing); }, [playing]);
  useEffect(() => { document.body.classList.toggle('touch-ui', ui.touch); }, [ui.touch]);

  const setTime = (t: TimePreset) => game?.ctx.api.environment?.setTime(t);
  const toggleRain = () => game?.ctx.api.environment?.setRain(!ui.env.rain);

  return (
    <div className="app">
      <canvas ref={canvasRef} className="game-canvas" />

      {(!started || !ui.loading.done) && (
        <div className="loading">
          <h1>BANGALORE <span>·</span> OPEN WORLD</h1>
          <p className="sub">Indiranagar and Domlur, with more of Bengaluru on the way</p>
          {error ? <p className="err">{error}</p> : (
            <div className="bar"><div style={{ width: `${ui.loading.progress * 100}%` }} /></div>
          )}
          <p className="msg">{ui.loading.message}</p>
          <div className="controls">
            {ui.touch ? (
              <>
                <div><b>Left stick</b> move / steer</div>
                <div><b>Drag right side</b> look</div>
                <div><b>Buttons</b> jump, sprint, use, gas, brake, punch / fire, aim, weapon</div>
              </>
            ) : (
              <>
                <div><b>WASD</b> move · <b>Mouse</b> look (click to capture)</div>
                <div><b>Shift</b> sprint · <b>Space</b> jump / handbrake</div>
                <div><b>F</b> enter car, sit, use door · <b>H</b> horn · <b>L</b> lights</div>
                <div><b>R</b> camera reset · <b>Q</b> look back · <b>F3</b> debug</div>
                <div><b>Click</b> punch / fire · <b>Right-click</b> aim · <b>1</b> fists · <b>2</b> Uzi (or wheel / Tab) · <b>X</b> reload</div>
              </>
            )}
          </div>
          <div className="start-buttons">
            <button disabled={!ui.loading.done} onClick={() => setStarted(true)}>{ui.loading.done ? 'Explore' : 'Loading…'}</button>
          </div>
          <p className="note">Map data © OpenStreetMap contributors (ODbL). Places and storefronts are from map data and are not yet field-verified. <a href="#" onClick={(e) => { e.preventDefault(); setCredits(!credits); }}>Credits</a></p>
          {credits && (
            <div className="credits">
              <b>Vehicle models</b>
              {VEHICLE_CREDITS.map((c) => (
                <div key={c.url}>"<a href={c.url} target="_blank" rel="noreferrer">{c.title}</a>" by <a href={c.authorUrl} target="_blank" rel="noreferrer">{c.author}</a>, licensed under <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noreferrer">{c.licence}</a> (simplified and recoloured)</div>
              ))}
              <b>Tree and bush models</b>
              {TREE_FILES.map(({ credit: c }) => (
                <div key={c.url}>"<a href={c.url} target="_blank" rel="noreferrer">{c.title}</a>" by <a href={c.authorUrl} target="_blank" rel="noreferrer">{c.author}</a>, licensed under <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noreferrer">{c.licence}</a> (simplified and reshaped)</div>
              ))}
              <b>People and animations</b>
              <div>Microsoft Rocketbox avatars and animations, MIT licence</div>
              <div>"<a href={HELMET.url} target="_blank" rel="noreferrer">{HELMET.title}</a>" by <a href={HELMET.authorUrl} target="_blank" rel="noreferrer">{HELMET.author}</a>, licensed under <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noreferrer">{HELMET.licence}</a> (riders' helmet; simplified, straps removed)</div>
            </div>
          )}
        </div>
      )}

      {started && ui.loading.done && (
        <>
          {ui.prompt && <div className="prompt">{ui.prompt}</div>}
          {ui.location && <div className="location">{ui.location}</div>}
          {ui.mode === 'driving' && <div className="speedo">{Math.round(ui.speedKmh)}<small> km/h</small></div>}
          {ui.toast && <div className="toast">{ui.toast}</div>}
          <Subtitle />
          <CombatHud />
          <div className="topbar">
            {(['day', 'sunset', 'night'] as TimePreset[]).map((t) => (
              <button key={t} className={`time-btn${ui.env.time === t ? ' on' : ''}`} onClick={() => setTime(t)}>{t}</button>
            ))}
            <button className={`time-btn${ui.env.rain ? ' on' : ''}`} onClick={toggleRain}>rain</button>
            <select defaultValue={game?.ctx.quality.name} onChange={(e) => game?.setQuality(e.target.value as QualityTier['name'])}>
              <option value="low">low</option><option value="medium">medium</option><option value="high">high</option>
            </select>
            <span className="fps">{ui.fps} fps</span>
          </div>
          {ui.debug && (
            <div className="debug">
              {ui.debugLines.map((l, i) => <div key={i}>{l}</div>)}
              {ui.debugInfo && (
                <div className="inspect">
                  <b>{ui.debugInfo.title}</b>
                  {ui.debugInfo.lines.map((l, i) => <div key={i}>{l}</div>)}
                </div>
              )}
            </div>
          )}
          {ui.touch && game && <TouchControls input={game.input} mode={ui.mode} />}
          <div className="attrib">© OpenStreetMap contributors</div>
        </>
      )}
    </div>
  );
}
