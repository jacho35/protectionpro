/* ProtectionPro — RoofEditor: the Plan tab's roof editor. The plan and a live 3D view sit side by side; both edit the
 * same roofs (`planMarkup.settings.solar.roofs`, see plan-solar.js).
 *
 * Layout (a dock inside #plan-main while `on`): a vertical tool palette (Select, Footprint, Push/pull, Ridge, Planes,
 * Transform, Objects) · the plan · the 3D view (named views, shade preview, Use in Solar PV Design) · the properties
 * column, and a status bar under the plan: the typed value (Enter applies it to what the tool is doing), the X / Y / Z
 * axis lock and the snap. Opened from the Solar toolbar (Roof editor, or 3D) or Solar PV Design › View in 3D.
 *
 * The tools: Select is the plan's own (corners drag, Shift-click adds one, Alt-click or double-click removes one);
 * Footprint is the plan's roof Draw mode, in the plan or on the ground in 3D, a typed length places the next corner, Enter
 * closes it and the new roof goes straight to Push/pull; Push/pull, Ridge, Planes, Transform and Objects are `Roof3D` tools
 * (handles, a gizmo, picks) with the plan's `roofedit` tool picking roofs and placing objects there.
 * The 3D scene, picks, gizmo and typed values live in roof3d.js; the geometry in roof-planes.js. Changes come back
 * through PlanSolar, and a change made anywhere (the plan, undo, the Solar modal) is noticed on the next plan redraw.
 */
const RoofEditor = {
  on: false,
  TOOLS: [
    ['select', 'Select', 'V', 'M5 3 L5 18 L9.5 14 L13 21 L15.5 20 L12 13 L18 13 Z',
      'Click a roof, plane, edge or object. Shift-click an edge adds a corner, Alt-click a corner removes it, double-click does either. Drag a corner to move it. Drag the body of a roof to move the whole roof; Shift-click adds more roofs, or drag a box round several, and they move together without changing shape.', 'Length'],
    ['footprint', 'Draw', 'D', 'M4 18 L4 7 L12 4 L20 9 L18 19 Z',
      'Click corners on the plan or on the ground in 3D. Type a length and press Enter to place the next corner exactly. Enter closes the footprint, Backspace takes a corner back.', 'Length'],
    ['pushpull', 'Push/pull', 'P', 'M4 16 L12 20 L20 16 L12 12 Z M12 12 V3 M9 6 L12 3 L15 6',
      'Drag the blue handle up to set the eave height. Type 3.2 and Enter to set it exactly. The walls grow with it.', 'Height'],
    ['ridge', 'Pitch', 'H', 'M3 17 L12 8 L21 17 M12 8 m-2 0 a2 2 0 1 0 4 0 a2 2 0 1 0 -4 0',
      'Drag the ridge handle up to change the pitch (a pyramid: the apex height). Type a pitch and Enter to set it exactly.', 'Pitch'],
    ['planes', 'Planes', 'F', 'M4 18 L10 5 L20 9 L16 20 Z M10 5 L16 20',
      'Click a face to select it. Pick the roof type below (gable, hip, mono-pitch, pyramid, cross-gable, flat), a lean-to, and which planes carry modules.', 'Pitch'],
    ['transform', 'Transform', 'G', 'M12 3 V21 M3 12 H21 M9 6 L12 3 L15 6 M9 18 L12 21 L15 18 M6 9 L3 12 L6 15 M18 9 L21 12 L18 15',
      'Move, turn or scale the selected roof or object. Drag an arrow to lock to that axis, or type a value and press Enter.', 'Distance'],
    ['keepout', 'Keep-out', 'K', 'M4 5 H20 V19 H4 Z M4 19 L20 5 M4 12 L12 5 M12 19 L20 12',
      'Click the corners of an area of a roof the modules must avoid. Enter or the first corner closes it, Backspace takes a corner back. Drag its corners with Select.', 'Length'],
    ['object', 'Objects', 'O', 'M12 3 L20 7.5 V16.5 L12 21 L4 16.5 V7.5 Z M4 7.5 L12 12 L20 7.5 M12 12 V21',
      'Pick an object below, then click a roof plane. It sits on the plane, snaps to the grid and shades the modules around it.', 'Height'],
  ],
  LEANS: [['none', 'None', null], ['A', 'Shallow, north', { side: 'front', kind: 'under', depth: 3, pitch: 8 }],
    ['B', 'Catslide', { side: 'front', kind: 'catslide', depth: 3 }], ['C', 'East end', { side: 'end', kind: 'under', depth: 3, pitch: 11 }],
    ['D', 'Steeper, north', { side: 'front', kind: 'under', depth: 3, pitch: 20 }]],

  // The roof's maintenance aisles, each with a Remove button (they are added with the Aisles tool).
  _aisleRows(roof) {
    if (PlanSolar.usesPlanes(roof)) return '<div class="re-note">Maintenance aisles are for flat roofs, and for gables with panels on the front plane only.</div>';
    const list = PlanSolar.aislesOf(roof).slice().sort((a, b) => a.axis === b.axis ? a.after - b.after : (a.axis === 'row' ? -1 : 1));
    return list.map(a => `<div class="re-objh"><span>Aisle ${a.axis === 'row' ? 'between rows' : 'between columns'} ${a.after} and ${a.after + 1}</span><button type="button" class="re-btn" data-re-aisle-rm="${escHtml(a.axis)}:${escHtml(a.after)}" aria-label="Remove the aisle ${a.axis === 'row' ? 'between rows' : 'between columns'} ${escHtml(a.after)} and ${escHtml(a.after + 1)}">Remove</button></div>`).join('')
      + '<div class="re-note">Add or remove aisles with the Row aisle, Column aisle and Remove aisle tools in the Solar toolbar.</div>';
  },
  _esc(x) { return String(x).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch])); },
  _def(id) { return this.TOOLS.find(t => t[0] === id) || this.TOOLS[0]; },

  // ── Open / close ──
  _build() {
    if (document.getElementById('re-dock')) return;
    const main = document.getElementById('plan-main'), col = main && main.querySelector('.plan-stage-col');
    if (!main || !col) return;
    const tools = document.createElement('div');
    tools.id = 're-tools'; tools.className = 're-tools'; tools.hidden = true; tools.setAttribute('role', 'toolbar'); tools.setAttribute('aria-label', 'Roof editor tools');
    tools.innerHTML = this.TOOLS.map(t => `<button type="button" class="re-tool" data-re-tool="${escHtml(t[0])}" aria-label="${escHtml(t[1])}, ${escHtml(t[2])}" title="${escHtml(t[1])} (${escHtml(t[2])})"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="${escHtml(t[3])}"/></svg><span>${t[1]}</span></button>`).join('');
    main.insertBefore(tools, col);
    const dock = document.createElement('section');
    dock.id = 're-dock'; dock.className = 're-dock'; dock.hidden = true; dock.setAttribute('aria-label', 'Roof 3D view and properties');
    dock.innerHTML = `<div class="re-head">
        <div class="re-title"><b id="re-name">3D</b><span title="Double-click a roof or object to focus it (empty space: show everything). Arrow keys nudge the picked roof or object: 5 cm, Shift 50 cm, Alt 1 cm. The cube in the corner jumps to a side.">orbit: drag · pan: right-drag · zoom: wheel</span></div>
        <div class="re-views" role="group" aria-label="Named views">${[['top', 'Top'], ['north', 'From north'], ['east', 'From east'], ['iso', 'Iso']].map(v => `<button type="button" class="re-btn" data-re-view="${escHtml(v[0])}">${v[1]}</button>`).join('')}</div>
        <button type="button" class="re-btn" id="re-close" aria-label="Close the roof editor" title="Close the roof editor">✕</button>
      </div>
      <div class="re-body"><div id="re-view" class="re-view"></div><aside id="re-panel" class="re-panel" aria-label="Roof properties"></aside></div>
      <div id="re-msg" class="re-msg" role="status"></div>`;
    main.insertBefore(dock, col.nextSibling);
    const status = document.createElement('div');
    status.id = 're-status'; status.className = 're-status'; status.hidden = true;
    status.innerHTML = `<label for="re-vcb" id="re-vcb-l">Length</label><input id="re-vcb" type="text" inputmode="decimal" autocomplete="off" aria-describedby="re-vcb-h"><span id="re-vcb-h" class="re-hint">Type a value, Enter to apply</span>
      <span class="re-sp"></span><span class="re-hint">Lock axis</span>
      ${['x', 'y', 'z'].map(a => `<button type="button" class="re-btn re-axis" data-re-axis="${a}" aria-pressed="false" aria-label="Lock to the ${a.toUpperCase()} axis">${a.toUpperCase()}</button>`).join('')}
      <span class="re-hint">Snap: 5 cm · corners · edges · roof planes</span>`;
    dock.appendChild(status);                                                    // under the 3D view, so it is there in Split and in 3D alone
    tools.addEventListener('click', (e) => { const b = e.target.closest('[data-re-tool]'); if (b) this.setTool(b.dataset.reTool); });
    dock.addEventListener('click', (e) => this._onClick(e));
    dock.addEventListener('change', (e) => this._onChange(e));
    dock.addEventListener('input', (e) => { if (e.target.id === 're-hour') this._onHour(e.target); });
    status.addEventListener('click', (e) => { const b = e.target.closest('[data-re-axis]'); if (b) this.setAxis(b.dataset.reAxis); });
    status.querySelector('#re-vcb').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { const v = e.target.value; if (Roof3D.applyTyped(v)) { e.target.value = ''; } e.preventDefault(); e.stopPropagation(); }
      else if (e.key === 'Escape') { e.target.value = ''; e.target.blur(); }
      e.stopPropagation();
    });
    for (const el of [tools, dock]) el.addEventListener('keydown', (e) => this._onKey(e));
  },

  async open() {
    // the plan's 3D view: on the tab you are on if it shows the plan (Solar PV, Floor plans / Site plan), else on Solar PV
    if (typeof window.switchWorkspace === 'function' && !['solar', 'plan'].includes(window.activeWorkspace)) window.switchWorkspace('solar');
    this._build();
    const main = document.getElementById('plan-main'); if (!main) return;
    this.on = true;
    main.classList.add('re-on');
    for (const id of ['re-tools', 're-dock', 're-status']) { const el = document.getElementById(id); if (el) el.hidden = false; }
    if (typeof PlanEngine !== 'undefined' && PlanEngine.resize) setTimeout(() => PlanEngine.resize(), 0);
    this._lastIds = new Set(PlanSolar.roofs().map(r => r.id));
    Roof3D.sel = null; Roof3D.axis = ''; Roof3D.gizmo = 'move';
    await Roof3D.mount(document.getElementById('re-view'), {
      onPanel: () => this.renderPanel(), onMessage: (t) => { const m = document.getElementById('re-msg'); if (m) m.textContent = t; },
      onTool: () => this._syncTools(), onBuilt: () => { this._lastSig = this._sig(); },
    });
    this._lastSig = this._sig();
    this.setTool(PlanSolar.roofs().length ? 'select' : 'footprint');
    Roof3D.setView('iso');
    this._syncViews();
    if (typeof SolarBar !== 'undefined') SolarBar.render();
  },
  close() {
    this.on = false;
    const main = document.getElementById('plan-main'); if (main) main.classList.remove('re-on', 're-only3d');
    for (const id of ['re-tools', 're-dock', 're-status']) { const el = document.getElementById(id); if (el) el.hidden = true; }
    Roof3D.unmount();
    if (typeof PlanTools !== 'undefined') PlanTools.set('select');
    if (typeof PlanEngine !== 'undefined' && PlanEngine.resize) setTimeout(() => PlanEngine.resize(), 0);
    if (typeof SolarBar !== 'undefined') SolarBar.render();
  },

  // ── Tools ──
  setTool(id) {
    this.aligning = false;
    const def = this._def(id);
    Roof3D.setTool(id);
    if (id === 'select') PlanTools.set('select');
    else if (id === 'keepout') PlanTools.set('roofkeepout');
    else if (id === 'footprint') { PlanTools.set('roofdetect'); if (typeof PlanRoomDetect !== 'undefined') { PlanRoomDetect.mode = 'draw'; PlanRoomDetect.draft = null; } }
    else PlanTools.set('roofedit');
    const l = document.getElementById('re-vcb-l'); if (l) l.textContent = id === 'transform' ? ({ move: 'Distance', rotate: 'Turn °', scale: 'Scale ×' })[Roof3D.gizmo] : (id === 'ridge' && this._selRoof() && this._selRoof().shape === 'pyramid' ? 'Apex' : def[5]);
    this._syncTools();
    this.renderPanel();
  },
  _syncTools() {
    document.querySelectorAll('#re-tools [data-re-tool]').forEach(b => { const on = b.dataset.reTool === Roof3D.tool; b.classList.toggle('active', on); b.setAttribute('aria-pressed', on ? 'true' : 'false'); });
    document.querySelectorAll('#re-status [data-re-axis]').forEach(b => { const on = Roof3D.axis === b.dataset.reAxis; b.classList.toggle('active', on); b.setAttribute('aria-pressed', on ? 'true' : 'false'); });
  },
  _syncViews() { document.querySelectorAll('#re-dock [data-re-view]').forEach(b => b.classList.toggle('active', b.dataset.reView === Roof3D.viewName)); },
  setAxis(a) { Roof3D.axis = Roof3D.axis === a ? '' : a; this._syncTools(); },
  _selRoof() {
    if (PlanSolar.sel.size === 1) return PlanSolar.roofs().find(r => PlanSolar.sel.has(r.id)) || null;    // one roof picked on the plan is the roof of the panel
    if (!this.on) return null;
    const id = Roof3D._selRoofId(); return id ? Roof3D._roof(id) : null;
  },
  // Where the panel is drawn: the 3D dock's column while the editor is open, else the plan's own properties column.
  _host() { return document.getElementById(this.on ? 're-panel' : 'plan-props'); },

  _onKey(e) {
    if (e.target.matches('input, select, textarea') || e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key.toLowerCase(), t = this.TOOLS.find(x => x[2].toLowerCase() === k);
    if (t) { this.setTool(t[0]); e.preventDefault(); return; }
    if (k === 'x' || k === 'y' || k === 'z') { this.setAxis(k); e.preventDefault(); }
    else if (e.key === 'Escape') { Roof3D.sel = null; this.renderPanel(); if (Roof3D.view) Roof3D.view.redraw(); }
    else if (e.key === 'Delete' && Roof3D.sel && Roof3D.sel.obj) { const r = this._selRoof(); PlanSolar.removeObject(r, Roof3D.sel.obj); Roof3D.sel = { roof: r.id }; this._refresh(); }
  },
  _onClick(e) {
    const t = e.target;
    const tab = t.closest('[data-si-tab]'); if (tab) { this.tab = tab.dataset.siTab; this.renderPanel(); return; }
    const sm = t.closest('summary[data-si-card]'); if (sm) { this._cardOpen[sm.dataset.siCard] = !sm.parentElement.open; return; }     // the state before the click toggles it
    const v = t.closest('[data-re-view]'); if (v) { Roof3D.setView(v.dataset.reView); this._syncViews(); return; }
    if (t.closest('#re-close')) { this.close(); return; }
    if (t.closest('[data-re-northok]')) { PlanSolar.confirmNorth(); this.renderPanel(); return; }
    if (t.closest('#re-use')) { if (typeof Solar !== 'undefined') Solar.open(); return; }
    if (t.closest('#re-shade')) { const b = document.getElementById('re-shade'), on = b.getAttribute('aria-pressed') !== 'true'; b.setAttribute('aria-pressed', on ? 'true' : 'false'); b.classList.toggle('active', on); Roof3D.setShade(on); return; }
    const roof = this._selRoof();
    const rm = t.closest('[data-re-aisle-rm]'); if (rm && roof) { const [ax, af] = rm.dataset.reAisleRm.split(':'); PlanSolar.setAisle(roof, ax, +af, false); PlanSolar._changed(); this._refresh(); return; }
    const g = t.closest('[data-re-gizmo]'); if (g) { Roof3D.gizmo = g.dataset.reGizmo; this.setTool('transform'); return; }
    const add = t.closest('[data-re-add]'); if (add) {
      Roof3D.addType = add.dataset.reAdd;
      if (this.on) this.setTool('object');                                   // in 3D: the Objects tool, on the plan or on a plane
      else { PlanTools.set('roofobject'); this.renderPanel(); }              // on the plan alone: click a roof to drop it
      return;
    }
    const del = t.closest('[data-re-delobj]'); if (del && roof) { PlanSolar.removeObject(roof, del.dataset.reDelobj); Roof3D.sel = { roof: roof.id }; this._refresh(); return; }
    const sh = t.closest('[data-re-shape]'); if (sh && roof) {
      const to = sh.dataset.reShape; PlanSolar.update(roof.id, { shape: to });
      if (to === 'gable') PlanSolar.setRidge(roof, PlanSolar.ridgeBearing(roof));                // a gable starts with its front plane on and a fitting back plane
      PlanSolar.afterSlopeEdit(roof); return;
    }
    const rg = t.closest('[data-re-ridge]'); if (rg && roof) { this.ridgeAction(roof, rg.dataset.reRidge); return; }
    const rp = t.closest('[data-re-plane]'); if (rp && roof) { PlanSolar.togglePlane(roof, rp.dataset.rePlane); return; }
    const ar = t.closest('[data-re-arr]'); if (ar && roof && typeof PlanSolarArray !== 'undefined') {    // the Roof card's Panels section
      const k = ar.dataset.reArr;
      if (k === 'place') PlanSolarArray.place(roof);
      else if (k === 'remove') PlanSolarArray.remove(roof);
      else if (k === 'design' && typeof Solar !== 'undefined') { Solar.open(); return; }
      this.renderPanel(); if (typeof SolarBar !== 'undefined') SolarBar.render(); return;
    }
    const ro = t.closest('[data-re-orient]'); if (ro && roof) { PlanSolar.update(roof.id, { modOrient: ro.dataset.reOrient }); PlanSolar.afterSlopeEdit(roof); return; }
    const ln = t.closest('[data-re-lean]'); if (ln && roof) { const L = this.LEANS.find(x => x[0] === ln.dataset.reLean); this._edit(roof, { lean: L && L[2] ? Object.assign({}, L[2]) : null }); return; }
    const rs = t.closest('[data-re-roof]'); if (rs && e.shiftKey) { PlanSolar.toggleSelect(rs.dataset.reRoof); return; }
    if (rs) { Roof3D.sel = { roof: rs.dataset.reRoof }; this.renderPanel(); if (Roof3D.view) Roof3D.view.redraw(); return; }
    const gm = t.closest('[data-re-gmodalign]'); if (gm) { this._applyScope({ modAlign: gm.dataset.reGmodalign }); return; }
    const gs = t.closest('[data-re-gshape]'); if (gs) { this._applyScope({ shape: gs.dataset.reGshape }); return; }
    const gu = t.closest('[data-re-guse]'); if (gu) { this._applyScope({ use: gu.dataset.reGuse === '1' }); return; }
    const ma = t.closest('[data-re-modalign]'); if (ma && roof) { this._edit(roof, { modAlign: ma.dataset.reModalign }); return; }
    const al = t.closest('[data-re-align]'); if (al && roof) { this.ridgeAction(roof, 'edge'); return; }
    const tl = t.closest('[data-re-tool]'); if (tl) {
      const id = tl.dataset.reTool;
      if (this.on) this.setTool(id);
      else if (id === 'keepout') SolarBar.pick('keepout');                       // on the plan alone the keep-out tool is the plan's own
      else this.open().then(() => this.setTool(id));                            // 3D-only tools open the editor first
      return;
    }
    const gmt = t.closest('[data-re-gmount]'); if (gmt && roof) { this._edit(roof, { mount: gmt.dataset.reGmount }); return; }
    const gtl = t.closest('[data-re-gtool]'); if (gtl) { if (typeof SolarBar !== 'undefined') SolarBar.pick(gtl.dataset.reGtool); return; }
    const dst = t.closest('[data-re-delst]'); if (dst && roof) { roof.stations = (roof.stations || []).filter(x => x.id !== dst.dataset.reDelst); PlanSolarGround._after(roof); return; }
    const gsv = t.closest('[data-re-gsurvey]'); if (gsv) {
      if (gsv.dataset.reGsurvey === 'clear') { PlanSolarGround.setTerrain(null); PlanSolarGround._after(null); return; }
      const ta = this._host() && this._host().querySelector('[data-re-survey]'), st = PlanSolar._store();
      const res = PlanSolarGround.parseSurvey(ta ? ta.value : '', typeof PlanDxfImport !== 'undefined' && PlanDxfImport.list()[0] ? (x, y) => PlanDxfImport.worldOf(PlanDxfImport.list()[0], x, y) : null);
      if (!res.points.length) { if (typeof UI !== 'undefined') UI.toast('No points read. One x, y, z per line.', 'warn', 3500); return; }
      PlanSolarGround.setTerrain(((st && st.terrain && st.terrain.points) || []).concat(res.points));
      if (typeof PlanSolarArray !== 'undefined') PlanSolarArray._layouts.clear();
      PlanSolarGround._after(null);
      if (typeof UI !== 'undefined') UI.toast(res.points.length + ' points added' + (res.bad ? ', ' + res.bad + ' lines skipped' : '') + '.', 'success', 3000);
      return;
    }
    const dk = t.closest('[data-re-delko]'); if (dk && roof) { PlanSolar.removeKeepout(roof, dk.dataset.reDelko); this._refresh(); return; }
    const dr = t.closest('[data-re-delroof]'); if (dr) { PlanSolar.removeRoof(dr.dataset.reDelroof); Roof3D.sel = null; this._refresh(); return; }
  },
  _onChange(e) {
    const el = e.target;
    if (el.id === 're-hour') { this._onHour(el); return; }
    if (el.id === 're-month') { Roof3D.setMonth(el.value).catch(() => {}); return; }
    if (el.dataset.reG) {                                                       // the All roofs section
      const g = this.GLOBAL.find(x => x[0] === el.dataset.reG), n = parseFloat(el.value); if (!g || !Number.isFinite(n)) return;
      this._applyScope({ [g[0]]: g[0] === 'azimuth' ? ((n % 360) + 360) % 360 : Math.max(0, n) }, g[3]); return;
    }
    const k = el.dataset.reF; if (!k) return;
    if (k === 'slope') { PlanSolar.setSlopeShown(el.checked); return; }
    const roof = this._selRoof(); if (!roof && k !== 'north') return;
    const n = parseFloat(el.value);
    if (k === 'north') { PlanSolar.setNorthAngle(n); this._refresh(); return; }
    if (k === 'use') { const pu = Object.assign({}, roof.planeUse || {}); pu[el.dataset.reI] = el.checked; this._edit(roof, { planeUse: pu }); return; }
    if (k === 'high') { const it = Roof3D._item(roof.id), pl = it && it.pls[0]; if (pl) { const { u } = Roof3D.axes(PlanSolar.planAz(roof)), ss = it.base.map(q => q[0] * u[0] + q[1] * u[1]), run = Math.max(...ss) - Math.min(...ss); this._edit(roof, { pitch: Math.round(Math.atan(Math.max(0, n - RoofPlanes.eave(roof)) / Math.max(0.1, run)) * 1800 / Math.PI) / 10 }); } return; }
    if (k.startsWith('lean.')) { const L = Object.assign({ side: 'front', kind: 'under', depth: 3, pitch: 8 }, roof.lean || {}); L[k.slice(5)] = el.type === 'number' ? n : el.value; this._edit(roof, { lean: L }); return; }
    if (k.startsWith('obj.')) { const o = (roof.objects || []).find(x => x.id === el.dataset.reI); if (o) { o[k.slice(4)] = n; PlanSolar._changed(); this._refresh(); } return; }
    if (k === 'name') { this._edit(roof, { name: el.value }); return; }
    if (k === 'note') { this._edit(roof, { note: el.value }); return; }
    if (k === 'maxModules') { this._edit(roof, { maxModules: Number.isFinite(n) && n > 0 ? Math.floor(n) : null }); return; }
    if (k === 'modAlign') { this._edit(roof, { modAlign: el.value }); return; }
    if (k === 'arrayStyle') { PlanSolarArray.setStyle(el.value); return; }
    if (k === 'panelGap') { if (Number.isFinite(n)) this._edit(roof, { panelGap: Math.max(0, Math.min(200, n)) }); return; }
    if (k === 'setback') { if (Number.isFinite(n)) this._edit(roof, { setback: Math.max(0, n) }); return; }
    if (k === 'pitchMode') { this._edit(roof, { pitchMode: el.value }); return; }
    if (k === 'backtrack') { this._edit(roof, { backtrack: !!el.checked }); return; }
    if (k === 'bifacial') { this._edit(roof, { bifacial: el.value.trim() === '' || !Number.isFinite(n) ? null : Math.max(0, Math.min(1, n)) }); return; }
    if (['gcr', 'albedo'].includes(k)) { if (Number.isFinite(n)) this._edit(roof, { [k]: k === 'gcr' ? Math.max(0.1, Math.min(0.9, n)) : Math.max(0, Math.min(1, n)) }); return; }
    if (['tableUp', 'tableAcross'].includes(k)) { if (Number.isFinite(n)) this._edit(roof, { [k]: Math.max(1, Math.round(n)) }); return; }
    if (!Number.isFinite(n)) return;
    this._edit(roof, { [k]: n });
  },
  // All roofs: one place to set the module settings for every roof at once (a field shows blank, "mixed", when the roofs differ).
  GLOBAL: [['tilt', 'Rack tilt (°)', 1, r => r.shape === 'flat'], ['azimuth', 'Azimuth, true (°)', 1, r => !['wings', 'pyramid'].includes(r.shape)],
    ['pitch', 'Pitch (°)', 0.1, r => r.shape !== 'flat'], ['eave', 'Eave height (m)', 0.05, () => true], ['setback', 'Edge setback (m)', 0.05, () => true], ['panelGap', 'Gap between panels (mm)', 5, () => true], ['overhang', 'Overhang (m)', 0.05, r => ['gable', 'hip', 'mono'].includes(r.shape)], ['maxModules', 'Max panels per roof', 1, () => true]],
  // The roofs the selection bar edits: the ones picked (on the plan, in the Roofs list or in 3D), else every roof.
  _scope() {
    const all = PlanSolar.roofs().filter(r => r.points && r.points.length >= 3), picked = all.filter(r => PlanSolar.sel.has(r.id));
    return picked.length ? { roofs: picked, picked: true } : { roofs: all, picked: false };
  },
  // Set fields on every roof of that scope, only where `ok(roof)` allows.
  _applyScope(patch, ok) {
    for (const r of this._scope().roofs) if (!ok || ok(r)) PlanSolar.update(r.id, patch);
    PlanSolar._changed(); this._refresh();
  },
  // The time-of-day slider: the sun and shadows follow it (one request at a time; the latest value wins).
  _onHour(el) {
    const ha = (parseFloat(el.value) - 12) * 15, t = document.getElementById('re-hour-t'); if (t) t.textContent = Roof3D.hourText(ha);
    this._hourWant = ha; if (this._hourBusy) return;
    this._hourBusy = true;
    const go = () => { const w = this._hourWant; return Roof3D.setHour(w).catch(() => {}).then(() => { if (this._hourWant !== w) return go(); this._hourBusy = false; }); };
    go();
  },
  _edit(roof, patch) {
    PlanSolar.update(roof.id, patch); PlanSolar._changed(); this._refresh();
    if (roof.array && typeof PlanSolarArray !== 'undefined') PlanSolarArray._queue();       // the single line follows the layout
  },
  // A change made from the panel or the bar: the 3D view rebuilds when it is open, else the plan and the panel redraw.
  _refresh() {
    if (this.on) { Roof3D.refresh(); return; }
    if (typeof PlanEngine !== 'undefined') PlanEngine.requestDraw({ fg: true });
    this.renderPanel();
  },

  // ── The Roof card (Detail tab, one roof picked): shape, the ridge, the planes that carry panels, portrait / landscape. The ridge and the
  // panels are set apart: turning the ridge never asks for an azimuth, and the planes in use are their own switches. ──
  // `long` | `across` | `turn` | `flip` | `edge` (click an edge on the plan: the ridge runs along it).
  ridgeAction(roof, k) {
    if (k === 'edge') { this.aligning = true; Roof3D.sel = { roof: roof.id }; PlanTools.set('roofridge'); this.renderPanel(); return; }
    if (k === 'long') PlanSolar.setRidge(roof, PlanSolar.longSide(roof));
    else if (k === 'across') PlanSolar.setRidge(roof, PlanSolar.longSide(roof) + 90);
    else if (k === 'turn') PlanSolar.turnRidge(roof);
    else if (k === 'flip') PlanSolar.flipFacing(roof);
    else if (k !== 'ok') return;
    PlanSolar.afterSlopeEdit(roof);
  },
  // 'N–S', 'NE–SW', 'E–W', 'SE–NW' for a line at a true bearing.
  lineName(b) { return ['N–S', 'NE–SW', 'E–W', 'SE–NW'][Math.round(((((+b || 0) % 180) + 180) % 180) / 45) % 4]; },
  _roofCard(roof, g) {
    const esc = this._esc, shape = roof.shape, flat = shape === 'flat', turn = PlanSolar._turnable(roof);
    const sb = (on, attr, label, extra = '') => `<button type="button" class="re-btn${on ? ' active' : ''}" ${attr} aria-pressed="${on}"${extra}>${label}</button>`;
    const num = (k, label, v, step) => `<label class="re-row"><span>${label}</span><input type="number" step="${step}" value="${esc(Math.round(v * 1000) / 1000)}" data-re-f="${k}"></label>`;
    const sec = (n, title, body) => `<div class="rc-sec"><div class="re-lab">${n} · ${title}</div>${body}</div>`;
    let h = '';
    // 1 · Shape
    h += sec(1, 'Roof shape', `<div class="re-seg rc-seg" role="group" aria-label="Roof type">${['gable', 'hip', 'mono', 'flat'].map(x => sb(shape === x, `data-re-shape="${x}"`, RoofPlanes.LABELS[x].replace('Mono-pitch', 'Mono'))).join('')}</div>`
      + (flat ? num('tilt', 'Rack tilt (°)', +roof.tilt || 0, 1) : num('pitch', shape === 'pyramid' ? 'Pitch (°, from the apex)' : 'Pitch (°)', +roof.pitch || 0, 0.5))
      + num('eave', 'Eave height (m)', RoofPlanes.eave(roof), 0.05));
    // 2 · Ridge / high edge / rows
    const north = PlanSolar.northAngle(), rb = PlanSolar.ridgeBearing(roof), ls = PlanSolar.longSide(roof), d = Math.abs(((rb - ls) % 180 + 180) % 180);
    const isLong = Math.min(d, 180 - d) < 1, isAcross = Math.abs(Math.min(d, 180 - d) - 90) < 1;
    const what = shape === 'gable' ? 'Ridge runs' : shape === 'mono' ? 'High edge runs' : flat ? 'Rack rows run' : 'Ridges';
    if (turn) {
      h += sec(2, what, `<div class="rc-now">${this.lineName(rb - north)} <span>(${Math.round(((rb - north) % 180 + 180) % 180)}° true)</span></div>`
        + `<div class="rc-grid">${sb(isLong, 'data-re-ridge="long"', 'Along the long side')}${sb(isAcross, 'data-re-ridge="across"', 'Across (short side)')}`
        + `<button type="button" class="re-btn${this.aligning ? ' active' : ''}" data-re-ridge="edge" aria-pressed="${!!this.aligning}">${this.aligning ? 'Click a roof edge…' : 'Along an edge I pick…'}</button>`
        + `<button type="button" class="re-btn" data-re-ridge="turn">Turn 90°</button>${shape !== 'gable' ? '<button type="button" class="re-btn" data-re-ridge="flip">Face the other way</button>' : ''}</div>`
        + (roof.slopeOk ? '' : `<button type="button" class="re-btn re-primary" data-re-ridge="ok">This looks right</button>`)
        + `<div class="re-note">${shape === 'gable' ? 'Changes the roof. The panels follow the planes ticked below.' : shape === 'mono' ? 'The roof falls away from this edge, toward the side nearer north.' : 'The racks tilt toward the side nearer north.'} You can also drag the round handle by the roof on the plan.</div>`);
    } else h += sec(2, what, `<div class="re-note">A ${esc(RoofPlanes.LABELS[shape] || shape).toLowerCase()} roof takes its ridges from the outline: edit the corners to change it.</div>`);
    // 3 · Panels on
    const lay = roof.array && typeof PlanSolarArray !== 'undefined' ? PlanSolarArray.layout(roof) : null, planes = PlanSolar.usesPlanes(roof);
    const cnt = (name, front) => !lay || lay.pending ? '' : planes ? ((lay.byPlane || {})[name] || 0) + ' panels' : front ? lay.n + ' panels' : '';
    let rows = [];
    if (shape === 'gable') {
      const [F, B] = PlanSolar.gableNames(roof), use = PlanSolar.gableUse(roof), az = +roof.azimuth || 0;
      rows = [[F, use[0], az, cnt(F, true)], [B, use[1], (az + 180) % 360, cnt(B, false)]];
    } else if (g && !flat) rows = RoofPlanes.groups(g.planes).filter(gr => !g.planes[gr.idx[0]].flat).map(gr => { const pl = g.planes[gr.idx[0]]; return [pl.name, !!g.use[gr.idx[0]], pl.trueAz, cnt(pl.name, false)]; });
    const yieldNote = (az) => { const c = Math.cos(az * Math.PI / 180); return c > 0.7 ? 'best yield' : c > 0.2 ? 'good yield' : c > -0.2 ? (Math.sin(az * Math.PI / 180) > 0 ? 'morning sun' : 'afternoon sun') : 'poor yield'; };
    h += sec(3, 'Panels on', flat ? `<div class="re-note">Racks on the whole deck, facing ${Math.round(+roof.azimuth || 0)}° ${PlanSolar.compass(+roof.azimuth || 0)}.</div>`
      : rows.length ? rows.map(([n, on, az, c]) => `<button type="button" class="rc-plane${on ? ' on' : ''}" data-re-plane="${esc(n)}" aria-pressed="${on}"><span class="rc-box" aria-hidden="true">${on ? '✓' : ''}</span><span class="rc-pt"><b>${esc(n)}</b><span>faces ${Math.round(az)}° ${PlanSolar.compass(az)} · ${yieldNote(az)}</span></span><span class="rc-n">${on ? esc(c) : 'off'}</span></button>`).join('')
        + '<div class="re-note">Each plane in use is its own array for the yield. A click on a plane\'s label on the plan does the same.</div>'
      : '<div class="re-note">Set the plan scale to see the planes.</div>');
    // 4 · Panels: the array on this roof (placed or not, count and power) and every setting of its layout.
    const o = PlanSolar.orient(roof), sa = typeof PlanSolarArray !== 'undefined', mx = PlanSolar.maxModules(roof);
    const pv = typeof Solar !== 'undefined' ? Solar.panel(Solar.cfg()) : null, al = roof.modAlign || 'bottom-right';
    const alOpts = ['top', 'center', 'bottom'].flatMap(v => ['left', 'center', 'right'].map(x => v + '-' + x));
    const status = roof.array
      ? `<div class="rc-arr"><b>${lay && !lay.pending ? lay.n + ' panels · ' + lay.kwp.toFixed(1) + ' kWp' : lay && lay.pending ? 'Laying out…' : 'Panels placed'}</b>${pv ? `<span>${esc(pv.name || pv.id)}${/\d\s*W\b/.test(pv.name || '') ? '' : ' (' + esc(pv.w) + ' W)'}</span>` : ''}</div>`
        + `<div class="rc-grid"><button type="button" class="re-btn" data-re-arr="design">Panel type, size, inverter…</button><button type="button" class="re-btn" data-re-arr="remove">Remove the panels</button></div>`
      : `<div class="rc-arr"><b>No panels on this roof yet</b></div><button type="button" class="re-btn re-primary" data-re-arr="place">Place panels on this roof</button>`;
    h += sec(4, 'Panels', status
      + `<div class="re-seg rc-seg" role="group" aria-label="Panel orientation">${sb(o === 'portrait', 'data-re-orient="portrait"', 'Portrait')}${sb(o === 'landscape', 'data-re-orient="landscape"', 'Landscape')}</div>`
      + num('setback', 'Edge setback (m)', +roof.setback || 0, 0.05) + num('panelGap', 'Gap between panels (mm)', PlanSolar.gapMm(roof), 5)
      + `<label class="re-row"><span>Most panels on this roof</span><input type="number" step="1" min="0" value="${mx === Infinity ? '' : mx}" placeholder="no limit" data-re-f="maxModules"></label>`
      + `<label class="re-row"><span>Panels sit at</span><select data-re-f="modAlign">${alOpts.map(v => `<option value="${v}"${al === v ? ' selected' : ''}>${esc((typeof SolarBar !== 'undefined' ? SolarBar.alignLabel(v) : v).replace(/^./, c => c.toUpperCase()))}</option>`).join('')}</select></label>`
      + (sa ? `<label class="re-row"><span>Show on the plan as</span><select data-re-f="arrayStyle"><option value="modules"${PlanSolarArray.style() === 'modules' ? ' selected' : ''}>Each panel</option><option value="block"${PlanSolarArray.style() === 'block' ? ' selected' : ''}>One block with a count</option></select></label>` : '')
      + (turn ? `<details class="rc-more"><summary>Exact facing</summary>${num('azimuth', 'Front faces (° true)', +roof.azimuth || 0, 1)}<div class="re-note">For a roof whose real bearing you know. The ridge runs square to it.</div></details>` : ''));
    return `<div class="rc-card" aria-label="Roof">${h}</div>`;
  },

  // ── The Ground card (a ground-mounted array): mount, tables, row pitch, the site, bifacial; then the cards for the survey, the
  // strings and cables to the stations, and the quantities. Fields write `roof[k]` (PlanSolarGround.DEFAULTS). ──
  _groundCard(roof) {
    const esc = this._esc, G = PlanSolarGround, trk = G.tracker(roof), mode = G.v(roof, 'pitchMode');
    const sb = (on, attr, label) => `<button type="button" class="re-btn${on ? ' active' : ''}" ${attr} aria-pressed="${on}">${label}</button>`;
    const num = (k, label, step, extra = '') => `<label class="re-row"><span>${label}</span><input type="number" step="${step}" value="${esc(Math.round(G.num(roof, k) * 1000) / 1000)}" data-re-f="${k}" ${extra}></label>`;
    const sec = (n, title, body) => `<div class="rc-sec"><div class="re-lab">${n} · ${title}</div>${body}</div>`;
    const sum = G.summary(roof), pv = typeof Solar !== 'undefined' ? Solar.panel(Solar.cfg()) : null, fit = G.terrainFit(roof);
    let h = '';
    h += sec(1, 'Mount', `<div class="re-seg rc-seg" role="group" aria-label="Mount">${sb(!trk, 'data-re-gmount="fixed"', 'Fixed tilt')}${sb(trk, 'data-re-gmount="tracker"', 'Single-axis tracker')}</div>`
      + (trk ? num('trackAxis', 'Axis bearing (° true, 0 = N–S)', 1) + num('trackLimit', 'Rotation limit (±°)', 1, 'min="5" max="90"')
          + `<label class="re-row"><span>Backtracking</span><input type="checkbox" data-re-f="backtrack"${G.v(roof, 'backtrack') !== false ? ' checked' : ''}></label>`
          + '<div class="re-note">The rows turn east to west through the day. With backtracking they turn back early and late so no row shades the next.</div>'
        : num('tilt', 'Rack tilt (°)', 1, 'min="0" max="60"') + num('azimuth', 'Racks face (° true)', 1))
      + num('clearance', trk ? 'Lowest edge at the limit (m)' : 'Lowest edge above the ground (m)', 0.05));
    h += sec(2, 'Tables', num('tableUp', trk ? 'Modules across the axis' : 'Modules up the table', 1, 'min="1" max="6"') + num('tableAcross', 'Modules along the table', 1, 'min="1"')
      + num('tableGap', 'Gap between tables (m)', 0.1) + num('setback', 'Clear strip inside the fence (m)', 0.5)
      + `<div class="re-seg rc-seg" role="group" aria-label="Panel orientation">${sb(PlanSolar.orient(roof) === 'portrait', 'data-re-orient="portrait"', 'Portrait')}${sb(PlanSolar.orient(roof) === 'landscape', 'data-re-orient="landscape"', 'Landscape')}</div>`);
    h += sec(3, 'Row pitch', `<label class="re-row"><span>Set by</span><select data-re-f="pitchMode">${[['gcr', 'Ground cover ratio'], ...(trk ? [] : [['shadefree', 'No shade at the design hour']]), ['fixed', 'A fixed pitch']].map(o => `<option value="${escHtml(o[0])}"${mode === o[0] ? ' selected' : ''}>${o[1]}</option>`).join('')}</select></label>`
      + (mode === 'gcr' || (trk && mode === 'shadefree') ? num('gcr', 'Ground cover ratio', 0.01, 'min="0.1" max="0.9"') : mode === 'fixed' ? num('pitchM', 'Row pitch (m)', 0.1) : '')
      + (sum ? `<div class="re-note">${sum.error ? esc(sum.error) : `Rows every <b>${sum.pitch.toFixed(2)} m</b>, ground cover ratio ${sum.gcr.toFixed(2)}, ${sum.rows} rows.`}</div>` : '')
      + (mode === 'shadefree' && !trk ? '<div class="re-note">The design hour on the winter solstice is set on Solar PV Design. On a surveyed site each row gets its own pitch from the ground behind it.</div>' : ''));
    h += sec(4, 'Ground', (fit ? `<div class="re-note">From the survey: the ground falls <b>${fit.grade}%</b> toward ${Math.round(fit.aspect)}° ${PlanSolar.compass(fit.aspect)}.</div>`
        : num('grade', 'Slope (%)', 0.5, 'min="0" max="40"') + num('aspect', 'Falls toward (° true)', 1))
      + num('maxTableSlope', 'Leave out tables on ground steeper than (%)', 0.5) + num('albedo', 'Ground reflectance (albedo)', 0.05, 'min="0" max="1"')
      + `<label class="re-row"><span>Bifacial factor (blank = the module's${pv && pv.bif ? ', ' + pv.bif : ', none'})</span><input type="number" step="0.05" min="0" max="1" value="${roof.bifacial == null ? '' : esc(roof.bifacial)}" placeholder="${escHtml(pv && pv.bif ? pv.bif : '0')}" data-re-f="bifacial"></label>`
      + '<div class="re-note">A bifacial module also collects the light the ground reflects onto its back: more with a higher clearance and a brighter ground. Albedo: grass 0.2, dry sand 0.3, white gravel 0.4–0.5.</div>');
    const st = roof.array && sum ? `<div class="rc-arr"><b>${sum.modules.toLocaleString()} panels · ${sum.kwp.toFixed(1)} kWp</b><span>${sum.tables} tables of ${esc(sum.table)}${sum.excluded ? ' · ' + sum.excluded + ' left out on steep ground' : ''}</span></div>`
      + `<div class="rc-grid"><button type="button" class="re-btn" data-re-arr="design">Panel type, size, inverter…</button><button type="button" class="re-btn" data-re-arr="remove">Remove the panels</button></div>`
      : roof.array ? '<div class="rc-arr"><b>Laying out…</b></div>' : '<button type="button" class="re-btn re-primary" data-re-arr="place">Lay out the tables</button>';
    h += sec(5, 'Array', st);
    return `<div class="rc-card" aria-label="Ground array">${h}</div>`;
  },
  _groundCards(roof) {
    const esc = this._esc, G = PlanSolarGround, sum = G.summary(roof), T = G.terrainPts().length;
    let h = '';
    h += this._card('terrain', 'Site survey', T || null, `<div class="re-note">${T ? T + ' spot heights. The tables follow the ground and the 3D view shows it.' : 'No survey: the ground is the slope set on the Ground card.'}</div>`
      + `<textarea class="si-note" data-re-survey rows="4" aria-label="Survey points, one x, y, z per line" placeholder="x, y, z  (one point per line)"></textarea>`
      + `<div class="rc-grid"><button type="button" class="re-btn" data-re-gsurvey="add">Add these points</button><button type="button" class="re-btn" data-re-gsurvey="clear"${T ? '' : ' disabled'}>Clear the survey</button></div>`
      + `<button type="button" class="re-btn" data-re-gtool="spot">Click spot heights on the plan</button>`
      + `<div class="re-note">${typeof PlanDxfImport !== 'undefined' && PlanDxfImport.list().length ? 'x and y in the imported drawing\'s coordinates' : 'x and y in metres from the plan\'s origin (x east, y north)'}; z the ground level in metres. Comma, space or tab between them.</div>`);
    const cb = sum && sum.cables, stations = roof.stations || [];
    const stList = stations.map(t => `<div class="re-objh"><span>${esc(t.name || (t.kind === 'mv' ? 'MV station' : 'Inverter station'))}</span><button type="button" class="re-btn" data-re-delst="${esc(t.id)}" aria-label="Delete ${esc(t.name || 'station')}">×</button></div>`).join('');
    h += this._card('strings', 'Strings & cables', cb ? cb.strings : null, (cb ? `<div class="re-note">${cb.strings} strings of ${esc(Solar.cfg().perString)}${cb.left ? ', ' + cb.left + ' modules over' : ''}, run row by row. DC string cable: longest <b>${Math.round(cb.longest)} m</b>, mean ${Math.round(cb.mean)} m one way; ${Math.round(cb.dcTotal).toLocaleString()} m of cable for both poles.${cb.ac.length ? ' AC from the inverter stations to the MV station: ' + Math.round(cb.acTotal).toLocaleString() + ' m of route.' : ''}${cb.stations.some(x => x.auto) ? ' No inverter station is placed, so the runs go to the middle of the array.' : ''}</div>` : '<div class="re-note">Lay out the tables first.</div>')
      + (stList || '') + `<div class="rc-grid"><button type="button" class="re-btn" data-re-gtool="station">Place an inverter station</button><button type="button" class="re-btn" data-re-gtool="stationmv">Place the MV station</button></div>`
      + '<div class="re-note">Runs are measured along the rows and then across them, plus 2 m at each end. The longest run is the one the DC protection and voltage drop are sized for.</div>');
    if (sum) h += this._card('qty', 'Quantities', null, `<div class="re-note">${sum.tables} tables · ${sum.modules.toLocaleString()} modules · ${sum.piles.toLocaleString()} piles (${sum.pilesPerTable} per table)<br>Fence ${Math.round(sum.fenceM).toLocaleString()} m round ${(sum.areaM2 / 10000).toFixed(2)} ha</div><div class="re-note">These go to the Bill of Quantities under Solar PV.</div>`);
    return h;
  },

  // ── Plan side ──
  _sig() {
    const gk = typeof PlanSolarGround !== 'undefined' ? Object.keys(PlanSolarGround.DEFAULTS) : [], st = PlanSolar._store();
    return JSON.stringify([PlanSolar.northAngle(), st && st.terrain ? st.terrain.points.length : 0, PlanSolar.roofs().map(r => [r.id, r.name, r.shape, r.points, r.pitch, r.tilt, r.azimuth, r.setback, r.panelGap, r.aisles, r.eave, r.apex, r.overhang, r.lean, r.planeUse, r.modOrient, r.use, r.array, r.objects, r.modAlign, r.maxModules, r.keepouts, r.stations, gk.map(k => r[k])])]);
  },
  // Called from every plan redraw: a roof changed on the plan (a corner dragged, undo, a new one drawn) updates the 3D view.
  syncFromPlan() {
    if (!this.on) return;
    const sig = this._sig(); if (sig === this._lastSig) return;
    this._lastSig = sig;
    const ids = new Set(PlanSolar.roofs().map(r => r.id)), fresh = [...ids].filter(i => !this._lastIds.has(i));
    this._lastIds = ids;
    if (fresh.length) {                                                       // a roof just drawn: select it, on to Push/pull
      Roof3D.sel = { roof: fresh[0] };
      if (Roof3D.tool === 'footprint') setTimeout(() => this.setTool('pushpull'), 0);
    }
    this._refresh();
  },
  // The selected roof's width and depth on the plan, as dimension lines.
  drawPlan(ctx, zoom) {
    if (!this.on) return;
    this.syncFromPlan();
    const r = this._selRoof(), f = PlanEngine.factor(); if (!r || !f || !r.points || r.points.length < 3) return;
    const xs = r.points.map(p => p.x), ys = r.points.map(p => p.y), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys), u = 1 / zoom, off = 18 * u, t = 5 * u;
    ctx.save();
    ctx.strokeStyle = '#111827'; ctx.fillStyle = '#111827'; ctx.lineWidth = 1 * u; ctx.font = `600 ${12 * u}px sans-serif`; ctx.textAlign = 'center';
    ctx.beginPath(); ctx.moveTo(x0, y1 + off); ctx.lineTo(x1, y1 + off); ctx.moveTo(x0, y1 + off - t); ctx.lineTo(x0, y1 + off + t); ctx.moveTo(x1, y1 + off - t); ctx.lineTo(x1, y1 + off + t); ctx.stroke();
    ctx.fillText(((x1 - x0) * f).toFixed(2) + ' m', (x0 + x1) / 2, y1 + off + 16 * u);
    ctx.beginPath(); ctx.moveTo(x0 - off, y0); ctx.lineTo(x0 - off, y1); ctx.moveTo(x0 - off - t, y0); ctx.lineTo(x0 - off + t, y0); ctx.moveTo(x0 - off - t, y1); ctx.lineTo(x0 - off + t, y1); ctx.stroke();
    ctx.save(); ctx.translate(x0 - off - 6 * u, (y0 + y1) / 2); ctx.rotate(-Math.PI / 2); ctx.fillText(((y1 - y0) * f).toFixed(2) + ' m', 0, 0); ctx.restore();
    ctx.restore();
  },
  // Select tool: the roof under the click becomes the selected roof (properties column + 3D); a click elsewhere leaves it as is.
  pickRoof(pt) {
    const roof = typeof PlanSolarArray !== 'undefined' ? PlanSolarArray.roofAt(pt) : null;
    if (!roof || (Roof3D.sel && Roof3D.sel.roof === roof.id && !Roof3D.sel.obj)) return;
    Roof3D.sel = { roof: roof.id }; this.renderPanel(); if (Roof3D.view) Roof3D.view.redraw(); PlanEngine.requestDraw({ fg: true });
  },
  // A click on the plan with a 3D tool: pick the roof (or object) under it, or drop the chosen object on it.
  planDown(pt) {
    if (PlanSolar.chipAt(pt) && PlanSolar.clickChip(PlanSolar.chipAt(pt).id)) return;                  // the roof's status chip puts it in or out of the calculation
    if (this.aligning) {                                                       // Ridge along an edge: the ridge runs parallel to the clicked roof edge
      const hit = PlanSolar.edgeAt(pt, PlanEngine.view ? PlanEngine.view.zoom : 1), roof = this._selRoof();
      if (hit && !hit.roof.keepout && (!roof || hit.roof.id === roof.id)) {
        PlanSolar.setRidge(hit.roof, PlanSolar.edgeBearing(hit.roof, hit.i)); this.aligning = false; Roof3D.sel = { roof: hit.roof.id };
        if (this.on) this.setTool('select'); else PlanTools.set('select');
        PlanSolar.afterSlopeEdit(hit.roof);
      }
      return;
    }
    const f = PlanEngine.factor(); if (!f) return;
    const zoom = PlanEngine.view ? PlanEngine.view.zoom : 1, tol = 8 / zoom;
    for (const r of PlanSolar.roofs()) for (const o of (r.objects || [])) {
      if (Math.hypot(pt.x - o.x, pt.y - o.y) <= Math.max(tol, Math.max(o.w, o.d) / 2 / f)) { Roof3D.sel = { roof: r.id, obj: o.id }; this.renderPanel(); Roof3D.view && Roof3D.view.redraw(); PlanEngine.requestDraw({ fg: true }); return; }
    }
    const roof = typeof PlanSolarArray !== 'undefined' ? PlanSolarArray.roofAt(pt) : null;
    if (!roof) { Roof3D.sel = null; this.renderPanel(); Roof3D.view && Roof3D.view.redraw(); return; }
    if (Roof3D.tool === 'object') {
      const q = (typeof PlanTools.snap === 'function' ? PlanTools.snap(pt) : pt) || pt;
      const o = PlanSolar.addObject(roof, Roof3D.addType, { x: q.x, y: q.y });
      Roof3D.sel = { roof: roof.id, obj: o.id }; this._refresh(); return;
    }
    Roof3D.sel = { roof: roof.id }; this.renderPanel(); Roof3D.view && Roof3D.view.redraw(); PlanEngine.requestDraw({ fg: true });
  },

  // ── Properties column ──
  // The inspector: Detail (what is rarely changed on the picked roof: planes, objects, keep-outs, aisles, note), Site (north)
  // and Sun (time of day, shade preview). Everything tuned per roof is in the Solar toolbar's selection bar.
  tab: 'detail',
  _cardOpen: {},
  _card(key, title, count, body) {
    const open = this._cardOpen[key] !== false;
    return `<details class="si-card"${open ? ' open' : ''}><summary data-si-card="${escHtml(key)}"><span>${title}</span>${count != null ? `<span class="si-count">${count}</span>` : ''}</summary><div class="si-body">${body}</div></details>`;
  },
  // The object type being placed on the plan (the roofobject tool is armed), else the 3D Objects tool's, else ''.
  _placing() {
    if (typeof PlanTools !== 'undefined' && PlanTools.active && PlanTools.active.id === 'roofobject') return Roof3D.addType;
    return this.on && Roof3D.tool === 'object' ? Roof3D.addType : '';
  },
  _bindHost(host) {
    if (host._riBound) return; host._riBound = true;
    host.addEventListener('click', (e) => { if (host.id === 'plan-props' || !this._inDock(host)) this._onClick(e); });
    host.addEventListener('change', (e) => { if (host.id === 'plan-props') this._onChange(e); });
    host.addEventListener('input', (e) => { if (e.target.id === 're-hour' && !this._inDock(host)) this._onHour(e.target); });
  },
  _inDock(host) { return !!host.closest('#re-dock'); },
  renderPanel() {
    const host = this._host(); if (!host) return;
    if (!this.on && !(typeof PlanMarkup !== 'undefined' && PlanMarkup.mode === 'solar' && PlanMarkup.context === 'plan')) return;
    this._bindHost(host);
    if (this.on && Roof3D.sel && Roof3D.sel.roof && !(PlanSolar.sel.size === 1 && PlanSolar.sel.has(Roof3D.sel.roof))) {      // a roof picked in 3D is the picked roof on the plan too
      PlanSolar.sel = new Set([Roof3D.sel.roof]); if (typeof PlanEngine !== 'undefined') PlanEngine.requestDraw({ fg: true });
    }
    if (typeof SolarBar !== 'undefined') SolarBar.render();
    const esc = this._esc, roof = this._selRoof(), it = roof && this.on && Roof3D._item(roof.id), sc = this.on ? Roof3D.scene : null;
    const nm = document.getElementById('re-name'); if (nm) nm.textContent = roof ? roof.name : '3D';
    const btn = (on, attr, label, cls = '') => `<button type="button" class="re-btn ${escHtml(cls)}${on ? ' active' : ''}" ${attr} aria-pressed="${on}">${label}</button>`;
    const num = (k, label, v, step, extra = '') => `<label class="re-row"><span>${label}</span><input type="number" step="${step || 'any'}" value="${esc(Math.round(v * 1000) / 1000)}" data-re-f="${k}" ${extra}></label>`;
    const tabs = [['detail', 'Detail'], ['site', 'Site'], ['sun', 'Sun']];
    let h = `<div class="si-tabs" role="tablist" aria-label="Inspector">${tabs.map(t => `<button type="button" role="tab" class="si-tab${this.tab === t[0] ? ' on' : ''}" aria-selected="${this.tab === t[0]}" data-si-tab="${escHtml(t[0])}">${t[1]}</button>`).join('')}</div><div class="si-pane">`;
    if (this.tab === 'site') {
      h += `<div class="re-sec"><div class="re-lab">Site orientation</div>${num('north', 'True north, clockwise from plan up (°)', PlanSolar.northAngle(), 1)}<label class="re-row"><span>Slope arrows on the plan</span><input type="checkbox" data-re-f="slope"${PlanSolar.slopeShown() ? ' checked' : ''}></label>${PlanSolar.northSet() ? '' : '<button type="button" class="re-btn re-primary" data-re-northok="1">The plan is drawn north up</button>'}<div class="re-note">Plane azimuths and the solar calculation use true north, so set this when the site plan is turned. The ground arrow marked N in 3D, and the arrow on the plan, point at true north; you can also drag the plan's arrow.</div></div>`;
    } else if (this.tab === 'sun') {
      if (this.on) {
        const shade = Roof3D.shadePreview !== false;
        h += `<div class="re-sec"><div class="re-lab">Date and time of day</div><div class="re-row"><select id="re-month" aria-label="Sun date" style="width:100%">${['Winter solstice (design day)','January','February','March','April','May','June','July','August','September','October','November','December'].map((n, i) => `<option value="${i}"${(Roof3D.month || 0) === i ? ' selected' : ''}>${n}</option>`).join('')}</select></div><div class="re-row"><input type="range" id="re-hour" min="5" max="19" step="0.25" value="${12 + (Roof3D.hourAngle || 0) / 15}" aria-label="Time of day" style="width:150px;text-align:left"><output id="re-hour-t" for="re-hour">${esc(Roof3D.hourText(Roof3D.hourAngle))}</output></div>
          <div class="re-note">The sun and the shadows in 3D follow the date and the slider: the sun's path changes through the year, so check the months you care about (the yield and the annual shading loss already use every month's sun). Rack rows are spaced for the design hour on Solar PV Design.</div>
          <button type="button" class="re-btn${shade ? ' active' : ''}" id="re-shade" aria-pressed="${shade}">Shade preview</button></div>`;
      } else h += `<div class="re-note">Open <b>Split</b> or <b>3D</b> in the toolbar to move the sun and see the shadows on the roofs.</div>`;
    } else {
      h += `<div class="re-note si-lead">${roof ? 'The roof\'s shape and slope, the planes that carry panels and how the panels sit. Several roofs at once: pick them and use the bar above.' : 'Pick a roof to set its shape, its ridge and where the panels go.'}</div>`;
      if (this.on) {
        const def = this._def(Roof3D.tool);
        h += `<div class="re-card"><b>${esc(def[1])}</b><div>${esc(def[4])}</div></div>`;
        if (Roof3D.tool === 'transform') h += `<div class="re-sec"><div class="re-lab">Gizmo mode</div><div class="re-seg">${[['move', 'Move'], ['rotate', 'Rotate'], ['scale', 'Scale']].map(g => btn(Roof3D.gizmo === g[0], `data-re-gizmo="${g[0]}"`, g[1])).join('')}</div></div>`;
        if (Roof3D.tool === 'object') h += `<div class="re-sec"><div class="re-lab">Pick, then click a roof plane</div><div class="re-chips" role="group" aria-label="Object to place">${Object.entries(PlanSolar.OBJECT_TYPES).map(([k, t]) => btn(Roof3D.addType === k, `data-re-add="${k}"`, esc(t.label))).join('')}</div></div>`;
      }
      if (!roof) {
        const n = PlanSolar.sel.size;
        h += `<div class="re-note">${sc && sc.empty ? 'No roofs yet. Use <b>Detect roof</b> or <b>Draw</b> in the toolbar, or <b>Draw</b> in 3D.' : n > 1 ? n + ' roofs are picked: set their shared values in the bar above. Pick one roof to see its planes, objects and keep-outs.' : 'Click a roof on the plan, in 3D or in the Roofs list to see its planes, objects, keep-outs and aisles.'}</div>`;
      } else {
        const g = PlanSolar.planesOf(roof), isFlat = roof.shape === 'flat', eave = RoofPlanes.eave(roof);
        const nPl = g && !isFlat ? RoofPlanes.groups(g.planes).length : null;
        let pb = '';
        pb += `<div class="re-seg" role="group" aria-label="More roof types">${['pyramid', 'wings'].map(x => btn(roof.shape === x, `data-re-shape="${x}"`, RoofPlanes.LABELS[x])).join('')}</div>`;
        if (['gable', 'hip', 'mono'].includes(roof.shape)) pb += num('overhang', 'Overhang (m)', +roof.overhang || 0, 0.05);
        if (roof.shape === 'pyramid') pb += num('apex', 'Apex height above eave (m)', +roof.apex || 1.8, 0.05);
        if (roof.shape === 'mono' && it) { const { u } = Roof3D.axes(PlanSolar.planAz(roof)), ss = it.base.map(q => q[0] * u[0] + q[1] * u[1]); pb += num('high', 'High eave (m)', eave + Math.tan((+roof.pitch || 0) * Math.PI / 180) * (Math.max(...ss) - Math.min(...ss)), 0.05); }
        if (!isFlat && roof.shape !== 'wings') {
          const L = roof.lean && +roof.lean.depth > 0 ? roof.lean : null, cur = !L ? 'none' : (this.LEANS.find(x => x[2] && x[2].side === L.side && x[2].kind === L.kind && Math.abs((+x[2].pitch || 0) - (+L.pitch || 0)) < 0.5) || ['none'])[0];
          pb += `<div class="re-lab" style="margin-top:6px">Lean-to</div><div class="re-chips" role="group" aria-label="Lean-to option">${this.LEANS.map(x => btn(cur === x[0], `data-re-lean="${x[0]}"`, (x[0] === 'none' ? '' : x[0] + ' · ') + esc(x[1]))).join('')}</div>`
            + (L ? `${num('lean.depth', 'Depth (m)', +L.depth, 0.1)}${L.kind === 'catslide' ? '' : num('lean.pitch', 'Lean-to pitch (°)', +L.pitch >= 0 ? +L.pitch : 8, 0.5)}<label class="re-row"><span>Side</span><select data-re-f="lean.side">${[['front', 'Facing side'], ['back', 'Back'], ['end', 'End (+)'], ['end2', 'End (−)']].map(o => `<option value="${escHtml(o[0])}"${L.side === o[0] ? ' selected' : ''}>${o[1]}</option>`).join('')}</select></label>` : '<div class="re-note">Needs a rectangular footprint.</div>');
        }
        if (roof.shape === 'wings') pb += '<div class="re-note">A cross-gable needs an L, T or U outline with straight, axis-aligned edges. The longest wing is the main one; the others stop at its ridge.</div>';
        h += `<div class="si-roofname">${esc(roof.name)}</div>`;
        if (roof.shape === 'ground') h += this._groundCard(roof) + this._groundCards(roof);
        else {
          h += this._roofCard(roof, g);
          h += this._card('planes', 'More roof shapes', nPl != null ? nPl : 1, pb);
        }
        const objs = (roof.objects || []).map(o => `<div class="re-obj${this.on && Roof3D.sel && Roof3D.sel.obj === o.id ? ' sel' : ''}"><div class="re-objh"><span>${esc((PlanSolar.OBJECT_TYPES[o.type] || { label: o.type }).label)}</span><button type="button" class="re-btn" data-re-delobj="${esc(o.id)}" aria-label="Delete ${esc(o.type)}">×</button></div>
          ${['w', 'd', 'h', 'rot'].map(k => `<label class="re-row"><span>${{ w: 'Width (m)', d: 'Depth (m)', h: 'Height (m)', rot: 'Turn (°)' }[k]}</span><input type="number" step="any" value="${esc(Math.round(+o[k] * 1000) / 1000)}" data-re-f="obj.${k}" data-re-i="${esc(o.id)}"></label>`).join('')}</div>`).join('');
        h += this._card('objects', 'Objects', (roof.objects || []).length, (objs || '<div class="re-note">None.</div>') + `<div class="re-lab" style="margin-top:4px">Add one: pick, then click a roof</div><div class="re-chips" role="group" aria-label="Object to place">${Object.entries(PlanSolar.OBJECT_TYPES).map(([k, t]) => btn(this._placing() === k, `data-re-add="${k}"`, esc(t.label))).join('')}</div><div class="re-note">The same objects show on the plan and in 3D. Drag one on the plan to move it. They feed the shading, so a vent beside the array changes the result.</div>`);
        const kos = (roof.keepouts || []).map((k, i) => `<div class="re-objh"><span>Keep-out ${i + 1}</span><button type="button" class="re-btn" data-re-delko="${esc(k.id)}" aria-label="Delete keep-out ${i + 1}">×</button></div>`).join('');
        h += this._card('keepouts', 'Keep-outs', (roof.keepouts || []).length, (kos || '<div class="re-note">None.</div>') + `<button type="button" class="re-btn" data-re-tool="keepout">Draw a keep-out</button><div class="re-note">Modules are not placed on these areas, and they come off the usable area the size calculation uses.</div>`);
        const aisles = PlanSolar.usesPlanes(roof) ? '<div class="re-note">Maintenance aisles are for flat roofs, and for gables with panels on the front plane only.</div>' : this._aisleRows(roof);
        h += this._card('aisles', 'Maintenance aisles', PlanSolar.usesPlanes(roof) ? 0 : PlanSolar.aislesOf(roof).length, num('aisleWidth', 'Width (m)', PlanSolar.aisleWidth(roof), 0.1) + aisles);
        h += this._card('note', 'Note', null, `<textarea class="si-note" data-re-f="note" rows="3" aria-label="Note on ${esc(roof.name)}" placeholder="Source, levels, assumptions…">${esc(roof.note || '')}</textarea>`);
        h += `<div class="re-sec"><button type="button" class="re-btn" data-re-delroof="${esc(roof.id)}">Delete this roof</button></div>`;
      }
    }
    h += '</div>';
    host.innerHTML = h;
  },
};

// Place roof objects on the plan alone (no 3D view open): click a roof and the object sits there, the tool stays armed. Esc stops.
if (typeof PlanTools !== 'undefined') PlanTools.register({
  id: 'roofobject', cursor: 'crosshair',
  cancel() { PlanTools.set('select'); },
  onDown(pt) {
    const roof = typeof PlanSolarArray !== 'undefined' ? PlanSolarArray.roofAt(pt) : null; if (!roof) return;
    const q = (typeof PlanTools.snap === 'function' ? PlanTools.snap(pt) : pt) || pt;
    const o = PlanSolar.addObject(roof, Roof3D.addType || 'vent', { x: q.x, y: q.y });
    if (o) PlanSolar.selectObject({ roof, obj: o });
  },
  onKey(e) { if (e.key === 'Escape') { PlanTools.set('select'); RoofEditor.renderPanel(); return true; } return false; },
});

// Ridge along an edge: click an edge of the roof (the picked one, if one is picked) and its ridge runs parallel to it. Esc stops.
if (typeof PlanTools !== 'undefined') PlanTools.register({
  id: 'roofridge', cursor: 'crosshair',
  cancel() { RoofEditor.aligning = false; PlanTools.set('select'); RoofEditor.renderPanel(); },
  onDown(pt) {
    const hit = PlanSolar.edgeAt(pt, PlanEngine.view ? PlanEngine.view.zoom : 1), one = PlanSolar.sel.size === 1 ? [...PlanSolar.sel][0] : null;
    if (!hit || hit.roof.keepout || (one && hit.roof.id !== one)) return;
    PlanSolar.setRidge(hit.roof, PlanSolar.edgeBearing(hit.roof, hit.i));
    RoofEditor.aligning = false; PlanTools.set('select');
    PlanSolar.afterSlopeEdit(hit.roof);
  },
  onKey(e) { if (e.key === 'Escape') { this.cancel(); return true; } return false; },
});

if (typeof PlanTools !== 'undefined') PlanTools.register({
  id: 'roofedit', cursor: 'crosshair',
  onActivate() { if (!RoofEditor.on) RoofEditor.open(); },
  cancel() { PlanTools.set('select'); },
  onDown(pt) { if (PlanSolar.northHit(pt)) { this._north = true; PlanSolar.dragNorth(pt); return; } RoofEditor.planDown(pt); },
  onMove(pt) { if (this._north) PlanSolar.dragNorth(pt); },
  onUp() { if (this._north) { this._north = false; PlanMarkup.snapshot(); PlanMarkup.markDirty(); RoofEditor.renderPanel(); } },
  onKey(e) { if (e.key === 'Escape') { RoofEditor.aligning = false; Roof3D.sel = null; RoofEditor.renderPanel(); PlanEngine.requestDraw({ fg: true }); return true; } return false; },
});

if (typeof module !== 'undefined' && module.exports) module.exports = RoofEditor;
