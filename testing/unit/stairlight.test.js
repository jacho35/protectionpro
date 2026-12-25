// Staircase lighting: shape, floors and request (frontend/js/stairlight.js, no browser).
//   node testing/unit/stairlight.test.js
const assert = require('assert');
const SL = require('../../frontend/js/stairlight.js');
let n = 0; const ok = (name, fn) => { fn(); n++; console.log('ok', name); };
const near = (a, b, e = 1e-6) => assert.ok(Math.abs(a - b) < e, `${a} vs ${b}`);
global.escHtml = s => String(s);
const P = [[0, 0], [4.94, 0], [4.94, 2.6], [0, 2.6]], S0 = { type: 'half', turn: 'left', dir: 0, risers: 18, going: 0.28, width: 1.25, start: 1.5 };
const rd = o => SL.read({ stair: { ...S0, ...o } });

ok('half-landing stair: two flights, the well open between them', () => {
  const S = SL.shape(P, rd()), t = SL.steps(S, 3);
  assert.strictEqual(t.length, 16); near(S.end, 3.74); near(t[0][4], 3 / 18); near(t[15][4], 17 * 3 / 18);
  near(SL.walk(S, 3, 4.5, 1.3), 1.5); assert.strictEqual(SL.walk(S, 3, 2, 1.3), null); assert.strictEqual(SL.walk(S, 3, 0.5, 1), 0);
});
ok('turned stair: the same shape in its own frame', () => {
  const S = SL.shape(P.map(([x, y]) => [-y, x]), rd({ dir: 90 })), [x, y] = S.world(1, 0.5), [u, v] = S.local(x, y);
  near(S.Lu, 4.94); near(S.Lv, 2.6); near(u, 1); near(v, 0.5);
});
ok('flights that do not fit give a message', () => {
  assert.match(SL.shape(P, rd({ going: 0.45 })).error, /too long/); assert.match(SL.shape(P, rd({ width: 1.6 })).error, /does not fit/);
});
ok('three flights: two quarter landings, steps across the end, open well (same numbers as the engine)', () => {
  const W = [[0, 0], [4.94, 0], [4.94, 3.2], [0, 3.2]], o = { type: 'three', mid: 4, width: 1.1, start: 1.9 }, S = SL.shape(W, rd(o)), t = SL.steps(S, 3);
  assert.deepStrictEqual([S.n1, S.nm, S.n2], [7, 4, 7]); near(S.end, 3.58); assert.strictEqual(t.length, 15); near(t[6][4], 8 / 6); near(t[6][2], 1.18);
  near(SL.walk(S, 3, 4.2, 0.5), 7 / 6); near(SL.walk(S, 3, 4.2, 1.3), 8 / 6); near(SL.walk(S, 3, 4.2, 2.7), 11 / 6); assert.strictEqual(SL.walk(S, 3, 2.5, 1.6), null);
  const R = SL.shape(W, rd({ ...o, turn: 'right' })); near(SL.walk(R, 3, 4.2, 2.7), 7 / 6); near(SL.walk(R, 3, 4.2, 0.5), 11 / 6);
  const A = SL.shape(W, rd({ type: 'three', width: 0, start: 0 })); assert.ok(!A.error && A.w >= 0.9 && A.n1 + A.nm + A.n2 === 18);
  assert.match(SL.shape(W, rd({ ...o, mid: 8 })).error, /do not fit/); assert.match(SL.shape(W, rd({ ...o, risers: 5 })).error, /at least 6/);
});
ok('changing the kind of stair clears the sizes of the old shape', () => {
  const r = { name: 'Stair', points: [], stair: { ...S0 } }; global.PlanEngine = { factor: () => 0.05 };
  SL.set(r, 'type', 'half'); assert.strictEqual(r.stair.width, 1.25); SL.set(r, 'type', 'three'); assert.deepStrictEqual([r.stair.type, r.stair.width, r.stair.start], ['three', 0, 0]);
});
ok('height is the floor height, without the cable allowance of the risers; top floor climbs nothing', () => {
  const pts = P.map(([x, y]) => ({ x: x * 20, y: -y * 20 })), mk = () => ({ id: 'r', name: 'Stair 1', points: pts, stair: { ...S0 } }), rooms = [mk(), mk(), mk()];
  const floors = rooms.map((r, i) => ({ id: 'f' + i, name: 'F' + i, level: i, height: i ? 3 : 3.4, data: { rooms: [r], scale: { factor: 0.05 } } }));
  global.PlanEngine = { factor: () => 0.05 };
  global.AppState = { planFloors: () => floors, planMarkup: { activeFloorId: 'f0', floors, settings: { riserFactor: 1.1 } }, planVerticalRunM: () => 99 };
  near(SL.climb(rooms[0]), 3.4); near(SL.climb(rooms[1]), 3); assert.strictEqual(SL.climb(rooms[2]), 0);
  assert.strictEqual(SL.stack(rooms[1]).length, 3);
  assert.strictEqual(SL.copyAll(rooms[0]), 2);
});
ok('a level room is not a stair until it is set', () => {
  const r = { name: 'Stair 1', points: [] }; assert.ok(!SL.on(r)); assert.ok(SL.offered(r)); assert.ok(!SL.offered({ name: 'Bedroom' }));
});
console.log(`${n} passed`);
