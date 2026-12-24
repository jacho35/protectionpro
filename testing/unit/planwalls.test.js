// Tests for frontend/js/plan-walls.js (walls → rooms, rooms → walls), no browser.
//   node testing/unit/planwalls.test.js
const assert = require('assert');

// minimal stand-ins for the app globals the module reads (1 px = 1 cm)
let seq = 1;
global.AppState = { planMarkup: { walls: [], wallNodes: [], rooms: [], settings: {}, _seq: 1 }, planGenId(p) { return `${p}_${seq++}`; } };
global.PlanEngine = {
  factor: () => 0.01, view: { zoom: 1 },
  _polyArea(p) { let s = 0; for (let i = 0; i < p.length; i++) { const a = p[i], b = p[(i + 1) % p.length]; s += a.x * b.y - b.x * a.y; } return Math.abs(s / 2); },
  requestDraw() {},
};
let rn = 0;
global.PlanMarkup = { selectedIds: new Set(), nextCounter: () => `Room ${++rn}`, snapshot() {}, markDirty() {}, refreshProps() {} };
global.UI = { toast() {} };
global.escHtml = (s) => String(s);
const W = require('../../frontend/js/plan-walls.js');

let n = 0; const ok = (name, fn) => { AppState.planMarkup = { walls: [], wallNodes: [], rooms: [], settings: {} }; fn(); n++; console.log('ok', name); };
const near = (a, b, tol, what) => assert(Math.abs(a - b) <= (tol || 1e-6), `${what || ''} ${a} ≠ ${b}`);
const m2 = (r) => PlanEngine._polyArea(r.points) * 1e-4;
const pm = () => AppState.planMarkup;

// The house of the design: 12 × 8 m, 230 mm outside, 110 mm inside; Lounge 0–5 m, Kitchen / Bed 1 / Bath on the right.
const house = () => {
  const ext = { t: 0.23, kind: 'external' }, int = { t: 0.11, kind: 'internal' };
  const seg = (x1, y1, x2, y2, p) => W.addSegment({ x: x1 * 100, y: y1 * 100 }, { x: x2 * 100, y: y2 * 100 }, p, 1);
  seg(0, 0, 12, 0, ext); seg(12, 0, 12, 8, ext); seg(12, 8, 0, 8, ext); seg(0, 8, 0, 0, ext);
  seg(5, 0, 5, 8, int); seg(5, 4.5, 12, 4.5, int); seg(8.5, 4.5, 8.5, 8, int);
};

ok('offsetPoly insets a square on every side', () => {
  const sq = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }];
  for (const p of [sq, sq.slice().reverse()]) {
    const r = W.offsetPoly(p, [10, 10, 10, 10]);
    near(PlanEngine._polyArea(r.pts), 80 * 80, 1e-6, 'inset area');
    const g = W.offsetPoly(p, [-10, -10, -10, -10]);
    near(PlanEngine._polyArea(g.pts), 120 * 120, 1e-6, 'outset area');
  }
});
ok('offsetPoly: an inset that does not fit is refused', () => {
  assert.strictEqual(W.offsetPoly([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }], [6, 6, 6, 6]), null);
});
ok('offsetPoly: two edges in line, different insets, make a step', () => {
  const p = [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }];
  const r = W.offsetPoly(p, [10, 20, 0, 0, 0]);
  assert.strictEqual(r.pts.length, 6); assert(r.src.includes(-1));
  near(PlanEngine._polyArea(r.pts), 100 * 100 - 50 * 10 - 50 * 20, 1e-6);
});
ok('the house: walls give four faces and four rooms with the clear inside areas', () => {
  house();
  const f = W.faces(pm().wallNodes, pm().walls);
  assert.strictEqual(f.length, 4);
  pm().rooms.push(...[[2.5, 4], [8, 2], [7, 6], [10, 6]].map(([x, y], i) => ({ id: 'r' + i, name: ['Lounge', 'Kitchen', 'Bed 1', 'Bath'][i], wall: true, points: [{ x: x * 100 - 1, y: y * 100 - 1 }, { x: x * 100 + 1, y: y * 100 - 1 }, { x: x * 100 + 1, y: y * 100 + 1 }] })));
  W.rebuild();
  const A = Object.fromEntries(pm().rooms.map(r => [r.name, m2(r)]));
  near(A.Lounge, 4.83 * 7.77, 1e-6, 'Lounge'); near(A.Kitchen, 6.83 * 4.33, 1e-6, 'Kitchen');
  near(A['Bed 1'], 3.39 * 3.33, 1e-6, 'Bed 1'); near(A.Bath, 3.33 * 3.33, 1e-6, 'Bath');
  assert.deepStrictEqual(W.roomsOn(W.walls().find(w => w.kind === 'internal').id).length, 2);
});
ok('a closed loop drawn with the Wall tool makes a room; a stub makes none', () => {
  const made = [];
  const s = (a, b) => made.push(...W.addSegment(a, b, { t: 0.11 }, 1));
  s({ x: 0, y: 0 }, { x: 300, y: 0 }); s({ x: 300, y: 0 }, { x: 300, y: 200 }); s({ x: 300, y: 200 }, { x: 0, y: 200 });
  let r = W.rebuild({ newWalls: new Set(made) }); assert.strictEqual(r.made.length, 0);
  s({ x: 0, y: 200 }, { x: 0, y: 0 });
  s({ x: 150, y: 100 }, { x: 150, y: 150 });   // a stub inside
  r = W.rebuild({ newWalls: new Set(made) });
  assert.strictEqual(r.made.length, 1);
  near(m2(pm().rooms[0]), 2.89 * 1.89, 1e-6);
});
ok('moving the wall between two rooms changes both (both rooms keep their names)', () => {
  house();
  pm().rooms.push({ id: 'L', name: 'Lounge', wall: true, points: [{ x: 240, y: 390 }, { x: 260, y: 390 }, { x: 250, y: 410 }] },
    { id: 'K', name: 'Kitchen', wall: true, points: [{ x: 790, y: 190 }, { x: 810, y: 190 }, { x: 800, y: 210 }] });
  W.rebuild();
  const w = W.walls().find(x => { const a = W.node(x.a), b = W.node(x.b); return a.x === 500 && b.x === 500 && Math.min(a.y, b.y) === 0; });
  const d = W.startMove(w, { x: 500, y: 100 });
  assert.strictEqual(d.p0.length, 3, 'the whole straight run 0–8 m moves (both halves of the T)');
  W.dragMove(d, { x: 560, y: 120 });
  near(m2(pm().rooms.find(r => r.id === 'L')), 5.43 * 7.77, 1e-6, 'Lounge grows');
  near(m2(pm().rooms.find(r => r.id === 'K')), 6.23 * 4.33, 1e-6, 'Kitchen shrinks');
});
ok('a wall crossing another splits both; a collinear wall is not doubled', () => {
  W.addSegment({ x: 0, y: 100 }, { x: 400, y: 100 }, { t: 0.11 }, 1);
  W.addSegment({ x: 200, y: 0 }, { x: 200, y: 300 }, { t: 0.11 }, 1);
  assert.strictEqual(W.walls().length, 4);
  W.addSegment({ x: 100, y: 100 }, { x: 300, y: 100 }, { t: 0.11 }, 1);
  assert.strictEqual(W.walls().length, 4);   // wholly on walls already there: nothing made, nothing split
});
ok('removing a corner between two walls joins them; a free end takes its wall', () => {
  W.addSegment({ x: 0, y: 0 }, { x: 100, y: 0 }, { t: 0.11 }, 1);
  W.addSegment({ x: 100, y: 0 }, { x: 200, y: 0 }, { t: 0.11 }, 1);
  assert.strictEqual(W.walls().length, 2);
  assert(W.removeNode(W.nodeAt({ x: 100, y: 0 }, 1)));
  assert.strictEqual(W.walls().length, 1); assert.strictEqual(W.nodes().length, 2);
  assert(W.removeNode(W.nodeAt({ x: 0, y: 0 }, 1)));
  assert.strictEqual(W.walls().length, 0); assert.strictEqual(W.nodes().length, 0);
});
ok('Make walls from rooms: the house drawn as clear rooms gets the same walls back, no area changes', () => {
  const R = (id, x0, y0, x1, y1) => ({ id, name: id, points: [{ x: x0 * 100, y: y0 * 100 }, { x: x1 * 100, y: y0 * 100 }, { x: x1 * 100, y: y1 * 100 }, { x: x0 * 100, y: y1 * 100 }] });
  const rooms = [R('Lounge', 0.115, 0.115, 4.945, 7.885), R('Kitchen', 5.055, 0.115, 11.885, 4.445), R('Bed 1', 5.055, 4.555, 8.445, 7.885), R('Bath', 8.555, 4.555, 11.885, 7.885)];
  pm().rooms.push(...rooms);
  const res = W.fromRooms(rooms, { tExt: 0.23, fin: 0 });
  assert.strictEqual(res.changed.length, 0, JSON.stringify(res.changed.map(c => [c.room.name, c.before, c.after])));
  assert(rooms.every(r => r.wall));
  assert.strictEqual(W.faces(pm().wallNodes, pm().walls).length, 4);
  const ts = new Set(W.walls().map(w => w.t)); assert(ts.has(0.11) && ts.has(0.23) && ts.size === 2, [...ts].join(','));
});
ok('Make walls from rooms: rooms drawn touching get an inside wall and shrink by half of it each', () => {
  const R = (id, x0, x1) => ({ id, name: id, points: [{ x: x0, y: 0 }, { x: x1, y: 0 }, { x: x1, y: 300 }, { x: x0, y: 300 }] });
  const rooms = [R('A', 0, 300), R('B', 300, 600)];
  pm().rooms.push(...rooms);
  const res = W.fromRooms(rooms, { tExt: 0.23, tInt: 0.11, fin: 0 });
  assert.strictEqual(res.changed.length, 2);
  near(m2(rooms[0]), 2.945 * 3, 1e-6, 'A');
});

ok('Make walls from rooms: hand-drawn rooms (±30 mm out) still give one wall graph with four rooms', () => {
  let rs = 7; const rnd = () => { rs = (rs * 9301 + 49297) % 233280; return (rs / 233280 - 0.5) * 6; };
  const R = (id, x0, y0, x1, y1) => ({ id, name: id, points: [{ x: x0 * 100 + rnd(), y: y0 * 100 + rnd() }, { x: x1 * 100 + rnd(), y: y0 * 100 + rnd() }, { x: x1 * 100 + rnd(), y: y1 * 100 + rnd() }, { x: x0 * 100 + rnd(), y: y1 * 100 + rnd() }] });
  const rooms = [R('Lounge', 0.115, 0.115, 4.945, 7.885), R('Kitchen', 5.055, 0.115, 11.885, 4.445), R('Bed 1', 5.055, 4.555, 8.445, 7.885), R('Bath', 8.555, 4.555, 11.885, 7.885)];
  pm().rooms.push(...rooms);
  const res = W.fromRooms(rooms, { tExt: 0.23, fin: 0 });
  assert.strictEqual(W.faces(pm().wallNodes, pm().walls).length, 4);
  assert(rooms.every(r => r.wall));
  for (const c of res.changed) assert(Math.abs(c.after - c.before) < 0.3, c.room.name);
});

ok('rooms detected one after another share walls (no doubled wall); an edited outside wall keeps its thickness', () => {
  const R = (id, x0, y0, x1, y1) => ({ id, name: id, points: [{ x: x0 * 100, y: y0 * 100 }, { x: x1 * 100, y: y0 * 100 }, { x: x1 * 100, y: y1 * 100 }, { x: x0 * 100, y: y1 * 100 }] });
  const L = R('Lounge', 0.115, 0.115, 4.945, 7.885);
  pm().rooms.push(L);
  W.regenerate([L], { tExt: 0.23, fin: 0 });
  assert.strictEqual(W.walls().length, 4);
  const top = W.walls().find(w => { const a = W.node(w.a), b = W.node(w.b); return Math.abs(a.y) < 1e-6 && Math.abs(b.y) < 1e-6; });
  top.t = 0.28; W.rebuild();                                  // the user thickens the Lounge's top wall
  const more = [R('Kitchen', 5.055, 0.115, 11.885, 4.445), R('Bed 1', 5.055, 4.555, 8.445, 7.885), R('Bath', 8.555, 4.555, 11.885, 7.885)];
  pm().rooms.push(...more);
  W.regenerate(more, { tExt: 0.23, fin: 0 });
  assert.strictEqual(W.faces(pm().wallNodes, pm().walls).length, 4);
  // the Lounge / Kitchen wall is one 110 mm wall, not the Lounge's old 230 mm outside wall beside a new one
  const xs = W.walls().filter(w => { const a = W.node(w.a), b = W.node(w.b); return Math.abs(a.x - b.x) < 1e-6 && a.x > 400 && a.x < 600; });
  assert(xs.length >= 1 && xs.every(w => w.t === 0.11 && Math.abs(W.node(w.a).x - 500) < 1e-6), JSON.stringify(xs));
  assert(W.walls().some(w => w.t === 0.28), 'the 280 mm wall is still there');
});

ok('outline of an L of two overlapping bands is the L’s perimeter (inner joins hidden)', () => {
  const R = (x0, y0, x1, y1) => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
  const segs = W.outlineOf([R(0, 0, 10, 2), R(8, 0, 10, 10)]);
  const len = segs.reduce((t, q) => t + Math.hypot(q[2] - q[0], q[3] - q[1]), 0);
  near(len, 40, 1e-6, 'perimeter');
});
ok('a door cuts the band; splitting and joining the wall keeps it in the same place, hinge and side', () => {
  W.addSegment({ x: 0, y: 0 }, { x: 600, y: 0 }, { t: 0.11 }, 1);
  const w = W.walls()[0];
  const op = W.addOpening(w, 'door', 4.5, 0.9);
  op.hinge = 1; op.side = -1;
  assert.strictEqual(W._shapes(0.01).polys.length, 2, 'two band pieces either side of the door');
  W.splitWall(w, { x: 200, y: 0 });                         // the door is now on the second piece (2–6 m)
  const w2 = W.walls().find(x => (x.openings || []).length);
  assert(w2 && w2 !== w); near(w2.openings[0].at, 2.5, 1e-9, 'at on the new wall');
  assert.strictEqual(w2.openings[0].hinge, 1); assert.strictEqual(w2.openings[0].side, -1);
  assert(W.removeNode(W.nodeAt({ x: 200, y: 0 }, 1)));       // join them again
  const back = W.walls().find(x => (x.openings || []).length);
  near(back.openings[0].at, 4.5, 1e-9, 'back at 4.5 m'); assert.strictEqual(back.openings[0].hinge, 1); assert.strictEqual(back.openings[0].side, -1);
  const G = W.geometry(); assert.strictEqual(G.doors.length, 1); near(Math.hypot(G.doors[0].leaf[1].x - G.doors[0].leaf[0].x, G.doors[0].leaf[1].y - G.doors[0].leaf[0].y), 90, 1e-9, 'leaf = width');
});
ok('Detect room’s door gaps become one door in the wall (the gap on each face is the same door)', () => {
  house();
  const n = W.addDoorsFromGaps([{ a: { x: 494.5, y: 600 }, b: { x: 494.5, y: 700 } }, { a: { x: 505.5, y: 600 }, b: { x: 505.5, y: 700 } }]);
  assert.strictEqual(n, 1);
  const w = W.walls().find(x => (x.openings || []).length);
  near(w.openings[0].w, 1, 1e-9); assert(Math.abs(W.node(w.a).x - 500) < 1e-6);
});
ok('re-made walls (rooms detected beside them) keep their doors', () => {
  const R = (id, x0, y0, x1, y1) => ({ id, name: id, points: [{ x: x0 * 100, y: y0 * 100 }, { x: x1 * 100, y: y0 * 100 }, { x: x1 * 100, y: y1 * 100 }, { x: x0 * 100, y: y1 * 100 }] });
  const L = R('Lounge', 0.115, 0.115, 4.945, 7.885); pm().rooms.push(L);
  W.regenerate([L], { tExt: 0.23, fin: 0 });
  const left = W.walls().find(w => Math.abs(W.node(w.a).x) < 1e-6 && Math.abs(W.node(w.b).x) < 1e-6);
  W.addOpening(left, 'window', 3, 1.2);
  const K = R('Kitchen', 5.055, 0.115, 11.885, 4.445); pm().rooms.push(K);
  W.regenerate([K], { tExt: 0.23, fin: 0 });
  const ops = W.walls().flatMap(w => (w.openings || []).map(o => ({ w, o })));
  assert.strictEqual(ops.length, 1); assert.strictEqual(ops[0].o.type, 'window');
  assert(Math.abs(W.node(ops[0].w.a).x) < 1e-6);
});

ok('the house outline is the outside perimeter plus every room’s, nothing inside the walls', () => {
  house();
  const len = W.geometry().outline.reduce((t, q) => t + Math.hypot(q[2] - q[0], q[3] - q[1]), 0) / 100;
  near(len, 2 * (12.23 + 8.23) + 2 * (4.83 + 7.77) + 2 * (6.83 + 4.33) + 2 * (3.39 + 3.33) + 2 * (3.33 + 3.33), 1e-6, 'outline m');
});

ok('drawing along a face: an open chain moves to one side with mitred corners; a closed one inwards (outside face) or outwards (inside face)', () => {
  const L = W.offsetChain([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }], 10, false);
  assert.deepStrictEqual(L.map(p => [Math.round(p.x), Math.round(p.y)]), [[0, 10], [90, 10], [90, 100]]);   // right of travel on screen
  const sq = [{ x: 0, y: 0 }, { x: 600, y: 0 }, { x: 600, y: 400 }, { x: 0, y: 400 }];
  for (const p of [sq, sq.slice().reverse()]) {                       // either way round
    near(PlanEngine._polyArea(W.offsetChain(p, 11.5, true)), 577 * 377, 1e-6, 'outside face: centreline inside');
    near(PlanEngine._polyArea(W.offsetChain(p, -11.5, true)), 623 * 423, 1e-6, 'inside face: centreline outside');
  }
});

// ─── the walls rework: walls never overlap, rooms always on walls ───
const R = (x0, y0, x1, y1) => [{ x: x0 * 100, y: y0 * 100 }, { x: x1 * 100, y: y0 * 100 }, { x: x1 * 100, y: y1 * 100 }, { x: x0 * 100, y: y1 * 100 }];
ok('walls never overlap: a wall along another (60 mm off) is not made; the part beyond it starts at its end', () => {
  W.addSegment({ x: 0, y: 0 }, { x: 400, y: 0 }, { t: 0.23 }, 1);
  assert.deepStrictEqual(W.addSegment({ x: 50, y: 6 }, { x: 350, y: 6 }, { t: 0.11 }, 1), []);
  const made = W.addSegment({ x: 200, y: 6 }, { x: 600, y: 6 }, { t: 0.11 }, 1);
  assert.strictEqual(made.length, 1);
  const w = W.byId(made[0]), a = W.node(w.a);
  assert.deepStrictEqual([a.x, a.y], [400, 0], 'the new piece joins the old wall at its end');
  assert.strictEqual(W.overlaps().length, 0);
  // two walls a whole thickness apart are two walls
  assert.strictEqual(W.addSegment({ x: 0, y: 40 }, { x: 400, y: 40 }, { t: 0.23 }, 1).length, 1);
});
ok('an end inside a wall band goes onto its centreline (a T, no stub in the wall)', () => {
  W.addSegment({ x: 0, y: 0 }, { x: 400, y: 0 }, { t: 0.23 }, 1);
  W.addSegment({ x: 200, y: 8 }, { x: 200, y: 300 }, { t: 0.11 }, 1);
  assert(W.nodes().some(n => n.x === 200 && n.y === 0), 'T node on the centreline');
  assert.strictEqual(W.walls().length, 3);
});
ok('a room from its outline: the corners are the inside, the walls outside; its area is the outline', () => {
  const rm = W.roomFromOutline(R(0, 0, 3, 4));
  near(m2(rm), 12, 1e-6, 'room area');
  assert.strictEqual(rm.wall, true); assert.strictEqual(W.walls().length, 4);
  const a = W.node(W.walls()[0].a); assert(a.x < 0 && a.y < 0, 'centreline outside the clicks');
});
ok('a room drawn against its neighbour (on its wall face) shares one wall; both areas exact', () => {
  W.roomFromOutline(R(0, 0, 3, 4));
  const r2 = W.roomFromOutline(R(3.23, 0, 6, 4));          // its left side on the first room's outside wall face
  assert.strictEqual(W.overlaps().length, 0, 'no stacked walls');
  assert.strictEqual(W.faces(pm().wallNodes, pm().walls).length, 2);
  near(m2(pm().rooms[0]), 12, 1e-6, 'first room'); near(m2(r2), 2.77 * 4, 1e-6, 'second room');
});
ok('rooms drawn 100 mm apart (less than a wall) end up on one wall, not two overlapping ones', () => {
  W.roomFromOutline(R(0, 0, 3, 4));
  W.roomFromOutline(R(3.1, 0, 6, 4));
  assert.strictEqual(W.overlaps().length, 0);
  assert.strictEqual(pm().rooms.filter(r => !r.open).length, 2);
});
ok('deleting the wall between two rooms makes one room; the larger keeps its name', () => {
  const a = W.roomFromOutline(R(0, 0, 3, 4), { name: 'Small' });
  const b = W.roomFromOutline(R(3.23, 0, 8, 4), { name: 'Big' });
  const shared = W.walls().filter(w => W.roomsOn(w.id).length === 2).map(w => w.id);
  assert(shared.length >= 1);
  W.deleteWalls(shared);
  // the walls left: the top and bottom of the two rooms meet in line with a node between; that is fine
  const r = W.rebuild();
  assert.strictEqual(pm().rooms.length, 1); assert.strictEqual(pm().rooms[0].name, 'Big');
  assert.strictEqual(r.merged.length, 1); assert.strictEqual(r.merged[0].drop, a); assert.strictEqual(pm().rooms[0], b);
});
ok('a room whose walls stop closing stays (open) and takes its face again when they close', () => {
  const rm = W.roomFromOutline(R(0, 0, 3, 4));
  const w = W.walls()[0], a = { ...W.node(w.a) }, b = { ...W.node(w.b) }, t = w.t;
  W.deleteWalls([w.id]);
  W.rebuild();
  assert.strictEqual(pm().rooms.length, 1); assert.strictEqual(rm.open, true); near(m2(rm), 12, 1e-6, 'last outline kept');
  W.addSegment(a, b, { t, kind: 'external' }, 1);
  W.rebuild();
  assert.strictEqual(rm.open, undefined); near(m2(rm), 12, 1e-6);
});
ok('a live drag never merges rooms', () => {
  W.roomFromOutline(R(0, 0, 3, 4)); W.roomFromOutline(R(3.23, 0, 8, 4));
  W.deleteWalls(W.walls().filter(w => W.roomsOn(w.id).length === 2).map(w => w.id));
  W.rebuild({ live: true });
  assert.strictEqual(pm().rooms.length, 2); assert(pm().rooms.some(r => r.open));
});
ok('a room keeps its face while a wall is dragged across its middle (matched by its walls, not its centre)', () => {
  const big = W.roomFromOutline(R(0, 0, 6, 4), { name: 'Big' });
  const small = W.roomFromOutline(R(6.23, 0, 7, 4), { name: 'Small' });
  W.rebuild();
  const w = W.walls().find(x => W.roomsOn(x.id).length === 2);
  const d = W.startMove(w, { x: (W.node(w.a).x + W.node(w.b).x) / 2, y: 200 });
  W.dragMove(d, { x: (W.node(w.a).x + W.node(w.b).x) / 2 - 500, y: 200 });   // 5 m left: past Big's old centre
  assert.strictEqual(pm().rooms.length, 2);
  assert(m2(small) > m2(big), 'Small is now the larger room and is still Small');
});
ok('opening an old project: stacked walls merge and free rooms get walls; areas listed', () => {
  // two walls drawn over each other (the bug) round a room on walls, and a free room beside it
  W.roomFromOutline(R(0, 0, 3, 4));
  const w = W.walls()[1];
  W._addRaw({ ...W.node(w.a), x: W.node(w.a).x + 5 }, { ...W.node(w.b), x: W.node(w.b).x + 5 }, { t: 0.11, kind: 'internal' }, 1e-6);
  pm().rooms.push({ id: 'free', name: 'Store', points: R(3.4, 0, 5, 4), color: null });
  assert(W.overlaps().length > 0);
  const rep = W._upgradeFloor();
  assert.strictEqual(W.overlaps().length, 0, 'no overlaps left');
  assert.strictEqual(rep.converted, 1); assert(rep.removed >= 1);
  assert(pm().rooms.every(r => r.wall && !r.open), 'every room on walls');
  near(m2(pm().rooms[0]), 12, 1e-6, 'the room on walls keeps its area');
  assert.strictEqual(W._upgradeFloor(), null, 'a second open changes nothing');
});
ok('the room outline keeps its corner order (edge-keyed settings stay on their edge)', () => {
  const rm = W.roomFromOutline(R(1, 1, 4, 3));
  const p0 = { ...rm.points[0] };
  W.rebuild();
  near(rm.points[0].x, p0.x, 1e-6); near(rm.points[0].y, p0.y, 1e-6);
  near(rm.points[0].x, 100, 1e-6); near(rm.points[0].y, 100, 1e-6);
});

// ─── part 3: edit the room, its walls follow ───
ok('a room corner maps to its wall corner, a room edge to the wall it runs along', () => {
  const rm = W.roomFromOutline(R(0, 0, 4, 3));
  const nd = W.roomCornerNode(rm, 0);
  assert(nd && Math.abs(nd.x - rm.points[0].x) < 20 && Math.abs(nd.y - rm.points[0].y) < 20, 'the wall corner next to the room corner');
  for (let i = 0; i < 4; i++) {
    const w = W.roomEdgeWall(rm, i), a = rm.points[i], b = rm.points[(i + 1) % 4], g = W._geo(w);
    assert(w, 'edge ' + i + ' has its wall');
    near(W._distSeg({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, g.a, g.b).d, 11.5, 1e-6, 'edge on the wall face');
  }
});
ok('dragging a room edge slides its wall: the room and its neighbour change together', () => {
  const a = W.roomFromOutline(R(0, 0, 4, 3), { name: 'A' }), b = W.roomFromOutline(R(4.23, 0, 8, 3), { name: 'B' });
  W.rebuild();
  const ei = a.points.findIndex((p, i) => { const q = a.points[(i + 1) % 4]; return Math.abs(p.x - q.x) < 1e-6 && p.x > 300; });
  const w = W.roomEdgeWall(a, ei);
  const d = W.startMove(w, { x: 400, y: 150 }); W.dragMove(d, { x: 450, y: 150 }); W.rebuild();
  near(m2(a), 4.5 * 3, 1e-6, 'A grows'); near(m2(b), 3.27 * 3, 1e-6, 'B shrinks');
});
ok('a wall drawn across a room splits it; the larger part keeps the room, the other is new', () => {
  const rm = W.roomFromOutline(R(0, 0, 6, 4), { name: 'Hall' });
  W.rebuild();
  const made = W.addSegment({ x: 302, y: -20 }, { x: 302, y: 420 }, { t: 0.11 }, 1);
  const r = W.rebuild({ newWalls: new Set(made) });
  assert.strictEqual(pm().rooms.length, 2); assert.strictEqual(r.made.length, 1);
  const other = r.made[0];
  assert(m2(rm) > m2(other), `Hall (${m2(rm).toFixed(2)}) is the larger part, not ${m2(other).toFixed(2)}`);
});
ok('deleting a room takes the walls only it had; the wall shared with a neighbour stays', () => {
  const a = W.roomFromOutline(R(0, 0, 4, 3), { name: 'A' }), b = W.roomFromOutline(R(4.23, 0, 8, 3), { name: 'B' });
  W.rebuild();
  const only = W.wallsOnlyOf([a.id]);
  const shared = W.walls().filter(w => W.roomsOn(w.id).length === 2).map(w => w.id);
  assert(only.length >= 3); assert(!only.some(id => shared.includes(id)), 'the shared wall is not taken');
  pm().rooms = pm().rooms.filter(r => r !== a); W.deleteWalls(only); W.rebuild();
  assert.strictEqual(pm().rooms.length, 1); assert(!b.open, 'B still closed'); near(m2(b), 3.77 * 3, 1e-6);
});


// Two apartments back to back: their L-shaped halls end at each other across the dividing wall. The hall's outline used to
// fail to offset (a short corner piece facing nothing), so it got no walls and the two halls became one room.
ok('fromRooms: an L-shaped hall round a bathroom keeps its walls', () => {
  const R = { Living: [[0, 0], [350, 0], [350, 720], [0, 720]], Hall: [[361, 0], [501, 0], [501, 249], [920, 249], [920, 349], [361, 349]], Bath: [[512, 0], [732, 0], [732, 238], [512, 238]],
    Laundry: [[743, 0], [920, 0], [920, 238], [743, 238]], 'Bed 1': [[361, 360], [651, 360], [651, 720], [361, 720]], 'Bed 2': [[662, 360], [920, 360], [920, 720], [662, 720]] };
  for (const m of [0, 1]) for (const [n, pts] of Object.entries(R)) pm().rooms.push({ id: `${m}${n}`, name: `${m} ${n}`, points: pts.map(([x, y]) => ({ x: m ? 943 + 920 - x : x, y })) });
  const area = new Map(pm().rooms.map(r => [r.name, m2(r)]));
  W.fromRooms(pm().rooms.slice(), { tExt: 0.23, tInt: 0.11, fin: 0 });
  assert.strictEqual(pm().rooms.length, 12);
  for (const r of pm().rooms) near(m2(r), area.get(r.name), 0.06, r.name);
  // the dividing wall runs past the end of the two halls (y 2.49 to 3.49 m), not only past the rooms beside them
  const mid = pm().walls.some(w => { const p = W.node(w.a), q = W.node(w.b); return Math.abs(p.x - 931.5) < 2 && Math.abs(q.x - 931.5) < 2 && Math.min(p.y, q.y) < 299 && Math.max(p.y, q.y) > 299; });
  assert(mid, 'no wall between the two halls');
});

console.log(`${n} passed`);
