/**
 * PlanBdFire — the fire detection engine of the Building auto design (pure, in metres, node-testable:
 * testing/unit/bdfire.test.js). No DOM. The geometry is PlanBdGeom's (plan-bdgeom.js); every standards value comes
 * from PlanBdRules (plan-bdrules.js) for the chosen design basis, so this file only decides what goes where.
 *
 * design(model) → { rooms, devices, checks, totals } for one floor:
 *   detectors   per room: the type (the room's own choice, else the project default for its use), the ceiling-height
 *               check (Table 3 / 17.6.3.5.1), the radius (with the apex gain on a sloped ceiling), then the fewest
 *               detectors that cover the room (PlanBdGeom.layout) and the coverage proof. A room with detectors placed
 *               by hand is checked, not laid out again.
 *   call points at every exit (a door to the open air or into a stairway, on the room side, beside the door), then
 *               more wherever a point of the floor is further than the straight-line limit from one (beside doors
 *               first, else on the walls of corridors and stairs).
 *   sounders    per room, circulation first: the level at the room's furthest point from the sounders already placed
 *               (inverse square from the sounder's rated output at 1 m; a sounder in a room next door, through the
 *               door, loses `doorLossDb`) against the room's target (sounderTarget); short of it, the room gets its
 *               own sounders. A room that needs a visual alarm gets sounder / strobes.
 *   zones       each device takes the name of the smallest fire zone holding it; zone area limits; devices in no zone.
 *   category    the system category (settings.category: M, L1–L5, P1, P2; coverRooms) decides which rooms get detectors;
 *               call points and sounders go in every category.
 *
 * model: {
 *   basis: 'sans' | 'bs5839' | 'nfpa72',
 *   settings: { useDetector: {use: type}, reduced (call points for limited mobility / rapid fire development),
 *               sounderDb (rated output at 1 m, dB(A)), doorLossDb, defaultCeilH, defaultBackgroundDb (NFPA) },
 *   rooms: [{ id, name, poly: [[x, y]…], use, ceilH, detector: 'auto'|'smoke'|'heat'|'combo'|'none', slopeDeg,
 *             backgroundDb, visual (a visual alarm is wanted whatever the noise), escape (on an escape route; absent =
 *             a corridor or stair use), cover (picked for detectors in L2 / L3 / L4 / L5 / P2) }],
 *   doors: [{ x, y, ux, uy, w, t, rooms: [room ids on either side], exit }]   (u = along the wall, t = its thickness)
 *   zones: [{ id, name, points: [[x, y]…] }],
 *   hand:  [{ type, x, y }]   fire devices placed by hand (kept, and counted)
 * }
 * Rooms can also be designed one at a time (designRoom) and then finished (finish), so a caller can keep a page
 * responsive between rooms.
 */
const PlanBdFire = (() => {
  const G = (typeof PlanBdGeom !== 'undefined') ? PlanBdGeom : require('./plan-bdgeom.js');
  const R = (typeof PlanBdRules !== 'undefined') ? PlanBdRules : require('./plan-bdrules.js');

  const DETECTOR_TYPES = ['smoke', 'heat', 'combo'];
  const ELEMENT = { smoke: 'bd_smoke', heat: 'bd_heat', combo: 'bd_firecombo', co: 'bd_firedetector', call: 'bd_call', sounder: 'bd_sounder', soundervisual: 'bd_soundersstrobe', visual: 'bd_strobe' };
  const DETECTOR_ELEMENTS = ['bd_smoke', 'bd_heat', 'bd_firecombo', 'bd_firedetector'];
  const SOUNDER_ELEMENTS = ['bd_sounder', 'bd_soundersstrobe'];
  const CIRCULATION = new Set(['corridor', 'stair']);
  const DEFAULTS = { category: 'L1', useDetector: {}, reduced: false, sounderDb: 100, doorLossDb: 20, defaultCeilH: 3.0, defaultBackgroundDb: 50 };
  // System categories (SANS 10139 / BS 5839-1 clause 5): which rooms get automatic detectors. Call points and sounders
  // go in every category. NFPA 72 has total coverage (L1) or selective coverage (L5: the rooms picked).
  const CATEGORIES = {
    M:  { name: 'M: manual only', desc: 'Call points and sounders; no automatic detectors' },
    L1: { name: 'L1: throughout', desc: 'Every room' },
    L2: { name: 'L2: escape routes, rooms onto them and high-risk rooms', desc: 'As L3, plus kitchens, plant, IT and sleeping rooms, and rooms picked' },
    L3: { name: 'L3: escape routes and rooms onto them', desc: 'Escape routes and every room with a door onto one' },
    L4: { name: 'L4: escape routes', desc: 'Corridors, stairs and lobbies on the escape routes' },
    L5: { name: 'L5: rooms picked', desc: 'Only the rooms picked (from the fire risk assessment)' },
    P1: { name: 'P1: throughout (property)', desc: 'Every room' },
    P2: { name: 'P2: high-risk parts (property)', desc: 'Kitchens, plant, IT and sleeping rooms, and rooms picked' },
  };
  const NFPA_CATEGORIES = { M: 'Manual only', L1: 'Total coverage', L5: 'Selective coverage (rooms picked)' };
  const HIGH_RISK = new Set(['kitchen', 'plant', 'it', 'sleeping']);
  function categoriesFor(basis) {
    return basis === 'nfpa72' ? Object.entries(NFPA_CATEGORIES).map(([id, name]) => ({ id, name, desc: CATEGORIES[id].desc }))
      : Object.entries(CATEGORIES).map(([id, c]) => ({ id, name: c.name, desc: c.desc }));
  }
  /**
   * The rooms with `covered` (true / false) and `coverWhy` set by the system category: escape routes (room.escape, else a
   * corridor or stair use), the rooms with a door onto one (model.doors), high-risk uses and the rooms picked (room.cover).
   */
  function coverRooms(model) {
    const st = settingsOf(model.settings), basis = model.basis || 'sans';
    let cat = CATEGORIES[st.category] ? st.category : 'L1';
    if (basis === 'nfpa72' && !NFPA_CATEGORIES[cat]) cat = 'L1';
    const rooms = model.rooms || [];
    const isEsc = r => typeof r.escape === 'boolean' ? r.escape : CIRCULATION.has(r.use);
    const esc = new Set(rooms.filter(isEsc).map(r => r.id)), onto = new Set();
    const byId = new Map(rooms.filter(r => (r.poly || []).length >= 3).map(r => [r.id, Object.assign({}, r, { poly: r.poly.map(pt) })]));
    for (const d of model.doors || []) {
      const ids = (d.rooms && d.rooms.length) ? d.rooms : doorSides(d, byId).map(x => x.room && x.room.id).filter(Boolean);   // the rooms either side of it
      if (ids.some(id => esc.has(id))) for (const id of ids) if (!esc.has(id)) onto.add(id);
    }
    return rooms.map(r => {
      const picked = r.cover === true, high = HIGH_RISK.has(r.use);
      let need = true, why = 'every room';
      if (cat === 'M') { need = false; why = 'manual system'; }
      else if (cat === 'L5') { need = picked; why = picked ? 'picked' : 'not picked'; }
      else if (cat === 'L4') { need = esc.has(r.id) || picked; why = esc.has(r.id) ? 'escape route' : picked ? 'picked' : 'not an escape route'; }
      else if (cat === 'L3') { need = esc.has(r.id) || onto.has(r.id) || picked; why = esc.has(r.id) ? 'escape route' : onto.has(r.id) ? 'opens onto an escape route' : picked ? 'picked' : 'not on or onto an escape route'; }
      else if (cat === 'L2') { need = esc.has(r.id) || onto.has(r.id) || high || picked; why = esc.has(r.id) ? 'escape route' : onto.has(r.id) ? 'opens onto an escape route' : high ? 'high-risk use' : picked ? 'picked' : 'not on or onto an escape route, not high-risk'; }
      else if (cat === 'P2') { need = high || picked; why = high ? 'high-risk use' : picked ? 'picked' : 'not high-risk'; }
      return Object.assign({}, r, { covered: need, coverWhy: why });
    });
  }
  const NAME = { smoke: 'smoke', heat: 'heat', combo: 'multi-sensor', co: 'CO' };

  const hyp = (x, y) => Math.sqrt(x * x + y * y);
  const dist = (a, b) => hyp(a[0] - b[0], a[1] - b[1]);
  const pt = p => Array.isArray(p) ? [p[0], p[1]] : [p.x, p.y];
  const r2 = v => Math.round(v * 100) / 100;

  function settingsOf(s) { return Object.assign({}, DEFAULTS, s || {}, { useDetector: Object.assign({}, (s && s.useDetector) || {}) }); }

  // A sample of the room for distance checks: interior grid at `step` (grown until at most `maxN`), plus every corner.
  function grid(poly, step, maxN = 1500) {
    const bb = G.bbox(poly); let s = step;
    while ((bb.w / s + 1) * (bb.h / s + 1) > maxN) s *= 1.2;
    const out = [];
    for (let x = bb.x0 + s / 2; x < bb.x1; x += s) for (let y = bb.y0 + s / 2; y < bb.y1; y += s) if (G.inside(poly, [x, y])) out.push([x, y]);
    for (const p of poly) out.push(pt(p));
    return out;
  }

  // The detector type a room gets → { type, why, custom }.
  function typeFor(room, st) {
    const d = room.detector;
    if (d && d !== 'auto') return { type: d, why: 'set on the room', custom: true };
    const t = R.detectorFor(room.use || 'other', st.useDetector);
    return { type: t.type, why: t.why, custom: t.custom };
  }

  // ── One room's detectors ────────────────────────────────────────────────
  // room as in the model; hand = detectors placed by hand inside it ([[x, y]…]); floorArea = the floor's room area (m²),
  // so a high ceiling over a small share of it can use the small-sections limit (8.15.9.1; without it the room is the
  // whole protected area). → the room's result.
  function designRoom(basis, room, st, hand, floorArea) {
    st = settingsOf(st);
    const poly = room.poly.map(pt), area = G.area(poly);
    const out = { id: room.id, name: room.name || 'Room', use: room.use || null, area: r2(area), detectors: [], checks: [], hand: (hand || []).length > 0 };
    const chk = (severity, text, extra) => out.checks.push(Object.assign({ severity, text, roomId: room.id }, extra || {}));
    if (poly.length < 3 || area < 0.05) { out.skipped = 'no area'; return out; }
    if (room.covered === false) { out.skipped = 'not in category'; out.coverWhy = room.coverWhy || ''; return out; }   // coverRooms: the system category leaves it out
    const t = typeFor(room, st);
    out.type = t.type; out.why = t.why;
    if (t.type === 'none') { out.skipped = 'no detection'; chk('info', `${out.name}: no automatic detection (set on the room).`); return out; }
    const H = Number(room.ceilH) > 0 ? Number(room.ceilH) : st.defaultCeilH;
    out.ceilH = H; out.ceilHGuessed = !(Number(room.ceilH) > 0);
    const share = floorArea > 0 ? Math.min(1, area / floorArea) : 1;
    const cc = R.ceilingCheck(basis, t.type, H, share);
    out.ceiling = cc;
    if (cc && !cc.ok) {
      const smokeOk = t.type !== 'smoke' && R.ceilingCheck(basis, 'smoke', H, share);
      const fix = smokeOk && smokeOk.ok ? { room: room.id, detector: 'smoke' } : null;
      chk('fail', `${out.name}: the ${H.toFixed(1)} m ceiling is too high for ${NAME[t.type] || t.type} detectors (limit ${cc.max} m, ${cc.ref})${fix ? '. Smoke detectors are allowed at this height.' : '. Point detectors cannot be used: it needs beam or aspirating detection, designed separately.'}`, fix ? { fix } : {});
      out.skipped = 'ceiling too high';
      return out;
    }
    if (cc && cc.level === 'small-sections') chk('warn', `${out.name}: the ${H.toFixed(1)} m ceiling is above the general limit of ${cc.max} m; it is allowed only where such parts are no more than a tenth of the area (${cc.ref}).`);
    const slope = Number(room.slopeDeg) || 0;
    const det = R.detector(basis, t.type, { ceilH: H, slopeDeg: slope, atApex: slope > 0 });
    if (!det) { chk('fail', `${out.name}: ${R.basis(basis) ? R.basis(basis).name : basis} gives no spacing for ${NAME[t.type] || t.type} detectors at ${H.toFixed(1)} m.`); out.skipped = 'no spacing'; return out; }
    const sit = R.siting(basis, t.type) || { clearance: 0.5 };
    out.radius = r2(det.radius); out.ref = det.ref; out.provisional = !!det.provisional; out.clearance = sit.clearance;
    if (out.ceilHGuessed) chk('info', `${out.name}: no ceiling height set; ${H.toFixed(1)} m is assumed.`, { guessedCeiling: true });
    if (hand && hand.length) {
      const cov = G.coverage(poly, hand, det.radius, { step: 0.25 });
      out.coverage = slim(cov);
      out.detectors = [];
      if (cov.pass) chk('pass', `${out.name}: the ${hand.length} detector${hand.length === 1 ? '' : 's'} placed by hand cover it (${r2(det.radius)} m, ${det.ref}).`);
      else chk('fail', `${out.name}: the detectors placed by hand leave ${Math.round((1 - cov.fraction) * 100)} % of it further than ${r2(det.radius)} m from a detector (worst ${r2(cov.worst.d)} m).`, { at: [cov.worst.x, cov.worst.y], fix: { room: room.id, addAt: [r2(cov.worst.x), r2(cov.worst.y)] } });
      return out;
    }
    const lay = G.layout(poly, { radius: det.radius, clearance: sit.clearance, step: 0.25 });
    out.detectors = lay.detectors.map(p => [r2(p[0]), r2(p[1])]);
    out.method = lay.method; out.grid = lay.grid;
    out.coverage = slim(lay.coverage);
    if (lay.coverage.pass) chk('pass', `${out.name}: ${out.detectors.length} ${NAME[t.type] || t.type} detector${out.detectors.length === 1 ? ' covers' : 's cover'} every point within ${r2(det.radius)} m (${det.ref}).`);
    else chk('fail', `${out.name}: ${Math.round((1 - lay.coverage.fraction) * 100)} % of the room cannot be reached within ${r2(det.radius)} m while keeping ${sit.clearance} m off the walls (worst ${r2(lay.coverage.worst.d)} m).`, { at: [lay.coverage.worst.x, lay.coverage.worst.y], fix: { room: room.id, addAt: [r2(lay.coverage.worst.x), r2(lay.coverage.worst.y)] } });
    return out;
  }
  function slim(cov) { return { pass: cov.pass, fraction: cov.fraction, worst: cov.worst ? { x: r2(cov.worst.x), y: r2(cov.worst.y), d: r2(cov.worst.d) } : null, uncovered: (cov.uncovered || []).slice(0, 200) }; }

  // ── Doors ───────────────────────────────────────────────────────────────
  // The two sides of a door, each with the room it opens into (null = outside), and a spot beside it on that side:
  // 0.3 m clear of the jamb and 0.15 m off the wall face (door.t = the wall's thickness, m; 0.2 when not given).
  function doorSides(door, roomsById) {
    const u = (door.ux != null && door.uy != null && (door.ux || door.uy)) ? [door.ux, door.uy] : [1, 0], n = [-u[1], u[0]], w = door.w || 0.9;
    const half = (Number(door.t) > 0 ? Number(door.t) : 0.2) / 2, off = half + 0.15, out = [];   // off the wall face, not its centreline
    for (const s of [1, -1]) {
      const probe = [door.x + n[0] * s * (half + 0.2), door.y + n[1] * s * (half + 0.2)];
      let room = null;
      for (const id of door.rooms || []) { const r = roomsById.get(id); if (r && G.inside(r.poly, probe)) { room = r; break; } }
      if (!room) for (const r of roomsById.values()) if (G.inside(r.poly, probe)) { room = r; break; }
      const spots = [1, -1].map(a => [door.x + u[0] * a * (w / 2 + 0.3) + n[0] * s * off, door.y + u[1] * a * (w / 2 + 0.3) + n[1] * s * off]);
      const spot = room ? (spots.find(p => G.inside(room.poly, p)) || [door.x + n[0] * s * off, door.y + n[1] * s * off]) : null;
      out.push({ room, spot });
    }
    return out;
  }

  // ── Call points ─────────────────────────────────────────────────────────
  function callPoints(basis, rooms, doors, st, handCalls) {
    const lim = R.callPoint(basis, !!st.reduced), checks = [];
    if (!lim) return { calls: [], checks };
    const byId = new Map(rooms.map(r => [r.id, r]));
    const calls = [], add = (p, why) => { if (!calls.some(c => dist(c.p, p) < 1)) calls.push({ p: [r2(p[0]), r2(p[1])], why }); };
    const exits = [];
    for (const d of doors || []) {
      const sides = doorSides(d, byId);
      const outside = sides.find(s => !s.room), stair = sides.find(s => s.room && s.room.use === 'stair');
      if (d.exit || outside) { const inn = sides.find(s => s.room); if (inn) { add(inn.spot, 'exit'); exits.push(d); } continue; }
      if (stair) { const other = sides.find(s => s.room && s.room.use !== 'stair'); if (other) { add(other.spot, 'storey exit'); exits.push(d); } }
    }
    if (!(doors || []).length) checks.push({ severity: 'warn', text: 'No doors on this floor: call points go by distance only. Draw the doors (Space › Openings) so they go at the exits.' });
    else if (!exits.length) checks.push({ severity: 'warn', text: 'No exit doors found (a door in an outside wall, or into a stairway): call points go by distance only.' });
    // every point of the floor within the straight-line limit of a call point (a straight line stands in for the walked route)
    const S = [], owner = [];
    for (const r of rooms) for (const p of grid(r.poly, 1.0, 800)) { S.push(p); owner.push(r); }
    const limit = lim.straight, have = () => calls.map(c => c.p).concat(handCalls || []);
    const covered = () => { const H = have(); return S.map(p => H.some(c => dist(c, p) <= limit + 1e-9)); };
    // candidates: beside every door, then on the walls of corridors and stairs
    const cands = [];
    for (const d of doors || []) for (const s of doorSides(d, byId)) if (s.room) cands.push(s.spot);
    for (const r of rooms.filter(r => CIRCULATION.has(r.use))) cands.push(...edgeSpots(r.poly));
    if (!cands.length) for (const r of rooms) cands.push(...edgeSpots(r.poly));
    let cov = covered(), guard = 0;
    while (cov.includes(false) && guard++ < 200) {
      let best = null, bn = 0;
      for (const c of cands) { let k = 0; for (let i = 0; i < S.length; i++) if (!cov[i] && dist(c, S[i]) <= limit) k++; if (k > bn) { bn = k; best = c; } }
      if (!best) {                                         // nothing on the candidate list reaches it: the wall of its own room nearest it
        const i = cov.indexOf(false), r = owner[i], sp = edgeSpots(r.poly);
        best = sp.reduce((a, b) => dist(b, S[i]) < dist(a, S[i]) ? b : a, sp[0]);
      }
      add(best, 'distance');
      cov = covered();
    }
    const n = calls.length + (handCalls || []).length;
    if (S.length) checks.push(cov.includes(false)
      ? { severity: 'fail', text: `Some of the floor is further than ${limit} m in a straight line from a call point.` }
      : { severity: 'pass', text: `${n} call point${n === 1 ? '' : 's'}: one at each exit${exits.length ? ` (${exits.length})` : ''}, and no point further than ${limit} m in a straight line from one (${lim.ref}${st.reduced ? ', reduced for limited mobility or rapid fire development' : ''}). Walked distance limit ${lim.travel} m: check it on the final layout.` });
    return { calls, checks, limit: lim };
  }
  // Spots 0.3 m inside the room at the middle of each wall longer than 1.5 m.
  function edgeSpots(poly) {
    const P = poly.map(pt), out = [], c = G.centroid(P);
    for (let i = 0; i < P.length; i++) {
      const a = P[i], b = P[(i + 1) % P.length], L = dist(a, b); if (L < 1.5) continue;
      const m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], n = [-(b[1] - a[1]) / L, (b[0] - a[0]) / L];
      const q1 = [m[0] + n[0] * 0.3, m[1] + n[1] * 0.3], q2 = [m[0] - n[0] * 0.3, m[1] - n[1] * 0.3];
      out.push(G.inside(P, q1) ? q1 : G.inside(P, q2) ? q2 : [c[0], c[1]]);
    }
    if (!out.length) out.push(G.centroid(P));
    return out;
  }

  // ── Sounders ────────────────────────────────────────────────────────────
  function sounders(basis, rooms, doors, st, handSounders) {
    const checks = [], placed = [];                         // { p, roomId, visual }
    const byId = new Map(rooms.map(r => [r.id, r]));
    const L = Number(st.sounderDb) || DEFAULTS.sounderDb, loss = Number(st.doorLossDb) >= 0 ? Number(st.doorLossDb) : DEFAULTS.doorLossDb;
    const roomOf = p => { for (const r of rooms) if (G.inside(r.poly, p)) return r; return null; };
    for (const h of handSounders || []) { const r = roomOf(h); placed.push({ p: h, roomId: r ? r.id : null, hand: true }); }
    // doors joining two rooms: each room → [{ other, at }]
    const links = new Map();
    for (const d of doors || []) {
      const s = doorSides(d, byId).filter(x => x.room); if (s.length < 2 || s[0].room === s[1].room) continue;
      for (const [a, b] of [[s[0].room, s[1].room], [s[1].room, s[0].room]]) { if (!links.has(a.id)) links.set(a.id, []); links.get(a.id).push({ other: b.id, at: [d.x, d.y] }); }
    }
    const levelAt = (room, p) => {
      let best = -Infinity;
      for (const s of placed) {
        if (s.roomId === room.id) best = Math.max(best, L - 20 * Math.log10(Math.max(1, dist(s.p, p))));
        else for (const l of links.get(room.id) || []) if (l.other === s.roomId) best = Math.max(best, L - loss - 20 * Math.log10(Math.max(1, dist(s.p, l.at) + dist(l.at, p))));
      }
      return best;
    };
    const order = rooms.slice().sort((a, b) => (CIRCULATION.has(b.use) - CIRCULATION.has(a.use)) || (G.area(b.poly) - G.area(a.poly)));
    let short = 0, ambientAssumed = 0;
    const per = [];
    for (const room of order) {
      const area = G.area(room.poly);
      let bg = room.backgroundDb != null && room.backgroundDb !== '' ? Number(room.backgroundDb) : null;
      const tg0 = R.sounderTarget(basis, { areaM2: area, stair: room.use === 'stair', sleeping: room.use === 'sleeping', backgroundDb: bg });
      let tg = tg0;
      if (tg0 && tg0.needsAmbient) { bg = st.defaultBackgroundDb; tg = R.sounderTarget(basis, { areaM2: area, sleeping: room.use === 'sleeping', backgroundDb: bg }); ambientAssumed++; }
      if (!tg || !(tg.target > 0)) { per.push({ id: room.id, target: 0 }); continue; }
      const visual = !!room.visual || R.needsVisual(basis, bg);
      const S = grid(room.poly, 0.75, 600);
      const worstOf = () => S.reduce((m, p) => Math.min(m, levelAt(room, p)), Infinity);
      let worst = worstOf();
      const own = placed.filter(s => s.roomId === room.id);
      if (worst < tg.target || (visual && !own.length)) {
        const radius = Math.min(40, Math.pow(10, (L - tg.target) / 20));
        if (radius < 1) { checks.push({ severity: 'fail', roomId: room.id, text: `${room.name || 'Room'}: a ${L} dB(A) sounder cannot reach ${tg.target} dB(A) even 1 m away. Pick a louder sounder.` }); per.push({ id: room.id, target: tg.target, level: worst }); continue; }
        const lay = G.layout(room.poly.map(pt), { radius, clearance: 0.3, step: 0.5 });
        for (const p of lay.detectors) placed.push({ p: [r2(p[0]), r2(p[1])], roomId: room.id, visual, auto: true });
        worst = worstOf();
      } else if (visual) for (const s of own) s.visual = true;
      if (worst < tg.target - 1e-6) short++;
      per.push({ id: room.id, target: tg.target, level: worst === Infinity ? null : r2(worst), visual, ref: tg.ref });
    }
    const auto = placed.filter(s => s.auto);
    if (short) checks.push({ severity: 'fail', text: `${short} room${short === 1 ? '' : 's'} stay below the sound level the rules ask for.` });
    else checks.push({ severity: 'pass', text: `${auto.length} sounder${auto.length === 1 ? '' : 's'}: every room reaches its level (${basis === 'nfpa72' ? 'above ambient, 18.4' : '65 dB(A), 60 dB(A) in stairs and rooms up to 60 m², 75 dB(A) where people sleep: 8.9.2.1'}), from a ${L} dB(A) sounder at 1 m, ${loss} dB lost through a door.` });
    if (ambientAssumed) checks.push({ severity: 'info', text: `${ambientAssumed} room${ambientAssumed === 1 ? ' has' : 's have'} no background noise set: ${st.defaultBackgroundDb} dB(A) is assumed (the levels are relative to it).` });
    return { sounders: auto.map(s => ({ p: s.p, roomId: s.roomId, visual: !!s.visual })), rooms: per, checks };
  }

  // ── Zones ───────────────────────────────────────────────────────────────
  function zoning(basis, zones, devices, rooms) {
    const checks = [];
    const lim = R.zoneLimits(basis);
    for (const d of devices) { const z = G.zoneOf([d.x, d.y], zones); d.zone = z ? (z.name || '') : ''; d.zoneId = z ? z.id : null; }
    if (!(zones || []).length) {
      checks.push({ severity: 'warn', text: 'No fire zones on this floor. Draw them with the Fire zone tool; every device then takes its zone name.' });
      return checks;
    }
    const out = devices.filter(d => !d.zoneId).length;
    if (out) checks.push({ severity: 'warn', text: `${out} device${out === 1 ? ' is' : 's are'} in no fire zone.` });
    const roomOut = rooms.filter(r => !zones.some(z => G.inside(z.points.map(pt), G.centroid(r.poly.map(pt))))).length;
    if (roomOut) checks.push({ severity: 'warn', text: `${roomOut} room${roomOut === 1 ? ' is' : 's are'} outside every fire zone.` });
    for (const z of zones) {
      const a = G.area(z.points.map(pt));
      if (lim && a > lim.maxAreaM2) checks.push({ severity: 'fail', zoneId: z.id, text: `Zone ${z.name || ''}: ${Math.round(a)} m² is more than the ${lim.maxAreaM2} m² a zone may cover (8.6.2.3(a)). Split it.` });
    }
    if (lim && !checks.some(c => c.severity === 'fail')) checks.push({ severity: 'pass', text: `${zones.length} zone${zones.length === 1 ? '' : 's'}, each within ${lim.maxAreaM2} m² (8.6.2.3(a)). Keep the search distance in each under ${lim.searchDistance} m (8.6.2.3(b)).` });
    return checks;
  }

  // ── Floor ───────────────────────────────────────────────────────────────
  function inRoom(room, p) { return G.inside(room.poly.map(pt), p); }

  /** The hand-placed detectors of each room: Map room id → [[x, y]…]. */
  function handByRoom(rooms, hand) {
    const m = new Map();
    for (const h of hand || []) {
      if (!DETECTOR_ELEMENTS.includes(h.type)) continue;
      const r = rooms.find(r => inRoom(r, [h.x, h.y])); if (!r) continue;
      if (!m.has(r.id)) m.set(r.id, []); m.get(r.id).push([h.x, h.y]);
    }
    return m;
  }

  /** Everything after the rooms' detectors: call points, sounders, zones, totals. roomResults from designRoom. */
  function finish(model, roomResults) {
    const basis = model.basis || 'sans', st = settingsOf(model.settings);
    const rooms = (model.rooms || []).filter(r => (r.poly || []).length >= 3).map(r => Object.assign({}, r, { poly: r.poly.map(pt) }));
    const hand = model.hand || [];
    const checks = [];
    const b = R.basis(basis);
    if (!b || !R.ready(basis)) return { rooms: [], devices: [], checks: [{ severity: 'fail', text: 'This design basis has no rule tables yet.' }], totals: {} };
    if (R.provisional(basis).length && basis !== 'nfpa72') checks.push({ severity: 'warn', text: `${b.name}: the values are the SANS 10139 ones, provisional until checked against the BS 5839-1 text.` });
    if (!rooms.length) return { rooms: [], devices: [], checks: checks.concat([{ severity: 'fail', text: 'No rooms on this floor. Draw or detect the rooms first (Space).' }]), totals: {} };
    const devices = [];
    for (const rr of roomResults) for (const p of rr.detectors || []) devices.push({ kind: 'detector', type: ELEMENT[rr.type] || 'bd_firedetector', x: p[0], y: p[1], roomId: rr.id });
    const cp = callPoints(basis, rooms, model.doors || [], st, hand.filter(h => h.type === 'bd_call').map(h => [h.x, h.y]));
    for (const c of cp.calls) devices.push({ kind: 'call', type: ELEMENT.call, x: c.p[0], y: c.p[1], why: c.why, roomId: (rooms.find(r => inRoom(r, c.p)) || {}).id || null });
    const sd = sounders(basis, rooms, model.doors || [], st, hand.filter(h => SOUNDER_ELEMENTS.includes(h.type)).map(h => [h.x, h.y]));
    for (const s of sd.sounders) devices.push({ kind: 'sounder', type: s.visual ? ELEMENT.soundervisual : ELEMENT.sounder, x: s.p[0], y: s.p[1], roomId: s.roomId });
    const zc = zoning(basis, model.zones || [], devices, rooms);
    const cat = CATEGORIES[st.category] ? st.category : 'L1', off = roomResults.filter(r => r.skipped === 'not in category');
    if (cat === 'M') checks.push({ severity: 'info', text: 'Category M: a manual system, so call points and sounders only.' });
    else if (off.length) checks.push({ severity: 'info', text: `Category ${cat}: ${off.length === 1 ? off[0].name + ' needs' : off.length + ' rooms need'} no automatic detectors (${off.length === 1 ? off[0].coverWhy : off.slice(0, 6).map(r => r.name).join(', ') + (off.length > 6 ? ', …' : '')}).` });
    const unset = rooms.filter(r => !r.use && r.covered !== false).length;
    if (unset) checks.push({ severity: 'info', text: `${unset} room${unset === 1 ? ' has' : 's have'} no use set: treated as Other (smoke detection). Set each room's use on its panel.` });
    const prov = roomResults.filter(r => r.provisional).length;
    if (prov) checks.push({ severity: 'warn', text: `${prov} room${prov === 1 ? ' uses' : 's use'} a provisional spacing (a heat detector's listed spacing is on its data sheet).` });
    const guessed = roomResults.filter(r => r.ceilHGuessed && !r.skipped);           // one note for every room on the default height
    if (guessed.length) checks.push({ severity: 'info', text: `${guessed.length === 1 ? guessed[0].name + ' has' : guessed.length + ' rooms have'} no ceiling height set: ${st.defaultCeilH} m is assumed${guessed.length > 1 ? ` (${guessed.slice(0, 6).map(r => r.name).join(', ')}${guessed.length > 6 ? ', …' : ''})` : ''}.` });
    for (const rr of roomResults) checks.push(...rr.checks.filter(c => !c.guessedCeiling));
    checks.push(...cp.checks, ...sd.checks, ...zc);
    const sev = { fail: 0, warn: 1, info: 2, pass: 3 };
    checks.sort((a, c) => sev[a.severity] - sev[c.severity]);
    const count = k => devices.filter(d => d.kind === k).length;
    return {
      basis, rooms: roomResults, devices, checks, callLimit: cp.limit || null, sound: sd.rooms,
      totals: { rooms: roomResults.filter(r => !r.skipped).length, detectors: count('detector'), calls: count('call'), sounders: count('sounder'), visual: devices.filter(d => d.type === ELEMENT.soundervisual).length, fails: checks.filter(c => c.severity === 'fail').length },
    };
  }

  /** The floor's room area (m²), for the small-sections ceiling allowance. */
  function floorArea(rooms) { return (rooms || []).reduce((a, r) => a + ((r.poly || []).length >= 3 ? G.area(r.poly.map(pt)) : 0), 0); }

  /** The whole floor in one go. */
  function design(model) {
    const basis = model.basis || 'sans', st = settingsOf(model.settings);
    const rooms = coverRooms(model).filter(r => (r.poly || []).length >= 3);
    const hb = handByRoom(rooms.map(r => Object.assign({}, r, { poly: r.poly.map(pt) })), model.hand);
    const fa = floorArea(rooms);
    const rr = R.ready(basis) ? rooms.map(r => designRoom(basis, r, st, hb.get(r.id), fa)) : [];
    return finish(model, rr);
  }

  return { design, designRoom, finish, handByRoom, floorArea, typeFor, doorSides, settingsOf, coverRooms, categoriesFor, CATEGORIES, HIGH_RISK, DEFAULTS, ELEMENT, DETECTOR_ELEMENTS, SOUNDER_ELEMENTS, DETECTOR_TYPES };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = PlanBdFire;
