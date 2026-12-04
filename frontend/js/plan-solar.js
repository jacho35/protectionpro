/* ProtectionPro — PlanSolar: the roofs a solar array may use, drawn or detected on the plan.
 *
 * A roof is `{id, name, points:[{x,y}] (world), shape:'gable'|'flat', pitch, tilt, azimuth, setback, use, source}`,
 * kept in `planMarkup.settings.solar.roofs` (saved with the project, in the undo snapshot).
 * They are made with the Detect roof tool (plan-roomdetect.js, target 'roof': Detect, or its Draw mode) or
 * by hand in the Solar PV Design modal, and listed there with their shape, pitch / tilt, azimuth and use flag.
 *
 * `arrays(roofs, ...)` turns the roofs into the engine's array list: the north plane of a gable (half the
 * footprint ÷ cos pitch after the setback) or the whole flat roof (packed at the ground cover ratio the
 * caller supplies). Pure geometry apart from `PlanEngine.factor()` (metres per world unit); node-testable.
 *
 * North: a roof's `azimuth` is a TRUE azimuth (° clockwise from true north) and goes to the engine as is. The plan is
 * drawn with north up unless `settings.solar.northAngle` says otherwise (° that true north lies clockwise of the
 * top of the plan), so geometry in the plan's frame uses `planAz(roof)` = azimuth + northAngle. `drawNorth` is the
 * north arrow on the plan; `draw` puts a slope arrow (down the facing plane, labelled with its true azimuth) on each roof.
 */
const PlanSolar = {
  SHAPES: ['gable', 'hip', 'mono', 'pyramid', 'wings', 'flat', 'ground'],
  OBJECT_TYPES: {                                   // things standing on a roof: size in metres (h above the plane); they shade the modules
    vent: { label: 'Vent pipe', w: 0.11, d: 0.11, h: 0.9 },
    chimney: { label: 'Chimney', w: 0.6, d: 0.6, h: 1.2 },
    skylight: { label: 'Skylight', w: 1.0, d: 1.2, h: 0.15 },
    parapet: { label: 'Parapet', w: 3.0, d: 0.2, h: 0.5 },
    aircon: { label: 'Air-con unit', w: 1.0, d: 0.5, h: 0.8 },
  },

  _store() {
    const s = AppState.planMarkup && AppState.planMarkup.settings;
    if (!s) return null;
    if (!s.solar || typeof s.solar !== 'object') s.solar = {};
    if (!Array.isArray(s.solar.roofs)) s.solar.roofs = [];
    return s.solar;
  },
  roofs() { const st = this._store(); return st ? st.roofs : []; },

  // Angle of true north clockwise from the top of the plan, 0 ≤ a < 360 (0 = the plan is drawn north up).
  northAngle() {
    const st = this._store();
    const a = st ? +st.northAngle : 0;
    return Number.isFinite(a) ? ((a % 360) + 360) % 360 : 0;
  },
  setNorthAngle(a) {
    const st = this._store(); if (!st) return;
    st.northAngle = Number.isFinite(+a) ? ((Math.round(+a * 10) / 10 % 360) + 360) % 360 : 0;
    st.northOk = true;
    this._changed();
  },
  // Whether north has been looked at (turned, typed, or confirmed as plan-up): step 1 of the Solar steps.
  northSet() { const st = this._store(); return !!st && (!!st.northOk || this.northAngle() !== 0); },
  confirmNorth() { const st = this._store(); if (!st) return; st.northOk = true; this._changed(); },
  // The north arrow's centre on screen (see drawNorth) and whether a plan point is on it.
  _northCentre() { return { x: PlanEngine.cssW - 44, y: 52 }; },
  northHit(pt) {
    if (!this.roofs().length && !this.northAngle()) return false;
    const s = PlanEngine.worldToScreen(pt.x, pt.y), c = this._northCentre();
    return Math.hypot(s.x - c.x, s.y - c.y) <= 28;
  },
  // Drag the north arrow: it points at the pointer. Whole degrees; the caller snapshots once on release.
  dragNorth(pt) {
    const st = this._store(); if (!st) return;
    const s = PlanEngine.worldToScreen(pt.x, pt.y), c = this._northCentre();
    st.northAngle = (Math.round(Math.atan2(s.x - c.x, -(s.y - c.y)) * 180 / Math.PI) + 360) % 360;
    st.northOk = true;
    PlanEngine.requestDraw({ fg: true });
  },
  // Whether the plan shows each roof's down-slope arrow with its true azimuth (default yes; kept with the project).
  slopeShown() { const st = this._store(); return !st || st.showSlope !== false; },
  setSlopeShown(on) { const st = this._store(); if (!st) return; st.showSlope = !!on; this._changed(); },
  // 'N', 'NE', … for a true azimuth in degrees.
  compass(az) { return ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round((((+az || 0) % 360) + 360) % 360 / 45) % 8]; },
  // The roof's facing direction as a bearing on the plan (° clockwise from the top of the plan), 0 ≤ a < 360.
  planAz(roof) { return ((((+roof.azimuth || 0) + this.northAngle()) % 360) + 360) % 360; },

  addRoof(points, source) {
    const st = this._store();
    const pts = points.map(p => ({ x: p.x, y: p.y }));
    const roof = { id: AppState.planGenId('pmrf'), name: PlanMarkup.nextCounter('_roof', 'Roof '), points: pts,
      shape: 'gable', pitch: 25, tilt: 15, azimuth: 0, setback: 0.5, eave: 3, apex: 1.8, overhang: 0, lean: null, objects: [], use: true, source: source || 'drawn' };
    if (pts.length >= 3) this.setRidge(roof, this.longSide(roof));          // the ridge along the building, the panels on the side nearest north
    st.roofs.push(roof);
    return roof;
  },
  // A ground-mounted array (PlanSolarGround): the outline is the fence line; its racks face the equator.
  addGround(points, source) {
    const r = this.addRoof(points, source || 'drawn');
    r.name = PlanMarkup.nextCounter('_ground', 'Ground array ');
    let lat = null;
    try { if (typeof Solar !== 'undefined' && Solar._locs) lat = Solar._loc(Solar.cfg()).lat; } catch (e) { lat = null; }
    PlanSolarGround.init(r, lat == null ? -30 : lat);
    return r;
  },
  isGround(r) { return !!r && r.shape === 'ground'; },

  // ── The ridge, and the planes that carry panels: the slope belongs to the building, the panels are set apart from it ──
  // A roof's `azimuth` stays the true bearing its front plane faces (the engine's and every layout's input). The ridge runs square to
  // it; for a gable the front plane is the one nearest north and the back plane faces the other way. Which of the two carry panels is
  // `roof.planeUse` (front on, back off by default; see `gableUse`), so turning the ridge never decides the panels by itself.
  _n180(a) { return ((a % 180) + 180) % 180; },
  // The plan bearing (0 ≤ b < 180, clockwise from plan up) the ridge runs along: square to the facing direction.
  ridgeBearing(roof) { return this._n180(this.planAz(roof) + 90); },
  // The plan bearing of the roof's long side: the longer side of the smallest rectangle round its corners (0 ≤ b < 180).
  longSide(roof) {
    const P = (roof.points || []).map(p => [p.x, p.y]); if (P.length < 2) return 90;
    let best = null;
    for (let i = 0; i < P.length; i++) {
      const a = P[i], b = P[(i + 1) % P.length], l = Math.hypot(b[0] - a[0], b[1] - a[1]); if (l < 1e-9) continue;
      const ux = (b[0] - a[0]) / l, uy = (b[1] - a[1]) / l;
      let s0 = Infinity, s1 = -Infinity, t0 = Infinity, t1 = -Infinity;
      for (const q of P) { const s = q[0] * ux + q[1] * uy, t = -q[0] * uy + q[1] * ux; s0 = Math.min(s0, s); s1 = Math.max(s1, s); t0 = Math.min(t0, t); t1 = Math.max(t1, t); }
      const area = (s1 - s0) * (t1 - t0);
      if (!best || area < best.area - 1e-9) best = { area, ux, uy, ls: s1 - s0, lt: t1 - t0 };
    }
    if (!best) return 90;
    const [dx, dy] = best.ls >= best.lt ? [best.ux, best.uy] : [-best.uy, best.ux];
    return this._n180(Math.round(Math.atan2(dx, -dy) * 1800 / Math.PI) / 10);          // plan y runs down
  },
  // The bearing of a roof edge on the plan (0 ≤ b < 180).
  edgeBearing(roof, i) {
    const pts = roof.points, a = pts[i], b = pts[(i + 1) % pts.length];
    return this._n180(Math.atan2(b.x - a.x, -(b.y - a.y)) * 180 / Math.PI);
  },
  _cap(s) { return s[0].toUpperCase() + s.slice(1); },
  _longCompass(az) { return ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'][Math.round((((+az || 0) % 360) + 360) % 360 / 45) % 8]; },
  // The names RoofPlanes gives a gable's planes (front first): the compass point each faces, true.
  gableNames(roof) { const a = +roof.azimuth || 0; return [this._cap(this._longCompass(a)) + ' plane', this._cap(this._longCompass(a + 180)) + ' plane']; },
  // Which of a gable's two planes carry panels: [front, back]. Front on and back off unless `planeUse` says otherwise.
  gableUse(roof) {
    const pu = roof.planeUse || {}, [F, B] = this.gableNames(roof);
    return [pu[F] != null ? !!pu[F] : true, pu[B] != null ? !!pu[B] : false];
  },
  setGableUse(roof, front, back) { const [F, B] = this.gableNames(roof); roof.planeUse = { [F]: !!front, [B]: !!back }; },
  // Run the ridge along a plan bearing. The roof faces whichever side of it is nearer true north (a tie keeps the current side); a
  // gable then carries panels on that front plane, and on the back one too when that does not face away from the sun (an east /
  // west pair). Flat and mono roofs turn the same way (the racks / the slope face the side nearer north).
  setRidge(roof, bearing) {
    const north = this.northAngle(), cur = +roof.azimuth || 0;
    const cands = [bearing + 90, bearing - 90].map(p => (((p - north) % 360) + 360) % 360);
    const score = (a) => Math.cos(a * Math.PI / 180), d = score(cands[0]) - score(cands[1]);
    const near = (a) => Math.abs(((a - cur + 540) % 360) - 180);
    const pick = Math.abs(d) > 1e-6 ? (d > 0 ? cands[0] : cands[1]) : (near(cands[0]) >= near(cands[1]) ? cands[0] : cands[1]);
    roof.azimuth = Math.round(pick * 10) / 10 % 360;
    if (roof.shape === 'gable') this.setGableUse(roof, true, score(roof.azimuth + 180) > -0.17);
    return roof.azimuth;
  },
  // Turn the ridge a quarter turn; and turn a mono / flat roof to face the other way.
  turnRidge(roof) { return this.setRidge(roof, this.ridgeBearing(roof) + 90); },
  flipFacing(roof) {
    const use = roof.shape === 'gable' ? this.gableUse(roof) : null;
    roof.azimuth = ((+roof.azimuth || 0) + 180) % 360;
    if (use) this.setGableUse(roof, use[1], use[0]);                     // the same planes keep their panels
    return roof.azimuth;
  },
  // Panels portrait (the long side down the slope, the default) or landscape: `roof.modOrient`.
  orient(roof) { return roof.modOrient === 'landscape' ? 'landscape' : 'portrait'; },
  // The module's length down the slope / across a rack row on this roof.
  modLen(roof, p) { return this.orient(roof) === 'landscape' ? p.wid : p.len; },
  // The roofs picked with the Select tool (click a roof, Shift-click adds, drag a box): moved as they are, never reshaped.
  sel: new Set(),
  isSelected(id) { return this.sel.has(id); },
  _selChanged() {
    if (typeof PlanEngine !== 'undefined') PlanEngine.requestDraw({ fg: true });
    if (typeof PlanMarkup !== 'undefined' && PlanMarkup.refreshProps) PlanMarkup.refreshProps();      // one picked roof with an array shows the array's properties
    if (typeof RoofEditor !== 'undefined' && RoofEditor.on) {
      if (typeof Roof3D !== 'undefined') Roof3D.sel = this.sel.size === 1 ? { roof: [...this.sel][0] } : null;   // one picked roof is the 3D view's roof too
      RoofEditor.renderPanel();                                                                // the editor's panel edits the picked roofs together
      if (typeof Roof3D !== 'undefined' && Roof3D.view) Roof3D.view.redraw();
    }
    if (typeof SolarBar !== 'undefined') SolarBar.render();                                    // the selection bar and the Roofs list follow the pick
  },
  selectRoofs(ids, add) { if (!add) this.sel.clear(); for (const i of ids) this.sel.add(i); this._selChanged(); },
  toggleSelect(id) { if (this.sel.has(id)) this.sel.delete(id); else this.sel.add(id); this._selChanged(); },
  clearSelection() { if (!this.sel.size) return; this.sel.clear(); this._selChanged(); },
  // Every picked roof (corners and the objects on it) by the same step: the shape, and each object's place on it, stay as drawn.
  moveSelected(dx, dy) {
    for (const r of this.roofs()) {
      if (!this.sel.has(r.id)) continue;
      for (const q of r.points) { q.x += dx; q.y += dy; }
      for (const o of (r.objects || [])) { o.x += dx; o.y += dy; }
      for (const k of (r.keepouts || [])) for (const q of k.points) { q.x += dx; q.y += dy; }
      for (const t of (r.stations || [])) { t.x += dx; t.y += dy; }
    }
    if (typeof PlanEngine !== 'undefined') PlanEngine.requestDraw({ fg: true });
  },
  // Delete the picked roofs; true when there were any.
  deleteSelected() {
    const st = this._store(); if (!st || !this.sel.size) return false;
    st.roofs = st.roofs.filter(r => !this.sel.has(r.id)); this.sel.clear();
    if (typeof PlanMarkup !== 'undefined') { PlanMarkup.snapshot(); PlanMarkup.markDirty(); }
    if (typeof PlanEngine !== 'undefined') PlanEngine.requestDraw({ fg: true });
    return true;
  },
  removeRoof(id) {
    this.sel.delete(id);
    const st = this._store(); if (!st) return;
    st.roofs = st.roofs.filter(r => r.id !== id);
    if (typeof PlanMarkup !== 'undefined') { PlanMarkup.snapshot(); PlanMarkup.markDirty(); }
    if (typeof PlanEngine !== 'undefined') PlanEngine.requestDraw({ fg: true });
  },
  update(id, patch) {
    const r = this.roofs().find(x => x.id === id); if (!r) return;
    Object.assign(r, patch);
    if (typeof PlanMarkup !== 'undefined') PlanMarkup.markDirty();
    if (typeof PlanEngine !== 'undefined') PlanEngine.requestDraw({ fg: true });
  },

  // Include roofs in the solar calculation, or leave them out: the one switch behind the chip on the roof, the Roofs list and the
  // selection bar. A roof that is left out is drawn without panels in 2D and 3D and does not count in the totals.
  setUse(ids, on) {
    let n = 0;
    for (const r of this.roofs()) if (ids.includes(r.id) && (r.use !== false) !== !!on) { r.use = !!on; n++; }
    if (!n) return 0;
    this._changed();
    if (typeof PlanSolarArray !== 'undefined' && this.roofs().some(r => r.array)) PlanSolarArray._queue();     // the single line follows the roofs in use
    if (typeof RoofEditor !== 'undefined') RoofEditor._refresh();
    if (typeof PlanMarkup !== 'undefined' && PlanMarkup.refreshProps) PlanMarkup.refreshProps();
    if (typeof SolarBar !== 'undefined') SolarBar.render();
    return n;
  },
  // The status chip drawn on each roof (screen-sized, top-left of the roof): what it is now, and a click flips it. World boxes kept for the hit test.
  _chips: [],
  _chipText(r) {
    const used = r.use !== false, n = r.array && typeof PlanSolarArray !== 'undefined' ? PlanSolarArray.layout(r) : null, cnt = n && !n.pending ? n.n : null;
    if (used) return { kind: 'in', text: r.array && cnt != null ? '✓ In · ' + cnt + ' panel' + (cnt === 1 ? '' : 's') : '✓ In' };
    return r.array ? { kind: 'warn', text: 'Array placed but left out · Include' } : { kind: 'out', text: 'Left out · Include' };
  },
  _drawChips(ctx, zoom) {
    const u = 1 / zoom, H = 20 * u, pad = 9 * u; this._chips = [];
    ctx.save(); ctx.font = `600 ${11 * u}px sans-serif`; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    const sty = { in: ['#ffffff', '#1d7a46', '#14532d'], out: ['#ffffff', '#6b7280', '#1f2328'], warn: ['#fff3d6', '#b45309', '#7a3a05'] };
    for (const r of this.roofs()) {
      if (!r.points || r.points.length < 3 || r.keepout) continue;
      const c = this._chipText(r), w = ctx.measureText(c.text).width + 2 * pad;
      const x = Math.min(...r.points.map(p => p.x)), y = Math.min(...r.points.map(p => p.y)) - H - 3 * u, rad = H / 2;
      ctx.beginPath(); ctx.moveTo(x + rad, y); ctx.lineTo(x + w - rad, y); ctx.arc(x + w - rad, y + rad, rad, -Math.PI / 2, Math.PI / 2); ctx.lineTo(x + rad, y + H); ctx.arc(x + rad, y + rad, rad, Math.PI / 2, Math.PI * 1.5); ctx.closePath();
      ctx.fillStyle = sty[c.kind][0]; ctx.fill(); ctx.strokeStyle = sty[c.kind][1]; ctx.lineWidth = 1.3 * u; ctx.setLineDash([]); ctx.stroke();
      ctx.fillStyle = sty[c.kind][2]; ctx.fillText(c.text, x + pad, y + H / 2 + 0.5 * u);
      this._chips.push({ id: r.id, x0: x, y0: y, x1: x + w, y1: y + H });
    }
    ctx.restore();
  },
  // The roof whose chip is under the point (world px), or null.
  chipAt(pt) { return this._chips.find(c => pt.x >= c.x0 && pt.x <= c.x1 && pt.y >= c.y0 && pt.y <= c.y1) || null; },
  // A click on a chip: flip that roof (a picked roof's chip flips every picked roof, so a group goes in or out together).
  clickChip(id) {
    const r = this.roofs().find(x => x.id === id); if (!r) return false;
    const ids = this.sel.has(id) && this.sel.size > 1 ? [...this.sel] : [id];
    this.setUse(ids, r.use === false);
    return true;
  },

  // The roof's own limit on the number of panels (`roof.maxModules`, blank / 0 = no limit): a whole number, or Infinity.
  maxModules(r) { const n = Math.floor(+r.maxModules); return n > 0 ? n : Infinity; },
  // The planes of a roof in metres (plan frame, see roof-planes.js), their use flags and the roof outline in metres.
  // null until the plan is calibrated.
  // Does the roof's area come from its planes (hip, mono, pyramid, cross-gable, or a gable with a lean-to)?
  // A gable whose panels are not just on its front plane (the back plane too, or only the back) is laid out plane by plane as well.
  usesPlanes(roof) { return ['hip', 'mono', 'pyramid', 'wings'].includes(roof.shape) || (roof.shape !== 'flat' && roof.shape !== 'ground' && ((!!roof.lean && +roof.lean.depth > 0) || +roof.overhang > 0))
    || (roof.shape === 'gable' && (() => { const u = this.gableUse(roof); return !u[0] || u[1]; })()); },
  planesOf(roof) {
    const f = PlanEngine.factor();
    if (!f || !roof.points || roof.points.length < 3) return null;
    const roofPoly = Roof3D.toMetres(roof.points, f);
    const m = RoofPlanes.model(roofPoly, roof, this.planAz(roof), this.northAngle());
    return { f, roofPoly, poly: m.foot, planes: m.planes, junctions: m.junctions, use: RoofPlanes.used(m.planes, roof) };
  },
  // Plan world point <-> the roof's metres (y flipped).
  toWorld(m, f) { return { x: m[0] / f, y: -m[1] / f }; },

  addObject(roof, type, at) {
    const t = this.OBJECT_TYPES[type]; if (!t) return null;
    const o = { id: AppState.planGenId('pmob'), type, x: at.x, y: at.y, w: t.w, d: t.d, h: t.h, rot: 0 };
    (roof.objects = roof.objects || []).push(o);
    this._changed();
    return o;
  },
  removeObject(roof, id) { roof.objects = (roof.objects || []).filter(o => o.id !== id); this._changed(); },
  updateObject(roof, id, patch) { const o = (roof.objects || []).find(x => x.id === id); if (o) { Object.assign(o, patch); this._changed(); } },
  // The objects as obstructions for the engine: height above the roof, distance and true bearing from the roof's middle.
  obstructions(roof) {
    const f = PlanEngine.factor(); if (!f || !(roof.objects || []).length) return [];
    const c = roof.points.reduce((a, p) => ({ x: a.x + p.x / roof.points.length, y: a.y + p.y / roof.points.length }), { x: 0, y: 0 });
    return roof.objects.map(o => {
      const dx = (o.x - c.x) * f, dy = -(o.y - c.y) * f;                       // metres east / north
      return { height_m: +o.h, distance_m: Math.max(0.5, Math.hypot(dx, dy)), bearing_deg: ((Math.atan2(dx, dy) * 180 / Math.PI - this.northAngle()) % 360 + 360) % 360, width_m: Math.max(+o.w, +o.d) };
    });
  },

  // Everything that shades this roof's arrays, seen from its own middle: the objects standing on it and the taller roofs around it.
  // Never another roof's objects: those are measured from THEIR roof's middle, so on this roof they would shade the wrong modules.
  shadeFor(roof) { return this.obstructions(roof).concat(this.neighbourObstructions(roof)); },
  // The other roofs, used or not, as obstructions seen from this roof's middle: how much higher than this roof's modules
  // their top stands, the distance to their nearest edge, and the bearing / width they cover. Only roofs that stand higher count.
  neighbourObstructions(roof) {
    const f = PlanEngine.factor(); if (!f || typeof RoofPlanes === 'undefined' || typeof Roof3D === 'undefined') return [];
    const north = this.northAngle(), model = (r) => { const base = Roof3D.toMetres(r.points, f), m = RoofPlanes.model(base, r, this.planAz(r), north); return { base, m }; };
    const top = (r, m) => { let t = RoofPlanes.eave(r); for (const pl of m.planes) for (const q of pl.poly) t = Math.max(t, pl.zAt(q[0], q[1])); return r.shape === 'flat' ? t + (Roof3D.PARAPET_M || 0) : t; };
    const me = model(roof), eave = RoofPlanes.eave(roof), ref = (eave + top(roof, me.m)) / 2;
    const cx = me.base.reduce((a, p) => a + p[0], 0) / me.base.length, cy = me.base.reduce((a, p) => a + p[1], 0) / me.base.length;
    const out = [];
    for (const o of this.roofs()) {
      if (o.id === roof.id || !o.points || o.points.length < 3) continue;
      const { base, m } = model(o), h = top(o, m) - ref; if (h < 0.2) continue;
      let dist = Infinity, inside = false;
      for (let i = 0, j = base.length - 1; i < base.length; j = i++) {
        const a = base[j], b = base[i], dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
        const t = l2 ? Math.max(0, Math.min(1, ((cx - a[0]) * dx + (cy - a[1]) * dy) / l2)) : 0;
        dist = Math.min(dist, Math.hypot(cx - a[0] - t * dx, cy - a[1] - t * dy));
        if ((a[1] > cy) !== (b[1] > cy) && cx < (b[0] - a[0]) * (cy - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside;
      }
      if (inside) continue;                                                     // overlapping this roof: not a neighbour
      const ang = base.map(p => Math.atan2(p[0] - cx, p[1] - cy) * 180 / Math.PI);
      const mid = ang.reduce((a, v) => a + v, 0) / ang.length;                  // unwrap around the mean so a block across the south is one span
      const rel = ang.map(v => ((v - mid + 540) % 360) - 180), lo = Math.min(...rel), hi = Math.max(...rel);
      if (hi - lo >= 170) continue;                                              // surrounds this roof: no single block describes it
      const d = Math.max(0.5, dist), bearing = ((mid + (lo + hi) / 2 - north) % 360 + 360) % 360;
      out.push({ name: o.name, height_m: Math.round(h * 100) / 100, distance_m: Math.round(d * 100) / 100, bearing_deg: Math.round(bearing * 10) / 10, width_m: Math.max(0.5, Math.round(2 * d * Math.tan((hi - lo) / 2 * Math.PI / 180) * 100) / 100) });
    }
    return out;
  },

  // Corners closer than this count as one line when a roof is cut into wings (0.2 % of the roof's size).
  _wingTol(roof) {
    const xs = roof.points.map(p => p.x), ys = roof.points.map(p => p.y);
    return Math.max(1e-6, 0.002 * Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)));
  },
  // Cut an L / T / U (straight, axis-aligned edges) into its rectangular wings, each its own gable with the ridge along
  // the wing's long side; the roof is replaced by them and the objects go to the wing they stand in. Returns the wing
  // count, or 0 when the outline is not rectilinear or is already one rectangle.
  splitIntoWings(roof) {
    const st = this._store(); if (!st || !roof || !roof.points) return 0;
    const rects = RoofPlanes.splitRectilinear(roof.points.map(p => [p.x, p.y]), this._wingTol(roof));
    if (!rects || rects.length < 2) return 0;
    const north = this.northAngle(), wings = rects.map((r, i) => {
      const w = r[2] - r[0], h = r[3] - r[1], bearing = w >= h ? 0 : 90;       // facing across the ridge, which runs along the long side
      return Object.assign({}, roof, { id: AppState.planGenId('pmrf'), name: roof.name + ' · wing ' + (i + 1), array: roof.array,
        points: [{ x: r[0], y: r[1] }, { x: r[2], y: r[1] }, { x: r[2], y: r[3] }, { x: r[0], y: r[3] }],
        azimuth: ((bearing - north) % 360 + 360) % 360, planeUse: undefined, objects: [], source: roof.source });
    });
    for (const o of (roof.objects || [])) {
      const k = rects.findIndex(r => o.x >= r[0] && o.x <= r[2] && o.y >= r[1] && o.y <= r[3]);
      wings[k >= 0 ? k : 0].objects.push(o);
    }
    for (const k of (roof.keepouts || [])) {
      const c = k.points[0], i = rects.findIndex(r => c.x >= r[0] && c.x <= r[2] && c.y >= r[1] && c.y <= r[3]);
      (wings[i >= 0 ? i : 0].keepouts = wings[i >= 0 ? i : 0].keepouts || []).push(k);
    }
    const at = st.roofs.indexOf(roof);
    st.roofs.splice(at, 1, ...wings);
    this._changed();
    return wings.length;
  },

  // Footprint and the part of it inside the edge setback, in m² (null until the plan is calibrated).
  footprintM2(roof) {
    const f = PlanEngine.factor();
    return f ? PlanEngine._polyArea(roof.points) * f * f : null;
  },
  usableFootprintM2(roof) {
    const f = PlanEngine.factor();
    if (!f) return null;
    const full = PlanEngine._polyArea(roof.points) * f * f;
    const sb = Math.max(0, +roof.setback || 0);
    if (!sb || typeof PlanRoomDetect === 'undefined') return full;
    const ins = PlanRoomDetect.insetPolygon(roof.points.map(p => [p.x, p.y]), sb / f);
    if (!ins || ins.length < 3) return 0;
    return PlanEngine._polyArea(ins.map(([x, y]) => ({ x, y }))) * f * f;
  },
  // Usable module area of a roof (m²): half the footprint over cos(pitch) for a gable's north plane, else the footprint.
  usableAreaM2(roof) {
    const a = this.usableFootprintM2(roof);
    if (a == null) return null;
    if (this.usesPlanes(roof)) return this._planeAreas(roof).reduce((n, q) => n + q.area, 0);
    const f = PlanEngine.factor(), keep = 1 - ((f && typeof Roof3D !== 'undefined') ? this.keepFraction(Roof3D.toMetres(roof.points, f), this.keepoutsM(roof)) : 0);   // less the keep-out areas
    return keep * (roof.shape === 'gable' ? a / 2 / Math.cos((+roof.pitch || 0) * Math.PI / 180) : a);
  },
  // The planes in use with their module area (m² along the slope) after the setback, a plane's pieces added: [{plane, area}].
  _planeAreas(roof) {
    const g = this.planesOf(roof); if (!g) return [];
    const sb = Math.max(0, +roof.setback || 0), out = [];
    for (const gr of RoofPlanes.groups(g.planes)) {
      if (!g.use[gr.idx[0]]) continue;
      const ex = this.keepoutsM(roof);
      const area = gr.idx.reduce((n, i) => n + RoofPlanes.usableArea(g.planes[i], g.poly, sb) * (1 - this.keepFraction(g.planes[i].poly, ex)), 0);   // less the keep-out areas on each piece
      if (area > 0) out.push({ plane: g.planes[gr.idx[0]], area });
    }
    return out;
  },

  // Space between neighbouring panels on a roof, mm (`roof.panelGap`, 0 = touching). The layouts take it as `mod.gap` in metres.
  gapMm(roof) { return Math.max(0, Math.min(200, +roof.panelGap || 0)); },
  modFor(roof, p) {
    const o = Object.assign({}, p, { gap: this.gapMm(roof) / 1000, cuts: this.cuts(roof) });
    if (this.orient(roof) === 'landscape' && p && p.len && p.wid) { o.len = p.wid; o.wid = p.len; }     // landscape: the short side down the slope
    return o;
  },
  // Maintenance aisles: `roof.aisles` = [{axis: 'row' | 'col', after}] (`after` panels before it, counted from the eave / the low side), each
  // `roof.aisleWidth` m (default 0.8) of clear space. Gable and flat roofs only.
  aisleWidth(roof) { return Math.max(0.3, Math.min(3, +roof.aisleWidth || 0.8)); },
  aislesOf(roof) { return (roof.aisles || []).filter(a => (a.axis === 'row' || a.axis === 'col') && a.after >= 1); },
  cuts(roof) {
    const c = { row: [], col: [] };
    if (!this.usesPlanes(roof)) for (const a of this.aislesOf(roof)) c[a.axis].push({ after: +a.after, w: this.aisleWidth(roof) });
    return c;
  },
  aisleAt(roof, axis, after) { return this.aislesOf(roof).find(a => a.axis === axis && +a.after === +after) || null; },
  // Insert (on) or remove (off) the aisle at a gap; the caller redraws and snapshots.
  setAisle(roof, axis, after, on) {
    const rest = (roof.aisles || []).filter(a => !(a.axis === axis && +a.after === +after));
    roof.aisles = on ? rest.concat([{ axis, after: +after }]) : rest;
  },
  // Share of a roof's area the panels keep once the gap is added around each one: (len × wid) ÷ ((len + gap) × (wid + gap)).
  // Racks on a flat roof only lose width (the row pitch already holds the space between rows).
  gapShare(roof, p, flat) {
    const g = this.gapMm(roof) / 1000;
    if (!g || !p || !p.len || !p.wid) return 1;
    return flat ? p.wid / (p.wid + g) : (p.len * p.wid) / ((p.len + g) * (p.wid + g));
  },

  // The engine's array list for the roofs in use. `gcr` is the ground cover ratio for flat roofs.
  arrays(roofs, gcr, packing) {
    const out = [];
    for (const r of roofs) {
      if (r.use === false) continue;
      const first = out.length;
      this._arrays(r, gcr, packing, out);
      const cap = this.maxModules(r);
      if (Number.isFinite(cap)) for (const a of out.slice(first)) { a.group = r.name; a.max_modules = cap; }     // the engine shares the roof's limit over its planes
    }
    return out;
  },
  _arrays(r, gcr, packing, out) {
    const pn = typeof Solar !== 'undefined' ? this.modFor(r, Solar.panel(Solar.cfg())) : null, share = this.gapShare(r, pn, false);
    packing = packing * share;
    if (this.usesPlanes(r)) {                                             // one array per plane in use, each at its own pitch and azimuth
      for (const q of this._planeAreas(r)) out.push({ name: r.name + ' · ' + q.plane.name, area_m2: q.area, packing, tilt_deg: q.plane.pitch, azimuth_deg: q.plane.trueAz });
      return;
    }
    const area = this.usableAreaM2(r);
    if (!area) return;
    if (this.isGround(r)) { out.push(this._groundArray(r, area, pn)); return; }
    out.push(r.shape === 'gable'
      ? { name: r.name, area_m2: area, packing, tilt_deg: +r.pitch, azimuth_deg: +r.azimuth }
      : { name: r.name, area_m2: area, packing: gcr * this.gapShare(r, pn, true), tilt_deg: +r.tilt, azimuth_deg: +r.azimuth });
  },

  // A ground array for the engine: its own GCR (from the row pitch it is laid at), the rack tilt (a tracker: 0, the engine turns it) and
  // the mount (tracker, bifacial; solar_hourly.mount_of). The packing is the GCR less the gaps between tables along a row.
  _groundArray(r, area, pn) {
    const G = PlanSolarGround, pitch = pn && typeof PlanSolarArray !== 'undefined' ? PlanSolarArray.groundPitch(r, pn) : null;
    const mount = pn ? G.mountFor(r, pn, pitch && pitch.pitch, typeof Solar !== 'undefined' ? Solar.panel(Solar.cfg()) : null) : { type: G.tracker(r) ? 'tracker' : 'fixed', gcr: G.num(r, 'gcr') };
    const d = pn ? G.dims(r, pn) : null, rowShare = d ? d.across * pn.wid / (d.tlen + Math.max(0, G.num(r, 'tableGap'))) : 1;   // module width over the row, the gaps out
    return { name: r.name, area_m2: area, packing: Math.min(0.98, mount.gcr * rowShare), tilt_deg: G.tiltOf(r),
      azimuth_deg: G.tracker(r) ? 0 : +r.azimuth || 0, mount };
  },

  // ── Corner editing (the one gesture set of CLAUDE.md: drag a node, Shift-click an edge adds one,
  // Alt-click or double-click a node removes it (a roof keeps three corners), double-click an edge adds one,
  // drag a midpoint to add and move a corner). Always live with the Select tool; no selection needed. ──
  // The nearest corner of any roof or keep-out within `tol` (world px) of a point, for snapping; `ignore` = corner objects to skip
  // (the one being dragged), or null.
  snapCorner(pt, tol, ignore) {
    let best = null, bd = tol;
    for (const r of this._polys()) for (const q of (r.points || [])) {
      if (ignore && ignore.has(q)) continue;
      const d = Math.hypot(pt.x - q.x, pt.y - q.y); if (d <= bd) { bd = d; best = q; }
    }
    return best ? { x: best.x, y: best.y } : null;
  },
  // Every outline with corners: the keep-out areas first (so they win over the roof under them), then the roofs.
  _polys() { const rs = this.roofs(); return rs.flatMap(r => r.keepouts || []).concat(rs); },
  nodeAt(pt, zoom, px) {
    const tol = (px || 8) / zoom;
    for (const r of this._polys()) for (let i = 0; i < (r.points || []).length; i++) if (Math.hypot(pt.x - r.points[i].x, pt.y - r.points[i].y) <= tol) return { roof: r, i };
    return null;
  },
  midAt(pt, zoom) {
    const tol = 7 / zoom;
    for (const r of this._polys()) {
      const n = (r.points || []).length;
      for (let i = 0; i < n && n >= 3; i++) {
        const a = r.points[i], b = r.points[(i + 1) % n];
        if (Math.hypot(pt.x - (a.x + b.x) / 2, pt.y - (a.y + b.y) / 2) <= tol) return { roof: r, i, mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
      }
    }
    return null;
  },
  edgeAt(pt, zoom) {
    const tol = 8 / zoom;
    for (const r of this._polys()) {
      const n = (r.points || []).length;
      for (let i = 0; i < n && n >= 3; i++) if (PlanEngine._distToSeg(pt, r.points[i], r.points[(i + 1) % n]) <= tol) return { roof: r, i };
    }
    return null;
  },
  // ── Keep-out areas: parts of a roof the module layout avoids (a skylight, a walkway, a shaded corner). `roof.keepouts`
  // [{id, keepout: true, points (world)}]. Their corners are edited with the roof's own gestures (`_polys`). ──
  addKeepout(roof, points) {
    if (!roof || !points || points.length < 3) return null;
    const k = { id: AppState.planGenId('pmko'), keepout: true, points: points.map(p => ({ x: p.x, y: p.y })) };
    (roof.keepouts = roof.keepouts || []).push(k); this._changed(); return k;
  },
  removeKeepout(roof, id) { roof.keepouts = (roof.keepouts || []).filter(k => k.id !== id); this._changed(); },
  // The keep-outs in metres (plan frame, the layout's), [] without a calibrated plan.
  keepoutsM(roof) {
    const f = PlanEngine.factor(); if (!f || !(roof.keepouts || []).length || typeof Roof3D === 'undefined') return [];
    return roof.keepouts.filter(k => k.points && k.points.length >= 3).map(k => Roof3D.toMetres(k.points, f));
  },
  // The share (0..1) of a polygon (metres) covered by the keep-outs, by sampling a grid (0.25 m, at most ~40000 points).
  keepFraction(polyM, ex) {
    if (!ex.length || !polyM || polyM.length < 3 || typeof Roof3D === 'undefined') return 0;
    const xs = polyM.map(p => p[0]), ys = polyM.map(p => p[1]), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const step = Math.max(0.25, Math.sqrt((x1 - x0) * (y1 - y0) / 40000));
    let inside = 0, hit = 0;
    for (let x = x0 + step / 2; x < x1; x += step) for (let y = y0 + step / 2; y < y1; y += step) {
      if (!Roof3D._inside([x, y], polyM)) continue;
      inside++; if (ex.some(e => Roof3D._inside([x, y], e))) hit++;
    }
    return inside ? hit / inside : 0;
  },
  // Make the roof face straight out of its edge i (the modules then run square to that edge): sets the TRUE azimuth
  // from the edge's outward normal on the plan, less the plan's north angle.
  alignToEdge(roof, i) {
    const pts = roof.points, n = pts.length, a = pts[i], b = pts[(i + 1) % n];
    const cx = pts.reduce((t, q) => t + q.x, 0) / n, cy = pts.reduce((t, q) => t + q.y, 0) / n;
    let nx = b.y - a.y, ny = -(b.x - a.x);
    if (nx * ((a.x + b.x) / 2 - cx) + ny * ((a.y + b.y) / 2 - cy) < 0) { nx = -nx; ny = -ny; }
    const bearing = Math.atan2(nx, -ny) * 180 / Math.PI;
    const az = ((Math.round((bearing - this.northAngle()) * 10) / 10 % 360) + 360) % 360;
    this.update(roof.id, { azimuth: az });
    return az;
  },
  insertNode(roof, i, p) {
    roof.points.splice(i + 1, 0, { x: p.x, y: p.y });
    this._changed();
  },
  removeNodeAt(pt, zoom) {
    const h = this.nodeAt(pt, zoom, 9);
    if (!h || h.roof.points.length <= 3) return false;
    h.roof.points.splice(h.i, 1);
    this._changed();
    return true;
  },
  addNodeAtEdge(pt, zoom) {
    const h = this.edgeAt(pt, zoom);
    if (!h) return false;
    this.insertNode(h.roof, h.i, pt);
    return true;
  },
  _changed() {
    if (typeof PlanMarkup !== 'undefined') { PlanMarkup.snapshot(); PlanMarkup.markDirty(); }
    if (typeof PlanEngine !== 'undefined') PlanEngine.requestDraw({ fg: true });
    if (typeof SolarBar !== 'undefined') SolarBar.render();                                  // the selection bar, totals and Roofs list follow every edit
  },
  // A keep-out area: hatched red with a dashed outline and its label.
  _drawKeepout(ctx, k, u) {
    if (!k.points || k.points.length < 3) return;
    ctx.save();
    ctx.beginPath(); k.points.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)); ctx.closePath();
    ctx.fillStyle = 'rgba(185,28,28,0.22)'; ctx.fill();
    ctx.strokeStyle = '#b91c1c'; ctx.lineWidth = 1.5 * u; ctx.setLineDash([6 * u, 4 * u]); ctx.stroke(); ctx.setLineDash([]);
    ctx.clip(); ctx.lineWidth = 1 * u; ctx.strokeStyle = 'rgba(185,28,28,0.5)';
    const xs = k.points.map(p => p.x), ys = k.points.map(p => p.y), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys), step = 8 * u;
    ctx.beginPath(); for (let d = x0 - (y1 - y0); d < x1; d += step) { ctx.moveTo(d, y1); ctx.lineTo(d + (y1 - y0), y0); } ctx.stroke();
    ctx.restore();
    const c = k.points.reduce((a, p) => ({ x: a.x + p.x / k.points.length, y: a.y + p.y / k.points.length }), { x: 0, y: 0 });
    ctx.save(); ctx.font = `600 ${11 * u}px sans-serif`; ctx.textAlign = 'center'; ctx.fillStyle = '#7f1d1d'; ctx.fillText('Keep-out', c.x, c.y + 4 * u); ctx.restore();
  },
  _handles(ctx, r, u) {
    ctx.save();
    ctx.fillStyle = '#fff'; ctx.strokeStyle = '#c2410c'; ctx.lineWidth = 1.4 * u;
    const n = r.points.length;
    for (let i = 0; i < n; i++) {
      const p = r.points[i], q = r.points[(i + 1) % n];
      ctx.beginPath(); ctx.rect(p.x - 4 * u, p.y - 4 * u, 8 * u, 8 * u); ctx.fill(); ctx.stroke();
      ctx.beginPath(); ctx.arc((p.x + q.x) / 2, (p.y + q.y) / 2, 3 * u, 0, 6.2832); ctx.fill(); ctx.stroke();
    }
    ctx.restore();
  },

  // An arrow down the facing plane (a gable: one on each plane) with the plane's true azimuth beside it.
  _slopeArrows(ctx, r, u) {
    if (this.isGround(r) && PlanSolarGround.tracker(r)) return this._trackerAxis(ctx, r, u);
    const g = r.shape === 'flat' || this.isGround(r) ? null : this.planesOf(r);
    if (g) return this._planeArrows(ctx, r, g, u);
    const b = this.planAz(r) * Math.PI / 180, d = { x: Math.sin(b), y: -Math.cos(b) };   // plan y runs down
    const pts = r.points, n = pts.length;
    const c = pts.reduce((a, p) => ({ x: a.x + p.x / n, y: a.y + p.y / n }), { x: 0, y: 0 });
    const ss = pts.map(p => (p.x - c.x) * d.x + (p.y - c.y) * d.y), q = (Math.max(...ss) - Math.min(...ss)) / 4;
    if (r.shape === 'gable') {                                                // the ridge across the middle (exact once the plan has a scale)
      const vs = pts.map(p => -(p.x - c.x) * d.y + (p.y - c.y) * d.x);
      ctx.save(); ctx.strokeStyle = '#7a3a05'; ctx.lineWidth = 3 * u; ctx.beginPath();
      ctx.moveTo(c.x - d.y * Math.min(...vs), c.y + d.x * Math.min(...vs)); ctx.lineTo(c.x - d.y * Math.max(...vs), c.y + d.x * Math.max(...vs)); ctx.stroke(); ctx.restore();
    }
    const list = r.shape === 'gable'
      ? [{ at: { x: c.x + d.x * q, y: c.y + d.y * q }, dir: d, az: +r.azimuth || 0 }, { at: { x: c.x - d.x * q, y: c.y - d.y * q }, dir: { x: -d.x, y: -d.y }, az: ((+r.azimuth || 0) + 180) % 360 }]
      : [{ at: c, dir: d, az: +r.azimuth || 0 }];
    const L = 26 * u;
    ctx.save();
    ctx.strokeStyle = '#1d4ed8'; ctx.fillStyle = '#1d4ed8'; ctx.lineWidth = 2 * u; ctx.lineCap = 'round';
    ctx.font = `600 ${11 * u}px sans-serif`; ctx.textAlign = 'center';
    for (const a of list) {
      const x0 = a.at.x - a.dir.x * L / 2, y0 = a.at.y - a.dir.y * L / 2, x1 = a.at.x + a.dir.x * L / 2, y1 = a.at.y + a.dir.y * L / 2;
      const nx = -a.dir.y, ny = a.dir.x, h = 6 * u;
      ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(x1 + a.dir.x * 2 * u, y1 + a.dir.y * 2 * u);
      ctx.lineTo(x1 - a.dir.x * h + nx * h * 0.6, y1 - a.dir.y * h + ny * h * 0.6);
      ctx.lineTo(x1 - a.dir.x * h - nx * h * 0.6, y1 - a.dir.y * h - ny * h * 0.6); ctx.closePath(); ctx.fill();
      ctx.fillText(Math.round(a.az) + '° ' + this.compass(a.az), a.at.x + nx * 14 * u, a.at.y + ny * 14 * u + 4 * u);
    }
    ctx.restore();
  },

  // A tracker array: its axis through the middle, with the rotation limit.
  _trackerAxis(ctx, r, u) {
    const n = r.points.length, c = r.points.reduce((a, p) => ({ x: a.x + p.x / n, y: a.y + p.y / n }), { x: 0, y: 0 });
    const b = (PlanSolarGround.num(r, 'trackAxis') + this.northAngle()) * Math.PI / 180, d = { x: Math.sin(b), y: -Math.cos(b) }, L = 40 * u;
    ctx.save(); ctx.strokeStyle = '#1d4ed8'; ctx.fillStyle = '#1d4ed8'; ctx.lineWidth = 2 * u; ctx.setLineDash([8 * u, 4 * u]);
    ctx.beginPath(); ctx.moveTo(c.x - d.x * L, c.y - d.y * L); ctx.lineTo(c.x + d.x * L, c.y + d.y * L); ctx.stroke(); ctx.setLineDash([]);
    ctx.font = `600 ${11 * u}px sans-serif`; ctx.textAlign = 'center';
    ctx.fillText('Tracker axis ±' + PlanSolarGround.num(r, 'trackLimit') + '°', c.x - d.y * 16 * u, c.y + d.x * 16 * u + 4 * u);
    ctx.restore();
  },
  // The inverter / MV stations of a ground array: a box with its kind.
  _drawStations(ctx, r, u) {
    for (const t of (r.stations || [])) {
      const s = 9 * u, mv = t.kind === 'mv';
      ctx.save(); ctx.fillStyle = mv ? '#7c2d12' : '#1f4e79'; ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5 * u;
      ctx.fillRect(t.x - s, t.y - s, 2 * s, 2 * s); ctx.strokeRect(t.x - s, t.y - s, 2 * s, 2 * s);
      ctx.fillStyle = '#fff'; ctx.font = `700 ${9 * u}px sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(mv ? 'MV' : 'INV', t.x, t.y + 0.5 * u);
      ctx.fillStyle = '#111827'; ctx.textBaseline = 'alphabetic'; ctx.font = `${10 * u}px sans-serif`; ctx.fillText(t.name || (mv ? 'MV station' : 'Inverter station'), t.x, t.y + s + 11 * u);
      ctx.restore();
    }
  },
  // The ground array's label: the mount and its size.
  _groundLabel(r, a) {
    const G = PlanSolarGround, m = G.tracker(r) ? 'tracker ±' + G.num(r, 'trackLimit') + '°' : 'fixed ' + G.num(r, 'tilt') + '°';
    return `${r.name} · ${m}${a != null ? ' · ' + (a >= 10000 ? (a / 10000).toFixed(2) + ' ha' : a.toFixed(0) + ' m²') : ''}`;
  },

  // Planes from RoofPlanes: each plane's outline (ridges, hips and valleys show as the lines between them), an arrow down it
  // (blue when it carries modules, grey when not) and its true azimuth; then the objects standing on the roof.
  _planeArrows(ctx, r, g, u) {
    const f = g.f, L = 24 * u;
    ctx.save();
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    const rl = this.ridgeLineM(r, g);                                          // a gable's ridge, drawn so a wrong one shows on the plan
    if (rl) { const a = this.toWorld(rl[0], f), b = this.toWorld(rl[1], f); ctx.strokeStyle = '#7a3a05'; ctx.lineWidth = 3 * u; ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); }
    const arrowed = new Set();
    g.planes.forEach((pl, i) => {
      ctx.beginPath();
      pl.poly.forEach((m, k) => { const w = this.toWorld(m, f); k ? ctx.lineTo(w.x, w.y) : ctx.moveTo(w.x, w.y); });
      ctx.closePath(); ctx.strokeStyle = 'rgba(194,65,12,0.75)'; ctx.lineWidth = 1 * u; ctx.stroke();
      if (arrowed.has(pl.name)) return;                                       // one arrow per plane, on its largest piece
      arrowed.add(pl.name);
      const big = g.planes.filter(q => q.name === pl.name).sort((a, b) => Math.abs(RoofPlanes._area(b.poly)) - Math.abs(RoofPlanes._area(a.poly)))[0];
      const cm = big.poly.reduce((a, q) => [a[0] + q[0] / big.poly.length, a[1] + q[1] / big.poly.length], [0, 0]);
      const c = this.toWorld(cm, f), b = pl.az * Math.PI / 180, d = { x: Math.sin(b), y: -Math.cos(b) };
      const col = g.use[i] ? '#1d4ed8' : '#9ca3af';
      const x0 = c.x - d.x * L / 2, y0 = c.y - d.y * L / 2, x1 = c.x + d.x * L / 2, y1 = c.y + d.y * L / 2, nx = -d.y, ny = d.x, h = 6 * u;
      ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineWidth = 2 * u;
      ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(x1 + d.x * 2 * u, y1 + d.y * 2 * u); ctx.lineTo(x1 - d.x * h + nx * h * 0.6, y1 - d.y * h + ny * h * 0.6); ctx.lineTo(x1 - d.x * h - nx * h * 0.6, y1 - d.y * h - ny * h * 0.6); ctx.closePath(); ctx.fill();
      ctx.font = `600 ${11 * u}px sans-serif`; ctx.textAlign = 'center';
      const txt = Math.round(pl.trueAz) + '° ' + this.compass(pl.trueAz) + (g.use[i] ? '' : ' · off'), tx = c.x + nx * 14 * u, ty = c.y + ny * 14 * u + 4 * u;
      ctx.fillText(txt, tx, ty);
      const tw = ctx.measureText(txt).width / 2 + 3 * u;                           // a click on the arrow or its words puts panels on / off that plane
      (this._planeHits = this._planeHits || []).push({ id: r.id, name: pl.name, x0: Math.min(c.x - 14 * u, tx - tw), x1: Math.max(c.x + 14 * u, tx + tw), y0: Math.min(c.y - 14 * u, ty - 12 * u), y1: Math.max(c.y + 14 * u, ty + 4 * u) });
    });
    ctx.restore();
  },
  // The ridge of a gable in metres (plan frame): the edge its two planes share, as [[x, y], [x, y]], or null.
  ridgeLineM(r, g) {
    if (r.shape !== 'gable' || !g || !g.planes[0] || typeof Roof3D === 'undefined') return null;
    const fr = g.planes[0], { u, w } = Roof3D.axes(fr.az), ss = fr.poly.map(p => p[0] * u[0] + p[1] * u[1]), smin = Math.min(...ss);
    const on = fr.poly.filter((p, k) => ss[k] - smin < 1e-6); if (on.length < 2) return null;
    const vs = on.map(p => p[0] * w[0] + p[1] * w[1]);
    return [on[vs.indexOf(Math.min(...vs))], on[vs.indexOf(Math.max(...vs))]];
  },
  // The plane label under a point (world px) from the last draw: {roof, name} or null.
  _planeHits: [],
  planeAt(pt) {
    if (!this.slopeShown()) return null;
    const h = this._planeHits.find(b => pt.x >= b.x0 && pt.x <= b.x1 && pt.y >= b.y0 && pt.y <= b.y1); if (!h) return null;
    const roof = this.roofs().find(r => r.id === h.id); return roof ? { roof, name: h.name } : null;
  },
  // Panels on / off one plane of a roof (a gable's front or back, or any plane of a hip, mono…).
  togglePlane(roof, name) {
    if (roof.shape === 'gable') {
      const [F, B] = this.gableNames(roof), u = this.gableUse(roof);
      if (name === F) this.setGableUse(roof, !u[0], u[1]); else if (name === B) this.setGableUse(roof, u[0], !u[1]); else return false;
    } else {
      const g = this.planesOf(roof); if (!g) return false;
      const i = g.planes.findIndex(p => p.name === name); if (i < 0) return false;
      roof.planeUse = Object.assign({}, roof.planeUse || {}, { [name]: !g.use[i] });
    }
    this.afterSlopeEdit(roof);
    return true;
  },
  // After the ridge, the facing or the planes in use changed: undo step, redraw, the 3D view, the panels and the single line follow.
  afterSlopeEdit(roof) {
    if (roof) roof.slopeOk = true;                                             // the user has set this roof's slope: step 3 of the Solar steps
    this._changed();
    if (typeof PlanSolarArray !== 'undefined' && roof && roof.array) PlanSolarArray._queue();
    if (typeof RoofEditor !== 'undefined') RoofEditor._refresh();
  },

  // ── The ridge handle: a picked gable, mono or flat roof has a round handle off the end of its ridge; drag it to turn the ridge (it
  // snaps to the roof's own edges, else to 15° steps). Hip, pyramid and cross-gable roofs take their ridges from the outline. ──
  _turnable(r) { return r && (['gable', 'mono', 'flat'].includes(r.shape) || (r.shape === 'ground' && !PlanSolarGround.tracker(r))) && r.points && r.points.length >= 3; },
  _ridgeHandle(r, u) {
    const n = r.points.length, c = r.points.reduce((a, p) => ({ x: a.x + p.x / n, y: a.y + p.y / n }), { x: 0, y: 0 });
    const b = this.ridgeBearing(r) * Math.PI / 180, d = { x: Math.sin(b), y: -Math.cos(b) };
    const ext = Math.max(...r.points.map(p => (p.x - c.x) * d.x + (p.y - c.y) * d.y));
    return { c, d, x: c.x + d.x * (ext + 26 * u), y: c.y + d.y * (ext + 26 * u), ext };
  },
  _handleRoof() {
    if (this.sel.size !== 1 || typeof PlanTools === 'undefined' || !PlanTools.active || PlanTools.active.id !== 'select') return null;
    const r = this.roofs().find(x => this.sel.has(x.id)); return this._turnable(r) ? r : null;
  },
  ridgeHit(pt, zoom) {
    const r = this._handleRoof(); if (!r) return null;
    const h = this._ridgeHandle(r, 1 / zoom);
    return Math.hypot(pt.x - h.x, pt.y - h.y) <= 10 / zoom ? r : null;
  },
  // The plan bearing (0..180) of the line from the roof's middle to a point, snapped to the roof's edges (within 5°) or 15° steps.
  snapRidge(r, pt) {
    const n = r.points.length, c = r.points.reduce((a, p) => ({ x: a.x + p.x / n, y: a.y + p.y / n }), { x: 0, y: 0 });
    const b = this._n180(Math.atan2(pt.x - c.x, -(pt.y - c.y)) * 180 / Math.PI), diff = (a) => { const x = Math.abs(a - b) % 180; return Math.min(x, 180 - x); };
    let best = null;
    for (let i = 0; i < n; i++) { const e = this.edgeBearing(r, i); if (diff(e) <= 5 && (best == null || diff(e) < diff(best))) best = e; }
    return best != null ? Math.round(best * 10) / 10 : this._n180(Math.round(b / 15) * 15);
  },
  dragRidge(r, pt) {
    const b = this.snapRidge(r, pt);
    if (Math.abs(this.ridgeBearing(r) - b) < 0.05) return;
    this.setRidge(r, b);
    if (typeof PlanMarkup !== 'undefined') PlanMarkup.markDirty();
    if (typeof RoofEditor !== 'undefined' && RoofEditor.on && typeof Roof3D !== 'undefined') Roof3D._live(); else if (typeof PlanEngine !== 'undefined') PlanEngine.requestDraw({ fg: true });
    if (typeof SolarBar !== 'undefined') SolarBar.render();
  },
  _drawRidgeHandle(ctx, u) {
    const r = this._handleRoof(); if (!r) return;
    const h = this._ridgeHandle(r, u);
    ctx.save();
    ctx.strokeStyle = '#7a3a05'; ctx.lineWidth = 1.4 * u; ctx.setLineDash([4 * u, 3 * u]);
    ctx.beginPath(); ctx.moveTo(h.c.x - h.d.x * h.ext, h.c.y - h.d.y * h.ext); ctx.lineTo(h.x, h.y); ctx.stroke(); ctx.setLineDash([]);
    ctx.beginPath(); ctx.arc(h.x, h.y, 8 * u, 0, 6.2832); ctx.fillStyle = '#fff'; ctx.fill(); ctx.lineWidth = 2 * u; ctx.stroke();
    ctx.beginPath(); ctx.arc(h.x, h.y, 4 * u, -2.6, 1.6); ctx.stroke();
    ctx.fillStyle = '#7a3a05'; ctx.font = `600 ${11 * u}px sans-serif`; ctx.textAlign = 'left';
    ctx.fillText(r.shape === 'gable' ? 'Ridge' : r.shape === 'mono' ? 'High edge' : r.shape === 'ground' ? 'Rows (along)' : 'Rows', h.x + 12 * u, h.y + 4 * u);
    ctx.restore();
  },

  // The objects standing on a roof (vents, chimneys, skylights, parapets, air-con units): the same ones the 3D view draws, each as its
  // plan footprint with a one-letter tag, picked ones outlined blue. Drawn whatever the slope arrows setting says.
  _objTag: { vent: 'V', chimney: 'C', skylight: 'S', parapet: 'P', aircon: 'A' },
  _drawObjects(ctx, r, u) {
    const f = PlanEngine.factor(); if (!f || !(r.objects || []).length) return;
    const pick = typeof Roof3D !== 'undefined' && Roof3D.sel && Roof3D.sel.obj ? Roof3D.sel.obj : null;
    ctx.save(); ctx.lineJoin = 'round';
    for (const o of r.objects) {
      const a = (+o.rot || 0) * Math.PI / 180, ca = Math.cos(a), sa = Math.sin(a), hw = Math.max(o.w / 2 / f, 2.5 * u), hd = Math.max(o.d / 2 / f, 2.5 * u), on = pick === o.id;
      ctx.beginPath();
      [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]].forEach(([x, y], k) => { const px = o.x + x * ca - y * sa, py = o.y + x * sa + y * ca; k ? ctx.lineTo(px, py) : ctx.moveTo(px, py); });
      ctx.closePath(); ctx.fillStyle = '#ffffff'; ctx.fill(); ctx.strokeStyle = on ? '#2563eb' : '#111827'; ctx.lineWidth = (on ? 2.5 : 1.5) * u; ctx.stroke();
      if (Math.min(hw, hd) * 2 / u >= 11) { const px = Math.min(12, Math.min(hw, hd) * 1.4 / u); ctx.fillStyle = on ? '#2563eb' : '#111827'; ctx.font = `600 ${px * u}px sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(this._objTag[o.type] || '?', o.x, o.y); }
    }
    ctx.restore();
  },
  // The roof object under a world point, or null: {roof, obj}.
  objectAt(pt, zoom) {
    const f = PlanEngine.factor(); if (!f) return null;
    const tol = 8 / (zoom || 1);
    for (const r of this.roofs()) for (const o of (r.objects || [])) if (Math.hypot(pt.x - o.x, pt.y - o.y) <= Math.max(tol, Math.max(o.w, o.d) / 2 / f)) return { roof: r, obj: o };
    return null;
  },
  // Pick an object (and its roof), as a click in 3D does.
  selectObject(hit) {
    this.selectRoofs([hit.roof.id]);
    if (typeof Roof3D !== 'undefined') Roof3D.sel = { roof: hit.roof.id, obj: hit.obj.id };
    if (typeof RoofEditor !== 'undefined') { RoofEditor.tab = 'detail'; RoofEditor.renderPanel(); }
    if (typeof Roof3D !== 'undefined' && Roof3D.view) Roof3D.view.redraw();
    if (typeof PlanEngine !== 'undefined') PlanEngine.requestDraw({ fg: true });
  },

  // The north arrow, in screen pixels (call after the world transform is restored): top-right of the plan,
  // pointing to true north, with the angle when the plan is not drawn north up. Drawn once a roof exists.
  drawNorth(ctx, cssW) {
    if (!this.roofs().length && !this.northAngle()) return;
    const a = this.northAngle(), r = a * Math.PI / 180, cx = cssW - 44, cy = 52;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.fillStyle = 'rgba(255,255,255,0.85)'; ctx.strokeStyle = '#9ca3af'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(0, 0, 24, 0, 6.2832); ctx.fill(); ctx.stroke();
    ctx.rotate(r);
    ctx.fillStyle = '#111827';
    ctx.beginPath(); ctx.moveTo(0, -17); ctx.lineTo(7, 8); ctx.lineTo(0, 4); ctx.lineTo(-7, 8); ctx.closePath(); ctx.fill();
    ctx.font = '600 11px sans-serif'; ctx.textAlign = 'center'; ctx.fillText('N', 0, -20);
    ctx.restore();
    if (a) { ctx.save(); ctx.font = '11px sans-serif'; ctx.textAlign = 'center'; ctx.fillStyle = '#374151'; ctx.fillText('N +' + a + '°', cx, cy + 40); ctx.restore(); }
  },

  // Canvas overlay: each roof as an amber outline with its name, shape and usable area.
  draw(ctx, zoom) {
    const roofs = this.roofs();
    if (typeof PlanSolarGround !== 'undefined') PlanSolarGround.drawTerrain(ctx, zoom);       // the site survey's spot heights
    if (!roofs.length) return;
    const u = 1 / zoom, labels = [];
    this._planeHits = [];
    for (const r of roofs) {
      if (!r.points || r.points.length < 3) continue;
      ctx.save();
      ctx.beginPath();
      r.points.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y));
      ctx.closePath();
      const gr = this.isGround(r);
      ctx.fillStyle = r.use === false ? 'rgba(107,114,128,0.22)' : gr ? 'rgba(101,163,13,0.13)' : 'rgba(217,130,43,0.16)';
      ctx.fill();
      const picked = this.sel.has(r.id);
      ctx.strokeStyle = picked ? '#2563eb' : r.use === false ? '#6b7280' : gr ? '#3f6212' : '#c2410c';
      ctx.lineWidth = (picked ? 3 : gr ? 2 : 1.6) * u;
      ctx.setLineDash(gr ? [2 * u, 3 * u, 10 * u, 3 * u] : [7 * u, 4 * u]);                  // a ground array's outline is its fence
      ctx.stroke();
      ctx.setLineDash([]);
      const c = r.points.reduce((a, p) => ({ x: a.x + p.x / r.points.length, y: a.y + p.y / r.points.length }), { x: 0, y: 0 });
      const a = this.usableAreaM2(r);
      ctx.fillStyle = '#7c2d12';
      ctx.font = `${12 * u}px sans-serif`;
      ctx.textAlign = 'center';
      for (const k of (r.keepouts || [])) this._drawKeepout(ctx, k, u);
      if (typeof PlanTools !== 'undefined' && PlanTools.active && PlanTools.active.id === 'select') { this._handles(ctx, r, u); for (const k of (r.keepouts || [])) this._handles(ctx, k, u); }
      if (this.slopeShown()) this._slopeArrows(ctx, r, u);
      this._drawObjects(ctx, r, u);
      if (gr) this._drawStations(ctx, r, u);
      ctx.fillStyle = '#7c2d12'; ctx.textAlign = 'center'; ctx.font = `${12 * u}px sans-serif`;
      if (gr) labels.push({ text: this._groundLabel(r, a), x: c.x, y: c.y, picked });
      else labels.push({ text: `${r.name} · ${r.shape === 'flat' ? 'flat, ' + r.tilt + '° racks' : r.shape + ' ' + r.pitch + '°'}${a != null ? ' · ' + a.toFixed(0) + ' m²' : ''}`, x: c.x, y: c.y, picked });
      ctx.restore();
    }
    // Roof names: picked roofs first, each moved down a line at a time until it clears the ones already written; one that never
    // clears is left out (its roof is still outlined, and the Roof editor names it).
    ctx.save(); ctx.fillStyle = '#7c2d12'; ctx.textAlign = 'center'; ctx.font = `${12 * u}px sans-serif`;
    const taken = [];
    for (const l of labels.sort((p, q) => (q.picked ? 1 : 0) - (p.picked ? 1 : 0))) {
      const w = ctx.measureText(l.text).width, h = 14 * u;
      for (let k = 0; k < 5; k++) {
        const y = l.y + k * h, box = { x0: l.x - w / 2 - 2 * u, x1: l.x + w / 2 + 2 * u, y0: y - h + 2 * u, y1: y + 3 * u };
        if (taken.some(t => box.x0 < t.x1 && box.x1 > t.x0 && box.y0 < t.y1 && box.y1 > t.y0)) continue;
        taken.push(box); ctx.fillText(l.text, l.x, y); break;
      }
    }
    ctx.restore();
    this._drawRidgeHandle(ctx, u);
    this._drawChips(ctx, zoom);
  },
};

if (typeof module !== 'undefined' && module.exports) module.exports = PlanSolar;
