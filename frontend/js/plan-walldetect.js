/* ProtectionPro — Detect walls (the Space section's *Detect walls* tool, in Lighting, WiFi and CCTV).
 *
 * From an architect's DXF (its wall layers, as Detect room reads them): every pair of parallel wall lines 75–400 mm
 * apart is one wall at the middle of the pair, as thick as the gap (hatched walls count by their outlines); a
 * building outline drawn as a single closed line gives the outside walls inside it, and a single line inside such an
 * outline an inside wall on the line; a gap in a wall up to the door width is bridged and becomes a door; wall ends
 * that stop at the face of another wall are carried to its centreline (T-junctions and corners). From an outline
 * drawn in the app: the outside walls inside it. The walls go through PlanWalls.addSegment, rooms already drawn take
 * them, and every other closed face becomes a room.
 *
 * `fromLines` (metres, pure) is node-tested: testing/unit/walldetect.test.js.
 */

const PlanWallDetect = {
  MIN_T: 0.07, MAX_T: 0.42,

  // ─────────────────────────── pure: lines → walls ───────────────────────────
  /**
   * lines: [[x1, y1, x2, y2]] metres. o: { tExt (single-line outline), tInt (single line inside), door (max gap, m) }.
   * → { walls: [{ a: {x,y}, b: {x,y}, t, kind }], doors: [{ x, y, w }], loose: n (single lines not used) }
   */
  fromLines(lines, o) {
    o = Object.assign({ tExt: 0.23, tInt: 0.11, door: 1.2 }, o || {});
    const S = lines.map(l => {
      const a = { x: l[0], y: l[1] }, b = { x: l[2], y: l[3] }, len = Math.hypot(b.x - a.x, b.y - a.y);
      return len < 0.05 ? null : { a, b, len, ux: (b.x - a.x) / len, uy: (b.y - a.y) / len, claimed: [], layer: l[4] || '' };
    }).filter(Boolean);
    // a grid of 1 m cells for the pairing search
    const cell = 1, grid = new Map(), gk = (i, j) => i + ',' + j;
    S.forEach((s, k) => {
      const x0 = Math.floor((Math.min(s.a.x, s.b.x) - this.MAX_T) / cell), x1 = Math.floor((Math.max(s.a.x, s.b.x) + this.MAX_T) / cell);
      const y0 = Math.floor((Math.min(s.a.y, s.b.y) - this.MAX_T) / cell), y1 = Math.floor((Math.max(s.a.y, s.b.y) + this.MAX_T) / cell);
      for (let i = x0; i <= x1; i++) for (let j = y0; j <= y1; j++) { const key = gk(i, j); if (!grid.has(key)) grid.set(key, []); grid.get(key).push(k); }
    });
    // 1) candidate pairs: parallel, 75–420 mm apart, overlapping along their length
    const cand = [], seen = new Set();
    for (const list of grid.values()) for (let p = 0; p < list.length; p++) for (let q = p + 1; q < list.length; q++) {
      const i = Math.min(list[p], list[q]), j = Math.max(list[p], list[q]), key = i + '_' + j;
      if (i === j || seen.has(key)) continue; seen.add(key);
      const A = S[i], B = S[j];
      if (Math.abs(A.ux * B.uy - A.uy * B.ux) > 0.035) continue;
      const nx = -A.uy, ny = A.ux;
      const da = (B.a.x - A.a.x) * nx + (B.a.y - A.a.y) * ny, db = (B.b.x - A.a.x) * nx + (B.b.y - A.a.y) * ny;
      if (Math.sign(da) !== Math.sign(db) && Math.abs(da) > 1e-6 && Math.abs(db) > 1e-6) continue;
      const d = (Math.abs(da) + Math.abs(db)) / 2;
      if (d < this.MIN_T || d > this.MAX_T || Math.abs(Math.abs(da) - Math.abs(db)) > 0.03) continue;
      const sa = (B.a.x - A.a.x) * A.ux + (B.a.y - A.a.y) * A.uy, sb = (B.b.x - A.a.x) * A.ux + (B.b.y - A.a.y) * A.uy;
      const lo = Math.max(0, Math.min(sa, sb)), hi = Math.min(A.len, Math.max(sa, sb));
      if (hi - lo < 0.1) continue;
      cand.push({ i, j, d, side: Math.sign(da || db), lo, hi });
    }
    cand.sort((x, y) => x.d - y.d);
    // 2) the nearest partner first: each stretch of a line is one face of one wall
    const free = (claimed, lo, hi) => {                 // [lo, hi] less the claimed intervals
      let out = [[lo, hi]];
      for (const [c0, c1] of claimed) out = out.flatMap(([u, v]) => (c1 <= u || c0 >= v) ? [[u, v]] : [[u, c0], [c1, v]].filter(([p, q]) => q - p > 1e-6));
      return out;
    };
    const centre = [];
    for (const c of cand) {
      const A = S[c.i], B = S[c.j];
      const tOf = (s) => (A.a.x + A.ux * s - B.a.x) * B.ux + (A.a.y + A.uy * s - B.a.y) * B.uy;   // A's param → B's
      const dirB = tOf(1) - tOf(0) > 0 ? 1 : -1;
      const fa = free(A.claimed, c.lo, c.hi);
      for (const [u, v] of fa) {
        // the same stretch must be free on B as well
        const t0 = tOf(u), t1 = tOf(v);
        for (const [p, q] of free(B.claimed, Math.min(t0, t1), Math.max(t0, t1))) {
          const su = dirB > 0 ? u + (p - Math.min(t0, t1)) : u + (Math.max(t0, t1) - q), sv = su + (q - p);
          if (sv - su < 0.1) continue;
          A.claimed.push([su, sv]);
          const ta = tOf(su), tb = tOf(sv); B.claimed.push([Math.min(ta, tb), Math.max(ta, tb)]);
          const off = c.side * c.d / 2, nx = -A.uy, ny = A.ux;
          centre.push({ a: { x: A.a.x + A.ux * su + nx * off, y: A.a.y + A.uy * su + ny * off }, b: { x: A.a.x + A.ux * sv + nx * off, y: A.a.y + A.uy * sv + ny * off },
            t: Math.round(c.d * 200) / 200, kind: 'internal', layer: A.layer || B.layer });
        }
      }
    }
    // 3) lines left over: closed loops of them are building outlines (outside walls inside them); single lines inside an outline are inside walls
    const loose = [];
    for (const s of S) for (const [u, v] of free(s.claimed, 0, s.len)) if (v - u >= 0.3) loose.push([s.a.x + s.ux * u, s.a.y + s.uy * u, s.a.x + s.ux * v, s.a.y + s.uy * v, s.layer]);
    const loops = loose.length && typeof PlanSpace !== 'undefined' ? PlanSpace.loopsOf(loose, 0.05) : [];
    const used = new Set();
    const outlines = [];
    for (const L of loops) {
      if (PlanSpace._area(L) < 4) continue;
      const w = this.outlineWalls(L, o.tExt);
      if (!w.length) continue;
      const src = loose.find(l => L.some((p, k) => this._dist({ x: (l[0] + l[2]) / 2, y: (l[1] + l[3]) / 2 }, p, L[(k + 1) % L.length]) < 0.06));
      for (const x of w) x.layer = (src && src[4]) || '';
      centre.push(...w); outlines.push(L);
    }
    const onLoop = (l) => outlines.some(L => L.some((p, k) => { const q = L[(k + 1) % L.length], h = this._dist({ x: (l[0] + l[2]) / 2, y: (l[1] + l[3]) / 2 }, p, q); return h < 0.06; }));
    loose.forEach((l, k) => {
      if (onLoop(l)) { used.add(k); return; }
      const m = { x: (l[0] + l[2]) / 2, y: (l[1] + l[3]) / 2 };
      if (outlines.some(L => PlanSpace._pip(m, L))) { used.add(k); centre.push({ a: { x: l[0], y: l[1] }, b: { x: l[2], y: l[3] }, t: o.tInt, kind: 'internal', layer: l[4] || '' }); }
    });
    // outside walls: a wall with open floor on one side (no other wall line within reach) is external
    // 4) door gaps: two pieces of one wall in line, a door's width apart → one wall with a door
    const doors = [];
    let merged = true;
    while (merged) {
      merged = false;
      outer: for (let i = 0; i < centre.length; i++) for (let j = i + 1; j < centre.length; j++) {
        const A = centre[i], B = centre[j];
        if (Math.abs(A.t - B.t) > 0.03) continue;
        const L = Math.hypot(A.b.x - A.a.x, A.b.y - A.a.y), ux = (A.b.x - A.a.x) / L, uy = (A.b.y - A.a.y) / L;
        const lb = Math.hypot(B.b.x - B.a.x, B.b.y - B.a.y);
        if (Math.abs(ux * (B.b.y - B.a.y) - uy * (B.b.x - B.a.x)) / lb > 0.03) continue;
        if (Math.abs(-uy * (B.a.x - A.a.x) + ux * (B.a.y - A.a.y)) > 0.03) continue;
        const sb0 = (B.a.x - A.a.x) * ux + (B.a.y - A.a.y) * uy, sb1 = (B.b.x - A.a.x) * ux + (B.b.y - A.a.y) * uy;
        const blo = Math.min(sb0, sb1), bhi = Math.max(sb0, sb1);
        const gap = blo > L ? blo - L : -bhi;            // B after A, or before it
        if (gap < 0.4 || gap > o.door) continue;
        const g0 = blo > L ? L : bhi, g1 = g0 + gap;
        doors.push({ x: A.a.x + ux * (g0 + g1) / 2, y: A.a.y + uy * (g0 + g1) / 2, w: Math.round(gap * 20) / 20 });
        const s0 = Math.min(0, blo), s1 = Math.max(L, bhi);
        centre[i] = { a: { x: A.a.x + ux * s0, y: A.a.y + uy * s0 }, b: { x: A.a.x + ux * s1, y: A.a.y + uy * s1 }, t: A.t, kind: A.kind === 'external' || B.kind === 'external' ? 'external' : A.kind, layer: A.layer || B.layer };
        centre.splice(j, 1); merged = true; break outer;
      }
    }
    // 5) ends that stop at the face of another wall go on to its centreline (T and L junctions)
    const moves = [];
    centre.forEach((A, ia) => {
      for (const end of ['a', 'b']) {
        const E = A[end], F = end === 'a' ? A.b : A.a, L = Math.hypot(E.x - F.x, E.y - F.y), ux = (E.x - F.x) / L, uy = (E.y - F.y) / L;
        let best = null;
        centre.forEach((B, ib) => {
          if (ib === ia) return;
          const vx = B.b.x - B.a.x, vy = B.b.y - B.a.y, lb = Math.hypot(vx, vy), den = ux * vy - uy * vx;
          if (Math.abs(den) / lb < 0.2) return;           // nearly parallel
          const s = ((B.a.x - E.x) * vy - (B.a.y - E.y) * vx) / den, r = ((B.a.x - E.x) * uy - (B.a.y - E.y) * ux) / den;
          const reach = B.t / 2 + 0.06, slack = (A.t / 2 + 0.06) / lb;
          if (s < -reach || s > reach || r < -slack || r > 1 + slack) return;   // carried on to it, or back to it from an overshoot
          if (!best || Math.abs(s) < Math.abs(best.s)) best = { s, x: E.x + ux * s, y: E.y + uy * s };
        });
        if (best) moves.push([A, end, best]);
      }
    });
    for (const [A, end, p] of moves) A[end] = { x: p.x, y: p.y };
    // a wall is external when it carries the building's outside: one side of it has no wall within 20 m in a straight line
    for (const w of centre) {
      if (w.kind === 'external') continue;
      const mx = (w.a.x + w.b.x) / 2, my = (w.a.y + w.b.y) / 2, L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y), nx = -(w.b.y - w.a.y) / L, ny = (w.b.x - w.a.x) / L;
      const hits = (sg) => centre.some(o2 => o2 !== w && this._ray(mx + nx * sg * w.t, my + ny * sg * w.t, nx * sg, ny * sg, o2, 20));
      if (!hits(1) || !hits(-1)) w.kind = 'external';
    }
    return { walls: centre.filter(w => Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) > 0.05), doors, loose: loose.length - used.size };
  },

  // ─────────────────────────── pure: reviewing the found walls ───────────────────────────
  // Each wall gets `drop` (true = it will not be made); pieces shorter than minLen start dropped.
  review(res, minLen) {
    for (const w of res.walls) w.drop = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) < (minLen || 0);
    return res;
  },
  // The wall under a point (m) within tol of its band.
  wallAt(walls, p, tol) {
    let best = null, bd = Infinity;
    for (const w of walls) { const d = this._dist(p, w.a, w.b); if (d <= w.t / 2 + tol && d < bd) { bd = d; best = w; } }
    return best;
  },
  // The walls wholly inside a box {x0, y0, x1, y1} (m).
  inBox(walls, r) {
    const ins = (q) => q.x >= Math.min(r.x0, r.x1) && q.x <= Math.max(r.x0, r.x1) && q.y >= Math.min(r.y0, r.y1) && q.y <= Math.max(r.y0, r.y1);
    return walls.filter(w => ins(w.a) && ins(w.b));
  },
  // A door stays only while the wall it sits in is kept.
  keptDoors(res) {
    return res.doors.filter(d => { const w = this.wallAt(res.walls, d, 0.05); return !w || !w.drop; });
  },
  // Per layer: { layer: { n, dropped } }.
  byLayer(walls) {
    const out = {};
    for (const w of walls) { const k = w.layer || '(no layer)'; const o = out[k] || (out[k] = { n: 0, dropped: 0 }); o.n++; if (w.drop) o.dropped++; }
    return out;
  },

  // The outside walls of an outline that is the outside face: inset by half the thickness.
  outlineWalls(loop, t) {
    if (typeof PlanWalls === 'undefined') return [];
    const r = PlanWalls.offsetPoly(loop, loop.map(() => t / 2));
    if (!r) return [];
    return r.pts.map((p, k) => ({ a: { x: p.x, y: p.y }, b: { ...r.pts[(k + 1) % r.pts.length] }, t, kind: 'external' }));
  },
  // ─────────────────────────── pure: a building's envelope (Draw › Envelope › Pick) ───────────────────────────
  /**
   * Bridge the gaps in a line of walls: two found walls on one line (parallel, centrelines within half the thicker
   * one) whose ends are 0–maxGap m apart are joined by a piece of the same thickness, so a window or garage-door gap
   * does not open the building to the outside. walls [{a, b, t}] m → { walls: the walls + the bridges, gaps: [{a, b, w}] }
   */
  bridgeGaps(walls, maxGap) {
    const out = walls.slice(), gaps = [];
    const W = walls.map(w => { const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y); return L < 1e-9 ? null : { w, L, ux: (w.b.x - w.a.x) / L, uy: (w.b.y - w.a.y) / L }; });
    const seen = new Set();
    for (let i = 0; i < W.length; i++) {
      const A = W[i]; if (!A) continue;
      let best = null, cont = false;
      for (let j = 0; j < W.length && !cont; j++) {
        const B = W[j]; if (!B || j === i) continue;
        if (Math.abs(A.ux * B.uy - A.uy * B.ux) > 0.035) continue;                       // within 2°
        const off = Math.abs((B.w.a.x - A.w.a.x) * -A.uy + (B.w.a.y - A.w.a.y) * A.ux);
        if (off > Math.max(A.w.t, B.w.t) / 2) continue;                                   // not on one line
        // along A's axis: A runs 0…L; B's ends
        const sb = [B.w.a, B.w.b].map(p => (p.x - A.w.a.x) * A.ux + (p.y - A.w.a.y) * A.uy), b0 = Math.min(...sb), b1 = Math.max(...sb);
        if (b0 <= A.L + 1e-6 && b1 > A.L + 1e-6) { cont = true; break; }                   // A runs on into B: no gap at A's end
        const g = b0 - A.L;                                                               // B starts after A ends
        if (g <= 1e-6 || g > maxGap) continue;
        if (!best || g < best.g) best = { j, g, b0 };
      }
      if (!best || cont) continue;
      const k = i < best.j ? i + ',' + best.j : best.j + ',' + i; if (seen.has(k)) continue; seen.add(k);
      const B = W[best.j];
      const pa = A.ux * (A.w.b.x - A.w.a.x) + A.uy * (A.w.b.y - A.w.a.y) >= 0 ? A.w.b : A.w.a;   // A's far end along its axis
      const pb = { x: A.w.a.x + A.ux * best.b0, y: A.w.a.y + A.uy * best.b0 };
      const t = Math.max(A.w.t, B.w.t);
      out.push({ a: { x: pa.x, y: pa.y }, b: pb, t, kind: A.w.kind || 'external', bridge: true });
      gaps.push({ a: { x: pa.x, y: pa.y }, b: pb, w: best.g });
    }
    return { walls: out, gaps };
  },
  // A wall's band as a polygon, run on by half its thickness at both ends so corners close.
  _band(w) {
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y); if (L < 1e-9) return null;
    const ux = (w.b.x - w.a.x) / L, uy = (w.b.y - w.a.y) / L, h = w.t / 2, nx = -uy * h, ny = ux * h;
    const a = { x: w.a.x - ux * h, y: w.a.y - uy * h }, b = { x: w.b.x + ux * h, y: w.b.y + uy * h };
    return [{ x: a.x + nx, y: a.y + ny }, { x: b.x + nx, y: b.y + ny }, { x: b.x - nx, y: b.y - ny }, { x: a.x - nx, y: a.y - ny }];
  },
  // Drop corners that lie on the line of their neighbours (within tol m).
  _simplify(loop, tol) {
    let p = loop.slice(), changed = true;
    while (changed && p.length > 3) {
      changed = false;
      for (let i = 0; i < p.length && p.length > 3; i++) {
        const a = p[(i - 1 + p.length) % p.length], b = p[i], c = p[(i + 1) % p.length];
        if (this._dist(b, a, c) < tol || Math.hypot(b.x - a.x, b.y - a.y) < tol) { p.splice(i, 1); changed = true; i--; }
      }
    }
    return p;
  },
  /**
   * The outside outline of every building the found walls make: the union of their bands (gaps up to maxGap bridged),
   * its outer loops only (courtyards and rooms are not the envelope). Each edge carries the thickness of the found
   * wall whose face it lies on (`t`, null where none: the caller's outside thickness).
   * walls [{a, b, t}] m → [{ outer: [{x, y}], t: [per edge], gaps: [{a, b, w}] on it, area }] largest first. Pure.
   */
  //
  // Done on a grid, not by joining the wall bands exactly: a real drawing's detected walls overlap, double up and miss
  // each other by a millimetre, and an exact outline of those breaks open (the building then never closes). The bands
  // are laid on a grid (5 cm, coarser on a big site), the outside flooded in from the edge, everything it does not
  // reach is building; an opening (erode, then grow back by OPEN m) cuts off lone walls sticking out (site walls,
  // boundary lines); the edge of each piece is traced, straightened (Douglas–Peucker) and every straight run put back
  // on the wall face it lies along, so the outline is exact where there is a wall and has no jog shorter than MINEDGE.
  envelopesOf(walls, maxGap) {
    if (!walls.length) return [];
    const br = this.bridgeGaps(walls, maxGap == null ? 5.5 : maxGap);
    const G = this._massGrid(br.walls);
    if (!G) return [];
    const res = [];
    for (const ring of this._massRings(G)) {
      const outer = this._snapRing(ring, br.walls, G.r);
      if (!outer || outer.length < 3) continue;
      const area = Math.abs(this._sa(outer));
      if (area < 4) continue;                                              // a column, a stair block: not a building
      const t = outer.map((p, k) => this._faceT(p, outer[(k + 1) % outer.length], br.walls));
      const gaps = br.gaps.filter(g => { const m = { x: (g.a.x + g.b.x) / 2, y: (g.a.y + g.b.y) / 2 }; return outer.some((p, k) => this._dist(m, p, outer[(k + 1) % outer.length]) < 0.45); });
      res.push({ outer, t, gaps, area });
    }
    return res.sort((x, y) => y.area - x.area);
  },
  _sa(p) { let s = 0; for (let i = 0; i < p.length; i++) { const a = p[i], b = p[(i + 1) % p.length]; s += a.x * b.y - b.x * a.y; } return s / 2; },
  // The thickest found wall whose face the edge p→q lies on (null: none).
  _faceT(p, q, walls) {
    const m = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 }, L = Math.hypot(q.x - p.x, q.y - p.y) || 1;
    let best = null;
    for (const w of walls) {
      const wl = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
      if (Math.abs(((q.x - p.x) * (w.b.y - w.a.y) - (q.y - p.y) * (w.b.x - w.a.x)) / (L * wl)) > 0.035) continue;   // not along the edge
      if (Math.abs(this._dist(m, w.a, w.b) - w.t / 2) < 0.01 && (!best || w.t > best)) best = w.t;
    }
    return best;
  },
  // The walls' bands on a grid: g 1 = wall; mass 1 = building (not reached from outside), opened.
  _massGrid(walls) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const w of walls) for (const p of [w.a, w.b]) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
    if (!(x1 > x0 || y1 > y0)) return null;
    const pad = 1.5;
    x0 -= pad; y0 -= pad; x1 += pad; y1 += pad;
    const r = Math.max(0.05, Math.sqrt((x1 - x0) * (y1 - y0) / 6e6));   // ≤ ~6 M cells
    const W = Math.ceil((x1 - x0) / r), H = Math.ceil((y1 - y0) / r), N = W * H;
    const g = new Uint8Array(N), grow = r * 0.75;                       // a cell touched by a band is wall (no leak between cells)
    for (const w of walls) {
      const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y); if (L < 1e-9) continue;
      const ux = (w.b.x - w.a.x) / L, uy = (w.b.y - w.a.y) / L, h = w.t / 2 + grow;
      const ex = Math.abs(ux) * h + Math.abs(uy) * h + h, ey = ex;
      const i0 = Math.max(0, Math.floor((Math.min(w.a.x, w.b.x) - ex - x0) / r)), i1 = Math.min(W - 1, Math.ceil((Math.max(w.a.x, w.b.x) + ex - x0) / r));
      const j0 = Math.max(0, Math.floor((Math.min(w.a.y, w.b.y) - ey - y0) / r)), j1 = Math.min(H - 1, Math.ceil((Math.max(w.a.y, w.b.y) + ey - y0) / r));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const cx = x0 + (i + 0.5) * r - w.a.x, cy = y0 + (j + 0.5) * r - w.a.y, s = cx * ux + cy * uy;
        if (Math.abs(-cx * uy + cy * ux) <= h && s >= -h && s <= L + h) g[j * W + i] = 1;
      }
    }
    const mass = new Uint8Array(N).fill(1), st = [];
    const push = (k) => { if (mass[k] && !g[k]) { mass[k] = 0; st.push(k); } };
    for (let i = 0; i < W; i++) { push(i); push(N - W + i); }
    for (let j = 0; j < H; j++) { push(j * W); push(j * W + W - 1); }
    while (st.length) { const k = st.pop(), i = k % W; if (i > 0) push(k - 1); if (i < W - 1) push(k + 1); if (k >= W) push(k - W); if (k < N - W) push(k + W); }
    // opening by a square of half-size OPEN: a wall alone (no inside behind it) goes, the building keeps its edge
    const K = Math.max(1, Math.round(0.35 / r));
    // separable, a running count over a window of 2K + 1: erode keeps a cell when the whole window is in, dilate when any is
    const pass = (src, len, step, base, erode, dst) => {
      let c = 0;
      for (let i = 0; i <= Math.min(K, len - 1); i++) c += src[base + i * step];
      for (let i = 0; i < len; i++) {
        const lo = i - K, hi = i + K;
        const full = Math.min(hi, len - 1) - Math.max(lo, 0) + 1 === 2 * K + 1;
        dst[base + i * step] = erode ? (full && c === 2 * K + 1 ? 1 : 0) : (c > 0 ? 1 : 0);
        if (hi + 1 < len) c += src[base + (hi + 1) * step];
        if (lo >= 0) c -= src[base + lo * step];
      }
    };
    const filt = (src, erode) => {
      const a = new Uint8Array(N), b = new Uint8Array(N);
      for (let j = 0; j < H; j++) pass(src, W, 1, j * W, erode, a);
      for (let i = 0; i < W; i++) pass(a, H, W, i, erode, b);
      return b;
    };
    const opened = filt(filt(mass, true), false);
    return { W, H, x0, y0, r, mass: opened, g };
  },
  // The outer edge of every piece of the mass, in metres (staircase on the cell edges, then straightened).
  _massRings(G) {
    const { W, H, x0, y0, r, mass, g } = G, N = W * H, seen = new Uint8Array(N), rings = [];
    const at = (i, j) => i >= 0 && j >= 0 && i < W && j < H && mass[j * W + i] === 1;
    for (let k0 = 0; k0 < N; k0++) {
      if (!mass[k0] || seen[k0]) continue;
      // flood the piece; its first cell (lowest row, then leftmost) has its bottom edge on the outer boundary
      const q = [k0]; seen[k0] = 1; let n = 0, floor = 0;
      while (q.length) { const k = q.pop(), i = k % W; n++; if (!g[k]) floor++;
        for (const m of [i > 0 ? k - 1 : -1, i < W - 1 ? k + 1 : -1, k >= W ? k - W : -1, k < N - W ? k + W : -1]) if (m >= 0 && mass[m] && !seen[m]) { seen[m] = 1; q.push(m); } }
      if (n * r * r < 4 || floor * r * r < 2) continue;                   // too small, or solid wall with no inside
      // walk the outer boundary (piece on the left), corner to corner on the cell grid; diagonal pinches turn right
      const si = k0 % W, sj = (k0 / W) | 0, pts = [];
      let x = si, y = sj, dx = 1, dy = 0;
      for (let guard = 0; guard < 4 * N; guard++) {
        pts.push([x, y]);
        x += dx; y += dy;
        // the cells ahead-left / ahead-right of the corner just reached, the piece kept on the left (4-connected:
        // two pieces touching only at a corner stay two)
        const cl = this._cellLeft(x, y, dx, dy), cr = this._cellRight(x, y, dx, dy);
        const inL = at(cl[0], cl[1]), inR = at(cr[0], cr[1]);
        if (!inL) { const t = dx; dx = -dy; dy = t; }                      // turn left
        else if (inR) { const t = dx; dx = dy; dy = -t; }                  // turn right
        if (x === si && y === sj && dx === 1 && dy === 0) break;           // round to the start
      }
      const ring = this._dp(this._dropStraight(pts).map(([i, j]) => ({ x: x0 + i * r, y: y0 + j * r })), r * 1.5);
      if (ring.length >= 3) rings.push(ring);
    }
    return rings;
  },
  // At grid corner (x, y) heading (dx, dy): the cell ahead on the left / on the right.
  _cellLeft(x, y, dx, dy) { return dx === 1 ? [x, y] : dx === -1 ? [x - 1, y - 1] : dy === 1 ? [x - 1, y] : [x, y - 1]; },
  _cellRight(x, y, dx, dy) { return dx === 1 ? [x, y - 1] : dx === -1 ? [x - 1, y] : dy === 1 ? [x, y] : [x - 1, y - 1]; },
  _dropStraight(p) {
    return p.filter((b, i) => { const a = p[(i - 1 + p.length) % p.length], c = p[(i + 1) % p.length]; return (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]) !== 0; });
  },
  // Douglas–Peucker on a closed ring.
  _dp(p, tol) {
    if (p.length < 4) return p;
    let far = 0, fd = -1;
    for (let i = 1; i < p.length; i++) { const d = Math.hypot(p[i].x - p[0].x, p[i].y - p[0].y); if (d > fd) { fd = d; far = i; } }
    const run = (a, b) => {               // indices a..b along the ring (b may wrap)
      const idx = []; for (let i = a; ; i = (i + 1) % p.length) { idx.push(i); if (i === b) break; }
      const keep = new Array(idx.length).fill(false); keep[0] = keep[idx.length - 1] = true;
      const rec = (s, e) => { let m = -1, md = tol; for (let k = s + 1; k < e; k++) { const d = this._dist(p[idx[k]], p[idx[s]], p[idx[e]]); if (d > md) { md = d; m = k; } } if (m >= 0) { keep[m] = true; rec(s, m); rec(m, e); } };
      rec(0, idx.length - 1);
      return idx.filter((_, k) => keep[k]);
    };
    const A = run(0, far), B = run(far, 0);
    return A.concat(B.slice(1, -1)).map(i => p[i]);
  },
  /**
   * Put each straight run of a traced ring back on the wall face it lies along (a band's long side within 2.5 cells,
   * within 3°, overlapping it most), join the runs where their lines meet, and take out runs shorter than MINEDGE
   * (a step between two runs on near one line becomes one run on the longer one's line). → [{x, y}] or null.
   */
  _snapRing(ring, walls, r) {
    const MINEDGE = 0.2, tol = 2.5 * r;
    const faces = [];
    for (const w of walls) { const b = this._band(w); if (b) faces.push([b[0], b[1], w.t], [b[2], b[3], w.t]); }
    // lines: { p (a point), u (unit direction), len }
    let lines = ring.map((a, k) => {
      const b = ring[(k + 1) % ring.length], L = Math.hypot(b.x - a.x, b.y - a.y) || 1, ux = (b.x - a.x) / L, uy = (b.y - a.y) / L;
      let best = null, bo = 0;
      if (L >= 2 * r) for (const [fa, fb] of faces) {
        const fl = Math.hypot(fb.x - fa.x, fb.y - fa.y); if (fl < 1e-9) continue;
        const fx = (fb.x - fa.x) / fl, fy = (fb.y - fa.y) / fl;
        if (Math.abs(ux * fy - uy * fx) > 0.25) continue;                 // the ends' distance below decides
        const off = Math.abs((a.x - fa.x) * -fy + (a.y - fa.y) * fx) + Math.abs((b.x - fa.x) * -fy + (b.y - fa.y) * fx);
        if (off / 2 > tol) continue;
        const s0 = (a.x - fa.x) * fx + (a.y - fa.y) * fy, s1 = (b.x - fa.x) * fx + (b.y - fa.y) * fy;
        const ov = Math.min(Math.max(s0, s1), fl) - Math.max(Math.min(s0, s1), 0) - off;   // overlap, nearer wins a tie
        if (ov > bo) { bo = ov; best = { fa, fx, fy }; }
      }
      if (best) { const sgn = ux * best.fx + uy * best.fy >= 0 ? 1 : -1; return { p: { x: best.fa.x, y: best.fa.y }, u: { x: best.fx * sgn, y: best.fy * sgn }, len: L }; }
      return { p: { x: a.x, y: a.y }, u: { x: ux, y: uy }, len: L };
    });
    const meet = (A, B) => {
      const den = A.u.x * B.u.y - A.u.y * B.u.x;
      if (Math.abs(den) < 0.05) return null;                               // near parallel: no corner of their own
      const s = ((B.p.x - A.p.x) * B.u.y - (B.p.y - A.p.y) * B.u.x) / den;
      return { x: A.p.x + s * A.u.x, y: A.p.y + s * A.u.y };
    };
    for (let guard = 0; guard < 4 * ring.length + 8 && lines.length >= 3; guard++) {
      const n = lines.length;
      // merge neighbours on near one line (the longer one's line)
      let k = lines.findIndex((A, i) => { const B = lines[(i + 1) % n]; return Math.abs(A.u.x * B.u.y - A.u.y * B.u.x) < 0.05 && A.u.x * B.u.x + A.u.y * B.u.y > 0 && Math.abs((B.p.x - A.p.x) * -A.u.y + (B.p.y - A.p.y) * A.u.x) < Math.max(tol, MINEDGE); });
      if (k >= 0) { const A = lines[k], B = lines[(k + 1) % n], keep = A.len >= B.len ? A : B; keep.len = A.len + B.len; lines.splice(k, 1, keep); lines.splice((k + 1) % (n), 1); lines = lines.filter(Boolean); continue; }
      const pts = lines.map((L, i) => meet(lines[(i - 1 + n) % n], L));
      // a corner that is not there (two lines nearly parallel the wrong way) or a run too short: take the run out
      let bad = pts.findIndex(p => !p);
      if (bad < 0) {
        let sh = -1, sl = MINEDGE;
        for (let i = 0; i < n; i++) { const a = pts[i], b = pts[(i + 1) % n], l = Math.hypot(b.x - a.x, b.y - a.y), d = (b.x - a.x) * lines[i].u.x + (b.y - a.y) * lines[i].u.y; if (d < 0 || l < sl) { sl = d < 0 ? -1 : l; sh = i; if (d < 0) break; } }
        if (sh < 0) return pts;
        bad = sh;
      }
      lines.splice(bad, 1);
    }
    return null;
  },

  _dist(p, a, b) {
    const dx = b.x - a.x, dy = b.y - a.y, L2 = dx * dx + dy * dy, t = L2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / L2)) : 0;
    return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
  },
  _ray(x, y, dx, dy, w, maxD) {
    const vx = w.b.x - w.a.x, vy = w.b.y - w.a.y, den = dx * vy - dy * vx;
    if (Math.abs(den) < 1e-12) return false;
    const s = ((w.a.x - x) * vy - (w.a.y - y) * vx) / den, r = ((w.a.x - x) * dy - (w.a.y - y) * dx) / den;
    return s > 0 && s <= maxD && r >= -0.01 && r <= 1.01;
  },
};

// ─────────────────────────── the tool ───────────────────────────
Object.assign(PlanWallDetect, {
  staged: null,          // { walls: [{a, b, t, kind}] (m), doors: [{x, y, w}] (m), loose, from: 'dxf' | 'outline', roomId? }
  picking: false,        // the next click picks a drawn outline

  _set() {
    const s = PlanWalls.settings(); const x = parseFloat(s.doorMax); s.doorMax = Number.isFinite(x) ? Math.max(0.5, Math.min(3, x)) : 1.2;
    const m = parseFloat(s.minWallLen); s.minWallLen = Number.isFinite(m) ? Math.max(0, Math.min(5, m)) : 0.6;   // shorter found pieces start dropped
    if (!Array.isArray(s.skipLayers)) s.skipLayers = []; s.skipLayers = s.skipLayers.filter(v => typeof v === 'string').slice(0, 50);   // DXF layers Detect walls leaves out
    return s;
  },
  mode: 'keep',          // the click in the preview: keep | subtract (Alt-click always subtracts)
  _undo: [],             // [[wall, wasDropped]…] per action, for Backspace
  _skipNext: null,       // layers ticked to be left out next time
  _rd() { return PlanRoomDetect.opts('room'); },

  // Every wall line of the visible DXF drawings (Detect room's wall layers), in metres; inside the work area when one is set.
  _lines(f) {
    const out = [], o = this._rd();
    const dxfs = typeof PlanDxfImport !== 'undefined' ? PlanDxfImport.list().filter(d => !d.hidden && PlanDxfImport.dataOf(d)) : [];
    for (const d of dxfs) {
      const data = PlanDxfImport.dataOf(d), lt = PlanRoomDetect._wallLayerTest(d, data, o.layers), skip = new Set(this._set().skipLayers);
      for (const name of lt.names) {                              // layer by layer, so every wall knows the layer it came from
        if (skip.has(name)) continue;
        for (const g of PlanRoomDetect.segmentsFromDxf(data, (l) => l === name, { hatches: o.hatch && lt.matched, desc: d })) {
          const a = PlanDxfImport.worldOf(d, g[0], g[1]), b = PlanDxfImport.worldOf(d, g[2], g[3]);
          if (typeof PlanWorkArea !== 'undefined' && PlanWorkArea.active() && !PlanWorkArea.inWorld((a.x + b.x) / 2, (a.y + b.y) / 2)) continue;
          out.push([a.x * f, a.y * f, b.x * f, b.y * f, name]);
        }
      }
    }
    return { lines: out, dxfs: dxfs.length };
  },
  detectDrawing() {
    const f = PlanEngine.factor();
    if (!f) { UI.toast('Calibrate the plan first: walls are found by their real thickness.', 'warn', 5000); return; }
    const { lines, dxfs } = this._lines(f);
    if (!dxfs) { UI.toast('Detect walls reads a DXF drawing. Import the architect’s DXF, or use Detect room on a PDF or plan image (it makes the walls too).', 'warn', 7000); return; }
    if (!lines.length) { UI.toast(`No lines on the wall layers (${this._rd().layers}). Set the wall layers below.`, 'warn', 6000); return; }
    const s = this._set(), r = this.review(this.fromLines(lines, { tExt: s.tExt, tInt: s.tInt, door: s.doorMax }), s.minWallLen);
    this.staged = Object.assign(r, { from: 'dxf' }); this._undo = []; this._skipNext = new Set();
    if (!r.walls.length) UI.toast('No walls found: no pairs of parallel wall lines 75–400 mm apart and no closed building outline on the wall layers.', 'warn', 7000);
    this._changed();
  },
  fromOutline(rm) {
    const f = PlanEngine.factor(); if (!f || !rm) return;
    const s = this._set(), loop = rm.points.map(p => ({ x: p.x * f, y: p.y * f }));
    const walls = this.outlineWalls(loop, s.tExt);
    if (!walls.length) { UI.toast('That outline is too small for its outside walls.', 'warn', 4000); return; }
    this.staged = { walls, doors: [], loose: 0, from: 'outline', roomId: (rm.kind || 'room') === 'room' ? rm.id : null };
    this.picking = false;
    this._changed();
  },
  clear() { this.staged = null; this.picking = false; this._box = null; this._undo = []; this._changed(); },
  // Drop or keep walls (one undoable action).
  _setDrop(walls, drop) {
    const act = walls.filter(w => w.drop !== drop).map(w => [w, w.drop]);
    if (!act.length) return;
    for (const [w] of act) w.drop = drop;
    this._undo.push(act); this._scr = null;
    this._changed();
  },
  _changed() { PlanMarkup.refreshProps(); PlanEngine.requestDraw({ fg: true }); },

  create() {
    const st = this.staged, f = PlanEngine.factor(); if (!st || !st.walls.some(w => !w.drop) || !f) return;
    const made = [], tol = 0.03 / f;
    if (this._skipNext && this._skipNext.size) { const s = this._set(); for (const l of this._skipNext) if (!s.skipLayers.includes(l)) s.skipLayers.push(l); }
    for (const w of st.walls.filter(x => !x.drop)) made.push(...PlanWalls.addSegment({ x: w.a.x / f, y: w.a.y / f }, { x: w.b.x / f, y: w.b.y / f }, { t: w.t, kind: w.kind, fin: 0 }, tol));
    let doors = 0;
    for (const d of this.keptDoors(st)) {
      const h = PlanWalls.wallAt({ x: d.x / f, y: d.y / f }, 0.05 / f); if (!h) continue;
      if (PlanWalls.addOpening(h.wall, 'door', h.t * PlanWalls._geo(h.wall).len * f, d.w)) doors++;
    }
    // rooms already drawn take the walls round them (their names, lights and settings stay); the other faces become rooms
    const pm = AppState.planMarkup, faces = PlanWalls.faces(pm.wallNodes, pm.walls), before = pm.rooms.length;
    for (const rm of pm.rooms) {
      if (rm.wall || (rm.kind || 'room') !== 'room' || (rm.points || []).length < 3) continue;
      const ip = PlanWalls._interior(rm.points);
      if (rm.id === st.roomId || faces.some(fc => PlanWalls._pip(ip, fc.pts))) rm.wall = true;
    }
    const r = PlanWalls.rebuild({ newWalls: new Set(made), quiet: true });
    const linked = pm.rooms.filter(x => x.wall).length - (r.made || []).length;
    this.staged = null;
    PlanMarkup.snapshot(); PlanMarkup.markDirty(); PlanMarkup.refreshProps(); PlanEngine.requestDraw({ fg: true });
    UI.toast(`${made.length} wall${made.length === 1 ? '' : 's'}${doors ? `, ${doors} door${doors === 1 ? '' : 's'}` : ''}. ${(r.made || []).length} new room${(r.made || []).length === 1 ? '' : 's'}${linked > 0 ? `, ${linked} drawn room${linked === 1 ? '' : 's'} now on walls` : ''}.`, 'success', 6000);
    void before;
  },

  renderOptions(el) {
    const s = this._set(), o = this._rd(), st = this.staged, f = PlanEngine.factor();
    const kept = st ? st.walls.filter(w => !w.drop) : [], ext = kept.filter(w => w.kind === 'external').length, dropped = st ? st.walls.length - kept.length : 0;
    const doors = st ? this.keptDoors(st).length : 0, layers = st && st.from === 'dxf' ? this.byLayer(st.walls) : {};
    const layerRows = Object.entries(layers).filter(([, v]) => v.n).map(([k, v]) => `<span>${escHtml(k)} <span style="color:var(--text-muted)">· ${v.dropped} of ${v.n} dropped</span></span>
      <span style="display:flex;gap:4px"><button type="button" class="plan-btn" data-wd="ldrop" data-l="${escHtml(k)}"${v.dropped === v.n ? ' disabled' : ''}>Drop all</button><button type="button" class="plan-btn" data-wd="lkeep" data-l="${escHtml(k)}"${v.dropped ? '' : ' disabled'}>Keep all</button></span>
      ${v.dropped === v.n && k !== '(no layer)' ? `<label style="grid-column:1/-1;display:flex;gap:6px;font-size:12px"><input type="checkbox" data-wd="lskip" data-l="${escHtml(k)}"${this._skipNext && this._skipNext.has(k) ? ' checked' : ''}> Leave ${escHtml(k)} out of the wall layers next time</label>` : ''}`).join('');
    this._setOpen = !!this._setOpen;
    const shortL = (v) => v.length > 18 ? v.slice(0, 17) + '…' : v;
    const summary = `outline ${Math.round(s.tExt * 1000)} · inside ${Math.round(s.tInt * 1000)} mm · doors ≤ ${s.doorMax} m · short < ${s.minWallLen} m · layers ${shortL(o.layers)}`;
    el.innerHTML = `<div class="plan-props-title">Detect walls</div>
      ${f ? '' : '<p style="color:#b45309;font-size:13px">Calibrate the plan first: walls are found by their real thickness.</p>'}
      <details class="pf-settings" data-wd-settings${this._setOpen ? ' open' : ''} style="border:1px solid var(--border-color,#d0d0d0);border-radius:6px;padding:6px 8px;margin-bottom:8px">
        <summary style="cursor:pointer;font-size:13px"><b>Settings</b> <span style="color:var(--text-muted)">${escHtml(summary)}</span></summary>
      <label class="plan-field">Outline drawn as one line: outside wall (mm)<input type="number" min="50" max="1000" step="5" data-wd="text" value="${Math.round(s.tExt * 1000)}" style="width:100%"></label>
      <label class="plan-field">Single line inside: inside wall (mm)<input type="number" min="50" max="1000" step="5" data-wd="tint" value="${Math.round(s.tInt * 1000)}" style="width:100%"></label>
      <label class="plan-field">Doors up to (m)<input type="number" min="0.5" max="3" step="0.1" data-wd="door" value="${escHtml(s.doorMax)}" style="width:100%"></label>
      <label class="plan-field">Drop pieces shorter than (m) — stair treads, cupboard fronts<input type="number" min="0" max="5" step="0.1" data-wd="minlen" value="${escHtml(s.minWallLen)}" style="width:100%"></label>
      ${s.skipLayers.length ? `<div class="plan-field" style="font-size:12px">Layers left out: ${s.skipLayers.map(l => `<button type="button" class="plan-btn" data-wd="unskip" data-l="${escHtml(l)}" title="Use this layer again" style="padding:1px 8px">${escHtml(l)} ✕</button>`).join(' ')}</div>` : ''}
      <label class="plan-field">Wall layers (DXF, regex — shared with Detect room)<input type="text" data-wd="layers" value="${escHtml(o.layers)}" style="width:100%"></label>
      </details>
      <div class="plan-props-sec">From the architect’s drawing</div>
      <p style="font-size:12px;color:var(--text-muted);margin:4px 0">Two parallel wall lines 75–400 mm apart are one wall, as thick as the gap (hatched walls count by their outlines). A building outline drawn as one closed line gives the outside walls inside it, and a single line inside it an inside wall. A gap in a wall up to the door width becomes a door.</p>
      <button type="button" class="plan-btn" data-wd="detect" style="font-weight:600"${f ? '' : ' disabled'}>Detect walls on the drawing</button>
      <div class="plan-props-sec">From an outline on the plan</div>
      <p style="font-size:12px;color:var(--text-muted);margin:4px 0">Click a room or outline you have drawn: it is the outside face, and the outside walls go inside it.</p>
      <button type="button" class="plan-btn" data-wd="pick"${f ? '' : ' disabled'} aria-pressed="${escHtml(this.picking)}" style="${this.picking ? 'outline:2px solid var(--accent,#2563eb)' : ''}">${this.picking ? 'Click an outline…' : 'Pick an outline'}</button>
      ${st ? `<div class="plan-props-sec">Found</div>
        <div style="font-size:13px">${kept.length} wall${kept.length === 1 ? '' : 's'} (${ext} outside, ${kept.length - ext} inside)${doors ? ` · ${doors} door${doors === 1 ? '' : 's'}` : ''}${dropped ? ` <span style="color:#9a3412">· ${dropped} dropped</span>` : ''}${st.loose ? ` · ${st.loose} line${st.loose === 1 ? '' : 's'} not used` : ''}</div>
        <div style="display:flex;gap:6px;margin-top:6px" role="group" aria-label="Click mode"><button type="button" class="plan-btn" data-wd="mkeep" aria-pressed="${this.mode === 'keep'}" style="${this.mode === 'keep' ? 'font-weight:600;outline:2px solid var(--accent,#2563eb)' : ''}">Keep</button><button type="button" class="plan-btn" data-wd="msub" aria-pressed="${this.mode === 'subtract'}" style="${this.mode === 'subtract' ? 'font-weight:600;outline:2px solid #c2410c' : ''}">Subtract</button></div>
        <details class="pf-help"><summary style="cursor:pointer;font-size:12px;color:var(--text-muted)">Help: taking out what is not a wall</summary><p style="font-size:12px;color:var(--text-muted);margin:4px 0">Not every pair of lines is a wall: Alt-click a piece to drop it (it turns red; Alt-click again keeps it), or drag a box with Alt held to drop every piece inside it. Shift-click or a Shift-drag keeps. In Subtract mode a click or a drag drops without Alt (for touch). Backspace undoes the last drop or keep.</p></details>
        ${layerRows ? `<div style="font-size:12px;font-weight:600;margin-top:6px">By layer</div><div style="display:grid;grid-template-columns:1fr auto;gap:6px 8px;align-items:center;font-size:12px">${layerRows}</div>` : ''}
        <div style="display:flex;gap:6px;margin-top:8px"><button type="button" class="plan-btn" data-wd="create" style="font-weight:600"${kept.length ? '' : ' disabled'}>Create ${kept.length} walls</button><button type="button" class="plan-btn" data-wd="clear">Clear</button></div>
        <p style="font-size:12px;color:var(--text-muted);margin:4px 0 0">Kept pieces in amber, dropped in red. Rooms already drawn take the walls round them; every other closed space becomes a room. Enter creates, Esc clears.</p>` : ''}
`;
    const sd = el.querySelector('[data-wd-settings]');
    if (sd) sd.addEventListener('toggle', () => { this._setOpen = sd.open; });   // open / folded is remembered
  },
  onPanel(e) {
    const t = e.target.closest('[data-wd]'); if (!t) return false;
    const k = t.dataset.wd, s = this._set();
    if (e.type === 'click') {
      if (k === 'detect') this.detectDrawing();
      else if (k === 'pick') { this.picking = !this.picking; this._changed(); }
      else if (k === 'create') this.create();
      else if (k === 'cset') this.createSet();
      else if (k === 'xset') { this.set = []; this._changed(); }
      else if (k === 'clear') this.clear();
      else if (k === 'mkeep' || k === 'msub') { this.mode = k === 'msub' ? 'subtract' : 'keep'; this._changed(); }
      else if ((k === 'ldrop' || k === 'lkeep') && this.staged) this._setDrop(this.staged.walls.filter(w => (w.layer || '(no layer)') === t.dataset.l), k === 'ldrop');
      else if (k === 'unskip') { s.skipLayers = s.skipLayers.filter(l => l !== t.dataset.l); PlanMarkup.markDirty(); this._changed(); }
      return true;
    }
    if (k === 'lskip') { this._skipNext = this._skipNext || new Set(); if (t.checked) this._skipNext.add(t.dataset.l); else this._skipNext.delete(t.dataset.l); return true; }
    if (e.type !== 'change') return true;
    const mm = (v, lo, hi) => { const x = parseFloat(v); return Number.isFinite(x) ? Math.max(lo, Math.min(hi, x)) / 1000 : null; };
    if (k === 'text') { const v = mm(t.value, 50, 1000); if (v) s.tExt = v; }
    else if (k === 'tint') { const v = mm(t.value, 50, 1000); if (v) s.tInt = v; }
    else if (k === 'door') { const v = parseFloat(t.value); if (Number.isFinite(v)) s.doorMax = Math.max(0.5, Math.min(3, v)); }
    else if (k === 'layers') { this._rd().layers = t.value || PlanRoomDetect.DEFAULT_LAYERS; }
    else if (k === 'minlen') { const v = parseFloat(t.value); if (Number.isFinite(v)) s.minWallLen = Math.max(0, Math.min(5, v)); if (this.staged && this.staged.from === 'dxf') { this.review(this.staged, s.minWallLen); this._undo = []; this._changed(); } }
    PlanMarkup.markDirty();
    return true;
  },

  drawStaged(ctx, zoom) {
    const st = this.staged, f = PlanEngine.factor(); if (!st || !f) return;
    ctx.save();
    ctx.lineWidth = 1 / zoom;
    for (const w of st.walls) {
      const ax = w.a.x / f, ay = w.a.y / f, bx = w.b.x / f, by = w.b.y / f, L = Math.hypot(bx - ax, by - ay); if (L < 1e-9) continue;
      const h = Math.max(w.t / 2 / f, 2 / zoom), px = -(by - ay) / L * h, py = (bx - ax) / L * h;
      ctx.fillStyle = w.drop ? 'rgba(254,202,202,0.7)' : 'rgba(245,158,11,0.55)'; ctx.strokeStyle = w.drop ? '#dc2626' : '#b45309';
      ctx.setLineDash(w.drop ? [5 / zoom, 3 / zoom] : []);
      ctx.beginPath(); ctx.moveTo(ax + px, ay + py); ctx.lineTo(bx + px, by + py); ctx.lineTo(bx - px, by - py); ctx.lineTo(ax - px, ay - py); ctx.closePath(); ctx.fill(); ctx.stroke();
    }
    ctx.setLineDash([]);
    const B = this._box;
    if (B) {
      ctx.fillStyle = B.drop ? 'rgba(220,38,38,0.06)' : 'rgba(37,99,235,0.06)'; ctx.strokeStyle = B.drop ? '#dc2626' : '#2563eb'; ctx.lineWidth = 1.5 / zoom; ctx.setLineDash([6 / zoom, 4 / zoom]);
      ctx.fillRect(Math.min(B.x0, B.x1), Math.min(B.y0, B.y1), Math.abs(B.x1 - B.x0), Math.abs(B.y1 - B.y0));
      ctx.strokeRect(Math.min(B.x0, B.x1), Math.min(B.y0, B.y1), Math.abs(B.x1 - B.x0), Math.abs(B.y1 - B.y0)); ctx.setLineDash([]);
    }
    ctx.fillStyle = '#ffffff'; ctx.strokeStyle = '#b45309';
    for (const d of this.keptDoors(st)) { ctx.beginPath(); ctx.arc(d.x / f, d.y / f, 5 / zoom, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); }
    ctx.restore();
  },
});

if (typeof PlanTools !== 'undefined') PlanTools.register({
  id: 'walldetect', cursor: 'default',
  onActivate() { PlanWallDetect.picking = false; if (typeof PlanMarkup !== 'undefined') PlanMarkup.refreshProps(); },
  onDeactivate() { PlanWallDetect.staged = null; PlanWallDetect.picking = false; setTimeout(() => PlanMarkup.refreshProps(), 0); },
  cancel() { PlanWallDetect.clear(); },
  onMove(pt) {
    const D = PlanWallDetect;
    if (D._box) { D._box.x1 = pt.x; D._box.y1 = pt.y; PlanEngine.requestDraw({ fg: true }); return; }
    if (D.picking) PlanEngine.fg.style.cursor = PlanEngine.findRoomAt(pt) ? 'pointer' : 'crosshair';
  },
  onUp() {
    const D = PlanWallDetect, B = D._box, f = PlanEngine.factor(); D._box = null;
    if (!B || !D.staged || !f) return;
    if (Math.abs(B.x1 - B.x0) + Math.abs(B.y1 - B.y0) < 4 / PlanEngine.view.zoom) { PlanEngine.requestDraw({ fg: true }); return; }
    D._setDrop(D.inBox(D.staged.walls, { x0: B.x0 * f, y0: B.y0 * f, x1: B.x1 * f, y1: B.y1 * f }), B.drop);
    PlanEngine.requestDraw({ fg: true });
  },
  onDown(pt, e) {
    const D = PlanWallDetect, f = PlanEngine.factor();
    if (!D.picking && D.staged && f) {                                 // reviewing: drop / keep pieces
      const z = PlanEngine.view.zoom, m = { x: pt.x * f, y: pt.y * f };
      const sub = !!(e && e.altKey) || (D.mode === 'subtract' && !(e && e.shiftKey)), keep = !!(e && e.shiftKey);
      const w = D.wallAt(D.staged.walls, m, 6 / z * f);
      if (w) {
        if (e && e.altKey) D._setDrop([w], !w.drop);                    // Alt-click toggles
        else if (keep) D._setDrop([w], false);
        else D._setDrop([w], sub ? true : (D.mode === 'keep' ? false : true));
        return;
      }
      if (sub || keep) D._box = { x0: pt.x, y0: pt.y, x1: pt.x, y1: pt.y, drop: !keep };   // a box from empty space
      return;
    }
    if (!D.picking) return;
    const rm = PlanEngine.findRoomAt(pt);
    if (!rm || (rm.points || []).length < 3 || ['perimeter', 'escape', 'obtrusive'].includes(rm.kind)) { UI.toast('Click inside a room or outline you have drawn.', 'info', 3000); return; }
    PlanWallDetect.fromOutline(rm);
  },
  keyFirst(e) {                                                      // Backspace: undo the last drop / keep (never deletes the selection)
    const D = PlanWallDetect;
    if (e.key === 'Backspace' && D.staged && D._undo.length) { for (const [w, was] of D._undo.pop()) w.drop = was; D._changed(); return true; }
    if (e.key === 'Escape' && (D.staged || D.picking)) { D.clear(); return true; }
    return false;
  },
  onKey(e) {
    if (e.key === 'Enter' && PlanWallDetect.staged) { PlanWallDetect.create(); return true; }
    if (e.key === 'Escape' && (PlanWallDetect.staged || PlanWallDetect.picking)) { PlanWallDetect.clear(); return true; }
    return false;
  },
  drawOverlay(ctx, zoom) { PlanWallDetect.drawStaged(ctx, zoom); },
});

// ─────────────────────────── one Detect: walls first, rooms are their faces ───────────────────────────
// The Space section's *Detect* tool (`detect`). With DXF wall lines: the walls are found (fromLines, reviewed as above)
// and the rooms are the faces those walls close, so rooms and walls always agree; doors come from the gaps. A plain
// click inside a face takes that room and the walls round it; Shift-click faces into a set and Create makes them one
// room with no walls between them (Alt-click takes one out); Detect all makes everything. With only a plan image /
// PDF, Detect room's traced rooms are used (it builds their walls by the same overlap rule).
Object.assign(PlanWallDetect, {
  set: [],               // face keys Shift-clicked into the one-room set
  _scr: null,            // the faces of the kept walls: { key, st, faces: [{ key, pts, room, walls, pieces }] }

  // 'dxf' (wall lines on the visible drawings), 'image' (a visible plan image or PDF) or null
  source() {
    const f = PlanEngine.factor();
    if (f && this._lines(f).lines.length) return 'dxf';
    if ((AppState.planMarkup.plans || []).some(p => p.visible !== false) || (typeof PlanDxfImport !== 'undefined' && PlanDxfImport.list().some(d => !d.hidden))) return 'image';
    return null;
  },
  settingsChanged(k) {
    if (!this.staged || this.staged.from !== 'dxf') return;
    if (k === 'b-minlen') { this.review(this.staged, this._set().minWallLen); this._undo = []; }
    else if (['b-layers', 'b-hatch', 'b-door', 'b-text', 'b-tint', 'b-unskip'].includes(k)) this.detectDrawing();
    this.set = []; this._scr = null;
  },

  /**
   * The faces the kept walls would close, worked out on a copy of the floor's walls (nothing on the plan changes): the
   * existing walls plus the kept found ones, laid with the same overlap rule. Only faces with a new wall and no room yet.
   */
  scratch() {
    const st = this.staged, f = PlanEngine.factor(); if (!st || !f) return null;
    const key = st.walls.map(w => w.drop ? 0 : 1).join('') + '|' + PlanWalls.walls().length + '|' + (AppState.planMarkup.rooms || []).length + '|' + f;
    if (this._scr && this._scr.key === key && this._scr.st === st) return this._scr;
    const pm = AppState.planMarkup, W = pm.walls || [], N = pm.wallNodes || [], FR = PlanWalls._faceRooms, MK = PlanWalls._mapKey, seq = pm._seq;
    pm.walls = W.map(w => Object.assign({}, w, { openings: [] })); pm.wallNodes = N.map(n => Object.assign({}, n));
    const exist = new Set(pm.walls.map(w => w.id)), out = [];
    try {
      for (const w of st.walls) if (!w.drop) PlanWalls.addSegment({ x: w.a.x / f, y: w.a.y / f }, { x: w.b.x / f, y: w.b.y / f }, { t: w.t, kind: w.kind, fin: 0 }, 0.03 / f);
      const byId = new Map(pm.walls.map(w => [w.id, w])), pos = new Map(pm.wallNodes.map(n => [n.id, n]));
      const roomsIn = (pm.rooms || []).filter(r => r.wall && (r.points || []).length >= 3).map(r => PlanWalls._interior(r.points));
      for (const fc of PlanWalls.faces(pm.wallNodes, pm.walls)) {
        if (!fc.walls.some(id => !exist.has(id))) continue;
        if (roomsIn.some(ip => PlanWalls._pip(ip, fc.pts))) continue;
        const r = PlanWalls.offsetPoly(fc.pts, fc.walls.map(id => { const w = byId.get(id); return (w.t / 2 + (w.fin || 0)) / f; }));
        if (!r) continue;
        out.push({ key: fc.walls.slice().sort().join(','), pts: fc.pts, room: r.pts, walls: fc.walls.slice(),
          pieces: fc.walls.map(id => { const w = byId.get(id); return { id, a: { x: pos.get(w.a).x, y: pos.get(w.a).y }, b: { x: pos.get(w.b).x, y: pos.get(w.b).y }, t: w.t, kind: w.kind, old: exist.has(id) }; }) });
      }
    } finally { pm.walls = W; pm.wallNodes = N; PlanWalls._faceRooms = FR; PlanWalls._mapKey = MK; pm._seq = seq; }
    this._scr = { key, st, faces: out };
    this.set = this.set.filter(k => out.some(fc => fc.key === k));
    return this._scr;
  },
  faceAt(pt) {
    const sc = this.scratch(); if (!sc) return null;
    return sc.faces.filter(fc => PlanWalls._pip(pt, fc.pts)).sort((a, b) => PlanSpace._area(a.pts) - PlanSpace._area(b.pts))[0] || null;
  },

  // Make these faces one room: the walls round them (none between them), the doors in those walls, then the room.
  createFaces(faces) {
    const f = PlanEngine.factor(); if (!faces.length || !f) return null;
    const count = new Map();
    for (const fc of faces) for (const id of new Set(fc.walls)) count.set(id, (count.get(id) || 0) + 1);
    const seen = new Set(), pieces = [];
    for (const fc of faces) for (const pc of fc.pieces) { if (seen.has(pc.id) || count.get(pc.id) > 1 || pc.old) continue; seen.add(pc.id); pieces.push(pc); }
    const made = [], tol = 0.03 / f;
    for (const pc of pieces) made.push(...PlanWalls.addSegment(pc.a, pc.b, { t: pc.t, kind: pc.kind, fin: 0 }, tol));
    let doors = 0;
    const ws = new Set(made);
    for (const d of this.keptDoors(this.staged)) {
      const h = PlanWalls.wallAt({ x: d.x / f, y: d.y / f }, 0.05 / f); if (!h || !ws.has(h.wall.id)) continue;
      if ((h.wall.openings || []).length) continue;
      if (PlanWalls.addOpening(h.wall, 'door', h.t * PlanWalls._geo(h.wall).len * f, d.w)) doors++;
    }
    const pm = AppState.planMarkup;
    const rm = { id: AppState.planGenId('pmrm'), name: PlanMarkup.nextCounter('_room', 'Room '), points: faces[0].room.map(p => ({ x: p.x, y: p.y })), color: null, wall: true, source: 'dxf' };
    pm.rooms.push(rm);
    PlanWalls.rebuild({ quiet: true });
    if (!pm.rooms.includes(rm)) return null;
    this.set = []; this._scr = null;
    PlanMarkup.selectOnly(rm.id);
    PlanMarkup.snapshot(); PlanMarkup.markDirty(); PlanMarkup.refreshProps(); PlanEngine.requestDraw({ fg: true });
    const A = PlanEngine._polyArea(rm.points) * f * f;
    UI.toast(`${rm.name}: ${A.toFixed(1)} m²${faces.length > 1 ? ` from ${faces.length} parts` : ''}${made.length ? `, ${made.length} wall${made.length === 1 ? '' : 's'}` : ''}${doors ? `, ${doors} door${doors === 1 ? '' : 's'}` : ''}.`, 'success', 4000);
    return rm;
  },
  createSet() { const sc = this.scratch(); if (!sc) return; this.createFaces(sc.faces.filter(fc => this.set.includes(fc.key))); },

  renderPanel(el) {
    const src = this._src, f = PlanEngine.factor();
    if (src === 'image') {
      el.innerHTML = `<div class="plan-props-title">Detect</div><p style="font-size:12px;color:var(--text-muted);margin:0 0 8px">No DXF wall lines on this floor, so rooms are traced from the plan image (dark lines are walls). Each room gets its walls, shared where rooms face each other.</p><div data-wd-rd></div>`;
      PlanRoomDetect.renderOptions(el.querySelector('[data-wd-rd]'), 'room', true);
      return;
    }
    const st = this.staged, sc = this.scratch();
    const kept = st ? st.walls.filter(w => !w.drop) : [], dropped = st ? st.walls.length - kept.length : 0, doors = st ? this.keptDoors(st).length : 0;
    const nRooms = sc ? sc.faces.length : 0, inSet = sc ? sc.faces.filter(fc => this.set.includes(fc.key)) : [];
    let setArea = f ? inSet.reduce((a, fc) => a + PlanSpace._area(fc.room) * f * f, 0) : 0;
    if (f && inSet.length > 1) {                           // plus the strips of the walls between the parts, which are not made
      const cnt = new Map(); for (const fc of inSet) for (const id of new Set(fc.walls)) cnt.set(id, (cnt.get(id) || 0) + 1);
      const done = new Set();
      for (const fc of inSet) for (const pc of fc.pieces) if (cnt.get(pc.id) > 1 && !done.has(pc.id)) { done.add(pc.id); setArea += Math.hypot(pc.b.x - pc.a.x, pc.b.y - pc.a.y) * f * (pc.t + 2 * 0); }
    }
    const layers = st && st.from === 'dxf' ? this.byLayer(st.walls) : {};
    const layerRows = Object.entries(layers).filter(([, v]) => v.n).map(([k, v]) => `<span>${escHtml(k)} <span style="color:var(--text-muted)">· ${v.dropped} of ${v.n} dropped</span></span>
      <span style="display:flex;gap:4px"><button type="button" class="plan-btn" data-wd="ldrop" data-l="${escHtml(k)}"${v.dropped === v.n ? ' disabled' : ''}>Drop all</button><button type="button" class="plan-btn" data-wd="lkeep" data-l="${escHtml(k)}"${v.dropped ? '' : ' disabled'}>Keep all</button></span>
      ${v.dropped === v.n && k !== '(no layer)' ? `<label style="grid-column:1/-1;display:flex;gap:6px;font-size:12px"><input type="checkbox" data-wd="lskip" data-l="${escHtml(k)}"${this._skipNext && this._skipNext.has(k) ? ' checked' : ''}> Leave ${escHtml(k)} out of the wall layers next time</label>` : ''}`).join('');
    el.innerHTML = `<div class="plan-props-title">Detect</div>
      ${f ? '' : '<p style="color:#b45309;font-size:13px">Calibrate the plan first: walls are found by their real thickness.</p>'}
      ${PlanWalls.buildingCard()}
      ${!src ? '<p style="font-size:13px">Import the architect’s DXF (walls, rooms and doors are found from its wall lines) or a plan image / PDF (rooms are traced from it), then pick Detect again.</p>' : ''}
      ${st ? `<div style="font-size:13px;padding:8px;border:1px solid var(--border-color,#e2e8f0);border-radius:6px;background:var(--panel-bg-2,#f8fafc)">Found <b>${kept.length} wall${kept.length === 1 ? '' : 's'} · ${nRooms} room${nRooms === 1 ? '' : 's'} · ${doors} door${doors === 1 ? '' : 's'}</b>${dropped ? ` <span style="color:#9a3412">· ${dropped} dropped</span>` : ''}</div>
        <p style="font-size:12px;color:var(--text-muted);margin:6px 0">Click inside a room: take just that room and its walls. Shift-click rooms into a set: one room, no walls between them (Alt-click takes one out). Alt-click or Alt-drag a wall: drop it (red dashed); Shift-click keeps it. Backspace undoes.</p>
        ${inSet.length ? `<div style="font-size:13px"><b>Set</b> ${inSet.length} part${inSet.length === 1 ? '' : 's'} → one room${f ? ` · about ${setArea.toFixed(1)} m²` : ''}</div>
          <div style="display:flex;gap:6px;margin:4px 0 8px"><button type="button" class="plan-btn" data-wd="cset" style="font-weight:600">Create room</button><button type="button" class="plan-btn" data-wd="xset">Clear set</button></div>` : ''}
        <div style="display:flex;gap:6px;margin-top:6px" role="group" aria-label="Click on a wall"><button type="button" class="plan-btn" data-wd="mkeep" aria-pressed="${this.mode === 'keep'}" style="${this.mode === 'keep' ? 'font-weight:600;outline:2px solid var(--accent,#2563eb)' : ''}">Keep</button><button type="button" class="plan-btn" data-wd="msub" aria-pressed="${this.mode === 'subtract'}" style="${this.mode === 'subtract' ? 'font-weight:600;outline:2px solid #c2410c' : ''}">Subtract (touch)</button></div>
        ${layerRows ? `<details style="margin-top:6px"><summary style="cursor:pointer;font-size:12px;font-weight:600">By layer</summary><div style="display:grid;grid-template-columns:1fr auto;gap:6px 8px;align-items:center;font-size:12px;margin-top:4px">${layerRows}</div></details>` : ''}
        <div style="display:flex;gap:6px;margin-top:8px"><button type="button" class="plan-btn" data-wd="create" style="font-weight:600"${kept.length ? '' : ' disabled'}>Detect all: ${kept.length} walls, ${nRooms} rooms</button><button type="button" class="plan-btn" data-wd="detect">Find again</button></div>
        <p style="font-size:12px;color:var(--text-muted);margin:4px 0 0">Walls amber, rooms tinted, the set blue. Enter creates the set (or everything), Esc clears.</p>` : (src === 'dxf' ? `<button type="button" class="plan-btn" data-wd="detect" style="font-weight:600"${f ? '' : ' disabled'}>Find walls and rooms</button>` : '')}`;
    PlanWalls._bindCard(el);
  },
  drawFaces(ctx, zoom) {
    const sc = this.scratch(); if (!sc) return;
    ctx.save();
    for (const fc of sc.faces) {
      const on = this.set.includes(fc.key);
      ctx.beginPath(); fc.room.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)); ctx.closePath();
      ctx.fillStyle = on ? 'rgba(37,99,235,0.22)' : 'rgba(56,189,248,0.10)'; ctx.fill();
      ctx.lineWidth = (on ? 2.2 : 1) / zoom; ctx.strokeStyle = on ? '#2563eb' : 'rgba(14,165,233,0.7)'; ctx.stroke();
    }
    const h = this._hoverFace;
    if (h && !this.set.includes(h.key)) { ctx.beginPath(); h.room.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)); ctx.closePath(); ctx.lineWidth = 2 / zoom; ctx.strokeStyle = '#0ea5e9'; ctx.setLineDash([6 / zoom, 4 / zoom]); ctx.stroke(); ctx.setLineDash([]); }
    ctx.restore();
  },
});

if (typeof PlanTools !== 'undefined') PlanTools.register({
  id: 'detect', cursor: 'default',
  _rd() { return PlanTools._tools.roomdetect; },
  onActivate() {
    const D = PlanWallDetect; D.set = []; D._scr = null; D.picking = false; D._hoverFace = null;
    D._src = D.source();
    if (D._src === 'dxf' && !D.staged) D.detectDrawing();
    if (D._src === 'image') this._rd().onActivate();
    if (typeof PlanMarkup !== 'undefined') PlanMarkup.refreshProps();
  },
  onDeactivate() { const D = PlanWallDetect; if (D._src === 'image') this._rd().onDeactivate(); D.staged = null; D.set = []; D._scr = null; D._hoverFace = null; setTimeout(() => PlanMarkup.refreshProps(), 0); },
  cancel() { if (PlanWallDetect._src === 'image') return this._rd().cancel(); PlanWallDetect.clear(); },
  get _draft() { return PlanWallDetect._src === 'image' ? this._rd()._draft : null; },
  onMove(pt, e) {
    const D = PlanWallDetect;
    if (D._src === 'image') return this._rd().onMove(pt, e);
    if (D._box) { D._box.x1 = pt.x; D._box.y1 = pt.y; PlanEngine.requestDraw({ fg: true }); return; }
    const fc = D.staged ? D.faceAt(pt) : null;
    if (fc !== D._hoverFace) { D._hoverFace = fc; PlanEngine.requestDraw({ fg: true }); }
  },
  onUp(pt, e) {
    const D = PlanWallDetect;
    if (D._src === 'image') return this._rd().onUp && this._rd().onUp(pt, e);
    const B = D._box, f = PlanEngine.factor(); D._box = null;
    if (!B || !D.staged || !f) return;
    if (Math.abs(B.x1 - B.x0) + Math.abs(B.y1 - B.y0) < 4 / PlanEngine.view.zoom) { PlanEngine.requestDraw({ fg: true }); return; }
    D._setDrop(D.inBox(D.staged.walls, { x0: B.x0 * f, y0: B.y0 * f, x1: B.x1 * f, y1: B.y1 * f }), B.drop);
  },
  onDown(pt, e) {
    const D = PlanWallDetect, f = PlanEngine.factor();
    if (D._src === 'image') return this._rd().onDown(pt, e);
    if (!D.staged || !f) return;
    const z = PlanEngine.view.zoom, m = { x: pt.x * f, y: pt.y * f }, alt = !!(e && e.altKey), shift = !!(e && e.shiftKey);
    const w = D.wallAt(D.staged.walls, m, 6 / z * f);
    if (w) {                                                   // on a found wall: drop / keep it
      if (alt) D._setDrop([w], !w.drop);
      else if (shift) D._setDrop([w], false);
      else D._setDrop([w], D.mode === 'subtract');
      return;
    }
    const fc = D.faceAt(pt);
    if (fc) {                                                  // inside a room: take it, or add it to / take it out of the set
      if (alt) { D.set = D.set.filter(k => k !== fc.key); D._changed(); return; }
      if (shift) { if (D.set.includes(fc.key)) D.set = D.set.filter(k => k !== fc.key); else D.set.push(fc.key); D._changed(); return; }
      if (D.mode === 'subtract') return;
      D.createFaces([fc]);
      return;
    }
    if (alt || shift || D.mode === 'subtract') D._box = { x0: pt.x, y0: pt.y, x1: pt.x, y1: pt.y, drop: !shift };   // a box from empty space
  },
  keyFirst(e) {
    const D = PlanWallDetect;
    if (D._src === 'image') return this._rd().keyFirst(e);
    if (e.key === 'Backspace' && D.staged && D._undo.length) { for (const [w, was] of D._undo.pop()) w.drop = was; D._scr = null; D._changed(); return true; }
    if (e.key === 'Escape' && D.set.length) { D.set = []; D._changed(); return true; }
    if (e.key === 'Escape' && D.staged) { D.clear(); return true; }
    return false;
  },
  onKey(e) {
    const D = PlanWallDetect;
    if (D._src === 'image') return this._rd().onKey(e);
    if (e.key === 'Enter' && D.set.length) { D.createSet(); return true; }
    if (e.key === 'Enter' && D.staged) { D.create(); return true; }
    if (e.key === 'Escape') { if (D.staged) { D.clear(); return true; } PlanTools.set('select'); return true; }
    return false;
  },
  drawOverlay(ctx, zoom) {
    const D = PlanWallDetect;
    if (D._src === 'image') return this._rd().drawOverlay(ctx, zoom);
    D.drawFaces(ctx, zoom); D.drawStaged(ctx, zoom);
  },
});

if (typeof module !== 'undefined' && module.exports) module.exports = PlanWallDetect;
