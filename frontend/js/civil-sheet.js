/* ProtectionPro — Civil coordination sheet.
 *
 * For the civil engineer: the strip the electrical services take along each road, and every road crossing with its coordinates, so the
 * pipes can be designed clear of them. Read from what is drawn on the plan (cables, manholes, kiosks, crossings), however it was made.
 * Used by Build deliverables (a plan and tables) and by the DXF export (layers EL_STRIP and EL_CROSSING_POS): the same figures in both.
 * Nothing here is checked against a pipe, and the sheet says so.
 *
 * The geometry is pure and in metres (tests: testing/unit/civilsheet.test.js).
 */
const CivilSheet = (() => {
  const LX = () => typeof PlanLayout !== 'undefined' ? PlanLayout : require('./plan-layout.js');
  const CM = () => typeof PlanCrossMove !== 'undefined' ? PlanCrossMove : require('./plan-crossmove.js');
  const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
  const OK = '#1d4ed8', MAX_SCALE = 1000;                               // a confirmed crossing's colour; the plan is cut into parts rather than drawn smaller than this
  const up = v => Math.ceil(v * 20 - 1e-6) / 20;                       // to the next 0.05 m
  // the erf boundary beside a road: how far from the centre line at station s, side v (the first erf edge outward; half the reserve where there is none)
  function boundary(st, w, erven, s, v) {
    const [x, y, tx, ty] = LX().ptAt(st, s, 0), n = [ty * v, -tx * v], far = w / 2 + 4; let best = Infinity;
    for (const P of erven) for (let i = 0; i < P.length; i++) {
      const a = P[i], b = P[(i + 1) % P.length], ex = b[0] - a[0], ey = b[1] - a[1], det = n[0] * -ey + ex * n[1]; if (Math.abs(det) < 1e-9) continue;
      const qx = a[0] - x, qy = a[1] - y, t = (qx * -ey + ex * qy) / det, u = (n[0] * qy - n[1] * qx) / det;
      if (t > w / 4 && t <= far && u >= -1e-6 && u <= 1 + 1e-6 && t < best) best = t;
    }
    return best < Infinity ? best : w / 2;
  }
  // streets [{ id, st, w }], erven [poly], runs [{ pts, half }] (half = half its trench), parts [{ p, half, kind }] (manholes, kiosks).
  // → per street and side: { id, side, width, at: { manhole, kiosk }, len, bands: [{ s0, s1, pts (closed) }] }; width = the furthest reach from the boundary (at station `widest`), usual = the reach that holds for 90 % of the length
  function strips(streets, erven, runs, parts) {
    const G = new Map(), STEP = 1, key = (i, v) => i + '|' + v, near = p => { let b = null; streets.forEach((q, i) => { const r = LX().project(q.st, p[0], p[1]); if (r.d <= q.w / 2 + 1.5 && (!b || r.d - q.w / 2 < b.m)) b = { i, r, m: r.d - q.w / 2 }; }); return b; };
    const bd = new Map(), B = (i, v, c) => { const k = i + '|' + v + '|' + c; if (!bd.has(k)) bd.set(k, boundary(streets[i].st, streets[i].w, erven, Math.min(streets[i].st.len, (c + 0.5) * STEP), v)); return bd.get(k); };
    const cellsOf = (i, v) => { const k = key(i, v); if (!G.has(k)) G.set(k, { i, v, cells: new Map(), at: {} }); return G.get(k); };
    // inside another road's reserve = the junction: a run there turns or crosses, which the crossings show
    const junction = (p, i) => streets.some((q, k) => k !== i && LX().project(q.st, p[0], p[1]).d < q.w / 2 - 0.05);
    for (const r of runs) for (let j = 1; j < r.pts.length; j++) {
      const a = r.pts[j - 1], b = r.pts[j], L = dist(a, b); if (L < 0.02) continue; const n = Math.max(1, Math.ceil(L / 0.5));
      for (let k = 0; k < n; k++) {
        const p = lerp(a, b, (k + 0.5) / n), q = near(p); if (!q || junction(p, q.i)) continue;
        const t = LX().ptAt(streets[q.i].st, q.r.s, 0); if (Math.abs((b[0] - a[0]) * t[2] + (b[1] - a[1]) * t[3]) / L < 0.985) continue;      // across the road, into an erf, or a rounded corner (over 10 degrees)
        if (q.r.s < 0.01 || q.r.s > streets[q.i].st.len - 0.01) continue;                                                                      // past the road's end
        const c = Math.floor(q.r.s / STEP), reach = B(q.i, q.r.side, c) - q.r.d + r.half; if (reach <= 0) continue;
        const g = cellsOf(q.i, q.r.side); g.cells.set(c, Math.max(g.cells.get(c) || 0, reach));
      }
    }
    for (const o of parts || []) { const q = near(o.p); if (!q || junction(o.p, q.i)) continue; const g = G.get(key(q.i, q.r.side)), reach = B(q.i, q.r.side, Math.floor(q.r.s / STEP)) - q.r.d + o.half; if (g && reach > 0) g.at[o.kind] = Math.max(g.at[o.kind] || 0, up(reach)); }
    const out = [];
    for (const g of G.values()) {
      const st = streets[g.i].st, cs = [...g.cells.keys()].sort((a, b) => a - b), iv = []; for (const c of cs) { const l = iv[iv.length - 1]; if (l && c - l[1] <= 6) l[1] = c; else iv.push([c, c]); }
      const bands = [], all = []; let len = 0;
      for (const [c0, c1] of iv) {
        if (c1 - c0 < 2) continue; const W = [], hi = c => { let m = 0; for (let k = c - 3; k <= c + 3; k++) m = Math.max(m, g.cells.get(k) || 0); return m; };
        let last = 0; for (let c = c0; c <= c1; c++) { last = hi(c) || last; W.push(last); }
        const O = [], I = []; W.forEach((w, k) => { const c = c0 + k, b = B(g.i, g.v, c); for (const s of k === W.length - 1 ? [c, c + 1] : [c]) { const ss = Math.min(st.len, s * STEP); O.push(LX().ptAt(st, ss, g.v * b).slice(0, 2)); I.push(LX().ptAt(st, ss, g.v * (b - w)).slice(0, 2)); } });
        bands.push({ s0: c0 * STEP, s1: Math.min(st.len, (c1 + 1) * STEP), pts: O.concat(I.reverse()) }); len += c1 - c0 + 1; W.forEach((w, k) => all.push([w, (c0 + k) * STEP]));
      }
      if (!bands.length) continue; all.sort((a, b) => a[0] - b[0]); const mx = all[all.length - 1];
      out.push({ id: streets[g.i].id, side: g.v, usual: up(all[Math.ceil(all.length * 0.9) - 1][0]), width: up(mx[0]), widest: Math.round(mx[1]), at: g.at, len, bands });
    }
    return out;
  }

  // ── from the plan ──
  const HALF = { minisub: 1, kiosk: 0.45, manhole: 0.6 }, RUN = { service: 'LV/SL', lv: 'LV/SL', sl: 'LV/SL', mv: 'MV', fibreErf: 'FI', fibreBB: 'FI' };
  // the drawing the coordinates belong to: a shown DXF with its own origin (the one furthest from 0,0: survey coordinates are large)
  function grid() {
    if (typeof PlanDxfImport === 'undefined') return null; const o = d => Math.hypot(d.origin[0], d.origin[1]) * (d.unitM || 1);
    const d = PlanDxfImport.list().filter(q => !q.hidden && Array.isArray(q.origin) && q.unitM > 0 && q.k).sort((a, b) => o(b) - o(a))[0]; if (!d) return null;
    return { name: d.name || 'DXF drawing', at: p => { const q = PlanDxfImport.localOf(d, p.x, p.y); return [(d.origin[0] + q.x) * d.unitM, (d.origin[1] + q.y) * d.unitM]; } };
  }
  function data() {
    const pm = AppState.planMarkup, f = PlanEngine.factor(); if (!f) return null; const M = p => [p.x * f, p.y * f];
    const rs = pm.routes.filter(r => r.type === 'street' && r.points && r.points.length > 1); if (!rs.length) return null;
    const streets = rs.map(r => ({ id: r.id, r, name: PlanSides.name(r), w: PlanSides._w(r), st: CM().street(r.id, PlanLayoutUI._flat(r).map(M)) }));
    const T = typeof RoadSections !== 'undefined' ? RoadSections.std().trench : LX().TRENCH_SIZES, half = t => ((T[t] || LX().TRENCH_SIZES[t] || {}).w || 0.5) / 2;
    const runs = pm.routes.filter(r => RUN[r.type] && r.points && r.points.length > 1).map(r => ({ pts: r.points.map(M), half: half(RUN[r.type]) }));
    const parts = pm.elements.filter(e => e.type === 'kiosk' || e.type === 'manhole').map(e => ({ p: M(e), half: HALF[e.type], kind: e.type }));
    const erven = pm.elements.filter(e => e.type === 'erf' && Array.isArray(e.boundary) && e.boundary.length > 2).map(e => e.boundary.map(M));
    const S = strips(streets, erven, runs, parts), by = new Map(streets.map(q => [q.id, q])), g = grid(), seen = new Set(), X = [];
    for (const c of pm.crossings || []) {
      if (!c.p1 || !c.p2 || seen.has(c.id)) continue; const list = PlanCrossings.members(c); list.forEach(q => seen.add(q.id));
      const m = PlanCrossings.centre(list), a = M(m.p1), b = M(m.p2), o = CM().over(a, b, streets.map(q => q.st)), q = o && by.get(o.st.id), n160 = list.filter(z => String(z.size) === '160').length, n110 = list.length - n160;
      X.push({ ids: list.map(z => z.id), ref: PlanCrossings.label(list[0]), street: q ? q.name : 'Not over a road', si: q ? streets.indexOf(q) : 1e6, s: o ? o.s : 0, p1: m.p1, p2: m.p2, len: dist(a, b), xy: g ? [g.at(m.p1), g.at(m.p2)] : null,
        ducts: [n110 && `${n110} x 110 mm`, n160 && `${n160} x 160 mm`].filter(Boolean).join(' + '), ok: list.every(z => z.posOk) });
    }
    X.sort((p, q) => p.si - q.si || p.s - q.s);
    const sv = PlanLayoutUI.cfg().sides, rows = streets.map(q => { const o = sv[q.id] || {}, cv = PlanSides.civOf(q.id), L = S.filter(z => z.id === q.id);
      const civ = Object.entries(PlanSides.SVC).filter(([k]) => PlanSides._sv(o, k) != null).map(([k, t]) => `${t}: ${PlanSides._sv(o, k) === 0 ? 'under the road' : PlanSides.word(q.r, PlanSides._sv(o, k))}`);
      if (!civ.length && cv.v) civ.push(`Civil services: ${PlanSides.word(q.r, cv.v)}`);
      return { id: q.id, name: q.name, w: q.w, sides: L.map(z => ({ side: z.side, word: PlanSides.word(q.r, z.side), width: z.width, usual: z.usual, widest: z.widest, len: z.len, at: z.at, civil: cv.v === z.side })).sort((a, b) => a.civil - b.civil || b.len - a.len), civ, both: cv.both, n: X.filter(x => x.street === q.name).length }; });
    return { f, streets, rows, strips: S, X, grid: g };
  }
  const has = () => { const pm = AppState.planMarkup; return !!(pm && PlanEngine.factor() && (pm.routes || []).some(r => r.type === 'street') && ((pm.crossings || []).length || (pm.routes || []).some(r => RUN[r.type]))); };

  // ── DXF: closed strips and one line per crossing, in plan px ──
  function dxf() {
    const D = has() ? data() : null; if (!D) return { strips: [], crossings: [] }; const P = p => [p[0] / D.f, p[1] / D.f], nm = new Map(D.rows.map(r => [r.id, r]));
    return { strips: D.strips.flatMap(s => s.bands.map((b, i) => ({ pts: b.pts.map(P), closed: true, color: '#15803d', label: i ? '' : `Electrical strip ${s.usual.toFixed(2)} m${s.width > s.usual + 0.049 ? ` (widest ${s.width.toFixed(2)} m)` : ''}, ${(nm.get(s.id) || {}).name || ''}` }))),
      crossings: D.X.map(x => ({ pts: [[x.p1.x, x.p1.y], [x.p2.x, x.p2.y]], closed: false, color: x.ok ? OK : '#c2410c', label: `${x.ref} ${x.ducts}, position ${x.ok ? 'confirmed' : 'to be confirmed'}` })) };
  }

  // ── the PDF: a plan (A3), then the tables ──
  const NOTE = 'Not checked against any pipe. The electrical services were laid out from the sides given for the civil services, not from pipe positions.';
  // what the sheet may say about clearance: only the pipes that were given, and what was not measured
  const known = () => (typeof CivilPipes !== 'undefined' ? CivilPipes.result() : null);
  const note = () => { const R = known(); return R ? `Measured in plan against ${R.n} known pipe lines only, least clearance ${R.clear} m: ${R.clashes.length} place${R.clashes.length === 1 ? '' : 's'} closer. Pipes not on those layers and all levels are not checked.` : NOTE; };
  async function pdf(ctx) {
    const V = Deliverables, D = data(); if (!D) return null; const L = SheetPrint.layout({ paper: 'a3', landscape: true, titleBlock: 'formal' }), A = { x: L.draw.x, y: L.draw.y, w: L.draw.w - V.LEGEND_MM - 3, h: L.draw.h }, dpmm = ctx.dpi / 25.4;
    if (!(await V._backgrounds())) ctx.warn('A background drawing did not load, so the civil coordination plan shows the design without it.');
    await VectorPDF.ensure();
    const all = D.streets.flatMap(q => q.st.pts).concat(D.strips.flatMap(s => s.bands.flatMap(b => b.pts)), D.X.flatMap(x => [x.p1, x.p2].map(p => [p.x * D.f, p.y * D.f]))), xs = all.map(p => p[0]), ys = all.map(p => p[1]), PAD = 6;
    const x0 = Math.min(...xs) - PAD, x1 = Math.max(...xs) + PAD, y0 = Math.min(...ys) - PAD, y1 = Math.max(...ys) + PAD, ww = x1 - x0, wh = y1 - y0, fit = V.scaleFor(ww, wh, A.w, A.h), cut = fit > MAX_SCALE, N = cut ? MAX_SCALE : fit, mm = D.f * 1000 / N;
    const out = [], shots = [], pm = AppState.planMarkup, keep = { e: pm.elements, r: pm.routes, t: pm.trenches, m: pm.measurements, x: pm.texts, c: pm.crossings }, SHOW = new Set(['erf', 'kiosk', 'manhole', 'minisub', 'rmu', 'substation']);
    const legend = [{ line: '#15803d', text: 'Electrical strip, from the erf boundary' }, { line: OK, text: 'Road crossing, position confirmed' }, { line: '#c2410c', text: 'Road crossing, position to be confirmed' }]; if (known() && known().clashes.length) legend.push({ line: '#dc2626', text: `Closer than ${known().clear} m to a known pipe`, n: known().clashes.length });
    for (const t of ['kiosk', 'manhole', 'minisub', 'rmu', 'substation']) { const E = pm.elements.filter(e => e.type === t); if (E.length) legend.push({ el: E[0], pic: V._symbol(E[0]), text: (PLAN_DEFS.element(t) || {}).name || t, n: E.length }); }
    // no await in here: the plan is drawn without its cables, then given back
    try {
      pm.elements = keep.e.filter(e => SHOW.has(e.type)).map(e => (e.type === 'erf' ? e : Object.assign({}, e, { name: '' }))); pm.routes = keep.r.filter(r => r.type === 'street'); pm.trenches = []; pm.measurements = []; pm.texts = []; pm.crossings = [];
      for (const part of cut ? V.partsOf(ww, wh, N, A.w, A.h) : [{ cols: 1, rows: 1, col: 0, row: 0, x: 0, y: 0 }]) {
        const cx = (x0 + x1) / 2 / D.f + part.x / mm, cy = (y0 + y1) / 2 / D.f + part.y / mm, r = { minX: cx - A.w / mm / 2, maxX: cx + A.w / mm / 2, minY: cy - A.h / mm / 2, maxY: cy + A.h / mm / 2 }, cv = document.createElement('canvas');
        cv.width = Math.round(A.w * dpmm); cv.height = Math.round(A.h * dpmm); const g = cv.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height);
        PlanEngine.renderExport(g, r, mm * dpmm, { px: ctx.dpi / 127, clean: true }); draw(g, D, p => [(p[0] / D.f - r.minX) * mm * dpmm, (p[1] / D.f - r.minY) * mm * dpmm], dpmm);
        shots.push({ N, part, img: cv.toDataURL('image/jpeg', 0.88), legend });
      }
    } finally { pm.elements = keep.e; pm.routes = keep.r; pm.trenches = keep.t; pm.measurements = keep.m; pm.texts = keep.x; pm.crossings = keep.c; PlanEngine.requestDraw({ bg: true, fg: true }); }
    const d = AppState.projectDetails || {}, revs = V.cfg().revisions, last = revs[revs.length - 1], info = { project: AppState.projectName || 'Untitled Project', details: d, total: shots.length, rev: (last && last.rev) || d.revisionNumber || '', revisions: revs, date: d.date || V.today() };
    for (let i = 0; i < shots.length; i++) {
      const s = shots[i], doc = new window.jspdf.jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a3', compress: true }); VectorPDF.registerFonts(doc);
      const no = `${d.projectNumber || 'DWG'}-E-CIV-01${shots.length > 1 ? '-' + (i + 1) : ''}`, title = `Civil coordination${shots.length > 1 ? `, part ${i + 1} of ${shots.length}` : ''}`, svg = SheetPrint._svgRoot(L);
      svg.innerHTML = SheetPrint._frameSVG(L) + SheetPrint._titleBlockSVG(L, { titleBlock: 'formal', paper: 'a3', landscape: true }, { title, sub: `Scale 1:${s.N} on A3`, no: i + 1, dwgNo: no, scale: `1:${s.N}` }, info);
      await VectorPDF.draw(doc, svg, L.pw, L.ph); doc.addImage(s.img, 'JPEG', A.x, A.y, A.w, A.h); V._legendOn(doc, A.x + A.w + 3, A.y, s);
      doc.setTextColor(179, 38, 30); doc.setFont('helvetica', 'bold'); doc.setFontSize(8); doc.text(doc.splitTextToSize(V.t(note()), V.LEGEND_MM - 8), A.x + A.w + 7, A.y + A.h - 22); doc.setTextColor(27, 31, 36);
      out.push({ title: `${title} (${no})`, blob: doc.output('blob') });
    }
    out.push({ title: 'Civil coordination: strips and crossings', blob: tables(D) }); return out;
  }
  function draw(g, D, W, k) {                                         // k = canvas px per mm on paper
    g.save(); g.setTransform(1, 0, 0, 1, 0, 0); g.lineJoin = 'round';
    for (const s of D.strips) for (const b of s.bands) { g.beginPath(); b.pts.forEach((p, i) => { const q = W(p); if (i) g.lineTo(q[0], q[1]); else g.moveTo(q[0], q[1]); }); g.closePath(); g.fillStyle = 'rgba(21,128,61,.28)'; g.fill(); g.strokeStyle = '#15803d'; g.lineWidth = 0.18 * k; g.stroke(); }
    const K = known(); if (K) { g.strokeStyle = '#dc2626'; g.lineWidth = 0.35 * k; for (const z of K.clashes) { const q = W(z.p); g.beginPath(); g.arc(q[0], q[1], 1.6 * k, 0, 6.2832); g.stroke(); } }
    const F = D.f, H = 1.9 * k, used = []; g.font = `bold ${H}px Helvetica, Arial, sans-serif`; g.textBaseline = 'middle'; g.textAlign = 'center';
    const L = D.X.map(x => ({ x, a: W([x.p1.x * F, x.p1.y * F]), b: W([x.p2.x * F, x.p2.y * F]), c: x.ok ? OK : '#c2410c' }));
    for (const q of L) { g.strokeStyle = q.c; g.lineWidth = 0.5 * k; g.beginPath(); g.moveTo(...q.a); g.lineTo(...q.b); g.stroke(); }
    for (const q of L) {                                               // its number: on the crossing, else the nearest free place along it
      const w = g.measureText(q.x.ref).width / 2 + 0.5 * k, h = H / 2 + 0.35 * k, hit = p => used.some(u => Math.abs(u[0] - p[0]) < u[2] + w && Math.abs(u[1] - p[1]) < u[3] + h); let p = null;
      for (const t of [0.5, 0.35, 0.65, 0.2, 0.8, 0, 1, -0.2, 1.2, -0.4, 1.4]) { const z = lerp(q.a, q.b, t); if (!hit(z)) { p = z; break; } } p = p || lerp(q.a, q.b, 0.5); used.push([p[0], p[1], w, h]);
      g.fillStyle = '#fff'; g.fillRect(p[0] - w, p[1] - h, 2 * w, 2 * h); g.strokeStyle = q.c; g.lineWidth = 0.15 * k; g.strokeRect(p[0] - w, p[1] - h, 2 * w, 2 * h); g.fillStyle = q.c; g.fillText(q.x.ref, p[0], p[1]);
    }
    g.restore();
  }
  function tables(D) {
    const V = Deliverables, doc = V._doc(true), m2 = v => v.toFixed(2), nOk = D.X.filter(x => x.ok).length; V._head(doc, 'Civil coordination');
    doc.setFontSize(9); doc.setTextColor(179, 38, 30); doc.text(V.t(note()), 14, 34); doc.setTextColor(0, 0, 0);
    const b = D.rows.flatMap(r => (r.sides.length ? r.sides : [null]).map((s, i) => [i ? '' : r.name, i ? '' : m2(r.w), s ? s.word + (s.civil ? ' (civil side)' : '') : 'None', s ? `0 to ${m2(s.usual)}` : '-', s ? (s.width > s.usual + 0.049 ? `${m2(s.width)}, ${s.widest} m from road start` : m2(s.width)) : '-', s && s.at.manhole ? m2(s.at.manhole) : '-', s && s.at.kiosk ? m2(s.at.kiosk) : '-', s ? String(Math.round(s.len)) : '-', i ? '' : (r.civ.join('; ') || 'Not known') + (r.both ? '. Services on both sides: please confirm the strip is clear.' : '')]));
    let y = V._tbl(doc, 40, ['Road', 'Reserve (m)', 'Side', 'Electrical strip from the erf boundary, 90 % of the length (m)', 'Widest place (m)', 'At a manhole (m)', 'At a kiosk (m)', 'Length (m)', 'Civil services, as given to us'], b, { columnStyles: { 0: { cellWidth: 40 }, 8: { cellWidth: 66 } } });
    y += 6; doc.setFontSize(9); const T = doc.splitTextToSize(V.t(`Please keep pipes, manholes and connections out of the strip, or tell us where that is not possible. ${D.X.length} road crossing${D.X.length === 1 ? '' : 's'}: ${nOk} confirmed, ${D.X.length - nOk} to be confirmed. ` + (D.grid ? `Coordinates are X and Y of the drawing "${D.grid.name}", in metres, at the two ends of each crossing's centre line.` : 'The plan has no drawing with coordinates, so crossings are given by their distance along the road only.')), 265);
    if (y > 175) { doc.addPage(); y = 20; } doc.text(T, 14, y); y += T.length * 4.2 + 2;
    const c = p => (p ? [p[0].toFixed(2), p[1].toFixed(2)] : ['-', '-']);
    if (D.X.length) V._tbl(doc, y, ['Crossing', 'Road', 'From road start (m)', 'End 1 X', 'End 1 Y', 'End 2 X', 'End 2 Y', 'Length (m)', 'Ducts', 'Position'], D.X.map(x => [x.ref, x.street, x.s.toFixed(1), ...c(x.xy && x.xy[0]), ...c(x.xy && x.xy[1]), x.len.toFixed(1), x.ducts, x.ok ? 'Confirmed' : 'To be confirmed']), { rowPageBreak: 'avoid' });
    const K = known(); if (K) {
      doc.addPage(); V._head(doc, 'Clearance to known pipes'); doc.setFontSize(9); doc.text(doc.splitTextToSize(V.t(note()), 265), 14, 34); const cc = p => { const e = D.grid && D.grid.at({ x: p[0] / D.f, y: p[1] / D.f }); return e ? [e[0].toFixed(2), e[1].toFixed(2)] : ['-', '-']; };
      const row = z => [z.road, z.s == null ? '-' : String(z.s), CivilPipes.NAME[z.svc], ...cc(z.p)];
      let yy = V._tbl(doc, 44, ['Closer than the clearance: road', 'From road start (m)', 'Pipe', 'X', 'Y', 'Distance (m)', 'Along (m)', 'What'], K.clashes.length ? K.clashes.map(z => [...row(z), z.d.toFixed(2), z.len >= 0.3 ? z.len.toFixed(1) : '-', CivilPipes.what(z)]) : [['None', '', '', '', '', '', '', '']]);
      if (K.over.length) { if (yy > 170) { doc.addPage(); yy = 14; } V._tbl(doc, yy + 8, ['Cables cross over a pipe, level not checked: road', 'From road start (m)', 'Pipe', 'X', 'Y', 'Cables and ducts'], K.over.map(z => [...row(z), String(z.ids.length)])); }
    }
    return doc.output('blob');
  }
  return { boundary, strips, grid, data, has, dxf, pdf, tables, NOTE };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = CivilSheet;
