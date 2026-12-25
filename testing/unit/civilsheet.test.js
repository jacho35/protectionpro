// The electrical strip read from what is drawn (frontend/js/civil-sheet.js).   node testing/unit/civilsheet.test.js
const assert = require('assert'), C = require('../../frontend/js/civil-sheet.js'), M = require('../../frontend/js/plan-crossmove.js');
let n = 0; const ok = (t, f) => { f(); n++; console.log('ok', t); };
const st = M.street('m', [[0, 0], [100, 0]]), S = [{ id: 'm', st, w: 12 }], sq = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], E = [sq(0, 6, 50, 30), sq(50, 5, 100, 30), sq(0, -30, 100, -6)];
ok('the boundary: the erf edge, a step in it, half the reserve where there is no erf', () => { const v = [1, -1].find(k => C.boundary(st, 12, E, 75, k) === 5); assert(v); assert.strictEqual(C.boundary(st, 12, E, 25, v), 6); assert.strictEqual(C.boundary(st, 12, [], 25, v), 6); });
ok('width = the furthest trench edge from the boundary; crossings and erf entries do not count', () => {
  const r = C.strips(S, E, [{ pts: [[5, 5.65], [45, 5.65]], half: 0.25 }, { pts: [[5, 4.95], [45, 4.95]], half: 0.15 }, { pts: [[20, 5.65], [20, -5.65]], half: 0.25 }, { pts: [[30, 4.95], [30, 9]], half: 0.15 }], [{ p: [25, 4.8], half: 0.6, kind: 'manhole' }]);
  assert.strictEqual(r.length, 1); assert.strictEqual(r[0].width, 1.2); assert.strictEqual(r[0].at.manhole, 1.8); assert.strictEqual(r[0].bands.length, 1); assert(Math.abs(r[0].len - 40) <= 1);
});
ok('two sides are two strips; a gap over 6 m is two bands; a short stub is none', () => {
  const r = C.strips(S, E, [{ pts: [[5, 5.65], [20, 5.65]], half: 0.25 }, { pts: [[35, 5.65], [45, 5.65]], half: 0.25 }, { pts: [[60, -5.65], [90, -5.65]], half: 0.25 }], []); assert.strictEqual(r.length, 2); assert.deepStrictEqual(r.map(q => q.bands.length).sort(), [1, 2]);
  assert.strictEqual(C.strips(S, E, [{ pts: [[5, 5.65], [6.5, 5.65]], half: 0.25 }], []).length, 0);
});
ok('a cable further out on one stretch sets the width, and the band is wider there only', () => { const r = C.strips(S, E, [{ pts: [[5, 5.65], [45, 5.65]], half: 0.25 }, { pts: [[30, 4], [45, 4]], half: 0.3 }], [])[0]; assert.strictEqual(r.width, 2.3); assert(r.usual <= r.width); const z = C.strips([{ id: 'l', st: M.street('l', [[0, 0], [300, 0]]), w: 12 }], [], [{ pts: [[5, 5.65], [290, 5.65]], half: 0.25 }, { pts: [[100, 4], [105, 4]], half: 0.3 }], [])[0]; assert.deepStrictEqual([z.usual, z.width], [0.6, 2.3]); assert(z.widest >= 96 && z.widest <= 108); const ys = r.bands[0].pts.filter(p => p[0] < 20).map(p => p[1]); assert(Math.min(...ys) > 5.3); });
ok('a run that turns inside a junction does not widen the strip', () => { const s2 = M.street('n', [[60, 0], [60, 80]]), T = [S[0], { id: 'n', st: s2, w: 10 }], r = C.strips(T, [], [{ pts: [[5, 5.65], [50, 5.65]], half: 0.25 }, { pts: [[56, 1.5], [64, 1.5]], half: 0.25 }], []); assert.strictEqual(r.length, 1); assert.strictEqual(r[0].width, 0.6); });
console.log(n + ' tests passed');
