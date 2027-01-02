// Exercise the actual emergency panel binding, request and report row.
const assert = require('assert');
const fs = require('fs'), vm = require('vm');
const room = { id: 'r', lighting: { emerg: 'highrisk', em: 100, task: 'custom' },
  points: [{ x: 10, y: 20 }, { x: 130, y: 20 }, { x: 130, y: 140 }, { x: 10, y: 140 }] };
let standard = 'SANS';
const results = {};
const ctx = vm.createContext({ AppState: { planMarkup: { rooms: [room], elements: [] } },
  RoomLighting: { read: r => r.lighting, standard: () => standard }, RoomCalc: { results },
  LIGHTING_STANDARDS: { SANS: {}, EN: {} }, escHtml: String,
  PlanMarkup: { snapshot() {}, markDirty() {}, refreshProps() {} } });
const load = (name, key) => vm.runInContext(fs.readFileSync(`${__dirname}/../../frontend/js/${name}.js`, 'utf8') + `;${key}`, ctx);
const em = load('emergcalc', 'EmergCalc'), ws = load('lightws', 'LightingWS');
const events = {};
em.bind({ addEventListener: (k, fn) => events[k] = fn, querySelector: () => ({ dataset: { rlRoom: room.id } }) });
const req = () => em.item(room, 0.1).req;
assert(!req().taskPoint);
for (const [key, value] of Object.entries({ x: 6, y: 6, width: 2.5, depth: 2 })) {
  assert(em.roomSection(room).includes(`data-em-task="${key}"`));
  events.change({ target: { dataset: { emTask: key }, value: String(value) } });
}
assert.deepEqual(req().taskPoint, [7, -8]);
assert.deepEqual(req().taskSize, [2.5, 2]);
assert.deepEqual(req().bounds[0], [1, -2]);
standard = 'EN';
assert(!req().taskPoint && !em.roomSection(room).includes('data-em-task'));
standard = 'SANS';
results['em:r'] = { res: { pass: null, incomplete: 'No in-room sample at 5 m' } };
const row = ws._row(room, 'room', {}, false, .1);
assert.equal(row.emText, 'Incomplete');
assert.equal(row.verdict, 'Not calculated');
console.log('ok emergency geometry, EN isolation and incomplete report row');
