/* ProtectionPro — board-level compliance verdict roll-up (Opus-880 blockers B1 and B2).
 *
 * B1: a way not fully evaluated (status 'info', e.g. an unestablished ECC)
 *     must never roll up to a board-level pass — the Overview row must say so.
 * B2: a stale cached result (computed by an older engine / before 2.880) must
 *     not show as a pass; an IEC-mode board is never a SANS 10142-1 pass.
 *
 * Run:  node frontend/tests/test_board_compliance_verdict.mjs   (exit code 1 on failure)
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert';

const js = join(dirname(fileURLToPath(import.meta.url)), '..', 'js');
const store = {};
const ctx = {
  console, Math, JSON, window: {},
  document: { addEventListener() {}, removeEventListener() {}, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] },
  localStorage: { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = v; } },
  navigator: { userAgent: '' },
  queueMicrotask, setTimeout: () => 0, clearTimeout: () => {}, setInterval: () => 0, performance, structuredClone,
  Canvas: { render() {} },
};
ctx.window.addEventListener = () => {};
vm.createContext(ctx);
for (const f of ['constants.js', 'cases.js', 'state.js', 'annotations.js', 'stale-results.js', 'cablefocus.js', 'resultview.js', 'resultspanel.js', 'workspaces.js', 'issues.js', 'overview.js']) {
  vm.runInContext(readFileSync(join(js, f), 'utf8'), ctx, { filename: f });
}
const A = vm.runInContext('AppState', ctx);
const OV = vm.runInContext('Overview', ctx);
let n = 0;
const ok = (name, fn) => { fn(); n++; console.log('ok', name); };

function fresh() {
  for (const s of vm.runInContext('RESULT_SLOTS', ctx)) delete A._results[s];
  for (const k of Object.keys(A.resultsMeta || {})) delete A.resultsMeta[k];
  A.components.clear();
  A.projectType = 'building';
  ctx.Sync = { issues: [], kick() {} };
}
const comp = (id, type, props = {}) => A.components.set(id, { id, type, x: 0, y: 0, rotation: 0, props: { name: id, ...props } });

const sanBoard = (id, counts, install) => ({ id, name: id, way_count: Object.values(counts).reduce((a, b) => a + b, 0), counts, install: install || { standard: 'sans' } });

await ok('B1: an info way (unestablished ECC) is never a board pass', () => {
  const v = OV.boardCheckVerdict(
    sanBoard('db1', { pass: 1, info: 1 }),
    [{ board_id: 'db1', way: '1', status: 'pass' },
     { board_id: 'db1', way: '2', status: 'info', ecc_message: 'SANS ECC not established — blank ECC and no size.' }],
    false);
  assert.strictEqual(v.status, 'info');
  assert.notStrictEqual(v.verdict, 'All pass');
  assert.strictEqual(v.verdict, '1 not fully evaluated');
  assert.strictEqual(v.unresolved.length, 1);
  assert.strictEqual(v.unresolved[0].way, '2');
  assert.match(v.unresolved[0].reason, /ECC not established/);
});

await ok('a board with no info still passes', () => {
  const v = OV.boardCheckVerdict(sanBoard('db1', { pass: 2 }), [], false);
  assert.strictEqual(v.status, 'ok');
  assert.strictEqual(v.verdict, 'All pass');
  assert.strictEqual(v.sans, true);
});

await ok('B2: an IEC-mode board is never a SANS pass', () => {
  const v = OV.boardCheckVerdict(sanBoard('db1', { pass: 2 }, { standard: 'iec' }), [], false);
  assert.strictEqual(v.sans, false);
});

await ok('N6: an IEC-mode board names the standard, not a bare "All pass"', () => {
  const v = OV.boardCheckVerdict(sanBoard('db1', { pass: 2 }, { standard: 'iec' }), [], false);
  assert.strictEqual(v.status, 'ok');
  assert.notStrictEqual(v.verdict, 'All pass');
  assert.match(v.verdict, /IEC 60364/);
});

await ok('B2: a stale result is never a pass', () => {
  const v = OV.boardCheckVerdict(sanBoard('db1', { pass: 2 }), [], true);
  assert.strictEqual(v.status, 'stale');
  assert.strictEqual(v.verdict, 'Out of date');
  assert.strictEqual(v.sans, false);
});

await ok('boardRows reports an info board as not-fully-evaluated, not All pass', () => {
  fresh();
  comp('db1', 'distribution_board', { name: 'DB-1', circuits: [{ id: 'w1', load_va: 1000 }, { id: 'w2', load_va: 1000 }] });
  A.dbCheckResults = {
    ways: [{ board_id: 'db1', way_id: 'w1', way: '1', status: 'pass' },
           { board_id: 'db1', way_id: 'w2', way: '2', status: 'info', ecc_message: 'SANS ECC not established.' }],
    boards: [sanBoard('db1', { pass: 1, info: 1 })],
  };
  const row = OV.boardRows()[0];
  assert.strictEqual(row.verdict, '1 not fully evaluated');
  assert.strictEqual(row.status, 'info');
});

await ok('boardRows marks a stale cached result out of date', () => {
  fresh();
  comp('db1', 'distribution_board', { name: 'DB-1', circuits: [{ id: 'w1', load_va: 1000 }] });
  A.dbCheckResults = {
    ways: [{ board_id: 'db1', way_id: 'w1', way: '1', status: 'pass' }],
    boards: [sanBoard('db1', { pass: 1 })],
  };
  A.resultsMeta.dbCheckResults.v = '2.879';   // a result cached by a pre-2.880 engine
  const row = OV.boardRows()[0];
  assert.strictEqual(row.verdict, 'Out of date');
  assert.strictEqual(row.status, 'stale');
});

console.log("1.." + n);
