// RoomUses (frontend/js/room-uses.js): the shared room use, ceiling height and escape flag, the old-file migration
// and each tool's default from the use.
//   node testing/unit/roomuses.test.js
const assert = require('assert'), path = require('path');
const U = require(path.join(__dirname, '../../frontend/js/room-uses.js'));
let n = 0; const ok = (name, fn) => { fn(); n++; console.log('ok -', name); };
const sq = (extra) => ({ id: 'r1', name: 'R1', points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }], ...extra });

ok('every use maps to a lighting task, a fire use, a WiFi target and a CCTV level', () => {
  const ids = new Set();
  for (const u of U.USES) {
    assert.ok(u.id && u.name && u.light && u.fire && u.wifi && u.cctv, u.id);
    assert.ok(['general', 'video', 'low', 'none'].includes(u.wifi), u.id + ' wifi');
    assert.ok(['none', 'detect', 'observe', 'recognise', 'identify'].includes(u.cctv), u.id + ' cctv');
    assert.ok(Object.values(U.FROM_FIRE).includes(u.fire) || u.fire === 'other', u.id + ' fire');
    assert.ok(!ids.has(u.id)); ids.add(u.id);
  }
  for (const f of Object.values(U.FROM_FIRE)) assert.ok(U.byId(f), 'fire use ' + f + ' has a shared use');
});

ok('a room with no use keeps every tool\'s old default', () => {
  const r = sq();
  assert.strictEqual(U.lightTask(r), U.OLD.light);
  assert.strictEqual(U.fireUse(r), null);
  assert.strictEqual(U.wifiUse(r), 'general');
  assert.strictEqual(U.cctvUse(r), 'observe');
  assert.strictEqual(U.escapeOf(r), false);
  assert.strictEqual(U.ceilOf(r), null);
  assert.strictEqual(U.ceilOf(r, 3), 3);
});

ok('a use gives each tool its default; a tool override wins', () => {
  const r = sq({ use: 'corridor' });
  assert.strictEqual(U.lightTask(r), 'gen_corridor');
  assert.strictEqual(U.fireUse(r), 'corridor');
  assert.strictEqual(U.wifiUse(r), 'low');
  assert.strictEqual(U.wifiUse(r, { r1: 'video' }), 'video');
  assert.strictEqual(U.cctvUse(r, { r2: 'identify' }), 'observe');
  assert.strictEqual(U.escapeOf(r), true);
  r.escape = false; assert.strictEqual(U.escapeOf(r), false);
  assert.ok(U.isOverride(r, 'wifi', 'video'));
  assert.ok(!U.isOverride(r, 'wifi', 'low'));
});

ok('ceiling height: the room\'s own, else lighting\'s, else fire\'s', () => {
  assert.strictEqual(U.ceilOf(sq({ ceilH: 3.4, lighting: { ceilH: 2.7 } })), 3.4);
  assert.strictEqual(U.ceilOf(sq({ lighting: { ceilH: 2.7 }, fire: { ceilH: 4 } })), 2.7);
  assert.strictEqual(U.ceilOf(sq({ fire: { ceilH: 4 } })), 4);
  const r = sq({ lighting: { ceilH: 2.7, task: 'off_writing' }, fire: { ceilH: 4 } });
  U.setCeil(r, '3.2');
  assert.strictEqual(r.ceilH, 3.2); assert.strictEqual(r.lighting.ceilH, 3.2); assert.ok(!('ceilH' in r.fire));
  U.setCeil(r, ''); assert.ok(!('ceilH' in r));
});

ok('a change of use moves a lighting task that followed the old use, never an edited or hand-picked one', () => {
  const calls = [];
  const apply = (room, key) => { calls.push(key); room.lighting = { ...room.lighting, task: key }; };
  const a = sq({ use: 'office', lighting: { task: 'off_writing' } });
  U.setUse(a, 'corridor', apply);
  assert.strictEqual(a.use, 'corridor'); assert.deepStrictEqual(calls, ['gen_corridor']);
  const b = sq({ use: 'office', lighting: { task: 'off_cad' } });   // picked by hand
  U.setUse(b, 'corridor', apply);
  assert.strictEqual(b.lighting.task, 'off_cad');
  const c = sq({ use: 'office', lighting: { task: 'off_writing', edited: true } });
  U.setUse(c, 'corridor', apply);
  assert.strictEqual(c.lighting.task, 'off_writing');
  const d = sq({ fire: { use: 'kitchen', detector: 'heat' } });
  U.setUse(d, 'plant', apply);
  assert.strictEqual(d.use, 'plant'); assert.ok(!('use' in d.fire)); assert.strictEqual(d.fire.detector, 'heat');
  U.setUse(d, ''); assert.ok(!('use' in d));
});

ok('escape: yes / no / back to the use', () => {
  const r = sq({ use: 'office' });
  U.setEscape(r, 'yes'); assert.strictEqual(r.escape, true);
  U.setEscape(r, 'no'); assert.strictEqual(r.escape, false);
  U.setEscape(r, 'auto'); assert.ok(!('escape' in r));
});

ok('migration fills use and ceiling from the old fields, on every floor, and freezes WiFi / CCTV defaults', () => {
  const a = sq({ id: 'a', fire: { use: 'corridor', ceilH: 3.6 } });
  const b = sq({ id: 'b', lighting: { ceilH: 2.9, task: 'gen_wc' } });
  const out = sq({ id: 'o', kind: 'outdoor', fire: { use: 'office' } });
  const already = sq({ id: 'c', use: 'office', ceilH: 3, fire: { use: 'kitchen' } });
  const pm = { settings: { wifi: { uses: {} }, cctv: {} }, floors: [{ id: 'f1', data: { rooms: [a, out] } }, { id: 'f2', data: { rooms: [b, already] } }] };
  const n = U.migrate(pm);
  assert.strictEqual(n, 2);
  assert.strictEqual(a.use, 'corridor'); assert.strictEqual(a.ceilH, 3.6);
  assert.strictEqual(b.use, undefined); assert.strictEqual(b.ceilH, 2.9);
  assert.strictEqual(out.use, undefined);
  assert.strictEqual(already.use, 'office'); assert.strictEqual(already.ceilH, 3);
  assert.strictEqual(pm.settings.wifi.uses.a, 'general');    // corridor would give 'low': the old default kept
  assert.ok(!('a' in (pm.settings.cctv.uses || {})));        // corridor gives 'observe', the old default already
  assert.strictEqual(a.fire.use, 'corridor');                 // nothing deleted
  assert.strictEqual(U.migrate(pm), 0);                       // a second run changes nothing
});

ok('options list every use, the picked one selected', () => {
  const h = U.options('kitchen');
  assert.strictEqual((h.match(/<option/g) || []).length, U.USES.length + 1);
  assert.ok(/value="kitchen" selected/.test(h));
});

console.log(`\n${n} passed`);
