// Pasting into a circuit schedule finishes and says what was skipped; the properties panel follows a voltage change.
// node testing/unit/dbpaste.test.js
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert');
const J = (f) => fs.readFileSync(path.join(__dirname, '../../frontend/js', f), 'utf8');
const said = [], toasts = [], shown = [];
const board = { id: 'db1', type: 'distribution_board', props: { circuits: [] } };
const ctx = { console, AppState: { components: new Map([['db1', board]]) }, document: { addEventListener() {}, getElementById: () => null }, window: { addEventListener() {} },
  GridTable: { cleanNumber: (s) => Number(s) }, Conduit: { syncGroups() {} }, UI: { toast: (t) => toasts.push(t) } };
vm.createContext(ctx);
vm.runInContext(J('dbschedule.js').replace(/^const DBSchedule/m, 'var DBSchedule'), ctx);
const D = ctx.DBSchedule;
Object.assign(D, { currentId: 'db1', render() {}, _notifyEdited() {}, _status: (t) => said.push(t), newWay: (i) => ({ way: i + 1, breaker_a: 20 }) });
let split = []; D.elStraddles = (c) => { assert.strictEqual(c, board); return split; }; D._straddleText = () => 'EL group A is split.';
D._pasteBlock(board.props.circuits, 0, 0, [['Lights', 'abc'], ['Plugs', '32']], ['description', 'breaker_a']);
assert.deepStrictEqual(board.props.circuits.map(c => [c.description, c.breaker_a]), [['Lights', 20], ['Plugs', 32]]);
assert(/Pasted 2 row/.test(said[0]) && /1 value/.test(said[0]), said[0]); assert.strictEqual(toasts.length, 0);
split = [{}]; D._pasteBlock(board.props.circuits, 0, 0, [['Lights']], ['description']); assert(/split/.test(toasts[0]));
console.log('ok   a paste reports skipped values and a split earth-leakage group');

// every name another file reads from Properties for the open part must exist there
const own = J('properties.js');
for (const f of fs.readdirSync(path.join(__dirname, '../../frontend/js')).filter(f => f.endsWith('.js')))
  for (const m of J(f).matchAll(/\bProperties\.(current\w*)/g)) assert(new RegExp(`^  ${m[1]}\\b`, 'm').test(own), `${f}: Properties.${m[1]} does not exist`);
console.log('ok   Properties: the open part is read by its real name');
assert(/window\.showValidationModal = showValidationModal/.test(J('app.js')));
console.log('ok   the study error window is reachable from the study files');
