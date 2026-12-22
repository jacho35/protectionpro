// ─── PlanMvErf — erven supplied at MV (a factory, mall or school with its own minisubs) ───
// An erf's Supply is `props.supply`: '' / 'lv' = LV service from a kiosk (the default, today's behaviour) or 'mv' =
// it takes supply at MV and the minisubs that stand on it carry its load. The link is stored once, on the minisub
// plan element: `props.servesErf` = the erf element's id. The erf holds its notified maximum demand `props.nmdKva`
// (kVA) and its metering point `props.metering` ('' = MV at the first RMU on the erf, else LV; 'rmu:<id>'; 'lv').
// The NMD is shared between the erf's minisubs by transformer rating (a minisub left on Auto weighs the mean of
// the others, or all equally when none is picked) and goes to Demand as each minisub's `mvCustomerKVA`: a fixed,
// undiversified load added to whatever kiosks it also feeds (backend admd.py).
// An MV erf has no kiosk erf row, no service cable, and Auto layout's LV cables go round it.
// Supply 'bulk' (bulk LV): one cable straight off a minisub's LV board. The minisub is the one a drawn LV cable
// joins to the erf, else `props.fedFrom`; the cable is the drawn one's `cableType`, else `props.cableType`, with
// `props.earthCable` and `props.protection` (its way on the minisub's board, '' = the minisub's device). Its NMD
// goes to Demand as the minisub's `bulkLvKVA` (fixed, undiversified; backend admd.py), the cable is a row in
// Demand's "Fed directly from <minisub>" block with its volt drop and earth-fault loop (retic_earth.py `direct`).
const PlanMvErf = {
  // ── Reading the plan ──
  _pm() { return AppState.planMarkup; },
  isRetic() { const pm = this._pm(); return !!pm && ((pm.settings && pm.settings.domain) || 'retic') === 'retic'; },
  isMv(el) { return !!(el && el.type === 'erf' && el.props && el.props.supply === 'mv'); },
  isBulk(el) { return !!(el && el.type === 'erf' && el.props && el.props.supply === 'bulk'); },
  noKiosk(el) { return this.isMv(el) || this.isBulk(el); },
  supplyOf(el) { return this.isMv(el) ? 'mv' : this.isBulk(el) ? 'bulk' : 'lv'; },
  erfLabel(el) { const n = String((el && el.name) || '').trim(); return n ? (/^erf\b/i.test(n) ? n : 'Erf ' + n) : 'Erf'; },
  _el(id) { return (this._pm().elements || []).find(e => e.id === id) || null; },
  minisubsOf(erf, elements) {
    return (elements || this._pm().elements || []).filter(e => e.type === 'minisub' && e.props && e.props.servesErf === erf.id);
  },
  erfOf(ms) { const id = ms && ms.props && ms.props.servesErf; const e = id ? this._el(id) : null; return e && e.type === 'erf' ? e : null; },
  pip(pt, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const a = poly[i], b = poly[j];
      if ((a.y > pt.y) !== (b.y > pt.y) && pt.x < (b.x - a.x) * (pt.y - a.y) / (b.y - a.y) + a.x) inside = !inside;
    }
    return inside;
  },
  hasBoundary(erf) { return Array.isArray(erf.boundary) && erf.boundary.length >= 3; },
  inside(erf, pt) { return this.hasBoundary(erf) && this.pip(pt, erf.boundary); },
  // The erf a point stands in (the smallest boundary round it).
  erfAt(pt, elements) {
    const list = (elements || this._pm().elements || []).filter(e => e.type === 'erf' && this.inside(e, pt));
    if (!list.length) return null;
    const area = (b) => { let a = 0; for (let i = 0, j = b.length - 1; i < b.length; j = i++) a += (b[j].x + b[i].x) * (b[j].y - b[i].y); return Math.abs(a / 2); };
    return list.sort((a, b) => area(a.boundary) - area(b.boundary))[0];
  },
  // The erf under a click: inside its boundary, else its point within `tol`.
  erfNear(pt, tol) {
    const a = this.erfAt(pt); if (a) return a;
    let best = null, bd = tol;
    for (const e of this._pm().elements) if (e.type === 'erf') { const d = Math.hypot(e.x - pt.x, e.y - pt.y); if (d < bd) { bd = d; best = e; } }
    return best;
  },
  // Minisubs that stand inside the erf but supply no erf (offered as "Assign").
  strays(erf) {
    return this._pm().elements.filter(e => e.type === 'minisub' && !(e.props && e.props.servesErf) && this.inside(erf, e));
  },
  rmusOn(erf) { return this._pm().elements.filter(e => e.type === 'rmu' && this.inside(erf, e)); },

  // ── The NMD share (pure: ratings in, shares out) ──
  // items: [{ id, kva (picked rating) | null }] → { [id]: { share kVA, weight, frac } }
  shareOut(nmd, items) {
    const known = items.filter(i => i.kva > 0), mean = known.length ? known.reduce((a, i) => a + i.kva, 0) / known.length : 1;
    const w = items.map(i => (i.kva > 0 ? i.kva : mean)), tot = w.reduce((a, b) => a + b, 0) || 1, out = {};
    items.forEach((i, k) => { out[i.id] = { weight: w[k], frac: w[k] / tot, share: +(nmd * w[k] / tot).toFixed(2), auto: !(i.kva > 0) }; });
    return out;
  },
  _row(ms) { const R = AppState.reticulation; return ms && ms.reticId && R ? R.minisubs.find(m => m.id === ms.reticId) || null : null; },
  // The picked transformer rating of a minisub (null on Auto: it is sized from the demand this share is part of).
  _pickedKva(ms) {
    const row = this._row(ms); if (!row || !row.txTypeId || typeof Retic === 'undefined' || !Retic._txOptions) return null;
    const o = Retic._txOptions().find(x => x.id === row.txTypeId); return o ? o.kva : null;
  },
  // The rating it has now (picked, or Auto from the last Demand run).
  _ratedKva(ms) {
    const row = this._row(ms); if (!row || typeof Retic === 'undefined' || !Retic._minisubTx) return null;
    const res = AppState.reticResults, r = res && res.minisubs && res.minisubs.find(x => x.minisubId === row.id);
    const tx = Retic._minisubTx(row, r ? r.totalKVA : 0); return tx ? tx.kva : null;
  },
  nmd(erf) { const v = Number(erf && erf.props && erf.props.nmdKva); return v > 0 ? v : 0; },
  shares(erf) {
    const mss = this.minisubsOf(erf);
    return { mss, by: this.shareOut(this.nmd(erf), mss.map(m => ({ id: m.id, kva: this._pickedKva(m) }))) };
  },
  installed(erf) { let t = 0, k = false; for (const m of this.minisubsOf(erf)) { const v = this._ratedKva(m); if (v > 0) { t += v; k = true; } } return k ? t : null; },

  // ── Demand: each minisub row's share of its MV erf's NMD (like PlanLoads.demandByRow) ──
  demandByRow() {
    const out = {};
    if (!this.isRetic()) return out;
    for (const erf of this._pm().elements) {
      if (!this.isMv(erf) || !this.nmd(erf)) continue;
      const { mss, by } = this.shares(erf);
      for (const m of mss) if (m.reticId) out[m.reticId] = { kva: by[m.id].share, erfId: erf.id, erf: this.erfLabel(erf), nmd: this.nmd(erf), frac: by[m.id].frac, n: mss.length, auto: by[m.id].auto };
    }
    return out;
  },

  // ── Bulk LV: one cable straight off a minisub ──
  // The LV cable drawn between the erf and a minisub (the one it is fed from first): { route, ms } or null.
  bulkDrawn(erf) {
    let best = null;
    for (const r of this._pm().routes || []) {
      if (r.type !== 'lv' && r.type !== 'service') continue;
      const o = r.fromId === erf.id ? r.toId : r.toId === erf.id ? r.fromId : null, s = o && this._el(o);
      if (!s || s.type !== 'minisub') continue;
      if (erf.props && erf.props.fedFrom === s.id) return { route: r, ms: s };
      if (!best) best = { route: r, ms: s };
    }
    return best;
  },
  bulkSource(erf) {
    const d = this.bulkDrawn(erf); if (d) return d.ms;
    const e = erf && erf.props && erf.props.fedFrom ? this._el(erf.props.fedFrom) : null;
    return e && e.type === 'minisub' ? e : null;
  },
  bulkCable(erf) { const d = this.bulkDrawn(erf); return (d && d.route.cableType) || (erf.props && erf.props.cableType) || ''; },
  // Run length (m): the drawn cable, else the straight line from the minisub (needs the plan's scale), else typed.
  bulkLength(erf) {
    const f = typeof PlanEngine !== 'undefined' ? PlanEngine.factor() : null, d = this.bulkDrawn(erf), s = this.bulkSource(erf);
    if (f && d) return { m: AppState.planRoutePx(d.route) * f, from: 'drawn' };
    if (f && s) return { m: Math.hypot(s.x - erf.x, s.y - erf.y) * f, from: 'straight' };
    const t = Number(erf.props && erf.props.lengthM);
    return t > 0 ? { m: t, from: 'typed' } : null;
  },
  minisubsByDistance(erf) {
    return this._pm().elements.filter(e => e.type === 'minisub').sort((a, b) => Math.hypot(a.x - erf.x, a.y - erf.y) - Math.hypot(b.x - erf.x, b.y - erf.y));
  },
  // Every bulk LV erf with its figures: [{ erf, ms, row (minisub Demand row id), nmd, amps, cable, earth, protection, len }].
  bulkList() {
    if (!this.isRetic()) return [];
    return this._pm().elements.filter(e => this.isBulk(e)).map(erf => {
      const ms = this.bulkSource(erf), nmd = this.nmd(erf), len = this.bulkLength(erf);
      return { erf, ms, row: ms && ms.reticId || null, nmd, amps: nmd * 1000 / (Math.sqrt(3) * 400), cable: this.bulkCable(erf),
        earth: (erf.props && erf.props.earthCable) || '', protection: (erf.props && erf.props.protection) || '', len };
    });
  },
  // Per minisub Demand row: { rowId: { kva, items: [bulkList entries] } }.
  bulkByRow() {
    const out = {};
    for (const b of this.bulkList()) {
      if (!b.row || !(b.nmd > 0)) continue;
      const r = out[b.row] || (out[b.row] = { kva: 0, items: [] });
      r.kva += b.nmd; r.items.push(b);
    }
    return out;
  },
  // Volt drop on the cable at the NMD (Retic's own VD: R·cosφ + X·sinφ, pf 0.95) against the feeder limit.
  bulkVd(b) {
    if (typeof Retic === 'undefined' || !b.cable || !b.len || !(b.amps > 0)) return null;
    const vd = Retic._vdPercent(b.cable, b.amps, b.len.m, true);
    const lim = Number(Retic.settings && Retic.settings.maxFeederVD) || 7;
    return vd == null ? null : { vd, lim, ok: vd <= lim };
  },
  bulkEarth(erf) {
    const ea = AppState.reticResults && AppState.reticResults.earth;
    for (const m of (ea && ea.minisubs) || []) for (const d of m.direct || []) if (d.id === erf.id) return d;
    return null;
  },

  // ── Changing it ──
  _commit() { PlanMvNet && PlanMvNet.invalidate && PlanMvNet.invalidate(); PlanMarkup.snapshot(); PlanMarkup.markDirty(); PlanMarkup.refreshProps(); PlanEngine.requestDraw({ fg: true }); this._kickDemand(); },
  _kickDemand() { if (typeof Retic !== 'undefined' && Retic.computeInBackground) try { Retic.computeInBackground(); } catch (_) { /* Demand not ready */ } },
  // Supply MV: its kiosk row and service cable go (an MV customer has neither), the minisubs standing on it are assigned.
  setSupply(erf, supply) {
    erf.props = erf.props || {};
    if (this.supplyOf(erf) === supply) return;
    const mss = this.minisubsOf(erf);
    for (const m of mss) delete m.props.servesErf;          // leaving MV: its minisubs no longer supply it
    const lostMs = mss.length ? `; ${mss.map(m => m.name).join(', ')} no longer suppl${mss.length === 1 ? 'ies' : 'y'} it` : '';
    if (supply !== 'mv' && supply !== 'bulk') {
      delete erf.props.supply; delete erf.props.fedFrom;
      this._commit();
      UI.toast(`${this.erfLabel(erf)} takes an LV service again${lostMs}. Draw its service cable from a kiosk. Undo (Ctrl+Z) puts it back.`, 'info', 6000);
      return;
    }
    erf.props.supply = supply;
    delete erf.props.unserviced;
    const pm = this._pm(), R = AppState.reticulation;
    const before = pm.routes.length;
    // A kiosk's service cable goes (a cable from a minisub is a bulk LV erf's own supply and stays).
    const kioskEnd = r => { const o = this._el(r.fromId === erf.id ? r.toId : r.fromId); return !o || o.type !== 'minisub'; };
    pm.routes = pm.routes.filter(r => !((r.fromId === erf.id || r.toId === erf.id) && r.type === 'service' && kioskEnd(r)));
    const cut = before - pm.routes.length;
    let row = 0;
    if (erf.reticId && R && Array.isArray(R.kiosks)) for (const k of R.kiosks) {
      const i = (k.erfs || []).findIndex(e => e.id === erf.reticId);
      if (i >= 0) { k.erfs.splice(i, 1); row++; break; }
    }
    erf.reticId = null;
    if (supply === 'bulk') {
      let ms = this.bulkSource(erf);
      if (!ms) { ms = this.minisubsByDistance(erf)[0] || null; if (ms) erf.props.fedFrom = ms.id; }
      if (row && typeof Retic !== 'undefined' && Retic.render) try { Retic.render(); } catch (_) { /* Demand not open */ }
      this._commit();
      const bits = [ms ? `fed from ${ms.name || 'the nearest minisub'}${this.bulkDrawn(erf) ? ' (the cable drawn to it)' : ' (the nearest: change it in Fed from)'}` : 'no minisub to feed it yet'];
      if (cut) bits.push('its kiosk service cable removed');
      if (row) bits.push('its kiosk erf row removed');
      UI.toast(`${this.erfLabel(erf)} takes a bulk LV supply: ${bits.join(', ')}${lostMs}. Undo (Ctrl+Z) puts it back.`, 'success', 7000);
      return;
    }
    delete erf.props.fedFrom;
    const took = this.strays(erf);
    for (const m of took) { m.props = m.props || {}; m.props.servesErf = erf.id; }
    if (row && typeof Retic !== 'undefined' && Retic.render) try { Retic.render(); } catch (_) { /* Demand not open */ }
    this._commit();
    const bits = [];
    if (took.length) bits.push(`${took.map(m => m.name).join(', ')} on it now suppl${took.length === 1 ? 'ies' : 'y'} it`);
    if (cut) bits.push(`its service cable removed`);
    if (row) bits.push(`its kiosk erf row removed`);
    UI.toast(`${this.erfLabel(erf)} takes supply at MV${bits.length ? ': ' + bits.join(', ') : ''}. ${took.length ? '' : 'Assign its minisubs (pick on plan). '}Undo (Ctrl+Z) puts it back.`, 'success', 7000);
  },
  async assign(ms, erf, quiet) {
    if (!ms || !erf || ms.type !== 'minisub') return false;
    const cur = this.erfOf(ms);
    if (cur && cur.id === erf.id) return false;
    if (cur && !(await UI.confirm(`${ms.name || 'This minisub'} supplies ${this.erfLabel(cur)}. Move it to ${this.erfLabel(erf)}?`, { okText: 'Move it' }))) return false;
    if (!this.isMv(erf)) { erf.props = erf.props || {}; erf.props.supply = 'mv'; }
    ms.props = ms.props || {}; ms.props.servesErf = erf.id;
    this._commit();
    if (!quiet) this._actionToast(`${ms.name || 'Minisub'} now supplies ${this.erfLabel(erf)}.`, 'Undo', () => { delete ms.props.servesErf; if (cur) ms.props.servesErf = cur.id; this._commit(); });
    return true;
  },
  // Bulk LV: the minisub it is fed from. A drawn cable sets it; the choice then moves to the other end of that cable.
  setBulkSource(erf, ms) {
    if (!erf || !ms || ms.type !== 'minisub') return;
    const d = this.bulkDrawn(erf);
    if (d && d.ms !== ms) { UI.toast(`${this.erfLabel(erf)} is fed by the cable drawn from ${d.ms.name || 'a minisub'}: redraw that cable to change it.`, 'info', 5000); return; }
    erf.props = erf.props || {};
    if (!this.isBulk(erf)) erf.props.supply = 'bulk';
    erf.props.fedFrom = ms.id;
    this._commit();
  },
  unassign(ms) { if (!ms || !ms.props || !ms.props.servesErf) return; delete ms.props.servesErf; this._commit(); },
  _actionToast(msg, label, fn) {
    const t = UI.toast(msg, 'success', 7000); if (!t) return;
    const b = document.createElement('button'); b.type = 'button'; b.className = 'mve-toast-act'; b.textContent = label;
    b.addEventListener('click', (e) => { e.stopPropagation(); fn(); t.remove(); });
    t.appendChild(document.createTextNode(' ')); t.appendChild(b);
  },
  // A minisub dropped or moved: inside an MV erf → assigned (toast with Undo); inside an LV-service erf → offered.
  afterPlaced(els) {
    if (!this.isRetic()) return;
    for (const ms of els || []) {
      if (!ms || ms.type !== 'minisub' || (ms.props && ms.props.servesErf)) continue;
      const erf = this.erfAt(ms); if (!erf || erf.props && erf.props.unserviced) continue;
      if (this.isMv(erf)) {
        ms.props = ms.props || {}; ms.props.servesErf = erf.id;
        PlanMvNet.invalidate(); this._kickDemand();
        this._actionToast(`${ms.name || 'Minisub'} now supplies ${this.erfLabel(erf)}.`, 'Undo', () => { delete ms.props.servesErf; this._commit(); });
      } else {
        this._actionToast(`${ms.name || 'Minisub'} stands in ${this.erfLabel(erf)}, which takes an LV service. A servitude? Or is the erf an MV customer?`, 'Supply it at MV', () => { this.setSupply(erf, 'mv'); });
      }
    }
  },

  // ── Panels ──
  _netOf(ms) { const N = typeof PlanMvNet !== 'undefined' ? PlanMvNet.current() : null; return N ? N.byEl[ms.id] || null : null; },
  _chip(ms) {
    const n = this._netOf(ms), c = n ? n.colour : '#d97706';
    return `<span class="mve-sw" style="background:${escHtml(c)}"></span>`;
  },
  // The erf's Supply switch and, on MV, its minisubs, NMD and metering point (Properties of a selected erf).
  erfPanelHtml(erf) {
    if (!this.isRetic() || !erf || erf.type !== 'erf') return '';
    const esc = escHtml, mv = this.isMv(erf), sup = this.supplyOf(erf);
    const seg = (v, label, tip) => `<button type="button" class="mve-seg${sup === v ? ' on' : ''}" data-mve="supply" data-v="${v}" aria-pressed="${sup === v}" title="${esc(tip)}">${label}</button>`;
    let html = `<div class="mve"><div class="mve-cap">Supply</div><div class="mve-segs" role="group" aria-label="Supply">${seg('lv', 'LV service', 'A service cable from a kiosk')}${seg('bulk', 'Bulk LV', 'One cable straight off a minisub')}${seg('mv', 'MV', 'Its own minisubs on the erf')}</div>`;
    if (sup === 'bulk') return html + this._bulkPanelHtml(erf) + `</div>`;
    if (!mv) return html + `<p class="mve-note">A row in its kiosk's erf table: the kiosk comes from the drawn service cable.</p></div>`;
    html += `<p class="mve-note">The erf takes supply at MV. Its own minisubs carry its load; no kiosk or service cable.</p>`;
    const { mss, by } = this.shares(erf), inst = this.installed(erf), nmd = this.nmd(erf);
    html += `<div class="mve-head"><span>Minisubs on this erf</span><b>${inst != null ? Math.round(inst).toLocaleString('en-ZA') + ' kVA' : ''}</b></div>`;
    for (const m of mss) {
      const n = this._netOf(m), tag = n && n.tags[m.id], kva = this._ratedKva(m);
      const out = this.hasBoundary(erf) && !this.inside(erf, m);
      html += `<div class="mve-ms">${this._chip(m)}<button type="button" class="mve-link" data-mve="go" data-id="${esc(m.id)}"><b>${esc(m.name || 'Minisub')}</b></button><span>${kva ? Math.round(kva) + ' kVA' : 'Auto'}${tag ? ' · ' + esc(tag) : ''}${nmd ? ` · carries ${Math.round(by[m.id].share)} kVA` : ''}${out ? ' · <span class="mvn-warn">outside the erf</span>' : ''}</span><button type="button" class="mve-x" data-mve="remove" data-id="${esc(m.id)}" title="It no longer supplies this erf" aria-label="Remove ${esc(m.name || 'minisub')}">✕</button></div>`;
    }
    for (const s of this.strays(erf)) html += `<div class="mve-stray">${esc(s.name || 'A minisub')} stands inside this erf but isn't assigned. <button type="button" class="mve-link" data-mve="assign" data-id="${esc(s.id)}">Assign</button></div>`;
    const picking = PlanTools.active && PlanTools.active.id === 'mvepick' && PlanTools.opts.erfId === erf.id;
    html += `<button type="button" class="mve-pick${picking ? ' on' : ''}" data-mve="pick">${picking ? 'Picking: click a minisub (Shift-click several) · Esc ends' : '+ Assign minisub · pick on plan'}</button>`;
    const pct = inst && nmd ? Math.round(nmd / inst * 100) : null, cls = pct == null ? '' : pct > 100 ? 'bad' : pct >= 90 ? 'warn' : 'ok';
    html += `<label class="mve-field"><span>Notified maximum demand</span><span class="mve-nmd"><input type="number" min="0" step="10" data-mve="nmd" value="${nmd || ''}" placeholder="kVA" aria-label="Notified maximum demand in kVA"> kVA ${pct != null ? `<b class="mve-pct ${escHtml(cls)}">${pct} % of installed</b>` : ''}</span></label>`;
    if (pct != null) html += `<div class="mve-bar"><i class="${escHtml(cls)}" style="width:${Math.min(100, pct)}%"></i></div>`;
    if (nmd && mss.length > 1) html += `<p class="mve-note">Each minisub carries the NMD shared by transformer rating${mss.some(m => by[m.id].auto) ? ' (a minisub on Auto counts as the average of the others: pick its transformer in Demand to share by rating)' : ''}.</p>`;
    const rmus = this.rmusOn(erf), met = (erf.props && erf.props.metering) || '';
    const opts = rmus.map(r => [`rmu:${r.id}`, `MV, at ${r.name || 'RMU'}`]).concat([['lv', 'LV, at each minisub']]);
    const cur = met || (rmus[0] ? 'rmu:' + rmus[0].id : 'lv');
    html += `<label class="mve-field"><span>Metering point</span><select data-mve="metering" aria-label="Metering point">${opts.map(([v, l]) => `<option value="${esc(v)}"${v === cur ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`;
    if (!rmus.length) html += `<p class="mve-note">MV metering needs an RMU on the erf: place one inside its boundary.</p>`;
    return html + `</div>`;
  },
  // Bulk LV: fed from, NMD, cable, earth cable, protection and the checks on the cable.
  _bulkPanelHtml(erf) {
    const esc = escHtml, ms = this.bulkSource(erf), drawn = this.bulkDrawn(erf), nmd = this.nmd(erf), p = erf.props || {};
    let html = `<p class="mve-note">One cable straight off a minisub's LV board. Its NMD is a fixed load on that minisub; the cable is a row under “Fed directly from” in Demand.</p>`;
    const picking = PlanTools.active && PlanTools.active.id === 'mvepick' && PlanTools.opts.bulkErfId === erf.id;
    const opts = this.minisubsByDistance(erf).map(m => `<option value="${esc(m.id)}"${ms === m ? ' selected' : ''}>${esc(m.name || 'Minisub')}</option>`).join('');
    html += `<label class="mve-field"><span>Fed from</span><span class="mve-row"><select data-mve="bulk-from" aria-label="The minisub it is fed from"${drawn ? ` disabled title="Set by the cable drawn from ${esc(drawn.ms.name || 'the minisub')}"` : ''}><option value=""${ms ? '' : ' selected'}>— pick a minisub —</option>${opts}</select>`
      + `<button type="button" class="mve-aim${picking ? ' on' : ''}" data-mve="bulk-pick" title="Pick the minisub on the plan" aria-label="Pick the minisub on the plan"${drawn ? ' disabled' : ''}><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="5.5"/><path d="M10 1.5 V5 M10 15 V18.5 M1.5 10 H5 M15 10 H18.5"/></svg></button></span></label>`;
    if (drawn) html += `<p class="mve-note">From the cable drawn from ${esc(drawn.ms.name || 'the minisub')}.</p>`;
    const rated = ms ? this._ratedKva(ms) : null, pct = rated && nmd ? Math.round(nmd / rated * 100) : null, cls = pct == null ? '' : pct > 100 ? 'bad' : pct >= 90 ? 'warn' : 'ok';
    html += `<label class="mve-field"><span>Notified maximum demand</span><span class="mve-nmd"><input type="number" min="0" step="10" data-mve="nmd" value="${nmd || ''}" placeholder="kVA" aria-label="Notified maximum demand in kVA"> kVA ${pct != null ? `<b class="mve-pct ${escHtml(cls)}" title="Of ${esc(ms.name || 'the minisub')}'s ${Math.round(rated)} kVA transformer">${pct} % of ${esc(ms.name || 'TX')}</b>` : ''}</span></label>`;
    const cab = this.bulkCable(erf), cabOpts = typeof PlanUI !== 'undefined' && PlanUI._cableOptions ? PlanUI._cableOptions(cab, { voltage: 'lv' }) : `<option>${esc(cab)}</option>`;
    html += `<label class="mve-field"><span>Supply cable</span><select data-mve="bulk-cable" data-cable-select aria-label="Supply cable">${cabOpts}</select></label>`;
    if (typeof Retic !== 'undefined') {
      if (Retic._earthCableOptions) html += `<label class="mve-field"><span>Earth cable</span><select data-mve="bulk-earth" data-cable-select data-ss-placeholder="Earth cable — type to search, e.g. 35 cu" aria-label="Earth cable">${Retic._earthCableOptions(p.earthCable || '')}</select></label>`;
      if (Retic._protectionOptions) html += `<label class="mve-field"><span>Protection at the minisub</span><select data-mve="bulk-prot" data-cable-select data-ss-placeholder="The minisub’s device — or type, e.g. mccb 400" aria-label="Protection at the minisub">${Retic._protectionOptions(p.protection || '', '— the minisub’s device —')}</select></label>`;
    }
    const b = this.bulkList().find(x => x.erf === erf), len = b && b.len, vd = b && this.bulkVd(b), ea = this.bulkEarth(erf);
    if (!len) html += `<label class="mve-field"><span>Length</span><span class="mve-nmd"><input type="number" min="0" step="1" data-mve="bulk-len" value="${escHtml(p.lengthM || '')}" placeholder="m" aria-label="Cable length in metres"> m</span></label><p class="mve-note">Set the plan's scale, or draw the cable, to measure it.</p>`;
    const bits = [];
    if (len) bits.push(`${Math.round(len.m)} m ${len.from === 'drawn' ? '(drawn cable)' : len.from === 'straight' ? '(straight line: draw the cable for its route)' : ''}`);
    if (nmd) bits.push(`${Math.round(b.amps)} A at the NMD`);
    if (vd) bits.push(`<span class="mve-pct ${vd.ok ? 'ok' : 'bad'}">volt drop ${vd.vd.toFixed(1)} % (limit ${vd.lim} %)</span>`);
    if (ea && ea.loop) bits.push(`<span class="mve-pct ${ea.loop.status === 'fail' || (ea.ecc && ea.ecc.status === 'fail') ? 'bad' : ea.loop.status === 'pass' ? 'ok' : ''}" title="${esc([ea.loop.note, ea.ecc && ea.ecc.note].filter(Boolean).join('\n'))}">earth loop ${ea.loop.status === 'pass' ? '✓' : ea.loop.status === 'fail' ? '✗' : '•'}${ea.loop.zsOhm != null ? ' Zs ' + ea.loop.zsOhm + ' Ω' : ''}</span>`);
    if (bits.length) html += `<p class="mve-note">${bits.join(' · ')}</p>`;
    return html;
  },
  // "Supplies erf" on a selected minisub.
  minisubPanelHtml(ms) {
    if (!this.isRetic() || !ms || ms.type !== 'minisub') return '';
    const esc = escHtml, erf = this.erfOf(ms), mvErven = this._pm().elements.filter(e => this.isMv(e));
    const opts = [['', '— none (kiosks and erven at LV) —']].concat(mvErven.map(e => [e.id, this.erfLabel(e) + ' (MV)']));
    if (erf && !mvErven.includes(erf)) opts.push([erf.id, this.erfLabel(erf)]);
    const picking = PlanTools.active && PlanTools.active.id === 'mvepick' && PlanTools.opts.msId === ms.id;
    let html = `<div class="mve"><div class="mve-cap">Supplies erf</div><div class="mve-row"><select data-mve="ms-erf" aria-label="The MV erf this minisub supplies">${opts.map(([v, l]) => `<option value="${esc(v)}"${(erf ? erf.id : '') === v ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>`
      + `<button type="button" class="mve-aim${picking ? ' on' : ''}" data-mve="ms-pick" title="Pick the erf on the plan" aria-label="Pick the erf on the plan"><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="5.5"/><path d="M10 1.5 V5 M10 15 V18.5 M1.5 10 H5 M15 10 H18.5"/></svg></button></div>`;
    if (erf) {
      const d = this.demandByRow()[ms.reticId];
      if (d) html += `<p class="mve-note">${esc(this.erfLabel(erf))}'s NMD ${Math.round(d.nmd)} kVA${d.n > 1 ? ` shared with ${d.n - 1} other minisub${d.n > 2 ? 's' : ''}` : ''}: this minisub carries ${Math.round(d.kva)} kVA.</p>`;
      if (this.hasBoundary(erf) && !this.inside(erf, ms)) html += `<p class="mve-note mvn-warn">It stands outside ${esc(this.erfLabel(erf))}.</p>`;
    }
    return html + `</div>`;
  },
  // Properties panel events (PlanUI binds [data-mve] clicks and changes here).
  async onProps(e) {
    const t = e.target.closest('[data-mve]'); if (!t) return false;
    const a = t.dataset.mve, f = PlanMarkup.findEntityById([...PlanMarkup.selectedIds][0]), item = f && f.item;
    if (!item) return true;
    if (e.type === 'click') {
      if (a === 'supply') { this.setSupply(item, t.dataset.v); return true; }
      if (a === 'bulk-pick') { if (PlanTools.active && PlanTools.active.id === 'mvepick') PlanTools.set('select'); else PlanTools.set('mvepick', { bulkErfId: item.id }); PlanMarkup.refreshProps(); return true; }
      if (a === 'remove') { this.unassign(this._el(t.dataset.id)); return true; }
      if (a === 'assign') { await this.assign(this._el(t.dataset.id), item, true); return true; }
      if (a === 'go') { PlanMarkup.selectOnly(t.dataset.id); PlanMarkup.zoomToSelection && PlanMarkup.zoomToSelection(); return true; }
      if (a === 'pick') { if (PlanTools.active && PlanTools.active.id === 'mvepick') PlanTools.set('select'); else PlanTools.set('mvepick', { erfId: item.id }); PlanMarkup.refreshProps(); return true; }
      if (a === 'ms-pick') { if (PlanTools.active && PlanTools.active.id === 'mvepick') PlanTools.set('select'); else PlanTools.set('mvepick', { msId: item.id }); PlanMarkup.refreshProps(); return true; }
      return true;
    }
    if (e.type === 'change') {
      if (a === 'nmd') { item.props = item.props || {}; const v = parseFloat(t.value); if (v > 0) item.props.nmdKva = v; else delete item.props.nmdKva; this._commit(); return true; }
      if (a === 'metering') { item.props = item.props || {}; item.props.metering = t.value; this._commit(); return true; }
      if (a === 'bulk-from') { if (t.value) this.setBulkSource(item, this._el(t.value)); else { delete item.props.fedFrom; this._commit(); } return true; }
      if (a === 'bulk-cable') { const d = this.bulkDrawn(item); if (d) d.route.cableType = t.value; else { item.props = item.props || {}; item.props.cableType = t.value; } this._commit(); return true; }
      if (a === 'bulk-earth' || a === 'bulk-prot' || a === 'bulk-len') {
        item.props = item.props || {}; const k = { 'bulk-earth': 'earthCable', 'bulk-prot': 'protection', 'bulk-len': 'lengthM' }[a];
        const v = a === 'bulk-len' ? parseFloat(t.value) : t.value;
        if (a === 'bulk-len' ? v > 0 : v) item.props[k] = v; else delete item.props[k];
        this._commit(); return true;
      }
      if (a === 'ms-erf') { if (t.value) await this.assign(item, this._el(t.value)); else this.unassign(item); return true; }
    }
    return true;
  },

  // ── Drawing: an MV erf tinted in its network's colour, "Supplied by …" under its number ──
  drawUnder(ctx, z) {
    if (!this.isRetic()) return;
    const pm = this._pm(), u = 1 / z, on = typeof PlanMvNet !== 'undefined' && PlanMvNet.colourOn();
    const list = pm.elements.filter(e => this.isMv(e)), bulk = pm.elements.filter(e => this.isBulk(e));
    if (!list.length && !bulk.length) return;
    ctx.save();
    for (const e of bulk) {
      const ms = this.bulkSource(e), n = ms && this._netOf(ms), c = on && n ? n.colour : '#64748b';
      ctx.globalAlpha = typeof PlanLayers !== 'undefined' ? PlanLayers.alpha('visibleElementTypes', PlanLayers.elementKeys(e)) : 1;
      if (this.hasBoundary(e)) {
        ctx.beginPath(); e.boundary.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y))); ctx.closePath();
        ctx.fillStyle = c + '10'; ctx.fill(); ctx.setLineDash([6 * u, 4 * u]); ctx.strokeStyle = c + '88'; ctx.lineWidth = 1.5 * u; ctx.stroke(); ctx.setLineDash([]);
      }
      // No cable drawn: its supply as a dashed straight line from the minisub (like a custom load's).
      if (ms && !this.bulkDrawn(e)) { ctx.beginPath(); ctx.moveTo(ms.x, ms.y); ctx.lineTo(e.x, e.y); ctx.setLineDash([5 * u, 4 * u]); ctx.strokeStyle = c + 'aa'; ctx.lineWidth = 1.5 * u; ctx.stroke(); ctx.setLineDash([]); }
      ctx.font = `600 ${10 * u}px system-ui, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'top'; ctx.fillStyle = c;
      const h = typeof PlanEngine !== 'undefined' ? PlanEngine.glyphHalf('erf', e.props, e) : 8;
      ctx.fillText(ms ? 'Bulk LV · fed from ' + (ms.name || 'minisub') : 'Bulk LV · no minisub', e.x, e.y + h + 15 * u);
    }
    for (const e of list) {
      const mss = this.minisubsOf(e), nets = [...new Set(mss.map(m => this._netOf(m)).filter(Boolean))];
      const c = on && nets.length === 1 ? nets[0].colour : '#64748b';
      ctx.globalAlpha = typeof PlanLayers !== 'undefined' ? PlanLayers.alpha('visibleElementTypes', PlanLayers.elementKeys(e)) : 1;
      if (this.hasBoundary(e)) {
        ctx.beginPath(); e.boundary.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y))); ctx.closePath();
        ctx.fillStyle = c + '14'; ctx.fill();
        ctx.strokeStyle = c + '88'; ctx.lineWidth = 1.5 * u; ctx.stroke();
      }
      ctx.font = `600 ${10 * u}px system-ui, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
      ctx.fillStyle = c;
      const h = typeof PlanEngine !== 'undefined' ? PlanEngine.glyphHalf('erf', e.props, e) : 8;
      ctx.fillText(mss.length ? 'MV · supplied by ' + mss.map(m => m.name || 'minisub').join(', ') : 'MV · no minisub', e.x, e.y + h + 15 * u);
    }
    ctx.restore();
  },

  // ── Issues ──
  issues() {
    const out = [];
    if (!this.isRetic()) return out;
    for (const erf of this._pm().elements) {
      if (!this.isMv(erf)) continue;
      const mss = this.minisubsOf(erf), nmd = this.nmd(erf), inst = this.installed(erf), lbl = this.erfLabel(erf);
      if (!mss.length) out.push({ key: 'mverf-none:' + erf.id, sev: 'warn', text: `${lbl} takes supply at MV but no minisub supplies it`, go: 'plan:' + erf.id });
      if (!nmd) out.push({ key: 'mverf-nmd:' + erf.id, sev: 'warn', text: `${lbl} takes supply at MV with no notified maximum demand: its minisubs carry nothing for it`, go: 'plan:' + erf.id });
      else if (inst && nmd > inst) out.push({ key: 'mverf-over:' + erf.id, sev: 'fail', text: `${lbl}: notified maximum demand ${Math.round(nmd)} kVA is over the ${Math.round(inst)} kVA installed on it`, go: 'plan:' + erf.id });
      for (const m of mss) if (this.hasBoundary(erf) && !this.inside(erf, m)) out.push({ key: 'mverf-out:' + m.id, sev: 'warn', text: `${m.name || 'A minisub'} is outside ${lbl}, which it supplies`, go: 'plan:' + m.id });
    }
    for (const b of this.bulkList()) {
      const lbl = this.erfLabel(b.erf), go = 'plan:' + b.erf.id;
      if (!b.ms) out.push({ key: 'bulk-none:' + b.erf.id, sev: 'warn', text: `${lbl} takes a bulk LV supply but no minisub feeds it`, go });
      if (!b.nmd) out.push({ key: 'bulk-nmd:' + b.erf.id, sev: 'warn', text: `${lbl} takes a bulk LV supply with no notified maximum demand: its minisub carries nothing for it`, go });
      if (b.ms && !b.cable) out.push({ key: 'bulk-cable:' + b.erf.id, sev: 'warn', text: `${lbl}: no supply cable chosen for its bulk LV supply`, go });
      const vd = this.bulkVd(b);
      if (vd && !vd.ok) out.push({ key: 'bulk-vd:' + b.erf.id, sev: 'fail', text: `${lbl}: volt drop on its bulk LV cable is ${vd.vd.toFixed(1)} % (limit ${vd.lim} %)`, go });
      const ea = this.bulkEarth(b.erf);
      if (ea && ((ea.loop && ea.loop.status === 'fail') || (ea.ecc && ea.ecc.status === 'fail'))) out.push({ key: 'bulk-earth:' + b.erf.id, sev: 'fail', text: `${lbl}: earth fault on its bulk LV cable — ${(ea.loop && ea.loop.status === 'fail' ? ea.loop.note : ea.ecc.note)}`, go });
    }
    return out;
  },
};

// The pick tool: from an erf (`opts.erfId`) a click on a minisub assigns it and ends, Shift-click assigns and keeps
// picking (the add-to-set meaning); from a minisub (`opts.msId`) a click on an erf assigns. Esc ends.
if (typeof PlanTools !== 'undefined') PlanTools.register({
  id: 'mvepick', cursor: 'crosshair', _hover: null,
  onActivate() { this._hover = null; },
  _msAt(pt) {
    const tol = 14 / PlanEngine.view.zoom; let best = null, bd = Infinity;
    for (const e of AppState.planMarkup.elements) if (e.type === 'minisub') { const d = Math.hypot(e.x - pt.x, e.y - pt.y), r = PlanEngine.glyphHalf(e.type, e.props, e) + tol; if (d < r && d < bd) { bd = d; best = e; } }
    return best;
  },
  async onDown(pt, e) {
    const o = PlanTools.opts || {};
    if (o.erfId) {
      const erf = PlanMvErf._el(o.erfId), ms = this._msAt(pt);
      if (!erf) { PlanTools.set('select'); return; }
      if (!ms) { UI.toast('Click a minisub: it then supplies ' + PlanMvErf.erfLabel(erf) + '.', 'info', 2500); return; }
      const keep = !!(e && e.shiftKey);
      await PlanMvErf.assign(ms, erf, keep);
      if (!keep) { PlanTools.set('select'); PlanMarkup.selectOnly(erf.id); }
      PlanMarkup.refreshProps();
    } else if (o.bulkErfId) {
      const erf = PlanMvErf._el(o.bulkErfId), ms = this._msAt(pt);
      if (!erf) { PlanTools.set('select'); return; }
      if (!ms) { UI.toast('Click a minisub: ' + PlanMvErf.erfLabel(erf) + ' is then fed from it.', 'info', 2500); return; }
      PlanMvErf.setBulkSource(erf, ms);
      PlanTools.set('select'); PlanMarkup.selectOnly(erf.id); PlanMarkup.refreshProps();
    } else if (o.msId) {
      const ms = PlanMvErf._el(o.msId), erf = PlanMvErf.erfNear(pt, 14 / PlanEngine.view.zoom);
      if (!ms) { PlanTools.set('select'); return; }
      if (!erf) { UI.toast('Click inside an erf: ' + (ms.name || 'the minisub') + ' then supplies it at MV.', 'info', 2500); return; }
      await PlanMvErf.assign(ms, erf);
      PlanTools.set('select'); PlanMarkup.selectOnly(ms.id); PlanMarkup.refreshProps();
    }
  },
  onMove(pt) { const o = PlanTools.opts || {}; const h = o.erfId || o.bulkErfId ? this._msAt(pt) : PlanMvErf.erfNear(pt, 14 / PlanEngine.view.zoom); if (h !== this._hover) { this._hover = h; PlanEngine.requestDraw({ fg: true }); } },
  onKey(e) { if (e.key === 'Escape') { PlanTools.set('select'); PlanMarkup.refreshProps(); return true; } return false; },
  // Minisubs glow and the rest dims (from an erf); the erf under the pointer is outlined (from a minisub).
  drawOverlay(ctx, z) {
    const o = PlanTools.opts || {}, u = 1 / z, pm = AppState.planMarkup;
    ctx.save();
    if (o.erfId || o.bulkErfId) {
      const erf = PlanMvErf._el(o.erfId || o.bulkErfId);
      if (erf && PlanMvErf.hasBoundary(erf)) { ctx.beginPath(); erf.boundary.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y))); ctx.closePath(); ctx.setLineDash([8 * u, 5 * u]); ctx.strokeStyle = '#0078d7'; ctx.lineWidth = 2.5 * u; ctx.stroke(); ctx.setLineDash([]); }
      for (const m of pm.elements) if (m.type === 'minisub') {
        const r = PlanEngine.glyphHalf(m.type, m.props, m) + 7 * u, on = m === this._hover, mine = o.erfId ? m.props && m.props.servesErf === o.erfId : erf && PlanMvErf.bulkSource(erf) === m;
        ctx.beginPath(); ctx.arc(m.x, m.y, r, 0, Math.PI * 2);
        ctx.fillStyle = on ? 'rgba(0,120,215,0.30)' : mine ? 'rgba(22,163,74,0.22)' : 'rgba(0,120,215,0.12)'; ctx.fill();
        if (on) { ctx.strokeStyle = '#0078d7'; ctx.lineWidth = 2 * u; ctx.stroke(); }
      }
    } else if (o.msId && this._hover && PlanMvErf.hasBoundary(this._hover)) {
      const erf = this._hover; ctx.beginPath(); erf.boundary.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y))); ctx.closePath();
      ctx.fillStyle = 'rgba(0,120,215,0.10)'; ctx.fill(); ctx.setLineDash([8 * u, 5 * u]); ctx.strokeStyle = '#0078d7'; ctx.lineWidth = 2.5 * u; ctx.stroke(); ctx.setLineDash([]);
    }
    ctx.restore();
  },
});

if (typeof module !== 'undefined' && module.exports) module.exports = PlanMvErf;
