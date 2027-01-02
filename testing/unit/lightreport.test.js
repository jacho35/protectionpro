// Ratio formatting in the lighting report must never round a failing ratio down
// to a value that looks like it meets the limit (Opus-880 nonblocking 7).
//   node testing/unit/lightreport.test.js
const assert = require('assert');
const LightReport = require('../../frontend/js/lightreport.js');

const t = (c) => LightReport._ratioText(c);

// failing 10.4:1 must stay 10.4:1, not print as 10:1
assert.strictEqual(t({ value: 10.4, req: 10, op: '<=' }), '10.4');
// a clear pass is untouched
assert.strictEqual(t({ value: 2.8, req: 10, op: '<=' }), '2.8');
// a fail that would round onto the limit keeps a second decimal
assert.strictEqual(t({ value: 10.04, req: 10, op: '<=' }), '10.04');
assert.strictEqual(t({ value: 40.04, req: 40, op: '<=' }), '40.04');
// a near-limit pass rounds to the limit (still a pass)
assert.strictEqual(t({ value: 9.96, req: 10, op: '<=' }), '10.0');
// sentinel and missing value
assert.strictEqual(t({ value: 1e9, req: 10, op: '<=' }), 'inf');
assert.strictEqual(t({ value: null, req: 10, op: '<=' }), '-');
// '>=' fails low and must not round up onto the limit
assert.strictEqual(t({ value: 9.96, req: 10, op: '>=' }), '9.96');

console.log('ok lightreport ratio never rounds a fail into a pass');
