# Benchmark devices

Template per spec 26 (Phase 0). Targets are from spec 19.2 and must be measured on these devices, not developer desktops alone. Owners and dates are TBD.

| ID | Role | Device | OS / browser | GPU | RAM | Owner | Status |
|---|---|---|---|---|---|---|---|
| D1 | Desktop balanced | TBD | TBD | TBD | TBD | TBD | Not sourced |
| D2 | Desktop low-end | TBD | TBD | TBD | TBD | TBD | Not sourced |
| M1 | Modern mobile | TBD | TBD | TBD | TBD | TBD | Not sourced |
| M2 | Modern mobile (lower end) | TBD | TBD | TBD | TBD | TBD | Not sourced |

## Targets to measure

Desktop balanced (D1, D2):
- 60 FPS target, 45 FPS minimum under normal movement.
- About 1.5 million visible triangles or fewer.
- Draw calls ideally under 700; review threshold 1,000.
- 25 to 40 active traffic vehicles; 30 to 60 active pedestrians.

Modern mobile (M1, M2):
- 30 FPS stable target.
- About 400k to 600k visible triangles.
- Draw calls ideally under 300 to 400.
- 12 to 20 active traffic vehicles; 10 to 25 active pedestrians.

These are starting budgets and must be revised with profiling evidence.
