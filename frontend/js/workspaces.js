/* ProtectionPro — project type & workspace visibility.
 *
 * A project is a Reticulation, Site and buildings, or Network/plant project,
 * and that decides which workspace tabs it shows, in workflow order:
 *
 *   Reticulation        1 Site plan › 2 Demand › 3 Street lighting › 4 Single-line
 *   Site and buildings  1 Floor plans › 2 Spaces › 3 Single-line › 4 Schedules › 5 Lighting
 *                       › 6 Sports fields › 7 Road lighting › 8 WiFi › 9 CCTV › 10 Quantities
 *   Network             Single-line · TCC · Interlocking
 *
 * Site and buildings is also the lighting-design project: its studies are
 * switches (`SWITCHABLE`). Most are on until unticked (`AppState.hiddenWorkspaces`);
 * Sports fields and Road lighting are off until ticked (`OPT_IN`, kept in
 * `AppState.extraWorkspaces`). The Lighting tab covers rooms, areas, fences
 * and escape routes, and sports fields too while the Sports fields tab is off
 * (LightingWS.scope 'all' / 'rooms' / 'sports'); Road lighting is the Street
 * lighting workspace, its Circuits view only with `AppState.roadCircuits` or
 * circuit data (`roadCircuitsOn`).
 *
 * There was a separate Lighting type (rooms / roads / sports picked in
 * `lightingKinds`, its own Overview): `migrateLighting` turns such a project
 * into Site and buildings with the same tabs when it loads (state.js).
 *
 * Extra workspaces can be switched on per project (Project type & workspaces
 * dialog), and a workspace that holds data is NEVER hidden — so a project can
 * never lose sight of its own content.
 *
 * `AppState.projectType` is only stored once the user picks a type (New
 * project, or the dialog). A legacy project without one has its type INFERRED
 * live from its content, so opening an old file changes nothing in it.
 *
 * Workspace keys are the ones switchWorkspace() already uses:
 *   'plan' | 'retic' (shown as "Demand") | 'streetlight' | 'sld' | 'schedules' | 'interlock'
 *   | 'overview' (overview.js) | 'lighting' | 'sports' | 'spaces' | 'wifi' | 'cctv' | 'quantities'
 */

const Workspaces = {
  TYPES: {
    retic: {
      label: 'Reticulation',
      desc: 'A township or site LV network: minisubs, kiosks and erven, sized by ADMD (NRS 034-1).',
      core: ['overview', 'plan', 'retic', 'streetlight', 'cctv', 'sld', 'quantities'],
      planDomain: 'retic',
    },
    building: {
      label: 'Site and buildings',
      desc: 'One project for the whole site, or lighting design on its own: floors, rooms, outdoor areas, sports fields, roads, boards and circuits, with the studies you switch on.',
      core: ['overview', 'plan', 'spaces', 'sld', 'schedules', 'lighting', 'sports', 'streetlight', 'solar', 'wifi', 'cctv', 'quantities'],
      planDomain: 'building',
    },
    network: {
      label: 'Network / plant',
      desc: 'Substations, industrial and utility networks: single-line studies and breaker interlocking.',
      core: ['overview', 'sld', 'interlock'],
      planDomain: null,
    },
  },
  // The studies of a Site and buildings project, as switches (the rest — Overview, Floor plans — are its spine).
  // On until unticked (AppState.hiddenWorkspaces), except OPT_IN ones: off until ticked (AppState.extraWorkspaces).
  // A tab that holds data stays visible either way.
  SWITCHABLE: { building: ['spaces', 'sld', 'schedules', 'lighting', 'sports', 'streetlight', 'solar', 'wifi', 'cctv', 'quantities'] },
  OPT_IN: { building: ['sports', 'streetlight', 'solar'] },
  switchable(type) { return this.SWITCHABLE[type] || []; },
  optIn(type) { return this.OPT_IN[type] || []; },
  hiddenList() { return Array.isArray(AppState.hiddenWorkspaces) ? AppState.hiddenWorkspaces : []; },
  extrasList() { return Array.isArray(AppState.extraWorkspaces) ? AppState.extraWorkspaces : []; },
  // Is a study of `type` switched on, given the hidden and extra lists?
  studyOn(type, ws, hidden = this.hiddenList(), extras = this.extrasList()) {
    if (!this.switchable(type).includes(ws)) return true;
    return this.optIn(type).includes(ws) ? extras.includes(ws) && !hidden.includes(ws) : !hidden.includes(ws);
  },
  // The ticked studies → { hidden, extras } (the unticked opt-out ones, the ticked opt-in ones).
  splitStudies(type, ticked) {
    const sw = this.switchable(type), opt = this.optIn(type);
    return { hidden: sw.filter(ws => !opt.includes(ws) && !ticked.includes(ws)), extras: opt.filter(ws => ticked.includes(ws)) };
  },
  // Canonical order for workspaces outside a type's core set.
  ORDER: ['overview', 'plan', 'spaces', 'retic', 'streetlight', 'sld', 'tcc', 'schedules', 'lighting', 'sports', 'solar', 'wifi', 'cctv', 'interlock', 'quantities'],
  TAB_IDS: {
    sld: 'btn-workspace-sld', tcc: 'btn-workspace-tcc', retic: 'btn-workspace-retic', streetlight: 'btn-workspace-streetlight', plan: 'btn-workspace-plan',
    interlock: 'btn-workspace-interlock', schedules: 'btn-workspace-schedules', quantities: 'btn-workspace-quantities', lighting: 'btn-workspace-lighting', wifi: 'btn-workspace-wifi', cctv: 'btn-workspace-cctv',
    sports: 'btn-workspace-sports', overview: 'btn-workspace-overview', spaces: 'btn-workspace-spaces', solar: 'btn-workspace-solar',
  },
  DESCS: {
    plan: 'Site or floor plans with devices, routes and circuits',
    retic: 'Reticulation: kiosks, erven and ADMD demand',
    streetlight: 'Road cross-sections and the road plan (SANS 10098 / EN 13201); with circuits, volt drop per pole, earth loop and phase balance',
    sld: 'The electrical model and every study',
    tcc: 'Time-current curves: the one-line, the TCC sheet, device settings and the coordination checks',
    schedules: 'Distribution-board circuit schedules and checks',
    interlock: 'Breaker interlocking logic, simulated against the single-line',
    quantities: 'Bill of quantities, cable schedules and the rate library',
    wifi: 'WiFi coverage heatmap, capacity, channels, cabling and PoE',
    cctv: 'CCTV coverage (DORI), blind spots, storage, cabling and PoE',
    lighting: 'Rooms, outdoor areas, fences and escape routes: lux, glare, energy and emergency lighting',
    overview: 'Is the project OK? Every workspace with its results and verdict, Calculate all and the issues',
    spaces: 'Every room, outdoor area, fence and roof on every floor: set the use and ceiling once, and see each study\'s target',
    sports: 'Sports fields: masts, aimed floods, stands and TV (Eh, U₂, GR)',
    solar: 'Solar PV: roofs and ground arrays, panels and aisles, 3D, yield and the solar report',
  },

  // ── Type ────────────────────────────────────────────────────────────
  // The stored type, else the one the project's content implies.
  type() {
    const t = AppState.projectType;
    return this.TYPES[t] ? t : this.inferType();
  },
  isExplicit() { return !!this.TYPES[AppState.projectType]; },

  // The type's own tabs, every study included.
  coreAll(type) { return this.TYPES[type].core; },
  // The type's own tabs, in order, with only the studies switched on (and any that hold data).
  core(type) {
    const all = this.TYPES[type].core;
    if (!this.switchable(type).length) return all;
    return all.filter(ws => this.studyOn(type, ws) || this.hasData(ws));
  },
  // Roads / sports fields already designed (they keep their tab).
  kindHasData(kind) {
    if (kind === 'roads') {
      const sl = AppState.reticulation && AppState.reticulation.streetLighting;
      return !!(sl && ((sl.roadDesigns && sl.roadDesigns.length) || (sl.roadPlan && sl.roadPlan.roads && sl.roadPlan.roads.length)));
    }
    return typeof LightingWS !== 'undefined' && LightingWS.hasData(kind === 'sports' ? 'sports' : 'rooms');
  },
  // Street-light circuits (the Circuits view of the Road lighting tab; always in Reticulation).
  roadCircuitsOn() {
    if (this.type() === 'retic' || AppState.roadCircuits) return true;
    const sl = AppState.reticulation && AppState.reticulation.streetLighting;
    return !!(sl && sl.circuits && sl.circuits.length);
  },

  inferType() {
    const pm = AppState.planMarkup;
    const planFilled = pm && typeof AppState._planMarkupIsEmpty === 'function' && !AppState._planMarkupIsEmpty();
    const domain = pm && pm.settings && pm.settings.domain;
    const retic = this._reticHasData() || (planFilled && domain === 'retic');
    const building = (planFilled && domain === 'building') || this._schedulesHaveData();
    if (building) return 'building';   // both → building core; retic stays visible via its data
    if (retic) return 'retic';
    return 'network';
  },

  // ── Data presence (a workspace with data is never hidden) ───────────
  _reticHasData() {
    const R = AppState.reticulation;
    return !!(R && Array.isArray(R.kiosks) && R.kiosks.length);
  },
  // Anything on any floor that isn't lighting: boards, devices, cable routes, trenches.
  _planHasElectrical() {
    if (!AppState.planMarkup || typeof PLAN_DEFS === 'undefined') return false;
    for (const fl of AppState.planFloors()) {
      const d = fl.data || {};
      if ((d.routes || []).length || (d.trenches || []).length || (d.crossings || []).length) return true;
      if ((d.elements || []).some(e => { const def = PLAN_DEFS.element(e.type); return !def || def.group !== 'Lighting'; })) return true;
    }
    return false;
  },
  _schedulesHaveData() {
    for (const c of AppState.components.values()) {
      if (c.type === 'distribution_board' && Array.isArray(c.props && c.props.circuits) && c.props.circuits.length) return true;
    }
    return false;
  },
  hasData(ws) {
    switch (ws) {
      case 'sld': return AppState.components.size > 0;
      case 'retic': return this._reticHasData();
      case 'streetlight': { const sl = AppState.reticulation && AppState.reticulation.streetLighting; return !!(sl && ((sl.circuits && sl.circuits.length) || (sl.roadDesigns && sl.roadDesigns.length))); }
      case 'plan': return typeof AppState._planMarkupIsEmpty === 'function' && !AppState._planMarkupIsEmpty();
      case 'interlock': return !!(AppState.interlockLogic && AppState.interlockLogic.nodes && AppState.interlockLogic.nodes.length);
      case 'schedules': return this._schedulesHaveData();
      case 'spaces': return false;                                   // a Building tab only: the other types have their own room and area tabs
      case 'wifi': return typeof WifiWS !== 'undefined' && WifiWS.hasData();
      case 'cctv': return typeof CctvWS !== 'undefined' && CctvWS.hasData();
      // Rooms only: a sports field keeps the Sports fields tab (or, with that tab off, shows in Lighting).
      case 'lighting': return typeof LightingWS !== 'undefined' && LightingWS.hasData('rooms');
      case 'sports': return this.kindHasData('sports');
      // Roofs or ground arrays drawn for Solar keep the Solar PV tab.
      case 'solar': { const pm = AppState.planMarkup, sol = pm && pm.settings && pm.settings.solar; return !!(sol && Array.isArray(sol.roofs) && sol.roofs.length); }
      // A project that already priced something keeps its Quantities tab.
      case 'quantities': { const L = AppState.rateLibrary; return !!(L && ((L.items && Object.keys(L.items).length) || (L.custom && Object.keys(L.custom).length))); }
      default: return false;
    }
  },

  // ── Visible workspaces, in display order ────────────────────────────
  visible() {
    const t = this.type();
    const core = this.core(t);
    const extras = this.extrasList();
    const out = core.slice();
    for (const ws of this.ORDER) {
      // a study of this type switched off stays off (unless it holds data, then core() has it)
      if (ws === 'tcc' || out.includes(ws) || this.coreAll(t).includes(ws)) continue;
      if (extras.includes(ws) || this.hasData(ws)) out.push(ws);
    }
    // The TCC is the single line's protection view: its tab follows the single line's, right after it
    const sldAt = out.indexOf('sld');
    if (sldAt >= 0) out.splice(sldAt + 1, 0, 'tcc');
    return out;
  },
  isVisible(ws) { return this.visible().includes(ws); },

  // Step number of a core workspace in a stepped (retic/building) project.
  step(ws) {
    const t = this.type();
    if (t === 'network') return null;
    const i = this.core(t).indexOf(ws);
    return i >= 0 ? i + 1 : null;
  },

  label(ws) {
    if (ws === 'plan') {
      const d = AppState.planMarkup && AppState.planMarkup.settings && AppState.planMarkup.settings.domain;
      return d === 'building' ? 'Floor plans' : 'Site plan';
    }
    return this._coreLabel(this.type(), ws) || ws;
  },

  // ── Plan domain follows the type ────────────────────────────────────
  // The type sets the Plan workspace's domain when the plan is empty or already
  // in that domain. A plan holding the OTHER domain's content is left alone, and
  // its own selector stays visible (planDomainLocked() is then false).
  _applyPlanDomain() {
    const want = this.TYPES[this.type()].planDomain;
    const pm = AppState.planMarkup;
    if (!want || !pm || !pm.settings) return;
    const empty = typeof AppState._planMarkupIsEmpty === 'function' && AppState._planMarkupIsEmpty();
    if (empty && pm.settings.domain !== want) pm.settings.domain = want;
  },
  planDomainLocked() {
    const want = this.TYPES[this.type()].planDomain;
    const pm = AppState.planMarkup;
    return !!(want && pm && pm.settings && pm.settings.domain === want);
  },

  // ── Tabs ───────────────────────────────────────────────────────────
  // Re-order and show/hide the workspace tabs, label
  // them for the project type, and leave a hidden active workspace for the SLD.
  refresh() {
    this._applyPlanDomain();
    const vis = this.visible();
    const switcher = document.querySelector('#toolbar .workspace-switch');
    let activeHidden = false;
    // Visible tabs first, in display order; hidden ones after, so the
    // `.workspace-tab + .workspace-tab` divider rule stays correct.
    const ordered = vis.concat(this.ORDER.filter(ws => !vis.includes(ws)));
    if (switcher) switcher.querySelectorAll('.ws-group-sep').forEach(x => x.remove());
    let prevGroup = null;
    for (const ws of ordered) {
      const b = document.getElementById(this.TAB_IDS[ws]);
      if (!b) continue;
      const show = vis.includes(ws);
      b.hidden = !show;
      if (!show && b.classList.contains('active')) activeHidden = true;
      b.dataset.ws = ws;
      b.innerHTML = `<span class="ws-dot" aria-hidden="true"></span><span class="ws-lab">${escHtml(this.label(ws))}</span>`;
      // a thin divider where the group changes (Site · Electrical · Studies · Bill)
      if (switcher && show && prevGroup && this.GROUP[ws] !== prevGroup) {
        const sep = document.createElement('span'); sep.className = 'ws-group-sep'; sep.setAttribute('aria-hidden', 'true'); switcher.appendChild(sep);
      }
      if (show) prevGroup = this.GROUP[ws];
      if (switcher) switcher.appendChild(b);
    }
    this.refreshDots();
    const netOv = document.getElementById('btn-network-overview');   // Output › Network overview… (Demand projects)
    if (netOv) netOv.hidden = !vis.includes('retic');
    const chip = document.getElementById('project-type-chip');
    if (chip) {
      const tl = this.TYPES[this.type()].label;
      chip.innerHTML = `<span class="tc-long">${escHtml(tl)}</span><span class="tc-short" aria-hidden="true">${escHtml(tl.charAt(0))}</span>`;   // the initial on a narrow bar
      chip.title = (this.isExplicit() ? 'Project type' : 'Project type (inferred from the content)') +
        ' — click to change the type or add workspaces';
    }
    if (typeof PlanMarkup !== 'undefined' && PlanMarkup._active) {
      if (typeof PlanUI !== 'undefined' && PlanUI.renderPalette) PlanUI.renderPalette();
      if (PlanMarkup.updatePushButton) PlanMarkup.updatePushButton();
      if (PlanMarkup.refreshFloorBar) PlanMarkup.refreshFloorBar();
    }
    if (activeHidden && typeof window.switchWorkspace === 'function') window.switchWorkspace(vis[0] || 'sld');
    this.fit();
  },
  onProjectChanged() { this.refresh(); },
  // Switch a study's tab on (off by default, or unticked): it leaves the hidden list and joins the extras.
  showStudy(ws) {
    if (this.isVisible(ws)) { this.refresh(); return; }   // shown by its data: the bar may not know yet
    AppState.hiddenWorkspaces = this.hiddenList().filter(w => w !== ws);
    if (!this.extrasList().includes(ws)) AppState.extraWorkspaces = this.extrasList().concat([ws]);
    AppState.dirty = true;
    this.refresh();
  },

  // ── The design bar: groups, status dots, More ▾ ─────────────────────
  // The group a tab belongs to; a divider is drawn where it changes.
  GROUP: { overview: 'site', plan: 'site', spaces: 'site', retic: 'site', streetlight: 'studies', sld: 'electrical', tcc: 'electrical',
    schedules: 'electrical', interlock: 'electrical', lighting: 'studies', sports: 'studies', solar: 'studies', wifi: 'studies', cctv: 'studies', quantities: 'bill' },
  GROUP_NAMES: { site: 'Site', electrical: 'Electrical', studies: 'Studies', bill: 'Bill' },
  STATUS_TEXT: { done: 'Done and up to date', warn: 'Needs attention', todo: 'Not started' },
  // done / warn / todo for a tab: warn when the Issues list has anything for it (or, for the rooms, a room without a use);
  // done when the tab holds work; todo otherwise. `env` = { issues: [...], noUse: n, indoor: n } (node-testable).
  tabStatus(ws, env) {
    const issues = env.issues || [];
    const vis = (w) => (env.vis ? env.vis(w) : true);
    const has = (w) => (env.hasData ? env.hasData(w) : false);
    if (ws === 'overview') return issues.length ? 'warn' : (this.ORDER.some(w => w !== 'overview' && has(w)) ? 'done' : 'todo');
    const mine = (i) => i.ws === ws || (ws === 'lighting' && i.ws === 'sports' && !vis('sports')) || (ws === 'sld' && i.ws === 'tcc' && !vis('tcc'));
    if (issues.some(mine)) return 'warn';
    const roomsTab = vis('spaces') ? 'spaces' : 'plan';
    if (ws === roomsTab && env.noUse > 0) return 'warn';
    if (ws === 'spaces') return env.indoor > 0 ? 'done' : 'todo';
    if (ws === 'tcc') return has('sld') ? 'done' : 'todo';
    return has(ws) ? 'done' : 'todo';
  },
  _statusEnv() {
    let issues = [];
    try { issues = typeof Issues !== 'undefined' && Issues.list ? Issues.list() : []; } catch (_) { /* mid-load */ }
    let noUse = 0, indoor = 0;
    try { if (typeof DesignPath !== 'undefined' && AppState.planMarkup) { const c = DesignPath.build(AppState.planMarkup, {}).counts; noUse = c.noUse; indoor = c.indoor; } } catch (_) { /* no plan */ }
    return { issues, noUse, indoor, vis: (w) => this.isVisible(w), hasData: (w) => { try { return this.hasData(w); } catch (_) { return false; } } };
  },
  // The dots and tooltips on the tabs (and in More ▾). Cheap: called after Issues change and by the design path's timer.
  refreshDots() {
    const env = this._statusEnv();
    for (const ws of this.visible()) {
      const b = document.getElementById(this.TAB_IDS[ws]);
      if (!b) continue;
      const st = this.tabStatus(ws, env), dot = b.querySelector('.ws-dot');
      if (dot) dot.className = 'ws-dot ' + st;
      b.dataset.status = st;
      b.title = `${this.label(ws)} (${this.GROUP_NAMES[this.GROUP[ws]] || ''}): ${this.DESCS[ws] || ''}. ${this.STATUS_TEXT[st]}.`;
    }
    this._renderMore();
  },
  // Fit the tabs to the design bar: compact the Next button and the type chip first, then move tabs from the end
  // into More ▾. The tab you are on always stays on the bar.
  fit() {
    const bar = document.getElementById('design-bar'), sw = bar && bar.querySelector('.workspace-switch');
    if (!bar || !sw || !bar.offsetParent) return;
    const tabs = [...sw.querySelectorAll('.workspace-tab')].filter(b => !b.hidden);
    tabs.forEach(b => b.classList.remove('ws-over'));
    bar.classList.remove('db-compact');
    const more = document.getElementById('menu-ws-more');
    if (more) more.hidden = true;
    const over = () => bar.scrollWidth > bar.clientWidth + 1;
    if (over()) bar.classList.add('db-compact');
    if (over() && more) {
      more.hidden = false;
      for (let i = tabs.length - 1; i >= 0 && over(); i--) {
        if (tabs[i].classList.contains('active')) continue;
        tabs[i].classList.add('ws-over');
      }
    }
    // a divider with nothing after it on the bar goes too
    for (const sep of sw.querySelectorAll('.ws-group-sep')) {
      let n = sep.nextElementSibling; while (n && n.classList.contains('ws-over')) n = n.nextElementSibling;
      sep.classList.toggle('ws-over', !n || !n.classList.contains('workspace-tab'));
    }
    this._renderMore();
  },
  _renderMore() {
    const more = document.getElementById('menu-ws-more');
    if (!more) return;
    const over = [...document.querySelectorAll('#design-bar .workspace-tab.ws-over')].filter(b => !b.hidden);
    more.hidden = !over.length;
    const n = more.querySelector('.ws-more-n'); if (n) n.textContent = over.length || '';
    const panel = more.querySelector('.ws-more-panel');
    if (panel) panel.innerHTML = over.map(b => `<button type="button" class="dropdown-item" data-ws-more="${escHtml(b.id)}" title="${escHtml(b.title)}"><span class="ws-dot ${escHtml(b.dataset.status || 'todo')}" aria-hidden="true"></span>${escHtml(b.querySelector('.ws-lab') ? b.querySelector('.ws-lab').textContent : b.textContent)}</button>`).join('');
  },
  _bindBar() {
    const more = document.getElementById('menu-ws-more');
    const morePanel = more && more.querySelector('.ws-more-panel');   // the panel: app.js stops clicks there from reaching the menu
    if (morePanel) morePanel.addEventListener('click', (e) => { const it = e.target.closest('[data-ws-more]'); if (!it) return; const b = document.getElementById(it.dataset.wsMore); if (b) b.click(); });
    const bar = document.getElementById('design-bar');
    let raf = 0;
    const again = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => this.fit()); };
    if (bar && typeof ResizeObserver !== 'undefined') new ResizeObserver(again).observe(bar);
    window.addEventListener('resize', again);
    // a tab switched to from More ▾ must come onto the bar
    const sw = bar && bar.querySelector('.workspace-switch');
    if (sw && typeof MutationObserver !== 'undefined') new MutationObserver((m) => { if (m.some(r => r.attributeName === 'class' && r.target.classList.contains('active') && r.target.classList.contains('ws-over'))) again(); })
      .observe(sw, { subtree: true, attributes: true, attributeFilter: ['class'] });
  },

  // `lighting` ({kinds, circuits}) applies to a Lighting project.
  // `extras`: workspaces outside the type, plus its opt-in studies that are on; `hidden`: its studies switched off.
  setType(type, extras, hidden) {
    if (!this.TYPES[type]) return;
    AppState.projectType = type;
    AppState.hiddenWorkspaces = (hidden || []).filter(ws => this.switchable(type).includes(ws) && !this.optIn(type).includes(ws));
    AppState.extraWorkspaces = (extras || []).filter(ws => this.ORDER.includes(ws)
      && (!this.coreAll(type).includes(ws) || this.optIn(type).includes(ws)));
    AppState.dirty = true;
    this.refresh();
  },

  // A project saved as the old Lighting type → Site and buildings with the same tabs (pure: the saved
  // fields in, the new ones out). Its designs become studies: rooms → Lighting, sports → Sports fields,
  // roads → Road lighting; the rest are off unless it had added them (Electrical plan, schedules, single
  // line, quantities). Tabs holding data stay visible whatever the switches say.
  migrateLighting(d) {
    const valid = ['rooms', 'roads', 'sports'];
    const k = Array.isArray(d && d.lightingKinds) ? d.lightingKinds.filter(x => valid.includes(x)) : [];
    const kinds = k.length ? k : valid;
    const had = Array.isArray(d && d.extraWorkspaces) ? d.extraWorkspaces.filter(w => typeof w === 'string') : [];
    const hidden = ['spaces', 'sld', 'schedules', 'wifi', 'cctv', 'quantities'].filter(ws => !had.includes(ws));
    if (!kinds.includes('rooms')) hidden.push('lighting');
    const extras = had.filter(ws => ws !== 'plan' && !hidden.includes(ws) && ws !== 'lightov');
    if (kinds.includes('sports') && !extras.includes('sports')) extras.push('sports');
    if (kinds.includes('roads') && !extras.includes('streetlight')) extras.push('streetlight');
    return { projectType: 'building', hiddenWorkspaces: hidden, extraWorkspaces: extras, roadCircuits: !!(d && d.roadCircuits === true) };
  },

  // ── Dialogs ────────────────────────────────────────────────────────
  // Shared modal shell (same look and keyboard handling as UI's dialogs).
  _modal(title, bodyHtml, okText) {
    return new Promise((resolve) => {
      const prevFocus = document.activeElement;
      const overlay = document.createElement('div');
      overlay.className = 'modal ui-dialog';
      overlay.style.zIndex = '3000';
      overlay.innerHTML = `<div class="modal-content ws-dialog" role="dialog" aria-modal="true" aria-labelledby="ws-dialog-title">
        <div class="modal-header"><h3 id="ws-dialog-title">${escHtml(title)}</h3></div>
        <div class="modal-body">${bodyHtml}
          <div class="ui-dialog-actions">
            <button type="button" class="btn-small" data-ws-cancel>Cancel</button>
            <button type="button" class="btn-primary" data-ws-ok>${escHtml(okText)}</button>
          </div>
        </div></div>`;
      document.body.appendChild(overlay);
      const content = overlay.firstElementChild;
      let done = false;
      const close = (ok) => {
        if (done) return; done = true;
        document.removeEventListener('keydown', onKey, true);
        const result = ok ? content : null;
        resolve(result);
        overlay.remove();
        if (prevFocus && prevFocus.focus) { try { prevFocus.focus(); } catch (_) { /* gone */ } }
      };
      const onKey = (e) => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(false); }
      };
      document.addEventListener('keydown', onKey, true);
      overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(false); });
      content.querySelector('[data-ws-cancel]').addEventListener('click', () => close(false));
      content.querySelector('[data-ws-ok]').addEventListener('click', () => close(true));
      // Card-style radio groups: one pressed at a time.
      content.addEventListener('click', (e) => {
        const card = e.target.closest('[data-ws-type]');
        if (!card) return;
        content.querySelectorAll('[data-ws-type]').forEach(c => c.setAttribute('aria-pressed', String(c === card)));
        content.dispatchEvent(new CustomEvent('ws-type-change', { detail: card.dataset.wsType }));
      });
      setTimeout(() => {
        const first = content.querySelector('[aria-pressed="true"]') || content.querySelector('[data-ws-ok]');
        if (first) first.focus();
      }, 0);
    });
  },

  _typeCardsHtml(selected) {
    return `<div class="ws-type-cards">${Object.entries(this.TYPES).map(([id, t]) => {
      const tabs = this.switchable(id).length ? t.core.filter(ws => !this.optIn(id).includes(ws)) : t.core;
      const flow = tabs.map((ws, i) => (id === 'network' ? '' : (i + 1) + ' ') + this._coreLabel(id, ws))
        .join(id === 'network' ? ' · ' : ' › ') + (this.optIn(id).length ? ' · + ' + this.optIn(id).map(ws => this._coreLabel(id, ws)).join(', ') : '');
      return `<button type="button" class="ws-type-card" data-ws-type="${id}" aria-pressed="${id === selected}">
        <span class="ws-type-name">${escHtml(t.label)}</span>
        <span class="ws-type-desc">${escHtml(t.desc)}</span>
        <span class="ws-type-flow">${escHtml(flow)}</span>
      </button>`;
    }).join('')}</div>`;
  },
  // Label a core workspace as it will read in a project of `type`.
  _coreLabel(type, ws) {
    if (ws === 'plan') return type === 'building' ? 'Floor plans' : 'Site plan';
    if (ws === 'streetlight' && type !== 'retic') return 'Road lighting';
    return { overview: 'Overview', sld: 'Single-line', tcc: 'TCC', retic: 'Demand', streetlight: 'Street lighting', schedules: 'Schedules', spaces: 'Spaces', interlock: 'Interlocking', quantities: 'Quantities', lighting: 'Lighting', sports: 'Sports fields', solar: 'Solar PV', wifi: 'WiFi', cctv: 'CCTV' }[ws];
  },

  _lastDialog() {
    // _modal appends its dialog synchronously, so the newest one is ours.
    const all = document.querySelectorAll('.ws-dialog');
    return all[all.length - 1];
  },

  // The studies a type can switch, ticked when on (`ticked`: the list, or null for the defaults).
  defaultTicked(type) { return this.switchable(type).filter(ws => !this.optIn(type).includes(ws)); },
  _studiesHtml(type, ticked) {
    const sw = this.switchable(type); if (!sw.length) return '';
    const on = ticked || this.defaultTicked(type);
    return `<div class="ws-studies"><div class="ws-dialog-hint">Studies to switch on (change any time in Project &gt; Project Type &amp; Workspaces). For lighting design on its own, tick Lighting, Sports fields or Road lighting and untick the rest.</div><div class="ws-studies-grid">${sw.map(ws => `<label class="ws-study"><input type="checkbox" data-ss-study="${ws}"${on.includes(ws) ? ' checked' : ''}> <span>${escHtml(this._coreLabel(type, ws) || ws)}</span><small>${escHtml(this.DESCS[ws] || '')}</small></label>`).join('')}</div></div>`;
  },
  // The tab chips of a type with only the ticked studies (the start screen's preview).
  chipsHtml(type, ticked) {
    const on = ticked || this.defaultTicked(type), sw = this.switchable(type);
    return this.coreAll(type).filter(ws => !sw.includes(ws) || on.includes(ws)).map((ws, i) =>
      `<span class="ws-tab-chip">${type === 'network' ? '' : (i + 1) + ' '}${escHtml(this._coreLabel(type, ws))}</span>`).join('');
  },
  // Keep a box's tab preview ([data-ss-chips]) in step with its study ticks.
  _bindStudies(box, type, onChange) {
    box.querySelectorAll('[data-ss-study]').forEach(i => i.addEventListener('change', () => {
      const ticked = [...box.querySelectorAll('[data-ss-study]:checked')].map(x => x.dataset.ssStudy);
      const chips = box.querySelector('[data-ss-chips]'); if (chips) chips.innerHTML = this.chipsHtml(type, ticked);
      if (onChange) onChange(ticked);
    }));
  },
  _blankHtml(type, ticked) {
    return `<div class="ws-tabs-preview"><span class="ws-dialog-hint">Your tabs</span> <span data-ss-chips>${this.chipsHtml(type, ticked)}</span></div>${this._studiesHtml(type, ticked)}`;
  },

  // New project: pick the type. Resolves to { type, extras, hidden }, or null if cancelled.
  async chooseType() {
    const promise = this._modal('New project',
      `<p class="ws-dialog-lead">What are you designing? This decides which workspaces the project shows.</p>
       ${this._typeCardsHtml('building')}
       <div data-ws-blank>${this._blankHtml('building', null)}</div>
       <p class="ws-dialog-note">You can change the type or add a workspace later from Project › Project Type &amp; Workspaces. Nothing is deleted.</p>`,
      'Create project');
    const content = this._lastDialog();
    if (content) {
      const box = content.querySelector('[data-ws-blank]');
      this._bindStudies(box, 'building');
      content.addEventListener('ws-type-change', (e) => { box.innerHTML = this._blankHtml(e.detail, null); this._bindStudies(box, e.detail); });
    }
    const result = await promise;
    return result ? this.readChoice(result) : null;
  },

  // The type picked in a box holding the type cards and the study ticks:
  // { type, extras, hidden } — the new project dialog's and the start screen's answer (startscreen.js).
  readChoice(content) {
    const card = content.querySelector('[data-ws-type][aria-pressed="true"]');
    const type = card ? card.dataset.wsType : 'building';
    const boxes = [...content.querySelectorAll('[data-ss-study]')];
    if (!boxes.length) return { type, extras: [], hidden: [] };
    const { hidden, extras } = this.splitStudies(type, boxes.filter(i => i.checked).map(i => i.dataset.ssStudy));
    return { type, extras, hidden };
  },

  // Project › Project Type & Workspaces: change the type, its studies and the optional extras.
  async openSettings() {
    const cur = this.type();
    const extras = this.extrasList();
    const row = (type, ws, label, desc) => {
      const sw = this.switchable(type).includes(ws), all = this.coreAll(type).includes(ws);
      const core = all && !sw;
      const data = (!all || sw) && this.hasData(ws);
      const on = core || data || (sw ? (type === cur ? this.studyOn(type, ws) : this.defaultTicked(type).includes(ws)) : extras.includes(ws));
      const note = core ? `Part of ${this.TYPES[type].label} projects` : data ? 'Holds data, so it stays visible' : sw ? 'A study: tick it if this job needs it' : '';
      return `<label class="ws-row${core || data ? ' locked' : ''}">
        <input type="checkbox" data-ws="${ws}" ${on ? 'checked' : ''} ${core || data ? 'disabled' : ''}>
        <span class="ws-row-text"><span class="ws-row-name">${escHtml(label || this._coreLabel(type, ws) || ws)}</span>
        <span class="ws-row-desc">${escHtml(desc || this.DESCS[ws])}</span></span>
        <span class="ws-row-note">${escHtml(note)}</span>
      </label>`;
    };
    const rows = (type) => {
      const sl = AppState.reticulation && AppState.reticulation.streetLighting;
      const circData = !!(sl && sl.circuits && sl.circuits.length);
      // Road lighting without street-light circuits is design only; Reticulation always has them.
      const circ = type === 'retic' ? '' : `<label class="ws-row${circData ? ' locked' : ''}"><input type="checkbox" data-ws-circuits ${circData || AppState.roadCircuits ? 'checked' : ''} ${circData ? 'disabled' : ''}>
            <span class="ws-row-text"><span class="ws-row-name">Street-light circuits</span>
            <span class="ws-row-desc">Adds Circuits to Road lighting: poles to circuits, volt drop, earth loop</span></span>
            <span class="ws-row-note">${circData ? 'Holds data, so it stays visible' : ''}</span></label>`;
      return `<div class="ws-dialog-sub">Workspaces</div><div class="ws-rows">${this.ORDER.filter(ws => ws !== 'tcc').map(ws => row(type, ws)).join('')}${circ}</div>`;
    };
    const promise = this._modal('Project type & workspaces',
      `<div class="ws-dialog-sub">Project type${this.isExplicit() ? '' : ' <span class="ws-dialog-hint">(currently inferred from the content)</span>'}</div>
       ${this._typeCardsHtml(cur)}
       <div class="ws-dialog-rows" data-ws-rows>${rows(cur)}</div>
       <p class="ws-dialog-note">Hiding a workspace never deletes it. A workspace that holds data can't be hidden.</p>`,
      'Apply');
    // Re-render the workspace list when the type card changes, keeping any
    // optional workspace the user had ticked.
    const content = this._lastDialog();
    if (content) {
      content.addEventListener('ws-type-change', (e) => {
        const ticked = [...content.querySelectorAll('[data-ws]:checked:not(:disabled)')].map(i => i.dataset.ws);
        const box = content.querySelector('[data-ws-rows]');
        box.innerHTML = rows(e.detail);
        for (const ws of ticked) { const i = box.querySelector(`[data-ws="${ws}"]`); if (i && !i.disabled) i.checked = true; }
      });
    }
    const result = await promise;
    if (!result) return false;
    const card = result.querySelector('[data-ws-type][aria-pressed="true"]');
    const type = card ? card.dataset.wsType : cur;
    const picked = [...result.querySelectorAll('[data-ws]:checked')].map(i => i.dataset.ws);
    const sw = this.switchable(type);
    const { hidden, extras: optOn } = this.splitStudies(type, picked);
    const others = picked.filter(ws => !this.coreAll(type).includes(ws));
    const circ = result.querySelector('[data-ws-circuits]');
    if (circ) AppState.roadCircuits = circ.checked;
    this.setType(type, others.concat(optOn), hidden.filter(ws => sw.includes(ws) && !this.hasData(ws)));
    return true;
  },

  init() {
    const btn = document.getElementById('btn-project-type');
    if (btn) btn.addEventListener('click', () => this.openSettings());
    const chip = document.getElementById('project-type-chip');
    if (chip) chip.addEventListener('click', () => this.openSettings());
    this._bindBar();
    this.refresh();
  },
};
