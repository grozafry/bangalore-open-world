// Which downloaded model plays which tree / bush, and how to read it. Sources: <srcDir>/<src>/model.glb + source.json
// (see docs/legal/provenance.md). Matching is on "<node path>|<material name>" of each mesh primitive.
//
//   file      output .glb (data/generated/trees/<file>.glb); every variant of one source shares its atlas
//   variants  game models cut from the source:
//     id        model id used by the game (src/world/vegetation.ts)
//     filter    keep only primitives whose path matches (splits the bush pack into single bushes)
//     height    real height in metres (uniform scale), or
//     warp      rain tree from the tall scanned tree: trunk radius and height (m); its crown scaled by crownScale, used three
//               times, tilted outward by tilt (radians) and set spread (m) out from the trunk top; no leaves below clear (m:
//               buses pass under)
//     budget    triangles [near, far]
//     cards     leaf / frond primitives made of separate cards: thinned rather than simplified
//     leaves    of those, the ones whose kept cards are enlarged to keep the canopy closed (default: all)
//   barkTex   tiled bark texture kept as its own image (near model); false: bark drawn in its mean colour
//   barkPhoto bark drawn instead with a tiling photo (file in the source folder), projected from the model's position
//             (the source's own bark is a baked sheet that blurs and blotches in the atlas); parts: which primitives,
//             tint: colour it is multiplied by
//   cutoff    alpha cutoff used instead of the source's (blended materials: 0.5); the atlas maps it to 0.5
//   mask      primitives whose texture is a cut-out although the source marks the material opaque

export const TREES = [
  {
    // modelled leaves (not a scan), so thinning keeps whole leaves: gulmohar / neem / ashoka (scaled and tinted per kind)
    file: 'broadleaf', src: 'mango_tree', atlas: 1024, barkTex: true, mask: /\/leaves\//, drop: /Material\.004/, // 004: the fruit
    barkPhoto: { file: 'bark_photo.jpg', parts: /Material\.002/, tint: [0.62, 0.58, 0.55, 1] }, // Poly Haven tree_bark_03 (CC0)
    variants: [
      { id: 'broadleaf', height: 12, budget: [60000, 4000], cards: /\/leaves\// },
      // Samanea saman: short thick trunk, very wide flat umbrella (reshaped from the mango tree)
      { id: 'rain', warp: { trunkR: 0.55, trunkH: 4.6, crownScale: 2.0, tilt: 0.6, spread: 2.6, clear: 4.8 }, budget: [60000, 5000], cards: /\/leaves\// },
    ],
  },
  {
    file: 'banyan', src: 'banyan_microcarpa', atlas: 1024,
    variants: [{ id: 'banyan', height: 16, budget: [30000, 4500], cards: /Leaves|Branches|Vines/, leaves: /Leaves/ }],
  },
  {
    file: 'palm', src: 'coconut_palm', atlas: 1024, barkTex: true,
    variants: [{ id: 'palm', height: 11, budget: [8000, 2000], cards: /Tree_2_Tree_2Mat/ }],
  },
  {
    file: 'bushes', src: 'bush_pack', atlas: 1024, barkTex: false, cutoff: 0.4, drop: /Billboard|Ground|Man ref/,
    variants: [
      { id: 'bush_big_a', filter: /Bush_big_002\/Bush_big_002_LOD0\//, far: /Bush_big_002\/Bush_big_002_LOD2\//, budget: [3000, 400] },
      { id: 'bush_big_b', filter: /Bush_big_004\/Bush_big_004_LOD0\//, far: /Bush_big_004\/Bush_big_004_LOD2\//, budget: [3000, 400] },
      { id: 'bush_mid_a', filter: /Bush_medium_003\/Bush_medium_003_LOD0\//, far: /Bush_medium_003\/Bush_medium_003_LOD2\//, budget: [3000, 400] },
      { id: 'bush_mid_b', filter: /Bush_medium_005\/Bush_medium_005_LOD0\//, far: /Bush_medium_005\/Bush_medium_005_LOD2\//, budget: [3000, 400] },
      { id: 'bush_small_a', filter: /Bush_small_002\/Bush_small_002_LOD0\//, far: /Bush_small_002\/Bush_small_002_LOD2\//, budget: [3000, 400] },
      { id: 'bush_small_b', filter: /Bush_small_005\/Bush_small_005_LOD0\//, far: /Bush_small_005\/Bush_small_005_LOD2\//, budget: [3000, 400] },
    ],
  },
];
