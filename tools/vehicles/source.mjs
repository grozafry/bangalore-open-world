// Reads a downloaded vehicle .glb into flat "parts": one per mesh primitive, positions / normals baked to world space.
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { decodeImage } from './image.mjs';

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);

function nodePath(n, root) {
  const names = [];
  for (let p = n; p && p !== root; p = p.getParentNode()) names.unshift(p.getName());
  return names.join('/');
}

/**
 * @returns {{ parts: object[], textures: Map<string, { bytes: Uint8Array, mime: string, decode(): object }> }}
 * part: { path, name, mat: { name, color: number[4], alpha, cutoff, tex?: string }, pos, nrm, uv?, vcol?, idx }
 */
export async function loadParts(file) {
  const doc = await io.read(file);
  const root = doc.getRoot();
  const scene = root.getDefaultScene() ?? root.listScenes()[0];
  const textures = new Map();
  const texKey = (t) => {
    if (!t) return undefined;
    const key = 't' + root.listTextures().indexOf(t);
    if (!textures.has(key)) {
      let img;
      textures.set(key, { bytes: t.getImage(), mime: t.getMimeType(), decode: () => (img ??= decodeImage(t.getImage(), t.getMimeType())) });
    }
    return key;
  };
  const parts = [];
  const walk = (n) => {
    const mesh = n.getMesh();
    if (mesh) {
      const m = n.getWorldMatrix();
      const det = m[0] * (m[5] * m[10] - m[6] * m[9]) - m[4] * (m[1] * m[10] - m[2] * m[9]) + m[8] * (m[1] * m[6] - m[2] * m[5]);
      for (const prim of mesh.listPrimitives()) {
        if (prim.getMode() !== 4) continue;
        const pa = prim.getAttribute('POSITION');
        const count = pa.getCount();
        const pos = new Float32Array(count * 3), nrm = new Float32Array(count * 3);
        const na = prim.getAttribute('NORMAL'), ua = prim.getAttribute('TEXCOORD_0'), ca = prim.getAttribute('COLOR_0');
        const uv = ua ? new Float32Array(count * 2) : undefined;
        const vcol = ca ? new Float32Array(count * 3) : undefined;
        const v = [0, 0, 0, 0];
        for (let i = 0; i < count; i++) {
          pa.getElement(i, v);
          pos[i * 3] = m[0] * v[0] + m[4] * v[1] + m[8] * v[2] + m[12];
          pos[i * 3 + 1] = m[1] * v[0] + m[5] * v[1] + m[9] * v[2] + m[13];
          pos[i * 3 + 2] = m[2] * v[0] + m[6] * v[1] + m[10] * v[2] + m[14];
          if (na) {
            na.getElement(i, v);
            // normal matrix ~ rotation part (uniform / mirrored scales in these files); renormalised later
            const nx = m[0] * v[0] + m[4] * v[1] + m[8] * v[2], ny = m[1] * v[0] + m[5] * v[1] + m[9] * v[2], nz = m[2] * v[0] + m[6] * v[1] + m[10] * v[2];
            const l = Math.hypot(nx, ny, nz) || 1;
            nrm[i * 3] = nx / l; nrm[i * 3 + 1] = ny / l; nrm[i * 3 + 2] = nz / l;
          }
          if (ua) { ua.getElement(i, v); uv[i * 2] = v[0]; uv[i * 2 + 1] = v[1]; }
          if (ca) { ca.getElement(i, v); vcol[i * 3] = v[0]; vcol[i * 3 + 1] = v[1]; vcol[i * 3 + 2] = v[2]; }
        }
        const ia = prim.getIndices();
        let idx;
        if (ia) idx = Uint32Array.from(ia.getArray());
        else idx = Uint32Array.from({ length: count }, (_, i) => i);
        if (det < 0) for (let t = 0; t < idx.length; t += 3) { const s = idx[t + 1]; idx[t + 1] = idx[t + 2]; idx[t + 2] = s; }
        const mat = prim.getMaterial();
        const sg = mat?.getExtension('KHR_materials_pbrSpecularGlossiness');
        const color = sg ? sg.getDiffuseFactor() : mat ? mat.getBaseColorFactor() : [1, 1, 1, 1];
        const tex = sg ? sg.getDiffuseTexture() : mat?.getBaseColorTexture();
        parts.push({
          path: nodePath(n, null), name: n.getName(),
          mat: { name: mat?.getName() ?? '', color: [...color], alpha: mat?.getAlphaMode() ?? 'OPAQUE', cutoff: mat?.getAlphaCutoff() ?? 0.5, tex: texKey(tex) },
          pos, nrm, uv, vcol, idx, hasNormals: !!na,
        });
      }
    }
    for (const c of n.listChildren()) walk(c);
  };
  for (const n of scene.listChildren()) walk(n);
  return { parts, textures };
}

/** Bounding box of a set of parts (world space). */
export function boundsOf(parts) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const p of parts) for (let i = 0; i < p.pos.length; i += 3) for (let k = 0; k < 3; k++) {
    const v = p.pos[i + k];
    if (v < min[k]) min[k] = v;
    if (v > max[k]) max[k] = v;
  }
  return { min, max };
}
