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
  // A room's new outline turned to run the way its old one did and start at the corner nearest its old first corner, so
  // anything keyed by its edge numbers (a ceiling's ridge wall, edge materials) stays on the same edge.
  _alignTo(pts, old) {
    let out = pts.map(p => ({ x: p.x, y: p.y }));
    if (!old || old.length < 3 || out.length < 3) return out;
    if ((this._sa(out) > 0) !== (this._sa(old) > 0)) out.reverse();
    let k = 0, bd = Infinity;
    out.forEach((p, i) => { const d = Math.hypot(p.x - old[0].x, p.y - old[0].y); if (d < bd) { bd = d; k = i; } });
    return out.slice(k).concat(out.slice(0, k));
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
    w.draw = ['centre', 'outer', 'inner'].includes(w.draw) ? w.draw : 'centre';   // the Wall tool's clicks are the centreline, the outside face or the inside face
    w.tExt = num(w.tExt, 0.05, 1, 0.23);     // Make walls from rooms: an outside edge's wall
    w.tInt = num(w.tInt, 0.05, 1, 0.11);     // … rooms drawn touching (no gap to measure); Detect walls: a single line inside an outline
    w.doorMax = num(w.doorMax, 0.5, 3, 1.2); // a gap in a wall up to this is a door (Detect); also Detect room's gap to close
    w.minWallLen = num(w.minWallLen, 0, 5, 0.6);   // Detect: shorter found pieces start dropped
    if (!Array.isArray(w.skipLayers)) w.skipLayers = []; w.skipLayers = w.skipLayers.filter(v => typeof v === 'string').slice(0, 50);   // DXF layers Detect leaves out
    w.drawMode = ['envelope', 'walls', 'room', 'rect'].includes(w.drawMode) ? w.drawMode : 'rect';   // the Draw row's last mode (Room from a shape is an action, never a mode)
    w.envBy = ['pick', 'corners', 'rect'].includes(w.envBy) ? w.envBy : 'pick';   // Envelope: the outline from the drawing, clicked corners or a rectangle
    w.envRoom = w.envRoom === true;                                  // Envelope: the inside becomes one room (off: walls only)
    w.envOpenings = w.envOpenings !== false;                         // Envelope › Pick: doors and windows in the drawing's gaps
    w.envGap = num(w.envGap, 0.5, 10, 5.5);                          // Envelope › Pick: gaps in a line of walls up to this are bridged (windows, garage doors)
    return w;
  },

  _newNode(x, y) { const n = { id: AppState.planGenId('pmwn'), x, y }; this._pm().wallNodes.push(n); return n; },
  _newWall(a, b, p) {
    const w = { id: AppState.planGenId('pmwl'), a, b, t: p.t, fin: p.fin || 0, kind: p.kind || 'internal' };
    if (p.src) w.src = p.src;
    if (p.material) w.material = p.material;   // 'rooms': made by fromRooms, so remade when rooms are added next to it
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
    if (h.t <= 1e-6) return a;                 // at an end: that corner, no zero-length wall
    if (h.t >= 1 - 1e-6) return b;
    const ops = this._capture([w]);
    const n = this._newNode(h.x, h.y);
    const oldB = w.b; w.b = n.id;
    const w2 = this._newWall(n.id, oldB, w);
    this._reassign(ops, [w, w2]);
    return n;
  },

  // The node for a point: an existing node within tol, else a new one on the wall within tol (split), else a free one.
  _resolve(p, tol) {
    const n = this.nodeAt(p, tol); if (n) return n;
    // onto a wall only within tol of its centreline (inside its band is not enough: a short jog in an outline would collapse)
    const near = this.walls().map(w => ({ w, h: this._distSeg(p, this.node(w.a), this.node(w.b)) })).filter(o => o.h.d <= tol).sort((x, y) => x.h.d - y.h.d)[0];
    if (near) return this.splitWall(near.w, p);
    return this._newNode(p.x, p.y);
  },

  /**
   * Add a wall from p to q (world px). **Walls never overlap**: where the new band lies along an existing wall (parallel,
   * centrelines closer than half their thicknesses added) the existing wall stays and only the parts beyond it are
   * made, starting at that wall's end; an end inside another wall's band goes onto its centreline (a T). Its ends join
   * nodes / walls within tol, walls it crosses are split there. Every way of making walls (the Wall tool, rooms,
   * Detect, opening an old project) comes through here. Returns the ids of the walls made.
   */
  addSegment(p, q, props, tol) {
    tol = tol || 1e-6;
    const f = this._f();
    if (!f) return this._addRaw(p, q, props, tol);
    const t0 = props.t || 0.1;
    p = this._endOnBand(p, q, tol, t0); q = this._endOnBand(q, p, tol, t0);
    const made = [];
    for (const [a, b] of this._uncovered(p, q, props.t || 0.1, f)) made.push(...this._addRaw(a, b, props, tol));
    return made;
  },
  PARALLEL_SIN: 0.035,    // walls within 2° of each other are parallel for the overlap rule
  // The pieces of p→q no existing wall already covers ([[a, b]] world px). A piece next to a covered stretch starts at
  // the covering wall's end node, so it joins that wall.
  _uncovered(p, q, t, f) {
    const L = Math.hypot(q.x - p.x, q.y - p.y);
    if (L < 1e-9) return [];
    const ux = (q.x - p.x) / L, uy = (q.y - p.y) / L, nx = -uy, ny = ux, eps = 0.005 / f;
    const cov = [];
    for (const w of this.walls()) {
      const g = this._geo(w); if (!g) continue;
      if (Math.abs(ux * g.uy - uy * g.ux) > this.PARALLEL_SIN) continue;
      const lim = (t + w.t) / 2 / f - eps;
      const da = (g.a.x - p.x) * nx + (g.a.y - p.y) * ny, db = (g.b.x - p.x) * nx + (g.b.y - p.y) * ny;
      if (Math.max(Math.abs(da), Math.abs(db)) >= lim) continue;
      const sa = (g.a.x - p.x) * ux + (g.a.y - p.y) * uy, sb = (g.b.x - p.x) * ux + (g.b.y - p.y) * uy;
      const lo = Math.min(sa, sb), hi = Math.max(sa, sb);
      if (Math.min(hi, L) - Math.max(lo, 0) < 0.01 / f) continue;
      cov.push({ lo, hi, loN: sa <= sb ? g.a : g.b, hiN: sa <= sb ? g.b : g.a });
    }
    if (!cov.length) return [[p, q]];
    cov.sort((x, y) => x.lo - y.lo);
    const out = [], minLen = 0.02 / f;
    let s = 0, from = p;
    for (const c of cov) {
      if (c.hi <= s) continue;
      if (c.lo > s) { const to = c.lo >= L ? q : c.loN; if (c.lo - s > minLen) out.push([from, to]); }
      if (c.hi > s) { s = c.hi; from = c.hiN; }
      if (s >= L) break;
    }
    if (s < L - minLen) out.push([from, q]);
    return out.filter(([a, b]) => Math.hypot(b.x - a.x, b.y - a.y) > minLen);
  },
  // An end whose band would run into another wall's band (a wall across it, not along it) goes onto that wall's
  // centreline, so it makes a T (or an L at its end) there instead of a stub poking into the wall or a sliver short of it.
  _endOnBand(p, other, tol, t) {
    if (this.nodeAt(p, tol)) return p;
    const f = this._f(), L = Math.hypot(other.x - p.x, other.y - p.y) || 1, ux = (other.x - p.x) / L, uy = (other.y - p.y) / L;
    let best = null;
    for (const w of this.walls()) {
      const g = this._geo(w); if (!g) continue;
      if (Math.abs(ux * g.uy - uy * g.ux) < 0.2) continue;
      const h = this._distSeg(p, g.a, g.b);
      if (h.d > (w.t + (t || 0)) / 2 / f + 1e-9 || (best && h.d >= best.d)) continue;
      // only past the wall's end by less than the half-thickness: a corner (L), not a wall far beyond its end
      const s = ((p.x - g.a.x) * g.ux + (p.y - g.a.y) * g.uy);
      if (s < -(t || 0) / 2 / f - 1e-9 || s > g.len + (t || 0) / 2 / f + 1e-9) continue;
      best = { d: h.d, x: h.x, y: h.y };
    }
    return best ? { x: best.x, y: best.y } : p;
  },
  // The walls that overlap another (the rule above broken, in a project made before it): pairs of ids.
  overlaps() {
    const f = this._f(), out = []; if (!f) return out;
    const ws = this.walls().map(w => ({ w, g: this._geo(w) })).filter(o => o.g);
    for (let i = 0; i < ws.length; i++) for (let j = i + 1; j < ws.length; j++) {
      const A = ws[i], B = ws[j], g = A.g, h = B.g;
      if (Math.abs(g.ux * h.uy - g.uy * h.ux) > this.PARALLEL_SIN) continue;
      const lim = (A.w.t + B.w.t) / 2 / f - 0.005 / f;
      const da = (h.a.x - g.a.x) * g.nx + (h.a.y - g.a.y) * g.ny, db = (h.b.x - g.a.x) * g.nx + (h.b.y - g.a.y) * g.ny;
      if (Math.max(Math.abs(da), Math.abs(db)) >= lim) continue;
      const sa = (h.a.x - g.a.x) * g.ux + (h.a.y - g.a.y) * g.uy, sb = (h.b.x - g.a.x) * g.ux + (h.b.y - g.a.y) * g.uy;
      if (Math.min(Math.max(sa, sb), g.len) - Math.max(Math.min(sa, sb), 0) < 0.01 / f) continue;
      out.push([A.w.id, B.w.id]);
    }
    return out;
  },
  // Lay every wall again through addSegment (oldest first), so overlapping and stacked walls become one; their doors
  // and windows go onto the walls that remain. → number of walls taken out
  tidyOverlaps() {
    const f = this._f(); if (!f || !this.overlaps().length) return 0;
    const pm = this._pm(), old = pm.walls.slice(), n0 = old.length;
    const segs = old.map(w => ({ p: { ...this.node(w.a) }, q: { ...this.node(w.b) }, props: { t: w.t, fin: w.fin || 0, kind: w.kind, src: w.src, material: w.material } }));
    const ops = this._capture(old);
    pm.walls = []; pm.wallNodes = [];
    for (const s of segs) this.addSegment(s.p, s.q, s.props, 0.002 / f);
    this._reassign(ops, this.walls());
    this._tidy();
    return Math.max(0, n0 - this.walls().length);
  },

  _addRaw(p, q, props, tol) {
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
      else { const ops = this._capture([w1, w2]); w1.a = o1; w1.b = o2; pm.walls = pm.walls.filter(w => w !== w2); this._reassign(ops, [w1]); }
    } else if (ws.length === 1) pm.walls = pm.walls.filter(w => w !== ws[0]);
    this._tidy();
    return true;
  },

  deleteWalls(ids) {
    const pm = this._pm(), set = new Set(ids);
    pm.walls = pm.walls.filter(w => !set.has(w.id));
    this._tidy();
  },

  /**
   * The centreline for a chain of clicks drawn along a face: every leg moved sideways by d (px; + = to the right of the
   * drawing direction on screen) and joined at mitres; a closed chain is moved inwards by d instead (+ = inwards), as
   * its inside is known. Pure. → [{x, y}] (for a closed chain, the corners without the repeated first one)
   */
  offsetChain(pts, d, closed) {
    if (closed) { const r = this.offsetPoly(pts, pts.map(() => d)); return r ? r.pts : null; }
    const n = pts.length; if (n < 2) return pts.slice();
    const L = [];
    for (let i = 0; i + 1 < n; i++) {
      const a = pts[i], b = pts[i + 1], len = Math.hypot(b.x - a.x, b.y - a.y) || 1, ux = (b.x - a.x) / len, uy = (b.y - a.y) / len;
      const nx = -uy, ny = ux;                       // right of the direction on screen (y down)
      L.push({ px: a.x + nx * d, py: a.y + ny * d, ux, uy, nx, ny });
    }
    const out = [{ x: pts[0].x + L[0].nx * d, y: pts[0].y + L[0].ny * d }];
    for (let i = 1; i + 1 < n; i++) {
      const A = L[i - 1], B = L[i], den = A.ux * B.uy - A.uy * B.ux;
      if (Math.abs(den) < 1e-9) { out.push({ x: pts[i].x + B.nx * d, y: pts[i].y + B.ny * d }); continue; }
      const t = ((B.px - A.px) * B.uy - (B.py - A.py) * B.ux) / den;
      out.push({ x: A.px + A.ux * t, y: A.py + A.uy * t });
    }
    const Z = L[L.length - 1];
    out.push({ x: pts[n - 1].x + Z.nx * d, y: pts[n - 1].y + Z.ny * d });
    return out;
  },

  // ─────────────────────────── materials (WiFi loss, CCTV sight) ───────────────────────────
  // One list for both: WiFi's materials; CCTV sees through open and glass, every other material blocks the view.
  // A wall with no material takes each study's own default; an opening its type's (door timber, window glass, opening open).
  OPENING_MAT: { door: 'timber', window: 'glass', opening: 'open' },
  materials() {
    return (typeof WifiEngine !== 'undefined' && WifiEngine.MATERIALS) || { open: { name: 'Open / no wall', loss: [0, 0, 0] }, glass: { name: 'Glass', loss: [2, 3, 4] },
      drywall: { name: 'Drywall / partition', loss: [3, 4, 5] }, timber: { name: 'Timber / door', loss: [3, 4, 5] }, brick: { name: 'Brick', loss: [8, 10, 12] },
      concrete: { name: 'Concrete / block', loss: [12, 15, 18] }, metal: { name: 'Metal / lift shaft', loss: [20, 25, 30] } };
  },
  seeThrough(mat) { return mat === 'open' || mat === 'glass'; },
  /**
   * The walls as centreline segments in metres (x·f, y·f, the frame WiFi and CCTV work in), each with its material
   * (null = the study's default): the pieces between the openings, and each opening with its own material. Pure.
   * → [{ ax, ay, bx, by, mat, key }]
   */
  segmentsM(f) {
    const out = [];
    if (!f) return out;
    for (const w of this.walls()) {
      const g = this._geo(w); if (!g) continue;
      const P = (s) => [(g.a.x + g.ux * s) * f, (g.a.y + g.uy * s) * f];
      const seg = (u, v, mat, key) => { if (v - u > 1e-6) { const p = P(u), q = P(v); out.push({ ax: p[0], ay: p[1], bx: q[0], by: q[1], mat: mat || null, key }); } };
      const cuts = (w.openings || []).map(op => Object.assign({ op }, this._span(w, op, f, g))).sort((p, q) => p.s0 - q.s0);
      let s0 = 0;
      for (const c of cuts) { seg(s0, c.s0, w.material, 'w:' + w.id); seg(c.s0, c.s1, c.op.material || this.OPENING_MAT[c.op.type] || 'open', 'o:' + c.op.id); s0 = Math.max(s0, c.s1); }
      seg(s0, g.len, w.material, 'w:' + w.id);
    }
    return out;
  },

  // ─────────────────────────── doors and windows ───────────────────────────
  // wall.openings: [{ id, type door|window|opening, at (m from node a to the middle), w (m), hinge 0|1 (0 = the jamb
  // nearer node a), side 1|-1 (the face it opens to: + = the left of a → b) }]. Cut out of the band; rooms unchanged.
  OPENING: { door: { name: 'Door', w: 0.8 }, window: { name: 'Window', w: 1.2 }, opening: { name: 'Opening', w: 0.9 } },
  _geo(w) {
    const a = this.node(w.a), b = this.node(w.b); if (!a || !b) return null;
    const len = Math.hypot(b.x - a.x, b.y - a.y); if (len < 1e-9) return null;
    const ux = (b.x - a.x) / len, uy = (b.y - a.y) / len;
    return { a, b, len, ux, uy, nx: -uy, ny: ux };
  },
  // The opening's span along the wall in px from node a, kept inside the wall.
  _span(w, op, f, g) {
    g = g || this._geo(w); if (!g) return null;
    const W = Math.min(op.w / f, g.len), c = Math.max(W / 2, Math.min(g.len - W / 2, op.at / f));
    return { s0: c - W / 2, s1: c + W / 2, c };
  },
  // World positions of the openings of these walls (centre, hinge jamb, side), to put them back after the walls change.
  _capture(walls) {
    const f = this._f(), out = [];
    if (!f) return out;
    for (const w of walls) {
      const g = this._geo(w); if (!g) continue;
      for (const op of (w.openings || [])) {
        const sp = this._span(w, op, f, g), hs = op.hinge ? sp.s1 : sp.s0;
        out.push({ op, c: { x: g.a.x + g.ux * sp.c, y: g.a.y + g.uy * sp.c }, h: { x: g.a.x + g.ux * hs, y: g.a.y + g.uy * hs }, sn: { x: g.nx * (op.side || 1), y: g.ny * (op.side || 1) } });
      }
      w.openings = [];
    }
    return out;
  },
  _reassign(list, walls) {
    const f = this._f(); if (!f) return;
    for (const it of list) {
      let best = null;
      for (const w of walls) {
        const g = this._geo(w); if (!g) continue;
        const h = this._distSeg(it.c, g.a, g.b);
        if (h.d > Math.max(w.t / 2 / f, 2) || (best && h.d >= best.d)) continue;
        best = { w, g, d: h.d, s: h.t * g.len };
      }
      if (!best) continue;
      const { w, g } = best, sh = (it.h.x - g.a.x) * g.ux + (it.h.y - g.a.y) * g.uy;
      const op = Object.assign({}, it.op, { at: best.s * f, hinge: sh > best.s ? 1 : 0, side: (it.sn.x * g.nx + it.sn.y * g.ny) < 0 ? -1 : 1 });
      (w.openings || (w.openings = [])).push(op);
    }
  },
  // Add an opening to a wall with its middle at atM (m from node a); null when the wall is too short for it.
  addOpening(w, type, atM, wM) {
    const g = this._geo(w), f = this._f(); if (!g || !f) return null;
    const width = wM || (this.OPENING[type] || this.OPENING.door).w;
    if (g.len * f < width + 0.02) return null;
    const op = { id: AppState.planGenId('pmwo'), type, at: atM, w: width, hinge: 0, side: 1 };
    const sp = this._span(w, op, f, g); op.at = sp.c * f;
    (w.openings || (w.openings = [])).push(op);
    return op;
  },
  // The opening under the point: { wall, op }.
  openingAt(pt, zoom) {
    const f = this._f(); if (!f) return null;
    for (const w of this.walls()) {
      if (!(w.openings || []).length) continue;
      const g = this._geo(w); if (!g) continue;
      const s = (pt.x - g.a.x) * g.ux + (pt.y - g.a.y) * g.uy, d = Math.abs((pt.x - g.a.x) * g.nx + (pt.y - g.a.y) * g.ny);
      if (d > w.t / 2 / f + 4 / zoom) continue;
      for (const op of w.openings) { const sp = this._span(w, op, f, g); if (s >= sp.s0 && s <= sp.s1) return { wall: w, op }; }
    }
    return null;
  },
  // Door gaps Detect room bridged ([{a, b, type?}] world, across the opening): a door (or `type`) in the wall that now runs there.
  addDoorsFromGaps(gaps) {
    const f = this._f(); if (!f || !gaps || !gaps.length) return 0;
    let n = 0;
    for (const gp of gaps) {
      const m = { x: (gp.a.x + gp.b.x) / 2, y: (gp.a.y + gp.b.y) / 2 }, wM = Math.hypot(gp.b.x - gp.a.x, gp.b.y - gp.a.y) * f;
      if (wM < 0.4 || wM > 3) continue;
      let best = null;
      for (const w of this.walls()) {
        const g = this._geo(w); if (!g) continue;
        if (Math.abs(((gp.b.x - gp.a.x) * g.ny - (gp.b.y - gp.a.y) * g.nx)) / (wM / f) < 0.9) continue;   // the gap runs along the wall
        const h = this._distSeg(m, g.a, g.b);
        if (h.d > w.t / 2 / f + 0.1 / f || (best && h.d >= best.d)) continue;
        best = { w, g, d: h.d, s: h.t * g.len };
      }
      if (!best) continue;
      if ((best.w.openings || []).some(op => Math.abs(op.at - best.s * f) < Math.max(op.w, wM) / 2)) continue;   // the gap on the other face of the same wall
      if (this.addOpening(best.w, gp.type || 'door', best.s * f, Math.round(wM * 20) / 20)) n++;
    }
    return n;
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
    const prevMap = this._faceRooms || new Map();
    if (!f) return { lost: [], made: [], merged: [] };
    this._faceRooms = new Map();
    const faces = this.faces(pm.wallNodes, pm.walls);
    const wallById = new Map(pm.walls.map(w => [w.id, w]));
    for (const fc of faces) {
      const d = fc.walls.map(id => { const w = wallById.get(id); return (w.t / 2 + (w.fin || 0)) / f; });
      const r = this.offsetPoly(fc.pts, d);
      fc.room = r ? r.pts : null;
    }
    // Which face each room on walls is: the face its inside point is in, and the one sharing most walls with the face
    // it had (so a room keeps its own face while a wall is dragged across its middle). Larger rooms choose first.
    const prev = new Map();
    for (const [wid, rids] of (opts.prevMap || prevMap)) for (const rid of rids) { if (!prev.has(rid)) prev.set(rid, new Set()); prev.get(rid).add(wid); }
    const rooms = (pm.rooms || []).filter(rm => rm.wall && rm.points && rm.points.length >= 3);
    const info = new Map(rooms.map(rm => [rm, { ip: this._interior(rm.points), area: Math.abs(this._sa(rm.points)) }]));
    const pairs = [];
    for (const rm of rooms) {
      const { ip } = info.get(rm), pw = prev.get(rm.id);
      for (const fc of faces) {
        if (!fc.room) continue;
        const inside = this._pip(ip, fc.pts), shared = pw ? fc.walls.filter(id => pw.has(id)).length : 0;
        if (inside || shared >= 2) pairs.push({ rm, fc, score: (inside ? 1000 : 0) + shared, area: info.get(rm).area });
      }
    }
    pairs.sort((x, y) => y.score - x.score || y.area - x.area);
    const taken = new Map(), placed = new Map();
    for (const pr of pairs) { if (taken.has(pr.fc) || placed.has(pr.rm)) continue; taken.set(pr.fc, pr.rm); placed.set(pr.rm, pr.fc); }
    const lost = [], merged = [];
    for (const rm of rooms) {
      if (placed.has(rm)) continue;
      // its face was joined to a neighbour's (the wall between them deleted): the two rooms become one, the larger keeps its name
      const host = !opts.live && faces.find(fc => fc.room && taken.has(fc) && this._pip(info.get(rm).ip, fc.pts));
      if (host) {
        const other = taken.get(host);
        const keep = info.get(rm).area > info.get(other).area ? rm : other, drop = keep === rm ? other : rm;
        taken.set(host, keep); placed.delete(drop); placed.set(keep, host);
        merged.push({ keep, drop });
        continue;
      }
      if (!rm.open) lost.push(rm);
      rm.open = true;                                        // its walls don't close (yet): it keeps its last outline until they do
    }
    if (merged.length) { const gone = new Set(merged.map(m => m.drop)); pm.rooms = pm.rooms.filter(r => !gone.has(r)); if (typeof PlanMarkup !== 'undefined' && PlanMarkup.selectedIds) for (const m of merged) PlanMarkup.selectedIds.delete(m.drop.id); }
    for (const [rm, fc] of placed) {
      delete rm.open;
      rm.points = this._alignTo(fc.room, rm.points);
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
    // a wall drawn across a room splits it: the larger part keeps the room (its name and settings), the other is new
    for (const m of made) {
      const fm = faces.find(fc => fc.room && this._pip(this._interior(m.points), fc.pts)); if (!fm) continue;
      for (const [r, fr] of placed) {
        const pw = prev.get(r.id); if (!pw || fm.walls.filter(id => pw.has(id)).length < 2) continue;
        if (Math.abs(this._sa(fm.room)) <= Math.abs(this._sa(fr.room))) continue;
        const rp = r.points; r.points = this._alignTo(fm.room, rp); m.points = fr.room.map(p => ({ x: p.x, y: p.y }));
        for (const [wid, rids] of this._faceRooms) this._faceRooms.set(wid, rids.map(id => id === r.id ? '\u0000' : id === m.id ? r.id : id).map(id => id === '\u0000' ? m.id : id));
        placed.set(r, fm);
        break;
      }
    }
    this._mapKey = this._mapKeyNow();
    if (!opts.quiet && typeof UI !== 'undefined') {
      if (merged.length) UI.toast(merged.map(m => `${m.drop.name || 'A room'} joined ${m.keep.name || 'its neighbour'}`).join(', ') + ': the wall between them is gone. Undo (Ctrl+Z) brings it back.', 'info', 6000);
      if (lost.length) UI.toast(`${lost.map(r => r.name || 'A room').join(', ')}: the walls round ${lost.length === 1 ? 'it' : 'them'} no longer close (shown dashed red). ${lost.length === 1 ? 'It keeps' : 'They keep'} the last outline until a wall closes the gap.`, 'warn', 7000);
    }
    return { lost, made, merged };
  },

  // Rooms on a wall (from the last rebuild).
  roomsOn(wid) {
    this._mapFresh();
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
    const fin = (o.fin || 0) / f, maxGap = this.MAX_GAP_M / f + 2 * fin, tol = 0.08 / f, minOv = 0.05 / f;   // corners closer than 80 mm are one (a real step of 100 mm+ stays)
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
        else if ((ma || mb) && pj.len <= (ma || mb).gap + tol) meta[j] = { gap: (ma || mb).gap };   // the end of a shared edge: a sliver, or the thickness of the wall that meets it at an inside corner (an L-shaped hall round a bathroom)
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
      let off = this.offsetPoly(pts, wm.map(w => -w.d));
      // never leave a room without walls: with none of its own, it and its neighbour become one room
      if (!off) { const d = Math.min(...wm.map(w => w.d)); off = this.offsetPoly(pts, wm.map(() => -d)); }
      if (!off) off = { pts: pts.map(q => ({ ...q })), src: pts.map((q, k) => k) };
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
    const outlines = rooms.concat(others).map(r => ({ id: r.id, pts: r.points.map(p => ({ ...p })) }));   // edge materials are keyed by these outlines' edges
    const ops = this._capture(auto);                    // their doors and windows go back onto the walls made again
    this.deleteWalls([...autoIds]);
    const res = this.fromRooms(rooms.concat(others), Object.assign({ hints }, o || {}));
    this._reassign(ops, this.walls());
    res.mats = this.migrateEdgeMats(outlines);
    res.changed = res.changed.filter(c => !before.has(c.room) || Math.abs(c.after - c.before) >= 0.05);
    return res;
  },
  // The wall → room map is filled by rebuild; after a load, a floor switch or an undo it is re-made on first use.
  _mapFresh() {
    const key = this._mapKeyNow();
    if (this._mapKey === key) return;
    if ((AppState.planMarkup.walls || []).length && this._f()) this.rebuild({ quiet: true });
    else this._faceRooms = new Map();
    this._mapKey = this._mapKeyNow();
  },
  _mapKeyNow() { const pm = AppState.planMarkup; return (pm.activeFloorId || '') + '|' + (pm.walls || []).map(w => w.id + w.a + w.b).join(',') + '|' + (pm.rooms || []).filter(r => r.wall).map(r => r.id).join(','); },
  _faceWallsOf(rm) { this._mapFresh(); const out = []; for (const [wid, rids] of this._faceRooms) if (rids.includes(rm.id)) out.push(wid); return out; },

  // Indoor rooms always have walls, except on a reticulation site plan (where a "room" is a building that blocks a view).
  wallsOn() { const pm = AppState.planMarkup; return !!(pm && pm.settings && pm.settings.domain !== 'retic'); },

  /**
   * A room from its outline: **the corners are the room's inside** (its clear floor), and its walls are built outside
   * them (outside thickness `tExt`, plus the finish). A side along an existing wall uses that wall (the overlap rule in
   * addSegment), so a room drawn against its neighbour shares one wall. `base`: the room's own fields (name, task,
   * ceiling …). Faces the new walls close off elsewhere get rooms too. → the room, or null (not calibrated / too small)
   */
  roomFromOutline(pts, base) {
    const f = this._f(), pm = this._pm(), s = this.settings();
    if (!f || !pts || pts.length < 3) return null;
    const P = pts.map(p => ({ x: p.x, y: p.y })), fin = s.fin || 0, t = s.tExt;
    const off = this.offsetPoly(P, P.map(() => -(t / 2 + fin) / f));
    if (!off) return null;
    const tol = Math.max(0.01 / f, 1e-6), ring = off.pts, n = ring.length, newWalls = new Set();
    for (let k = 0; k < n; k++) for (const id of this.addSegment(ring[k], ring[(k + 1) % n], { t, fin, kind: 'external' }, tol)) newWalls.add(id);
    const rm = Object.assign({ id: AppState.planGenId('pmrm'), name: PlanMarkup.nextCounter('_room', 'Room '), color: null }, base || {}, { points: P, wall: true });
    delete rm.open;
    pm.rooms.push(rm);
    const r = this.rebuild({ newWalls, quiet: true });
    this._lastMade = (r.made || []).filter(x => x !== rm);   // other faces the new walls closed off
    return rm;
  },

  /**
   * Bring every floor of a project made before the walls rework up to it: overlapping / stacked walls become one,
   * and free indoor rooms get walls round them (rooms facing within 400 mm share one). Run when a project opens.
   * → [{ floor, converted, removed, changed: [{name, before, after}], gone: [names] }] or null when nothing changed
   */
  upgradeAll() {
    const pm = AppState.planMarkup;
    if (!this.wallsOn() || !pm || !Array.isArray(pm.floors)) return null;
    const active = pm.activeFloorId, out = [];
    for (const fl of pm.floors) {
      if (fl.id !== pm.activeFloorId) AppState.switchFloor(fl.id);
      const r = this._upgradeFloor();
      if (r) out.push(Object.assign({ floor: fl.name || 'Floor' }, r));
    }
    if (pm.activeFloorId !== active) AppState.switchFloor(active);
    this._faceRooms = new Map(); this._mapKey = null;
    return out.length ? out : null;
  },
  _upgradeFloor() {
    const f = this._f(); if (!f) return null;
    const pm = this._pm(), conv = this.convertible(), ov = this.overlaps().length;
    if (!conv.length && !ov) return null;
    const area = (r) => PlanEngine._polyArea(r.points) * f * f;
    const before = new Map((pm.rooms || []).filter(r => (r.kind || 'room') === 'room' && r.points && r.points.length >= 3).map(r => [r.id, { name: r.name || 'Room', a: area(r) }]));
    this._faceRooms = new Map();
    let removed = 0;
    if (ov) { removed = this.tidyOverlaps(); this.rebuild({ quiet: true, prevMap: new Map() }); }
    if (conv.length) { this.rebuild({ quiet: true }); this.regenerate(conv); }
    const changed = [], gone = [];
    for (const [id, b] of before) {
      const r = pm.rooms.find(x => x.id === id);
      if (!r) { gone.push(b.name); continue; }
      const a = area(r);
      if (Math.abs(a - b.a) > 0.01 * Math.max(b.a, 1e-9)) changed.push({ name: b.name, before: b.a, after: a });
    }
    return { converted: conv.length, removed, changed, gone };
  },
  reportUpgrade(rep) {
    if (typeof UI === 'undefined' || !rep) return;
    const conv = rep.reduce((s, r) => s + r.converted, 0), rem = rep.reduce((s, r) => s + r.removed, 0);
    const what = [conv ? `${conv} room${conv === 1 ? '' : 's'} given walls` : '', rem ? `${rem} overlapping wall${rem === 1 ? '' : 's'} merged` : ''].filter(Boolean).join(' and ');
    const multi = rep.length > 1 || (AppState.planMarkup.floors || []).length > 1;
    const rows = rep.flatMap(r => r.changed.map(c => `• ${multi ? r.floor + ' › ' : ''}${c.name}: ${c.before.toFixed(1)} m² → ${c.after.toFixed(1)} m²`)
      .concat(r.gone.map(g => `• ${multi ? r.floor + ' › ' : ''}${g}: joined the room it overlapped`)));
    if (!rows.length) { UI.toast(`Rooms and walls brought up to date: ${what}. No room area changed. Undo (Ctrl+Z) puts them back.`, 'success', 7000); return; }
    const msg = `This project was made before rooms always had walls. On opening it: ${what}.\n\nThese rooms changed:\n${rows.join('\n')}\n\nUndo (Ctrl+Z) puts the floor back as it was. Nothing is saved until you save.`;
    // A toast, not a modal: the note must not block the first look at the project. The first three rooms are in the toast,
    // the full list goes to the console, and `PlanWalls.showUpgradeNote()` reopens it as the old dialog.
    this._lastUpgrade = { title: 'Rooms and walls brought up to date', msg };
    const more = rows.length > 3 ? `\n... and ${rows.length - 3} more (full list in the console, F12)` : '';
    UI.toast(`Rooms and walls brought up to date: ${what}. Ctrl+Z undoes it.\n${rows.slice(0, 3).join('\n')}${more}`, 'info', 12000);
    if (typeof console !== 'undefined') console.info('[PlanWalls] ' + msg);
  },
  // The last upgrade note in full (the rooms whose area changed), as the dialog it used to be.
  showUpgradeNote() { const n = this._lastUpgrade; if (n && UI.alert) UI.alert(n.msg, { title: n.title }); },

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

  /**
   * The WiFi / CCTV materials set on room edges move onto the wall each edge now lies on (outlines: the rooms' outlines
   * before they were tied to walls). Where the two faces of a wall disagree the higher WiFi loss wins.
   * → { moved, conflicts: [wall ids] }
   */
  migrateEdgeMats(outlines) {
    const st = AppState.planMarkup.settings, wm = (st.wifi && st.wifi.wallMats) || {}, cm = (st.cctv && st.cctv.wallMats) || {};
    const f = this._f(), M = this.materials(), out = { moved: 0, conflicts: [] };
    if (!f) return out;
    const loss = (k) => (M[k] && M[k].loss ? M[k].loss[1] : 0);
    for (const r of outlines) {
      const n = r.pts.length;
      for (let i = 0; i < n; i++) {
        const key = r.id + ':' + i;
        let mat = wm[key] && M[wm[key]] ? wm[key] : null;
        if (!mat && cm[key] === 'glass') mat = 'glass';
        if (!mat && cm[key] === 'open') mat = 'open';
        if (!mat) continue;
        const a = r.pts[i], b = r.pts[(i + 1) % n], L = Math.hypot(b.x - a.x, b.y - a.y); if (L < 1e-9) continue;
        const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        let best = null;
        for (const w of this.walls()) {
          const g = this._geo(w); if (!g) continue;
          if (Math.abs(((b.x - a.x) * g.uy - (b.y - a.y) * g.ux) / L) > 0.05) continue;
          const h = this._distSeg(m, g.a, g.b);
          if (h.t <= 0 || h.t >= 1 || h.d > (w.t / 2 + (w.fin || 0) + 0.25) / f || (best && h.d >= best.d)) continue;
          best = { w, d: h.d };
        }
        if (!best) continue;
        const w = best.w;
        if (w.material && w.material !== mat) { if (!out.conflicts.includes(w.id)) out.conflicts.push(w.id); if (loss(mat) <= loss(w.material)) continue; }
        if (w.material !== mat) { w.material = mat; out.moved++; }
      }
    }
    return out;
  },

  reportChanges(res, n) {
    if (typeof UI === 'undefined') return;
    const ch = res.changed;
    const mc = res.mats && res.mats.conflicts.length ? `\n\n${res.mats.conflicts.length} wall${res.mats.conflicts.length === 1 ? ' had' : 's had'} a different WiFi / CCTV material on each face; the one that stops more signal was kept.` : '';
    if (mc && !ch.length) { UI.alert(`${res.walls} wall${res.walls === 1 ? '' : 's'} made round ${n} room${n === 1 ? '' : 's'}. No room area changed.${mc}`, { title: 'Walls made from rooms' }); return; }
    if (!ch.length) { UI.toast(`${res.walls} wall${res.walls === 1 ? '' : 's'} made round ${n} room${n === 1 ? '' : 's'}. No room area changed.`, 'success', 5000); return; }
    const rows = ch.map(c => `• ${c.room.name || 'Room'}: ${c.before.toFixed(1)} m² → ${c.after.toFixed(1)} m²`).join('\n');
    const msg = `${res.walls} wall${res.walls === 1 ? '' : 's'} made round ${n} room${n === 1 ? '' : 's'}. These rooms did not line up with their walls (or were drawn touching, with no wall between them) and were laid onto them, which changed their area:\n\n${rows}${mc}\n\nUndo (Ctrl+Z) puts the rooms back as they were.`;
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
  // The fill pieces of every wall: its band less its openings, plus a mitred join at every node where walls meet.
  _shapes(f, noOpenings) {
    const pos = new Map(this.nodes().map(n => [n.id, n])), polys = [];
    const at = new Map();
    for (const w of this.walls()) {
      const g = this._geo(w); if (!g) continue;
      const { a, b, ux, uy } = g, h = w.t / 2 / f, px = -uy * h, py = ux * h;
      const cuts = noOpenings ? [] : (w.openings || []).map(op => this._span(w, op, f, g)).sort((p, q) => p.s0 - q.s0);
      let s0 = 0;
      const piece = (u, v) => { if (v - u > 1e-6) polys.push({ w, pts: [{ x: a.x + ux * u + px, y: a.y + uy * u + py }, { x: a.x + ux * v + px, y: a.y + uy * v + py }, { x: a.x + ux * v - px, y: a.y + uy * v - py }, { x: a.x + ux * u - px, y: a.y + uy * u - py }] }); };
      for (const c of cuts) { piece(s0, c.s0); s0 = Math.max(s0, c.s1); }
      piece(s0, g.len);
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

  /**
   * The outline of all the walls together: every edge of every fill piece, less the parts inside another piece (a
   * point just outside the edge falls inside another piece). → [[x1, y1, x2, y2]] world px. Pure (node-tested).
   */
  outlineOf(shapes) {
    const S = shapes.filter(p => p.length >= 3).map(p => {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const q of p) { x0 = Math.min(x0, q.x); y0 = Math.min(y0, q.y); x1 = Math.max(x1, q.x); y1 = Math.max(y1, q.y); }
      return { p, sgn: this._sa(p) > 0 ? 1 : -1, x0, y0, x1, y1 };
    });
    const out = [];
    const segX = (a, b, c, d) => {   // parameter on ab where it meets cd (ends included), or null
      const ux = b.x - a.x, uy = b.y - a.y, vx = d.x - c.x, vy = d.y - c.y, den = ux * vy - uy * vx;
      if (Math.abs(den) < 1e-12) return null;
      const t = ((c.x - a.x) * vy - (c.y - a.y) * vx) / den, r = ((c.x - a.x) * uy - (c.y - a.y) * ux) / den;
      return (t > 1e-9 && t < 1 - 1e-9 && r >= -1e-9 && r <= 1 + 1e-9) ? t : null;
    };
    S.forEach((A, ia) => {
      const n = A.p.length;
      for (let k = 0; k < n; k++) {
        const a = A.p[k], b = A.p[(k + 1) % n], L = Math.hypot(b.x - a.x, b.y - a.y);
        if (L < 1e-9) continue;
        const bx0 = Math.min(a.x, b.x), bx1 = Math.max(a.x, b.x), by0 = Math.min(a.y, b.y), by1 = Math.max(a.y, b.y);
        const near = S.filter((B, ib) => ib !== ia && B.x1 >= bx0 - 1e-6 && B.x0 <= bx1 + 1e-6 && B.y1 >= by0 - 1e-6 && B.y0 <= by1 + 1e-6);
        const ts = [0, 1];
        for (const B of near) for (let j = 0; j < B.p.length; j++) { const t = segX(a, b, B.p[j], B.p[(j + 1) % B.p.length]); if (t != null) ts.push(t); }
        ts.sort((x, y) => x - y);
        // outward normal of this edge (the piece's inside is on its left when its area is positive)
        const ox = (b.y - a.y) / L * A.sgn, oy = -(b.x - a.x) / L * A.sgn, eps = 1e-3 * Math.max(1, Math.min(L, 50) / 50);
        let run = null;
        for (let i = 0; i + 1 < ts.length; i++) {
          if (ts[i + 1] - ts[i] < 1e-9) continue;
          const tm = (ts[i] + ts[i + 1]) / 2, m = { x: a.x + (b.x - a.x) * tm + ox * eps, y: a.y + (b.y - a.y) * tm + oy * eps };
          const m0 = { x: a.x + (b.x - a.x) * tm, y: a.y + (b.y - a.y) * tm };
          // inside another piece, or the same edge of an earlier piece (two pieces share a face: drawn once)
          const hidden = near.some(B => m.x >= B.x0 && m.x <= B.x1 && m.y >= B.y0 && m.y <= B.y1 && this._pip(m, B.p))
            || near.some(B => S.indexOf(B) < ia && B.p.some((q, j) => { const r = B.p[(j + 1) % B.p.length], lq = Math.hypot(r.x - q.x, r.y - q.y);
              if (lq < 1e-9) return false;
              const oxB = (r.y - q.y) / lq * B.sgn, oyB = -(r.x - q.x) / lq * B.sgn;
              return ox * oxB + oy * oyB > 0.999 && this._distSeg(m0, q, r).d < 1e-6; }));
          if (!hidden) { if (run && Math.abs(run[1] - ts[i]) < 1e-9) run[1] = ts[i + 1]; else { if (run) out.push(run); run = [ts[i], ts[i + 1], a, b]; } }
        }
        if (run) out.push(run);
      }
    });
    return out.map(([t0, t1, a, b]) => [a.x + (b.x - a.x) * t0, a.y + (b.y - a.y) * t0, a.x + (b.x - a.x) * t1, a.y + (b.y - a.y) * t1]);
  },

  // Everything drawn for the walls, cached until a wall changes: fill pieces, outline, door and window symbols.
  geometry() {
    const f = this._f(); if (!f) return null;
    const key = f + '|' + JSON.stringify(this.walls()) + JSON.stringify(this.nodes());
    if (this._geomKey === key) return this._geom;
    const { polys, joins } = this._shapes(f);
    const outline = this.outlineOf(polys.map(p => p.pts).concat(joins));
    const doors = [], windows = [], gaps = [];
    for (const w of this.walls()) {
      const g = this._geo(w); if (!g) continue;
      const h = w.t / 2 / f;
      for (const op of (w.openings || [])) {
        const sp = this._span(w, op, f, g), P = (s, o) => ({ x: g.a.x + g.ux * s + g.nx * o, y: g.a.y + g.uy * s + g.ny * o });
        if (op.type === 'window') {
          for (const o of [-h, 0, h]) windows.push([P(sp.s0, o), P(sp.s1, o)]);
        } else if (op.type === 'door') {
          const sd = op.side || 1, hs = op.hinge ? sp.s1 : sp.s0, os = op.hinge ? sp.s0 : sp.s1, W = sp.s1 - sp.s0;
          const H = P(hs, sd * h), leafEnd = P(hs, sd * (h + W)), shut = P(os, sd * h);
          const a1 = Math.atan2(leafEnd.y - H.y, leafEnd.x - H.x), a2 = Math.atan2(shut.y - H.y, shut.x - H.x);
          let d = a2 - a1; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI;
          const arc = []; for (let i = 0; i <= 12; i++) { const t = a1 + d * i / 12; arc.push({ x: H.x + Math.cos(t) * W, y: H.y + Math.sin(t) * W }); }
          doors.push({ leaf: [H, leafEnd], arc, w, op });
        } else gaps.push({ w, op });
      }
    }
    this._geomKey = key;
    this._geom = { polys, joins, outline, doors, windows, gaps };
    return this._geom;
  },

  draw(ctx, zoom, opts) {
    const f = this._f();
    if (!f || !this.walls().length) return;
    const sel = (opts && opts.noSel) || typeof PlanMarkup === 'undefined' ? new Set() : PlanMarkup.selectedIds;
    const G = this.geometry(), { polys, joins } = G;
    ctx.save();
    const pat = this._pattern(ctx);
    if (pat && pat.setTransform && typeof DOMMatrix !== 'undefined') pat.setTransform(new DOMMatrix([1 / zoom, 0, 0, 1 / zoom, 0, 0]));
    ctx.fillStyle = pat;
    ctx.beginPath();
    for (const p of polys) { ctx.moveTo(p.pts[0].x, p.pts[0].y); for (let i = 1; i < 4; i++) ctx.lineTo(p.pts[i].x, p.pts[i].y); ctx.closePath(); }
    for (const j of joins) { ctx.moveTo(j[0].x, j[0].y); for (let i = 1; i < j.length; i++) ctx.lineTo(j[i].x, j[i].y); ctx.closePath(); }
    ctx.fill('nonzero');
    ctx.strokeStyle = '#1f2937'; ctx.lineWidth = 1 / zoom; ctx.beginPath();
    for (const s of G.outline) { ctx.moveTo(s[0], s[1]); ctx.lineTo(s[2], s[3]); }
    ctx.stroke();
    // doors (leaf + swing) and windows (the two faces and the glass)
    ctx.strokeStyle = '#334155'; ctx.lineWidth = 1 / zoom; ctx.beginPath();
    for (const d of G.doors) { ctx.moveTo(d.leaf[0].x, d.leaf[0].y); ctx.lineTo(d.leaf[1].x, d.leaf[1].y); }
    for (const l of G.windows) { ctx.moveTo(l[0].x, l[0].y); ctx.lineTo(l[1].x, l[1].y); }
    ctx.stroke();
    ctx.setLineDash([4 / zoom, 3 / zoom]); ctx.beginPath();
    for (const d of G.doors) { d.arc.forEach((q, i) => i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)); }
    ctx.stroke(); ctx.setLineDash([]);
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

  // The walls for the plan DXF (plan px; plan_dxf.py turns them into metres): hatched fill pieces, the outline, and
  // the door / window symbols. null when there are none.
  dxfData() {
    if (!this.walls().length || !this._f()) return null;
    const G = this.geometry(), P = (q) => [q.x, q.y];
    return {
      fills: G.polys.map(p => p.pts.map(P)).concat(G.joins.map(j => j.map(P))),
      outline: G.outline,
      doors: G.doors.map(d => ({ leaf: d.leaf.map(P), arc: d.arc.map(P), w: d.op.w })),
      windows: G.windows.map(l => l.map(P)),
    };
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
      <div class="plan-field"><label>Material (WiFi signal, CCTV view) ${this._matSel(same('material') ? (w0.material || '') : '-', 'mat', null, 'Each study’s default')}</label>
        <div style="font-size:12px;color:var(--text-muted)">${this._matNote(same('material') ? w0.material : null)}</div></div>
      ${one ? `<div class="plan-props-sec">Rooms on this wall</div>
        ${rooms.length ? `<div style="display:grid;grid-template-columns:1fr auto;gap:4px 12px;font-size:13px">${rooms.map(r => `<span>${escHtml(r.name || 'Room')}</span><span>${f ? (PlanEngine._polyArea(r.points) * f * f).toFixed(1) + ' m²' : ''}</span>`).join('')}</div>` : '<div style="font-size:13px;color:var(--text-muted)">None yet: a room appears when walls close round it.</div>'}` : ''}
      ${one ? this._openingsHtml(one) : ''}
      <p style="font-size:12px;color:var(--text-muted);margin:8px 0">Drag the wall to slide it; the rooms on it follow. Drag a corner (white square) to move it. Shift-click a wall to add a corner, Alt-click or double-click a corner to remove it.</p>
      <button class="plan-props-delete" data-role="delete">Delete</button>`;
  },

  _matSel(cur, attr, opId, blank) {
    const M = this.materials();
    return `<select data-pw="${attr}"${opId ? ` data-op="${escHtml(opId)}"` : ''} aria-label="Material" style="width:100%">${cur === '-' ? '<option value="-" selected>(mixed)</option>' : ''}<option value=""${cur === '' ? ' selected' : ''}>${escHtml(blank)}</option>${Object.entries(M).map(([k, v]) => `<option value="${k}"${k === cur ? ' selected' : ''}>${escHtml(v.name)}</option>`).join('')}</select>`;
  },
  _matNote(mat) {
    const M = this.materials();
    if (!mat || !M[mat]) return 'WiFi uses its default wall material; CCTV its default wall.';
    return `WiFi: ${M[mat].loss.join(' · ')} dB at 2.4 · 5 · 6 GHz. CCTV: ${this.seeThrough(mat) ? 'sees through' : 'blocks the view'}.`;
  },

  _openingsHtml(w) {
    const ops = w.openings || [];
    const typeSel = (op) => `<select data-pw="op-type" data-op="${escHtml(op.id)}" aria-label="Type">${Object.entries(this.OPENING).map(([k, v]) => `<option value="${k}"${k === op.type ? ' selected' : ''}>${v.name}</option>`).join('')}</select>`;
    const rows = ops.map(op => `<div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;padding:4px 0;border-top:1px solid var(--border-color,#ddd)${op.id === this._selOp ? ';background:rgba(37,99,235,0.08)' : ''}">
        ${typeSel(op)}
        <label style="display:flex;align-items:center;gap:4px"><input type="number" min="300" max="6000" step="50" data-pw="op-w" data-op="${escHtml(op.id)}" value="${Math.round(op.w * 1000)}" aria-label="Width in mm" style="width:72px"> mm</label>
        ${this._matSel(op.material || '', 'op-mat', op.id, ((this.materials()[this.OPENING_MAT[op.type]] || {}).name || 'Open') + ' (default)')}
        ${op.type === 'door' ? `<button type="button" class="plan-btn" data-pw="op-hinge" data-op="${escHtml(op.id)}" title="Hinge at the other jamb">Flip hinge</button><button type="button" class="plan-btn" data-pw="op-side" data-op="${escHtml(op.id)}" title="Open to the other side">Flip side</button>` : ''}
        <button type="button" class="plan-btn" data-pw="op-del" data-op="${escHtml(op.id)}" aria-label="Remove this ${escHtml((this.OPENING[op.type] || {}).name || 'opening').toLowerCase()}">✕</button></div>`).join('');
    return `<div class="plan-props-sec">Doors and windows</div>${rows || '<div style="font-size:13px;color:var(--text-muted)">None on this wall.</div>'}
      <div style="display:flex;gap:6px;margin-top:6px"><button type="button" class="plan-btn" data-pw="op-add" data-v="door">+ Door</button><button type="button" class="plan-btn" data-pw="op-add" data-v="window">+ Window</button><button type="button" class="plan-btn" data-pw="op-add" data-v="opening">+ Opening</button></div>
      <p style="font-size:12px;color:var(--text-muted);margin:4px 0 0">Drag a door or window along its wall to move it.</p>`;
  },

  // ─────────────────────────── the Space panels: Draw, Openings, the Building card ───────────────────────────
  DRAW_TOOLS: { envelope: 'envelope', walls: 'wall', room: 'room', rect: 'roomrect' },
  // The tool the Draw row arms: the last Draw mode used.
  drawTool() { return this.DRAW_TOOLS[this.settings().drawMode] || 'roomrect'; },
  isDrawTool(t) { return !!t && (t.id === 'wall' || t.id === 'roomrect' || t.id === 'envelope' || (t.id === 'room' && !(t._opts && t._opts.type === 'outdoor'))); },

  /**
   * A building's envelope: `loop` (world px, closed) is the **outside face**; its walls are built inwards from it,
   * edge k `t[k]` m thick (null / missing → the Building card's outside thickness), type External, through addSegment
   * (so it never doubles a wall already there). The inside is left without a room unless `room` (then one room
   * fills it). `gaps` [{a, b, type}] world px: doors / windows put in the new walls.
   * → { walls: [ids], room, openings: n } or null (not calibrated / too small for its walls)
   */
  envelopeFromOutline(loop, o) {
    o = o || {};
    const f = this._f(), s = this.settings();
    if (!f || !loop || loop.length < 3) return null;
    const P = loop.map(p => ({ x: p.x, y: p.y })), fin = s.fin || 0;
    const T = P.map((_, k) => (o.t && o.t[k] > 0.04 && o.t[k] < 1.01) ? o.t[k] : s.tExt);
    const off = this.offsetPoly(P, T.map(t => (t / 2 + fin) / f));
    if (!off) return null;
    const tol = Math.max(0.01 / f, 1e-6), ring = off.pts, n = ring.length, made = [];
    for (let k = 0; k < n; k++) {
      const e = off.src[k] >= 0 ? off.src[k] : off.src[(k + 1) % n];   // a step between two thicknesses takes the next edge's
      made.push(...this.addSegment(ring[k], ring[(k + 1) % n], { t: T[e] != null ? T[e] : s.tExt, fin, kind: 'external' }, tol));
    }
    const r = this.rebuild({ newWalls: o.room ? new Set(made) : null, quiet: true });
    const openings = o.gaps && o.gaps.length ? this.addDoorsFromGaps(o.gaps) : 0;
    return { walls: made, room: (r.made || [])[0] || null, openings };
  },
  // After an envelope: Draw goes on with the inside walls (centreline, the Building card's inside thickness).
  afterEnvelope() {
    const s = this.settings();
    s.drawMode = 'walls'; s.t = s.tInt; s.kind = 'internal'; s.draw = 'centre';
    if (typeof PlanTools !== 'undefined') PlanTools.set('wall');
  },

  // ── An envelope outline checked and edited before it is built (Draw › Envelope › Pick) ──
  // e = { outer: [world px, the outside face], t: [m per edge] | null, gaps: [{ k, c, w, type }] } — a door / window
  // rides on edge k at fraction c along it, w px wide, so it follows the edge when a corner or a side moves.
  envEditOf(src) {
    const outer = src.outer.map(p => ({ x: p.x, y: p.y }));
    return { outer, t: src.t ? outer.map((_, k) => src.t[k]) : null, gaps: this._envGapsIn(outer, src.gaps || []) };
  },
  // World gaps [{a, b, type}] → each on the edge nearest its middle.
  _envGapsIn(outer, world) {
    const n = outer.length, out = [];
    for (const g of world) {
      const m = { x: (g.a.x + g.b.x) / 2, y: (g.a.y + g.b.y) / 2 };
      let best = null;
      for (let k = 0; k < n; k++) { const h = this._distSeg(m, outer[k], outer[(k + 1) % n]); if (!best || h.d < best.d) best = { k, d: h.d, c: h.t }; }
      if (best) out.push({ k: best.k, c: best.c, w: Math.hypot(g.b.x - g.a.x, g.b.y - g.a.y), type: g.type });
    }
    return out;
  },
  // The gaps back in the world, across their edge as it is now.
  envGapsOut(e) {
    const n = e.outer.length;
    return e.gaps.map(g => {
      const A = e.outer[g.k % n], B = e.outer[(g.k + 1) % n], L = Math.hypot(B.x - A.x, B.y - A.y) || 1;
      const ux = (B.x - A.x) / L * g.w / 2, uy = (B.y - A.y) / L * g.w / 2, mx = A.x + (B.x - A.x) * g.c, my = A.y + (B.y - A.y) * g.c;
      return { a: { x: mx - ux, y: my - uy }, b: { x: mx + ux, y: my + uy }, type: g.type };
    });
  },
  // A corner on edge k at `pt` (the edge's thickness goes to both halves) → the new corner's index.
  envInsert(e, k, pt) {
    const world = this.envGapsOut(e);
    e.outer.splice(k + 1, 0, { x: pt.x, y: pt.y });
    if (e.t) e.t.splice(k + 1, 0, e.t[k]);
    e.gaps = this._envGapsIn(e.outer, world);
    return k + 1;
  },
  // Take corner i out (its two edges become one, as thick as the longer was); an outline keeps 3 corners → false.
  envRemove(e, i) {
    const n = e.outer.length; if (n <= 3) return false;
    const world = this.envGapsOut(e), prev = (i - 1 + n) % n, P = e.outer;
    if (e.t) {
      const lp = Math.hypot(P[i].x - P[prev].x, P[i].y - P[prev].y), li = Math.hypot(P[(i + 1) % n].x - P[i].x, P[(i + 1) % n].y - P[i].y);
      e.t[prev] = lp >= li ? e.t[prev] : e.t[i];
      e.t.splice(i, 1);
    }
    e.outer.splice(i, 1);
    e.gaps = this._envGapsIn(e.outer, world);
    return true;
  },
  // Slide edge k square to itself by d px (+ = to the right of a → b) from the corners in `base`.
  envSlide(e, k, base, d) {
    const n = e.outer.length, A = base[k], B = base[(k + 1) % n], L = Math.hypot(B.x - A.x, B.y - A.y) || 1;
    const nx = -(B.y - A.y) / L, ny = (B.x - A.x) / L;
    e.outer[k] = { x: A.x + nx * d, y: A.y + ny * d };
    e.outer[(k + 1) % n] = { x: B.x + nx * d, y: B.y + ny * d };
  },

  /**
   * The one Building settings card (a folded <details>, its summary the values in use): outside / inside wall
   * thickness, the finish, the door gap, the shortest wall a detection keeps and the DXF wall layers. Draw, Detect and
   * the upgrade of old projects all read these (the door gap is also Detect room's gap to close; the finish its inset).
   */
  buildingCard() {
    const s = this.settings(), rd = typeof PlanRoomDetect !== 'undefined' ? PlanRoomDetect.opts('room') : { layers: '', hatch: true };
    const short = (v) => v.length > 18 ? v.slice(0, 17) + '…' : v;
    const summary = `outside ${Math.round(s.tExt * 1000)} · inside ${Math.round(s.tInt * 1000)} · finish ${Math.round(s.fin * 1000)} mm · doors ≤ ${s.doorMax} m · layers ${short(rd.layers || '')}`;
    const num = (k, label, v, min, max, step) => `<label class="plan-field" style="font-size:12px">${label}<input type="number" min="${min}" max="${max}" step="${step}" data-pw="${k}" value="${v}" style="width:100%"></label>`;
    return `<details class="pf-settings" data-pw-settings${this._bOpen ? ' open' : ''} style="border:1px solid var(--border-color,#d0d0d0);border-radius:6px;padding:6px 8px;margin-bottom:8px">
      <summary style="cursor:pointer;font-size:13px"><b>Building</b> <span style="color:var(--text-muted)">${escHtml(summary)}</span></summary>
      <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:4px 8px;margin-top:6px">
        ${num('b-text', 'Outside wall (mm)', Math.round(s.tExt * 1000), 50, 1000, 5)}
        ${num('b-tint', 'Inside wall (mm)', Math.round(s.tInt * 1000), 50, 1000, 5)}
        ${num('b-fin', 'Finish, each face (mm)', Math.round(s.fin * 1000), 0, 100, 1)}
        ${num('b-door', 'Door gaps up to (m)', s.doorMax, 0.5, 3, 0.1)}
      </div>
      <div style="font-size:11px;font-weight:600;letter-spacing:.05em;text-transform:uppercase;color:var(--text-muted);margin-top:6px">Detect</div>
      <label class="plan-field" style="font-size:12px">Wall layers (DXF, regex)<input type="text" data-pw="b-layers" value="${escHtml(rd.layers || '')}" style="width:100%"></label>
      <label style="display:flex;gap:6px;font-size:12px;margin:2px 0"><input type="checkbox" data-pw="b-hatch"${rd.hatch ? ' checked' : ''}> Hatched walls count as walls</label>
      ${num('b-minlen', 'Shortest wall kept (m)', s.minWallLen, 0, 5, 0.1)}
      ${(s.skipLayers || []).length ? `<div class="plan-field" style="font-size:12px">Layers left out: ${s.skipLayers.map(l => `<button type="button" class="plan-btn" data-pw="b-unskip" data-l="${escHtml(l)}" title="Use this layer again" style="padding:1px 8px">${escHtml(l)} ✕</button>`).join(' ')}</div>` : ''}
      <p style="font-size:11px;color:var(--text-muted);margin:4px 0 0">Stored with the project. Draw, Detect and the clean-up of old projects all use these.</p>
    </details>`;
  },
  _bindCard(el) { const d = el.querySelector('[data-pw-settings]'); if (d) d.addEventListener('toggle', () => { this._bOpen = d.open; }); },
  _onCard(k, t, isClick, isChange) {
    const s = this.settings(), rd = typeof PlanRoomDetect !== 'undefined' ? PlanRoomDetect.opts('room') : {};
    const mm = (v, lo, hi) => { const x = parseFloat(v); return Number.isFinite(x) ? Math.max(lo, Math.min(hi, x)) / 1000 : null; };
    const num = (v, lo, hi) => { const x = parseFloat(v); return Number.isFinite(x) ? Math.max(lo, Math.min(hi, x)) : null; };
    if (k === 'b-unskip' && isClick) s.skipLayers = (s.skipLayers || []).filter(l => l !== t.dataset.l);
    else if (k === 'b-hatch' && isChange) rd.hatch = t.checked;
    else if (!isChange) return false;
    else if (k === 'b-text') { const v = mm(t.value, 50, 1000); if (v) s.tExt = v; }
    else if (k === 'b-tint') { const v = mm(t.value, 50, 1000); if (v) s.tInt = v; }
    else if (k === 'b-fin') { const v = mm(t.value, 0, 100); s.fin = v || 0; }
    else if (k === 'b-door') { const v = num(t.value, 0.5, 3); if (v != null) { s.doorMax = v; rd.gapM = v; } }
    else if (k === 'b-layers') rd.layers = t.value || (typeof PlanRoomDetect !== 'undefined' ? PlanRoomDetect._defLayers('room') : '');
    else if (k === 'b-minlen') { const v = num(t.value, 0, 5); if (v != null) s.minWallLen = v; }
    else return false;
    PlanMarkup.markDirty();
    if (typeof PlanWallDetect !== 'undefined' && PlanWallDetect.settingsChanged) PlanWallDetect.settingsChanged(k);
    PlanMarkup.refreshProps(); PlanEngine.requestDraw({ fg: true });
    return true;
  },

  // The Draw panel: the modes (Envelope · Walls · Room · Rectangle), Room from a shape… (an action: it opens its dialog
  // and Draw stays in its mode), the Building card, then the mode's own options.
  renderDrawPanel(el, tool) {
    const s = this.settings(), f = this._f(), cur = tool.id === 'wall' ? 'walls' : tool.id === 'roomrect' ? 'rect' : tool.id === 'envelope' ? 'envelope' : 'room';
    const chip = (v, l) => `<button type="button" class="plan-btn" data-pw="dmode" data-v="${v}" aria-pressed="${cur === v}" style="${cur === v ? 'font-weight:600;outline:2px solid var(--accent,#2563eb)' : ''}">${l}</button>`;
    el.innerHTML = `<div class="plan-props-title">Draw</div>
      ${f ? '' : '<p style="color:#b45309;font-size:13px">Calibrate the plan first: walls are drawn at their real thickness.</p>'}
      <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:6px" role="group" aria-label="Draw">${chip('envelope', 'Envelope')}${chip('walls', 'Walls')}${chip('room', 'Room')}${chip('rect', 'Rectangle')}</div>
      ${typeof RoomShape !== 'undefined' ? '<button type="button" class="plan-btn" data-pw="dshape" title="Rectangle, L, T, U or any outline, typed in sizes. Draw stays in the mode it is in." style="width:100%;border-style:dashed;margin-bottom:8px">Room from a shape…</button>' : ''}
      ${this.buildingCard()}
      ${cur === 'walls' ? this._wallOptsHtml() : cur === 'envelope' ? this._envOptsHtml(tool) : this._roomOptsHtml(cur === 'rect')}`;
    this._bindCard(el);
  },
  _envOptsHtml(tool) {
    const s = this.settings(), by = s.envBy;
    const seg = (v, l) => `<button type="button" class="plan-btn" data-pw="envby" data-v="${v}" aria-pressed="${by === v}" style="flex:1;${by === v ? 'font-weight:600;outline:2px solid var(--accent,#2563eb)' : ''}">${l}</button>`;
    const help = {
      pick: 'Point inside a building: the outside outline of its walls on the DXF lights up. Click it to check and edit its corners and sides before the walls are built. Shift-click adds a building to a set (Enter takes the set), Alt-click takes one out.',
      corners: 'Click the outside corners of the building; click the first corner, or press Enter, to close it. Backspace takes one back, Esc cancels.',
      rect: 'Click two opposite outside corners, or press, drag and let go. Esc cancels.',
    }[by];
    const env = tool && tool._env;
    if (by === 'pick' && tool && tool._edit) {
      const n = tool._edit.length, c = tool._edit.reduce((a, e) => a + e.outer.length, 0);
      return `<p style="font-size:13px;margin:4px 0 8px"><b>Check the outline${n > 1 ? 's' : ''} before ${n > 1 ? 'they are' : 'it is'} built.</b> ${n > 1 ? `${n} buildings, ` : ''}${c} corners. Nothing is built yet.</p>
        <ul style="font-size:12px;color:var(--text-muted);margin:0 0 8px;padding-left:18px">
          <li>Drag a corner to move it; drag a side to slide it square to itself.</li>
          <li>Shift-click (or double-click) a side to add a corner there.</li>
          <li>Alt-click (or double-click) a corner to take it out.</li>
          <li>Backspace undoes the last change.</li></ul>
        <div style="display:flex;gap:6px;margin-bottom:10px"><button type="button" class="plan-btn primary" data-pw="envbuild" style="flex:1">Build the walls (Enter)</button><button type="button" class="plan-btn" data-pw="envback">Back (Esc)</button></div>`;
    }
    const found = by === 'pick' && env ? (env.err ? `<p style="font-size:12px;color:#b45309;margin:4px 0">${escHtml(env.err)}</p>` : `<p style="font-size:12px;color:var(--text-muted);margin:4px 0">${env.list.length} building outline${env.list.length === 1 ? '' : 's'} found on the drawing${tool._set && tool._set.length ? ` · ${tool._set.length} in the set` : ''}.</p>`) : '';
    return `<p style="font-size:13px;margin:4px 0 8px"><b>Only the outside walls of the building.</b> The outline is the building’s outside face; the walls go inwards from it, ${Math.round(s.tExt * 1000)} mm thick (Building)${by === 'pick' ? ', or as thick as the drawing shows them' : ''}.</p>
      <div class="plan-field"><label>Take the outline by</label>
        <div style="display:flex;gap:6px" role="group" aria-label="Take the outline by">${seg('pick', 'Pick')}${seg('corners', 'Corners')}${seg('rect', 'Rectangle')}</div></div>
      <p style="font-size:12px;color:var(--text-muted);margin:4px 0 8px">${help}</p>
      ${found}
      ${by === 'pick' ? `<label class="plan-field" style="font-size:12px">Bridge gaps in a wall up to (m) <input type="number" min="0.5" max="10" step="0.1" data-pw="envgap" value="${escHtml(s.envGap)}" style="width:72px"></label>
      <label style="display:flex;gap:6px;font-size:13px;margin:4px 0"><input type="checkbox" data-pw="envopen"${s.envOpenings ? ' checked' : ''}> Doors and windows in the drawing’s gaps</label>` : ''}
      <label style="display:flex;gap:6px;font-size:13px;margin:4px 0"><input type="checkbox" data-pw="envroom"${s.envRoom ? ' checked' : ''}> <span>Make the inside one room <span style="color:var(--text-muted)">(off: walls only; rooms come as you draw the inside walls)</span></span></label>
      <p style="font-size:12px;color:var(--text-muted);margin:4px 0 10px">Once it is built, Draw goes on with <b>Walls</b> at the inside thickness: a wall from one envelope wall to another splits the inside into rooms.</p>`;
  },
  _roomOptsHtml(rect) {
    const s = this.settings(), f = this._f();
    return `<p style="font-size:13px;margin:4px 0 8px"><b>The corners you click are the inside of the room</b> (its clear floor). The walls are built outside them, ${Math.round(s.tExt * 1000)} mm thick (Building), so the room’s area is exactly what you click.</p>
      ${rect ? '<p style="font-size:12px;color:var(--text-muted);margin:0 0 8px">Click two opposite corners, or press, drag and let go. Esc cancels.</p>' : '<p style="font-size:12px;color:var(--text-muted);margin:0 0 8px">Click the corners; Enter or the first corner closes it. Backspace takes one back, Esc cancels.</p>'}
      ${f ? '<p style="font-size:12px;color:var(--text-muted);margin:4px 0">A side drawn along a wall that is already there (on its face, or closer than a wall’s thickness) uses that wall, so rooms drawn side by side share one wall.</p>' : '<p style="color:#b45309;font-size:13px">Calibrate the plan to build the walls; until then the room is drawn without them.</p>'}`;
  },
  _wallOptsHtml() {
    const s = this.settings();
    return `<div class="plan-field"><label>Thickness of the walls you draw</label>
        <div style="display:flex;gap:6px;flex-wrap:wrap">${this._chips(s.t, 'st')}
          <label style="display:flex;align-items:center;gap:4px"><input type="number" min="50" max="1000" step="5" data-pw="stmm" value="${Math.round(s.t * 1000)}" aria-label="Thickness in mm" style="width:72px"> mm</label></div></div>
      <div class="plan-field"><label>Clicks are the</label>
        <div style="display:flex;gap:6px;flex-wrap:wrap" role="group" aria-label="Clicks are the">${[['centre', 'Centreline'], ['outer', 'Outside face'], ['inner', 'Inside face']].map(([k, l]) => `<button type="button" class="plan-btn" data-pw="sdraw" data-v="${k}" aria-pressed="${s.draw === k}" style="${s.draw === k ? 'font-weight:600;outline:2px solid var(--accent,#2563eb)' : ''}">${l}</button>`).join('')}</div>
        ${s.draw === 'centre' ? '' : '<div style="font-size:12px;color:var(--text-muted);margin-top:4px">The wall goes on one side of the line you click (shown as you draw); press F to put it on the other side. When you close a loop, the wall goes inside an outside face and outside an inside face, whichever way you drew. Tracing a building outline on its outside face gives its outside walls.</div>'}</div>
      <div class="plan-field"><label>Wall type ${this._kindSel(s.kind, 'skind')}</label></div>
      <p style="font-size:12px;color:var(--text-muted);margin:4px 0 10px">Click from corner to corner; clicks snap to wall corners and onto walls (a T). Click the first corner again to close the loop: a room appears inside it. Enter finishes, Backspace takes back the last wall, Esc leaves the tool. A wall drawn along one already there becomes part of it.</p>`;
  },
  // The Openings panel: the type to place, then click on a wall.
  renderOpeningsPanel(el, type) {
    const f = this._f(), chip = (v, l) => `<button type="button" class="plan-btn" data-pw="op-tool" data-v="${v}" aria-pressed="${type === v}" style="${type === v ? 'font-weight:600;outline:2px solid var(--accent,#2563eb)' : ''}">${l}</button>`;
    el.innerHTML = `<div class="plan-props-title">Openings</div>
      ${f ? '' : '<p style="color:#b45309;font-size:13px">Calibrate the plan first.</p>'}
      <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px" role="group" aria-label="Type">${chip('door', 'Door')}${chip('window', 'Window')}${chip('opening', 'Opening')}</div>
      <p style="font-size:12px;color:var(--text-muted);margin:4px 0">Click on a wall to put a ${(this.OPENING[type] || this.OPENING.door).name.toLowerCase()} there (${Math.round((this.OPENING[type] || this.OPENING.door).w * 1000)} mm wide; 50 mm steps with the grid snap). Select its wall to set the width, hinge, the side it opens to and its material; drag it along the wall to move it. Esc stops.</p>`;
  },
  // Kept for callers that still ask for the Walls panel by name.
  renderOptions(el) { this.renderDrawPanel(el, { id: 'wall' }); },
  renderRoomOptions(el, rect) { this.renderDrawPanel(el, { id: rect ? 'roomrect' : 'room' }); },

  roomNote(rm) {
    if (rm.open) return `<div class="plan-field" style="font-size:12px;color:#b45309">The walls round this room don't close, so it keeps its last outline (dashed red). Draw the missing wall, or undo the change that opened it.</div>`;
    return `<div class="plan-field" style="font-size:12px;color:var(--text-muted)">The room is the space inside its walls. Drag a corner or an edge to move its walls (the room next door follows); Shift-click an edge adds a corner, Alt-click a corner removes it. Delete takes the walls only this room has; delete the wall between two rooms to join them.</div>`;
  },

  // Clicks / changes inside the properties panel (routed here by plan-ui.js for any [data-pw]).
  onPanel(e) {
    const t = e.target.closest('[data-pw]'); if (!t) return false;
    const k = t.dataset.pw, s = this.settings();
    const sel = [...PlanMarkup.selectedIds].map(id => this.byId(id)).filter(Boolean);
    const isClick = e.type === 'click', isChange = e.type === 'change';
    const mm = (v, lo, hi) => { const x = parseFloat(v); return Number.isFinite(x) ? Math.max(lo, Math.min(hi, x)) / 1000 : null; };
    if (k === 'sdraw' && isClick) { s.draw = t.dataset.v; const tool = PlanTools._tools.wall; if (tool) tool._flip = false; PlanMarkup.markDirty(); PlanMarkup.refreshProps(); PlanEngine.requestDraw({ fg: true }); return true; }
    if (k === 'st' && isClick) { s.t = +t.dataset.v / 1000; PlanMarkup.markDirty(); PlanMarkup.refreshProps(); return true; }
    if (k === 'stmm' && isChange) { const v = mm(t.value, 50, 1000); if (v) s.t = v; PlanMarkup.markDirty(); PlanMarkup.refreshProps(); return true; }
    if (k === 'skind' && isChange) { s.kind = t.value; if (s.kind === 'internal' && s.t > 0.2) s.t = 0.11; if (s.kind === 'external' && s.t < 0.2) s.t = 0.23; if (s.kind === 'partition' && s.t > 0.12) s.t = 0.1; PlanMarkup.markDirty(); PlanMarkup.refreshProps(); return true; }
    if (k.startsWith('b-')) return this._onCard(k, t, isClick, isChange) || true;
    if (k === 'dmode' && isClick) { s.drawMode = t.dataset.v; PlanMarkup.markDirty(); PlanTools.set(this.DRAW_TOOLS[s.drawMode] || 'roomrect'); PlanMarkup.refreshProps(); return true; }
    if (k === 'dshape' && isClick) { if (typeof RoomShape !== 'undefined') RoomShape.open(); return true; }   // an action: Draw keeps its mode
    if (k === 'envby' && isClick) { s.envBy = t.dataset.v; PlanMarkup.markDirty(); const tl = PlanTools._tools.envelope; if (tl && PlanTools.active === tl) tl.reset(); PlanMarkup.refreshProps(); PlanEngine.requestDraw({ fg: true }); return true; }
    if ((k === 'envbuild' || k === 'envback') && isClick) { const tl = PlanTools._tools.envelope; if (tl && tl._edit) { if (k === 'envbuild') tl._buildEdit(); else tl._leaveEdit(); } return true; }
    if (k === 'envroom' && isChange) { s.envRoom = t.checked; PlanMarkup.markDirty(); return true; }
    if (k === 'envopen' && isChange) { s.envOpenings = t.checked; PlanMarkup.markDirty(); return true; }
    if (k === 'envgap' && isChange) { const x = parseFloat(t.value); if (Number.isFinite(x)) s.envGap = Math.max(0.5, Math.min(10, x)); PlanMarkup.markDirty(); const tl = PlanTools._tools.envelope; if (tl && PlanTools.active === tl) tl.reset(); PlanMarkup.refreshProps(); PlanEngine.requestDraw({ fg: true }); return true; }
    if (k === 'stext' && isChange) { const v = mm(t.value, 50, 1000); if (v) s.tExt = v; PlanMarkup.markDirty(); PlanEngine.requestDraw({ fg: true }); return true; }
    if (k === 'sfin' && isChange) { const v = mm(t.value, 0, 100); s.fin = v || 0; PlanMarkup.markDirty(); return true; }
    if (k === 'op-tool' && isClick) { PlanTools.set('wallopening', { type: t.dataset.v }); return true; }
    if (k.startsWith('op-')) {
      const w = sel[0]; if (!w) return true;
      const op = (w.openings || []).find(o => o.id === t.dataset.op);
      if (k === 'op-add' && isClick) {
        if (!this.addOpening(w, t.dataset.v, this._lenM(w) / 2)) { UI.toast('The wall is too short for it.', 'warn', 3000); return true; }
      } else if (!op) return true;
      else if (k === 'op-type' && isChange) { op.type = t.value; }
      else if (k === 'op-mat' && isChange) { if (t.value) op.material = t.value; else delete op.material; }
      else if (k === 'op-w' && isChange) { const v = mm(t.value, 300, 6000); if (!v) return true; if (v > this._lenM(w) - 0.02) { UI.toast('Wider than the wall.', 'warn', 3000); PlanMarkup.refreshProps(); return true; } op.w = v; }
      else if (k === 'op-hinge' && isClick) op.hinge = op.hinge ? 0 : 1;
      else if (k === 'op-side' && isClick) op.side = (op.side || 1) > 0 ? -1 : 1;
      else if (k === 'op-del' && isClick) w.openings = w.openings.filter(o => o !== op);
      else return true;
      PlanMarkup.snapshot(); PlanMarkup.markDirty(); PlanMarkup.refreshProps(); PlanEngine.requestDraw({ fg: true });
      return true;
    }
    if (!sel.length) return true;
    let set = null;
    if (k === 't' && isClick) set = (w) => { w.t = +t.dataset.v / 1000; };
    else if (k === 'tmm' && isChange) { const v = mm(t.value, 50, 1000); if (v) set = (w) => { w.t = v; }; }
    else if (k === 'fin' && isChange) { const v = mm(t.value, 0, 100); set = (w) => { w.fin = v || 0; }; }
    else if (k === 'kind' && isChange) set = (w) => { w.kind = t.value; };
    else if (k === 'mat' && isChange && t.value !== '-') set = (w) => { if (t.value) w.material = t.value; else delete w.material; };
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
    if (d.off) {                                         // grabbed by a room corner: the room corner follows the pointer, the wall corner keeps its offset
      const q = PlanTools.snap(pt, { wantElements: false, ignoreIds: new Set([d.viaRoom && d.viaRoom.id]) });
      d.node.x = q.x + d.off.x; d.node.y = q.y + d.off.y; d.moved = true;
      this.rebuild({ quiet: true, live: true }); PlanEngine.requestDraw({ fg: true });
      return;
    }
    const other = this.nodes().find(n => n !== d.node && Math.hypot(n.x - pt.x, n.y - pt.y) <= 8 / z);
    const q = other ? { x: other.x, y: other.y } : PlanTools.snap(pt, { wantElements: false });
    d.node.x = q.x; d.node.y = q.y; d.moved = true;
    this.rebuild({ quiet: true, live: true }); PlanEngine.requestDraw({ fg: true });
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
    this.rebuild({ quiet: true, live: true }); PlanEngine.requestDraw({ fg: true });
  },
  // A press on a door / window: its wall is picked and the opening drags along the wall.
  pressOpening(pt, zoom) {
    const h = this.openingAt(pt, zoom); if (!h) return null;
    this._selOp = h.op.id;
    if (!PlanMarkup.selectedIds.has(h.wall.id) || PlanMarkup.selectedIds.size > 1) PlanMarkup.selectOnly(h.wall.id); else PlanMarkup.refreshProps();
    return { kind: 'opmove', wall: h.wall, op: h.op, start: { x: pt.x, y: pt.y }, moved: false };
  },
  dragOpening(d, pt) {
    const g = this._geo(d.wall), f = this._f(); if (!g || !f) return;
    if (!d.moved && Math.hypot(pt.x - d.start.x, pt.y - d.start.y) < 3 / PlanEngine.view.zoom) return;
    let s = (pt.x - g.a.x) * g.ux + (pt.y - g.a.y) * g.uy;
    if (AppState.planMarkup.settings.snapGrid) { const st = 0.05 / f; s = Math.round(s / st) * st; }
    d.op.at = s * f; d.op.at = this._span(d.wall, d.op, f, g).c * f; d.moved = true;
    PlanEngine.requestDraw({ fg: true });
  },

  // ── a selected room on walls: its corners and edges are its walls' (rework part 3) ──
  // The wall corner under a room corner: the nearest corner of its face's walls, within the walls' reach.
  roomCornerNode(rm, i) {
    const f = this._f(), p = rm.points[i]; if (!f || !p) return null;
    const ws = this._faceWallsOf(rm).map(id => this.byId(id)).filter(Boolean); if (!ws.length) return null;
    const reach = Math.max(...ws.map(w => w.t / 2 + (w.fin || 0))) / f * 1.6 + 1e-6, ids = new Set();
    for (const w of ws) { ids.add(w.a); ids.add(w.b); }
    let best = null, bd = reach;
    for (const id of ids) { const n = this.node(id); const d = n ? Math.hypot(n.x - p.x, n.y - p.y) : Infinity; if (d < bd) { bd = d; best = n; } }
    return best;
  },
  // The wall a room edge runs along (its face is the edge).
  roomEdgeWall(rm, i) {
    const f = this._f(), n = rm.points.length, a = rm.points[i], b = rm.points[(i + 1) % n]; if (!f || !a || !b) return null;
    const L = Math.hypot(b.x - a.x, b.y - a.y); if (L < 1e-9) return null;
    const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    let best = null, bd = Infinity;
    for (const id of this._faceWallsOf(rm)) {
      const w = this.byId(id), g = w && this._geo(w); if (!g) continue;
      if (Math.abs(((b.x - a.x) * g.uy - (b.y - a.y) * g.ux) / L) > this.PARALLEL_SIN) continue;
      const h = this._distSeg(m, g.a, g.b), off = Math.abs(h.d - (w.t / 2 + (w.fin || 0)) / f);
      if (h.t <= 0 || h.t >= 1 || off > 0.02 / f + 1e-6 || off >= bd) continue;
      bd = off; best = w;
    }
    return best;
  },
  _selRoomsOnWalls() { return (AppState.planMarkup.rooms || []).filter(r => r.wall && !r.open && PlanMarkup.selectedIds.has(r.id) && (r.points || []).length >= 3); },
  _roomEdgeHit(rm, pt, zoom) {
    const n = rm.points.length;
    for (let i = 0; i < n; i++) if (PlanEngine._distToSeg(pt, rm.points[i], rm.points[(i + 1) % n]) <= 6 / zoom) return i;
    return -1;
  },
  // A press on a selected room's corner (drag the wall corner) or edge (slide that wall).
  pressRoom(pt, zoom) {
    for (const rm of this._selRoomsOnWalls()) {
      const vi = PlanEngine.findVertexAt(rm.points, pt, 8);
      if (vi >= 0) { const nd = this.roomCornerNode(rm, vi); if (nd) return { kind: 'wallnode', node: nd, viaRoom: rm, off: { x: nd.x - rm.points[vi].x, y: nd.y - rm.points[vi].y }, moved: false }; }
      const ei = this._roomEdgeHit(rm, pt, zoom);
      if (ei >= 0) { const w = this.roomEdgeWall(rm, ei); if (w) return this.startMove(w, pt); }
    }
    return null;
  },
  // Shift-click a selected room's edge: a corner in its wall there.
  roomShiftClick(pt, zoom) {
    for (const rm of this._selRoomsOnWalls()) {
      const ei = this._roomEdgeHit(rm, pt, zoom); if (ei < 0) continue;
      const w = this.roomEdgeWall(rm, ei); if (!w) continue;
      const g = this._geo(w), h = this._distSeg(pt, g.a, g.b);
      this.splitWall(w, { x: h.x, y: h.y });
      this.changed();
      return true;
    }
    return false;
  },
  // Alt-click / double-click a selected room's corner: remove that wall corner.
  roomAltClick(pt, zoom) {
    for (const rm of this._selRoomsOnWalls()) {
      const vi = PlanEngine.findVertexAt(rm.points, pt, 8); if (vi < 0) continue;
      const nd = this.roomCornerNode(rm, vi); if (!nd) continue;
      if (!this.removeNode(nd)) { UI.toast('A corner where three or more walls meet stays. Delete a wall instead.', 'info', 4000); return true; }
      this.changed();
      return true;
    }
    return false;
  },
  // The walls that bound only these rooms (none shared with a room that stays): deleting the rooms takes them.
  wallsOnlyOf(roomIds) {
    const gone = new Set(roomIds), out = [];
    this._mapFresh();
    for (const [wid, rids] of this._faceRooms) if (rids.length && rids.every(id => gone.has(id))) out.push(wid);
    return out;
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
  _flip: false,     // a face chain: the wall on the other side of the clicked line (F)
  _faceIds: [],     // a face chain's walls (remade on every click: the mitres move)
  onActivate() { this._pts = null; this._chain = []; this._faceIds = []; this._hover = null; if (typeof PlanMarkup !== 'undefined') PlanMarkup.refreshProps(); },
  _mode() { return PlanWalls.settings().draw; },
  // The signed offset of the centreline from a face chain's clicks (px): open → to the right (+) unless flipped; closed → inwards.
  _faceD(closed) {
    const s = PlanWalls.settings(), f = PlanEngine.factor(), h = s.t / 2 / f, inward = this._mode() === 'outer' ? 1 : -1;
    return closed ? inward * h : (this._mode() === 'outer' ? 1 : -1) * (this._flip ? -1 : 1) * h;
  },
  // Remake a face chain's walls from its clicks.
  _remakeFace(closed) {
    if (this._faceIds.length) PlanWalls.deleteWalls(this._faceIds);
    this._faceIds = [];
    const pts = closed ? this._pts.slice(0, -1) : this._pts;
    const c = PlanWalls.offsetChain(pts, this._faceD(closed), closed);
    if (!c) { UI.toast('Too small for walls this thick on that side.', 'warn', 4000); return []; }
    const s = PlanWalls.settings(), tol = 1 / PlanEngine.view.zoom, ring = closed ? c.concat([c[0]]) : c;
    for (let i = 0; i + 1 < ring.length; i++) this._faceIds.push(...PlanWalls.addSegment(ring[i], ring[i + 1], { t: s.t, fin: s.fin, kind: s.kind }, tol));
    return this._faceIds;
  },
  keyFirst(e) {
    if ((e.key === 'f' || e.key === 'F') && !e.ctrlKey && !e.metaKey && this._mode() !== 'centre') {
      this._flip = !this._flip;
      if (this._pts && this._pts.length > 1) { this._remakeFace(false); PlanWalls.rebuild({ quiet: true }); PlanMarkup.markDirty(); }
      PlanMarkup.refreshProps(); PlanEngine.requestDraw({ fg: true });
      return true;
    }
    return false;
  },
  onDeactivate() { if (this._chain.some(c => c.length) || this._faceIds.length) PlanMarkup.snapshot(); this._pts = null; this._chain = []; this._faceIds = []; setTimeout(() => PlanMarkup.refreshProps(), 0); },
  cancel() { this._pts = null; this._chain = []; this._faceIds = []; this._hover = null; },
  _snap(pt) {
    const z = PlanEngine.view.zoom;
    if (this._mode() !== 'centre' && this._pts && this._pts.length >= 3 && Math.hypot(pt.x - this._pts[0].x, pt.y - this._pts[0].y) <= 10 / z)
      return { x: this._pts[0].x, y: this._pts[0].y, snapped: 'vtx' };            // back on the first click: closes the loop
    const own = new Set(); for (const id of this._faceIds) { const w = PlanWalls.byId(id); if (w) { own.add(w.a); own.add(w.b); } }
    const n = PlanWalls.nodes().filter(m => !own.has(m.id)).reduce((b, m) => { const d = Math.hypot(m.x - pt.x, m.y - pt.y); return d <= 10 / z && (!b || d < b.d) ? { m, d } : b; }, null);
    if (n) return { x: n.m.x, y: n.m.y, snapped: 'vtx', node: n.m };
    const s = PlanTools.snap(pt, { wantElements: false });
    if (s.snapped && s.snapped !== 'grid') return s;
    const h = PlanWalls.wallAt(pt, 8 / z);
    if (h && !this._faceIds.includes(h.wall.id)) return { x: h.x, y: h.y, snapped: 'route', onWall: h.wall };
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
    if (this._mode() !== 'centre') {                // along a face: the centreline is the chain moved sideways, remade on every click
      const closed = this._pts.length >= 3 && Math.hypot(p.x - this._pts[0].x, p.y - this._pts[0].y) < 1e-6;
      this._pts.push(p);
      const made = this._remakeFace(closed);
      const r = PlanWalls.rebuild({ newWalls: new Set(made) });
      PlanMarkup.markDirty();
      if (r.made && r.made.length) UI.toast(`${r.made.map(x => x.name).join(', ')} made inside the walls.`, 'success', 3000);
      if (closed) this._finish();
      PlanEngine.requestDraw({ fg: true });
      return;
    }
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
    if (e.key === 'Backspace' && this._pts && this._mode() !== 'centre') {
      this._pts.pop();
      if (this._pts.length > 1) this._remakeFace(false); else { if (this._faceIds.length) PlanWalls.deleteWalls(this._faceIds); this._faceIds = []; }
      if (!this._pts.length) this._pts = null;
      PlanWalls.rebuild({ quiet: true }); PlanMarkup.markDirty(); PlanEngine.requestDraw({ fg: true });
      return true;
    }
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
    if (this._chain.some(c => c.length) || this._faceIds.length) { PlanMarkup.snapshot(); PlanMarkup.markDirty(); PlanMarkup.refreshProps(); }
    this._pts = null; this._chain = []; this._faceIds = [];
    PlanEngine.requestDraw({ fg: true });
  },
  drawOverlay(ctx, zoom) {
    const f = PlanEngine.factor(), h = this._hover;
    if (this._pts && h && f) {
      const a = this._pts[this._pts.length - 1], t = PlanWalls.settings().t / 2 / f;
      const len = Math.hypot(h.x - a.x, h.y - a.y);
      if (len > 1e-9) {
        const px = -(h.y - a.y) / len * t, py = (h.x - a.x) / len * t;
        // along a face the band lies wholly on one side of the clicked line (the side the next wall goes)
        const side = this._mode() === 'centre' ? 0 : Math.sign(this._faceD(false));
        const o1 = side ? (side > 0 ? 2 : 0) : 1, o2 = side ? (side > 0 ? 0 : -2) : -1;
        ctx.save();
        ctx.fillStyle = 'rgba(71,85,105,0.45)'; ctx.strokeStyle = '#334155'; ctx.lineWidth = 1 / zoom;
        ctx.beginPath(); ctx.moveTo(a.x + px * o1, a.y + py * o1); ctx.lineTo(h.x + px * o1, h.y + py * o1); ctx.lineTo(h.x + px * o2, h.y + py * o2); ctx.lineTo(a.x + px * o2, a.y + py * o2); ctx.closePath(); ctx.fill(); ctx.stroke();
        if (side) { ctx.strokeStyle = '#2563eb'; ctx.lineWidth = 2 / zoom; ctx.setLineDash([6 / zoom, 4 / zoom]); ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(h.x, h.y); ctx.stroke(); ctx.setLineDash([]); }
        const fs = 12 / zoom; ctx.font = `${fs}px system-ui, sans-serif`; ctx.fillStyle = '#0f172a'; ctx.textAlign = 'center';
        ctx.fillText(`${(len * f).toFixed(2)} m`, (a.x + h.x) / 2, (a.y + h.y) / 2 - t - 6 / zoom);
        ctx.restore();
      }
    }
    if (h) PlanTools._drawSnapRing(ctx, h.x, h.y, h.snapped, zoom);
  },
});

// ─────────────────────────── the Rectangle room tool ───────────────────────────
// Click two opposite corners (or press, drag and let go). The rectangle is the room's inside; its walls are built
// outside it, so the room's area is the rectangle's.
if (typeof PlanTools !== 'undefined') PlanTools.register({
  id: 'roomrect', cursor: 'crosshair', _a: null, _hover: null, _downAt: null,
  onActivate() { this._a = null; this._hover = null; this._downAt = null; if (typeof PlanMarkup !== 'undefined') PlanMarkup.refreshProps(); },
  cancel() { this._a = null; this._hover = null; this._downAt = null; },
  _snap(pt) { return PlanTools.snap(pt, { wantElements: false }); },
  onMove(pt) { this._hover = this._snap(pt); PlanEngine.requestDraw({ fg: true }); },
  onDown(pt) {
    const q = this._snap(pt), p = { x: q.x, y: q.y };
    if (!this._a) { this._a = p; this._downAt = p; PlanEngine.requestDraw({ fg: true }); return; }
    this._commit(p);
  },
  onUp(pt) {
    // a press-drag-release: the release is the other corner
    if (!this._a || !this._downAt) return;
    const q = this._snap(pt), z = PlanEngine.view.zoom;
    if (Math.hypot(q.x - this._downAt.x, q.y - this._downAt.y) > 8 / z) this._commit({ x: q.x, y: q.y });
    this._downAt = null;
  },
  _rect(a, b) { return [{ x: a.x, y: a.y }, { x: b.x, y: a.y }, { x: b.x, y: b.y }, { x: a.x, y: b.y }]; },
  _commit(b) {
    const a = this._a; this._a = null; this._downAt = null;
    const f = PlanEngine.factor(), z = PlanEngine.view.zoom;
    if (Math.abs(b.x - a.x) < 4 / z || Math.abs(b.y - a.y) < 4 / z) { UI.toast('Click two opposite corners of the room.', 'info', 3000); PlanEngine.requestDraw({ fg: true }); return; }
    const pts = this._rect(a, b);
    // right round one or more buildings: it is the ground outside them, not a room over them
    if (typeof PlanSpace !== 'undefined' && PlanSpace.buildingsInside(pts).length) { PlanSpace.addOutdoor(pts, true); return; }
    let rm = null;
    if (PlanWalls.wallsOn() && f) {
      rm = PlanWalls.roomFromOutline(pts);
      if (!rm) { UI.toast('That room is too small for its walls.', 'warn', 4000); return; }
    } else {
      rm = { id: AppState.planGenId('pmrm'), name: PlanMarkup.nextCounter('_room', 'Room '), points: pts, color: null };
      AppState.planMarkup.rooms.push(rm);
    }
    PlanMarkup.selectOnly(rm.id);
    PlanMarkup.snapshot(); PlanMarkup.markDirty(); PlanMarkup.refreshProps();
    if (f) {
      const A = PlanEngine._polyArea(rm.points) * f * f, W = Math.abs(b.x - a.x) * f, D = Math.abs(b.y - a.y) * f;
      UI.toast(`${rm.name}: ${A.toFixed(2)} m² inside the walls${Math.abs(A - W * D) > 0.005 ? ` (a side was laid onto the wall already there; you drew ${W.toFixed(2)} × ${D.toFixed(2)} m)` : ''}.`, 'success', 4000);
    }
    PlanEngine.requestDraw({ fg: true });
  },
  onKey(e) {
    if (e.key === 'Escape') { if (this._a) { this.cancel(); PlanEngine.requestDraw({ fg: true }); return true; } PlanTools.set('select'); return true; }
    return false;
  },
  drawOverlay(ctx, zoom) {
    const h = this._hover, a = this._a, f = PlanEngine.factor();
    if (a && h && (h.x !== a.x || h.y !== a.y)) {
      const pts = this._rect(a, h), s = PlanWalls.settings();
      ctx.save();
      if (f && PlanWalls.wallsOn()) {                       // the walls, outside the room
        const off = PlanWalls.offsetPoly(pts, pts.map(() => -(s.tExt + 2 * (s.fin || 0)) / f));
        if (off) {
          ctx.beginPath(); off.pts.forEach((q, i) => i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)); ctx.closePath();
          pts.slice().reverse().forEach((q, i) => i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)); ctx.closePath();
          ctx.fillStyle = 'rgba(71,85,105,0.45)'; ctx.fill('evenodd');
        }
      }
      ctx.beginPath(); pts.forEach((q, i) => i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)); ctx.closePath();
      ctx.fillStyle = 'rgba(56,189,248,0.18)'; ctx.fill();
      ctx.lineWidth = 2 / zoom; ctx.strokeStyle = '#0ea5e9'; ctx.stroke();
      if (f) {
        const fs = 12 / zoom; ctx.font = `${fs}px system-ui, sans-serif`; ctx.fillStyle = '#0f172a'; ctx.textAlign = 'center';
        const W = Math.abs(h.x - a.x) * f, D = Math.abs(h.y - a.y) * f;
        ctx.fillText(`${W.toFixed(2)} × ${D.toFixed(2)} m · ${(W * D).toFixed(1)} m² inside`, (a.x + h.x) / 2, (a.y + h.y) / 2);
      }
      ctx.restore();
    }
    if (h) PlanTools._drawSnapRing(ctx, h.x, h.y, h.snapped, zoom);
  },
});

// ─────────────────────────── the Envelope tool (Draw › Envelope) ───────────────────────────
// Only the outside walls of a building, from its outside face: picked off the DXF (the outer outline of the walls Detect
// finds, gaps bridged), clicked corner by corner, or a rectangle. The walls go inwards; the inside stays without a room
// unless Make the inside one room is ticked. Then Draw goes on with Walls at the inside thickness.
if (typeof PlanTools !== 'undefined') PlanTools.register({
  id: 'envelope', cursor: 'crosshair',
  _env: null,        // Pick: { list: [{ outer, t, gaps }] (world px), err } — found once per activation / setting change
  _hoverEnv: null,   // Pick: the outline under the pointer
  _set: [],          // Pick: outlines Shift-clicked into the set
  _pts: null,        // Corners: the corners clicked
  _a: null, _downAt: null,   // Rectangle: the first corner, and where a press began
  _hover: null,
  _edit: null,       // Pick: the outlines being checked before they are built ([PlanWalls.envEditOf]); null = picking
  _hist: [],         // Pick › edit: the outlines before each edit (Backspace)
  _drag: null,       // Pick › edit: { j, kind: 'node' | 'edge', i | k, base, from, moved }
  _hh: null,         // Pick › edit: the handle under the pointer
  _by() { return PlanWalls.settings().envBy; },
  reset() { this._env = null; this._hoverEnv = null; this._set = []; this._pts = null; this._a = null; this._downAt = null; this._hover = null; this._edit = null; this._hist = []; this._drag = null; this._hh = null; },
  onActivate() { this.reset(); if (this._by() === 'pick') this._find(); if (typeof PlanMarkup !== 'undefined') PlanMarkup.refreshProps(); },
  onDeactivate() { this.reset(); },
  cancel() { this._pts = null; this._a = null; this._downAt = null; this._set = []; },

  // Pick: every building outline on the visible DXFs (Detect's wall lines → walls → the outer outline of their bands).
  _find() {
    const f = PlanEngine.factor(), s = PlanWalls.settings(), D = typeof PlanWallDetect !== 'undefined' ? PlanWallDetect : null;
    this._env = { list: [], err: null };
    if (!f) { this._env.err = 'Calibrate the plan first: walls are built at their real thickness.'; return; }
    if (!D) { this._env.err = 'Wall detection is not loaded.'; return; }
    const { lines, dxfs } = D._lines(f);
    if (!dxfs) { this._env.err = 'Pick reads the walls on a DXF drawing, and this floor has none. Use Corners or Rectangle on a plan image.'; return; }
    if (!lines.length) { this._env.err = `No lines on the wall layers (${D._rd().layers}). Set them in the Building card.`; return; }
    const res = D.review(D.fromLines(lines, { tExt: s.tExt, tInt: s.tInt, door: s.doorMax }), s.minWallLen);
    const walls = res.walls.filter(w => !w.drop);
    const px = (p) => ({ x: p.x / f, y: p.y / f });
    // the doors Detect found (merged gaps ≤ the door gap): across the wall they sit in
    const doors = D.keptDoors(res).map(d => {
      const w = D.wallAt(walls, d, 0.05); if (!w) return null;
      const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1, ux = (w.b.x - w.a.x) / L * d.w / 2, uy = (w.b.y - w.a.y) / L * d.w / 2;
      return { a: { x: d.x - ux, y: d.y - uy }, b: { x: d.x + ux, y: d.y + uy } };
    }).filter(Boolean);
    this._env.list = D.envelopesOf(walls, s.envGap).map(e => ({
      outer: e.outer.map(px), t: e.t,
      gaps: e.gaps.map(g => ({ a: px(g.a), b: px(g.b), type: g.w <= s.doorMax ? 'door' : 'window' }))
        .concat(doors.filter(g => { const m = { x: (g.a.x + g.b.x) / 2, y: (g.a.y + g.b.y) / 2 }; return e.outer.some((p, k) => D._dist(m, p, e.outer[(k + 1) % e.outer.length]) < 0.45); })
          .map(g => ({ a: px(g.a), b: px(g.b), type: 'door' }))),
    }));
    if (!this._env.list.length) this._env.err = 'No closed building outline found on the wall layers. Use Corners or Rectangle, or widen Bridge gaps.';
  },
  _envAt(pt) {
    if (!this._env) this._find();
    let best = null, ba = Infinity;
    this._env.list.forEach((e, i) => { if (!PlanWalls._pip(pt, e.outer)) return; const a = Math.abs(PlanWalls._sa(e.outer)); if (a < ba) { ba = a; best = i; } });
    return best;
  },

  // ── Pick › edit: the found outline is shown with its corners before anything is built ──
  _startEdit(ids) {
    this._edit = ids.map(j => PlanWalls.envEditOf(this._env.list[j]));
    this._set = []; this._hist = []; this._drag = null; this._hoverEnv = null;
    PlanMarkup.refreshProps(); PlanEngine.requestDraw({ fg: true });
  },
  _leaveEdit() { this._edit = null; this._hist = []; this._drag = null; this._hh = null; PlanMarkup.refreshProps(); PlanEngine.requestDraw({ fg: true }); },
  _buildEdit() { const list = this._edit.map(e => ({ outer: e.outer, t: e.t, gaps: PlanWalls.envGapsOut(e) })); this._build(list); },
  _save() { this._hist.push(JSON.stringify(this._edit)); if (this._hist.length > 100) this._hist.shift(); },
  _undoEdit() { if (!this._hist.length) return false; this._edit = JSON.parse(this._hist.pop()); PlanEngine.requestDraw({ fg: true }); return true; },
  // The corner (within 8 px) or side (within 6 px) of an outline being edited under pt.
  _handleAt(pt) {
    if (!this._edit) return null;
    const z = PlanEngine.view.zoom;
    for (let j = 0; j < this._edit.length; j++) {
      const P = this._edit[j].outer;
      for (let i = 0; i < P.length; i++) if (Math.hypot(pt.x - P[i].x, pt.y - P[i].y) <= 8 / z) return { j, kind: 'node', i };
    }
    let best = null;
    for (let j = 0; j < this._edit.length; j++) {
      const P = this._edit[j].outer;
      for (let k = 0; k < P.length; k++) {
        const h = PlanWalls._distSeg(pt, P[k], P[(k + 1) % P.length]);
        if (h.d <= 6 / z && (!best || h.d < best.d)) best = { j, kind: 'edge', k, d: h.d, at: { x: h.x, y: h.y } };
      }
    }
    return best;
  },
  _editDown(pt, e) {
    const h = this._handleAt(pt);
    if (!h) { UI.toast('Drag a corner or a side of the outline. Enter builds it, Esc goes back to picking.', 'info', 3500); return; }
    const ed = this._edit[h.j];
    if (h.kind === 'node' && e && e.altKey) {
      this._save();
      if (!PlanWalls.envRemove(ed, h.i)) { this._hist.pop(); UI.toast('An outline keeps at least 3 corners.', 'info', 3000); }
      this._hh = null; PlanEngine.requestDraw({ fg: true }); return;
    }
    if (h.kind === 'edge' && e && e.altKey) return;
    this._save();
    if (h.kind === 'edge' && e && e.shiftKey) {
      const i = PlanWalls.envInsert(ed, h.k, h.at);
      this._drag = { j: h.j, kind: 'node', i, moved: true };
    } else if (h.kind === 'node') this._drag = { j: h.j, kind: 'node', i: h.i, moved: false };
    else this._drag = { j: h.j, kind: 'edge', k: h.k, base: ed.outer.map(p => ({ x: p.x, y: p.y })), from: pt, moved: false };
    PlanEngine.requestDraw({ fg: true });
  },
  _editMove(pt) {
    const d = this._drag, ed = this._edit[d.j];
    if (d.kind === 'node') { const q = PlanTools.snap(pt, { wantElements: false }); ed.outer[d.i] = { x: q.x, y: q.y }; this._hover = q; }
    else {
      const n = ed.outer.length, A = d.base[d.k], B = d.base[(d.k + 1) % n], L = Math.hypot(B.x - A.x, B.y - A.y) || 1;
      let off = ((pt.x - d.from.x) * -(B.y - A.y) + (pt.y - d.from.y) * (B.x - A.x)) / L;
      const f = PlanEngine.factor();
      if (f && AppState.planMarkup.settings.snapGrid) { const st = 0.05 / f; off = Math.round(off / st) * st; }
      PlanWalls.envSlide(ed, d.k, d.base, off);
    }
    d.moved = true;
    PlanEngine.requestDraw({ fg: true });
  },
  // Double-click on an outline being edited: on a corner takes it out, on a side puts a corner there.
  dblAt(pt) {
    if (!this._edit) return false;
    const h = this._handleAt(pt); if (!h) return false;
    this._save();
    if (h.kind === 'node') { if (!PlanWalls.envRemove(this._edit[h.j], h.i)) { this._hist.pop(); UI.toast('An outline keeps at least 3 corners.', 'info', 3000); } }
    else PlanWalls.envInsert(this._edit[h.j], h.k, h.at);
    this._hh = null; PlanEngine.requestDraw({ fg: true });
    return true;
  },

  _build(list) {
    const s = PlanWalls.settings(); let n = 0, w = 0, op = 0, bad = 0;
    for (const e of list) {
      const r = PlanWalls.envelopeFromOutline(e.outer, { t: e.t, room: s.envRoom, gaps: s.envOpenings ? e.gaps : null });
      if (!r) { bad++; continue; }
      n++; w += r.walls.length; op += r.openings;
    }
    this.reset();
    if (!n) { UI.toast('The outside walls do not fit inside that outline (it is narrower than the wall somewhere). Use Corners or Rectangle for this one.', 'warn', 6000); PlanEngine.requestDraw({ fg: true }); return; }
    PlanMarkup.snapshot(); PlanMarkup.markDirty();
    UI.toast(`Envelope${n > 1 ? `s of ${n} buildings` : ''} built: ${w} outside wall${w === 1 ? '' : 's'}${op ? `, ${op} door${op === 1 ? '' : 's'} / window${op === 1 ? '' : 's'}` : ''}${bad ? ` (${bad} left out: the walls did not fit inside)` : ''}. Now draw the inside walls.`, 'success', 5000);
    PlanWalls.afterEnvelope();
    PlanEngine.requestDraw({ fg: true });
  },
  _snap(pt) {
    const z = PlanEngine.view.zoom;
    if (this._pts && this._pts.length >= 3 && Math.hypot(pt.x - this._pts[0].x, pt.y - this._pts[0].y) <= 10 / z) return { x: this._pts[0].x, y: this._pts[0].y, snapped: 'vtx' };
    return PlanTools.snap(pt, { wantElements: false });
  },
  _rect(a, b) { return [{ x: a.x, y: a.y }, { x: b.x, y: a.y }, { x: b.x, y: b.y }, { x: a.x, y: b.y }]; },
  onMove(pt) {
    if (this._drag) { this._editMove(pt); return; }
    if (this._edit) { this._hh = this._handleAt(pt); this._hover = null; PlanEngine.requestDraw({ fg: true }); return; }
    if (this._by() === 'pick') this._hoverEnv = this._envAt(pt); else this._hover = this._snap(pt);
    PlanEngine.requestDraw({ fg: true });
  },
  onDown(pt, e) {
    if (!PlanEngine.factor()) { UI.toast('Calibrate the plan first: walls are built at their real thickness.', 'warn', 5000); return; }
    const by = this._by();
    if (by === 'pick') {
      if (this._edit) { this._editDown(pt, e); return; }
      const i = this._envAt(pt);
      if (i == null) { if (!(e && (e.shiftKey || e.altKey))) UI.toast(this._env.err || 'No building outline here: point inside a building on the drawing.', 'info', 4000); return; }
      if (e && e.altKey) { this._set = this._set.filter(j => j !== i); }
      else if (e && e.shiftKey) { this._set = this._set.includes(i) ? this._set.filter(j => j !== i) : this._set.concat([i]); }
      else { this._startEdit(this._set.includes(i) ? this._set : this._set.concat([i])); return; }
      PlanMarkup.refreshProps(); PlanEngine.requestDraw({ fg: true });
      return;
    }
    const q = this._snap(pt), p = { x: q.x, y: q.y };
    if (by === 'rect') {
      if (!this._a) { this._a = p; this._downAt = p; PlanEngine.requestDraw({ fg: true }); return; }
      this._commitRect(p); return;
    }
    if (!this._pts) { this._pts = [p]; PlanEngine.requestDraw({ fg: true }); return; }
    if (this._pts.length >= 3 && Math.hypot(p.x - this._pts[0].x, p.y - this._pts[0].y) < 1e-6) { this._closeCorners(); return; }
    const last = this._pts[this._pts.length - 1];
    if (Math.hypot(p.x - last.x, p.y - last.y) < 2 / PlanEngine.view.zoom) { if (this._pts.length >= 3) this._closeCorners(); return; }
    this._pts.push(p); PlanEngine.requestDraw({ fg: true });
  },
  onUp(pt) {
    if (this._drag) { if (!this._drag.moved) this._hist.pop(); this._drag = null; this._hover = null; PlanEngine.requestDraw({ fg: true }); return; }
    if (this._by() !== 'rect' || !this._a || !this._downAt) return;
    const q = this._snap(pt);
    if (Math.hypot(q.x - this._downAt.x, q.y - this._downAt.y) > 8 / PlanEngine.view.zoom) this._commitRect({ x: q.x, y: q.y });
    this._downAt = null;
  },
  _commitRect(b) {
    const a = this._a, z = PlanEngine.view.zoom; this._a = null; this._downAt = null;
    if (Math.abs(b.x - a.x) < 4 / z || Math.abs(b.y - a.y) < 4 / z) { UI.toast('Click two opposite outside corners of the building.', 'info', 3000); PlanEngine.requestDraw({ fg: true }); return; }
    this._build([{ outer: this._rect(a, b), t: null, gaps: [] }]);
  },
  _closeCorners() { const pts = this._pts; this._pts = null; this._build([{ outer: pts, t: null, gaps: [] }]); },
  // Backspace with a Pick set drops its last outline (before the editor's own Backspace can delete the selection).
  keyFirst(e) {
    if (e.key === 'Backspace' && this._edit) { this._undoEdit(); return true; }
    if (e.key === 'Backspace' && this._by() === 'pick' && this._set.length) { this._set.pop(); PlanMarkup.refreshProps(); PlanEngine.requestDraw({ fg: true }); return true; }
    return false;
  },
  onKey(e) {
    const by = this._by();
    if (e.key === 'Enter') {
      if (this._edit) { this._buildEdit(); return true; }
      if (by === 'pick' && this._set.length) { this._startEdit(this._set); return true; }
      if (by === 'corners' && this._pts && this._pts.length >= 3) { this._closeCorners(); return true; }
      return false;
    }
    if (e.key === 'Backspace') {
      if (this._edit) { this._undoEdit(); return true; }
      if (by === 'pick' && this._set.length) { this._set.pop(); PlanMarkup.refreshProps(); PlanEngine.requestDraw({ fg: true }); return true; }
      if (by === 'corners' && this._pts) { this._pts.pop(); if (!this._pts.length) this._pts = null; PlanEngine.requestDraw({ fg: true }); return true; }
      return false;
    }
    if (e.key === 'Escape') {
      if (this._edit) { this._leaveEdit(); return true; }
      if (this._pts || this._a || this._set.length) { this.cancel(); PlanMarkup.refreshProps(); PlanEngine.requestDraw({ fg: true }); return true; }
      PlanTools.set('select'); return true;
    }
    return false;
  },
  // The walls an outline would get: its band, inwards from the outside face.
  _drawBand(ctx, outer, t) {
    const f = PlanEngine.factor(), s = PlanWalls.settings(); if (!f) return;
    const off = PlanWalls.offsetPoly(outer, outer.map((_, k) => ((t && t[k] > 0.04 ? t[k] : s.tExt) + 2 * (s.fin || 0)) / f));
    if (!off) return;
    ctx.beginPath(); outer.forEach((q, i) => i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)); ctx.closePath();
    off.pts.slice().reverse().forEach((q, i) => i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)); ctx.closePath();
    ctx.fillStyle = 'rgba(71,85,105,0.5)'; ctx.fill('evenodd');
  },
  _path(ctx, pts, closed) { ctx.beginPath(); pts.forEach((q, i) => i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)); if (closed) ctx.closePath(); },
  drawOverlay(ctx, zoom) {
    const by = this._by();
    ctx.save();
    if (this._edit) {
      const hh = this._hh, dr = this._drag, r = 5 / zoom;
      this._edit.forEach((ed, j) => {
        this._drawBand(ctx, ed.outer, ed.t);
        this._path(ctx, ed.outer, true); ctx.fillStyle = 'rgba(37,99,235,0.06)'; ctx.fill();
        ctx.strokeStyle = '#2563eb'; ctx.lineWidth = 2.5 / zoom; ctx.stroke();
        if (hh && hh.j === j && hh.kind === 'edge' && !dr) {
          const P = ed.outer, a = P[hh.k], b = P[(hh.k + 1) % P.length];
          ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.strokeStyle = '#f59e0b'; ctx.lineWidth = 5 / zoom; ctx.stroke();
        }
        for (const g of PlanWalls.envGapsOut(ed)) {   // the doors / windows it will get
          ctx.beginPath(); ctx.moveTo(g.a.x, g.a.y); ctx.lineTo(g.b.x, g.b.y);
          ctx.strokeStyle = g.type === 'window' ? '#0891b2' : '#d97706'; ctx.lineWidth = 6 / zoom; ctx.stroke();
        }
        ed.outer.forEach((p, i) => {
          const on = (hh && hh.j === j && hh.kind === 'node' && hh.i === i) || (dr && dr.j === j && dr.kind === 'node' && dr.i === i), q = on ? r * 1.4 : r;
          ctx.fillStyle = on ? '#2563eb' : '#fff'; ctx.strokeStyle = '#2563eb'; ctx.lineWidth = 1.5 / zoom;
          ctx.fillRect(p.x - q, p.y - q, 2 * q, 2 * q); ctx.strokeRect(p.x - q, p.y - q, 2 * q, 2 * q);
        });
      });
    }
    if (by === 'pick' && this._env && !this._edit) {
      this._env.list.forEach((e, i) => {
        const lit = i === this._hoverEnv, inSet = this._set.includes(i);
        if (lit || inSet) this._drawBand(ctx, e.outer, e.t);
        this._path(ctx, e.outer, true);
        if (lit || inSet) { ctx.fillStyle = 'rgba(37,99,235,0.06)'; ctx.fill(); }
        ctx.strokeStyle = '#2563eb'; ctx.lineWidth = (lit || inSet ? 3 : 1.2) / zoom;
        ctx.setLineDash(inSet ? [] : [10 / zoom, 6 / zoom]); ctx.globalAlpha = lit || inSet ? 1 : 0.45; ctx.stroke();
        ctx.setLineDash([]); ctx.globalAlpha = 1;
      });
    }
    const h = this._hover;
    if (by === 'corners' && this._pts) {
      const pts = h ? this._pts.concat([{ x: h.x, y: h.y }]) : this._pts;
      if (pts.length >= 3) this._drawBand(ctx, pts, null);
      this._path(ctx, pts, false); ctx.strokeStyle = '#2563eb'; ctx.lineWidth = 2 / zoom; ctx.setLineDash([10 / zoom, 6 / zoom]); ctx.stroke(); ctx.setLineDash([]);
    }
    if (by === 'rect' && this._a && h && (h.x !== this._a.x || h.y !== this._a.y)) {
      const pts = this._rect(this._a, h), f = PlanEngine.factor();
      this._drawBand(ctx, pts, null);
      this._path(ctx, pts, true); ctx.strokeStyle = '#2563eb'; ctx.lineWidth = 2 / zoom; ctx.setLineDash([10 / zoom, 6 / zoom]); ctx.stroke(); ctx.setLineDash([]);
      if (f) {
        const fs = 12 / zoom; ctx.font = `${fs}px system-ui, sans-serif`; ctx.fillStyle = '#0f172a'; ctx.textAlign = 'center';
        ctx.fillText(`${(Math.abs(h.x - this._a.x) * f).toFixed(2)} × ${(Math.abs(h.y - this._a.y) * f).toFixed(2)} m outside`, (this._a.x + h.x) / 2, (this._a.y + h.y) / 2);
      }
    }
    ctx.restore();
    if (h && (by !== 'pick' || this._drag)) PlanTools._drawSnapRing(ctx, h.x, h.y, h.snapped, zoom);
  },
});

// ─────────────────────────── place doors / windows ───────────────────────────
if (typeof PlanTools !== 'undefined') PlanTools.register({
  id: 'wallopening', cursor: 'crosshair', _hover: null,
  onActivate(opts) { this._type = (opts && opts.type) || 'door'; this._hover = null; if (typeof PlanMarkup !== 'undefined') PlanMarkup.refreshProps(); },
  cancel() { this._hover = null; },
  _at(pt) {
    const z = PlanEngine.view.zoom, h = PlanWalls.wallAt(pt, 8 / z); if (!h) return null;
    const g = PlanWalls._geo(h.wall), f = PlanEngine.factor(); if (!g || !f) return null;
    let s = h.t * g.len;
    if (AppState.planMarkup.settings.snapGrid) { const st = 0.05 / f; s = Math.round(s / st) * st; }
    return { wall: h.wall, atM: s * f };
  },
  onMove(pt) { this._hover = this._at(pt); PlanEngine.requestDraw({ fg: true }); },
  onDown(pt) {
    if (!PlanEngine.factor()) { UI.toast('Calibrate the plan first.', 'warn', 4000); return; }
    const h = this._at(pt);
    if (!h) { UI.toast('Click on a wall.', 'info', 2500); return; }
    const op = PlanWalls.addOpening(h.wall, this._type, h.atM);
    if (!op) { UI.toast('That wall is too short for it.', 'warn', 3000); return; }
    PlanWalls._selOp = op.id;
    PlanMarkup.snapshot(); PlanMarkup.markDirty(); PlanEngine.requestDraw({ fg: true });
  },
  onKey(e) { if (e.key === 'Escape') { PlanTools.set('select'); return true; } return false; },
  drawOverlay(ctx, zoom) {
    const h = this._hover, f = PlanEngine.factor(); if (!h || !f) return;
    const g = PlanWalls._geo(h.wall), op = { at: h.atM, w: (PlanWalls.OPENING[this._type] || PlanWalls.OPENING.door).w };
    const sp = PlanWalls._span(h.wall, op, f, g), t = h.wall.t / 2 / f + 3 / zoom;
    const P = (s, o) => [g.a.x + g.ux * s + g.nx * o, g.a.y + g.uy * s + g.ny * o];
    ctx.save(); ctx.fillStyle = 'rgba(37,99,235,0.35)'; ctx.strokeStyle = '#2563eb'; ctx.lineWidth = 1.5 / zoom;
    ctx.beginPath(); [P(sp.s0, t), P(sp.s1, t), P(sp.s1, -t), P(sp.s0, -t)].forEach((q, i) => i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1])); ctx.closePath(); ctx.fill(); ctx.stroke();
    ctx.restore();
  },
});

if (typeof module !== 'undefined' && module.exports) module.exports = PlanWalls;
