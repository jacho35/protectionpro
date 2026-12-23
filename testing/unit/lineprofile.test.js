// Tests for frontend/js/line-profile.js (survey text, even pole spacing, drawing).
//   node testing/unit/lineprofile.test.js
const assert = require('assert');
global.escHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const L = require('../../frontend/js/line-profile.js');
let n = 0; const ok = (name, fn) => { fn(); n++; console.log('ok', name); };
const pts = (t) => { const r = L.parseGround(t); assert(!r.error, r.error); return r.points; };

ok('distance and level, with every separator', () => {
  const want = [[0, 100.5], [25, 101.2]];
  for (const t of ['0,100.5\n25,101.2', '0, 100.5\n25, 101.2', '0;100,5\n25;101,2', '0;100.5\n25;101.2', '0\t100,5\n25\t101,2', '0 100.5\r\n25 101.2\r\n', '0 100,5\n25 101,2']) assert.deepStrictEqual(pts(t), want, JSON.stringify(t));
});
ok('a heading line is skipped', () => assert.deepStrictEqual(pts('Chainage,Level\n0,10\n5,11'), [[0, 10], [5, 11]]));
ok('X, Y, level becomes distance along the line', () => {
  const r = L.parseGround('X,Y,Z\n-52000,3751000,80\n-52030,3751040,82\n-52030,3751140,81');
  assert.strictEqual(r.kind, 'X, Y, level'); assert.deepStrictEqual(r.points, [[0, 80], [50, 82], [150, 81]]);
});
ok('point numbers and codes are left out', () => {
  assert.deepStrictEqual(pts('1,0,10\n2,50,11\n3,90,12'), [[0, 10], [50, 11], [90, 12]]);
  assert.deepStrictEqual(pts('7,1000,2000,10,GL\n8,1030,2040,11,GL'), [[0, 10], [50, 11]]);
  assert.deepStrictEqual(pts('P1,1000,2000,10\nP2,1030,2040,11'), [[0, 10], [50, 11]]);
});
ok('a repeated survey point is dropped', () => assert.strictEqual(pts('1000,2000,10\n1000,2000,10\n1030,2040,11').length, 2));
ok('bad input is refused with a reason', () => {
  assert(/degrees/.test(L.parseGround('18.42,-33.9,10\n18.43,-33.91,12').error));
  assert(/Line 3/.test(L.parseGround('0,10\n50,11\n40,12').error));
  assert(/Line 3/.test(L.parseGround('0,10\n50,11\n60').error));
  assert(L.parseGround('').error && L.parseGround('0,10').error);
});
ok('text round trip', () => assert.deepStrictEqual(pts(L.groundText([[0, 1.5], [10, 2]])), [[0, 1.5], [10, 2]]));
ok('even poles never exceed the span and end on the ends', () => {
  const p = L.spacePoles([[10, 0], [360, 5]], 100, 9);
  assert.deepStrictEqual(p.map(x => x.d), [10, 97.5, 185, 272.5, 360]);
  assert.deepStrictEqual(p.map(x => x.strain), [true, false, false, false, true]);
  assert.strictEqual(L.spacePoles([[0, 0], [300, 0]], 100, 9).length, 4);
});
ok('the drawing escapes names and marks a failing span', () => {
  const r = { clearance_line: [], curve_ref: [[0, 9], [100, 9]], curve_hot: [[0, 9], [50, 4], [100, 9]], poles: [{ d: 0, ground: 0, level: 9, name: '<b>', strain: true }],
    spans: [{ from: '<b>', to: '2', d0: 0, span_m: 100, clearance_m: 4, clearance_at_m: 50, required_m: 5.2, ok: false, objects: [] }] };
  const s = L.svg([[0, 0], [100, 0]], r, [{ d: 50, top: 2, name: '"x"' }], 600, 300);
  assert(s.includes('lp-bad') && s.includes('4.0 m') && !s.includes('<b>') && !/NaN|undefined|Infinity/.test(s));
});
ok('poles in line order, with class and working index', () => {
  const o = L.ordered([{ d: 200 }, { d: '' }, { d: 0 }, { d: 100, strain: true }, { d: 50 }]);
  assert.deepStrictEqual(o.map(x => [x.i, x.name, x.kind]), [[2, '1', 'end'], [4, '2', 'int'], [3, '3', 'str'], [0, '4', 'end']]);
});
ok('a dragged pole stays between its neighbours and on the ground', () => {
  const g = [[0, 0], [300, 0]], list = L.ordered([{ d: 0 }, { d: 100 }, { d: 200 }]);
  assert.deepStrictEqual([-50, 80, 250].map(d => L.limitMove(g, list, 1, d)), [1, 80, 199]);
  assert.deepStrictEqual([-50, 99.5].map(d => L.limitMove(g, list, 0, d)), [0, 99]);
  assert.strictEqual(L.limitMove(g, list, 2, 999), 300);
});
ok('of two poles close together, the drag direction picks one', () => {
  const list = L.ordered([{ d: 0 }, { d: 399 }, { d: 400 }, { d: 500 }]);
  assert.deepStrictEqual([L.pickNear(list, 2, 9, -5), L.pickNear(list, 1, 9, 5), L.pickNear(list, 3, 9, -5)], [1, 2, 3]);
});
ok('poles stay on the drawing without a result, and get handles', () => {
  const s = L.svg([[0, 0], [100, 10]], null, [], 600, 300, L.ordered([{ d: 0, h: 9 }, { d: 50, h: 9, angle: 12, name: '<i>' }, { d: 100, h: 9 }]));
  assert.strictEqual((s.match(/data-grab="h"/g) || []).length, 3); assert(s.includes('(12°)') && !s.includes('<i>') && !/NaN|undefined/.test(s));
});
ok('undo and redo carry a dialog edit and the values calculated after it', () => {
  const vm = require('vm'), fs = require('fs'), path = require('path');
  const js = (f) => fs.readFileSync(path.join(__dirname, '../../frontend/js', f), 'utf8');
  const A = { components: new Map([['L', { id: 'L', type: 'cable', props: { x: 1 } }]]), wires: new Map(), groups: new Map(), selectedIds: new Set(), pages: [], earthGrids: [], sldShapes: [] };
  const ctx = vm.createContext({ AppState: A, console, document: { getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] } });
  vm.runInContext(js('undo.js').replace('const UndoManager', 'var UndoManager') + ';' + js('line-geometry.js').replace('const LineGeometry', 'var LineGeometry'), ctx);
  const U = ctx.UndoManager, x = () => JSON.stringify(A.components.get('L').props);
  U._applySnapshot = (j) => { A.components = new Map(JSON.parse(j).components.map(c => [c.id, c])); };
  U._updateUI = () => {};
  U.snapshot();
  A.components.get('L').props.line_profile = { poles: [1, 2] };
  ctx.LineGeometry._edited();
  A.components.get('L').props.x = 9;      // the calculated reactance arrives
  U.amend();
  U.undo(); assert.strictEqual(x(), '{"x":1}');
  U.redo(); assert.strictEqual(x(), '{"x":9,"line_profile":{"poles":[1,2]}}');
});
console.log(`${n} passed`);
