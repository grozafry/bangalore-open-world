# ADR 0006: Procedural placeholder assets

Status: Accepted

## Context
The spec's asset pipeline (Blender sources, GLB and KTX2 runtime files, spec 20) is not set up yet. The game still needs a character, vehicles and props to run.

## Decision
Character, vehicles and props are procedural low-poly meshes built in code until the Blender pipeline exists. The KTX2 and GLB compression pipeline is deferred.

## Consequences
- Placeholders must be labelled as placeholders in the asset status (`asset_status` in the registry), so they are never mistaken for verified reconstruction (spec 8.2).
- Replacing a procedural asset later needs the same stable asset ID, so references do not change.
- Runtime size is small now; revisit memory budgets (spec 19.4) when real assets arrive.
