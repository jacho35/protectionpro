/* ProtectionPro — PlanSolarGround: ground-mounted solar arrays (Plan › Solar). Pure geometry plus a few helpers.
 *
 * A ground array is a solar roof (`PlanSolar.roofs()`) with `shape: 'ground'`: the outline is the fence line, `setback` the clear
 * strip inside it, and its own fields (defaults in `DEFAULTS`, read through `v(r, k)`):
 *   mount 'fixed' | 'tracker' (single axis, horizontal axis along `trackAxis`, ° true, 0 = north-south), `trackLimit` (±°), `backtrack`
 *   tableUp × tableAcross  modules up the slope (a tracker: across the axis) × along the row, `tableGap` m between tables
 *   pitchMode 'gcr' (row pitch = collector width ÷ `gcr`) | 'shadefree' (no row shades the next at the design hour, from the engine's
 *     /solar-row-spacing with the slope) | 'fixed' (`pitchM`, m)
 *   tilt / azimuth (fixed racks, true), clearance (m, the low edge above the ground; a tracker's hub is clearance + width/2 · sin limit)
 *   grade (%) and aspect (° true, the way the ground falls), or the site's survey (`settings.solar.terrain`, see `terrain*`)
 *   maxTableSlope (%, a table on steeper ground is left out), bifacial (factor, null = the module's own, 0 = off), albedo
 *   stations [{id, kind 'inv' | 'mv', x, y}] (world): inverter / MV stations the stringing measures cables to
 * Frame: metres, x east, y north in the PLAN's frame (`Roof3D.toMetres`), like the roofs.
 *
 * `layout(r, poly, mod, pitch, max, ex)` lays whole tables in rows and returns the modules as quads of [x, y, z] corners (the same shape
 * Roof3D.layoutRacks gives, so the plan, the 3D view, the aisles and the annual shading take them as they are), each with `ri` (row),
 * `ci` (table column), `ti` (table), `tu` / `ta` (place in the table) and, on a tracker, `piv` (axis offset and hub height). `rotate`
 * turns a tracker's modules to an angle; `trackerAngle` is the engine's formula (solar_hourly.tracker_angles) for the 3D view.
 * `strings` / `cables` / `quantities` are the electrical layout and the take-off the Ground card, the BOQ and the cable sizing read.
 * Node tests: testing/unit/plansolarground.test.js.
 */
const PlanSolarGround = {
  DEFAULTS: {
    mount: 'fixed', tilt: 25, setback: 5, tableUp: 2, tableAcross: 28, tableGap: 0.5, pitchMode: 'gcr', gcr: 0.4, pitchM: 10,
    clearance: 0.6, grade: 0, aspect: 0, trackAxis: 0, trackLimit: 55, backtrack: true, bifacial: null, albedo: 0.2, maxTableSlope: 15,
  },
  PILE_SPACING_FIXED: 3.5,      // m between the posts of a fixed table, two rows of posts when two or more modules up
  PILE_SPACING_TRACKER: 7.0,    // m between the piles of a tracker row
  TAIL_M: 2,                    // m of cable at each end of a measured run (into the box, up the table)

  isGround(r) { return !!r && r.shape === 'ground'; },
  v(r, k) { const x = r ? r[k] : undefined; return x === undefined || x === null || x === '' ? this.DEFAULTS[k] : x; },
  num(r, k) { const n = +this.v(r, k); return Number.isFinite(n) ? n : +this.DEFAULTS[k]; },
  tracker(r) { return this.v(r, 'mount') === 'tracker'; },
  // The racks face the equator by default: north in the southern hemisphere.
  equatorAz(lat) { return lat != null && lat > 0 ? 180 : 0; },

  // A roof turned into (or made as) a ground array: the ground's own defaults where it has none.
  init(r, lat) {
    r.shape = 'ground';
    for (const [k, d] of Object.entries(this.DEFAULTS)) if (r[k] === undefined && d !== null) r[k] = d;
    if (r.setback == null || +r.setback < 1) r.setback = this.DEFAULTS.setback;
    if (r.tilt == null || +r.tilt === 15) r.tilt = this.DEFAULTS.tilt;
    if (r.azimuth == null) r.azimuth = this.equatorAz(lat);
    r.eave = 0; r.slopeOk = true;
    return r;
  },

  // ── Tables ──
  // `mod` = PlanSolar.modFor(r, panel): len / wid as laid (portrait or landscape), gap in m.
  dims(r, mod) {
    const up = Math.max(1, Math.round(this.num(r, 'tableUp'))), across = Math.max(1, Math.round(this.num(r, 'tableAcross'))), g = Math.max(0, +mod.gap || 0);
    return { up, across, gap: g, slant: up * mod.len + (up - 1) * g, tlen: across * mod.wid + (across - 1) * g };
  },
  tiltOf(r) { return this.tracker(r) ? 0 : Math.max(0, Math.min(60, this.num(r, 'tilt'))); },
  // The hub height of a tracker: the low edge stays `clearance` above the ground at the rotation limit.
  hub(r, mod) { const d = this.dims(r, mod); return this.num(r, 'clearance') + d.slant / 2 * Math.sin(Math.max(0, this.num(r, 'trackLimit')) * Math.PI / 180); },

  // The layout's axes on the plan (Roof3D.axes): u across the rows (a fixed array: toward its face, the low edge), w along them.
  // `az(r)` is the plan bearing u points along (Roof3D.boundaries and the aisle tools take it).
  az(r) { return this.tracker(r) ? (((this.num(r, 'trackAxis') + PlanSolar.northAngle() + 90) % 360) + 360) % 360 : PlanSolar.planAz(r); },
  axes(r) { return Roof3D.axes(this.az(r)); },

  // ── The ground ──
  // The ground rises k metres per metre toward the face of the rows (fixed racks): -grade × cos(aspect − azimuth), both true.
  slopeK(r) {
    const t = this.terrainFit(r);
    const grade = t ? t.grade : this.num(r, 'grade'), aspect = t ? t.aspect : this.num(r, 'aspect');
    return -grade / 100 * Math.cos((aspect - this.num(r, 'azimuth')) * Math.PI / 180);
  },
  // Height of the ground (m, relative) at a plan point in metres: the site survey when there is one, else the array's own plane.
  zAt(r, x, y, c) {
    const T = this.terrainPts();
    if (T.length >= 3) return this.terrainZ(T, x, y) - this.terrainRef(T);
    const g = this.num(r, 'grade') / 100; if (!g) return 0;
    const b = (this.num(r, 'aspect') + PlanSolar.northAngle()) * Math.PI / 180, d = [Math.sin(b), Math.cos(b)];
    return -g * ((x - c[0]) * d[0] + (y - c[1]) * d[1]);
  },
  centre(poly) { return poly.reduce((a, q) => [a[0] + q[0] / poly.length, a[1] + q[1] / poly.length], [0, 0]); },

  // ── Row pitch ──
  // {pitch (m on plan), gcr, mode}. `sunEl` = the sun's elevation at the design hour (°, from the engine) for 'shadefree'; without it a
  // shade-free pitch is pending. A tracker's rows are spaced by GCR or a fixed pitch (backtracking keeps them clear of each other).
  pitch(r, mod, sunEl) {
    const d = this.dims(r, mod), b = this.tiltOf(r) * Math.PI / 180, run = d.slant * Math.cos(b);
    let mode = this.v(r, 'pitchMode'); if (this.tracker(r) && mode === 'shadefree') mode = 'gcr';
    let p;
    if (mode === 'fixed') p = this.num(r, 'pitchM');
    else if (mode === 'shadefree') {
      if (sunEl == null) return { pitch: null, gcr: null, mode, pending: true };
      p = this.shadeFreePitch(d.slant, this.tiltOf(r), sunEl, this.slopeK(r));
      if (p == null) return { pitch: null, gcr: null, mode, error: 'The ground rises faster than the sun\'s rays at the design hour: use a GCR or a fixed pitch.' };
    } else p = d.slant / Math.max(0.1, Math.min(0.95, this.num(r, 'gcr')));
    p = Math.max(p, run + 0.2);
    return { pitch: p, gcr: d.slant / p, mode };
  },
  // L cos b + L sin b / (tan a − k): the engine's row_spacing formula (solar_pv.py), k the ground's rise per metre toward the rows' face.
  shadeFreePitch(L, tiltDeg, sunElDeg, k) {
    const b = tiltDeg * Math.PI / 180, den = Math.tan(sunElDeg * Math.PI / 180) - (k || 0);
    if (den <= 0.02) return null;
    return L * Math.cos(b) + L * Math.sin(b) / den;
  },

  // ── Layout ──
  // Whole tables in rows inside the setback and outside the keep-outs (under `max` the last one is part filled, column by column). `pitch` from `pitch()`; on a survey a shade-free pitch is worked
  // out row by row from the local slope (`sunEl` given). Returns {mods, tables, excluded (tables left out for the slope), rows}.
  layout(r, poly, mod, pitch, max, ex, sunEl) {
    const { u, w } = this.axes(r), d = this.dims(r, mod), trk = this.tracker(r), b = this.tiltOf(r) * Math.PI / 180;
    const run = trk ? d.slant : d.slant * Math.cos(b), setback = Math.max(0, this.num(r, 'setback'));
    const ss = poly.map(p => p[0] * u[0] + p[1] * u[1]), vs = poly.map(p => p[0] * w[0] + p[1] * w[1]);
    const smax = Math.max(...ss), smin = Math.min(...ss), vmin = Math.min(...vs), vmax = Math.max(...vs);
    const at = (vv, s) => [w[0] * vv + u[0] * s, w[1] * vv + u[1] * s];
    const c = this.centre(poly), z = (x, y) => this.zAt(r, x, y, c), cuts = mod.cuts || {}, aisleOf = (list, k) => (list || []).find(a => +a.after === k);
    const sh = Roof3D.alignShare(r.modAlign), colSpace = vmax - vmin - 2 * setback;
    const ct = Roof3D.track(colSpace, d.tlen, Math.max(0, this.num(r, 'tableGap')), (cuts.col || []));
    const vOff = sh.h * ct.slack;
    const survey = this.terrainPts().length >= 3 && !trk && this.v(r, 'pitchMode') === 'shadefree' && sunEl != null;
    // the rows' low edges from the face side, each pitch on from the last (an aisle widens the gap after its row)
    const rows = [];
    let s0 = smax - setback;
    for (let k = 0; k < 2000 && s0 - run >= smin + setback - 1e-9; k++) {
      rows.push(s0);
      let pk = pitch;
      if (survey) {                                                   // the local slope across this row, from the survey
        const a = at((vmin + vmax) / 2, s0), bb = at((vmin + vmax) / 2, s0 - run - 1);
        const kk = (z(a[0], a[1]) - z(bb[0], bb[1])) / (run + 1);
        const p2 = this.shadeFreePitch(d.slant, this.tiltOf(r), sunEl, kk); if (p2) pk = Math.max(run + 0.2, p2);
      }
      const ai = aisleOf(cuts.row, k + 1);
      s0 -= pk + (ai ? Math.max(0, ai.w - (pk - run)) : 0);
    }
    const slack = rows.length ? rows[rows.length - 1] - run - (smin + setback) : 0, sOff = sh.v * Math.max(0, slack);
    const mods = [], tables = [], lim = Math.max(1, this.num(r, 'maxTableSlope')) / 100, hub = trk ? this.hub(r, mod) : 0;
    let excluded = 0, ti = 0;
    const clr = this.num(r, 'clearance');
    rowLoop:
    for (let k = 0; k < rows.length; k++) {
      const top = rows[k] - sOff;
      for (let j = 0; j < ct.pos.length; j++) {
        const v0 = vmin + setback + vOff + ct.pos[j];
        const quad = [at(v0, top), at(v0 + d.tlen, top), at(v0 + d.tlen, top - run), at(v0, top - run)];
        if (!quad.every(p => Roof3D._usable(p, poly, setback - 1e-6)) || Roof3D.hitsKeepout(quad, ex)) continue;
        const za = z(...at(v0, top - run / 2)), zb = z(...at(v0 + d.tlen, top - run / 2));
        if (Math.abs(za - zb) / d.tlen > lim + 1e-9) { excluded++; continue; }
        if (mods.length >= max) break rowLoop;
        const room = max - mods.length;                                   // under a panel limit the last table is filled only as far as the limit
        const tab = { ti, ri: k, ci: j, quad, n: Math.min(room, d.up * d.across), z: (za + zb) / 2 };
        for (let ia = 0, put = 0; ia < d.across; ia++) {
          for (let iu = 0; iu < d.up && put < room; iu++, put++) {
            const va = v0 + ia * (mod.wid + d.gap), vb = va + mod.wid;
            let m;
            if (trk) {
              const sa = top - iu * (mod.len + d.gap), sb = sa - mod.len, ax = top - d.slant / 2, cz = z(...at((va + vb) / 2, ax)) + hub;
              m = [[...at(va, sa), cz], [...at(vb, sa), cz], [...at(vb, sb), cz], [...at(va, sb), cz]];
              m.piv = { s: ax, z: cz };
            } else {
              const a0 = iu * (mod.len + d.gap), sLo = top - a0 * Math.cos(b), sHi = sLo - mod.len * Math.cos(b);
              const g0 = z(...at((va + vb) / 2, top)) + clr, zLo = g0 + a0 * Math.sin(b), zHi = zLo + mod.len * Math.sin(b);
              m = [[...at(va, sLo), zLo], [...at(vb, sLo), zLo], [...at(vb, sHi), zHi], [...at(va, sHi), zHi]];
            }
            m.ri = k; m.ci = j; m.ti = ti; m.tu = iu; m.ta = ia;
            mods.push(m);
          }
        }
        tables.push(tab); ti++;
      }
    }
    return { mods, tables, excluded, rows: rows.length };
  },

  // ── Trackers ──
  // The rotation (° from flat, + toward the side across the axis at axis + 90°) for the sun at (azimuth, elevation) true, as the engine
  // turns it: true tracking, backtracking when cos θ_T < GCR, held within ±limit, flat while the sun is down.
  trackerAngle(sunAz, sunEl, axisAz, limit, backtrack, gcr) {
    if (!(sunEl > 0)) return 0;
    const a = sunAz * Math.PI / 180, e = sunEl * Math.PI / 180, ga = axisAz * Math.PI / 180;
    const sx = Math.cos(e) * Math.sin(a), sy = Math.cos(e) * Math.cos(a), sz = Math.sin(e);
    const tt = Math.atan2(sx * Math.cos(ga) - sy * Math.sin(ga), sz);
    let th = tt;
    if (backtrack) { const c = Math.abs(Math.cos(tt)) / Math.max(1e-3, gcr); if (c < 1) th = tt - Math.sign(tt) * Math.acos(c); }
    const lim = Math.max(0, limit) * Math.PI / 180;
    return Math.max(-lim, Math.min(lim, th)) * 180 / Math.PI;
  },
  // The modules of a tracker turned to `deg` about their own axis (a new list; the flat one is kept as it is). `u` = the layout's u.
  rotate(mods, u, deg) {
    const t = deg * Math.PI / 180, ct = Math.cos(t), st = Math.sin(t);
    return mods.map(m => {
      if (!m.piv) return m;
      const out = m.map(q => {
        const dd = q[0] * u[0] + q[1] * u[1] - m.piv.s;
        return [q[0] - u[0] * dd * (1 - ct), q[1] - u[1] * dd * (1 - ct), m.piv.z - dd * st];
      });
      Object.assign(out, { ri: m.ri, ci: m.ci, ti: m.ti, tu: m.tu, ta: m.ta, arr: m.arr, piv: m.piv });
      return out;
    });
  },

  // ── What the engine is told ──
  // The mount for /solar-size and /solar-shading (solar_hourly.mount_of).
  mountFor(r, mod, pitch, panel) {
    const d = this.dims(r, mod), bf = r.bifacial == null || r.bifacial === '' ? (panel && +panel.bif > 0 ? +panel.bif : 0) : Math.max(0, Math.min(1, +r.bifacial));
    return { type: this.tracker(r) ? 'tracker' : 'fixed', gcr: Math.round(Math.max(0.05, Math.min(0.95, pitch ? d.slant / pitch : this.num(r, 'gcr'))) * 1000) / 1000,
      axis_azimuth_deg: ((this.num(r, 'trackAxis') % 180) + 180) % 180, max_angle_deg: this.num(r, 'trackLimit'), backtrack: this.v(r, 'backtrack') !== false,
      albedo: this.num(r, 'albedo'), bifaciality: bf, clearance_m: this.num(r, 'clearance'), width_m: Math.round(d.slant * 1000) / 1000 };
  },

  // ── Survey (G5): spot heights for the whole site, `settings.solar.terrain = {points: [{x, y, z}] (world, z in m)}` ──
  _store() { return typeof PlanSolar !== 'undefined' ? PlanSolar._store() : null; },
  terrainPts() {
    const st = this._store(), T = st && st.terrain && Array.isArray(st.terrain.points) ? st.terrain.points : [];
    const f = typeof PlanEngine !== 'undefined' ? PlanEngine.factor() : null; if (!f || T.length < 3) return [];
    if (this._tarr === T && this._tf === f) return this._tm;                    // every edit stores a new list (setTerrain), so the list itself is the key
    this._tarr = T; this._tf = f; this._tk = (this._tk || 0) + 1; this._tm = T.filter(p => Number.isFinite(+p.x) && Number.isFinite(+p.y) && Number.isFinite(+p.z)).map(p => [p.x * f, -p.y * f, +p.z]);
    this._tref = null;
    return this._tm;
  },
  terrainRef(T) { if (this._tref == null) this._tref = T.reduce((a, p) => a + p[2], 0) / T.length; return this._tref; },
  // Inverse-distance weighting over the nearest 8 points (power 2); a point on a survey point takes its height.
  terrainZ(T, x, y) {
    const near = [];
    for (const p of T) {
      const d2 = (p[0] - x) ** 2 + (p[1] - y) ** 2; if (d2 < 1e-8) return p[2];
      if (near.length < 8) { near.push([d2, p[2]]); near.sort((a, b) => a[0] - b[0]); }
      else if (d2 < near[7][0]) { near[7] = [d2, p[2]]; near.sort((a, b) => a[0] - b[0]); }
    }
    let s = 0, wsum = 0; for (const [d2, zz] of near) { const wt = 1 / d2; s += wt * zz; wsum += wt; }
    return wsum ? s / wsum : 0;
  },
  // The best-fit plane of the survey over a ground array: {grade %, aspect ° true (the way it falls)}, or null without a survey.
  terrainFit(r) {
    const T = this.terrainPts(); if (T.length < 3 || !r || !r.points || typeof PlanEngine === 'undefined') return null;
    const f = PlanEngine.factor(); if (!f) return null;
    const poly = Roof3D.toMetres(r.points, f), xs = poly.map(p => p[0]), ys = poly.map(p => p[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys), n = 6, P = [];
    for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) { const x = x0 + (x1 - x0) * i / n, y = y0 + (y1 - y0) * j / n; P.push([x, y, this.terrainZ(T, x, y)]); }
    return this.fitPlane(P);
  },
  // Least-squares plane z = a x + b y + c through points [x, y, z] (plan metres): {grade (%), aspect (° true, downhill)}.
  fitPlane(P) {
    let sx = 0, sy = 0, sz = 0, sxx = 0, syy = 0, sxy = 0, sxz = 0, syz = 0; const n = P.length;
    for (const [x, y, zz] of P) { sx += x; sy += y; sz += zz; sxx += x * x; syy += y * y; sxy += x * y; sxz += x * zz; syz += y * zz; }
    const mx = sx / n, my = sy / n, mz = sz / n, cxx = sxx / n - mx * mx, cyy = syy / n - my * my, cxy = sxy / n - mx * my, cxz = sxz / n - mx * mz, cyz = syz / n - my * mz;
    const det = cxx * cyy - cxy * cxy; if (Math.abs(det) < 1e-12) return { grade: 0, aspect: 0 };
    const a = (cxz * cyy - cyz * cxy) / det, b = (cyz * cxx - cxz * cxy) / det, g = Math.hypot(a, b);
    const planB = Math.atan2(-a, -b) * 180 / Math.PI, north = typeof PlanSolar !== 'undefined' ? PlanSolar.northAngle() : 0;
    return { grade: Math.round(g * 10000) / 100, aspect: g ? Math.round((((planB - north) % 360) + 360) % 360 * 10) / 10 : 0 };
  },
  // Survey points from text: "x, y, z" per line (comma, semicolon, tab or space), in the imported drawing's coordinates when the plan
  // has a DXF (`PlanDxfImport.worldOf`), else in metres from the plan's origin. Returns {points (world), bad (lines skipped)}.
  parseSurvey(text, toWorld) {
    const out = [], f = typeof PlanEngine !== 'undefined' ? PlanEngine.factor() : 1; let bad = 0;
    for (const line of String(text || '').split(/\r?\n/)) {
      const s = line.trim(); if (!s || /^[#/]/.test(s)) continue;
      const n = s.split(/[\s,;\t]+/).map(Number);
      if (n.length < 3 || !n.slice(0, 3).every(Number.isFinite)) { bad++; continue; }
      const w = toWorld ? toWorld(n[0], n[1]) : { x: n[0] / (f || 1), y: -n[1] / (f || 1) };
      out.push({ x: w.x, y: w.y, z: n[2] });
    }
    return { points: out, bad };
  },
  setTerrain(points) {
    const st = this._store(); if (!st) return;
    st.terrain = points && points.length ? { points: points.slice() } : null;
    if (typeof PlanSolar !== 'undefined') PlanSolar._changed();
  },

  // ── Electrical layout (G4) ──
  // Modules in stringing order: row by row (alternate rows run back), table by table, each table up-row by up-row snaking.
  order(mods) {
    const idx = mods.map((m, i) => i);
    idx.sort((a, b) => {
      const p = mods[a], q = mods[b];
      if (p.ri !== q.ri) return p.ri - q.ri;
      const dir = p.ri % 2 ? -1 : 1;
      if (p.ci !== q.ci) return dir * (p.ci - q.ci);
      if (p.tu !== q.tu) return p.tu - q.tu;
      return (p.tu % 2 ? -1 : 1) * dir * (p.ta - q.ta);
    });
    return idx;
  },
  // Strings of `per` modules in that order: [{n, mods: [index], a: [x, y] first module centre, b: last}] and the modules left over.
  strings(mods, per) {
    per = Math.max(1, Math.round(per || 1));
    const ord = this.order(mods), out = [], cen = (m) => [m.reduce((s, q) => s + q[0] / m.length, 0), m.reduce((s, q) => s + q[1] / m.length, 0)];
    for (let k = 0; k + per <= ord.length; k += per) { const ids = ord.slice(k, k + per); out.push({ n: per, mods: ids, a: cen(mods[ids[0]]), b: cen(mods[ids[ids.length - 1]]) }); }
    return { strings: out, left: ord.length % per };
  },
  // A cable run along the array's own axes (along the rows, then across them on the access road): |Δu| + |Δw| + a tail at each end.
  runM(p, q, ax) { return Math.abs((p[0] - q[0]) * ax.u[0] + (p[1] - q[1]) * ax.u[1]) + Math.abs((p[0] - q[0]) * ax.w[0] + (p[1] - q[1]) * ax.w[1]) + 2 * this.TAIL_M; },
  // The stations of a ground array in metres: [{id, kind, p: [x, y]}]; none placed = one inverter station at the middle of the array.
  stationsM(r, f, mods) {
    const st = (r.stations || []).filter(s => Number.isFinite(+s.x) && Number.isFinite(+s.y)).map(s => ({ id: s.id, kind: s.kind === 'mv' ? 'mv' : 'inv', p: [s.x * f, -s.y * f], auto: false }));
    if (!st.some(s => s.kind === 'inv') && mods.length) {
      const c = mods.reduce((a, m) => [a[0] + m[0][0] / mods.length, a[1] + m[0][1] / mods.length], [0, 0]);
      st.push({ id: 'auto', kind: 'inv', p: c, auto: true });
    }
    return st;
  },
  // The DC string cables (one way, from the nearer end of each string to the nearest inverter station) and the AC runs from each
  // inverter station to the nearest MV station: {dc: [{string, m, to}], longest, mean, dcTotal (both conductors), ac: [{from, m}], acTotal}.
  cables(r, mods, per, f) {
    const ax = this.axes(r), S = this.strings(mods, per), st = this.stationsM(r, f, mods), inv = st.filter(s => s.kind === 'inv'), mv = st.filter(s => s.kind === 'mv');
    const dc = S.strings.map((s, i) => {
      let best = null;
      for (const t of inv) for (const end of [s.a, s.b]) { const m = this.runM(end, t.p, ax); if (!best || m < best.m) best = { string: i + 1, m, to: t.id }; }
      return best || { string: i + 1, m: 0, to: null };
    });
    const ac = mv.length ? inv.map(t => { let m = Infinity; for (const q of mv) m = Math.min(m, this.runM(t.p, q.p, ax)); return { from: t.id, m }; }) : [];
    const sum = dc.reduce((a, x) => a + x.m, 0);
    return { strings: S.strings.length, left: S.left, dc, longest: dc.reduce((a, x) => Math.max(a, x.m), 0), mean: dc.length ? sum / dc.length : 0,
      dcTotal: 2 * sum, ac, acTotal: ac.reduce((a, x) => a + x.m, 0), stations: st };
  },
  // The take-off of one ground array: tables, modules, piles, fence (the outline) and the area.
  quantities(r, lay, mod, f) {
    const d = this.dims(r, mod), n = lay.tables.length, trk = this.tracker(r);
    const perTable = trk ? Math.ceil(d.tlen / this.PILE_SPACING_TRACKER) + 1 : (Math.ceil(d.tlen / this.PILE_SPACING_FIXED) + 1) * (d.up >= 2 ? 2 : 1);
    let fence = 0, area = 0;
    if (f && r.points && r.points.length >= 3) {
      const P = Roof3D.toMetres(r.points, f);
      for (let i = 0; i < P.length; i++) { const a = P[i], b = P[(i + 1) % P.length]; fence += Math.hypot(b[0] - a[0], b[1] - a[1]); area += a[0] * b[1] - b[0] * a[1]; }
      area = Math.abs(area) / 2;
    }
    return { tables: n, modules: lay.mods.length, perTable: d.up * d.across, piles: n * perTable, pilesPerTable: perTable, fenceM: fence, areaM2: area,
      table: trk ? `${d.up}P × ${d.across} tracker` : `${d.up}${PlanSolar.orient(r) === 'landscape' ? 'L' : 'P'} × ${d.across}`, tableLenM: d.tlen };
  },

  // ── Summary of a placed ground array (the Ground card, the BOQ): null until it is laid out ──
  summary(r) {
    if (typeof PlanSolarArray === 'undefined' || typeof Solar === 'undefined' || !r.array) return null;
    const f = PlanEngine.factor(); if (!f) return null;
    const lay = PlanSolarArray.layout(r); if (lay.pending || !lay.ground) return null;
    const c = Solar.cfg(), p = Solar.panel(c), mp = PlanSolar.modFor(r, p);
    const q = this.quantities(r, { tables: lay.ground.tables, mods: lay.mods }, mp, f);
    const cb = lay.mods.length ? this.cables(r, lay.mods, +c.perString || 1, f) : null;
    return Object.assign(q, { kwp: lay.mods.length * p.w / 1000, pitch: lay.ground.pitch, gcr: lay.ground.gcr, rows: lay.ground.rows, excluded: lay.ground.excluded,
      error: lay.ground.error, cables: cb, mount: this.mountFor(r, mp, lay.ground.pitch, p) });
  },

  // ── Drawing: the survey's spot heights (when there is a survey) ──
  drawTerrain(ctx, zoom) {
    const st = this._store(), T = st && st.terrain && st.terrain.points; if (!T || !T.length) return;
    const u = 1 / zoom, tool = typeof PlanTools !== 'undefined' && PlanTools.active && PlanTools.active.id === 'solarspot';
    if (!tool && T.length > 400) return;                                        // a dense survey shows only while its tool is armed
    ctx.save(); ctx.strokeStyle = '#4d7c0f'; ctx.fillStyle = '#365314'; ctx.lineWidth = 1.2 * u; ctx.font = `${10 * u}px sans-serif`; ctx.textAlign = 'left';
    for (const p of T) {
      const s = 4 * u; ctx.beginPath(); ctx.moveTo(p.x - s, p.y); ctx.lineTo(p.x + s, p.y); ctx.moveTo(p.x, p.y - s); ctx.lineTo(p.x, p.y + s); ctx.stroke();
      ctx.fillText((+p.z).toFixed(2), p.x + 5 * u, p.y - 3 * u);
    }
    ctx.restore();
  },
  // The survey's point nearest a world point within `px` screen pixels, as an index, or -1.
  spotAt(pt, zoom, px) {
    const st = this._store(), T = (st && st.terrain && st.terrain.points) || [], tol = (px || 8) / zoom;
    let best = -1, bd = tol;
    T.forEach((p, i) => { const d = Math.hypot(p.x - pt.x, p.y - pt.y); if (d <= bd) { bd = d; best = i; } });
    return best;
  },
  // Text survey (CSV x, y, z) into the site: drawing coordinates when the plan has a DXF, else metres from the plan's origin.
  importSurvey(text) {
    const d = typeof PlanDxfImport !== 'undefined' ? PlanDxfImport.list()[0] : null;
    const res = this.parseSurvey(text, d ? (x, y) => PlanDxfImport.worldOf(d, x, y) : null);
    if (res.points.length) this.setTerrain(res.points);
    return res;
  },
  // The station under a point (world), or null: {roof, i}.
  stationAt(pt, zoom) {
    const tol = 11 / zoom;
    for (const r of PlanSolar.roofs()) for (let i = 0; i < (r.stations || []).length; i++) { const t = r.stations[i]; if (Math.abs(t.x - pt.x) <= tol && Math.abs(t.y - pt.y) <= tol) return { roof: r, i }; }
    return null;
  },
  _after(r) {
    if (typeof PlanSolarArray !== 'undefined' && r) PlanSolarArray._layouts.delete(r.id);
    PlanSolar._changed();
    if (typeof RoofEditor !== 'undefined' && RoofEditor.on) { RoofEditor.renderPanel(); if (typeof Roof3D !== 'undefined') Roof3D.refresh(); }
  },
};

if (typeof PlanTools !== 'undefined') {
  // Ground array: click the corners of the fence line (Enter or the first corner closes, Backspace takes a corner back, Esc stops); the
  // array is laid out at once with the ground defaults and picked.
  PlanTools.register({
    id: 'solarground', cursor: 'crosshair', _pts: [], _cur: null,
    onActivate() { this._pts = []; this._cur = null; },
    cancel() { this._pts = []; this._cur = null; PlanEngine.requestDraw({ fg: true }); },
    onDown(pt) {
      const q = PlanTools.snap(pt, { wantElements: false }) || pt, tol = 10 / Math.max(PlanEngine.view.zoom, 1e-6);
      if (this._pts.length >= 3 && Math.hypot(q.x - this._pts[0].x, q.y - this._pts[0].y) <= tol) { this._finish(); return; }
      this._pts.push({ x: q.x, y: q.y }); PlanEngine.requestDraw({ fg: true });
    },
    onMove(pt) { this._cur = PlanTools.snap(pt, { wantElements: false }) || pt; if (this._pts.length) PlanEngine.requestDraw({ fg: true }); },
    _finish() {
      if (this._pts.length < 3) { UI.toast('A ground array needs at least three corners.', 'warn', 3000); return true; }
      const r = PlanSolar.addGround(this._pts);
      this._pts = []; this._cur = null;
      r.array = true; r.use = true;
      PlanSolarArray.sel = r.id; PlanSolar.sel.clear(); PlanSolar.sel.add(r.id);
      PlanSolarGround._after(r); PlanSolarArray._queue();
      if (!PlanEngine.factor()) UI.toast('Calibrate the plan scale so the array has a size.', 'warn', 4000);
      PlanTools.set('select'); PlanSolar._selChanged();
      return true;
    },
    onKey(e) {
      if (e.key === 'Escape') { this.cancel(); PlanTools.set('select'); return true; }
      if (e.key === 'Enter') return this._finish();
      if (e.key === 'Backspace' && this._pts.length) { this._pts.pop(); PlanEngine.requestDraw({ fg: true }); return true; }
      return false;
    },
    drawOverlay(ctx, zoom) {
      if (!this._pts.length) return;
      ctx.save(); ctx.strokeStyle = '#3f6212'; ctx.lineWidth = 2 / zoom; ctx.setLineDash([2 / zoom, 3 / zoom, 10 / zoom, 3 / zoom]);
      ctx.beginPath(); ctx.moveTo(this._pts[0].x, this._pts[0].y);
      for (const p of this._pts.slice(1)) ctx.lineTo(p.x, p.y);
      if (this._cur) ctx.lineTo(this._cur.x, this._cur.y);
      ctx.stroke(); ctx.setLineDash([]); ctx.fillStyle = '#3f6212';
      for (const p of this._pts) { ctx.beginPath(); ctx.arc(p.x, p.y, 3.5 / zoom, 0, 7); ctx.fill(); }
      const f = PlanEngine.factor();
      if (f && this._cur && this._pts.length >= 2) {                               // the fence length so far
        let L = 0; const P = this._pts.concat([this._cur]); for (let i = 1; i < P.length; i++) L += Math.hypot(P[i].x - P[i - 1].x, P[i].y - P[i - 1].y);
        ctx.font = `600 ${12 / zoom}px sans-serif`; ctx.fillText('Fence ' + Math.round(L * f) + ' m', this._cur.x + 10 / zoom, this._cur.y - 8 / zoom);
      }
      ctx.restore();
    },
  });

  // Station: a click inside a ground array puts an inverter station there (`opts.kind` 'mv' an MV station); a drag moves a station;
  // Alt-click removes one (the subtract meaning). Esc stops.
  PlanTools.register({
    id: 'solarstation', cursor: 'crosshair', _drag: null,
    kind() { return (PlanTools.opts && PlanTools.opts.kind) === 'mv' ? 'mv' : 'inv'; },
    onActivate() { this._drag = null; },
    cancel() { this._drag = null; },
    onDown(pt, e) {
      const z = PlanEngine.view.zoom, hit = PlanSolarGround.stationAt(pt, z);
      if (hit && e && e.altKey) { hit.roof.stations.splice(hit.i, 1); PlanSolarGround._after(hit.roof); return; }
      if (hit) { this._drag = hit; return; }
      if (e && e.altKey) return;
      const r = PlanSolarArray.roofAt(pt);
      if (!r || !PlanSolar.isGround(r)) { UI.toast('Click inside a ground array: a station belongs to the array it stands in.', 'info', 3000); return; }
      const kind = this.kind(), n = (r.stations || []).filter(t => t.kind === kind).length + 1;
      (r.stations = r.stations || []).push({ id: AppState.planGenId('pmst'), kind, x: pt.x, y: pt.y, name: (kind === 'mv' ? 'MV station ' : 'Inverter station ') + n });
      PlanSolarGround._after(r);
    },
    onMove(pt) { if (!this._drag) return; const t = this._drag.roof.stations[this._drag.i]; t.x = pt.x; t.y = pt.y; PlanEngine.requestDraw({ fg: true }); },
    onUp() { if (!this._drag) return; const r = this._drag.roof; this._drag = null; PlanSolarGround._after(r); },
    onKey(e) { if (e.key === 'Escape') { this.cancel(); if (typeof SolarBar !== 'undefined') SolarBar.pick('select'); else PlanTools.set('select'); return true; } return false; },
  });

  // Spot height: a click asks for the ground level there (m) and adds it to the site's survey; a click on a point changes it, Alt-click
  // removes it. Esc stops. A whole survey comes in as text on the Ground card.
  PlanTools.register({
    id: 'solarspot', cursor: 'crosshair',
    async onDown(pt, e) {
      const st = PlanSolarGround._store(); if (!st) return;
      const T = (st.terrain && st.terrain.points) || [], i = PlanSolarGround.spotAt(pt, PlanEngine.view.zoom, 9);
      if (i >= 0 && e && e.altKey) { T.splice(i, 1); PlanSolarGround.setTerrain(T.slice()); PlanSolarGround._after(null); return; }
      if (e && e.altKey) return;
      const v = await UI.prompt(i >= 0 ? 'Ground level at this point (m)' : 'Ground level here (m, any datum: only the differences count)', i >= 0 ? String(T[i].z) : (T.length ? String(T[T.length - 1].z) : '100'));
      if (v == null || !Number.isFinite(parseFloat(v))) return;
      if (i >= 0) T[i].z = parseFloat(v); else T.push({ x: pt.x, y: pt.y, z: parseFloat(v) });
      PlanSolarGround.setTerrain(T.slice()); PlanSolarArray._layouts.clear(); PlanSolarGround._after(null);
    },
    onKey(e) { if (e.key === 'Escape') { if (typeof SolarBar !== 'undefined') SolarBar.pick('select'); else PlanTools.set('select'); return true; } return false; },
  });
}

if (typeof module !== 'undefined' && module.exports) module.exports = PlanSolarGround;
