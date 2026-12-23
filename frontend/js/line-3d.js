/* 3D view of a line profile: ground strip, poles, conductors and crossings.
 * Shown in the Line profile dialog in place of the drawing, on the shared View3D.
 *
 * No physics here: the curves, swing and failures are those of the last
 * /analysis/line-profile result. The survey is one line, so the ground is drawn
 * level across. `line_profile.route` = [[d, x, y], …] holds the true path when
 * the ground came from X, Y points or a survey drawing. */
const Line3D = {
  HALF: 15,            // half width of the ground strip (m)
  view: null, sel: null, up: 0, mode: 'hot', _s: null, _lp: null,

  // ── Geometry, no DOM ────────────────────────────────────────────────
  // A route belongs to the ground only while it runs over the same distances.
  routeFits(route, ground) {
    return !!(Array.isArray(route) && route.length > 1 && ground && ground.length > 1 && route.every(p => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite))
      && Math.abs(route[0][0] - ground[0][0]) < 0.5 && Math.abs(route[route.length - 1][0] - ground[ground.length - 1][0]) < 0.5);
  },

  // Without a route: straight, with a bend at every pole that has an angle. The side is not known, so they alternate.
  guessRoute(ground, poles) {
    const a = ground[0][0], b = ground[ground.length - 1][0], out = [[a, 0, 0]];
    let dir = 0, side = 1, d = a, x = 0, y = 0;
    const go = (to) => { x += (to - d) * Math.cos(dir); y += (to - d) * Math.sin(dir); d = to; out.push([d, x, y]); };
    for (const p of poles) if (p.angle > 0 && p.d > a && p.d < b) { go(p.d); dir += side * p.angle * Math.PI / 180; side = -side; }
    go(b);
    return out;
  },

  at(route, d) {
    let i = 1;
    while (i < route.length - 1 && route[i][0] < d) i++;
    const a = route[i - 1], b = route[i], t = b[0] > a[0] ? (d - a[0]) / (b[0] - a[0]) : 0;
    return [a[1] + t * (b[1] - a[1]), a[2] + t * (b[2] - a[2])];
  },

  // Unit vector to the right of the line; halfway between both directions at a bend.
  right(route, d) {
    const e = 0.5, lo = route[0][0], hi = route[route.length - 1][0], p = this.at(route, Math.max(lo, d - e)), m = this.at(route, d), q = this.at(route, Math.min(hi, d + e));
    const u = (a, b) => { const x = b[0] - a[0], y = b[1] - a[1], n = Math.hypot(x, y); return n > 1e-9 ? [x / n, y / n] : [0, 0]; };
    const a = u(p, m), b = u(m, q), x = a[0] + b[0], y = a[1] + b[1], n = Math.hypot(x, y) || 1;
    return [y / n, -x / n];
  },

  // Bends of 2° or more in the true path with no pole within 1 m.
  bareBends(route, poles) {
    const out = [];
    for (let i = 1; i < route.length - 1; i++) {
      const [a, b, c] = [route[i - 1], route[i], route[i + 1]];
      let t = Math.abs(Math.atan2(c[2] - b[2], c[1] - b[1]) - Math.atan2(b[2] - a[2], b[1] - a[1])) * 180 / Math.PI;
      if (t > 180) t = 360 - t;
      if (t >= 2 && !poles.some(p => Math.abs(p.d - b[0]) <= 1)) out.push({ d: b[0], angle: t });
    }
    return out;
  },

  // For the results and the PDF: spans that cut a corner are not the real spans.
  bendNotes(route, ground, poles) {
    if (!this.routeFits(route, ground)) return [];
    const b = this.bareBends(route, poles.map(p => ({ d: Number(p.d) })));
    return b.length ? [`the line bends at ${b.slice(0, 5).map(q => `${q.d.toFixed(0)} m (${q.angle.toFixed(0)}°)`).join(', ')}${b.length > 5 ? ` and ${b.length - 5} more places` : ''}, but there is no pole there. The spans, sag and clearances are not those of the real line until you add one`] : [];
  },

  // Conductor offsets [across, above the lowest] from the saved positions, else a plain 1 m flat layout.
  offsets(rows) {
    const p = (rows || []).filter(r => Number.isFinite(r.x) && Number.isFinite(r.y));
    const ph = p.filter(r => !r.earth);
    if (!ph.length) return { list: [[-1, 0], [0, 0], [1, 0]].map(([x, y]) => ({ x, y, earth: false })), real: false };
    const low = Math.min(...p.map(r => r.y));
    return { list: p.map(r => ({ x: r.x, y: r.y - low, earth: !!r.earth })), real: true };
  },

  scene({ ground, poles, zones, objects, route, rows, r, mode }) {
    const fits = this.routeFits(route, ground), path = fits ? route : this.guessRoute(ground, poles), lv = (d) => LineProfile.levelAt(ground, d);
    const off = this.offsets(rows), W = this.HALF, s = { strips: [], poles: [], wires: [], need: [], objects: [], off, trueRoute: fits, bare: (fits ? this.bareBends(route, poles) : []).map(b => ({ ...b, at: [...this.at(path, b.d), lv(b.d)] })) };
    const g = ground.length > 600 ? LineTerrain.thin(ground, 0.05) : ground, x0 = g[0][0], x1 = g[g.length - 1][0];
    const cuts = [...new Set([...g.map(p => p[0]), ...path.map(p => p[0]), ...zones.flatMap(z => [z.from, z.to])].filter(d => d >= x0 && d <= x1))].sort((a, b) => a - b);
    const edge = (d) => { const p = this.at(path, d), n = this.right(path, d), z = lv(d); return [[p[0] - n[0] * W, p[1] - n[1] * W, z], [p[0] + n[0] * W, p[1] + n[1] * W, z]]; };
    for (let i = 1; i < cuts.length; i++) {
      const m = (cuts[i - 1] + cuts[i]) / 2, a = edge(cuts[i - 1]), b = edge(cuts[i]), z = zones.find(q => m >= q.from && m <= q.to);
      s.strips.push({ pts: [a[0], a[1], b[1], b[0]], kind: z ? z.place : 'ground' });
    }
    const bad = new Set(r ? r.checks.filter(c => !c.ok).map(c => c.where) : []);
    s.poles = poles.map((p, i) => {
      const at = this.at(path, p.d), z = lv(p.d);
      return { ...p, i, x: at[0], y: at[1], z, n: this.right(path, p.d), top: z + p.h, bad: bad.has(`pole ${p.name}`) };
    });
    if (r && r.spans.length === poles.length - 1) r.spans.forEach((q, i) => {
      const A = s.poles[i], B = s.poles[i + 1], curve = (mode === 'ref' ? r.curve_ref : r.curve_hot).filter(p => p[0] >= q.d0 - 1e-6 && p[0] <= q.d0 + q.span_m + 1e-6), pts = curve.filter((p, k) => !k || p[0] > curve[k - 1][0] + 1e-6);
      const fail = q.ok === false || r.checks.some(c => !c.ok && c.where === `${q.from} to ${q.to}`), chord = (t) => A.top + (B.top - A.top) * t;
      const deep = Math.max(1e-6, ...pts.map(p => chord((p[0] - q.d0) / q.span_m) - p[1]));
      for (const o of off.list) for (const side of mode === 'wind' ? [1, -1] : [0]) {
        s.wires.push({ span: i, fail, earth: o.earth, pts: pts.map(([d, z]) => {
          const t = (d - q.d0) / q.span_m, out = side * q.blowout_m * (chord(t) - z) / deep, low = side ? chord(t) - Math.abs(out) / Math.tan(Math.max(1, q.swing_deg) * Math.PI / 180) : z;
          const nx = A.n[0] + (B.n[0] - A.n[0]) * t, ny = A.n[1] + (B.n[1] - A.n[1]) * t, x = o.x + out;
          return [A.x + (B.x - A.x) * t + nx * x, A.y + (B.y - A.y) * t + ny * x, low + o.y];
        }) });
      }
    });
    if (r) for (let i = 1; i < r.clearance_line.length; i += 2) s.need.push([r.clearance_line[i - 1], r.clearance_line[i]].map(([d, z]) => [...this.at(path, d), z]));
    s.objects = objects.map(o => { const p = this.at(path, o.d), n = this.right(path, o.d); return { ...o, x: p[0], y: p[1], n, z: lv(o.d) }; });
    const all = s.strips.flatMap(q => q.pts).concat(s.poles.map(p => [p.x, p.y, p.top + Math.max(0, ...off.list.map(o => o.y))]));
    s.min = [0, 1, 2].map(k => all.reduce((m, p) => Math.min(m, p[k]), Infinity)); s.max = [0, 1, 2].map(k => all.reduce((m, p) => Math.max(m, p[k]), -Infinity));
    return s;
  },

  notes(s, up) {
    const out = [`${up > 1 ? `Heights are drawn ${up} times too large. ` : ''}The ground is drawn level across the line, because the survey gives one level at each distance.`];
    if (!s.trueRoute && s.poles.some(p => p.angle > 0)) out.push('The side of each bend is not known, so the bends alternate left and right. Take the ground from X, Y points or a survey drawing to see the true path.');
    if (!s.off.real) out.push('The conductors are drawn 1 m apart. Enter the conductor positions on the feeder to see the real layout.');
    return out;
  },

  // ── View ────────────────────────────────────────────────────────────
  on() { return !!this.view; },

  open(lp) {
    const box = document.getElementById('lp-3d');
    if (!box || this.view) return;
    this._lp = lp; this.sel = null; this._s = null;
    const g = lp.parseGround(lp._w.text).points, len = g ? g[g.length - 1][0] - g[0][0] : 0;
    this.up = len > 600 ? 3 : 1;
    box.hidden = false;
    box.innerHTML = `<div class="l3-bar"><button type="button" class="btn-small" data-l3="prev" aria-label="Previous pole">&lsaquo; Pole</button><button type="button" class="btn-small" data-l3="next" aria-label="Next pole">Pole &rsaquo;</button><button type="button" class="btn-small" data-l3="all">Whole line</button>
        <label>Conductor <select data-l3="mode"><option value="hot">Hottest</option><option value="ref">Stringing</option><option value="wind">Blown out by wind</option></select></label>
        <label>Heights <select data-l3="up">${[1, 2, 3, 5, 10].map(v => `<option value="${v}"${v === this.up ? ' selected' : ''}>${v === 1 ? 'true scale' : `${v} times`}</option>`).join('')}</select></label></div>
      <div class="l3-view"><div class="l3-card" id="l3-card" aria-live="polite" hidden></div></div><div id="l3-notes"></div>`;
    box.querySelector('[data-l3="mode"]').value = this.mode;
    this.view = new View3D(box.querySelector('.l3-view'), { gl: true, animate: true, cube: true, cubePos: 'bl', cubeHome: [-35, 28], yaw: -35, pitch: 28, labelLayout: true, sky: ['#cfe3f5', '#f4f8fb'], label: 'Rotatable 3D view of the line. Drag to turn, right-drag to move, wheel to zoom. Click a pole for its details.' });
    this.view.cubeLabels = { '-y': 'Front', '+y': 'Back', '+x': 'Right', '-x': 'Left', top: 'Top' };
    this.view.onDraw = (v) => this._draw(v);
    this.view.onClick = (id) => this.pick(id == null ? null : id, false);
    this.view.canvas.addEventListener('keydown', (e) => {
      const k = { ArrowLeft: () => this.view.rotate(-8), ArrowRight: () => this.view.rotate(8), '+': () => this.view.zoomBy(1.2), '=': () => this.view.zoomBy(1.2), '-': () => this.view.zoomBy(1 / 1.2) }[e.key];
      if (k) { e.preventDefault(); k(); }
    });
    box.onclick = (e) => {
      const b = e.target.closest('button[data-l3]'), n = this._s ? this._s.poles.length : 0;
      if (!b || !n) return;
      if (b.dataset.l3 === 'all') { this.pick(null, false); this._whole(true); return; }
      const step = b.dataset.l3 === 'next' ? 1 : -1;
      this.pick(this.sel == null ? (step > 0 ? 0 : n - 1) : (this.sel + step + n) % n, true);
    };
    box.onchange = (e) => {
      if (e.target.dataset.l3 === 'mode') { this.mode = e.target.value; this.refresh(); }
      if (e.target.dataset.l3 === 'up') { this.up = Number(e.target.value); this.refresh(); this._whole(false); }
    };
    this.refresh(); this._whole(false);
  },

  close() {
    if (this.view) this.view.destroy();
    this.view = null; this._s = this._lp = null; this.sel = null;
    const box = document.getElementById('lp-3d');
    if (box) { box.innerHTML = ''; box.hidden = true; }
  },

  // The scene from the dialog's working copy and last result.
  refresh() {
    if (!this.view) return;
    const lp = this._lp, { ground, props } = lp.build(), g = ground.points, p = props.line_profile, c = lp._comp.props;
    this._s = null;
    if (g) {
      const poles = lp.ordered(lp._w.poles).filter(x => x.p.d >= g[0][0] && x.p.d <= g[g.length - 1][0]).map(x => ({ name: x.name, d: Number(x.p.d), h: Number(x.p.h) || 0, angle: Number(x.p.angle) || 0, kind: x.kind }));
      const rows = c.line_method === 'custom' && c.line_conductors ? this.rowsOf(LineGeometry.parse(c.line_conductors)) : null;
      const r = lp._res && lp._res.poles.length === poles.length && lp._res.poles.every((q, i) => Math.abs(q.d - poles[i].d) < 1e-6) ? lp._res : null;
      this._s = this.scene({ ground: g, poles, zones: [...(p.zones || []), ...(p.no_poles || []).map(z => ({ ...z, place: 'nopole' }))], objects: p.objects.filter(o => o.d >= g[0][0] && o.d <= g[g.length - 1][0]), route: p.route, rows, r, mode: this.mode });
      if (this.sel != null && this.sel >= poles.length) this.sel = null;
    }
    const n = document.getElementById('l3-notes');
    if (n) n.innerHTML = this._s ? this.notes(this._s, this.up).map(t => `<p class="lg-help">${escHtml(t)}</p>`).join('') : '<p class="lg-help">Enter the ground profile first.</p>';
    this._card(); this.view.redraw();
  },

  rowsOf(parsed) { return parsed.filter(q => q.k && q.x !== '' && q.y !== '').map(q => ({ x: Number(q.x), y: Number(q.y), earth: /^[EN]/.test(q.k) })); },

  _z(z) { return (z - this._s.min[2]) * this.up; },
  _whole(glide) {
    const s = this._s;
    if (!s) return;
    const a = [s.min[0], s.min[1], 0], b = [s.max[0], s.max[1], this._z(s.max[2])];
    if (glide) this.view.focusBox(a, b); else this.view.fit(a, b);
  },

  pick(i, go) {
    this.sel = i; this._card();
    const p = i == null || !this._s ? null : this._s.poles[i];
    if (p && go) { const w = 45; this.view.focusBox([p.x - w, p.y - w, this._z(p.z)], [p.x + w, p.y + w, this._z(p.top) + 2]); }
    this.view.redraw();
  },

  _card() {
    const c = document.getElementById('l3-card'), p = this.sel == null || !this._s ? null : this._s.poles[this.sel], r = this._lp && this._lp._res;
    if (!c) return;
    c.hidden = !p;
    if (!p) return;
    const q = r && r.poles[this.sel], fails = r ? r.checks.filter(k => !k.ok && k.where === `pole ${p.name}`) : [];
    const rows = [['Type', { end: 'End', str: 'Strain', int: 'Intermediate' }[p.kind]], ['At', `${p.d.toFixed(1)} m`], ['Attachment', `${p.h.toFixed(1)} m`]];
    if (p.angle > 0) rows.push(['Line angle', `${p.angle}°`]);
    if (q) rows.push(['Structure', q.structure || 'none chosen'], ['Wind span', `${q.wind_span_m.toFixed(0)} m`]);
    c.innerHTML = `<strong>Pole ${escHtml(p.name)}</strong><table>${rows.map(([k, v]) => `<tr><td>${escHtml(k)}</td><td>${escHtml(v)}</td></tr>`).join('')}</table>${fails.map(k => `<div class="l3-fail">${escHtml(`${k.name}: ${k.value.toFixed(1)}, limit ${k.limit.toFixed(1)} ${k.unit}`)}</div>`).join('')}`;
  },

  _draw(v) {
    const s = this._s;
    if (!s) return;
    const P = (q) => [q[0], q[1], this._z(q[2])], RED = '#c0392b', FILL = { ground: '#a9b98a', road: '#7d8188', nopole: '#d8b56a' };
    for (const q of s.strips) v.face({ pts: q.pts.map(P), fill: FILL[q.kind] || FILL.ground, lit: true, layer: 0 });
    for (const q of s.need) v.line({ pts: q.map(P), stroke: '#b45309', lw: 1.5, dash: [4, 4], layer: 2 });
    for (const w of s.wires) v.line({ pts: w.pts.map(P), stroke: w.fail ? RED : w.earth ? '#6b7280' : '#1f4e79', lw: w.fail ? 2.4 : 1.6, layer: 2 });
    const xs = s.off.list.map(o => o.x), a = Math.min(0, ...xs), b = Math.max(0, ...xs), hi = Math.max(0, ...s.off.list.map(o => o.y));
    for (const p of s.poles) {
      const col = p.bad ? RED : p.i === this.sel ? '#0078d7' : '#5b4632', lw = p.kind === 'int' ? 3.5 : 6, z1 = this._z(p.top + hi);
      v.line({ pts: [[p.x, p.y, this._z(p.z)], [p.x, p.y, z1]], stroke: col, lw, layer: 2, pick: p.i });
      for (const y of new Set(s.off.list.map(o => o.y))) v.line({ pts: [[p.x + p.n[0] * a, p.y + p.n[1] * a, this._z(p.top + y)], [p.x + p.n[0] * b, p.y + p.n[1] * b, this._z(p.top + y)]], stroke: col, lw: 2, layer: 2, pick: p.i });
      v.label({ at: [p.x, p.y, z1], text: p.name, dy: -6, size: 12, bold: p.i === this.sel, color: p.bad ? RED : '#1a1a2e', prio: p.i === this.sel ? 9 : p.bad ? 5 : p.kind === 'int' ? 1 : 3 });
    }
    for (const b of s.bare) v.label({ at: P(b.at), text: 'Bend, no pole', dy: 18, size: 12, bold: true, color: RED, prio: 8 });
    for (const o of s.objects) {
      const z0 = this._z(o.z), z1 = this._z(o.z + o.height), e = (k, z) => [o.x + o.n[0] * k, o.y + o.n[1] * k, z], W = this.HALF;
      if (o.kind === 'building') V3D.box(v, [o.x, o.y], 8, 8, z0, z1 - z0, Math.atan2(o.n[1], o.n[0]) * 180 / Math.PI, { color: '#c9b8a3', lit: true });
      else if (o.kind === 'line') { for (const k of [-W, W]) v.line({ pts: [e(k, z0), e(k, z1)], stroke: '#7c3aed', lw: 3 }); v.line({ pts: [e(-W, z1), e(W, z1)], stroke: '#7c3aed', lw: 2 }); }
      else v.line({ pts: [e(0, z0), e(0, z1)], stroke: '#7c3aed', lw: 4 });
      v.label({ at: [o.x, o.y, z1], text: o.name || { line: 'Line', building: 'Building' }[o.kind] || 'Object', dy: -4, size: 11, color: '#5b21b6', prio: 2 });
    }
  },
};
if (typeof module !== 'undefined' && module.exports) module.exports = Line3D;
