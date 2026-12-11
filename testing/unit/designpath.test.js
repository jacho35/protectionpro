// DesignPath (frontend/js/design-path.js): the steps of the design path and the Next steps card, from a plan's data. Pure.
//   node testing/unit/designpath.test.js
const assert = require('assert'), path = require('path');
const D = require(path.join(__dirname, '../../frontend/js/design-path.js'));
let n = 0; const ok = (name, fn) => { fn(); n++; console.log('ok -', name); };
const room = (id, extra) => ({ id, name: id, points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }], ...extra });
const pm = (data, settings) => ({ floors: [{ id: 'f1', data: Object.assign({ rooms: [], elements: [], dxfs: [], scale: null }, data) }], settings: settings || {} });
const step = (m, id) => m.steps.find(s => s.id === id);

ok('an empty plan: every step not started, the first one is next', () => {
  const m = D.build(pm({}), {});
  assert.deepStrictEqual(m.steps.map(s => s.id), ['site', 'spaces', 'uses', 'services', 'studies']);
  assert.strictEqual(step(m, 'site').state, 'now');
  assert.strictEqual(m.next.id, 'site');
});

ok('scale set, rooms drawn, two without a use: Uses needs attention and is next', () => {
  const m = D.build(pm({ scale: { factor: 0.05 }, rooms: [room('a', { use: 'office' }), room('b'), room('c')] }), {});
  assert.strictEqual(step(m, 'site').state, 'done');
  assert.strictEqual(step(m, 'spaces').state, 'done');
  assert.strictEqual(step(m, 'uses').state, 'warn');
  assert.strictEqual(step(m, 'uses').count, 2);
  assert.strictEqual(m.next.id, 'uses');
  assert.ok(/2 rooms/.test(m.next.label));
});

ok('outdoor areas and fences are spaces but need no use', () => {
  const m = D.build(pm({ scale: { factor: 1 }, rooms: [room('car', { kind: 'outdoor' }), room('fence', { kind: 'fence' })] }), {});
  assert.strictEqual(step(m, 'spaces').state, 'done');
  assert.strictEqual(step(m, 'uses').state, 'done');
  assert.strictEqual(step(m, 'uses').count, 0);
});

ok('rooms and items on several floors are counted once each, and a plan with no floors list is one floor', () => {
  const shared = room('x', { use: 'office' });
  const p = { floors: [{ data: { rooms: [shared], elements: [{ type: 'bd_wap' }] } }, { data: { rooms: [shared, room('y', { use: 'office' })], elements: [] } }], settings: {} };
  const m = D.build(p, {});
  assert.strictEqual(m.counts.rooms, 2);
  assert.strictEqual(m.counts.aps, 1);
  const flat = D.build({ rooms: [room('z', { use: 'office' })], elements: [], settings: {} }, {});
  assert.strictEqual(flat.counts.rooms, 1);
});

ok('studies: lighting not run is next; a stale result asks for a rerun; WiFi and CCTV are live', () => {
  const base = { scale: { factor: 1 }, rooms: [room('a', { use: 'office' })], elements: [{ type: 'bd_wap' }, { type: 'bd_cctv' }] };
  let m = D.build(pm(base), { lightRows: () => [{ verdict: 'none' }] });
  assert.strictEqual(m.next.id, 'studies');
  assert.strictEqual(m.next.label, 'Run Lighting');
  assert.strictEqual(m.next.ws, 'lighting');
  m = D.build(pm(base), { lightRows: () => [{ verdict: 'Pass', stale: true }] });
  assert.strictEqual(m.next.label, 'Rerun Lighting');
  m = D.build(pm(base), { lightRows: () => [{ verdict: 'Pass', stale: false }] });
  assert.strictEqual(step(m, 'studies').state, 'done');
  assert.strictEqual(m.next, null);
});

ok('a study whose tab is off is not asked for', () => {
  const base = { scale: { factor: 1 }, rooms: [room('a', { use: 'office' })], elements: [{ type: 'bd_wap' }] };
  const m = D.build(pm(base), { vis: (ws) => ws !== 'wifi', lightRows: () => [] });
  assert.strictEqual(m.studies.length, 0);
  assert.strictEqual(step(m, 'studies').state, 'todo');
});

ok('solar: an array not sized is next, a sized one is done, a stale one asks for a rerun', () => {
  const roofs = [{ id: 'r1', array: true, use: true }, { id: 'r2', array: false }];
  const base = { scale: { factor: 1 }, rooms: [room('a', { use: 'office' })] };
  const set = { solar: { roofs } };
  let m = D.build(pm(base, set), {});
  assert.strictEqual(m.next.label, 'Run Solar PV');
  m = D.build(pm(base, set), { solarRun: { stale: false } });
  assert.strictEqual(m.next, null);
  m = D.build(pm(base, set), { solarRun: { stale: true } });
  assert.strictEqual(m.next.label, 'Rerun Solar PV');
  assert.strictEqual(step(m, 'services').state, 'done');
});

ok('Next steps card: headline from the counts, targets only for tabs that are on, none without results or devices', () => {
  const base = { scale: { factor: 1 }, rooms: [room('a', { use: 'office' })], elements: [{ type: 'bd_wap' }, { type: 'bd_wap' }] };
  const m = D.build(pm(base), {});
  const c = D.nextSteps('wifi', m, (ws) => ws !== 'lighting');
  assert.strictEqual(c.head, '2 access points placed');
  assert.deepStrictEqual(c.items.map(i => i.ws), ['cctv', 'quantities']);
  assert.strictEqual(D.nextSteps('cctv', m, () => true), null);
  assert.strictEqual(D.nextSteps('plan', m, () => true), null);
  // the PV arrays' card is on the Solar PV tab
  const sol = D.build(Object.assign(pm(base), { settings: { solar: { roofs: [{ array: true }] } } }), {});
  assert.match(D.nextSteps('solar', sol, () => true).head, /1 PV array laid out/);
  assert.strictEqual(D.nextSteps('plan', sol, () => true), null);
});

ok('fittings without a luminaire: Services needs attention and Next gives them one, only with Lighting on', () => {
  const base = { scale: { factor: 1 }, rooms: [room('a', { use: 'office' })], elements: [{ type: 'bd_light' }, { type: 'bd_light' }] };
  const m = D.build(pm(base), { bareLights: 2 });
  const sv = m.steps.find(s => s.id === 'services');
  assert.strictEqual(sv.state, 'warn');
  assert.match(sv.detail, /2 fittings without a luminaire/);
  assert.deepStrictEqual(m.next, { id: 'bare', label: 'Give 2 fittings a luminaire', ws: 'lighting' });
  const off = D.build(pm(base), { bareLights: 2, vis: (ws) => ws !== 'lighting' });
  assert.strictEqual(off.steps.find(s => s.id === 'services').state, 'done');
});

console.log(n + ' tests passed');
