// SpaceCard (frontend/js/space-card.js): the study rows of the "Use this space for" card. Pure.
//   node testing/unit/spacecard.test.js
const assert = require('assert'), path = require('path');
const S = require(path.join(__dirname, '../../frontend/js/space-card.js'));
let n = 0; const ok = (name, fn) => { fn(); n++; console.log('ok -', name); };
const room = (extra) => ({ id: 'r1', name: 'Office', points: [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 5 }], ...extra });
const ctx = (extra) => Object.assign({ vis: () => true, light: null, aps: 0, cams: 0, task: 'Office', wifi: { name: 'General', own: false }, cctv: { name: 'Observe', own: true }, fire: 'Detector from the use (auto)' }, extra);
const by = (rows, id) => rows.find(r => r.id === id);

ok('an indoor room gets lighting, WiFi, CCTV and fire rows; fire has no button', () => {
  const r = S.rows(room(), ctx());
  assert.deepStrictEqual(r.map(x => x.id), ['lighting', 'wifi', 'cctv', 'fire']);
  assert.strictEqual(by(r, 'fire').action, null);
});

ok('nothing placed yet: WiFi and CCTV offer Add, lighting is not calculated', () => {
  const r = S.rows(room(), ctx());
  assert.strictEqual(by(r, 'wifi').action, 'Add'); assert.strictEqual(by(r, 'wifi').state, 'todo');
  assert.strictEqual(by(r, 'cctv').action, 'Add');
  assert.ok(/not calculated/.test(by(r, 'lighting').text));
  assert.strictEqual(by(r, 'lighting').state, 'todo');
});

ok('devices on the floor: Open, and the text counts them', () => {
  const r = S.rows(room(), ctx({ aps: 3, cams: 1 }));
  assert.strictEqual(by(r, 'wifi').action, 'Open'); assert.ok(/3 access points/.test(by(r, 'wifi').text));
  assert.ok(/1 camera on/.test(by(r, 'cctv').text));
  assert.ok(/set in CCTV/.test(by(r, 'cctv').text));
});

ok('lighting result: pass is ok, fail and stale are warnings, Em is shown', () => {
  let r = S.rows(room(), ctx({ light: { verdict: 'Pass', stale: false, em: { v: 512.4 } } }));
  assert.strictEqual(by(r, 'lighting').state, 'ok'); assert.ok(/Passes/.test(by(r, 'lighting').text)); assert.ok(/512 lx/.test(by(r, 'lighting').text));
  r = S.rows(room(), ctx({ light: { verdict: 'Fail', stale: false } }));
  assert.strictEqual(by(r, 'lighting').state, 'warn'); assert.ok(/Fails/.test(by(r, 'lighting').text));
  r = S.rows(room(), ctx({ light: { verdict: 'Pass', stale: true } }));
  assert.strictEqual(by(r, 'lighting').state, 'warn'); assert.ok(/out of date/.test(by(r, 'lighting').text));
});

ok('an outdoor area gets lighting and CCTV only; other kinds get nothing', () => {
  assert.deepStrictEqual(S.rows(room({ kind: 'outdoor' }), ctx()).map(x => x.id), ['lighting', 'cctv']);
  assert.deepStrictEqual(S.rows(room({ kind: 'fence' }), ctx()), []);
  assert.deepStrictEqual(S.rows(room({ kind: 'sports' }), ctx()), []);
});

ok('a study tab that is off gets no row', () => {
  const r = S.rows(room(), ctx({ vis: (ws) => ws === 'lighting' }));
  assert.deepStrictEqual(r.map(x => x.id), ['lighting', 'fire']);
});

console.log(n + ' tests passed');
