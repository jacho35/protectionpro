const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('vm');
const fs = require('fs');
const src = fs.readFileSync(require.resolve('../../frontend/js/resultspanel.js'), 'utf8');
test('a failed night duration must not be presented as adequate', () => {
  const panel = vm.runInNewContext(src + '\nResultsPanel', { document: { addEventListener() {} } });
  panel._view = (_, label, status) => status;
  for (const duration_ok_night of [true, false, undefined]) {
    panel.result = () => ({islands:[{backed_up:true, inverter_ok:true, power_ok_night:true, duration_ok_night}]});
    assert.equal(panel._m_backup(), duration_ok_night === false ? 'fail' : 'ok');
  }
});
