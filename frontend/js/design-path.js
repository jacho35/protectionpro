/* ProtectionPro — Design path: where is this design, and what is the next step? (UI integration spec, phase 1)
 *
 * A thin strip under the app bar on the Plan, Lighting, WiFi and CCTV tabs. Five steps (Site, Spaces, Uses, Services, Studies),
 * each done / needs attention / not started, and one button naming the next action. It only READS the project: it never
 * runs a study and never writes data (the same rule as Overview). Click a step to go where it is fixed.
 *
 *   Site      a floor has its scale set (or a DXF)             Spaces    rooms, outdoor areas or solar roofs exist
 *   Uses      every indoor room has a use (RoomUses)            Services  plan items placed, or a PV array laid out
 *   Studies   every study that has inputs has a current result: lighting (Issues.lightRows), solar (Solar.runInfo + staleReasons);
 *             WiFi and CCTV are live (they recalculate when their tab opens), so they count as run once access points / cameras exist.
 *
 * The strip also carries a Next steps card for the tab you are on: what the shared rooms can be used for next.
 * `build(pm, env)` and `nextSteps(...)` are pure (node test: testing/unit/designpath.test.js); the rest is DOM.
 * Collapsible (localStorage `pp-design-path` = 'off'); not drawn on phones and short screens.
 */
const DesignPath = (() => {
  const WS = ['plan', 'lighting', 'sports', 'wifi', 'cctv'];
  const NAMES = { lighting: 'Lighting', wifi: 'WiFi', cctv: 'CCTV', solar: 'Solar PV' };
  const isRoom = (r) => !!r && (!r.kind || r.kind === 'room');
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

  // The plan's floors as data objects (a plan with no floors list is its own floor), as RoomUses.migrate reads them.
  function floorsOf(pm) {
    const fl = Array.isArray(pm && pm.floors) && pm.floors.length ? pm.floors : [pm];
    return fl.map(f => f && (f.data || f)).filter(Boolean);
  }
  const uniq = (list) => { const seen = new Set(), out = []; for (const x of list) if (x && !seen.has(x)) { seen.add(x); out.push(x); } return out; };

  /**
   * The steps of the design path. env = { vis(ws) → is the study tab on, lightRows() → [{verdict, stale}], solarRun → {stale} | null }.
   * → { steps: [{ id, label, state: 'done'|'warn'|'todo'|'now', detail, count }], next: { id, label } | null, studies: [...] }
   */
  function build(pm, env) {
    env = env || {};
    const vis = env.vis || (() => true);
    const floors = floorsOf(pm || {});
    const rooms = uniq(floors.flatMap(f => f.rooms || []));
    const elements = uniq(floors.flatMap(f => f.elements || []));
    const solar = (pm && pm.settings && pm.settings.solar) || {};
    const roofs = (solar.roofs || []).filter(r => r && r.use !== false);
    const arrays = roofs.filter(r => r.array);
    const indoor = rooms.filter(isRoom);
    const noUse = indoor.filter(r => !r.use);
    // which floors those rooms are on (the plan and the Room schedule show one floor at a time)
    const flList = Array.isArray(pm && pm.floors) && pm.floors.length > 1 ? pm.floors : [];
    const activeId = pm && pm.activeFloorId;
    const noUseFloors = flList.filter(f => f && ((f.id === activeId && Array.isArray(pm.rooms) ? pm.rooms : (f.data && f.data.rooms)) || []).some(r => isRoom(r) && !r.use))
      .map(f => ({ id: f.id, name: f.name || 'Floor' }));
    const onFloors = noUseFloors.length ? ` (${noUseFloors.map(f => f.name).join(', ')})` : '';

    const hasScale = floors.some(f => f.scale && +f.scale.factor > 0) || floors.some(f => (f.dxfs || []).length > 0);
    const hasContent = rooms.length > 0 || elements.length > 0 || roofs.length > 0;
    const spaces = rooms.length + roofs.length;
    const aps = elements.filter(e => e.type === 'bd_wap').length;
    const cams = elements.filter(e => e.type === 'bd_cctv' || e.type === 'cam').length;
    const services = elements.length + arrays.length;

    // Studies that have inputs, and whether each result is current.
    const studies = [];
    const lrows = (env.lightRows ? env.lightRows() : []) || [];
    if (vis('lighting') && lrows.length) {
      const run = lrows.filter(r => r.verdict === 'Pass' || r.verdict === 'Fail');
      studies.push({ id: 'lighting', ws: 'lighting', name: NAMES.lighting, n: lrows.length, run: run.length, stale: run.some(r => r.stale), live: false });
    }
    if (vis('wifi') && aps) studies.push({ id: 'wifi', ws: 'wifi', name: NAMES.wifi, n: aps, run: aps, stale: false, live: true });
    if (vis('cctv') && cams) studies.push({ id: 'cctv', ws: 'cctv', name: NAMES.cctv, n: cams, run: cams, stale: false, live: true });
    if (arrays.length) {
      const sr = env.solarRun || null;
      studies.push({ id: 'solar', ws: 'plan', name: NAMES.solar, n: arrays.length, run: sr ? arrays.length : 0, stale: !!(sr && sr.stale), live: false });
    }
    const notRun = studies.filter(s => s.run === 0 && !s.live);
    const stale = studies.filter(s => s.stale);

    const steps = [];
    steps.push({ id: 'site', label: 'Site', state: hasScale ? 'done' : 'todo',
      detail: hasScale ? 'Scale set' : hasContent ? 'Set the plan scale' : 'Add a drawing or set the scale' });
    steps.push({ id: 'spaces', label: 'Spaces', state: spaces ? 'done' : 'todo', count: spaces,
      detail: spaces ? plural(rooms.length, 'room') + ' / areas' + (roofs.length ? ', ' + plural(roofs.length, 'roof') : '') : 'Draw rooms, areas or roofs' });
    steps.push({ id: 'uses', label: 'Uses', state: !indoor.length ? (spaces ? 'done' : 'todo') : noUse.length ? 'warn' : 'done', count: noUse.length,
      detail: !indoor.length ? 'No indoor rooms to set' : noUse.length ? plural(noUse.length, 'room') + ' without a use' + onFloors : 'Every room has a use' });
    steps.push({ id: 'services', label: 'Services', state: services ? 'done' : 'todo', count: services,
      detail: services ? plural(elements.length, 'plan item') + (arrays.length ? ', ' + plural(arrays.length, 'PV array') : '') : 'Place devices, fittings or arrays' });
    let sState = 'todo', sDetail = 'Nothing to run yet';
    if (studies.length) {
      const done = studies.filter(s => s.live || (s.run > 0 && !s.stale)).length;
      sState = stale.length || notRun.length ? 'warn' : 'done';
      if (done === 0 && !stale.length) sState = 'todo';
      sDetail = `${done} of ${studies.length} current` + (stale.length ? ', ' + stale.map(s => s.name).join(', ') + ' out of date' : '') + (notRun.length ? ', not run: ' + notRun.map(s => s.name).join(', ') : '');
    }
    steps.push({ id: 'studies', label: 'Studies', state: sState, count: notRun.length + stale.length, detail: sDetail });

    // The next action: the first step that is not done (a step with nothing to act on, like Studies with no inputs, is skipped
    // only when an earlier step is not done anyway).
    const first = steps.find(s => s.state !== 'done');
    let next = null;
    if (first) {
      const t = { site: 'Set the plan scale', spaces: 'Draw rooms, areas or roofs', services: 'Place devices or arrays' }[first.id];
      if (first.id === 'uses') next = { id: 'uses', label: indoor.length ? `Set the use of ${plural(noUse.length || indoor.length, 'room')}${onFloors}` : 'Draw the rooms first' };
      else if (first.id === 'studies') { const s = stale[0] || notRun[0]; next = s ? { id: 'studies', label: (s.stale ? 'Rerun ' : 'Run ') + s.name, ws: s.ws } : null; }
      else next = { id: first.id, label: t };
      if (next && first.state === 'todo') first.state = 'now';
    }
    return { steps, next, studies, noUseFloors, counts: { rooms: rooms.length, indoor: indoor.length, noUse: noUse.length, aps, cams, roofs: roofs.length, arrays: arrays.length, elements: elements.length } };
  }

  // The Next steps card for the tab you are on: what the same rooms and walls can be used for next. Only tabs that are on.
  const FLOW = {
    lighting: [['wifi', 'Check WiFi coverage on the same rooms', 'Uses the rooms, walls and uses already drawn'], ['cctv', 'Check CCTV coverage on the same rooms', 'Uses the same rooms and walls'], ['quantities', 'Add the fittings to the Quantities bill', 'Takes the placed fittings']],
    wifi: [['cctv', 'Check CCTV coverage on the same rooms', 'Uses the same rooms and walls'], ['lighting', 'Light the same rooms', 'Uses the shared room use and height'], ['quantities', 'Add the access points to the Quantities bill', 'Takes the placed devices']],
    cctv: [['wifi', 'Check WiFi coverage on the same rooms', 'Uses the same rooms and walls'], ['lighting', 'Light the same rooms', 'Scene light for the cameras comes from it'], ['quantities', 'Add the cameras to the Quantities bill', 'Takes the placed devices']],
    plan: [['sld', 'See the array on the single line', 'The PV array, its breaker and step-up transformer'], ['quantities', 'Add the array to the Quantities bill', 'Piles, cable, modules']],
  };
  function nextSteps(ws, model, vis) {
    vis = vis || (() => true);
    const key = ws === 'sports' ? 'lighting' : ws;
    const c = model.counts;
    let head = null;
    if (key === 'lighting') { const s = model.studies.find(x => x.id === 'lighting'); if (s) head = s.run ? `${plural(s.run, 'room or area')} calculated of ${s.n}` + (s.stale ? ' (some out of date)' : '') : `${plural(s.n, 'room or area')} ready to calculate`; }
    else if (key === 'wifi') head = c.aps ? `${plural(c.aps, 'access point')} placed` : null;
    else if (key === 'cctv') head = c.cams ? `${plural(c.cams, 'camera')} placed` : null;
    else if (key === 'plan') { const s = model.studies.find(x => x.id === 'solar'); head = s ? (s.run ? `${plural(s.n, 'PV array')} sized` + (s.stale ? ' (out of date)' : '') : `${plural(s.n, 'PV array')} laid out, not sized`) : null; }
    if (!head) return null;
    return { head, items: (FLOW[key] || []).filter(([ws2]) => vis(ws2)).map(([ws2, label, note]) => ({ ws: ws2, label, note })) };
  }

  // ── DOM ──
  let active = null, timer = null, lastSig = '', open = false;
  const LS = 'pp-design-path';
  const on = () => { try { return localStorage.getItem(LS) !== 'off'; } catch (_) { return true; } };
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const wide = () => window.innerWidth >= 900 && window.innerHeight >= 520;
  const env = () => ({
    vis: (ws) => typeof Workspaces === 'undefined' || Workspaces.isVisible(ws),
    lightRows: () => (typeof Issues !== 'undefined' && Issues.lightRows ? Issues.lightRows().filter(r => r.kind !== 'obtrusive') : []),
    solarRun: (() => { try { if (typeof Solar === 'undefined' || !Solar.runInfo || !Solar.runInfo()) return null; const sr = Solar.staleReasons ? Solar.staleReasons() : null; return { stale: !!(sr && sr.length) }; } catch (_) { return null; } })(),
  });
  const model = () => build(AppState.planMarkup, env());

  function mount() {
    let el = document.getElementById('design-path');
    if (el) return el;
    el = document.createElement('div'); el.id = 'design-path'; el.setAttribute('role', 'navigation'); el.setAttribute('aria-label', 'Design path'); el.hidden = true;
    el.addEventListener('click', onClick);
    document.body.appendChild(el);
    return el;
  }
  const PANES = { plan: 'plan-workspace', lighting: 'lighting-workspace', sports: 'lighting-workspace', wifi: 'wifi-workspace', cctv: 'cctv-workspace' };
  // Height the strip takes under the app bar (0 when it is not shown). plan.js adds it to the toolbar height for the pane's top.
  function offset() { const el = document.getElementById('design-path'); return el && !el.hidden && document.body.classList.contains('dp-on') ? el.offsetHeight : 0; }
  function place(name) {
    const pane = document.getElementById(PANES[name]), tb = document.getElementById('toolbar');
    if (pane && tb) pane.style.top = (tb.offsetHeight + offset()) + 'px';
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('resize'));   // the plan canvas refits to its new height
  }
  function setVisible(show) {
    const el = mount(); el.hidden = !show;
    document.body.classList.toggle('dp-on', show);
    document.body.classList.toggle('dp-collapsed', show && !on());
    if (show && active) place(active);
  }
  function render(force) {
    if (!active) return;
    const el = mount();
    if (!on()) { const sig = 'collapsed'; if (!force && sig === lastSig) return; lastSig = sig; el.innerHTML = `<button type="button" class="dp-toggle" data-dp="toggle" title="Show the design path">Design path ▸</button>`; return; }
    const m = model(), ns = nextSteps(active, m, env().vis);
    const sig = JSON.stringify([m.steps.map(s => [s.state, s.detail]), m.next, ns && ns.head, open]);
    if (!force && sig === lastSig) return;
    lastSig = sig;
    const pill = (s) => `<button type="button" class="dp-step dp-${s.state}" data-dp="step" data-id="${s.id}" title="${esc(s.detail)}"><span class="dp-mark" aria-hidden="true">${{ done: '✓', warn: '!', now: '›', todo: '' }[s.state]}</span><span class="dp-lab">${esc(s.label)}</span><span class="dp-det">${esc(s.detail)}</span></button>`;
    el.innerHTML = `<span class="dp-title">Design path</span>${m.steps.map(pill).join('<span class="dp-sep" aria-hidden="true"></span>')}`
      + `<span class="dp-fill"></span>`
      + (ns ? `<span class="dp-wrap"><button type="button" class="dp-next-btn" data-dp="cardtoggle" aria-expanded="${open}">Next steps ▾</button>${open ? `<div class="dp-card" role="dialog" aria-label="Next steps"><div class="dp-card-h">${esc(ns.head)}</div>${ns.items.map(i => `<button type="button" class="dp-card-i" data-dp="go" data-ws="${esc(i.ws)}"><span>› ${esc(i.label)}</span><small>${esc(i.note)}</small></button>`).join('') || '<div class="dp-card-n">No other tab is on for this project.</div>'}</div>` : ''}</span>` : '')
      + (m.next ? `<button type="button" class="dp-act" data-dp="act" title="Next: ${esc(m.next.label)}">Next: ${esc(m.next.label)} ›</button>` : m.steps.every(s => s.state === 'done') ? `<span class="dp-allset">All steps ready</span>` : '')
      + `<button type="button" class="dp-toggle" data-dp="toggle" title="Hide the design path" aria-label="Hide the design path">▴</button>`;
  }
  function go(ws) { if (ws && typeof window.switchWorkspace === 'function') window.switchWorkspace(ws); }
  function doStep(id, nextWs) {
    if (id === 'uses') {
      // the schedule lists one floor: go to a floor with a room still missing its use, unless this one has one
      const fl = model().noUseFloors || [], pm = AppState.planMarkup;
      if (fl.length && !fl.some(f => f.id === pm.activeFloorId) && typeof PlanMarkup !== 'undefined' && PlanMarkup.setActiveFloor) {
        PlanMarkup.setActiveFloor(fl[0].id);
        if (typeof PlanMarkup.refreshFloorBar === 'function') PlanMarkup.refreshFloorBar();
      }
      if (typeof RoomSchedule !== 'undefined') RoomSchedule.open();
      return;
    }
    if (id === 'studies') { go(nextWs || 'plan'); return; }
    if (id === 'services') { go(active === 'wifi' || active === 'cctv' ? active : 'plan'); return; }
    const empty = model().counts; const blank = !(empty.rooms || empty.elements || empty.roofs);
    if ((id === 'site' || id === 'spaces') && blank && typeof SiteWizard !== 'undefined') { go('plan'); setTimeout(() => SiteWizard.open(), 80); return; }   // nothing drawn yet: the wizard
    go('plan');                                                      // site, spaces
  }
  function onClick(e) {
    const b = e.target.closest('[data-dp]'); if (!b) return;
    const k = b.dataset.dp;
    if (k === 'toggle') { try { localStorage.setItem(LS, on() ? 'off' : 'on'); } catch (_) { /* private mode */ } setVisible(true); lastSig = ''; render(true); return; }
    if (k === 'cardtoggle') { open = !open; render(true); return; }
    if (k === 'go') { open = false; render(true); go(b.dataset.ws); return; }
    if (k === 'step') { const m = model(); const s = m.steps.find(x => x.id === b.dataset.id); doStep(s && s.id, m.next && m.next.ws); return; }
    if (k === 'act') { const m = model(); if (m.next) doStep(m.next.id, m.next.ws); }
  }
  function onSwitch(name) {
    active = WS.includes(name) && wide() ? name : null;
    open = false; lastSig = '';
    if (!active) { clearInterval(timer); timer = null; setVisible(false); return; }
    setVisible(true); render(true);
    if (!timer) timer = setInterval(() => { try { render(false); } catch (_) { /* the project is mid-load */ } }, 1500);
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('click', (e) => { if (open && !e.composedPath().some(n => n && n.id === 'design-path')) {   // composedPath: the clicked button may be re-rendered away already
      open = false; if (active) render(true); } });
    window.addEventListener('resize', () => { if (active && !wide()) onSwitch(null); });
  }
  return { WS, build, nextSteps, onSwitch, render, offset };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = DesignPath;
