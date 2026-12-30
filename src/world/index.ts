import type { GameContext, System } from '../core/context';
import { World } from './streamer';

/**
 * World system: streams 128 m cells (ground, roads, footpaths, buildings, signs, trees, street furniture),
 * builds the Domlur flyover, registers colliders / ground providers and exposes WorldApi on ctx.api.world.
 */
export function createWorldSystem(): System {
  let world: World | undefined;
  return {
    name: 'world',
    async init(ctx: GameContext) {
      world = new World(ctx);
      await world.init();
    },
    update(dt: number) {
      world?.update(dt);
    },
    dispose() {
      world?.dispose();
      world = undefined;
    },
  };
}
