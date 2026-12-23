// Tests for frontend/js/line-terrain.js (ground profile from survey lines).
//   node testing/unit/lineterrain.test.js
const assert = require('assert');
const T = require('../../frontend/js/line-terrain.js');
let n = 0; const ok = (name, fn) => { fn(); n++; console.log('ok', name); };
const near = (a, b, t = 1e-6) => assert(Math.abs(a - b) <= t, `${a} is not ${b}`);
const on = new Set([0]);
const at = (p, d) => { const i = Math.max(1, p.findIndex(q => q[0] >= d)), a = p[i - 1], b = p[i]; return a[1] + (b[1] - a[1]) * (d - a[0]) / (b[0] - a[0]); };
// contours of the plane z = 100 + x/20 + y/50, 1 m apart, over 1000 x 400 m
const plane = { spots: [], lines: [] };
for (let z = 100; z <= 158; z++) { const x = (y) => (z - 100 - y / 50) * 20; plane.lines.push([0, [x(-50), -50, z, x(450), 450, z]]); }

ok('a sloping plane comes back exactly, also round a bend', () => {
  const route = [[30, 10], [500, 300], [900, 120]], r = T.cut(plane, route, on);
  const L1 = Math.hypot(470, 290), z = (p) => 100 + p[0] / 20 + p[1] / 50;
  near(r.length, L1 + Math.hypot(400, 180));
  for (const s of [0.1, 0.5, 0.9]) near(at(r.points, L1 * s), z([30 + 470 * s, 10 + 290 * s]), 0.06);
  assert.strictEqual(r.bends.length, 1); near(r.bends[0].d, L1, 0.01);
  near(r.bends[0].angle, (Math.atan2(290, 470) + Math.atan2(180, 400)) * 180 / Math.PI, 0.06);
  assert.deepStrictEqual(r.flats, []);
});
ok('a sloping 3D line gives the level at the crossing', () => {
  const r = T.cut({ spots: [], lines: [[0, [50, -10, 10, 50, 30, 20]], [0, [0, -5, 7, 0, 5, 7]], [0, [100, -5, 9, 100, 5, 9]]] }, [[0, 0], [100, 0]], on);
  assert.deepStrictEqual(r.points, [[0, 7], [50, 12.5], [100, 9]]); assert.strictEqual(r.estimated.length, 0);
});
ok('a hill between two equal contours is reported', () => {
  const v = (x, z) => [0, [x, -9, z, x, 9, z]], r = T.cut({ spots: [], lines: [v(0, 10), v(40, 11), v(90, 11), v(130, 10)] }, [[0, 0], [130, 0]], on);
  assert.deepStrictEqual(r.flats, [[40, 90]]); assert(/40 to 90 m/.test(T.notes(r)[0]) && /interval higher/.test(T.notes(r)[0]));
  const s = T.cut({ spots: [[0, 65, 1.5, 11.8]], lines: [v(0, 10), v(40, 11), v(90, 11), v(130, 10)] }, [[0, 0], [130, 0]], on);
  assert.deepStrictEqual(s.flats, []); near(at(s.points, 65), 11.8);
});
ok('ends between contours are estimated and reported', () => {
  const r = T.cut(plane, [[30, 0], [505, 0]], on);
  near(r.points[0][1], 101.5, 0.02); near(r.points[r.points.length - 1][1], 125.25, 0.02);
  assert.strictEqual(r.estimated.length, 2); assert(T.notes(r).some(t => /start is estimated/.test(t)));
});
ok('two levels at one place: the higher one, and a warning', () => {
  const r = T.cut({ spots: [], lines: [[0, [0, -1, 5, 0, 1, 5]], [0, [50, -1, 5, 50, 1, 5]], [0, [50, -1, 8, 50, 1, 8]], [0, [90, -1, 5, 90, 1, 5]]] }, [[0, 0], [90, 0]], on);
  assert.strictEqual(r.clash, 1); near(at(r.points, 50), 8);
});
ok('a long stretch without levels is reported', () => {
  const r = T.cut({ spots: [], lines: [[0, [0, -1, 5, 0, 1, 5]], [0, [300, -1, 9, 300, 1, 9]]] }, [[0, 0], [300, 0]], on);
  assert.deepStrictEqual(r.gaps, [[0, 300]]);
});
ok('only ticked layers count; no levels is an error', () => {
  const t = { spots: [], lines: [[0, [0, -1, 5, 0, 1, 5]], [1, [50, -1, 99, 50, 1, 99]], [0, [90, -1, 6, 90, 1, 6]]] };
  assert(Math.max(...T.cut(t, [[0, 0], [90, 0]], on).points.map(p => p[1])) === 6);
  assert(T.cut(t, [[0, 0], [90, 0]], new Set()).error && T.cut(t, [[0, 0]], on).error && T.cut(t, [[10, 0], [20, 0]], on).error);
});
ok('thinning stays within its tolerance', () => {
  const p = Array.from({ length: 900 }, (_, i) => [i, 100 + 4 * Math.sin(i / 60)]), q = T.thin(p, 0.02);
  assert(q.length < 200); for (const [d, z] of p) near(at(q, d) || z, z, 0.0201);
});
ok('poles at the ends and bends', () => {
  const p = T.polesFor({ points: [[0, 1], [300, 2]], bends: [{ d: 80, angle: 3 }, { d: 200, angle: 30 }] }, 9);
  assert.deepStrictEqual(p.map(x => [x.d, x.strain, x.angle]), [[0, true, undefined], [80, false, 3], [200, true, 30], [300, true, undefined]]);
});
ok('a contour close to the click does not win from the drawn line', () => {
  const m = { lines: [[0, [0, 0, 5, 10, 0, 5]], [1, [0, 1, 0, 10, 1, 0]]] };
  assert.deepStrictEqual(T.lineAt(m, [5, 0.1], 2, on), [[0, 1], [10, 1]]);
  assert.deepStrictEqual(T.lineAt(m, [5, -1.5], 2, on), [[0, 0], [10, 0]]);
});
ok('typed points, units, and a picked line', () => {
  assert.deepStrictEqual(T.parseRoute('-52000.5, 3751000\n\n10;20').route, [[-52000.5, 3751000], [10, 20]]);
  assert(/Line 2/.test(T.parseRoute('1,2\nx').error));
  const m = T.scaled({ lines: [[0, [1000, 2000, 3, 4000, 2000, 3]]], spots: [] }, 0.001, 1);
  assert.deepStrictEqual(m.lines[0][1], [1, 2, 3, 4, 2, 3]);
  assert.deepStrictEqual(T.lineAt(m, [2, 2.1], 0.5), [[1, 2], [4, 2]]); assert.strictEqual(T.lineAt(m, [2, 9], 0.5), null);
});
console.log(n + ' passed');
