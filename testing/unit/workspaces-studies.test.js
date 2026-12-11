// Workspaces (frontend/js/workspaces.js): the studies of a Site and buildings project, switched on and off,
// and the old Lighting type loaded as Site and buildings. Loaded with stubbed globals.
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

ok('a Site and buildings project shows every study but Sports fields and Road lighting until changed', () => {
  const W = load({});
  assert.deepStrictEqual(cores(W), ['overview', 'plan', 'spaces', 'sld', 'schedules', 'lighting', 'wifi', 'cctv', 'quantities']);
  assert.strictEqual(W.TYPES.building.label, 'Site and buildings');
  assert.deepStrictEqual(Object.keys(W.TYPES).sort(), ['building', 'network', 'retic']);
});

ok('a study that is switched off leaves the tab list and the steps renumber', () => {
  const W = load({ hiddenWorkspaces: ['wifi', 'cctv'] });
  assert.deepStrictEqual(cores(W), ['overview', 'plan', 'spaces', 'sld', 'schedules', 'lighting', 'quantities']);
  assert.strictEqual(W.step('lighting'), 6);
  assert.strictEqual(W.isVisible('wifi'), false);
});

ok('Sports fields and Road lighting come on when ticked, in their place after Lighting', () => {
  const W = load({ extraWorkspaces: ['sports', 'streetlight'] });
  assert.deepStrictEqual(cores(W), ['overview', 'plan', 'spaces', 'sld', 'schedules', 'lighting', 'sports', 'streetlight', 'wifi', 'cctv', 'quantities']);
  assert.strictEqual(W.label('streetlight'), 'Road lighting');
  assert.strictEqual(W.label('sports'), 'Sports fields');
});

ok('the single line is a study too: lighting design on its own has no Single-line or TCC tab', () => {
  const W = load({ hiddenWorkspaces: ['spaces', 'sld', 'schedules', 'wifi', 'cctv', 'quantities'] });
  assert.deepStrictEqual(plain(W.visible()), ['overview', 'plan', 'lighting']);
  // components on the single line keep it (and its TCC)
  const W2 = load({ hiddenWorkspaces: ['sld'], components: new Map([['bus_1', {}]]) });
  const v = plain(W2.visible());
  assert.ok(v.includes('sld') && v.indexOf('tcc') === v.indexOf('sld') + 1);
});

ok('the spine (overview, plan) cannot be switched off', () => {
  const W = load({ hiddenWorkspaces: ['overview', 'plan'] });
  assert.deepStrictEqual(['overview', 'plan'].filter(ws => !cores(W).includes(ws)), []);
});

ok('a study that holds data stays visible even when switched off', () => {
  const W = load({ hiddenWorkspaces: ['schedules'] });
  W._schedulesHaveData = () => true;
  assert.ok(cores(W).includes('schedules'));
  const W2 = load({});
  W2.kindHasData = (k) => k === 'sports';
  assert.ok(cores(W2).includes('sports'));
});

ok('only a Site and buildings project has switchable studies', () => {
  const W = load({ projectType: 'retic', hiddenWorkspaces: ['cctv'] });
  assert.deepStrictEqual(plain(W.switchable('retic')), []);
  assert.ok(plain(W.core('retic')).includes('cctv'));
  assert.strictEqual(W._coreLabel('retic', 'streetlight'), 'Street lighting');
  assert.strictEqual(W.roadCircuitsOn(), true);
});

ok('ticks split into the studies switched off and the opt-in ones switched on', () => {
  const W = load({});
  const r = plain(W.splitStudies('building', ['lighting', 'sports']));
  assert.deepStrictEqual(r.extras, ['sports']);
  assert.deepStrictEqual(r.hidden, ['spaces', 'sld', 'schedules', 'wifi', 'cctv', 'quantities']);
  assert.deepStrictEqual(plain(W.defaultTicked('building')), ['spaces', 'sld', 'schedules', 'lighting', 'wifi', 'cctv', 'quantities']);
});

ok('setType keeps the switchable names of the new type and its opt-in extras', () => {
  const W = load({});
  W.refresh = () => {};
  W.setType('building', ['sports', 'retic', 'bogus'], ['wifi', 'plan', 'bogus', 'sports']);
  assert.deepStrictEqual(plain(W.hiddenList()), ['wifi']);
  assert.deepStrictEqual(plain(W.extrasList()), ['sports', 'retic']);
  W.setType('retic', ['sports'], ['wifi']);
  assert.deepStrictEqual(plain(W.hiddenList()), []);
  assert.deepStrictEqual(plain(W.extrasList()), ['sports']);
});

ok('an old Lighting project loads as Site and buildings with the same tabs', () => {
  const W = load({});
  const m = plain(W.migrateLighting({ projectType: 'lighting', lightingKinds: ['rooms', 'roads'], roadCircuits: true }));
  assert.strictEqual(m.projectType, 'building');
  assert.deepStrictEqual(m.extraWorkspaces, ['streetlight']);
  assert.deepStrictEqual(m.hiddenWorkspaces, ['spaces', 'sld', 'schedules', 'wifi', 'cctv', 'quantities']);
  assert.strictEqual(m.roadCircuits, true);
  const W2 = load({ hiddenWorkspaces: m.hiddenWorkspaces, extraWorkspaces: m.extraWorkspaces });
  assert.deepStrictEqual(plain(W2.visible()), ['overview', 'plan', 'lighting', 'streetlight']);
});

ok('the old type: no kinds saved = all three; the electrical extras it had stay on', () => {
  const W = load({});
  const m = plain(W.migrateLighting({ projectType: 'lighting', extraWorkspaces: ['sld', 'plan', 'schedules'] }));
  assert.deepStrictEqual(m.hiddenWorkspaces, ['spaces', 'wifi', 'cctv', 'quantities']);
  assert.deepStrictEqual(m.extraWorkspaces, ['sld', 'schedules', 'sports', 'streetlight']);
  const m2 = plain(W.migrateLighting({ projectType: 'lighting', lightingKinds: ['sports'] }));
  assert.ok(m2.hiddenWorkspaces.includes('lighting'));
  assert.deepStrictEqual(m2.extraWorkspaces, ['sports']);
});

ok('tab dots: amber for an issue on the tab or a room without a use, green with work, hollow before it starts', () => {
  const W = load({});
  const env = (o) => Object.assign({ issues: [], noUse: 0, indoor: 0, vis: () => true, hasData: () => false }, o);
  assert.strictEqual(W.tabStatus('overview', env({})), 'todo');
  assert.strictEqual(W.tabStatus('overview', env({ hasData: (w) => w === 'plan' })), 'done');
  assert.strictEqual(W.tabStatus('overview', env({ issues: [{ ws: 'sld' }] })), 'warn');
  assert.strictEqual(W.tabStatus('sld', env({ issues: [{ ws: 'sld' }], hasData: () => true })), 'warn');
  assert.strictEqual(W.tabStatus('sld', env({ hasData: (w) => w === 'sld' })), 'done');
  assert.strictEqual(W.tabStatus('tcc', env({ hasData: (w) => w === 'sld' })), 'done');
  assert.strictEqual(W.tabStatus('spaces', env({ indoor: 4, noUse: 1 })), 'warn');
  assert.strictEqual(W.tabStatus('spaces', env({ indoor: 4 })), 'done');
  // with Spaces off, the room without a use marks Floor plans
  assert.strictEqual(W.tabStatus('plan', env({ indoor: 4, noUse: 1, vis: (w) => w !== 'spaces', hasData: () => true })), 'warn');
  // a sports issue marks Lighting while the Sports fields tab is off
  assert.strictEqual(W.tabStatus('lighting', env({ issues: [{ ws: 'sports' }], vis: (w) => w !== 'sports' })), 'warn');
  assert.strictEqual(W.tabStatus('wifi', env({})), 'todo');
});

console.log(n + ' tests passed');
