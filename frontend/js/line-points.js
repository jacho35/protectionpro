/* Survey point lists (CSV): reading the file, and a ground surface through the points.
 *
 * South African surveyors send one point per line: number, code, Y, X, level, in
 * varying column order. On the Lo system Y grows to the west and X to the south, so
 * the points are turned half a circle to put north at the top of the map; typed
 * coordinates stay as they are in the file. The surface is a Delaunay triangulation:
 * it knows no break lines. `line-terrain.js` shows the map and cuts the profile. */
const LinePoints = {
  MAX: 50000,          // points
  FAR: 60,             // a triangle with a longer side (m) is an estimate, not a survey
  ODD: 1,              // m above or below every neighbour

  // ── File ────────────────────────────────────────────────────────────
  read(text) {
    const src = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/).filter(s => s.trim()), some = src.slice(0, 200), many = (c) => some.filter(s => s.includes(c)).length > some.length * 0.8;
    const sep = many('\t') ? '\t' : many(';') ? ';' : many(',') ? ',' : null, rows = src.map(s => (sep ? s.split(sep) : s.trim().split(/\s+/)).map(c => c.trim().replace(/^"|"$/g, '').trim()));
    const num = (s) => { const t = sep === ',' ? s : (s || '').replace(',', '.'); return /^[-+]?(\d+\.?\d*|\.\d+)$/.test(t || '') ? Number(t) : null; };
    const n = rows.reduce((m, r) => Math.max(m, r.length), 0), cols = [];
    for (let c = 0; c < n; c++) {
      const cells = rows.map(r => r[c] || ''), v = cells.map(num).filter(x => x !== null), s = [...v].sort((a, b) => a - b);
      cols.push({ num: v.length >= rows.length * 0.8, whole: v.every(Number.isInteger), mid: s.length ? s[s.length >> 1] : null, cells, sample: cells.find((x, i) => i && x) || cells[0] });
    }
    return { rows, cols, num, pick: this.guess(cols) };
  },

  // Which columns hold Y, X, level and code. The Lo X (or a UTM northing) is in the millions.
  guess(cols) {
    const ok = (c) => c >= 0 && c < cols.length && cols[c].num, big = cols.findIndex(c => c.num && Math.abs(c.mid) > 1e6);
    let y = -1, x = -1;
    if (big >= 0) { x = big; y = ok(big - 1) && !(cols[big - 1].whole && ok(big + 1) && ok(big + 2)) ? big - 1 : ok(big + 1) ? big + 1 : -1; }
    else { const a = cols.findIndex((c, i) => ok(i) && ok(i + 1) && ok(i + 2) && !(c.whole && ok(i + 3))); if (a >= 0) { y = a; x = a + 1; } }
    const z = y < 0 ? -1 : [Math.max(x, y) + 1, ...cols.keys()].find(c => ok(c) && c !== x && c !== y && (c > Math.max(x, y) || !cols[c].whole)) ?? -1;
    let code = -1, most = 1;
    cols.forEach((c, i) => {
      if (c.num || i === x || i === y || i === z) return;
      const raw = new Set(c.cells).size, kinds = new Set(c.cells.map(this.kind)).size;
      if (raw < c.cells.length * 0.6 && kinds > most) { most = kinds; code = i; }
    });
    return { y, x, z, code };
  },

  // "WB3", "wb1 +" and "WB" are one kind of point.
  kind(s) {
    const t = String(s || '').trim().toUpperCase();
    if (!t) return '(no code)';
    return /^\d/.test(t) ? t : t.split(/\s+/)[0].replace(/[\d.]+$/, '') || t;
  },

  // Same shape as the DXF terrain. `sign` -1: Lo coordinates, turned to north up.
  terrain(f, { y, x, z, code }) {
    if ([y, x, z].some(c => !(c >= 0)) || new Set([y, x, z]).size < 3) return { error: 'Choose three different columns for Y, X and level.' };
    const pts = [];
    let bad = 0;
    for (const r of f.rows) {
      const p = [f.num(r[y]), f.num(r[x]), f.num(r[z])];
      if (p.some(v => v === null)) { bad++; continue; }
      pts.push([...p, code >= 0 ? this.kind(r[code]) : '(all points)', r[0]]);
    }
    if (pts.length < 3) return { error: 'Fewer than three points have Y, X and a level. Check the columns.' };
    if (pts.length > this.MAX) return { error: `The list has ${pts.length} points; ${this.MAX} is the most. Ask for a strip along the line.` };
    const mid = (k) => [...pts].map(p => p[k]).sort((a, b) => a - b), xs = mid(0), ys = mid(1), zs = mid(2), m = xs.length >> 1;
    if (Math.abs(xs[m]) <= 180 && Math.abs(ys[m]) <= 180 && xs[xs.length - 1] - xs[0] < 2 && ys[ys.length - 1] - ys[0] < 2 && pts.length > 5) return { error: 'These look like degrees. The list must have Y and X in metres (for example the Lo system).' };
    // a level of exactly 0 in a survey that lies elsewhere is a missing level
    const none = Math.abs(zs[m]) > 5 && (zs[0] > 5 || zs.filter(v => v !== 0)[0] > 5), kept = none ? pts.filter(p => p[2] !== 0) : pts;
    const sign = ys[m] > 2e6 && ys[m] < 4.3e6 ? -1 : 1, q = (a, p) => a[Math.min(a.length - 1, Math.floor(a.length * p))];
    const ox = Math.floor(sign * xs[m]), oy = Math.floor(sign * ys[m]), layers = [], index = new Map();
    const spots = kept.map(([a, b, c, k, id]) => {
      if (!index.has(k)) { index.set(k, layers.length); layers.push({ name: k, lines: 0, spots: 0, zmin: c, zmax: c, flat: false }); }
      const i = index.get(k), l = layers[i]; l.spots++; l.zmin = Math.min(l.zmin, c); l.zmax = Math.max(l.zmax, c);
      return [i, sign * a - ox, sign * b - oy, c, id];
    });
    const order = layers.map((_, i) => i).sort((a, b) => layers[b].spots - layers[a].spots), rank = new Map(order.map((o, i) => [o, i]));
    for (const s of spots) s[0] = rank.get(s[0]);
    const ex = [sign * q(xs, 0.01) - ox, sign * q(xs, 0.99) - ox], ey = [sign * q(ys, 0.01) - oy, sign * q(ys, 0.99) - oy];   // far beacons do not set the scale
    return { units: { m: 1, name: 'm' }, origin: [ox, oy], sign, bbox: [Math.min(...ex), Math.min(...ey), Math.max(...ex), Math.max(...ey)], layers: order.map(i => layers[i]), lines: [], spots, bad, noLevel: pts.length - kept.length };
  },

  // A list of points measured all over a site, not in order along one line.
  isSurvey(text) {
    const f = this.read(text), p = f.pick;
    if (f.rows.length < 20 || p.y < 0 || p.z < 0) return false;
    const v = f.rows.map(r => [f.num(r[p.y]), f.num(r[p.x])]).filter(q => q[0] !== null && q[1] !== null);
    let L = 0;
    for (let i = 1; i < v.length; i++) L += Math.hypot(v[i][0] - v[i - 1][0], v[i][1] - v[i - 1][1]);
    const w = (k) => v.reduce((m, q) => Math.max(m, q[k]), -Infinity) - v.reduce((m, q) => Math.min(m, q[k]), Infinity);
    return L > 3 * Math.hypot(w(0), w(1));
  },

  // ── Surface ─────────────────────────────────────────────────────────
  // points [[x, y, z, tag], …] in metres. Sweep from left to right, then flip edges until Delaunay.
  tin(points) {
    const seen = new Map();
    let clash = 0;
    for (const [x, y, z, tag] of points) {        // whole millimetres: the side test is then exact
      const X = Math.round(x * 1000), Y = Math.round(y * 1000), k = `${X},${Y}`, o = seen.get(k);
      if (!o) seen.set(k, [X, Y, z, tag]); else { if (Math.abs(o[2] - z) > 0.05) clash++; if (z > o[2]) { o[2] = z; o[3] = tag; } }
    }
    const p = [...seen.values()].sort((a, b) => a[0] - b[0] || a[1] - b[1]), n = p.length, apex = new Map(), key = (a, b) => a * n + b;
    const side = (a, b, c) => (p[b][0] - p[a][0]) * (p[c][1] - p[a][1]) - (p[b][1] - p[a][1]) * (p[c][0] - p[a][0]);
    const add = (a, b, c) => { apex.set(key(a, b), c); apex.set(key(b, c), a); apex.set(key(c, a), b); };
    const inside = (a, b, c, d) => {               // d inside the circle through a, b, c
      const v = [a, b, c].map(i => [(p[i][0] - p[d][0]) / 1000, (p[i][1] - p[d][1]) / 1000]), s = v.map(([x, y]) => x * x + y * y);
      const t = [s[0] * (v[1][0] * v[2][1] - v[2][0] * v[1][1]), s[1] * (v[2][0] * v[0][1] - v[0][0] * v[2][1]), s[2] * (v[0][0] * v[1][1] - v[1][0] * v[0][1])];
      return t[0] + t[1] + t[2] > 1e-9 * (Math.abs(t[0]) + Math.abs(t[1]) + Math.abs(t[2]));
    };
    const settle = (todo) => {
      while (todo.length) {
        const [a, b] = todo.pop(), c = apex.get(key(a, b)), d = apex.get(key(b, a));
        if (c === undefined || d === undefined || !inside(a, b, c, d) || side(c, a, d) <= 0 || side(d, b, c) <= 0) continue;
        apex.delete(key(a, b)); apex.delete(key(b, a)); add(c, a, d); add(d, b, c);
        todo.push([c, a], [a, d], [d, b], [b, c]);
      }
    };
    let k = 2;
    while (k < n && side(0, 1, k) === 0) k++;
    if (k >= n) return { tris: [], edges: [], p: [], clash };
    const next = new Int32Array(n), prev = new Int32Array(n), link = (a, b) => { next[a] = b; prev[b] = a; };
    const left = side(0, 1, k) > 0;
    for (let i = 0; i + 1 < k; i++) if (left) { add(i, i + 1, k); link(i, i + 1); } else { add(i + 1, i, k); link(i + 1, i); }
    if (left) { link(k - 1, k); link(k, 0); } else { link(0, k); link(k, k - 1); }
    settle([...Array(k - 1).keys()].map(i => [i, k]));
    for (let i = k + 1; i < n; i++) {
      const todo = [];
      let f = i - 1, b = i - 1;
      while (side(f, next[f], i) < 0) { add(next[f], f, i); todo.push([next[f], f]); f = next[f]; }
      while (side(prev[b], b, i) < 0) { add(b, prev[b], i); todo.push([b, prev[b]]); b = prev[b]; }
      link(b, i); link(i, f); settle(todo);
    }
    for (const q of p) { q[0] /= 1000; q[1] /= 1000; }
    const tris = [], edges = [];
    for (const [e, c] of apex) {
      const a = Math.floor(e / n), b = e % n;
      if (a < b && a < c) tris.push([a, b, c]);
      if (a < b || !apex.has(key(b, a))) edges.push([a, b]);
    }
    return { p, tris, edges, clash };
  },

  // The triangle at a place: level, longest side and corners. Null outside the survey.
  at(t, x, y) {
    for (const q of t.tris) {
      const [a, b, c] = q.map(i => t.p[i]);
      if ((x < a[0] && x < b[0] && x < c[0]) || (x > a[0] && x > b[0] && x > c[0]) || (y < a[1] && y < b[1] && y < c[1]) || (y > a[1] && y > b[1] && y > c[1])) continue;
      const D = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]), u = ((x - a[0]) * (c[1] - a[1]) - (y - a[1]) * (c[0] - a[0])) / D, v = ((b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0])) / D;
      if (u < -1e-9 || v < -1e-9 || u + v > 1 + 1e-9) continue;
      const w = (m, n) => Math.hypot(m[0] - n[0], m[1] - n[1]);
      return { z: a[2] + u * (b[2] - a[2]) + v * (c[2] - a[2]), side: Math.max(w(a, b), w(b, c), w(c, a)), q };
    }
    return null;
  },

  // Points well above or below every neighbour within 30 m: wall tops, inverts, wires, typing errors.
  odd(t) {
    const lo = new Array(t.p.length).fill(Infinity), hi = new Array(t.p.length).fill(-Infinity), cnt = new Array(t.p.length).fill(0), out = new Map();
    for (const [a, b] of t.edges) {
      if (Math.hypot(t.p[a][0] - t.p[b][0], t.p[a][1] - t.p[b][1]) > 30) continue;
      for (const [i, j] of [[a, b], [b, a]]) { lo[i] = Math.min(lo[i], t.p[j][2]); hi[i] = Math.max(hi[i], t.p[j][2]); cnt[i]++; }
    }
    t.p.forEach((q, i) => { if (cnt[i] < 3) return; if (q[2] > hi[i] + this.ODD) out.set(i, q[2] - hi[i]); else if (q[2] < lo[i] - this.ODD) out.set(i, q[2] - lo[i]); });
    return out;
  },

  // Everything line-terrain.js needs to cut a profile through the ticked points.
  surface(spots, use, dropOdd) {
    let pts = spots.filter(s => use.has(s[0])).map(s => [s[1], s[2], s[3], s]), t = this.tin(pts), odd = this.odd(t);
    if (dropOdd && odd.size) { const out = new Set([...odd.keys()].map(i => t.p[i][3])); pts = pts.filter(q => !out.has(q[3])); t = this.tin(pts); odd = new Map(); }
    return { ...t, odd, lines: t.edges.map(([a, b]) => [0, [...t.p[a].slice(0, 3), ...t.p[b].slice(0, 3)]]) };
  },
};
if (typeof module !== 'undefined' && module.exports) module.exports = LinePoints;
