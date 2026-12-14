// Tests for frontend/js/plan-mvnet.js (MV networks on the site plan: rings, radials, open points, feeds).
//   node testing/unit/mvnet.test.js
const assert = require('assert');
global.escHtml = (s) => String(s);
const M = require('../../frontend/js/plan-mvnet.js');

let n = 0; const ok = (name, fn) => { fn(); n++; console.log('ok', name); };
const el = (id, type, props, name) => ({ id, type, name: name || id, x: 0, y: 0, props: props || {} });
const mv = (id, a, b, len, cable) => ({ id, type: 'mv', fromId: a, toId: b, len: len || 100, cableType: cable || '95mm² 3c Al' });
const build = (elements, routes, extra) => M.build(Object.assign({ elements, routes, lenM: (r) => r.len }, extra || {}));

// The design's Ring A: SS-01 → TX-01 → TX-02 → RMU-01 (open) → TX-03 → TX-04 → SS-01, and Radial B: SS-01 → TX-05 → TX-06.
const ringA = (openOn) => {
  const els = [el('SS', 'substation', { voltage: '11/0.4 kV' }, 'SS-01'), el('T1', 'minisub', {}, 'TX-01'), el('T2', 'minisub', {}, 'TX-02'),
    el('R1', 'rmu', { openPoint: openOn === 'R1' }, 'RMU-01'), el('T3', 'minisub', { openPoint: openOn === 'T3' }, 'TX-03'), el('T4', 'minisub', {}, 'TX-04')];
  const rts = [mv('a', 'SS', 'T1', 120), mv('b', 'T1', 'T2', 185), mv('c', 'T2', 'R1', 60), mv('d', 'R1', 'T3', 70), mv('e', 'T3', 'T4', 150), mv('f', 'T4', 'SS', 90)];
  return { els, rts };
};

ok('a closed loop is a ring, rooted at the substation, split at the open point', () => {
  const { els, rts } = ringA('R1');
  const N = build(els, rts);
  assert.strictEqual(N.nets.length, 1);
  const r = N.nets[0];
  assert(r.ring); assert.strictEqual(r.supply, 'SS'); assert.deepStrictEqual(r.openIds, ['R1']);
  assert.strictEqual(r.name, 'Ring A'); assert.strictEqual(r.voltage, '11 kV');
  assert.strictEqual(r.pathText, 'SS-01 → TX-01 → TX-02 → RMU-01 ‖ TX-03 → TX-04 → SS-01');
  assert.deepStrictEqual(r.minisubs, ['T1', 'T2', 'T3', 'T4']);
  assert.deepStrictEqual([r.tags.T1, r.tags.T2, r.tags.T3, r.tags.T4], ['A1', 'A2', 'A3', 'A4']);
  // feeds: T1 and T4 straight from the supply; T2 from T1; T3 from T4 (the walk does not go on past RMU-01)
  assert.strictEqual(r.feeds.T1.parent, null); assert(r.feeds.T1.fromSupply); assert.strictEqual(r.feeds.T1.len, 120);
  assert.strictEqual(r.feeds.T4.parent, null); assert.strictEqual(r.feeds.T4.len, 90);
  assert.strictEqual(r.feeds.T2.parent, 'T1'); assert.strictEqual(r.feeds.T2.len, 185);
  assert.strictEqual(r.feeds.T3.parent, 'T4'); assert.strictEqual(r.feeds.T3.len, 150);
});

ok('moving the open point to a minisub moves where the ring splits', () => {
  const { els, rts } = ringA('T3');
  const r = build(els, rts).nets[0];
  assert.deepStrictEqual(r.openIds, ['T3']);
  // RMU-01 now passes through: T3 is fed one way only and not walked past
  assert.strictEqual(r.feeds.T3.parent !== undefined, true);
  assert(r.pathText.includes('‖'));
});

ok('a ring with no open point is still a ring, and an Issues row', () => {
  const { els, rts } = ringA(null);
  global.AppState = undefined;
  const N = build(els, rts);
  assert(N.nets[0].ring); assert.deepStrictEqual(N.nets[0].openIds, []);
  M._cache = { sig: 'x', val: N }; const cur = M.current; M.current = () => N;
  const iss = M.issues(); M.current = cur; M._cache = null;
  assert(iss.some(i => i.key === 'mvnet-open:SS/a' && /no open point/.test(i.text) && i.go === 'plan:SS'));
});

ok('a radial through a joint: the joint is walked through, lengths add up, the first route\'s cable is kept', () => {
  const els = [el('RMU', 'rmu', {}, 'RMU-IN'), el('J', 'joint'), el('T5', 'minisub', {}, 'TX-05'), el('T6', 'minisub', {}, 'TX-06')];
  const rts = [mv('a', 'RMU', 'J', 40, '185mm² 3c Al'), mv('b', 'J', 'T5', 60, '95mm² 3c Al'), mv('c', 'T5', 'T6', 200)];
  const r = build(els, rts).nets[0];
  assert(!r.ring); assert.strictEqual(r.supply, 'RMU'); assert.strictEqual(r.name, 'Radial A');
  assert.strictEqual(r.feeds.T5.parent, null); assert.strictEqual(r.feeds.T5.len, 100); assert.strictEqual(r.feeds.T5.cable, '185mm² 3c Al');
  assert.strictEqual(r.feeds.T6.parent, 'T5'); assert.strictEqual(r.pathText, 'RMU-IN → TX-05 → TX-06');
});

ok('without a substation or RMU the supply is the minisub ranked first; it has no parent', () => {
  const els = [el('X', 'minisub', {}, 'TX-X'), el('Y', 'minisub', {}, 'TX-Y'), el('Z', 'minisub', {}, 'TX-Z')];
  const rts = [mv('a', 'X', 'Y'), mv('b', 'Y', 'Z')];
  const r = build(els, rts, { rank: (e) => ({ X: 2, Y: 0, Z: 1 })[e.id] }).nets[0];
  assert.strictEqual(r.root, 'Y'); assert.strictEqual(r.supply, null); assert(r.feeds.Y.root);
  assert.strictEqual(r.feeds.X.parent, 'Y'); assert.strictEqual(r.feeds.Z.parent, 'Y');
});

ok('an intake RMU at the end of a line beats an RMU inside the network', () => {
  const els = [el('Rmid', 'rmu', {}, 'RMU-A'), el('Rin', 'rmu', {}, 'RMU-B'), el('T', 'minisub'), el('U', 'minisub')];
  const rts = [mv('a', 'Rin', 'T'), mv('b', 'T', 'Rmid'), mv('c', 'Rmid', 'U')];
  assert.strictEqual(build(els, rts).nets[0].supply, 'Rin');
});

ok('networks get stable letters and colours, a typed name wins, a minisub with no MV cable is listed', () => {
  const { els, rts } = ringA('R1');
  els.push(el('T5', 'minisub', {}, 'TX-05'), el('T6', 'minisub', {}, 'TX-06'), el('T7', 'minisub', {}, 'TX-07'), el('SS2', 'substation', {}, 'SS-02'));
  rts.push(mv('g', 'SS2', 'T5'), mv('h', 'T5', 'T6'));
  const N = build(els, rts, { names: { 'SS2/g': 'Feeder 3 from Main Sub' } });
  assert.strictEqual(N.nets.length, 2);
  assert.strictEqual(N.nets[0].key, 'SS/a'); assert.strictEqual(N.nets[0].letter, 'A');
  assert.strictEqual(N.nets[1].name, 'Feeder 3 from Main Sub'); assert.strictEqual(N.nets[1].defaultName, 'Radial B');
  assert.notStrictEqual(N.nets[0].colour, N.nets[1].colour);
  assert.deepStrictEqual(N.noMv.map(e => e.id), ['T7']);
  assert.strictEqual(N.byRoute.g, N.nets[1]); assert.strictEqual(N.byEl.T3, N.nets[0]);
});

ok('installed kVA adds up the minisubs whose rating is known', () => {
  const { els, rts } = ringA('R1');
  const r = build(els, rts, { kvaOf: (e) => ({ T1: 500, T2: 1000, T3: 500, T4: 1000 })[e.id] }).nets[0];
  assert.strictEqual(r.installedKva, 3000);
});

ok('one substation feeding a ring and a radial: two networks, each from the substation', () => {
  const { els, rts } = ringA('R1');
  els.push(el('T5', 'minisub', {}, 'TX-05'), el('T6', 'minisub', {}, 'TX-06'));
  rts.push(mv('g', 'SS', 'T5', 200), mv('h', 'T5', 'T6', 300));
  const N = build(els, rts);
  assert.strictEqual(N.nets.length, 2);
  const [a, b] = N.nets;
  assert(a.ring && !b.ring); assert.strictEqual(a.name, 'Ring A'); assert.strictEqual(b.name, 'Radial B');
  assert.strictEqual(a.pathText, 'SS-01 → TX-01 → TX-02 → RMU-01 ‖ TX-03 → TX-04 → SS-01');
  assert.strictEqual(b.pathText, 'SS-01 → TX-05 → TX-06');
  assert.deepStrictEqual([b.tags.T5, b.tags.T6], ['B1', 'B2']);
  assert.strictEqual(b.feeds.T5.parent, null); assert.strictEqual(b.feeds.T5.len, 200); assert.strictEqual(b.feeds.T6.parent, 'T5');
  assert.notStrictEqual(a.key, b.key);
});

ok('a feeder tied to a second substation is not walked into it', () => {
  const els = [el('S1', 'substation', {}, 'SS-01'), el('S2', 'substation', {}, 'SS-02'), el('T', 'minisub', {}, 'TX-1'), el('U', 'minisub', {}, 'TX-2')];
  const rts = [mv('a', 'S1', 'T'), mv('b', 'T', 'U'), mv('c', 'U', 'S2')];
  const N = build(els, rts);
  assert.strictEqual(N.nets.length, 1); const n0 = N.nets[0];
  assert.strictEqual(n0.supply, 'S1'); assert.deepStrictEqual(n0.supplies, ['S1', 'S2']);
  assert.strictEqual(n0.feeds.U.parent, 'T');
});

ok('letters run past Z', () => { assert.strictEqual(M.letter(0), 'A'); assert.strictEqual(M.letter(25), 'Z'); assert.strictEqual(M.letter(26), 'AA'); });

console.log(`${n} passed`);
