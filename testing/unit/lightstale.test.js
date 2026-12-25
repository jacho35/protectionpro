// A lighting result belongs to the inputs it was calculated from: an edit made while it runs must leave it out of date.
//   node testing/unit/lightstale.test.js
const assert = require('assert'), fs = require('fs'), path = require('path'), vm = require('vm');
const JS = path.join(__dirname, '../../frontend/js/');
(async () => {
  const cases = [['roomcalc.js', 'RoomCalc', 'room'], ['areacalc.js', 'AreaCalc', 'outdoor'], ['emergcalc.js', 'EmergCalc', 'escape'], ['sportslight.js', 'SportsCalc', 'sports'], ['obtrusive.js', 'ObtrusiveCalc', 'obtrusive']];
  for (const [file, name, kind] of cases) {
    const room = { id: 'r1', name: 'R', kind, v: 1, points: [{ x: 0, y: 0 }, { x: 9, y: 0 }, { x: 9, y: 9 }] };
    let answer; const el = { style: {}, addEventListener() {} };
    const ctx = vm.createContext({ console, setTimeout, clearTimeout, performance, UI: { toast() {}, alert() {}, status() {} }, escHtml: String, window: {}, document: { getElementById: () => el, querySelector: () => null, addEventListener() {} },
      PlanEngine: { factor: () => 1, requestDraw() {}, _pointInPoly: () => true }, PlanMarkup: { refreshProps() {} }, PhotoLib: { get: () => ({ lumens: 1, watts: 1, name: 'p' }) },
      AppState: { planMarkup: { rooms: [room], elements: [], settings: {}, floors: [] }, planFloors: () => [] }, API: { request: () => new Promise(r => { answer = r; }) } });
    for (const f of [...new Set(['roomcalc.js', 'areacalc.js', file])]) vm.runInContext(fs.readFileSync(JS + f, 'utf8').replace(/^const (\w+) = /gm, 'var $1 = '), ctx);
    const C = ctx[name];
    C.signature = r => 'v' + r.v; ctx.RoomCalc._sync = () => {}; ctx.RoomCalc.busy = () => {}; ctx.RoomCalc.quiet = true;
    if (name === 'RoomCalc') C.buildRoom = r => ({ req: { id: r.id, luminaires: [], obstacles: [] }, skipped: [] });
    for (const k of ['_req', 'fieldReq', '_areaReq', '_perimReq', 'item']) if (typeof C[k] === 'function') C[k] = r => ({ id: r.id, luminaires: [], req: { id: r.id, luminaires: [] } });
    ctx.AreaCalc.luminaires = () => ({ lums: [{ photometryId: 'p' }], skipped: [] }); if (C.frame) C.frame = () => ({});
    const job = C.run([room]); await new Promise(r => setTimeout(r, 5));
    assert.ok(answer, name + ': no request was made');
    room.v = 2;                                                   // the user edits while the server works
    const out = [{ id: 'r1', pass: true, checks: [] }];
    answer({ rooms: out, areas: out, perimeters: [], items: out, fields: out, checks: out, rul: { rul: 0 } }); await job.catch(() => {});
    const r = ctx.RoomCalc.results[name === 'EmergCalc' ? 'em:r1' : 'r1'];
    assert.ok(r, name + ': no result stored'); assert.strictEqual(r.sig, 'v1', name + ': the result claims inputs it was not calculated from');
    console.log('ok', name);
  }
})().catch(e => { console.error(e.message); process.exit(1); });
