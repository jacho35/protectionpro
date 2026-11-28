// Tests for frontend/js/plan-bdfireui.js pure parts + Create (no browser).  node testing/unit/bdfireui.test.js
const assert = require('assert');
global.escHtml = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
global.PlanBdFire = require('../../frontend/js/plan-bdfire.js');
global.PlanBdRules = require('../../frontend/js/plan-bdrules.js');
const U = require('../../frontend/js/plan-bdfireui.js');
let n = 0, gid = 0; const ok = (name, fn) => { fn(); n++; console.log('ok', name); };
const px = (x0, y0, x1, y1) => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
// scale factor 0.05 m per px: a 200 x 160 px room is 10 x 8 m
const mk = () => ({ scale: { factor: 0.05 }, activeFloorId: 'f1', settings: {}, elements: [], routes: [],
  rooms: [{ id: 'r1', name: 'Office', points: px(0, 0, 200, 160) }, { id: 'r2', name: 'Kitchen', kind: 'room', points: px(200, 0, 320, 120), lighting: { ceilH: 2.7 }, fire: { use: 'kitchen' } },
    { id: 'o1', name: 'Yard', kind: 'outdoor', points: px(400, 0, 500, 100) }] });

ok('buildInput: metres from px, outdoor areas left out, ceiling falls back to the lighting height, use drives the detector', () => {
  const pm = mk(), b = U.buildInput(pm);
  assert.strictEqual(b.input.rooms.length, 2);
  assert.deepStrictEqual(b.input.rooms[0].points[2], [10, 8]);
  assert.strictEqual(b.input.rooms[1].ceilH, 2.7); assert.strictEqual(b.input.rooms[0].ceilH, undefined);
  const r = PlanBdFire.design(b.input);
  assert.strictEqual(r.rooms.find(x => x.id === 'r2').detector, 'heat');
});

ok('buildInput: no scale and no rooms are reported', () => {
  assert(/scale/.test(U.buildInput({ rooms: [] }).error));
  assert(/No rooms/.test(U.buildInput({ scale: { factor: 1 }, rooms: [], settings: {} }).error));
});

ok('buildInput: zones and exits of another floor are left out; exits convert to metres', () => {
  const pm = mk(), st = U.settings(pm);
  st.zones.push({ id: 'z1', name: 'Z1', floor: 'f1', points: px(-10, -10, 400, 200) }, { id: 'z2', name: 'Z2', floor: 'f2', points: px(0, 0, 10, 10) });
  st.exits.push({ id: 'x1', floor: 'f1', x: 0, y: 80 }, { id: 'x2', floor: 'f2', x: 0, y: 0 });
  const b = U.buildInput(pm, st);
  assert.strictEqual(b.input.fireZones.length, 1); assert.deepStrictEqual(b.input.exits, [{ id: 'x1', x: 0, y: 4 }]);
});

ok('previewSvg: draws rooms, detectors, call points and exits; the engine result is proved', () => {
  const pm = mk(), st = U.settings(pm); st.exits.push({ id: 'x1', floor: 'f1', x: 0, y: 80 });
  const b = U.buildInput(pm, st), res = PlanBdFire.design(b.input), svg = U.previewSvg(b.input, res);
  assert(/^<svg /.test(svg)); assert((svg.match(/<polygon/g) || []).length >= 2);
  assert(svg.includes('Office') && svg.includes('Kitchen'));
  assert(res.devices.some(d => d.kind === 'call') && svg.includes('<rect'));
  assert.strictEqual(res.checks.filter(c => c.level === 'error').length, 0, JSON.stringify(res.checks.filter(c => c.level === 'error')));
});

ok('create: replaces only auto fire devices, converts to px, names and zones them, hand-placed ones stay', () => {
  const pm = mk(); const names = {};
  global.AppState = { planGenId: p => p + '_' + (++gid) };
  global.PlanMarkup = { nextName: t => t + '-' + (names[t] = (names[t] || 0) + 1), markDirty() {}, _snapshot() {} };
  global.PLAN_DEFS = { defaults: () => ({}) };
  pm.elements.push({ id: 'h1', type: 'bd_smoke', x: 5, y: 5, props: {} }, { id: 'old', type: 'bd_smoke', x: 9, y: 9, props: {}, auto: 'fire' });
  const st = U.settings(pm);
  st.zones.push({ id: 'z1', name: 'Zone A', floor: 'f1', points: px(-10, -10, 400, 200) });
  const b = U.buildInput(pm, st), res = PlanBdFire.design(b.input);
  const c = U.create(pm, res);
  assert.strictEqual(c, res.devices.length);
  assert(pm.elements.some(e => e.id === 'h1')); assert(!pm.elements.some(e => e.id === 'old'));
  const made = pm.elements.filter(e => e.auto === 'fire'); assert.strictEqual(made.length, c);
  const d0 = res.devices[0], e0 = made[0];
  assert(Math.abs(e0.x * 0.05 - d0.x) < 1e-6); assert.strictEqual(e0.props.zone, 'Zone A');
  U.create(pm, res); assert.strictEqual(pm.elements.filter(e => e.auto === 'fire').length, c, 'second Create replaces, never adds');
});

console.log(n + ' tests passed');
