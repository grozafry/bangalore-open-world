// Which downloaded model plays which vehicle, and how to read it. Sources: /private/tmp/.../vehicles/<src>/model.glb + source.json
// (see docs/legal/provenance.md). All matching below is on "<node path>|<material name>" of each mesh primitive.
//
//   type      game vehicle type (traffic / physics): hatch, sedan, suv, auto, bike, scooter, truck, bus
//   filter    keep only primitives whose path matches (splits the traffic pack into single vehicles)
//   yaw       degrees about +Y that turn the model to face -Z
//   length    real bumper-to-bumper length in metres (the model is scaled to it)
//   crop      scans: keep triangles whose centroid is inside this box (source units after yaw, before scaling)
//   wheels    primitives that are wheels (grouped per wheel by position); or wheelCut: cylinders (metres, after scaling)
//   paintHue  scans: baked colours of this hue are body paint (paintRef = their typical brightness)
//   lamps     lamp lenses added where the model has none as separate parts (see build.mjs lampQuads)
//   twoSided  panels modelled as single faces (drawn from both sides in game)
//   tyre      tyre colour where the model's tyres are coloured like the rims (outer ring of the wheel)
//   wheelR    tyre radii (metres, front then rear) where the scan is too rough to fit them
//   paint     body paint (recoloured per car), glass / head / tail / turn: lamp and glass parts
//   plates    number plates: drawn blank (white, or yellow for commercial)
//   drop      left out (logos that are separate meshes, display stands, riders baked into the model)
//   paintZones textured models: mid-grey body panels inside these boxes ({ y, z } metre ranges) are paint (paintRef = their grey)
//   zones     untextured one-material models: colour by position ({ match, x: |x|, y, z } metres -> rgb or 'paint')
//   paintFlat paint drawn without its texture (the texture is dirt / damage)
//   colours   factory paint colours (only for models with a paint material)
//   seat      driver hip [x, y, z] metres override

const C = {
  white: [0.92, 0.92, 0.9], pearl: [0.86, 0.85, 0.8], silver: [0.68, 0.7, 0.72], grey: [0.36, 0.37, 0.39], red: [0.62, 0.06, 0.05],
  blue: [0.1, 0.22, 0.5], black: [0.06, 0.06, 0.07], brown: [0.4, 0.28, 0.16], green: [0.18, 0.3, 0.2],
};
const CAR_COLOURS = [C.white, C.white, C.silver, C.silver, C.red, C.grey, C.blue];

// GTA-style car kits (WagonR, Alto, 800, Dzire, Fortuner): wheel_* dummies, "primary" paint, named lamp textures.
const GTA = {
  wheels: /wheel_[a-z]{2}_dummy\//i,
  glass: /glass|windscreen|windshield/i,
  head: /front_light|front light|headlight|light_all-day|farol/i,
  tail: /rear_light|taillight|breaklight|brakelight|lanternas|revlight/i,
  turn: /indicator/i,
};
// Bus Simulator India traffic pack: per vehicle a Body, Light, Light_Break, Light_Rear, Light_Turn_L/R and Wheel_* nodes; faces +Z.
const PACK = {
  src: 'traffic_pack', yaw: 180,
  wheels: /Wheel/i, glass: /_Glass/i, head: /_Light\/|_Light_[^/|]*\|.*_Light$|light\/[^/]*\|/i, tail: /Light_Break|Light_Rear|light_break|light_rear/i, turn: /Turn_[LR]|turn_[LR]/i,
};

export const VEHICLES = [
  // ---- hatchbacks
  { id: 'wagonr', type: 'hatch', src: 'wagonr', length: 3.6, ...GTA, paint: /\|primary$/, plates: /boot_ok\.8|bump_front_ok_boot_ok\.8/, colours: [[0.61, 0.48, 0.28], ...CAR_COLOURS] },
  { id: 'alto_k10', type: 'hatch', src: 'alto_k10', length: 3.55, ...GTA, paint: /\|primary$/, colours: [[0.78, 0.13, 0.03], ...CAR_COLOURS] },
  { id: 'maruti_800', type: 'hatch', src: 'maruti_800', length: 3.34, ...GTA, paint: /\|primary\.001$/, drop: /Plane|platform|floor_plane|(^|\/)(logo_plas|frnt_logo|steer_logo)\//i, colours: [C.white, C.white, C.red, C.blue, C.silver, [0.18, 0.01, 0.01]] },
  { id: 'pack_hatch_1', type: 'hatch', ...PACK, filter: /IN_Hatchback_01\//, length: 3.1 },
  { id: 'pack_hatch_2', type: 'hatch', ...PACK, filter: /IN_Hatchback_02\//, length: 3.6 },
  { id: 'pack_hatch_3', type: 'hatch', ...PACK, filter: /IN_Hatchback_03\//, length: 3.8 },
  // ---- sedans
  { id: 'dzire', type: 'sedan', src: 'dzire', length: 3.99, ...GTA, budget: [45000, 4000, 1500], paint: /\|primary$|\|chassis\.4$/, paintFlat: true, permissive: true, colours: [[0.04, 0.06, 0.12], ...CAR_COLOURS] },
  { id: 'pack_sedan_1', type: 'sedan', ...PACK, filter: /IN_Hatchback_04\//, length: 4.0 },
  { id: 'pack_sedan_2', type: 'sedan', ...PACK, filter: /IN_Luxury_01\//, length: 4.4 },
  { id: 'pack_sedan_3', type: 'sedan', ...PACK, filter: /IN_Luxury_03\//, length: 4.6 },
  // ---- SUVs / MPVs
  { id: 'fortuner', type: 'suv', src: 'fortuner', length: 4.8, ...GTA, paint: /\|primary\.002$/, colours: [[0.22, 0.24, 0.24], C.white, C.white, C.silver, C.black, C.brown] },
  { id: 'innova', type: 'suv', src: 'innova', length: 4.58, wheels: /(^|\/)wheels(\.(?!02[34])\d+)?\/|(^|\/)Cylinder(\.00[678])?\/[^|]*\|(disc|Plastic\.001)$/, glass: /Windows|Windshield|mica|Material\.005/i, head: /LAMPU|light_inside/i, tail: /brakelight|reflector/i, paint: /\|pAINT$/, drop: /\|outline$/, plates: /\|whiteplate$/, colours: [C.white, C.white, C.silver, C.grey, C.black, [0.5, 0.42, 0.3]] },
  { id: 'scorpio', type: 'suv', src: 'scorpio', length: 4.46, yaw: -90, wheels: /Wheel_Models/, glass: /mirror_all_cars|mirror_low/i, head: /New_Material_5_d4|Mat_landstal_016/i, tail: /red_light|New_Material_3_d3/i, paint: /\|Body_d2$/, plates: /NumberPlate\//, colours: [C.white, C.white, C.silver, C.black, C.red, [0.25, 0.27, 0.27]] },
  { id: 'pack_suv_1', type: 'suv', ...PACK, filter: /IN_SUV_01\//, length: 4.65 },
  { id: 'pack_suv_2', type: 'suv', ...PACK, filter: /IN_SUV_02\//, length: 4.2 },
  { id: 'pack_suv_3', type: 'suv', ...PACK, filter: /IN_SUV_04\//, length: 4.0 },
  // ---- autos (Bengaluru green / yellow livery is in their textures)
  { id: 'auto_tuktuk', type: 'auto', src: 'auto_tuktuk', length: 2.65, wheelCut: 'auto', wheelR: [0.22, 0.22, 0.22], lamps: [{ kind: 'head', x: 0, y: 0.95, w: 0.16, h: 0.12, end: 'front' }, { kind: 'tail', x: 0.5, y: 0.55, w: 0.08, h: 0.08, end: 'rear' }] },
  { id: 'pack_auto', type: 'auto', ...PACK, filter: /IN_Rickshaw_02\//, length: 2.65 },
  // ---- two-wheelers (photogrammetry scans: ground cropped, wheels cut out)
  { id: 'pulsar', type: 'bike', src: 'pulsar', length: 2.0, yaw: 0, wheelCut: 'two', wheelR: [0.3, 0.3], glass: /\|glass$/, head: /\|luces$/ },
  { id: 'scooter_activa', type: 'scooter', src: 'scooter_activa', length: 1.83, yaw: 90, wheelCut: 'two', permissive: true, paintZones: [{ y: [0.3, 0.7], z: [0, 0.95] }, { y: [0.25, 1.0], z: [-0.95, -0.42] }, { y: [0.82, 1.05], z: [-0.6, -0.15] }], paintRef: 0.4, budget: [15000, 2000, 1500], lamps: [], colours: [C.black, C.white, C.white, C.grey, C.red, C.silver, C.blue, [0.45, 0.06, 0.08], [0.15, 0.3, 0.32]] },
  // ---- goods and buses
  { id: 'mini_truck', type: 'truck', src: 'mini_truck', length: 3.8, wheels: /tyre/i, glass: /wind ?shield(?! grill)/i, head: /\|Material\.131$/, tail: /vermelho/i, paint: /\|carroceria\.004$/, lamps: [{ kind: 'tail', x: 0.85, y: 0.6, w: 0.1, h: 0.2, end: 'rear' }],
    zones: [
      { match: /\|banco\.002$/, col: [0.13, 0.12, 0.11] }, // seats: black rexine
      { match: /\|baixo_do_banco\.002$/, col: [0.07, 0.07, 0.07] }, // grille
      { match: /\|Material\.11[012]$|\|grade_frente\.002$/, col: [0.12, 0.12, 0.12] }, // engine, brackets
      { match: /\|Material_2\.001$/, col: [0.95, 0.55, 0.12] }, // indicators: amber
    ],
    colours: [C.white, C.white, [0.15, 0.3, 0.6], C.red, C.silver] },
  { id: 'city_bus', type: 'bus', src: 'city_bus', length: 11.5, wheelComp: true, twoSided: true, tyre: [0.035, 0.035, 0.035], lamps: [{ kind: 'head', x: 0.95, y: 0.75, w: 0.3, h: 0.15, end: 'front' }, { kind: 'turn', x: 1.18, y: 0.75, w: 0.1, h: 0.1, end: 'front' }, { kind: 'tail', x: 1.05, y: 0.95, w: 0.12, h: 0.3, end: 'rear' }], glass: /Translucent_Glass|BLACK_GLASS/i, paint: /\|material$/, colours: [[0.91, 0.73, 0.45], [0.86, 0.86, 0.84], [0.25, 0.45, 0.75]] },
  { id: 'tata_bus', type: 'bus', src: 'tata_bus', length: 10.6, yaw: 90, wheelComp: true, lamps: [{ kind: 'head', x: 0.85, y: 0.85, w: 0.22, h: 0.18, end: 'front' }, { kind: 'tail', x: 1.0, y: 0.9, w: 0.12, h: 0.25, end: 'rear' }], paint: /\|Material$/, tyre: [0.035, 0.035, 0.035],
    zones: [
      { match: /\|Material_[23]$/, col: [0.42, 0.12, 0.09] }, // seats: maroon rexine
      { z: [-6, -5.05], y: [0, 0.75], col: [0.06, 0.06, 0.06] }, { z: [5.05, 6], y: [0, 0.75], col: [0.06, 0.06, 0.06] }, // bumpers
      { z: [-6, -5.1], y: [0.75, 1.25], x: [0, 0.8], col: [0.1, 0.1, 0.1] }, // grille
      { x: [0, 1.0], y: [0.45, 1.12], z: [-5, 5], col: [0.13, 0.13, 0.13] }, // floor
      { y: [0, 0.42], col: [0.1, 0.1, 0.1] }, // chassis and underbody
      { y: [2.45, 3], col: [0.86, 0.86, 0.83] }, // roof
      { y: [1.6, 2.45], col: [0.9, 0.88, 0.8] }, // window band: cream
      { col: 'paint' },
    ],
    colours: [[0.2, 0.38, 0.72], [0.2, 0.38, 0.72], [0.62, 0.12, 0.1], [0.12, 0.4, 0.3]] },
  { id: 'pack_bus', type: 'bus', ...PACK, filter: /IN_Bus_01\//, width: 2.55 },
];

/** Triangle budgets per type: near (LOD0), far (LOD1, wheels baked in), one wheel. */
export const BUDGET = {
  hatch: [26000, 3500, 1200], sedan: [28000, 3500, 1200], suv: [30000, 4000, 1200], auto: [14000, 1800, 500],
  bike: [15000, 1500, 1500], scooter: [15000, 1200, 1500], truck: [22000, 3000, 900], bus: [36000, 5000, 900],
};
