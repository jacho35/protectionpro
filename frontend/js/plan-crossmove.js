/* ProtectionPro — Move a road crossing with everything in it (Plan).
 *
 * Dragging a crossing slides it along its road. Only the runs that go through it are laid again: each keeps its own line along the verge
 * and its own end, and turns into the crossing at the new place. Kiosks, manholes, which erf is on which kiosk and every other run stay.
 * The trench follows at that place only: what no run uses any more goes, what a moved run now needs is added.
 * A moved crossing is kept where it is when Auto layout runs again (`fix`); `posOk` = its position is confirmed.
 *
 * The geometry is pure and in metres (tests: testing/unit/crossmove.test.js).
 */
const PlanCrossMove = (() => {
  const LX = () => typeof PlanLayout !== 'undefined' ? PlanLayout : require('./plan-layout.js');
  const dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
  const plen = P => { let l = 0; for (let i = 1; i < P.length; i++) l += dist(P[i - 1], P[i]); return l; };
  const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  const segD = (p, a, b) => { const dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy || 1e-12, t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L2)); return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy); };
  const lineD = (p, P) => { let d = Infinity; for (let i = 1; i < P.length; i++) d = Math.min(d, segD(p, P[i - 1], P[i])); return d; };
  const inter = (a, b, c, d) => { const r = (b[0] - a[0]) * (d[1] - c[1]) - (b[1] - a[1]) * (d[0] - c[0]); if (Math.abs(r) < 1e-12) return null; const t = ((c[0] - a[0]) * (d[1] - c[1]) - (c[1] - a[1]) * (d[0] - c[0])) / r, u = ((c[0] - a[0]) * (b[1] - a[1]) - (c[1] - a[1]) * (b[0] - a[0])) / r; return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? lerp(a, b, t) : null; };
  const street = (id, pts) => { const cum = [0]; for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + dist(pts[i - 1], pts[i])); return { id, pts, cum, len: cum[cum.length - 1] }; };
  // how often a run goes over any of the streets
  const hits = (P, streets) => { let n = 0; for (let i = 1; i < P.length; i++) for (const s of streets) for (let j = 1; j < s.pts.length; j++) if (inter(P[i - 1], P[i], s.pts[j - 1], s.pts[j])) n++; return n; };
  // the street a crossing's centre line [a, b] goes over: { st, s } or null
  function over(a, b, streets) {
    const m = lerp(a, b, 0.5); let best = null;
    for (const st of streets) for (let j = 1; j < st.pts.length; j++) { const p = inter(a, b, st.pts[j - 1], st.pts[j]); if (p) { const d = dist(p, m); if (!best || d < best.d) best = { st, d, s: LX().project(st, p[0], p[1]).s }; } }
    return best;
  }
  const dup = P => P.filter((p, i) => !i || dist(p, P[i - 1]) > 0.02);
  const at = (st, s, off) => LX().ptAt(st, s, off).slice(0, 2);
  const sd = (st, p) => { const r = LX().project(st, p[0], p[1]); return { s: r.s, o: r.side * r.d }; };
  // along the verge from station s0 to s1 at a signed offset
  // (at a bend: where the two verge lines meet)
  const mitre = (st, c, off) => { const p = at(st, c - 0.01, off), q = at(st, c + 0.01, off), i = st.cum.indexOf(c), v = st.pts[i], m = [(p[0] + q[0]) / 2 - v[0], (p[1] + q[1]) / 2 - v[1]], l2 = m[0] * m[0] + m[1] * m[1], k = l2 > 1e-9 ? Math.min(2, off * off / l2) : 1; return [v[0] + m[0] * k, v[1] + m[1] * k]; };
  const walk = (st, s0, s1, off) => { const S = st.cum.slice(1, -1).filter(c => c > Math.min(s0, s1) && c < Math.max(s0, s1)); if (s1 < s0) S.reverse(); return [at(st, s0, off), ...S.map(c => mitre(st, c, off)), at(st, s1, off)]; };

  // one side of a run, from the road's centre line outward, laid again for the crossing at station s1 (it was at sc)
  function side(out, st, sc, s1, endOff) {
    const S = [out[0]]; for (let i = 1; i < out.length; i++) { const n = Math.max(1, Math.ceil(dist(out[i - 1], out[i]) / 0.25)); for (let k = 1; k <= n; k++) S.push(lerp(out[i - 1], out[i], k / n)); }
    const Q = S.map(p => sd(st, p)), TURN = 2; let e = Q.findIndex(q => Math.abs(q.s - sc) >= TURN);
    // it turned along the road within the crossing's own reach (else it went straight on, into an erf or to a part there)
    if (e > 0 && Math.abs(Q[e].o) > Math.abs(endOff) + 1.5) e = -1;
    if (e > 0) {
      const off = Q[e].o, dir = Math.sign(Q[e].s - sc); let k = e;
      if ((s1 - sc) * dir > 0) { const bend = q => st.cum.slice(1, -1).some(c => Math.abs(q.s - c) <= Math.abs(off)) && Math.abs(q.o) <= Math.abs(off) * 1.6 && q.o * off > 0;
        while (k < S.length - 1 && (Q[k].s - s1) * dir < 0 && (Math.abs(Q[k + 1].o - off) <= 0.6 || bend(Q[k + 1])) && (Q[k + 1].s - Q[k].s) * dir > -0.01) k++; }
      const o1 = Math.abs(Q[k].s - s1) < 0.3 ? Q[k].o : off;
      return dup([...walk(st, s1, Q[k].s, o1), ...S.slice(k)]);
    }
    const last = Q[Q.length - 1], off = Math.abs(last.o) < Math.abs(endOff) ? last.o : endOff;
    let k = Q.findIndex(q => Math.abs(q.o) >= Math.abs(off) - 1e-6); if (k < 0) k = Q.length - 1;
    return dup([...walk(st, s1, Q[k].s, off), ...S.slice(k)]);
  }
  // drop the points that lie on a straight line (the sampling adds many)
  const thin = P => { const R = [P[0]]; for (let i = 1; i < P.length - 1; i++) if (segD(P[i], R[R.length - 1], P[i + 1]) > 0.01 || dist(P[i], R[R.length - 1]) > 40) R.push(P[i]); R.push(P[P.length - 1]); return R; };
  // the place where a run goes through the crossing: { i, p, s } (segment i-1 → i), or null. `others`: the centre lines of the other crossings
  function through(pts, X, others, tol) {
    let best = null;
    for (let i = 1; i < pts.length; i++) for (let j = 1; j < X.st.pts.length; j++) {
      const p = inter(pts[i - 1], pts[i], X.st.pts[j - 1], X.st.pts[j]); if (!p) continue;
      const d = segD(p, X.a, X.b); if (d > tol || (others || []).some(o => segD(p, o[0], o[1]) < d - 0.05)) continue;
      if (!best || d < best.d) best = { i, p, d, s: LX().project(X.st, p[0], p[1]).s };
    }
    return best;
  }
  // a run through the crossing X = { st, s, a, b } laid again for the crossing moved ds along the road; null = it does not go through it
  function relay(pts, X, ds, others, tol) {
    const h = through(pts, X, others, tol || 1.6); if (!h) return null;
    const s1 = Math.max(0, Math.min(X.st.len, h.s + ds)), A = sd(X.st, X.a).o, B = sd(X.st, X.b).o;
    const back = [h.p, ...pts.slice(0, h.i).reverse()], fwd = [h.p, ...pts.slice(h.i)], sg = P => { for (const p of P) { const o = sd(X.st, p).o; if (Math.abs(o) > 0.3) return Math.sign(o); } return 0; };
    const endOff = P => (Math.sign(A) === sg(P) ? A : B);
    const L = side(back, X.st, h.s, s1, endOff(back)), R = side(fwd, X.st, h.s, s1, endOff(fwd));
    let out = thin(dup([...L.reverse(), ...R])); out[0] = pts[0].slice(0, 2); out[out.length - 1] = pts[pts.length - 1].slice(0, 2);
    return out;
  }
  // the crossing's own line moved ds along the road, each end at its own distance from the road's centre line
  const slide = (X, ds) => [X.a, X.b].map(p => { const q = sd(X.st, p), foot = at(X.st, q.s, 0), s = Math.max(0, Math.min(X.st.len, q.s + ds)), n = at(X.st, s, q.o), r = at(X.st, q.s, q.o); return dist(foot, p) < 1e-6 ? at(X.st, s, 0) : [n[0] + p[0] - r[0], n[1] + p[1] - r[1]]; });

  // ── trenches ──
  const CARRY = { 'MV': ['mv'], 'LV/SL': ['pw'], 'MV/LV/SL': ['mv', 'pw', 'fi'], 'FI': ['fi'] };
  const carries = (type, cat, fibreWith) => (CARRY[type] || []).includes(cat) || (type === 'LV/SL' && cat === 'fi' && fibreWith);
  // `trenches` = [{ id, type, pts }] made by Auto layout; `was` / `now` = the changed runs before and after, `all` = every run now, each
  // { cat: 'pw' | 'fi' | 'mv', pts }. Returns { drop: [id], cut: [{ id, parts }], add: [{ type, pts }] }. o: { fibre: 'own' | 'with' | 'off', X, X2 }
  function trenchFix(trenches, was, now, all, o) {
    const TOL = 0.45, STEP = 0.25, W = (o && o.fibre) === 'with', res = { drop: [], cut: [], add: [], move: [] }, live = [];
    const smp = P => { const S = [P[0]]; for (let i = 1; i < P.length; i++) { const n = Math.max(1, Math.ceil(dist(P[i - 1], P[i]) / STEP)); for (let k = 1; k <= n; k++) S.push(lerp(P[i - 1], P[i], k / n)); } return S; };
    const onX = (p, X) => X && segD(p, X[0], X[1]) < (o.half || 0.6) + 0.6;
    for (const t of trenches) {
      const m = lerp(t.pts[0], t.pts[t.pts.length - 1], 0.5);
      if (o && o.X && t.pts.length === 2 && onX(m, o.X) && Math.abs(plen(t.pts) - dist(o.X[0], o.X[1])) < 3 && onX(t.pts[0], o.X) && onX(t.pts[1], o.X)) { res.move.push(t.id); live.push({ type: t.type, pts: o.X2 }); continue; }     // the crossing's own trench
      const mine = r => carries(t.type, r.cat, W), S = smp(t.pts), near = (p, R) => R.some(r => mine(r) && lineD(p, r.pts) <= TOL);
      const gone = S.map(p => near(p, was) && !near(p, all)); if (!gone.some(Boolean)) { live.push(t); continue; }
      const parts = []; let c = []; S.forEach((p, i) => { if (gone[i]) { if (c.length > 1) parts.push(c); c = []; } else c.push(p); }); if (c.length > 1) parts.push(c);
      const keep = parts.filter(P => plen(P) > 0.6).map(thin); if (!keep.length) res.drop.push(t.id); else res.cut.push({ id: t.id, parts: keep }); keep.forEach(P => live.push({ type: t.type, pts: P }));
    }
    for (const r of now) {
      if (r.cat === 'fi' && (o || {}).fibre === 'off') continue;
      const S = smp(r.pts), type = r.cat === 'fi' ? 'FI' : r.cat === 'mv' ? 'MV' : 'LV/SL', un = p => !(o && o.X2 && segD(p, o.X2[0], o.X2[1]) < (o.half || 0.6) + 0.6) && !live.some(t => carries(t.type, r.cat, W) && lineD(p, t.pts) <= TOL) && !was.some(q => q.cat === r.cat && lineD(p, q.pts) <= 0.05);
      let c = []; const end = () => { if (c.length > 1 && plen(c) > 0.6) { const q = { type, pts: thin(c) }; res.add.push(q); live.push(q); } c = []; };
      S.forEach((p, i) => { if (un(p)) { if (!c.length && i) c.push(S[i - 1]); c.push(p); } else { if (c.length) c.push(p); end(); } }); end();
    }
    return res;
  }

  // ── on the plan ──
  const CAT = { service: 'pw', lv: 'pw', sl: 'pw', fibreErf: 'fi', fibreBB: 'fi', mv: 'mv' };
  const pmk = () => AppState.planMarkup, fac = () => PlanEngine.factor();
  const m2 = (p, f) => [p.x * f, p.y * f], px = (p, f) => ({ x: p[0] / f, y: p[1] / f });
  // start of a drag: what goes through the crossing (`list` = its ducts). null = not a crossing over a road, or nothing in it to take along
  function begin(list) {
    const f = fac(); if (!f || !list || !list.length || typeof PlanLayoutUI === 'undefined') return null;
    const streets = pmk().routes.filter(r => r.type === 'street' && r.points && r.points.length > 1).map(r => street(r.id, PlanLayoutUI._flat(r).map(p => m2(p, f))));
    const c = PlanCrossings.centre(list), a = m2(c.p1, f), b = m2(c.p2, f), X = over(a, b, streets); if (!X) return null; Object.assign(X, { a, b });
    const ids = new Set(list.map(q => q.id)), seen = new Set(), others = [];
    for (const q of pmk().crossings) { if (ids.has(q.id) || seen.has(q.id)) continue; const g = PlanCrossings.members(q); g.forEach(z => seen.add(z.id)); const e = PlanCrossings.centre(g); others.push([m2(e.p1, f), m2(e.p2, f)]); }
    const half = Math.max(0, ...list.map(q => segD(lerp(m2(q.p1, f), m2(q.p2, f), 0.5), a, b))), tol = Math.max(1.6, half + 1);
    const runs = pmk().routes.filter(r => CAT[r.type] && !r.curved && r.points && r.points.length > 1).map(r => ({ r, pts: r.points.map(p => m2(p, f)), old: r.points.map(p => ({ x: p.x, y: p.y })) })).filter(q => through(q.pts, X, others, tol));
    return { f, X, streets, others, tol, half, runs, ducts: list.map(q => ({ q, p1: m2(q.p1, f), p2: m2(q.p2, f) })), from: null, ds: 0, bad: false };
  }
  // the pointer is at `pt` (plan units); the crossing slides along its road by as much as the pointer did
  function drag(D, pt, start) {
    const f = D.f, s = p => LX().project(D.X.st, p.x * f, p.y * f).s, ds = Math.max(1 - D.X.s, Math.min(D.X.st.len - 1 - D.X.s, s(pt) - s(start))); set(D, ds);
  }
  function set(D, ds) {
    const f = D.f; D.ds = ds; D.bad = false;
    D.ducts.forEach(d => { const [a, b] = slide({ st: D.X.st, a: d.p1, b: d.p2 }, ds); d.q.p1 = px(a, f); d.q.p2 = px(b, f); });
    D.runs.forEach(q => { const n = Math.abs(ds) < 0.01 ? null : relay(q.pts, D.X, ds, D.others, D.tol); q.now = n; if (n && hits(n, D.streets) > hits(q.pts, D.streets)) D.bad = true; q.r.points = n ? n.map(p => px(p, f)) : q.old.map(p => ({ x: p.x, y: p.y })); });
  }
  // the drop: refused (all put back) when a run would have to go over another road; else corners rounded, trenches adjusted, the crossing kept
  function end(D) {
    const f = D.f, pm = pmk(); if (Math.abs(D.ds) < 0.01) { set(D, 0); return { moved: false }; }
    if (D.bad) { set(D, 0); return { moved: false, bad: true }; }
    const ch = D.runs.filter(q => q.now);
    ch.forEach(q => { const wasAuto = typeof PlanReroute !== 'undefined' && q.r.lsig && q.r.lsig === PlanReroute.sig(q.old);
      try { const s = LX().fillet(q.now, 0.6); if (Array.isArray(s) && s.length > 1) q.now = s.map(p => p.slice(0, 2)); } catch (e) { /* square corners stay */ }
      q.r.points = q.now.map(p => px(p, f)); if (wasAuto) q.r.lsig = PlanReroute.sig(q.r.points); });
    D.ducts.forEach(d => { d.q.fix = true; delete d.q.posOk; });
    const T = pm.trenches.filter(t => t.auto === 'layout' && t.points && t.points.length > 1), cat = q => CAT[q.r.type]; let tn = 0;
    if (T.length) {
      const all = pm.routes.filter(r => CAT[r.type] && r.points && r.points.length > 1).map(r => ({ cat: CAT[r.type], pts: r.points.map(p => m2(p, f)) }));
      const X2 = slide(D.X, D.ds), fx = trenchFix(T.map(t => ({ id: t.id, type: t.excType, pts: t.points.map(p => m2(p, f)) })), ch.map(q => ({ cat: cat(q), pts: q.pts })), ch.map(q => ({ cat: cat(q), pts: q.now })), all, { fibre: (PlanLayoutUI.cfg().trench || {}).fibre, X: [D.X.a, D.X.b], X2, half: D.half });
      const byId = new Map(T.map(t => [t.id, t])), mk = (type, pts, like) => pm.trenches.push(Object.assign({ widthOverride: null, depthOverride: null, section: null }, like || {}, { id: AppState.planGenId('pmtr'), name: PlanMarkup.nextCounter('_trench', 'T'), excType: type, points: pts.map(p => px(p, f)), auto: 'layout' }));
      fx.move.forEach(id => { byId.get(id).points = X2.map(p => px(p, f)); });
      fx.cut.forEach(c => { const t = byId.get(c.id); t.points = c.parts[0].map(p => px(p, f)); c.parts.slice(1).forEach(P => mk(t.excType, P, { widthOverride: t.widthOverride, depthOverride: t.depthOverride, section: t.section })); });
      const gone = new Set(fx.drop); pm.trenches = pm.trenches.filter(t => !gone.has(t.id)); fx.add.forEach(a => mk(a.type, a.pts)); tn = fx.move.length + fx.cut.length + fx.drop.length + fx.add.length;
    }
    const over60 = ch.filter(q => q.r.type === 'service' && plen(q.now) > (+(PlanLayoutUI.cfg().params || {}).maxc || Infinity) && plen(q.pts) <= (+(PlanLayoutUI.cfg().params || {}).maxc || Infinity)).length;
    return { moved: true, ds: D.ds, runs: ch.length, dLen: ch.reduce((t, q) => t + plen(q.now) - plen(q.pts), 0), trenches: tn, over: over60 };
  }
  function toast(R) {
    if (R.bad) { UI.toast('Not moved: a cable would have to go over another road to reach the crossing there.', 'warn', 6000); return; }
    if (!R.moved) return; const n = R.runs, d = Math.round(R.dLen);
    UI.toast(`Crossing moved ${Math.abs(R.ds).toFixed(1)} m${n ? `; ${n} run${n === 1 ? '' : 's'} laid again (${d >= 0 ? '+' : '−'}${Math.abs(d)} m)` : ''}. It stays here when Auto layout runs again.${R.over ? ` ${R.over} service${R.over === 1 ? ' is' : 's are'} now over the length limit.` : ''} Ctrl+Z undoes it.`, R.over ? 'warn' : 'success', 6000);
  }
  // move by a typed distance (Properties)
  function by(list, m) { const D = begin(list); if (!D) { UI.toast('This crossing is not across a road on the plan.', 'warn', 4000); return; } set(D, Math.max(1 - D.X.s, Math.min(D.X.st.len - 1 - D.X.s, m))); const R = end(D); toast(R); if (R.moved) { PlanMarkup.snapshot(); PlanMarkup.markDirty(); } PlanMarkup.refreshProps(); PlanEngine.requestDraw({ fg: true }); }
  function html(list) {
    const ok = list.every(c => c.posOk), fix = list.some(c => c.fix || c.posOk);
    return `<div style="margin:10px 0;padding:10px;border:1px solid var(--border);border-radius:6px;font-size:12px">
      <div style="font-weight:600;margin-bottom:4px">Position: ${ok ? 'confirmed' : 'to be confirmed'}</div>
      <label style="display:flex;gap:6px;align-items:center;min-height:28px"><input type="checkbox" data-xm="ok"${ok ? ' checked' : ''}> Confirmed with the civil engineer</label>
      <label style="display:flex;gap:6px;align-items:center;min-height:28px"><input type="checkbox" data-xm="fix"${fix ? ' checked' : ''}${ok ? ' disabled' : ''}> Keep here when Auto layout runs again</label>
      <div style="display:flex;gap:6px;align-items:center;margin-top:4px">Slide along the road <button type="button" class="plan-btn" data-xm="-0.5">−0.5 m</button><button type="button" class="plan-btn" data-xm="0.5">+0.5 m</button></div>
      ${typeof CivilPipes !== 'undefined' ? CivilPipes.crossHtml(list) : ''}
      <div style="color:var(--text-muted);margin-top:6px">Drag it to move it with its cables and trench. Hold Alt to move the ducts only.</div></div>`;
  }
  let bound = false;
  function init() {
    if (bound || typeof document === 'undefined') return; bound = true;
    const cur = () => { const g = PlanCrossings.selectedGroup(); if (g) return g; const ids = [...PlanMarkup.selectedIds], c = ids.length === 1 && pmk().crossings.find(x => x.id === ids[0]); return c ? PlanCrossings.members(c) : null; };
    document.addEventListener('click', e => { const b = e.target.closest('button[data-xm]'), l = b && cur(); if (l) by(l, +b.dataset.xm); });
    document.addEventListener('change', e => { const k = e.target.dataset && e.target.dataset.xm, l = (k === 'ok' || k === 'fix') && cur(); if (!l) return;
      l.forEach(c => { if (k === 'ok') { if (e.target.checked) { c.posOk = true; c.fix = true; } else delete c.posOk; } else if (e.target.checked) c.fix = true; else delete c.fix; });
      PlanMarkup.snapshot(); PlanMarkup.markDirty(); PlanMarkup.refreshProps(); });
  }
  return { street, over, through, relay, slide, trenchFix, hits, plen, begin, drag, set, end, toast, by, html, init };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = PlanCrossMove; else PlanCrossMove.init();
