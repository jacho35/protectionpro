/* ProtectionPro — Plan walls (Lighting tab › Walls).
 *
 * A wall is a centreline between two nodes with a thickness (`t`, metres), a finish on each face (`fin`, metres)
 * and a type. Walls and nodes are per-floor collections (`planMarkup.walls` / `planMarkup.wallNodes`, in
 * `AppState._PLAN_FLOOR_KEYS`, so floors and the plan undo carry them).
 *
 * Rooms come from the walls: every closed face of the wall graph is a room (`room.wall = true`), its outline the
 * face inset by half of each wall's thickness plus its finish, so a room is still the clear floor inside the walls
 * and the lighting / area checks read it as before. Two rooms on one wall share it: moving the wall reshapes both
 * (`rebuild`). The strip between rooms is drawn as the wall itself (`draw`: a hatched band, mitred at junctions).
 *
 * Walls come from the Wall tool (click corner to corner; snaps to wall nodes and centrelines; a wall ending on
 * another makes a T; a closed loop gets a room), from Detect room (the rooms it makes are turned into walls) and
 * from *Make walls from rooms* (`fromRooms`: facing room edges within 400 mm become one shared wall at the middle of
 * the gap, outside edges get the external thickness).
 *
 * Pure geometry (`offsetPoly`, `faces`, `_interior`, …) is node-testable: testing/unit/planwalls.test.js.
 */

const PlanWalls = {
  PRESETS_MM: [110, 140, 230, 280],
  KINDS: { external: 'External', internal: 'Internal', partition: 'Partition' },
  MAX_GAP_M: 0.4,       // facing room edges further apart than this are two outside walls, not one shared wall
  _faceRooms: new Map(), // wall id → [room ids] on it, from the last rebuild

  // ─────────────────────────── pure geometry ───────────────────────────
  _sa(p) { let s = 0; for (let i = 0, n = p.length; i < n; i++) { const a = p[i], b = p[(i + 1) % n]; s += a.x * b.y - b.x * a.y; } return s / 2; },
  _pip(pt, poly) {
    let c = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const a = poly[i], b = poly[j];
      if ((a.y > pt.y) !== (b.y > pt.y) && pt.x < (b.x - a.x) * (pt.y - a.y) / (b.y - a.y) + a.x) c = !c;
    }
    return c;
  },
  // A point inside the polygon: its centroid when that is inside, else the middle of the widest inside run of a
  // horizontal line through the centroid's height.
  _interior(poly) {
    let A = 0, cx = 0, cy = 0;
    for (let i = 0, n = poly.length; i < n; i++) {
      const a = poly[i], b = poly[(i + 1) % n], k = a.x * b.y - b.x * a.y;
      A += k; cx += (a.x + b.x) * k; cy += (a.y + b.y) * k;
    }
    const c = Math.abs(A) > 1e-12 ? { x: cx / (3 * A), y: cy / (3 * A) } : { x: poly[0].x, y: poly[0].y };
    if (this._pip(c, poly)) return c;
    const xs = [];
    for (let i = 0, n = poly.length; i < n; i++) {
      const a = poly[i], b = poly[(i + 1) % n];
      if ((a.y > c.y) !== (b.y > c.y)) xs.push(a.x + (c.y - a.y) * (b.x - a.x) / (b.y - a.y));
    }
    xs.sort((p, q) => p - q);
    let best = null;
    for (let i = 0; i + 1 < xs.length; i += 2) if (!best || xs[i + 1] - xs[i] > best[1] - best[0]) best = [xs[i], xs[i + 1]];
    return best ? { x: (best[0] + best[1]) / 2, y: c.y } : c;
  },
  _distSeg(p, a, b) {
    const dx = b.x - a.x, dy = b.y - a.y, L2 = dx * dx + dy * dy;
    const t = L2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / L2)) : 0;
    return { d: Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy)), t, x: a.x + t * dx, y: a.y + t * dy };
  },
  // Proper crossing of segments ab and cd (not at their ends): { x, y, s, r } with s, r the parameters on each.
  _cross(a, b, c, d) {
    const ux = b.x - a.x, uy = b.y - a.y, vx = d.x - c.x, vy = d.y - c.y, den = ux * vy - uy * vx;
    if (Math.abs(den) < 1e-12) return null;
    const s = ((c.x - a.x) * vy - (c.y - a.y) * vx) / den, r = ((c.x - a.x) * uy - (c.y - a.y) * ux) / den;
    if (s <= 1e-6 || s >= 1 - 1e-6 || r <= 1e-6 || r >= 1 - 1e-6) return null;
    return { x: a.x + s * ux, y: a.y + s * uy, s, r };
  },

  /**
   * Move every edge i of a closed polygon (edge i runs from point i to i + 1) by `d[i]` towards its inside
   * (negative = outwards) and join the moved edges. Two edges in line moved by different amounts get a step.
   * Returns { pts, src } (src[k] = the input edge output edge k lies on, or -1 for a step) or null when the result
   * turns inside out (the polygon is too small for the inset).
   */
  offsetPoly(pts, d) {
    const n = pts.length;
    if (n < 3) return null;
    const sgn = this._sa(pts) > 0 ? 1 : -1;
    const L = [];
    for (let i = 0; i < n; i++) {
      const a = pts[i], b = pts[(i + 1) % n], len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      const ux = (b.x - a.x) / len, uy = (b.y - a.y) / len, nx = -uy * sgn, ny = ux * sgn;
      L.push({ px: a.x + nx * d[i], py: a.y + ny * d[i], ux, uy, nx, ny });
    }
    const out = [], src = [];
    const dmax = Math.max(...d.map(Math.abs), 1e-9);
    for (let i = 0; i < n; i++) {
      const A = L[(i - 1 + n) % n], B = L[i], v = pts[i];
      const den = A.ux * B.uy - A.uy * B.ux;
      let p = null;
      if (Math.abs(den) > 1e-6) {
        const s = ((B.px - A.px) * B.uy - (B.py - A.py) * B.ux) / den;
        p = { x: A.px + s * A.ux, y: A.py + s * A.uy };
        if (Math.hypot(p.x - v.x, p.y - v.y) > 8 * dmax) p = null;   // a needle point: bevel it instead
      }
      if (p) { out.push(p); src.push(i); continue; }
      const di = d[(i - 1 + n) % n], dj = d[i];
      const p1 = { x: v.x + A.nx * di, y: v.y + A.ny * di }, p2 = { x: v.x + B.nx * dj, y: v.y + B.ny * dj };
      if (Math.hypot(p1.x - p2.x, p1.y - p2.y) < 1e-9) { out.push(p1); src.push(i); }
      else { out.push(p1, p2); src.push(-1, i); }
    }
    const a2 = this._sa(out);
    if (!(a2 * sgn > 1e-9)) return null;
    // every moved edge still runs the way it did (an inset larger than the room turns it over without flipping the winding)
    for (let k = 0; k < out.length; k++) {
      if (src[k] < 0) continue;
      const p = out[k], q = out[(k + 1) % out.length], l = L[src[k]];
      if ((q.x - p.x) * l.ux + (q.y - p.y) * l.uy < -1e-9) return null;
    }
    // the inset of a narrow part can cross over itself without flipping the whole: refuse it too
    if (this._selfCrosses(out)) return null;
    return { pts: out, src };
  },
  _selfCrosses(p) {
    const n = p.length;
    if (n > 400) return false;
    for (let i = 0; i < n; i++) for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      if (this._cross(p[i], p[(i + 1) % n], p[j], p[(j + 1) % n])) return true;
    }
    return false;
  },

  /**
   * The closed faces of the wall graph (nodes [{id,x,y}], walls [{id,a,b}]): every room-sized loop, the outside of
   * each separate group dropped. Walls with a free end (a stub) bound nothing and are left out first.
   * → [{ nodes: [ids], walls: [ids], pts: [{x,y}] }]
   */
  faces(nodes, walls) {
    const pos = new Map(nodes.map(n => [n.id, n]));
    let live = walls.filter(w => w.a !== w.b && pos.has(w.a) && pos.has(w.b));
    for (;;) {                                    // strip stubs (a node of degree 1) until none are left
      const deg = new Map();
      for (const w of live) { deg.set(w.a, (deg.get(w.a) || 0) + 1); deg.set(w.b, (deg.get(w.b) || 0) + 1); }
      const keep = live.filter(w => deg.get(w.a) > 1 && deg.get(w.b) > 1);
      if (keep.length === live.length) break;
      live = keep;
    }
    const adj = new Map();
    const add = (u, v, w) => {
      const p = pos.get(u), q = pos.get(v);
      if (!adj.has(u)) adj.set(u, []);
      adj.get(u).push({ to: v, w: w.id, ang: Math.atan2(q.y - p.y, q.x - p.x) });
    };
    for (const w of live) { add(w.a, w.b, w); add(w.b, w.a, w); }
    for (const l of adj.values()) l.sort((p, q) => p.ang - q.ang);
    const seen = new Set(), out = [];
    for (const [u0, l0] of adj) for (const e0 of l0) {
      const k0 = u0 + '>' + e0.to + '#' + e0.w;
      if (seen.has(k0)) continue;
      const fn = [], fw = [];
      let u = u0, e = e0, guard = 0;
      while (guard++ < 100000) {
        const k = u + '>' + e.to + '#' + e.w;
        if (seen.has(k)) break;
        seen.add(k); fn.push(u); fw.push(e.w);
        const l = adj.get(e.to), i = l.findIndex(x => x.to === u && x.w === e.w);
        const nx = l[(i - 1 + l.length) % l.length];
        u = e.to; e = nx;
      }
      if (fn.length < 3) continue;
      const pts = fn.map(id => ({ x: pos.get(id).x, y: pos.get(id).y }));
      // with this turn rule a bounded face runs one way round and the outside of each group the other
      if (this._sa(pts) <= 1e-9) continue;
      out.push({ nodes: fn, walls: fw, pts });
    }
    return out;
  },

  // ─────────────────────────── model access ───────────────────────────
  _pm() { const pm = AppState.planMarkup; if (!Array.isArray(pm.walls)) pm.walls = []; if (!Array.isArray(pm.wallNodes)) pm.wallNodes = []; return pm; },
  walls() { return (AppState.planMarkup && AppState.planMarkup.walls) || []; },
  nodes() { return (AppState.planMarkup && AppState.planMarkup.wallNodes) || []; },
  node(id) { return this.nodes().find(n => n.id === id) || null; },
  byId(id) { return this.walls().find(w => w.id === id) || null; },
  isWall(id) { return !!this.byId(id); },
  wallsAt(nid) { return this.walls().filter(w => w.a === nid || w.b === nid); },
  _f() { return (typeof PlanEngine !== 'undefined' && PlanEngine.factor()) || null; },
  settings() {
    const s = AppState.planMarkup.settings;
    const w = (s.walls && typeof s.walls === 'object') ? s.walls : (s.walls = {});
    const num = (v, lo, hi, def) => { const x = parseFloat(v); return Number.isFinite(x) ? Math.max(lo, Math.min(hi, x)) : def; };
    w.t = num(w.t, 0.05, 1, 0.23);           // thickness of the next wall drawn, m
    w.fin = num(w.fin, 0, 0.1, 0);           // finish on each face, m
    w.kind = this.KINDS[w.kind] ? w.kind : 'external';
    w.tExt = num(w.tExt, 0.05, 1, 0.23);     // Make walls from rooms: an outside edge's wall
    w.tInt = num(w.tInt, 0.05, 1, 0.11);     // … rooms drawn touching (no gap to measure)
    return w;
  },

  _newNode(x, y) { const n = { id: AppState.planGenId('pmwn'), x, y }; this._pm().wallNodes.push(n); return n; },
  _newWall(a, b, p) {
    const w = { id: AppState.planGenId('pmwl'), a, b, t: p.t, fin: p.fin || 0, kind: p.kind || 'internal' };
    if (p.src) w.src = p.src;   // 'rooms': made by fromRooms, so remade when rooms are added next to it
    this._pm().walls.push(w); return w;
  },
  _between(a, b) { return this.walls().find(w => (w.a === a && w.b === b) || (w.a === b && w.b === a)) || null; },

  nodeAt(pt, tolPx) {
    let best = null, bd = tolPx;
    for (const n of this.nodes()) { const d = Math.hypot(n.x - pt.x, n.y - pt.y); if (d <= bd) { bd = d; best = n; } }
    return best;
  },
  // The wall under the point: inside its band, or within tolPx of its centreline.
  wallAt(pt, tolPx) {
    const f = this._f();
    let best = null, bd = Infinity;
    for (const w of this.walls()) {
      const a = this.node(w.a), b = this.node(w.b); if (!a || !b) continue;
      const h = this._distSeg(pt, a, b), lim = Math.max(f ? w.t / 2 / f : 0, tolPx || 0);
      if (h.d <= lim && h.d < bd) { bd = h.d; best = { wall: w, t: h.t, x: h.x, y: h.y }; }
    }
    return best;
  },

  // Split a wall at the point nearest pt; returns the new node.
  splitWall(w, pt) {
    const a = this.node(w.a), b = this.node(w.b), h = this._distSeg(pt, a, b);
    const n = this._newNode(h.x, h.y);
    const oldB = w.b; w.b = n.id;
    this._newWall(n.id, oldB, w);
    return n;
  },

  // The node for a point: an existing node within tol, else a new one on the wall within tol (split), else a free one.
  _resolve(p, tol) {
    const n = this.nodeAt(p, tol); if (n) return n;
    const wh = this.wallAt(p, 0);
    const near = this.walls().map(w => ({ w, h: this._distSeg(p, this.node(w.a), this.node(w.b)) })).filter(o => o.h.d <= tol).sort((x, y) => x.h.d - y.h.d)[0];
    const on = near || (wh ? { w: wh.wall } : null);
    if (on) return this.splitWall(on.w, p);
    return this._newNode(p.x, p.y);
  },

  /**
   * Add a wall from p to q (world px): its ends join nodes / walls within tol, walls it crosses are split there,
   * and pieces that already exist are not doubled. Returns the ids of the walls made.
   */
  addSegment(p, q, props, tol) {
    tol = tol || 1e-6;
    const A = this._resolve(p, tol), B = this._resolve(q, tol);
    if (A.id === B.id) return [];
    const stops = [{ s: 0, n: A }, { s: 1, n: B }];
    const L2 = (B.x - A.x) ** 2 + (B.y - A.y) ** 2;
    for (const w of this.walls().slice()) {                       // walls this one crosses: split both there
      const a = this.node(w.a), b = this.node(w.b);
      if ([w.a, w.b].includes(A.id) || [w.a, w.b].includes(B.id)) continue;
      const x = this._cross(A, B, a, b);
      if (x) stops.push({ s: x.s, n: this.splitWall(w, x) });
    }
    for (const n of this.nodes()) {                                // nodes lying on it (a collinear wall, a T)
      if (n.id === A.id || n.id === B.id || stops.some(o => o.n.id === n.id)) continue;
      const h = this._distSeg(n, A, B);
      if (h.d <= tol && h.t > 1e-6 && h.t < 1 - 1e-6) { n.x = h.x; n.y = h.y; stops.push({ s: h.t, n }); }
    }
    stops.sort((x, y) => x.s - y.s);
    const made = [];
    for (let i = 0; i + 1 < stops.length; i++) {
      const u = stops[i].n, v = stops[i + 1].n;
      if (u.id === v.id || L2 * (stops[i + 1].s - stops[i].s) ** 2 < 1e-12) continue;
      if (this._between(u.id, v.id)) continue;
      made.push(this._newWall(u.id, v.id, props).id);
    }
    return made;
  },

  // Remove a node: a free end takes its wall with it; a node between two walls joins them into one; a junction stays.
  removeNode(n) {
    const pm = this._pm(), ws = this.wallsAt(n.id);
    if (ws.length >= 3) return false;
    if (ws.length === 2) {
      const [w1, w2] = ws, o1 = w1.a === n.id ? w1.b : w1.a, o2 = w2.a === n.id ? w2.b : w2.a;
      if (o1 === o2 || this._between(o1, o2)) pm.walls = pm.walls.filter(w => w !== w1 && w !== w2);
      else { w1.a = o1; w1.b = o2; pm.walls = pm.walls.filter(w => w !== w2); }
    } else if (ws.length === 1) pm.walls = pm.walls.filter(w => w !== ws[0]);
    this._tidy();
    return true;
  },

  deleteWalls(ids) {
    const pm = this._pm(), set = new Set(ids);
    pm.walls = pm.walls.filter(w => !set.has(w.id));
    this._tidy();
  },

  // Drop nodes no wall uses.
  _tidy() {
    const pm = this._pm(), used = new Set();
    for (const w of pm.walls) { used.add(w.a); used.add(w.b); }
    pm.wallNodes = pm.wallNodes.filter(n => used.has(n.id));
  },

  // ─────────────────────────── rooms from walls ───────────────────────────
  /**
   * Re-derive every wall-bound room from the faces of the wall graph. A room keeps its face (the face its interior
   * point is in), so its name, lights and settings stay; a face with no room gets one when it is bounded by one of
   * `opts.newWalls` (a loop just closed with the Wall tool). A room whose face is gone (a wall between it and a
   * neighbour was deleted) keeps its last outline and is no longer tied to walls.
   */
  rebuild(opts) {
    opts = opts || {};
    const pm = this._pm(), f = this._f();
    this._faceRooms = new Map();
    if (!f) return { lost: [] };
    const faces = this.faces(pm.wallNodes, pm.walls);
    const wallById = new Map(pm.walls.map(w => [w.id, w]));
    for (const fc of faces) {
      const d = fc.walls.map(id => { const w = wallById.get(id); return (w.t / 2 + (w.fin || 0)) / f; });
      const r = this.offsetPoly(fc.pts, d);
      fc.room = r ? r.pts : null;
    }
    const lost = [];
    const taken = new Set();
    for (const rm of (pm.rooms || [])) {
      if (!rm.wall || !rm.points || rm.points.length < 3) continue;
      const ip = this._interior(rm.points);
      const fc = faces.find(x => !taken.has(x) && x.room && this._pip(ip, x.pts));
      if (!fc) { rm.wall = false; lost.push(rm); continue; }
      taken.add(fc);
      rm.points = fc.room.map(p => ({ x: p.x, y: p.y }));
      for (const id of fc.walls) { const l = this._faceRooms.get(id) || []; if (!l.includes(rm.id)) l.push(rm.id); this._faceRooms.set(id, l); }
    }
    const made = [];
    if (opts.newWalls && opts.newWalls.size) {
      for (const fc of faces) {
        if (taken.has(fc) || !fc.room || !fc.walls.some(id => opts.newWalls.has(id))) continue;
        if (pm.rooms.some(rm => !rm.wall && rm.points && rm.points.length >= 3 && this._pip(this._interior(rm.points), fc.pts))) continue;   // a room is already drawn there: leave it to Make walls from rooms
        const rm = { id: AppState.planGenId('pmrm'), name: PlanMarkup.nextCounter('_room', 'Room '), points: fc.room.map(p => ({ x: p.x, y: p.y })), color: null, wall: true };
        pm.rooms.push(rm); made.push(rm);
        for (const id of fc.walls) { const l = this._faceRooms.get(id) || []; l.push(rm.id); this._faceRooms.set(id, l); }
      }
    }
    if (lost.length && !opts.quiet && typeof UI !== 'undefined') UI.toast(`${lost.map(r => r.name || 'A room').join(', ')} no longer ${lost.length === 1 ? 'has' : 'have'} walls all round and keep${lost.length === 1 ? 's' : ''} the last outline.`, 'info', 6000);
    return { lost, made };
  },

  // Rooms on a wall (from the last rebuild).
  roomsOn(wid) {
    const ids = this._faceRooms.get(wid) || [];
    return (AppState.planMarkup.rooms || []).filter(r => ids.includes(r.id));
  },

  /**
   * Make walls from rooms: facing edges of two rooms up to MAX_GAP_M (+ the finishes) apart become one wall at the
   * middle of the gap, as thick as the gap less the finishes; the rest of each outline is an outside wall
   * (`tExt`), its inner face on the room's edge. The rooms are tied to the walls and re-derived from them, so a room
   * that did not line up with its neighbour is laid onto the shared wall. → { walls: n, changed: [{room, before, after}] }
   */
  fromRooms(rooms, o) {
    o = Object.assign({}, this.settings(), o || {});
    const f = this._f();
    if (!f || !rooms.length) return { walls: 0, changed: [] };
    const fin = (o.fin || 0) / f, maxGap = this.MAX_GAP_M / f + 2 * fin, tol = 0.15 / f, minOv = 0.05 / f;
    const polys = rooms.map(r => { const p = r.points.map(q => ({ x: q.x, y: q.y })); return this._sa(p) > 0 ? p : p.reverse(); });
    const edgesOf = (p) => p.map((a, i) => { const b = p[(i + 1) % p.length], len = Math.hypot(b.x - a.x, b.y - a.y) || 1, ux = (b.x - a.x) / len, uy = (b.y - a.y) / len; return { a, b, len, ux, uy, nx: -uy, ny: ux }; });
    // (a facing edge of another room: antiparallel, on the outside within the gap, overlapping along it)
    const facing = (e, g) => {
      if (e.ux * g.ux + e.uy * g.uy > -0.995) return null;
      const dc = -((g.a.x - e.a.x) * e.nx + (g.a.y - e.a.y) * e.ny), dd = -((g.b.x - e.a.x) * e.nx + (g.b.y - e.a.y) * e.ny);
      if (dc < -tol || dd < -tol || dc > maxGap || dd > maxGap) return null;
      const sc = (g.a.x - e.a.x) * e.ux + (g.a.y - e.a.y) * e.uy, sd = (g.b.x - e.a.x) * e.ux + (g.b.y - e.a.y) * e.uy;
      const lo = Math.max(0, Math.min(sc, sd)), hi = Math.min(e.len, Math.max(sc, sd));
      if (hi - lo < minOv) return null;
      return { lo, hi, gap: Math.max(0, (dc + dd) / 2), cuts: [sc, sd] };
    };
    const allEdges = polys.map(edgesOf);
    const segs = [];
    polys.forEach((p, i) => {
      // 1) cut each edge where a facing edge starts or ends, so each piece faces one thing
      const pts = [], meta = [], piece = [];
      edgesOf(p).forEach((e, ei) => {
        const cuts = new Set();
        allEdges.forEach((es, j) => { if (j !== i) for (const g of es) { const fc = facing(e, g); if (fc) for (const s of fc.cuts) if (s > 0.02 / f && s < e.len - 0.02 / f) cuts.add(Math.round(s * 1e6) / 1e6); } });
        const ss = [0, ...[...cuts].sort((x, y) => x - y)];
        ss.forEach((s, k) => {
          const s2 = k + 1 < ss.length ? ss[k + 1] : e.len, mid = (s + s2) / 2;
          let best = null;
          allEdges.forEach((es, j) => { if (j !== i) for (const g of es) { const fc = facing(e, g); if (fc && mid >= fc.lo - 1e-9 && mid <= fc.hi + 1e-9 && (!best || fc.gap < best.gap)) best = fc; } });
          pts.push({ x: e.a.x + e.ux * s, y: e.a.y + e.uy * s });
          meta.push(best ? { gap: best.gap } : null);
          piece.push({ edge: ei, len: s2 - s });
        });
      });
      // a short piece facing nothing between two pieces that face rooms is the end of a wall between those rooms
      // (Kitchen's edge over the Bed 1 / Bath wall): it is part of the shared wall, not an outside one
      for (let j = 0; j < meta.length; j++) {
        if (meta[j]) continue;
        const pj = piece[j], a = (j - 1 + meta.length) % meta.length, b = (j + 1) % meta.length;
        const ma = meta[a] && piece[a].edge === pj.edge ? meta[a] : null, mb = meta[b] && piece[b].edge === pj.edge ? meta[b] : null;
        if (pj.len <= maxGap + tol && ma && mb) meta[j] = { gap: Math.min(ma.gap, mb.gap) };
        else if (pj.len <= tol && (ma || mb)) meta[j] = { gap: (ma || mb).gap };   // a sliver at the end of a shared edge (rooms not quite the same length)
      }
      // 2) each piece's wall: half the gap out to the shared centreline, or an outside wall
      const tOf = (m, k) => {
        if (!m) { const t = hintT(k) || o.tExt; return { t, kind: 'external', d: fin + t / 2 / f }; }
        const t = Math.round((m.gap - 2 * fin) * f * 100) / 100;
        return { t: t >= 0.05 ? t : o.tInt, kind: 'internal', d: m.gap / 2 };
      };
      // an outside wall that was here before (o.hints: the walls being remade) keeps its thickness
      const hintT = (k) => {
        if (!o.hints || !o.hints.length) return null;
        const a = pts[k], b = pts[(k + 1) % pts.length], len = Math.hypot(b.x - a.x, b.y - a.y) || 1, ux = (b.x - a.x) / len, uy = (b.y - a.y) / len;
        const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
        for (const h of o.hints) {
          if (h.kind !== 'external') continue;
          const hl = Math.hypot(h.q.x - h.p.x, h.q.y - h.p.y) || 1;
          if (Math.abs(ux * (h.q.y - h.p.y) - uy * (h.q.x - h.p.x)) / hl > 0.02) continue;
          const dd = this._distSeg({ x: mx, y: my }, h.p, h.q).d * f;
          if (Math.abs(dd - ((o.fin || 0) + h.t / 2)) < 0.01) return h.t;
        }
        return null;
      };
      const wm = meta.map(tOf);
      const off = this.offsetPoly(pts, wm.map(w => -w.d));
      if (!off) return;
      const op = off.pts, n = op.length, mine = [];
      for (let k = 0; k < n; k++) {
        // output edge k (point k → k + 1) lies on input edge src[k]; src -1 = the step between pieces i − 1 and i (i = src[k + 1])
        let w = wm[off.src[k]];
        if (off.src[k] === -1) { const i = off.src[(k + 1) % n], a = wm[(i - 1 + wm.length) % wm.length], b = wm[i]; w = a.t >= b.t ? a : b; }
        const sg = { p: op[k], q: op[(k + 1) % n], t: w.t, kind: w.kind }, prev = mine[mine.length - 1];
        // a piece in line with the previous one and of the same wall continues it (no corner in the middle of a wall)
        if (prev && prev.t === sg.t && prev.kind === sg.kind && Math.abs((prev.q.x - prev.p.x) * (sg.q.y - sg.p.y) - (prev.q.y - prev.p.y) * (sg.q.x - sg.p.x)) < 1e-6 * Math.hypot(prev.q.x - prev.p.x, prev.q.y - prev.p.y) * Math.hypot(sg.q.x - sg.p.x, sg.q.y - sg.p.y) + 1e-9
          && (prev.q.x - prev.p.x) * (sg.q.x - sg.p.x) + (prev.q.y - prev.p.y) * (sg.q.y - sg.p.y) > 0) prev.q = sg.q;
        else mine.push(sg);
      }
      if (mine.length > 1) {                                       // the last piece may continue the first
        const a = mine[mine.length - 1], b = mine[0];
        const cr = (a.q.x - a.p.x) * (b.q.y - b.p.y) - (a.q.y - a.p.y) * (b.q.x - b.p.x);
        if (a.t === b.t && a.kind === b.kind && Math.abs(cr) < 1e-6 * Math.hypot(a.q.x - a.p.x, a.q.y - a.p.y) * Math.hypot(b.q.x - b.p.x, b.q.y - b.p.y) + 1e-9) { b.p = a.p; mine.pop(); }
      }
      segs.push(...mine);
    });
    const before = new Map(rooms.map(r => [r, PlanEngine._polyArea(r.points) * f * f]));
    const made = [];
    // outside walls last, so a shared wall drawn by both rooms keeps its measured thickness where they overlap
    segs.sort((x, y) => (x.kind === 'external') - (y.kind === 'external'));
    for (const s of segs) made.push(...this.addSegment(s.p, s.q, { t: s.t, fin: o.fin || 0, kind: s.kind, src: 'rooms' }, tol));
    for (const r of rooms) r.wall = true;
    this.rebuild({ quiet: true });
    const changed = [];
    for (const r of rooms) { const a = PlanEngine._polyArea(r.points) * f * f, b = before.get(r); if (Math.abs(a - b) >= 0.05) changed.push({ room: r, before: b, after: a }); }
    return { walls: made.length, changed };
  },

  // The rooms Make walls from rooms would use: closed indoor rooms not already on walls.
  convertible() { return (AppState.planMarkup.rooms || []).filter(r => !r.wall && (r.kind || 'room') === 'room' && r.points && r.points.length >= 3); },

  /**
   * Walls for these rooms together with every room already on walls made from rooms: those walls are taken away and
   * made again from all the outlines, so a room added beside one shares its wall instead of doubling it. An inside
   * wall's thickness comes back from the gap; an outside wall's is kept (hints). Walls drawn with the Wall tool stay.
   */
  regenerate(rooms, o) {
    const pm = this._pm(), auto = pm.walls.filter(w => w.src === 'rooms');
    const autoIds = new Set(auto.map(w => w.id));
    const others = (pm.rooms || []).filter(r => r.wall && !rooms.includes(r) && (this._faceWallsOf(r).some(id => autoIds.has(id))));
    const hints = auto.map(w => ({ p: { ...this.node(w.a) }, q: { ...this.node(w.b) }, t: w.t, kind: w.kind }));
    const before = new Map(others.map(r => [r, r.points.map(p => ({ ...p }))]));
    this.deleteWalls([...autoIds]);
    const res = this.fromRooms(rooms.concat(others), Object.assign({ hints }, o || {}));
    res.changed = res.changed.filter(c => !before.has(c.room) || Math.abs(c.after - c.before) >= 0.05);
    return res;
  },
  _faceWallsOf(rm) { const out = []; for (const [wid, rids] of this._faceRooms) if (rids.includes(rm.id)) out.push(wid); return out; },

  convertRooms(rooms) {
    rooms = rooms || this.convertible();
    if (!this._f()) { UI.toast('Calibrate the plan first: walls are drawn at their real thickness.', 'warn', 5000); return null; }
    if (!rooms.length) { UI.toast('No rooms to make walls from. Draw or detect the rooms first.', 'info', 4000); return null; }
    this.rebuild({ quiet: true });   // fresh wall → room map
    const res = this.regenerate(rooms);
    PlanMarkup.snapshot(); PlanMarkup.markDirty(); PlanMarkup.refreshProps();
    PlanEngine.requestDraw({ fg: true });
    this.reportChanges(res, rooms.length);
    return res;
  },

  reportChanges(res, n) {
    if (typeof UI === 'undefined') return;
    const ch = res.changed;
    if (!ch.length) { UI.toast(`${res.walls} wall${res.walls === 1 ? '' : 's'} made round ${n} room${n === 1 ? '' : 's'}. No room area changed.`, 'success', 5000); return; }
    const rows = ch.map(c => `• ${c.room.name || 'Room'}: ${c.before.toFixed(1)} m² → ${c.after.toFixed(1)} m²`).join('\n');
    const msg = `${res.walls} wall${res.walls === 1 ? '' : 's'} made round ${n} room${n === 1 ? '' : 's'}. These rooms did not line up with their walls (or were drawn touching, with no wall between them) and were laid onto them, which changed their area:\n\n${rows}\n\nUndo (Ctrl+Z) puts the rooms back as they were.`;
    if (UI.alert) UI.alert(msg, { title: 'Walls made from rooms' }); else UI.toast(`${res.walls} walls made; ${ch.length} room areas changed.`, 'success', 6000);
  },

  // A wall change made in the UI: re-derive the rooms, save, redraw.
  changed(opts) {
    const r = this.rebuild(opts);
    if (!(opts && opts.live)) { PlanMarkup.snapshot(); PlanMarkup.markDirty(); PlanMarkup.refreshProps(); }
    else PlanMarkup.markDirty();
    PlanEngine.requestDraw({ fg: true });
    return r;
  },

  // ─────────────────────────── drawing ───────────────────────────
  _pattern(ctx) {
    if (!this._patSrc && typeof document !== 'undefined') {
      const c = document.createElement('canvas'); c.width = c.height = 8;
      const g = c.getContext('2d');
      g.fillStyle = '#6b7280'; g.fillRect(0, 0, 8, 8);
      g.strokeStyle = '#475569'; g.lineWidth = 2;
      g.beginPath(); g.moveTo(-2, 10); g.lineTo(10, -2); g.moveTo(-2, 2); g.lineTo(2, -2); g.moveTo(6, 10); g.lineTo(10, 6); g.stroke();
      this._patSrc = c;
    }
    return this._patSrc ? ctx.createPattern(this._patSrc, 'repeat') : '#6b7280';
  },
  // The outline pieces of every wall: its band, plus a mitred join at every node where walls meet.
  _shapes(f) {
    const pos = new Map(this.nodes().map(n => [n.id, n])), polys = [];
    const at = new Map();
    for (const w of this.walls()) {
      const a = pos.get(w.a), b = pos.get(w.b); if (!a || !b) continue;
      const len = Math.hypot(b.x - a.x, b.y - a.y); if (len < 1e-9) continue;
      const ux = (b.x - a.x) / len, uy = (b.y - a.y) / len, h = w.t / 2 / f, px = -uy * h, py = ux * h;
      polys.push({ w, pts: [{ x: a.x + px, y: a.y + py }, { x: b.x + px, y: b.y + py }, { x: b.x - px, y: b.y - py }, { x: a.x - px, y: a.y - py }] });
      (at.get(w.a) || at.set(w.a, []).get(w.a)).push({ ux, uy, h });
      (at.get(w.b) || at.set(w.b, []).get(w.b)).push({ ux: -ux, uy: -uy, h });
    }
    const joins = [];
    for (const [nid, l] of at) {
      if (l.length < 2) continue;
      const c = pos.get(nid);
      l.sort((p, q) => Math.atan2(p.uy, p.ux) - Math.atan2(q.uy, q.ux));
      const pts = [], hmax = Math.max(...l.map(e => e.h));
      for (let i = 0; i < l.length; i++) {
        const e = l[i], g = l[(i + 1) % l.length];
        const pe = { x: -e.uy, y: e.ux }, pg = { x: -g.uy, y: g.ux };
        pts.push({ x: c.x - pe.x * e.h, y: c.y - pe.y * e.h }, { x: c.x + pe.x * e.h, y: c.y + pe.y * e.h });
        // the side of e facing g meets the side of g facing e
        const A = { x: c.x + pe.x * e.h, y: c.y + pe.y * e.h }, B = { x: c.x - pg.x * g.h, y: c.y - pg.y * g.h };
        const den = e.ux * g.uy - e.uy * g.ux;
        if (Math.abs(den) > 1e-6) {
          const s = ((B.x - A.x) * g.uy - (B.y - A.y) * g.ux) / den, m = { x: A.x + s * e.ux, y: A.y + s * e.uy };
          if (Math.hypot(m.x - c.x, m.y - c.y) <= 4 * hmax) pts.push(m);
        }
      }
      joins.push(pts);
    }
    return { polys, joins };
  },

  draw(ctx, zoom, opts) {
    const f = this._f();
    if (!f || !this.walls().length) return;
    const sel = (opts && opts.noSel) || typeof PlanMarkup === 'undefined' ? new Set() : PlanMarkup.selectedIds;
    const { polys, joins } = this._shapes(f);
    ctx.save();
    const pat = this._pattern(ctx);
    if (pat && pat.setTransform && typeof DOMMatrix !== 'undefined') pat.setTransform(new DOMMatrix([1 / zoom, 0, 0, 1 / zoom, 0, 0]));
    ctx.fillStyle = pat;
    ctx.beginPath();
    for (const p of polys) { ctx.moveTo(p.pts[0].x, p.pts[0].y); for (let i = 1; i < 4; i++) ctx.lineTo(p.pts[i].x, p.pts[i].y); ctx.closePath(); }
    for (const j of joins) { ctx.moveTo(j[0].x, j[0].y); for (let i = 1; i < j.length; i++) ctx.lineTo(j[i].x, j[i].y); ctx.closePath(); }
    ctx.fill('nonzero');
    const picked = polys.filter(p => sel.has(p.w.id));
    if (picked.length) {
      ctx.strokeStyle = '#2563eb'; ctx.lineWidth = 2 / zoom;
      ctx.fillStyle = 'rgba(37,99,235,0.35)';
      for (const p of picked) { ctx.beginPath(); p.pts.forEach((q, i) => i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)); ctx.closePath(); ctx.fill(); ctx.stroke(); }
      const h = 5 / zoom; ctx.fillStyle = '#fff'; ctx.lineWidth = 1.5 / zoom;
      const ns = new Set(); for (const p of picked) { ns.add(p.w.a); ns.add(p.w.b); }
      for (const id of ns) { const n = this.node(id); if (n) { ctx.beginPath(); ctx.rect(n.x - h, n.y - h, 2 * h, 2 * h); ctx.fill(); ctx.stroke(); } }
    }
    ctx.restore();
  },

  // ─────────────────────────── properties ───────────────────────────
  _lenM(w) { const a = this.node(w.a), b = this.node(w.b), f = this._f(); return a && b && f ? Math.hypot(b.x - a.x, b.y - a.y) * f : 0; },
  _chips(cur, attr) {
    return this.PRESETS_MM.map(mm => `<button type="button" class="plan-btn" data-pw="${attr}" data-v="${mm}" aria-pressed="${Math.round(cur * 1000) === mm}" style="${Math.round(cur * 1000) === mm ? 'font-weight:600;outline:2px solid var(--accent,#2563eb)' : ''}">${mm} mm</button>`).join('');
  },
  _kindSel(cur, attr) {
    return `<select data-pw="${attr}" style="width:100%">${Object.entries(this.KINDS).map(([k, v]) => `<option value="${k}"${k === cur ? ' selected' : ''}>${v}</option>`).join('')}</select>`;
  },

  // The panel of one or more selected walls.
  renderProps(el, walls) {
    const one = walls.length === 1 ? walls[0] : null, w0 = walls[0];
    const same = (k) => walls.every(w => w[k] === w0[k]);
    const len = walls.reduce((s, w) => s + this._lenM(w), 0);
    const rooms = one ? this.roomsOn(one.id) : [];
    const f = this._f();
    el.innerHTML = `<div class="plan-props-title">${one ? `Wall · ${escHtml(this.KINDS[one.kind] || 'Wall')}` : `${walls.length} walls`} — ${len.toFixed(2)} m</div>
      <div class="plan-field"><label>Thickness</label>
        <div style="display:flex;gap:6px;flex-wrap:wrap">${this._chips(same('t') ? w0.t : -1, 't')}
          <label style="display:flex;align-items:center;gap:4px"><input type="number" min="50" max="1000" step="5" data-pw="tmm" value="${same('t') ? Math.round(w0.t * 1000) : ''}" aria-label="Thickness in mm" style="width:72px"> mm</label></div></div>
      <div class="plan-field"><label>Finish each side (mm)
        <input type="number" min="0" max="100" step="1" data-pw="fin" value="${same('fin') ? Math.round((w0.fin || 0) * 1000) : ''}" style="width:100%"></label></div>
      <div class="plan-field"><label>Wall type ${this._kindSel(same('kind') ? w0.kind : '', 'kind')}</label></div>
      ${one ? `<div class="plan-props-sec">Rooms on this wall</div>
        ${rooms.length ? `<div style="display:grid;grid-template-columns:1fr auto;gap:4px 12px;font-size:13px">${rooms.map(r => `<span>${escHtml(r.name || 'Room')}</span><span>${f ? (PlanEngine._polyArea(r.points) * f * f).toFixed(1) + ' m²' : ''}</span>`).join('')}</div>` : '<div style="font-size:13px;color:var(--text-muted)">None yet: a room appears when walls close round it.</div>'}` : ''}
      <p style="font-size:12px;color:var(--text-muted);margin:8px 0">Drag the wall to slide it; the rooms on it follow. Drag a corner (white square) to move it. Shift-click a wall to add a corner, Alt-click or double-click a corner to remove it.</p>
      <button class="plan-props-delete" data-role="delete">Delete</button>`;
  },

  // The Wall tool's options (the panel while the tool is armed).
  renderOptions(el) {
    const s = this.settings(), n = this.convertible().length, f = this._f();
    el.innerHTML = `<div class="plan-props-title">Walls</div>
      ${f ? '' : '<p style="color:#b45309;font-size:13px">Calibrate the plan first: walls are drawn at their real thickness.</p>'}
      <div class="plan-field"><label>Thickness of new walls</label>
        <div style="display:flex;gap:6px;flex-wrap:wrap">${this._chips(s.t, 'st')}
          <label style="display:flex;align-items:center;gap:4px"><input type="number" min="50" max="1000" step="5" data-pw="stmm" value="${Math.round(s.t * 1000)}" aria-label="Thickness in mm" style="width:72px"> mm</label></div></div>
      <div class="plan-field"><label>Wall type ${this._kindSel(s.kind, 'skind')}</label></div>
      <div class="plan-field"><label>Finish each side (mm)
        <input type="number" min="0" max="100" step="1" data-pw="sfin" value="${Math.round(s.fin * 1000)}" style="width:100%"></label></div>
      <p style="font-size:12px;color:var(--text-muted);margin:4px 0 10px">Click from corner to corner; clicks snap to wall corners and onto walls (a T). Click the first corner again to close the loop: a room appears inside it. Enter finishes, Backspace takes back the last wall, Esc leaves the tool. Rooms are measured to the wall faces, less the finish.</p>
      <div class="plan-props-sec">Existing rooms</div>
      <p style="font-size:12px;color:var(--text-muted);margin:4px 0">Room edges facing each other within 400 mm become one shared wall; outside edges get a ${Math.round(s.tExt * 1000)} mm wall.</p>
      <button type="button" class="plan-btn" data-pw="convert" style="font-weight:600"${n && f ? '' : ' disabled'}>Make walls from ${n} room${n === 1 ? '' : 's'}</button>`;
  },

  roomNote(rm) {
    return `<div class="plan-field" style="font-size:12px;color:var(--text-muted)">The shape follows its walls: move a wall to change it. <button type="button" class="plan-btn" data-pw="unlink" data-id="${escHtml(rm.id)}" style="padding:1px 8px">Unlink from walls</button></div>`;
  },

  // Clicks / changes inside the properties panel (routed here by plan-ui.js for any [data-pw]).
  onPanel(e) {
    const t = e.target.closest('[data-pw]'); if (!t) return false;
    const k = t.dataset.pw, s = this.settings();
    const sel = [...PlanMarkup.selectedIds].map(id => this.byId(id)).filter(Boolean);
    const isClick = e.type === 'click', isChange = e.type === 'change';
    const mm = (v, lo, hi) => { const x = parseFloat(v); return Number.isFinite(x) ? Math.max(lo, Math.min(hi, x)) / 1000 : null; };
    if (k === 'convert' && isClick) { this.convertRooms(); return true; }
    if (k === 'unlink' && isClick) {
      const rm = (AppState.planMarkup.rooms || []).find(r => r.id === t.dataset.id);
      if (rm) { rm.wall = false; PlanMarkup.snapshot(); PlanMarkup.markDirty(); PlanMarkup.refreshProps(); }
      return true;
    }
    if (k === 'st' && isClick) { s.t = +t.dataset.v / 1000; PlanMarkup.markDirty(); PlanMarkup.refreshProps(); return true; }
    if (k === 'stmm' && isChange) { const v = mm(t.value, 50, 1000); if (v) s.t = v; PlanMarkup.markDirty(); PlanMarkup.refreshProps(); return true; }
    if (k === 'skind' && isChange) { s.kind = t.value; if (s.kind === 'internal' && s.t > 0.2) s.t = 0.11; if (s.kind === 'external' && s.t < 0.2) s.t = 0.23; if (s.kind === 'partition' && s.t > 0.12) s.t = 0.1; PlanMarkup.markDirty(); PlanMarkup.refreshProps(); return true; }
    if (k === 'sfin' && isChange) { const v = mm(t.value, 0, 100); s.fin = v || 0; PlanMarkup.markDirty(); return true; }
    if (!sel.length) return true;
    let set = null;
    if (k === 't' && isClick) set = (w) => { w.t = +t.dataset.v / 1000; };
    else if (k === 'tmm' && isChange) { const v = mm(t.value, 50, 1000); if (v) set = (w) => { w.t = v; }; }
    else if (k === 'fin' && isChange) { const v = mm(t.value, 0, 100); set = (w) => { w.fin = v || 0; }; }
    else if (k === 'kind' && isChange) set = (w) => { w.kind = t.value; };
    if (set) { sel.forEach(set); this.changed(); }
    return true;
  },

  // ─────────────────────────── select-tool gestures ───────────────────────────
  // (called from plan-tools.js; each returns a drag record or true when it handled the press)
  pressNode(pt, zoom) {
    const sel = new Set([...PlanMarkup.selectedIds].filter(id => this.isWall(id)));
    if (!sel.size) return null;
    const ids = new Set(); for (const id of sel) { const w = this.byId(id); ids.add(w.a); ids.add(w.b); }
    const n = this.nodeAt(pt, 8 / zoom);
    return n && ids.has(n.id) ? { kind: 'wallnode', node: n, moved: false } : null;
  },
  dragNode(d, pt) {
    const z = PlanEngine.view.zoom;
    const other = this.nodes().find(n => n !== d.node && Math.hypot(n.x - pt.x, n.y - pt.y) <= 8 / z);
    const q = other ? { x: other.x, y: other.y } : PlanTools.snap(pt, { wantElements: false });
    d.node.x = q.x; d.node.y = q.y; d.moved = true;
    this.rebuild({ quiet: true }); PlanEngine.requestDraw({ fg: true });
  },
  endNode(d) {
    // dropped onto another corner: the two become one
    const z = PlanEngine.view.zoom, pm = this._pm();
    const other = this.nodes().find(n => n !== d.node && Math.hypot(n.x - d.node.x, n.y - d.node.y) <= 1 / z);
    if (other) {
      for (const w of pm.walls) { if (w.a === d.node.id) w.a = other.id; if (w.b === d.node.id) w.b = other.id; }
      pm.walls = pm.walls.filter((w, i, arr) => w.a !== w.b && arr.findIndex(x => (x.a === w.a && x.b === w.b) || (x.a === w.b && x.b === w.a)) === i);
      this._tidy();
    }
    this.changed();
  },
  // The straight run a wall is part of: walls continuing it in line through corners where only they meet, or
  // through a T where the run goes straight on (the branch of the T stays put and stretches).
  _run(w) {
    const out = new Set([w.id]), dir = (x) => { const a = this.node(x.a), b = this.node(x.b), l = Math.hypot(b.x - a.x, b.y - a.y) || 1; return { x: (b.x - a.x) / l, y: (b.y - a.y) / l }; };
    const u = dir(w);
    const grow = (nid) => {
      for (let guard = 0; guard < 500; guard++) {
        const next = this.wallsAt(nid).filter(x => !out.has(x.id)).find(x => { const v = dir(x); return Math.abs(u.x * v.y - u.y * v.x) < 0.01; });
        if (!next) return;
        out.add(next.id); nid = next.a === nid ? next.b : next.a;
      }
    };
    grow(w.a); grow(w.b);
    return [...out].map(id => this.byId(id));
  },
  startMove(w, pt) {
    const run = this._run(w), ids = new Set(); for (const x of run) { ids.add(x.a); ids.add(x.b); }
    const a = this.node(w.a), b = this.node(w.b), len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    return { kind: 'wallmove', wall: w, start: { x: pt.x, y: pt.y }, nx: -(b.y - a.y) / len, ny: (b.x - a.x) / len,
      p0: [...ids].map(id => { const n = this.node(id); return { n, x: n.x, y: n.y }; }), moved: false };
  },
  dragMove(d, pt) {
    if (!d.moved && Math.hypot(pt.x - d.start.x, pt.y - d.start.y) < 3 / PlanEngine.view.zoom) return;
    let k = (pt.x - d.start.x) * d.nx + (pt.y - d.start.y) * d.ny;
    const s = AppState.planMarkup.settings, f = this._f();
    if (f && s.snapGrid) { const step = 0.05 / f; k = Math.round(k / step) * step; }   // 50 mm steps while the grid snap is on
    for (const o of d.p0) { o.n.x = o.x + d.nx * k; o.n.y = o.y + d.ny * k; }
    d.moved = true; d.offM = f ? k * f : null;
    this.rebuild({ quiet: true }); PlanEngine.requestDraw({ fg: true });
  },
  // Shift-click on a wall: a corner there (the wall splits in two)
  shiftClick(pt, zoom) {
    const h = this.wallAt(pt, 4 / zoom); if (!h) return false;
    const n = this.splitWall(h.wall, pt);
    PlanMarkup.selectOnly(h.wall.id);
    this.changed();
    void n;
    return true;
  },
  // Alt-click / double-click on a corner: remove it
  removeAt(pt, zoom) {
    const n = this.nodeAt(pt, 8 / zoom); if (!n) return false;
    if (!this.removeNode(n)) { UI.toast('A corner where three or more walls meet stays. Delete a wall instead.', 'info', 4000); return true; }
    for (const id of [...PlanMarkup.selectedIds]) if (!this.isWall(id) && !PlanMarkup.findEntityById(id)) PlanMarkup.selectedIds.delete(id);
    this.changed();
    return true;
  },
  // Double-click on a wall (not a corner): add a corner there
  dblClick(pt, zoom) {
    if (this.removeAt(pt, zoom)) return true;
    return this.shiftClick(pt, zoom);
  },
};

// ─────────────────────────── the Wall tool ───────────────────────────
if (typeof PlanTools !== 'undefined') PlanTools.register({
  id: 'wall', cursor: 'crosshair',
  _pts: null,       // the corners clicked in this chain (for the angle aids and the preview)
  _chain: [],       // [{ walls: [ids] }] per click, for Backspace
  _hover: null,
  onActivate() { this._pts = null; this._chain = []; this._hover = null; if (typeof PlanMarkup !== 'undefined') PlanMarkup.refreshProps(); },
  onDeactivate() { if (this._chain.some(c => c.length)) PlanMarkup.snapshot(); this._pts = null; this._chain = []; setTimeout(() => PlanMarkup.refreshProps(), 0); },
  cancel() { this._pts = null; this._chain = []; this._hover = null; },
  _snap(pt) {
    const z = PlanEngine.view.zoom;
    const n = PlanWalls.nodeAt(pt, 10 / z);
    if (n) return { x: n.x, y: n.y, snapped: 'vtx', node: n };
    const s = PlanTools.snap(pt, { wantElements: false });
    if (s.snapped && s.snapped !== 'grid') return s;
    const h = PlanWalls.wallAt(pt, 8 / z);
    if (h) return { x: h.x, y: h.y, snapped: 'route', onWall: h.wall };
    return s;
  },
  onMove(pt) { this._hover = this._snap(pt); PlanEngine.requestDraw({ fg: true }); },
  onDown(pt) {
    const f = PlanEngine.factor();
    if (!f) { UI.toast('Calibrate the plan first: walls are drawn at their real thickness.', 'warn', 5000); return; }
    const q = this._snap(pt), p = { x: q.x, y: q.y };
    if (!this._pts) { this._pts = [p]; this._chain = []; PlanEngine.requestDraw({ fg: true }); return; }
    const last = this._pts[this._pts.length - 1];
    if (Math.hypot(p.x - last.x, p.y - last.y) < 2 / PlanEngine.view.zoom) { this._finish(); return; }   // the last corner again: done
    const s = PlanWalls.settings();
    const made = PlanWalls.addSegment(last, p, { t: s.t, fin: s.fin, kind: s.kind }, 1 / PlanEngine.view.zoom);
    this._chain.push(made);
    const closed = Math.hypot(p.x - this._pts[0].x, p.y - this._pts[0].y) < 1e-6;
    this._pts.push(p);
    const r = PlanWalls.rebuild({ newWalls: new Set(made) });
    PlanMarkup.markDirty();
    if (r.made && r.made.length) UI.toast(`${r.made.map(x => x.name).join(', ')} made inside the walls.`, 'success', 3000);
    if (closed) this._finish();
    PlanEngine.requestDraw({ fg: true });
  },
  onKey(e) {
    if (e.key === 'Enter') { this._finish(); return true; }
    if (e.key === 'Escape') { if (this._pts) { this._finish(); return true; } return false; }
    if (e.key === 'Backspace' && this._pts) {
      const last = this._chain.pop();
      if (last && last.length) { PlanWalls.deleteWalls(last); PlanWalls.rebuild({ quiet: true }); PlanMarkup.markDirty(); }
      this._pts.pop(); if (!this._pts.length) this._pts = null;
      PlanEngine.requestDraw({ fg: true });
      return true;
    }
    return false;
  },
  _finish() {
    if (this._chain.some(c => c.length)) { PlanMarkup.snapshot(); PlanMarkup.markDirty(); PlanMarkup.refreshProps(); }
    this._pts = null; this._chain = [];
    PlanEngine.requestDraw({ fg: true });
  },
  drawOverlay(ctx, zoom) {
    const f = PlanEngine.factor(), h = this._hover;
    if (this._pts && h && f) {
      const a = this._pts[this._pts.length - 1], t = PlanWalls.settings().t / 2 / f;
      const len = Math.hypot(h.x - a.x, h.y - a.y);
      if (len > 1e-9) {
        const px = -(h.y - a.y) / len * t, py = (h.x - a.x) / len * t;
        ctx.save();
        ctx.fillStyle = 'rgba(71,85,105,0.45)'; ctx.strokeStyle = '#334155'; ctx.lineWidth = 1 / zoom;
        ctx.beginPath(); ctx.moveTo(a.x + px, a.y + py); ctx.lineTo(h.x + px, h.y + py); ctx.lineTo(h.x - px, h.y - py); ctx.lineTo(a.x - px, a.y - py); ctx.closePath(); ctx.fill(); ctx.stroke();
        const fs = 12 / zoom; ctx.font = `${fs}px system-ui, sans-serif`; ctx.fillStyle = '#0f172a'; ctx.textAlign = 'center';
        ctx.fillText(`${(len * f).toFixed(2)} m`, (a.x + h.x) / 2, (a.y + h.y) / 2 - t - 6 / zoom);
        ctx.restore();
      }
    }
    if (h) PlanTools._drawSnapRing(ctx, h.x, h.y, h.snapped, zoom);
  },
});

if (typeof module !== 'undefined' && module.exports) module.exports = PlanWalls;
