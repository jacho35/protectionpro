/* ProtectionPro — Reticulation Workspace (LV distribution / NRS 034-1 ADMD)
 *
 * A workspace parallel to the SLD canvas. Kiosks feed groups of erven (stands);
 * After-Diversity Maximum Demand is estimated by the backend /api/analysis/admd
 * engine (Empirical or Herman-Beta) and used to size feeders and check volt-drop.
 * All state lives in AppState.reticulation (see state.js); results in
 * AppState.reticResults.
 */

const Retic = {
  _active: false,
  _computeTimer: null,
  _undoStack: [],
  _undoIndex: -1,
  // Mobile-only disclosure state. On desktop the settings fields and the Quick
  // Build fields are always laid out inline (CSS `display: contents`), so these
  // flags only bite inside the phone media query.
  _settingsOpen: false,
  // "Load estimation" settings group folded to a one-line summary (per viewer).
  _estCollapsed: (() => { try { return localStorage.getItem('protectionpro-retic-est-collapsed') === '1'; } catch (e) { return false; } })(),
  _qbOpen: false,
  // Open calculation panels (view state only, never saved): 'k:<kiosk id>'
  // kiosk demand, 'e:<erf id>' service VD, 'f:<kiosk id>' feeder VD.
  _calcOpen: new Set(),
  // Bulk cable change: ticked erven / kiosk feeders (session-only) and the
  // pickers' current values.
  _selErfs: new Set(),
  _selFeeders: new Set(),
  _bulk: { cableType: '', earthCable: '', feederCable: '', phase: '', erfProtection: '', kioskProtection: '', kioskIncomer: '', renamePrefix: '', renameStart: 1, renameStyle: 'nest', renameTarget: 'erf' },
  _lastTick: null,

  ROTATE: 'Rotate',
  PHASES: [
    { id: 'Red', color: '#dc2626' },
    { id: 'White', color: '#6b7280' },
    { id: 'Blue', color: '#2563eb' },
    { id: '3 Phase', color: '#7c3aed' },
  ],

  init() {
    // Workspace-tab clicks are bound centrally by app.js switchWorkspace()
    // (three-way SLD / Reticulation / Plan switch); activate()/deactivate()
    // below are invoked by that coordinator.
    const ws = document.getElementById('retic-workspace');
    if (ws) {
      // Delegated change handler for every field in the workspace
      ws.addEventListener('change', (e) => this._onChange(e));
      ws.addEventListener('click', (e) => this._onClick(e));
      ws.addEventListener('ss-fill', (e) => this._fillLazy(e.target));
    }
    this._snapshot(); // baseline
  },

  // ─── Workspace show/hide ───
  activate() {
    this._active = true;
    document.getElementById('app-container').style.display = 'none';
    document.getElementById('retic-workspace').style.display = 'flex';
    document.getElementById('btn-workspace-retic').classList.add('active');
    document.getElementById('btn-workspace-retic').setAttribute('aria-selected', 'true');
    document.getElementById('btn-workspace-sld').classList.remove('active');
    document.getElementById('btn-workspace-sld').setAttribute('aria-selected', 'false');
    this.render();
    this.recompute();
  },

  deactivate() {
    this._active = false;
    this._closeDrawers();   // don't leave the mobile summary drawer open behind us
    if (typeof ReticDiagram !== 'undefined') ReticDiagram.close();
    document.getElementById('retic-workspace').style.display = 'none';
    document.getElementById('app-container').style.display = '';
    document.getElementById('btn-workspace-sld').classList.add('active');
    document.getElementById('btn-workspace-sld').setAttribute('aria-selected', 'true');
    document.getElementById('btn-workspace-retic').classList.remove('active');
    document.getElementById('btn-workspace-retic').setAttribute('aria-selected', 'false');
    if (typeof Canvas !== 'undefined') Canvas.render();
  },

  // ─── Data accessors ───
  get state() { return AppState.reticulation; },
  get settings() { return AppState.reticulation.settings; },
  get kiosks() { return AppState.reticulation.kiosks; },
  get minisubs() { return AppState.reticulation.minisubs; },
  kioskById(id) { return this.kiosks.find(k => k.id === id); },

  // The minisub at the root of a kiosk's fedFrom chain (cycle-guarded);
  // unknown/legacy roots resolve to the first minisub.
  _rootOf(kioskId) {
    const byId = {};
    for (const k of this.kiosks) byId[k.id] = k;
    const msIds = new Set(this.minisubs.map(m => m.id));
    let cur = kioskId;
    const seen = new Set();
    while (byId[cur] && !seen.has(cur)) {
      seen.add(cur);
      cur = byId[cur].fedFrom || '';
    }
    return msIds.has(cur) ? cur : this.minisubs[0].id;
  },

  // Names flow Demand → drawn plan elements that are linked to a row.
  _markDirty() {
    AppState.dirty = true;
    if (typeof PlanSync !== 'undefined' && PlanSync.pullNamesFromDemand) PlanSync.pullNamesFromDemand();
  },

  // ─── Kept in sync with the site plan (Settings › Keep workspaces in sync) ───
  // Lengths measured on the site plan: a value typed here is kept as an
  // override and shown "typed · plan 38 m" with Reset.
  _syncOn() { return typeof PlanSync !== 'undefined' && typeof Sync !== 'undefined' && AppState.keepInSync !== false; },
  _planLen(key) { return this._syncOn() && PlanSync._reticSrc ? PlanSync._reticSrc[key] : undefined; },
  _typedLength(key, v) {
    const src = this._planLen(key);
    if (src == null) return;
    Sync.setOverride(key, v, src);
    const tag = document.querySelector(`[data-plan-tag="${CSS.escape(key)}"]`);
    if (tag) tag.innerHTML = this._planTagInner(key, tag.dataset.compact === '1');
  },
  // The note beside a length the plan measures; '' when the plan does not.
  _planTag(key, compact) {
    if (this._planLen(key) == null) return '';
    return `<span class="retic-plan-tagwrap" data-plan-tag="${escHtml(key)}"${compact ? ' data-compact="1"' : ''}>${this._planTagInner(key, compact)}</span>`;
  },
  _planTagInner(key, compact) {
    const src = this._planLen(key);
    if (src == null) return '';
    const m = (v) => `${(Math.round(v * 10) / 10)} m`;
    const ov = Sync.override(key);
    // A link mark to the drawn item (the row's own element on the site plan).
    const row = key.split(':').pop();
    const to = typeof Links !== 'undefined' ? Links.find('retic:' + row, 'plan', 'plan-demand') : null;
    const mark = (text, cls, tip) => to ? Links.markHtml(to, 'retic:' + row, text, cls)
      : `<span class="${escHtml(cls)}" title="${escHtml(tip)}">${escHtml(text)}</span>`;
    if (!ov) return mark('plan', 'retic-plan-tag', `Measured on the site plan (${m(src)}): it follows the drawing. Type a value to keep your own.`);
    return mark(compact ? 'typed' : `typed · plan ${m(ov.src)}`, 'retic-plan-tag retic-plan-tag--typed', `Typed here — the site plan measures ${m(ov.src)}. Reset to follow the plan again.`)
      + `<button type="button" class="retic-plan-reset" data-action="sync-reset" data-key="${escHtml(key)}" title="${escHtml(`Follow the site plan again (${m(ov.src)})`)}">${compact ? '↺' : 'Reset'}</button>`;
  },
  // The drawn route that sets a Fed from (kiosk id, or 'ms:' + minisub id).
  _fedRoute(key) { return this._syncOn() && PlanSync._reticFed ? PlanSync._reticFed[key] || null : null; },
  _fedLockHtml(key, what) {
    return this._fedRoute(key) ? ` disabled title="Set by the ${escHtml(what)} drawn on the site plan"` : '';
  },
  _fedNote(routeId, back) {
    return typeof Links !== 'undefined' ? Links.markHtml('plan:' + routeId, back, 'from the plan ›', 'retic-plan-tag retic-plan-link')
      : `<button type="button" class="retic-plan-tag retic-plan-link" data-action="show-plan-route" data-route="${escHtml(routeId)}" title="Set by the cable drawn on the site plan — show it there">from the plan ›</button>`;
  },
  // Link mark to the Street lighting circuit(s) a kiosk's SL load comes from.
  _slMarkHtml(k) {
    if (typeof Links === 'undefined') return '';
    const c = Links.of('retic:' + k.id).find(l => l.kind === 'sl-source');
    return c ? Links.markHtml(c.to, 'retic:' + k.id, 'from Street lighting ›', 'retic-plan-tag retic-plan-link') : '';
  },
  // Side-panel lines of a mini-sub: what is fed straight from it, and the custom loads behind its kiosks.
  _directSummaryRows(ms) {
    if (typeof PlanLoads === 'undefined') return '';
    const dm = PlanLoads.demandByRow();
    const bk = typeof PlanMvErf !== 'undefined' ? PlanMvErf.bulkByRow()[ms.id] : null;
    const direct = (+ms.streetLightKVA || 0) + (dm[ms.id] ? dm[ms.id].kva : 0) + (bk ? bk.kva : 0);
    const viaK = this.kiosks.filter(k => this._rootOf(k.id) === ms.id).reduce((a, k) => a + (dm[k.id] ? dm[k.id].kva : 0), 0);
    return (direct > 0 ? `<div class="summary-row"><span class="k" title="Street lighting, custom loads and bulk LV erven fed straight from this minisub's LV board (listed at the top of the kiosk list). Included in its demand.">Fed direct</span><span class="v">${direct.toFixed(1)} kVA</span></div>` : '')
      + (viaK > 0 ? `<div class="summary-row"><span class="k" title="Custom loads fed from this minisub's kiosks (listed on each kiosk). Included in its demand.">Custom loads via kiosks</span><span class="v">${viaK.toFixed(1)} kVA</span></div>` : '');
  },
  // A minisub that supplies an erf at MV (site plan, PlanMvErf): the erf, its NMD share and the loading it gives.
  _mvCustomerHtml(ms, r) {
    if (typeof PlanMvErf === 'undefined') return '';
    const d = PlanMvErf.demandByRow()[ms.id];
    if (!d) return '';
    const tx = this._minisubTx(ms, r ? r.totalKVA : 0), pct = tx && tx.kva ? Math.round(d.kva / tx.kva * 100) : null;
    const go = typeof Links !== 'undefined' ? Links.markHtml('plan:' + d.erfId, 'retic:' + ms.id, 'Show on plan ›', 'retic-plan-tag retic-plan-link') : '';
    const shared = d.n > 1 ? ` shared with ${d.n - 1} other minisub${d.n > 2 ? 's' : ''} by rating` : '';
    return `<div class="summary-row" title="${escHtml(`${d.erf} takes supply at MV: notified maximum demand ${d.nmd} kVA${shared}. Added to this minisub's demand as a fixed load, on top of any kiosks it also feeds.`)}"><span class="k">Supplies ${escHtml(d.erf)} · MV customer ${go}</span><span class="v">${Math.round(d.kva)} kVA${pct != null ? ` · ${pct} % of the transformer` : ''}</span></div>`;
  },
  // Read-only "Custom loads" figure on a kiosk: its loads drawn on the site plan.
  _customLoadField(k) {
    if (typeof PlanLoads === 'undefined') return '';
    const d = PlanLoads.demandByRow()[k.id];
    if (!d) return '';
    const tip = d.items.map(i => `${i.name}: ${i.kw} kW${i.div < 1 ? ' × ' + i.div : ''} = ${i.kva} kVA`).join('\n');
    return `<div class="retic-field"><label>Custom Loads (kVA)</label>
              <input type="number" value="${numAttr(d.kva)}" readonly title="${escHtml('Custom loads fed from this kiosk (kW ÷ pf × diversity), added to its demand. They are listed below the erven.\n' + tip)}"></div>`;
  },
  // Link mark to a minisub's transformer on the single line.
  _sldMarkHtml(ms) {
    if (typeof Links === 'undefined') return '';
    const st = this._stacks()[ms.id];
    return st && st.tx ? Links.markHtml('sld:' + st.tx.id, 'retic:' + ms.id, 'on the single line ›', 'retic-plan-tag retic-plan-link') : '';
  },
  _showOnPlan(routeId) {
    if (typeof window.switchWorkspace === 'function') window.switchWorkspace('plan');
    const r = AppState.planMarkup && AppState.planMarkup.routes.find(x => x.id === routeId);
    if (!r || typeof PlanMarkup === 'undefined') return;
    PlanMarkup.selectOnly(r.id);
    if (typeof PlanEngine !== 'undefined' && PlanEngine.zoomToPoints && r.points) PlanEngine.zoomToPoints(r.points);
    if (typeof PlanUI !== 'undefined') PlanUI.renderProps();
  },

  // ─── CRUD ───
  // Bare kiosk object seeded with the Quick Build feeder defaults.
  _newKiosk(fedFrom) {
    const s = this.settings;
    return {
      id: AppState.reticGenKioskId(),
      name: 'Kiosk ' + (this.kiosks.length + 1),
      fedFrom: fedFrom || 'source',
      loadClass: '',            // '' = use project default
      admdOverride: 0,
      streetLightKVA: 0,        // fixed, undiversified street-lighting load
      feederCable: s.quickFeederCable || '',
      feederLength: s.quickFeederLen || 0,
      incomer: 'auto',          // the kiosk's incomer breaker (between its line-side bar and the erf bar); absent on older projects = none
      collapsed: false,
      erfs: [],
    };
  },

  // Bare erf seeded with the Quick Build service defaults (worst-case length).
  _newErf(k, num) {
    const s = this.settings;
    return {
      id: AppState.reticGenErfId(),
      erfNumber: String(num),
      length: s.quickServiceLen || 30,
      phase: this.PHASES[k.erfs.length % 3].id, // round-robin R/W/B
      cableType: s.quickServiceCable || '',
      ampsOverride: 0,
    };
  },

  addKiosk() {
    this.kiosks.push(this._newKiosk(this.minisubs[0].id));
    this._afterMutate();
  },

  // Quick Build: append N kiosks × M erven using the quick defaults, either
  // daisy-chained (each fed from the previous; the first new kiosk continues
  // from the selected minisub's last kiosk) or star-fed from the minisub.
  // One undo step.
  quickBuild() {
    const s = this.settings;
    const nK = Math.max(1, Math.round(s.quickKiosks || 1));
    const nE = Math.max(0, Math.round(s.quickErven || 0));
    const root = this.minisubs.some(m => m.id === s.quickFeedFrom)
      ? s.quickFeedFrom : this.minisubs[0].id;
    let prev = null;
    if (s.quickChain) {
      for (let i = this.kiosks.length - 1; i >= 0; i--) {
        if (this._rootOf(this.kiosks[i].id) === root) { prev = this.kiosks[i]; break; }
      }
    }
    for (let i = 0; i < nK; i++) {
      const k = this._newKiosk(s.quickChain && prev ? prev.id : root);
      k.collapsed = true;       // keep the bulk-added list compact
      for (let j = 0; j < nE; j++) k.erfs.push(this._newErf(k, j + 1));
      this.kiosks.push(k);
      prev = k;
    }
    this._afterMutate();
  },

  deleteKiosk(id) {
    const i = this.kiosks.findIndex(k => k.id === id);
    if (i < 0) return;
    const parent = this.kiosks[i].fedFrom || this.minisubs[0].id;
    if (typeof Sync !== 'undefined') {
      Sync.markDeleted('retic', id);   // its drawn kiosk goes too
      for (const l of this.kiosks[i].loads || []) Sync.markDeleted('retic', l.id);
    }
    this.kiosks.splice(i, 1);
    // Kiosks fed from the deleted one inherit its parent (chain closes up)
    for (const k of this.kiosks) if (k.fedFrom === id) k.fedFrom = parent;
    this._afterMutate();
  },

  // A kiosk with nothing on it: no erven, no custom loads, no street lighting (typed or from a circuit fed from it), no ADMD override.
  // Kiosks fed from it stay; they move up to its supply when it goes (as deleteKiosk does).
  emptyKiosks() {
    const sl = AppState.reticulation && AppState.reticulation.streetLighting;
    const fedSl = new Set(((sl && sl.circuits) || []).filter(c => c.source && c.source.kind === 'kiosk').map(c => c.source.id));
    return this.kiosks.filter(k => !(k.erfs || []).length && !(k.loads || []).length && !(+k.streetLightKVA > 0) && !(+k.admdOverride > 0) && !fedSl.has(k.id));
  },

  removeEmptyKiosks() {
    const list = this.emptyKiosks();
    if (!list.length) { UI.toast('No empty kiosks.', 'info'); return; }
    const nameOf = id => { const k = this.kioskById(id); if (k) return k.name; const m = this.minisubs.find(x => x.id === id); return m ? m.name : 'the minisub'; };
    const gone = new Set(list.map(k => k.id));
    // where a kiosk fed from a removed one ends up: the first supply up the chain that stays
    const supply = id => { let k = this.kioskById(id), n = 0; while (k && gone.has(k.id) && n++ < 500) { const up = k.fedFrom; k = this.kioskById(up); if (!k) return up; } return k ? k.id : id; };
    const row = k => {
      const kids = this.kiosks.filter(c => c.fedFrom === k.id && !gone.has(c.id));
      const fed = k.fedFrom && k.fedFrom !== 'source' ? nameOf(k.fedFrom) : (this.minisubs[0] ? this.minisubs[0].name : 'the minisub');
      const note = kids.length ? kids.map(c => c.name).join(', ') + ' will be fed from ' + nameOf(supply(k.fedFrom) === 'source' ? (this.minisubs[0] || {}).id : supply(k.fedFrom)) + ' instead' : 'fed from ' + fed;
      return `<label style="display:flex;gap:8px;align-items:center;padding:3px 0"><input type="checkbox" data-ek="${escHtml(k.id)}" checked> <b>${escHtml(k.name)}</b> <span style="color:var(--text-muted)">${escHtml(note)}</span></label>`;
    };
    const m = document.createElement('div');
    m.className = 'modal'; m.style.display = 'flex'; m.style.zIndex = '3000';
    m.innerHTML = `<div class="modal-content" role="dialog" aria-modal="true" aria-labelledby="ek-title" style="max-width:520px;width:94vw">
      <div class="modal-header"><h3 id="ek-title">Remove ${list.length} empty kiosk${list.length === 1 ? '' : 's'}?</h3><button class="modal-close" data-ek-act="cancel" aria-label="Close">&times;</button></div>
      <div class="modal-body" style="display:flex;flex-direction:column;gap:8px">
        <p style="margin:0">These kiosks have no erven, no custom loads and no street lighting. Their kiosks drawn on the plan go too.</p>
        <div style="max-height:50vh;overflow:auto;border:1px solid var(--border-color,#ddd);border-radius:6px;padding:6px 10px">${list.map(row).join('')}</div>
        <p style="margin:0;font-size:12px;color:var(--text-muted)">One undo step. Kiosks fed from a removed one move up to its supply.</p>
        <div class="ui-dialog-actions"><button type="button" class="btn-small" data-ek-act="cancel">Cancel</button><button type="button" class="btn-primary ui-dialog-danger" data-ek-act="ok">Remove</button></div>
      </div></div>`;
    document.body.appendChild(m);
    const ok = m.querySelector('[data-ek-act="ok"]');
    const count = () => { const n = m.querySelectorAll('input[data-ek]:checked').length; ok.textContent = n ? `Remove ${n} kiosk${n === 1 ? '' : 's'}` : 'Remove'; ok.disabled = !n; };
    count();
    const close = () => { m.remove(); document.removeEventListener('keydown', onKey, true); };
    const onKey = e => { if (e.key === 'Escape') { e.preventDefault(); close(); } };
    document.addEventListener('keydown', onKey, true);
    m.addEventListener('change', count);
    m.addEventListener('click', e => {
      const b = e.target.closest('[data-ek-act]'); if (!b && e.target !== m) return;
      if (!b || b.dataset.ekAct === 'cancel') { close(); return; }
      const ids = [...m.querySelectorAll('input[data-ek]:checked')].map(i => i.dataset.ek);
      close();
      if (ids.length) this._removeKiosks(ids);
    });
    ok.focus();
  },

  // delete several kiosks as one change (one undo step); each child is handed to the first supply up the chain that stays
  _removeKiosks(ids) {
    const gone = new Set(ids), first = this.minisubs[0] && this.minisubs[0].id;
    for (const id of ids) {
      const i = this.kiosks.findIndex(k => k.id === id); if (i < 0) continue;
      const k = this.kiosks[i], parent = k.fedFrom || first;
      if (typeof Sync !== 'undefined') { Sync.markDeleted('retic', id); for (const l of k.loads || []) Sync.markDeleted('retic', l.id); }
      this.kiosks.splice(i, 1);
      for (const c of this.kiosks) if (c.fedFrom === id) c.fedFrom = parent;
    }
    UI.toast(`Removed ${gone.size} empty kiosk${gone.size === 1 ? '' : 's'}.`, 'success');
    this._afterMutate();
  },

  addMinisub() {
    const n = this.minisubs.length + 1;
    this.minisubs.push({ id: AppState.reticGenMinisubId(), name: 'Minisub ' + n,
      mvFedFrom: '', mvCable: this.settings.quickMvCable || '', mvLength: 0 });
    this._afterMutate();
  },

  async deleteMinisub(id) {
    if (this.minisubs.length <= 1) {
      UI.alert('At least one minisub is required.');
      return;
    }
    const i = this.minisubs.findIndex(m => m.id === id);
    if (i < 0) return;
    if (typeof Sync !== 'undefined') {
      Sync.markDeleted('retic', id);
      for (const l of this.minisubs[i].loads || []) Sync.markDeleted('retic', l.id);
    }
    this.minisubs.splice(i, 1);
    // Kiosks fed from the deleted minisub move to the first remaining one
    const fallback = this.minisubs[0].id;
    for (const k of this.kiosks) if (k.fedFrom === id) k.fedFrom = fallback;
    if (this.settings.quickFeedFrom === id) this.settings.quickFeedFrom = fallback;
    this._afterMutate();
  },

  addErf(kioskId, count) {
    const k = this.kioskById(kioskId);
    if (!k) return;
    const start = k.erfs.length + 1;
    for (let i = 0; i < (count || 1); i++) {
      k.erfs.push(this._newErf(k, start + i));
    }
    this._afterMutate();
  },

  deleteErf(kioskId, erfId) {
    const k = this.kioskById(kioskId);
    if (!k) return;
    const i = k.erfs.findIndex(e => e.id === erfId);
    if (i >= 0 && typeof Sync !== 'undefined') Sync.markDeleted('retic', erfId);
    if (i >= 0) k.erfs.splice(i, 1);
    this._afterMutate();
  },

  // ─── Custom loads: rows on a kiosk or mini-sub (motors, other non-domestic loads) ───
  _loadOwner(id) { return this.kiosks.find(k => k.id === id) || this.minisubs.find(m => m.id === id) || null; },

  addLoad(ownerId) {
    const o = this._loadOwner(ownerId);
    if (!o || typeof PlanLoads === 'undefined') return;
    const pm = AppState.planMarkup;
    if (pm && !PlanLoads.list().length) pm.loadTypes = PlanLoads.defaultTypes();     // none defined: start from the default
    const t = PlanLoads.list()[0];
    if (!t) return;
    const n = PlanLoads.rows().filter(r => r.row.loadType === t.id).length + 1;     // numbered across the project
    (o.loads || (o.loads = [])).push({
      id: AppState.reticGenLoadId(), name: `${t.name} ${n}`, loadType: t.id, kw: '',
      cableType: this.settings.quickServiceCable || '', length: 0,
    });
    this._afterMutate();
  },

  deleteLoad(ownerId, loadId) {
    const o = this._loadOwner(ownerId);
    const i = o ? (o.loads || []).findIndex(l => l.id === loadId) : -1;
    if (i < 0) return;
    if (typeof Sync !== 'undefined') Sync.markDeleted('retic', loadId);     // its drawn load goes too
    o.loads.splice(i, 1);
    this._afterMutate();
  },

  // Select the drawn load on the site plan, or start placing it when it has no symbol yet.
  _showLoadOnPlan(loadId) {
    const el = AppState.planAllElements().find(e => e.reticId === loadId);
    if (typeof window.switchWorkspace === 'function') window.switchWorkspace('plan');
    if (el && typeof PlanMarkup !== 'undefined') {
      PlanMarkup.selectOnly(el.id);
      if (typeof PlanEngine !== 'undefined' && PlanEngine.zoomToPoints) PlanEngine.zoomToPoints([{ x: el.x, y: el.y }]);
      if (typeof PlanUI !== 'undefined') PlanUI.renderProps();
    } else if (typeof PlanTools !== 'undefined' && PlanTools.set) PlanTools.set('placeRetic', { rowId: loadId });
  },

  _motorResult(loadId) {
    const r = AppState.reticResults && AppState.reticResults.motorStart;
    return r && r.motors ? r.motors.find(m => m.id === loadId) : null;
  },
  // The starting check beside a motor row.
  _loadCheckHtml(l) {
    const t = PlanLoads.get(l.loadType);
    if (!t || !PlanLoads.isMotor(l, t)) return '<span class="retic-hint">static</span>';
    const m = this._motorResult(l.id);
    if (!m) return '<span class="retic-hint">…</span>';
    const tip = m.status === 'info' ? m.note
      : `${m.startingMethod}: ${m.startCurrentA} A, terminal ${m.terminalVoltagePu} p.u., dip ${m.maxDipPct}%${m.torqueOk === false ? ', torque short' : ''}` + (m.issues.length ? '\n' + m.issues.join('\n') : '');
    const text = { pass: 'Starts', warning: 'Warning', fail: 'Fail' }[m.status] || 'To complete';
    return this._earthPill(m.status === 'warning' ? 'info' : m.status, text, tip || '');
  },

  // The motor check came back: refresh the Starting cells in place.
  updateLoadChecks() {
    for (const { row } of PlanLoads.rows()) {
      const c = document.querySelector(`[data-load-chk="${CSS.escape(row.id)}"]`);
      if (c) c.innerHTML = this._loadCheckHtml(row);
    }
  },

  _loadRowHtml(o, l) {
    const t = PlanLoads.get(l.loadType);
    const a = `data-action="load-field" data-owner="${escHtml(o.id)}" data-load="${escHtml(l.id)}"`;
    const typeOpts = PlanLoads.list().map(x => `<option value="${escHtml(x.id)}"${x.id === l.loadType ? ' selected' : ''}>${escHtml(x.name)}${x.motor ? ' (motor)' : ''}</option>`).join('')
      + (t ? '' : `<option value="${escHtml(l.loadType || '')}" selected>— type missing —</option>`);
    const placed = AppState.planAllElements().some(e => e.reticId === l.id);
    return `<tr data-load-row="${escHtml(l.id)}">
      <td data-cell="name" data-label="Name"><input type="text" ${a} data-field="name" value="${escHtml(l.name || '')}"></td>
      <td data-cell="type" data-label="Type"><select ${a} data-field="loadType">${typeOpts}</select>
        <select ${a} data-field="motor" title="Static load, or a motor (checked for starting, drawn as an induction motor on the single line). Default follows the load type." aria-label="Static or motor">
          <option value=""${l.motor ? '' : ' selected'}>${t && t.motor ? 'Type default: motor' : 'Type default: static'}</option>
          <option value="static"${l.motor === 'static' ? ' selected' : ''}>Static load</option>
          <option value="motor"${l.motor === 'motor' ? ' selected' : ''}>Motor</option></select></td>
      <td data-cell="kw" data-label="kW"><input type="number" min="0" step="0.1" ${a} data-field="kw" value="${numAttr(l.kw || '')}" placeholder="${t ? escHtml(String(t.kw ?? '')) : ''}" title="Blank = the load type's rating"></td>
      <td data-cell="div" data-label="Diversity"><input type="number" min="0.05" max="1" step="0.05" data-action="load-div" data-type="${escHtml(l.loadType || '')}" value="${PlanLoads.diversity(t)}" title="Diversity factor of the load type ${t ? escHtml(t.name) : ''}: every load of that type uses it"></td>
      <td data-cell="cable" data-label="Supply cable"><select ${a} data-field="cableType" data-cable-select>${this._cableOptions(l.cableType)}</select></td>
      <td data-cell="len" data-label="Length (m)"><span class="retic-len-cell"><input type="number" step="1" min="0" ${a} data-field="length" value="${numAttr(l.length || '')}">${this._planTag('len:load:' + l.id, true)}</span></td>
      <td data-cell="kva" data-label="kVA" class="vd-cell"><span data-load-kva="${escHtml(l.id)}">${PlanLoads.rowKva(l).toFixed(1)}</span></td>
      <td data-cell="chk" data-label="Starting" data-load-chk="${escHtml(l.id)}">${this._loadCheckHtml(l)}</td>
      <td data-cell="act"><button type="button" class="retic-btn" data-action="show-load" data-load="${escHtml(l.id)}" title="${placed ? 'Select it on the site plan' : 'Not on the site plan yet — then click where it goes'}">${placed ? 'Show on plan' : 'Place on plan'}</button>
        <button type="button" class="btn-icon-del" data-action="del-load" data-owner="${escHtml(o.id)}" data-load="${escHtml(l.id)}" title="Delete custom load">&times;</button></td>
    </tr>`;
  },
  // A typed edit that changes only this row's figures: no full re-render, so focus stays.
  _refreshLoadRow(o, l) {
    const el = document.querySelector(`[data-load-kva="${CSS.escape(l.id)}"]`);
    if (el) el.textContent = PlanLoads.rowKva(l).toFixed(1);
    const c = document.querySelector(`[data-load-chk="${CSS.escape(l.id)}"]`);
    if (c) c.innerHTML = this._loadCheckHtml(l);
  },
  _loadsTableHtml(o, extraRows) {
    const rows = (o.loads || []).map(l => this._loadRowHtml(o, l)).join('');
    if (!rows && !extraRows) return '';
    return `<table class="erf-table load-table">
      <thead><tr><th>Load</th><th>Type</th><th title="Blank = the load type's rating">kW</th><th title="Diversity factor of the load type">Div.</th><th>Supply cable</th><th title="Measured on the site plan when the load is drawn">Length (m)</th><th title="kW ÷ pf × diversity">kVA</th><th title="Motor starting check (voltage at the motor terminals and dip on the supply path); for a bulk LV erf, the volt drop and earth-fault loop on its cable">Check</th><th></th></tr></thead>
      <tbody>${extraRows || ''}${rows}</tbody></table>`;
  },
  // A bulk LV erf in its minisub's "Fed directly from" table (PlanMvErf): the erf is the source of truth, these write to it.
  _bulkRowHtml(ms, b) {
    const id = escHtml(b.erf.id), a = `data-action="bulk-erf" data-erf="${id}"`, lbl = PlanMvErf.erfLabel(b.erf);
    const go = typeof Links !== 'undefined' ? Links.markHtml('plan:' + b.erf.id, 'retic:' + ms.id, 'Show on plan ›', 'retic-plan-tag retic-plan-link') : '';
    const vd = PlanMvErf.bulkVd(b), lenTxt = b.len ? `${Math.round(b.len.m)}` : '—';
    const lenTip = b.len ? (b.len.from === 'drawn' ? 'Measured on the cable drawn on the site plan' : b.len.from === 'straight' ? 'Straight line from the minisub on the site plan: draw the cable for its route' : 'Typed on the erf') : 'Set the plan scale or draw the cable';
    const drawn = PlanMvErf.bulkDrawn(b.erf);
    return `<tr class="load-bulk" data-bulk-row="${id}">
      <td data-cell="name" data-label="Load">${escHtml(lbl)} · Bulk LV ${go}</td>
      <td data-cell="type" data-label="Type"><span class="retic-hint" title="Notified maximum demand: fixed, undiversified">NMD (kVA)</span></td>
      <td colspan="2"></td>
      <td data-cell="cable" data-label="Supply cable"><select ${a} data-field="cable" data-cable-select${drawn ? ' title="Writes to the cable drawn on the site plan"' : ''}>${this._cableOptions(b.cable)}</select></td>
      <td data-cell="len" data-label="Length (m)"><span title="${escHtml(lenTip)}">${lenTxt}</span></td>
      <td data-cell="kva" data-label="kVA" class="vd-cell"><input type="number" min="0" step="10" ${a} data-field="nmd" value="${numAttr(b.nmd || '')}" placeholder="NMD" aria-label="Notified maximum demand of ${escHtml(lbl)} (kVA)"></td>
      <td data-cell="chk" data-label="Check" data-earth-direct="${id}">${this._bulkCheckHtml(b)}</td>
      <td data-cell="act"></td>
    </tr>`;
  },
  // Volt drop and earth-fault loop pills of a bulk LV erf's cable.
  _bulkCheckHtml(b) {
    const vd = PlanMvErf.bulkVd(b), e = PlanMvErf.bulkEarth(b.erf);
    const v = vd ? this._earthPill(vd.ok ? 'pass' : 'fail', `VD ${vd.vd.toFixed(1)} %`, `Volt drop at ${Math.round(b.amps)} A (the NMD) over ${Math.round(b.len.m)} m; limit ${vd.lim} %, the feeder limit`) : '';
    const ea = e && e.loop ? this._earthPill(this._earthStatus(e), this._earthText(e) || 'earth', 'Earth-fault loop from the transformer. ' + this._earthTip(e)) : '';
    return [v, ea].filter(Boolean).join(' ');
  },
  // "Fed directly from <minisub>": its own street lighting and custom loads, above its kiosks.
  _directBlocksHtml() {
    if (typeof PlanLoads === 'undefined') return '';
    const dem = PlanLoads.demandByRow();
    return this.minisubs.map(ms => {
      const bulk = typeof PlanMvErf !== 'undefined' ? PlanMvErf.bulkList().filter(b => b.row === ms.id) : [];
      const sl = +ms.streetLightKVA || 0, d = dem[ms.id], total = sl + (d ? d.kva : 0) + bulk.reduce((a, b) => a + (b.nmd || 0), 0);
      const slRow = sl > 0 ? `<tr class="load-sl"><td data-cell="name" data-label="Load">Street lighting ${this._slMarkHtml(ms)}</td><td data-cell="type" data-label="Type"><span class="retic-hint">Fixed kVA</span></td><td colspan="4"></td><td data-cell="kva" data-label="kVA" class="vd-cell">${sl.toFixed(1)}</td><td></td><td></td></tr>` : '';
      return `<div class="retic-direct" data-ms-direct="${escHtml(ms.id)}">
        <div class="retic-direct-head"><b>Fed directly from ${escHtml(ms.name || 'minisub')}</b>
          <span class="retic-hint">street lighting, custom loads and bulk LV erven on its LV board</span>
          <span class="retic-direct-tot">${total ? total.toFixed(1) + ' kVA' : ''}</span></div>
        ${this._loadsTableHtml(ms, slRow + bulk.map(b => this._bulkRowHtml(ms, b)).join(''))}
        <div class="retic-toolbar" style="margin-top:6px">
          <button class="retic-btn" data-action="add-load" data-owner="${escHtml(ms.id)}">+ Custom load</button>
          <button class="retic-btn" data-action="load-types" title="Define pumps, motors and other loads: rating, voltage, power factor, diversity, starting method">Load types…</button>
        </div></div>`;
    }).join('');
  },

  // Common post-mutation path: record the new state on the undo stack
  // (snapshot-after pattern, matching UndoManager), then refresh.
  _afterMutate() {
    this._snapshot();
    this._markDirty();
    this.render();
    this.recompute();
  },

  // ─── Event handling ───
  _onChange(e) {
    const t = e.target;
    const action = t.dataset.action;
    if (!action) return;
    // "Show all cables…" only widens that picker; the model is unchanged.
    if (t.tagName === 'SELECT' && t.value === '__all__') {
      const f = t.dataset.field;
      const k = t.dataset.kiosk ? this.kioskById(t.dataset.kiosk) : null;
      const erf = k && t.dataset.erf ? k.erfs.find(x => x.id === t.dataset.erf) : null;
      const ms = t.dataset.ms ? this.minisubs.find(m => m.id === t.dataset.ms) : null;
      const ld = t.dataset.load ? (this._loadOwner(t.dataset.owner) || { loads: [] }).loads.find(x => x.id === t.dataset.load) : null;
      const cur = ld ? ld[f] : action === 'setting' ? this.settings[f] : ms ? ms[f] : erf ? erf[f] : k ? k[f] : '';
      const mv = f === 'quickMvCable' || (!!ms && !ld);
      CableLib.handleShowAll(t, cur, (v) => mv ? this._mvCableOptions(v, true) : this._cableOptions(v, true));
      return;
    }

    if (action === 'bulk-field') {
      const f = t.dataset.field;
      if (t.value === '__all__') {
        CableLib.handleShowAll(t, this._bulk[f], (v) => f === 'earthCable' ? this._earthCableOptions(v) : this._cableOptions(v, true));
        return;
      }
      this._bulk[f] = f === 'renameStart' ? Math.max(1, parseInt(t.value, 10) || 1) : t.value;
      this._updateBulkBar();
      return;
    }

    if (action === 'setting') {
      const key = t.dataset.field;
      let v = t.value;
      if (t.type === 'number') v = parseFloat(v) || 0;
      if (t.type === 'checkbox') v = t.checked;
      this.settings[key] = v;
      // A new default class brings its own ADMD — the Empirical method reads
      // settings.admd, so leaving the old value made the class switch a no-op.
      // Still editable afterwards; kiosks on "Default" show it as placeholder.
      if (key === 'loadClass') {
        const cls = STANDARD_LOAD_CLASSES.find(c => c.id === v);
        if (cls && cls.admd) this.settings.admd = cls.admd;
        this.renderSettingsBar();
        this.renderKiosks();
      }
      this._snapshot();
      this._markDirty();
      // Re-render on method switch (toggles correction/ADMD/riskZ enable) and
      // on riskZ edit (refreshes the risk-% hint).
      if (key === 'estimationMethod' || key === 'riskZ') this.renderSettingsBar();
      // The project's standard conductor reorders every cable picker.
      if (key === 'lvConductor' || key === 'mvConductor') { this.renderSettingsBar(); this.renderKiosks(); return; }
      if (key.startsWith('quick')) {
        // Quick Build defaults only affect future adds — no recompute needed;
        // quickErven also drives the per-kiosk "+ N Erven" button labels.
        if (key === 'quickErven') this.renderKiosks();
        return;
      }
      this.recompute();
      return;
    }

    if (action === 'kiosk-field') {
      const k = this.kioskById(t.dataset.kiosk);
      if (!k) return;
      const key = t.dataset.field;
      let v = t.value;
      if (t.type === 'number') v = parseFloat(v) || 0;
      k[key] = v;
      if (key === 'feederLength') this._typedLength('len:feeder:' + k.id, v);
      this._snapshot();
      this._markDirty();
      if (key === 'feederCable' && typeof PlanSync !== 'undefined') PlanSync.pullCablesFromDemand();   // drawn feeder route follows
      // The kiosk's class sets its effective ADMD — refresh the placeholder.
      if (key === 'loadClass' || key === 'protection' || key === 'outgoingProtection' || key === 'incomer') this.renderKiosks();   // the card and the side-bar Strings list show the same pick
      this.recompute();
      return;
    }

    if (action === 'erf-field') {
      const k = this.kioskById(t.dataset.kiosk);
      if (!k) return;
      const erf = k.erfs.find(x => x.id === t.dataset.erf);
      if (!erf) return;
      const key = t.dataset.field;
      let v = t.value;
      if (t.type === 'number') v = parseFloat(v) || 0;
      if (key === 'ampsOverride' || key === 'kvaOverride') {
        // Whichever is typed becomes the entered unit; clearing it removes the override.
        const n = Number(v) > 0 ? Number(v) : 0;
        if (key === 'ampsOverride') { erf.overrideUnit = 'A'; erf.ampsOverride = n; delete erf.kvaOverride; }
        else { erf.overrideUnit = 'kVA'; erf.kvaOverride = n; }
        this._syncErfOverride(erf);
      } else {
        erf[key] = v;
        if (key === 'phase') this._syncErfOverride(erf);   // a kVA entry re-derives its amps
        if (key === 'length') this._typedLength('len:service:' + erf.id, v);
      }
      this._snapshot();
      this._markDirty();
      if (key === 'cableType' && typeof PlanSync !== 'undefined') PlanSync.pullCablesFromDemand();   // drawn service route follows
      // Phase / override decide the single-phase-class-on-3-phase flag and the
      // derived half of the override.
      if (key === 'phase' || key === 'cableType') this._refreshErfCableFlag(k, erf);
      if (key === 'phase' || key === 'ampsOverride' || key === 'kvaOverride') {
        this._refreshErfPhaseFlag(k, erf);
        this._renderErfOverrideInputs(k, erf);
      }
      this.recompute();
      return;
    }

    if (action === 'bulk-erf' && typeof PlanMvErf !== 'undefined') {
      const erf = PlanMvErf._el(t.dataset.erf);
      if (!erf) return;
      erf.props = erf.props || {};
      if (t.dataset.field === 'nmd') { const v = parseFloat(t.value); if (v > 0) erf.props.nmdKva = v; else delete erf.props.nmdKva; }
      else if (t.dataset.field === 'cable') { const d = PlanMvErf.bulkDrawn(erf); if (d) d.route.cableType = t.value; else erf.props.cableType = t.value; }
      PlanMvErf._commit();
      this._markDirty();
      this.renderKiosks();
      this.recompute();
      return;
    }
    if (action === 'load-field') {
      const o = this._loadOwner(t.dataset.owner);
      const l = o && (o.loads || []).find(x => x.id === t.dataset.load);
      if (!l) return;
      const key = t.dataset.field;
      let v = t.value;
      if (t.type === 'number') v = parseFloat(v) || 0;
      if (key === 'kw') l.kw = v > 0 ? v : '';
      else if (key === 'length') { l.length = v; this._typedLength('len:load:' + l.id, v); }
      else l[key] = v;
      this._snapshot();
      this._markDirty();
      if (typeof PlanSync !== 'undefined' && PlanSync.pullLoadsFromDemand) PlanSync.pullLoadsFromDemand();   // the drawn load follows
      if (key === 'loadType' || key === 'motor') this.renderKiosks();     // kW placeholder, kVA, motor check
      else this._refreshLoadRow(o, l);
      this.recompute();
      return;
    }
    if (action === 'load-div') {
      const ty = PlanLoads.get(t.dataset.type);
      if (!ty) return;
      ty.diversity = Math.min(1, Math.max(0.05, parseFloat(t.value) || 1));
      this._snapshot(); this._markDirty();
      this.renderKiosks();
      if (typeof PlanUI !== 'undefined' && PlanUI.renderProps) PlanUI.renderProps();
      this.recompute();
      return;
    }

    if (action === 'minisub-field') {
      const ms = this.minisubs.find(m => m.id === t.dataset.ms);
      if (!ms) return;
      const field = t.dataset.field;
      if (field === 'mvFedFrom' && t.value && this._mvFeedsInto(ms.id, t.value)) {
        // Picking a minisub this one already feeds would close a loop.
        const other = this.minisubs.find(m => m.id === t.value);
        t.value = ms.mvFedFrom || '';
        UI.toast(`${other ? other.name : 'That minisub'} is fed from ${ms.name} — it can't also feed it.`, 'warning');
        return;
      }
      ms[field] = field === 'mvLength' ? (parseFloat(t.value) || 0) : t.value;
      if (field === 'mvFedFrom' && t.value === ms.id) ms.mvFedFrom = '';
      if (field === 'mvLength') this._typedLength('len:mv:' + ms.id, ms.mvLength);
      this._snapshot();
      this._markDirty();
      if ((field === 'mvCable' || field === 'mvFedFrom') && typeof PlanSync !== 'undefined') PlanSync.pullCablesFromDemand();   // drawn MV route follows
      // Only a rename affects the kiosk list (its Fed From dropdowns show
      // minisub names); a transformer pick is summary-only.
      if (field === 'name' || field === 'earthing') this.renderKiosks();   // earthing decides which cables take an earth conductor
      this.recompute();         // summary re-renders with the new value
      return;
    }
  },

  _onClick(e) {
    if (e.target.closest('.kiosk-name')) return;   // typing a name never folds the card
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;
    if (action === 'sel-erf') this._tickErf(btn, e.shiftKey);
    else if (action === 'sel-kiosk') this._tickKiosk(btn.dataset.kiosk, btn.checked);
    else if (action === 'sel-feeder') this._tickFeeder(btn.dataset.kiosk, btn.checked);
    else if (action === 'bulk-clear') this._clearSel();
    else if (action === 'sel-all') this._toggleSelectAll();
    else if (action === 'use-string-breaker') {
      const k = this.kioskById(btn.dataset.kiosk);
      if (!k) return;
      k.protection = btn.dataset.protection;
      this._snapshot();
      this._markDirty();
      this.renderKiosks();      // the card's picker and the side-bar list show the same pick
      this.recompute();
    }
    else if (action === 'toggle-ksl') {
      const id = btn.dataset.kiosk;
      if (this._kslOpen.has(id)) this._kslOpen.delete(id); else this._kslOpen.add(id);
      this.renderKiosks();
    }
    else if (action === 'use-incomer') {
      this.setIncomer(btn.dataset.kiosk, btn.dataset.protection);
    }
    else if (action === 'ksl-focus') {
      const el = document.querySelector(btn.dataset.target);
      const box = el && ((el._ss && el._ss.input) || el);       // the type-to-search box over a searchified picker
      if (box) { box.focus(); if (box.scrollIntoView) box.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
    }
    else if (action === 'string-tcc') {
      if (typeof ReticTcc !== 'undefined') ReticTcc.open(btn.dataset.kiosk);
    }
    else if (action === 'strings-tcc-all') {
      if (typeof ReticTcc !== 'undefined') ReticTcc.openAll(btn.dataset.ms);
    }
    else if (action === 'toggle-estimation') {
      this._estCollapsed = !this._estCollapsed;
      try { localStorage.setItem('protectionpro-retic-est-collapsed', this._estCollapsed ? '1' : '0'); } catch (e) { /* per-viewer convenience only */ }
      this.renderSettingsBar();
      this.updateBadges();          // the total chips are re-created by the render
    }
    else if (action === 'bulk-apply') this.applyBulk();
    else if (action === 'add-kiosk') this.addKiosk();
    else if (action === 'remove-empty') this.removeEmptyKiosks();
    else if (action === 'quick-build') this.quickBuild();
    else if (action === 'add-minisub') this.addMinisub();
    else if (action === 'del-minisub') this.deleteMinisub(btn.dataset.ms);
    else if (action === 'del-kiosk') { e.stopPropagation(); this.deleteKiosk(btn.dataset.kiosk); }
    else if (action === 'add-erf') this.addErf(btn.dataset.kiosk, 1);
    else if (action === 'add-erf-n') this.addErf(btn.dataset.kiosk, Math.max(1, Math.round(this.settings.quickErven || 5)));
    else if (action === 'del-erf') this.deleteErf(btn.dataset.kiosk, btn.dataset.erf);
    else if (action === 'add-load') this.addLoad(btn.dataset.owner);
    else if (action === 'del-load') this.deleteLoad(btn.dataset.owner, btn.dataset.load);
    else if (action === 'show-load') this._showLoadOnPlan(btn.dataset.load);
    else if (action === 'load-types') { if (typeof PlanLoads !== 'undefined') PlanLoads.openManager(); }
    else if (action === 'toggle-calc') {
      // Show/hide a calculation panel in place — no re-render, so focus and
      // scroll stay put. A panel is filled as it opens; the update passes keep open ones current.
      e.stopPropagation();
      const key = btn.dataset.calc;
      const open = !this._calcOpen.has(key);
      if (open) { this._calcOpen.add(key); this._fillCalc(key); } else this._calcOpen.delete(key);
      document.querySelectorAll(`[data-calc-panel="${key}"]`).forEach(p => { p.hidden = !open; });
      document.querySelectorAll(`[data-calc="${key}"]`).forEach(b => {
        b.setAttribute('aria-expanded', String(open));
        const caret = b.querySelector('.calc-caret');
        if (caret) caret.textContent = open ? '▴' : '▾';
      });
    }
    else if (action === 'collapse-all') {
      // View state only (like one card's toggle): no undo step, no recompute.
      const fold = this.kiosks.some(k => !k.collapsed);
      for (const k of this.kiosks) k.collapsed = fold;
      this.render();
    }
    else if (action === 'toggle-kiosk') {
      const k = this.kioskById(btn.dataset.kiosk);
      if (k) { k.collapsed = !k.collapsed; this.render(); }
    }
    else if (action === 'undo') this.undo();
    else if (action === 'redo') this.redo();
    else if (action === 'report') this.exportReport();
    else if (action === 'diagram') {
      if (typeof ReticDiagram !== 'undefined') ReticDiagram.open();
    }
    else if (action === 'push-sld') this.pushToSLD();
    else if (action === 'sld-add') this.addToSLD(btn.dataset.ms || null);
    else if (action === 'sync-reset') {
      // Follow the site plan's measured length again.
      if (typeof Sync !== 'undefined') { Sync.resetOverride(btn.dataset.key); Sync.run(); }
      this.render();
      this.recompute();
    }
    else if (action === 'show-plan-route') this._showOnPlan(btn.dataset.route);
    else if (action === 'toggle-settings') {
      this._settingsOpen = !this._settingsOpen;
      this.renderSettingsBar();
      this.updateBadges();          // chips are re-created by the render above
    }
    else if (action === 'toggle-qb') {
      // Desktop lays the Quick Build fields out inline regardless, so only
      // re-render (and toggle) when the collapse actually applies.
      if (!this._isMobile()) return;
      this._qbOpen = !this._qbOpen;
      this.renderKiosks();
    }
    else if (action === 'toggle-summary') this._toggleSummary();
    else if (action === 'close-drawers') this._closeDrawers();
  },

  // ─── Mobile drawer (summary slides over the kiosk list) ───
  _isMobile() {
    return typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 768px)').matches;
  },

  _toggleSummary(force) {
    const panel = document.getElementById('retic-summary');
    if (!panel) return;
    const open = force != null ? force : !panel.classList.contains('mobile-open');
    panel.classList.toggle('mobile-open', open);
    document.getElementById('retic-drawer-backdrop')?.classList.toggle('on', open);
  },

  _closeDrawers() { this._toggleSummary(false); },

  // ─── SLD bridge: push each minisub onto the diagram ───
  // Each minisub becomes a transformer → LV bus → static load stack, so the
  // existing analyses (fault, load flow, cable sizing, duty check, load
  // diversity, transformer loading) see the minisub with its real source
  // impedance behind the diversified demand — not a bare floating load.

  // Find a pushed component by its back-ref (see pushToSLD). The back-refs
  // survive undo and project save (undo.js deep-clones whole components), so
  // repeat pushes track a minisub across renames.
  _sldComp(minisubId, role) {
    return [...AppState.components.values()]
      .find(c => c.reticMinisubId === minisubId && c.reticRole === role) || null;
  },

  // Wire two pushed components together unless that connection already exists
  // (either orientation) — so adopting a legacy load, or re-pushing after the
  // user rewired part of the stack, doesn't stack duplicate wires.
  _ensureWire(fromId, fromPort, toId, toPort) {
    for (const w of AppState.wires.values()) {
      if ((w.fromComponent === fromId && w.toComponent === toId) ||
          (w.fromComponent === toId && w.toComponent === fromId)) return;
    }
    AppState.addWire(fromId, fromPort, toId, toPort, true);
  },

  // Apply a standard-library transformer entry to a component.
  _applyTxEntry(comp, entry) {
    if (typeof Properties !== 'undefined' && Properties.applyStandardType) {
      Properties.applyStandardType(comp, 'transformer', entry.id);
    } else {
      comp.props.rated_mva = entry.rated_mva;
      comp.props.voltage_hv_kv = entry.voltage_hv_kv;
      comp.props.voltage_lv_kv = entry.voltage_lv_kv;
      comp.props.z_percent = entry.z_percent;
      comp.props.x_r_ratio = entry.x_r_ratio;
      comp.props.vector_group = entry.vector_group;
    }
    comp.props.standard_type = entry.id;   // applyStandardType leaves this to the caller
  },

  // Snapshot of the design basis behind one minisub, stamped onto its pushed
  // transformer so the on-diagram info box survives a save/reload (the ADMD
  // results themselves are not persisted). Refreshed on every push.
  _minisubInfo(ms, m, res, tx) {
    const s = this.settings;
    const byId = {};
    for (const kr of (res.kiosks || [])) byId[kr.kioskId] = kr;
    // Connection-weighted mean ADMD across this minisub's kiosks — honours
    // per-kiosk overrides and the Herman-Beta derived values.
    let admdSum = 0, admdConns = 0, worstVD = null;
    for (const k of this.kiosks) {
      if (this._rootOf(k.id) !== ms.id) continue;
      const kr = byId[k.id];
      if (kr) { admdSum += (kr.admdKVA || 0) * (kr.conns || 0); admdConns += kr.conns || 0; }
      const vd = this._cumulativeFeederVD(k.id, byId);
      if (vd != null && (worstVD == null || vd > worstVD)) worstVD = vd;
    }
    return {
      name: ms.name || m.name || ms.id,
      conns: m.conns, numKiosks: m.numKiosks,
      totalKVA: m.totalKVA, currentA: m.currentA,
      txLabel: tx ? tx.label : null, txUtil: tx ? tx.util : null,
      loadClass: this._classLabel(s.loadClass),
      admdKVA: admdConns ? +(admdSum / admdConns).toFixed(2) : (s.admd || null),
      method: (res.settings && res.settings.estimationMethod) || s.estimationMethod,
      correction: s.correctionMethod,
      worstVD: worstVD != null ? +worstVD.toFixed(2) : null,
      vdLimit: s.maxFeederVD,
    };
  },

  // Create (or adopt) the transformer → LV bus → load stack of one minisub at
  // x / yLoad, tagged with reticMinisubId / reticRole. Returns { xfmr, bus,
  // load, updated } or null.
  _buildStack(ms, x, yLoad) {
    const base = `Retic: ${ms.name || ms.id}`;
    // Legacy projects have only a name-matched static load — adopt it.
    let load = this._sldComp(ms.id, 'load');
    if (!load) {
      load = [...AppState.components.values()]
        .find(c => c.type === 'static_load' && !c.reticMinisubId && c.props.name === base) || null;
    }
    let xfmr = this._sldComp(ms.id, 'tx');
    let bus = this._sldComp(ms.id, 'bus');
    const updated = !!(load || xfmr);
    if (load) { x = load.x; yLoad = load.y; }
    if (!xfmr) { xfmr = AppState.addComponent('transformer', x, yLoad - 160); if (!xfmr) return null; }
    if (!bus) { bus = AppState.addComponent('bus', x, yLoad - 80); if (!bus) return null; }
    if (!load) { load = AppState.addComponent('static_load', x, yLoad); if (!load) return null; }
    // Primary is left unwired — the user connects it to their MV supply.
    // Buses take free-position 'at_<offset>' attachments; 'at_0' is the bar
    // centre, so the stack draws as one straight vertical run.
    this._ensureWire(xfmr.id, 'secondary', bus.id, 'at_0');
    this._ensureWire(bus.id, 'at_0', load.id, 'in');
    for (const [c, role] of [[xfmr, 'tx'], [bus, 'bus'], [load, 'load']]) {
      c.reticMinisubId = ms.id;
      c.reticRole = role;
    }
    return { xfmr, bus, load, updated };
  },

  // Write a minisub's demand, transformer and names onto its stack.
  // value(key, source, current) reads overrides (the sync pass); without it
  // Demand's figure is written as-is (the button).
  _applyStack(st, ms, m, res, value) {
    const { xfmr, bus, load } = st;
    let tx = this._minisubTx(ms, m.totalKVA);
    if (!tx) return null;
    const base = `Retic: ${ms.name || m.name || ms.id}`;
    if (!value) {
      if (xfmr.props.standard_type !== tx.entry.id) this._applyTxEntry(xfmr, tx.entry);
      xfmr.reticTx = tx.entry.id;
    } else if (xfmr.reticTx == null && !st.isNew) {
      // A stack pushed before the sync existed keeps its transformer: one
      // picked on the single line becomes Demand's pick; anything else stays
      // until Demand's pick changes.
      const cur = xfmr.props.standard_type;
      if (cur && cur !== tx.entry.id && this._txOptions().some(o => o.id === cur)) {
        ms.txTypeId = cur;
        tx = this._minisubTx(ms, m.totalKVA);
      }
      xfmr.reticTx = tx.entry.id;
    } else if (xfmr.reticTx !== tx.entry.id) {
      // Demand's pick changed (or, on Auto, the demand moved to another size).
      this._applyTxEntry(xfmr, tx.entry);
      xfmr.reticTx = tx.entry.id;
    }
    const lv = tx.entry.voltage_lv_kv;
    xfmr.props.name = `${base} TX`;
    bus.props.name = `${base} LV`;
    load.props.name = base;
    for (const c of [xfmr, bus, load]) c.reticName = c.props.name;
    bus.props.voltage_kv = lv;
    bus.props.bus_type = 'PQ';
    // The aggregate load is the Demand figure less what is fed straight from
    // the minisub as its own motor / static load parts (see _applyLoadParts).
    const dd = (typeof PlanLoads !== 'undefined') ? PlanLoads.demandByRow()[ms.id] : null;
    const kva = +Math.max(0, +m.totalKVA - (dd ? dd.kva : 0)).toFixed(2);
    load.props.rated_kva = value ? value('kva:' + ms.id, kva, load.props.rated_kva) : kva;
    load.props.power_factor = 0.95;
    load.props.demand_factor = 1.0;     // demand is already after-diversity
    load.props.voltage_kv = lv;
    xfmr.reticInfo = this._minisubInfo(ms, m, res, tx);
    this._applyLoadParts(st, ms, value);
    return tx;
  },

  // ─── Custom loads fed straight from a minisub → parts on its LV bus ───
  // A load of a type marked Motor becomes an induction motor, any other a static
  // load; each carries its Demand row id (reticLoadId) so a later pass updates
  // it in place. Loads on a kiosk stay inside the aggregate load (fixed kVA).
  _loadPartMap(msId) {
    const out = {};
    for (const c of AppState.components.values()) if (c.reticLoadId && c.reticMinisubId === msId) out[c.reticLoadId] = c;
    return out;
  },
  _removeLoadParts(msId) {
    for (const c of Object.values(this._loadPartMap(msId))) AppState.removeComponent(c.id);
  },
  _STARTER_KEYS: { 'DOL': 'dol', 'Star-delta': 'star_delta', 'Autotransformer': 'autotransformer', 'Soft starter': 'soft_starter', 'VFD': 'vfd' },
  _applyLoadParts(st, ms, value) {
    if (typeof PlanLoads === 'undefined') return;
    const { bus, load } = st;
    const parts = this._loadPartMap(ms.id);
    const want = PlanLoads.rows().filter(r => r.owner === ms && PlanLoads.get(r.row.loadType) && PlanLoads.rowKva(r.row) > 0);
    const keep = new Set();
    let maxOff = 0;
    want.forEach(({ row }, i) => {
      const t = PlanLoads.get(row.loadType), kw = PlanLoads.rowKw(row), div = PlanLoads.diversity(t);
      const isMotor = PlanLoads.isMotor(row, t);
      const type = isMotor ? 'motor_induction' : 'static_load';
      let c = parts[row.id];
      if (c && c.type !== type) { AppState.removeComponent(c.id); c = null; }
      const off = 80 * (Math.floor(i / 2) + 1) * (i % 2 ? -1 : 1);       // alternate right / left of the aggregate load
      const isNew = !c;
      // A figure typed on the single line is kept (an override, like the aggregate load's kVA); a part just made takes Demand's.
      const val = (field, src) => (value && !isNew) ? value(`l:${field}:${row.id}`, src, c.props[field]) : src;
      if (!c) {
        c = AppState.addComponent(type, bus.x + off, load.y);
        if (!c) return;
        this._ensureWire(bus.id, 'at_' + off, c.id, 'in');
      }
      maxOff = Math.max(maxOff, Math.abs(off));
      c.reticMinisubId = ms.id;
      c.reticLoadId = row.id;
      c.props.name = row.name || t.name;
      c.reticName = c.props.name;
      c.props.demand_factor = val('demand_factor', div);     // Demand's diversity, so load flow draws what Demand counted
      c.props.power_factor = val('power_factor', t.pf);
      if (isMotor) {
        c.props.rated_kw = val('rated_kw', kw);
        c.props.voltage_kv = t.volt / 1000;
        c.props.efficiency = t.eff || 0.93;
        c.props.locked_rotor_current = t.lrc || 6;
        c.props.locked_rotor_torque_pct = t.lrtPct || 150;
        c.props.starting_method = this._STARTER_KEYS[t.start] || 'dol';
        if (t.rpm > 0) c.props.rated_speed_rpm = t.rpm;
      } else {
        c.props.rated_kva = val('rated_kva', +(kw / (t.pf > 0 ? t.pf : 1)).toFixed(2));
        c.props.voltage_kv = bus.props.voltage_kv;
      }
      keep.add(row.id);
    });
    for (const [id, c] of Object.entries(parts)) if (!keep.has(id)) AppState.removeComponent(c.id);
    if (maxOff) bus.props.busWidth = Math.max(bus.props.busWidth || 120, 2 * maxOff + 80);
  },

  // Each minisub's stack, by role. { msId: { tx, bus, load } }
  _stacks() {
    const out = {};
    for (const c of AppState.components.values()) {
      if (!c.reticMinisubId || !c.reticRole) continue;
      (out[c.reticMinisubId] = out[c.reticMinisubId] || {})[c.reticRole] = c;
    }
    return out;
  },
  sldInUse() { return [...AppState.components.values()].some(c => c.reticMinisubId); },

  // Where the next new stack goes: right of the stacks already drawn.
  _nextStackX() {
    let x = 200;
    for (const c of AppState.components.values()) if (c.reticRole === 'tx') x = Math.max(x, c.x);
    return x + 220;
  },

  // ── Keep workspaces in sync: Demand → single line (routine 'demand-sld') ──
  // Once a minisub stack is on the single line ("Add to the single line"),
  // every minisub with demand gets one, and each stack follows Demand:
  // the load is the diversified demand (a value typed on the single line is
  // kept as an override), the transformer follows Demand's pick on Auto (a
  // library transformer picked on the single line becomes Demand's pick),
  // names follow the minisub (a stack renamed on the single line renames the
  // minisub). A minisub deleted in Demand takes its stack (Undo in Demand puts
  // it back); a stack deleted on the single line leaves the minisub, marked
  // "not on the single line" with Add back.
  _stackPairs: [],
  _stackSeen: new Set(),     // minisubs whose stack was complete at the last pass
  _adoptPending: false,

  syncToSLD(ctx = {}) {
    if (!this.state || !this.sldInUse() && !this._stackPairs.length) return false;
    const issue = ctx.issue || (() => {});
    const notice = ctx.notice || (() => {});
    const comps = AppState.components;
    const fp = () => AppState._hashText(JSON.stringify([
      [...comps.values()].filter(c => c.reticMinisubId).map(c => [c.id, c.props, c.x, c.y]),
      this.minisubs.map(m => [m.id, m.name, m.txTypeId || '', !!m.sldOff]),
    ]));
    const before = fp();
    const msById = new Map(this.minisubs.map(m => [m.id, m]));

    // 1. A minisub back in Demand (undo there) gets its stack back.
    for (const p of this._stackPairs) {
      if (p.state === 'removed' && msById.has(p.msId)) {
        for (const c of p.comps) if (!comps.has(c.id)) comps.set(c.id, JSON.parse(JSON.stringify(c)));
        for (const w of p.wires) if (!AppState.wires.has(w.id) && comps.has(w.fromComponent) && comps.has(w.toComponent)) AppState.wires.set(w.id, JSON.parse(JSON.stringify(w)));
        p.state = 'restored';
      }
    }
    this._stackPairs = this._stackPairs.filter(p => p.state === 'removed');

    let stacks = this._stacks();
    // 2. A minisub gone from Demand takes its stack (kept to put back).
    const goneNames = [];
    for (const [msId, st] of Object.entries(stacks)) {
      if (msById.has(msId)) continue;
      const ids = new Set(Object.values(st).map(c => c.id));
      const p = {
        msId, state: 'removed',
        comps: [...ids].map(id => JSON.parse(JSON.stringify(comps.get(id)))),
        wires: [...AppState.wires.values()].filter(w => ids.has(w.fromComponent) || ids.has(w.toComponent)).map(w => JSON.parse(JSON.stringify(w))),
      };
      this._stackPairs.push(p);
      if (st.load) goneNames.push(st.load.props.name || 'Minisub');
      for (const id of ids) AppState.removeComponent(id);
      this._removeLoadParts(msId);
    }
    if (goneNames.length) notice(`${goneNames.join(', ')} removed from the single line too · Undo in Demand puts ${goneNames.length === 1 ? 'it' : 'them'} back`);
    stacks = this._stacks();

    // 3. A stack taken apart on the single line (a delete, or its undo / redo):
    //    the minisub stays in Demand, off the single line; the rest of its
    //    stack goes. A whole stack back (undo there) puts it on again.
    for (const ms of this.minisubs) {
      const st = stacks[ms.id] || {};
      const whole = st.tx && st.load;
      if (ms.sldOff && st.tx) ms.sldOff = false;
      else if (!whole && this._stackSeen.has(ms.id)) {
        ms.sldOff = true;
        this._removeLoadParts(ms.id);
        for (const c of Object.values(st)) {
          const wired = [...AppState.wires.values()].some(w => (w.fromComponent === c.id || w.toComponent === c.id)
            && ![st.tx, st.bus, st.load].some(o => o && o !== c && (w.fromComponent === o.id || w.toComponent === o.id)));
          if (c.reticRole === 'bus' && wired) { delete c.reticMinisubId; delete c.reticRole; }   // the bus feeds other parts: it stays
          else AppState.removeComponent(c.id);
        }
      }
    }
    stacks = this._stacks();

    // 4. Names and transformer edits made on the single line go to Demand.
    for (const ms of this.minisubs) {
      const st = stacks[ms.id];
      if (!st) continue;
      for (const c of [st.tx, st.load, st.bus]) {
        if (!c || !c.reticName || c.props.name === c.reticName) continue;
        const nm = String(c.props.name || '').replace(/^Retic:\s*/, '').replace(/\s+(TX|LV)$/, '').trim();
        if (nm && nm !== ms.name) ms.name = nm;
        break;
      }
      if (st.tx && st.tx.reticTx && st.tx.props.standard_type && st.tx.props.standard_type !== st.tx.reticTx
          && this._txOptions().some(o => o.id === st.tx.props.standard_type)) {
        ms.txTypeId = st.tx.props.standard_type;     // picked on the single line: Demand's pick, Auto off
      }
    }

    // 5. Demand figures, once ADMD is current for what Demand holds now.
    if (!this.resultIsCurrent()) {
      this.computeInBackground();
      if (ctx.adopt) this._adoptPending = true;
    } else {
      const res = AppState.reticResults;
      const byMs = new Map((res.minisubs || []).map(m => [m.minisubId, m]));
      const adopt = ctx.adopt || this._adoptPending;
      // An old project's typed loads are kept as overrides on its first pass.
      const value = (key, src, cur) => {
        if (adopt && !Sync.override(key) && cur != null && cur !== '' && cur !== 0 && !Sync.same(cur, src)) Sync.setOverride(key, cur, src);
        return ctx.value ? ctx.value(key, src, cur) : src;
      };
      const max = this._txOptions().reduce((a, o) => Math.max(a, o.kva), 0);
      for (const ms of this.minisubs) {
        const m = byMs.get(ms.id);
        let st = stacks[ms.id];
        if (!st && !ms.sldOff && m && m.totalKVA > 0) {
          st = this._buildStack(ms, this._nextStackX(), 480);
          if (st) st = { tx: st.xfmr, bus: st.bus, load: st.load, isNew: !st.updated };
        }
        if (!st || !st.tx || !st.bus || !st.load || !m) continue;
        this._applyStack({ xfmr: st.tx, bus: st.bus, load: st.load, isNew: !!st.isNew }, ms, m, res, value);
        if (max && m.totalKVA > max) issue('demand-tx-max:' + ms.id, `${ms.name}: the demand (${(+m.totalKVA).toFixed(0)} kVA) is more than the largest transformer in the library (${max} kVA).`);
      }
      this._adoptPending = false;
    }

    // Stacks whose transformer primary is not connected to an MV supply.
    stacks = this._stacks();
    const loose = Object.values(stacks).filter(st => st.tx && ![...AppState.wires.values()]
      .some(w => (w.fromComponent === st.tx.id && w.fromPort === 'primary') || (w.toComponent === st.tx.id && w.toPort === 'primary')));
    if (loose.length) issue('demand-tx-unwired', `${loose.length} minisub transformer${loose.length === 1 ? ' is' : 's are'} not connected to an MV supply on the single line — wire ${loose.length === 1 ? 'its' : 'each'} primary to the MV bus to include the reticulation in the studies.`);
    this._stackSeen = new Set(Object.entries(stacks).filter(([, st]) => st.tx && st.load).map(([id]) => id));
    return fp() !== before;
  },

  // "Add to the single line": the first stacks (then the pass keeps them),
  // or one minisub's stack back after it was deleted there. One undo step.
  addToSLD(msId) { return (typeof ProjectHistory !== 'undefined' ? ProjectHistory.group.bind(ProjectHistory) : (l, f) => f())('Add to the single line', () => this._addToSLD(msId)); },
  async _addToSLD(msId) {
    if (!this.resultIsCurrent()) await this._doCompute();
    const res = AppState.reticResults;
    const byMs = new Map(((res && res.minisubs) || []).map(m => [m.minisubId, m]));
    let made = 0, firstId = null;
    for (const ms of this.minisubs) {
      if (msId && ms.id !== msId) continue;
      const m = byMs.get(ms.id);
      if (!m || !(m.totalKVA > 0)) continue;
      ms.sldOff = false;
      const st = this._buildStack(ms, this._nextStackX(), 480);
      if (!st) continue;
      this._applyStack(st, ms, m, res, null);
      made++;
      if (!firstId) firstId = st.xfmr.id;
    }
    if (!made) { UI.alert('No diversified demand yet — add kiosks and erven first.'); return; }
    this._stackSeen = new Set(Object.entries(this._stacks()).filter(([, st]) => st.tx && st.load).map(([id]) => id));
    AppState.dirty = true;
    this._snapshot();
    if (typeof UndoManager !== 'undefined') UndoManager.snapshot();
    UI.toast(`${made} minisub${made === 1 ? '' : 's'} on the single line — they follow Demand from now on. Wire each transformer primary to the MV supply.`, 'success', 6000);
    this.renderSummary();
  },

  // The button (Keep workspaces in sync off): add or update every stack now.
  pushToSLD() { return (typeof ProjectHistory !== 'undefined' ? ProjectHistory.group.bind(ProjectHistory) : (l, f) => f())('Push demand to the single line', () => this._pushToSLD()); },
  async _pushToSLD() {
    const res = AppState.reticResults;
    const entries = ((res && res.minisubs) || []).filter(m => m.totalKVA > 0);
    if (!entries.length) {
      UI.alert('No diversified demand yet — add kiosks and erven first.');
      return;
    }
    const msgs = [];
    let firstId = null;
    entries.forEach((m, i) => {
      const ms = this.minisubs.find(x => x.id === m.minisubId);
      if (!ms) return;
      // Layout: one column per minisub, 4 across then wrap. Existing parts keep
      // their coordinates — the user may have arranged the diagram.
      const col = i % 4, row = Math.floor(i / 4);
      const st = this._buildStack(ms, 420 + col * 220, 320 + row * 280 + 160);
      if (!st) return;
      const tx = this._applyStack(st, ms, m, res, null);
      if (!tx) return;
      msgs.push(`${st.updated ? 'Updated' : 'Added'} "${st.load.props.name}" — ${m.totalKVA} kVA on ${tx.label}`);
      if (!firstId) firstId = st.xfmr.id;
    });
    if (!msgs.length) {
      UI.alert('Nothing to push — no standard distribution transformer is available for the demand.');
      return;
    }
    AppState.dirty = true;
    if (typeof UndoManager !== 'undefined') UndoManager.snapshot();
    await UI.alert(msgs.join('\n')
      + '\nWire each transformer primary to its MV supply bus to include the reticulation demand in your SLD studies.');
    this.deactivate();
    if (firstId && typeof Canvas !== 'undefined') {
      AppState.selectedIds = new Set([firstId]);
      Canvas.render();
      if (Canvas.centerOnComponent) Canvas.centerOnComponent(firstId, { onlyIfOffscreen: true });
    }
  },

  // ─── Rendering ───
  render() {
    if (!this._active) return;
    this._migrateProtection();
    this.renderSettingsBar();
    this.renderKiosks();
    this.renderSummary();
  },

  renderSettingsBar() {
    this._renderSettingsBar();
    this._searchifyCables();
  },

  renderKiosks() {
    this._renderKiosks();
    this._searchifyCables();
  },

  // Every cable dropdown here is a wildcard type-to-filter box ("16 cu",
  // "25*xlpe"); the native select keeps its value + the delegated handlers.
  _searchifyCables() {
    if (typeof SearchSelect === 'undefined') return;
    document.querySelectorAll('#retic-workspace select[data-cable-select]').forEach(sel =>
      SearchSelect.attach(sel, { placeholder: sel.dataset.ssPlaceholder || 'Type to search cables — e.g. 16 cu, 25*xlpe' }));
  },

  _renderSettingsBar() {
    const bar = document.getElementById('retic-settings-bar');
    if (!bar) return;
    const s = this.settings;
    const isHB = s.estimationMethod === 'Herman Beta';
    const classOpts = STANDARD_LOAD_CLASSES.map(c =>
      `<option value="${c.id}" ${s.loadClass === c.id ? 'selected' : ''}>${escHtml(c.label)}</option>`).join('');
    const methodOpts = ESTIMATION_METHODS.map(m =>
      `<option value="${m}" ${s.estimationMethod === m ? 'selected' : ''}>${m}</option>`).join('');
    const corrOpts = LOAD_CLASS_CORRECTIONS.map(m =>
      `<option value="${m}" ${s.correctionMethod === m ? 'selected' : ''}>${m}</option>`).join('');

    bar.classList.toggle('open', this._settingsOpen);
    bar.innerHTML = `
      <div class="retic-settings-fields">
      <div class="retic-estimation${this._estCollapsed ? ' collapsed' : ''}">
        <button type="button" class="retic-est-head" data-action="toggle-estimation" aria-expanded="${!this._estCollapsed}"
          title="Show / hide the load estimation settings"><span class="retic-est-caret">${this._estCollapsed ? '▸' : '▾'}</span>Load estimation</button>
        <span class="retic-est-summary">${escHtml(this._estimationSummary())}</span>
        <div class="retic-est-fields">
      <div class="retic-field">
        <label>Estimation Method</label>
        <select data-action="setting" data-field="estimationMethod">${methodOpts}</select>
      </div>
      <div class="retic-field">
        <label>Correction (Empirical)</label>
        <select data-action="setting" data-field="correctionMethod" ${isHB ? 'disabled' : ''}>${corrOpts}</select>
      </div>
      <div class="retic-field">
        <label>Default Load Class</label>
        <select data-action="setting" data-field="loadClass">${classOpts}</select>
      </div>
      <div class="retic-field">
        <label>Default ADMD (kVA${this._classIs3ph(STANDARD_LOAD_CLASSES.find(c => c.id === s.loadClass)) ? '/phase' : ''})</label>
        <input type="number" step="0.01" data-action="setting" data-field="admd" value="${numAttr(s.admd)}" ${isHB ? 'disabled' : ''} title="${isHB ? 'ADMD is derived from the load class in Herman-Beta' : 'Empirical per-consumer ADMD'}">
      </div>
      <div class="retic-field">
        <label>Risk z (Herman-Beta)</label>
        <input type="number" step="0.01" min="0.5" max="4" data-action="setting" data-field="riskZ" value="${numAttr(s.riskZ)}" ${isHB ? '' : 'disabled'}
          title="Design risk factor: the standard-normal z in I = Nµ + z√Nσ — the probability that actual maximum demand exceeds the design value.\nz = 1.28 → 10% risk (NRS 034-1 convention)\nz = 1.64 → 5% risk\nz = 2.33 → 1% risk\nHigher z = more conservative design. Herman-Beta only — the Empirical method carries its margin in the ADMD and correction factors.">
        <span class="retic-hint">${this._riskHint(s.riskZ)}</span>
      </div>
      <div class="retic-field">
        <label>Transformer confidence (%)</label>
        <input type="number" step="1" min="1" max="99" placeholder="= Risk z" data-action="setting" data-field="trfrConfidence" value="${numAttr(s.trfrConfidence)}" ${isHB ? '' : 'disabled'}
          title="Confidence level for the transformer / minisub total in Herman-Beta, separate from the risk z used for feeders and kiosks.\n50% → z = 0 (expected demand — a transformer's thermal mass rides through short peaks)\n90% → z = 1.28\nBlank → use the risk z everywhere.">
      </div>
        </div>
      </div>
      <div class="retic-field">
        <label>Max Feeder VD (%)</label>
        <input type="number" step="0.5" data-action="setting" data-field="maxFeederVD" value="${numAttr(s.maxFeederVD)}">
      </div>
      <div class="retic-field">
        <label>Max Service VD (%)</label>
        <input type="number" step="0.5" data-action="setting" data-field="maxRunVD" value="${numAttr(s.maxRunVD)}">
      </div>
      <div class="retic-field">
        <label title="A kiosk incomer on Auto is the smallest LV MCCB / ACB at or above this factor × the kiosk's own design current (its erven, custom loads and street lighting).">Incomer factor (Auto)</label>
        <input type="number" step="0.05" min="1" placeholder="1.2" data-action="setting" data-field="incomerFactor" value="${numAttr(s.incomerFactor || '')}">
      </div>
      <div class="retic-field">
        <label>LV Conductor</label>
        <select data-action="setting" data-field="lvConductor" title="The project's standard LV conductor: those cables are listed first in every LV cable picker (Demand and site plan); the others stay one click away under Show all cables.">
          ${['', 'Al', 'Cu'].map(v => `<option value="${v}"${(s.lvConductor || '') === v ? ' selected' : ''}>${v || 'Any'}</option>`).join('')}</select>
      </div>
      <div class="retic-field">
        <label>MV Conductor</label>
        <select data-action="setting" data-field="mvConductor" title="The project's standard MV conductor: those cables are listed first in MV cable pickers on the site plan.">
          ${['', 'Al', 'Cu'].map(v => `<option value="${v}"${(s.mvConductor || '') === v ? ' selected' : ''}>${v || 'Any'}</option>`).join('')}</select>
      </div>
      </div>
      <div class="retic-totals">
        <div class="retic-chip"><span class="val" id="retic-total-kva">—</span><span class="lbl">Total kVA</span></div>
        <div class="retic-chip"><span class="val" id="retic-total-a">—</span><span class="lbl">Current A</span></div>
        <div class="retic-chip"><span class="val" id="retic-total-conns">—</span><span class="lbl">Conns</span></div>
        <button class="retic-btn retic-mobile-only" data-action="toggle-settings"
          title="Show/hide the design settings">${this._settingsOpen ? '✕ Setup' : '⚙ Setup'}</button>
      </div>`;
  },

  // One-line recap of the load estimation group, shown while it is folded.
  _estimationSummary() {
    const s = this.settings;
    const parts = [s.estimationMethod, this._classLabel(s.loadClass)];
    if (s.estimationMethod === 'Herman Beta') {
      parts.push(`z ${s.riskZ}`);
      if (s.trfrConfidence != null && s.trfrConfidence !== '') parts.push(`transformer ${s.trfrConfidence}%`);
    } else {
      parts.push(`${s.correctionMethod} correction`, `ADMD ${s.admd} kVA`);
    }
    return parts.join(' · ');
  },

  // Human-readable meaning of the Herman-Beta risk factor: the standard-normal
  // exceedance probability for z (Abramowitz–Stegun 26.2.17 approximation).
  _riskHint(z) {
    if (!(z > 0)) return '';
    const t = 1 / (1 + 0.2316419 * z);
    const d = Math.exp(-z * z / 2) / Math.sqrt(2 * Math.PI);
    const p = d * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937
      + t * (-1.821255978 + t * 1.330274429))));
    const riskPct = p * 100;
    if (riskPct < 0.1) return '≈ <0.1% risk of exceedance (>99.9% confidence)';
    const dp = riskPct < 10 ? 1 : 0;
    return `≈ ${riskPct.toFixed(dp)}% risk of exceedance (${(100 - riskPct).toFixed(dp)}% confidence)`;
  },

  // Reticulation is 230/400 V, so list LV cables first; MV kept selectable
  // below for the odd mixed library, but they're rarely what's wanted here.
  // Demand pickers offer LV distribution cables from the one cable library
  // (4-core, then 2-core single-phase services), the project's standard
  // conductor first; the others after "Show all cables…".
  // True when `msId` is upstream of `candId` on the MV fed-from chain (or is
  // it) — feeding msId from candId would then close a loop.
  _mvFeedsInto(msId, candId) {
    const seen = new Set();
    for (let cur = candId; cur && !seen.has(cur); ) {
      if (cur === msId) return true;
      seen.add(cur);
      const m = this.minisubs.find(x => x.id === cur);
      cur = m ? m.mvFedFrom : '';
    }
    return false;
  },

  // MV cables (the link between transformers / minisubs).
  _mvCableOptions(selected, showAll) {
    return CableLib.options(selected, {
      filter: CableLib.reticFilter('mv'), groups: CableLib.reticGroups(),
      prefer: CableLib.reticPrefer('mv'), showAll: !!showAll,
    });
  },

  _cableOptions(selected, showAll) {
    return CableLib.options(selected, {
      filter: CableLib.reticFilter('lv'), groups: CableLib.reticGroups(),
      prefer: CableLib.reticPrefer('lv'), showAll: !!showAll,
    });
  },

  // Quick Build panel: one click builds N kiosks × M erven with the chosen
  // service/feeder cables and the worst-case service length — the typical
  // "rough out the network fast" workflow.
  _quickBuildBar() {
    const s = this.settings;
    return `
      <div class="retic-quickbuild${this._qbOpen ? '' : ' collapsed'}">
        <span class="qb-title" data-action="toggle-qb" title="Bulk-build the network: adds the kiosks and erven below in one step (one undo). The same cable/length defaults are used by + Erf and + N Erven.">⚡ Quick Build<span class="qb-caret retic-mobile-only">${this._qbOpen ? '▾' : '▸'}</span></span>
        <div class="qb-fields">
        <div class="retic-field"><label>Kiosks</label>
          <input type="number" step="1" min="1" data-action="setting" data-field="quickKiosks" value="${Number(s.quickKiosks) || 1}"></div>
        <div class="retic-field"><label>Erven / Kiosk</label>
          <input type="number" step="1" min="0" data-action="setting" data-field="quickErven" value="${Number(s.quickErven) || 0}"></div>
        <div class="retic-field"><label>Service Cable</label>
          <select data-action="setting" data-field="quickServiceCable" data-cable-select>${this._cableOptions(s.quickServiceCable)}</select></div>
        <div class="retic-field"><label>Service Len (m)</label>
          <input type="number" step="1" min="1" data-action="setting" data-field="quickServiceLen" value="${Number(s.quickServiceLen) || 0}" title="Worst-case (longest) service run — applied to every erf so the VD check covers the worst stand"></div>
        <div class="retic-field"><label>Feeder Cable</label>
          <select data-action="setting" data-field="quickFeederCable" data-cable-select>${this._cableOptions(s.quickFeederCable)}</select></div>
        <div class="retic-field"><label>Feeder Len (m)</label>
          <input type="number" step="1" min="0" data-action="setting" data-field="quickFeederLen" value="${Number(s.quickFeederLen) || 0}"></div>
        <div class="retic-field"><label>MV Cable</label>
          <select data-action="setting" data-field="quickMvCable" data-cable-select title="Default MV cable between transformers / minisubs (new minisubs and drawn MV routes start with it)">${this._mvCableOptions(s.quickMvCable)}</select></div>
        <div class="retic-field"><label>Feed From</label>
          <select data-action="setting" data-field="quickFeedFrom" title="Minisub the new kiosks feed from — ADMD diversity is applied per minisub across its downstream loads">${
            this.minisubs.map(m => `<option value="${m.id}" ${s.quickFeedFrom === m.id ? 'selected' : ''}>${escHtml(m.name)}</option>`).join('')
          }</select></div>
        <label class="qb-chain" title="Checked: each kiosk is fed from the previous one (chain continues from the selected minisub's last kiosk). Unchecked: every kiosk is fed directly from the minisub.">
          <input type="checkbox" data-action="setting" data-field="quickChain" ${s.quickChain ? 'checked' : ''}> Daisy-chain</label>
        <button class="retic-btn primary" data-action="quick-build">Build →</button>
        </div>
      </div>`;
  },

  _renderKiosks() {
    const host = document.getElementById('retic-kiosks');
    if (!host) return;
    const toolbar = `
      <div class="retic-toolbar">
        <button class="retic-btn primary" data-action="add-kiosk">+ Add Kiosk</button>
        ${this.kiosks.length ? (this.kiosks.some(k => !k.collapsed)
          ? '<button class="retic-btn" data-action="collapse-all" title="Fold every kiosk card to its header (a big project draws much faster)">▸ Collapse all</button>'
          : '<button class="retic-btn" data-action="collapse-all" title="Open every kiosk card">▾ Expand all</button>') : ''}
        <button class="retic-btn retic-mobile-only" data-action="toggle-summary" title="Show the minisub / network summary">▤ Summary</button>
        <button class="retic-btn" data-action="undo" title="${escHtml(UndoNames.title('Undo', this.undoLabel(), 'Ctrl+Z'))}">↶ Undo</button>
        <button class="retic-btn" data-action="redo" title="${escHtml(UndoNames.title('Redo', this.redoLabel(), 'Ctrl+Shift+Z'))}">Redo ↷</button>
        ${(() => { const n = this.emptyKiosks().length; return n ? `<button class="retic-btn" data-action="remove-empty" title="Remove the kiosks with no erven, no custom loads and no street lighting">Remove empty kiosks (${n})</button>` : ''; })()}
        <button class="retic-btn" data-action="diagram" title="Network overview: block diagram of the MV, the LV strings and kiosks with volt drop and fault current, the street-light circuits, and the fibre network">◱ Network overview</button>
        <button class="retic-btn" data-action="report" title="Export demand + cable schedule">Export Report</button>
      </div>` + (this.kiosks.length ? `
      <div class="retic-selectall">
        <button type="button" class="retic-btn" id="retic-selectall" data-action="sel-all" aria-pressed="false"></button>
        <span class="retic-hint" id="retic-selectall-note"></span>
      </div>` : '') + this._quickBuildBar();

    if (this.kiosks.length === 0) {
      host.innerHTML = toolbar + this._directBlocksHtml() + `<div class="retic-empty">No kiosks yet. Use ⚡ Quick Build to rough out the whole network in one click, or add a kiosk and its erven (stands) manually.</div>`;
      return;
    }

    const s = this.settings;
    const classOptsFor = (sel) => {
      const def = `<option value="" ${!sel ? 'selected' : ''}>Default (${escHtml(this._classLabel(s.loadClass))})</option>`;
      return def + STANDARD_LOAD_CLASSES.map(c =>
        `<option value="${c.id}" ${sel === c.id ? 'selected' : ''}>${escHtml(c.label)}</option>`).join('');
    };
    const fedFromOptsFor = (k) => {
      // Legacy/unknown parents resolve to the first minisub (matches backend)
      const known = this.minisubs.some(m => m.id === k.fedFrom)
        || this.kiosks.some(o => o.id === k.fedFrom && o.id !== k.id);
      const sel = known ? k.fedFrom : this.minisubs[0].id;
      const ms = this.minisubs.map(m =>
        `<option value="${m.id}" ${sel === m.id ? 'selected' : ''}>${escHtml(m.name)}</option>`).join('');
      const kk = this.kiosks.filter(o => o.id !== k.id).map(o =>
        `<option value="${o.id}" ${sel === o.id ? 'selected' : ''}>${escHtml(o.name)}</option>`).join('');
      return `<optgroup label="Minisubs">${ms}</optgroup>`
        + (kk ? `<optgroup label="Kiosks">${kk}</optgroup>` : '');
    };

    host.innerHTML = toolbar + this._directBlocksHtml() + this.kiosks.map(k => {
      const erfRows = k.erfs.map(e => this._erfRow(k, e)).join('');
      return `
      <div class="kiosk-card" data-kiosk="${escHtml(k.id)}">
        <div class="kiosk-head" data-action="toggle-kiosk" data-kiosk="${escHtml(k.id)}">
          <input type="checkbox" class="sel-box" data-action="sel-kiosk" data-kiosk="${escHtml(k.id)}" aria-label="Select this kiosk's erven and feeder for a bulk cable change" title="Select this kiosk's erven and LV feeder to change their cables together"${this._kioskAllSel(k) ? ' checked' : ''}>
          <span class="toggle">${k.collapsed ? '▸' : '▾'}</span>
          <input class="kiosk-name" data-action="kiosk-field" data-kiosk="${escHtml(k.id)}" data-field="name" value="${escHtml(k.name)}">
          <button type="button" class="kiosk-vd-badge" data-kiosk-vd="${escHtml(k.id)}" data-action="toggle-calc" data-calc="f:${escHtml(k.id)}"
            aria-expanded="${this._calcOpen.has('f:' + k.id)}" title="Cumulative feeder volt drop from the minisub — click for the leg-by-leg working">Feeder VD —</button>
          <button type="button" class="kiosk-demand-badge" data-kiosk="${escHtml(k.id)}" data-kiosk-demand="${escHtml(k.id)}" data-action="toggle-calc" data-calc="k:${escHtml(k.id)}"
            aria-expanded="${this._calcOpen.has('k:' + k.id)}" title="Show how this demand is calculated">— kVA</button>
          <button class="btn-icon-del" data-action="del-kiosk" data-kiosk="${escHtml(k.id)}" title="Delete kiosk">&times;</button>
        </div>
        <div class="calc-panel" data-calc-panel="f:${k.id}"${this._calcOpen.has('f:' + k.id) ? '' : ' hidden'}></div>
        <div class="calc-panel" data-calc-panel="k:${k.id}"${this._calcOpen.has('k:' + k.id) ? '' : ' hidden'}></div>
        ${k.collapsed ? '' : `
        <div class="kiosk-body">
          <div class="kiosk-meta">
            <div class="retic-field"><label>Fed From${this._fedRoute(k.id) ? ' ' + this._fedNote(this._fedRoute(k.id), 'retic:' + k.id) : ''}</label>
              <select data-action="kiosk-field" data-kiosk="${escHtml(k.id)}" data-field="fedFrom"${this._fedLockHtml(k.id, 'LV cable')}>${fedFromOptsFor(k)}</select></div>
            <div class="retic-field"><label>Load Class</label>
              <select data-action="kiosk-field" data-kiosk="${escHtml(k.id)}" data-field="loadClass">${classOptsFor(k.loadClass)}</select></div>
            <div class="retic-field"><label>ADMD Override (kVA${this._classIs3ph(this._kioskClass(k)) ? '/phase' : ''})</label>
              <input type="number" step="0.01" data-action="kiosk-field" data-kiosk="${escHtml(k.id)}" data-field="admdOverride" value="${numAttr(k.admdOverride || '')}" placeholder="${this._kioskAdmd(k, true)}"></div>
            <div class="retic-field"><label>Street Lighting (kVA)${k.streetLightFromCircuits ? ' ' + this._slMarkHtml(k) : ''}</label>
              ${k.streetLightFromCircuits
                ? `<input type="number" value="${numAttr(k.streetLightKVA || 0)}" readonly title="From this kiosk's circuits in the Street lighting workspace (fixed, undiversified). Edit the circuits there.">`
                : `<input type="number" step="0.1" data-action="kiosk-field" data-kiosk="${escHtml(k.id)}" data-field="streetLightKVA" value="${numAttr(k.streetLightKVA || '')}" placeholder="0" title="Fixed, undiversified street-lighting load">`}</div>
            ${this._customLoadField(k)}
            <div class="retic-field"><label>Feeder Cable <span class="sel-feeder" title="Include this kiosk's LV feeder cable in the bulk cable change"><input type="checkbox" data-action="sel-feeder" data-kiosk="${escHtml(k.id)}" aria-label="Include this kiosk's feeder in the bulk cable change"${this._selFeeders.has(k.id) ? ' checked' : ''}> change</span></label>
              <select data-action="kiosk-field" data-kiosk="${escHtml(k.id)}" data-field="feederCable" data-cable-select>${this._cableOptions(k.feederCable)}</select></div>
            <div class="retic-field"><label>Feeder Length (m) ${this._planTag('len:feeder:' + k.id)}</label>
              <input type="number" step="1" data-action="kiosk-field" data-kiosk="${escHtml(k.id)}" data-field="feederLength" value="${numAttr(k.feederLength || '')}"></div>
            ${this._stringHead(k) === k
              ? `<div class="retic-field"><label title="The breaker at the head of this string of kiosks: every kiosk fed on from this one is protected by it. Used for the earth-fault loop and ECC checks. Also settable in the side bar's Strings list.">String Breaker</label>
              <select data-action="kiosk-field" data-kiosk="${escHtml(k.id)}" data-field="protection" data-cable-select data-ss-placeholder="Type to search devices — e.g. mccb 250, gg 100">${this._protectionOptions(k.protection, '— select breaker —')}</select></div>`
              : `<div class="retic-field"><label>String Breaker</label><div class="earth-pen" title="Set once on the head of the string (${escHtml(this._stringHead(k).name || 'kiosk')}); every kiosk fed on from it shares that breaker.">${escHtml(this._stringBreakerName(k))} <span style="color:var(--text-muted)">— string of ${escHtml(this._stringHead(k).name || 'kiosk')}</span></div></div>`}
            <div class="retic-field"><label title="The protection on this kiosk's outgoing ways (MCB / MCCB / fuse). It is the default for every erf's service cable in the earth-fault check; an erf can pick its own in its Protection column. Blank: the service cables are checked against the string breaker.">Outgoing protection (default)</label>
              <select data-action="kiosk-field" data-kiosk="${escHtml(k.id)}" data-field="outgoingProtection" data-cable-select data-ss-placeholder="Outgoing way — e.g. mcb 40 c, mccb 100">${this._protectionOptions(k.outgoingProtection, this._incomerDevice(k) ? '— incomer —' : '— string breaker —')}</select></div>
            <div class="retic-field"><label title="The breaker between this kiosk's line-side busbar (where the string's incoming and onward cables land) and its erf bar. Auto = the smallest MCCB at or above ${this._incomerFactor()} × the kiosk's own design current. A way with no protection of its own is checked against it; the string breaker still protects the feeders.">Incomer</label>
              <select data-action="kiosk-field" data-kiosk="${escHtml(k.id)}" data-field="incomer" data-cable-select data-ss-placeholder="None — pick Auto, or e.g. mccb 160">${this._incomerOptions(k)}</select>
              <div class="incomer-cell" data-incomer-kiosk="${escHtml(k.id)}"></div></div>
            ${this._earthingOf(k) === 'TN-S'
              ? `<div class="retic-field"><label title="Earth conductor of the feeder cable (Cu or Al), for the earth-fault loop and ECC size checks">Feeder Earth Cable</label>
              <select data-action="kiosk-field" data-kiosk="${escHtml(k.id)}" data-field="feederEarth" data-cable-select data-ss-placeholder="Earth cable — type to search, e.g. 25 cu, 35 al">${this._earthCableOptions(k.feederEarth)}</select></div>`
              : `<div class="retic-field"><label>Feeder Earth</label><div class="earth-pen" title="${this._earthingOf(k)}: the combined PEN conductor (the cable's neutral) is the earth return on the feeders — no separate earth conductor to size.">PEN (${this._earthingOf(k)})</div></div>`}
            <div class="retic-field"><label>Earth fault / ECC (feeder)</label>
              <div class="earth-cell" data-earth-kiosk="${k.id}">—</div></div>
          </div>
          <table class="erf-table">
            <thead><tr><th class="sel-col"></th><th>Erf #</th><th>Length (m)</th><th>Phase</th><th>Service Cable</th><th title="Earth conductor of the service cable (Cu or Al)">Earth Cable</th><th title="The breaker or fuse that protects this erf's service cable in the kiosk. Blank uses the kiosk's default outgoing protection; with that blank too, the string breaker is used.">Protection</th><th title="Fixed, undiversified load replacing the ADMD for that erf: enter amps or kVA">Override (A / kVA)</th><th>Service VD</th><th title="Earth-fault loop disconnection and ECC size at the end of the service">Earth fault</th><th></th></tr></thead>
            <tbody>${erfRows}</tbody>
          </table>
          ${this._loadsTableHtml(k)}
          ${this._kioskSldHtml(k)}
          <div class="retic-toolbar" style="margin-top:8px">
            <button class="retic-btn" data-action="add-erf" data-kiosk="${escHtml(k.id)}">+ Erf</button>
            <button class="retic-btn" data-action="add-erf-n" data-kiosk="${escHtml(k.id)}" title="Batch size follows the Quick Build 'Erven / Kiosk' setting">+ ${Math.max(1, Math.round(Number(s.quickErven) || 5))} Erven</button>
            <button class="retic-btn" data-action="add-load" data-owner="${escHtml(k.id)}" title="Add a motor or other non-domestic load fed from this kiosk">+ Custom load</button>
          </div>
        </div>`}
      </div>`;
    }).join('') + this._bulkBar();

    this._updateBulkBar();
    // The re-render replaced the cells: fill them again, each pass once.
    this.updateIncomers();
    this._paintBadges();
    this.updateVD();      // VD is client-side, no refetch
    this._paintEarth();   // …and the last earth-fault check, until the next one lands
    this._attachErfGrids();
  },

  // ─── Bulk cable change ───
  // Tick erven (Shift-click for a range) and/or kiosk feeders, pick the new
  // service / earth / LV feeder cables, Apply — one undo step. A picker left on
  // "unchanged" touches nothing.
  _kioskAllSel(k) {
    return k.erfs.length > 0 && k.erfs.every(e => this._selErfs.has(e.id)) && this._selFeeders.has(k.id);
  },

  _bulkBar() {
    const b = this._bulk;
    const keep = '<option value="" data-ss-always>— leave unchanged —</option>';
    const opts = (html, v) => keep + html.replace('<option value="">— select —</option>', '').replace('<option value="">— assumed (Table 54.7) —</option>', '')
      .replace(`value="${escHtml(v)}"`, `value="${escHtml(v)}" selected`);
    return `
      <div class="bulk-bar" id="retic-bulkbar" role="region" aria-label="Change cables for the selected erven" hidden>
        <div class="bulk-sel"><div class="bulk-title" data-bulk="title"></div>
          <button type="button" class="bulk-link" data-action="bulk-clear">Clear selection</button></div>
        <div class="retic-field"><label data-bulk="svcLabel">Service cable</label>
          <select data-action="bulk-field" data-field="cableType" data-cable-select data-ss-placeholder="Service cable — type to search">${opts(this._cableOptions(b.cableType), b.cableType)}</select></div>
        <div class="retic-field"><label data-bulk="earthLabel">Earth cable</label>
          <select data-action="bulk-field" data-field="earthCable" data-cable-select data-ss-placeholder="Earth cable — e.g. 16 cu, 25 al">${opts(this._earthCableOptions(b.earthCable), b.earthCable)}</select></div>
        <div class="retic-field"><label data-bulk="feederLabel">LV feeder cable</label>
          <select data-action="bulk-field" data-field="feederCable" data-cable-select data-ss-placeholder="Feeder cable — type to search">${opts(this._cableOptions(b.feederCable), b.feederCable)}</select></div>
        <div class="retic-field"><label data-bulk="phaseLabel">Phase</label>
          <select data-action="bulk-field" data-field="phase" aria-label="Phase for the selected erven">${['', ...this.PHASES.map(p => p.id), this.ROTATE].map(v =>
            `<option value="${v}"${b.phase === v ? ' selected' : ''}>${v === '' ? '— leave unchanged —' : v === this.ROTATE ? 'Rotate R-W-B' : v}</option>`).join('')}</select></div>
        <div class="retic-field"><label data-bulk="erfProtLabel">Erf protection</label>
          <select data-action="bulk-field" data-field="erfProtection" aria-label="Protection for the selected erven">${['', '__default__'].map(v => `<option value="${v}"${b.erfProtection === v ? ' selected' : ''}>${v === '' ? '— leave unchanged —' : 'Use the kiosk default'}</option>`).join('')}${this._protectionOptions(b.erfProtection, '').replace('<option value=""></option>', '')}</select></div>
        <div class="retic-field"><label data-bulk="kioskProtLabel">Kiosk default protection</label>
          <select data-action="bulk-field" data-field="kioskProtection" aria-label="Default outgoing protection for the selected kiosks">${['', '__default__'].map(v => `<option value="${v}"${b.kioskProtection === v ? ' selected' : ''}>${v === '' ? '— leave unchanged —' : 'Clear (use the string breaker)'}</option>`).join('')}${this._protectionOptions(b.kioskProtection, '').replace('<option value=""></option>', '')}</select></div>
        <div class="retic-field"><label>Kiosk incomer</label>
          <select data-action="bulk-field" data-field="kioskIncomer" aria-label="Incomer for the selected kiosks">${[['', '— leave unchanged —'], ['auto', 'Auto'], ['__none__', 'None']].map(([v, l]) => `<option value="${v}"${b.kioskIncomer === v ? ' selected' : ''}>${l}</option>`).join('')}${this._protectionOptions(b.kioskIncomer, '').replace('<option value=""></option>', '')}</select></div>
        <div class="retic-field"><label data-bulk="renameLabel">Rename</label>
          <div class="bulk-rename">
            <select data-action="bulk-field" data-field="renameTarget" aria-label="What to rename">
              <option value="erf"${b.renameTarget === 'erf' ? ' selected' : ''}>Erven</option>
              <option value="kiosk"${b.renameTarget === 'kiosk' ? ' selected' : ''}>Kiosks</option></select>
            <input type="text" data-action="bulk-field" data-field="renamePrefix" value="${escHtml(b.renamePrefix)}" placeholder="Prefix: K1 or K" aria-label="Erf name prefix" size="9">
            <input type="number" min="1" step="1" data-action="bulk-field" data-field="renameStart" value="${numAttr(b.renameStart)}" aria-label="Start numbering at" title="Start at">
            <select data-action="bulk-field" data-field="renameStyle" aria-label="Numbering style">
              <option value="nest"${b.renameStyle === 'nest' ? ' selected' : ''}>Prefix.1, .2 (K1.1, K1.2)</option>
              <option value="seq"${b.renameStyle === 'seq' ? ' selected' : ''}>Prefix + 1, 2 (K1, K2, K3)</option></select>
          </div></div>
        <button type="button" class="retic-btn primary" data-action="bulk-apply" data-bulk="apply">Apply</button>
        <div class="bulk-warn" data-bulk="warn"></div>
        <div class="bulk-note" data-bulk="preview"></div>
      </div>`;
  },

  // Erven the picked service cable cannot serve (3-phase on a 2-core cable) are
  // skipped, mirroring _erfCableMismatch's hard case.
  _bulkTargets() {
    const out = { erfs: [], feeders: [], skipped: 0, noEarth: 0 };
    const c = this._bulk.cableType ? CableLib.byName(this._bulk.cableType) : null;
    const cores = c ? Number(CableLib.normalize(c).cores) : 0;
    this.kiosks.forEach(k => {
      if (this._selFeeders.has(k.id)) out.feeders.push(k);
      k.erfs.forEach(e => {
        if (!this._selErfs.has(e.id)) return;
        out.erfs.push({ k, e, skipSvc: !!(c && cores === 2 && this._erfIs3ph(k, e)), pen: this._earthingOf(k) === 'TN-C' });
      });
    });
    return out;
  },

  // Quick rename: prefix + running number over the ticked erven in table order.
  _bulkName(i) {
    const b = this._bulk, n = b.renameStart + i;
    return b.renameStyle === 'seq' ? `${b.renamePrefix}${n}` : `${b.renamePrefix}.${n}`;
  },
  // Phase the bulk change would give the i-th ticked erf (null = no change).
  // A 3 Phase erf cannot sit on a 2-core service cable (the picked one, else its own).
  _bulkPhase(x, i) {
    const ph = this._bulk.phase;
    if (!ph) return null;
    const cyc = this.PHASES.slice(0, 3);
    const to = ph === this.ROTATE ? cyc[i % 3].id : ph;
    if (to === x.e.phase) return null;
    if (to === '3 Phase') {
      const cn = this._bulk.cableType && !x.skipSvc ? this._bulk.cableType : x.e.cableType;
      const c = cn ? CableLib.byName(cn) : null;
      if (c && Number(CableLib.normalize(c).cores) === 2) return 'skip';
    }
    return to;
  },

  _updateBulkBar() {
    const bar = document.getElementById('retic-bulkbar');
    if (!bar) return;
    // Drop ticks for erven / kiosks that no longer exist.
    const ids = new Set(), kids = new Set();
    this.kiosks.forEach(k => { kids.add(k.id); k.erfs.forEach(e => ids.add(e.id)); });
    this._selErfs.forEach(i => { if (!ids.has(i)) this._selErfs.delete(i); });
    this._selFeeders.forEach(i => { if (!kids.has(i)) this._selFeeders.delete(i); });
    const t = this._bulkTargets();
    const nE = t.erfs.length, nF = t.feeders.length;
    bar.hidden = nE + nF === 0;
    const set = (key, txt) => { const el = bar.querySelector(`[data-bulk="${key}"]`); if (el) el.textContent = txt; };
    set('title', `${nE} ${nE === 1 ? 'erf' : 'erven'} · ${nF} kiosk feeder${nF === 1 ? '' : 's'}`);
    set('svcLabel', `Service cable (${nE} ${nE === 1 ? 'erf' : 'erven'})`);
    set('earthLabel', `Earth cable (${nE} ${nE === 1 ? 'erf' : 'erven'}${nF ? ' + feeders' : ''})`);
    set('feederLabel', `LV feeder cable (${nF} kiosk${nF === 1 ? '' : 's'})`);
    set('phaseLabel', `Phase (${nE} ${nE === 1 ? 'erf' : 'erven'})`);
    const b = this._bulk;
    const nR = b.renameTarget === 'kiosk' ? nF : nE;
    const rWord = b.renameTarget === 'kiosk' ? (nR === 1 ? 'kiosk' : 'kiosks') : (nR === 1 ? 'erf' : 'erven');
    set('renameLabel', `Rename (${nR} ${rWord})`);
    const phaseSkipped = t.erfs.filter((x, i) => this._bulkPhase(x, i) === 'skip').length;
    const renaming = !!b.renamePrefix.trim() && nR > 0;
    set('preview', renaming ? `Renames ${nR} ${rWord}: ${this._bulkName(0)}${nR > 1 ? ', ' + this._bulkName(1) : ''}${nR > 2 ? ' … ' + this._bulkName(nR - 1) : ''}` : '');
    const skipped = b.cableType ? t.erfs.filter(x => x.skipSvc).length : 0;
    const pen = b.earthCable ? t.erfs.filter(x => x.pen).length : 0;
    const warn = [];
    if (skipped) warn.push(`${skipped} selected ${skipped === 1 ? 'erf is' : 'erven are'} 3 Phase and need a 4-core service cable — ${skipped === 1 ? 'it keeps' : 'they keep'} the current one.`);
    if (phaseSkipped) warn.push(`${phaseSkipped} selected ${phaseSkipped === 1 ? 'erf has' : 'erven have'} a 2-core service cable — ${phaseSkipped === 1 ? 'it keeps' : 'they keep'} the current phase (pick a 4-core cable too).`);
    if (pen) warn.push(`${pen} on a TN-C minisub use the PEN conductor — no earth cable to set.`);
    set('warn', warn.join(' '));
    const apply = bar.querySelector('[data-bulk="apply"]');
    const any = b.cableType || b.earthCable || (b.feederCable && nF) || (b.phase && nE) || (b.erfProtection && nE) || (b.kioskProtection && nF) || (b.kioskIncomer && nF) || renaming;
    apply.disabled = !any;
    apply.textContent = any ? 'Apply' : 'Pick a change to apply';
    // Row / kiosk tick state follows the model.
    document.querySelectorAll('#retic-kiosks tr[data-erf]').forEach(tr => {
      const on = this._selErfs.has(tr.dataset.erf);
      tr.classList.toggle('erf-selected', on);
      const cb = tr.querySelector('[data-action="sel-erf"]'); if (cb) cb.checked = on;
    });
    this.kiosks.forEach(k => {
      const card = document.querySelector(`.kiosk-card[data-kiosk="${escHtml(k.id)}"]`);
      if (!card) return;
      const all = card.querySelector('[data-action="sel-kiosk"]');
      if (all) {
        const n = k.erfs.filter(e => this._selErfs.has(e.id)).length + (this._selFeeders.has(k.id) ? 1 : 0);
        all.checked = this._kioskAllSel(k);
        all.indeterminate = n > 0 && !all.checked;
      }
      const f = card.querySelector('[data-action="sel-feeder"]'); if (f) f.checked = this._selFeeders.has(k.id);
    });
    this._syncSelectAll();
  },

  _tickErf(cb, shift) {
    const k = this.kioskById(cb.dataset.kiosk);
    if (!k) return;
    const idx = k.erfs.findIndex(e => e.id === cb.dataset.erf);
    const last = this._lastTick;
    if (shift && last && last.kiosk === k.id) {
      const [a, b] = [Math.min(idx, last.idx), Math.max(idx, last.idx)];
      k.erfs.slice(a, b + 1).forEach(e => { if (cb.checked) this._selErfs.add(e.id); else this._selErfs.delete(e.id); });
    } else if (cb.checked) this._selErfs.add(cb.dataset.erf);
    else this._selErfs.delete(cb.dataset.erf);
    this._lastTick = { kiosk: k.id, idx };
    this._updateBulkBar();
  },
  _tickKiosk(kid, on) {
    const k = this.kioskById(kid);
    if (!k) return;
    k.erfs.forEach(e => { if (on) this._selErfs.add(e.id); else this._selErfs.delete(e.id); });
    if (on) this._selFeeders.add(kid); else this._selFeeders.delete(kid);
    this._updateBulkBar();
  },
  _tickFeeder(kid, on) {
    if (on) this._selFeeders.add(kid); else this._selFeeders.delete(kid);
    this._updateBulkBar();
  },
  // "Select all kiosks": every kiosk's erven + LV feeder, as if each kiosk's own
  // box were ticked; pressed again (all already selected) it clears.
  _allKiosksSel() {
    return this.kiosks.length > 0 && this.kiosks.every(k => this._kioskAllSel(k));
  },
  _toggleSelectAll() {
    if (this._allKiosksSel()) { this._clearSel(); return; }
    this.kiosks.forEach(k => {
      k.erfs.forEach(e => this._selErfs.add(e.id));
      this._selFeeders.add(k.id);
    });
    this._lastTick = null;
    this._updateBulkBar();
  },
  _syncSelectAll() {
    const btn = document.getElementById('retic-selectall');
    if (!btn) return;
    const n = this.kiosks.length;
    const all = this._allKiosksSel();
    const some = this.kiosks.filter(k => this._kioskAllSel(k)).length;
    btn.textContent = all ? `☑ All ${n} kiosk${n === 1 ? '' : 's'} selected` : '☐ Select all kiosks';
    btn.classList.toggle('primary', all);
    btn.setAttribute('aria-pressed', String(all));
    btn.title = all ? 'Clear the selection' : 'Tick every kiosk\'s erven and LV feeder to change their cables together';
    const note = document.getElementById('retic-selectall-note');
    if (note) note.textContent = all ? 'Click again to clear' : `${some} of ${n} kiosk${n === 1 ? '' : 's'} selected`;
  },

  _clearSel() {
    this._selErfs.clear(); this._selFeeders.clear(); this._lastTick = null;
    this._updateBulkBar();
  },

  applyBulk() {
    const b = this._bulk, t = this._bulkTargets();
    let svc = 0, earth = 0, feed = 0, skipped = 0, ph = 0, phSkipped = 0, ren = 0, prot = 0;
    const renaming = !!b.renamePrefix.trim();
    t.erfs.forEach((x, i) => {
      const { e, skipSvc, pen } = x;
      const to = this._bulkPhase(x, i);
      if (to === 'skip') phSkipped++;
      else if (to) { e.phase = to; this._syncErfOverride(e); ph++; }
      if (renaming && b.renameTarget !== 'kiosk') { e.erfNumber = this._bulkName(i); ren++; }
      if (b.cableType) { if (skipSvc) skipped++; else { e.cableType = b.cableType; svc++; } }
      if (b.earthCable && !pen) { e.earthCable = b.earthCable; earth++; }
      if (b.erfProtection) { e.protection = b.erfProtection === '__default__' ? '' : b.erfProtection; prot++; }
    });
    t.feeders.forEach((k, i) => {
      if (renaming && b.renameTarget === 'kiosk') { k.name = this._bulkName(i); ren++; }
      if (b.feederCable) { k.feederCable = b.feederCable; feed++; }
      if (b.earthCable && this._earthingOf(k) === 'TN-S') { k.feederEarth = b.earthCable; earth++; }
      if (b.kioskProtection) { k.outgoingProtection = b.kioskProtection === '__default__' ? '' : b.kioskProtection; prot++; }
      if (b.kioskIncomer) { k.incomer = b.kioskIncomer === '__none__' ? '' : b.kioskIncomer; prot++; }
    });
    if (!svc && !earth && !feed && !ph && !ren && !prot) { if (typeof UI !== 'undefined') UI.toast('Nothing to change for this selection', 'warning'); return; }
    this._bulk = { cableType: '', earthCable: '', feederCable: '', phase: '', erfProtection: '', kioskProtection: '', kioskIncomer: '', renamePrefix: '', renameStart: 1, renameStyle: b.renameStyle, renameTarget: b.renameTarget };
    if ((svc || feed) && typeof PlanSync !== 'undefined') PlanSync.pullCablesFromDemand();   // drawn routes follow
    this._afterMutate();
    const bits = [svc && `${svc} service cable${svc === 1 ? '' : 's'}`, feed && `${feed} feeder`, earth && `${earth} earth`, ph && `${ph} phase`, prot && `${prot} protection`, ren && `${ren} renamed`].filter(Boolean).join(', ');
    const skips = skipped + phSkipped;
    if (typeof UI !== 'undefined') UI.toast(`Changed: ${bits}${skips ? `; ${skips} skipped (3 Phase needs 4-core)` : ''}. Undo reverts it.`, skips ? 'warning' : 'success');
  },

  // Each kiosk's erf table is an Excel-style grid (grid.js). Enter on the last
  // erf adds one and lands in the same column of the new row. Its pickers
  // (cables, earth, protection, phase) share ONE type-to-search popup per table
  // (SearchSelect.delegate) — a box per picker was thousands on a big project.
  _attachErfGrids() {
    document.querySelectorAll('#retic-workspace .kiosk-card .erf-table tbody').forEach(tb => {
      if (typeof SearchSelect !== 'undefined') SearchSelect.delegate(tb);
      if (typeof GridTable === 'undefined') return;
      GridTable.attach(tb, {
        cells: '[data-action="erf-field"]',
        onAddRow: (cell) => {
          const kid = cell.dataset.kiosk, field = cell.dataset.field;
          this.addErf(kid, 1);
          const k = this.kioskById(kid);
          const last = k && k.erfs[k.erfs.length - 1];
          const el = last && document.querySelector(`[data-action="erf-field"][data-erf="${last.id}"][data-field="${field}"]`);
          if (el) { el.focus(); if (el.select) el.select(); }
        },
      });
    });
  },

  _erfRow(k, e) {
    const phaseOpts = this.PHASES.map(p =>
      `<option value="${p.id}" ${e.phase === p.id ? 'selected' : ''}>${p.id}</option>`).join('');
    // data-cell / data-label drive the mobile card layout (grid areas + the
    // ::before field captions that replace the hidden <thead>).
    return `
      <tr data-erf="${escHtml(e.id)}"${this._selErfs.has(e.id) ? ' class="erf-selected"' : ''}>
        <td data-cell="sel" class="sel-col"><input type="checkbox" class="sel-box" data-action="sel-erf" data-kiosk="${escHtml(k.id)}" data-erf="${escHtml(e.id)}" aria-label="Select this erf for a bulk cable change"${this._selErfs.has(e.id) ? ' checked' : ''}></td>
        <td data-cell="erf" data-label="Erf #"><input type="text" data-action="erf-field" data-kiosk="${escHtml(k.id)}" data-erf="${escHtml(e.id)}" data-field="erfNumber" value="${escHtml(e.erfNumber || '')}"></td>
        <td data-cell="len" data-label="Length (m)"><span class="retic-len-cell"><input type="number" step="1" data-action="erf-field" data-kiosk="${escHtml(k.id)}" data-erf="${escHtml(e.id)}" data-field="length" value="${numAttr(e.length || '')}">${this._planTag('len:service:' + e.id, true)}</span></td>
        <td data-cell="phase" data-label="Phase"${this._erfPhaseMismatch(k, e) ? ` class="erf-phase-warn" title="${escHtml(this._mixedPhaseText(this._kioskClass(k)))}"` : ''}><select data-action="erf-field" data-kiosk="${escHtml(k.id)}" data-erf="${escHtml(e.id)}" data-field="phase">${phaseOpts}</select></td>
        <td data-cell="cable" data-label="Service Cable"${this._erfCableMismatch(k, e) ? ` class="erf-phase-warn" title="${escHtml(this._erfCableMismatch(k, e))}"` : ''}><select data-action="erf-field" data-kiosk="${escHtml(k.id)}" data-erf="${escHtml(e.id)}" data-field="cableType" data-ss-lazy>${this._lazyOption(e.cableType ? CableLib.resolveName(e.cableType) : '', '— select —')}</select></td>
        <td data-cell="earth" data-label="Earth Cable">${this._earthingOf(k) === 'TN-C'
          ? '<div class="earth-pen" title="TN-C: the combined PEN conductor is the earth return — no separate earth conductor to size.">PEN (TN-C)</div>'
          : `<select data-action="erf-field" data-kiosk="${escHtml(k.id)}" data-erf="${escHtml(e.id)}" data-field="earthCable" data-ss-lazy>${this._lazyOption(e.earthCable ? CableLib.resolveName(e.earthCable) : '', '— assumed (Table 54.7) —')}</select>`}</td>
        <td data-cell="prot" data-label="Protection"><select data-action="erf-field" data-kiosk="${escHtml(k.id)}" data-erf="${escHtml(e.id)}" data-field="protection" data-ss-lazy aria-label="Protection of this erf's outgoing way"${e.protection ? '' : ' class="prot-default"'}>${this._lazyOption(e.protection || '', e.protection ? ((this._protectionDevice({ protection: e.protection }) || {}).name || e.protection) : this._defaultProtectionLabel(k))}</select></td>
        <td data-cell="amps" data-label="Override (A / kVA)">${this._erfOverrideCell(k, e)}</td>
        <td class="vd-cell" data-cell="vd" data-label="Service VD" data-erf-vd="${e.id}">—</td>
        <td class="earth-cell" data-cell="ef" data-label="Earth fault" data-earth-erf="${e.id}">—</td>
        <td data-cell="del"><button class="btn-icon-del" data-action="del-erf" data-kiosk="${escHtml(k.id)}" data-erf="${escHtml(e.id)}" title="Delete erf">&times;</button></td>
      </tr>
      <tr class="calc-row" data-calc-panel="e:${e.id}"${this._calcOpen.has('e:' + e.id) ? '' : ' hidden'}><td colspan="11"><div class="calc-panel" data-calc-body="e:${e.id}"></div></td></tr>`;
  },

  // An erf row's cable / earth / protection pickers are drawn with only their
  // chosen option (data-ss-lazy) — the full lists for every erf were most of the
  // page. SearchSelect.fill asks for the list as one is used (_fillLazy).
  _lazyOption(value, label) {
    return `<option value="${escHtml(value)}" selected>${escHtml(label || value)}</option>`;
  },
  _fillLazy(sel) {
    const k = sel.dataset.kiosk ? this.kioskById(sel.dataset.kiosk) : null;
    const e = k && sel.dataset.erf ? k.erfs.find(x => x.id === sel.dataset.erf) : null;
    if (!e) return;
    const f = sel.dataset.field;
    const html = f === 'cableType' ? this._cableOptions(e.cableType)
      : f === 'earthCable' ? this._earthCableOptions(e.earthCable)
      : f === 'protection' ? this._protectionOptions(e.protection || '', this._defaultProtectionLabel(k)) : null;
    if (html == null) return;
    const v = sel.value;
    sel.innerHTML = html;
    sel.value = v;
  },

  // Fixed-load override cell: type amps OR kVA; the other is derived through
  // the erf's own voltage and shown muted.
  _erfOverrideCell(k, e) {
    const o = this._erfOverride(e);
    const aVal = o ? (o.unit === 'A' ? String(o.amps) : o.amps.toFixed(1)) : '';
    const kVal = o ? (o.unit === 'kVA' ? String(o.kva) : o.kva.toFixed(2)) : '';
    const tip = 'Fixed, undiversified load that replaces the ADMD for this erf. Enter amps or kVA; the other is calculated at the erf\'s own voltage (230 V, or √3·400 V for 3 Phase).';
    return `<div class="erf-ov" title="${escHtml(tip)}">
      <input type="number" step="any" min="0" aria-label="Override current (A)" data-action="erf-field" data-kiosk="${escHtml(k.id)}" data-erf="${escHtml(e.id)}" data-field="ampsOverride" value="${aVal}" placeholder="A"${o && o.unit !== 'A' ? ' class="derived"' : ''}><span class="erf-ov-u">A</span>
      <input type="number" step="any" min="0" aria-label="Override load (kVA)" data-action="erf-field" data-kiosk="${escHtml(k.id)}" data-erf="${escHtml(e.id)}" data-field="kvaOverride" value="${kVal}" placeholder="kVA"${o && o.unit !== 'kVA' ? ' class="derived"' : ''}><span class="erf-ov-u">kVA</span>
    </div>`;
  },

  _classLabel(id) {
    const c = STANDARD_LOAD_CLASSES.find(x => x.id === id);
    return c ? c.label : id;
  },

  // ─── Demand computation (backend) ───
  recompute() {
    if (!this._active) return;
    clearTimeout(this._computeTimer);
    this._computeTimer = setTimeout(() => this._doCompute(), 250);
  },

  // ─── ADMD in the background (Keep workspaces in sync) ───
  // A signature of everything the ADMD calculation reads; a result is current
  // when it was computed on the signature Demand has now. View state
  // (collapsed cards) and the single-line flag are left out.
  _inputSig() {
    const R = this.state;
    if (!R) return '';
    const cl = (typeof PlanLoads !== 'undefined') ? PlanLoads.demandByRow() : {};
    const mvc = (typeof PlanMvErf !== 'undefined') ? PlanMvErf.demandByRow() : {};   // the share of an MV erf's NMD each minisub carries
    const blk = (typeof PlanMvErf !== 'undefined') ? PlanMvErf.bulkList().map(b => [b.erf.id, b.row, b.nmd, b.cable, b.earth, b.protection, b.len && Math.round(b.len.m * 10)]) : [];   // bulk LV erven: their NMD and cable
    return AppState._hashText(JSON.stringify([R.settings, R.minisubs, R.kiosks, cl, mvc, blk, (typeof PlanLoads !== 'undefined') ? PlanLoads.motorsForDemand() : null],
      (k, v) => (k === 'collapsed' || k === 'sldOff' ? undefined : v)));
  },
  _resSig: null,
  _bgTimer: null,
  _bgSig: null,
  // Run ADMD a moment after Demand's inputs change, whichever tab is open.
  computeInBackground() {
    const sig = this._inputSig();
    if (sig === this._resSig || sig === this._bgSig) return;
    this._bgSig = sig;
    clearTimeout(this._bgTimer);
    this._bgTimer = setTimeout(() => { this._bgTimer = null; this._doCompute(); }, 600);
  },
  resultIsCurrent() { return !!AppState.reticResults && this._resSig === this._inputSig(); },

  // The /analysis/admd settings block — also used by the plan's Auto layout to size a proposed network.
  _admdPayload() {
    const s = this.settings;
    return {
      estimationMethod: s.estimationMethod,
      correctionMethod: s.correctionMethod,
      loadClass: s.loadClass,
      admd: s.admd,
      riskZ: s.riskZ,
      trfrConfidence: s.trfrConfidence === '' ? null : (s.trfrConfidence != null ? Number(s.trfrConfidence) : null),
      networkDiversity: s.networkDiversity,
      loadClassLib: STANDARD_LOAD_CLASSES,
    };
  },

  async _doCompute() {
    const s = this.settings;
    const sig = this._inputSig();
    const payload = this._admdPayload();
    try {
      // Custom loads from the site plan ride along as a fixed kVA per row.
      const cl = (typeof PlanLoads !== 'undefined') ? PlanLoads.demandByRow() : {};
      const withCl = (rows) => rows.map(r => cl[r.id] ? { ...r, customLoadKVA: cl[r.id].kva } : r);
      // An erf supplied at MV (PlanMvErf): its NMD shared between its minisubs, a fixed load on each.
      const mvc = (typeof PlanMvErf !== 'undefined') ? PlanMvErf.demandByRow() : {};
      const withMv = (rows) => rows.map(r => mvc[r.id] ? { ...r, mvCustomerKVA: mvc[r.id].kva } : r);
      // A bulk LV erf: its NMD, fixed on the minisub it is fed from.
      const blk = (typeof PlanMvErf !== 'undefined') ? PlanMvErf.bulkByRow() : {};
      const withBulk = (rows) => rows.map(r => blk[r.id] ? { ...r, bulkLvKVA: blk[r.id].kva } : r);
      const res = await API.runAdmd(payload, withCl(this.kiosks), withBulk(withMv(withCl(this.minisubs))));
      const prevEarth = AppState.reticResults && AppState.reticResults.earth;
      const prevMotor = AppState.reticResults && AppState.reticResults.motorStart;
      AppState.reticResults = res;
      if (prevEarth) res.earth = prevEarth;     // keep showing the last earth check until the new one lands
      if (prevMotor) res.motorStart = prevMotor;
      this._resSig = sig;
      if (this._bgSig === sig) this._bgSig = null;
      // A fresh demand wakes the sync pass (minisub loads on the single line).
      if (typeof Sync !== 'undefined' && Sync.kick) Sync.kick();
      if (!this._active) return;               // in the background: no Demand screen to update
      this.updateBadges();
      this.updateVD();
      this._summarySoon();
      this._doEarth();
      this._doMotorStart();
      // Linked site-plan elements show Demand figures in their properties.
      if (typeof PlanMarkup !== 'undefined' && PlanMarkup.refreshProps) PlanMarkup.refreshProps();
      // Keep the topology diagram live while it's open (edits recompute here).
      if (typeof ReticDiagram !== 'undefined' && ReticDiagram.isOpen()) ReticDiagram.render();
    } catch (err) {
      console.error('ADMD compute failed:', err);
    }
  },

  updateBadges() {
    this.updateIncomers();
    this._paintBadges();
  },

  // Write a cell only when its HTML changed: rewriting ~2000 unchanged cells
  // after each calculation made the browser restyle the whole page.
  _setHtml(el, html) {
    if (el._html === html && el.innerHTML !== '') return;
    el.innerHTML = html;
    el._html = html;
  },

  // ─── Cheap lookups for the update passes ───
  // { attribute value → element } for every element in the Demand workspace
  // carrying `attr`: one DOM query per pass, not one per erf (each of those
  // scanned the whole page).
  _cells(attr) {
    const m = new Map();
    const host = document.getElementById('retic-workspace');
    if (host) host.querySelectorAll(`[${attr}]`).forEach(el => m.set(el.getAttribute(attr), el));
    return m;
  },
  // Result rows by kiosk id, and earth-check items by erf id — built once per result.
  _byIdCache: new WeakMap(),
  _resById(res = AppState.reticResults) {
    if (!res || !res.kiosks) return {};
    let m = this._byIdCache.get(res);
    if (!m) { m = {}; for (const kr of res.kiosks) m[kr.kioskId] = kr; this._byIdCache.set(res, m); }
    return m;
  },
  _earthByErf(earth) {
    if (!earth || !earth.kiosks) return new Map();
    let m = this._byIdCache.get(earth);
    if (!m) { m = new Map(); for (const k of earth.kiosks) for (const e of k.erfs) m.set(e.erfId, e); this._byIdCache.set(earth, m); }
    return m;
  },

  // Fill one calculation panel — 'k:<kiosk>' demand, 'f:<kiosk>' feeder VD,
  // 'e:<erf>' service VD + earth fault. Only OPEN panels are kept filled by the
  // update passes; a panel is filled as it opens.
  _fillCalc(key) {
    const id = key.slice(2);
    if (key.startsWith('e:')) {
      const body = document.querySelector(`.calc-panel[data-calc-body="${key}"]`);
      if (!body) return;
      let k = null, e = null;
      for (const kk of this.kiosks) { e = kk.erfs.find(x => x.id === id); if (e) { k = kk; break; } }
      if (!e) return;
      const design = this._erfDesignCalc(k, e);
      const vc = this._vdCalc(e.cableType, design.amps, e.length, this._erfIs3ph(k, e));
      body.innerHTML = this._erfCalcHtml(k, e, design, vc, this.settings.maxRunVD) + this._erfEarthHtml(e.id);
      return;
    }
    const panel = document.querySelector(`.calc-panel[data-calc-panel="${key}"]`);
    if (!panel) return;
    const byId = this._resById();
    const kr = byId[id];
    if (key.startsWith('k:')) panel.innerHTML = kr ? this._kioskCalcHtml(kr) : '';
    else panel.innerHTML = kr && this._cumulativeFeederVD(id, byId) != null ? this._feederCalcHtml(id, byId) : '';
  },
  _fillOpenCalcs(prefix) {
    for (const key of this._calcOpen) if (key.startsWith(prefix)) this._fillCalc(key);
  },

  // The kiosk header badges (demand, cumulative feeder VD) and the total chips.
  _paintBadges() {
    const res = AppState.reticResults;
    if (!res) return;
    const byId = this._resById(res);
    for (const [id, el] of this._cells('data-kiosk-demand')) {
      const kr = byId[id];
      if (!kr) { el.textContent = '— kVA'; continue; }
      this._setHtml(el, `${kr.totalKVA} kVA <span class="sep">|</span> ${kr.worstPhaseA != null ? kr.worstPhaseA + ' A worst ph' : kr.currentA + ' A'} <span class="sep">|</span> ${kr.conns} conns <span class="sep">|</span> ADMD ${kr.admdKVA}${kr.admdPerPhase ? '/ph' : ''} <span class="calc-caret">${this._calcOpen.has('k:' + kr.kioskId) ? '▴' : '▾'}</span>`);
    }
    // Cumulative feeder VD in each kiosk's header; the leg-by-leg working is in its panel.
    const limit = this.settings.maxFeederVD;
    for (const [id, el] of this._cells('data-kiosk-vd')) {
      const cum = byId[id] ? this._cumulativeFeederVD(id, byId) : null;
      const leg = byId[id] ? this._legFeederVD(id, byId) : null;
      const open = this._calcOpen.has('f:' + id);
      el.classList.toggle('vd-ok', cum != null && cum <= limit);
      el.classList.toggle('vd-fail', cum != null && cum > limit);
      this._setHtml(el, cum == null ? 'Feeder VD —'
        : `Feeder VD ${cum.toFixed(2)}% <span class="sep">|</span> leg ${leg == null ? '—' : leg.toFixed(2) + '%'} <span class="calc-caret">${open ? '▴' : '▾'}</span>`);
      el.title = cum == null ? 'Enter the feeder cable and length (here and on the kiosks above) to see the feeder volt drop'
        : 'Cumulative feeder volt drop from the minisub — click for the leg-by-leg working';
    }
    this._fillOpenCalcs('k:');
    this._fillOpenCalcs('f:');
    const tk = document.getElementById('retic-total-kva');
    const ta = document.getElementById('retic-total-a');
    const tc = document.getElementById('retic-total-conns');
    if (tk) tk.textContent = res.total.totalKVA;
    if (ta) ta.textContent = res.total.currentA;
    if (tc) tc.textContent = res.total.conns;
  },

  // ─── Voltage drop (client-side, per erf service cable) ───
  _cableRX(name) {
    const c = CableLib.byName(name);
    return c ? { r: c.r_per_km, x: c.x_per_km, rating: c.rated_amps } : null;
  },

  // The kiosk's effective load class (its own, else the project default).
  _kioskClass(k) {
    const id = k.loadClass || this.settings.loadClass;
    return STANDARD_LOAD_CLASSES.find(c => c.id === id) || null;
  },
  // 3-phase classes (Urban Upmarket I/II 3Φ) tabulate their parameters PER
  // PHASE, and every erf on one is a 3-phase connection whatever colour it is
  // drawn — the same rule the backend engine applies (admd.py _erf_phases).
  _classIs3ph(cls) { return !!cls && Number(cls.phase) === 3; },
  // An override replaces the class, so an override erf's own Phase setting
  // decides; otherwise any erf on a 3Φ class is 3-phase.
  _erfIs3ph(k, e) {
    if (this._erfOverride(e)) return e.phase === '3 Phase';
    return e.phase === '3 Phase' || this._classIs3ph(this._kioskClass(k));
  },

  // ── Fixed-load override: entered as amps OR kVA ──
  // `ampsOverride` stays the value the engine reads. `overrideUnit` records
  // which one the user typed, so it is the one kept when the erf's phase
  // changes; the other is always derived through the erf's own voltage.
  _erfOverrideV(e) { return e.phase === '3 Phase' ? Math.sqrt(3) * 400 : 230; },
  _erfOverride(e) {
    const V = this._erfOverrideV(e);
    if (e.overrideUnit === 'kVA' && Number(e.kvaOverride) > 0) {
      const kva = Number(e.kvaOverride);
      return { unit: 'kVA', kva, amps: kva * 1000 / V, V };
    }
    if (Number(e.ampsOverride) > 0) {
      const amps = Number(e.ampsOverride);
      return { unit: 'A', amps, kva: amps * V / 1000, V };
    }
    return null;
  },
  // Keep the engine's ampsOverride in step with a kVA entry (phase changes
  // move the voltage), and clear both halves when the override is removed.
  _syncErfOverride(e) {
    const o = this._erfOverride(e);
    if (!o) { e.ampsOverride = 0; delete e.kvaOverride; delete e.overrideUnit; return; }
    if (o.unit === 'kVA') e.ampsOverride = +o.amps.toFixed(3);
  },
  // Show the entered value as typed and the other one derived (muted).
  _renderErfOverrideInputs(k, e) {
    const row = document.querySelector(`tr[data-erf="${escHtml(e.id)}"]`);
    if (!row) return;
    const o = this._erfOverride(e);
    const a = row.querySelector('[data-field="ampsOverride"]');
    const kv = row.querySelector('[data-field="kvaOverride"]');
    if (a && document.activeElement !== a) a.value = o ? (o.unit === 'A' ? String(o.amps) : o.amps.toFixed(1)) : '';
    if (kv && document.activeElement !== kv) kv.value = o ? (o.unit === 'kVA' ? String(o.kva) : o.kva.toFixed(2)) : '';
    if (a) a.classList.toggle('derived', !!o && o.unit !== 'A');
    if (kv) kv.classList.toggle('derived', !!o && o.unit !== 'kVA');
  },
  // A single-phase class on an erf drawn as "3 Phase". CTEF100's figures are
  // per phase, so the engine applies them to every phase — about 3× the
  // demand of that household. Allowed (conservative) but flagged: a 3-phase
  // household should use a 3Φ class, whose per-phase figures reflect the load
  // being spread.
  _erfPhaseMismatch(k, e) {
    return e.phase === '3 Phase' && !this._erfOverride(e) && !this._classIs3ph(this._kioskClass(k));
  },
  _mixedPhaseText(cls) {
    const equiv = cls && STANDARD_LOAD_CLASSES.find(c => c.id === cls.id + '_3ph');
    return `Single-phase class on a 3-phase erf: its per-phase figures are applied to every phase (about 3× this household's demand). ` +
      (equiv ? `For a 3-phase household, use ${equiv.label}.` : 'For a 3-phase household, use a 3Φ class (Urban Upmarket I or II (3Φ)).');
  },
  // Single-phase services are 2-core, 3-phase services 4-core. Returns the
  // warning text when the chosen cable's cores don't suit the erf, else ''.
  _erfCableMismatch(k, e) {
    const c = CableLib.byName(e.cableType);
    if (!c || CableLib.isMV(c)) return '';
    const cores = Number(CableLib.normalize(c).cores);
    const three = this._erfIs3ph(k, e);
    if (three && cores === 2) return `A 3-phase erf needs a 4-core service cable; ${c.name} is 2-core.`;
    if (!three && cores === 4) return `A single-phase erf is normally served with a 2-core cable; ${c.name} is 4-core.`;
    return '';
  },
  _refreshErfCableFlag(k, e) {
    const td = document.querySelector(`tr[data-erf="${escHtml(e.id)}"] td[data-cell="cable"]`);
    if (!td) return;
    const msg = this._erfCableMismatch(k, e);
    td.classList.toggle('erf-phase-warn', !!msg);
    if (msg) td.title = msg; else td.removeAttribute('title');
  },
  _refreshErfPhaseFlag(k, e) {
    const td = document.querySelector(`tr[data-erf="${escHtml(e.id)}"] td[data-cell="phase"]`);
    if (!td) return;
    const on = this._erfPhaseMismatch(k, e);
    td.classList.toggle('erf-phase-warn', on);
    if (on) td.title = this._mixedPhaseText(this._kioskClass(k)); else td.removeAttribute('title');
  },
  _mixedPhaseRow(cls) {
    return { cls: 'calc-warn', cells: ['Check', escHtml(this._mixedPhaseText(cls)), ''] };
  },

  // Per-consumer design current (A) for one erf's service cable. Mirrors the
  // backend engine (and the source app's getErfVD) for a single consumer.
  _erfDesignAmps(k, e) { return this._erfDesignCalc(k, e).amps; },

  // …with its working: {amps, steps:[[label, formula, value]]}. The steps are
  // what the Service VD panel shows, so the number and its explanation can
  // never drift apart.
  _erfDesignCalc(k, e) {
    const f = (n, d = 2) => (Math.round(n * 10 ** d) / 10 ** d).toString();
    const ov = this._erfOverride(e);
    if (ov) {
      const conn = e.phase === '3 Phase' ? '3-phase: √3·400 V' : 'single-phase: 230 V';
      const steps = ov.unit === 'kVA'
        ? [['Override', `entered as ${f(ov.kva)} kVA (fixed, undiversified; ${conn})`, f(ov.kva) + ' kVA'],
           ['Design current', `S / V = ${f(ov.kva)}·1000 / ${f(ov.V, 1)}`, f(ov.amps) + ' A']]
        : [['Override', `entered as ${f(ov.amps, 1)} A (fixed, undiversified; ${conn})`, f(ov.amps, 1) + ' A'],
           ['Load', `S = I·V = ${f(ov.amps, 1)}·${f(ov.V, 1)} / 1000`, f(ov.kva) + ' kVA']];
      return { amps: ov.amps, steps };
    }
    const s = this.settings;
    const cls = this._kioskClass(k);
    const cls3 = this._classIs3ph(cls);
    const is3ph = this._erfIs3ph(k, e);
    const steps = [];
    if (s.estimationMethod === 'Herman Beta') {
      const c = cls || STANDARD_LOAD_CLASSES[2] || STANDARD_LOAD_CLASSES[0];
      const z = s.riskZ || 1.28;
      let designI;
      steps.push(['Load class', `${c.label}${cls3 ? ' — parameters per phase' : ''}`, `Herman-Beta, z = ${z}`]);
      if (c.a > 0 && c.b > 0 && c.c > 0) {
        // Beta(α,β)·c → µ,σ,γ₁ with Cornish-Fisher-corrected z at N=1
        // (same formulae as backend beta_params/herman_beta_demand).
        const ab = c.a + c.b;
        const mean = c.a / ab * c.c;
        const sigma = c.c * Math.sqrt(c.a * c.b / (ab * ab * (ab + 1)));
        const skew = 2 * (c.b - c.a) * Math.sqrt(ab + 1) / ((ab + 2) * Math.sqrt(c.a * c.b));
        const zcf = z + (z * z - 1) / 6 * skew;
        designI = mean + zcf * sigma;
        steps.push(['Mean µ', `a/(a+b)·c = ${c.a}/(${c.a}+${c.b})·${c.c}`, f(mean) + ' A']);
        steps.push(['Std dev σ', `c·√(ab/((a+b)²(a+b+1)))`, f(sigma) + ' A']);
        steps.push(['Skewness γ', `2(b−a)√(a+b+1) / ((a+b+2)√(ab))`, f(skew, 3)]);
        steps.push(['z (Cornish-Fisher, N=1)', `z + (z²−1)/6·γ = ${z} + (${f(z * z, 3)}−1)/6·${f(skew, 3)}`, f(zcf, 3)]);
        steps.push(['Design current / phase', `µ + z_cf·σ = ${f(mean)} + ${f(zcf, 3)}·${f(sigma)}`, f(designI) + ' A']);
      } else {
        // Custom class without valid Beta params: Normal approximation.
        designI = (c.mu || 0) + z * (c.sigma || 0);
        steps.push(['Design current / phase', `µ + z·σ = ${c.mu} + ${z}·${c.sigma} (Normal approx.)`, f(designI) + ' A']);
      }
      if (cls3) {
        steps.push(['Service current', '3Φ class: the per-phase design current, on each of R/W/B', f(designI) + ' A']);
        return { amps: designI, steps };
      }
      if (is3ph) {
        // A single-phase class on a 3-phase erf: the class figures are per
        // phase, so — like the backend's demand — each phase carries them.
        steps.push(['Service current', 'per-phase design current, on each of R/W/B', f(designI) + ' A']);
        steps.push(this._mixedPhaseRow(c));
        return { amps: designI, steps };
      }
      return { amps: designI, steps };
    }
    // Empirical: the consumer's ADMD.
    const admd = this._kioskAdmd(k);
    const src = (k.admdOverride && k.admdOverride > 0) ? 'kiosk override'
      : (k.loadClass && cls && cls.admd) ? `${cls.label} class` : 'project default';
    steps.push(['ADMD', `${src}${cls3 ? ' — per phase (3Φ class)' : ''}`, f(admd) + ' kVA']);
    let amps;
    if (cls3) {
      amps = admd * 1000 / 230;
      steps.push(['Service current', `ADMD/230 V per phase = ${f(admd)}·1000/230`, f(amps) + ' A']);
    } else if (is3ph) {
      // Single-phase class on a 3-phase erf: its per-phase ADMD on each phase.
      amps = admd * 1000 / 230;
      steps.push(['Service current', `ADMD/230 V on each of R/W/B = ${f(admd)}·1000/230`, f(amps) + ' A']);
      steps.push(this._mixedPhaseRow(cls));
    } else {
      amps = admd * 1000 / 230;
      steps.push(['Service current', `ADMD/230 = ${f(admd)}·1000/230`, f(amps) + ' A']);
    }
    return { amps, steps };
  },

  // Empirical per-consumer ADMD (kVA) for a kiosk — mirrors the backend's
  // resolve_demand_param: override, else the kiosk's OWN class ADMD, else the
  // project default. `ignoreOverride` gives the value the override replaces.
  // For a 3-phase class the value is per phase.
  _kioskAdmd(k, ignoreOverride) {
    if (!ignoreOverride && k.admdOverride && k.admdOverride > 0) return k.admdOverride;
    const cls = k.loadClass && STANDARD_LOAD_CLASSES.find(c => c.id === k.loadClass);
    if (cls && cls.admd) return cls.admd;
    return this.settings.admd;
  },

  // Volt drop % for a cable run at a given current and length.
  // Deliberate deviations from the source app's simpler VD: this uses the
  // full R·cosφ + X·sinφ impedance drop (pf 0.95) instead of R-only, and no
  // snaking/additional-length allowances are added — enter total run length.
  _vdPercent(cableName, amps, lengthM, is3ph) {
    const c = this._vdCalc(cableName, amps, lengthM, is3ph);
    return c ? c.vd : null;
  },
  // …with every intermediate value, for the transparency panels.
  _vdCalc(cableName, amps, lengthM, is3ph) {
    const rx = this._cableRX(cableName);
    if (!rx || !lengthM || !amps) return null;
    const pf = 0.95, sinphi = Math.sqrt(1 - pf * pf);
    const Lkm = lengthM / 1000;
    const v = is3ph ? 400 : 230;
    const kf = is3ph ? Math.sqrt(3) : 2;
    const zeff = rx.r * pf + rx.x * sinphi;          // Ω/km
    const drop = kf * amps * Lkm * zeff;
    return { vd: drop / v * 100, drop, v, kf, Lkm, zeff, pf, sinphi, r: rx.r, x: rx.x, amps, is3ph, cable: cableName };
  },

  // ─── Calculation transparency panels ───
  // Every displayed demand / volt-drop figure can be expanded to show its
  // working. Kiosk demand is rendered from the backend's own `calc` record
  // (admd.py kiosk_demand), so the panel shows the engine's numbers, not a
  // client-side re-derivation; VD panels come from _vdCalc/_erfDesignCalc, the
  // same functions that produce the displayed percentages.
  _fmt(n, d = 2) {
    if (n == null || !isFinite(n)) return '—';
    return (Math.round(n * 10 ** d) / 10 ** d).toString();
  },
  _calcTable(rows, head) {
    const h = head ? `<thead><tr>${head.map(x => `<th>${x}</th>`).join('')}</tr></thead>` : '';
    return `<table class="calc-table">${h}<tbody>${rows.map(r =>
      `<tr${r.cls ? ` class="${escHtml(r.cls)}"` : ''}>${(r.cells || r).map((c, i) => `<td${i === (r.cells || r).length - 1 ? ' class="calc-val"' : ''}>${c}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
  },

  _kioskCalcHtml(kr) {
    const c = kr && kr.calc;
    if (!c) return '<div class="calc-note">No calculation available.</div>';
    const f = (n, d) => this._fmt(n, d);
    const hb = c.method === 'Herman Beta';
    const perPh = c.threePhaseClass ? '/phase' : '';
    const srcTxt = { override: 'kiosk ADMD override', class: `${escHtml(c.classLabel)} class`, default: 'project Default ADMD' }[c.admdSource] || '';
    const head = [
      ['Method', hb ? `Herman-Beta — I = N·µ + z<sub>cf</sub>·√N·σ per phase, risk z = ${c.riskZ}` : `Empirical — I = N·I<sub>ADMD</sub>·DCF(N) per phase, ${escHtml(c.correction)} correction`, ''],
      ['Load class', `${escHtml(c.classLabel)} (${c.classOwn ? "kiosk's own class" : 'project default'})`, ''],
    ];
    if (c.threePhaseClass) head.push(['3Φ class', 'Each class consumer contributes to R, W and B. Fixed overrides use the erf’s own connection.', '']);
    if (c.mixedPhaseErven) {
      const cls = STANDARD_LOAD_CLASSES.find(x => x.id === c.classId);
      head.push({ cls: 'calc-warn', cells: ['Check', `${c.mixedPhaseErven} erf${c.mixedPhaseErven === 1 ? '' : 'ven'} set to “3 Phase”. ` + escHtml(this._mixedPhaseText(cls)), ''] });
    }
    if (!hb) {
      head.push(['ADMD', srcTxt, `${f(c.admd)} kVA${perPh}`]);
      head.push(['I<sub>ADMD</sub>', `ADMD·1000 / 230 V = ${f(c.admd)}·1000/230`, `${f(c.admd * 1000 / 230)} A`]);
      const dcfF = { AMEU: '1 + 2/N', British: `1 + ${c.admd <= 5 ? 8 : 12}/(ADMD·N)`, None: '1' }[c.correction] || '1 + 2/N';
      head.push(['DCF(N)', `${escHtml(c.correction)}: ${dcfF}`, '']);
    } else if (c.buckets.length) {
      const b = c.buckets[0];
      head.push(['Beta parameters', `a = ${b.a}, b = ${b.b}, c = ${b.c} A`, '']);
      head.push(['Mean µ', `a/(a+b)·c`, `${f(b.mean)} A`]);
      head.push(['Std dev σ', `c·√(ab/((a+b)²(a+b+1)))`, `${f(b.sigma)} A`]);
      head.push(['Skewness γ', `2(b−a)√(a+b+1) / ((a+b+2)√(ab))`, f(b.skewness, 3)]);
    }
    const bucketRows = c.buckets.map(b => hb
      ? [b.phase, b.n, `${f(b.gamma1, 3)}`, `${c.riskZ} + (${f(c.riskZ * c.riskZ, 3)}−1)/6·${f(b.gamma1, 3)} = ${f(b.zcf, 3)}`,
        `${b.n}·${f(b.mean)} + ${f(b.zcf, 3)}·√${b.n}·${f(b.sigma)} = ${f(b.designI)} A`, `${f(b.kva)} kVA`]
      : [b.phase, b.n, f(b.dcf, 3), `${b.n}·${f(b.iAdmd)}·${f(b.dcf, 3)} = ${f(b.totalI)} A`, `${f(b.kva)} kVA`]);
    const bucketHead = hb
      ? ['Phase', 'N', 'γ₁ = γ/√N', 'z<sub>cf</sub> = z + (z²−1)/6·γ₁', 'I = N·µ + z<sub>cf</sub>·√N·σ', 'S = I·230 V']
      : ['Phase', 'N', 'DCF', 'I = N·I<sub>ADMD</sub>·DCF', 'S = I·230 V'];
    const sumPh = c.buckets.map(b => f(b.kva)).join(' + ') || '0';
    const tail = [
      ['Diversified', `Σ phases = ${sumPh}`, `${f(c.diversifiedKVA)} kVA`],
    ];
    if (c.overrideKVA) {
      for (const o of (c.overrides || [])) {
        const how = o.entered === 'kVA' ? `entered ${f(o.kva)} kVA → ${f(o.amps, 1)} A` : `entered ${f(o.amps, 1)} A × ${f(o.v, 1)} V`;
        tail.push([`+ Erf ${escHtml(o.erf || '?')}`, `fixed override, ${escHtml(o.phase)}: ${how}`, `${f(o.kva)} kVA`]);
      }
      if (!(c.overrides || []).length) tail.push(['+ Fixed loads', 'erven with an override (undiversified)', `${f(c.overrideKVA)} kVA`]);
    }
    if (c.customLoadKVA) tail.push(['+ Custom loads', 'site-plan loads, kW ÷ pf × diversity', `${f(c.customLoadKVA)} kVA`]);
    if (c.streetLightKVA) tail.push(['+ Street lighting', 'fixed, undiversified', `${f(c.streetLightKVA)} kVA`]);
    tail.push({ cls: 'calc-total', cells: ['Kiosk demand', tail.length > 1 ? 'sum of the above' : '', `${f(c.totalKVA)} kVA`] });
    tail.push(['Balanced equivalent', `S / (√3·${c.vLine} V) = ${f(c.totalKVA)}·1000 / ${f(Math.sqrt(3) * c.vLine, 1)}`, `${f(c.currentA)} A`]);
    if (c.phaseA && kr.worstPhaseA != null) {
      const phases = ['Red', 'White', 'Blue'].map(p => `${p} ${f(c.phaseA[p])} A`).join(' · ');
      tail.push(['Worst phase', phases, `${f(kr.worstPhaseA)} A`]);
    }
    return this._calcTable(head)
      + (c.buckets.length ? this._calcTable(bucketRows, bucketHead) : kr.conns ? '' : '<div class="calc-note">No active erven (an erf needs a length &gt; 0 to count).</div>')
      + this._calcTable(tail);
  },

  _vdRows(vc, limit, limitLabel) {
    const f = (n, d) => this._fmt(n, d);
    const ok = vc.vd <= limit;
    return [
      ['Cable', `${escHtml(vc.cable)}: R = ${vc.r} Ω/km, X = ${vc.x} Ω/km`, ''],
      ['Z<sub>eff</sub>', `R·cosφ + X·sinφ = ${vc.r}·${vc.pf} + ${vc.x}·${f(vc.sinphi, 3)} (pf ${vc.pf})`, `${f(vc.zeff, 4)} Ω/km`],
      ['ΔV', `${vc.is3ph ? '√3' : '2'}·I·L·Z<sub>eff</sub> = ${f(vc.kf, 3)}·${f(vc.amps)}·${f(vc.Lkm, 3)}·${f(vc.zeff, 4)}${vc.is3ph ? ' (3Φ)' : ' (1Φ, out and return)'}`, `${f(vc.drop)} V`],
      { cls: 'calc-total ' + (ok ? 'vd-ok' : 'vd-fail'), cells: ['VD', `ΔV / ${vc.v} V · 100 — ${limitLabel} ${limit}% → ${ok ? 'pass' : 'FAIL'}`, `${f(vc.vd)}%`] },
    ];
  },

  _erfCalcHtml(k, e, design, vc, limit) {
    const rows = design.steps.slice();   // [label, formula, value] rows or {cls, cells} rows
    if (!vc) {
      const why = !this._cableRX(e.cableType) ? 'select a service cable' : !e.length ? 'enter a length' : 'no design current';
      return this._calcTable(rows) + `<div class="calc-note">Volt drop not calculated — ${why}.</div>`;
    }
    rows.push(['Length', `${e.length} m`, `${this._fmt(vc.Lkm, 3)} km`]);
    return this._calcTable(rows.concat(this._vdRows(vc, limit, 'Max Service VD')));
  },

  // Feeder VD: each leg from the minisub down to this kiosk, with the subtree
  // current that leg carries, then the cumulative sum.
  _feederCalcHtml(kioskId, byId) {
    const f = (n, d) => this._fmt(n, d);
    const legs = [];
    const seen = new Set();
    let id = kioskId;
    while (id && id !== 'source' && !seen.has(id)) {
      seen.add(id);
      const k = this.kioskById(id), kr = byId[id];
      if (!k || !kr) break;
      legs.unshift({ k, kr });
      id = k.fedFrom || 'source';
    }
    const limit = this.settings.maxFeederVD;
    let html = '', total = 0;
    for (const { k, kr } of legs) {
      const amps = kr.feederA != null ? kr.feederA : kr.currentA;
      const kva = kr.feederKVA != null ? kr.feederKVA : kr.totalKVA;
      const head = [
        { cls: 'calc-leg', cells: [`Leg → ${escHtml(k.name || 'Kiosk')}`, `${kr.subtreeKiosks || 1} kiosk(s) downstream, ${kr.subtreeConns != null ? kr.subtreeConns : kr.conns} conns — diversified together`, `${f(kva)} kVA`] },
        kr.phaseA ? ['Worst phase', ['Red', 'White', 'Blue'].map(p => `${p} ${f(kr.phaseA[p] || 0)} A`).join(' · '), `${f(amps)} A`]
          : ['Current', `S / (√3·400 V) = ${f(kva)}·1000 / 692.8`, `${f(amps)} A`],
      ];
      const vc = this._vdCalc(k.feederCable, amps, k.feederLength, true);
      if (!vc) {
        html += this._calcTable(head) + `<div class="calc-note">Leg not counted — ${!this._cableRX(k.feederCable) ? 'no feeder cable selected' : 'no feeder length'}.</div>`;
        continue;
      }
      total += vc.vd;
      head.push(['Length', `${k.feederLength} m`, `${f(vc.Lkm, 3)} km`]);
      const rows = this._vdRows(vc, limit, 'leg');
      rows[rows.length - 1] = ['Leg VD', `ΔV / 400 V · 100`, `${f(vc.vd)}%`];
      html += this._calcTable(head.concat(rows));
    }
    const ok = total <= limit;
    html += this._calcTable([{ cls: 'calc-total ' + (ok ? 'vd-ok' : 'vd-fail'),
      cells: ['Cumulative VD', `Σ legs from the minisub — Max Feeder VD ${limit}% → ${ok ? 'pass' : 'FAIL'}`, `${f(total)}%`] }]);
    return html;
  },

  updateVD() {
    const limit = this.settings.maxRunVD;
    const cells = this._cells('data-erf-vd');
    if (!cells.size) return;
    for (const k of this.kiosks) {
      if (k.collapsed) continue;
      for (const e of k.erfs) {
        const cell = cells.get(e.id);
        if (!cell) continue;
        const is3ph = this._erfIs3ph(k, e);
        const design = this._erfDesignCalc(k, e);
        const vc = this._vdCalc(e.cableType, design.amps, e.length, is3ph);
        if (this._calcOpen.has('e:' + e.id)) {
          const body = document.querySelector(`.calc-panel[data-calc-body="e:${e.id}"]`);
          if (body) body.innerHTML = this._erfCalcHtml(k, e, design, vc, limit) + this._erfEarthHtml(e.id);
        }
        if (!vc) { cell.textContent = '—'; cell.className = 'vd-cell'; continue; }
        const vd = vc.vd;
        const open = this._calcOpen.has('e:' + e.id);
        this._setHtml(cell, `<button type="button" class="calc-link" data-action="toggle-calc" data-calc="e:${escHtml(e.id)}" aria-expanded="${open}" title="Show how this volt drop is calculated">${vd.toFixed(2)}% <span class="calc-caret">${open ? '▴' : '▾'}</span></button>`);
        cell.className = 'vd-cell ' + (vd > limit ? 'vd-fail' : 'vd-ok');
      }
    }
  },

  // ─── Summary panel (per-minisub demand + TX sizing, network total, VD) ───
  // ADMD diversity is applied per minisub across its downstream kiosks; the
  // network total is Σ minisub demands × the network diversity factor.
  // One summary redraw per frame however many results land (ADMD, then the
  // earth check, then motor starting each used to redraw it).
  _summarySoon() {
    if (this._summaryRaf) return;
    this._summaryRaf = requestAnimationFrame(() => { this._summaryRaf = null; if (this._active) this.renderSummary(); });
  },

  renderSummary() {
    if (this._summaryRaf) { cancelAnimationFrame(this._summaryRaf); this._summaryRaf = null; }
    const host = document.getElementById('retic-summary');
    if (!host) return;
    const s = this.settings;
    const res = AppState.reticResults;

    // Per-minisub blocks (editable name, demand, suggested transformer).
    // Rendered even with no kiosks so minisubs can be set up before building.
    const msById = {};
    if (res && res.minisubs) for (const m of res.minisubs) msById[m.minisubId] = m;
    const txOpts = this._txOptions();
    const msBlocks = this.minisubs.map(ms => {
      const r = msById[ms.id];
      const has = r && r.totalKVA > 0;
      const demand = has ? r.totalKVA : 0;
      const xfmr = this._minisubTx(ms, demand);
      const autoTx = this._suggestTransformer(demand);
      return `
      <div class="summary-block minisub-block" data-ms-block="${escHtml(ms.id)}">
        <div class="ms-head">
          <input class="ms-name" data-action="minisub-field" data-ms="${escHtml(ms.id)}" data-field="name" value="${escHtml(ms.name)}" title="Minisub / transformer name">
          ${this.minisubs.length > 1 ? `<button class="btn-icon-del" data-action="del-minisub" data-ms="${escHtml(ms.id)}" title="Delete minisub (its kiosks move to the first minisub)">&times;</button>` : ''}
        </div>
        <div class="summary-row"><span class="k">Diversified demand ${this._sldMarkHtml(ms)}</span><span class="v">${has ? r.totalKVA + ' kVA' : '—'}</span></div>
        ${this._directSummaryRows(ms)}
        ${this._mvCustomerHtml(ms, r)}
        <div class="summary-row"><span class="k">Current / Conns / Kiosks</span><span class="v">${has ? `${r.currentA} A / ${r.conns} / ${r.numKiosks}` : (r ? `— / ${r.conns} / ${r.numKiosks}` : '—')}</span></div>
        <div class="summary-row"><span class="k">Transformer</span><span class="v">
          <select class="ms-tx" data-action="minisub-field" data-ms="${escHtml(ms.id)}" data-field="txTypeId"
            title="Minisub transformer rating pushed to the SLD. Auto picks the smallest standard unit covering the diversified demand.">
            <option value=""${!ms.txTypeId ? ' selected' : ''}>Auto${autoTx ? ' — ' + escHtml(autoTx.label) : ''}</option>
            ${txOpts.map(o => `<option value="${o.id}"${ms.txTypeId === o.id ? ' selected' : ''}>${escHtml(o.name)}</option>`).join('')}
          </select></span></div>
        <div class="summary-row"><span class="k" title="TN-S: separate earth conductor on every LV cable. TN-C: combined PEN throughout, no separate earth conductor. TN-C-S: PEN on the feeders, separate earth conductor on the service cables only.">Earthing system</span><span class="v">
          <select class="ms-earthing" data-action="minisub-field" data-ms="${escHtml(ms.id)}" data-field="earthing">
            ${['TN-S', 'TN-C', 'TN-C-S'].map(t => `<option value="${t}"${(ms.earthing || 'TN-S') === t ? ' selected' : ''}>${t}</option>`).join('')}
          </select></span></div>
        <div class="summary-row"><span class="k" title="The upstream transformer / minisub this one is fed from on the MV network (none = the MV supply).">MV fed from${this._fedRoute('ms:' + ms.id) ? ' ' + this._fedNote(this._fedRoute('ms:' + ms.id), 'retic:' + ms.id) : ''}</span><span class="v">
          <select class="ms-mvfrom" data-action="minisub-field" data-ms="${escHtml(ms.id)}" data-field="mvFedFrom"${this._fedLockHtml('ms:' + ms.id, 'MV cables')}>
            <option value=""${!ms.mvFedFrom ? ' selected' : ''}>— MV supply —</option>
            ${this.minisubs.filter(o => o.id !== ms.id).map(o => `<option value="${o.id}"${ms.mvFedFrom === o.id ? ' selected' : ''}>${escHtml(o.name)}</option>`).join('')}
          </select></span></div>
        ${ms.mvFedFrom || ms.mvLength ? `
        <div class="summary-row"><span class="k">MV cable</span><span class="v">
          <select class="ms-mvcable" data-action="minisub-field" data-ms="${escHtml(ms.id)}" data-field="mvCable" data-cable-select>${this._mvCableOptions(ms.mvCable)}</select></span></div>
        <div class="summary-row"><span class="k">MV length (m) ${this._planTag('len:mv:' + ms.id)}</span><span class="v">
          <input type="number" step="1" min="0" class="ms-mvlen" data-action="minisub-field" data-ms="${escHtml(ms.id)}" data-field="mvLength" value="${numAttr(ms.mvLength || '')}" placeholder="0"></span></div>` : ''}
        ${ms.sldOff && AppState.keepInSync !== false ? `
        <div class="summary-row"><span class="k" title="Its transformer and load were deleted on the single line. The minisub and its kiosks stay here.">Single line</span><span class="v">not on it · <button type="button" class="retic-plan-reset" data-action="sld-add" data-ms="${escHtml(ms.id)}">Add back</button></span></div>` : ''}
        ${(typeof ReticDiagram !== 'undefined' ? ReticDiagram.ringTiesFor(ms.id) : []).map(t => `
        <div class="summary-row"><span class="k" title="MV ring tie: a drawn MV route closing the ring back to ${escHtml(t.other)}. Shown on the diagram; not part of the MV fed-from chain.">Ring tie to</span><span class="v">${escHtml(t.other)}${t.cable ? ' · ' + escHtml(t.cable) : ''}${t.len ? ' · ' + t.len + ' m' : ''}</span></div>`).join('')}
        ${this._stringsRows(ms)}
        <div class="summary-row"><span class="k">Utilisation</span><span class="v">${xfmr && xfmr.util != null ? xfmr.util + '%' : '—'}</span></div>
      </div>`;
    }).join('');

    // Network block: Σ minisubs × network diversity factor.
    const t = res && res.total;
    const multiMs = this.minisubs.length > 1;
    const networkBlock = `
      <div class="summary-block">
        <h3>Network Total</h3>
        ${multiMs ? `<div class="summary-row"><span class="k">Σ minisub demands</span><span class="v">${t ? (t.sumKVA != null ? t.sumKVA : t.totalKVA) + ' kVA' : '—'}</span></div>` : ''}
        <div class="summary-row"><span class="k">Network diversity ×</span><span class="v">
          <input type="number" class="ndf-input" step="0.01" min="0.1" data-action="setting" data-field="networkDiversity" value="${Number(s.networkDiversity) || 1}"
            title="Applied to the sum of the per-minisub diversified demands to estimate the combined network maximum demand (NMD / MV feeder). 1.0 = no additional network-level diversity."></span></div>
        <div class="summary-row big"><span class="k">Total after diversity</span><span class="v">${t ? t.totalKVA + ' kVA' : '—'}</span></div>
        <div class="summary-row"><span class="k">Design current</span><span class="v">${t ? t.currentA + ' A' : '—'}</span></div>
        <div class="summary-row"><span class="k">Connections</span><span class="v">${t ? t.conns : '—'}</span></div>
        <div class="summary-row"><span class="k">Method</span><span class="v">${res ? res.settings.estimationMethod : s.estimationMethod}</span></div>
      </div>`;

    // Per-kiosk feeder VD lives in each kiosk's header (a long list does not scale
    // to a big project); the side bar only summarises the worst case.
    let feederBlock = '';
    if (res && this.kiosks.length) {
      const byId = {};
      for (const kr of res.kiosks) byId[kr.kioskId] = kr;
      const limit = s.maxFeederVD;
      let worst = null, over = 0, counted = 0;
      for (const kr of res.kiosks) {
        const cum = this._cumulativeFeederVD(kr.kioskId, byId);
        if (cum == null) continue;
        counted++;
        if (cum > limit) over++;
        if (!worst || cum > worst.cum) worst = { cum, name: kr.name || 'Kiosk', id: kr.kioskId };
      }
      feederBlock = `
      <div class="summary-block">
        <h3>Feeder Volt Drop</h3>
        ${worst ? `
        <div class="summary-row"><span class="k">Worst: ${escHtml(worst.name)}</span><span class="v"><span class="status-pill ${worst.cum > limit ? 'fail' : 'pass'}">${worst.cum.toFixed(2)}%</span></span></div>
        <div class="summary-row"><span class="k">Limit</span><span class="v">${limit}%</span></div>
        <div class="summary-row"><span class="k">Over the limit</span><span class="v">${over} of ${counted} kiosk${counted === 1 ? '' : 's'}</span></div>
        <div class="retic-hint">Each kiosk shows its own figure, with the working, in its header.</div>`
        : '<div class="retic-empty">Enter feeder cables and lengths to see feeder volt drop.</div>'}
      </div>`;
    }

    host.innerHTML = `
      <div class="ms-toolbar">
        <h3>Minisubs</h3>
        <button class="retic-btn" data-action="add-minisub" title="Add a minisub / transformer source. ADMD diversity is applied per minisub across its downstream kiosks.">+ Minisub</button>
        <button class="retic-btn retic-mobile-only" data-action="close-drawers" title="Close the summary">&times;</button>
      </div>
      ${msBlocks}
      ${networkBlock}
      ${feederBlock}
      ${this._earthSummaryHtml()}
      ${this._motorSummaryHtml()}
      <div class="retic-toolbar">${this._sldBarHtml()}</div>`;
    this._searchifyCables();
  },

  // The single-line action at the foot of the summary. With "Keep workspaces
  // in sync": "Add to the single line" until the first stack exists, then a
  // note (each stack follows Demand); without it, the push button.
  _sldBarHtml() {
    if (AppState.keepInSync === false) {
      return `<button class="retic-btn primary" data-action="push-sld" title="Add each minisub's diversified demand to the SLD as an equivalent static load">Push demand to SLD →</button>`;
    }
    if (!this.sldInUse()) {
      return `<button class="retic-btn primary" data-action="sld-add" title="Put each minisub on the single line as transformer → LV bus → diversified load. From then on they follow Demand by themselves.">Add to the single line →</button>`;
    }
    return `<span class="retic-hint">On the single line: each minisub's transformer and diversified load follow Demand a moment after each change.</span>`;
  },

  // VD (%) across the single segment feeding one kiosk — the leg from its
  // fedFrom parent — carrying that kiosk's own subtree current (feederA).
  // Note: feederA is the diversified subtree current WITHOUT the UCF unbalance
  // factor — matching the source app, whose chain VD also uses the plain
  // diversified current (its UCF/feederCurrentA is display-only).
  _legFeederVD(kioskId, resById, kioskOf) {
    const k = (kioskOf || (id => this.kioskById(id)))(kioskId);
    const kr = resById[kioskId];
    if (!k || !kr) return null;
    const amps = kr.feederA != null ? kr.feederA : kr.currentA;
    return this._vdPercent(k.feederCable, amps, k.feederLength, true);
  },

  // Cumulative feeder VD (%) from the source down to a kiosk: sum each leg on
  // the path (see _legFeederVD above). Cycle-guarded.
  // `kioskOf` (id → kiosk) lets a caller check a proposed network that is not in Demand yet.
  _cumulativeFeederVD(kioskId, resById, kioskOf) {
    let total = 0, any = false, id = kioskId;
    const seen = new Set();
    const lookup = kioskOf || (x => this.kioskById(x));
    while (id && id !== 'source' && !seen.has(id)) {
      seen.add(id);
      const k = lookup(id);
      if (k && resById[id]) {
        const vd = this._legFeederVD(id, resById, lookup);
        if (vd != null) { total += vd; any = true; }
        id = k.fedFrom || 'source';
      } else break;
    }
    return any ? total : null;
  },

  // Distribution transformers (LV secondary) from the standard library, smallest
  // first. Read at call time — StandardData rewrites STANDARD_TRANSFORMERS in
  // place when the user edits the library, so a cached list would go stale.
  _txOptions() {
    return STANDARD_TRANSFORMERS
      .filter(x => x.voltage_lv_kv <= 1)
      .map(x => ({ ...x, kva: x.rated_mva * 1000 }))
      .sort((a, b) => a.kva - b.kva);
  },

  // Resolve a minisub's transformer: its explicit txTypeId when that entry still
  // exists in the library, otherwise the smallest unit covering the diversified
  // demand. Returns null when there is neither a pick nor a demand to size from.
  _minisubTx(ms, demandKVA) {
    const opts = this._txOptions();
    if (!opts.length) return null;
    const picked = ms && ms.txTypeId ? opts.find(o => o.id === ms.txTypeId) : null;
    const auto = demandKVA ? (opts.find(o => o.kva >= demandKVA) || opts[opts.length - 1]) : null;
    const entry = picked || auto;
    if (!entry) return null;
    return {
      entry, kva: entry.kva, label: entry.name, auto: !picked,
      util: demandKVA ? Math.round(demandKVA / entry.kva * 100) : null,
    };
  },

  // Auto-sizing only (no minisub override) — the suggestion shown as the "Auto"
  // dropdown option and used by callers that have no minisub in hand.
  _suggestTransformer(demandKVA) {
    return this._minisubTx(null, demandKVA);
  },

  // ─── Earth-fault loop + ECC size (backend /retic-earth-check) ───
  // The minisub's LV device (from the standard CB / fuse lists) clears an earth
  // fault anywhere downstream; each LV cable carries an earth conductor chosen
  // from the cable library (Cu or Al). Results live on reticResults.earth.

  // "cb:<id>" / "fuse:<id>" → the library entry, resolved at call time (the
  // libraries are edited in place by Settings).
  _protectionDevice(ms) {
    const v = ms && ms.protection;
    if (!v) return null;
    const [kind, id] = String(v).split(':');
    const e = kind === 'cb' ? STANDARD_CBS.find(c => c.id === id) : kind === 'fuse' ? STANDARD_FUSES.find(f => f.id === id) : null;
    // A breaker's props carry its trip unit as picking it on the diagram would
    // (a manufacturer's published curve, Ii held against In): TripUnit.deviceProps
    const props = e && kind === 'cb' && typeof TripUnit !== 'undefined' ? TripUnit.deviceProps(e) : e;
    return e ? { kind, name: e.name, props } : null;
  },

  _protectionOptions(selected, blank) {
    const lv = (x) => !x.rated_voltage_kv || x.rated_voltage_kv <= 1;
    const opt = (kind, x) => `<option value="${escHtml(kind)}:${x.id}"${selected === kind + ':' + x.id ? ' selected' : ''}>${escHtml(x.name)}</option>`;
    return `<option value="">${blank || '— none selected —'}</option>`
      + `<optgroup label="Circuit breakers (LV)">${STANDARD_CBS.filter(lv).map(x => opt('cb', x)).join('')}</optgroup>`
      + `<optgroup label="Fuses">${STANDARD_FUSES.filter(lv).map(x => opt('fuse', x)).join('')}</optgroup>`;
  },

  // The minisub a kiosk hangs off (following fedFrom), and so its earthing system.
  // (`minisubs` / `kiosks` default to Demand's own; the Auto layout passes its proposed network)
  _minisubOf(k, minisubs = this.minisubs, kiosks = this.kiosks) {
    const seen = new Set();
    let cur = k;
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      const ms = minisubs.find(m => m.id === cur.fedFrom);
      if (ms) return ms;
      cur = kiosks.find(o => o.id === cur.fedFrom);
    }
    return minisubs[0] || null;
  },
  // A string of kiosks is everything fed on from a kiosk that hangs directly off
  // a minisub; they share the breaker set on that head kiosk.
  _stringHead(k, kiosks = this.kiosks) {
    const seen = new Set();
    let cur = k;
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      const parent = kiosks.find(o => o.id === cur.fedFrom);
      if (!parent) return cur;
      cur = parent;
    }
    return cur || k;
  },
  _stringBreakerName(k) {
    const d = this._protectionDevice(this._stringHead(k));
    return d ? d.name : 'no breaker selected';
  },

  // Side-bar rows for one minisub: its strings (a head kiosk and everything
  // fed on from it), each with the breaker picker. Same field as the head
  // kiosk's card, so the two stay in step.
  // Phase currents of a string and what that means for its breaker: the
  // worst phase is what the device has to carry, so show R / W / B, the loading
  // of the chosen breaker's In, and the smallest standard rating that covers it.
  // the smallest standard LV MCCB / ACB whose rating covers a string's worst-phase current
  _fitBreaker(amps) {
    const lv = (x) => !x.rated_voltage_kv || x.rated_voltage_kv <= 1;
    return STANDARD_CBS.filter(x => lv(x) && (x.cb_type === 'mccb' || x.cb_type === 'acb') && Number(x.trip_rating_a) >= amps)
      .sort((a, b) => a.trip_rating_a - b.trip_rating_a)[0] || null;
  },
  _stringCurrentRow(h) {
    const res = AppState.reticResults;
    const kr = res && res.kiosks && res.kiosks.find(r => r.kioskId === h.id);
    if (!kr || kr.feederA == null) return '';
    const worst = Number(kr.feederA);
    const pa = kr.phaseA;
    const f1 = (v) => (Math.round(v * 10) / 10).toFixed(1);
    const dots = pa ? [['Red', 'R', '#dc2626'], ['White', 'W', '#6b7280'], ['Blue', 'B', '#2563eb']].filter(x => pa[x[0]] != null)
      .map(x => `<span><span style="color:${escHtml(x[2])}">●</span> ${x[1]} ${Number(pa[x[0]]) >= worst - 0.05 ? `<b style="color:var(--text-primary)">${f1(pa[x[0]])}</b>` : f1(pa[x[0]])}</span>`).join('') : '';
    const dev = this._protectionDevice(h);
    const inA = dev ? (dev.kind === 'fuse' ? Number(dev.props.rated_current_a) : Number(dev.props.trip_rating_a)) || 0 : 0;
    const lv = (x) => !x.rated_voltage_kv || x.rated_voltage_kv <= 1;
    const fits = this._fitBreaker(worst);
    let status;
    if (inA > 0) {
      const pct = Math.round(worst / inA * 100);
      const ok = pct <= 100;
      status = `<div class="str-load"><div class="str-bar"><div style="width:${Math.min(pct, 100)}%;background:${ok ? '#2e7d32' : '#d32f2f'}"></div></div>
        <span style="color:${ok ? '#2e7d32' : '#d32f2f'}">${ok ? '✓' : '✕'} ${pct}% of In${ok || !fits ? '' : ` — too small, use ≥ ${fits.trip_rating_a} A`}</span></div>`;
    } else if (fits) {
      status = `<div class="str-load"><span>Needs In ≥ ${f1(worst)} A →</span>
        <button type="button" class="retic-btn" data-action="use-string-breaker" data-kiosk="${h.id}" data-protection="cb:${fits.id}">Use ${escHtml(fits.name)}</button></div>`;
    } else status = '';
    return `<div class="str-cur" title="Design current of everything this string feeds, per phase. The breaker has to carry the largest.">
      <div class="str-phases"><span>${dots}</span><b class="str-worst">${f1(worst)} A</b></div>${status}</div>`;
  },

  _stringsRows(ms) {
    const heads = this.kiosks.filter(k => this._stringHead(k) === k && this._minisubOf(k) === ms);
    if (!heads.length) return '<div class="summary-row"><span class="k">Strings</span><span class="v">no kiosks yet</span></div>';
    const size = (h) => this.kiosks.filter(k => this._stringHead(k) === h).length;
    const exportRow = `<div class="summary-row"><span class="k">Earth-fault curves</span><span class="v"><button type="button" class="retic-btn ms-curve" data-action="strings-tcc-all" data-ms="${escHtml(ms.id)}" title="One PDF with a curve page for every string of this minisub">⬇ Export all curves (PDF)</button></span></div>`;
    return exportRow + heads.map(h => `<div class="summary-row"><span class="k" title="One breaker protects this whole string: ${escHtml(h.name || 'Kiosk')} and every kiosk fed on from it. Used for the earth-fault loop and ECC checks.">${escHtml(h.name || 'Kiosk')} string <span style="color:var(--text-muted)">(${size(h)} kiosk${size(h) === 1 ? '' : 's'})</span></span><span class="v">
          <select class="ms-prot" data-action="kiosk-field" data-kiosk="${h.id}" data-field="protection" data-cable-select data-ss-placeholder="String breaker — e.g. mccb 250, gg 100">${this._protectionOptions(h.protection, '— select breaker —')}</select>
          <button type="button" class="retic-btn ms-curve" data-action="string-tcc" data-kiosk="${h.id}" title="Plot this breaker's curve against each erf's earth-fault current">◔ Curve</button></span></div>${this._stringCurrentRow(h)}`).join('');
  },

  // Older projects set one LV protection device on the minisub. Breakers now
  // belong to strings: copy it onto each string head that has none, once.
  _migrateProtection() {
    let changed = false;
    for (const ms of this.minisubs) {
      if (!ms.protection) continue;
      for (const k of this.kiosks) {
        if (this._stringHead(k) === k && this._minisubOf(k) === ms && !k.protection) { k.protection = ms.protection; changed = true; }
      }
      delete ms.protection; changed = true;
    }
    if (changed && this._markDirty) this._markDirty();
  },
  // The label of the empty option on an erf's Protection picker: what it falls back to.
  _defaultProtectionLabel(k) {
    const d = k.outgoingProtection ? this._protectionDevice({ protection: k.outgoingProtection }) : null;
    if (d) return `Kiosk default · ${d.name}`;
    const inc = this._incomerDevice(k);
    if (inc) return `Incomer · ${inc.name}`;
    const sd = this._protectionDevice(this._stringHead(k));
    return sd ? `String breaker · ${sd.name}` : '— none selected —';
  },
  // The device that protects one erf's service cable and where it came from:
  // the erf's own pick, else the kiosk's default, else null (the engine then
  // falls back to the string breaker).
  _erfDevice(k, e, res) {
    const own = e.protection ? this._protectionDevice({ protection: e.protection }) : null;
    if (own) return { device: own, source: 'erf' };
    const kd = k.outgoingProtection ? this._protectionDevice({ protection: k.outgoingProtection }) : null;
    if (kd) return { device: kd, source: 'kiosk' };
    const inc = this._incomerDevice(k, res);
    if (inc) return { device: inc, source: 'incomer' };
    return { device: null, source: 'string' };
  },

  // ─── Kiosk incomer ───
  // The breaker between a kiosk's line-side busbar (where the string's incoming
  // and onward cables land) and its erf bar. So the string breaker still
  // protects the feeders; the incomer protects this kiosk's bar and is the
  // fallback for a way with no device of its own.
  // k.incomer: '' / absent = none (every project saved before it), 'auto' =
  // the smallest LV MCCB / ACB ≥ factor × the kiosk's OWN current (its erven,
  // custom loads and street lighting — not the string's), 'cb:<id>' /
  // 'fuse:<id>' = picked by hand.
  INCOMER_K: 1.2,
  _incomerFactor() { const f = Number(this.settings && this.settings.incomerFactor); return f > 0 ? f : this.INCOMER_K; },
  _kioskOwnA(k, res = AppState.reticResults) {
    const kr = res && res.kiosks && res.kiosks.find(r => r.kioskId === k.id);
    if (!kr) return null;
    const a = kr.worstPhaseA != null ? kr.worstPhaseA : kr.currentA;
    return a != null && isFinite(Number(a)) ? Number(a) : null;
  },
  _incomerAutoFit(k, res) {
    const a = this._kioskOwnA(k, res);
    return a == null ? null : this._fitBreaker(Math.max(a * this._incomerFactor(), 1));
  },
  _incomerDevice(k, res) {
    const v = k && k.incomer;
    if (!v) return null;
    if (v !== 'auto') return this._protectionDevice({ protection: v });
    const fit = this._incomerAutoFit(k, res === undefined ? AppState.reticResults : res);
    return fit ? this._protectionDevice({ protection: 'cb:' + fit.id }) : null;
  },
  _devRating(dev) {
    const p = (dev && dev.props) || {};
    return dev ? (dev.kind === 'fuse' ? Number(p.rated_current_a) : Number(p.trip_rating_a)) || 0 : 0;
  },
  _incomerOptions(k) {
    const fit = this._incomerAutoFit(k);
    const auto = `<option value="auto"${k.incomer === 'auto' ? ' selected' : ''}>Auto${fit ? ' · ' + escHtml(fit.name) : ''}</option>`;
    // "None" has a blank value, which SearchSelect hides unless it is marked always-shown.
    return this._protectionOptions(k.incomer === 'auto' ? '' : (k.incomer || ''), 'None — no incomer')
      .replace('<option value="">', '<option value="" data-ss-always>').replace('</option>', '</option>' + auto);
  },
  // Opening and clearing time of a device at I amps (the published tolerance
  // band of a breaker; a fuse's pre-arcing time and total clearing ×1.2, as the
  // earth check). Infinity = does not operate.
  _tripBand(dev, I) {
    const p = dev.props || {};
    if (dev.kind === 'fuse') {
      const t = fuseTripTime(Number(p.rated_current_a), I);
      if (t == null || t === Infinity) return { lo: Infinity, hi: Infinity };
      return { lo: t, hi: Math.max(t * 1.2, 0.004) };
    }
    const b = cbTripBand(p, I);
    return { lo: b.tMin, hi: b.tMax };
  },
  // Discrimination of a downstream device under an upstream one from the
  // downstream rating up to iMax: the downstream must clear (top of its band)
  // before the upstream starts to open (bottom of its band) wherever the
  // upstream operates. limitA = the lowest current where that fails.
  _selectivity(up, down, iMax) {
    const lo = Math.max(this._devRating(down) * 1.05, 1);
    if (!(iMax > lo)) return { ok: true, limitA: null };
    const n = 60;
    for (let i = 0; i <= n; i++) {
      const I = lo * Math.pow(iMax / lo, i / n);
      const u = this._tripBand(up, I), d = this._tripBand(down, I);
      if (u.lo === Infinity) continue;
      if (!(d.hi < u.lo)) return { ok: false, limitA: I };
    }
    return { ok: true, limitA: null };
  },
  _fmtKA(a) { return a >= 1000 ? (Math.round(a / 100) / 10) + ' kA' : Math.round(a) + ' A'; },
  // The incomer's checks for one kiosk: load (Ib ≤ In, a fail) and
  // discrimination with the string breaker above and each way below it over the
  // kiosk's fault range (warnings). [{ id, sev, text, fix?, curves? }]
  _incomerChecks(k, res = AppState.reticResults) {
    const inc = this._incomerDevice(k, res);
    const out = [];
    if (!inc) return out;
    const name = k.name || 'Kiosk';
    const ib = this._kioskOwnA(k, res), inA = this._devRating(inc);
    if (ib != null && inA > 0 && ib > inA) {
      const fit = this._fitBreaker(ib * this._incomerFactor());
      out.push({ id: 'load', sev: 'fail', text: `${name}: incomer ${inc.name} carries ${Math.round(ib)} A`, fix: fit ? { protection: 'cb:' + fit.id, label: `Use ${fit.name}` } : null });
    }
    const ek = res && res.earth && (res.earth.kiosks || []).find(r => r.kioskId === k.id);
    const iMax = ek && Number(ek.ik3A) > 0 ? Number(ek.ik3A) : null;
    if (iMax) {
      const head = this._stringHead(k);
      const sb = this._protectionDevice(head);
      if (sb) {
        const s = this._selectivity(sb, inc, iMax);
        if (!s.ok) out.push({ id: 'up', sev: 'warn', curves: head.id, text: `${name}: incomer ${inc.name} and string breaker ${sb.name} are not selective above ${this._fmtKA(s.limitA)} (Ik at the kiosk ${this._fmtKA(iMax)})` });
      }
      const ways = new Map();
      for (const e of k.erfs) {
        const ed = this._erfDevice(k, e, res);
        if (ed.source === 'erf' || ed.source === 'kiosk') ways.set(ed.device.name, ed.device);
      }
      for (const w of ways.values()) {
        const s = this._selectivity(inc, w, iMax);
        if (!s.ok) out.push({ id: 'way:' + w.name, sev: 'warn', curves: this._stringHead(k).id, text: `${name}: way ${w.name} and incomer ${inc.name} are not selective above ${this._fmtKA(s.limitA)}` });
      }
    }
    return out;
  },
  // The kiosk's single line, drawn from its data (nothing stored): the
  // line-side busbar with the string's incoming and onward cables, the
  // incomer, the erf bar and a way per erf. A part focuses its picker.
  _kslOpen: new Set(),
  _kioskSldHtml(k) {
    const open = this._kslOpen.has(k.id);
    const head = `<button type="button" class="retic-btn ksl-toggle" data-action="toggle-ksl" data-kiosk="${escHtml(k.id)}" aria-expanded="${open}">${open ? '▾' : '▸'} Kiosk single line</button>`;
    if (!open) return `<div class="ksl-wrap">${head}</div>`;
    const card = `.kiosk-card[data-kiosk="${CSS.escape(k.id)}"]`;
    const part = (target, cls, html, title) => `<button type="button" class="ksl-dev ${escHtml(cls)}" data-action="ksl-focus" data-target="${escHtml(target)}" title="${escHtml(title)}">${html}</button>`;
    const parent = this.kiosks.find(o => o.id === k.fedFrom);
    const ms = parent ? null : this._minisubOf(k);
    const from = `From ${escHtml(parent ? parent.name || 'kiosk' : (ms && ms.name) || 'minisub')}${k.feederCable ? ' · ' + escHtml(k.feederCable) : ''}${k.feederLength ? ' · ' + Math.round(k.feederLength) + ' m' : ''}`;
    const onward = this.kiosks.filter(o => o.fedFrom === k.id);
    const to = onward.length ? 'To ' + onward.map(o => escHtml(o.name || 'kiosk') + (o.feederCable ? ' · ' + escHtml(o.feederCable) : '')).join(', ') : 'End of the string';
    const sb = this._protectionDevice(this._stringHead(k));
    const inc = this._incomerDevice(k);
    const ib = this._kioskOwnA(k);
    const incHtml = k.incomer
      ? `Incomer<br><span>${inc ? escHtml(inc.name) : 'Auto (after the demand)'}${k.incomer === 'auto' ? ' · Auto' : ''}</span>`
      : 'No incomer<br><span>ways on the string breaker</span>';
    const MAX = 16;
    const ways = k.erfs.slice(0, MAX).map(e => {
      const ed = this._erfDevice(k, e);
      const fallback = ed.source === 'incomer' || ed.source === 'string';
      const lbl = ed.device ? (ed.source === 'incomer' ? 'incomer' : escHtml(ed.device.name)) : 'string';
      return `<div class="ksl-way"><div class="ksl-tick"></div>${part(`${card} select[data-erf="${CSS.escape(e.id)}"][data-field="protection"]`, fallback ? 'ksl-fallback' : '', lbl, `Erf ${e.erfNumber || ''}: ${ed.device ? ed.device.name : 'string breaker'} — click to change`)}<span>Erf ${escHtml(e.erfNumber || '')}</span></div>`;
    }).join('') + (k.erfs.length > MAX ? `<div class="ksl-way ksl-more">+${k.erfs.length - MAX} more</div>` : '');
    return `<div class="ksl-wrap">${head}
      <div class="ksl" role="group" aria-label="Single line of ${escHtml(k.name || 'the kiosk')}">
        <div class="ksl-line"><span class="ksl-in">${from}</span><span class="ksl-out">${to}</span></div>
        <div class="ksl-bar" title="The string's incoming and onward cables land here: a fault on this bar or the onward cable is the string breaker's${sb ? ' (' + escHtml(sb.name) + ')' : ''}.">Line-side busbar${sb ? ` · string breaker ${escHtml(sb.name)}` : ''}</div>
        <div class="ksl-drop"></div>
        ${part(`${card} select[data-field="incomer"]`, k.incomer ? 'ksl-incomer' : 'ksl-fallback', incHtml, 'The incomer — click to change')}
        <div class="ksl-drop"></div>
        <div class="ksl-bar ksl-erfbar">Erf bar${ib != null ? ` · ${Math.round(ib)} A` : ''}</div>
        <div class="ksl-ways">${ways || '<span class="retic-hint">No erven yet</span>'}</div>
      </div></div>`;
  },

  // Set a kiosk's incomer ('' none, 'auto', 'cb:<id>' / 'fuse:<id>'): one undo step. Also used by the plan's kiosk panel.
  setIncomer(kioskId, value) {
    const k = this.kioskById(kioskId);
    if (!k || (k.incomer || '') === (value || '')) return;
    k.incomer = value || '';
    this._snapshot();
    this._markDirty();
    if (this._active) { this.renderKiosks(); this.recompute(); }
    else if (this.computeInBackground) this.computeInBackground();
  },
  // The incomer's status under its picker in the kiosk card (results arrive after the render).
  updateIncomers() {
    const cells = this._cells('data-incomer-kiosk');
    if (!cells.size) return;
    for (const k of this.kiosks) {
      const c = cells.get(k.id);
      if (!c) continue;
      const fit = this._incomerAutoFit(k);
      const ao = c.parentElement && c.parentElement.querySelector('option[value="auto"]');
      if (ao) { ao.textContent = 'Auto' + (fit ? ' · ' + fit.name : ''); const ss = ao.parentElement._ss; if (ss && ss.refresh) ss.refresh(); }
      const inc = this._incomerDevice(k);
      if (!k.incomer) { this._setHtml(c, '<span class="retic-hint">No incomer: the ways fall back to the string breaker.</span>'); continue; }
      if (!inc) { this._setHtml(c, '<span class="retic-hint">Auto: sized after the demand is calculated.</span>'); continue; }
      const ib = this._kioskOwnA(k), inA = this._devRating(inc);
      const checks = this._incomerChecks(k);
      const bits = [];
      if (ib != null && inA > 0) {
        const load = checks.find(x => x.id === 'load');
        bits.push(this._earthPill(load ? 'fail' : 'pass', `${Math.round(ib)} A of ${Math.round(inA)} A`, `The kiosk's own design current (its erven, custom loads and street lighting) against the incomer's rating.${k.incomer === 'auto' ? ` Auto: the smallest breaker ≥ ${this._incomerFactor()} × that current.` : ''}`));
        if (load && load.fix) bits.push(`<button type="button" class="retic-btn" data-action="use-incomer" data-kiosk="${escHtml(k.id)}" data-protection="${escHtml(load.fix.protection)}">${escHtml(load.fix.label)}</button>`);
      }
      const disc = checks.filter(x => x.sev === 'warn');
      const earth = AppState.reticResults && AppState.reticResults.earth;
      if (disc.length) {
        bits.push(this._earthPill('info', `not selective (${disc.length})`, disc.map(x => x.text).join('\n')));
        bits.push(`<button type="button" class="retic-btn ms-curve" data-action="string-tcc" data-kiosk="${escHtml(this._stringHead(k).id)}" title="The string's curves with this incomer">◔ Curves</button>`);
      } else if (earth) bits.push(this._earthPill('pass', 'selective', 'Clears before the string breaker, and every way clears before it, up to the fault level at the kiosk.'));
      this._setHtml(c, bits.join(' '));
    }
  },
  _earthingOf(k) { const ms = this._minisubOf(k); return (ms && ms.earthing) || 'TN-S'; },

  // Every LV cable in the one library, Cu and Al, any construction. "Assumed"
  // = Table 54.7 size in the phase conductor's metal.
  _earthCableOptions(selected) {
    // Earth conductors first (Cu and Al); any other LV cable stays selectable
    // (e.g. a core or the armour of a multicore) below them.
    const groups = [{ label: 'Earth conductors', test: (c) => c.construction === 'earth' },
      ...CableLib.CONSTRUCTIONS.filter(k => k.id !== 'earth').map(k => ({ label: k.label, test: (c) => c.construction === k.id }))];
    return CableLib.options(selected, { filter: (c) => !CableLib.isMV(c), groups })
      .replace('<option value="">— select —</option>', '<option value="">— assumed (Table 54.7) —</option>');
  },

  _cableDict(name) {
    const c = name ? CableLib.byName(name) : null;
    if (!c) return null;
    CableLib.normalize(c);
    return { name: c.name, size_mm2: c.size_mm2, conductor: c.conductor, insulation: c.insulation, r_per_km: c.r_per_km, x_per_km: c.x_per_km };
  },

  // The payload of the earth-fault loop check. `src` = { minisubs, kiosks, res } lets another workspace (the Auto layout) check its
  // proposed network with exactly this code; without it Demand's own network and results are used.
  _earthPayload(src) {
    if (!src) this._migrateProtection();
    const minisubs = src ? src.minisubs : this.minisubs, kiosks = src ? src.kiosks : this.kiosks;
    const res = src ? src.res : AppState.reticResults;
    const msRes = {};
    if (res && res.minisubs) for (const m of res.minisubs) msRes[m.minisubId] = m;
    return {
      settings: { u0: 230, disconnectTimeS: 5 },
      minisubs: minisubs.map(ms => {
        const r = msRes[ms.id];
        const tx = this._minisubTx(ms, r ? r.totalKVA : 0);
        const e = tx && tx.entry;
        return {
          id: ms.id, name: ms.name, earthing: ms.earthing || 'TN-S',
          tx: e ? { kva: tx.kva, zPercent: e.z_percent, xrRatio: e.x_r_ratio, vLvKv: e.voltage_lv_kv } : null,
          device: null,
          // Bulk LV erven fed straight off its LV board (site plan): their cable's loop from the transformer.
          direct: (!src && typeof PlanMvErf !== 'undefined' ? PlanMvErf.bulkList().filter(b => b.row === ms.id) : []).map(b => ({
            id: b.erf.id, name: PlanMvErf.erfLabel(b.erf),
            device: this._protectionDevice({ protection: b.protection }),
            cable: this._cableDict(b.cable), earth: this._cableDict(b.earth), lengthM: b.len ? +b.len.m.toFixed(1) : 0,
          })),
        };
      }),
      kiosks: kiosks.map(k => ({
        id: k.id, name: k.name, fedFrom: k.fedFrom || 'source',
        device: this._stringHead(k, kiosks) === k ? this._protectionDevice(k) : null,   // one breaker per string, on its head
        feeder: { cable: this._cableDict(k.feederCable), earth: this._cableDict(k.feederEarth), lengthM: Number(k.feederLength) || 0 },
        erfs: k.erfs.map(e => {
          const ed = this._erfDevice(k, e, res);
          return {
            id: e.id, erfNumber: e.erfNumber,
            device: ed.device, deviceSource: ed.source,        // the erf's own way, the kiosk default, the incomer; null → string breaker
            service: { cable: this._cableDict(e.cableType), earth: this._cableDict(e.earthCable), lengthM: Number(e.length) || 0 },
          };
        }),
      })),
    };
  },

  // Motor starting check: the static Motor Starting criteria for every custom
  // motor load fed from a mini-sub or kiosk (results on reticResults.motorStart).
  _motorPayload() {
    const res = AppState.reticResults;
    const msRes = {};
    if (res && res.minisubs) for (const m of res.minisubs) msRes[m.minisubId] = m;
    return {
      settings: { frequency: AppState.frequency || 50 },
      minisubs: this.minisubs.map(ms => {
        const r = msRes[ms.id];
        const tx = this._minisubTx(ms, r ? r.totalKVA : 0);
        const e = tx && tx.entry;
        return { id: ms.id, name: ms.name, tx: e ? { kva: tx.kva, zPercent: e.z_percent, xrRatio: e.x_r_ratio, vLvKv: e.voltage_lv_kv } : null };
      }),
      kiosks: this.kiosks.map(k => ({
        id: k.id, name: k.name, fedFrom: k.fedFrom || 'source', hasConsumers: k.erfs.length > 0,
        feeder: { cable: this._cableDict(k.feederCable), lengthM: Number(k.feederLength) || 0 },
      })),
      motors: PlanLoads.motorsForDemand().map(m => ({ ...m, cable: this._cableDict(m.cableType) })),
    };
  },
  async _doMotorStart() {
    if (typeof PlanLoads === 'undefined' || !AppState.reticResults) return;
    const body = this._motorPayload();
    const stamp = this._motorStamp = (this._motorStamp || 0) + 1;
    if (!body.motors.length) { if (AppState.reticResults.motorStart) { delete AppState.reticResults.motorStart; this._summarySoon(); } return; }
    try {
      const r = await API.runReticMotorStart(body);
      if (stamp !== this._motorStamp || !AppState.reticResults) return;
      AppState.reticResults.motorStart = r;
      this.updateLoadChecks();
      this._summarySoon();
    } catch (err) {
      console.error('Motor starting check failed:', err);
    }
  },
  _motorSummaryHtml() {
    const r = AppState.reticResults && AppState.reticResults.motorStart;
    if (!r || !r.motors || !r.motors.length) return '';
    const rows = r.motors.map(m => {
      const txt = { pass: 'Pass', warning: 'Warning', fail: 'Fail' }[m.status] || 'To complete';
      const detail = m.status === 'info' ? m.note
        : `${m.startingMethod}: ${m.startCurrentA} A, terminal ${m.terminalVoltagePu} p.u., dip ${m.maxDipPct}%${m.torqueOk === false ? ', torque short' : ''}` + (m.issues.length ? '\n' + m.issues.join('\n') : '');
      return `<div class="summary-row"><span class="k" title="${escHtml(detail || '')}">${escHtml(m.name)}${m.supplyName ? ' · ' + escHtml(m.supplyName) : ''}</span><span class="v">${this._earthPill(m.status === 'warning' ? 'info' : m.status, txt, detail || '')}</span></div>`;
    }).join('');
    return `<div class="summary-block">
      <h3>Motor Starting</h3>
      ${rows}
      <details class="earth-basis"><summary>Basis</summary><p>${escHtml(r.basis || '')}</p></details>
    </div>`;
  },

  async _doEarth() {
    const bulk = typeof PlanMvErf !== 'undefined' && PlanMvErf.bulkList().some(b => b.row);
    if ((!this.kiosks.length && !bulk) || !AppState.reticResults) return;
    const stamp = this._earthStamp = (this._earthStamp || 0) + 1;
    try {
      const r = await API.runReticEarth(this._earthPayload());
      if (stamp !== this._earthStamp || !AppState.reticResults) return;      // a newer run superseded this one
      AppState.reticResults.earth = r;
      this.updateEarth();
      this._summarySoon();
      if (typeof PlanMarkup !== 'undefined' && PlanMarkup.refreshProps) PlanMarkup.refreshProps();
    } catch (err) {
      console.error('Earth check failed:', err);
    }
  },

  _earthPill(status, text, title) {
    const cls = status === 'pass' ? 'pass' : status === 'fail' ? 'fail' : 'info';
    const mark = status === 'pass' ? '✓' : status === 'fail' ? '✗' : '•';
    return `<span class="status-pill ${escHtml(cls)}" title="${escHtml(title || '')}">${mark} ${escHtml(text)}</span>`;
  },

  _earthText(item) {
    if (!item || !item.loop) return '—';
    const l = item.loop, e = item.ecc;
    const parts = [];
    if (l.zsOhm != null) parts.push(`Zs ${l.zsOhm} Ω`);
    if (l.tS != null) parts.push(l.tS < 10 ? `${l.tS.toFixed(2)} s` : l.tS < 100 ? `${l.tS.toFixed(0)} s` : '>100 s');
    else if (l.status === 'fail') parts.push('no trip');
    return parts.join(' · ') || (e ? '' : 'n/a');
  },

  _earthTip(item) {
    const l = item.loop || {}, e = item.ecc || {};
    const by = l.device ? `Protected by ${l.device} (${l.deviceSource === 'erf' ? "this erf's own" : l.deviceSource === 'kiosk' ? "the kiosk's default" : l.deviceSource === 'incomer' ? "the kiosk's incomer" : 'the string breaker'}).` : '';
    return [by, l.note, e.note].filter(Boolean).join('\n');
  },

  _earthStatus(item) {
    const order = { pass: 0, info: 1, fail: 2 };
    const a = (item.loop || {}).status || 'info', b = (item.ecc || {}).status;
    return b && order[b] > order[a] ? b : a;
  },

  updateEarth() {
    this.updateIncomers();
    this._paintEarth();
  },
  // The earth-fault cells (feeder + each erf) and the open erf panels, which carry the earth working too.
  _paintEarth() {
    const earth = AppState.reticResults && AppState.reticResults.earth;
    if (!earth) return;
    const kCells = this._cells('data-earth-kiosk'), eCells = this._cells('data-earth-erf');
    for (const k of earth.kiosks) {
      const kc = kCells.get(k.kioskId);
      if (kc) this._setHtml(kc, this._earthPill(this._earthStatus(k), this._earthText(k), this._earthTip(k)));
      for (const e of k.erfs) {
        const c = eCells.get(e.erfId);
        if (!c) continue;
        const st = this._earthStatus(e);
        const open = this._calcOpen.has('e:' + e.erfId);
        this._setHtml(c, `<button type="button" class="calc-link" data-action="toggle-calc" data-calc="e:${escHtml(e.erfId)}" aria-expanded="${open}" title="${escHtml(this._earthTip(e))}">${this._earthPill(st, this._earthText(e))} <span class="calc-caret">${open ? '▴' : '▾'}</span></button>`);
      }
    }
    this._fillOpenCalcs('e:');     // the expandable panel carries the earth working too
    if (typeof PlanMvErf !== 'undefined') for (const b of PlanMvErf.bulkList()) {      // bulk LV erven's cables (Fed directly from)
      const c = document.querySelector(`[data-earth-direct="${CSS.escape(b.erf.id)}"]`);
      if (c) this._setHtml(c, this._bulkCheckHtml(b));
    }
    if (typeof Issues !== 'undefined' && Issues.refresh) try { Issues.refresh(); } catch (_) { /* not ready */ }
  },

  // Working for one erf, appended to its Service VD panel.
  _erfEarthHtml(erfId) {
    const earth = AppState.reticResults && AppState.reticResults.earth;
    if (!earth) return '';
    const item = this._earthByErf(earth).get(erfId);
    if (!item) return '';
    const l = item.loop || {}, e = item.ecc;
    const f = (n, d = 2) => n == null ? '—' : this._fmt(n, d);
    const rows = [];
    if (l.zsOhm != null) {
      rows.push({ cls: 'calc-leg', cells: ['Earth-fault loop', 'Ze (transformer) + Σ (R1 + R2 + jX1)·L back to the minisub', `Zs ${f(l.zsOhm, 3)} Ω`] });
      rows.push(['Fault current', `c<sub>min</sub>·U<sub>0</sub> / Zs = 0.95·230 / ${f(l.zsOhm, 3)}`, `${f(l.ifA, 0)} A`]);
      if (l.tS != null || l.status === 'fail') rows.push(['Clearing time', `${l.device || 'string breaker'} at ${f(l.ifA, 0)} A`, l.tS != null ? `${f(l.tS, 3)} s` : 'does not clear']);
      if (l.zsMaxOhm != null) rows.push({ cls: 'calc-total ' + (l.status === 'pass' ? 'vd-ok' : l.status === 'fail' ? 'vd-fail' : ''), cells: ['Disconnection', `${l.note || ''} Zs max for ${l.tAllowS} s = ${f(l.zsMaxOhm, 3)} Ω`, l.status === 'pass' ? 'pass' : l.status === 'fail' ? 'FAIL' : '—'] });
    } else rows.push({ cls: 'calc-warn', cells: ['Earth fault', escHtml(l.note || ''), ''] });
    if (e && e.pen) {
      rows.push(['Earth return', 'PEN: the cable\'s neutral carries earth-fault current (no separate earth conductor)', 'PEN']);
      rows.push({ cls: 'calc-note-row', cells: ['PEN conductor', escHtml(e.note || ''), e.status === 'pass' ? 'pass' : 'FAIL'] });
    } else if (e) {
      const src = e.assumed ? `assumed ${e.sizeMm2} mm² ${e.metal}` : `${e.sizeMm2} mm² ${e.metal}`;
      rows.push(['Earth conductor', src, e.status === 'pass' ? 'pass' : e.status === 'fail' ? 'FAIL' : 'info']);
      rows.push(['Table 54.7', `minimum for the service phase conductor in ${e.metal}`, e.tableMm2 != null ? `${e.tableMm2} mm²` : '—']);
      if (e.adiabaticMm2 != null) rows.push(['Adiabatic §543.1.2', `√(I²t)/k = √(${f(e.adiabaticI, 0)}²·${f(e.adiabaticT, 3)}) / ${e.k}`, `${e.adiabaticMm2} mm²`]);
      rows.push({ cls: 'calc-note-row', cells: ['Result', escHtml(e.note || ''), ''] });
    }
    return '<div class="calc-sub">Earth fault &amp; ECC</div>' + this._calcTable(rows);
  },

  // Summary-panel block: counts, then every item that failed or is incomplete.
  _earthSummaryHtml() {
    const earth = AppState.reticResults && AppState.reticResults.earth;
    if (!earth) return '';
    const c = earth.counts || {};
    const fails = [];
    for (const k of earth.kiosks) {
      const add = (label, item) => { if (this._earthStatus(item) === 'fail') fails.push({ label, tip: this._earthTip(item) }); };
      add(`${k.name || 'Kiosk'} feeder`, k);
      for (const e of k.erfs) add(`${k.name || 'Kiosk'} · erf ${e.erfNumber || ''}`, e);
    }
    const rows = fails.slice(0, 30).map(i => `<div class="summary-row"><span class="k" title="${escHtml(i.tip)}">${escHtml(i.label)}</span><span class="v">${this._earthPill('fail', 'Fail', i.tip)}</span></div>`).join('');
    const todo = c.info ? `<div class="retic-hint">${c.info} check${c.info === 1 ? '' : 's'} still to complete — choose each string's breaker and enter each cable and length.</div>` : '';
    return `<div class="summary-block">
      <h3>Earth Fault &amp; ECC</h3>
      <div class="summary-row"><span class="k">Checks</span><span class="v">${c.pass || 0} pass · ${c.fail || 0} fail · ${c.info || 0} to complete</span></div>
      ${rows || (c.info ? '' : '<div class="retic-empty">All checks pass.</div>')}
      ${fails.length > 30 ? `<div class="retic-hint">…and ${fails.length - 30} more.</div>` : ''}
      ${todo}
      <details class="earth-basis"><summary>Basis</summary>${(earth.basis || []).map(b => `<p>${escHtml(b)}</p>`).join('')}</details>
    </div>`;
  },

  // Called by AppState.reset()/fromJSON() whenever the project (and with it
  // AppState.reticulation) is replaced: drop the local undo history so Undo
  // can't restore a previous project's reticulation, and refresh the view.
  onProjectChanged() {
    this._undoStack = [];
    this._undoNames = [];
    this._undoIndex = -1;
    this._snapshot(); // new baseline
    if (this._active) {
      this.render();
      this.recompute();
    }
  },

  // ─── Local undo/redo (reticulation only) ───
  _snapshot() {
    const snap = JSON.stringify(this.state);
    if (this._undoStack[this._undoIndex] === snap) return; // no actual change
    const prev = this._undoStack[this._undoIndex];
    const name = prev !== undefined && snap.length < 3e6 ? UndoNames.demand(prev, snap) : '';
    if (this._undoIndex < this._undoStack.length - 1) {
      this._undoStack.splice(this._undoIndex + 1);
    }
    this._undoNames = (this._undoNames || []).slice(0, this._undoIndex + 1);
    this._undoStack.push(snap);
    this._undoNames.push(name);
    if (this._undoStack.length > 50) { this._undoStack.shift(); this._undoNames.shift(); if (typeof ProjectHistory !== 'undefined') ProjectHistory.shift('retic', 1); }
    this._undoIndex = this._undoStack.length - 1;
    if (typeof ProjectHistory !== 'undefined') ProjectHistory.record('retic', this._undoIndex, name);
    this._syncUndoUi();
  },
  _undoNames: [],
  undoLabel() { return this._undoIndex > 0 ? (this._undoNames[this._undoIndex] || '') : ''; },
  redoLabel() { return this._undoIndex < this._undoStack.length - 1 ? (this._undoNames[this._undoIndex + 1] || '') : ''; },
  _syncUndoUi() {
    document.querySelectorAll('#retic-workspace [data-action="undo"]').forEach(b => { b.title = UndoNames.title('Undo', this.undoLabel(), 'Ctrl+Z'); });
    document.querySelectorAll('#retic-workspace [data-action="redo"]').forEach(b => { b.title = UndoNames.title('Redo', this.redoLabel(), 'Ctrl+Shift+Z'); });
  },

  undo() {
    if (this._undoIndex <= 0) return;
    if (typeof ProjectHistory !== 'undefined' && ProjectHistory.intercept('undo', 'retic')) return;
    const what = this.undoLabel();
    this._undoIndex--;
    this._restore(this._undoStack[this._undoIndex]);
    this._syncUndoUi();
    const el = document.getElementById('status-info'); if (el && what) el.textContent = 'Undid: ' + what;
  },

  redo() {
    if (this._undoIndex >= this._undoStack.length - 1) return;
    if (typeof ProjectHistory !== 'undefined' && ProjectHistory.intercept('redo', 'retic')) return;
    this._undoIndex++;
    this._restore(this._undoStack[this._undoIndex]);
    this._syncUndoUi();
    const w = this._undoNames[this._undoIndex];
    const el = document.getElementById('status-info'); if (el && w) el.textContent = 'Redid: ' + w;
  },

  _restore(json) {
    AppState.reticulation = JSON.parse(json);
    this._markDirty();
    this.render();
    this.recompute();
  },

  // ─── Report export (delegates to ReticReport if present) ───
  exportReport() {
    if (typeof ReticReport !== 'undefined' && ReticReport.export) {
      ReticReport.export();
    } else {
      UI.alert('Report export is not available.');
    }
  },
};
