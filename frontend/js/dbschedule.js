/* ProtectionPro — Distribution Board circuit schedule editor.
 *
 * A distribution board's ways live in comp.props.circuits:
 *   { way, description, poles ('1P'|'3P'), phase ('R'|'W'|'B'|'RWB'),
 *     breaker_a, curve ('B'|'C'|'D'), el_group, load_va, demand_factor,
 *     power_factor, cable_mm2, ecc_mm2, cable_m, leakage_ma }
 *
 * ONE SURFACE. The grid renders into the Schedules workspace only (every
 * board, board rail on the left); open(id) is the one door every entry point
 * uses and hands over to Schedules.openBoard(). render() writes into whatever
 * `this.body` points at (_setHost) and emits fixed element ids, so only one
 * host holds a populated grid at a time. openInline()/commit() drive the
 * workspace.
 *
 * The Iz / %VD / ECC result columns are filled from the backend
 * db-circuit-check engine (AppState.dbCheckResults), indexed by stable way id
 * in _resIndex and painted by _paintResults() — a text-only update that never
 * disturbs a focused cell.
 *
 * Each way carries its own power_factor; recompute() rolls them up (diversified
 * P/Q vector sum) into the board-level power_factor prop the analyses read.
 *
 * comp.props.el_ratings maps EL group name → the earth-leakage unit's rated
 * residual current IΔn in mA (default 30). Standing leakage per group
 * (Σ way leakage_ma + cable insulation leakage) is checked against
 * 30% of IΔn per IEC 60364-5-53 §531.3.2 to flag nuisance-trip risk.
 *
 * The board is analysed as a LUMPED load: on every save (and on
 * board_diversity edits) recompute() writes static-load-equivalent props
 * (rated_kva, demand_factor, phase_a/b/c_pct) that the load flow, unbalanced
 * load flow and diversity engines read exactly like a static load's.
 * SA phase convention: R→A, W→B, B→C.
 */

// Way fields stored as numbers. The grid can't infer this from input.type any
// more — cable_mm2/ecc_mm2 are text inputs so they can carry a searchable
// datalist without a number spinner — so the coercion is keyed by field name.
const NUMERIC_KEYS = new Set(['breaker_a', 'leakage_ma', 'cable_mm2', 'ecc_mm2',
  'cable_m', 'load_va', 'demand_factor', 'power_factor', 'disconnect_time_s']);

const DBSchedule = {
  modal: null,
  body: null,             // the ACTIVE host container (modal body or workspace grid)
  currentId: null,
  _openCommitted: null,   // JSON of the committed fields at open time
  _openDerived: null,     // derived lumped-load props at open time (pre-render)
  _selected: new Set(),   // way ids checked for bulk editing (stable across sort/render)
  _selAnchor: null,       // way id the last plain click landed on — shift-click range origin
  _bulkDraft: {},         // field key → typed bulk-panel value, survives re-render
  _sideOpen: { prot: true }, // side-panel sections left open (survive re-render)
  _resIndex: null,        // Map('board id|way id' → backend check row), or null before any run

  // Lumped-load props recompute() derives from the committed fields
  _DERIVED_KEYS: ['rated_kva', 'demand_factor', 'power_factor', 'phase_a_pct',
    'phase_b_pct', 'phase_c_pct', 'phase_connection'],

  // Fields offered in the bulk-edit panel, in the order they are laid out and
  // APPLIED. poles precedes phase deliberately: a 1P→3P bulk change forces
  // phase to RWB, and applying phase afterwards must be the one that settles it.
  // `way` is absent on purpose — way numbers have to stay unique.
  _BULK_FIELDS: [
    { k: 'poles', label: 'Poles', type: 'select', opts: ['1P', '2P', '2PLL', '3P', '4P'], grp: 'Protection' },
    { k: 'phase', label: 'Phase', type: 'select', opts: ['R', 'W', 'B'] },
    { k: 'curve', label: 'Curve', type: 'select', opts: ['B', 'C', 'D'] },
    { k: 'breaker_a', label: 'Breaker (A)', type: 'number', unit: 'A', width: 62 },
    // After breaker_a + curve: a picked device writes its own rating and curve,
    // so it has the last word. Its list is filtered by those two plus the
    // manufacturer / type picked beside it (see _bulkDeviceFilter).
    { k: 'device', label: 'Device', type: 'device', full: true },
    { k: 'disconnect_time_s', label: 'Disc. t', type: 'number', unit: 's', width: 62,
      title: 'Disconnection time at the earth-fault current, read off the device\'s curve — lets a way that does not reach the magnetic trip pass within the IEC 60364-4-41 limit (0.4 s final, 5 s distribution). Type "auto" to clear.' },
    { k: 'cable_mm2', label: 'Cable', type: 'number', unit: 'mm²', width: 74, grp: 'Cable' },
    { k: 'ecc_mm2', label: 'ECC', type: 'number', unit: 'mm²', width: 74,
      title: 'Earth continuity conductor. Blank leaves it unchanged; type "auto" to clear it (the check then assumes the smallest compliant size and warns if a twin-and-earth CPC would fail).' },
    { k: 'cable_m', label: 'Length', type: 'number', unit: 'm', width: 62 },
    { k: 'load_va', label: 'Load', type: 'number', unit: 'VA', width: 80, grp: 'Load' },
    { k: 'demand_factor', label: 'DF', type: 'number', width: 62 },
    { k: 'power_factor', label: 'PF', type: 'number', width: 62 },
    { k: 'el_group', label: 'EL Group', type: 'text', width: 70 },
    { k: 'leakage_ma', label: 'Leak', type: 'number', unit: 'mA', width: 62 },
    { k: 'description', label: 'Description', type: 'text', full: true },
  ],

  // Column groups the grid can fold. `keys` are the [data-k] cells in each, in
  // visual order. Which groups are folded is a per-browser view preference
  // (localStorage), never project data.
  _GROUPS: [
    { g: 'ctl', label: 'Control', keys: ['contactor'] },
    { g: 'mtr', label: 'Metering', keys: ['meter'] },
    { g: 'dev', label: 'Device', keys: ['poles', 'phase', 'curve'] },
    { g: 'el',  label: 'Earth leakage', keys: ['el_group', 'leakage_ma'] },
    { g: 'cab', label: 'Cable', keys: ['cable_mm2', 'ecc_mm2', 'ecc_construction', 'cable_m'] },
    { g: 'dem', label: 'Demand', keys: ['demand_factor', 'power_factor'] },
    { g: 'con', label: 'Conduit', keys: ['conduit_tag', 'conduit_type', 'conduit_size', 'conduit_n', 'conduit_fill', 'conduit_check'] },
  ],
  _FOLD_KEY: 'protectionpro-db-fold',
  _fold: null,

  _foldState() {
    if (!this._fold) {
      let v = null;
      try { v = JSON.parse(localStorage.getItem(this._FOLD_KEY)); } catch (_) { v = null; }
      this._fold = (v && typeof v === 'object') ? v : { dev: true, el: true, cab: false, dem: true };
    }
    return this._fold;
  },
  _foldedKeys() {
    const fold = this._foldState();
    return new Set(this._GROUPS.filter(G => fold[G.g]).flatMap(G => G.keys));
  },
  // Fold/unfold in place (class + colspan) — no re-render, so nothing typed is lost.
  _setFold(g, folded) {
    const G = this._GROUPS.find(x => x.g === g);
    if (!G) return;
    this._foldState()[g] = !!folded;
    try { localStorage.setItem(this._FOLD_KEY, JSON.stringify(this._fold)); } catch (_) { /* view pref only */ }
    if (!this.body) return;
    const grid = this.body.querySelector('.db-schedule-grid');
    if (grid) grid.classList.toggle(`db-fold-${g}`, !!folded);
    const th = this.body.querySelector(`th[data-grp-h="${g}"]`);
    if (th) th.colSpan = folded ? 1 : G.keys.length;
    const btn = this.body.querySelector(`[data-grp-toggle="${g}"]`);
    if (btn) btn.setAttribute('aria-expanded', String(!folded));
    if (folded) this._paintSummaries();
  },

  // One-line summary shown in place of a folded group.
  _sumHtml(c, g) {
    const num = (v, dp) => { const n = Number(v); return Number.isFinite(n) ? n.toFixed(dp) : '—'; };
    const dot = '<span class="db-grp-dotsep">·</span>';
    if (g === 'dev') {
      const poles = c.poles || '1P';
      return `${escHtml(poles)}${dot}<span class="db-ph-dot db-ph-${escHtml(wayPhaseKey(c))}"></span>${escHtml(wayPhaseLabel(c))}${dot}${escHtml(c.curve || 'C')}`;
    }
    if (g === 'ctl') {
      const k = DBControls.wayContactor(AppState.components.get(this.currentId), c);
      return k ? `<span class="dbc-tag">${escHtml(k.tag)}</span>` : '—';
    }
    if (g === 'mtr') {
      const m = DBMeters.wayMeter(AppState.components.get(this.currentId), c);
      return m ? `<span class="dbm-tag${DBMeters.isGroup(m) ? ' grp' : ''}">${escHtml(m.tag)}</span>` : '—';
    }
    if (g === 'el') return `${escHtml(c.el_group || '—')}${dot}${escHtml(String(Number(c.leakage_ma) || 0))} mA`;
    if (g === 'cab') {
      const ecc = (c.ecc_mm2 == null || c.ecc_mm2 === '') ? 'auto' : c.ecc_mm2;
      return `${escHtml(String(c.cable_mm2 ?? 2.5))} / ${escHtml(String(ecc))}${dot}${escHtml(String(c.cable_m ?? 10))} m`;
    }
    if (g === 'dem') return `${num(c.demand_factor ?? 1, 2)}${dot}${num(c.power_factor ?? 0.9, 2)}`;
    if (g === 'con') {
      const r = this._conEval && this._conEval.get(c.id);
      if (!r || r.status === 'none') return '<span class="db-con-none">No conduit</span>';
      const t = Conduit.type(r.type);
      return `<span class="db-con-tag">${escHtml(r.tag || 'own')}</span>${escHtml(t.label)} ${escHtml(r.size)}${dot}${r.fillPct.toFixed(1)} %`
        + ` <span class="db-con-chip-s db-con-${escHtml(r.status)}">${escHtml(Conduit.statusLabel(r))}</span>`;
    }
    return '';
  },
  // Conduit fill is pure geometry on the way list, so it is recomputed here on
  // every edit and painted in place (focus survives). Returns the verdict map.
  _conduitCells(r) {
    if (!r || r.status === 'none') {
      return { n: '—', fill: '<span class="db-con-none">—</span>', check: '', auto: '' };
    }
    const w = Math.min(100, r.fillPct / (Conduit.LIMIT_PCT * 1.5) * 100);
    const fill = `<span class="db-con-bar" title="${escHtml(Conduit.tooltip(r))}"><i class="db-con-${escHtml(r.status)}" style="width:${w.toFixed(1)}%"></i><b></b></span>`
      + `<span class="db-con-pct">${r.fillPct.toFixed(1)} %</span>`;
    const lbl = escHtml(Conduit.statusLabel(r));
    const check = (r.status === 'over' && r.suggest)
      ? `<button type="button" class="db-con-chip-s db-con-over" data-con-apply="${escHtml(r.suggest)}" title="Use ${escHtml(r.suggest)} for this conduit">${lbl}</button>`
      : `<span class="db-con-chip-s db-con-${escHtml(r.status)}">${lbl}</span>`;
    return { n: String(r.n), fill, check, auto: r.auto ? `Auto · ${r.size}` : '' };
  },
  _paintConduit(comp) {
    if (!this.body) return;
    const board = comp || AppState.components.get(this.currentId);
    if (!board) return;
    const circuits = board.props.circuits || [];
    Conduit.syncGroups(circuits);
    this._conEval = Conduit.evaluate(circuits);
    this.body.querySelectorAll('#db-rows tr[data-idx]').forEach(tr => {
      const c = circuits[parseInt(tr.dataset.idx)];
      if (!c) return;
      // Tag/type/size edits reach every way in the conduit, so the controls are
      // brought in line in place — a full render() would reset the scroll.
      const res = this._conEval.get(c.id);
      const typeId = (res && res.type) || '';
      const tagIn = tr.querySelector('input[data-k="conduit_tag"]');
      if (tagIn && document.activeElement !== tagIn) tagIn.value = c.conduit_tag || '';
      const typeSel = tr.querySelector('select[data-k="conduit_type"]');
      if (typeSel) typeSel.value = typeId;
      const sizeSel = tr.querySelector('select[data-k="conduit_size"]');
      if (sizeSel) {
        if (sizeSel.dataset.type !== typeId) {
          sizeSel.dataset.type = typeId;
          sizeSel.innerHTML = '<option value="">Auto</option>'
            + Conduit.sizes(typeId).map(sz => `<option value="${sz}">${sz}</option>`).join('');
        }
        sizeSel.disabled = !typeId;
        sizeSel.value = Conduit.sizes(typeId).includes(c.conduit_size) ? c.conduit_size : '';
      }
      const cells = this._conduitCells(this._conEval.get(c.id));
      const set = (k, html) => { const el = tr.querySelector(`[data-con="${k}"]`); if (el) el.innerHTML = html; };
      set('n', cells.n); set('fill', cells.fill); set('check', cells.check);
      const sel = tr.querySelector('select[data-k="conduit_size"]');
      if (sel && sel.options[0]) sel.options[0].textContent = cells.auto || 'Auto';
    });
    this._paintSummaries(board);
    this._bindConduitApply(board);
  },
  _bindConduitApply(comp) {
    const circuits = comp.props.circuits || [];
    this.body.querySelectorAll('[data-con-apply]').forEach(btn => {
      btn.onclick = () => {
        const c = circuits[parseInt(btn.closest('tr').dataset.idx)];
        if (!c) return;
        const grp = Conduit.groups(circuits);
        const tag = String(c.conduit_tag || '').trim();
        const members = tag ? grp.get('tag:' + tag.toLowerCase()) : [c];
        for (const m of members) m.conduit_size = btn.dataset.conApply;
        this._paintConduit(comp);
        this._notifyEdited();
      };
    });
  },
  _paintSummaries(comp) {
    if (!this.body) return;
    const board = comp || AppState.components.get(this.currentId);
    if (!board) return;
    const circuits = board.props.circuits || [];
    this.body.querySelectorAll('#db-rows tr[data-idx]').forEach(tr => {
      const c = circuits[parseInt(tr.dataset.idx)];
      if (!c) return;
      tr.querySelectorAll('.db-grp-chip').forEach(btn => { btn.innerHTML = this._sumHtml(c, btn.dataset.grpOpen); });
    });
  },

  // Stable way id (EE-7). Mint from the shared plan sequence so plan-created
  // and schedule-created ways never collide; device circuit tags reference
  // this id, not the mutable way number.
  _wayId() {
    if (typeof PlanCircuits !== 'undefined' && PlanCircuits._genWayId) return PlanCircuits._genWayId();
    return 'w' + (AppState.planMarkup._seq++);
  },
  _ensureWayIds(comp) {
    if (!comp || !Array.isArray(comp.props.circuits)) return;
    for (const c of comp.props.circuits) if (!c.id) c.id = this._wayId();
  },
  // [P4] `Number(v) || fallback` treats a legitimately-stored 0 as absent —
  // unreachable via the UI (the PF input's min="0.05" prevents entering
  // exactly 0) but a project loaded from JSON/the API client can carry one.
  // Only lagging (positive) pf is modelled here — a way/board has no leading
  // mode to select, unlike an inverter's var_mode — so this only fixes the
  // absent-vs-zero ambiguity, it doesn't add signed-pf support.
  _pfOr(value, fallback) {
    const n = Number(value);
    return (value !== undefined && value !== null && value !== '' && !Number.isNaN(n)) ? n : fallback;
  },

  // A way's demand factor. 0 is a real value (a way switched off in this
  // schedule) and must stay 0 — `Number(df) || 1` read it as 1, so the board
  // roll-up, the auto-balance and Ib counted a way the circuit check
  // (db_circuit_check._way_current_a, [L4]) treats as carrying nothing.
  _dfOf(c) {
    return this._pfOr(c && c.demand_factor, 1);
  },

  // Lazy per-circuit power-factor migration for projects predating the PF
  // column: seed each way's pf from the board's existing power_factor so the
  // rollup reproduces the old board value byte-for-byte. Runs before the
  // open-time snapshot, so it never marks the project dirty on its own.
  _ensurePf(comp) {
    if (!comp || !Array.isArray(comp.props.circuits)) return;
    const fallback = this._pfOr(comp.props.power_factor, 0.85);
    for (const c of comp.props.circuits) {
      if (c.power_factor === undefined || c.power_factor === null || c.power_factor === '') {
        c.power_factor = fallback;
      }
    }
  },

  // What commit() diffs against the open-time copy so a read-only look at the
  // schedule doesn't clear results or push an undo snapshot. `circuits` covers
  // every per-way field (including ecc_mm2); the board-level install
  // conditions and Ze are edited in the Schedules workspace rail and must be
  // listed explicitly or those edits would never mark the project dirty. So
  // must `accessories` — edited by DBAccessories on both the grid and the
  // single-line view, and carrying no way of its own to ride in on.
  _committedFields(comp) {
    return {
      circuits: comp.props.circuits || [],
      accessories: comp.props.accessories || [],
      controls: comp.props.controls || null,
      board_diversity: comp.props.board_diversity ?? 1.0,
      el_ratings: comp.props.el_ratings || {},
      el_poles: comp.props.el_poles || null,
      breaker_set: comp.props.breaker_set || null,
      way_install: comp.props.way_install || null,
      ze_ohm: comp.props.ze_ohm ?? null,
      incoming_device: comp.props.incoming_device || '',
      ik_max_ka: comp.props.ik_max_ka ?? null,
      sections: comp.props.sections || null,
      segregation: comp.props.segregation || null,
    };
  },

  // Point the renderer at a container. Exactly one host may hold a populated
  // grid — render() emits fixed ids (#db-rows, #db-select-all, …), so the
  // outgoing host is cleared first.
  _setHost(el) {
    if (this.body && this.body !== el) this.body.innerHTML = '';
    this.body = el;
  },

  // Announce a model change the workspace can't see. Schedules listens for
  // `change` on its grid host, which covers cell edits — but a BUTTON-driven
  // mutation (bulk apply/delete, Auto Balance, Fill ECC, add/remove way, a
  // preset) fires no such event, so without this the verdict columns keep
  // showing a stale number and the idle commit is never scheduled.
  _notifyEdited() {
    if (typeof Schedules !== 'undefined' && Schedules._onGridEdit) {
      Schedules._onGridEdit();
    }
  },

  // Status-line messages. #status-info lives inside #app-container, which
  // switchWorkspace() hides — so in a workspace the message must go to that
  // workspace's own chip or it is written to an invisible element.
  _status(msg) {
    if (typeof Schedules !== 'undefined' && Schedules._status) {
      Schedules._status(msg);
      return;
    }
    const el = document.getElementById('status-info');
    if (el) el.textContent = msg;
  },

  // Begin an edit session on a board: lazy migrations + the diff baseline.
  _beginEdit(compId) {
    const comp = AppState.components.get(compId);
    if (!comp || comp.type !== 'distribution_board') return null;
    this.currentId = compId;
    this._selected = new Set();
    this._selAnchor = null;
    this._bulkDraft = {};
    if (!Array.isArray(comp.props.circuits)) comp.props.circuits = [];
    this._ensureWayIds(comp);   // lazy EE-7 migration for existing projects
    this._ensurePf(comp);       // lazy per-circuit PF migration for old projects
    // Sub-board feeders drawn on the SLD → linked feeder ways (marks the
    // project dirty itself when one changed, so it is saved, not diffed).
    if (typeof DBFeeders !== 'undefined') DBFeeders.syncAll();
    // Snapshot BEFORE render() (whose recompute() writes the derived props)
    this._rebaseline(comp);
    return comp;
  },

  // (Re)take the diff baseline. Called at the start of an edit session and
  // again after every commit, so the next diff is against the last commit
  // rather than against the session start.
  _rebaseline(comp) {
    this._openCommitted = JSON.stringify(this._committedFields(comp));
    this._openDerived = {};
    for (const k of this._DERIVED_KEYS) {
      this._openDerived[k] = comp.props[k] !== undefined
        ? JSON.parse(JSON.stringify(comp.props[k])) : undefined;
    }
  },

  // The one door to a board's circuit schedule: every entry point (properties
  // button, context menu, double-click, plan editor, phone) calls this.
  open(compId) {
    if (typeof Schedules !== 'undefined') Schedules.openBoard(compId);
  },

  // Render the grid into the Schedules workspace's grid host.
  openInline(compId, hostEl) {
    if (!hostEl) return;
    const comp = this._beginEdit(compId);
    if (!comp) { hostEl.innerHTML = ''; return; }
    this._setHost(hostEl);
    this.render();
  },

  // Write the current board's edits back into the model. Diff-aware and
  // idempotent — an unchanged board costs nothing, so a workspace may call
  // this as often as it likes (board switch, deactivate, idle, save).
  commit() {
    if (!this.currentId) return false;
    const comp = AppState.components.get(this.currentId);
    if (!comp) return false;
    const unchanged = this._openCommitted != null &&
      JSON.stringify(this._committedFields(comp)) === this._openCommitted;
    if (unchanged) {
      // Read-only visit: undo the derived-prop writes render()'s recompute()
      // made and skip the commit ritual entirely (no results cleared, no
      // dirty flag, no undo snapshot).
      if (this._openDerived) {
        for (const k of this._DERIVED_KEYS) {
          if (this._openDerived[k] === undefined) delete comp.props[k];
          else comp.props[k] = this._openDerived[k];
        }
      }
      return false;
    }
    this.recompute(comp);
    this._normalizeElRatings(comp);
    if (typeof DBFeeders !== 'undefined') DBFeeders.applySupply(comp);
    // A rating / curve / length typed on a linked feeder way goes onto the
    // drawn breaker and cable.
    if (typeof DBFeeders !== 'undefined') DBFeeders.pushBoard(comp);
    AppState.dirty = true;
    AppState.invalidateResults();
    if (typeof UndoManager !== 'undefined') UndoManager.snapshot();
    Canvas.render();
    if (typeof Properties !== 'undefined' && Properties.currentId === comp.id) {
      Properties.show(comp.id);
    }
    this._rebaseline(comp);
    return true;
  },

  // ── Derived lumped-load equivalents ────────────────────────────────
  // rated_kva  = total connected load
  // demand_factor = (Σ way VA × way DF × board diversity) / connected
  // power_factor = board-level PF, the diversified P/Q vector sum of each
  //   way's own power_factor (board_diversity scales P and Q alike, so it
  //   cancels out of the ratio)
  // phase_a/b/c_pct = share of DIVERSIFIED demand per phase (3P ways split /3)
  recompute(comp) {
    const circuits = comp.props.circuits || [];
    const boardDf = comp.props.board_diversity || 1.0;
    let connectedVa = 0;
    const phaseVa = { R: 0, W: 0, B: 0 };
    let demandVa = 0;
    let sumP = 0, sumQ = 0;   // diversified real / reactive VA for the PF rollup
    // A way with no pf yet (legacy project not opened in the editor) inherits
    // the board's current pf, so recompute reproduces the old board value.
    const pfFallback = this._pfOr(comp.props.power_factor, 0.85);
    for (const c of circuits) {
      const va = Number(c.load_va) || 0;
      const df = this._dfOf(c);
      connectedVa += va;
      const d = va * df;
      demandVa += d;
      const pf = Math.min(1, Math.max(0.05, this._pfOr(c.power_factor, pfFallback)));
      sumP += d * pf;
      sumQ += d * Math.sqrt(Math.max(0, 1 - pf * pf));
      if (wayIs3(c)) {
        phaseVa.R += d / 3; phaseVa.W += d / 3; phaseVa.B += d / 3;
      } else if (wayIsLL(c)) {
        // Line-to-line: the load current flows in both phases (S / V_LL each).
        const f = d / Math.sqrt(3);
        phaseVa[c.phase[0]] += f; phaseVa[c.phase[1]] += f;
      } else {
        phaseVa[c.phase || 'R'] = (phaseVa[c.phase || 'R'] || 0) + d;
      }
    }
    demandVa *= boardDf;

    comp.props.rated_kva = Math.round(connectedVa / 10) / 100;   // kVA, 2dp
    comp.props.demand_factor = connectedVa > 0
      ? Math.round((demandVa / connectedVa) * 10000) / 10000 : 1.0;
    // Board PF = ΣP / |ΣS|; leave the fallback prop untouched for a board with
    // no load so an empty/legacy board keeps its 0.85 default.
    const sMag = Math.hypot(sumP, sumQ);
    const boardPf = sMag > 0 ? Math.round((sumP / sMag) * 1000) / 1000 : null;
    if (boardPf !== null) comp.props.power_factor = boardPf;
    const phTotal = phaseVa.R + phaseVa.W + phaseVa.B;
    if (phTotal > 0) {
      comp.props.phase_a_pct = Math.round(phaseVa.R / phTotal * 10000) / 100;
      comp.props.phase_b_pct = Math.round(phaseVa.W / phTotal * 10000) / 100;
      comp.props.phase_c_pct = Math.round(phaseVa.B / phTotal * 10000) / 100;
    } else {
      comp.props.phase_a_pct = 33.33;
      comp.props.phase_b_pct = 33.33;
      comp.props.phase_c_pct = 33.34;
    }
    comp.props.phase_connection = '3P';
    // Exact figures for display (props round for the analyses)
    return {
      connectedKva: connectedVa / 1000, demandKva: demandVa / 1000, phaseVa,
      pf: boardPf !== null ? boardPf : this._pfOr(comp.props.power_factor, 0.85),
    };
  },

  // ── Standing earth leakage per EL group ────────────────────────────
  // Pure: sums each group's device leakage (way leakage_ma) plus the cable's
  // own insulation leakage, and resolves each group's effective IΔn without
  // touching props (so read-only schedule visits stay diff-clean).
  _leakageGroups(comp) {
    const stored = (comp.props.el_ratings && typeof comp.props.el_ratings === 'object')
      ? comp.props.el_ratings : {};
    const groups = new Map();
    let ungrouped = 0;
    for (const c of comp.props.circuits || []) {
      const ma = (Number(c.leakage_ma) || 0) +
        (Number(c.cable_m) || 0) * DB_CABLE_LEAK_MA_PER_M;
      const g = String(c.el_group || '').trim();
      if (!g) { ungrouped += ma; continue; }
      groups.set(g, (groups.get(g) || 0) + ma);
    }
    const ratings = {};
    for (const g of groups.keys()) {
      ratings[g] = Number(stored[g]) > 0 ? Number(stored[g]) : 30;
    }
    return { groups, ungrouped, ratings };
  },

  // Commit-time tidy-up: drop ratings for groups that no longer exist and
  // materialize the 30 mA default for groups that never had one set.
  _normalizeElRatings(comp) {
    const { ratings } = this._leakageGroups(comp);
    comp.props.el_ratings = ratings;
    if (comp.props.el_units && typeof comp.props.el_units === 'object') {
      for (const g of Object.keys(comp.props.el_units)) if (!(g in ratings)) delete comp.props.el_units[g];
      if (!Object.keys(comp.props.el_units).length) delete comp.props.el_units;
    }
    const poles = comp.props.el_poles;
    if (poles && typeof poles === 'object') {
      for (const g of Object.keys(poles)) if (!(g in ratings)) delete poles[g];
      if (!Object.keys(poles).length) delete comp.props.el_poles;
    }
  },

  // ── Earth-leakage units and phases ──────────────────────────────────
  // An EL group is one earth-leakage unit. '1P' = a single-phase (2-pole)
  // unit: every way in it sits on that unit's phase. '3P' = a 4-pole unit
  // feeding ways on all three phases. comp.props.el_poles holds a choice made
  // by hand; otherwise a group with a 3P way is 3-phase, else single-phase.
  _elGroupOf(c) { return String(c.el_group || '').trim(); },

  elPoles(comp, g) {
    const set = comp.props.el_poles && comp.props.el_poles[g];
    if (set === '1P' || set === '3P') return set;
    return (comp.props.circuits || []).some(c => this._elGroupOf(c) === g && wayIsMulti(c)) ? '3P' : '1P';
  },

  // ── EL units: parameters, and the switched-section rule ─────────────
  // A unit is a breaker or an isolator with an E/L trip block (drawn in line
  // on the group's feed). IΔn stays in el_ratings; everything else about the
  // unit is in comp.props.el_units[group]. Absent ⇒ a breaker, type A, instant.
  EL_STD_RATINGS_A: [16, 25, 32, 40, 63, 80, 100, 125, 160, 200, 250],

  elUnit(comp, g) {
    const u = (comp.props.el_units && comp.props.el_units[g]) || {};
    const ways = (comp.props.circuits || []).filter(c => this._elGroupOf(c) === g);
    const sum = ways.reduce((n, c) => n + (Number(c.breaker_a) || 0), 0);
    const derived = this.EL_STD_RATINGS_A.find(r => r >= sum) || this.EL_STD_RATINGS_A[this.EL_STD_RATINGS_A.length - 1];
    const idn = Number((comp.props.el_ratings || {})[g]);
    return {
      device: u.device === 'isolator' ? 'isolator' : 'breaker',
      rating_a: Number(u.rating_a) > 0 ? Number(u.rating_a) : derived,
      type: ['AC', 'A', 'F', 'B'].includes(u.type) ? u.type : 'A',
      delay: u.delay === 'S' ? 'S' : '',
      ka: Number(u.ka) > 0 ? Number(u.ka) : 6,
      curve: ['B', 'C', 'D'].includes(u.curve) ? u.curve : 'C',
      idn_ma: idn > 0 ? idn : 30,
      custom: u.custom === true,
      poles: this.elPoles(comp, g) === '3P' ? 4 : 2,
    };
  },

  setElUnit(comp, g, patch) {
    if (!comp.props.el_units || typeof comp.props.el_units !== 'object') comp.props.el_units = {};
    comp.props.el_units[g] = Object.assign({}, comp.props.el_units[g], patch);
  },

  // The switched section (contactor id) a way hangs from, '' when it is on the busbar.
  _elHub(comp, c) {
    const k = typeof DBControls !== 'undefined' ? DBControls.wayContactor(comp, c) : null;
    return k && k.arrangement === 'section' ? k.id : '';
  },

  // EL groups whose ways are not all inside one switched section or all outside
  // every one: [{ group, parts: [{ hub, tag, ways: ['14', …] }] }]. One unit
  // cannot sit both ahead of and after a contactor.
  elStraddles(comp) {
    const by = new Map();
    for (const c of comp.props.circuits || []) {
      const g = this._elGroupOf(c);
      if (!g) continue;
      const hub = this._elHub(comp, c);
      if (!by.has(g)) by.set(g, new Map());
      const parts = by.get(g);
      if (!parts.has(hub)) parts.set(hub, []);
      parts.get(hub).push(String(c.way ?? ''));
    }
    const out = [];
    for (const [group, parts] of by) {
      if (parts.size < 2) continue;
      out.push({ group, parts: [...parts].map(([hub, ways]) => {
        const k = hub && typeof DBControls !== 'undefined' ? DBControls.contactor(comp, hub) : null;
        return { hub, tag: k ? k.tag : '', ways };
      }) });
    }
    return out;
  },

  _straddleText(st) {
    const where = (p) => (p.hub ? `inside switched section ${p.tag}` : 'on the busbar');
    return `EL group ${st.group} cannot be ${st.parts.map(p => `${where(p)} (way ${p.ways.join(', ')})`).join(' and ')}: an earth-leakage unit sits wholly inside one switched section or wholly outside them.`;
  },

  // Would setting `patch` on way `c` leave one of its EL groups across a contactor?
  // Returns the message, or '' when fine. The board is not touched.
  _elBlockMsg(comp, c, patch) {
    const fake = { props: Object.assign({}, comp.props, {
      circuits: (comp.props.circuits || []).map(o => (o === c ? Object.assign({}, o, patch) : o)) }) };
    const g = this._elGroupOf(Object.assign({}, c, patch));
    if (!g) return '';
    const st = this.elStraddles(fake).find(x => x.group === g);
    return st ? this._straddleText(st) : '';
  },

  // Put every single-phase way of each single-phase EL group on one phase.
  // `pinned` (group → phase) wins; otherwise the phase most of the group's
  // ways NOT in `changed` (way ids just edited) are on, so a way that joins
  // a group takes the group's phase rather than dragging the group to its own.
  _syncElPhases(comp, pinned, changed) {
    const by = new Map();
    for (const c of comp.props.circuits || []) {
      const g = this._elGroupOf(c);
      if (!g || wayIsMulti(c)) continue;
      if (!by.has(g)) by.set(g, []);
      by.get(g).push(c);
    }
    let moved = 0;
    for (const [g, ways] of by) {
      if (this.elPoles(comp, g) !== '1P') continue;
      let ph = pinned && pinned.get(g);
      if (!ph) {
        const count = (list) => {
          const n = {};
          for (const c of list) if (/^[RWB]$/.test(c.phase)) n[c.phase] = (n[c.phase] || 0) + 1;
          return Object.keys(n).sort((a, b) => n[b] - n[a])[0];
        };
        ph = count(ways.filter(c => !(changed && changed.has(c.id)))) || count(ways);
      }
      if (!ph) continue;
      for (const c of ways) {
        if (c.phase === ph) continue;
        c.phase = ph;
        if (Number(c.plan_qty) > 0) c._polesManual = true;
        moved++;
      }
    }
    return moved;
  },

  // ── ECC (earth continuity conductor) ────────────────────────────────
  // IEC 60364-5-54 Table 54.7 / SANS 10142-1 selection rule, rounded up to a
  // preferred size. Mirrors ecc_required_mm2() in db_circuit_check.py — the
  // frontend copy exists so the "Fill ECC" button and the blank-cell
  // placeholder work without a round trip.
  eccRequiredMm2(phaseMm2) {
    const s = Number(phaseMm2);
    if (!(s > 0)) return null;
    const required = s <= 16 ? s : (s <= 35 ? 16 : s / 2);
    const sizes = (typeof IEC_STANDARD_SIZES !== 'undefined')
      ? IEC_STANDARD_SIZES : [1.5, 2.5, 4, 6, 10, 16, 25, 35, 50, 70, 95, 120, 150, 185, 240, 300, 400];
    for (const size of sizes) if (size >= required - 1e-9) return size;
    return null;
  },

  // Set the table minimum on every way that has no ECC yet. Deliberately a
  // BUTTON, not an on-load migration: writing props on open would break the
  // read-only-visit guarantee that keeps a browse from dirtying the project.
  fillEcc(comp) {
    let n = 0;
    for (const c of (comp.props.circuits || [])) {
      if (c.ecc_mm2 != null && c.ecc_mm2 !== '' && Number(c.ecc_mm2) > 0) continue;
      const flexible = comp.props.way_install?.standard !== 'iec' && c.ecc_construction === 'flexible';
      const req = flexible ? Number(c.cable_mm2) : this.eccRequiredMm2(c.cable_mm2);
      if (Number.isFinite(req) && req > 0) { c.ecc_mm2 = req; n++; }
    }
    return n;
  },

  // Board-level protection inputs for the mini TCC: the incoming breaker and a
  // declared maximum fault level. Written only when changed, so merely opening
  // a board never dirties it (commit() diffs both).
  _bindProtStrip(comp) {
    const dev = this.body.querySelector('#db-incoming-dev');
    const ik = this.body.querySelector('#db-ik-max');
    if (!dev || !ik) return;
    dev.addEventListener('change', () => {
      comp.props.incoming_device = dev.value;
      const sum = this.body.querySelector('details[data-side="prot"] > summary > em');
      if (sum) sum.textContent = dev.value ? dev.options[dev.selectedIndex].textContent : 'No incoming device';
      this._paintResults();
      this._notifyEdited();
    });
    ik.addEventListener('change', () => {
      const v = parseFloat(ik.value);
      comp.props.ik_max_ka = v > 0 ? v : null;
      this._notifyEdited();
    });
    this._paintProtNote(comp);
  },

  _paintProtNote(comp) {
    const el = this.body && this.body.querySelector('#db-ik-basis');
    if (!el) return;
    const r = DbCoord._boardResult(comp.id);
    const basis = { declared: 'entered', thevenin: 'from the SLD network', chained: 'feeding board less feeder cable' };
    el.textContent = r && r.ik3_max_a
      ? `Ik max ${DbCoord.fmtA(r.ik3_max_a)} (${basis[r.ik3_basis] || r.ik3_basis})`
      : 'Run the circuit check for the fault level';
  },

  // ── Backend circuit check ───────────────────────────────────────────
  // One call covers every board in the project, so the workspace's board rail
  // and the current grid are populated together.
  async runCheck() {
    if (this._checkInFlight) { this._checkQueued = true; return; }
    this._checkInFlight = true;
    this._status('Checking circuits…');
    try {
      if (typeof DBFeeders !== 'undefined') DBFeeders.syncAll();
      const res = await API.runDbCircuitCheck();
      AppState.dbCheckResults = res;
      this.syncResults();
      this._paintResults();
      if (typeof Schedules !== 'undefined' && Schedules._active) Schedules.render();
      const s = res.summary || {};
      this._status(`Circuit check: ${s.pass || 0} pass · ${s.warn || 0} warn · `
        + `${s.fail || 0} fail · ${s.info || 0} not evaluated (${s.ways || 0} ways).`);
    } catch (err) {
      this._status(`Circuit check failed: ${err.message}`);
      if (typeof UI !== 'undefined' && UI.toast) UI.toast(`Circuit check failed: ${err.message}`, 'error');
    } finally {
      this._checkInFlight = false;
      if (this._checkQueued) { this._checkQueued = false; this.runCheck(); }
    }
  },

  // Reassign 1P ways across R/W/B for best balance (largest-first greedy),
  // section by section (each section can have its own supply). 3P ways are
  // inherently balanced and left untouched.
  //
  // Earth leakage: a single-phase EL unit can only feed ways on its own
  // phase, so balancing ways one by one would scatter a group over three
  // phases. Instead the EL-protected ways are balanced first, among
  // themselves, so each phase carries a fair share of them; the ways with no
  // EL group then fill in around them. The single-phase EL groups are then
  // rebuilt from the result — one unit per phase per rated IΔn, split again
  // when its standing leakage would pass 30 % of IΔn. 3-phase (4-pole) groups
  // keep their name; their ways move like any other.
  // Returns the number of ways placed; this._balanceNote describes the result.
  autoBalance(comp) {
    const circuits = comp.props.circuits || [];
    const singles = circuits.filter(c => !wayIsMulti(c));
    const vaOf = (c) => (Number(c.load_va) || 0) * this._dfOf(c);
    const leakOf = (c) => (Number(c.leakage_ma) || 0) + (Number(c.cable_m) || 0) * DB_CABLE_LEAK_MA_PER_M;
    const ratings = (comp.props.el_ratings && typeof comp.props.el_ratings === 'object') ? comp.props.el_ratings : {};
    const idnOf = (g) => (Number(ratings[g]) > 0 ? Number(ratings[g]) : 30);
    const sectioned = typeof DBSections !== 'undefined' && DBSections.has(comp);
    const secOf = (c) => (sectioned ? DBSections.of(comp, c) : null);
    const only = typeof DBFeeders !== 'undefined' ? DBFeeders.supplyPhase(comp) : '';   // a single-phase board has one phase to use
    const oneP = new Set();
    for (const c of singles) { const g = this._elGroupOf(c); if (g && this.elPoles(comp, g) === '1P') oneP.add(g); }

    const bySec = new Map();
    for (const c of singles) {
      const sec = secOf(c);
      const key = sec ? sec.id : '';
      if (!bySec.has(key)) bySec.set(key, { sec, ways: [] });
      bySec.get(key).ways.push(c);
    }

    const units = [];
    const taken = new Set(Object.keys(ratings).filter(g => !oneP.has(g)));
    for (const { sec, ways } of bySec.values()) {
      const totals = { R: 0, W: 0, B: 0 };
      const place = (list) => {
        for (const c of [...list].sort((x, y) => vaOf(y) - vaOf(x))) {
          const ph = only || Object.keys(totals).reduce((min, p) => (totals[p] < totals[min] ? p : min), 'R');
          c.phase = ph;
          if (Number(c.plan_qty) > 0) c._polesManual = true;
          totals[ph] += vaOf(c);
        }
      };
      place(ways.filter(c => this._elGroupOf(c)));
      place(ways.filter(c => !this._elGroupOf(c)));

      // Rebuild the single-phase EL units from where their ways landed.
      const need = ways.filter(c => oneP.has(this._elGroupOf(c)));
      const buckets = new Map();
      for (const c of need) {
        const idn = idnOf(this._elGroupOf(c));
        const key = c.phase + '|' + idn;
        if (!buckets.has(key)) buckets.set(key, { phase: c.phase, idn, ways: [] });
        buckets.get(key).ways.push(c);
      }
      const phaseRatings = {};
      for (const bk of buckets.values()) (phaseRatings[bk.phase] = phaseRatings[bk.phase] || new Set()).add(bk.idn);
      for (const bk of [...buckets.values()].sort((x, y) => 'RWB'.indexOf(x.phase) - 'RWB'.indexOf(y.phase) || x.idn - y.idn)) {
        // First-fit decreasing on standing leakage: as few units as the limit allows.
        const limit = bk.idn * DB_EL_STANDING_LIMIT;
        const bins = [];
        for (const c of [...bk.ways].sort((x, y) => leakOf(y) - leakOf(x))) {
          const bin = bins.find(b => b.ma + leakOf(c) <= limit) || (bins.push({ ma: 0, ways: [] }), bins[bins.length - 1]);
          bin.ma += leakOf(c); bin.ways.push(c);
        }
        bins.forEach((bin, i) => {
          const tags = [sec && (sec.prefix || sec.name), phaseRatings[bk.phase].size > 1 ? `${bk.idn} mA` : ''].filter(Boolean);
          let name = `EL-${bk.phase}${bins.length > 1 ? i + 1 : ''}${tags.length ? ` (${tags.join(', ')})` : ''}`;
          for (let n = 2; taken.has(name); n++) name = `EL-${bk.phase}${bins.length > 1 ? i + 1 : ''}.${n}${tags.length ? ` (${tags.join(', ')})` : ''}`;
          taken.add(name);
          for (const c of bin.ways) c.el_group = name;
          units.push({ name, phase: bk.phase, idn: bk.idn, ways: bin.ways.length, ma: bin.ma, limit });
        });
      }
    }

    // Ratings for the new unit names; the old single-phase names are gone.
    if (units.length || oneP.size) {
      const next = {};
      for (const [g, v] of Object.entries(ratings)) if (!oneP.has(g)) next[g] = v;
      for (const u of units) next[u.name] = u.idn;
      comp.props.el_ratings = next;
      if (comp.props.el_poles) {
        for (const g of oneP) delete comp.props.el_poles[g];
        if (!Object.keys(comp.props.el_poles).length) delete comp.props.el_poles;
      }
    }
    this._balanceNote = units.length
      ? ` Earth leakage regrouped: ${units.map(u => `${u.name} (${u.ways} way${u.ways === 1 ? '' : 's'})`).join(', ')}.`
      : '';
    return singles.length;
  },

  // ── Blank way factory ───────────────────────────────────────────────
  // The single definition of "a new empty way". This literal used to be
  // duplicated at five sites (add-row, Enter-on-last-row, paste-append,
  // PlanCircuits._newWay, PlanSync._ensureFeederCircuit) and had already
  // drifted apart — the plan-sync copy omitted power_factor entirely. Every
  // site now calls this so a new field only has to be added once.
  // ecc_mm2 is intentionally left null: "as required by Table 54.7", which
  // the check engine resolves. Writing a concrete default here would be an
  // unrequested opinion about the installation.
  newWay(index, overrides) {
    const i = Number(index) || 0;
    return Object.assign({
      id: this._wayId(),
      way: String(i + 1),
      description: '',
      poles: '1P',
      phase: ['R', 'W', 'B'][i % 3],
      breaker_a: 20,
      curve: 'C',
      el_group: '',
      cable_mm2: 2.5,
      ecc_mm2: null,
      cable_m: 10,
      load_va: 0,
      demand_factor: 1,
      power_factor: 0.9,
      leakage_ma: 0,
    }, overrides || {});
  },

  // Ways shown in the grid: those of the active section tab, else all.
  _visibleWays(comp) {
    const circuits = comp.props.circuits || [];
    const act = DBSections.has(comp) ? (DBSections._active[comp.id] || '') : '';
    return act ? circuits.filter(c => (DBSections.of(comp, c) || {}).id === act) : circuits;
  },

  // Section + way number for a way added while the grid is on a section tab.
  _sectionOverrides(comp) {
    const sec = DBSections.target(comp);
    if (!sec) return {};
    return { section: sec.id, way: DBSections.nextWayNumber(comp, sec) };
  },

  // ── Default load presets ────────────────────────────────────────────
  // Look up a preset from the DB_LOAD_TYPES library (constants.js).
  _loadType(key) {
    return (typeof DB_LOAD_TYPES !== 'undefined')
      ? DB_LOAD_TYPES.find(t => t.key === key) : null;
  },

  // Human description for a preset way, e.g. "Lighting — 10 points".
  _describeLoad(t, count) {
    if (!t.va) return t.label;                       // Spare / zero-load way
    if (count > 1) return `${t.label} — ${count} ${t.unit}s`;
    return t.label;
  },

  // Build a circuit (way) object from a preset and a unit count. `idx` is the
  // position it will occupy — used for the way number and R/W/B round-robin.
  _makeCircuit(t, count, idx) {
    const n = Math.max(1, Math.round(count) || 1);
    const is3P = t.poles === '3P';
    return this.newWay(idx, {
      description: this._describeLoad(t, n),
      poles: t.poles,
      phase: is3P ? 'RWB' : ['R', 'W', 'B'][idx % 3],
      breaker_a: t.breaker_a,
      curve: t.curve,
      cable_mm2: t.cable_mm2,
      ecc_mm2: t.ecc_mm2 ?? null,
      load_va: t.va * n,
      demand_factor: t.df,
      power_factor: t.pf ?? 0.9,
      leakage_ma: Math.round((t.leak_ma || 0) * n * 100) / 100,
    });
  },

  // Append `repeat` circuits of `key`, each carrying `count` units, then
  // re-render and report what was added.
  addLoad(key, count, repeat = 1) {
    const comp = AppState.components.get(this.currentId);
    if (!comp) return;
    const t = this._loadType(key);
    if (!t) return;
    const circuits = comp.props.circuits;
    const n = Math.max(1, Math.round(repeat) || 1);
    for (let i = 0; i < n; i++) {
      const w = Object.assign(this._makeCircuit(t, count, circuits.length), this._sectionOverrides(comp));
      BreakerSet.fillNew(comp, w);
      circuits.push(w);
    }
    this.render();
    this._notifyEdited();
    const units = Math.max(1, Math.round(count) || 1);
    this._status(n > 1
      ? `Added ${n} ${t.label.toLowerCase()} circuit(s).`
      : `Added ${t.label.toLowerCase()} way (${units} ${t.unit}${units === 1 ? '' : 's'}).`);
  },

  // ── Board incomer current (EE-16) ──
  // A board whose every way is single-phase draws its heaviest-phase load at
  // 230 V, not the √3·400 V three-phase figure; a mixed/3-phase board reports
  // the 3φ current plus the worst-phase current so imbalance is visible.
  _allSinglePhase(comp) {
    const cc = comp.props.circuits || [];
    return cc.length > 0 && cc.every(c => !wayIsMulti(c));
  },
  _ampsLabel(comp, totals) {
    const vll = this._boardVll(comp);
    const vph = vll / Math.sqrt(3);
    const ph = totals.phaseVa;
    if (typeof DBFeeders !== 'undefined' && DBFeeders.supplyPhase(comp)) return `${(totals.demandKva * 1000 / vph).toFixed(1)} A @ ${Math.round(vph)} V, single phase`;
    const worstA = vph > 0 ? (Math.max(ph.R, ph.W, ph.B)) / vph : 0;
    if (this._allSinglePhase(comp)) return `${worstA.toFixed(1)} A @ ${Math.round(vph)} V`;
    const a3 = vll > 0 ? (totals.demandKva * 1000) / (Math.sqrt(3) * vll) : 0;
    return `${a3.toFixed(1)} A 3φ · worst phase ${worstA.toFixed(1)} A`;
  },

  // ── Way currents ────────────────────────────────────────────────────
  // The board's own nominal line-to-line volts. Every way current is referred
  // to this, not a hard-coded 230/400 pair — the backend twin
  // (db_circuit_check._way_current_a) has always done so, and a 525 V or
  // 380 V board otherwise gets client-side warnings on a different threshold
  // than the engine verdict sitting next to them.
  _boardVll(comp) {
    return (Number(comp && comp.props.voltage_kv) || 0.4) * 1000;
  },

  // Volts this way is connected across (current = VA / this): 3P / 4P → √3·V_LL,
  // two phases line-to-line → V_LL, phase-neutral (1P, 2P L+N) → V_LL/√3.
  _wayVoltage(c, vll) {
    if (wayIsLL(c)) return vll;
    return wayIs3(c) ? Math.sqrt(3) * vll : vll / Math.sqrt(3);
  },

  // Poles dropdown → the way's poles + a phase that fits. val: '1P' | '2P' (L+N) |
  // '2PLL' (two phases) | '3P' | '4P'.
  _applyPoles(c, val) {
    const single = ['R', 'W', 'B'].includes(c.phase) ? c.phase : (wayIsLL(c) ? c.phase[0] : 'R');
    if (val === '3P' || val === '4P') { c.poles = val; c.phase = 'RWB'; }
    else if (val === '2PLL') { c.poles = '2P'; c.phase = { R: 'RW', W: 'WB', B: 'BR' }[single]; }
    else { c.poles = val === '2P' ? '2P' : '1P'; c.phase = single; }
  },

  // Poles / phase text typed, pasted or imported → { poles, phase }. Accepts 1P–4P,
  // 'L-L' / 'LL', phase letters R W B, a pair (R-W, W/B, BR …) or RWB.
  _parsePolesPhase(polesRaw, phaseRaw) {
    const pr = String(polesRaw || '').toUpperCase(), ph = String(phaseRaw || '').toUpperCase().replace(/[\s\-–—\/+]/g, '');
    let n = parseInt((pr.match(/[1-4]/) || [])[0], 10);
    const norm = (a, b) => ({ RW: 'RW', WR: 'RW', WB: 'WB', BW: 'WB', BR: 'BR', RB: 'BR' }[a + b]);
    const pair = ph.length === 2 && ph[0] !== ph[1] && /^[RWB]{2}$/.test(ph) ? norm(ph[0], ph[1]) : null;
    if (ph === 'RWB' || ph === 'RWBN') n = n >= 3 ? n : 3;
    if (!n) n = (pair || /L\s*-?\s*L/.test(pr)) ? 2 : 1;
    if (n >= 3) return { poles: n + 'P', phase: 'RWB' };
    if (n === 2 && (pair || /L\s*-?\s*L/.test(pr))) return { poles: '2P', phase: pair || 'RW' };
    return { poles: n + 'P', phase: ['R', 'W', 'B'].includes(ph[0]) ? ph[0] : 'R' };
  },

  // FLA — connected full-load current, WITHOUT the demand factor. This is the
  // current the way actually draws with everything on it running, and what an
  // electrician means by "FLA". The diversified design current Ib (below) is
  // the smaller figure the cable/breaker coordination check is graded against.
  _wayFlaA(c, vll) {
    const va = Number(c.load_va) || 0;
    const v = this._wayVoltage(c, vll);
    let a = v > 0 ? va / v : 0;
    // A feeder way carries the downstream board's demand (set by the plan sync).
    if (c.type === 'feeder_db') a = Math.max(a, Number(c.downstream_a) || 0);
    return a;
  },

  // Diversified design current Ib — mirrors db_circuit_check._way_current_a().
  _wayCurrentA(c, vll) {
    const va = (Number(c.load_va) || 0) * this._dfOf(c);
    const v = this._wayVoltage(c, vll);
    let a = (va && v > 0) ? va / v : 0;
    if (c.type === 'feeder_db') a = Math.max(a, Number(c.downstream_a) || 0);
    return a;
  },

  // Base (undegraded) ampacity for a bare cable_mm2 size, looked up against
  // the Cu/PVC LV general-wiring table (the standard already referenced by
  // the socket-circuit minimum-size rule below) — no grouping/ambient/burial
  // derating, that's the job of the dedicated cable_sizing engine for an
  // explicit cable component. Exact size match, else the next size up;
  // never credit a smaller table entry.
  _cableAmpacityA(mm2) {
    const sz = Number(mm2);
    if (!sz || typeof STANDARD_CABLES === 'undefined') return null;
    // Armoured multicore only: the one library also holds T+E / Surfix wiring
    // of the same sizes, which would otherwise shadow these ratings.
    const lv = STANDARD_CABLES.filter(c => c.conductor === 'Cu' && c.insulation === 'PVC' && !(c.voltage_kv > 1)
      && (c.construction || 'armoured') === 'armoured');
    const exact = lv.find(c => c.size_mm2 === sz);
    if (exact) return exact.rated_amps;
    const larger = lv.filter(c => c.size_mm2 > sz).sort((a, b) => a.size_mm2 - b.size_mm2)[0];
    return larger ? larger.rated_amps : null;
  },

  // Overload / undersize warnings (EE-8, EE-9): way current vs breaker,
  // socket-way conductor vs SANS 10142-1 minimum, feeder demand vs breaker,
  // cable ampacity vs breaker (Iz ≥ In per SANS 10142-1 / IEC 60364-433).
  //
  // These are the INSTANT, client-side checks — they keep working while the
  // backend result is pending or stale. `hasBackendRow` suppresses the two
  // that the db-circuit-check engine states more accurately (it derates the
  // ampacity; this lookup does not), so the tooltip doesn't say the same
  // thing twice with two different numbers.
  _wayWarnings(c, hasBackendRow = false, vll = 400) {
    const w = [];
    const br = Number(c.breaker_a) || 0;
    const isFeeder = c.type === 'feeder_db';
    const I = this._wayCurrentA(c, vll);
    // A feeder way's overload is reported by the more specific downstream
    // message below — _wayCurrentA folds downstream_a in, so emitting both
    // would say the same thing twice.
    if (!hasBackendRow && !isFeeder && br && I > br + 1e-6) {
      w.push(`Load current ${I.toFixed(1)} A exceeds the ${br} A breaker`);
    }
    const isSocket = /socket/i.test(c.description || '');
    if (isSocket && Number(c.cable_mm2) > 0 && Number(c.cable_mm2) < 2.5) {
      w.push('Socket circuit cable < 2.5 mm² (SANS 10142-1)');
    }
    if (!hasBackendRow) {
      const ampacity = this._cableAmpacityA(c.cable_mm2);
      if (ampacity != null && br > ampacity + 1e-6) {
        w.push(`${c.cable_mm2} mm² cable (Iz ≈ ${ampacity} A, undegraded) undersized for the ${br} A breaker — SANS 10142-1 Iz ≥ In`);
      }
    }
    if (isFeeder && Number(c.downstream_a) > 0 && br && c.downstream_a > br + 1e-6) {
      w.push(`Downstream demand ${Number(c.downstream_a).toFixed(1)} A exceeds the ${br} A feeder breaker`);
    }
    return w;
  },

  _wayPins(c) {
    const p = [];
    if (c._manualLoadOverride) p.push('load');
    if (c._cableManual) p.push('length');
    if (c._nameOverride) p.push('description');
    if (c._polesManual) p.push('poles/phase');
    return p;
  },

  // ── Backend check results ───────────────────────────────────────────
  // AppState.dbCheckResults is the authority; _resIndex is a lookup rebuilt
  // from it. Keyed on the stable way id, never the row index, because sorting
  // by way number reorders the array under us — and on the board too: a way
  // id is unique only within its board, so a bare-id key painted another
  // board's verdict onto this row.
  _resKey(boardId, wayId) { return `${boardId}|${wayId}`; },
  syncResults() {
    const res = (typeof AppState !== 'undefined') ? AppState.dbCheckResults : null;
    this._resIndex = (res && Array.isArray(res.ways))
      ? new Map(res.ways.filter(w => w.way_id).map(w => [this._resKey(w.board_id, w.way_id), w]))
      : null;
    return this._resIndex;
  },

  // ── "How was this calculated" — every step of one way's check, with the
  // backend's own intermediate values (row.calc) substituted into each
  // formula. Opened by clicking an Iz / %VD / ECC result cell.
  showCalc(wayId, focus) {
    const comp = AppState.components.get(this.currentId);
    const way = comp && (comp.props.circuits || []).find(c => c.id === wayId);
    const row = way ? this._resultFor(way) : null;
    if (!row || !row.calc) {
      if (typeof UI !== 'undefined' && UI.toast) UI.toast('Run "Check circuits" first — the calculation comes from its result.', 'info');
      return;
    }
    const k = row.calc;
    const n = (v, d = 2) => (v == null || !isFinite(v)) ? '—' : Number(v).toFixed(d);
    const g = v => (v == null ? '—' : String(+Number(v).toPrecision(6)));
    const ST = { pass: '✓ Pass', warn: '⚠ Check', fail: '✗ Fail', info: 'ℹ Info' };
    const badge = s => `<span class="db-res st-${s || 'none'}" style="float:right;">${ST[s] || ''}</span>`;
    const step = (id, title, status, formula, msg) => `
      <div class="calc-step db-calc-${id}">
        <div class="calc-step-title">${escHtml(title)}${badge(status)}</div>
        <div class="calc-formula">${escHtml(formula)}</div>
        ${msg ? `<div class="calc-result">${escHtml(msg)}</div>` : ''}
      </div>`;
    const u = k.is_3p ? k.v_ll : k.v_ph;
    const L = (k.length_m || 0) / 1000;

    // 1. Design current
    let ib = k.is_3p
      ? `Ib = S × DF / (√3 × U) = ${g(k.load_va)} × ${g(k.demand_factor)} / (√3 × ${n(k.v_ll, 1)})`
      : `Ib = S × DF / U0 = ${g(k.load_va)} × ${g(k.demand_factor)} / ${n(k.v_ph, 1)}`;
    ib += `\n   = ${n(k.feeder ? (k.load_va * k.demand_factor) / (k.is_3p ? Math.sqrt(3) * k.v_ll : k.v_ph) : row.ib_a)} A`;
    if (k.feeder) ib += `\nFeeder to a sub-board: Ib = max(that, downstream demand ${n(k.downstream_a)} A) = ${n(row.ib_a)} A`;
    ib += `\n\nU0 = U / √3 = ${n(k.v_ll, 1)} / √3 = ${n(k.v_ph, 1)} V  (board voltage)`;

    // 2. Iz and coordination
    const fac = [`temperature ${k.ambient_c} °C ${k.environment || ''}: × ${n(k.f_temp, 2)}`,
      `grouping (${k.circuits} circuit${k.circuits === 1 ? '' : 's'}, ${k.grouping || ''}): × ${n(k.f_group, 2)}`];
    if (k.environment === 'ground' && k.soil_kmw != null) fac.push(`soil ${k.soil_kmw} K·m/W: × ${n(k.f_soil, 2)}`);
    const iz = `Tabulated Iz (IEC 60364-5-52, method ${k.method}, ${k.conductor}/${k.insulation},
  ${k.loaded} loaded conductors, ${g(row.cable_mm2)} mm²) = ${g(row.iz_base_a)} A
Derating:
  ${fac.join('\n  ')}
Iz = ${g(row.iz_base_a)} × ${n(row.derating_factor, 3)} = ${n(row.iz_derated_a, 1)} A

IEC 60364-4-43 §433.1:  Ib ≤ In ≤ Iz
  ${n(row.ib_a)} A ≤ ${g(row.in_a)} A ≤ ${n(row.iz_derated_a, 1)} A`;

    // 3. Voltage drop
    let vd;
    if (row.vd_pct == null) vd = 'Not evaluated — cable size or board voltage missing.';
    else {
      const r20 = k.r_hot_per_km / (k.r_temp_factor || 1);
      vd = `R = R20 × temperature factor = ${n(r20, 3)} × ${n(k.r_temp_factor, 3)} = ${n(k.r_hot_per_km, 3)} Ω/km  (${k.insulation} operating temp.)
X = ${n(k.x_per_km, 3)} Ω/km    cos φ = ${n(k.pf, 2)}   sin φ = ${n(k.sin_phi, 3)}
Z = R·cos φ + X·sin φ = ${n(k.r_hot_per_km, 3)} × ${n(k.pf, 2)} + ${n(k.x_per_km, 3)} × ${n(k.sin_phi, 3)} = ${n(k.z_eff_per_km, 4)} Ω/km

` + (k.is_3p
        ? `ΔU = √3 × Ib × L × Z = √3 × ${n(row.ib_a)} × ${g(L)} km × ${n(k.z_eff_per_km, 4)} = ${n(row.vd_v, 3)} V
ΔU% = ΔU / U × 100 = ${n(row.vd_v, 3)} / ${n(k.v_ll, 1)} × 100 = ${n(row.vd_pct, 3)} %`
        : `ΔU = 2 × Ib × L × Z = 2 × ${n(row.ib_a)} × ${g(L)} km × ${n(k.z_eff_per_km, 4)} = ${n(row.vd_v, 3)} V   (phase + neutral)
ΔU% = ΔU / U0 × 100 = ${n(row.vd_v, 3)} / ${n(row.vd_base_v, 1)} × 100 = ${n(row.vd_pct, 3)} %`);
      vd += row.vd_upstream_pct != null
        ? `\n\nUpstream (load flow, origin '${row.vd_origin || '—'}' → this board) = ${n(row.vd_upstream_pct, 3)} %
Total = ${n(row.vd_pct, 3)} + ${n(row.vd_upstream_pct, 3)} = ${n(row.vd_total_pct, 3)} %`
        : `\n\nUpstream drop not included — no load-flow voltage for this board (run Load Flow, or wire the board on the SLD).`;
      const vdLimitNote = row.standard === 'sans'
        ? 'SANS 10142-1 6.2.7.1'
        : `${k.supply} supply — IEC 60364-5-52 Table G.52.1`;
      vd += `\nLimit: ${n(row.vd_limit_pct, 1)} % (${k.lighting ? 'lighting' : 'other uses'}, ${vdLimitNote})`;
    }

    // 4. Earth-fault loop
    let zs;
    if (row.zs_ohm == null) zs = row.zs_message || 'Not evaluated.';
    else {
      zs = `Ze = ${n(k.z_supply_r, 4)} + j${n(k.z_supply_x, 4)} Ω  (${({ thevenin: 'from the network, IEC 60909 minimum basis', declared: 'entered Ze', chained: 'feeding board Ze + feeder cable', request_default: 'default Ze' })[row.z_supply_basis] || row.z_supply_basis})
R1 = R × L = ${n(k.r_hot_per_km, 3)} × ${g(L)} = ${n(row.r_phase_ohm, 4)} Ω
R2 = R_ecc × L = ${n(k.r_ecc_per_km, 3)} × ${g(L)} = ${n(row.r_ecc_ohm, 4)} Ω  (ECC ${g(k.ecc_effective_mm2)} mm²${row.ecc_assumed_mm2 != null ? ', assumed' : ''})
Zs = |Ze + R1 + R2| = |${n(k.zs_r, 4)} + j${n(k.zs_x, 4)}| = ${n(row.zs_ohm, 4)} Ω

If = c_min × U0 / Zs = ${k.c_min} × ${n(k.v_ph, 1)} / ${n(row.zs_ohm, 4)} = ${n(row.ief_a, 0)} A
Ia = ${g(row.ia_multiple)} × In = ${g(row.ia_multiple)} × ${g(row.in_a)} = ${n(row.ia_a, 0)} A  (${row.curve} curve, top of the IEC 60898-1 band)
Magnetic trip: If ${row.ief_a >= row.ia_a ? '≥' : '<'} Ia  →  disconnection limit ${row.disconnect_limit_s} s (IEC 60364-4-41 Table 41.1)`;
      if (k.idn_ma && k.zs_rcd_max_ohm != null) zs += `\nRCD: ${g(k.idn_ma)} mA on group '${k.el_group}': Zs ≤ ${n(k.u_lim_v, 0)} V / IΔn = ${n(k.zs_rcd_max_ohm, 1)} Ω`;
      if (k.declared_time_s) zs += `\nDeclared disconnection time ${g(k.declared_time_s)} s (manufacturer's curve)`;
      zs += `\nEarthing system: ${row.earthing_system}`;
    }

    // 5. ECC
    const s = Number(row.cable_mm2) || 0;
    let ecc;
    if (row.standard === 'sans') {
      const cons = row.ecc_construction || 'unknown';
      ecc = `SANS 10142-1 6.12.1.1 — construction: ${cons}`;
      if (cons === 'separate') ecc += `\nTable 6.25 minimum: ${g(row.ecc_required_mm2)} mm² (same metal), max length ${row.ecc_max_m != null ? g(row.ecc_max_m) + ' m' : 'not established'}`;
      else if (cons === 'flexible') ecc += `\n6.12.1.1(c): same as largest phase = ${g(row.ecc_required_mm2)} mm²`;
      else if (cons === 'integral') ecc += `\n6.12.1.1(b): the applicable cable standard applies`;
      else ecc += `\nNot established — select a construction to grade the ECC`;
    } else {
      ecc = `Table 54.7: phase ${g(s)} mm² → ${s <= 16 ? 'S' : s <= 35 ? '16 mm²' : 'S/2'} = ${g(row.ecc_required_mm2)} mm²`;
    }
    ecc += `\nInstalled: ${row.ecc_mm2 != null ? g(row.ecc_mm2) + ' mm²' : 'not entered — smallest compliant assumed: ' + g(row.ecc_assumed_mm2) + ' mm²'}`;
    if (k.i_adiabatic_a != null && k.t_adiabatic_s != null) {
      ecc += `\n\nAdiabatic (§543.1.2): S = √(I²t) / k
  I = c_max × U0 / Zs = ${k.c_max} × ${n(k.v_ph, 1)} / ${n(row.zs_ohm, 4)} = ${n(k.i_adiabatic_a, 0)} A
  t = ${g(k.t_adiabatic_s)} s   k = ${g(k.k_pe)} (Table 54.3, ${k.conductor}/${k.insulation})
  S = √(${n(k.i_adiabatic_a, 0)}² × ${g(k.t_adiabatic_s)}) / ${g(k.k_pe)} = ${n(row.ecc_adiabatic_mm2, 2)} mm²`;
    }

    const head = `<div style="margin-bottom:10px;color:var(--text-muted);font-size:12px;">
      ${escHtml(comp.props.name || comp.id)} · way ${escHtml(row.way)} ${escHtml(row.description || '')} ·
      ${escHtml(row.poles)} ${escHtml(row.curve)}${g(row.in_a)} A · ${g(row.cable_mm2)} mm² × ${g(k.length_m)} m</div>`;
    const html = head
      + step('ib', 'Design current Ib', null, ib, '')
      + step('iz', 'Current-carrying capacity Iz and Ib ≤ In ≤ Iz', this._worstStatus(row.ampacity_status, row.coordination_status), iz, row.coordination_message)
      + step('vd', 'Voltage drop', row.vd_status, vd, row.vd_message)
      + step('zs', 'Earth-fault loop impedance Zs', row.zs_status, zs, row.zs_message)
      + step('ecc', 'Protective conductor (ECC)', row.ecc_status, ecc, row.ecc_message);

    const modal = document.getElementById('calc-modal');
    // Keep this dialog last in the page so it sits on top.
    document.body.appendChild(modal);
    modal.querySelector('#calc-modal-title').textContent = `Circuit check — way ${row.way}`;
    modal.querySelector('#calc-modal-body').innerHTML = html;
    modal.style.display = '';
    const el = modal.querySelector(`.db-calc-${focus}`);
    if (el) { el.style.outline = '2px solid var(--accent)'; el.scrollIntoView({ block: 'nearest' }); }
  },

  // 'a · b · 30 °C air x1.00 · … x0.80 · combined x0.800' → the conditions on
  // one line, then one line per derating factor.
  _deratingLines(detail) {
    if (!detail) return '';
    const bits = String(detail).split(' · ');
    const isFactor = x => /\sx\d/.test(x);
    const head = bits.filter(x => !isFactor(x)).join(' · ');
    const factors = bits.filter(isFactor).map(x => '  ' + x.replace(/\sx(?=\d)/, ' × '));
    return [head && ('Iz basis: ' + head), ...factors].filter(Boolean).join('\n');
  },

  _resultFor(c) {
    return (this._resIndex && c && c.id) ? this._resIndex.get(this._resKey(this.currentId, c.id)) : null;
  },

  // The frozen left band (Way/Description/Breaker/Load) and the frozen right
  // band (FLA/Iz/%VD/ECC✓/actions) hide the scrollable middle columns off
  // screen with no native cue — toggle a shadow on the inner edge of each
  // band so it's obvious there's more to scroll to. render() replaces the
  // whole grid markup each time, so this must be rewired on every render.
  _wireScrollShadow(el) {
    if (!el) return;
    const update = () => {
      const max = el.scrollWidth - el.clientWidth;
      el.classList.toggle('db-scroll-l', el.scrollLeft > 0);
      el.classList.toggle('db-scroll-r', el.scrollLeft < max - 1);
    };
    el.addEventListener('scroll', update, { passive: true });
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(update).observe(el);
    update();
  },

  // Fill (or blank) the three result cells. Text-only, so this can run while
  // a cell is focused without stealing the caret — same discipline as
  // refreshTotals().
  _paintResults() {
    if (!this.body) return;
    const comp = AppState.components.get(this.currentId);
    const byId = new Map((comp ? (comp.props.circuits || []) : []).map(c => [c.id, c]));
    this.body.querySelectorAll('td.db-res[data-res]').forEach(td => {
      const row = this._resIndex ? this._resIndex.get(this._resKey(this.currentId, td.dataset.id)) : null;
      const kind = td.dataset.res;
      let text = '—', status = 'none', title = 'Run "Check circuits" to compute';
      if (row) {
        if (kind === 'iz') {
          text = row.iz_derated_a != null ? `${row.iz_derated_a.toFixed(1)}` : '—';
          status = this._worstStatus(row.ampacity_status, row.coordination_status);
          title = [row.coordination_message,
            this._deratingLines(row.derating_detail)]
            .filter(Boolean).join('\n\n');
        } else if (kind === 'vd') {
          const pct = row.vd_total_pct != null ? row.vd_total_pct : row.vd_pct;
          text = pct != null ? `${pct.toFixed(2)}` : '—';
          status = row.vd_status || 'none';
          title = row.vd_message || '';
        } else if (kind === 'ecc') {
          const way = byId.get(td.dataset.id);
          const declared = way && way.ecc_mm2 != null && way.ecc_mm2 !== '' && Number(way.ecc_mm2) > 0;
          const assumed = row.ecc_assumed_mm2 != null ? row.ecc_assumed_mm2 : row.ecc_required_mm2;
          text = declared ? `${Number(way.ecc_mm2)}`
            : (assumed != null ? `${assumed} min` : '—');
          status = row.ecc_status || 'none';
          title = row.ecc_message || '';
        }
        // The earth-loop verdict has no column of its own — surface it on the
        // Iz cell's tooltip so it is never invisible.
        if (kind === 'iz' && row.zs_message) title += `\n\nEarth loop: ${row.zs_message}`;
      }
      td.textContent = text;
      td.className = `db-res st-${status}`;
      td.title = row ? `${title}\n\nClick for the full calculation.` : title;
    });
    this.body.querySelectorAll('td.db-coord').forEach(td => {
      const way = byId.get(td.dataset.id);
      if (!comp || !way) return;
      const ch = DbCoord.chip(comp, way);
      td.textContent = ch.label;
      td.className = `db-coord db-res st-${ch.status === 'info' ? 'none' : ch.status}`;
      td.title = ch.title;
    });
    // The FLA tooltip quotes the backend's Ib once one exists.
    this._paintFla(comp);
    if (comp) this._paintProtNote(comp);
    // Refresh the ⚠ glyphs, whose tooltips fold in the backend messages.
    this._repaintWarnings();
  },

  // ── FLA column ──────────────────────────────────────────────────────
  // Text + tooltip only, like _paintResults()/refreshTotals(), so it can run on
  // every keystroke without disturbing the focused cell. Unlike the .db-res
  // cells this is computed client-side and never goes stale — it tracks the
  // load/poles/voltage the user is typing, with no backend round trip.
  _paintFla(comp) {
    if (!this.body) return;
    const board = comp || AppState.components.get(this.currentId);
    if (!board) return;
    const vll = this._boardVll(board);
    const byId = new Map((board.props.circuits || []).map(c => [c.id, c]));
    this.body.querySelectorAll('td.db-fla').forEach(td => {
      const c = byId.get(td.dataset.id);
      if (!c) { td.textContent = '—'; td.title = ''; return; }
      const fla = this._wayFlaA(c, vll);
      td.textContent = fla > 0 ? fla.toFixed(1) : '—';
      td.title = this._flaTitle(c, vll, fla);
    });
  },

  _flaTitle(c, vll, fla) {
    if (!(fla > 0)) return 'No load on this way.';
    const is3P = wayIs3(c);
    const v = Math.round(this._wayVoltage(c, vll) / (is3P ? Math.sqrt(3) : 1));
    const bits = [`${Number(c.load_va) || 0} VA at ${v} V (${wayIsLL(c) ? '2P L–L' : (c.poles || '1P')})`];
    if (c.type === 'feeder_db' && Number(c.downstream_a) > 0) {
      bits.push(`Feeder to a sub-board — carries its ${Number(c.downstream_a).toFixed(1)} A demand`);
    }
    // The backend's Ib is the authority once a check has run; fall back to the
    // identical local calculation before that.
    const row = this._resultFor(c);
    const ib = (row && row.ib_a != null) ? Number(row.ib_a) : this._wayCurrentA(c, vll);
    const df = Number(c.demand_factor);
    bits.push(`Diversified Ib = ${ib.toFixed(1)} A`
      + (df > 0 && df < 1 ? ` (DF ${df.toFixed(2)})` : ''));
    const br = Number(c.breaker_a) || 0;
    if (br) bits.push(`${br} A breaker`);
    return bits.join('\n');
  },

  _repaintWarnings() {
    const comp = AppState.components.get(this.currentId);
    if (!comp || !this.body) return;
    const circuits = comp.props.circuits || [];
    const vll = this._boardVll(comp);
    this.body.querySelectorAll('#db-rows tr[data-idx]').forEach(tr => {
      const cell = tr.querySelector('.db-row-actions');
      if (!cell) return;
      const c = circuits[parseInt(tr.dataset.idx)];
      if (!c) return;
      const old = cell.querySelector('.db-warn');
      const html = this._wayWarnHtml(c, vll);
      if (old) old.remove();
      if (html) cell.insertAdjacentHTML('afterbegin', html);
    });
  },

  _worstStatus(...list) {
    const rank = { pass: 0, none: 0, info: 1, warn: 2, fail: 3 };
    let best = 'pass';
    for (const s of list) if (s && (rank[s] ?? 0) > rank[best]) best = s;
    return best;
  },

  // The ⚠ glyph's markup: local (instant) warnings plus the backend's own
  // messages for the same way, so the tooltip stays the single place detail
  // lives. Colour follows the backend verdict once one exists.
  _wayWarnHtml(c, vll = 400) {
    const row = this._resultFor(c);
    const all = [...this._wayWarnings(c, !!row, vll), ...((row && row.messages) || [])];
    if (!all.length) return '';
    const colour = (row && row.status === 'warn') ? '#b26a00'
      : (row && row.status === 'info' && all.every(m => (row.messages || []).includes(m))) ? '#888'
      : '#d32f2f';
    return `<span class="db-warn" title="${escHtml(all.length > 1 ? all.map(m => '• ' + m).join('\n') : all[0])}" style="color:${escHtml(colour)};margin-right:4px;cursor:help;">⚠</span>`;
  },

  _wayStatusHtml(c, i, vll) {
    let html = this._wayWarnHtml(c, vll);
    const pins = this._wayPins(c);
    if (pins.length) {
      html += `<button class="btn-small db-unpin" data-idx="${i}" title="Pinned (${escHtml(pins.join(', '))}) — your edit is protected from the plan sync. Click to unpin and let the plan drive it again." style="margin-right:2px;">📌</button>`;
    } else if (Number(c.plan_qty) > 0) {
      html += `<span class="db-auto" title="Auto from plan — load/description/length follow the tagged devices." style="opacity:0.5;margin-right:4px;">🔄</span>`;
    }
    return html;
  },

  // Clear a way's pin flags and re-pull its auto values from the plan.
  _unpinWay(comp, c) {
    delete c._manualLoadOverride; delete c._cableManual;
    delete c._nameOverride; delete c._polesManual;
    if (typeof PlanCircuits !== 'undefined') {
      if (PlanCircuits.syncLoads) PlanCircuits.syncLoads();
      if (PlanCircuits.syncRoutedLengths) PlanCircuits.syncRoutedLengths();
    }
    this.render();
    this._notifyEdited();
  },

  // The single write path for one way field — shared by the grid's change
  // handler and the phone edit sheet (schedule-mobile.js) so both apply the
  // same coercion, plan-pin flags and poles/phase/load-type rules.
  // Returns 'duplicate' (way number refused, nothing written), 'conduit'
  // (conduit fields written; only the conduit verdict needs repainting),
  // 'render' (the grid must re-render) or 'totals' (totals refresh suffices).
  _setWayField(comp, c, k, v) {
    const circuits = comp.props.circuits;
    // Way numbers are how the schedule and plan devices are read back, so a
    // number already used by another way is refused (EE-7).
    if (k === 'way' && circuits.some(o => o !== c && String(o.way) === String(v).trim())) return 'duplicate';
    if (k === 'section') {
      const from = DBSections.of(comp, c);
      const to = DBSections.get(comp, v);
      // A way numbered with its old section's prefix ('N3') is renumbered into
      // the new section ('E4'); a plain or hand-typed number is left alone.
      // The number is taken before the move so the way doesn't count itself.
      const pre = from && from.prefix ? String(from.prefix) : '';
      const w = String(c.way ?? '');
      const renumber = to && from !== to && pre && w.toLowerCase().startsWith(pre.toLowerCase()) && /^\d+$/.test(w.slice(pre.length));
      if (renumber) c.way = DBSections.nextWayNumber(comp, to);
      c.section = v;
      this._sortByWay(comp);
      return 'render';
    }
    // A library breaker writes its rating + curve; hand-editing either afterwards
    // makes the way a generic B/C/D breaker again.
    if (k === 'device') { DbCoord.applyToWay(c, v); return 'render'; }
    // The contactor switching the way: picked, cleared, or a new one for it
    // (opened in the editor). The Controls section re-renders with the grid.
    if (k === 'contactor') {
      if (v === '__new' || v === '__newdirect') {
        const kNew = DBControls.newContactor(comp, [c], v === '__newdirect' ? 'direct' : undefined);
        DBControls.edit(comp, kNew, { isNew: true, ways: [c.id] });
      } else if (v) {
        const bad = this._elBlockMsg(comp, c, { contactor: v });
        if (bad) { this._blockMsg = bad; return 'el_blocked'; }
        c.contactor = v;
      } else delete c.contactor;
      return 'render';
    }
    // The meter measuring the way (DBMeters): picked, cleared, or a new one for
    // it. A circuit meter already on another way moves to this one.
    if (k === 'meter') {
      if (v === '__new') {
        DBMeters.edit(comp, DBMeters.newMeter(comp, 'way', [c]), { isNew: true, ways: [c.id] });
      } else if (v) {
        const m = DBMeters.meter(comp, v);
        if (m && m.scope === 'way') for (const o of DBMeters.waysOf(comp, m)) if (o !== c) delete o.meter;
        c.meter = v;
      } else delete c.meter;
      return 'render';
    }
    // A library device follows a new rating or curve to the same range (or the
    // board's breaker rules); with no match the way falls back to Generic.
    if ((k === 'breaker_a' || k === 'curve') && c.device) {
      c[k] = k === 'breaker_a' ? (parseFloat(v) || 0) : v;
      BreakerSet.follow(comp, c);
    }
    // Coerce by FIELD, not by input type: the cable/ECC cells are text
    // inputs but still hold numbers. A blank ECC means "Table 54.7 minimum",
    // so it stays null rather than collapsing to 0.
    // A cable size typed by hand is locked against Size cables; "auto" asks
    // for the smallest size that passes (sized on the server, then re-rendered).
    if (k === 'cable_mm2' && /^\s*auto\s*$/i.test(String(v))) {
      CableSize.sizeOne(comp, c);
      return 'totals';
    }
    if (k === 'cable_mm2') { c.cable_locked = true; delete c.cable_by; }
    if (k === 'ecc_mm2') {
      c[k] = String(v).trim() === '' ? null : (parseFloat(v) || 0);
    } else if (k === 'ecc_construction') {
      const t = String(v).trim();
      c[k] = t === '' ? null : t;
    } else if (NUMERIC_KEYS.has(k)) {
      c[k] = parseFloat(v) || 0;
    } else {
      c[k] = v;
    }
    // F-PIN (+ EE-14): a hand edit to a plan-derived way pins that field so
    // the next plan sync can't silently overwrite it.
    if (Number(c.plan_qty) > 0) {
      if (k === 'load_va') c._manualLoadOverride = true;
      else if (k === 'cable_m') c._cableManual = true;
      else if (k === 'description') c._nameOverride = true;
      else if (k === 'poles' || k === 'phase') c._polesManual = true;
    }
    if (k === 'conduit_tag' || k === 'conduit_type' || k === 'conduit_size') {
      // A conduit is shared by every way with the same tag, so an edit to its
      // type/size lands on all of them; joining a tag adopts that conduit.
      c[k] = String(v).trim();
      if (k === 'conduit_type') c.conduit_size = '';
      const tag = String(c.conduit_tag || '').trim().toLowerCase();
      if (tag) {
        const others = circuits.filter(o => o !== c && String(o.conduit_tag || '').trim().toLowerCase() === tag);
        if (k === 'conduit_tag' && others.length) {
          const src = others.find(o => o.conduit_type) || others[0];
          c.conduit_type = src.conduit_type || ''; c.conduit_size = src.conduit_size || '';
        } else if (k !== 'conduit_tag') {
          for (const o of others) { o.conduit_type = c.conduit_type; o.conduit_size = c.conduit_size; }
        }
      }
      return 'conduit';
    }
    if (k === 'way') {
      // Editing a way number re-sorts the schedule by circuit number so
      // rows always read in order (numeric-aware: 1,2,10 not 1,10,2).
      this._sortByWay(comp);
      return 'render';
    }
    if (k === 'poles') {
      this._applyPoles(c, v);
      this._syncElPhases(comp, null, new Set([c.id]));
      return 'render';
    }
    // A single-phase EL unit feeds one phase: moving one of its ways moves
    // the whole group, and a way joining a group takes the group's phase.
    if (k === 'phase' && !wayIsMulti(c)) {
      const g = this._elGroupOf(c);
      if (g && this.elPoles(comp, g) === '1P') {
        this._syncElPhases(comp, new Map([[g, c.phase]]));
        return 'render';
      }
    }
    if (k === 'el_group') {
      const bad = this._elBlockMsg(comp, c, { el_group: String(v).trim() });
      if (bad) { this._blockMsg = bad; return 'el_blocked'; }
      c.el_group = String(v).trim();
      if (this._syncElPhases(comp, null, new Set([c.id]))) return 'render';
    }
    if (k === 'description' && !(Number(c.load_va) > 0)) {
      // Picked a known load type into an empty way → fill its defaults
      // (wattage, demand factor, breaker, curve, cable) for one unit.
      const t = (typeof DB_LOAD_TYPES !== 'undefined')
        ? DB_LOAD_TYPES.find(x => x.va && x.label.toLowerCase() === String(v).trim().toLowerCase())
        : null;
      if (t) {
        c.load_va = t.va;
        c.demand_factor = t.df;
        c.breaker_a = t.breaker_a;
        c.curve = t.curve;
        c.device = '';
        c.cable_mm2 = t.cable_mm2;
        c.ecc_mm2 = t.ecc_mm2 ?? null;
        c.leakage_ma = t.leak_ma || 0;
        c.poles = t.poles;
        if (t.poles === '3P') c.phase = 'RWB';
        else if (c.phase === 'RWB') c.phase = 'R';
        return 'render';
      }
    }
    return 'totals';
  },

  // ── Rendering ───────────────────────────────────────────────────────
  render() {
    const comp = AppState.components.get(this.currentId);
    if (!comp) return;
    const circuits = comp.props.circuits;
    this.syncResults();
    Conduit.syncGroups(circuits);
    this._conEval = Conduit.evaluate(circuits);

    // Drop selection entries for ways that no longer exist — or that the active
    // section tab hides, so a bulk edit/delete never reaches a way not on screen.
    const validIds = new Set(this._visibleWays(comp).map(c => c.id));
    for (const id of [...this._selected]) if (!validIds.has(id)) this._selected.delete(id);
    if (this._selAnchor && !validIds.has(this._selAnchor)) this._selAnchor = null;

    const vll = this._boardVll(comp);

    const opt = (v, cur, label) =>
      `<option value="${escHtml(v)}"${v === cur ? ' selected' : ''}>${escHtml(label ?? v)}</option>`;

    // Column groups (Device / Earth leakage / Cable / Demand) fold to one
    // summary cell each. Every cell stays in the DOM — folding is CSS only —
    // so the change handlers, fill-down and GridTable (which skips hidden
    // cells) are untouched.
    const fold = this._foldState();
    const grpLabel = Object.fromEntries(this._GROUPS.map(G => [G.g, G.label]));
    const sumCell = (c, g) => `<td class="db-grp-sum" data-sum="${g}" data-label="${escHtml(grpLabel[g])}"><button type="button" class="db-grp-chip" data-grp-open="${g}" title="${escHtml(grpLabel[g])} — click to unfold and edit">${this._sumHtml(c, g)}</button></td>`;
    const grpHead = (G) => `<th class="db-grp-h" data-grp-h="${G.g}" colspan="${fold[G.g] ? 1 : G.keys.length}"><button type="button" class="db-grp-btn" data-grp-toggle="${G.g}" aria-expanded="${!fold[G.g]}" title="Fold or unfold the ${G.label.toLowerCase()} columns"><span class="db-grp-lbl"><svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M2 3.5l3 3 3-3"/></svg>${G.label}</span><span class="db-grp-n">${G.keys.length}</span></button></th>`;
    const foldCls = this._GROUPS.filter(G => fold[G.g]).map(G => ` db-fold-${G.g}`).join('');

    // Conduit group cells: tag (shared-conduit key), type, size (blank = auto),
    // then the live verdict cells that _paintConduit refreshes in place.
    const conCells = (c) => {
      const r = this._conEval.get(c.id);
      const cells = this._conduitCells(r);
      const typeId = (r && r.type) || '';
      const sizeOpts = Conduit.sizes(typeId).map(sz => opt(sz, c.conduit_size || '', sz)).join('');
      return `
        <td data-label="Conduit tag" data-grp="con"><input type="text" data-k="conduit_tag" value="${escHtml(c.conduit_tag || '')}" style="width:68px" placeholder="own" title="Ways with the same tag share one conduit — their cables are added together. Blank = this way has its own conduit."></td>
        <td data-label="Conduit type" data-grp="con"><select data-k="conduit_type" style="width:104px"><option value="">—</option>${Conduit.TYPES.map(t => opt(t.id, typeId, t.label)).join('')}</select></td>
        <td data-label="Conduit size" data-grp="con"><select data-k="conduit_size" data-type="${escHtml(typeId)}" style="width:92px" ${typeId ? '' : 'disabled'}><option value="">${cells.auto || 'Auto'}</option>${sizeOpts}</select></td>
        <td data-label="Cables" data-grp="con" class="db-con-n" data-con="n">${cells.n}</td>
        <td data-label="Fill" data-grp="con" class="db-con-fill" data-con="fill">${cells.fill}</td>
        <td data-label="Conduit check" data-grp="con" class="db-con-check" data-con="check">${cells.check}</td>`;
    };

    // data-label on each cell drives the stacked-card layout on phones (see
    // the card rules in mobile.css) — on desktop the labels are
    // unused and the table renders normally.
    const hasSec = DBSections.has(comp);
    const actSec = hasSec ? (DBSections._active[comp.id] || '') : '';
    const secOpts = hasSec ? DBSections.list(comp) : [];
    const secCell = (c) => hasSec
      ? `<td data-label="Section" class="db-col-sec"><select data-k="section" style="border-left:3px solid ${DBSections.color(DBSections.of(comp, c))}">${secOpts.map(sc => `<option value="${escHtml(sc.id)}"${DBSections.of(comp, c) === sc ? ' selected' : ''}>${escHtml(sc.name)}</option>`).join('')}</select></td>`
      : '';
    // A sub-board feeder drawn on the SLD: fields the drawn part owns are
    // locked (with the reason as the tooltip), linked cells carry an SLD tag.
    const F = typeof DBFeeders !== 'undefined' ? DBFeeders : null;
    const lock = (c, k) => {
      const why = F ? F.lockReason(c, k) : '';
      return why ? ` disabled title="${escHtml(why)}"` : '';
    };
    const sldTag = (c, k) => F ? F.cellTag(c, k, comp) : '';
    const subLink = (c) => {
      const sub = c.type === 'feeder_db' && c.feedsDbId ? AppState.components.get(c.feedsDbId) : null;
      return sub ? `<button type="button" class="db-sub-open" data-open-board="${escHtml(sub.id)}" title="Open the ${escHtml(sub.props.name || sub.id)} schedule">→ ${escHtml(sub.props.name || sub.id)}</button>` : '';
    };
    // Control: the contactor that switches the way (DBControls), picked here
    // or made new for it; its pole on a shared contactor beside the pick.
    const ctrs = DBControls.contactors(comp);
    const ctlCell = (c) => {
      const k = DBControls.wayContactor(comp, c);
      const pole = DBControls.poleLabel(comp, k, c);
      const opts = `<option value="">—</option>${ctrs.map(x => `<option value="${escHtml(x.id)}"${k === x ? ' selected' : ''}>${escHtml(x.tag)}</option>`).join('')}<option value="__new">New contactor…</option><option value="__newdirect">New direct switching…</option>`;
      const tip = k ? `${k.tag}${k.label ? ' (' + k.label + ')' : ''}: ${DBControls.specText(k)} — switched ${DBControls.isDirect(k) ? 'direct (no contactor) ' : ''}by ${DBControls.switchedBy(k)}${DBControls.hasBypass(k) ? ' — bypass ' + DBControls.bypassTag(k) : ''}` : 'Switch this way through a contactor, or direct through a timer / photocell contact';
      return `<td data-label="Control" data-grp="ctl" class="db-ctl-cell${k ? ' on' : ''}"><select data-k="contactor" title="${escHtml(tip)}">${opts}</select>${pole ? `<span class="db-ctl-pole" title="Contactor pole">p${escHtml(pole)}</span>` : ''}</td>`;
    };
    // Metering: the meter that measures the way (DBMeters) — a circuit meter
    // or a group; the incomer meter covers every way without one.
    const mtrs = DBMeters.list(comp).filter(m => m.scope !== 'incomer');
    const incM = DBMeters.list(comp).find(m => m.scope === 'incomer');
    const mtrCell = (c) => {
      const m = DBMeters.wayMeter(comp, c);
      const free = (x) => x === m || x.scope === 'group' || !DBMeters.waysOf(comp, x).length;
      const opts = `<option value="">${incM ? 'via ' + escHtml(incM.tag) : '—'}</option>${mtrs.filter(free).map(x => `<option value="${escHtml(x.id)}"${m === x ? ' selected' : ''}>${escHtml(x.tag)}${x.scope === 'group' ? ' (group)' : ''}</option>`).join('')}<option value="__new">New meter…</option>`;
      const tip = m ? `${m.tag}: ${DBMeters.spec(m)} — ${DBMeters.comms(m)}` : incM ? `Measured by the incomer meter ${incM.tag} only` : 'Meter this way — on its own, or in a group (Metering section below the grid)';
      return `<td data-label="Metering" data-grp="mtr" class="db-ctl-cell dbm-cell dbm-scope${m ? ' on' : ''}"><select data-k="meter" title="${escHtml(tip)}">${opts}</select></td>`;
    };
    const rows = circuits.map((c, i) => (actSec && DBSections.of(comp, c).id !== actSec) ? '' : `
      <tr data-idx="${i}" data-id="${escHtml(c.id)}"${this._selected.has(c.id) ? ' class="db-selected"' : ''}>
        <td data-label="Select" class="db-sel-cell"><input type="checkbox" class="db-row-sel" data-id="${escHtml(c.id)}"${this._selected.has(c.id) ? ' checked' : ''} title="Select for bulk edit — shift-click another row to select the range between them"></td>
        <td data-label="Way" class="db-col-way"><input type="text" data-k="way" value="${escHtml(c.way ?? String(i + 1))}" style="width:44px"></td>
        ${secCell(c)}
        <td data-label="Description" class="db-col-desc${subLink(c) ? ' db-desc-feeder' : ''}"><input type="text" data-k="description" list="db-load-datalist" value="${escHtml(c.description || '')}" style="width:100%">${subLink(c)}</td>
        <td data-label="Breaker (A)" class="db-col-breaker"><input type="number" data-k="breaker_a" value="${escHtml(c.breaker_a ?? 20)}" min="1" step="1" style="width:68px"${lock(c, 'breaker_a')}>${sldTag(c, 'breaker_a')}</td>
        <td data-label="Device" class="db-col-device"><select data-k="device" class="db-device-sel"${lock(c, 'device')} title="${escHtml(DbCoord.filterNote({ a: c.breaker_a, curve: c.curve }) + ' — ' + DbCoord.FILTER_TIP)}">${DbCoord.optionsHtml(c.device || '', null, { a: c.breaker_a, curve: c.curve })}</select></td>
        <td data-label="Load (VA)" class="db-col-load"><input type="number" data-k="load_va" value="${escHtml(c.load_va ?? 0)}" min="0" step="50" style="width:88px"></td>
        ${ctlCell(c)}
        ${sumCell(c, 'ctl')}
        ${mtrCell(c)}
        ${sumCell(c, 'mtr')}
        <td data-label="Poles" data-grp="dev"><select data-k="poles"${lock(c, 'poles')} title="2P L+N switches a live and the neutral; 2P L–L switches two phases; 4P adds the neutral to three phases">${(() => { const cur = wayIsLL(c) ? '2PLL' : (c.poles || '1P'); return [['1P', '1P'], ['2P', '2P · L+N'], ['2PLL', '2P · L–L'], ['3P', '3P'], ['4P', '4P']].map(([v, l]) => `<option value="${v}"${v === cur ? ' selected' : ''}>${l}</option>`).join(''); })()}</select></td>
        <td data-label="Phase" data-grp="dev"><select data-k="phase" ${wayIs3(c) ? 'disabled' : ''}${lock(c, 'phase') && !wayIs3(c) ? lock(c, 'phase') : ''}>
          ${wayIsLL(c) ? ['RW', 'WB', 'BR'].map(v => `<option value="${v}"${v === c.phase ? ' selected' : ''}>${v[0]}–${v[1]}</option>`).join('')
            : wayIs3(c) ? '<option selected>RWB</option>' : opt('R', c.phase || 'R') + opt('W', c.phase || 'R') + opt('B', c.phase || 'R')}</select></td>
        <td data-label="Curve" data-grp="dev"><select data-k="curve"${lock(c, 'curve')}>${opt('B', c.curve || 'C')}${opt('C', c.curve || 'C')}${opt('D', c.curve || 'C')}</select></td>
        ${sumCell(c, 'dev')}
        <td data-label="EL Grp" data-grp="el"><input type="text" data-k="el_group" value="${escHtml(c.el_group || '')}" style="width:70px" placeholder="—"></td>
        <td data-label="Leak (mA)" data-grp="el"><input type="number" data-k="leakage_ma" value="${escHtml(c.leakage_ma ?? 0)}" min="0" step="0.1" style="width:64px"></td>
        ${sumCell(c, 'el')}
        <td data-label="Cable mm²" data-grp="cab" class="db-cab-cell"><input type="text" inputmode="decimal" list="db-mm2-datalist" data-k="cable_mm2" value="${escHtml(c.cable_mm2 ?? 2.5)}" style="width:76px"${lock(c, 'cable_mm2') || ' title="Live conductor size. Type to filter the IEC preferred sizes, or enter any value — a typed size is locked against Size cables. Type auto for the smallest size that passes the circuit check."'}>${sldTag(c, 'cable_mm2') || CableSize.cellTag(c)}</td>
        <td data-label="ECC mm²" data-grp="cab"><input type="text" inputmode="decimal" list="db-mm2-datalist" data-k="ecc_mm2" value="${c.ecc_mm2 == null ? '' : escHtml(c.ecc_mm2)}" style="width:76px" placeholder="auto" title="Earth continuity conductor. Type to filter the IEC preferred sizes. Leave blank and the check assumes the smallest compliant size (Table 54.7 or the IEC 60364-5-54 §543.1.2 adiabatic check), warning when a twin-and-earth CPC would fail."></td>
        <td data-label="ECC const." data-grp="cab"><select data-k="ecc_construction"${lock(c, 'ecc_construction')} title="How the ECC is formed (SANS 10142-1 6.12.1.1). Separate: Table 6.25 minimum area + the length limit. Integral: the cable's own core per its standard. Flexible: same area as the largest phase. Leave blank when not established."><option value=""${!c.ecc_construction ? ' selected' : ''}>— unknown</option><option value="separate"${c.ecc_construction === 'separate' ? ' selected' : ''}>Separate</option><option value="integral"${c.ecc_construction === 'integral' ? ' selected' : ''}>Integral (cable)</option><option value="flexible"${c.ecc_construction === 'flexible' ? ' selected' : ''}>Flexible (same)</option></select></td>
        <td data-label="Len (m)" data-grp="cab"><input type="number" data-k="cable_m" value="${escHtml(c.cable_m ?? 10)}" min="0" step="1" style="width:68px">${sldTag(c, 'cable_m')}</td>
        ${sumCell(c, 'cab')}
        <td data-label="DF" data-grp="dem"><input type="number" data-k="demand_factor" value="${escHtml(c.demand_factor ?? 1)}" min="0" max="1" step="0.05" style="width:64px"></td>
        <td data-label="PF" data-grp="dem"><input type="number" data-k="power_factor" value="${escHtml(c.power_factor ?? 0.9)}" min="0.05" max="1" step="0.01" style="width:64px"></td>
        ${sumCell(c, 'dem')}
        ${conCells(c)}
        ${sumCell(c, 'con')}
        <td data-label="FLA (A)" class="db-fla" data-id="${escHtml(c.id)}">—</td>
        <td data-label="Iz (A)" class="db-res st-none" data-res="iz" data-id="${escHtml(c.id)}">—</td>
        <td data-label="%VD" class="db-res st-none" data-res="vd" data-id="${escHtml(c.id)}">—</td>
        <td data-label="ECC ✓" class="db-res st-none" data-res="ecc" data-id="${escHtml(c.id)}">—</td>
        <td data-label="Coord" class="db-coord st-none" data-id="${escHtml(c.id)}">—</td>
        <td data-label="" class="db-row-actions" style="white-space:nowrap;">${this._wayStatusHtml(c, i, vll)}<button class="btn-small db-del-row" data-idx="${i}"${c.type === 'feeder_db' && c.sld ? ' disabled title="Drawn on the single line — remove the feeder there"' : ' title="Remove way"'}>&times;</button></td>
      </tr>`).join('');

    // Live totals (exact, not via the rounded aggregate demand factor)
    const totals = this.recompute(comp);
    const connected = totals.connectedKva;
    const demand = totals.demandKva;
    const ampsLabel = this._ampsLabel(comp, totals);

    // Phase balance bars (SA colours: Red / White / Blue), widths relative
    // to the heaviest phase so imbalance reads at a glance
    const ph = totals.phaseVa;
    const phTotal = ph.R + ph.W + ph.B;
    const phMax = Math.max(ph.R, ph.W, ph.B, 1);
    const PHASE_STYLES = {
      R: { color: '#d32f2f', text: '#fff' },
      W: { color: '#b0b0b8', text: '#222' },
      B: { color: '#1976d2', text: '#fff' },
    };
    const barsHtml = ['R', 'W', 'B'].map(p => {
      const kva = ph[p] / 1000;
      const pct = phTotal > 0 ? (ph[p] / phTotal * 100) : 0;
      const width = phTotal > 0 ? Math.max(2, ph[p] / phMax * 100) : 2;
      const st = PHASE_STYLES[p];
      return `
        <div class="db-phase-row">
          <span class="db-phase-tag" style="background:${escHtml(st.color)};color:${escHtml(st.text)}">${p}</span>
          <div class="db-phase-track">
            <div class="db-phase-fill" style="width:${width}%;background:${escHtml(st.color)}"></div>
          </div>
          <span class="db-phase-val">${kva.toFixed(2)} kVA (${pct.toFixed(0)}%)</span>
        </div>`;
    }).join('');

    // Default-load presets — a dropdown of common circuits (with their
    // default wattage + demand factor) plus one-click quick-add chips.
    const loadTypes = (typeof DB_LOAD_TYPES !== 'undefined') ? DB_LOAD_TYPES : [];
    const typeOptions = loadTypes.map(t =>
      `<option value="${escHtml(t.key)}">${escHtml(t.label)}${t.va ? ` — ${t.va} VA/${t.unit}, DF ${t.df}` : ''}</option>`).join('');
    const datalistOptions = loadTypes.filter(t => t.va)
      .map(t => `<option value="${escHtml(t.label)}"></option>`).join('');

    // Preferred conductor sizes back the cable/ECC cells as a searchable
    // combobox — typing filters the list, but any value can still be entered
    // (a non-preferred size is legal, just unusual).
    const mm2Sizes = (typeof IEC_STANDARD_SIZES !== 'undefined')
      ? IEC_STANDARD_SIZES : [1.5, 2.5, 4, 6, 10, 16, 25, 35, 50, 70, 95, 120, 150, 185, 240, 300, 400];
    const mm2Options = '<option value="auto">Auto — smallest that passes</option>'
      + mm2Sizes.map(s => `<option value="${s}">${s} mm²</option>`).join('');

    const incDev = DbCoord.deviceById(comp.props.incoming_device);
    const protSum = [incDev ? incDev.name : 'No incoming device',
      comp.props.ik_max_ka ? `${comp.props.ik_max_ka} kA` : ''].filter(Boolean).join(' · ');
    const side = (key, title, sum, body) => `
      <details class="db-side-sec" data-side="${escHtml(key)}"${this._sideOpen[key] ? ' open' : ''}>
        <summary>${escHtml(title)}${sum ? `<em>${escHtml(sum)}</em>` : ''}</summary>
        <div class="db-side-sec-b">${body}</div>
      </details>`;

    // Two columns: the grid gets the window; everything else about the board
    // sits in the side panel, which swaps to bulk edit while ways are ticked.
    // Re-rendering the same board (a device pick, bulk apply, add way, …) must
    // not throw the user back to the top of a long schedule: keep where the
    // grid and the side panel were scrolled to.
    const keepScroll = this._renderedId === comp.id ? ['.db-schedule-grid', '#db-side'].map(sel => {
      const el = this.body.querySelector(sel);
      return el && { sel, top: el.scrollTop, left: el.scrollLeft };
    }).filter(Boolean) : [];
    this._renderedId = comp.id;

    this.body.innerHTML = `
      <datalist id="db-load-datalist">${datalistOptions}</datalist>
      <datalist id="db-mm2-datalist">${mm2Options}</datalist>
      <div class="db-layout">
      <div class="db-main">
      <div class="db-strip">
        <div class="db-phase-bars" title="Load on each phase — R / W / B">${barsHtml}</div>
        <span id="db-totals-strip">${this._totalsHtml(comp, totals)}</span>
      </div>
      <div class="db-tools">
        ${DBSections.tabsHTML(comp)}
        <button class="btn-small" id="db-add-row" title="Add an empty way">+ Add way</button>
        <button class="btn-small" id="db-auto-balance" title="Reassign single-phase ways across R/W/B for best balance (3-phase ways untouched)">Auto balance</button>
        <button class="btn-small" id="db-fill-ecc" title="Fill blank ECC sizes. SANS flexible cables use the full phase size. Check circuits to verify.">Fill ECC</button>
        <button class="btn-small" id="db-set-maker" title="Set every breaker to one manufacturer — a range and curve per circuit type (lighting, sockets, fixed appliances, motors), previewed before anything changes">Set manufacturer…</button>
        <button class="btn-small" id="db-size-cables" title="Pick the smallest cable for each way that passes the circuit check — current, volt drop, earth loop and I²t — with a preview before anything changes">Size cables</button>
        <span class="db-tools-end">
          <button class="btn-small" id="db-import-xlsx" title="Import ways from an Excel/CSV file — matched by way number, with a preview of every change before it is written">Import Excel</button>
          <button class="btn-small" id="db-export-xlsx" title="Export the schedule as an Excel workbook">Export Excel</button>
        </span>
        <input type="file" id="db-import-file" accept=".xlsx,.xls,.csv" style="display:none">
      </div>
      <div class="library-table-wrap db-schedule-grid${foldCls}">
        <table class="library-table" style="width:100%;font-size:13px;">
          <thead><tr class="db-grp-row">
            <th class="db-sel-cell"></th><th class="db-col-way"></th>${hasSec ? '<th class="db-col-sec"></th>' : ''}<th class="db-col-desc"></th>
            <th class="db-col-breaker"></th><th class="db-col-device"></th><th class="db-col-load"></th>
            ${this._GROUPS.map(grpHead).join('')}
            <th class="db-fla-h db-grp-check">Check</th>
            <th class="db-res-h" data-res="iz"></th><th class="db-res-h" data-res="vd"></th>
            <th class="db-res-h" data-res="ecc"></th><th class="db-res-h"></th><th></th>
          </tr><tr>
            <th class="db-sel-cell"><input type="checkbox" id="db-select-all" title="Select / deselect all ways. Shift-click a row checkbox to select a range."></th>
            <th class="db-col-way">Way</th>${hasSec ? '<th class="db-col-sec">Section</th>' : ''}<th class="db-col-desc">Description</th>
            <th class="db-col-breaker">Breaker (A)</th><th class="db-col-device" title="${escHtml(DbCoord.FILTER_TIP)}">Device <span class="db-info" aria-hidden="true">i</span></th><th class="db-col-load">Load (VA)</th>
            <th data-grp="ctl" title="The contactor that switches this way — set up in the Controls section below the grid">Switched by</th>
            <th class="db-grp-sum" data-sum="ctl">Contactor</th>
            <th data-grp="mtr" title="The energy meter that measures this way — set up in the Metering section below the grid">Metered by</th>
            <th class="db-grp-sum" data-sum="mtr">Meter</th>
            <th data-grp="dev">Poles</th><th data-grp="dev">Ph</th>
            <th data-grp="dev">Curve</th>
            <th class="db-grp-sum" data-sum="dev">Poles · Ph · Curve</th>
            <th data-grp="el">EL Grp</th>
            <th data-grp="el" title="Standing earth leakage of the way's devices (mA). Cable insulation leakage is added automatically from the length.">Leak (mA)</th>
            <th class="db-grp-sum" data-sum="el">Group · mA</th>
            <th data-grp="cab">Cable mm²</th>
            <th data-grp="cab" title="Earth continuity conductor size. Leave blank to use the circuit checker’s assumed size.">ECC mm²</th>
            <th data-grp="cab" title="How the ECC is formed (SANS 10142-1 6.12.1.1). Separate uses Table 6.25 + the length limit; integral uses the cable standard; flexible matches the phase. Unknown is not credited as a pass.">ECC const.</th>
            <th data-grp="cab">Len (m)</th>
            <th class="db-grp-sum" data-sum="cab">Live / ECC · Len</th>
            <th data-grp="dem">DF</th>
            <th data-grp="dem" title="Per-circuit power factor. The board-level PF is the diversified P/Q vector rollup of these.">PF</th>
            <th class="db-grp-sum" data-sum="dem">DF · PF</th>
            <th data-grp="con" title="Ways with the same tag share one conduit. Blank = its own conduit.">Tag</th>
            <th data-grp="con">Type</th>
            <th data-grp="con" title="Blank = auto: the smallest size that passes the fill limit. Pick a size to override.">Size (mm)</th>
            <th data-grp="con" title="Ways in this conduit">Ways</th>
            <th data-grp="con" title="Conductor area ÷ conduit internal area (live + neutral + ECC, typical single-core PVC diameters). Limit 40 %. Hover the bar for the figures.">Fill</th>
            <th data-grp="con">Check</th>
            <th class="db-grp-sum" data-sum="con">Tag · Type · Size · Fill</th>
            <th class="db-fla-h" title="Full-load current — the connected load (Load VA) at this way's own voltage, WITHOUT the demand factor. This is what the circuit draws with everything on it running. Hover a cell for the diversified design current Ib the cable check is graded against.">FLA (A)</th>
            <th class="db-res-h" data-res="iz" title="Derated current-carrying capacity Iz (IEC 60364-5-52) — compared against the breaker rating In, since SANS 10142-1 / IEC 60364-433 requires Ib ≤ In ≤ Iz. Tooltip also carries the earth-loop (Zs) verdict.">Iz (A)</th>
            <th class="db-res-h" data-res="vd" title="Voltage drop over this way's own length, plus upstream drop when Load Flow has been run. SANS 10142-1 Cl. 6.2.7.1: 5 % from the point of control.">%VD</th>
            <th class="db-res-h" data-res="ecc" title="Earth continuity conductor verdict for the selected standard and construction. '&lt;n&gt; min' means no ECC is specified and the table minimum is assumed.">ECC ✓</th>
            <th class="db-res-h" title="Coordination of the way's breaker with the devices above it: discrimination, cable I²t protection and breaking capacity. Needs the circuit check; click a cell for the mini TCC.">Coord</th>
            <th></th>
          </tr></thead>
          <tbody id="db-rows">${rows ||
            '<tr><td colspan="30" style="text-align:center;opacity:0.6;padding:16px;">No ways yet — add the first circuit below.</td></tr>'}</tbody>
        </table>
      </div>
      <div id="db-controls-panel" class="db-controls-host"></div>
      <div id="db-meters-panel" class="db-controls-host"></div>
      </div>
      <aside class="db-side" id="db-side" aria-label="Board side panel">
        <div id="db-bulk-bar"></div>
        <div class="db-side-board">
          <div class="db-side-head"><strong>Board settings</strong><span>${escHtml(comp.props.name || comp.id)}</span></div>
          <p class="db-side-hint">Tick ways in the schedule to bulk-edit them here.</p>
          ${side('prot', 'Incoming protection', protSum, `
          <div class="db-prot-strip" id="db-prot-strip">
            <label title="The board's incoming breaker: the first device above every way in the mini TCC and the discrimination check.">Incoming device
              <select id="db-incoming-dev">${DbCoord.optionsHtml(comp.props.incoming_device || '', 'None set')}</select></label>
            <label title="Maximum three-phase fault level at this board. Blank takes it from the network on the SLD, or from the feeding board's level less its feeder cable.">Ik max (kA)
              <input type="number" id="db-ik-max" min="0" step="0.1" value="${comp.props.ik_max_ka == null ? '' : escHtml(comp.props.ik_max_ka)}" placeholder="auto"></label>
            <span id="db-ik-basis" class="db-prot-note"></span>
          </div>`)}
          ${side('breakers', 'Breakers', BreakerSet.summary(comp), `
          <div class="db-presets">
            <span class="db-prot-note">The manufacturer, range and curve for each circuit type. New ways take their breaker from it, and a changed rating keeps the same range.</span>
            <div class="db-presets-row">
              <button class="btn-small btn-primary" id="db-bks-open">${comp.props.breaker_set ? 'Change / apply…' : 'Set manufacturer…'}</button>
              ${comp.props.breaker_set ? '<button class="btn-small" id="db-bks-copy" title="Give every other board the same breaker rules (their existing breakers are not changed)">Copy to all boards</button>' : ''}
            </div>
          </div>`)}
          ${side('presets', 'Add common circuits', 'presets', `
          <div class="db-presets">
            <label>Load type <select id="db-load-type" title="Common load types with default wattage and demand factor">${typeOptions}</select></label>
            <div class="db-presets-row">
              <input type="number" id="db-load-count" value="1" min="1" step="1" style="width:56px" title="Number of units (points / sockets / …)">
              <span>×</span>
              <button class="btn-small" id="db-add-load" title="Add one way pre-filled from the selected load type">+ Add circuit</button>
            </div>
            <div class="db-presets-row">
              <button class="btn-small" id="db-quick-lights" title="Add one lighting way with 10 points">+ 10 Lights</button>
              <button class="btn-small" id="db-quick-sockets" title="Add one socket way with 5 sockets">+ 5 Sockets</button>
              <button class="btn-small" id="db-multi-lights" title="Add 4 lighting circuits (10 points each)">+ 4 Light circuits</button>
              <button class="btn-small" id="db-multi-sockets" title="Add 6 socket circuits (6 sockets each)">+ 6 Socket circuits</button>
            </div>
          </div>`)}
          <div id="db-sections-panel">${DBSections.panelHTML(comp)}</div>
          <div id="db-el-panel"></div>
          <div id="db-accessories-panel"></div>
        </div>
      </aside>
      </div>`;

    DBSections.bind(this.body, comp, (rerender) => {
      if (rerender) this.render();
      this._notifyEdited();
    }, () => this.render());
    this._refreshElPanel(comp);
    this._refreshAccessories(comp);
    this._refreshControls(comp);
    this._refreshMeters(comp);
    this._refreshBulkBar();
    this._bindProtStrip(comp);
    this.body.querySelectorAll('details.db-side-sec').forEach(d => {
      d.addEventListener('toggle', () => { this._sideOpen[d.dataset.side] = d.open; });
    });
    this._paintResults();
    for (const k of keepScroll) {
      const el = this.body.querySelector(k.sel);
      if (el) { el.scrollTop = k.top; el.scrollLeft = k.left; }
    }
    this._wireScrollShadow(this.body.querySelector('.db-schedule-grid'));

    // ── Column groups ──
    this.body.querySelectorAll('[data-grp-toggle]').forEach(btn => {
      btn.addEventListener('click', () => {
        const g = btn.dataset.grpToggle;
        this._setFold(g, !this._foldState()[g]);
      });
    });
    this.body.querySelectorAll('[data-grp-open]').forEach(btn => {
      btn.addEventListener('click', () => {
        const g = btn.dataset.grpOpen;
        this._setFold(g, false);
        const tr = btn.closest('tr');
        const G = this._GROUPS.find(x => x.g === g);
        const el = tr && G && [...G.keys].map(k => tr.querySelector(`[data-k="${k}"]`))
          .find(x => x && !x.disabled);
        if (el) el.focus();
      });
    });

    // ── Bulk-selection checkboxes ──
    // `click`, not `change`: only a click event carries shiftKey, and by the
    // time it fires the browser has already toggled cb.checked — so the box the
    // user hit sets the intent (tick ⇒ select the range, untick ⇒ clear it),
    // which is the spreadsheet convention.
    this.body.querySelectorAll('.db-row-sel').forEach(cb => {
      cb.addEventListener('click', (e) => {
        const want = cb.checked;
        const id = cb.dataset.id;
        const ids = this._visibleWays(comp).map(c => c.id);
        const anchored = e.shiftKey && this._selAnchor && this._selAnchor !== id
          && ids.indexOf(this._selAnchor) >= 0;
        if (anchored) {
          const a = ids.indexOf(this._selAnchor);
          const b = ids.indexOf(id);
          for (let i = Math.min(a, b); i <= Math.max(a, b); i++) {
            if (want) this._selected.add(ids[i]); else this._selected.delete(ids[i]);
          }
        } else if (want) {
          this._selected.add(id);
        } else {
          this._selected.delete(id);
        }
        // The anchor only moves on a PLAIN click, so successive shift-clicks
        // keep re-extending from the same origin instead of walking it forward.
        if (!anchored) this._selAnchor = id;
        this._paintSelection();
      });
    });
    const selAll = this.body.querySelector('#db-select-all');
    if (selAll) {
      selAll.addEventListener('change', () => {
        // On a section tab, "all" means the ways shown — never hidden ones.
        const shown = this._visibleWays(comp);
        if (selAll.checked) shown.forEach(c => this._selected.add(c.id));
        else shown.forEach(c => this._selected.delete(c.id));
        this._selAnchor = null;
        this._paintSelection();
      });
      this._syncSelectAll();
    }

    // Bind — default-load presets & quick-add chips
    this.body.querySelector('#db-add-load').addEventListener('click', () => {
      const key = this.body.querySelector('#db-load-type').value;
      const count = parseInt(this.body.querySelector('#db-load-count').value, 10) || 1;
      this.addLoad(key, count, 1);
    });
    this.body.querySelector('#db-quick-lights').addEventListener('click', () => this.addLoad('lighting', 10, 1));
    this.body.querySelector('#db-quick-sockets').addEventListener('click', () => this.addLoad('socket', 5, 1));
    this.body.querySelector('#db-multi-lights').addEventListener('click', () => {
      const t = this._loadType('lighting');
      this.addLoad('lighting', t ? t.per_circuit : 10, 4);
    });
    this.body.querySelector('#db-multi-sockets').addEventListener('click', () => {
      const t = this._loadType('socket');
      this.addLoad('socket', t ? t.per_circuit : 6, 6);
    });

    // Bind
    this.body.querySelector('#db-auto-balance').addEventListener('click', () => {
      const n = this.autoBalance(comp);
      this.render();
      this._notifyEdited();
      this._status(n > 0 ? `Auto-balanced ${n} single-phase way(s) across R/W/B.${this._balanceNote || ''}`
                         : 'No single-phase ways to balance.');
    });
    this.body.querySelector('#db-fill-ecc').addEventListener('click', () => {
      const n = this.fillEcc(comp);
      this.render();
      this._notifyEdited();
      this._status(n > 0
        ? `Filled the ECC on ${n} way(s).`
        : 'Every way already has an ECC size.');
    });
    this.body.querySelector('#db-size-cables').addEventListener('click', () => CableSize.open(comp));
    this.body.querySelector('#db-set-maker').addEventListener('click', () => BreakerSet.open(comp));
    this.body.querySelector('#db-bks-open').addEventListener('click', () => BreakerSet.open(comp));
    const bksCopy = this.body.querySelector('#db-bks-copy');
    if (bksCopy) bksCopy.addEventListener('click', () => {
      const n = BreakerSet.copyToAll(comp);
      this._status(n ? `Breaker rules copied to ${n} other board${n === 1 ? '' : 's'}.` : 'No other boards.');
    });
    this.body.querySelector('#db-export-xlsx').addEventListener('click', () => this.exportXlsx(comp));
    const fileInput = this.body.querySelector('#db-import-file');
    this.body.querySelector('#db-import-xlsx').addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (file) this.importXlsx(comp, file);
      e.target.value = '';
    });
    this.body.querySelector('#db-add-row').addEventListener('click', () => {
      const w = this.newWay(circuits.length, this._sectionOverrides(comp));
      BreakerSet.fillNew(comp, w);
      circuits.push(w);
      this.render();
      this._notifyEdited();
    });
    this.body.querySelectorAll('.db-del-row').forEach(btn => {
      btn.addEventListener('click', () => {
        circuits.splice(parseInt(btn.dataset.idx), 1);
        this.render();
        this._notifyEdited();
      });
    });
    this.body.querySelectorAll('.db-sub-open[data-open-board]').forEach(btn => {
      btn.addEventListener('click', () => {
        if (typeof Schedules !== 'undefined' && Schedules._active) Schedules.selectBoard(btn.dataset.openBoard);
        else this.open(btn.dataset.openBoard);
      });
    });
    // Result cells open the full calculation behind the verdict.
    this.body.querySelectorAll('td.db-coord').forEach(td => {
      td.addEventListener('click', () => DbCoord.open(this.currentId, td.dataset.id));
    });
    this.body.querySelectorAll('td.db-res[data-res]').forEach(td => {
      td.addEventListener('click', () => this.showCalc(td.dataset.id, td.dataset.res));
    });
    this.body.querySelectorAll('.db-unpin').forEach(btn => {
      btn.addEventListener('click', () => {
        const c = circuits[parseInt(btn.dataset.idx)];
        if (c) this._unpinWay(comp, c);
      });
    });
    // ── Spreadsheet-style editing ──
    // change: write through to the model. Full re-render ONLY when poles
    // changes (it toggles the phase select); otherwise refresh just the
    // bars/totals so focus and cursor position survive rapid entry.
    // Bound by [data-k], NOT by `#db-rows input` — the row's selection checkbox
    // is an input inside #db-rows too, and it carries no field key, so the broad
    // selector had every tick writing c[undefined] = "on" onto the way and
    // dirtying the project on what is meant to be a read-only gesture.
    this.body.querySelectorAll('#db-rows [data-k]').forEach(inp => {
      inp.addEventListener('change', (e) => {
        const tr = e.target.closest('tr');
        const c = circuits[parseInt(tr.dataset.idx)];
        if (!c) return;
        const k = e.target.dataset.k;
        const typed = e.target.value;
        const out = this._setWayField(comp, c, k, typed);
        if (out === 'duplicate') {
          e.target.value = e.target.defaultValue;
          if (typeof UI !== 'undefined' && UI.toast) UI.toast(`Way ${String(typed).trim()} already exists on this board.`, 'warning');
          return;
        }
        if (out === 'el_blocked') {
          e.target.value = e.target.defaultValue;
          if (typeof UI !== 'undefined' && UI.toast) UI.toast(this._blockMsg, 'warning');
          return;
        }
        if (out === 'conduit') { this._paintConduit(comp); this._notifyEdited(); return; }
        if (k === 'breaker_a' || k === 'curve') this._refreshDeviceCell(tr, c);
        if (out === 'render') this.render();
        else this.refreshTotals(comp);
        this._paintConduit(comp);
      });
    });
    this._bindConduitApply(comp);

    // Excel-style grid (grid.js): selection, Enter/Tab/arrow navigation,
    // copy, fill-down, no number stepping. Column order is the VISUAL order of
    // the [data-k] cells, which NAV_COLS mirrors for pasted blocks.
    const NAV_COLS = ['way', ...(DBSections.has(comp) ? ['section'] : []), 'description', 'breaker_a', 'device', 'load_va', 'contactor', 'meter', 'poles', 'phase',
      'curve', 'el_group', 'leakage_ma', 'cable_mm2', 'ecc_mm2', 'ecc_construction', 'cable_m',
      'demand_factor', 'power_factor', 'conduit_tag', 'conduit_type', 'conduit_size'];
    this._focusCell = (row, k) => {
      const el = this.body.querySelector(`#db-rows tr[data-idx="${row}"] [data-k="${k}"]`);
      if (el) { el.focus(); if (el.select) el.select(); }
    };
    GridTable.attach(this.body.querySelector('#db-rows'), {
      cells: '[data-k]',
      // Enter on the last row appends a way and lands in the same column.
      onAddRow: (cell) => {
        const k = cell.dataset.k;
        const w = this.newWay(circuits.length);
        BreakerSet.fillNew(comp, w);
        circuits.push(w);
        this.render();
        this._focusCell(circuits.length - 1, k);
      },
      // A pasted block is applied to the circuit data directly (clamping DF/PF,
      // the 3P ⇒ RWB rule, curve letters) and rows are appended as needed.
      onPaste: ({ cell, rows }) => {
        // A folded group's columns are hidden, so a pasted block lands in the
        // columns the user can SEE — the same ones Tab walks through.
        const folded = this._foldedKeys();
        const cols = NAV_COLS.filter(k => !folded.has(k));
        const startRow = parseInt(cell.closest('tr').dataset.idx);
        const startCol = cols.indexOf(cell.dataset.k);
        if (isNaN(startRow) || startCol < 0) return false;
        this._pasteBlock(circuits, startRow, startCol, rows, cols);
        return true;
      },
    });
  },

  // Apply a pasted block (rows of cell strings) to the circuits, from
  // (startRow, startCol) in NAV_COLS order, appending ways as needed. Numbers
  // go through GridTable.cleanNumber, so "1 250,5" or "R 25" paste correctly;
  // anything that isn't a number is skipped and reported, never read as 0.
  _pasteBlock(circuits, startRow, startCol, lines, NAV_COLS) {
    const NUM = ['breaker_a', 'leakage_ma', 'cable_mm2', 'ecc_mm2', 'cable_m', 'load_va', 'demand_factor', 'power_factor'];
    let bad = 0;
    for (let li = 0; li < lines.length; li++) {
      const rowIdx = startRow + li;
      while (rowIdx >= circuits.length) {
        circuits.push(this.newWay(circuits.length, { phase: 'R' }));
      }
      const c = circuits[rowIdx];
      const vals = lines[li];
      for (let vi = 0; vi < vals.length && startCol + vi < NAV_COLS.length; vi++) {
        const key = NAV_COLS[startCol + vi];
        const raw = String(vals[vi]).trim();
        if (raw === '') continue;
        if (NUM.includes(key)) {
          const n = GridTable.cleanNumber(raw);
          if (isNaN(n)) { bad++; continue; }
          if (key === 'demand_factor') c[key] = Math.min(1, Math.max(0, n));
          else if (key === 'power_factor') c[key] = Math.min(1, Math.max(0.05, n));
          else c[key] = n;
        } else if (key === 'poles') {
          const r = this._parsePolesPhase(raw, wayIsLL(c) ? c.phase : wayIs3(c) ? 'RWB' : c.phase);
          c.poles = r.poles; c.phase = r.phase;
        } else if (key === 'phase') {
          const r = this._parsePolesPhase(c.poles, raw);
          if (raw.toUpperCase().replace(/[^RWB]/g, '').length >= 2 && r.poles === '2P') { c.poles = '2P'; c.phase = r.phase; }
          else if (r.phase === 'RWB') { c.poles = r.poles; c.phase = 'RWB'; }
          else if (!wayIsMulti(c)) c.phase = r.phase;
        } else if (key === 'curve') {
          if (['B', 'C', 'D'].includes(raw.toUpperCase())) c.curve = raw.toUpperCase();
        } else if (key === 'contactor') {
          const board = AppState.components.get(this.currentId);
          const k = /^(-|—|none)$/i.test(raw) ? null : DBControls.wayContactor(board, { contactor: raw });
          if (k) c.contactor = k.id; else if (/^(-|—|none)$/i.test(raw)) delete c.contactor; else bad++;
        } else if (key === 'meter') {
          const board = AppState.components.get(this.currentId);
          const m = /^(-|—|none)$/i.test(raw) ? null : DBMeters.wayMeter(board, { meter: raw });
          if (m) c.meter = m.id; else if (/^(-|—|none)$/i.test(raw)) delete c.meter; else bad++;
        } else if (key === 'section') {
          const sc = DBSections.list(AppState.components.get(this.currentId)).find(x => String(x.name || '').toLowerCase() === raw.toLowerCase() || (x.prefix && String(x.prefix).toLowerCase() === raw.toLowerCase()));
          if (sc) c.section = sc.id; else bad++;
        } else if (key === 'conduit_type') {
          const t = Conduit.parseType(raw);
          if (t || /^(-|—|none)$/i.test(raw)) { c.conduit_type = t; c.conduit_size = ''; } else bad++;
        } else if (key === 'conduit_size') {
          c.conduit_size = /^auto$/i.test(raw) ? '' : raw.replace(/x/i, '×');
        } else {
          c[key] = raw;
        }
      }
    }
    Conduit.syncGroups(circuits);
    this.render();
    this._notifyEdited();
    const stPaste = this.elStraddles(AppState.components.get(this.currentId));
    if (stPaste.length && typeof UI !== 'undefined' && UI.toast) UI.toast(this._straddleText(stPaste[0]) + ' Fix it in the Earth leakage panel.', 'warning');
    this._status(`Pasted ${lines.length} row(s) into the schedule.` + (bad ? ` ${bad} value(s) were not numbers and were skipped.` : ''));
  },

  // Refresh the phase bars, EL leakage panel and totals strip in place (no
  // table re-render, so the focused cell keeps focus during rapid entry)
  refreshTotals(comp) {
    this._refreshElPanel(comp);
    this._paintFla(comp);
    this._paintSummaries(comp);
    const totals = this.recompute(comp);
    const ph = totals.phaseVa;
    const phTotal = ph.R + ph.W + ph.B;
    const phMax = Math.max(ph.R, ph.W, ph.B, 1);
    this.body.querySelectorAll('.db-phase-row').forEach((row, i) => {
      const p = ['R', 'W', 'B'][i];
      const pct = phTotal > 0 ? (ph[p] / phTotal * 100) : 0;
      row.querySelector('.db-phase-fill').style.width =
        `${phTotal > 0 ? Math.max(2, ph[p] / phMax * 100) : 2}%`;
      row.querySelector('.db-phase-val').textContent =
        `${(ph[p] / 1000).toFixed(2)} kVA (${pct.toFixed(0)}%)`;
    });
    const strip = this.body.querySelector('#db-totals-strip');
    if (strip) strip.innerHTML = this._totalsHtml(comp, totals);
  },

  // The board totals on the line above the grid (the phase split is the bars).
  _totalsHtml(comp, totals) {
    const div = comp.props.board_diversity || 1;
    return `<span>Connected <strong>${totals.connectedKva.toFixed(2)} kVA</strong></span>
      <span title="Diversified demand: connected load × each way's demand factor × the board diversity (${div})">Demand <strong>${totals.demandKva.toFixed(2)} kVA</strong> · ${this._ampsLabel(comp, totals)}</span>
      <span>PF <strong>${totals.pf.toFixed(3)}</strong></span>`;
  },

  // ── Sort by way number ─────────────────────────────────────────────
  // Numeric-aware in-place sort (keeps the array reference the render-time
  // closures capture) so "1, 2, 10" order rather than "1, 10, 2".
  _sortByWay(comp) {
    (comp.props.circuits || []).sort((a, b) =>
      String(a.way ?? '').localeCompare(String(b.way ?? ''),
        undefined, { numeric: true, sensitivity: 'base' }));
  },

  // ── Bulk selection + edit ───────────────────────────────────────────
  // Reflect the header "select all" tri-state from the current selection.
  _syncSelectAll() {
    const selAll = this.body && this.body.querySelector('#db-select-all');
    if (!selAll) return;
    const comp = AppState.components.get(this.currentId);
    const total = comp ? this._visibleWays(comp).length : 0;
    const sel = this._selected.size;
    selAll.checked = total > 0 && sel === total;
    selAll.indeterminate = sel > 0 && sel < total;
  },

  // Repaint the selection state IN PLACE — row highlight, checkbox, header
  // tri-state and the bulk panel. Never re-renders: selection is a browsing
  // gesture, and a full render() would throw away scroll position and the
  // caret of whatever cell the user was mid-way through editing.
  _paintSelection() {
    if (!this.body) return;
    this.body.querySelectorAll('#db-rows tr[data-id]').forEach(tr => {
      const on = this._selected.has(tr.dataset.id);
      tr.classList.toggle('db-selected', on);
      const cb = tr.querySelector('.db-row-sel');
      if (cb) cb.checked = on;
    });
    this._syncSelectAll();
    this._refreshBulkBar();
    // "+ Contactor for the ticked ways" follows the selection.
    if (this.currentId) this._refreshControls(AppState.components.get(this.currentId));
  },

  // A way's Device list is filtered by its own Breaker (A) + Curve, so editing
  // either rebuilds just that cell's options instead of re-rendering the grid.
  _refreshDeviceCell(tr, c) {
    const sel = tr && tr.querySelector('.db-device-sel');
    if (!sel) return;
    const f = { a: c.breaker_a, curve: c.curve };
    sel.innerHTML = DbCoord.optionsHtml(c.device || '', null, f);
    sel.title = DbCoord.filterNote(f) + ' — ' + DbCoord.FILTER_TIP;
  },

  // The bulk-edit panel appears only while ≥1 way is selected. Every editable
  // field is present at once — blank means "leave unchanged" — so setting a run
  // of ways to 20 A / curve C / 2.5 mm² / 25 m is one Apply, not four.
  _refreshBulkBar() {
    const wrap = this.body && this.body.querySelector('#db-bulk-bar');
    if (!wrap) return;
    const n = this._selected.size;
    // The side panel shows bulk edit OR the board settings, never both.
    const side = this.body.querySelector('#db-side');
    if (side) side.classList.toggle('db-side-bulk', n > 0);
    if (side && typeof Schedules !== 'undefined' && Schedules._syncSide) Schedules._syncSide(n > 0);
    if (n === 0) { wrap.innerHTML = ''; wrap.style.display = 'none'; return; }
    wrap.style.display = '';

    // Already open: only the count changed. Patch the text rather than rebuild
    // the panel — rebuilding would blur whatever field is being typed into.
    const countEl = wrap.querySelector('#db-bulk-count');
    if (countEl) {
      countEl.textContent = n;
      this._refreshBulkDevice(wrap);
      const applyBtn = wrap.querySelector('#db-bulk-apply');
      if (applyBtn) applyBtn.textContent = `Apply to ${n} way${n === 1 ? '' : 's'}`;
      return;
    }

    const fields = this._BULK_FIELDS.map(f =>
      (f.grp ? `<h4 class="db-bulk-grp">${escHtml(f.grp)}</h4>` : '') + this._bulkFieldHtml(f)).join('');
    wrap.innerHTML = `
      <div class="db-bulk">
        <div class="db-bulk-head">
          <strong>Bulk edit</strong>
          <span class="db-bulk-n"><span id="db-bulk-count">${n}</span> selected</span>
          <span class="db-bulk-hint">Blank fields leave the ways unchanged.</span>
        </div>
        <div class="db-bulk-fields">${fields}</div>
        <div class="db-bulk-actions">
          <button class="btn-small btn-primary" id="db-bulk-apply"
            title="Apply every value entered above to all selected ways">Apply to ${n} way${n === 1 ? '' : 's'}</button>
          <span class="db-bulk-sep"></span>
          <button class="btn-small" id="db-bulk-delete" title="Remove all selected ways">Delete selected</button>
          <button class="btn-small" id="db-bulk-clear" title="Clear the selection">Clear</button>
          <button class="btn-small" id="db-bulk-maker" title="Set the ticked ways to one manufacturer's breakers">Set manufacturer…</button>
          ${this._xferHtml()}
        </div>
      </div>`;

    // Draft values live on the module so they survive the re-render that every
    // Apply triggers — same reason _elOpen does (see _refreshElPanel).
    wrap.querySelectorAll('[data-bk]').forEach(el => {
      const k = el.dataset.bk;
      if (this._bulkDraft[k] != null) el.value = this._bulkDraft[k];
      const remember = () => {
        this._bulkDraft[k] = el.value;
        if (k === 'breaker_a' || k === 'curve') this._refreshBulkDevice(wrap);
      };
      el.addEventListener('input', remember);
      el.addEventListener('change', remember);
    });
    // Manufacturer / type narrow the Device list only — they are not fields.
    const maker = wrap.querySelector('[data-bkf="maker"]');
    if (maker) maker.addEventListener('change', () => { this._bulkDraft.dev_maker = maker.value; this._refreshBulkDevice(wrap); });
    wrap.querySelectorAll('[data-bkt]').forEach(btn => btn.addEventListener('click', () => {
      this._bulkDraft.dev_type = btn.dataset.bkt;
      this._refreshBulkDevice(wrap);
    }));
    this._refreshBulkDevice(wrap);
    wrap.querySelector('#db-bulk-apply').addEventListener('click', () => this._applyBulkAll());
    wrap.querySelector('#db-bulk-delete').addEventListener('click', () => this._bulkDelete());
    const xferTarget = wrap.querySelector('#db-xfer-target');
    if (xferTarget) {
      wrap.querySelector('#db-xfer-move').addEventListener('click', () => this.transferSelected(xferTarget.value, true));
      wrap.querySelector('#db-xfer-copy').addEventListener('click', () => this.transferSelected(xferTarget.value, false));
    }
    wrap.querySelector('#db-bulk-maker').addEventListener('click', () =>
      BreakerSet.open(AppState.components.get(this.currentId), { ways: 'selected' }));
    wrap.querySelector('#db-bulk-clear').addEventListener('click', () => {
      this._selected.clear();
      this._selAnchor = null;
      this._paintSelection();
    });
  },

  // The bulk Device list is filtered by the Breaker (A) + Curve typed in the
  // panel, else by the value every selected way already shares.
  _bulkDeviceFilter(wrap) {
    const comp = AppState.components.get(this.currentId);
    const ways = ((comp && comp.props.circuits) || []).filter(c => this._selected.has(c.id));
    const common = (k) => {
      const vs = new Set(ways.map(c => String(c[k] ?? '')));
      return vs.size === 1 ? [...vs][0] : '';
    };
    const typed = (k) => {
      const el = wrap.querySelector(`[data-bk="${k}"]`);
      return el ? String(el.value).trim() : '';
    };
    return { a: typed('breaker_a') || common('breaker_a'), curve: typed('curve') || common('curve'),
      maker: this._bulkDraft.dev_maker || '', type: this._bulkDraft.dev_type || '' };
  },

  _refreshBulkDevice(wrap) {
    const sel = wrap.querySelector('[data-bk="device"]');
    if (!sel) return;
    const f = this._bulkDeviceFilter(wrap);
    const keep = sel.value || this._bulkDraft.device || '';
    sel.innerHTML = DbCoord.optionsHtml('', null, f,
      { lead: '<option value="">—</option>', genericValue: 'generic' });
    // A draft pick that the new filter dropped falls back to "no change".
    sel.value = [...sel.options].some(o => o.value === keep) ? keep : '';
    if (sel.value !== keep) this._bulkDraft.device = sel.value;
    const note = wrap.querySelector('#db-bulk-devnote');
    if (note) note.textContent = DbCoord.filterNote(f);
    // The manufacturer list is read from the library each time, so a newly
    // imported maker shows up without any change here.
    const maker = wrap.querySelector('[data-bkf="maker"]');
    if (maker) {
      const makers = DbCoord.makers();
      if (f.maker && !makers.some(m => m.key === f.maker)) { f.maker = ''; this._bulkDraft.dev_maker = ''; }
      maker.innerHTML = '<option value="">All manufacturers</option>' + makers.map(m =>
        `<option value="${escHtml(m.key)}"${m.key === f.maker ? ' selected' : ''}>${escHtml(m.label)}</option>`).join('');
    }
    wrap.querySelectorAll('[data-bkt]').forEach(btn => btn.setAttribute('aria-pressed', String(btn.dataset.bkt === f.type)));
  },

  // One labelled control. Selects carry a leading blank "—" option so "no
  // change" is expressible; text/number fields use empty for the same.
  _bulkFieldHtml(f) {
    const title = f.title ? ` title="${escHtml(f.title)}"` : '';
    let ctl;
    if (f.type === 'device') {
      // Options are filled by _refreshBulkDevice once the panel is in the DOM.
      const types = [['', 'All'], ['mcb', 'MCB'], ['mccb', 'MCCB'], ['acb', 'ACB']];
      return `<div class="db-bulk-f db-bulk-f-full db-bulk-dev">
        <span title="${escHtml(DbCoord.FILTER_TIP)}">Device <span class="db-info" aria-hidden="true">i</span></span>
        <div class="db-devfilter">
          <label>Manufacturer <select data-bkf="maker" title="Narrow the Device list to one manufacturer"><option value="">All manufacturers</option></select></label>
          <div class="db-devtype" role="group" aria-label="Breaker type">${types.map(([k, l]) =>
            `<button type="button" class="db-devtype-b" data-bkt="${k}" aria-pressed="false">${l}</button>`).join('')}</div>
        </div>
        <select data-bk="device" class="db-device-sel" aria-label="Device" title="${escHtml(DbCoord.FILTER_TIP)}"><option value="">—</option></select>
        <em id="db-bulk-devnote"></em></div>`;
    }
    if (f.type === 'select') {
      ctl = `<select data-bk="${escHtml(f.k)}"${title}><option value="">—</option>${f.opts
        .map(o => `<option value="${o}">${o}</option>`).join('')}</select>`;
    } else if (f.type === 'number' && (f.k === 'cable_mm2' || f.k === 'ecc_mm2')) {
      // Same searchable preferred-size combobox as the grid cells.
      ctl = `<input type="text" inputmode="decimal" list="db-mm2-datalist" data-bk="${escHtml(f.k)}"
        style="width:${escHtml(f.width)}px" placeholder="—"${title}>`;
    } else if (f.type === 'number') {
      const step = (f.k === 'demand_factor' || f.k === 'power_factor') ? '0.05' : '1';
      ctl = `<input type="number" data-bk="${escHtml(f.k)}" step="${step}"
        style="width:${escHtml(f.width)}px" placeholder="—"${title}>`;
    } else {
      ctl = `<input type="text" data-bk="${escHtml(f.k)}"
        style="${f.full ? 'flex:1;min-width:220px' : `width:${f.width || 120}px`}" placeholder="—"${title}>`;
    }
    return `<label class="db-bulk-f${f.full ? ' db-bulk-f-full' : ''}">
      <span>${escHtml(f.label)}</span>${ctl}${f.unit ? `<em>${escHtml(f.unit)}</em>` : ''}</label>`;
  },

  // Write one field onto one way, applying exactly the consistency rules the
  // per-cell change handler uses (poles↔phase, plan-sync pin flags).
  _applyBulkField(c, key, val) {
    if (typeof DBFeeders !== 'undefined' && DBFeeders.lockReason(c, key)) return;   // the SLD owns it
    if (key === 'cable_mm2') { c.cable_locked = true; delete c.cable_by; }
    if (key === 'device') {
      // 'generic' is the explicit "no library device" pick ('' means no change).
      if (val === 'generic') c.device = ''; else DbCoord.applyToWay(c, val);
      return;
    }
    c[key] = val;
    // Same rule as a cell edit: a hand-set rating or curve drops the library pick.
    if ((key === 'breaker_a' || key === 'curve') && c.device) BreakerSet.follow(AppState.components.get(this.currentId), c);
    if (key === 'poles') {
      this._applyPoles(c, val);
    } else if (key === 'phase' && wayIs3(c)) {
      c.phase = 'RWB';   // 3-phase ways stay RWB regardless of the picked phase
    }
    // Mirror the per-cell pin behaviour so a plan sync can't overwrite the
    // bulk edit on a plan-driven way.
    if (Number(c.plan_qty) > 0) {
      if (key === 'load_va') c._manualLoadOverride = true;
      else if (key === 'cable_m') c._cableManual = true;
      else if (key === 'description') c._nameOverride = true;
      else if (key === 'poles' || key === 'phase') c._polesManual = true;
    }
  },

  // Read every field that has a value, then apply them all to every selected
  // way. _BULK_FIELDS order is the apply order — poles before phase, so a
  // 1P→3P change doesn't get its forced RWB undone by a phase value in the
  // same submit.
  _applyBulkAll() {
    const comp = AppState.components.get(this.currentId);
    const wrap = this.body && this.body.querySelector('#db-bulk-bar');
    if (!comp || !wrap) return;

    const changes = [];
    const rejected = [];
    for (const f of this._BULK_FIELDS) {
      const el = wrap.querySelector(`[data-bk="${f.k}"]`);
      if (!el) continue;
      const raw = String(el.value).trim();
      if (raw === '') continue;                    // blank = leave unchanged
      if (f.type === 'number') {
        // A blank ECC means "Table 54.7 minimum", which blank can no longer
        // express here (it means "no change") — so `auto` is the keyword.
        if ((f.k === 'ecc_mm2' || f.k === 'disconnect_time_s') && /^auto$/i.test(raw)) { changes.push({ f, val: null }); continue; }
        let v = parseFloat(raw);
        if (isNaN(v)) { rejected.push(f.label); continue; }
        if (f.k === 'demand_factor') v = Math.min(1, Math.max(0, v));
        else if (f.k === 'power_factor') v = Math.min(1, Math.max(0.05, v));
        else v = Math.max(0, v);
        changes.push({ f, val: v });
      } else {
        changes.push({ f, val: raw });
      }
    }
    if (!changes.length) {
      this._status(rejected.length
        ? `Not a number: ${rejected.join(', ')}. Nothing applied.`
        : 'Enter at least one value to apply.');
      return;
    }

    let count = 0;
    const elSkipped = [];
    for (const c of comp.props.circuits || []) {
      if (!this._selected.has(c.id)) continue;
      for (const ch of changes) {
        if ((ch.f.k === 'el_group' || ch.f.k === 'contactor') && this._elBlockMsg(comp, c, { [ch.f.k]: ch.val })) {
          elSkipped.push(String(c.way ?? '')); continue;   // would put an EL group across a contactor
        }
        this._applyBulkField(c, ch.f.k, ch.val);
      }
      count++;
    }
    if (elSkipped.length && typeof UI !== 'undefined' && UI.toast) {
      UI.toast(`Way ${[...new Set(elSkipped)].join(', ')} skipped: an EL group cannot straddle a switched section.`, 'warning');
    }
    // Single-phase EL groups stay on one phase: a phase set here moves each
    // touched group whole; ways that joined a group take its phase.
    const keys = new Set(changes.map(ch => ch.f.k));
    if (keys.has('phase') || keys.has('el_group') || keys.has('poles')) {
      const pinned = new Map();
      if (keys.has('phase')) {
        for (const c of comp.props.circuits || []) {
          const g = this._elGroupOf(c);
          if (this._selected.has(c.id) && g && !wayIsMulti(c)) pinned.set(g, c.phase);
        }
      }
      this._syncElPhases(comp, pinned, this._selected);
    }
    this.render();          // selection and the typed draft survive on the module
    this._notifyEdited();
    const set = changes.map(ch => ch.f.label).join(', ');
    this._status(`Set ${set} on ${count} way${count === 1 ? '' : 's'}.`
      + (rejected.length ? ` Skipped ${rejected.join(', ')} — not a number.` : ''));
  },

  _bulkDelete() {
    const comp = AppState.components.get(this.currentId);
    if (!comp) return;
    // A feeder drawn on the SLD stays: it is removed on the single line.
    const drawn = (c) => c.type === 'feeder_db' && c.sld;
    const keep = (comp.props.circuits || []).filter(c => !this._selected.has(c.id) || drawn(c));
    const removed = comp.props.circuits.length - keep.length;
    // Mutate in place so the render-time closures keep their array reference.
    comp.props.circuits.length = 0;
    comp.props.circuits.push(...keep);
    this._selected.clear();
    this._selAnchor = null;
    this.render();
    this._notifyEdited();
    this._status(`Removed ${removed} selected way(s).`);
  },

  // ── Move / copy ways to another board ───────────────────────────────
  _otherBoards() {
    return [...AppState.components.values()]
      .filter(c => c.type === 'distribution_board' && c.id !== this.currentId)
      .sort((a, b) => String(a.props.name || a.id)
        .localeCompare(String(b.props.name || b.id), undefined, { numeric: true }));
  },
  _xferHtml() {
    const boards = this._otherBoards();
    if (!boards.length) return '';
    const opts = boards.map(b => `<option value="${escHtml(b.id)}">${escHtml(b.props.name || b.id)}</option>`).join('');
    return `
          <span class="db-bulk-sep"></span>
          <label class="db-xfer">To board <select id="db-xfer-target" title="Board to move or copy the selected ways to">${opts}</select></label>
          <button class="btn-small" id="db-xfer-move" title="Move the selected ways to that board — they are removed here and added after its last way">Move</button>
          <button class="btn-small" id="db-xfer-copy" title="Copy the selected ways to that board — the copies are ordinary ways, not linked to plan devices">Copy</button>`;
  },
  // The plan board (bd_db) linked to an SLD board, or null.
  _planBoardFor(comp) {
    if (!comp || typeof AppState.planAllElements !== 'function') return null;
    return AppState.planAllElements().find(e => e.type === 'bd_db' && e.sldId === comp.id) || null;
  },

  // Move (or copy) the selected ways to another board. They are appended
  // after the target's highest way number, keeping their order. Sub-board
  // feeder ways stay put — they belong to the SLD topology. A MOVED way that
  // the plan drives takes its tagged devices with it when the target board is
  // on the plan too; otherwise it stays (a copy is always a plain way).
  transferSelected(targetId, move) {
    const src = AppState.components.get(this.currentId);
    const dst = AppState.components.get(targetId);
    if (!src || !dst || dst === src || dst.type !== 'distribution_board') return;
    if (!Array.isArray(dst.props.circuits)) dst.props.circuits = [];
    this._ensureWayIds(dst);
    this._ensurePf(dst);

    const picked = (src.props.circuits || []).filter(c => this._selected.has(c.id));
    const skipped = [];
    const srcPlan = move ? this._planBoardFor(src) : null;
    const dstPlan = move ? this._planBoardFor(dst) : null;
    const todo = picked.filter(c => {
      if (c.type === 'feeder_db') { skipped.push(`way ${c.way} feeds a sub-board`); return false; }
      if (move && Number(c.plan_qty) > 0 && !dstPlan) {
        skipped.push(`way ${c.way} is driven by plan devices and ${dst.props.name || dst.id} is not on the plan`);
        return false;
      }
      return true;
    });
    if (!todo.length) {
      this._status(`Nothing ${move ? 'moved' : 'copied'} — ${skipped.join('; ')}.`);
      return;
    }

    const nums = dst.props.circuits.map(c => parseInt(c.way, 10)).filter(n => !isNaN(n));
    let next = (nums.length ? Math.max(...nums) : 0) + 1;
    const PLAN_FLAGS = ['plan_qty', '_manualLoadOverride', '_cableManual', '_nameOverride', '_polesManual', '_orphaned'];
    const planEls = (move && typeof AppState.planAllElements === 'function') ? AppState.planAllElements() : [];
    const added = [];
    for (const c of todo) {
      const oldWay = String(c.way);
      const way = String(next++);
      if (move) {
        // Same object, same stable id — plan devices tagged by id follow it.
        // Unless the target board already uses that id (older projects reused
        // ids across boards): then it takes a fresh one, and its devices too.
        const oldId = c.id;
        if (dst.props.circuits.some(x => x.id === oldId)) c.id = this._wayId();
        if (Number(c.plan_qty) > 0 && dstPlan) {
          for (const el of planEls) {
            const p = el.props || {};
            const byId = p.circuitWid === oldId && srcPlan && p.circuitDbId === srcPlan.id;
            const byNum = !p.circuitWid && srcPlan && p.circuitDbId === srcPlan.id && String(p.circuitNo) === oldWay;
            if (byId || byNum) { p.circuitDbId = dstPlan.id; p.circuitWid = c.id; p.circuitNo = way; }
          }
        }
        c.way = way;
        dst.props.circuits.push(c);
      } else {
        const copy = JSON.parse(JSON.stringify(c));
        for (const k of PLAN_FLAGS) delete copy[k];
        copy.id = this._wayId();
        copy.way = way;
        dst.props.circuits.push(copy);
      }
      added.push(way);
    }
    if (move) {
      const gone = new Set(todo.map(c => c.id));
      const keep = src.props.circuits.filter(c => !gone.has(c.id));
      src.props.circuits.length = 0;       // in place: render closures hold this array
      src.props.circuits.push(...keep);
    }
    this.recompute(dst);
    this._normalizeElRatings(dst);

    // A move changes this board, so commit() runs the usual ritual (dirty,
    // results cleared, one undo snapshot covering both boards). A copy leaves
    // this board untouched, so the ritual is done here for the target.
    if (!this.commit()) {
      AppState.dirty = true;
      AppState.invalidateResults();
      if (typeof UndoManager !== 'undefined') UndoManager.snapshot();
      Canvas.render();
    }
    if (move && typeof PlanMarkup !== 'undefined' && PlanMarkup._active && PlanMarkup.refreshProps) PlanMarkup.refreshProps();

    this._selected.clear();
    this._selAnchor = null;
    this.render();
    if (typeof Schedules !== 'undefined') {
      Schedules.render();
      if (Schedules._checkRan && Schedules._scheduleCheck) Schedules._scheduleCheck();
    }
    const range = added.length > 1 ? `ways ${added[0]}–${added[added.length - 1]}` : `way ${added[0]}`;
    this._status(`${move ? 'Moved' : 'Copied'} ${todo.length} way${todo.length === 1 ? '' : 's'} to `
      + `${dst.props.name || dst.id} as ${range}.` + (skipped.length ? ` Skipped: ${skipped.join('; ')}.` : ''));
  },

  // ── EL group leakage panel ──────────────────────────────────────────
  // One row per EL group: an IΔn selector, the group's standing leakage vs
  // its 30%-of-IΔn limit, and a nuisance-trip flag when exceeded.
  // Collapsed by default and parked below the grid — the schedule itself is
  // what the user works in, so the panel only claims height when opened. The
  // summary line still carries the verdict, so an over-limit group is visible
  // without expanding.
  _elOpen: false,

  // Type tooltip: which residual currents each RCD type detects (IEC 60755).
  EL_TYPE_HELP: {
    AC: 'Type AC: trips on sinusoidal AC residual current only. Suits plain resistive loads (heaters, incandescent lighting). A DC component can blind it, so it is discouraged for electronic loads.',
    A: 'Type A: AC plus pulsating DC residual current. The usual choice today: LED drivers, switch-mode supplies, dimmers, single-phase drives.',
    F: 'Type F: everything in A, plus mixed-frequency residual current. Single-phase circuits with variable-speed drives (washing machines, heat pumps).',
    B: 'Type B: everything in F, plus smooth DC and high-frequency residual current. Three-phase rectifier loads: three-phase drives, EV chargers, UPS, PV inverters.',
  },
  EL_TYPE_TIP: 'RCD type (IEC 60755): which kinds of residual current the unit detects.\n'
    + 'AC: sinusoidal AC only (plain resistive loads).\n'
    + 'A: AC + pulsating DC (LED drivers, switch-mode supplies, single-phase drives). The usual choice.\n'
    + 'F: A + mixed-frequency (single-phase variable-speed drives).\n'
    + 'B: F + smooth DC and high frequency (three-phase drives, EV chargers, UPS, PV inverters).',

  _elParamsHtml(comp, g) {
    const u = this.elUnit(comp, g);
    const ratingList = (typeof DB_EL_RATINGS_MA !== 'undefined') ? DB_EL_RATINGS_MA : [10, 30, 100, 300, 500];
    const custom = u.custom || !ratingList.includes(u.idn_ma);
    const e = escHtml(g);
    const sel = (key, val, opts, title) => `<select data-elu="${e}" data-key="${escHtml(key)}" title="${escHtml(title || '')}">${opts.map(([v, l]) =>
      `<option value="${v}"${String(v) === String(val) ? ' selected' : ''}>${escHtml(l)}</option>`).join('')}</select>`;
    const typeOpts = ['AC', 'A', 'F', 'B'].map(t => [t, 'Type ' + t]);
    const amps = this.EL_STD_RATINGS_A.includes(u.rating_a) ? this.EL_STD_RATINGS_A : [...this.EL_STD_RATINGS_A, u.rating_a].sort((a, b) => a - b);
    return `
      <div class="db-el-params" style="display:flex;align-items:center;gap:6px 8px;flex-wrap:wrap;margin:2px 0 6px 0;font-size:12px;">
        ${sel('device', u.device, [['breaker', 'Breaker'], ['isolator', 'Isolator']], 'Breaker: the unit also protects the ways against overcurrent. Isolator: switches and detects earth leakage only; the ways\' own breakers protect against overcurrent.')}
        ${sel('rating_a', u.rating_a, amps.map(a => [a, a + ' A']), 'Rated current of the unit')}
        ${u.device === 'breaker' ? sel('curve', u.curve, ['B', 'C', 'D'].map(c => [c, 'Curve ' + c]), 'Trip curve of the breaker')
          + `<input type="number" data-elu="${e}" data-key="ka" value="${escHtml(String(u.ka))}" min="1" step="0.5" style="width:54px" title="Breaking capacity, kA"> kA` : ''}
        ${sel('idn_sel', custom ? 'custom' : u.idn_ma, [...ratingList.map(r => [r, r + ' mA']), ['custom', 'Custom…']], 'Rated residual current IΔn')}
        ${custom ? `<input type="number" data-elu="${e}" data-key="idn_custom" value="${escHtml(String(u.idn_ma))}" min="1" max="1000" step="1" style="width:62px" title="Custom IΔn, 1 to 1000 mA"> mA` : ''}
        <span title="${escHtml(this.EL_TYPE_TIP)}" style="display:inline-flex;align-items:center;gap:3px;">
          ${sel('type', u.type, typeOpts, this.EL_TYPE_TIP)}
          <span class="db-el-help" tabindex="0" aria-label="${escHtml(this.EL_TYPE_TIP)}" title="${escHtml(this.EL_TYPE_TIP)}" style="cursor:help;border:1px solid currentColor;border-radius:50%;width:15px;height:15px;font-size:10px;line-height:13px;text-align:center;opacity:.7;">?</span>
        </span>
        ${sel('delay', u.delay, [['', 'Instantaneous'], ['S', 'Selective (S)']], 'S: short time delay so a downstream unit trips first. Needs the upstream IΔn at least three times the downstream one.')}
      </div>`;
  },

  // Advisory checks for one unit.
  _elUnitNotes(comp, g) {
    const u = this.elUnit(comp, g);
    const ways = (comp.props.circuits || []).filter(c => this._elGroupOf(c) === g);
    const out = [];
    if (u.device === 'isolator') out.push('Isolator: this unit gives no overcurrent protection. The ways\' own breakers are the only protection.');
    if (u.idn_ma > 30 && ways.some(c => /socket|plug|outlet/i.test(c.description || '') && (Number(c.breaker_a) || 0) <= 32)) {
      out.push('IΔn above 30 mA on a group that feeds socket outlets (additional protection is 30 mA, IEC 60364-4-41 §415.1).');
    }
    if (u.type === 'AC' && ways.some(c => /drive|vfd|inverter|charger|ev\b|led|ups|pv/i.test(c.description || ''))) {
      out.push('Type AC on a way that looks electronic (drive, charger, inverter, LED, UPS): consider type A, F or B.');
    }
    const tc = this._elTypeDesc(u.type);
    return { notes: out, typeHelp: tc };
  },
  _elTypeDesc(t) { return this.EL_TYPE_HELP[t] || ''; },

  _elPanelHtml(comp) {
    const { groups, ungrouped, ratings } = this._leakageGroups(comp);
    if (groups.size === 0 && ungrouped < 0.05) return '';
    let overCount = 0;
    const straddles = this.elStraddles(comp);
    const rows = [...groups.entries()]
      .sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }))
      .map(([g, ma]) => {
        const idn = ratings[g];
        const limit = idn * DB_EL_STANDING_LIMIT;
        const over = ma > limit;
        if (over) overCount++;
        const poles = this.elPoles(comp, g);
        const phases = [...new Set((comp.props.circuits || [])
          .filter(c => this._elGroupOf(c) === g && !wayIsMulti(c)).map(c => c.phase))].filter(Boolean).sort();
        const split = poles === '1P' && phases.length > 1;
        const where = poles === '3P' ? 'all phases'
          : split ? `⚠ ways on ${phases.join(' + ')} — a single-phase unit feeds one phase` : (phases[0] ? `on ${phases[0]}` : '');
        const st = straddles.find(x => x.group === g);
        const stHtml = st ? `
            <div style="flex-basis:100%;color:#d32f2f;font-weight:600;">⚠ ${escHtml(this._straddleText(st))}
              ${st.parts.filter(p => p.hub).map(p => `<button class="btn-small" data-elfix="${escHtml(g)}" data-hub="${escHtml(p.hub)}" title="Give the ways of this group that are inside ${escHtml(p.tag)} a group of their own">Split off the ${escHtml(p.tag)} ways</button>`).join(' ')}
            </div>` : '';
        const notes = this._elUnitNotes(comp, g);
        return `
          <div style="display:flex;align-items:center;gap:6px 10px;font-size:12px;flex-wrap:wrap;margin-bottom:4px;">
            <span style="min-width:56px;"><strong>${/^el\b/i.test(g) ? '' : 'EL '}${escHtml(g)}</strong></span>
            <select data-elp="${escHtml(g)}" title="Single-phase (2-pole) unit: every way in the group is on its phase, and changing one way's phase moves the group. Three-phase (4-pole) unit: its ways can be on any phase.">
              <option value="1P"${poles === '1P' ? ' selected' : ''}>1-phase</option><option value="3P"${poles === '3P' ? ' selected' : ''}>3-phase</option></select>
            <span style="${split ? 'color:#d32f2f;font-weight:600;' : 'opacity:0.75;'}">${escHtml(where)}</span>
            <span style="min-width:170px;${over ? 'color:#d32f2f;font-weight:600;' : ''}">${ma.toFixed(1)} mA standing / ${limit.toFixed(1)} mA limit</span>
            <span style="${over ? 'color:#d32f2f;' : 'opacity:0.65;'}">${over
              ? '⚠ nuisance-trip risk — move ways to another EL group'
              : '✓ within 30% of IΔn'}</span>
            ${stHtml}
            <div style="flex-basis:100%;">${this._elParamsHtml(comp, g)}</div>
            ${notes.notes.map(n => `<div style="flex-basis:100%;color:#b26a00;">⚠ ${escHtml(n)}</div>`).join('')}
          </div>`;
      }).join('');
    const ung = ungrouped >= 0.05
      ? `<div style="font-size:12px;opacity:0.65;">No EL group: ${ungrouped.toFixed(1)} mA standing (ways without earth-leakage protection)</div>`
      : '';
    const nGroups = groups.size;
    const verdict = overCount > 0
      ? `<span class="db-el-badge st-fail">⚠ ${overCount} over limit</span>`
      : `<span class="db-el-badge st-pass">✓ all within 30% of IΔn</span>`;
    return `
      <details class="db-el-details"${this._elOpen ? ' open' : ''}>
        <summary>Standing earth leakage
          <span class="db-el-count">${nGroups} EL group${nGroups === 1 ? '' : 's'}</span>
          ${nGroups > 0 ? verdict : ''}
          ${straddles.length ? `<span class="db-el-badge st-fail">⚠ ${straddles.length} across a contactor</span>` : ''}
          <span class="db-el-ref">IEC 60364-5-53 §531.3.2 — limit 30% of IΔn</span>
        </summary>
        <div class="db-el-body">${rows}${ung}</div>
      </details>`;
  },

  _refreshElPanel(comp) {
    const wrap = this.body.querySelector('#db-el-panel');
    if (!wrap) return;
    wrap.innerHTML = this._elPanelHtml(comp);
    const det = wrap.querySelector('details.db-el-details');
    // Remember the open/closed state so an in-place refresh (every keystroke
    // in the grid re-renders this panel) never collapses it under the user.
    if (det) det.addEventListener('toggle', () => { this._elOpen = det.open; });
    wrap.querySelectorAll('select[data-elp]').forEach(sel => {
      sel.addEventListener('change', () => {
        comp.props.el_poles = { ...(comp.props.el_poles || {}), [sel.dataset.elp]: sel.value };
        // Turning a group single-phase gathers its ways onto one phase.
        if (sel.value === '1P') this._syncElPhases(comp);
        this.render();
        this._notifyEdited();
      });
    });
    wrap.querySelectorAll('[data-elu]').forEach(inp => {
      inp.addEventListener('change', () => {
        const g = inp.dataset.elu, key = inp.dataset.key;
        if (!comp.props.el_ratings || typeof comp.props.el_ratings !== 'object') comp.props.el_ratings = {};
        if (key === 'idn_sel') {
          if (inp.value === 'custom') this.setElUnit(comp, g, { custom: true });
          else { comp.props.el_ratings[g] = parseFloat(inp.value) || 30; this.setElUnit(comp, g, { custom: false }); }
        } else if (key === 'idn_custom') {
          const v = Math.min(1000, Math.max(1, parseFloat(inp.value) || 30));
          comp.props.el_ratings[g] = v;
        } else if (key === 'rating_a' || key === 'ka') {
          this.setElUnit(comp, g, { [key]: parseFloat(inp.value) || undefined });
        } else {
          this.setElUnit(comp, g, { [key]: inp.value });
        }
        this._refreshElPanel(comp);
        this._notifyEdited();
      });
    });
    wrap.querySelectorAll('button[data-elfix]').forEach(btn => {
      btn.addEventListener('click', () => {
        const g = btn.dataset.elfix, hub = btn.dataset.hub;
        const names = new Set((comp.props.circuits || []).map(c => this._elGroupOf(c)).filter(Boolean));
        let n = 2; while (names.has(`${g}-${n}`)) n++;
        const next = `${g}-${n}`;
        for (const c of comp.props.circuits || []) {
          if (this._elGroupOf(c) === g && this._elHub(comp, c) === hub) c.el_group = next;
        }
        comp.props.el_ratings = Object.assign({}, comp.props.el_ratings, { [next]: Number((comp.props.el_ratings || {})[g]) || 30 });
        if (comp.props.el_poles && comp.props.el_poles[g]) comp.props.el_poles[next] = comp.props.el_poles[g];
        if (comp.props.el_units && comp.props.el_units[g]) comp.props.el_units[next] = Object.assign({}, comp.props.el_units[g]);
        this._syncElPhases(comp);
        this.render();
        this._notifyEdited();
      });
    });
  },

  // ── Board accessories ───────────────────────────────────────────────
  // Indicators, SPDs, metering and enclosure utilities — not ways, so they get
  // their own collapsible section below the grid rather than a row. The same
  // renderer serves the Single Line view; DBAccessories owns the markup and
  // calls _notifyEdited() itself, so nothing here needs to re-render the grid.
  _refreshAccessories(comp) {
    const wrap = this.body && this.body.querySelector('#db-accessories-panel');
    if (!wrap || typeof DBAccessories === 'undefined') return;
    DBAccessories.render(comp, wrap, null, { mode: 'section' });
  },

  // ── Controls ────────────────────────────────────────────────────────
  // Contactors and their control supplies, under the grid. A change re-renders
  // the grid too, since its Control column shows the contactor per way.
  _refreshControls(comp) {
    const wrap = this.body && this.body.querySelector('#db-controls-panel');
    if (!wrap || typeof DBControls === 'undefined') return;
    DBControls.render(comp, wrap, () => this.render(), { mode: 'section' });
  },

  // Energy meters (DBMeters), under the Controls section.
  _refreshMeters(comp) {
    const wrap = this.body && this.body.querySelector('#db-meters-panel');
    if (!wrap || typeof DBMeters === 'undefined') return;
    DBMeters.render(comp, wrap, () => this.render(), { mode: 'section' });
  },

  // ── Excel export / import ───────────────────────────────────────────

  // 'FLA (A)' is a CALCULATED trailing column — exported for the deliverable
  // schedule, never read back. importXlsx's fuzzy header probes ('load'/'va',
  // 'breaker'/'mcb'/'rating', …) match none of "fla (a)", so it round-trips
  // harmlessly.
  XLSX_HEADERS: ['Way', 'Description', 'Breaker (A)', 'Load (VA)', 'Poles', 'Phase',
    'Curve', 'EL Group', 'Leak (mA)', 'Cable (mm2)', 'ECC (mm2)', 'Length (m)',
    'Demand Factor', 'Power Factor', 'FLA (A)', 'Conduit Tag', 'Conduit Type', 'Conduit Size', 'Section', 'Contactor', 'Meter'],

  exportXlsx(comp) {
    if (typeof XLSX === 'undefined') return;
    const vll = this._boardVll(comp);
    const rows = (comp.props.circuits || []).map(c => [
      c.way ?? '', c.description ?? '', c.breaker_a ?? '', c.load_va ?? '',
      c.poles ?? '1P', wayPhaseLabel(c),
      c.curve ?? 'C', c.el_group ?? '', c.leakage_ma ?? 0,
      c.cable_mm2 ?? '', c.ecc_mm2 ?? '', c.cable_m ?? '',
      c.demand_factor ?? 1, c.power_factor ?? 0.9,
      Math.round(this._wayFlaA(c, vll) * 10) / 10,
      c.conduit_tag ?? '', (Conduit.type(c.conduit_type) || {}).label ?? '', c.conduit_size ?? '',
      DBSections.has(comp) ? DBSections.of(comp, c).name : '',
      (DBControls.wayContactor(comp, c) || {}).tag ?? '',
      (DBMeters.wayMeter(comp, c) || {}).tag ?? '',
    ]);
    const ws = XLSX.utils.aoa_to_sheet([this.XLSX_HEADERS, ...rows]);
    ws['!cols'] = [{ wch: 5 }, { wch: 28 }, { wch: 11 }, { wch: 10 }, { wch: 6 },
      { wch: 6 }, { wch: 6 }, { wch: 9 }, { wch: 10 }, { wch: 11 }, { wch: 10 },
      { wch: 10 }, { wch: 13 }, { wch: 12 }, { wch: 9 }, { wch: 12 }, { wch: 13 }, { wch: 12 }, { wch: 14 }, { wch: 10 }, { wch: 8 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Circuit Schedule');
    const name = (comp.props.name || 'DB').replace(/[^\w-]+/g, '_');
    XLSX.writeFile(wb, `${name}_circuit_schedule.xlsx`);
  },

  // ── Excel import: plan → preview → apply ────────────────────────────
  // Rows are matched to ways by Way number. Nothing is written until the user
  // applies the preview. Feeder-to-sub-board ways and plan-driven ways are
  // never changed or removed by an import.
  IMPORT_FIELDS: [
    ['description', 'Description'], ['poles', 'Poles'], ['phase', 'Phase'], ['breaker_a', 'Breaker (A)'],
    ['curve', 'Curve'], ['el_group', 'EL group'], ['leakage_ma', 'Leak (mA)'], ['cable_mm2', 'Cable (mm²)'],
    ['ecc_mm2', 'ECC (mm²)'], ['cable_m', 'Length (m)'], ['load_va', 'Load (VA)'],
    ['demand_factor', 'Demand factor'], ['power_factor', 'Power factor'],
    ['conduit_tag', 'Conduit tag'], ['conduit_type', 'Conduit type'], ['conduit_size', 'Conduit size'],
  ],

  _importNorm(v) {
    if (v === null || v === undefined || v === '') return '';
    return typeof v === 'number' ? String(+v) : String(v).trim();
  },

  _importPlan(comp, rows, have) {
    const existing = comp.props.circuits || [];
    const byWay = new Map(existing.map(c => [String(c.way), c]));
    const protectedWay = (c) => c.type === 'feeder_db' || Number(c.plan_qty) > 0;
    const sectioned = DBSections.has(comp);
    const secName = (c) => (sectioned ? (DBSections.of(comp, c) || {}).name || '' : '');
    const plan = { added: [], changed: [], unchanged: 0, protectedHit: [], missing: [], fresh: [], rows };
    const seen = new Set();
    for (const row of rows) {
      const key = String(row.way);
      seen.add(key);
      const ex = byWay.get(key);
      if (!ex) { plan.added.push(row); continue; }
      if (ex.type === 'feeder_db') { plan.protectedHit.push(ex); continue; }
      const diffs = [];
      for (const [k, label] of this.IMPORT_FIELDS) {
        if (!have.has(k)) continue;
        const a = this._importNorm(ex[k]), b = this._importNorm(row[k]);
        if (a !== b) diffs.push({ k, label, was: a, now: b });
      }
      const nm = row._sectionName;
      if (have.has('section') && nm && nm.toLowerCase() !== secName(ex).toLowerCase()) {
        diffs.push({ k: 'section', label: 'Section', was: secName(ex), now: nm });
      }
      if (diffs.length) plan.changed.push({ ex, row, diffs }); else plan.unchanged++;
    }
    plan.missing = existing.filter(c => !seen.has(String(c.way)));
    plan.removable = plan.missing.filter(c => !protectedWay(c));
    const known = (nm) => DBSections.list(comp).find(x => String(x.name || '').toLowerCase() === nm.toLowerCase());
    plan.fresh = [...new Set(rows.map(r => r._sectionName).filter(nm => nm && !known(nm)))];
    plan.known = known;
    return plan;
  },

  // Resolves with { choice: Map('<way>|<field>' → 'file'|'mine'), remove, addSections } or null (cancelled).
  _importPreview(comp, plan, fileName) {
    return new Promise((resolve) => {
      const esc = escHtml;
      const m = document.createElement('div');
      m.className = 'modal';
      m.setAttribute('role', 'dialog'); m.setAttribute('aria-modal', 'true');
      m.setAttribute('aria-labelledby', 'dbimp-title');
      m.style.display = 'flex'; m.style.zIndex = '3000';
      const tag = (txt, bg, fg) => `<span style="font-size:12px;font-weight:500;padding:2px 8px;border-radius:10px;background:${bg};color:${fg}">${txt}</span>`;
      const th = 'text-align:left;font-size:12px;padding:5px 8px;border-bottom:1px solid var(--border-color)';
      const td = 'font-size:13px;padding:4px 8px;border-bottom:1px solid var(--border-color)';
      const changedRows = plan.changed.map((c, ci) => c.diffs.map((d, di) => {
        const name = `imp-${ci}-${d.k}`;
        return `<tr><td style="${td}">${esc(String(c.row.way))}</td><td style="${td}">${esc(d.label)}</td>
          <td style="${td}">${esc(d.was || '—')}</td><td style="${td};font-weight:600">${esc(d.now || '—')}</td>
          <td style="${td};white-space:nowrap"><label><input type="radio" name="${escHtml(name)}" value="file" checked> File</label>
            &nbsp;<label><input type="radio" name="${escHtml(name)}" value="mine"> Mine</label></td></tr>`;
      }).join('')).join('');
      const tbl = (head, body) => `<table style="border-collapse:collapse;width:100%"><thead><tr>${head.map(h => `<th style="${th}">${h}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table>`;
      const addedRows = plan.added.map(r => `<tr><td style="${td}">${esc(String(r.way))}</td><td style="${td}">${esc(r.description)}</td><td style="${td}">${esc(r.curve + String(r.breaker_a))} · ${esc(r.poles)}</td><td style="${td}">${esc(String(r.load_va))}</td></tr>`).join('');
      const missRows = plan.missing.map(c => `<tr><td style="${td}">${esc(String(c.way))}</td><td style="${td}">${esc(c.description || '')}</td><td style="${td}">${plan.removable.includes(c) ? 'Kept' : 'Kept (feeder / plan way)'}</td></tr>`).join('');
      m.innerHTML = `<div class="modal-content modal-wide" style="max-height:90vh;display:flex;flex-direction:column">
        <div class="modal-header"><h3 id="dbimp-title">Import preview — ${esc(comp.props.name || comp.id)}</h3>
          <button class="modal-close" data-imp="cancel" aria-label="Close">&times;</button></div>
        <div class="modal-body" style="overflow:auto;display:flex;flex-direction:column;gap:16px">
          <div style="font-size:13px;color:var(--text-secondary)">${esc(fileName)} · matched to ways by Way number · nothing is written until you apply</div>
          <div style="display:flex;gap:6px;flex-wrap:wrap">${tag(plan.added.length + ' new', '#d9efe2', '#14633a')}${tag(plan.changed.length + ' changed', '#fdf0d5', '#7a4a00')}${tag(plan.unchanged + ' unchanged', '#e5e8ed', '#374151')}${tag(plan.missing.length + ' not in file', '#e5e8ed', '#374151')}</div>
          ${plan.changed.length ? `<div><div style="display:flex;align-items:center;gap:8px;margin-bottom:4px"><b>Changed ways</b><span style="flex:1"></span>
            <span style="font-size:13px">Apply to all:</span><button class="btn-small" data-imp="all-file">Use file</button><button class="btn-small" data-imp="all-mine">Keep mine</button></div>
            ${tbl(['Way', 'Field', 'On the board', 'In the file', 'Use'], changedRows)}</div>` : ''}
          ${plan.added.length ? `<div><b>New ways</b>${tbl(['Way', 'Description', 'Device', 'Load VA'], addedRows)}</div>` : ''}
          ${plan.missing.length ? `<div><b>On the board, not in the file</b>${tbl(['Way', 'Description', 'Result'], missRows)}
            ${plan.removable.length ? `<label style="display:flex;gap:8px;align-items:center;margin-top:6px;font-size:13px"><input type="checkbox" data-imp="remove"> Remove the ${plan.removable.length} way${plan.removable.length === 1 ? '' : 's'} not in the file (feeder and plan-driven ways are always kept)</label>` : ''}</div>` : ''}
          ${plan.protectedHit.length ? `<div style="font-size:13px;color:var(--text-secondary)">${plan.protectedHit.length} feeder-to-sub-board way${plan.protectedHit.length === 1 ? '' : 's'} in the file match${plan.protectedHit.length === 1 ? 'es' : ''} a way that stays as it is.</div>` : ''}
          ${plan.fresh.length ? `<label style="display:flex;gap:8px;align-items:center;font-size:13px;padding:8px 10px;background:#fdf0d5;color:#5c3800;border-radius:6px"><input type="checkbox" data-imp="sections" checked> Add section${plan.fresh.length === 1 ? '' : 's'} named in the file: ${esc(plan.fresh.join(', '))}${DBSections.has(comp) ? '' : ' (the board becomes sectioned; its existing ways go to the first section)'}. Unticked, those ways import without a section.</label>` : ''}
          ${!plan.added.length && !plan.changed.length && !plan.removable.length ? '<div style="font-size:13px">The file matches the board. Nothing to import.</div>' : ''}
        </div>
        <div class="modal-footer" style="display:flex;gap:8px;justify-content:flex-end;padding:12px 16px;border-top:1px solid var(--border-color)">
          <button class="btn-small" data-imp="cancel">Cancel</button>
          <button class="btn-small btn-primary" data-imp="apply">Apply import</button></div></div>`;
      document.body.appendChild(m);
      const finish = (val) => { document.removeEventListener('keydown', onKey, true); m.remove(); resolve(val); };
      const onKey = (ev) => { if (ev.key === 'Escape') { ev.stopPropagation(); finish(null); } };
      document.addEventListener('keydown', onKey, true);
      m.addEventListener('click', (ev) => {
        const t = ev.target.closest('[data-imp]');
        if (ev.target === m) return finish(null);
        if (!t) return;
        const act = t.dataset.imp;
        if (act === 'cancel') return finish(null);
        if (act === 'all-file' || act === 'all-mine') {
          const v = act === 'all-file' ? 'file' : 'mine';
          m.querySelectorAll(`input[type=radio][value=${v}]`).forEach(r => { r.checked = true; });
          return;
        }
        if (act === 'apply') {
          const choice = new Map();
          plan.changed.forEach((c, ci) => c.diffs.forEach(d => {
            const r = m.querySelector(`input[name="imp-${ci}-${d.k}"]:checked`);
            choice.set(`${ci}|${d.k}`, r ? r.value : 'file');
          }));
          const rm = m.querySelector('[data-imp=remove]'), sc = m.querySelector('[data-imp=sections]');
          finish({ choice, remove: !!(rm && rm.checked), addSections: !!(sc && sc.checked) });
        }
      });
      const first = m.querySelector('[data-imp=apply]'); if (first) first.focus();
    });
  },

  _importApply(comp, plan, decision) {
    const out = { added: 0, updated: 0, kept: 0, removed: 0 };
    // Sections named in the file: only become sections when the user agreed.
    const secByName = {};
    for (const nm of plan.rows.map(r => r._sectionName).filter(Boolean)) {
      let sec = plan.known(nm) || secByName[nm.toLowerCase()];
      if (!sec && decision.addSections) {
        sec = DBSections.create(comp, /ups/i.test(nm) ? 'ups' : /ess|gen/i.test(nm) ? 'essential' : /norm|main/i.test(nm) ? 'normal' : 'other');
        sec.name = nm;
      }
      if (sec) secByName[nm.toLowerCase()] = sec;
    }
    const secId = (nm) => { const x = nm && secByName[nm.toLowerCase()]; return x ? x.id : undefined; };
    const circuits = comp.props.circuits = comp.props.circuits || [];
    plan.changed.forEach((c, ci) => {
      let touched = false;
      for (const d of c.diffs) {
        if (decision.choice.get(`${ci}|${d.k}`) !== 'file') continue;
        if (d.k === 'section') { const id = secId(c.row._sectionName); if (id) { c.ex.section = id; touched = true; } continue; }
        c.ex[d.k] = c.row[d.k];
        touched = true;
      }
      if (touched) out.updated++; else out.kept++;
    });
    out.kept += plan.unchanged;
    for (const row of plan.added) {
      const id = secId(row._sectionName);
      delete row._sectionName;
      if (id) row.section = id;
      row.id = this._wayId();
      BreakerSet.fillNew(comp, row);
      circuits.push(row);
      out.added++;
    }
    if (decision.remove) {
      const drop = new Set(plan.removable);
      comp.props.circuits = circuits.filter(c => !drop.has(c));
      out.removed = drop.size;
    }
    return out;
  },

  importXlsx(comp, file) {
    if (typeof XLSX === 'undefined') return;
    const reader = new FileReader();
    reader.onload = async (ev) => {
      let rows;
      try {
        const wb = XLSX.read(ev.target.result, { type: 'array' });
        const ws = wb.Sheets[wb.SheetNames[0]];
        rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });
      } catch (err) {
        UI.toast(`Could not read the file: ${err.message}`, 'error');
        return;
      }
      if (!rows || rows.length < 2) {
        UI.toast('No data rows found — expected a header row followed by circuit rows.', 'error');
        return;
      }
      // Fuzzy header mapping: find each column by keyword
      const heads = rows[0].map(h => String(h).toLowerCase());
      const col = (...keys) => heads.findIndex(h => keys.some(k => h.includes(k)));
      const idx = {
        way: col('way', 'no'), description: col('desc'), poles: col('pole'),
        phase: col('phase', 'ph'), breaker_a: col('breaker', 'mcb', 'rating'),
        curve: col('curve'), el_group: col('el grp', 'el group', 'rcd'),
        leakage_ma: col('leak'),
        // 'mm' is deliberately NOT a cable_mm2 probe — it also matches the
        // "ECC (mm2)" header. Match on the distinctive word instead.
        cable_mm2: col('cable'), ecc_mm2: col('ecc', 'earth', 'cpc'),
        cable_m: col('length', 'len'),
        load_va: col('load', 'va'), demand_factor: col('demand', 'df'),
        power_factor: col('power', 'pf'),
        conduit_tag: col('conduit tag'), conduit_type: col('conduit type'), conduit_size: col('conduit size'),
        section: col('section'),
      };
      if (idx.load_va === -1 && idx.description === -1) {
        UI.toast('Could not recognise the columns — export a schedule first to get the expected template.', 'error');
        return;
      }
      const circuits = [];
      for (const r of rows.slice(1)) {
        if (r.every(v => String(v).trim() === '')) continue;   // skip blanks
        const get = (k) => idx[k] >= 0 ? r[idx[k]] : '';
        const num = (k, d) => { const v = parseFloat(get(k)); return isNaN(v) ? d : v; };
        const polesRaw = String(get('poles')).toUpperCase();
        const phaseRaw = String(get('phase')).trim().toUpperCase();
        const pp = this._parsePolesPhase(polesRaw, phaseRaw);
        const poles = pp.poles;
        circuits.push({
          way: String(get('way') || circuits.length + 1),
          description: String(get('description') || ''),
          poles,
          phase: pp.phase,
          breaker_a: num('breaker_a', 20),
          curve: ['B', 'C', 'D'].includes(String(get('curve')).toUpperCase()) ? String(get('curve')).toUpperCase() : 'C',
          el_group: String(get('el_group') || ''),
          leakage_ma: Math.max(0, num('leakage_ma', 0)),
          cable_mm2: num('cable_mm2', 2.5),
          ecc_mm2: (String(get('ecc_mm2')).trim() === '' ? null : num('ecc_mm2', null)),
          cable_m: num('cable_m', 10),
          load_va: num('load_va', 0),
          demand_factor: Math.min(1, Math.max(0, num('demand_factor', 1))),
          power_factor: Math.min(1, Math.max(0.05, num('power_factor', 0.9))),
          conduit_tag: String(get('conduit_tag') || '').trim(),
          conduit_type: Conduit.parseType(get('conduit_type')),
          conduit_size: /^auto$/i.test(String(get('conduit_size'))) ? '' : String(get('conduit_size') || '').trim().replace(/x/i, '×'),
          _sectionName: String(get('section') || '').trim(),
        });
      }
      if (circuits.length === 0) {
        UI.toast('No circuit rows could be read from the file.', 'error');
        return;
      }
      const have = new Set(Object.keys(idx).filter(k => idx[k] >= 0));
      const plan = this._importPlan(comp, circuits, have);
      const decision = await this._importPreview(comp, plan, file.name);
      if (!decision) return;
      const done = this._importApply(comp, plan, decision);
      this.render();
      this._notifyEdited();
      // One undo step for the whole import: commit now, not on the idle timer.
      if (typeof Schedules !== 'undefined' && Schedules._commitCurrent) Schedules._commitCurrent();
      const msg = `Imported from ${file.name}: ${done.added} added, ${done.updated} updated, ${done.kept} kept as on the board, ${done.removed} removed. Ctrl+Z undoes the whole import.`;
      this._status(msg);
      if (typeof UI !== 'undefined' && UI.toast) UI.toast(msg, 'success');
    };
    reader.readAsArrayBuffer(file);
  },
};
