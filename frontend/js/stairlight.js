/* ProtectionPro — Lighting: a room that is a staircase.
 *
 * A stair room holds `room.stair` = { type 'half' | 'three' | 'straight', mid (risers of the flight across the end, three flights only), turn 'left' | 'right', dir (degrees counter-clockwise from the plan's
 * right, the way the first flight climbs), risers, going, width, start (depth of the floor landing), waist, slab, goes 'auto' | 'up' | 'top' }.
 * Lengths in metres; 0 = worked out from the outline. Absent = the room is calculated as a level room, as before.
 *
 * The storey height comes from the floors. The stair rooms at the same place on the floor below and the floor above go into the request
 * with their own fittings, so shadows of the flights and light through the open well are real (backend/analysis/stair_lighting.py).
 * `shape`, `steps`, `walk` are pure and match the engine; node-tested: testing/unit/stairlight.test.js.
 */
const StairLight = {
  TYPES: { half: 'Half-landing stair (two flights)', three: 'Three-flight stair (two quarter landings)', straight: 'Straight stair (one flight)' },
  DIRS: [[0, 'Right →'], [90, 'Up ↑'], [180, 'Left ←'], [270, 'Down ↓']],
  LIM: { risers: [2, 60], mid: [0, 20], going: [0.1, 1], width: [0, 10], start: [0, 10], waist: [0.05, 0.5], slab: [0.05, 0.6] },

  on(room) { return !!(room && room.stair && this.TYPES[room.stair.type] && (!room.kind || room.kind === 'room')); },
  // Offer the settings where they make sense: a stair by use, task or name, or one already set.
  offered(room) {
    if (!room || (room.kind && room.kind !== 'room')) return false;
    return !!room.stair || room.use === 'stair' || !!(room.lighting && room.lighting.task === 'gen_stairs') || /\bstair/i.test(room.name || '');
  },

  read(room) {
    const s = (room && room.stair) || {}, n = (k, d) => { const v = parseFloat(s[k]), [lo, hi] = this.LIM[k]; return Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : d; };
    return { type: this.TYPES[s.type] ? s.type : 'half', turn: s.turn === 'right' ? 'right' : 'left', dir: ((Math.round(parseFloat(s.dir) || 0) % 360) + 360) % 360,
      risers: Math.round(n('risers', 18)), mid: Math.round(n('mid', 0)), going: n('going', 0.28), width: n('width', 0), start: n('start', 0), waist: n('waist', 0.15), slab: n('slab', 0.2),
      goes: ['up', 'top'].includes(s.goes) ? s.goes : 'auto' };
  },

  // A first guess from the outline: along its longer side, risers of about 170 mm.
  defaults(room, f, height) {
    const xs = room.points.map(p => p.x), ys = room.points.map(p => p.y), w = Math.max(...xs) - Math.min(...xs), h = Math.max(...ys) - Math.min(...ys);
    const half = Math.min(w, h) * f >= 1.7, risers = Math.max(2, Math.round((height || 3) / 0.17));
    return { type: half ? 'half' : 'straight', turn: 'left', dir: w >= h ? 0 : 90, risers: half ? risers + (risers % 2) : risers, going: 0.28, width: 0, start: 0, waist: 0.15, slab: 0.2, goes: 'auto' };
  },

  // ── Shape (local frame: u up the first flight, v to its left, metres) ──
  // P: the outline in metres, y up. { error } when the flights do not fit.
  shape(P, s) {
    const a = s.dir * Math.PI / 180, c = Math.cos(a), d = Math.sin(a), Q = P.map(([x, y]) => [x * c + y * d, -x * d + y * c]);
    const u0 = Math.min(...Q.map(q => q[0])), v0 = Math.min(...Q.map(q => q[1])), Lu = Math.max(...Q.map(q => q[0])) - u0, Lv = Math.max(...Q.map(q => q[1])) - v0;
    const two = s.type !== 'straight', three = s.type === 'three', max = two ? Lv / 2 : Lv, g = s.going;     // two: a flight up each side
    let w = s.width > 0 ? s.width : 0, nm = 0;                                                               // nm: risers of the flight across the end
    if (three) {
      if (s.risers < 6) return { error: 'A three-flight stair needs at least 6 risers.' };
      const most = s.risers - 4, side = m => (Lv - (m - 1) * g) / 2;
      nm = s.mid || 0;
      if (!nm && w) nm = Math.floor((Lv - 2 * w) / g + 1e-6) + 1;
      else if (!nm) for (nm = Math.min(Math.max(Math.round(s.risers / 3), 2), most); nm > 2 && side(nm) < 0.9;) nm--;
      nm = Math.min(Math.max(nm, 2), most);
      if ((w || 0.3) > side(nm) + 1e-6) return { error: `Two side flights and ${nm - 1} goings of ${Math.round(g * 1000)} mm across do not fit: the stairwell is ${Lv.toFixed(2)} m wide.` };
      w = w || side(nm);
    }
    const n1 = two ? Math.ceil((s.risers - nm) / 2) : s.risers, n2 = s.risers - nm - n1, run = (n1 - 1) * g;
    w = w || (two ? max - 0.05 : max);
    if (w > max + 0.02) return { error: `A flight of ${w.toFixed(2)} m does not fit: the stairwell is ${Lv.toFixed(2)} m wide.` };
    w = Math.min(w, max);
    const far = Lu - run - w, start = s.start > 0 ? s.start : three && far >= w ? far : (Lu - run) / 2, end = start + run;
    if (start < 0.3 || Lu - end < 0.3) return { error: `${n1 - 1} goings of ${Math.round(g * 1000)} mm are ${run.toFixed(2)} m long: too long, with the landings, for a stairwell of ${Lu.toFixed(2)} m.` };
    const m = (Lv - w) / 2, right = s.turn === 'right', va = !two ? [m, m + w] : right ? [Lv - w, Lv] : [0, w], vb = !two ? null : right ? [0, w] : [Lv - w, Lv];
    return { two, three, right, n: s.risers, n1, nm, n2, q: three ? (Lv - (nm - 1) * g) / 2 : 0, g, w, start, end, back: two ? end - (n2 - 1) * g : start, Lu, Lv, va, vb,
      world: (u, v) => [(u + u0) * c - (v + v0) * d, (u + u0) * d + (v + v0) * c], local: (x, y) => [x * c + y * d - u0, -x * d + y * c - v0] };
  },
  // Treads: [u0, u1, v0, v1, top]
  steps(S, up) {
    const r = up / S.n, out = [];
    for (let k = 1; k < S.n1; k++) out.push([S.start + (k - 1) * S.g, S.start + k * S.g, S.va[0], S.va[1], k * r]);
    for (let k = 1; k < S.nm; k++) { const a = S.q + (k - 1) * S.g, b = a + S.g; out.push([S.end, S.Lu, S.right ? S.Lv - b : a, S.right ? S.Lv - a : b, (S.n1 + k) * r]); }
    for (let k = 1; k < S.n2; k++) out.push([S.end - k * S.g, S.end - (k - 1) * S.g, S.vb[0], S.vb[1], (S.n1 + S.nm + k) * r]);
    return out;
  },
  // Landings between floors: [u0, u1, v0, v1, top]
  mids(S, up) {
    const r = up / S.n, lo = [0, S.q], hi = [S.Lv - S.q, S.Lv];
    if (S.three) return [[S.end, S.Lu, ...(S.right ? hi : lo), S.n1 * r], [S.end, S.Lu, ...(S.right ? lo : hi), (S.n1 + S.nm) * r]];
    return S.two ? [[S.end, S.Lu, 0, S.Lv, S.n1 * r]] : [];
  },
  // Height of the walking surface above the floor, null over the open well.
  walk(S, up, u, v) {
    const e = 1e-6;
    const on = t => u >= t[0] && u <= t[1] + e && v >= t[2] - e && v <= t[3] + e;
    if (up > 0) {
      for (const t of this.mids(S, up)) if (on(t)) return t[4];
      for (const t of this.steps(S, up)) if (on(t) && u < t[1]) return t[4];
    }
    return u <= S.start + e || (!S.two && u >= S.end - e) ? 0 : null;
  },

  // ── The floors ──
  _P(room, f) { return room.points.map(p => [p.x * f, -p.y * f]); },
  _mid(P) { const x = P.map(p => p[0]), y = P.map(p => p[1]); return [(Math.min(...x) + Math.max(...x)) / 2, (Math.min(...y) + Math.max(...y)) / 2]; },
  // The stair rooms standing over each other, lowest first: [{ fl, room, f, here }]. Same place = middles within 1 m.
  stack(room) {
    const floors = AppState.planFloors(), mine = floors.find(fl => (fl.data.rooms || []).includes(room)) || floors.find(fl => fl.id === AppState.planMarkup.activeFloorId);
    if (!mine) return [];
    const fac = fl => (fl.data.scale && fl.data.scale.factor) || PlanEngine.factor(), m = this._mid(this._P(room, fac(mine))), out = [];
    for (const fl of floors) {
      const f = fac(fl), r = fl === mine ? room : (fl.data.rooms || []).find(q => this.offered(q) && (q.points || []).length >= 3 && (c => Math.hypot(c[0] - m[0], c[1] - m[1]) < 1)(this._mid(this._P(q, f))));
      if (r) out.push({ fl, room: r, f, here: fl === mine });
    }
    return out.sort((a, b) => (a.fl.level || 0) - (b.fl.level || 0));
  },
  // Real height between two floors. (planVerticalRunM adds the cable allowance of the risers, so it is not used here.)
  _rise(a, b) { const lo = Math.min(a, b), hi = Math.max(a, b); return AppState.planFloors().filter(fl => (fl.level || 0) >= lo && (fl.level || 0) < hi).reduce((t, fl) => t + (Number(fl.height) || 0), 0); },
  // Height this storey climbs; 0 on the top floor.
  climb(room, stack = this.stack(room)) {
    const i = stack.findIndex(q => q.here), s = this.read(room); if (i < 0) return 0;
    const next = stack[i + 1], own = Number(stack[i].fl.height) || 3;
    if (s.goes === 'top') return 0;
    if (next) return this._rise(stack[i].fl.level || 0, next.fl.level || 0) || own;
    return s.goes === 'up' ? own : 0;
  },

  // What goes into the lighting request, or null for a level room. The room engine gets `stair` beside the room's own fields.
  request(room) {
    if (!this.on(room)) return null;
    const s = this.read(room), all = this.stack(room), i = all.findIndex(q => q.here); if (i < 0) return null;
    const near = all.slice(Math.max(0, i - 1), i + 2), lev = q => q.fl.level || 0;
    const levels = near.map((q, k) => {
      const L = RoomLighting.read(q.room), up = q.here ? this.climb(room, all) : (near[k + 1] || all[i + 2] ? this._rise(lev(q), lev(near[k + 1] || all[i + 2])) : 0);
      const els = (q.fl.data.elements || []).filter(e => PlanEngine._pointInPoly({ x: e.x, y: e.y }, q.room.points));
      return { z: +((lev(q) < lev(all[i]) ? -1 : 1) * this._rise(lev(q), lev(all[i]))).toFixed(3), up, ceilH: L.ceilH, here: q.here,
        luminaires: els.filter(e => RoomCalc._isCalcLight(e) && RoomCalc.hasPhoto(e)).map(e => Object.assign(RoomCalc.lumOf(e, q.f), { name: e.name || '' })),
        emerg: els.filter(e => EmergCalc._isEm(e) && RoomCalc.hasPhoto(e)).map(e => Object.assign(RoomCalc.lumOf(e, q.f), { emergPct: EmergCalc._pct(e) })) };
    });
    const { goes, ...shape } = s;
    return Object.assign(shape, { standard: RoomLighting.standard(), arrive: i > 0, levels });
  },

  // ── Panel (a tab of the room's Lighting section) ──
  panel(room) {
    const f = PlanEngine.factor(), on = this.on(room), s = this.read(room), e = escHtml;
    const opt = (v, t, cur) => `<option value="${e(v)}"${String(v) === String(cur) ? ' selected' : ''}>${e(t)}</option>`;
    const kind = `<label class="plan-field"><span>This room is</span><select data-st="type" style="width:100%">${opt('', 'A level room (flat floor)', on ? s.type : '')}${Object.entries(this.TYPES).map(([k, t]) => opt(k, t, on ? s.type : '')).join('')}</select></label>`;
    if (!on) return `${kind}<div style="font-size:11px;color:var(--text-muted)">Choose the stair to calculate the light on its treads and landings, with the shadows of the flights.</div>`;
    const num = (k, t, u, step, ph) => `<label class="plan-field"><span>${e(t)}</span><input type="number" data-st="${e(k)}" value="${e(s[k] || '')}" step="${e(step)}" min="${e(this.LIM[k][0])}" max="${e(this.LIM[k][1])}" placeholder="${e(ph || '')}" style="width:100%"><small>${e(u)}</small></label>`;
    const all = this.stack(room), up = this.climb(room, all), S = f ? this.shape(this._P(room, f), s) : null, i = all.findIndex(q => q.here), mm = v => Math.round(v * 1000);
    const dirs = this.DIRS.some(d => d[0] === s.dir) ? this.DIRS : this.DIRS.concat([[s.dir, `${s.dir}°`]]);
    const info = !S ? '' : S.error ? `<div style="font-size:12px;color:#a61b1b" role="alert">${e(S.error)}</div>`
      : `<div style="font-size:12px;margin:6px 0">${up > 0 ? `Climbs <b>${e(up.toFixed(2))} m</b>: ${e(S.n)} risers of <b>${e(mm(up / S.n))} mm</b>. ` : 'Top floor: only its landing is calculated. '}Flight ${e(S.w.toFixed(2))} m wide, landings ${e(S.start.toFixed(2))} m and ${e((S.Lu - S.end).toFixed(2))} m deep.${S.three ? ` Flights of ${e(S.n1)}, ${e(S.nm)} and ${e(S.n2)} risers.` : ''}</div>`;
    const with_ = [all[i - 1], all[i + 1]].filter(Boolean).map(q => q.fl.name);
    return `${kind}
      <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px">
        <label class="plan-field"><span>First flight climbs</span><select data-st="dir" style="width:100%">${dirs.map(([v, t]) => opt(v, t, s.dir)).join('')}</select></label>
        ${s.type !== 'straight' ? `<label class="plan-field"><span>At the landing turn</span><select data-st="turn" style="width:100%">${opt('left', 'Left', s.turn)}${opt('right', 'Right', s.turn)}</select></label>` : ''}
        ${num('risers', 'Risers per storey', '', 1)}${s.type === 'three' ? num('mid', 'Risers across the end', '', 1, 'automatic') : ''}${num('going', 'Going', 'm', 0.005)}
        ${num('width', 'Flight width', 'm', 0.05, 'automatic')}${num('start', 'Floor landing', 'm deep', 0.05, 'automatic')}
        ${num('waist', 'Flight thickness', 'm', 0.01)}${num('slab', 'Landing thickness', 'm', 0.01)}
      </div>
      <label class="plan-field"><span>From this floor the stair</span><select data-st="goes" style="width:100%">${opt('auto', 'Goes up if a floor above has it', s.goes)}${opt('up', 'Goes up', s.goes)}${opt('top', 'Ends here (top floor)', s.goes)}</select></label>
      ${info}
      ${all.length > 1 ? '<button type="button" class="plan-circuit-btn" data-st-copy>Use these settings on every floor of this stair</button>' : ''}
      <div style="font-size:11px;color:var(--text-muted);margin-top:4px">${with_.length ? `Calculated with the flights and fittings of ${e(with_.join(' and '))}. ` : 'No stair found at this place on another floor. '}The plan shows the steps with an arrow going up. Balustrades are left out.</div>`;
  },
  set(room, field, value) {
    if (field === 'type') {
      if (!value) { delete room.stair; return; }
      const f = PlanEngine.factor();
      if (!room.stair) room.stair = this.defaults(room, f || 0.05, Number((AppState.planFloors().find(fl => fl.id === AppState.planMarkup.activeFloorId) || {}).height) || 3);
      if (room.stair.type !== value) Object.assign(room.stair, { type: value, width: 0, start: 0, mid: 0 });   // sizes of another shape seldom fit
      return;
    }
    if (!room.stair || !(field in this.read({ stair: room.stair }))) return;
    room.stair = this.read({ stair: Object.assign({}, room.stair, { [field]: value }) });
  },
  copyAll(room) { let n = 0; for (const q of this.stack(room)) if (!q.here) { q.room.stair = Object.assign({}, this.read(room), { goes: 'auto' }); n++; } return n; },

  bind(el) {
    if (this._bound || !el) return; this._bound = true;
    const of = () => { const w = el.querySelector('[data-rl-room]'); return w && (AppState.planMarkup.rooms || []).find(r => r.id === w.dataset.rlRoom); };
    const done = () => { PlanMarkup.snapshot(); PlanMarkup.markDirty(); PlanMarkup.refreshProps(); PlanEngine.requestDraw({ fg: true }); };
    el.addEventListener('change', ev => { const k = ev.target.dataset && ev.target.dataset.st, room = k && of(); if (room) { this.set(room, k, ev.target.value); done(); } });
    el.addEventListener('click', ev => { const room = ev.target.closest('[data-st-copy]') && of(); if (room) { const n = this.copyAll(room); done(); UI.toast(`Set on ${n} other floor${n === 1 ? '' : 's'}.`, 'success', 3000); } });
  },
  // Lines of the results block and of the report: [label, value].
  rows(res) {
    const t = res && res.stair; if (!t) return [];
    const low = t.parts.reduce((a, b) => (a && a.Em <= b.Em ? a : b), null), out = [];
    if (low) out.push(['Darkest part', `${low.part}, ${Math.round(low.Em)} lx average`]);
    for (const n of ['Landing', 'Half landing', 'First quarter landing', 'Second quarter landing']) { const p = t.parts.find(q => q.part === n); if (p) out.push([n, `${Math.round(p.Em)} lx average, ${Math.round(p.Emin)} lx lowest`]); }
    const tr = t.parts.filter(q => /^Tread/.test(q.part)); if (tr.length) out.push(['Treads, average each', `${Math.round(Math.min(...tr.map(q => q.Em)))} to ${Math.round(Math.max(...tr.map(q => q.Em)))} lx`]);
    return out;
  },

  // ── Plan: the steps and an arrow up, on the Lighting tab ──
  drawPlan(ctx, zoom) {
    const f = PlanEngine.factor(); if (!f) return;
    for (const room of AppState.planMarkup.rooms || []) {
      if (!this.on(room)) continue;
      const S = this.shape(this._P(room, f), this.read(room)); if (S.error) continue;
      const W = (u, v) => { const [x, y] = S.world(u, v); return [x / f, -y / f]; }, line = (...q) => { ctx.beginPath(); q.forEach((p, i) => (i ? ctx.lineTo(...p) : ctx.moveTo(...p))); ctx.stroke(); };
      ctx.save(); ctx.strokeStyle = '#475569'; ctx.lineWidth = 0.8 / zoom;
      for (let k = 0; k < S.n1; k++) line(W(S.start + k * S.g, S.va[0]), W(S.start + k * S.g, S.va[1]));
      for (let k = 0; k < S.nm; k++) { const v = S.right ? S.Lv - S.q - k * S.g : S.q + k * S.g; line(W(S.end, v), W(S.Lu, v)); }
      for (let k = 0; k < S.n2; k++) line(W(S.end - k * S.g, S.vb[0]), W(S.end - k * S.g, S.vb[1]));
      if (S.three) { const v = [S.va, S.vb].flat().sort((a, b) => a - b).slice(1, 3), b = Math.min(S.start, S.back); line(W(b, v[0]), W(S.end, v[0]), W(S.end, v[1]), W(b, v[1])); }   // the open well
      ctx.strokeStyle = '#1d4ed8'; ctx.lineWidth = 1.6 / zoom;
      const a = (S.va[0] + S.va[1]) / 2, b = S.two ? (S.vb[0] + S.vb[1]) / 2 : a, h = (S.end + S.Lu) / 2, way = S.two ? [[S.start / 2, a], [h, a], [h, b], [S.back - 0.15, b]] : [[S.start / 2, a], [S.end + 0.2, a]];
      line(...way.map(p => W(...p)));
      const [t, p] = [way[way.length - 1], way[way.length - 2]], s = Math.sign(t[0] - p[0]) || 1; line(W(t[0] - s * 0.18, t[1] - 0.1), W(...t), W(t[0] - s * 0.18, t[1] + 0.1));
      ctx.restore();
    }
  },
  // ── 3D: this storey's steps as boxes { c, w, d, z, h, rot } in metres ──
  boxes(room, f) {
    const s = this.read(room), S = this.shape(this._P(room, f), s), up = this.climb(room); if (S.error || !(up > 0)) return [];
    const r = up / S.n, wv = s.waist * Math.hypot(r, S.g) / S.g, box = (u0, u1, v0, v1, z0, z1) => ({ c: S.world((u0 + u1) / 2, (v0 + v1) / 2), w: u1 - u0, d: v1 - v0, z: Math.max(0, z0), h: z1 - Math.max(0, z0), rot: s.dir });
    const out = this.steps(S, up).map(t => box(t[0], t[1], t[2], t[3], t[4] - r - wv, t[4]));
    for (const t of this.mids(S, up)) out.push(box(t[0], t[1], t[2], t[3], t[4] - s.slab, t[4]));
    return out;
  },
  height3D(room) { const up = this.climb(room); return up > 0 ? up * ({ half: 1.5, three: 1.7 }[this.read(room).type] || 1.85) : 0; },
  // Height of a ceiling fitting above this floor, for the picture (the engine finds its own).
  lampZ(room, el, f, L) {
    const s = this.read(room), S = this.shape(this._P(room, f), s), up = this.climb(room); if (S.error || !(up > 0)) return null;
    const [u, v] = S.local(el.x * f, -el.y * f), b = this.walk(S, up, u, v); if (b == null) return null;
    if (el.props && el.props.mount === 'wall') return b + (Number(el.props.hangH) > 0 ? +el.props.hangH : 2);
    const all = this.stack(room), i = all.findIndex(q => q.here), last = !all[i + 2] && all[i + 1];       // over the last flight there is only the roof
    if (last && !(u <= S.start || (!S.two && u >= S.end))) return up + RoomLighting.read(all[i + 1].room).ceilH - 0.05;
    const level = !this.steps(S, up).some(t => u >= t[0] && u < t[1] && v >= t[2] && v <= t[3]), r = up / S.n;
    return b + up - (level ? s.slab : r + s.waist * Math.hypot(r, S.g) / S.g) - 0.05;
  },
};
if (typeof module !== 'undefined') module.exports = StairLight;
