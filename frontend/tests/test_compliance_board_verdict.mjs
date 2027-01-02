/* ProtectionPro — SANS 10142 compliance section board roll-up (Opus-880 B1/B2).
 *
 * B1: an info way (unestablished ECC) is never emitted as a SANS 10142-1 pass;
 *     the unresolved ways and reasons are listed instead.
 * B2: an IEC-mode board is marked "not assessed to SANS 10142-1", and a stale
 *     cached result (pre-2.880) is never shown as a SANS pass.
 *
 * Run:  node frontend/tests/test_compliance_board_verdict.mjs  (exit code 1 on failure)
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert';

const js = join(dirname(fileURLToPath(import.meta.url)), '..', 'js');
const ctx = { console, Math, JSON, window: {}, document: { addEventListener() {} },
  Components: { validate: () => ({ errors: [], warnings: [] }) }, escHtml: s => String(s) };
vm.createContext(ctx);
const { Compliance } = vm.runInContext(
  `${readFileSync(join(js, 'constants.js'), 'utf8')}\n${readFileSync(join(js, 'compliance.js'), 'utf8')}\n;({ Compliance });`, ctx);

let n = 0;
const ok = (name, fn) => { fn(); n++; console.log('ok', name); };

const boardComp = (id, ways) => ({ id, type: 'distribution_board', props: { name: id, circuits: ways } });
const sanBoard = (id, counts, install) => ({ id, name: id, way_count: Object.values(counts).reduce((a, b) => a + b, 0), counts, install: install || { standard: 'sans' } });

function run(boards, ways, isStale) {
  ctx.AppState = {
    components: new Map([['db1', boardComp('db1', [{ id: 'w1' }, { id: 'w2' }])]]),
    dbCheckResults: { ways, boards, basis: { ampacity_basis: 'IEC 60364-5-52', fault_basis: 'the minimum-current basis' } },
    isResultStale: () => !!isStale,
  };
  const section = { title: 'SANS 10142 — Wiring of Premises', standard: 'SANS 10142-1', items: [] };
  Compliance._sans10142_dbCircuits(section);
  return section.items;
}

await ok('B1: an info way is never a SANS pass; the reason is listed', () => {
  const items = run(
    [sanBoard('db1', { pass: 1, info: 1 })],
    [{ board_id: 'db1', way: '1', status: 'pass' },
     { board_id: 'db1', way: '2', status: 'info', ecc_message: 'SANS ECC not established — blank ECC and no size.' }],
    false);
  assert.ok(!items.some(i => i.status === 'pass'), 'no pass item');
  const info = items.find(i => /not fully evaluated/.test(i.message));
  assert.ok(info, 'an info item is present');
  assert.match(info.detail, /ECC not established/);
});

await ok('a fully-passing SANS board still gets a pass', () => {
  const items = run(
    [sanBoard('db1', { pass: 2 })],
    [{ board_id: 'db1', way: '1', status: 'pass' }, { board_id: 'db1', way: '2', status: 'pass' }],
    false);
  assert.ok(items.some(i => i.status === 'pass' && /All 2 way/.test(i.message)), 'pass item present');
});

await ok('B2: an IEC-mode board is marked not-assessed-to-SANS, never a SANS pass', () => {
  const items = run(
    [sanBoard('db1', { pass: 2 }, { standard: 'iec' })],
    [{ board_id: 'db1', way: '1', status: 'pass' }, { board_id: 'db1', way: '2', status: 'pass' }],
    false);
  assert.ok(!items.some(i => i.status === 'pass'), 'no SANS pass item');
  assert.ok(items.some(i => /not assessed to SANS 10142-1/.test(i.message)), 'IEC note present');
});

await ok('B2: a stale cached result is never a SANS pass', () => {
  const items = run(
    [sanBoard('db1', { pass: 2 })],
    [{ board_id: 'db1', way: '1', status: 'pass' }, { board_id: 'db1', way: '2', status: 'pass' }],
    true);
  assert.ok(!items.some(i => i.status === 'pass'), 'no pass item');
  assert.ok(items.some(i => /out of date/.test(i.message)), 'out-of-date note present');
});

await ok('B1: the section badge never says ALL PASS when there is an info item', () => {
  assert.match(Compliance._sectionBadge({ pass: 2, info: 1 }), /badge-info/);
  assert.doesNotMatch(Compliance._sectionBadge({ pass: 2, info: 1 }), /ALL PASS/);
  assert.match(Compliance._sectionBadge({ pass: 2 }), /ALL PASS/);
  assert.match(Compliance._sectionBadge({ pass: 1, warn: 1 }), /badge-warn/);
  assert.match(Compliance._sectionBadge({ pass: 1, fail: 1 }), /badge-fail/);
});

console.log('1..' + n);
