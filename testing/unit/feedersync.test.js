// A board's outgoing busbar stays while a feeder leaves it through a drawn breaker; a new straight feeder takes its measured length.
// node testing/unit/feedersync.test.js
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert');
const src = fs.readFileSync(path.join(__dirname, '../../frontend/js/plan-sync.js'), 'utf8');
const comps = new Map(), wires = new Map();
const ctx = { console, window: {}, document: { addEventListener() {}, getElementById: () => null }, AppState: { components: comps, wires, removeComponent: (id) => comps.delete(id) } };
vm.createContext(ctx); vm.runInContext(src.replace(/^const PlanSync/m, 'var PlanSync'), ctx);
const S = ctx.PlanSync, C = (id, type, o) => comps.set(id, { id, type, props: {}, ...o }), W = (a, b) => wires.set(a + b, { fromComponent: a, toComponent: b });
const build = (...chain) => { comps.clear(); wires.clear(); C('db', 'distribution_board', { outBusId: 'bus' }); C('bus', 'bus', { busOwner: 'db' }); W('db', 'bus');
  chain.forEach((t, i) => { C('x' + i, t); W(i ? 'x' + (i - 1) : 'bus', 'x' + i); }); S._pruneEmptyOutBuses(); return comps.has('bus'); };
assert(build('cable')); assert(build('cb', 'cable')); assert(build('cb', 'ct', 'cable')); assert(build('fuse', 'cable')); console.log('ok   the busbar stays with a cable directly on it or behind a breaker, CT or fuse');
assert(!build()); assert(!build('cb')); assert(!build('static_load')); assert.strictEqual(comps.get('db').outBusId, null); console.log('ok   a busbar that feeds no cable is still removed');
assert(/if \(rf && lenM > 0\) cable\.props\.length_km = 0;/.test(src)); console.log('ok   a new feeder starts from its measured length');

C('b', 'bus', { props: { voltage_kv: 11 } }); const lv = { props: { voltage_kv: 0.4 } }, v = (kv, o) => { const q = { props: { voltage_kv: kv } }; S._busVoltage(q, o); return q.props.voltage_kv; };
assert.strictEqual(v(11, lv), 0.4); assert.strictEqual(v(0.42, lv), 0.42); assert.strictEqual(v(11, { props: { voltage_kv: 11 } }), 11); console.log("ok   a board's busbar runs at the board's voltage; a typed voltage stays");
