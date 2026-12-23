// Tests for frontend/js/line-3d.js (3D scene of a line profile).
//   node testing/unit/line3d.test.js
const assert = require('assert');
global.escHtml = (s) => String(s);
global.LineProfile = require('../../frontend/js/line-profile.js');
global.LineTerrain = require('../../frontend/js/line-terrain.js');
const T = require('../../frontend/js/line-3d.js');
let n = 0; const ok = (name, fn) => { fn(); n++; console.log('ok', name); };
const near = (a, b, t = 1e-6) => assert(Math.abs(a - b) <= t, `${a} is not ${b}`);
const G = [[0, 100], [100, 100], [200, 104]];
const P = (d, o) => ({ name: String(d), d, h: 9, angle: 0, kind: 'int', ...o });
const base = { ground: G, poles: [P(0, { kind: 'end' }), P(100), P(200, { kind: 'end' })], zones: [], objects: [], route: null, rows: null, r: null, mode: 'hot' };
const result = () => {
  const c = (d0, z0, z1) => Array.from({ length: 11 }, (_, k) => [d0 + 10 * k, z0 + (z1 - z0) * k / 10 - 2 * (1 - ((k - 5) / 5) ** 2)]);
  return { poles: [{ d: 0 }, { d: 100 }, { d: 200 }], checks: [{ ok: false, where: 'pole 100' }], clearance_line: [[0, 105.5], [100, 105.5]], curve_hot: [...c(0, 109, 109), ...c(100, 109, 113)], curve_ref: [...c(0, 109, 109), ...c(100, 109, 113)],
    spans: [{ from: '0', to: '100', d0: 0, span_m: 100, ok: true, blowout_m: 1.5, swing_deg: 45 }, { from: '100', to: '200', d0: 100, span_m: 100, ok: false, blowout_m: 1.5, swing_deg: 45 }] };
};

ok('a true path is used only while it fits the ground', () => {
  assert(T.routeFits([[0, 5, 5], [200, 5, 205]], G));
  assert(!T.routeFits([[0, 5, 5], [180, 5, 185]], G) && !T.routeFits(null, G) && !T.routeFits([[0, 1], [200, 2]], G) && !T.routeFits([[0, 0, 0], [200, NaN, 0]], G));
});
ok('without a path the bends come from the pole angles, alternating', () => {
  const r = T.guessRoute([[0, 0], [300, 0]], [P(100, { angle: 90 }), P(200, { angle: 90 })]);
  assert.deepStrictEqual(r.map(q => q.map(v => Math.round(v))), [[0, 0, 0], [100, 100, 0], [200, 100, 100], [300, 200, 100]]);
});
ok('position and right-hand side along the path', () => {
  const r = [[0, 0, 0], [100, 0, 100], [200, 100, 100]];
  assert.deepStrictEqual(T.at(r, 150), [50, 100]);
  const a = T.right(r, 50), b = T.right(r, 100);
  near(a[0], 1); near(a[1], 0); near(b[0], Math.SQRT1_2, 1e-3); near(b[1], -Math.SQRT1_2, 1e-3);
});
ok('a bend without a pole is reported', () => {
  const r = [[0, 0, 0], [60, 60, 0], [200, 60, 140]], s = T.scene({ ...base, route: r });
  assert.strictEqual(s.bare.length, 1); near(s.bare[0].angle, 90); assert.deepStrictEqual(s.bare[0].at.map(Math.round), [60, 0, 100]);
  assert(/bends at 60 m \(90°\), but there is no pole/.test(T.bendNotes(r, G, base.poles)[0])); assert.deepStrictEqual(T.bendNotes(null, G, base.poles), []);
  assert.strictEqual(T.scene({ ...base, route: r, poles: [P(0), P(60.4), P(200)] }).bare.length, 0);
});
ok('conductors run from pole to pole and carry the layout and the failures', () => {
  const s = T.scene({ ...base, r: result(), rows: [{ x: -1, y: 9 }, { x: 1, y: 9 }, { x: 0, y: 10 }, { x: 0, y: 11.5, earth: true }] });
  assert.strictEqual(s.wires.length, 8); assert.deepStrictEqual(s.wires.map(w => w.fail), [false, false, false, false, true, true, true, true]);
  const w = s.wires[2], e = w.pts[w.pts.length - 1]; near(w.pts[0][2], 110); near(e[0], 100); near(e[2], 110); near(w.pts[5][2], 108);
  assert(s.wires[3].earth && s.poles[1].bad && !s.poles[0].bad); near(s.max[2], 113 + 2.5);
});
ok('blown out: to both sides, at the swing angle, fixed at the poles', () => {
  const s = T.scene({ ...base, r: result(), mode: 'wind', rows: [{ x: 0, y: 9 }] }), [a, b] = s.wires, m = a.pts[5];
  assert.strictEqual(s.wires.length, 4); near(m[1], -1.5); near(b.pts[5][1], 1.5); near(m[2], 109 - 1.5); near(a.pts[0][1], 0); near(a.pts[10][1], 0, 1e-9);
});
ok('roads and stretches colour the ground they cover', () => {
  const s = T.scene({ ...base, zones: [{ from: 40, to: 50, place: 'road' }, { from: 120, to: 140, place: 'nopole' }] });
  assert.deepStrictEqual(s.strips.map(q => q.kind), ['ground', 'road', 'ground', 'ground', 'nopole', 'ground']);
});
ok('survey X, Y points give the true path', () => {
  const r = LineProfile.parseGround('1000,2000,10\n1030,2040,11\n1030,2140,12').route;
  assert.deepStrictEqual(r, [[0, 0, 0], [50, 30, 40], [150, 30, 140]]); assert.strictEqual(LineProfile.parseGround('0,10\n50,11').route, undefined);
  assert(T.routeFits(r, [[0, 10], [150, 12]]));
});
console.log(n + ' passed');
