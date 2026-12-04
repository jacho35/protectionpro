// Ground-mounted arrays (frontend/js/plan-solar-ground.js): tables in rows, row pitch, trackers, the survey, strings and quantities.
//   node testing/unit/plansolarground.test.js
const assert = require('assert');
global.AppState = { planMarkup: { settings: {}, nameCounters: {} }, planGenId: (() => { let i = 0; return (p) => p + '_' + (++i); })() };
global.PlanMarkup = { nextCounter: (k, p) => p + '1', snapshot() {}, markDirty() {}, refreshProps() {} };
global.Roof3D = require('../../frontend/js/roof3d.js');
global.PlanRoomDetect = require('../../frontend/js/plan-roomdetect.js');
global.RoofPlanes = require('../../frontend/js/roof-planes.js');
let FACTOR = 1;                                                            // world units are metres in these tests
global.PlanEngine = { view: { zoom: 1 }, factor: () => FACTOR, requestDraw() {}, _polyArea: (pts) => { let a = 0; for (let i = 0; i < pts.length; i++) { const p = pts[i], q = pts[(i + 1) % pts.length]; a += p.x * q.y - q.x * p.y; } return Math.abs(a) / 2; } };
global.PlanTools = { register() {}, set() {} };
const panel = { id: 'pv_test', w: 550, len: 2.28, wid: 1.13, bif: 0.7 };
global.Solar = { cfg: () => ({ mode: 'roof', perString: 20, hour: 0 }), panel: () => panel, _locs: null };
const S = require('../../frontend/js/plan-solar.js');
global.PlanSolar = S;
const G = require('../../frontend/js/plan-solar-ground.js');
global.PlanSolarGround = G;
const A = require('../../frontend/js/plan-solar-array.js');
global.PlanSolarArray = A;
let n = 0; const ok = (name, fn) => { fn(); n++; console.log('ok', name); };
const rect = (w, h, x0 = 0, y0 = 0) => [{ x: x0, y: y0 }, { x: x0 + w, y: y0 }, { x: x0 + w, y: y0 + h }, { x: x0, y: y0 + h }];
const near = (a, b, tol, msg) => assert(Math.abs(a - b) <= tol, `${msg || ''} ${a} vs ${b}`);
const ground = (w, h, patch) => { AppState.planMarkup.settings.solar = { roofs: [] }; const r = S.addGround(rect(w, h)); Object.assign(r, patch || {}); return r; };

ok('tracker angles match the engine (pvlib singleaxis, axis N-S, limit 55, GCR 0.35)', () => {
  const zen = [30, 60, 75, 85, 45, 70], azi = [60, 80, 95, 100, 300, 270];
  const bt = [26.565, 55.0, 32.857, 9.568, -40.893, -55.0], tt = [26.565, 55.0, 55.0, 55.0, -40.893, -55.0];
  zen.forEach((z, i) => {
    near(G.trackerAngle(azi[i], 90 - z, 0, 55, true, 0.35), bt[i], 2e-3, 'backtracking');
    near(G.trackerAngle(azi[i], 90 - z, 0, 55, false, 0.35), tt[i], 2e-3, 'true tracking');
  });
  assert.strictEqual(G.trackerAngle(90, -3, 0, 55, true, 0.35), 0);          // flat at night
});

ok('shade-free pitch: L cos b + L sin b / (tan a - k), shorter on ground falling toward the sun', () => {
  const L = 4.56, b = 25 * Math.PI / 180, a = 30 * Math.PI / 180;
  near(G.shadeFreePitch(L, 25, 30, 0), L * Math.cos(b) + L * Math.sin(b) / Math.tan(a), 1e-9);
  assert(G.shadeFreePitch(L, 25, 30, -0.05) < G.shadeFreePitch(L, 25, 30, 0));
  assert(G.shadeFreePitch(L, 25, 30, 0.05) > G.shadeFreePitch(L, 25, 30, 0));
  assert.strictEqual(G.shadeFreePitch(L, 25, 5, 0.2), null);                // the ground rises faster than the sun's rays
});

ok('a new ground array faces the equator and takes the ground defaults', () => {
  const r = ground(100, 60);
  assert.strictEqual(r.shape, 'ground'); assert.strictEqual(r.azimuth, 0);  // southern hemisphere: north
  assert.strictEqual(r.tilt, 25); assert.strictEqual(r.setback, 5); assert.strictEqual(RoofPlanes.eave(r), 0);
  const nh = G.init({ points: rect(10, 10) }, 40); assert.strictEqual(nh.azimuth, 180);
  assert.strictEqual(S.usesPlanes(r), false);
});

ok('fixed tables: whole tables in rows at the GCR pitch, inside the clear strip, low edge toward the sun', () => {
  const r = ground(200, 100, { pitchMode: 'gcr', gcr: 0.4, tableUp: 2, tableAcross: 20, tableGap: 0.5, setback: 5 });
  const mp = S.modFor(r, panel), d = G.dims(r, mp), pt = G.pitch(r, mp, null);
  near(pt.pitch, d.slant / 0.4, 1e-9, 'pitch'); near(pt.gcr, 0.4, 1e-9);
  const poly = Roof3D.toMetres(r.points, 1), lay = G.layout(r, poly, mp, pt.pitch, 1e9, []);
  assert(lay.tables.length > 0);
  assert.strictEqual(lay.mods.length, lay.tables.length * d.up * d.across);
  for (const m of lay.mods) for (const q of m) assert(Roof3D._usable([q[0], q[1]], poly, 5 - 1e-6), 'inside the clear strip');
  const rows = [...new Set(lay.mods.map(m => m.ri))].sort((a, b) => a - b);
  const lowY = (ri) => Math.max(...lay.mods.filter(m => m.ri === ri && m.tu === 0).map(m => m[0][1]));
  for (let k = 1; k < rows.length; k++) near(lowY(rows[k - 1]) - lowY(rows[k]), pt.pitch, 1e-6, 'row pitch');
  const m0 = lay.mods.find(m => m.tu === 0), m1 = lay.mods.find(m => m.tu === 1 && m.ti === m0.ti && m.ta === m0.ta);
  assert(m0[0][1] > m0[3][1], 'low edge on the north (sun) side');
  assert(m1[0][2] > m0[0][2] && m0[3][2] > m0[0][2], 'the table rises away from the sun');
  near(m0[0][2], 0.6, 1e-9, 'clearance');
});

ok('under a panel limit the last table is part filled', () => {
  const r = ground(200, 100, { tableUp: 2, tableAcross: 28 });
  const mp = S.modFor(r, panel), lay = G.layout(r, Roof3D.toMetres(r.points, 1), mp, 10, 75, []);
  assert.strictEqual(lay.mods.length, 75); assert.strictEqual(lay.tables.length, 2); assert.strictEqual(lay.tables[1].n, 19);
  assert.strictEqual(G.layout(r, Roof3D.toMetres(r.points, 1), mp, 10, 18, []).mods.length, 18);   // a 10 kWp target smaller than one table still shows
});

ok('aisles: a row aisle widens the gap after its row', () => {
  const r = ground(200, 100, { pitchMode: 'fixed', pitchM: 6, aisles: [{ axis: 'row', after: 1 }], aisleWidth: 3 });   // 3 m clear, more than the 1.9 m between rows
  const mp = S.modFor(r, panel), lay = G.layout(r, Roof3D.toMetres(r.points, 1), mp, 6, 1e9, []);
  const run = G.dims(r, mp).slant * Math.cos(25 * Math.PI / 180), lowY = (ri) => Math.max(...lay.mods.filter(m => m.ri === ri && m.tu === 0).map(m => m[0][1]));
  near(lowY(0) - lowY(1), run + 3, 1e-6, 'aisle row gap');
  near(lowY(1) - lowY(2), 6, 1e-6, 'normal row gap');
});

ok('the table slope limit leaves out tables on steep ground', () => {
  const r = ground(200, 100, { grade: 20, aspect: 90, maxTableSlope: 15 });  // falls east, along the rows: 20 % along every table
  const mp = S.modFor(r, panel), lay = G.layout(r, Roof3D.toMetres(r.points, 1), mp, 10, 1e9, []);
  assert.strictEqual(lay.tables.length, 0); assert(lay.excluded > 0);
  r.maxTableSlope = 25;
  const lay2 = G.layout(r, Roof3D.toMetres(r.points, 1), mp, 10, 1e9, []);
  assert(lay2.tables.length > 0 && lay2.excluded === 0);
  const t = lay2.mods.filter(m => m.ti === 0), z = (m) => m[0][2];
  assert(Math.abs(z(t[0]) - z(t[t.length - 1])) > 1, 'the modules follow the ground');
});

ok('trackers: rows along the axis, flat at hub height; rotation tips the east side down for a morning sun', () => {
  const r = ground(120, 120, { mount: 'tracker', trackAxis: 0, trackLimit: 55, gcr: 0.35, tableUp: 1, tableAcross: 30 });
  const mp = S.modFor(r, panel), pt = G.pitch(r, mp, null), lay = G.layout(r, Roof3D.toMetres(r.points, 1), mp, pt.pitch, 1e9, []);
  assert(lay.mods.length > 0 && lay.mods.every(m => m.piv));
  const hub = G.hub(r, mp); assert(lay.mods.every(m => m.every(q => Math.abs(q[2] - (m.piv.z)) < 1e-9)));
  near(hub, 0.6 + mp.len / 2 * Math.sin(55 * Math.PI / 180), 1e-9, 'hub');
  const m = lay.mods[0], xs = m.map(q => q[0]);
  assert(Math.max(...xs) - Math.min(...xs) > 2, 'modules run across the axis (east-west)');
  const turned = G.rotate([m], G.axes(r).u, 30)[0];
  const east = turned.reduce((a, q) => q[0] > a[0] ? q : a), west = turned.reduce((a, q) => q[0] < a[0] ? q : a);
  assert(east[2] < west[2], 'faces east');
  near(Math.hypot(east[0] - west[0], east[2] - west[2]), Math.max(...xs) - Math.min(...xs), 1e-9, 'rigid turn');
  assert.deepStrictEqual(G.rotate([m], G.axes(r).u, 0)[0].map(q => q.map(v => +v.toFixed(9))), m.map(q => q.map(v => +v.toFixed(9))));
  const mt = G.mountFor(r, mp, pt.pitch, panel);
  assert.strictEqual(mt.type, 'tracker'); near(mt.gcr, 0.35, 1e-3); assert.strictEqual(mt.bifaciality, 0.7); assert.strictEqual(mt.axis_azimuth_deg, 0);
  r.bifacial = 0; assert.strictEqual(G.mountFor(r, mp, pt.pitch, panel).bifaciality, 0);
});

ok('the engine array for a ground array carries the mount and its GCR', () => {
  const r = ground(100, 60, { pitchMode: 'gcr', gcr: 0.45 });
  const a = S.arrays([r], 0.8, 0.8)[0];
  assert.strictEqual(a.mount.type, 'fixed'); near(a.mount.gcr, 0.45, 1e-3); assert.strictEqual(a.tilt_deg, 25);
  assert(a.packing > 0.3 && a.packing <= 0.45, 'packing = GCR less the gaps along the row: ' + a.packing);
  near(a.area_m2, 90 * 50, 1, 'area inside the clear strip');
});

ok('strings run row by row and snake; cable runs go to the nearest inverter station', () => {
  const r = ground(200, 100, { pitchMode: 'gcr', gcr: 0.4, tableUp: 2, tableAcross: 10 });
  const mp = S.modFor(r, panel), pt = G.pitch(r, mp, null), lay = G.layout(r, Roof3D.toMetres(r.points, 1), mp, pt.pitch, 1e9, []);
  const ord = G.order(lay.mods);
  assert.strictEqual(new Set(ord).size, lay.mods.length);
  for (let i = 1; i < ord.length; i++) assert(lay.mods[ord[i]].ri >= lay.mods[ord[i - 1]].ri, 'row by row');
  const s = G.strings(lay.mods, 18);
  assert.strictEqual(s.strings.length, Math.floor(lay.mods.length / 18)); assert.strictEqual(s.left, lay.mods.length % 18);
  const far = G.cables(r, lay.mods, 18, 1);
  assert(far.longest >= far.mean && far.mean > 0); near(far.dcTotal, 2 * far.dc.reduce((a, x) => a + x.m, 0), 1e-6);
  assert(far.stations[0].auto, 'no station: the middle of the array');
  r.stations = [{ id: 's1', kind: 'inv', x: 20, y: -50 }, { id: 's2', kind: 'inv', x: 180, y: -50 }, { id: 'm', kind: 'mv', x: 100, y: -95 }];
  const two = G.cables(r, lay.mods, 18, 1);
  assert(two.dc.some(x => x.to === 's1') && two.dc.some(x => x.to === 's2'));
  assert.strictEqual(two.ac.length, 2); assert(two.acTotal > 0);
  near(G.runM([0, 0], [3, 4], G.axes(r)), 7 + 2 * G.TAIL_M, 1e-9, 'along the axes plus the tails');
});

ok('quantities: tables, piles and the fence', () => {
  const r = ground(200, 100, { tableUp: 2, tableAcross: 20 });
  const mp = S.modFor(r, panel), lay = G.layout(r, Roof3D.toMetres(r.points, 1), mp, 10, 1e9, []), q = G.quantities(r, lay, mp, 1);
  assert.strictEqual(q.tables, lay.tables.length); assert.strictEqual(q.modules, lay.mods.length);
  assert.strictEqual(q.pilesPerTable, (Math.ceil(q.tableLenM / G.PILE_SPACING_FIXED) + 1) * 2);
  near(q.fenceM, 600, 1e-9); near(q.areaM2, 20000, 1e-6); assert.strictEqual(q.table, '2P × 20');
});

ok('survey: best-fit plane, IDW heights, CSV points, the ground the tables follow', () => {
  const plane = [];
  for (let x = 0; x <= 100; x += 25) for (let y = 0; y <= 100; y += 25) plane.push([x, y, 50 - 0.06 * x]);   // falls 6 % to the east
  const fit = G.fitPlane(plane); near(fit.grade, 6, 1e-6); near(fit.aspect, 90, 1e-6);
  const res = G.parseSurvey('# x y z\n0, 0, 100\n100;0;94\n0 -100 100\n100\t-100\t94\nbad line\n');
  assert.strictEqual(res.points.length, 4); assert.strictEqual(res.bad, 1);
  assert.deepStrictEqual(res.points[0], { x: 0, y: -0, z: 100 });
  AppState.planMarkup.settings.solar = { roofs: [] };
  G.setTerrain(res.points);
  const T = G.terrainPts(); assert.strictEqual(T.length, 4);
  near(G.terrainZ(T, 100, 0), 94, 1e-12, 'on a point'); assert(G.terrainZ(T, 50, 50) < 100 && G.terrainZ(T, 50, 50) > 94);
  const r = S.addGround(rect(100, 100, 0, -100));
  const f2 = G.terrainFit(r); near(f2.aspect, 90, 5); assert(f2.grade > 3 && f2.grade < 7, 'grade ' + f2.grade);
  assert(G.zAt(r, 90, 50, [50, 50]) < G.zAt(r, 10, 50, [50, 50]), 'lower to the east');
  G.setTerrain(null); assert.strictEqual(G.terrainPts().length, 0);
});

ok('the Place array layout of a ground array: whole tables, pitch and GCR reported', () => {
  const r = ground(150, 80, { pitchMode: 'gcr', gcr: 0.4 }); r.array = true;
  const lay = A.layout(r);
  assert(!lay.pending && lay.n > 0 && lay.ground && lay.ground.tables.length);
  near(lay.ground.gcr, 0.4, 1e-9); assert.strictEqual(lay.n % (2 * 28), 0);
  assert(lay.mods.every(m => m.ti != null && m.ri != null));
});

console.log(n + ' tests passed');
