// Tests for frontend/js/plan-mverf.js (erven supplied at MV: NMD shared between their minisubs, erf lookups, Issues;
// bulk LV erven: the minisub they are fed from, their NMD per Demand row, volt drop and Issues).
//   node testing/unit/mverf.test.js
const assert = require('assert');
global.escHtml = (s) => String(s);
const sq = (x0, y0, x1, y1) => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
const erf = (id, name, boundary, props) => ({ id, type: 'erf', name, x: (boundary[0].x + boundary[2].x) / 2, y: (boundary[0].y + boundary[2].y) / 2, boundary, props: props || {} });
const ms = (id, name, x, y, props, reticId) => ({ id, type: 'minisub', name, x, y, props: props || {}, reticId: reticId || 'row_' + id });
const TX = { t500: 500, t1000: 1000 };
const setup = (elements, rows) => {
  global.AppState = { planMarkup: { settings: { domain: 'retic' }, elements, routes: [] }, reticulation: { minisubs: rows || [] }, reticResults: null };
  global.Retic = {
    _txOptions: () => Object.entries(TX).map(([id, kva]) => ({ id, kva })),
    _minisubTx: (row, d) => { const k = row && row.txTypeId ? TX[row.txTypeId] : (d ? [500, 1000].find(v => v >= d) || 1000 : null); return k ? { kva: k } : null; },
  };
};
const M = require('../../frontend/js/plan-mverf.js');

let n = 0; const ok = (name, fn) => { fn(); n++; console.log('ok', name); };
const near = (a, b, what) => assert(Math.abs(a - b) < 1e-6, `${what || ''} ${a} ≠ ${b}`);

ok('the NMD is shared by rating: 1 200 kVA on 500 + 1 000 kVA is 400 + 800', () => {
  const s = M.shareOut(1200, [{ id: 'a', kva: 500 }, { id: 'b', kva: 1000 }]);
  near(s.a.share, 400); near(s.b.share, 800); near(s.a.frac + s.b.frac, 1);
});
ok('a minisub on Auto counts as the mean of the picked ones; none picked shares equally', () => {
  const s = M.shareOut(900, [{ id: 'a', kva: 500 }, { id: 'b', kva: null }, { id: 'c', kva: 1000 }]);
  near(s.b.weight, 750); assert(s.b.auto && !s.a.auto); near(s.a.share + s.b.share + s.c.share, 900);
  const e = M.shareOut(900, [{ id: 'a' }, { id: 'b' }, { id: 'c' }]);
  near(e.a.share, 300); near(e.c.share, 300);
});
ok('the erf a point stands in is the smallest boundary round it', () => {
  const big = erf('E1', '1204', sq(0, 0, 100, 100)), small = erf('E2', '1204A', sq(10, 10, 40, 40));
  setup([big, small]);
  assert.strictEqual(M.erfAt({ x: 20, y: 20 }).id, 'E2');
  assert.strictEqual(M.erfAt({ x: 80, y: 80 }).id, 'E1');
  assert.strictEqual(M.erfAt({ x: 200, y: 80 }), null);
  assert.strictEqual(M.erfNear({ x: 205, y: 50 }, 160).id, 'E1');   // no boundary round it: the nearest erf point within the tolerance
});
ok('Demand gets each minisub row its share, keyed by the Demand row; an LV-service erf gives nothing', () => {
  const e = erf('E', '1204', sq(0, 0, 100, 100), { supply: 'mv', nmdKva: 1200 });
  const lv = erf('L', '1207', sq(200, 0, 300, 100), { nmdKva: 999 });
  const a = ms('A', 'TX-01', 20, 20, { servesErf: 'E' }), b = ms('B', 'TX-02', 80, 20, { servesErf: 'E' }), c = ms('C', 'TX-06', 250, 50, { servesErf: 'L' });
  setup([e, lv, a, b, c], [{ id: 'row_A', txTypeId: 't500' }, { id: 'row_B', txTypeId: 't1000' }, { id: 'row_C' }]);
  const d = M.demandByRow();
  near(d.row_A.kva, 400); near(d.row_B.kva, 800); assert.strictEqual(d.row_A.erf, 'Erf 1204'); assert.strictEqual(d.row_A.n, 2);
  assert(!d.row_C, 'LV-service erf');
  near(M.installed(e), 1500);
});
ok('Issues: no minisub, no NMD, NMD over installed, a minisub outside its erf', () => {
  const e1 = erf('E1', '1', sq(0, 0, 100, 100), { supply: 'mv' });
  const e2 = erf('E2', '2', sq(200, 0, 300, 100), { supply: 'mv', nmdKva: 2000 });
  const x = ms('X', 'TX-9', 250, 50, { servesErf: 'E2' }), y = ms('Y', 'TX-8', 500, 50, { servesErf: 'E2' });
  setup([e1, e2, x, y], [{ id: 'row_X', txTypeId: 't500' }, { id: 'row_Y', txTypeId: 't1000' }]);
  const keys = M.issues().map(i => i.key).sort();
  assert.deepStrictEqual(keys, ['mverf-nmd:E1', 'mverf-none:E1', 'mverf-out:Y', 'mverf-over:E2']);
  assert.strictEqual(M.issues().find(i => i.key === 'mverf-over:E2').sev, 'fail');
});
ok('strays: a minisub inside the erf supplying no erf is offered; one already assigned is not', () => {
  const e = erf('E', '1206', sq(0, 0, 100, 100), { supply: 'mv' });
  const s1 = ms('S1', 'TX-07', 50, 50), s2 = ms('S2', 'TX-05', 60, 60, { servesErf: 'Z' }), s3 = ms('S3', 'TX-99', 150, 50);
  setup([e, s1, s2, s3]);
  assert.deepStrictEqual(M.strays(e).map(m => m.id), ['S1']);
});

ok('bulk LV: a drawn LV cable from a minisub sets the source over fedFrom; Demand gets the NMD on that row', () => {
  const b = erf('B', '1300', sq(0, 0, 100, 100), { supply: 'bulk', nmdKva: 250, fedFrom: 'M1', cableType: '95 Al' });
  const nonmd = erf('C', '1301', sq(200, 0, 300, 100), { supply: 'bulk', fedFrom: 'M1' });
  const m1 = ms('M1', 'TX-01', 400, 50), m2 = ms('M2', 'TX-02', 150, 50);
  setup([b, nonmd, m1, m2], [{ id: 'row_M1' }, { id: 'row_M2' }]);
  assert.strictEqual(M.bulkSource(b).id, 'M1'); assert.strictEqual(M.bulkCable(b), '95 Al');
  assert.strictEqual(M.supplyOf(b), 'bulk'); assert(M.noKiosk(b) && !M.isMv(b));
  AppState.planMarkup.routes.push({ id: 'r1', type: 'lv', fromId: 'M2', toId: 'B', cableType: '185 Al', points: [] });
  assert.strictEqual(M.bulkSource(b).id, 'M2'); assert.strictEqual(M.bulkCable(b), '185 Al');
  const d = M.bulkByRow();
  near(d.row_M2.kva, 250); assert(!d.row_M1, 'no NMD: nothing on the row');
  assert.deepStrictEqual(M.minisubsByDistance(nonmd).map(m => m.id), ['M2', 'M1']);
  near(M.bulkList().find(x => x.erf === b).amps, 250000 / (Math.sqrt(3) * 400));
});
ok('bulk LV Issues: no minisub, no NMD, no cable, volt drop over the feeder limit, an earth-loop fail', () => {
  const a = erf('A', '1', sq(0, 0, 10, 10), { supply: 'bulk', nmdKva: 100, lengthM: 400, cableType: '16 Cu' });
  const b = erf('B', '2', sq(20, 0, 30, 10), { supply: 'bulk', fedFrom: 'M' });
  const c = erf('C', '3', sq(40, 0, 50, 10), { supply: 'bulk', fedFrom: 'M', nmdKva: 50, cableType: '95 Al', lengthM: 80 });
  const m = ms('M', 'TX-01', 100, 100);
  setup([a, b, c, m], [{ id: 'row_M' }]);
  delete a.props.fedFrom;
  Retic.settings = { maxFeederVD: 7 };
  Retic._vdPercent = (cab, amps, len) => cab === '95 Al' ? 9 : 2;
  AppState.reticResults = { earth: { minisubs: [{ minisubId: 'row_M', direct: [{ id: 'C', loop: { status: 'fail', note: 'no trip' }, ecc: null }] }] } };
  const keys = M.issues().map(i => i.key).sort();
  assert.deepStrictEqual(keys, ['bulk-cable:B', 'bulk-earth:C', 'bulk-nmd:B', 'bulk-none:A', 'bulk-vd:C']);
  assert.strictEqual(M.issues().find(i => i.key === 'bulk-vd:C').sev, 'fail');
  const vd = M.bulkVd(M.bulkList().find(x => x.erf === c)); assert(vd && !vd.ok && vd.lim === 7);
});

console.log(`${n} passed`);
