/* ProtectionPro — Detect walls (the Space section's *Detect walls* tool, in Lighting, WiFi and CCTV).
 *
 * From an architect's DXF (its wall layers, as Detect room reads them): every pair of parallel wall lines 75–400 mm
 * apart is one wall at the middle of the pair, as thick as the gap (hatched walls count by their outlines); a
 * building outline drawn as a single closed line gives the outside walls inside it, and a single line inside such an
 * outline an inside wall on the line; a gap in a wall up to the door width is bridged and becomes a door; wall ends
 * that stop at the face of another wall are carried to its centreline (T-junctions and corners). From an outline
 * drawn in the app: the outside walls inside it. The walls go through PlanWalls.addSegment, rooms already drawn take
 * them, and every other closed face becomes a room.
 *
 * `fromLines` (metres, pure) is node-tested: testing/unit/walldetect.test.js.
 */

const PlanWallDetect = {
  MIN_T: 0.07, MAX_T: 0.42,

  // ─────────────────────────── pure: lines → walls ───────────────────────────
  /**
   * lines: [[x1, y1, x2, y2]] metres. o: { tExt (single-line outline), tInt (single line inside), door (max gap, m) }.
   * → { walls: [{ a: {x,y}, b: {x,y}, t, kind }], doors: [{ x, y, w }], loose: n (single lines not used) }
   */
  fromLines(lines, o) {
    o = Object.assign({ tExt: 0.23, tInt: 0.11, door: 1.2 }, o || {});
    const S = lines.map(l => {
      const a = { x: l[0], y: l[1] }, b = { x: l[2], y: l[3] }, len = Math.hypot(b.x - a.x, b.y - a.y);
      return len < 0.05 ? null : { a, b, len, ux: (b.x - a.x) / len, uy: (b.y - a.y) / len, claimed: [] };
    }).filter(Boolean);
    // a grid of 1 m cells for the pairing search
    const cell = 1, grid = new Map(), gk = (i, j) => i + ',' + j;
    S.forEach((s, k) => {
      const x0 = Math.floor((Math.min(s.a.x, s.b.x) - this.MAX_T) / cell), x1 = Math.floor((Math.max(s.a.x, s.b.x) + this.MAX_T) / cell);
      const y0 = Math.floor((Math.min(s.a.y, s.b.y) - this.MAX_T) / cell), y1 = Math.floor((Math.max(s.a.y, s.b.y) + this.MAX_T) / cell);
      for (let i = x0; i <= x1; i++) for (let j = y0; j <= y1; j++) { const key = gk(i, j); if (!grid.has(key)) grid.set(key, []); grid.get(key).push(k); }
    });
    // 1) candidate pairs: parallel, 75–420 mm apart, overlapping along their length
    const cand = [], seen = new Set();
    for (const list of grid.values()) for (let p = 0; p < list.length; p++) for (let q = p + 1; q < list.length; q++) {
      const i = Math.min(list[p], list[q]), j = Math.max(list[p], list[q]), key = i + '_' + j;
      if (i === j || seen.has(key)) continue; seen.add(key);
      const A = S[i], B = S[j];
      if (Math.abs(A.ux * B.uy - A.uy * B.ux) > 0.035) continue;
      const nx = -A.uy, ny = A.ux;
      const da = (B.a.x - A.a.x) * nx + (B.a.y - A.a.y) * ny, db = (B.b.x - A.a.x) * nx + (B.b.y - A.a.y) * ny;
      if (Math.sign(da) !== Math.sign(db) && Math.abs(da) > 1e-6 && Math.abs(db) > 1e-6) continue;
      const d = (Math.abs(da) + Math.abs(db)) / 2;
      if (d < this.MIN_T || d > this.MAX_T || Math.abs(Math.abs(da) - Math.abs(db)) > 0.03) continue;
      const sa = (B.a.x - A.a.x) * A.ux + (B.a.y - A.a.y) * A.uy, sb = (B.b.x - A.a.x) * A.ux + (B.b.y - A.a.y) * A.uy;
      const lo = Math.max(0, Math.min(sa, sb)), hi = Math.min(A.len, Math.max(sa, sb));
      if (hi - lo < 0.1) continue;
      cand.push({ i, j, d, side: Math.sign(da || db), lo, hi });
    }
    cand.sort((x, y) => x.d - y.d);
    // 2) the nearest partner first: each stretch of a line is one face of one wall
    const free = (claimed, lo, hi) => {                 // [lo, hi] less the claimed intervals
      let out = [[lo, hi]];
      for (const [c0, c1] of claimed) out = out.flatMap(([u, v]) => (c1 <= u || c0 >= v) ? [[u, v]] : [[u, c0], [c1, v]].filter(([p, q]) => q - p > 1e-6));
      return out;
    };
    const centre = [];
    for (const c of cand) {
      const A = S[c.i], B = S[c.j];
      const tOf = (s) => (A.a.x + A.ux * s - B.a.x) * B.ux + (A.a.y + A.uy * s - B.a.y) * B.uy;   // A's param → B's
      const dirB = tOf(1) - tOf(0) > 0 ? 1 : -1;
      const fa = free(A.claimed, c.lo, c.hi);
      for (const [u, v] of fa) {
        // the same stretch must be free on B as well
        const t0 = tOf(u), t1 = tOf(v);
        for (const [p, q] of free(B.claimed, Math.min(t0, t1), Math.max(t0, t1))) {
          const su = dirB > 0 ? u + (p - Math.min(t0, t1)) : u + (Math.max(t0, t1) - q), sv = su + (q - p);
          if (sv - su < 0.1) continue;
          A.claimed.push([su, sv]);
          const ta = tOf(su), tb = tOf(sv); B.claimed.push([Math.min(ta, tb), Math.max(ta, tb)]);
          const off = c.side * c.d / 2, nx = -A.uy, ny = A.ux;
          centre.push({ a: { x: A.a.x + A.ux * su + nx * off, y: A.a.y + A.uy * su + ny * off }, b: { x: A.a.x + A.ux * sv + nx * off, y: A.a.y + A.uy * sv + ny * off },
            t: Math.round(c.d * 200) / 200, kind: 'internal' });
        }
      }
    }
    // 3) lines left over: closed loops of them are building outlines (outside walls inside them); single lines inside an outline are inside walls
    const loose = [];
    for (const s of S) for (const [u, v] of free(s.claimed, 0, s.len)) if (v - u >= 0.3) loose.push([s.a.x + s.ux * u, s.a.y + s.uy * u, s.a.x + s.ux * v, s.a.y + s.uy * v]);
    const loops = loose.length && typeof PlanSpace !== 'undefined' ? PlanSpace.loopsOf(loose, 0.05) : [];
    const used = new Set();
    const outlines = [];
    for (const L of loops) {
      if (PlanSpace._area(L) < 4) continue;
      const w = this.outlineWalls(L, o.tExt);
      if (!w.length) continue;
      centre.push(...w); outlines.push(L);
    }
    const onLoop = (l) => outlines.some(L => L.some((p, k) => { const q = L[(k + 1) % L.length], h = this._dist({ x: (l[0] + l[2]) / 2, y: (l[1] + l[3]) / 2 }, p, q); return h < 0.06; }));
    loose.forEach((l, k) => {
      if (onLoop(l)) { used.add(k); return; }
      const m = { x: (l[0] + l[2]) / 2, y: (l[1] + l[3]) / 2 };
      if (outlines.some(L => PlanSpace._pip(m, L))) { used.add(k); centre.push({ a: { x: l[0], y: l[1] }, b: { x: l[2], y: l[3] }, t: o.tInt, kind: 'internal' }); }
    });
    // outside walls: a wall with open floor on one side (no other wall line within reach) is external
    // 4) door gaps: two pieces of one wall in line, a door's width apart → one wall with a door
    const doors = [];
    let merged = true;
    while (merged) {
      merged = false;
      outer: for (let i = 0; i < centre.length; i++) for (let j = i + 1; j < centre.length; j++) {
        const A = centre[i], B = centre[j];
        if (Math.abs(A.t - B.t) > 0.03) continue;
        const L = Math.hypot(A.b.x - A.a.x, A.b.y - A.a.y), ux = (A.b.x - A.a.x) / L, uy = (A.b.y - A.a.y) / L;
        const lb = Math.hypot(B.b.x - B.a.x, B.b.y - B.a.y);
        if (Math.abs(ux * (B.b.y - B.a.y) - uy * (B.b.x - B.a.x)) / lb > 0.03) continue;
        if (Math.abs(-uy * (B.a.x - A.a.x) + ux * (B.a.y - A.a.y)) > 0.03) continue;
        const sb0 = (B.a.x - A.a.x) * ux + (B.a.y - A.a.y) * uy, sb1 = (B.b.x - A.a.x) * ux + (B.b.y - A.a.y) * uy;
        const blo = Math.min(sb0, sb1), bhi = Math.max(sb0, sb1);
        const gap = blo > L ? blo - L : -bhi;            // B after A, or before it
        if (gap < 0.4 || gap > o.door) continue;
        const g0 = blo > L ? L : bhi, g1 = g0 + gap;
        doors.push({ x: A.a.x + ux * (g0 + g1) / 2, y: A.a.y + uy * (g0 + g1) / 2, w: Math.round(gap * 20) / 20 });
        const s0 = Math.min(0, blo), s1 = Math.max(L, bhi);
        centre[i] = { a: { x: A.a.x + ux * s0, y: A.a.y + uy * s0 }, b: { x: A.a.x + ux * s1, y: A.a.y + uy * s1 }, t: A.t, kind: A.kind === 'external' || B.kind === 'external' ? 'external' : A.kind };
        centre.splice(j, 1); merged = true; break outer;
      }
    }
    // 5) ends that stop at the face of another wall go on to its centreline (T and L junctions)
    const moves = [];
    centre.forEach((A, ia) => {
      for (const end of ['a', 'b']) {
        const E = A[end], F = end === 'a' ? A.b : A.a, L = Math.hypot(E.x - F.x, E.y - F.y), ux = (E.x - F.x) / L, uy = (E.y - F.y) / L;
        let best = null;
        centre.forEach((B, ib) => {
          if (ib === ia) return;
          const vx = B.b.x - B.a.x, vy = B.b.y - B.a.y, lb = Math.hypot(vx, vy), den = ux * vy - uy * vx;
          if (Math.abs(den) / lb < 0.2) return;           // nearly parallel
          const s = ((B.a.x - E.x) * vy - (B.a.y - E.y) * vx) / den, r = ((B.a.x - E.x) * uy - (B.a.y - E.y) * ux) / den;
          const reach = B.t / 2 + 0.06, slack = (A.t / 2 + 0.06) / lb;
          if (s < -reach || s > reach || r < -slack || r > 1 + slack) return;   // carried on to it, or back to it from an overshoot
          if (!best || Math.abs(s) < Math.abs(best.s)) best = { s, x: E.x + ux * s, y: E.y + uy * s };
        });
        if (best) moves.push([A, end, best]);
      }
    });
    for (const [A, end, p] of moves) A[end] = { x: p.x, y: p.y };
    // a wall is external when it carries the building's outside: one side of it has no wall within 20 m in a straight line
    for (const w of centre) {
      if (w.kind === 'external') continue;
      const mx = (w.a.x + w.b.x) / 2, my = (w.a.y + w.b.y) / 2, L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y), nx = -(w.b.y - w.a.y) / L, ny = (w.b.x - w.a.x) / L;
      const hits = (sg) => centre.some(o2 => o2 !== w && this._ray(mx + nx * sg * w.t, my + ny * sg * w.t, nx * sg, ny * sg, o2, 20));
      if (!hits(1) || !hits(-1)) w.kind = 'external';
    }
    return { walls: centre.filter(w => Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) > 0.05), doors, loose: loose.length - used.size };
  },

  // The outside walls of an outline that is the outside face: inset by half the thickness.
  outlineWalls(loop, t) {
    if (typeof PlanWalls === 'undefined') return [];
    const r = PlanWalls.offsetPoly(loop, loop.map(() => t / 2));
    if (!r) return [];
    return r.pts.map((p, k) => ({ a: { x: p.x, y: p.y }, b: { ...r.pts[(k + 1) % r.pts.length] }, t, kind: 'external' }));
  },
  _dist(p, a, b) {
    const dx = b.x - a.x, dy = b.y - a.y, L2 = dx * dx + dy * dy, t = L2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / L2)) : 0;
    return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
  },
  _ray(x, y, dx, dy, w, maxD) {
    const vx = w.b.x - w.a.x, vy = w.b.y - w.a.y, den = dx * vy - dy * vx;
    if (Math.abs(den) < 1e-12) return false;
    const s = ((w.a.x - x) * vy - (w.a.y - y) * vx) / den, r = ((w.a.x - x) * dy - (w.a.y - y) * dx) / den;
    return s > 0 && s <= maxD && r >= -0.01 && r <= 1.01;
  },
};

// ─────────────────────────── the tool ───────────────────────────
Object.assign(PlanWallDetect, {
  staged: null,          // { walls: [{a, b, t, kind}] (m), doors: [{x, y, w}] (m), loose, from: 'dxf' | 'outline', roomId? }
  picking: false,        // the next click picks a drawn outline

  _set() { const s = PlanWalls.settings(); const x = parseFloat(s.doorMax); s.doorMax = Number.isFinite(x) ? Math.max(0.5, Math.min(3, x)) : 1.2; return s; },
  _rd() { return PlanRoomDetect.opts('room'); },

  // Every wall line of the visible DXF drawings (Detect room's wall layers), in metres; inside the work area when one is set.
  _lines(f) {
    const out = [], o = this._rd();
    const dxfs = typeof PlanDxfImport !== 'undefined' ? PlanDxfImport.list().filter(d => !d.hidden && PlanDxfImport.dataOf(d)) : [];
    for (const d of dxfs) {
      const data = PlanDxfImport.dataOf(d), lt = PlanRoomDetect._wallLayerTest(d, data, o.layers);
      for (const g of PlanRoomDetect.segmentsFromDxf(data, lt.test, { hatches: o.hatch && lt.matched, desc: d })) {
        const a = PlanDxfImport.worldOf(d, g[0], g[1]), b = PlanDxfImport.worldOf(d, g[2], g[3]);
        if (typeof PlanWorkArea !== 'undefined' && PlanWorkArea.active() && !PlanWorkArea.inWorld((a.x + b.x) / 2, (a.y + b.y) / 2)) continue;
        out.push([a.x * f, a.y * f, b.x * f, b.y * f]);
      }
    }
    return { lines: out, dxfs: dxfs.length };
  },
  detectDrawing() {
    const f = PlanEngine.factor();
    if (!f) { UI.toast('Calibrate the plan first: walls are found by their real thickness.', 'warn', 5000); return; }
    const { lines, dxfs } = this._lines(f);
    if (!dxfs) { UI.toast('Detect walls reads a DXF drawing. Import the architect’s DXF, or use Detect room on a PDF or plan image (it makes the walls too).', 'warn', 7000); return; }
    if (!lines.length) { UI.toast(`No lines on the wall layers (${this._rd().layers}). Set the wall layers below.`, 'warn', 6000); return; }
    const s = this._set(), r = this.fromLines(lines, { tExt: s.tExt, tInt: s.tInt, door: s.doorMax });
    this.staged = Object.assign(r, { from: 'dxf' });
    if (!r.walls.length) UI.toast('No walls found: no pairs of parallel wall lines 75–400 mm apart and no closed building outline on the wall layers.', 'warn', 7000);
    this._changed();
  },
  fromOutline(rm) {
    const f = PlanEngine.factor(); if (!f || !rm) return;
    const s = this._set(), loop = rm.points.map(p => ({ x: p.x * f, y: p.y * f }));
    const walls = this.outlineWalls(loop, s.tExt);
    if (!walls.length) { UI.toast('That outline is too small for its outside walls.', 'warn', 4000); return; }
    this.staged = { walls, doors: [], loose: 0, from: 'outline', roomId: (rm.kind || 'room') === 'room' ? rm.id : null };
    this.picking = false;
    this._changed();
  },
  clear() { this.staged = null; this.picking = false; this._changed(); },
  _changed() { PlanMarkup.refreshProps(); PlanEngine.requestDraw({ fg: true }); },

  create() {
    const st = this.staged, f = PlanEngine.factor(); if (!st || !st.walls.length || !f) return;
    const made = [], tol = 0.03 / f;
    for (const w of st.walls) made.push(...PlanWalls.addSegment({ x: w.a.x / f, y: w.a.y / f }, { x: w.b.x / f, y: w.b.y / f }, { t: w.t, kind: w.kind, fin: 0 }, tol));
    let doors = 0;
    for (const d of st.doors) {
      const h = PlanWalls.wallAt({ x: d.x / f, y: d.y / f }, 0.05 / f); if (!h) continue;
      if (PlanWalls.addOpening(h.wall, 'door', h.t * PlanWalls._geo(h.wall).len * f, d.w)) doors++;
    }
    // rooms already drawn take the walls round them (their names, lights and settings stay); the other faces become rooms
    const pm = AppState.planMarkup, faces = PlanWalls.faces(pm.wallNodes, pm.walls), before = pm.rooms.length;
    for (const rm of pm.rooms) {
      if (rm.wall || (rm.kind || 'room') !== 'room' || (rm.points || []).length < 3) continue;
      const ip = PlanWalls._interior(rm.points);
      if (rm.id === st.roomId || faces.some(fc => PlanWalls._pip(ip, fc.pts))) rm.wall = true;
    }
    const r = PlanWalls.rebuild({ newWalls: new Set(made), quiet: true });
    const linked = pm.rooms.filter(x => x.wall).length - (r.made || []).length;
    this.staged = null;
    PlanMarkup.snapshot(); PlanMarkup.markDirty(); PlanMarkup.refreshProps(); PlanEngine.requestDraw({ fg: true });
    UI.toast(`${made.length} wall${made.length === 1 ? '' : 's'}${doors ? `, ${doors} door${doors === 1 ? '' : 's'}` : ''}. ${(r.made || []).length} new room${(r.made || []).length === 1 ? '' : 's'}${linked > 0 ? `, ${linked} drawn room${linked === 1 ? '' : 's'} now on walls` : ''}.`, 'success', 6000);
    void before;
  },

  renderOptions(el) {
    const s = this._set(), o = this._rd(), st = this.staged, f = PlanEngine.factor();
    const ext = st ? st.walls.filter(w => w.kind === 'external').length : 0;
    el.innerHTML = `<div class="plan-props-title">Detect walls</div>
      ${f ? '' : '<p style="color:#b45309;font-size:13px">Calibrate the plan first: walls are found by their real thickness.</p>'}
      <div class="plan-props-sec">From the architect’s drawing</div>
      <p style="font-size:12px;color:var(--text-muted);margin:4px 0">Two parallel wall lines 75–400 mm apart are one wall, as thick as the gap (hatched walls count by their outlines). A building outline drawn as one closed line gives the outside walls inside it, and a single line inside it an inside wall. A gap in a wall up to the door width becomes a door.</p>
      <button type="button" class="plan-btn" data-wd="detect" style="font-weight:600"${f ? '' : ' disabled'}>Detect walls on the drawing</button>
      <div class="plan-props-sec">From an outline on the plan</div>
      <p style="font-size:12px;color:var(--text-muted);margin:4px 0">Click a room or outline you have drawn: it is the outside face, and the outside walls go inside it.</p>
      <button type="button" class="plan-btn" data-wd="pick"${f ? '' : ' disabled'} aria-pressed="${this.picking}" style="${this.picking ? 'outline:2px solid var(--accent,#2563eb)' : ''}">${this.picking ? 'Click an outline…' : 'Pick an outline'}</button>
      ${st ? `<div class="plan-props-sec">Found</div>
        <div style="font-size:13px">${st.walls.length} wall${st.walls.length === 1 ? '' : 's'} (${ext} outside, ${st.walls.length - ext} inside)${st.doors.length ? ` · ${st.doors.length} door${st.doors.length === 1 ? '' : 's'}` : ''}${st.loose ? ` · ${st.loose} line${st.loose === 1 ? '' : 's'} not used` : ''}</div>
        <div style="display:flex;gap:6px;margin-top:6px"><button type="button" class="plan-btn" data-wd="create" style="font-weight:600"${st.walls.length ? '' : ' disabled'}>Create ${st.walls.length} walls</button><button type="button" class="plan-btn" data-wd="clear">Clear</button></div>
        <p style="font-size:12px;color:var(--text-muted);margin:4px 0 0">Shown in amber on the plan. Rooms already drawn take the walls round them; every other closed space becomes a room. Enter creates, Esc clears.</p>` : ''}
      <div class="plan-props-sec">Settings</div>
      <label class="plan-field">Outline drawn as one line: outside wall (mm)<input type="number" min="50" max="1000" step="5" data-wd="text" value="${Math.round(s.tExt * 1000)}" style="width:100%"></label>
      <label class="plan-field">Single line inside: inside wall (mm)<input type="number" min="50" max="1000" step="5" data-wd="tint" value="${Math.round(s.tInt * 1000)}" style="width:100%"></label>
      <label class="plan-field">Doors up to (m)<input type="number" min="0.5" max="3" step="0.1" data-wd="door" value="${s.doorMax}" style="width:100%"></label>
      <label class="plan-field">Wall layers (DXF, regex — shared with Detect room)<input type="text" data-wd="layers" value="${escHtml(o.layers)}" style="width:100%"></label>`;
  },
  onPanel(e) {
    const t = e.target.closest('[data-wd]'); if (!t) return false;
    const k = t.dataset.wd, s = this._set();
    if (e.type === 'click') {
      if (k === 'detect') this.detectDrawing();
      else if (k === 'pick') { this.picking = !this.picking; this._changed(); }
      else if (k === 'create') this.create();
      else if (k === 'clear') this.clear();
      return true;
    }
    if (e.type !== 'change') return true;
    const mm = (v, lo, hi) => { const x = parseFloat(v); return Number.isFinite(x) ? Math.max(lo, Math.min(hi, x)) / 1000 : null; };
    if (k === 'text') { const v = mm(t.value, 50, 1000); if (v) s.tExt = v; }
    else if (k === 'tint') { const v = mm(t.value, 50, 1000); if (v) s.tInt = v; }
    else if (k === 'door') { const v = parseFloat(t.value); if (Number.isFinite(v)) s.doorMax = Math.max(0.5, Math.min(3, v)); }
    else if (k === 'layers') { this._rd().layers = t.value || PlanRoomDetect.DEFAULT_LAYERS; }
    PlanMarkup.markDirty();
    return true;
  },

  drawStaged(ctx, zoom) {
    const st = this.staged, f = PlanEngine.factor(); if (!st || !f) return;
    ctx.save();
    ctx.fillStyle = 'rgba(245,158,11,0.55)'; ctx.strokeStyle = '#b45309'; ctx.lineWidth = 1 / zoom;
    for (const w of st.walls) {
      const ax = w.a.x / f, ay = w.a.y / f, bx = w.b.x / f, by = w.b.y / f, L = Math.hypot(bx - ax, by - ay); if (L < 1e-9) continue;
      const h = w.t / 2 / f, px = -(by - ay) / L * h, py = (bx - ax) / L * h;
      ctx.beginPath(); ctx.moveTo(ax + px, ay + py); ctx.lineTo(bx + px, by + py); ctx.lineTo(bx - px, by - py); ctx.lineTo(ax - px, ay - py); ctx.closePath(); ctx.fill(); ctx.stroke();
    }
    ctx.fillStyle = '#ffffff'; ctx.strokeStyle = '#b45309';
    for (const d of st.doors) { ctx.beginPath(); ctx.arc(d.x / f, d.y / f, 5 / zoom, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); }
    ctx.restore();
  },
});

if (typeof PlanTools !== 'undefined') PlanTools.register({
  id: 'walldetect', cursor: 'default',
  onActivate() { PlanWallDetect.picking = false; if (typeof PlanMarkup !== 'undefined') PlanMarkup.refreshProps(); },
  onDeactivate() { PlanWallDetect.staged = null; PlanWallDetect.picking = false; setTimeout(() => PlanMarkup.refreshProps(), 0); },
  cancel() { PlanWallDetect.clear(); },
  onMove() { if (PlanWallDetect.picking) PlanEngine.fg.style.cursor = PlanEngine.findRoomAt(arguments[0]) ? 'pointer' : 'crosshair'; },
  onDown(pt) {
    if (!PlanWallDetect.picking) return;
    const rm = PlanEngine.findRoomAt(pt);
    if (!rm || (rm.points || []).length < 3 || ['perimeter', 'escape', 'obtrusive'].includes(rm.kind)) { UI.toast('Click inside a room or outline you have drawn.', 'info', 3000); return; }
    PlanWallDetect.fromOutline(rm);
  },
  onKey(e) {
    if (e.key === 'Enter' && PlanWallDetect.staged) { PlanWallDetect.create(); return true; }
    if (e.key === 'Escape' && (PlanWallDetect.staged || PlanWallDetect.picking)) { PlanWallDetect.clear(); return true; }
    return false;
  },
  drawOverlay(ctx, zoom) { PlanWallDetect.drawStaged(ctx, zoom); },
});

if (typeof module !== 'undefined' && module.exports) module.exports = PlanWallDetect;
