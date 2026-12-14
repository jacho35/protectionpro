/* ProtectionPro — the History panel's "Different from now" list (revisions.js changedAreas).
 * Runs the real revisions.js in a vm sandbox.
 * Run:  node frontend/tests/test_revision_areas.mjs   (exit code 1 on failure)
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const ctx = { console, window: {}, document: { getElementById: () => null }, AppState: {}, localStorage: { getItem: () => null, setItem() {}, removeItem() {}, key() {}, length: 0 } };
vm.createContext(ctx);
vm.runInContext(readFileSync(join(root, 'js', 'revisions.js'), 'utf8') + '\n;globalThis.__R = RevisionTimeline;', ctx, { filename: 'revisions.js' });
const R = ctx.__R;
let failed = 0;
const test = (n, fn) => { try { fn(); console.log('ok   ' + n); } catch (e) { failed++; console.log('FAIL ' + n + '\n     ' + e.message); } };
const areas = (a, b) => [...R.changedAreas(a, b)];

const base = { projectName: 'P', components: [{ id: 'bus_1', props: { kv: 11 } }], wires: [], reticulation: { rows: [1, 2] },
  planMarkup: { floors: [] }, baseMVA: 100, lastView: 'sld', nextId: 4, loadFlowResults: null };

test('the same project: nothing differs', () => { assert.deepStrictEqual(areas(base, structuredClone(base)), []); });
test('key order and empty values do not count', () => {
  const b = { wires: [], components: [{ props: { kv: 11 }, id: 'bus_1' }], projectName: 'P', reticulation: { rows: [1, 2], extra: [] },
    planMarkup: {}, baseMVA: 100, faultResults: null, quoteLog: [] };
  assert.deepStrictEqual(areas(base, b), []);
});
test('view-only keys are ignored', () => { assert.deepStrictEqual(areas(base, { ...base, lastView: 'plan', nextId: 99 }), []); });
test('each area is named once, in a fixed order', () => {
  const b = { ...base, components: [], wires: [{ id: 'w' }], reticulation: { rows: [1] }, loadFlowResults: { buses: [{ id: 'bus_1', v: 1 }] }, tccViews: [1], frequency: 60, somethingNew: 1 };
  assert.deepStrictEqual(areas(base, b), ['Single line', 'Demand', 'Project settings', 'Study results', 'TCC', 'Other settings']);
});
test('plans and project details', () => {
  assert.deepStrictEqual(areas(base, { ...base, projectName: 'Q', planMarkup: { floors: [{ id: 'f1' }] } }), ['Plans', 'Project details']);
});

if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
console.log('\nall passed');
