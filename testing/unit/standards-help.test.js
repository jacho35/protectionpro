const fs = require('node:fs');
const assert = require('node:assert/strict');
const source = file => fs.readFileSync(require.resolve('../../frontend/js/' + file), 'utf8');
assert.match(source('help-guides.js'), /db-schedule-limits.png/);
assert.match(source('help-cables.js'), /Table 6.27/);
assert.match(source('help-design.js'), /strip.{1,75}2 m/);
assert.match(source('help-design.js'), /5 m from the task/);
assert.match(source('help-design.js'), /7.5 lx/);
console.log('DB and lighting standards help checks passed');
