import { uvTex, worldTex } from './materials';
import { DETAIL } from './textures';
import { MeshBuilder, rgb, type P3, type RGB, type Template } from './util';

export interface PropTemplates {
  lamp: Template;
  laneLamp: Template;
  pole: Template;
  poleTransformer: Template;
  busStop: Template;
  bin: Template;
  bollard: Template;
  signPost: Template;
  roadSigns: Template[];
  manhole: Template;
  drain: Template;
}

export const LAMP_HEAD_Y = 7.1;
export const POLE_TOP_Y = 7.6;
export const POLE_LOW_Y = 6.7;
export const LANE_LAMP_Y = 5.85;

const W: RGB = [1, 1, 1];

export const propsBuilder = () => new MeshBuilder({ prop: true, uv: true });

/** Textured flat face: centre c, facing (fx,fz) horizontally, w x h, uv-mapped detail tile. */
export function face(mb: MeshBuilder, c: P3, fx: number, fz: number, w: number, h: number, tile: number, col: RGB = W) {
  const rx = fz, rz = -fx; // right = up x facing
  const hw = w / 2, hh = h / 2;
  const prev = mb.curProp;
  mb.curProp = [prev[0], prev[1], uvTex(tile)];
  mb.quad(
    [c[0] - rx * hw, c[1] - hh, c[2] - rz * hw], [c[0] + rx * hw, c[1] - hh, c[2] + rz * hw],
    [c[0] + rx * hw, c[1] + hh, c[2] + rz * hw], [c[0] - rx * hw, c[1] + hh, c[2] - rz * hw],
    col, [[0, 0], [1, 0], [1, 1], [0, 1]]
  );
  mb.curProp = prev;
}

/** Flat textured square lying on the ground (normal up). */
function decal(mb: MeshBuilder, y: number, w: number, d: number, tile: number) {
  mb.curProp = [0, 0, uvTex(tile)];
  mb.quad([-w / 2, y, d / 2], [w / 2, y, d / 2], [w / 2, y, -d / 2], [-w / 2, y, -d / 2], W, [[0, 0], [1, 0], [1, 1], [0, 1]]);
  mb.curProp = [0, 0, 0];
}

function withTex<T>(mb: MeshBuilder, code: number, f: () => T): T {
  const prev = mb.curProp;
  mb.curProp = [prev[0], prev[1], code];
  const r = f();
  mb.curProp = prev;
  return r;
}

export function createPropTemplates(): PropTemplates {
  const paint = worldTex(DETAIL.paint), galv = worldTex(DETAIL.galv), conc = worldTex(DETAIL.concrete), box = worldTex(DETAIL.metalBox);
  const dark = rgb(0x2e2e31);

  // Street lamp: tapered octagonal pole on a concrete plinth, swept arm, LED head with a glowing lens.
  const lamp = (() => {
    const mb = propsBuilder();
    withTex(mb, conc, () => mb.box(0, 0, 0, 0.55, 0.45, 0.55, W));
    withTex(mb, paint, () => {
      mb.prism(0, 0.45, 0, 0.13, 0.075, 6.65, 8, W, W, false);
      mb.prism(0, 6.6, 0, 0.07, 0.05, 0.55, 6, W, W, false, [0.5, 0]);
    });
    withTex(mb, paint, () => mb.box(0.85, 7.05, 0, 0.75, 0.07, 0.07, W));
    withTex(mb, galv, () => mb.box(1.5, 6.98, 0, 0.8, 0.16, 0.36, rgb(0x6a6e73), 0, rgb(0x8a8e93)));
    mb.curProp = [0, 1, uvTex(DETAIL.lens)];
    mb.quadF([1.14, 6.975, -0.15], [1.86, 6.975, -0.15], [1.86, 6.975, 0.15], [1.14, 6.975, 0.15], W, 0, -1, 0);
    mb.curProp = [0, 0, 0];
    return mb.toTemplate();
  })();

  // Lane lamp: short galvanised bracket clamped to an electricity pole, small LED head with a glowing lens (+x faces the road).
  const laneLamp = (() => {
    const mb = propsBuilder();
    withTex(mb, galv, () => {
      mb.box(0.12, 5.6, 0, 0.1, 0.42, 0.2, W); // clamp
      mb.box(0.6, 5.92, 0, 0.95, 0.05, 0.05, W);
      mb.box(0.4, 5.78, 0, 0.5, 0.04, 0.04, W, 0, W); // strut
      mb.box(1.18, 5.86, 0, 0.5, 0.11, 0.24, rgb(0x6a6e73), 0, rgb(0x8a8e93));
    });
    mb.curProp = [0, 1, uvTex(DETAIL.lens)];
    mb.quadF([0.97, 5.855, -0.1], [1.39, 5.855, -0.1], [1.39, 5.855, 0.1], [0.97, 5.855, 0.1], W, 0, -1, 0);
    mb.curProp = [0, 0, 0];
    return mb.toTemplate();
  })();

  // Electricity pole: concrete PSC pole, galvanised crossarms, porcelain insulators; optional transformer.
  const poleBase = (transformer: boolean) => {
    const mb = propsBuilder();
    withTex(mb, conc, () => mb.prism(0, 0, 0, 0.16, 0.09, 8.0, 4, W, W, true));
    withTex(mb, galv, () => {
      mb.box(0, 7.42, 0, 0.09, 0.1, 1.6, W);
      mb.box(0, 6.62, 0, 0.09, 0.09, 1.0, W);
      mb.prism(0, 6.0, 0, 0.07, 0.07, 1.4, 5, W, W, false, [0, 0.55]); // stay brace
    });
    const porcelain = rgb(0xe9e4d6), brown = rgb(0x8a5a3a);
    for (const z of [-0.7, 0, 0.7]) mb.prism(0, 7.52, z, 0.05, 0.04, 0.12, 6, z === 0 ? brown : porcelain, porcelain, true);
    for (const z of [-0.4, 0.4]) mb.prism(0, 6.71, z, 0.045, 0.035, 0.1, 6, porcelain, porcelain, true);
    if (transformer) {
      withTex(mb, galv, () => {
        mb.box(0.55, 4.6, 0, 0.9, 0.08, 1.3, W);
        mb.box(0.55, 3.6, 0.55, 0.06, 1.0, 0.06, W);
        mb.box(0.55, 3.6, -0.55, 0.06, 1.0, 0.06, W);
      });
      withTex(mb, box, () => {
        mb.prism(0.55, 4.68, 0, 0.36, 0.36, 1.0, 10, rgb(0x8c9a92), rgb(0xa5b0a8), true);
        mb.box(0.55, 5.68, 0, 0.5, 0.1, 0.5, rgb(0x7a8580));
      });
      for (const z of [-0.18, 0, 0.18]) mb.prism(0.55, 5.78, z, 0.04, 0.03, 0.28, 6, rgb(0x7a4a2a), rgb(0xd9d3c4), true);
    } else {
      withTex(mb, box, () => mb.box(0.18, 3.2, 0.1, 0.32, 0.55, 0.22, rgb(0x9aa6ac))); // junction box
      mb.box(0.12, 3.75, 0.1, 0.04, 2.6, 0.04, dark); // service cable down the pole
    }
    return mb.toTemplate();
  };

  // Bus shelter: galvanised frame, sloped roof, perforated back panel, steel bench, stop board.
  const busStop = (() => {
    const mb = propsBuilder();
    withTex(mb, galv, () => {
      mb.quadF([-1.8, 2.65, -0.95], [1.8, 2.65, -0.95], [1.8, 2.5, 0.95], [-1.8, 2.5, 0.95], rgb(0xbfc4c8), 0, 1, 0.1);
      mb.quadF([-1.8, 2.6, -0.95], [1.8, 2.6, -0.95], [1.8, 2.45, 0.95], [-1.8, 2.45, 0.95], rgb(0x8a8e92), 0, -1, -0.1);
      mb.box(0, 2.45, 0.95, 3.6, 0.08, 0.05, W);
    });
    withTex(mb, paint, () => {
      for (const x of [-1.6, 1.6]) for (const z of [0.7, -0.7]) mb.box(x, 0, z, 0.08, z > 0 ? 2.47 : 2.6, 0.08, W);
      mb.box(0, 0.42, -0.25, 2.8, 0.06, 0.4, W);
      for (const x of [-1.2, 0, 1.2]) mb.box(x, 0, -0.25, 0.06, 0.42, 0.3, W);
    });
    face(mb, [0, 1.35, -0.72], 0, 1, 3.1, 1.9, DETAIL.shelter);
    face(mb, [0, 1.35, -0.74], 0, -1, 3.1, 1.9, DETAIL.galv);
    withTex(mb, galv, () => mb.prism(2.1, 0, 0.75, 0.04, 0.04, 2.9, 6, W, W, true));
    face(mb, [2.1, 2.55, 0.79], 0, 1, 0.55, 0.55, DETAIL.shelter);
    return mb.toTemplate();
  })();

  const bin = (() => {
    const mb = propsBuilder();
    withTex(mb, paint, () => {
      mb.prism(0, 0, 0, 0.27, 0.24, 0.85, 10, rgb(0x5fae72), rgb(0x6fbe82), false);
      mb.prism(0, 0.85, 0, 0.3, 0.27, 0.1, 10, rgb(0x3a4a40), rgb(0x4a5a50), true);
    });
    mb.box(0, 0.25, 0, 0.62, 0.05, 0.05, dark);
    return mb.toTemplate();
  })();

  const bollard = (() => {
    // black powder-coated steel post (as on 100 Feet Road footpaths), 0.9 m, thin reflective band near the top
    const mb = propsBuilder();
    const black = rgb(0x1b1b1d);
    mb.prism(0, 0, 0, 0.085, 0.085, 0.82, 10, black, black, false);
    mb.prism(0, 0.82, 0, 0.085, 0.06, 0.06, 10, black, black, true);
    mb.prism(0, 0.66, 0, 0.087, 0.087, 0.035, 10, rgb(0xb8bcc0), rgb(0xb8bcc0), false);
    return mb.toTemplate();
  })();

  const signPost = (() => {
    const mb = propsBuilder();
    withTex(mb, galv, () => {
      for (const x of [-1.0, 1.0]) mb.prism(x, 0, 0, 0.05, 0.045, 2.65, 6, W, W, true);
    });
    return mb.toTemplate();
  })();

  // Traffic signs on a galvanised post; face toward +z.
  const roadSign = (tile: number) => {
    const mb = propsBuilder();
    withTex(mb, galv, () => mb.prism(0, 0, 0, 0.04, 0.04, 2.9, 6, W, W, true));
    withTex(mb, galv, () => mb.box(0, 2.15, -0.02, 0.62, 0.62, 0.03, W));
    face(mb, [0, 2.46, 0.0], 0, 1, 0.6, 0.6, tile);
    face(mb, [0, 2.46, -0.035], 0, -1, 0.6, 0.6, DETAIL.galv);
    return mb.toTemplate();
  };

  const manhole = (() => {
    const mb = propsBuilder();
    decal(mb, 0.008, 0.95, 0.95, DETAIL.manhole);
    return mb.toTemplate();
  })();

  // Storm-drain inlet set into the footpath edge (grating on top, opening in the kerb face toward +z).
  const drain = (() => {
    const mb = propsBuilder();
    decal(mb, 0.006, 0.9, 0.45, DETAIL.drain);
    face(mb, [0, -0.05, 0.245], 0, 1, 0.8, 0.07, DETAIL.drain, rgb(0x303030));
    return mb.toTemplate();
  })();

  return {
    lamp, laneLamp, pole: poleBase(false), poleTransformer: poleBase(true), busStop, bin, bollard, signPost,
    roadSigns: [roadSign(DETAIL.signNoParking), roadSign(DETAIL.signSpeed), roadSign(DETAIL.signCrossing)],
    manhole, drain,
  };
}

/**
 * Append sagging cable segments (line pairs) between two points. Sag is a downward parabola.
 */
export function addCable(out: number[], ax: number, ay: number, az: number, bx: number, by: number, bz: number, sag: number, steps = 8): void {
  let px = ax, py = ay, pz = az;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const x = ax + (bx - ax) * t, z = az + (bz - az) * t;
    const y = ay + (by - ay) * t - sag * 4 * t * (1 - t);
    out.push(px, py, pz, x, y, z);
    px = x; py = y; pz = z;
  }
}
