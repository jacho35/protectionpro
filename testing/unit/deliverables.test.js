// Build deliverables: which floor plan sheets are made, their scale, and what the bill shows unless asked.
//   node testing/unit/deliverables.test.js
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert');
const J = f => fs.readFileSync(path.join(__dirname, '../../frontend/js', f), 'utf8');
const el = (type, id) => ({ id, type, props: {} });
const pm = { settings: { domain: 'building' }, layers: [
  { id: 'b_power', name: 'Power', discipline: 'building', visibleElementTypes: ['bd_db', 'bd_riser'], routeTypes: ['feeder'], trenchTypes: [] },
  { id: 'b_circuits', name: 'Final circuits', discipline: 'building', visibleElementTypes: ['bd_db', 'bd_socket'], routeTypes: ['circuit'], trenchTypes: [] },
  { id: 'b_lighting', name: 'Lighting', discipline: 'building', visibleElementTypes: ['bd_light'], routeTypes: ['lighting_ckt'], trenchTypes: [] },
  { id: 'b_containment', name: 'Containment', discipline: 'building', visibleElementTypes: ['bd_riser'], routeTypes: ['conduit'], trenchTypes: [] }],
floors: [{ id: 'f1', name: 'First', level: 1, data: { elements: [el('bd_light', 'l1')], routes: [], trenches: [] } },
  { id: 'g', name: 'Ground', level: 0, data: { elements: [el('bd_db', 'd'), el('bd_riser', 'r'), el('bd_light', 'l')], routes: [{ type: 'feeder' }], trenches: [] } }] };
const ctx = { console, AppState: { planMarkup: pm, _stashActiveFloor() {}, readOnly: false } };
vm.createContext(ctx); vm.runInContext(J('plan-layers.js').replace('const PlanLayers', 'var PlanLayers') + J('deliverables.js').replace('const Deliverables', 'var Deliverables'), ctx);
const D = ctx.Deliverables, names = () => D.sheets().map(s => `${s.floor.name} ${s.layer.id} ${s.no}`).join(', ');
// lowest floor first; a board or riser alone makes no sheet of its own on the layers that share it
assert.strictEqual(names(), 'Ground b_power 1, Ground b_lighting 1, First b_lighting 2');
assert.deepStrictEqual([...D.sheets()[1].els.map(e => e.type)], ['bd_db', 'bd_light']);        // the lighting sheet shows the board too
pm.layers[2].visible = false; assert.strictEqual(names(), 'Ground b_power 1'); delete pm.layers[2].visible;
// a cable type on two layers makes a sheet for the first only; trenches for the layer that lists most of them
const keep = [pm.layers, pm.floors, pm.settings];
pm.settings = {}; pm.layers = [['lv', ['kiosk'], ['lv'], ['LV/SL']], ['trenching', [], [], ['MV', 'LV/SL', 'FI']], ['loads', ['load:pump'], ['loadfeed', 'lv'], []]].map(([id, v, r, t]) => ({ id, name: id, discipline: id, visibleElementTypes: v, routeTypes: r, trenchTypes: t }));
pm.floors = [{ id: 's', name: 'Site', level: 0, data: { elements: [], routes: [{ type: 'lv' }], trenches: [{ excType: 'LV/SL' }] } }];
assert.strictEqual(names(), 'Site lv 1, Site trenching 1'); [pm.layers, pm.floors, pm.settings] = keep;
// catching an export leaves the PDF library as it was, also when the export fails
(async () => {
  const lib = { jsPDF: function () { this.output = () => 'pdf'; Object.assign(this, lib.jsPDF.API); } }; lib.jsPDF.API = {}; ctx.window = { jspdf: lib };
  assert.strictEqual(await D.capture(() => { new ctx.window.jspdf.jsPDF({}).save('x.pdf'); }), 'pdf');
  await assert.rejects(D.capture(() => { throw new Error('x'); }));
  assert.strictEqual(ctx.window.jspdf, lib); assert.strictEqual('save' in lib.jsPDF.API, false);
})().catch(e => { console.error(e); process.exit(1); });
// the largest standard scale that fits
assert.strictEqual(D.scaleFor(30, 20, 315, 210), 100); assert.strictEqual(D.scaleFor(32, 20, 315, 210), 200); assert.strictEqual(D.scaleFor(6, 4, 315, 210), 20);
assert.strictEqual(D.scaleFor(9000, 100, 315, 210), 29000);
// rates are never printed unless chosen, whatever the file says
assert.strictEqual(D.cfg().price, 'none'); ctx.AppState.deliverables = { price: 'everything' }; assert.strictEqual(D.cfg().price, 'none');
assert.strictEqual(D.t('In ≥ 5 – “ok” 2.5 mm² Ω …'), 'In >= 5 - "ok" 2.5 mm² ohm ...');
// a floor in parts: one part when it fits, else overlapping parts that cover the whole drawing
assert.strictEqual(D.partsOf(30, 20, 100, 318, 220).length, 1);
const parts = D.partsOf(75, 24, 100, 318, 220); assert.strictEqual(parts.length, 6);
assert(parts[0].x - 159 <= -375 && parts[2].x + 159 >= 375); assert.strictEqual(parts[1].x - parts[0].x, 308);
assert.strictEqual(D.cfg().planScale, 0); ctx.AppState.deliverables = { planScale: 77 }; assert.strictEqual(D.cfg().planScale, 0);
// the bill reads what a fitting is from its props
vm.runInContext(J('rates.js').replace(/^const Rates/m, 'var Rates'), ctx);
const k = (type, props) => ctx.Rates.planElementItem({ type, props }).key;
assert.strictEqual(k('bd_socket', { outlets: 'single', weatherproof: true }), 'EQ-SOCKET-SINGLE-WP'); assert.strictEqual(k('bd_socket', { outlets: 'double' }), 'EQ-SOCKET-DOUBLE');
assert.strictEqual(k('bd_light', { kind: 'batten' }), 'EQ-LIGHT-BATTEN'); assert.strictEqual(k('bd_switch', { gangs: '2', kind: '2way' }), 'EQ-SWITCH-2G-2WAY');
assert.strictEqual(ctx.Rates.planElementItem({ type: 'bd_light', kind: 'wall' }).key, 'EQ-LIGHT-WALL');      // the catalogue passes them flat
// characters the built-in PDF fonts do not have
vm.runInContext(J('vectorpdf.js').replace(/^const PdfText/m, 'var PdfText'), ctx);
assert.strictEqual(ctx.PdfText.clean('Ib ≤ In → 2.5 mm² – 10 Ω •'), 'Ib <= In -> 2.5 mm² – 10 ohm •');
console.log('ok   deliverables: sheets, scales and prices');
