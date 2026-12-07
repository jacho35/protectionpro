/* ProtectionPro — Fire zones on the Building plan (Draw › Auto › Fire zones).
 *
 * A fire zone is a closed polygon the user draws round the rooms it covers: `planMarkup.fireZones`
 * ({ id, name, points: [{x, y}], color }), a per-floor collection (`AppState._PLAN_FLOOR_KEYS`), so floors, the plan
 * undo and live co-editing carry it. The Auto fire detection (plan-bdfire-ui.js) gives every fire device the name of
 * the smallest zone holding it, and checks each zone's area against the design basis.
 *
 * Shown and picked only on a Building plan (not on the Lighting / WiFi / CCTV tabs). A zone is picked by its outline
 * (a click inside it picks the room underneath); its corners follow the plan's one gesture set (plan-tools.js select
 * tool: drag a corner or an edge midpoint, Shift-click an edge adds a corner, Alt-click / double-click a corner removes
 * it, keeping at least 3).
 */
const PlanFireZones = {
  COLORS: ['#dc2626', '#ea580c', '#c026d3', '#2563eb', '#0d9488', '#65a30d', '#9333ea', '#b45309'],

  zones(pm = AppState.planMarkup) { if (!pm) return []; if (!Array.isArray(pm.fireZones)) pm.fireZones = []; return pm.fireZones; },
  shown() {
    const pm = AppState.planMarkup;
    return !!pm && pm.settings && pm.settings.domain === 'building' && (typeof PlanMarkup === 'undefined' || !PlanMarkup.context || PlanMarkup.context === 'plan');
  },
  byId(id) { return this.zones().find(z => z.id === id) || null; },
  colorOf(z) { if (z.color) return z.color; const i = this.zones().indexOf(z); return this.COLORS[(i < 0 ? 0 : i) % this.COLORS.length]; },

  _area(pts) { let a = 0; for (let i = 0; i < pts.length; i++) { const p = pts[i], q = pts[(i + 1) % pts.length]; a += p.x * q.y - q.x * p.y; } return Math.abs(a / 2); },
  /** Area in m² (null without a scale). */
  areaM2(z) { const f = PlanEngine.factor(); return f ? this._area(z.points) * f * f : null; },

  create(pts) {
    if (pts.length < 3) { UI.toast('A fire zone needs at least 3 corners.', 'warn'); return null; }
    const z = { id: AppState.planGenId('pmfz'), name: PlanMarkup.nextCounter('_firezone', 'Zone '), points: pts.map(p => ({ x: p.x, y: p.y })), color: null };
    this.zones().push(z);
    PlanMarkup.selectOnly(z.id);
    PlanMarkup.snapshot(); PlanMarkup.markDirty(); PlanMarkup.refreshProps();
    PlanEngine.requestDraw({ fg: true });
    return z;
  },

  // The zone whose name tag (drawn last frame) holds the point.
  _tags: [],
  tagAt(pt) {
    if (!this.shown()) return null;
    for (let i = this._tags.length - 1; i >= 0; i--) { const t = this._tags[i]; if (pt.x >= t.x && pt.x <= t.x + t.w && pt.y >= t.y && pt.y <= t.y + t.h) return this.byId(t.id); }
    return null;
  },
  // The zone whose outline is within `tol` (world units) of the point; the last drawn wins.
  outlineAt(pt, tol) {
    if (!this.shown()) return null;
    const zs = this.zones();
    for (let i = zs.length - 1; i >= 0; i--) if (zs[i].points.length >= 3 && PlanEngine._nearPolyline(pt, zs[i].points, true, tol)) return zs[i];
    return null;
  },

  // Double-click on an edge of a selected zone: a corner there (the alias of Shift-click).
  addNodeAtEdge(pt, zoom) {
    if (!this.shown()) return false;
    const tol = 8 / zoom;
    for (const z of this.zones()) {
      if (!PlanMarkup.selectedIds.has(z.id)) continue;
      const n = z.points.length;
      for (let i = 0; i < n; i++) if (PlanEngine._distToSeg(pt, z.points[i], z.points[(i + 1) % n]) <= tol) {
        const q = PlanTools.snap(pt, { ignoreIds: new Set([z.id]) }) || pt;
        z.points.splice(i + 1, 0, { x: q.x, y: q.y });
        PlanMarkup.snapshot(); PlanMarkup.markDirty(); PlanMarkup.refreshProps(); PlanEngine.requestDraw({ fg: true });
        return true;
      }
    }
    return false;
  },

  draw(ctx, z) {
    if (!this.shown()) return;
    const sel = PlanMarkup.selectedIds;
    this._tags = [];
    for (const zn of this.zones()) {
      const P = zn.points; if (!P || P.length < 3) continue;
      const c = this.colorOf(zn), on = sel.has(zn.id);
      ctx.save();
      ctx.beginPath(); ctx.moveTo(P[0].x, P[0].y); for (let i = 1; i < P.length; i++) ctx.lineTo(P[i].x, P[i].y); ctx.closePath();
      ctx.globalAlpha = 0.07; ctx.fillStyle = c; ctx.fill(); ctx.globalAlpha = 1;
      ctx.strokeStyle = on ? '#2563eb' : c; ctx.lineWidth = (on ? 3 : 2.2) / z;
      ctx.setLineDash([14 / z, 5 / z, 3 / z, 5 / z]); ctx.stroke(); ctx.setLineDash([]);
      if (on) for (const p of P) { ctx.beginPath(); ctx.arc(p.x, p.y, 4 / z, 0, Math.PI * 2); ctx.fillStyle = '#fff'; ctx.fill(); ctx.strokeStyle = '#2563eb'; ctx.lineWidth = 1.5 / z; ctx.stroke(); }
      // the name in a tag at the top-left corner, so it does not sit on the room labels
      let tl = P[0]; for (const p of P) if (p.y < tl.y - 1e-9 || (Math.abs(p.y - tl.y) < 1e-9 && p.x < tl.x)) tl = p;
      const a = this.areaM2(zn), txt = (zn.name || 'Zone') + (a != null ? `  ${Math.round(a)} m²` : '');
      const fs = 11 / z; ctx.font = `600 ${fs}px system-ui, sans-serif`;
      const w = ctx.measureText(txt).width + 8 / z, h = fs + 6 / z, x = tl.x + 4 / z, y = tl.y + 4 / z;
      ctx.fillStyle = on ? '#2563eb' : c; ctx.fillRect(x, y, w, h);
      this._tags.push({ id: zn.id, x, y, w, h });
      ctx.fillStyle = '#fff'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillText(txt, x + 4 / z, y + h / 2);
      ctx.restore();
    }
  },

  // The selected zone's panel lines under its name field.
  noteHtml(z) {
    const n = (AppState.planMarkup.elements || []).filter(e => /^bd_(smoke|heat|firecombo|firedetector|call|strobe|sounder|soundersstrobe)$/.test(e.type) && PlanEngine._pointInPoly(e, z.points)).length;
    return `<div class="plan-field" style="font-size:12px;color:var(--text-muted)">${n} fire device${n === 1 ? '' : 's'} inside. Auto fire detection names every device after the smallest zone holding it.</div>`;
  },
};

// FIRE ZONE — click the corners; Enter or a click on the first corner closes it, Backspace takes a corner back, Esc cancels.
// It stays armed, so the next zone can be drawn straight away.
if (typeof PlanTools !== 'undefined') PlanTools.register({
  id: 'firezone', cursor: 'crosshair', _pts: [], _cur: null,
  onActivate() { this._pts = []; this._cur = null; },
  cancel() { this._pts = []; this._cur = null; PlanEngine.requestDraw({ fg: true }); },
  onDown(pt) {
    const q = PlanTools.snap(pt) || pt, tol = 10 / Math.max(PlanEngine.view.zoom, 1e-6);
    if (this._pts.length >= 3 && Math.hypot(q.x - this._pts[0].x, q.y - this._pts[0].y) <= tol) { this._finish(); return; }
    this._pts.push({ x: q.x, y: q.y }); PlanEngine.requestDraw({ fg: true });
  },
  onMove(pt) { this._cur = PlanTools.snap(pt) || pt; PlanEngine.requestDraw({ fg: true }); },
  _finish() {
    if (this._pts.length < 3) { UI.toast('A fire zone needs at least 3 corners.', 'warn', 3000); return true; }
    const pts = this._pts; this._pts = []; this._cur = null;
    PlanFireZones.create(pts);
    return true;
  },
  onKey(e) {
    if (e.key === 'Escape') { if (this._pts.length) { this.cancel(); return true; } return false; }
    if (e.key === 'Enter') return this._finish();
    if (e.key === 'Backspace' && this._pts.length) { this._pts.pop(); PlanEngine.requestDraw({ fg: true }); return true; }
    return false;
  },
  drawOverlay(ctx, zoom) {
    if (this._pts.length) {
      ctx.save(); ctx.strokeStyle = '#dc2626'; ctx.lineWidth = 2 / zoom; ctx.setLineDash([10 / zoom, 4 / zoom, 3 / zoom, 4 / zoom]);
      ctx.beginPath(); ctx.moveTo(this._pts[0].x, this._pts[0].y);
      for (const p of this._pts.slice(1)) ctx.lineTo(p.x, p.y);
      if (this._cur) ctx.lineTo(this._cur.x, this._cur.y);
      if (this._pts.length >= 2) ctx.closePath();
      ctx.stroke(); ctx.setLineDash([]); ctx.fillStyle = '#dc2626';
      for (const p of this._pts) { ctx.beginPath(); ctx.arc(p.x, p.y, 3.5 / zoom, 0, 7); ctx.fill(); }
      ctx.restore();
    }
    if (this._cur) PlanTools._drawSnapRing(ctx, this._cur.x, this._cur.y, this._cur.snapped, zoom);
  },
});

if (typeof module !== 'undefined' && module.exports) module.exports = PlanFireZones;
