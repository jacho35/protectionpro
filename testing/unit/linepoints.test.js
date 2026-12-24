// Tests for frontend/js/line-points.js (survey point lists) and the profile cut from them.
//   node testing/unit/linepoints.test.js
const assert = require('assert');
const P = global.LinePoints = require('../../frontend/js/line-points.js');
const T = require('../../frontend/js/line-terrain.js');
let n = 0; const ok = (name, fn) => { fn(); n++; console.log('ok', name); };
const near = (a, b, t = 1e-6) => assert(Math.abs(a - b) <= t, `${a} is not ${b}`);
let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const at = (p, d) => { const i = Math.max(1, p.findIndex(q => q[0] >= d)), a = p[i - 1], b = p[i]; return a[1] + (b[1] - a[1]) * (d - a[0]) / (b[0] - a[0]); };
const area = (t) => t.tris.reduce((s, [a, b, c]) => { const [p, q, r] = [a, b, c].map(i => t.p[i]), v = ((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])) / 2; assert(v > 0); return s + v; }, 0);

ok('columns: number, code, Y, X, level, group', () => {
  const f = P.read('1,ET1 B,22175.066,3770332.401,11.941,A-RE\r\n2,CL1 B,22170.361,3770335.244,11.845,A-RE\r\n3,ET2,22167.173,3770337.105,11.715,A-RE\r\n4,CL1,22166.1,3770339.1,11.7,A-RE\r\n5,ET2,22160.1,3770340.1,11.6,A-RE\r\n6,ET2,22160.1,3770341.1,11.6,A-RE\r\n7,ET2,22160.1,3770342.1,11.6,A-RE');
  assert.deepStrictEqual(f.pick, { y: 2, x: 3, z: 4, code: 1 });
});
ok('columns: a heading, semicolons, decimal commas, a byte-order mark; and spaces', () => {
  const f = P.read('\uFEFFNo;Y;X;Z;Code\n' + ['EB', 'EB', 'KT', 'KT', 'EB', 'KT'].map((c, i) => `${i + 1};-22272,5${i};3806003,2${i};142,9${i};${c}`).join('\n'));
  assert.deepStrictEqual(f.pick, { y: 1, x: 2, z: 3, code: 4 }); const t = P.terrain(f, f.pick);
  assert.strictEqual(t.spots.length, 6); assert.strictEqual(t.bad, 1); assert.deepStrictEqual(t.layers.map(l => [l.name, l.spots]), [['EB', 3], ['KT', 3]]);
  assert.deepStrictEqual(P.read('1 100.5 200.5 10.1\n2 101.5 201.5 10.2\n3 103.5 207.5 10.3').pick, { y: 1, x: 2, z: 3, code: -1 });
});
ok('columns: code first, trailing numbers after the level', () => {
  const f = P.read(Array.from({ length: 9 }, (_, i) => `${i % 2 ? 'C1' : 'D1'},4871${i}.368,371767${i}.559,148.${i},6,177,199`).join('\n'));
  assert.deepStrictEqual(f.pick, { y: 1, x: 2, z: 3, code: 0 });
});
ok('kinds of points', () => assert.deepStrictEqual(['WB3', 'wb1 +', 'S1.1', '', '01', 'T P'].map(P.kind), ['WB', 'WB', 'S', '(no code)', '01', 'T']));
ok('Lo coordinates: north is up, east is right, and the typed points stay as in the file', () => {
  const f = P.read('1,100,3700000,10\n2,0,3700000,11\n3,100,3699900,12\n4,50,3699950,0\n5,40,3699950,x'), t = P.terrain(f, { y: 1, x: 2, z: 3, code: -1 }), s = t.spots;
  assert.strictEqual(t.sign, -1); assert.strictEqual(t.noLevel, 1); assert.strictEqual(t.bad, 1);
  assert(s[1][1] > s[0][1] && s[2][2] > s[0][2]);                      // smaller Y is east, smaller X is north
  assert.deepStrictEqual([t.sign * (s[0][1] + t.origin[0]), t.sign * (s[0][2] + t.origin[1])], [100, 3700000]);
  assert.strictEqual(P.terrain(P.read('1,300000.5,6240000,10\n2,300100,6240000,11\n3,300100,6240100,12'), { y: 1, x: 2, z: 3, code: -1 }).sign, 1);
});
ok('refused: degrees, wrong columns', () => {
  const deg = P.read(Array.from({ length: 9 }, (_, i) => `18.45${i},-33.90${i},12.${i}`).join('\n'));
  assert(/degrees/.test(P.terrain(deg, { y: 0, x: 1, z: 2, code: -1 }).error)); assert(P.terrain(deg, { y: 0, x: 0, z: 2, code: -1 }).error);
});
ok('triangulation: covers the hull, Delaunay, every point used', () => {
  for (let run = 0; run < 40; run++) {
    const grid = run % 4 === 0, m = 4 + Math.floor(rnd() * 60), pts = Array.from({ length: m }, () => (grid ? [Math.floor(rnd() * 7), Math.floor(rnd() * 7), 1] : [rnd() * 100, rnd() * 100, 1])), t = P.tin(pts), N = t.p.length;
    if (!t.tris.length) continue;
    const h = [...t.p].sort((a, b) => a[0] - b[0] || a[1] - b[1]), half = (q) => { const o = []; for (const p of q) { while (o.length > 1 && (o[o.length - 1][0] - o[o.length - 2][0]) * (p[1] - o[o.length - 2][1]) - (o[o.length - 1][1] - o[o.length - 2][1]) * (p[0] - o[o.length - 2][0]) <= 0) o.pop(); o.push(p); } return o.slice(0, -1); };
    const H = [...half(h), ...half([...h].reverse())], hull = H.reduce((s, p, i) => { const q = H[(i + 1) % H.length]; return s + (p[0] * q[1] - q[0] * p[1]) / 2; }, 0);
    near(area(t), hull, 1e-6 * hull); assert.strictEqual(new Set(t.tris.flat()).size, N); assert.strictEqual(N - t.edges.length + t.tris.length, 1);
    for (const [a, b, c] of t.tris) {
      const [A, B, C] = [t.p[a], t.p[b], t.p[c]], d = 2 * (A[0] * (B[1] - C[1]) + B[0] * (C[1] - A[1]) + C[0] * (A[1] - B[1])), q = (v) => v[0] ** 2 + v[1] ** 2;
      const x = (q(A) * (B[1] - C[1]) + q(B) * (C[1] - A[1]) + q(C) * (A[1] - B[1])) / d, y = (q(A) * (C[0] - B[0]) + q(B) * (A[0] - C[0]) + q(C) * (B[0] - A[0])) / d, R = Math.hypot(A[0] - x, A[1] - y);
      for (const p of t.p) assert(Math.hypot(p[0] - x, p[1] - y) > R * (1 - 1e-6) - 1e-6);
    }
  }
});
ok('points on one line give no surface; the same place twice keeps the higher level', () => {
  assert.strictEqual(P.tin([[0, 0, 1], [1, 1, 1], [2, 2, 1]]).tris.length, 0);
  const t = P.tin([[0, 0, 1], [0, 0, 5], [9, 0, 1], [0, 9, 1]]); assert.strictEqual(t.clash, 1); near(P.at(t, 0, 0).z, 5);
});
const field = (f, m = 1500) => Array.from({ length: m }, (_, i) => { const x = rnd() * 600, y = rnd() * 200; return [0, x, y, f(x, y), String(i)]; });
const cut = (spots, route, drop) => T.cut({ lines: [], spots, tin: P.surface(spots, new Set([0]), drop) }, route, new Set([0]));
ok('a plane comes back exactly, round a bend, with exact ends', () => {
  const f = (x, y) => 100 + x / 20 - y / 40, r = cut(field(f), [[40, 50], [300, 150], [560, 60]]), L1 = Math.hypot(260, 100);
  assert.strictEqual(r.estimated.length, 0); assert.deepStrictEqual([r.outside, r.sparse, r.flats], [[], [], []]);
  for (let d = 0; d < r.length; d += 7) { const s = d < L1 ? [40 + 260 * d / L1, 50 + 100 * d / L1] : (() => { const L = Math.hypot(260, 90), e = (d - L1) / L; return [300 + 260 * e, 150 - 90 * e]; })(); near(at(r.points, d), f(...s), 0.022); }
});
ok('rolling ground stays close to the truth', () => {
  const f = (x, y) => 100 + 5 * Math.sin(x / 60) + 3 * Math.cos(y / 45), r = cut(field(f, 3000), [[20, 100], [580, 100]]);
  for (let d = 0; d < 560; d += 5) near(at(r.points, d), f(20 + d, 100), 0.25);
});
ok('outside the survey and thin survey are reported', () => {
  const pts = field(() => 10, 800).filter(s => s[1] < 200 || s[1] > 330), r = cut(pts, [[50, 100], [700, 100]]), t = T.notes(r).join(' ');
  assert(r.sparse.length === 1 && r.sparse[0][0] > 120 && r.sparse[0][1] < 310); assert(r.outside.length === 1 && Math.abs(r.outside[0][1] - 650) < 0.01);
  assert(/outside the survey/.test(t) && /more than 60 m apart/.test(t) && !/contour/.test(t));
  assert(/outside the survey/.test(cut(pts, [[800, 500], [900, 500]]).error));
});
ok('an invert or a wall top is reported, and can be left out', () => {
  const f = () => 50, pts = [...field(f), [0, 300, 100, 46, 'MH7']], r = cut(pts, [[100, 100], [500, 100]]);
  assert.strictEqual(r.odd.length, 1); assert(/MH7.*4\.0 m below/.test(T.notes(r).join(' '))); near(at(r.points, 200), 46, 0.05);
  const q = cut(pts, [[100, 100], [500, 100]], true); assert.strictEqual(q.odd.length, 0); near(at(q.points, 200), 50);
});
ok('a site survey is told from points along one line', () => {
  const line = Array.from({ length: 60 }, (_, i) => `${i},${1000 + i * 9.5},3700000.5,${10 + i / 10}`).join('\n'), site = field(() => 5, 60).map((s, i) => `${i},${s[1].toFixed(2)},${(3700000 + s[2]).toFixed(2)},5.5`).join('\n');
  assert(!P.isSurvey(line) && P.isSurvey(site) && !P.isSurvey('0,10\n50,11'));
});
console.log(n + ' passed');
