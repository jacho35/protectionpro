// Moving a road crossing with its runs and trench (frontend/js/plan-crossmove.js).   node testing/unit/crossmove.test.js
const assert = require('assert'), M = require('../../frontend/js/plan-crossmove.js');
let n = 0; const ok = (t, f) => { f(); n++; console.log('ok', t); };
const st = M.street('m', [[0, 0], [100, 0]]), X = { st, s: 50, a: [50, -5], b: [50, 5] }, len = M.plen;
const on = (P, x) => { for (let i = 1; i < P.length; i++) if (P[i - 1][1] * P[i][1] < 0) { const t = P[i - 1][1] / (P[i - 1][1] - P[i][1]); return Math.abs(P[i - 1][0] + (P[i][0] - P[i - 1][0]) * t - x) < 0.05; } return false; };
const R1 = [[20, -5], [50, -5], [50, 5], [80, 5], [80, 9]];       // along one verge, over, along the other, into an erf
ok('forward: one leg grows, the other shrinks, ends and length kept', () => { const r = M.relay(R1, X, 6, []); assert(on(r, 56)); assert.deepStrictEqual([r[0], r[r.length - 1]], [R1[0], R1[4]]); assert(Math.abs(len(r) - len(R1)) < 0.1, len(r) + ' ' + len(R1)); });
ok('back: the same', () => { const r = M.relay(R1, X, -6, []); assert(on(r, 44)); assert(Math.abs(len(r) - len(R1)) < 0.1); });
ok('there and back gives the first line again', () => { const r = M.relay(M.relay(R1, X, 6, []), { st, s: 56, a: [56, -5], b: [56, 5] }, -6, []); assert(on(r, 50)); assert(Math.abs(len(r) - len(R1)) < 0.1); });
ok('a run straight into an erf gets a leg along the verge, not across the erf', () => { const P = [[20, -5], [50, -5], [50, 5], [50, 9]], r = M.relay(P, X, 4, []); assert(on(r, 54)); assert(Math.abs(len(r) - len(P) - 8) < 0.2, len(r)); assert(r.every(p => p[1] <= 5.01 || Math.abs(p[0] - 50) < 0.05)); });
ok('past the end of a leg: it comes back along the verge', () => { const P = [[45, -5], [50, -5], [50, 5], [80, 5]], r = M.relay(P, X, -10, []); assert(on(r, 40)); assert.deepStrictEqual(r[0], P[0]); assert(Math.abs(len(r) - 55) < 0.3, len(r)); });
ok('rounded corners do not leave a kink', () => { const P = [[20, -5], [49, -5], [49.7, -4.7], [50, -4], [50, 4], [50.3, 4.7], [51, 5], [80, 5]], r = M.relay(P, X, 5, []); assert(on(r, 55)); assert(len(r) < 70.5, len(r)); });
ok('a run through another crossing is left alone', () => { assert.strictEqual(M.relay([[20, -5], [60, -5], [60, 5], [80, 5]], X, 5, []), null); assert.strictEqual(M.relay([[20, -5], [51, -5], [51, 5], [80, 5]], X, 5, [[[51.2, -5], [51.2, 5]]]), null); });
ok('a bend in the road: the run follows it', () => { const s2 = M.street('b', [[0, 0], [50, 0], [50, 60]]), Y = { st: s2, s: 40, a: [40, -5], b: [40, 5] }, P = [[10, -5], [40, -5], [40, 5], [20, 5]], r = M.relay(P, Y, 30, []); assert(r); assert.strictEqual(M.hits(r, [s2]), 1); });
ok('trench: the crossing one moves, the unused verge goes, the new verge is added, a shared one stays', () => {
  const now = M.relay(R1, X, 6, []), T = [{ id: 'x', type: 'LV/SL', pts: [[50, -5], [50, 5]] }, { id: 'a', type: 'LV/SL', pts: [[20, -5], [50, -5]] }, { id: 'b', type: 'LV/SL', pts: [[50, 5], [80, 5]] }, { id: 'f', type: 'FI', pts: [[50, 5], [80, 5]] }], o = { fibre: 'own', X: [X.a, X.b], X2: M.slide(X, 6) };
  const q = M.trenchFix(T, [{ cat: 'pw', pts: R1 }], [{ cat: 'pw', pts: now }], [{ cat: 'pw', pts: now }], o);
  assert.deepStrictEqual(q.move, ['x']); assert.deepStrictEqual(q.drop, []); assert.strictEqual(q.cut.length, 1); assert.strictEqual(q.cut[0].id, 'b'); assert(Math.abs(len(q.cut[0].parts[0]) - 24) < 0.7);
  const added = q.add.reduce((t, a) => t + len(a.pts), 0); assert(added > 4.5 && added < 7, added);
  const k = M.trenchFix(T, [{ cat: 'pw', pts: R1 }], [{ cat: 'pw', pts: now }], [{ cat: 'pw', pts: now }, { cat: 'pw', pts: [[50, 5], [80, 5]] }], o); assert.strictEqual(k.cut.length, 0);
});
console.log(n + ' tests passed');
