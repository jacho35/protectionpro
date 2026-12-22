/* ProtectionPro — Space card: "Use this space for..." (UI integration spec, phase 2)
 *
 * Right-click a room or outdoor area on the plan > "Use this space for...": a small card at the pointer lists every study that
 * can use the space, what it holds now, and a button per study. The use is changed right there (PlanSpace.setShared, one undo
 * step). Nothing is stored in the card: it reads the room (use, ceiling height, per-tool overrides), Issues.lightRows for the
 * lighting result, and the floor's access points and cameras.
 *
 * `rows(space, ctx)` is pure (node test testing/unit/spacecard.test.js). ctx = { vis(ws), light: lightRow | null, aps, cams,
 *   task: lighting task name, wifi: { name, own }, cctv: { name, own }, fire: text }.
 */
const SpaceCard = (() => {
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const isIndoor = (r) => !!r && (!r.kind || r.kind === 'room');
  const isArea = (r) => !!r && (r.kind === 'outdoor');

  /** The study rows for one space: [{ id, ws, name, state: 'ok'|'warn'|'todo'|'na', text, action: 'Open'|'Add'|null }]. */
  function rows(space, ctx) {
    const vis = ctx.vis || (() => true), out = [];
    const indoor = isIndoor(space), area = isArea(space);
    if (!indoor && !area) return out;
    if (vis('lighting')) {
      const l = ctx.light;
      let state = 'todo', text = `Target: ${ctx.task || 'from the use'} | not calculated`;
      if (l && (l.verdict === 'Pass' || l.verdict === 'Fail')) {
        state = l.verdict === 'Fail' ? 'warn' : l.stale ? 'warn' : 'ok';
        text = `${l.verdict === 'Fail' ? 'Fails' : 'Passes'}${l.stale ? ', out of date' : ''}` + (l.em && l.em.v != null ? ` | Em ${Math.round(l.em.v)} lx` : '');
      }
      out.push({ id: 'lighting', ws: 'lighting', name: 'Lighting', state, text, action: 'Open' });
    }
    if (indoor && vis('wifi')) {
      out.push({ id: 'wifi', ws: 'wifi', name: 'WiFi', state: ctx.aps ? 'ok' : 'todo',
        text: `Target: ${ctx.wifi ? ctx.wifi.name : '-'}${ctx.wifi && ctx.wifi.own ? ' (set in WiFi)' : ''} | ${plural(ctx.aps || 0, 'access point')} on this floor`, action: ctx.aps ? 'Open' : 'Add' });
    }
    if (vis('cctv')) {
      out.push({ id: 'cctv', ws: 'cctv', name: 'CCTV', state: ctx.cams ? 'ok' : 'todo',
        text: `Target: ${ctx.cctv ? ctx.cctv.name : '-'}${ctx.cctv && ctx.cctv.own ? ' (set in CCTV)' : ''} | ${plural(ctx.cams || 0, 'camera')} on this floor`, action: ctx.cams ? 'Open' : 'Add' });
    }
    if (indoor && ctx.fire) out.push({ id: 'fire', ws: null, name: 'Fire detection', state: 'ok', text: ctx.fire, action: null });
    return out;
  }

  // ── DOM ──
  let el = null, curId = null;
  const planPm = () => AppState.planMarkup;
  function ctxFor(r) {
    const pm = planPm(), S = pm.settings || {};
    const lr = (typeof Issues !== 'undefined' && Issues.lightRows) ? Issues.lightRows().find(x => x.id === r.id) : null;
    const els = pm.elements || [];
    let task = null, wifi = null, cctv = null, fire = null;
    try { if (typeof RoomLighting !== 'undefined') { const L = RoomLighting.read(r), T = RoomLighting.task(L.task); task = L.task === 'custom' ? 'Custom' : (T ? T.name : L.task); } } catch (_) { /* no lighting data */ }
    try {
      const wu = (S.wifi && S.wifi.uses) || {}, cu = (S.cctv && S.cctv.uses) || {};
      const wk = RoomUses.wifiUse(r, wu), ck = RoomUses.cctvUse(r, cu);
      wifi = { name: (typeof WifiEngine !== 'undefined' && WifiEngine.DEFAULTS.uses[wk]) ? WifiEngine.DEFAULTS.uses[wk].name : wk, own: !!wu[r.id] };
      cctv = { name: (typeof CctvEngine !== 'undefined' && CctvEngine.USES[ck]) ? CctvEngine.USES[ck].name : ck, own: !!cu[r.id] };
    } catch (_) { /* tools not loaded */ }
    try { const fd = r.fire && r.fire.detector; fire = fd && fd !== 'auto' ? 'Detector: ' + (fd === 'none' ? 'none' : fd) : 'Detector from the use (auto)'; } catch (_) { fire = null; }
    return { vis: (ws) => typeof Workspaces === 'undefined' || Workspaces.isVisible(ws), light: lr, aps: els.filter(e => e.type === 'bd_wap').length, cams: els.filter(e => e.type === 'bd_cctv' || e.type === 'cam').length, task, wifi, cctv, fire };
  }
  function find(id) { return (planPm().rooms || []).find(r => r.id === id) || null; }
  function render() {
    const r = find(curId); if (!el || !r) { close(); return; }
    const f = typeof PlanEngine !== 'undefined' ? PlanEngine.factor() : 0;
    const a = f && PlanEngine._polyArea ? PlanEngine._polyArea(r.points || []) * f * f : null;
    const indoor = isIndoor(r), c = ctxFor(r), rs = rows(r, c);
    const u = indoor && typeof RoomUses !== 'undefined' ? RoomUses.rowOf(r) : null;
    el.innerHTML = `<div class="sc-h"><b>${esc(r.name || (indoor ? 'Room' : 'Outdoor area'))}</b>${a != null ? `<span class="sc-a">${a.toFixed(1)} m²</span>` : ''}<button type="button" class="sc-x" data-sc="close" aria-label="Close">&times;</button></div>`
      + (indoor ? `<label class="sc-use">Use <select data-sc="use" aria-label="Use of this room">${RoomUses.options(u ? u.id : '')}</select></label>` : `<div class="sc-use sc-muted">Outdoor area</div>`)
      + `<div class="sc-t">USE THIS SPACE FOR</div>`
      + (rs.map(x => `<div class="sc-row"><span class="sc-dot sc-${escHtml(x.state)}"></span><div class="sc-tx"><div>${esc(x.name)}</div><small>${esc(x.text)}</small></div>${x.action ? `<button type="button" class="sc-go" data-sc="go" data-ws="${esc(x.ws)}">${esc(x.action)}</button>` : ''}</div>`).join('') || '<div class="sc-muted">No study tab is on for this project.</div>');
  }
  function open(id, x, y) {
    const r = find(id); if (!r || !(isIndoor(r) || isArea(r))) return false;
    close(); curId = id;
    el = document.createElement('div'); el.id = 'space-card'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', 'Use this space for');
    document.body.appendChild(el);
    render();
    const w = el.offsetWidth, h = el.offsetHeight;
    el.style.left = Math.max(8, Math.min(x, window.innerWidth - w - 8)) + 'px';
    el.style.top = Math.max(8, Math.min(y, window.innerHeight - h - 8)) + 'px';
    el.addEventListener('click', onClick); el.addEventListener('change', onChange);
    setTimeout(() => { document.addEventListener('mousedown', onOutside, true); document.addEventListener('keydown', onKey, true); }, 0);
    return true;
  }
  function close() {
    if (el) { el.remove(); el = null; }
    curId = null; document.removeEventListener('mousedown', onOutside, true); document.removeEventListener('keydown', onKey, true);
  }
  function onOutside(e) { if (el && !el.contains(e.target)) close(); }
  function onKey(e) { if (e.key === 'Escape') { e.stopPropagation(); close(); } }
  function onChange(e) {
    const t = e.target; if (t.dataset.sc !== 'use') return;
    const r = find(curId); if (!r) return;
    PlanSpace.setShared([r], 'use', t.value);
    render();
  }
  function onClick(e) {
    const b = e.target.closest('[data-sc]'); if (!b) return;
    if (b.dataset.sc === 'close') { close(); return; }
    if (b.dataset.sc === 'go') {
      const id = curId, ws = b.dataset.ws; close();
      if (ws === 'lighting' && typeof LightingWS !== 'undefined' && LightingWS.openOnPlan) { LightingWS.openOnPlan(id); return; }
      if (typeof window.switchWorkspace === 'function') window.switchWorkspace(ws);
      setTimeout(() => { if (typeof PlanMarkup !== 'undefined' && find(id)) PlanMarkup.selectOnly(id); }, 50);
    }
  }
  return { rows, open, close, isIndoor, isArea };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = SpaceCard;
