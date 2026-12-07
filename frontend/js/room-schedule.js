/* ProtectionPro — the room schedule: every indoor room of the active floor in one table, with the facts all the
 * building tools share (name, use, ceiling height, escape route; RoomUses) edited one room at a time or in bulk, and
 * what each tool makes of the room (Lighting task, WiFi target, CCTV level, fire detector), marked where that tool
 * keeps its own override. CSV out and back in (by room id, else by name).
 *
 * It sits beside each tab's own room list: those keep the tool's settings and results; the shared facts are changed
 * here or on a room's panel (PlanSpace.roomFieldsHtml), both through PlanSpace.setShared (one undo step each).
 *
 * Opened from the Space section of every tab (the "Room schedule" row) and from the Fire detection dialog.
 * Pure parts (toCsv, parseCsv, applyCsv) are node-tested: testing/unit/roomschedule.test.js.
 */
const RoomSchedule = {
  _m: null, _sel: new Set(), _onClose: null,

  // ── Pure ───────────────────────────────────────────────────────────────
  _cell(v) { const s = v == null ? '' : String(v); return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; },
  /** rooms: [{ id, name, use, ceilH, escape, area }] → CSV text (escape: auto / yes / no). */
  toCsv(rows) {
    const head = ['id', 'name', 'use', 'ceiling_m', 'escape', 'area_m2'];
    return [head.join(',')].concat(rows.map(r => [r.id, r.name, r.use || '', r.ceilH != null ? r.ceilH : '', typeof r.escape === 'boolean' ? (r.escape ? 'yes' : 'no') : 'auto',
      r.area != null ? r.area.toFixed(2) : ''].map(v => this._cell(v)).join(','))).join('\r\n') + '\r\n';
  },
  /** CSV text → [{ header: value }] (quoted fields, commas and line breaks inside quotes). */
  parseCsv(text) {
    const rows = []; let row = [], cur = '', q = false;
    const s = String(text || '').replace(/^﻿/, '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (q) { if (c === '"') { if (s[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; continue; }
      if (c === '"') q = true;
      else if (c === ',') { row.push(cur); cur = ''; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && s[i + 1] === '\n') i++; row.push(cur); cur = ''; if (row.some(x => x !== '')) rows.push(row); row = []; }
      else cur += c;
    }
    row.push(cur); if (row.some(x => x !== '')) rows.push(row);
    if (!rows.length) return [];
    const head = rows[0].map(h => h.trim().toLowerCase());
    return rows.slice(1).map(r => Object.fromEntries(head.map((h, i) => [h, (r[i] || '').trim()])));
  },
  /**
   * Apply parsed rows to rooms (matched by id, else by name, case-insensitive). A use may be its id or its name; blank
   * cells change nothing. `set(room, key, value)`: the shared setter. → { changed, unmatched: [names] }.
   */
  applyCsv(rooms, rows, set, uses) {
    const byId = new Map(rooms.map(r => [r.id, r])), byName = new Map(rooms.map(r => [String(r.name || '').toLowerCase(), r]));
    const useId = (v) => { const k = String(v).toLowerCase(); const u = (uses || []).find(x => x.id === k || x.name.toLowerCase() === k); return u ? u.id : null; };
    let changed = 0; const unmatched = [];
    for (const row of rows) {
      const rm = byId.get(row.id) || byName.get(String(row.name || '').toLowerCase());
      if (!rm) { unmatched.push(row.name || row.id || '?'); continue; }
      let did = false;
      if (row.id && byId.get(row.id) === rm && row.name && row.name !== rm.name) { rm.name = row.name; did = true; }
      if (row.use) { const u = useId(row.use); if (u && u !== rm.use) { set(rm, 'use', u); did = true; } }
      const h = parseFloat(row.ceiling_m != null ? row.ceiling_m : row.ceilh);
      if (h > 0 && h !== rm.ceilH) { set(rm, 'ceilH', h); did = true; }
      const e = String(row.escape || '').toLowerCase();
      if (['yes', 'no', 'auto'].includes(e)) { const cur = typeof rm.escape === 'boolean' ? (rm.escape ? 'yes' : 'no') : 'auto'; if (cur !== e) { set(rm, 'escape', e); did = true; } }
      if (did) changed++;
    }
    return { changed, unmatched };
  },

  // ── The floor's rooms ─────────────────────────────────────────────────
  rooms() { return (AppState.planMarkup.rooms || []).filter(r => RoomUses.isRoom(r) && (r.points || []).length >= 3); },
  _area(r) { const f = typeof PlanEngine !== 'undefined' ? PlanEngine.factor() : 0; return f ? PlanEngine._polyArea(r.points) * f * f : null; },
  // What each tool makes of the room → [{ text, own (an override kept by the tool) }].
  _tools(r) {
    const out = [], pm = AppState.planMarkup, S = pm.settings || {};
    if (typeof RoomLighting !== 'undefined') {
      const L = RoomLighting.read(r), T = RoomLighting.task(L.task);
      const own = !!(r.lighting && r.lighting.task) && (L.task !== RoomUses.lightTask(r) || L.edited);
      out.push({ text: L.task === 'custom' ? 'Custom' : (T ? T.name : L.task), own });
    } else out.push({ text: '–' });
    const wu = (S.wifi && S.wifi.uses) || {}, cu = (S.cctv && S.cctv.uses) || {};
    const wk = RoomUses.wifiUse(r, wu), ck = RoomUses.cctvUse(r, cu);
    out.push({ text: (typeof WifiEngine !== 'undefined' && WifiEngine.DEFAULTS.uses[wk] ? WifiEngine.DEFAULTS.uses[wk].name : wk), own: !!wu[r.id] });
    out.push({ text: (typeof CctvEngine !== 'undefined' && CctvEngine.USES[ck] ? CctvEngine.USES[ck].name : ck), own: !!cu[r.id] });
    const fd = r.fire && r.fire.detector;
    let fire = '–';
    if (fd && fd !== 'auto') fire = fd === 'none' ? 'None' : fd === 'combo' ? 'Multi-sensor' : fd[0].toUpperCase() + fd.slice(1);
    else if (typeof PlanBdRules !== 'undefined') { const t = PlanBdRules.detectorFor(RoomUses.fireUse(r) || 'other', (S.fire && S.fire.useDetector) || {}).type; fire = t === 'combo' ? 'Multi-sensor' : t[0].toUpperCase() + t.slice(1); }
    out.push({ text: fire, own: !!(fd && fd !== 'auto') });
    return out;
  },

  // ── Dialog ─────────────────────────────────────────────────────────────
  open(opts = {}) {
    if (typeof RoomUses === 'undefined') return;
    this.close(true);
    this._onClose = opts.onClose || null;
    this._sel = new Set();
    const m = document.createElement('div');
    m.className = 'modal rsch';
    m.setAttribute('role', 'dialog'); m.setAttribute('aria-modal', 'true'); m.setAttribute('aria-label', 'Room schedule');
    m.style.display = 'flex'; m.style.zIndex = '3100';
    m.innerHTML = `<div class="modal-content rsch-box"><div class="modal-header"><h3>Room schedule</h3><button class="modal-close" data-rs="close" aria-label="Close">&times;</button></div><div class="rsch-body" id="rsch-body"></div></div>`;
    document.body.appendChild(m);
    this._m = m;
    m.addEventListener('click', e => { if (e.target === m || e.target.closest('[data-rs="close"]')) this.close(); else this._onClick(e); });
    m.addEventListener('keydown', e => { if (e.key === 'Escape') this.close(); });
    m.addEventListener('change', e => this._onChange(e));
    this.render();
    const first = m.querySelector('select, input'); if (first) first.focus();
  },
  close(silent) {
    if (!this._m) return;
    this._m.remove(); this._m = null;
    const cb = this._onClose; this._onClose = null;
    if (!silent && cb) cb();
  },
  render() {
    const m = this._m; if (!m) return;
    const esc = escHtml, rooms = this.rooms(), pm = AppState.planMarkup;
    for (const id of [...this._sel]) if (!rooms.some(r => r.id === id)) this._sel.delete(id);
    const fl = (pm.floors || []).find(x => x.id === pm.activeFloorId);
    const n = this._sel.size;
    const escOpts = (cur, auto) => `<option value="auto"${cur === 'auto' ? ' selected' : ''}>Auto (${auto})</option><option value="yes"${cur === 'yes' ? ' selected' : ''}>Yes</option><option value="no"${cur === 'no' ? ' selected' : ''}>No</option>`;
    const tag = (t) => `<span class="${t.own ? 'rsch-own' : 'rsch-from'}" title="${t.own ? 'Set in that tool: it departs from the room’s use' : 'From the room’s use'}">${esc(t.text)}${t.own ? ' •' : ''}</span>`;
    const rows = rooms.map(r => {
      const u = RoomUses.rowOf(r), a = this._area(r), ex = typeof r.escape === 'boolean' ? (r.escape ? 'yes' : 'no') : 'auto', T = this._tools(r);
      const ph = RoomUses.ceilOf(r) || '';
      return `<tr${this._sel.has(r.id) ? ' class="on"' : ''}><td><input type="checkbox" data-rs-pick="${esc(r.id)}"${this._sel.has(r.id) ? ' checked' : ''} aria-label="Pick ${esc(r.name || 'room')}"></td>
        <td><input type="text" data-rs-room="${esc(r.id)}" data-f="name" value="${esc(r.name || '')}" aria-label="Name"></td>
        <td><select data-rs-room="${esc(r.id)}" data-f="use" aria-label="Use of ${esc(r.name || 'room')}">${RoomUses.options(u ? u.id : '')}</select></td>
        <td class="num">${a != null ? a.toFixed(1) : '–'}</td>
        <td><input type="number" min="1.5" max="40" step="0.1" data-rs-room="${esc(r.id)}" data-f="ceilH" value="${esc(Number(r.ceilH) > 0 ? r.ceilH : '')}" placeholder="${esc(ph || 'not set')}" aria-label="Ceiling height of ${esc(r.name || 'room')} (m)"></td>
        <td><select data-rs-room="${esc(r.id)}" data-f="escape" aria-label="Escape route">${escOpts(ex, u && u.escape ? 'yes' : 'no')}</select></td>
        <td>${r.wall ? 'Yes' : '<span class="rsch-from">No</span>'}</td>
        ${T.map(t => `<td>${tag(t)}</td>`).join('')}
        <td><button type="button" class="pba-link" data-rs-go="${esc(r.id)}" title="Close and select this room on the plan">Show</button></td></tr>`;
    }).join('');
    const unset = rooms.filter(r => !RoomUses.rowOf(r)).length;
    m.querySelector('#rsch-body').innerHTML = `
      <p class="rsch-lead">${rooms.length} room${rooms.length === 1 ? '' : 's'} on ${esc((fl && fl.name) || 'this floor')}${unset ? ` · ${unset} without a use` : ''}. Use, ceiling and escape route are shared by Lighting, WiFi, CCTV, Fire and Auto circuits; the tool columns show what each makes of the room (• = set in that tool).</p>
      <div class="rsch-bar"><span><b>${n}</b> picked</span>
        <label>Use <select data-rs-bulk="use"${n ? '' : ' disabled'}><option value="">Set use…</option>${RoomUses.USES.map(u => `<option value="${u.id}">${esc(u.name)}</option>`).join('')}</select></label>
        <label>Ceiling <input type="number" min="1.5" max="40" step="0.1" data-rs-bulk="ceilH" placeholder="m"${n ? '' : ' disabled'}></label>
        <label>Escape <select data-rs-bulk="escape"${n ? '' : ' disabled'}><option value="">Set…</option><option value="auto">Auto</option><option value="yes">Yes</option><option value="no">No</option></select></label>
        <span class="rsch-sp"></span>
        <button type="button" class="plan-btn" data-rs="csv-out"${rooms.length ? '' : ' disabled'}>Export CSV</button>
        <label class="plan-btn rsch-file">Import CSV<input type="file" accept=".csv,text/csv" data-rs="csv-in" hidden></label></div>
      <div class="rsch-scroll"><table class="pbf-table rsch-table"><thead><tr><th><input type="checkbox" data-rs-pick="*" aria-label="Pick every room"${rooms.length && n === rooms.length ? ' checked' : ''}></th><th>Room</th><th>Use</th><th>Area (m²)</th><th>Ceiling (m)</th><th>Escape route</th><th>Walls</th><th>Lighting task</th><th>WiFi</th><th>CCTV</th><th>Fire detector</th><th></th></tr></thead>
        <tbody>${rows || `<tr><td colspan="12">${typeof PlanSpace !== 'undefined' ? PlanSpace.emptyHtml('Draw the rooms, or detect them from the architect’s DXF.') : 'No rooms on this floor.'}</td></tr>`}</tbody></table></div>`;
  },
  _room(id) { return this.rooms().find(r => r.id === id); },
  _onChange(e) {
    const t = e.target;
    if (t.dataset.rsPick) {
      if (t.dataset.rsPick === '*') { this._sel = new Set(t.checked ? this.rooms().map(r => r.id) : []); }
      else if (t.checked) this._sel.add(t.dataset.rsPick); else this._sel.delete(t.dataset.rsPick);
      this.render(); return;
    }
    if (t.dataset.rsRoom) {
      const rm = this._room(t.dataset.rsRoom), f = t.dataset.f; if (!rm) return;
      if (f === 'name') { const v = t.value.trim(); if (!v || v === rm.name) return; rm.name = v; PlanMarkup.snapshot(); PlanMarkup.markDirty(); PlanEngine.requestDraw({ fg: true }); if (PlanMarkup.refreshProps) PlanMarkup.refreshProps(); }
      else PlanSpace.setShared([rm], f, t.value);
      this.render(); return;
    }
    if (t.dataset.rsBulk) {
      const v = t.value; if (v === '') return;
      const rooms = this.rooms().filter(r => this._sel.has(r.id)); if (!rooms.length) return;
      PlanSpace.setShared(rooms, t.dataset.rsBulk, v);
      if (typeof UI !== 'undefined') UI.toast(`${rooms.length} room${rooms.length === 1 ? '' : 's'} updated.`, 'success');
      this.render(); return;
    }
    if (t.dataset.rs === 'csv-in' && t.files && t.files[0]) {
      const file = t.files[0];
      file.text().then(text => {
        const rows = this.parseCsv(text), applyTask = typeof RoomLighting !== 'undefined' ? RoomLighting.applyTask.bind(RoomLighting) : null;
        const set = (rm, k, v) => k === 'use' ? RoomUses.setUse(rm, v, applyTask) : k === 'ceilH' ? RoomUses.setCeil(rm, v) : RoomUses.setEscape(rm, v);
        const res = this.applyCsv(this.rooms(), rows, set, RoomUses.USES);
        if (res.changed) { PlanMarkup.snapshot(); PlanMarkup.markDirty(); PlanEngine.requestDraw({ fg: true }); if (PlanMarkup.refreshProps) PlanMarkup.refreshProps(); }
        if (typeof UI !== 'undefined') UI.toast(`${res.changed} room${res.changed === 1 ? '' : 's'} updated from the CSV${res.unmatched.length ? `; ${res.unmatched.length} row${res.unmatched.length === 1 ? '' : 's'} matched no room (${res.unmatched.slice(0, 4).join(', ')}${res.unmatched.length > 4 ? ', …' : ''})` : ''}.`, res.unmatched.length ? 'info' : 'success', 5000);
        this.render();
      });
    }
  },
  _onClick(e) {
    const sg = e.target.closest('[data-space-go]');
    if (sg) { this.close(true); PlanSpace.arm(sg.dataset.spaceGo); return; }
    const go = e.target.closest('[data-rs-go]');
    if (go) { const id = go.dataset.rsGo; this.close(true); PlanMarkup.selectOnly(id); if (PlanMarkup.zoomToSelection) PlanMarkup.zoomToSelection(); return; }
    if (e.target.closest('[data-rs="csv-out"]')) {
      const pm = AppState.planMarkup, fl = (pm.floors || []).find(x => x.id === pm.activeFloorId);
      const csv = this.toCsv(this.rooms().map(r => ({ id: r.id, name: r.name || '', use: r.use, ceilH: Number(r.ceilH) > 0 ? r.ceilH : null, escape: r.escape, area: this._area(r) })));
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
      a.download = `${(AppState.projectName || 'project').replace(/[^\w.-]+/g, '_')}_${((fl && fl.name) || 'floor').replace(/[^\w.-]+/g, '_')}_rooms.csv`;
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    }
  },
};

if (typeof module !== 'undefined' && module.exports) module.exports = RoomSchedule;
