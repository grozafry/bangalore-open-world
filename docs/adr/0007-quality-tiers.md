# ADR 0007: Quality tiers

Status: Accepted

## Context
Spec 19.5 requires low, balanced and high tiers chosen at startup, with manual override. Mobile devices need a lighter default.

## Decision

| Setting | Low | Medium | High |
|---|---|---|---|
| Pixel scale | 4 | 3 | 3 |
| Draw distance | 220 m | 320 m | 450 m |
| Traffic vehicles | 18 | 36 | 60 |
| Pedestrians | 24 | 48 | 80 |
| Shadows | off | off | on |

Mobile defaults to low. Users can override the tier.

## Consequences
- Tier only changes detail, never removes landmark geometry or business identity (spec 19.5).
- "Medium" is a tier name added here; spec 19.5 names it "balanced" (rename in code and docs together if the product owner prefers).
- Values are starting budgets; confirm with profiling on the devices in `docs/performance/benchmark-devices.md`.
