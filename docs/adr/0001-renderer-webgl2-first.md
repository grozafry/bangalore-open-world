# ADR 0001: WebGL 2 renderer first

Status: Accepted

## Context
Spec 6.1 names WebGPURenderer as the primary renderer. WebGPU is not available in every browser we target, and a custom pixel post-process pipeline is simpler to build and debug on WebGL 2, which every target supports.

## Decision
Ship `WebGLRenderer` with a custom pixel post-process pass first. Keep the renderer behind `src/renderer` so a WebGPU path can be added later without touching scene code. Revisit WebGPU after a benchmark is approved (see `docs/performance/benchmark-devices.md`).

## Consequences
- Works in all target browsers with one code path; WebGL fallback is the default, not a fallback.
- The spec's "WebGPU primary" goal is deferred. This is a deviation that needs product-owner sign-off before WebGPU work starts.
- The "Experimental WebGPU" quality tier (spec 19.5) is not offered until that revisit.
