/* ProtectionPro — Plan Markup workspace shell.
 *
 * The workspace object (mirrors Retic's lifecycle): builds the DOM, owns the
 * selection + a local JSON-snapshot undo stack (safe — planMarkup holds no
 * image bytes), routes keyboard shortcuts, and glues PlanEngine / PlanTools /
 * PlanImages / PlanUI together. All persistent data lives in
 * AppState.planMarkup (see state.js).
 */

const PlanMarkup = {
  _active: false,
  _undoStack: [],
  _undoIndex: -1,
  _maxUndo: 50,
  selectedIds: new Set(),

  init() {
    this.buildDOM();
    if (typeof SolarBar !== 'undefined') SolarBar.init();
    if (typeof PlanEngine !== 'undefined') PlanEngine.init();
    if (typeof PlanImages !== 'undefined') PlanImages.init();
    const palette = document.getElementById('plan-palette');
    const props = document.getElementById('plan-props');
    if (typeof PlanUI !== 'undefined') {
      PlanUI.init(palette, props);
      PlanUI.bindDomainChange();
      PlanUI.renderPalette();
      PlanUI.renderProps();
    }
    if (typeof PlanTools !== 'undefined') PlanTools.set('select');
    this._bindToolbar();
    this.updateScaleReadout();
    this._snapshot(); // baseline
  },

  // The workspace is in one of three modes, each with its own left panel:
  // Draw (parts), Underlays (imported plans / DXFs + scale), Output (sync,
  // print area, exports). The same canvas is re-hosted by the Lighting tab
  // (context 'lighting'), which brings its own bar.
  mode: 'draw',
  context: 'plan',

  _icon(name) {
    const P = {
      select: '<path d="M3 2l9 5-4 1-2 4z"/>',
      undo: '<path d="M6 9L3 6l3-3"/><path d="M3 6h7a3 3 0 0 1 0 6H8"/>',
      redo: '<path d="M10 9l3-3-3-3"/><path d="M13 6H6a3 3 0 0 0 0 6h2"/>',
      fit: '<path d="M2 6V2h4M14 6V2h-4M2 10v4h4M14 10v4h-4"/>',
      floors: '<path d="M8 2l6 3-6 3-6-3z"/><path d="M2 8l6 3 6-3M2 11l6 3 6-3"/>',
      ruler: '<path d="M1.5 10.5l9-9 4 4-9 9z"/><path d="M4 8l1.5 1.5M6 6l1 1M8 4l1.5 1.5"/>',
      upload: '<path d="M8 11V3M5 6l3-3 3 3M3 13h10"/>',
    };
    return `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[name] || ''}</svg>`;
  },

  buildDOM() {
    const ws = document.getElementById('plan-workspace');
    if (!ws) return;
    const I = (n) => this._icon(n);
    ws.innerHTML = `
      <div id="plan-toolbar" class="plan-toolbar">
        <div class="plan-tb-group plan-mobile-toggle">
          <button class="plan-tb-btn" data-action="toggle-palette" title="Show/hide the side panel" aria-label="Panel">☰<span class="plan-lbl"> Panel</span></button>
          <button class="plan-tb-btn" data-action="toggle-props" title="Show/hide the properties panel" aria-label="Properties">✎<span class="plan-lbl"> Props</span></button>
        </div>
        <div class="plan-modes" role="group" aria-label="Plan mode">
          <button type="button" class="plan-mode-btn active" data-mode="draw" aria-pressed="true" title="Place devices, draw routes and annotate">Draw</button>
          <button type="button" class="plan-mode-btn" data-mode="solar" aria-pressed="false" title="Solar roofs, arrays and maintenance aisles: the solar toolbar and the design parameters" hidden>Solar</button>
          <button type="button" class="plan-mode-btn" data-mode="roads" aria-pressed="false" title="The road sections: what each road is made of, given to roads by selecting them">Roads</button>
          <button type="button" class="plan-mode-btn" data-mode="mv" aria-pressed="false" title="MV networks: each ring or radial in its own colour, the open points, and the minisubs with no MV cable">MV networks</button>
          <button type="button" class="plan-mode-btn" data-mode="underlays" aria-pressed="false" title="Import plans and DXFs, set the scale, move and align them">Underlays</button>
          <button type="button" class="plan-mode-btn" data-mode="output" aria-pressed="false" title="Sync with the other workspaces, set the print area and export">Output</button>
        </div>
        <div class="plan-tb-group">
          <button class="plan-tool-btn active" data-tool="select" title="Select / move (V)" aria-label="Select">${I('select')}<span class="plan-lbl"> Select</span></button>
          <button class="plan-tb-btn plan-icon-btn" data-action="undo" aria-label="Undo" title="Undo (Ctrl+Z)">${I('undo')}</button>
          <button class="plan-tb-btn plan-icon-btn" data-action="redo" aria-label="Redo" title="Redo (Ctrl+Shift+Z)">${I('redo')}</button>
          <button class="plan-tb-btn" data-action="fit" title="Zoom to fit">${I('fit')} Fit</button>
        </div>
        <div class="plan-tb-spacer"></div>
        <div class="plan-tb-group" id="plan-floor-group" style="display:none">
          <label class="plan-tb-field">Floor
            <select id="plan-floor-select" title="Switch the active floor"></select>
          </label>
          <button class="plan-tb-btn" data-action="floors" title="Add, rename, reorder or delete floors">${I('floors')} Floors…</button>
          <button class="plan-tb-btn" data-action="building3d" title="Inspect all floors and electrical services in 3D (read only)">Building 3D</button>
          <button class="plan-tb-btn" data-action="sitewizard" title="Set the site up once: buildings, floors, outdoor areas, fence and ground PV. Every study then reads it">Site wizard…</button>
        </div>
        <label class="plan-tb-field" id="plan-colour-field" hidden title="Paint the cables and kiosks by a Demand result">Colour by
          <select id="plan-colour-select"><option value="off">Type</option><option value="vd">Volt drop</option><option value="load">Cable loading</option></select>
        </label>
        <label class="plan-tb-field" id="plan-layer-field" title="Work on one layer: the others are faded and can't be selected">Show
          <select id="plan-layer-select"></select>
        </label>
        <button class="plan-tb-btn" id="plan-layers-btn" data-action="layers" title="Rename, recolour, hide, lock and edit the contents of the layers">Layers…</button>
        <input type="file" id="plan-file-input" accept="image/png,image/jpeg,image/webp,application/pdf,.dxf,.json,application/json" style="display:none">
      </div>
      <div id="plan-solar-bar" class="plan-solar-bar" hidden></div>
      <div id="plan-main" class="plan-main">
        <aside id="plan-palette" class="plan-palette"></aside>
        <div class="plan-stage-col">
          <div id="plan-stage" class="plan-stage">
            <canvas id="plan-canvas-bg" class="plan-canvas"></canvas>
            <canvas id="plan-canvas-fg" class="plan-canvas" tabindex="0" role="application"
              aria-label="Plan canvas. Use arrow keys to move between placed items when focused; R rotates, Delete removes."></canvas>
            <div id="plan-empty" class="plan-empty" hidden></div>
            <div id="plan-legend" class="plan-legend" hidden></div>
            <button type="button" id="plan-calibrate-btn" class="plan-calibrate-btn" hidden>${I('ruler')}<span>Calibrate plan</span></button>
            <div id="plan-placebar" class="plan-placebar" role="group" hidden></div>
            <div id="plan-action-chip" class="plan-action-chip" role="group" aria-label="Finish or cancel the current drawing">
              <button type="button" data-chip="done" title="Finish (Enter)">✓ Done</button>
              <button type="button" data-chip="cancel" title="Cancel (Esc)">✕ Cancel</button>
            </div>
          </div>
          <div id="plan-solar-hint" class="sb-hint" hidden></div>
          <div id="plan-status" class="plan-status">
            <button type="button" id="plan-scale-chip" class="plan-chip" title="Plan scale">${I('ruler')}<span></span></button>
            <button type="button" id="plan-snap-chip" class="plan-chip" aria-expanded="false" aria-controls="plan-snap-pop" title="Snap and grid settings (G toggles grid snap)"></button>
            <button type="button" class="plan-chip" id="plan-grid-chip" data-pop-focus="plan-grid-size" title="Grid spacing"></button>
            <button type="button" class="plan-chip" id="plan-sym-chip" data-pop-focus="plan-symbol-scale" title="Size of every symbol on this plan (each item can also be scaled on its own)"></button>
            <span id="plan-info" class="plan-info">Import a plan, calibrate the scale, then place components and draw routes.</span>
            <span id="plan-status-coords" class="plan-status-coords"></span>
            <div id="plan-snap-pop" class="plan-pop" role="dialog" aria-label="Snap and grid" hidden>
              <div class="plan-pop-title">Snap to</div>
              <label><input type="checkbox" data-snap="snapGrid"> Grid <kbd>G</kbd></label>
              <label><input type="checkbox" data-snap="snapEl"> Placed parts</label>
              <label><input type="checkbox" data-snap="snapVtx"> Route and outline corners</label>
              <label title="Corners of solar roofs and their keep-out areas, so roofs drawn next to each other meet exactly"><input type="checkbox" data-snap="snapRoof"> Roof corners <small>solar roofs, keep-outs</small></label>
              <label title="Line/polyline ends, midpoints and vertices, circle/arc centres and block insertion points"><input type="checkbox" data-snap="snapDxf"> DXF geometry <small>ends, midpoints, centres</small></label>
              <label title="Intersection, midpoint and perpendicular on routes, trenches and room edges while drawing"><input type="checkbox" data-snap="snapSeg"> Line snaps <kbd>F3</kbd> <small>intersection, midpoint, perpendicular</small></label>
              <div class="plan-pop-sep"></div>
              <div class="plan-pop-title">Drawing aids</div>
              <label title="Lock each new segment to 0 / 90 / 180 / 270° from the previous point. Hold Ctrl to flip it for one click. Rooms drawn by hand start with it on."><input type="checkbox" data-snap="ortho"> Ortho <kbd>F8</kbd></label>
              <label title="Lock each new segment to 15° steps when the pointer is within 4° of one"><input type="checkbox" data-snap="polar"> Polar 15° <kbd>F10</kbd></label>
              <label title="Dashed guides when a point lines up with the x or y of a part, corner or route node"><input type="checkbox" data-snap="snapGuides"> Alignment guides <kbd>F11</kbd></label>
              <div class="plan-pop-sep"></div>
              <label><input type="checkbox" data-snap="showGrid"> Show grid</label>
              <label class="plan-pop-num">Grid size <span><input type="number" id="plan-grid-size" min="0.1" step="0.1" value="0.5"> m</span></label>
              <label class="plan-pop-num">Symbol size <span>× <input type="number" id="plan-symbol-scale" min="0.25" max="5" step="0.25" value="1"></span></label>
            </div>
          </div>
        </div>
        <aside id="plan-props" class="plan-props" aria-label="Properties"></aside>
        <div id="plan-drawer-backdrop"></div>
      </div>`;
  },

  // Switch Draw / Underlays / Output. Tools that belong to another mode stop.
  setMode(mode) {
    if (typeof ContextMenu !== 'undefined') ContextMenu.close();   // a menu left open would act on the old mode
    // Roads (road sections, roadsections-ui.js) is a site plan of a reticulation: not on a building plan
    const roadsOk = ((AppState.planMarkup && AppState.planMarkup.settings && AppState.planMarkup.settings.domain) || 'retic') !== 'building' && !!(AppState.reticulation && AppState.reticulation.streetLighting);
    const solarOk = ['retic', 'building'].includes((AppState.planMarkup && AppState.planMarkup.settings && AppState.planMarkup.settings.domain) || 'retic');   // the Solar toolbar: roofs and arrays on a reticulation or building plan
    const mvOk = ((AppState.planMarkup && AppState.planMarkup.settings && AppState.planMarkup.settings.domain) || 'retic') === 'retic';   // MV networks: a reticulation site plan
    if (!['draw', 'roads', 'mv', 'underlays', 'output', 'solar'].includes(mode) || (mode === 'roads' && !roadsOk) || (mode === 'mv' && !mvOk) || (mode === 'solar' && !solarOk)) mode = 'draw';
    // Solar is its own tab (Solar PV): there the plan offers Solar and Underlays; on Floor plans / Site plan, the drawing modes only.
    const solarTab = typeof window !== 'undefined' && window.activeWorkspace === 'solar';
    if (solarTab && !['solar', 'underlays'].includes(mode)) mode = 'solar';
    if (!solarTab && mode === 'solar') mode = 'draw';
    this.mode = mode;
    const pw = document.getElementById('plan-workspace'); if (pw) pw.classList.toggle('plan-solar-on', mode === 'solar');
    document.querySelectorAll('#plan-toolbar .plan-mode-btn').forEach(b => {
      if (b.dataset.mode === 'roads') b.hidden = !roadsOk || solarTab;
      if (b.dataset.mode === 'mv') b.hidden = !mvOk || solarTab;
      if (b.dataset.mode === 'solar') b.hidden = !solarOk || !solarTab;
      if (b.dataset.mode === 'draw' || b.dataset.mode === 'output') b.hidden = solarTab;
      const on = b.dataset.mode === mode;
      b.classList.toggle('active', on); b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    if (typeof PlanTools !== 'undefined' && PlanTools.active && PlanTools.active.id !== 'select') PlanTools.set('select');
    if (typeof PlanMvNet !== 'undefined' && mode !== 'mv') { PlanMvNet.focus = null; PlanMvNet.pinned = null; }
    if (typeof PlanUI !== 'undefined') { PlanUI.renderPalette(); PlanUI.renderProps(); }
    if (typeof PlanEngine !== 'undefined' && PlanEngine.requestDraw) PlanEngine.requestDraw({ fg: true });   // the MV network colours come and go with the mode
    this.refreshEmptyState();                                                   // the start card speaks the mode (Solar: trace or draw a roof)
    if (typeof SolarBar !== 'undefined') SolarBar.sync();
    if (typeof PlanEngine !== 'undefined' && PlanEngine.resize) setTimeout(() => PlanEngine.resize(), 0);     // the toolbar changes the stage's height
  },

  // Move the canvas + side panels into another workspace (the Lighting tab)
  // and back. One canvas, one undo stack, one selection.
  mountIn(host, context) {
    const main = document.getElementById('plan-main');
    if (!main || !host) return;
    if (main.parentElement !== host) host.appendChild(main);
    this.context = context || 'plan';
    if (this.context !== 'plan' && typeof SolarReport !== 'undefined') SolarReport.close();      // the stage lent to Lighting / WiFi / CCTV never carries the Solar report
    document.body.classList.toggle('plan-ctx-lighting', this.context === 'lighting');
  },

  _bindToolbar() {
    const tb = document.getElementById('plan-toolbar');
    if (!tb) return;
    tb.addEventListener('click', (e) => {
      const modeBtn = e.target.closest('[data-mode]');
      if (modeBtn) { this.setMode(modeBtn.dataset.mode); return; }
      const toolBtn = e.target.closest('[data-tool]');
      if (toolBtn) { PlanTools.set(toolBtn.dataset.tool); return; }
      const act = e.target.closest('[data-action]');
      if (!act) return;
      this.runAction(act.dataset.action);
    });
    tb.addEventListener('change', (e) => {
      if (e.target.id === 'plan-floor-select') this.setActiveFloor(e.target.value);
      else if (e.target.id === 'plan-layer-select') PlanLayers.setActive(e.target.value);
    });
    const backdrop = document.getElementById('plan-drawer-backdrop');
    if (backdrop) backdrop.addEventListener('click', () => this._closeDrawers());
    // Floating Done/Cancel chip for multi-point drafts (touch completion; UX-1).
    const chip = document.getElementById('plan-action-chip');
    if (chip) chip.addEventListener('click', (e) => {
      const b = e.target.closest('[data-chip]'); if (!b) return;
      if (typeof PlanTools === 'undefined') return;
      PlanTools.onKey({ key: b.dataset.chip === 'done' ? 'Enter' : 'Escape' });
      this.onDraftChanged();
    });
    this._bindStatus();
    const fileInput = document.getElementById('plan-file-input');
    if (fileInput) fileInput.addEventListener('change', (e) => {
      const f = e.target.files && e.target.files[0];
      if (f) {
        if (/\.dxf$/i.test(f.name) && typeof PlanDxfImport !== 'undefined') PlanDxfImport.importFile(f);
        else if (/\.json$/i.test(f.name) && typeof PlanDdImport !== 'undefined') PlanDdImport.importFile(f);
        else PlanImages.importFile(f);
      }
      e.target.value = '';
    });
  },

  // Actions shared by the bar, the mode panels and the Lighting tab's bar.
  runAction(action) {
    if (action === 'import') document.getElementById('plan-file-input').click();
    else if (action === 'toggle-palette') this._toggleDrawer('palette');
    else if (action === 'toggle-props') this._toggleDrawer('props');
    else if (action === 'building3d') Building3D.open();
    else if (action === 'floors') this._openFloorManager();
    else if (action === 'layers') PlanLayers.openManager();
    else if (action === 'undo') this.undo();
    else if (action === 'redo') this.redo();
    else if (action === 'fit') PlanEngine.zoomFit();
    else if (action === 'push' && typeof PlanSync !== 'undefined') {
      // Reticulation → demand schedules; Building → linked SLD boards/feeders.
      if (AppState.planMarkup.settings.domain === 'building') PlanSync.syncBuildingToSLD();
      else PlanSync.pushToSchedules();
    }
    else if (action === 'autocircuit' && typeof PlanBdAuto !== 'undefined') PlanBdAuto.open();
    else if (action === 'autofire' && typeof PlanBdFireUI !== 'undefined') PlanBdFireUI.open();
    else if (action === 'circuits' && typeof PlanCircuits !== 'undefined') {
      // An unlinked board has no schedule to write into: link it first. The
      // SLD sync ends with the same circuit sync, and reports it.
      if (PlanCircuits.hasUnlinkedBoards() && typeof PlanSync !== 'undefined') {
        PlanSync.syncBuildingToSLD().then(() => { if (typeof PlanUI !== 'undefined') { PlanUI.renderProps(); PlanUI.renderPalette(); } });
        return;
      }
      const s = PlanCircuits.syncAll();
      if (typeof PlanUI !== 'undefined') { PlanUI.renderProps(); PlanUI.renderPalette(); }
      this.markDirty(); this._snapshot();
      if (typeof UndoManager !== 'undefined' && UndoManager.snapshot) UndoManager.snapshot();   // UX-4: pair the SLD stack
      UI.alert(`Synced circuits from plan:\n• ${s.ways} way(s) on ${s.boards} board(s) from ${s.devices} tagged device(s)\n• ${s.lengths} way cable length(s) from routes` +
        (s.unsynced ? `\n• ${s.unsynced} board(s) not yet on the SLD (sync first)` : ''));
    }
    else if (action === 'workarea-rect') PlanTools.set('workarea', { mode: 'rect' });
    else if (action === 'workarea-poly') PlanTools.set('workarea', { mode: 'poly' });
    else if (action === 'workarea-clear') PlanWorkArea.clear();
    else if (action === 'layerfreeze') PlanTools.set('layerfreeze');
    else if (action === 'layerthaw') PlanDxfImport.thawAll();
    else if (action === 'crop') PlanTools.set('crop');
    else if (action === 'crop-clear') {
      AppState.planMarkup.cropBox = null; this._snapshot(); this.markDirty();
      PlanEngine.requestDraw({ fg: true }); if (typeof PlanUI !== 'undefined') PlanUI.renderPalette();
    }
    else if (action === 'solarreport' && typeof SolarReport !== 'undefined') SolarReport.open();
    else if (action === 'solarpdf' && typeof SolarReport !== 'undefined') { SolarReport.open().then(() => SolarReport._run('pdf')); }
    else if (action === 'calibrate') PlanTools.set('calibrate');
    else if (action === 'sitewizard' && typeof SiteWizard !== 'undefined') SiteWizard.open();
    else if (action === 'csv' && typeof PlanCSV !== 'undefined') PlanCSV.exportAll();
    else if (action === 'dxf' && typeof PlanDXF !== 'undefined') PlanDXF.export();
    else if (action === 'png' && typeof PlanExport !== 'undefined') PlanExport.exportPNG();
    else if (action === 'pdf' && typeof PlanExport !== 'undefined') PlanExport.exportPDF();
    if (this._isMobile() && /^(floors|fit|push|circuits|csv|dxf|png|pdf|import|crop|calibrate)$/.test(action)) this._closeDrawers();
  },

  // Status bar: scale chip, Snap chip + popover, grid and symbol-size chips.
  _bindStatus() {
    const st = document.getElementById('plan-status');
    const pop = document.getElementById('plan-snap-pop');
    const snapChip = document.getElementById('plan-snap-chip');
    if (!st || !pop) return;
    const openPop = (open, focusId) => {
      pop.hidden = !open;
      snapChip.setAttribute('aria-expanded', open ? 'true' : 'false');
      if (open) {
        this._syncSnapPop();
        const f = (focusId && document.getElementById(focusId)) || pop.querySelector('input');
        requestAnimationFrame(() => { try { f.focus(); if (f.select) f.select(); } catch (_) { /* gone */ } });
      }
    };
    st.addEventListener('click', (e) => {
      if (e.target.closest('#plan-scale-chip')) { PlanTools.set('calibrate'); return; }
      if (e.target.closest('#plan-snap-chip')) { openPop(pop.hidden); return; }
      const f = e.target.closest('[data-pop-focus]');
      if (f) { openPop(true, f.dataset.popFocus); return; }
    });
    pop.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); openPop(false); snapChip.focus(); } });
    document.addEventListener('pointerdown', (e) => { if (!pop.hidden && !st.contains(e.target)) openPop(false); });
    pop.addEventListener('change', (e) => {
      const s = AppState.planMarkup.settings;
      if (e.target.dataset.snap) {
        s[e.target.dataset.snap] = e.target.checked;
        PlanEngine.requestDraw({ all: true });
      } else if (e.target.id === 'plan-grid-size') {
        const v = parseFloat(e.target.value);
        if (isFinite(v) && v > 0) { s.gridSize = v; PlanEngine.requestDraw({ bg: true }); }
      } else if (e.target.id === 'plan-symbol-scale') {
        const v = parseFloat(e.target.value);
        if (isFinite(v) && v > 0) {
          s.symbolScale = Math.min(5, Math.max(0.25, v));
          this._snapshot(); this.markDirty();
          PlanEngine.requestDraw({ all: true });
        }
      }
      this.updateScaleReadout();
    });
  },

  _syncSnapPop() {
    const s = AppState.planMarkup.settings;
    document.querySelectorAll('#plan-snap-pop [data-snap]').forEach(cb => { cb.checked = ['snapRoof', 'snapGuides', 'snapSeg'].includes(cb.dataset.snap) ? s[cb.dataset.snap] !== false : !!s[cb.dataset.snap]; });
    const g = document.getElementById('plan-grid-size'); if (g) g.value = s.gridSize;
    const ss = document.getElementById('plan-symbol-scale'); if (ss) ss.value = s.symbolScale || 1;
  },

  // ─── Lifecycle (called by app.js switchWorkspace) ───
  // host/context: the Lighting tab passes its own pane and 'lighting'.
  activate(host, context) {
    this._active = true;
    const prevCtx = this.context;
    this.mountIn(host || document.getElementById('plan-workspace'), context || 'plan');
    // Each tab has its own tools: changing tab drops the armed one.
    if (typeof PlanTools !== 'undefined') {
      if (prevCtx !== this.context || !PlanTools.active) PlanTools.set('select');
      else this.onToolChanged(PlanTools.active.id, PlanTools.opts);
    }
    if (typeof PlanSync !== 'undefined' && PlanSync.fillEmptyCables) PlanSync.fillEmptyCables();
    if (typeof PlanSync !== 'undefined' && PlanSync.pullNamesFromDemand) PlanSync.pullNamesFromDemand();   // catches any Demand rename that missed the live path
    this.refreshProps();   // Demand may have changed while Plan was hidden
    // Anchor the workspace exactly below the toolbar (whose height varies with
    // width / responsive wrapping) so the workspace tabs stay visible and the
    // user can always switch back. CSS var is only a fallback.
    const tb = document.getElementById('toolbar');
    const ws = document.getElementById(this.context === 'lighting' ? 'lighting-workspace' : this.context === 'wifi' ? 'wifi-workspace' : this.context === 'cctv' ? 'cctv-workspace' : 'plan-workspace');
    if (tb && ws) ws.style.top = (tb.offsetHeight + (typeof DesignPath !== 'undefined' ? DesignPath.offset() : 0)) + 'px';   // the design path strip sits between the two
    if (this.context === 'plan') this.setMode(this.mode);
    if (typeof PlanEngine !== 'undefined') {
      PlanEngine.resize();
      // First open of this project's plan: show the whole drawing, not an arbitrary corner of it.
      if (!PlanEngine.viewSet) PlanEngine.zoomFit();
      PlanEngine.requestDraw({ all: true });
    }
    if (typeof PlanImages !== 'undefined') PlanImages.syncCache();
    if (typeof PlanDxfImport !== 'undefined') PlanDxfImport.syncFloor();
    if (typeof PlanUI !== 'undefined') { PlanUI.renderPalette(); PlanUI.renderProps(); }
    this.updateScaleReadout();
    this.updatePushButton();
    this.refreshFloorBar();
  },

  deactivate() {
    this._active = false;
    if (typeof SolarReport !== 'undefined') SolarReport.close();                // another workspace: the plan comes back as a plan, not the report
    if (typeof PlanTools !== 'undefined') PlanTools.cancel();
  },

  // New/loaded/reset project: rebaseline undo + refresh view.
  onProjectChanged() {
    this.selectedIds.clear();
    this._undoStack = [];
    this._undoIndex = -1;
    this._undoNames = [];
    this._snapshot();
    // A project made before rooms always had walls: overlapping walls merged, free rooms given walls (one undo step back).
    if (typeof PlanWalls !== 'undefined' && PlanWalls.upgradeAll) {
      let rep = null;
      try { rep = PlanWalls.upgradeAll(); } catch (err) { console.error('Walls upgrade failed', err); this._restore(this._undoStack[this._undoIndex]); }
      if (rep) { this._snapshot(); setTimeout(() => PlanWalls.reportUpgrade(rep), 0); }
    }
    if (typeof PlanImages !== 'undefined') PlanImages.syncCache();
    if (typeof PlanDxfImport !== 'undefined') PlanDxfImport.syncFloor();
    if (this._active) {
      if (typeof PlanUI !== 'undefined') { PlanUI.renderPalette(); PlanUI.renderProps(); }
      this.updateScaleReadout();
      this.refreshFloorBar();
      if (typeof PlanEngine !== 'undefined') PlanEngine.requestDraw({ all: true });
    }
  },

  markDirty() {
    AppState.dirty = true;
    if (typeof PlanEngine !== 'undefined') PlanEngine._cmap = null;
    if (this.mode === 'mv' && this.context === 'plan' && typeof PlanUI !== 'undefined' && typeof PlanMvNet !== 'undefined' && !PlanMvNet._editing) PlanUI.renderPalette();   // the MV networks panel follows each edit
    this.refreshEmptyState();
    // The Lighting tab recalculates the item being worked on (Live results).
    if (this.context === 'lighting' && typeof LightingWS !== 'undefined' && LightingWS.liveKick) LightingWS.liveKick();
    if (this.context === 'wifi' && typeof WifiWS !== 'undefined') WifiWS.liveKick();   // the heatmap follows every edit
    if (this.context === 'cctv' && typeof CctvWS !== 'undefined') CctvWS.liveKick();   // so does the CCTV coverage
  },

  // The Output panel's sync button names its target per domain; re-render it.
  updatePushButton() { if (typeof PlanUI !== 'undefined' && this.mode === 'output') PlanUI.renderPalette(); },
  refreshProps() {
    if (typeof PlanUI === 'undefined') return;
    PlanUI.renderProps();
    if (this.context === 'plan' && this.mode === 'roads') PlanUI.renderPalette();   // the Roads panel offers the selected roads a section
    if (this.context === 'wifi' && typeof WifiWS !== 'undefined') WifiWS.onSelection();   // its AP list marks the selection
    if (this.context === 'cctv' && typeof CctvWS !== 'undefined') CctvWS.onSelection();   // its camera list marks the selection
    if (this.context === 'lighting') {
      PlanUI.renderPalette();   // its zone list marks the selection
      if (typeof LightingWS !== 'undefined' && LightingWS.onSelection) LightingWS.onSelection();
    }
  },

  // ─── Mobile drawers (palette / properties slide over the canvas) ───
  _isMobile() {
    return typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 768px)').matches;
  },
  _toggleDrawer(which) {
    const pal = document.getElementById('plan-palette');
    const props = document.getElementById('plan-props');
    const target = which === 'props' ? props : pal;
    const other = which === 'props' ? pal : props;
    if (!target) return;
    const opening = !target.classList.contains('mobile-open');
    if (other) other.classList.remove('mobile-open');
    target.classList.toggle('mobile-open', opening);
    this._syncDrawerBackdrop();
  },
  _closeDrawers() {
    document.getElementById('plan-palette')?.classList.remove('mobile-open');
    document.getElementById('plan-props')?.classList.remove('mobile-open');
    this._syncDrawerBackdrop();
  },
  _syncDrawerBackdrop() {
    const bd = document.getElementById('plan-drawer-backdrop');
    if (!bd) return;
    const open = document.getElementById('plan-palette')?.classList.contains('mobile-open') ||
      document.getElementById('plan-props')?.classList.contains('mobile-open');
    bd.classList.toggle('on', !!open);
  },

  // ─── Floors ───
  // The floor switcher is a building-domain concept; hidden for reticulation
  // site plans (which are a single implicit floor).
  refreshFloorBar() {
    const group = document.getElementById('plan-floor-group');
    const sel = document.getElementById('plan-floor-select');
    if (!group || !sel) return;
    const pm = AppState.planMarkup;
    const building = pm.settings.domain === 'building';
    group.style.display = building ? '' : 'none';
    this._refreshLayerPicker();
    this.updateScaleReadout();
    if (!building) return;
    // Highest level first, so the list reads top-of-building downward.
    const floors = (pm.floors || []).slice().sort((a, b) => (b.level || 0) - (a.level || 0));
    sel.innerHTML = floors.map(f =>
      `<option value="${f.id}"${f.id === pm.activeFloorId ? ' selected' : ''}>${this._esc(f.name)} (L${f.level})</option>`).join('');
  },

  // "Show" picker: discipline layers of the plan's domain (dims the rest).
  _refreshLayerPicker() {
    const sel = document.getElementById('plan-layer-select');
    if (!sel) return;
    const pm = AppState.planMarkup;
    const building = pm.settings.domain === 'building';
    const layers = (pm.layers || []).filter(L => building ? L.discipline === 'building' : L.discipline !== 'building');
    sel.innerHTML = `<option value="">All disciplines</option>` +
      layers.map(L => `<option value="${this._esc(L.id)}"${pm.activeLayerId === L.id ? ' selected' : ''}>${this._esc(L.name)}</option>`).join('');
  },

  _esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); },

  // Commit the working floor, switch, and refresh everything view-side.
  setActiveFloor(id) {
    if (!AppState.switchFloor(id)) return;
    this.selectedIds.clear();
    if (typeof PlanTools !== 'undefined') PlanTools.cancel && PlanTools.cancel();
    this._snapshot(); this.markDirty();
    if (typeof PlanImages !== 'undefined') PlanImages.syncCache();
    if (typeof PlanDxfImport !== 'undefined') PlanDxfImport.syncFloor();
    this.refreshFloorBar();
    this.updateScaleReadout();
    if (typeof PlanUI !== 'undefined') { PlanUI.renderPalette(); PlanUI.renderProps(); }
    if (typeof PlanEngine !== 'undefined') { PlanEngine.zoomFit(); PlanEngine.requestDraw({ all: true }); }
  },

  // Add/rename/reorder/delete floors + edit level & height.
  _openFloorManager() {
    const pm = AppState.planMarkup;
    const overlay = document.createElement('div');
    overlay.className = 'modal plan-floor-modal';
    overlay.style.display = 'flex';
    overlay.style.zIndex = '3000';
    // Dialog semantics + scoped Escape that actually removes the node (the
    // generic app.js Escape only hides `.modal`, leaking orphaned overlays; UX-16).
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', 'Floors');
    const closeModal = () => { document.removeEventListener('keydown', onKey, true); overlay.remove(); };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); closeModal(); }
    };
    document.addEventListener('keydown', onKey, true);

    const render = () => {
      const floors = pm.floors.slice().sort((a, b) => (b.level || 0) - (a.level || 0));
      const rows = floors.map(f => `
        <tr data-floor="${f.id}">
          <td><input class="plan-floor-name" data-role="name" value="${this._esc(f.name)}"></td>
          <td><input class="plan-floor-num" type="number" step="1" data-role="level" value="${escHtml(f.level)}"></td>
          <td><input class="plan-floor-num" type="number" step="0.1" min="0" data-role="height" value="${escHtml(f.height)}"></td>
          <td class="plan-floor-acts">
            <button data-role="up" title="Move up (raise level)">▲</button>
            <button data-role="down" title="Move down (lower level)">▼</button>
            <button data-role="del" title="Delete floor"${pm.floors.length <= 1 ? ' disabled' : ''}>✕</button>
          </td>
        </tr>`).join('');
      overlay.innerHTML = `
        <div class="modal-content plan-floor-content">
          <div class="modal-header"><h3>Floors</h3></div>
          <div class="modal-body">
            <div class="plan-floor-settings">
              <label>Default floor height (m)
                <input id="plan-floor-defh" type="number" step="0.1" min="0" value="${escHtml(pm.settings.floorHeight)}"></label>
              <label>Riser factor
                <input id="plan-floor-riser" type="number" step="0.05" min="1" value="${escHtml(pm.settings.riserFactor)}"
                  title="Vertical-run slack multiplier for bends/terminations"></label>
            </div>
            <table class="plan-floor-table">
              <thead><tr><th>Name</th><th>Level</th><th>Height (m)</th><th></th></tr></thead>
              <tbody>${rows}</tbody>
            </table>
            <button class="btn-small" data-role="add">+ Add floor</button>
            <div class="ui-dialog-actions"><button class="btn-primary" data-role="close">Done</button></div>
          </div>
        </div>`;
      // Excel-style editing of the floor list (grid.js); re-attached per render.
      if (typeof GridTable !== 'undefined') GridTable.attach(overlay.querySelector('.plan-floor-table tbody'));
    };
    render();
    document.body.appendChild(overlay);
    // Move focus into the dialog (first field).
    requestAnimationFrame(() => {
      const first = overlay.querySelector('input, select, button');
      if (first) try { first.focus(); } catch (_) { /* gone */ }
    });

    const commit = (refresh) => {
      this._snapshot(); this.markDirty();
      this.refreshFloorBar();
      if (typeof PlanUI !== 'undefined') { PlanUI.renderPalette(); PlanUI.renderProps(); }
      if (typeof PlanEngine !== 'undefined') PlanEngine.requestDraw({ all: true });
      if (refresh) render();
    };
    const floorById = (id) => pm.floors.find(f => f.id === id);
    // Swap two floors' levels to reorder (levels drive both the switcher order
    // and the vertical-run maths).
    const reorder = (id, dir) => {
      const sorted = pm.floors.slice().sort((a, b) => (a.level || 0) - (b.level || 0));
      const i = sorted.findIndex(f => f.id === id);
      const j = dir === 'up' ? i + 1 : i - 1;
      if (j < 0 || j >= sorted.length) return;
      const a = sorted[i], b = sorted[j];
      const t = a.level; a.level = b.level; b.level = t;
      commit(true);
    };

    overlay.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-role]'); if (!btn) return;
      const role = btn.dataset.role;
      const tr = e.target.closest('[data-floor]');
      const id = tr && tr.dataset.floor;
      if (role === 'close') { closeModal(); return; }
      if (role === 'add') {
        const fl = AppState.addPlanFloor();
        this.setActiveFloor(fl.id);   // switch straight to the new sheet
        commit(true); return;
      }
      if (role === 'del' && id) {
        if (pm.floors.length <= 1) return;
        UI.confirm(`Delete floor "${floorById(id).name}" and its markup?`, { danger: true, okText: 'Delete' }).then(ok => {
          if (!ok) return;
          AppState.removePlanFloor(id);
          if (typeof PlanImages !== 'undefined') PlanImages.syncCache();
          if (typeof PlanDxfImport !== 'undefined') PlanDxfImport.syncFloor();
          commit(true);
        });
        return;
      }
      if ((role === 'up' || role === 'down') && id) reorder(id, role);
    });
    overlay.addEventListener('change', (e) => {
      if (e.target.id === 'plan-floor-defh') {
        const v = parseFloat(e.target.value); if (isFinite(v) && v > 0) { pm.settings.floorHeight = v; commit(false); } return;
      }
      if (e.target.id === 'plan-floor-riser') {
        const v = parseFloat(e.target.value); if (isFinite(v) && v >= 1) { pm.settings.riserFactor = v; commit(false); } return;
      }
      const tr = e.target.closest('[data-floor]'); if (!tr) return;
      const fl = floorById(tr.dataset.floor); if (!fl) return;
      const role = e.target.dataset.role;
      if (role === 'name') { fl.name = e.target.value || fl.name; commit(false); }
      else if (role === 'level') { const v = parseInt(e.target.value, 10); if (isFinite(v)) { fl.level = v; commit(true); } }
      else if (role === 'height') { const v = parseFloat(e.target.value); if (isFinite(v) && v > 0) { fl.height = v; commit(false); } }
    });
  },

  // ─── Selection ───
  selectOnly(id) {
    this.selectedIds.clear(); if (id) this.selectedIds.add(id); this.refreshProps();
    if (typeof PlanEngine !== 'undefined') PlanEngine.requestDraw({ fg: true });
    // NB: the mobile properties drawer is now opened on pointer-UP (a tap) by the
    // select tool — not here — so touch-to-drag no longer slides it in mid-gesture
    // (UX-6). See PlanMarkup.openPropsForTap().
  },
  clearSelection() { this.selectedIds.clear(); this.refreshProps(); },
  toggleSelect(id) {
    if (this.selectedIds.has(id)) this.selectedIds.delete(id); else this.selectedIds.add(id);
    this.refreshProps(); if (typeof PlanEngine !== 'undefined') PlanEngine.requestDraw({ fg: true });
  },
  setSelection(ids) {
    this.selectedIds = new Set(ids || []);
    this.refreshProps(); if (typeof PlanEngine !== 'undefined') PlanEngine.requestDraw({ fg: true });
  },

  findEntityById(id) {
    const pm = AppState.planMarkup;
    const tables = [['element', pm.elements], ['route', pm.routes], ['trench', pm.trenches],
      ['crossing', pm.crossings], ['room', pm.rooms || []], ['text', pm.texts], ['measurement', pm.measurements], ['wall', pm.walls || []], ['firezone', pm.fireZones || []]];
    for (const [kind, arr] of tables) {
      const item = arr.find(x => x.id === id);
      if (item) return { kind, item };
    }
    return null;
  },

  deleteSelected() {
    if (typeof PlanSolar !== 'undefined' && PlanSolar.sel.size && !this.selectedIds.size) { PlanSolar.deleteSelected(); return; }   // picked solar roofs
    if (!this.selectedIds.size) return;
    const pm = AppState.planMarkup;
    // EE-3: note whether any deleted element carried a circuit tag (or was a
    // board) so we can re-sync loads afterwards — otherwise a deleted device's
    // VA lingers on its way forever.
    let circuitTouched = false;
    if (pm.settings.domain === 'building' && typeof PlanCircuits !== 'undefined') {
      for (const e of pm.elements) {
        if (!this.selectedIds.has(e.id)) continue;
        if (e.type === 'bd_db' || (e.props && e.props.circuitDbId) || PlanCircuits.isCircuitDevice(e.type)) { circuitTouched = true; break; }
      }
    }
    // The Building sync carries a deleted board / feeder to the single line.
    if (typeof Sync !== 'undefined' && Sync.markDeleted) for (const id of this.selectedIds) Sync.markDeleted('plan', id);
    // A road-lighting pole is mirrored onto the plan from the road's own pole list
    // (RoadPlan.syncPlanPoles), so deleting only the mirror would bring it back:
    // remove the road pole as well.
    if (typeof RoadPlan !== 'undefined' && Array.isArray(RoadPlan.roads)) {
      const gone = new Set();
      for (const e of pm.elements) if (e.type === 'pole' && this.selectedIds.has(e.id) && (e.roadPoleId || e.rpPoleId)) gone.add(e.roadPoleId || e.rpPoleId);
      if (gone.size) for (const r of RoadPlan.roads) if ((r.poles || []).some(p => gone.has(p.id))) r.poles = r.poles.filter(p => !gone.has(p.id));
    }
    const kill = (arr) => { for (let i = arr.length - 1; i >= 0; i--) if (this.selectedIds.has(arr[i].id)) arr.splice(i, 1); };
    kill(pm.elements); kill(pm.routes); kill(pm.trenches);
    // a room on walls takes the walls that bound only it (a wall shared with a room that stays, stays)
    const roomWalls = typeof PlanWalls !== 'undefined' ? PlanWalls.wallsOnlyOf((pm.rooms || []).filter(r => r.wall && this.selectedIds.has(r.id)).map(r => r.id)) : [];
    kill(pm.crossings); if (pm.rooms) kill(pm.rooms); kill(pm.texts); kill(pm.measurements); if (pm.fireZones) kill(pm.fireZones);
    const wallIds = [...new Set((pm.walls || []).filter(w => this.selectedIds.has(w.id)).map(w => w.id).concat(roomWalls))];
    if (wallIds.length && typeof PlanWalls !== 'undefined') { PlanWalls.deleteWalls(wallIds); PlanWalls.rebuild(); }   // rooms whose wall goes join their neighbour, or stay open
    this.selectedIds.clear();
    if (circuitTouched) {
      // Reflect the removed devices into the linked board schedules (zeroes
      // orphaned ways, updates counts) before snapshotting.
      PlanCircuits.syncLoads();
      if (PlanCircuits.syncRoutedLengths) PlanCircuits.syncRoutedLengths();
    }
    this._snapshot(); this.markDirty(); this.refreshProps();
    if (circuitTouched && typeof UndoManager !== 'undefined' && UndoManager.snapshot) UndoManager.snapshot();   // UX-4
    if (typeof PlanEngine !== 'undefined') PlanEngine.requestDraw({ fg: true });
  },

  // Keep route endpoints attached to their elements: for each moved element id,
  // snap any route endpoint bound to it (fromId/toId or a snappedTo vertex) to
  // the element's current position. Called live while dragging/nudging.
  reconcileRoutes(elIds) {
    const ids = elIds instanceof Set ? elIds : new Set(elIds || []);
    if (!ids.size) return;
    const pm = AppState.planMarkup;
    const elById = {};
    for (const e of pm.elements) elById[e.id] = e;
    for (const r of pm.routes) {
      if (!r.points || !r.points.length) continue;
      const a = ids.has(r.fromId) && elById[r.fromId];
      if (a) { r.points[0].x = a.x; r.points[0].y = a.y; }
      const b = ids.has(r.toId) && elById[r.toId];
      if (b) { const p = r.points[r.points.length - 1]; p.x = b.x; p.y = b.y; }
      for (const p of r.points) {
        const s = p.snappedTo && ids.has(p.snappedTo) && elById[p.snappedTo];
        if (s) { p.x = s.x; p.y = s.y; }
      }
      const ea = elById[r.fromId], eb = elById[r.toId];   // a route touched by the move that ends on a substation: that end stops at its outline
      if ((a || b) && ((ea && ea.type === 'substation') || (eb && eb.type === 'substation'))) PlanSubstation.clipRoute(r, id => elById[id]);
    }
  },

  // ─── Right-click context menu ───
  // The way a device's circuit is identified for "same circuit" selection:
  // the stable way id when tagged, else board + way number.
  _circuitKey(el) {
    const p = el.props || {};
    if (p.circuitWid) return 'w:' + p.circuitWid;
    if (p.circuitDbId && p.circuitNo != null && p.circuitNo !== '') return 'n:' + p.circuitDbId + ':' + p.circuitNo;
    return null;
  },

  // Every entity "like" the one given, as [{label, ids}] choices (the entity
  // itself is always included). Floors are separate working copies, so a
  // choice never reaches another floor.
  similarChoices(found) {
    const pm = AppState.planMarkup;
    const { kind, item } = found;
    const out = [];
    const add = (label, arr) => { out.push({ label, ids: arr.map(x => x.id) }); };
    if (kind === 'element') {
      const def = PLAN_DEFS.element(item.type);
      const tn = (def && def.name) || item.type;
      const sameType = pm.elements.filter(e => e.type === item.type);
      add(`Same type — ${tn}`, sameType);
      const ck = this._circuitKey(item);
      if (ck) {
        add(`Same type and circuit`, sameType.filter(e => this._circuitKey(e) === ck));
        add(`Everything on this circuit`, pm.elements.filter(e => this._circuitKey(e) === ck));
      }
    } else if (kind === 'route') {
      const def = PLAN_DEFS.route(item.type);
      add(`Same type — ${(def && def.name) || item.type}`, pm.routes.filter(r => r.type === item.type));
    } else if (kind === 'trench') {
      add('Same excavation type', pm.trenches.filter(t => t.excType === item.excType));
    } else {
      const tables = { crossing: ['All crossings', pm.crossings], room: ['All rooms', pm.rooms || []],
        text: ['All text labels', pm.texts], measurement: ['All measurements', pm.measurements], firezone: ['All fire zones', pm.fireZones || []] };
      const t = tables[kind];
      if (t) add(t[0], t[1]);
    }
    return out;
  },

  selectSimilar(ids) {
    this.setSelection(ids);
    if (typeof UI !== 'undefined' && UI.toast) UI.toast(`${ids.length} selected.`, 'info');
  },

  rotateSelected() {
    let changed = false;
    for (const id of this.selectedIds) {
      const f = this.findEntityById(id);
      if (f && f.kind === 'element' && PLAN_DEFS.element(f.item.type) && PLAN_DEFS.element(f.item.type).rotatable) {
        f.item.rotation = ((f.item.rotation || 0) + 90) % 360; changed = true;
      }
    }
    if (changed) { this._snapshot(); this.markDirty(); this.refreshProps(); PlanEngine.requestDraw({ fg: true }); }
    return changed;
  },

  // Copies of the selected elements, nudged aside. Cables, links to the SLD
  // and circuit tags are not carried: a copy is a plain, untagged device.
  duplicateSelected() {
    const pm = AppState.planMarkup;
    const off = 20 / PlanEngine.view.zoom;
    const made = [];
    for (const id of this.selectedIds) {
      const f = this.findEntityById(id);
      if (!f || f.kind !== 'element' || f.item.reticId) continue;
      const src = f.item;
      const props = JSON.parse(JSON.stringify(src.props || {}));
      for (const k of ['circuitDbId', 'circuitNo', 'circuitWid']) delete props[k];
      const el = { id: AppState.planGenId('pmel'), type: src.type, x: src.x + off, y: src.y + off,
        rotation: src.rotation || 0, name: this.nextName(src.type), reticId: null, props };
      pm.elements.push(el); made.push(el.id);
    }
    if (!made.length) return false;
    this.setSelection(made);
    this._snapshot(); this.markDirty();
    return true;
  },

  // ─── Clipboard (right-click Copy / Cut / Paste, Ctrl+C / X / V) ───
  // Deep copies of the selection, kept for the session, so they paste on any floor of
  // the project. Like Duplicate, a pasted copy is a plain item: links to Demand / the
  // single line, circuit tags and Auto layout / auto-circuit marks are not carried, and a
  // cable keeps an end only when the part at that end was copied with it.
  _clip: null,
  _clipKinds: { element: ['elements', 'pmel'], route: ['routes', 'pmrt'], trench: ['trenches', 'pmtr'], crossing: ['crossings', 'pmcr'],
    room: ['rooms', 'pmrm'], text: ['texts', 'pmtx'], measurement: ['measurements', 'pmms'] },
  _clipPts(item) { return item.points ? item.points : item.p1 ? [item.p1, item.p2] : [item]; },
  copySelected() {
    const items = [];
    let skipped = 0;
    for (const id of this.selectedIds) {
      const f = this.findEntityById(id);
      if (!f || !this._clipKinds[f.kind]) continue;
      if (f.kind === 'element' && f.item.reticId) { skipped++; continue; }    // a Demand erf / kiosk / minisub: one per Demand row
      items.push({ kind: f.kind, item: JSON.parse(JSON.stringify(f.item)) });
    }
    if (!items.length) {
      if (skipped && typeof UI !== 'undefined') UI.toast('Parts linked to Demand are not copied: add them in Demand or place a new one.', 'info', 3500);
      return false;
    }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const c of items) for (const q of this._clipPts(c.item)) {
      if (!isFinite(q.x) || !isFinite(q.y)) continue;
      minX = Math.min(minX, q.x); minY = Math.min(minY, q.y); maxX = Math.max(maxX, q.x); maxY = Math.max(maxY, q.y);
    }
    this._clip = { items, cx: (minX + maxX) / 2, cy: (minY + maxY) / 2, pastes: 0 };
    if (typeof UI !== 'undefined') UI.toast(`Copied ${items.length} item${items.length === 1 ? '' : 's'}${skipped ? ` (${skipped} linked to Demand left out)` : ''}.`, 'info', 1800);
    return true;
  },
  cutSelected() {
    if (!this.copySelected()) return false;
    this.deleteSelected();
    return true;
  },
  canPaste() { return !!(this._clip && this._clip.items.length); },
  // `at` = a world point to paste the copied group's centre on (the right-click point, or the
  // pointer); none = beside the original, a little further each paste.
  paste(at) {
    if (!this.canPaste()) return false;
    const pm = AppState.planMarkup, clip = this._clip;
    clip.pastes++;
    const step = 20 / PlanEngine.view.zoom;
    const dx = at ? at.x - clip.cx : step * clip.pastes, dy = at ? at.y - clip.cy : step * clip.pastes;
    const ids = new Map();   // copied element id → its pasted id
    const made = [];
    const fresh = (c) => {
      const it = JSON.parse(JSON.stringify(c.item));
      const [list, prefix] = this._clipKinds[c.kind];
      it.id = AppState.planGenId(prefix);
      for (const q of this._clipPts(it)) { q.x += dx; q.y += dy; }
      for (const k of ['reticId', 'sldId', 'sldCableId', 'auto', 'planLink', 'swLink', 'riserLink', 'group', 'trench', 'roadPoleId']) delete it[k];
      if (it.props) for (const k of ['circuitDbId', 'circuitNo', 'circuitWid', 'circuitAuto', 'reticId']) delete it.props[k];
      return [it, list];
    };
    for (const c of clip.items.filter(c => c.kind === 'element')) {
      const [it, list] = fresh(c);
      ids.set(c.item.id, it.id);
      it.reticId = null;
      it.name = this.nextName(it.type);
      pm[list].push(it); made.push(it.id);
    }
    for (const c of clip.items.filter(c => c.kind !== 'element')) {
      const [it, list] = fresh(c);
      if (c.kind === 'route') {
        it.fromId = it.fromId && ids.get(it.fromId) || null;
        it.toId = it.toId && ids.get(it.toId) || null;
        for (const q of it.points || []) if (q.snappedTo && !ids.has(q.snappedTo)) delete q.snappedTo; else if (q.snappedTo) q.snappedTo = ids.get(q.snappedTo);
        const def = PLAN_DEFS.route ? PLAN_DEFS.route(it.type) : null;
        if (def && def.requiresEndpoints && (!it.fromId || !it.toId)) continue;   // a feeder / service needs both its ends
      }
      if (c.kind === 'room' && it.name) it.name = it.name + ' (copy)';
      if (c.kind === 'room') { delete it.wall; delete it.open; }
      // an indoor room's copy gets walls of its own round it (rooms always have walls)
      if (c.kind === 'room' && (it.kind || 'room') === 'room' && typeof PlanWalls !== 'undefined' && PlanWalls.wallsOn() && PlanEngine.factor()) {
        const base = Object.assign({}, it); delete base.points; delete base.id;
        const rm = PlanWalls.roomFromOutline(it.points, base);
        if (rm) { made.push(rm.id); continue; }
      }
      if (!pm[list]) pm[list] = [];
      pm[list].push(it); made.push(it.id);
    }
    if (!made.length) { if (typeof UI !== 'undefined') UI.toast('Nothing to paste: a feeder or service cable needs the parts at both its ends copied with it.', 'info', 3500); return false; }
    this.setSelection(made);
    this._snapshot(); this.markDirty();
    if (typeof PlanCircuits !== 'undefined' && pm.settings.domain === 'building' && PlanCircuits.syncAll) PlanCircuits.syncAll();
    this.refreshProps();
    PlanEngine.requestDraw({ all: true });
    return true;
  },

  zoomToSelection() {
    const pts = [];
    for (const id of this.selectedIds) {
      const f = this.findEntityById(id);
      if (!f) continue;
      if (f.item.points) pts.push(...f.item.points);
      else if (f.kind === 'wall') pts.push(...[PlanWalls.node(f.item.a), PlanWalls.node(f.item.b)].filter(Boolean));
      else if (f.item.p1) pts.push(f.item.p1, f.item.p2);
      else pts.push({ x: f.item.x, y: f.item.y });
    }
    if (pts.length) PlanEngine.zoomToPoints(pts);
  },

  // Open the menu for the entity under a right-click (selecting it first when
  // it is not already part of the selection). Returns true when shown.
  openContextMenu(e, pt) {
    if (typeof ContextMenu === 'undefined' || !ContextMenu.el) return false;
    const sel = PlanTools._tools && PlanTools._tools.select;
    const stack = sel && sel._hitStack ? sel._hitStack(pt) : [];
    const items = [];
    if (stack.length) {
      const hit = stack.find(id => this.selectedIds.has(id)) || stack[0];
      if (!this.selectedIds.has(hit)) this.selectOnly(hit);
      const f = this.findEntityById(hit);
      if (f) {
        // a room or outdoor area under the pointer (a fitting on top of it does not hide it): the studies that can use it (space-card.js)
        const spaceId = typeof SpaceCard === 'undefined' ? null : stack.find(id => { const q = this.findEntityById(id); return q && q.kind === 'room' && (SpaceCard.isIndoor(q.item) || SpaceCard.isArea(q.item)); });
        if (spaceId) {
          items.push({ label: 'Use this space for…', action: () => SpaceCard.open(spaceId, e.clientX, e.clientY) });
          items.push('---');
        }
        for (const c of this.similarChoices(f)) {
          items.push({ label: `Select similar: ${c.label} (${c.ids.length})`, disabled: c.ids.length < 2,
            action: () => this.selectSimilar(c.ids) });
        }
        // a light fitting with a library luminaire → its photometry
        const ph = f.kind === 'element' && f.item.props && typeof PhotoLib !== 'undefined' ? PhotoLib.get(f.item.props.photoId) : null;
        if (ph) items.push({ label: 'Luminaire data…', action: () => PhotoLib.open(ph.id) });
        if (typeof PlanReroute !== 'undefined' && f.kind === 'element' && PlanReroute.can(f.item)) items.push({ label: 'Re-route from here…', action: () => PlanReroute.start(f.item.id) });
        items.push('---');
      }
      const canRotate = [...this.selectedIds].some(id => {
        const x = this.findEntityById(id);
        return x && x.kind === 'element' && PLAN_DEFS.element(x.item.type) && PLAN_DEFS.element(x.item.type).rotatable;
      });
      const canDup = [...this.selectedIds].some(id => {
        const x = this.findEntityById(id);
        return x && x.kind === 'element' && !x.item.reticId;
      });
      items.push({ label: 'Copy', shortcut: 'Ctrl+C', action: () => this.copySelected() });
      items.push({ label: 'Cut', shortcut: 'Ctrl+X', action: () => this.cutSelected() });
      items.push({ label: 'Paste here', shortcut: 'Ctrl+V', disabled: !this.canPaste(), action: () => this.paste(pt) });
      items.push({ label: 'Duplicate', disabled: !canDup, action: () => this.duplicateSelected() });
      items.push({ label: 'Rotate 90°', shortcut: 'R', disabled: !canRotate, action: () => this.rotateSelected() });
      items.push('---');
      items.push({ label: 'Zoom to selection', action: () => this.zoomToSelection() });
      items.push({ label: 'Delete', shortcut: 'Del', danger: true, action: () => this.deleteSelected() });
    } else {
      const pm = AppState.planMarkup;
      const all = () => [...pm.elements, ...pm.routes, ...pm.trenches, ...pm.crossings, ...(pm.rooms || []),
        ...pm.texts, ...pm.measurements, ...(pm.fireZones || [])].map(x => x.id);
      items.push({ label: 'Paste here', shortcut: 'Ctrl+V', disabled: !this.canPaste(), action: () => this.paste(pt) });
      items.push('---');
      items.push({ label: 'Select all', action: () => this.setSelection(all()) });
      items.push({ label: 'Clear selection', disabled: !this.selectedIds.size, action: () => this.clearSelection() });
      items.push('---');
      items.push({ label: 'Zoom to fit', action: () => PlanEngine.zoomFit() });
    }
    ContextMenu.open(items, e.clientX, e.clientY);
    PlanEngine.requestDraw({ fg: true });
    return true;
  },

  // Auto-name a freshly placed element from its type prefix.
  nextName(type) {
    const def = PLAN_DEFS.element(type);
    const prefix = (def && def.namePrefix) || 'E';
    return this.nextCounter(type, prefix);
  },

  // Generic auto-name counter (trenches, crossings, …) keyed independently.
  nextCounter(key, prefix) {
    const counters = AppState.planMarkup.nameCounters;
    counters[key] = (counters[key] || 0) + 1;
    return `${prefix}${counters[key]}`;
  },

  // ─── Keyboard (returns true when consumed; see app.js routing) ───
  onKeydown(e) {
    const tag = e.target.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || e.target.isContentEditable) return false;
    if (typeof PlanAids !== 'undefined' && PlanAids.onKey(e)) return true;   // F3 / F8 / F10 / F11 and typed length + angle
    if (e.key === 'Escape' && typeof PlanReroute !== 'undefined' && PlanReroute.session) { PlanReroute.cancel(); return true; }   // leave a re-route preview
    if (PlanTools.active && PlanTools.active.keyFirst && PlanTools.active.keyFirst(e)) return true;   // a tool holding a draft (e.g. a shape being drawn) takes Backspace / Esc / Enter before the plan does
    if (e.key === 'Backspace' && PlanTools.draftBack()) return true;   // a draft is open: take its last point back, never delete the selection
    if (e.key === 'Delete' || e.key === 'Backspace') { this.deleteSelected(); return true; }
    if (e.key === 'Escape') { if (typeof ContextMenu !== 'undefined') ContextMenu.close(); PlanTools.set('select'); this.clearSelection(); PlanEngine.requestDraw({ fg: true }); return true; }
    if (e.key === 'Enter') { const c = PlanTools.onKey(e); this.onDraftChanged(); return c; }
    if ((e.ctrlKey || e.metaKey) && !e.altKey) {
      const k = e.key.toLowerCase();
      if (k === 'c') return this.copySelected();
      if (k === 'x') return this.cutSelected();
      if (k === 'v') {   // at the pointer when it is over the plan, else beside the original
        const fg = PlanEngine.fg, over = fg && fg.matches && fg.matches(':hover');
        return this.paste(over && PlanEngine.mouseWorld ? PlanEngine.mouseWorld : null);
      }
      if (k === 'd') return this.duplicateSelected();
      return false;
    }
    if (e.key === 'v' || e.key === 'V') { PlanTools.set('select'); return true; }
    if (e.key === 'g' || e.key === 'G') {
      const s = AppState.planMarkup.settings; s.snapGrid = !s.snapGrid;
      const cb = document.querySelector('[data-snap="snapGrid"]'); if (cb) cb.checked = s.snapGrid;
      this.updateScaleReadout();
      if (typeof UI !== 'undefined' && UI.toast) UI.toast(`Grid snap ${s.snapGrid ? 'on' : 'off'}.`, 'info', 1500);
      return true;
    }
    if (e.key === 'r' || e.key === 'R') { if (this.rotateSelected()) return true; }
    if (e.key.startsWith('Arrow')) {
      // When the plan canvas holds keyboard focus (reached via Tab), arrows
      // navigate the selection between placed items (mirrors the SLD). When
      // focus is elsewhere (mouse editing), arrows keep nudging the selection.
      const fg = (typeof PlanEngine !== 'undefined') ? PlanEngine.fg : null;
      const kbNav = fg && typeof fg.matches === 'function' && fg.matches(':focus-visible');
      if (kbNav) return this._keyboardNavigate(e.key);
    }
    if (e.key.startsWith('Arrow') && this.selectedIds.size) {
      const step = e.shiftKey ? 10 : 1;
      const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
      const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
      if (dx || dy) {
        const wallNodes = new Set();
        for (const id of this.selectedIds) {
          const f = this.findEntityById(id);
          if (!f) continue;
          if (f.kind === 'element') { f.item.x += dx; f.item.y += dy; }
          else if (f.kind === 'wall') { wallNodes.add(f.item.a); wallNodes.add(f.item.b); }
          else if (f.item.points) for (const p of f.item.points) { p.x += dx; p.y += dy; }
        }
        if (wallNodes.size) { for (const id of wallNodes) { const n = PlanWalls.node(id); if (n) { n.x += dx; n.y += dy; } } PlanWalls.rebuild({ quiet: true }); }   // walls move by their corners; the rooms on them follow
        this.reconcileRoutes(this.selectedIds);   // attached cables follow
        this._snapshot(); this.markDirty(); PlanEngine.requestDraw({ fg: true });
        return true;
      }
    }
    return false;
  },

  onToolChanged(id, opts) {
    if (typeof ContextMenu !== 'undefined') ContextMenu.close();
    const PLACERS = (id === 'place' || id === 'route' || id === 'array' || id === 'devpath');
    document.querySelectorAll('.plan-tool-btn[data-tool]').forEach(b =>
      b.classList.toggle('active', b.dataset.tool === id));
    if (!PLACERS && typeof PlanUI !== 'undefined' && PlanUI.paletteEl) {
      PlanUI.paletteEl.querySelectorAll('.plan-pal-item.armed').forEach(b => b.classList.remove('armed'));
    }
    // Live mode/status line (UX-7): what's armed + how to finish/exit.
    this._toolMsg = this._statusFor(id, opts || {});
    if (typeof PlanUI !== 'undefined' && PlanUI.renderPlaceBar) PlanUI.renderPlaceBar(id, opts || {});
    if (typeof PlanUI !== 'undefined' && PlanUI.renderPaletteFooter) PlanUI.renderPaletteFooter();              // the footer says what a click does
    this.onDraftChanged();
    if (typeof SolarBar !== 'undefined') SolarBar.render();
    if (this.mode === 'solar' && this.context === 'plan' && this.refreshProps) this.refreshProps();      // Place array has its own panel; the others show the roof inspector
    // Mobile: after arming a placement tool from the palette drawer, close it
    // so the canvas is tappable.
    if (PLACERS && this._isMobile()) this._closeDrawers();
  },

  // Human-readable status line for an armed tool (UX-7).
  _statusFor(id, opts) {
    const t = opts && opts.type;
    const elName = (ty) => (PLAN_DEFS.element(ty) && PLAN_DEFS.element(ty).name) || ty;
    const rtName = (ty) => (PLAN_DEFS.route(ty) && PLAN_DEFS.route(ty).name) || ty;
    switch (id) {
      case 'select': {
        const pm = AppState.planMarkup;
        if (this.context === 'lighting') {
          if (!pm.plans.length && !(pm.dxfs || []).length && !(pm.rooms || []).length) return typeof LightingWS !== 'undefined' && LightingWS.scope === 'sports' ? 'Pick Sports field and click the centre spot — no drawing needed.' : 'Start with Room from a shape — no drawing needed — or import one in Space › Drawing and trace the rooms.';
          return 'Select a room or fitting to edit it. Pick a tool in the step\'s panel to draw.';
        }
        if (!pm.plans.length && !pm.elements.length && !(pm.dxfs || []).length) {
          return 'Import a plan (Underlays), set the scale, then place parts and draw routes.';
        }
        return matchMedia('(pointer: coarse)').matches ? 'Tap an item to edit it · drag to move' : 'Click an item to edit it · drag to move · arrows nudge · R rotates';
      }
      case 'place': return `Placing: ${elName(t)} — click to place. Esc / Select to stop.`;
      case 'placeSld': return 'Placing linked board — click where it goes on the plan.';
      case 'placeRetic': return 'Placing from Demand — click where it goes on the plan. Esc cancels.';
      case 'array': return `Array: ${elName(t)} — drag a rectangle, then enter columns × rows.`;
      case 'devpath': return `Path: ${elName(t)} — click points, then ✓ Done / Enter to place. Esc cancels.`;
      case 'route': return `Drawing ${rtName(t)} — click points; ✓ Done / Enter finishes, Esc cancels.`;
      case 'trench': return 'Trench — click points; ✓ Done / Enter finishes. Esc cancels.';
      case 'measurement': return t === 'area' ? 'Measure area — click ≥3 corners; ✓ Done / Enter closes it. Esc cancels.' : 'Measure — click points; ✓ Done / Enter finishes. Esc cancels.';
      case 'room': return t === 'outdoor' ? 'Outdoor area — drag a rectangle, or click ≥3 corners and ✓ Done / Enter closes it. Buildings inside are cut out. Esc cancels.' : 'Room — click the room’s inside corners (the walls go outside); ✓ Done / Enter closes it. Esc cancels.';
      case 'firezone': return 'Fire zone — click the corners round the rooms it covers; Enter or the first corner closes it, Backspace takes a corner back. Esc cancels.';
      case 'roomrect': return 'Rectangle room — click two opposite inside corners (or drag); the walls go outside. Esc cancels.';
      case 'detect': return 'Detect — click inside a room to take it with its walls; Shift-click rooms into one; Alt-click a wall drops it. Enter creates, Esc clears.';
      case 'walldetect': return 'Detect walls — from the DXF wall lines (Detect walls on the drawing) or a drawn outline (Pick an outline). Enter creates, Esc clears.';
      case 'wallopening': return `Placing ${t === 'window' ? 'windows' : t === 'opening' ? 'openings' : 'doors'} — click on a wall. Drag one along its wall with Select; Esc stops.`;
      case 'wall': return 'Walls — click corner to corner; click the first corner again to close a room. Enter finishes, Backspace takes the last wall back.';
      case 'perimeter': return 'Perimeter — click points along the fence; ✓ Done / Enter finishes. Esc cancels.';
      case 'roomdetect': return 'Detect room — click inside a room, or Detect all. Shift-click adds, Alt-click subtracts. Esc to stop.';
      case 'sllayout': return typeof SLLayoutUI !== 'undefined' ? SLLayoutUI.hint() : 'Street lighting layout';
      case 'layout': return (typeof PlanLayoutUI !== 'undefined' && PlanLayoutUI.hint) ? PlanLayoutUI.hint() : 'Auto layout — set the roads and the rules, Run, then Create.';
      case 'solararray': return PlanSolarArray.hint();
      case 'roofobject': return SolarBar.hint('object').join(': ');
      case 'solarground': return SolarBar.hint('ground').join(': ') + ' Esc to stop.';
      case 'solarstation': return SolarBar.hint((opts && opts.kind) === 'mv' ? 'stationmv' : 'station').join(': ') + ' Esc to stop.';
      case 'solarspot': return SolarBar.hint('spot').join(': ') + ' Esc to stop.';
      case 'solaraisle': return SolarBar.hint((opts && opts.mode) || 'row').join(': ') + ' Esc to stop.';
      case 'roofedit': return 'Roof editor — click a roof to select it, or place the chosen object on it. Pick the tool on the left.';
      case 'roofkeepout': return 'Keep-out area — click the corners inside a roof; Enter or the first corner closes it, Backspace takes a corner back, Esc cancels.';
      case 'roofdetect': return 'Detect roof — click inside a building, or Detect all; or Draw the outline. Shift-click adds, Alt-click subtracts. Esc to stop.';
      case 'erfdetect': return 'Detect erven — click inside an erf, or Detect all. Shift-click adds, Alt-click subtracts. Esc to stop.';
      case 'crossing': return 'Crossing — click two points. Esc cancels.';
      case 'calibrate': return 'Calibrate — click two points a known distance apart.';
      case 'workarea': return 'Working area — drag a rectangle, or click the corners of a polygon (Enter or the first corner closes, Backspace undoes a corner). Esc cancels.';
      case 'layerfreeze': return 'Freeze layer — click any item of the drawing to hide its whole layer. Esc to stop.';
      case 'crop': return 'Crop — drag the export rectangle (tiny drag clears it).';
      case 'roadstretch': return 'Stretch of the road — click where it starts on the road, then where it ends. Backspace starts again, Esc stops.';
      case 'text': return 'Text — click to place a label.';
      case 'nudgeplan': return 'Move plan — drag the background plan. Esc / Select to stop.';
      case 'align': return 'Align plan — click a feature, then where it belongs (×2).';
      default: return 'Import a plan, calibrate the scale, then place components and draw routes.';
    }
  },

  setInfo(msg) { const el = document.getElementById('plan-info'); if (el && msg != null) el.textContent = msg; },

  // Refresh the status line (with any live draft point count) + the Done/Cancel
  // chip. Called after every tool gesture and on tool change.
  onDraftChanged() {
    const d = (typeof PlanTools !== 'undefined' && PlanTools.draftInfo) ? PlanTools.draftInfo() : null;
    const n = d && d.n;
    this.setInfo(n ? `${this._toolMsg}  ·  ${n} point${n > 1 ? 's' : ''} placed` : this._toolMsg);
    const chip = document.getElementById('plan-action-chip');
    if (chip) chip.classList.toggle('on', !!n);
  },

  // Reveal the properties drawer on a tap (mobile) — called from the select
  // tool's pointer-UP when the gesture didn't move (UX-6).
  openPropsForTap() {
    if (!this._isMobile()) return;
    if (this.context === 'lighting' && typeof LightingWS !== 'undefined') { LightingWS.setBody('item'); return; }
    const props = document.getElementById('plan-props');
    if (props && !props.classList.contains('mobile-open')) {
      document.getElementById('plan-palette')?.classList.remove('mobile-open');
      props.classList.add('mobile-open');
      this._syncDrawerBackdrop();
    }
  },

  // Arrow-key nearest-entity selection when the canvas has keyboard focus
  // (ports the SLD's _keyboardNavigate; UX-17).
  _keyboardNavigate(key) {
    const els = AppState.planMarkup.elements;
    if (!els.length) return false;
    const dirs = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
    const dir = dirs[key]; if (!dir) return false;
    const curId = [...this.selectedIds][0];
    const cur = curId ? els.find(e => e.id === curId) : null;
    let best = null;
    if (!cur) {
      // Entry point: item nearest the visible viewport centre.
      let bx = 0, by = 0;
      if (typeof PlanEngine !== 'undefined') {
        bx = -PlanEngine.view.panX / PlanEngine.view.zoom;
        by = -PlanEngine.view.panY / PlanEngine.view.zoom;
      }
      let bestD = Infinity;
      for (const e of els) { const d = (e.x - bx) ** 2 + (e.y - by) ** 2; if (d < bestD) { bestD = d; best = e; } }
    } else {
      let bestScore = Infinity;
      for (const e of els) {
        if (e.id === cur.id) continue;
        const dx = e.x - cur.x, dy = e.y - cur.y;
        const along = dx * dir[0] + dy * dir[1];
        if (along <= 0) continue;
        const perp = Math.abs(dx * dir[1] - dy * dir[0]);
        const score = along + perp * 2;
        if (score < bestScore) { bestScore = score; best = e; }
      }
    }
    if (!best) return false;
    this.selectOnly(best.id);
    if (typeof PlanEngine !== 'undefined') PlanEngine.requestDraw({ fg: true });
    return true;
  },

  // A plan with nothing on this floor yet: three steps instead of a one-line hint. It is out of the way
  // (top left, like the hint it replaces) so the first part can be placed straight under it.
  refreshEmptyState() {
    const box = document.getElementById('plan-empty'), info = document.getElementById('plan-info');
    if (!box) return;
    const pm = AppState.planMarkup, st = pm.settings || {};
    const solar = this.mode === 'solar';
    // Anything drawn counts: parts, routes, rooms, walls, a solar roof… A plan started without a drawing can also close the card for good
    // (`settings.emptyDismissed`, saved with the plan, so it stays closed after a reload and for everyone on the project).
    const drawn = ['plans', 'dxfs', 'elements', 'routes', 'rooms', 'trenches', 'crossings', 'texts', 'measurements', 'walls'].some(k => (pm[k] || []).length)
      || ((st.solar && st.solar.roofs) || []).length > 0;
    const empty = this.context === 'plan' && !drawn && !st.emptyDismissed;
    box.hidden = !empty;
    if (info) info.hidden = empty;
    if (!box._wired) {
      box._wired = true;
      box.addEventListener('click', (e) => {
        if (e.target.closest('[data-empty="import"]')) this.runAction('import');
        else if (e.target.closest('[data-empty="close"]')) this.dismissEmpty();
        else if (e.target.closest('[data-empty="draw-roof"]')) { this.dismissEmpty(); if (typeof SolarBar !== 'undefined') SolarBar.pick('draw'); }
      });
    }
    if (!empty) return;
    const retic = st.domain === 'retic';
    const close = `<button type="button" class="plan-empty-x" data-empty="close" aria-label="Close: I'll draw on the empty sheet" title="Close: I'll draw on the empty sheet">×</button>`;
    const skip = `<button type="button" class="plan-empty-skip" data-empty="close">No drawing, I'll draw on the empty sheet</button>`;
    if (solar) {
      box.innerHTML = `${close}<div class="plan-empty-title">Start the solar design</div>
        <ol>
          <li><b>Import a drawing to trace roofs from</b><span>A PDF, image or DXF of the site. Detect roof then finds the outlines for you.</span>
            <button type="button" class="plan-btn" data-empty="import">Import plan or DXF…</button></li>
          <li><b>Or draw a roof straight away</b><span>Click its corners on the empty sheet. It starts as a gable with the ridge along its long side.</span>
            <button type="button" class="plan-btn" data-empty="draw-roof">Draw a roof</button></li>
        </ol>${skip}`;
      return;
    }
    box.innerHTML = `${close}<div class="plan-empty-title">Start this ${retic ? 'site' : 'floor'} plan</div>
      <ol>
        <li><b>Import a drawing</b><span>A PDF, image or DXF to draw on. Or skip it and place parts on the empty sheet.</span>
          <button type="button" class="plan-btn" data-empty="import">Import plan or DXF…</button></li>
        <li><b>Set the scale</b><span>A DXF sets it for you. For a PDF or image, click two points a known distance apart.</span></li>
        <li><b>${retic ? 'Detect erven, then place plant' : 'Place the boards and devices'}</b><span>${retic ? 'Detect erven and Auto layout give a first design from the drawing; or pick Minisub / Kiosk in the palette.' : 'Pick a part in the palette, or place the boards listed under From the single line.'}</span></li>
      </ol>${skip}`;
  },
  // Close the start card for this plan (kept with the plan; Underlays still imports a drawing).
  dismissEmpty() {
    const pm = AppState.planMarkup; if (!pm.settings) pm.settings = {};
    pm.settings.emptyDismissed = true;
    this.markDirty();
    this.updateScaleReadout();
  },

  // The Colour by control: site plans that have Demand results. The legend names what the colours mean.
  refreshColourBy() {
    const field = document.getElementById('plan-colour-field'), sel = document.getElementById('plan-colour-select'), lg = document.getElementById('plan-legend');
    if (!field || !sel) return;
    const pm = AppState.planMarkup;
    const can = this.context === 'plan' && pm.settings && pm.settings.domain === 'retic' && !!AppState.reticResults;
    field.hidden = !can;
    if (!sel._wired) {
      sel._wired = true;
      sel.addEventListener('change', () => { PlanEngine.colourBy = sel.value; PlanEngine._cmap = null; this.refreshColourBy(); PlanEngine.requestDraw({ all: true }); });
    }
    if (!can && PlanEngine.colourBy !== 'off') { PlanEngine.colourBy = 'off'; PlanEngine._cmap = null; }
    sel.value = PlanEngine.colourBy;
    if (!lg) return;
    const vd = PlanEngine.colourBy === 'vd', C = PlanEngine.COLOURS, lim = (typeof Retic !== 'undefined' && Retic.settings) ? Retic.settings.maxFeederVD : 7;
    lg.hidden = !can || PlanEngine.colourBy === 'off';
    if (!lg.hidden) lg.innerHTML = `<b>${vd ? 'Volt drop' : 'Cable loading'}</b>`
      + `<span><i style="background:${C.ok}"></i>${vd ? 'within the limit' : 'under 90 %'}</span><span><i style="background:${C.warn}"></i>${vd ? 'within 10 % of it' : '90–100 %'}</span><span><i style="background:${C.bad}"></i>${vd ? `over ${lim} %` : 'over the rating'}</span>`;
  },

  updateScaleReadout() {
    const pm = AppState.planMarkup;
    this.refreshEmptyState();
    this.refreshColourBy();
    const s = pm.scale;
    const calibrated = !!(s && s.factor);
    const cal = document.getElementById('plan-calibrate-btn');
    if (cal) {
      if (!cal._wired) { cal._wired = true; cal.addEventListener('click', () => PlanTools.set('calibrate')); }
      const autoW = calibrated && s.source === 'auto' && (pm.plans || []).length > 0;
      cal.hidden = (calibrated && !autoW) || (document.getElementById('plan-empty') || {}).hidden === false;
    }
    const chip = document.getElementById('plan-scale-chip');
    if (chip) {
      const txt = chip.querySelector('span') || chip;
      const auto = calibrated && s.source === 'auto';
      // An automatic scale (blank plan) only matters once a drawing is under it.
      const autoWarn = auto && ((pm.plans || []).length > 0);
      txt.textContent = calibrated ? (auto ? (autoWarn ? 'Automatic scale — calibrate the drawing' : 'Scale automatic') : s.source === 'dxf' ? 'Scale from DXF' : 'Scale set') : 'Not calibrated — set scale';
      chip.classList.toggle('warn', !calibrated || autoWarn);
      chip.title = calibrated ? (auto ? `Set automatically on a blank plan (1 px = ${s.factor.toFixed(4)} m). An imported drawing is not to scale until you calibrate it: click, then two points a known distance apart.` : `1 px = ${s.factor.toFixed(4)} m — click to calibrate again`) : 'Not calibrated — click, then click two points a known distance apart';
    }
    const st = pm.settings;
    const snap = document.getElementById('plan-snap-chip');
    if (snap) {
      const on = [st.snapGrid && 'grid', st.snapEl && 'parts', st.snapVtx && 'corners', st.snapRoof !== false && typeof PlanSolar !== 'undefined' && PlanSolar.roofs().length && 'roofs', st.snapDxf && 'DXF', st.snapSeg !== false && 'lines', st.snapGuides !== false && 'guides', st.ortho && 'ortho', st.polar && 'polar'].filter(Boolean);
      snap.textContent = on.length ? `Snap: ${on.join(' · ')}` : 'Snap: off';
    }
    const g = document.getElementById('plan-grid-chip');
    if (g) g.textContent = st.showGrid === false ? `Grid ${st.gridSize} m (hidden)` : `Grid ${st.gridSize} m`;
    const sy = document.getElementById('plan-sym-chip');
    if (sy) sy.textContent = `Symbols × ${st.symbolScale || 1}`;
  },

  // ─── Local undo (JSON snapshots of AppState.planMarkup) ───
  _snapshot() {
    if (typeof AppState._stashActiveFloor === 'function') AppState._stashActiveFloor();
    const snap = JSON.stringify(AppState.planMarkup);
    const prev = this._undoStack[this._undoIndex];
    const name = prev !== undefined && snap.length < 3e6 ? UndoNames.plan(prev, snap) : '';
    // Drop any redo tail, push, cap.
    this._undoStack = this._undoStack.slice(0, this._undoIndex + 1);
    this._undoNames = (this._undoNames || []).slice(0, this._undoIndex + 1);
    this._undoStack.push(snap);
    this._undoNames.push(name);
    if (this._undoStack.length > this._maxUndo) { this._undoStack.shift(); this._undoNames.shift(); if (typeof ProjectHistory !== 'undefined') ProjectHistory.shift('plan', 1); }
    this._undoIndex = this._undoStack.length - 1;
    if (typeof ProjectHistory !== 'undefined') ProjectHistory.record('plan', this._undoIndex, name);
    this._syncUndoUi();
  },
  _undoNames: [],
  undoLabel() { return this._undoIndex > 0 ? (this._undoNames[this._undoIndex] || '') : ''; },
  redoLabel() { return this._undoIndex < this._undoStack.length - 1 ? (this._undoNames[this._undoIndex + 1] || '') : ''; },
  _syncUndoUi() {
    const u = UndoNames.title('Undo', this.undoLabel(), 'Ctrl+Z'), r = UndoNames.title('Redo', this.redoLabel(), 'Ctrl+Shift+Z');
    document.querySelectorAll('#plan-toolbar [data-action="undo"], [data-lw-act="undo"]').forEach(b => { b.title = u; b.setAttribute('aria-label', u.replace(/ \(.*\)$/, '')); });
    document.querySelectorAll('#plan-toolbar [data-action="redo"], [data-lw-act="redo"]').forEach(b => { b.title = r; b.setAttribute('aria-label', r.replace(/ \(.*\)$/, '')); });
  },
  snapshot() { this._snapshot(); },

  undo() {
    if (this._undoIndex <= 0) return;
    if (typeof ProjectHistory !== 'undefined' && ProjectHistory.intercept('undo', 'plan')) return;
    const what = this.undoLabel();
    this._undoIndex--;
    this._restore(this._undoStack[this._undoIndex]);
    this._syncUndoUi();
    this._said(what && 'Undid: ' + what);
  },
  redo() {
    if (this._undoIndex >= this._undoStack.length - 1) return;
    if (typeof ProjectHistory !== 'undefined' && ProjectHistory.intercept('redo', 'plan')) return;
    this._undoIndex++;
    this._restore(this._undoStack[this._undoIndex]);
    this._syncUndoUi();
    this._said(this._undoNames[this._undoIndex] && 'Redid: ' + this._undoNames[this._undoIndex]);
  },
  _said(t) { const el = document.getElementById('status-info'); if (el && t) el.textContent = t; },
  _restore(snap) {
    AppState.planMarkup = JSON.parse(snap);
    if (typeof AppState._hydrateActiveFloor === 'function') AppState._hydrateActiveFloor();
    this.selectedIds.clear();
    this.markDirty();
    if (typeof PlanImages !== 'undefined') PlanImages.syncCache();
    if (typeof PlanDxfImport !== 'undefined') PlanDxfImport.syncFloor();
    if (typeof PlanUI !== 'undefined') { PlanUI.renderPalette(); PlanUI.renderProps(); }
    this.updateScaleReadout();
    if (typeof PlanEngine !== 'undefined') PlanEngine.requestDraw({ all: true });
  },
};
