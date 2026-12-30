# ADR 0002: Coordinate system

Status: Accepted

## Context
Map data comes in latitude/longitude. The runtime needs metres in a local frame so that distances, collision and rendering are simple. The area is about 4 km across.

## Decision
- 1 unit = 1 metre.
- +X is east, +Y is up, +Z points south, so north is -Z.
- Projection: equirectangular local tangent plane about anchor lat 12.9695, lon 77.639.
- Implemented in `tools/osm-import/import.mjs`.
- Expected error is under 0.1 m across 4 km.
- No floating origin yet: at this extent single-precision floats are sufficient.

## Consequences
- Every generated file must record the anchor and projection it was built with.
- Changing the anchor changes every generated coordinate, so treat it as a breaking data change.
- Add a floating origin only if the world extent grows well beyond 4 km (new ADR).
