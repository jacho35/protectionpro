/* ProtectionPro — the browser copy of unsaved work and the combine-by-part merge (savebackup.js).
 * Runs the real revisions.js (its AREAS are the parts) + savebackup.js in a vm sandbox.
 * Run:  node frontend/tests/test_savebackup.mjs   (exit code 1 on failure)
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const store = {};
const ls = {
  getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; },
  key: (i) => Object.keys(store)[i] ?? null, get length() { return Object.keys(store).length; },
};
const sess = {};
const ctx = { console, window: {}, document: { getElementById: () => null }, AppState: { dirty: false, projectId: null, projectName: 'P', toJSON: () => ({}) },
  localStorage: ls, sessionStorage: { getItem: (k) => sess[k] ?? null, setItem: (k, v) => { sess[k] = String(v); } }, Date, Math, JSON };
vm.createContext(ctx);
const load = (f, name) => vm.runInContext(readFileSync(join(root, 'js', f), 'utf8') + `\n;globalThis.__${name} = ${name};`, ctx, { filename: f });
load('revisions.js', 'RevisionTimeline');
load('savebackup.js', 'SaveBackup');
const B = ctx.__SaveBackup;
let failed = 0;
const test = (n, fn) => { try { fn(); console.log('ok   ' + n); } catch (e) { failed++; console.log('FAIL ' + n + '\n     ' + e.message); } };
const clone = (o) => JSON.parse(JSON.stringify(o));

const base = {
  dataVersion: 2, projectName: 'Block C', nextId: 10,
  components: [{ id: 'bus_1', type: 'bus', props: { voltage_kv: 0.4 } }], wires: [],
  reticulation: { kiosks: [{ id: 'k1' }] },
  planMarkup: { items: [{ id: 'p1' }] },
  baseMVA: 100, lastView: { x: 0 },
};

test('hashes: key order, empty values and view keys do not count', () => {
  const a = B.hashes(base);
  const b = B.hashes({ ...clone(base), lastView: { x: 500 }, nextId: 99, hiddenResultBoxes: [], projectDetails: { client: '' } });
  assert.deepStrictEqual(a, b);
  const reordered = { wires: [], components: [{ props: { voltage_kv: 0.4 }, type: 'bus', id: 'bus_1' }] };
  assert.strictEqual(B.hashes({ ...base, ...reordered })['Single line'], a['Single line']);
});

test('compare: one side, the other side, both alike, both different', () => {
  const mine = clone(base); mine.components[0].props.voltage_kv = 11; mine.baseMVA = 50;
  const theirs = clone(base); theirs.reticulation.kiosks.push({ id: 'k2' }); theirs.baseMVA = 50;
  mine.planMarkup.items.push({ id: 'mine' }); theirs.planMarkup.items.push({ id: 'theirs' });
  const rows = B.compare(B.hashes(base), B.hashes(mine), B.hashes(theirs));
  const by = Object.fromEntries(rows.map(r => [r.part, r]));
  assert.deepStrictEqual([by['Single line'].mine, by['Single line'].theirs, by['Single line'].conflict], [true, false, false]);
  assert.deepStrictEqual([by.Demand.mine, by.Demand.theirs, by.Demand.conflict], [false, true, false]);
  assert.strictEqual(by['Project settings'].same, true);
  assert.strictEqual(by['Project settings'].conflict, false);
  assert.strictEqual(by.Plans.conflict, true);
  assert.ok(!by['Project details'], 'untouched parts are not listed');
});

test('merge: each side keeps its own parts, a clash takes the pick, view stays mine, nextId the larger', () => {
  const mine = clone(base); mine.components.push({ id: 'bus_12', type: 'bus', props: {} }); mine.nextId = 13; mine.lastView = { x: 7 };
  const theirs = clone(base); theirs.reticulation.kiosks.push({ id: 'k2' }); theirs.nextId = 11; theirs.lastView = { x: 99 };
  mine.planMarkup.items.push({ id: 'mine' }); theirs.planMarkup.items.push({ id: 'theirs' });
  const rows = B.compare(B.hashes(base), B.hashes(mine), B.hashes(theirs));
  const m1 = B.merge(mine, theirs, rows, { Plans: 'theirs' });
  assert.strictEqual(m1.components.length, 2, 'my single line');
  assert.strictEqual(m1.reticulation.kiosks.length, 2, 'their Demand');
  assert.strictEqual(m1.planMarkup.items[1].id, 'theirs');
  assert.deepStrictEqual(m1.lastView, { x: 7 });
  assert.strictEqual(m1.nextId, 13);
  const m2 = B.merge(mine, theirs, rows, {});
  assert.strictEqual(m2.planMarkup.items[1].id, 'mine', 'an unpicked clash keeps mine');
  // inputs untouched
  assert.strictEqual(theirs.planMarkup.items[1].id, 'theirs');
  m1.components.push({}); assert.strictEqual(mine.components.length, 2);
});

test('merge: a part I emptied stays empty', () => {
  const mine = clone(base); delete mine.planMarkup;
  const theirs = clone(base); theirs.components.push({ id: 'x', type: 'bus', props: {} });
  const rows = B.compare(B.hashes(base), B.hashes(mine), B.hashes(theirs));
  const m = B.merge(mine, theirs, rows);
  assert.ok(!('planMarkup' in m));
  assert.strictEqual(m.components.length, 2);
});

test('compare with no base (an old copy): every difference is a clash', () => {
  const mine = clone(base); mine.components[0].props.voltage_kv = 11;
  const theirs = clone(base); theirs.reticulation.kiosks = [];
  const rows = B.compare(null, B.hashes(mine), B.hashes(theirs));
  assert.deepStrictEqual(clone(rows.map(r => [r.part, r.conflict])), [['Single line', true], ['Demand', true]]);
});

test('copies are kept per project and tab, and remember their base', () => {
  for (const k of Object.keys(store)) delete store[k];
  ctx.AppState.dirty = true; ctx.AppState.projectId = '42'; ctx.AppState.projectVersion = 7; ctx.AppState.toJSON = () => clone(base);
  B.setBase('42', 7, B.hashes(base));
  assert.strictEqual(B.write(), true);
  const k = B.key('42');
  assert.ok(k.startsWith('protectionpro-backup:42:'));
  const rec = JSON.parse(store[k]);
  assert.deepStrictEqual([rec.projectId, rec.baseVersion, rec.baseHashes['Single line']], ['42', 7, B.hashes(base)['Single line']]);
  assert.strictEqual(B.hasCopy, true);
  // another project in the same tab gets its own copy
  ctx.AppState.projectId = '43';
  B.write();
  assert.ok(store[B.key('43')] && store[k]);
  assert.strictEqual(JSON.parse(store[B.key('43')]).baseHashes, null, 'no base known for 43');
  B.clear('43');
  assert.ok(!store[B.key('43')] && store[k]);
});

test('records: newest first, other open tabs left alone, the old single-slot copy included', () => {
  for (const k of Object.keys(store)) delete store[k];
  const now = Date.now();
  store['protectionpro-backup:1:tabA'] = JSON.stringify({ projectId: '1', tab: 'tabA', savedAt: now - 5000, data: base });
  store['protectionpro-backup:2:tabB'] = JSON.stringify({ projectId: '2', tab: 'tabB', savedAt: now - 1000, data: base });
  store['protectionpro-backup:3:tabC'] = JSON.stringify({ projectId: '3', tab: 'tabC', savedAt: now, data: base });
  store['protectionpro-tabs'] = JSON.stringify({ tabC: now });
  store['protectionpro-auto-save-backup'] = JSON.stringify({ projectName: 'Old', components: [] });
  const r = B.records();
  assert.deepStrictEqual(clone(r.map(x => x.projectId)), ['2', '1', null]);
  assert.strictEqual(r[2].legacy, true);
  assert.strictEqual(r[2].name, 'Old');
  assert.strictEqual(B.any(), true);
});

test('a live-session save moves the base version along', () => {
  ctx.AppState.projectId = '42';
  B.setBase('42', 7, { a: 'x' });
  B.followVersion(9);
  assert.strictEqual(B._base.version, 9);
  assert.deepStrictEqual(B._base.hashes, { a: 'x' });
  ctx.AppState.projectId = '5';
  B.followVersion(12);
  assert.strictEqual(B._base.version, 9, 'another project: untouched');
});

if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
console.log('\nall passed');
