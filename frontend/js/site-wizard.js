/* ProtectionPro — Site wizard (UI integration spec 4.4): set the site up once, then every study reads it.
 *
 * Plan toolbar > Site wizard… (Building and Lighting plans), also offered by the Design path strip on an empty plan. Five steps:
 * Site (size, perimeter fence) > Buildings (name, size, floors, roof) > Outdoor (car park, yard, walkway, ground PV array) > Studies
 * (what to make for them) > Create. The wizard places the shapes itself (a tidy layout inside the site, left to right, row by row) from
 * the sizes typed in metres: it is a quick start to refine on the plan, not a replacement for drawing or detecting from a DXF.
 *
 * Create makes, in ONE undo step (`ProjectHistory.group`):
 *   · the floors the tallest building needs (Ground, First floor ...), each with the plan scale of the ground floor
 *   · per building and floor an indoor room named after the building (walls built when the plan has walls on), so Lighting, WiFi, CCTV and Fire have a space
 *   · per building a solar roof (flat or gable) when asked
 *   · the perimeter fence (a closed fence line), outdoor areas (kind outdoor) and ground PV arrays (a ground array with its defaults)
 * `layout(spec)` is pure (node test testing/unit/sitewizard.test.js); `create(spec)` and the dialog are DOM.
 */
const SiteWizard = (() => {
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const num = (v, d) => { const n = parseFloat(v); return Number.isFinite(n) && n > 0 ? n : d; };
  const FLOORS = ['Ground', 'First floor', 'Second floor', 'Third floor', 'Fourth floor', 'Fifth floor'];
  const floorName = (i) => FLOORS[i] || `Floor ${i}`;
  const AREA_KINDS = { carpark: 'Car park', yard: 'Yard', walkway: 'Walkway' };

  /**
   * Shapes in metres, from x east and y south (the plan's frame): shelf-packed left to right inside the site, with `gap` between them
   * and `margin` inside the fence; a row that does not fit goes on the next one. The site grows (and `grown` says so) when everything
   * does not fit. spec = { site: { w, d, fence }, buildings: [{ name, w, d, floors, roof }], areas: [{ name, kind, w, d }], pv: [{ name, w, d }] }
   * → { site: { w, d, fence }, buildings: [{ name, x, y, w, d, floors, roof }], areas: [{ name, kind, x, y, w, d }], pv: [{ name, x, y, w, d }], grown, floors }
   */
  function layout(spec) {
    const margin = 5, gap = 5;
    let W = num(spec.site && spec.site.w, 120), D = num(spec.site && spec.site.d, 80);
    const items = [];
    for (const b of spec.buildings || []) items.push({ t: 'b', o: b, w: num(b.w, 20), d: num(b.d, 15) });
    for (const a of spec.areas || []) items.push({ t: 'a', o: a, w: num(a.w, 30), d: num(a.d, 20) });
    for (const p of spec.pv || []) items.push({ t: 'p', o: p, w: num(p.w, 60), d: num(p.d, 40) });
    const widest = items.reduce((m, i) => Math.max(m, i.w), 0);
    let grown = false;
    if (widest + 2 * margin > W) { W = widest + 2 * margin; grown = true; }
    const place = (W2) => {
      let x = margin, y = margin, rowD = 0; const out = [];
      for (const it of items) {
        if (x > margin && x + it.w > W2 - margin) { x = margin; y += rowD + gap; rowD = 0; }
        out.push(Object.assign({}, it, { x, y })); x += it.w + gap; rowD = Math.max(rowD, it.d);
      }
      return { out, bottom: y + rowD };
    };
    const pk = place(W);
    if (pk.bottom + margin > D) { D = pk.bottom + margin; grown = true; }
    const buildings = [], areas = [], pv = [];
    for (const it of pk.out) {
      if (it.t === 'b') buildings.push({ name: it.o.name || 'Building', x: it.x, y: it.y, w: it.w, d: it.d, floors: Math.max(1, Math.round(num(it.o.floors, 1))), roof: it.o.roof === 'gable' ? 'gable' : 'flat' });
      else if (it.t === 'a') areas.push({ name: it.o.name || AREA_KINDS[it.o.kind] || 'Area', kind: it.o.kind || 'carpark', x: it.x, y: it.y, w: it.w, d: it.d });
      else pv.push({ name: it.o.name || 'Ground array', x: it.x, y: it.y, w: it.w, d: it.d });
    }
    return { site: { w: W, d: D, fence: !(spec.site && spec.site.fence === false) }, buildings, areas, pv, grown, floors: buildings.reduce((m, b) => Math.max(m, b.floors), 1) };
  }
  const rect = (x, y, w, d, f, ox, oy) => [[x, y], [x + w, y], [x + w, y + d], [x, y + d]].map(([a, b]) => ({ x: ox + a / f, y: oy + b / f }));

  /** What Create will make, as plain lines (the last step shows them). */
  function summary(spec) {
    const L = layout(spec), out = [];
    out.push(`Site ${L.site.w.toFixed(0)} m x ${L.site.d.toFixed(0)} m${L.site.fence ? ' with a perimeter fence' : ''}${L.grown ? ' (made larger to fit everything)' : ''}`);
    out.push(`${L.floors} floor${L.floors === 1 ? '' : 's'}: ${Array.from({ length: L.floors }, (_, i) => floorName(i)).join(', ')}`);
    for (const b of L.buildings) out.push(`${b.name}: ${b.w} x ${b.d} m, ${b.floors} floor${b.floors === 1 ? '' : 's'}${spec.studies && spec.studies.roofs ? ', ' + b.roof + ' roof for Solar' : ''}${spec.studies && spec.studies.rooms === false ? '' : ', one room per floor'}`);
    for (const a of L.areas) out.push(`${a.name} (${AREA_KINDS[a.kind] || 'outdoor area'}): ${a.w} x ${a.d} m`);
    for (const p of L.pv) out.push(`${p.name} (ground PV array): ${p.w} x ${p.d} m`);
    return out;
  }

  function ensureScale(pm) {
    if (!pm.scale || !pm.scale.factor) pm.scale = { p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 }, realDist: 10, pxDist: 100, factor: 0.1 };
    return pm.scale.factor;
  }
  /** Make everything in the plan. Returns { floors, buildings, areas, pv, roofs }. */
  function create(spec) {
    const L = layout(spec), pm0 = AppState.planMarkup;
    const stu = spec.studies || {};
    const run = () => {
      let pm = AppState.planMarkup;
      const ground = pm.floors.slice().sort((a, b) => (a.level || 0) - (b.level || 0))[0];
      if (pm.activeFloorId !== ground.id) PlanMarkup.setActiveFloor(ground.id);
      pm = AppState.planMarkup;
      const f = ensureScale(pm), scale = JSON.parse(JSON.stringify(pm.scale));
      // floors: as many as the tallest building needs; the new ones get Ground's scale
      const ids = [ground.id];
      while (pm.floors.length < L.floors) { const fl = AppState.addPlanFloor(floorName(pm.floors.length)); ids.push(fl.id); }
      for (const fl of pm.floors.slice().sort((a, b) => (a.level || 0) - (b.level || 0))) if (!ids.includes(fl.id)) ids.push(fl.id);
      const ox = 100, oy = 100, made = { floors: L.floors, buildings: 0, areas: 0, pv: 0, roofs: 0, rooms: 0 };
      for (let i = 0; i < Math.min(L.floors, ids.length); i++) {
        if (AppState.planMarkup.activeFloorId !== ids[i]) PlanMarkup.setActiveFloor(ids[i]);
        const cur = AppState.planMarkup;
        if (!cur.scale || !cur.scale.factor) cur.scale = JSON.parse(JSON.stringify(scale));
        if (i === 0) {
          if (L.site.fence) {
            cur.rooms.push({ id: AppState.planGenId('pmrm'), name: 'Site fence', points: rect(0, 0, L.site.w, L.site.d, f, ox, oy), color: null, kind: 'perimeter', lighting: { closed: true } });
          }
          for (const a of L.areas) { cur.rooms.push({ id: AppState.planGenId('pmrm'), name: a.name, points: rect(a.x, a.y, a.w, a.d, f, ox, oy), color: null, kind: 'outdoor' }); made.areas++; }
        }
        if (stu.rooms !== false) {
          for (const b of L.buildings) {
            if (b.floors <= i) continue;
            const pts = rect(b.x, b.y, b.w, b.d, f, ox, oy), name = L.floors > 1 ? `${b.name} ${floorName(i)}` : b.name;
            let rm = null;
            if (typeof PlanWalls !== 'undefined' && PlanWalls.wallsOn() && f) { try { rm = PlanWalls.roomFromOutline(pts, { name }); } catch (e) { rm = null; } }
            if (!rm) { rm = { id: AppState.planGenId('pmrm'), name, points: pts, color: null }; cur.rooms.push(rm); }
            made.rooms++;
          }
        }
        PlanMarkup.snapshot(); PlanMarkup.markDirty();
      }
      // ground floor again: roofs and ground arrays belong to the site, not to a floor
      if (AppState.planMarkup.activeFloorId !== ids[0]) PlanMarkup.setActiveFloor(ids[0]);
      for (const b of L.buildings) {
        made.buildings++;
        if (stu.roofs) {
          const r = PlanSolar.addRoof(rect(b.x, b.y, b.w, b.d, f, ox, oy), 'drawn');
          r.name = `${b.name} roof`;
          if (b.roof === 'flat') { r.shape = 'flat'; r.tilt = 15; r.pitch = 0; r.slopeOk = true; }
          made.roofs++;
        }
      }
      // the Solar design defaults to a 10 kWp target; a ground array is sized by its area, so fill it (the user can change the mode in Design & report)
      if (L.pv.length && typeof Solar !== 'undefined' && Solar._store && !Solar._store().mode) Solar.set('mode', 'roof');
      for (const p of L.pv) {
        const r = PlanSolar.addGround(rect(p.x, p.y, p.w, p.d, f, ox, oy), 'drawn');
        r.name = p.name; r.array = true; r.use = true; made.pv++;
        if (typeof PlanSolarGround !== 'undefined') PlanSolarGround._after(r);
        if (typeof PlanSolarArray !== 'undefined') PlanSolarArray._queue();
      }
      PlanMarkup.snapshot(); PlanMarkup.markDirty();
      if (typeof PlanMarkup.refreshFloorBar === 'function') PlanMarkup.refreshFloorBar();
      if (typeof PlanEngine !== 'undefined') { PlanEngine.zoomFit(); PlanEngine.requestDraw({ all: true }); }
      if (typeof PlanUI !== 'undefined') { PlanUI.renderPalette(); PlanUI.renderProps(); }
      if ((made.roofs || made.pv) && typeof Workspaces !== 'undefined' && Workspaces.showStudy) Workspaces.showStudy('solar');   // roofs for Solar: its tab comes on
      return made;
    };
    return typeof ProjectHistory !== 'undefined' && ProjectHistory.group ? ProjectHistory.group('Site wizard', run) : run();
  }

  // ── Dialog ──
  const STEPS = ['Site', 'Buildings', 'Outdoor', 'Studies', 'Create'];
  let m = null, step = 0, spec = null;
  const fresh = () => ({ site: { w: 120, d: 80, fence: true }, buildings: [{ name: 'Office block', w: 30, d: 15, floors: 2, roof: 'flat' }], areas: [{ name: 'Car park', kind: 'carpark', w: 40, d: 25 }], pv: [], studies: { rooms: true, roofs: true } });
  function open() {
    const pm = AppState.planMarkup;
    if (!pm || !pm.settings || pm.settings.domain === 'retic') { if (typeof UI !== 'undefined') UI.toast('The site wizard is for Building and Lighting plans.', 'warn', 3500); return; }
    close(); step = 0; spec = fresh();
    m = document.createElement('div'); m.className = 'modal siw'; m.setAttribute('role', 'dialog'); m.setAttribute('aria-modal', 'true'); m.setAttribute('aria-label', 'Site wizard');
    m.style.display = 'flex'; m.style.zIndex = '3100';
    m.innerHTML = '<div class="modal-content siw-box"><div class="modal-header"><h3>Site wizard</h3><button class="modal-close" data-sw="close" aria-label="Close">&times;</button></div><div class="siw-steps" id="siw-steps"></div><div class="siw-body" id="siw-body"></div><div class="siw-foot" id="siw-foot"></div></div>';
    document.body.appendChild(m);
    m.addEventListener('click', onClick); m.addEventListener('input', onInput); m.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
    render();
  }
  function close() { if (m) { m.remove(); m = null; } }
  const row = (cells) => `<div class="siw-row">${cells}</div>`;
  const inp = (path, v, w, type) => `<input class="siw-in" style="width:${w || 70}px" ${type === 'text' ? 'type="text"' : 'type="number" min="1" step="1"'} data-sw-f="${esc(path)}" value="${esc(v)}">`;
  function render() {
    if (!m) return;
    m.querySelector('#siw-steps').innerHTML = STEPS.map((s, i) => `<span class="siw-step${i === step ? ' on' : i < step ? ' done' : ''}">${i < step ? '✓' : i + 1} ${s}</span>`).join('');
    const body = m.querySelector('#siw-body');
    if (step === 0) body.innerHTML = `<p class="siw-lead">How big is the site? You can change everything on the plan afterwards.</p>
      ${row(`<label>Width (m) ${inp('site.w', spec.site.w)}</label><label>Depth (m) ${inp('site.d', spec.site.d)}</label>`)}
      <label class="siw-chk"><input type="checkbox" data-sw-f="site.fence"${spec.site.fence ? ' checked' : ''}> Draw the perimeter fence round the site (Lighting and CCTV use it)</label>
      <p class="siw-note">Metres. The plan scale is set for you (10 px per metre) if it has none.</p>`;
    else if (step === 1) body.innerHTML = `<p class="siw-lead">Each building gets a room per floor, and optionally a roof for Solar.</p>
      ${spec.buildings.map((b, i) => row(`${inp(`buildings.${i}.name`, b.name, 150, 'text')}<label>W ${inp(`buildings.${i}.w`, b.w, 56)}</label><label>D ${inp(`buildings.${i}.d`, b.d, 56)}</label><label>Floors ${inp(`buildings.${i}.floors`, b.floors, 44)}</label>
        <select class="siw-in" data-sw-f="buildings.${i}.roof"><option value="flat"${b.roof === 'flat' ? ' selected' : ''}>Flat roof</option><option value="gable"${b.roof === 'gable' ? ' selected' : ''}>Gable roof</option></select><button type="button" class="siw-x" data-sw="del" data-list="buildings" data-i="${i}" aria-label="Remove">&times;</button>`)).join('') || '<p class="siw-note">No buildings.</p>'}
      <button type="button" class="plan-btn" data-sw="add" data-list="buildings">+ Building</button>`;
    else if (step === 2) body.innerHTML = `<p class="siw-lead">Outdoor areas are lit and watched. A ground PV array is laid out with its defaults (fixed tables facing north).</p>
      ${spec.areas.map((a, i) => row(`${inp(`areas.${i}.name`, a.name, 130, 'text')}<select class="siw-in" data-sw-f="areas.${i}.kind">${Object.entries(AREA_KINDS).map(([k, v]) => `<option value="${k}"${a.kind === k ? ' selected' : ''}>${v}</option>`).join('')}</select><label>W ${inp(`areas.${i}.w`, a.w, 56)}</label><label>D ${inp(`areas.${i}.d`, a.d, 56)}</label><button type="button" class="siw-x" data-sw="del" data-list="areas" data-i="${i}" aria-label="Remove">&times;</button>`)).join('')}
      ${spec.pv.map((p, i) => row(`${inp(`pv.${i}.name`, p.name, 130, 'text')}<span class="siw-tag">Ground PV array</span><label>W ${inp(`pv.${i}.w`, p.w, 56)}</label><label>D ${inp(`pv.${i}.d`, p.d, 56)}</label><button type="button" class="siw-x" data-sw="del" data-list="pv" data-i="${i}" aria-label="Remove">&times;</button>`)).join('')}
      <button type="button" class="plan-btn" data-sw="add" data-list="areas">+ Outdoor area</button> <button type="button" class="plan-btn" data-sw="add" data-list="pv">+ Ground PV array</button>`;
    else if (step === 3) body.innerHTML = `<p class="siw-lead">What should the wizard make for the studies?</p>
      <label class="siw-chk"><input type="checkbox" data-sw-f="studies.rooms"${spec.studies.rooms !== false ? ' checked' : ''}> One room per building and floor (Lighting, WiFi, CCTV and Fire start from these; split them on the plan)</label>
      <label class="siw-chk"><input type="checkbox" data-sw-f="studies.roofs"${spec.studies.roofs ? ' checked' : ''}> A solar roof for each building (the Solar PV tab)</label>
      <p class="siw-note">Uses are set in the Spaces tab afterwards. Nothing here runs a study.</p>`;
    else body.innerHTML = `<p class="siw-lead">Create will make this, in one undo step:</p><ul class="siw-list">${summary(spec).map(l => `<li>${esc(l)}</li>`).join('')}</ul>`;
    m.querySelector('#siw-foot').innerHTML = `<button type="button" class="plan-btn" data-sw="back"${step === 0 ? ' disabled' : ''}>Back</button><span class="siw-fill"></span>`
      + (step < 4 ? `<button type="button" class="plan-btn primary" data-sw="next">Next: ${STEPS[step + 1]}</button>` : '<button type="button" class="plan-btn primary" data-sw="create">Create</button>');
  }
  function setPath(path, v) {
    const k = path.split('.'); let o = spec;
    for (let i = 0; i < k.length - 1; i++) o = o[k[i]];
    o[k[k.length - 1]] = v;
  }
  function onInput(e) {
    const t = e.target, p = t.dataset.swF; if (!p) return;
    const v = t.type === 'checkbox' ? t.checked : t.type === 'number' ? (parseFloat(t.value) || 0) : t.value;
    setPath(p, v);
  }
  function onClick(e) {
    const b = e.target.closest('[data-sw]'); if (!b) { if (e.target === m) close(); return; }
    const k = b.dataset.sw;
    if (k === 'close') close();
    else if (k === 'next') { step = Math.min(4, step + 1); render(); }
    else if (k === 'back') { step = Math.max(0, step - 1); render(); }
    else if (k === 'add') { const l = b.dataset.list; spec[l].push(l === 'buildings' ? { name: 'Building ' + (spec.buildings.length + 1), w: 25, d: 15, floors: 1, roof: 'flat' } : l === 'areas' ? { name: 'Yard', kind: 'yard', w: 30, d: 20 } : { name: 'Ground array ' + (spec.pv.length + 1), w: 60, d: 40 }); render(); }
    else if (k === 'del') { spec[b.dataset.list].splice(+b.dataset.i, 1); render(); }
    else if (k === 'create') {
      try {
        const made = create(spec); close();
        if (typeof UI !== 'undefined') UI.toast(`Site made: ${made.buildings} building${made.buildings === 1 ? '' : 's'}, ${made.rooms} room${made.rooms === 1 ? '' : 's'}, ${made.areas} outdoor area${made.areas === 1 ? '' : 's'}${made.pv ? ', ' + made.pv + ' ground PV array' + (made.pv === 1 ? '' : 's') : ''}. Ctrl+Z undoes it all.`, 'success', 6000);
      } catch (err) { if (typeof UI !== 'undefined') UI.toast('Site wizard: ' + (err.message || err), 'error', 6000); }
    }
  }
  return { layout, summary, create, open, close };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = SiteWizard;
