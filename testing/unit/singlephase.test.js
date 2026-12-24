// Single-phase sub-boards, the Annex C factor on feeders, and a DXF placed in line with another floor.
// node testing/unit/singlephase.test.js
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert');
const J = (f) => fs.readFileSync(path.join(__dirname, '../../frontend/js', f), 'utf8');
const comps = new Map(), wires = [];
const ctx = { console, AppState: { components: comps, planMarkup: null }, document: { addEventListener() {}, getElementById: () => null }, window: {},
  demandFactorOr1: (v) => (v == null || v === '' ? 1 : Number(v)),
  wayIs3: (w) => w.poles === '3P' || w.poles === '4P' || w.phase === 'RWB', wayIsLL: (w) => w.poles === '2P' && ['RW', 'WB', 'BR'].includes(w.phase),
  Components: { topologyWires: () => wires, _deviceRatingA: (d) => d.props.a }, CableLib: { byId: () => null, byName: () => null },
  DBSchedule: { newWay: (i, o) => ({ id: 'w' + Math.random(), way: String(i + 1), ...o }) } };
vm.createContext(ctx);
vm.runInContext(J('dbfeeders.js').replace(/^const DBFeeders/m, 'var DBFeeders'), ctx);
const F = ctx.DBFeeders;
const board = (id, p = {}) => comps.set(id, { id, type: 'distribution_board', props: { name: id, voltage_kv: 0.4, circuits: [], ...p } }).get(id);
const feed = (a, b, amps) => { const c = 'cb' + b; comps.set(c, { id: c, type: 'cb', props: { a: amps } });
  wires.push({ fromComponent: a, fromPort: 'out', toComponent: c, toPort: 'in' }, { fromComponent: c, fromPort: 'out', toComponent: b, toPort: 'in' }); };
const main = board('MAIN'); board('F1'); feed('MAIN', 'F1', 200);
for (let i = 0; i < 12; i++) { board('A' + i, { rated_kva: 10, supply_phase: 'RWB'[i % 3], housing_unit: 'yes' }); feed('F1', 'A' + i, 60); }
F.syncAll();
const way = (b, s) => comps.get(b).props.circuits.find(w => w.feedsDbId === s), near = (a, b, t = .01) => assert(Math.abs(a - b) <= t * b, `${a} is not ${b}`);
let w = way('F1', 'A1');
assert.deepStrictEqual([w.poles, w.phase, w.breaker_a, w.downstream_kva], ['1P', 'W', 60, 10]); near(w.downstream_a, 43.3);
w = way('MAIN', 'F1'); assert.deepStrictEqual([w.poles, w.phase], ['3P', 'RWB']); near(w.downstream_kva, 120); near(w.downstream_a, 173.2);
console.log('ok   an apartment feeder is single phase at 230 V; the floor feeder stays three phase');
main.props.housing_diversity = 'annex_c'; F.syncAll(); w = way('MAIN', 'F1');
near(w.downstream_kva, 120 * .57); near(w.downstream_a, 173.2 * .57); near(way('F1', 'A1').downstream_a, 43.3); near(F.annexC(12), .438);
console.log('ok   Annex C: 4 units a phase take 0.57, one apartment its full demand');
comps.get('A3').props.supply_phase = 'W'; F.syncAll(); w = way('MAIN', 'F1');
assert.strictEqual(way('F1', 'A3').phase, 'W'); near(w.downstream_a, 50 * .53 * 1000 / 230.94);
console.log('ok   an uneven spread is sized on the most loaded phase');
const a0 = comps.get('A0'); a0.props.circuits = [{ poles: '1P', phase: 'B' }, { poles: '2P', phase: 'W' }, { poles: '3P', phase: 'RWB' }];
assert(F.applySupply(a0)); assert.deepStrictEqual(a0.props.circuits.map(c => c.phase), ['R', 'R', 'RWB']); assert(!F.applySupply(a0)); assert(!F.applySupply(main));
console.log('ok   ways follow the supply phase; a three-phase way stays for the check to report');
way('F1', 'A2').poles = '2P'; F.syncAll(); assert.deepStrictEqual([way('F1', 'A2').poles, way('F1', 'A2').phase], ['2P', 'B']);
comps.get('A2').props.supply_phase = ''; F.syncAll(); assert.deepStrictEqual([way('F1', 'A2').poles, way('F1', 'A2').phase], ['3P', 'RWB']);
console.log('ok   a two-pole breaker is kept, and a board set back to three phase gets its three-phase feeder');
assert(!F.syncAll()); console.log('ok   a second pass changes nothing');
