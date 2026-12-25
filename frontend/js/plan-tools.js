/* ProtectionPro — Plan Markup tools + snapping.
 *
 * A tiny tool registry so retic tools (trench, crossing) and building
 * tools can share one engine: each tool is a state machine over its own
 * `_draft`, receiving world-space pointer events from PlanEngine. Phase 1
 * ships select / place / route / calibrate; later phases register more tools
 * against the same interface with no engine change.
 */

const PlanTools = {
  _tools: {},
  active: null,
  opts: {},

  register(tool) { this._tools[tool.id] = tool; },

  // Final-circuit runs (lights/sockets) are conventionally drawn as splines;
  // feeders/containment/site cables stay straight. The per-route "Curved"
  // checkbox overrides either way.
  curvedByDefault(type) { return type === 'circuit' || type === 'lighting_ckt'; },

  set(id, opts) {
    const next = this._tools[id];
    if (!next) return;
    if (this.active && this.active.onDeactivate) this.active.onDeactivate();
    if (typeof PlanAids !== 'undefined') { PlanAids.aid = null; PlanAids.typed = null; PlanAids.anchor = null; }
    this.active = next;
    this.opts = opts || {};
    if (next.onActivate) next.onActivate(this.opts);
    this.applyCursor();
    // Reflect the armed tool in the toolbar/palette.
    if (typeof PlanMarkup !== 'undefined' && PlanMarkup.onToolChanged) PlanMarkup.onToolChanged(id, this.opts);
    if (typeof PlanEngine !== 'undefined') PlanEngine.requestDraw({ fg: true });
  },

  applyCursor() {
    if (typeof PlanEngine === 'undefined' || !PlanEngine.fg) return;
    PlanEngine.fg.style.cursor = (this.active && this.active.cursor) || 'default';
  },

  cancel() {
    if (this.active && this.active.cancel) this.active.cancel();
    if (typeof PlanAids !== 'undefined') { PlanAids.aid = null; PlanAids.typed = null; PlanAids.anchor = null; }
    if (typeof PlanEngine !== 'undefined') PlanEngine.requestDraw({ fg: true });
    this._notifyDraft();
  },

  // Does the active tool currently hold a multi-point draft? Drives the
  // floating Done/Cancel chip (UX-1) and the live status line (UX-7).
  draftInfo() {
    const a = this.active;
    if (!a) return null;
    if (a._draft && a._draft.points && a._draft.points.length) return { n: a._draft.points.length };
    if (a._pts && a._pts.length) return { n: a._pts.length };
    if (a._p1) return { n: 1 };
    return null;
  },
  // Backspace while a draft is open takes its last point back (never deletes the selection). A tool that
  // handles Backspace itself (keep-out, work area) gets the key first.
  draftBack() {
    const a = this.active;
    if (!a || !this.draftInfo()) return false;
    if (a.onKey && a.onKey({ key: 'Backspace', preventDefault() {} })) { this._notifyDraft(); return true; }
    if (a._draft && a._draft.points) { a._draft.points.pop(); if (!a._draft.points.length) a._draft = null; }
    else if (a._pts && a._pts.length) { a._pts.pop(); if (!a._pts.length) a._pts = null; }
    else if (a._p1) a._p1 = null;
    if (typeof PlanEngine !== 'undefined') PlanEngine.requestDraw({ fg: true });
    this._notifyDraft();
    return true;
  },
  _notifyDraft() {
    if (typeof PlanMarkup !== 'undefined' && PlanMarkup.onDraftChanged) PlanMarkup.onDraftChanged();
  },

  // Delete an interior node (bend) of a route under `pt`. Endpoints are the
  // cable's terminals, so they're kept (and a straight 2-point cable has none).
  deleteVertexAt(pt) {
    if (this.active && this.active.dblAt && this.active.dblAt(pt)) return true;   // the armed tool's own (Envelope › Pick's outline being edited)
    if (typeof PlanSolar !== 'undefined' && PlanSolar.removeNodeAt(pt, PlanEngine.view.zoom)) return true;   // a solar roof's corner
    if (typeof PlanWalls !== 'undefined' && PlanWalls.removeAt(pt, PlanEngine.view.zoom)) return true;     // a wall corner (two walls join; a free end takes its wall)
    if (typeof PlanWalls !== 'undefined' && PlanWalls.roomAltClick(pt, PlanEngine.view.zoom)) return true;  // a selected room's corner: that wall corner
    for (const rm of (AppState.planMarkup.rooms || [])) {
      if (rm.wall) continue;                                                                            // a room on walls: its corners are the walls'
      if (!PlanMarkup.selectedIds.has(rm.id) || rm.points.length <= ((rm.kind === 'perimeter' || rm.kind === 'escape' || rm.kind === 'obtrusive') ? 2 : 3)) continue;
      const vi = PlanEngine.findVertexAt(rm.points, pt, 9);
      if (vi < 0) continue;
      rm.points.splice(vi, 1);
      PlanMarkup.snapshot(); PlanMarkup.markDirty(); PlanMarkup.refreshProps();
      PlanEngine.requestDraw({ fg: true });
      return true;
    }
    for (const fz of (typeof PlanFireZones !== 'undefined' && PlanFireZones.shown() ? PlanFireZones.zones() : [])) {   // a selected fire zone keeps at least 3 corners
      if (!PlanMarkup.selectedIds.has(fz.id) || fz.points.length <= 3) continue;
      const vi = PlanEngine.findVertexAt(fz.points, pt, 9);
      if (vi < 0) continue;
      fz.points.splice(vi, 1);
      PlanMarkup.snapshot(); PlanMarkup.markDirty(); PlanMarkup.refreshProps();
      PlanEngine.requestDraw({ fg: true });
      return true;
    }
    for (const t of (AppState.planMarkup.trenches || [])) {
      if (!PlanMarkup.selectedIds.has(t.id) || t.points.length <= 2) continue;
      const vi = PlanEngine.findVertexAt(t.points, pt, 9);
      if (vi < 0) continue;
      t.points.splice(vi, 1);
      PlanMarkup.snapshot(); PlanMarkup.markDirty(); PlanMarkup.refreshProps();
      PlanEngine.requestDraw({ fg: true });
      return true;
    }
    const hit = PlanEngine.findRouteVertexAt(pt, 9);
    if (!hit) return false;
    const { route, index } = hit;
    if (index <= 0 || index >= route.points.length - 1 || route.points.length <= 2) return false;
    route.points.splice(index, 1);
    if (typeof PlanMarkup !== 'undefined') { PlanMarkup.snapshot(); PlanMarkup.markDirty(); }
    PlanEngine.requestDraw({ fg: true });
    return true;
  },

  onDown(pt, e) { if (this.active && this.active.onDown) this.active.onDown(pt, e); this._notifyDraft(); },
  onMove(pt, e) { if (this.active && this.active.onMove) this.active.onMove(pt, e); },
  onUp(pt, e) { if (this.active && this.active.onUp) this.active.onUp(pt, e); this._notifyDraft(); },
  onKey(e) { const r = this.active && this.active.onKey ? this.active.onKey(e) : false; this._notifyDraft(); return r; },
  drawOverlay(ctx, zoom) { if (this.active && this.active.drawOverlay) this.active.drawOverlay(ctx, zoom); if (typeof PlanAids !== 'undefined') PlanAids.draw(ctx, zoom); },

  // ─── Snapping ───
  // Priority: vertex → element anchor → route projection → metric grid.
  // Each stage gated by the matching settings.snap* flag. Returns
  // {x, y, snapped: 'vtx'|'el'|'route'|'grid'|null, targetId}.
  snap(pt, o) { return PlanAids.run(pt, o || {}); },
  // The hard snaps (parts, vertices, roof corners, DXF) and, unless noGrid, the grid. PlanAids.run adds line snaps, angle lock and guides around it.
  _snapBase(pt, o, noGrid) {
    o = o || {};
    const pm = AppState.planMarkup;
    const s = pm.settings;
    const z = PlanEngine.view.zoom;
    const ignore = o.ignoreIds || new Set();

    // element anchors (centres)
    if (s.snapEl && o.wantElements !== false) {
      const el = PlanEngine.findElementAt(pt, 12);
      if (el && !ignore.has(el.id)) return { ...PlanSubstation.anchor(el, pt), snapped: 'el', targetId: el.id };   // a part's centre; a substation: the point in it
    }
    // route vertices
    if (s.snapVtx) {
      for (const r of pm.routes) {
        if (ignore.has(r.id)) continue;
        const vi = PlanEngine.findVertexAt(r.points, pt, 8);
        if (vi >= 0) return { x: r.points[vi].x, y: r.points[vi].y, snapped: 'vtx', targetId: r.id };
      }
    }
    // corners of the solar roofs (and their keep-outs): roofs drawn side by side meet exactly
    if (s.snapRoof !== false && o.wantRoof !== false && typeof PlanSolar !== 'undefined') {
      const c = PlanSolar.snapCorner(pt, 10 / z, o.ignorePts);
      if (c) return { x: c.x, y: c.y, snapped: 'roof', targetId: null };
    }
    // imported DXF geometry (ends, mids, vertices, centres, block inserts)
    if (s.snapDxf !== false && o.wantDxf !== false && typeof PlanDxfImport !== 'undefined') {
      const d = PlanDxfImport.snap(pt, 10 / z);
      if (d) return { x: d.x, y: d.y, snapped: 'dxf', dxfKind: d.kind, targetId: null };
    }
    // grid (only when calibrated)
    if (s.snapGrid && !noGrid) {
      const f = PlanEngine.factor();
      if (f) {
        const step = s.gridSize / f;
        return { x: Math.round(pt.x / step) * step, y: Math.round(pt.y / step) * step, snapped: 'grid', targetId: null };
      }
    }
    return { x: pt.x, y: pt.y, snapped: null, targetId: null };
  },

  // The background being moved/aligned: a plan image or an imported DXF.
  bgTarget(planId, dxfId) {
    if (dxfId) return (typeof PlanDxfImport !== 'undefined') ? PlanDxfImport.byId(dxfId) : null;
    return AppState.planMarkup.plans.find(x => x.id === planId) || null;
  },

  // Draw a small ring at a snapped point (shared by tools).
  _drawSnapRing(ctx, x, y, kind, zoom) {
    if (!kind) return;
    if (typeof PlanAids !== 'undefined' && PlanAids.glyph(ctx, x, y, kind, zoom)) return;
    const r = 7 / zoom;
    ctx.save();
    ctx.strokeStyle = kind === 'el' ? '#22c55e' : (kind === 'vtx' ? '#2563eb' : kind === 'roof' ? '#c2410c' : kind === 'dxf' ? '#d946ef' : '#94a3b8');
    ctx.lineWidth = 1.5 / zoom;
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.stroke();
    ctx.restore();
  },
};

// ─────────────────────────────────────────────────────────────────────────
// SELECT
// ─────────────────────────────────────────────────────────────────────────
PlanTools.register({
  id: 'select', cursor: 'default',
  _drag: null,       // {kind:'element'|'vertex'|'rotate', ...}
  _marquee: null,    // {start:{x,y}, cur:{x,y}}
  _lastClick: null,  // {x, y, ids:[...], index} for tie-break cycling

  onActivate() { this._drag = null; this._marquee = null; },
  // the edge of a room outline within 8 px of the point: { room, i } (edge i runs from point i to i + 1)
  _roomEdgeAt(pt) {
    const tol = 8 / PlanEngine.view.zoom;
    const fz = typeof PlanFireZones !== 'undefined' && PlanFireZones.shown() ? PlanFireZones.zones().filter(z => PlanMarkup.selectedIds.has(z.id)) : [];   // a selected fire zone first: it lies over the rooms
    for (const rm of fz.concat(AppState.planMarkup.rooms || [])) {
      if (rm.wall) continue;   // its outline follows the walls
      const n = rm.points.length, closed = !(rm.kind === 'perimeter' || rm.kind === 'escape' || rm.kind === 'obtrusive');
      for (let i = 0; i < (closed ? n : n - 1); i++) if (PlanEngine._distToSeg(pt, rm.points[i], rm.points[(i + 1) % n]) <= tol) return { room: rm, i };
    }
    return null;
  },
  cancel() { this._drag = null; this._marquee = null; PlanEngine.requestDraw({ fg: true }); },

  onDown(pt, e) {
    const pm = AppState.planMarkup;
    const z = PlanEngine.view.zoom;
    // Remember the press point so pointer-UP can tell a tap from a drag (UX-6).
    this._downWorld = { x: pt.x, y: pt.y };

    // 0a) a corner or side handle of the one selected substation: drag to resize it (the opposite corner / side stays)
    const sh = PlanSubstation.handleAt(pt, z);
    if (sh) { this._drag = sh; return; }
    // 0) rotate handle of a single selected rotatable element
    const rot = this._rotateHandle();
    if (rot && Math.hypot(pt.x - rot.hx, pt.y - rot.hy) <= 9 / z) {
      this._drag = { kind: 'rotate', el: rot.el, moved: false };
      return;
    }
    // 0b) Lighting › Masts & aiming: a mast, or an aim point of the picked one
    if (typeof SportsCalc !== 'undefined' && SportsCalc.pickAt) {
      const d = SportsCalc.pickAt(pt, z);
      if (d) { this._drag = d; return; }
    }
    // 0c) Alt+click on a node of a route / room / trench removes it (the ends of a route stay)
    if (e.altKey && PlanTools.deleteVertexAt(pt)) return;
    // 0c2) the north arrow: press and drag to point it at true north
    if (typeof PlanSolar !== 'undefined' && PlanSolar.northHit(pt)) { this._drag = { kind: 'north', moved: false }; PlanSolar.dragNorth(pt); this._drag.moved = true; return; }
    // 0c3) the ridge handle of the one picked solar roof: drag it to turn the ridge (snaps to the roof's edges, else 15° steps)
    if (typeof PlanSolar !== 'undefined') { const rr = PlanSolar.ridgeHit(pt, z); if (rr) { this._drag = { kind: 'ridge', roof: rr, moved: false }; return; } }
    // 0d) Solar roofs: drag a corner, or a midpoint to add a corner there (no selection needed)
    if (typeof PlanSolar !== 'undefined') {
      const nd = PlanSolar.nodeAt(pt, z);
      if (nd) { this._drag = { kind: 'roofvertex', roof: nd.roof, index: nd.i, moved: false }; return; }
      const md = PlanSolar.midAt(pt, z);
      if (md) { PlanSolar.insertNode(md.roof, md.i, md.mid); this._drag = { kind: 'roofvertex', roof: md.roof, index: md.i + 1, moved: true }; return; }
      if (typeof RoofEditor !== 'undefined' && RoofEditor.on) RoofEditor.pickRoof(pt);   // roof editor open: the roof under the click shows its properties (the click still selects as usual)
    }
    // 1) route vertex of an already-selected route (fine control)
    for (const r of pm.routes) {
      if (!PlanMarkup.selectedIds.has(r.id)) continue;
      const vi = PlanEngine.findVertexAt(r.points, pt, 8);
      if (vi >= 0) { this._drag = { kind: 'vertex', route: r, index: vi, moved: false }; return; }
    }
    // 1a) a corner of a selected wall: drag it (every wall meeting there follows, and the rooms on them)
    if (typeof PlanWalls !== 'undefined') { const wn = PlanWalls.pressNode(pt, z); if (wn) { this._drag = wn; return; } }
    // 1a2) a door / window in a wall (no device on it): picks the wall, a drag slides the opening along it
    if (typeof PlanWalls !== 'undefined' && !e.shiftKey && !e.altKey && !PlanEngine.findElementAt(pt, 0)) { const od = PlanWalls.pressOpening(pt, z); if (od) { this._drag = od; return; } }
    // 1a3) a selected room on walls: drag a corner (its wall corner moves) or an edge (that wall slides); the rooms on them follow
    if (typeof PlanWalls !== 'undefined' && !e.shiftKey && !e.altKey) { const rd = PlanWalls.pressRoom(pt, z); if (rd) { this._drag = rd; return; } }
    // 1b) corner / edge midpoint of a selected room: drag to reshape, drag a
    // midpoint to add a corner there. (A room on walls follows its walls instead.)
    for (const rm of (typeof PlanFireZones !== 'undefined' && PlanFireZones.shown() ? PlanFireZones.zones() : []).concat(pm.rooms || [])) {   // fire zones (plan-firezones.js) reshape the same way
      if (!PlanMarkup.selectedIds.has(rm.id) || rm.wall) continue;
      const vi = PlanEngine.findVertexAt(rm.points, pt, 8);
      if (vi >= 0) { this._drag = { kind: 'roomvertex', room: rm, index: vi, moved: false }; return; }
      const n = rm.points.length;
      for (let i = 0; i < n; i++) {
        const a = rm.points[i], b = rm.points[(i + 1) % n];
        const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
        if (Math.hypot(pt.x - mx, pt.y - my) <= 7 / z) {
          rm.points.splice(i + 1, 0, { x: mx, y: my });
          this._drag = { kind: 'roomvertex', room: rm, index: i + 1, moved: true };
          PlanEngine.requestDraw({ fg: true });
          return;
        }
      }
    }
    // 1c) bend / segment midpoint of a selected trench: drag a bend to reshape the path,
    // drag a midpoint to add a bend there (double-click a bend removes it).
    for (const t of (pm.trenches || [])) {
      if (!PlanMarkup.selectedIds.has(t.id) || PlanLayers.pickableTrench && !PlanLayers.pickableTrench(t)) continue;
      const vi = PlanEngine.findVertexAt(t.points, pt, 8);
      if (vi >= 0) { this._drag = { kind: 'trenchvertex', trench: t, index: vi, moved: false }; return; }
      for (let i = 0; i < t.points.length - 1; i++) {
        const a = t.points[i], b = t.points[i + 1];
        const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
        if (Math.hypot(pt.x - mx, pt.y - my) <= 7 / z) {
          // The bend is only added once the pointer moves, so a plain click on a midpoint adds nothing.
          this._drag = { kind: 'trenchmid', trench: t, seg: i, at: { x: mx, y: my }, moved: false };
          return;
        }
      }
    }
    // 1d) an end of a selected road crossing: drag it (the other end stays). A whole crossing of several ducts selected: the ends of its
    // centre line, which turn and stretch every duct together
    const xg = PlanCrossings.selectedGroup();
    if (xg) { const ctr = PlanCrossings.centre(xg);
      for (const end of ['p1', 'p2']) if (Math.hypot(pt.x - ctr[end].x, pt.y - ctr[end].y) <= 8 / z) { this._drag = { kind: 'groupend', list: xg, end, ctr, sp: PlanCrossings.spacing(xg), moved: false }; return; } }
    for (const c of (xg ? [] : (pm.crossings || []))) {
      if (!PlanMarkup.selectedIds.has(c.id) || !c.p1 || !c.p2) continue;
      for (const end of ['p1', 'p2']) if (Math.hypot(pt.x - c[end].x, pt.y - c[end].y) <= 8 / z) { this._drag = { kind: 'crossend', c, end, moved: false }; return; }
    }
    // 2) shift+click on a route segment inserts a vertex
    const rhShift = e.shiftKey ? PlanEngine.findRouteAt(pt) : null;
    if (rhShift) {
      const snapped = PlanTools.snap(pt, { ignoreIds: new Set([rhShift.route.id]) });
      rhShift.route.points.splice(rhShift.segIndex + 1, 0, { x: snapped.x, y: snapped.y });
      PlanMarkup.selectOnly(rhShift.route.id);
      PlanMarkup.snapshot(); PlanMarkup.markDirty();
      PlanEngine.requestDraw({ fg: true });
      return;
    }
    // 2a0) shift+click on a solar roof's outline inserts a corner there
    if (e.shiftKey && typeof PlanSolar !== 'undefined') {
      const rf = PlanSolar.edgeAt(pt, PlanEngine.view.zoom);
      if (rf) { const q = PlanTools.snap(pt, {}); PlanSolar.insertNode(rf.roof, rf.i, q); return; }
    }
    // 2a1) shift+click on a wall adds a corner there (the wall splits in two)
    if (e.shiftKey && typeof PlanWalls !== 'undefined' && !PlanEngine.findElementAt(pt, 0) && (PlanWalls.roomShiftClick(pt, z) || PlanWalls.shiftClick(pt, z))) return;
    // 2a) shift+click on the outline of a room / area inserts a corner there
    const roomShift = e.shiftKey && !rhShift ? this._roomEdgeAt(pt) : null;
    if (roomShift) {
      const snapped = PlanTools.snap(pt, { ignoreIds: new Set([roomShift.room.id]) });
      roomShift.room.points.splice(roomShift.i + 1, 0, { x: snapped.x, y: snapped.y });
      PlanMarkup.selectOnly(roomShift.room.id);
      PlanMarkup.snapshot(); PlanMarkup.markDirty(); PlanMarkup.refreshProps();
      PlanEngine.requestDraw({ fg: true });
      return;
    }
    // 2b) shift+click on a trench segment inserts a bend there
    const thShift = e.shiftKey && !rhShift ? PlanEngine.findTrenchAt(pt) : null;
    if (thShift) {
      const snapped = PlanTools.snap(pt, { ignoreIds: new Set([thShift.trench.id]) });
      thShift.trench.points.splice(thShift.segIndex + 1, 0, { x: snapped.x, y: snapped.y });
      PlanMarkup.selectOnly(thShift.trench.id);
      PlanMarkup.snapshot(); PlanMarkup.markDirty();
      PlanEngine.requestDraw({ fg: true });
      return;
    }
    // 3) hit stack (element > route > trench > text) with tie-break cycling
    const stack = this._hitStack(pt);
    if (stack.length && typeof PlanSolar !== 'undefined' && !e.shiftKey) PlanSolar.clearSelection();
    if (stack.length) {
      // a press on a part that is already selected drags it, even where cables end on it (a manhole, a kiosk): the "click again to pick the
      // next item here" cycle only happens on a click that does not move (onUp), so the second press never switches to a cable underneath
      const selIn = !e.shiftKey ? stack.find(id => PlanMarkup.selectedIds.has(id) && (PlanMarkup.findEntityById(id) || {}).kind === 'element') : null;
      if (selIn) { this._drag = { kind: 'element', el: PlanMarkup.findEntityById(selIn).item, moved: false, cycle: { pt: { x: pt.x, y: pt.y }, stack } }; return; }
      // the same for a whole crossing that is selected: a press on it drags it, a click picks the next item here
      const xs = !e.shiftKey && typeof PlanCrossings !== 'undefined' ? (PlanCrossings.selectedGroup() || (PlanMarkup.selectedIds.size === 1 ? pm.crossings.filter(c => PlanMarkup.selectedIds.has(c.id) && PlanCrossings.members(c).length === 1) : [])) : [];
      if (xs.length && xs.some(c => stack.includes(c.id))) { this._drag = { kind: 'crossmove', c: xs[0], last: { x: pt.x, y: pt.y }, moved: false, cm: typeof PlanCrossMove !== 'undefined' && !e.altKey ? PlanCrossMove.begin(xs) : null, cycle: { pt: { x: pt.x, y: pt.y }, stack } }; return; }
      const id = this._tieBreak(pt, stack);
      if (e.shiftKey) { PlanMarkup.toggleSelect(id); return; }
      if (!PlanMarkup.selectedIds.has(id)) PlanMarkup.selectOnly(id);
      // Begin drag if it's an element
      const found = PlanMarkup.findEntityById(id);
      if (found && found.kind === 'element') {
        this._drag = { kind: 'element', el: found.item, moved: false };
      } else if (found && found.kind === 'wall') {                                     // a wall: drag to slide it square to itself
        this._drag = PlanWalls.startMove(found.item, pt);
      } else if (found && found.kind === 'crossing') {                                 // a road crossing: drag to move it (with the rest of the selection)
        // a crossing of several ducts: the first click selects all of them, a second click on the same spot just this duct
        const m = PlanCrossings.members(found.item), lx = this._lastXPick, again = lx && Math.hypot(pt.x - lx.x, pt.y - lx.y) <= 4 / z;
        if (!e.shiftKey && m.length > 1) {
          if (again && PlanCrossings.selectedGroup()) PlanMarkup.selectOnly(found.item.id); else PlanMarkup.setSelection(m.map(c => c.id));
        }
        this._lastXPick = { x: pt.x, y: pt.y };
        const cm = typeof PlanCrossMove !== 'undefined' && !e.altKey && !e.shiftKey ? (PlanCrossings.selectedGroup() || (PlanMarkup.selectedIds.size === 1 && m.length === 1 ? m : null)) : null;      // the whole crossing alone: its runs and trench go along (Alt: the ducts only)
        this._drag = { kind: 'crossmove', c: found.item, last: { x: pt.x, y: pt.y }, moved: false, cm: cm ? PlanCrossMove.begin(cm) : null };
      }
      return;
    }
    // 3a0) an object standing on a solar roof (vent, chimney, air-con…): a click picks it, a drag moves it; 3D shows the same object
    if (typeof PlanSolar !== 'undefined' && !e.shiftKey) {
      const oh = PlanSolar.objectAt(pt, PlanEngine.view ? PlanEngine.view.zoom : 1);
      if (oh) { PlanSolar.selectObject(oh); this._drag = { kind: 'objmove', o: oh.obj, last: { x: pt.x, y: pt.y }, moved: false }; return; }
    }
    // 3a-) a plane's slope label on a solar roof: a click puts panels on that plane or takes them off
    if (typeof PlanSolar !== 'undefined' && !e.shiftKey) { const ph = PlanSolar.planeAt(pt); if (ph && PlanSolar.togglePlane(ph.roof, ph.name)) return; }
    // 3a) the status chip of a solar roof: a click puts the roof in or out of the calculation
    if (typeof PlanSolar !== 'undefined' && PlanSolar.chipAt(pt) && PlanSolar.clickChip(PlanSolar.chipAt(pt).id)) return;
    // 3b) the body of a solar roof (nothing else under the point): pick it, Shift adds / removes; drag moves every picked roof as it is
    const rf = typeof PlanSolar !== 'undefined' && typeof PlanSolarArray !== 'undefined' ? PlanSolarArray.roofAt(pt) : null;
    if (rf) {
      if (e.shiftKey) { PlanSolar.toggleSelect(rf.id); return; }
      if (!PlanSolar.sel.has(rf.id)) { PlanMarkup.clearSelection(); PlanSolar.selectRoofs([rf.id]); }
      this._drag = { kind: 'roofmove', last: { x: pt.x, y: pt.y }, moved: false };
      return;
    }
    // 4) empty space → marquee (or clear)
    this._lastClick = null;
    if (!e.shiftKey) { PlanMarkup.clearSelection(); if (typeof PlanSolar !== 'undefined') PlanSolar.clearSelection(); }
    this._marquee = { start: { x: pt.x, y: pt.y }, cur: { x: pt.x, y: pt.y }, add: e.shiftKey };
    PlanEngine.requestDraw({ fg: true });
  },

  onMove(pt) {
    if (this._marquee) { this._marquee.cur = { x: pt.x, y: pt.y }; PlanEngine.requestDraw({ fg: true }); return; }
    if (!this._drag) return;
    if (this._drag.kind === 'mastpick') return;
    if (this._drag.kind === 'wallnode') { PlanWalls.dragNode(this._drag, pt); return; }
    if (this._drag.kind === 'wallmove') { PlanWalls.dragMove(this._drag, pt); return; }
    if (this._drag.kind === 'opmove') { PlanWalls.dragOpening(this._drag, pt); return; }
    if (this._drag.kind === 'north') { PlanSolar.dragNorth(pt); return; }
    if (this._drag.kind === 'ridge') { PlanSolar.dragRidge(this._drag.roof, pt); this._drag.moved = true; return; }
    if (this._drag.kind === 'objmove') {                                                 // the object by the pointer's step; the 3D view follows live
      const dx = pt.x - this._drag.last.x, dy = pt.y - this._drag.last.y; if (!dx && !dy) return;
      if (!this._drag.moved && Math.hypot(pt.x - this._downWorld.x, pt.y - this._downWorld.y) < 3 / PlanEngine.view.zoom) return;
      this._drag.o.x += dx; this._drag.o.y += dy; this._drag.last = { x: pt.x, y: pt.y }; this._drag.moved = true;
      if (typeof RoofEditor !== 'undefined' && RoofEditor.on && typeof Roof3D !== 'undefined') Roof3D._live(); else { PlanMarkup.markDirty(); PlanEngine.requestDraw({ fg: true }); }
      return;
    }
    if (this._drag.kind === 'roofmove') {                                               // the picked roofs by the pointer's step, unsnapped so no shape changes
      const dx = pt.x - this._drag.last.x, dy = pt.y - this._drag.last.y; if (!dx && !dy) return;
      if (!this._drag.moved && Math.hypot(pt.x - this._downWorld.x, pt.y - this._downWorld.y) < 3 / PlanEngine.view.zoom) return;   // a click, not a drag
      PlanSolar.moveSelected(dx, dy); this._drag.last = { x: pt.x, y: pt.y }; this._drag.moved = true; return;
    }
    if (this._drag.kind === 'subhandle') { if (PlanSubstation.dragHandle(this._drag, pt)) { PlanMarkup.reconcileRoutes(new Set([this._drag.el.id])); PlanEngine.requestDraw({ fg: true }); } return; }
    if (this._drag.kind === 'aim') { SportsCalc.dragAim(this._drag, pt); PlanEngine.requestDraw({ fg: true }); return; }
    if (this._drag.kind === 'rotate') {
      const el = this._drag.el;
      let deg = Math.atan2(pt.x - el.x, -(pt.y - el.y)) * 180 / Math.PI; // 0 = straight up
      el.rotation = ((Math.round(deg) % 360) + 360) % 360;
      this._drag.moved = true;
      if (el.type === 'substation') PlanMarkup.reconcileRoutes(new Set([el.id]));   // its cables stay on the turned outline
      PlanEngine.requestDraw({ fg: true });
      return;
    }
    if (this._drag.kind === 'crossmove') {                                              // the whole crossing (and the selection) by the pointer's step, unsnapped so it keeps its shape
      const dx = pt.x - this._drag.last.x, dy = pt.y - this._drag.last.y; if (!dx && !dy) return;
      if (!this._drag.moved && Math.hypot(pt.x - this._downWorld.x, pt.y - this._downWorld.y) < 3 / PlanEngine.view.zoom) return;   // a click, not a drag
      if (this._drag.cm) PlanCrossMove.drag(this._drag.cm, pt, this._downWorld); else this._moveSelection(dx, dy, null);
      this._drag.last = { x: pt.x, y: pt.y }; this._drag.moved = true; PlanEngine.requestDraw({ fg: true }); return;
    }
    if (this._drag.kind === 'groupend') {                                                // the centre line's end moves; every duct is laid again along it
      const q = PlanTools.snap(pt, { ignoreIds: new Set(this._drag.list.map(c => c.id)) }), D = this._drag;
      const p1 = D.end === 'p1' ? { x: q.x, y: q.y } : D.ctr.p1, p2 = D.end === 'p2' ? { x: q.x, y: q.y } : D.ctr.p2;
      if (Math.hypot(p2.x - p1.x, p2.y - p1.y) > 1e-6) { PlanCrossings.layOut(D.list, p1, p2, D.sp); D.moved = true; PlanEngine.requestDraw({ fg: true }); } return;
    }
    if (this._drag.kind === 'crossend') {
      const q = PlanTools.snap(pt, { ignoreIds: new Set([this._drag.c.id]) }); this._drag.c[this._drag.end] = { x: q.x, y: q.y }; this._drag.moved = true; PlanEngine.requestDraw({ fg: true }); return;
    }
    const snapped = PlanTools.snap(pt, {
      ignorePts: (this._drag.kind === 'roofvertex') ? new Set([this._drag.roof.points[this._drag.index]]) : null,   // not onto the corner being dragged
      ignoreIds: this._drag.kind === 'vertex' ? new Set([this._drag.route.id])
        : (this._drag.kind === 'trenchvertex' || this._drag.kind === 'trenchmid') ? new Set([this._drag.trench.id])
        : (this._drag.kind === 'roomvertex' || this._drag.kind === 'roofvertex') ? new Set() : new Set([this._drag.el.id]),
    });
    if (this._drag.kind === 'element') {
      // Move the whole multi-selection by the same delta.
      const dx = snapped.x - this._drag.el.x, dy = snapped.y - this._drag.el.y;
      this._moveSelection(dx, dy, this._drag.el.id);
      this._drag.el.x = snapped.x; this._drag.el.y = snapped.y;
      // Drag attached cables/routes along with the moved element(s).
      PlanMarkup.reconcileRoutes(PlanMarkup.selectedIds);
      this._drag.moved = true;
    } else if (this._drag.kind === 'vertex') {
      const p = this._drag.route.points[this._drag.index];
      p.x = snapped.x; p.y = snapped.y;
      this._drag.moved = true;
    } else if (this._drag.kind === 'trenchmid') {
      if (Math.hypot(pt.x - this._drag.at.x, pt.y - this._drag.at.y) < 4 / PlanEngine.view.zoom) return;   // a click, not a drag
      this._drag.trench.points.splice(this._drag.seg + 1, 0, { x: snapped.x, y: snapped.y });
      this._drag = { kind: 'trenchvertex', trench: this._drag.trench, index: this._drag.seg + 1, moved: true };
    } else if (this._drag.kind === 'trenchvertex') {
      const p = this._drag.trench.points[this._drag.index];
      p.x = snapped.x; p.y = snapped.y;
      this._drag.moved = true;
    } else if (this._drag.kind === 'roofvertex') {
      const p = this._drag.roof.points[this._drag.index];
      p.x = snapped.x; p.y = snapped.y;
      this._drag.moved = true;
    } else if (this._drag.kind === 'roomvertex') {
      const p = this._drag.room.points[this._drag.index];
      p.x = snapped.x; p.y = snapped.y;
      this._drag.moved = true;
    }
    PlanEngine.requestDraw({ fg: true });
  },

  onUp(pt) {
    if (this._marquee) {
      const r = this._rect(this._marquee.start, this._marquee.cur);
      if (r.w > 2 || r.h > 2) {
        const ids = this._entitiesInRect(r);
        if (this._marquee.add) ids.forEach(id => PlanMarkup.selectedIds.add(id));
        else PlanMarkup.setSelection(ids);
        if (typeof PlanSolar !== 'undefined') PlanSolar.selectRoofs(PlanSolar.roofs().filter(q => (q.points || []).some(p => this._ptIn(p, r))).map(q => q.id), this._marquee.add);
        PlanMarkup.refreshProps();
      }
      this._marquee = null;
      PlanEngine.requestDraw({ fg: true });
      this._maybeTapDrawer(pt);
      return;
    }
    if (this._drag && !this._drag.moved && this._drag.cycle) {                          // a click (no drag) on the selected part: pick the next item here
      const c = this._drag.cycle, id = this._tieBreak(c.pt, c.stack); this._drag = null;
      const xc = (AppState.planMarkup.crossings || []).find(x => x.id === id), xm = xc ? PlanCrossings.members(xc) : [];
      if (xm.length > 1 && !PlanMarkup.selectedIds.has(id)) PlanMarkup.setSelection(xm.map(x => x.id));
      else if (!PlanMarkup.selectedIds.has(id) || PlanMarkup.selectedIds.size > 1) PlanMarkup.selectOnly(id);
      this._maybeTapDrawer(pt); return;
    }
    if (this._drag && this._drag.moved && this._drag.kind === 'wallnode') { PlanWalls.endNode(this._drag); this._drag = null; this._maybeTapDrawer(pt); return; }
    if (this._drag && this._drag.moved && this._drag.kind === 'wallmove') PlanWalls.rebuild();
    if (this._drag && this._drag.moved && this._drag.kind === 'ridge') { const r = this._drag.roof; this._drag = null; PlanSolar.afterSlopeEdit(r); return; }
    if (this._drag && this._drag.moved && this._drag.kind === 'vertex') PlanMarkup.reconcileRoutes(new Set([this._drag.route.fromId, this._drag.route.toId].filter(Boolean)));   // a bend moved: an end on a substation follows it round the outline
    if (this._drag && this._drag.moved && this._drag.kind === 'element' && typeof PlanMvErf !== 'undefined') {   // minisubs moved into an erf supplied at MV
      PlanMvErf.afterPlaced([...PlanMarkup.selectedIds].map(id => PlanMarkup.findEntityById(id)).filter(f => f && f.kind === 'element').map(f => f.item).concat([this._drag.el]));
    }
    if (this._drag && this._drag.moved && this._drag.cm) { const R = PlanCrossMove.end(this._drag.cm); PlanCrossMove.toast(R); PlanEngine.requestDraw({ fg: true }); if (!R.moved) this._drag.moved = false; }
    if (this._drag && this._drag.moved) { PlanMarkup.snapshot(); PlanMarkup.markDirty(); PlanMarkup.refreshProps(); }
    this._drag = null;
    this._maybeTapDrawer(pt);
  },

  // On a tap (pointer barely moved) that left a single item selected, reveal the
  // mobile properties drawer — never on a drag (UX-6).
  _maybeTapDrawer(pt) {
    const down = this._downWorld; this._downWorld = null;
    if (!down || !pt) return;
    const moved = Math.hypot(pt.x - down.x, pt.y - down.y) > 4 / PlanEngine.view.zoom;
    if (moved) return;
    if (PlanMarkup.selectedIds.size === 1 && typeof PlanMarkup.openPropsForTap === 'function') {
      PlanMarkup.openPropsForTap();
    }
  },

  // Move every selected element / route / trench / text by (dx,dy) except the
  // element being directly dragged (already moved by the snap target).
  _moveSelection(dx, dy, exceptId) {
    if (!dx && !dy) return;
    for (const id of PlanMarkup.selectedIds) {
      if (id === exceptId) continue;
      const f = PlanMarkup.findEntityById(id);
      if (!f) continue;
      if (f.kind === 'element') { f.item.x += dx; f.item.y += dy; }
      else if (f.kind === 'text') { f.item.x += dx; f.item.y += dy; }
      else if (f.kind === 'crossing') { f.item.p1.x += dx; f.item.p1.y += dy; f.item.p2.x += dx; f.item.p2.y += dy; }
      else if (f.item.points) for (const p of f.item.points) { p.x += dx; p.y += dy; }
    }
  },

  _hitStack(pt) {
    const out = [];
    // A glyph itself first; then every cable under the point (overlapping ones
    // cycle on repeated clicks); the glyph's forgiving margin comes after, so it
    // never shadows a cable that runs just past its edge.
    const add = (id) => { if (!out.includes(id)) out.push(id); };
    if (typeof PlanFireZones !== 'undefined') { const tg = PlanFireZones.tagAt(pt); if (tg) add(tg.id); }   // a fire zone's name tag lies on top of everything
    for (const el of PlanEngine.findElementsAt(pt, 0)) add(el.id);
    for (const c of PlanEngine.findCrossingsAt(pt)) add(c.id);                            // over a road the crossing comes before the cables in it (they always cover it); click again for a cable
    for (const h of PlanEngine.findRoutesAt(pt)) add(h.route.id);
    for (const el of PlanEngine.findElementsAt(pt)) add(el.id);
    for (const t of PlanEngine.findTrenchesAt(pt)) add(t.id);
    for (const m of PlanEngine.findMeasurementsAt(pt)) add(m.id);
    for (const c of PlanEngine.findCrossingsAt(pt)) add(c.id);
    if (typeof PlanWalls !== 'undefined') { const wh = PlanWalls.wallAt(pt, 4 / PlanEngine.view.zoom); if (wh) add(wh.wall.id); }
    const tx = this._textAt(pt); if (tx) out.push(tx.id);
    if (typeof PlanFireZones !== 'undefined') { const fz = PlanFireZones.outlineAt(pt, 6 / PlanEngine.view.zoom); if (fz) add(fz.id); }   // a fire zone by its outline
    const rm = PlanEngine.findRoomAt(pt); if (rm) out.push(rm.id);
    return out;
  },

  // Repeated clicks at the same spot cycle through overlapping entities.
  _tieBreak(pt, ids) {
    const tol = 6 / PlanEngine.view.zoom;
    const lc = this._lastClick;
    const same = lc && Math.hypot(pt.x - lc.x, pt.y - lc.y) <= tol &&
      lc.ids.length === ids.length && lc.ids.every((v, i) => v === ids[i]);
    const index = same ? (lc.index + 1) % ids.length : 0;
    this._lastClick = { x: pt.x, y: pt.y, ids, index };
    // Say so only while cycling, or when the picked item genuinely overlaps
    // one of its own kind (two devices, two cables) — not for a kiosk with the
    // cables that end on it, nor a device with its cable under it.
    const kinds = ids.map(id => (PlanMarkup.findEntityById(id) || {}).kind);
    const picked = kinds[index];
    const overlap = !!picked && kinds.filter(k => k === picked).length > 1;
    if (ids.length > 1 && (index > 0 || overlap) && typeof UI !== 'undefined' && UI.toast) {
      UI.toast(`${ids.length} items here — ${index + 1} of ${ids.length}. Click again to cycle.`, 'info');
    }
    return ids[index];
  },

  _rotateHandle() {
    const ids = [...PlanMarkup.selectedIds];
    if (ids.length !== 1) return null;
    const f = PlanMarkup.findEntityById(ids[0]);
    if (!f || f.kind !== 'element') return null;
    const def = PLAN_DEFS.element(f.item.type);
    if (!def || !def.rotatable) return null;
    const half = f.item.type === 'substation' ? PlanSubstation.bounds(f.item).hy : PlanEngine.glyphHalf(f.item.type, f.item.props, f.item);
    return { el: f.item, hx: f.item.x, hy: f.item.y - half - 18 / PlanEngine.view.zoom };
  },

  _rect(a, b) { return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) }; },

  _ptIn(p, r) { return p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h; },

  _entitiesInRect(r) {
    const pm = AppState.planMarkup, ids = [];
    for (const el of pm.elements) if (PlanLayers.pickableEl(el) && this._ptIn(el, r)) ids.push(el.id);
    for (const rt of pm.routes) if (PlanLayers.pickableRoute(rt) && rt.points.some(p => this._ptIn(p, r))) ids.push(rt.id);
    for (const t of pm.trenches) if (PlanLayers.pickableTrench(t) && t.points.some(p => this._ptIn(p, r))) ids.push(t.id);
    for (const c of pm.crossings) if (this._ptIn(c.p1, r) || this._ptIn(c.p2, r)) ids.push(c.id);
    for (const tx of pm.texts) if (this._ptIn(tx, r)) ids.push(tx.id);
    for (const m of pm.measurements) if (m.points.some(p => this._ptIn(p, r))) ids.push(m.id);
    for (const rm of (pm.rooms || [])) if (rm.points.some(p => this._ptIn(p, r))) ids.push(rm.id);
    if (typeof PlanFireZones !== 'undefined' && PlanFireZones.shown()) for (const z of PlanFireZones.zones()) if (z.points.every(p => this._ptIn(p, r))) ids.push(z.id);   // a fire zone only when wholly inside the box
    if (typeof PlanWalls !== 'undefined') for (const w of PlanWalls.walls()) { const a = PlanWalls.node(w.a), b = PlanWalls.node(w.b); if (a && b && this._ptIn(a, r) && this._ptIn(b, r)) ids.push(w.id); }
    return ids;
  },

  _textAt(pt) {
    const tol = 14 / PlanEngine.view.zoom;
    for (let i = AppState.planMarkup.texts.length - 1; i >= 0; i--) {
      const t = AppState.planMarkup.texts[i];
      if (pt.x >= t.x - tol && pt.x <= t.x + tol * 6 && pt.y >= t.y - tol && pt.y <= t.y + tol) return t;
    }
    return null;
  },

  drawOverlay(ctx, zoom) {
    if (this._marquee) {
      const r = this._rect(this._marquee.start, this._marquee.cur);
      ctx.save();
      ctx.strokeStyle = '#2563eb'; ctx.fillStyle = 'rgba(37,99,235,0.08)';
      ctx.lineWidth = 1 / zoom; ctx.setLineDash([4 / zoom, 3 / zoom]);
      ctx.fillRect(r.x, r.y, r.w, r.h);
      ctx.strokeRect(r.x, r.y, r.w, r.h);
      ctx.setLineDash([]);
      ctx.restore();
    }
    for (const rm of (AppState.planMarkup.rooms || [])) {
      if (!PlanMarkup.selectedIds.has(rm.id) || rm.points.length < 3 || (rm.wall && rm.open)) continue;   // a room on walls: its corners and edges are its walls'
      ctx.save();
      ctx.lineWidth = 1.5 / zoom; ctx.strokeStyle = '#2563eb';
      const n = rm.points.length, h = 5 / zoom;
      for (let i = 0; i < n; i++) {
        const a = rm.points[i], b = rm.points[(i + 1) % n];
        ctx.fillStyle = 'rgba(37,99,235,0.45)';
        ctx.beginPath(); ctx.arc((a.x + b.x) / 2, (a.y + b.y) / 2, 3.5 / zoom, 0, Math.PI * 2); ctx.fill();
      }
      ctx.fillStyle = '#fff';
      for (const p of rm.points) { ctx.beginPath(); ctx.rect(p.x - h, p.y - h, 2 * h, 2 * h); ctx.fill(); ctx.stroke(); }
      ctx.restore();
    }
    for (const t of (AppState.planMarkup.trenches || [])) {
      if (!PlanMarkup.selectedIds.has(t.id) || t.points.length < 2) continue;
      ctx.save();
      ctx.lineWidth = 1.5 / zoom; ctx.strokeStyle = '#7c3aed';
      const h = 5 / zoom;
      ctx.fillStyle = 'rgba(124,58,237,0.45)';
      for (let i = 0; i < t.points.length - 1; i++) {
        const a = t.points[i], b = t.points[i + 1];
        ctx.beginPath(); ctx.arc((a.x + b.x) / 2, (a.y + b.y) / 2, 3.5 / zoom, 0, Math.PI * 2); ctx.fill();
      }
      ctx.fillStyle = '#fff';
      for (const p of t.points) { ctx.beginPath(); ctx.rect(p.x - h, p.y - h, 2 * h, 2 * h); ctx.fill(); ctx.stroke(); }
      ctx.restore();
    }
    const rot = this._rotateHandle();
    if (rot) {
      ctx.save();
      ctx.strokeStyle = '#2563eb'; ctx.fillStyle = '#fff'; ctx.lineWidth = 1.5 / zoom;
      const y0 = rot.el.type === 'substation' ? rot.el.y - PlanSubstation.bounds(rot.el).hy : rot.el.y;   // a substation's stem starts at its top, not across its rooms
      ctx.beginPath(); ctx.moveTo(rot.el.x, y0); ctx.lineTo(rot.hx, rot.hy); ctx.stroke();
      ctx.beginPath(); ctx.arc(rot.hx, rot.hy, 5 / zoom, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.restore();
    }
  },
});

// ─────────────────────────────────────────────────────────────────────────
// PLACE (point elements)
// ─────────────────────────────────────────────────────────────────────────
PlanTools.register({
  id: 'place', cursor: 'crosshair',
  _ghost: null,
  onActivate(opts) { this._type = opts.type; this._loadType = opts.loadType || null; this._ghost = null; this._sub = null; },
  cancel() { this._ghost = null; if (typeof PlanMarkup !== 'undefined') PlanTools.set('select'); },

  onMove(pt) {
    const s = PlanTools.snap(pt, { wantElements: false });
    this._ghost = s;
    if (this._type === 'substation') PlanSubstation.placeMove(this, s);
    PlanEngine.requestDraw({ fg: true });
  },

  onDown(pt) {
    const s = PlanTools.snap(pt, { wantElements: false });
    const type = this._type;
    const def = PLAN_DEFS.element(type);
    if (!def) return;
    if (type === 'substation') { PlanSubstation.placeDown(this, s); return; }   // made on release: a click drops the preset, a drag draws the size
    const el = {
      id: AppState.planGenId('pmel'),
      type, x: s.x, y: s.y, rotation: 0,
      name: type === 'load' && this._loadType ? PlanLoads.nextName(this._loadType) : PlanMarkup.nextName(type),
      reticId: null,
      props: type === 'load' && this._loadType ? PlanLoads.newProps(this._loadType, s.x, s.y) : PLAN_DEFS.defaults(type, s),
    };
    AppState.planMarkup.elements.push(el);
    PlanMarkup.selectOnly(el.id);
    if (typeof PlanMvErf !== 'undefined') PlanMvErf.afterPlaced([el]);   // a minisub dropped in an erf supplied at MV supplies it
    PlanMarkup.snapshot(); PlanMarkup.markDirty(); PlanMarkup.refreshProps();
    PlanEngine.requestDraw({ fg: true });
  },

  onUp() {
    if (this._type !== 'substation' || !this._sub) return;
    const el = PlanSubstation.placeUp(this);
    if (!el) return;
    PlanMarkup.selectOnly(el.id);
    PlanMarkup.snapshot(); PlanMarkup.markDirty(); PlanMarkup.refreshProps();
    PlanEngine.requestDraw({ fg: true });
  },

  onKey(e) { if (e.key === 'Escape') { this._sub = null; this.cancel(); return true; } return false; },

  drawOverlay(ctx, zoom) {
    if (this._type === 'substation') { PlanSubstation.placeOverlay(ctx, this, this._ghost, zoom); if (this._ghost) PlanTools._drawSnapRing(ctx, this._ghost.x, this._ghost.y, this._ghost.snapped, zoom); return; }
    if (!this._ghost) return;
    const def = PLAN_DEFS.element(this._type);
    const lt = this._type === 'load' && this._loadType ? PlanLoads.get(this._loadType) : null;
    const color = lt ? lt.color : def ? def.color : '#64748b';
    ctx.save();
    ctx.globalAlpha = 0.5;
    ctx.translate(this._ghost.x, this._ghost.y);
    PLAN_DEFS.drawElement(ctx, def, { sizePx: 12 / zoom, color, selected: false, strokeW: 1.5 / zoom });
    ctx.restore();
    PlanTools._drawSnapRing(ctx, this._ghost.x, this._ghost.y, this._ghost.snapped, zoom);
  },
});

// ─────────────────────────────────────────────────────────────────────────
// PLACE FROM DEMAND — a minisub / kiosk / erf in Demand that is not on the
// site plan yet ("Not placed yet") becomes a linked element at the click.
// ─────────────────────────────────────────────────────────────────────────
PlanTools.register({
  id: 'placeRetic', cursor: 'crosshair', _rowId: null, _type: null, _ghost: null,
  onActivate(opts) {
    this._rowId = opts && opts.rowId;
    const f = this._rowId && PlanSync._reticRow(this._rowId);
    this._type = f ? f.kind : null;
    this._ghost = null;
  },
  cancel() { this._ghost = null; },
  onMove(pt) { this._ghost = PlanTools.snap(pt, { wantElements: false }); PlanEngine.requestDraw({ fg: true }); },
  onDown(pt) {
    if (!this._type) { PlanTools.set('select'); return; }
    const s = PlanTools.snap(pt, { wantElements: false });
    const el = PlanSync.placeFromDemand(this._rowId, s.x, s.y);
    if (el) {
      PlanMarkup.selectOnly(el.id);
      PlanMarkup.snapshot(); PlanMarkup.markDirty(); PlanMarkup.refreshProps();
      if (typeof PlanUI !== 'undefined') PlanUI.renderPalette();  // drop it from the list
    }
    PlanEngine.requestDraw({ fg: true });
    PlanTools.set('select');   // one placement; pick the next from the list
  },
  onKey(e) { if (e.key === 'Escape') { PlanTools.set('select'); return true; } return false; },
  drawOverlay(ctx, zoom) {
    if (!this._ghost || !this._type) return;
    const def = PLAN_DEFS.element(this._type);
    ctx.save();
    ctx.globalAlpha = 0.5;
    ctx.translate(this._ghost.x, this._ghost.y);
    PLAN_DEFS.drawElement(ctx, def, { sizePx: 12 / zoom, color: def ? def.color : '#64748b', selected: false, strokeW: 1.5 / zoom });
    ctx.restore();
    PlanTools._drawSnapRing(ctx, this._ghost.x, this._ghost.y, this._ghost.snapped, zoom);
  },
});

// ─────────────────────────────────────────────────────────────────────────
// PLACE FROM SLD — adopt an existing SLD component (opts.sldId) as a linked
// plan element at the click point (ghost shows the mapped building symbol).
// ─────────────────────────────────────────────────────────────────────────
PlanTools.register({
  id: 'placeSld', cursor: 'crosshair', _sldId: null, _comp: null, _ghost: null,
  onActivate(opts) { this._sldId = opts && opts.sldId; this._comp = this._sldId ? AppState.components.get(this._sldId) : null; this._ghost = null; },
  cancel() { this._ghost = null; },
  _type() { return (this._comp && PLAN_DEFS.sldLinkTypes[this._comp.type]) || 'bd_db'; },
  onMove(pt) { this._ghost = PlanTools.snap(pt, { wantElements: false }); PlanEngine.requestDraw({ fg: true }); },
  onDown(pt) {
    if (!this._comp) { PlanTools.set('select'); return; }
    const s = PlanTools.snap(pt, { wantElements: false });
    const el = PlanSync.placeFromSld(this._comp.id, s.x, s.y);
    if (el) {
      PlanMarkup.selectOnly(el.id);
      PlanMarkup.snapshot(); PlanMarkup.markDirty();
      if (typeof PlanUI !== 'undefined') PlanUI.renderPalette();  // drop it from the unplaced list
    }
    PlanEngine.requestDraw({ fg: true });
    PlanTools.set('select');   // one placement; pick the next from the list
  },
  onKey(e) { if (e.key === 'Escape') { PlanTools.set('select'); return true; } return false; },
  drawOverlay(ctx, zoom) {
    if (!this._ghost || !this._comp) return;
    const type = this._type();
    ctx.save();
    ctx.globalAlpha = 0.5;
    ctx.translate(this._ghost.x, this._ghost.y);
    const half = PlanEngine.glyphHalf(type);
    if (typeof PlanSymbols !== 'undefined') {
      PlanSymbols.draw(ctx, type, { color: PLAN_DEFS.elementColor(type, AppState.planMarkup.styles), bg: '#fff', sizeWorld: half * 2 });
    }
    ctx.restore();
    PlanTools._drawSnapRing(ctx, this._ghost.x, this._ghost.y, this._ghost.snapped, zoom);
  },
});

// ─────────────────────────────────────────────────────────────────────────
// ROUTE (polyline; endpoints may be required to land on elements)
// ─────────────────────────────────────────────────────────────────────────
PlanTools.register({
  id: 'route', cursor: 'crosshair',
  _draft: null,   // {type, fromId, points:[{x,y,snappedTo}]}
  _hover: null,
  onActivate(opts) { this._type = opts.type; this._draft = null; this._hover = null; },
  cancel() { this._draft = null; this._hover = null; },

  // A click on a component is a connection, whether or not "Snap to placed
  // parts" is on: that setting only governs snapping, not what a route ends on.
  // The part nearest the cursor wins, not the topmost (a pole drawn over its
  // kiosk must not take the kiosk's cable).
  _snap(pt) {
    const el = PlanEngine.findElementsAt(pt, 12)[0];
    return el ? { ...PlanSubstation.anchor(el, pt), snapped: 'el', targetId: el.id } : PlanTools.snap(pt, { wantElements: false });
  },

  onMove(pt) {
    this._hover = this._snap(pt);
    PlanEngine.requestDraw({ fg: true });
  },

  onDown(pt) {
    const def = PLAN_DEFS.route(this._type);
    const requiresEnds = def && def.requiresEndpoints;
    const snapped = this._snap(pt);
    if (!this._draft) {
      if (requiresEnds && snapped.snapped !== 'el') {
        UI.toast(`${def.name} must start on a component.`, 'warn');
        return;
      }
      this._draft = {
        type: this._type,
        fromId: snapped.snapped === 'el' ? snapped.targetId : null,
        points: [{ x: snapped.x, y: snapped.y, snappedTo: snapped.targetId || undefined }],
      };
      return;
    }
    // Clicking an element ends the route (for endpoint-bound routes)
    if (snapped.snapped === 'el') {
      this._draft.points.push({ x: snapped.x, y: snapped.y, snappedTo: snapped.targetId });
      this._finalize(snapped.targetId);
      return;
    }
    this._draft.points.push({ x: snapped.x, y: snapped.y });
    PlanEngine.requestDraw({ fg: true });
  },

  onKey(e) {
    if (e.key === 'Escape') { this._draft = null; PlanEngine.requestDraw({ fg: true }); return true; }
    if (e.key === 'Enter') { this._finalize(null); return true; }
    return false;
  },

  _finalize(toId) {
    const d = this._draft;
    if (!d || d.points.length < 2) { this._draft = null; PlanEngine.requestDraw({ fg: true }); return; }
    const def = PLAN_DEFS.route(d.type);
    if (def && def.requiresEndpoints && (!d.fromId || !toId)) {
      UI.toast(`${def.name} must end on a component.`, 'warn');
      return; // keep drawing
    }
    const route = {
      id: AppState.planGenId('pmrt'),
      type: d.type,
      fromId: d.fromId || null,
      toId: toId || null,
      points: d.points.map(p => ({ x: p.x, y: p.y, ...(p.snappedTo ? { snappedTo: p.snappedTo } : {}) })),
      cableType: PLAN_DEFS.defaults(d.type).cableType || ((typeof PlanSync !== 'undefined' && PlanSync.defaultCableFor(d.type, d.fromId, d.toId)) || ''),
      curved: PlanTools.curvedByDefault(d.type),   // final circuits draw as splines
      props: {},
    };
    AppState.planMarkup.routes.push(route);
    // T-junction: if an endpoint lands mid-way along another route, split that
    // route there (insert a shared vertex) so the network is connected.
    this._tJunction(route.points[0], route.id);
    this._tJunction(route.points[route.points.length - 1], route.id);
    PlanMarkup.reconcileRoutes(new Set([route.fromId, route.toId].filter(Boolean)));   // an end on a substation stops at its outline
    this._draft = null;
    PlanMarkup.selectOnly(route.id);
    PlanMarkup.snapshot(); PlanMarkup.markDirty(); PlanMarkup.refreshProps();
    PlanEngine.requestDraw({ fg: true });
  },

  _tJunction(p, exceptId) {
    const tol = 6 / PlanEngine.view.zoom;
    for (const r of AppState.planMarkup.routes) {
      if (r.id === exceptId) continue;
      // Skip if the point already coincides with one of r's vertices.
      if (r.points.some(v => Math.hypot(v.x - p.x, v.y - p.y) <= tol)) continue;
      for (let s = 1; s < r.points.length; s++) {
        if (PlanEngine._distToSeg(p, r.points[s - 1], r.points[s]) <= tol) {
          r.points.splice(s, 0, { x: p.x, y: p.y });
          return; // one split per endpoint
        }
      }
    }
  },

  drawOverlay(ctx, zoom) {
    const def = PLAN_DEFS.route(this._type);
    const color = def ? def.color : '#3b82f6';
    if (this._draft) {
      ctx.save();
      ctx.strokeStyle = color; ctx.lineWidth = ((def && def.width) || 2) / zoom;
      ctx.setLineDash([6 / zoom, 4 / zoom]);
      ctx.beginPath();
      ctx.moveTo(this._draft.points[0].x, this._draft.points[0].y);
      for (let i = 1; i < this._draft.points.length; i++) ctx.lineTo(this._draft.points[i].x, this._draft.points[i].y);
      if (this._hover) ctx.lineTo(this._hover.x, this._hover.y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }
    if (this._hover) PlanTools._drawSnapRing(ctx, this._hover.x, this._hover.y, this._hover.snapped, zoom);
  },
});

// ─────────────────────────────────────────────────────────────────────────
// CALIBRATE (2 clicks + real distance)
// ─────────────────────────────────────────────────────────────────────────
PlanTools.register({
  id: 'calibrate', cursor: 'crosshair',
  _p1: null, _hover: null, _busy: false,
  // opts.dxfId: check that DXF against a known length instead — the DXF is
  // re-scaled to match, the floor's scale is left alone (unless it came from
  // that DXF alone).
  _dxfId: null,
  onActivate(opts) { this._p1 = null; this._hover = null; this._busy = false; this._dxfId = (opts && opts.dxfId) || null; },
  cancel() { this._p1 = null; this._hover = null; },

  // Only DXF geometry snaps here (wall ends, corners): never the grid, which
  // is measured in the very scale being set.
  _snapDxf(pt) {
    if (typeof PlanDxfImport === 'undefined' || AppState.planMarkup.settings.snapDxf === false) return pt;
    const d = PlanDxfImport.snap(pt, 10 / PlanEngine.view.zoom);
    return d ? { x: d.x, y: d.y } : pt;
  },
  onMove(pt) { this._hover = this._snapDxf(pt); if (this._p1) PlanEngine.requestDraw({ fg: true }); },

  async onDown(pt) {
    if (this._busy) return;
    pt = this._snapDxf(pt);
    if (!this._p1) { this._p1 = { x: pt.x, y: pt.y }; return; }
    const p1 = this._p1, p2 = { x: pt.x, y: pt.y };
    const pxDist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    if (pxDist < 1) { this._p1 = null; return; }
    this._busy = true;
    // Ask once this touch has lifted, so its pointerup / emulated mouse events
    // finish on the plan rather than on the dialog.
    await new Promise((res) => {
      const done = () => { document.removeEventListener('pointerup', done, true); document.removeEventListener('pointercancel', done, true); res(); };
      document.addEventListener('pointerup', done, true); document.addEventListener('pointercancel', done, true);
      setTimeout(done, 600);
    });
    const f0 = PlanEngine.factor();
    const desc = this._dxfId && typeof PlanDxfImport !== 'undefined' ? PlanDxfImport.byId(this._dxfId) : null;
    const now = f0 ? ` It measures ${(pxDist * f0).toFixed(2)} m now.` : '';
    const prev = desc ? (f0 ? (pxDist * f0).toFixed(2) : '') : (AppState.planMarkup.scale ? String(AppState.planMarkup.scale.realDist) : '');
    const ans = await UI.prompt(`Real distance between the two points (metres):${now}`, prev || '');
    this._busy = false;
    this._p1 = null;
    const realDist = parseFloat(ans);
    if (!ans || !isFinite(realDist) || realDist <= 0) { PlanEngine.requestDraw({ fg: true }); return; }
    if (desc && f0 && desc.unitM) {
      const ratio = realDist / (pxDist * f0);
      PlanDxfImport.setUnits(desc, desc.unitM * ratio, { keepBase: true });
      PlanMarkup.snapshot(); PlanMarkup.markDirty();
      PlanMarkup.updateScaleReadout();
      if (typeof PlanUI !== 'undefined') { PlanUI.renderPalette(); PlanUI.renderProps(); }
      PlanEngine.requestDraw({ all: true });
      UI.toast(Math.abs(ratio - 1) < 0.001 ? `"${desc.name}" is to scale.` : `"${desc.name}" re-scaled × ${ratio.toFixed(4)} to match.`, 'success');
      PlanTools.set('select');
      return;
    }
    const old = AppState.planMarkup.scale;
    const factor = realDist / pxDist;
    // Calibrating a floor that was scaled automatically (a sports field on a
    // blank plan): what was drawn can keep its size in metres, or stretch
    // with the new scale like everything else on a plan.
    if (old && old.source === 'auto' && old.factor && Math.abs(old.factor / factor - 1) > 0.001 && this._hasDrawn()) {
      const keep = await UI.confirm('What is already on this floor was drawn at the automatic scale set on the blank plan.\n\n'
        + 'Keep it at its size in metres (the sports field stays 105 × 68 m, say) and move it onto the drawing afterwards, '
        + 'or let it scale with the drawing?', { title: 'Calibrating an automatic scale', okText: 'Keep its size in metres', cancelText: 'Scale with the drawing' });
      if (keep) this._rescaleDrawn(old.factor / factor);
    }
    AppState.planMarkup.scale = { p1, p2, realDist, pxDist, factor };
    PlanMarkup.snapshot(); PlanMarkup.markDirty();
    PlanMarkup.updateScaleReadout();
    PlanEngine.requestDraw({ all: true });
    PlanTools.set('select');
  },

  // The floor's own markup (not the underlays): zones, devices, routes, text.
  _drawnLists() {
    const pm = AppState.planMarkup;
    return ['rooms', 'elements', 'routes', 'trenches', 'crossings', 'texts', 'measurements'].map(k => pm[k]).filter(Array.isArray);
  },
  _hasDrawn() { return this._drawnLists().some(a => a.length); },
  // Scale every drawn item by k about their common centre, so each keeps its
  // size in metres when the floor's metres-per-pixel changes by 1/k.
  _rescaleDrawn(k) {
    const pts = [];
    const each = (fn) => {
      for (const list of this._drawnLists()) for (const it of list) {
        if (Array.isArray(it.points)) for (const p of it.points) if (p && isFinite(p.x) && isFinite(p.y)) fn(p);
        if (isFinite(it.x) && isFinite(it.y)) fn(it);
      }
    };
    each(p => pts.push(p));
    if (!pts.length) return;
    const cx = pts.reduce((a, p) => a + p.x, 0) / pts.length, cy = pts.reduce((a, p) => a + p.y, 0) / pts.length;
    each(p => { p.x = cx + (p.x - cx) * k; p.y = cy + (p.y - cy) * k; });
  },

  onKey(e) { if (e.key === 'Escape') { this._p1 = null; PlanEngine.requestDraw({ fg: true }); return true; } return false; },

  drawOverlay(ctx, zoom) {
    if (this._p1) {
      ctx.save();
      ctx.strokeStyle = '#e11d48'; ctx.lineWidth = 2 / zoom;
      ctx.setLineDash([5 / zoom, 4 / zoom]);
      ctx.beginPath(); ctx.moveTo(this._p1.x, this._p1.y);
      if (this._hover) ctx.lineTo(this._hover.x, this._hover.y);
      ctx.stroke(); ctx.setLineDash([]);
      const r = 4 / zoom;
      ctx.fillStyle = '#e11d48';
      ctx.beginPath(); ctx.arc(this._p1.x, this._p1.y, r, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    }
  },
});

// ─────────────────────────────────────────────────────────────────────────
// Shared polyline draft tool factory (TRENCH, MEASURE) — click to add points,
// Enter/double-click to finish, Esc to abort.
// ─────────────────────────────────────────────────────────────────────────
function makePolylineTool(id, color, commit) {
  return {
    id, cursor: 'crosshair', _pts: null, _hover: null,
    onActivate(opts) { this._opts = opts || {}; this._pts = null; this._hover = null; },
    cancel() { this._pts = null; this._hover = null; },
    onMove(pt) { this._hover = PlanTools.snap(pt); PlanEngine.requestDraw({ fg: true }); },
    onDown(pt) {
      const s = PlanTools.snap(pt);
      if (!this._pts) this._pts = [{ x: s.x, y: s.y }];
      else this._pts.push({ x: s.x, y: s.y });
      PlanEngine.requestDraw({ fg: true });
    },
    onKey(e) {
      if (e.key === 'Escape') { this._pts = null; PlanEngine.requestDraw({ fg: true }); return true; }
      if (e.key === 'Enter') { this._finish(); return true; }
      return false;
    },
    _finish() {
      if (this._pts && this._pts.length >= 2) commit(this._pts.slice(), this._opts);
      this._pts = null;
      PlanEngine.requestDraw({ fg: true });
    },
    drawOverlay(ctx, zoom) {
      if (this._pts) {
        ctx.save();
        ctx.strokeStyle = color; ctx.lineWidth = 2 / zoom;
        ctx.setLineDash([6 / zoom, 4 / zoom]);
        ctx.beginPath();
        ctx.moveTo(this._pts[0].x, this._pts[0].y);
        for (let i = 1; i < this._pts.length; i++) ctx.lineTo(this._pts[i].x, this._pts[i].y);
        if (this._hover) ctx.lineTo(this._hover.x, this._hover.y);
        ctx.stroke(); ctx.setLineDash([]);
        ctx.restore();
      }
      if (this._hover) PlanTools._drawSnapRing(ctx, this._hover.x, this._hover.y, this._hover.snapped, zoom);
    },
  };
}

// TRENCH — excavation band (opts.type = excType)
PlanTools.register(makePolylineTool('trench', '#7c3aed', (pts, opts) => {
  const excType = (opts && opts.type) || 'LV/SL';
  const t = {
    id: AppState.planGenId('pmtr'),
    name: PlanMarkup.nextCounter('_trench', 'T'),
    excType, points: pts, widthOverride: null, depthOverride: null,
  };
  // the road it runs along: its size follows that road's section where the section has trench sizes of its own (RoadSections.trenchSize)
  const rid = typeof RoadSections !== 'undefined' ? RoadSections.roadNear(pts, PlanEngine.factor(), AppState.planMarkup.routes) : null;
  if (rid) t.roadId = rid;
  AppState.planMarkup.trenches.push(t);
  PlanMarkup.selectOnly(t.id);
  PlanMarkup.snapshot(); PlanMarkup.markDirty(); PlanMarkup.refreshProps();
}));

// MEASURE — persisted dimension line/polyline. opts.type 'area' measures an area instead: the points close into an
// outline (`area: true`) labelled with its area and perimeter.
(() => {
  const tool = makePolylineTool('measurement', '#0ea5e9', (pts, opts) => {
    const area = !!(opts && opts.type === 'area');
    if (area && pts.length < 3) { UI.toast('An area needs at least 3 points.', 'warn'); return; }
    const m = { id: AppState.planGenId('pmms'), points: pts };
    if (area) m.area = true;
    AppState.planMarkup.measurements.push(m);
    PlanMarkup.snapshot(); PlanMarkup.markDirty();
  });
  const base = tool.drawOverlay;
  // While drawing: the outline closes back to the first point (area) and the running length or area is shown at the pointer.
  tool.drawOverlay = function (ctx, zoom) {
    const area = this._opts && this._opts.type === 'area';
    const pts = this._pts ? this._pts.concat(this._hover ? [this._hover] : []) : null;
    if (area && pts && pts.length >= 3) {
      ctx.save();
      ctx.beginPath(); ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
      ctx.closePath();
      ctx.globalAlpha = 0.1; ctx.fillStyle = '#0ea5e9'; ctx.fill(); ctx.globalAlpha = 1;
      ctx.strokeStyle = '#0ea5e9'; ctx.lineWidth = 1 / zoom; ctx.setLineDash([3 / zoom, 3 / zoom]);
      ctx.beginPath(); ctx.moveTo(pts[pts.length - 1].x, pts[pts.length - 1].y); ctx.lineTo(pts[0].x, pts[0].y); ctx.stroke();
      ctx.restore();
    }
    base.call(this, ctx, zoom);
    if (pts && pts.length >= 2 && this._hover) {
      const txt = area ? (pts.length >= 3 ? PlanEngine.areaLabel(PlanEngine._polyArea(pts)) : '') : PlanEngine.lenLabel(PlanEngine._polyLen(pts));
      if (txt) {
        ctx.save();
        ctx.font = `600 ${11 / zoom}px system-ui, sans-serif`; ctx.fillStyle = '#0369a1';
        ctx.fillText(txt, this._hover.x + 10 / zoom, this._hover.y - 8 / zoom);
        ctx.restore();
      }
    }
  };
  PlanTools.register(tool);
})();

// ROOM — closed-polygon zone (Enter closes; needs ≥3 points). opts.type 'outdoor'
// makes it an outdoor area for the lighting calculation.
(() => {
const roomTool = makePolylineTool('room', PLAN_DEFS.room.stroke, (pts, opts) => {
  if (pts.length < 3) { UI.toast('A room needs at least 3 points.', 'warn'); return; }
  const outdoor = !!(opts && opts.type === 'outdoor');
  const retic = (AppState.planMarkup.settings || {}).domain === 'retic';
  if (typeof PlanSpace !== 'undefined') {
    if (outdoor) { PlanSpace.addOutdoor(pts); return; }
    if (!retic && PlanSpace.buildingsInside(pts).length) { PlanSpace.addOutdoor(pts, true); return; }
  }
  // An indoor room: the corners clicked are its inside, and its walls are built outside them (plan-walls.js).
  if (!outdoor && typeof PlanWalls !== 'undefined' && PlanWalls.wallsOn() && PlanEngine.factor()) {
    const rm = PlanWalls.roomFromOutline(pts);
    if (!rm) { UI.toast('That room is too small for its walls.', 'warn', 4000); return; }
    PlanMarkup.selectOnly(rm.id);
    PlanMarkup.snapshot(); PlanMarkup.markDirty(); PlanMarkup.refreshProps();
    PlanEngine.requestDraw({ fg: true });
    return;
  }
  const r = { id: AppState.planGenId('pmrm'), name: PlanMarkup.nextCounter(outdoor ? '_outdoor' : '_room', outdoor ? 'Area ' : 'Room '), points: pts, color: null };
  if (outdoor) r.kind = 'outdoor';
  AppState.planMarkup.rooms.push(r);
  PlanMarkup.selectOnly(r.id);
  PlanMarkup.snapshot(); PlanMarkup.markDirty(); PlanMarkup.refreshProps();
});
// Outdoor area: press, drag and let go draws a rectangle; clicks still draw any outline.
const base = { down: roomTool.onDown, move: roomTool.onMove, over: roomTool.drawOverlay, off: roomTool.cancel, on: roomTool.onActivate };
const rectOf = (a, b) => [{ x: a.x, y: a.y }, { x: b.x, y: a.y }, { x: b.x, y: b.y }, { x: a.x, y: b.y }];
const far = (a, b) => Math.hypot(a.x - b.x, a.y - b.y) > 8 / PlanEngine.view.zoom;
Object.assign(roomTool, {
  _press: null, _drag: false,
  onActivate(opts) { base.on.call(this, opts); this._press = null; this._drag = false; },
  cancel() { base.off.call(this); this._press = null; this._drag = false; },
  onDown(pt, e) {
    base.down.call(this, pt, e);
    this._press = this._opts && this._opts.type === 'outdoor' && this._pts.length === 1 ? this._pts[0] : null;
    this._drag = false;
  },
  onMove(pt, e) { base.move.call(this, pt, e); if (this._press && far(this._hover, this._press)) this._drag = true; },
  onUp(pt) {
    const a = this._press, drag = this._drag; this._press = null; this._drag = false;
    if (!a || !drag || !this._pts || this._pts.length !== 1) return;
    const b = PlanTools.snap(pt), z = PlanEngine.view.zoom;
    if (Math.abs(b.x - a.x) < 4 / z || Math.abs(b.y - a.y) < 4 / z) return;
    this._pts = null;
    PlanSpace.addOutdoor(rectOf(a, b));
  },
  drawOverlay(ctx, zoom) {
    if (!(this._press && this._drag && this._hover)) { base.over.call(this, ctx, zoom); return; }
    const a = this._press, h = this._hover, f = PlanEngine.factor();
    ctx.save();
    ctx.beginPath(); rectOf(a, h).forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y))); ctx.closePath();
    ctx.fillStyle = 'rgba(22,163,74,0.15)'; ctx.fill(); ctx.strokeStyle = '#16a34a'; ctx.lineWidth = 2 / zoom; ctx.stroke();
    if (f) {
      const w = Math.abs(h.x - a.x) * f, d = Math.abs(h.y - a.y) * f;
      ctx.font = `${12 / zoom}px system-ui, sans-serif`; ctx.fillStyle = '#0f172a'; ctx.textAlign = 'center';
      ctx.fillText(`${w.toFixed(2)} × ${d.toFixed(2)} m`, (a.x + h.x) / 2, (a.y + h.y) / 2);
    }
    ctx.restore();
    PlanTools._drawSnapRing(ctx, h.x, h.y, h.snapped, zoom);
  },
});
PlanTools.register(roomTool);
})();


// PERIMETER — an open (or closed, in its panel) fence line for the lighting calculation
PlanTools.register(makePolylineTool('perimeter', '#7c3aed', (pts, opts) => {
  const escape = !!(opts && opts.type === 'escape'), obtr = !!(opts && opts.type === 'obtrusive');
  if (pts.length < 2) { UI.toast(`${escape ? 'An escape route' : obtr ? 'An obtrusive-light check' : 'A perimeter'} needs at least 2 points.`, 'warn'); return; }
  const r = { id: AppState.planGenId('pmrm'), name: PlanMarkup.nextCounter(escape ? '_escape' : obtr ? '_obtrusive' : '_perimeter', escape ? 'Route ' : obtr ? 'Check ' : 'Fence '), points: pts, color: null, kind: escape ? 'escape' : obtr ? 'obtrusive' : 'perimeter' };
  AppState.planMarkup.rooms.push(r);
  PlanMarkup.selectOnly(r.id);
  PlanMarkup.snapshot(); PlanMarkup.markDirty(); PlanMarkup.refreshProps();
}));

// ─────────────────────────────────────────────────────────────────────────
// CROSSING — 2-click road crossing
// ─────────────────────────────────────────────────────────────────────────
PlanTools.register({
  id: 'crossing', cursor: 'crosshair', _p1: null, _hover: null,
  onActivate() { this._p1 = null; this._hover = null; },
  cancel() { this._p1 = null; this._hover = null; },
  onMove(pt) { this._hover = PlanTools.snap(pt); if (this._p1) PlanEngine.requestDraw({ fg: true }); },
  onDown(pt) {
    const s = PlanTools.snap(pt);
    if (!this._p1) { this._p1 = { x: s.x, y: s.y }; return; }
    if (Math.hypot(s.x - this._p1.x, s.y - this._p1.y) < 1e-6) return;
    // every duct set on the bar, side by side along the line (one crossing each, sharing a group)
    const list = PlanCrossings.create(this._p1, { x: s.x, y: s.y }, PlanCrossings.opts());
    this._p1 = null;
    PlanMarkup.setSelection(list.map(c => c.id));
    PlanMarkup.snapshot(); PlanMarkup.markDirty(); PlanMarkup.refreshProps();
    PlanEngine.requestDraw({ fg: true });
  },
  onKey(e) { if (e.key === 'Escape') { this._p1 = null; PlanEngine.requestDraw({ fg: true }); return true; } return false; },
  drawOverlay(ctx, zoom) {
    if (this._p1 && this._hover) {                                                  // every duct on the bar, previewed side by side along the line
      const o = PlanCrossings.opts(), ducts = PlanCrossings.sizesOf(o).map(size => ({ size, p1: null, p2: null }));
      if (ducts.length > 1) PlanCrossings.layOut(ducts, this._p1, this._hover, o.sp); else { ducts[0].p1 = this._p1; ducts[0].p2 = this._hover; }
      ctx.save(); ctx.setLineDash([5 / zoom, 4 / zoom]);
      for (const d of ducts) { const st = (PLAN_DEFS.crossings.style || {})[d.size] || { color: PLAN_DEFS.crossings.color, width: 3 };
        ctx.strokeStyle = st.color; ctx.lineWidth = st.width / zoom; ctx.beginPath(); ctx.moveTo(d.p1.x, d.p1.y); ctx.lineTo(d.p2.x, d.p2.y); ctx.stroke(); }
      ctx.restore();
    }
    if (this._hover) PlanTools._drawSnapRing(ctx, this._hover.x, this._hover.y, this._hover.snapped, zoom);
  },
});

// ─────────────────────────────────────────────────────────────────────────
// TEXT — click to place, prompt for content
// ─────────────────────────────────────────────────────────────────────────
PlanTools.register({
  id: 'text', cursor: 'text', _busy: false,
  onActivate() { this._busy = false; },
  cancel() {},
  async onDown(pt) {
    if (this._busy) return;
    this._busy = true;
    const val = await UI.prompt('Text label:', '');
    this._busy = false;
    if (!val) return;
    const d = PLAN_DEFS.annotations.text.defaults;
    const tx = { id: AppState.planGenId('pmtx'), x: pt.x, y: pt.y, text: val, fontSize: d.fontSize, color: d.color };
    AppState.planMarkup.texts.push(tx);
    PlanMarkup.selectOnly(tx.id);
    PlanMarkup.snapshot(); PlanMarkup.markDirty(); PlanMarkup.refreshProps();
    PlanEngine.requestDraw({ fg: true });
  },
  onKey(e) { if (e.key === 'Escape') { PlanTools.set('select'); return true; } return false; },
});

// ─────────────────────────────────────────────────────────────────────────
// NUDGE PLAN — drag a background plan to reposition it (opts.planId)
// ─────────────────────────────────────────────────────────────────────────
PlanTools.register({
  id: 'nudgeplan', cursor: 'move', _drag: null,
  // opts.planId → a background image; opts.dxfId → an imported DXF drawing.
  onActivate(opts) { this._planId = opts && opts.planId; this._dxfId = opts && opts.dxfId; this._drag = null; },
  cancel() { this._drag = null; },
  onDown(pt) {
    const p = PlanTools.bgTarget(this._planId, this._dxfId);
    if (!p) return;
    this._drag = { p, from: pt, startX: p.offX || 0, startY: p.offY || 0 };
  },
  onMove(pt) {
    if (!this._drag) return;
    this._drag.p.offX = this._drag.startX + (pt.x - this._drag.from.x);
    this._drag.p.offY = this._drag.startY + (pt.y - this._drag.from.y);
    PlanEngine.requestDraw({ bg: true });
  },
  onUp() {
    if (this._drag) { PlanMarkup.snapshot(); PlanMarkup.markDirty(); }
    this._drag = null;
  },
  onKey(e) { if (e.key === 'Escape') { PlanTools.set('select'); return true; } return false; },
});

// ─────────────────────────────────────────────────────────────────────────
// ALIGN PLAN — 2-point registration (opts.planId). Click order:
//   1 feature on the plan  → 2 where it belongs  → 3 second feature → 4 where.
// Solves a similarity (scale+rotation+translation) so the two features land
// on the two destination points; bakes it into offX/offY/rotation/scaleAdj.
// ─────────────────────────────────────────────────────────────────────────
PlanTools.register({
  id: 'align', cursor: 'crosshair', _clicks: null, _hover: null,
  // opts.planId → a background image; opts.dxfId → an imported DXF.
  // opts.keepScale → rotate + move only (a true-scale DXF must not be
  // stretched to fit a traced raster).
  onActivate(opts) {
    this._planId = opts && opts.planId; this._dxfId = opts && opts.dxfId;
    this._keepScale = !!(opts && opts.keepScale);
    this._clicks = []; this._hover = null;
    UI.toast(`Align${this._keepScale ? ' (keep scale)' : ''}: click a feature on the ${this._dxfId ? 'DXF' : 'plan'}, then where it belongs (×2).`, 'info');
  },
  cancel() { this._clicks = []; },
  // Source clicks (1st, 3rd) snap to the drawing being aligned; destination
  // clicks snap to everything else.
  _snapClick(pt) {
    const src = this._clicks.length % 2 === 0;
    if (this._dxfId && typeof PlanDxfImport !== 'undefined') {
      const d = PlanDxfImport.snap(pt, 10 / PlanEngine.view.zoom, src ? { only: this._dxfId } : { exclude: this._dxfId });
      if (d) return { x: d.x, y: d.y, snapped: 'dxf' };
      if (src) return { x: pt.x, y: pt.y, snapped: null };
    }
    return src ? { x: pt.x, y: pt.y, snapped: null } : PlanTools.snap(pt, { wantDxf: !this._dxfId });
  },
  onMove(pt) { this._hover = this._snapClick(pt); PlanEngine.requestDraw({ fg: true }); },
  onDown(pt) {
    const s = this._snapClick(pt);
    this._clicks.push({ x: s.x, y: s.y });
    if (this._clicks.length === 4) this._solve();
    PlanEngine.requestDraw({ fg: true });
  },
  onKey(e) { if (e.key === 'Escape') { this._clicks = []; PlanTools.set('select'); return true; } return false; },
  _solve() {
    const p = PlanTools.bgTarget(this._planId, this._dxfId);
    const [src1, dst1, src2, dst2] = this._clicks;
    this._clicks = [];
    if (!p) return;
    // Source clicks are world points on the plan's current rendering → image px.
    const s1 = PlanEngine.planWorldToImage(p, src1.x, src1.y);
    const s2 = PlanEngine.planWorldToImage(p, src2.x, src2.y);
    const vsx = s2.x - s1.x, vsy = s2.y - s1.y;
    const vdx = dst2.x - dst1.x, vdy = dst2.y - dst1.y;
    const ls = Math.hypot(vsx, vsy);
    if (ls < 1e-6) { UI.toast('Pick two distinct plan features.', 'warn'); return; }
    const keep = this._keepScale;
    const scale = keep ? ((typeof p.scaleAdj === 'number' && p.scaleAdj > 0) ? p.scaleAdj : 1) : Math.hypot(vdx, vdy) / ls;
    const theta = Math.atan2(vdy, vdx) - Math.atan2(vsy, vsx);
    const c = Math.cos(theta), sn = Math.sin(theta);
    // off = dst - scale·R(theta)·src — through the first pair, or (scale
    // held) through the pairs' midpoints so the residual splits evenly.
    const sa = keep ? { x: (s1.x + s2.x) / 2, y: (s1.y + s2.y) / 2 } : s1;
    const da = keep ? { x: (dst1.x + dst2.x) / 2, y: (dst1.y + dst2.y) / 2 } : dst1;
    p.offX = da.x - scale * (sa.x * c - sa.y * sn);
    p.offY = da.y - scale * (sa.x * sn + sa.y * c);
    p.rotation = ((theta * 180 / Math.PI) % 360 + 360) % 360;
    p.scaleAdj = scale;
    PlanMarkup.snapshot(); PlanMarkup.markDirty();
    PlanEngine.requestDraw({ all: true });
    let msg = (this._dxfId ? 'DXF' : 'Plan') + ' aligned.';
    if (keep) {
      const err = Math.abs(Math.hypot(vdx, vdy) - ls * scale) * (PlanEngine.factor() || 0);
      if (err > 0.05) msg += ` The two distances differ by ${err.toFixed(2)} m — check the scale of the other drawing.`;
    }
    UI.toast(msg, 'success');
    PlanTools.set('select');
  },
  drawOverlay(ctx, zoom) {
    if (this._hover && this._hover.snapped) PlanTools._drawSnapRing(ctx, this._hover.x, this._hover.y, this._hover.snapped, zoom);
    const cols = ['#22c55e', '#22c55e', '#f59e0b', '#f59e0b'];
    this._clicks.forEach((p, i) => {
      ctx.save(); ctx.fillStyle = cols[i]; ctx.strokeStyle = '#fff'; ctx.lineWidth = 1 / zoom;
      ctx.beginPath(); ctx.arc(p.x, p.y, 5 / zoom, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.restore();
    });
    // link src→dst pairs
    ctx.save(); ctx.strokeStyle = '#64748b'; ctx.lineWidth = 1 / zoom; ctx.setLineDash([4 / zoom, 3 / zoom]);
    if (this._clicks.length >= 2) { ctx.beginPath(); ctx.moveTo(this._clicks[0].x, this._clicks[0].y); ctx.lineTo(this._clicks[1].x, this._clicks[1].y); ctx.stroke(); }
    if (this._clicks.length >= 4) { ctx.beginPath(); ctx.moveTo(this._clicks[2].x, this._clicks[2].y); ctx.lineTo(this._clicks[3].x, this._clicks[3].y); ctx.stroke(); }
    ctx.setLineDash([]); ctx.restore();
  },
});

// Evenly-spaced points along a polyline, starting at the first vertex.
PlanTools._interpolate = function (pts, step) {
  const out = [{ x: pts[0].x, y: pts[0].y }];
  let carry = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const dx = b.x - a.x, dy = b.y - a.y;
    const segLen = Math.hypot(dx, dy);
    if (segLen === 0) continue;
    const ux = dx / segLen, uy = dy / segLen;
    let d = step - carry;
    while (d <= segLen + 1e-6) { out.push({ x: a.x + ux * d, y: a.y + uy * d }); d += step; }
    carry = segLen - (d - step);
  }
  return out;
};

// ─────────────────────────────────────────────────────────────────────────
// CROP — drag a rectangle to set the export crop box
// ─────────────────────────────────────────────────────────────────────────
PlanTools.register({
  id: 'crop', cursor: 'crosshair', _start: null, _draft: null,
  onActivate() { this._start = null; this._draft = null; },
  cancel() { this._start = null; this._draft = null; },
  onDown(pt) { this._start = { x: pt.x, y: pt.y }; this._draft = null; },
  onMove(pt) {
    if (!this._start) return;
    this._draft = this._rect(this._start, pt);
    PlanEngine.requestDraw({ fg: true });
  },
  onUp(pt) {
    if (!this._start) return;
    const r = this._rect(this._start, pt);
    this._start = null; this._draft = null;
    if (r.w < 2 || r.h < 2) { AppState.planMarkup.cropBox = null; } // tiny drag clears crop
    else AppState.planMarkup.cropBox = r;
    PlanMarkup.snapshot(); PlanMarkup.markDirty();
    PlanEngine.requestDraw({ all: true });
  },
  onKey(e) { if (e.key === 'Escape') { this._start = null; this._draft = null; PlanTools.set('select'); return true; } return false; },
  _rect(a, b) { return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) }; },
  drawOverlay(ctx, zoom) {
    const r = this._draft;
    if (!r) return;
    ctx.save();
    ctx.strokeStyle = '#0ea5e9'; ctx.lineWidth = 1.5 / zoom;
    ctx.setLineDash([6 / zoom, 4 / zoom]);
    ctx.strokeRect(r.x, r.y, r.w, r.h);
    ctx.setLineDash([]);
    ctx.restore();
  },
});

// ─────────────────────────────────────────────────────────────────────────
// FREEZE LAYER — click any DXF item to hide its whole layer (AutoCAD LAYFRZ)
// ─────────────────────────────────────────────────────────────────────────
PlanTools.register({
  id: 'layerfreeze', cursor: 'crosshair',
  onDown(pt) {
    const r = 10 / Math.max(PlanEngine.view.zoom, 1e-6);
    const name = PlanDxfImport.freezeLayerAt(pt, r);
    UI.toast(name ? `Layer "${name}" frozen. Undo brings it back; Underlays › Layers & blocks lists every layer.` : 'No drawing item there — click right on a line, text or block.', name ? 'success' : 'info', 3500);
  },
  onKey(e) { if (e.key === 'Escape') { PlanTools.set('select'); return true; } return false; },
});

// ─────────────────────────────────────────────────────────────────────────
// ROOF KEEP-OUT — click the corners of an area of a roof the modules must avoid (the first corner picks the roof);
// Enter or a click on the first corner closes it, Backspace takes a corner back, Esc cancels.
// ─────────────────────────────────────────────────────────────────────────
PlanTools.register({
  id: 'roofkeepout', cursor: 'crosshair', _pts: [], _cur: null, _roof: null,
  onActivate() { this._pts = []; this._cur = null; this._roof = null; },
  cancel() { this._pts = []; this._cur = null; this._roof = null; PlanEngine.requestDraw({ fg: true }); },
  onDown(pt) {
    const q = PlanTools.snap(pt, { wantElements: false }) || pt;
    if (!this._pts.length) {
      const roof = typeof PlanSolarArray !== 'undefined' ? PlanSolarArray.roofAt(q) : null;
      if (!roof) { UI.toast('Start inside a roof: the area belongs to the roof it starts on.', 'info', 3000); return; }
      this._roof = roof;
    }
    const tol = 10 / Math.max(PlanEngine.view.zoom, 1e-6);
    if (this._pts.length >= 3 && Math.hypot(q.x - this._pts[0].x, q.y - this._pts[0].y) <= tol) { this._finish(); return; }
    this._pts.push({ x: q.x, y: q.y }); PlanEngine.requestDraw({ fg: true });
  },
  onMove(pt) { this._cur = PlanTools.snap(pt, { wantElements: false }) || pt; if (this._pts.length) PlanEngine.requestDraw({ fg: true }); },
  _finish() {
    if (this._pts.length < 3) { UI.toast('A keep-out area needs at least three corners.', 'warn', 3000); return true; }
    const roof = this._roof, k = PlanSolar.addKeepout(roof, this._pts);
    this._pts = []; this._cur = null; this._roof = null;
    if (typeof RoofEditor !== 'undefined' && RoofEditor.on) { Roof3D.sel = { roof: roof.id }; RoofEditor.setTool('select'); Roof3D.refresh(); } else PlanTools.set('select');
    return !!k;
  },
  onKey(e) {
    if (e.key === 'Escape') { this.cancel(); if (typeof RoofEditor !== 'undefined' && RoofEditor.on) RoofEditor.setTool('select'); else PlanTools.set('select'); return true; }
    if (e.key === 'Enter') return this._finish();
    if (e.key === 'Backspace' && this._pts.length) { this._pts.pop(); if (!this._pts.length) this._roof = null; PlanEngine.requestDraw({ fg: true }); return true; }
    return false;
  },
  drawOverlay(ctx, zoom) {
    if (!this._pts.length) return;
    ctx.save(); ctx.strokeStyle = '#b91c1c'; ctx.lineWidth = 1.5 / zoom; ctx.setLineDash([6 / zoom, 4 / zoom]);
    ctx.beginPath(); ctx.moveTo(this._pts[0].x, this._pts[0].y);
    for (const p of this._pts.slice(1)) ctx.lineTo(p.x, p.y);
    if (this._cur) ctx.lineTo(this._cur.x, this._cur.y);
    ctx.stroke(); ctx.setLineDash([]); ctx.fillStyle = '#b91c1c';
    for (const p of this._pts) { ctx.beginPath(); ctx.arc(p.x, p.y, 3.5 / zoom, 0, 7); ctx.fill(); }
    ctx.restore();
  },
});

// ─────────────────────────────────────────────────────────────────────────
// WORKING AREA — drag a rectangle, or click polygon corners (Enter / first point closes)
// ─────────────────────────────────────────────────────────────────────────
PlanTools.register({
  id: 'workarea', cursor: 'crosshair', _mode: 'rect', _start: null, _pts: [], _cur: null,
  onActivate(o) { this._mode = (o && o.mode) || 'rect'; this._start = null; this._pts = []; this._cur = null; },
  cancel() { this._start = null; this._pts = []; this._cur = null; },
  onDown(pt) {
    if (this._mode === 'rect') { this._start = { x: pt.x, y: pt.y }; return; }
    const tol = 10 / Math.max(PlanEngine.view.zoom, 1e-6);
    if (this._pts.length >= 3 && Math.hypot(pt.x - this._pts[0].x, pt.y - this._pts[0].y) <= tol) { this._finish(); return; }
    this._pts.push({ x: pt.x, y: pt.y }); PlanEngine.requestDraw({ fg: true });
  },
  onMove(pt) { this._cur = { x: pt.x, y: pt.y }; if (this._start || this._pts.length) PlanEngine.requestDraw({ fg: true }); },
  onUp(pt) {
    if (this._mode !== 'rect' || !this._start) return;
    const a = this._start; this._start = null;
    if (Math.abs(pt.x - a.x) < 4 || Math.abs(pt.y - a.y) < 4) return;
    PlanWorkArea.set(PlanWorkArea.rect(a, pt)); PlanTools.set('select');
  },
  _finish() {
    if (this._pts.length < 3) { UI.toast('A working area needs at least three corners.', 'warn', 3000); return true; }
    const pts = this._pts; this._pts = []; PlanWorkArea.set(pts); PlanTools.set('select'); return true;
  },
  onKey(e) {
    if (e.key === 'Escape') { this.cancel(); PlanTools.set('select'); return true; }
    if (e.key === 'Enter' && this._mode === 'poly') return this._finish();
    if (e.key === 'Backspace' && this._pts.length) { this._pts.pop(); PlanEngine.requestDraw({ fg: true }); return true; }
    return false;
  },
  drawOverlay(ctx, zoom) {
    ctx.save(); ctx.strokeStyle = '#16a34a'; ctx.lineWidth = 1.5 / zoom; ctx.setLineDash([6 / zoom, 4 / zoom]);
    if (this._mode === 'rect' && this._start && this._cur) {
      const r = PlanWorkArea.rect(this._start, this._cur);
      ctx.strokeRect(r[0].x, r[0].y, r[1].x - r[0].x, r[2].y - r[0].y);
    } else if (this._pts.length) {
      ctx.beginPath(); ctx.moveTo(this._pts[0].x, this._pts[0].y);
      for (const p of this._pts.slice(1)) ctx.lineTo(p.x, p.y);
      if (this._cur) ctx.lineTo(this._cur.x, this._cur.y);
      ctx.stroke();
      ctx.setLineDash([]); ctx.fillStyle = '#16a34a';
      for (const p of this._pts) { ctx.beginPath(); ctx.arc(p.x, p.y, 3.5 / zoom, 0, 7); ctx.fill(); }
    }
    ctx.restore();
  },
});

// ─────────────────────────────────────────────────────────────────────────
// ARRAY — drag a rectangle, then drop a grid (cols × rows) of one device type
// (Distribution Designer's "Light Array"). Placed devices auto-tag to the
// nearest board's next free circuit(s) in the building domain.
// ─────────────────────────────────────────────────────────────────────────
PlanTools.register({
  id: 'array', cursor: 'crosshair', _type: null, _start: null, _cur: null, _busy: false,
  onActivate(opts) { this._type = opts && opts.type; this._start = null; this._cur = null; this._busy = false; },
  cancel() { this._start = null; this._cur = null; },
  onDown(pt) { const s = PlanTools.snap(pt, { wantElements: false }); this._start = { x: s.x, y: s.y }; this._cur = { x: s.x, y: s.y }; },
  onMove(pt) {
    if (!this._start) return;
    const s = PlanTools.snap(pt, { wantElements: false });
    this._cur = { x: s.x, y: s.y };
    PlanEngine.requestDraw({ fg: true });
  },
  async onUp(pt) {
    if (this._busy || !this._start) return;
    const s = PlanTools.snap(pt, { wantElements: false });
    this._cur = { x: s.x, y: s.y };   // keep the drawn rect visible during the prompt
    const x0 = Math.min(this._start.x, s.x), x1 = Math.max(this._start.x, s.x);
    const y0 = Math.min(this._start.y, s.y), y1 = Math.max(this._start.y, s.y);
    if (Math.hypot(x1 - x0, y1 - y0) < 6) { this._start = null; this._cur = null; PlanEngine.requestDraw({ fg: true }); return; }  // too small — ignore
    // Columns × rows come from the placing bar (remembered per device type).
    const o = (typeof PlanUI !== 'undefined' && PlanUI.placeOpts) ? PlanUI.placeOpts(this._type) : { cols: 3, rows: 3 };
    this._start = null; this._cur = null;
    const placed = PlanTools._placeGrid(this._type, x0, y0, x1, y1, Math.max(1, o.cols), Math.max(1, o.rows));
    PlanTools._finishBatch(this._type, placed);
    PlanTools.set('array', { type: this._type });   // stay armed for the next area
  },
  onKey(e) { if (e.key === 'Escape') { this._start = null; this._cur = null; PlanTools.set('select'); return true; } return false; },
  drawOverlay(ctx, zoom) {
    if (!this._start || !this._cur) return;
    const x0 = Math.min(this._start.x, this._cur.x), y0 = Math.min(this._start.y, this._cur.y);
    const w = Math.abs(this._cur.x - this._start.x), h = Math.abs(this._cur.y - this._start.y);
    ctx.save();
    ctx.strokeStyle = '#3b82f6'; ctx.lineWidth = 1.5 / zoom; ctx.setLineDash([6 / zoom, 4 / zoom]);
    ctx.strokeRect(x0, y0, w, h); ctx.setLineDash([]); ctx.restore();
  },
});

// ─────────────────────────────────────────────────────────────────────────
// DEVPATH — draw a polyline (click points, Enter to finish), then lay a device
// type evenly along it (lights along a run, sockets along a wall…). A
// final-circuit route is drawn through the placed devices and the batch
// auto-tags to a circuit (building domain).
// ─────────────────────────────────────────────────────────────────────────
PlanTools.register({
  id: 'devpath', cursor: 'crosshair', _type: null, _pts: null, _hover: null, _busy: false,
  onActivate(opts) { this._type = opts && opts.type; this._pts = null; this._hover = null; this._busy = false; },
  cancel() { this._pts = null; this._hover = null; },
  onMove(pt) { this._hover = PlanTools.snap(pt); PlanEngine.requestDraw({ fg: true }); },
  onDown(pt) {
    const s = PlanTools.snap(pt);
    if (!this._pts) this._pts = [{ x: s.x, y: s.y }];
    else this._pts.push({ x: s.x, y: s.y });
    PlanEngine.requestDraw({ fg: true });
  },
  onKey(e) {
    if (e.key === 'Escape') { this._pts = null; PlanEngine.requestDraw({ fg: true }); PlanTools.set('select'); return true; }
    if (e.key === 'Enter') { this._finish(); return true; }
    return false;
  },
  async _finish() {
    if (this._busy) return;
    const pts = this._pts;
    if (!pts || pts.length < 2) { this._pts = null; PlanEngine.requestDraw({ fg: true }); return; }
    // Spacing or count from the placing bar (remembered per device type).
    const o = (typeof PlanUI !== 'undefined' && PlanUI.placeOpts) ? PlanUI.placeOpts(this._type) : { by: 'count', count: 6 };
    const f = PlanEngine.factor();
    const samplePts = (o.by === 'spacing' && f)
      ? PlanTools._interpolate(pts, o.spacingM / f)
      : PlanTools._samplePath(pts, Math.max(1, o.count));
    const type = this._type;
    const pm = AppState.planMarkup;
    const placed = [];
    for (const p of samplePts) {
      const el = { id: AppState.planGenId('pmel'), type, x: p.x, y: p.y, rotation: 0, name: PlanMarkup.nextName(type), reticId: null, props: PLAN_DEFS.defaults(type, p) };
      pm.elements.push(el); placed.push(el);
    }
    // Wire them with one final-circuit route (lights → lighting circuit).
    if (placed.length >= 2) {
      const rtype = type === 'bd_light' ? 'lighting_ckt' : 'circuit';
      pm.routes.push({
        id: AppState.planGenId('pmrt'), type: rtype,
        fromId: placed[0].id, toId: placed[placed.length - 1].id,
        points: placed.map(e => ({ x: e.x, y: e.y, snappedTo: e.id })),
        cableType: '', curved: PlanTools.curvedByDefault(rtype), props: {},
      });
    }
    this._pts = null;
    PlanTools._finishBatch(type, placed);
    if (typeof PlanCircuits !== 'undefined' && PlanCircuits.syncRoutedLengths) PlanCircuits.syncRoutedLengths();
    PlanTools.set('devpath', { type });   // stay armed for the next line
  },
  drawOverlay(ctx, zoom) {
    if (this._pts) {
      ctx.save();
      ctx.strokeStyle = '#3b82f6'; ctx.lineWidth = 1.5 / zoom; ctx.setLineDash([6 / zoom, 4 / zoom]);
      ctx.beginPath(); ctx.moveTo(this._pts[0].x, this._pts[0].y);
      for (let i = 1; i < this._pts.length; i++) ctx.lineTo(this._pts[i].x, this._pts[i].y);
      if (this._hover) ctx.lineTo(this._hover.x, this._hover.y);
      ctx.stroke(); ctx.setLineDash([]); ctx.restore();
    }
    if (this._hover) PlanTools._drawSnapRing(ctx, this._hover.x, this._hover.y, this._hover.snapped, zoom);
  },
});

// Grid of point elements filling [x0,y0]–[x1,y1]; edges inclusive. Returns the
// placed element objects (already pushed to the active floor).
PlanTools._placeGrid = function (type, x0, y0, x1, y1, cols, rows) {
  const pm = AppState.planMarkup; const placed = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = cols > 1 ? x0 + (x1 - x0) * c / (cols - 1) : (x0 + x1) / 2;
      const y = rows > 1 ? y0 + (y1 - y0) * r / (rows - 1) : (y0 + y1) / 2;
      const el = { id: AppState.planGenId('pmel'), type, x, y, rotation: 0, name: PlanMarkup.nextName(type), reticId: null, props: PLAN_DEFS.defaults(type, { x, y }) };
      pm.elements.push(el); placed.push(el);
    }
  }
  return placed;
};

// Common tail for a batch placement: auto-tag to a circuit, snapshot, redraw,
// and report.
PlanTools._finishBatch = function (type, placed) {
  if (!placed || !placed.length) return;
  let tagMsg = '';
  if (typeof PlanCircuits !== 'undefined' && AppState.planMarkup.settings.domain === 'building') {
    const r = PlanCircuits.autoTagDevices(placed);
    if (r && r.tagged) {
      tagMsg = ` · tagged to ${r.board} (${r.ways} way${r.ways > 1 ? 's' : ''})`;
      // EE-10: no board on this floor — the tag fell back to another floor.
      if (r.crossFloor && typeof UI !== 'undefined' && UI.toast) {
        UI.toast(`No distribution board on this floor — tagged to "${r.board}"${r.floor ? ' on ' + r.floor : ''}.`, 'warning');
      }
    }
    else if (r && r.reason === 'no-board') tagMsg = ' · place a Distribution Board to auto-tag';
  }
  PlanMarkup.clearSelection();
  PlanMarkup.snapshot(); PlanMarkup.markDirty();
  // UX-4: auto-tag wrote into a linked board schedule (SLD) — pair its stack.
  if (typeof UndoManager !== 'undefined' && UndoManager.snapshot) UndoManager.snapshot();
  if (typeof PlanUI !== 'undefined') PlanUI.renderProps();
  PlanEngine.requestDraw({ fg: true });
  const def = PLAN_DEFS.element(type);
  UI.toast(`Placed ${placed.length} ${(def && def.name) || type}${tagMsg}.`, 'success');
};

// n points evenly along a polyline (endpoints included when n ≥ 2).
PlanTools._samplePath = function (pts, n) {
  const segs = []; let total = 0;
  for (let i = 1; i < pts.length; i++) { const L = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y); segs.push(L); total += L; }
  if (n <= 1) return [PlanTools._pointAtLen(pts, segs, total / 2)];
  const out = [];
  for (let k = 0; k < n; k++) out.push(PlanTools._pointAtLen(pts, segs, total * k / (n - 1)));
  return out;
};
PlanTools._pointAtLen = function (pts, segs, target) {
  let acc = 0;
  for (let i = 0; i < segs.length; i++) {
    if (acc + segs[i] >= target || i === segs.length - 1) {
      const t = segs[i] === 0 ? 0 : (target - acc) / segs[i];
      const a = pts[i], b = pts[i + 1];
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    }
    acc += segs[i];
  }
  const last = pts[pts.length - 1];
  return { x: last.x, y: last.y };
};

// ── road crossings of several ducts ──
// A crossing of several ducts is a set of crossings, one per duct (so the quantities count every sleeve), that share `group` (drawn by hand,
// display name `gname`) or, for the ones Auto layout made, `trench` ('X<n>'). They lie side by side `sp` m apart (`sp` on each duct, 0.6 by
// default), centred on one line, the 160 mm ones on the outside. A click selects the whole crossing, a second click on the same spot one duct.
const PlanCrossings = {
  SP: 0.6,
  key(c) { return c ? (c.group || (c.auto === 'layout' && c.trench ? 'auto:' + c.trench : null)) : null; },
  members(c) { const k = this.key(c); return k ? (AppState.planMarkup.crossings || []).filter(x => this.key(x) === k) : (c ? [c] : []); },
  label(c) { return c.gname || c.trench || c.name || ''; },
  // the whole of one crossing of several ducts selected → its ducts, else null
  selectedGroup() {
    const ids = [...PlanMarkup.selectedIds]; if (ids.length < 2) return null;
    const first = (AppState.planMarkup.crossings || []).find(c => c.id === ids[0]); if (!first || !this.key(first)) return null;
    const m = this.members(first); return m.length === ids.length && m.every(c => PlanMarkup.selectedIds.has(c.id)) ? m : null;
  },
  spPx(m) { const f = PlanEngine.factor(); return f ? m / f : m * 20; },                  // metres → plan units (uncalibrated: 20 px a metre)
  spacing(list) { const s = list.find(c => c.sp > 0); return s ? s.sp : this.SP; },
  ordered(list) { return list.slice().sort((a, b) => (a.size === '160') - (b.size === '160') || String(a.name || '').localeCompare(String(b.name || ''), undefined, { numeric: true })); },
  // the bundle's centre line: the mean of its ducts' ends
  centre(list) { const n = list.length || 1, s = k => list.reduce((t, c) => ({ x: t.x + c[k].x / n, y: t.y + c[k].y / n }), { x: 0, y: 0 }); return { p1: s('p1'), p2: s('p2') }; },
  // lay the ducts side by side along p1 → p2, `spM` m apart
  layOut(list, p1, p2, spM) {
    const dx = p2.x - p1.x, dy = p2.y - p1.y, L = Math.hypot(dx, dy) || 1, nx = -dy / L, ny = dx / L, sp = this.spPx(spM), o = this.ordered(list);
    o.forEach((c, i) => { const off = (i - (o.length - 1) / 2) * sp; c.p1 = { x: p1.x + nx * off, y: p1.y + ny * off }; c.p2 = { x: p2.x + nx * off, y: p2.y + ny * off }; c.sp = spM; });
  },
  duct(size, extra) { return Object.assign({ id: AppState.planGenId('pmcr'), name: PlanMarkup.nextCounter('_crossing', 'RC'), size, use: '' }, extra || {}); },
  // the drawing tool's counts, kept with the project (Plan settings)
  opts() { const s = AppState.planMarkup.settings, m = (s.placeMemory || (s.placeMemory = {})).crossing || (s.placeMemory.crossing = {});
    const n = (v, d, lo, hi) => { const x = parseFloat(v); return isFinite(x) ? Math.max(lo, Math.min(hi, x)) : d; };
    m.n110 = Math.round(n(m.n110, 1, 0, 12)); m.n160 = Math.round(n(m.n160, 0, 0, 12)); m.sp = n(m.sp, this.SP, 0.2, 2); if (!m.n110 && !m.n160) m.n110 = 1; return m; },
  sizesOf(o) { return [...Array(o.n110).fill('110'), ...Array(o.n160).fill('160')]; },
  create(p1, p2, o) {
    const sizes = this.sizesOf(o), pm = AppState.planMarkup;
    if (sizes.length === 1) { const c = this.duct(sizes[0], { p1, p2 }); pm.crossings.push(c); return [c]; }
    const g = { group: AppState.planGenId('pmcg'), gname: PlanMarkup.nextCounter('_xgroup', 'CX') }, list = sizes.map(s => this.duct(s, g));
    this.layOut(list, p1, p2, o.sp); pm.crossings.push(...list); return list;
  },
  // edits of one crossing of several ducts (Properties)
  add(list, size) {
    const c0 = list[0], c = this.duct(size, c0.group ? { group: c0.group, gname: c0.gname } : { auto: c0.auto, trench: c0.trench });
    const ctr = this.centre(list); AppState.planMarkup.crossings.push(c); list.push(c); this.layOut(list, ctr.p1, ctr.p2, this.spacing(list)); return c;
  },
  remove(list, c) {
    const pm = AppState.planMarkup, ctr = this.centre(list); pm.crossings.splice(pm.crossings.indexOf(c), 1); list.splice(list.indexOf(c), 1);
    if (list.length) this.layOut(list, ctr.p1, ctr.p2, this.spacing(list));
  },
  relay(list, spM) { const ctr = this.centre(list); this.layOut(list, ctr.p1, ctr.p2, spM != null ? spM : this.spacing(list)); },
  ungroup(list) { list.forEach(c => { delete c.group; delete c.gname; if (c.auto === 'layout') delete c.trench; }); },
  // several single crossings → one crossing of several ducts, on their mean line
  group(list) {
    const ctr = this.centre(list), g = { group: AppState.planGenId('pmcg'), gname: PlanMarkup.nextCounter('_xgroup', 'CX') };
    list.forEach(c => { Object.assign(c, g); if (c.auto === 'layout') delete c.trench; });
    this.layOut(list, ctr.p1, ctr.p2, this.spacing(list));
  },
};
