// WsSteps (frontend/js/ws-steps.js): the steps of the WiFi and CCTV tabs. Pure.
//   node testing/unit/wssteps.test.js
const assert = require('assert'), path = require('path');
const S = require(path.join(__dirname, '../../frontend/js/ws-steps.js'));
let n = 0; const ok = (name, fn) => { fn(); n++; console.log('ok -', name); };
const ids = (s) => s.map(x => x.id).join();
const flags = (s) => s.map(x => (x.done ? 'D' : '-') + (x.current ? 'C' : '-')).join(' ');

ok('three steps: Space, the devices, Results; the device step is named for the tab', () => {
  assert.strictEqual(ids(S.stepsFor('wifi', { spaces: 0, devices: 0, view: 'plan' })), 'space,place,results');
  assert.strictEqual(S.stepsFor('wifi', {})[1].label, 'Access points');
  assert.strictEqual(S.stepsFor('cctv', {})[1].label, 'Cameras');
});

ok('nothing drawn: Space is current; rooms drawn: the devices are current; devices placed: Results is current', () => {
  assert.strictEqual(flags(S.stepsFor('wifi', { spaces: 0, devices: 0, view: 'plan' })), '-C -- --');
  assert.strictEqual(flags(S.stepsFor('wifi', { spaces: 4, devices: 0, view: 'plan' })), 'D- -C --');
  assert.strictEqual(flags(S.stepsFor('wifi', { spaces: 4, devices: 3, view: 'plan' })), 'D- D- -C');
});

ok('on the Results page Results is current whatever is ticked', () => {
  assert.strictEqual(flags(S.stepsFor('cctv', { spaces: 0, devices: 0, view: 'results' })), '-- -- -C');
  assert.strictEqual(flags(S.stepsFor('cctv', { spaces: 2, devices: 2, view: 'results' })), 'D- D- -C');
});

ok('Space and the devices show the plan, Results shows the results page', () => {
  assert.deepStrictEqual(S.stepsFor('wifi', {}).map(x => x.v), ['plan', 'plan', 'results']);
});

ok('the HTML carries the tab handler attribute and the view on every button, and marks the current step', () => {
  const h = S.html('wifi', { spaces: 1, devices: 0, view: 'plan' }, 'data-wf="view"', 'WiFi steps');
  assert.strictEqual((h.match(/data-wf="view"/g) || []).length, 3);
  assert.ok(/data-v="results"/.test(h)); assert.ok(/aria-current="step"/.test(h));
  assert.ok(/aria-label="WiFi steps"/.test(h));
});

console.log(n + ' tests passed');
