# Bob's Bar interior: reference capture package

Status of the current interior: **Tier P, provisional, unverified** (`data/curated/venues/loc_bobs_bar.json`).
The layout in the game today is a placeholder. It is not a reconstruction of the real venue and must not be shown as one.
This package lists what must be collected, with permission, to replace it with a Tier H (hero) interior (spec sections 10.5 to 10.7).

## 0. Permission and safety (before anyone enters with a camera)

- Written permission from the owner or manager for systematic capture. Record who gave it, the date, and any limits.
- Agree a time window with low customer numbers. Do not disrupt service.
- Do not photograph or film: customers as subjects, staff-only areas (kitchen, storage, offices), payment systems, CCTV monitors, security details, private paperwork.
- If a person is visible in a frame, retake it or crop before it leaves the capturer's device. Number plates seen through windows must also be removed.
- Brand artwork, murals and menu boards: photograph for reference only; the game uses simplified shapes, not reproduced artwork, and no prices.
- Record the collector's name, capture date and the permission reference in `capture_log.csv` (section 7).

## 1. What we need to decide first

These answers decide whether the three-floor assumption is even right. Record each with a photo or a signed statement from the venue.

| Question | Why it matters |
| --- | --- |
| How many floors are open to customers (ground, first, rooftop or terrace)? | The placeholder assumes three. The spec requires the real count. |
| Where is the customer entrance, and which road does it face? | Placeholder door faces 100 Feet Road; confirm door position along the frontage, width and swing. |
| How do customers move between floors (stairs, lift, both)? | Placeholder has two straight stairs; confirm type, position, direction, landings. |
| Is the rooftop or terrace open to customers, and at what hours? | Restricted spaces stay closed doors, not modelled. |

## 2. Per public floor (repeat for every floor)

Capture or measure each item. Tape measure or laser measure; note units.

1. Entry point: door position, width, swing direction, threshold or step height.
2. Floor outline: overall length and width, with the position of every wall corner, column and bay. Check it against the building footprint (about 17 m by 20 m in OSM).
3. Ceiling height at three points; any change in ceiling height.
4. Stairs: bottom and top positions, direction of climb, total rise, tread count, width, landings, railing side and height.
5. Level changes inside a floor (steps, ramps, raised platforms).
6. Windows, balconies and openings: width, sill height, head height, what is outside.
7. Columns and structural walls: position and size.
8. Bar or service counter: footprint, height, public face, stool count, back-bar shelf layout (as shapes and colours only).
9. Seating zones: boundary of each zone, and the family of seating in it.
10. Public washroom door: position only. Do not model the interior unless the venue authorizes it.
11. Public exits (for navigation only): do not record security details.
12. Sound notes: loudness and type of sound by zone, at one quiet and one busy time.

## 3. Furniture schedule (one row per furniture family per floor)

| Field | Example |
| --- | --- |
| Furniture family id | `high_table_round_a` |
| Floor and zone | first floor, dining |
| Observed dimensions (L x W x H, seat height) | 0.9 x 0.9 x 0.75 m |
| Material and colour (name plus a photo of a swatch) | dark stained wood, black metal legs |
| Approximate count on this floor | 8 |
| Fixed or movable | movable |
| Eligible to sit (yes or no) | yes |
| Capture date | 2026-MM-DD |

Cover at minimum: chairs, bar stools, high tables, tables, booths or benches, sofas, bar counter, and any prominent fixed seating.

## 4. Lighting and materials

- Fixed light fixtures: type, position, count, and a colour note (warm, cool, neon, daylight). Photograph with and without flash if allowed; prefer no flash.
- Overall brightness by floor at two times (day, evening).
- Material sheet: floor, wall, ceiling, counter, railing, stair. For each, name the material family and give a colour reference (photograph next to a grey card or a printed colour chart).
- Signs, menu boards, murals, screens, plants, decor: list as categories with position. Note which are fixed and which change.

## 5. Photo and sketch set

Naming: `bobs_<floor>_<seq>_<direction>.jpg`, for example `bobs_f1_014_NE.jpg`. Keep original files; edits go in a separate folder.

Photos, per floor:
- A full circle from the centre of each zone (8 directions), at eye level.
- Each corner, looking along both walls.
- Each stair from the bottom, from the top, and from the side.
- Each window or opening from inside, and what is visible through it.
- The bar from the customer side (no customers in frame).
- One close-up per furniture family, with a scale object (tape or A4 sheet).

Sketches, per floor:
- Annotated floor plan to scale or with a measured grid, with north arrow, entrance, stairs, columns, counters, zones, windows.
- Mark every photo position and direction on the plan with its file number.

Continuity video (only where permitted): one slow walk along the public route, entrance to the highest public floor and back, no customers in frame, 2 to 3 minutes.

## 6. Privacy review (before anything is committed)

1. A second person reviews all raw files for faces, number plates, screens showing personal data, and staff-only areas.
2. Remove or retake anything that fails. Record the reviewer and date.
3. Only reviewed files go into `data/references/bobs-bar-interior/`. Raw files stay with the collector and are deleted once the package is accepted.
4. Production textures must not contain identifiable people, private data, or reproduced artwork at unnecessary detail.

## 7. Deliverables checklist

| Item | Format | Done |
| --- | --- | --- |
| Permission record | PDF or email | |
| Floor count and circulation answers (section 1) | text | |
| Annotated floor sketch per floor | PNG or PDF | |
| Ordered photo set with direction metadata | JPG plus `photo_index.csv` | |
| Stair measurements | table | |
| Furniture schedule | CSV | |
| Material and palette sheet | PNG plus text | |
| Fixed vs movable classification | in the furniture schedule | |
| Lighting notes | text | |
| Sound notes | text | |
| Continuity video (optional) | MP4 | |
| Privacy review record | text | |
| `capture_log.csv`: collector, date, permission reference, time of day | CSV | |

## 8. How the package is used

1. The reviewer replaces the placeholder floors, walls, stairs, zones, seats and furniture in `data/curated/venues/loc_bobs_bar.json`.
2. `verification.status` moves from `unverified` to `reference_verified` or `field_verified` only after the reviewer signs off, and `fidelityTier` moves from `P` to `H`.
3. The venue validator (`src/interiors/schema.ts`, run by `npx vitest run src/interiors`) must pass: every seat reachable from the street, stairs climbable, restricted areas blocked, mission anchors still disabled.
4. A reviewer who knows Bob's Bar approves recognisability before the interior is marked `public_ready` (spec 10.16).
5. Re-verify when the venue changes its layout or furniture, and at least once a year.
