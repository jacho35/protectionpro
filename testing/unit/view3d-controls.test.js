// Shared View3D input: dispatch through the actual canvas listeners, without a renderer.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

function scene(mount) {
  const listeners = {}, attrs = {}, points = [], status = { setAttribute() {}, remove() {} };
  const canvas = {
    style: {}, clientWidth: 800, clientHeight: 600,
    setAttribute(k, v) { attrs[k] = v; }, getContext() {}, focus() {}, remove() {},
    getBoundingClientRect: () => ({ left: 0, top: 0 }), setPointerCapture() {},
    addEventListener(k, fn) { (listeners[k] ||= []).push(fn); },
  };
  const ctx = vm.createContext({
    document: { createElement: tag => tag === 'canvas' ? canvas : status }, ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: () => 1, cancelAnimationFrame() {},
    PlanMarkup: { markDirty() { assert.fail('preview marked project dirty'); } },
    PlanEngine: { factor: () => 1, requestDraw() {} }, RoadPlan: { renderPanel() {} },
    PlanRoomDetect: { drawClick: p => points.push(p) }, RoofPlanes: { eave: r => r.eave ?? 3 },
  });
  for (const name of ['geom', 'view', 'roof', 'light', 'road', 'area', 'sports']) {
    const file = path.join(__dirname, '../../frontend/js', name + '3d.js');
    vm.runInContext(fs.readFileSync(file, 'utf8'), ctx, { filename: file });
  }
  const owners = vm.runInContext('({ View3D, Roof3D, Light3D, Road3D, Area3D, Sports3D })', ctx);
  const host = { appendChild() {}, addEventListener() {}, querySelector() { return this; } };
  if (mount) owners[mount].mount(host);
  const v = mount ? owners[mount].view : new owners.View3D(host);
  function send(type, options = {}) {
    const e = { pointerId: 1, button: 0, clientX: 400, clientY: 300, target: canvas,
      preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; },
      stopImmediatePropagation() { this.immediate = this.stopped = true; }, ...options };
    for (const fn of listeners[type] || []) { fn(e); if (e.immediate) break; }
    return e;
  }
  return { ...owners, v, send, attrs, points, status };
}

{
  const { v, send, points, Roof3D } = scene();
  Roof3D.view = v; Roof3D.tool = 'footprint';
  v.onClick = (id, e) => Roof3D._click(id, e);
  send('pointerdown'); send('pointercancel'); send('pointerup');
  assert.equal(points.length, 0, 'cancel must not draw a roof point');
  send('pointerdown'); send('pointerup');
  assert.equal(points.length, 1);
}

for (const options of [{ button: 1 }, { button: 2 }, { shiftKey: true }]) {
  const { v, send } = scene();
  v.onClick = () => assert.fail('stationary pan must not click');
  send('pointerdown', options); send('pointerup', options);
}

function checkDrag(setup, end) {
  const env = scene(), { v, send } = env;
  let commits = 0;
  const data = setup(env, () => commits++), original = JSON.stringify(data);
  send('pointerdown'); send('pointermove', { clientX: 475, clientY: 237 });
  assert.notEqual(JSON.stringify(data), original, 'drag previews a real edit');
  if (end === 'pinch') {
    send('pointerdown', { pointerId: 2 });
    send('pointermove', { pointerId: 2, clientX: 180 });
    assert.ok(v.zoom > 1);
    send('pointerup', { pointerId: 2 });
  } else if (end === 'escape') send('keydown', { key: 'Escape' });
  else if (end === 'destroy') v.destroy();
  else send(end);
  send('pointerup');
  assert.equal(commits, end === 'pointerup' ? 1 : 0, end);
  if (!commits) assert.equal(JSON.stringify(data), original, end + ' must restore the preview');
}

function desk({ Light3D: owner, v }, commit) {
  const item = { x: 1.123, y: 2, kind: 'desk' };
  Object.assign(owner, { view: v, room: () => ({}), renderSide() {}, _commit: commit,
    _selected: () => ({ type: 'o', item }), geo: () => ({ f: 1 }), _inside: () => true });
  v.pickAt = () => 'o:desk'; v.onPick = owner._pick.bind(owner);
  return item;
}
for (const end of ['pointercancel', 'pinch', 'pointerup']) checkDrag(desk, end);

for (const end of ['pointercancel', 'pinch']) {
  for (const name of ['Light3D', 'Area3D', 'Sports3D', 'Road3D']) {
    checkDrag((env, commit) => {
      const owner = env[name], { v } = env;
      const item = { x: 1, y: 2, edge: 0, w: 1 };
      Object.assign(owner, { view: v, room: () => ({}), renderSide() {}, _commit: commit,
        _selected: () => name === 'Area3D' ? item : { type: name === 'Light3D' ? 'w' : 'o', item },
        geo: () => ({ f: 1, edges: [{ dir: [1, 0, 0], len: 10 }] }),
        _ctx: () => ({ W: (x, y) => [x, y] }), _toField: (_, x, y) => [x, y] });
      v.pickAt = () => 'target';
      v.onPick = (id, e) => owner._pick ? owner._pick(id, e) : owner.pick(id, e, owner);
      return item;
    }, end);
  }
}

for (const end of ['pointercancel', 'pinch']) {
  for (const id of ['p:r:0', 'g:x', 'g:r', 'g:z', 's:y', 'h:eave:r', 'h:ridge:r']) {
    checkDrag(({ Roof3D: owner, v }, commit) => {
      const roof = { id: 'r', pitch: 20, points: [{ x: 1, y: 1 }], objects: [{ x: 2, y: 3 }] };
      const it = { poly: [[0, 0]], eave: 3 };
      Object.assign(owner, { view: v, tool: 'transform', sel: { roof: 'r' }, _roof: () => roof,
        _item: () => it, _ridgeZ: () => 5, _rebuild() {}, _commit: commit, _fire() {} });
      v.pickAt = () => id; v.onPick = owner._pick.bind(owner);
      return roof;
    }, end);
  }
}

for (const end of ['lostpointercapture', 'escape', 'destroy']) checkDrag(desk, end);

{
  const { v, send, attrs } = scene();
  const key = (key, options) => send('keydown', { key, ...options });
  const { yaw, pitch } = v;
  assert.ok(key('ArrowRight').stopped);
  assert.equal(v.yaw, yaw + 8);
  key('ArrowUp'); assert.ok(v.pitch > pitch);
  key('ArrowLeft', { shiftKey: true }); assert.ok(v.pan[0] < 0);
  key('+'); assert.equal(v.zoom, 1.2);
  key('-'); assert.equal(v.zoom, 1);
  for (const [k, mod] of [['r'], ['Delete'], ['f'], ['+', { ctrlKey: true }], ['ArrowRight', { altKey: true }], ['d', { metaKey: true }]]) {
    assert.ok(!key(k, mod).defaultPrevented, k);
  }
  assert.match(attrs['aria-description'], /arrow/i);
}

{
  const { v, send, Roof3D } = scene();
  const item = { x: 2, y: 1 };
  Object.assign(Roof3D, { view: v, _target: () => ({ kind: 'obj', o: item }), _commit() {} });
  v.onArrow = e => Roof3D._nudge(e);
  const yaw = v.yaw;
  for (const mod of [{}, { shiftKey: true }, { altKey: true }]) {
    const x = item.x;
    send('keydown', { key: 'ArrowRight', ...mod });
    assert.ok(item.x > x, 'selected roof object takes arrow keys first');
    assert.equal(v.yaw, yaw); assert.equal(v.pan[0], 0);
  }
}

{
  const { v, send } = scene();
  v.fit([0, 0, 0], [10, 10, 10]);
  v.focusBox([0, 0, 0], [2, 2, 2]);
  v.onFit = () => v.fit([0, 0, 0], [20, 20, 20]);
  v._anim = 42;
  send('keydown', { key: 'Home' });
  assert.equal(v.target[0], 10, 'Home refits current whole scene, not last focus box');
  assert.equal(v._anim, 0);
  v.zoom = 40; v.pan = [20, 30];
  v.cubeGo('home');
  assert.ok(v.zoom < 40); assert.equal(Math.abs(v.pan[0]), 0);
}

{
  const { v, send } = scene();
  const options = { clientX: 490, clientY: 315 };
  for (const end of ['pointercancel', 'pointerup']) {
    send('pointerdown', options); send(end, options);
    assert.equal(v.target[0], 0, 'a press without orbit must not change the fitted pivot');
  }
  send('pointerdown', options); send('pointermove', { clientX: 520, clientY: 315 });
  assert.notEqual(v.target[0], 0);
}

{
  const { v, send, attrs, status } = scene();
  let selected = null;
  assert.doesNotMatch(attrs['aria-description'], /Page Down/i, 'do not advertise unavailable selection');
  v.selection = { current: () => selected, accepts: id => typeof id === 'number', select: id => { selected = id; } };
  v.onClick = v.onPick = () => assert.fail('keyboard selection must not run an editing tool');
  for (const pick of [null, 'g:0:1', 0, 0, 1]) v.face({ pick });
  for (const [key, expected] of [['PageDown', 0], ['PageDown', 1], ['PageDown', 0], ['PageUp', 1], ['Escape', null]]) {
    assert.ok(send('keydown', { key }).stopped);
    assert.equal(selected, expected);
    assert.match(status.textContent || '', expected == null ? /cleared/ : new RegExp(`${expected + 1} of 2`));
  }
  assert.match(attrs['aria-description'], /Page Down/i);
}

for (const name of ['Road3D', 'Light3D']) {
  const env = scene(name), { v, send, status } = env, owner = env[name];
  owner.room = () => ({}); owner.renderSide = () => {};
  owner.scene = () => ({ objects: [{ id: 'one', name: 'Test chair' }] });
  if (name === 'Light3D') v.face({ pick: 'g:1:2' });
  v.face({ pick: 'o:one' });
  send('keydown', { key: 'PageDown' });
  assert.equal(owner.sel, 'o:one');
  assert.match(status.textContent, /Test chair/);
  send('keydown', { key: 'Escape' });
  assert.equal(owner.sel, null);
}
