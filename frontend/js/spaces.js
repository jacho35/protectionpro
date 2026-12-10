/* ProtectionPro — Spaces tab (UI integration spec 4.3): every room, outdoor area, fence and roof of the project, on every floor, in one table.
 *
 * Set a room's use and ceiling height once, here, and Lighting, WiFi, CCTV and Fire read it (RoomUses). Each tool keeps its own override and
 * the table marks it. A click on a name goes to the space on the plan. The tab reads the plan's own data (`pm.floors[].data.rooms`, the solar
 * roofs) and writes only through PlanSpace.setShared on the floor that holds the room (it switches to that floor first, so the plan's undo
 * and autosave work as they do from the plan). It stores nothing of its own.
 *
 * `rows(pm, env)` is pure (node test testing/unit/spaces.test.js). env = { lightRows(): [{ id, verdict, stale }], wifi(room), cctv(room), fire(room),
 *   useName(room), scaleOf(floorData) }.
 */
const SpacesWS = (() => {
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const KIND = { room: 'Room', outdoor: 'Outdoor area', fence: 'Fence', perimeter: 'Fence', escape: 'Escape route', sports: 'Sports field', obtrusive: 'Obtrusive-light check' };
  const isRoom = (r) => !r.kind || r.kind === 'room';
  const polyArea = (pts) => { let a = 0; for (let i = 0; i < pts.length; i++) { const p = pts[i], q = pts[(i + 1) % pts.length]; a += p.x * q.y - q.x * p.y; } return Math.abs(a) / 2; };

  /** All spaces of a plan: [{ id, floorId, floor, name, kind, kindName, area, use, useName, ceil, light, wifi, cctv, fire, status, own: {wifi, cctv} }]. */
  function rows(pm, env) {
    env = env || {};
    const lights = new Map(((env.lightRows && env.lightRows()) || []).map(r => [r.id, r]));
    const floors = Array.isArray(pm.floors) && pm.floors.length ? pm.floors : [{ id: pm.activeFloorId || 'f', name: 'Plan', data: pm }];
    const out = [], seen = new Set();
    for (const fl of floors) {
      const d = fl.data || fl;
      const f = env.scaleOf ? env.scaleOf(d) : (d.scale && +d.scale.factor) || 0;
      for (const r of d.rooms || []) {
        if (!r || seen.has(r) || !(r.points || []).length) continue; seen.add(r);
        const kind = r.kind || 'room';
        if (kind === 'obtrusive') continue;
        const lr = lights.get(r.id) || null;
        const indoor = isRoom(r);
        const light = lr ? (lr.verdict === 'Pass' || lr.verdict === 'Fail' ? (lr.verdict === 'Fail' ? 'Fails' : lr.stale ? 'Out of date' : 'Passes') : 'Not calculated') : (kind === 'room' || kind === 'outdoor' ? 'Not calculated' : '');
        const w = indoor && env.wifi ? env.wifi(r) : null, c = (indoor || kind === 'outdoor') && env.cctv ? env.cctv(r) : null;
        let status = 'ok';
        if (indoor && !r.use) status = 'bad';
        else if (light === 'Fails' || light === 'Out of date' || light === 'Not calculated') status = 'warn';
        out.push({ id: r.id, floorId: fl.id, floor: fl.name || fl.id, name: r.name || KIND[kind] || kind, kind, kindName: KIND[kind] || kind,
          area: f && r.points.length >= 3 ? polyArea(r.points) * f * f : null, use: r.use || '', useName: indoor ? (env.useName ? env.useName(r) : r.use || '') : '',
          ceil: Number(r.ceilH) > 0 ? Number(r.ceilH) : null, light, wifi: w, cctv: c, fire: indoor && env.fire ? env.fire(r) : '', status, indoor });
      }
    }
    const solar = (pm.settings && pm.settings.solar) || {};
    for (const rf of solar.roofs || []) {
      if (!rf || !(rf.points || []).length) continue;
      out.push({ id: rf.id, floorId: null, floor: 'Roofs', name: rf.name || 'Roof', kind: 'roof', kindName: rf.shape === 'ground' ? 'Ground array' : 'Roof', area: null, use: '', useName: '', ceil: null, light: '', wifi: null, cctv: null, fire: '',
        pv: rf.use === false ? 'Left out' : rf.array ? 'Panels placed' : 'No panels yet', status: rf.use === false || rf.array ? 'ok' : 'warn', indoor: false });
    }
    return out;
  }
  /** The picked indoor rooms grouped by floor, in floor order: [{ floorId, ids: [...] }]. Roofs, outdoor areas and fences take no use, so they are left out. */
  function groupByFloor(list, picked) {
    const out = [], at = new Map();
    for (const r of list) {
      if (!r.indoor || !picked.has(r.id) || !r.floorId) continue;
      if (!at.has(r.floorId)) { at.set(r.floorId, { floorId: r.floorId, ids: [] }); out.push(at.get(r.floorId)); }
      at.get(r.floorId).ids.push(r.id);
    }
    return out;
  }
  const counts = (rs) => ({ total: rs.length, bad: rs.filter(r => r.status === 'bad').length, warn: rs.filter(r => r.status === 'warn').length, ok: rs.filter(r => r.status === 'ok').length });

  // ── DOM ──
  let active = false, built = false, filter = { floor: '', kind: '', attn: false };
  const picked = new Set();
  const host = () => document.getElementById('spaces-workspace');
  function env() {
    const pm = AppState.planMarkup, S = pm.settings || {};
    const wu = (S.wifi && S.wifi.uses) || {}, cu = (S.cctv && S.cctv.uses) || {};
    return {
      lightRows: () => (typeof Issues !== 'undefined' && Issues.lightRows ? Issues.lightRows() : []),
      scaleOf: (d) => (d.scale && +d.scale.factor) || 0,
      useName: (r) => { const u = RoomUses.rowOf(r); return u ? u.name : ''; },
      wifi: (r) => { const k = RoomUses.wifiUse(r, wu); return { name: (typeof WifiEngine !== 'undefined' && WifiEngine.DEFAULTS.uses[k]) ? WifiEngine.DEFAULTS.uses[k].name : k, own: !!wu[r.id] }; },
      cctv: (r) => { const k = RoomUses.cctvUse(r, cu); return { name: (typeof CctvEngine !== 'undefined' && CctvEngine.USES[k]) ? CctvEngine.USES[k].name : k, own: !!cu[r.id] }; },
      fire: (r) => { const fd = r.fire && r.fire.detector; return fd && fd !== 'auto' ? (fd === 'none' ? 'None' : fd) : 'Auto'; },
    };
  }
  function activate() {
    active = true; mount();
    const tb = document.getElementById('toolbar'), ws = host(); if (tb && ws) ws.style.top = tb.offsetHeight + 'px';
    render();
  }
  function deactivate() { active = false; }
  function refresh() { if (active) render(); }
  function mount() {
    if (built) return; const h = host(); if (!h) return; built = true;
    h.innerHTML = '<div class="sp-scroll"><main class="sp-main" id="sp-main"></main></div>';
    h.addEventListener('click', onClick); h.addEventListener('change', onChange);
  }
  function tag(x, own) { return x ? `<span class="${own ? 'sp-own' : 'sp-from'}" title="${own ? 'Set in that tool: it departs from the room’s use' : 'From the room’s use'}">${esc(x.name)}${own ? ' ✎' : ''}</span>` : '<span class="sp-na">–</span>'; }
  function render() {
    const h = document.getElementById('sp-main'); if (!h) return;
    const all = rows(AppState.planMarkup, env()), c = counts(all);
    const floors = [...new Set(all.map(r => r.floor))], kinds = [...new Set(all.map(r => r.kindName))];
    const list = all.filter(r => (!filter.floor || r.floor === filter.floor) && (!filter.kind || r.kindName === filter.kind) && (!filter.attn || r.status !== 'ok'));
    for (const id of [...picked]) if (!all.some(r => r.id === id)) picked.delete(id);
    const pickable = list.filter(r => r.indoor);
    const tr = list.map(r => `<tr data-sp-row="${esc(r.id)}"${picked.has(r.id) ? ' class="on"' : ''}>
      <td>${r.indoor ? `<input type="checkbox" data-sp-pick="${esc(r.id)}"${picked.has(r.id) ? ' checked' : ''} aria-label="Pick ${esc(r.name)}">` : ''}</td>
      <td>${esc(r.floor)}</td>
      <td><button type="button" class="sp-name" data-sp-go="${esc(r.id)}" data-floor="${esc(r.floorId || '')}" data-kind="${esc(r.kind)}" title="Show on the plan">${esc(r.name)}</button></td>
      <td>${esc(r.kindName)}</td>
      <td class="num">${r.area != null ? r.area.toFixed(1) : '–'}</td>
      <td>${r.indoor ? `<select data-sp-set="use" data-id="${esc(r.id)}" data-floor="${esc(r.floorId)}" aria-label="Use of ${esc(r.name)}">${RoomUses.options(r.use)}</select>` : '<span class="sp-na">–</span>'}</td>
      <td>${r.indoor ? `<input type="number" min="1.5" max="40" step="0.1" data-sp-set="ceilH" data-id="${esc(r.id)}" data-floor="${esc(r.floorId)}" value="${r.ceil != null ? r.ceil : ''}" placeholder="not set" aria-label="Ceiling height of ${esc(r.name)}">` : '<span class="sp-na">–</span>'}</td>
      <td>${r.kind === 'roof' ? esc(r.pv) : esc(r.light || '–')}</td>
      <td>${tag(r.wifi, r.wifi && r.wifi.own)}</td><td>${tag(r.cctv, r.cctv && r.cctv.own)}</td>
      <td>${esc(r.fire || '–')}</td>
      <td><span class="sp-dot sp-${r.status}" title="${r.status === 'bad' ? 'No use set' : r.status === 'warn' ? 'A study has no current result' : 'All set'}"></span></td></tr>`).join('');
    h.innerHTML = `<div class="sp-head"><div><h1>Spaces</h1><div class="sp-sub">Set each space once. Lighting, WiFi, CCTV and Fire read these values. A ✎ marks a value that a tool overrides.</div></div>
      <div class="sp-pills"><span class="sp-pill">${c.total} spaces</span>${c.bad ? `<span class="sp-pill bad">${c.bad} without a use</span>` : ''}${c.warn ? `<span class="sp-pill warn">${c.warn} need attention</span>` : ''}${!c.bad && !c.warn ? '<span class="sp-pill ok">All set</span>' : ''}</div></div>
      <div class="sp-bar"><label>Floor <select data-sp-f="floor"><option value="">All</option>${floors.map(f => `<option${filter.floor === f ? ' selected' : ''}>${esc(f)}</option>`).join('')}</select></label>
        <label>Type <select data-sp-f="kind"><option value="">All</option>${kinds.map(k => `<option${filter.kind === k ? ' selected' : ''}>${esc(k)}</option>`).join('')}</select></label>
        <label class="sp-chk"><input type="checkbox" data-sp-f="attn"${filter.attn ? ' checked' : ''}> Needs attention only</label>
        <span class="sp-fill"></span><button type="button" class="plan-btn" data-sp="schedule" title="Bulk edit and CSV for the floor you are on">Room schedule…</button></div>
      <div class="sp-bulk"><span><b>${picked.size}</b> picked</span>
        <label>Use <select data-sp-bulk="use"${picked.size ? '' : ' disabled'}><option value="">Set use…</option>${RoomUses.USES.map(u => `<option value="${u.id}">${esc(u.name)}</option>`).join('')}</select></label>
        <label>Ceiling <input type="number" min="1.5" max="40" step="0.1" data-sp-bulk="ceilH" placeholder="m"${picked.size ? '' : ' disabled'}></label>
        <label>Escape <select data-sp-bulk="escape"${picked.size ? '' : ' disabled'}><option value="">Set…</option><option value="auto">Auto</option><option value="yes">Yes</option><option value="no">No</option></select></label>
        <span class="sp-fill"></span><button type="button" class="plan-btn" data-sp="clear"${picked.size ? '' : ' disabled'}>Clear picks</button></div>
      <div class="sp-card"><table class="sp-table"><thead><tr><th><input type="checkbox" data-sp-pick="*" aria-label="Pick every room shown"${pickable.length && pickable.every(r => picked.has(r.id)) ? ' checked' : ''}></th><th>Floor</th><th>Space</th><th>Type</th><th>Area (m²)</th><th>Use</th><th>Ceiling (m)</th><th>Lighting / PV</th><th>WiFi target</th><th>CCTV target</th><th>Fire</th><th></th></tr></thead>
        <tbody>${tr || `<tr><td colspan="12" class="sp-empty">${all.length ? 'No space matches the filter.' : 'No spaces yet. Draw rooms or outdoor areas on the Floor plans tab, or detect them from the architect’s DXF.'}</td></tr>`}</tbody></table></div>`;
  }
  // Make the floor that holds the room the active one (as the plan expects), then return the room.
  function roomOn(floorId, id) {
    const pm = AppState.planMarkup;
    if (floorId && floorId !== pm.activeFloorId && PlanMarkup.setActiveFloor) PlanMarkup.setActiveFloor(floorId);
    return (AppState.planMarkup.rooms || []).find(r => r.id === id) || null;
  }
  function onChange(e) {
    const t = e.target;
    if (t.dataset.spPick) {
      const rs = rows(AppState.planMarkup, env()).filter(r => r.indoor && (!filter.floor || r.floor === filter.floor) && (!filter.kind || r.kindName === filter.kind) && (!filter.attn || r.status !== 'ok'));
      if (t.dataset.spPick === '*') { for (const r of rs) { if (t.checked) picked.add(r.id); else picked.delete(r.id); } }
      else if (t.checked) picked.add(t.dataset.spPick); else picked.delete(t.dataset.spPick);
      render(); return;
    }
    if (t.dataset.spBulk) {
      const v = t.value; if (v === '' || !picked.size) return;
      const groups = groupByFloor(rows(AppState.planMarkup, env()), picked), key = t.dataset.spBulk;
      const run = () => { for (const g of groups) { const rms = g.ids.map(id => roomOn(g.floorId, id)).filter(Boolean); if (rms.length) PlanSpace.setShared(rms, key, v); } };
      if (typeof ProjectHistory !== 'undefined' && ProjectHistory.group) ProjectHistory.group('Set ' + (key === 'use' ? 'use' : key === 'ceilH' ? 'ceiling' : 'escape route') + ' in Spaces', run); else run();
      if (typeof UI !== 'undefined') UI.toast(`${picked.size} room${picked.size === 1 ? '' : 's'} updated.`, 'success');
      render(); return;
    }
    if (t.dataset.spF) { const k = t.dataset.spF; filter[k] = k === 'attn' ? t.checked : t.value; render(); return; }
    if (t.dataset.spSet) {
      const rm = roomOn(t.dataset.floor, t.dataset.id); if (!rm) return;
      PlanSpace.setShared([rm], t.dataset.spSet, t.value);
      render();
    }
  }
  function onClick(e) {
    if (e.target.closest('[data-sp="clear"]')) { picked.clear(); render(); return; }
    if (e.target.closest('[data-sp="schedule"]')) { if (typeof RoomSchedule !== 'undefined') RoomSchedule.open({ onClose: () => refresh() }); return; }
    const go = e.target.closest('[data-sp-go]'); if (!go) return;
    const id = go.dataset.spGo;
    if (go.dataset.kind === 'roof') { window.switchWorkspace('plan'); setTimeout(() => { const b = [...document.querySelectorAll('.plan-mode-btn')].find(x => x.textContent.trim() === 'Solar'); if (b) b.click(); }, 60); return; }
    window.switchWorkspace('plan');
    setTimeout(() => { if (!roomOn(go.dataset.floor, id)) return; PlanMarkup.selectOnly(id); if (PlanMarkup.zoomToSelection) PlanMarkup.zoomToSelection(); }, 60);
  }
  return { rows, counts, groupByFloor, activate, deactivate, refresh };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = SpacesWS;
