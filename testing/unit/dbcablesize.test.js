// Cable size dialog (frontend/js/dbcablesize.js): the pure sizing-plan logic —
// that an ECC-only change (phase unchanged, ECC grows) is a real, applyable change,
// that a kept/locked phase still gets its ECC corrected, and that an ECC is never
// filled on its own, up-sized past an already-passing conductor, or made smaller.
//   node testing/unit/dbcablesize.test.js
const assert = require('assert'), fs = require('fs'), vm = require('vm'), path = require('path');
const src = fs.readFileSync(path.join(__dirname, '../../frontend/js/dbcablesize.js'), 'utf8')
  .replace(/^const CableSize = /m, 'var CableSize = ');
const ctx = {
  console,
  DBSchedule: {
    eccRequiredMm2: s => { s = Number(s); return s <= 16 ? s : (s <= 35 ? 16 : s / 2); },
    render() {}, _notifyEdited() {}, _status() {},
  },
  AppState: { dbCheckResults: null },
};
vm.createContext(ctx); vm.runInContext(src, ctx);
const C = ctx.CableSize;
let n = 0; const ok = (name, fn) => { fn(); n++; console.log('ok -', name); };

ok('_changed treats an ECC-only change as a change', () => {
  assert.strictEqual(C._changed({ kind: 'same', eccChange: true }), true);
  assert.strictEqual(C._changed({ kind: 'up', eccChange: false }), true);
  assert.strictEqual(C._changed({ kind: 'down', eccChange: false }), true);
  assert.strictEqual(C._changed({ kind: 'same', eccChange: false }), false);
  assert.strictEqual(C._changed({ kind: 'kept', eccChange: false }), false);
});

ok('_plan flags an ECC-only change when the phase is unchanged', () => {
  const comp = { props: { circuits: [{ id: 'w1', cable_mm2: 2.5, ecc_mm2: 1.5 }] } };
  const res = { ways: [{ way_id: 'w1', proposed_mm2: 2.5, ecc_mm2: 2.5 }] };
  const plan = C._plan(comp, res, { setEcc: true, keepLocked: true, noSmaller: false });
  assert.strictEqual(plan.length, 1);
  assert.strictEqual(plan[0].kind, 'same');
  assert.strictEqual(plan[0].eccChange, true);
});

ok('_plan does not flag an ECC change when the ECC already matches', () => {
  const comp = { props: { circuits: [{ id: 'w1', cable_mm2: 2.5, ecc_mm2: 2.5 }] } };
  const res = { ways: [{ way_id: 'w1', proposed_mm2: 2.5, ecc_mm2: 2.5 }] };
  const plan = C._plan(comp, res, { setEcc: true, keepLocked: true, noSmaller: false });
  assert.strictEqual(plan[0].eccChange, false);
});

ok('_plan does not flag an ECC change when setEcc is off', () => {
  const comp = { props: { circuits: [{ id: 'w1', cable_mm2: 2.5, ecc_mm2: 1.5 }] } };
  const res = { ways: [{ way_id: 'w1', proposed_mm2: 2.5, ecc_mm2: 2.5 }] };
  const plan = C._plan(comp, res, { setEcc: false, keepLocked: true, noSmaller: false });
  assert.strictEqual(plan[0].eccChange, false);
});

// B3b: 'Never make a cable smaller' keeps the phase but still up-sizes the ECC.
ok('_plan keeps the phase but up-sizes the ECC when Never make a cable smaller is on', () => {
  const comp = { props: { circuits: [{ id: 'w1', cable_mm2: 4, ecc_mm2: 1.5 }] } };
  const res = { ways: [{ way_id: 'w1', proposed_mm2: 2.5, ecc_mm2: 2.5, ecc_by_phase: {4:4} }] };
  const plan = C._plan(comp, res, { setEcc: true, keepLocked: true, noSmaller: true });
  assert.strictEqual(plan[0].kind, 'same');
  assert.strictEqual(plan[0].e.keptLarger, true);
  assert.strictEqual(plan[0].e.proposed_mm2, 4);   // phase kept
  assert.strictEqual(plan[0].eccChange, true);      // ECC 1.5 -> 4 (up-size)
  assert.strictEqual(plan[0].e.ecc_mm2, 4);        // ECC target for the kept phase
});

// B3c: a locked (kept) cable with an undersized ECC offers the ECC change and applies it.
ok('_apply corrects the ECC on a locked (kept) cable without touching the phase', () => {
  const comp = { id: 'db-1', props: { circuits: [{ id: 'w1', cable_mm2: 4, ecc_mm2: 1.5, cable_locked: true }] } };
  const res = { ways: [{ way_id: 'w1', proposed_mm2: 2.5, ecc_mm2: 2.5, ecc_by_phase: {4:4} }] };
  const plan = C._plan(comp, res, { setEcc: true, keepLocked: true, noSmaller: false });
  assert.strictEqual(plan[0].kind, 'kept');
  assert.strictEqual(plan[0].eccChange, true);
  C._apply(comp, plan, new Set(['w1']), { setEcc: true });
  const w = comp.props.circuits[0];
  assert.strictEqual(w.cable_mm2, 4);        // phase unchanged
  assert.strictEqual(w.cable_locked, true);  // still locked
  assert.strictEqual(w.ecc_mm2, 4);          // ECC corrected to the kept phase size
});

// note 4: a blank ECC is not pre-ticked to fill it.
ok('_plan does not pre-tick a blank ECC to fill it', () => {
  const comp = { props: { circuits: [{ id: 'w1', cable_mm2: 2.5 }] } };  // no ecc_mm2
  const res = { ways: [{ way_id: 'w1', proposed_mm2: 2.5, ecc_mm2: 2.5 }] };
  const plan = C._plan(comp, res, { setEcc: true, keepLocked: true, noSmaller: false });
  assert.strictEqual(plan[0].eccChange, false);
});

// note 4: an ECC that already passes (IEC adiabatic) is not pre-ticked for a larger ECC.
ok('_plan does not pre-tick an adiabatic-passing ECC for a larger ECC', () => {
  const comp = { props: { circuits: [{ id: 'w1', cable_mm2: 2.5, ecc_mm2: 1.5 }] } };
  const res = { ways: [{ way_id: 'w1', proposed_mm2: 2.5, ecc_mm2: 2.5 }] };
  ctx.AppState.dbCheckResults = { ways: [{ way_id: 'w1', ecc_status: 'pass' }] };
  try {
    const plan = C._plan(comp, res, { setEcc: true, keepLocked: true, noSmaller: false });
    assert.strictEqual(plan[0].eccChange, false);
  } finally {
    ctx.AppState.dbCheckResults = null;
  }
});

// note 4: never offer a DOWN-size ECC.
ok('_plan never offers a DOWN-size ECC', () => {
  const comp = { props: { circuits: [{ id: 'w1', cable_mm2: 2.5, ecc_mm2: 4 }] } };  // ECC larger than target
  const res = { ways: [{ way_id: 'w1', proposed_mm2: 2.5, ecc_mm2: 2.5 }] };
  const plan = C._plan(comp, res, { setEcc: true, keepLocked: true, noSmaller: false });
  assert.strictEqual(plan[0].eccChange, false);
});

ok('Fill ECC uses the full flexible phase in SANS but not IEC', () => {
  const grid = vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../frontend/js/dbschedule.js'), 'utf8') + '\nDBSchedule', {});
  for (const [standard, expected] of [['sans', 25], ['iec', 16]]) {
    const w = { cable_mm2: 25, ecc_construction: 'flexible' };
    grid.fillEcc({ props: { way_install: {standard}, circuits: [w] } });
    assert.strictEqual(w.ecc_mm2, expected);
  }
});

ok('I²t increase uses the server ECC for the new phase', () => {
  ctx.DbCoord = {wayDevice: () => ({props:{}}), cableProtection: (_, k, s) => ({limitA: s < 25 ? 1 : null})};
  ctx.cbTripBand = () => ({tMax: 1});
  const e = {proposed_mm2:16, ecc_mm2:16, ecc_by_phase: {25:25}};
  C._i2t({}, e, {ik3_max_a:5000}, {setEcc:true, max_mm2:25});
  assert.strictEqual(e.ecc_mm2, 25);
});
console.log(`${n} passed`);
