// Two bouncers stand outside the street door of every loaded bar (Bob's Bar and generic pubs / bars) and speak
// to the player who walks up: "ID please", then "go ahead". They are street people (pedestrians standers).
import type { GameContext } from '../core/context';
import { pickLine } from '../traffic/lines';
import { voiceFor } from '../traffic/voice';
import type { VenueRuntime } from './venue';

const LOOKS = ['Security_Male_01', 'Male_Adult_12'];
const SIDE_M = 1.35; // either side of the door centre
const OUT_M = 0.5; // a step out from the door's outside point
const TALK_M = 3.2;

export function updateBouncers(ctx: GameContext, venues: VenueRuntime[], cool: Map<string, number>, dt: number) {
  const peds = ctx.api.pedestrians;
  if (!peds) return;
  const pl = ctx.player.position;
  for (const v of venues) {
    if (v.def.venueType !== 'bar' || !v.loaded || v.active) continue;
    const portal = v.def.portals[0];
    if (!portal) continue;
    const [ox, oz] = portal.outside, [ix, iz] = portal.inside;
    let fx = ox - ix, fz = oz - iz; // outward, venue-local
    const fl = Math.hypot(fx, fz) || 1; fx /= fl; fz /= fl;
    const door = v.frame.toWorld([ox, oz]);
    const heading = v.frame.headingToWorld(Math.atan2(fx, fz));
    for (let k = 0; k < 2; k++) {
      const key = `bouncer:${v.def.id}:${k}`;
      if (peds.hasStander(key)) continue;
      const s = k === 0 ? -SIDE_M : SIDE_M;
      const p = v.frame.toWorld([ox + fz * s + fx * OUT_M, oz - fx * s + fz * OUT_M]);
      peds.spawnStander(p[0], p[1], heading, Infinity, key, LOOKS[k]);
    }
    const t = (cool.get(v.def.id) ?? 0) - dt;
    cool.set(v.def.id, t);
    if (t > 0 || Math.hypot(pl.x - door[0], pl.z - door[1]) > TALK_M) continue;
    const voice = voiceFor(ctx);
    if (voice.busy) continue;
    voice.say(pickLine('bouncer'), () => ({ x: door[0], y: 1.6, z: door[1] }), 0.9);
    cool.set(v.def.id, 9);
  }
}
