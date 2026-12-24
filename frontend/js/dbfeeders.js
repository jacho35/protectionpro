/* ProtectionPro — Sub-board feeders drawn on the single line.
 *
 * A board's 'out' port wired through a breaker / fuse and a cable into another
 * board's 'in' port is a sub-board feeder. The Plan sync has always written
 * such a feeder into the parent's schedule as a "Feeder to Sub-board" way
 * (`type: 'feeder_db'`, `feedsDbId`); a feeder drawn by hand on the SLD never
 * got one, so the parent schedule, its single line, GA, BOQ and circuit check
 * did not know the board fed anything.
 *
 * syncBoard() walks the SLD from the board's 'out' port and keeps one feeder
 * way per sub-board reached, linked to the drawn parts by `way.sld`:
 *   { device: <cb/fuse id> | null, cable: <cable id> | null }
 * The drawn parts are the one record. pull (syncBoard) copies their rating,
 * curve, cable and length onto the way; push (pushBoard, run by the schedule's
 * commit) writes a rating / curve / length typed in the schedule back onto
 * the part, where the part can take it (a library breaker or a cable size is
 * changed on the SLD). A linked way whose feed is no longer drawn is removed;
 * the way number, section, ECC and description typed in the schedule stay.
 */

const DBFeeders = {
  // Parts a feeder passes through between the two boards.
  _PASS: new Set(['cb', 'fuse', 'switch', 'cable', 'ct', 'pt', 'surge_arrester', 'bus_duct']),

  _adj() {
    const adj = new Map();
    const add = (a, b, localPort, farPort) => {
      if (!adj.has(a)) adj.set(a, []);
      adj.get(a).push({ id: b, localPort, farPort });
    };
    for (const w of Components.topologyWires()) {
      add(w.fromComponent, w.toComponent, w.fromPort, w.toPort);
      add(w.toComponent, w.fromComponent, w.toPort, w.fromPort);
    }
    return adj;
  },

  // Sub-boards fed from `board`'s out port: [{ target, path: [parts board → target] }].
  // A bus is passed only when it is the board's own outgoing bus (Plan sync).
  feeds(board, adj) {
    if (!board || board.type !== 'distribution_board') return [];
    adj = adj || this._adj();
    const out = [];
    const prev = new Map();
    const seen = new Set([board.id]);
    const queue = [];
    for (const n of adj.get(board.id) || []) {
      if (n.localPort !== 'out' || seen.has(n.id)) continue;
      prev.set(n.id, board.id); queue.push(n);
    }
    while (queue.length) {
      const n = queue.shift();
      if (seen.has(n.id)) continue;
      seen.add(n.id);
      const c = AppState.components.get(n.id);
      if (!c) continue;
      if (c.type === 'distribution_board') {
        if (n.farPort !== 'in') continue;          // a board met at its out port is not fed from here
        const path = [];
        for (let id = prev.get(c.id); id && id !== board.id; id = prev.get(id)) path.unshift(AppState.components.get(id));
        out.push({ target: c, path: path.filter(Boolean) });
        continue;
      }
      const ownBus = c.type === 'bus' && c.busOwner === board.id;
      if (!this._PASS.has(c.type) && !ownBus) continue;
      if (Components.isOpenSwitching && Components.isOpenSwitching(c)) continue;
      for (const m of adj.get(c.id) || []) {
        if (seen.has(m.id)) continue;
        if (!prev.has(m.id)) prev.set(m.id, c.id);
        queue.push(m);
      }
    }
    return out;
  },

  // The board (and its feeder way) that feeds `boardId`, or null.
  parentOf(boardId) {
    for (const p of AppState.components.values()) {
      if (p.type !== 'distribution_board' || p.id === boardId) continue;
      const way = (p.props.circuits || []).find(w => w.type === 'feeder_db' && w.feedsDbId === boardId);
      if (way) return { board: p, way };
    }
    return null;
  },

  // The library breaker a drawn CB is, as a schedule device ref ('' = generic).
  _deviceRef(dev) {
    const std = dev && dev.type === 'cb' ? dev.props.standard_type : null;
    if (!std || typeof DbCoord === 'undefined' || !DbCoord.deviceById) return '';
    return DbCoord.deviceById('cb:' + std) ? 'cb:' + std : '';
  },

  // A drawn breaker the schedule may re-rate: a plain one, not a library or
  // trip-unit breaker (those are set in the SLD properties).
  deviceEditable(dev) {
    if (!dev) return true;
    if (dev.type === 'fuse') return !dev.props.standard_type;
    return !dev.props.standard_type && !dev.props.trip_unit;
  },

  _cableEntry(cab) {
    const p = cab.props || {};
    return p.standard_type ? (CableLib.byId(p.standard_type) || CableLib.byName(p.standard_type)) : null;
  },

  // 'R' / 'W' / 'B' for a single-phase board (an apartment), else ''.
  supplyPhase(board) {
    const p = board && board.type === 'distribution_board' ? String(board.props.supply_phase || '') : '';
    return ['R', 'W', 'B'].includes(p) ? p : '';
  },

  // The poles and phase of the way that feeds `sub`. L + N on a two-pole breaker stays as typed.
  feederPoles(sub, way) {
    const p = this.supplyPhase(sub);
    return p ? { poles: way && way.poles === '2P' ? '2P' : '1P', phase: p } : { poles: '3P', phase: 'RWB' };
  },

  // A single-phase board: its single-phase ways, and the boards it feeds, are on its own phase. Three-phase and
  // line-to-line ways are left as typed; the circuit check reports them. Returns true when something changed.
  applySupply(board) {
    const p = this.supplyPhase(board);
    if (!p) return false;
    let any = false;
    for (const w of board.props.circuits || []) {
      const sub = w.type === 'feeder_db' && w.feedsDbId ? AppState.components.get(w.feedsDbId) : null;
      if (sub && sub.id !== board.id && sub.type === 'distribution_board' && sub.props.supply_phase !== p) { sub.props.supply_phase = p; any = true; }
      if (!sub && (wayIs3(w) || wayIsLL(w))) continue;
      if (w.phase !== p) { w.phase = p; any = true; }
      if (sub && wayIs3(w)) { w.poles = '1P'; any = true; }
    }
    return any;
  },

  // SANS 10142-1 Annex C, C.3 b: factor for n housing units per phase (twin of backend/analysis/housing.py).
  ANNEX_C: [[1, 1], [2, .72], [3, .62], [4, .57], [5, .53], [6, .5], [7, .48], [8, .47], [9, .46], [10, .45], [15, .42], [20, .4], [30, .38], [40, .37], [50, .36], [100, .34]],
  annexC(n) {
    if (n <= 1) return 1;
    const t = this.ANNEX_C;
    for (let i = 1; i < t.length; i++) if (n <= t[i][0]) return t[i - 1][1] + (t[i][1] - t[i - 1][1]) * (n - t[i - 1][0]) / (t[i][0] - t[i - 1][0]);
    return t[t.length - 1][1];
  },
  _isUnit: (b) => b.props.housing_unit === 'yes',
  // The factor is on for `board`: set on it, or on a board above it.
  _grouped(board) {
    const seen = new Set();
    for (let b = board; b && !seen.has(b.id);) {
      seen.add(b.id);
      if (b.props.housing_diversity === 'annex_c') return true;
      const up = this.parentOf(b.id); b = up && up.board;
    }
    return false;
  },

  // Demand the feeder carries: the sub-board's own diversified demand plus
  // whatever it feeds on in turn (its own feeder ways), cycle-guarded.
  // With a single-phase board in it, the current is that of the most loaded phase. Housing units take the Annex C
  // factor for their number per phase when a board above asks for it.
  _downstream(sub) {
    const units = [], other = { kva: 0, R: 0, W: 0, B: 0 }, seen = new Set();
    let single = false;
    const add = (o, kva, ph) => { o.kva += kva; if (ph) o[ph] += kva; else for (const p of ['R', 'W', 'B']) o[p] += kva / 3; };
    const own = (b) => {
      // A board whose schedule was never committed has stale derived props: read its ways directly (without writing anything).
      if (Array.isArray(b.props.circuits) && b.props.circuits.length && typeof DBDrawing !== 'undefined') return DBDrawing._totals(b).demandKva;
      return (Number(b.props.rated_kva) || 0) * demandFactorOr1(b.props.demand_factor);
    };
    const walk = (b, into, phase) => {
      seen.add(b.id);
      const ph = this.supplyPhase(b) || phase;
      if (ph) single = true;
      if (into === other && this._isUnit(b)) { into = { kva: 0, R: 0, W: 0, B: 0, ph }; units.push(into); }
      add(into, own(b), ph);
      for (const w of b.props.circuits || []) {
        if (w.type !== 'feeder_db' || !w.feedsDbId || seen.has(w.feedsDbId)) continue;
        const child = AppState.components.get(w.feedsDbId);
        if (child && child.type === 'distribution_board') walk(child, into, ph);
      }
    };
    walk(sub, other, '');
    const n = { R: 0, W: 0, B: 0 };
    for (const u of units) for (const p of u.ph ? [u.ph] : ['R', 'W', 'B']) n[p]++;
    const on = units.length > 1 && this._grouped(sub);
    const sum = { ...other };
    for (const u of units) {
      const k = !on ? 1 : u.ph ? this.annexC(n[u.ph]) : (this.annexC(n.R) + this.annexC(n.W) + this.annexC(n.B)) / 3;
      for (const q of ['kva', 'R', 'W', 'B']) sum[q] += u[q] * k;
    }
    const v = (Number(sub.props.voltage_kv) || 0.4) * 1000;
    const a = single ? Math.max(sum.R, sum.W, sum.B) * 1000 / (v / Math.sqrt(3)) : (sum.kva * 1000) / (Math.sqrt(3) * v);
    const out = { kva: +sum.kva.toFixed(2), a: +a.toFixed(1) };
    if (single) out.phase = { R: +sum.R.toFixed(2), W: +sum.W.toFixed(2), B: +sum.B.toFixed(2) };
    if (on) out.units = units.length;
    return out;
  },

  _set(obj, key, val, changed) {
    if (val === undefined) return;
    if (JSON.stringify(obj[key]) !== JSON.stringify(val)) { obj[key] = val; changed.v = true; }
  },

  // Pull the SLD into one board's schedule. Returns true when a way changed.
  syncBoard(board, adj) {
    if (!board || board.type !== 'distribution_board') return false;
    if (!Array.isArray(board.props.circuits)) board.props.circuits = [];
    const circuits = board.props.circuits;
    const changed = { v: this.applySupply(board) };
    const found = this.feeds(board, adj);
    const keep = new Set();

    for (const { target, path } of found) {
      const dev = path.find(c => c.type === 'cb' || c.type === 'fuse') || null;
      const cables = path.filter(c => c.type === 'cable');
      let way = circuits.find(w => w.type === 'feeder_db' && w.feedsDbId === target.id);
      if (!way) {
        way = DBSchedule.newWay(circuits.length, {
          type: 'feeder_db', ...this.feederPoles(target), breaker_a: 63, curve: 'C',
          cable_mm2: 25, ecc_mm2: null, cable_m: 0, feedsDbId: target.id,
        });
        // After the last numbered way.
        const nums = circuits.map(w => parseInt(w.way, 10)).filter(n => !isNaN(n));
        way.way = String(nums.length ? Math.max(...nums) + 1 : circuits.length + 1);
        circuits.push(way);
        changed.v = true;
      }
      keep.add(way.id);
      const name = target.props.name || 'Sub-board';
      if (!String(way.description || '').trim() || /^Feeder to /.test(way.description)) this._set(way, 'description', 'Feeder to ' + name, changed);
      this._set(way, 'sld', { device: dev ? dev.id : null, cable: cables.length ? cables[0].id : null }, changed);
      const fp = this.feederPoles(target, way);
      this._set(way, 'poles', fp.poles, changed);
      this._set(way, 'phase', fp.phase, changed);
      if (dev) {
        const a = Components._deviceRatingA(dev);
        if (a) this._set(way, 'breaker_a', a, changed);
        if (dev.type === 'cb' && dev.props.cb_type === 'mcb' && dev.props.mcb_curve) this._set(way, 'curve', dev.props.mcb_curve, changed);
        this._set(way, 'device', this._deviceRef(dev), changed);
      }
      if (cables.length) {
        const lib = this._cableEntry(cables[0]);
        const mm2 = lib ? lib.size_mm2 : Number(cables[0].props.size_mm2) || null;
        if (mm2) this._set(way, 'cable_mm2', mm2, changed);
        if (lib) { this._set(way, 'cable', lib.name, changed); this._set(way, 'conductor', lib.conductor || 'Cu', changed); }
        const m = cables.reduce((n, c) => n + (Number(c.props.length_km) || 0) * 1000, 0);
        this._set(way, 'cable_m', +m.toFixed(2), changed);
      }
      const d = this._downstream(target);
      this._set(way, 'downstream_kva', d.kva, changed);
      this._set(way, 'downstream_a', d.a, changed);
      if (d.phase || way.downstream_phase) this._set(way, 'downstream_phase', d.phase || null, changed);
    }

    // A linked way whose feed is no longer drawn goes with it.
    const before = circuits.length;
    board.props.circuits = circuits.filter(w => !(w.type === 'feeder_db' && w.sld && !keep.has(w.id)));
    if (board.props.circuits.length !== before) changed.v = true;
    return changed.v;
  },

  // Every board. Marks the project dirty only when something changed.
  syncAll() {
    if (typeof Components === 'undefined' || typeof DBSchedule === 'undefined') return false;
    const adj = this._adj();
    let any = false;
    // Again while anything moved: a board synced before the boards below it
    // reads their feeder demand on the next pass.
    for (let pass = 0; pass < 4; pass++) {
      let moved = false;
      for (const c of AppState.components.values()) {
        if (c.type === 'distribution_board' && this.syncBoard(c, adj)) moved = true;
      }
      if (!moved) break;
      any = true;
    }
    if (any) AppState.dirty = true;
    return any;
  },

  // Push a board's linked ways back onto their SLD parts. Returns true when a
  // part changed.
  pushBoard(board) {
    let any = false;
    for (const w of (board && board.props.circuits) || []) {
      if (w.type !== 'feeder_db' || !w.sld) continue;
      const dev = w.sld.device ? AppState.components.get(w.sld.device) : null;
      const a = Number(w.breaker_a) || 0;
      if (dev && this.deviceEditable(dev) && a > 0 && Components._deviceRatingA(dev) !== a) {
        dev.props.rated_current_a = a;
        if (dev.type === 'cb') dev.props.trip_rating_a = a;
        any = true;
      }
      if (dev && dev.type === 'cb' && dev.props.cb_type === 'mcb' && this.deviceEditable(dev)
          && ['B', 'C', 'D'].includes(w.curve) && dev.props.mcb_curve !== w.curve) {
        dev.props.mcb_curve = w.curve; any = true;
      }
      const cab = w.sld.cable ? AppState.components.get(w.sld.cable) : null;
      const m = Number(w.cable_m);
      if (cab && m > 0 && Math.abs((Number(cab.props.length_km) || 0) * 1000 - m) > 0.005) {
        cab.props.length_km = m / 1000; any = true;
      }
    }
    return any;
  },

  // Why a linked way's field cannot be typed in the schedule ('' = it can).
  lockReason(way, key) {
    if (!way || way.type !== 'feeder_db' || !way.sld) return '';
    const dev = way.sld.device ? AppState.components.get(way.sld.device) : null;
    const cab = way.sld.cable ? AppState.components.get(way.sld.cable) : null;
    const nm = (c) => c.props.name || c.id;
    if (key === 'poles' || key === 'phase') return wayIs3(way) ? 'Follows the sub-board: a three-phase supply. Change Supply on the sub-board.' : 'Follows the sub-board: a single-phase supply. Change Supply on the sub-board.';
    if (dev && (key === 'breaker_a' || key === 'curve' || key === 'device') && (key === 'device' || !this.deviceEditable(dev))) {
      return `Set on the single line — ${nm(dev)}${dev.props.standard_type ? ' is a library breaker' : ''}.`;
    }
    if (cab && key === 'cable_mm2') return `Set on the single line — pick the cable for ${nm(cab)}.`;
    return '';
  },

  // A short "from the SLD" tag for a grid cell, or ''.
  cellTag(way, key, board) {
    if (!way || way.type !== 'feeder_db' || !way.sld) return '';
    const id = (key === 'cable_mm2' || key === 'cable_m') ? way.sld.cable
      : (key === 'breaker_a' ? way.sld.device : null);
    const c = id ? AppState.components.get(id) : null;
    if (!c) return '';
    // A link mark: goes to the drawn part on the single line (Links), with Back.
    if (typeof Links !== 'undefined') return Links.markHtml('sld:' + c.id, board ? `way:${board.id}/${way.id}` : null, 'SLD', 'db-sld-tag');
    return `<span class="db-sld-tag" title="Linked to ${escHtml(c.props.name || c.id)} on the single line">SLD</span>`;
  },
};
