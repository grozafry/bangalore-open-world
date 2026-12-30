# Field capture protocol (summary of spec 8.1 to 8.4)

## Rules
- Capture only legal, safe, public-space references. Do not block traffic or enter private property.
- Blur or exclude identifiable faces and vehicle plates from production textures.
- Interior capture needs owner or manager permission (spec 10.7). Never photograph customers, paperwork, payment systems, CCTV or staff-only areas.

## Per road segment, capture
- Wide context image from each travel direction.
- Front-on image of each important facade where safe.
- Oblique image showing building depth.
- Storefront name or sign close-up.
- Entrance, awning, outdoor seating and major banner.
- Floor count and approximate facade width.
- Footpath, curb, drains, poles, cables, trees, parking pattern.
- Signal positions, medians and road markings.
- Flyover columns, barriers, ramps and underside.
- Short video pass for spatial continuity, if lawful and safe.

## Metadata for every capture
Capture ID, timestamp, approximate coordinates, bearing, road segment ID, photographer or source ownership, consent or licence status, privacy review state.

## Colour
1. Shoot several references in neutral daylight.
2. Pick a semantic base colour.
3. Map it to the project palette.
4. Record both the observed colour and the stylised palette colour.
5. Check recognisability; do not claim colour accuracy.

## Tracking
Coverage is tracked per zone in `data/references/coverage_tracker.csv`. Business identity records older than six months are marked stale (spec 8.3).
