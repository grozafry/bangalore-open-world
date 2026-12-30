# ADR 0004: Single Vite app layout

Status: Accepted

## Context
Spec 6.3 asks for a monorepo with `apps/` and `packages/`. We have one runtime app and no second consumer yet, so package boundaries would cost setup time without a benefit today.

## Decision
Use one Vite app. Put code in `src/<module>` folders that mirror the spec packages: core, world, renderer, environment, player, vehicles, traffic, pedestrians, interiors.

## Consequences
- Faster to build and change; one `package.json`, one `tsconfig.json`.
- Module boundaries are by folder convention only. Keep imports one-way (modules depend on `core`, not on each other's internals).
- Split a module into its own package when a second app or a tool needs it (new ADR at that point).
