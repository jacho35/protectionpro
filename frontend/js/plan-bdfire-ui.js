/* ProtectionPro — Auto fire detection (Building plan › Draw › Auto, and Output).
 *
 * The client of the fire engine (plan-bdfire.js) for the active floor:
 *   · the room's fire fields on its panel (`room.fire = { use, ceilH, detector, backgroundDb, visual }`; the ceiling
 *     height falls back to the Lighting design's `room.lighting.ceilH`),
 *   · the dialog: design basis, every room's use and ceiling height in one list, the detector per use, call point
 *     and sounder settings; a preview of the floor (coverage circles, gaps in red, call points, sounders, zones), the
 *     Checks with their fixes, and Create.
 * Create writes real plan items tagged `auto: 'fire'`, each with its zone name; the next Create replaces only those.
 * Fire devices placed by hand are kept: a room with detectors placed by hand is checked, not laid out again, and hand
 * call points and sounders count towards the distances and sound levels.
 *
 * Settings live in `planMarkup.settings.fire`. `buildModel` / `previewSvg` are pure (node-testable).
 */
const PlanBdFireUI = {
  DEFAULTS: { basis: 'sans', category: 'L1', useDetector: {}, reduced: false, sounderDb: 100, doorLossDb: 20, defaultCeilH: 3.0, defaultBackgroundDb: 50 },
  DETECTORS: [['smoke', 'Smoke'], ['heat', 'Heat'], ['combo', 'Multi-sensor'], ['none', 'None']],
  FIRE_TYPES: ['bd_smoke', 'bd_heat', 'bd_firecombo', 'bd_firedetector', 'bd_call', 'bd_strobe', 'bd_sounder', 'bd_soundersstrobe'],
  COLORS: { bd_smoke: '#dc2626', bd_heat: '#b91c1c', bd_firecombo: '#c2410c', bd_firedetector: '#ea580c', bd_call: '#7f1d1d', bd_sounder: '#f97316', bd_soundersstrobe: '#d97706', bd_strobe: '#f59e0b' },

  // ── Settings and room data ────────────────────────────────────────────
  settings(pm = AppState.planMarkup) {
    const st = pm.settings = pm.settings || {};
    const s = st.fire = st.fire || {};
    for (const [k, v] of Object.entries(this.DEFAULTS)) if (s[k] == null) s[k] = (v && typeof v === 'object') ? { ...v } : v;
    if (!['sans', 'bs5839', 'nfpa72'].includes(s.basis)) s.basis = 'sans';
    return s;
  },
  isIndoor(rm) { return (!rm.kind || rm.kind === 'room') && (rm.points || []).length >= 3; },
  fireOf(rm) { return rm.fire || {}; },
  /** The room's ceiling height (shared: RoomUses), null when none is set. */
  ceilOf(rm) { return typeof RoomUses !== 'undefined' ? RoomUses.ceilOf(rm) : (Number(this.fireOf(rm).ceilH) > 0 ? Number(this.fireOf(rm).ceilH) : null); },
  /** The room's fire use (PlanBdRules.ROOM_USES id) from its shared use, else an older file's own fire use. */
  useOf(rm) { return (typeof RoomUses !== 'undefined' && RoomUses.fireUse(rm)) || this.fireOf(rm).use || null; },
  useName(id) { const u = PlanBdRules.ROOM_USES.find(x => x.id === id); return u ? u.name : 'Not set'; },
  _detName(t) { return (this.DETECTORS.find(d => d[0] === t) || [t, t])[1]; },
  _useOptions(v) {
    return `<option value=""${v ? '' : ' selected'}>Not set (Other)</option>` + PlanBdRules.ROOM_USES.map(u => `<option value="${u.id}"${u.id === v ? ' selected' : ''}>${escHtml(u.name)}</option>`).join('');
  },
  _detOptions(v, use) {
    const auto = PlanBdRules.detectorFor(use || 'other', this.settings().useDetector).type;
    return `<option value="auto"${!v || v === 'auto' ? ' selected' : ''}>Auto (${escHtml(this._detName(auto).toLowerCase())} for this use)</option>`
      + this.DETECTORS.map(([id, name]) => `<option value="${id}"${id === v ? ' selected' : ''}>${name}</option>`).join('');
  },

  /** The Fire detection block on a room's panel (Building plan, indoor rooms). Use and ceiling height are the shared room fields above it. */
  roomPanelHtml(rm) {
    if (!this.isIndoor(rm)) return '';
    const f = this.fireOf(rm), use = this.useOf(rm);
    return `<div class="plan-props-sec">Fire detection</div>
      <div class="plan-field"><label class="plan-field-label">Detection</label><select data-fire="detector">${this._detOptions(f.detector, use)}</select></div>
      <div class="plan-field"><label class="plan-field-label">Background noise <span class="plan-field-unit">(dB(A))</span></label><input type="number" min="0" max="130" step="1" data-fire="backgroundDb" value="${escHtml(f.backgroundDb != null ? f.backgroundDb : '')}" placeholder="normal"></div>
      <div class="plan-field plan-field-check"><label><input type="checkbox" data-fire="visual"${f.visual ? ' checked' : ''}> Visual alarm (people who may not hear the sounders)</label></div>
      <div class="plan-field plan-field-check"><label title="For categories L2–L5 and P2: this room gets detectors even where the category would leave it out"><input type="checkbox" data-fire="cover"${f.cover ? ' checked' : ''}> Detectors in this room (picked, for L2–L5 and P2)</label></div>`;
  },
  /** A change in that block: true when it was one of its fields. */
  onRoomField(e, rm) {
    const k = e.target.dataset && e.target.dataset.fire;
    if (!k || !rm) return false;
    const commit = e.type === 'change';
    if (e.target.tagName === 'SELECT' && !commit) return true;
    this.setRoomFire(rm, k, e.target.type === 'checkbox' ? e.target.checked : e.target.value);
    if (commit) {
      PlanMarkup.snapshot(); PlanMarkup.markDirty();
      if (k === 'use' && typeof PlanUI !== 'undefined') PlanUI.renderProps();   // the Auto detection option names the new use's type
    }
    return true;
  },
  setRoomFire(rm, k, v) {
    if (typeof RoomUses !== 'undefined' && (k === 'use' || k === 'ceilH')) {   // shared room facts
      if (k === 'ceilH') RoomUses.setCeil(rm, v);
      else RoomUses.setUse(rm, RoomUses.byId(v) ? v : (RoomUses.FROM_FIRE[v] || ''), typeof RoomLighting !== 'undefined' ? RoomLighting.applyTask.bind(RoomLighting) : null);
      if (rm.fire && !Object.keys(rm.fire).length) delete rm.fire;
      return;
    }
    const f = rm.fire = rm.fire || {};
    if (k === 'ceilH' || k === 'backgroundDb') { const n = parseFloat(v); if (n > 0) f[k] = n; else delete f[k]; }
    else if (k === 'visual' || k === 'cover') { if (v) f[k] = true; else delete f[k]; }
    else if (k === 'detector') { if (v && v !== 'auto') f.detector = v; else delete f.detector; }
    else if (k === 'use') { if (v) f.use = v; else delete f.use; }
    if (!Object.keys(f).length) delete rm.fire;
  },

  // ── Pure: the engine's model ──────────────────────────────────────────
  // input: { pm, f (m per px), doors: [{ x, y, ux, uy, w, t, exit }] in metres, settings }
  buildModel(input) {
    const { pm, f } = input, st = input.settings;
    if (!(f > 0)) return { error: 'Set the plan scale first (Underlays › Calibrate from a known length).' };
    const m = v => +(v * f).toFixed(4);
    const rooms = (pm.rooms || []).filter(r => this.isIndoor(r)).map(r => {
      const fi = this.fireOf(r);
      return { id: r.id, name: r.name || 'Room', poly: r.points.map(p => [m(p.x), m(p.y)]), use: this.useOf(r), ceilH: this.ceilOf(r),
        detector: fi.detector || 'auto', backgroundDb: fi.backgroundDb != null ? fi.backgroundDb : null, visual: !!fi.visual,
        escape: typeof RoomUses !== 'undefined' ? RoomUses.escapeOf(r) : undefined, cover: !!fi.cover };
    });
    const zones = (pm.fireZones || []).filter(z => (z.points || []).length >= 3).map(z => ({ id: z.id, name: z.name || '', points: z.points.map(p => [m(p.x), m(p.y)]) }));
    const hand = (pm.elements || []).filter(e => this.FIRE_TYPES.includes(e.type) && e.auto !== 'fire').map(e => ({ id: e.id, type: e.type, x: m(e.x), y: m(e.y) }));
    const model = { basis: st.basis, settings: { category: st.category, useDetector: st.useDetector, reduced: !!st.reduced, sounderDb: st.sounderDb, doorLossDb: st.doorLossDb, defaultCeilH: st.defaultCeilH, defaultBackgroundDb: st.defaultBackgroundDb },
      rooms, doors: input.doors || [], zones, hand };
    if (!rooms.length) return { model, error: 'No rooms on this floor. Draw or detect the rooms first.', noRooms: true };
    model.rooms = PlanBdFire.coverRooms(model);   // the system category: which rooms get detectors
    return { model };
  },
  // The doors and openings in the walls, in metres; a door in an outside wall is an exit.
  _doors(f) {
    if (typeof PlanWalls === 'undefined' || !(f > 0)) return [];
    const out = [];
    for (const w of PlanWalls.walls()) {
      if (!(w.openings || []).length) continue;
      const g = PlanWalls._geo(w); if (!g) continue;
      for (const op of w.openings) {
        if (op.type === 'window') continue;
        const sp = PlanWalls._span(w, op, f, g); if (!sp) continue;
        out.push({ x: +((g.a.x + g.ux * sp.c) * f).toFixed(4), y: +((g.a.y + g.uy * sp.c) * f).toFixed(4), ux: g.ux, uy: g.uy, w: op.w || 0.9, t: w.t || 0.2, exit: w.kind === 'external' });
      }
    }
    return out;
  },

  // ── Pure: the preview ─────────────────────────────────────────────────
  previewSvg(model, result) {
    const pts = [];
    for (const r of model.rooms) pts.push(...r.poly);
    for (const z of model.zones) pts.push(...z.points);
    if (!pts.length) return '';
    const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
    const pad = 1.5, x0 = Math.min(...xs) - pad, y0 = Math.min(...ys) - pad, w = Math.max(...xs) - x0 + pad, h = Math.max(...ys) - y0 + pad;
    const sw = Math.max(w, h) / 400, n2 = v => v.toFixed(2), poly = P => P.map(p => n2(p[0]) + ',' + n2(p[1])).join(' ');
    const rr = new Map(((result && result.rooms) || []).map(r => [r.id, r]));
    const failRoom = new Set(((result && result.checks) || []).filter(c => c.severity === 'fail' && c.roomId).map(c => c.roomId));
    let s = '';
    for (const r of model.rooms) s += `<polygon points="${poly(r.poly)}" fill="${failRoom.has(r.id) ? 'rgba(180,35,44,.10)' : '#fff'}" stroke="#1c2330" stroke-width="${n2(sw * 1.4)}"/>`;
    // coverage circles, clipped to their room
    let defs = '';
    for (const r of model.rooms) {
      const res = rr.get(r.id); if (!res || !res.radius) continue;
      const dets = (res.detectors || []).concat(res.hand ? model.hand.filter(hd => PlanBdFire.DETECTOR_ELEMENTS.includes(hd.type) && PlanBdGeom.inside(r.poly, [hd.x, hd.y])).map(hd => [hd.x, hd.y]) : []);
      if (!dets.length) continue;
      const cid = 'pbfc-' + r.id.replace(/[^\w-]/g, '');
      defs += `<clipPath id="${cid}"><polygon points="${poly(r.poly)}"/></clipPath>`;
      s += `<g clip-path="url(#${cid})">` + dets.map(d => `<circle cx="${n2(d[0])}" cy="${n2(d[1])}" r="${n2(res.radius)}" fill="rgba(220,38,38,.06)" stroke="rgba(220,38,38,.35)" stroke-width="${n2(sw * 0.7)}"/>`).join('') + '</g>';
      for (const u of (res.coverage && !res.coverage.pass ? res.coverage.uncovered : []).slice(0, 200)) s += `<circle cx="${n2(u[0])}" cy="${n2(u[1])}" r="${n2(sw * 1.6)}" fill="#b4232c"/>`;
    }
    for (const z of model.zones) {
      const i = model.zones.indexOf(z), c = (typeof PlanFireZones !== 'undefined' ? PlanFireZones.COLORS : ['#dc2626'])[i % 8];
      s += `<polygon points="${poly(z.points)}" fill="none" stroke="${c}" stroke-width="${n2(sw * 2)}" stroke-dasharray="${n2(sw * 8)} ${n2(sw * 3)}"/>`;
      const tl = z.points.reduce((a, b) => (b[1] < a[1] || (b[1] === a[1] && b[0] < a[0])) ? b : a);
      s += `<text x="${n2(tl[0] + sw * 3)}" y="${n2(tl[1] + sw * 10)}" font-size="${n2(sw * 9)}" font-weight="700" fill="${c}">${escHtml(z.name)}</text>`;
    }
    const glyph = (d, hollow) => {
      const c = this.COLORS[d.type] || '#dc2626', x = d.x, y = d.y, r = sw * 3.2, fill = hollow ? '#fff' : c;
      if (d.type === 'bd_call') return `<rect x="${n2(x - r)}" y="${n2(y - r)}" width="${n2(r * 2)}" height="${n2(r * 2)}" fill="${escHtml(fill)}" stroke="${c}" stroke-width="${n2(sw)}"/>`;
      if (d.type === 'bd_sounder' || d.type === 'bd_soundersstrobe' || d.type === 'bd_strobe') return `<path d="M${n2(x)} ${n2(y - r * 1.2)} L${n2(x + r * 1.1)} ${n2(y + r * 0.8)} L${n2(x - r * 1.1)} ${n2(y + r * 0.8)} Z" fill="${escHtml(fill)}" stroke="${c}" stroke-width="${n2(sw)}"/>`;
      return `<circle cx="${n2(x)}" cy="${n2(y)}" r="${n2(r)}" fill="${escHtml(fill)}" stroke="${c}" stroke-width="${n2(sw)}"/>`;
    };
    for (const hd of model.hand) s += glyph(hd, true);
    for (const d of (result && result.devices) || []) s += glyph(d, false);
    return `<svg viewBox="${n2(x0)} ${n2(y0)} ${n2(w)} ${n2(h)}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Floor preview: detectors with their coverage circles, call points, sounders and fire zones; uncovered points in red"><defs>${defs}</defs>${s}</svg>`;
  },

  // ── Dialog ────────────────────────────────────────────────────────────
  _seq: 0, _cache: new Map(),
  _input() {
    const pm = AppState.planMarkup, f = PlanEngine.factor();
    return { pm, f, doors: this._doors(f), settings: this.settings(pm) };
  },
  open() {
    if (AppState.planMarkup.settings.domain !== 'building') { UI.toast('Auto fire detection works on a Building plan.', 'info'); return; }
    if (this._m) this._m.remove();
    const m = document.createElement('div');
    m.className = 'modal';
    m.setAttribute('role', 'dialog'); m.setAttribute('aria-modal', 'true'); m.setAttribute('aria-label', 'Auto fire detection');
    m.style.display = 'flex'; m.style.zIndex = '3000';
    m.innerHTML = `<div class="modal-content pba pbf" style="display:flex;flex-direction:column;max-height:92vh">
      <div class="modal-header"><h3>Auto fire detection</h3><button class="modal-close" data-pbf="close" aria-label="Close">&times;</button></div>
      <div class="pba-body"><div class="pba-view" id="pbf-view"></div><div class="pba-panel" id="pbf-panel"></div></div></div>`;
    document.body.appendChild(m);
    this._m = m;
    m.addEventListener('click', e => { if (e.target === m || e.target.closest('[data-pbf="close"]')) this.close(); else this._onClick(e); });
    m.addEventListener('keydown', e => { if (e.key === 'Escape') this.close(); });
    m.addEventListener('change', e => this._onChange(e));
    this._result = null;
    this._renderPanel();
    this.run();
    const c = m.querySelector('.modal-close'); if (c) c.focus();
  },
  close() { this._seq++; if (this._m) { this._m.remove(); this._m = null; } },

  _onChange(e) {
    const t = e.target, st = this.settings();
    if (t.dataset.pbfSet) {
      const k = t.dataset.pbfSet;
      if (t.type === 'checkbox') st[k] = t.checked;
      else if (k === 'basis' || k === 'category') st[k] = t.value;
      else { const v = parseFloat(t.value); if (!(v >= 0)) return; st[k] = v; }
    } else if (t.dataset.pbfUse) {
      if (t.value) st.useDetector[t.dataset.pbfUse] = t.value; else delete st.useDetector[t.dataset.pbfUse];
    } else if (t.dataset.pbfRoom) {
      const rm = (AppState.planMarkup.rooms || []).find(r => r.id === t.dataset.pbfRoom); if (!rm) return;
      this.setRoomFire(rm, t.dataset.pbfField, t.value);
      PlanMarkup.snapshot();
    } else return;
    PlanMarkup.markDirty();
    this._renderPanel();
    this.run();
  },
  _onClick(e) {
    const sg = e.target.closest('[data-space-go]');
    if (sg) { this.close(); PlanSpace.arm(sg.dataset.spaceGo); return; }
    const fx = e.target.closest('[data-pbf-fix]');
    if (fx) { this._applyFix(JSON.parse(fx.dataset.pbfFix)); return; }
    const go = e.target.closest('[data-pbf-room-go]');
    if (go) { const id = go.dataset.pbfRoomGo; this.close(); PlanMarkup.selectOnly(id); if (PlanMarkup.zoomToSelection) PlanMarkup.zoomToSelection(); return; }
    if (e.target.closest('[data-pbf="schedule"]') && typeof RoomSchedule !== 'undefined') { RoomSchedule.open({ onClose: () => { if (this._m) { this._renderPanel(); this.run(); } } }); return; }
    if (e.target.closest('[data-pbf="create"]')) this._create();
  },
  _applyFix(fix) {
    const pm = AppState.planMarkup, rm = (pm.rooms || []).find(r => r.id === fix.room);
    if (!rm) return;
    if (fix.detector) this.setRoomFire(rm, 'detector', fix.detector);
    if (fix.addAt) {                                         // a room checked as placed by hand: one more detector, placed by hand, at its worst point
      const f = PlanEngine.factor(), res = this._result && this._result.rooms.find(r => r.id === rm.id);
      const type = PlanBdFire.ELEMENT[(res && res.type) || 'smoke'] || 'bd_smoke';
      pm.elements.push({ id: AppState.planGenId('pmel'), type, x: fix.addAt[0] / f, y: fix.addAt[1] / f, rotation: 0, name: PlanMarkup.nextName(type), reticId: null, props: PLAN_DEFS.defaults(type) });
      PlanEngine.requestDraw({ fg: true });
    }
    PlanMarkup.snapshot(); PlanMarkup.markDirty();
    this._renderPanel();
    this.run();
  },

  _key(basis, room, st, hand, fa) { return JSON.stringify([basis, room, st.useDetector, st.defaultCeilH, hand || null, Math.round(fa)]); },
  async run() {
    const m = this._m; if (!m) return;
    const my = ++this._seq;
    const built = this.buildModel(this._input());
    const out = m.querySelector('#pbf-result'), view = m.querySelector('#pbf-view');
    this._result = null; this._model = built.model || null;
    if (built.error) { view.innerHTML = built.model ? this.previewSvg(built.model, null) : '';
      out.innerHTML = built.noRooms && typeof PlanSpace !== 'undefined' ? PlanSpace.emptyHtml('Detectors are laid out room by room: draw the rooms (their walls and doors too), or detect them from the architect’s DXF.') : `<div class="pba-empty">${escHtml(built.error)}</div>`;
      this._syncCreate(); return; }
    const model = built.model, st = PlanBdFire.settingsOf(model.settings), basis = model.basis;
    view.innerHTML = this.previewSvg(model, null);
    if (!PlanBdRules.ready(basis)) { out.innerHTML = '<div class="pba-empty">This design basis has no rule tables yet.</div>'; this._syncCreate(); return; }
    const hb = PlanBdFire.handByRoom(model.rooms, model.hand), fa = PlanBdFire.floorArea(model.rooms), rooms = [];
    let t0 = performance.now();
    for (let i = 0; i < model.rooms.length; i++) {
      const r = model.rooms[i], k = this._key(basis, r, st, hb.get(r.id), fa);
      let res = this._cache.get(k);
      if (!res) {
        if (performance.now() - t0 > 60) {                   // let the page breathe between rooms
          out.innerHTML = `<div class="pba-empty">Laying out detectors… room ${i + 1} of ${model.rooms.length}</div>`;
          await new Promise(r2 => setTimeout(r2, 0));
          if (my !== this._seq || !this._m) return;
          t0 = performance.now();
        }
        res = PlanBdFire.designRoom(basis, r, st, hb.get(r.id), fa);
        if (this._cache.size > 500) this._cache.clear();
        this._cache.set(k, res);
      }
      rooms.push(res);
    }
    const result = PlanBdFire.finish(model, rooms);
    if (my !== this._seq || !this._m) return;
    this._result = result;
    view.innerHTML = this.previewSvg(model, result);
    this._renderResult(result);
    this._syncCreate();
  },

  _renderPanel() {
    const m = this._m; if (!m) return;
    const st = this.settings(), pm = AppState.planMarkup;
    const rooms = (pm.rooms || []).filter(r => this.isIndoor(r)), unset = rooms.filter(r => !this.useOf(r)).length;
    const num = (k, label, step = 1, unit = '') => `<label class="pba-num">${label}${unit ? ` <small>${unit}</small>` : ''}<input type="number" min="0" step="${step}" value="${escHtml(st[k])}" data-pbf-set="${k}"></label>`;
    const catList = PlanBdFire.categoriesFor(st.basis), cat = catList.some(c => c.id === st.category) ? st.category : 'L1';
    const cats = catList.map(c => `<option value="${c.id}"${c.id === cat ? ' selected' : ''}>${escHtml(c.name)}</option>`).join(''), catDesc = (catList.find(c => c.id === cat) || {}).desc || '';
    const basis = PlanBdRules.bases().map(b => `<option value="${b.id}"${b.id === st.basis ? ' selected' : ''}>${escHtml(b.name)}</option>`).join('');
    const covModel = rooms.length ? this.buildModel(this._input()).model : null;   // which rooms the category gives detectors
    const roomRows = rooms.map(r => {
      const shared = typeof RoomUses !== 'undefined', h = this.ceilOf(r), cov = covModel && (covModel.rooms || []).find(x => x.id === r.id);
      return `<tr><td><button type="button" class="pba-link" data-pbf-room-go="${escHtml(r.id)}" title="Close and select this room">${escHtml(r.name || 'Room')}</button></td>
        <td>${escHtml(shared ? RoomUses.nameOf(r.use || (RoomUses.rowOf(r) || {}).id) : this.useName(this.fireOf(r).use))}</td>
        <td>${h ? escHtml(h) : `<span class="rsch-from">${escHtml(st.defaultCeilH)} assumed</span>`}</td>
        <td>${cov && cov.covered === false ? '<span class="rsch-from">No</span>' : 'Yes'}</td></tr>`;
    }).join('');
    const uses = PlanBdRules.ROOM_USES.map(u => {
      const cur = st.useDetector[u.id] || '';
      return `<tr><td title="${escHtml(u.why)}">${escHtml(u.name)}</td><td><select data-pbf-use="${u.id}" aria-label="Detector for ${escHtml(u.name)}"><option value=""${cur ? '' : ' selected'}>${escHtml(this._detName(u.detector))} (default)</option>${this.DETECTORS.filter(d => d[0] !== 'none').map(([id, n]) => `<option value="${id}"${cur === id ? ' selected' : ''}>${n}</option>`).join('')}</select></td></tr>`;
    }).join('');
    m.querySelector('#pbf-panel').innerHTML = `
      <section><h4>Design basis</h4><select data-pbf-set="basis" aria-label="Design basis" style="width:100%">${basis}</select></section>
      <section><h4>System category</h4><select data-pbf-set="category" aria-label="System category" style="width:100%">${cats}</select><small class="pba-note">${escHtml(catDesc)}. Call points and sounders go in every category.${['L2', 'L3', 'L4', 'L5', 'P2'].includes(cat) ? ' Pick more rooms with “Detectors in this room” on a room’s panel.' : ''}</small></section>
      <details class="pba-rules"${unset ? ' open' : ''}><summary>Rooms <small>${rooms.length}${unset ? ` · ${unset} without a use` : ''}</small></summary>
        <div class="pbf-scroll"><table class="pbf-table"><thead><tr><th>Room</th><th>Use</th><th>Ceiling (m)</th><th>Detectors</th></tr></thead><tbody>${roomRows || '<tr><td colspan="4">No rooms on this floor.</td></tr>'}</tbody></table></div>
        <button type="button" class="plan-btn" data-pbf="schedule" style="margin-top:6px">Edit use, ceiling and escape routes in the room schedule…</button>
        <small class="pba-note">Use, ceiling height and escape route are shared with Lighting, WiFi, CCTV and Auto circuits. Detection type, background noise, the visual alarm and picking a room for detectors are on each room's panel.</small>
      </details>
      <details class="pba-rules"><summary>Detector per use</summary>
        <table class="pbf-table"><tbody>${uses}</tbody></table>
        <small class="pba-note">A project default, not a rule of the standard: change any row. A room's own Detection choice wins.</small>
      </details>
      <details class="pba-rules"><summary>Call points and sounders</summary>
        <label class="pbf-check"><input type="checkbox" data-pbf-set="reduced"${st.reduced ? ' checked' : ''}> Shorter call-point distances (limited mobility, or fire may develop quickly)</label>
        <div class="pba-grid">
          ${num('sounderDb', 'Sounder output', 1, 'dB(A) at 1 m')}
          ${num('doorLossDb', 'Lost through a door', 1, 'dB')}
          ${num('defaultCeilH', 'Ceiling where none set', 0.1, 'm')}
          ${st.basis === 'nfpa72' ? num('defaultBackgroundDb', 'Ambient where none set', 1, 'dB(A)') : ''}
        </div>
        <small class="pba-note">The sound level falls 6 dB each time the distance doubles from the sounder; a sounder in the next room counts through the door between them. Take the output from the sounder's data sheet.</small>
      </details>
      <div id="pbf-result"></div>
      <div class="pba-foot"><button class="btn-small btn-primary" data-pbf="create" disabled>Create</button>
        <small>Replaces what Auto fire detection made on this floor before. Fire devices you placed by hand are kept. One undo step.</small></div>`;
  },

  _renderResult(res) {
    const m = this._m; if (!m) return;
    const t = res.totals || {}, out = m.querySelector('#pbf-result');
    const sev = { fail: 'Fail', warn: 'Warn', info: 'Note', pass: 'Pass' };
    const rooms = new Map(this._model.rooms.map(r => [r.id, r]));
    const fixBtn = c => {
      if (!c.fix) return '';
      if (c.fix.detector) return `<button type="button" class="btn-small" data-pbf-fix='${escHtml(JSON.stringify(c.fix))}'>Use ${escHtml(this._detName(c.fix.detector).toLowerCase())}</button>`;
      if (c.fix.addAt && rooms.get(c.fix.room) && (res.rooms.find(r => r.id === c.fix.room) || {}).hand) return `<button type="button" class="btn-small" data-pbf-fix='${escHtml(JSON.stringify(c.fix))}'>Add one there</button>`;
      return '';
    };
    const passes = res.checks.filter(c => c.severity === 'pass'), rest = res.checks.filter(c => c.severity !== 'pass');
    const row = c => `<div class="pba-chk pba-${escHtml(c.severity)}"><b>${sev[c.severity] || c.severity}</b><span>${escHtml(c.text)}</span>${fixBtn(c)}</div>`;
    out.innerHTML = `<div class="pba-tiles pbf-tiles"><div><b>${t.detectors || 0}</b><small>detectors</small></div><div><b>${t.calls || 0}</b><small>call points</small></div><div><b>${t.sounders || 0}</b><small>sounders${t.visual ? ` · ${t.visual} with strobe` : ''}</small></div></div>
      <section><h4>Checks</h4>${rest.map(row).join('')}${passes.length ? `<details${rest.length ? '' : ' open'}><summary>${passes.length} passed</summary>${passes.map(row).join('')}</details>` : ''}</section>`;
  },
  _syncCreate() {
    const m = this._m; if (!m) return;
    const b = m.querySelector('[data-pbf="create"]'), r = this._result, n = r ? r.devices.length : 0;
    b.disabled = !n;
    b.textContent = n ? `Create ${n} fire device${n === 1 ? '' : 's'}` : 'Create';
  },

  /** Write the result on the active floor: what an earlier Create made goes, the new devices come in tagged auto: 'fire'. */
  create(result) {
    const pm = AppState.planMarkup, f = PlanEngine.factor();
    const old = new Set(pm.elements.filter(e => e.auto === 'fire').map(e => e.id));
    for (let i = pm.elements.length - 1; i >= 0; i--) if (old.has(pm.elements[i].id)) pm.elements.splice(i, 1);   // in place: the array is the active floor's own
    for (const id of old) PlanMarkup.selectedIds.delete(id);
    if (typeof Sync !== 'undefined' && Sync.markDeleted) for (const id of old) Sync.markDeleted('plan', id);
    let n = 0;
    for (const d of result.devices) {
      const props = Object.assign({}, PLAN_DEFS.defaults(d.type));
      if (d.zone) props.zone = d.zone;
      pm.elements.push({ id: AppState.planGenId('pmel'), type: d.type, x: d.x / f, y: d.y / f, rotation: 0, name: PlanMarkup.nextName(d.type), reticId: null, props, auto: 'fire' });
      n++;
    }
    PlanMarkup.snapshot(); PlanMarkup.markDirty();
    if (typeof PlanUI !== 'undefined') { PlanUI.renderProps(); PlanUI.renderPalette(); }
    PlanEngine.requestDraw({ fg: true });
    return { made: n, removed: old.size };
  },
  _create() {
    const res = this._result; if (!res) return;
    try {
      const o = this.create(res);
      this.close();
      UI.toast(`Placed ${o.made} fire device${o.made === 1 ? '' : 's'}${o.removed ? ` (replacing ${o.removed} from before)` : ''}.`, 'info');
    } catch (e) {
      UI.toast(`Could not place the fire devices: ${e.message}`, 'warn');
    }
  },
};

if (typeof module !== 'undefined' && module.exports) module.exports = PlanBdFireUI;
