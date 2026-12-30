# ADR 0003: World cell size 128 m

Status: Accepted

## Context
The world is streamed in square cells (spec 19.1). Cells must be small enough to load and unload smoothly, and large enough that the number of files and draw calls stays manageable.

## Decision
Use square world cells of 128 m by 128 m, indexed on the local metre grid from ADR 0002.

## Consequences
- A 4 km extent is about 32 by 32 cells, a manageable manifest size.
- Every building, road and storefront record is assigned to exactly one cell. Records that cross a cell edge are split or assigned by centre point (the cell builder decides; record it there).
- Changing the cell size later requires regenerating `data/generated/world`.
