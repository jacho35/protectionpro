/* Ground from a survey (DXF, or a CSV point list by line-points.js): a map of it on which the user draws the
 * line, and the ground profile along it. Opened from the Line profile dialog.
 *
 * POST /plan/dxf-terrain (analysis/line_terrain.py) reads the file. The profile
 * is cut here: the level is taken at every place where the line crosses a
 * contour, a 3D line or a triangle edge, plus the spot heights close to it. */
const LineTerrain = {
  UNITS: [['1', 'metres'], ['0.001', 'millimetres'], ['0.01', 'centimetres'], ['0.3048', 'feet'], ['1000', 'kilometres']],
  NEAR: 2,             // spot heights this close to the line (m) count as on it

  // ── Geometry, no DOM ────────────────────────────────────────────────
  // terrain in metres: lines [[layer, [x,y,z, …]], …], spots [[layer,x,y,z], …]; use = Set of layer indices.
  cut(t, route, use) {
    const legs = [], raw = [], tin = t.tin, on = tin ? new Set([0]) : use;
    let D = 0;
    for (let i = 1; i < route.length; i++) {
      const a = route[i - 1], b = route[i], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (L > 0.01) { legs.push({ a, b, L, d: D, x0: Math.min(a[0], b[0]), x1: Math.max(a[0], b[0]), y0: Math.min(a[1], b[1]), y1: Math.max(a[1], b[1]) }); D += L; }
    }
    if (!legs.length) return { error: 'Give the line at least two points.' };
    for (const [k, p] of tin ? tin.lines : t.lines) {
      if (!on.has(k)) continue;
      for (let i = 3; i < p.length; i += 3) {
        const x = p[i - 3], y = p[i - 2], X = p[i], Y = p[i + 1];
        for (const g of legs) {
          if ((x < g.x0 && X < g.x0) || (x > g.x1 && X > g.x1) || (y < g.y0 && Y < g.y0) || (y > g.y1 && Y > g.y1)) continue;
          const ux = g.b[0] - g.a[0], uy = g.b[1] - g.a[1], vx = X - x, vy = Y - y, det = ux * vy - uy * vx;
          if (Math.abs(det) < 1e-9 * g.L * (Math.abs(vx) + Math.abs(vy))) {        // along the line: its ends count if they lie on it
            for (const j of [i - 3, i]) this._near(raw, g, p[j], p[j + 1], p[j + 2], 0.01);
            continue;
          }
          const s = ((x - g.a[0]) * vy - (y - g.a[1]) * vx) / det, q = ((x - g.a[0]) * uy - (y - g.a[1]) * ux) / det;
          if (s >= -1e-9 && s <= 1 + 1e-9 && q >= -1e-9 && q <= 1 + 1e-9) raw.push([g.d + s * g.L, p[i - 1] + q * (p[i + 2] - p[i - 1])]);
        }
      }
    }
    if (!tin) for (const [k, x, y, z] of t.spots) if (use.has(k)) for (const g of legs) this._near(raw, g, x, y, z, this.NEAR);
    const place = (d) => { const g = legs.find(q => d <= q.d + q.L) || legs[legs.length - 1], s = (d - g.d) / g.L; return [g.a[0] + s * (g.b[0] - g.a[0]), g.a[1] + s * (g.b[1] - g.a[1])]; };
    if (tin) {
      if (!tin.tris.length) return { error: 'Tick at least three points that do not lie on one line.' };
      if (!raw.length && !LinePoints.at(tin, ...route[0])) return { error: 'The line is outside the survey.' };
      for (const d of [0, ...legs.map(g => g.d + g.L)]) { const q = LinePoints.at(tin, ...place(d)); if (q) raw.push([d, q.z]); }
    }
    raw.sort((p, q) => p[0] - q[0]);
    const pts = [];
    let clash = 0;
    for (const [d, z] of raw) {          // the same place twice: keep the higher level, the safe side for clearance
      const e = pts[pts.length - 1];
      if (e && d - e[0] < 0.02) { if (Math.abs(z - e[1]) > 0.05) clash++; e[1] = Math.max(e[1], z); } else pts.push([d, z]);
    }
    const est = [];
    for (const [d, at] of [[0, route[0]], [D, route[route.length - 1]]]) {
      const e = d === 0 ? pts[0] : pts[pts.length - 1];
      if (e && Math.abs(e[0] - d) < 0.02) { e[0] = d; continue; }
      const g = this.guess(t, at, use);
      if (!g) return { error: 'No levels were found. Tick the layers that hold the contours or levels.' };
      est.push({ d, off: g.off });
      if (d === 0) pts.unshift([0, g.z]); else pts.push([D, g.z]);
    }
    if (!tin && pts.length - est.length < 1) return { error: 'The line crosses no contour or level. Check the ticked layers and the line.' };
    const flats = [], gaps = [], outside = [], sparse = [], odd = new Map();
    const join = (a, p, q) => { const e = a[a.length - 1]; if (e && Math.abs(e[1] - p) < 0.02) e[1] = q; else a.push([p, q]); };
    for (let i = 1; tin && i < pts.length; i++) {
      const p = pts[i - 1][0], q = pts[i][0], m = (p + q) / 2, h = LinePoints.at(tin, ...place(m));
      if (!h) { join(outside, p, q); continue; }
      if (h.side > LinePoints.FAR) join(sparse, p, q);
      for (const c of h.q) if (tin.odd.has(c) && !odd.has(c)) odd.set(c, { d: m, off: tin.odd.get(c), id: String(tin.p[c][3][4]) });
    }
    for (const a of [outside, sparse]) for (let i = a.length - 1; i >= 0; i--) if (a[i][1] - a[i][0] < 3) a.splice(i, 1);      // slivers at the edge
    for (let i = 1; !tin && i < pts.length; i++) {
      const w = pts[i][0] - pts[i - 1][0];
      if (w > 10 && Math.abs(pts[i][1] - pts[i - 1][1]) < 1e-6) flats.push([pts[i - 1][0], pts[i][0]]);
      else if (w > 100) gaps.push([pts[i - 1][0], pts[i][0]]);
    }
    const r2 = (v) => Math.round(v * 100) / 100, r3 = (v) => Math.round(v * 1000) / 1000;
    const thin = this.thin(pts, 0.02).map(([d, z]) => [r2(d), r3(z)]).filter((p, i, a) => !i || p[0] > a[i - 1][0]);
    return { points: thin, length: D, crossings: raw.length, estimated: est, flats, gaps, outside, sparse, odd: [...odd.values()], clash, bends: this.bends(legs),
      route: [[0, 0, 0], ...legs.map((g, i) => [i === legs.length - 1 ? thin[thin.length - 1][0] : r2(g.d + g.L), r3(g.b[0] - legs[0].a[0]), r3(g.b[1] - legs[0].a[1])])] };
  },

  _near(raw, g, x, y, z, reach) {
    const s = ((x - g.a[0]) * (g.b[0] - g.a[0]) + (y - g.a[1]) * (g.b[1] - g.a[1])) / (g.L * g.L);
    if (s < -1e-9 || s > 1 + 1e-9) return;
    if (Math.hypot(g.a[0] + s * (g.b[0] - g.a[0]) - x, g.a[1] + s * (g.b[1] - g.a[1]) - y) <= reach) raw.push([g.d + s * g.L, z]);
  },

  // Level at a place no line passes through: between the nearest level and the nearest different one.
  guess(t, [x, y], use) {
    const best = new Map();
    const see = (z, d) => { const k = Math.round(z * 100); if (!(best.get(k) <= d)) best.set(k, d); };
    for (const [k, p] of t.lines) {
      if (!use.has(k)) continue;
      for (let i = 3; i < p.length; i += 3) {
        const vx = p[i] - p[i - 3], vy = p[i + 1] - p[i - 2], n = vx * vx + vy * vy;
        const s = n ? Math.min(1, Math.max(0, ((x - p[i - 3]) * vx + (y - p[i - 2]) * vy) / n)) : 0;
        see(p[i - 1] + s * (p[i + 2] - p[i - 1]), Math.hypot(p[i - 3] + s * vx - x, p[i - 2] + s * vy - y));
      }
    }
    for (const [k, X, Y, z] of t.spots) if (use.has(k)) see(z, Math.hypot(X - x, Y - y));
    const o = [...best].sort((a, b) => a[1] - b[1]);
    if (!o.length) return null;
    const [a, b] = o, z = b && a[1] + b[1] > 0 ? a[0] + (b[0] - a[0]) * a[1] / (a[1] + b[1]) : a[0];
    return { z: z / 100, off: a[1] };
  },

  bends(legs) {
    const out = [];
    for (let i = 1; i < legs.length; i++) {
      const dir = (g) => Math.atan2(g.b[1] - g.a[1], g.b[0] - g.a[0]);
      let a = Math.abs(dir(legs[i]) - dir(legs[i - 1])) * 180 / Math.PI;
      if (a > 180) a = 360 - a;
      if (a >= 0.5) out.push({ d: Math.round(legs[i].d * 100) / 100, angle: Math.round(a * 10) / 10 });
    }
    return out;
  },

  // Fewer points, none further than `tol` from the full profile (Douglas-Peucker on the level).
  thin(pts, tol) {
    const keep = new Uint8Array(pts.length), todo = [[0, pts.length - 1]];
    keep[0] = keep[pts.length - 1] = 1;
    while (todo.length) {
      const [a, b] = todo.pop();
      let far = tol, at = -1;
      for (let i = a + 1; i < b; i++) {
        const z = pts[a][1] + (pts[b][1] - pts[a][1]) * (pts[i][0] - pts[a][0]) / (pts[b][0] - pts[a][0]), e = Math.abs(pts[i][1] - z);
        if (e > far) { far = e; at = i; }
      }
      if (at > 0) { keep[at] = 1; todo.push([a, at], [at, b]); }
    }
    return pts.filter((_, i) => keep[i]);
  },

  // End poles and a pole at every bend. Above 5° a strain pole is the usual choice.
  polesFor(r, h) {
    return [{ d: 0, h, strain: true }, ...r.bends.map(b => ({ d: b.d, h, strain: b.angle > 5, angle: b.angle })), { d: r.points[r.points.length - 1][0], h, strain: true }];
  },

  scaled(t, f, fz) {
    return { lines: t.lines.map(([k, p]) => [k, p.map((v, i) => v * (i % 3 === 2 ? fz : f))]), spots: t.spots.map(([k, x, y, z]) => [k, x * f, y * f, z * fz]) };
  },

  // "X, Y" on each line, in drawing coordinates.
  parseRoute(text) {
    const out = [];
    for (const [i, s] of String(text || '').split(/\r?\n/).entries()) {
      if (!s.trim()) continue;
      const v = s.trim().split(/[\s;,]+/).map(Number);
      if (v.length < 2 || !Number.isFinite(v[0]) || !Number.isFinite(v[1])) return { error: `Line ${i + 1}: give X and Y, with a decimal point.` };
      out.push([v[0], v[1]]);
    }
    return { route: out };
  },

  notes(r) {
    const n = (v) => v.toFixed(0), list = (a) => a.slice(0, 4).map(([p, q]) => `${n(p)} to ${n(q)} m`).join(', ') + (a.length > 4 ? ` and ${a.length - 4} more` : ''), out = [];
    if (r.flats.length) out.push(`Same level on both sides at ${list(r.flats)}: a hill or dip between two contours does not show. The ground there can be up to one contour interval higher. Survey these places.`);
    if (r.gaps.length) out.push(`No level for more than 100 m at ${list(r.gaps)}. The ground is taken as straight there.`);
    if (r.outside.length) out.push(`The line is outside the survey at ${list(r.outside)}. The ground is taken as straight there: survey it.`);
    if (r.sparse.length) out.push(`The points are more than ${LinePoints.FAR} m apart at ${list(r.sparse)}. The ground between them is an estimate.`);
    for (const o of r.odd.slice(0, 5)) out.push(`Point ${o.id} near ${n(o.d)} m is ${Math.abs(o.off).toFixed(1)} m ${o.off > 0 ? 'above' : 'below'} all the points around it. If it is not on the ground, untick its code or leave out such points.`);
    if (r.odd.length > 5) out.push(`${r.odd.length - 5} more points along the line stand out from the points around them.`);
    for (const e of r.estimated) out.push(`The level at the ${e.d === 0 ? 'start' : 'end'} is estimated from the nearest levels, ${n(e.off)} m away.`);
    if (r.clash) out.push(`${r.clash} place${r.clash > 1 ? 's have' : ' has'} two different levels. The higher one is used. Check that only the ground layers are ticked.`);
    return out;
  },

  // ── Dialog ──────────────────────────────────────────────────────────
  async open(file, done) {
    const list = !/\.dxf$/i.test(file.name || '');
    if (file.size > (list ? 5 : 60) * 1024 * 1024) { UI.toast(`That ${list ? 'point list is too large (5 MB' : 'DXF is too large (60 MB'} at most).`, 'error'); return; }
    if (list) { this._openList(LinePoints.read(await file.text()), done); return; }
    let t;
    UI.setBusy(true, 'Reading the survey…');
    try { t = await API.dxfTerrain(file); } catch (e) { UI.alert('The survey could not be read: ' + (e.message || e)); return; } finally { UI.setBusy(false); }
    if (t.layers.every(l => l.flat)) { UI.alert('This drawing has no levels: every line lies at level 0. Ask the surveyor for contours or points with their real level (3D), not only text labels.'); return; }
    this._show(t, null, done);
  },

  _openList(f, done) {
    const t = LinePoints.terrain(f, f.pick);
    if (t.error && !f.cols.filter(c => c.num).length) { UI.alert('This is not a survey point list: no column holds numbers. The file needs one point on each line, with Y, X and level.'); return; }
    this._show(t.error ? null : t, f, done);
  },

  // f: the read point list, or null for a drawing. t is null while the columns are still wrong.
  _show(t, f, done) {
    const guess = String((t && t.units.m) || 1);
    this._t = t; this._f = 0; this._list = f; this._dropOdd = false; this._done = done; this._route = []; this._r = null; this._pick = false; this._view = null;
    this._use = this._first(t);
    const col = (k, none) => `<select data-col="${k}">${none ? '<option value="-1">none</option>' : ''}${f.cols.map((c, i) => (none || c.num ? `<option value="${i}"${f.pick[k] === i ? ' selected' : ''}>${escHtml(`${i + 1}: ${c.sample.slice(0, 18)}`)}</option>` : '')).join('')}</select>`;
    const opts = (sel) => this.UNITS.map(([v, l]) => `<option value="${v}"${v === sel ? ' selected' : ''}>${l}</option>`).join('');
    const el = document.createElement('div');
    el.className = 'modal'; el.id = 'line-terrain-modal';
    el.innerHTML = `<div class="modal-content lp-modal" role="dialog" aria-modal="true" aria-labelledby="lt-title" tabindex="-1">
      <div class="modal-header"><h3 id="lt-title">${f ? 'Ground from a survey point list' : 'Ground from a survey drawing'}</h3><button class="modal-close" type="button" id="lt-x" aria-label="Close">&times;</button></div>
      <div class="modal-body lp-body"><div class="lp-side">
        ${f ? `<details open><summary>1. Check the columns</summary><div class="lg-form"><label>Y (or easting)${col('y')}</label><label>X (or northing)${col('x')}</label><label>Level${col('z')}</label><label>Code${col('code', true)}</label></div><p class="lg-help" id="lt-size"></p></details>` : ''}
        <details open${f ? ' hidden' : ''}><summary>1. Check the size</summary><div class="lg-form"><label>Drawing units<select id="lt-unit">${opts(guess)}</select></label><label>Level units<select id="lt-zunit">${opts(guess)}</select></label></div>${f ? '' : '<p class="lg-help" id="lt-size"></p>'}</details>
        <details open><summary>${f ? '2. Points on the ground' : '2. Layers with ground levels'}</summary>${f ? '<p class="lg-help">Untick codes that are not on the ground, such as wall tops, inverts and overhead wires.</p><div class="lg-btns"><button type="button" class="btn-small" data-tick="1">Tick all</button><button type="button" class="btn-small" data-tick="0">Untick all</button></div><label class="lt-check"><input type="checkbox" id="lt-odd"> Leave out points more than 1 m above or below all their neighbours</label>' : ''}<div class="lt-list"><table class="lg-edit-table"><thead><tr><th>Use</th><th>${f ? 'Code' : 'Layer'}</th>${f ? '<th>Points</th>' : ''}<th>Levels (m)</th></tr></thead><tbody id="lt-layers"></tbody></table></div></details>
        <details open><summary>3. Draw the line</summary><p class="lg-help">Click on the map at the start, at every bend and at the end. Drag to move the map and use the wheel to zoom. ${f ? 'Points that stand out from their neighbours are orange.' : 'Ground levels are grey, the other lines of the drawing blue.'}</p>
          <div class="lg-btns"><button type="button" class="btn-small" id="lt-back">Remove last point</button><button type="button" class="btn-small" id="lt-clear">Clear</button><button type="button" class="btn-small" id="lt-pick" aria-pressed="false"${f ? ' hidden' : ''}>Use a line from the drawing</button></div>
          <label class="lg-help" for="lt-route">Or type the points, ${f ? 'Y and X as in the file' : 'X and Y as in the drawing'}:</label><textarea id="lt-route" rows="4" spellcheck="false"></textarea></details>
        <label class="lt-check"><input type="checkbox" id="lt-poles" checked> Put a pole at both ends and at every bend</label>
      </div><div class="lp-main"><canvas id="lt-map" aria-label="Map of the survey"></canvas><div id="lt-plot"></div><div id="lt-res" aria-live="polite"></div></div></div>
      <div class="lp-foot"><p class="lg-help">The profile is only as good as the survey. Confirm the ground on site at the lowest clearances.</p><button type="button" class="btn-small" id="lt-cancel">Cancel</button><button type="button" class="btn-primary" id="lt-ok" disabled>Use this ground</button></div></div>`;
    document.body.appendChild(el);
    this._bind(el); this._rescale();
    el.querySelector('.lp-modal').focus();
  },

  close() { const el = document.getElementById('line-terrain-modal'); if (el) el.remove(); if (this._ro) this._ro.disconnect(); this._t = this._m = this._done = this._ro = this._list = null; },

  // Ticked at the start: every layer with levels. Inverts are never on the ground.
  _first(t) { return new Set(t ? t.layers.map((l, i) => (l.flat || (this._list && /^(INV|INVERT|IL)$/.test(l.name)) ? -1 : i)).filter(i => i >= 0) : []); },

  _surface() { if (this._list && this._m) this._m.tin = LinePoints.surface(this._m.spots, this._use, this._dropOdd); },

  _bind(el) {
    const $ = (id) => document.getElementById(id), map = $('lt-map');
    el.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); if (this._pick) this._setPick(false); else this.close(); } });
    $('lt-x').onclick = $('lt-cancel').onclick = () => this.close();
    $('lt-unit').onchange = () => { $('lt-zunit').value = $('lt-unit').value; this._rescale(); };
    $('lt-zunit').onchange = () => this._rescale();
    $('lt-layers').addEventListener('change', (e) => { const i = +e.target.dataset.layer; if (e.target.checked) this._use.add(i); else this._use.delete(i); this._surface(); this._update(); });
    for (const b of el.querySelectorAll('[data-tick]')) b.onclick = () => { this._use = new Set(b.dataset.tick === '1' && this._t ? this._t.layers.keys() : []); this._rescale(); };
    if ($('lt-odd')) $('lt-odd').onchange = (e) => { this._dropOdd = e.target.checked; this._surface(); this._update(); };
    for (const c of el.querySelectorAll('[data-col]')) c.onchange = () => {
      const f = this._list; f.pick[c.dataset.col] = Number(c.value);
      const t = LinePoints.terrain(f, f.pick); this._route = []; this._t = t.error ? null : t; this._bad = t.error; this._use = this._first(this._t); this._rescale();
    };
    $('lt-back').onclick = () => { this._route.pop(); this._sync(); };
    $('lt-clear').onclick = () => { this._route = []; this._sync(); };
    $('lt-pick').onclick = () => this._setPick(!this._pick);
    $('lt-route').addEventListener('input', () => {
      const q = this.parseRoute($('lt-route').value);
      if (q.error) { this._r = null; $('lt-ok').disabled = true; $('lt-res').innerHTML = `<p class="lg-error">${escHtml(q.error)}</p>`; return; }
      if (!this._t) return;
      const f = this._f, o = this._t.origin, s = this._t.sign || 1;
      this._route = q.route.map(([x, y]) => [(s * x - o[0]) * f, (s * y - o[1]) * f]); this._update();
    });
    $('lt-ok').onclick = () => { const r = this._r, done = this._done, poles = $('lt-poles').checked; if (!r) return; this.close(); done(r, poles); };
    let down = null;
    const at = (e) => { const b = map.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };
    map.addEventListener('pointerdown', (e) => { if (e.button || !this._view) return; const [x, y] = at(e); down = { x, y, ox: this._view.x, oy: this._view.y, moved: false }; map.setPointerCapture(e.pointerId); });
    map.addEventListener('pointermove', (e) => {
      if (!down) return;
      const [x, y] = at(e);
      if (!down.moved && Math.hypot(x - down.x, y - down.y) < 4) return;
      down.moved = true; this._view.x = down.ox - (x - down.x) / this._view.k; this._view.y = down.oy + (y - down.y) / this._view.k; this._paint();
    });
    map.addEventListener('pointercancel', () => { down = null; });
    map.addEventListener('pointerup', (e) => {
      const was = down; down = null;
      if (!was || was.moved) return;
      const v = this._view, [x, y] = at(e), p = [v.x + x / v.k, v.y - y / v.k];
      if (!this._pick) { this._route.push(p); this._sync(); return; }
      const line = this.lineAt(this._m, p, 10 / v.k, this._use);
      if (!line) { UI.toast('No line there. Click on a line of the drawing.', 'info'); return; }
      this._route = line; this._setPick(false); this._sync();
    });
    map.addEventListener('wheel', (e) => {
      e.preventDefault();
      if (!this._view) return;
      const v = this._view, [x, y] = at(e), wx = v.x + x / v.k, wy = v.y - y / v.k;
      v.k *= Math.exp(-e.deltaY * 0.0015); v.x = wx - x / v.k; v.y = wy + y / v.k; this._paint();
    }, { passive: false });
    this._ro = new ResizeObserver(() => { if (this._view) this._paint(); }); this._ro.observe(map);
  },

  // The drawn line nearest to a click, as route points. Contours are everywhere, so lines on
  // other layers come first.
  lineAt(m, at, reach, use) {
    return (use && this._nearest(m.lines.filter(q => !use.has(q[0])), at, reach)) || this._nearest(m.lines, at, reach);
  },

  _nearest(lines, [x, y], reach) {
    let best = null, d0 = reach;
    for (const [, p] of lines) for (let i = 3; i < p.length; i += 3) {
      const vx = p[i] - p[i - 3], vy = p[i + 1] - p[i - 2], n = vx * vx + vy * vy, s = n ? Math.min(1, Math.max(0, ((x - p[i - 3]) * vx + (y - p[i - 2]) * vy) / n)) : 0;
      const d = Math.hypot(p[i - 3] + s * vx - x, p[i - 2] + s * vy - y);
      if (d < d0) { d0 = d; best = p; }
    }
    if (!best) return null;
    const out = [];
    for (let i = 0; i < best.length; i += 3) out.push([best[i], best[i + 1]]);
    return out;
  },

  _setPick(on) { this._pick = on; const b = document.getElementById('lt-pick'); b.setAttribute('aria-pressed', String(on)); b.classList.toggle('btn-primary', on); document.getElementById('lt-map').classList.toggle('lt-picking', on); },

  _rescale() {
    const $ = (id) => document.getElementById(id), f = Number($('lt-unit').value), fz = Number($('lt-zunit').value), t = this._t;
    if (!t) {
      this._m = this._view = this._r = null; $('lt-layers').innerHTML = $('lt-plot').innerHTML = $('lt-size').textContent = ''; $('lt-ok').disabled = true;
      const c = $('lt-map'); c.getContext('2d').clearRect(0, 0, c.width, c.height);
      $('lt-res').innerHTML = `<p class="lg-error">${escHtml(this._bad || 'Choose the columns for Y, X and level.')}</p>`; return;
    }
    const b = t.bbox;
    if (this._f) this._route = this._route.map(([x, y]) => [x * f / this._f, y * f / this._f]);
    this._f = f; this._m = this.scaled(t, f, fz); this._view = null;
    const len = (v) => (v >= 10000 ? `${(v / 1000).toFixed(1)} km` : `${v.toFixed(v < 10 ? 2 : 0)} m`);
    this._surface();
    if (this._list) $('lt-size').textContent = `${t.spots.length} points over ${len(b[2] - b[0])} by ${len(b[3] - b[1])}.${t.bad ? ` ${t.bad} line${t.bad > 1 ? 's' : ''} without Y, X and level left out.` : ''}${t.noLevel ? ` ${t.noLevel} point${t.noLevel > 1 ? 's' : ''} at level 0 left out.` : ''}`;
    else $('lt-size').textContent = `The drawing is ${len((b[2] - b[0]) * f)} by ${len((b[3] - b[1]) * f)}. ${t.units.m ? `The file says ${t.units.name}, but survey files are often wrong.` : 'The file does not give its units.'} Change the units if this size is wrong.`;
    const lv = (z) => (z * fz).toFixed(1);
    $('lt-layers').innerHTML = t.layers.map((l, i) => `<tr><td><input type="checkbox" data-layer="${i}" aria-label="${escHtml(`Use layer ${l.name}`)}"${this._use.has(i) ? ' checked' : ''}${l.flat ? ' disabled' : ''}></td><td class="lt-name">${escHtml(l.name)}</td>${this._list ? `<td>${escHtml(l.spots)}</td>` : ''}<td>${escHtml(l.flat ? 'none' : `${lv(l.zmin)} to ${lv(l.zmax)}`)}</td></tr>`).join('');
    this._sync();
  },

  _sync() {
    const o = this._t.origin, f = this._f, s = this._t.sign || 1;
    document.getElementById('lt-route').value = this._route.map(([x, y]) => `${(s * (x / f + o[0])).toFixed(2)}, ${(s * (y / f + o[1])).toFixed(2)}`).join('\n');
    this._update();
  },

  _update() {
    const $ = (id) => document.getElementById(id), r = this._route.length > 1 ? this.cut(this._m, this._route, this._use) : null;
    this._r = r && !r.error ? r : null; $('lt-ok').disabled = !this._r;
    this._paint();
    if (!r) { $('lt-res').innerHTML = ''; $('lt-plot').innerHTML = ''; return; }
    if (r.error) { $('lt-res').innerHTML = `<p class="lg-error">${escHtml(r.error)}</p>`; $('lt-plot').innerHTML = ''; return; }
    const z = r.points.map(p => p[1]);
    $('lt-plot').innerHTML = LineProfile.svg(r.points, null, [], Math.max(420, $('lt-plot').clientWidth - 4), 190);
    $('lt-res').innerHTML = `<p class="lg-pass">${escHtml(`${r.length.toFixed(0)} m long, ${this._list ? '' : `${r.crossings} levels found, `}${r.bends.length} bend${r.bends.length === 1 ? '' : 's'}, ground from ${Math.min(...z).toFixed(1)} to ${Math.max(...z).toFixed(1)} m.`)}</p>`
      + this.notes(r).map(t => `<p class="lg-note">${escHtml(t)}</p>`).join('');
  },

  _paint() {
    const c = document.getElementById('lt-map');
    if (!c || !this._m) return;
    const W = c.clientWidth, H = c.clientHeight, dpr = window.devicePixelRatio || 1, css = getComputedStyle(c), col = (n) => css.getPropertyValue(n).trim();
    if (!W || !H) return;
    if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) { c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); }
    if (!this._view) {
      const b = this._t.bbox.map(v => v * this._f), k = Math.min(W / Math.max(b[2] - b[0], 1e-6), H / Math.max(b[3] - b[1], 1e-6)) * 0.94;
      this._view = { k, x: (b[0] + b[2]) / 2 - W / 2 / k, y: (b[1] + b[3]) / 2 + H / 2 / k };
    }
    const v = this._view, g = c.getContext('2d'), X = (x) => (x - v.x) * v.k, Y = (y) => (v.y - y) * v.k;
    g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H); g.lineWidth = 1;
    for (const on of [true, false]) {          // ground levels in grey, the rest of the drawing over them in blue
      g.strokeStyle = on ? col('--text-muted') || '#999' : col('--accent') || '#0078d7'; g.globalAlpha = on ? 0.55 : 1; g.lineWidth = on ? 1 : 1.8; g.beginPath();
      for (const [k, p] of this._m.lines) {
        if (this._use.has(k) !== on) continue;
        g.moveTo(X(p[0]), Y(p[1])); for (let i = 3; i < p.length; i += 3) g.lineTo(X(p[i]), Y(p[i + 1]));
      }
      g.stroke();
    }
    g.globalAlpha = 1; g.fillStyle = col('--text-secondary') || '#666';
    for (const [k, x, y] of this._m.spots) if (this._use.has(k)) g.fillRect(X(x) - 1, Y(y) - 1, 2, 2);
    if (this._m.tin) { g.fillStyle = '#d97706'; for (const i of this._m.tin.odd.keys()) { const p = this._m.tin.p[i]; g.fillRect(X(p[0]) - 2.5, Y(p[1]) - 2.5, 5, 5); } }
    g.strokeStyle = g.fillStyle = col('--danger') || '#c0392b'; g.lineWidth = 2.5; g.beginPath();
    this._route.forEach(([x, y], i) => (i ? g.lineTo(X(x), Y(y)) : g.moveTo(X(x), Y(y)))); g.stroke();
    for (const [x, y] of this._route) { g.beginPath(); g.arc(X(x), Y(y), 4, 0, 7); g.fill(); }
  },
};
if (typeof module !== 'undefined' && module.exports) module.exports = LineTerrain;
