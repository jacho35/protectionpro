// Tests for PlanRoomDetect.mergeOutlines (a Detect room set → one room), no browser.
//   node testing/unit/roommerge.test.js
const assert = require('assert');
global.AppState = { planMarkup: { walls: [], wallNodes: [], rooms: [], settings: {} }, planGenId: (p) => p + Math.random() };
global.PlanEngine = { factor: () => 0.01, view: { zoom: 1 }, requestDraw() {},
  _polyArea(p) { let s = 0; for (let i = 0; i < p.length; i++) { const a = p[i], b = p[(i + 1) % p.length]; s += a.x * b.y - b.x * a.y; } return Math.abs(s / 2); } };
global.PlanWalls = require('../../frontend/js/plan-walls.js');
global.PlanSpace = require('../../frontend/js/plan-space.js');
const D = require('../../frontend/js/plan-roomdetect.js');
let n = 0; const ok = (name, fn) => { fn(); n++; console.log('ok', name); };
const near = (a, b, tol, what) => assert(Math.abs(a - b) <= (tol || 1e-6), `${what || ''} ${a} ≠ ${b}`);
const R = (x0, y0, x1, y1) => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
const A = (p) => PlanEngine._polyArea(p);
const r = 20;   // 200 mm at 1 px = 1 cm

ok('two rooms either side of a 110 mm wall become one room spanning it', () => {
  const m = D.mergeOutlines([R(0, 0, 494.5, 400), R(505.5, 0, 1000, 400)], r);
  near(A(m.pts), 1000 * 400, 1e-6); assert.strictEqual(m.pts.length, 4); assert.strictEqual(m.bridges.length, 0);
});
ok('regions split by a counter line (touching) become one', () => {
  const m = D.mergeOutlines([R(0, 0, 300, 400), R(300, 0, 700, 400), R(0, 400, 700, 600)], r);
  near(A(m.pts), 700 * 600, 1e-6); assert.strictEqual(m.pts.length, 4);
});
ok('an L across a 50 mm line keeps its L shape and fills only the gap', () => {
  const m = D.mergeOutlines([R(0, 0, 500, 300), R(0, 305, 300, 600)], r);
  near(A(m.pts), 500 * 300 + 300 * 295 + 300 * 5, 1e-6); assert.strictEqual(m.pts.length, 6);
});
ok('parts that do not touch are joined by a strip across the shortest gap, as wide as the shorter facing edge', () => {
  const m = D.mergeOutlines([R(0, 0, 300, 300), R(600, 100, 900, 400)], r);
  assert.strictEqual(m.bridges.length, 1);
  near(A(m.pts), 2 * 300 * 300 + 300 * 200, 1e-6, 'bridge 3 m long over the 2 m the facing edges share');
});

ok('a store apart, its floor line 115 mm off the main room: the bridge spans its facing side, and walls built round the room keep the step', () => {
  global.PlanMarkup = { selectedIds: new Set(), nextCounter: () => 'R', snapshot() {}, markDirty() {}, refreshProps() {} }; global.UI = { toast() {} };
  const m = D.mergeOutlines([R(0, 0, 400, 600), R(400, 0, 1000, 600), R(1111.5, 11.5, 1288.5, 288.5)], r);
  near(A(m.pts) * 1e-4, 60 + 1.77 * 2.77 + 1.115 * 2.77, 1e-6, 'merged m²');
  const rm = { id: 'm', name: 'm', points: m.pts.map(p => ({ ...p })) };
  AppState.planMarkup = { walls: [], wallNodes: [], rooms: [rm], settings: {} };
  PlanWalls.fromRooms([rm], { tExt: 0.23, fin: 0 });
  near(A(rm.points), A(m.pts), 1e-6, 'unchanged by its walls');
  assert(PlanWalls.walls().every(w => { const a = PlanWalls.node(w.a), b = PlanWalls.node(w.b); return Math.hypot(b.x - a.x, b.y - a.y) > 1; }), 'no zero-length wall');
});

console.log(`${n} passed`);
