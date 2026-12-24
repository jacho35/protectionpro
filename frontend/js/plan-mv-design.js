/* ProtectionPro — Plan Markup › Auto layout › Lay out: MV network.
 *
 * Joins the mini-subs on the plan to one MV supply, as a ring or a radial, and picks the smallest cable of one
 * family that passes volt drop, fault level and cable rating (backend analysis/retic_mv_design.py).
 *
 *   1. the supply: a substation or RMU on the plan, or a clicked point (Create stands an RMU there);
 *   2. the route between every two sites follows the layout's corridors (PlanLayout.mvRoutes);
 *   3. the server picks the ring or tree, the size and the open point from those lengths;
 *   4. Create draws the MV routes, one 160 mm duct per cable at each road crossing, the trenches and the open point.
 *      What it draws is tagged `auto: 'mvdesign'`; the next Create replaces that and nothing else.
 *
 * The supply fault level and the clearing time have no default: they come from Eskom or the municipality.
 * Settings: AppState.planMarkup.settings.mvDesign (saved with the project).
 */

const PlanMvDesign = {
  TAG: 'mvdesign', result: null, picking: false, busy: false, err: '', _run: 0, COL: '#b91c1c',

  // ───────── settings (saved, so never trusted) ─────────
  cfg() {
    const s = AppState.planMarkup.settings, C = s.mvDesign = (s.mvDesign && typeof s.mvDesign === 'object') ? s.mvDesign : {};
    const num = (v, lo, hi, d) => { const n = parseFloat(v); return Number.isFinite(n) && n >= lo && n <= hi ? n : d; };
    C.topology = C.topology === 'radial' ? 'radial' : 'ring';
    C.faultUnit = C.faultUnit === 'MVA' ? 'MVA' : 'kA';
    C.fault = num(C.fault, 0.1, 100000, ''); C.clear = num(C.clear, 0.01, 10, ''); C.sg = num(C.sg, 0.1, 200, '');       // '' = not given
    C.vd = num(C.vd, 0.1, 20, 2); C.pf = num(C.pf, 0.5, 1, 0.95); C.laying = num(C.laying, 0.1, 1.5, 1);
    C.apart = typeof C.apart === 'boolean' ? C.apart : true;                          // the two sides of a ring on different roads
    const fam = this.families(); if (!fam.some(f => f.key === C.family)) C.family = this._defFamily(fam);
    const q = C.supply; C.supply = q && typeof q.id === 'string' ? { id: q.id } : q && Number.isFinite(+q.x) && Number.isFinite(+q.y) && q.x !== null ? { x: +q.x, y: +q.y } : null;
    const k = C.kva && typeof C.kva === 'object' ? C.kva : {}; C.kva = {}; for (const [id, v] of Object.entries(k).slice(0, 500)) { const n = num(v, 1, 100000, 0); if (n) C.kva[id] = n; }
    return C;
  },
  // cable families: conductor + insulation + voltage, each with its sizes from the cable library
  families() {
    const out = new Map();
    CableLib.all().filter(CableLib.reticFilter('mv')).forEach(c => {
      if (!(+c.r_per_km > 0) || !(+c.rated_amps > 0) || !(+c.size_mm2 > 0) || !(+c.voltage_kv > 0)) return;
      const key = [c.conductor, c.insulation, c.voltage_kv].join('|');
      if (!out.has(key)) out.set(key, { key, conductor: c.conductor, insulation: c.insulation, kv: +c.voltage_kv, label: `${c.conductor === 'Al' ? 'Aluminium' : c.conductor === 'Cu' ? 'Copper' : c.conductor} ${c.insulation} ${c.voltage_kv} kV`, cables: [] });
      out.get(key).cables.push(c);
    });
    return [...out.values()].sort((a, b) => a.kv - b.kv || String(a.label).localeCompare(b.label));
  },
  _defFamily(fam) {
    const pref = CableLib.reticPrefer('mv') || 'Al';
    return ((fam.find(f => f.kv === 11 && f.conductor === pref) || fam.find(f => f.kv === 11) || fam[0]) || {}).key || '';
  },
  family() { const k = this.cfg().family; return this.families().find(f => f.key === k) || null; },
  // short-circuit constant (IEC 60364-4-43 Table 43.1): XLPE / EPR 90 → 250 °C; anything else as PVC 70 → 160 °C (the lower value)
  _k(c) { const x = /xlpe|epr/i.test(c.insulation || ''); return c.conductor === 'Cu' ? (x ? 143 : 115) : (x ? 94 : 76); },

  // ───────── what is on the plan ─────────
  _el(id) { return AppState.planMarkup.elements.find(e => e.id === id) || null; },
  subs() { const off = new Set((PlanLayoutUI.cfg().subsOff || []).map(String)); return AppState.planMarkup.elements.filter(e => e.type === 'minisub' && !off.has(String(e.id))); },
  supplies() { return AppState.planMarkup.elements.filter(e => e.type === 'substation' || e.type === 'rmu'); },
  // the supply in plan points: { x, y, id, name }, or null
  supply() {
    const q = this.cfg().supply; if (!q) return null;
    if (q.id) { const e = this._el(q.id); return e ? { x: e.x, y: e.y, id: e.id, name: e.name || 'Supply' } : null; }
    return { x: q.x, y: q.y, id: null, name: 'New RMU' };
  },
  kva(el) {                                                                          // the installed transformer, else what was typed here
    const k = typeof PlanMvNet !== 'undefined' ? PlanMvNet._kva(el) : null; if (k > 0) return { v: k, from: 'transformer' };
    const t = this.cfg().kva[el.id]; return t > 0 ? { v: t, from: 'typed' } : null;
  },
  faultMva() { const C = this.cfg(), f = this.family(); if (!C.fault || !f) return null; return C.faultUnit === 'MVA' ? C.fault : Math.sqrt(3) * f.kv * C.fault; },
  // what still has to be given before it can run
  missing() {
    const C = this.cfg(), subs = this.subs(), out = [];
    if (!PlanEngine.factor()) out.push('Calibrate the plan: the layout works in metres.');
    if (!subs.length) out.push('Put the mini-subs on the plan: create the LV network first, or draw them.');
    if (!this.supply()) out.push('Choose where the MV supply starts.');
    if (!C.fault) out.push('Type the supply fault level.');
    if (!C.clear) out.push('Type the protection clearing time.');
    if (!this.family()) out.push('Choose a cable family.');
    const n = subs.filter(e => !this.kva(e)).length; if (n) out.push(`Type the kVA of ${n} mini-sub${n === 1 ? '' : 's'} with no transformer size.`);
    return out;
  },
  _sig() { const C = this.cfg(), p = e => [e.id, e.name, Math.round(e.x * 10), Math.round(e.y * 10)]; return JSON.stringify([C.topology, C.apart, C.fault, C.faultUnit, C.clear, C.sg, C.vd, C.pf, C.laying, C.family, this.supply(), this.subs().map(e => [...p(e), (this.kva(e) || {}).v]), PlanLayoutUI.streetsOnPlan().map(r => [r.id, r.points.length])]); },
  stale() { return !!this.result && this.result.sig !== this._sig(); },

  // ───────── run ─────────
  async run() {
    const miss = this.missing(); if (miss.length) { this.err = miss[0]; this._redraw(); UI.toast(miss[0], 'warn', 4000); return; }
    const g = PlanLayoutUI.gather(true); if (g.err) { this.err = g.err; this._redraw(); UI.toast(g.err, 'warn', 6000); return; }
    const C = this.cfg(), f = g.f, S = this.supply(), subs = this.subs(), fam = this.family(), own = new Set(AppState.planMarkup.crossings.filter(c => c.auto === this.TAG).map(c => c.id));
    this.err = ''; this.busy = true; const run = ++this._run; this._redraw();
    try {
      // the crossings the last Create made are laid again, unless another cable shares them
      const xin = g.input.crossings = (g.input.crossings || []).filter(c => !c.ids.every(id => own.has(id)));
      const sites = [{ id: 'S', x: S.x * f, y: S.y * f }, ...subs.map(e => ({ id: String(e.id), x: e.x * f, y: e.y * f }))];
      const R = PlanLayout.mvRoutes(g.input, g.params, sites); if (!R) throw new Error('No route could be worked out. The erven need boundaries and the roads need centrelines.');
      const ask = order => API.runReticMvDesign({
        topology: C.topology, voltage_kv: fam.kv, supply: { x: sites[0].x, y: sites[0].y, fault_mva: this.faultMva(), clearing_time_s: C.clear },
        subs: subs.map((e, i) => ({ id: sites[i + 1].id, name: e.name || 'Mini-sub', x: sites[i + 1].x, y: sites[i + 1].y, kva: this.kva(e).v })),
        order: order || [], legs: R.legs.map(l => ({ a: l.a, b: l.b, length_m: l.len })), limits: { vd_pct: C.vd, pf: C.pf, switchgear_ka: C.sg || null }, laying: { factor: C.laying },
        cables: fam.cables.map(c => ({ id: c.id, name: c.name, size_mm2: +c.size_mm2, conductor: c.conductor, r_ohm_km: +c.r_per_km, x_ohm_km: +c.x_per_km || 0, rating_a: +c.rated_amps, k_sc: this._k(c) })),
      });
      let res = await ask(); if (run !== this._run) return;
      // a ring: its sections on different roads where there are any, then sized again with those lengths
      if (res.ring_sections && C.apart) { R.apart(res.ring_sections.map(s => [s.from, s.to])); res = await ask(res.ring_sections.map(s => s.to).filter(id => id !== 'S')); if (run !== this._run) return; }
      const secs = (res.ring_sections || res.sections || []).map((s, i) => { const l = R.legs.find(q => (q.a === s.from && q.b === s.to) || (q.a === s.to && q.b === s.from)); return l && { from: s.from, to: s.to, len: l.len, pts: l.a === s.from ? l.pts : l.pts.slice().reverse(), open: res.ring_sections ? i === res.open_point : false }; }).filter(Boolean);
      const T = PlanLayoutUI.cfg().trench, lay = R.lay(secs.map(s => [s.from, s.to]), T.crossings !== false);
      this.result = { res, secs, lay, xin, f, off: R.off, over: R.over, names: new Map([['S', S.name], ...subs.map(e => [String(e.id), e.name || 'Mini-sub'])]), sig: this._sig() };
    } catch (e) { if (run !== this._run) return; this.result = null; this.err = 'The MV network could not be worked out: ' + ((e && e.message) || e); console.error(e); }
    finally { if (run === this._run) { this.busy = false; this._redraw(); } }
  },
  // Checks rows: [{ sev: 'fail' | 'warn' | 'info' | 'pass', text }]
  checks() {
    const r = this.result; if (!r) return []; const out = (r.res.checks || []).map(c => ({ sev: c.severity, text: c.text }));
    const n = m => Math.round(m).toLocaleString('en');
    if (r.lay.shared > 5 && r.res.topology === 'ring') out.push({ sev: 'warn', text: `${n(r.lay.shared)} m of the ring runs two cables in one trench. One dig-up there can cut both sides of the ring.${this.cfg().apart ? ' No other way round was found along the erf boundaries. Move the supply or a mini-sub, or draw that cable yourself.' : ''}` });
    if (PlanLayoutUI.cfg().trench.combine === 'mvlv') out.push({ sev: 'info', text: 'The MV trenches are drawn on their own. Where MV shares a trench with LV, delete one of the two so the quantities do not count both.' });
    const far = [...r.off].filter(([, d]) => d > 30).map(([id]) => r.names.get(id)); if (far.length) out.push({ sev: 'warn', text: `${far.join(', ')} stand${far.length === 1 ? 's' : ''} more than 30 m from the road corridor. The cable goes there in a straight line: check it on the plan.` });
    if (r.over.length) out.push({ sev: 'warn', text: `The connection of ${r.over.map(id => r.names.get(id)).join(', ')} goes over a road where there is no crossing place. Draw a crossing there: Create makes no duct for it.` });
    const lk = r.lay.crossings.filter(x => x.link).length; if (lk) out.push({ sev: 'warn', text: `${lk} road crossing${lk === 1 ? ' is' : 's are'} not at a normal crossing place. Check ${lk === 1 ? 'it' : 'them'} on the plan.` });
    const hand = this._handCross(); if (hand) out.push({ sev: 'warn', text: `${hand} crossing${hand === 1 ? '' : 's'} you drew need${hand === 1 ? 's' : ''} more 160 mm ducts for the MV cables. Create does not change a crossing you drew.` });
    const ids = new Set(this.subs().map(e => e.id)), drawn = AppState.planMarkup.routes.filter(x => x.type === 'mv' && x.auto !== this.TAG && (ids.has(x.fromId) || ids.has(x.toId))).length;
    if (drawn) out.push({ sev: 'warn', text: `${drawn} MV cable${drawn === 1 ? '' : 's'} already on the plan join${drawn === 1 ? 's' : ''} these mini-subs. Create keeps ${drawn === 1 ? 'it' : 'them'}: delete what this design replaces.` });
    if (!this.cfg().sg) out.push({ sev: 'info', text: 'The switchgear rating is not checked: none was typed.' });
    out.push({ sev: 'info', text: 'Not checked here: the cable screen for an earth fault, protection grading and transformer inrush.' });
    return out;
  },
  _handCross() { const r = this.result; return r.lay.crossings.filter(x => { const u = x.user != null && r.xin[x.user]; return u && u.hand && u.n160 < x.n; }).length; },

  // ───────── create ─────────
  create() {
    const r = this.result; if (!r || !r.res.cable || this.stale() || this.busy) return;
    const pm = AppState.planMarkup, f = r.f, W = p => ({ x: p[0] / f, y: p[1] / f }), C = this.cfg(), tag = this.TAG;
    for (const k of ['routes', 'crossings', 'trenches']) for (let i = pm[k].length - 1; i >= 0; i--) if (pm[k][i].auto === tag) pm[k].splice(i, 1);
    const S = this.supply(); let sid = S.id;
    if (!sid) { const e = { id: AppState.planGenId('pmel'), type: 'rmu', x: S.x, y: S.y, rotation: 0, name: PlanMarkup.nextName('rmu'), reticId: null, props: PLAN_DEFS.defaults('rmu') }; pm.elements.push(e); sid = e.id; C.supply = { id: sid }; }
    const byKey = new Map([['S', sid], ...this.subs().map(e => [String(e.id), e.id])]);
    r.secs.forEach(s => pm.routes.push({ id: AppState.planGenId('pmrt'), type: 'mv', fromId: byKey.get(s.from), toId: byKey.get(s.to), points: s.pts.map(W), cableType: r.res.cable.name, curved: false, props: {}, auto: tag }));
    // the open point is on one mini-sub of a ring; a radial has none
    this.subs().forEach(e => { const on = String(e.id) === r.res.open_at; if (on) (e.props = e.props || {}).openPoint = true; else if (e.props && e.props.openPoint) e.props.openPoint = false; });
    let ducts = 0, xn = 0;
    r.lay.crossings.forEach(x => {
      const u = x.user != null ? r.xin[x.user] : null, list = u ? pm.crossings.filter(c => u.ids.includes(c.id)) : [];
      if (u && u.hand) return;                                                        // yours: a check says when it is short
      if (list.length) { for (let i = 0; i < x.n; i++) { Object.assign(PlanCrossings.add(list, '160'), { use: 'MV', auto: tag }); ducts++; } return; }
      const g = x.n > 1 ? { group: AppState.planGenId('pmcg'), gname: PlanMarkup.nextCounter('_xgroup', 'CX') } : {}, made = [];
      for (let i = 0; i < x.n; i++) { const d = PlanCrossings.duct('160', Object.assign({ use: 'MV', auto: tag, p1: W(x.a), p2: W(x.b) }, g)); pm.crossings.push(d); made.push(d); ducts++; }
      if (made.length > 1) PlanCrossings.layOut(made, W(x.a), W(x.b), PlanCrossings.SP); xn++;
    });
    r.lay.trenches.forEach(t => pm.trenches.push({ id: AppState.planGenId('pmtr'), name: PlanMarkup.nextCounter('_trench', 'T'), excType: 'MV', points: t.map(W), widthOverride: null, depthOverride: null, section: null, auto: tag }));
    if (typeof PlanMvNet !== 'undefined') PlanMvNet.invalidate();
    this.result = null; PlanMarkup.snapshot(); PlanMarkup.markDirty(); this._redraw();
    UI.toast(`Created ${r.secs.length} MV cable${r.secs.length === 1 ? '' : 's'} (${r.res.cable.name}), ${ducts} crossing duct${ducts === 1 ? '' : 's'} and ${r.lay.trenches.length} trench${r.lay.trenches.length === 1 ? '' : 'es'}. Ctrl+Z undoes it.`, 'success', 7000);
  },
  // The LV Create makes its mini-subs again: MV cables that met an old one meet the new one in the same place. Returns how many ends found none.
  relink(old, now, f) {
    if (!old.length) return 0; const pm = AppState.planMarkup, to = new Map(); let loose = 0;
    old.forEach(o => { const e = now.find(q => Math.hypot(q.x - o.x, q.y - o.y) * f < 1.5) || null; to.set(o.id, e); if (e && o.open) (e.props = e.props || {}).openPoint = true; });
    pm.routes.forEach(r => { if (r.type !== 'mv') return; for (const k of ['fromId', 'toId']) if (to.has(r[k]) && !this._el(r[k])) { const e = to.get(r[k]); if (e) r[k] = e.id; else { r[k] = null; loose++; } } });
    const C = this.cfg(); for (const [id, e] of to) if (C.kva[id]) { if (e) C.kva[e.id] = C.kva[id]; delete C.kva[id]; }
    this.result = null; return loose;
  },

  // ───────── the plan ─────────
  _redraw() { if (PlanLayoutUI._active) { PlanMarkup._toolMsg = PlanLayoutUI.hint(); if (typeof PlanUI !== 'undefined' && PlanUI.renderPaletteFooter) PlanUI.renderPaletteFooter(); } PlanMarkup.refreshProps(); PlanEngine.requestDraw({ fg: true }); },
  hint() {
    if (this.picking) return 'MV network: click a substation or RMU, or the point where the supply arrives. Esc leaves.';
    return this.result ? 'MV network: check the result in the panel, then create it.' : 'MV network: give the supply and the limits in the panel, then run.';
  },
  click(pt) {
    if (!this.picking) return;
    const z = PlanEngine.view.zoom, hit = this.supplies().map(e => ({ e, d: Math.hypot(e.x - pt.x, e.y - pt.y) })).filter(q => q.d * z < 18).sort((a, b) => a.d - b.d)[0];
    this.cfg().supply = hit ? { id: hit.e.id } : { x: pt.x, y: pt.y };
    this.picking = false; this.err = ''; PlanMarkup.markDirty(); this._redraw();
  },
  draw(ctx, zoom) {
    const u = 1 / zoom, r = this.result, S = this.supply(); ctx.save(); ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    if (r) {
      const W = p => [p[0] / r.f, p[1] / r.f], path = pts => { ctx.beginPath(); pts.forEach((p, i) => { const q = W(p); i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]); }); ctx.stroke(); };
      if (this.stale()) ctx.globalAlpha = 0.4;
      r.secs.forEach(s => { ctx.setLineDash([]); ctx.strokeStyle = 'rgba(255,255,255,.9)'; ctx.lineWidth = 7 * u; path(s.pts); ctx.strokeStyle = this.COL; ctx.lineWidth = 3.2 * u; if (s.open) ctx.setLineDash([9 * u, 7 * u]); path(s.pts); });
      ctx.setLineDash([]); ctx.strokeStyle = '#1d4ed8'; ctx.lineWidth = 6 * u; ctx.lineCap = 'butt'; r.lay.crossings.forEach(x => path([x.a, x.b]));
      const put = [], label = (t, x, y) => { while (put.some(q => Math.abs(q[0] - x) < 90 * u && Math.abs(q[1] - y) < 19 * u)) y += 20 * u; put.push([x, y]); ctx.font = `600 ${12 * u}px sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; const w = ctx.measureText(t).width + 8 * u; ctx.fillStyle = '#fff'; ctx.strokeStyle = this.COL; ctx.lineWidth = u; ctx.beginPath(); ctx.rect(x - w / 2, y - 9 * u, w, 18 * u); ctx.fill(); ctx.stroke(); ctx.fillStyle = '#111827'; ctx.fillText(t, x, y); };
      r.secs.forEach(s => { let L = s.len / 2, q = s.pts[0]; for (let i = 1; i < s.pts.length; i++) { const a = s.pts[i - 1], b = s.pts[i], d = Math.hypot(b[0] - a[0], b[1] - a[1]); if (d >= L) { q = [a[0] + (b[0] - a[0]) * L / (d || 1), a[1] + (b[1] - a[1]) * L / (d || 1)]; break; } L -= d; } const c = W(q); label(`${Math.round(s.len)} m${s.open ? ' · open' : ''}`, c[0], c[1]); });
    }
    if (S) { ctx.fillStyle = this.COL; ctx.strokeStyle = '#fff'; ctx.lineWidth = 2 * u; const a = 10 * u; ctx.beginPath(); ctx.rect(S.x - a, S.y - a, 2 * a, 2 * a); ctx.fill(); ctx.stroke(); ctx.fillStyle = '#fff'; ctx.font = `700 ${12 * u}px sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('S', S.x, S.y); }
    ctx.restore();
  },

  // ───────── the panel ─────────
  render(el) {
    const C = this.cfg(), e = escHtml, r = this.result, fam = this.families(), subs = this.subs(), S = this.supply(), miss = this.missing(), stale = this.stale();
    const FIELD = 'padding:4px 6px;border:1px solid var(--border-color,#ccc);border-radius:5px;background:var(--bg-primary);color:inherit;font:inherit';
    const row = (label, body, note) => `<div style="display:flex;flex-direction:column;gap:3px"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px"><span>${label}</span><span style="display:flex;gap:4px;align-items:center">${body}</span></div>${note ? `<div style="font-size:12px;color:var(--text-muted)">${note}</div>` : ''}</div>`;
    const inp = (k, step, unit, ph, lab) => `<input type="number" data-mv="${e(k)}" value="${e(String(C[k]))}" step="${e(step)}" min="0" placeholder="${e(ph || '')}" aria-label="${e(lab)}" style="width:74px;text-align:right;${FIELD}"> ${unit}`;
    const seg = (k, v, t) => `<button type="button" class="plan-btn" data-mvset="${e(k)}:${e(v)}" aria-pressed="${C[k] === v}" style="padding:4px 12px;${C[k] === v ? 'font-weight:600;outline:2px solid var(--accent,#2563eb)' : ''}">${t}</button>`;
    const head = t => `<div style="font-weight:600;margin-top:4px">${t}</div>`;
    const sup = this.supplies(), cur = C.supply && C.supply.id && S ? C.supply.id : C.supply && !C.supply.id ? '@' : '';
    const noKva = subs.filter(x => !this.kva(x)), tot = subs.reduce((t, x) => t + ((this.kva(x) || {}).v || 0), 0), F = this.family(), mva = this.faultMva();
    const kvaRows = subs.map(x => { const k = this.kva(x); return `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;min-height:26px"><span>${e(x.name || 'Mini-sub')}</span>${k && k.from === 'transformer' ? `<span>${k.v} kVA</span>` : `<span><input type="number" data-mvkva="${e(String(x.id))}" value="${e(k ? String(k.v) : '')}" min="1" step="1" aria-label="kVA of ${e(x.name || 'mini-sub')}" style="width:70px;text-align:right;${FIELD}"> kVA</span>`}</div>`; }).join('');
    const col = { fail: '#dc2626', warn: '#b45309', info: '#475569', pass: '#15803d' }, tag = { fail: 'Fix', warn: 'Check', info: 'Note', pass: 'Pass' };
    const why = { volt_drop: 'volt drop', fault_level: 'the fault level', cable_rating: 'the cable rating', switchgear: 'the switchgear rating' };
    let out = '';
    if (r) {
      const q = r.res, w = q.worst || {}, nm = k => e(r.names.get(k) || k), big = q.cable || q.tried_largest, len = r.secs.reduce((t, s) => t + s.len, 0);
      const line = (t, v) => `<tr><td style="padding:3px 0;color:var(--text-muted)">${t}</td><td style="padding:3px 0;text-align:right">${v}</td></tr>`;
      out = `${stale ? '<div style="border-left:4px solid #b45309;padding:4px 8px"><b>Changed since the last run.</b> Run again before you create.</div>' : ''}
        <div style="border-left:4px solid ${q.cable ? '#16a34a' : '#dc2626'};padding:4px 8px">${q.cable ? `<b>${e(q.cable.name)}</b>${(q.governed_by || []).length ? `<br><span style="font-size:12px">Next smaller size fails on ${q.governed_by.map(k => why[k] || k).join(' and ')}.</span>` : '<br><span style="font-size:12px">The smallest size of this family passes.</span>'}` : `<b>No cable of this family passes.</b>${big ? `<br><span style="font-size:12px">Largest tried: ${e(big.name || big.size_mm2 + ' mm²')}.</span>` : ''}`}</div>
        ${q.worst ? `<table style="width:100%;border-collapse:collapse;font-size:13px"><tbody>
          ${line('Worst volt drop', `${w.vd_pct.toFixed(2)} % of ${C.vd} %`)}
          ${line('Highest section current', `${Math.round(w.current_a)} A of ${Math.round(w.rating_a)} A`)}
          ${line('Highest fault current', `${w.ik_ka.toFixed(1)} kA of ${w.withstand_ka.toFixed(1)} kA`)}
          ${q.topology === 'ring' ? line('Normal volt drop, ring open', `${q.normal.vd_pct.toFixed(2)} %`) : ''}
          ${q.open_at ? line('Open point at', nm(q.open_at)) : ''}
          ${line('Cable length', `${Math.round(len).toLocaleString('en')} m`)}
          ${line('Road crossings', String(r.lay.crossings.length))}</tbody></table>
          ${q.topology === 'ring' ? '<div style="font-size:12px;color:var(--text-muted)">The worst values are with any one section of the ring out.</div>' : ''}` : ''}
        <div>${this.checks().map(c => `<div style="display:flex;gap:6px;align-items:flex-start;padding:4px 0;border-bottom:1px solid var(--border-color,#ddd)"><span style="flex:none;padding:0 5px;border-radius:3px;background:${e(col[c.sev] || col.info)};color:#fff;font-size:11px;font-weight:600">${tag[c.sev] || 'Note'}</span><span>${e(c.text)}</span></div>`).join('')}</div>
        ${r.secs.length ? `<details><summary style="cursor:pointer;font-weight:600">Cable sections (${r.secs.length})</summary>${r.secs.map(s => `<div style="display:flex;justify-content:space-between"><span>${nm(s.from)} to ${nm(s.to)}${s.open ? ' · normally open' : ''}</span><span>${Math.round(s.len)} m</span></div>`).join('')}</details>` : ''}`;
    }
    const canMake = r && r.res.cable && !stale && !this.busy;
    const btn = canMake ? ['create', 'Create the MV network on plan', false] : ['run', this.busy ? 'Working…' : r ? 'Run again' : 'Run MV network', this.busy || !!miss.length];
    el.innerHTML = `<div class="plan-props-title" style="margin-bottom:6px">Auto layout: MV network</div>
      <div class="plan-props-body" style="display:flex;flex-direction:column;gap:10px;font-size:13px">
        ${this.err ? `<div role="alert" style="color:#dc2626">${e(this.err)}</div>` : ''}
        ${out ? out + '<hr style="width:100%;border:0;border-top:1px solid var(--border-color,#ddd)">' : ''}
        ${head('Supply')}
        ${row('Starts at', `<select data-mv="supply" aria-label="Supply" style="max-width:150px;${FIELD}"><option value="">Choose…</option>${sup.map(x => `<option value="${e(x.id)}"${cur === x.id ? ' selected' : ''}>${e(x.name || x.type)}</option>`).join('')}${cur === '@' ? '<option value="@" selected>Clicked point</option>' : ''}</select><button type="button" class="plan-btn" data-mvact="pick" aria-pressed="${e(this.picking)}" style="padding:3px 8px;${this.picking ? 'font-weight:600;outline:2px solid var(--accent,#2563eb)' : ''}">${this.picking ? 'Click on the plan' : 'Pick on plan'}</button>`, cur === '@' ? 'Create puts an RMU at this point.' : '')}
        ${row('Fault level', `${inp('fault', 'any', '', 'type it', 'Supply fault level')}<select data-mv="faultUnit" aria-label="Unit" style="${FIELD}"><option${C.faultUnit === 'kA' ? ' selected' : ''}>kA</option><option${C.faultUnit === 'MVA' ? ' selected' : ''}>MVA</option></select>`, mva && F ? (C.faultUnit === 'kA' ? `= ${mva.toFixed(0)} MVA at ${F.kv} kV` : `= ${(mva / Math.sqrt(3) / F.kv).toFixed(1)} kA at ${F.kv} kV`) : 'Three-phase, from Eskom or the municipality.')}
        ${row('Clearing time', inp('clear', '0.01', 's', 'type it', 'Protection clearing time'), 'How long the upstream protection takes to clear this fault.')}
        ${head('Network')}
        ${row('Layout', seg('topology', 'ring', 'Ring') + seg('topology', 'radial', 'Radial'), C.topology === 'ring' && subs.length === 1 ? 'With one mini-sub it is designed as a radial.' : '')}
        ${C.topology === 'ring' ? `<label style="display:flex;gap:6px;align-items:flex-start"><input type="checkbox" data-mv="apart"${C.apart ? ' checked' : ''}> <span>Put the two sides of the ring in different roads where possible</span></label>` : ''}
        ${row('Cable family', `<select data-mv="family" aria-label="Cable family" style="max-width:200px;${FIELD}">${fam.map(x => `<option value="${e(x.key)}"${x.key === C.family ? ' selected' : ''}>${e(x.label)}</option>`).join('')}</select>`, 'The smallest size that passes every check is used.')}
        ${row('Volt drop limit', inp('vd', '0.1', '%', '', 'Volt drop limit'))}
        <details${this._more ? ' open' : ''} data-mvmore><summary style="cursor:pointer">More limits</summary><div style="display:flex;flex-direction:column;gap:8px;padding-top:6px">
          ${row('Power factor', inp('pf', '0.01', '', '', 'Power factor'))}
          ${row('Laying factor', inp('laying', '0.01', '', '', 'Laying factor'), 'Multiplies the library rating for depth, soil and grouping. 1 = as listed.')}
          ${row('Switchgear rating', inp('sg', '0.1', 'kA', 'none', 'Switchgear rating'), 'Leave empty to skip this check.')}</div></details>
        <details${noKva.length || this._open ? ' open' : ''} data-mvsubs><summary style="cursor:pointer;font-weight:600">Mini-subs <span style="font-weight:400;color:var(--text-muted)">${subs.length}, ${Math.round(tot).toLocaleString('en')} kVA</span></summary>${kvaRows}<div style="font-size:12px;color:var(--text-muted)">The full transformer rating is used as the load.</div></details>
        <div style="position:sticky;bottom:-10px;margin:0 -10px -10px;padding:8px 10px;background:var(--bg-primary);border-top:1px solid var(--border-color,#ddd);display:flex;flex-direction:column;gap:5px;z-index:2">${PlanLayoutUI.partBarHtml()}
          <button type="button" class="plan-btn" data-mvact="${e(btn[0])}" aria-disabled="${e(btn[2])}" style="font-weight:600;padding:9px;${e(btn[2] ? 'opacity:.65' : btn[0] === 'create' ? 'background:var(--accent,#2563eb);color:#fff' : '')}">${btn[1]}</button>
          <div style="color:var(--text-muted);font-size:12px;text-align:center">${canMake ? 'Replaces the MV network Auto layout made before. Your own items stay.' : e(miss[0] || '')}</div></div>
      </div>`;
    el.querySelector('[data-mvmore]').ontoggle = ev => { this._more = ev.target.open; };
    el.querySelector('[data-mvsubs]').ontoggle = ev => { this._open = ev.target.open; };
    el.oninput = null;
    el.onclick = ev => {
      const b = ev.target.closest('[data-act="part"],[data-mvact],[data-mvset]'); if (!b) return; const d = b.dataset;
      if (d.act === 'part') { this.picking = false; PlanLayoutUI.setPart(d.k); return; }
      if (d.mvset) { const [k, v] = d.mvset.split(':'); C[k] = v; this._changed(); return; }
      if (d.mvact === 'pick') { this.picking = !this.picking; this._redraw(); } else if (d.mvact === 'run') { if (!this.busy) this.run(); } else if (d.mvact === 'create') this.create();
    };
    el.onchange = ev => {
      const t = ev.target, k = t.dataset.mv; if (t.dataset.mvkva) { C.kva[t.dataset.mvkva] = parseFloat(t.value) || 0; this._changed(); return; }
      if (!k) return; if (k === 'supply') { if (t.value !== '@') C.supply = t.value ? { id: t.value } : null; } else C[k] = t.type === 'checkbox' ? t.checked : t.value;
      this._changed();
    };
  },
  _changed() { this.err = ''; PlanMarkup.markDirty(); this._redraw(); },
};
