// Tests for frontend/js/plan-bdfire.js (fire detection engine, no browser).
//   node testing/unit/bdfire.test.js
// Expected values are hand-derived from the rule tables (SANS 10139:2021 clauses named on each test).
const assert = require('assert');
const F = require('../../frontend/js/plan-bdfire.js');
const G = require('../../frontend/js/plan-bdgeom.js');
let n = 0; const ok = (name, fn) => { fn(); n++; console.log('ok', name); };
const rect = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const kinds = (r, k) => r.devices.filter(d => d.kind === k);
const errs = r => r.checks.filter(c => c.level === 'error');
const room = (o) => Object.assign({ id: 'r1', name: 'Room', points: rect(0, 0, 8, 6), use: 'office', ceilH: 3 }, o);

ok('office 8 x 6, smoke 7.5 m: one detector in the middle, proved (8.15.3(a)(1))', () => {
  const r = F.design({ rooms: [room()], settings: { sounders: false, callPoints: false } });
  assert.strictEqual(kinds(r, 'smoke').length, 1);
  const d = kinds(r, 'smoke')[0];
  assert(Math.hypot(d.x - 4, d.y - 3) < 0.6, 'near the centre');
  assert.strictEqual(d.type, 'bd_smoke'); assert.strictEqual(d.auto, 'fire'); assert.strictEqual(d.name, 'SD-1');
  assert(r.rooms[0].coverage.pass); assert.strictEqual(errs(r).length, 0);
  assert.strictEqual(d.provisional, false);
});

ok('kitchen defaults to heat at 5.3 m (8.15.3(a)(2)); 12 x 12 needs 4 heat detectors', () => {
  const r = F.design({ rooms: [room({ use: 'kitchen', points: rect(0, 0, 12, 12) })], settings: { sounders: false, callPoints: false } });
  assert.strictEqual(r.rooms[0].detector, 'heat');
  assert.strictEqual(r.rooms[0].radius, 5.3);
  // 12 x 12 / (2 x 5.3^2 = 56.2 m² per detector at best) = at least 3; a 2 x 2 grid is 4 and 3 cannot reach the corners
  assert.strictEqual(kinds(r, 'heat').length, 4);
  assert(r.rooms[0].coverage.pass);
});

ok('detector type override: room.detector wins over the use default; project useDetector changes the default', () => {
  const a = F.design({ rooms: [room({ detector: 'combo' })], settings: { sounders: false, callPoints: false } });
  assert.strictEqual(kinds(a, 'combo').length, 1); assert.strictEqual(kinds(a, 'combo')[0].type, 'bd_firecombo');
  const b = F.design({ rooms: [room({ use: 'office' })], settings: { sounders: false, callPoints: false, useDetector: { office: 'heat' } } });
  assert.strictEqual(b.rooms[0].detector, 'heat');
});

ok('combo with the smoke sensor disabled is spaced as heat (8.15.3(a) note 2)', () => {
  const r = F.design({ rooms: [room({ detector: 'combo', points: rect(0, 0, 12, 12) })], settings: { sounders: false, callPoints: false, heatOnly: true } });
  assert.strictEqual(r.rooms[0].radius, 5.3);
  assert.strictEqual(kinds(r, 'combo').length, 4);
});

ok('ceiling above Table 3 limit is an error; between the limits a warning', () => {
  const hi = F.design({ rooms: [room({ ceilH: 13 })], settings: { sounders: false, callPoints: false } });
  assert(errs(hi).some(c => /above the smoke detector limit of 10.5/.test(c.text)));
  const mid = F.design({ rooms: [room({ ceilH: 11 })], settings: { sounders: false, callPoints: false } });
  assert(mid.checks.some(c => c.level === 'warn' && /10 % of the protected area/.test(c.text)));
  const heat = F.design({ rooms: [room({ detector: 'heat', ceilH: 8 })], settings: { sounders: false, callPoints: false } });
  assert(heat.checks.some(c => c.level === 'warn'), 'heat other classes 7.5 m');
});

ok('L-shaped room: every sampled point is within R of a detector that sees it', () => {
  const L = [[0, 0], [14, 0], [14, 5], [5, 5], [5, 14], [0, 14]];
  const r = F.design({ rooms: [room({ points: L })], settings: { sounders: false, callPoints: false } });
  const dets = kinds(r, 'smoke').map(d => [d.x, d.y]);
  assert(G.coverage(L, dets, 7.5 + 0.02).pass);
  assert.strictEqual(errs(r).length, 0);
});

ok('partition wall: detectors on both sides are added', () => {
  const r = F.design({ rooms: [room({ points: rect(0, 0, 8, 4), walls: [[[4, 0], [4, 4]]] })], settings: { sounders: false, callPoints: false } });
  assert.strictEqual(kinds(r, 'smoke').length, 2);
  const xs = kinds(r, 'smoke').map(d => d.x).sort((a, b) => a - b);
  assert(xs[0] < 4 && xs[1] > 4);
});

ok('no detection by choice: no detectors, an info check', () => {
  const r = F.design({ rooms: [room({ detector: 'none' })], settings: { sounders: false, callPoints: false } });
  assert.strictEqual(r.devices.length, 0);
  assert(r.checks.some(c => c.level === 'info' && /by choice/.test(c.text)));
});

ok('call point at each exit, 1.4 m high, inside the room (8.13.2(i))', () => {
  const r = F.design({ rooms: [room({ points: rect(0, 0, 10, 6) })], exits: [{ x: 0, y: 3 }], settings: { sounders: false } });
  const c = kinds(r, 'call'); assert.strictEqual(c.length, 1);
  assert.strictEqual(c[0].mount, 1.4); assert(c[0].x > 0 && c[0].x < 0.5);
  assert(r.rooms[0].callPoints.pass);
});

ok('call points: a 70 x 4 corridor with one exit gets more until every point is within 30 m (8.13.2(e))', () => {
  const r = F.design({ rooms: [room({ use: 'corridor', points: rect(0, 0, 70, 4) })], exits: [{ x: 0, y: 2 }], settings: { sounders: false } });
  const c = kinds(r, 'call');
  assert(c.length >= 2 && c.length <= 3, 'count ' + c.length);
  assert(G.coverage(rect(0, 0, 70, 4), c.map(d => [d.x, d.y]), 30 + 0.02).pass);
  assert(r.rooms[0].callPoints.pass);
});

ok('reduced travel (limited mobility): 16 m straight line (8.13.2(f))', () => {
  const full = F.design({ rooms: [room({ points: rect(0, 0, 40, 4) })], exits: [{ x: 0, y: 2 }], settings: { sounders: false } });
  const red = F.design({ rooms: [room({ points: rect(0, 0, 40, 4), rapidFire: true })], exits: [{ x: 0, y: 2 }], settings: { sounders: false } });
  assert(kinds(red, 'call').length > kinds(full, 'call').length);
  assert.strictEqual(red.rooms[0].callPoints.straight, 16);
});

ok('sounders: 65 dB(A) for a room over 60 m², 60 dB(A) at or under it (8.9.2.1(a)(1)); a room under 1 m² is exempt', () => {
  const small = F.design({ rooms: [room({ points: rect(0, 0, 8, 6) })], settings: { callPoints: false } });
  assert.strictEqual(small.rooms[0].sounders.target, 60);
  const r = F.design({ rooms: [room({ points: rect(0, 0, 10, 8) })], settings: { callPoints: false, sounderDb1m: 100 } });
  assert.strictEqual(kinds(r, 'sounder').length, 1);
  assert.strictEqual(r.rooms[0].sounders.target, 65);
  assert(Math.abs(r.rooms[0].sounders.radius - Math.pow(10, 35 / 20)) < 0.01);
  const tiny = F.design({ rooms: [room({ points: rect(0, 0, 0.9, 0.9) })], settings: { callPoints: false } });
  assert.strictEqual(kinds(tiny, 'sounder').length, 0);
});

ok('sleeping room: 75 dB(A) at the bedhead, a quiet sounder (90 dB at 1 m reaches 5.6 m) needs several along a long room (8.9.2.1(a)(3))', () => {
  const r = F.design({ rooms: [room({ use: 'sleeping', points: rect(0, 0, 40, 4) })], settings: { callPoints: false, sounderDb1m: 90 } });
  assert.strictEqual(r.rooms[0].sounders.target, 75);
  assert(kinds(r, 'sounder').length >= 3, 'count ' + kinds(r, 'sounder').length);
});

ok('visual alarm: sounder + strobe merge into one device at the same point', () => {
  const r = F.design({ rooms: [room({ visual: true })], settings: { callPoints: false } });
  assert.strictEqual(kinds(r, 'sounderstrobe').length, 1);
  assert.strictEqual(kinds(r, 'sounder').length, 0); assert.strictEqual(kinds(r, 'strobe').length, 0);
  assert(r.checks.some(c => /no visual alarm coverage distance/.test(c.text)));
});

ok('NFPA 72: smoke radius 0.7 x 9.1 = 6.37 m, call point within the 61 m travel, strobe 15 cd for a 6 m room', () => {
  const r = F.design({ basis: 'nfpa72', rooms: [room({ points: rect(0, 0, 6, 6), visual: true, backgroundDb: 50 })], exits: [{ x: 0, y: 3 }] });
  assert(Math.abs(r.rooms[0].radius - 6.37) < 0.01);
  assert.strictEqual(r.rooms[0].strobeCd, 15);
  assert.strictEqual(kinds(r, 'call').length, 1);
  assert.strictEqual(kinds(r, 'sounderstrobe').length, 1);
});

ok('NFPA 72: heat above 9.1 m is an error with no devices; sounder asks for the ambient', () => {
  const r = F.design({ basis: 'nfpa72', rooms: [room({ detector: 'heat', ceilH: 10 })], settings: { callPoints: false } });
  assert(errs(r).length >= 1); assert.strictEqual(kinds(r, 'heat').length, 0);
  const s = F.design({ basis: 'nfpa72', rooms: [room()], settings: { callPoints: false } });
  assert(s.checks.some(c => /needs the ambient noise/.test(c.text)));
});

ok('BS 5839-1 basis: same layout as SANS, flagged provisional', () => {
  const a = F.design({ rooms: [room()], settings: { sounders: false, callPoints: false } });
  const b = F.design({ basis: 'bs5839', rooms: [room()], settings: { sounders: false, callPoints: false } });
  assert.strictEqual(kinds(b, 'smoke').length, kinds(a, 'smoke').length);
  assert.strictEqual(kinds(b, 'smoke')[0].provisional, true);
  assert(b.provisional.length > 0 && a.provisional.length === 0);
});

ok('zones: detectors carry the smallest zone name; outside a zone is a warning; a zone over 2000 m² is an error (8.6.2.3(a))', () => {
  const zones = [{ id: 'z1', name: 'Zone 1', points: rect(-1, -1, 9, 7) }, { id: 'z2', name: 'Big', points: rect(100, 0, 150, 50) }];
  const r = F.design({ rooms: [room()], fireZones: zones, settings: { sounders: false, callPoints: false } });
  assert.strictEqual(kinds(r, 'smoke')[0].zone, 'Zone 1');
  assert.strictEqual(r.zones.find(z => z.id === 'z1').devices, 1);
  assert(errs(r).some(c => /Big is 2500/.test(c.text)));
  const out = F.design({ rooms: [room()], fireZones: [{ id: 'z', name: 'Far', points: rect(50, 50, 60, 60) }], settings: { sounders: false, callPoints: false } });
  assert(out.checks.some(c => c.level === 'warn' && /outside every fire zone/.test(c.text)));
});

ok('unknown basis and an open polygon are reported, never thrown', () => {
  assert(errs(F.design({ basis: 'nope', rooms: [] })).length === 1);
  const r = F.design({ rooms: [room({ points: [[0, 0], [1, 1]] })] });
  assert(r.checks.some(c => /not a closed room/.test(c.text)));
});

ok('a whole floor: five mixed rooms designed with no errors, each detector in its room, device ids unique', () => {
  const rooms = [
    room({ id: 'a', points: rect(0, 0, 10, 8) }), room({ id: 'b', use: 'kitchen', points: rect(10, 0, 16, 6) }),
    room({ id: 'c', use: 'corridor', points: rect(0, 8, 30, 10.4) }), room({ id: 'd', use: 'stair', points: rect(16, 0, 20, 5) }),
    room({ id: 'e', use: 'sleeping', points: rect(20, 0, 28, 6) }),
  ];
  const t = Date.now();
  const r = F.design({ rooms, exits: [{ x: 0, y: 9 }, { x: 30, y: 9 }], settings: {} });
  assert(Date.now() - t < 5000, 'took ' + (Date.now() - t) + ' ms');
  assert.strictEqual(errs(r).length, 0, JSON.stringify(errs(r)));
  assert.strictEqual(new Set(r.devices.map(d => d.id)).size, r.devices.length);
  assert.strictEqual(new Set(r.devices.map(d => d.name)).size, r.devices.length);
  r.devices.forEach(d => assert(G.inside(rooms.find(x => x.id === d.room).points, [d.x, d.y]) || G.distToBoundary([d.x, d.y], rooms.find(x => x.id === d.room).points) < 0.3));
  assert(r.summary.heat >= 1 && r.summary.smoke >= 3 && r.summary.call >= 2);
});

ok('fix: a coverage gap offers "add a detector at the gap"; adding it (extras) raises coverage and keeps the proof honest', () => {
  const big = room({ points: [[0, 0], [10, 0], [10, 4.8], [30, 4.8], [30, 5.2], [10, 5.2], [10, 10], [0, 10]] });   // a 20 m spur 0.4 m wide: no allowed position (0.5 m from the walls) reaches its end
  const a = F.design({ rooms: [big], settings: { sounders: false, callPoints: false } });
  const gap = errs(a).find(c => c.fix && c.fix.kind === 'addDevice'); assert(gap, 'a gap check with a fix');
  assert.strictEqual(gap.fix.device, 'smoke'); assert.strictEqual(gap.fix.room, 'r1');
  const b = F.design({ rooms: [big], extras: [{ kind: 'smoke', room: 'r1', x: gap.fix.at[0], y: gap.fix.at[1] }], settings: { sounders: false, callPoints: false } });
  assert.strictEqual(kinds(b, 'smoke').length, kinds(a, 'smoke').length + 1);
  assert(b.rooms[0].coverage.fraction > a.rooms[0].coverage.fraction);
});

ok('fix: devices outside every zone are one warning per room, with "make a zone from this room"', () => {
  const r = F.design({ rooms: [room()], fireZones: [{ id: 'z', name: 'Far', points: rect(50, 50, 60, 60) }], exits: [{ x: 0, y: 3 }], settings: { sounders: false } });
  const w = r.checks.filter(c => /outside every fire zone/.test(c.text)); assert.strictEqual(w.length, 1);
  assert.deepStrictEqual(w[0].fix, { kind: 'zoneForRoom', room: 'r1', label: 'Make a fire zone from this room' });
  assert(/2 devices are outside/.test(w[0].text));
});

ok('verify: placed devices are proved — none, wrong type, a gap, an uncovered exit, outside a zone', () => {
  const rm = room({ points: rect(0, 0, 16, 6) });
  const v = (placed, extra) => F.verify(Object.assign({ rooms: [rm], placed }, extra || {})).checks;
  assert(v([]).some(c => c.level === 'error' && /no fire detector placed/.test(c.text)));
  assert(!v([{ kind: 'smoke', x: 4, y: 3 }, { kind: 'smoke', x: 12, y: 3 }]).some(c => c.level === 'error'), 'two smoke detectors cover 16 x 6');
  const gap = v([{ kind: 'smoke', x: 2, y: 3 }]).find(c => /coverage is not complete/.test(c.text));
  assert(gap && gap.at[0] > 10, 'the far end is the worst point');
  assert(v([{ kind: 'smoke', x: 4, y: 3 }, { kind: 'smoke', x: 12, y: 3 }], { rooms: [room({ points: rect(0, 0, 16, 6), use: 'kitchen' })] }).some(c => c.level === 'warn' && /heat detection suits/.test(c.text)));
  assert(v([{ kind: 'smoke', x: 4, y: 3 }, { kind: 'smoke', x: 12, y: 3 }], { exits: [{ x: 0, y: 3 }] }).some(c => /exit has no call point/.test(c.text)));
  assert(!v([{ kind: 'smoke', x: 4, y: 3 }, { kind: 'smoke', x: 12, y: 3 }, { kind: 'call', x: 0.2, y: 3 }], { exits: [{ x: 0, y: 3 }] }).some(c => c.level === 'error'));
  assert(v([{ kind: 'smoke', x: 4, y: 3 }, { kind: 'smoke', x: 12, y: 3 }], { fireZones: [{ id: 'z', name: 'Far', points: rect(50, 50, 60, 60) }] }).some(c => /outside every fire zone/.test(c.text)));
  assert(v([{ kind: 'smoke', x: 4, y: 3 }, { kind: 'smoke', x: 12, y: 3 }], { rooms: [room({ points: rect(0, 0, 16, 6), ceilH: 13 })] }).some(c => /above the smoke detector limit/.test(c.text)));
});

console.log(n + ' tests passed');
