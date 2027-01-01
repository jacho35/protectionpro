// Named screen set-ups for capture.mjs. Each runs on a fresh page of the app.
import { createRequire } from 'node:module';
import { seedPlan, planPoint, seedBoard } from './lib.mjs';

const neighbourhood = createRequire(import.meta.url)('../unit/layout-fixture.js');

// A reticulation plan with the curved 72-erf test neighbourhood: erf boundaries and five street centrelines, 0.25 m per plan pixel.
async function seedNeighbourhood(page) {
  await page.evaluate(() => { Workspaces.setType('retic', []); switchWorkspace('plan'); });
  await page.waitForTimeout(700);
  await page.evaluate((fx) => {
    const pm = AppState.planMarkup, f = 0.25;
    pm.scale = { factor: f };
    pm.settings.emptyDismissed = true; PlanMarkup.refreshEmptyState();
    fx.streets.forEach(s => pm.routes.push({ id: AppState.planGenId('pmrt'), type: 'street', fromId: null, toId: null, points: s.pts.map(p => ({ x: p[0] / f, y: p[1] / f })), cableType: '', curved: false, props: { name: s.name, width: 12 } }));
    fx.erven.forEach((e, i) => pm.elements.push({ id: AppState.planGenId('pmel'), type: 'erf', x: e.poly.reduce((a, p) => a + p[0], 0) / 4 / f, y: e.poly.reduce((a, p) => a + p[1], 0) / 4 / f, rotation: 0, name: String(i + 1), reticId: null, props: {}, boundary: e.poly.map(p => ({ x: p[0] / f, y: p[1] / f })) }));
  }, neighbourhood());
}

// A building project on the Plan tab with an empty, uncalibrated floor.
async function seedFloor(page) {
  await page.evaluate(() => { Workspaces.setType('building', []); switchWorkspace('plan'); });
  await page.waitForTimeout(600);
}

// A small floor-plan DXF as the import endpoint returns it: 42.3 × 18 m in
// millimetres, outer walls, partitions, two off/frozen layers.
function fakeDxf() {
  const L = (x1, y1, x2, y2, l) => ({ t: 'l', l: l || 'A-WALL', p: [x1, y1, x2, y2] });
  const ents = [L(0, 0, 42300, 0), L(42300, 0, 42300, 18000), L(42300, 18000, 0, 18000), L(0, 18000, 0, 0),
    L(0, 9000, 17000, 9000), L(17000, 0, 17000, 8000), L(17000, 10000, 17000, 18000), L(27000, 0, 27000, 18000),
    L(27000, 9800, 42300, 9800), L(17000, 8000, 17800, 8800, 'A-DOOR'), L(20000, 4000, 24000, 4000, 'A-FURN'), L(20000, 14000, 24000, 14000, 'A-FURN')];
  return { format: 2, units: { code: 4, m: 0.001, name: 'mm', metric: true }, origin: [0, 0], bbox: [0, 0, 42300, 18000],
    layers: [{ name: 'A-WALL', color: '#334155', on: true, frozen: false, n: 9 }, { name: 'A-DOOR', color: '#64748b', on: true, frozen: false, n: 1 },
      { name: 'A-FURN', color: '#94a3b8', on: false, frozen: false, n: 2 }, { name: 'A-DIMS', color: '#94a3b8', on: true, frozen: true, n: 0 }],
    blocks: {}, inserts: [], entities: ents, count: ents.length };
}
const toWorkspace = async (page, id, tab) => {
  await page.evaluate(() => switchWorkspace('schedules'));
  await page.waitForSelector('.sch-tab');
  await page.evaluate(i => Schedules.selectBoard(i), id);
  await page.click(`[data-sch-tab="${tab}"]`);
  await page.waitForTimeout(700);
};

// Board settings side panel (closed by default), optionally with one of its sections open.
const openSide = async (page, section) => {
  if (await page.getAttribute('#sch-side-toggle', 'aria-expanded') !== 'true') await page.click('#sch-side-toggle');
  if (section) await page.evaluate((k) => { const d = document.querySelector(`details[data-side="${k}"]`); if (d) d.open = true; }, section);
  await page.waitForTimeout(200);
};
const grid = (o) => async (page, h) => { const id = await h.seedBoard(page, o); await toWorkspace(page, id, 'grid'); return id; };

async function earthGrid(page) {
  await page.evaluate(() => {
    const bus = Canvas.placeComponent('bus', 600, 300);
    bus.props.name = 'MV Substation';
  });
  await page.click('#menu-analyse .toolbar-menu-btn');
  await page.click('#btn-earth-grids');
  await page.waitForSelector('#eg-rail');
  await page.click('[data-eg-act="new"]');
  await page.waitForSelector('#eg-preview .eg-plan', { timeout: 15000 });
}


// Road lighting: Street lighting ▸ Lighting design with a generic optic and a new design.
const roadDesign = async (page, { sweep = false, optimise = false, spacing } = {}) => {
  await page.evaluate(() => { Workspaces.setType('retic', []); switchWorkspace('streetlight'); });
  await page.waitForTimeout(500);
  await page.click('[data-sl="view"][data-view="design"]');
  await page.waitForTimeout(600);
  await page.click('[data-rl="new"]');
  await page.waitForSelector('#rl-main .rl-card', { timeout: 15000 });
  await page.waitForSelector('#rl-results .rl-verdict', { timeout: 20000 });
  if (spacing) {
    await page.fill('[data-dz="spacing"]', String(spacing));
    await page.dispatchEvent('[data-dz="spacing"]', 'change');
    await page.waitForTimeout(1500);
  }
  if (sweep) { await page.click('[data-rl="sweep"]'); await page.waitForSelector('.rl-best', { timeout: 30000 }); }
};


// A small radial single line: utility → CB → transformer → bus → CB → motor, drawn in the page.
const seedSld = async (page, { wired = true, select = null } = {}) => {
  await page.evaluate(() => { Workspaces.setType('network', []); switchWorkspace('sld'); });
  await page.waitForTimeout(500);
  return page.evaluate(({ wired, select }) => {
    const P = (t, x, y, props = {}) => { const c = Canvas.placeComponent(t, x, y); Object.assign(c.props, props); return c; };
    const u = P('utility', 560, 140, { name: 'Grid', voltage_kv: 11, fault_mva: 250 });
    const cb1 = P('cb', 560, 230, { name: 'CB1' });
    const t = P('transformer', 560, 330, { name: 'T1', rated_mva: 1, voltage_hv_kv: 11, voltage_lv_kv: 0.4 });
    const bus = P('bus', 560, 440, { name: 'LV Bus', voltage_kv: 0.4 });
    const cb2 = P('cb', 440, 520, { name: 'CB2' });
    const m = P('motor_induction', 440, 620, { name: 'M1' });
    if (wired) {
      AppState.addWire(u.id, 'out', cb1.id, 'top', true);
      AppState.addWire(cb1.id, 'bottom', t.id, 'primary', true);
      AppState.addWire(t.id, 'secondary', bus.id, 'at_0', true);
      AppState.addWire(bus.id, 'at_-120', cb2.id, 'top', true);
      AppState.addWire(cb2.id, 'bottom', m.id, 'in', true);
    }
    if (AppState.clearSelection) AppState.clearSelection();
    Properties.clear();
    Canvas.render();
    return { u: u.id, cb1: cb1.id, t: t.id, bus: bus.id, cb2: cb2.id, m: m.id };
  }, { wired, select });
};

// A reticulation project with Demand calculated: one minisub on a small
// transformer and long feeders, so the Overview and Issues have something to say.
async function reticDemo(page) {
  await page.evaluate(() => { Workspaces.setType('retic', []); switchWorkspace('retic'); });
  await page.waitForTimeout(600);
  await page.evaluate(() => {
    Object.assign(Retic.settings, { quickKiosks: 5, quickErven: 24, quickChain: true });
    Retic.quickBuild();
    const cab = STANDARD_CABLES.find(c => c.id === 'cu_xlpe_185_lv');
    const ms = Retic.minisubs[0]; ms.name = 'MS-1 Main road';
    ms.txTypeId = (Retic._txOptions().find(o => o.kva === 315) || Retic._txOptions()[0]).id;
    Retic.kiosks.forEach((k, i) => { k.name = `K-${11 + i}`; k.feederCable = cab.name; k.feederLength = [60, 45, 55, 70, 65][i]; });
    AppState.projectName = 'Riverside Ext 4';
    if (typeof updateProjectNameDisplay === 'function') updateProjectNameDisplay('Riverside Ext 4');
    AppState.dirty = true; Retic.render(); Retic.recompute();
  });
  await page.waitForTimeout(2500);
  await page.evaluate(() => Issues.refresh());
}

// A made-up survey (Y, X, level, code) for a 22 kV line with one bend, as a surveyor's point list.
function surveyCsv() {
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const route = [[0, 0], [520, 120], [980, -60]], level = (x, y) => 120 + x / 45 + 5 * Math.sin(x / 120) + y / 40, out = [];
  const add = (code, x, y, dz = 0) => out.push(`${out.length + 1},${code},${(52000 - x).toFixed(3)},${(3751000 - y).toFixed(3)},${(level(x, y) + dz).toFixed(3)}`);
  for (let s = 0; s < 2; s++) {
    const [a, b] = [route[s], route[s + 1]], L = Math.hypot(b[0] - a[0], b[1] - a[1]), ux = (b[0] - a[0]) / L, uy = (b[1] - a[1]) / L;
    for (let d = 0; d <= L; d += 14) for (const o of [-45, -28, -12, 0, 12, 28, 45]) add('GR', a[0] + ux * d - uy * o + 6 * rnd() - 3, a[1] + uy * d + ux * o + 6 * rnd() - 3);
  }
  for (let o = -45; o <= 45; o += 9) { add('ER1', 300 - o * 0.225, 69 + o * 0.975); add('ER2', 307 - o * 0.225, 69 + o * 0.975); }
  add('INV', 640, 75, -2.1);
  return out.join('\n') + '\n';
}
const LINE_ROUTE = '52000, 3751000\n51480, 3750880\n51020, 3751060';
async function openLine(page) {
  await page.evaluate(() => {
    Workspaces.setType('network', []); switchWorkspace('sld');
    const l = Canvas.placeComponent('cable', 600, 400);
    Object.assign(l.props, { name: 'Sample 22 kV line', voltage_kv: 22, length_km: 1.03, construction: 'overhead', overhead_type: 'acsr_hare', line_method: 'custom', line_conductors: 'A -1 9; B 1 9; C 0 10' });
    window.__line = l.id; AppState.selectedIds = new Set([l.id]); Properties.show(l.id);
  });
  await page.waitForTimeout(500);
}
async function lineSurvey(page) {
  await openLine(page);
  await page.evaluate(() => LineProfile.open(AppState.components.get(window.__line)));
  await page.waitForTimeout(600);
  await page.setInputFiles('#lp-dxffile', { name: 'survey.csv', mimeType: 'text/csv', buffer: Buffer.from(surveyCsv()) });
  await page.waitForSelector('#lt-route');
  await page.fill('#lt-route', LINE_ROUTE);
  await page.waitForTimeout(900);
}
async function linePlaced(page) {
  await lineSurvey(page);
  await page.click('#lt-ok');
  await page.waitForTimeout(1200);
  await page.evaluate(() => {
    const w = LineProfile._w;
    w.zones.push({ from: 306, to: 316, place: 'road' });
    w.objects.push({ name: 'Telephone line', kind: 'line', d: 700, height: 4, need: '' });
    for (const [k, v] of Object.entries({ int_wind: 120, int_weight: 180, str_wind: 200, str_weight: 300, end_wind: 120, end_weight: 180 })) w.limits[k] = v;
    LineProfile._rows(); LineProfile._changed(true);
  });
  await page.waitForTimeout(800);
  await page.evaluate(() => {
    document.getElementById('lp-auto').closest('details').open = true;
    const h = document.querySelector('[data-auto="h"]'); if (h) { h.value = '9.5'; h.dispatchEvent(new Event('input', { bubbles: true })); h.dispatchEvent(new Event('change', { bubbles: true })); }
    document.getElementById('lp-auto-go').click();
  });
  await page.waitForFunction(() => LineProfile._w.poles.length > 5 && LineProfile._res && LineProfile._res.spans.length === LineProfile._w.poles.length - 1, null, { timeout: 25000 });
  await page.waitForTimeout(1200);
}
const line3d = async (page, mode) => {
  await linePlaced(page);
  await page.click('#lp-3dbtn');
  await page.waitForTimeout(1500);
  if (mode === 'pole') {
    const k = await page.evaluate(() => Line3D._s.poles.findIndex(p => p.angle > 0));
    for (let i = 0; i <= k; i++) { await page.click('button[data-l3="next"]'); await page.waitForTimeout(250); }
    await page.waitForTimeout(900);
  }
};

// The office-block sample with its first floor plan open on `ws`.
async function office(page, ws) {
  await page.evaluate(() => StartScreen.openSample('building'));
  await page.waitForTimeout(2500);
  await page.evaluate((w) => { switchWorkspace(w); }, ws);
  await page.waitForTimeout(1500);
}
async function siteFromWizard(page) {
  await page.evaluate(() => { Workspaces.setType('building', ['solar']); switchWorkspace('plan'); });
  await page.waitForTimeout(600);
  await page.evaluate(() => SiteWizard.create({ site: { w: 120, d: 80, fence: true }, buildings: [{ name: 'Office block', w: 30, d: 15, floors: 2, roof: 'flat' }, { name: 'Workshop', w: 25, d: 20, floors: 1, roof: 'gable' }], areas: [{ name: 'Car park', kind: 'carpark', w: 40, d: 25 }], pv: [], studies: { rooms: true, roofs: true } }));
  await page.waitForTimeout(700);
}
async function solarRoofs(page, ground) {
  await page.evaluate(() => { Workspaces.setType('building', ['solar']); switchWorkspace('solar'); });
  await page.waitForTimeout(900);
  await page.evaluate((ground) => {
    AppState.planMarkup.scale = { factor: 0.05, unit: 'm' }; AppState.planMarkup.settings.emptyDismissed = true;
    if (ground) PlanSolar.addGround([[0, 0], [1200, 0], [1200, 800], [0, 800]].map(([x, y]) => ({ x, y })));
    else {
      const a = PlanSolar.addRoof([[0, 0], [400, 0], [400, 240], [0, 240]].map(([x, y]) => ({ x, y }))); Object.assign(a, { name: 'Main roof', shape: 'gable', pitch: 25 });
      const b = PlanSolar.addRoof([[450, 40], [640, 40], [640, 240], [450, 240]].map(([x, y]) => ({ x, y }))); Object.assign(b, { name: 'Garage', shape: 'mono', pitch: 12 });
    }
    Solar.set('roofShape', 'plan'); Solar.set('location', 'Cape Town');
  }, ground);
  if (!ground) await page.evaluate(() => PlanSolar._store().roofs.forEach(r => PlanSolarArray.place(r)));
  await page.waitForTimeout(1500);
  await page.evaluate(async () => { try { await Solar.recalculate(); } catch (_) { /* the picture shows it */ } });
  await page.evaluate(() => { PlanMarkup.refreshEmptyState(); PlanMarkup.refreshProps(); SolarBar.render(); PlanEngine.resize(); PlanEngine.zoomFit(); PlanEngine.requestDraw({ all: true }); });
  await page.waitForTimeout(1500);
  await page.click('#plan-toolbar button:has-text("Fit")').catch(() => {});
  await page.waitForTimeout(500);
}

// A calibrated two-storey example, built in memory on a fresh sample page.
async function buildingView(page, step) {
  await seedFloor(page);
  await page.evaluate(() => {
    PlanMarkup.dismissEmpty();
    const pm = AppState.planMarkup, upper = AppState.addPlanFloor('First floor');
    for (const [i,d] of [pm,upper.data].entries()) {
      d.scale = { factor:0.05, unit:'m' };
      let serial = 0;
      const id = () => `example${i}_${++serial}`;
      for (const x of [100,260]) {
        const y = 100;
        d.rooms.push({id:id(), kind:'room', name:x===100?'Studio':'Meeting room', points:[{x,y},{x:x+160,y},{x:x+160,y:y+120},{x,y:y+120}]});
        for (const a of [40,120]) for (const b of [30,90]) d.elements.push({id:id(),type:'bd_light',x:x+a,y:y+b,props:{}});
        d.elements.push({id:id(),type:'bd_socket',x:x+70,y:y+118,props:{}});
        d.routes.push({id:id(),type:'cable',points:[{x:110,y:110},{x:x+40,y:110},{x:x+40,y:190},{x:x+120,y:190}],props:{}});
      }
      d.elements.push({id:id(),type:'bd_db',x:110,y:110,name:'DB '+i,props:{}});
    }
    PlanMarkup.refreshFloorBar(); PlanEngine.zoomToPoints([{x:55,y:50},{x:465,y:270}]);
  });
  if (step===1) return;
  await page.click('[data-action="building3d"]');
  if ([3,5,6].includes(step)) await page.selectOption('#b3-floor',{index:1});
  if (step===3) {
    await page.locator('#b3-layers label').filter({hasText:'Walls'}).click();
    await page.evaluate(() => Building3D.view.selection.select(Building3D.model.items.find(i=>i.layer==='boards').key));
  } else if (step===4) await page.selectOption('#b3-axis','0');
  else if (step===5) {
    await page.click('#b3-plan'); await page.waitForTimeout(600); await page.click('#b3-measure');
    const b = await page.locator('#b3-stage canvas:not(.v3d-gl)').boundingBox();
    for (const f of [0.40,0.62]) await page.mouse.click(b.x+b.width*f,b.y+b.height*0.51);
    if (!(await page.locator('#b3-info').innerText()).includes('ΔZ')) throw Error('Measurement failed');
  } else if (step===6) {
    await page.click('#b3-tour button:first-child'); await page.keyboard.press('w');
  } else if (step===7) {
    page.once('dialog', d => d.accept('Studio'));
    await page.locator('#b3-tour button').filter({hasText:'Save view'}).click();
  }
}

export const SETUPS = {
  ...Object.fromEntries([1,2,3,4,5,6,7].map(n => [`building-3d-${n}`, {run:page => buildingView(page,n)}])),
  'ohl-props': { run: openLine },
  'ohl-survey': { run: lineSurvey, viewport: { width: 1500, height: 950 } },
  'ohl-profile': { run: async (page) => { await linePlaced(page); await page.evaluate(() => { document.querySelector('.lp-side').scrollTop = 0; document.querySelector('.lp-main').scrollTop = 0; }); }, viewport: { width: 1500, height: 950 } },
  'ohl-auto': { run: async (page) => { await linePlaced(page); await page.evaluate(() => document.getElementById('lp-auto').closest('details').scrollIntoView({ block: 'start' })); }, viewport: { width: 1500, height: 950 } },
  'ohl-results': { run: async (page) => { await linePlaced(page); await page.evaluate(() => { document.getElementById('lp-res').scrollIntoView({ block: 'start' }); }); }, viewport: { width: 1500, height: 950 } },
  'ohl-3d': { run: (page) => line3d(page), viewport: { width: 1500, height: 950 } },
  'ohl-3d-pole': { run: (page) => line3d(page, 'pole'), viewport: { width: 1500, height: 950 } },

  'site-wizard': { run: async (page) => { await page.evaluate(() => { Workspaces.setType('building', []); switchWorkspace('plan'); }); await page.waitForTimeout(600); await page.evaluate(() => { PlanMarkup.dismissEmpty(); SiteWizard.open(); }); await page.click('[data-sw="next"]'); await page.waitForTimeout(300); } },
  'site-made': { run: async (page) => { await siteFromWizard(page); await page.evaluate(() => { PlanEngine.zoomFit(); PlanEngine.requestDraw({ all: true }); }); } },
  'site-yard': { run: async (page) => {
    await siteFromWizard(page);
    await page.evaluate(() => { PlanEngine.zoomFit(); PlanTools.set('room', { type: 'outdoor' }); });
    const [a, b] = await page.evaluate(() => { const r = PlanEngine.fg.getBoundingClientRect(); return [[110, 110], [880, 520]].map(([x, y]) => { const s = PlanEngine.worldToScreen(x, y); return [r.left + s.x, r.top + s.y]; }); });
    await page.mouse.move(...a); await page.mouse.down(); await page.mouse.move((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, { steps: 5 }); await page.mouse.move(...b, { steps: 5 }); await page.mouse.up();
    await page.evaluate(() => PlanTools.set('select')); await page.waitForTimeout(400);
  } },
  'site-spaces': { run: async (page) => { await siteFromWizard(page); await page.evaluate(() => switchWorkspace('spaces')); await page.waitForTimeout(900); } },
  'site-card': { run: async (page) => { await siteFromWizard(page); await page.evaluate(() => { PlanEngine.zoomFit(); const r = AppState.planMarkup.rooms.find(x => !x.kind || x.kind === 'room'); SpaceCard.open(r.id, 700, 330); }); } },

  'wifi-map': { run: async (page) => { await office(page, 'wifi'); await page.click('[data-wf="autoplace"]'); await page.waitForTimeout(3500); await page.evaluate(() => PlanEngine.zoomFit()); await page.waitForTimeout(800); } },
  'wifi-results': { run: async (page) => { await office(page, 'wifi'); await page.click('[data-wf="autoplace"]'); await page.waitForTimeout(3500); await page.click('[data-wf="view"][data-v="results"]'); await page.waitForTimeout(900); } },
  'cctv-map': { run: async (page) => { await office(page, 'cctv'); await page.click('[data-ct="autoplace"]'); await page.waitForTimeout(3500); await page.evaluate(() => PlanEngine.zoomFit()); await page.waitForTimeout(800); } },
  'cctv-results': { run: async (page) => { await office(page, 'cctv'); await page.click('[data-ct="autoplace"]'); await page.waitForTimeout(3500); await page.click('[data-ct="view"][data-v="results"]'); await page.waitForTimeout(900); } },

  'solar-roofs': { run: (page) => solarRoofs(page) },
  'solar-ground': { run: async (page) => {
    await page.evaluate(() => { Workspaces.setType('building', ['solar']); switchWorkspace('plan'); });
    await page.waitForTimeout(600);
    await page.evaluate(() => SiteWizard.create({ site: { w: 75, d: 50, fence: true }, buildings: [], areas: [], pv: [{ name: 'Ground array 1', w: 60, d: 38 }], studies: { rooms: false, roofs: false } }));
    await page.evaluate(() => switchWorkspace('solar'));
    await page.waitForTimeout(1200);
    await page.evaluate(() => { PlanSolar._store().roofs.forEach(r => { if (!r.array) PlanSolarArray.place(r); }); });
    await page.waitForTimeout(1500);
    await page.evaluate(() => { PlanEngine.resize(); PlanEngine.zoomFit(); PlanEngine.requestDraw({ all: true }); SolarBar.render(); });
    await page.waitForTimeout(700);
  } },
  'solar-report': { run: async (page) => { await solarRoofs(page); await page.evaluate(() => SolarReport.open()); await page.waitForTimeout(1500); } },
  'fire-dialog': { run: async (page) => { await office(page, 'plan'); await page.evaluate(() => (typeof PlanBdFireUI !== 'undefined' ? PlanBdFireUI : BdFireUI).open()); await page.waitForTimeout(1800); } },

  'overview': { run: async (page) => { await reticDemo(page); await page.evaluate(() => switchWorkspace('overview')); await page.waitForTimeout(600); }, viewport: { width: 1440, height: 760 } },
  'issues-float': { run: async (page) => { await reticDemo(page); await page.evaluate(() => Issues.open()); await page.waitForTimeout(600); }, viewport: { width: 1440, height: 760 } },
  'sld-palette': { run: async (page) => {
    await page.evaluate(() => { Workspaces.setType('network', []); switchWorkspace('sld'); });
    await page.waitForTimeout(400);
    await page.fill('#component-search', 'trans');
    await page.waitForTimeout(500);
  } },
  'sld-drawn': { run: async (page) => { await seedSld(page); await page.waitForTimeout(400); }, viewport: { width: 1440, height: 900 } },
  'sld-wire': { run: async (page) => {
    const ids = await seedSld(page, { wired: false });
    await page.click('#btn-wire');
    await page.waitForTimeout(400);
    // Halfway through a drag: transformer secondary toward the bus bar.
    const box = async (id, port) => (await page.locator(`.sld-component[data-id="${id}"] [data-port="${port}"]:not(.conn-port)`).first().boundingBox());
    const a = await box(ids.t, 'secondary'), bus = await page.locator(`.sld-component[data-id="${ids.bus}"]`).first().boundingBox();
    await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(bus.x + bus.width / 2, bus.y - 8, { steps: 8 });
    await page.waitForTimeout(400);
  }, viewport: { width: 1440, height: 760 } },
  'sld-props': { run: async (page) => {
    const ids = await seedSld(page);
    await page.evaluate((id) => { AppState.select(id); Canvas.render(); Properties.show(id); }, ids.t);
    await page.waitForTimeout(600);
  } },
  'sld-multi': { run: async (page) => {
    const ids = await seedSld(page);
    await page.evaluate((ids) => { AppState.select(ids.cb1); AppState.toggleSelect(ids.t); AppState.toggleSelect(ids.bus); Canvas.render(); }, ids);
    await page.click('#menu-edit .toolbar-menu-btn');
    await page.waitForTimeout(500);
  }, viewport: { width: 1440, height: 900 } },
  'x-sld': { run: async (page) => { await seedSld(page); await page.evaluate(() => Canvas.zoomFit && Canvas.zoomFit()); await page.waitForTimeout(500); } },
  'road-design': { run: (page) => roadDesign(page), viewport: { width: 1500, height: 1000 } },
  'road-fail': { run: (page) => roadDesign(page, { spacing: 50 }), viewport: { width: 1500, height: 1000 } },
  'road-sweep': { run: (page) => roadDesign(page, { sweep: true, spacing: 50 }), viewport: { width: 1500, height: 1060 } },
  'road-suggest': { run: async (page) => { await roadDesign(page); await page.click('[data-rl-suggest="1"]'); await page.waitForTimeout(800); } },
  'road-opt': { run: async (page) => { await roadDesign(page); await page.click('[data-rl="optimise"]'); await page.waitForSelector('#rl-opt-modal [data-m="run"]'); await page.click('#rl-opt-modal [data-m="run"]'); await page.waitForSelector('#rl-opt-modal .rl-opt-table', { timeout: 60000 }); await page.waitForTimeout(500); } },
  'schedule-grid': { run: grid({ sections: false }) },
  'schedule-presets': { run: async (page, h) => {
    await grid({ sections: false })(page, h);
    await openSide(page, 'presets');
  } },

  'schedule-bulk': { run: async (page, h) => {
    await grid({ sections: false })(page, h);
    for (const n of [2, 3]) await page.check(`.db-schedule-grid tbody tr:nth-child(${n}) .db-sel-cell input`);
    await page.waitForSelector('#db-bulk-bar .db-bulk');
  } },

  'schedule-checked': { run: async (page, h) => {
    await grid({ sections: false })(page, h);
    await page.click('#sch-install-edit');
    await page.fill('#sch-group-n', '1'); await page.press('#sch-group-n', 'Enter');
    await page.click('#sch-install-done');
    await page.waitForTimeout(500);
    await page.click('#sch-run-check');
    await page.waitForTimeout(4000);
  } },

  // Taller window: the section cards are long in the side panel, and the add buttons sit below them.
  'sections-panel': { viewport: { width: 1440, height: 1300 }, run: async (page, h) => {
    await grid({ sections: true })(page, h);
    await openSide(page);
    if (!(await page.evaluate(() => document.querySelector('#dbs-panel')?.open))) await page.click('#dbs-panel > summary');
    await page.waitForSelector('.dbs-card');
  } },

  'sections-tabs': { run: grid({ sections: true }) },

  'single-line': { run: async (page, h) => {
    const id = await h.seedBoard(page, { sections: false, accessories: true });
    await toWorkspace(page, id, 'drawing');
    await page.waitForSelector('.dbd-canvas svg');
    await page.click('[data-dbd="fit"]');
    await page.waitForTimeout(400);
  } },

  'ga-side-by-side': { run: async (page, h) => {
    const id = await h.seedBoard(page, { sections: true });
    await toWorkspace(page, id, 'ga');
    await page.waitForSelector('#ga-canvas svg');
  } },

  'ga-painted': { run: async (page, h) => {
    const id = await h.seedBoard(page, { sections: true });
    await toWorkspace(page, id, 'ga');
    await page.selectOption('[data-ga-set="section_layout"]', 'grid');
    await page.waitForTimeout(300);
    await page.fill('[data-ga-set="grid_cols"]', '3'); await page.press('[data-ga-set="grid_cols"]', 'Enter');
    await page.waitForTimeout(300);
    await page.fill('[data-ga-set="grid_rows"]', '2'); await page.press('[data-ga-set="grid_rows"]', 'Enter');
    await page.waitForTimeout(400);
    const paint = async (brush, cells) => {
      await page.click(`.ga-paint .ga-brush >> nth=${brush}`);
      for (const c of cells) { await page.click(`#ga-canvas [data-ga-cell="${c}"]`); await page.waitForTimeout(150); }
    };
    await paint(0, [3, 4, 5]);        // Normal: its first cell plus the whole bottom row = an L
    await page.waitForTimeout(300);
  } },

  'phone-list': { run: async (page, h) => {
    await h.seedBoard(page, { sections: true });
    await page.evaluate(() => switchWorkspace('schedules'));
    await page.waitForSelector('.smb-card', { timeout: 10000 });
  } },

  'phone-sheet': { run: async (page, h) => {
    await h.seedBoard(page, { sections: true });
    await page.evaluate(() => switchWorkspace('schedules'));
    await page.waitForSelector('.smb-card');
    await page.click('.smb-card >> nth=2');
    await page.waitForSelector('.smb-sheet.open');
  } },

  'phone-sections': { run: async (page, h) => {
    await h.seedBoard(page, { sections: true });
    await page.evaluate(() => switchWorkspace('schedules'));
    await page.waitForSelector('.smb-card');
    await page.click('[data-smb="sections"]');
    await page.waitForSelector('#smb-sec-sheet.open .dbs-card');
    await page.evaluate(() => document.querySelector('#smb-sec-sheet .dbs-actions').scrollIntoView({ block: 'end' }));
    await page.waitForTimeout(300);
  } },

  'output-menu': { run: async (page, h) => {
    await h.seedBoard(page, { sections: false });
    await page.evaluate(() => { AppState.clearSelection(); Canvas.render(); });
    await page.click('#menu-export .toolbar-menu-btn');
    await page.waitForSelector('#btn-export-dxf');
  } },

  'earth-grid': { run: earthGrid },

  'earth-grid-l': { run: async (page) => {
    await earthGrid(page);
    await page.selectOption('#eg-f-layout-type', 'l');
    await page.fill('#eg-f-layout-x_lines', '0, 3, 8, 15, 22, 27, 30'); await page.press('#eg-f-layout-x_lines', 'Enter');
    await page.selectOption('#eg-f-layout-diagonals', 'corner_meshes');
    await page.waitForTimeout(2000);
  } },

  'earth-grid-tools': { run: async (page) => {
    await earthGrid(page);
    await page.click('[data-eg-tool="conductor"]');
    const r = await page.evaluate(() => { const b = document.querySelector('#eg-preview .eg-plan').getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; });
    await page.mouse.click(r.x + r.w * 0.35, r.y + r.h * 0.4);
    await page.mouse.move(r.x + r.w * 0.6, r.y + r.h * 0.55);
    await page.waitForTimeout(400);
  } },

  'earth-grid-3d': { run: async (page) => {
    await earthGrid(page);
    await page.click('[data-eg-view="3d"]');
    await page.waitForTimeout(1500);
  } },

  // ── Tier 2 ──
  'plan-stacked': { run: async (page) => {
    await seedPlan(page);
    await page.evaluate(() => {
      const e1 = AppState.planMarkup.elements.find(x => x.name === 'E1');
      AppState.planMarkup.elements.push({ id: AppState.planGenId('pmel'), type: 'erf', x: e1.x + 1, y: e1.y, rotation: 0, name: 'E10', reticId: null, props: PLAN_DEFS.defaults('erf') });
      PlanEngine.requestDraw({ all: true });
    });
    const p = await planPoint(page, 'E1');
    await page.mouse.click(p.x, p.y);
    await page.waitForTimeout(250);
  }, viewportFull: true },

  'plan-context': { run: async (page) => {
    await seedPlan(page);
    const p = await planPoint(page, 'K2');
    await page.mouse.click(p.x, p.y, { button: 'right' });
    await page.waitForSelector('#context-menu .dropdown-item');
  } },

  'plan-bulk': { run: async (page) => {
    await seedPlan(page);
    // One kiosk turned, so Rotation reads "mixed" across the selection.
    await page.evaluate(() => { AppState.planMarkup.elements.find(x => x.name === 'K1').rotation = 90; PlanEngine.requestDraw({ all: true }); });
    const p = await planPoint(page, 'K2');
    await page.mouse.click(p.x, p.y, { button: 'right' });
    await page.waitForSelector('#context-menu .dropdown-item');
    await page.click('#context-menu .dropdown-item:has-text("Select similar") >> nth=0');
    await page.waitForTimeout(500);
  } },

  'plan-scale': { run: async (page) => {
    await seedPlan(page, { scale: 0.75 });
    const p = await planPoint(page, 'K1');
    await page.mouse.click(p.x, p.y);
    await page.waitForTimeout(400);
  } },

  'demand-linked': { run: async (page) => {
    await seedPlan(page);
    // Keep workspaces in sync: the drawn network is in Demand after one pass.
    await page.evaluate(() => { Sync.run(); document.querySelectorAll('.toast').forEach(t => t.remove()); });
    await page.waitForTimeout(800);
    if (await page.evaluate(() => !document.getElementById('plan-workspace') || document.getElementById('plan-workspace').style.display === 'none')) await page.evaluate(() => switchWorkspace('plan'));
    await page.evaluate(() => PlanMarkup.setMode('draw'));
    await page.waitForTimeout(500);
    const p = await planPoint(page, 'K2');
    await page.mouse.click(p.x, p.y);
    await page.waitForTimeout(600);
  } },

  'plan-dxf-dialog': { run: async (page) => {
    await seedFloor(page);
    await page.evaluate((d) => { PlanDxfImport.askImport(d, 'GF-Electrical'); }, fakeDxf());
    await page.waitForSelector('.dxfi-content');
    await page.waitForTimeout(300);
  } },

  'plan-underlays': { run: async (page) => {
    await seedFloor(page);
    await page.evaluate((d) => { PlanDxfImport._addUnderlay(d, 'GF-Electrical'); }, fakeDxf());
    await page.waitForSelector('.dxfi-content');
    await page.click('.dxfi-actions .btn-primary');
    await page.waitForTimeout(1500);
    await page.evaluate(() => { PlanTools.set('select'); document.querySelectorAll('.toast').forEach(t => t.remove()); });
    await page.click('.plan-ul-name');
    await page.waitForTimeout(400);
  } },

  'plan-layout': { run: async (page) => {
    await seedNeighbourhood(page);
    await page.evaluate(() => { PlanTools.set('layout'); PlanLayoutUI.cfg().subs = [{ x: 600, y: 520 }]; PlanLayoutUI.admdConfirm(); PlanLayoutUI.run(); PlanLayoutUI.setStep(4); PlanEngine.zoomFit && PlanEngine.zoomFit(); document.querySelectorAll('.toast').forEach(t => t.remove()); });
    await page.waitForTimeout(600);
  } },

  'plan-layout-mv': { run: async (page) => {
    await seedNeighbourhood(page);
    await page.evaluate(async () => {
      const wait = ms => new Promise(r => setTimeout(r, ms)), pm = AppState.planMarkup, e = pm.elements.filter(x => x.type === 'erf'), X = e.map(q => q.x), Y = e.map(q => q.y), x0 = Math.min(...X), y0 = Math.min(...Y), W = Math.max(...X) - x0, H = Math.max(...Y) - y0;
      [[.0, .14], [.88, .18], [.52, .96]].forEach(([a, b], i) => pm.elements.push({ id: 'gms' + i, type: 'minisub', x: x0 + a * W, y: y0 + b * H, rotation: 0, name: 'TX' + (i + 1), reticId: null, props: PLAN_DEFS.defaults('minisub') }));
      pm.elements.push({ id: 'grmu', type: 'rmu', x: x0 - 0.03 * W, y: y0 + 0.97 * H, rotation: 0, name: 'RMU1', reticId: null, props: PLAN_DEFS.defaults('rmu') });
      PlanTools.set('layout'); PlanLayoutUI.setPart('mv'); Object.assign(PlanMvDesign.cfg(), { supply: { id: 'grmu' }, fault: 10, clear: 0.5, kva: { gms0: 315, gms1: 315, gms2: 315 } });
      await PlanMvDesign.run(); await wait(300); PlanEngine.zoomFit && PlanEngine.zoomFit(); PlanMvDesign._redraw(); document.querySelectorAll('.toast').forEach(t => t.remove());
    });
    await page.waitForTimeout(600);
  } },
  'deliverables': { run: async (page) => {
    await page.evaluate(async () => {
      const d = await (await fetch('samples/building.json')).json(); AppState.fromJSON(d); AppState.dirty = false;
      AppState.deliverables = { off: {}, price: 'none', revisions: [{ rev: 'A', date: '2026-12-01', desc: 'Issued for comment', by: 'AB' }] };
      await new Promise(r => setTimeout(r, 800)); Deliverables.open(); document.querySelectorAll('.toast').forEach(t => t.remove());
    });
    await page.waitForTimeout(500);
  } },
  'plan-layout-checks': { run: async (page) => {
    await seedNeighbourhood(page);
    await page.evaluate(() => {
      PlanTools.set('layout'); PlanLayoutUI.cfg().subs = [{ x: 600, y: 520 }]; PlanLayoutUI.cfg().params.maxc = 45; PlanLayoutUI.admdConfirm(); PlanLayoutUI.run(); PlanLayoutUI.setStep(4); PlanEngine.zoomFit && PlanEngine.zoomFit();
      document.querySelector('#plan-props [data-ck]').click(); document.querySelectorAll('.toast').forEach(t => t.remove());
    });
    await page.waitForTimeout(600);
  } },

  'plan-placebar': { run: async (page) => {
    await seedFloor(page);
    await page.evaluate(() => {
      AppState.planMarkup.settings.placeMemory = { bd_socket: { mode: 'array', cols: 4, rows: 3 } };
      PlanUI._folded = new Set();
      PlanUI.renderPalette();
    });
    await page.click('.plan-pal-item[data-type="bd_socket"]');
    await page.evaluate(() => PlanMarkup.dismissEmpty());
    await page.waitForTimeout(400);
  } },

  'demand-bulk': { run: async (page) => {
    await page.evaluate(() => { Workspaces.setType('retic', []); switchWorkspace('retic'); });
    await page.waitForTimeout(500);
    await page.click('button:has-text("Build")');
    await page.waitForTimeout(1200);
    await page.evaluate(() => document.querySelectorAll('.kiosk-card summary, .kiosk-head, [data-action="toggle-kiosk"]').forEach((e, i) => { if (i === 0) e.click(); }));
    await page.waitForTimeout(400);
    const boxes = page.locator('[data-action="sel-erf"]');
    const n = await boxes.count();
    for (let i = 0; i < Math.min(3, n); i++) await boxes.nth(i).check().catch(() => {});
    await page.waitForTimeout(400);
  } },

  'demand-mv': { run: async (page) => {
    await page.evaluate(() => { Workspaces.setType('retic', []); switchWorkspace('retic'); });
    await page.waitForTimeout(500);
    await page.click('button:has-text("Build")');
    await page.waitForTimeout(1000);
    await page.evaluate(() => {
      const m2 = Retic.addMinisub && Retic.addMinisub();
      const ms = Retic.minisubs || AppState.reticulation.minisubs;
      if (ms.length > 1) { ms[1].name = 'Minisub 2'; ms[1].mvFedFrom = ms[0].id; ms[1].mvLength = 350; }
      Retic.render && Retic.render();
    });
    await page.click('[data-action="diagram"]');
    await page.waitForTimeout(900);
  } },

  'sl-circuit': { run: async (page) => {
    await page.evaluate(() => { Workspaces.setType('retic', []); switchWorkspace('streetlight'); });
    await page.waitForTimeout(500);
    await page.click('[data-sl="view"][data-view="circuits"]');
    await page.click('button:has-text("+ New circuit")');
    await page.waitForTimeout(900);
  } },

  'sl-spur': { run: async (page) => {
    await page.evaluate(() => { Workspaces.setType('retic', []); switchWorkspace('streetlight'); });
    await page.waitForTimeout(500);
    await page.click('[data-sl="view"][data-view="circuits"]');
    await page.click('button:has-text("+ New circuit")');
    await page.waitForTimeout(800);
    await page.evaluate(() => { document.querySelector('#streetlight-workspace table')?.scrollIntoView(); });
    // Pole 6 fed from pole 3 makes a spur.
    const sel = page.locator('#streetlight-workspace table tbody tr:nth-child(6) select').first();
    await sel.selectOption({ label: 'P03' });
    await page.waitForTimeout(700);
  } },

  'sl-quick': { run: async (page) => {
    await page.evaluate(() => { Workspaces.setType('retic', []); switchWorkspace('streetlight'); });
    await page.waitForTimeout(500);
    await page.click('[data-sl="view"][data-view="circuits"]');
    await page.click('button:has-text("Quick calc")');
    await page.waitForTimeout(800);
  } },

  'trip-tm': { run: async (page) => {
    await tripSetup(page, 'mccb_160a');
  }, viewport: { width: 1440, height: 1300 } },

  'trip-edited': { run: async (page) => {
    await tripSetup(page, 'mccb_160a');
    const d = page.locator('[data-tu-dial]').first();
    const opts = await d.locator('option').allTextContents();
    await d.selectOption({ index: Math.max(0, opts.length - 2) });
    await page.waitForTimeout(500);
  }, viewport: { width: 1440, height: 1300 } },

  'trip-electronic': { run: async (page) => {
    await tripSetup(page, 'mccb_400a');
  }, viewport: { width: 1440, height: 1400 } },

  'lib-overview': { run: async (page) => { await openLibs(page); await page.click('#lib-main table tbody tr >> nth=3'); await page.waitForTimeout(400); } },

  'lib-edited': { run: async (page) => {
    await openLibs(page);
    const inp = page.locator('#lib-main table tbody tr:nth-child(4) input[data-key="r_per_km"]').first();
    await inp.click(); await inp.fill('0.52'); await inp.press('Enter');
    await page.waitForTimeout(500);
    // Select another row and back so the detail pane re-reads the entry.
    await page.click('#lib-main table tbody tr:nth-child(6) td:nth-child(7)');
    await page.waitForTimeout(250);
    await page.click('#lib-main table tbody tr:nth-child(4) td:nth-child(7)');
    await page.waitForTimeout(500);
  } },

  'lib-teams': { run: async (page) => {
    await page.evaluate(async () => {
      const lib = await API.request('/shared-libraries', 'POST', { name: 'Contractor standards' });
      await StandardData.reloadShared && StandardData.reloadShared();
    });
    await openLibs(page);
    await page.click('[data-lview="teams"]');
    await page.waitForTimeout(900);
  } },

  // Reticulation with a string breaker set and the Demand calculation run, so the earth-fault check has data.
  'retic-ef': { run: async (page) => { await reticEarthFault(page); await page.evaluate(() => ReticTcc.open(Retic.kiosks[0].id)); await page.waitForTimeout(800); } },
  'retic-ef-band': { run: async (page) => { await reticEarthFault(page); await page.evaluate(() => ReticTcc.open(Retic.kiosks[0].id)); await page.waitForTimeout(800);
    await page.evaluate(() => { document.querySelectorAll('#rtcc-body input[type=checkbox]').forEach(c => { if (/i.?t/i.test(c.closest('label')?.textContent || '') && !c.checked) c.click(); }); });
    await page.waitForTimeout(500); } },
  'retic-fault-diagram': { run: async (page) => { await reticEarthFault(page); await page.click('[data-action="diagram"]'); await page.waitForTimeout(800);
    await page.click('.rdg-seg button >> text=Fault current'); await page.waitForTimeout(800); } },

  // A board whose way 1 and incomer are library breakers, checked, with the Coord mini TCC open.
  'db-coord': { run: async (page) => {
    const id = await seedBoard(page);
    await page.evaluate((id) => {
      const b = AppState.components.get(id);
      const cb = STANDARD_CBS.find(x => x.cb_type === 'mccb' && x.trip_rating_a >= 100 && (x.rated_voltage_kv || 0.4) <= 1);
      const mcb = STANDARD_CBS.find(x => x.cb_type === 'mcb' && x.trip_rating_a === 20 && x.mcb_curve === 'C');
      if (cb) b.props.incoming_device = 'cb:' + cb.id;
      b.props.ik_max_ka = 10;
      if (mcb) b.props.circuits.slice(2, 6).forEach(w => { w.device = 'cb:' + mcb.id; });
    }, id);
    await toWorkspace(page, id, 'grid');
    await page.click('#sch-run-check'); await page.waitForTimeout(4000);
    await page.click('.db-schedule-grid tbody tr:nth-child(3) td.db-coord'); await page.waitForTimeout(1000);
  } },

  'db-housing': { run: async (page) => {
    await page.evaluate(() => {
      Workspaces.setType('network');
      const P = (t) => COMPONENT_DEFS[t].ports.map(q => q.id);
      const A = (t, x, y, o) => { const c = AppState.addComponent(t, x, y); Object.assign(c.props, o); return c; }, W = (a, ap, c, cp) => AppState.addWire(a.id, ap, c.id, cp, true);
      const u = A('utility', 450, 80, { name: 'Supply', voltage_kv: 0.4, fault_mva: 10 }), m = A('distribution_board', 450, 200, { name: 'Floor board', housing_diversity: 'annex_c' });
      W(u, P('utility')[0], m, 'in');
      let first;
      ['R', 'W', 'B'].forEach((ph, i) => {
        const x = 280 + i * 170, cb = A('cb', x, 310, { name: `CB 10${i + 1}`, cb_type: 'mcb', rated_current_a: 60, trip_rating_a: 60, rated_voltage_kv: 0.4 });
        const k = A('cable', x, 400, { name: `Feeder 10${i + 1}`, length_km: 0.02, voltage_kv: 0.4, r_per_km: 1.15, x_per_km: 0.08, rated_amps: 80 });
        const d = A('distribution_board', x, 500, { name: `Apartment 10${i + 1}`, housing_unit: 'yes', supply_phase: ph });
        W(m, 'out', cb, P('cb')[0]); W(cb, P('cb')[1], k, P('cable')[0]); W(k, P('cable')[1], d, 'in');
        d.props.circuits = [['Lights', 400, 10, 1.5], ['Socket outlets', 4000, 20, 4], ['Geyser', 3000, 20, 4], ['Hob and oven', 9000, 40, 10]]
          .map(([n, va, a, mm], j) => DBSchedule.newWay(j, { description: n, load_va: va, breaker_a: a, cable_mm2: mm, cable_m: 10, demand_factor: n === 'Geyser' ? 1 : 0.5, poles: '1P', phase: ph }));
        DBSchedule.recompute(d); first = first || d;
      });
      DBFeeders.syncAll(); AppState.selectedIds?.clear?.(); AppState.selectedIds?.add?.(first.id); Canvas.render(); Properties.show(first.id);
    });
    await page.waitForTimeout(800);
  } },

  'lib-import': { run: async (page) => { await openLibs(page); await page.click('[data-lview="export"]'); await page.waitForTimeout(500);
    const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click('[data-act="import-json"]')]);
    await fc.setFiles(new URL('../vendor-libraries/cbi_breakers.json', import.meta.url).pathname);
    await page.waitForTimeout(600); } },

  'settings-cascading': { run: async (page) => { await page.evaluate(() => { Workspaces.setType('network'); ProjectSettings.open('electrical'); });
    await page.waitForTimeout(600); } },

  'notifications': { run: async (page) => { await page.click('#btn-notifications'); await page.waitForTimeout(800); } },

  'quote-menu': { run: async (page) => {
    await page.click('#menu-file .toolbar-menu-btn');
    await page.waitForSelector('#btn-quote');
  } },

  'quote-locked': { run: async (page) => {
    await page.evaluate(() => {
      AppState.quoted = { at: new Date().toISOString(), by: 'guides@test.local', note: 'Quote Q-2041' };
      AppState.quoteLog = [{ event: 'quoted', at: AppState.quoted.at, by: AppState.quoted.by, note: AppState.quoted.note }];
      Quote.refresh();
    });
    await page.click('#menu-export .toolbar-menu-btn');
    await page.click('#btn-rates');
    await page.waitForTimeout(900);
  } },
};

async function reticEarthFault(page) {
  await page.evaluate(() => { Workspaces.setType('retic', []); switchWorkspace('retic'); });
  await page.waitForTimeout(500);
  const ids = await page.evaluate(() => {
    const lv = STANDARD_CABLES.filter(c => (c.voltage_kv || c.rated_voltage_kv || 0.4) <= 1 && /armou?red|xlpe|pvc/i.test(JSON.stringify(c)));
    const pick = (cores, mm2) => (lv.find(c => c.cores === cores && Number(c.size_mm2 || c.area_mm2 || c.cross_section_mm2) === mm2) || lv.find(c => c.cores === cores) || {}).id;
    const nm = (cores, mm2) => (lv.find(c => c.cores === cores && Number(c.size_mm2) === mm2) || lv.find(c => c.cores === cores) || {}).name;
    return { svc: nm(2, 16), fdr: nm(4, 95) };
  });
  await page.evaluate(({ svc, fdr }) => { Retic.settings.quickServiceCable = svc; Retic.settings.quickFeederCable = fdr; }, ids);
  await page.click('button:has-text("Build")');
  await page.waitForTimeout(1200);
  await page.evaluate(() => {
    const h = Retic.kiosks[0];
    const cb = STANDARD_CBS.find(x => x.cb_type === 'mccb' && (x.rated_voltage_kv || 0.4) <= 1 && x.trip_rating_a >= 160);
    Retic.kiosks.forEach((k, i) => { k.fedFrom = i ? Retic.kiosks[i - 1].id : Retic.minisubs[0].id; });
    const ecc = (STANDARD_CABLES.find(c => c.construction === 'earth' && c.conductor === 'Cu' && c.size_mm2 === 16) || {}).name;
    Retic.kiosks.forEach(k => { k.feederEarth = ecc; k.erfs.forEach(e => { e.earthCable = ecc; }); });
    h.protection = 'cb:' + cb.id;
    Retic.renderKiosks(); Retic.recompute();
  });
  await page.waitForTimeout(3500);
}

async function openLibs(page) {
  await page.click('#menu-file .toolbar-menu-btn');
  await page.click('#btn-libraries');
  await page.waitForSelector('#lib-main table tbody tr');
}

async function tripSetup(page, cbId) {
  await page.evaluate((id) => {
    const c = Canvas.placeComponent('cb', 600, 300);
    c.props.rated_voltage_kv = 0.4;
    AppState.select(c.id); Properties.show(c.id);
    window.__cb = c.id;
  }, cbId);
  await page.waitForTimeout(500);
  // Choose the library breaker through the same change handler the picker uses.
  await page.evaluate((id) => {
    const sel = document.querySelector('[data-field="standard_type"]');
    if (!sel) throw new Error('no standard_type select');
    if (![...sel.options].some(o => o.value === id)) { const o = document.createElement('option'); o.value = id; o.textContent = id; sel.appendChild(o); }
    sel.value = id;
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  }, cbId);
  await page.waitForTimeout(800);
}

// ── Tier 3 ──
Object.assign(SETUPS, {
  'lightning-1': { run: async (page) => {
    await page.click('#menu-analyse .toolbar-menu-btn');
    await page.click('#btn-lightning');
    await page.waitForSelector('#lightning-modal [data-lr-panel="1"]');
  } },
  'lightning-2': { run: async (page) => {
    await openLightning(page);
    await page.click('[data-lr-go="2"]'); await page.waitForTimeout(400);
  } },
  'lightning-3': { run: async (page) => {
    await openLightning(page);
    await page.click('[data-lr-go="3"]'); await page.waitForTimeout(400);
  } },
  'lightning-results': { run: async (page) => {
    await openLightning(page);
    await page.click('[data-lr-go="4"]'); await page.waitForTimeout(300);
    await page.click('#btn-run-lightning');
    await page.waitForSelector('.lr-verdict', { timeout: 20000 });
  } },

  'cf-all': { run: async (page) => { await cableNetwork(page); }, viewport: { width: 1440, height: 1300 } },
  'cf-focus': { run: async (page) => {
    await cableNetwork(page);
    await page.evaluate(() => {
      const bus = [...AppState.components.values()].find(c => c.type === 'bus' && /11kV Bus/.test(c.props.name));
      AppState.select(bus.id); Canvas.render();
      CableFocus.enable(bus.id);
    });
    await page.waitForTimeout(500);
  }, viewport: { width: 1440, height: 1300 } },

  'ctrlk': { run: async (page) => { await page.keyboard.press('Control+k'); await page.keyboard.type('arc'); await page.waitForTimeout(400); } },
  'menu-analyse': { run: async (page) => { await page.click('#menu-analyse .toolbar-menu-btn'); await page.waitForTimeout(300); } },
  'results-view': { run: async (page) => {
    await cableNetwork(page);
    await page.evaluate(() => document.getElementById('btn-run-loadflow').click());
    await page.waitForFunction(() => AppState.loadFlowResults && ResultView.isOn('loadflow'), null, { timeout: 20000 });
    await page.evaluate(() => { document.querySelectorAll('.modal').forEach(m => { if (getComputedStyle(m).display !== 'none') m.style.display = 'none'; }); ResultsPanel.close(); ResultView._openValues(); });
    await page.waitForTimeout(500);
  } },

  'type-new': { run: async (page) => {
    await page.evaluate(() => StartScreen.setOpenLast(true));   // the default (openApp turns it off)
    await page.click('#menu-file .toolbar-menu-btn'); await page.click('#btn-new');
    await page.waitForSelector('#start-screen .ws-type-card');
    await page.click('#start-screen [data-ws-type="building"]');
    await page.waitForSelector('#start-screen .ss-recent .ss-muted, #start-screen .ss-recent-row');
  }, viewport: { width: 1440, height: 860 } },
  'type-dialog': { run: async (page) => {
    await page.click('#menu-file .toolbar-menu-btn'); await page.click('#btn-project-type');
    await page.waitForSelector('.ws-type-card');
  } },
});

async function openLightning(page) {
  await page.click('#menu-analyse .toolbar-menu-btn');
  await page.click('#btn-lightning');
  await page.waitForSelector('#lightning-modal [data-lr-panel="1"]');
  await page.waitForTimeout(300);
}

// The 33/11 kV template with a cable sizing run: result boxes on every cable.
async function cableNetwork(page) {
  await page.click('#menu-file .toolbar-menu-btn'); await page.click('#btn-templates');
  await page.click('.template-load-btn[data-id="substation_33_11"]');
  await page.waitForTimeout(1200);
  await page.click('#menu-analyse .toolbar-menu-btn'); await page.click('#btn-cable-sizing');
  for (let i = 0; i < 24; i++) {
    const pv = page.locator('#validation-proceed');
    if (await pv.isVisible().catch(() => false)) await pv.click();
    if (await page.evaluate(() => !!AppState.cableSizingResults)) break;
    await page.waitForTimeout(500);
  }
  await page.waitForTimeout(600);
  await page.evaluate(() => document.querySelectorAll('.modal').forEach(m => { if (m.id !== 'lightning-modal') m.style.display = 'none'; }));
  await page.evaluate(() => { if (typeof ResultsPanel !== 'undefined') ResultsPanel.close(); });
  await page.evaluate(() => { Canvas.fitToView && Canvas.fitToView(); });
  await page.waitForTimeout(400);
}

// ── Studies and the TCC ──
async function loadTemplate(page, id) {
  await page.click('#menu-file .toolbar-menu-btn'); await page.click('#btn-templates');
  await page.click(`.template-load-btn[data-id="${id}"]`);
  await page.waitForTimeout(1200);
}
async function runStudy(page, btn, field) {
  await page.click('#menu-analyse .toolbar-menu-btn'); await page.click(btn);
  for (let i = 0; i < 30; i++) {
    const pv = page.locator('#validation-proceed');
    if (await pv.isVisible().catch(() => false)) await pv.click();
    if (await page.evaluate(f => !!AppState[f], field)) break;
    await page.waitForTimeout(400);
  }
  await page.waitForTimeout(900);
}
// Tag the open dialog so a picture can clip to it; a study's results are in
// the results panel instead, docked on the right wide enough to read.
async function markModal(page, opts = {}) {
  const modal = await page.evaluate(() => {
    const m = [...document.querySelectorAll('.modal')].filter(e => getComputedStyle(e).display !== 'none' && e.getBoundingClientRect().width > 0)
      .sort((a, b) => (+getComputedStyle(b).zIndex || 0) - (+getComputedStyle(a).zIndex || 0))[0];
    if (m) m.setAttribute('data-hg-cap', '1');
    return !!m;
  });
  if (!modal && await page.evaluate(() => typeof ResultsPanel !== 'undefined' && ResultsPanel.isOpen())) {
    await panel(page, 'right', { width: 780, ...opts });
  }
}
// The results panel docked right / bottom, optionally with Needs attention on
// and the first row (of a section) opened.
async function panel(page, dock, { attention = false, openFirst = false, height, width } = {}) {
  await page.evaluate(({ dock, height, width }) => {
    document.querySelectorAll('.modal').forEach(m => { m.style.display = 'none'; });
    if (height) ResultsPanel._loadPrefs().bottom = height;
    if (width) ResultsPanel._loadPrefs().right = width;
    ResultsPanel.setDock(dock); ResultsPanel.open(ResultsPanel.tab);
  }, { dock, height, width });
  await page.waitForTimeout(400);
  if (attention) { await page.click('#results-panel [data-rp-attn]'); await page.waitForTimeout(200); }
  if (openFirst) {
    const sel = typeof openFirst === 'string' ? `#results-panel [data-rp-sec="${openFirst}"] tr.rp-row.rp-st-fail` : '#results-panel tr.rp-row.rp-st-fail, #results-panel tr.rp-row';
    await page.locator(sel).first().click();
    await page.waitForTimeout(400);
  }
}
async function closePanel(page) {
  await page.evaluate(() => { if (typeof ResultsPanel !== 'undefined') ResultsPanel.close(); });
  await page.waitForTimeout(300);
}
async function closeModals(page) {
  await page.evaluate(() => document.querySelectorAll('.modal').forEach(m => { m.style.display = 'none'; }));
  await page.waitForTimeout(300);
}
async function openTcc(page, { miscord = false } = {}) {
  await loadTemplate(page, 'industrial_plant');
  if (miscord) {
    // Make the main incomer trip before the LV main it feeds.
    await page.evaluate(() => {
      const by = n => [...AppState.components.values()].find(c => c.props && c.props.name === n);
      const up = by('Main Incomer'), dn = by('LV Main');
      Object.assign(up.props, { thermal_pickup: 0.7, magnetic_pickup: 2, long_time_delay: 2 });
      Object.assign(dn.props, { long_time_delay: 30, magnetic_pickup: 10 });
    });
  }
  await runStudy(page, '#btn-run-fault', 'faultResults');
  await closeModals(page);
  await page.click('#menu-analyse .toolbar-menu-btn'); await page.click('#btn-tcc');
  // Desktop opens the TCC tab (the dialog only on phones)
  await page.waitForSelector('#tcc-workspace .tcc-canvas-wrap', { state: 'visible' });
  await page.waitForTimeout(1200);
}

const TCC_VP = { width: 1500, height: 950 };
Object.assign(SETUPS, {
  'tcc-open': { run: async (page) => { await openTcc(page); }, viewport: TCC_VP },
  'tcc-faults': { run: async (page) => { await openTcc(page); await page.click('#btn-tcc-fault-menu'); await page.waitForTimeout(400); }, viewport: TCC_VP },
  'tcc-cursor': { run: async (page) => {
    await openTcc(page);
    await page.click('#btn-tcc-cursor');
    const r = await page.evaluate(() => { const b = document.getElementById('tcc-canvas').getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; });
    await page.mouse.click(r.x + r.w * 0.55, r.y + r.h * 0.45);
    await page.waitForTimeout(600);
  }, viewport: TCC_VP },
  'tcc-compare': { run: async (page) => { await openTcc(page); await page.click('#btn-tcc-compare'); await page.waitForTimeout(800); }, viewport: TCC_VP },
  'tcc-select': { run: async (page) => {
    await openTcc(page);
    await page.locator('#tcc-device-list >> text=CB-M1').first().click();
    await page.waitForTimeout(600);
  }, viewport: TCC_VP },
  'tcc-add': { run: async (page) => { await openTcc(page); await page.getByRole('button', { name: '+ Add device' }).click(); await page.waitForTimeout(500); }, viewport: TCC_VP },
  'tcc-saveas': { run: async (page) => { await openTcc(page); await page.click('#btn-tcc-view-saveas'); await page.waitForTimeout(500); }, viewport: TCC_VP },
  'tcc-coord': { run: async (page) => { await openTcc(page, { miscord: true }); await page.click('.tcc-side-tab[data-side-tab="coord"]'); await page.click('#btn-tcc-detect-miscord'); await page.waitForTimeout(900); }, viewport: TCC_VP },
  'tcc-autocoord': { run: async (page) => {
    await openTcc(page, { miscord: true });
    await page.click('.tcc-side-tab[data-side-tab="coord"]');
    await page.click('#btn-tcc-detect-miscord'); await page.waitForTimeout(600);
    await page.click('#btn-tcc-auto-coord'); await page.waitForTimeout(1500);
  }, viewport: TCC_VP },
  'tcc-sequence': { run: async (page) => {
    await openTcc(page);
    await page.click('.tcc-side-tab[data-side-tab="seq"]');
    await page.click('#btn-tcc-verify-seq'); await page.waitForTimeout(1200);
  }, viewport: TCC_VP },

  'study-fault': { run: async (page) => { await loadTemplate(page, 'industrial_plant'); await runStudy(page, '#btn-run-fault', 'faultResults'); await closeModals(page); await closePanel(page); }, viewport: { width: 1500, height: 1100 } },
  'study-loadflow': { run: async (page) => { await loadTemplate(page, 'industrial_plant'); await runStudy(page, '#btn-run-loadflow', 'loadFlowResults'); await closeModals(page); await closePanel(page); }, viewport: { width: 1500, height: 1100 } },
  'study-arcflash': { run: async (page) => { await loadTemplate(page, 'industrial_plant'); await runStudy(page, '#btn-arcflash', 'arcFlashResults'); await panel(page, 'right'); }, viewport: { width: 1440, height: 860 } },
  'menu-output': { run: async (page) => {
    await loadTemplate(page, 'industrial_plant'); await runStudy(page, '#btn-arcflash', 'arcFlashResults'); await closeModals(page); await closePanel(page);
    await page.click('#menu-export .toolbar-menu-btn'); await page.waitForSelector('#btn-export-aflabels');
  } },
  'study-cable': { run: async (page) => { await loadTemplate(page, 'industrial_plant'); await runStudy(page, '#btn-cable-sizing', 'cableSizingResults'); await panel(page, 'bottom', { openFirst: true }); }, viewport: { width: 1500, height: 1000 } },
  'study-cable-canvas': { run: async (page) => { await loadTemplate(page, 'industrial_plant'); await runStudy(page, '#btn-cable-sizing', 'cableSizingResults'); await closeModals(page); await closePanel(page); }, viewport: { width: 1500, height: 1100 } },
  'study-motor': { run: async (page) => { await loadTemplate(page, 'industrial_plant'); await runStudy(page, '#btn-motor-starting', 'motorStartingResults'); await markModal(page); } },
  'study-motor-canvas': { run: async (page) => { await loadTemplate(page, 'industrial_plant'); await runStudy(page, '#btn-motor-starting', 'motorStartingResults'); await closeModals(page); }, viewport: { width: 1500, height: 1100 } },
  'study-duty': { run: async (page) => { await loadTemplate(page, 'industrial_plant'); await runStudy(page, '#btn-duty-check', 'dutyCheckResults'); await panel(page, 'bottom', { openFirst: 'devices', height: 380 }); }, viewport: { width: 1500, height: 1000 } },
  'rp-right': { run: async (page) => {
    await loadTemplate(page, 'industrial_plant');
    await runStudy(page, '#btn-run-fault', 'faultResults');
    await runStudy(page, '#btn-cable-sizing', 'cableSizingResults');
    await runStudy(page, '#btn-arcflash', 'arcFlashResults');
    await panel(page, 'right');
  }, viewport: { width: 1440, height: 860 } },
  'rp-bottom': { run: async (page) => {
    await loadTemplate(page, 'industrial_plant');
    await runStudy(page, '#btn-arcflash', 'arcFlashResults');
    await runStudy(page, '#btn-cable-sizing', 'cableSizingResults');
    await panel(page, 'bottom', { attention: true, openFirst: true, height: 340 });
  }, viewport: { width: 1440, height: 900 } },
  'study-grounding': { run: async (page) => { await loadTemplate(page, 'ver_grounding'); await runStudy(page, '#btn-grounding', 'groundingResults'); await markModal(page, { openFirst: true }); } },
});

// ── The remaining studies ─────────────────────────────────────────────────
// A plant with a VFD (harmonic source) and a battery on the MCC bus.
async function plantNetwork(page) {
  await loadTemplate(page, 'industrial_plant');
  await page.evaluate(() => {
    const bus = [...AppState.components.values()].find(c => c.type === 'bus' && /MCC/.test(c.props.name));
    const vfd = Canvas.placeComponent('vfd', 700, 520);
    Object.assign(vfd.props, { rated_kw: 110, voltage_kv: 0.4, name: 'VFD P1' });
    const batt = Canvas.placeComponent('battery', 760, 560);
    Object.assign(batt.props, { name: 'BESS', voltage_kv: 0.4 });
    AppState.addWire(vfd.id, 'in', bus.id, 'at_-20', true);
    AppState.addWire(batt.id, 'out', bus.id, 'at_40', true);
    // A compressor that starts repeatedly, so the flicker screening has something to judge.
    for (const c of AppState.components.values()) if (c.type === 'motor_induction' && /Compressor/.test(c.props.name)) c.props.flicker_starts_per_hour = 12;
    AppState.clearSelection(); Canvas.render();
  });
  await page.waitForTimeout(400);
}
// A small control circuit: supply, MCB, start button, coil, and a lamp via the coil's contact.
async function controlCircuit(page) {
  await page.evaluate(() => {
    const P = (t, x, y, props) => { const c = Canvas.placeComponent(t, x, y); Object.assign(c.props, props || {}); return c; };
    const sup = P('ctl_supply', 500, 150), q1 = P('ctl_breaker', 400, 250), s1 = P('ctl_pb_no', 400, 340, { name: 'S1' });
    const k1 = P('ctl_coil', 400, 430, { name: 'K1', tag: 'K1' });
    const c1 = P('ctl_contact_no', 600, 340, { name: 'K1.1', tag: 'K1' }), h1 = P('ctl_lamp', 600, 430, { name: 'H1' });
    const w = (a, ap, b, bp) => AppState.addWire(a.id, ap, b.id, bp, true);
    w(sup, 'l', q1, 'top'); w(q1, 'bottom', s1, 'top'); w(s1, 'bottom', k1, 'top'); w(k1, 'bottom', sup, 'n');
    w(q1, 'bottom', c1, 'top'); w(c1, 'bottom', h1, 'top'); w(h1, 'bottom', sup, 'n');
    AppState.clearSelection(); Canvas.render(); Canvas.fitToView && Canvas.fitToView();
  });
  await page.waitForTimeout(500);
}
async function selectNamed(page, names) {
  await page.evaluate((names) => {
    AppState.clearSelection();
    for (const n of names) { const c = [...AppState.components.values()].find(x => x.props && x.props.name === n); AppState.selectedIds.add(c.id); }
    Canvas.render();
  }, names);
}
async function waitModal(page, timeout = 15000) {
  await page.waitForFunction(() => [...document.querySelectorAll('.modal')].some(m => getComputedStyle(m).display !== 'none' && m.getBoundingClientRect().width > 0)
    || (typeof ResultsPanel !== 'undefined' && ResultsPanel.isOpen()), null, { timeout }).catch(() => {});
  await page.waitForTimeout(800);
}
// study(spec): { tpl | seed, pre, btn, run } → { config, results } setups.
function study(spec) {
  const open = async (page) => {
    if (spec.seed === 'plant') await plantNetwork(page); else await loadTemplate(page, spec.tpl);
    if (spec.pre) await spec.pre(page);
    await page.click('#menu-analyse .toolbar-menu-btn'); await page.click(spec.btn);
    await waitModal(page);
    for (let i = 0; i < 3; i++) { const pv = page.locator('#validation-proceed'); if (await pv.isVisible().catch(() => false)) { await pv.click(); await page.waitForTimeout(600); } }
  };
  return {
    config: { run: async (page) => { await open(page); await markModal(page); }, viewport: spec.viewport },
    results: { run: async (page) => {
      await open(page);
      if (spec.run) { await page.click(spec.run); await page.waitForTimeout(2500); await waitModal(page); }
      await markModal(page);
    }, viewport: spec.viewport },
  };
}
const SPECS = {
  'ts': { tpl: 'industrial_plant', btn: '#btn-timeseries', run: '#btn-tsl-run' },
  'lfs': { tpl: 'industrial_plant', btn: '#btn-lf-study' },
  'opf': { tpl: 'industrial_plant', btn: '#btn-opf', run: '#btn-opf-run' },
  'dclf': { tpl: 'ver_dc_lf', btn: '#btn-dc-loadflow' },
  'ansi': { tpl: 'industrial_plant', btn: '#btn-fault-ansi' },
  'openc': { tpl: 'ver_unbalanced_lf', btn: '#btn-open-conductor', pre: p => selectNamed(p, ['Ln']) },
  'twoopen': { tpl: 'ver_unbalanced_lf', btn: '#btn-two-conductor-open', pre: p => selectNamed(p, ['Ln']) },
  'simul': { tpl: 'ver_unbalanced_lf', btn: '#btn-simultaneous-fault', pre: p => selectNamed(p, ['Ln', 'Src']) },
  'dcsc': { tpl: 'ver_dc_sc', btn: '#btn-dc-shortcircuit' },
  'dynmot': { tpl: 'industrial_plant', btn: '#btn-dynamic-motor', run: '#btn-dynmot-run' },
  'trans': { tpl: 'generator_island', btn: '#btn-transient-stability', run: '#btn-stability-run' },
  'vstab': { tpl: 'ver_lf_3bus', btn: '#btn-voltage-stability', run: '#btn-vstab-run' },
  'harm': { seed: 'plant', btn: '#btn-harmonics' },
  'fscan': { seed: 'plant', btn: '#btn-frequency-scan', run: '#btn-fscan-run' },
  'filt': { seed: 'plant', btn: '#btn-filter-sizing', run: '#btn-flt-run' },
  'flk': { seed: 'plant', btn: '#btn-flicker', run: '#btn-flk-run' },
  'cont': { tpl: 'substation_33_11', btn: '#btn-contingency', run: '#btn-contingency-run' },
  'hc': { tpl: 'substation_33_11', btn: '#btn-hosting-capacity', run: '#btn-hc-run' },
  'cpl': { tpl: 'substation_33_11', btn: '#btn-cap-placement', run: '#btn-cpl-run' },
  'rel': { tpl: 'substation_33_11', btn: '#btn-reliability' },
  'bsz': { seed: 'plant', btn: '#btn-battery-sizing', run: '#btn-bsz-run' },
  'backup': { seed: 'plant', btn: '#btn-backup-study' },
  'div': { tpl: 'ver_diversity', btn: '#btn-load-diversity' },
  'race': { tpl: 'industrial_plant', btn: '#btn-raceway' },
  'seq': { tpl: 'industrial_plant', btn: '#btn-sequence-op', run: '#btn-sequence-run', pre: async p => { await runStudy(p, '#btn-run-fault', 'faultResults'); await closeModals(p); } },
  'compl': { tpl: 'industrial_plant', btn: '#btn-compliance', pre: async p => { await runStudy(p, '#btn-run-fault', 'faultResults'); await closeModals(p); await runStudy(p, '#btn-run-loadflow', 'loadFlowResults'); await closeModals(p); } },
  'wenner': { tpl: 'industrial_plant', btn: '#btn-wenner' },
};
for (const [k, spec] of Object.entries(SPECS)) {
  const s = study(spec);
  SETUPS[`x-${k}-config`] = s.config;
  SETUPS[`x-${k}-results`] = s.results;
}
SETUPS['x-unbal'] = { run: async (page) => { await loadTemplate(page, 'ver_unbalanced_lf'); await runStudy(page, '#btn-run-unbalanced-loadflow', 'unbalancedLoadFlowResults'); await closeModals(page); }, viewport: { width: 1500, height: 1000 } };
SETUPS['x-control'] = { run: async (page) => { await controlCircuit(page); await page.click('#menu-analyse .toolbar-menu-btn'); await page.click('#btn-control-sim'); await page.waitForTimeout(1500); } };
SETUPS['x-wenner-results'] = { run: async (page) => {
  await loadTemplate(page, 'industrial_plant');
  await page.click('#menu-analyse .toolbar-menu-btn'); await page.click('#btn-wenner');
  await waitModal(page);
  const rho = ['118', '135', '170', '215', '260'];
  const inputs = page.locator('#wenner-modal input');
  const n = await inputs.count();
  // inputs alternate spacing, resistivity per row
  for (let i = 0; i < Math.min(5, Math.floor(n / 2)); i++) await inputs.nth(i * 2 + 1).fill(rho[i]);
  await page.click('#btn-wenner-run'); await page.waitForTimeout(1500);
  await markModal(page);
} };

