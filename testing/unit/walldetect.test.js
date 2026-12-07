// Tests for frontend/js/plan-walldetect.js (walls from an architect's wall lines / a building outline), no browser.
//   node testing/unit/walldetect.test.js
const assert = require('assert');
let seq = 1;
global.AppState = { planMarkup: { walls: [], wallNodes: [], rooms: [], settings: {} }, planGenId(p) { return `${p}_${seq++}`; } };
global.PlanEngine = { factor: () => 0.01, view: { zoom: 1 }, requestDraw() {},
  _polyArea(p) { let s = 0; for (let i = 0; i < p.length; i++) { const a = p[i], b = p[(i + 1) % p.length]; s += a.x * b.y - b.x * a.y; } return Math.abs(s / 2); } };
let rn = 0;
global.PlanMarkup = { selectedIds: new Set(), nextCounter: () => `Room ${++rn}`, snapshot() {}, markDirty() {}, refreshProps() {}, selectOnly() {} };
global.UI = { toast() {} };
global.escHtml = (s) => String(s);
global.PlanWalls = require('../../frontend/js/plan-walls.js');
global.PlanSpace = require('../../frontend/js/plan-space.js');
const D = require('../../frontend/js/plan-walldetect.js');
const W = global.PlanWalls;

let n = 0; const ok = (name, fn) => { AppState.planMarkup = { walls: [], wallNodes: [], rooms: [], settings: {} }; rn = 0; fn(); n++; console.log('ok', name); };
const near = (a, b, tol, what) => assert(Math.abs(a - b) <= (tol || 1e-6), `${what || ''} ${a} ≠ ${b}`);
const rect = (x0, y0, x1, y1) => [[x0, y0, x1, y0], [x1, y0, x1, y1], [x1, y1, x0, y1], [x0, y1, x0, y0]];
// the walls into the plan (1 px = 1 cm), then the rooms the faces give
const apply = (res) => {
  const made = [];
  for (const w of res.walls) made.push(...W.addSegment({ x: w.a.x * 100, y: w.a.y * 100 }, { x: w.b.x * 100, y: w.b.y * 100 }, { t: w.t, kind: w.kind }, 3));
  for (const d of res.doors) { const h = W.wallAt({ x: d.x * 100, y: d.y * 100 }, 3); if (h) W.addOpening(h.wall, 'door', h.t * W._geo(h.wall).len / 100, d.w); }
  W.rebuild({ newWalls: new Set(made) });
  return AppState.planMarkup.rooms.map(r => PlanEngine._polyArea(r.points) * 1e-4).sort((a, b) => a - b);
};

ok('the design house drawn as double wall lines (with a door gap) gives its walls, a door and the four rooms', () => {
  const L = rect(-0.115, -0.115, 12.115, 8.115)
    .concat(rect(0.115, 0.115, 4.945, 7.885).filter((_, i) => i !== 1), [[4.945, 0.115, 4.945, 6], [4.945, 7, 4.945, 7.885]])      // Lounge, door to Bed 1 at y 6–7
    .concat(rect(5.055, 0.115, 11.885, 4.445))
    .concat(rect(5.055, 4.555, 8.445, 7.885).filter((_, i) => i !== 3), [[5.055, 7.885, 5.055, 7], [5.055, 6, 5.055, 4.555]])     // Bed 1, the same door
    .concat(rect(8.555, 4.555, 11.885, 7.885));
  const res = D.fromLines(L, { door: 1.2 });
  assert.strictEqual(res.doors.length, 1); near(res.doors[0].w, 1, 1e-9, 'door width');
  const ts = new Set(res.walls.map(w => w.t)); assert(ts.has(0.23) && ts.has(0.11), [...ts].join(','));
  const areas = apply(res);
  assert.strictEqual(areas.length, 4, areas.join(','));
  const want = [3.33 * 3.33, 3.39 * 3.33, 6.83 * 4.33, 4.83 * 7.77].sort((a, b) => a - b);
  areas.forEach((a, i) => near(a, want[i], 1e-3, 'room ' + i));
  assert.strictEqual(W.walls().flatMap(w => w.openings || []).length, 1);
  const ext = W.walls().filter(w => w.kind === 'external'); assert(ext.length >= 4 && ext.every(w => w.t === 0.23));
});
ok('a building outline drawn as one closed line, with a single line across it: outside walls inside it and an inside wall', () => {
  const res = D.fromLines(rect(0, 0, 10, 8).concat([[5, 0, 5, 8]]), { tExt: 0.23, tInt: 0.11 });
  const areas = apply(res);
  assert.strictEqual(areas.length, 2, areas.join(','));
  near(areas[0], (5 - 0.23 - 0.055) * (8 - 0.46), 1e-3); near(areas[1], (5 - 0.23 - 0.055) * (8 - 0.46), 1e-3);
});
ok('lines that are not walls (too far apart, too close, not parallel) give no wall', () => {
  const res = D.fromLines([[0, 0, 5, 0], [0, 1, 5, 1], [0, 2, 5, 2], [0, 2.02, 5, 2.02], [0, 3, 5, 4]], {});
  assert.strictEqual(res.walls.length, 0);
});
ok('hatched walls (outline of each hatch) pair like double lines', () => {
  // a 230 mm L of hatched wall drawn as two closed outlines meeting at the corner
  const res = D.fromLines([[0, 0, 6, 0], [6, 0, 6, 0.23], [6, 0.23, 0.23, 0.23], [0.23, 0.23, 0, 0.23], [0, 0.23, 0, 0],
    [0, 0.23, 0.23, 0.23], [0.23, 0.23, 0.23, 5], [0.23, 5, 0, 5], [0, 5, 0, 0.23]], {});
  assert.strictEqual(res.walls.length, 2);
  for (const w of res.walls) near(w.t, 0.23, 1e-9);
  const pts = res.walls.flatMap(w => [w.a, w.b]);
  assert(pts.some(p => Math.hypot(p.x - 0.115, p.y - 0.115) < 1e-6), 'the corner meets on the centrelines');
});

ok('reviewing: every wall knows its layer; short pieces start dropped; a box drops a group; a door goes with its wall', () => {
  const tag = (ls, layer) => ls.map(l => l.concat([layer]));
  const L = tag(rect(-0.115, -0.115, 12.115, 8.115).concat(rect(0.115, 0.115, 11.885, 7.885).filter((_, i) => i !== 0), [[0.115, 0.115, 5, 0.115], [6, 0.115, 11.885, 0.115]]), 'A-WALL')   // a door gap in the top wall
    .concat(tag([0, 1, 2, 3, 4].flatMap(k => [[3, 2 + k * 0.6, 4.2, 2 + k * 0.6], [3, 2.25 + k * 0.6, 4.2, 2.25 + k * 0.6]]), 'A-STAIR'));     // five 1.2 m stair treads, 250 mm apart
  const res = D.review(D.fromLines(L, {}), 0.6);
  const by = D.byLayer(res.walls);
  assert(by['A-WALL'].n >= 4 && by['A-STAIR'].n === 5, JSON.stringify(by));
  assert.strictEqual(by['A-STAIR'].dropped, 0, 'treads 1.2 m long are not short');
  const box = D.inBox(res.walls, { x0: 2.5, y0: 1.5, x1: 4.5, y1: 5 });
  assert.strictEqual(box.length, 5);
  box.forEach(w => { w.drop = true; });
  assert.strictEqual(D.byLayer(res.walls)['A-STAIR'].dropped, 5);
  assert.strictEqual(D.keptDoors(res).length, 1);
  D.wallAt(res.walls, res.doors[0], 0.05).drop = true;
  assert.strictEqual(D.keptDoors(res).length, 0, 'the door goes with its wall');
  const shortRes = D.review(D.fromLines(tag([[0, 0, 0.5, 0], [0, 0.2, 0.5, 0.2]], 'A-WALL'), {}), 0.6);
  assert(shortRes.walls.length === 1 && shortRes.walls[0].drop, 'a 0.5 m piece starts dropped');
});

// ─── one Detect: rooms are the faces of the found walls ───
const house = () => {          // 12 × 8 m, 230 mm outside walls, a 110 mm inside wall with a 900 mm door gap, a cross wall
  const L = [...rect(0, 0, 12, 8), ...rect(0.23, 0.23, 11.77, 7.77)];
  for (const x of [5, 5.11]) L.push([x, 0.23, x, 3], [x, 3.9, x, 7.77]);
  for (const y of [4.5, 4.61]) L.push([5.11, y, 11.77, y]);
  return L;
};
const stage = () => { D.staged = Object.assign(D.review(D.fromLines(house(), { tExt: 0.23, tInt: 0.11, door: 1.2 }), 0.6), { from: 'dxf' }); D.set = []; D._scr = null; };
const m2 = (r) => PlanEngine._polyArea(r.points) * 1e-4;
ok('Detect: the found walls close three rooms (faces); nothing on the plan changes while previewing', () => {
  stage();
  const sc = D.scratch();
  assert.strictEqual(sc.faces.length, 3);
  assert.strictEqual(W.walls().length, 0, 'the preview works on a copy');
  const A = sc.faces.map(fc => PlanSpace._area(fc.room) * 1e-4).sort((a, b) => a - b);
  near(A[0], 6.66 * 3.16, 1e-6); near(A[1], 6.66 * 4.27, 1e-6); near(A[2], 4.77 * 7.54, 1e-6);
});
ok('Detect: a click inside a room takes it and its walls only; the others stay to take', () => {
  stage();
  const fc = D.faceAt({ x: 250, y: 400 });
  const rm = D.createFaces([fc]);
  near(m2(rm), 4.77 * 7.54, 1e-6, 'lounge');
  assert.strictEqual(AppState.planMarkup.rooms.length, 1);
  assert.strictEqual(W.walls().reduce((n, w) => n + (w.openings || []).length, 0), 1, 'the door in its wall');
  assert.strictEqual(D.scratch().faces.length, 2, 'two rooms left to take');
});
ok('Detect: Shift-clicked rooms become one room, with no wall between them', () => {
  stage();
  const a = D.faceAt({ x: 800, y: 200 }), b = D.faceAt({ x: 800, y: 600 });
  D.set = [a.key, b.key];
  D.createSet();
  const rm = AppState.planMarkup.rooms[0];
  assert.strictEqual(AppState.planMarkup.rooms.length, 1);
  near(m2(rm), 6.66 * (7.54 - 0), 1e-6, 'both parts and the strip of the wall not made');
  assert(!W.walls().some(w => { const p = W.node(w.a), q = W.node(w.b); return Math.abs(p.y - q.y) < 1e-6 && Math.abs(p.y - 455.5) < 1; }), 'no cross wall');
  assert.strictEqual(W.overlaps().length, 0);
});

// ─── Draw › Envelope ───
// the design house, a 2 m window gap in the outside wall of the kitchen (x 6–8 on the north side)
const gapHouse = () => {
  const cut = (segs, i, x0, x1) => { const [a, , b] = [segs[i][0], 0, segs[i][2]]; const y = segs[i][1]; const lo = Math.min(a, b), hi = Math.max(a, b); segs.splice(i, 1, [lo, y, x0, y], [x1, y, hi, y]); return segs; };
  return cut(rect(-0.115, -0.115, 12.115, 8.115), 0, 6, 8)
    .concat(rect(0.115, 0.115, 4.945, 7.885).filter((_, i) => i !== 1), [[4.945, 0.115, 4.945, 6], [4.945, 7, 4.945, 7.885]])
    .concat(cut(rect(5.055, 0.115, 11.885, 4.445), 0, 6, 8))
    .concat(rect(5.055, 4.555, 8.445, 7.885).filter((_, i) => i !== 3), [[5.055, 7.885, 5.055, 7], [5.055, 6, 5.055, 4.555]])
    .concat(rect(8.555, 4.555, 11.885, 7.885));
};
ok('Envelope › Pick: the house with a window gap is one outline, its outside face, 230 mm all round, the gap a 2 m window', () => {
  const res = D.fromLines(gapHouse(), { door: 1.2 });
  const env = D.envelopesOf(res.walls, 5.5);
  assert.strictEqual(env.length, 1, 'one building');
  const e = env[0];
  assert.strictEqual(e.outer.length, 4, e.outer.map(p => `${p.x.toFixed(3)},${p.y.toFixed(3)}`).join(' '));
  near(e.area, 12.23 * 8.23, 1e-6, 'outside face');
  e.t.forEach(t => near(t, 0.23, 1e-9, 'edge thickness'));
  assert.strictEqual(e.gaps.length, 1); near(e.gaps[0].w, 2, 1e-9, 'window gap');
});
ok('Envelope › Pick: a gap wider than Bridge gaps opens the building (no outline round the rooms)', () => {
  const env = D.envelopesOf(D.fromLines(gapHouse(), { door: 1.2 }).walls, 1.5);
  assert(!env.some(e => Math.abs(e.area - 12.23 * 8.23) < 1e-3), 'not closed');
});
ok('Envelope › Pick: two buildings apart are two outlines, the larger first', () => {
  const env = D.envelopesOf(D.fromLines(rect(0, 0, 10, 8).concat(rect(20, 0, 26, 5)), { tExt: 0.23 }).walls, 5.5);
  assert.strictEqual(env.length, 2); near(env[0].area, 80, 1e-6); near(env[1].area, 30, 1e-6);
});
ok('Envelope › Pick: a real drawing\'s mess (doubled walls, a 50 mm pilaster, a site wall running off) still gives the one outline, and it builds', () => {
  const w = (x1, y1, x2, y2, t) => ({ a: { x: x1, y: y1 }, b: { x: x2, y: y2 }, t: t || 0.23, kind: 'external' });
  const walls = [
    w(0, 0.115, 12, 0.115), w(11.885, 0, 11.885, 8), w(12, 7.885, 0, 7.885), w(0.115, 8, 0.115, 0),   // outside face 12 × 8
    w(12, 7.885, 0, 7.885), w(0, 7.8865, 12, 7.8865, 0.225),                                       // the north wall twice, and again 1.5 mm off
    w(11.93, 3, 11.93, 3.4, 0.24),                                                                 // a pilaster 50 mm proud
    w(12, 6, 20, 6),                                                                               // a site wall running off the corner
    w(5, 0.23, 5, 7.77, 0.11),                                                                     // an inside wall
  ];
  const env = D.envelopesOf(walls, 5.5);
  assert.strictEqual(env.length, 1, env.map(e => e.area.toFixed(2)).join(','));
  const e = env[0], xs = e.outer.map(p => p.x), ys = e.outer.map(p => p.y);
  assert.strictEqual(e.outer.length, 4, JSON.stringify(e.outer));
  near(Math.min(...xs), 0, 1e-6); near(Math.max(...xs), 12, 1e-6); near(Math.min(...ys), 0, 1e-6); near(Math.max(...ys), 8, 1e-6);
  assert(e.t.every(t => t === 0.23), e.t.join(','));
  const r = W.envelopeFromOutline(e.outer.map(p => ({ x: p.x * 100, y: p.y * 100 })), { t: e.t });
  assert(r && r.walls.length === 4, 'builds');
});
ok('Envelope: walls only, inwards from the outside face; the inside walls drawn later split it into rooms', () => {
  const r = W.envelopeFromOutline([{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 1000, y: 800 }, { x: 0, y: 800 }], {});
  assert.strictEqual(r.walls.length, 4); assert.strictEqual(r.room, null);
  assert.strictEqual(AppState.planMarkup.rooms.length, 0, 'no room');
  assert(W.walls().every(w => w.kind === 'external' && w.t === 0.23));
  const xs = W.nodes().map(p => p.x).sort((a, b) => a - b); near(xs[0], 11.5, 1e-6, 'centreline 115 mm in');
  const made = W.addSegment({ x: 500, y: 11.5 }, { x: 500, y: 788.5 }, { t: 0.11, kind: 'internal' }, 1);
  W.rebuild({ newWalls: new Set(made) });
  const areas = AppState.planMarkup.rooms.map(m2).sort((a, b) => a - b);
  assert.strictEqual(areas.length, 2, areas.join(','));
  near(areas[0], (5 - 0.23 - 0.055) * (8 - 0.46), 1e-6);
});
ok('Envelope: Make the inside one room, per-edge thickness from the drawing, and a window in a gap', () => {
  const r = W.envelopeFromOutline([{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 1000, y: 800 }, { x: 0, y: 800 }],
    { room: true, t: [0.23, 0.28, 0.23, 0.28], gaps: [{ a: { x: 600, y: 11.5 }, b: { x: 800, y: 11.5 }, type: 'window' }] });
  assert(r.room, 'a room');
  near(m2(r.room), (10 - 0.56) * (8 - 0.46), 1e-6, 'inside the 230 / 280 walls');
  assert.strictEqual(r.openings, 1);
  const op = W.walls().flatMap(w => w.openings || [])[0]; assert.strictEqual(op.type, 'window'); near(op.w, 2, 1e-9);
});
ok('Draw: Room from a shape is never a remembered mode (old projects with it open in Rectangle)', () => {
  AppState.planMarkup.settings.walls = { drawMode: 'shape' };
  assert.strictEqual(W.settings().drawMode, 'rect');
  assert(!Object.values(W.DRAW_TOOLS).includes('roomshape'));
  AppState.planMarkup.settings.walls = { drawMode: 'envelope' };
  assert.strictEqual(W.drawTool(), 'envelope');
});

ok('Envelope edit: corners and sides move before the walls are built, the doors ride along', () => {
  const sq = { outer: [{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 1000, y: 800 }, { x: 0, y: 800 }], t: [0.23, 0.28, 0.23, 0.28],
    gaps: [{ a: { x: 400, y: 0 }, b: { x: 500, y: 0 }, type: 'door' }] };
  const e = W.envEditOf(sq);
  assert.notStrictEqual(e.outer[0], sq.outer[0], 'a copy: the found outline is left alone');
  assert.deepStrictEqual(e.gaps.map(g => [g.k, g.c, g.w]), [[0, 0.45, 100]]);
  // slide the top side 100 px up (the right of 0 → 1 is +y, so −100): the door goes with it
  W.envSlide(e, 0, e.outer.map(p => ({ ...p })), -100);
  assert.deepStrictEqual([e.outer[0], e.outer[1]], [{ x: 0, y: -100 }, { x: 1000, y: -100 }]);
  const g = W.envGapsOut(e)[0]; near(g.a.y, -100); near(g.a.x, 400); near(g.b.x, 500);
  // a corner on the top side at x = 600: the door stays on the left half, both halves keep 230 mm
  const i = W.envInsert(e, 0, { x: 600, y: -100 });
  assert.strictEqual(i, 1); assert.strictEqual(e.outer.length, 5);
  assert.deepStrictEqual(e.t, [0.23, 0.23, 0.28, 0.23, 0.28]);
  assert.strictEqual(e.gaps[0].k, 0); near(W.envGapsOut(e)[0].a.x, 400);
  // move that corner down: a step in the top side, the door still 1 m wide on its edge
  e.outer[1] = { x: 600, y: 0 };
  near(Math.hypot(W.envGapsOut(e)[0].b.x - W.envGapsOut(e)[0].a.x, W.envGapsOut(e)[0].b.y - W.envGapsOut(e)[0].a.y), 100, 1e-9);
  // take it out again: one top side, the door back on it
  assert(W.envRemove(e, 1)); assert.strictEqual(e.outer.length, 4); assert.strictEqual(e.t.length, 4);
  assert.strictEqual(e.gaps[0].k, 0);
  // the edited outline builds like a found one
  const r = W.envelopeFromOutline(e.outer, { t: e.t, gaps: W.envGapsOut(e) });
  assert(r && r.walls.length >= 4, 'walls built'); assert.strictEqual(r.openings, 1);
  // a triangle keeps its 3 corners
  const tri = W.envEditOf({ outer: [{ x: 0, y: 0 }, { x: 500, y: 0 }, { x: 0, y: 500 }], t: null });
  assert.strictEqual(W.envRemove(tri, 0), false); assert.strictEqual(tri.outer.length, 3);
});

console.log(`${n} passed`);
