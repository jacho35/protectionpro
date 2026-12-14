// Tests for frontend/js/plan-substation.js (the site plan's Substation, drawn to scale).
//   node testing/unit/plansubstation.test.js
const assert = require('assert');
global.PlanEngine = { factor: () => 0.05 };   // 1 world unit = 0.05 m (1 m = 20 units)
global.AppState = { planMarkup: { settings: {}, elements: [] }, planGenId: (p) => p + '_1' };
const S = require('../../frontend/js/plan-substation.js');

let n = 0; const ok = (name, fn) => { AppState.planMarkup = { settings: {}, elements: [] }; fn(); n++; console.log('ok', name); };
const near = (a, b, tol, what) => assert(Math.abs(a - b) <= (tol || 1e-6), `${what || ''} ${a} ≠ ${b}`);
const sub = (props, x = 0, y = 0, rotation = 0) => ({ id: 's1', type: 'substation', x, y, rotation, props: { ...S.newProps('building'), ...props } });

ok('every type has a preset; a new substation takes the last type used on the plan', () => {
  for (const k of Object.keys(S.TYPES)) { const p = S.newProps(k); assert.strictEqual(p.kind, k); assert(p.lengthM > 0 && p.widthM > 0); assert(S.shapes(p).length > 0, k); }
  assert.strictEqual(S.lastKind(), 'building');
  AppState.planMarkup.settings.substationKind = 'bulk'; assert.strictEqual(S.lastKind(), 'bulk');
  AppState.planMarkup.settings.substationKind = 'nonsense'; assert.strictEqual(S.lastKind(), 'building');
});
ok('the footprint is drawn to scale: 14 m at 0.05 m per unit spans 280 units, the fence widens it', () => {
  const el = sub({ lengthM: 14, widthM: 9, fenceM: 2 });
  near(S.halfWorld(el.props), (7 + 2) / 0.05, 1e-9, 'half');
  near(S.sizeWorld({ ...el.props, fence: false }), 280, 1e-9, 'no fence');
  assert(S.hit(el, { x: 139, y: 0 }) && S.hit(el, { x: 175, y: 0 }) && !S.hit(el, { x: 185, y: 0 }));
});
ok('a turned substation: local and world frames agree, the hit test follows the turn', () => {
  const el = sub({ lengthM: 10, widthM: 2, fenceM: 0 }, 100, 50, 90);
  const w = S.toWorld(el, { x: 4, y: 0 }); near(w.x, 100, 1e-9); near(w.y, 50 + 80, 1e-9);
  const q = S.toLocal(el, w); near(q.x, 4, 1e-9); near(q.y, 0, 1e-9);
  assert(S.hit(el, { x: 100, y: 140 }) && !S.hit(el, { x: 140, y: 50 }));
});
ok('a cable end stops on the outline, along the line to the centre', () => {
  const el = sub({ lengthM: 14, widthM: 9, fenceM: 2 });
  const e = S.edgePoint(el, { x: 1000, y: 0 }); near(e.x, 140, 1e-9); near(e.y, 0, 1e-9);
  const d = S.edgePoint(el, { x: 0, y: -500 }); near(d.y, -90, 1e-9);
  const c = S.edgePoint(el, { x: 10, y: 10 }); near(c.x, 0); near(c.y, 0);   // from inside: the centre
  const r = { fromId: 's1', toId: 'k1', points: [{ x: 0, y: 0 }, { x: 400, y: 0 }, { x: 400, y: 300 }] };
  S.clipRoute(r, id => (id === 's1' ? el : { id: 'k1', type: 'kiosk', x: 400, y: 300 }));
  near(r.points[0].x, 140, 1e-9); near(r.points[2].y, 300, 1e-9);
});
ok('dragging a corner keeps the opposite corner where it was, in 0.5 m steps', () => {
  const el = sub({ lengthM: 14, widthM: 9, fenceM: 0 });
  const fixed = S.toWorld(el, { x: -7, y: -4.5 });
  const d = { el, i: 2, moved: false };   // bottom-right corner
  S.dragHandle(d, S.toWorld(el, { x: 9.3, y: 6.1 }));   // 16.3 × 10.6 from the fixed corner → 16.5 × 10.5
  assert(d.moved); near(el.props.lengthM, 16.5); near(el.props.widthM, 10.5); assert(el.props.sized);
  const f2 = S.toWorld(el, { x: -el.props.lengthM / 2, y: -el.props.widthM / 2 }); near(f2.x, fixed.x, 1e-9); near(f2.y, fixed.y, 1e-9);
  const side = { el, i: 5, moved: false };   // right side: only the length changes
  S.dragHandle(side, S.toWorld(el, { x: 20, y: 0 }));
  near(el.props.widthM, 10.5); assert(el.props.lengthM > 16.5);
});
ok('a new Type takes its preset size unless the size was drawn or typed', () => {
  global.PlanMarkup = { reconcileRoutes() {} };
  const el = sub({}); el.props.kind = 'yard'; S.afterPropSet(el, 'kind');
  near(el.props.lengthM, 20); near(el.props.widthM, 15); near(el.props.fenceM, 0);
  assert.strictEqual(AppState.planMarkup.settings.substationKind, 'yard');
  el.props.lengthM = 33; S.afterPropSet(el, 'lengthM'); el.props.kind = 'consumer'; S.afterPropSet(el, 'kind');
  near(el.props.lengthM, 33);
});
ok('placing: a click drops the preset, a drag draws the size', () => {
  global.PlanMarkup = { nextName: () => 'SS1' };
  const tool = {};
  S.placeDown(tool, { x: 0, y: 0 }); const a = S.placeUp(tool);
  near(a.props.lengthM, 14); assert(!a.props.sized);
  S.placeDown(tool, { x: 0, y: 0 }); S.placeMove(tool, { x: 231, y: -142 }); const b = S.placeUp(tool);   // 11.55 × 7.1 m → 11.5 × 7.0
  near(b.props.lengthM, 11.5); near(b.props.widthM, 7); near(b.x, 115, 1e-9); near(b.y, -70, 1e-9); assert(b.props.sized);
  assert.strictEqual(AppState.planMarkup.elements.length, 2);
});
ok('the DXF block: prims fill the art box, the block name round-trips the type and size', () => {
  for (const k of Object.keys(S.TYPES)) {
    const p = S.newProps(k), prims = S.prims(p);
    for (const q of prims) for (const v of [q.x, q.y, q.x1, q.y1, q.x2, q.y2, q.cx, q.cy].filter(v => v != null)) assert(v >= -1e-9 && v <= 40 + 1e-9, `${k} ${q.k} ${v}`);
    const back = S.fromVariant(S.variantKey(p));
    assert.strictEqual(back.kind, k); near(back.lengthM, p.lengthM); near(back.widthM, p.widthM); near(back.fenceM, p.fenceM);
  }
  const off = S.fromVariant(S.variantKey({ ...S.newProps('custom', 12.5, 4), rooms: false, fence: false }));
  near(off.lengthM, 12.5); assert(off.rooms === false && off.fence === false);
  assert.strictEqual(S.fromVariant('rubbish'), null);
});

ok('the dimension lines measure the overall site (fence included) by default, the building on request', () => {
  const texts = (props) => { const out = []; const ctx = new Proxy({ measureText: () => ({ width: 10 }), fillText: (s) => out.push(s) }, { get: (o, k) => k in o ? o[k] : () => {}, set: () => true });
    S.draw(ctx, sub(props), { color: '#000000', zoom: 1 }); return out.filter(s => / m$/.test(s)); };
  assert.deepStrictEqual(texts({}), ['18.0 m', '13.0 m']);                       // 14 × 9 building, 2 m yard
  assert.deepStrictEqual(texts({ dimsOn: 'building' }), ['14.0 m', '9.0 m']);
  assert.deepStrictEqual(texts({ fence: false }), ['14.0 m', '9.0 m']);           // no fence: the site is the building
  assert(/site 18\.0 × 13\.0 m/.test(S.areaNote(sub({}))));
});

console.log(`\n${n} passed`);
