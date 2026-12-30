# Contributing

Thanks for helping. Everything here is welcome: bug reports, fixes, performance work, art, map corrections and new
features.

## Getting started

1. Install Node.js 22 or newer.
2. `npm install`, then `npm run dev`, then open http://localhost:5199 (add `?debug` for the debug overlay).
3. Before opening a pull request, run `npm run typecheck`, `npm test` and `npm run build`. CI runs the same checks.

## How the code is organised

- Each folder in `src/` is one system (world, traffic, pedestrians, vehicles, interiors and so on). Systems are listed
  in `src/game/Game.ts` and share state through `ctx` and `ctx.api` (`src/core/context.ts`).
- Keep imports one-way: modules depend on `core`, not on each other's internals. Use `ctx.api` for cross-system calls.
- Bigger design decisions are written down as ADRs in `docs/adr/`. Add one if you change something structural (for
  example the coordinate system, the cell size or the renderer).
- `data/generated/` is produced by the tools in `tools/`. Do not edit it by hand: change the tool or its input and
  regenerate (`npm run osm:import` for the world).

## Assets and data

- Only add assets with a licence that allows redistribution (CC0, CC BY, MIT or similar). Add a row to
  `docs/legal/provenance.md` and a credit in the in-game Credits list when the licence asks for attribution.
- Never use Google Maps, Street View or other sources whose terms forbid copying.
- Fix map mistakes upstream in OpenStreetMap where you can, then refresh the snapshot, so everyone benefits.

## Pull requests

- One change per pull request, with a short description of what it changes and how you checked it (a screenshot or a
  short clip helps for anything visual).
- Add or update tests for logic changes (`*.test.ts` next to the code, run with Vitest).
