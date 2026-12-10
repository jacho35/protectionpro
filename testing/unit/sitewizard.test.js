// SiteWizard (frontend/js/site-wizard.js): the layout and the summary of the Site wizard. Pure.
//   node testing/unit/sitewizard.test.js
const assert = require('assert'), path = require('path');
const W = require(path.join(__dirname, '../../frontend/js/site-wizard.js'));
let n = 0; const ok = (name, fn) => { fn(); n++; console.log('ok -', name); };
const spec = (extra) => Object.assign({ site: { w: 120, d: 80, fence: true }, buildings: [{ name: 'Office', w: 30, d: 15, floors: 2, roof: 'flat' }], areas: [{ name: 'Car park', kind: 'carpark', w: 40, d: 25 }], pv: [] }, extra);
const overlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.d && b.y < a.y + a.d;
const all = (L) => [].concat(L.buildings, L.areas, L.pv);

ok('shapes are placed left to right inside the site, 5 m margin, 5 m gap', () => {
  const L = W.layout(spec());
  assert.deepStrictEqual([L.buildings[0].x, L.buildings[0].y], [5, 5]);
  assert.deepStrictEqual([L.areas[0].x, L.areas[0].y], [40, 5]);          // 5 + 30 + 5
  assert.strictEqual(L.grown, false);
  assert.strictEqual(L.floors, 2);
});

ok('a row that does not fit wraps to the next row', () => {
  const L = W.layout(spec({ areas: [{ name: 'A', kind: 'yard', w: 70, d: 20 }, { name: 'B', kind: 'yard', w: 70, d: 20 }] }));
  assert.strictEqual(L.areas[0].y, 5);
  assert.ok(L.areas[1].y > 5, 'second area on a lower row');
  assert.ok(L.areas[1].x === 5, 'back at the margin');
});

ok('nothing overlaps and everything is inside the fence, even when the site had to grow', () => {
  const s = spec({ site: { w: 60, d: 30, fence: true }, buildings: [{ name: 'A', w: 30, d: 15, floors: 1 }, { name: 'B', w: 30, d: 15, floors: 1 }], areas: [{ name: 'C', kind: 'carpark', w: 40, d: 25 }], pv: [{ name: 'PV', w: 100, d: 40 }] });
  const L = W.layout(s), it = all(L);
  assert.strictEqual(L.grown, true);
  for (const a of it) { assert.ok(a.x >= 5 && a.y >= 5 && a.x + a.w <= L.site.w - 5 && a.y + a.d <= L.site.d - 5, a.name + ' inside'); }
  for (let i = 0; i < it.length; i++) for (let j = i + 1; j < it.length; j++) assert.ok(!overlap(it[i], it[j]), it[i].name + ' / ' + it[j].name);
});

ok('bad numbers fall back to defaults; floors are whole numbers of at least one', () => {
  const L = W.layout(spec({ buildings: [{ name: 'X', w: 'abc', d: -3, floors: 0.2 }] }));
  assert.strictEqual(L.buildings[0].w, 20); assert.strictEqual(L.buildings[0].d, 15); assert.strictEqual(L.buildings[0].floors, 1);
});

ok('a gable roof stays gable, anything else is flat; the fence can be left out', () => {
  assert.strictEqual(W.layout(spec({ buildings: [{ name: 'G', roof: 'gable' }, { name: 'F', roof: 'x' }] })).buildings.map(b => b.roof).join(), 'gable,flat');
  assert.strictEqual(W.layout(spec({ site: { w: 100, d: 80, fence: false } })).site.fence, false);
});

ok('the summary lists the site, floors, each building, area and PV array', () => {
  const lines = W.summary(spec({ pv: [{ name: 'Field', w: 60, d: 40 }], studies: { rooms: true, roofs: true } }));
  assert.ok(/^Site 120 m x 80 m with a perimeter fence/.test(lines[0]));
  assert.ok(/2 floors: Ground, First floor/.test(lines[1]));
  assert.ok(lines.some(l => /^Office: 30 x 15 m, 2 floors, flat roof for Solar, one room per floor/.test(l)));
  assert.ok(lines.some(l => /^Car park \(Car park\)/.test(l)));
  assert.ok(lines.some(l => /^Field \(ground PV array\)/.test(l)));
});

console.log(n + ' tests passed');
