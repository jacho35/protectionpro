/* ProtectionPro — the floor's space, shared by every tab that works on the building (Lighting, WiFi, CCTV).
 *
 * 1. The Space section of the left panel (`sectionHtml`): the same room / wall tools in WiFi and CCTV that Lighting
 *    has — Room, Room from a shape, Detect room, Walls, Doors, Windows, Outdoor area — so a floor is drawn once,
 *    in whichever tab, and read by all of them.
 * 2. Outdoor areas round a building (`holesOf`, `areaM2`, `inArea`): an outdoor area drawn over rooms has the
 *    building cut out of it — the outside face of the walls where rooms have walls, the room outlines where they do
 *    not (`footprints`: the union of the full wall bands and the rooms, as outer loops with any courtyards inside).
 *    Only the part inside the area is taken off; the area's own outline never changes. On unless the area's
 *    `cut === false` (its Properties checkbox). Lighting's area calculation, CCTV's coverage, the plan drawing,
 *    the area figures and the DXF all use it.
 *
 * Pure geometry is node-tested: testing/unit/planspace.test.js.
 */

const PlanSpace = {
  // ─────────────────────────── the Space section ───────────────────────────
  rows(dom) {
    const c = (typeof PLAN_DEFS !== 'undefined' && PLAN_DEFS.room) ? PLAN_DEFS.room.stroke : '#0ea5e9';
    if (dom !== 'retic') return [
      { kind: 'draw', type: 'draw', name: 'Draw', color: c, desc: 'The building’s outside walls (Envelope), walls, a room, a rectangle or a shape' },
      { kind: 'spacedetect', type: 'detect', name: 'Detect', color: c, desc: 'Walls, rooms and doors from the architect’s DXF, or rooms from a plan image' },
      { kind: 'wallopening', type: 'door', name: 'Openings', color: '#475569', desc: 'Doors, windows and openings: click on a wall' },
      { kind: 'room', type: 'outdoor', name: 'Outdoor area', color: '#16a34a', desc: 'Drag a rectangle or click the corners round everything: the buildings are cut out' },
      { kind: 'roomschedule', type: 'roomschedule', name: 'Room schedule', color: '#0f766e', desc: 'Every room in one table: use, ceiling and escape route, one room or many at once; CSV' },
    ];
    return [
      { kind: 'room', type: 'room', name: dom === 'retic' ? 'Building' : 'Room', color: c, desc: dom === 'retic' ? 'Click the corners: it blocks the view' : 'Click the room’s inside corners; the walls go outside them' },
      { kind: 'roomshape', type: 'roomshape', name: 'Room from a shape', color: c, desc: 'Rectangle, L, T, U or any outline' },
      { kind: 'roomdetect', type: 'roomdetect', name: 'Detect room', color: c, desc: 'Every closed room at once from the drawing, or click inside one' },
      { kind: 'wall', type: 'wall', name: 'Walls', color: '#475569', desc: 'Corner to corner; rooms fill in between' },
      { kind: 'walldetect', type: 'walldetect', name: 'Detect walls', color: '#475569', desc: 'From the architect’s DXF wall lines, or a building outline' },
      { kind: 'wallopening', type: 'door', name: 'Doors', color: '#475569', desc: 'Click on a wall' },
      { kind: 'wallopening', type: 'window', name: 'Windows', color: '#475569', desc: 'Click on a wall' },
      { kind: 'room', type: 'outdoor', name: 'Outdoor area', color: '#16a34a', desc: 'Drag a rectangle or click the corners round everything: the buildings are cut out' },
    ];
  },
  // `heading`: the panel's own heading markup for a section title (WiFi / CCTV use .wf-h).
  sectionHtml(dom, cls) {
    const pm = AppState.planMarkup, rooms = (pm.rooms || []).filter(r => (r.points || []).length >= 3 && (!r.kind || r.kind === 'room')).length;
    const walls = (pm.walls || []).length;
    const rows = this.rows(dom).map(it => PlanUI._pfRow(it)).join('');
    return `<div class="${cls || 'wf-h'}">Space · rooms and walls <span class="pf-n">${rooms} room${rooms === 1 ? '' : 's'}${walls ? ` · ${walls} wall${walls === 1 ? '' : 's'}` : ''}</span></div><div class="pf-tools wf-tools">${rows}</div>`;
  },

  /** Indoor rooms on the active floor (the ones every building tool works on). */
  roomCount() { return ((AppState.planMarkup && AppState.planMarkup.rooms) || []).filter(r => (r.points || []).length >= 3 && (!r.kind || r.kind === 'room')).length; },
  // The Plan's Draw panel (Building): the same tools, as a foldable group of the palette (folded once the floor has rooms).
  paletteHtml(dom, open) {
    const n = this.roomCount();
    return `<section class="pf-grp pf-space" aria-label="Space: rooms and walls">${PlanUI._pfSec('__space', 'Space · rooms and walls', n + (n === 1 ? ' room' : ' rooms'), open)}`
      + (open ? this.rows(dom).map(it => PlanUI._pfRow(it)).join('') + (n ? '' : `<div class="pf-space-note">Rooms are shared: Lighting, WiFi, CCTV, Fire and Auto circuits all use the ones drawn here.</div>`) : '') + `</section>`;
  },
  // A dialog that needs rooms and finds none (Fire, Auto circuits): two buttons that close it and arm the tool.
  emptyHtml(what) {
    return `<div class="pba-empty ps-empty"><b>No rooms on this floor.</b> ${escHtml(what)}
      <div class="ps-empty-acts"><button type="button" class="plan-btn primary" data-space-go="draw">Draw rooms</button><button type="button" class="plan-btn" data-space-go="spacedetect">Detect rooms</button></div></div>`;
  },
  /**
   * The facts every tool shares, on an indoor room's panel (RoomUses): Use, Ceiling height, Escape route.
   * `o.ceil === false`: the panel already has a ceiling field writing the same value (Lighting's room panel).
   */
  roomFieldsHtml(rm, o = {}) {
    if (typeof RoomUses === 'undefined' || !RoomUses.isRoom(rm) || (rm.points || []).length < 3) return '';
    const u = RoomUses.rowOf(rm), h = Number(rm.ceilH) > 0 ? rm.ceilH : '', esc = escHtml;
    const ph = RoomUses.ceilOf(rm) || ((typeof RoomLighting !== 'undefined' ? RoomLighting.DEFAULTS.ceilH : 2.7) + ' assumed');
    const escAuto = u ? (u.escape ? 'yes' : 'no') : 'no';
    const escSel = typeof rm.escape === 'boolean' ? (rm.escape ? 'yes' : 'no') : 'auto';
    return `<div class="plan-props-sec">Room <span class="plan-props-sec-sub">shared by Lighting, WiFi, CCTV, Fire and Auto circuits</span></div>
      <div class="plan-field"><label class="plan-field-label">Use</label><select data-room-shared="use">${RoomUses.options(u ? u.id : '')}</select></div>`
      + (o.ceil === false ? '' : `<div class="plan-field"><label class="plan-field-label">Ceiling height <span class="plan-field-unit">(m)</span></label><input type="number" min="1.5" max="40" step="0.1" data-room-shared="ceilH" value="${esc(h)}" placeholder="${esc(ph)}"></div>`)
      + `<div class="plan-field"><label class="plan-field-label">Escape route</label><select data-room-shared="escape"><option value="auto"${escSel === 'auto' ? ' selected' : ''}>From the use (${escAuto})</option><option value="yes"${escSel === 'yes' ? ' selected' : ''}>Yes</option><option value="no"${escSel === 'no' ? ' selected' : ''}>No</option></select></div>`;
  },
  /** A change in that block (any props panel): true when it was one of its fields. */
  onRoomField(e, rm) {
    const k = e.target.dataset && e.target.dataset.roomShared;
    if (!k || !rm || typeof RoomUses === 'undefined') return false;
    if (e.type !== 'change') return true;
    this.setShared([rm], k, e.target.value);
    return true;
  },
  /** Set one shared fact on several rooms (one undo step), then redraw what reads it. */
  setShared(rooms, k, v) {
    const applyTask = typeof RoomLighting !== 'undefined' ? RoomLighting.applyTask.bind(RoomLighting) : null;
    for (const rm of rooms) {
      if (k === 'use') RoomUses.setUse(rm, v, applyTask);
      else if (k === 'ceilH') RoomUses.setCeil(rm, v);
      else if (k === 'escape') RoomUses.setEscape(rm, v);
    }
    PlanMarkup.snapshot(); PlanMarkup.markDirty();
    if (typeof PlanEngine !== 'undefined') PlanEngine.requestDraw({ fg: true });
    if (PlanMarkup.refreshProps) PlanMarkup.refreshProps();
    if (typeof LightingWS !== 'undefined' && LightingWS.refresh && PlanMarkup.context === 'lighting') LightingWS.refresh();
  },

  /** Arm a Space tool from outside the palette ('draw' | 'spacedetect' | 'wallopening'). */
  arm(kind) {
    if (typeof PlanMarkup === 'undefined' || typeof PlanTools === 'undefined') return;
    if (PlanMarkup.context === 'plan' && PlanMarkup.mode !== 'draw') PlanMarkup.setMode('draw');
    if (PlanMarkup.selectedIds.size) PlanMarkup.setSelection([]);
    const it = this.rows('building').find(r => r.kind === kind) || this.rows('building')[0];
    PlanTools.set(PlanUI._toolFor(it.kind), { type: it.type });
    if (PlanUI.renderPalette) PlanUI.renderPalette();
  },

  // ─────────────────────────── pure geometry ───────────────────────────
  _pip(pt, poly) {
    let c = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const a = poly[i], b = poly[j];
      if ((a.y > pt.y) !== (b.y > pt.y) && pt.x < (b.x - a.x) * (pt.y - a.y) / (b.y - a.y) + a.x) c = !c;
    }
    return c;
  },
  _area(p) { let s = 0; for (let i = 0, n = p.length; i < n; i++) { const a = p[i], b = p[(i + 1) % n]; s += a.x * b.y - b.x * a.y; } return Math.abs(s) / 2; },
  _bbox(p) { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const q of p) { x0 = Math.min(x0, q.x); y0 = Math.min(y0, q.y); x1 = Math.max(x1, q.x); y1 = Math.max(y1, q.y); } return { x0, y0, x1, y1 }; },
  _crosses(P, Q) {
    for (let i = 0; i < P.length; i++) for (let j = 0; j < Q.length; j++) {
      const a = P[i], b = P[(i + 1) % P.length], c = Q[j], d = Q[(j + 1) % Q.length];
      const ux = b.x - a.x, uy = b.y - a.y, vx = d.x - c.x, vy = d.y - c.y, den = ux * vy - uy * vx;
      if (Math.abs(den) < 1e-12) continue;
      const t = ((c.x - a.x) * vy - (c.y - a.y) * vx) / den, r = ((c.x - a.x) * uy - (c.y - a.y) * ux) / den;
      if (t > 1e-9 && t < 1 - 1e-9 && r > 1e-9 && r < 1 - 1e-9) return true;
    }
    return false;
  },
  // Join boundary segments [[x1,y1,x2,y2]] into closed loops of points.
  loopsOf(segs, tol) {
    tol = tol || 1e-4;
    const key = (x, y) => Math.round(x / tol) + ',' + Math.round(y / tol);
    const adj = new Map(), used = new Array(segs.length).fill(false);
    segs.forEach((s, i) => { for (const k of [key(s[0], s[1]), key(s[2], s[3])]) { if (!adj.has(k)) adj.set(k, []); adj.get(k).push(i); } });
    const loops = [];
    for (let i = 0; i < segs.length; i++) {
      if (used[i]) continue;
      used[i] = true;
      const start = key(segs[i][0], segs[i][1]), pts = [{ x: segs[i][0], y: segs[i][1] }];
      let cur = { x: segs[i][2], y: segs[i][3] };
      for (let guard = 0; guard < segs.length + 2; guard++) {
        const k = key(cur.x, cur.y);
        if (k === start) break;
        pts.push(cur);
        const j = (adj.get(k) || []).find(m => !used[m]);
        if (j === undefined) { pts.length = 0; break; }
        used[j] = true;
        const s = segs[j], fwd = key(s[0], s[1]) === k;
        cur = fwd ? { x: s[2], y: s[3] } : { x: s[0], y: s[1] };
      }
      if (pts.length >= 3) loops.push(this._dropCollinear(pts));
    }
    return loops;
  },
  _dropCollinear(p) {
    const out = [];
    for (let i = 0; i < p.length; i++) {
      const a = p[(i - 1 + p.length) % p.length], b = p[i], c = p[(i + 1) % p.length];
      if (Math.abs((b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x)) > 1e-9 * (1 + Math.hypot(c.x - a.x, c.y - a.y) ** 2)) out.push(b);
    }
    return out.length >= 3 ? out : p;
  },
  /**
   * Footprints from shapes (polygons of {x,y}): their union as [{ outer, inner: [courtyards] }]. Pure.
   */
  footprintsOf(shapes, minWidth) {
    if (!shapes.length || typeof PlanWalls === 'undefined') return [];
    const loops = this.loopsOf(PlanWalls.outlineOf(shapes));
    // a loop inside another is a courtyard of it; nested deeper (an island in a courtyard) is a building of its own
    const depth = loops.map((L, i) => loops.reduce((d, M, j) => d + (j !== i && this._area(M) > this._area(L) && this._pip(L[0], M) ? 1 : 0), 0));
    const fps = loops.map((L, i) => ({ L, d: depth[i] })).filter(o => o.d % 2 === 0).map(o => ({ outer: o.L, inner: [] }));
    loops.forEach((L, i) => {
      if (depth[i] % 2 === 0) return;
      // a strip between rooms drawn apart without walls is not a courtyard: narrower than minWidth, it stays building
      let per = 0; for (let k = 0; k < L.length; k++) { const a = L[k], b = L[(k + 1) % L.length]; per += Math.hypot(b.x - a.x, b.y - a.y); }
      if (minWidth && 4 * this._area(L) / per < minWidth) return;
      const host = fps.filter(fp => this._pip(L[0], fp.outer)).sort((a, b) => this._area(a.outer) - this._area(b.outer))[0];
      if (host) host.inner.push(L);
    });
    return fps;
  },
  inFootprint(fp, pt) { return this._pip(pt, fp.outer) && !fp.inner.some(I => this._pip(pt, I)); },
  // Does the footprint reach into the area at all?
  touches(fp, area) {
    const a = this._bbox(area), b = this._bbox(fp.outer);
    if (b.x1 < a.x0 || b.x0 > a.x1 || b.y1 < a.y0 || b.y0 > a.y1) return false;
    if (fp.outer.some(p => this._pip(p, area))) {
      // wholly inside a courtyard of this building? then not
      return !(fp.inner.some(I => area.every(p => this._pip(p, I))));
    }
    return area.some(p => this.inFootprint(fp, p)) || this._crosses(area, fp.outer);
  },
  // Area (px²) of the part of the footprint inside the polygon: exact when the footprint lies wholly inside, else sampled.
  overlapArea(fp, area) {
    const inside = fp.outer.every(p => this._pip(p, area)) && !this._crosses(area, fp.outer);
    if (inside) return this._area(fp.outer) - fp.inner.reduce((s, I) => s + this._area(I), 0);
    const a = this._bbox(area), b = this._bbox(fp.outer);
    const x0 = Math.max(a.x0, b.x0), y0 = Math.max(a.y0, b.y0), x1 = Math.min(a.x1, b.x1), y1 = Math.min(a.y1, b.y1);
    if (!(x1 > x0 && y1 > y0)) return 0;
    const N = 160, dx = (x1 - x0) / N, dy = (y1 - y0) / N;
    let n = 0;
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) { const p = { x: x0 + (i + 0.5) * dx, y: y0 + (j + 0.5) * dy }; if (this._pip(p, area) && this.inFootprint(fp, p)) n++; }
    return n * dx * dy;
  },

  // ─────────────────────────── the floor ───────────────────────────
  // The building footprints on the active floor (cached until rooms or walls change).
  footprints() {
    const pm = AppState.planMarkup, f = typeof PlanEngine !== 'undefined' ? PlanEngine.factor() : null;
    const rooms = (pm.rooms || []).filter(r => (!r.kind || r.kind === 'room') && (r.points || []).length >= 3);
    const key = (f || 0) + '|' + JSON.stringify(rooms.map(r => r.points)) + JSON.stringify(pm.walls || []) + JSON.stringify(pm.wallNodes || []);
    if (this._fpKey === key) return this._fp;
    const shapes = rooms.map(r => r.points.map(p => ({ x: p.x, y: p.y })));
    if (f && typeof PlanWalls !== 'undefined' && (pm.walls || []).length) { const S = PlanWalls._shapes(f, true); shapes.push(...S.polys.map(p => p.pts), ...S.joins); }
    this._fp = this.footprintsOf(shapes, f ? 0.5 / f : 0);
    for (const fp of this._fp) fp.rooms = rooms.some(r => r.points.some(p => this._pip(p, fp.outer)) || this._pip(this._mid(r.points), fp.outer));
    this._fpKey = key;
    return this._fp;
  },
  isOutdoor(rm) { return rm && rm.kind === 'outdoor' && (rm.points || []).length >= 3; },
  // The footprints cut out of an outdoor area ([] for anything else, or with the cut switched off).
  holesOf(rm) {
    if (!this.isOutdoor(rm) || rm.cut === false) return [];
    const all = this.footprints();
    return all.filter(fp => this.touches(fp, rm.points)).map(fp => this._solid(fp, rm.points, all));
  },
  _mid(p) { return { x: p.reduce((s, q) => s + q.x, 0) / p.length, y: p.reduce((s, q) => s + q.y, 0) / p.length }; },
  // Is the footprint wholly inside the outline?
  within(fp, area) { return fp.outer.every(p => this._pip(p, area)) && !this._crosses(area, fp.outer); },
  // A building of outside walls only (Envelope, no rooms yet): seen from an area right round it, its inside is building, not a courtyard.
  // Walls round other buildings are a boundary wall: what is inside them stays open.
  _solid(fp, area, all) {
    if (fp.rooms || !fp.inner.length || !this.within(fp, area)) return fp;
    const inner = fp.inner.filter(I => all.some(o => o !== fp && this._pip(o.outer[0], I)));
    return inner.length === fp.inner.length ? fp : { ...fp, inner };
  },
  // The buildings an outline is drawn right round (a room outline there is meant as the ground outside them).
  buildingsInside(pts) { return pts.length >= 3 ? this.footprints().filter(fp => this.within(fp, pts)) : []; },
  // An outdoor area from an outline, with a word on what was cut out of it. `asRoom`: it was drawn with a room tool.
  addOutdoor(pts, asRoom) {
    const r = { id: AppState.planGenId('pmrm'), name: PlanMarkup.nextCounter('_outdoor', 'Area '), points: pts, color: null, kind: 'outdoor' };
    AppState.planMarkup.rooms.push(r);
    PlanMarkup.selectOnly(r.id);
    PlanMarkup.snapshot(); PlanMarkup.markDirty(); PlanMarkup.refreshProps();
    const n = this.holesOf(r).length;
    if (n) UI.toast(`${r.name}: ${asRoom ? 'drawn round ' + (n === 1 ? 'a building' : n + ' buildings') + ', so it is an outdoor area. ' : ''}${n === 1 ? 'The building is' : n + ' buildings are'} cut out.`, 'success', 6000);
    PlanEngine.requestDraw({ fg: true });
    return r;
  },
  // Would the area have anything cut out (for its Properties checkbox, whether it is on or not)?
  coversRooms(rm) { return this.isOutdoor(rm) && this.footprints().some(fp => this.touches(fp, rm.points)); },
  netAreaPx(rm) {
    const holes = this.holesOf(rm);
    if (!holes.length) return this._area(rm.points);
    const key = this._fpKey + '|' + JSON.stringify(rm.points);
    this._net = this._net || new Map();
    if (!this._net.has(key)) { if (this._net.size > 200) this._net.clear(); this._net.set(key, this._area(rm.points) - holes.reduce((s, fp) => s + this.overlapArea(fp, rm.points), 0)); }
    return this._net.get(key);
  },
  // Where the label of an outdoor area with a cut-out goes: the open spot furthest from every edge (not inside the building).
  labelPoint(rm) {
    const holes = this.holesOf(rm); if (!holes.length) return null;
    const key = this._fpKey + '|L|' + JSON.stringify(rm.points);
    if (this._lbl && this._lbl.key === key) return this._lbl.pt;
    const rings = [rm.points, ...holes.flatMap(fp => [fp.outer, ...fp.inner])], b = this._bbox(rm.points), N = 24;
    const dEdge = (p) => { let d = Infinity; for (const R of rings) for (let i = 0; i < R.length; i++) { const a = R[i], c = R[(i + 1) % R.length], dx = c.x - a.x, dy = c.y - a.y, L2 = dx * dx + dy * dy, t = L2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / L2)) : 0; d = Math.min(d, Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy)); } return d; };
    let best = null, bd = -1;
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const p = { x: b.x0 + (i + 0.5) * (b.x1 - b.x0) / N, y: b.y0 + (j + 0.5) * (b.y1 - b.y0) / N };
      if (!this.inArea(rm, p)) continue;
      const d = dEdge(p); if (d > bd) { bd = d; best = p; }
    }
    this._lbl = { key, pt: best };
    return best;
  },
  areaM2(rm, f) { return f ? this.netAreaPx(rm) * f * f : null; },
  inArea(rm, pt) { return this._pip(pt, rm.points) && !this.holesOf(rm).some(fp => this.inFootprint(fp, pt)); },
  // The cut-outs in metres for an engine: [{ outer: [[x, y]], inner: [[[x, y]]] }], y flipped when `flipY` (Lighting's frame).
  holesM(rm, f, flipY) {
    const m = (p) => [p.x * f, (flipY ? -1 : 1) * p.y * f];
    return this.holesOf(rm).map(fp => ({ outer: fp.outer.map(m), inner: fp.inner.map(I => I.map(m)) }));
  },
};

// ─────────────────────────── the outdoor area's panel ───────────────────────────
Object.assign(PlanSpace, {
  cutHtml(rm, f) {
    const on = rm.cut !== false, drawn = f ? this._area(rm.points) * f * f : null, cut = on && f ? this.holesOf(rm).reduce((s, fp) => s + this.overlapArea(fp, rm.points), 0) * f * f : 0;
    const b = this.footprints().filter(fp => this.touches(fp, rm.points)).length;
    const n = (AppState.planMarkup.rooms || []).filter(r => (!r.kind || r.kind === 'room') && (r.points || []).length >= 3 && this._pip(r.points[0], rm.points)).length;
    return `<div class="plan-field"><label style="display:flex;gap:8px;align-items:flex-start"><input type="checkbox" data-ps="cut"${on ? ' checked' : ''}> <span><b>Cut out the building</b><br><span style="font-size:12px;color:var(--text-muted)">${b} building${b === 1 ? '' : 's'}, ${n} room${n === 1 ? '' : 's'} inside this area. Untick it for a canopy or roof the lit area runs over.</span></span></label>
      ${f && on ? `<div style="display:grid;grid-template-columns:1fr auto;gap:2px 12px;font-size:12px;margin-top:4px"><span>Drawn</span><span>${drawn.toFixed(1)} m²</span><span>Building (outside of walls)</span><span>− ${cut.toFixed(1)} m²</span><b>Outdoor area</b><b>${(drawn - cut).toFixed(1)} m²</b></div>` : ''}</div>`;
  },
  onPanel(e) {
    const t = e.target; if (t.dataset.ps !== 'cut') return;
    const id = [...PlanMarkup.selectedIds][0], rm = (AppState.planMarkup.rooms || []).find(r => r.id === id);
    if (!rm) return;
    if (t.checked) delete rm.cut; else rm.cut = false;
    PlanMarkup.snapshot(); PlanMarkup.markDirty(); PlanMarkup.refreshProps(); PlanEngine.requestDraw({ fg: true });
  },
});

if (typeof module !== 'undefined' && module.exports) module.exports = PlanSpace;
