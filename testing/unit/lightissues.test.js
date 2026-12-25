// Issues list: rooms with lights but no target, a luminaire per kind of fitting, the swing bus warning.
//   node testing/unit/lightissues.test.js
const assert = require('assert'), fs = require('fs'), path = require('path'), vm = require('vm');
const JS = path.join(__dirname, '../../frontend/js/'); let n = 0; const ok = async (name, fn) => { await fn(); n++; console.log('ok', name); };
const sq = (x, y) => [{ x, y }, { x: x + 9, y }, { x: x + 9, y: y + 9 }, { x, y: y + 9 }], inP = (p, P) => p.x >= P[0].x && p.x <= P[2].x && p.y >= P[0].y && p.y <= P[2].y;
function world(rooms, elements, lib = {}) {
  const asked = [], fl = { id: 'f1', name: 'Ground', data: { rooms, elements } }, el = { style: {}, classList: { toggle() {}, add() {}, remove() {} }, addEventListener() {}, querySelector: () => null, querySelectorAll: () => [] };
  const ctx = vm.createContext({ console, setTimeout: () => 0, clearTimeout() {}, setInterval() {}, escHtml: String, window: {}, localStorage: { getItem: () => null, setItem() {} }, document: { getElementById: () => el, querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, createElement: () => el },
    UI: { toast() {}, alert: async t => { asked.push(t); }, confirm: async t => { asked.push(t); return ctx.answer; } }, answer: true, PLAN_DEFS: { element: () => ({ group: 'Lighting' }) },
    PhotoLib: { get: id => lib[id] || null, list: () => Object.values(lib) }, PlanEngine: { _pointInPoly: inP, requestDraw() {} }, PlanMarkup: { selectedIds: new Set(), snapshot() {}, markDirty() {}, refreshProps() {} },
    AppState: { planMarkup: { rooms, elements, settings: {}, floors: [fl], activeFloorId: 'f1' }, planFloors: () => [fl], planAllElements: () => elements, components: new Map(), wires: new Map() } });
  for (const f of ['room-uses.js', 'roomlighting.js', 'roomcalc.js', 'lightws.js', 'issues.js']) vm.runInContext(fs.readFileSync(JS + f, 'utf8').replace(/^const (\w+) = /gm, 'var $1 = '), ctx);
  ctx.Issues._vis = w => w === 'lighting'; ctx.Issues.label = () => 'Lighting'; ctx.LightingWS.liveKick = null; ctx.asked = asked;
  ctx.list = () => { const o = []; ctx.Issues._lighting(o); return o; }; return ctx;
}
const light = (id, x, props) => ({ id, type: 'bd_light', x, y: 5, props });
const LIB = { a: { id: 'a', name: 'Disc 18W', watts: 18, sizeM: { length: 0.25, width: 0.25 } }, b: { id: 'b', name: 'LP 24W', watts: 24, sizeM: { length: 1.2, width: 0.1 } }, w: { id: 'w', name: 'Round bulkhead', watts: 12, sizeM: { length: 0.28, width: 0.28 } } };
(async () => {
  await ok('a room with lights and no target is an issue; one with a task, a use or no lights is not', () => {
    const R = [{ id: 'r1', name: 'Lobby', points: sq(0, 0) }, { id: 'r2', name: 'Store', points: sq(10, 0), lighting: { task: 'gen_store' } }, { id: 'r3', name: 'Shaft', points: sq(20, 0) }, { id: 'r4', name: 'X', points: sq(30, 0), use: 'office' }];
    const q = world(R, [light('1', 5, { photoId: 'a' }), light('2', 15, { photoId: 'a' }), light('4', 35, { photoId: 'a' })], LIB).list().filter(i => /notarget/.test(i.key));
    assert.strictEqual(q.length, 1); assert.match(q[0].text, /^1 room has lights but no light target.*Lobby$/);
  });
  await ok('targets are set only after the user agrees, and never for a name that says nothing', async () => {
    const R = [{ id: 'r1', name: 'Lobby', points: sq(0, 0) }, { id: 'r2', name: 'Room 7', points: sq(10, 0) }], W = world(R, [light('1', 5, { photoId: 'a' }), light('2', 15, { photoId: 'a' })], LIB);
    W.answer = false; assert.strictEqual(await W.RoomLighting.offerTargets('f1'), 0); assert.ok(!R[0].lighting);
    W.answer = true; assert.strictEqual(await W.RoomLighting.offerTargets('f1'), 1); assert.strictEqual(R[0].lighting.task, 'gen_lobby'); assert.ok(!R[1].lighting); assert.match(W.asked[1], /Choose these yourself: Room 7/);
  });
  await ok('each kind of fitting gets its own luminaire', () => {
    const E = [light('1', 1, { kind: 'ceiling' }), light('2', 2, { kind: 'wall' }), light('3', 3, { kind: 'batten' })], W = world([], E, LIB);
    assert.strictEqual(W.LightingWS.fixBare(), 3); assert.deepStrictEqual(E.map(e => e.props.photoId), ['a', 'w', 'b']);
  });
  await ok('no suitable luminaire: no button, nothing changed', () => {
    const E = [light('1', 1, { kind: 'wall' }), light('2', 2, { kind: 'batten' })], W = world([], E, { a: LIB.a }), q = W.list().filter(i => /bare/.test(i.key));
    assert.strictEqual(q.length, 2); assert.ok(q.every(i => !i.act)); assert.strictEqual(W.LightingWS.fixBare(), 0); assert.ok(E.every(e => !e.props.photoId));
  });
  await ok('the luminaire already used on that kind comes first', () => {
    const E = [light('1', 1, { kind: 'wall', photoId: 'a' }), light('2', 2, { kind: 'wall' })], W = world([], E, LIB); W.LightingWS.fixBare('wall'); assert.strictEqual(E[1].props.photoId, 'a');
  });
  await ok('circuits that pass only when run alone make one line', () => {
    const W = world([], []); W.AppState.dbCheckResults = { ways: [1, 2, 3].map(k => ({ board_id: 'b' + (k % 2), way_id: 'w' + k, status: 'pass', description: 'Geyser', alone_only: k < 3 })) };
    const o = []; W.Issues._schedules(o); assert.strictEqual(o.length, 1); assert.match(o[0].text, /^2 circuits pass only if run alone \(2 boards/);
  });
  await ok('no swing bus warning when a utility is connected', () => {
    const src = fs.readFileSync(JS + 'components.js', 'utf8'); assert.match(src, /if \(!swingBus && !grid\)/);
  });
  console.log(`${n} passed`);
})().catch(e => { console.error(e); process.exit(1); });
