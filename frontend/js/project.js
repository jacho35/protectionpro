/* ProtectionPro — Project Save/Load & Export */

function updateProjectNameDisplay(name) {
  const el = document.getElementById('project-name-display');
  if (el) el.textContent = name || AppState.projectName || 'Untitled Project';
  if (typeof Quote !== 'undefined') Quote.refresh();   // a loaded project may be quoted
}

// Encode one CSV cell (shared by every client-side CSV exporter):
//  - quote cells containing commas, quotes, or line breaks (doubling quotes);
//  - Excel formula-injection guard: prefix ' to TEXT cells starting with
//    = + - @ (component names are the shared-file attack vector). Numeric
//    values are emitted untouched so -1.5 etc. stays a number.
function csvCell(cell) {
  if (cell == null) return '';
  let s = String(cell);
  if (typeof cell === 'string' && /^[=+\-@]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const Project = {
  init() {
    document.getElementById('btn-new').addEventListener('click', () => this.newProject());
    document.getElementById('btn-save').addEventListener('click', () => this.saveProject());
    document.getElementById('btn-open').addEventListener('click', () => this.openProject());
    // Top-bar shortcuts: each one presses the File-menu item of the same name
    for (const k of ['open', 'save', 'share'])
      document.getElementById('btn-top-' + k)?.addEventListener('click', () => document.getElementById('btn-' + k)?.click());
    document.getElementById('btn-close-project')?.addEventListener('click', () => { window.closeAllToolbarMenus?.(); this.closeProject(); });
    document.getElementById('btn-save-as').addEventListener('click', () => this.saveAsProject());

    // Export actions (items live inside the File menu)
    document.getElementById('btn-export-json').addEventListener('click', () => { window.closeAllToolbarMenus?.(); this.exportJSON(); });
    document.getElementById('btn-file-export-json')?.addEventListener('click', () => { window.closeAllToolbarMenus?.(); this.exportJSON(); });
    // Export option: draw all breakers open, or as set on the diagram
    try { this.exportBreakersOpen = localStorage.getItem('protectionpro-export-breakers-open') === '1'; } catch (e) { this.exportBreakersOpen = false; }
    const brkBtn = document.getElementById('btn-export-breakers');
    const brkLabel = () => { brkBtn.textContent = 'Breakers in drawings: ' + (this.exportBreakersOpen ? 'all open' : 'as shown'); };
    brkLabel();
    brkBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.exportBreakersOpen = !this.exportBreakersOpen;
      try { localStorage.setItem('protectionpro-export-breakers-open', this.exportBreakersOpen ? '1' : '0'); } catch (err) { /* private mode */ }
      brkLabel();
    });
    // Export option: how much of each device's data prints beside its symbol
    try { this.exportDetail = JSON.parse(localStorage.getItem('protectionpro-export-detail') || 'null') || null; } catch (e) { this.exportDetail = null; }
    if (!this.exportDetail) this.exportDetail = { level: 'all', groups: { ratings: true, protection: false, results: false, cable: false }, schedule: false };
    const detBtn = document.getElementById('btn-export-detail');
    if (detBtn) {
      this._detailBtnLabel = () => {
        const names = { tags: 'tags only', essential: 'essential', all: 'everything', custom: 'custom' };
        detBtn.textContent = 'Diagram detail: ' + names[this.exportDetail.level] + '…';
      };
      this._detailBtnLabel();
      detBtn.addEventListener('click', (e) => { e.stopPropagation(); window.closeAllToolbarMenus?.(); this.openExportDetail(); });
    }
    document.getElementById('btn-export-svg').addEventListener('click', () => { window.closeAllToolbarMenus?.(); this.exportSVG(); });
    document.getElementById('btn-export-png').addEventListener('click', () => { window.closeAllToolbarMenus?.(); this.exportPNG(); });
    document.getElementById('btn-export-dxf').addEventListener('click', () => { window.closeAllToolbarMenus?.(); this.exportDXF(); });
    document.getElementById('btn-export-diagram-pdf').addEventListener('click', () => { window.closeAllToolbarMenus?.(); this.exportDiagramPDF(); });
    document.getElementById('btn-export-sheets').addEventListener('click', () => { window.closeAllToolbarMenus?.(); SheetPrint.open(); });
    document.getElementById('btn-export-selection').addEventListener('click', () => {
      window.closeAllToolbarMenus?.();
      ExportSelection.open();
    });
    document.getElementById('btn-print-window').addEventListener('click', () => { window.closeAllToolbarMenus?.(); PrintWindow.start(); });
    document.getElementById('btn-export-csv').addEventListener('click', () => { window.closeAllToolbarMenus?.(); this.exportResultsCSV(); });
    document.getElementById('btn-deliverables').addEventListener('click', () => { window.closeAllToolbarMenus?.(); Deliverables.open(); });
    document.getElementById('btn-export-pdf').addEventListener('click', () => { window.closeAllToolbarMenus?.(); this.exportPDF(); });
    document.getElementById('btn-export-template').addEventListener('click', () => { window.closeAllToolbarMenus?.(); Reports.showTemplateEditor(); });
    document.getElementById('btn-boq').addEventListener('click', () => { window.closeAllToolbarMenus?.(); Quantities.open('boq'); });
    document.getElementById('btn-cable-schedules').addEventListener('click', () => { window.closeAllToolbarMenus?.(); Quantities.open('cables'); });
    // Header › Quantities (every tab). Badges are counted when the menu opens.
    document.getElementById('btn-q-boq').addEventListener('click', () => { window.closeAllToolbarMenus?.(); Quantities.open('boq'); });
    document.getElementById('btn-q-cables').addEventListener('click', () => { window.closeAllToolbarMenus?.(); Quantities.open('cables'); });
    document.getElementById('btn-q-meters').addEventListener('click', () => { window.closeAllToolbarMenus?.(); Quantities.open('meters'); });
    document.getElementById('btn-meter-schedule').addEventListener('click', () => { window.closeAllToolbarMenus?.(); Quantities.open('meters'); });
    document.getElementById('btn-q-rates').addEventListener('click', () => { window.closeAllToolbarMenus?.(); Quantities.open('rates'); });
    document.querySelector('#menu-quantities .toolbar-menu-btn').addEventListener('click', () => BOQ.refreshMenuBadges());
    document.getElementById('btn-rates').addEventListener('click', () => { window.closeAllToolbarMenus?.(); Quantities.open('rates'); });
    document.getElementById('btn-export-settings').addEventListener('click', () => { window.closeAllToolbarMenus?.(); Reports.exportSettingsCSV(); });
    document.getElementById('btn-export-aflabels').addEventListener('click', () => { window.closeAllToolbarMenus?.(); Reports.exportArcFlashLabels(); });
    document.getElementById('btn-export-compare').addEventListener('click', () => { window.closeAllToolbarMenus?.(); Reports.showComparisonDialog(); });
    document.getElementById('btn-export-calculations').addEventListener('click', () => { window.closeAllToolbarMenus?.(); Reports.exportCalculationsReport(); });

    // Click project name to rename
    document.getElementById('project-name-display')?.addEventListener('click', async () => {
      const newName = await UI.prompt('Rename project:', AppState.projectName);
      if (newName && newName.trim()) {
        AppState.projectName = newName.trim();
        document.title = `ProtectionPro — ${AppState.projectName}`;
        updateProjectNameDisplay();
        AppState.dirty = true;
      }
    });

    // The File Manager widens the shared calc modal with .modal-wide. Clean
    // it up on the modal's generic close paths (close button, backdrop click)
    // with ONE delegated listener bound here — per-open listeners accumulated
    // and missed the backdrop path. The Escape path is handled in app.js.
    const calcModal = document.getElementById('calc-modal');
    calcModal?.addEventListener('click', (e) => {
      if (e.target === calcModal || e.target.closest('#btn-close-calc')) {
        calcModal.querySelector('.modal-content')?.classList.remove('modal-wide');
      }
    });

    // Load and render recent projects in File menu
    this._loadRecent();
    this._renderRecentMenu();

    // Auto-save: attempt final backup on page unload
    window.addEventListener('beforeunload', (e) => {
      if (AppState.dirty) {
        SaveBackup.write();
      }
      // Warn before discarding unsaved work
      if (AppState.dirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    });
  },

  // Confirm before any action that replaces the current diagram
  async _confirmDiscardUnsaved() {
    if (!AppState.dirty) return true;
    const ok = await UI.confirm('You have unsaved changes that will be lost. Continue?', { danger: true });
    // Discarded on purpose: its browser copy goes too, so it isn't offered again later.
    if (ok) SaveBackup.clear();
    return ok;
  },

  // Project › New: the start screen (type → blank or its sample, recent
  // projects). Each of its actions asks about unsaved work itself; closing
  // it leaves the current project as it was.
  async newProject() {
    if (typeof StartScreen !== 'undefined') { StartScreen.open(); return; }
    if (AppState.dirty) {
      if (!(await UI.confirm('You have unsaved changes. Create new project?', { danger: true }))) return;
    }
    let projectType = null;
    if (typeof Workspaces !== 'undefined' && Workspaces.chooseType) {
      projectType = await Workspaces.chooseType();
      if (!projectType) return;
    }
    this.createBlank(projectType);
  },

  // File › Close project: asks about unsaved work, empties the editor and
  // shows the start screen (its recent list is the way back).
  async closeProject() {
    if (!(await this._confirmDiscardUnsaved())) return;
    this.createBlank(null);
    AppState.dirty = false;
    if (typeof StartScreen !== 'undefined') StartScreen.open();
  },

  // A blank project of the chosen type ({ type, extras, hidden } from
  // Workspaces.readChoice), on the first working tab of that type.
  createBlank(projectType) {
    // Different project from here on — drop the outgoing project's local
    // revisions before reset() rotates the revision namespace.
    RevisionTimeline.clearLocal();
    AppState.reset();
    UndoManager.clear();
    this._currentAccess = 'owner';
    this._applyReadOnly();
    Canvas.updateTransform();
    Canvas.render();
    Properties.clear();
    document.title = 'ProtectionPro — New Project';
    updateProjectNameDisplay('Untitled Project');
    if (projectType) {
      Workspaces.setType(projectType.type, projectType.extras, projectType.hidden);
      AppState.dirty = false;
      // Open on the first step of the chosen type (e.g. the site plan): an
      // empty project's Overview has nothing to say yet.
      const first = Workspaces.visible().find(ws => ws !== 'overview');
      if (first && typeof window.switchWorkspace === 'function') window.switchWorkspace(first);
    }
    if (typeof LFStudy !== 'undefined' && LFStudy.onNetworkReloaded) LFStudy.onNetworkReloaded();
    RevisionTimeline.hide();
  },

  // Open project data that has no saved copy (a start-screen sample): it
  // opens unsaved, so Save makes the user's own project of it.
  openData(data) {
    AppState._validateProjectData(data);
    RevisionTimeline.clearLocal();
    AppState.fromJSON(data);
    UndoManager.clear();
    AppState.projectId = null;
    this._currentAccess = 'owner';
    this._applyReadOnly();
    Canvas.updateTransform();
    if (typeof renderPageTabs === 'function') renderPageTabs();
    Canvas.render();
    Properties.clear();
    document.title = `ProtectionPro — ${AppState.projectName}`;
    updateProjectNameDisplay();
    if (typeof LFStudy !== 'undefined' && LFStudy.onNetworkReloaded) LFStudy.onNetworkReloaded();
    RevisionTimeline.hide();
  },

  // Put project data in the editor (a browser copy, or one combined with the server's version).
  // projectId null = a new, unsaved project; otherwise it stays linked to that project, and
  // `version` is what the next save is checked against.
  loadData(data, { projectId = null, version = null, access = 'owner' } = {}) {
    AppState._validateProjectData(data);
    const same = projectId && String(projectId) === String(AppState.projectId);
    if (!same) RevisionTimeline.clearLocal(); // switching projects
    AppState.fromJSON(data);
    UndoManager.clear();
    AppState.projectId = projectId ? String(projectId) : null;
    AppState.projectVersion = projectId ? version : null;
    this._currentAccess = access || 'owner';
    this._applyReadOnly();
    Canvas.updateTransform();
    if (typeof renderPageTabs === 'function') renderPageTabs();
    Canvas.render();
    Properties.clear();
    document.title = `ProtectionPro — ${AppState.projectName}`;
    updateProjectNameDisplay();
    if (projectId) this._addRecent(projectId, AppState.projectName);
    this._noticeStaleResults();
    if (typeof LFStudy !== 'undefined' && LFStudy.onNetworkReloaded) LFStudy.onNetworkReloaded();
    if (projectId) RevisionTimeline.show(); else RevisionTimeline.hide();
  },

  // Access level of the currently-open project: 'owner' | 'edit' | 'view'.
  _currentAccess: 'owner',

  // Reflect a view-only shared project in the UI: disable Save (Save As still
  // works to fork a personal copy). A fresh/owned/editable project clears it.
  _applyReadOnly() {
    const readOnly = this._currentAccess === 'view';
    AppState.readOnly = readOnly;
    document.body.classList.toggle('readonly-project', readOnly);
    if (readOnly) {
      this._statusMsg('View-only shared project — use “Save As” to save your own copy.');
    }
  },

  // Re-open the File Manager if it's currently showing (used after sign-in).
  refreshProjectViewIfOpen() {
    const modal = document.getElementById('calc-modal');
    const title = document.getElementById('calc-modal-title');
    if (modal && modal.style.display !== 'none' && title && title.textContent === 'File Manager') {
      this.openProject();
    }
  },

  // Save to database (primary save action), falls back to JSON export
  async saveProject() {
    if (AppState.readOnly) {
      UI.toast('This project is shared view-only. Use “Save As” to save your own copy.', 'warning');
      return;
    }
    if (AppState.projectName === 'Untitled Project') {
      const name = await UI.prompt('Project name:', AppState.projectName);
      if (!name) return;
      AppState.projectName = name;
    }

    document.getElementById('status-info').textContent = 'Saving...';
    SaveState.begin();
    try {
      let result;
      try {
        result = await API.saveProject();
      } catch (e) {
        if (e.status !== 409) throw e;
        // Someone else saved since this copy was opened — never overwrite silently.
        SaveBackup.write();
        SaveState.conflict();
        const r = await SaveBackup.resolveConflict();
        if (!r) {
          document.getElementById('status-info').textContent =
            'NOT SAVED — the project changed on the server. Click the save chip to choose what to keep.';
          return;
        }
        if (r.action === 'copy') return this.saveAsProject();
        if (r.action === 'combine') {
          // Their version with my changes on top, checked against their version: save it.
          this.loadData(r.merged, { projectId: AppState.projectId, version: r.version, access: this._currentAccess });
          SaveBackup.markBase(AppState.projectId, r.version, r.theirs);
          AppState.dirty = true;
          SaveState.cancelled();
          return this.saveProject();
        }
        result = await API.saveProject({ overwrite: true });
      }
      AppState.projectId = result.id;
      // Attach any plan-markup images uploaded before this project had an id.
      if (typeof PlanImages !== 'undefined') await PlanImages.claimOrphans(result.id);
      AppState.dirty = false;
      SaveState.saved();
      document.title = `ProtectionPro — ${AppState.projectName}`;
      updateProjectNameDisplay();
      this._addRecent(result.id, AppState.projectName);
      SaveBackup.clear();
      // Create a revision snapshot
      await RevisionTimeline.createRevision('Manual save');
      await RevisionTimeline.show();
      document.getElementById('status-info').textContent = 'Project saved.';
      UI.toast('Project saved', 'success');
      setTimeout(() => {
        document.getElementById('status-info').textContent = '';
      }, 3000);
    } catch (e) {
      this._handleSaveFailure(e);
    }
  },

  // Save failed: stay dirty, keep a silent local backup, and show a
  // persistent error that distinguishes "backend down" from "server error".
  _handleSaveFailure(e) {
    AppState.dirty = true;
    SaveState.failed((e instanceof TypeError) || /failed to fetch|networkerror|load failed/i.test(e.message || ''));
    SaveBackup.write();
    const offline = (e instanceof TypeError) || /failed to fetch|networkerror|load failed/i.test(e.message || '');
    const reason = offline
      ? 'backend unreachable (is the server running?)'
      : `server error: ${e.message}`;
    document.title = `ProtectionPro — ${AppState.projectName} *`;
    UI.toast(`Save failed — ${reason}. Changes NOT saved; local backup kept.`, 'error', 6000);
    // Persistent message — intentionally NOT cleared after a timeout
    document.getElementById('status-info').textContent =
      `SAVE FAILED — ${reason}. Your changes are NOT saved to the database. ` +
      'A local backup was kept; use Output → Project (JSON) to save a copy.';
  },

  // Save As: prompt for new name and save as a new project
  // `givenName` skips the name prompt (the browser-copy dialog has asked already).
  async saveAsProject(givenName) {
    const name = givenName || await UI.prompt('Save as project name:', AppState.projectName + ' (copy)');
    if (!name) return;
    // The copy of the original project in this browser is replaced by the new project's.
    const fromId = AppState.projectId;
    AppState.projectName = name;
    AppState.projectId = null; // Force create new project

    document.getElementById('status-info').textContent = 'Saving...';
    try {
      SaveState.begin();
      const result = await API.saveProject();
      AppState.projectId = result.id;
      // The copy is owned by the current user — clear any view-only lock.
      this._currentAccess = 'owner';
      this._applyReadOnly();
      // Attach any plan-markup images uploaded before this project had an id.
      if (typeof PlanImages !== 'undefined') await PlanImages.claimOrphans(result.id);
      AppState.dirty = false;
      SaveState.saved();
      SaveBackup.clear(fromId);
      SaveBackup.clear(result.id);
      document.title = `ProtectionPro — ${AppState.projectName}`;
      updateProjectNameDisplay();
      this._addRecent(result.id, AppState.projectName);
      document.getElementById('status-info').textContent = 'Project saved as new copy.';
      UI.toast(`Saved as “${AppState.projectName}”`, 'success');
      setTimeout(() => {
        document.getElementById('status-info').textContent = '';
      }, 3000);
    } catch (e) {
      this._handleSaveFailure(e);
    }
  },

  // Export as JSON file (download)
  async exportJSON() {
    const data = AppState.toJSON();
    if (typeof PlanDxfImport !== 'undefined') await PlanDxfImport.bundle(data);   // embed DXF backgrounds
    const json = JSON.stringify(data, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${AppState.projectName || 'project'}.json`;
    a.click();
    URL.revokeObjectURL(url);
    this._statusMsg('Exported project as JSON.');
  },

  // ── Shared export helpers ──

  // Complete CSS for standalone SVG rendering — all symbol classes,
  // annotations, wires, ports — with CSS variables resolved to literals.
  _getExportCSS() {
    return `
      /* Wires */
      .sld-wire { fill: none; stroke: #333; stroke-width: 2; }
      .sld-wire.selected { stroke: #0078d7; stroke-width: 2.5; }

      /* Ports */
      .conn-port { r: 3; fill: #666; stroke: #666; stroke-width: 1.5; }
      .conn-port-hit { display: none; }
      .conn-port.connected { fill: #555; stroke: #555; }

      /* Bus bar */
      .bus-bar { stroke: #222; stroke-width: 4; stroke-linecap: round; }

      /* ── Symbol classes (every component type) ──
         Exports rasterize a detached SVG clone that sees ONLY this
         stylesheet — a new symbol class in symbols.js/symbols.css must be
         mirrored here or it renders invisible (SVG default stroke: none). */
      .symbol-bus { stroke: #222; stroke-width: 4; }
      .symbol-transformer { stroke: #333; stroke-width: 1.5; fill: none; }
      .symbol-generator { stroke: #2e7d32; stroke-width: 1.5; fill: none; }
      .symbol-utility { stroke: #1565c0; stroke-width: 1.5; fill: none; }
      .symbol-motor { stroke: #6a1b9a; stroke-width: 1.5; fill: none; }
      .symbol-cable { stroke: #555; stroke-width: 2; fill: none; }
      .symbol-cb { stroke: #d32f2f; stroke-width: 1.5; }
      .symbol-switch { stroke: #333; stroke-width: 1.5; }
      .symbol-changeover { stroke: #333; stroke-width: 1.5; fill: none; }
      .symbol-changeover .iec-solid { fill: #333; }
      .symbol-fuse { stroke: #e65100; stroke-width: 1.5; fill: none; }
      .symbol-relay { stroke: #1565c0; stroke-width: 1.5; fill: none; }
      .symbol-ct { stroke: #555; stroke-width: 1.5; fill: none; }
      .symbol-pt { stroke: #555; stroke-width: 1.5; fill: none; }
      .symbol-arrester { stroke: #2e7d32; stroke-width: 1.5; fill: none; }
      .symbol-load { stroke: #555; stroke-width: 1.5; fill: none; }
      .symbol-capacitor { stroke: #0097a7; stroke-width: 1.5; fill: none; }
      .symbol-db { stroke: #555; stroke-width: 1.5; fill: none; }
      .symbol-db .symbol-text { stroke: none; fill: #555; }
      .symbol-cb.symbol-open, .symbol-switch.symbol-open, .symbol-changeover.symbol-open { stroke: #999; }
      .symbol-iec.symbol-cb, .symbol-iec.symbol-switch { fill: none; }
      .symbol-load .iec-solid { fill: #555; }
      .symbol-arrester .iec-solid { fill: #2e7d32; }
      .symbol-control { stroke: #455a64; stroke-width: 1.5; fill: none; }
      .symbol-control .symbol-text { stroke: none; fill: #455a64; }
      .ctl-mv-no { transform: rotate(-28deg); }
      .ctl-mv-nc { transform: rotate(0deg); }

      /* Selection outline & editing chrome (never render in export) */
      .comp-outline { stroke: none; fill: none; }
      .select-handle { display: none; }
      .bus-resize-handle { display: none; }
      .wire-bend-point, .wire-bus-end { display: none; }

      /* Annotations — CSS vars resolved to actual hex values */
      .annotation-badge { rx: 4; ry: 4; }
      .fault-annotation .annotation-badge { fill: #fff3e0; stroke: #f57c00; stroke-width: 1; }
      .loadflow-annotation .annotation-badge { fill: #e8f5e9; stroke: #2e7d32; stroke-width: 1; }
      .annotation-text { font-family: "Courier New", Courier, monospace; font-size: 10px; fill: #1a1a2e; }
      .annotation-label { font-size: 9px; fill: #888; }

      /* Data labels */
      .comp-data-label { font-family: "Courier New", Courier, monospace; font-size: 9px; fill: #555; }
      .cable-size-label { font-family: "Courier New", Courier, monospace; }

      /* Overload / warning flags */
      .overload-flag { opacity: 1; }
      .unconnected-warning { opacity: 0.8; }

      /* General text fallback */
      text { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; }

      /* Clean rendering */
      * { shape-rendering: geometricPrecision; }
    `;
  },

  // Clone the live SVG, strip grid/overlay, inject full CSS, resolve CSS
  // variables in inline attributes, and compute the bounding box.
  // Returns { clone, svgW, svgH, minX, minY }
  // ── Export detail level ──
  // Filters each device's data label (.comp-data-label tspans) by group:
  //   results = coloured / load-flow lines, protection = Ir / Im / ST / E/F / Icu,
  //   cable = a cable's length + ampacity, ratings = everything else.
  // 'essential' keeps one defining line per device. Returns the removed
  // lines as schedule rows ({tag, data}).
  _applyExportDetail(clone) {
    const d = this.exportDetail || { level: 'all' };
    const rows = [];
    if (d.level === 'all') return rows;
    const pageComps = AppState.getActivePageComponents ? AppState.getActivePageComponents() : AppState.components;
    const showResults = d.level === 'custom' && d.groups.results;
    const unitRe = /\d\s*(k?W\b|k?VA\b|MVA|MW|kV|Vdc|V\b|A\b|Ah|mm)/i;
    const resultRe = /^(P|Q|S|I|V|Loss|Load)\b[:=\s]|MVAr|\bpu\b|^──/;
    const protRe = /^(Ir=|Im=|ST=|E\/F|Icu\b)/;
    clone.querySelectorAll('.comp-data-label[data-comp-id]').forEach(el => {
      const id = el.getAttribute('data-comp-id');
      const comp = pageComps.get(id) || AppState.components.get(id);
      const tspans = Array.from(el.querySelectorAll('tspan'));
      const info = tspans.map((t, i) => {
        const txt = t.textContent;
        let group = 'ratings';
        if (t.hasAttribute('fill') || resultRe.test(txt)) group = 'results';
        else if (protRe.test(txt)) group = 'protection';
        else if (comp && comp.type === 'cable' && i > 0) group = 'cable';
        return { t, txt, group };
      });
      let keepFirst = null;
      if (d.level === 'essential') keepFirst = info.find(x => x.group !== 'results' && x.group !== 'protection' && unitRe.test(x.txt));
      const kept = info.filter(x => {
        if (d.level === 'tags') return false;
        if (d.level === 'essential') return x === keepFirst;
        return d.groups[x.group];
      });
      const dropped = info.filter(x => !kept.includes(x));
      if (dropped.length) {
        const nm = clone.querySelector(`.sld-component[data-id="${CSS.escape(id)}"] .comp-name-label`);
        const dropText = dropped.filter(x => x.group !== 'results' || !/^[─\s]*(FAULT)?[─\s]*$/.test(x.txt)).map(x => x.txt.trim()).join(' · ');
        if (dropText) rows.push({ tag: (nm && nm.textContent) || id, data: dropText });
      }
      dropped.forEach(x => x.t.remove());
      if (!kept.length) { el.remove(); return; }
      kept.forEach((x, i) => x.t.setAttribute('dy', i === 0 ? 0 : 12));
    });
    if (!showResults) clone.querySelectorAll('.annotation-group').forEach(g => g.remove());
    return rows;
  },

  openExportDetail() {
    const d = this.exportDetail;
    const old = document.getElementById('export-detail-modal');
    if (old) old.remove();
    const wrap = document.createElement('div');
    wrap.id = 'export-detail-modal';
    wrap.setAttribute('style', 'position:fixed;inset:0;background:rgba(0,0,0,.4);z-index:10000;display:flex;align-items:center;justify-content:center');
    const presets = [
      ['tags', 'Tags only', 'Names and nothing else'],
      ['essential', 'Essential', 'Tag plus one defining value per device'],
      ['all', 'Everything', 'Every property, as exported before'],
      ['custom', 'Custom', 'Choose the groups below']
    ];
    const groups = [
      ['ratings', 'Ratings', 'kV, kVA, A, kW'],
      ['protection', 'Protection settings', 'Ir, Im, ST, E/F, Icu'],
      ['results', 'Study results', 'fault / load flow lines and result boxes'],
      ['cable', 'Cable details', 'length, ampacity']
    ];
    const radios = presets.map(([id, l, h]) => `<label style="display:flex;gap:10px;align-items:flex-start;padding:8px 10px;border:1px solid var(--border-color,#ccc);border-radius:6px;cursor:pointer"><input type="radio" name="exd-level" value="${id}" style="margin-top:3px"><span><b>${l}</b><br><span style="font-size:12px;opacity:.75">${h}</span></span></label>`).join('');
    const checks = groups.map(([id, l, h]) => `<label style="display:flex;gap:10px;align-items:center;min-height:28px"><input type="checkbox" data-grp="${id}"><b>${l}</b><span style="font-size:12px;opacity:.75">${h}</span></label>`).join('');
    wrap.innerHTML = `<div role="dialog" aria-label="Diagram export detail" style="background:var(--bg-primary,#fff);color:var(--text-primary,#222);border-radius:10px;padding:22px;width:460px;max-width:92vw;max-height:90vh;overflow:auto;display:flex;flex-direction:column;gap:14px;font-size:14px">
      <div><div style="font-size:18px;font-weight:700">Diagram export detail</div><div style="font-size:12px;opacity:.75">Applies to the diagram PDF, PNG, SVG and DXF</div></div>
      <div style="display:flex;flex-direction:column;gap:6px">${radios}</div>
      <div style="display:flex;flex-direction:column;gap:2px"><div style="font-weight:700;margin-bottom:4px">Show beside symbols (Custom)</div>${checks}</div>
      <label style="display:flex;gap:10px;align-items:center"><input type="checkbox" id="exd-schedule"><span><b>Add equipment schedule</b><br><span style="font-size:12px;opacity:.75">Hidden data listed under the drawing, keyed by tag</span></span></label>
      <div style="display:flex;justify-content:flex-end;gap:8px"><button type="button" id="exd-cancel" class="btn">Cancel</button><button type="button" id="exd-ok" class="btn btn-primary">Save</button></div></div>`;
    document.body.appendChild(wrap);
    const q = (s) => wrap.querySelector(s);
    wrap.querySelectorAll('input[name="exd-level"]').forEach(r => { r.checked = r.value === d.level; });
    wrap.querySelectorAll('input[data-grp]').forEach(c => {
      c.checked = !!d.groups[c.dataset.grp];
      c.addEventListener('change', () => { q('input[name="exd-level"][value="custom"]').checked = true; });
    });
    q('#exd-schedule').checked = !!d.schedule;
    const close = () => wrap.remove();
    q('#exd-cancel').addEventListener('click', close);
    wrap.addEventListener('click', (e) => { if (e.target === wrap) close(); });
    wrap.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
    q('#exd-ok').addEventListener('click', () => {
      const lvl = q('input[name="exd-level"]:checked');
      const groupsOn = {};
      wrap.querySelectorAll('input[data-grp]').forEach(c => { groupsOn[c.dataset.grp] = c.checked; });
      this.exportDetail = { level: lvl ? lvl.value : 'all', groups: groupsOn, schedule: q('#exd-schedule').checked };
      try { localStorage.setItem('protectionpro-export-detail', JSON.stringify(this.exportDetail)); } catch (err) { /* private mode */ }
      if (this._detailBtnLabel) this._detailBtnLabel();
      close();
    });
    q('#exd-ok').focus();
  },

  _prepareExportSVG(pad = 50) {
    const svg = document.getElementById('sld-canvas');

    // Measure the ACTUAL rendered extent — components, wires, name/data
    // labels (freely draggable via nameLabelOffsetX/Y and labelOffsetX/Y),
    // and result annotation badges (also freely draggable) — via getBBox()
    // on the live, attached #diagram-layer, BEFORE cloning/detaching (a
    // detached SVG has no layout, so getBBox() on the clone would return a
    // zero-size box). getBBox() reports children in the group's OWN local
    // space, i.e. excluding #diagram-layer's own pan/zoom transform — the
    // same "world" coordinate system component.x/y live in — so the result
    // is correct regardless of the editor's current pan/zoom. A dragged
    // label/badge sitting far from its component is invisible to a
    // component-position-based box and was silently clipped from every
    // export; getBBox() catches it because it measures what's actually drawn.
    const liveLayer = svg.querySelector('#diagram-layer');
    let minX, minY, maxX, maxY;
    let rendered = null;
    if (liveLayer) {
      try {
        const bb = liveLayer.getBBox();
        if (bb.width > 0 || bb.height > 0) rendered = bb;
      } catch (e) { /* e.g. an ancestor is display:none */ }
    }
    if (rendered) {
      minX = rendered.x; minY = rendered.y;
      maxX = rendered.x + rendered.width; maxY = rendered.y + rendered.height;
    } else {
      // Fallback (empty canvas, or getBBox unavailable): reconstruct from
      // component positions with a generous fixed pad per component.
      minX = Infinity; minY = Infinity; maxX = -Infinity; maxY = -Infinity;
      for (const comp of AppState.components.values()) {
        const def = COMPONENT_DEFS[comp.type];
        const hw = (def.width || 60) / 2 + 80;
        const hh = (def.height || 60) / 2 + 80;
        minX = Math.min(minX, comp.x - hw);
        minY = Math.min(minY, comp.y - hh);
        maxX = Math.max(maxX, comp.x + hw);
        maxY = Math.max(maxY, comp.y + hh);
      }
      if (!isFinite(minX)) { minX = 0; minY = 0; maxX = 800; maxY = 600; }
    }
    minX -= pad; minY -= pad; maxX += pad; maxY += pad;
    const svgW = maxX - minX;
    let svgH = maxY - minY;

    const clone = svg.cloneNode(true);

    clone.setAttribute('viewBox', `${minX} ${minY} ${svgW} ${svgH}`);
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');

    // "Breakers open" export option: redraw each breaker open in the clone
    if (this.exportBreakersOpen) {
      const pageComps = AppState.getActivePageComponents ? AppState.getActivePageComponents() : AppState.components;
      Symbols.exportBreakersOpen = true;
      try {
        for (const comp of pageComps.values()) {
          if (comp.type !== 'cb' || (comp.props && comp.props.state === 'open')) continue;
          const g = clone.querySelector(`.sld-component[data-id="${CSS.escape(comp.id)}"]`);
          if (!g) continue;
          const tpl = document.createElementNS('http://www.w3.org/2000/svg', 'g');
          tpl.innerHTML = Symbols.renderComponent(comp);
          const fresh = tpl.firstElementChild;
          if (!fresh) continue;
          fresh.classList.remove('selected');
          g.replaceWith(fresh);
        }
      } finally { Symbols.exportBreakersOpen = false; }
    }

    // Detail level: drop the data lines the export options turn off
    const scheduleRows = this._applyExportDetail(clone);
    if (this.exportDetail && this.exportDetail.schedule && scheduleRows.length) {
      const NS = 'http://www.w3.org/2000/svg';
      const rowH = 16, top = maxY + 30;
      const g = document.createElementNS(NS, 'g');
      g.setAttribute('class', 'export-schedule');
      const add = (txt, x, y, bold) => {
        const t = document.createElementNS(NS, 'text');
        t.setAttribute('x', x); t.setAttribute('y', y); t.setAttribute('font-size', '11');
        t.setAttribute('font-family', 'Courier New, Courier, monospace'); t.setAttribute('fill', '#222');
        if (bold) t.setAttribute('font-weight', '700');
        t.textContent = txt; g.appendChild(t);
      };
      add('Equipment schedule', minX + pad, top, true);
      add('Tag', minX + pad, top + rowH, true);
      add('Data', minX + pad + 160, top + rowH, true);
      scheduleRows.forEach((r, i) => {
        add(r.tag, minX + pad, top + rowH * (i + 2));
        add(r.data, minX + pad + 160, top + rowH * (i + 2));
      });
      clone.appendChild(g);
      svgH = (top + rowH * (scheduleRows.length + 2)) - minY + pad / 2;
      maxY = minY + svgH;
      clone.setAttribute('viewBox', `${minX} ${minY} ${svgW} ${svgH}`);
    }

    // Strip non-diagram layers
    const grid = clone.querySelector('#grid-bg');
    if (grid) grid.remove();
    const overlay = clone.querySelector('#overlay-layer');
    if (overlay) overlay.remove();
    const diagram = clone.querySelector('#diagram-layer');
    if (diagram) diagram.setAttribute('transform', '');
    // annotation shapes: drop the ones marked not to print, and the selection handles
    clone.querySelectorAll('.sld-shape-noprint, .shape-handle').forEach(n => n.remove());

    // Resolve CSS variables in inline attributes (e.g. var(--bg-primary, #fff))
    // This is critical — canvas/PDF renderers cannot resolve CSS vars.
    const varPattern = /var\(\s*--[^,)]+,\s*([^)]+)\)/g;
    clone.querySelectorAll('*').forEach(el => {
      for (const attr of Array.from(el.attributes)) {
        if (varPattern.test(attr.value)) {
          el.setAttribute(attr.name, attr.value.replace(varPattern, '$1'));
        }
        varPattern.lastIndex = 0;
      }
    });

    // Inject the complete export stylesheet
    const style = document.createElement('style');
    style.textContent = this._getExportCSS();
    clone.insertBefore(style, clone.firstChild);

    return { clone, svgW, svgH, minX, minY };
  },

  // Rasterize an export-ready SVG clone to a canvas and call back with it.
  // callback(canvas, imgW, imgH) — imgW/imgH are the actual pixel dims.
  _rasterizeSVG(clone, svgW, svgH, scale, callback) {
    clone.setAttribute('width', svgW * scale);
    clone.setAttribute('height', svgH * scale);

    const svgStr = new XMLSerializer().serializeToString(clone);
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = svgW * scale;
      canvas.height = svgH * scale;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0);
      callback(canvas, svgW * scale, svgH * scale);
    };
    img.onerror = () => {
      // Fallback: return blank white canvas
      const canvas = document.createElement('canvas');
      canvas.width = svgW * scale;
      canvas.height = svgH * scale;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      callback(canvas, svgW * scale, svgH * scale);
    };
    img.src = 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(svgStr)));
  },

  // ── Export: SVG ──
  exportSVG() {
    const { clone, svgW, svgH } = this._prepareExportSVG();
    clone.setAttribute('width', svgW);
    clone.setAttribute('height', svgH);

    const svgStr = new XMLSerializer().serializeToString(clone);
    const blob = new Blob([svgStr], { type: 'image/svg+xml' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${AppState.projectName || 'diagram'}.svg`;
    a.click();
    URL.revokeObjectURL(url);
    this._statusMsg('Exported diagram as SVG.');
  },

  // ── Export: DXF ──
  // The same export clone as SVG/PNG. Each component is a block (one per
  // symbol variant) carrying its name and data label as visible attributes
  // and its properties + latest results as hidden attributes.
  // `pre` = {clone, suffix}: a prepared export clone (e.g. a selection crop)
  dxfPayload(pre) {
    const { clone } = pre || this._prepareExportSVG();
    const layer = (sel, name) => { const g = clone.querySelector(sel); if (g) g.setAttribute('data-dxf-layer', name); };
    layer('#wires-layer', 'WIRES');
    layer('#annotations-layer', 'ANNOTATIONS');
    const pageComps = AppState.getActivePageComponents ? AppState.getActivePageComponents() : AppState.components;
    clone.querySelectorAll('.sld-component[data-id]').forEach(g => {
      const comp = pageComps.get(g.getAttribute('data-id')) || AppState.components.get(g.getAttribute('data-id'));
      if (!comp) return;
      g.setAttribute('data-dxf-block', comp.type);
      g.setAttribute('data-dxf-key', comp.id);
      g.setAttribute('data-dxf-layer', 'SYMBOLS');
      g.setAttribute('data-dxf-attrs', JSON.stringify(this._dxfCompAttrs(comp)));
      const nm = g.querySelector('.comp-name-label');
      if (nm) nm.setAttribute('data-dxf-attr', 'NAME');
    });
    // Device data labels sit in the annotations layer, linked to their owner.
    clone.querySelectorAll('.comp-data-label[data-comp-id]').forEach(t => {
      t.setAttribute('data-dxf-attr', 'DATA');
      t.setAttribute('data-dxf-owner', t.getAttribute('data-comp-id'));
    });
    return DxfExport.fromSvg(clone, {
      scale: 0.25, geomLayer: 'DIAGRAM', fileName: `${AppState.projectName || 'diagram'}_SLD${pre && pre.suffix ? '_' + pre.suffix : ''}`,
      title: AppState.projectName || '',
      layers: { WIRES: null, SYMBOLS: null, ANNOTATIONS: '#0078d7', TEXT: null },
    });
  },

  exportDXF() {
    const payload = this.dxfPayload();
    if (!payload) { UI.alert('Nothing to export.'); return; }
    return DxfExport.download(payload).then(ok => { if (ok) this._statusMsg('Exported diagram as DXF.'); });
  },

  // A component's DXF attributes: identity, its own ratings/settings, and the
  // latest load flow / fault results that apply to it.
  _dxfCompAttrs(comp) {
    const def = COMPONENT_DEFS[comp.type] || {};
    const a = { NAME: comp.props.name || '', ID: comp.id, TYPE: def.name || comp.type };
    let n = 0;
    for (const [k, v] of Object.entries(comp.props || {})) {
      if (k === 'name' || k.startsWith('_') || v == null || v === '' || typeof v === 'object') continue;
      const tag = k.toUpperCase().replace(/[^A-Z0-9_]+/g, '_').slice(0, 30);
      if (a[tag] != null) continue;
      a[tag] = typeof v === 'number' ? +v.toPrecision(6) : String(v);
      if (++n >= 60) break;
    }
    const lf = AppState.loadFlowResults;
    if (lf && lf.buses && lf.buses[comp.id]) {
      const b = lf.buses[comp.id];
      Object.assign(a, { LF_V_PU: b.voltage_pu?.toFixed(4), LF_V_KV: b.voltage_kv?.toFixed(3), LF_ANGLE_DEG: b.angle_deg?.toFixed(2) });
    }
    const br = lf && Array.isArray(lf.branches) ? lf.branches.find(x => x.elementId === comp.id) : null;
    if (br) Object.assign(a, { LF_P_MW: br.p_mw?.toFixed(4), LF_Q_MVAR: br.q_mvar?.toFixed(4), LF_I_A: br.i_amps?.toFixed(1), LF_LOADING_PCT: br.loading_pct?.toFixed(1) });
    const fr = AppState.faultResults && AppState.faultResults.buses && AppState.faultResults.buses[comp.id];
    if (fr) Object.assign(a, { IK3_KA: fr.ik3?.toFixed(2), IK1_KA: fr.ik1?.toFixed(2) });
    return a;
  },

  // ── Export: PNG ──
  exportPNG() {
    const { clone, svgW, svgH } = this._prepareExportSVG();
    this._rasterizeSVG(clone, svgW, svgH, 2, (canvas) => {
      canvas.toBlob((blob) => {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${AppState.projectName || 'diagram'}.png`;
        a.click();
        URL.revokeObjectURL(url);
        Project._statusMsg('Exported diagram as PNG.');
      }, 'image/png');
    });
  },

  // ── Export: diagram as PDF (client-side via jsPDF) ──
  exportDiagramPDF() {
    const { jsPDF } = window.jspdf || {};
    if (!jsPDF) {
      this._statusMsg('PDF library not loaded.');
      return;
    }
    const { clone, svgW, svgH } = this._prepareExportSVG();
    this._rasterizeSVG(clone, svgW, svgH, 2, (canvas) => {
      const landscape = svgW >= svgH;
      // A3 for large diagrams, A4 otherwise (long edge > ~2000 canvas px)
      const format = Math.max(svgW, svgH) > 2000 ? 'a3' : 'a4';
      const doc = new jsPDF({ orientation: landscape ? 'landscape' : 'portrait', unit: 'mm', format });
      const pageW = doc.internal.pageSize.getWidth();
      const pageH = doc.internal.pageSize.getHeight();
      const margin = 12;
      const headerH = 8;

      // Title line + rule
      const name = AppState.projectName || 'Untitled Project';
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(12);
      doc.text(`${name} — Single Line Diagram`, margin, margin);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8);
      doc.setTextColor(120);
      doc.text(new Date().toLocaleDateString(), pageW - margin, margin, { align: 'right' });
      doc.setDrawColor(180);
      doc.line(margin, margin + 2, pageW - margin, margin + 2);
      doc.setTextColor(0);

      // Fit the diagram into the remaining area, preserving aspect
      const availW = pageW - 2 * margin;
      const availH = pageH - 2 * margin - headerH;
      const scale = Math.min(availW / svgW, availH / svgH);
      const imgW = svgW * scale;
      const imgH = svgH * scale;
      const x = margin + (availW - imgW) / 2;
      const y = margin + headerH + (availH - imgH) / 2;
      // JPEG keeps the file size sane (a large diagram as PNG embeds tens of
      // MB); the rasterizer fills a white background so no alpha is lost
      doc.addImage(canvas.toDataURL('image/jpeg', 0.92), 'JPEG', x, y, imgW, imgH);

      doc.save(`${name.replace(/[^\w-]+/g, '_')}_diagram.pdf`);
      Project._statusMsg('Exported diagram as PDF.');
    });
  },

  // Export analysis results as CSV (client-side, no backend needed)
  exportResultsCSV() {
    const rows = [];
    const name = AppState.projectName || 'project';

    // Fault results
    if (AppState.faultResults && AppState.faultResults.buses) {
      rows.push(['=== FAULT ANALYSIS (IEC 60909) ===']);
      rows.push(['Bus ID', 'Bus Name', 'Voltage (kV)', 'I"k3 (kA)', 'I"k1 (kA)', 'I"kLL (kA)', 'I"kLLG (kA)']);
      for (const [busId, r] of Object.entries(AppState.faultResults.buses)) {
        const comp = AppState.components.get(busId);
        const busName = comp?.props?.name || r.bus_name || busId;
        rows.push([busId, busName, r.voltage_kv ?? '', r.ik3 ?? '', r.ik1 ?? '', r.ikLL ?? '', r.ikLLG ?? '']);
      }
      rows.push([]);

      // Fault branch contributions
      let hasBranches = false;
      for (const [busId, r] of Object.entries(AppState.faultResults.buses)) {
        if (r.branches && r.branches.length > 0) {
          if (!hasBranches) {
            rows.push(['=== FAULT BRANCH CONTRIBUTIONS ===']);
            rows.push(['Faulted Bus', 'Element', 'Type', 'If (kA)', 'Contribution (%)', '|Z_path| (p.u.)', 'Source']);
            hasBranches = true;
          }
          const busComp = AppState.components.get(busId);
          const busName = busComp?.props?.name || r.bus_name || busId;
          for (const br of r.branches) {
            const elComp = AppState.components.get(br.element_id);
            const elName = elComp?.props?.name || br.element_name || br.element_id;
            rows.push([busName, elName, br.element_type, br.ik_ka, br.contribution_pct, br.z_path_mag, br.source_name]);
          }
        }
      }
      if (hasBranches) rows.push([]);
    }

    // Load flow bus results
    if (AppState.loadFlowResults && AppState.loadFlowResults.buses) {
      const lf = AppState.loadFlowResults;
      rows.push(['=== LOAD FLOW RESULTS ===']);
      rows.push(['Method', lf.method, 'Converged', lf.converged, 'Iterations', lf.iterations]);
      rows.push([]);
      rows.push(['Bus ID', 'Bus Name', 'V (p.u.)', 'V (kV)', 'Angle (deg)', 'P (MW)', 'Q (MVAr)']);
      for (const [busId, r] of Object.entries(lf.buses)) {
        const comp = AppState.components.get(busId);
        const busName = comp?.props?.name || busId;
        rows.push([busId, busName, r.voltage_pu, r.voltage_kv, r.angle_deg, r.p_mw, r.q_mvar]);
      }
      rows.push([]);

      // Branch flows
      if (lf.branches && lf.branches.length > 0) {
        rows.push(['=== BRANCH FLOWS ===']);
        rows.push(['Element ID', 'Element Name', 'From Bus', 'To Bus', 'P (MW)', 'Q (MVAr)', 'S (MVA)', 'I (A)', 'Loading (%)', 'Losses (MW)']);
        for (const br of lf.branches) {
          rows.push([
            br.elementId, br.element_name || '', br.from_bus, br.to_bus,
            br.p_mw, br.q_mvar, br.s_mva, br.i_amps, br.loading_pct, br.losses_mw
          ]);
        }
      }
    }

    if (rows.length === 0) {
      this._statusMsg('No analysis results to export. Run fault or load flow first.');
      return;
    }

    const csv = rows.map(row => row.map(csvCell).join(',')).join('\n');

    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${name}_results.csv`;
    a.click();
    URL.revokeObjectURL(url);
    this._statusMsg('Exported analysis results as CSV.');
  },

  // Export full report as PDF (diagram + results)
  // Uses canvas rasterization for the diagram (not addSvgAsImage) so that
  // Server-side PDF report generation
  async exportPDF() {
    this._statusMsg('Generating PDF report...');
    try {
      const blob = await API.generateReport();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${AppState.projectName || 'Untitled'}_report.pdf`;
      a.click();
      URL.revokeObjectURL(url);
      this._statusMsg('Exported report as PDF.');
    } catch (e) {
      this._statusMsg(`PDF export failed: ${e.message}`);
      console.error('PDF export error:', e);
    }
  },

  _statusMsg(msg) {
    document.getElementById('status-info').textContent = msg;
    setTimeout(() => { document.getElementById('status-info').textContent = ''; }, 3000);
  },

  // After loading a project, warn if any persisted study result was computed on
  // an older app/engine version — it is shown for reference but must be re-run.
  _noticeStaleResults() {
    // Only results from an earlier version: ones out of date because of an
    // edit were already flagged before saving, and the chip shows them.
    const stale = (typeof AppState.staleResultSlots === 'function')
      ? AppState.staleResultSlots().filter(s => AppState.staleReason(s) === 'version') : [];
    if (!stale.length) return;
    const names = stale.map(s => (typeof RESULT_SLOT_LABELS !== 'undefined'
      && RESULT_SLOT_LABELS[s]) || s);
    const list = names.length > 3
      ? names.slice(0, 3).join(', ') + ` +${names.length - 3} more`
      : names.join(', ');
    if (typeof UI !== 'undefined' && UI.toast) {
      UI.toast(`⚠ Out-of-date results (${list}) — computed on an earlier version. `
        + 'Re-run to update; they are excluded from reports.', 'warning', 7000);
    }
  },

  // ── Autosave (savestate.js decides when) and the local backup ──

  // The choice lives in SaveState; these keep the old names working.
  toggleAutoSave() { SaveState.setAuto(!SaveState.autoOn()); },
  restoreAutoSave() { /* the preference is read from localStorage on demand */ },

  // Save to the server without asking anything: never overwrites someone else's save.
  async autoSaveNow() {
    if (!AppState.dirty || !AppState.projectId || AppState.readOnly) return;
    SaveState.begin();
    try {
      await API.saveProject();
      AppState.dirty = false;
      SaveState.saved();
      document.title = `ProtectionPro — ${AppState.projectName}`;
      updateProjectNameDisplay();
      SaveBackup.clear();
      // A revision snapshot at most every few minutes, so the timeline isn't one point per edit
      if (SaveState.revisionDue()) {
        SaveState.revisionMade();
        await RevisionTimeline.createRevision('Auto-save');
        await RevisionTimeline.show();
      }
    } catch (e) {
      SaveBackup.write();
      if (e.status === 409) {
        // Never auto-overwrite another editor; the manual Save asks what to do.
        SaveState.conflict();
        document.getElementById('status-info').textContent =
          'Auto-save paused — someone else saved this project. Press Save to choose what to keep.';
        return;
      }
      SaveState.failed((e instanceof TypeError) || /failed to fetch|networkerror|load failed/i.test(e.message || ''));
    }
  },

  // Work not on the server yet (or not saveable) keeps a copy in this browser every couple of minutes.
  startLocalBackup() {
    if (this._backupTimer) return;
    this._backupTimer = setInterval(() => {
      if (AppState.dirty && SaveBackup.write()) this._statusMsg('Unsaved work copied to this browser.');
    }, SaveState.BACKUP_MS);
  },

  // Import from JSON file
  async importFromFile() {
    if (!(await this._confirmDiscardUnsaved())) return;
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json';
    input.addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onerror = () => {
        UI.toast('Could not read the file: ' + (reader.error?.message || 'unknown error'), 'error');
      };
      reader.onload = async (ev) => {
        let data;
        try {
          data = JSON.parse(ev.target.result);
        } catch (err) {
          UI.toast('Not a valid JSON file: ' + err.message, 'error');
          return;
        }
        // Re-store any embedded DXF backgrounds before the project loads.
        if (data && data.planAssets && typeof PlanDxfImport !== 'undefined') await PlanDxfImport.unbundle(data);
        // A Distribution Designer export (proj.buildings) isn't a ProtectionPro
        // project — its buildings/floors import into the Plan workspace, not the
        // SLD. Route it there instead of rejecting it as "not a project".
        if (typeof PlanDdImport !== 'undefined' && PlanDdImport.isDdProject(data)) {
          UI.toast('Distribution Designer project detected — importing into the Plan workspace…', 'info');
          if (typeof switchWorkspace === 'function') switchWorkspace('plan');
          PlanDdImport.importFile(file);
          return;
        }
        try {
          // fromJSON validates the shape and throws on a non-project file
          // BEFORE mutating state, so a bad import leaves the current project
          // untouched. Validate up front so the error is explicit either way.
          AppState._validateProjectData(data);
          RevisionTimeline.clearLocal(); // switching projects
          AppState.fromJSON(data);
          UndoManager.clear();
          AppState.projectId = null; // imported files don't have a DB id
          Canvas.updateTransform();
          if (typeof renderPageTabs === 'function') renderPageTabs();
          Canvas.render();
          Properties.clear();
          document.title = `ProtectionPro — ${AppState.projectName}`;
          updateProjectNameDisplay();
          const nc = AppState.components.size, nw = AppState.wires.size;
          document.getElementById('status-info').textContent =
            `Project imported: ${nc} component${nc === 1 ? '' : 's'}, ${nw} wire${nw === 1 ? '' : 's'}.`;
          UI.toast(`Imported "${AppState.projectName}" — ${nc} component${nc === 1 ? '' : 's'}, ${nw} wire${nw === 1 ? '' : 's'}.`, 'success');
          this._noticeStaleResults();
          if (typeof LFStudy !== 'undefined' && LFStudy.onNetworkReloaded) LFStudy.onNetworkReloaded();
        } catch (err) {
          UI.toast('Invalid project file: ' + err.message, 'error');
        }
      };
      reader.readAsText(file);
    });
    input.click();
  },

  // ── File Manager ──

  _fmFolders: [],
  _fmProjects: [],
  _fmCurrentFolder: null, // null = root
  _fmQuery: '',           // wildcard search over every folder + project
  _recentProjects: [],    // last 3 opened/saved projects

  async openProject() {
    try {
      const [projects, folders] = await Promise.all([
        API.listProjects(),
        API.listFolders(),
      ]);
      this._fmProjects = projects || [];
      this._fmFolders = folders || [];
      this._fmCurrentFolder = null;
      this._fmQuery = '';
      this._renderFileManager();
    } catch (e) {
      this._fmProjects = [];
      this._fmFolders = [];
      this._fmCurrentFolder = null;
      this._renderFileManager();
    }
  },

  // ── Recent projects tracking ──

  _loadRecent() {
    try {
      const raw = localStorage.getItem('protectionpro-recent-projects');
      this._recentProjects = raw ? JSON.parse(raw) : [];
    } catch { this._recentProjects = []; }
  },

  _saveRecent() {
    localStorage.setItem('protectionpro-recent-projects', JSON.stringify(this._recentProjects));
  },

  _addRecent(id, name) {
    id = String(id);
    this._recentProjects = this._recentProjects.filter(r => String(r.id) !== id);
    this._recentProjects.unshift({ id, name, ts: Date.now() });
    if (this._recentProjects.length > 3) this._recentProjects.length = 3;
    this._saveRecent();
    this._renderRecentMenu();
  },

  _renderRecentMenu() {
    const container = document.getElementById('recent-projects-list');
    if (!container) return;
    if (this._recentProjects.length === 0) {
      container.innerHTML = '<span class="dropdown-item disabled" style="color:var(--text-muted);font-size:12px;pointer-events:none;">No recent projects</span>';
      return;
    }
    container.innerHTML = this._recentProjects.map(r => `
      <button class="dropdown-item recent-project-item" data-id="${r.id}">
        <svg width="14" height="14" viewBox="0 0 16 16"><path d="M3 1h7l3 3v9a2 2 0 01-2 2H3a2 2 0 01-2-2V3a2 2 0 012-2z" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M10 1v3h3" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>
        ${this._esc(r.name)}
      </button>
    `).join('');
    container.querySelectorAll('.recent-project-item').forEach(btn => {
      btn.addEventListener('click', async () => {
        window.closeAllToolbarMenus?.();
        this.openById(btn.dataset.id);
      });
    });
  },

  // Open a saved project by id (recent list, notification links). Asks before
  // discarding unsaved work; returns whether the project was loaded.
  async openById(id) {
    if (!(await this._confirmDiscardUnsaved())) return false;
    try {
      const data = await API.loadProject(id);
      RevisionTimeline.clearLocal(); // switching projects
      AppState.fromJSON(data);
      UndoManager.clear();
      AppState.projectId = String(id);
      SaveBackup.rebase();
      Canvas.updateTransform();
      if (typeof renderPageTabs === 'function') renderPageTabs();
      Canvas.render();
      Properties.clear();
      document.title = `ProtectionPro — ${AppState.projectName}`;
      updateProjectNameDisplay();
      this._addRecent(id, AppState.projectName);
      RevisionTimeline.show();
      this._statusMsg('Project loaded.');
      this._noticeStaleResults();
      if (typeof LFStudy !== 'undefined' && LFStudy.onNetworkReloaded) LFStudy.onNetworkReloaded();
      return true;
    } catch (err) {
      UI.toast('Failed to load project: ' + err.message, 'error');
      return false;
    }
  },

  // ── Folder tree builder ──

  _buildFolderTreeHtml(parentId, depth) {
    const children = this._fmFolders
      .filter(f => (f.parent_id || null) === parentId)
      .sort((a, b) => a.name.localeCompare(b.name));
    if (children.length === 0) return '';
    let html = '';
    for (const f of children) {
      const active = f.id === this._fmCurrentFolder ? ' fm-tree-active' : '';
      const indent = depth * 16;
      const hasChildren = this._fmFolders.some(c => c.parent_id === f.id);
      html += `<div class="fm-tree-item${active}" data-folder-id="${f.id}" style="padding-left:${8 + indent}px;">
        <span class="fm-tree-arrow">${hasChildren ? '&#9656;' : ''}</span>
        <svg width="14" height="14" viewBox="0 0 16 16"><path d="M2 4h4l2 2h6v7a1 1 0 01-1 1H2a1 1 0 01-1-1V5a1 1 0 011-1z" fill="var(--accent, #4a9eff)" stroke="var(--accent, #4a9eff)" stroke-width="0.5" opacity="0.85"/></svg>
        <span class="fm-tree-name">${this._esc(f.name)}</span>
      </div>`;
      html += this._buildFolderTreeHtml(f.id, depth + 1);
    }
    return html;
  },

  _renderFileManager() {
    const folderId = this._fmCurrentFolder;
    const query = (this._fmQuery || '').trim();
    const match = this._fmMatcher(query);
    // A search looks through every folder and project (shared ones too) and
    // lists the hits flat; otherwise show just the current folder.
    const folders = query ? this._fmFolders.filter(f => match(f.name))
      : this._fmFolders.filter(f => (f.parent_id || null) === folderId);
    // Only the caller's OWN projects live in the folder tree; projects shared
    // with the caller are grouped in a "Shared with me" section at the root
    // (they belong to the owner's folder namespace, not the caller's).
    const projects = query ? this._fmProjects.filter(p => match(p.name))
      : this._fmProjects.filter(
        p => (p.access === 'owner' || p.access == null) && (p.folder_id || null) === folderId);

    // Breadcrumb
    const crumbs = this._buildBreadcrumbs(folderId);
    const breadcrumbHtml = crumbs.map((c, i) =>
      i === crumbs.length - 1
        ? `<span class="fm-crumb-current">${this._esc(c.name)}</span>`
        : `<a href="#" class="fm-crumb" data-folder-id="${c.id ?? ''}">${this._esc(c.name)}</a>`
    ).join('<span class="fm-crumb-sep">/</span>');

    // Folder tree sidebar
    const rootActive = this._fmCurrentFolder === null ? ' fm-tree-active' : '';
    const treeHtml = `
      <div class="fm-tree-item${rootActive}" data-folder-id="" style="padding-left:8px;">
        <span class="fm-tree-arrow">${this._fmFolders.length > 0 ? '&#9656;' : ''}</span>
        <svg width="14" height="14" viewBox="0 0 16 16"><path d="M2 4h4l2 2h6v7a1 1 0 01-1 1H2a1 1 0 01-1-1V5a1 1 0 011-1z" fill="var(--accent, #4a9eff)" stroke="var(--accent, #4a9eff)" stroke-width="0.5" opacity="0.85"/></svg>
        <span class="fm-tree-name" style="font-weight:600;">All Projects</span>
      </div>
      ${this._buildFolderTreeHtml(null, 1)}`;

    let listHtml = '';

    // Folders first
    folders.sort((a, b) => a.name.localeCompare(b.name));
    for (const f of folders) {
      listHtml += `
        <div class="fm-item fm-folder" data-folder-id="${f.id}">
          <div class="fm-item-icon">
            <svg width="16" height="16" viewBox="0 0 16 16"><path d="M2 4h4l2 2h6v7a1 1 0 01-1 1H2a1 1 0 01-1-1V5a1 1 0 011-1z" fill="var(--accent, #4a9eff)" stroke="var(--accent, #4a9eff)" stroke-width="0.5" opacity="0.85"/></svg>
          </div>
          <div class="fm-item-info">
            <span class="fm-item-name">${this._esc(f.name)}</span>
            ${query ? `<small class="fm-item-date">${this._esc(this._fmPath(f.parent_id || null))}</small>` : ''}
          </div>
          <div class="fm-item-actions">
            <button class="fm-btn fm-btn-rename" data-type="folder" data-id="${f.id}" title="Rename">
              <svg width="12" height="12" viewBox="0 0 16 16"><path d="M11.5 1.5l3 3L5 14H2v-3z" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>
            </button>
            <button class="fm-btn fm-btn-delete" data-type="folder" data-id="${f.id}" title="Delete">
              <svg width="12" height="12" viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.5"/></svg>
            </button>
          </div>
          <button class="fm-more" aria-label="More actions" title="More actions"><svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="12" cy="5" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="12" cy="19" r="1.8"/></svg></button>
        </div>`;
    }

    // Row builder — actions depend on the caller's access level.
    const projectRow = (p) => {
      const access = p.access || 'owner';
      const isOwner = access === 'owner';
      const badge = isOwner ? ''
        : `<span class="fm-access-badge fm-access-${this._esc(access)}">${this._esc(access)}</span>`;
      const ownerTag = (!isOwner && p.owner_email)
        ? `<small class="fm-item-owner">shared by ${this._esc(p.owner_email)}</small>` : '';
      const exportBtn = `
            <button class="fm-btn fm-btn-export" data-id="${p.id}" title="Export as JSON">
              <svg width="12" height="12" viewBox="0 0 16 16"><path d="M8 2v8M4.5 7L8 10.5 11.5 7M2.5 13h11" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>
            </button>`;
      const actions = exportBtn + (isOwner ? `
            <button class="fm-btn fm-btn-rename" data-type="project" data-id="${p.id}" title="Rename">
              <svg width="12" height="12" viewBox="0 0 16 16"><path d="M11.5 1.5l3 3L5 14H2v-3z" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>
            </button>
            <button class="fm-btn fm-btn-move" data-type="project" data-id="${p.id}" title="Move to folder">
              <svg width="12" height="12" viewBox="0 0 16 16"><path d="M2 4h4l2 2h6v7a1 1 0 01-1 1H2a1 1 0 01-1-1V5a1 1 0 011-1z" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M6 10h4M8 8v4" stroke="currentColor" stroke-width="1.2"/></svg>
            </button>
            <button class="fm-btn fm-btn-share" data-type="project" data-id="${p.id}" title="Share">
              <svg width="12" height="12" viewBox="0 0 16 16"><circle cx="4" cy="8" r="1.7" fill="none" stroke="currentColor" stroke-width="1.3"/><circle cx="12" cy="4" r="1.7" fill="none" stroke="currentColor" stroke-width="1.3"/><circle cx="12" cy="12" r="1.7" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M5.5 7.2l5-2.4M5.5 8.8l5 2.4" stroke="currentColor" stroke-width="1.3"/></svg>
            </button>
            <button class="fm-btn fm-btn-delete" data-type="project" data-id="${p.id}" title="Delete">
              <svg width="12" height="12" viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.5"/></svg>
            </button>` : '');
      return `
        <div class="fm-item fm-project" data-project-id="${p.id}">
          <div class="fm-item-icon">
            <svg width="16" height="16" viewBox="0 0 16 16"><path d="M3 1h7l3 3v9a2 2 0 01-2 2H3a2 2 0 01-2-2V3a2 2 0 012-2z" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M10 1v3h3" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>
          </div>
          <div class="fm-item-info">
            <span class="fm-item-name">${this._esc(p.name)}${badge}</span>
            <small class="fm-item-date">${new Date(p.updated_at).toLocaleDateString()}${query && isOwner ? ' · ' + this._esc(this._fmPath(p.folder_id || null)) : ''}${ownerTag}</small>
          </div>
          <div class="fm-item-actions">${actions}</div>
          <button class="fm-more" aria-label="More actions" title="More actions"><svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="12" cy="5" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="12" cy="19" r="1.8"/></svg></button>
        </div>`;
    };

    // Owned projects in the current folder
    projects.sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at));
    for (const p of projects) listHtml += projectRow(p);

    const ownedEmpty = folders.length === 0 && projects.length === 0;

    // "Shared with me" — only at the root level (shared projects aren't in the
    // caller's folder tree).
    let sharedHtml = '';
    if (folderId === null && !query) {
      const shared = this._fmProjects.filter(p => p.access && p.access !== 'owner');
      shared.sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at));
      if (shared.length) {
        sharedHtml = '<div class="fm-section-header">Shared with me</div>'
          + shared.map(projectRow).join('');
      }
    }

    if (ownedEmpty && !sharedHtml) {
      listHtml = `<p class="fm-empty">${query ? 'Nothing matches “' + this._esc(query) + '”.' : 'This folder is empty.'}</p>`;
    }
    listHtml += sharedHtml;

    const modal = document.getElementById('calc-modal');
    const modalContent = modal.querySelector('.modal-content');
    modalContent.classList.add('modal-wide');
    modal.querySelector('#calc-modal-title').textContent = 'File Manager';
    modal.querySelector('#calc-modal-body').innerHTML = `
      <div class="fm-layout">
        <div class="fm-sidebar">
          <div class="fm-sidebar-header">Folders</div>
          <div class="fm-tree">${treeHtml}</div>
        </div>
        <div class="fm-main">
          <div class="fm-breadcrumb">${breadcrumbHtml}</div>
          <div class="fm-toolbar">
            <input id="fm-search" type="search" class="fm-search" placeholder="Search all projects" aria-label="Search projects and folders" autocomplete="off" value="${this._esc(this._fmQuery || '')}">
            <button id="fm-new-folder" class="btn-small">New Folder</button>
            <button id="fm-import-json" class="btn-small btn-primary">Import JSON...</button>
          </div>
          <div class="fm-list">${listHtml}</div>
        </div>
      </div>
    `;
    modal.style.display = '';

    // modal-wide cleanup on close button / backdrop / Escape is handled by
    // the delegated listener in init() and the Escape handler in app.js —
    // no per-open listener here (they accumulated and leaked on Escape).

    // ── Bind events ──

    // Folder tree navigation
    modal.querySelectorAll('.fm-tree-item').forEach(el => {
      el.addEventListener('click', () => {
        const id = el.dataset.folderId;
        this._fmCurrentFolder = id ? parseInt(id) : null;
        this._fmQuery = '';
        this._renderFileManager();
      });
    });

    // Breadcrumbs
    modal.querySelectorAll('.fm-crumb').forEach(el => {
      el.addEventListener('click', (e) => {
        e.preventDefault();
        const id = el.dataset.folderId;
        this._fmCurrentFolder = id ? parseInt(id) : null;
        this._fmQuery = '';
        this._renderFileManager();
      });
    });

    // Navigate into folder
    modal.querySelectorAll('.fm-folder').forEach(el => {
      el.addEventListener('dblclick', () => {
        this._fmCurrentFolder = parseInt(el.dataset.folderId);
        this._fmQuery = '';
        this._renderFileManager();
      });
      el.querySelector('.fm-item-info')?.addEventListener('click', () => {
        this._fmCurrentFolder = parseInt(el.dataset.folderId);
        this._fmQuery = '';
        this._renderFileManager();
      });
    });

    // Open project
    modal.querySelectorAll('.fm-project').forEach(el => {
      el.querySelector('.fm-item-info')?.addEventListener('click', async () => {
        if (!(await this._confirmDiscardUnsaved())) {
          modalContent.classList.remove('modal-wide');
          modal.style.display = 'none';
          return;
        }
        try {
          const data = await API.loadProject(el.dataset.projectId);
          RevisionTimeline.clearLocal(); // switching projects
          AppState.fromJSON(data);
          UndoManager.clear();
          AppState.projectId = el.dataset.projectId;
          SaveBackup.rebase();
          const proj = this._fmProjects.find(p => String(p.id) === String(el.dataset.projectId));
          this._currentAccess = proj ? (proj.access || 'owner') : 'owner';
          this._applyReadOnly();
          Canvas.updateTransform();
          if (typeof renderPageTabs === 'function') renderPageTabs();
          Canvas.render();
          Properties.clear();
          document.title = `ProtectionPro — ${AppState.projectName}`;
          updateProjectNameDisplay();
          this._addRecent(el.dataset.projectId, AppState.projectName);
          RevisionTimeline.show();
          this._statusMsg('Project loaded.');
          this._noticeStaleResults();
          if (typeof LFStudy !== 'undefined' && LFStudy.onNetworkReloaded) LFStudy.onNetworkReloaded();
        } catch (err) {
          UI.toast('Failed to load project: ' + err.message, 'error');
        }
        modalContent.classList.remove('modal-wide');
        modal.style.display = 'none';
      });
    });

    // Wildcard search: re-render, then put the caret back in the box
    const search = document.getElementById('fm-search');
    if (search) {
      if (this._fmRefocus) { search.focus(); search.setSelectionRange(search.value.length, search.value.length); this._fmRefocus = false; }
      search.addEventListener('input', () => {
        this._fmQuery = search.value;
        this._fmRefocus = true;
        this._renderFileManager();
      });
    }

    // Export as JSON (any project you can open, without loading it)
    modal.querySelectorAll('.fm-btn-export').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const p = this._fmProjects.find(x => String(x.id) === btn.dataset.id);
        try {
          const data = await API.exportJSON(btn.dataset.id);
          if (typeof PlanDxfImport !== 'undefined') await PlanDxfImport.bundle(data);
          const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
          const a = document.createElement('a');
          a.href = url;
          a.download = `${(p && p.name) || 'project'}.json`;
          a.click();
          URL.revokeObjectURL(url);
          UI.toast(`Exported “${(p && p.name) || 'project'}” as JSON`, 'success');
        } catch (err) {
          UI.toast('Failed to export: ' + err.message, 'error');
        }
      });
    });

    // New folder
    document.getElementById('fm-new-folder')?.addEventListener('click', async () => {
      const name = await UI.prompt('Folder name:', 'New Folder');
      if (!name) return;
      try {
        const folder = await API.createFolder(name, this._fmCurrentFolder);
        this._fmFolders.push(folder);
        this._renderFileManager();
      } catch (err) {
        UI.toast('Failed to create folder: ' + err.message, 'error');
      }
    });

    // Import JSON
    document.getElementById('fm-import-json')?.addEventListener('click', () => {
      modalContent.classList.remove('modal-wide');
      modal.style.display = 'none';
      this.importFromFile();
    });

    // Rename buttons
    modal.querySelectorAll('.fm-btn-rename').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const type = btn.dataset.type;
        const id = parseInt(btn.dataset.id);
        const current = type === 'folder'
          ? this._fmFolders.find(f => f.id === id)?.name
          : this._fmProjects.find(p => p.id === id)?.name;
        const newName = await UI.prompt(`Rename ${type}:`, current || '');
        if (!newName || newName === current) return;
        try {
          if (type === 'folder') {
            await API.updateFolder(id, { name: newName });
            const f = this._fmFolders.find(f => f.id === id);
            if (f) f.name = newName;
          } else {
            await API.renameProject(id, newName);
            const p = this._fmProjects.find(p => p.id === id);
            if (p) p.name = newName;
            if (AppState.projectId == id) {
              AppState.projectName = newName;
              document.title = `ProtectionPro — ${newName}`;
              updateProjectNameDisplay(newName);
            }
            // Update recents
            const ri = this._recentProjects.findIndex(r => String(r.id) === String(id));
            if (ri >= 0) { this._recentProjects[ri].name = newName; this._saveRecent(); }
          }
          this._renderFileManager();
        } catch (err) {
          UI.toast('Rename failed: ' + err.message, 'error');
        }
      });
    });

    // Share buttons (owned projects only)
    modal.querySelectorAll('.fm-btn-share').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = parseInt(btn.dataset.id);
        const p = this._fmProjects.find(x => x.id === id);
        if (typeof Sharing !== 'undefined') Sharing.open(id, p ? p.name : '');
      });
    });

    // Delete buttons
    modal.querySelectorAll('.fm-btn-delete').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const type = btn.dataset.type;
        const id = parseInt(btn.dataset.id);
        const label = type === 'folder' ? 'folder (contents will be moved to root)' : 'project';
        if (!(await UI.confirm(`Delete this ${label} permanently?`, { danger: true, okText: 'Delete' }))) return;
        try {
          if (type === 'folder') {
            await API.deleteFolder(id);
            this._fmFolders = this._fmFolders.filter(f => f.id !== id);
            this._fmProjects.forEach(p => { if (p.folder_id === id) p.folder_id = null; });
            this._fmFolders.forEach(f => { if (f.parent_id === id) f.parent_id = null; });
          } else {
            await API.deleteProject(id);
            this._fmProjects = this._fmProjects.filter(p => p.id !== id);
            if (AppState.projectId == id) AppState.projectId = null;
            // Remove from recents
            this._recentProjects = this._recentProjects.filter(r => String(r.id) !== String(id));
            this._saveRecent();
            this._renderRecentMenu();
          }
          this._renderFileManager();
        } catch (err) {
          UI.toast('Delete failed: ' + err.message, 'error');
        }
      });
    });

    // Phones: one ⋯ button per row opens a bottom sheet of labelled actions
    // that delegate to the row's own (CSS-hidden) icon buttons.
    modal.querySelectorAll('.fm-more').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this._fmActionSheet(btn.closest('.fm-item'));
      });
    });

    // Move project buttons
    modal.querySelectorAll('.fm-btn-move').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = parseInt(btn.dataset.id);
        this._showMoveDialog(id);
      });
    });
  },

  _fmActionSheet(row) {
    if (!row) return;
    const defs = [
      ['export', 'Download JSON', 'M12 4v11M7.5 10.5L12 15l4.5-4.5M5 19h14'],
      ['rename', 'Rename', 'M4 20h4L19 9l-4-4L4 16zM13 7l4 4'],
      ['move', 'Move to folder…', 'M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2zM12 11v5M9.5 13.5h5'],
      ['share', 'Share…', 'M18 8a3 3 0 100-6 3 3 0 000 6zM6 15a3 3 0 100-6 3 3 0 000 6zM18 22a3 3 0 100-6 3 3 0 000 6zM8.6 13.5l6.8 4M15.4 6.5l-6.8 4'],
    ];
    const name = row.querySelector('.fm-item-name')?.textContent || '';
    const item = (act, label, d, cls = '') => `<button class="fm-sheet-item${cls}" data-act="${act}">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>${label}</button>`;
    const items = defs.filter(([a]) => row.querySelector('.fm-btn-' + a))
      .map(([a, l, d]) => item(a, l, d)).join('');
    const del = row.querySelector('.fm-btn-delete')
      ? '<div class="fm-sheet-sep"></div>' + item('delete', 'Delete', 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3', ' fm-sheet-danger') : '';
    const wrap = document.createElement('div');
    wrap.className = 'fm-sheet-backdrop';
    wrap.innerHTML = `<div class="fm-sheet" role="dialog" aria-label="Actions for ${this._esc(name)}">
      <div class="fm-sheet-grip"></div>
      <div class="fm-sheet-title">${this._esc(name)}</div>${items}${del}</div>`;
    const close = () => wrap.remove();
    wrap.addEventListener('click', (e) => {
      if (e.target === wrap) return close();
      const b = e.target.closest('.fm-sheet-item');
      if (!b) return;
      close();
      row.querySelector('.fm-btn-' + b.dataset.act)?.click();
    });
    document.body.appendChild(wrap);
  },

  _showMoveDialog(projectId) {
    const project = this._fmProjects.find(p => p.id === projectId);
    if (!project) return;

    // Build folder options
    let options = '<option value="">Root (no folder)</option>';
    for (const f of this._fmFolders) {
      const path = this._getFolderPath(f.id);
      const selected = f.id === project.folder_id ? ' selected' : '';
      options += `<option value="${f.id}"${selected}>${this._esc(path)}</option>`;
    }

    const modal = document.getElementById('calc-modal');
    const body = modal.querySelector('#calc-modal-body');
    // Save current body so we can restore
    const prevHtml = body.innerHTML;
    modal.querySelector('#calc-modal-title').textContent = `Move "${project.name}"`;
    body.innerHTML = `
      <div style="margin-bottom:12px;">Select destination folder:</div>
      <select id="fm-move-target" style="width:100%;padding:8px;border:1px solid var(--border-color);border-radius:4px;background:var(--bg-primary);color:var(--text-primary);">
        ${options}
      </select>
      <div style="display:flex;gap:8px;margin-top:16px;justify-content:flex-end;">
        <button id="fm-move-cancel" class="btn-small">Cancel</button>
        <button id="fm-move-confirm" class="btn-small btn-primary">Move</button>
      </div>
    `;

    document.getElementById('fm-move-cancel').addEventListener('click', () => {
      modal.querySelector('#calc-modal-title').textContent = 'File Manager';
      body.innerHTML = prevHtml;
      this._renderFileManager();
    });

    document.getElementById('fm-move-confirm').addEventListener('click', async () => {
      const target = document.getElementById('fm-move-target').value;
      const folderId = target ? parseInt(target) : null;
      try {
        await API.moveProject(projectId, folderId);
        project.folder_id = folderId;
        modal.querySelector('#calc-modal-title').textContent = 'File Manager';
        this._renderFileManager();
      } catch (err) {
        UI.toast('Move failed: ' + err.message, 'error');
      }
    });
  },

  // * = any run, ? = one character, words in any order; case-insensitive.
  _fmMatcher(q) {
    const terms = q.toLowerCase().split(/\s+/).filter(Boolean).map(t =>
      new RegExp(t.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')));
    return (name) => { const n = String(name || '').toLowerCase(); return terms.every(r => r.test(n)); };
  },

  _fmPath(folderId) {
    const parts = [];
    let id = folderId;
    while (id !== null && parts.length < 20) {
      const f = this._fmFolders.find(x => x.id === id);
      if (!f) break;
      parts.unshift(f.name);
      id = f.parent_id || null;
    }
    return 'Root' + parts.map(n => ' / ' + n).join('');
  },

  _buildBreadcrumbs(folderId) {
    const crumbs = [{ id: null, name: 'Root' }];
    let currentId = folderId;
    const chain = [];
    while (currentId !== null) {
      const folder = this._fmFolders.find(f => f.id === currentId);
      if (!folder) break;
      chain.unshift({ id: folder.id, name: folder.name });
      currentId = folder.parent_id || null;
    }
    return crumbs.concat(chain);
  },

  _getFolderPath(folderId) {
    const parts = [];
    let currentId = folderId;
    while (currentId !== null) {
      const folder = this._fmFolders.find(f => f.id === currentId);
      if (!folder) break;
      parts.unshift(folder.name);
      currentId = folder.parent_id || null;
    }
    return '/ ' + parts.join(' / ');
  },

  _esc(str) {
    const d = document.createElement('div');
    d.textContent = str;
    return d.innerHTML;
  },
};
