// Workspaces (frontend/js/workspaces.js): the studies of a Site and buildings project that can be switched off. Loaded with stubbed globals.
//   node testing/unit/workspaces-studies.test.js
const assert = require('assert'), path = require('path'), fs = require('fs'), vm = require('vm');
let n = 0; const ok = (name, fn) => { fn(); n++; console.log('ok -', name); };
const src = fs.readFileSync(path.join(__dirname, '../../frontend/js/workspaces.js'), 'utf8');
function load(app, extra) {
  const ctx = Object.assign({ AppState: Object.assign({ projectType: 'building', hiddenWorkspaces: [], extraWorkspaces: [], components: new Map(), planMarkup: null }, app), escHtml: (s) => String(s), console }, extra || {});
  vm.createContext(ctx);
  return vm.runInContext(src + '\n;Workspaces', ctx);
}
const plain = (x) => JSON.parse(JSON.stringify(x));   // arrays made inside the vm context are another realm's
const cores = (W) => plain(W.core('building'));

ok('a Site and buildings project shows every study until one is switched off', () => {
  const W = load({});
  assert.deepStrictEqual(cores(W), ['overview', 'plan', 'spaces', 'sld', 'schedules', 'lighting', 'wifi', 'cctv', 'quantities']);
  assert.strictEqual(W.TYPES.building.label, 'Site and buildings');
});

ok('a study that is switched off leaves the tab list and the steps renumber', () => {
  const W = load({ hiddenWorkspaces: ['wifi', 'cctv'] });
  assert.deepStrictEqual(cores(W), ['overview', 'plan', 'spaces', 'sld', 'schedules', 'lighting', 'quantities']);
  assert.strictEqual(W.step('lighting'), 6);
  assert.strictEqual(W.isVisible('wifi'), false);
});

ok('the spine (overview, plan, single line) cannot be switched off', () => {
  const W = load({ hiddenWorkspaces: ['overview', 'plan', 'sld'] });
  assert.deepStrictEqual(['overview', 'plan', 'sld'].filter(ws => !cores(W).includes(ws)), []);
});

ok('a study that holds data stays visible even when switched off', () => {
  const W = load({ hiddenWorkspaces: ['schedules'] });
  W._schedulesHaveData = () => true;
  assert.ok(cores(W).includes('schedules'));
});

ok('only a Site and buildings project has switchable studies', () => {
  const W = load({ projectType: 'retic', hiddenWorkspaces: ['cctv'] });
  assert.deepStrictEqual(plain(W.switchable('retic')), []);
  assert.ok(plain(W.core('retic')).includes('cctv'));
});

ok('setType keeps only the switchable names of the new type', () => {
  const W = load({});
  W.refresh = () => {};
  W.setType('building', [], null, ['wifi', 'plan', 'bogus']);
  assert.deepStrictEqual(plain(W.hiddenList()), ['wifi']);
  W.setType('retic', [], null, ['wifi']);
  assert.deepStrictEqual(plain(W.hiddenList()), []);
});

console.log(n + ' tests passed');
