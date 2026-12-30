# ADR 0005: No Rapier physics yet

Status: Accepted

## Context
Spec 6.1 lists Rapier as the physics engine. Movement and vehicles on the ground need only 2D footprint collision and ground height lookup, which is simpler to make deterministic and test.

## Decision
Use custom 2D footprint collision and ground providers in `src/core/collision.ts`. Do not add Rapier until a feature needs real 3D physics (stacked objects, ragdolls, vehicle suspension).

## Consequences
- Fewer dependencies and no physics world to keep in sync with the streaming cells.
- Collision covers walls and footprints only. Anything needing 3D contact must wait for a new ADR.
