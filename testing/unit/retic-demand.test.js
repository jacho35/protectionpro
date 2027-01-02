const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../../frontend/js/retic.js'), 'utf8');

test('fixed-only kiosk displays local worst phase, string uses downstream maximum', () => {
  const row = {
    kioskId: 'A', conns: 1, totalKVA: 13.8, currentA: 19.92, worstPhaseA: 60,
    feederA: 120, phaseA: { Red: 120, White: 0, Blue: 0 },
    calc: { method: 'Empirical', correction: 'AMEU', buckets: [], overrideKVA: 13.8,
      totalKVA: 13.8, currentA: 19.92, vLine: 400, phaseA: { Red: 60, White: 0, Blue: 0 } },
  };
  const AppState = { reticResults: { kiosks: [row] }, reticulation: { settings: {} } };
  const r = vm.runInNewContext(source + '\nRetic', {
    AppState, escHtml: String, document: { getElementById: () => null },
    STANDARD_CBS: [{ id: '125', name: '125 A', cb_type: 'mccb', trip_rating_a: 125 }],
  });
  const badge = {};
  r._cells = key => key === 'data-kiosk-demand' ? [['A', badge]] : [];
  r._setHtml = (el, html) => { el.innerHTML = html; };
  r._paintBadges();
  assert.match(badge.innerHTML, /60 A/);
  const panel = r._kioskCalcHtml(row);
  assert.doesNotMatch(panel, /No active erven|120 A/);
  assert.match(panel, /60 A/);
  assert.match(panel, /19\.92 A/);
  r.kioskById = () => ({ id:'A', name:'K1' });
  r._vdCalc = () => null;
  r._cableRX = () => null;
  const working = r._feederCalcHtml('A', {A:row});
  assert.match(working, /Worst phase/);
  assert.doesNotMatch(working, /692.8/);
  r._protectionDevice = () => null;
  const string = r._stringCurrentRow({ id: 'A' });
  assert.match(string, /120\.0 A/);
  assert.match(string, /Use 125 A/);
  assert.doesNotMatch(string, /Herman-Beta/);
  r._vdPercent = (_, amps) => amps;
  assert.equal(r._legFeederVD('A', { A: row }, () => ({})), 120);
  assert.equal(r._erfDesignCalc({}, { phase: 'Red', overrideUnit: 'kVA', kvaOverride: 13.8 }).amps, 60);
});
