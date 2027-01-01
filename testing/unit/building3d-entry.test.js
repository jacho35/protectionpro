const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('frontend/js/plan.js','utf8');
assert.ok(source.includes('data-action="building3d"'), 'Plan toolbar needs Building 3D');
let opened = 0;
const plan = vm.runInNewContext(source + '\nPlanMarkup', { window: {}, Building3D: {open() { opened++; }} });
plan.runAction('building3d');
assert.equal(opened, 1);

// The Plan toolbar dispatch test alone cannot catch missing HTML integration.
{
  const html = fs.readFileSync(require.resolve('../../frontend/index.html'), 'utf8');
  for (const ext of ['js', 'css']) {
    const asset = `${ext}/building3d.${ext}?v=`;
    assert.ok(html.includes(asset), `Missing building3d asset: ${asset}`);
  }
}
