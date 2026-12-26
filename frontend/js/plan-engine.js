/* ProtectionPro — Plan Markup canvas engine.
 *
 * Dual stacked <canvas> layers (Distribution Designer model):
 *   #plan-canvas-bg  — background plan image(s), crop mask, metric grid,
 *                      calibration line. pointer-events:none, redrawn only
 *                      when background state changes.
 *   #plan-canvas-fg  — entities, selection chrome, tool ghosts. Owns all
 *                      pointer events, redrawn per interaction frame.
 *
 * World coordinates are base-plan image PIXELS (metres derived via the
 * calibration factor). The view transform is centre-origin: world (0,0) sits
 * at the canvas centre. Pan is stored in screen pixels; zoom is a scalar.
 * Drawing is rAF-coalesced; all on-screen chrome is divided by zoom so its
 * apparent size is constant. Input is native Pointer Events only (mouse /
 * touch / pen share one path), with two-finger pinch-zoom + pan.
 */

const PlanEngine = {
  bg: null, fg: null, bgCtx: null, fgCtx: null, stage: null,
  view: { zoom: 0.5, panX: 0, panY: 0 },
  // Colour by (site plan): paint feeders, services and kiosks by a Demand result: 'off' | 'vd' | 'load'.
  // Session only. The map is rebuilt after an edit or a Demand run (`_cmap = null`) and never for the sheets.
  colourBy: 'off',
  _cmap: null,
  COLOURS: { ok: '#16a34a', warn: '#e08a00', bad: '#d32f2f' },
  _colourOf(id) {
    if (this.colourBy === 'off' || !this._lq) return null;
    if (!this._cmap) this._buildColourMap();
    const st = this._cmap[id];
    return st ? this.COLOURS[st] : null;
  },
  _buildColourMap() {
    const map = this._cmap = {}, mode = this.colourBy, pm = AppState.planMarkup, R = AppState.reticulation, res = AppState.reticResults;
    if (typeof Retic === 'undefined' || typeof PlanSync === 'undefined' || typeof PlanUI === 'undefined' || !R || !res || !res.kiosks) return;
    const elById = PlanSync._elById(), P = PlanUI;
    const kioskState = (k) => {
      const fi = P._feederInfo(k, res), kr = fi.kr; if (!kr) return null;
      if (mode === 'vd') return P._vdState(fi.cumVD, Retic.settings.maxFeederVD);
      const cab = CableLib.byName(k.feederCable), amps = kr.feederA != null ? kr.feederA : kr.currentA;
      return cab && cab.rated_amps ? P._loadingState(amps, Number(cab.rated_amps)) : null;
    };
    for (const el of pm.elements) {
      if (el.type !== 'kiosk' || !el.reticId) continue;
      const k = R.kiosks.find(x => x.id === el.reticId), st = k && kioskState(k);
      if (st) map[el.id] = st;
    }
    for (const r of pm.routes) {
      const link = PlanSync._cableLink(r, elById); if (!link) continue;
      let st = null;
      if (link.key === 'feederCable') st = kioskState(link.row);
      else if (link.key === 'cableType') {
        const e = link.row, k = R.kiosks.find(kk => kk.erfs.includes(e));
        if (k) {
          const is3 = Retic._erfIs3ph(k, e), amps = Retic._erfDesignAmps(k, e);
          if (mode === 'vd') { const vc = Retic._vdCalc(e.cableType, amps, e.length, is3); st = vc ? P._vdState(vc.vd, Retic.settings.maxRunVD) : null; }
          else { const cab = CableLib.byName(e.cableType); st = cab && cab.rated_amps ? P._loadingState(amps, Number(cab.rated_amps)) : null; }
        }
      }
      if (st) map[r.id] = st;
    }
  },
  viewSet: false,   // true once the view was restored from the file or moved by the user; false ⇒ the tab fits the drawing on first open
  dpr: 1,
  cssW: 0, cssH: 0,
  _dirty: { bg: false, fg: false },
  _rafId: null,
  _bound: false,

  // Interaction bookkeeping
  touchPointers: new Map(),
  _pinch: null,
  spaceDown: false,
  isPanning: false,
  panStart: null,
  mouseWorld: { x: 0, y: 0 },

  init() {
    this.stage = document.getElementById('plan-stage');
    this.bg = document.getElementById('plan-canvas-bg');
    this.fg = document.getElementById('plan-canvas-fg');
    if (!this.stage || !this.bg || !this.fg) return;
    this.bgCtx = this.bg.getContext('2d');
    this.fgCtx = this.fg.getContext('2d');
    if (!this._bound) { this._bindEvents(); this._bound = true; }
    if (typeof ResizeObserver !== 'undefined') {
      this._ro = new ResizeObserver(() => this.resize());
      this._ro.observe(this.stage);
    }
    this.resize();
  },

  // ─── Sizing (devicePixelRatio-aware) ───
  resize() {
    if (!this.stage) return;
    const rect = this.stage.getBoundingClientRect();
    this.cssW = Math.max(1, Math.round(rect.width));
    this.cssH = Math.max(1, Math.round(rect.height));
    this.dpr = window.devicePixelRatio || 1;
    for (const c of [this.bg, this.fg]) {
      c.style.width = this.cssW + 'px';
      c.style.height = this.cssH + 'px';
      c.width = Math.round(this.cssW * this.dpr);
      c.height = Math.round(this.cssH * this.dpr);
    }
    this.requestDraw({ all: true });
  },

  // ─── Coordinate transforms (centre-origin, pan in screen px) ───
  screenToWorld(clientX, clientY) {
    const rect = this.fg.getBoundingClientRect();
    const cx = clientX - rect.left, cy = clientY - rect.top;
    return {
      x: (cx - this.cssW / 2 - this.view.panX) / this.view.zoom,
      y: (cy - this.cssH / 2 - this.view.panY) / this.view.zoom,
    };
  },
  worldToScreen(wx, wy) {
    return {
      x: this.cssW / 2 + this.view.panX + wx * this.view.zoom,
      y: this.cssH / 2 + this.view.panY + wy * this.view.zoom,
    };
  },

  // Apply the view transform to a context already reset to dpr scale.
  _applyView(ctx) {
    ctx.translate(this.cssW / 2 + this.view.panX, this.cssH / 2 + this.view.panY);
    ctx.scale(this.view.zoom, this.view.zoom);
  },

  // ─── Zoom / fit ───
  zoomAt(factor, mx, my) {
    this.viewSet = true;
    if (typeof ContextMenu !== 'undefined') ContextMenu.close();
    const z = this.view.zoom;
    const nz = Math.max(0.02, Math.min(20, z * factor));
    const scale = nz / z;
    // Keep the world point under (mx,my) fixed.
    this.view.panX = mx - this.cssW / 2 - scale * (mx - this.cssW / 2 - this.view.panX);
    this.view.panY = my - this.cssH / 2 - scale * (my - this.cssH / 2 - this.view.panY);
    this.view.zoom = nz;
    this.requestDraw({ all: true });
  },

  // Fit the union of visible plan extents, else the geometry bbox, else reset.
  zoomFit() {
    this.viewSet = true;
    const box = this._fitBBox();
    if (!box) { this.view = { zoom: 0.5, panX: 0, panY: 0 }; this.requestDraw({ all: true }); return; }
    const pad = 40;
    const w = Math.max(1, box.maxX - box.minX), h = Math.max(1, box.maxY - box.minY);
    const z = Math.max(0.02, Math.min(20, Math.min(
      (this.cssW - pad * 2) / w, (this.cssH - pad * 2) / h)));
    const midX = (box.minX + box.maxX) / 2, midY = (box.minY + box.maxY) / 2;
    // World midpoint should land at canvas centre → panX + midX*z = 0.
    this.view.zoom = z;
    this.view.panX = -midX * z;
    this.view.panY = -midY * z;
    this.requestDraw({ all: true });
  },

  // Fit the view to a set of world points (zoom to selection).
  zoomToPoints(pts) {
    if (!pts.length) return;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of pts) { minX = Math.min(minX, p.x); minY = Math.min(minY, p.y); maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y); }
    const pad = 80;
    const w = Math.max(40, maxX - minX), h = Math.max(40, maxY - minY);
    const z = Math.max(0.02, Math.min(20, Math.min((this.cssW - pad * 2) / w, (this.cssH - pad * 2) / h)));
    this.view.zoom = z;
    this.view.panX = -((minX + maxX) / 2) * z;
    this.view.panY = -((minY + maxY) / 2) * z;
    this.requestDraw({ all: true });
  },

  // What Fit shows: the content, with the solar roofs and ground arrays on the Solar tab or when nothing else is drawn.
  // Exports and DXF placing keep _contentBBox.
  _fitBBox() {
    const b = this._contentBBox(), st = AppState.planMarkup.settings, roofs = (st && st.solar && st.solar.roofs) || [];
    if (b && !(typeof PlanMarkup !== 'undefined' && PlanMarkup.mode === 'solar')) return b;
    const pts = roofs.flatMap(r => r.points || []);
    if (!pts.length) return b;
    const o = b || { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    for (const p of pts) { o.minX = Math.min(o.minX, p.x); o.minY = Math.min(o.minY, p.y); o.maxX = Math.max(o.maxX, p.x); o.maxY = Math.max(o.maxY, p.y); }
    return o;
  },

  _contentBBox() {
    const pm = AppState.planMarkup;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, any = false;
    const acc = (x, y) => { if (x < minX) minX = x; if (y < minY) minY = y; if (x > maxX) maxX = x; if (y > maxY) maxY = y; any = true; };
    for (const p of pm.plans) {
      if (p.visible === false) continue;
      const img = (typeof PlanImages !== 'undefined') ? PlanImages.getElementImage(p.imageId) : null;
      const w = p.imgW || (img && img.naturalWidth) || 0;
      const h = p.imgH || (img && img.naturalHeight) || 0;
      if (w && h) { acc(p.offX || 0, p.offY || 0); acc((p.offX || 0) + w, (p.offY || 0) + h); }
    }
    if (!any) {
      for (const el of pm.elements) acc(el.x, el.y);
      for (const r of pm.routes) for (const pt of r.points) acc(pt.x, pt.y);
      for (const t of pm.trenches) for (const pt of t.points) acc(pt.x, pt.y);
      for (const rm of (pm.rooms || [])) for (const pt of rm.points) acc(pt.x, pt.y);
    }
    // Fit also to the floor's visible DXF drawings.
    if (typeof PlanDxfImport !== 'undefined') {
      const ext = PlanDxfImport.extentWorld();
      if (ext) { acc(ext.minX, ext.minY); acc(ext.maxX, ext.maxY); }
    }
    return any ? { minX, minY, maxX, maxY } : null;
  },

  // A plan image's placement transform: world = off + scaleAdj·R(rot)·imagePx.
  // Applied to a context already in world space (identity image corner at 0,0).
  _applyPlanTransform(ctx, p) {
    ctx.translate(p.offX || 0, p.offY || 0);
    if (p.rotation) ctx.rotate(p.rotation * Math.PI / 180);
    const s = (typeof p.scaleAdj === 'number' && p.scaleAdj > 0) ? p.scaleAdj : 1;
    if (s !== 1) ctx.scale(s, s);
  },
  // Map an image pixel of plan p to world coords, and the inverse.
  planImageToWorld(p, ix, iy) {
    const s = (typeof p.scaleAdj === 'number' && p.scaleAdj > 0) ? p.scaleAdj : 1;
    const th = (p.rotation || 0) * Math.PI / 180, c = Math.cos(th), sn = Math.sin(th);
    return { x: (p.offX || 0) + s * (ix * c - iy * sn), y: (p.offY || 0) + s * (ix * sn + iy * c) };
  },
  planWorldToImage(p, wx, wy) {
    const s = (typeof p.scaleAdj === 'number' && p.scaleAdj > 0) ? p.scaleAdj : 1;
    const th = (p.rotation || 0) * Math.PI / 180, c = Math.cos(th), sn = Math.sin(th);
    const dx = (wx - (p.offX || 0)) / s, dy = (wy - (p.offY || 0)) / s;
    return { x: dx * c + dy * sn, y: -dx * sn + dy * c };
  },

  // Metres per pixel, or null when the plan is not calibrated.
  factor() {
    const s = AppState.planMarkup.scale;
    return (s && s.factor) ? s.factor : null;
  },
  // World-pixel length → display string in metres (or px when uncalibrated).
  lenLabel(px) {
    const f = this.factor();
    return f ? `${(px * f).toFixed(2)} m` : `${Math.round(px)} px`;
  },

  // ─── Draw scheduling ───
  requestDraw(flags) {
    flags = flags || {};
    if (flags.all || flags.bg) this._dirty.bg = true;
    if (flags.all || flags.fg) this._dirty.fg = true;
    if (this._rafId) return;
    this._rafId = requestAnimationFrame(() => {
      this._rafId = null;
      const d = this._dirty;
      this._dirty = { bg: false, fg: false };
      if (d.bg) this._drawBg();
      if (d.fg) this._drawFg();
    });
  },

  _cssVar(name, fallback) {
    try {
      const v = getComputedStyle(this.stage).getPropertyValue(name).trim();
      return v || fallback;
    } catch (e) { return fallback; }
  },

  // ─── Background layer ───
  _drawBg() {
    const ctx = this.bgCtx; if (!ctx) return;
    const pm = AppState.planMarkup;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.cssW, this.cssH);
    ctx.fillStyle = this._cssVar('--plan-stage-bg', '#f1f5f9');
    ctx.fillRect(0, 0, this.cssW, this.cssH);

    ctx.save();
    this._applyView(ctx);

    // Plan images
    for (const p of pm.plans) {
      if (p.visible === false) continue;
      const img = (typeof PlanImages !== 'undefined') ? PlanImages.getElementImage(p.imageId) : null;
      if (!img) continue;
      ctx.save();
      ctx.globalAlpha = (typeof p.opacity === 'number') ? p.opacity : 1;
      const filters = [];
      if (pm.settings.greyBg) filters.push('grayscale(1)');
      if (pm.settings.invertBg) filters.push('invert(1)');
      if (filters.length) ctx.filter = filters.join(' ');
      this._applyPlanTransform(ctx, p);
      try { ctx.drawImage(img, 0, 0); } catch (e) { /* not decoded yet */ }
      ctx.restore();
    }

    // Imported DXF drawings (behind markup)
    if (typeof PlanDxfImport !== 'undefined') PlanDxfImport.draw(ctx, this.view.zoom, this._visibleWorldRect());

    // Working area: fade the drawing outside the clip polygon.
    if (typeof PlanWorkArea !== 'undefined') PlanWorkArea.draw(ctx, this.view.zoom, this._visibleWorldRect());

    // Crop box: dim everything outside the export rectangle.
    if (pm.cropBox) {
      const cb = pm.cropBox;
      const vr = this._visibleWorldRect();
      ctx.save();
      ctx.fillStyle = 'rgba(15,23,42,0.45)';
      ctx.beginPath();
      ctx.rect(vr.minX, vr.minY, vr.maxX - vr.minX, vr.maxY - vr.minY);
      ctx.rect(cb.x, cb.y, cb.w, cb.h);
      ctx.fill('evenodd');
      ctx.strokeStyle = '#0ea5e9';
      ctx.lineWidth = 1.5 / this.view.zoom;
      ctx.strokeRect(cb.x, cb.y, cb.w, cb.h);
      ctx.restore();
    }

    // Metric grid (only meaningful when calibrated)
    if (pm.settings.showGrid) this._drawGrid(ctx);

    // Calibration line
    if (pm.scale && pm.scale.p1 && pm.scale.p2) {
      ctx.strokeStyle = '#e11d48';
      ctx.lineWidth = 2 / this.view.zoom;
      ctx.beginPath();
      ctx.moveTo(pm.scale.p1.x, pm.scale.p1.y);
      ctx.lineTo(pm.scale.p2.x, pm.scale.p2.y);
      ctx.stroke();
      const r = 4 / this.view.zoom;
      ctx.fillStyle = '#e11d48';
      for (const p of [pm.scale.p1, pm.scale.p2]) {
        ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, Math.PI * 2); ctx.fill();
      }
    }
    ctx.restore();
  },

  _drawGrid(ctx) {
    const pm = AppState.planMarkup;
    const f = this.factor();
    if (!f) return; // grid is defined in metres — needs calibration
    const stepPx = pm.settings.gridSize / f;          // world-px per grid line
    if (stepPx * this.view.zoom < 6) return;           // too dense to be useful
    const box = this._visibleWorldRect();
    ctx.strokeStyle = this._cssVar('--plan-grid', 'rgba(100,116,139,0.25)');
    ctx.lineWidth = 1 / this.view.zoom;
    ctx.beginPath();
    const x0 = Math.floor(box.minX / stepPx) * stepPx;
    for (let x = x0; x <= box.maxX; x += stepPx) { ctx.moveTo(x, box.minY); ctx.lineTo(x, box.maxY); }
    const y0 = Math.floor(box.minY / stepPx) * stepPx;
    for (let y = y0; y <= box.maxY; y += stepPx) { ctx.moveTo(box.minX, y); ctx.lineTo(box.maxX, y); }
    ctx.stroke();
  },

  _visibleWorldRect() {
    const tl = this.screenToWorld(this.fg.getBoundingClientRect().left, this.fg.getBoundingClientRect().top);
    const rect = this.fg.getBoundingClientRect();
    const br = this.screenToWorld(rect.left + this.cssW, rect.top + this.cssH);
    return { minX: tl.x, minY: tl.y, maxX: br.x, maxY: br.y };
  },

  // ─── Label declutter ───
  // On screen every label is queued, then placed by priority: the selected item's, then plant, then
  // rooms and cables, then everything else. A label that would land on one already placed is left
  // out; zoom in and it has room. The export sheets draw their labels straight away (no queue).
  _lbl(ctx, text, x, y, prio, at) {
    if (this._sq) { this._sq.push({ text, x, y, prio, at, font: ctx.font, fill: ctx.fillStyle, align: ctx.textAlign, base: ctx.textBaseline, alpha: ctx.globalAlpha, n: this._sq.length }); return; }
    if (!this._lq) { ctx.fillText(text, x, y); return; }
    this._lq.push({ text, x, y, prio, font: ctx.font, fill: ctx.fillStyle, align: ctx.textAlign, base: ctx.textBaseline, alpha: ctx.globalAlpha, n: this._lq.length });
  },
  // The labels of a sheet to issue. Boards first, then room names (in lines, moved or made smaller to stay in the room), then
  // the refs of the fittings on the free side of their symbol. A ref with no free side is left out. Returns how many were.
  _flushSheet(ctx, glyphs, W) {
    const q = this._sq || []; this._sq = null;
    q.sort((a, b) => a.prio - b.prio || a.n - b.n);
    const put = [], pad = 1 / this.view.zoom, hit = (r, L) => L.some(p => r.x0 < p.x1 && r.x1 > p.x0 && r.y0 < p.y1 && r.y1 > p.y0);
    const miss = l => (l.x >= W.minX && l.x <= W.maxX && l.y >= W.minY && l.y <= W.maxY ? 1 : 0);   // names on another part of the floor do not count
    let out = 0;
    const box = (cx, cy, w, h) => ({ x0: cx - w / 2 - pad, x1: cx + w / 2 + pad, y0: cy - h / 2 - pad, y1: cy + h / 2 + pad });
    const text = (l, lines, cx, cy, fpx) => {
      ctx.font = l.font.replace(/[\d.e-]+px/, fpx + 'px'); ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.globalAlpha = l.alpha;
      lines.forEach((t, i) => { const y = cy + (i - (lines.length - 1) / 2) * fpx * 1.15; ctx.lineJoin = 'round'; ctx.lineWidth = fpx * 0.28; ctx.strokeStyle = 'rgba(255,255,255,.85)'; ctx.strokeText(t, cx, y); ctx.fillStyle = l.fill; ctx.fillText(t, cx, y); });
    };
    for (const l of q) {
      if (l.alpha <= 0.01) continue;
      const f0 = parseFloat((l.font.match(/([\d.e-]+)px/) || [0, 11])[1]); ctx.font = l.font;
      const wid = t => ctx.measureText(t).width;
      if (l.at && l.at.room) {
        const P = l.at.room, xs = P.map(p => p.x), ys = P.map(p => p.y), X0 = Math.min(...xs), X1 = Math.max(...xs), Y0 = Math.min(...ys), Y1 = Math.max(...ys);
        const words = l.text.trim().split(/\s+/), forms = [[l.text.trim()]];
        for (let k = 1; k < words.length; k++) forms.push([words.slice(0, k).join(' '), words.slice(k).join(' ')]);
        if (words.length > 2) forms.push(words);
        const inside = r => [[r.x0, r.y0], [r.x1, r.y0], [r.x1, r.y1], [r.x0, r.y1]].every(([x, y]) => this._pointInPoly({ x, y }, P));
        let best = null;
        for (const k of [1, 0.85, 0.7]) {
          for (const clear of [true, false]) {
            for (const L of forms) {
              const w = Math.max(...L.map(wid)) * k, h = L.length * f0 * k * 1.15; if (w > X1 - X0 || h > Y1 - Y0) continue;
              for (let i = 0; i <= 80 && !best; i++) {
                const cx = i ? X0 + (X1 - X0) * ((i - 1) % 9 + 1) / 10 : l.x, cy = i ? Y0 + (Y1 - Y0) * (Math.floor((i - 1) / 9) + 1) / 10 : l.y, r = box(cx, cy, w, h);
                if (inside(r) && !hit(r, put) && !(clear && hit(r, glyphs))) best = { L, cx, cy, r, f: f0 * k };
              }
              if (best) break;
            }
            if (best) break;
          }
          if (best) break;
        }
        if (!best) { out += miss(l); continue; }
        put.push(best.r); text(l, best.L, best.cx, best.cy, best.f); continue;
      }
      const w = wid(l.text), h = f0, g = l.at && l.at.half, cy0 = l.base === 'middle' ? l.y : l.base === 'bottom' ? l.y - h / 2 : l.y + h / 2, cx0 = l.align === 'left' ? l.x + w / 2 : l.align === 'right' ? l.x - w / 2 : l.x;
      const c = [[cx0, cy0]];
      if (g) { const { x, y } = l.at, d = g + 2 / this.view.zoom; c.push([x, y - d - h / 2], [x + d + w / 2, y], [x - d - w / 2, y], [x + d + w / 2, y + d], [x - d - w / 2, y + d], [x + d + w / 2, y - d], [x - d - w / 2, y - d]); }
      if (l.at && l.at.path) {                                     // a cable's name goes along its own longest run that has room
        const S = l.at.path.slice(1).map((b, i) => [l.at.path[i], b]).map(([a, b]) => [a, b, Math.hypot(b.x - a.x, b.y - a.y)]).sort((a, b) => b[2] - a[2]).slice(0, 4), d = 2 / this.view.zoom; c.length = 0;
        for (const [a, b] of S) for (const t of [0.5, 0.35, 0.65, 0.2, 0.8]) { const x = a.x + (b.x - a.x) * t, y = a.y + (b.y - a.y) * t; if (Math.abs(b.x - a.x) >= Math.abs(b.y - a.y)) c.push([x, y - d - h / 2]); else c.push([x + d + w / 2, y], [x - d - w / 2, y]); }
      }
      let p = c.find(([x, y]) => { const r = box(x, y, w, h); return !hit(r, put) && !hit(r, glyphs); });
      if (!p && l.prio <= 1) p = c.find(([x, y]) => !hit(box(x, y, w, h), put)) || c[0];      // a board always has its name
      if (!p) { out += miss(l); continue; }
      put.push(box(p[0], p[1], w, h)); text(l, [l.text], p[0], p[1], f0);
    }
    ctx.globalAlpha = 1;
    return out;
  },
  _flushLabels(ctx) {
    const q = this._lq; this._lq = null;
    if (!q || !q.length) return;
    q.sort((a, b) => a.prio - b.prio || a.n - b.n);
    const placed = [], pad = 1.5 / this.view.zoom;
    for (const l of q) {
      ctx.font = l.font; ctx.textAlign = l.align; ctx.textBaseline = l.base;
      const w = ctx.measureText(l.text).width, h = parseFloat(l.font) || 11;
      const x0 = l.align === 'center' ? l.x - w / 2 : l.align === 'right' ? l.x - w : l.x;
      const y0 = l.base === 'middle' ? l.y - h / 2 : l.base === 'bottom' ? l.y - h : l.y;
      const r = { x0: x0 - pad, y0: y0 - pad, x1: x0 + w + pad, y1: y0 + h + pad };
      if (l.prio > 0 && placed.some(p => r.x0 < p.x1 && r.x1 > p.x0 && r.y0 < p.y1 && r.y1 > p.y0)) continue;
      placed.push(r);
      ctx.globalAlpha = l.alpha; ctx.fillStyle = l.fill;
      ctx.fillText(l.text, l.x, l.y);
    }
    ctx.globalAlpha = 1;
  },

  // ─── Foreground layer ───
  _drawFg() {
    const ctx = this.fgCtx; if (!ctx) return;
    const pm = AppState.planMarkup;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.cssW, this.cssH);
    ctx.save();
    this._applyView(ctx);
    const z = this.view.zoom;
    const sel = (typeof PlanMarkup !== 'undefined') ? PlanMarkup.selectedIds : new Set();
    this._lq = [];

    // z-order: rooms (zones, underneath) → trenches → crossings → routes → …
    for (const rm of (pm.rooms || [])) this._drawRoom(ctx, rm, sel.has(rm.id));
    if (typeof PlanWalls !== 'undefined') PlanWalls.draw(ctx, z);   // walls: the hatched band between the rooms (plan-walls.js)
    if (typeof PlanFireZones !== 'undefined') PlanFireZones.draw(ctx, z);   // fire zones over the rooms (Building plan only)
    if (typeof WifiWS !== 'undefined' && PlanMarkup.context === 'wifi') WifiWS.draw(ctx, z);   // the WiFi tab's signal heatmap, under the devices
    if (typeof CctvWS !== 'undefined' && PlanMarkup.context === 'cctv') CctvWS.draw(ctx, z);   // the CCTV tab's DORI coverage, under the devices
    if (typeof PlanSolar !== 'undefined') PlanSolar.draw(ctx, z);   // solar roofs (settings.solar.roofs)
    if (typeof RoofEditor !== 'undefined') RoofEditor.drawPlan(ctx, z);   // the roof editor: dimensions of the selected roof, and a change made here reaches its 3D view
    if (typeof PlanSolarArray !== 'undefined') PlanSolarArray.draw(ctx, z);   // the panels laid on them (Place array)
    for (const t of pm.trenches) this._drawTrench(ctx, t, sel.has(t.id));
    const xg = typeof PlanCrossings !== 'undefined' ? PlanCrossings.selectedGroup() : null;   // a whole crossing of several ducts selected: one outline, centre-line handles
    for (const c of pm.crossings) this._drawCrossing(ctx, c, sel.has(c.id), !!xg);
    if (xg) this._drawCrossGroup(ctx, xg);
    this._drawUnserviced(ctx, z);                                         // erven marked unserviced: hatched grey
    if (typeof PlanMvErf !== 'undefined') PlanMvErf.drawUnder(ctx, z);   // erven supplied at MV: tinted, "supplied by" their minisubs
    const served = this._servedOf(sel);                                  // a selected kiosk / manhole: the erven it serves
    this._drawServedUnder(ctx, served, z);
    for (const r of pm.routes) this._drawRoute(ctx, r, sel.has(r.id));
    if (typeof PlanReserveUI !== 'undefined' && PlanLayers.alpha('routeTypes', ['street'])) PlanReserveUI.drawPlanStreets(ctx, z);
    if (typeof RoadSectionsUI !== 'undefined' && RoadSectionsUI.overlayOn() && PlanLayers.alpha('routeTypes', ['street'])) RoadSectionsUI.drawOverlay(ctx, z);   // roads in their road section's colour   // kerb lines and kerb returns of the streets that have a carriageway
    this._drawLoadFeeds(ctx);
    for (const el of pm.elements) this._drawElementEntity(ctx, el, sel.has(el.id));
    if (typeof PlanMvNet !== 'undefined') PlanMvNet.draw(ctx, z);   // MV open points; with the network colouring on, position tags and minisubs with no MV cable
    if (typeof WifiWS !== 'undefined' && WifiWS.ownsMarker(false)) WifiWS.drawMarkers(ctx, z, sel);   // access points over the heat map
    this._drawServedOver(ctx, served, z);
    for (const tx of pm.texts) this._drawText(ctx, tx, sel.has(tx.id));
    for (const m of pm.measurements) this._drawMeasurement(ctx, m, sel.has(m.id));

    this._flushLabels(ctx);

    // Lux heatmap overlay (drawn above zones/routes, below tool ghosts)
    // False colour and isolux belong to the Lighting tab's view of the plan.
    if (typeof RoomCalc !== 'undefined' && typeof PlanMarkup !== 'undefined' && PlanMarkup.context === 'lighting') RoomCalc.draw(ctx, this.view.zoom);
    // Tool overlay (ghosts, rubber-bands, snap ring)
    if (typeof CivilPipes !== 'undefined') CivilPipes.draw(ctx, this.view.zoom);             // places closer to a known pipe than the clearance: red
    if (typeof PlanReroute !== 'undefined') PlanReroute.draw(ctx, this.view.zoom);           // a re-route preview: now grey, after dashed blue
    if (typeof PlanTools !== 'undefined' && PlanTools.drawOverlay) PlanTools.drawOverlay(ctx, z);
    ctx.restore();
    if (typeof PlanSolar !== 'undefined') PlanSolar.drawNorth(ctx, this.cssW);   // north arrow (screen space), once solar roofs exist
  },

  // ─── Unserviced erven (a park, open space, servitude): no supply, Auto layout's cables go round them ───
  // Their boundary hatched grey with a dashed outline, the word "unserviced" under the erf number; one without a boundary gets a grey ring.
  _drawUnserviced(ctx, z) {
    const pm = AppState.planMarkup, u = 1 / z;
    const list = pm.elements.filter(e => e.type === 'erf' && e.props && e.props.unserviced);
    if (!list.length) return;
    ctx.save();
    for (const e of list) {
      ctx.globalAlpha = this._emphasis('visibleElementTypes', 'erf', e);
      if (!ctx.globalAlpha) continue;
      ctx.strokeStyle = '#64748b'; ctx.lineWidth = 1.6 * u;
      if (Array.isArray(e.boundary) && e.boundary.length >= 3) {
        const path = () => { ctx.beginPath(); e.boundary.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)); ctx.closePath(); };
        path(); ctx.fillStyle = 'rgba(100,116,139,0.12)'; ctx.fill();
        ctx.save(); path(); ctx.clip();
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const p of e.boundary) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
        const gap = 9 * u; ctx.lineWidth = 1 * u; ctx.strokeStyle = 'rgba(71,85,105,0.55)'; ctx.beginPath();
        for (let t = x0 - (y1 - y0); t <= x1; t += gap) { ctx.moveTo(t, y1); ctx.lineTo(t + (y1 - y0), y0); }
        ctx.stroke(); ctx.restore();
        path(); ctx.setLineDash([6 * u, 4 * u]); ctx.lineWidth = 1.6 * u; ctx.strokeStyle = '#64748b'; ctx.stroke(); ctx.setLineDash([]);
      } else { ctx.beginPath(); ctx.arc(e.x, e.y, 14 * u, 0, 6.2832); ctx.setLineDash([4 * u, 3 * u]); ctx.stroke(); ctx.setLineDash([]); }
      ctx.font = `600 ${9 * u}px system-ui, sans-serif`; ctx.fillStyle = '#475569'; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
      ctx.fillText('unserviced', e.x, e.y - this.glyphHalf('erf', e.props, e) - 3 * u);
    }
    ctx.restore();
  },

  // ─── A selected kiosk / fibre manhole shows the erven it serves ───
  // Kiosk: the erven on its service cables (routes of type "service"), plus the ones its Demand row lists.
  // Manhole: the erven on its erf ducts ("fibreErf"), and its trunk ducts ("fibreBB") to the next manholes.
  // → [{ kiosk (the selected part), kind 'kiosk' | 'manhole', erven: [erf element], routes: [route to an erf], trunks: [route] }].
  _servedOf(sel) {
    const pm = AppState.planMarkup, out = [];
    if (!sel || !sel.size) return out;
    const R = AppState.reticulation;
    for (const k of pm.elements) {
      if ((k.type !== 'kiosk' && k.type !== 'manhole') || !sel.has(k.id)) continue;
      const kind = k.type, leg = kind === 'kiosk' ? 'service' : 'fibreErf';
      const ids = new Set(), routes = [], trunks = [];
      for (const r of pm.routes) {
        const end = r.fromId === k.id ? r.toId : r.toId === k.id ? r.fromId : null;
        if (r.fromId !== k.id && r.toId !== k.id) continue;
        if (r.type === leg) { if (end) ids.add(end); routes.push(r); }
        else if (kind === 'manhole' && r.type === 'fibreBB') trunks.push(r);
      }
      if (kind === 'kiosk') {
        const row = k.reticId && R && Array.isArray(R.kiosks) ? R.kiosks.find(x => x.id === k.reticId) : null;
        if (row && Array.isArray(row.erfs)) for (const e of row.erfs) { const el = pm.elements.find(x => x.type === 'erf' && x.reticId === e.id); if (el) ids.add(el.id); }
      }
      const erven = [...ids].map(id => pm.elements.find(x => x.id === id)).filter(x => x && x.type === 'erf');
      out.push({ kiosk: k, kind, erven, routes, trunks });
    }
    return out;
  },
  // Highlight colours: a kiosk amber, a manhole in the fibre colours (erf ducts pink, trunks purple).
  _SERVED_STYLE: {
    kiosk:   { fill: 'rgba(245,158,11,0.30)', line: '#f59e0b', tag: '#b45309' },
    manhole: { fill: 'rgba(219,39,119,0.22)', line: '#db2777', tag: '#9d174d', trunk: '#a855f7' },
  },
  _drawServedUnder(ctx, served, z) {
    if (!served.length) return;
    const u = 1 / z;
    ctx.save();
    for (const s of served) {
      const st = this._SERVED_STYLE[s.kind] || this._SERVED_STYLE.kiosk;
      for (const e of s.erven) {
        ctx.fillStyle = st.fill; ctx.strokeStyle = st.line; ctx.lineWidth = 2.2 * u;
        if (Array.isArray(e.boundary) && e.boundary.length >= 3) {
          ctx.beginPath(); e.boundary.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)); ctx.closePath(); ctx.fill(); ctx.stroke();
        } else { ctx.beginPath(); ctx.arc(e.x, e.y, 16 * u, 0, 6.2832); ctx.fill(); ctx.stroke(); }
      }
    }
    ctx.restore();
  },
  _drawServedOver(ctx, served, z) {
    if (!served.length) return;
    const u = 1 / z;
    const line = (r) => { if (!r.points || r.points.length < 2) return; ctx.beginPath(); r.points.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)); ctx.stroke(); };
    ctx.save(); ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    for (const s of served) {
      const st = this._SERVED_STYLE[s.kind] || this._SERVED_STYLE.kiosk;
      ctx.globalAlpha = 0.9; ctx.lineWidth = 3.4 * u;
      if (s.trunks && s.trunks.length) { ctx.strokeStyle = st.trunk; ctx.setLineDash([9 * u, 5 * u]); s.trunks.forEach(line); ctx.setLineDash([]); }
      ctx.strokeStyle = st.line; s.routes.forEach(line);
      ctx.globalAlpha = 1;
      const n = s.erven.length;
      let label = n ? `serves ${n} ${n === 1 ? 'erf' : 'erven'}` : (s.kind === 'manhole' ? 'no erven' : 'no erven connected');
      if (s.kind === 'manhole') label += ` · ${s.trunks.length} ${s.trunks.length === 1 ? 'trunk' : 'trunks'}`;
      ctx.font = `700 ${11 * u}px sans-serif`; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      const x = s.kiosk.x + 14 * u, y = s.kiosk.y - 16 * u, w = ctx.measureText(label).width + 10 * u;
      ctx.fillStyle = (n || s.trunks.length) ? st.tag : '#64748b'; ctx.fillRect(x, y - 9 * u, w, 18 * u);
      ctx.fillStyle = '#fff'; ctx.fillText(label, x + 5 * u, y);
    }
    ctx.restore();
  },

  _polyArea(pts) {
    if (!pts || pts.length < 3) return 0;
    let a = 0;
    for (let i = 0, n = pts.length; i < n; i++) {
      const p = pts[i], q = pts[(i + 1) % n];
      a += p.x * q.y - q.x * p.y;
    }
    return Math.abs(a) / 2;
  },

  _polyCentroid(pts) {
    let x = 0, y = 0;
    for (const p of pts) { x += p.x; y += p.y; }
    return { x: x / pts.length, y: y / pts.length };
  },

  _pointInPoly(pt, pts) {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const xi = pts[i].x, yi = pts[i].y, xj = pts[j].x, yj = pts[j].y;
      if (((yi > pt.y) !== (yj > pt.y)) && (pt.x < (xj - xi) * (pt.y - yi) / (yj - yi) + xi)) inside = !inside;
    }
    return inside;
  },

  findRoomAt(pt) {
    const rooms = AppState.planMarkup.rooms || [];
    for (let i = rooms.length - 1; i >= 0; i--) {
      const r = rooms[i];
      if (r.kind === 'perimeter' || r.kind === 'escape' || r.kind === 'obtrusive') {
        if (this._nearPolyline(pt, r.points, !!(r.lighting && r.lighting.closed), 8 / this.view.zoom)) return r;
        continue;
      }
      if (r.points.length >= 3 && this._pointInPoly(pt, r.points)) return r;
    }
    return null;
  },

  _nearPolyline(pt, pts, closed, tol) {
    const n = pts.length;
    for (let i = 0; i < (closed ? n : n - 1); i++) {
      const a = pts[i], b = pts[(i + 1) % n];
      const dx = b.x - a.x, dy = b.y - a.y, L2 = dx * dx + dy * dy;
      const t = L2 > 0 ? Math.max(0, Math.min(1, ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / L2)) : 0;
      if (Math.hypot(pt.x - (a.x + t * dx), pt.y - (a.y + t * dy)) <= tol) return true;
    }
    return false;
  },

  _drawRoom(ctx, rm, selected) {
    const perim = rm.kind === 'perimeter' || rm.kind === 'escape' || rm.kind === 'obtrusive';
    if (!rm.points || rm.points.length < (perim ? 2 : 3)) return;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(rm.points[0].x, rm.points[0].y);
    for (let i = 1; i < rm.points.length; i++) ctx.lineTo(rm.points[i].x, rm.points[i].y);
    if (!perim || (rm.lighting && rm.lighting.closed)) ctx.closePath();
    const outdoor = rm.kind === 'outdoor' || rm.kind === 'sports';
    // A room colour with no transparency of its own (a picked / imported one) is a tint, so the circuits,
    // fittings and underlay stay readable through it; the outline carries the full colour.
    const solid = !perim && typeof rm.color === 'string' && /^(#[0-9a-f]{3}|#[0-9a-f]{6}|rgb\()/i.test(rm.color.trim());
    // an outdoor area drawn round the building: the building is cut out (plan-space.js); the fill is clipped to the area
    const holes = outdoor && typeof PlanSpace !== 'undefined' ? PlanSpace.holesOf(rm) : [];
    if (!perim) {
      ctx.fillStyle = rm.color || (outdoor ? 'rgba(34,197,94,0.13)' : PLAN_DEFS.room.fill);
      if (solid) ctx.globalAlpha *= 0.16;
      if (holes.length) {
        ctx.save(); ctx.clip();
        ctx.beginPath();
        const ring = (pts) => { ctx.moveTo(pts[0].x, pts[0].y); for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y); ctx.closePath(); };
        ring(rm.points); for (const fp of holes) { ring(fp.outer); fp.inner.forEach(ring); }
        ctx.fill('evenodd');
        ctx.restore();
        ctx.beginPath(); ctx.moveTo(rm.points[0].x, rm.points[0].y); for (let i = 1; i < rm.points.length; i++) ctx.lineTo(rm.points[i].x, rm.points[i].y); ctx.closePath();
      } else ctx.fill();
      ctx.globalAlpha = 1;
    }
    ctx.strokeStyle = rm.open ? '#dc2626' : selected ? '#2563eb' : (solid ? rm.color : rm.kind === 'escape' ? '#dc2626' : rm.kind === 'obtrusive' ? '#b45309' : perim ? '#7c3aed' : outdoor ? '#16a34a' : PLAN_DEFS.room.stroke);
    ctx.lineWidth = (selected || rm.open ? 2.2 : (perim ? 2 : 1.2)) / this.view.zoom;
    if (perim || rm.open) ctx.setLineDash([8 / this.view.zoom, 5 / this.view.zoom]);   // an open room: its walls don't close (plan-walls.js)
    ctx.stroke();
    ctx.setLineDash([]);
    // Label: name + area (or length for a perimeter)
    const c = perim ? rm.points[Math.floor(rm.points.length / 2)] : ((holes.length && PlanSpace.labelPoint(rm)) || this._polyCentroid(rm.points));
    const f = this.factor();
    let size = '';
    if (f) {
      if (perim) size = `  ${(this._polyLen(rm.points) * f).toFixed(0)} m`;
      else size = `  ${((holes.length ? PlanSpace.netAreaPx(rm) : this._polyArea(rm.points)) * f * f).toFixed(1)} m²`;
    }
    const fpx = 12 / this.view.zoom;
    ctx.font = `${fpx}px system-ui, sans-serif`;
    ctx.fillStyle = this._cssVar('--plan-label', '#334155');
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    this._lbl(ctx, (rm.name || '') + size, c.x, c.y, selected ? 0 : 2, perim || outdoor ? null : { room: rm.points });
    ctx.restore();
  },


  // Opacity of an item under the layer rules (plan-layers.js): 1 on the shown
  // layer, ghosted (or 0 = hidden) off it, 0 on a hidden layer.
  _emphasis(entityTypeKey, type, el) {
    return PlanLayers.alpha(entityTypeKey, el ? PlanLayers.elementKeys(el) : [type]);
  },

  // Constant world-pixel half-extent of a device glyph (matches the source
  // apps, which draw fixed-size symbols that scale with zoom).
  // Scaled by the plan-wide Symbol scale (settings.symbolScale) and, when `el`
  // is given, that element's own scale (el.scale) — the two multiply.
  glyphHalf(type, props, el) {
    if (type === 'substation' && typeof PlanSubstation !== 'undefined') return PlanSubstation.halfWorld(props);   // drawn to scale: no symbol scale
    const base = (typeof PlanSymbols !== 'undefined' ? PlanSymbols.size(type, props) : 24) / 2;
    return base * this.symbolScale(el);
  },

  symbolScale(el) {
    const g = AppState.planMarkup && AppState.planMarkup.settings && AppState.planMarkup.settings.symbolScale;
    const k = el && el.scale;
    return ((g > 0) ? g : 1) * ((k > 0) ? k : 1);
  },

  _drawElementEntity(ctx, el, selected) {
    if (el.type === 'bd_wap' && typeof WifiWS !== 'undefined' && WifiWS.ownsMarker(this._exportingWifi)) return;   // the WiFi tab draws its own marker over the heat map
    const def = PLAN_DEFS.element(el.type);
    const color = this._colourOf(el.id) || (typeof PlanMvNet !== 'undefined' && PlanMvNet.elementColour(el)) || (el.type === 'load' ? PlanLoads.color(el) : PLAN_DEFS.elementColor(el.type, AppState.planMarkup.styles));
    const mvA = typeof PlanMvNet !== 'undefined' ? PlanMvNet.alphaOfElement(el) : 1;
    const half = this.glyphHalf(el.type, el.props, el);
    const bg = this._cssVar('--plan-stage-bg', '#ffffff');
    ctx.save();
    ctx.globalAlpha = this._emphasis('visibleElementTypes', el.type, el) * mvA;
    ctx.translate(el.x, el.y);
    if (el.rotation) ctx.rotate(el.rotation * Math.PI / 180);
    const sub = el.type === 'substation' && typeof PlanSubstation !== 'undefined';
    if (sub) PlanSubstation.draw(ctx, el, { color, bg, label: this._cssVar('--plan-label', '#334155'), zoom: this.view.zoom, selected });   // the footprint to scale, its own handles
    // Source-matched glyph; fall back to the registry primitive if absent.
    const fac = this.factor(), body = (fac && typeof PlanSymbols !== 'undefined') ? PlanSymbols.linearBody(el) : null;
    let drew = sub;
    if (sub) { /* drawn above */ } else if (body) {                       // a fitting at its real length and width (plan scale), at least 3 screen px thick
      const L = Math.max(body.length / fac, 3 / this.view.zoom), W = Math.max(body.width / fac, 3 / this.view.zoom);
      ctx.fillStyle = color + '55'; ctx.strokeStyle = color; ctx.lineWidth = 1.2 / this.view.zoom;
      if (body.round) {
        ctx.beginPath(); ctx.ellipse(0, 0, L / 2, W / 2, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      } else {
        ctx.fillRect(-L / 2, -W / 2, L, W); ctx.strokeRect(-L / 2, -W / 2, L, W);
      }
      if (body.length >= 2 * body.width) { ctx.beginPath(); ctx.moveTo(-L / 2, 0); ctx.lineTo(L / 2, 0); ctx.stroke(); }  // centre line = the long axis
      drew = true;
    } else {
      drew = (typeof PlanSymbols !== 'undefined') &&
        PlanSymbols.draw(ctx, el.type, { color, bg, sizeWorld: half * 2, props: el.props });
    }
    if (!drew) {
      PLAN_DEFS.drawElement(ctx, def, { sizePx: half, color, selected, strokeW: 1.5 / this.view.zoom });
    }
    const border = el.type === 'bd_wap' ? PLAN_DEFS.apBorder(el) : null;   // the model's ring (vendor-aps.js `border`: U7 Mesh blue, U7 Pro green)
    if (border) { ctx.strokeStyle = border; ctx.lineWidth = 2.5 / this.view.zoom; ctx.beginPath(); ctx.arc(0, 0, half * 0.5 + 3 / this.view.zoom, 0, Math.PI * 2); ctx.stroke(); }
    ctx.restore();
    // Label + selection ring in unrotated space
    ctx.save();
    ctx.globalAlpha = this._emphasis('visibleElementTypes', el.type, el) * mvA;
    if (selected && !sub) {
      const pad = 4 / this.view.zoom;
      ctx.strokeStyle = '#2563eb';
      ctx.lineWidth = 1.5 / this.view.zoom;
      ctx.fillStyle = 'rgba(37,99,235,0.16)';
      ctx.fillRect(el.x - half - pad, el.y - half - pad, (half + pad) * 2, (half + pad) * 2);
      ctx.setLineDash([4 / this.view.zoom, 3 / this.view.zoom]);
      ctx.strokeRect(el.x - half - pad, el.y - half - pad, (half + pad) * 2, (half + pad) * 2);
      ctx.setLineDash([]);
    }
    // On a phone (LightingWS sets `quietFittings`) a luminaire's label only shows once 1 m is 30 px on screen:
    // zoomed out, dozens of L1…L69 labels only cover the rooms.
    const quiet = this.quietFittings && !selected && typeof RoomCalc !== 'undefined' && RoomCalc._isCalcLight(el)
      && this.view.zoom / (this.factor() || 1) < 30;
    if (el.name && !quiet) {
      const fpx = 11 / this.view.zoom;
      ctx.font = `${fpx}px system-ui, sans-serif`;
      ctx.fillStyle = this._cssVar('--plan-label', '#334155');
      ctx.textAlign = 'center'; ctx.textBaseline = 'top';
      const plant = ['Plant', 'Power'].includes((def && def.group) || '');
      if (sub) {   // a substation's name sits above its top-left corner (the dimensions are below it, the rotate handle above the middle)
        const b = PlanSubstation.bounds(el); ctx.font = `600 ${12 / this.view.zoom}px system-ui, sans-serif`; ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
        this._lbl(ctx, el.name, el.x - b.hx, el.y - b.hy - 3 / this.view.zoom, selected ? 0 : 1);
      } else this._lbl(ctx, el.name, el.x, el.y + half + 2 / this.view.zoom, selected ? 0 : plant ? 1 : 3, { half, x: el.x, y: el.y });
      if (el.type === 'load') {
        ctx.font = `${9 / this.view.zoom}px system-ui, sans-serif`;
        this._lbl(ctx, `${PlanLoads.kw(el)} kW`, el.x, el.y + half + 2 / this.view.zoom + fpx, selected ? 0 : 3);
      }
    }
    // Link badge (UX-5): a small chain glyph on elements linked to the SLD.
    if (el.sldId && !this._clean) this._drawLinkBadge(ctx, el.x + half, el.y - half);
    ctx.restore();
  },

  // A small blue chain-link badge marking a plan element linked to the SLD.
  _drawLinkBadge(ctx, wx, wy) {
    const s = 1 / this.view.zoom;
    ctx.save();
    ctx.translate(wx, wy);
    ctx.scale(s, s);
    ctx.lineWidth = 1.2;
    // White disc so the glyph reads over any symbol/plan.
    ctx.beginPath(); ctx.arc(0, 0, 6, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff'; ctx.fill();
    ctx.strokeStyle = '#2563eb'; ctx.stroke();
    // Two interlocking rings → a chain link.
    ctx.strokeStyle = '#2563eb'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.ellipse(-1.6, 0, 2.4, 1.4, -Math.PI / 4, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.ellipse(1.6, 0, 2.4, 1.4, -Math.PI / 4, 0, Math.PI * 2); ctx.stroke();
    ctx.restore();
  },

  _routeColor(r) { return this._colourOf(r.id) || (typeof PlanMvNet !== 'undefined' && PlanMvNet.routeColour(r)) || PLAN_DEFS.routeColor(r.type, AppState.planMarkup.styles); },

  _drawRoute(ctx, r, selected) {
    if (!r.points || r.points.length < 1) return;
    const def = PLAN_DEFS.route(r.type);
    ctx.save();
    ctx.globalAlpha = this._emphasis('routeTypes', r.type) * (typeof PlanMvNet !== 'undefined' ? PlanMvNet.alphaOfRoute(r) : 1);   // a network picked in MV networks: the others dim
    ctx.strokeStyle = this._routeColor(r);
    ctx.lineWidth = ((def && def.width) || 2) * (selected ? 2 : 1) * (this._colourOf(r.id) ? 1.7 : 1) / this.view.zoom;
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    const dashed = def && def.lineStyle === 'dashed';
    ctx.setLineDash(dashed ? [8 / this.view.zoom, 5 / this.view.zoom] : []);
    if (selected) {   // halo: a soft wide band under the cable so the selection reads at any zoom
      ctx.save();
      ctx.globalAlpha *= 0.28; ctx.strokeStyle = '#2563eb'; ctx.lineWidth = 12 / this.view.zoom; ctx.setLineDash([]);
      this._pathPoly(ctx, r.points, r.curved); ctx.stroke();
      ctx.restore();
    }
    this._pathPoly(ctx, r.points, r.curved);
    ctx.stroke();
    ctx.setLineDash([]);
    // Vertices when selected
    if (selected) {
      const rr = 3 / this.view.zoom;
      ctx.fillStyle = '#2563eb';
      for (const p of r.points) { ctx.beginPath(); ctx.arc(p.x, p.y, rr, 0, Math.PI * 2); ctx.fill(); }
    }
    // Midpoint label: cable type + length (Layers › Route labels: all / selected only / none)
    const rl = (AppState.planMarkup.settings || {}).routeLabels;
    // Circuit segments (no endpoints to name) show their length only when selected or when there is
    // room: otherwise every 2 m hop between fittings prints a number over the drawing.
    const hop = def && def.requiresEndpoints === false && r.points.length >= 2 && !selected
      && this._polyLen(r.points) * this.view.zoom < 70;
    if (!hop && r.points.length >= 2 && (rl === 'none' ? false : rl === 'selected' ? selected : true)) {
      const mid = r.points[Math.floor(r.points.length / 2) - (r.points.length % 2 === 0 ? 1 : 0)];
      const len = this._polyLen(r.points);
      const label = this._clean ? (r.cableType || '') : (r.cableType ? r.cableType + '  ' : '') + this.lenLabel(len);
      const fpx = 11 / this.view.zoom;
      ctx.font = `${fpx}px system-ui, sans-serif`;
      ctx.fillStyle = this._routeColor(r);
      ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
      this._lbl(ctx, label, mid.x, mid.y - 3 / this.view.zoom, selected ? 0 : 2, { path: r.points });
    }
    ctx.restore();
  },

  // Supply cable of every custom load: a straight line from its mini-sub or
  // kiosk (derived from the load's `fedFrom`, so it is not a separate item).
  _drawLoadFeeds(ctx) {
    const pm = AppState.planMarkup;
    const a = PlanLayers.alpha('routeTypes', ['loadfeed']);
    if (!a) return;
    for (const el of pm.elements) {
      if (el.type !== 'load') continue;
      const l = PlanLoads.feedLine(el); if (!l) continue;
      const color = PlanLoads.color(el), z = this.view.zoom;
      ctx.save();
      ctx.globalAlpha = a;
      ctx.strokeStyle = color; ctx.lineWidth = 1.6 / z; ctx.lineCap = 'round';
      ctx.setLineDash([7 / z, 4 / z]);
      ctx.beginPath(); ctx.moveTo(l.a.x, l.a.y); ctx.lineTo(l.b.x, l.b.y); ctx.stroke();
      ctx.setLineDash([]);
      const m = PlanLoads.feedLengthM(el);
      const label = (el.props.cableType ? el.props.cableType + '  ' : '') + (m != null ? this.lenLabel(this._polyLen([l.a, l.b])) : '');
      if (label.trim()) {
        ctx.font = `${11 / z}px system-ui, sans-serif`;
        ctx.fillStyle = color; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
        ctx.fillText(label, (l.a.x + l.b.x) / 2, (l.a.y + l.b.y) / 2 - 3 / z);
      }
      ctx.restore();
    }
  },

  _drawTrench(ctx, t, selected) {
    if (!t.points || t.points.length < 1) return;
    const def = PLAN_DEFS.trenchTypes[t.excType] || { color: 'rgba(120,120,120,0.4)', width: 0.5 };
    const f = this.factor();
    const w = typeof RoadSections !== 'undefined' ? RoadSections.trenchSize(t).w : (t.widthOverride || def.width);   // its own, else its road section's / the project standard
    const wPx = f ? (w / f) : (10 / this.view.zoom);
    ctx.save();
    ctx.globalAlpha = this._emphasis('trenchTypes', t.excType);
    ctx.strokeStyle = def.color;
    ctx.lineWidth = wPx;
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(t.points[0].x, t.points[0].y);
    for (let i = 1; i < t.points.length; i++) ctx.lineTo(t.points[i].x, t.points[i].y);
    ctx.stroke();
    if (selected) {
      ctx.strokeStyle = '#2563eb';
      ctx.lineWidth = 1.5 / this.view.zoom;
      ctx.stroke();
    }
    ctx.restore();
  },

  // a road crossing duct: coloured and as wide as its size (110 mm orange, 160 mm red and wider), the size written at its middle once it is
  // long enough on screen; selected = a blue halo and a handle at each end (drag them with the select tool)
  // a selected crossing of several ducts: one outline round the bundle and a handle at each end of its centre line
  _drawCrossGroup(ctx, list) {
    const z = this.view.zoom, ctr = PlanCrossings.centre(list), dx = ctr.p2.x - ctr.p1.x, dy = ctr.p2.y - ctr.p1.y, L = Math.hypot(dx, dy) || 1;
    const nx = -dy / L, ny = dx / L, half = PlanCrossings.spPx(PlanCrossings.spacing(list)) * (list.length - 1) / 2 + 6 / z;
    ctx.save(); ctx.fillStyle = 'rgba(37,99,235,.12)'; ctx.strokeStyle = '#2563eb'; ctx.lineWidth = 1.5 / z;
    ctx.beginPath(); ctx.moveTo(ctr.p1.x + nx * half, ctr.p1.y + ny * half); ctx.lineTo(ctr.p2.x + nx * half, ctr.p2.y + ny * half); ctx.lineTo(ctr.p2.x - nx * half, ctr.p2.y - ny * half); ctx.lineTo(ctr.p1.x - nx * half, ctr.p1.y - ny * half); ctx.closePath(); ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#fff'; ctx.lineWidth = 2 / z; for (const p of [ctr.p1, ctr.p2]) { ctx.beginPath(); ctx.arc(p.x, p.y, 5 / z, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); }
    ctx.restore();
  },

  _drawCrossing(ctx, c, selected, inGroup) {
    if (!c.p1 || !c.p2) return;
    const D = PLAN_DEFS.crossings, st = (D.style && D.style[c.size]) || { color: D.color, width: 3 }, z = this.view.zoom;
    ctx.save();
    if (selected && !inGroup) { ctx.strokeStyle = 'rgba(37,99,235,.35)'; ctx.lineWidth = (st.width + 5) / z; ctx.lineCap = 'round'; ctx.beginPath(); ctx.moveTo(c.p1.x, c.p1.y); ctx.lineTo(c.p2.x, c.p2.y); ctx.stroke(); }
    ctx.strokeStyle = st.color; ctx.lineWidth = st.width / z; ctx.lineCap = 'butt';
    ctx.beginPath(); ctx.moveTo(c.p1.x, c.p1.y); ctx.lineTo(c.p2.x, c.p2.y); ctx.stroke();
    const len = Math.hypot(c.p2.x - c.p1.x, c.p2.y - c.p1.y) * z;
    if (c.size && len > 34) {
      const mx = (c.p1.x + c.p2.x) / 2, my = (c.p1.y + c.p2.y) / 2; let a = Math.atan2(c.p2.y - c.p1.y, c.p2.x - c.p1.x); if (Math.abs(a) > Math.PI / 2) a += Math.PI;
      ctx.save(); ctx.translate(mx, my); ctx.rotate(a); ctx.font = `700 ${9 / z}px system-ui, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
      ctx.lineWidth = 3 / z; ctx.strokeStyle = 'rgba(255,255,255,.9)'; ctx.strokeText(c.size, 0, -(st.width / 2 + 1) / z); ctx.fillStyle = st.color; ctx.fillText(c.size, 0, -(st.width / 2 + 1) / z);
      ctx.restore();
    }
    if (selected && !inGroup) { ctx.fillStyle = '#fff'; ctx.strokeStyle = '#2563eb'; ctx.lineWidth = 1.5 / z; for (const p of [c.p1, c.p2]) { ctx.beginPath(); ctx.arc(p.x, p.y, 4.5 / z, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); } }
    ctx.restore();
  },

  _drawText(ctx, tx, selected) {
    ctx.save();
    const fpx = (tx.fontSize || 14) / this.view.zoom;
    ctx.font = `${fpx}px system-ui, sans-serif`;
    ctx.fillStyle = tx.color || this._cssVar('--plan-label', '#111827');
    ctx.textAlign = 'left'; ctx.textBaseline = 'top';
    ctx.fillText(tx.text || '', tx.x, tx.y);
    if (selected) {
      const w = ctx.measureText(tx.text || '').width;
      ctx.strokeStyle = '#2563eb';
      ctx.lineWidth = 1 / this.view.zoom;
      ctx.strokeRect(tx.x - 2 / this.view.zoom, tx.y - 2 / this.view.zoom, w + 4 / this.view.zoom, fpx + 4 / this.view.zoom);
    }
    ctx.restore();
  },

  _drawMeasurement(ctx, m, selected) {
    if (!m.points || m.points.length < 2) return;
    if (m.area && m.points.length >= 3) return this._drawAreaMeasurement(ctx, m, selected);
    ctx.save();
    ctx.strokeStyle = PLAN_DEFS.annotations.measurement.color;
    ctx.lineWidth = (selected ? 2 : 1.5) / this.view.zoom;
    ctx.setLineDash([6 / this.view.zoom, 4 / this.view.zoom]);
    ctx.beginPath();
    ctx.moveTo(m.points[0].x, m.points[0].y);
    for (let i = 1; i < m.points.length; i++) ctx.lineTo(m.points[i].x, m.points[i].y);
    ctx.stroke();
    ctx.setLineDash([]);
    const len = this._polyLen(m.points);
    const mid = m.points[m.points.length - 1];
    const fpx = 11 / this.view.zoom;
    ctx.font = `${fpx}px system-ui, sans-serif`;
    ctx.fillStyle = PLAN_DEFS.annotations.measurement.color;
    ctx.fillText(this.lenLabel(len), mid.x + 4 / this.view.zoom, mid.y);
    ctx.restore();
  },

  // An area measurement (`m.area`): the closed outline, a light fill, and its area and perimeter at the middle.
  _drawAreaMeasurement(ctx, m, selected) {
    const z = this.view.zoom, col = PLAN_DEFS.annotations.measurement.color, pts = m.points;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.closePath();
    ctx.globalAlpha = selected ? 0.18 : 0.1; ctx.fillStyle = col; ctx.fill();
    ctx.globalAlpha = 1;
    ctx.strokeStyle = col; ctx.lineWidth = (selected ? 2 : 1.5) / z;
    ctx.setLineDash([6 / z, 4 / z]); ctx.stroke(); ctx.setLineDash([]);
    const c = this._polyCentroid(pts), fpx = 11 / z;
    ctx.font = `600 ${fpx}px system-ui, sans-serif`; ctx.fillStyle = col; ctx.textAlign = 'center';
    ctx.fillText(this.areaLabel(this._polyArea(pts)), c.x, c.y);
    ctx.font = `${fpx * 0.9}px system-ui, sans-serif`;
    ctx.fillText('perimeter ' + this.lenLabel(this._polyLen(pts, true)), c.x, c.y + fpx * 1.2);
    ctx.restore();
  },

  // Shoelace area of a closed outline, in world units².
  _polyArea(pts) {
    let a = 0;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) a += pts[j].x * pts[i].y - pts[i].x * pts[j].y;
    return Math.abs(a) / 2;
  },

  // The area's centroid (falls back to the mean of the corners for a degenerate outline).
  _polyCentroid(pts) {
    let a = 0, cx = 0, cy = 0;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const f = pts[j].x * pts[i].y - pts[i].x * pts[j].y;
      a += f; cx += (pts[j].x + pts[i].x) * f; cy += (pts[j].y + pts[i].y) * f;
    }
    if (Math.abs(a) < 1e-9) return { x: pts.reduce((s, p) => s + p.x, 0) / pts.length, y: pts.reduce((s, p) => s + p.y, 0) / pts.length };
    return { x: cx / (3 * a), y: cy / (3 * a) };
  },

  // An area in world units² as m² on a scaled plan (ha above 10 000 m²), else px².
  areaLabel(px2) {
    const f = this.factor();
    if (!f) return `${Math.round(px2)} px²`;
    const m2 = px2 * f * f;
    return m2 >= 10000 ? `${(m2 / 10000).toFixed(3)} ha (${Math.round(m2).toLocaleString()} m²)` : `${m2.toFixed(m2 < 100 ? 2 : 1)} m²`;
  },

  _polyLen(pts, closed) {
    if (closed && pts.length > 2) return this._polyLen(pts) + Math.hypot(pts[0].x - pts[pts.length - 1].x, pts[0].y - pts[pts.length - 1].y);
    let d = 0;
    for (let i = 1; i < pts.length; i++) d += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    return d;
  },

  // Render the annotated plan (background images + all markup, no chrome) into
  // an arbitrary 2D context mapping worldRect → device at `scale` px per world
  // unit. Reuses the on-screen entity renderers by briefly repointing the view
  // (so 1/zoom chrome resolves to device px) and disabling layer dimming.
  // opts: layerId = that layer only (the others as Layers… says); px = canvas pixels per drawing pixel, so text and line widths keep
  // their size on paper at a high resolution; also = element types shown with that layer; clean = a sheet to issue: no cable lengths beside the routes, no link badges.
  renderExport(ctx, worldRect, scale, opts) {
    const zoom = scale / ((opts && opts.px) || 1);
    this._clean = !!(opts && opts.clean); if (typeof PlanLayers !== 'undefined') PlanLayers.also = (opts && opts.also) || null;
    const pm = AppState.planMarkup;
    const savedView = this.view;
    const savedLayer = pm.activeLayerId;
    this.view = { zoom, panX: 0, panY: 0 };
    pm.activeLayerId = (opts && opts.layerId) || null; // null: full opacity for every entity in the export
    ctx.save();
    try {   // the view is always put back: a throw here must not leave the plan on the export's view
    ctx.setTransform(scale, 0, 0, scale, -worldRect.minX * scale, -worldRect.minY * scale);
    // Background plan images
    for (const p of pm.plans) {
      if (p.visible === false) continue;
      const img = (typeof PlanImages !== 'undefined') ? PlanImages.getElementImage(p.imageId) : null;
      if (!img) continue;
      ctx.save();
      ctx.globalAlpha = (typeof p.opacity === 'number') ? p.opacity : 1;
      this._applyPlanTransform(ctx, p);
      try { ctx.drawImage(img, 0, 0); } catch (e) { /* not decoded */ }
      ctx.restore();
    }
    // DXF drawings, coloured for the export's white sheet.
    if (typeof PlanDxfImport !== 'undefined') PlanDxfImport.draw(ctx, zoom, worldRect, { dark: false, fg: '#1f2937' });
    // Markup, same z-order as the screen (no selection/tool overlay)
    if (typeof PlanMvNet !== 'undefined') PlanMvNet._export = true;   // no hover dimming on a sheet
    this._lq = null;   // the screen's declutter queue is not used: an image export draws every label, a sheet to issue places them (_flushSheet)
    this._sq = this._clean ? [] : null; let left = 0;
    for (const rm of (pm.rooms || [])) this._drawRoom(ctx, rm, false);
    if (typeof PlanWalls !== 'undefined') PlanWalls.draw(ctx, zoom, { noSel: true });
    if (typeof WifiWS !== 'undefined' && WifiWS.exportHeat()) WifiWS.draw(ctx, zoom);   // Heatmap on sheet / PNG exports (WiFi tab setting)
    if (typeof CctvWS !== 'undefined' && CctvWS.exportHeat()) CctvWS.draw(ctx, zoom);   // CCTV coverage on sheet / PNG exports (CCTV tab setting)
    for (const t of pm.trenches) this._drawTrench(ctx, t, false);
    for (const c of pm.crossings) this._drawCrossing(ctx, c, false);
    for (const r of pm.routes) this._drawRoute(ctx, r, false);
    this._drawLoadFeeds(ctx);
    this._exportingWifi = true;
    try { for (const el of pm.elements) this._drawElementEntity(ctx, el, false); } finally { this._exportingWifi = false; }
    if (typeof PlanMvNet !== 'undefined') PlanMvNet.draw(ctx, zoom);   // open points (and the network tags when the colouring is on)
    if (typeof WifiWS !== 'undefined' && WifiWS.ownsMarker(true)) WifiWS.drawMarkers(ctx, zoom, new Set());
    for (const tx of pm.texts) this._drawText(ctx, tx, false);
    for (const m of pm.measurements) this._drawMeasurement(ctx, m, false);
    if (this._sq) {
      const G = []; for (const e of pm.elements) { if (this._emphasis('visibleElementTypes', e.type, e) <= 0.01) continue; const h = this.glyphHalf(e.type, e.props, e); G.push({ x0: e.x - h, x1: e.x + h, y0: e.y - h, y1: e.y + h }); }
      left = this._flushSheet(ctx, G, worldRect);
    }
    return left;
    } finally {
      this._clean = false; this._sq = null; if (typeof PlanLayers !== 'undefined') PlanLayers.also = null;
      if (typeof PlanMvNet !== 'undefined') PlanMvNet._export = false;
      ctx.restore();
      this.view = savedView;
      pm.activeLayerId = savedLayer;
    }
  },

  // World rectangle for exports: the crop box if set, else the content bbox
  // padded a little. Returns null when there's nothing to export.
  exportWorldRect(padFrac) {
    const pm = AppState.planMarkup;
    if (pm.cropBox && pm.cropBox.w > 1 && pm.cropBox.h > 1) {
      const c = pm.cropBox;
      return { minX: c.x, minY: c.y, maxX: c.x + c.w, maxY: c.y + c.h };
    }
    const b = this._contentBBox();
    if (!b) return null;
    const pf = padFrac || 0.03;
    const px = (b.maxX - b.minX) * pf + 10, py = (b.maxY - b.minY) * pf + 10;
    return { minX: b.minX - px, minY: b.minY - py, maxX: b.maxX + px, maxY: b.maxY + py };
  },

  // Trace a polyline, or a Catmull-Rom spline through the points when curved.
  _pathPoly(ctx, pts, curved) {
    ctx.beginPath();
    if (!curved || pts.length < 3) {
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
      return;
    }
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i - 1] || pts[i];
      const p1 = pts[i], p2 = pts[i + 1];
      const p3 = pts[i + 2] || p2;
      const c1x = p1.x + (p2.x - p0.x) / 6, c1y = p1.y + (p2.y - p0.y) / 6;
      const c2x = p2.x - (p3.x - p1.x) / 6, c2y = p2.y - (p3.y - p1.y) / 6;
      ctx.bezierCurveTo(c1x, c1y, c2x, c2y, p2.x, p2.y);
    }
  },

  // ─── Hit testing (thresholds in screen px, converted to world via /zoom) ───
  _distToSeg(p, a, b) {
    const dx = b.x - a.x, dy = b.y - a.y;
    const l2 = dx * dx + dy * dy;
    if (l2 === 0) return Math.hypot(p.x - a.x, p.y - a.y);
    let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
  },

  findElementAt(pt, tolPx) {
    const pm = AppState.planMarkup;
    const tol = (tolPx != null ? tolPx : 6) / this.view.zoom;
    for (let i = pm.elements.length - 1; i >= 0; i--) {
      const el = pm.elements[i];
      if (el.type === 'substation' || !PlanLayers.pickableEl(el)) continue;
      const half = this.glyphHalf(el.type, el.props, el);
      if (Math.abs(pt.x - el.x) <= half + tol && Math.abs(pt.y - el.y) <= half + tol) return el;
    }
    // a substation covers its whole footprint: only where no part placed in it is under the point
    for (let i = pm.elements.length - 1; i >= 0; i--) {
      const el = pm.elements[i];
      if (el.type === 'substation' && PlanLayers.pickableEl(el) && PlanSubstation.hit(el, pt, tol * this.factorOr())) return el;
    }
    return null;
  },
  factorOr() { return this.factor() || 0.05; },   // metres per world unit, the 1 m = 20 units fallback on an uncalibrated plan

  // Every element whose glyph (plus tolerance) covers the point, nearest
  // centre first (ties: topmost). Stacked / near-touching glyphs all appear so
  // repeated clicks can cycle through them.
  findElementsAt(pt, tolPx) {
    const pm = AppState.planMarkup;
    const tol = (tolPx != null ? tolPx : 6) / this.view.zoom;
    const hits = [];
    for (let i = pm.elements.length - 1; i >= 0; i--) {
      const el = pm.elements[i];
      if (!PlanLayers.pickableEl(el)) continue;
      if (el.type === 'substation') {   // its footprint: inside it, or (strict test, tolPx 0) only on its outline so the cables and parts in it come first
        const tm = tol * this.factorOr(), inside = PlanSubstation.hit(el, pt, tm);
        if (inside && (tolPx !== 0 || PlanSubstation.onEdge(el, pt, 6 * this.factorOr() / this.view.zoom))) hits.push({ el, dist: 1e12, order: pm.elements.length - i });
        continue;
      }
      const half = this.glyphHalf(el.type, el.props, el);
      if (Math.abs(pt.x - el.x) <= half + tol && Math.abs(pt.y - el.y) <= half + tol) {
        hits.push({ el, dist: Math.hypot(pt.x - el.x, pt.y - el.y), order: pm.elements.length - i });
      }
    }
    hits.sort((a, b) => (Math.abs(a.dist - b.dist) < 0.5 / this.view.zoom ? a.order - b.order : a.dist - b.dist));
    return hits.map(h => h.el);
  },

  // Every trench within tolerance of the point (topmost first).
  findTrenchesAt(pt, tolPx) {
    const pm = AppState.planMarkup;
    const tol = (tolPx || 8) / this.view.zoom;
    const out = [];
    for (let i = pm.trenches.length - 1; i >= 0; i--) {
      const t = pm.trenches[i];
      if (!PlanLayers.pickableTrench(t)) continue;
      for (let s = 1; s < t.points.length; s++) {
        if (this._distToSeg(pt, t.points[s - 1], t.points[s]) <= tol) { out.push(t); break; }
      }
    }
    return out;
  },

  // Persisted measurement polylines within tolerance of the point (topmost first).
  findMeasurementsAt(pt, tolPx) {
    const tol = (tolPx || 8) / this.view.zoom;
    const out = [];
    const ms = AppState.planMarkup.measurements || [];
    for (let i = ms.length - 1; i >= 0; i--) {
      const m = ms[i];
      const P = m.points || [], segs = m.area && P.length >= 3 ? P.length : P.length - 1;   // an area also has its closing side
      for (let s = 1; s <= segs; s++) {
        if (this._distToSeg(pt, P[s - 1], P[s % P.length]) <= tol) { out.push(m); break; }
      }
    }
    return out;
  },

  // Crossing markers (p1–p2 segments) within tolerance of the point.
  findCrossingsAt(pt, tolPx) {
    const tol = (tolPx || 8) / this.view.zoom;
    const cs = AppState.planMarkup.crossings || [];
    const out = [];
    for (let i = cs.length - 1; i >= 0; i--) {
      if (this._distToSeg(pt, cs[i].p1, cs[i].p2) <= tol) out.push(cs[i]);
    }
    return out;
  },

  findRouteAt(pt, tolPx) {
    const pm = AppState.planMarkup;
    const tol = (tolPx || 8) / this.view.zoom;
    for (let i = pm.routes.length - 1; i >= 0; i--) {
      const r = pm.routes[i];
      if (!PlanLayers.pickableRoute(r)) continue;
      for (let s = 1; s < r.points.length; s++) {
        if (this._distToSeg(pt, r.points[s - 1], r.points[s]) <= tol) return { route: r, segIndex: s - 1 };
      }
    }
    return null;
  },

  // Every route within tolerance of the point, nearest first (ties: topmost).
  // Overlapping cables (a ring tie running back along the feed, routes sharing
  // a corridor) all appear, so repeated clicks can cycle through them.
  findRoutesAt(pt, tolPx) {
    const pm = AppState.planMarkup;
    const tol = (tolPx || 8) / this.view.zoom;
    const hits = [];
    for (let i = pm.routes.length - 1; i >= 0; i--) {
      const r = pm.routes[i];
      if (!PlanLayers.pickableRoute(r)) continue;
      let best = Infinity;
      for (let s = 1; s < r.points.length; s++) {
        best = Math.min(best, this._distToSeg(pt, r.points[s - 1], r.points[s]));
      }
      if (best <= tol) hits.push({ route: r, dist: best, order: pm.routes.length - i });
    }
    hits.sort((a, b) => (Math.abs(a.dist - b.dist) < 0.5 / this.view.zoom ? a.order - b.order : a.dist - b.dist));
    return hits;
  },

  findTrenchAt(pt, tolPx) {
    const pm = AppState.planMarkup;
    const tol = (tolPx || 8) / this.view.zoom;
    for (let i = pm.trenches.length - 1; i >= 0; i--) {
      const t = pm.trenches[i];
      if (!PlanLayers.pickableTrench(t)) continue;
      for (let s = 1; s < t.points.length; s++) {
        if (this._distToSeg(pt, t.points[s - 1], t.points[s]) <= tol) return { trench: t, segIndex: s - 1 };
      }
    }
    return null;
  },

  findVertexAt(pts, pt, tolPx) {
    const tol = (tolPx || 8) / this.view.zoom;
    for (let i = 0; i < pts.length; i++) {
      if (Math.hypot(pt.x - pts[i].x, pt.y - pts[i].y) <= tol) return i;
    }
    return -1;
  },

  // Any route vertex under the point → {route, index} (topmost first).
  findRouteVertexAt(pt, tolPx) {
    const pm = AppState.planMarkup;
    for (let i = pm.routes.length - 1; i >= 0; i--) {
      if (!PlanLayers.pickableRoute(pm.routes[i])) continue;
      const vi = this.findVertexAt(pm.routes[i].points, pt, tolPx || 9);
      if (vi >= 0) return { route: pm.routes[i], index: vi };
    }
    return null;
  },

  // Ordered list of everything under the cursor (for tie-break cycling later).
  hitStack(pt) {
    const out = [];
    const el = this.findElementAt(pt); if (el) out.push({ kind: 'element', item: el });
    for (const h of this.findRoutesAt(pt)) out.push({ kind: 'route', item: h.route });
    const t = this.findTrenchAt(pt); if (t) out.push({ kind: 'trench', item: t.trench });
    return out;
  },

  // ─── Pointer pipeline (Pointer Events only) ───
  _bindEvents() {
    this.fg.addEventListener('pointerdown', (e) => this._onDown(e));
    // move/up on document so drags never stick if the pointer leaves the canvas
    document.addEventListener('pointermove', (e) => this._onMove(e));
    document.addEventListener('pointerup', (e) => this._onUp(e));
    document.addEventListener('pointercancel', (e) => this._onUp(e));
    this.fg.addEventListener('wheel', (e) => this._onWheel(e), { passive: false });
    // The middle button pans: no browser autoscroll (Windows) or primary-selection paste (Linux).
    this.fg.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); });
    this.fg.addEventListener('auxclick', (e) => { if (e.button === 1) e.preventDefault(); });
    this.fg.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (!this._isActive()) return;
      // Right-click a route node → delete it; otherwise cancel any tool gesture.
      const pt = this.screenToWorld(e.clientX, e.clientY);
      if (typeof PlanTools !== 'undefined' && PlanTools.deleteVertexAt && PlanTools.deleteVertexAt(pt)) return;
      if (typeof PlanWalls !== 'undefined' && PlanTools.active && PlanTools.active.id === 'select' && (PlanWalls.roomShiftClick(pt, this.view.zoom) || PlanWalls.shiftClick(pt, this.view.zoom))) return;   // double-click a wall: a corner there
      // Select tool: the item menu (select similar, rotate, delete…). Any other
      // armed tool: right-click cancels the gesture as before.
      if (typeof PlanTools !== 'undefined' && PlanTools.active && PlanTools.active.id === 'select' &&
          typeof PlanMarkup !== 'undefined' && PlanMarkup.openContextMenu(e, pt)) return;
      if (typeof PlanTools !== 'undefined' && PlanTools.cancel) PlanTools.cancel();
    });
    // Double-click a route node → delete it.
    this.fg.addEventListener('dblclick', (e) => {
      if (!this._isActive()) return;
      const pt = this.screenToWorld(e.clientX, e.clientY);
      if (typeof PlanTools !== 'undefined' && PlanTools.deleteVertexAt && PlanTools.deleteVertexAt(pt)) return;
      if (typeof PlanFireZones !== 'undefined' && (!PlanTools.active || PlanTools.active.id === 'select') && PlanFireZones.addNodeAtEdge(pt, this.view.zoom)) return;   // double-click an edge of a selected fire zone: a corner there
      if (typeof PlanSolar !== 'undefined') PlanSolar.addNodeAtEdge(pt, this.view.zoom);   // double-click an edge of a solar roof: add a corner
    });
    // Space-hold pan (guarded to the active workspace)
    document.addEventListener('keydown', (e) => {
      if (e.code !== 'Space' || this.spaceDown) return;
      if (!(typeof PlanMarkup !== 'undefined' && PlanMarkup._active)) return;
      const tag = e.target.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || e.target.isContentEditable) return;
      this.spaceDown = true;
      this.fg.style.cursor = 'grab';
      if (e.target === document.body) e.preventDefault();
    });
    document.addEventListener('keyup', (e) => {
      if (e.code === 'Space') { this.spaceDown = false; this._restoreCursor(); }
    });
    window.addEventListener('blur', () => { this.spaceDown = false; this._restoreCursor(); });
  },

  // A pan from this pointer event; `panStart` = the last pointer position (client px).
  startPan(e) {
    this.isPanning = true;
    this.panStart = { x: e.clientX, y: e.clientY };
  },
  endPan() {
    this.isPanning = false;
    this.panStart = null;
    this._restoreCursor();
  },

  _restoreCursor() {
    if (typeof PlanTools !== 'undefined' && PlanTools.applyCursor) PlanTools.applyCursor();
    else this.fg.style.cursor = 'default';
  },

  _isActive() { return typeof PlanMarkup !== 'undefined' && PlanMarkup._active; },
  // A UI.alert/confirm/prompt is open: the plan takes no pointer input behind it.
  _dialogOpen() { return !!document.querySelector('.ui-dialog'); },

  _onDown(e) {
    if (!this._isActive() || this._dialogOpen()) return;
    this.fg.setPointerCapture && this.fg.setPointerCapture(e.pointerId);
    if (e.pointerType === 'touch') {
      this.touchPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.touchPointers.size === 2) {
        // Entering pinch — abort any in-progress tool gesture first.
        if (typeof PlanTools !== 'undefined' && PlanTools.cancel) PlanTools.cancel();
        this._pinch = this._pinchFrom();
        return;
      }
    }
    // Pan: space-hold, or middle button
    if (this.spaceDown || e.button === 1) {
      this.startPan(e);
      this.fg.style.cursor = 'grabbing';
      e.preventDefault();
      return;
    }
    if (e.button !== undefined && e.button !== 0) return;
    const pt = this.screenToWorld(e.clientX, e.clientY);
    this.mouseWorld = pt;
    if (typeof PlanTools !== 'undefined' && PlanTools.onDown) PlanTools.onDown(pt, e);
  },

  _onMove(e) {
    if (!this._isActive() || this._dialogOpen()) return;
    if (e.pointerType === 'touch' && this.touchPointers.has(e.pointerId)) {
      this.touchPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.touchPointers.size >= 2) { this._pinchMove(); return; }
    }
    if (this.isPanning && this.panStart) {
      // No button held any more: the release was lost (let go outside the window, or the
      // browser's middle-click autoscroll took it) — end the pan, never pan on a hover.
      if (e.pointerType !== 'touch' && e.buttons === 0) { this.endPan(); return; }
      // Move by the change since the last event, not from where the pan began: a wheel notch
      // rolled while the wheel is held as the middle button zooms mid-pan, and an absolute
      // offset would then throw the plan across the screen.
      const dx = e.clientX - this.panStart.x, dy = e.clientY - this.panStart.y;
      this.panStart = { x: e.clientX, y: e.clientY };
      if (!isFinite(dx) || !isFinite(dy)) return;
      this.viewSet = true;
      this.view.panX += dx;
      this.view.panY += dy;
      this.requestDraw({ all: true });
      return;
    }
    const pt = this.screenToWorld(e.clientX, e.clientY);
    this.mouseWorld = pt;
    this._updateStatusCoords(pt);
    if (typeof PlanTools !== 'undefined' && PlanTools.onMove) PlanTools.onMove(pt, e);
  },

  _onUp(e) {
    if (e.pointerType === 'touch') {
      this.touchPointers.delete(e.pointerId);
      if (this.touchPointers.size < 2) this._pinch = null;
    }
    if (this.isPanning) { this.endPan(); return; }
    if (!this._isActive() || this._dialogOpen()) return;
    const pt = this.screenToWorld(e.clientX, e.clientY);
    if (typeof PlanTools !== 'undefined' && PlanTools.onUp) PlanTools.onUp(pt, e);
    if (typeof PlanAids !== 'undefined' && PlanTools.active && PlanTools.active.aids === 'guides') PlanAids.aid = null;   // a drag ended: its guides go
  },

  _onWheel(e) {
    if (!this._isActive()) return;
    e.preventDefault();
    const rect = this.fg.getBoundingClientRect();
    const factor = e.deltaY < 0 ? 1.1 : 0.9;
    this.zoomAt(factor, e.clientX - rect.left, e.clientY - rect.top);
  },

  _pinchFrom() {
    const [a, b] = [...this.touchPointers.values()];
    return { d: Math.hypot(a.x - b.x, a.y - b.y), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
  },
  _pinchMove() {
    if (this.touchPointers.size < 2 || !this._pinch) return;
    const p = this._pinchFrom();
    const rect = this.fg.getBoundingClientRect();
    if (this._pinch.d > 0 && p.d > 0) this.zoomAt(p.d / this._pinch.d, p.cx - rect.left, p.cy - rect.top);
    this.view.panX += p.cx - this._pinch.cx;
    this.view.panY += p.cy - this._pinch.cy;
    this._pinch = p;
    this.requestDraw({ all: true });
  },

  _updateStatusCoords(pt) {
    const el = document.getElementById('plan-status-coords');
    if (!el) return;
    const f = this.factor();
    el.textContent = f
      ? `X: ${(pt.x * f).toFixed(1)} m  Y: ${(pt.y * f).toFixed(1)} m`
      : `X: ${Math.round(pt.x)} px  Y: ${Math.round(pt.y)} px`;
  },
};
