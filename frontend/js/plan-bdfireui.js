/* ProtectionPro — Building auto design, fire detection (Plan › Sync › Auto design — fire…).
 *
 * The client of PlanBdFire (plan-bdfire.js, pure) for the active Building floor: a dialog with the design basis, a room
 * table (use, ceiling height, detector), exits and fire zones drawn on the preview, the proposal (coverage circles, call
 * points, sounders) and Checks. Create writes real plan items tagged `auto: 'fire'`; the next Create replaces only those,
 * hand-placed fire devices are never touched (and are not counted by the design). One undo step.
 *
 * Data:  room.fire = { use, ceilH, detector }  (ceilH falls back to room.lighting.ceilH)
 *        planMarkup.settings.fire = { basis, useDetector, sounders, callPoints, strobes, sounderDb1m, heatOnly, reducedTravel,
 *                                     zones: [{ id, name, floor, points: [{x, y}] (plan px) }], exits: [{ id, floor, x, y }] }
 * Zones and exits are drawn in this dialog's preview (the plan has no door or zone tool yet), in plan px of the active floor.
 * Gestures (same set as everywhere): Zone mode — click adds a corner (snaps to a room corner), Enter / double-click finishes,
 * Backspace takes the last corner back, Esc leaves; Exit mode — click on a room outline marks an exit, Alt-click on one removes it.
 * `buildInput` and `previewSvg` are pure (node-testable: testing/unit/bdfireui.test.js).
 */
const PlanBdFireUI = {
  BASES: [{ id: 'sans', name: 'SANS 10139:2021' }, { id: 'bs5839', name: 'BS 5839-1 (provisional values)' }, { id: 'nfpa72', name: 'NFPA 72 (2016)' }],
  COLORS: { smoke: '#dc2626', heat: '#9a3412', combo: '#c2410c', call: '#7f1d1d', sounder: '#ea580c', strobe: '#f59e0b', sounderstrobe: '#d97706' },
  DEFAULTS: { basis: 'sans', useDetector: {}, sounders: true, callPoints: true, strobes: 'auto', sounderDb1m: 100, heatOnly: false, reducedTravel: false },

  settings(pm = AppState.planMarkup) {
    const st = pm.settings = pm.settings || {};
    const f = st.fire = st.fire || {};
    for (const k of Object.keys(this.DEFAULTS)) if (f[k] == null) f[k] = (typeof this.DEFAULTS[k] === 'object') ? { ...this.DEFAULTS[k] } : this.DEFAULTS[k];
    f.zones = f.zones || []; f.exits = f.exits || [];
    return f;
  },

  _floor(pm) { return pm.activeFloorId || 'f1'; },
  _rooms(pm) { return (pm.rooms || []).filter(r => (!r.kind || r.kind === 'room') && (r.points || []).length >= 3); },
  _nearestOutline(P, p) {
    let best = null;
    for (let i = 0; i < P.length; i++) {
      const a = P[i], b = P[(i + 1) % P.length], dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy;
      const t = L2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L2)) : 0;
      const q = [a[0] + dx * t, a[1] + dy * t], d = Math.hypot(p[0] - q[0], p[1] - q[1]);
      if (!best || d < best.d) best = { p: q, d };
    }
    return best;
  },

  // pm → { input (metres, for PlanBdFire.design), error }.
  buildInput(pm, st) {
    st = st || this.settings(pm);
    const f = pm.scale && pm.scale.factor;
    if (!(f > 0)) return { error: 'Set the plan scale first (Calibrate from a known length).' };
    const m = v => +(v * f).toFixed(4), fl = this._floor(pm);
    const rooms = this._rooms(pm).map(r => {
      const fire = r.fire || {}, use = fire.use || 'office';
      const ceil = Number(fire.ceilH) > 0 ? Number(fire.ceilH) : (Number(r.lighting && r.lighting.ceilH) > 0 ? Number(r.lighting.ceilH) : 0);
      return { id: r.id, name: r.name || r.id, points: r.points.map(p => [m(p.x), m(p.y)]), use, ceilH: ceil || undefined,
        detector: fire.detector || 'auto', sleeping: use === 'sleeping', stair: use === 'stair', visual: !!fire.visual };
    });
    if (!rooms.length) return { error: 'No rooms on this floor yet. Draw or detect the rooms first (Lighting tab › Detect room).' };
    const zones = (st.zones || []).filter(z => (z.floor || fl) === fl && (z.points || []).length >= 3).map(z => ({ id: z.id, name: z.name, points: z.points.map(p => [m(p.x), m(p.y)]) }));
    const exits = (st.exits || []).filter(e => (e.floor || fl) === fl).map(e => ({ id: e.id, x: m(e.x), y: m(e.y) }));
    const settings = { useDetector: st.useDetector || {}, sounders: st.sounders !== false, callPoints: st.callPoints !== false, strobes: st.strobes,
      sounderDb1m: Number(st.sounderDb1m) > 0 ? Number(st.sounderDb1m) : undefined, heatOnly: !!st.heatOnly, reducedTravel: !!st.reducedTravel,
      listedHeatSpacing: Number(st.listedHeatSpacing) > 0 ? Number(st.listedHeatSpacing) : undefined };
    return { input: { basis: st.basis, rooms, exits, fireZones: zones, settings } };
  },

  // ── Pure: the preview (metres) ──────────────────────────────────────────
  previewSvg(input, result) {
    const pts = [];
    for (const r of input.rooms) for (const p of r.points) pts.push(p);
    for (const z of input.fireZones || []) for (const p of z.points) pts.push(p);
    if (!pts.length) return '';
    const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]), pad = 1.5;
    const x0 = Math.min(...xs) - pad, y0 = Math.min(...ys) - pad, w = Math.max(...xs) - x0 + pad, h = Math.max(...ys) - y0 + pad, sw = Math.max(w, h) / 400;
    const poly = (P, a) => `<polygon points="${P.map(p => p[0].toFixed(2) + ',' + p[1].toFixed(2)).join(' ')}" ${a}/>`;
    const zones = (input.fireZones || []).map(z => poly(z.points, `fill="rgba(124,58,237,.07)" stroke="#7c3aed" stroke-width="${(sw * 1.2).toFixed(3)}" stroke-dasharray="${(sw * 6).toFixed(2)} ${(sw * 3).toFixed(2)}"`)
      + `<text x="${(z.points[0][0] + sw * 3).toFixed(2)}" y="${(z.points[0][1] + sw * 11).toFixed(2)}" font-size="${(sw * 9).toFixed(2)}" fill="#7c3aed">${escHtml(z.name || z.id)}</text>`).join('');
    const rooms = input.rooms.map(r => poly(r.points, `fill="none" stroke="#1c2330" stroke-width="${(sw * 1.6).toFixed(3)}"`)
      + `<text x="${(r.points[0][0] + sw * 3).toFixed(2)}" y="${(r.points[0][1] - sw * 3).toFixed(2)}" font-size="${(sw * 8).toFixed(2)}" fill="#556">${escHtml(r.name)}</text>`).join('');
    const devs = (result && result.devices) || [];
    const circles = devs.filter(d => d.radius).map(d => `<circle cx="${d.x}" cy="${d.y}" r="${d.radius}" fill="${this.COLORS[d.kind]}" fill-opacity=".06" stroke="${this.COLORS[d.kind]}" stroke-opacity=".35" stroke-width="${(sw * 0.7).toFixed(3)}"/>`).join('');
    const sh = (d) => {
      const c = this.COLORS[d.kind], s = sw * (d.kind === 'call' ? 3.4 : 3);
      if (d.kind === 'call') return `<rect x="${(d.x - s).toFixed(2)}" y="${(d.y - s).toFixed(2)}" width="${(s * 2).toFixed(2)}" height="${(s * 2).toFixed(2)}" fill="${c}" stroke="#fff" stroke-width="${(sw * 0.6).toFixed(3)}"/>`;
      if (d.kind === 'sounder' || d.kind === 'strobe' || d.kind === 'sounderstrobe') return `<polygon points="${d.x},${(d.y - s * 1.3).toFixed(2)} ${(d.x + s * 1.2).toFixed(2)},${(d.y + s).toFixed(2)} ${(d.x - s * 1.2).toFixed(2)},${(d.y + s).toFixed(2)}" fill="${c}" stroke="#fff" stroke-width="${(sw * 0.6).toFixed(3)}"/>`;
      return `<circle cx="${d.x}" cy="${d.y}" r="${s.toFixed(2)}" fill="${c}" stroke="#fff" stroke-width="${(sw * 0.6).toFixed(3)}"/>`;
    };
    const exits = (input.exits || []).map(e => `<path d="M${(e.x - sw * 4).toFixed(2)},${e.y} h${(sw * 8).toFixed(2)} M${e.x},${(e.y - sw * 4).toFixed(2)} v${(sw * 8).toFixed(2)}" stroke="#15803d" stroke-width="${(sw * 2).toFixed(3)}"/>`).join('');
    const bad = ((result && result.checks) || []).filter(c => c.at && c.level !== 'info').map(c => `<circle cx="${c.at[0].toFixed(2)}" cy="${c.at[1].toFixed(2)}" r="${(sw * 7).toFixed(2)}" fill="none" stroke="${c.level === 'error' ? '#b4232c' : '#d97706'}" stroke-width="${(sw * 1.6).toFixed(3)}"/>`).join('');
    return `<svg viewBox="${x0.toFixed(2)} ${y0.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)}" data-sw="${sw}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Floor preview with the proposed fire detection">${zones}${circles}${rooms}${exits}${devs.map(sh).join('')}${bad}<g id="pbf-draft"></g></svg>`;
  },

  // ── Dialog ──────────────────────────────────────────────────────────────
  _mode: 'view', _draft: [], _timer: null,
  open() {
    if (this._m) this._m.remove();
    const m = document.createElement('div');
    m.className = 'modal'; m.setAttribute('role', 'dialog'); m.setAttribute('aria-modal', 'true'); m.setAttribute('aria-label', 'Auto design — fire detection');
    m.style.display = 'flex'; m.style.zIndex = '3000'; m.tabIndex = -1;
    m.innerHTML = `<div class="modal-content pba" style="display:flex;flex-direction:column;max-height:92vh;width:min(1280px,96vw);max-width:96vw">
      <div class="modal-header"><h3>Auto design — fire detection</h3><button class="modal-close" data-pbf="close" aria-label="Close">&times;</button></div>
      <div class="pba-body"><div class="pba-view" id="pbf-view"></div><div class="pba-panel" id="pbf-panel"></div></div></div>`;
    document.body.appendChild(m); this._m = m; this._mode = 'view'; this._draft = [];
    m.addEventListener('click', e => this._onClick(e, m));
    m.addEventListener('dblclick', e => { if (e.target.closest('#pbf-view') && this._mode === 'zone') { e.preventDefault(); this._draft.pop(); this._finishZone(); } });
    m.addEventListener('change', e => this._onChange(e));
    m.addEventListener('keydown', e => this._onKey(e));
    this._renderPanel(); this.run(); m.focus();
  },
  close() { if (this._m) { this._m.remove(); this._m = null; } },

  _onKey(e) {
    if (e.target.matches('input, select, textarea')) { if (e.key === 'Escape') e.target.blur(); return; }
    if (e.key === 'Escape') { if (this._draft.length || this._mode !== 'view') { this._draft = []; this._setMode('view'); } else this.close(); }
    else if (e.key === 'Enter' && this._mode === 'zone') this._finishZone();
    else if (e.key === 'Backspace' && this._mode === 'zone' && this._draft.length) { e.preventDefault(); this._draft.pop(); this._drawDraft(); }
  },

  _setMode(mode) { this._mode = mode; this._draft = []; this._drawDraft(); const v = this._m && this._m.querySelector('#pbf-view'); if (v) v.style.cursor = mode === 'view' ? '' : 'crosshair'; this._renderModes(); },

  _onChange(e) {
    const t = e.target, pm = AppState.planMarkup, st = this.settings(pm);
    if (t.dataset.pbfRoom) {
      const r = (pm.rooms || []).find(x => x.id === t.dataset.pbfRoom); if (!r) return;
      r.fire = r.fire || {};
      const k = t.dataset.pbfKey;
      if (k === 'ceilH') { const v = Number(t.value); if (t.value === '') delete r.fire.ceilH; else if (v > 0) r.fire.ceilH = v; else return; }
      else r.fire[k] = t.value;
    } else if (t.dataset.pbfSet) {
      const k = t.dataset.pbfSet;
      if (t.type === 'checkbox') st[k] = t.checked;
      else if (t.type === 'number') { const v = Number(t.value); if (t.value === '') delete st[k]; else if (v > 0) st[k] = v; else return; }
      else st[k] = t.value;
    } else if (t.dataset.pbfZone) {
      const z = st.zones.find(x => x.id === t.dataset.pbfZone); if (z) z.name = t.value.trim() || z.name;
    } else return;
    AppState.dirty = true; this.run();
  },

  _onClick(e, m) {
    if (e.target === m || e.target.closest('[data-pbf="close"]')) { this.close(); return; }
    const mode = e.target.closest('[data-pbf-mode]'); if (mode) { this._setMode(mode.dataset.pbfMode); return; }
    const pm = AppState.planMarkup, st = this.settings(pm);
    const del = e.target.closest('[data-pbf-delzone]');
    if (del) { st.zones = st.zones.filter(z => z.id !== del.dataset.pbfDelzone); AppState.dirty = true; this._renderPanel(); this.run(); return; }
    const act = e.target.closest('[data-pbf]'); const a = act && act.dataset.pbf;
    if (a === 'zones-rooms') this._zonesFromRooms();
    else if (a === 'zones-clear') { st.zones = st.zones.filter(z => (z.floor || this._floor(pm)) !== this._floor(pm)); AppState.dirty = true; this._renderPanel(); this.run(); }
    else if (a === 'exits-clear') { st.exits = st.exits.filter(x => (x.floor || this._floor(pm)) !== this._floor(pm)); AppState.dirty = true; this.run(); }
    else if (a === 'create') this._create();
    else if (e.target.closest('#pbf-view svg')) this._onView(e, pm, st);
  },

  _toMetres(e, svg) {
    const pt = svg.createSVGPoint(); pt.x = e.clientX; pt.y = e.clientY;
    const q = pt.matrixTransform(svg.getScreenCTM().inverse()); return [q.x, q.y];
  },
  _onView(e, pm, st) {
    if (this._mode === 'view') return;
    const svg = e.target.closest('svg'), f = pm.scale.factor, fl = this._floor(pm);
    let p = this._toMetres(e, svg);
    const sw = Number(svg.dataset.sw) || 0.05, tol = sw * 14;
    const rooms = this._rooms(pm).map(r => r.points.map(q => [q.x * f, q.y * f]));
    if (this._mode === 'zone') {
      let best = null;                                    // snap to a room corner
      for (const P of rooms) for (const q of P) { const d = Math.hypot(q[0] - p[0], q[1] - p[1]); if (d < tol && (!best || d < best.d)) best = { d, q }; }
      if (best) p = best.q;
      this._draft.push(p); this._drawDraft();
    } else if (this._mode === 'exit') {
      if (e.altKey) {                                     // Alt-click: remove the nearest exit
        let bi = -1, bd = tol;
        st.exits.forEach((x, i) => { if ((x.floor || fl) !== fl) return; const d = Math.hypot(x.x * f - p[0], x.y * f - p[1]); if (d < bd) { bd = d; bi = i; } });
        if (bi >= 0) { st.exits.splice(bi, 1); AppState.dirty = true; this.run(); }
        return;
      }
      let best = null;
      for (const P of rooms) { const n = this._nearestOutline(P, p); if (n && (!best || n.d < best.d)) best = n; }
      if (!best || best.d > tol * 1.5) { if (typeof UI !== 'undefined' && UI.toast) UI.toast('Click on a room outline to mark an exit.', 'info'); return; }
      st.exits.push({ id: AppState.planGenId('pmfx'), floor: fl, x: best.p[0] / f, y: best.p[1] / f });
      AppState.dirty = true; this.run();
    }
  },
  _drawDraft() {
    const g = this._m && this._m.querySelector('#pbf-draft'); if (!g) return;
    const svg = g.ownerSVGElement, sw = Number(svg.dataset.sw) || 0.05, d = this._draft;
    g.innerHTML = d.length ? `<polyline points="${d.map(p => p[0].toFixed(2) + ',' + p[1].toFixed(2)).join(' ')}" fill="none" stroke="#7c3aed" stroke-width="${(sw * 1.6).toFixed(3)}"/>`
      + d.map(p => `<circle cx="${p[0].toFixed(2)}" cy="${p[1].toFixed(2)}" r="${(sw * 3).toFixed(2)}" fill="#7c3aed"/>`).join('') : '';
  },
  _finishZone() {
    const pm = AppState.planMarkup, st = this.settings(pm);
    if (this._draft.length < 3) { if (typeof UI !== 'undefined' && UI.toast) UI.toast('A fire zone needs at least 3 corners.', 'warn'); return; }
    const f = pm.scale.factor, n = st.zones.length + 1;
    st.zones.push({ id: AppState.planGenId('pmfz'), name: 'Zone ' + n, floor: this._floor(pm), points: this._draft.map(p => ({ x: p[0] / f, y: p[1] / f })) });
    this._draft = []; AppState.dirty = true; this._setMode('view'); this._renderPanel(); this.run();
  },
  _zonesFromRooms() {
    const pm = AppState.planMarkup, st = this.settings(pm), fl = this._floor(pm);
    st.zones = st.zones.filter(z => (z.floor || fl) !== fl);
    this._rooms(pm).forEach((r, i) => st.zones.push({ id: AppState.planGenId('pmfz'), name: 'Zone ' + (i + 1), floor: fl, points: r.points.map(p => ({ x: p.x, y: p.y })) }));
    AppState.dirty = true; this._renderPanel(); this.run();
  },

  run() {
    clearTimeout(this._timer);
    this._timer = setTimeout(() => this._run(), 120);
  },
  _run() {
    const m = this._m; if (!m) return;
    const pm = AppState.planMarkup, built = this.buildInput(pm), out = m.querySelector('#pbf-result');
    this._result = null;
    if (built.error) { m.querySelector('#pbf-view').innerHTML = ''; out.innerHTML = `<div class="pba-empty">${escHtml(built.error)}</div>`; this._syncCreate(); return; }
    let res;
    try { res = PlanBdFire.design(built.input); } catch (e) { out.innerHTML = `<div class="pba-empty">Could not work it out: ${escHtml(e.message)}</div>`; this._syncCreate(); return; }
    this._result = res; this._input = built.input;
    m.querySelector('#pbf-view').innerHTML = this.previewSvg(built.input, res);
    m.querySelector('#pbf-view').style.cursor = this._mode === 'view' ? '' : 'crosshair';
    this._drawDraft(); this._renderResult(res, built.input); this._renderModes(); this._syncCreate();
  },

  _renderModes() {
    const m = this._m; if (!m) return;
    m.querySelectorAll('[data-pbf-mode]').forEach(b => b.classList.toggle('on', b.dataset.pbfMode === this._mode));
    const hint = m.querySelector('#pbf-hint');
    if (hint) hint.textContent = this._mode === 'zone' ? 'Click the corners of a fire zone. Enter or double-click finishes, Backspace takes a corner back, Esc leaves.'
      : this._mode === 'exit' ? 'Click on a room outline to mark an exit doorway. Alt-click an exit to remove it. Esc leaves.' : 'Pick a mode to draw a fire zone or mark exits.';
  },

  _renderPanel() {
    const m = this._m, pm = AppState.planMarkup, st = this.settings(pm), fl = this._floor(pm);
    const sel = (opts, cur, attr) => `<select ${attr}>${opts.map(o => `<option value="${escHtml(o.id)}"${o.id === cur ? ' selected' : ''}>${escHtml(o.name)}</option>`).join('')}</select>`;
    const uses = PlanBdRules.ROOM_USES.map(u => ({ id: u.id, name: u.name })).concat([{ id: 'sleeping', name: 'Sleeping accommodation' }].filter(x => !PlanBdRules.ROOM_USES.some(u => u.id === x.id)));
    const dets = [{ id: 'auto', name: 'Auto (by use)' }, { id: 'smoke', name: 'Smoke' }, { id: 'heat', name: 'Heat' }, { id: 'combo', name: 'Combo' }, { id: 'none', name: 'None' }];
    const rows = this._rooms(pm).map(r => {
      const f = r.fire || {}, ph = Number(r.lighting && r.lighting.ceilH) > 0 ? r.lighting.ceilH : '3';
      return `<tr><td>${escHtml(r.name || r.id)}</td><td>${sel(uses, f.use || 'office', `data-pbf-room="${escHtml(r.id)}" data-pbf-key="use"`)}</td>
        <td><input type="number" min="0.5" step="0.1" value="${f.ceilH || ''}" placeholder="${escHtml(ph)}" data-pbf-room="${escHtml(r.id)}" data-pbf-key="ceilH"></td>
        <td>${sel(dets, f.detector || 'auto', `data-pbf-room="${escHtml(r.id)}" data-pbf-key="detector"`)}</td>
        <td><input type="checkbox" title="Visual alarm" ${f.visual ? 'checked' : ''} data-pbf-room="${escHtml(r.id)}" data-pbf-key="visual" data-pbf-bool="1"></td></tr>`;
    }).join('');
    const zones = st.zones.filter(z => (z.floor || fl) === fl).map(z => `<div class="pbf-zone"><input value="${escHtml(z.name)}" data-pbf-zone="${escHtml(z.id)}" aria-label="Zone name"><button type="button" class="btn-small" data-pbf-delzone="${escHtml(z.id)}">Delete</button></div>`).join('');
    const chk = (k, label) => `<label class="pbf-chk"><input type="checkbox" data-pbf-set="${k}"${st[k] ? ' checked' : ''}> ${label}</label>`;
    m.querySelector('#pbf-panel').innerHTML = `
      <section><h4>Design basis</h4>${sel(this.BASES, st.basis, 'data-pbf-set="basis"')}</section>
      <section><h4>Rooms</h4><div class="pbf-tablewrap"><table class="pbf-table"><thead><tr><th>Room</th><th>Use</th><th>Ceiling m</th><th>Detector</th><th title="Visual alarm">VA</th></tr></thead><tbody>${rows}</tbody></table></div></section>
      <section><h4>Exits and fire zones</h4>
        <div class="pbf-modes"><button type="button" class="btn-small" data-pbf-mode="view">View</button><button type="button" class="btn-small" data-pbf-mode="exit">Mark exits</button><button type="button" class="btn-small" data-pbf-mode="zone">Draw zone</button></div>
        <small class="pba-note" id="pbf-hint"></small>
        <div class="pbf-modes"><button type="button" class="btn-small" data-pbf="zones-rooms">One zone per room</button><button type="button" class="btn-small" data-pbf="zones-clear">Clear zones</button><button type="button" class="btn-small" data-pbf="exits-clear">Clear exits</button></div>
        ${zones}</section>
      <details class="pba-rules"><summary>Devices and options</summary><div class="pbf-opts">
        ${chk('callPoints', 'Call points at exits')}${chk('sounders', 'Sounders')}${chk('heatOnly', 'Combo detectors spaced as heat (smoke sensor can be disabled)')}${chk('reducedTravel', 'Reduced call-point travel (limited mobility)')}
        <label class="pba-num">Visual alarms ${sel([{ id: 'auto', name: 'Where a room asks' }, { id: 'all', name: 'Every room' }, { id: 'none', name: 'None' }], st.strobes, 'data-pbf-set="strobes"')}</label>
        <label class="pba-num">Sounder output at 1 m (dB(A))<input type="number" min="60" step="1" value="${escHtml(st.sounderDb1m)}" data-pbf-set="sounderDb1m"></label>
        <label class="pba-num">Heat detector listed spacing (m, NFPA)<input type="number" min="1" step="0.1" value="${st.listedHeatSpacing || ''}" placeholder="15.2" data-pbf-set="listedHeatSpacing"></label>
      </div></details>
      <div id="pbf-result"></div>
      <div class="pba-foot"><button class="btn-small btn-primary" data-pbf="create" disabled>Create</button>
        <small>Replaces what Auto design placed before. Fire devices you placed by hand are not touched or counted. One undo step.</small></div>`;
    // the visual-alarm column is a boolean, not a string
    m.querySelectorAll('[data-pbf-bool]').forEach(c => c.addEventListener('change', ev => {
      ev.stopPropagation(); const r = (pm.rooms || []).find(x => x.id === c.dataset.pbfRoom); if (r) { r.fire = r.fire || {}; r.fire.visual = c.checked; AppState.dirty = true; this.run(); }
    }));
    this._renderModes();
  },

  _renderResult(res, input) {
    const out = this._m.querySelector('#pbf-result'), s = res.summary, n = k => s[k] || 0;
    const det = n('smoke') + n('heat') + n('combo'), snd = n('sounder') + n('sounderstrobe'), strobe = n('strobe') + n('sounderstrobe');
    const order = { error: 0, warn: 1, info: 2 }, lab = { error: 'Fail', warn: 'Warn', info: 'Note' }, cls = { error: 'pba-fail', warn: 'pba-warn', info: 'pba-pass' };
    const checks = res.checks.slice().sort((a, b) => order[a.level] - order[b.level]).map(c =>
      `<div class="pba-chk ${cls[c.level]}"><b>${lab[c.level]}</b><span>${escHtml(c.text)}${c.ref ? ` <small>(${escHtml(c.ref)}${c.provisional ? ', provisional' : ''})</small>` : ''}</span></div>`).join('');
    const hand = (AppState.planMarkup.elements || []).filter(e => /^bd_(smoke|heat|firecombo|call|strobe|sounder|soundersstrobe)$/.test(e.type) && e.auto !== 'fire').length;
    out.innerHTML = `<div class="pba-tiles pbf-tiles"><div><b>${det}</b><small>detectors</small></div><div><b>${n('call')}</b><small>call points</small></div><div><b>${snd}</b><small>sounders${strobe ? ` · ${strobe} visual` : ''}</small></div></div>
      ${hand ? `<small class="pba-note">${hand} fire device${hand === 1 ? '' : 's'} placed by hand ${hand === 1 ? 'is' : 'are'} left as ${hand === 1 ? 'it is' : 'they are'} and not counted above.</small>` : ''}
      <section><h4>Checks</h4>${checks}</section>`;
  },
  _syncCreate() {
    const b = this._m && this._m.querySelector('[data-pbf="create"]'); if (!b) return;
    const r = this._result, n = r ? r.devices.length : 0, errs = r ? r.checks.filter(c => c.level === 'error').length : 0;
    b.disabled = !n; b.textContent = n ? `Create ${n} devices${errs ? ` (${errs} fail)` : ''}` : 'Create';
  },

  // ── Create ──────────────────────────────────────────────────────────────
  create(pm, result) {
    const f = pm.scale.factor;
    pm.elements = (pm.elements || []).filter(e => e.auto !== 'fire');
    for (const d of result.devices) {
      pm.elements.push({ id: AppState.planGenId('pmel'), type: d.type, x: d.x / f, y: d.y / f, rotation: 0, name: PlanMarkup.nextName(d.type), reticId: null,
        props: Object.assign({}, PLAN_DEFS.defaults(d.type), d.zone ? { zone: d.zone } : {}), auto: 'fire' });
    }
    PlanMarkup.markDirty(); PlanMarkup._snapshot();
    if (typeof UndoManager !== 'undefined' && UndoManager.snapshot) UndoManager.snapshot('Auto design: fire detection');
    if (typeof PlanUI !== 'undefined') { PlanUI.renderProps(); PlanUI.renderPalette(); }
    if (typeof PlanEngine !== 'undefined') PlanEngine.requestDraw({ fg: true });
    return result.devices.length;
  },
  _create() {
    if (!this._result) return;
    try {
      const n = this.create(AppState.planMarkup, this._result);
      this.close();
      if (typeof UI !== 'undefined' && UI.toast) UI.toast(`Placed ${n} fire device${n === 1 ? '' : 's'}.`, 'info');
    } catch (e) { if (typeof UI !== 'undefined' && UI.toast) UI.toast(`Could not place the devices: ${e.message}`, 'warn'); }
  },
};

if (typeof module !== 'undefined') module.exports = PlanBdFireUI;
