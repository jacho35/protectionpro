/**
 * PlanBdFire — the fire detection engine of the Building auto design (pure, in metres,
 * node-testable: testing/unit/bdfire.test.js). No DOM and no plan units: the caller (the Auto
 * design tool, later) turns rooms, exits and fire zones into metres and the result back into plan
 * items. Geometry and coverage proofs come from PlanBdGeom, every number from PlanBdRules
 * (design basis `sans` | `bs5839` | `nfpa72`); this file only decides what goes where and what to flag.
 *
 *   design(input) → { devices, rooms, zones, checks, summary, provisional }
 *   verify(input) → { checks }   proves devices already placed (input.placed) against the rooms, places nothing
 *
 * input:
 *   basis      'sans' (default) | 'bs5839' | 'nfpa72'
 *   rooms      [{ id, name, points: [[x, y]…], use, ceilH, detector: 'auto'|'smoke'|'heat'|'combo'|'none',
 *               walls: [[a, b]…] (partitions inside the room), sleeping, stair, backgroundDb, visual (true = visual alarm wanted),
 *               rapidFire (reduced call-point travel) }]
 *   exits      [{ x, y, room? }] exit doorways, on a room outline (room: the id when it is not the nearest outline)
 *   fireZones  [{ id, name, points }] user-drawn zone polygons
 *   extras     [{ kind: 'smoke'|'heat'|'combo'|'call', room, x, y }] devices added by hand through a Check's fix; they join the room's proof
 *   settings   { useDetector: { useId: type }, listedHeatSpacing (NFPA heat, m), heatOnly (combo with the smoke sensor off),
 *               reducedTravel, sounders (default true), callPoints (true), strobes: 'auto' | 'all' | 'none',
 *               sounderDb1m (device output at 1 m, dB(A)), strobeRadius (m, manufacturer),
 *               defaultCeilH (3.0), step (coverage sample step 0.25), maxDetectors (150) }
 *
 * Every device: { id, kind: 'smoke'|'heat'|'combo'|'call'|'sounder'|'strobe'|'sounderstrobe', type (the plan def id), x, y (m),
 *   room, zone (name | ''), name (SD-1 …), mount (height m | band), auto: 'fire', ref, provisional }.
 * Every check: { id, level: 'error'|'warn'|'info', room, text, ref, provisional, at?: [x, y], fix?: { kind: 'addDevice', device, room, at, label } | { kind: 'zoneForRoom', room, label } }.
 *
 * Not modelled (said in the checks, not hidden): beams / joists / honeycomb ceilings (Tables 1-2), the apex gain on a pitched
 * ceiling, walked travel distance (call points are proved on the straight line), loop and cable limits, sound loss through walls
 * (a sounder outside a room serving it through the door).
 */
const PlanBdFire = (() => {
  const Geom = typeof PlanBdGeom !== 'undefined' ? PlanBdGeom : require('./plan-bdgeom.js');
  const Rules = typeof PlanBdRules !== 'undefined' ? PlanBdRules : require('./plan-bdrules.js');

  const TYPE = { smoke: 'bd_smoke', heat: 'bd_heat', combo: 'bd_firecombo', call: 'bd_call', sounder: 'bd_sounder', strobe: 'bd_strobe', sounderstrobe: 'bd_soundersstrobe' };
  const PREFIX = { smoke: 'SD', heat: 'HD', combo: 'SHD', call: 'CP', sounder: 'SND', strobe: 'STR', sounderstrobe: 'SS' };
  const DETECTORS = ['smoke', 'heat', 'combo'];
  const hyp = Math.hypot;
  const r2 = v => Math.round(v * 100) / 100;
  const prov = (x, ...more) => !!(x && x.provisional) || more.some(Boolean);

  // Nearest point on a polygon outline.
  function nearestOnOutline(P, p) {
    let best = null, bd = Infinity;
    for (let i = 0; i < P.length; i++) {
      const a = P[i], b = P[(i + 1) % P.length], dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy;
      const t = L2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L2)) : 0;
      const q = [a[0] + dx * t, a[1] + dy * t], d = hyp(p[0] - q[0], p[1] - q[1]);
      if (d < bd) { bd = d; best = { p: q, d, i }; }
    }
    return best;
  }
  // A point on the wall, moved `off` metres into the room so it sits inside the outline.
  function inwards(P, q, off) {
    const c = Geom.centroid(P);
    for (const f of [1, -1]) {
      const e = P[q.i], g = P[(q.i + 1) % P.length], L = hyp(g[0] - e[0], g[1] - e[1]) || 1;
      const n = [-(g[1] - e[1]) / L * f, (g[0] - e[0]) / L * f], t = [q.p[0] + n[0] * off, q.p[1] + n[1] * off];
      if (Geom.inside(P, t) && hyp(t[0] - c[0], t[1] - c[1]) <= hyp(q.p[0] - c[0], q.p[1] - c[1]) + off + 1e-6) return t;
    }
    return q.p;
  }

  function design(input) {
    const inp = input || {}, basis = inp.basis || 'sans', st = inp.settings || {};
    const out = { basis, devices: [], rooms: [], zones: [], checks: [], summary: {}, provisional: [] };
    const check = (level, room, text, extra) => out.checks.push(Object.assign({ id: 'c' + (out.checks.length + 1), level, room: room ? room.id : null, text, ref: '', provisional: false }, extra || {}));
    if (!Rules.ready(basis)) { check('error', null, 'Design basis "' + basis + '" has no rule table.'); return out; }
    const rooms = inp.rooms || [], zonesIn = inp.fireZones || [], exits = inp.exits || [];
    const counters = {}, usedProv = new Set();
    const add = (kind, room, p, extra) => {
      const z = Geom.zoneOf(p, zonesIn), n = (counters[kind] = (counters[kind] || 0) + 1);
      const d = Object.assign({ id: kind + '_' + n, kind, type: TYPE[kind], x: r2(p[0]), y: r2(p[1]), room: room.id, zone: z ? z.name || z.id : '', zoneId: z ? z.id : null, name: PREFIX[kind] + '-' + n, auto: 'fire', ref: '', provisional: false }, extra || {});
      out.devices.push(d); return d;
    };
    const note = (x, ref) => { if (x && x.provisional) usedProv.add(ref || x.ref); };

    for (const room of rooms) {
      const P = (room.points || []).map(p => (Array.isArray(p) ? [p[0], p[1]] : [p.x, p.y]));
      const rr = { id: room.id, name: room.name || room.id, area: P.length > 2 ? r2(Geom.area(P)) : 0, detector: null, counts: {} };
      out.rooms.push(rr);
      if (P.length < 3 || rr.area <= 0) { check('warn', room, rr.name + ': not a closed room, skipped.'); continue; }
      const ceilH = room.ceilH > 0 ? room.ceilH : (st.defaultCeilH || 3.0);
      if (!(room.ceilH > 0)) check('info', room, rr.name + ': no ceiling height set, ' + ceilH + ' m assumed.');

      // 1. detector type
      let type = room.detector && room.detector !== 'auto' ? room.detector : Rules.detectorFor(room.use, st.useDetector).type;
      rr.detector = type;
      if (type === 'none') check('info', room, rr.name + ': no automatic detection by choice (call points and sounders still apply).');
      else if (!DETECTORS.includes(type)) { check('error', room, rr.name + ': detector type "' + type + '" is not smoke, heat, combo or none.'); type = 'none'; rr.detector = 'none'; }

      // 2. ceiling-height limit, spacing and layout
      if (type !== 'none') {
        const cc = Rules.ceilingCheck(basis, type, ceilH);
        if (cc && !cc.ok) check('error', room, rr.name + ': ceiling ' + ceilH + ' m is above the ' + type + ' detector limit of ' + cc.max + ' m — use another detection method (e.g. optical beam).', { ref: cc.ref });
        else if (cc && cc.level === 'small-sections') check('warn', room, rr.name + ': ceiling ' + ceilH + ' m is above ' + cc.max + ' m; allowed only for up to 10 % of the protected area.', { ref: cc.ref });
        const spacing = Rules.detector(basis, type, { ceilH, heatOnly: !!st.heatOnly, listedSpacing: st.listedHeatSpacing });
        if (!spacing) check('error', room, rr.name + ': the ' + basis + ' table gives no coverage for a ' + type + ' detector at ' + ceilH + ' m.', { ref: '' });
        else {
          const si = Rules.siting(basis, type);
          note(spacing, spacing.ref); note(si, si.ref);
          const lay = Geom.layout(P, { radius: spacing.radius, clearance: si.clearance, walls: room.walls, step: st.step || 0.25, maxDetectors: st.maxDetectors || 150 });
          const extraDet = (inp.extras || []).filter(x => x.room === room.id && DETECTORS.includes(x.kind));
          const allDet = lay.detectors.concat(extraDet.map(x => [x.x, x.y]));
          const proof = extraDet.length ? Geom.coverage(P, allDet, spacing.radius, { walls: room.walls, step: (st.step || 0.25) / 2 }) : lay.coverage;
          allDet.forEach((p, k) => add(k < lay.detectors.length ? type : extraDet[k - lay.detectors.length].kind, room, p, { ref: spacing.ref, provisional: prov(spacing, si.provisional), mount: si.mount ? { min: si.mount.min, max: si.mount.max } : null, radius: r2(spacing.radius) }));
          rr.radius = r2(spacing.radius); rr.coverage = { pass: proof.pass, fraction: proof.fraction, method: lay.method, extras: extraDet.length };
          if (!proof.pass) {
            const at = (proof.worst ? [proof.worst.x, proof.worst.y] : lay.stuck[0]);
            check('error', room, rr.name + ': detector coverage is not complete (' + Math.round(proof.fraction * 1000) / 10 + ' % of sampled points covered) — part of the room cannot be reached from an allowed position.', { ref: spacing.ref, at, fix: at ? { kind: 'addDevice', device: type, room: room.id, at, label: 'Add a ' + type + ' detector at the gap' } : undefined });
          }
          if (si.provisional) check('info', room, rr.name + ': wall clearance for ' + basis + ' is provisional.', { ref: si.ref, provisional: true });
        }
      }

      // 3. call points: one at every exit on this room's outline, then more until the straight-line limit holds
      if (st.callPoints !== false) {
        const mine = exits.filter(e => (e.room ? e.room === room.id : nearestOnOutline(P, [e.x, e.y]).d < 0.3));
        if (mine.length) {
          const cp = Rules.callPoint(basis, !!(st.reducedTravel || room.rapidFire));
          const cps = mine.map(e => inwards(P, nearestOnOutline(P, [e.x, e.y]), 0.15));
          const nAuto0 = cps.length;
          for (const x of (inp.extras || [])) if (x.room === room.id && x.kind === 'call') cps.push([x.x, x.y]);
          let cov = Geom.coverage(P, cps, cp.straight, { walls: room.walls, step: st.step || 0.25 }), guard = 0;
          while (!cov.pass && cov.worst && guard++ < 20) {
            const q = nearestOnOutline(P, [cov.worst.x, cov.worst.y]), np = inwards(P, q, 0.15);
            if (cps.some(c => hyp(c[0] - np[0], c[1] - np[1]) < 0.5)) break;
            cps.push(np); cov = Geom.coverage(P, cps, cp.straight, { walls: room.walls, step: st.step || 0.25 });
          }
          cps.forEach((p, i) => add('call', room, p, { ref: cp.ref, mount: cp.height, atExit: i < mine.length }));
          rr.callPoints = { count: cps.length, straight: cp.straight, pass: cov.pass };
          if (!cov.pass) { const at = cov.worst ? [cov.worst.x, cov.worst.y] : null; check('error', room, rr.name + ': not every point is within ' + cp.straight + ' m of a call point.', { ref: cp.ref, at, fix: at ? { kind: 'addDevice', device: 'call', room: room.id, at: [nearestOnOutline(P, at).p[0], nearestOnOutline(P, at).p[1]], label: 'Add a call point at the gap' } : undefined }); }
        } else if (room.use === 'corridor' || room.use === 'stair') check('warn', room, rr.name + ': an escape route with no exit given — no call point placed.');
      }

      // 4. sounders (and strobes)
      if (st.sounders !== false) {
        const tgt = Rules.sounderTarget(basis, { areaM2: rr.area, stair: !!room.stair || room.use === 'stair', sleeping: !!room.sleeping || room.use === 'sleeping', backgroundDb: room.backgroundDb, private: room.private });
        const sleeping = !!room.sleeping || room.use === 'sleeping';
        const out1 = st.sounderDb1m > 0 ? st.sounderDb1m : 100;
        if (tgt && tgt.target === 0) rr.sounders = { count: 0, note: 'exempt (area below ' + Rules.value(basis, 'sounder.skipBelowM2').v + ' m²)' };
        else {
          let radius = 12;
          if (tgt && tgt.target != null) radius = Math.max(2, Math.pow(10, (out1 - tgt.target) / 20));
          else check('warn', room, rr.name + ': sounder level needs the ambient noise (' + basis + ' sets it relative to ambient) — one sounder placed, check the level on site.', { ref: tgt ? tgt.ref : '' });
          if (tgt && tgt.max && out1 > tgt.max) check('warn', room, 'Sounder output ' + out1 + ' dB(A) at 1 m is above the ' + tgt.max + ' dB(A) limit.', { ref: tgt.ref });
          const lay = Geom.layout(P, { radius, clearance: 0.3, walls: room.walls, step: Math.max(0.5, (st.step || 0.25) * 2), maxDetectors: 30 });
          let snd = lay.detectors.map(p => inwards(P, nearestOnOutline(P, p), 0.15));
          // visual alarms
          const wantVisual = st.strobes === 'all' || room.visual === true || (room.backgroundDb != null && Rules.needsVisual(basis, room.backgroundDb));
          let strobes = [];
          if (wantVisual && st.strobes !== 'none') {
            const bb = Geom.bbox(P), side = Math.max(bb.w, bb.h), vr = Rules.visualRoom(basis, side, 1);
            if (vr) {
              if (vr.ok) strobes = [snd[0]];
              else {
                const v4 = Rules.visualRoom(basis, side, 4);
                if (v4 && v4.ok) { strobes = [[bb.x0 + bb.w / 2, bb.y0], [bb.x0 + bb.w / 2, bb.y1], [bb.x0, bb.y0 + bb.h / 2], [bb.x1, bb.y0 + bb.h / 2]].map(p => inwards(P, nearestOnOutline(P, p), 0.15)); rr.strobeCd = v4.cd; }
                else check('error', room, rr.name + ': room too large for wall-mounted visual alarms in the table (' + r2(side) + ' m).', { ref: vr.ref });
              }
              if (vr.ok && strobes.length === 1) rr.strobeCd = vr.cd;
            } else if (st.strobeRadius > 0) strobes = Geom.layout(P, { radius: st.strobeRadius, clearance: 0.3, walls: room.walls, step: 0.5, maxDetectors: 30 }).detectors.map(p => inwards(P, nearestOnOutline(P, p), 0.15));
            else { strobes = [snd[0]]; check('info', room, rr.name + ': ' + basis + ' gives no visual alarm coverage distance — one visual alarm placed; set the manufacturer coverage radius to size it.', { ref: '' }); }
          }
          const used = new Set();
          snd.forEach((p, i) => {
            const k = strobes.findIndex((s, j) => !used.has(j) && hyp(s[0] - p[0], s[1] - p[1]) < 0.5);
            if (k >= 0) { used.add(k); add('sounderstrobe', room, p, { ref: tgt ? tgt.ref : '', target: tgt ? tgt.target : null }); }
            else add('sounder', room, p, { ref: tgt ? tgt.ref : '', target: tgt ? tgt.target : null });
          });
          strobes.forEach((p, j) => { if (!used.has(j)) add('strobe', room, p, { ref: '' }); });
          rr.sounders = { count: snd.length, target: tgt ? tgt.target : null, radius: r2(radius), visual: strobes.length };
          if (sleeping) check('info', room, rr.name + ': ' + (tgt && tgt.target) + ' dB(A) at the bedhead, sounders placed inside the room (a sounder outside would lose level through the door — not modelled).', { ref: tgt ? tgt.ref : '' });
        }
      }
    }

    // zones
    const zl = Rules.zoneLimits(basis);
    const outside = new Map();
    out.devices.forEach(d => { if (!d.zoneId && (DETECTORS.includes(d.kind) || d.kind === 'call')) { if (!outside.has(d.room)) outside.set(d.room, []); outside.get(d.room).push(d); } });
    for (const [rid, list] of outside) { const rm = rooms.find(r => r.id === rid); check('warn', rm, (rm.name || rm.id) + ': ' + list.length + ' device' + (list.length === 1 ? ' is' : 's are') + ' outside every fire zone (' + list.slice(0, 3).map(d => d.name).join(', ') + (list.length > 3 ? ', …' : '') + ').', { at: [list[0].x, list[0].y], fix: { kind: 'zoneForRoom', room: rid, label: 'Make a fire zone from this room' } }); }
    for (const z of zonesIn) {
      const A = r2(Geom.area(z.points || [])), n = out.devices.filter(d => d.zoneId === z.id).length;
      out.zones.push({ id: z.id, name: z.name || z.id, area: A, devices: n });
      if (zl && A > zl.maxAreaM2) check('error', null, 'Zone ' + (z.name || z.id) + ' is ' + A + ' m², above the ' + zl.maxAreaM2 + ' m² limit.', { ref: Rules.value(basis, 'zone.maxAreaM2').ref });
    }
    if (!zonesIn.length && out.devices.length) check('info', null, 'No fire zones drawn — devices carry no zone name.');

    // summary and provisional list
    const sum = {}; out.devices.forEach(d => { sum[d.kind] = (sum[d.kind] || 0) + 1; });
    out.summary = sum;
    out.provisional = [...usedProv];
    if (out.provisional.length) check('info', null, 'Some values used are provisional until checked against the standard text: ' + out.provisional.join('; '), { provisional: true });
    check('info', null, 'Not modelled: beams, joists and honeycomb ceilings, pitched-ceiling apex gain, walked travel distance (call points are proved on the straight line), loop and cable limits.');
    return out;
  }

  /**
   * Prove the fire devices that are ALREADY placed (by hand or by Auto design) against the rooms: the same rules as `design`, no
   * placement. input: { basis, rooms, exits, fireZones, placed: [{ kind, x, y }] (metres), settings }. → { checks } (same shape as design's):
   * a room with no detector, a detector type the room use does not suggest, ceiling above the limit, coverage gaps (with the worst
   * point), an exit with no call point nearby or a call-point gap, and devices outside every fire zone.
   */
  function verify(input) {
    const inp = input || {}, basis = inp.basis || 'sans', st = inp.settings || {}, out = { checks: [] };
    const check = (level, room, text, extra) => out.checks.push(Object.assign({ id: 'v' + (out.checks.length + 1), level, room: room ? room.id : null, text, ref: '', provisional: false }, extra || {}));
    if (!Rules.ready(basis)) { check('error', null, 'Design basis "' + basis + '" has no rule table.'); return out; }
    const placed = inp.placed || [], zones = inp.fireZones || [];
    for (const room of inp.rooms || []) {
      const P = (room.points || []).map(p => (Array.isArray(p) ? [p[0], p[1]] : [p.x, p.y]));
      if (P.length < 3) continue;
      const name = room.name || room.id, mine = placed.filter(d => Geom.inside(P, [d.x, d.y]) || Geom.distToBoundary([d.x, d.y], P) < 0.3);
      const ceilH = room.ceilH > 0 ? room.ceilH : (st.defaultCeilH || 3.0);
      const want = room.detector && room.detector !== 'auto' ? room.detector : Rules.detectorFor(room.use, st.useDetector).type;
      const dets = mine.filter(d => DETECTORS.includes(d.kind));
      if (want !== 'none') {
        if (!dets.length) check('error', room, name + ': no fire detector placed (' + want + ' detection expected).', { fix: null });
        else {
          const kindsUsed = [...new Set(dets.map(d => d.kind))];
          let radius = Infinity, ref = '', bad = false;
          for (const k of kindsUsed) {
            const sp = Rules.detector(basis, k, { ceilH, heatOnly: !!st.heatOnly, listedSpacing: st.listedHeatSpacing });
            if (!sp) { check('error', room, name + ': the ' + basis + ' table gives no coverage for a ' + k + ' detector at ' + ceilH + ' m.'); bad = true; continue; }
            const cc = Rules.ceilingCheck(basis, k, ceilH);
            if (cc && !cc.ok) check('error', room, name + ': ceiling ' + ceilH + ' m is above the ' + k + ' detector limit of ' + cc.max + ' m.', { ref: cc.ref });
            if (sp.radius < radius) { radius = sp.radius; ref = sp.ref; }
          }
          if (!bad && isFinite(radius)) {
            const cov = Geom.coverage(P, dets.map(d => [d.x, d.y]), radius, { walls: room.walls, step: st.step || 0.25 });
            if (!cov.pass) check('error', room, name + ': detector coverage is not complete (' + Math.round(cov.fraction * 1000) / 10 + ' % of sampled points within ' + r2(radius) + ' m of a detector).', { ref, at: cov.worst ? [cov.worst.x, cov.worst.y] : undefined });
          }
          if (want !== 'combo' && !kindsUsed.includes(want) && !kindsUsed.includes('combo')) check('warn', room, name + ': ' + want + ' detection suits this room use, ' + kindsUsed.join(' / ') + ' placed.');
        }
      }
      const myExits = (inp.exits || []).filter(e => Geom.distToBoundary([e.x, e.y], P) < 0.3);
      if (myExits.length && st.callPoints !== false) {
        const cp = Rules.callPoint(basis, !!(st.reducedTravel || room.rapidFire)), cps = mine.filter(d => d.kind === 'call');
        if (!cps.length) check('error', room, name + ': an exit has no call point.', { ref: cp.ref, at: [myExits[0].x, myExits[0].y] });
        else {
          const cov = Geom.coverage(P, cps.map(d => [d.x, d.y]), cp.straight, { walls: room.walls, step: st.step || 0.25 });
          if (!cov.pass) check('error', room, name + ': not every point is within ' + cp.straight + ' m of a call point.', { ref: cp.ref, at: cov.worst ? [cov.worst.x, cov.worst.y] : undefined });
        }
      }
    }
    if (zones.length) {
      const orphan = placed.filter(d => (DETECTORS.includes(d.kind) || d.kind === 'call') && !Geom.zoneOf([d.x, d.y], zones));
      if (orphan.length) check('warn', null, orphan.length + ' fire device' + (orphan.length === 1 ? ' is' : 's are') + ' outside every fire zone.', { at: [orphan[0].x, orphan[0].y] });
    }
    return out;
  }

  return { design, verify, TYPE, PREFIX };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = PlanBdFire;
