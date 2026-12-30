// Two-wheeler riders' helmet: Sketchfab "motorcycle helmet classic" (CC BY 4.0) -> data/generated/characters/helmet.glb.
//
//   node tools/characters/helmet.mjs [srcDir]
//
// srcDir holds model.glb + source.json (default: the session scratchpad download folder). Drops the loose chin straps,
// bakes the node tree, puts the shell's centre at the origin, faces the opening to -Z, scales the shell to 0.27 m wide and
// shrinks the textures to 512 px. The credit goes to helmet.json beside it.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { prune, textureCompress } from '@gltf-transform/functions';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SRC = process.argv[2] ?? '/private/tmp/claude-501/s/812337031481/scratchpad/helmet/src';
const OUT = path.join(REPO, 'data/generated/characters');
const WIDTH = 0.27;

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const doc = await io.read(path.join(SRC, 'model.glb'));
const node = doc.getRoot().listNodes().find((n) => n.getMesh());
const prim = node.getMesh().listPrimitives()[0];
const M = node.getWorldMatrix();
const P = prim.getAttribute('POSITION'), N = prim.getAttribute('NORMAL'), I = prim.getIndices();
const n = P.getCount();
const pos = [], nrm = [];
for (let i = 0; i < n; i++) {
  const [x, y, z] = P.getElement(i, []), [a, b, c] = N.getElement(i, []);
  pos.push([M[0] * x + M[4] * y + M[8] * z + M[12], M[1] * x + M[5] * y + M[9] * z + M[13], M[2] * x + M[6] * y + M[10] * z + M[14]]);
  nrm.push([M[0] * a + M[4] * b + M[8] * c, M[1] * a + M[5] * b + M[9] * c, M[2] * a + M[6] * b + M[10] * c]);
}
// connected pieces; the chin straps and buckle hang below the rim at the front
const parent = Int32Array.from({ length: n }, (_, i) => i);
const root = (a) => (parent[a] === a ? a : (parent[a] = root(parent[a])));
for (let t = 0; t < I.getCount(); t += 3) { const a = root(I.getScalar(t)); parent[root(I.getScalar(t + 1))] = a; parent[root(I.getScalar(t + 2))] = a; }
const top = new Map(), front = new Map();
for (let i = 0; i < n; i++) { const r = root(i); top.set(r, Math.max(top.get(r) ?? -Infinity, pos[i][1])); front.set(r, Math.max(front.get(r) ?? -Infinity, pos[i][2])); }
const strap = (i) => top.get(root(i)) < -0.36 && front.get(root(i)) > 0.6;
// shell bounds without the straps
const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
for (let i = 0; i < n; i++) if (!strap(i)) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], pos[i][k]); hi[k] = Math.max(hi[k], pos[i][k]); }
const s = WIDTH / (hi[0] - lo[0]), cx = (lo[0] + hi[0]) / 2, cy = (lo[1] + hi[1]) / 2, cz = (lo[2] + hi[2]) / 2;
// opening +Z -> -Z: half turn about Y
const outP = new Float32Array(n * 3), outN = new Float32Array(n * 3);
for (let i = 0; i < n; i++) {
  outP.set([-(pos[i][0] - cx) * s, (pos[i][1] - cy) * s, -(pos[i][2] - cz) * s], i * 3);
  const [a, b, c] = nrm[i], l = Math.hypot(a, b, c) || 1;
  outN.set([-a / l, b / l, -c / l], i * 3);
}
const idx = [];
for (let t = 0; t < I.getCount(); t += 3) if (!strap(I.getScalar(t))) idx.push(I.getScalar(t), I.getScalar(t + 1), I.getScalar(t + 2));
P.setArray(outP); N.setArray(outN);
I.setArray(n > 65535 ? Uint32Array.from(idx) : Uint16Array.from(idx));
for (const nd of doc.getRoot().listNodes()) { nd.setMatrix([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]); }
await doc.transform(prune(), textureCompress({ encoder: sharp, resize: [512, 512], targetFormat: 'jpeg', quality: 85 }));
fs.writeFileSync(path.join(OUT, 'helmet.glb'), await io.writeBinary(doc));
const src = JSON.parse(fs.readFileSync(path.join(SRC, 'source.json'), 'utf8'));
fs.writeFileSync(path.join(OUT, 'helmet.json'), JSON.stringify({ title: src.name, author: src.author, authorUrl: src.authorUrl, url: src.url, licence: 'CC BY 4.0' }, null, 2) + '\n');
console.log(`helmet: ${idx.length / 3} tris (${I.getCount() / 3 - idx.length / 3} strap tris dropped), ${(hi[1] - lo[1]) * s} m tall, ${(fs.statSync(path.join(OUT, 'helmet.glb')).size / 1024) | 0} KB`);
