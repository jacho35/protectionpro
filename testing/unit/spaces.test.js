// SpacesWS (frontend/js/spaces.js): the rows of the Spaces tab. Pure.
//   node testing/unit/spaces.test.js
const assert = require('assert'), path = require('path');
const S = require(path.join(__dirname, '../../frontend/js/spaces.js'));
let n = 0; const ok = (name, fn) => { fn(); n++; console.log('ok -', name); };
const sq = (x, size) => [{ x, y: 0 }, { x: x + size, y: 0 }, { x: x + size, y: size }, { x, y: size }];
const room = (id, extra) => Object.assign({ id, name: id, points: sq(0, 100) }, extra);
const pm = (floors, solar) => ({ floors, settings: { solar: solar || {} } });
const env = (extra) => Object.assign({ lightRows: () => [], scaleOf: (d) => (d.scale && d.scale.factor) || 0, useName: (r) => r.use || '', wifi: () => ({ name: 'General', own: false }), cctv: () => ({ name: 'Observe', own: false }), fire: () => 'Auto' }, extra);
const by = (rs, id) => rs.find(r => r.id === id);

ok('rooms from every floor, with the floor name and the area from that floor\'s scale', () => {
  const p = pm([{ id: 'g', name: 'Ground', data: { scale: { factor: 0.1 }, rooms: [room('a', { use: 'office' })] } }, { id: 'f1', name: 'First', data: { scale: { factor: 0.05 }, rooms: [room('b', { use: 'office' })] } }]);
  const rs = S.rows(p, env());
  assert.strictEqual(rs.length, 2);
  assert.strictEqual(by(rs, 'a').floor, 'Ground'); assert.strictEqual(by(rs, 'b').floor, 'First');
  assert.ok(Math.abs(by(rs, 'a').area - 100) < 1e-9);          // 100 px square at 0.1 m/px = 10 m x 10 m
  assert.ok(Math.abs(by(rs, 'b').area - 25) < 1e-9);
});

ok('a room with no use is red; fire, WiFi and CCTV targets are not asked for outdoor areas except CCTV', () => {
  const p = pm([{ id: 'g', name: 'Ground', data: { scale: { factor: 1 }, rooms: [room('a'), room('car', { kind: 'outdoor' })] } }]);
  const rs = S.rows(p, env());
  assert.strictEqual(by(rs, 'a').status, 'bad');
  assert.strictEqual(by(rs, 'car').wifi, null);
  assert.ok(by(rs, 'car').cctv);
  assert.strictEqual(by(rs, 'car').fire, '');
  assert.strictEqual(by(rs, 'car').kindName, 'Outdoor area');
});

ok('lighting state: pass, fail, stale and not calculated map to ok / warn', () => {
  const p = pm([{ id: 'g', name: 'G', data: { rooms: [room('a', { use: 'office' }), room('b', { use: 'office' }), room('c', { use: 'office' }), room('d', { use: 'office' })] } }]);
  const rs = S.rows(p, env({ lightRows: () => [{ id: 'a', verdict: 'Pass' }, { id: 'b', verdict: 'Fail' }, { id: 'c', verdict: 'Pass', stale: true }] }));
  assert.deepStrictEqual(['a', 'b', 'c', 'd'].map(i => by(rs, i).light), ['Passes', 'Fails', 'Out of date', 'Not calculated']);
  assert.deepStrictEqual(['a', 'b', 'c', 'd'].map(i => by(rs, i).status), ['ok', 'warn', 'warn', 'warn']);
});

ok('fences and obtrusive-light checks: fences are listed, obtrusive checks are not', () => {
  const p = pm([{ id: 'g', name: 'G', data: { rooms: [room('fn', { kind: 'fence' }), room('ob', { kind: 'obtrusive' })] } }]);
  const rs = S.rows(p, env());
  assert.deepStrictEqual(rs.map(r => r.id), ['fn']);
});

ok('solar roofs are rows: left out and placed are fine, drawn without panels needs attention', () => {
  const p = pm([{ id: 'g', name: 'G', data: { rooms: [] } }], { roofs: [{ id: 'r1', name: 'North roof', points: sq(0, 10), array: true }, { id: 'r2', name: 'Shed', points: sq(0, 10), use: false }, { id: 'r3', name: 'Ground array 1', shape: 'ground', points: sq(0, 10) }] });
  const rs = S.rows(p, env());
  assert.deepStrictEqual(rs.map(r => [r.id, r.status, r.kindName]), [['r1', 'ok', 'Roof'], ['r2', 'ok', 'Roof'], ['r3', 'warn', 'Ground array']]);
});

ok('a room shared by two floors is listed once; a plan with no floors list is one floor', () => {
  const shared = room('x', { use: 'office' });
  const p = pm([{ id: 'a', name: 'A', data: { rooms: [shared] } }, { id: 'b', name: 'B', data: { rooms: [shared, room('y', { use: 'office' })] } }]);
  assert.strictEqual(S.rows(p, env()).length, 2);
  const flat = S.rows({ rooms: [room('z', { use: 'office' })], settings: {} }, env());
  assert.strictEqual(flat.length, 1);
});

ok('counts', () => {
  const p = pm([{ id: 'g', name: 'G', data: { rooms: [room('a'), room('b', { use: 'office' })] } }]);
  const c = S.counts(S.rows(p, env({ lightRows: () => [{ id: 'b', verdict: 'Pass' }] })));
  assert.deepStrictEqual(c, { total: 2, bad: 1, warn: 0, ok: 1 });
});

ok('bulk: picked indoor rooms are grouped by floor in floor order; roofs, areas and unknown ids are left out', () => {
  const p = pm([{ id: 'g', name: 'G', data: { rooms: [room('a', { use: 'office' }), room('b'), room('car', { kind: 'outdoor' })] } }, { id: 'f', name: 'F', data: { rooms: [room('c')] } }], { roofs: [{ id: 'r1', points: sq(0, 10) }] });
  const rs = S.rows(p, env());
  const g = S.groupByFloor(rs, new Set(['c', 'a', 'car', 'r1', 'nope']));
  assert.deepStrictEqual(JSON.parse(JSON.stringify(g)), [{ floorId: 'g', ids: ['a'] }, { floorId: 'f', ids: ['c'] }]);
  assert.deepStrictEqual(S.groupByFloor(rs, new Set()), []);
});

console.log(n + ' tests passed');
