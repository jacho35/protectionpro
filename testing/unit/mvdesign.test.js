// The MV network of Auto layout: routes along the corridors, the ring's two sides apart, crossings and trenches.
//   node testing/unit/mvdesign.test.js
const assert = require('assert'), L = require('../../frontend/js/plan-layout.js'), T = require('./blocks-fixture.js')();
let n = 0; const ok = (name, fn) => { fn(); n++; console.log('ok', name); };
const input = { erven: T.erven, streets: T.streets, crossings: [] };
const sites = [{ id: 'S', x: -4, y: 66 }, { id: 'A', x: 60, y: -3 }, { id: 'B', x: 250, y: -3 }, { id: 'C', x: 250, y: 137 }];
const get = () => L.mvRoutes(input, {}, sites), ring = [['S', 'A'], ['A', 'B'], ['B', 'C'], ['C', 'S']];
const pip = (x, y, p) => { let c = false; for (let i = 0, j = p.length - 1; i < p.length; j = i++) { const a = p[i], b = p[j]; if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) c = !c; } return c; };

ok('every pair of sites has a route that starts and ends at them', () => {
  const R = get(); assert.strictEqual(R.legs.length, 6);
  for (const l of R.legs) { const a = sites.find(s => s.id === l.a), b = sites.find(s => s.id === l.b); assert.deepStrictEqual(l.pts[0], [a.x, a.y]); assert.deepStrictEqual(l.pts[l.pts.length - 1], [b.x, b.y]); assert(Math.abs(L.plen(l.full) - l.len) < 1e-9); assert(l.len >= Math.hypot(a.x - b.x, a.y - b.y) - 1e-6); }
});
ok('no cable runs through an erf', () => {
  for (const l of get().legs) for (const p of l.full) assert(!T.erven.some(e => pip(p[0], p[1], e.poly)), `${l.a}-${l.b} at ${p}`);
});
ok('a road is crossed only at a crossing', () => {
  const R = get(), y = R.lay(ring, true), X = (a, b, c, d) => { const o = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]); return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0; };
  for (const [a, b] of ring) { const l = R.legs.find(q => (q.a === a && q.b === b) || (q.a === b && q.b === a));
    for (let i = 2; i < l.full.length - 1; i++) { const p = l.full[i - 1], q = l.full[i]; if (!T.lines.some(s => s.some((v, k) => k && X(p, q, s[k - 1], v)))) continue;
      assert(y.crossings.some(c => [c.a, c.b].every(e => [p, q].some(z => Math.hypot(z[0] - e[0], z[1] - e[1]) < 0.4))), 'crossed off a crossing at ' + p); } }
});
// S at the crossroads, A and B along the top road: the short way back from B is the road the ring came by, the other way is round the block
const near = [{ id: 'S', x: 98, y: 70 }, { id: 'A', x: 108, y: -3 }, { id: 'B', x: 150, y: -3 }], tri = [['S', 'A'], ['A', 'B'], ['B', 'S']];
ok('a ring takes another road back where there is one', () => {
  const R = L.mvRoutes(input, {}, near), before = R.lay(tri, true).shared; assert(before > 50, 'before ' + before);
  R.apart(tri); const after = R.lay(tri, true).shared; assert(after < before * 0.2, `${after} against ${before}`); assert.strictEqual(R.legs.length, 3);
});
ok('with no other road it stays on the short way and does not hop from verge to verge', () => {
  const R = get(), n0 = R.lay(ring, true).crossings.length; R.apart(ring); assert(R.lay(ring, true).crossings.length <= n0 + 2);
});
ok('a road no erf faces can still carry the cable', () => {
  // two groups of erven 200 m apart on one straight road
  const box = (id, x) => ({ id, poly: [[x, 10], [x + 20, 10], [x + 20, 40], [x, 40]] }), erven = [box('a', 0), box('b', 20), box('c', 240), box('d', 260)];
  const R = L.mvRoutes({ erven, streets: [{ id: 'r', w: 13, pts: [[-5, 3.5], [285, 3.5]] }], crossings: [] }, {}, [{ id: 'S', x: 10, y: 6 }, { id: 'A', x: 270, y: 6 }]);
  assert.strictEqual(R.legs.length, 1); assert(R.legs[0].len < 275, 'len ' + R.legs[0].len); assert.strictEqual(R.legs[0].sites.length, 0);
});
ok('a shared stretch is one trench: trenches + shared = the cable length', () => {
  const R = get(), y = R.lay(ring, true), cable = ring.reduce((t, [a, b]) => t + R.legs.find(q => (q.a === a && q.b === b) || (q.a === b && q.b === a)).len, 0);
  assert(Math.abs(y.trenches.reduce((t, p) => t + L.plen(p), 0) + y.shared - cable) < cable * 0.005);
  assert(R.lay(ring, false).trenches.reduce((t, p) => t + L.plen(p), 0) < y.trenches.reduce((t, p) => t + L.plen(p), 0));
});
ok('a crossing already on the plan is used and named', () => {
  const y0 = get().lay(ring, true).crossings[0], R = L.mvRoutes(Object.assign({}, input, { crossings: [{ a: y0.a, b: y0.b }] }), {}, sites);
  assert(R.lay(ring, true).crossings.some(c => c.user === 0));
});
console.log(n + ' tests');
