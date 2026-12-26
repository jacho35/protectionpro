/* ProtectionPro — Known civil pipes and the clearance to them (Plan).
 *
 * Pipes are known only where somebody gave them: the DXF layers ticked under Road sides, and lines drawn as "Civil pipe". The project sets
 * the least clearance (1 m to start with). Every cable, duct, manhole, kiosk, pole and mini-sub on the plan is measured against them, in
 * plan view, from the cable's line (a part's edge) to the pipe's line, less half the pipe's diameter where that is given.
 * A cable that crosses over a pipe at 30 degrees or more is not a clash: it is listed as a crossing whose levels are not checked.
 * With no pipe given, nothing is said to be clear.
 *
 * The geometry is pure and in metres (tests: testing/unit/civilpipes.test.js).
 */
const CivilPipes = (() => {
  const dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]), lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  const segD = (p, a, b) => { const dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy || 1e-12, t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L2)); return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy); };
  const cut = (a, b, c, d) => { const r = (b[0] - a[0]) * (d[1] - c[1]) - (b[1] - a[1]) * (d[0] - c[0]); if (Math.abs(r) < 1e-12) return null; const t = ((c[0] - a[0]) * (d[1] - c[1]) - (c[1] - a[1]) * (d[0] - c[0])) / r, u = ((c[0] - a[0]) * (b[1] - a[1]) - (c[1] - a[1]) * (b[0] - a[0])) / r; return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? { p: lerp(a, b, t), sin: Math.abs(r) / ((dist(a, b) * dist(c, d)) || 1e-12) } : null; };
  const CELL = 5, MIN_SIN = 0.5;                                        // 30 degrees
  // pipes [{ svc, pts, od }] → a grid of their segments
  function index(pipes) {
    const G = new Map(), segs = []; pipes.forEach((q, n) => { for (let i = 1; i < q.pts.length; i++) { const a = q.pts[i - 1], b = q.pts[i]; if (dist(a, b) < 1e-6) continue; const s = { a, b, svc: q.svc, r: (q.od || 0) / 2, n }; segs.push(s);
      const L = dist(a, b), k = Math.ceil(L / (CELL / 2)) || 1, seen = new Set(); for (let j = 0; j <= k; j++) { const p = lerp(a, b, j / k), c = Math.floor(p[0] / CELL) + ',' + Math.floor(p[1] / CELL); if (!seen.has(c)) { seen.add(c); if (!G.has(c)) G.set(c, []); G.get(c).push(s); } } } });
    return { G, segs, n: pipes.length };
  }
  const nearSegs = (X, p) => { const o = new Set(), i = Math.floor(p[0] / CELL), j = Math.floor(p[1] / CELL); for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (const s of X.G.get((i + a) + ',' + (j + b)) || []) o.add(s); return o; };
  // items [{ id, kind, pts } | { id, kind, p, half }] → { bad: [{ id, kind, svc, d, p, w }], over: [{ id, svc, p }] }; w = the length a sample stands for
  function measure(X, items, clr) {
    const bad = [], over = [], STEP = 0.25;
    for (const it of items) {
      if (it.p) { const m = {}; for (const s of nearSegs(X, it.p)) { const d = segD(it.p, s.a, s.b) - s.r - (it.half || 0); if (d < clr - 1e-6 && !(m[s.svc] <= d)) m[s.svc] = d; } for (const k in m) bad.push({ id: it.id, kind: it.kind, svc: k, d: Math.max(0, m[k]), p: it.p, w: 0 }); continue; }
      const cuts = []; for (let i = 1; i < it.pts.length; i++) { const a = it.pts[i - 1], b = it.pts[i], n = Math.max(1, Math.ceil(dist(a, b) / CELL)), S = new Set(); for (let k = 0; k <= n; k++) for (const s of nearSegs(X, lerp(a, b, k / n))) S.add(s); for (const s of S) { const c = cut(a, b, s.a, s.b); if (c && c.sin >= MIN_SIN - 1e-9) { cuts.push(Object.assign(c, { n: s.n, r: s.r })); over.push({ id: it.id, svc: s.svc, p: c.p }); } } }
      for (let i = 1; i < it.pts.length; i++) { const a = it.pts[i - 1], b = it.pts[i], L = dist(a, b); if (L < 1e-6) continue; const n = Math.max(1, Math.ceil(L / STEP));
        for (let k = 0; k < n; k++) { const p = lerp(a, b, (k + 0.5) / n), m = {};
          for (const s of nearSegs(X, p)) { const d = segD(p, s.a, s.b) - s.r; if (d >= clr - 1e-6 || m[s.svc] <= d) continue; if (cuts.some(c => c.n === s.n && dist(c.p, p) <= (clr + s.r) / c.sin + 0.1)) continue; m[s.svc] = d; }     // on its way over that same pipe
          for (const q in m) bad.push({ id: it.id, kind: it.kind, svc: q, d: Math.max(0, m[q]), p, w: L / n }); } }
    }
    return { bad, over };
  }
  // places: what lies together (same service, 1.5 m apart) is one. → [{ svc, d (least), p (there), len (longest run in it), ids, kinds }]
  function places(list, minLen) {
    const C = 1.5, by = new Map(); list.forEach(b => { const k = b.svc + '|' + Math.floor(b.p[0] / C) + '|' + Math.floor(b.p[1] / C); if (!by.has(k)) by.set(k, []); by.get(k).push(b); });
    const seen = new Set(), out = []; for (const k0 of by.keys()) { if (seen.has(k0)) continue; const st = [k0], all = []; seen.add(k0);
      while (st.length) { const k = st.pop(), [v, i, j] = k.split('|'); all.push(...by.get(k)); for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) { const q = v + '|' + (+i + a) + '|' + (+j + b); if (by.has(q) && !seen.has(q)) { seen.add(q); st.push(q); } } }
      const m = all.reduce((x, y) => ((y.d || 0) < (x.d || 0) ? y : x)), L = new Map(); all.forEach(b => L.set(b.id, (L.get(b.id) || 0) + (b.w || 0))); const len = Math.max(...L.values()), part = all.some(b => b.w === 0);
      if (len < (minLen || 0) && !part) continue; out.push({ svc: all[0].svc, d: m.d, p: m.p, len, ids: [...L.keys()], kinds: [...new Set(all.map(b => b.kind))], pts: all.map(b => b.p) }); }
    return out.sort((a, b) => a.d - b.d || b.len - a.len);
  }

  // ── on the plan ──
  const NAME = { w: 'water', s: 'sewer', d: 'stormwater', o: 'civil' }, RUN = { service: 'service cable', lv: 'LV cable', sl: 'street light cable', mv: 'MV cable', fibreErf: 'fibre duct', fibreBB: 'fibre duct' };
  const PART = { kiosk: 0.45, manhole: 0.6, minisub: 1, pole: 0.15, rmu: 0.6 };
  const pm = () => AppState.planMarkup;
  function cfg() { const s = pm().settings, c = s.civilPipes && typeof s.civilPipes === 'object' ? s.civilPipes : (s.civilPipes = {}); const n = parseFloat(c.clear); c.clear = Number.isFinite(n) && n >= 0.1 && n <= 10 ? n : 1; if (!c.layers || typeof c.layers !== 'object') c.layers = {}; return c; }
  function pipes() {
    const f = PlanEngine.factor(), c = cfg(), out = [], miss = []; if (!f) return { list: out, miss };
    const want = new Set(Object.keys(c.layers)), found = new Set();
    if (want.size && typeof PlanDxfImport !== 'undefined') for (const d of PlanDxfImport.list()) { const data = PlanDxfImport.dataOf(d); if (!data) { if (!d.hidden) miss.push(d.name || 'a drawing'); continue; }
      for (const r of data.entities || []) { if (!want.has(r.l) || !(r.t === 'l' || (r.t === 'p' && r.g !== 'HATCH'))) continue; const P = []; for (let i = 0; i + 1 < r.p.length; i += 2) { const w = PlanDxfImport.worldOf(d, r.p[i], r.p[i + 1]); P.push([w.x * f, w.y * f]); }
        let L = 0; for (let i = 1; i < P.length; i++) L += dist(P[i - 1], P[i]); if (P.length < 2 || L < 1) continue; found.add(r.l); out.push({ svc: c.layers[r.l], pts: P, od: 0 }); } }     // under 1 m: a symbol, not a pipe
    for (const l of want) if (!found.has(l)) miss.push(l);
    for (const r of pm().routes) if (r.type === 'pipe' && r.points && r.points.length > 1) out.push({ svc: NAME[(r.props || {}).svc] ? r.props.svc : 'o', pts: r.points.map(p => [p.x * f, p.y * f]), od: Math.max(0, parseFloat((r.props || {}).od) || 0) / 1000 });
    return { list: out, miss };
  }
  function items() {
    const f = PlanEngine.factor(), M = p => [p.x * f, p.y * f], out = [];
    for (const r of pm().routes) if (RUN[r.type] && r.points && r.points.length > 1) out.push({ id: r.id, kind: RUN[r.type], pts: r.points.map(M) });
    for (const c of pm().crossings || []) if (c.p1 && c.p2) out.push({ id: c.id, kind: 'crossing duct', pts: [M(c.p1), M(c.p2)] });
    for (const e of pm().elements) if (PART[e.type]) out.push({ id: e.id, kind: ((PLAN_DEFS.element(e.type) || {}).name || e.type).toLowerCase(), p: M(e), half: PART[e.type] });
    return out;
  }
  const has = () => Object.keys(cfg().layers).length > 0 || pm().routes.some(r => r.type === 'pipe');
  let _c = null;
  const sig = () => { let h = 7; const add = v => { h = (h * 31 + Math.round(v * 100)) | 0; }; for (const r of pm().routes) for (const p of r.points || []) { add(p.x); add(p.y); } for (const c of pm().crossings || []) if (c.p1 && c.p2) { add(c.p1.x); add(c.p1.y); add(c.p2.x); add(c.p2.y); } for (const e of pm().elements) { add(e.x); add(e.y); }
    const D = typeof PlanDxfImport !== 'undefined' ? PlanDxfImport.list().map(d => [d.id, d.offX, d.offY, d.rotation, d.scaleAdj, !!PlanDxfImport.dataOf(d)]) : []; return JSON.stringify([h, pm().routes.length, pm().elements.length, pm().routes.filter(r => r.type === 'pipe').map(r => r.props), cfg().clear, cfg().layers, PlanEngine.factor(), pm().activeFloorId, D]); };
  // the check of the whole plan, kept until something on it changes. null = no pipe is known
  function result() {
    if (!pm() || !PlanEngine.factor() || !has()) return null; const k = sig(); if (_c && _c.k === k) return _c.r;
    const P = pipes(), X = index(P.list), m = measure(X, items(), cfg().clear), S = streets(), at = p => { let b = null; for (const s of S) { const q = PlanLayout.project(s.st, p[0], p[1]); if (!b || q.d < b.d) b = { d: q.d, s, q }; } return b && b.d < 25 ? { road: b.s.name, s: Math.round(b.q.s) } : { road: 'Away from the roads', s: null }; };
    const tag = z => Object.assign(z, at(z.p)), r = { n: P.list.length, miss: P.miss, clear: cfg().clear, clashes: places(m.bad, 0.3).map(tag), over: places(m.over.map(o => Object.assign({ d: 0, w: 1 }, o)), 0).map(tag), X }; _c = { k, r }; return r;
  }
  const streets = () => { const f = PlanEngine.factor(); return pm().routes.filter(r => r.type === 'street' && r.points && r.points.length > 1).map(r => ({ name: PlanSides.name(r), st: PlanCrossMove.street(r.id, PlanLayoutUI._flat(r).map(p => [p.x * f, p.y * f])) })); };
  const what = z => { const n = z.ids.length, k = z.kinds; return `${n} ${k.length === 1 ? k[0] + (n === 1 ? '' : 's') : 'items (' + k.join(', ') + ')'}`; };
  const text = z => `${z.road}${z.s != null ? `, ${z.s} m from its start` : ''}: ${what(z)} ${z.d < 0.005 ? 'on' : z.d.toFixed(2) + ' m from'} a ${NAME[z.svc]} pipe${z.len >= 0.3 ? `, over ${z.len.toFixed(1)} m` : ''}. The least clearance is ${cfg().clear} m.`;
  function show(z) { const f = PlanEngine.factor(); if (window.switchWorkspace) window.switchWorkspace('plan'); PlanEngine.zoomToPoints([[-9, -9], [9, 9]].map(d => ({ x: (z.p[0] + d[0]) / f, y: (z.p[1] + d[1]) / f }))); const ids = z.ids.filter(i => PlanMarkup.findEntityById(i)); if (ids.length) PlanMarkup.setSelection(ids); PlanEngine.requestDraw({ fg: true }); }

  // ── a crossing moved to the nearest place where it is clear ──
  const groups = () => { const seen = new Set(), o = []; for (const c of pm().crossings || []) { if (seen.has(c.id)) continue; const g = PlanCrossings.members(c); g.forEach(q => seen.add(q.id)); o.push(g); } return o; };
  // { ds, before, after } (metres of clash) without changing the plan; null = no clash at it, or it is not over a road. Ducts and the runs through it are measured
  function seek(g, X, reach) {
    const D = PlanCrossMove.begin(g); if (!D) return null; const f = D.f, clr = cfg().clear, duct = new Set(g.map(c => c.id));
    const score = () => { const M = p => [p.x * f, p.y * f], I = g.map(c => ({ id: c.id, kind: 'd', pts: [M(c.p1), M(c.p2)] })).concat(D.runs.map(q => ({ id: q.r.id, kind: 'r', pts: q.r.points.map(M) }))), m = measure(X, I, clr).bad; let a = 0, b = 0; for (const z of m) if (duct.has(z.id)) a += z.w; else b += z.w; return { duct: a, all: a + b }; };
    const s0 = score(); if (s0.duct < 0.3) { PlanCrossMove.set(D, 0); return null; }
    // the least total clash wins, ducts and the runs through them together (a clear duct whose cables then follow a main is no gain); a metre
    // of duct counts double (it is dug in the road) and a longer slide has to earn itself
    const cost = (q, ds) => q.all + q.duct + 0.1 * Math.abs(ds); let best = { ds: 0, s: s0, c: cost(s0, 0) };
    for (let k = 1; k <= (reach || 10) * 4; k++) for (const ds of [k / 4, -k / 4]) { if (D.X.s + ds < 1 || D.X.s + ds > D.X.st.len - 1) continue; PlanCrossMove.set(D, ds); if (D.bad) continue; const C = D.ducts.map(d => d.q), mid = [(C[0].p1.x + C[0].p2.x) / 2 * f, (C[0].p1.y + C[0].p2.y) / 2 * f];
      if (D.others.some(o => segD(mid, o[0], o[1]) < 1)) continue; const q = score(), c = cost(q, ds); if (c < best.c - 0.05) best = { ds, s: q, c }; }
    PlanCrossMove.set(D, 0); return { ds: best.ds, before: s0.duct, after: best.s.duct, all0: s0.all, all: best.s.all };
  }
  function clearAll(only) {
    const R = result(); if (!R) return null; const o = { moved: 0, left: [], held: 0 };
    for (const g of only ? [only] : groups()) { const q = seek(g, R.X); if (!q) continue; if (g.some(c => c.posOk)) { o.held++; continue; }
      if (q.ds) { const D = PlanCrossMove.begin(g); PlanCrossMove.set(D, q.ds); if (PlanCrossMove.end(D).moved) o.moved++; } if (q.after >= 0.3) o.left.push(PlanCrossings.label(g[0])); }
    if (o.moved) { PlanMarkup.snapshot(); PlanMarkup.markDirty(); } PlanMarkup.refreshProps(); PlanEngine.requestDraw({ fg: true });
    UI.toast(`${o.moved ? `${o.moved} crossing${o.moved === 1 ? '' : 's'} moved with ${o.moved === 1 ? 'its' : 'their'} cables. Ctrl+Z undoes it.` : 'No crossing was moved.'}${o.left.length ? ` No clear place within 10 m for ${o.left.slice(0, 6).join(', ')}${o.left.length > 6 ? ` and ${o.left.length - 6} more` : ''}.` : ''}${o.held ? ` ${o.held} confirmed crossing${o.held === 1 ? '' : 's'} left where ${o.held === 1 ? 'it is' : 'they are'}.` : ''}`, o.left.length || o.held ? 'warn' : 'success', 8000); return o;
  }

  // ── the panel (Auto layout › Road sides) ──
  function html() {
    const c = cfg(), R = result(), L = Object.entries(c.layers), sel = (l, v) => `<select data-cp-svc="${escHtml(l)}" aria-label="Service on layer ${escHtml(l)}" style="font-size:12px">${Object.entries(NAME).map(([k, n]) => `<option value="${escHtml(k)}"${v === k ? ' selected' : ''}>${escHtml(n)}</option>`).join('')}</select>`;
    const nx = R ? R.clashes.filter(z => z.kinds.includes('crossing duct')).length : 0;
    return `<div data-cp style="border-top:1px solid var(--border,#ddd);margin-top:6px;padding-top:6px;display:flex;flex-direction:column;gap:5px;font-size:12px"><b style="font-size:13px">Known pipes</b>
      <label style="display:flex;gap:6px;align-items:center">Least clearance to civil services <input type="number" min="0.1" max="10" step="0.1" value="${escHtml(c.clear)}" data-cp-clear style="width:60px"> m</label>
      ${L.map(([l, v]) => `<div style="display:flex;gap:6px;align-items:center"><span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis">${escHtml(l)}</span>${sel(l, v)}<button type="button" class="plan-btn" data-cp-rm="${escHtml(l)}" aria-label="Stop checking against ${escHtml(l)}">×</button></div>`).join('')}
      ${R ? `<div>${R.n} pipe line${R.n === 1 ? '' : 's'}. <b style="color:${R.clashes.length ? '#b91c1c' : '#15803d'}">${R.clashes.length ? `${R.clashes.length} place${R.clashes.length === 1 ? '' : 's'} closer than ${escHtml(R.clear)} m` : `Nothing closer than ${escHtml(R.clear)} m to these pipes`}</b>. ${R.over.length} place${R.over.length === 1 ? '' : 's'} where a cable crosses over a pipe: levels not checked.${R.miss.length ? ` <span style="color:#b45309">Not read: ${escHtml(R.miss.join(', '))}.</span>` : ''}</div>
      <div style="max-height:170px;overflow:auto">${R.clashes.slice(0, 60).map((z, i) => `<button type="button" class="plan-btn" data-cp-go="${i}" style="display:block;width:100%;text-align:left;white-space:normal;margin-bottom:2px">${escHtml(z.road)}${z.s != null ? ' · ' + escHtml(z.s) + ' m' : ''} · ${escHtml(NAME[z.svc])} · <b>${escHtml(z.d.toFixed(2))} m</b> · ${escHtml(what(z))}</button>`).join('')}</div>
      ${nx ? '<button type="button" class="plan-btn" data-cp-clearall style="font-weight:600">Move clashing crossings clear</button>' : ''}` : '<div style="color:var(--text-muted)">No pipe is known, so no clearance is checked. Use <i>Civil side from drawing</i> and press <i>Check against these pipes</i>, or draw a <i>Civil pipe</i> (Roads, trenches and crossings).</div>'}</div>`;
  }
  // the ticked layers of "Civil side from drawing" become known pipes
  function useLayers(set) { const c = cfg(); for (const l of set) c.layers[l] = PlanSides.svcOf(l) || 'o'; changed(); const R = result(); UI.toast(R ? `Checking against ${R.n} pipe lines: ${R.clashes.length} place${R.clashes.length === 1 ? '' : 's'} closer than ${R.clear} m.` : 'No pipe found on those layers.', R && R.clashes.length ? 'warn' : 'info', 6000); }
  function changed() { PlanMarkup.markDirty(); PlanMarkup.refreshProps(); PlanEngine.requestDraw({ fg: true }); }
  function draw(ctx, z) {
    if (typeof pm !== 'function' || !pm() || PlanMarkup.context !== 'plan' || !has()) return; const R = result(); if (!R || !R.clashes.length) return; const f = PlanEngine.factor(), r = Math.max(0.35 / f, 3 / z);
    ctx.save(); ctx.fillStyle = 'rgba(220,38,38,.45)'; for (const c of R.clashes) { let last = null; for (const p of c.pts) { if (last && dist(last, p) < 0.4) continue; last = p; ctx.beginPath(); ctx.arc(p[0] / f, p[1] / f, r, 0, 6.2832); ctx.fill(); } } ctx.restore();
  }
  let bound = false;
  function init() {
    if (bound || typeof document === 'undefined') return; bound = true;
    document.addEventListener('change', e => { const d = e.target.dataset || {}; if (d.cpClear != null) { const n = parseFloat(e.target.value); if (n >= 0.1 && n <= 10) cfg().clear = Math.round(n * 100) / 100; changed(); } else if (d.cpSvc != null) { cfg().layers[d.cpSvc] = e.target.value; changed(); } });
    document.addEventListener('click', e => { const b = e.target.closest('[data-cp-rm],[data-cp-go],[data-cp-clearall],[data-cp-use],[data-cp-one]'); if (!b) return; const d = b.dataset;
      if (d.cpRm != null) { delete cfg().layers[d.cpRm]; changed(); } else if (d.cpGo != null) { const R = result(), z = R && R.clashes[+d.cpGo]; if (z) { const f = PlanEngine.factor(); PlanEngine.zoomToPoints([[-9, -9], [9, 9]].map(q => ({ x: (z.p[0] + q[0]) / f, y: (z.p[1] + q[1]) / f }))); } }
      else if (d.cpUse != null) { if (PlanSides.civDraw) useLayers(PlanSides.civDraw.layers); } else if (d.cpOne != null) { const ids = [...PlanMarkup.selectedIds], c = pm().crossings.find(x => ids.includes(x.id)); if (c) clearAll(PlanCrossings.members(c)); } else clearAll(); });
  }
  // what the selected crossing's panel says
  function crossHtml(list) { const R = result(); if (!R) return ''; const ids = new Set(list.map(c => c.id)), z = R.clashes.filter(q => q.ids.some(i => ids.has(i))); return z.length ? `<div style="color:#b91c1c;margin-top:6px">${escHtml(z.map(q => `${q.d.toFixed(2)} m from a ${NAME[q.svc]} pipe`).join('; '))}. Least clearance ${escHtml(R.clear)} m. <button type="button" class="plan-btn" data-cp-one>Move it clear</button></div>` : `<div style="color:#15803d;margin-top:6px">At least ${escHtml(R.clear)} m from the known pipes beside it. Levels where it crosses over a pipe are not checked.</div>`; }
  // for Issues
  function issues() {
    const out = [], R = result(), W = typeof Issues !== 'undefined' ? Issues.label('plan') : 'Site plan'; if (R) {
      R.clashes.forEach((z, i) => out.push({ key: `civil:${z.road}:${z.svc}:${Math.round(z.p[0])}:${Math.round(z.p[1])}`, sev: 'fail', ws: 'plan', where: W, run: () => show(z), text: text(z) }));
      if (R.over.length) out.push({ key: 'civil:levels', sev: 'warn', ws: 'plan', where: W, run: () => show(R.over[0]), text: `Cables cross over civil pipes at ${R.over.length} place${R.over.length === 1 ? '' : 's'}. The levels are not checked: get the pipe depths from the civil engineer.` });
      if (R.miss.length) out.push({ key: 'civil:miss', sev: 'warn', ws: 'plan', where: W, run: () => { if (window.switchWorkspace) window.switchWorkspace('plan'); }, text: `Known pipes that could not be read: ${R.miss.join(', ')}. Clearance to them is not checked.` });
    }
    // a layout set to keep off the civil side that still has runs along it (accepted at Create)
    for (const z of civilSide()) out.push({ key: 'civil:side:' + z.id, sev: 'warn', ws: 'plan', where: W, go: 'plan:' + z.id, text: `${z.name}: cables run along the ${z.word} side for about ${Math.round(z.len)} m, the side the civil services are on.` });
    return out;
  }
  let _s = null;
  function civilSide() {
    const L = pm().settings.layout; if (!L || !L.params || L.params.civMode !== 'keep' || typeof CivilSheet === 'undefined' || !CivilSheet.has()) return []; const k = sig() + JSON.stringify(L.sides || {}); if (_s && _s.k === k) return _s.v;
    const D = CivilSheet.data(), v = D ? D.rows.flatMap(r => r.sides.filter(s => s.civil && s.len >= 8).map(s => ({ id: r.id, name: r.name, word: s.word, len: s.len }))) : []; _s = { k, v }; return v;
  }
  return { index, measure, places, cfg, pipes, has, result, text, what, NAME, seek, clearAll, html, crossHtml, useLayers, issues, draw, init };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = CivilPipes; else CivilPipes.init();
