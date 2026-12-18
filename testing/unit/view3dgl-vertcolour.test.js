// Per-vertex colours on a face reach the GL vertex data (Rendered light smooth shading).   node testing/unit/view3dgl-vertcolour.test.js
const assert = require('assert');
const V3DGL = require('../../frontend/js/view3d-gl.js');
const sp = [[0, 0], [1, 0], [1, 1], [0, 1]].map(p => { const a = [p[0], p[1], 0]; a.z = 0; return a; });
const pts = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]];
const tris = [[0, 1, 2], [0, 2, 3]];
const flat = V3DGL.faceVerts([{ sp, pts, tris, rgba: [0.5, 0.5, 0.5, 1], lit: false }], 100, 100);
assert.strictEqual(flat.count, 6);
const colAt = (d, v) => Array.from(d.slice(v * 16 + 9, v * 16 + 13));
assert.deepStrictEqual(colAt(flat.data, 0), [0.5, 0.5, 0.5, 1]);
const vc = [[1, 0, 0, 1], [0, 1, 0, 1], [0, 0, 1, 1], [1, 1, 0, 1]];
const sm = V3DGL.faceVerts([{ sp, pts, tris, rgba: [0.5, 0.5, 0.5, 1], vc, lit: false }], 100, 100);
// triangle vertices follow the tris index list: 0,1,2 then 0,2,3
[0, 1, 2, 0, 2, 3].forEach((idx, v) => assert.deepStrictEqual(colAt(sm.data, v), vc[idx], 'vertex ' + v));
console.log('2 passed');
