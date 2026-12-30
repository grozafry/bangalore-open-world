import type { System } from '../core/context';
import { Minimap } from './minimap';
import './minimap.css';

// The round corner map, drawn from the real road data. It turns with the camera (what is ahead is up).
// The map can also draw a road route to a destination (see Minimap.update); a game built on this sandbox can feed it one.
export function createMinimapSystem(): System {
  let map: Minimap;
  return {
    name: 'minimap',
    init(c) { map = new Minimap(c); },
    update(dt) { map.update(dt, true, undefined); },
  };
}
