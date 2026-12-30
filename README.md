# Bangalore Open World

A browser-based, open-world sandbox of **Bangalore (Bengaluru)**, built from OpenStreetMap data with Three.js.

> **Right now it covers Indiranagar and Domlur.** More areas of Bangalore will be added over time, and you can help
> add them (see [Adding a new area](#adding-a-new-area)).

Walk 12th Main, jump into an auto, ride a Pulsar down 100 Feet Road, get stuck behind a bus under the Domlur flyover,
step into a café, and watch the street lamps come on at night.

How it works, in detail: [Bangalore Open World: I rebuilt Indiranagar in the browser, and open-sourced it](https://medium.com/@surajbahuguna1/bangalore-open-world-i-rebuilt-indiranagar-in-the-browser-and-open-sourced-it-fd9d7302ef84) (Medium).

This repository is the **base framework**: the map, the people, the traffic, the vehicles and the systems that run them.
There is no story or mission content. It is meant as a starting point for anyone who wants to build a game, a
simulation or a visualisation on top of a real Indian city.

![Indiranagar, Bangalore, seen from above, built from OpenStreetMap data](docs/media/hero.jpg)

| | |
|---|---|
| ![On foot on 100 Feet Road](docs/media/street-day.jpg) | ![The same street at night](docs/media/street-night.jpg) |
| ![Traffic and an autorickshaw on 100 Feet Road](docs/media/traffic-100ft.jpg) | ![The Domlur flyover](docs/media/flyover.jpg) |
| ![Indiranagar metro station with a train](docs/media/metro.jpg) | ![Inside Bob's Bar](docs/media/interior-bar.jpg) |

![Indiranagar at sunset](docs/media/aerial-sunset.jpg)

## What is in it

- **The map, from real data.** About 16,800 buildings, 2,100 named places (shops, cafés, pubs, banks), 2,900 road
  segments (about 350 km of lanes and paths) and 2,100 mapped trees over a roughly 4.5 × 6 km area, generated from an
  OpenStreetMap snapshot. The Domlur flyover, the elevated metro line with its stations, and the pedestrian foot
  overbridges are modelled.
- **Streaming world.** The map is cut into 128 m cells that load and unload around the player, with near and far detail.
- **Traffic.** Cars, autorickshaws, scooters, motorbikes, mini trucks and buses drive the real road graph: lanes,
  junction priority, honking when blocked, filtering through gaps, buses that stop at real bus stops. You can take any
  vehicle.
- **Driveable vehicles.** Arcade car physics with suspension squat and roll, kerbs, collisions, horn, headlights and a
  radio with procedurally generated stations.
- **People.** Realistic rigged pedestrians (Microsoft Rocketbox) with a crowd level-of-detail system: the nearest
  people are full skinned characters, the rest are instanced and animated from a baked vertex-animation texture.
  They walk footpaths, cross mid-block, idle at shopfronts, react when bumped or hit, and talk (browser speech in
  Kannada, Hindi and Indian English, with subtitles).
- **Enterable places.** About 2,000 named places get a generated interior that fits the real building footprint
  (cafés, restaurants, pubs, shops, salons, banks), with staff, patrons, seating, lighting and ambience. One venue,
  Bob's Bar, is hand-authored as a three-floor example of the venue JSON format.
- **Time of day and weather.** Day, sunset and night presets, rain, a sky dome, fog, bloom, ambient occlusion, sun
  shadows, and street lamps that light the area around the player.
- **Fists and a weapon.** Punching, an SMG, health, and pedestrians who fight back. Useful for a GTA-style game mode,
  and easy to remove if you do not want it.
- **Corner minimap** drawn from the road data, with A* routing on the road graph, ready for waypoints.
- **Keyboard and mouse, gamepad and touch** controls. Three quality tiers (low, medium, high).

## Run it

Needs Node.js 22 or newer.

```
npm install
npm run dev
```

Open http://localhost:5199. Add `?debug` to the URL, or press F3 in the game, to show the debug overlay (position,
cell, draw calls and an inspector for whatever you look at).

### Controls

| Key | Action |
|---|---|
| WASD | Move / drive |
| Mouse | Look (click the game to capture the mouse) |
| Shift | Sprint |
| Space | Jump; handbrake when driving |
| F / E | Interact: enter a vehicle, sit, use a door |
| H | Horn |
| L | Lights |
| R / Q | Reset camera / look back |
| Click / Right-click | Punch or fire / aim |
| 1 / 2, X | Fists / SMG, reload |
| M | Mute |
| F3 | Debug overlay |

Gamepad and touch controls are also supported.

## How it is put together

```
src/
  core/         game context, input, collision (2D footprints + ground height), interactions, types
  game/         Game: the loop and the list of systems
  world/        cell streaming, buildings, roads, footpaths, signs, trees, props, the flyover
  transit/      metro viaduct, stations and trains, foot overbridges, bus stops
  traffic/      traffic agents on the road graph, vehicle catalogue, parked cars, street speech
  vehicles/     the vehicle you drive: physics, entry / exit, car-jacking, audio, radio
  player/       on-foot movement, character, camera rig, touch controls
  pedestrians/  the crowd: paths, behaviour, reactions, fights
  characters/   Rocketbox avatar loading, animation, IK, crowd LOD
  interiors/    venue schema, validator, generic templates, venue runtime (people, lights, ambience)
  environment/  sky, sun, lamps, rain, fog and grading presets
  renderer/     WebGL 2 renderer, bloom / grade / AO post-processing, instance culling
  combat/       fists, SMG, health, hit effects
  minimap/      corner map and road routing
  audio/        procedural music for the radio and venues
  app/          React UI: start screen, HUD, subtitles
tools/
  osm-import/   turns the OSM snapshot into world cells, roads and the road graph
  characters/   converts Rocketbox FBX avatars and animations to GLB
  vehicles/     converts and recolours the vehicle models
  trees/        converts and reshapes the tree models
data/
  source/       raw inputs: the OSM snapshot and the scope polygon
  curated/      hand-made data: location registry, venue JSON
  generated/    reproducible output of the tools (served as static files)
docs/           architecture decision records (ADRs), scope, art style, licensing
```

Every module is a `System` with `init`, `update` and an optional `lateUpdate`, registered in `src/game/Game.ts`.
Systems talk to each other through `ctx.api` (see `src/core/context.ts`), not through each other's internals. To add a
game mode, write a new system and add it to the list. The context already has hooks for scripted play, such as placing
the player in a venue and leaving a vehicle parked, and the venue schema has mission anchors.

Coordinates are metres in a local frame: +X east, +Y up, +Z south (see `docs/adr/0002-coordinate-system.md`).

### Regenerate the map

```
npm run osm:import
```

This reads the OpenStreetMap snapshot in `data/source/osm/` and writes `data/generated/world/`.

### Adding a new area

The goal is to cover more of Bangalore: Koramangala, HSR Layout, Jayanagar, MG Road, Whitefield and beyond. The world
is generated from OpenStreetMap, so a new area starts as data:

1. Draw the area's boundary as a polygon (GeoJSON) next to `data/source/scope/`.
2. Export OpenStreetMap data for it with Overpass into `data/source/osm/`.
3. Run the importer and walk around: fix whatever looks wrong, in the importer or upstream in OpenStreetMap.
4. Open a pull request. Screenshots of the new area are very welcome.

Open an issue first if you want to claim an area, so two people do not build the same one.

### Building on top of it

Some ideas: a GTA-style mission layer (the minimap already routes to a waypoint), a delivery or auto-driver game, a
traffic or pedestrian simulation, a walking tour of the neighbourhood, or the same engine pointed at a different city.
If you build something with it, open an issue or a pull request to add it to this README, and please link back to
this repository.

### Checks

```
npm run typecheck
npm test
npm run build
```

CI runs these on every push and pull request.

## Contributing

Contributions are welcome: bug fixes, performance, better buildings and shopfronts, more vehicles, new interiors
templates, map corrections, and new areas of Bangalore. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Accuracy

Places and storefronts come from OpenStreetMap and are **not field-verified**. Building heights are often estimated.
Interiors (except the Bob's Bar example) are generated and are not the real places. If something is wrong, or a
business wants to be removed, please open an issue.

## Licences

- **Code:** MIT, see [LICENSE](LICENSE).
- **Map data:** © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), Open Database Licence (ODbL).
  The generated world files in `data/generated/world` are a derived database under the ODbL.
- **3D assets** keep their own licences: Rocketbox people and animations (MIT, Microsoft); vehicle, tree and helmet
  models (CC BY 4.0, credited in-game under Credits and in `docs/legal/provenance.md`); bark texture (CC0, Poly Haven).
  Vehicle models may show manufacturer badges, which remain trademarks of their owners.

Not affiliated with Rockstar Games or with any business shown on the map.
