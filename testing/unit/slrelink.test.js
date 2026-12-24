// Street lights when Auto layout makes the kiosks again: cables, circuits, ticks and Road plan feeds follow the kiosk in the same place.
//   node testing/unit/slrelink.test.js
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert');
const J = f => fs.readFileSync(path.join(__dirname, '../../frontend/js', f), 'utf8');
const pm = { settings: { slLayout: { feeds: ['k1', 'k2'] } }, elements: [], trenches: [], crossings: [],
  routes: [{ type: 'sl', fromId: 'k1', toId: 'p1', points: [{ x: 0, y: 0 }, { x: 50, y: 0 }] }, { type: 'sl', fromId: 'p1', toId: 'p2', points: [{ x: 50, y: 0 }, { x: 90, y: 0 }] }, { type: 'sl', fromId: 'k2', toId: 'p9', points: [{ x: 400, y: 0 }, { x: 450, y: 0 }] }] };
const ctx = { console, AppState: { planMarkup: pm, planAllElements: () => pm.elements }, PlanEngine: { factor: () => 0.5 }, escHtml: String,
  StreetLight: { data: null, circuits: [{ name: 'SL-K1-01', planKey: 'k1>p1', source: { kind: 'kiosk', id: 'row1' } }, { name: 'Gate', source: { kind: 'kiosk', id: 'row1' } }, { name: 'SL-K2-01', planKey: 'k2>p9', source: { kind: 'kiosk', id: 'row2' } }] },
  RoadPlan: { roads: [{ feed: { source: { kind: 'kiosk', id: 'row1' } } }] } };
vm.createContext(ctx); vm.runInContext(J('sl-layout-ui.js').replace('const SLLayoutUI', 'var SLLayoutUI'), ctx);
const S = ctx.SLLayoutUI, C = ctx.StreetLight.circuits;
const old = S.feedsOf([{ id: 'k1', type: 'kiosk', name: 'K1', reticId: 'row1', x: 0, y: 0 }, { id: 'k2', type: 'kiosk', name: 'K2', reticId: 'row2', x: 400, y: 0 }, { id: 'k3', type: 'kiosk', name: 'K3', reticId: 'row3', x: 800, y: 0 }]);
assert.deepStrictEqual([...old.map(o => [o.id, o.circuits].join())], ['k1,2', 'k2,1']);               // k3 feeds no light
const e = { id: 'n1', type: 'kiosk', name: 'K15', reticId: null, x: 4, y: 0 }, far = { id: 'n2', type: 'kiosk', name: 'K16', reticId: null, x: 540, y: 0 }, near = { id: 'n3', type: 'kiosk', name: 'K17', reticId: null, x: 430, y: 0 };
assert.deepStrictEqual([...S.homeless(old, [e, far].map(q => ({ kind: q.type, x: q.x, y: q.y }))).map(o => o.id)], ['k2']);   // 70 m away is too far
pm.elements.push(e, far); assert.strictEqual(S.relink(old, [e, far]), 0);
assert.strictEqual(pm.routes[0].fromId, 'n1'); assert.strictEqual(pm.routes[0].points[0].x, 4); assert.strictEqual(pm.routes[2].fromId, 'k2');
assert.strictEqual(C[0].planKey, 'n1>p1'); assert.strictEqual(C[1].name, 'Gate');
assert.deepStrictEqual([...pm.settings.slLayout.feeds], ['n1', 'k2']);
S.applyMoved(); assert.strictEqual(C[0].source.id, 'row1');                                             // no Demand row yet: it waits
e.reticId = 'row15'; S.applyMoved();
assert.strictEqual(C[0].source.id, 'row15'); assert.strictEqual(C[1].source.id, 'row15'); assert.strictEqual(C[2].source.id, 'row2'); assert.strictEqual(ctx.RoadPlan.roads[0].feed.source.id, 'row15');
assert.strictEqual(S._moved.length, 0);
// 15 m away: the circuit follows, with a straight piece to the old cable, and it is counted
assert.strictEqual(S.relink(old.filter(o => o.id === 'k2'), [near]), 1);
assert.strictEqual(JSON.stringify(pm.routes[2].points), JSON.stringify([{ x: 430, y: 0 }, { x: 400, y: 0 }, { x: 450, y: 0 }])); assert.strictEqual(pm.routes[2].fromId, 'n3');
console.log('ok   street lights follow the kiosk made again in the same place');
