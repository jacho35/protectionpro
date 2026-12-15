// GA lists the schedule's energy meters (frontend/js/ga.js + dbmeters.js).
//   node testing/unit/gameters.test.js
const assert = require('assert'), fs = require('fs'), vm = require('vm'), path = require('path');
const JS = path.resolve(__dirname, '../../frontend/js') + '/';
const el = () => new Proxy(function () {}, { get: (t, k) => k === Symbol.toPrimitive ? () => '' : el(), set: () => true, apply: () => el() });
const ctx = { console, Map, Set, Math, JSON, Number, String, Array, Object, Promise, Date, parseFloat, isFinite,
  escHtml: x => String(x), localStorage: { getItem: () => null, setItem() {} },
  document: { getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, createElement: () => el(), body: el() }, navigator: {} };
ctx.globalThis = ctx; ctx.window = ctx; vm.createContext(ctx);
const load = f => vm.runInContext(fs.readFileSync(JS + f, 'utf8').replace(/^const (\w+) = /gm, 'var $1 = ').replace(/^module\.exports.*$/gm, ''), ctx, { filename: f });
ctx.AppState = { components: new Map(), project: {} };
for (const f of ['constants.js', 'dbmeters.js', 'ga.js']) load(f);
const GA = ctx.GA;
let n = 0; const ok = (name, fn) => { fn(); n++; console.log('ok -', name); };
const J = x => JSON.parse(JSON.stringify(x));

const board = (meters) => ({ id: 'db1', props: { name: 'DB1', voltage_kv: 0.4, meters, circuits: [
  { id: 'w1', way: '1', breaker_a: 20, curve: 'C', poles: '1P', phase: 'R', load_va: 2000, demand_factor: 1, meter: 'ma' },
  { id: 'w2', way: '2', breaker_a: 20, curve: 'C', poles: '1P', phase: 'W', load_va: 2000, demand_factor: 1, meter: 'ma' },
  { id: 'w3', way: '3', breaker_a: 16, curve: 'C', poles: '1P', phase: 'B', load_va: 1000, demand_factor: 1 }] } });
const M = (o) => Object.assign({ type: 'kwh', mount: 'din', conn: 'direct63', system: '1P2W' }, o);

ok('no meters: items unchanged', () => {
  const keys = GA.items(board(undefined)).map(i => i.key);
  assert.deepStrictEqual(J(keys), ['inc', 'way:w1', 'way:w2', 'way:w3']);
});
ok('way meter follows its last way, incomer meter follows the incomer', () => {
  const b = board([M({ id: 'ma', tag: 'M1', scope: 'group', group_mode: 'subbus' }), M({ id: 'mi', tag: 'M2', scope: 'incomer', type: 'multifunction' })]);
  const it = GA.items(b);
  assert.deepStrictEqual(J(it.map(i => i.key)), ['inc', 'mtr:mi', 'way:w1', 'way:w2', 'mtr:ma', 'way:w3']);
  assert.strictEqual(it.find(i => i.key === 'mtr:ma').modules, 4);
  assert.strictEqual(it.find(i => i.key === 'mtr:mi').role, 'meter');
});
ok('door meters take no rail but are listed and count heat', () => {
  const b = board([M({ id: 'ma', tag: 'M1', scope: 'way', mount: 'door96' })]);
  const m = GA.items(b).find(i => i.key === 'mtr:ma');
  assert.ok(m && m.form === 'door' && m.modules === 0 && m.heat > 0);
  const L = GA.layout(b), L0 = GA.layout(board(undefined));
  assert.strictEqual(L.usedModules, L0.usedModules);
  assert.ok(L.heat > L0.heat);
  assert.ok(L.items.some(i => i.key === 'mtr:ma'));
});
ok('pulse meter is 2 modules', () => {
  const it = GA.items(board([M({ id: 'ma', tag: 'M1', scope: 'way', type: 'pulse' })]));
  assert.strictEqual(it.find(i => i.key === 'mtr:ma').modules, 2);
});
ok('layout counts meters in the heat and the device list', () => {
  const a = GA.layout(board(undefined)), b = GA.layout(board([M({ id: 'ma', tag: 'M1', scope: 'way' })]));
  assert.ok(b.heat > a.heat, 'heat ' + a.heat + ' -> ' + b.heat);
  assert.ok(b.items.some(i => i.key === 'mtr:ma'));
});
console.log(n + ' passed');
