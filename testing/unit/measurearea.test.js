// Tests for the plan's Measure area (frontend/js/plan-engine.js: _polyArea, _polyCentroid, _polyLen closed,
// areaLabel, findMeasurementsAt on an area's closing side).
//   node testing/unit/measurearea.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const src = fs.readFileSync(path.join(__dirname, '../../frontend/js/plan-engine.js'), 'utf8');
const ctx = { AppState: { planMarkup: { measurements: [] } }, console };
vm.createContext(ctx);
vm.runInContext(src + '\nthis.PlanEngine = PlanEngine;', ctx);
const E = ctx.PlanEngine;
E.view = { zoom: 1, panX: 0, panY: 0 };

let n = 0; const ok = (name, fn) => { fn(); n++; console.log('ok', name); };
const near = (a, b, what) => assert(Math.abs(a - b) < 1e-6, `${what || ''} ${a} ≠ ${b}`);
const L = [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 10 }, { x: 10, y: 10 }, { x: 10, y: 30 }, { x: 0, y: 30 }];   // an L, 40×10 + 10×20

ok('the area of an outline is the same whichever way it was clicked', () => {
  near(E._polyArea(L), 600);
  near(E._polyArea(L.slice().reverse()), 600);
});
ok('an area perimeter includes the closing side; a line does not', () => {
  near(E._polyLen(L, true), 140);
  near(E._polyLen(L), 110);
});
ok('the label sits on the centroid of the shape', () => {
  const c = E._polyCentroid([{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 10 }, { x: 0, y: 10 }]);
  near(c.x, 10); near(c.y, 5);
});
ok('areas read in m² on a scaled plan, hectares from 10 000 m², px² on an unscaled one', () => {
  E.factor = () => 0.5;   // 0.5 m per world unit
  assert.strictEqual(E.areaLabel(600), '150.0 m²');
  assert.strictEqual(E.areaLabel(40), '10.00 m²');
  assert.ok(E.areaLabel(50000).startsWith('1.250 ha'));
  E.factor = () => null;
  assert.strictEqual(E.areaLabel(600), '600 px²');
});
ok('an area is picked on its closing side; a line is not', () => {
  const area = { id: 'a', area: true, points: L }, line = { id: 'l', points: L };
  ctx.AppState.planMarkup.measurements = [area];
  assert.strictEqual(E.findMeasurementsAt({ x: 0, y: 15 }, 2).length, 1);
  ctx.AppState.planMarkup.measurements = [line];
  assert.strictEqual(E.findMeasurementsAt({ x: 0, y: 15 }, 2).length, 0);
});

console.log(`${n} passed`);
