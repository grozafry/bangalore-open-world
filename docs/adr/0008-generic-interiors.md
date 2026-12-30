# ADR 0008: Generic (Tier G) interiors for named places

Status: Accepted

## Context
Only Bob's Bar (hand-authored JSON) could be entered. The map has about 2,100 named places from OSM, and entering shops and eateries is a primary requirement.

## Decision
- A place whose category has a template (cafe, restaurant, fast food, bakery, ice cream, pub/bar, clothes/shoes, grocery/pharmacy/convenience/books, electronics/mobile/jewelry, beauty/hairdresser, bank) gets a ground-floor interior generated in memory (`src/interiors/templates.ts`). The room is the largest rectangle behind the frontage edge that fits the real footprint; the door is on the street side (`buildFrame` with the nearest frontage road).
- The result is a normal `VenueDef` checked by `validateVenue` and run by the same `VenueRuntime` as Bob's Bar (sit/stand, patrons, ambience, lights). Extensions: fidelity tier `G`, three furniture families (shelf unit, clothes rack, display case), optional `signs` (name board) and `capped` floors (ceiling).
- Loading is lazy (`src/interiors/generic.ts`): the VenueDef is generated within 90 m of the building, the runtime is built within 40 m of the door, freed beyond 80 m (never while inside), at most 6 loaded. Point lights are one shared pool.
- Hand-authored venue JSON always wins: its building is never templated. One generic venue per building. Several places in one building become units of that venue: side by side along the frontage with their own street doors (walls between), or, when the frontage is too narrow, stacked off a corridor behind one shared street door (interior portals, "Enter <name>" at each unit doorway). Very small buildings get a kiosk (counter at the back, a strip to stand in).
- `WorldApi.loadedPois()` (read-only) lists places in loaded cells.

## Honesty rule
Generated interiors are not the real place. Tier `G`, verification `unverified`, entry toast "GENERIC INTERIOR — not the real <name>" (validator enforces it). The only real facts used are the OSM name, category and footprint. The name board shows the name plus generic category words; no menu items, prices or products are invented.

## Consequences
- About 789 venues cover 1,123 of the 1,164 places in enterable categories; the rest have no building (24), no room even at kiosk size (11) or did not fit another unit (6).
- A template is a stand-in. Replacing one with a real captured interior is adding a JSON file for that building.

## Addendum: people, lighting, music, doors, upper floors
- **People** (`behaviour.ts`, `actions.ts`, `figures.ts`, `people.ts`): every person is a small seeded state machine that outputs only an `Action`; `poseFor(Action)` turns it into arm and head angles written to per-instance attributes of a wrapper around the shared pedestrian material (`figures.ts`; `src/pedestrians/model.ts` is untouched). Swapping to rigged glTF characters means replacing `poseFor` with "play the clip for this Action". Roles: counter staff and bartenders (wipe, arrange, polish, pour, shake; look at the player), waiters (tray between counter and tables), shop assistants and shoppers (walk aisles, arrange, browse, pay, carry a bag), queue at fast-food counters, seated diners and standing drinkers (eat, drink, chat, phone, sway). Walking uses a per-floor grid and A* (`nav.ts`), one path request per frame. Walkers have no static collider.
- **Greeting and order** (`greetings.ts`, `speech.ts`): within 2.5 m of a counter the staff greets with a bubble and a spoken line (Web Speech, en-IN preferred, one line at a time, silent if unavailable or the master gain is 0). "F Order" plays the player's generic line, the staff's reply (no prices), a turn to prepare, and a hand-over.
- **Lighting** (`lighting.ts`): profile per type (warm pendants, moody bar with coloured accents, tube-white for pharmacy / grocery / bank, spots over clothes racks), emissive fixtures, additive floor pools and wall halos, night spill outside every door and window. The shared pool of 4 point lights now follows the player: the nearest lights on the floor, fading before they move.
- **Music** (`venueMusic.ts`): style from the venue type and a seed from the venue id; starts on entering, fades on leaving; the nearest bar door within 12 m plays it muffled and quieter. Pharmacy, bank: none.
- **Doors** (`entrance.ts`): every street door has a frame, a leaf that swings open as you approach (glass for shops and cafes, wood for bars and restaurants), a step, a mat and a lit name board with OPEN. "Enter <name>" shows from 5 m. When the named road is across a lawn or setback (more than 6 m) and another wall faces a footway or street at least 3 m closer, that wall becomes the front (`frame.ts`).
- **Upper floors** (`templates.ts`, `towerPlan`): a single place whose OSM `level` / `addr:floor` is above 0, or an eatery / bar in a building with 2+ levels, gets a street lobby, the stairs (same connectors as Bob's) and the venue on its floor; a generated rooftop is added for bars, restaurants and cafes in buildings with 3+ levels. Each floor records `source`: `osm_tag` or `generated` (shown in the debug overlay). Only where the room is deep enough for the stairs; otherwise the venue stays on the ground floor.
