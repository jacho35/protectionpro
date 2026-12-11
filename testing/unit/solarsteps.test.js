// SolarBar.stepsFor (frontend/js/solar-bar.js): the Solar steps for a roof or a ground site. Pure.
//   node testing/unit/solarsteps.test.js
const assert = require('assert'), path = require('path');
const B = require(path.join(__dirname, '../../frontend/js/solar-bar.js'));
let n = 0; const ok = (name, fn) => { fn(); n++; console.log('ok -', name); };
const ids = (s) => s.map(x => x[0]);
const done = (s) => s.map(x => (x[2] ? 1 : 0)).join('');

ok('roof steps keep the five of today, in order', () => {
  assert.deepStrictEqual(ids(B.stepsFor('roof', {})), ['north', 'roofs', 'slope', 'panels', 'design']);
});

ok('ground steps: north, site and fence, tables and rows, stations, strings, report', () => {
  assert.deepStrictEqual(ids(B.stepsFor('ground', {})), ['north', 'site', 'tables', 'stations', 'strings', 'design']);
});

ok('a new ground site: nothing ticked; the fence ticks Site; placed tables tick Tables', () => {
  assert.strictEqual(done(B.stepsFor('ground', {})), '000000');
  assert.strictEqual(done(B.stepsFor('ground', { north: true, ground: 1 })), '110000');
  assert.strictEqual(done(B.stepsFor('ground', { north: true, ground: 1, groundArrays: 1 })), '111000');
});

ok('stations tick on an inverter station; strings and report follow the size run', () => {
  const f = { north: true, ground: 1, groundArrays: 1, inv: 10, sized: true, strings: true };
  assert.strictEqual(done(B.stepsFor('ground', f)), '111111');
  assert.strictEqual(done(B.stepsFor('ground', Object.assign({}, f, { sized: false, strings: false }))), '111100');
});

ok('roof slope needs a roof in use and every one checked', () => {
  assert.strictEqual(B.stepsFor('roof', { roofs: 2, inUse: 0, slopeOk: true })[2][2], false);
  assert.strictEqual(B.stepsFor('roof', { roofs: 2, inUse: 2, slopeOk: false })[2][2], false);
  assert.strictEqual(B.stepsFor('roof', { roofs: 2, inUse: 2, slopeOk: true })[2][2], true);
});

console.log(n + ' tests passed');
