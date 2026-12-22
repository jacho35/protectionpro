/**
 * SolarBar — the Solar toolbar across the top of the Plan (Plan mode "Solar"), the Roofs list on its left and the hint strip.
 *
 * Row 1, the tools: Roofs (Select, Detect roof, Draw, Keep-out) · Ground (Ground array, Station ▾: inverter / MV, Spot height:
 * plan-solar-ground.js tools `solarground`, `solarstation` (opts.kind inv | mv), `solarspot`) · Panels (Place array, Aisles ▾: Row / Column / Remove) ·
 * View (2D | Split | 3D, Fit) · on the right the system totals (panels, kWp, roofs in) and Design & report (opens Solar PV Design).
 * The buttons arm the plan tools (`PlanTools.set`); the three aisle tools are one tool, `solaraisle`, with `opts.mode`
 * row | col | remove (plan-solar-array.js), and in 3D `Roof3D.setTool('aisle', mode)`. Split = the Roof editor (the plan beside a
 * live 3D view), 3D = the same with the plan hidden (`re-only3d` on #plan-main), 2D = the plan alone.
 *
 * Row 2, the selection bar: what you tune on the roofs in scope (the picked roofs, else every roof): In calculation (include /
 * leave out), shape, pitch (tilt on a flat roof), azimuth, eave, setback, gap, max panels and the align chip (a 3 × 3 picker
 * that opens under it). A field shows blank ("mixed") when the roofs in scope differ. Edits go through
 * `RoofEditor._applyScope`, the one path the 3D panel and the plan share. "More in panel" jumps to the inspector's Detail tab.
 *
 * Left panel: the Roofs list (`mountList`), every roof with its in / out switch, its panels and its aisles; a click picks it,
 * Shift-click adds. Include / leave out is one field, `roof.use`, set from here, from the chip on the roof (plan-solar.js
 * `setUse`) and from the bar, so they never disagree.
 *
 * Pure DOM + the globals PlanTools / PlanSolar / PlanSolarArray / RoofEditor / Roof3D; node-testable bits: `key`, `hint`, `alignLabel`.
 */
const SolarBar = {
  _icons: {
    select: '<path d="M6 3 L6 18 L10 14.5 L13 21 L15.5 20 L12.5 13.5 L18 13.5 Z"/>',
    roof: '<path d="M3 11 L12 4 L21 11 M5.5 9.5 V20 H18.5 V9.5"/>',
    draw: '<path d="M4 18 L8 6 L16 9 L20 18 Z"/>',
    keepout: '<path d="M4 5 H20 V19 H4 Z M4 19 L20 5 M4 12 L12 5 M12 19 L20 12"/>',
    place: '<path d="M3 5 H11 V11 H3 Z M13 5 H21 V11 H13 Z M3 13 H11 V19 H3 Z M13 13 H21 V19 H13 Z"/>',
    aisles: '<path d="M3 4 H21 V9 H3 Z M3 15 H21 V20 H3 Z"/>',
    row: '<path d="M3 4 H21 V9 H3 Z M3 15 H21 V20 H3 Z M7 12 H17 M7 12 l2 -1.5 M7 12 l2 1.5"/>',
    col: '<path d="M4 3 V21 H9 V3 Z M15 3 V21 H20 V3 Z M12 7 V17 M12 7 l-1.5 2 M12 7 l1.5 2"/>',
    remove: '<path d="M5 7 H19 M9 7 V4.5 H15 V7 M7 7 L8 20 H16 L17 7 M10.5 11 V16 M13.5 11 V16"/>',
    fit: '<path d="M4 9 V4 H9 M15 4 H20 V9 M20 15 V20 H15 M9 20 H4 V15"/>',
    settings: '<path d="M4 7 H20 M4 12 H20 M4 17 H20 M9 5 V9 M15 10 V14 M8 15 V19"/>',
    caret: '<path d="M6 9 L12 15 L18 9"/>',
    ground: '<path d="M3 19 H21 M5 15 L11 11 M11 15 L17 11 M7 13 V19 M13 13 V19"/>',
    station: '<path d="M5 9 H19 V19 H5 Z M8 9 V6 H16 V9 M9 13 H15 M12 13 V16"/>',
    stationmv: '<path d="M5 9 H19 V19 H5 Z M13 10 L10 14 H14 L11 18"/>',
    spot: '<path d="M12 4 V20 M4 12 H20 M15 6 H20"/>',
  },
  _hints: {
    select: ['Select', 'Click a roof to pick it, then drag its round handle to turn the ridge. Click a plane\'s arrow to put panels on it or take them off.'],
    ridge: ['Ridge along an edge', 'Click an edge of the roof: its ridge runs along that edge.'],
    roof: ['Detect roof', 'Click inside a building to detect its roof. Shift-click adds, Alt-click subtracts.'],
    draw: ['Draw', 'Click the corners of the roof. Enter closes it, Backspace takes a corner back.'],
    editor: ['Roof editor', 'Click a roof to select it. The roof tools are on the left of the 3D view.'],
    keepout: ['Keep-out', 'Click the corners of an area the panels must avoid. Enter closes it, Backspace takes a corner back.'],
    place: ['Place array', 'Click a roof and its panels are laid out on it. Gap and aisles are set in this toolbar.'],
    row: ['Row aisle', 'Click the dashed line between two rows of panels to open an aisle there. Alt-click an aisle to remove it.'],
    col: ['Column aisle', 'Click the dashed line between two columns of panels to open an aisle there. Alt-click an aisle to remove it.'],
    remove: ['Remove aisle', 'Click an aisle to remove it.'],
    ground: ['Ground array', 'Click the corners of the fence line. Enter or the first corner closes it; the tables are laid out at once. Backspace takes a corner back.'],
    station: ['Inverter station', 'Click inside a ground array to put an inverter station there. Drag one to move it, Alt-click to remove it.'],
    stationmv: ['MV station', 'Click inside a ground array to put the MV station there. Drag one to move it, Alt-click to remove it.'],
    spot: ['Spot height', 'Click to add a ground level; click a point to change it, Alt-click to remove it. A survey file goes in on the Ground card.'],
    object: ['Add object', 'Click a roof to put the object there; it shows on the plan and in 3D. Drag an object with Select to move it. Esc to stop.'],
  },
  hint(key) { return this._hints[key] || this._hints.select; },

  // Which button is armed, from the active plan tool.
  key() {
    const t = typeof PlanTools !== 'undefined' && PlanTools.active, id = t && t.id;
    if (id === 'solaraisle') return (PlanTools.opts && PlanTools.opts.mode) || 'row';
    if (id === 'select' && this.is3d() && typeof Roof3D !== 'undefined' && Roof3D.tool === 'aisle') return Roof3D.aisleMode || 'row';
    if (id === 'roofdetect') return typeof PlanRoomDetect !== 'undefined' && PlanRoomDetect.mode === 'draw' ? 'draw' : 'roof';
    if (id === 'solarstation') return (PlanTools.opts && PlanTools.opts.kind) === 'mv' ? 'stationmv' : 'station';
    return { roofridge: 'ridge', roofedit: 'editor', roofkeepout: 'keepout', solararray: 'place', roofobject: 'object', solarground: 'ground', solarspot: 'spot' }[id] || 'select';
  },
  is3d() { return typeof RoofEditor !== 'undefined' && !!RoofEditor.on; },
  // 2d (the plan alone) | split (the plan beside the 3D view) | 3d (the 3D view alone).
  layout() { if (typeof SolarReport !== 'undefined' && SolarReport.on) return 'report'; return !this.is3d() ? '2d' : (document.getElementById('plan-main') || {}).classList && document.getElementById('plan-main').classList.contains('re-only3d') ? '3d' : 'split'; },
  _aisle(k) { return k === 'row' || k === 'col' || k === 'remove'; },

  // The roofs aisle width etc. act on (kept for the inspector and the plan's array tool).
  targets() {
    const all = PlanSolar.roofs().filter(r => r.array);
    const picked = all.filter(r => PlanSolar.sel.has(r.id));
    if (picked.length) return picked;
    const one = typeof PlanSolarArray !== 'undefined' ? all.find(r => r.id === PlanSolarArray.sel) : null;
    return one ? [one] : all;
  },

  el() { return document.getElementById('plan-solar-bar'); },
  hintEl() { return document.getElementById('plan-solar-hint'); },
  shown() { return typeof PlanMarkup !== 'undefined' && PlanMarkup.mode === 'solar' && PlanMarkup.context === 'plan'; },
  _esc(x) { return String(x).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch])); },

  // The align chip's words: 'bottom-right' → "Bottom right", 'center-center' → "Centre".
  alignLabel(v) {
    const [a, b] = String(v || 'bottom-right').split('-');
    const x = [a === 'center' ? '' : a === 'top' ? 'Top' : 'Bottom', b === 'center' ? '' : b === 'left' ? 'left' : 'right'].filter(Boolean).join(' ');
    return x || 'Centre';
  },

  init() {
    const el = this.el(); if (!el || el._sbBound) return;
    el._sbBound = true;
    const he = this.hintEl();
    if (he) he.addEventListener('click', (e) => {                              // the "roof added" message's quick fixes
      const b = e.target.closest('[data-sh]'); if (!b || !this._notice) return;
      const r = PlanSolar.roofs().find(x => x.id === this._notice.id); this._notice = null;
      if (r && b.dataset.sh === 'turn') { PlanSolar.turnRidge(r); PlanSolar.afterSlopeEdit(r); }
      if (r && b.dataset.sh === 'card') { PlanTools.set('select'); PlanSolar.selectRoofs([r.id]); RoofEditor.tab = 'detail'; RoofEditor.renderPanel(); const h = RoofEditor._host(); if (h) { h.scrollTop = 0; const f = h.querySelector('[data-re-shape]'); if (f) f.focus(); } }
      this.render();
    });
    el.addEventListener('click', (e) => {
      const b = e.target.closest('[data-sb]');
      if (!b) { if (!e.target.closest('.sb-pop')) this._closePops(); return; }
      this._do(b.dataset.sb);
    });
    el.addEventListener('change', (e) => { const f = e.target.closest('[data-sf]'); if (f) this._field(f); });
    el.addEventListener('keydown', (e) => { if (e.key === 'Escape' && (this._menu || this._smenu || this._alignOpen)) { this._closePops(); e.stopPropagation(); } });
    document.addEventListener('click', (e) => { if ((this._menu || this._smenu || this._alignOpen) && !e.target.closest('#plan-solar-bar')) this._closePops(); });
  },
  _closePops() { if (this._menu || this._smenu || this._alignOpen) { this._menu = false; this._smenu = false; this._alignOpen = false; this.render(); } },

  // Show / hide with the Solar mode, and draw the current state.
  sync() { this.render(); },
  render() {                                                                // coalesced: a burst of edits draws once, after any focus move
    clearTimeout(this._rt); this._rt = setTimeout(() => this._render(), 0);
  },
  _scope() {
    return typeof RoofEditor !== 'undefined' ? RoofEditor._scope() : { roofs: PlanSolar.roofs(), picked: false };
  },
  _render() {
    const el = this.el(); if (!el) return;
    const show = this.shown();
    el.hidden = !show;
    if (!show && typeof SolarReport !== 'undefined' && SolarReport.on) SolarReport.close();      // leaving Solar mode leaves the report
    const he = this.hintEl(); if (he) he.hidden = !show;
    if (!show) return;
    const act = document.activeElement && el.contains(document.activeElement) ? document.activeElement : null;
    const keep = act ? (act.dataset.sb ? ['sb', act.dataset.sb] : act.dataset.sf ? ['sf', act.dataset.sf] : null) : null;
    el.innerHTML = this._steps() + this._row1() + this._row2();
    if (keep) { const n = el.querySelector(keep[0] === 'sb' ? `[data-sb="${keep[1]}"]` : `[data-sf="${keep[1]}"]`); if (n) n.focus(); }
    if (he) {
      const nt = this._notice && Date.now() - this._notice.at < 20000 && PlanSolar.roofs().find(r => r.id === this._notice.id);
      if (nt) he.innerHTML = `<strong>${this._esc(nt.name)} added</strong><span title="${this._esc(this._notice.text)}">${this._esc(this._notice.text)}</span>`
        + `<button type="button" class="sb-nbtn" data-sh="turn">Turn ridge 90°</button><button type="button" class="sb-nbtn" data-sh="card">Change shape…</button><button type="button" class="sb-nx" data-sh="x" aria-label="Close this message">×</button>`;
      else { this._notice = null; const [ht, hb] = this.hint(this.key()); he.innerHTML = `<strong>${ht}</strong><span title="${this._esc(hb)}">${hb}</span><small>Esc to stop</small>`; }
    }
    this._renderList();
  },
  _svg(k, cls) { return `<svg class="ic${cls ? ' ' + cls : ''}" viewBox="0 0 24 24" aria-hidden="true">${this._icons[k]}</svg>`; },

  // ── The steps: North → Roofs → Slope & planes → Panels → Design & report. Each is ticked once done; a click goes there. Folded to one
  // line once all five are ticked (Show steps opens it again). ──
  // Roof or ground: `settings.solar.siteType` ('roof' | 'ground'); absent = ground once a ground array is drawn, else roof.
  siteType() {
    const st = typeof Solar !== 'undefined' && Solar._store ? Solar._store() : null, v = st && st.siteType;
    if (v === 'roof' || v === 'ground') return v;
    return PlanSolar.roofs().some(r => PlanSolar.isGround(r) && r.use !== false) ? 'ground' : 'roof';
  },
  // The steps for a site type from plain facts (pure, node test testing/unit/solarsteps.test.js):
  //   f = { north, roofs: n drawn, inUse: n in use, slopeOk: all in-use roofs checked, panels: an array is placed, ground: n ground arrays,
  //         groundArrays: n ground arrays with panels placed, inv: n inverter stations, sized: size run is current, strings: strings + protection run }
  stepsFor(type, f) {
    if (type === 'ground') return [
      ['north', 'North', !!f.north],
      ['site', 'Site & fence', f.ground > 0],
      ['tables', 'Tables & rows', f.groundArrays > 0],
      ['stations', 'Stations', f.inv > 0],
      ['strings', 'Strings', !!f.strings],
      ['design', 'Report', !!f.sized],
    ];
    return [
      ['north', 'North', !!f.north],
      ['roofs', 'Roofs', f.roofs > 0],
      ['slope', 'Slope & planes', f.inUse > 0 && !!f.slopeOk],
      ['panels', 'Panels', !!f.panels],
      ['design', 'Report', !!f.sized],
    ];
  },
  stepState() {
    const roofs = PlanSolar.roofs().filter(r => r.points && r.points.length >= 3), inUse = roofs.filter(r => r.use !== false);
    const ground = inUse.filter(r => PlanSolar.isGround(r)), flat = inUse.filter(r => !PlanSolar.isGround(r)), has = typeof Solar !== 'undefined';
    const type = this.siteType(), scope = type === 'ground' ? ground : flat;
    const sized = has && !!Solar._res && !(Solar.staleReasons() || []).length;
    return this.stepsFor(type, {
      north: PlanSolar.northSet(), roofs: type === 'ground' ? roofs.length : flat.length, inUse: flat.length, slopeOk: flat.length > 0 && flat.every(r => r.slopeOk),
      panels: scope.some(r => r.array), ground: ground.length, groundArrays: ground.filter(r => r.array).length,
      inv: ground.reduce((n, r) => n + (r.stations || []).filter(t => t.kind !== 'mv').length, 0),
      sized, strings: sized && !!Solar._str && !!Solar._prot });
  },
  _steps() {
    const st = this.stepState(), all = st.every(s => s[2]), next = st.findIndex(s => !s[2]), type = this.siteType(), words = ['zero', 'one', 'two', 'three', 'four', 'five', 'six'];
    const sw = `<span class="sb-pvon" role="group" aria-label="PV on"><span class="sb-pvl">PV on</span>${['roof', 'ground'].map(k => `<button type="button" class="sb-pvb${type === k ? ' on' : ''}" data-sb="site:${k}" aria-pressed="${type === k}">${k === 'roof' ? 'Roof' : 'Ground'}</button>`).join('')}</span>`;
    const place = (typeof Solar !== 'undefined' && Solar._res && all) ? '<button type="button" class="sb-steplink" data-sb="pvsld" title="Put the PV array, its breaker and the step-up transformer on the single line">Put the result in the single-line</button>' : '';
    if (all && !this._stepsOpen) return `<div class="sb-steps sb-steps-done">${sw}<span>✓ All ${words[st.length] || st.length} steps done</span><button type="button" class="sb-steplink" data-sb="steps">Show steps</button>${place}</div>`;
    return `<nav class="sb-steps" aria-label="Solar design steps">${sw}<ol>${st.map((s, i) => `<li><button type="button" class="sb-step${s[2] ? ' done' : i === next ? ' next' : ''}" data-sb="step:${escHtml(s[0])}"${i === next ? ' aria-current="step"' : ''}><span class="sb-stepn" aria-hidden="true">${s[2] ? '✓' : i + 1}</span>${this._esc(s[1])}${s[2] ? '<span class="sb-sr"> (done)</span>' : ''}</button></li>`).join('<li class="sb-stepsep" aria-hidden="true"></li>')}</ol>${all ? '<button type="button" class="sb-steplink" data-sb="steps">Hide</button>' : ''}${place}</nav>`;
  },
  // Strings: size, then the string checks, then the protection checks, in that order (each reads the one before).
  async _runAll() {
    if (this._busy) return; this._busy = true; this._toast('Sizing the array, then the string and protection checks…'); this.render();
    try { await Solar.runAll(); this._toast('Done: the size, the string checks and the protection checks are current.'); }
    catch (e) { this._toast('Solar: ' + (e.message || e)); }
    finally { this._busy = false; this.render(); }
  },
  goStep(k) {
    const ins = () => { RoofEditor.renderPanel(); const h = RoofEditor._host(); if (h) h.scrollTop = 0; };
    if (k === 'north') { PlanTools.set('select'); RoofEditor.tab = 'site'; ins(); this._toast('Drag the north arrow at the top right of the plan to point at true north, or type the angle. If the plan is drawn north up, say so in Site.'); }
    else if (k === 'roofs') { const pm = AppState.planMarkup, hasDrawing = (pm.plans || []).length || (pm.dxfs || []).length; this.pick(hasDrawing ? 'roof' : 'draw'); }
    else if (k === 'slope') {
      const r = PlanSolar.roofs().find(x => x.use !== false && !x.slopeOk && x.points && x.points.length >= 3) || PlanSolar.roofs()[0];
      if (r) { PlanTools.set('select'); PlanSolar.selectRoofs([r.id]); RoofEditor.tab = 'detail'; ins(); this._toast('Check ' + r.name + '\'s ridge and the planes with panels on the Roof card, then click This looks right.'); }
      else this.pick('draw');
    }
    else if (k === 'panels') this.pick('place');
    else if (k === 'site') this.pick('ground');
    else if (k === 'tables') this.pick('place');
    else if (k === 'stations') { this.pick('station'); this._toast('Click inside the array to put an inverter station. Use the Station menu for an MV station.'); }
    else if (k === 'strings') { if (typeof Solar !== 'undefined') this._runAll(); }
    else if (k === 'design') { if (typeof SolarReport !== 'undefined') SolarReport.open(); }
    this.render();
  },
  // A roof was just made: say what was assumed, with two quick fixes, in the hint strip.
  madeRoofs(roofs) {
    const r = roofs && roofs[roofs.length - 1]; if (!r) return;
    const ridge = RoofEditor.lineName(PlanSolar.ridgeBearing(r) - PlanSolar.northAngle()), use = PlanSolar.gableUse(r), az = +r.azimuth || 0;
    const on = [use[0] ? PlanSolar.compass(az) : null, use[1] ? PlanSolar.compass((az + 180) % 360) : null].filter(Boolean).join(' and ');
    this._notice = { id: r.id, at: Date.now(), text: `${roofs.length > 1 ? roofs.length + ' roofs: each a' : 'A'} gable at ${+r.pitch}°, ridge along the long side (${ridge}), panels on the ${on || 'no'} plane${use[0] && use[1] ? 's' : ''}.` };
    this.render();
  },

  // ── Row 1: the tools ──
  _row1() {
    const key = this.key(), lay = this.layout();
    const tb = (k, label, tip) => `<button type="button" class="sb-btn${key === k ? ' on' : ''}" data-sb="${k}" aria-pressed="${key === k}" title="${this._esc(tip)}">${this._svg(k)}<span>${label}</span></button>`;
    const grp = (name, inner) => `<div class="sb-grp" role="group" aria-label="${escHtml(name)}"><span class="sb-glab">${name}</span><div class="sb-row">${inner}</div></div>`;
    const aisleOn = this._aisle(key);
    const aisleLbl = key === 'col' ? 'Column aisle' : key === 'remove' ? 'Remove aisle' : key === 'row' ? 'Row aisle' : 'Aisles';
    const menu = this._menu ? `<div class="sb-menu" role="menu" aria-label="Maintenance aisles">${['row', 'col', 'remove'].map(k => `<button type="button" role="menuitem" class="sb-mi${key === k ? ' on' : ''}" data-sb="${k}">${this._svg(k)}<span>${{ row: 'Row aisle', col: 'Column aisle', remove: 'Remove aisle' }[k]}</span></button>`).join('')}</div>` : '';
    const aisles = `<div class="sb-pop"><button type="button" class="sb-btn${aisleOn ? ' on' : ''}" data-sb="aisles" aria-haspopup="menu" aria-expanded="${!!this._menu}" title="Open an aisle between rows or columns of panels, or remove one">${this._svg(aisleOn ? key : 'aisles')}<span>${aisleLbl}</span>${this._svg('caret', 'caret')}</button>${menu}</div>`;
    const stOn = key === 'station' || key === 'stationmv';
    const smenu = this._smenu ? `<div class="sb-menu" role="menu" aria-label="Stations">${['station', 'stationmv'].map(k => `<button type="button" role="menuitem" class="sb-mi${key === k ? ' on' : ''}" data-sb="${k}">${this._svg(k)}<span>${k === 'station' ? 'Inverter station' : 'MV station'}</span></button>`).join('')}</div>` : '';
    const stations = `<div class="sb-pop"><button type="button" class="sb-btn${stOn ? ' on' : ''}" data-sb="stations" aria-haspopup="menu" aria-expanded="${!!this._smenu}" title="Put an inverter or MV station in a ground array: the DC and AC cable runs are measured to it">${this._svg(key === 'stationmv' ? 'stationmv' : 'station')}<span>${key === 'stationmv' ? 'MV station' : 'Station'}</span>${this._svg('caret', 'caret')}</button>${smenu}</div>`;
    const seg = (k, label) => `<button type="button" data-sb="${k}" class="${lay === ({ v2: '2d', vs: 'split', v3: '3d', vr: 'report' })[k] ? 'on' : ''}" aria-pressed="${lay === ({ v2: '2d', vs: 'split', v3: '3d', vr: 'report' })[k]}">${label}</button>`;
    const why = typeof Solar !== 'undefined' ? Solar.staleReasons() : null;
    const roofs = PlanSolar.roofs().filter(r => r.points && r.points.length >= 3), inN = roofs.filter(r => r.use !== false).length;
    const tot = typeof PlanSolarArray !== 'undefined' ? PlanSolarArray.totals() : { n: 0, kwp: 0 };
    return `<div class="sb-bar" role="toolbar" aria-label="Solar tools for the plan and the 3D view">
      ${grp('Roofs', tb('select', 'Select', 'Select roofs and panels (V)') + tb('roof', 'Detect roof', 'Click inside a building to detect its roof') + tb('draw', 'Draw', 'Draw the roof outline corner by corner') + tb('keepout', 'Keep-out', 'Draw an area of a roof the panels must avoid'))}
      <div class="sb-sep"></div>
      ${grp('Ground', tb('ground', 'Ground array', 'Draw a ground-mounted array: its outline is the fence') + stations + tb('spot', 'Spot height', 'Ground levels for a sloping site: click to add one'))}
      <div class="sb-sep"></div>
      ${grp('Panels', tb('place', 'Place array', 'Click a roof: the panels are laid out on it') + aisles)}
      <div class="sb-sep"></div>
      <div class="sb-grp" role="group" aria-label="View"><span class="sb-glab">View</span><div class="sb-row sb-center">
        <div class="sb-seg" role="group" aria-label="2D, split, 3D or the report">${seg('v2', '2D')}${seg('vs', 'Split')}${seg('v3', '3D')}${seg('vr', 'Report' + (why && why.length ? '<span class="sb-dot" aria-hidden="true" title="Out of date"></span><span class="sb-sr"> (out of date)</span>' : ''))}</div>
        <button type="button" class="sb-ibtn" data-sb="fit" aria-label="Zoom to fit" title="Zoom to fit">${this._svg('fit')}</button>
      </div></div>
      <div class="sb-fill"></div>
      <div class="sb-grp sb-right" role="group" aria-label="System"><span class="sb-glab">System</span><div class="sb-row sb-center sb-tot">
        <span><strong>${tot.n.toLocaleString()}</strong> panels</span><span class="sb-bar-sep" aria-hidden="true">|</span>
        <span><strong>${(+tot.kwp || 0).toFixed(1)}</strong> kWp</span><span class="sb-bar-sep" aria-hidden="true">|</span>
        <span>${inN} of ${roofs.length} roofs in</span>
        <button type="button" class="sb-btn" data-sb="design" title="Design settings: location, module, inverter, size target, strings, protection, studies and the library">${this._svg('settings')}<span>Design settings</span></button>
        <button type="button" class="sb-go" data-sb="report" title="The solar design report: yield, strings, protection, shading, and the PDF">Report</button>
      </div></div>
    </div>`;
  },

  // ── Row 2: the selection bar ──
  // The facing (azimuth) and the eave are on the Roof card: the ridge is set with the Ridge buttons, never by typing a bearing here.
  _fields: [['pitch', 'Pitch °', 0.1, r => r.shape !== 'flat' && r.shape !== 'ground', 56], ['tilt', 'Tilt °', 1, r => r.shape === 'flat' || (r.shape === 'ground' && !PlanSolarGround.tracker(r)), 56],
    ['gcr', 'GCR', 0.01, r => r.shape === 'ground' && PlanSolarGround.v(r, 'pitchMode') === 'gcr', 52],
    ['setback', 'Setback m', 0.05, () => true, 60], ['panelGap', 'Gap mm', 5, () => true, 52], ['maxModules', 'Max panels', 1, () => true, 64]],
  _row2() {
    const sc = this._scope(), roofs = sc.roofs, esc = this._esc;
    if (!roofs.length) return `<div class="sb-sel"><span class="sb-seltxt">No roofs yet. Use <b>Detect roof</b> or <b>Draw</b> to add one.</span></div>`;
    const title = sc.picked ? (roofs.length === 1 ? roofs[0].name : roofs.length + ' roofs') : 'All roofs';
    const sub = sc.picked ? roofs.length + (roofs.length === 1 ? ' roof picked' : ' roofs picked') : roofs.length + ' roofs · none picked';
    const nIn = roofs.filter(r => r.use !== false).length, allIn = nIn === roofs.length, none = nIn === 0;
    const pill = `<button type="button" class="sb-pill ${allIn ? 'in' : none ? 'out' : 'mix'}" data-sb="use" aria-pressed="${allIn}" title="${allIn ? 'Leave these roofs out of the solar calculation' : 'Put these roofs in the solar calculation'}"><span class="sb-tick" aria-hidden="true">${allIn ? '✓' : none ? '–' : '~'}</span>${allIn ? 'In calculation' : none ? 'Left out' : 'Mixed · ' + nIn + ' in'}</button>`;
    const same = new Set(roofs.map(r => r.shape)), cur = same.size === 1 ? [...same][0] : '';
    const allGround = roofs.every(r => r.shape === 'ground'), mset = new Set(roofs.map(r => PlanSolarGround.v(r, 'mount'))), mc = mset.size === 1 ? [...mset][0] : '';
    const mounts = `<div class="sb-seg" role="group" aria-label="Mount">${['fixed', 'tracker'].map(x => `<button type="button" data-sb="mount:${x}" class="${mc === x ? 'on' : ''}" aria-pressed="${mc === x}">${x === 'fixed' ? 'Fixed tilt' : 'Tracker'}</button>`).join('')}</div>`;
    const shapes = allGround ? mounts : `<div class="sb-seg" role="group" aria-label="Roof type">${['gable', 'hip', 'mono', 'flat'].map(x => `<button type="button" data-sb="shape:${x}" class="${cur === x ? 'on' : ''}" aria-pressed="${cur === x}">${{ gable: 'Gable', hip: 'Hip', mono: 'Mono', flat: 'Flat' }[x]}</button>`).join('')}</div>`;
    const fld = ([k, label, step, ok, w]) => {
      const rs = roofs.filter(ok); if (!rs.length) return '';
      const val = (r) => k === 'panelGap' ? PlanSolar.gapMm(r) : k === 'eave' ? RoofPlanes.eave(r) : k === 'maxModules' ? (PlanSolar.maxModules(r) === Infinity ? 0 : PlanSolar.maxModules(r)) : +r[k] || 0;
      const vals = new Set(rs.map(r => Math.round(val(r) * 1000) / 1000)), one = vals.size === 1 ? [...vals][0] : '';
      return `<label class="sb-f">${label}<input type="number" step="${step}" value="${esc(k === 'maxModules' && one === 0 ? '' : one)}" placeholder="${vals.size > 1 ? 'mixed' : k === 'maxModules' ? 'none' : ''}" data-sf="${k}" style="width:${w}px"></label>`;
    };
    const als = new Set(roofs.map(r => r.modAlign || 'bottom-right')), ca = als.size === 1 ? [...als][0] : '';
    const [av, ah] = ca ? ca.split('-') : ['', ''];
    const dot = ca ? `<circle cx="${ah === 'left' ? 4.5 : ah === 'right' ? 11.5 : 8}" cy="${av === 'top' ? 4.5 : av === 'bottom' ? 11.5 : 8}" r="2.2" fill="currentColor"/>` : '';
    const names = (v, h) => v === 'center' && h === 'center' ? 'Centre' : [v === 'top' ? 'Top (ridge)' : v === 'bottom' ? 'Bottom (eave)' : '', h === 'center' ? '' : h].filter(Boolean).join(', ');
    const grid = ['top', 'center', 'bottom'].map(v => ['left', 'center', 'right'].map(h => `<button type="button" class="sb-al${ca === v + '-' + h ? ' on' : ''}" data-sb="al:${v}-${h}" aria-pressed="${ca === v + '-' + h}" aria-label="${names(v, h)}" title="${names(v, h)}">${ca === v + '-' + h ? '<span aria-hidden="true"></span>' : ''}</button>`).join('')).join('');
    const pop = this._alignOpen ? `<div class="sb-alpop" role="dialog" aria-label="Where the modules sit on the roof"><div class="sb-alcap">Ridge (top)</div><div class="sb-algrid">${grid}</div><div class="sb-alcap">Eave (bottom)</div></div>` : '';
    const tr = roofs.filter(r => PlanSolar._turnable(r));
    const ridge = tr.length ? `<div class="sb-f">Ridge<div class="sb-seg sb-seg-s" role="group" aria-label="Ridge"><button type="button" data-sb="ridge:long" title="Run the ridge along the long side of ${tr.length === 1 ? 'the roof' : 'each roof'}">Along long side</button><button type="button" data-sb="ridge:turn" title="Turn the ridge a quarter turn">Turn 90°</button></div></div>` : '';
    const os = new Set(roofs.map(r => PlanSolar.orient(r))), oc = os.size === 1 ? [...os][0] : '';
    const orient = `<div class="sb-f">Panels<div class="sb-seg sb-seg-s" role="group" aria-label="Panel orientation">${['portrait', 'landscape'].map(x => `<button type="button" data-sb="orient:${x}" class="${oc === x ? 'on' : ''}" aria-pressed="${oc === x}">${x === 'portrait' ? 'Portrait' : 'Landscape'}</button>`).join('')}</div></div>`;
    const align = `<div class="sb-f sb-pop">Align<button type="button" class="sb-alchip" data-sb="align" aria-haspopup="dialog" aria-expanded="${!!this._alignOpen}" aria-label="Align modules: ${ca ? this.alignLabel(ca) : 'mixed'}. Opens a picker"><svg viewBox="0 0 16 16" aria-hidden="true"><rect x="1" y="1" width="14" height="14" rx="2" fill="none" stroke="currentColor" opacity=".5"/>${dot}</svg>${ca ? this.alignLabel(ca) : 'Mixed'}</button>${pop}</div>`;
    return `<div class="sb-sel" role="group" aria-label="Selected roofs">
      <div class="sb-selname"><b>${esc(title)}</b><span>${esc(sub)}</span></div>
      ${pill}${shapes}${ridge}${this._fields.map(fld).join('')}${orient}${align}
      <div class="sb-fill"></div>
      <button type="button" class="sb-more" data-sb="more">More in panel ›</button>
    </div>`;
  },
  // A field of the selection bar was committed: it goes to every roof in scope it applies to.
  _field(f) {
    const k = f.dataset.sf, def = this._fields.find(x => x[0] === k); if (!def) return;
    const raw = f.value.trim(), n = parseFloat(raw);
    let v;
    if (k === 'maxModules') v = Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
    else if (k === 'gcr') { if (!Number.isFinite(n)) return; v = Math.max(0.1, Math.min(0.9, n)); }
    else { if (!Number.isFinite(n)) return; v = k === 'azimuth' ? ((n % 360) + 360) % 360 : Math.max(0, k === 'panelGap' ? Math.min(200, n) : n); }
    this._apply({ [k]: v }, def[3]);
  },
  _apply(patch, ok) {
    const sc = this._scope(), had = sc.roofs.some(r => r.array && (!ok || ok(r)));
    RoofEditor._applyScope(patch, ok);
    if (had && typeof PlanSolarArray !== 'undefined') PlanSolarArray._queue();            // the single line follows the layout
    this.render();
  },

  // ── The Roofs list (left panel) ──
  _listEl: null,
  mountList(host) { this._listEl = host; this._renderList(); },
  _renderList() {
    const el = this._listEl; if (!el || !el.isConnected || !this.shown()) return;
    const esc = this._esc, roofs = PlanSolar.roofs().filter(r => r.points && r.points.length >= 3);
    const sw = (r) => { const on = r.use !== false; return `<button type="button" class="pf-sw" role="switch" aria-checked="${on}" data-sr-use="${esc(r.id)}" aria-label="${esc(r.name)} ${on ? 'in the calculation' : 'left out'}"><span></span></button>`; };
    const row = (r) => {
      const lay = r.array && typeof PlanSolarArray !== 'undefined' ? PlanSolarArray.layout(r) : null;
      const aisles = (r.aisles || []).length, parts = [RoofPlanes.LABELS[r.shape] || r.shape];
      if (r.shape === 'gable' && typeof RoofEditor !== 'undefined') parts.push('ridge ' + RoofEditor.lineName(PlanSolar.ridgeBearing(r) - PlanSolar.northAngle()));
      else if (r.shape === 'mono') parts.push('faces ' + PlanSolar.compass(+r.azimuth || 0));
      else if (r.shape === 'ground') parts.push(PlanSolarGround.tracker(r) ? 'tracker' : 'fixed ' + PlanSolarGround.num(r, 'tilt') + '° ' + PlanSolar.compass(+r.azimuth || 0));
      parts.push(r.array ? (lay && !lay.pending ? lay.n + ' panels' : 'array') : 'no array');
      if (aisles) parts.push(aisles + (aisles === 1 ? ' aisle' : ' aisles'));
      if ((r.keepouts || []).length) parts.push('keep-out');
      const picked = PlanSolar.sel.has(r.id);
      return `<div class="pf-rowx${picked ? ' sel' : ''}${r.use === false ? ' out' : ''}"><button type="button" class="pf-rowmain" data-sr-pick="${esc(r.id)}" aria-pressed="${picked}"><svg class="pf-glyph" viewBox="0 0 18 18" aria-hidden="true"><rect x="3" y="3" width="12" height="12" rx="2.5" fill="#d9822b" fill-opacity=".25" stroke="#d9822b" stroke-width="1.6"/></svg><span class="pf-two"><span class="pf-rname">${esc(r.name)}</span><span>${esc(parts.join(' · '))}</span></span></button>${sw(r)}</div>`;
    };
    const top = el.querySelector('.pf-body') ? el.querySelector('.pf-body').scrollTop : 0;
    const tot = typeof PlanSolarArray !== 'undefined' ? PlanSolarArray.totals() : { n: 0 }, inN = roofs.filter(r => r.use !== false).length;
    const body = `<div class="pf-btnrow" style="margin-bottom:8px"><button type="button" class="pf-btn pf-sm" data-sr="all">Include all</button><button type="button" class="pf-btn pf-sm" data-sr="arrays">With arrays only</button></div>`
      + (roofs.length ? roofs.map(row).join('') : '<div class="pf-empty">No roofs yet. Use <b>Detect roof</b> or <b>Draw</b> in the toolbar.</div>');
    el.innerHTML = PlanUI._frame('Roofs', { count: roofs.length, right: '<span class="pf-aux">In calc</span>', tight: true, body,
      footer: `<div class="pf-aux">${tot.n.toLocaleString()} panels · ${inN} of ${roofs.length} roofs in</div><div class="pf-btnrow"><button type="button" class="pf-btn" data-sb-design="1">Design settings</button><button type="button" class="pf-btn pf-amber" data-sb-report="1">Report</button></div>` });
    const bd = el.querySelector('.pf-body'); if (bd) bd.scrollTop = top;
    if (!el._srBound) {
      el._srBound = true;
      el.addEventListener('click', (e) => {
        if (e.target.closest('[data-sb-design]')) { if (typeof Solar !== 'undefined') Solar.open(); return; }
        if (e.target.closest('[data-sb-report]')) { if (typeof SolarReport !== 'undefined') SolarReport.open(); return; }
        const sw = e.target.closest('[data-sr-use]'), pk = e.target.closest('[data-sr-pick]'), bt = e.target.closest('[data-sr]');
        const all = PlanSolar.roofs().filter(r => r.points && r.points.length >= 3);
        if (sw) { const r = all.find(x => x.id === sw.dataset.srUse); if (r) PlanSolar.setUse([r.id], r.use === false); return; }
        if (pk) { if (e.shiftKey) PlanSolar.toggleSelect(pk.dataset.srPick); else PlanSolar.selectRoofs([pk.dataset.srPick]); return; }
        if (bt && bt.dataset.sr === 'all') PlanSolar.setUse(all.map(r => r.id), true);
        else if (bt && bt.dataset.sr === 'arrays') { PlanSolar.setUse(all.filter(r => !r.array).map(r => r.id), false); PlanSolar.setUse(all.filter(r => r.array).map(r => r.id), true); }
      });
    }
  },

  _toast(m) { if (typeof UI !== 'undefined' && UI.toast) UI.toast(m, 'info', 3000); },

  _do(k) {
    if (k === 'v2') return this.view('2d');
    if (k === 'vs') return this.view('split');
    if (k === 'v3') return this.view('3d');
    if (k === 'vr') return this.view('report');
    if (k === 'report') return this.view('report');
    if (k === 'fit') { if (typeof PlanEngine !== 'undefined') PlanEngine.zoomFit(); return; }
    if (k === 'aisles') { this._menu = !this._menu; this._smenu = false; this._alignOpen = false; this.render(); return; }
    if (k === 'stations') { this._smenu = !this._smenu; this._menu = false; this._alignOpen = false; this.render(); return; }
    if (k.startsWith('mount:')) { this._apply({ mount: k.slice(6) }, r => r.shape === 'ground'); return; }
    if (k === 'align') { this._alignOpen = !this._alignOpen; this._menu = false; this.render(); return; }
    if (k === 'design') { if (typeof Solar !== 'undefined') Solar.open(); return; }
    if (k === 'steps') { this._stepsOpen = !this._stepsOpen; this.render(); return; }
    if (k.startsWith('site:')) { Solar.set('siteType', k.slice(5)); this.render(); return; }
    if (k === 'pvsld') { try { Solar.placePv(); this._toast('The PV array is on the single line.'); } catch (e) { this._toast('Size the array first: ' + (e.message || e)); } return; }
    if (k.startsWith('step:')) { this.goStep(k.slice(5)); return; }
    if (k === 'more') { RoofEditor.tab = 'detail'; RoofEditor.renderPanel(); const h = RoofEditor._host(); if (h) { h.scrollTop = 0; const f = h.querySelector('summary, button, input'); if (f) f.focus(); } return; }
    if (k === 'use') { const sc = this._scope(), ids = sc.roofs.map(r => r.id); PlanSolar.setUse(ids, !sc.roofs.every(r => r.use !== false)); return; }
    if (k.startsWith('shape:')) { this._apply({ shape: k.slice(6) }); return; }
    if (k.startsWith('al:')) { this._alignOpen = false; this._apply({ modAlign: k.slice(3) }); return; }
    if (k.startsWith('ridge:')) {                                                // every roof in scope that has a ridge to turn
      const rs = this._scope().roofs.filter(r => PlanSolar._turnable(r)); if (!rs.length) return;
      for (const r of rs) { if (k === 'ridge:long') PlanSolar.setRidge(r, PlanSolar.longSide(r)); else PlanSolar.turnRidge(r); r.slopeOk = true; }
      PlanSolar.afterSlopeEdit(rs.find(r => r.array) || rs[0]); if (rs.some(r => r.array) && typeof PlanSolarArray !== 'undefined') PlanSolarArray._queue();
      this.render(); return;
    }
    if (k.startsWith('orient:')) { this._apply({ modOrient: k.slice(7) }); return; }
    this._menu = false; this._smenu = false;
    this.pick(k);
  },

  pick(key) {
    const set = (id, opts) => PlanTools.set(id, Object.assign({ type: id }, opts || {}));
    const d3 = this.is3d();
    if (key === 'select') { if (d3) RoofEditor.setTool('select'); else PlanTools.set('select'); }
    else if (key === 'roof') set('roofdetect');
    else if (key === 'draw') { set('roofdetect'); if (typeof PlanRoomDetect !== 'undefined') { PlanRoomDetect.mode = 'draw'; PlanRoomDetect.draft = null; if (typeof PlanMarkup !== 'undefined') PlanMarkup.refreshProps(); } }
    else if (key === 'keepout') set('roofkeepout');
    else if (key === 'place') set('solararray');
    else if (key === 'ground') set('solarground');
    else if (key === 'station' || key === 'stationmv') set('solarstation', { kind: key === 'stationmv' ? 'mv' : 'inv' });
    else if (key === 'spot') set('solarspot');
    else if (key === 'editor') set('roofedit');
    else if (this._aisle(key)) set('solaraisle', { mode: key });
    if (d3 && typeof Roof3D !== 'undefined' && key !== 'editor') Roof3D.setTool(this._aisle(key) ? 'aisle' : 'select', this._aisle(key) ? key : undefined);   // the 3D view follows the toolbar
    this.render();
  },

  // 2D = the plan alone, Split = the Roof editor (the plan beside a live 3D view), 3D = that with the plan hidden. The armed tool carries over.
  async view(v) {
    const k = this.key(), main = document.getElementById('plan-main');
    if (v === 'report') { if (typeof SolarReport !== 'undefined') await SolarReport.open(); this.render(); return; }
    if (typeof SolarReport !== 'undefined' && SolarReport.on) SolarReport.close();
    if (v === '2d') { if (this.is3d()) RoofEditor.close(); }
    else {
      if (!this.is3d()) await RoofEditor.open();
      if (main) main.classList.toggle('re-only3d', v === '3d');
      if (typeof PlanEngine !== 'undefined' && PlanEngine.resize) setTimeout(() => PlanEngine.resize(), 0);
      if (typeof Roof3D !== 'undefined' && Roof3D.view && Roof3D.view.resize) setTimeout(() => Roof3D.view.resize(), 0);
    }
    if (this._aisle(k)) this.pick(k);
    this.render();
  },
};

if (typeof module !== 'undefined' && module.exports) module.exports = SolarBar;
