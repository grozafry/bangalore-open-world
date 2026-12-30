# Pixel pipeline and material conventions

## Post pipeline (src/renderer)
1. Scene renders into a low-res target (screen size / `quality.pixelScale`), HDR half-float colour + depth texture.
2. One full-screen pass (`postShader.ts`), in this order: depth outline (1 px, far side of a depth step; flat ground never triggers it because it compares 1/z second differences) -> fog by radial distance toward the horizon colour (plus a hard fade at `drawDistance`, sky is never fogged) -> cheap glow from texels brighter than 0.85 -> grade (exposure, tint, saturation) -> tone map -> sRGB -> contrast/vignette -> per-channel palette quantize with 4x4 Bayer dither.
3. Dither and sampling use `texelFetch` on low-res texel coordinates, so the pattern is locked to the image and cannot swim; enlargement is nearest-neighbour.
4. Look is driven by `setGrade()` (exported from `src/renderer`), called by the environment each frame. Low quality: no outlines, no glow, no shadows.
5. Context loss: the renderer skips rendering and fires `renderer:contextlost` / `renderer:contextrestored` on `window`.

## Environment (src/environment)
Presets day / sunset / night, rain on/off, 3 s blend (`ctx.api.environment.setTime/setRain`). Sets `sharedUniforms.uNight` (sunset 0.35, night 1, dark rain >= 0.25), `uRain` (0..1), `uSunDir` (direction toward the sun, or the moon at night). Audio: key M mutes (localStorage `muted`).

## Rules for materials
- Use `MeshLambertMaterial` / `MeshStandardMaterial` (roughness >= 0.7) so the hemisphere, sun and lamp lights apply. Never set `scene.fog`; fog is in the post pass.
- Flat, broad colours from a small palette per building/prop. No fine textures or noise maps (they shimmer at 3-4 px per pixel). If you need a texture: tiny (<= 64 px), `NearestFilter`, mipmaps on.
- Night: do not rely on lights for signs, windows, lamp heads. Make them emissive and scale by `sharedUniforms.uNight`, e.g. `emissiveIntensity = uNight * 2.5`. Values above 1.0 bloom through the glow pass. Lit windows: switch on per window by `hash(seed) < uNight`.
- Wet look: darken albedo by `mix(1, 0.7, uRain)` and lower roughness / add a specular band on roads and footpaths by `uRain`. Do not use real reflections.
- Sign colours: keep brand colours saturated and mid-bright; the palette has 22-26 levels per channel, so they survive.
- Shadows only appear when `ctx.quality.shadows`; set `castShadow` on buildings, vehicles, trees and `receiveShadow` on ground. The shadow box is 90 m around the player.
- Thin geometry (wires, poles under ~0.2 m) shimmers at low res; widen it or draw it as a thin box at least 0.25 m.
- Do not add lights. Street lamp light comes from a pool of 8 point lights moved to the nearest `world.lampPositions()` (treated as lamp-head positions; points with y < 1 are lifted to 6 m).
