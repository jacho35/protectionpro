// Project data in markup: ids that carry HTML are refused, component text in the calculation
// templates is escaped (security review 2026-12-22, C-05 / C-06 / C-10).
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert');
const js = f => fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'js', f), 'utf8');
const cut = (src, from, to) => { const a = src.indexOf(from); assert(a >= 0, from); return src.slice(a, src.indexOf(to, a)); };

const state = js('state.js'), props = js('properties.js'), collab = js('collab.js');
const ctx = vm.createContext({ console, Math, Number, String, Object, Array, JSON });
vm.runInContext(cut(state, 'function isPlainId', '\n}\n') + '\n}\n' + cut(state, 'function escHtml', '\n}\n') + '\n}\n', ctx);
const run = c => vm.runInContext(c, ctx);

// ids
for (const ok of ['bus_1', 'wire_12', 'cable-3', 7]) assert.strictEqual(ctx.isPlainId(ok), true, String(ok));
for (const bad of ['a"><g x="', "a'b", '<b>', 'a b', 'a&b', 'a\\b', '', null, undefined, ['<b>'], {}])
  if (bad !== '') assert.strictEqual(ctx.isPlainId(bad), false, String(bad));

run('var V = {' + cut(state, '_validateProjectData(data) {', '\n  },\n') + '\n  } };');
const V = ctx.V;
const comp = id => ({ id, type: 'bus', x: 0, y: 0, props: {} });
V._validateProjectData({ components: [comp('bus_1')], wires: [{ id: 'wire_1' }] });
assert.throws(() => V._validateProjectData({ components: [comp('a"><g x="')] }), /components\[0\] has an id/);
assert.throws(() => V._validateProjectData({ components: [], wires: [{ id: '<b>' }] }), /wires\[0\] has an id/);

// a hostile co-editor's ops
run(`var AppState = { components: new Map(), wires: new Map(), selectedIds: new Set(), readOnly: false };
var C = { peers: new Map(), _base: new Map(), _redraw() {}, _flash() {}, ${cut(collab, '_applyOpsNow(ops, from) {', '\n  },\n')}\n  } };`);
run(`C._applyOpsNow([
  { k: 'comp', id: 'a"><g x="', v: { id: 'a"><g x="' } },
  { k: 'comp', id: 'bus_1', v: { id: '<b>' } },
  { k: 'wire', id: '<b>', v: { id: '<b>' } },
  { k: 'comp', id: 'bus_2', v: { id: 'bus_2' } },
  { k: 'wire', id: 'wire_1', v: { id: 'wire_1' } }], 'c1')`);
assert.deepStrictEqual([...run('[...AppState.components.keys(), ...AppState.wires.keys()]')], ['bus_2', 'wire_1']);

// calculation templates: every component type, every prop hostile
const body = ['_escapedProps(comp) {', 'computePerUnit(rawComp) {', '_pvArraySummaryRows(p, acTotalKw) {', '_batterySummaryRows(props, inverterKva) {',
  '_staticLoadRatedAmps(props) {', 'renderCalcSteps(rawComp) {'].map(h => cut(props, '  ' + h, '\n  },\n') + '\n  },\n').join('');
run(`AppState.baseMVA = 100; var demandFactorOr1 = v => v ?? 1, DB_EL_STANDING_LIMIT = 0.3, inductionMotorXpp = p => p.x_pp || 0.2; var P = {${body}};`);
const EVIL = '<img src=x onerror=1>';
const keys = [...new Set([...body.matchAll(/(?:props|p)\.([a-z_0-9]+)/g)].map(m => m[1]))];
let printed = 0;
for (const type of ['utility', 'generator', 'transformer', 'cable', 'motor_induction', 'motor_synchronous', 'static_load', 'capacitor_bank', 'bus', 'solar_pv', 'wind_turbine', 'battery']) {
  for (const k of keys) for (const v of [EVIL, [EVIL], '3' + EVIL]) {
    const c = { id: 'x_1', type, props: { num_parallel: 2, rated_amps: 100, r_per_km: 0.1, x_per_km: 0.1, length_km: 1, rated_kva: 100, voltage_kv: 11, [k]: v } };
    for (const fn of ['renderCalcSteps', 'computePerUnit']) {
      let html;
      try { html = ctx.P[fn](c) || ''; } catch (e) { if (e instanceof assert.AssertionError) throw e; continue; }   // text where a number is needed: no markup made
      assert(!html.includes('<img'), `${fn} ${type}.${k} printed raw markup`);
      if (html.includes('&lt;img')) printed++;
    }
  }
}
assert(printed > 20, `the hostile values reach the templates (${printed})`);
// numbers print as before
const html = ctx.P.renderCalcSteps({ id: 't', type: 'transformer', props: { rated_mva: 10, voltage_hv_kv: 33, voltage_lv_kv: 11, z_percent: 8, vector_group: 'YNd1' } });
assert(html.includes('Vector Group: YNd1') && html.includes('HV: 33 kV') && html.includes('(8 / 100)'));

// drawing code escapes the ids it writes
for (const f of ['symbols.js', 'canvas.js', 'annotations.js'])
  assert(!/(?<!\[)data-(comp-|wire-)?id="\$\{(comp\.)?id\}"/.test(js(f)), `${f} writes a raw id`);
console.log(`markup-ids: ok (${printed} hostile values escaped)`);
