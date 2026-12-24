// Tests for frontend/js/plan-space.js (building footprints, outdoor cut-outs) and the walls WiFi / CCTV read.
//   node testing/unit/planspace.test.js
const assert = require('assert');
let seq = 1;
global.AppState = { planMarkup: { walls: [], wallNodes: [], rooms: [], settings: {} }, planGenId(p) { return `${p}_${seq++}`; } };
global.PlanEngine = { factor: () => 0.01, view: { zoom: 1 }, requestDraw() {},
  _polyArea(p) { let s = 0; for (let i = 0; i < p.length; i++) { const a = p[i], b = p[(i + 1) % p.length]; s += a.x * b.y - b.x * a.y; } return Math.abs(s / 2); } };
global.PlanMarkup = { selectedIds: new Set(), nextCounter: () => 'Room', snapshot() {}, markDirty() {}, refreshProps() {} };
global.UI = { toast() {}, alert() {} };
global.escHtml = (s) => String(s);
global.PlanWalls = require('../../frontend/js/plan-walls.js');
const S = require('../../frontend/js/plan-space.js');
const WifiEngine = require('../../frontend/js/wifi-engine.js');
const CctvEngine = require('../../frontend/js/cctv-engine.js');
const W = global.PlanWalls;

let n = 0; const ok = (name, fn) => { AppState.planMarkup = { walls: [], wallNodes: [], rooms: [], settings: {} }; S._fpKey = null; fn(); n++; console.log('ok', name); };
const near = (a, b, tol, what) => assert(Math.abs(a - b) <= (tol || 1e-6), `${what || ''} ${a} ≠ ${b}`);
const pm = () => AppState.planMarkup;
const R = (id, x0, y0, x1, y1, kind) => ({ id, name: id, kind, points: [{ x: x0 * 100, y: y0 * 100 }, { x: x1 * 100, y: y0 * 100 }, { x: x1 * 100, y: y1 * 100 }, { x: x0 * 100, y: y1 * 100 }] });
const house = () => {
  const rooms = [R('Lounge', 0.115, 0.115, 4.945, 7.885), R('Kitchen', 5.055, 0.115, 11.885, 4.445), R('Bed 1', 5.055, 4.555, 8.445, 7.885), R('Bath', 8.555, 4.555, 11.885, 7.885)];
  pm().rooms.push(...rooms); W.fromRooms(rooms, { tExt: 0.23, fin: 0 });
  return rooms;
};

ok('the footprint of a house on walls is the outside face of its walls', () => {
  house();
  const fps = S.footprints();
  assert.strictEqual(fps.length, 1); assert.strictEqual(fps[0].inner.length, 0);
  near(S._area(fps[0].outer) * 1e-4, 12.23 * 8.23, 1e-6, 'footprint m²');
});
ok('an outdoor area round the house: the building is cut out, the outline is unchanged', () => {
  house();
  const yard = R('Yard', -10, -10, 30, 30, 'outdoor'); pm().rooms.push(yard);
  assert.strictEqual(S.holesOf(yard).length, 1);
  near(S.netAreaPx(yard) * 1e-4, 1600 - 12.23 * 8.23, 1e-6, 'net m²');
  assert(!S.inArea(yard, { x: 600, y: 400 }) && S.inArea(yard, { x: 2000, y: 2000 }));
  yard.cut = false; assert.strictEqual(S.holesOf(yard).length, 0); near(S.netAreaPx(yard) * 1e-4, 1600, 1e-6);
  const holes = (yard.cut = undefined, S.holesM(yard, 0.01, true));
  assert(holes[0].outer.every(p => p[1] <= 0.115 + 1e-9), 'y flipped for Lighting');
});
ok('only the part inside the area is cut; an area away from the building is untouched', () => {
  house();
  const half = R('Strip', 6, -5, 20, 20, 'outdoor'); pm().rooms.push(half);
  near(S.netAreaPx(half) * 1e-4, 14 * 25 - (12.115 - 6) * 8.23, 0.5, 'partial cut (sampled)');
  const far = R('Car park', 40, 0, 60, 10, 'outdoor'); pm().rooms.push(far);
  assert.strictEqual(S.holesOf(far).length, 0);
});
ok('rooms drawn without walls are cut along their outlines; an enclosed thin strip between them stays building', () => {
  pm().rooms.push(R('A', 0, 0, 4, 4), R('B', 4.1, 0, 8, 4));
  assert.strictEqual(S.footprints().length, 2);                      // open-ended strip: two outlines, both cut
  const yard = R('Yard', -2, -2, 10, 6, 'outdoor'); pm().rooms.push(yard);
  near(S.netAreaPx(yard) * 1e-4, 96 - 16 - 15.6, 1e-6);
  // four rooms round a 0.1 m cross of strips closed by a fifth room: the enclosed strip is no courtyard
  pm().rooms.length = 0; S._fpKey = null;
  pm().rooms.push(R('A', 0, 0, 4, 4), R('B', 4.1, 0, 8, 4), R('C', 0, 4.1, 8, 8), R('D', -1, -1, 9, 0));
  pm().rooms.push(R('E', -1, -1, 0, 8), R('F', 8, -1, 9, 8));
  const fps = S.footprints(); assert.strictEqual(fps.length, 1); assert.strictEqual(fps[0].inner.length, 0);
});
ok('a courtyard inside a building: an area drawn in it is not cut, an area round the building keeps it', () => {
  // a ring of four rooms round a 4 × 4 m courtyard
  pm().rooms.push(R('N', 0, 0, 12, 4), R('S', 0, 8, 12, 12), R('W', 0, 4, 4, 8), R('E', 8, 4, 12, 8));
  const fps = S.footprints(); assert.strictEqual(fps.length, 1); assert.strictEqual(fps[0].inner.length, 1);
  const court = R('Court', 4.5, 4.5, 7.5, 7.5, 'outdoor'); pm().rooms.push(court);
  assert.strictEqual(S.holesOf(court).length, 0);
  const site = R('Site', -5, -5, 17, 17, 'outdoor'); pm().rooms.push(site);
  near(S.netAreaPx(site) * 1e-4, 22 * 22 - (144 - 16), 1e-6, 'site keeps the courtyard');
});
const ringOf = (x0, y0, x1, y1) => { const c = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x, y]) => ({ x: x * 100, y: y * 100 })); c.forEach((p, i) => W.addSegment(p, c[(i + 1) % 4], { t: 0.2 }, 1)); };
ok('a building of outside walls only is cut out whole; an area inside it is not', () => {
  ringOf(0, 0, 10, 6);
  const yard = R('Yard', -5, -5, 20, 15, 'outdoor'), inside = R('In', 2, 2, 5, 4, 'outdoor'); pm().rooms.push(yard, inside);
  assert.strictEqual(S.footprints()[0].inner.length, 1);
  near(S.netAreaPx(yard) * 1e-4, 500 - 10.2 * 6.2, 1e-6, 'walls only');
  assert(!S.inArea(yard, { x: 500, y: 300 })); assert.strictEqual(S.holesOf(inside).length, 0);
});
ok('a boundary wall round a building: the building is cut, the ground between stays open', () => {
  ringOf(-10, -10, 30, 30); pm().rooms.push(R('House', 0, 0, 10, 6));
  const site = R('Site', -20, -20, 40, 40, 'outdoor'); pm().rooms.push(site);
  assert(S.inArea(site, { x: 2000, y: 2000 }) && !S.inArea(site, { x: 500, y: 300 }));
});
ok('an outline right round buildings is told from a room beside or inside one', () => {
  pm().rooms.push(R('A', 0, 0, 4, 4), R('B', 10, 0, 14, 4));
  const at = (...a) => S.buildingsInside(R('x', ...a).points).length;
  assert.deepStrictEqual([at(-2, -2, 20, 8), at(-2, -2, 6, 8), at(4, 0, 8, 4), at(1, 1, 3, 3), at(2, -2, 20, 8)], [2, 1, 0, 0, 1]);
});
ok('WiFi counts a drawn wall once (rooms on walls no longer add their outlines); materials move from room edges', () => {
  const rooms = [R('A', 0.115, 0.115, 4.945, 4), R('B', 5.055, 0.115, 9.885, 4)];
  pm().settings.wifi = { wallMats: { 'A:1': 'brick', 'B:3': 'brick' } };    // A's right edge and B's left edge: the same wall
  pm().rooms.push(...rooms);
  const outlines = rooms.map(r => ({ id: r.id, pts: r.points.map(p => ({ ...p })) }));
  W.fromRooms(rooms, { tExt: 0.23, fin: 0 });
  const mv = W.migrateEdgeMats(outlines);
  assert(mv.moved >= 1 && !mv.conflicts.length);
  const mid = W.walls().find(w => w.kind === 'internal'); assert.strictEqual(mid.material, 'brick');
  const segs = W.segmentsM(0.01);
  const roomsM = rooms.map(r => ({ id: r.id, wall: true, points: r.points.map(p => [p.x / 100, p.y / 100]) }));
  const ws = WifiEngine.walls(roomsM, pm().settings.wifi.wallMats, 'drywall', 0.12, segs);
  const crossing = ws.filter(w => Math.min(w.ax, w.bx) < 5.0 + 1e-6 && Math.max(w.ax, w.bx) > 5.0 - 1e-6 && Math.abs(w.ax - w.bx) < 1e-6);
  assert.strictEqual(crossing.length, 1); assert.strictEqual(crossing[0].mat, 'brick');
  near(WifiEngine.wallLoss(ws, 2.5, 2, 7.5, 2, '5'), 10, 1e-9, 'one brick wall, 10 dB at 5 GHz');
});
ok('CCTV: a window sees through, the wall round it blocks; holes keep cameras off the building', () => {
  W.addSegment({ x: 0, y: 0 }, { x: 600, y: 0 }, { t: 0.23 }, 1);
  W.addOpening(W.walls()[0], 'window', 3, 1.2);
  const segs = CctvEngine.walls([], {}, 'solid', W.segmentsM(0.01));
  assert.strictEqual(segs.length, 2, 'two solid pieces, the window left out');
  assert(!CctvEngine.blocked(segs, 3, -1, 3, 1) && CctvEngine.blocked(segs, 1, -1, 1, 1));
});

console.log(`${n} passed`);
