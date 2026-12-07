// Tests for frontend/js/plan-bdfire.js (the fire detection engine; pure, no browser).
//   node testing/unit/bdfire.test.js
// Rooms are chosen so the answer can be worked by hand from the SANS 10139 values in plan-bdrules.js
// (smoke 7.5 m, heat 5.3 m, 0.5 m off the walls, call points 30 m in a straight line, 65 / 60 dB(A)).
const assert = require('assert');
const F = require('../../frontend/js/plan-bdfire.js');
let n = 0; const ok = (name, fn) => { fn(); n++; console.log('ok', name); };
const rect = (x, y, w, h) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
const room = (id, poly, o = {}) => Object.assign({ id, name: id, poly, use: 'office', ceilH: 3 }, o);
const one = (r, st, hand) => F.designRoom('sans', r, st, hand);

ok('6 x 6 office: one smoke detector (the corner is 4.24 m from the middle, within 7.5 m)', () => {
  const r = one(room('a', rect(0, 0, 6, 6)));
  assert.strictEqual(r.type, 'smoke');
  assert.strictEqual(r.radius, 7.5);
  assert.strictEqual(r.detectors.length, 1);
  assert(r.coverage.pass);
});

ok('20 x 6 office: two smoke detectors (one in the middle leaves the corners 10.4 m away)', () => {
  const r = one(room('a', rect(0, 0, 20, 6)));
  assert.strictEqual(r.detectors.length, 2);
  assert(r.coverage.pass);
  for (const d of r.detectors) assert(d[0] >= 0.5 && d[0] <= 19.5 && d[1] >= 0.5 && d[1] <= 5.5, 'kept 0.5 m off the walls');
});

ok('kitchen: heat detectors at 5.3 m; a 10 x 10 kitchen needs more than one (the corner is 7.07 m from the middle)', () => {
  const r = one(room('k', rect(0, 0, 10, 10), { use: 'kitchen' }));
  assert.strictEqual(r.type, 'heat');
  assert.strictEqual(r.radius, 5.3);
  assert(r.detectors.length >= 2 && r.detectors.length <= 4, String(r.detectors.length));
  assert(r.coverage.pass);
});

ok('the room\'s own choice beats the default for its use; "none" leaves it out', () => {
  assert.strictEqual(one(room('k', rect(0, 0, 4, 4), { use: 'kitchen', detector: 'smoke' })).type, 'smoke');
  const r = one(room('w', rect(0, 0, 2, 2), { detector: 'none' }));
  assert.strictEqual(r.skipped, 'no detection');
  assert.strictEqual(r.detectors.length, 0);
});

ok('the project default per use (settings.useDetector) applies', () => {
  assert.strictEqual(one(room('o', rect(0, 0, 4, 4)), { useDetector: { office: 'combo' } }).type, 'combo');
});

ok('an 8 m ceiling is too high for heat (Table 3: 7.5 m) — a fail with a fix to smoke (10.5 m)', () => {
  const r = one(room('k', rect(0, 0, 6, 6), { use: 'kitchen', ceilH: 8 }));
  assert.strictEqual(r.skipped, 'ceiling too high');
  const c = r.checks.find(x => x.severity === 'fail');
  assert(c && c.fix && c.fix.detector === 'smoke');
  const s = one(room('h', rect(0, 0, 6, 6), { ceilH: 13 }));
  assert.strictEqual(s.skipped, 'ceiling too high');
  assert(!s.checks.find(x => x.severity === 'fail').fix, 'nothing a point detector can do above 12.5 m');
});

ok('no ceiling height: the default is used and said', () => {
  const r = one(room('a', rect(0, 0, 4, 4), { ceilH: null }));
  assert.strictEqual(r.ceilH, 3);
  assert(r.checks.some(c => c.severity === 'info' && /no ceiling height/.test(c.text)));
});

ok('detectors placed by hand are checked, not laid out again', () => {
  const good = one(room('a', rect(0, 0, 6, 6)), {}, [[3, 3]]);
  assert.strictEqual(good.detectors.length, 0);
  assert(good.hand && good.coverage.pass);
  const bad = one(room('a', rect(0, 0, 20, 6)), {}, [[2, 3]]);
  const f = bad.checks.find(c => c.severity === 'fail');
  assert(f && f.fix && f.fix.addAt, 'a fix that adds a detector at the worst point');
});

ok('NFPA 72: smoke at 0.7 x 9.1 m = 6.37 m', () => {
  const r = F.designRoom('nfpa72', room('a', rect(0, 0, 6, 6)), {});
  assert(Math.abs(r.radius - 6.37) < 0.01);
  assert.strictEqual(r.detectors.length, 1);
});

ok('call points: one beside the exit door, then by distance along a 70 m corridor (30 m straight line)', () => {
  const corr = room('c', rect(0, 0, 70, 2), { use: 'corridor' });
  const out = F.design({ basis: 'sans', rooms: [corr], doors: [{ x: 0, y: 1, ux: 0, uy: 1, w: 0.9, rooms: ['c'], exit: true }], zones: [] });
  const calls = out.devices.filter(d => d.kind === 'call');
  assert(calls.some(c => c.why === 'exit' && c.x < 0.5), 'one at the exit, on the room side');
  assert(calls.length >= 3, 'a 70 m corridor needs at least three within 30 m');
  for (let x = 0; x <= 70; x += 1) assert(calls.some(c => Math.hypot(c.x - x, c.y - 1) <= 30 + 1e-6), 'every point within 30 m: ' + x);
  assert(out.checks.some(c => c.severity === 'pass' && /call point/.test(c.text)));
});

ok('a door into a stairway is a storey exit: the call point goes on the floor side', () => {
  const off = room('o', rect(0, 0, 10, 10)), st = room('s', rect(10, 0, 4, 10), { use: 'stair' });
  const out = F.design({ basis: 'sans', rooms: [off, st], doors: [{ x: 10, y: 5, ux: 0, uy: 1, w: 0.9, rooms: ['o', 's'] }], zones: [] });
  const cp = out.devices.find(d => d.kind === 'call' && d.why === 'storey exit');
  assert(cp && cp.x < 10 && cp.roomId === 'o');
});

ok('no doors: call points by distance, with a warning', () => {
  const out = F.design({ basis: 'sans', rooms: [room('a', rect(0, 0, 10, 10))], doors: [], zones: [] });
  assert(out.devices.some(d => d.kind === 'call'));
  assert(out.checks.some(c => c.severity === 'warn' && /No doors/.test(c.text)));
});

ok('sounders: 100 dB(A) at 1 m covers a 10 x 10 office alone; the 5 x 5 room next door is reached through the door only when the door loses little', () => {
  const big = room('b', rect(0, 0, 10, 10)), small = room('s', rect(10, 0, 5, 5));
  const door = { x: 10, y: 2.5, ux: 0, uy: 1, w: 0.9, rooms: ['b', 's'] };
  // The small room's far corner is about 10 m from the big room's sounder: 100 - 20 log10(10) = 80 dB(A) less the door.
  // Through a 40 dB door that is about 40 dB(A), short of its 60 dB(A) (25 m²): it needs its own. Through an open doorway, 80 dB(A) is plenty.
  const loud = F.design({ basis: 'sans', rooms: [big, small], doors: [door], zones: [], settings: { doorLossDb: 40 } });
  const quiet = F.design({ basis: 'sans', rooms: [big, small], doors: [door], zones: [], settings: { doorLossDb: 0 } });
  const in_ = (o, id) => o.devices.filter(d => d.kind === 'sounder' && d.roomId === id).length;
  assert.strictEqual(in_(loud, 'b'), 1);
  assert.strictEqual(in_(loud, 's'), 1, 'own sounder behind a 40 dB door');
  assert.strictEqual(in_(quiet, 's'), 0, 'reached through an open doorway');
  for (const s of loud.sound) if (s.target) assert(s.level >= s.target - 1e-6);
});

ok('a room louder than 90 dB(A) gets a sounder / strobe (8.10.2(a))', () => {
  const out = F.design({ basis: 'sans', rooms: [room('p', rect(0, 0, 8, 8), { use: 'plant', backgroundDb: 95 })], doors: [], zones: [] });
  assert(out.devices.some(d => d.type === 'bd_soundersstrobe'));
  assert(!out.devices.some(d => d.type === 'bd_sounder'));
});

ok('zones: each device takes its zone\'s name; a zone over 2000 m² fails; no zones warns', () => {
  const rooms = [room('a', rect(0, 0, 10, 10)), room('b', rect(10, 0, 10, 10))];
  const zones = [{ id: 'z1', name: 'Z1', points: rect(0, 0, 10, 10) }, { id: 'z2', name: 'Z2', points: rect(10, 0, 10, 10) }];
  const out = F.design({ basis: 'sans', rooms, doors: [], zones });
  for (const d of out.devices) assert.strictEqual(d.zone, d.x < 10 ? 'Z1' : 'Z2');
  const big = F.design({ basis: 'sans', rooms: [room('h', rect(0, 0, 50, 50), { use: 'warehouse' })], doors: [], zones: [{ id: 'z', name: 'Z', points: rect(-1, -1, 52, 52) }] });
  assert(big.checks.some(c => c.severity === 'fail' && /2000 m²/.test(c.text)));
  const none = F.design({ basis: 'sans', rooms, doors: [], zones: [] });
  assert(none.checks.some(c => c.severity === 'warn' && /No fire zones/.test(c.text)));
});

ok('BS 5839-1 basis: the provisional warning; checks are sorted fails first', () => {
  const out = F.design({ basis: 'bs5839', rooms: [room('a', rect(0, 0, 6, 6))], doors: [], zones: [] });
  assert(out.checks.some(c => /provisional/.test(c.text)));
  const sev = { fail: 0, warn: 1, info: 2, pass: 3 };
  for (let i = 1; i < out.checks.length; i++) assert(sev[out.checks[i - 1].severity] <= sev[out.checks[i].severity]);
});

ok('no rooms: a fail that says what to do', () => {
  const out = F.design({ basis: 'sans', rooms: [], doors: [], zones: [] });
  assert(out.checks.some(c => c.severity === 'fail' && /No rooms/.test(c.text)));
});

ok('system categories: which rooms get detectors (corridor C, office A opens onto it, store S does not, kitchen K)', () => {
  const rooms = [room('C', rect(0, 0, 20, 2), { use: 'corridor' }), room('A', rect(0, 2, 6, 6)), room('S', rect(6, 2, 4, 4), { use: 'warehouse' }),
    room('K', rect(10, 2, 6, 6), { use: 'kitchen' }), room('P', rect(16, 2, 4, 4), { cover: true })];
  const doors = [{ x: 3, y: 2, ux: 1, uy: 0, w: 0.9, t: 0.1, rooms: ['C', 'A'] }, { x: 7, y: 6, ux: 1, uy: 0, w: 0.9, t: 0.1, rooms: ['S', 'A'] }];
  const got = (cat, basis = 'sans') => F.coverRooms({ basis, settings: { category: cat }, rooms, doors }).filter(r => r.covered).map(r => r.id).join('');
  assert.strictEqual(got('L1'), 'CASKP');
  assert.strictEqual(got('P1'), 'CASKP');
  assert.strictEqual(got('L4'), 'CP');
  assert.strictEqual(got('L3'), 'CAP');
  assert.strictEqual(got('L2'), 'CAKP');
  assert.strictEqual(got('L5'), 'P');
  assert.strictEqual(got('P2'), 'KP');
  assert.strictEqual(got('M'), '');
  assert.strictEqual(got('L4', 'nfpa72'), 'CASKP', 'NFPA 72 has no L4: total coverage');
  const esc = F.coverRooms({ settings: { category: 'L4' }, rooms: [room('A', rect(0, 0, 4, 4), { escape: true }), room('C', rect(4, 0, 4, 4), { use: 'corridor', escape: false })], doors: [] });
  assert.deepStrictEqual(esc.map(r => r.covered), [true, false], 'the room\'s escape flag beats its use');
});

ok('a category leaves rooms out of detection but call points and sounders stay', () => {
  const rooms = [room('C', rect(0, 0, 20, 2), { use: 'corridor' }), room('A', rect(0, 2, 6, 6))];
  const out = F.design({ basis: 'sans', settings: { category: 'L4' }, rooms, doors: [], zones: [] });
  assert.strictEqual(out.rooms.find(r => r.id === 'A').skipped, 'not in category');
  assert(out.devices.every(d => d.kind !== 'detector' || d.roomId === 'C'));
  assert(out.totals.sounders >= 1);
  assert(out.checks.some(c => /Category L4: A needs no automatic detectors/.test(c.text)));
  const m = F.design({ basis: 'sans', settings: { category: 'M' }, rooms, doors: [], zones: [] });
  assert.strictEqual(m.totals.detectors, 0);
  assert(m.totals.sounders >= 1);
  assert(m.checks.some(c => /Category M/.test(c.text)));
  assert.deepStrictEqual(F.categoriesFor('nfpa72').map(c => c.id), ['M', 'L1', 'L5']);
});

console.log(`\n${n} tests passed`);
