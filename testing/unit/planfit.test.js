// Fit on the plan includes solar roofs. node testing/unit/planfit.test.js
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert');
const sq = (x, y, w) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + w }, { x, y: y + w }];
const pm = { plans: [], elements: [], routes: [], trenches: [], rooms: [], settings: { solar: { roofs: [{ points: sq(1000, 500, 200) }] } } };
const ctx = { AppState: { planMarkup: pm }, PlanMarkup: { mode: 'solar' }, document: { addEventListener() {} }, window: { addEventListener() {} } };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, '../../frontend/js/plan-engine.js'), 'utf8').replace(/^const PlanEngine/m, 'var PlanEngine'), ctx);
const E = ctx.PlanEngine; E.cssW = 1080; E.cssH = 680; E.requestDraw = () => {};
const seen = (x, y) => { const sx = x * E.view.zoom + E.view.panX, sy = y * E.view.zoom + E.view.panY; return Math.abs(sx) <= 540 && Math.abs(sy) <= 340; };
E.zoomFit(); assert.strictEqual(E.view.zoom, 3); assert(seen(1000, 500) && seen(1200, 700));           // only a roof: it fills the view
pm.rooms = [{ points: sq(0, 0, 100) }];
E.zoomFit(); assert(seen(0, 0) && seen(1200, 700));                                                    // Solar tab: rooms and roofs
ctx.PlanMarkup.mode = 'draw'; E.zoomFit(); assert(seen(100, 100) && !seen(1200, 700));                 // other tabs: as before
assert.strictEqual(E._contentBBox().maxX, 100);                                                        // exports: as before
pm.rooms = []; pm.settings = {}; E.zoomFit(); assert.strictEqual(E.view.zoom, 0.5);                    // nothing drawn
console.log('ok   plan fit');
