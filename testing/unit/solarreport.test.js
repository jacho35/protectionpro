// Saved solar results and the out-of-date check (frontend/js/solar.js, no browser).   node testing/unit/solarreport.test.js
const assert = require('assert');
global.AppState = { planMarkup: { settings: {} } };
global.PlanMarkup = { markDirty() {} };
global.PV_PANELS = [{ id: 'p1', name: 'Panel 1', w: 550 }, { id: 'p2', name: 'Panel 2', w: 600 }];
global.PV_INVERTERS = [{ id: 'i1', name: 'Inverter 1' }];
const roofs = [{ id: 'r1', name: 'Main', points: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }], shape: 'gable', pitch: 25 }];
global.PlanSolar = { roofs: () => roofs, northAngle: () => 0 };
const Solar = require('../../frontend/js/solar.js');
let n = 0; const ok = (name, fn) => { fn(); n++; console.log('ok', name); };

ok('results are kept with the project, not on the object', () => {
  assert.strictEqual(Solar._res, null);
  assert.strictEqual(Solar.staleReasons(), null);                 // nothing calculated
  Solar.set('roofShape', 'plan'); Solar.set('location', 'Cape Town');
  Solar._res = { modules: 10, kwp: 5.5 };
  Solar._stamp();
  const st = AppState.planMarkup.settings.solar.results;
  assert.deepStrictEqual(st.res, { modules: 10, kwp: 5.5 });
  assert.strictEqual(st.inputs.module, 'Panel 1');
  assert(st.at > 0);
  assert.deepStrictEqual(Solar.staleReasons(), []);               // up to date
});
ok('a project loaded later shows the saved results', () => {
  const saved = JSON.parse(JSON.stringify(AppState.planMarkup));
  AppState.planMarkup = { settings: {} };
  assert.strictEqual(Solar._res, null);
  AppState.planMarkup = saved;
  assert.strictEqual(Solar._res.kwp, 5.5);
  assert.deepStrictEqual(Solar.staleReasons(), []);
});
ok('changes name what changed', () => {
  Solar.set('module', 'p2');
  roofs[0].pitch = 30;
  roofs.push({ id: 'r2', name: 'Garage', points: roofs[0].points, shape: 'flat' });
  const why = Solar.staleReasons();
  assert(why.includes('module changed'), why);
  assert(why.includes('Main changed'), why);
  assert(why.includes('Garage added'), why);
  assert(!why.some(w => /data changed/.test(w)), 'a new module is not also reported as changed module data');
  roofs.pop();
  Solar.set('perString', 12);
  assert(Solar.staleReasons().includes('string or protection settings changed'));
});
ok('diffSig handles a removed roof and the north', () => {
  const a = { cfg: {}, roofs: { x: { n: 'Shed', h: '1' } }, north: 0 }, b = { cfg: {}, roofs: {}, north: 12 };
  assert.deepStrictEqual(Solar.diffSig(a, b), ['north changed', 'Shed removed']);
  assert.deepStrictEqual(Solar.diffSig(null, b), []);
});
ok('clearing a check stays saved as cleared', () => {
  Solar._str = { items: [], strings: 2 };
  assert.strictEqual(AppState.planMarkup.settings.solar.results.str.strings, 2);
  Solar._str = null;
  assert.strictEqual(Solar._str, null);
});
ok('the report gives the average, best and worst kWh per day', () => {
  global.escHtml = s => String(s);
  const SR = require('../../frontend/js/solar-report.js');
  const months = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31].map((d, i) => ({ kwh: d * (i === 0 ? 50 : i === 5 ? 20 : 30) }));
  const r = { annual_kwh: months.reduce((a, m) => a + m.kwh, 0), months };
  const d = SR.daily(r);
  assert(Math.abs(d.avg - r.annual_kwh / 365) < 1e-9);
  assert.deepStrictEqual([d.best.month, d.worst.month], [0, 5]);
  assert(Math.abs(d.best.kwh - 50) < 1e-9 && Math.abs(d.worst.kwh - 20) < 1e-9);
  assert.strictEqual(SR.daily({ annual_kwh: 3650 }).avg, 10);
  assert.strictEqual(SR.daily({ annual_kwh: 3650 }).best, undefined);
  assert.strictEqual(SR.daily({}), null);
});
console.log(n + ' passed');
