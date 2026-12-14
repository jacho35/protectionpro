/* ProtectionPro — PlanSubstation: the site plan's Substation, a footprint drawn to scale.
 *
 * Every other plant symbol (minisub, kiosk, RMU) is a glyph of fixed size. A substation is
 * `props.lengthM` × `props.widthM` metres (length along its own x axis, turned by el.rotation),
 * centred on (el.x, el.y), with an optional yard fence `props.fenceM` out from it. Its Type
 * (`props.kind`, one of TYPES) sets what is drawn inside the footprint and the preset size.
 *
 * One geometry, `shapes(props)` (metres, local frame, origin at the centre, y down), feeds:
 *   - the plan (`draw`: walls, rooms, bays, doors, fence, dimensions; lines a constant screen width),
 *   - the DXF block (`prims` → PlanSymbols.prims('substation') → plan_dxf._build_block at true size),
 *   - hit testing (`hit`), the resize handles (`handleAt` / `dragHandle`) and the cable ends
 *     (`edgePoint`: a cable that ends on a substation stops at its outline, not at its centre).
 * Placing (the place tool hands a substation to `placeDown` / `placeMove` / `placeUp`): a click drops
 * the last-used type at its preset size, a drag from corner to corner draws the size (0.5 m steps).
 * Node test: testing/unit/plansubstation.test.js
 */
const PlanSubstation = {
  TYPE: 'substation',
  STEP: 0.5,      // drawn and dragged sizes snap to this (m)
  MIN: 1,         // smallest side (m)
  WALL: 0.23,     // wall thickness (m)
  // kind → label, preset size (m), yard clearance (m), what is drawn inside
  TYPES: {
    building:  { label: 'Building (indoor)', L: 14, W: 9, fence: 2 },
    yard:      { label: 'Outdoor yard', L: 20, W: 15, fence: 0 },
    switching: { label: 'Switching station', L: 10, W: 5, fence: 1 },
    consumer:  { label: 'Consumer substation', L: 8, W: 6, fence: 1 },
    bulk:      { label: 'Bulk intake (HV/MV)', L: 40, W: 30, fence: 0 },
    custom:    { label: 'Custom outline', L: 10, W: 6, fence: 0 },
  },
  kindOptions() { return Object.keys(this.TYPES).map(k => ({ value: k, label: this.TYPES[k].label })); },

  is(el) { return !!el && el.type === this.TYPE; },
  // metres per world unit; an uncalibrated plan draws 1 m = 20 units (the plan's own fallback for symbol sizes)
  fac() { const f = typeof PlanEngine !== 'undefined' && PlanEngine.factor ? PlanEngine.factor() : null; return f > 0 ? f : 0.05; },
  snapM(v) { return Math.max(this.MIN, Math.round(v / this.STEP) * this.STEP); },

  // The new substation's props: the type last used on this plan, at its preset size.
  lastKind() {
    const s = typeof AppState !== 'undefined' && AppState.planMarkup && AppState.planMarkup.settings;
    const k = s && s.substationKind;
    return this.TYPES[k] ? k : 'building';
  },
  newProps(kind, L, W) {
    const t = this.TYPES[kind] || this.TYPES.building;
    return { kind: this.TYPES[kind] ? kind : 'building', lengthM: L || t.L, widthM: W || t.W, fenceM: t.fence,
      rooms: true, fence: true, dims: true, dimsOn: 'site', voltage: kind === 'bulk' ? '132/11 kV' : '11/0.4 kV', transformers: '', ...(L ? { sized: true } : {}) };
  },
  // { L, W, f }: the footprint and the fence clearance that shows (0 when off)
  geom(props) {
    const p = props || {}, t = this.TYPES[p.kind] || this.TYPES.building;
    const L = +p.lengthM > 0 ? +p.lengthM : t.L, W = +p.widthM > 0 ? +p.widthM : t.W;
    const f = p.fence === false ? 0 : Math.max(0, +p.fenceM || 0);
    return { L, W, f };
  },
  // half the larger side of the whole thing (fence included), in metres / world units
  halfM(props) { const g = this.geom(props); return Math.max(g.L, g.W) / 2 + g.f; },
  halfWorld(props) { return this.halfM(props) / this.fac(); },
  sizeWorld(props) { return 2 * this.halfWorld(props); },
  // Half the width / height of the axis-aligned box round it (fence included), in world units: where its name and rotate handle go.
  bounds(el) {
    const g = this.geom(el.props), a = (el.rotation || 0) * Math.PI / 180, lo = g.L / 2 + g.f, wo = g.W / 2 + g.f, f = this.fac();
    return { hx: (lo * Math.abs(Math.cos(a)) + wo * Math.abs(Math.sin(a))) / f, hy: (lo * Math.abs(Math.sin(a)) + wo * Math.abs(Math.cos(a))) / f };
  },
  areaNote(el) {
    const g = this.geom(el.props), a = g.L * g.W, sL = g.L + 2 * g.f, sW = g.W + 2 * g.f;
    if (!(g.f > 0)) return ` — ${g.L.toFixed(1)} × ${g.W.toFixed(1)} m, ${a.toFixed(0)} m²`;
    return ` — site ${sL.toFixed(1)} × ${sW.toFixed(1)} m, ${(sL * sW).toFixed(0)} m²; building ${g.L.toFixed(1)} × ${g.W.toFixed(1)} m, ${a.toFixed(0)} m²`;
  },

  // ─── Geometry: the shapes inside the footprint, in metres (local frame, centre origin, y down) ───
  // k: 'r' rect {x,y,w,h, wall|fill|dash}, 'l' line, 'a' arc {cx,cy,r,a0,a1}, 't' text {x,y,str,size}. role: 'outline' | 'fence' | 'room' | 'detail'
  shapes(props) {
    const p = props || {}, kind = this.TYPES[p.kind] ? p.kind : 'building', { L, W, f } = this.geom(p);
    const out = [], x0 = -L / 2, y0 = -W / 2, t = this.WALL, rooms = p.rooms !== false;
    const rect = (x, y, w, h, o) => out.push({ k: 'r', x, y, w, h, ...o });
    const line = (x1, y1, x2, y2, o) => out.push({ k: 'l', x1, y1, x2, y2, ...o });
    const text = (x, y, str, w, h) => { const size = Math.max(0.25, Math.min(1.2, w * 0.7 / Math.max(3, str.length), h * 0.18)); out.push({ k: 't', x, y, str, size }); };
    const hatch = (x, y, w, h) => { const s = Math.max(0.5, Math.min(w, h) / 6); for (let c = -h + s / 2; c < w; c += s) {
      const ax = Math.max(0, c), ay = Math.max(0, -c), bx = Math.min(w, h + c), by = Math.min(h, w - c);
      if (bx - ax > 1e-6) line(x + ax, y + ay, x + bx, y + by, { role: 'detail', faint: true }); } };
    const door = (x, y, w, up) => { const r = Math.min(0.9, w * 0.4); out.push({ k: 'a', cx: x, cy: y, r, a0: up ? -Math.PI / 2 : 0, a1: up ? 0 : Math.PI / 2, role: 'detail' });
      line(x, y, x, y + (up ? -r : r), { role: 'detail' }); };
    if (f > 0) rect(x0 - f, y0 - f, L + 2 * f, W + 2 * f, { role: 'fence', dash: true });
    // a walled building split into bays along its length: [label, share of the length, hatched?]
    const bays = (bx, by, bw, bh, list) => {
      rect(bx, by, bw, bh, { role: 'outline', wall: true });
      if (!rooms) return;
      const tot = list.reduce((s, b) => s + b[1], 0); let x = bx;
      list.forEach((b, i) => {
        const w = bw * b[1] / tot;
        if (b[2]) hatch(x + t, by + t, w - 2 * t, bh - 2 * t);
        if (i) line(x, by, x, by + bh, { role: 'room' });
        text(x + w / 2, by + bh / 2, b[0], w, bh);
        if (!b[2] && w > 2) door(x + Math.min(0.5, w * 0.15), by + bh, w, true);
        x += w;
      });
    };
    if (kind === 'building') bays(x0, y0, L, W, [['MV', 4, 0], ['TX1', 3.5, 1], ['TX2', 3.5, 1], ['LV', 3, 0]]);
    else if (kind === 'consumer') bays(x0, y0, L, W, [['MV', 2.6, 0], ['TX', 2.8, 1], ['LV', 2.6, 0]]);
    else if (kind === 'switching') {
      bays(x0, y0, L, W, []);
      if (rooms) {
        const pd = Math.min(0.9, W * 0.25), n = Math.max(1, Math.min(16, Math.floor((L - 1) / 0.9))), pw = (L - 1) / n;
        for (let i = 0; i < n; i++) rect(x0 + 0.5 + i * pw, y0 + t + 0.1, pw - 0.1, pd, { role: 'detail' });
        text(0, y0 + W * 0.62, 'MV switchroom', L * 0.8, W * 0.5);
        door(x0 + 0.6, y0 + W, L, true); door(x0 + L - 1.6, y0 + W, L, true);
      }
    } else if (kind === 'yard') {
      rect(x0, y0, L, W, { role: 'outline', dash: true });
      if (rooms) {
        const g = Math.min(4, L * 0.25);   // the gate: a gap in the bottom fence line, drawn as a double leaf
        line(-g / 2, y0 + W, 0, y0 + W - g / 2, { role: 'detail' }); line(g / 2, y0 + W, 0, y0 + W - g / 2, { role: 'detail' });
        const s = Math.min(3, W * 0.3, L * 0.2);
        for (const [cx, lab] of [[-L * 0.22, 'TX1'], [L * 0.12, 'TX2']]) {
          rect(cx - s / 2, y0 + W * 0.2, s, s, { role: 'room' }); hatch(cx - s / 2, y0 + W * 0.2, s, s); text(cx, y0 + W * 0.2 + s + 0.9, lab, s * 1.5, 4);
        }
        const kw = Math.min(1.5, L * 0.08), kh = kw * 0.66;
        for (let i = 0; i < 2; i++) rect(x0 + L * 0.8, y0 + W * 0.2 + i * kh * 1.6, kw, kh, { role: 'room' });
        text(x0 + L * 0.8 + kw / 2, y0 + W * 0.2 + 2 * kh * 1.6 + 0.6, 'kiosks', kw * 3, 3);
      }
    } else if (kind === 'bulk') {
      rect(x0, y0, L, W, { role: 'outline', dash: true });
      if (rooms) {
        const by = y0 + W * 0.12, bayL = W * 0.25;   // HV busbar across the yard, an incoming bay at each quarter
        line(x0 + L * 0.08, by, x0 + L * 0.92, by, { role: 'room' });
        for (const q of [0.15, 0.38, 0.62, 0.85]) line(x0 + L * q, by, x0 + L * q, by + bayL, { role: 'room' });
        text(0, by - Math.min(1.5, W * 0.05), 'HV busbar · incoming bays', L * 0.6, W * 0.1);
        const tw = L * 0.16, th = W * 0.18, ty = by + bayL + W * 0.03;
        for (const [cx, lab] of [[-L * 0.12, 'T1'], [L * 0.12, 'T2']]) { rect(cx - tw / 2, ty, tw, th, { role: 'room' }); hatch(cx - tw / 2, ty, tw, th); text(cx, ty + th + 1.2, lab, tw, 6); }
        const hw = L * 0.6, hh = Math.min(6, W * 0.2);
        rect(-hw / 2, y0 + W - hh - W * 0.05, hw, hh, { role: 'room', wall: true });
        text(0, y0 + W - hh / 2 - W * 0.05, 'MV switch house', hw * 0.8, hh);
      }
    } else rect(x0, y0, L, W, { role: 'outline', wall: true });   // custom: the outline only
    return out;
  },

  // ─── Frames ───
  toLocal(el, pt) {     // world point → metres in the substation's frame
    const a = -(el.rotation || 0) * Math.PI / 180, f = this.fac(), dx = (pt.x - el.x) * f, dy = (pt.y - el.y) * f;
    return { x: dx * Math.cos(a) - dy * Math.sin(a), y: dx * Math.sin(a) + dy * Math.cos(a) };
  },
  toWorld(el, q) {      // metres in the frame → world point
    const a = (el.rotation || 0) * Math.PI / 180, f = this.fac();
    return { x: el.x + (q.x * Math.cos(a) - q.y * Math.sin(a)) / f, y: el.y + (q.x * Math.sin(a) + q.y * Math.cos(a)) / f };
  },
  // Inside the footprint, or its yard (fence), with `tolM` to spare.
  hit(el, pt, tolM) {
    const g = this.geom(el.props), q = this.toLocal(el, pt), m = (tolM || 0) + g.f;
    return Math.abs(q.x) <= g.L / 2 + m && Math.abs(q.y) <= g.W / 2 + m;
  },
  // Near the outline (or the fence line): a press there is on the substation itself, not on what lies inside it.
  onEdge(el, pt, tolM) {
    const g = this.geom(el.props), q = this.toLocal(el, pt), ax = Math.abs(q.x), ay = Math.abs(q.y);
    const near = (hx, hy) => (Math.abs(ax - hx) <= tolM && ay <= hy + tolM) || (Math.abs(ay - hy) <= tolM && ax <= hx + tolM);
    return near(g.L / 2, g.W / 2) || (g.f > 0 && near(g.L / 2 + g.f, g.W / 2 + g.f));
  },
  // Where a cable from `toward` meets the footprint: on the outline along the line to the centre.
  // `toward` inside the footprint (or on the centre): the centre.
  edgePoint(el, toward) {
    const g = this.geom(el.props), q = this.toLocal(el, toward);
    const sx = Math.abs(q.x) > 1e-9 ? (g.L / 2) / Math.abs(q.x) : Infinity, sy = Math.abs(q.y) > 1e-9 ? (g.W / 2) / Math.abs(q.y) : Infinity;
    const s = Math.min(sx, sy);
    if (!(s < 1)) return { x: el.x, y: el.y };
    return this.toWorld(el, { x: q.x * s, y: q.y * s });
  },
  // Where a click on it puts a cable end or a part being placed: the point itself (a centre snap would pull everything inside the yard to its middle).
  anchor(el, pt) { return this.is(el) ? { x: pt.x, y: pt.y } : { x: el.x, y: el.y }; },
  // The ends of a route that end on substations stop at their outlines.
  clipRoute(r, byId) {
    const pts = r.points; if (!pts || pts.length < 2) return;
    const a = r.fromId && byId(r.fromId), b = r.toId && byId(r.toId);
    if (this.is(a)) { pts[0].x = a.x; pts[0].y = a.y; }
    if (this.is(b)) { const e = pts[pts.length - 1]; e.x = b.x; e.y = b.y; }
    if (this.is(a)) Object.assign(pts[0], this.edgePoint(a, pts[1]));
    if (this.is(b)) Object.assign(pts[pts.length - 1], this.edgePoint(b, pts[pts.length - 2]));
  },

  // ─── Drawing (the context is already at the element and turned) ───
  // o = { color, bg (stage), label (text colour), zoom, selected }
  draw(ctx, el, o) {
    const color = o.color, zoom = o.zoom, bg = o.bg || '#ffffff', label = o.label || '#0f172a';
    const fac = this.fac(), k = 1 / fac, g = this.geom(el.props), p = el.props || {};
    ctx.save();
    ctx.scale(k, k);   // metres from here on; one screen px = fac / zoom m
    const spx = fac / zoom;
    for (const s of this.shapes(p)) {
      ctx.setLineDash(s.dash ? [8 * spx, 5 * spx] : []);
      ctx.strokeStyle = color; ctx.lineWidth = (s.role === 'outline' ? 1.6 : s.role === 'fence' ? 1.3 : s.faint ? 0.8 : 1.2) * spx;
      ctx.globalAlpha = s.faint ? 0.45 : 1;
      if (s.k === 'r') {
        if (s.role === 'fence') { ctx.fillStyle = color + '12'; ctx.fillRect(s.x, s.y, s.w, s.h); }
        if (s.role === 'outline' && !s.wall) { ctx.fillStyle = color + '12'; ctx.fillRect(s.x, s.y, s.w, s.h); }
        if (s.wall) {   // the wall band at its true thickness (at least 2 px), its inside face on the room
          const tw = Math.max(this.WALL, 2 * spx);
          ctx.fillStyle = bg; ctx.fillRect(s.x, s.y, s.w, s.h);
          ctx.lineWidth = tw; ctx.strokeRect(s.x + tw / 2, s.y + tw / 2, s.w - tw, s.h - tw);
        } else ctx.strokeRect(s.x, s.y, s.w, s.h);
      } else if (s.k === 'l') { ctx.beginPath(); ctx.moveTo(s.x1, s.y1); ctx.lineTo(s.x2, s.y2); ctx.stroke(); }
      else if (s.k === 'a') { ctx.beginPath(); ctx.arc(s.cx, s.cy, s.r, s.a0, s.a1); ctx.stroke(); }
      else if (s.k === 't' && s.size / spx >= 7) {   // room names only once they can be read
        ctx.fillStyle = label; ctx.font = `600 ${s.size}px system-ui, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(s.str, s.x, s.y);
      }
    }
    ctx.globalAlpha = 1; ctx.setLineDash([]);
    if (p.dims !== false) this._dims(ctx, g, spx, bg, label, p.dimsOn !== 'building');
    if (o.selected) this._handles(ctx, g, spx);
    ctx.restore();
  },
  // The dimension lines: the overall site (fence included) by default, or the building footprint (`props.dimsOn: 'building'`).
  _dims(ctx, g, spx, bg, label, site) {
    const e = site ? g.f : 0, hl = g.L / 2 + e, hw = g.W / 2 + e, off = g.f + 14 * spx, tick = 5 * spx, fs = 11 * spx;
    ctx.strokeStyle = label; ctx.lineWidth = 1 * spx;
    ctx.font = `600 ${fs}px ui-monospace, monospace`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const lab = (x, y, s, turn) => {
      ctx.save(); ctx.translate(x, y); if (turn) ctx.rotate(-Math.PI / 2);
      const w = ctx.measureText(s).width + 6 * spx; ctx.fillStyle = bg; ctx.fillRect(-w / 2, -fs * 0.7, w, fs * 1.4);
      ctx.fillStyle = label; ctx.fillText(s, 0, 0); ctx.restore();
    };
    const y = g.W / 2 + off, x = g.L / 2 + off;
    ctx.beginPath(); ctx.moveTo(-hl, y); ctx.lineTo(hl, y); ctx.moveTo(-hl, y - tick); ctx.lineTo(-hl, y + tick); ctx.moveTo(hl, y - tick); ctx.lineTo(hl, y + tick);
    ctx.moveTo(x, -hw); ctx.lineTo(x, hw); ctx.moveTo(x - tick, -hw); ctx.lineTo(x + tick, -hw); ctx.moveTo(x - tick, hw); ctx.lineTo(x + tick, hw); ctx.stroke();
    lab(0, y, (2 * hl).toFixed(1) + ' m', false); lab(x, 0, (2 * hw).toFixed(1) + ' m', true);
  },
  // Corner squares and side bars of the one selected substation (local frame, metres).
  HANDLES: [[-1, -1], [1, -1], [1, 1], [-1, 1], [0, -1], [1, 0], [0, 1], [-1, 0]],
  _handles(ctx, g, spx) {
    ctx.strokeStyle = '#2563eb'; ctx.lineWidth = 1.2 * spx; ctx.strokeRect(-g.L / 2, -g.W / 2, g.L, g.W);
    this.HANDLES.forEach(([sx, sy], i) => {
      const x = sx * g.L / 2, y = sy * g.W / 2, h = (i < 4 ? 5 : 4) * spx;
      ctx.fillStyle = i < 4 ? '#ffffff' : '#2563eb'; ctx.fillRect(x - h, y - h, 2 * h, 2 * h);
      if (i < 4) ctx.strokeRect(x - h, y - h, 2 * h, 2 * h);
    });
  },

  // ─── Resize: drag a corner (both sides) or a side (that side slides); the opposite corner / side stays ───
  selectedOne() {
    if (typeof PlanMarkup === 'undefined' || PlanMarkup.selectedIds.size !== 1) return null;
    const f = PlanMarkup.findEntityById([...PlanMarkup.selectedIds][0]);
    return f && f.kind === 'element' && this.is(f.item) ? f.item : null;
  },
  handleAt(pt, zoom) {
    const el = this.selectedOne(); if (!el) return null;
    const g = this.geom(el.props), q = this.toLocal(el, pt), tol = 8 * this.fac() / zoom;
    for (let i = 0; i < this.HANDLES.length; i++) {
      const [sx, sy] = this.HANDLES[i];
      if (Math.abs(q.x - sx * g.L / 2) <= tol && Math.abs(q.y - sy * g.W / 2) <= tol) return { kind: 'subhandle', el, i, moved: false };
    }
    return null;
  },
  dragHandle(d, pt) {
    const el = d.el, p = el.props = el.props || {}, g = this.geom(p), [sx, sy] = this.HANDLES[d.i], q = this.toLocal(el, pt);
    // the fixed edge, in the frame: the opposite side of each axis this handle moves
    let L = g.L, W = g.W, cx = 0, cy = 0;
    if (sx) { const fixed = -sx * g.L / 2; L = this.snapM(Math.abs(q.x - fixed)); if (Math.sign(q.x - fixed) !== sx) L = this.MIN; cx = fixed + sx * L / 2; }
    if (sy) { const fixed = -sy * g.W / 2; W = this.snapM(Math.abs(q.y - fixed)); if (Math.sign(q.y - fixed) !== sy) W = this.MIN; cy = fixed + sy * W / 2; }
    if (L === g.L && W === g.W) return false;
    const c = this.toWorld(el, { x: cx, y: cy });
    el.x = c.x; el.y = c.y; p.lengthM = L; p.widthM = W; p.sized = true; d.moved = true;
    return true;
  },

  // ─── Placing: a click drops the preset, a drag draws the size ───
  placeDown(tool, s) { tool._sub = { a: { x: s.x, y: s.y }, b: null }; },
  placeMove(tool, s) { if (tool._sub) tool._sub.b = { x: s.x, y: s.y }; },
  // the box being dragged, in metres (null while it is too small to be meant as one)
  _box(tool) {
    const d = tool._sub; if (!d || !d.b) return null;
    const f = this.fac(), L = Math.abs(d.b.x - d.a.x) * f, W = Math.abs(d.b.y - d.a.y) * f;
    if (L < this.MIN || W < this.MIN) return null;
    const Ls = this.snapM(L), Ws = this.snapM(W), sx = Math.sign(d.b.x - d.a.x) || 1, sy = Math.sign(d.b.y - d.a.y) || 1;
    return { L: Ls, W: Ws, x: d.a.x + sx * Ls / f / 2, y: d.a.y + sy * Ws / f / 2 };
  },
  placeUp(tool) {
    const d = tool._sub; if (!d) return null;
    const box = this._box(tool), kind = this.lastKind(); tool._sub = null;
    const el = { id: AppState.planGenId('pmel'), type: this.TYPE, x: box ? box.x : d.a.x, y: box ? box.y : d.a.y, rotation: 0,
      name: PlanMarkup.nextName(this.TYPE), reticId: null, props: box ? this.newProps(kind, box.L, box.W) : this.newProps(kind) };
    AppState.planMarkup.elements.push(el);
    return el;
  },
  placeOverlay(ctx, tool, ghost, zoom) {
    const box = this._box(tool), f = this.fac(), col = PLAN_DEFS.elementColor(this.TYPE, AppState.planMarkup.styles);
    const at = box ? box : ghost; if (!at) return;
    const props = box ? this.newProps(this.lastKind(), box.L, box.W) : this.newProps(this.lastKind());
    const g = this.geom(props);
    ctx.save(); ctx.translate(at.x, at.y); ctx.globalAlpha = 0.55;
    this.draw(ctx, { x: at.x, y: at.y, rotation: 0, props: { ...props, dims: false } }, { color: col, zoom });
    ctx.globalAlpha = 1;
    const s = `${g.L.toFixed(1)} × ${g.W.toFixed(1)} m`, fs = 12 / zoom;
    ctx.font = `600 ${fs}px ui-monospace, monospace`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const w = ctx.measureText(s).width + 10 / zoom, y = -(g.W / 2 + g.f) / f - 16 / zoom;
    ctx.fillStyle = '#0f172a'; ctx.fillRect(-w / 2, y - fs * 0.8, w, fs * 1.6); ctx.fillStyle = '#ffffff'; ctx.fillText(s, 0, y);
    ctx.restore();
  },

  // ─── Properties ───
  // After a field is set: a new Type takes its preset size unless the size was drawn or typed; a size edit keeps the
  // cables on the outline. true = the panel re-renders.
  afterPropSet(item, key) {
    const p = item.props = item.props || {};
    if (key === 'kind') {
      const t = this.TYPES[p.kind]; if (!t) return false;
      if (!p.sized) { p.lengthM = t.L; p.widthM = t.W; p.fenceM = t.fence; }
      if (typeof AppState !== 'undefined' && AppState.planMarkup) AppState.planMarkup.settings.substationKind = p.kind;
    } else if (key === 'lengthM' || key === 'widthM') {
      p[key] = Math.min(1000, Math.max(this.MIN, +p[key] || this.MIN)); p.sized = true;
    } else if (key === 'fenceM') p.fenceM = Math.min(50, Math.max(0, +p.fenceM || 0));
    else if (key !== 'rotation') return false;
    if (typeof PlanMarkup !== 'undefined' && PlanMarkup.reconcileRoutes) PlanMarkup.reconcileRoutes(new Set([item.id]));
    return true;
  },

  // ─── DXF: the block at true size. PlanSymbols draws in a 0..40 art box spanning sizeWorld, so one art unit = 2·halfM / 40 m ───
  prims(props) {
    const S = 2 * this.halfM(props), u = 40 / S, X = v => 20 + v * u;
    const out = [];
    for (const s of this.shapes(props)) {
      if (s.k === 'r') {
        out.push({ k: 'r', x: X(s.x), y: X(s.y), w: s.w * u, h: s.h * u, s: 'col' });
        if (s.wall) out.push({ k: 'r', x: X(s.x + this.WALL), y: X(s.y + this.WALL), w: (s.w - 2 * this.WALL) * u, h: (s.h - 2 * this.WALL) * u, s: 'col' });
      } else if (s.k === 'l') out.push({ k: 'l', x1: X(s.x1), y1: X(s.y1), x2: X(s.x2), y2: X(s.y2), s: 'col' });
      else if (s.k === 'a') out.push({ k: 'a', cx: X(s.cx), cy: X(s.cy), r: s.r * u, a0: s.a0, a1: s.a1, s: 'col' });
      else if (s.k === 't') out.push({ k: 't', x: X(s.x), y: X(s.y), str: s.str, size: s.size * u, f: 'col' });
    }
    return out;
  },
  // DXF block-name variant (one block per size and type): kind, L × W and fence in decimetres, r / f = rooms / fence off
  variantKey(props) {
    const p = props || {}, g = this.geom(p), dm = v => Math.round(v * 10);
    return `${this.TYPES[p.kind] ? p.kind : 'building'}_${dm(g.L)}x${dm(g.W)}_f${dm(+p.fenceM || 0)}${p.rooms === false ? '_r' : ''}${p.fence === false ? '_nf' : ''}`;
  },
  fromVariant(v) {
    const m = /^([a-z]+)_(\d+)x(\d+)_f(\d+)(_r)?(_nf)?$/.exec(String(v || ''));
    if (!m || !this.TYPES[m[1]]) return null;
    return { ...this.newProps(m[1], +m[2] / 10, +m[3] / 10), fenceM: +m[4] / 10, rooms: !m[5], fence: !m[6] };
  },
};

if (typeof module !== 'undefined' && module.exports) module.exports = PlanSubstation;
