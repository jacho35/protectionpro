// RoomSchedule (frontend/js/room-schedule.js): the CSV out and back in.
//   node testing/unit/roomschedule.test.js
const assert = require('assert'), path = require('path');
global.AppState = {}; global.escHtml = s => String(s);
const S = require(path.join(__dirname, '../../frontend/js/room-schedule.js'));
const U = require(path.join(__dirname, '../../frontend/js/room-uses.js'));
let n = 0; const ok = (name, fn) => { fn(); n++; console.log('ok -', name); };

ok('CSV out: one row per room, quoted where needed, escape as auto / yes / no', () => {
  const csv = S.toCsv([{ id: 'a', name: 'Office, east', use: 'office', ceilH: 2.7, area: 12.345 }, { id: 'b', name: 'Hall "B"', escape: true }]);
  const lines = csv.trim().split('\r\n');
  assert.strictEqual(lines[0], 'id,name,use,ceiling_m,escape,area_m2');
  assert.strictEqual(lines[1], 'a,"Office, east",office,2.7,auto,12.35');
  assert.strictEqual(lines[2], 'b,"Hall ""B""",,,yes,');
});

ok('CSV in reads back what went out (quotes, commas, a byte-order mark, CRLF)', () => {
  const rows = S.parseCsv('﻿' + S.toCsv([{ id: 'a', name: 'Office, east', use: 'office', ceilH: 2.7 }, { id: 'b', name: 'Line\nbreak', escape: false }]));
  assert.strictEqual(rows.length, 2);
  assert.deepStrictEqual(rows[0], { id: 'a', name: 'Office, east', use: 'office', ceiling_m: '2.7', escape: 'auto', area_m2: '' });
  assert.strictEqual(rows[1].name, 'Line\nbreak'); assert.strictEqual(rows[1].escape, 'no');
});

ok('applying a CSV: matched by id, else by name; a use by id or name; blanks change nothing', () => {
  const rooms = [{ id: 'a', name: 'Office' }, { id: 'b', name: 'Corridor', use: 'corridor', ceilH: 3 }, { id: 'c', name: 'Store' }];
  const set = (rm, k, v) => k === 'use' ? U.setUse(rm, v) : k === 'ceilH' ? U.setCeil(rm, v) : U.setEscape(rm, v);
  const rows = S.parseCsv('id,name,use,ceiling_m,escape\na,Office 1,Meeting / boardroom,2.8,\n,corridor,,,no\nx,Nowhere,office,3,\n,Store,kitchen,,yes\n');
  const res = S.applyCsv(rooms, rows, set, U.USES);
  assert.strictEqual(res.changed, 3); assert.deepStrictEqual(res.unmatched, ['Nowhere']);
  assert.strictEqual(rooms[0].name, 'Office 1'); assert.strictEqual(rooms[0].use, 'meeting'); assert.strictEqual(rooms[0].ceilH, 2.8);
  assert.strictEqual(rooms[1].use, 'corridor'); assert.strictEqual(rooms[1].ceilH, 3); assert.strictEqual(rooms[1].escape, false);
  assert.strictEqual(rooms[2].use, 'kitchen'); assert.strictEqual(rooms[2].escape, true);
  assert.strictEqual(S.applyCsv(rooms, rows, set, U.USES).changed, 0, 'a second import changes nothing');
});

console.log(`\n${n} passed`);
