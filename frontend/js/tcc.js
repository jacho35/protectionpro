/* ProtectionPro — Time-Current Curve (TCC) Chart Engine
 *
 * Renders a log-log TCC chart on an HTML5 canvas with:
 *   - IDMT relay curves (IEC 60255 / IEEE C37.112)
 *   - gG fuse pre-arcing curves (IEC 60269)
 *   - CB trip curves (MCCB/ACB)
 *   - Transformer & cable thermal damage curves
 *   - Multi-tab views (auto by voltage + custom)
 *   - Voltage reference: all currents referred to selectable base voltage
 *   - Interactive curve dragging (relay pickup/TDS, CB settings)
 *   - Per-tab export: PNG, PDF, CSV
 *   - Automatic coordination / grading margin checks
 */

const TCC = {
  // Chart configuration
  canvas: null,
  ctx: null,
  devices: [],   // Array of { id, name, type, color, visible, voltage_kv, tabId, ... }

  // Log-log axis ranges
  currentMin: 1,       // Amps
  currentMax: 100000,  // Amps
  timeMin: 0.001,      // Seconds (1ms)
  timeMax: 1000,       // Seconds

  // Chart drawing area (set on render)
  plotLeft: 70,
  plotTop: 30,
  plotRight: 0,   // computed
  plotBottom: 0,   // computed
  plotWidth: 0,
  plotHeight: 0,

  // Device colors (assigned round-robin)
  palette: [
    '#d32f2f', '#1565c0', '#2e7d32', '#f57c00', '#6a1b9a',
    '#00838f', '#c62828', '#283593', '#1b5e20', '#e65100',
  ],
  colorIndex: 0,

  // Coordination settings
  gradingMargin: 0.3,  // seconds

  // ── Tab system ──
  tabs: [],        // Array of { id, name, isVoltageTab, voltage_kv }
  activeTabId: null,
  // Plot reference kV: every current is referred to it (ETAP's "Plot Ref. kV").
  // _refMode is 'auto' (the tab's voltage, or the highest voltage on the All tab),
  // 'none' (device amps, no scaling) or a number in kV. Saved with a view's zoom.
  _refMode: 'auto',
  get referenceVoltage() {
    const m = this._refMode;
    if (typeof m === 'number') return m;
    if (m !== 'auto') return null;
    const tab = this.tabs.find(t => t.id === this.activeTabId);
    if (tab && tab.voltage_kv) return tab.voltage_kv;
    return (this._voltageOptions && this._voltageOptions[0]) || null;
  },
  set referenceVoltage(v) { this._refMode = v == null ? 'none' : v; },

  // ── Selected device for settings panel ──
  selectedDeviceIndex: -1,

  // ── Focused grading mode (opened from properties panel) ──
  _focusedMode: false,
  _focusedCompId: null,

  // ── Fault current markers ──
  showFaultMarkers: true,

  // ── Comparison mode ──
  compareMode: false,
  compareTabId: null, // second tab ID for comparison

  // Ten hand-picked colours, then evenly spaced hues (golden angle) so a large
  // network never repeats a colour
  _nextColor() {
    const i = this.colorIndex++;
    if (i < this.palette.length) return this.palette[i];
    return `hsl(${Math.round((i * 137.508) % 360)}, 62%, ${i % 2 ? 40 : 48}%)`;
  },

  // ── Large-network state ──
  _pathOnly: false,            // chart / list / checks limited to the source → endpoint path
  _pathSetCache: null,
  _deviceFilter: '',           // device-list search text
  _collapsedGroups: new Set(), // device-list group indexes collapsed by the user
  _soloIdx: -1,                // device shown alone (solo), with _soloBackup to restore
  _soloBackup: null,
  _hoverDevIdx: -1,            // curve under the pointer (busy charts)
  _busy: false,                // more visible curves than can be read at once
  _coordShowAll: false,        // ungroup the coordination results
  _coordFailsOnly: false,
  _coordOpen: new Set(),       // upstream device names expanded in the grouped results

  // ── Coordination rows / focus, pinned cursor, auto-coordinate preview ──
  _coordRows: [],         // graded pairs from the last coordination check
  _pairFocus: null,       // key of the row highlighted on the chart
  _cursor: null,          // pinned cursor current (display amps) or null
  _autoPreview: null,     // { before: Map(dev -> settings), changes, failures } while previewing
  _autoNote: null,        // one-shot message shown above the coordination table

  // ── View limits + pan state ──
  _viewLimits: { iMin: 0.1, iMax: 1e7, tMin: 1e-4, tMax: 1e5 },
  _pan: null,        // { x0, y0, cMin, cMax, tMin, tMax, moved } while dragging empty plot

  // ── Curve drag state ──
  _curveDrag: null,  // { devIndex, mode: 'pickup'|'tds'|'magnetic', startX, startY, origValue }
  _curveHandles: [], // { devIndex, mode, x, y, r } for hit-testing

  // ── Initialisation ──

  init() {
    this.canvas = document.getElementById('tcc-canvas');
    if (!this.canvas) return;
    this.ctx = this.canvas.getContext('2d');
    this._bindEvents();
    this._initMiniSLD();
    this._initCompact();
  },

  // ── Compact layout (phones, short landscape screens) ──
  // One bottom sheet (Devices · Settings · Checks · Path) replaces the side panel,
  // the checks drawer and the mini-SLD column. The existing sections are MOVED into
  // the sheet (not rebuilt) so every id and listener keeps working; leaving compact
  // mode moves them back. CSS lives in mobile.css, keyed on .tcc-compact.
  _compactOn: false,
  _sheetTab: 'devices',

  _initCompact() {
    this._compactMQ = window.matchMedia('(max-width: 768px), (max-height: 520px)');
    this._landscapeMQ = window.matchMedia('(orientation: landscape)');
    this._coarseMQ = window.matchMedia('(pointer: coarse)');
    for (const mq of [this._compactMQ, this._landscapeMQ]) mq.addEventListener('change', () => this._applyCompact());
    document.querySelectorAll('.tcc-sheet-tab').forEach(b =>
      b.addEventListener('click', () => this._showSheetTab(b.dataset.sheetTab)));
    this._applyCompact();
  },

  _applyCompact() {
    const modal = document.getElementById('tcc-modal');
    if (!modal) return;
    const compact = this._compactMQ.matches;
    const landscape = compact && this._landscapeMQ.matches;
    modal.classList.toggle('tcc-compact', compact);
    modal.classList.toggle('tcc-compact-landscape', landscape);
    if (compact && !this._compactOn) this._moveIntoSheet();
    else if (!compact && this._compactOn) this._moveOutOfSheet();
    this._compactOn = compact;

    // Compare needs the width: not offered on a portrait phone
    if (compact && !landscape && this.compareMode) {
      this.compareMode = false;
      this.compareTabId = null;
      const btn = document.getElementById('btn-tcc-compare');
      if (btn) { btn.classList.remove('active'); btn.setAttribute('aria-pressed', 'false'); }
      const sec = document.getElementById('tcc-compare-section');
      if (sec) sec.style.display = 'none';
    }
    if (compact) this._showSheetTab(this._sheetTab);
    else modal.classList.remove('tcc-sheet-tall');
    requestAnimationFrame(() => this.render());
  },

  _moveIntoSheet() {
    this._placeholders = [];
    const moves = [
      ['tcc-devices-section', 'tcc-sheet-pane-devices'],
      ['tcc-selected-section', 'tcc-sheet-pane-settings'],
      ['tcc-drawer', 'tcc-sheet-pane-checks'],
      ['tcc-mini-sld', 'tcc-sheet-pane-path'],
    ];
    const chartArea = document.querySelector('.tcc-chart-area');
    const cursor = document.getElementById('tcc-cursor-panel'); // sits under the chart as a chip row
    for (const [id, paneId] of moves) {
      const node = document.getElementById(id), pane = document.getElementById(paneId);
      if (node && pane) this._movePlaced(node, pane);
    }
    if (cursor && chartArea) this._movePlaced(cursor, chartArea);
    this._setDrawerOpen(true);
    document.getElementById('tcc-sheet').hidden = false;
  },

  _moveOutOfSheet() {
    document.getElementById('tcc-sheet').hidden = true;
    for (const { node, ph } of (this._placeholders || []).reverse()) {
      if (ph.parentNode) { ph.parentNode.insertBefore(node, ph); ph.remove(); }
    }
    this._placeholders = [];
  },

  _movePlaced(node, target) {
    const ph = document.createComment('tcc-placeholder');
    node.parentNode.insertBefore(ph, node);
    target.appendChild(node);
    this._placeholders.push({ node, ph });
  },

  _showSheetTab(tab) {
    this._sheetTab = tab;
    document.querySelectorAll('.tcc-sheet-tab').forEach(b => {
      const on = b.dataset.sheetTab === tab;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    for (const t of ['devices', 'settings', 'checks', 'path']) {
      const pane = document.getElementById('tcc-sheet-pane-' + t);
      if (pane) pane.hidden = t !== tab;
    }
    // Settings and Checks get a taller sheet; the chart keeps its minimum height
    document.getElementById('tcc-modal')?.classList.toggle('tcc-sheet-tall', tab === 'settings' || tab === 'checks');
    if (tab === 'path') requestAnimationFrame(() => this._renderMiniSLD());
  },

  // After a (re)open: start the touch cursor, and land on the right sheet tab
  _afterOpenCompact(fromDevice) {
    if (!this._compactOn) return;
    if (this._cursor == null) this._setCursorMode(true);
    this._showSheetTab(fromDevice ? 'settings' : (this._sheetTab || 'devices'));
    this.render();
  },

  // − / + buttons around number inputs (touch has no arrow keys)
  _addSteppers(container) {
    if (!container || !(this._compactOn || (this._coarseMQ && this._coarseMQ.matches))) return;
    container.querySelectorAll('input[type="number"]').forEach(input => {
      if (input.parentNode.classList.contains('tcc-stepper')) return;
      const wrap = document.createElement('div');
      wrap.className = 'tcc-stepper';
      input.parentNode.insertBefore(wrap, input);
      input.setAttribute('inputmode', 'decimal');
      const mk = (txt, label, dir) => {
        const b = document.createElement('button');
        b.type = 'button'; b.textContent = txt; b.setAttribute('aria-label', label);
        b.addEventListener('click', () => {
          const step = parseFloat(input.step) || 1;
          const decimals = (String(input.step || '1').split('.')[1] || '').length;
          let v = (parseFloat(input.value) || 0) + dir * step;
          if (input.min !== '') v = Math.max(parseFloat(input.min), v);
          if (input.max !== '') v = Math.min(parseFloat(input.max), v);
          input.value = v.toFixed(decimals);
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.dispatchEvent(new Event('change', { bubbles: true }));
        });
        return b;
      };
      const lbl = input.closest('.tcc-form-row')?.querySelector('label')?.textContent?.trim() || 'value';
      wrap.append(mk('−', `Decrease ${lbl}`, -1), input, mk('+', `Increase ${lbl}`, 1));
    });
  },

  // Label drag state
  _labelRects: [],    // Array of { devIndex, x, y, w, h } for hit-testing
  _labelDrag: null,   // { devIndex, startX, startY, origOX, origOY }

  _bindEvents() {
    // Resize observer to keep canvas sharp
    const container = this.canvas.parentElement;
    const ro = new ResizeObserver(() => this.render());
    ro.observe(container);

    // Pointer Events: mouse, touch and pen share one path. The canvas captures the
    // pointer on press so drags keep tracking outside it; two touches pinch-zoom.
    this.canvas.tabIndex = 0;
    this.canvas.setAttribute('aria-label', 'Time-current chart. Arrow keys nudge the selected device\u2019s handles.');
    this._pointers = new Map(); // pointerId -> { x, y } (client px)

    this.canvas.addEventListener('pointermove', (e) => {
      if (this._pointers.has(e.pointerId)) this._pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this._pinch) {
        this._pinchMove();
      } else if (this._curveDrag) {
        this._handleCurveDragMove(e);
      } else if (this._labelDrag) {
        this._handleLabelDragMove(e);
      } else if (this._pan) {
        this._panMove(e);
      } else if (e.pointerType === 'mouse') {
        this._handleHover(e);
      }
    });
    this.canvas.addEventListener('pointerleave', (e) => {
      if (e.pointerType !== 'mouse' || this.canvas.hasPointerCapture?.(e.pointerId)) return;
      this._tooltip = null;
      this.render();
    });

    // Press: curve handle drag, label drag, or (empty plot) pan / click-to-select
    this.canvas.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      this._pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      try { this.canvas.setPointerCapture(e.pointerId); } catch (_) { /* synthetic pointers */ }
      this.canvas.focus({ preventScroll: true });
      if (this._pointers.size === 2 && !(this.compareMode && this.compareTabId)) {
        this._pinchStart();
        return;
      }
      if (this._pointers.size > 1) return;
      if (!this._handleCurveDragStart(e)) {
        this._handleLabelDragStart(e);
        if (!this._labelDrag) {
          this._panStart(e);
        }
      }
    });
    const release = (e) => {
      this._pointers.delete(e.pointerId);
      if (this._pinch) {
        if (this._pointers.size < 2) this._pinch = null;
        return;
      }
      if (this._curveDrag) {
        this._finishCurveDrag();
        this._curveDrag = null;
        this.canvas.style.cursor = '';
      }
      if (this._labelDrag) {
        const ld = this._labelDrag;
        this._labelDrag = null;
        this.canvas.style.cursor = '';
        // A click on a label (no drag) selects its curve; a drag keeps the selection
        if (!ld.moved && e.type === 'pointerup') this.selectDevice(ld.devIndex);
        else this._renderCalloutEditor();
      }
      if (this._pan) {
        const moved = this._pan.moved;
        this._pan = null;
        this.canvas.style.cursor = '';
        // A press without movement is a tap/click: select the nearest curve
        if (!moved && e.type === 'pointerup') this._handleCurveSelect(e);
      }
    };
    this.canvas.addEventListener('pointerup', release);
    this.canvas.addEventListener('pointercancel', release);

    // Keyboard: arrow keys nudge the selected device's handles
    this.canvas.addEventListener('keydown', (e) => {
      if (this._nudgeSelected(e)) e.preventDefault();
    });

    // Wheel zoom about the cursor (Shift: current only, Alt: time only)
    this.canvas.addEventListener('wheel', (e) => {
      if (this.compareMode && this.compareTabId) return;
      const rect = this.canvas.getBoundingClientRect();
      const fx = (e.clientX - rect.left - this.plotLeft) / this.plotWidth;
      const fy = 1 - (e.clientY - rect.top - this.plotTop) / this.plotHeight;
      e.preventDefault();
      const delta = Math.max(-300, Math.min(300, e.deltaY || e.deltaX));
      const factor = Math.exp(-delta * 0.0015);
      this._zoomAt(Math.max(0, Math.min(1, fx)), Math.max(0, Math.min(1, fy)), factor,
        { x: !e.altKey, y: !e.shiftKey });
    }, { passive: false });
    this.canvas.addEventListener('dblclick', () => this.fitView());

    // Toolbar: zoom / fit
    const bind = (id, fn) => { const el = document.getElementById(id); if (el) el.addEventListener('click', fn); };
    bind('btn-tcc-zoom-in', () => this._zoomAt(0.5, 0.5, 1.5, { x: true, y: true }));
    bind('btn-tcc-zoom-out', () => this._zoomAt(0.5, 0.5, 1 / 1.5, { x: true, y: true }));
    bind('btn-tcc-fit', () => this.fitView());

    // Faults menu
    bind('btn-tcc-fault-menu', () => this._openFaultMenu(document.getElementById('tcc-fault-menu').hidden));
    bind('tcc-fault-backdrop', () => this._openFaultMenu(false));
    document.getElementById('tcc-fault-menu')?.addEventListener('change', () => this._readFaultMenu());
    document.addEventListener('click', (e) => {
      const m = document.getElementById('tcc-fault-menu');
      if (m && !m.hidden && !e.target.closest('#tcc-fault-menu, #btn-tcc-fault-menu')) this._openFaultMenu(false);
    });

    // Saved views: picker, bar buttons, save dialog
    bind('btn-tcc-view', (e) => {
      const menu = document.getElementById('tcc-view-menu');
      this._openViewMenu(menu.hidden);
    });
    bind('tcc-view-backdrop', () => this._openViewMenu(false));
    bind('btn-tcc-view-save', () => this.updateActiveView());
    bind('btn-tcc-view-saveas', () => this._openSaveDialog());
    bind('btn-tcc-sv-cancel', () => { document.getElementById('tcc-save-view').hidden = true; });
    bind('btn-tcc-sv-new', () => this._submitSaveDialog(false));
    bind('btn-tcc-fullscreen', () => this._setFullscreen(!document.getElementById('tcc-modal').classList.contains('tcc-fullscreen')));
    try { if (localStorage.getItem('protectionpro-tcc-fullscreen') === '1') this._setFullscreen(true); } catch (e) { /* ignore */ }
    bind('btn-tcc-sv-replace', () => this._submitSaveDialog(true));
    document.getElementById('tcc-sv-name')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') this._submitSaveDialog(false); });
    document.addEventListener('click', (e) => {
      const menu = document.getElementById('tcc-view-menu');
      if (menu && !menu.hidden && !e.target.closest('#tcc-view-menu, #btn-tcc-view')) this._openViewMenu(false);
    });
    document.getElementById('tcc-modal').addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      const modalEl = document.getElementById('tcc-modal');
      const anyOpen = ['tcc-save-view', 'tcc-view-menu', 'tcc-fault-menu'].some(id => { const el = document.getElementById(id); return el && !el.hidden; });
      if (!anyOpen && modalEl.classList.contains('tcc-fullscreen')) { this._setFullscreen(false); e.stopPropagation(); return; }
      const dlg = document.getElementById('tcc-save-view');
      const menu = document.getElementById('tcc-view-menu');
      const fm = document.getElementById('tcc-fault-menu');
      if (fm && !fm.hidden) { this._openFaultMenu(false); e.stopPropagation(); return; }
      if (dlg && !dlg.hidden) { dlg.hidden = true; e.stopPropagation(); }
      else if (menu && !menu.hidden) { this._openViewMenu(false); e.stopPropagation(); }
    });

    // Device search and path-only chip
    document.getElementById('tcc-device-filter')?.addEventListener('input', (e) => {
      this._deviceFilter = e.target.value;
      this._renderDeviceList();
    });
    bind('btn-tcc-path-only', () => this._setPathOnly(!this._pathOnly));

    // Checks drawer: tabs + collapse
    document.querySelectorAll('.tcc-drawer-tab').forEach(b => b.addEventListener('click', () => this._showDrawerTab(b.dataset.drawerTab)));
    bind('btn-tcc-drawer-toggle', () => {
      const drawer = document.getElementById('tcc-drawer');
      this._setDrawerOpen(drawer.classList.contains('tcc-drawer-collapsed'));
    });
    this._showDrawerTab('coord');

    // Labels: settings boxes / short names / off
    document.getElementById('tcc-labels-mode')?.addEventListener('change', (e) => this.setLabelMode(e.target.value));

    // Pinned cursor
    bind('btn-tcc-cursor', () => { this._setCursorMode(this._cursor == null); this.render(); });
    bind('btn-tcc-cursor-close', () => { this._setCursorMode(false); this.render(); });
    document.getElementById('tcc-cursor-amps')?.addEventListener('input', (e) => {
      const v = parseFloat(e.target.value);
      if (v > 0) this.setCursor(v);
    });
    document.getElementById('tcc-cursor-fault')?.addEventListener('change', (e) => {
      const v = parseFloat(e.target.value);
      if (v > 0) this.setCursor(v);
      e.target.value = '';
    });

    // Add-device popover
    const addBtn = document.getElementById('btn-tcc-add-device');
    const addPop = document.getElementById('tcc-add-popover');
    if (addBtn && addPop) {
      addBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!this._closeAddPopover()) this._openAddPopover();
      });
      document.getElementById('btn-tcc-add-close')?.addEventListener('click', () => { this._closeAddPopover(); addBtn.focus(); });
      addPop.addEventListener('click', (e) => e.stopPropagation());
      document.addEventListener('click', () => this._closeAddPopover());
      document.getElementById('tcc-modal').addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && addPop.style.display !== 'none') { this._closeAddPopover(); e.stopPropagation(); addBtn.focus(); }
      });
    }

    // Export menu
    const menuBtn = document.getElementById('btn-tcc-export-menu');
    const menuPanel = document.getElementById('tcc-export-menu-panel');
    if (menuBtn && menuPanel) {
      const setOpen = (open) => {
        menuPanel.style.display = open ? '' : 'none';
        menuBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
      };
      menuBtn.addEventListener('click', (e) => { e.stopPropagation(); setOpen(menuPanel.style.display === 'none'); });
      menuPanel.addEventListener('click', () => setOpen(false));
      document.addEventListener('click', () => setOpen(false));
      document.getElementById('tcc-modal').addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && menuPanel.style.display !== 'none') { setOpen(false); e.stopPropagation(); menuBtn.focus(); }
      });
    }
  },

  // ── View: zoom / pan / fit ──

  // Two-finger pinch: zoom both axes about the midpoint
  _pinchStart() {
    this._curveDrag = null; this._labelDrag = null; this._pan = null; this._tooltip = null;
    const [a, b] = [...this._pointers.values()];
    this._pinch = { d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, last: 1, mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
  },

  _pinchMove() {
    const pts = [...this._pointers.values()];
    if (pts.length < 2) return;
    const [a, b] = pts;
    const d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
    const ratio = d / this._pinch.d0;
    const step = ratio / this._pinch.last;
    this._pinch.last = ratio;
    // Two-finger pan: the midpoint drags the view (content follows the fingers)
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const dx = mid.x - this._pinch.mid.x, dy = mid.y - this._pinch.mid.y;
    this._pinch.mid = mid;
    if (dx || dy) {
      const L = this._viewLimits;
      const cSpan = Math.log10(this.currentMax / this.currentMin), tSpan = Math.log10(this.timeMax / this.timeMin);
      this._setAxis('currentMin', 'currentMax', Math.log10(this.currentMin) - dx / this.plotWidth * cSpan, cSpan, L.iMin, L.iMax);
      this._setAxis('timeMin', 'timeMax', Math.log10(this.timeMin) + dy / this.plotHeight * tSpan, tSpan, L.tMin, L.tMax);
    }
    const rect = this.canvas.getBoundingClientRect();
    const fx = ((a.x + b.x) / 2 - rect.left - this.plotLeft) / this.plotWidth;
    const fy = 1 - ((a.y + b.y) / 2 - rect.top - this.plotTop) / this.plotHeight;
    this._zoomAt(Math.max(0, Math.min(1, fx)), Math.max(0, Math.min(1, fy)), step, { x: true, y: true });
  },

  // Keyboard nudge of the selected device's drag-handle settings. Returns true if handled.
  //  relay: ←/→ pickup, ↑/↓ time dial · breaker: ←/→ magnetic pickup, Alt+←/→ thermal pickup
  // Shift = 5× step. Mirrors the clamps of the pointer drag.
  _nudgeSelected(e) {
    const dev = this.devices[this.selectedDeviceIndex];
    if (!dev || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return false;
    if (e.ctrlKey || e.metaKey) return false;
    const dir = (e.key === 'ArrowRight' || e.key === 'ArrowUp') ? 1 : -1;
    const horizontal = e.key === 'ArrowLeft' || e.key === 'ArrowRight';
    const k = e.shiftKey ? 5 : 1;
    let mode = null;
    if (dev.deviceType === 'relay') {
      if (horizontal) {
        dev.pickup = Math.max(1, Math.round(dev.pickup + dir * Math.max(1, Math.round(dev.pickup * 0.02)) * k));
        mode = 'pickup';
      } else {
        dev.tds = Math.max(0.05, Math.min(10, Math.round((dev.tds + dir * 0.05 * k) * 20) / 20));
        mode = 'tds';
      }
    } else if (dev.deviceType === 'cb' && horizontal) {
      const p = dev.cbParams;
      if (e.altKey) {
        p.thermal_pickup = Math.max(0.4, Math.min(1.0, Math.round((p.thermal_pickup + dir * 0.05 * k) * 20) / 20));
        mode = 'thermal';
      } else {
        p.magnetic_pickup = Math.max(2, Math.min(20, Math.round((p.magnetic_pickup + dir * 0.5 * k) * 2) / 2));
        mode = 'magnetic';
      }
      // A trip-unit breaker moves to the next dial position instead
      if (typeof TripUnit !== 'undefined') this._stepTripUnitDial(dev, mode, dir);
    }
    if (!mode) return false;
    this._syncDeviceToSLD(dev, mode);
    this._runCoordinationCheck();
    this._renderDeviceList();
    this._renderSelectedDeviceSettings();
    this.render();
    this._settingsChanged(dev);
    return true;
  },

  // Zoom one log axis about the fractional position `frac` (0 = min edge, 1 = max edge).
  _zoomAxis(minKey, maxKey, frac, factor, lo, hi) {
    const logMin = Math.log10(this[minKey]);
    const logMax = Math.log10(this[maxKey]);
    const span = logMax - logMin;
    const newSpan = Math.max(0.3, Math.min(Math.log10(hi / lo), span / factor));
    const anchor = logMin + frac * span;
    this._setAxis(minKey, maxKey, anchor - frac * newSpan, newSpan, lo, hi);
  },

  // Set an axis from a log10 origin + span, shifted (never squeezed) to stay within [lo, hi].
  _setAxis(minKey, maxKey, logMin, span, lo, hi) {
    const logLo = Math.log10(lo), logHi = Math.log10(hi);
    span = Math.min(span, logHi - logLo);
    logMin = Math.max(logLo, Math.min(logHi - span, logMin));
    this[minKey] = Math.pow(10, logMin);
    this[maxKey] = Math.pow(10, logMin + span);
    this._zoomedSinceFit = true; // fitView() clears this once it has set the axes
  },

  _zoomAt(fx, fy, factor, axes) {
    const L = this._viewLimits;
    if (axes.x) this._zoomAxis('currentMin', 'currentMax', fx, factor, L.iMin, L.iMax);
    if (axes.y) this._zoomAxis('timeMin', 'timeMax', fy, factor, L.tMin, L.tMax);
    this._tooltip = null;
    this.render();
  },

  _panStart(e) {
    const rect = this.canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    if (mx < this.plotLeft || mx > this.plotRight || my < this.plotTop || my > this.plotBottom) return;
    if (this.compareMode && this.compareTabId) {
      this._handleCurveSelect(e); // panning shares one axis across both charts; keep click-to-select only
      return;
    }
    this._pan = {
      x0: mx, y0: my, moved: false,
      // With the cursor on, a finger/pen drag moves the cursor (two fingers pan and pinch)
      cursorDrag: this._cursor != null && e.pointerType !== 'mouse',
      logCMin: Math.log10(this.currentMin), cSpan: Math.log10(this.currentMax / this.currentMin),
      logTMin: Math.log10(this.timeMin), tSpan: Math.log10(this.timeMax / this.timeMin),
    };
  },

  _panMove(e) {
    const pan = this._pan;
    const rect = this.canvas.getBoundingClientRect();
    const dx = e.clientX - rect.left - pan.x0;
    const dy = e.clientY - rect.top - pan.y0;
    if (!pan.moved && Math.hypot(dx, dy) < 4) return;
    pan.moved = true;
    if (pan.cursorDrag) {
      this.setCursor(this._xToCurrent(e.clientX - rect.left));
      return;
    }
    this.canvas.style.cursor = 'grabbing';
    this._tooltip = null;
    const L = this._viewLimits;
    // Content follows the pointer: drag right → view moves to lower current; drag down → higher time
    this._setAxis('currentMin', 'currentMax', pan.logCMin - dx / this.plotWidth * pan.cSpan, pan.cSpan, L.iMin, L.iMax);
    this._setAxis('timeMin', 'timeMax', pan.logTMin + dy / this.plotHeight * pan.tSpan, pan.tSpan, L.tMin, L.tMax);
    this.render();
  },

  // Fit the view to the visible curves (pickup → fault level) with a little padding.
  fitView() {
    const devs = this._getVisibleDevicesForTab().filter(d => d.visible);
    const faults = this._faultAmpsForView();
    const L = this._viewLimits;
    const CAP = 1e5; // display amps — same as the default chart width
    const steps = 240;
    const pts = []; // { i, t } in display amps / seconds
    for (const dev of devs) {
      if (dev.deviceType === 'motor_start') {
        if (dev.iStartA > 0 && dev.accelS > 0) {
          pts.push({ i: this._scaleCurrent(dev.iStartA, dev), t: dev.accelS });
          if (dev.flcA > 0) pts.push({ i: this._scaleCurrent(dev.flcA, dev), t: dev.accelS });
        }
        continue;
      }
      for (let k = 0; k <= steps; k++) {
        const disp = Math.pow(10, Math.log10(CAP) * k / steps);
        const t = this._deviceTripTime(dev, this._scaleCurrentInverse(disp, dev));
        if (isFinite(t) && t >= 1e-3 && t <= 1e4) pts.push({ i: disp, t });
      }
    }
    if (pts.length === 0) {
      this.currentMin = 1; this.currentMax = 1e5; this.timeMin = 0.001; this.timeMax = 1000;
      this._zoomedSinceFit = false;
      this.render();
      return;
    }
    const iLo = Math.min(...pts.map(p => p.i));
    // Right edge: the highest fault level on this tab if there is one, else the curves' own extent
    let iHi = faults.length ? Math.max(...faults) : Math.max(...pts.map(p => p.i));
    const iLoFit = faults.length ? Math.min(iLo, Math.min(...faults)) : iLo;
    iHi = Math.max(iHi, iLo * 3);
    const inRange = pts.filter(p => p.i >= iLo && p.i <= iHi);
    const tLo = Math.min(...inRange.map(p => p.t));
    const tHi = Math.max(...inRange.map(p => p.t));
    const fit = (lo, hi, padDec, minSpan) => {
      let a = Math.log10(lo) - padDec, b = Math.log10(hi) + padDec;
      if (b - a < minSpan) { const m = (a + b) / 2; a = m - minSpan / 2; b = m + minSpan / 2; }
      return [a, b - a];
    };
    const [cA, cS] = fit(iLoFit, iHi, 0.15, 1.5);
    const [tA, tS] = fit(tLo, tHi, 0.25, 1.5);
    this._setAxis('currentMin', 'currentMax', cA, cS, L.iMin, L.iMax);
    this._setAxis('timeMin', 'timeMax', tA, tS, L.tMin, L.tMax);
    this._zoomedSinceFit = false;
    this._tooltip = null;
    this.render();
  },

  _handleLabelDragStart(e) {
    const rect = this.canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;

    // Check if click is on a label (topmost first: the selected device's box is drawn last)
    for (const lr of [...this._labelRects].reverse()) {
      if (mx >= lr.x && mx <= lr.x + lr.w && my >= lr.y && my <= lr.y + lr.h) {
        const dev = this.devices[lr.devIndex];
        this._labelDrag = {
          devIndex: lr.devIndex,
          startX: mx,
          startY: my,
          origOX: lr.ox != null ? lr.ox : (dev.labelOffsetX || 0),
          origOY: lr.oy != null ? lr.oy : (dev.labelOffsetY || 0),
          noDrag: !!lr.noDrag, // a name standing in for a box on a crowded chart: click only
        };
        this.canvas.style.cursor = 'grabbing';
        e.preventDefault();
        return;
      }
    }
  },

  _handleLabelDragMove(e) {
    const rect = this.canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const drag = this._labelDrag;

    if (Math.abs(mx - drag.startX) + Math.abs(my - drag.startY) > 3) drag.moved = true;
    if (!drag.moved || drag.noDrag) return;
    const dev = this.devices[drag.devIndex];
    dev.labelOffsetX = drag.origOX + (mx - drag.startX);
    dev.labelOffsetY = drag.origOY + (my - drag.startY);
    this.render();
  },

  // ── Interactive curve dragging (relay pickup/TDS, CB magnetic/thermal) ──

  _handleCurveDragStart(e) {
    const rect = this.canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;

    for (const h of this._curveHandles) {
      let hit = false;
      const dx = mx - h.x, dy = my - h.y;
      const slop = e.pointerType === 'touch' ? 16 : e.pointerType === 'pen' ? 6 : 3;
      const hr2 = (h.r + slop) * (h.r + slop);
      if (dx * dx + dy * dy <= hr2) {
        hit = true;
      } else if (h.hitRect) {
        // Extended hit zone along a line segment
        const hr = h.hitRect;
        if (mx >= hr.x1 && mx <= hr.x2 && Math.abs(my - hr.y) <= hr.tolerance + (e.pointerType === 'touch' ? 10 : 0)) {
          hit = true;
        }
      }
      if (hit) {
        const dev = this.devices[h.devIndex];
        let origValue;
        if (h.mode === 'pickup') origValue = dev.pickup;
        else if (h.mode === 'tds') origValue = dev.tds;
        else if (h.mode === 'magnetic') origValue = dev.cbParams.magnetic_pickup;
        else if (h.mode === 'thermal') origValue = dev.cbParams.thermal_pickup;
        else if (h.mode.startsWith('zone_')) {
          const zi = parseInt(h.mode.split('_')[1]);
          origValue = dev.zones[zi]?.reach_ohm || 1;
        }
        this._curveDrag = { devIndex: h.devIndex, mode: h.mode, startX: mx, startY: my, origValue };
        this.canvas.style.cursor = h.mode === 'pickup' || h.mode === 'magnetic' || h.mode === 'thermal' || h.mode.startsWith('zone_') ? 'ew-resize' : 'ns-resize';
        e.preventDefault();
        return true;
      }
    }
    return false;
  },

  // Arrow-key nudge of a trip-unit breaker: one dial position up / down (the
  // instantaneous dial for an electronic MCCB's magnetic handle)
  _stepTripUnitDial(dev, mode, dir) {
    const comp = TripUnit.targetOfDev(dev);
    const prof = comp && TripUnit.profile(comp);
    if (!prof) return;
    const p = dev.cbParams;
    const elecMccb = TripUnit._mirrorsMagnetic(prof, p.cb_type);   // the magnetic handle IS the instantaneous dial
    const key = mode === 'thermal' ? 'thermal_pickup' : (elecMccb ? 'instantaneous_pickup' : 'magnetic_pickup');
    const d = prof.dials[key];
    if (!d || d.fixed) { p[key] = comp.props[key]; return; }   // not adjustable: undo the nudge
    const cur = comp.props[key];
    const steps = d.steps.filter(s => !(d.off && s === 0));
    const i = steps.findIndex(s => Math.abs(s - TripUnit.snap(d, cur)) < 1e-9);
    const next = steps[Math.max(0, Math.min(steps.length - 1, (i < 0 ? 0 : i) + dir))];
    p[key] = next;
    if (key === 'instantaneous_pickup') p.magnetic_pickup = next;
  },

  _handleCurveDragMove(e) {
    const rect = this.canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const drag = this._curveDrag;
    const dev = this.devices[drag.devIndex];

    if (drag.mode === 'pickup') {
      // Horizontal drag → change relay pickup current
      const newCurrent = this._xToCurrent(mx);
      dev.pickup = Math.max(1, Math.round(newCurrent));
    } else if (drag.mode === 'tds') {
      // Vertical drag → change TDS (up = higher TDS = slower)
      const deltaY = drag.startY - my; // positive = dragged up
      const newTDS = drag.origValue + deltaY * 0.01;
      dev.tds = Math.max(0.05, Math.min(10, Math.round(newTDS * 20) / 20));
    } else if (drag.mode === 'magnetic') {
      // Horizontal drag → change CB magnetic pickup multiplier (of Ir, or of
      // In where the trip unit fixes it against In)
      const newCurrent = this._xToCurrent(mx);
      const ref = cbPickupRefA(dev.cbParams, 'magnetic');
      dev.cbParams.magnetic_pickup = Math.max(2, Math.min(20, Math.round(newCurrent / ref * 2) / 2));
    } else if (drag.mode === 'thermal') {
      // Horizontal drag → change CB thermal pickup multiplier (Ir max = 1.0×In)
      const newCurrent = this._xToCurrent(mx);
      const Irated = dev.cbParams.trip_rating_a || 630;
      dev.cbParams.thermal_pickup = Math.max(0.4, Math.min(1.0, Math.round(newCurrent / Irated * 20) / 20));
    }
    if ((drag.mode === 'magnetic' || drag.mode === 'thermal') && typeof TripUnit !== 'undefined') {
      TripUnit.snapTccDevice(dev, drag.mode);   // trip-unit breaker: dial positions only
    }
    if (drag.mode.startsWith('zone_')) {
      // Horizontal drag → change distance relay zone reach
      const zi = parseInt(drag.mode.split('_')[1]);
      const newCurrent = this._scaleCurrentInverse(this._xToCurrent(mx), dev);
      // I = V_phase / Z → Z = V_phase / I
      const vPhase = (dev.voltage_kv || 11) * 1000 / Math.sqrt(3);
      const newReach = Math.max(0.1, vPhase / Math.max(1, newCurrent));
      dev.zones[zi].reach_ohm = Math.round(newReach * 10) / 10;
      dev.zones[zi].pickup_a = vPhase / dev.zones[zi].reach_ohm;
    }
    this.render();
    this._renderDeviceList();
  },

  _finishCurveDrag() {
    // Sync dragged settings back to the SLD component
    const drag = this._curveDrag;
    const dev = this.devices[drag.devIndex];
    this._syncDeviceToSLD(dev, drag.mode);
    this._runCoordinationCheck();
    this._renderSelectedDeviceSettings();
    this._renderDeviceList();
    this._settingsChanged(dev);
  },

  // A device setting was committed to the single line: the project is
  // changed and the edit is an undo step
  _settingsChanged(dev) {
    AppState.dirty = true;
    if (typeof UndoManager !== 'undefined') UndoManager.snapshot(`TCC: ${dev ? dev.name : 'settings'}`);
  },

  _syncDeviceToSLD(dev, mode) {
    const props = this._devProps(dev);
    if (!props) return;
    const comp = { props };

    if (mode === 'pickup' && comp.props) {
      comp.props.pickup_a = dev.pickup;
    } else if (mode === 'tds' && comp.props) {
      comp.props.time_dial = dev.tds;
    } else if (mode === 'magnetic' && comp.props) {
      comp.props.magnetic_pickup = dev.cbParams.magnetic_pickup;
      if (dev.cbParams.trip_unit_kind === 'electronic' && dev.cbParams.instantaneous_pickup > 0) {
        comp.props.instantaneous_pickup = dev.cbParams.instantaneous_pickup;
      }
    } else if (mode === 'thermal' && comp.props) {
      comp.props.thermal_pickup = dev.cbParams.thermal_pickup;
    } else if (mode.startsWith('zone_') && comp.props) {
      // Sync zone reaches back to SLD component
      const zoneKeys = [
        ['z1_reach_ohm', 'z1_delay_s'],
        ['z2_reach_ohm', 'z2_delay_s'],
        ['z3_reach_ohm', 'z3_delay_s'],
      ];
      for (let i = 0; i < dev.zones.length && i < zoneKeys.length; i++) {
        comp.props[zoneKeys[i][0]] = dev.zones[i].reach_ohm;
        comp.props[zoneKeys[i][1]] = dev.zones[i].delay_s;
      }
    }
  },

  // ── Saved views: named chart arrangements stored in the project ──
  //
  // A view remembers HOW the chart is arranged — grading point + path filter, which
  // curves are shown, zoom, colours / label positions, optionally cursor + reference
  // voltage and the grading margin. Device settings stay on the diagram components,
  // so a view always shows the current settings. Devices are referenced by id only.

  _viewId: null,            // the saved view this arrangement came from (null = unsaved)
  _zoomedSinceFit: false,   // true once the user zoomed / panned away from Fit
  _viewBarKey: '',          // last rendered view-bar state (avoids needless DOM writes)
  VIEW_DEFAULT_INCLUDE: { path: true, curves: true, zoom: true, style: true, faults: true, cursor: false, margin: true },

  _views() { return AppState.tccViews || (AppState.tccViews = []); },
  _activeView() { return this._views().find(v => v.id === this._viewId) || null; },
  _round6(v) { return Number(Number(v).toPrecision(6)); },

  _defaultVisible(dev) {
    return !(this.devices.length > 14 &&
      (dev.deviceType === 'cable_thermal' || dev.deviceType === 'xfmr_thermal' || dev.deviceType === 'motor_start'));
  },

  // The arrangement on screen, limited to the parts in `inc`
  _captureView(inc) {
    const d = { tabId: this.activeTabId };
    if (inc.path) {
      const ep = this.devices[this._miniSLDEndpointDeviceIdx];
      d.endpointId = ep ? ep.id : null;
      d.pathOnly = !!(ep && this._pathOnly);
    }
    if (inc.curves) {
      d.visible = {};
      for (const dev of this.devices) d.visible[dev.id] = !!dev.visible;
    }
    if (inc.zoom) {
      d.fit = !this._zoomedSinceFit;
      // A view saved on Fit re-fits when opened, so its range would only ever go stale
      if (!d.fit) d.range = [this.currentMin, this.currentMax, this.timeMin, this.timeMax].map(v => this._round6(v));
      d.ref = this._refMode;
    }
    if (inc.style) {
      d.style = {};
      for (const dev of this.devices) {
        d.style[dev.id] = { color: dev.color, lx: Math.round(dev.labelOffsetX || 0), ly: Math.round(dev.labelOffsetY || 0) };
        const co = this._lb().dev[dev.id];
        if (co && ((co.hide && co.hide.length) || co.note)) d.style[dev.id].co = { hide: [...(co.hide || [])], note: co.note || '' };
      }
      d.labels = this._lb().mode;
    }
    if (inc.cursor) {
      d.cursor = this._cursor != null ? this._round6(this._cursor) : null;
    }
    if (inc.margin) d.gradingMargin = this.gradingMargin;
    if (inc.faults) d.faults = { show: !!this.showFaultMarkers, ...this._fo(), extra: [...this._fo().extra] };
    return d;
  },

  // Put the chart into a saved arrangement. Returns how many referenced devices no longer exist.
  _applyView(view, { markDirty = true } = {}) {
    const d = view.data || {}, inc = view.include || {};
    const byId = new Map(this.devices.map((dev, i) => [dev.id, i]));
    let missing = 0;

    if (d.tabId && this.tabs.some(t => t.id === d.tabId)) this.activeTabId = d.tabId;
    const okKv = v => (this._voltageOptions || []).includes(v);
    if (inc.zoom && 'ref' in d) {
      this._refMode = d.ref === 'auto' || d.ref === 'none' ? d.ref : (okKv(d.ref) ? d.ref : 'auto');
      this._renderVoltageSelector();
    } else if (inc.cursor && 'refVoltage' in d) {
      // Views saved before the reference moved to the zoom part kept it with the cursor
      this.referenceVoltage = (d.refVoltage && okKv(d.refVoltage)) ? d.refVoltage : null;
      this._renderVoltageSelector();
    }
    this._soloIdx = -1;
    this._soloBackup = null;
    if (inc.path) {
      const idx = d.endpointId && byId.has(d.endpointId) ? byId.get(d.endpointId) : -1;
      if (d.endpointId && idx < 0) missing++;
      this._miniSLDEndpointDeviceIdx = idx;
      this._pathSetCache = null; this._pathNodeCache = null;
      this._pathOnly = idx >= 0 && !!d.pathOnly;
    }
    if (inc.curves && d.visible) {
      for (const dev of this.devices) {
        dev.visible = Object.prototype.hasOwnProperty.call(d.visible, dev.id) ? !!d.visible[dev.id] : this._defaultVisible(dev);
      }
      missing += Object.keys(d.visible).filter(id => !byId.has(id)).length;
    }
    if (inc.style && d.style) {
      for (const [id, st] of Object.entries(d.style)) {
        const dev = this.devices[byId.get(id)];
        if (!dev) continue;
        if (st.color) dev.color = st.color;
        dev.labelOffsetX = st.lx || 0;
        dev.labelOffsetY = st.ly || 0;
        // Views saved before callouts carry no `co`: the device keeps its project callout
        if (st.co) this._lb().dev[id] = { hide: [...(st.co.hide || [])], note: st.co.note || '' };
      }
      if (this.LABEL_MODES.includes(d.labels)) this._lb().mode = d.labels;
      this._saveLabels(false);
      this._syncLabelsSelect();
    }
    if (inc.margin && typeof d.gradingMargin === 'number') this.setGradingMargin(d.gradingMargin, false);
    if (inc.faults && d.faults) {
      const { show, ...opts } = d.faults;
      this.faultOpts = this._faultOptsFrom(opts);
      this.showFaultMarkers = show !== false;
      const fb = document.getElementById('btn-tcc-fault-markers');
      if (fb) { fb.classList.toggle('active', this.showFaultMarkers); fb.setAttribute('aria-pressed', this.showFaultMarkers); }
      this._syncFaultMenu();
    }
    if (inc.cursor) {
      if (d.cursor != null) { this._setCursorMode(true); this._cursor = d.cursor; }
      else this._setCursorMode(false);
    }
    this._viewId = view.id;
    if (markDirty && AppState.tccActiveViewId !== view.id) AppState.dirty = true;
    AppState.tccActiveViewId = view.id;
    this._pairFocus = null;

    if (inc.zoom && d.range && !d.fit) {
      [this.currentMin, this.currentMax, this.timeMin, this.timeMax] = d.range;
      this._zoomedSinceFit = true;
    } else if (inc.zoom) {
      this.fitView();
    }
    this._refreshAfterView();
    return missing;
  },

  _refreshAfterView() {
    this._renderTabs();
    this._renderDeviceList();
    this._renderSelectedDeviceSettings();
    this._runCoordinationCheck();
    this._renderMiniSLD();
    this.render();
  },

  // Does the arrangement on screen differ from the active view?
  _viewIsModified(view) {
    const cur = this._captureView(view.include || {});
    return JSON.stringify(cur) !== JSON.stringify(view.data);
  },

  _newViewId() {
    let n = 0;
    for (const v of this._views()) n = Math.max(n, parseInt(String(v.id).replace(/\D/g, '')) || 0);
    return 'tccv_' + (n + 1);
  },

  _uniqueViewName(base, ignoreId) {
    const taken = new Set(this._views().filter(v => v.id !== ignoreId).map(v => v.name.toLowerCase()));
    let name = (base || 'View').trim() || 'View';
    if (!taken.has(name.toLowerCase())) return name;
    for (let i = 2; ; i++) if (!taken.has(`${name} (${i})`.toLowerCase())) return `${name} (${i})`;
  },

  // Save the arrangement on screen; `replaceId` overwrites that view, otherwise a new one is added
  saveView(name, inc, replaceId) {
    const data = this._captureView(inc);
    const now = new Date().toISOString();
    let view = replaceId ? this._views().find(v => v.id === replaceId) : null;
    if (view) {
      view.include = { ...inc };
      view.data = data;
      view.updatedAt = now;
    } else {
      view = { id: this._newViewId(), name: this._uniqueViewName(name), include: { ...inc }, data, createdAt: now, updatedAt: now };
      this._views().push(view);
    }
    this._viewId = view.id;
    AppState.tccActiveViewId = view.id;
    AppState.dirty = true;
    this._updateViewBar();
    return view;
  },

  updateActiveView() {
    const v = this._activeView();
    if (!v) return;
    this.saveView(v.name, v.include, v.id);
    if (typeof UI !== 'undefined' && UI.toast) UI.toast(`Saved changes to “${v.name}”.`, 'success');
  },

  async renameView(id) {
    const v = this._views().find(x => x.id === id);
    if (!v) return;
    const name = await UI.prompt('View name:', v.name);
    if (!name || !name.trim()) return;
    v.name = this._uniqueViewName(name, v.id);
    v.updatedAt = new Date().toISOString();
    AppState.dirty = true;
    this._updateViewBar();
    this._renderViewMenu();
  },

  duplicateView(id) {
    const v = this._views().find(x => x.id === id);
    if (!v) return;
    const copy = JSON.parse(JSON.stringify(v));
    copy.id = this._newViewId();
    copy.name = this._uniqueViewName(v.name + ' copy');
    copy.createdAt = copy.updatedAt = new Date().toISOString();
    this._views().push(copy);
    AppState.dirty = true;
    this._renderViewMenu();
  },

  async deleteView(id) {
    const v = this._views().find(x => x.id === id);
    if (!v) return;
    if (!(await UI.confirm(`Delete the view “${v.name}”? The chart itself is not changed.`, { okText: 'Delete', danger: true }))) return;
    AppState.tccViews = this._views().filter(x => x.id !== id);
    if (this._viewId === id) this._viewId = null;
    if (AppState.tccActiveViewId === id) AppState.tccActiveViewId = null;
    AppState.dirty = true;
    this._updateViewBar();
    this._renderViewMenu();
  },

  // Re-apply the last used view when the modal opens (skipped for the focused-device open)
  _applyActiveViewOnOpen() {
    this._viewId = null;
    const v = this._views().find(x => x.id === AppState.tccActiveViewId);
    if (v) this._applyView(v, { markDirty: false });
    else this._updateViewBar();
  },

  // ── View bar, picker and save dialog ──

  _updateViewBar() {
    const nameEl = document.getElementById('tcc-view-name');
    if (!nameEl) return;
    const v = this._activeView();
    const modified = !!(v && this._viewIsModified(v));
    const ep = this.devices[this._miniSLDEndpointDeviceIdx];
    const shown = this.devices.filter(d => d.visible).length;
    const meta = `${ep ? '→ ' + ep.name + ' · ' : ''}${shown} curve${shown === 1 ? '' : 's'}${this._pathOnly ? ' · path only' : ''}`;
    const key = [v ? v.id + v.name : '', modified, meta, this._views().length].join('|');
    if (key === this._viewBarKey) return;
    this._viewBarKey = key;
    nameEl.textContent = v ? v.name : 'Unsaved arrangement';
    const dot = document.getElementById('tcc-view-dirty');
    if (dot) dot.hidden = !modified;
    const status = document.getElementById('tcc-view-status');
    if (status) status.textContent = modified ? 'Modified since saved' : '';
    const metaEl = document.getElementById('tcc-view-meta');
    if (metaEl) metaEl.textContent = meta;
    const save = document.getElementById('btn-tcc-view-save');
    if (save) save.hidden = !modified;
  },

  _openViewMenu(open) {
    const menu = document.getElementById('tcc-view-menu');
    const btn = document.getElementById('btn-tcc-view');
    const backdrop = document.getElementById('tcc-view-backdrop');
    if (!menu || !btn) return;
    if (open) this._renderViewMenu();
    menu.hidden = !open;
    if (backdrop) backdrop.hidden = !open;
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  },

  _renderViewMenu() {
    const menu = document.getElementById('tcc-view-menu');
    if (!menu) return;
    const views = this._views();
    const active = this._activeView();
    const modified = !!(active && this._viewIsModified(active));
    const rows = views.map(v => {
      const d = v.data || {};
      const ep = d.endpointId ? this.devices.find(x => x.id === d.endpointId) : null;
      const n = d.visible ? Object.values(d.visible).filter(Boolean).length : null;
      const sub = [ep ? '→ ' + ep.name : (d.endpointId ? '→ (device removed)' : 'All devices'),
        n != null ? `${n} curve${n === 1 ? '' : 's'}` : null, d.pathOnly ? 'path only' : null].filter(Boolean).join(' · ');
      const on = v.id === this._viewId;
      return `<div class="tcc-view-row ${on ? 'active' : ''}" role="option" aria-selected="${on}">
        <button class="tcc-view-pick" data-view="${v.id}"><span class="tcc-view-check">${on ? '✓' : ''}</span>
          <span class="tcc-view-text"><span class="tcc-view-rowname">${escHtml(v.name)}</span><span class="tcc-view-rowsub">${escHtml(sub)}</span></span></button>
        <span class="tcc-view-rowacts">
          <button data-view-act="rename" data-view="${v.id}" aria-label="Rename ${escHtml(v.name)}">Rename</button>
          <button data-view-act="duplicate" data-view="${v.id}" aria-label="Duplicate ${escHtml(v.name)}">Duplicate</button>
          <button data-view-act="delete" data-view="${v.id}" class="danger" aria-label="Delete ${escHtml(v.name)}">Delete</button>
        </span></div>`;
    }).join('');
    menu.innerHTML = `<div class="tcc-view-menu-head">Saved views · ${views.length}</div>` +
      (rows || '<div class="tcc-view-empty">No saved views yet. Arrange the chart, then save it here.</div>') +
      `<div class="tcc-view-menu-foot">
        ${modified ? `<button data-view-foot="update">Update “${escHtml(active.name)}” with these changes</button>` : ''}
        <button data-view-foot="new">＋ Save current arrangement as a new view…</button>
        <button data-view-foot="feeders">Create a view for every feeder…</button>
        <button data-view-foot="export" ${views.length ? '' : 'disabled'}>Export all views as PDF…</button>
      </div>`;
    menu.querySelectorAll('.tcc-view-pick').forEach(b => b.addEventListener('click', () => {
      const v = views.find(x => x.id === b.dataset.view);
      this._openViewMenu(false);
      if (v) {
        const missing = this._applyView(v);
        if (missing && UI.toast) UI.toast(`${missing} device${missing === 1 ? '' : 's'} in this view no longer exist${missing === 1 ? 's' : ''} and were skipped.`, 'info');
      }
    }));
    menu.querySelectorAll('[data-view-act]').forEach(b => b.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = b.dataset.view, act = b.dataset.viewAct;
      if (act === 'rename') this.renameView(id);
      else if (act === 'duplicate') this.duplicateView(id);
      else this.deleteView(id);
    }));
    menu.querySelectorAll('[data-view-foot]').forEach(b => b.addEventListener('click', () => {
      const act = b.dataset.viewFoot;
      this._openViewMenu(false);
      if (act === 'update') this.updateActiveView();
      else if (act === 'new') this._openSaveDialog();
      else if (act === 'feeders') this.createFeederViews();
      else this.exportAllViewsPDF();
    }));
  },

  _openSaveDialog() {
    const dlg = document.getElementById('tcc-save-view');
    if (!dlg) return;
    const ep = this.devices[this._miniSLDEndpointDeviceIdx];
    const active = this._activeView();
    const base = ep ? `→ ${ep.name}` : (active ? `${active.name} copy` : 'View');
    document.getElementById('tcc-sv-name').value = this._uniqueViewName(base);
    document.getElementById('tcc-sv-error').textContent = '';
    const inc = active ? active.include : this.VIEW_DEFAULT_INCLUDE;
    const shown = this.devices.filter(d => d.visible).length;
    const fmt = (v, u) => this._formatValue(this._round6(v), u);
    const notes = {
      path: ep ? `${ep.name}${this._pathOnly ? ', Path only on' : ''}` : 'No grading point set',
      curves: `${shown} shown, ${this.devices.length - shown} hidden`,
      zoom: (this._zoomedSinceFit ? `${fmt(this.currentMin, 'A')} – ${fmt(this.currentMax, 'A')} · ${fmt(this.timeMin, 's')} – ${fmt(this.timeMax, 's')}` : 'Fit to the curves') +
        ` · ${this._refMode === 'auto' ? 'auto reference kV' : this.referenceVoltage ? 'plot ref. ' + this.referenceVoltage + ' kV' : 'device amps'}`,
      style: `Label positions, callout text and labels: ${this._lb().mode}; keeps the same colour per device in reports`,
      cursor: this._cursor != null ? `${Math.round(this._cursor)} A cursor` : 'Cursor off',
      margin: `${this.gradingMargin} s`,
      faults: this.showFaultMarkers ? `${this._fo().scope === 'path' ? 'This path' : this._fo().scope === 'voltage' ? 'Same voltage' : 'Every bus'} \u00B7 ${this._faultStripKinds().map(k => k.label).join(' ')}` : 'Faults hidden',
    };
    for (const k of Object.keys(notes)) {
      const cb = document.getElementById('tcc-sv-' + k);
      if (cb) cb.checked = !!inc[k];
      const n = document.getElementById('tcc-sv-' + k + '-note');
      if (n) n.textContent = notes[k];
    }
    const replace = document.getElementById('btn-tcc-sv-replace');
    if (replace) {
      replace.hidden = !active;
      if (active) replace.textContent = `Replace “${active.name}”`;
    }
    dlg.hidden = false;
    document.getElementById('tcc-sv-name').focus();
    document.getElementById('tcc-sv-name').select();
  },

  _saveDialogInclude() {
    const inc = {};
    for (const k of Object.keys(this.VIEW_DEFAULT_INCLUDE)) inc[k] = !!document.getElementById('tcc-sv-' + k)?.checked;
    return inc;
  },

  _submitSaveDialog(replace) {
    const err = document.getElementById('tcc-sv-error');
    const name = document.getElementById('tcc-sv-name').value.trim();
    const inc = this._saveDialogInclude();
    if (!name) { err.textContent = 'Give the view a name.'; return; }
    if (!Object.values(inc).some(Boolean)) { err.textContent = 'Include at least one thing to remember.'; return; }
    let view;
    if (replace) {
      const active = this._activeView();
      if (!active) return;
      view = this.saveView(active.name, inc, active.id);
    } else {
      if (this._views().some(v => v.name.toLowerCase() === name.toLowerCase())) {
        err.textContent = 'A view with that name already exists. Choose another name, or replace it.';
        return;
      }
      view = this.saveView(name, inc, null);
    }
    document.getElementById('tcc-save-view').hidden = true;
    if (UI.toast) UI.toast(`Saved view “${view.name}”.`, 'success');
  },

  // One path view per feeder end: the last protection device on each source → load path
  createFeederViews() {
    const leaves = new Map();
    for (const path of this._buildProtectionPaths()) {
      const last = path[path.length - 1];
      if (last && !leaves.has(last.id)) leaves.set(last.id, last);
    }
    const have = new Set(this._views().map(v => v.data && v.data.endpointId));
    const todo = [...leaves.values()].filter(dev => !have.has(dev.id));
    if (todo.length === 0) {
      if (UI.toast) UI.toast(leaves.size ? 'Every feeder already has a view.' : 'No source-to-load paths found to make views from.', 'info');
      return;
    }
    UI.confirm(`Create ${todo.length} view${todo.length === 1 ? '' : 's'}, one per feeder end? Each shows the path from the sources to that device.`, { okText: 'Create' }).then(ok => {
      if (!ok) return;
      const savedState = { ep: this._miniSLDEndpointDeviceIdx, po: this._pathOnly, viewId: this._viewId };
      const inc = { ...this.VIEW_DEFAULT_INCLUDE, cursor: false, margin: false, zoom: true };
      let made = 0;
      for (const dev of todo) {
        this._miniSLDEndpointDeviceIdx = this.devices.indexOf(dev);
        this._pathOnly = true;
        this._pathSetCache = null; this._pathNodeCache = null;
        const set = this._pathIdSet();
        const visible = {};
        for (const d of this.devices) visible[d.id] = !!set && this._inPathView(d, set) && d.deviceType !== 'motor_start';
        const now = new Date().toISOString();
        const data = { tabId: 'all', endpointId: dev.id, pathOnly: true, visible, fit: true,
          style: Object.fromEntries(this.devices.map(d => [d.id, { color: d.color, lx: 0, ly: 0 }])) };
        this._views().push({ id: this._newViewId(), name: this._uniqueViewName(`→ ${dev.name}`), include: inc, data, createdAt: now, updatedAt: now });
        made++;
      }
      // Leave the chart the way it was
      this._miniSLDEndpointDeviceIdx = savedState.ep;
      this._pathOnly = savedState.po;
      this._pathSetCache = null; this._pathNodeCache = null;
      this._viewId = savedState.viewId;
      AppState.dirty = true;
      this._updateViewBar();
      if (UI.toast) UI.toast(`Created ${made} view${made === 1 ? '' : 's'}. Open the Views menu to use them.`, 'success');
    });
  },

  // One printed page per saved view: the chart plus a list of the curves shown
  exportAllViewsPDF() {
    const views = this._views();
    if (!views.length || !this.canvas) return;
    const win = window.open('', '_blank');
    if (!win) return;
    // Remember where we are, render each view, then put everything back
    const here = this._captureView({ ...this.VIEW_DEFAULT_INCLUDE, cursor: true });
    const hereView = { id: this._viewId, include: { ...this.VIEW_DEFAULT_INCLUDE, cursor: true }, data: here };
    const wasCompare = this.compareMode;
    this.compareMode = false;
    const pages = [];
    for (const v of views) {
      this._applyView(v, { markDirty: false });
      const ep = this.devices[this._miniSLDEndpointDeviceIdx];
      const rows = this.devices.filter(d => d.visible && this._inPathView(d, this._pathIdSet()))
        .map(d => `<tr><td><span style="display:inline-block;width:10px;height:10px;background:${escHtml(d.color)};border-radius:2px"></span></td><td>${escHtml(d.name)}</td><td>${escHtml(this._deviceSummary(d))}</td></tr>`).join('');
      pages.push(`<section><h2>${escHtml(v.name)}</h2><p>${ep ? 'Grading point: ' + escHtml(ep.name) : 'All devices'}${this._pathOnly ? ' · path only' : ''}</p>` +
        `<img src="${this.renderSheetDataURL()}"><table>${rows}</table></section>`);
    }
    this._applyView(hereView, { markDirty: false });
    this._viewId = hereView.id;
    this.compareMode = wasCompare;
    this._refreshAfterView();
    this._updateViewBar();
    win.document.write(`<!DOCTYPE html><html><head><title>TCC views</title><style>
      body{font-family:sans-serif;margin:0} section{page-break-after:always;padding:16px}
      h2{margin:0 0 2px} p{margin:0 0 8px;color:#555;font-size:13px} img{width:100%;max-height:80vh;object-fit:contain}
      table{font-size:12px;border-collapse:collapse;margin-top:8px} td{padding:2px 10px 2px 0}
      @media print{@page{size:A3 portrait;margin:10mm}}</style></head><body>${pages.join('')}
      </body></html>`);
    win.document.close();
    this._printWhenReady(win, false);
  },

  // Print a popup once its images have loaded. Driven from here, not from a script inside
  // the popup (the page's content-security-policy allows no inline script).
  _printWhenReady(win, closeAfter) {
    const imgs = Array.from(win.document.images);
    const ready = Promise.all(imgs.map(i => i.complete ? Promise.resolve()
      : new Promise(r => { i.addEventListener('load', r); i.addEventListener('error', r); })));
    ready.then(() => { win.focus(); win.print(); if (closeAfter) win.close(); });
  },

  // ── Persisted extras: custom devices and the grading margin ──

  _persistCustomDevice(dev) {
    if (!AppState.tccCustomDevices) AppState.tccCustomDevices = [];
    AppState.tccCustomDevices.push(dev); // same object: later edits are saved with the project
    AppState.dirty = true;
  },

  _loadCustomDevices() {
    for (const dev of (AppState.tccCustomDevices || [])) {
      if (!this.devices.some(d => d.id === dev.id)) {
        if (!dev.color) dev.color = this._nextColor();
        this.devices.push(dev);
      }
    }
  },

  async _deleteCustomDevice(dev) {
    if (!(await UI.confirm(`Delete the custom device “${dev.name}” from this project?`, { okText: 'Delete', danger: true }))) return;
    AppState.tccCustomDevices = (AppState.tccCustomDevices || []).filter(d => d !== dev);
    this.devices = this.devices.filter(d => d !== dev);
    this.selectedDeviceIndex = -1;
    AppState.dirty = true;
    this._refreshAfterView();
  },

  setGradingMargin(v, save = true) {
    const n = parseFloat(v);
    if (!(n > 0)) return;
    this.gradingMargin = n;
    const input = document.getElementById('tcc-grading-margin');
    if (input && parseFloat(input.value) !== n) input.value = n;
    if (save) { AppState.tccGradingMargin = n; AppState.dirty = true; }
  },

  _resetTransientState() {
    this.faultOpts = null; // re-read from the project
    this._labelsCfg = null;
    this._syncLabelsSelect();
    this._faultTip = null;
    this._faultPaneAll = false;
    this._viewId = null;
    this._viewBarKey = '';
    this._zoomedSinceFit = false;
    this._pathOnly = false;
    this._pathSetCache = null; this._pathNodeCache = null;
    this._deviceFilter = '';
    this._soloIdx = -1;
    this._soloBackup = null;
    this._coordShowAll = false;
    this._coordFailsOnly = false;
    this._coordOpen = new Set();
    this._depthCache = null;
    this._pairFocus = null;
    this._coordRows = [];
    this._autoPreview = null;
    this._setCursorMode(false);
  },

  // ── Pinned current cursor ──

  _setCursorMode(on) {
    const btn = document.getElementById('btn-tcc-cursor');
    const panel = document.getElementById('tcc-cursor-panel');
    if (btn) { btn.classList.toggle('active', on); btn.setAttribute('aria-pressed', on ? 'true' : 'false'); }
    if (!on) {
      this._cursor = null;
      if (panel) panel.style.display = 'none';
      return;
    }
    if (this._cursor == null) {
      // Start at the highest fault level in view, else the middle of the current axis
      const inView = this._faultLevelsForView().map(f => f.amps).filter(a => a >= this.currentMin && a <= this.currentMax);
      this._cursor = inView.length ? Math.max(...inView) : Math.sqrt(this.currentMin * this.currentMax);
    }
    if (panel) panel.style.display = '';
    this._renderCursorFaultOptions();
  },

  setCursor(amps) {
    if (!(amps > 0)) return;
    this._cursor = Math.max(this._viewLimits.iMin, Math.min(this._viewLimits.iMax, amps));
    this.render();
  },

  _renderCursorFaultOptions() {
    const sel = document.getElementById('tcc-cursor-fault');
    if (!sel) return;
    const levels = this._faultLevelsForView();
    sel.style.display = levels.length ? '' : 'none';
    sel.innerHTML = '<option value="">Fault level…</option>' +
      levels.map(f => `<option value="${escHtml(f.amps)}">${escHtml(f.label)}</option>`).join('');
  },

  // Trip time of every visible device at the cursor current (display amps)
  _cursorTimes(tabDevices) {
    const rows = [];
    for (const dev of tabDevices) {
      if (!dev.visible || dev.deviceType === 'motor_start') continue;
      const t = this._deviceTripTime(dev, this._scaleCurrentInverse(this._cursor, dev));
      rows.push({ dev, t: (isFinite(t) && t > 0) ? t : null });
    }
    return rows;
  },

  _drawCursor(ctx, tabDevices) {
    if (this._cursor == null) return;
    const x = this._currentToX(this._cursor);
    if (x < this.plotLeft || x > this.plotRight) return;
    ctx.save();
    ctx.strokeStyle = '#00695c'; ctx.lineWidth = 1.5; ctx.setLineDash([]);
    ctx.beginPath(); ctx.moveTo(x, this.plotTop); ctx.lineTo(x, this.plotBottom); ctx.stroke();
    for (const { dev, t } of this._cursorTimes(tabDevices)) {
      if (t == null) continue;
      const y = this._timeToY(t);
      if (y < this.plotTop || y > this.plotBottom) continue;
      ctx.beginPath(); ctx.arc(x, y, 4, 0, Math.PI * 2);
      ctx.fillStyle = dev.color; ctx.fill(); ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.stroke();
    }
    ctx.restore();
  },

  _drawCursorLabel(ctx) {
    const x = this._currentToX(this._cursor);
    if (x < this.plotLeft || x > this.plotRight) return;
    ctx.save();
    ctx.fillStyle = '#00695c';
    ctx.font = '600 11px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.textAlign = 'center';
    const txt = this._cursor >= 1000 ? (this._cursor / 1000).toFixed(2) + ' kA' : Math.round(this._cursor) + ' A';
    ctx.fillText(txt, x, this.plotTop + 12);
    ctx.restore();
  },

  _renderCursorPanel() {
    const rowsEl = document.getElementById('tcc-cursor-rows');
    const input = document.getElementById('tcc-cursor-amps');
    if (!rowsEl || !input || this._cursor == null) return;
    if (document.activeElement !== input) input.value = String(Number(this._cursor.toPrecision(5)));
    const single = !(this.compareMode && this.compareTabId);
    if (!single) { rowsEl.innerHTML = '<div class="tcc-coord-info">Cursor is off in compare mode.</div>'; return; }
    const fmt = (t) => t >= 1 ? t.toFixed(2) + ' s' : (t * 1000).toFixed(0) + ' ms';
    const rows = this._cursorTimes(this._getVisibleDevicesForTab())
      .sort((a, b) => (a.t ?? Infinity) - (b.t ?? Infinity));
    rowsEl.innerHTML = rows.length ? rows.map(({ dev, t }) => {
      const limit = dev.deviceType === 'xfmr_thermal' || dev.deviceType === 'cable_thermal';
      return `<div class="tcc-cursor-row"><span class="tcc-device-color" style="background:${escHtml(dev.color)}"></span>` +
        `<span class="tcc-cursor-name">${escHtml(dev.name)}</span>` +
        (t == null ? '<span class="tcc-cursor-time tcc-muted">no trip</span>'
                   : `<span class="tcc-cursor-time">${limit ? 'limit ' : ''}${fmt(t)}</span>`) + '</div>';
    }).join('') : '<div class="tcc-coord-info">No visible devices.</div>';
  },

  // ── Faults menu and the Fault levels tab ──

  _openFaultMenu(open) {
    const menu = document.getElementById('tcc-fault-menu');
    const btn = document.getElementById('btn-tcc-fault-menu');
    const backdrop = document.getElementById('tcc-fault-backdrop');
    if (!menu || !btn) return;
    if (open) this._syncFaultMenu();
    menu.hidden = !open;
    if (backdrop) backdrop.hidden = !open;
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  },

  _syncFaultMenu() {
    const o = this._fo();
    for (const k of ['ik3', 'ik1', 'ip', 'arrows', 'lines', 'range', 'tmax', 'tmin']) {
      const el = document.getElementById('tcc-fo-' + k);
      if (el) el.checked = !!o[k];
    }
    const counts = {
      path: this._pathNodeIds() ? this._faultEntriesFor('path').filter(e => !e.extra).length : null,
      voltage: this._faultEntriesFor('voltage').filter(e => !e.extra).length,
      all: this._faultEntriesFor('all').filter(e => !e.extra).length,
    };
    const effective = (o.scope === 'path' && counts.path == null) ? 'voltage' : o.scope;
    document.querySelectorAll('input[name="tcc-fo-scope"]').forEach(r => { r.checked = r.value === effective; });
    const note = (id, txt) => { const n = document.getElementById(id); if (n) n.textContent = txt; };
    note('tcc-fo-scope-path-note', counts.path != null ? `${counts.path} bus${counts.path === 1 ? '' : 'es'} · follows Path only` : 'Set a grading point (⇥) to use this');
    note('tcc-fo-scope-voltage-note', `${counts.voltage} buses at the voltage of the visible curves`);
    note('tcc-fo-scope-all-note', `${counts.all} buses, mixed voltages`);
    const path = document.getElementById('tcc-fo-scope-path');
    if (path) path.disabled = counts.path == null;
    const hasMin = !!(AppState.freshResult('faultResultsMin') && AppState.freshResult('faultResultsMin').buses);
    note('tcc-fo-tmin-note', hasMin ? 'Uses the minimum-fault study' : 'No minimum study: uses the lowest of Ik1 and Ik″ 3-phase from the maximum study');
  },

  _readFaultMenu() {
    const o = this._fo();
    for (const k of ['ik3', 'ik1', 'ip', 'arrows', 'lines', 'range', 'tmax', 'tmin']) {
      const el = document.getElementById('tcc-fo-' + k);
      if (el) o[k] = el.checked;
    }
    const r = document.querySelector('input[name="tcc-fo-scope"]:checked');
    if (r) o.scope = r.value;
    this._afterFaultOptsChange();
  },

  _afterFaultOptsChange() {
    this._saveFaultOpts();
    this._faultTip = null;
    this._renderFaultPane();
    this._syncFaultMenu();
    this.render();
  },

  _toggleFaultBus(id, on) {
    const o = this._fo();
    const set = new Set(o.extra);
    if (on) set.add(id); else set.delete(id);
    o.extra = [...set];
    this._afterFaultOptsChange();
  },

  // Trip times at the highest and the lowest fault for every visible device the study reaches,
  // then the fault levels themselves with a Show checkbox per bus
  _renderFaultPane() {
    const host = document.getElementById('tcc-fault-pane');
    if (!host) return;
    const pane = document.getElementById('tcc-drawer-pane-fault');
    if (pane && pane.hidden) return; // drawn when the tab is shown
    if (this._wsMounted) { this._wsFaultTables(host); return; }
    const fr = AppState.freshResult('faultResults');
    if (!fr || !fr.buses) {
      host.innerHTML = '<div class="tcc-coord-info">No fault study in this project. Run Fault Analysis to see fault levels, and trip times at the highest and lowest fault.</div>';
      return;
    }
    const o = this._fo();
    const hasMin = !!(AppState.freshResult('faultResultsMin') && AppState.freshResult('faultResultsMin').buses);
    const fmtT = (t) => this._fmtTime(t);
    const cellT = (t, minCol, limit) => {
      // Cables and transformers show how long they can withstand the current, not a trip time
      if (limit) return `<td data-label="Withstand">${t == null || !isFinite(t) ? 'ok' : fmtT(t)} <span class="tcc-coord-info">limit</span></td>`;
      if (t == null || !isFinite(t) || t <= 0) return `<td class="tcc-ft-bad" data-label="Trip time">no trip</td>`;
      const slow = minCol && t > this.MIN_FAULT_SLOW_S;
      return `<td class="${slow ? 'tcc-ft-slow' : ''}" data-label="Trip time">${fmtT(t)}${slow ? ' ⚠' : ''}</td>`;
    };
    // Trip times
    const devs = this._getVisibleDevicesForTab().filter(d => d.visible && d.deviceType !== 'motor_start' && d.deviceType !== 'custom_curve')
      .map(d => ({ d, r: this._deviceFaultRange(d) })).filter(x => x.r)
      .sort((a, b) => this._depthOf(a.d) - this._depthOf(b.d) || a.d.name.localeCompare(b.d.name));
    let html = `<div class="tcc-fault-note">Ik″ from the last Fault Analysis. ${hasMin
      ? 'Minimum fault from the minimum-fault study.'
      : 'No minimum-fault study, so the minimum shown is the lowest of Ik1 and Ik″ 3-phase from the maximum study — an estimate. Run Fault Analysis to refresh it.'}</div>`;
    html += `<div class="tcc-fault-title">Trip time at the highest and the lowest fault <span class="tcc-coord-info">(\u26A0 = slower than ${this.MIN_FAULT_SLOW_S} s at the lowest fault)</span></div>`;
    if (!devs.length) {
      html += '<div class="tcc-coord-info">No visible device is reached by the study.</div>';
    } else {
      html += `<table class="tcc-coord-table tcc-fault-table"><thead><tr><th>Device</th><th>Lowest fault</th><th>Trip time</th><th>Highest fault</th><th>Trip time</th></tr></thead><tbody>`;
      for (const { d, r } of devs) {
        const tMin = this._deviceTripTime(d, r.iMin), tMax = this._deviceTripTime(d, r.iMax);
        const idx = this.devices.indexOf(d);
        const limit = d.deviceType === 'cable_thermal' || d.deviceType === 'xfmr_thermal';
        html += `<tr class="tcc-fault-row" data-dev="${idx}" tabindex="0" role="button" aria-label="Select ${escHtml(d.name)}">
          <td data-label="Device"><span class="tcc-device-color" style="display:inline-block;margin-right:6px;background:${escHtml(d.color)}"></span>${escHtml(d.name)}</td>
          <td data-label="Lowest fault">${this._fmtKA(r.iMin)} <span class="tcc-coord-info">${escHtml(r.minBus)} ${r.minKind}</span></td>${cellT(tMin, true, limit)}
          <td data-label="Highest fault">${this._fmtKA(r.iMax)} <span class="tcc-coord-info">${escHtml(r.maxBus)}</span></td>${cellT(tMax, false, limit)}</tr>`;
      }
      html += '</tbody></table>';
    }
    // Fault levels
    const entries = this._faultEntriesFor(this._faultPaneAll ? 'all' : undefined).sort((a, b) => (b.ik3 || 0) - (a.ik3 || 0));
    const extra = new Set(o.extra);
    html += `<div class="tcc-fault-title">Fault levels <button class="btn-small" id="btn-tcc-fault-all" aria-pressed="${escHtml(this._faultPaneAll)}">${this._faultPaneAll ? 'Buses in scope' : 'All buses'}</button></div>`;
    if (!entries.length) {
      html += '<div class="tcc-coord-info">No buses in scope.</div>';
    } else {
      html += `<table class="tcc-coord-table tcc-fault-table"><thead><tr><th>Show</th><th>Bus</th><th>kV</th><th>Ik″ 3Φ</th><th>Ik1</th>${hasMin ? '<th>Ik1 min</th>' : ''}<th>ip</th></tr></thead><tbody>`;
      for (const e of entries) {
        html += `<tr class="tcc-fault-bus"><td data-label="Show"><input type="checkbox" data-fault-bus="${escHtml(e.id)}" ${extra.has(e.id) ? 'checked' : ''} aria-label="Show ${escHtml(e.name)} on the chart"></td>
          <td data-label="Bus">${escHtml(e.name)}${e.inScope ? '' : ' <span class="tcc-coord-info">off scope</span>'}</td><td data-label="kV">${e.kv ?? ''}</td>
          <td data-label="Ik″ 3Φ">${e.ik3 ? e.ik3.toFixed(2) : '—'}</td><td data-label="Ik1">${e.ik1 ? e.ik1.toFixed(2) : '—'}</td>${hasMin ? `<td data-label="Ik1 min">${e.mn1 ? e.mn1.toFixed(2) : '—'}</td>` : ''}<td data-label="ip">${e.ip ? e.ip.toFixed(2) : '—'}</td></tr>`;
      }
      html += '</tbody></table>';
    }
    host.innerHTML = html;
    host.querySelectorAll('.tcc-fault-row').forEach(tr => {
      const go = () => this.selectDevice(parseInt(tr.dataset.dev));
      tr.addEventListener('click', go);
      tr.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
    });
    host.querySelectorAll('[data-fault-bus]').forEach(cb => cb.addEventListener('change', () => this._toggleFaultBus(cb.dataset.faultBus, cb.checked)));
    document.getElementById('btn-tcc-fault-all')?.addEventListener('click', () => { this._faultPaneAll = !this._faultPaneAll; this._renderFaultPane(); });
  },

  // ── Checks drawer (tabs, collapse) ──

  _showDrawerTab(tab) {
    // In the workspace the tables panel's tabs lead: keep them in step
    if (this._wsMounted && this._sideTab !== tab) { this._showSideTab(tab); return; }
    document.querySelectorAll('.tcc-drawer-tab').forEach(b => {
      const on = b.dataset.drawerTab === tab;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    for (const t of ['coord', 'seq', 'dist', 'fault']) {
      const pane = document.getElementById('tcc-drawer-pane-' + t);
      if (pane) pane.hidden = t !== tab;
    }
    if (tab === 'fault') this._renderFaultPane();
    document.querySelectorAll('[data-drawer-for]').forEach(b => { b.style.display = b.dataset.drawerFor === tab ? '' : 'none'; });
    this._setDrawerOpen(true);
  },

  _setDrawerOpen(open) {
    const drawer = document.getElementById('tcc-drawer');
    const btn = document.getElementById('btn-tcc-drawer-toggle');
    if (!drawer) return;
    drawer.classList.toggle('tcc-drawer-collapsed', !open);
    if (btn) {
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
      btn.setAttribute('aria-label', open ? 'Collapse checks panel' : 'Expand checks panel');
      btn.innerHTML = open ? '&#9662;' : '&#9652;';
    }
  },

  // ── Auto-coordinate preview: apply on the chart, then Keep or Revert ──

  // Settings auto-coordinate can change, for every relay / breaker
  _captureAutoSettings() {
    const snap = new Map();
    for (const dev of this.devices) {
      if (dev.deviceType !== 'relay' && dev.deviceType !== 'cb') continue;
      const comp = { props: this._devProps(dev) };
      snap.set(dev, {
        tds: dev.tds,
        ltd: dev.cbParams?.long_time_delay,
        compTds: comp?.props?.time_dial,
        compLtd: comp?.props?.long_time_delay,
      });
    }
    return snap;
  },

  _restoreAutoSettings(snap) {
    for (const [dev, v] of snap) {
      const comp = { props: this._devProps(dev) };
      if (dev.deviceType === 'relay') {
        dev.tds = v.tds;
        if (comp?.props) comp.props.time_dial = v.compTds;
      } else if (dev.cbParams) {
        dev.cbParams.long_time_delay = v.ltd;
        if (comp?.props) comp.props.long_time_delay = v.compLtd;
      }
    }
  },

  _autoPreviewHtml() {
    const pv = this._autoPreview;
    if (!pv) return '';
    const li = pv.changes.map(c => `<li>${escHtml(c)}</li>`).join('');
    const fails = pv.failures.length
      ? `<div class="tcc-preview-fail">Could not coordinate ${pv.failures.length} pair(s):<ul>${pv.failures.map(f => `<li>${escHtml(f)}</li>`).join('')}</ul></div>` : '';
    return `<div class="tcc-preview-banner" role="group" aria-label="Auto-coordinate preview">
      <strong>Auto-coordinate preview</strong> — ${pv.changes.length} setting change(s) shown on the chart (previous curves dashed). Nothing is kept until you confirm.
      <ul>${li}</ul>${fails}
      <div class="tcc-preview-actions">
        <button class="btn-small btn-primary" data-preview-action="keep">Keep changes</button>
        <button class="btn-small" data-preview-action="revert">Revert</button>
      </div></div>`;
  },

  _keepAutoPreview() {
    if (!this._autoPreview) return;
    this._autoPreview = null;
    if (typeof UndoManager !== 'undefined') UndoManager.snapshot();
    this._renderDeviceList();
    this._renderSelectedDeviceSettings();
    this.render();
    this._runCoordinationCheck();
    if (typeof UI !== 'undefined' && UI.toast) UI.toast('Auto-coordination kept — undo with Ctrl+Z on the diagram.', 'success');
  },

  _revertAutoPreview() {
    const pv = this._autoPreview;
    if (!pv) return;
    this._restoreAutoSettings(pv.before);
    this._autoPreview = null;
    this._renderDeviceList();
    this._renderSelectedDeviceSettings();
    this.render();
    this._runCoordinationCheck();
  },

  // Previous curve of each device the preview changed, as a faint dotted line
  _drawPreviewGhosts(ctx, tabDevices) {
    const pv = this._autoPreview;
    if (!pv) return;
    for (const dev of tabDevices) {
      const old = pv.before.get(dev);
      if (!old || !dev.visible) continue;
      const cur = dev.deviceType === 'relay' ? { tds: dev.tds } : { ltd: dev.cbParams.long_time_delay };
      const changed = dev.deviceType === 'relay' ? old.tds !== cur.tds : old.ltd !== cur.ltd;
      if (!changed) continue;
      // Evaluate with the old setting, then put the new one back
      if (dev.deviceType === 'relay') dev.tds = old.tds; else dev.cbParams.long_time_delay = old.ltd;
      ctx.save();
      ctx.strokeStyle = dev.color; ctx.globalAlpha = 0.55; ctx.lineWidth = 2; ctx.setLineDash([2, 4]);
      ctx.beginPath();
      let started = false;
      const lo = Math.log10(this.currentMin), span = Math.log10(this.currentMax / this.currentMin);
      for (let k = 0; k <= 300; k++) {
        const disp = Math.pow(10, lo + span * k / 300);
        const t = this._deviceTripTime(dev, this._scaleCurrentInverse(disp, dev));
        if (!isFinite(t) || t < this.timeMin || t > this.timeMax) { started = false; continue; }
        const x = this._currentToX(disp), y = this._timeToY(t);
        if (started) ctx.lineTo(x, y); else { ctx.moveTo(x, y); started = true; }
      }
      ctx.stroke();
      ctx.restore();
      if (dev.deviceType === 'relay') dev.tds = cur.tds; else dev.cbParams.long_time_delay = cur.ltd;
    }
  },

  // ── Persisted display state across open/close ──
  _savedDisplayState: {}, // keyed by device id: { visible, color, labelOffsetX, labelOffsetY }

  _saveDisplayState() {
    for (const dev of this.devices) {
      this._savedDisplayState[dev.id] = {
        visible: dev.visible,
        color: dev.color,
        labelOffsetX: dev.labelOffsetX || 0,
        labelOffsetY: dev.labelOffsetY || 0,
      };
    }
  },

  _restoreDisplayState() {
    for (const dev of this.devices) {
      const saved = this._savedDisplayState[dev.id];
      if (saved) {
        dev.visible = saved.visible;
        dev.color = saved.color;
        dev.labelOffsetX = saved.labelOffsetX;
        dev.labelOffsetY = saved.labelOffsetY;
      }
    }
  },

  // ── Open the TCC modal ──

  open() {
    // Save state before rebuilding
    if (this.devices.length > 0) {
      this._saveDisplayState();
    }
    this._resetTransientState();
    this.setGradingMargin(typeof AppState.tccGradingMargin === 'number' ? AppState.tccGradingMargin : 0.3, false);
    this.devices = [];
    this.colorIndex = 0;
    this.selectedDeviceIndex = -1;
    this._loadDevicesFromNetwork();
    this._loadCustomDevices();
    this._applyLargeNetworkDefaults();
    this._restoreDisplayState();
    // Validate endpoint device index against new device list
    if (this._miniSLDEndpointDeviceIdx >= this.devices.length) {
      this._miniSLDEndpointDeviceIdx = -1;
    }
    this._buildTabs();
    this._present();
    // Defer render to let the layout settle
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        this._renderTabs();
        this._renderVoltageSelector();
        this.fitView();
        this._renderDeviceList();
        this._renderSelectedDeviceSettings();
        this._runCoordinationCheck();
        this._renderMiniSLD();
        this._applyActiveViewOnOpen();
        this._afterOpenCompact(false);
      });
    });
  },

  // Open TCC focused on a specific device and its upstream protection path
  openForDevice(compId) {
    const comp = AppState.components.get(compId);
    if (!comp) return;

    // Save state before rebuilding
    if (this.devices.length > 0) {
      this._saveDisplayState();
    }

    this._focusedMode = true;
    this._focusedCompId = compId;
    this._resetTransientState();
    this.setGradingMargin(typeof AppState.tccGradingMargin === 'number' ? AppState.tccGradingMargin : 0.3, false);
    this.devices = [];
    this.colorIndex = 0;
    this.selectedDeviceIndex = -1;

    // Trace upstream protection devices and load only those
    const filterSet = Components.traceUpstreamProtection(compId);
    this._loadDevicesFromNetwork(filterSet);
    this._loadCustomDevices();
    this._applyLargeNetworkDefaults();
    this._restoreDisplayState();

    // Auto-select the target device
    // (a breaker-pair changeover selects the breaker of its live input)
    const liveLeg = comp.props?.state === 'in_2' ? 2 : 1;
    for (let i = 0; i < this.devices.length; i++) {
      const d = this.devices[i];
      if (d.id === compId || (d.coParent === compId && d.coLeg === liveLeg)) {
        this.selectedDeviceIndex = i;
        this._miniSLDEndpointDeviceIdx = i;
        break;
      }
    }

    // Update header
    const headerEl = document.querySelector('#tcc-modal .modal-header h3');
    if (headerEl) {
      headerEl.textContent = `TCC Grading \u2014 ${comp.props?.name || compId}`;
    }
    const wsTitle = document.querySelector('#tcc-workspace .tcc-ws-title');
    if (wsTitle) wsTitle.textContent = `Grading \u2014 ${comp.props?.name || compId}`;

    this._buildTabs();
    this._present();
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        this._renderTabs();
        this._renderVoltageSelector();
        this.fitView();
        this._renderDeviceList();
        this._renderSelectedDeviceSettings();
        this._runCoordinationCheck();
        this._renderMiniSLD();
        this._updateViewBar(); // a focused open starts as an unsaved arrangement
        this._afterOpenCompact(true);
      });
    });
  },

  _setFullscreen(on) {
    const modal = document.getElementById('tcc-modal');
    if (!modal) return;
    modal.classList.toggle('tcc-fullscreen', !!on);
    const btn = document.getElementById('btn-tcc-fullscreen');
    if (btn) {
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      btn.title = on ? 'Exit full screen (Esc)' : 'Full screen';
      btn.textContent = on ? '\u2922 Exit' : '\u2922';
    }
    try { localStorage.setItem('protectionpro-tcc-fullscreen', on ? '1' : '0'); } catch (e) { /* ignore */ }
    requestAnimationFrame(() => { this.render(); });
  },

  close() {
    this._openViewMenu(false);
    this._openFaultMenu(false);
    const sv = document.getElementById('tcc-save-view');
    if (sv) sv.hidden = true;
    if (this._autoPreview) this._revertAutoPreview();
    this._closeAddPopover();
    this._saveDisplayState();
    document.getElementById('tcc-modal').style.display = 'none';
    // Refresh properties panel if we were in focused grading mode
    if (this._focusedMode && Properties.currentId) {
      Properties.show(Properties.currentId);
    }
    this._focusedMode = false;
    this._focusedCompId = null;
    // Reset header
    const headerEl = document.querySelector('#tcc-modal .modal-header h3');
    if (headerEl) headerEl.textContent = 'Time-Current Curves (TCC)';
    const wsTitle = document.querySelector('#tcc-workspace .tcc-ws-title');
    if (wsTitle) wsTitle.textContent = 'Time-current curves';
  },

  // ══════════════════════════════════════════════════════════════════════════
  // ── TCC workspace: the TCC tab beside the single line (desktop / tablet) ──
  // One set of TCC elements: the workspace borrows the modal's content and
  // rearranges it — the chart toolbar into the workspace toolbar, the checks
  // drawer into the tables panel's tabs, the chart column sized to an A3 portrait
  // sheet. Phones (useModal) keep the compact dialog.
  // ══════════════════════════════════════════════════════════════════════════
  _wsActive: false,
  _wsMounted: false,
  _sideTab: 'devices',
  A3_PORTRAIT: 297 / 420,

  useModal() {
    return !!(this._compactMQ && this._compactMQ.matches) || !document.getElementById('tcc-workspace');
  },

  // Show what open() / openForDevice() loaded: the TCC tab, or the dialog on a phone
  _present() {
    if (this.useModal()) {
      this._unmountWorkspace();
      document.getElementById('tcc-modal').style.display = '';
      return;
    }
    if (!this._wsActive) {
      this._presenting = true;   // the tab switch must not reload what was just loaded
      try { window.switchWorkspace('tcc'); } finally { this._presenting = false; }
    }
    this._mountWorkspace();
  },

  activateWorkspace() {
    this._wsActive = true;
    this._mountWorkspace();
    if (!this._presenting) this.open();
  },

  deactivateWorkspace() {
    this.close();
    this._wsActive = false;
    if (this._wsRO) { this._wsRO.disconnect(); this._wsRO = null; }
  },

  _mountWorkspace() {
    if (this._wsMounted) { this._layoutWorkspace(); return; }
    const ws = document.getElementById('tcc-workspace');
    const content = document.querySelector('#tcc-modal .tcc-modal-content');
    if (!ws || !content) return;
    this._wsPlaceholders = [];
    const place = (node, target, before) => {
      if (!node || !target) return;
      const ph = document.createComment('tcc-ws-placeholder');
      node.parentNode.insertBefore(ph, node);
      if (before) target.insertBefore(node, before); else target.appendChild(node);
      this._wsPlaceholders.push({ node, ph });
    };
    place(content, ws);
    content.classList.add('tcc-ws');
    // Chart tools (zoom, Faults, Labels, Cursor, Compare) and the menus that hang off them
    const chartTools = document.getElementById('tcc-ws-chart-tools');
    const toolbar = content.querySelector('.tcc-chart-toolbar');
    place(toolbar, chartTools);
    place(document.getElementById('tcc-fault-backdrop'), chartTools);
    place(document.getElementById('tcc-fault-menu'), chartTools);
    // Plot ref. kV and Export from the dialog header
    const sheetTools = document.getElementById('tcc-ws-sheet-tools');
    place(document.getElementById('tcc-voltage-ref'), sheetTools);
    place(document.getElementById('tcc-export-menu'), sheetTools);
    // Checks drawer into the tables panel, under its tabs
    const side = content.querySelector('.tcc-side-panel');
    place(document.getElementById('tcc-drawer'), side);
    const tabs = document.getElementById('tcc-side-tabs');
    if (tabs) {
      tabs.hidden = false;
      if (!tabs._bound) {
        tabs._bound = true;
        tabs.querySelectorAll('.tcc-side-tab').forEach(b => b.addEventListener('click', () => this._showSideTab(b.dataset.sideTab)));
      }
    }
    this._wsMounted = true;
    this._bindChartResize(content.querySelector('.tcc-chart-area'));
    this._setDrawerOpen(true);
    this._showSideTab(this._sideTab);
    const body = content.querySelector('.tcc-body');
    if (body && typeof ResizeObserver !== 'undefined') {
      this._wsRO = new ResizeObserver(() => this._layoutWorkspace());
      this._wsRO.observe(body);
    }
    this._layoutWorkspace();
  },

  _unmountWorkspace() {
    if (!this._wsMounted) return;
    if (this._wsRO) { this._wsRO.disconnect(); this._wsRO = null; }
    for (const { node, ph } of (this._wsPlaceholders || []).reverse()) {
      if (ph.parentNode) { ph.parentNode.insertBefore(node, ph); ph.remove(); }
    }
    this._wsPlaceholders = [];
    const content = document.querySelector('#tcc-modal .tcc-modal-content');
    if (content) content.classList.remove('tcc-ws');
    const area = document.querySelector('#tcc-modal .tcc-chart-area');
    if (area) area.style.width = '';
    const tabs = document.getElementById('tcc-side-tabs');
    if (tabs) tabs.hidden = true;
    for (const id of ['tcc-devices-section', 'tcc-selected-section', 'tcc-drawer']) {
      const el = document.getElementById(id);
      if (el) el.hidden = false;
    }
    this._wsMounted = false;
  },

  // Tables panel: Devices (list + selected device) or one of the checks
  _showSideTab(tab) {
    this._sideTab = tab;
    document.querySelectorAll('.tcc-side-tab').forEach(b => {
      const on = b.dataset.sideTab === tab;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    const devices = tab === 'devices';
    for (const id of ['tcc-devices-section', 'tcc-selected-section']) {
      const el = document.getElementById(id);
      if (el) el.hidden = !devices;
    }
    const drawer = document.getElementById('tcc-drawer');
    if (drawer) drawer.hidden = devices;
    if (!devices) this._showDrawerTab(tab);
  },

  // The chart column is an A3 portrait sheet: as tall as the space allows, width to match
  _layoutWorkspace() {
    if (!this._wsMounted) return;
    const content = document.querySelector('#tcc-workspace .tcc-modal-content');
    const body = content && content.querySelector('.tcc-body');
    const area = content && content.querySelector('.tcc-chart-area');
    if (!body || !area) return;
    const h = body.clientHeight;
    // Fixed columns only (the one-line); the tables panel takes what is left
    const mini = content.querySelector('.tcc-mini-sld');
    const others = mini && mini.offsetParent !== null ? mini.offsetWidth : 0;
    const maxW = Math.max(320, body.clientWidth - others - 360); // leave the tables panel at least 360 px
    const want = this._wsChartW > 0 ? this._wsChartW : h * this.A3_PORTRAIT;
    const w = Math.round(Math.max(320, Math.min(maxW, want)));
    if (area.style.width !== w + 'px') {
      area.style.width = w + 'px';
      requestAnimationFrame(() => this.render());
    }
  },

  // The chart column's right edge drags wider or narrower (the tables panel gives way);
  // a double-click goes back to the A3 fit. The width is kept for the next visit.
  CHART_W_KEY: 'protectionpro-tcc-chart-width',
  _wsChartW: (() => { try { return parseInt(localStorage.getItem('protectionpro-tcc-chart-width'), 10) || 0; } catch (e) { return 0; } })(),

  _setChartWidth(w, save) {
    this._wsChartW = w > 0 ? Math.round(w) : 0;
    this._layoutWorkspace();
    if (!save) return;
    try {
      if (this._wsChartW) localStorage.setItem(this.CHART_W_KEY, String(this._wsChartW));
      else localStorage.removeItem(this.CHART_W_KEY);
    } catch (e) { /* storage off */ }
  },

  _bindChartResize(area) {
    if (!area || area.querySelector('.tcc-chart-resize')) return;
    const h = document.createElement('div');
    h.className = 'tcc-chart-resize';
    h.setAttribute('role', 'separator');
    h.setAttribute('aria-orientation', 'vertical');
    h.setAttribute('aria-label', 'Chart width');
    h.tabIndex = 0;
    h.title = 'Drag to resize the chart · double-click to fit the A3 sheet';
    area.appendChild(h);
    h.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      e.preventDefault();
      h.setPointerCapture(e.pointerId);
      const x0 = e.clientX, w0 = area.offsetWidth;
      h.classList.add('dragging');
      document.body.classList.add('tcc-col-resizing');
      const move = ev => this._setChartWidth(w0 + ev.clientX - x0, false);
      const up = () => {
        h.removeEventListener('pointermove', move);
        h.removeEventListener('pointerup', up);
        h.removeEventListener('pointercancel', up);
        h.classList.remove('dragging');
        document.body.classList.remove('tcc-col-resizing');
        this._setChartWidth(area.offsetWidth, true); // keep what the clamp allowed
      };
      h.addEventListener('pointermove', move);
      h.addEventListener('pointerup', up);
      h.addEventListener('pointercancel', up);
    });
    h.addEventListener('dblclick', () => this._setChartWidth(0, true));
    h.addEventListener('keydown', e => {
      const step = e.shiftKey ? 80 : 20;
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault();
        this._setChartWidth(area.offsetWidth + (e.key === 'ArrowRight' ? step : -step), true);
      } else if (e.key === 'Home' || e.key === 'Enter') {
        e.preventDefault();
        this._setChartWidth(0, true);
      }
    });
  },

  // ── Resolve voltage at a component by tracing wires to a bus ──

  /**
   * [TC4] Voltage (kV) a distance relay's reaches are converted at. Reaches
   * are primary ohms on the protected line, so the voltage is the one where
   * the relay MEASURES — its CT / PT / tripped CB location — exactly as the
   * transient-stability engine does since [D1]. A relay has no ports, so
   * _resolveDeviceVoltage(relay.id) finds nothing, and the relay's own
   * voltage_kv prop is hard-defaulted to 11 kV on every relay: it used to
   * win, so a 132 kV relay left at the default had every zone pickup current
   * 12x too low. The prop is now only the fallback when the relay is not
   * associated with anything on the diagram.
   */
  _distanceRelayVoltage(comp) {
    for (const key of ['associated_ct', 'associated_pt', 'trip_cb']) {
      const ref = comp.props?.[key];
      if (ref && AppState.components.has(ref)) {
        const v = parseFloat(this._resolveDeviceVoltage(ref));
        if (v > 0) return v;
      }
    }
    return parseFloat(comp.props?.voltage_kv) || 11;
  },

  _resolveDeviceVoltage(compId) {
    // BFS through wires to find the nearest bus/source with a known voltage.
    // Tracks the port through which each component is entered so that when the
    // search reaches a transformer it can return the voltage of the winding the
    // device is actually on ('primary' = HV, 'secondary' = LV). If the entry
    // side is unknown the BFS stops at the transformer (no guessing) and keeps
    // searching other branches.
    const visited = new Set([compId]);
    const queue = [{ id: compId, entryPort: null }];
    while (queue.length > 0) {
      const { id: cur, entryPort } = queue.shift();
      const comp = AppState.components.get(cur);
      if (!comp) continue;
      // Bus with explicit voltage
      if (comp.type === 'bus' && comp.props?.voltage_kv) return comp.props.voltage_kv;
      // Transformer — return the winding voltage on the side we arrived at
      if (comp.type === 'transformer') {
        if (entryPort === 'primary' && comp.props?.voltage_hv_kv) return comp.props.voltage_hv_kv;
        if (entryPort === 'secondary' && comp.props?.voltage_lv_kv) return comp.props.voltage_lv_kv;
        continue; // ambiguous side — do not traverse through the transformer
      }
      // Generator / utility
      if ((comp.type === 'generator' || comp.type === 'utility') && comp.props?.voltage_kv) return comp.props.voltage_kv;
      // Follow wires, recording the port on the neighbour where we arrive
      for (const [, wire] of AppState.wires || []) {
        let neighbor = null;
        let port = null;
        if (wire.fromComponent === cur) { neighbor = wire.toComponent; port = wire.toPort; }
        else if (wire.toComponent === cur) { neighbor = wire.fromComponent; port = wire.fromPort; }
        if (neighbor && !visited.has(neighbor)) {
          visited.add(neighbor);
          queue.push({ id: neighbor, entryPort: port });
        }
      }
    }
    return null;
  },

  // ── Load relays and fuses from the SLD ──

  // One breaker of an interlocked-pair changeover as plain CB props: its own
  // cb<n>_* setting, else an unprefixed one saved on the changeover before
  // per-breaker settings existed — the same merge as analysis/changeover.py.
  _coLegProps(comp, n) {
    const out = {};
    const own = `cb${n}_`;
    for (const [k, v] of Object.entries(comp.props || {})) {
      if (/^cb[12]_/.test(k)) {
        if (k.startsWith(own) && v !== '' && v != null) out[k.slice(own.length)] = v;
      } else if (!(k in out)) out[k] = v;
    }
    return out;
  },

  // Props a device's settings are written back to. A changeover breaker has
  // no component of its own: its keys map onto the parent's cb<n>_* props.
  _devProps(dev) {
    if (dev.coParent) {
      const parent = AppState.components.get(dev.coParent);
      if (!parent) return null;
      const pre = `cb${dev.coLeg}_`;
      return new Proxy(parent.props, {
        get: (t, k) => (typeof k === 'string' ? t[pre + k] : t[k]),
        set: (t, k, v) => { t[typeof k === 'string' ? pre + k : k] = v; return true; },
      });
    }
    return AppState.components.get(dev.id)?.props || null;
  },

  _loadDevicesFromNetwork(filterSet = null) {
    for (const [id, comp] of AppState.components) {
      if (filterSet && !filterSet.has(id)) continue;
      if (comp.type === 'relay' && (comp.props?.relay_type === '50/51' || comp.props?.relay_type === '50N/51N' || comp.props?.relay_type === '67')) {
        // If relay has an associated CT, resolve voltage from CT's location
        const ctId = comp.props?.associated_ct;
        const measureAt = ctId && AppState.components.has(ctId) ? ctId : id;
        // CT saturation modeling: load CT parameters if associated
        let ctSat = null;
        if (ctId && AppState.components.has(ctId)) {
          const ctComp = AppState.components.get(ctId);
          ctSat = ctSaturationParams(ctComp.props || {});
        }
        const isDirectional = comp.props?.relay_type === '67';
        this.devices.push({
          id,
          name: comp.props?.name || id,
          deviceType: 'relay',
          relayType: comp.props?.relay_type,
          color: this._nextColor(),
          visible: true,
          voltage_kv: this._resolveDeviceVoltage(measureAt),
          associated_ct: ctId || null,
          trip_cb: comp.props?.trip_cb || null,
          ctSat, // CT saturation params (null if no CT)
          // Relay params
          curveName: comp.props?.curve || 'IEC Standard Inverse',
          pickup: comp.props?.pickup_a || 100,
          tds: comp.props?.time_dial || 1.0,
          idmtMax: comp.props?.idmt_max_multiple, // [TC2] undefined -> 20
          // Instantaneous (50) element: 0 = disabled
          instPickup: comp.props?.inst_pickup_a || 0,
          instDelay: comp.props?.inst_delay_s ?? 0.05,
          // Directional (67) params
          directional: isDirectional,
          direction: isDirectional ? (comp.props?.direction || 'forward') : null,
          charAngle: isDirectional ? (comp.props?.characteristic_angle_deg || 45) : null,
        });
      } else if (comp.type === 'relay' && comp.props?.relay_type === '21') {
        // Distance relay — zone impedance reaches converted to current thresholds
        const vkv = this._distanceRelayVoltage(comp);
        const zones = buildDistanceRelayZones({ ...comp.props, voltage_kv: vkv });
        if (zones.length > 0) {
          this.devices.push({
            id,
            name: comp.props?.name || id,
            deviceType: 'distance_relay',
            color: this._nextColor(),
            visible: true,
            voltage_kv: vkv,
            zones,  // [{ name, reach_ohm, delay_s, pickup_a }]
            mho_angle: comp.props?.mho_angle_deg || 75,
          });
        }
      } else if (comp.type === 'fuse') {
        const ratingA = comp.props?.rated_current_a || 100;
        // Snap to a standard gG rating when within 20%; otherwise use the actual
        // rating with a ratio-scaled curve, flagged on the chart and device list
        const nearestRating = this._nearestFuseRating(ratingA);
        this.devices.push({
          id,
          name: comp.props?.name || id,
          deviceType: 'fuse',
          color: this._nextColor(),
          visible: true,
          voltage_kv: this._resolveDeviceVoltage(id),
          fuseRating: nearestRating || ratingA,
          actualRating: ratingA,
          scaledCurve: !nearestRating, // no standard curve within 20% — curve is ratio-scaled
        });
      } else if (Components.isBreakerPair(comp)) {
        // Interlocked breaker pair: one CB curve per input breaker, settings
        // in the changeover's cb1_* / cb2_* props (see _devProps)
        for (const n of [1, 2]) {
          const p = this._coLegProps(comp, n);
          const label = comp.props?.[`input_${n}_label`];
          this.devices.push({
            id: `${id}__in_${n}`,
            coParent: id,
            coLeg: n,
            name: `${comp.props?.name || id} (${n === 1 ? 'I' : 'II'})${label ? ' ' + label : ''}`,
            deviceType: 'cb',
            color: this._nextColor(),
            visible: true,
            voltage_kv: this._resolveDeviceVoltage(id),
            cbParams: {
              cb_type: p.cb_type || 'acb',
              mcb_curve: p.mcb_curve || 'C',
              trip_rating_a: p.trip_rating_a || p.rated_current_a || 630,
              thermal_pickup: p.thermal_pickup || 1.0,
              magnetic_pickup: p.magnetic_pickup || 10,
              long_time_delay: p.long_time_delay || 10,
              short_time_pickup: p.short_time_pickup || 0,
              short_time_delay: p.short_time_delay || 0,
              instantaneous_pickup: p.instantaneous_pickup || 0,
              ...cbTripExtras(p),
            },
          });
        }
      } else if (comp.type === 'cb') {
        this.devices.push({
          id,
          name: comp.props?.name || id,
          deviceType: 'cb',
          color: this._nextColor(),
          visible: true,
          voltage_kv: this._resolveDeviceVoltage(id),
          cbParams: {
            cb_type: comp.props?.cb_type || 'mccb',
            mcb_curve: comp.props?.mcb_curve || 'C',
            trip_rating_a: comp.props?.trip_rating_a || comp.props?.rated_current_a || 630,
            thermal_pickup: comp.props?.thermal_pickup || 1.0,
            magnetic_pickup: comp.props?.magnetic_pickup || 10,
            long_time_delay: comp.props?.long_time_delay || 10,
            short_time_pickup: comp.props?.short_time_pickup || 0,
            short_time_delay: comp.props?.short_time_delay || 0,
            instantaneous_pickup: comp.props?.instantaneous_pickup || 0,
            ...cbTripExtras(comp.props),
          },
        });
        // Integral earth-fault (shunt-trip) release fed by a core-balance CT —
        // a relay-less 50N/51N. Modelled as a definite-time earth-fault relay
        // device so it plots and grades at the SLG current like any 50N/51N
        // element (it has no phase response, so it never touches 3-phase grading).
        const efCtId = comp.props?.ef_trip_ct;
        const efPickup = parseFloat(comp.props?.ef_pickup_a) || 0;
        if ((comp.props?.cb_type === 'mccb' || comp.props?.cb_type === 'acb')
            && efCtId && efPickup > 0) {
          const efCt = AppState.components.get(efCtId);
          this.devices.push({
            id: id + '__ef',
            efParent: id,
            name: (comp.props?.name || id) + ' E/F',
            deviceType: 'relay',
            relayType: '50N/51N',
            color: this._nextColor(),
            visible: true,
            voltage_kv: this._resolveDeviceVoltage(id),
            associated_ct: efCtId,
            trip_cb: null,   // trips its own breaker; not a separate CB pairing
            ctSat: efCt ? ctSaturationParams(efCt.props || {}) : null,
            curveName: 'Definite Time',
            pickup: efPickup,
            tds: parseFloat(comp.props?.ef_delay_s) || 0,
            instPickup: 0,
            instDelay: 0.05,
            directional: false,
            direction: null,
            charAngle: null,
          });
        }
      } else if (comp.type === 'transformer') {
        // Transformer thermal damage curve (ANSI/IEEE C57.109)
        const mva = comp.props?.rated_mva || 1;
        const hvKv = comp.props?.voltage_hv_kv || 11;
        const lvKv = comp.props?.voltage_lv_kv || 0.42;
        // Rated current on LV side (higher current side)
        const ratedA = (mva * 1000) / (Math.sqrt(3) * lvKv);
        if (ratedA > 0) {
          this.devices.push({
            id,
            name: (comp.props?.name || id) + ' (thermal)',
            deviceType: 'xfmr_thermal',
            color: this._nextColor(),
            visible: true,
            voltage_kv: lvKv,
            ratedA,
            mva,
            zPercent: comp.props?.z_percent || 8,
          });
        }
      } else if (comp.type === 'cable') {
        // Cable thermal damage curve (IEC 60364 adiabatic: I²t = k²S²)
        const sizeStr = comp.props?.standard_type || '';
        const stdCable = STANDARD_CABLES.find(c => c.id === sizeStr);
        const sizeMm2 = stdCable ? stdCable.size_mm2 : (comp.props?.size_mm2 || 0);
        const ratedAmps = comp.props?.rated_amps || (stdCable ? stdCable.rated_amps : 0);
        const conductor = stdCable ? stdCable.conductor : (comp.props?.conductor || 'Cu');
        if (ratedAmps > 0 && sizeMm2 > 0) {
          // k factor (IEC 60364-4-43 Table 43A): Cu XLPE=143, Cu PVC=115,
          // Al XLPE=94, Al PVC=76. [TC-L2] PVC above 300 mm² is 103 (Cu) /
          // 68 (Al) — its lower permitted final temperature (140 °C, not 160 °C).
          // A k entered in the TCC settings card (props.k_factor) wins; it
          // used to be saved but ignored on the next open.
          const insulation = stdCable ? stdCable.insulation : (comp.props?.insulation || 'XLPE');
          const bigPvc = insulation === 'PVC' && sizeMm2 > 300;
          let kFactor = 143; // Cu XLPE default
          if (conductor === 'Cu' && insulation === 'PVC') kFactor = bigPvc ? 103 : 115;
          else if (conductor === 'Al' && insulation === 'XLPE') kFactor = 94;
          else if (conductor === 'Al' && insulation === 'PVC') kFactor = bigPvc ? 68 : 76;
          const kProp = parseFloat(comp.props?.k_factor);
          if (kProp > 0) kFactor = kProp;
          this.devices.push({
            id,
            name: (comp.props?.name || id) + ' (thermal)',
            deviceType: 'cable_thermal',
            color: this._nextColor(),
            visible: true,
            voltage_kv: this._resolveDeviceVoltage(id),
            ratedAmps,
            sizeMm2,
            kFactor,
          });
        }
      } else if (comp.type === 'motor_induction' || comp.type === 'motor_synchronous') {
        // [PS-16/R3 Finding 14] Motor starting-current overlay — a LOAD
        // curve (like the damage curves), so relay-vs-motor-start
        // coordination can finally be verified graphically: the protection
        // must sit ABOVE the start curve (no nuisance trip during
        // acceleration) and BELOW the stall point.
        const p = comp.props || {};
        const isSync = comp.type === 'motor_synchronous';
        const vkv = parseFloat(p.voltage_kv) || this._resolveDeviceVoltage(id) || 0.4;
        const eff = parseFloat(p.efficiency) || 0.93;
        const pf = parseFloat(p.power_factor) || (isSync ? 0.9 : 0.85);
        const flcA = isSync
          ? (parseFloat(p.rated_kva) || 500) / (Math.sqrt(3) * vkv)
          : (parseFloat(p.rated_kw) || 200) / (Math.sqrt(3) * vkv * eff * pf);
        const lrc = parseFloat(p.locked_rotor_current) || 6;
        const method = p.starting_method || 'dol';
        // Starter current factors — mirror backend motor_starting.py. A soft
        // starter holds its own current limit (capped at LRC) — [MG8].
        const factor = ({ dol: 1.0, star_delta: 1 / 3, autotransformer: 0.64,
                          vfd: 0 })[method] ?? 1.0;
        const ssLim = parseFloat(p.ss_current_limit_xflc) || 3.5;
        // VFD ramps at ≈FLC — no inrush overlay worth plotting
        const iStartA = method === 'soft_starter' ? flcA * Math.min(ssLim, lrc)
          : (factor > 0 ? flcA * lrc * factor : flcA);
        const accelS = parseFloat(p.accel_time_s) || 5;
        const stallS = parseFloat(p.stall_time_hot_s) || 0;
        if (flcA > 0 && vkv > 0 && iStartA > flcA) {
          this.devices.push({
            id: id + '__start',
            name: (p.name || id) + ' (start)',
            deviceType: 'motor_start',
            color: this._nextColor(),
            visible: true,
            voltage_kv: vkv,
            flcA, iStartA, accelS, stallS,
            startMethod: method,
          });
        }
      }
    }
  },

  _nearestFuseRating(ratingA) {
    // Find closest gG fuse rating
    let best = null;
    let bestDist = Infinity;
    for (const r of FUSE_RATINGS_GG) {
      const dist = Math.abs(r - ratingA);
      if (dist < bestDist) { bestDist = dist; best = r; }
    }
    // Only accept if within 20% of a standard rating; otherwise the caller
    // falls back to a ratio-scaled curve at the actual rating
    if (best && Math.abs(best - ratingA) / ratingA < 0.2) return best;
    return null;
  },

  // ── Tab system: auto-group by voltage + custom tabs ──

  _buildTabs() {
    this.tabs = [];
    // "All" tab always first
    this.tabs.push({ id: 'all', name: 'All Devices', isVoltageTab: false, voltage_kv: null });

    // Collect unique voltages
    const voltages = new Set();
    for (const dev of this.devices) {
      if (dev.voltage_kv && dev.voltage_kv > 0) voltages.add(dev.voltage_kv);
    }

    // Sort voltages descending (HV first)
    const sorted = [...voltages].sort((a, b) => b - a);
    for (const v of sorted) {
      this.tabs.push({
        id: `v_${v}`,
        name: `${v} kV`,
        isVoltageTab: true,
        voltage_kv: v,
      });
    }

    // Assign devices to voltage tabs
    for (const dev of this.devices) {
      if (dev.voltage_kv) {
        dev.tabId = `v_${dev.voltage_kv}`;
      } else {
        dev.tabId = null; // shown in "All" only
      }
    }

    this.activeTabId = 'all';

    // Collect voltage options for reference selector
    this._voltageOptions = sorted;
    this._refMode = 'auto';
  },

  _getVisibleDevicesForTab() {
    const list = this.activeTabId === 'all'
      ? this.devices
      : this.devices.filter(d => d.tabId === this.activeTabId || d.tabId === null);
    const set = this._pathIdSet();
    return set ? list.filter(d => this._inPathView(d, set)) : list;
  },

  // ── Path view: only the devices between a source and the furthest grading point ──

  // SLD component id a device sits at on a path (a relay acts at the breaker it trips)
  _endpointCompId(dev) {
    if (!dev) return null;
    if (dev.deviceType === 'relay' || dev.deviceType === 'distance_relay') return dev.trip_cb || dev.associated_ct || dev.id;
    if (dev.coParent) return dev.id; // a changeover breaker is its own path node
    return String(dev.id).split('__')[0];
  },

  // Component ids on every source → endpoint path, or null when path view is off
  _pathIdSet() {
    if (!this._pathOnly) return null;
    const ep = this.devices[this._miniSLDEndpointDeviceIdx];
    if (!ep) return null;
    const key = `${this._miniSLDEndpointDeviceIdx}|${this.devices.length}|${AppState.wires.size}|${AppState.components.size}`;
    if (this._pathSetCache && this._pathSetCache.key === key) return this._pathSetCache.set;
    const target = this._endpointCompId(ep);
    const set = new Set();
    for (const path of this._buildMiniSLDPaths()) {
      const end = path.findIndex(n => n.compId === target);
      if (end >= 0) for (let k = 0; k <= end; k++) set.add(path[k].compId);
    }
    this._pathSetCache = { key, set: set.size ? set : null };
    return this._pathSetCache.set;
  },

  _inPathView(dev, set) {
    if (!set) return true;
    if (String(dev.id).startsWith('custom_')) return true; // user-added curves are never hidden by the path
    const base = dev.coParent ? dev.id : String(dev.id).split('__')[0];
    if (set.has(base)) return true;
    if (dev.deviceType === 'relay' || dev.deviceType === 'distance_relay') {
      return set.has(dev.trip_cb) || set.has(dev.associated_ct);
    }
    return false;
  },

  _setPathOnly(on) {
    this._pathOnly = !!on && this._miniSLDEndpointDeviceIdx >= 0;
    this._pathSetCache = null; this._pathNodeCache = null;
    if (this._pathOnly) {
      // Damage curves on the path are the point of the view — make sure they show
      const set = this._pathIdSet();
      for (const d of this.devices) {
        if ((d.deviceType === 'cable_thermal' || d.deviceType === 'xfmr_thermal') && set && this._inPathView(d, set)) d.visible = true;
      }
    }
    const btn = document.getElementById('btn-tcc-path-only');
    if (btn) { btn.classList.toggle('active', this._pathOnly); btn.setAttribute('aria-pressed', this._pathOnly ? 'true' : 'false'); }
    if (this._pathOnly) this.fitView();
    this._renderDeviceList();
    this._runCoordinationCheck();
    this.render();
  },

  // Big diagrams start readable: damage limits and motor-start profiles stay hidden
  // until asked for (devices the user already toggled keep their saved state)
  _applyLargeNetworkDefaults() {
    if (this.devices.length <= 14) return;
    for (const d of this.devices) {
      if (this._savedDisplayState[d.id]) continue;
      if (d.deviceType === 'cable_thermal' || d.deviceType === 'xfmr_thermal' || d.deviceType === 'motor_start') d.visible = false;
    }
  },

  // ── Voltage reference scaling ──

  _scaleCurrent(amps, dev) {
    if (!this.referenceVoltage || !dev || !dev.voltage_kv) return amps;
    // Refer current to reference voltage: I_ref = I_actual × (V_actual / V_ref)
    return amps * (dev.voltage_kv / this.referenceVoltage);
  },

  _scaleCurrentInverse(amps, dev) {
    // Inverse: from reference voltage back to device voltage
    if (!this.referenceVoltage || !dev || !dev.voltage_kv) return amps;
    return amps * (this.referenceVoltage / dev.voltage_kv);
  },

  // ── Coordinate mapping (log-log) ──

  _currentToX(amps) {
    const logMin = Math.log10(this.currentMin);
    const logMax = Math.log10(this.currentMax);
    const logVal = Math.log10(Math.max(amps, this.currentMin));
    return this.plotLeft + (logVal - logMin) / (logMax - logMin) * this.plotWidth;
  },

  _timeToY(seconds) {
    const logMin = Math.log10(this.timeMin);
    const logMax = Math.log10(this.timeMax);
    const logVal = Math.log10(Math.max(seconds, this.timeMin));
    // Y is inverted (top = max time, bottom = min time)... actually TCC convention:
    // top = long time, bottom = short time, so top=max, bottom=min
    return this.plotTop + (1 - (logVal - logMin) / (logMax - logMin)) * this.plotHeight;
  },

  _xToCurrent(x) {
    const logMin = Math.log10(this.currentMin);
    const logMax = Math.log10(this.currentMax);
    const frac = (x - this.plotLeft) / this.plotWidth;
    return Math.pow(10, logMin + frac * (logMax - logMin));
  },

  _yToTime(y) {
    const logMin = Math.log10(this.timeMin);
    const logMax = Math.log10(this.timeMax);
    const frac = 1 - (y - this.plotTop) / this.plotHeight;
    return Math.pow(10, logMin + frac * (logMax - logMin));
  },

  // ── Rendering ──

  // The chart as a printed sheet at a fixed size, whatever the window: exports use it so
  // every PNG / PDF page has the header and title block. Returns a PNG data URL.
  SHEET_SIZE: { w: 1188, h: 1680 }, // A3 portrait at 4 px/mm
  renderSheetDataURL() {
    if (!this.canvas) return '';
    const real = this.canvas, realCtx = this.ctx;
    const off = document.createElement('canvas');
    const { w, h } = this.SHEET_SIZE;
    this.canvas = off;
    this.ctx = off.getContext('2d');
    const tip = this._tooltip, ftip = this._faultTip;
    this._tooltip = null; this._faultTip = null;
    this._sheetExport = true;
    try {
      this.render({ w, h, dpr: 1.5 });
      return off.toDataURL('image/png');
    } finally {
      this._sheetExport = false;
      this.canvas = real; this.ctx = realCtx;
      this._tooltip = tip; this._faultTip = ftip;
      this.render(); // put the on-screen plot geometry (hit-testing) back
    }
  },

  render(size) {
    if (!this.canvas || !this.ctx) return;

    const container = this.canvas.parentElement;
    const dpr = size ? size.dpr : (window.devicePixelRatio || 1);
    const w = size ? size.w : container.clientWidth;
    const h = size ? size.h : container.clientHeight;

    this.canvas.width = w * dpr;
    this.canvas.height = h * dpr;
    this.canvas.style.width = w + 'px';
    this.canvas.style.height = h + 'px';

    const ctx = this.ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Background
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    if (w < 120 || h < 100) return; // hidden or collapsed: nothing sensible to draw

    if (this.compareMode && this.compareTabId) {
      // ── Comparison mode: two charts side-by-side ──
      this._renderCompareMode(ctx, w, h);
    } else {
      // ── Normal single-chart mode ──
      this._renderSingleChart(ctx, w, h, this.activeTabId);
    }
    if (size) return;

    if (this._cursor) this._renderCursorPanel();
    this._updateViewBar();

    const range = document.getElementById('tcc-view-range');
    if (range) {
      const f = (v, u) => this._formatValue(Number(v.toPrecision(3)), u);
      range.textContent = `${f(this.currentMin, 'A')} \u2013 ${f(this.currentMax, 'A')}` +
        ` \u00B7 ${f(this.timeMin, 's')} \u2013 ${f(this.timeMax, 's')}`;
    }
  },

  // Narrow charts (compact mode, compare halves on small screens) keep the plain axes.
  // Wider ones are drawn as a sheet: the "Amps × 10ⁿ … Plot Ref. kV" header above and
  // below, time ticks and "Seconds" on both sides and, with `titleBlock`, a title block.
  _plotMargins(cw, h, titleBlock) {
    // Phones and compare halves keep the plain axes; a portrait sheet column (≥ 440 px) is a sheet
    if (cw < 440 || h < 260) return { left: 44, top: 12, right: 10, bottom: 26, narrow: true };
    return { left: 66, top: 36, right: 58, bottom: 38 + (titleBlock ? this.TITLE_BLOCK_H + 8 : 0), narrow: false };
  },

  TITLE_BLOCK_H: 40,

  // Current-axis multiplier exponent n ("Amps X 10ⁿ"): the lowest current on the axis
  // reads as a fraction (.5 for 50 A at ×100), like a printed ETAP sheet
  _ampsExp() {
    if (this._narrowPlot || !(this.currentMin >= 10)) return 0;
    return Math.max(0, Math.floor(Math.log10(this.currentMin) + 1e-9));
  },

  _fmtAxisAmps(val, n) {
    const v = Number((val / Math.pow(10, n)).toPrecision(6));
    if (v >= 1000) return Number((v / 1000).toPrecision(6)) + 'K';
    return String(v).replace(/^0\./, '.');
  },

  // "Amps X 100   <name>   (Nom. kV=6.6, Plot Ref. kV=6.6)"
  _sheetHeaderText(tabId) {
    const n = this._ampsExp();
    const sup = String(n).split('').map(c => '\u2070\u00B9\u00B2\u00B3\u2074\u2075\u2076\u2077\u2078\u2079'[c]).join('');
    const mult = n === 0 ? 'Amps' : n <= 3 ? `Amps X ${Math.pow(10, n)}` : `Amps X 10${sup}`;
    const tab = this.tabs.find(t => t.id === tabId);
    const ep = this.devices[this._miniSLDEndpointDeviceIdx];
    const name = ep ? ep.name : (tab ? tab.name : '');
    const nom = (ep && ep.voltage_kv) || (tab && tab.voltage_kv) || null;
    const ref = this.referenceVoltage;
    const parts = [];
    if (nom) parts.push(`Nom. kV=${nom}`);
    parts.push(ref ? `Plot Ref. kV=${ref}` : 'device amps, no kV scaling');
    return `${mult}   ${name}   (${parts.join(', ')})`;
  },

  // Bottom title block: project | view name | revision, date, engineer
  _drawTitleBlock(ctx, x, y, w, h, tabId) {
    const pd = AppState.projectDetails || {};
    const view = this._activeView();
    const tab = this.tabs.find(t => t.id === tabId);
    const title = view ? view.name : `Unsaved view${tab && tab.id !== 'all' ? ' \u2014 ' + tab.name : ''}`;
    const today = new Date();
    const date = pd.date || `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    const cells = [
      { w: 0.3, lines: [AppState.projectName || 'Untitled project', [pd.projectNumber, pd.client].filter(Boolean).join(' \u00B7 ')] },
      { w: 0.4, lines: [title, 'Time-current characteristic'], bold: true },
      { w: 0.3, lines: [[pd.revisionNumber ? 'Rev ' + pd.revisionNumber : '', date].filter(Boolean).join(' \u00B7 '), pd.engineerName ? 'Engineer: ' + pd.engineerName : ''] },
    ];
    ctx.save();
    ctx.strokeStyle = '#555';
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
    let cx = x;
    cells.forEach((c, i) => {
      const cw = w * c.w;
      if (i > 0) { ctx.beginPath(); ctx.moveTo(Math.round(cx) + 0.5, y); ctx.lineTo(Math.round(cx) + 0.5, y + h); ctx.stroke(); }
      ctx.beginPath(); ctx.rect(cx + 4, y, cw - 8, h); ctx.save(); ctx.clip();
      ctx.textAlign = 'center';
      ctx.fillStyle = '#222';
      ctx.font = (c.bold ? 'bold 12px' : '11px') + ' -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.fillText(c.lines[0] || '', cx + cw / 2, y + h / 2 - 3);
      ctx.fillStyle = '#666';
      ctx.font = '10px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.fillText(c.lines[1] || '', cx + cw / 2, y + h / 2 + 11);
      ctx.restore();
      cx += cw;
    });
    ctx.restore();
  },

  _renderSingleChart(ctx, w, h, tabId, offsetX, chartWidth) {
    const ox = offsetX || 0;
    const cw = chartWidth || w;

    // Compute plot area (tighter margins, no axis titles on narrow charts)
    const titleBlock = !(this.compareMode && this.compareTabId) && h >= 380;
    const m = this._plotMargins(cw, h, titleBlock);
    this._narrowPlot = m.narrow;
    // An exported sheet carries the one-line left of the plot, as the screen has it beside the chart
    const oneLineW = this._sheetExport && !m.narrow && !(this.compareMode && this.compareTabId) ? this.ONE_LINE_W : 0;
    m.left += oneLineW;
    this._faultEntries = this._faultEntriesNow();
    this.plotLeft = ox + m.left;
    this.plotTop = m.top;
    this.plotRight = ox + cw - m.right;
    this.plotBottom = h - m.bottom;
    this.plotWidth = this.plotRight - this.plotLeft;
    this.plotHeight = this.plotBottom - this.plotTop;

    this._drawGrid(ctx);
    this._drawAxes(ctx);

    // Draw each device curve (filtered by tab)
    this._labelRects = [];
    this._pendingCallouts = [];
    this._curveHandles = [];
    const savedTabId = this.activeTabId;
    this.activeTabId = tabId;
    const tabDevices = this._getVisibleDevicesForTab();

    // Keep curves, handles and markers inside the plot when zoomed in
    ctx.save();
    ctx.beginPath();
    ctx.rect(this.plotLeft, this.plotTop, this.plotWidth, this.plotHeight);
    ctx.clip();

    // Dim non-selected curves when a device is selected
    const selIdx = this.selectedDeviceIndex;
    const hasSelection = selIdx >= 0 && selIdx < this.devices.length;
    const single = !(this.compareMode && this.compareTabId);
    const focusRow = single ? this._focusRow() : null;
    // Busy = more curves than can be read at once: quieter defaults (no labels or handles
    // except for the selected / hovered curve, harder dimming)
    this._busy = tabDevices.filter(d => d.visible).length > 8;
    const hoverIdx = this._busy ? this._hoverDevIdx : -1;

    for (const dev of tabDevices) {
      if (!dev.visible) continue;
      const isSelected = this.devices.indexOf(dev) === selIdx;
      if (focusRow) ctx.globalAlpha = (dev === focusRow.up || dev === focusRow.down) ? 1.0 : 0.25;
      else if (hasSelection) ctx.globalAlpha = isSelected ? 1.0 : (this._busy ? 0.13 : 0.3);
      else if (hoverIdx >= 0) ctx.globalAlpha = this.devices.indexOf(dev) === hoverIdx ? 1.0 : 0.3;
      else ctx.globalAlpha = 1.0;
      if (dev.deviceType === 'relay') this._drawRelayCurve(ctx, dev);
      else if (dev.deviceType === 'distance_relay') this._drawDistanceRelayCurve(ctx, dev);
      else if (dev.deviceType === 'fuse') this._drawFuseCurve(ctx, dev);
      else if (dev.deviceType === 'cb') this._drawCBCurve(ctx, dev);
      else if (dev.deviceType === 'xfmr_thermal') this._drawXfmrThermal(ctx, dev);
      else if (dev.deviceType === 'cable_thermal') this._drawCableThermal(ctx, dev);
      else if (dev.deviceType === 'custom_curve') this._drawCustomCurve(ctx, dev);
      else if (dev.deviceType === 'motor_start') this._drawMotorStartCurve(ctx, dev);
    }
    ctx.globalAlpha = 1.0;
    this.activeTabId = savedTabId;

    // Draw interactive curve handles (busy chart: only the selected device's)
    if (this._busy) this._curveHandles = this._curveHandles.filter(h => h.devIndex === selIdx);
    this._drawCurveHandles(ctx);

    // Draw fault current markers
    this._drawFaultMarkers(ctx);

    // Settings callouts (Labels: boxes)
    this._drawCallouts(ctx);

    // Auto-coordinate preview: previous curves as faint dashes, pair margin band, pinned cursor
    if (single) {
      this._drawPreviewGhosts(ctx, tabDevices);
      if (focusRow) this._drawMarginBand(ctx, focusRow);
      this._drawCursor(ctx, tabDevices);
    }
    ctx.restore();
    if (single) this._drawFaultArrows(ctx); else this._faultTicks = [];
    if (single && this._cursor) this._drawCursorLabel(ctx);

    // Draw mho characteristic inset for distance relays
    this._drawMhoInset(ctx, tabDevices);

    // Draw tooltip
    if (this._tooltip) {
      this._drawTooltip(ctx, this._tooltip);
    }
    if (this._faultTip && single) this._drawFaultTip(ctx, this._faultTip);

    // Sheet frame (the modal header already says what this is on a narrow chart)
    if (this._narrowPlot) return;
    const savedTab = this.activeTabId;
    this.activeTabId = tabId; // auto plot ref. kV follows the chart's own tab
    const head = this._sheetHeaderText(tabId);
    this.activeTabId = savedTab;
    ctx.fillStyle = '#222';
    ctx.font = '12px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.textAlign = 'center';
    const mid = (this.plotLeft + this.plotRight) / 2;
    ctx.fillText(head, mid, 13);
    ctx.fillText(head, mid, this.plotBottom + 31);
    if (titleBlock) {
      this._drawTitleBlock(ctx, ox + 8, this.plotBottom + 40, cw - 16, this.TITLE_BLOCK_H, tabId);
    }
    if (oneLineW) this._drawOneLineCanvas(ctx, ox + 8, this.plotTop, oneLineW - 16, this.plotHeight);
  },

  _renderCompareMode(ctx, w, h) {
    const halfW = Math.floor(w / 2);

    // Draw divider line
    ctx.strokeStyle = '#999';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(halfW, 0);
    ctx.lineTo(halfW, h);
    ctx.stroke();

    // Left chart: active tab
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, halfW, h);
    ctx.clip();
    this._renderSingleChart(ctx, w, h, this.activeTabId, 0, halfW);
    ctx.restore();

    // Right chart: compare tab
    ctx.save();
    ctx.beginPath();
    ctx.rect(halfW, 0, halfW, h);
    ctx.clip();
    this._renderSingleChart(ctx, w, h, this.compareTabId, halfW, halfW);
    ctx.restore();

    // Compare label
    ctx.fillStyle = '#555';
    ctx.font = '10px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.textAlign = 'center';
    const leftTab = this.tabs.find(t => t.id === this.activeTabId);
    const rightTab = this.tabs.find(t => t.id === this.compareTabId);
    ctx.fillText(leftTab?.name || 'Left', halfW / 2, h - 5);
    ctx.fillText(rightTab?.name || 'Right', halfW + halfW / 2, h - 5);
  },

  _drawGrid(ctx) {
    ctx.strokeStyle = '#e8e8e8';
    ctx.lineWidth = 0.5;

    // Vertical grid (current)
    const logCMin = Math.log10(this.currentMin);
    const logCMax = Math.log10(this.currentMax);
    for (let decade = Math.floor(logCMin); decade <= Math.ceil(logCMax); decade++) {
      for (let sub = 1; sub <= 9; sub++) {
        const val = sub * Math.pow(10, decade);
        if (val < this.currentMin || val > this.currentMax) continue;
        const x = this._currentToX(val);
        ctx.strokeStyle = sub === 1 ? '#ccc' : '#e8e8e8';
        ctx.lineWidth = sub === 1 ? 0.8 : 0.4;
        ctx.beginPath();
        ctx.moveTo(x, this.plotTop);
        ctx.lineTo(x, this.plotBottom);
        ctx.stroke();
      }
    }

    // Horizontal grid (time)
    const logTMin = Math.log10(this.timeMin);
    const logTMax = Math.log10(this.timeMax);
    for (let decade = Math.floor(logTMin); decade <= Math.ceil(logTMax); decade++) {
      for (let sub = 1; sub <= 9; sub++) {
        const val = sub * Math.pow(10, decade);
        if (val < this.timeMin || val > this.timeMax) continue;
        const y = this._timeToY(val);
        ctx.strokeStyle = sub === 1 ? '#ccc' : '#e8e8e8';
        ctx.lineWidth = sub === 1 ? 0.8 : 0.4;
        ctx.beginPath();
        ctx.moveTo(this.plotLeft, y);
        ctx.lineTo(this.plotRight, y);
        ctx.stroke();
      }
    }
  },

  _drawAxes(ctx) {
    // Plot border
    ctx.strokeStyle = '#999';
    ctx.lineWidth = 1;
    ctx.strokeRect(this.plotLeft, this.plotTop, this.plotWidth, this.plotHeight);

    ctx.fillStyle = '#555';
    const tickFont = (this._narrowPlot ? 11 : 10) + 'px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.font = tickFont;

    // X axis labels (current) — add 2/5 (or every digit) when zoomed in. A sheet prints
    // them top and bottom, scaled by the "Amps X 10ⁿ" multiplier in its header.
    const sheet = !this._narrowPlot;
    const n = this._ampsExp();
    const topY = this.plotTop - 4;
    ctx.textAlign = 'center';
    const cSpan = Math.log10(this.currentMax / this.currentMin);
    const subs = this._labelSubs(cSpan);
    let lastX = -Infinity;
    for (const val of this._axisTicks(this.currentMin, this.currentMax, subs)) {
      const x = this._currentToX(val);
      if (x - lastX < (sheet ? 26 : 34)) continue; // skip labels that would overlap
      lastX = x;
      if (!sheet) { ctx.fillText(this._formatValue(val, 'A'), x, this.plotBottom + 14); continue; }
      const t = this._fmtAxisAmps(val, n);
      ctx.fillText(t, x, this.plotBottom + 14);
      ctx.fillText(t, x, topY);
    }

    // Y axis labels (time); a sheet labels both sides, with plain numbers like the printed form
    ctx.font = tickFont;
    const tSpan = Math.log10(this.timeMax / this.timeMin);
    let lastY = Infinity;
    for (const val of this._axisTicks(this.timeMin, this.timeMax, this._labelSubs(tSpan))) {
      const y = this._timeToY(val);
      if (lastY - y < 14) continue;
      lastY = y;
      if (!sheet) { ctx.textAlign = 'right'; ctx.fillText(this._formatValue(val, 's'), this.plotLeft - 6, y + 3); continue; }
      const t = this._fmtSeconds(val);
      ctx.textAlign = 'right'; ctx.fillText(t, this.plotLeft - 6, y + 3);
      ctx.textAlign = 'left'; ctx.fillText(t, this.plotRight + 6, y + 3);
    }

    // "Seconds" both sides (the x-axis title is in the sheet header)
    if (!sheet) return;
    ctx.font = '11px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.textAlign = 'center';
    const midY = (this.plotTop + this.plotBottom) / 2;
    for (const [x, a] of [[this.plotLeft - 54, -Math.PI / 2], [this.plotRight + 48, Math.PI / 2]]) {
      ctx.save();
      ctx.translate(x, midY);
      ctx.rotate(a);
      ctx.fillText('Seconds', 0, 0);
      ctx.restore();
    }
  },

  // Time tick label on a sheet: 1K, 100, 3, .5, .03 (no unit — the axis says Seconds)
  _fmtSeconds(val) {
    const v = Number(val.toPrecision(6));
    if (v >= 1000) return Number((v / 1000).toPrecision(6)) + 'K';
    return String(v).replace(/^0\./, '.');
  },

  // Which mantissas get a tick label: decades only when zoomed out, more as the view narrows
  _labelSubs(spanDecades) {
    if (spanDecades <= 1.2) return [1, 2, 3, 4, 5, 6, 7, 8, 9];
    if (spanDecades <= 3) return [1, 2, 5];
    return [1];
  },

  // Ascending tick values within [min, max] for the given mantissas
  _axisTicks(min, max, subs) {
    const out = [];
    for (let d = Math.floor(Math.log10(min)); d <= Math.ceil(Math.log10(max)); d++) {
      for (const m of subs) {
        const v = Number((m * Math.pow(10, d)).toPrecision(12));
        if (v >= min * 0.9999 && v <= max * 1.0001) out.push(v);
      }
    }
    return out;
  },

  _formatValue(val, unit) {
    val = Number(val.toPrecision(6));
    if (val >= 1000) return (val / 1000) + 'k' + unit;
    if (val >= 1) return val + unit;
    if (val >= 0.001) return Number((val * 1000).toPrecision(3)) + 'ms';
    return Number((val * 1000).toPrecision(2)) + 'ms';
  },

  // ── ETAP-style bands and markers ──

  // Breaker opening time added on top of a relay's operate time for its band —
  // the same 80 ms (3–5 cycle breaker) arc flash adds to a relay-tripped
  // breaker (backend/analysis/arcflash.py _BREAKER_OPENING_TIME_S)
  RELAY_BREAKER_OPENING_S: 0.08,
  // Fuse total clearing taken as 1.2 × pre-arcing, as the coordination check does
  FUSE_CLEARING_FACTOR: 1.2,

  _hatchPatterns: new WeakMap(),

  // A diagonal hatch (or cross-hatch) fill in the device's colour, one tile per context
  _hatch(ctx, color, cross) {
    let byKey = this._hatchPatterns.get(ctx);
    if (!byKey) { byKey = new Map(); this._hatchPatterns.set(ctx, byKey); }
    const key = color + (cross ? '|x' : '|/');
    if (byKey.has(key)) return byKey.get(key);
    const n = 7;
    const tile = document.createElement('canvas');
    tile.width = n; tile.height = n;
    const t = tile.getContext('2d');
    t.strokeStyle = color;
    t.lineWidth = 1;
    t.beginPath();
    t.moveTo(-1, n + 1); t.lineTo(n + 1, -1);
    t.moveTo(-1, 1); t.lineTo(1, -1);
    t.moveTo(n - 1, n + 1); t.lineTo(n + 1, n - 1);
    if (cross) {
      t.moveTo(-1, -1); t.lineTo(n + 1, n + 1);
      t.moveTo(n - 1, -1); t.lineTo(n + 1, 1);
      t.moveTo(-1, n - 1); t.lineTo(1, n + 1);
    }
    t.stroke();
    const pat = ctx.createPattern(tile, 'repeat');
    byKey.set(key, pat);
    return pat;
  },

  // Fill the band between a device's fastest and slowest time with a light tint
  // and its hatch. `pts`: [{ x, tFast, tSlow }] in ascending current.
  _drawHatchedBand(ctx, dev, pts, cross) {
    if (!pts || pts.length < 2) return;
    const clampT = (t) => Math.min(Math.max(t, this.timeMin), this.timeMax);
    const xl = (x) => Math.min(Math.max(x, this.plotLeft), this.plotRight);
    const a = ctx.globalAlpha;
    ctx.save();
    ctx.beginPath();
    pts.forEach((s, i) => { const x = xl(s.x), y = this._timeToY(clampT(s.tSlow)); if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); });
    for (let i = pts.length - 1; i >= 0; i--) ctx.lineTo(xl(pts[i].x), this._timeToY(clampT(pts[i].tFast)));
    ctx.closePath();
    ctx.globalAlpha = a * 0.1;
    ctx.fillStyle = dev.color;
    ctx.fill();
    ctx.globalAlpha = a * 0.75;
    ctx.fillStyle = this._hatch(ctx, dev.color, cross);
    ctx.fill();
    ctx.restore();
  },

  // One edge of a band as a polyline, lifting the pen where it leaves the plot
  _strokeBandEdge(ctx, pts, key, width) {
    ctx.lineWidth = width;
    ctx.beginPath();
    let pen = false;
    for (const s of pts) {
      const t = s[key];
      if (!isFinite(t) || t < this.timeMin || t > this.timeMax || s.x < this.plotLeft || s.x > this.plotRight) { pen = false; continue; }
      const y = this._timeToY(t);
      if (!pen) { ctx.moveTo(s.x, y); pen = true; } else ctx.lineTo(s.x, y);
    }
    ctx.stroke();
  },

  // A rating drawn as a full-height line with its name along it (FLA, cable ampacity)
  _drawRatingLine(ctx, dev, displayAmps, text) {
    const x = this._currentToX(displayAmps);
    if (x < this.plotLeft || x > this.plotRight) return;
    const a = ctx.globalAlpha;
    ctx.save();
    ctx.strokeStyle = dev.color;
    ctx.lineWidth = 1.5;
    ctx.globalAlpha = a * 0.85;
    ctx.beginPath();
    ctx.moveTo(x, this.plotTop);
    ctx.lineTo(x, this.plotBottom);
    ctx.stroke();
    ctx.globalAlpha = a;
    ctx.translate(x + 3, this.plotTop + 6);
    ctx.rotate(Math.PI / 2);
    ctx.font = '600 9px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.textAlign = 'left';
    const w = ctx.measureText(text).width;
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.fillRect(-2, -10, w + 4, 12);
    ctx.fillStyle = dev.color;
    ctx.fillText(text, 0, -1);
    ctx.restore();
  },

  // A point a protection curve must clear (inrush) or stay under (withstand):
  // a ring with a dot, labelled in a small box
  _drawPointMarker(ctx, dev, displayAmps, t, text) {
    const x = this._currentToX(displayAmps), y = this._timeToY(t);
    if (x < this.plotLeft || x > this.plotRight || y < this.plotTop || y > this.plotBottom) return;
    ctx.save();
    ctx.strokeStyle = dev.color;
    ctx.fillStyle = '#fff';
    ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(x, y, 5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.fillStyle = dev.color;
    ctx.beginPath(); ctx.arc(x, y, 1.8, 0, Math.PI * 2); ctx.fill();
    ctx.font = '600 9px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.textAlign = 'left';
    const w = ctx.measureText(text).width;
    const bx = Math.min(x + 9, this.plotRight - w - 8), by = y - 7;
    ctx.fillStyle = 'rgba(255,255,255,0.9)';
    ctx.fillRect(bx, by, w + 6, 13);
    ctx.lineWidth = 1;
    ctx.strokeRect(bx + 0.5, by + 0.5, w + 5, 12);
    ctx.fillStyle = dev.color;
    ctx.fillText(text, bx + 3, by + 9.5);
    ctx.restore();
  },

  // Relay: a cross-hatched band from the operate time to the time its breaker has
  // opened (+ RELAY_BREAKER_OPENING_S) — the inverse curve, then the instantaneous
  // element's definite time above its pickup
  _drawRelayCurve(ctx, dev) {
    const hasInst = dev.instPickup > 0;
    const instT = Math.max(dev.instDelay ?? 0.05, this.timeMin);
    const tAt = (I) => {
      let t = idmtTripTime(dev.curveName, I / dev.pickup, dev.tds, dev.idmtMax);
      if (!(t > 0) || !isFinite(t)) t = Infinity;
      if (hasInst && I >= dev.instPickup) t = Math.min(t, instT);
      return t;
    };
    const iStart = dev.pickup * 1.05; // just above pickup
    let iEnd = this._scaleCurrentInverse(this.currentMax, dev);
    if (!hasInst) iEnd = Math.min(iEnd, dev.pickup * 100);
    if (iEnd > iStart) {
      const cur = new Set();
      const N = 500;
      for (let i = 0; i <= N; i++) cur.add(Math.pow(10, Math.log10(iStart) + (Math.log10(iEnd) - Math.log10(iStart)) * (i / N)));
      if (hasInst && dev.instPickup > iStart && dev.instPickup < iEnd) { cur.add(dev.instPickup * 0.99995); cur.add(dev.instPickup); }
      const open = this.RELAY_BREAKER_OPENING_S;
      const pts = [...cur].sort((a, b) => a - b).map(I => {
        const t = tAt(I);
        return { x: this._currentToX(this._scaleCurrent(I, dev)), tFast: t, tSlow: t + open };
      }).filter(p => isFinite(p.tFast));
      this._drawHatchedBand(ctx, dev, pts, true);
      ctx.strokeStyle = dev.color;
      this._strokeBandEdge(ctx, pts, 'tSlow', 1);
      this._strokeBandEdge(ctx, pts, 'tFast', 2);
    }

    // Draw pickup line (vertical dashed line at pickup current)
    const alpha0 = ctx.globalAlpha;
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = dev.color;
    ctx.lineWidth = 1;
    ctx.globalAlpha = alpha0 * 0.5;
    const px = this._currentToX(this._scaleCurrent(dev.pickup, dev));
    if (px >= this.plotLeft && px <= this.plotRight) {
      ctx.beginPath();
      ctx.moveTo(px, this.plotTop);
      ctx.lineTo(px, this.plotBottom);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.globalAlpha = alpha0;

    // Label (with direction suffix for 67 relays)
    const labelI = dev.pickup * 3;
    const labelT = idmtTripTime(dev.curveName, 3, dev.tds, dev.idmtMax);
    if (isFinite(labelT) && labelT > this.timeMin && labelT < this.timeMax) {
      let labelText = dev.name;
      if (dev.directional) {
        const dirArrow = dev.direction === 'reverse' ? '\u2190' : '\u2192';
        labelText += ` (67${dirArrow})`;
      }
      this._drawLabel(ctx, dev, this._currentToX(this._scaleCurrent(labelI, dev)), this._timeToY(labelT), labelText);
    }

    // Directional arrow indicator on the curve for 67 relays
    if (dev.directional) {
      this._drawDirectionalIndicator(ctx, dev);
    }

    // ── CT Saturation curve (dashed) ──
    // Shows how CT saturation increases relay operating time at high currents
    if (dev.ctSat && dev.ctSat.iSatPrimary < Infinity) {
      this._drawRelaySaturationCurve(ctx, dev);
    }

    // Register drag handles
    this._registerRelayHandles(dev);
  },

  /**
   * Draw the CT-saturated relay curve as a dashed line.
   * Above the CT saturation point, the relay sees reduced current,
   * so its operating time increases.
   */
  _drawRelaySaturationCurve(ctx, dev) {
    const sat = dev.ctSat;
    const iSatPri = sat.iSatPrimary;

    // Only draw if saturation onset is within the plotted range
    const satX = this._currentToX(this._scaleCurrent(iSatPri, dev));
    if (satX > this.plotRight) return; // saturation beyond plot range

    ctx.save();
    ctx.strokeStyle = dev.color;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([6, 4]);
    ctx.globalAlpha = 0.7;
    ctx.beginPath();

    let started = false;
    // Draw from saturation onset to max current
    const iStart = iSatPri;
    const iEnd = Math.min(dev.pickup * 200, this._scaleCurrentInverse(this.currentMax, dev));
    const steps = 200;

    for (let i = 0; i <= steps; i++) {
      const logI = Math.log10(iStart) + (Math.log10(iEnd) - Math.log10(iStart)) * (i / steps);
      const actualCurrent = Math.pow(10, logI); // actual primary amps
      const effectiveCurrent = ctEffectiveCurrent(actualCurrent, sat);
      const M = effectiveCurrent / dev.pickup;
      let t = idmtTripTime(dev.curveName, M, dev.tds, dev.idmtMax);
      // Instantaneous element operates on the (saturated) relay-seen current
      if (dev.instPickup > 0 && effectiveCurrent >= dev.instPickup) {
        t = Math.min(t, dev.instDelay ?? 0.05);
      }

      if (t <= 0 || !isFinite(t) || t > this.timeMax || t < this.timeMin) continue;

      // Plot at the ACTUAL current position (x) but the SATURATED time (y)
      const x = this._currentToX(this._scaleCurrent(actualCurrent, dev));
      const y = this._timeToY(t);

      if (x < this.plotLeft || x > this.plotRight || y < this.plotTop || y > this.plotBottom) continue;

      if (!started) { ctx.moveTo(x, y); started = true; }
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // Draw CT saturation onset marker (vertical dotted line)
    if (satX >= this.plotLeft && satX <= this.plotRight) {
      ctx.setLineDash([2, 3]);
      ctx.lineWidth = 1;
      ctx.globalAlpha = 0.4;
      ctx.beginPath();
      ctx.moveTo(satX, this.plotTop);
      ctx.lineTo(satX, this.plotBottom);
      ctx.stroke();

      // Label the saturation onset
      ctx.setLineDash([]);
      ctx.globalAlpha = 0.6;
      ctx.font = '9px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.fillStyle = dev.color;
      ctx.textAlign = 'center';
      ctx.fillText(`CT sat ~${Math.round(iSatPri)}A (approx.)`, satX, this.plotTop + 12);
    }

    ctx.restore();
  },

  /**
   * Draw directional arrow indicators along the relay curve for 67 relays.
   * Forward: rightward arrows (→), Reverse: leftward arrows (←)
   */
  _drawDirectionalIndicator(ctx, dev) {
    ctx.save();
    ctx.fillStyle = dev.color;
    ctx.globalAlpha = 0.7;

    // Place arrow indicators at a few current multiples along the curve
    const multiples = [2, 5, 15];
    const arrowSize = 5;
    const isForward = dev.direction !== 'reverse';

    for (const m of multiples) {
      const current = dev.pickup * m;
      const t = idmtTripTime(dev.curveName, m, dev.tds, dev.idmtMax);
      if (!isFinite(t) || t <= 0 || t > this.timeMax || t < this.timeMin) continue;

      const x = this._currentToX(this._scaleCurrent(current, dev));
      const y = this._timeToY(t);
      if (x < this.plotLeft + 10 || x > this.plotRight - 10 || y < this.plotTop || y > this.plotBottom) continue;

      // Draw a small triangle arrow
      ctx.beginPath();
      if (isForward) {
        // Right-pointing arrow (forward = towards load = increasing current on TCC)
        ctx.moveTo(x + arrowSize, y);
        ctx.lineTo(x - arrowSize, y - arrowSize);
        ctx.lineTo(x - arrowSize, y + arrowSize);
      } else {
        // Left-pointing arrow (reverse = towards source)
        ctx.moveTo(x - arrowSize, y);
        ctx.lineTo(x + arrowSize, y - arrowSize);
        ctx.lineTo(x + arrowSize, y + arrowSize);
      }
      ctx.closePath();
      ctx.fill();
    }

    ctx.restore();
  },

  _drawDistanceRelayCurve(ctx, dev) {
    const zones = dev.zones; // sorted by pickup_a descending (Z1 highest current first)
    if (!zones || zones.length === 0) return;

    const sc = (amps) => this._scaleCurrent(amps, dev);

    // Draw each zone as a stepped characteristic:
    // Horizontal line at zone delay, vertical drop between zones
    ctx.strokeStyle = dev.color;
    ctx.lineWidth = 2.5;

    // Collect the step points: each zone has a pickup current and delay
    // The curve is a staircase from high current (Z1) to low current (Z3)
    const steps = []; // { current_a, time_s, name }
    for (const z of zones) {
      steps.push({ current_a: z.pickup_a, time_s: Math.max(z.delay_s, 0.001), name: z.name });
    }

    // Draw the stepped curve
    ctx.beginPath();
    let started = false;

    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      const xStep = this._currentToX(sc(step.current_a));
      const yStep = this._timeToY(step.time_s);

      if (xStep < this.plotLeft || xStep > this.plotRight) continue;
      if (yStep < this.plotTop || yStep > this.plotBottom) continue;

      if (!started) {
        // Start: horizontal line from right edge to Z1 pickup
        const xRight = Math.min(this.plotRight, this._currentToX(sc(step.current_a * 10)));
        ctx.moveTo(xRight, yStep);
        ctx.lineTo(xStep, yStep);
        started = true;
      } else {
        // Vertical drop from previous zone delay to this zone delay
        ctx.lineTo(xStep, yStep);
        // Horizontal line at this zone delay extending to the left
      }

      // Extend horizontal line to the next zone's pickup (or to minimum current)
      if (i < steps.length - 1) {
        const nextX = this._currentToX(sc(steps[i + 1].current_a));
        ctx.lineTo(nextX, yStep);
      } else {
        // Last zone: extend to left edge or minimum visible current
        const xLeft = Math.max(this.plotLeft, this._currentToX(sc(step.current_a * 0.3)));
        ctx.lineTo(xLeft, yStep);
      }
    }
    ctx.stroke();

    // Draw zone pickup lines (vertical dashed)
    ctx.setLineDash([4, 3]);
    ctx.lineWidth = 1;
    ctx.globalAlpha = 0.4;
    for (const z of zones) {
      const px = this._currentToX(sc(z.pickup_a));
      if (px >= this.plotLeft && px <= this.plotRight) {
        ctx.beginPath();
        ctx.moveTo(px, this.plotTop);
        ctx.lineTo(px, this.plotBottom);
        ctx.stroke();
      }
    }
    ctx.setLineDash([]);
    ctx.globalAlpha = 1.0;

    // Zone labels (small text at each zone step)
    ctx.font = '9px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.fillStyle = dev.color;
    for (const z of zones) {
      const px = this._currentToX(sc(z.pickup_a));
      const py = this._timeToY(Math.max(z.delay_s, 0.001));
      if (px >= this.plotLeft && px <= this.plotRight - 20 && py >= this.plotTop && py <= this.plotBottom) {
        ctx.textAlign = 'left';
        const delayStr = z.delay_s >= 1 ? z.delay_s.toFixed(1) + 's' : (z.delay_s * 1000).toFixed(0) + 'ms';
        ctx.fillText(`${z.name} (${z.reach_ohm}\u03A9, ${delayStr})`, px + 4, py - 4);
      }
    }

    // Main device label
    const labelZ = zones[0]; // Z1 (highest current)
    const labelX = this._currentToX(sc(labelZ.pickup_a * 2));
    const labelY = this._timeToY(Math.max(labelZ.delay_s, 0.001));
    if (labelX >= this.plotLeft && labelX <= this.plotRight && labelY >= this.plotTop && labelY <= this.plotBottom) {
      // Zone-to-current conversion ignores source impedance — mark as approximate
      this._drawLabel(ctx, dev, labelX, labelY, `${dev.name} (21, approx.)`);
    }

    // Register drag handles for zone reaches
    this._registerDistanceRelayHandles(dev);
  },

  _registerDistanceRelayHandles(dev) {
    const devIndex = this.devices.indexOf(dev);
    if (devIndex < 0) return;
    const sc = (amps) => this._scaleCurrent(amps, dev);

    for (let i = 0; i < dev.zones.length; i++) {
      const z = dev.zones[i];
      const px = this._currentToX(sc(z.pickup_a));
      const py = this._timeToY(Math.max(z.delay_s, 0.001));
      if (px >= this.plotLeft && px <= this.plotRight && py >= this.plotTop && py <= this.plotBottom) {
        this._curveHandles.push({
          devIndex, mode: `zone_${i}`, x: px, y: py, r: 7, color: dev.color,
        });
      }
    }
  },

  // ── Mho Characteristic Inset (R-X impedance plane) ──
  // Draws a small R-X diagram in the top-right corner of the TCC
  // showing mho circle zones for any visible distance relays.
  _drawMhoInset(ctx, tabDevices) {
    const distDevs = tabDevices.filter(d => d.visible && d.deviceType === 'distance_relay');
    if (distDevs.length === 0) return;

    // Inset dimensions and position (top-right corner of plot)
    const insetSize = Math.min(140, this.plotWidth * 0.22);
    const insetX = this.plotRight - insetSize - 8;
    const insetY = this.plotTop + 8;
    const cx = insetX + insetSize / 2; // center X
    const cy = insetY + insetSize * 0.6; // center Y (shifted down — origin at lower-center)

    // Background
    ctx.save();
    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    ctx.strokeStyle = '#999';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(insetX, insetY, insetSize, insetSize, 4);
    ctx.fill();
    ctx.stroke();

    // Title
    ctx.fillStyle = '#555';
    ctx.font = '9px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('R-X Diagram (\u03A9)', cx, insetY + 11);

    // Axes
    const axLen = insetSize * 0.38;
    ctx.strokeStyle = '#aaa';
    ctx.lineWidth = 0.7;
    // R axis (horizontal)
    ctx.beginPath();
    ctx.moveTo(cx - axLen, cy);
    ctx.lineTo(cx + axLen, cy);
    ctx.stroke();
    // X axis (vertical, positive up)
    ctx.beginPath();
    ctx.moveTo(cx, cy + axLen * 0.4);
    ctx.lineTo(cx, cy - axLen);
    ctx.stroke();

    // Axis labels
    ctx.fillStyle = '#999';
    ctx.font = '8px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText('R', cx + axLen - 1, cy + 10);
    ctx.textAlign = 'center';
    ctx.fillText('X', cx + 8, cy - axLen + 4);

    // Find max zone reach across all distance relays for scaling
    let maxReach = 1;
    for (const dev of distDevs) {
      for (const z of dev.zones) {
        maxReach = Math.max(maxReach, z.reach_ohm);
      }
    }
    const scale = (axLen * 0.85) / maxReach; // ohms → pixels

    // Draw mho circles for each distance relay
    for (const dev of distDevs) {
      const mhoRad = (dev.mho_angle || 75) * Math.PI / 180;

      for (let i = dev.zones.length - 1; i >= 0; i--) {
        const z = dev.zones[i];
        // Mho circle: centered at (Z/2 cos(theta), Z/2 sin(theta)) with radius Z/2
        const r = (z.reach_ohm * scale) / 2;
        const centerR = r * Math.cos(mhoRad); // R component
        const centerX = r * Math.sin(mhoRad); // X component (positive up)

        ctx.beginPath();
        ctx.arc(cx + centerR, cy - centerX, r, 0, Math.PI * 2);
        ctx.strokeStyle = dev.color;
        ctx.lineWidth = 1.5;
        ctx.globalAlpha = 0.4 + 0.2 * i;
        ctx.stroke();

        // Zone label
        ctx.globalAlpha = 1;
        ctx.fillStyle = dev.color;
        ctx.font = '7px -apple-system, BlinkMacSystemFont, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(z.name, cx + centerR, cy - centerX - r - 2);
      }
    }

    ctx.restore();
  },

  _drawFuseCurve(ctx, dev) {
    // Curves are pre-arcing (minimum melting) times; non-standard ratings use a
    // ratio-scaled curve (flagged in the label)
    const points = fuseCurvePoints(dev.fuseRating);
    if (!points || points.length < 2) return;

    // Cross-hatched band: pre-arcing (fastest, thin edge) to total clearing
    // (FUSE_CLEARING_FACTOR × pre-arc, the slowest, heavy edge)
    const k = this.FUSE_CLEARING_FACTOR;
    const pts = points.map(([I, t]) => ({ I, x: this._currentToX(this._scaleCurrent(I, dev)), tFast: t, tSlow: t * k }))
      .filter(p => this._scaleCurrent(p.I, dev) >= this.currentMin * 0.5 && this._scaleCurrent(p.I, dev) <= this.currentMax * 2);
    this._drawHatchedBand(ctx, dev, pts, true);
    ctx.strokeStyle = dev.color;
    this._strokeBandEdge(ctx, pts, 'tFast', 1);
    this._strokeBandEdge(ctx, pts, 'tSlow', 2);

    // Label near middle of curve
    const midIdx = Math.floor(points.length / 2);
    const [mI, mT] = points[midIdx];
    const scaledMI = this._scaleCurrent(mI, dev);
    if (scaledMI >= this.currentMin && scaledMI <= this.currentMax && mT >= this.timeMin && mT <= this.timeMax) {
      const suffix = dev.scaledCurve ? ', scaled curve' : '';
      this._drawLabel(ctx, dev, this._currentToX(scaledMI), this._timeToY(mT), `${dev.name} (${dev.fuseRating}A${suffix})`);
    }
  },

  _drawMotorStartCurve(ctx, dev) {
    // [PS-16/R3] Motor starting-current profile — a LOAD curve, drawn like
    // the damage curves (dotted, not graded): inrush at I_start from the
    // bottom of the chart to the acceleration time, a knee down to FLC, then
    // running current. The hot stall-time limit is marked at I_start: the
    // upstream protection must clear a stalled start BEFORE this point but
    // sit to the RIGHT of / above the start profile during acceleration.
    const sc = (amps) => this._scaleCurrent(amps, dev);
    const pts = [
      [dev.iStartA, Math.max(this.timeMin, 0.01)],
      [dev.iStartA, dev.accelS],
      [dev.flcA, Math.min(dev.accelS * 1.5, this.timeMax)],
      [dev.flcA, this.timeMax],
    ];
    ctx.strokeStyle = dev.color;
    ctx.lineWidth = 2;
    ctx.setLineDash([2, 3]);
    ctx.beginPath();
    let started = false;
    for (const [current, time] of pts) {
      const scaledI = sc(current);
      if (scaledI < this.currentMin || scaledI > this.currentMax) continue;
      const t = Math.min(Math.max(time, this.timeMin), this.timeMax);
      const x = this._currentToX(scaledI);
      const y = this._timeToY(t);
      if (!started) { ctx.moveTo(x, y); started = true; }
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.setLineDash([]);

    // Hot stall-time limit point at the starting current
    if (dev.stallS > 0) {
      const sx = sc(dev.iStartA);
      if (sx >= this.currentMin && sx <= this.currentMax
          && dev.stallS >= this.timeMin && dev.stallS <= this.timeMax) {
        const x = this._currentToX(sx);
        const y = this._timeToY(dev.stallS);
        ctx.fillStyle = dev.color;
        ctx.beginPath();
        ctx.arc(x, y, 4, 0, 2 * Math.PI);
        ctx.fill();
        ctx.font = '10px sans-serif';
        ctx.fillText('stall limit', x + 6, y + 3);
      }
    }

    // Label near the inrush segment
    const li = sc(dev.iStartA);
    if (li >= this.currentMin && li <= this.currentMax) {
      const methodTag = dev.startMethod && dev.startMethod !== 'dol'
        ? `, ${dev.startMethod.replace('_', '-')}` : '';
      this._drawLabel(ctx, dev, this._currentToX(li),
                      this._timeToY(Math.min(Math.max(dev.accelS * 0.4, this.timeMin), this.timeMax)),
                      `${dev.name} (${(dev.iStartA / dev.flcA).toFixed(1)}×FLC${methodTag})`);
    }
  },

  // The currents a breaker's curve changes character at (A), each against
  // its own reference current (Ir, or In — cbPickupRefA). `hasST`: the
  // short-time plateau exists — ACBs with a short-time element have no 20 ms
  // magnetic region unless an instantaneous pickup is set (cbTripTime returns
  // the ST delay, not 20 ms, above the ST pickup); an instantaneous element
  // at or below Isd supersedes it (cbTripTime tests it first). `iInst` is
  // where the curve drops to the instantaneous time when there is no plateau.
  _cbCurvePoints(p) {
    const { ir, im, isd, ii } = cbElementsA(p);
    const hasST = isd > 0 && !(ii > 0 && ii <= isd);
    return { ir, im, isd, ii, hasST, iInst: ii > 0 ? Math.min(ii, im) : im };
  },

  // A manufacturer breaker's published tolerance band (cbTripBand), shaded
  // between its fastest and slowest curves. The slowest — the datasheet
  // maximum, which the engines clear on — is the solid line. The long-time
  // element's pickup zone (1.05–1.20 × Ir) is marked as a zone: the curve is
  // published from its first point (1.5 × Ir) and only dotted in below that.
  _drawCBBand(ctx, dev, sc) {
    const p = dev.cbParams;
    const tol = p.trip_tol;
    const e = cbElementsA(p);
    const [puLo, puHi] = tol.pickup || [1.05, 1.05];
    const first = cbThermalFirstM(p) || puHi;
    const iMax = this._scaleCurrentInverse(this.currentMax, dev);
    const iStart = e.ir * puLo;
    if (!(iMax > iStart)) return;
    const clampT = (t) => Math.min(Math.max(t, this.timeMin), this.timeMax);

    // Sample on a log axis plus the currents the band changes at, each as a
    // vertical step (a hair either side)
    const cur = new Set();
    const N = 900;  // dense enough that the curves read as smooth
    for (let i = 0; i <= N; i++) cur.add(Math.pow(10, Math.log10(iStart) + (Math.log10(iMax) - Math.log10(iStart)) * (i / N)));
    const st = tol.short_time || {}, ins = tol.instantaneous || {};
    const inst = e.ii > 0 ? e.ii : e.im;
    const marks = [e.ir * puLo, e.ir * puHi, e.ir * first, inst * (1 - (ins.pickup_tol || 0)), inst * (1 + (ins.pickup_tol || 0))];
    if (e.isd > 0) marks.push(e.isd * (1 - (st.pickup_tol || 0)), e.isd * (1 + (st.pickup_tol || 0)));
    for (const m of marks) if (m > iStart && m < iMax) { cur.add(m * 0.99995); cur.add(m * 1.00005); }
    const pts = [...cur].filter(i => i >= iStart && i <= iMax).sort((a, b) => a - b).map(i => {
      const b = cbTripBand(p, i);
      return { I: i, x: this._currentToX(sc(i)), tMin: b.tMin, tMax: b.tMax };
    });
    if (pts.length < 2) return;
    const xl = (x) => Math.min(Math.max(x, this.plotLeft), this.plotRight);

    ctx.save();
    // Pickup zone: where the long-time element starts to act
    const xLo = xl(this._currentToX(sc(e.ir * puLo))), xHi = xl(this._currentToX(sc(e.ir * puHi)));
    if (xHi > xLo) {
      ctx.fillStyle = dev.color; ctx.globalAlpha = 0.12;
      ctx.fillRect(xLo, this.plotTop, Math.max(xHi - xLo, 1), this.plotBottom - this.plotTop);
    }
    // The band between the fastest and the slowest curve, hatched
    ctx.globalAlpha = 1;
    this._drawHatchedBand(ctx, dev, pts.map(s => ({ x: s.x, tFast: s.tMin, tSlow: s.tMax })), false);
    // Edges: solid where the curve is published, dotted below its first point
    ctx.strokeStyle = dev.color;
    const edge = (key, width, alpha) => {
      for (const dotted of [true, false]) {
        ctx.beginPath();
        ctx.setLineDash(dotted ? [2, 3] : []);
        ctx.lineWidth = width; ctx.globalAlpha = alpha;
        let pen = false;
        for (const s of pts) {
          const t = s[key];
          const isDotted = s.I < e.ir * first - 1e-9;
          if (isDotted !== dotted || !isFinite(t) || t < this.timeMin || t > this.timeMax || s.x < this.plotLeft || s.x > this.plotRight) { pen = false; continue; }
          const y = this._timeToY(t);
          if (!pen) { ctx.moveTo(s.x, y); pen = true; } else ctx.lineTo(s.x, y);
        }
        ctx.stroke();
      }
    };
    edge('tMin', 1, 0.85);
    edge('tMax', 2.5, 1);
    ctx.setLineDash([]);
    // Name the zone on the curve being looked at
    const i = this.devices.indexOf(dev);
    if (xHi > xLo && (i === this.selectedDeviceIndex || this.devices.length <= 2)) {
      ctx.globalAlpha = 0.9; ctx.fillStyle = dev.color;
      ctx.font = '9px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText(`pickup ${puLo}–${puHi}×Ir`, xHi + 3, this.plotTop + 11);
    }
    ctx.restore();
  },

  _drawCBCurve(ctx, dev) {
    const p = dev.cbParams;
    const { ir: Ir, isd: Isd, ii: Ii, hasST, iInst } = this._cbCurvePoints(p);
    const sc = (amps) => this._scaleCurrent(amps, dev); // shorthand for voltage scaling

    if (p.trip_tol) {
      // A manufacturer's breaker: its published tolerance band, not one nominal line
      this._drawCBBand(ctx, dev, sc);
    } else {
    // --- Thermal (long-time inverse) region ---
    ctx.strokeStyle = dev.color;
    ctx.lineWidth = 2.5;
    ctx.beginPath();

    let started = false;
    const iStart = Ir * 1.05;
    const iEnd = Math.min(hasST ? Isd : iInst, this._scaleCurrentInverse(this.currentMax, dev));
    const steps = 200;

    for (let i = 0; i <= steps; i++) {
      const logI = Math.log10(iStart) + (Math.log10(iEnd) - Math.log10(iStart)) * (i / steps);
      const current = Math.pow(10, logI);
      const t = cbTripTime(p, current);

      if (t <= 0 || !isFinite(t) || t > this.timeMax || t < this.timeMin) continue;

      const x = this._currentToX(sc(current));
      const y = this._timeToY(t);

      if (x < this.plotLeft || x > this.plotRight || y < this.plotTop || y > this.plotBottom) continue;

      if (!started) { ctx.moveTo(x, y); started = true; }
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    const magTime = cbInstantaneousClearTime(p.cb_type);

    if (!hasST) {
      // --- Magnetic (instantaneous) region: vertical drop + horizontal line ---
      // Draw the vertical drop at magnetic pickup
      ctx.beginPath();
      ctx.lineWidth = 2.5;
      const thermalTimeAtIm = cbTripTime({ ...p, magnetic_pickup: 9999, short_time_pickup: 0, instantaneous_pickup: 0 }, iInst);
      const xMag = this._currentToX(sc(iInst));
      if (xMag >= this.plotLeft && xMag <= this.plotRight) {
        const yTop = this._timeToY(Math.min(thermalTimeAtIm, this.timeMax));
        const yBot = this._timeToY(magTime);
        if (yTop >= this.plotTop && yBot <= this.plotBottom) {
          ctx.moveTo(xMag, yTop);
          ctx.lineTo(xMag, yBot);
        }
      }
      ctx.stroke();

      // Horizontal line at magnetic trip time from Im to max current
      ctx.beginPath();
      const yMag = this._timeToY(magTime);
      if (yMag >= this.plotTop && yMag <= this.plotBottom) {
        const xStart = this._currentToX(sc(iInst));
        const xEnd = this._currentToX(sc(Math.min(this._scaleCurrentInverse(this.currentMax, dev), (p.trip_rating_a || 630) * 200)));
        ctx.moveTo(Math.max(xStart, this.plotLeft), yMag);
        ctx.lineTo(Math.min(xEnd, this.plotRight), yMag);
      }
      ctx.stroke();
    }

    // --- ACB short-time region ---
    if (hasST) {
      const stCurrent = Isd;
      const stDelay = p.short_time_delay || 0.1;
      const xST = this._currentToX(sc(stCurrent));
      const yST = this._timeToY(stDelay);

      if (xST >= this.plotLeft && yST >= this.plotTop && yST <= this.plotBottom) {
        // Vertical drop from thermal to short-time delay
        ctx.beginPath();
        ctx.setLineDash([4, 2]);
        const thermalAtST = cbTripTime({ ...p, short_time_pickup: 0, instantaneous_pickup: 0, magnetic_pickup: 9999 }, stCurrent);
        if (isFinite(thermalAtST) && thermalAtST > stDelay) {
          ctx.moveTo(xST, this._timeToY(thermalAtST));
          ctx.lineTo(xST, yST);
        }
        ctx.stroke();
        ctx.setLineDash([]);

        // Horizontal at short-time delay — runs to the instantaneous pickup, or
        // to the chart edge when no instantaneous element is set (ST delay
        // plateau, no 20 ms region — consistent with cbTripTime)
        ctx.beginPath();
        const instCurrent = Ii > 0
          ? Ii
          : this._scaleCurrentInverse(this.currentMax, dev);
        const xEnd = this._currentToX(sc(instCurrent));
        ctx.moveTo(xST, yST);
        ctx.lineTo(Math.min(xEnd, this.plotRight), yST);
        ctx.stroke();
      }

      // ACB instantaneous drop
      if (Ii > 0) {
        const instI = Ii;
        const xInst = this._currentToX(sc(instI));
        if (xInst >= this.plotLeft && xInst <= this.plotRight) {
          ctx.beginPath();
          ctx.moveTo(xInst, this._timeToY(stDelay));
          ctx.lineTo(xInst, this._timeToY(cbInstantaneousClearTime(p.cb_type)));
          ctx.stroke();
          // Horizontal at the instantaneous clearing time
          ctx.beginPath();
          const y20 = this._timeToY(cbInstantaneousClearTime(p.cb_type));
          ctx.moveTo(xInst, y20);
          ctx.lineTo(this.plotRight, y20);
          ctx.stroke();
        }
      }
    }

    }   // end of the nominal-curve drawing

    // --- Pickup line (dashed vertical at Ir) ---
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = dev.color;
    ctx.lineWidth = 1;
    ctx.globalAlpha = 0.5;
    const px = this._currentToX(sc(Ir));
    if (px >= this.plotLeft && px <= this.plotRight) {
      ctx.beginPath();
      ctx.moveTo(px, this.plotTop);
      ctx.lineTo(px, this.plotBottom);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.globalAlpha = 1.0;

    // --- Label ---
    const labelI = Ir * 2.5;
    const labelT = cbTripTime(p, labelI);
    if (isFinite(labelT) && labelT > this.timeMin && labelT < this.timeMax) {
      const typeStr = p.cb_type === 'mcb'
        ? `MCB ${p.mcb_curve || 'C'}` : (p.cb_type || 'mccb').toUpperCase();
      this._drawLabel(ctx, dev, this._currentToX(this._scaleCurrent(labelI, dev)), this._timeToY(labelT), `${dev.name} (${typeStr})`);
    }

    // Register drag handles
    this._registerCBHandles(dev);
  },

  // ── Labels: settings callout boxes (ETAP style), short names, or none ──
  // Mode and per-device edits (hidden lines, a free note) live in the project
  // (`AppState.tccLabels`) and in a view's style part; a box's position is the
  // device's label offset, saved with the view like a short label's.
  LABEL_MODES: ['boxes', 'short', 'off'],
  _labelsCfg: null,
  _pendingCallouts: [],

  _labelsFrom(saved) {
    const o = { mode: 'boxes', dev: {} };
    if (saved && typeof saved === 'object') {
      if (this.LABEL_MODES.includes(saved.mode)) o.mode = saved.mode;
      for (const [id, c] of Object.entries(saved.dev || {})) {
        if (c && typeof c === 'object') o.dev[id] = { hide: Array.isArray(c.hide) ? [...c.hide] : [], note: typeof c.note === 'string' ? c.note : '', off: c.off === true };
      }
    }
    return o;
  },
  _lb() { return this._labelsCfg || (this._labelsCfg = this._labelsFrom(AppState.tccLabels)); },
  _saveLabels(dirty = true) {
    const o = this._lb();
    const dev = {};
    for (const [id, c] of Object.entries(o.dev)) {
      if ((c.hide && c.hide.length) || c.note || c.off) dev[id] = { hide: [...(c.hide || [])], note: c.note || '', ...(c.off ? { off: true } : {}) };
    }
    AppState.tccLabels = { mode: o.mode, dev };
    if (dirty) AppState.dirty = true;
  },
  // A phone-width chart has no room for boxes: it keeps the short names
  _labelModeNow() {
    const m = this._lb().mode;
    return m === 'boxes' && this._narrowPlot ? 'short' : m;
  },
  // One device's label switched off (the Labels setting still rules the rest)
  _labelOff(dev) { const c = dev && this._lb().dev[dev.id]; return !!(c && c.off); },
  _toggleDeviceLabel(idx) {
    const dev = this.devices[idx];
    if (!dev) return;
    const lb = this._lb();
    const c = lb.dev[dev.id] || (lb.dev[dev.id] = { hide: [], note: '' });
    c.off = !c.off;
    this._saveLabels();
    this._renderDeviceList();
    this._renderMiniSLD();
    this._renderCalloutEditor();
    this.render();
  },
  _labelBtnSvg(on) {
    return '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L2 12V2h10l8.6 8.6a2 2 0 0 1 0 2.8z"/><circle cx="7" cy="7" r="1.5"/>' + (on ? '' : '<path d="M1 1l22 22"/>') + '</svg>';
  },
  setLabelMode(mode) {
    if (!this.LABEL_MODES.includes(mode)) return;
    this._lb().mode = mode;
    this._saveLabels();
    this._syncLabelsSelect();
    this._renderCalloutEditor();
    this.render();
  },
  _syncLabelsSelect() {
    const sel = document.getElementById('tcc-labels-mode');
    if (sel) sel.value = this._lb().mode;
  },

  // The settings a device's box lists: [{ key, text }]; the first line (the name) always shows
  _calloutLines(dev) {
    const n = (v, d = 3) => (v == null || !isFinite(+v)) ? '' : String(+(+v).toPrecision(d));
    const props = this._devProps(dev) || {};
    const L = [{ key: 'name', text: dev.name }];
    const add = (key, text) => { if (text) L.push({ key, text }); };
    const bc = parseFloat(props.breaking_capacity_ka);
    if (dev.deviceType === 'relay') {
      add('type', `${dev.relayType || '50/51'} · ${dev.curveName}`);
      const ct = dev.associated_ct ? AppState.components.get(dev.associated_ct) : null;
      if (ct && ct.props && ct.props.ratio) add('ct', `CT ${ct.props.ratio}`);
      add('pickup', `Pickup ${n(dev.pickup, 4)} A`);
      add('td', dev.curveName === 'Definite Time' ? `Delay ${n(dev.tds)} s` : `TD ${n(dev.tds)}`);
      if (dev.instPickup > 0) add('inst', `Inst ${n(dev.instPickup, 4)} A, ${n(dev.instDelay ?? 0.05)} s`);
      if (dev.directional) add('dir', `67 ${dev.direction === 'reverse' ? 'reverse' : 'forward'}, RCA ${n(dev.charAngle)}°`);
    } else if (dev.deviceType === 'distance_relay') {
      for (const z of dev.zones || []) add('zone_' + z.name, `${z.name} ${n(z.reach_ohm)} Ω, ${n(z.delay_s)} s`);
    } else if (dev.deviceType === 'fuse') {
      const std = props.standard_type && typeof STANDARD_FUSES !== 'undefined' ? STANDARD_FUSES.find(f => f.id === props.standard_type) : null;
      if (std) add('model', std.name);
      add('rating', `${n(dev.actualRating || dev.fuseRating, 4)} A ${props.fuse_type || 'gG'}${dev.scaledCurve ? ' (scaled curve)' : ''}`);
      if (bc > 0) add('bc', `Interrupting ${n(bc)} kA`);
    } else if (dev.deviceType === 'cb') {
      const p = dev.cbParams;
      const tu = props.trip_unit && typeof TRIP_UNITS !== 'undefined' ? TRIP_UNITS[props.trip_unit] : null;
      const std = props.standard_type && typeof STANDARD_CBS !== 'undefined' ? STANDARD_CBS.find(c => c.id === props.standard_type) : null;
      const first = tu && tu.maker ? tu.maker.split(' ')[0] : '';
      if (tu) add('model', first && !tu.label.startsWith(first) ? `${tu.maker} ${tu.label}` : tu.label);
      else if (std) add('model', `${std.manufacturer ? std.manufacturer + ' ' : ''}${std.name}`);
      const type = p.cb_type === 'mcb' ? `MCB ${p.mcb_curve || 'C'}` : (p.cb_type || 'mccb').toUpperCase();
      const el = cbElementsA(p);
      add('type', `${type} · In ${n(el.inA, 4)} A`);
      if (p.cb_type !== 'mcb') add('lt', `LT ${cbPickupLabel(p, 'thermal', p.thermal_pickup || 1)} = ${n(el.ir, 4)} A${p.long_time_delay ? `, band ${n(p.long_time_delay)}` : ''}`);
      if (el.isd > 0) add('st', `ST ${cbPickupLabel(p, 'short_time', p.short_time_pickup)} = ${n(el.isd, 4)} A${p.short_time_delay ? `, ${n(p.short_time_delay)} s` : ''}`);
      if (el.ii > 0) add('inst', `Inst ${cbPickupLabel(p, 'instantaneous', p.instantaneous_pickup)} = ${n(el.ii, 4)} A`);
      else if (!(el.isd > 0)) add('inst', `Mag ${cbPickupLabel(p, 'magnetic', p.magnetic_pickup || 10)} = ${n(el.im, 4)} A`);
      if (bc > 0) add('bc', `Interrupting ${n(bc)} kA`);
    } else if (dev.deviceType === 'xfmr_thermal') {
      add('rating', `${n(dev.mva)} MVA, Z ${n(dev.zPercent)} %`);
      add('fla', `FLA ${n(dev.ratedA, 4)} A`);
    } else if (dev.deviceType === 'cable_thermal') {
      add('size', `${n(dev.sizeMm2)} mm², k ${n(dev.kFactor)}`);
      add('amp', `Ampacity ${n(dev.ratedAmps, 4)} A`);
    } else if (dev.deviceType === 'motor_start') {
      add('flc', `FLC ${n(dev.flcA, 4)} A`);
      add('start', `Start ${n(dev.iStartA, 4)} A for ${n(dev.accelS)} s`);
    }
    return L;
  },

  // What the box shows: the generated lines the user has not hidden, then the note's lines
  _calloutText(dev) {
    const c = this._lb().dev[dev.id] || {};
    const hide = new Set(c.hide || []);
    const out = this._calloutLines(dev).filter((l, i) => i === 0 || !hide.has(l.key)).map(l => l.text);
    if (c.note) for (const line of c.note.split('\n')) if (line.trim()) out.push(line.trim());
    return out;
  },

  // Boxes with a leader to the curve. A box keeps where it was dragged (its label offset);
  // one not moved yet takes the first spot around its anchor that does not cover another box.
  _drawCallouts(ctx) {
    const list = this._pendingCallouts || [];
    this._pendingCallouts = [];
    if (!list.length) return;
    const placed = [];
    const overlapArea = (r) => placed.reduce((sum, q) => {
      const w = Math.min(r.x + r.w + 4, q.x + q.w) - Math.max(r.x, q.x - 4);
      const h = Math.min(r.y + r.h + 4, q.y + q.h) - Math.max(r.y, q.y - 4);
      return sum + (w > 0 && h > 0 ? w * h : 0);
    }, 0);
    const inside = (r) => r.x >= this.plotLeft + 2 && r.x + r.w <= this.plotRight - 2 && r.y >= this.plotTop + 2 && r.y + r.h <= this.plotBottom - 2;
    const clamp = (r) => ({ ...r, x: Math.max(this.plotLeft + 2, Math.min(this.plotRight - 2 - r.w, r.x)), y: Math.max(this.plotTop + 2, Math.min(this.plotBottom - 2 - r.h, r.y)) });
    const LH = 12, PAD = 4;
    const dx0 = 28, gap = 22; // default spot: up and to the right of the anchor
    ctx.save();
    // Box sizes first: when every box would cover too much of the plot (a small chart with
    // many curves), the selected / hovered curve keeps its box and the rest get their names
    for (const c of list) {
      c.lines = this._calloutText(c.dev);
      ctx.font = 'bold 10px -apple-system, BlinkMacSystemFont, sans-serif';
      let w = ctx.measureText(c.lines[0]).width;
      ctx.font = '10px -apple-system, BlinkMacSystemFont, sans-serif';
      for (const l of c.lines.slice(1)) w = Math.max(w, ctx.measureText(l).width);
      c.w = Math.ceil(w) + PAD * 2;
      c.h = c.lines.length * LH + PAD * 2 - 1;
    }
    const area = list.reduce((a, c) => a + c.w * c.h, 0);
    this._calloutsCrowded = list.length > 1 && area > 0.3 * this.plotWidth * this.plotHeight;
    if (this._calloutsCrowded) {
      const keep = (c) => { const i = this.devices.indexOf(c.dev); return i === this.selectedDeviceIndex || i === this._hoverDevIdx; };
      ctx.font = 'bold 10px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.textAlign = 'left';
      const names = [];
      for (const c of list.filter(c => !keep(c))) {
        const lx = c.ax + 6, ly = c.ay - 4;
        if (lx > this.plotRight - 10) continue;
        const nw = ctx.measureText(c.text).width;
        if (names.some(q => lx < q.x + q.w + 4 && lx + nw + 4 > q.x && Math.abs(ly - q.y) < 12)) continue; // names on one spot: the first only
        names.push({ x: lx, y: ly, w: nw });
        ctx.globalAlpha = c.alpha; ctx.fillStyle = c.dev.color;
        ctx.fillText(c.text, lx, ly);
        const devIndex = this.devices.indexOf(c.dev);
        if (devIndex >= 0) this._labelRects.push({ devIndex, x: lx - 2, y: ly - 12, w: ctx.measureText(c.text).width + 4, h: 16, noDrag: true });
      }
      list.splice(0, list.length, ...list.filter(keep));
    }
    // The selected device's box is placed first (it gets the free spot) and drawn last (on top)
    const sel = this.selectedDeviceIndex;
    const isSel = (c) => this.devices.indexOf(c.dev) === sel;
    list.sort((a, b) => isSel(b) - isSel(a));
    for (const c of list) {
      const w = c.w, h = c.h;
      const dy0 = -h - gap;
      const ox = c.dev.labelOffsetX || 0, oy = c.dev.labelOffsetY || 0;
      let r;
      if (ox || oy) {
        r = clamp({ x: c.ax + dx0 + ox, y: c.ay + dy0 + oy, w, h });
      } else {
        // First free spot around the anchor; with none free, the spot that covers the least
        const cands = [[dx0, dy0], [dx0, gap], [-dx0 - w, dy0], [-dx0 - w, gap]];
        for (let k = 1; k <= 4; k++) cands.push([dx0, dy0 - k * (h + 8)], [dx0, gap + k * (h + 8)], [-dx0 - w, dy0 - k * (h + 8)], [-dx0 - w, gap + k * (h + 8)]);
        let best = null, bestA = Infinity;
        for (const [dx, dy] of cands) {
          const t = clamp({ x: c.ax + dx, y: c.ay + dy, w, h });
          const a = overlapArea(t) + (inside({ x: c.ax + dx, y: c.ay + dy, w, h }) ? 0 : 1);
          if (a < bestA) { best = t; bestA = a; }
          if (a === 0) break;
        }
        r = best;
      }
      placed.push(r);
      c.r = r; c.dx0 = dx0; c.dy0 = dy0;
    }
    list.reverse(); // draw the selected box last
    for (const c of list) {
      const r = c.r, lines = c.lines;
      ctx.globalAlpha = c.alpha;
      // Leader: anchor dot to the nearest point of the box
      const px = Math.max(r.x, Math.min(r.x + r.w, c.ax)), py = Math.max(r.y, Math.min(r.y + r.h, c.ay));
      ctx.strokeStyle = c.dev.color; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(c.ax, c.ay); ctx.lineTo(px, py); ctx.stroke();
      ctx.fillStyle = c.dev.color;
      ctx.beginPath(); ctx.arc(c.ax, c.ay, 2.5, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.95)'; ctx.fillRect(r.x, r.y, r.w, r.h);
      ctx.strokeStyle = c.dev.color; ctx.lineWidth = 1; ctx.strokeRect(r.x + 0.5, r.y + 0.5, r.w - 1, r.h - 1);
      ctx.textAlign = 'left';
      lines.forEach((l, i) => {
        ctx.font = (i === 0 ? 'bold ' : '') + '10px -apple-system, BlinkMacSystemFont, sans-serif';
        ctx.fillStyle = i === 0 ? c.dev.color : '#222';
        ctx.fillText(l, r.x + PAD, r.y + PAD + 9 + i * LH);
      });
      const devIndex = this.devices.indexOf(c.dev);
      if (devIndex >= 0) this._labelRects.push({ devIndex, x: r.x, y: r.y, w: r.w, h: r.h, ox: r.x - c.ax - c.dx0, oy: r.y - c.ay - c.dy0 });
    }
    ctx.restore();
  },

  // Callout editor under the selected device's settings: which lines show, a free note
  _renderCalloutEditor() {
    const host = document.getElementById('tcc-callout-edit');
    if (!host) return;
    const dev = this.devices[this.selectedDeviceIndex];
    if (!dev) { host.innerHTML = ''; host.hidden = true; return; }
    host.hidden = false;
    const c = this._lb().dev[dev.id] || { hide: [], note: '' };
    const hide = new Set(c.hide || []);
    const lines = this._calloutLines(dev);
    const mode = this._lb().mode;
    const off = !!c.off;
    host.innerHTML = `<div class="tcc-callout-title">Callout</div>
      <label class="tcc-callout-line tcc-callout-show"><input type="checkbox" data-co-show ${off ? '' : 'checked'}><span>Show this device’s label</span></label>
      ${off ? '' : mode !== 'boxes' ? `<div class="tcc-coord-info">Shown when Labels is set to Boxes.</div>` : ''}
      ${off ? '' : lines.slice(1).map(l => `<label class="tcc-callout-line"><input type="checkbox" data-co-line="${escHtml(l.key)}" ${hide.has(l.key) ? '' : 'checked'}><span>${escHtml(l.text)}</span></label>`).join('')}
      <textarea class="tcc-callout-note" rows="2" placeholder="Note on the callout (each line is a line in the box)" aria-label="Note on the callout">${escHtml(c.note || '')}</textarea>
      <button type="button" class="btn-small" data-co-reset ${(dev.labelOffsetX || dev.labelOffsetY) ? '' : 'disabled'}>Put the box back</button>`;
    const entry = () => (this._lb().dev[dev.id] || (this._lb().dev[dev.id] = { hide: [], note: '' }));
    host.querySelector('[data-co-show]').addEventListener('change', () => this._toggleDeviceLabel(this.devices.indexOf(dev)));
    host.querySelectorAll('[data-co-line]').forEach(cb => cb.addEventListener('change', () => {
      const e = entry(), set = new Set(e.hide);
      if (cb.checked) set.delete(cb.dataset.coLine); else set.add(cb.dataset.coLine);
      e.hide = [...set];
      this._saveLabels(); this.render();
    }));
    host.querySelector('.tcc-callout-note').addEventListener('input', (ev) => {
      entry().note = ev.target.value.slice(0, 400);
      this._saveLabels(); this.render();
    });
    host.querySelector('[data-co-reset]').addEventListener('click', () => {
      dev.labelOffsetX = 0; dev.labelOffsetY = 0;
      this._renderCalloutEditor(); this.render();
    });
  },

  // ── Draw label with offset + register hit rect ──
  _drawLabel(ctx, dev, baseX, baseY, text) {
    const mode = this._labelModeNow();
    if (mode === 'off' || this._labelOff(dev)) return;
    // A busy chart names only the curve you are on; boxes are a sheet's record of every setting, so they all stay
    if (this._busy && mode !== 'boxes') {
      const i = this.devices.indexOf(dev);
      if (i !== this.selectedDeviceIndex && i !== this._hoverDevIdx) return; // label only the curve you are on
    }
    if (mode === 'boxes') {
      // Drawn after every curve (_drawCallouts), so boxes sit above the curves
      if (baseX >= this.plotLeft && baseX <= this.plotRight && baseY >= this.plotTop && baseY <= this.plotBottom) {
        this._pendingCallouts.push({ dev, ax: baseX, ay: baseY, alpha: ctx.globalAlpha, text });
      }
      return;
    }
    const ox = dev.labelOffsetX || 0;
    const oy = dev.labelOffsetY || 0;
    const lx = baseX + ox + 6;
    const ly = baseY + oy - 4;

    if (lx < this.plotLeft || lx > this.plotRight - 10) return;

    ctx.fillStyle = dev.color;
    ctx.font = 'bold 10px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(text, lx, ly);

    // Register for hit-testing
    const w = ctx.measureText(text).width;
    const devIndex = this.devices.indexOf(dev);
    if (devIndex >= 0) {
      this._labelRects.push({ devIndex, x: lx - 2, y: ly - 12, w: w + 4, h: 16 });
    }
  },

  // ── Interactive curve handles (drawn as circles on relay/CB curves) ──

  _drawCurveHandles(ctx) {
    const R = (h) => h.r + (this._coarseMQ && this._coarseMQ.matches ? 4 : 0); // bigger targets for fingers
    for (const h of this._curveHandles) {
      if (h.hitRect) {
        // Draw handle circle at the vertical drop midpoint with left-right arrows
        ctx.save();
        ctx.globalAlpha = 1;
        // Draw handle circle
        ctx.beginPath();
        ctx.arc(h.x, h.y, R(h), 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255,255,255,0.9)';
        ctx.fill();
        ctx.strokeStyle = h.color || '#333';
        ctx.lineWidth = 2;
        ctx.stroke();
        // Left-right arrows inside the handle
        ctx.beginPath();
        ctx.moveTo(h.x - 3, h.y);
        ctx.lineTo(h.x + 3, h.y);
        ctx.moveTo(h.x - 2, h.y - 2);
        ctx.lineTo(h.x - 3, h.y);
        ctx.lineTo(h.x - 2, h.y + 2);
        ctx.moveTo(h.x + 2, h.y - 2);
        ctx.lineTo(h.x + 3, h.y);
        ctx.lineTo(h.x + 2, h.y + 2);
        ctx.strokeStyle = h.color || '#333';
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.restore();
      } else {
        ctx.beginPath();
        ctx.arc(h.x, h.y, R(h), 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255,255,255,0.9)';
        ctx.fill();
        ctx.strokeStyle = h.color || '#333';
        ctx.lineWidth = 2;
        ctx.stroke();
        // Inner dot
        ctx.beginPath();
        ctx.arc(h.x, h.y, 3, 0, Math.PI * 2);
        ctx.fillStyle = h.color || '#333';
        ctx.fill();
      }
    }
  },

  // ── Fault current markers from analysis results ──

  // ── Fault-level display ──
  //
  // Instead of a line + rotated label for every bus and kind, the chart shows the
  // fault levels the selected PATH needs: two summary lines (highest and lowest in
  // scope), a grouped strip above the plot for the rest, the part of each curve that
  // lies between the lowest and highest fault at the buses it protects, and the trip
  // time at the highest and at the MINIMUM fault (the dependability check).

  MIN_FAULT_SLOW_S: 5, // amber above this trip time at minimum fault (SANS 10142-1 distribution-circuit disconnection time)
  FAULT_KINDS: [
    { key: 'ik3', label: '3Φ', name: 'Ik″ 3-phase', color: '#d32f2f' },
    { key: 'ik1', label: 'SLG', name: 'Ik1 earth fault', color: '#1565c0' },
    { key: 'ip', label: 'ip', name: 'ip peak', color: '#f57c00' },
  ],

  _faultOptsDefault() {
    return { ik3: true, ik1: true, ip: false, scope: 'path', arrows: true, lines: true, range: true, tmax: true, tmin: true, extra: [] };
  },
  // Options saved before the fault arrows replaced the strip carry `strip`: it becomes `arrows`
  _faultOptsFrom(saved) {
    saved = saved || {};
    const o = { ...this._faultOptsDefault(), ...saved, extra: [...(saved.extra || [])] };
    if (!('arrows' in saved) && 'strip' in saved) o.arrows = !!saved.strip;
    delete o.strip;
    return o;
  },
  faultOpts: null,       // set in init / from the project
  _faultEntries: [],     // buses in scope for the current render
  _faultTicks: [],       // fault-arrow hit-rects for the hover / tap readout
  _faultTip: null,
  _faultPaneAll: false,  // Fault levels tab: list every bus, not just those in scope

  _fo() { return this.faultOpts || (this.faultOpts = this._faultOptsFrom(AppState.tccFaultOpts)); },
  _saveFaultOpts() { AppState.tccFaultOpts = { ...this._fo(), extra: [...this._fo().extra] }; AppState.dirty = true; },

  // Every component id on any source → endpoint path (all types, so distribution boards count)
  _pathNodeIds() {
    if (!this._pathOnly) return null;
    const ep = this.devices[this._miniSLDEndpointDeviceIdx];
    if (!ep) return null;
    const key = `${this._miniSLDEndpointDeviceIdx}|${AppState.wires.size}|${AppState.components.size}`;
    if (this._pathNodeCache && this._pathNodeCache.key === key) return this._pathNodeCache.set;
    const target = this._endpointCompId(ep);
    const adj = this._wireAdjacency();
    const sourceSet = this._sourceIdSet();
    const set = new Set();
    let expansions = 0;
    for (const [srcId, comp] of AppState.components) {
      if (comp.type !== 'utility' && comp.type !== 'generator') continue;
      const stack = [{ node: srcId, trail: [srcId] }];
      while (stack.length && expansions < 20000) {
        expansions++;
        const { node, trail } = stack.pop();
        if (node === target) { for (const id of trail) set.add(id); continue; }
        for (const n of adj.get(node) || []) {
          if (trail.includes(n) || sourceSet.has(n)) continue;
          stack.push({ node: n, trail: [...trail, n] });
        }
      }
    }
    this._pathNodeCache = { key, set: set.size ? set : null };
    return this._pathNodeCache.set;
  },

  _wireAdjacency() {
    const adj = new Map();
    for (const [, w] of AppState.wires) {
      if (!adj.has(w.fromComponent)) adj.set(w.fromComponent, []);
      if (!adj.has(w.toComponent)) adj.set(w.toComponent, []);
      adj.get(w.fromComponent).push(w.toComponent);
      adj.get(w.toComponent).push(w.fromComponent);
    }
    return adj;
  },

  // What each element carries in the fault study: element id → [{ node, i3 }], where i3 is the
  // 3-phase through-current (kA, already at the element's own voltage) for a fault at `node`.
  // Taken from the study's branch contributions, so a device is only credited with the
  // buses whose fault current actually flows through it (a generator breaker does not
  // carry the utility's fault current, and a bus upstream of a device is not "its" fault).
  _faultReach() {
    const fr = AppState.freshResult('faultResults');
    if (!fr || !fr.buses) return new Map();
    if (this._reachCache && this._reachCache.fr === fr) return this._reachCache.map;
    const map = new Map();
    for (const [node, r] of Object.entries(fr.buses)) {
      for (const br of (r.branches || [])) {
        if (!br.element_id || !(br.ik_ka > 0)) continue;
        if (!map.has(br.element_id)) map.set(br.element_id, []);
        map.get(br.element_id).push({ node, i3: br.ik_ka });
      }
    }
    this._reachCache = { fr, map };
    return map;
  },

  _faultAmps(kA, kv) {
    let a = kA * 1000;
    if (this.referenceVoltage && kv) a *= kv / this.referenceVoltage;
    return a;
  },

  // Buses in scope for the fault display (with study values). `scope` overrides the option.
  _faultEntriesFor(scope) {
    const fr = AppState.freshResult('faultResults');
    if (!fr || !fr.buses) return [];
    const o = this._fo();
    const frMin = (AppState.freshResult('faultResultsMin') && AppState.freshResult('faultResultsMin').buses) || null;
    let allow = null;                       // Set of node ids, or null = no id filter
    let kvs = null;                         // voltages of the visible curves
    scope = scope || o.scope;
    if (scope === 'path') {
      allow = this._pathNodeIds();
      if (!allow) scope = 'voltage';        // no path chosen: fall back to the curves' voltage
    }
    // "Same voltage" always keeps to the curves' voltages; a path does too while unscaled
    if (scope === 'voltage' || (scope !== 'all' && !this.referenceVoltage)) {
      kvs = new Set(this._getVisibleDevicesForTab().filter(d => d.visible && d.voltage_kv).map(d => d.voltage_kv));
    }
    const extra = new Set(o.extra);
    const out = [];
    for (const [busId, r] of Object.entries(fr.buses)) {
      const comp = AppState.components.get(busId);
      const kv = r.voltage_kv || comp?.props?.voltage_kv || null;
      const isExtra = extra.has(busId);
      let inScope = true;
      if (scope === 'path' && allow) inScope = allow.has(busId);
      // Without a reference voltage the curves are in their own amps, so a fault level on
      // another voltage would sit at a meaningless place: keep to the curves' voltage(s)
      if (inScope && kvs && kvs.size) inScope = !kv || [...kvs].some(v => Math.abs(v - kv) < 0.01);
      if (!inScope && !isExtra) continue;
      const m = frMin && frMin[busId];
      const e = {
        id: busId, name: comp?.props?.name || r.bus_name || busId, kv, extra: isExtra && !inScope, inScope,
        ik3: r.ik3 > 0 ? r.ik3 : null, ik1: r.ik1 > 0 ? r.ik1 : null, ip: r.ip > 0 ? r.ip : null,
        mn3: m && m.ik3 > 0 ? m.ik3 : null, mn1: m && m.ik1 > 0 ? m.ik1 : null,
      };
      if (e.ik3 || e.ik1) out.push(e);
    }
    return out;
  },

  _faultEntriesNow() {
    return this.showFaultMarkers ? this._faultEntriesFor() : [];
  },

  // Highest and lowest fault current over `entries` for the enabled kinds
  _faultExtremes(entries) {
    const o = this._fo();
    let hi = null, lo = null;
    const haveMin = !!(AppState.freshResult('faultResultsMin') && AppState.freshResult('faultResultsMin').buses);
    for (const e of entries) {
      if (e.extra) continue;
      const vals = [];
      if (o.ik3 && e.ik3) vals.push({ kA: e.ik3, kind: '3Φ', min: false });
      if (o.ik1 && e.ik1) vals.push({ kA: e.ik1, kind: 'SLG', min: false });
      for (const v of vals) {
        if (!hi || this._faultAmps(v.kA, e.kv) > hi.amps) hi = { amps: this._faultAmps(v.kA, e.kv), kA: v.kA, kind: v.kind, name: e.name };
      }
      // Lowest: minimum study when there is one, else the lowest value of the maximum study
      const lows = [];
      if (o.ik3 && (e.mn3 || e.ik3)) lows.push({ kA: e.mn3 || e.ik3, kind: '3Φ' });
      if (o.ik1 && (e.mn1 || e.ik1)) lows.push({ kA: e.mn1 || e.ik1, kind: 'SLG' });
      for (const v of lows) {
        const a = this._faultAmps(v.kA, e.kv);
        if (!lo || a < lo.amps) lo = { amps: a, kA: v.kA, kind: v.kind, name: e.name, fromMin: haveMin && !!(e.mn3 || e.mn1) };
      }
    }
    return { hi, lo };
  },

  // The fault range one device has to work across, in the device's own amps: the highest and
  // the lowest through-current over the buses it clears. Ik1 through-currents are the study's
  // 3-phase branch current scaled by that bus's Ik1/Ik\u2033 ratio. The lowest uses the
  // minimum study when there is one, else the lowest value in the maximum study.
  _deviceFaultRange(dev) {
    const fr = AppState.freshResult('faultResults');
    if (!fr || !fr.buses) return null;
    const list = this._faultReach().get(this._endpointCompId(dev));
    if (!list || !list.length) return null;
    const o = this._fo();
    const frMin = (AppState.freshResult('faultResultsMin') && AppState.freshResult('faultResultsMin').buses) || null;
    let iMax = 0, iMin = Infinity, maxBus = '', minBus = '', minKind = '', usedMin = false;
    for (const { node, i3 } of list) {
      const r = fr.buses[node];
      const name = AppState.components.get(node)?.props?.name || r.bus_name || node;
      const ratio1 = r.ik3 > 0 && r.ik1 > 0 ? r.ik1 / r.ik3 : null;
      const hi = o.ik3 ? i3 : (o.ik1 && ratio1 ? i3 * ratio1 : 0);
      if (hi * 1000 > iMax) { iMax = hi * 1000; maxBus = name; }
      const m = frMin && frMin[node];
      const mb = m && (m.branches || []).find(x => x.element_id === this._endpointCompId(dev));
      const i3m = mb && mb.ik_ka > 0 ? mb.ik_ka : null;
      const ratio1m = m && m.ik3 > 0 && m.ik1 > 0 ? m.ik1 / m.ik3 : ratio1;
      const cands = [];
      if (o.ik3) cands.push({ kA: i3m != null ? i3m : i3, kind: '3\u03A6', min: i3m != null });
      if (o.ik1 && ratio1m) cands.push({ kA: (i3m != null ? i3m : i3) * ratio1m, kind: 'SLG', min: i3m != null });
      for (const c of cands) {
        if (c.kA * 1000 < iMin) { iMin = c.kA * 1000; minBus = name; minKind = c.kind; usedMin = c.min; }
      }
    }
    if (!(iMax > 0) || !isFinite(iMin)) return null;
    return { iMax, iMin: Math.min(iMin, iMax), maxBus, minBus, minKind, usedMin };
  },

  // ══════════════════════════════════════════════════════════════════════════
  // ── Check tables (TCC tab): Coordination, Fault levels, Sequence, Distance ──
  // Drawn like the results panel on the single line (same rp-* classes):
  // summary + outcome, Needs attention and a name filter, a section per table
  // with sortable columns, a status dot per row, a click opens the row's
  // reasons and acts on the chart. Model: { summary, outcome?, notes, pre, sections:
  // [{ id, title, nameLabel, cols: [{ key, label, num, title }], tools,
  // rows: [{ id, name, status, cells: { key: { v, t } }, reasons, detail, search }] }], foot }
  // ══════════════════════════════════════════════════════════════════════════
  _tblState: {},
  _tblLast: {},

  _tst(key) { return this._tblState[key] || (this._tblState[key] = { attn: false, filter: '', sort: {}, open: null }); },
  _tc(v, t) { return { v, t: t == null ? (v == null ? '—' : escHtml(String(v))) : t }; },

  _tblRows(key, sec) {
    const st = this._tst(key);
    let rows = sec.rows;
    if (st.attn) rows = rows.filter(r => r.status === 'fail' || r.status === 'warn');
    const f = st.filter.trim().toLowerCase();
    if (f) rows = rows.filter(r => (r.search || r.name).toLowerCase().includes(f));
    const s = st.sort[sec.id] || sec.defaultSort;
    if (s) {
      const rank = { fail: 0, warn: 1, ok: 2, info: 3 };
      const val = (r) => s.col === 'name' ? String(r.name) : s.col === 'status' ? rank[r.status] : r.cells[s.col]?.v;
      rows = [...rows].sort((a, b) => {
        const x = val(a), y = val(b);
        if (x == null && y == null) return 0;
        if (x == null) return 1;
        if (y == null) return -1;
        const c = (typeof x === 'number' && typeof y === 'number') ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true });
        return c * s.dir;
      });
    }
    return rows;
  },

  // Draw model `m` into `host` as table set `key`; onPick(row) runs on a row click
  _tblRender(key, host, m, onPick) {
    if (!host) return;
    this._tblLast[key] = { host, m, onPick };
    const st = this._tst(key);
    let nFail = 0, nWarn = 0, nRows = 0;
    for (const s of m.sections || []) for (const r of s.rows || []) { nRows++; if (r.status === 'fail') nFail++; else if (r.status === 'warn') nWarn++; }
    const attn = nFail + nWarn;
    const outcome = m.outcome != null ? m.outcome : !nRows ? ''
      : attn ? `${nFail ? `<b class="rp-fail">${nFail} fail</b>` : '0 fail'} · ${nWarn ? `<b class="rp-warn">${nWarn} warning${nWarn === 1 ? '' : 's'}</b>` : '0 warnings'}`
        : (m.sections.every(s => (s.rows || []).every(r => r.status === 'info')) ? `${nRows} row${nRows === 1 ? '' : 's'}` : '<b class="rp-ok">all clear</b>');
    const icon = { fail: '✗', warn: '⚠', info: 'ⓘ', ok: '✓' };
    const notes = (m.notes || []).length ? `<div class="rp-notes">${m.notes.map(x => `<div class="rp-note rp-note-${escHtml(x.level)}">${icon[x.level] || '⚠'} ${x.html || escHtml(x.text)}</div>`).join('')}</div>` : '';
    let body = '';
    for (const sec of m.sections || []) {
      const tools = sec.tools || '';
      if (!sec.rows) { body += `<section class="rp-sec"><div class="rp-sec-head"><span class="rp-sec-title">${escHtml(sec.title || '')}</span>${tools}</div><div class="rp-html">${sec.html || ''}</div></section>`; continue; }
      const rows = this._tblRows(key, sec);
      const s = st.sort[sec.id] || sec.defaultSort || {};
      const th = (k, label, num, title) => {
        const on = s.col === k;
        return `<th class="${num ? 'rp-num' : ''}" data-tbl-sort="${escHtml(sec.id)}:${escHtml(k)}" aria-sort="${on ? (s.dir > 0 ? 'ascending' : 'descending') : 'none'}"${title ? ` title="${escHtml(title)}"` : ''}>${escHtml(label)}${on ? (s.dir > 0 ? ' ▲' : ' ▼') : ''}</th>`;
      };
      body += `<section class="rp-sec" data-tbl-sec="${escHtml(sec.id)}"><div class="rp-sec-head"><span class="rp-sec-title">${escHtml(sec.title)}</span><span class="rp-sec-n">${rows.length === sec.rows.length ? rows.length : `${rows.length} of ${sec.rows.length}`}</span>${tools}</div>`;
      if (!rows.length) { body += `<p class="rp-empty">${sec.rows.length ? 'No rows match.' : escHtml(sec.empty || 'None.')}</p></section>`; continue; }
      body += `<div class="rp-scroll"><table class="rp-table"><thead><tr>${th('status', '', false, 'Status')}${th('name', sec.nameLabel || 'Name')}${sec.cols.map(c => th(c.key, c.label, c.num, c.title)).join('')}</tr></thead><tbody>`;
      for (const r of rows) {
        const rk = `${sec.id}:${r.id}`;
        const open = st.open === rk;
        body += `<tr class="rp-row rp-st-${escHtml(r.status)}${open ? ' rp-open' : ''}${r.focus ? ' tcc-row-focus' : ''}" data-tbl-row="${escHtml(rk)}" tabindex="0" aria-expanded="${open}">`
          + `<td class="rp-stc"><span class="rv-dot rv-${escHtml(r.status)}" aria-label="${escHtml(r.status)}"></span></td><td class="rp-name">${r.nameHtml || escHtml(r.name)}</td>`
          + sec.cols.map(c => `<td class="${c.num ? 'rp-num' : ''}">${r.cells[c.key] ? r.cells[c.key].t : '—'}</td>`).join('') + '</tr>';
        if (open) {
          const reasons = r.reasons || [];
          body += `<tr class="rp-detail"><td colspan="${sec.cols.length + 2}"><div class="rp-detail-in">`
            + (reasons.length ? `<ul class="rp-reasons">${reasons.map(x => `<li>${escHtml(x)}</li>`).join('')}</ul>`
              : r.detail ? '' : `<div class="rp-noreason">${r.status === 'info' ? 'Information only.' : 'Passes every check.'}</div>`)
            + (r.detail ? `<div class="rp-more">${r.detail}</div>` : '') + '</div></td></tr>';
        }
      }
      body += '</tbody></table></div></section>';
    }
    if (!(m.sections || []).length && m.empty) body = `<p class="rp-empty">${escHtml(m.empty)}</p>`;
    if (m.foot) body += `<p class="rp-foot">${escHtml(m.foot)}</p>`;
    const hasRows = (m.sections || []).some(s => s.rows && s.rows.length);
    const focusFilter = document.activeElement && document.activeElement.matches && document.activeElement.matches(`[data-tbl-filter="${key}"]`);
    host.innerHTML = `<div class="tcc-tbl">
      ${m.pre || ''}
      ${m.summary || outcome ? `<div class="rp-sum"><span class="rp-how">${escHtml(m.summary || '')}</span><span class="rp-outcome">${outcome}</span></div>` : ''}
      ${hasRows ? `<div class="rp-bar">
        <button type="button" class="rp-btn" data-tbl-attn aria-pressed="${st.attn}"${attn || st.attn ? '' : ' disabled'} title="Show only rows that fail or warn">Needs attention · ${attn}</button>
        <input type="search" class="rp-filter" data-tbl-filter="${key}" placeholder="Filter by name" value="${escHtml(st.filter)}" aria-label="Filter by name">
      </div>` : ''}
      <div class="rp-body">${notes}${body}</div></div>`;
    if (focusFilter) { const f = host.querySelector('[data-tbl-filter]'); f.focus(); f.setSelectionRange(f.value.length, f.value.length); }
    if (host._tblBound !== key) { host._tblBound = key; this._tblBind(host, key); }
    if (m.after) m.after(host); // controls inside the tables, bound on every draw
  },

  _tblRedraw(key) {
    const l = this._tblLast[key];
    if (l) this._tblRender(key, l.host, l.m, l.onPick);
  },

  // One set of delegated handlers per host (the content is redrawn often)
  _tblBind(host, key) {
    host.addEventListener('click', (e) => {
      const l = this._tblLast[key];
      if (!l || l.host !== host) return;
      const st = this._tst(key);
      const sortEl = e.target.closest('[data-tbl-sort]');
      if (sortEl) {
        const [sec, col] = sortEl.dataset.tblSort.split(':');
        const cur = st.sort[sec];
        st.sort[sec] = cur && cur.col === col ? { col, dir: -cur.dir } : { col, dir: col === 'name' || col === 'status' ? 1 : -1 };
        this._tblRedraw(key);
        return;
      }
      if (e.target.closest('[data-tbl-attn]')) { st.attn = !st.attn; this._tblRedraw(key); return; }
      if (e.target.closest('input, select, button, a, .rp-detail')) return;
      const tr = e.target.closest('[data-tbl-row]');
      if (!tr) return;
      const rk = tr.dataset.tblRow;
      st.open = st.open === rk ? null : rk;
      const secId = rk.slice(0, rk.indexOf(':')), id = rk.slice(rk.indexOf(':') + 1);
      const sec = l.m.sections.find(s => s.id === secId);
      const row = sec && sec.rows.find(r => String(r.id) === id);
      this._tblRedraw(key);
      if (row && l.onPick) l.onPick(row, st.open === rk);
      host.querySelector(`[data-tbl-row="${CSS.escape(rk)}"]`)?.focus({ preventScroll: true });
    });
    host.addEventListener('keydown', (e) => {
      const tr = e.target.closest && e.target.closest('[data-tbl-row]');
      if (tr && e.target === tr && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); tr.click(); }
    });
    host.addEventListener('input', (e) => {
      if (!e.target.matches('[data-tbl-filter]')) return;
      this._tst(key).filter = e.target.value;
      this._tblRedraw(key);
    });
  },

  _fmtDt(t) { return t >= 1 ? t.toFixed(2) + ' s' : (t * 1000).toFixed(0) + ' ms'; },

  // Coordination: one row per graded pair (the worst test point)
  _wsCoordTable(resultsDiv, rows, { preview, generic, hasTopology, pathSet, visible }) {
    const busName = (id) => id ? (AppState.components.get(id)?.props?.name || id) : null;
    const st = { pass: 'ok', warn: 'warn', fail: 'fail' };
    const out = rows.map(r => {
      const cells = { up: this._tc(r.up.name) };
      const reasons = [];
      if (r.ratioRule) {
        const ratio = r.ratio > 0 ? `${r.ratio.toFixed(2)}:1` : '?:1';
        cells.at = this._tc(null);
        cells.margin = this._tc(r.ratio || null, `fuse ratio ${ratio}`);
        cells.req = this._tc(1.6, '≥ 1.6:1');
        cells.slack = this._tc(null);
        if (r.status !== 'pass') reasons.push(`Fuse ratio ${ratio}: fuse-to-fuse selectivity needs at least 1.6:1 (2:1 recommended).`);
      } else {
        const bus = busName(r.tp.busId);
        cells.at = this._tc(r.tp.amps, `${this._fmtKA(r.tp.amps)}${bus ? ` <span class="tcc-coord-info">${escHtml(bus)} ${r.tp.earth ? 'SLG' : '3Φ'}</span>` : ''}`);
        cells.margin = this._tc(r.margin, `<span class="${r.status === 'fail' ? 'tcc-margin-fail' : ''}">${this._fmtDt(r.margin)}</span>`);
        cells.req = this._tc(r.required, this._fmtDt(r.required));
        cells.slack = this._tc(r.slack, (r.slack < 0 ? '−' : '+') + this._fmtDt(Math.abs(r.slack)));
        if (r.status === 'fail') reasons.push(`${r.up.name} trips only ${this._fmtDt(r.margin)} after ${r.down.name} at ${this._fmtKA(r.tp.amps)}${bus ? ` (${bus} ${r.tp.earth ? 'earth fault' : '3-phase'})` : ''}; the grading margin is ${this._fmtDt(r.required)}.`);
        else if (r.status === 'warn') reasons.push('Graded, with a note on this pair.');
      }
      if (r.assumed) reasons.push('Order assumed: no source-to-load path was found between these two, so the faster one is taken as downstream.');
      return { id: r.key, name: r.down.name, status: st[r.status], cells, reasons, focus: r.key === this._pairFocus,
        search: `${r.down.name} ${r.up.name}`, detail: reasons.length ? '' : '' };
    });
    const notes = [];
    if (generic) notes.push({ level: 'info', text: 'No fault study in this project: pairs are graded at generic test currents (500 A – 20 kA). Run Fault Analysis to grade at the real fault levels.' });
    if (!hasTopology && rows.length) notes.push({ level: 'warn', text: 'Order assumed — no source-to-load topology found.' });
    if (!pathSet && this._miniSLDEndpointDeviceIdx < 0 && rows.length > 12) notes.push({ level: 'info', text: 'Set a furthest grading point (⇥ on a device) to check one path at a time.' });
    this._tblRender('coord', resultsDiv, {
      pre: preview,
      summary: `Grading margin ${this._fmtDt(this.gradingMargin || 0.3)}${pathSet ? ' · on this path' : ''} · click a pair to show it on the chart`,
      notes,
      sections: [{ id: 'pairs', title: 'Graded pairs', nameLabel: hasTopology ? 'Downstream' : 'Downstream (assumed)', defaultSort: { col: 'status', dir: 1 },
        empty: `No ${hasTopology ? 'in-series' : 'comparable'} device pairs to grade${pathSet ? ' on this path' : ''}.`,
        cols: [{ key: 'up', label: hasTopology ? 'Upstream' : 'Upstream (assumed)' },
          { key: 'at', label: 'At current', num: true, title: 'The test point with the least margin (a fault-study level where there is one)' },
          { key: 'margin', label: 'Margin', num: true, title: 'Upstream trip time minus downstream trip time' },
          { key: 'req', label: 'Required', num: true, title: 'The grading margin this pair needs' },
          { key: 'slack', label: 'Slack', num: true, title: 'Margin minus required: negative fails' }],
        rows: out }],
      foot: visible.some(d => d.deviceType === 'fuse') ? 'Fuse curves are a representative gG characteristic fitted to the IEC 60269-1 gates, not a manufacturer’s curve — confirm final fuse grading against manufacturer data.' : '',
    }, (row) => this._focusPair(row.id));
  },

  // Detect miscoordination: one row per issue (replaces the pair table until the next check)
  _wsMiscoordTable(resultsDiv, message, violations) {
    const sev = { critical: 'fail', warning: 'warn', marginal: 'warn' };
    const fmt = (t) => this._fmtDt(t);
    this._tblRender('coord', resultsDiv, {
      summary: 'Detect miscoordination · every pair on every path, at every fault level',
      outcome: message ? '' : !violations || !violations.length ? '<b class="rp-ok">no miscoordination</b>' : undefined,
      notes: message ? [{ level: 'info', text: String(message).replace(/<[^>]+>/g, '') }] : [],
      sections: message ? [] : [{ id: 'mis', title: 'Miscoordination', nameLabel: 'Downstream', defaultSort: { col: 'status', dir: 1 },
        empty: 'No miscoordination detected: every device trips in the right order.',
        cols: [{ key: 'up', label: 'Upstream' }, { key: 'issue', label: 'Issue' },
          { key: 'at', label: 'At', num: true }, { key: 'tu', label: 'Upstream t', num: true }, { key: 'td', label: 'Downstream t', num: true }],
        rows: (violations || []).map((v, i) => ({ id: String(i), name: v.downstream || '—', status: sev[v.severity] || 'warn',
          search: `${v.downstream || ''} ${v.upstream || ''}`,
          reasons: [v.issue], cells: { up: this._tc(v.upstream || '—'), issue: this._tc(v.issue),
            at: this._tc(v.current ?? null, v.current != null ? this._fmtKA(v.current) : '—'),
            tu: this._tc(v.tUpstream ?? null, v.tUpstream != null ? fmt(v.tUpstream) : '—'),
            td: this._tc(v.tDownstream ?? null, v.tDownstream != null ? fmt(v.tDownstream) : '—') } })) }],
      foot: 'Change a setting, or press Detect again, to go back to the graded pairs.',
    }, (row) => {
      const v = violations[+row.id];
      const up = v && this.devices.find(d => d.name === v.upstream), dn = v && this.devices.find(d => d.name === v.downstream);
      if (up && dn) this._focusPair(`${up.id}|${dn.id}`);
    });
  },

  // Fault levels: trip times at the highest and lowest fault, then the buses
  _wsFaultTables(host) {
    const fr = AppState.freshResult('faultResults');
    if (!fr || !fr.buses) {
      this._tblRender('fault', host, { sections: [], empty: 'No fault study in this project. Run Fault Analysis to see fault levels, and trip times at the highest and lowest fault.' });
      return;
    }
    const o = this._fo();
    const hasMin = !!(AppState.freshResult('faultResultsMin') && AppState.freshResult('faultResultsMin').buses);
    const devs = this._getVisibleDevicesForTab().filter(d => d.visible && d.deviceType !== 'motor_start' && d.deviceType !== 'custom_curve')
      .map(d => ({ d, r: this._deviceFaultRange(d) })).filter(x => x.r);
    const tCell = (t, limit, slowAt) => {
      if (limit) return this._tc(t != null && isFinite(t) ? t : null, `${t == null || !isFinite(t) ? 'ok' : this._fmtTime(t)} <span class="tcc-coord-info">limit</span>`);
      if (t == null || !isFinite(t) || t <= 0) return this._tc(Infinity, '<span class="tcc-ft-bad">no trip</span>');
      const slow = slowAt && t > this.MIN_FAULT_SLOW_S;
      return this._tc(t, `<span class="${slow ? 'tcc-ft-slow' : ''}">${this._fmtTime(t)}</span>`);
    };
    const devRows = devs.map(({ d, r }) => {
      const tMin = this._deviceTripTime(d, r.iMin), tMax = this._deviceTripTime(d, r.iMax);
      const limit = d.deviceType === 'cable_thermal' || d.deviceType === 'xfmr_thermal';
      const reasons = [];
      let status = limit ? 'info' : 'ok';
      if (!limit) {
        if (!(tMin > 0 && isFinite(tMin))) { status = 'fail'; reasons.push(`Does not trip at the lowest fault, ${this._fmtKA(r.iMin)} (${r.minBus} ${r.minKind}).`); }
        else if (tMin > this.MIN_FAULT_SLOW_S) { status = 'warn'; reasons.push(`Takes ${this._fmtTime(tMin)} at the lowest fault, ${this._fmtKA(r.iMin)} (${r.minBus} ${r.minKind}) — slower than ${this.MIN_FAULT_SLOW_S} s.`); }
        if (!(tMax > 0 && isFinite(tMax))) { status = 'fail'; reasons.push(`Does not trip at the highest fault, ${this._fmtKA(r.iMax)} (${r.maxBus}).`); }
      }
      return { id: String(this.devices.indexOf(d)), name: d.name, status, reasons,
        nameHtml: `<span class="tcc-grid-swatch" style="background:${escHtml(d.color)}"></span>${escHtml(d.name)}`,
        cells: {
          imin: this._tc(r.iMin, `${this._fmtKA(r.iMin)} <span class="tcc-coord-info">${escHtml(r.minBus)} ${r.minKind}</span>`),
          tmin: tCell(tMin, limit, true),
          imax: this._tc(r.iMax, `${this._fmtKA(r.iMax)} <span class="tcc-coord-info">${escHtml(r.maxBus)}</span>`),
          tmax: tCell(tMax, limit, false) } };
    });
    const extra = new Set(o.extra);
    const entries = this._faultEntriesFor(this._faultPaneAll ? 'all' : undefined);
    const n2 = (x) => x ? x.toFixed(2) : '—';
    const busRows = entries.map(e => ({ id: e.id, name: e.name, status: 'info',
      reasons: e.inScope ? [] : ['Off the chart’s scope (not on the path or tab shown).'],
      nameHtml: `${escHtml(e.name)}${e.inScope ? '' : ' <span class="tcc-coord-info">off scope</span>'}`,
      cells: {
        show: this._tc(extra.has(e.id) ? 1 : 0, `<input type="checkbox" data-fault-bus="${escHtml(e.id)}" ${extra.has(e.id) ? 'checked' : ''} aria-label="Show ${escHtml(e.name)} on the chart">`),
        kv: this._tc(e.kv ?? null), ik3: this._tc(e.ik3 || null, n2(e.ik3)), ik1: this._tc(e.ik1 || null, n2(e.ik1)),
        mn1: this._tc(e.mn1 || null, n2(e.mn1)), ip: this._tc(e.ip || null, n2(e.ip)) } }));
    this._tblRender('fault', host, {
      summary: `Ik″ from the last Fault Analysis${hasMin ? ' · minimum from the minimum-fault study' : ''}`,
      notes: hasMin ? [] : [{ level: 'info', text: 'No minimum-fault study: the lowest fault is the lower of Ik1 and Ik″ 3-phase from the maximum study — an estimate. Run Fault Analysis to refresh it.' }],
      sections: [
        { id: 'trip', title: 'Trip time at the highest and the lowest fault', nameLabel: 'Device', empty: 'No visible device is reached by the study.',
          cols: [{ key: 'imin', label: 'Lowest fault', num: true }, { key: 'tmin', label: 'Trip time', num: true, title: `Amber when slower than ${this.MIN_FAULT_SLOW_S} s` },
            { key: 'imax', label: 'Highest fault', num: true }, { key: 'tmax', label: 'Trip time', num: true }],
          rows: devRows.sort((a, b) => this._depthOf(this.devices[+a.id]) - this._depthOf(this.devices[+b.id])) },
        { id: 'buses', title: 'Fault levels (kA)', nameLabel: 'Bus', defaultSort: { col: 'ik3', dir: -1 }, empty: 'No buses in scope.',
          tools: `<button type="button" class="rp-btn rp-small" id="btn-tcc-fault-all" aria-pressed="${!!this._faultPaneAll}" title="${this._faultPaneAll ? 'Only the buses on the chart’s scope' : 'Every bus of the study'}">${this._faultPaneAll ? 'Buses in scope' : 'All buses'}</button>`,
          cols: [{ key: 'show', label: 'Show', title: 'Mark this bus’s fault on the chart' }, { key: 'kv', label: 'kV', num: true },
            { key: 'ik3', label: 'Ik″ 3Φ', num: true }, { key: 'ik1', label: 'Ik1', num: true },
            ...(hasMin ? [{ key: 'mn1', label: 'Ik1 min', num: true }] : []), { key: 'ip', label: 'ip', num: true }],
          rows: busRows },
      ],
      after: (h) => {
        h.querySelectorAll('[data-fault-bus]').forEach(cb => cb.addEventListener('change', () => this._toggleFaultBus(cb.dataset.faultBus, cb.checked)));
        h.querySelector('#btn-tcc-fault-all')?.addEventListener('click', () => { this._faultPaneAll = !this._faultPaneAll; this._renderFaultPane(); });
      },
    }, (row) => { if (/^\d+$/.test(row.id) && this.devices[+row.id]) this.selectDevice(+row.id); });
  },

  // Sequence of operation: one row per faulted bus
  _wsSequenceTable(host, busResults, errorMessage) {
    if (errorMessage || !busResults || !busResults.length) {
      this._tblRender('seq', host, { sections: [], empty: errorMessage ? String(errorMessage).replace(/<[^>]+>/g, '') : 'No buses with fault results found on protection paths.' });
      return;
    }
    const roleIcon = { primary: '①', backup: '②', final: '③', failed: '✘' };
    const roleClass = { primary: 'tcc-role-primary', backup: 'tcc-role-backup', final: 'tcc-role-final', failed: 'tcc-role-failed' };
    const opCell = (op) => op ? this._tc(op.operates ? op.tripTime : Infinity, `${escHtml(op.name)} <span class="tcc-coord-info">${op.operates ? this._fmtTime(op.tripTime) : 'no trip'}</span>`) : this._tc(null);
    const rows = busResults.map((b, i) => {
      const byRole = (role) => b.sequence.find(op => op.role === role);
      const worst = b.violations.some(v => v.severity === 'critical') ? 'fail' : b.violations.length ? 'warn' : 'ok';
      const timeline = b.sequence.map(op => `<span class="tcc-seq-device ${roleClass[op.role] || ''}">${roleIcon[op.role] || ''} ${escHtml(op.name)}: ${op.operates ? this._fmtTime(op.tripTime) : 'NO TRIP'}</span>`).join('<span class="tcc-seq-arrow">→</span>');
      return { id: String(i), name: b.busName, status: worst,
        search: `${b.busName} ${b.sequence.map(op => op.name).join(' ')}`,
        reasons: b.violations.map(v => v.message).concat((b.backupNotes || []).map(v => v.message).filter(Boolean)),
        detail: `<div class="tcc-seq-timeline">${timeline}</div>`,
        cells: { i: this._tc(b.faultCurrentA, `${this._fmtKA(b.faultCurrentA)} <span class="tcc-coord-info">${escHtml(b.faultType || '')}</span>`),
          p: opCell(byRole('primary')), b: opCell(byRole('backup')), f: opCell(byRole('final')),
          clr: this._tc(b.clearedAtS, b.clearedAtS != null ? this._fmtTime(b.clearedAtS) : '<span class="tcc-ft-bad">not cleared</span>') } };
    });
    this._tblRender('seq', host, {
      summary: 'Primary → backup → final at each faulted bus · click a bus for its timeline',
      sections: [{ id: 'buses', title: 'Faulted buses', nameLabel: 'Bus', defaultSort: { col: 'status', dir: 1 },
        cols: [{ key: 'i', label: 'Fault', num: true }, { key: 'p', label: '① Primary' }, { key: 'b', label: '② Backup' },
          { key: 'f', label: '③ Final' }, { key: 'clr', label: 'Cleared', num: true, title: 'Trip plus breaker opening time of the device that clears it' }],
        rows }],
    }, (row, open) => {
      const b = busResults[+row.id];
      const p = b && b.sequence.find(op => op.role === 'primary');
      if (open && p && p.device) { const i = this.devices.indexOf(p.device); if (i >= 0 && i !== this.selectedDeviceIndex) this.selectDevice(i); }
    });
  },

  // Distance zones: one row per relay, configured against computed reach
  _wsDistanceTable(host, rows, staleFault) {
    if (typeof rows === 'string') { this._tblRender('dist', host, { sections: [], empty: rows }); return; }
    const out = rows.map(row => {
      const name = row.relay.props?.name || row.relay.id;
      if (row.error) return { id: row.relay.id, name, status: 'warn', reasons: [row.error], cells: {} };
      const { result, cfg, flags } = row;
      const z = (n) => {
        const c = cfg[`z${n}`], k = result[`z${n}Computed`];
        const bad = flags.some(f => f.startsWith(`Zone ${n}`));
        return this._tc(c, `<span class="${bad ? 'tcc-margin-fail' : ''}">${c.toFixed(2)}</span> <span class="tcc-coord-info">/ ${k != null ? k.toFixed(2) : '—'}</span>`);
      };
      return { id: row.relay.id, name, status: flags.length ? 'warn' : 'ok', reasons: flags,
        cells: { z1: z(1), z2: z(2), z3: z(3), inf: this._tc(result.infeedFactor ?? null, result.infeedFactor != null ? result.infeedFactor.toFixed(2) + '×' : '—') },
        detail: `<button type="button" class="rp-btn rp-small tcc-apply-distance-zones" data-relay-id="${escHtml(row.relay.id)}" data-z1="${escHtml(result.z1Computed)}" data-z2="${escHtml(result.z2Computed)}" data-z3="${escHtml(result.z3Computed)}">Apply computed zones to ${escHtml(name)}</button>` };
    });
    this._tblRender('dist', host, {
      summary: 'Configured reach / computed reach (Ω), from the line and transformer impedances and the infeed · click a relay for its notes',
      notes: staleFault ? [{ level: 'warn', text: 'Fault results are missing or out of date: the infeed-corrected checks are skipped until Fault Analysis is run again. The reach without infeed is still shown.' }] : [],
      sections: [{ id: 'relays', title: 'Distance relays', nameLabel: 'Relay',
        cols: [{ key: 'z1', label: 'Z1', num: true }, { key: 'z2', label: 'Z2', num: true }, { key: 'z3', label: 'Z3', num: true },
          { key: 'inf', label: 'Infeed', num: true, title: 'Infeed factor at the remote bus, from the fault study' }],
        rows: out }],
      after: (h) => this._bindApplyZones(h),
    }, (row) => { const i = this.devices.findIndex(d => d.id === row.id); if (i >= 0 && i !== this.selectedDeviceIndex) this.selectDevice(i); });
  },

  _fmtTime(t) {
    if (t == null || !isFinite(t)) return 'no trip';
    return t >= 1 ? t.toFixed(2) + ' s' : (t * 1000).toFixed(t < 0.01 ? 1 : 0) + ' ms';
  },
  _fmtKA(a) { return a >= 1000 ? (a / 1000).toFixed(a >= 10000 ? 1 : 2) + ' kA' : Math.round(a) + ' A'; },

  // Same fault sets the strip / lines draw, as {amps, label} for Fit and the cursor jump list
  _faultLevelsForView() {
    const o = this._fo();
    const out = [];
    for (const e of this._faultEntriesNow()) {
      for (const k of this.FAULT_KINDS) {
        if (k.key === 'ip' || !o[k.key] || !e[k.key]) continue;
        out.push({ amps: this._faultAmps(e[k.key], e.kv), label: `${e.name} ${k.label} ${e[k.key].toFixed(2)} kA` });
        const mn = k.key === 'ik3' ? e.mn3 : e.mn1;
        if (mn) out.push({ amps: this._faultAmps(mn, e.kv), label: `${e.name} ${k.label} min ${mn.toFixed(2)} kA` });
      }
    }
    return out;
  },

  _faultAmpsForView() {
    return this._faultLevelsForView().map(f => f.amps);
  },

  // ── Drawing ──

  _faultStripKinds() {
    const o = this._fo();
    return this.FAULT_KINDS.filter(k => o[k.key]);
  },

  _drawFaultMarkers(ctx) {
    const entries = this._faultEntries;
    if (!this.showFaultMarkers || !entries.length) return;
    const o = this._fo();
    const { hi, lo } = this._faultExtremes(entries);
    const inX = (a) => { const x = this._currentToX(a); return x >= this.plotLeft && x <= this.plotRight ? x : null; };

    ctx.save();
    // Working range on each curve + trip times at the highest and the lowest fault
    if (o.range || o.tmax || o.tmin) {
      const selIdx = this.selectedDeviceIndex;
      for (const dev of this._getVisibleDevicesForTab()) {
        if (!dev.visible || dev.deviceType === 'motor_start' || dev.deviceType === 'custom_curve') continue;
        const rng = this._deviceFaultRange(dev);
        if (!rng) continue;
        const devIdx = this.devices.indexOf(dev);
        const emphasise = !this._busy || devIdx === selIdx || devIdx === this._hoverDevIdx;
        if (o.range && (emphasise || !this._busy)) {
          ctx.beginPath();
          let started = false;
          for (let k = 0; k <= 40; k++) {
            const i = rng.iMin * Math.pow(rng.iMax / rng.iMin, k / 40);
            const t = this._deviceTripTime(dev, i);
            if (!isFinite(t) || t <= 0) { started = false; continue; }
            const x = this._currentToX(this._scaleCurrent(i, dev)), y = this._timeToY(t);
            if (started) ctx.lineTo(x, y); else { ctx.moveTo(x, y); started = true; }
          }
          ctx.strokeStyle = dev.color; ctx.lineWidth = 5; ctx.globalAlpha = this._busy ? 0.5 : 0.85; ctx.lineCap = 'round';
          ctx.stroke();
          ctx.globalAlpha = 1; ctx.lineCap = 'butt';
        }
        const dots = [];
        if (o.tmax) dots.push({ i: rng.iMax, tag: 'max' });
        if (o.tmin && rng.iMin < rng.iMax * 0.999) dots.push({ i: rng.iMin, tag: 'min' });
        for (const d of dots) {
          const t = this._deviceTripTime(dev, d.i);
          const x = this._currentToX(this._scaleCurrent(d.i, dev));
          if (x < this.plotLeft || x > this.plotRight) continue;
          if (!isFinite(t) || t <= 0) {
            // Does not trip at this current: a red cross on the axis at that current
            if (d.tag === 'min' && emphasise) {
              ctx.strokeStyle = '#c62828'; ctx.lineWidth = 2;
              ctx.beginPath(); ctx.moveTo(x - 4, this.plotBottom - 12); ctx.lineTo(x + 4, this.plotBottom - 4);
              ctx.moveTo(x + 4, this.plotBottom - 12); ctx.lineTo(x - 4, this.plotBottom - 4); ctx.stroke();
            }
            continue;
          }
          const y = this._timeToY(t);
          if (y < this.plotTop || y > this.plotBottom) continue;
          ctx.beginPath(); ctx.arc(x, y, 4.5, 0, Math.PI * 2);
          ctx.fillStyle = d.tag === 'max' ? dev.color : '#ffffff'; ctx.fill();
          ctx.strokeStyle = dev.color; ctx.lineWidth = d.tag === 'max' ? 1.5 : 2.2; ctx.stroke();
          if (emphasise) {
            const txt = `${this._fmtTime(t)}${d.tag === 'min' ? ' @min' : ''}`;
            ctx.font = '600 10px -apple-system, BlinkMacSystemFont, sans-serif';
            const w = ctx.measureText(txt).width;
            const lx = d.tag === 'max' ? x + 7 : x - 7 - w;
            ctx.fillStyle = 'rgba(255,255,255,0.9)'; ctx.fillRect(lx - 2, y - 7, w + 4, 13);
            ctx.fillStyle = dev.color; ctx.textAlign = 'left'; ctx.fillText(txt, lx, y + 3);
          }
        }
      }
    }

    // Summary lines: highest and lowest fault in scope
    const drawLine = (amps, color, text, yOff, dash) => {
      const x = inX(amps);
      if (x == null) return null;
      ctx.setLineDash(dash || [5, 4]); ctx.strokeStyle = color; ctx.lineWidth = 1.5; ctx.globalAlpha = 0.85;
      ctx.beginPath(); ctx.moveTo(x, this.plotTop); ctx.lineTo(x, this.plotBottom); ctx.stroke();
      ctx.setLineDash([]); ctx.globalAlpha = 1;
      ctx.font = '600 11px -apple-system, BlinkMacSystemFont, sans-serif';
      const w = ctx.measureText(text).width + 10;
      const right = x + 6 + w <= this.plotRight;
      const bx = right ? x + 4 : x - 4 - w, by = this.plotTop + 4 + yOff + (o.arrows ? 44 : 0);
      ctx.fillStyle = 'rgba(255,255,255,0.92)'; ctx.fillRect(bx, by, w, 17);
      ctx.strokeStyle = color; ctx.lineWidth = 1; ctx.strokeRect(bx, by, w, 17);
      ctx.fillStyle = color; ctx.textAlign = 'left'; ctx.fillText(text, bx + 5, by + 12.5);
      return x;
    };
    if (o.lines) {
      let xHi = null;
      if (hi) xHi = drawLine(hi.amps, '#b71c1c', `Isc max ${this._fmtKA(hi.amps)} · ${hi.name} ${hi.kind}`, 0);
      if (lo && (!hi || Math.abs(lo.amps - hi.amps) > 1)) {
        const xLo = inX(lo.amps);
        const close = xHi != null && xLo != null && Math.abs(xLo - xHi) < 230;
        drawLine(lo.amps, '#0d47a1', `If min ${this._fmtKA(lo.amps)} · ${lo.name} ${lo.kind}${lo.fromMin ? '' : ' (est.)'}`, close ? 22 : 0);
      }
    }
    // Buses ticked in the Fault levels tab get their own line
    for (const e of entries) {
      if (!this._fo().extra.includes(e.id)) continue;
      for (const k of this.FAULT_KINDS) {
        if (!o[k.key] || !e[k.key]) continue;
        drawLine(this._faultAmps(e[k.key], e.kv), k.color, `${e.name} ${k.label} ${e[k.key].toFixed(2)} kA`, 44 + (k.key === 'ik1' ? 20 : 0), [2, 3]);
      }
    }
    ctx.restore();
  },

  // ETAP-style fault arrows: each visible curve's lowest fault (the minimum it must still
  // clear) as an arrow down from the top axis, its highest fault as an arrow up from the
  // bottom axis, in the curve's colour. Currents are the device's own through-currents
  // (`_deviceFaultRange`); hover / tap an arrow for the bus, the kind and the trip time.
  _drawFaultArrows(ctx) {
    this._faultTicks = [];
    const o = this._fo();
    if (!this.showFaultMarkers || !o.arrows) return;
    const selIdx = this.selectedDeviceIndex;
    const arrows = { top: [], bottom: [] };
    for (const dev of this._getVisibleDevicesForTab()) {
      if (!dev.visible || dev.deviceType === 'motor_start' || dev.deviceType === 'custom_curve') continue;
      const r = this._deviceFaultRange(dev);
      if (!r) continue;
      const idx = this.devices.indexOf(dev);
      const dim = selIdx >= 0 && idx !== selIdx;
      const mk = (i, tag) => ({ dev, i, tag, dim, x: this._currentToX(this._scaleCurrent(i, dev)) });
      arrows.bottom.push({ ...mk(r.iMax, 'max'), bus: r.maxBus, kind: o.ik3 ? '3\u03A6' : 'SLG' });
      arrows.top.push({ ...mk(r.iMin, 'min'), bus: r.minBus, kind: r.minKind, est: !r.usedMin });
    }
    const limitDev = (d) => d.deviceType === 'cable_thermal' || d.deviceType === 'xfmr_thermal';
    const L = 16, HW = 4.5;
    ctx.save();
    ctx.font = '600 10px -apple-system, BlinkMacSystemFont, sans-serif';
    for (const edge of ['top', 'bottom']) {
      const list = arrows[edge].filter(a => a.x >= this.plotLeft - 0.5 && a.x <= this.plotRight + 0.5).sort((a, b) => a.x - b.x);
      const rowsEnd = [-Infinity, -Infinity, -Infinity];
      // Selected curve last, so its arrow and label sit on top
      for (const a of [...list.filter(a => a.dim), ...list.filter(a => !a.dim)]) {
        const y0 = edge === 'top' ? this.plotTop : this.plotBottom;
        const dir = edge === 'top' ? 1 : -1;
        const tipY = y0 + dir * L;
        ctx.globalAlpha = a.dim ? 0.3 : 1;
        ctx.strokeStyle = a.dev.color; ctx.fillStyle = a.dev.color; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(a.x, y0); ctx.lineTo(a.x, tipY - dir * 6); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(a.x, tipY); ctx.lineTo(a.x - HW, tipY - dir * 7); ctx.lineTo(a.x + HW, tipY - dir * 7); ctx.closePath();
        if (a.tag === 'min') { ctx.fillStyle = '#fff'; ctx.fill(); ctx.lineWidth = 1.5; ctx.stroke(); } else ctx.fill();
        this._faultTicks.push({ x: a.x - 6, y: Math.min(y0, tipY) - 2, w: 12, h: L + 4, a });
      }
      // Labels: current beside the arrow, staggered over three rows, dropped when none fits;
      // arrows on the same spot with the same current share one label
      let prev = null;
      for (const a of list) {
        if (a.dim) continue;
        const txt = `${this._fmtKA(a.i)}${a.tag === 'min' ? ' min' : ''}`;
        if (prev && prev.txt === txt && Math.abs(prev.x - a.x) < 2) continue;
        prev = { txt, x: a.x };
        const w = ctx.measureText(txt).width + 6;
        const lx = a.x + 6;
        if (lx + w > this.plotRight) continue;
        const row = rowsEnd.findIndex(end => lx > end + 3);
        if (row < 0) continue;
        rowsEnd[row] = lx + w;
        const ly = edge === 'top' ? this.plotTop + 3 + row * 13 : this.plotBottom - 16 - row * 13;
        ctx.globalAlpha = 1;
        ctx.fillStyle = 'rgba(255,255,255,0.88)'; ctx.fillRect(lx, ly, w, 13);
        ctx.fillStyle = a.dev.color; ctx.textAlign = 'left'; ctx.fillText(txt, lx + 3, ly + 10);
      }
    }
    ctx.restore();
    // Readout text for each hit-rect
    for (const t of this._faultTicks) {
      const a = t.a;
      const tt = this._deviceTripTime(a.dev, a.i);
      const timeTxt = limitDev(a.dev)
        ? `Withstand ${tt == null || !isFinite(tt) ? 'ok' : this._fmtTime(tt)}`
        : `Trip ${!isFinite(tt) || tt <= 0 ? 'no trip' : this._fmtTime(tt)}`;
      t.title = `${a.dev.name} \u00B7 ${a.tag === 'max' ? 'highest' : 'lowest'} fault`;
      t.lines = [`${this._fmtKA(a.i)} ${a.kind} at ${a.bus}`, timeTxt];
      if (a.est) t.lines.push('Estimate: no minimum-fault study');
      t.more = 0; t.color = '#ffd54f'; // device colours can be too dark on the black readout
    }
  },

  _faultTipAt(mx, my) {
    const hits = this._faultTicks.filter(t => mx >= t.x && mx <= t.x + t.w && my >= t.y && my <= t.y + t.h);
    if (!hits.length) return null;
    if (hits.length === 1) { const t = hits[0]; return { x: mx, y: my, title: t.title, lines: t.lines, more: t.more, color: t.color }; }
    // Several arrows on one spot: one line per device
    const lines = hits.slice(0, 10).map(t => `${t.a.dev.name}: ${t.lines[0]} \u00B7 ${t.lines[1]}`);
    return { x: mx, y: my, title: `${hits.length} devices \u00B7 ${hits[0].a.tag === 'max' ? 'highest' : 'lowest'} fault`, lines, more: Math.max(0, hits.length - 10), color: hits[hits.length - 1].color };
  },

  _drawFaultTip(ctx, tip) {
    const lines = [tip.title, ...tip.lines];
    if (tip.more) lines.push(`+${tip.more} more`);
    ctx.save();
    ctx.font = '10px "SF Mono", Consolas, monospace';
    const w = Math.max(...lines.map(l => ctx.measureText(l).width)) + 12, h = lines.length * 14 + 10;
    let tx = tip.x + 10, ty = tip.y + 14;
    if (tx + w > this.plotRight + 20) tx = tip.x - w - 8;
    ctx.fillStyle = 'rgba(0,0,0,0.85)'; ctx.beginPath(); ctx.roundRect(tx, ty, w, h, 4); ctx.fill();
    ctx.textAlign = 'left';
    lines.forEach((l, i) => { ctx.fillStyle = i === 0 ? tip.color : '#fff'; ctx.fillText(l, tx + 6, ty + 5 + (i + 1) * 14 - 3); });
    ctx.restore();
  },

  _registerRelayHandles(dev) {
    const devIndex = this.devices.indexOf(dev);
    if (devIndex < 0) return;

    // Pickup handle: on the pickup line at the middle of the chart
    const pickupI = this._scaleCurrent(dev.pickup, dev);
    const px = this._currentToX(pickupI);
    const midT = Math.sqrt(this.timeMin * this.timeMax); // geometric mean
    const py = this._timeToY(midT);
    if (px >= this.plotLeft && px <= this.plotRight && py >= this.plotTop && py <= this.plotBottom) {
      this._curveHandles.push({ devIndex, mode: 'pickup', x: px, y: py, r: 7, color: dev.color });
    }

    // TDS handle: on the curve at 3× pickup
    const tdsI = dev.pickup * 3;
    const tdsT = idmtTripTime(dev.curveName, 3, dev.tds, dev.idmtMax);
    if (isFinite(tdsT) && tdsT > this.timeMin && tdsT < this.timeMax) {
      const scaledI = this._scaleCurrent(tdsI, dev);
      const tx = this._currentToX(scaledI);
      const ty = this._timeToY(tdsT);
      if (tx >= this.plotLeft && tx <= this.plotRight && ty >= this.plotTop && ty <= this.plotBottom) {
        this._curveHandles.push({ devIndex, mode: 'tds', x: tx, y: ty, r: 7, color: dev.color });
      }
    }
  },

  _registerCBHandles(dev) {
    const devIndex = this.devices.indexOf(dev);
    if (devIndex < 0) return;
    const p = dev.cbParams;
    const { ir: Ir, iInst: Im } = this._cbCurvePoints(p);

    // Thermal pickup handle: at Ir on the thermal curve
    const thermalI = Ir * 2;
    const thermalT = cbTripTime(p, thermalI);
    if (isFinite(thermalT) && thermalT > this.timeMin && thermalT < this.timeMax) {
      const scaledI = this._scaleCurrent(thermalI, dev);
      const tx = this._currentToX(scaledI);
      const ty = this._timeToY(thermalT);
      if (tx >= this.plotLeft && tx <= this.plotRight && ty >= this.plotTop && ty <= this.plotBottom) {
        this._curveHandles.push({ devIndex, mode: 'thermal', x: tx, y: ty, r: 7, color: dev.color });
      }
    }

    // Magnetic pickup handle: on the vertical drop at Im (midpoint between thermal and instantaneous)
    const magTime = cbInstantaneousClearTime(p.cb_type);
    const scaledIm = this._scaleCurrent(Im, dev);
    const mx = this._currentToX(scaledIm);
    // Compute vertical drop range: from thermal curve down to magnetic flat line
    const thermalTimeAtIm = cbTripTime({ ...p, magnetic_pickup: 9999, short_time_pickup: 0, instantaneous_pickup: 0 }, Im);
    const yDropTop = this._timeToY(Math.min(isFinite(thermalTimeAtIm) ? thermalTimeAtIm : this.timeMax, this.timeMax));
    const yDropBot = this._timeToY(magTime);
    const yMid = (yDropTop + yDropBot) / 2; // midpoint of vertical drop

    if (mx >= this.plotLeft && mx <= this.plotRight && yMid >= this.plotTop && yMid <= this.plotBottom) {
      // Handle circle on the vertical drop midpoint; hit zone spans the flat line for dragging
      this._curveHandles.push({
        devIndex, mode: 'magnetic',
        x: mx, y: yMid, r: 7, color: dev.color,
        hitRect: {
          x1: mx,
          x2: Math.min(this.plotRight, this._currentToX(this._scaleCurrent(Ir * 200, dev))),
          y: yMid,
          tolerance: 8
        }
      });
    }
  },

  // ── Transformer Thermal Damage Curve (ANSI/IEEE C57.109) ──

  /**
   * IEEE C57.109 through-fault I²t constant K, with t = K·(Ir/I)² seconds.
   * Category I (≤500 kVA 3φ): the classic t = 1250/I²_pu curve → K = 1250.
   * Category II/III/IV (>500 kVA): the frequent-fault-incidence curve's I²t
   * portion is anchored at 2 s at the maximum through-fault current
   * I_max = Ir/Z_pu, i.e. K = 2·(1/Z_pu)².
   */
  _xfmrDamageK(dev) {
    const kva = (dev.mva || 0) * 1000;
    if (kva <= 500) return 1250; // Category I
    const zPct = dev.zPercent || 8; // same typical-Z fallback as the I_max bound
    const iMaxPu = 100 / zPct;
    return 2 * iMaxPu * iMaxPu; // Category II/III/IV: t = 2 s at I_max
  },

  _drawXfmrThermal(ctx, dev) {
    const Ir = dev.ratedA;
    const zPct = dev.zPercent || 8;
    const Imax = Ir * (100 / zPct);
    const I2t = Ir * Ir * this._xfmrDamageK(dev);
    const sc = (amps) => this._scaleCurrent(amps, dev);

    ctx.strokeStyle = dev.color;
    ctx.lineWidth = 2;
    ctx.setLineDash([8, 4]);
    ctx.beginPath();

    let started = false;
    const steps = 200;
    // The C57.109 short-circuit I²t = K·Ir² portion is only valid above
    // ~3.5×Ir; below that the thermal withstand is far longer than K/I²
    const iStart = Ir * 3.5;
    const iEnd = Math.min(Imax * 1.2, this._scaleCurrentInverse(this.currentMax, dev));

    for (let i = 0; i <= steps; i++) {
      const logI = Math.log10(iStart) + (Math.log10(iEnd) - Math.log10(iStart)) * (i / steps);
      const current = Math.pow(10, logI);
      const t = I2t / (current * current);

      if (t < this.timeMin || t > this.timeMax) continue;
      const x = this._currentToX(sc(current));
      const y = this._timeToY(t);
      if (x < this.plotLeft || x > this.plotRight || y < this.plotTop || y > this.plotBottom) continue;

      if (!started) { ctx.moveTo(x, y); started = true; }
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.setLineDash([]);

    // Full-load current (FLA) line, on the LV side the curve is drawn on
    this._drawRatingLine(ctx, dev, sc(Ir), `FLA ${Math.round(Ir).toLocaleString()} A \u00B7 ${dev.mva} MVA`);

    // Magnetizing inrush point (~12×In for 0.1 s) — protection curves must sit
    // above this point and below the damage curve
    this._drawPointMarker(ctx, dev, sc(Ir * 12), 0.1, 'Inrush 12\u00D7FLA, 0.1 s');

    // Through-fault withstand: the damage curve at the maximum through-fault
    // current Ir × 100 / Z% (2 s for category II–IV, C57.109)
    const tW = I2t / (Imax * Imax);
    if (isFinite(tW) && tW > 0) this._drawPointMarker(ctx, dev, sc(Imax), tW, `Withstand ${this._fmtKA(Imax)}, ${Number(tW.toPrecision(2))} s`);

    // Label
    const labelI = Ir * 4;
    const labelT = I2t / (labelI * labelI);
    if (isFinite(labelT) && labelT > this.timeMin && labelT < this.timeMax) {
      this._drawLabel(ctx, dev, this._currentToX(sc(labelI)), this._timeToY(labelT), dev.name);
    }
  },

  // ── Cable Thermal Damage Curve (IEC 60364 adiabatic) ──
  _drawCableThermal(ctx, dev) {
    const kS = dev.kFactor * dev.sizeMm2;
    const I2t = kS * kS;
    const sc = (amps) => this._scaleCurrent(amps, dev);

    ctx.strokeStyle = dev.color;
    ctx.lineWidth = 2;
    ctx.setLineDash([8, 4]);
    ctx.beginPath();

    let started = false;
    const steps = 200;
    const iStart = dev.ratedAmps * 1.5;
    const iEnd = Math.min(Math.sqrt(I2t / this.timeMin), this._scaleCurrentInverse(this.currentMax, dev));

    if (iEnd <= iStart) { ctx.setLineDash([]); return; }

    for (let i = 0; i <= steps; i++) {
      const logI = Math.log10(iStart) + (Math.log10(iEnd) - Math.log10(iStart)) * (i / steps);
      const current = Math.pow(10, logI);
      const t = I2t / (current * current);

      if (t < this.timeMin || t > this.timeMax) continue;
      const x = this._currentToX(sc(current));
      const y = this._timeToY(t);
      if (x < this.plotLeft || x > this.plotRight || y < this.plotTop || y > this.plotBottom) continue;

      if (!started) { ctx.moveTo(x, y); started = true; }
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.setLineDash([]);

    // Ampacity line at the cable's rated current
    this._drawRatingLine(ctx, dev, sc(dev.ratedAmps), `Ampacity ${Math.round(dev.ratedAmps)} A`);

    // Label — the adiabatic assumption (no heat loss) is only valid for ≤ 5 s
    const labelI = dev.ratedAmps * 4;
    const labelT = I2t / (labelI * labelI);
    if (isFinite(labelT) && labelT > this.timeMin && labelT < this.timeMax) {
      this._drawLabel(ctx, dev, this._currentToX(sc(labelI)), this._timeToY(labelT), `${dev.name} (adiabatic, valid ≤ 5s)`);
    }
  },

  // ── Tooltip on hover ──
  _tooltip: null,

  _handleHover(e) {
    const rect = this.canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;

    const arrowTip = this._faultTipAt(mx, my);
    if (arrowTip || mx < this.plotLeft || mx > this.plotRight || my < this.plotTop || my > this.plotBottom) {
      this._tooltip = null;
      this._hoverDevIdx = -1;
      this._faultTip = arrowTip;
      this.render();
      return;
    }
    this._faultTip = null;

    // On a busy chart the curve under the pointer is emphasised (and labelled)
    this._hoverDevIdx = this._busy ? this._nearestDeviceAt(mx, my, 10) : -1;

    const displayCurrent = this._xToCurrent(mx); // current in reference voltage frame
    const lines = [];
    const tabDevices = this._getVisibleDevicesForTab();
    for (const dev of tabDevices) {
      if (!dev.visible) continue;
      // Convert display current back to device's actual amps
      const current = this._scaleCurrentInverse(displayCurrent, dev);
      let t = null;
      if (dev.deviceType === 'relay') {
        const M = current / dev.pickup;
        t = idmtTripTime(dev.curveName, M, dev.tds, dev.idmtMax);
        // Instantaneous (50) element
        if (dev.instPickup > 0 && current >= dev.instPickup) {
          t = Math.min(t, dev.instDelay ?? 0.05);
        }
        // Show saturated time if CT saturation applies
        if (dev.ctSat && current > dev.ctSat.iSatPrimary) {
          const effCurrent = ctEffectiveCurrent(current, dev.ctSat);
          const Msat = effCurrent / dev.pickup;
          let tSat = idmtTripTime(dev.curveName, Msat, dev.tds, dev.idmtMax);
          if (dev.instPickup > 0 && effCurrent >= dev.instPickup) {
            tSat = Math.min(tSat, dev.instDelay ?? 0.05);
          }
          if (isFinite(tSat) && tSat > 0) {
            lines.push({ name: `${dev.name} (CT sat)`, time: tSat, color: dev.color, dashed: true });
          }
        }
      } else if (dev.deviceType === 'distance_relay') {
        t = distanceRelayTripTime(dev.zones, current);
      } else if (dev.deviceType === 'fuse') {
        t = fuseTripTime(dev.fuseRating, current);
      } else if (dev.deviceType === 'cb') {
        t = cbTripTime(dev.cbParams, current);
      } else if (dev.deviceType === 'xfmr_thermal') {
        const I2t = dev.ratedA * dev.ratedA * this._xfmrDamageK(dev);
        t = current > dev.ratedA * 3.5 ? I2t / (current * current) : null;
      } else if (dev.deviceType === 'cable_thermal') {
        const kS = dev.kFactor * dev.sizeMm2;
        t = current > dev.ratedAmps ? (kS * kS) / (current * current) : null;
      }
      if (t != null && isFinite(t) && t > 0 && t <= this.timeMax) {
        let tooltipName = dev.name;
        if (dev.directional) tooltipName += ` (67${dev.direction === 'reverse' ? '\u2190' : '\u2192'})`;
        if (dev.deviceType === 'fuse') tooltipName += ' (pre-arc)';
        lines.push({ name: tooltipName, time: t, color: dev.color });
      }
    }

    if (lines.length > 6 && this._busy) {
      // Too many to read: keep the six curves nearest the pointer
      lines.sort((a, b) => Math.abs(this._timeToY(a.time) - my) - Math.abs(this._timeToY(b.time) - my));
      const more = lines.length - 6;
      lines.length = 6;
      this._tooltip = { x: mx, y: my, current: displayCurrent, lines, more };
    } else if (lines.length > 0) {
      this._tooltip = { x: mx, y: my, current: displayCurrent, lines };
    } else {
      this._tooltip = null;
    }

    // Cursor hint for curve handles and draggable labels
    let cursor = '';
    for (const h of this._curveHandles) {
      let hovering = false;
      const dx = mx - h.x, dy = my - h.y;
      const slop = e.pointerType === 'touch' ? 16 : e.pointerType === 'pen' ? 6 : 3;
      const hr2 = (h.r + slop) * (h.r + slop);
      if (dx * dx + dy * dy <= hr2) {
        hovering = true;
      } else if (h.hitRect) {
        const hr = h.hitRect;
        if (mx >= hr.x1 && mx <= hr.x2 && Math.abs(my - hr.y) <= hr.tolerance + (e.pointerType === 'touch' ? 10 : 0)) {
          hovering = true;
        }
      }
      if (hovering) {
        cursor = (h.mode === 'pickup' || h.mode === 'magnetic' || h.mode === 'thermal' || h.mode.startsWith('zone_')) ? 'ew-resize' : 'ns-resize';
        break;
      }
    }
    if (!cursor) {
      for (const lr of this._labelRects) {
        if (mx >= lr.x && mx <= lr.x + lr.w && my >= lr.y && my <= lr.y + lr.h) {
          cursor = 'grab';
          break;
        }
      }
    }
    this.canvas.style.cursor = cursor;

    this.render();
  },

  _drawTooltip(ctx, tip) {
    let currentLabel = `${tip.current.toFixed(1)} A`;
    if (this.referenceVoltage) currentLabel += ` @ ${this.referenceVoltage} kV`;
    const lines = [currentLabel];
    for (const l of tip.lines) {
      lines.push(`${l.name}: ${l.time >= 1 ? l.time.toFixed(2) + 's' : (l.time * 1000).toFixed(1) + 'ms'}`);
    }
    if (tip.more) lines.push(`+${tip.more} more \u2014 select a device or use Path only`);

    ctx.font = '10px "SF Mono", Consolas, monospace';
    const maxW = Math.max(...lines.map(l => ctx.measureText(l).width));
    const pad = 6;
    const lineH = 14;
    const boxW = maxW + pad * 2;
    const boxH = lines.length * lineH + pad * 2;
    let tx = tip.x + 12;
    let ty = tip.y - boxH / 2;
    if (tx + boxW > this.plotRight) tx = tip.x - boxW - 8;
    if (ty < this.plotTop) ty = this.plotTop;

    ctx.fillStyle = 'rgba(0,0,0,0.85)';
    ctx.beginPath();
    ctx.roundRect(tx, ty, boxW, boxH, 4);
    ctx.fill();

    ctx.textAlign = 'left';
    for (let i = 0; i < lines.length; i++) {
      ctx.fillStyle = i === 0 ? '#ddd' : (tip.lines[i - 1]?.color || '#fff');
      if (i > 0 && tip.lines[i - 1]?.dashed) ctx.globalAlpha = 0.6;
      ctx.fillText(lines[i], tx + pad, ty + pad + (i + 1) * lineH - 3);
      ctx.globalAlpha = 1.0;
    }
  },

  // ── Device List UI ──

  // Short one-line summary for the device list (full detail is in the row tooltip)
  _deviceSummary(dev) {
    switch (dev.deviceType) {
      case 'relay': {
        let t = `${dev.pickup} A \u00B7 TDS ${dev.tds}`;
        if (dev.instPickup > 0) t += ' \u00B7 50';
        if (dev.directional) t = `67 ${dev.direction === 'reverse' ? '\u2190' : '\u2192'} \u00B7 ` + t;
        return t;
      }
      case 'distance_relay':
        return `21 \u00B7 ${dev.zones.map(z => `${z.reach_ohm}\u03A9`).join(' / ')}`;
      case 'fuse':
        return `gG ${dev.fuseRating} A`;
      case 'cb': {
        const p = dev.cbParams;
        return `${(p.cb_type || 'mccb').toUpperCase()} ${p.trip_rating_a} A` + (p.cb_type === 'mcb' ? ` \u00B7 ${p.mcb_curve || 'C'}` : '');
      }
      case 'xfmr_thermal':
        return `${dev.mva} MVA \u00B7 Ir ${dev.ratedA.toFixed(0)} A`;
      case 'cable_thermal':
        return `${dev.sizeMm2} mm\u00B2 \u00B7 Ir ${dev.ratedAmps} A`;
      case 'custom_curve':
        return `${dev.curvePoints.length} points`;
      case 'motor_start':
        return `${(dev.iStartA / dev.flcA).toFixed(1)}\u00D7FLC \u00B7 ${dev.accelS} s`;
      default:
        return '';
    }
  },

  _afterVisibilityChange() {
    this._renderDeviceList();
    this.render();
    this._runCoordinationCheck();
    this._renderMiniSLD();
  },

  _soloDevice(idx) {
    if (this._soloIdx === idx && this._soloBackup) {
      for (const [d, v] of this._soloBackup) d.visible = v;
      this._soloIdx = -1;
      this._soloBackup = null;
    } else {
      if (!this._soloBackup) this._soloBackup = new Map(this.devices.map(d => [d, d.visible]));
      this._soloIdx = idx;
      this.devices.forEach((d, i) => { d.visible = i === idx; });
    }
    this._afterVisibilityChange();
  },

  // Search box + Path-only chip state
  _syncDeviceTools() {
    const pb = document.getElementById('btn-tcc-path-only');
    if (pb) {
      pb.style.display = this._miniSLDEndpointDeviceIdx >= 0 ? '' : 'none';
      pb.classList.toggle('active', this._pathOnly);
      pb.setAttribute('aria-pressed', this._pathOnly ? 'true' : 'false');
    }
  },

  // Hops from the nearest source to each SLD component (drives source → load ordering)
  _depthMap() {
    const key = `${AppState.wires.size}|${AppState.components.size}`;
    if (this._depthCache && this._depthCache.key === key) return this._depthCache.map;
    const adj = new Map();
    for (const [, w] of AppState.wires) {
      if (!adj.has(w.fromComponent)) adj.set(w.fromComponent, []);
      if (!adj.has(w.toComponent)) adj.set(w.toComponent, []);
      adj.get(w.fromComponent).push(w.toComponent);
      adj.get(w.toComponent).push(w.fromComponent);
    }
    const map = new Map();
    const queue = [];
    for (const [id, comp] of AppState.components) {
      if (comp.type === 'utility' || comp.type === 'generator') { map.set(id, 0); queue.push(id); }
    }
    for (let qi = 0; qi < queue.length; qi++) {
      const id = queue[qi];
      for (const n of adj.get(id) || []) if (!map.has(n)) { map.set(n, map.get(id) + 1); queue.push(n); }
    }
    this._depthCache = { key, map };
    return map;
  },

  _depthOf(dev) {
    const d = this._depthMap().get(this._endpointCompId(dev));
    return d === undefined ? 9999 : d;
  },

  _renderDeviceList() {
    const list = document.getElementById('tcc-device-list');
    if (!list) return;
    if (this._wsMounted) { this._renderDeviceGrid(list); return; }

    const tabDevices = this._getVisibleDevicesForTab();

    if (tabDevices.length === 0) {
      list.innerHTML = '<div class="tcc-no-devices">No protection devices, transformers, or cables in the network.<br>Add components to the SLD to see their curves.</div>';
      return;
    }

    const groupOf = (dev) => {
      if (dev.deviceType === 'xfmr_thermal' || dev.deviceType === 'cable_thermal') return 1;
      if (dev.deviceType === 'motor_start') return 2;
      return 0;
    };
    const groupNames = ['Protection', 'Damage limits', 'Load'];
    // Filter by the search box, then group and sort source → load (hops from the nearest source)
    const q = (this._deviceFilter || '').trim().toLowerCase();
    const matches = (d) => !q || d.name.toLowerCase().includes(q) || this._deviceSummary(d).toLowerCase().includes(q);
    const ordered = tabDevices.filter(matches).map(d => ({ d, g: groupOf(d) }))
      .sort((a, b) => (a.g - b.g) || (this._depthOf(a.d) - this._depthOf(b.d)) || a.d.name.localeCompare(b.d.name));
    if (ordered.length === 0) {
      list.innerHTML = '<div class="tcc-no-devices">No devices match \u201C' + escHtml(this._deviceFilter) + '\u201D.</div>';
      this._syncDeviceTools();
      return;
    }
    const groupTotals = [0, 0, 0], groupShown = [0, 0, 0];
    for (const { d, g } of ordered) { groupTotals[g]++; if (d.visible) groupShown[g]++; }
    const eyeOn = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"/><circle cx="12" cy="12" r="3"/></svg>';
    const eyeOff = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.9 17.9A10.9 10.9 0 0 1 12 19c-7 0-11-7-11-7a19.8 19.8 0 0 1 5.1-5.9M9.9 5.1A10.4 10.4 0 0 1 12 5c7 0 11 7 11 7a19.9 19.9 0 0 1-3.2 4.2M1 1l22 22"/></svg>';
    let lastGroup = -1;

    list.innerHTML = ordered.map(({ d: dev, g }) => {
      const i = this.devices.indexOf(dev);
      let groupHeader = '';
      if (g !== lastGroup) {
        const collapsed = this._collapsedGroups.has(g);
        groupHeader = `<div class="tcc-device-group" data-group="${g}">
          <button class="tcc-group-toggle" data-group="${g}" aria-expanded="${!collapsed}">${collapsed ? '\u25B8' : '\u25BE'} ${groupNames[g]} <span class="tcc-group-count">${groupShown[g]}/${groupTotals[g]}</span></button>
          <span class="tcc-group-actions">
            <button class="tcc-group-act" data-group="${g}" data-act="show" title="Show every ${groupNames[g].toLowerCase()} curve in this list">Show all</button>
            <button class="tcc-group-act" data-group="${g}" data-act="hide" title="Hide every ${groupNames[g].toLowerCase()} curve in this list">Hide all</button>
          </span></div>`;
      }
      lastGroup = g;
      if (this._collapsedGroups.has(g)) return groupHeader;
      let typeLabel;
      if (dev.deviceType === 'relay') {
        const dirPrefix = dev.directional ? `67 ${dev.direction === 'reverse' ? '\u2190Rev' : '\u2192Fwd'} | ` : '';
        typeLabel = `${dirPrefix}${dev.curveName} | Pickup: ${dev.pickup}A | TDS: ${dev.tds}`;
        if (dev.instPickup > 0) {
          typeLabel += ` | 50: ${dev.instPickup}A/${(dev.instDelay ?? 0.05)}s`;
        }
        if (dev.associated_ct) {
          const ctComp = AppState.components.get(dev.associated_ct);
          typeLabel += ` | CT: ${ctComp?.props?.name || dev.associated_ct}`;
          if (dev.ctSat && dev.ctSat.iSatPrimary < Infinity) {
            typeLabel += ` (sat@${Math.round(dev.ctSat.iSatPrimary)}A)`;
          }
        }
        if (dev.trip_cb) {
          const cbComp = AppState.components.get(dev.trip_cb);
          typeLabel += ` | \u2192 ${cbComp?.props?.name || dev.trip_cb}`;
        }
      } else if (dev.deviceType === 'distance_relay') {
        const zSummary = dev.zones.map(z => `${z.name}: ${z.reach_ohm}\u03A9`).join(' | ');
        typeLabel = `Distance (21) | ${zSummary}`;
      } else if (dev.deviceType === 'fuse') {
        typeLabel = `gG Fuse ${dev.fuseRating}A pre-arcing${dev.scaledCurve ? ' (scaled curve — no standard rating)' : ''}`;
      } else if (dev.deviceType === 'cb') {
        const p = dev.cbParams;
        typeLabel = p.cb_type === 'mcb'
          ? `MCB ${p.trip_rating_a}A curve ${p.mcb_curve || 'C'} | Mag: ${cbPickupLabel(p, 'magnetic', p.magnetic_pickup)}`
          : `${(p.cb_type || 'mccb').toUpperCase()} ${p.trip_rating_a}A | Mag: ${cbPickupLabel(p, 'magnetic', p.magnetic_pickup)}`;
      } else if (dev.deviceType === 'xfmr_thermal') {
        typeLabel = `Thermal damage | ${dev.mva} MVA | Ir: ${dev.ratedA.toFixed(0)}A`;
      } else if (dev.deviceType === 'cable_thermal') {
        typeLabel = `Thermal limit | ${dev.sizeMm2}mm² | k=${dev.kFactor} | Ir: ${dev.ratedAmps}A`;
      } else if (dev.deviceType === 'custom_curve') {
        typeLabel = `Custom curve | ${dev.curvePoints.length} points`;
      } else if (dev.deviceType === 'motor_start') {
        typeLabel = `Start profile | ${(dev.iStartA / dev.flcA).toFixed(1)}×FLC | accel ${dev.accelS}s | FLC ${dev.flcA.toFixed(0)}A`;
      } else {
        typeLabel = '';
      }
      const selected = i === this.selectedDeviceIndex;
      const isEndpoint = i === this._miniSLDEndpointDeviceIdx;
      return `${groupHeader}<div class="tcc-device-item ${dev.visible ? '' : 'tcc-hidden'} ${selected ? 'tcc-selected' : ''}" data-index="${i}" title="${escHtml(dev.name + (typeLabel ? ' \u2014 ' + typeLabel : ''))}">
        <div class="tcc-device-color" style="background:${escHtml(dev.color)}"></div>
        <div class="tcc-device-info">
          <div class="tcc-device-name">${escHtml(dev.name)}</div>
          <div class="tcc-device-detail">${escHtml(this._deviceSummary(dev))}</div>
        </div>
        <button class="tcc-device-endpoint ${isEndpoint ? 'active' : ''}" data-index="${i}" aria-pressed="${isEndpoint}" aria-label="Furthest grading point" title="${isEndpoint ? 'Clear path endpoint' : 'Set as furthest grading point — the Protection Path panel shows the path from source to this device'}">\u21E5</button>
        <button class="tcc-device-solo ${i === this._soloIdx ? 'active' : ''}" data-index="${i}" aria-pressed="${i === this._soloIdx}" aria-label="Show only ${escHtml(dev.name)}" title="${i === this._soloIdx ? 'Restore the other curves' : 'Show only this curve'}">\u25CE</button>
        <button class="tcc-device-toggle" data-index="${i}" aria-pressed="${escHtml(dev.visible)}" aria-label="${dev.visible ? 'Hide' : 'Show'} ${escHtml(dev.name)} curve" title="${dev.visible ? 'Hide curve' : 'Show curve'}">${dev.visible ? eyeOn : eyeOff}</button>
      </div>`;
    }).join('');

    // Toggle visibility
    list.querySelectorAll('.tcc-device-toggle').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this._toggleDeviceVisible(parseInt(e.currentTarget.dataset.index));
      });
    });

    // Set/clear grading endpoint: the path panel follows it, and the chart, list and
    // checks narrow to the source → endpoint path ("Path only" can switch that off)
    list.querySelectorAll('.tcc-device-endpoint').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this._toggleEndpoint(parseInt(e.currentTarget.dataset.index));
      });
    });

    // Show only one device (click again to restore)
    list.querySelectorAll('.tcc-device-solo').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this._soloDevice(parseInt(e.currentTarget.dataset.index));
      });
    });

    // Group headers: collapse / show all / hide all
    list.querySelectorAll('.tcc-group-toggle').forEach(btn => {
      btn.addEventListener('click', () => {
        const g = parseInt(btn.dataset.group);
        if (this._collapsedGroups.has(g)) this._collapsedGroups.delete(g); else this._collapsedGroups.add(g);
        this._renderDeviceList();
      });
    });
    list.querySelectorAll('.tcc-group-act').forEach(btn => {
      btn.addEventListener('click', () => {
        const g = parseInt(btn.dataset.group), show = btn.dataset.act === 'show';
        for (const { d, g: dg } of ordered) if (dg === g) d.visible = show;
        this._afterVisibilityChange();
      });
    });
    this._syncDeviceTools();

    // Click to select device
    list.querySelectorAll('.tcc-device-item').forEach(item => {
      item.addEventListener('click', () => {
        const idx = parseInt(item.dataset.index);
        this.selectDevice(idx);
      });
    });
  },

  // ══════════════════════════════════════════════════════════════════════════
  // ── Devices grid (TCC tab): one table per device type, settings in the cells ──
  // Rows run source → load. A cell edit goes through _applySelectedDeviceSetting
  // (the same path as the selected-device card), so the SLD component, the
  // curve and the coordination check follow; each edit is one undo step.
  // ══════════════════════════════════════════════════════════════════════════
  RELAY_CURVES: ['IEC Standard Inverse', 'IEC Very Inverse', 'IEC Extremely Inverse', 'IEC Long Time Inverse',
    'IEEE Moderately Inverse', 'IEEE Very Inverse', 'IEEE Extremely Inverse', 'Definite Time'],
  FUSE_RATINGS: [16, 20, 25, 32, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630],
  GRID_SECTIONS: [
    { key: 'cb', title: 'Breakers' },
    { key: 'relay', title: 'Relays' },
    { key: 'fuse', title: 'Fuses' },
    { key: 'dist', title: 'Distance relays' },
    { key: 'damage', title: 'Damage curves' },
    { key: 'other', title: 'Load & imported curves' },
  ],

  _gridSection(dev) {
    switch (dev.deviceType) {
      case 'cb': return 'cb';
      case 'relay': return 'relay';
      case 'fuse': return 'fuse';
      case 'distance_relay': return 'dist';
      case 'xfmr_thermal': case 'cable_thermal': return 'damage';
      default: return 'other';
    }
  },

  // Breaking capacity (kA) of a breaker or fuse, from its SLD props
  _devKA(dev) {
    const p = this._devProps(dev);
    const v = p ? parseFloat(p.breaking_capacity_ka) : NaN;
    return v > 0 ? v : null;
  },

  // Worst check result per device: coordination pairs it is in, and its
  // breaking capacity against the largest fault it sees.
  _gridStatus(dev) {
    const rank = { fail: 3, warn: 2, pass: 1 };
    let st = null;
    const why = [];
    for (const r of this._coordRows || []) {
      if (r.up !== dev && r.down !== dev) continue;
      if (!st || rank[r.status] > rank[st]) st = r.status;
      if (r.status !== 'pass') why.push(`${r.up.name} → ${r.down.name}: ${r.status === 'fail' ? 'not graded' : 'note'}`);
    }
    if (dev.deviceType === 'cb' || dev.deviceType === 'fuse') {
      const kA = this._devKA(dev);
      const fr = kA ? this._deviceFaultRange(dev) : null;
      if (fr) {
        if (fr.iMax > kA * 1000) { st = 'fail'; why.unshift(`Breaking capacity ${kA} kA is below ${this._fmtKA(fr.iMax)} at ${fr.maxBus}`); }
        else if (!st) st = 'pass';
      }
    }
    if (!st) return { st: 'none', title: 'Not checked — no graded pair and no fault study for this device' };
    return { st, title: st === 'pass' ? 'All checks pass' : why.join('\n') };
  },

  // Refresh just the status dots (after a coordination check), keeping focus
  _refreshGridStatus() {
    if (!this._wsMounted) return;
    document.querySelectorAll('#tcc-device-list .tcc-grid-dot[data-index], #tcc-mini-sld-content .tcc-grid-dot[data-index]').forEach(dot => {
      const dev = this.devices[parseInt(dot.dataset.index)];
      if (!dev) return;
      const s = this._gridStatus(dev);
      dot.className = `tcc-grid-dot tcc-grid-dot-${s.st}`;
      dot.title = s.title;
    });
  },

  // Cell HTML helpers
  _gNum(field, value, opts = {}) {
    const v = value == null || value === '' ? '' : escHtml(+(+value).toFixed(4));
    return `<input type="number" class="tcc-cell" data-sel-field="${field}" value="${v}"${opts.min != null ? ` min="${opts.min}"` : ''}${opts.max != null ? ` max="${opts.max}"` : ''} step="${opts.step || 'any'}"${opts.title ? ` title="${escHtml(opts.title)}"` : ''} aria-label="${escHtml(opts.label || field)}">`;
  },
  _gSel(field, options, value, opts = {}) {
    return `<select class="tcc-cell" data-sel-field="${field}"${opts.num ? ' data-num="1"' : ''} aria-label="${escHtml(opts.label || field)}">${options.map(o => {
      const [val, text] = Array.isArray(o) ? o : [o, o];
      return `<option value="${escHtml(val)}"${String(val) === String(value) ? ' selected' : ''}>${escHtml(text)}</option>`;
    }).join('')}</select>`;
  },
  _gRO(text, title) {
    return `<span class="tcc-cell-ro"${title ? ` title="${escHtml(title)}"` : ''}>${escHtml(text)}</span>`;
  },
  _gNone() { return '<span class="tcc-cell-na" aria-label="not used">—</span>'; },

  // A breaker dial cell: the trip unit's steps, or a free number on a generic breaker
  _gDial(dev, key, generic) {
    const p = dev.cbParams;
    const comp = typeof TripUnit !== 'undefined' ? TripUnit.targetOfDev(dev) : null;
    const prof = comp && TripUnit.profile(comp);
    const label = `${dev.name} ${TRIP_DIALS[key] ? TRIP_DIALS[key].label : key}`;
    if (prof) {
      const d = prof.dials[key];
      if (!d) return this._gNone();
      if (d.fixed) return this._gRO(TripUnit.fmtVal(key, p[key], d), 'Fixed on this trip unit');
      // Dial positions as plain numbers (the amps they mean are in the tooltip)
      const refA = TripUnit.refA(p, key, d), cur = +p[key];
      const steps = [...d.steps];
      if (isFinite(cur) && !steps.some(v => Math.abs(v - cur) < 1e-9)) steps.push(cur);
      steps.sort((x, y) => x - y);
      const amps = refA > 0 && cur > 0 ? ` = ${TripUnit.fmtA(cur * refA)}` : '';
      return `<select class="tcc-cell" data-sel-field="cb.${key}" data-num="1" aria-label="${escHtml(label)}" title="${escHtml(TripUnit.labelOf(key, d) + ' ' + TripUnit.fmtVal(key, cur, d) + ' ' + TripUnit.unitOf(key, d) + amps)}">${steps.map(v =>
        `<option value="${v}"${Math.abs(v - cur) < 1e-9 ? ' selected' : ''}>${escHtml(TripUnit.fmtVal(key, v, d))}</option>`).join('')}</select>`;
    }
    if (!generic) return this._gNone();
    return this._gNum(`cb.${key}`, p[key], { ...generic, label });
  },

  _gFaultCell(dev) {
    const fr = this._deviceFaultRange(dev);
    if (!fr) return this._gNone();
    const kA = this._devKA(dev);
    const over = kA && fr.iMax > kA * 1000;
    return `<span class="tcc-cell-ro${over ? ' tcc-cell-bad' : ''}" title="Largest fault through this device: ${escHtml(this._fmtKA(fr.iMax))} at ${escHtml(fr.maxBus)}${over ? ' — above its breaking capacity' : ''}">${escHtml(this._fmtKA(fr.iMax))}</span>`;
  },

  // Columns per section: [header, header tooltip, cell(dev)]
  _gridColumns(key) {
    const tu = (dev) => typeof TripUnit !== 'undefined' && TripUnit.profile(TripUnit.targetOfDev(dev));
    if (key === 'cb') return [
      ['Type', 'Breaker type (a breaker with a trip unit takes it from its library entry)', (d) => tu(d)
        ? this._gRO((d.cbParams.cb_type || 'mccb').toUpperCase(), TRIP_UNITS[TripUnit.targetOfDev(d).props.trip_unit].label)
        : this._gSel('cb.cb_type', [['mcb', 'MCB'], ['mccb', 'MCCB'], ['acb', 'ACB']], d.cbParams.cb_type || 'mccb', { label: d.name + ' type' })],
      ['Curve', 'MCB curve (IEC 60898): B 5×, C 10×, D 20× In', (d) => d.cbParams.cb_type === 'mcb' && !tu(d)
        ? this._gSel('cb.mcb_curve', ['B', 'C', 'D'], d.cbParams.mcb_curve || 'C', { label: d.name + ' curve' }) : this._gNone()],
      ['In (A)', 'Trip rating', (d) => tu(d) ? this._gRO(String(d.cbParams.trip_rating_a))
        : this._gNum('cb.trip_rating_a', d.cbParams.trip_rating_a, { min: 1, step: 1, label: d.name + ' In' })],
      ['Ir', 'Long-time (thermal) pickup, × In', (d) => this._gDial(d, 'thermal_pickup', { min: 0.4, max: 1, step: 0.05 })],
      ['tr', 'Long-time delay band', (d) => tu(d) ? this._gDial(d, 'long_time_delay', null)
        : this._gSel('cb.long_time_delay', [5, 10, 20, 30], d.cbParams.long_time_delay, { num: true, label: d.name + ' tr' })],
      ['Im', 'Magnetic pickup, × Ir (an MCB’s follows its curve)', (d) => d.cbParams.cb_type === 'mcb' && !tu(d)
        ? this._gRO(String(d.cbParams.magnetic_pickup))
        : this._gDial(d, 'magnetic_pickup', { min: 2, max: 20, step: 0.5 })],
      ['Isd', 'Short-time pickup, × Ir (0 = off)', (d) => this._gDial(d, 'short_time_pickup', d.cbParams.cb_type === 'acb' ? { min: 0, max: 20, step: 0.5 } : null)],
      ['tsd (s)', 'Short-time delay', (d) => this._gDial(d, 'short_time_delay', d.cbParams.cb_type === 'acb' ? { min: 0, max: 1, step: 0.01 } : null)],
      ['Ii', 'Instantaneous pickup, × Ir (0 = off)', (d) => this._gDial(d, 'instantaneous_pickup', d.cbParams.cb_type === 'acb' ? { min: 0, max: 25, step: 0.5 } : null)],
      ['kA', 'Breaking capacity', (d) => this._gNum('prop.breaking_capacity_ka', this._devKA(d), { min: 0, step: 1, label: d.name + ' breaking capacity' })],
      ['Isc max', 'Largest fault current through the device (fault study); red when above its breaking capacity', (d) => this._gFaultCell(d)],
    ];
    if (key === 'relay') return [
      ['Type', 'Relay function', (d) => this._gRO(d.efParent ? 'E/F release' : (d.relayType || '51'))],
      ['CT', 'Current transformer the relay measures through', (d) => {
        const ct = d.associated_ct && AppState.components.get(d.associated_ct);
        return ct ? this._gRO(ct.props?.name || d.associated_ct, d.ctSat && d.ctSat.iSatPrimary < Infinity ? `${d.ctSat.primary}/${d.ctSat.secondary} — saturates at ${Math.round(d.ctSat.iSatPrimary)} A` : '') : this._gNone();
      }],
      ['Curve', 'IDMT characteristic', (d) => d.efParent ? this._gRO('Definite time')
        : this._gSel('curveName', this.RELAY_CURVES, d.curveName, { label: d.name + ' curve' })],
      ['Pickup (A)', 'Time-overcurrent (51) pickup, primary amps', (d) => this._gNum('pickup', d.pickup, { min: 1, step: 1, label: d.name + ' pickup' })],
      ['TDS', 'Time dial (a definite-time element: its delay in s)', (d) => this._gNum('tds', d.tds, { min: 0, max: 10, step: 0.05, label: d.name + ' time dial' })],
      ['50 (A)', 'Instantaneous (50) pickup, 0 = off', (d) => d.efParent ? this._gNone() : this._gNum('instPickup', d.instPickup || 0, { min: 0, step: 1, label: d.name + ' instantaneous pickup' })],
      ['50 t (s)', 'Instantaneous delay', (d) => d.efParent ? this._gNone() : this._gNum('instDelay', d.instDelay ?? 0.05, { min: 0, step: 0.01, label: d.name + ' instantaneous delay' })],
      ['Dir.', 'Direction of a 67 relay', (d) => d.directional
        ? this._gSel('direction', [['forward', 'Fwd →'], ['reverse', '← Rev']], d.direction, { label: d.name + ' direction' }) : this._gNone()],
    ];
    if (key === 'fuse') return [
      ['Rating (A)', 'Fuse-link rating (gG curve)', (d) => this._gSel('fuseRating', this.FUSE_RATINGS.map(r => [r, r + ' A']), d.fuseRating, { num: true, label: d.name + ' rating' })],
      ['Curve', 'Curve used', (d) => this._gRO(d.scaledCurve ? 'scaled gG' : 'gG pre-arcing', d.scaledCurve ? 'No standard rating within 20 % — the curve is scaled' : '')],
      ['kA', 'Breaking capacity', (d) => this._gNum('prop.breaking_capacity_ka', this._devKA(d), { min: 0, step: 1, label: d.name + ' breaking capacity' })],
      ['Isc max', 'Largest fault current through the fuse (fault study); red when above its breaking capacity', (d) => this._gFaultCell(d)],
    ];
    if (key === 'dist') {
      const cols = [];
      for (let i = 0; i < 3; i++) {
        cols.push([`Z${i + 1} (Ω)`, `Zone ${i + 1} reach`, (d) => d.zones[i] ? this._gNum(`zone_reach_${i}`, d.zones[i].reach_ohm, { min: 0.01, step: 0.1, label: `${d.name} zone ${i + 1} reach` }) : this._gNone()]);
        cols.push([`t${i + 1} (s)`, `Zone ${i + 1} delay`, (d) => d.zones[i] ? this._gNum(`zone_delay_${i}`, d.zones[i].delay_s, { min: 0, step: 0.01, label: `${d.name} zone ${i + 1} delay` }) : this._gNone()]);
      }
      return cols;
    }
    if (key === 'damage') return [
      ['Kind', 'Damage curve', (d) => this._gRO(d.deviceType === 'xfmr_thermal' ? 'Transformer' : 'Cable')],
      ['Rating', 'Transformer MVA or cable size (from the single line)', (d) => this._gRO(d.deviceType === 'xfmr_thermal' ? `${d.mva} MVA` : `${d.sizeMm2} mm²`)],
      ['Z % / k', 'Transformer impedance, or the cable’s adiabatic k factor', (d) => d.deviceType === 'xfmr_thermal'
        ? this._gNum('zPercent', d.zPercent || 8, { min: 1, max: 30, step: 0.5, label: d.name + ' impedance' })
        : this._gNum('kFactor', d.kFactor, { min: 50, max: 250, step: 1, label: d.name + ' k factor' })],
      ['Ir (A)', 'Rated current', (d) => d.deviceType === 'xfmr_thermal' ? this._gRO(String(Math.round(d.ratedA)))
        : this._gNum('ratedAmps', d.ratedAmps, { min: 1, step: 1, label: d.name + ' rated current' })],
    ];
    return [
      ['Kind', '', (d) => this._gRO(d.deviceType === 'motor_start' ? 'Motor start' : 'Imported curve')],
      ['Detail', '', (d) => this._gRO(this._deviceSummary(d))],
    ];
  },

  _renderDeviceGrid(list) {
    const tabDevices = this._getVisibleDevicesForTab();
    if (tabDevices.length === 0) {
      list.innerHTML = '<div class="tcc-no-devices">No protection devices, transformers, or cables in the network.<br>Add components to the single line to see their curves.</div>';
      this._syncDeviceTools();
      return;
    }
    const q = (this._deviceFilter || '').trim().toLowerCase();
    const matches = (d) => !q || d.name.toLowerCase().includes(q) || this._deviceSummary(d).toLowerCase().includes(q);
    const rows = tabDevices.filter(matches)
      .sort((a, b) => (this._depthOf(a) - this._depthOf(b)) || a.name.localeCompare(b.name));
    if (!rows.length) {
      list.innerHTML = '<div class="tcc-no-devices">No devices match “' + escHtml(this._deviceFilter) + '”.</div>';
      this._syncDeviceTools();
      return;
    }

    // Keep the focused cell across the re-render (Tab to the next cell commits this one)
    const act = document.activeElement;
    let keep = null;
    if (act && list.contains(act) && act.dataset.selField) {
      const tr = act.closest('tr[data-index]');
      keep = tr ? { idx: tr.dataset.index, field: act.dataset.selField } : null;
    }
    const scroll = list.scrollTop;

    const eyeOn = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"/><circle cx="12" cy="12" r="3"/></svg>';
    const eyeOff = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.9 17.9A10.9 10.9 0 0 1 12 19c-7 0-11-7-11-7a19.8 19.8 0 0 1 5.1-5.9M9.9 5.1A10.4 10.4 0 0 1 12 5c7 0 11 7 11 7a19.9 19.9 0 0 1-3.2 4.2M1 1l22 22"/></svg>';
    let html = '';
    for (const sec of this.GRID_SECTIONS) {
      const devs = rows.filter(d => this._gridSection(d) === sec.key);
      if (!devs.length) continue;
      const collapsed = this._collapsedGroups.has(sec.key);
      const shown = devs.filter(d => d.visible).length;
      html += `<div class="tcc-grid-section" data-sec="${sec.key}">
        <div class="tcc-device-group">
          <button class="tcc-group-toggle" data-sec="${sec.key}" aria-expanded="${!collapsed}">${collapsed ? '▸' : '▾'} ${sec.title} <span class="tcc-group-count">${shown}/${devs.length}</span></button>
          <span class="tcc-group-actions">
            <button class="tcc-group-act" data-sec="${sec.key}" data-act="show" title="Show every curve in this table">Show all</button>
            <button class="tcc-group-act" data-sec="${sec.key}" data-act="hide" title="Hide every curve in this table">Hide all</button>
          </span>
        </div>`;
      if (!collapsed) {
        // Cells first: a column no row uses (no MCB → no Curve) is left out
        const none = this._gNone();
        let cols = this._gridColumns(sec.key);
        const cells = devs.map(d => cols.map(c => c[2](d)));
        const used = cols.map((c, j) => cells.some(r => r[j] !== none));
        cols = cols.filter((c, j) => used[j]);
        for (let r = 0; r < cells.length; r++) cells[r] = cells[r].filter((c, j) => used[j]);
        html += `<div class="tcc-grid-scroll"><table class="tcc-grid"><thead><tr>
          <th class="tcc-grid-lead" scope="col"><span class="sr-only">Status</span></th>
          <th class="tcc-grid-name" scope="col">Device</th>
          ${cols.map(c => `<th scope="col"${c[1] ? ` title="${escHtml(c[1])}"` : ''}>${escHtml(c[0])}</th>`).join('')}
          <th class="tcc-grid-acts" scope="col"><span class="sr-only">Show, grading point, solo</span></th>
        </tr></thead><tbody>`;
        devs.forEach((d, r) => {
          const i = this.devices.indexOf(d);
          const s = this._gridStatus(d);
          const sel = i === this.selectedDeviceIndex, ep = i === this._miniSLDEndpointDeviceIdx, solo = i === this._soloIdx;
          const lbOn = !this._labelOff(d);
          html += `<tr data-index="${i}" class="${sel ? 'tcc-selected' : ''}${d.visible ? '' : ' tcc-hidden'}">
            <td class="tcc-grid-lead"><span class="tcc-grid-dot tcc-grid-dot-${s.st}" data-index="${i}" title="${escHtml(s.title)}"></span></td>
            <th class="tcc-grid-name" scope="row"><span class="tcc-grid-swatch" style="background:${escHtml(d.color)}"></span><span class="tcc-grid-label" title="${escHtml(d.name + ' — ' + this._deviceSummary(d))}">${escHtml(d.name)}</span><span class="tcc-grid-kv">${d.voltage_kv ? escHtml(+(+d.voltage_kv).toFixed(3)) + ' kV' : ''}</span></th>
            ${cells[r].map(c => `<td>${c}</td>`).join('')}
            <td class="tcc-grid-acts">
              <button class="tcc-device-toggle" data-index="${i}" aria-pressed="${d.visible}" aria-label="${d.visible ? 'Hide' : 'Show'} ${escHtml(d.name)} curve" title="${d.visible ? 'Hide curve' : 'Show curve'}">${d.visible ? eyeOn : eyeOff}</button>
              <button class="tcc-device-label ${lbOn ? '' : 'off'}" data-index="${i}" aria-pressed="${lbOn}" aria-label="${lbOn ? 'Hide' : 'Show'} ${escHtml(d.name)} label" title="${lbOn ? 'Hide this label' : 'Show this label'}">${this._labelBtnSvg(lbOn)}</button>
              <button class="tcc-device-endpoint ${ep ? 'active' : ''}" data-index="${i}" aria-pressed="${ep}" aria-label="Furthest grading point" title="${ep ? 'Clear path endpoint' : 'Set as furthest grading point'}">⇥</button>
              <button class="tcc-device-solo ${solo ? 'active' : ''}" data-index="${i}" aria-pressed="${solo}" aria-label="Show only ${escHtml(d.name)}" title="${solo ? 'Restore the other curves' : 'Show only this curve'}">◎</button>
            </td></tr>`;
        });
        html += '</tbody></table></div>';
      }
      html += '</div>';
    }
    list.innerHTML = html;
    list.scrollTop = scroll;

    const idxOf = (el) => parseInt(el.closest('[data-index]').dataset.index);
    list.querySelectorAll('.tcc-device-toggle').forEach(b => b.addEventListener('click', (e) => { e.stopPropagation(); this._toggleDeviceVisible(idxOf(b)); }));
    list.querySelectorAll('.tcc-device-endpoint').forEach(b => b.addEventListener('click', (e) => { e.stopPropagation(); this._toggleEndpoint(idxOf(b)); }));
    list.querySelectorAll('.tcc-device-solo').forEach(b => b.addEventListener('click', (e) => { e.stopPropagation(); this._soloDevice(idxOf(b)); }));
    list.querySelectorAll('.tcc-device-label').forEach(b => b.addEventListener('click', (e) => { e.stopPropagation(); this._toggleDeviceLabel(idxOf(b)); }));
    list.querySelectorAll('.tcc-group-toggle').forEach(b => b.addEventListener('click', () => {
      const k = b.dataset.sec;
      if (this._collapsedGroups.has(k)) this._collapsedGroups.delete(k); else this._collapsedGroups.add(k);
      this._renderDeviceList();
    }));
    list.querySelectorAll('.tcc-group-act').forEach(b => b.addEventListener('click', () => {
      const show = b.dataset.act === 'show';
      for (const d of rows) if (this._gridSection(d) === b.dataset.sec) d.visible = show;
      this._afterVisibilityChange();
    }));
    // A click on a row (not in a cell control) selects its curve
    list.querySelectorAll('tr[data-index]').forEach(tr => tr.addEventListener('click', (e) => {
      if (e.target.closest('input, select, button')) return;
      this.selectDevice(parseInt(tr.dataset.index));
    }));
    list.querySelectorAll('.tcc-cell').forEach(el => {
      el.addEventListener('focus', () => {
        const i = idxOf(el);
        if (i !== this.selectedDeviceIndex) this._selectQuiet(i);
      });
      // applied once focus has moved on, so Tab lands in the next cell after the re-render
      el.addEventListener('change', () => setTimeout(() => this._applyGridCell(el), 0));
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { e.stopPropagation(); if (el.tagName === 'INPUT') el.value = el.defaultValue; el.blur(); }
        else if (e.key === 'Enter' && el.tagName === 'INPUT') { e.preventDefault(); el.blur(); }
      });
    });
    this._syncDeviceTools();

    if (keep) {
      const el = list.querySelector(`tr[data-index="${keep.idx}"] [data-sel-field="${keep.field}"]`);
      if (el) el.focus({ preventScroll: true });
    } else if (this.selectedDeviceIndex >= 0 && this._scrollToSel) {
      list.querySelector(`tr[data-index="${this.selectedDeviceIndex}"]`)?.scrollIntoView({ block: 'nearest' });
    }
    this._scrollToSel = false;
  },

  // Focusing a cell selects its device without re-rendering the grid (the
  // cell keeps focus); the chart and the selected-device card follow.
  _selectQuiet(idx) {
    this.selectedDeviceIndex = idx;
    if (this._pairFocus) { this._pairFocus = null; this._syncPairFocusUI(); }
    const list = document.getElementById('tcc-device-list');
    list?.querySelectorAll('tr[data-index]').forEach(tr => tr.classList.toggle('tcc-selected', parseInt(tr.dataset.index) === idx));
    this._renderSelectedDeviceSettings();
    this.render();
    this._renderMiniSLD();
  },

  _applyGridCell(el) {
    const tr = el.closest('tr[data-index]');
    const dev = tr && this.devices[parseInt(tr.dataset.index)];
    if (!dev) return;
    if (el.tagName === 'INPUT' && (el.value === '' || !isFinite(parseFloat(el.value)))) { el.value = el.defaultValue; return; }
    this._applySelectedDeviceSetting(el, dev);
    this._settingsChanged(dev);
    if (this.devices.indexOf(dev) === this.selectedDeviceIndex) this._renderSelectedDeviceSettings();
  },

  // After an undo / redo in the TCC tab: take each device's settings from the
  // single line again, keeping colours, visibility and the view.
  reloadSettings() {
    const keepColor = this.colorIndex;
    const old = this.devices;
    this.devices = [];
    this._loadDevicesFromNetwork();
    const fresh = new Map(this.devices.map(d => [d.id, d]));
    this.devices = old;
    this.colorIndex = keepColor;
    for (const d of old) {
      const f = fresh.get(d.id);
      if (!f) continue;
      for (const [k, v] of Object.entries(f)) if (k !== 'color' && k !== 'visible') d[k] = v;
    }
    this._renderDeviceList();
    this._renderSelectedDeviceSettings();
    this.render();
    this._runCoordinationCheck();
  },

  selectDevice(idx) {
    this.selectedDeviceIndex = (idx === this.selectedDeviceIndex) ? -1 : idx;
    if (this._pairFocus) { this._pairFocus = null; this._syncPairFocusUI(); }
    this._scrollToSel = true;
    this._renderDeviceList();
    this._renderSelectedDeviceSettings();
    this.render();
    this._renderMiniSLD();
  },

  // ── Curve click-to-select on canvas ──

  // Index of the visible curve nearest (vertically) to a point on the plot, or -1
  _nearestDeviceAt(mx, my, threshold = 20) {
    const clickCurrent = this._xToCurrent(mx);
    let bestIdx = -1;
    let bestDist = threshold;
    for (const dev of this._getVisibleDevicesForTab()) {
      if (!dev.visible) continue;
      const current = this._scaleCurrentInverse(clickCurrent, dev);
      const t = this._deviceTripTime(dev, current);
      if (!isFinite(t) || t <= 0) continue;
      const dist = Math.abs(my - this._timeToY(t));
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = this.devices.indexOf(dev);
      }
    }
    return bestIdx;
  },

  _handleCurveSelect(e) {
    const rect = this.canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;

    if (my < this.plotTop && this._faultTicks.length) {
      this._faultTip = this._faultTipAt(mx, my); // tap a strip tick: name the buses
      this.render();
      return;
    }
    if (mx < this.plotLeft || mx > this.plotRight || my < this.plotTop || my > this.plotBottom) {
      return;
    }
    if (this._faultTip) this._faultTip = null;

    const bestIdx = this._nearestDeviceAt(mx, my, 20);

    if (bestIdx < 0 && this._cursor != null && !(this.compareMode && this.compareTabId)) {
      this.setCursor(this._xToCurrent(mx)); // empty plot click moves the pinned cursor
      return;
    }
    this.selectDevice(bestIdx >= 0 ? bestIdx : -1);
  },

  // ── Selected device settings panel ──

  _renderSelectedDeviceSettings() {
    const section = document.getElementById('tcc-selected-section');
    const container = document.getElementById('tcc-selected-settings');
    const title = document.getElementById('tcc-selected-title');
    if (!section || !container) return;

    if (this.selectedDeviceIndex < 0 || this.selectedDeviceIndex >= this.devices.length) {
      section.classList.add('tcc-inspector-empty');
      document.querySelector('.tcc-sheet-tab[data-sheet-tab="settings"]')?.classList.remove('has-selection');
      title.textContent = 'Selected device';
      container.innerHTML = '<div class="tcc-inspector-hint">Select a device \u2014 click its row or its curve \u2014 to edit its settings here. With a curve selected, arrow keys nudge its handles.</div>';
      this._renderCalloutEditor();
      return;
    }

    const dev = this.devices[this.selectedDeviceIndex];
    section.classList.remove('tcc-inspector-empty');
    document.querySelector('.tcc-sheet-tab[data-sheet-tab="settings"]')?.classList.add('has-selection');
    section.style.display = '';
    title.textContent = dev.name;

    let html = '';
    const idx = this.selectedDeviceIndex;

    if (dev.deviceType === 'relay') {
      let ctSatHtml = '';
      if (dev.ctSat && dev.ctSat.iSatPrimary < Infinity) {
        const s = dev.ctSat;
        ctSatHtml = `
        <div class="tcc-ct-sat-info">
          <div class="tcc-ct-sat-title">CT Saturation</div>
          <div class="tcc-ct-sat-row">Ratio: ${s.primary}/${s.secondary} (${s.ratio}:1)</div>
          <div class="tcc-ct-sat-row">Vk: ${Math.round(s.kneePointV)}V | Rct: ${s.rctOhm}\u03A9 | Rb: ${s.burdenOhm.toFixed(1)}\u03A9</div>
          <div class="tcc-ct-sat-row">Saturation onset: ${Math.round(s.iSatPrimary)}A primary</div>
        </div>`;
      }
      html = `
        <div class="tcc-form-row">
          <label>Curve</label>
          <select data-sel-field="curveName">
            ${['IEC Standard Inverse','IEC Very Inverse','IEC Extremely Inverse','IEC Long Time Inverse',
               'IEEE Moderately Inverse','IEEE Very Inverse','IEEE Extremely Inverse','Definite Time']
              .map(c => `<option value="${c}" ${c === dev.curveName ? 'selected' : ''}>${c}</option>`).join('')}
          </select>
        </div>
        <div class="tcc-form-row">
          <label>Pickup (A)</label>
          <input type="number" data-sel-field="pickup" value="${escHtml(dev.pickup)}" min="1" step="1">
        </div>
        <div class="tcc-form-row">
          <label>Time Dial (TDS)</label>
          <input type="number" data-sel-field="tds" value="${escHtml(dev.tds)}" min="0.05" max="10" step="0.05">
        </div>
        <div class="tcc-form-row">
          <label>Inst. (50) Pickup (A)</label>
          <input type="number" data-sel-field="instPickup" value="${escHtml(dev.instPickup || 0)}" min="0" step="1" title="0 = instantaneous element disabled">
        </div>
        <div class="tcc-form-row">
          <label>Inst. Delay (s)</label>
          <input type="number" data-sel-field="instDelay" value="${escHtml(dev.instDelay ?? 0.05)}" min="0" step="0.01">
        </div>` + (dev.directional ? `
        <div class="tcc-form-row">
          <label>Direction</label>
          <select data-sel-field="direction">
            <option value="forward" ${dev.direction === 'forward' ? 'selected' : ''}>Forward \u2192</option>
            <option value="reverse" ${dev.direction === 'reverse' ? 'selected' : ''}>Reverse \u2190</option>
          </select>
        </div>
        <div class="tcc-form-row">
          <label>Char. Angle (RCA)</label>
          <input type="number" data-sel-field="charAngle" value="${escHtml(dev.charAngle || 45)}" min="-90" max="90" step="1" unit="\u00B0">
        </div>` : '') + ctSatHtml;
    } else if (dev.deviceType === 'distance_relay') {
      html = dev.zones.map((z, i) => `
        <div class="tcc-form-row">
          <label>${z.name} Reach (\u03A9)</label>
          <input type="number" data-sel-field="zone_reach_${i}" value="${escHtml(z.reach_ohm)}" min="0.01" step="0.1">
        </div>
        <div class="tcc-form-row">
          <label>${z.name} Delay (s)</label>
          <input type="number" data-sel-field="zone_delay_${i}" value="${escHtml(z.delay_s)}" min="0" step="0.01">
        </div>`).join('') + `
        <div class="tcc-form-row">
          <label>Voltage (kV)</label>
          <input type="number" data-sel-field="voltage_kv" value="${escHtml(dev.voltage_kv)}" min="0.1" step="0.1">
        </div>`;
    } else if (dev.deviceType === 'fuse') {
      html = `
        <div class="tcc-form-row">
          <label>Rating (A)</label>
          <select data-sel-field="fuseRating">
            ${[16,20,25,32,40,50,63,80,100,125,160,200,250,315,400,500,630]
              .map(r => `<option value="${r}" ${r === dev.fuseRating ? 'selected' : ''}>${r}A</option>`).join('')}
          </select>
        </div>`;
    } else if (dev.deviceType === 'cb' && typeof TripUnit !== 'undefined'
               && TripUnit.profile(TripUnit.targetOfDev(dev))) {
      // A breaker with a trip unit (a CB or a changeover breaker): its dials
      // in their real steps (same as the properties panel); type and rating
      // come from the breaker
      const comp = TripUnit.targetOfDev(dev);
      const p = dev.cbParams;
      html = `
        <div class="tcc-form-row">
          <label>Trip unit</label>
          <span class="tu-fixed">${escHtml(TRIP_UNITS[comp.props.trip_unit].label)} · ${(p.cb_type || 'mccb').toUpperCase()} · In ${p.trip_rating_a} A</span>
        </div>
        ${TripUnit.tccRowsHtml(comp, p)}`;
    } else if (dev.deviceType === 'cb') {
      const p = dev.cbParams;
      const isACB = p.cb_type === 'acb';
      const isMCB = p.cb_type === 'mcb';
      html = `
        <div class="tcc-form-row">
          <label>Type</label>
          <select data-sel-field="cb.cb_type">
            <option value="mcb" ${p.cb_type === 'mcb' ? 'selected' : ''}>MCB</option>
            <option value="mccb" ${p.cb_type === 'mccb' ? 'selected' : ''}>MCCB</option>
            <option value="acb" ${p.cb_type === 'acb' ? 'selected' : ''}>ACB</option>
          </select>
        </div>
        <div class="tcc-form-row tcc-sel-mcb-fields" style="display:${isMCB ? '' : 'none'}">
          <label>Curve (IEC 60898)</label>
          <select data-sel-field="cb.mcb_curve">
            ${['B', 'C', 'D'].map(c => `<option value="${c}" ${(p.mcb_curve || 'C') === c ? 'selected' : ''}>${c}</option>`).join('')}
          </select>
        </div>
        <div class="tcc-form-row">
          <label>Trip Rating (A)</label>
          <input type="number" data-sel-field="cb.trip_rating_a" value="${escHtml(p.trip_rating_a)}" min="1" step="1">
        </div>
        <div class="tcc-form-row">
          <label>Thermal Pickup (×In)</label>
          <input type="number" data-sel-field="cb.thermal_pickup" value="${escHtml(p.thermal_pickup)}" min="0.4" max="1.0" step="0.05">
        </div>
        <div class="tcc-form-row">
          <label>Magnetic Pickup (×${isMCB ? 'In' : cbPickupBase(p, 'magnetic')})</label>
          <input type="number" data-sel-field="cb.magnetic_pickup" value="${escHtml(p.magnetic_pickup)}" min="2" max="20" step="0.5">
        </div>
        <div class="tcc-form-row">
          <label>LT Delay Class</label>
          <select data-sel-field="cb.long_time_delay" data-num="1">
            ${[5,10,20,30].map(v => `<option value="${v}" ${p.long_time_delay === v ? 'selected' : ''}>${v}</option>`).join('')}
          </select>
        </div>
        <div class="tcc-sel-acb-fields" style="display:${isACB ? '' : 'none'}">
          <div class="tcc-form-row">
            <label>ST Pickup (×${cbPickupBase(p, 'short_time')})</label>
            <input type="number" data-sel-field="cb.short_time_pickup" value="${escHtml(p.short_time_pickup || 0)}" min="0" max="20" step="0.5">
          </div>
          <div class="tcc-form-row">
            <label>ST Delay (s)</label>
            <input type="number" data-sel-field="cb.short_time_delay" value="${escHtml(p.short_time_delay || 0)}" min="0.02" max="1" step="0.01">
          </div>
          <div class="tcc-form-row">
            <label>Instantaneous (×${cbPickupBase(p, 'instantaneous')})</label>
            <input type="number" data-sel-field="cb.instantaneous_pickup" value="${escHtml(p.instantaneous_pickup || 0)}" min="0" max="25" step="0.5">
          </div>
        </div>`;
    } else if (dev.deviceType === 'xfmr_thermal') {
      html = `
        <div class="tcc-form-row">
          <label>MVA Rating</label>
          <input type="number" data-sel-field="mva" value="${escHtml(dev.mva)}" min="0.01" step="0.01" readonly>
        </div>
        <div class="tcc-form-row">
          <label>Z (%)</label>
          <input type="number" data-sel-field="zPercent" value="${escHtml(dev.zPercent || 8)}" min="1" max="30" step="0.5">
        </div>`;
    } else if (dev.deviceType === 'cable_thermal') {
      html = `
        <div class="tcc-form-row">
          <label>Size (mm²)</label>
          <input type="number" data-sel-field="sizeMm2" value="${escHtml(dev.sizeMm2)}" min="1" step="0.5" readonly>
        </div>
        <div class="tcc-form-row">
          <label>k Factor</label>
          <input type="number" data-sel-field="kFactor" value="${escHtml(dev.kFactor)}" min="50" max="250" step="1">
        </div>
        <div class="tcc-form-row">
          <label>Rated (A)</label>
          <input type="number" data-sel-field="ratedAmps" value="${escHtml(dev.ratedAmps)}" min="1" step="1">
        </div>`;
    } else if (dev.deviceType === 'custom_curve') {
      html = `
        <div class="tcc-form-row">
          <label>Data Points</label>
          <span style="font-size:11px;color:var(--text-muted)">${dev.curvePoints.length} points</span>
        </div>
        <div class="tcc-form-row">
          <label>Current Range</label>
          <span style="font-size:11px;color:var(--text-muted)">${dev.curvePoints[0][0]}A – ${dev.curvePoints[dev.curvePoints.length - 1][0]}A</span>
        </div>`;
    }

    if (String(dev.id).startsWith('custom_')) {
      html += '<div style="margin-top:10px"><button type="button" class="btn-small" id="btn-tcc-delete-custom">Delete custom device</button></div>';
    }
    container.innerHTML = html;
    document.getElementById('btn-tcc-delete-custom')?.addEventListener('click', () => this._deleteCustomDevice(dev));

    // Wire up change events
    container.querySelectorAll('[data-sel-field]').forEach(el => {
      const handler = () => this._applySelectedDeviceSetting(el);
      el.addEventListener('change', handler);
      if (el.tagName === 'INPUT') el.addEventListener('input', handler);
      el.addEventListener('change', () => this._settingsChanged(dev)); // one undo step per committed edit
    });
    this._addSteppers(container);
    this._renderCalloutEditor();
  },

  _applySelectedDeviceSetting(el, dev = this.devices[this.selectedDeviceIndex]) {
    const field = el.dataset.selField;
    if (!dev) return;

    const val = el.type === 'number' || el.dataset.num ? parseFloat(el.value) : el.value;

    // A prop of the SLD component that draws no curve (breaking capacity)
    if (field.startsWith('prop.')) {
      const props = this._devProps(dev);
      if (props) props[field.slice(5)] = val;
      this._renderDeviceList();
      this._refreshGridStatus();
      return;
    }

    if (field.startsWith('cb.')) {
      const cbField = field.slice(3);
      dev.cbParams[cbField] = val;
      // An electronic MCCB's magnetic pickup follows its instantaneous dial
      if (cbField === 'instantaneous_pickup' && typeof TripUnit !== 'undefined') {
        // (also a manufacturer ACB, whose Ii OFF leaves no instantaneous element)
        const tc = TripUnit.targetOfDev(dev);
        const tprof = tc && TripUnit.profile(tc);
        if (tprof) TripUnit._mirrorMagnetic(dev.cbParams, tprof, dev.cbParams.cb_type);
      }
      const root = el.closest('#tcc-selected-settings');
      // Show/hide type-specific fields (ACB bands, MCB curve) when type changes
      if (cbField === 'cb_type') {
        const acbFields = root && root.querySelector('.tcc-sel-acb-fields');
        if (acbFields) acbFields.style.display = val === 'acb' ? '' : 'none';
        const mcbFields = root && root.querySelector('.tcc-sel-mcb-fields');
        if (mcbFields) mcbFields.style.display = val === 'mcb' ? '' : 'none';
        // Give a freshly-typed MCB a sensible curve + matching magnetic pickup
        if (val === 'mcb' && !dev.cbParams.mcb_curve) {
          dev.cbParams.mcb_curve = 'C';
          dev.cbParams.magnetic_pickup = MCB_CURVE_MAGNETIC.C;
          const curveEl = root && root.querySelector('[data-sel-field="cb.mcb_curve"]');
          if (curveEl) curveEl.value = 'C';
          const magEl = root && root.querySelector('[data-sel-field="cb.magnetic_pickup"]');
          if (magEl) magEl.value = dev.cbParams.magnetic_pickup;
        }
      }
      // The IEC 60898 curve sets the MCB's magnetic trip band (B 5×, C 10×,
      // D 20× In) — mirror the properties panel and update it live.
      if (cbField === 'mcb_curve' && MCB_CURVE_MAGNETIC[val]) {
        dev.cbParams.magnetic_pickup = MCB_CURVE_MAGNETIC[val];
        const magEl = root && root.querySelector('[data-sel-field="cb.magnetic_pickup"]');
        if (magEl) magEl.value = dev.cbParams.magnetic_pickup;
      }
    } else if (field.startsWith('zone_reach_') || field.startsWith('zone_delay_')) {
      // Distance relay zone settings
      const parts = field.split('_');
      const zoneIdx = parseInt(parts[parts.length - 1]);
      if (dev.zones && dev.zones[zoneIdx]) {
        if (field.startsWith('zone_reach_')) {
          dev.zones[zoneIdx].reach_ohm = val;
          // Recalculate pickup current
          const vLL = (dev.voltage_kv || 11) * 1000;
          dev.zones[zoneIdx].pickup_a = vLL / (Math.sqrt(3) * val);
        } else {
          dev.zones[zoneIdx].delay_s = val;
        }
      }
    } else {
      dev[field] = val;
      // For fuse, recalculate nearest standard rating
      if (field === 'fuseRating') {
        dev.fuseRating = parseInt(val);
        dev.actualRating = parseInt(val);
      }
      // For distance relay voltage change, recalculate all zone pickup currents
      if (field === 'voltage_kv' && dev.deviceType === 'distance_relay') {
        const vLL = val * 1000;
        for (const z of dev.zones) {
          z.pickup_a = vLL / (Math.sqrt(3) * z.reach_ohm);
        }
      }
    }

    // Integral earth-fault element: sync its pickup/delay back to the parent
    // breaker's ef_ props (the synthetic device has no component of its own).
    if (dev.efParent) {
      const cb = AppState.components.get(dev.efParent);
      if (cb && cb.props) {
        cb.props.ef_pickup_a = dev.pickup;
        cb.props.ef_delay_s = dev.tds;
      }
    }

    // Sync to SLD component
    const devProps = this._devProps(dev);
    const comp = devProps ? { props: devProps } : null;
    if (comp && comp.props) {
      if (dev.deviceType === 'relay') {
        comp.props.pickup_a = dev.pickup;
        comp.props.time_dial = dev.tds;
        comp.props.curve = dev.curveName; // SLD prop key is 'curve'
        comp.props.inst_pickup_a = dev.instPickup || 0;
        comp.props.inst_delay_s = dev.instDelay ?? 0.05;
        if (dev.directional) {
          comp.props.direction = dev.direction;
          comp.props.characteristic_angle_deg = dev.charAngle;
        }
      } else if (dev.deviceType === 'distance_relay') {
        if (dev.zones[0]) { comp.props.z1_reach_ohm = dev.zones[0].reach_ohm; comp.props.z1_delay_s = dev.zones[0].delay_s; }
        if (dev.zones[1]) { comp.props.z2_reach_ohm = dev.zones[1].reach_ohm; comp.props.z2_delay_s = dev.zones[1].delay_s; }
        if (dev.zones[2]) { comp.props.z3_reach_ohm = dev.zones[2].reach_ohm; comp.props.z3_delay_s = dev.zones[2].delay_s; }
        comp.props.voltage_kv = dev.voltage_kv;
      } else if (dev.deviceType === 'cb') {
        Object.assign(comp.props, dev.cbParams);
      } else if (dev.deviceType === 'xfmr_thermal') {
        comp.props.z_percent = dev.zPercent;
      } else if (dev.deviceType === 'cable_thermal') {
        comp.props.k_factor = dev.kFactor;
        comp.props.rated_amps = dev.ratedAmps;
      }
    }

    this.render();
    this._runCoordinationCheck();
    this._renderDeviceList();
  },

  // ── Add custom device ──

  addCustomRelay(name, pickup, tds, curveName) {
    const dev = {
      id: 'custom_' + Date.now(),
      name: name || `Relay ${this.devices.length + 1}`,
      deviceType: 'relay',
      color: this._nextColor(),
      visible: true,
      curveName: curveName || 'IEC Standard Inverse',
      pickup: pickup || 100,
      tds: tds || 1.0,
    };
    this.devices.push(dev);
    this._persistCustomDevice(dev);
    this._afterAddDevice();
  },

  addCustomFuse(name, ratingA) {
    const nearest = this._nearestFuseRating(ratingA || 100);
    const dev = {
      id: 'custom_' + Date.now(),
      name: name || `Fuse ${this.devices.length + 1}`,
      deviceType: 'fuse',
      color: this._nextColor(),
      visible: true,
      fuseRating: nearest || ratingA || 100,
      actualRating: ratingA || 100,
      scaledCurve: !nearest,
    };
    this.devices.push(dev);
    this._persistCustomDevice(dev);
    this._afterAddDevice();
  },

  addCustomCB(name, cbParams) {
    const dev = {
      id: 'custom_' + Date.now(),
      name: name || `CB ${this.devices.length + 1}`,
      deviceType: 'cb',
      color: this._nextColor(),
      visible: true,
      cbParams: {
        cb_type: cbParams.cb_type || 'mccb',
        mcb_curve: cbParams.mcb_curve || 'C',
        trip_rating_a: cbParams.trip_rating_a || 630,
        thermal_pickup: cbParams.thermal_pickup || 1.0,
        magnetic_pickup: cbParams.magnetic_pickup || 10,
        long_time_delay: cbParams.long_time_delay || 10,
        short_time_pickup: cbParams.short_time_pickup || 0,
        short_time_delay: cbParams.short_time_delay || 0,
        instantaneous_pickup: cbParams.instantaneous_pickup || 0,
        ...cbTripExtras(cbParams),
      },
    };
    this.devices.push(dev);
    this._persistCustomDevice(dev);
    this._afterAddDevice();
  },

  // ── Custom curve: user-defined TCC data points ──

  _drawCustomCurve(ctx, dev) {
    const pts = dev.curvePoints;
    if (!pts || pts.length < 2) return;

    ctx.strokeStyle = dev.color;
    ctx.lineWidth = 2;
    ctx.setLineDash([8, 4, 2, 4]); // dash-dot pattern for custom curves
    ctx.beginPath();

    let started = false;
    for (const [current, time] of pts) {
      const scaledI = this._scaleCurrent(current, dev);
      if (scaledI < this.currentMin || scaledI > this.currentMax) continue;
      if (time < this.timeMin || time > this.timeMax) continue;
      const x = this._currentToX(scaledI);
      const y = this._timeToY(time);
      if (!started) { ctx.moveTo(x, y); started = true; }
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.setLineDash([]);

    // Label near middle of curve
    const midIdx = Math.floor(pts.length / 2);
    const [mI, mT] = pts[midIdx];
    const scaledMI = this._scaleCurrent(mI, dev);
    if (scaledMI >= this.currentMin && scaledMI <= this.currentMax && mT >= this.timeMin && mT <= this.timeMax) {
      this._drawLabel(ctx, dev, this._currentToX(scaledMI), this._timeToY(mT), dev.name);
    }
  },

  _customCurveTripTime(dev, currentA) {
    const pts = dev.curvePoints;
    if (!pts || pts.length < 2) return Infinity;

    // Log-log interpolation between data points (sorted by current ascending)
    if (currentA <= pts[0][0]) return Infinity;
    if (currentA >= pts[pts.length - 1][0]) return pts[pts.length - 1][1];

    for (let i = 0; i < pts.length - 1; i++) {
      const [i1, t1] = pts[i];
      const [i2, t2] = pts[i + 1];
      if (currentA >= i1 && currentA <= i2) {
        // Log-log interpolation
        const logI = Math.log10(currentA);
        const logI1 = Math.log10(i1);
        const logI2 = Math.log10(i2);
        const logT1 = Math.log10(Math.max(t1, 1e-6));
        const logT2 = Math.log10(Math.max(t2, 1e-6));
        const frac = (logI - logI1) / (logI2 - logI1);
        return Math.pow(10, logT1 + frac * (logT2 - logT1));
      }
    }
    return Infinity;
  },

  addCustomCurveFromCSV(name, csvText) {
    const lines = csvText.trim().split('\n');
    const points = [];
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#') || trimmed.toLowerCase().startsWith('current')) continue;
      const parts = trimmed.split(/[,;\t]+/);
      const current = parseFloat(parts[0]);
      const time = parseFloat(parts[1]);
      if (isFinite(current) && isFinite(time) && current > 0 && time > 0) {
        points.push([current, time]);
      }
    }

    if (points.length < 2) {
      UI.toast('CSV must contain at least 2 valid data points (current, time).', 'error');
      return false;
    }

    // Sort by current ascending
    points.sort((a, b) => a[0] - b[0]);

    const dev = {
      id: 'custom_curve_' + Date.now(),
      name: name || `Custom ${this.devices.length + 1}`,
      deviceType: 'custom_curve',
      color: this._nextColor(),
      visible: true,
      curvePoints: points,
    };
    this.devices.push(dev);
    this._persistCustomDevice(dev);

    this._afterAddDevice();
    return true;
  },

  // Select the device just added (so the inspector shows it), close the popover, refresh
  _afterAddDevice() {
    this.selectedDeviceIndex = this.devices.length - 1;
    this._closeAddPopover();
    this._renderDeviceList();
    this._renderSelectedDeviceSettings();
    this.render();
    this._runCoordinationCheck();
    this._renderMiniSLD();
  },

  _openAddPopover() {
    const pop = document.getElementById('tcc-add-popover');
    if (!pop) return;
    pop.style.display = '';
    document.getElementById('btn-tcc-add-device')?.setAttribute('aria-expanded', 'true');
    pop.querySelector('input:not([type=file]), select')?.focus();
  },

  _closeAddPopover() {
    const pop = document.getElementById('tcc-add-popover');
    if (!pop || pop.style.display === 'none') return false;
    pop.style.display = 'none';
    const btn = document.getElementById('btn-tcc-add-device');
    btn?.setAttribute('aria-expanded', 'false');
    return true;
  },

  // ── Coordination / Grading Check ──

  /**
   * Convert a current at the faulted/test bus into the amps a device actually
   * carries on its own voltage level: I_device = I_fault × (V_faultbus / V_device).
   * Pinned to the faulted bus voltage, NOT the chart's reference voltage.
   */
  _referCurrent(amps, faultVoltageKv, dev) {
    if (!faultVoltageKv || !dev || !dev.voltage_kv) return amps;
    return amps * (faultVoltageKv / dev.voltage_kv);
  },

  /**
   * Element class for grading: earth-fault (50N/51N) elements see residual
   * current and grade at ik1; phase devices grade at ik3. Mixed pairs are
   * graded only in the (upstream=earth, downstream=phase) direction — an earth
   * fault downstream of a phase device flows through it, so the upstream 51N
   * must clear slower than the downstream fuse/CB at the earth-fault (ik1)
   * current. The reverse pairing (upstream=phase, downstream=earth) is skipped:
   * a phase device set well above load current is not expected to respond at
   * ik1 levels, and grading it there is nonstandard.
   */
  _deviceElementClass(dev) {
    return dev.relayType === '50N/51N' ? 'earth' : 'phase';
  },

  /**
   * Required grading margin (CTI) per pair type, order-aware [PROT-12]:
   *   relay/CB over relay/CB:        this.gradingMargin (default 0.3 s)
   *   relay/CB over DOWNSTREAM fuse: 0.2 s — no CB opening time on the fuse
   *     side, so the upstream device needs less margin over the fuse's
   *     total-clearing curve.
   *   UPSTREAM fuse over relay/CB:   full gradingMargin — the fuse's melting
   *     curve must clear the downstream relay time PLUS breaker opening time
   *     and pre-arc tolerance/pre-damage allowance, so the 0.2 s relief does
   *     NOT apply when the fuse is on the upstream side.
   * When the pair order is unknown (assumed mode) the conservative full
   * margin is used for mixed fuse pairs.
   * Fuse–fuse pairs are handled by the I²t ratio rule, not a time margin.
   */
  _requiredMargin(devUp, devDown, orderKnown = true) {
    if (orderKnown && devDown.deviceType === 'fuse' && devUp.deviceType !== 'fuse') return 0.2;
    return this.gradingMargin;
  },

  /**
   * Fuse–fuse selectivity check [PROT-17]. The downstream fuse's total-clearing
   * I²t must stay below the upstream fuse's pre-arcing I²t. IEC 60269-1 gG
   * fuses discriminate at a 1.6:1 rating ratio (the standard's I²t gates are
   * designed for it); 2:1 is the conventional recommended margin.
   * Returns { ratio, status } with status:
   *   'pass'     ratio ≥ 2.0
   *   'warning'  1.6 ≤ ratio < 2.0 — meets the IEC 60269 minimum, 2:1 recommended
   *   'critical' ratio < 1.6 — below the IEC 60269 gG discrimination minimum
   */
  _fuseFuseSelectivity(devDown, devUp) {
    const rDown = devDown.fuseRating || devDown.actualRating || 0;
    const rUp = devUp.fuseRating || devUp.actualRating || 0;
    if (rDown <= 0 || rUp <= 0) return { ratio: 0, status: 'critical' };
    const ratio = rUp / rDown;
    // The nominal 1.6:1 minimum with tolerance for R10-series rounding: the
    // standard two-step gG pairs the rule intends to accept compute slightly
    // below 1.6 (100/63 = 1.587, 125/80 = 1.5625, 315/200 = 1.575).
    const IEC_MIN = 1.5625;
    if (ratio >= 2.0) return { ratio, status: 'pass' };
    if (ratio >= IEC_MIN) return { ratio, status: 'warning' };
    return { ratio, status: 'critical' };
  },

  /**
   * Trip time used for the DOWNSTREAM device of a grading pair. Fuse curves are
   * pre-arcing (melting) times; the upstream device must clear the fuse's TOTAL
   * clearing time, approximated as 1.2× the pre-arcing time (IEC 60269 practice).
   */
  _downstreamClearingTime(dev, currentA) {
    const t = this._deviceTripTime(dev, currentA);
    if (dev.deviceType === 'fuse' && isFinite(t) && t > 0) return t * 1.2;
    return t;
  },

  /**
   * Build the test points for coordination checks. Prefers actual fault-study
   * results — each point carries the faulted bus voltage so the current can be
   * referred to each device's own voltage level — and falls back to generic
   * current levels (no referral possible) when no fault study has been run.
   * Each point: { amps, voltageKv (null = unknown frame), earth (bool),
   * busId (null = generic level, not tied to a studied bus) }. The busId lets
   * the grading engines restrict each pair's test points to buses actually
   * downstream of the pair [PROT-7].
   */
  _buildCoordinationTestPoints(fallbackAmps = [500, 1000, 2000, 5000, 10000, 20000]) {
    const points = [];
    const fr = AppState.freshResult('faultResults');
    let hasPhase = false, hasEarth = false;
    if (fr && fr.buses) {
      for (const [busId, r] of Object.entries(fr.buses)) {
        const comp = AppState.components.get(busId);
        const vkv = r.voltage_kv || comp?.props?.voltage_kv || null;
        if (r.ik3) { points.push({ amps: r.ik3 * 1000, voltageKv: vkv, earth: false, busId }); hasPhase = true; }
        if (r.ik1) { points.push({ amps: r.ik1 * 1000, voltageKv: vkv, earth: true, busId }); hasEarth = true; }
      }
      // A 3-phase-only study leaves ik1 null on every bus (and an SLG-only study
      // leaves ik3 null). Without points of the missing class, earth (50N/51N)
      // or phase device pairs would be silently skipped and falsely reported as
      // coordinated. Backfill the missing class from the available one so the
      // pair loop always has something to test (an SLG fault current is bounded
      // above by the 3-phase value, so using ik3 for earth points is conservative).
      if (points.length > 0 && (!hasPhase || !hasEarth)) {
        const missingEarth = !hasEarth;
        for (const p of [...points]) {
          points.push({ amps: p.amps, voltageKv: p.voltageKv, earth: missingEarth, busId: p.busId });
        }
      }
    }
    if (points.length === 0) {
      for (const a of fallbackAmps) {
        points.push({ amps: a, voltageKv: null, earth: false, busId: null });
        points.push({ amps: a, voltageKv: null, earth: true, busId: null });
      }
    }
    return points;
  },

  /**
   * [PROT-19] Reverse-looking directional (67) relays do not operate for
   * forward (source-to-load) faults — they are excluded from downstream
   * grading pairs and sequence-of-operation, but stay on the chart.
   */
  _isReverseDirectional(dev) {
    return !!(dev && dev.directional && dev.direction === 'reverse');
  },

  /**
   * [PROT-8] Whether a transformer blocks zero-sequence (residual) current
   * from passing between its windings. Only a grounded-star / grounded-star
   * (YNyn) group passes zero sequence through: a delta or zigzag winding
   * traps residual current locally, and an ungrounded star gives it no
   * return path (e.g. Dyn11, YNd11, Yzn11, Yyn0, Dd0 all block).
   */
  _xfmrBlocksZeroSeq(comp) {
    const vg = String(comp?.props?.vector_group || 'Dyn11');
    return !/^ynyn/i.test(vg.replace(/[^a-z]/gi, ''));
  },

  /**
   * [PROT-7] Coordination test points for an in-series pair must be capped at
   * the downstream device's maximum through-fault: a bus is a valid test point
   * only if faults at that bus actually flow through BOTH devices, i.e. both
   * appear (upstream before downstream) on the bus's source-side device chain.
   * This stops electrically-upstream bus faults (e.g. an 11 kV 8 kA point)
   * being ratio-referred into a 0.4 kV pair as a fictitious 220 kA test.
   *
   * [PROT-8] For earth-fault (ik1) points, additionally require that no
   * transformer between the pair's upstream device and the faulted bus blocks
   * zero sequence — residual current does not propagate through a delta or
   * zigzag winding, so ratio-referring ik1 across one is meaningless.
   *
   * busMap is the map populated by _buildProtectionPaths(busMap).
   * Returns Map<busId, { earthOk }> — buses absent from the map are not valid
   * test points for this pair.
   */
  _pairTestBusEligibility(busMap, devUp, devDown) {
    const map = new Map();
    if (!busMap) return map;
    for (const [busId, groups] of busMap) {
      for (const g of groups) {
        const iUp = g.devices.indexOf(devUp);
        if (iUp < 0) continue;
        const iDown = g.devices.indexOf(devDown);
        if (iDown < 0 || iDown <= iUp) continue;
        const xfmrs = (g.xfmrsAfter && g.xfmrsAfter[iUp]) || [];
        const earthOk = !xfmrs.some(x => this._xfmrBlocksZeroSeq(x));
        const cur = map.get(busId);
        if (cur) cur.earthOk = cur.earthOk || earthOk;
        else map.set(busId, { earthOk });
      }
    }
    return map;
  },

  /**
   * Shared test-point filter for one pair at one test point [PROT-7]/[PROT-8]:
   * returns true when the point must be skipped. Points not tied to a studied
   * bus (busId null — generic fallback levels) are never filtered.
   */
  _skipTestPointForPair(tp, eligibility, earthPair) {
    if (tp.busId == null) return false;
    const e = eligibility.get(tp.busId);
    if (!e) return true;                    // bus not downstream of the pair
    if (earthPair && !e.earthOk) return true; // ik1 blocked by Dyn/zigzag winding
    return false;
  },

  /**
   * Collect device pairs that are actually in series on a protection path,
   * ordered [upstream, downstream]. Pairs not on a common path are not graded.
   */
  _seriesDevicePairs(paths, deviceSet) {
    const seen = new Set();
    const pairs = [];
    for (const path of paths) {
      for (let i = 0; i < path.length; i++) {
        for (let j = i + 1; j < path.length; j++) {
          const up = path[i];
          const down = path[j];
          if (deviceSet && (!deviceSet.has(up) || !deviceSet.has(down))) continue;
          const key = `${up.id}|${down.id}`;
          if (seen.has(key)) continue;
          seen.add(key);
          pairs.push({ up, down });
        }
      }
    }
    return pairs;
  },

  /**
   * Trip times for an in-series (upstream, downstream) pair at one test point,
   * with the fault current referred to each device's own voltage level and the
   * downstream device graded on its total-clearing time. Shared by the
   * coordination check, auto-coordination, and miscoordination detection so the
   * referral/curve evaluation cannot drift between them. Returns {tUp, tDown}
   * (NaN when a device does not operate at the referred current).
   */
  _seriesPairTripTimes(devUp, devDown, tp) {
    const iUp = this._referCurrent(tp.amps, tp.voltageKv, devUp);
    const iDown = this._referCurrent(tp.amps, tp.voltageKv, devDown);
    return {
      // upstream at its fastest, downstream at its slowest: the margin that
      // holds across both devices' tolerances
      tUp: this._deviceTripTime(devUp, iUp, 'min'),
      tDown: this._downstreamClearingTime(devDown, iDown),
    };
  },

  _runCoordinationCheck() {
    const resultsDiv = document.getElementById('tcc-coord-results');
    if (!resultsDiv) return;

    let preview = this._autoPreviewHtml();
    if (this._autoNote) {
      preview += `<div class="${this._autoNote.ok ? 'tcc-coord-pass' : 'tcc-coord-info'}" style="white-space:pre-wrap;margin-bottom:8px">${escHtml(this._autoNote.msg)}</div>`;
      this._autoNote = null;
    }
    const pathSet = this._pathIdSet();
    const visible = this.devices.filter(d => d.visible && this._inPathView(d, pathSet));
    if (visible.length < 2) {
      this._coordRows = [];
      resultsDiv.innerHTML = preview + '<div class="tcc-coord-info">Add at least 2 visible devices to check coordination.</div>';
      this._bindCoordResults(resultsDiv);
      this._refreshGridStatus();
      return;
    }

    // Test points: fault-study levels pinned to the faulted bus voltage when
    // available, so each current can be referred to the device's voltage level
    const testPoints = this._buildCoordinationTestPoints();

    // Topology-aware pairing: only grade pairs that are actually in series on
    // a protection path. Without topology, fall back to all visible pairs with
    // the order flagged as assumed.
    const busMap = new Map();
    const paths = this._buildProtectionPaths(busMap);
    const visSet = new Set(visible);
    const seriesPairs = this._seriesDevicePairs(paths, visSet);
    const hasTopology = seriesPairs.length > 0;

    // One row per graded pair — the tightest test point, whether it passes or not.
    // Rows drive the results table and the on-chart highlight / margin band.
    const rowMap = new Map();
    const noteRow = (up, down, tp, margin, required, relevant, assumed) => {
      const key = `${up.id}|${down.id}`;
      const slack = margin - required;
      const cur = rowMap.get(key);
      // Prefer points where a trip actually matters (< 10 s), then the smallest slack
      if (cur && (cur.relevant && !relevant || (cur.relevant === relevant && cur.slack <= slack))) return;
      rowMap.set(key, {
        key, up, down, tp, margin, required, slack, relevant, assumed,
        status: (margin < required && relevant) ? 'fail' : 'pass',
      });
    };
    // [PROT-18] Damage/withstand curves are limits, not operating devices —
    // they must not be pairwise time-graded in assumed (no-topology) mode.
    // (In topology mode they never appear on protection paths.)
    const DAMAGE_TYPES = new Set(['xfmr_thermal', 'cable_thermal', 'custom_curve']);

    const checkPair = (devUp, devDown, assumed) => {
      // [PROT-19] Reverse-looking 67 relays do not operate for forward faults
      if (this._isReverseDirectional(devUp) || this._isReverseDirectional(devDown)) return;
      // Motor start profiles are LOAD curves — never time-graded (in either
      // mode); coordination against them is visual ([PS-16/R3 Finding 14]).
      if (devUp.deviceType === 'motor_start' || devDown.deviceType === 'motor_start') return;
      // [PROT-18] Skip damage-curve entries in assumed pairwise grading
      if (assumed && (DAMAGE_TYPES.has(devUp.deviceType) || DAMAGE_TYPES.has(devDown.deviceType))) return;
      // Mixed phase/earth pairs: grade (upstream=earth, downstream=phase) at
      // ik1 — the earth fault flows through the downstream phase device — but
      // skip (upstream=phase, downstream=earth) (see _deviceElementClass).
      // Without topology the order is unknown, so mixed pairs are skipped.
      const upClass = this._deviceElementClass(devUp);
      const downClass = this._deviceElementClass(devDown);
      if (assumed) {
        if (upClass !== downClass) return;
      } else if (upClass === 'phase' && downClass === 'earth') {
        return;
      }
      // Earth-class upstream elements grade at earth-fault (ik1) test points
      const earthPair = upClass === 'earth';

      // Fuse–fuse pairs: I²t / rating-ratio rule instead of a time margin
      // [PROT-17]. In assumed mode [PROT-18] the order is unknown — assume the
      // larger rating is the upstream fuse and apply the same ratio tiers.
      if (devUp.deviceType === 'fuse' && devDown.deviceType === 'fuse') {
        let fUp = devUp, fDown = devDown;
        if (assumed) {
          const rA = devUp.fuseRating || devUp.actualRating || 0;
          const rB = devDown.fuseRating || devDown.actualRating || 0;
          if (rB > rA) { fUp = devDown; fDown = devUp; }
        }
        const sel = this._fuseFuseSelectivity(fDown, fUp);
        rowMap.set(`${fUp.id}|${fDown.id}`, {
          key: `${fUp.id}|${fDown.id}`, up: fUp, down: fDown, tp: null,
          ratioRule: true, ratio: sel.ratio, assumed, slack: sel.status === 'pass' ? 1 : -1,
          status: sel.status === 'pass' ? 'pass' : sel.status === 'warning' ? 'warn' : 'fail',
        });
        return;
      }

      const required = this._requiredMargin(devUp, devDown, !assumed);
      // [PROT-7]/[PROT-8] Restrict fault-study test points to buses whose
      // faults actually flow through the pair (only known with topology)
      const eligibility = assumed ? null : this._pairTestBusEligibility(busMap, devUp, devDown);

      for (const tp of testPoints) {
        if (tp.earth !== earthPair) continue;
        if (!assumed && this._skipTestPointForPair(tp, eligibility, earthPair)) continue;

        if (assumed) {
          // Order unknown: flag pairs that trip within the required margin of
          // each other, without asserting which is upstream. Both graded on
          // their own trip time (referred to each device's voltage level).
          const tA = this._deviceTripTime(devUp, this._referCurrent(tp.amps, tp.voltageKv, devUp));
          const tB = this._deviceTripTime(devDown, this._referCurrent(tp.amps, tp.voltageKv, devDown));
          if (!isFinite(tA) || !isFinite(tB) || tA <= 0 || tB <= 0) continue;
          const fasterFirst = tA < tB;
          // Faster device is reported as downstream, slower as upstream
          const up = fasterFirst ? devDown : devUp;
          const down = fasterFirst ? devUp : devDown;
          noteRow(up, down, tp, Math.abs(tA - tB), required, Math.min(tA, tB) < 10, true);
        } else {
          const { tUp, tDown } = this._seriesPairTripTimes(devUp, devDown, tp);
          if (!isFinite(tUp) || !isFinite(tDown) || tUp <= 0 || tDown <= 0) continue;
          noteRow(devUp, devDown, tp, tUp - tDown, required, Math.min(tUp, tDown) < 10, false);
        }
      }
    };

    if (hasTopology) {
      for (const pair of seriesPairs) checkPair(pair.up, pair.down, false);
    } else {
      for (let i = 0; i < visible.length; i++) {
        for (let j = i + 1; j < visible.length; j++) {
          checkPair(visible[i], visible[j], true);
        }
      }
    }

    const order = { fail: 0, warn: 1, pass: 2 };
    const rows = [...rowMap.values()].sort((a, b) => order[a.status] - order[b.status] || a.slack - b.slack);
    this._coordRows = rows;
    if (this._pairFocus && !rows.some(r => r.key === this._pairFocus)) this._pairFocus = null;
    this._refreshGridStatus();

    const fmtDt = (t) => t >= 1 ? t.toFixed(2) + ' s' : (t * 1000).toFixed(0) + ' ms';
    const fmtI = (a) => a >= 1000 ? (a / 1000).toFixed(1) + ' kA' : Math.round(a) + ' A';
    const orderNote = hasTopology ? '' : ' <span class="tcc-coord-info">(assumed order — no source-to-load topology found)</span>';
    const nFail = rows.filter(r => r.status === 'fail').length;
    const nWarn = rows.filter(r => r.status === 'warn').length;
    const nPass = rows.length - nFail - nWarn;
    const pill = { pass: '<span class="tcc-status tcc-status-pass">✓ Pass</span>', warn: '<span class="tcc-status tcc-status-warn">! Note</span>', fail: '<span class="tcc-status tcc-status-fail">✗ Fail</span>' };
    const generic = testPoints.every(tp => tp.busId == null);
    if (this._wsMounted) {
      this._wsCoordTable(resultsDiv, rows, { preview, generic, hasTopology, pathSet, visible });
      this._renderFaultPane();
      if (this._pairFocus) this.render();
      return;
    }

    const rowHtml = (r) => {
      const focus = r.key === this._pairFocus ? ' tcc-row-focus' : '';
      let cells;
      if (r.ratioRule) {
        const ratioTxt = r.ratio > 0 ? `${r.ratio.toFixed(2)}:1` : '?:1';
        cells = `<td data-label="At current">—</td><td data-label="Margin" class="${r.status === 'fail' ? 'tcc-margin-fail' : ''}">fuse ratio ${ratioTxt}</td><td data-label="Required">≥ 1.6:1 (2:1 rec.)</td>`;
      } else {
        const bus = r.tp.busId ? AppState.components.get(r.tp.busId)?.props?.name : null;
        const where = bus ? ` <span class="tcc-coord-info">${escHtml(bus)} ${r.tp.earth ? 'SLG' : '3Φ'}</span>` : '';
        cells = `<td data-label="At current">${fmtI(r.tp.amps)}${where}</td><td data-label="Margin" class="${r.status === 'fail' ? 'tcc-margin-fail' : ''}">${fmtDt(r.margin)}</td><td data-label="Required">${fmtDt(r.required)}</td>`;
      }
      return `<tr class="tcc-coord-row${focus}" data-key="${escHtml(r.key)}" tabindex="0" role="button" aria-label="Show ${escHtml(r.down.name)} and ${escHtml(r.up.name)} on the chart"><td>${pill[r.status]}</td><td data-label="Downstream">${escHtml(r.down.name)}</td><td data-label="Upstream">${escHtml(r.up.name)}</td>${cells}</tr>`;
    };

    let html = preview;
    if (generic) {
      html += `<div class="tcc-coord-generic">No fault study in this project \u2014 pairs are graded at generic test currents (500 A \u2013 20 kA). Run Fault Analysis to grade at the real fault levels.</div>`;
    }
    if (rows.length === 0) {
      html += `<div class="tcc-coord-info">No ${hasTopology ? 'in-series' : 'comparable'} device pairs to grade${pathSet ? ' on this path' : ''}.${orderNote}</div>`;
    } else {
      const shownRows = this._coordFailsOnly ? rows.filter(r => r.status !== 'pass') : rows;
      const grouped = !this._coordShowAll && shownRows.length > 12;
      html += `<div class="tcc-coord-summary"><strong>${nFail}</strong> fail · ${nWarn} note · ${nPass} pass${pathSet ? ' on this path' : ''}${orderNote} — click a row to show the pair on the chart.</div>`;
      html += `<div class="tcc-coord-controls">
        <button class="btn-small ${this._coordFailsOnly ? 'active' : ''}" data-coord-act="fails" aria-pressed="${escHtml(this._coordFailsOnly)}">Fails only</button>
        ${shownRows.length > 12 || this._coordShowAll ? `<button class="btn-small ${grouped ? 'active' : ''}" data-coord-act="group" aria-pressed="${grouped}" title="Group the pairs under their upstream device">Group by upstream</button>` : ''}
        ${!pathSet && this._miniSLDEndpointDeviceIdx < 0 && rows.length > 12 ? '<span class="tcc-coord-info">Tip: set a furthest grading point (\u21E5) to check one path at a time.</span>' : ''}
      </div>`;
      if (shownRows.length === 0) {
        html += '<div class="tcc-coord-info">No failing pairs.</div>';
      } else {
        html += `<table class="tcc-coord-table"><thead><tr><th>Status</th><th>Downstream${hasTopology ? '' : ' (assumed)'}</th><th>Upstream${hasTopology ? '' : ' (assumed)'}</th><th>At current</th><th>Margin</th><th>Required</th></tr></thead><tbody>`;
        if (grouped) {
          // One block per upstream device: its worst pair, the rest on demand
          const groups = new Map();
          for (const r of shownRows) {
            if (!groups.has(r.up.name)) groups.set(r.up.name, []);
            groups.get(r.up.name).push(r);
          }
          for (const [up, list] of groups) {
            const open = this._coordOpen.has(up);
            const fails = list.filter(r => r.status === 'fail').length;
            html += `<tr class="tcc-coord-group"><td colspan="6"><button class="tcc-coord-group-toggle" data-coord-up="${escHtml(up)}" aria-expanded="${open}">${open ? '\u25BE' : '\u25B8'} Upstream <strong>${escHtml(up)}</strong> \u2014 ${list.length} pair${list.length > 1 ? 's' : ''}${fails ? ` \u00B7 ${fails} fail` : ''}${!open && list.length > 1 ? ` <span class="tcc-coord-info">(worst shown, ${list.length - 1} more)</span>` : ''}</button></td></tr>`;
            html += rowHtml(list[0]);
            if (open) for (const r of list.slice(1)) html += rowHtml(r);
          }
        } else {
          for (const r of shownRows) html += rowHtml(r);
        }
        html += '</tbody></table>';
      }
    }

    // [PS-15] The gG fuse model is a representative mid-corridor curve per
    // rating, fitted to the IEC 60269-1 gates ([TC1]), not a manufacturer's
    // — surface the caveat in the UI so final fuse grading is done against
    // manufacturer curves.
    if (visible.some(d => d.deviceType === 'fuse')) {
      html += `<div class="tcc-coord-info" style="margin-top:6px">Fuse curves are a
        representative gG characteristic fitted to the IEC 60269-1 gates, not a
        manufacturer's curve — confirm final fuse grading against manufacturer
        time-current data.</div>`;
    }

    resultsDiv.innerHTML = html;
    this._bindCoordResults(resultsDiv);
    this._renderFaultPane();
    if (this._pairFocus) this.render(); // keep the margin band in step with edits
  },

  // Row click / Enter: focus the pair on the chart (click again to clear)
  _bindCoordResults(container) {
    container.querySelectorAll('.tcc-coord-row').forEach(tr => {
      const go = () => this._focusPair(tr.dataset.key);
      tr.addEventListener('click', go);
      tr.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
    });
    container.querySelectorAll('[data-coord-act]').forEach(btn => {
      btn.addEventListener('click', () => {
        if (btn.dataset.coordAct === 'fails') this._coordFailsOnly = !this._coordFailsOnly;
        else this._coordShowAll = !this._coordShowAll; // 'group' toggles between grouped and every pair
        this._runCoordinationCheck();
      });
    });
    container.querySelectorAll('[data-coord-up]').forEach(btn => {
      btn.addEventListener('click', () => {
        const up = btn.dataset.coordUp;
        if (this._coordOpen.has(up)) this._coordOpen.delete(up); else this._coordOpen.add(up);
        this._runCoordinationCheck();
      });
    });
    container.querySelectorAll('[data-preview-action]').forEach(btn => {
      btn.addEventListener('click', () => {
        if (btn.dataset.previewAction === 'keep') this._keepAutoPreview();
        else this._revertAutoPreview();
      });
    });
  },

  _focusPair(key) {
    this._pairFocus = (this._pairFocus === key) ? null : key;
    this._syncPairFocusUI();
    if (this._wsMounted) this._renderMiniSLD(); // the pair is marked in the one-line tree
    const row = this._focusRow();
    if (row && row.tp) {
      // Bring the pair into view if the current view has scrolled away from it
      const p = this._rowPoint(row);
      if (p && (p.x < this.plotLeft || p.x > this.plotRight || p.y < this.plotTop || p.y > this.plotBottom)) {
        this.fitView();
        return;
      }
    }
    this.render();
  },

  _syncPairFocusUI() {
    document.querySelectorAll('#tcc-coord-results .tcc-coord-row').forEach(tr => {
      tr.classList.toggle('tcc-row-focus', tr.dataset.key === this._pairFocus);
    });
    document.querySelectorAll('#tcc-coord-results [data-tbl-row^="pairs:"]').forEach(tr => {
      tr.classList.toggle('tcc-row-focus', tr.dataset.tblRow.slice(6) === this._pairFocus);
    });
  },

  _focusRow() {
    if (!this._pairFocus) return null;
    return (this._coordRows || []).find(r => r.key === this._pairFocus) || null;
  },

  // Live trip times for a row's pair at its test current (recomputed so drags/nudges update the band)
  _rowTimes(row) {
    if (row.assumed) {
      const tA = this._deviceTripTime(row.up, this._referCurrent(row.tp.amps, row.tp.voltageKv, row.up));
      const tB = this._deviceTripTime(row.down, this._referCurrent(row.tp.amps, row.tp.voltageKv, row.down));
      return { tUp: Math.max(tA, tB), tDown: Math.min(tA, tB) };
    }
    return this._seriesPairTripTimes(row.up, row.down, row.tp);
  },

  _rowPoint(row) {
    const { tUp, tDown } = this._rowTimes(row);
    if (!isFinite(tUp) || !isFinite(tDown) || tUp <= 0 || tDown <= 0) return null;
    const iDown = this._referCurrent(row.tp.amps, row.tp.voltageKv, row.down);
    return { x: this._currentToX(this._scaleCurrent(iDown, row.down)), y: this._timeToY(tDown), tUp, tDown };
  },

  // Shaded time gap between the pair's curves at the test current, labelled with Δt vs required
  _drawMarginBand(ctx, row) {
    if (!row.tp || row.ratioRule) return;
    const p = this._rowPoint(row);
    if (!p || p.x < this.plotLeft || p.x > this.plotRight) return;
    const yUp = this._timeToY(p.tUp), yDown = this._timeToY(p.tDown);
    const margin = p.tUp - p.tDown;
    const ok = margin >= row.required;
    const col = ok ? '#2e7d32' : '#c62828';
    const top = Math.max(this.plotTop, Math.min(yUp, yDown)), bot = Math.min(this.plotBottom, Math.max(yUp, yDown));

    ctx.save();
    ctx.strokeStyle = col; ctx.lineWidth = 1; ctx.setLineDash([3, 3]); ctx.globalAlpha = 0.7;
    ctx.beginPath(); ctx.moveTo(p.x, this.plotTop); ctx.lineTo(p.x, this.plotBottom); ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = 0.25; ctx.fillStyle = col;
    ctx.fillRect(p.x - 5, top, 10, Math.max(2, bot - top));
    ctx.globalAlpha = 1;
    for (const [dev, y] of [[row.up, yUp], [row.down, yDown]]) {
      if (y < this.plotTop || y > this.plotBottom) continue;
      ctx.beginPath(); ctx.arc(p.x, y, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = dev.color; ctx.fill(); ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.stroke();
    }
    const fmt = (t) => t >= 1 ? t.toFixed(2) + ' s' : (t * 1000).toFixed(0) + ' ms';
    const line1 = `Δt ${fmt(margin)}`;
    const line2 = `${ok ? '≥' : '<'} ${fmt(row.required)} required ${ok ? '✓' : '✗'}`;
    ctx.font = '600 11px -apple-system, BlinkMacSystemFont, sans-serif';
    const w = Math.max(ctx.measureText(line1).width, ctx.measureText(line2).width) + 14;
    const bx = (p.x + 12 + w > this.plotRight) ? p.x - 12 - w : p.x + 12;
    const by = Math.max(this.plotTop + 2, Math.min(this.plotBottom - 34, (top + bot) / 2 - 17));
    ctx.fillStyle = 'rgba(255,255,255,0.94)'; ctx.strokeStyle = col; ctx.lineWidth = 1;
    ctx.fillRect(bx, by, w, 32); ctx.strokeRect(bx, by, w, 32);
    ctx.fillStyle = col; ctx.textAlign = 'left';
    ctx.fillText(line1, bx + 7, by + 13);
    ctx.font = '10px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.fillText(line2, bx + 7, by + 26);
    ctx.restore();
  },

  // `edge` 'min': a breaker with published tolerances at its FASTEST (what an
  // upstream device may do), else the datasheet maximum everywhere
  _deviceTripTime(dev, currentA, edge) {
    if (dev.deviceType === 'relay') {
      // Account for CT saturation: relay sees reduced current when CT saturates
      const effectiveA = dev.ctSat ? ctEffectiveCurrent(currentA, dev.ctSat) : currentA;
      const M = effectiveA / dev.pickup;
      let t = idmtTripTime(dev.curveName, M, dev.tds, dev.idmtMax);
      // Instantaneous (50) element: definite-time trip above its pickup
      if (dev.instPickup > 0 && effectiveA >= dev.instPickup) {
        t = Math.min(t, dev.instDelay ?? 0.05);
      }
      return t;
    } else if (dev.deviceType === 'distance_relay') {
      return distanceRelayTripTime(dev.zones, currentA);
    } else if (dev.deviceType === 'fuse') {
      return fuseTripTime(dev.fuseRating, currentA) || Infinity;
    } else if (dev.deviceType === 'cb') {
      return edge === 'min' ? cbTripBand(dev.cbParams, currentA).tMin : cbTripTime(dev.cbParams, currentA);
    } else if (dev.deviceType === 'xfmr_thermal') {
      // C57.109 K/I² portion is only valid above ~3.5×Ir
      if (currentA <= dev.ratedA * 3.5) return Infinity;
      return (dev.ratedA * dev.ratedA * this._xfmrDamageK(dev)) / (currentA * currentA);
    } else if (dev.deviceType === 'cable_thermal') {
      if (currentA <= dev.ratedAmps) return Infinity;
      const kS = dev.kFactor * dev.sizeMm2;
      return (kS * kS) / (currentA * currentA);
    } else if (dev.deviceType === 'custom_curve') {
      return this._customCurveTripTime(dev, currentA);
    }
    return Infinity;
  },

  // ── Topology Analysis: determine upstream/downstream device ordering ──

  /**
   * Build ordered protection paths from sources (utility/generator) to loads.
   * Returns array of paths, where each path is an ordered array of TCC device
   * objects from upstream (source-side) to downstream (load-side).
   *
   * When a Map is passed as busMap, it is populated with
   *   busId -> [{ sig, devices, xfmrsAfter }] where devices is the ordered
   * list of protection devices on the SOURCE side of that bus (closest
   * upstream last) and xfmrsAfter[i] is the list of transformer components
   * between devices[i] and the bus (used for zero-sequence blocking checks
   * [PROT-8]).
   *
   * Reverse-looking directional (67) relays do not operate for forward
   * (source-to-load) faults and are excluded from the paths [PROT-19].
   */
  _sourceIdSet() {
    const out = new Set();
    for (const [id, comp] of AppState.components) {
      if (['utility', 'generator', 'solar_pv', 'wind_turbine', 'battery'].includes(comp.type)) out.add(id);
    }
    return out;
  },

  // Component adjacency for the path walks. A breaker-pair changeover's
  // inputs are their own nodes (<id>__in_k, the TCC device id of that
  // input's breaker), each joined to the changeover (its output side).
  _pathAdjacency(wires) {
    const adj = new Map();
    const link = (a, b) => {
      if (!adj.has(a)) adj.set(a, []);
      if (!adj.has(b)) adj.set(b, []);
      adj.get(a).push(b);
      adj.get(b).push(a);
    };
    const endNode = (cid, port) => {
      const c = AppState.components.get(cid);
      if (Components.isBreakerPair(c) && (port === 'in_1' || port === 'in_2')) {
        const leg = `${cid}__${port}`;
        if (!adj.has(leg)) link(leg, cid);
        return leg;
      }
      return cid;
    };
    for (const [, w] of wires) {
      link(endNode(w.fromComponent, w.fromPort), endNode(w.toComponent, w.toPort));
    }
    // Linked off-page connectors join their two ends like a wire
    for (const [a, b] of Components.offpagePairs()) link(a, b);
    return adj;
  },

  _buildProtectionPaths(busMap = null) {
    const wires = AppState.wires;
    if (!wires || wires.size === 0) return [];

    // Build adjacency map: compId -> [neighbor ids]
    const adj = this._pathAdjacency(wires);

    // Find source components (utility, generator)
    const sources = [];
    for (const [id, comp] of AppState.components) {
      if (comp.type === 'utility' || comp.type === 'generator') {
        sources.push(id);
      }
    }
    if (sources.length === 0) return [];

    // Every generating source. A path must never run THROUGH another source: a
    // generator/PV breaker on the same bus is not downstream of the utility
    // feeder — no load current flows from one source into another's terminals.
    const sourceSet = this._sourceIdSet();

    // Protection device types that appear on TCC
    const protTypes = new Set(['relay', 'fuse', 'cb']);
    const isProtDevice = (id) => {
      const comp = AppState.components.get(id);
      if (!comp) return !!tccDevMap.get(id)?.coParent;
      if (comp.type === 'relay') {
        return comp.props?.relay_type === '50/51' || comp.props?.relay_type === '50N/51N' ||
               comp.props?.relay_type === '67' || comp.props?.relay_type === '21';
      }
      return protTypes.has(comp.type);
    };

    // Map SLD component IDs to TCC device objects
    const tccDevMap = new Map();
    for (const dev of this.devices) {
      tccDevMap.set(dev.id, dev);
    }

    // Build relay → CB trip mapping: if a relay has a trip_cb, the relay
    // effectively operates at the CB's location for coordination purposes.
    // Also include the CB's TCC entry under the relay when the relay trips it.
    const relayCbMap = new Map(); // relay TCC dev → CB TCC dev
    for (const dev of this.devices) {
      if ((dev.deviceType === 'relay' || dev.deviceType === 'distance_relay') && dev.trip_cb) {
        const cbDev = tccDevMap.get(dev.trip_cb);
        if (cbDev) relayCbMap.set(dev, cbDev);
      }
    }

    // For CBs that are tripped by relays, don't add them as independent devices
    // in path building (they operate as part of the relay scheme). Instead the
    // tripping relay is substituted at the CB's node — so the position never
    // silently vanishes even when the relay has no associated_ct on the path.
    const cbsTrippedByRelay = new Set();
    const cbRelayMap = new Map(); // CB comp id → relay TCC devices that trip it
    for (const [relayDev, cbDev] of relayCbMap) {
      cbsTrippedByRelay.add(cbDev.id);
      if (!cbRelayMap.has(cbDev.id)) cbRelayMap.set(cbDev.id, []);
      cbRelayMap.get(cbDev.id).push(relayDev);
    }

    // DFS from each source, collecting ordered protection devices along each
    // path. Path entries are { dev, xIdx } where xIdx is how many transformers
    // had been crossed when the device was added — so the transformers BETWEEN
    // a device and any later node are xfmrs.slice(entry.xIdx) [PROT-8].
    //
    // [PROT-9] Simple-path enumeration is exponential on meshed networks. Cap
    // BOTH the number of completed paths AND the number of node expansions
    // (same dual caps as components.js traceUpstreamProtection) — on a meshed
    // graph almost no branch terminates, so a path-count cap alone never fires
    // while the traversal blows up.
    const MAX_PATHS = 500;
    const MAX_EXPANSIONS = 20000;
    let expansions = 0;
    const allPaths = [];
    for (const srcId of sources) {
      if (allPaths.length >= MAX_PATHS || expansions >= MAX_EXPANSIONS) break;
      const stack = [{ node: srcId, visited: new Set([srcId]), protDevices: [], xfmrs: [] }];
      while (stack.length > 0) {
        if (allPaths.length >= MAX_PATHS || expansions >= MAX_EXPANSIONS) break;
        expansions++;
        const { node, visited, protDevices, xfmrs } = stack.pop();
        const neighbors = adj.get(node) || [];
        const comp = AppState.components.get(node);

        // If this is a protection device, add to current path.
        // A CB tripped by a relay acts as one device with that relay: the
        // relay's device (whose curve governs) is substituted at the CB's
        // position instead of the CB itself. Exactly one of (relay, CB)
        // appears here — the CB must never silently vanish from the path
        // (except a reverse-looking 67, which does not operate for forward
        // faults and takes its tripped CB out of the forward path with it
        // [PROT-19]).
        let currentPath = [...protDevices];
        const hasDev = (dev) => currentPath.some(e => e.dev === dev);
        const addDev = (dev) => {
          if (!this._isReverseDirectional(dev) && !hasDev(dev)) {
            currentPath.push({ dev, xIdx: xfmrs.length });
          }
        };
        if (isProtDevice(node) && tccDevMap.has(node)) {
          if (cbsTrippedByRelay.has(node)) {
            for (const relayDev of cbRelayMap.get(node) || []) addDev(relayDev);
          } else {
            addDev(tccDevMap.get(node));
          }
        }
        // If this is a CT, check if any relay uses it — add that relay's device here
        if (comp && comp.type === 'ct') {
          for (const dev of this.devices) {
            if (dev.associated_ct === node) addDev(dev);
          }
        }

        // Record the source-side device chain for each bus reached: only these
        // devices carry a fault at this bus (downstream devices do not)
        if (busMap && comp && comp.type === 'bus' && currentPath.length > 0) {
          if (!busMap.has(node)) busMap.set(node, []);
          const groups = busMap.get(node);
          const sig = currentPath.map(e => e.dev.id).join('>');
          if (!groups.some(g => g.sig === sig)) {
            groups.push({
              sig,
              devices: currentPath.map(e => e.dev),
              xfmrsAfter: currentPath.map(e => xfmrs.slice(e.xIdx)),
            });
          }
        }

        // If this is a load or dead-end with protection devices, record the path
        const isLoad = comp && (comp.type === 'static_load' || comp.type === 'motor_induction' ||
                                comp.type === 'motor_synchronous');
        const rawUnvisited = neighbors.filter(n => !visited.has(n));
        const unvisitedNeighbors = rawUnvisited.filter(n => !sourceSet.has(n));

        // A true dead end has no neighbours at all; a node whose only way on is
        // another source leads INTO that source and is not a load path
        if ((isLoad || rawUnvisited.length === 0) && currentPath.length >= 2) {
          allPaths.push(currentPath.map(e => e.dev));
          if (allPaths.length >= MAX_PATHS) break;
        }

        // Continue DFS (crossing a transformer appends it to the trail)
        const nextXfmrs = (comp && comp.type === 'transformer') ? [...xfmrs, comp] : xfmrs;
        for (const next of unvisitedNeighbors) {
          const newVisited = new Set(visited);
          newVisited.add(next);
          stack.push({ node: next, visited: newVisited, protDevices: currentPath, xfmrs: nextXfmrs });
        }
      }
    }

    return allPaths;
  },

  // ── Distance (21) Zone Grading ──
  //
  // Computes Z1/Z2/Z3 reach settings from actual line/transformer impedance
  // (primary ohms — no per-unit/MVA-base conversion needed for cables/OHLs,
  // whose r_per_km/x_per_km props already ARE ohms/km; a transformer uses
  // its own nameplate Z(ohm) = z% x kV^2 / MVA, NOT the IEC-60909-corrected
  // value fault.py's _transformer_impedance applies for fault-current
  // studies — a relay setting calc uses nameplate data). Standard textbook
  // margins (overridable per relay): Z1 = 85% of the protected line; Z2 =
  // line + 50% of the shortest downstream line (or a flat 120% margin when
  // there is no downstream line to grade against); Z3 = 120% of (line +
  // 100% of the longest downstream line). Infeed correction, when Fault
  // Analysis has been run, uses the REAL current split from a solved fault
  // at the remote bus (FaultResultBus.branches — the actual current through
  // the protected line vs. the bus's total fault current) rather than a
  // topological guess.

  /**
   * Plain wire adjacency (component id -> neighbour ids). Voltage-zone
   * tracking through a transformer is done by comparing the working voltage
   * to its HV/LV props (see _walkLineForward), not by wire port — so no
   * port info is needed here.
   */
  _buildDistanceAdjacency() {
    const adj = new Map();
    for (const w of Components.topologyWires()) {
      if (!adj.has(w.fromComponent)) adj.set(w.fromComponent, []);
      if (!adj.has(w.toComponent)) adj.set(w.toComponent, []);
      adj.get(w.fromComponent).push(w.toComponent);
      adj.get(w.toComponent).push(w.fromComponent);
    }
    return adj;
  },

  /**
   * Does a source (utility/generator) exist reachable from `startId` without
   * passing back through `blockId`? Mirrors fault.py's _leads_to_source —
   * used to tell which side of a relay's Trip CB is "upstream" (toward the
   * source) vs. the protected (forward) direction.
   */
  _leadsToSourceDist(startId, blockId, adj) {
    const visited = new Set([blockId, startId]);
    const stack = [startId];
    while (stack.length > 0) {
      const nid = stack.pop();
      const comp = AppState.components.get(nid);
      if (!comp) continue;
      if (comp.type === 'utility' || comp.type === 'generator') return true;
      if (Components.isOpenSwitching(comp)) continue;
      for (const nb of adj.get(nid) || []) {
        if (!visited.has(nb)) { visited.add(nb); stack.push(nb); }
      }
    }
    return false;
  },

  /** Primary-ohm (r, x) of one series element, referred to voltage vKv. */
  _seriesElementZOhm(comp, vKv) {
    if (comp.type === 'cable') {
      const len = parseFloat(comp.props?.length_km) || 0;
      const rpkm = parseFloat(comp.props?.r_per_km) || 0;
      const xpkm = parseFloat(comp.props?.x_per_km) || 0;
      const n = Math.max(1, parseInt(comp.props?.num_parallel) || 1);
      return { r: (rpkm * len) / n, x: (xpkm * len) / n };
    }
    if (comp.type === 'transformer' || comp.type === 'autotransformer') {
      const zPct = parseFloat(comp.props?.z_percent) || 8;
      const mva = parseFloat(comp.props?.rated_mva) || 10;
      const xr = parseFloat(comp.props?.x_r_ratio) || 10;
      if (!(vKv > 0) || !(mva > 0)) return { r: 0, x: 0 };
      const zOhm = (zPct / 100) * (vKv * vKv) / mva;
      const xOhm = zOhm * xr / Math.sqrt(1 + xr * xr);
      return { r: xr > 0 ? xOhm / xr : 0, x: xOhm };
    }
    return { r: 0, x: 0 };
  },

  /**
   * Walk from `fromId` (already "visited") via `firstHopId` through series/
   * transparent elements until a bus (or distribution_board) is reached,
   * accumulating impedance in ohms referred back to `vLocalKv` — a
   * transformer crossed along the way updates the working voltage zone, and
   * everything added AFTER it is referred back to vLocalKv via
   * (vLocalKv/vHere)^2, so a chain spanning a voltage change is correctly
   * referred to the relay's own CT/PT voltage base (distance protection
   * normally stays within one voltage level — this just avoids silently
   * producing wrong ohms on the rarer case it doesn't).
   *
   * Returns { busId, r, x, chain } (chain = every component id traversed,
   * in order) or null if the walk dead-ends (a load, an open device, or a
   * cycle) without reaching a bus.
   */
  _walkLineForward(fromId, firstHopId, adj, vLocalKv) {
    const visited = new Set([fromId]);
    let prev = fromId;
    let node = firstHopId;
    let vHere = vLocalKv;
    let r = 0, x = 0;
    const chain = [];
    for (let hops = 0; hops < 200; hops++) {
      if (visited.has(node)) return null; // cycle
      visited.add(node);
      const comp = AppState.components.get(node);
      if (!comp) return null;

      if (comp.type === 'bus' || comp.type === 'distribution_board') {
        return { busId: node, r, x, chain };
      }
      if (Components.isOpenSwitching(comp)) {
        return null; // open device blocks the path
      }
      chain.push(node);
      if (comp.type === 'cable') {
        const z = this._seriesElementZOhm(comp, vHere);
        const f = (vLocalKv > 0 && vHere > 0) ? (vLocalKv * vLocalKv) / (vHere * vHere) : 1;
        r += z.r * f; x += z.x * f;
      } else if (comp.type === 'transformer' || comp.type === 'autotransformer') {
        const hv = parseFloat(comp.props?.voltage_hv_kv) || 0;
        const lv = parseFloat(comp.props?.voltage_lv_kv) || 0;
        const enteringFromHvSide = Math.abs(vHere - lv) > Math.abs(vHere - hv);
        const vBefore = vHere;
        vHere = enteringFromHvSide ? lv : hv; // voltage on the far side, for the next segment
        const z = this._seriesElementZOhm(comp, vBefore); // nameplate Z referred to the near (entry) side
        const f = (vLocalKv > 0 && vBefore > 0) ? (vLocalKv * vLocalKv) / (vBefore * vBefore) : 1;
        r += z.r * f; x += z.x * f;
      }
      // transparent elements (ct, pt, closed cb/switch, fuse, bus_duct): no impedance

      const next = (adj.get(node) || []).find(n => !visited.has(n));
      if (!next) return null;
      prev = node;
      node = next;
    }
    return null;
  },

  /**
   * For a distance relay, find its protected line (own impedance + remote
   * bus) and the candidate next-line(s) beyond that bus (for Zone 2/3 reach
   * against the shortest/longest adjacent line).
   */
  _analyzeDistanceRelay(relayComp) {
    const cbId = relayComp.props?.trip_cb;
    if (!cbId || !AppState.components.has(cbId)) {
      return { error: 'No Trip CB configured — cannot determine the protected line.' };
    }
    const adj = this._buildDistanceAdjacency();
    const cbNeighbors = adj.get(cbId) || [];
    if (cbNeighbors.length < 2) {
      return { error: 'Trip CB is not connected on both sides.' };
    }
    let forwardNeighbor = null;
    for (const nb of cbNeighbors) {
      if (!this._leadsToSourceDist(nb, cbId, adj)) { forwardNeighbor = nb; break; }
    }
    if (!forwardNeighbor) {
      return { error: 'Could not determine the protected (forward) direction — both sides of the Trip CB lead back to a source.' };
    }

    const vLocalKv = this._distanceRelayVoltage(relayComp);
    const own = this._walkLineForward(cbId, forwardNeighbor, adj, vLocalKv);
    if (!own) {
      return { error: 'Protected line does not terminate at a bus (dead-end, or an open device blocks the path) — cannot compute a reach setting.' };
    }

    // Candidate next lines beyond the remote bus — every neighbour except
    // back the way we came.
    const cameFromId = own.chain.length > 0 ? own.chain[own.chain.length - 1] : cbId;
    const nextLines = [];
    for (const nb of adj.get(own.busId) || []) {
      if (nb === cameFromId) continue;
      const next = this._walkLineForward(own.busId, nb, adj, vLocalKv);
      if (next) nextLines.push(next);
    }

    return {
      vLocalKv, remoteBusId: own.busId, ownR: own.r, ownX: own.x,
      ownChain: own.chain, nextLines,
    };
  },

  /**
   * Real (not topologically-estimated) infeed factor at `remoteBusId`:
   * total 3-phase fault current there, divided by the current actually
   * flowing through the protected line for that same fault — read from an
   * already-solved fault-at-that-bus result (FaultResultBus.branches, the
   * per-element current-divider shares fault.py's engine already computes).
   * Returns null when no matching (fresh) fault result is available.
   */
  _infeedFactorFromFaultResults(remoteBusId, chainIds) {
    const fr = AppState.freshResult('faultResults');
    if (!fr || !fr.buses || !fr.buses[remoteBusId]) return null;
    const busResult = fr.buses[remoteBusId];
    const ik3Total = busResult.ik3;
    if (!(ik3Total > 0)) return null;
    const branches = busResult.branches || [];
    for (const elemId of chainIds) {
      const b = branches.find(br => br.element_id === elemId);
      if (b && b.ik_ka > 1e-6) {
        return { factor: ik3Total / b.ik_ka, ownLineKa: b.ik_ka, totalKa: ik3Total };
      }
    }
    return null;
  },

  /** Z1/Z2/Z3 computed reaches (topological + infeed-corrected where possible). */
  _computeDistanceZones(relayComp) {
    const analysis = this._analyzeDistanceRelay(relayComp);
    if (analysis.error) return analysis;

    const { vLocalKv, remoteBusId, ownR, ownX, ownChain, nextLines } = analysis;
    const ownZ = Math.hypot(ownR, ownX);

    const z1MarginPct = parseFloat(relayComp.props?.z1_margin_pct) || 85;
    const z2NextPct = parseFloat(relayComp.props?.z2_next_line_pct) || 50;
    const z3NextPct = parseFloat(relayComp.props?.z3_next_line_pct) || 100;
    const z3MarginPct = parseFloat(relayComp.props?.z3_margin_pct) || 120;

    let shortest = null, longest = null;
    for (const nl of nextLines) {
      const z = Math.hypot(nl.r, nl.x);
      if (shortest === null || z < shortest.z) shortest = { r: nl.r, x: nl.x, z, chain: nl.chain };
      if (longest === null || z > longest.z) longest = { r: nl.r, x: nl.x, z, chain: nl.chain };
    }

    const z1Computed = ownZ * (z1MarginPct / 100);
    const z2Computed = shortest ? ownZ + shortest.z * (z2NextPct / 100) : ownZ * 1.2;
    const z3Computed = longest
      ? (ownZ + longest.z * (z3NextPct / 100)) * (z3MarginPct / 100)
      : ownZ * 1.5;

    const chainIds = ownChain.filter(id => {
      const t = AppState.components.get(id)?.type;
      return t === 'cable' || t === 'transformer' || t === 'autotransformer';
    });
    const infeed = this._infeedFactorFromFaultResults(remoteBusId, chainIds);

    let z2Apparent = null, z3Apparent = null;
    if (infeed) {
      if (shortest) z2Apparent = ownZ + infeed.factor * shortest.z * (z2NextPct / 100);
      if (longest) z3Apparent = (ownZ + infeed.factor * longest.z * (z3NextPct / 100)) * (z3MarginPct / 100);
    }

    return {
      vLocalKv, remoteBusId, ownZ,
      shortestNextZ: shortest ? shortest.z : null,
      longestNextZ: longest ? longest.z : null,
      z1Computed, z2Computed, z3Computed,
      infeedFactor: infeed ? infeed.factor : null,
      z2Apparent, z3Apparent,
    };
  },

  /**
   * Public entry point (mirrors autoCoordinate()/detectMiscoordination()):
   * grade every distance (21) relay's CONFIGURED reach against the
   * computed ideal, flagging over/under-reach, and render the report with
   * a per-relay "Apply Computed Zones" action.
   */
  gradeDistanceZones() {
    this._showDrawerTab('dist');
    const relays = [];
    for (const [, comp] of AppState.components) {
      if (comp.type === 'relay' && comp.props?.relay_type === '21') relays.push(comp);
    }
    if (relays.length === 0) {
      this._renderDistanceGradingResults('No distance (21) relays found in the project.');
      return;
    }

    const staleFault = !AppState.freshResult('faultResults') ||
      (typeof AppState.isResultStale === 'function' && AppState.isResultStale('faultResults'));

    const rows = [];
    for (const relay of relays) {
      const result = this._computeDistanceZones(relay);
      if (result.error) {
        rows.push({ relay, error: result.error });
        continue;
      }
      const cfg = {
        z1: parseFloat(relay.props?.z1_reach_ohm) || 0,
        z2: parseFloat(relay.props?.z2_reach_ohm) || 0,
        z3: parseFloat(relay.props?.z3_reach_ohm) || 0,
      };
      const flags = [];
      if (cfg.z1 > result.ownZ) {
        flags.push(`Zone 1 (${cfg.z1.toFixed(2)}Ω) OVERREACHES the protected line (${result.ownZ.toFixed(2)}Ω) — may trip for a remote-bus/next-line fault, losing selectivity.`);
      } else if (cfg.z1 < result.ownZ * 0.6) {
        flags.push(`Zone 1 (${cfg.z1.toFixed(2)}Ω) is conservatively short (< 60% of the line, ${result.ownZ.toFixed(2)}Ω) — may leave a gap uncovered by an instantaneous zone.`);
      }
      if (result.shortestNextZ != null && cfg.z2 > result.ownZ + result.shortestNextZ) {
        flags.push(`Zone 2 (${cfg.z2.toFixed(2)}Ω) OVERREACHES past the end of the shortest downstream line (${(result.ownZ + result.shortestNextZ).toFixed(2)}Ω) — may compromise selectivity with that line's own Zone 1.`);
      }
      if (result.z2Apparent != null && cfg.z2 < result.z2Apparent) {
        flags.push(`Zone 2 (${cfg.z2.toFixed(2)}Ω) UNDERREACHES once infeed is accounted for — apparent impedance for a fault at the intended Zone-2 boundary is ${result.z2Apparent.toFixed(2)}Ω (infeed factor ${result.infeedFactor.toFixed(2)}×, from solved fault results).`);
      }
      if (result.z3Apparent != null && cfg.z3 < result.z3Apparent) {
        flags.push(`Zone 3 (${cfg.z3.toFixed(2)}Ω) UNDERREACHES once infeed is accounted for — apparent impedance ${result.z3Apparent.toFixed(2)}Ω (infeed factor ${result.infeedFactor.toFixed(2)}×).`);
      }
      rows.push({ relay, result, cfg, flags });
    }

    this._renderDistanceGradingResults(rows, staleFault);
  },

  _renderDistanceGradingResults(rows, staleFault) {
    const resultsDiv = document.getElementById('tcc-distance-results');
    if (!resultsDiv) return;
    if (this._wsMounted) {
      this._wsDistanceTable(resultsDiv, rows, staleFault);
      return;
    }
    if (typeof rows === 'string') {
      resultsDiv.innerHTML = `<div class="tcc-coord-info">${escHtml(rows)}</div>`;
      return;
    }

    let html = '';
    if (staleFault) {
      html += '<div class="tcc-coord-info">⚠ Fault results are missing or stale — infeed-corrected reach checks are skipped until Fault Analysis is (re-)run. Topological (no-infeed) reach is still shown below.</div>';
    }
    html += '<table class="tcc-coord-table"><thead><tr><th>Relay</th><th>Zone</th><th>Configured (Ω)</th><th>Computed (Ω)</th><th>Status</th></tr></thead><tbody>';
    for (const row of rows) {
      const name = escHtml(row.relay.props?.name || row.relay.id);
      if (row.error) {
        html += `<tr><td>${name}</td><td colspan="4" class="tcc-sev-warning">${escHtml(row.error)}</td></tr>`;
        continue;
      }
      const { relay, result, cfg, flags } = row;
      const zoneRow = (zoneName, cfgVal, compVal, hasFlag) => `<tr>
        <td>${name}</td><td>${zoneName}</td>
        <td>${cfgVal.toFixed(2)}</td><td>${compVal != null ? compVal.toFixed(2) : '—'}</td>
        <td class="${hasFlag ? 'tcc-sev-warning' : 'tcc-coord-pass'}">${hasFlag ? '⚠ Review' : '✓ OK'}</td>
      </tr>`;
      const flagsZone = (n) => flags.some(f => f.startsWith(`Zone ${n}`));
      html += zoneRow('Z1', cfg.z1, result.z1Computed, flagsZone(1));
      html += zoneRow('Z2', cfg.z2, result.z2Computed, flagsZone(2));
      html += zoneRow('Z3', cfg.z3, result.z3Computed, flagsZone(3));
      if (flags.length > 0) {
        html += `<tr><td colspan="5" class="tcc-sev-warning" style="white-space:pre-wrap">${flags.map(escHtml).join('\n')}</td></tr>`;
      }
      if (result.infeedFactor != null) {
        html += `<tr><td colspan="5" class="tcc-coord-info">Infeed factor at remote bus: ${result.infeedFactor.toFixed(2)}× (from solved fault results)</td></tr>`;
      }
      html += `<tr><td colspan="5"><button class="btn-small tcc-apply-distance-zones" data-relay-id="${relay.id}" data-z1="${escHtml(result.z1Computed)}" data-z2="${escHtml(result.z2Computed)}" data-z3="${escHtml(result.z3Computed)}">Apply Computed Zones to ${name}</button></td></tr>`;
    }
    html += '</tbody></table>';
    resultsDiv.innerHTML = html;

    this._bindApplyZones(resultsDiv);
  },

  _bindApplyZones(resultsDiv) {
    resultsDiv.querySelectorAll('.tcc-apply-distance-zones').forEach(btn => {
      btn.addEventListener('click', () => {
        const relayId = btn.dataset.relayId;
        const comp = AppState.components.get(relayId);
        if (!comp) return;
        comp.props.z1_reach_ohm = Math.round(parseFloat(btn.dataset.z1) * 100) / 100;
        comp.props.z2_reach_ohm = Math.round(parseFloat(btn.dataset.z2) * 100) / 100;
        comp.props.z3_reach_ohm = Math.round(parseFloat(btn.dataset.z3) * 100) / 100;
        this._loadDevicesFromNetwork();
        this.render();
        if (typeof UI !== 'undefined' && UI.toast) {
          UI.toast(`Applied computed Z1/Z2/Z3 to ${comp.props.name || relayId}.`, 'success');
        }
        this.gradeDistanceZones();
      });
    });
  },

  // ── Auto-Coordination Engine ──

  /**
   * Automatically set relay TDS / CB settings so that downstream devices
   * trip faster than upstream ones by at least the grading margin.
   *
   * Strategy:
   * 1. Build protection paths from sources to loads
   * 2. Start from the most downstream device and work upstream
   * 3. For each upstream device, ensure it trips slower than the device
   *    below it by at least the grading margin at the maximum fault current
   */
  autoCoordinate() {
    this._showDrawerTab('coord');
    if (this._autoPreview) { this._runCoordinationCheck(); return; } // already previewing — Keep or Revert first
    const before = this._captureAutoSettings();
    const busMap = new Map();
    const paths = this._buildProtectionPaths(busMap);
    if (paths.length === 0) {
      this._showCoordMessage('No source-to-load protection paths found. Ensure utility/generator components are connected to protection devices.');
      return;
    }

    // Test points: actual fault-study currents pinned to their faulted bus
    // voltage when available (so they can be referred across transformers);
    // otherwise a generic default range
    const testPoints = this._buildCoordinationTestPoints(); // same points as the live check, so 'coordinated' means the table agrees

    // [PROT-14] Pairs that could not be coordinated (setting range exhausted)
    // are reported instead of silently swallowed.
    const failures = [];
    const failKeys = new Set();
    const recordFailure = (up, down, reason) => {
      const key = `${up.id}|${down.id}`;
      if (failKeys.has(key)) return;
      failKeys.add(key);
      failures.push(`${up.name} vs ${down.name}: ${reason}`);
    };

    for (const path of paths) {
      // path is ordered upstream to downstream: [upstream, ..., downstream]
      // Process from downstream to upstream
      for (let i = path.length - 2; i >= 0; i--) {
        const upstream = path[i];
        const downstream = path[i + 1];

        // Mixed phase/earth pairs: grade (upstream=earth, downstream=phase) at
        // ik1; skip (upstream=phase, downstream=earth) (see _deviceElementClass)
        const upClass = this._deviceElementClass(upstream);
        const downClass = this._deviceElementClass(downstream);
        if (upClass === 'phase' && downClass === 'earth') continue;
        // Earth-class upstream elements grade at earth-fault (ik1) test points
        const earthPair = upClass === 'earth';
        // Fuse–fuse pairs coordinate by I²t / rating ratio, not by a time margin,
        // and a fuse has no adjustable setting — skip (consistent with the
        // coordination check and miscoordination detection).
        if (upstream.deviceType === 'fuse' && downstream.deviceType === 'fuse') continue;
        const requiredMargin = this._requiredMargin(upstream, downstream);
        // [PROT-7]/[PROT-8] Only test at buses whose faults flow through the pair
        const eligibility = this._pairTestBusEligibility(busMap, upstream, downstream);

        // Check grading at test currents
        for (const tp of testPoints) {
          if (tp.earth !== earthPair) continue;
          if (this._skipTestPointForPair(tp, eligibility, earthPair)) continue;
          // Referral + total-clearing for the downstream device (shared helper)
          const { tUp, tDown } = this._seriesPairTripTimes(upstream, downstream, tp);
          const iUp = this._referCurrent(tp.amps, tp.voltageKv, upstream);

          if (!isFinite(tDown) || tDown <= 0) continue;

          const requiredTime = tDown + requiredMargin;

          if (isFinite(tUp) && tUp >= requiredTime) continue; // Already coordinated

          // Need to slow down the upstream device
          if (upstream.deviceType === 'relay' && upstream.curveName) {
            // Adjust TDS so the trip time at the device-local current >= requiredTime
            const M = iUp / upstream.pickup;
            if (M <= 1) continue;
            // t = TDS * f(M) → TDS = t / f(M)
            const tAtTDS1 = idmtTripTime(upstream.curveName, M, 1.0, upstream.idmtMax);
            if (!isFinite(tAtTDS1) || tAtTDS1 <= 0) continue;
            const newTDS = Math.max(upstream.tds, requiredTime / tAtTDS1);
            if (newTDS > upstream.tds && newTDS <= 10) {
              const oldTDS = upstream.tds;
              upstream.tds = Math.round(newTDS * 20) / 20; // round to 0.05
              // Sync to SLD
              const comp = AppState.components.get(upstream.id);
              if (comp?.props) comp.props.time_dial = upstream.tds;
            } else if (newTDS > 10) {
              // [PROT-14] Needed TDS exceeds the dial range \u2014 report, don't swallow
              recordFailure(upstream, downstream,
                `needs TDS ${newTDS.toFixed(2)} > 10 (max) to grade over ${downstream.name}`);
            }
          } else if (upstream.deviceType === 'cb') {
            // For CBs: adjust long-time delay class upward.
            // [PROT-14] Remember the original class and restore it if no
            // candidate achieves the margin \u2014 the loop must not leave the
            // device silently mutated to the last candidate.
            const p = upstream.cbParams;
            const currentClass = p.long_time_delay || 10;
            const classes = [5, 10, 20, 30];
            let coordinated = false;
            // Find the smallest class that gives enough margin
            for (const cls of classes) {
              if (cls <= currentClass) continue;
              p.long_time_delay = cls;
              const newT = this._deviceTripTime(upstream, iUp);
              if (isFinite(newT) && newT >= requiredTime) {
                coordinated = true;
                const props = this._devProps(upstream);
                if (props) props.long_time_delay = cls;
                break;
              }
            }
            if (!coordinated) {
              p.long_time_delay = currentClass; // restore original setting
              recordFailure(upstream, downstream,
                `no LT delay class (max 30) achieves ${(requiredMargin * 1000).toFixed(0)}ms margin over ${downstream.name}`);
            }
          }
        }
      }
    }

    // Report results (including pairs that could not be coordinated [PROT-14]).
    // Changes stay applied as a PREVIEW (previous curves dashed on the chart)
    // until the user keeps or reverts them.
    // Net change per device (the loop above may step a setting several times)
    const netChanges = [];
    for (const [dev, old] of before) {
      if (dev.deviceType === 'relay' && dev.tds !== old.tds) {
        netChanges.push(`${dev.name}: TDS ${old.tds.toFixed(2)} \u2192 ${dev.tds.toFixed(2)}`);
      } else if (dev.deviceType === 'cb' && dev.cbParams.long_time_delay !== old.ltd) {
        netChanges.push(`${dev.name}: LT delay class ${old.ltd} \u2192 ${dev.cbParams.long_time_delay}`);
      }
    }
    if (netChanges.length === 0 && failures.length === 0) {
      this._autoNote = { msg: 'All protection paths are already coordinated. No adjustments needed.', ok: true };
    } else if (netChanges.length > 0) {
      this._autoPreview = { before, changes: netChanges, failures };
    } else {
      this._autoNote = {
        msg: 'Auto-coordination made no setting adjustments.\nCould not coordinate ' + failures.length + ' pair(s):\n' +
          failures.map(f => `  \u2717 ${f}`).join('\n'),
        ok: false,
      };
    }

    this._renderDeviceList();
    this._renderSelectedDeviceSettings();
    this.render();
    this._runCoordinationCheck();
  },

  // ── Sequence-of-Operation Verification ──

  /**
   * Given a fault location (bus), trace and verify the expected sequence of
   * relay trips and reclosures in order (primary, backup, final).
   * Flags any device that operates out of sequence or fails to operate.
   *
   * More deterministic than miscoordination detection — it answers:
   * "did the right things trip in the right order?"
   */
  verifySequenceOfOperation() {
    this._showDrawerTab('seq');
    const { buses, paths, error } = this.computeSequenceOfOperation();
    this._showSequenceResults(buses, paths, error);
  },

  /**
   * Pure compute for the sequence-of-operation study (no DOM). Returns
   * { buses, paths, error }. opts:
   *   faultType   '3ph' (balanced, ik3) | 'slg' (earth, ik1)   [default '3ph']
   *   breakerTimeS  mechanical breaker clearing time added to each CB operation
   *   busFilter   Set of bus ids to include, or null for every faulted bus
   * Callers must have loaded the TCC device list first — the TCC modal does on
   * open; standalone launchers (SOO) call _loadDevicesFromNetwork() themselves.
   */
  computeSequenceOfOperation(opts = {}) {
    const faultType = opts.faultType === 'slg' ? 'slg' : '3ph';
    const breakerTimeS = Math.max(0, Number(opts.breakerTimeS) || 0);
    const busFilter = opts.busFilter instanceof Set ? opts.busFilter : null;

    // Build protection paths and, in the same traversal, the map of each bus to
    // the protection devices on its SOURCE side (only those carry a bus fault)
    const busUpstreamMap = new Map();
    const paths = this._buildProtectionPaths(busUpstreamMap);
    if (paths.length === 0 && busUpstreamMap.size === 0) {
      return { buses: [], paths, error: 'No source-to-load protection paths found. Connect utility/generator to protection devices.' };
    }

    // Require fault results to know actual fault currents at each bus
    const fr = AppState.freshResult('faultResults');
    if (!fr || !fr.buses || Object.keys(fr.buses).length === 0) {
      return { buses: [], paths, error: 'Run Fault Analysis first to provide fault currents at each bus.' };
    }

    // For each bus with fault results, the candidate devices are the SOURCE-side
    // devices along each path through the bus, ranked by electrical proximity
    // (closest upstream = primary, next = backup). Devices downstream of the
    // fault carry no fault current and are excluded entirely.
    const busDeviceMap = this._mapBusesToProtectionDevices(busUpstreamMap);

    const allBusResults = [];

    for (const [busId, busResult] of Object.entries(fr.buses)) {
      if (busFilter && !busFilter.has(busId)) continue;
      // 3φ fault ⇒ balanced ik3; SLG ⇒ ik1 (phase line current and earth residual)
      const faultCurrentA = (faultType === 'slg' ? (busResult.ik1 || 0) : (busResult.ik3 || 0)) * 1000;
      if (faultCurrentA <= 0) continue;

      const busName = busResult.bus_name || busId;
      const busComp = AppState.components.get(busId);
      const busVkv = busResult.voltage_kv || busComp?.props?.voltage_kv || null;
      const devicesOnPaths = busDeviceMap.get(busId);
      if (!devicesOnPaths || devicesOnPaths.length === 0) continue;

      // Per-device through-current from the fault study's branch contributions
      // (keyed by component id, already at each element's own voltage). More
      // accurate than referring the bus fault by voltage ratio — an upstream
      // source only carries its share of the fault. Branch currents are for the
      // fault type the study was run at, so use them only when their magnitude
      // matches the requested type (else fall back to the referred bus current).
      const branchA = new Map();
      for (const br of (Array.isArray(busResult.branches) ? busResult.branches : [])) {
        const a = (br.ik_ka || 0) * 1000;
        if (a > 0 && br.element_id) branchA.set(br.element_id, Math.max(a, branchA.get(br.element_id) || 0));
      }
      let useBranch = false;
      if (branchA.size) {
        const maxBr = Math.max(...branchA.values());
        const otherKA = (faultType === '3ph' ? (busResult.ik1 || 0) : (busResult.ik3 || 0)) * 1000;
        useBranch = Math.abs(maxBr - faultCurrentA) <= Math.abs(maxBr - otherKA);
      }

      // Compute trip time for each device at this fault current
      const deviceOps = [];
      const seenDev = new Set();  // a device on several source paths appears once
      for (const entry of devicesOnPaths) {
        const dev = entry.device;
        if (dev.id != null) {
          if (seenDev.has(dev.id)) continue;
          seenDev.add(dev.id);
        }
        const isEarth = this._deviceElementClass(dev) === 'earth';
        // On a 3-phase fault, earth (50N/51N) elements see no balanced current.
        // On an SLG fault, phase elements see the line current and earth elements
        // see the residual — both at ik1 — so keep every device.
        if (faultType === '3ph' && isEarth) continue;
        // Prefer the device's actual through-current (branch), else refer the
        // bus fault current to the device's own voltage level.
        let currentA = null;
        if (useBranch) {
          const key = (dev.deviceType === 'relay' || dev.deviceType === 'distance_relay')
            ? (dev.trip_cb || dev.associated_ct) : dev.id;
          if (key && branchA.has(key)) currentA = branchA.get(key);
        }
        if (currentA == null) currentA = this._referCurrent(faultCurrentA, busVkv, dev);
        const tripTime = this._deviceTripTime(dev, currentA);
        const operates = isFinite(tripTime) && tripTime > 0;
        // A CB (or a relay / distance relay that trips one) adds its breaker's
        // mechanical clearing time; a fuse self-interrupts (melt time = clear).
        const opensBreaker = dev.deviceType === 'cb'
          || dev.deviceType === 'distance_relay'
          || (dev.deviceType === 'relay' && !!dev.trip_cb);
        const breakerTime = operates && opensBreaker ? breakerTimeS : 0;
        deviceOps.push({
          device: dev,
          name: dev.name,
          deviceType: dev.deviceType,
          currentA,
          tripTime: tripTime,
          breakerTime,
          clearTime: operates ? tripTime + breakerTime : Infinity,
          pathIndex: entry.pathIndex,
          positionInPath: entry.position,  // 0 = closest to source (upstream)
          pathLength: entry.pathLength,
          operates,
        });
      }
      if (deviceOps.length === 0) continue;

      // Sort by expected sequence: primary (closest to fault / downstream) first
      // In a protection path [upstream, ..., downstream], higher position = closer to load
      // For a fault at a bus, the closest downstream device should trip first
      deviceOps.sort((a, b) => {
        // First by whether they operate at all (operating devices first)
        if (a.operates !== b.operates) return a.operates ? -1 : 1;
        // Then by trip time
        if (a.operates && b.operates) return a.tripTime - b.tripTime;
        return 0;
      });

      // Assign roles: primary (fastest), backup, final
      const operatingDevices = deviceOps.filter(d => d.operates);
      const failedDevices = deviceOps.filter(d => !d.operates);

      for (let i = 0; i < operatingDevices.length; i++) {
        if (i === 0) operatingDevices[i].role = 'primary';
        else if (i === operatingDevices.length - 1 && i > 0) operatingDevices[i].role = 'final';
        else operatingDevices[i].role = 'backup';
      }
      for (const d of failedDevices) {
        d.role = 'failed';
      }

      // Stepped timeline: the fault is cleared by the earliest-clearing operating
      // device; any device still timing at that instant then resets (never trips).
      let clearedAtS = Infinity, clearedBy = null;
      for (const d of operatingDevices) {
        if (d.clearTime < clearedAtS) { clearedAtS = d.clearTime; clearedBy = d.name; }
      }
      for (const d of deviceOps) {
        d.resets = d.operates && clearedBy != null && d.name !== clearedBy && d.tripTime >= clearedAtS;
      }

      // Only devices that operate BEFORE the fault clears participate in the actual
      // sequence — pass/fail is judged on those. Devices that reset (would trip only
      // after the fault is already cleared) are non-participating backups: their
      // grading is reported as informational (backupNotes), never as a failure.
      const acting = operatingDevices.filter(d => !d.resets);
      const resetBackups = operatingDevices.filter(d => d.resets);

      // Series-pair grading within a device set (grouped by path). Emits
      // out-of-sequence / simultaneous / margin entries into `sink`; `backup`
      // downgrades them to informational notes about reset backups.
      const checkPairs = (devs, sink, backup) => {
        const groups = new Map();
        for (const d of devs) {
          if (!groups.has(d.pathIndex)) groups.set(d.pathIndex, []);
          groups.get(d.pathIndex).push(d);
        }
        for (const [, g] of groups) {
          g.sort((a, b) => a.positionInPath - b.positionInPath);
          for (let i = 0; i < g.length - 1; i++) {
            const up = g[i], down = g[i + 1];
            if (down.tripTime > up.tripTime) {
              sink.push({ type: 'out_of_sequence', severity: backup ? 'info' : 'critical',
                message: `${up.name} trips at ${this._fmtTime(up.tripTime)} before downstream ${down.name} at ${this._fmtTime(down.tripTime)}${backup ? ' (both reset — informational)' : ''}`,
                primaryDevice: up.name, otherDevice: down.name, primaryTime: up.tripTime, otherTime: down.tripTime });
            } else if (Math.abs(down.tripTime - up.tripTime) < 0.01) {
              sink.push({ type: 'simultaneous', severity: backup ? 'info' : 'warning',
                message: `${up.name} and ${down.name} trip nearly simultaneously${backup ? ' (both reset — informational)' : ' — race condition risk'}`,
                primaryDevice: up.name, otherDevice: down.name, primaryTime: up.tripTime, otherTime: down.tripTime });
            }
            const margin = up.tripTime - down.tripTime;
            if (margin > 0 && margin < this.gradingMargin) {
              sink.push({ type: 'insufficient_margin', severity: backup ? 'info' : 'marginal',
                message: `Margin between ${down.name} and backup ${up.name}: ${(margin * 1000).toFixed(0)}ms < ${(this.gradingMargin * 1000).toFixed(0)}ms required`,
                primaryDevice: down.name, otherDevice: up.name, primaryTime: down.tripTime, otherTime: up.tripTime });
            }
          }
        }
      };

      const violations = [];
      const backupNotes = [];

      // 1. Selectivity — the device that clears the fault should be the most
      //    downstream (closest to the fault) of every device that saw it. If a
      //    more-downstream device existed but a further-upstream one cleared, that
      //    is a loss of selectivity.
      if (clearedBy != null) {
        const clearer = operatingDevices.find(d => d.name === clearedBy);
        if (clearer) {
          for (const other of operatingDevices) {
            if (other.name !== clearer.name && other.pathIndex === clearer.pathIndex
                && other.positionInPath > clearer.positionInPath) {
              violations.push({ type: 'out_of_sequence', severity: 'critical',
                message: `${clearer.name} clears the fault before ${other.name}, which is closer to the fault — loss of selectivity`,
                primaryDevice: clearer.name, otherDevice: other.name,
                primaryTime: clearer.tripTime, otherTime: other.tripTime });
            }
          }
        }
      }

      // 2. Ordering / race among the devices that actually act before clearing.
      checkPairs(acting, violations, false);
      // Backup grading among devices that reset — informational only.
      checkPairs(resetBackups, backupNotes, true);

      // 3. Fault not cleared at all — every candidate device fails to operate.
      if (clearedBy == null) {
        for (const d of failedDevices) {
          violations.push({ type: 'failed_to_operate', severity: 'critical',
            message: `${d.name} does not operate at ${faultCurrentA >= 1000 ? (faultCurrentA / 1000).toFixed(1) + 'kA' : Math.round(faultCurrentA) + 'A'} — fault would not be cleared`,
            primaryDevice: d.name, otherDevice: null, primaryTime: Infinity, otherTime: null });
        }
        if (!failedDevices.length) {
          violations.push({ type: 'not_cleared', severity: 'critical',
            message: 'No protective device operates for this fault — it would not be cleared.',
            primaryDevice: null, otherDevice: null, primaryTime: null, otherTime: null });
        }
      }

      allBusResults.push({
        busId,
        busName,
        faultType,
        voltageKv: busVkv,
        faultCurrentA,
        sequence: [...operatingDevices, ...failedDevices],
        clearedAtS: isFinite(clearedAtS) ? clearedAtS : null,
        clearedBy,
        violations,
        backupNotes,
        passed: violations.length === 0,
      });
    }

    return { buses: allBusResults, paths, error: null };
  },

  /**
   * Map each bus to the protection devices that actually see a fault at that
   * bus: ONLY the devices on the SOURCE side of the bus (the upstream chains
   * recorded by _buildProtectionPaths). Devices downstream of the bus carry no
   * fault current and are excluded entirely. Within each chain, position 0 is
   * the device closest to the source and the last position is the closest
   * upstream device (the expected primary).
   */
  _mapBusesToProtectionDevices(busUpstreamMap) {
    const busDevMap = new Map(); // busId -> [{device, pathIndex, position, pathLength}]
    let chainIndex = 0;

    for (const [busId, groups] of busUpstreamMap) {
      const entries = [];
      for (const g of groups) {
        const ci = chainIndex++;
        for (let pos = 0; pos < g.devices.length; pos++) {
          entries.push({
            device: g.devices[pos],
            pathIndex: ci,
            position: pos,
            pathLength: g.devices.length,
          });
        }
      }
      if (entries.length > 0) busDevMap.set(busId, entries);
    }

    return busDevMap;
  },

  _fmtTime(t) {
    if (!isFinite(t) || t <= 0) return 'N/A';
    if (t >= 1) return t.toFixed(2) + 's';
    return (t * 1000).toFixed(0) + 'ms';
  },

  _showSequenceResults(busResults, paths, errorMessage) {
    const resultsDiv = document.getElementById('tcc-seq-results');
    if (!resultsDiv) return;
    if (this._wsMounted) { this._wsSequenceTable(resultsDiv, busResults, errorMessage); return; }

    if (errorMessage) {
      resultsDiv.innerHTML = `<div class="tcc-coord-info">${errorMessage}</div>`;
      return;
    }

    if (!busResults || busResults.length === 0) {
      resultsDiv.innerHTML = '<div class="tcc-coord-info">No buses with fault results found on protection paths.</div>';
      return;
    }

    const totalViolations = busResults.reduce((s, b) => s + b.violations.length, 0);
    const passedBuses = busResults.filter(b => b.passed).length;

    let html = '';
    if (totalViolations === 0) {
      html = `<div class="tcc-coord-pass">All ${passedBuses} bus(es) verified — devices trip in correct primary → backup → final sequence.</div>`;
    } else {
      html = `<div class="tcc-seq-summary">Verified ${busResults.length} bus(es): <span class="tcc-seq-pass">${passedBuses} passed</span>, <span class="tcc-seq-fail">${busResults.length - passedBuses} failed</span> (${totalViolations} issue(s))</div>`;
    }

    const sevIcon = { critical: '\u26D4', warning: '\u26A0', marginal: '\u25B3' };
    const roleIcon = { primary: '\u2460', backup: '\u2461', final: '\u2462', failed: '\u2718' };
    const roleClass = { primary: 'tcc-role-primary', backup: 'tcc-role-backup', final: 'tcc-role-final', failed: 'tcc-role-failed' };

    for (const bus of busResults) {
      const faultStr = bus.faultCurrentA >= 1000
        ? (bus.faultCurrentA / 1000).toFixed(1) + ' kA'
        : bus.faultCurrentA + ' A';
      const statusCls = bus.passed ? 'tcc-bus-pass' : 'tcc-bus-fail';
      const statusIcon = bus.passed ? '\u2705' : '\u274C';

      html += `<div class="tcc-seq-bus ${statusCls}">`;
      html += `<div class="tcc-seq-bus-header">${statusIcon} <strong>${escHtml(bus.busName)}</strong> — Fault: ${faultStr}</div>`;

      // Show operation sequence
      html += '<div class="tcc-seq-timeline">';
      for (const op of bus.sequence) {
        const icon = roleIcon[op.role] || '';
        const cls = roleClass[op.role] || '';
        const timeStr = op.operates ? this._fmtTime(op.tripTime) : 'NO TRIP';
        html += `<span class="tcc-seq-device ${escHtml(cls)}" title="${escHtml(op.deviceType)}">${icon} ${escHtml(op.name)}: ${timeStr}</span>`;
        if (op !== bus.sequence[bus.sequence.length - 1]) {
          html += '<span class="tcc-seq-arrow">\u2192</span>';
        }
      }
      html += '</div>';

      // Show violations
      if (bus.violations.length > 0) {
        html += '<div class="tcc-seq-violations">';
        for (const v of bus.violations) {
          const icon = sevIcon[v.severity] || '';
          html += `<div class="tcc-seq-violation tcc-sev-${escHtml(v.severity)}">${icon} ${escHtml(v.message)}</div>`;
        }
        html += '</div>';
      }
      html += '</div>';
    }

    resultsDiv.innerHTML = html;
  },

  // ── Miscoordination Detection ──

  /**
   * Detect protection devices that won't trip in the correct sequence
   * for faults at each bus. Uses network topology to determine which device
   * should trip first (closest downstream device) and flags violations.
   */
  detectMiscoordination() {
    this._showDrawerTab('coord');
    const busMap = new Map();
    const paths = this._buildProtectionPaths(busMap);
    if (paths.length === 0) {
      this._showMiscoordResults('No source-to-load protection paths found.');
      return;
    }

    // Test points from fault results (pinned to the faulted bus voltage) or defaults
    const testPoints = this._buildCoordinationTestPoints();

    const violations = [];

    for (const path of paths) {
      // For each adjacent pair in the path (upstream first, downstream second)
      for (let i = 0; i < path.length - 1; i++) {
        const upstream = path[i];
        const downstream = path[i + 1];

        // Mixed phase/earth pairs: grade (upstream=earth, downstream=phase) at
        // ik1; skip (upstream=phase, downstream=earth) (see _deviceElementClass)
        const upClass = this._deviceElementClass(upstream);
        const downClass = this._deviceElementClass(downstream);
        if (upClass === 'phase' && downClass === 'earth') continue;
        // Earth-class upstream elements grade at earth-fault (ik1) test points
        const earthPair = upClass === 'earth';

        // Fuse–fuse pairs: I²t / rating-ratio rule instead of a time margin
        // [PROT-17]: <1.6:1 fails the IEC 60269 gG discrimination minimum;
        // 1.6-2:1 meets the minimum but is below the recommended 2:1.
        if (upstream.deviceType === 'fuse' && downstream.deviceType === 'fuse') {
          const sel = this._fuseFuseSelectivity(downstream, upstream);
          if (sel.status !== 'pass') {
            violations.push({
              upstream: upstream.name,
              downstream: downstream.name,
              current: null,
              tUpstream: null,
              tDownstream: null,
              severity: sel.status === 'critical' ? 'critical' : 'warning',
              issue: sel.status === 'critical'
                ? `Fuse ratio ${upstream.fuseRating}A : ${downstream.fuseRating}A below the IEC 60269 1.6:1 gG minimum — downstream total-clearing I²t may overlap upstream pre-arcing I²t`
                : `Fuse ratio ${upstream.fuseRating}A : ${downstream.fuseRating}A meets the IEC 60269 1.6:1 minimum but is below the recommended 2:1 — verify I²t discrimination against manufacturer data`,
            });
          }
          continue;
        }

        const required = this._requiredMargin(upstream, downstream);
        // [PROT-7]/[PROT-8] Only test at buses whose faults flow through the pair
        const eligibility = this._pairTestBusEligibility(busMap, upstream, downstream);

        for (const tp of testPoints) {
          if (tp.earth !== earthPair) continue;
          if (this._skipTestPointForPair(tp, eligibility, earthPair)) continue;
          // Referral + total-clearing for the downstream device (shared helper)
          const { tUp, tDown } = this._seriesPairTripTimes(upstream, downstream, tp);

          if (!isFinite(tDown) || tDown <= 0) continue;
          if (!isFinite(tUp) || tUp <= 0) continue;
          // Only grade where at least one device operates inside 10 s — pairs
          // that both trip in the far slow region are not a real coordination
          // concern (consistent with _runCoordinationCheck).
          if (Math.min(tUp, tDown) >= 10) continue;

          // Violation: upstream trips before or same time as downstream
          if (tUp <= tDown) {
            violations.push({
              upstream: upstream.name,
              downstream: downstream.name,
              current: tp.amps,
              tUpstream: tUp,
              tDownstream: tDown,
              severity: tUp < tDown * 0.9 ? 'critical' : 'warning',
              issue: tUp < tDown
                ? `${upstream.name} trips BEFORE ${downstream.name} — upstream will unnecessarily disconnect`
                : `${upstream.name} trips at SAME TIME as ${downstream.name} — race condition`,
            });
          } else if (tUp - tDown < required) {
            violations.push({
              upstream: upstream.name,
              downstream: downstream.name,
              current: tp.amps,
              tUpstream: tUp,
              tDownstream: tDown,
              severity: 'marginal',
              issue: `Insufficient margin: ${((tUp - tDown) * 1000).toFixed(0)}ms < ${(required * 1000).toFixed(0)}ms required`,
            });
          }
        }
      }
    }

    // Deduplicate: keep worst violation per device pair
    const pairMap = new Map();
    for (const v of violations) {
      const key = `${v.upstream}|${v.downstream}`;
      const existing = pairMap.get(key);
      if (!existing || (v.severity === 'critical' && existing.severity !== 'critical') ||
          (v.severity === existing.severity && v.tUpstream < existing.tUpstream)) {
        pairMap.set(key, v);
      }
    }

    this._showMiscoordResults(null, [...pairMap.values()]);
  },

  _showCoordMessage(msg, type) {
    const resultsDiv = document.getElementById('tcc-coord-results');
    if (!resultsDiv) return;
    const cls = type === 'success' ? 'tcc-coord-pass' : 'tcc-coord-info';
    resultsDiv.innerHTML = `<div class="${escHtml(cls)}" style="white-space:pre-wrap">${escHtml(msg)}</div>`;
  },

  _showMiscoordResults(message, violations) {
    const resultsDiv = document.getElementById('tcc-coord-results');
    if (!resultsDiv) return;
    if (this._wsMounted) { this._wsMiscoordTable(resultsDiv, message, violations); return; }

    if (message) {
      resultsDiv.innerHTML = `<div class="tcc-coord-info">${message}</div>`;
      return;
    }

    if (!violations || violations.length === 0) {
      resultsDiv.innerHTML = '<div class="tcc-coord-pass">No miscoordination detected. All devices trip in correct upstream-to-downstream sequence.</div>';
      return;
    }

    const sevIcon = { critical: '\u26D4', warning: '\u26A0', marginal: '\u25B3' };
    const sevClass = { critical: 'tcc-sev-critical', warning: 'tcc-sev-warning', marginal: 'tcc-sev-marginal' };

    let html = `<div class="tcc-coord-title">Miscoordination: ${violations.length} issue(s) detected</div>`;
    html += '<table class="tcc-coord-table"><thead><tr><th>Sev.</th><th>Issue</th><th>At</th><th>Times</th></tr></thead><tbody>';
    for (const v of violations) {
      const fmtT = (t) => t >= 1 ? t.toFixed(2) + 's' : (t * 1000).toFixed(0) + 'ms';
      html += `<tr>
        <td class="${escHtml(sevClass[v.severity] || '')}">${sevIcon[v.severity] || ''}</td>
        <td>${escHtml(v.issue)}</td>
        <td>${v.current != null ? (v.current >= 1000 ? (v.current / 1000).toFixed(1) + 'kA' : Math.round(v.current) + 'A') : '\u2014'}</td>
        <td>${v.tUpstream != null ? `\u2191${fmtT(v.tUpstream)} \u2193${fmtT(v.tDownstream)}` : '\u2014'}</td>
      </tr>`;
    }
    html += '</tbody></table>';
    resultsDiv.innerHTML = html;
  },

  // ── Tab & Voltage Reference UI ──

  _renderTabs() {
    const container = document.getElementById('tcc-tab-bar');
    if (!container) return;
    if (this.tabs.length <= 1) {
      container.style.display = 'none';
      return;
    }
    container.style.display = '';
    // Voltage tabs come from the data; arrangements you want to keep are saved as views
    container.innerHTML = this.tabs.map(tab =>
      `<button class="tcc-view-tab ${tab.id === this.activeTabId ? 'active' : ''}" data-tab-id="${tab.id}">${escHtml(tab.name)}</button>`
    ).join('');
    container.querySelectorAll('.tcc-view-tab').forEach(btn => {
      btn.addEventListener('click', (e) => {
        this.activeTabId = e.currentTarget.dataset.tabId;
        this._renderTabs();
        this._renderDeviceList();
        this.fitView();
        this._runCoordinationCheck();
        this._renderMiniSLD();
      });
    });
  },

  _renderVoltageSelector() {
    const container = document.getElementById('tcc-voltage-ref');
    if (!container) return;
    if (!this._voltageOptions || this._voltageOptions.length === 0) {
      container.style.display = 'none';
      return;
    }
    container.style.display = '';
    const m = this._refMode;
    const options = [`<option value="auto"${m === 'auto' ? ' selected' : ''}>Auto (highest kV)</option>`];
    for (const v of this._voltageOptions) {
      const sel = m === v ? ' selected' : '';
      options.push(`<option value="${v}"${sel}>${v} kV</option>`);
    }
    options.push(`<option value="none"${m === 'none' ? ' selected' : ''}>No scaling (device amps)</option>`);
    container.innerHTML = `<label for="tcc-voltage-select" title="Plot reference kV: every current is referred to this voltage">Plot ref. kV</label>
      <select id="tcc-voltage-select">${options.join('')}</select>`;
    document.getElementById('tcc-voltage-select').addEventListener('change', (e) => {
      const v = e.target.value;
      this._refMode = v === 'auto' || v === 'none' ? v : parseFloat(v);
      this._runCoordinationCheck();
      if (this._zoomedSinceFit) this.render(); else this.fitView();
    });
  },

  _renderCompareSelector() {
    const sel = document.getElementById('tcc-compare-tab');
    if (!sel) return;
    sel.innerHTML = this.tabs.map(t =>
      `<option value="${t.id}" ${t.id === this.compareTabId ? 'selected' : ''}>${escHtml(t.name)}</option>`
    ).join('');
  },

  // ── Export: PNG, PDF, CSV (per-tab) ──

  exportPNG() {
    if (!this.canvas) return;
    const tabName = (this.tabs.find(t => t.id === this.activeTabId) || {}).name || 'all';
    const a = document.createElement('a');
    a.href = this.renderSheetDataURL();
    a.download = `${AppState.projectName || 'tcc'}_${tabName.replace(/\s+/g, '_')}.png`;
    a.click();
  },

  exportPDF() {
    if (!this.canvas) return;
    const tabName = (this.tabs.find(t => t.id === this.activeTabId) || {}).name || 'all';
    // The chart drawn as a sheet (header + title block) in a printable window
    const dataUrl = this.renderSheetDataURL();
    const win = window.open('', '_blank');
    if (!win) return;
    win.document.write(`<!DOCTYPE html><html><head><title>TCC - ${escHtml(tabName)}</title>
      <style>@page { size: A3 portrait; margin: 8mm; } @media print { body { margin: 0; } img { width: 100%; max-height: 100vh; object-fit: contain; } }</style>
      </head><body><img src="${dataUrl}"></body></html>`);
    win.document.close();
    this._printWhenReady(win, true);
  },

  exportCSV() {
    const tabDevices = this._getVisibleDevicesForTab().filter(d => d.visible);
    if (tabDevices.length === 0) return;

    // Sample currents across the range
    const currents = [];
    for (let decade = Math.floor(Math.log10(this.currentMin)); decade <= Math.ceil(Math.log10(this.currentMax)); decade++) {
      for (const mult of [1, 1.5, 2, 3, 5, 7]) {
        const val = mult * Math.pow(10, decade);
        if (val >= this.currentMin && val <= this.currentMax) currents.push(val);
      }
    }

    // Header
    const header = ['Current (A)', ...tabDevices.map(d => `${d.name} Time (s)`)];
    const rows = [header.join(',')];

    for (const I of currents) {
      const row = [I.toFixed(1)];
      for (const dev of tabDevices) {
        const t = this._deviceTripTime(dev, I);
        row.push(isFinite(t) && t > 0 ? t.toFixed(4) : '');
      }
      rows.push(row.join(','));
    }

    const blob = new Blob([rows.join('\n')], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const tabName = (this.tabs.find(t => t.id === this.activeTabId) || {}).name || 'all';
    a.href = url;
    a.download = `${AppState.projectName || 'tcc'}_${tabName.replace(/\s+/g, '_')}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  },

  // ══════════════════════════════════════════════════════════════════════════
  // ── Mini SLD Panel — vertical protection-path diagram alongside TCC ──
  // ══════════════════════════════════════════════════════════════════════════

  _miniSLDCollapsed: false,
  _miniSLDEndpointDeviceIdx: -1,  // TCC device index chosen as furthest downstream grading point

  _initMiniSLD() {
    const toggle = document.getElementById('btn-tcc-mini-sld-toggle');
    if (toggle) {
      toggle.addEventListener('click', () => {
        this._miniSLDCollapsed = !this._miniSLDCollapsed;
        const panel = document.getElementById('tcc-mini-sld');
        if (panel) panel.classList.toggle('collapsed', this._miniSLDCollapsed);
        toggle.textContent = this._miniSLDCollapsed ? '\u203A' : '\u2039';
        localStorage.setItem('protectionpro-tcc-mini-sld-collapsed', this._miniSLDCollapsed ? '1' : '0');
        // Re-render TCC chart since chart area size changed
        requestAnimationFrame(() => this.render());
      });
      // Restore collapsed state
      if (localStorage.getItem('protectionpro-tcc-mini-sld-collapsed') === '1') {
        this._miniSLDCollapsed = true;
        const panel = document.getElementById('tcc-mini-sld');
        if (panel) panel.classList.add('collapsed');
        toggle.textContent = '\u203A';
      }
    }
  },

  /**
   * Build the full path of components (not just protection devices) from source
   * to load, for rendering in the mini-SLD. Returns an array of nodes:
   * [{ compId, comp, tccDevice, tccDevIndex, voltage_kv, rating }]
   */
  _buildMiniSLDPaths() {
    const wires = AppState.wires;
    if (!wires || wires.size === 0) return [];

    // Build adjacency
    const adj = this._pathAdjacency(wires);

    // Find sources
    const sources = [];
    for (const [id, comp] of AppState.components) {
      if (comp.type === 'utility' || comp.type === 'generator') sources.push(id);
    }
    if (sources.length === 0) return [];
    const sourceSet = this._sourceIdSet(); // paths never run through another source

    // Map SLD IDs to TCC device objects and indices
    const tccDevMap = new Map();
    for (let i = 0; i < this.devices.length; i++) {
      tccDevMap.set(this.devices[i].id, { dev: this.devices[i], idx: i });
    }

    // Types we want to show in the mini-SLD
    const showTypes = new Set([
      'utility', 'generator', 'bus', 'transformer', 'cb', 'fuse', 'relay',
      'cable', 'static_load', 'motor_induction', 'motor_synchronous',
      'ct', 'solar_pv', 'wind_turbine', 'capacitor_bank'
    ]);

    // DFS from each source, collecting ALL relevant components.
    // [PROT-9] Dual caps (paths + expansions) as in components.js
    // traceUpstreamProtection, so ring/mesh diagrams can't hang the browser.
    const MAX_PATHS = 500;
    const MAX_EXPANSIONS = 20000;
    let expansions = 0;
    const allPaths = [];
    for (const srcId of sources) {
      if (allPaths.length >= MAX_PATHS || expansions >= MAX_EXPANSIONS) break;
      const stack = [{ node: srcId, visited: new Set([srcId]), path: [] }];
      while (stack.length > 0) {
        if (allPaths.length >= MAX_PATHS || expansions >= MAX_EXPANSIONS) break;
        expansions++;
        const { node, visited, path } = stack.pop();
        // A changeover input node shows as that input's breaker
        const tccEntry = tccDevMap.get(node);
        const coParent = tccEntry?.dev?.coParent;
        const parent = coParent ? AppState.components.get(coParent) : null;
        const comp = parent
          ? { type: 'cb', props: { name: tccEntry.dev.name, rated_current_a: parent.props?.rated_current_a } }
          : AppState.components.get(node);
        if (!comp) continue;

        let currentPath = [...path];
        if (showTypes.has(comp.type)) {
          const vkv = comp.props?.voltage_kv || this._resolveDeviceVoltage(coParent || node);
          currentPath.push({
            compId: node,
            comp,
            tccDevice: tccEntry?.dev || null,
            tccDevIndex: tccEntry?.idx ?? -1,
            voltage_kv: vkv,
            rating: this._oneLineRating(comp, tccEntry?.dev),
          });
        }

        const neighbors = adj.get(node) || [];
        const isLoad = comp.type === 'static_load' || comp.type === 'motor_induction' || comp.type === 'motor_synchronous';
        const rawUnvisited = neighbors.filter(n => !visited.has(n));
        const unvisitedNeighbors = rawUnvisited.filter(n => !sourceSet.has(n));

        if ((isLoad || rawUnvisited.length === 0) && currentPath.length >= 2) {
          allPaths.push(currentPath);
        }

        for (const next of unvisitedNeighbors) {
          const newVisited = new Set(visited);
          newVisited.add(next);
          stack.push({ node: next, visited: newVisited, path: currentPath });
        }
      }
    }

    return allPaths;
  },

  /** Ratings for the one-line, as up to two short lines (the TCC device's own values when it has one) */
  _oneLineRating(comp, dev) {
    const p = comp.props || {};
    const n = (v, d = 3) => (v == null || v === '' || !isFinite(+v)) ? '' : String(+(+v).toPrecision(d));
    const kv = (v) => (n(v) ? `${n(v)} kV` : '');
    const L = [];
    const add = (...parts) => { const t = parts.filter(Boolean).join(' · '); if (t) L.push(t); };
    switch (comp.type) {
      case 'utility': add(p.fault_mva ? `${n(p.fault_mva, 4)} MVAsc` : '', kv(p.voltage_kv)); break;
      case 'generator': add(p.rated_mva ? `${n(p.rated_mva)} MVA` : '', kv(p.voltage_kv)); break;
      case 'solar_pv': add(p.rated_kw ? `${n(p.rated_kw, 4)} kWp` : ''); break;
      case 'wind_turbine': add(p.rated_mva ? `${n(p.rated_mva)} MVA` : ''); break;
      case 'bus': add(kv(p.voltage_kv)); break;
      case 'transformer':
        add(p.rated_mva ? `${n(p.rated_mva)} MVA` : '', p.z_percent ? `Z ${n(p.z_percent)} %` : '');
        if (p.voltage_hv_kv && p.voltage_lv_kv) add(`${n(p.voltage_hv_kv)}/${n(p.voltage_lv_kv)} kV`, p.vector_group || '');
        break;
      case 'cb': {
        const cp = dev && dev.cbParams;
        const type = cp ? (cp.cb_type === 'mcb' ? `MCB ${cp.mcb_curve || 'C'}` : (cp.cb_type || 'mccb').toUpperCase()) : (p.cb_type ? String(p.cb_type).toUpperCase() : '');
        const amps = cp ? cp.trip_rating_a : (p.trip_rating_a || p.rated_current_a);
        add(type, amps ? `${n(amps, 4)} A` : '');
        add(p.breaking_capacity_ka ? `${n(p.breaking_capacity_ka)} kA` : '');
        break;
      }
      case 'fuse':
        add(p.rated_current_a ? `${n(p.rated_current_a, 4)} A` : '', p.fuse_type || '');
        add(p.breaking_capacity_ka ? `${n(p.breaking_capacity_ka)} kA` : '');
        break;
      case 'relay':
        if (dev && dev.deviceType === 'relay') { add(dev.relayType || '', `${n(dev.pickup, 4)} A`); add(dev.curveName === 'Definite Time' ? `${n(dev.tds)} s` : `TD ${n(dev.tds)}`); }
        else add(p.relay_type || '', p.pickup_a ? `${n(p.pickup_a, 4)} A` : '');
        break;
      case 'cable': {
        const std = p.standard_type && typeof STANDARD_CABLES !== 'undefined' ? STANDARD_CABLES.find(c => c.id === p.standard_type) : null;
        const size = std ? std.size_mm2 : p.size_mm2;
        const par = +p.num_parallel > 1 ? `${p.num_parallel}×` : '';
        add(size ? `${par}${n(size)} mm²${std && std.conductor ? ' ' + std.conductor : ''}` : '', p.length_km ? `${n(p.length_km * 1000, 4)} m` : '');
        const amp = (dev && dev.ratedAmps) || p.rated_amps || (std && std.rated_amps);
        add(amp ? `${n(amp, 4)} A` : '');
        break;
      }
      case 'ct': add(p.ratio ? `CT ${p.ratio}` : ''); break;
      case 'static_load': add(p.rated_kva ? `${n(p.rated_kva, 4)} kVA` : '', kv(p.voltage_kv)); break;
      case 'motor_induction': add(p.rated_kw ? `${n(p.rated_kw, 4)} kW` : '', kv(p.voltage_kv)); break;
      case 'motor_synchronous': add(p.rated_kva ? `${n(p.rated_kva, 4)} kVA` : '', kv(p.voltage_kv)); break;
      case 'capacitor_bank': add(p.rated_kvar ? `${n(p.rated_kvar, 4)} kvar` : ''); break;
    }
    return L.slice(0, 2);
  },

  // The path the one-line shows: the one through the grading endpoint (cut there), else the
  // longest on the active tab's voltage; plus where other paths branch off it
  _oneLinePath() {
    const allPaths = this._buildMiniSLDPaths();
    if (allPaths.length === 0) return null;
    let paths = allPaths;
    const activeTab = this.tabs.find(t => t.id === this.activeTabId);
    if (activeTab && activeTab.isVoltageTab && activeTab.voltage_kv) {
      paths = allPaths.filter(path => path.some(n => n.tccDevice && Math.abs((n.voltage_kv || 0) - activeTab.voltage_kv) < 0.01));
      if (paths.length === 0) paths = allPaths;
    }
    let displayPath = null;
    if (this._miniSLDEndpointDeviceIdx >= 0 && this._miniSLDEndpointDeviceIdx < this.devices.length) {
      const endpointId = this._endpointCompId(this.devices[this._miniSLDEndpointDeviceIdx]);
      for (const p of paths) {
        const endIdx = p.findIndex(n => n.compId === endpointId);
        if (endIdx >= 0) { displayPath = p.slice(0, endIdx + 1); break; }
      }
    }
    if (!displayPath) {
      // No grading point: the route holding the most shown curves (then the longest)
      const shown = (p) => p.filter(n => n.tccDevice && n.tccDevice.visible).length;
      displayPath = paths[0];
      for (const p of paths) {
        const a = shown(p), b = shown(displayPath);
        if (a > b || (a === b && p.length > displayPath.length)) displayPath = p;
      }
    }
    const branches = [];
    for (const p of paths) {
      if (p === displayPath) continue;
      let d = 0;
      while (d < Math.min(p.length, displayPath.length) && p[d].compId === displayPath[d].compId) d++;
      if (d > 0 && d < p.length) branches.push({ fromIdx: d - 1, branchNodes: p.slice(d) });
    }
    return { displayPath, branches };
  },

  _toggleDeviceVisible(idx) {
    const dev = this.devices[idx];
    if (!dev) return;
    dev.visible = !dev.visible;
    this._renderDeviceList();
    this.render();
    this._runCoordinationCheck();
    this._renderMiniSLD();
  },

  _toggleEndpoint(idx) {
    this._miniSLDEndpointDeviceIdx = (this._miniSLDEndpointDeviceIdx === idx) ? -1 : idx;
    this._setPathOnly(this._miniSLDEndpointDeviceIdx >= 0);
    this._renderMiniSLD();
  },

  // ══════════════════════════════════════════════════════════════════════════
  // ── One-line tree (TCC tab): the whole network, source → loads ──
  // Each part is drawn once, under the first route that reaches it from a
  // source; a part reached again (a ring, two transformers onto one bus) is a
  // ↗ link row to it. Branch heads fold (Expand all / Collapse all); a large
  // network starts folded. The source → grading-point route is drawn thick
  // and the rest fades; selecting a curve unfolds the tree to it. Phones keep
  // the single path (_renderMiniSLD's SVG).
  // ══════════════════════════════════════════════════════════════════════════
  OL_TYPES: new Set(['utility', 'generator', 'bus', 'transformer', 'cb', 'fuse', 'relay', 'cable', 'static_load',
    'motor_induction', 'motor_synchronous', 'ct', 'solar_pv', 'wind_turbine', 'capacitor_bank', 'battery', 'db',
    'busduct', 'autotransformer', 'switch', 'vfd', 'ups']),
  OL_FOLD_OVER: 40,     // a tree with more rows than this starts collapsed
  _olFolded: null,      // Set of node keys folded by the user (null = not set up yet)
  _olFoldSig: '',       // network the fold state belongs to

  _buildOneLineTree() {
    const wires = AppState.wires;
    if (!wires || !wires.size) return null;
    const adj = this._pathAdjacency(wires);
    const sources = [...AppState.components].filter(([, c]) => c.type === 'utility' || c.type === 'generator').map(([id]) => id);
    if (!sources.length) return null;
    const devOf = new Map();
    this.devices.forEach((d, i) => { if (!devOf.has(d.id)) devOf.set(d.id, { dev: d, idx: i }); });
    // Breadth-first from every source at once: each part belongs to the route
    // nearest a source (so a second transformer onto a bus is a link, not a
    // walk back up the other way)
    const MAX = 5000;
    const depth = new Map(), bfsParent = new Map(), kids = new Map();
    const queue = [];
    for (const src of sources) { depth.set(src, 0); bfsParent.set(src, null); queue.push(src); }
    for (let qi = 0; qi < queue.length && queue.length < MAX; qi++) {
      const u = queue[qi];
      for (const v of adj.get(u) || []) {
        if (depth.has(v)) continue;
        depth.set(v, depth.get(u) + 1); bfsParent.set(v, u); queue.push(v);
        if (!kids.has(u)) kids.set(u, []);
        kids.get(u).push(v);
      }
    }
    const seen = new Map();      // raw node → tree node (null: passed through, not drawn)
    const roots = [], all = [];
    const make = (raw, parent) => {
      const e = devOf.get(raw);
      const coParent = e?.dev?.coParent;
      const par = coParent ? AppState.components.get(coParent) : null;
      const comp = par ? { type: 'cb', props: { ...par.props, name: e.dev.name } } : AppState.components.get(raw);
      if (!comp || !this.OL_TYPES.has(comp.type)) return null;
      const n = { key: raw, compId: coParent || raw, comp, dev: e?.dev || null, idx: e ? e.idx : -1,
        rating: this._oneLineRating(comp, e?.dev), children: [], parent };
      (parent ? parent.children : roots).push(n);
      all.push(n);
      return n;
    };
    // Depth-first over the breadth-first tree, so each branch reads top to bottom
    for (const src of sources) {
      const stack = [[src, null]];
      while (stack.length) {
        const [raw, parent] = stack.pop();
        const n = make(raw, parent);
        seen.set(raw, n);
        const ch = kids.get(raw) || [];
        for (let i = ch.length - 1; i >= 0; i--) stack.push([ch[i], n || parent]);
      }
    }
    // Wires off the tree (a ring, a second feed): a link row under the end nearer a source
    const shownUp = (raw) => { for (let r = raw; r != null; r = bfsParent.get(r)) { const t = seen.get(r); if (t) return t; } return null; };
    const done = new Set();
    for (const [u, list] of adj) {
      for (const v of list) {
        if (bfsParent.get(v) === u || bfsParent.get(u) === v || !depth.has(u) || !depth.has(v)) continue;
        const k = u < v ? `${u}|${v}` : `${v}|${u}`;
        if (done.has(k)) continue;
        done.add(k);
        const [near, far] = depth.get(u) <= depth.get(v) ? [u, v] : [v, u];
        const host = shownUp(near), target = seen.get(far) || shownUp(far);
        if (!host || !target || host === target || target.parent === host || host.parent === target) continue;
        const l = { key: `${host.key}>${target.key}`, link: target, children: [], parent: host, rating: [] };
        host.children.push(l); all.push(l);
      }
    }
    // Relays are wired to nothing: hang each under the breaker it trips, else its CT
    for (const [i, d] of this.devices.entries()) {
      if (d.deviceType !== 'relay' && d.deviceType !== 'distance_relay') continue;
      if (d.efParent || seen.get(d.id)) continue;
      const comp = AppState.components.get(d.id);
      const host = seen.get(comp?.props?.trip_cb) || seen.get(d.associated_ct) || seen.get(comp?.props?.associated_ct);
      if (!comp || !host) continue;
      const n = { key: d.id, compId: d.id, comp, dev: d, idx: i, rating: this._oneLineRating(comp, d), children: [], parent: host, relay: true };
      host.children.unshift(n); all.push(n); seen.set(d.id, n);
    }
    return { roots, all, byKey: new Map(all.filter(n => !n.link).map(n => [n.key, n])) };
  },

  // A node folds when it heads a branch (its parent has more than one child)
  _olMain(n) { return n.children.filter(c => !c.relay); },
  _olFoldable(n) { return !n.link && !n.relay && n.children.length > 0 && !!n.parent && this._olMain(n.parent).length > 1; },

  _olAncestors(n) { const out = []; for (let p = n && n.parent; p; p = p.parent) out.push(p); return out; },

  _olNodeOfDev(tree, idx) {
    if (idx < 0 || !this.devices[idx]) return null;
    const d = this.devices[idx];
    return tree.byKey.get(d.id) || tree.byKey.get(this._endpointCompId(d)) || null;
  },

  _olExpandAll() { if (this._olFolded) this._olFolded.clear(); this._renderMiniSLD(); },
  _olCollapseAll() {
    const tree = this._olTree;
    if (!tree) return;
    this._olFolded = new Set(tree.all.filter(n => this._olFoldable(n)).map(n => n.key));
    this._renderMiniSLD();
  },

  _renderOneLineTree(content) {
    const tree = this._buildOneLineTree();
    this._olTree = tree;
    if (!tree || !tree.roots.length) {
      content.innerHTML = '<div class="tcc-mini-sld-empty">No network to draw.<br>Connect a source to buses, protection devices and loads.</div>';
      return;
    }
    // Fold state: per network; a large one starts with every branch head below the second level folded
    const sig = `${AppState.components.size}|${AppState.wires.size}`;
    if (!this._olFolded || this._olFoldSig !== sig) {
      this._olFoldSig = sig;
      this._olFolded = new Set();
      if (tree.all.length > this.OL_FOLD_OVER) {
        for (const n of tree.all) {
          if (!this._olFoldable(n)) continue;
          const heads = this._olAncestors(n).filter(a => this._olFoldable(a)).length;
          if (heads >= 1) this._olFolded.add(n.key);
        }
      }
    }
    // The route to the grading point, and what must stay unfolded (selected, endpoint, focused pair)
    const epNode = this._olNodeOfDev(tree, this._miniSLDEndpointDeviceIdx);
    const route = new Set(epNode ? [epNode, ...this._olAncestors(epNode)] : []);
    const pair = this._focusRow ? this._focusRow() : null;
    const pairNodes = pair ? [pair.up, pair.down].map(d => this._olNodeOfDev(tree, this.devices.indexOf(d))).filter(Boolean) : [];
    const selNode = this._olNodeOfDev(tree, this.selectedDeviceIndex);
    for (const n of [selNode, epNode, ...pairNodes]) if (n) for (const a of this._olAncestors(n)) this._olFolded.delete(a.key);
    const pairSet = new Set(pairNodes);
    const onTab = new Set(this._getVisibleDevicesForTab());
    const fade = route.size > 0;

    const sym = (type) => ({
      utility: '<circle cx="10" cy="10" r="7"/><path d="M6 10c1.3-2 2.7-2 4 0s2.7 2 4 0"/>',
      generator: '<circle cx="10" cy="10" r="7"/><path d="M7 12V8l3 3 3-3v4"/>',
      bus: '<path d="M2 10h16" stroke-width="3.2"/>',
      cb: '<rect x="4" y="4" width="12" height="12"/><path d="M4 4l12 12M16 4L4 16"/>',
      fuse: '<rect x="6" y="3" width="8" height="14" rx="1"/><path d="M10 1v18"/>',
      relay: '<rect x="3" y="5" width="14" height="10" rx="2"/><path d="M7 10h6"/>',
      transformer: '<circle cx="10" cy="7" r="4.5"/><circle cx="10" cy="13" r="4.5"/>',
      autotransformer: '<circle cx="10" cy="7" r="4.5"/><circle cx="10" cy="13" r="4.5"/>',
      cable: '<path d="M10 2v16" stroke-dasharray="3 2.5"/>',
      busduct: '<path d="M7 2v16M13 2v16"/>',
      ct: '<circle cx="10" cy="10" r="5"/><path d="M10 2v16"/>',
      link: '<path d="M6 14L14 6M8 6h6v6"/>',
    }[type] || '<path d="M4 5h12l-6 11z"/>');
    const rows = [];
    // Indent only where the network branches: a chain stays one straight line (relays sit to its side)
    const walk = (n, depth) => {
      const open = !n.link && !this._olFolded.has(n.key);
      const main = this._olMain(n);
      rows.push({ n, depth, end: !(open && main.length === 1) });
      if (!open) return;
      for (const c of n.children) walk(c, depth + (c.relay || main.length > 1 ? 1 : 0));
    };
    for (const r of tree.roots) walk(r, 0);
    const count = (n) => n.children.reduce((s, c) => s + 1 + (c.link ? 0 : count(c)), 0);

    const eyeOn = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"/><circle cx="12" cy="12" r="3"/></svg>';
    const eyeOff = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M17.9 17.9A10.9 10.9 0 0 1 12 19c-7 0-11-7-11-7a19.8 19.8 0 0 1 5.1-5.9M9.9 5.1A10.4 10.4 0 0 1 12 5c7 0 11 7 11 7a19.9 19.9 0 0 1-3.2 4.2M1 1l22 22"/></svg>';
    let html = '<div class="tcc-ol" role="tree" aria-label="One-line of the network">';
    for (const { n, depth, end } of rows) {
      const dev = n.dev, onRoute = route.has(n);
      const folded = this._olFolded.has(n.key), foldable = this._olFoldable(n);
      const curve = !!dev && !n.link;
      const tabOff = curve && !onTab.has(dev);
      const cls = ['tcc-ol-row'];
      if (onRoute) cls.push('on-route');
      if (fade && !onRoute) cls.push('faded');
      if (curve && n.idx === this.selectedDeviceIndex) cls.push('selected');
      if (pairSet.has(n)) cls.push('pair');
      if (dev && !dev.visible) cls.push('curve-hidden');
      if (tabOff) cls.push('tab-off');
      if (end) cls.push('end');
      if (!n.parent) cls.push('root');
      const color = curve && !tabOff ? dev.color : '';
      const name = n.link ? (n.link.comp.props?.name || n.link.compId) : (n.comp.props?.name || n.compId);
      const sub = n.link ? 'drawn above — click to go there' : (n.rating.join(' · ') + (folded ? `${n.rating.length ? ' · ' : ''}${count(n)} below` : ''));
      const st = curve ? this._gridStatus(dev) : null;
      const ep = curve && n.idx === this._miniSLDEndpointDeviceIdx;
      const lbOff = curve && this._labelOff(dev);
      html += `<div class="${cls.join(' ')}" role="treeitem" aria-level="${depth + 1}"${foldable ? ` aria-expanded="${!folded}"` : ''} data-ol-key="${escHtml(n.key)}" data-tcc-idx="${curve ? n.idx : -1}" style="--ol-pad:${depth * 16}px${color ? `;--ol-c:${escHtml(color)}` : ''}" title="${escHtml(name + (n.rating.length ? ' — ' + n.rating.join(', ') : ''))}">
        <span class="tcc-ol-indent" aria-hidden="true"></span>
        ${foldable ? `<button type="button" class="tcc-ol-fold" data-ol-fold="${escHtml(n.key)}" aria-label="${folded ? 'Expand' : 'Collapse'} ${escHtml(name)}">${folded ? '▸' : '▾'}</button>` : '<span class="tcc-ol-fold-sp"></span>'}
        <span class="tcc-ol-sym" aria-hidden="true"><svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke-width="1.6">${sym(n.link ? 'link' : n.comp.type)}</svg></span>
        <span class="tcc-ol-text"><span class="tcc-ol-name">${escHtml(name)}</span>${sub ? `<span class="tcc-ol-sub">${escHtml(sub)}</span>` : ''}</span>
        ${st ? `<span class="tcc-grid-dot tcc-grid-dot-${st.st}" data-index="${n.idx}" title="${escHtml(st.title)}"></span>` : ''}
        ${curve ? `<button type="button" class="tcc-ol-btn" data-ol-eye="${n.idx}" aria-pressed="${dev.visible}" aria-label="${dev.visible ? 'Hide' : 'Show'} ${escHtml(dev.name)} curve" title="${dev.visible ? 'Hide curve' : 'Show curve'}">${dev.visible ? eyeOn : eyeOff}</button>
        <button type="button" class="tcc-ol-btn${lbOff ? ' muted' : ''}" data-ol-lbl="${n.idx}" aria-pressed="${!lbOff}" aria-label="${lbOff ? 'Show' : 'Hide'} ${escHtml(dev.name)} label" title="${lbOff ? 'Show this label' : 'Hide this label'}">${this._labelBtnSvg(!lbOff)}</button>
        <button type="button" class="tcc-ol-btn${ep ? ' on' : ''}" data-ol-ep="${n.idx}" aria-pressed="${ep}" aria-label="${ep ? 'Clear the grading point' : 'Grade from the source to ' + escHtml(dev.name)}" title="${ep ? 'Clear the grading point' : 'Grade from the source to here'}">⇥</button>` : ''}
      </div>`;
    }
    html += '</div>';
    const scroll = content.scrollTop;
    content.innerHTML = html;
    content.scrollTop = scroll;
    if (!content._olBound) {
      content._olBound = true;
      content.addEventListener('click', (e) => {
        if (!this._wsMounted) return;
        const f = e.target.closest('[data-ol-fold]');
        if (f) { const k = f.dataset.olFold; if (this._olFolded.has(k)) this._olFolded.delete(k); else this._olFolded.add(k); this._renderMiniSLD(); return; }
        const eye = e.target.closest('[data-ol-eye]');
        if (eye) { this._toggleDeviceVisible(+eye.dataset.olEye); return; }
        const lbl = e.target.closest('[data-ol-lbl]');
        if (lbl) { this._toggleDeviceLabel(+lbl.dataset.olLbl); return; }
        const epb = e.target.closest('[data-ol-ep]');
        if (epb) { this._toggleEndpoint(+epb.dataset.olEp); return; }
        const row = e.target.closest('.tcc-ol-row');
        if (!row) return;
        const n = this._olTree && this._olTree.all.find(x => x.key === row.dataset.olKey);
        if (n && n.link) { this._olReveal(n.link); return; }
        const idx = +row.dataset.tccIdx;
        if (idx >= 0) this.selectDevice(idx);
      });
    }
    const sel = content.querySelector('.tcc-ol-row.selected');
    if (sel && this._olScrollToSel !== false) {
      const top = sel.offsetTop, bottom = top + sel.offsetHeight;
      if (top < content.scrollTop || bottom > content.scrollTop + content.clientHeight) content.scrollTop = Math.max(0, top - content.clientHeight / 2);
    }
  },

  // A ↗ link row: unfold to the part it stands for, scroll to it and flash it
  _olReveal(target) {
    for (const a of this._olAncestors(target)) this._olFolded.delete(a.key);
    this._renderMiniSLD();
    const content = document.getElementById('tcc-mini-sld-content');
    const row = content && content.querySelector(`.tcc-ol-row[data-ol-key="${CSS.escape(target.key)}"]`);
    if (!row) return;
    content.scrollTop = Math.max(0, row.offsetTop - content.clientHeight / 3);
    row.classList.add('flash');
    setTimeout(() => row.classList.remove('flash'), 1200);
  },

  // Header of the one-line column: "One-line" + Expand all / Collapse all in the tab, "Protection path" on a phone
  _syncOneLineHeader() {
    const label = document.getElementById('tcc-mini-sld-label');
    if (label) label.textContent = this._wsMounted ? 'One-line' : 'Protection path';
    const tools = document.getElementById('tcc-ol-tools');
    if (tools) tools.hidden = !this._wsMounted;
    if (tools && !tools._bound) {
      tools._bound = true;
      document.getElementById('btn-tcc-ol-expand')?.addEventListener('click', () => this._olExpandAll());
      document.getElementById('btn-tcc-ol-collapse')?.addEventListener('click', () => this._olCollapseAll());
    }
  },

  /** Render the one-line beside the chart: names in curve colours, ratings, and per device an eye and a ⇥ grading point */
  _renderMiniSLD() {
    let svg = document.getElementById('tcc-mini-sld-svg');
    const content = document.getElementById('tcc-mini-sld-content');
    if (!content) return;
    this._syncOneLineHeader();
    if (svg) this._olSvgEl = svg; // the tree replaces it in the tab; the phone path puts it back
    if (this._wsMounted) { this._renderOneLineTree(content); this._renderOneLineFooter(); return; }
    svg = svg || this._olSvgEl;
    if (!svg) return;
    const ol = this._oneLinePath();
    if (!ol) {
      content.innerHTML = '<div class="tcc-mini-sld-empty">No protection path found.<br>Connect sources to protection devices and loads.</div>';
      return;
    }
    const { displayPath, branches } = ol;
    const nodeSpacing = 62, nodeSize = 26, cx = 32, startY = 26, svgWidth = 230;
    const textX = cx + nodeSize / 2 + 12;
    const totalHeight = startY + displayPath.length * nodeSpacing;
    svg.setAttribute('viewBox', `0 0 ${svgWidth} ${totalHeight}`);
    svg.setAttribute('width', svgWidth);
    svg.setAttribute('height', totalHeight);
    content.innerHTML = '';
    content.appendChild(svg);
    const trunc = (t, k) => (t.length > k ? t.substring(0, k - 1) + '…' : t);
    let out = '';
    displayPath.forEach((node, i) => {
      const y = startY + i * nodeSpacing;
      if (i < displayPath.length - 1) {
        out += `<line x1="${cx}" y1="${y + nodeSize / 2 + 2}" x2="${cx}" y2="${y + nodeSpacing - nodeSize / 2 - 2}" stroke="var(--text-muted)" stroke-width="1.5"/>`;
      }
      const br = branches.filter(b => b.fromIdx === i).length;
      if (br) {
        out += `<line x1="${cx + nodeSize / 2}" y1="${y}" x2="${cx + nodeSize / 2 + 8}" y2="${y + 10}" stroke="var(--text-muted)" stroke-width="1" stroke-dasharray="3,2"/>` +
          `<text x="${cx + nodeSize / 2 - 2}" y="${y + 22}" font-size="8" fill="var(--text-muted)">+${br}</text>`;
      }
      const dev = node.tccDevice;
      const idx = node.tccDevIndex;
      const classes = ['tcc-mini-sld-node'];
      if (idx >= 0 && idx === this.selectedDeviceIndex) classes.push('mini-sld-selected');
      if (dev && !dev.visible) classes.push('mini-sld-hidden');
      const name = node.comp.props?.name || node.compId;
      const tip = `${name}${node.rating.length ? ' — ' + node.rating.join(', ') : ''}${dev ? '. Click to select its curve.' : ''}`;
      out += `<g class="${classes.join(' ')}" data-comp-id="${escHtml(node.compId)}" data-tcc-idx="${escHtml(idx)}"><title>${this._escSvg(tip)}</title>`;
      out += `<rect class="mini-sld-highlight" x="4" y="${y - nodeSpacing / 2 + 3}" width="${svgWidth - 8}" height="${nodeSpacing - 6}" rx="4" fill="transparent"/>`;
      if (dev) out += `<rect x="${cx - nodeSize / 2 - 8}" y="${y - nodeSize / 2 + 2}" width="3" height="${nodeSize - 4}" rx="1" fill="${escHtml(dev.color)}"/>`;
      out += this._miniSLDSymbol(node.comp.type, cx, y, nodeSize, node.comp);
      const nameY = node.rating.length ? y - 6 : y + 3;
      out += `<text x="${textX}" y="${nameY}" font-size="10" font-weight="600" fill="${dev ? escHtml(dev.color) : 'var(--text-primary)'}">${this._escSvg(trunc(name, dev ? 16 : 22))}</text>`;
      node.rating.forEach((r, k) => {
        out += `<text x="${textX}" y="${nameY + 11 + k * 10}" font-size="8.5" fill="var(--text-muted)">${this._escSvg(trunc(r, 26))}</text>`;
      });
      if (dev) {
        const ep = idx === this._miniSLDEndpointDeviceIdx;
        out += `<g class="mini-sld-btn mini-sld-eye" data-idx="${idx}" role="button" aria-label="${dev.visible ? 'Hide' : 'Show'} ${escHtml(dev.name)}"><title>${dev.visible ? 'Hide' : 'Show'} this curve</title>` +
          `<rect x="${svgWidth - 46}" y="${y - 19}" width="18" height="16" rx="3"/>` +
          `<path d="M${svgWidth - 43} ${y - 11} q6 -6 12 0 q-6 6 -12 0 z" fill="none" stroke-width="1.2"/>` +
          (dev.visible ? `<circle cx="${svgWidth - 37}" cy="${y - 11}" r="1.8"/>` : `<line x1="${svgWidth - 43}" y1="${y - 6}" x2="${svgWidth - 31}" y2="${y - 16}" stroke-width="1.2"/>`) + `</g>`;
        out += `<g class="mini-sld-btn mini-sld-ep${ep ? ' on' : ''}" data-idx="${idx}" role="button" aria-label="${ep ? 'Clear' : 'Set'} the grading point at ${escHtml(dev.name)}"><title>${ep ? 'Clear the grading point' : 'Grade from the source to here'}</title>` +
          `<rect x="${svgWidth - 24}" y="${y - 19}" width="18" height="16" rx="3"/>` +
          `<text x="${svgWidth - 15}" y="${y - 7}" font-size="11" text-anchor="middle">⇥</text></g>`;
      }
      out += '</g>';
    });
    svg.innerHTML = out;

    svg.querySelectorAll('.tcc-mini-sld-node').forEach(g => {
      g.addEventListener('click', () => {
        const tccIdx = parseInt(g.dataset.tccIdx);
        if (tccIdx >= 0) this.selectDevice(tccIdx);
      });
    });
    svg.querySelectorAll('.mini-sld-eye').forEach(b => b.addEventListener('click', (e) => { e.stopPropagation(); this._toggleDeviceVisible(+b.dataset.idx); }));
    svg.querySelectorAll('.mini-sld-ep').forEach(b => b.addEventListener('click', (e) => { e.stopPropagation(); this._toggleEndpoint(+b.dataset.idx); }));
    // Selected on the chart or in the list: bring it into view here
    const selNode = svg.querySelector('.mini-sld-selected');
    if (selNode && content.scrollHeight > content.clientHeight) {
      const box = selNode.getBBox();
      const top = box.y, bottom = box.y + box.height;
      if (top < content.scrollTop || bottom > content.scrollTop + content.clientHeight) content.scrollTop = Math.max(0, top - content.clientHeight / 2);
    }

    this._renderOneLineFooter();
  },

  _renderOneLineFooter() {
    const footer = document.getElementById('tcc-mini-sld-footer');
    if (footer) {
      if (this._miniSLDEndpointDeviceIdx >= 0 && this._miniSLDEndpointDeviceIdx < this.devices.length) {
        const epDev = this.devices[this._miniSLDEndpointDeviceIdx];
        footer.innerHTML = `<div class="mini-sld-endpoint-label">
          <span>⇥ ${this._escSvg(epDev.name)}</span>
          <button class="mini-sld-endpoint-clear" title="Clear endpoint">✕</button>
        </div>`;
        footer.querySelector('.mini-sld-endpoint-clear').addEventListener('click', () => this._toggleEndpoint(this._miniSLDEndpointDeviceIdx));
        footer.style.display = '';
      } else {
        footer.innerHTML = '';
        footer.style.display = 'none';
      }
    }
  },

  // The one-line on an exported sheet, left of the plot (same path, names in curve colours)
  ONE_LINE_W: 230,
  _drawOneLineCanvas(ctx, x0, y0, w, h) {
    const ol = this._oneLinePath();
    ctx.save();
    ctx.strokeStyle = '#999'; ctx.lineWidth = 1;
    ctx.strokeRect(x0 + 0.5, y0 + 0.5, w - 1, h - 1);
    ctx.fillStyle = '#555'; ctx.font = '600 10px -apple-system, BlinkMacSystemFont, sans-serif'; ctx.textAlign = 'left';
    ctx.fillText('ONE-LINE', x0 + 8, y0 + 14);
    if (!ol) { ctx.restore(); return; }
    const path = ol.displayPath;
    const top = y0 + 34, avail = h - 48;
    const sp = Math.min(72, avail / Math.max(1, path.length - 1 || 1));
    const size = Math.max(14, Math.min(26, sp * 0.45));
    const cx = x0 + 28, textX = cx + size / 2 + 10;
    const fit = (t, maxW) => { if (ctx.measureText(t).width <= maxW) return t; while (t.length > 1 && ctx.measureText(t + '…').width > maxW) t = t.slice(0, -1); return t + '…'; };
    path.forEach((node, i) => {
      const y = top + i * sp;
      if (i < path.length - 1) {
        ctx.strokeStyle = '#888'; ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.moveTo(cx, y + size / 2 + 2); ctx.lineTo(cx, y + sp - size / 2 - 2); ctx.stroke();
      }
      this._oneLineSymbolCanvas(ctx, node.comp.type, cx, y, size);
      const dev = node.tccDevice;
      const lines = sp >= 30 ? node.rating : node.rating.slice(0, sp >= 20 ? 1 : 0);
      const nameY = lines.length ? y - 4 : y + 4;
      ctx.globalAlpha = dev && !dev.visible ? 0.45 : 1;
      ctx.font = '600 11px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.fillStyle = dev ? dev.color : '#222';
      ctx.fillText(fit(node.comp.props?.name || node.compId, w - (textX - x0) - 6), textX, nameY);
      ctx.font = '9.5px -apple-system, BlinkMacSystemFont, sans-serif'; ctx.fillStyle = '#555';
      lines.forEach((r, k) => ctx.fillText(fit(r, w - (textX - x0) - 6), textX, nameY + 12 + k * 11));
      ctx.globalAlpha = 1;
      if (dev) { ctx.fillStyle = dev.color; ctx.fillRect(cx - size / 2 - 8, y - size / 2 + 2, 3, size - 4); }
    });
    ctx.restore();
  },

  _oneLineSymbolCanvas(ctx, type, cx, cy, size) {
    const s = size / 2, r = s * 0.8;
    ctx.save();
    ctx.strokeStyle = '#222'; ctx.fillStyle = '#222'; ctx.lineWidth = 1.4;
    ctx.font = `600 ${Math.round(size * 0.36)}px -apple-system, BlinkMacSystemFont, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const circle = (rad, txt) => { ctx.beginPath(); ctx.arc(cx, cy, rad, 0, Math.PI * 2); ctx.stroke(); if (txt) ctx.fillText(txt, cx, cy + 0.5); };
    switch (type) {
      case 'utility': circle(r, '~'); break;
      case 'generator': circle(r, 'G'); break;
      case 'solar_pv': circle(r, 'PV'); break;
      case 'wind_turbine': circle(r, 'WT'); break;
      case 'motor_induction': case 'motor_synchronous': circle(r, 'M'); break;
      case 'bus': ctx.fillRect(cx - s * 1.2, cy - 2, s * 2.4, 4); break;
      case 'transformer': {
        const ro = r * 0.7;
        ctx.beginPath(); ctx.arc(cx, cy - ro * 0.45, ro, 0, Math.PI * 2); ctx.stroke();
        ctx.beginPath(); ctx.arc(cx, cy + ro * 0.45, ro, 0, Math.PI * 2); ctx.stroke();
        break;
      }
      case 'cb':
        ctx.strokeRect(cx - s * 0.6, cy - s * 0.6, s * 1.2, s * 1.2);
        ctx.beginPath(); ctx.moveTo(cx - s * 0.35, cy - s * 0.35); ctx.lineTo(cx + s * 0.35, cy + s * 0.35);
        ctx.moveTo(cx + s * 0.35, cy - s * 0.35); ctx.lineTo(cx - s * 0.35, cy + s * 0.35); ctx.stroke();
        break;
      case 'fuse':
        ctx.strokeRect(cx - s * 0.35, cy - s * 0.7, s * 0.7, s * 1.4);
        ctx.beginPath(); ctx.moveTo(cx, cy - s * 0.4); ctx.lineTo(cx, cy + s * 0.4); ctx.stroke();
        break;
      case 'relay': ctx.strokeRect(cx - s * 0.6, cy - s * 0.6, s * 1.2, s * 1.2); ctx.fillText('R', cx, cy + 0.5); break;
      case 'cable':
        ctx.setLineDash([4, 2]); ctx.beginPath(); ctx.moveTo(cx, cy - s * 0.8); ctx.lineTo(cx, cy + s * 0.8); ctx.stroke(); ctx.setLineDash([]);
        break;
      case 'ct': circle(r * 0.5); ctx.beginPath(); ctx.arc(cx, cy, r * 0.3, 0, Math.PI * 2); ctx.fill(); break;
      case 'static_load':
        ctx.beginPath(); ctx.moveTo(cx, cy - r * 0.8); ctx.lineTo(cx + r * 0.7, cy + r * 0.5); ctx.lineTo(cx - r * 0.7, cy + r * 0.5); ctx.closePath(); ctx.stroke();
        break;
      case 'capacitor_bank':
        ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(cx - s * 0.5, cy - 3); ctx.lineTo(cx + s * 0.5, cy - 3); ctx.moveTo(cx - s * 0.5, cy + 3); ctx.lineTo(cx + s * 0.5, cy + 3); ctx.stroke();
        break;
      default: ctx.beginPath(); ctx.arc(cx, cy, r * 0.5, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
  },

  /** Generate a simplified IEC symbol SVG for the mini-SLD */
  _miniSLDSymbol(type, cx, cy, size, comp) {
    const s = size / 2;
    const r = s * 0.8;
    switch (type) {
      case 'utility':
        return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="var(--text-primary)" stroke-width="1.5"/>` +
               `<text x="${cx}" y="${cy + 3}" font-size="10" text-anchor="middle" fill="var(--text-primary)">~</text>`;
      case 'generator':
        return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="var(--text-primary)" stroke-width="1.5"/>` +
               `<text x="${cx}" y="${cy + 3}" font-size="9" text-anchor="middle" fill="var(--text-primary)" font-weight="600">G</text>`;
      case 'solar_pv':
        return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="var(--text-primary)" stroke-width="1.5"/>` +
               `<text x="${cx}" y="${cy + 3}" font-size="8" text-anchor="middle" fill="var(--text-primary)">PV</text>`;
      case 'wind_turbine':
        return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="var(--text-primary)" stroke-width="1.5"/>` +
               `<text x="${cx}" y="${cy + 3}" font-size="8" text-anchor="middle" fill="var(--text-primary)">WT</text>`;
      case 'bus':
        return `<rect x="${cx - s * 1.2}" y="${cy - 2}" width="${s * 2.4}" height="4" fill="var(--text-primary)" rx="1"/>`;
      case 'transformer': {
        const ro = r * 0.7;
        return `<circle cx="${cx}" cy="${cy - ro * 0.45}" r="${ro}" fill="none" stroke="var(--text-primary)" stroke-width="1.3"/>` +
               `<circle cx="${cx}" cy="${cy + ro * 0.45}" r="${ro}" fill="none" stroke="var(--text-primary)" stroke-width="1.3"/>`;
      }
      case 'cb':
        return `<rect x="${cx - s * 0.6}" y="${cy - s * 0.6}" width="${s * 1.2}" height="${s * 1.2}" fill="none" stroke="var(--text-primary)" stroke-width="1.3" rx="1"/>` +
               `<line x1="${cx - s * 0.35}" y1="${cy - s * 0.35}" x2="${cx + s * 0.35}" y2="${cy + s * 0.35}" stroke="var(--text-primary)" stroke-width="1.2"/>` +
               `<line x1="${cx + s * 0.35}" y1="${cy - s * 0.35}" x2="${cx - s * 0.35}" y2="${cy + s * 0.35}" stroke="var(--text-primary)" stroke-width="1.2"/>`;
      case 'fuse':
        return `<rect x="${cx - s * 0.35}" y="${cy - s * 0.7}" width="${s * 0.7}" height="${s * 1.4}" fill="none" stroke="var(--text-primary)" stroke-width="1.3" rx="2"/>` +
               `<line x1="${cx}" y1="${cy - s * 0.4}" x2="${cx}" y2="${cy + s * 0.4}" stroke="var(--text-primary)" stroke-width="1.2"/>`;
      case 'relay':
        return `<rect x="${cx - s * 0.6}" y="${cy - s * 0.6}" width="${s * 1.2}" height="${s * 1.2}" fill="none" stroke="var(--text-primary)" stroke-width="1.3" rx="2"/>` +
               `<text x="${cx}" y="${cy + 3}" font-size="9" text-anchor="middle" fill="var(--text-primary)" font-weight="600">R</text>`;
      case 'cable':
        return `<line x1="${cx - s * 0.8}" y1="${cy}" x2="${cx + s * 0.8}" y2="${cy}" stroke="var(--text-primary)" stroke-width="1.5" stroke-dasharray="4,2"/>`;
      case 'ct':
        return `<circle cx="${cx}" cy="${cy}" r="${r * 0.5}" fill="none" stroke="var(--text-primary)" stroke-width="1.2"/>` +
               `<circle cx="${cx}" cy="${cy}" r="${r * 0.3}" fill="var(--text-primary)"/>`;
      case 'static_load':
        return `<polygon points="${cx},${cy - r * 0.8} ${cx + r * 0.7},${cy + r * 0.5} ${cx - r * 0.7},${cy + r * 0.5}" fill="none" stroke="var(--text-primary)" stroke-width="1.3"/>`;
      case 'motor_induction':
      case 'motor_synchronous':
        return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="var(--text-primary)" stroke-width="1.5"/>` +
               `<text x="${cx}" y="${cy + 3}" font-size="9" text-anchor="middle" fill="var(--text-primary)" font-weight="600">M</text>`;
      case 'capacitor_bank':
        return `<line x1="${cx - s * 0.5}" y1="${cy - 3}" x2="${cx + s * 0.5}" y2="${cy - 3}" stroke="var(--text-primary)" stroke-width="2"/>` +
               `<line x1="${cx - s * 0.5}" y1="${cy + 3}" x2="${cx + s * 0.5}" y2="${cy + 3}" stroke="var(--text-primary)" stroke-width="2"/>`;
      default:
        return `<circle cx="${cx}" cy="${cy}" r="${r * 0.5}" fill="var(--text-muted)" stroke="none"/>`;
    }
  },

  _escSvg(str) {
    return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  },
};
