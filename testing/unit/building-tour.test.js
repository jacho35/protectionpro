// Exercise the actual View3D scene pipeline without requiring a browser.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = file => fs.readFileSync(require.resolve('../../frontend/js/' + file), 'utf8');
class Element extends EventTarget {
  constructor() { super(); this.children = []; this.style = {}; }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  setAttribute(k, v) { this[k] = v; }
  focus() {}
  getContext() { return new Proxy({}, { get: () => () => {} }); }
  fire(type, props = {}) { this.dispatchEvent(Object.assign(new Event(type), props)); }
}
const storage = new Map();
const env = vm.createContext({ document: { createElement: () => new Element() }, window: new Element(),
  AppState: { projectId: 'a' }, localStorage: { getItem: k => storage.get(k), setItem: (k,v) => storage.set(k,v) },
  Geom3D: require('../../frontend/js/geom3d.js') });
const View = vm.runInContext(source('view3d.js') + '\nView3D', env);
const Tour = fs.existsSync(__dirname + '/../../frontend/js/building-tour.js') &&
  vm.runInContext(source('building-tour.js') + '\nBuildingTour', env);
const canvas = Object.assign(new Element(), { clientWidth: 800, clientHeight: 400 });
const wall = [[1,2,0],[2,2,0],[2,2,3],[1,2,3]];
function scene(v) { v.face({ pts: wall, fill: '#dedede' }); }
const view = Object.assign(Object.create(View.prototype), { canvas, ctx: canvas.getContext(),
  target: [0,0,1.5], radius: 5, yaw: 0, pitch: 30, pan: [10,20], zoom: 1, opts: {},
  _fitBox: [[-4,-4,0],[4,4,3]], redraw() { this.draw(); }, onDraw: scene });
const host = new Element();
function mount() { assert.equal(typeof Tour.mount, 'function'); Tour.mount(host, view, {}); view.draw(); }
function check(name, fn) { fn(); console.log('ok', name); }
check('daylight shades solid materials and restores the original view on close', () => {
  mount();
  assert(view.sun.dir[2] > 0 && view.shadows);
  assert.notEqual(view._items[0].fillLit, '#dedede');
  Tour.destroy();
  assert.equal(view.onDraw, scene);
  assert(!view.sun);
  assert.equal(host.children.length, 0);
});
function control(text) {
  const node = host.children.find(n => n.textContent === text || n['aria-label'] === text);
  assert(node, `missing ${text}`);
  return node;
}
check('walk starts at eye height with perspective; forward movement and exit preserve orbit', () => {
  mount();
  control('Walk').fire('click');
  const near = view.project(1,2,1.65), far = view.project(1,4,1.65);
  assert.equal(near[1], 200);
  assert(Math.abs((near[0]-400)/(far[0]-400)-2) < 1e-6);
  canvas.fire('keydown', { key: 'w' });
  assert(view.project(1,2,1.65)[0] > near[0]);
  canvas.fire('keydown', { key: 'Escape' });
  assert.equal(view.project, View.prototype.project);
  assert.equal(view.pitch, 30);
  Tour.destroy();
});
check('walk clips crossing polygons and lines and hides annotations behind the eye', () => {
  view.onDraw = v => {
    if (v.project === View.prototype.project) return;
    v.face({ pts: [[0,-2,0],[0,3,0],[0,3,3],[0,-2,3]], fill: '#ffffff' });
    v.line({ pts: [[0,-3,0],[0,3,0]], stroke: '#000000' });
    v.label({ at: [0,-2,1], text: 'behind' });
    v.glow({ at: [0,-2,1], r: 1 });
  };
  Tour.mount(host, view, {}); control('Walk').fire('click');
  assert.equal(view._items.length, 2);
  assert.equal(view._labels.length, 0);
  for (const it of view._items) assert(Math.abs(Math.min(...it.pts.map(p => p[1])) - 0.05) < 1e-6);
  Tour.destroy(); view.onDraw = scene;
});
check('drag turns the walk camera without rotating orbit; touch controls move forward', () => {
  mount(); control('Walk').fire('click');
  canvas.fire('pointerdown', { pointerId: 1, clientX: 10, clientY: 10 });
  canvas.fire('pointermove', { pointerId: 1, clientX: 80, clientY: 10 });
  assert(view.project(0,2,1.65)[0] < 400);
  const d = view.project(0,2,1.65)[2];
  control('Forward').fire('click');
  assert(view.project(0,2,1.65)[2] > d);
  assert.equal(view.yaw, 0);
  Tour.destroy();
});
check('named walk and orbit views survive reopen only in their own project', () => {
  mount();
  env.window.prompt = () => 'Entrance';
  control('Save view').fire('click');
  control('Walk').fire('click'); control('Forward').fire('click');
  const d = view.project(0,3,1.65)[2];
  env.window.prompt = () => 'Lobby'; control('Save view').fire('click');
  Tour.destroy(); env.AppState.projectId = 'b'; mount();
  assert.equal(control('Saved views').children.length, 1);
  Tour.destroy(); env.AppState.projectId = 'a'; view.pitch = 45; mount();
  const select = control('Saved views');
  assert.equal(select.children.length, 3);
  select.value = 'Lobby'; select.fire('change');
  assert.equal(view.project(0,3,1.65)[2], d);
  select.value = 'Entrance'; select.fire('change');
  assert.equal(view.pitch, 30); assert.equal(view.project, View.prototype.project);
  control('Delete view').fire('click');
  assert.equal(select.children.length, 2);
  Tour.destroy();
});
check('PNG redraws at 3840 long edge with scaled pan and leaves the live canvas unchanged', () => {
  const frames = [];
  view.onDraw = v => { frames.push([v.canvas.width, v.canvas.height, v.project(...v.target)[0]]); scene(v); };
  mount();
  let encoded;
  Element.prototype.toBlob = function(fn, type) { encoded = [this.width, this.height, type]; };
  control('PNG').fire('click');
  assert.deepEqual(encoded, [3840,1920,'image/png']);
  assert(frames.some(([w,h,x]) => w === 3840 && h === 1920 && x === 1968));
  assert.equal(canvas.width, 800); assert.equal(view.pan[0], 10);
  Tour.destroy(); view.onDraw = scene;
});
check('presentation mode softens wall bases; switch restores original rendering', () => {
  mount();
  assert.equal(host.className, 'building-tour');
  const colors = view._items[0].vcols;
  assert(colors && colors[0] !== colors[2]);
  control('Daylight').fire('click');
  assert(!view.sun); assert.equal(view._items[0].vcols, undefined);
  Tour.destroy();
});
check('export never mutates reusable label descriptors', () => {
  const label = { at: [0,2,1], text: 'DB', size: 14 };
  canvas.getContext = () => new Proxy({}, { get: (_, k) => k === 'measureText' ? () => ({ width: 8 }) : () => {} });
  view.ctx = canvas.getContext();
  env.document.createElement = () => Object.assign(new Element(), { getContext: canvas.getContext });
  view.onDraw = v => { scene(v); v.label(label); };
  mount(); control('PNG').fire('click');
  assert.equal(label.size, 14);
  Tour.destroy(); view.onDraw = scene;
});

check('start within the first room, not on the dividing wall at the model centre', () => {
  const room = {layer:'floors', floor:'a', faces:[[[-8,-3,0],[0,-3,0],[0,3,0],[-8,3,0]]]};
  Tour.mount(host, view, {model:{items:[room]},floor:'a'});
  control('Walk').fire('click');
  assert.equal(view.project(-4,2,1.65)[0],400);
  Tour.destroy();
});

check('repeated teardown removes captured canvas listeners', () => {
  const { getEventListeners } = require('node:events');
  for (let i=0; i<12; i++) { mount(); Tour.destroy(); }
  for (const type of ['keydown','pointerdown','pointermove','pointerup','pointercancel','wheel','dblclick'])
    assert.equal(getEventListeners(canvas,type).length,0,type);
});

check('orbit toolbar actions leave walk before running; walk cancels measurement', () => {
  const buttons = new Map(['fit','iso','plan','measure'].map(id => ['#b3-'+id,new Element()]));
  const owner = { root:{ querySelector: s => buttons.get(s) }, measuring:false };
  const measure = buttons.get('#b3-measure');
  measure.click = () => measure.fire('click');
  Tour.mount(host,view,owner);
  for (const [id,b] of buttons) {
    let projection;
    b.addEventListener('click', () => {
      projection = view.project;
      if (b === measure) owner.measuring = !owner.measuring;
    });
    control('Walk').fire('click');
    b.fire('click');
    assert.equal(projection,View.prototype.project,id);
  }
  assert(owner.measuring);
  control('Walk').fire('click');
  assert.equal(owner.measuring,false);
  assert.notEqual(view.project,View.prototype.project);
  env.window.prompt = () => 'Walk test'; control('Save view').fire('click');
  measure.click(); assert(owner.measuring);
  control('Saved views').fire('change');
  assert.equal(owner.measuring,false);
  assert.notEqual(view.project,View.prototype.project);
  Tour.destroy();
});

// The Plan toolbar dispatch test alone cannot catch missing HTML integration.
{
  const html = fs.readFileSync(require.resolve('../../frontend/index.html'), 'utf8');
  for (const ext of ['js', 'css']) {
    const asset = `${ext}/building-tour.${ext}?v=`;
    assert.ok(html.includes(asset), `Missing building-tour asset: ${asset}`);
  }
}
