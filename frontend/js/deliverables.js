/* ProtectionPro — Build deliverables (Output ▸ Build deliverables…).
 *
 * One PDF for the project: design report, drawings, schedules and the bill. Every
 * part comes from the export the app already has (caught before it downloads), so
 * the pack never works anything out in its own way; the server joins the parts
 * and adds the cover, contents, bookmarks and page numbers (deliverables_pack.py).
 * Made here: the basis of design, the open findings and the floor plan sheets
 * (one A3 sheet per floor and discipline layer, at a true scale).
 * The ticks, the bill's prices and the pack's revision list are saved in
 * AppState.deliverables.
 */

const Deliverables = {
  MAX_B64: 56e6,          // characters of base64 the server's 60 MB limit leaves room for
  DPI: 200, DPI_LOW: 120, // floor plan pictures; the lower one when the pack is too big
  SCALES: [20, 25, 50, 100, 200, 250, 500, 1000, 2000, 2500, 5000, 10000],
  LEGEND_MM: 62,
  PARTS: [[0, 'One sheet per floor'], [50, 'In parts at 1:50'], [100, 'In parts at 1:100'], [200, 'In parts at 1:200']], OVERLAP_MM: 10,
  ALSO: ['bd_db'],        // on every sheet: the boards the circuits run to
  PRICES: [['none', 'Quantities only'], ['both', 'Material and labour'], ['supply', 'Material only'], ['install', 'Labour only']],
  CODES: { b_power: 'PWR', b_circuits: 'CCT', b_lighting: 'LTG', b_containment: 'CON', b_elv: 'ELV', b_control: 'CTL', b_earthing: 'EAR',
    mv: 'MV', lv: 'LV', trenching: 'TRN', fibre: 'FIB', sl: 'SL', cctv: 'CCTV', loads: 'LDS' },
  _ov: null, _busy: false,

  cfg() {
    const c = AppState.deliverables && typeof AppState.deliverables === 'object' ? AppState.deliverables : (AppState.deliverables = {});
    if (!c.off || typeof c.off !== 'object') c.off = {};
    if (!this.PRICES.some(p => p[0] === c.price)) c.price = 'none';      // rates never go out unless asked for
    if (!this.PARTS.some(p => p[0] === c.planScale)) c.planScale = 0;
    if (!Array.isArray(c.revisions)) c.revisions = [];
    return c;
  },
  today() { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; },
  _changed() { if (!AppState.readOnly) AppState.dirty = true; },
  // the PDFs' built-in fonts know Latin-1 only
  t(s) {
    return String(s == null ? '' : s).replace(/[–—]/g, '-').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/…/g, '...').replace(/→/g, '->').replace(/←/g, '<-')
      .replace(/≤/g, '<=').replace(/≥/g, '>=').replace(/Ω/g, 'ohm').replace(/Δ/g, 'd').replace(/√/g, 'sqrt').replace(/▸/g, '>').replace(/[^\x09\x0a\x20-\x7e\xa0-\xff]/g, '');
  },

  // ───────── the sections ─────────
  // each: { id, group, title, why() → '' when it can be made, else the reason; note() → small text; make(ctx) → Blob | [{ title, blob }] | null }
  sections() {
    const boards = () => [...AppState.components.values()].filter(c => c.type === 'distribution_board');
    const fresh = k => AppState.freshResult(k), some = keys => keys.filter(k => fresh(k));
    const lib = () => (window.jspdf ? '' : 'The PDF library did not load.');
    return [
      { id: 'basis', group: 'Design report', title: 'Basis of design', why: lib, make: () => this._basis() },
      { id: 'results', group: 'Design report', title: 'Study results', note: () => 'Fault levels, load flow, equipment and settings',
        why: () => (AppState.components.size ? '' : 'Nothing on the single line.'),
        make: () => API.generateReport(['fault', 'fault_branches', 'voltage_depression', 'loadflow_bus', 'loadflow_branch', 'equipment', 'settings_schedule', 'arcflash']) },
      { id: 'calcs', group: 'Design report', title: 'Detailed calculations', note: () => 'Formulas and the values in between',
        why: () => (some(['faultResults', 'loadFlowResults', 'arcFlashResults', 'cableSizingResults', 'motorStartingResults', 'dynamicMotorResults', 'stabilityResults', 'dutyCheckResults', 'loadDiversityResults', 'groundingResults']).length ? '' : 'No study has been run on the single line.'),
        make: () => API.generateCalculationsReport() },
      { id: 'lighting', group: 'Design report', title: 'Lighting report',
        why: () => (typeof LightingWS !== 'undefined' && LightingWS._items().length ? '' : 'No rooms or areas to light.'),
        make: () => {
          const all = LightingWS._items().filter(r => r.res || r.eres); if (!all.length) return null;
          const o = Object.assign({ summary: true, energy: true, detail: true, plot: true, checks: true, lums: true, assump: true, method: true, aimTable: true, aimPlan: true, v3dModel: true, v3dRender: true, cam: 'saved' }, LightReport._last || {}, { ids: all.map(r => r.id) });
          return this.capture(() => LightReport.export(o));
        } },
      { id: 'findings', group: 'Design report', title: 'Open findings', note: () => 'Everything that fails, needs a check or is out of date', why: lib, make: () => this._findingsPdf() },
      { id: 'plans', group: 'Drawings', title: 'Floor plans', note: () => { const n = this.sheets().length; return this.cfg().planScale ? `A3, ${n} floor and layer drawing${n === 1 ? '' : 's'}, in parts when one sheet is too small` : `${n} A3 sheet${n === 1 ? '' : 's'}: one per floor and layer`; }, detail: true,
        why: () => (this.sheets().length ? '' : 'Nothing is drawn on the plan.'), make: ctx => this._plans(ctx) },
      { id: 'civil', group: 'Drawings', title: 'Civil coordination', note: () => 'For the civil engineer: the electrical strip along each road and every crossing with its coordinates',
        why: () => lib() || (typeof CivilSheet !== 'undefined' && CivilSheet.has() ? '' : 'No roads with cables or crossings on the plan.'), make: ctx => CivilSheet.pdf(ctx) },
      { id: 'dbsld', group: 'Drawings', title: 'Board single lines', note: () => `${boards().length} board${boards().length === 1 ? '' : 's'}`,
        why: () => (boards().length ? '' : 'No distribution boards.'), make: () => this.capture(() => DBDrawing.exportSheet(true)) },
      { id: 'ga', group: 'Drawings', title: 'Board general arrangements',
        why: () => (boards().length ? '' : 'No distribution boards.'), make: () => this.capture(() => GA.exportSheet(true)) },
      { id: 'sld', group: 'Drawings', title: 'Single line diagram set',
        note: () => ((AppState.pages || []).length > 1 ? 'Only the diagram tab that is open' : ''),
        why: () => ([...AppState.getActivePageComponents().values()].some(c => c.type === 'bus') ? '' : 'The diagram has no buses.'), make: () => this._sld() },
      { id: 'circuits', group: 'Schedules', title: 'Circuit schedules',
        why: () => (boards().some(b => (b.props.circuits || []).length) ? '' : 'No board has circuits.'), make: () => API.generateReport(['db_schedules']) },
      { id: 'cables', group: 'Schedules', title: 'Cable schedule',
        why: () => (this._cableKinds().length ? '' : 'No cables.'), make: () => this._cables() },
      { id: 'meters', group: 'Schedules', title: 'Meter schedule',
        why: () => (typeof MeterSchedule !== 'undefined' && MeterSchedule.rows().length ? '' : 'No meters.'), make: () => this.capture(() => MeterSchedule.exportPDF()) },
      { id: 'boq', group: 'Bill of quantities', title: 'Bill of quantities', price: true,
        why: () => (this._bill().nItems ? '' : 'Nothing to count.'), make: () => { const p = this.cfg().price, res = this._bill(); return this.capture(() => BOQ.exportPDF({ res, quantitiesOnly: p === 'none' })); } },
    ];
  },
  _bill() {
    const p = this.cfg().price; return BOQ.compute({ ...(BOQ.opts || BOQ._defaultOpts()), price: p === 'none' ? 'both' : p });
  },

  // Runs one of the app's own PDF exports and keeps the file instead of downloading it. The exports make plain PDFs, whose pictures
  // take ten times the room, so meanwhile a new document is a compressed one.
  async capture(fn) {
    const lib = window.jspdf, J = lib.jsPDF, A = J.API, had = Object.prototype.hasOwnProperty.call(A, 'save'), save = A.save, got = [];
    const Packed = function (o) { return new J(Object.assign({}, o, { compress: true })); }; Packed.API = A;
    A.save = function () { got.push(this.output('blob')); return this; };
    window.jspdf = Object.assign({}, lib, { jsPDF: Packed });
    try { await fn(); } finally { if (had) A.save = save; else delete A.save; window.jspdf = lib; }   // left behind as undefined it would hide every document's own save
    return got[0] || null;
  },

  // ───────── parts made here ─────────
  _doc(landscape) { return new window.jspdf.jsPDF({ orientation: landscape ? 'landscape' : 'portrait', unit: 'mm', format: 'a4', compress: true }); },
  _head(doc, title) {
    doc.setFont('helvetica', 'bold'); doc.setFontSize(16); doc.text(this.t(title), 14, 20);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(10); doc.text(this.t(`Project: ${AppState.projectName || 'Untitled Project'}    Date: ${this.today()}`), 14, 27);
  },
  _tbl(doc, startY, head, body, extra) {
    doc.autoTable(Object.assign({ startY, margin: { left: 14, right: 14, bottom: 16 }, head: head ? [head.map(x => this.t(x))] : undefined, body: body.map(r => r.map(x => this.t(x))),
      styles: { fontSize: 8.5, cellPadding: 1.6, overflow: 'linebreak' }, headStyles: { fillColor: [0, 120, 215], textColor: 255, fontStyle: 'bold' } }, extra || {}));
    return doc.lastAutoTable.finalY;
  },
  _basis() {
    const doc = this._doc(), d = AppState.projectDetails || {}, pm = AppState.planMarkup, H = (t, y) => { if (y > 250) { doc.addPage(); y = 20; } doc.setFont('helvetica', 'bold'); doc.setFontSize(11); doc.text(this.t(t), 14, y); return y + 3; };
    const two = { columnStyles: { 0: { cellWidth: 62, fontStyle: 'bold' } }, theme: 'grid' };
    this._head(doc, 'Basis of design');
    const n = t => [...AppState.components.values()].filter(c => c.type === t).length, row = (k, v) => (v || v === 0 ? [[k, String(v)]] : []);
    let y = this._tbl(doc, H('Project', 38), null, [...row('Project number', d.projectNumber), ...row('Client', d.client), ...row('Company', d.company), ...row('Designed by', d.engineerName), ...row('Checked by', d.checkedBy), ...row('Description', d.description),
      ['Extent', `${(pm.floors || []).length} floor(s), ${n('distribution_board')} distribution board(s), ${n('transformer')} transformer(s), ${n('cable')} cable(s) on the single line`]], two);
    y = this._tbl(doc, H('Settings of the calculations', y + 10), null, [['System frequency', `${AppState.frequency} Hz`], ['Base power', `${AppState.baseMVA} MVA`], ['Voltage factor c (IEC 60909)', String(AppState.voltageFactor)]], two);
    // which results the pack rests on, and when each was worked out
    const L = typeof ResultsPanel !== 'undefined' ? ResultsPanel.LABELS : {}, rows = [];
    for (const [k, label] of Object.entries(L)) {
      if (!AppState[k]) continue; const m = (AppState.resultsMeta || {})[k] || {}, at = m.at || m.time || m.computedAt;
      rows.push([label, at ? new Date(at).toLocaleString() : '-', AppState.freshResult(k) && !ResultsPanel.isStale(k) ? 'Current' : 'Out of date']);
    }
    if (rows.length) y = this._tbl(doc, H('Studies in this project', y + 10), ['Study', 'Calculated', 'State'], rows);
    const c = this._counts();
    this._tbl(doc, H('Open findings', y + 10), null, [['Fails', String(c.fail)], ['To check', String(c.warn)], ['Out of date', String(c.stale)]], two);
    return doc.output('blob');
  },
  _findings() { if (typeof Issues === 'undefined') return []; Issues.refresh(); return Issues.list().filter(i => ['fail', 'warn', 'stale'].includes(i.sev)); },
  _counts() { const o = { fail: 0, warn: 0, stale: 0 }; this._findings().forEach(i => { o[i.sev]++; }); return o; },
  _findingsPdf() {
    const doc = this._doc(true), W = { fail: 'Fail', warn: 'Check', stale: 'Out of date' }, order = ['fail', 'stale', 'warn'];
    const list = this._findings().sort((a, b) => order.indexOf(a.sev) - order.indexOf(b.sev));
    this._head(doc, 'Open findings');
    if (!list.length) { doc.text('Nothing fails, needs a check or is out of date.', 14, 38); return doc.output('blob'); }
    this._tbl(doc, 34, ['State', 'Part', 'Where', 'Finding'], list.map(i => [W[i.sev], Issues.label(i.ws), i.where, i.text]), { columnStyles: { 0: { cellWidth: 22 }, 1: { cellWidth: 34 }, 2: { cellWidth: 60 } },
      didParseCell: c => { if (c.section === 'body' && c.column.index === 0) c.cell.styles.textColor = c.cell.raw === 'Fail' ? [179, 38, 30] : [160, 90, 0]; } });
    return doc.output('blob');
  },
  _cableKinds() { return [['building', CableSchedules.buildingRows()], ['retic', CableSchedules.reticRows()]].filter(k => k[1] && k[1].rows.length); },
  async _cables() {
    const S = CableSchedules, tab = S.tab, cur = S._cur, out = [], kinds = this._cableKinds();
    try {
      for (const [k, d] of kinds) { S.tab = k; S._cur = d; const blob = await this.capture(() => S.exportPDF()); if (blob) out.push({ title: kinds.length > 1 ? `Cable schedule: ${k === 'retic' ? 'reticulation' : 'building'}` : 'Cable schedule', blob }); }
    } finally { S.tab = tab; S._cur = cur; }
    return out;
  },
  // The saved drawing sets of the open diagram tab; with none, the proposal the Drawing set screen would start from (not saved).
  async _sld() {
    const D = DrawingSet, keep = { m: D._model, b: D._base, c: D._comps }, out = [];
    try {
      D._model = SheetPrint.buildModel(); D._comps = new Map(D._model.comps.map(c => [c.id, c])); D._base = SheetPrint.prepareBase();
      let sets = D.setsHere(); if (!sets.length) { const s = { id: 'pack', name: 'Single line diagram', pageId: D._pageId(), opts: D.defaultOpts(), sheets: [], revisions: [] }; D.propose(s); sets = [s]; }
      for (const s of sets) { D._sync(s); const blob = await this.capture(() => D.exportPDF(s, D.planFor(s))); if (blob) out.push({ title: s.name, blob }); }
    } finally { D._model = keep.m; D._base = keep.b; D._comps = keep.c; }
    return out;
  },

  // ───────── floor plan sheets ─────────
  // one per floor and layer that has something of its own on that floor; a board or riser that sits on several layers does not make a sheet by itself
  sheets() {
    const pm = AppState.planMarkup; if (!pm || !Array.isArray(pm.floors)) return [];
    AppState._stashActiveFloor(); const layers = PlanLayers.forDomain(pm).filter(L => L.visible !== false), shared = new Map();
    for (const L of layers) for (const k of L.visibleElementTypes || []) shared.set(k, (shared.get(k) || 0) + 1);
    // a route type on several layers belongs to the first; a trench type to the layer that lists the most of them (the trenching layout)
    const routeOf = t => layers.find(L => (L.routeTypes || []).includes(t)), trenchOf = t => layers.filter(L => (L.trenchTypes || []).includes(t)).sort((a, b) => b.trenchTypes.length - a.trenchTypes.length)[0];
    const out = [], n = {};
    for (const fl of [...pm.floors].sort((a, b) => (a.level || 0) - (b.level || 0))) {
      const d = fl.data || {};
      for (const L of layers) {
        const els = (d.elements || []).filter(e => PlanLayers._has(L, 'visibleElementTypes', PlanLayers.elementKeys(e)));
        const own = els.some(e => PlanLayers.elementKeys(e).some(k => (L.visibleElementTypes || []).includes(k) && shared.get(k) === 1));
        const routes = (d.routes || []).filter(r => (L.routeTypes || []).includes(r.type)), tr = (d.trenches || []).filter(t => (L.trenchTypes || []).includes(t.excType));
        if (!own && !routes.some(r => routeOf(r.type) === L) && !tr.some(t => trenchOf(t.excType) === L)) continue;
        n[L.id] = (n[L.id] || 0) + 1; const also = (d.elements || []).filter(e => this.ALSO.includes(e.type) && !els.includes(e));
        out.push({ floor: fl, layer: L, els: also.concat(els), routes, no: n[L.id] });
      }
    }
    return out;
  },
  // The smallest standard scale that puts `w` x `h` metres inside `W` x `H` mm.
  scaleFor(w, h, W, H) { return this.SCALES.find(N => w * 1000 / N <= W && h * 1000 / N <= H) || Math.ceil(Math.max(w * 1000 / W, h * 1000 / H) / 1000) * 1000; },
  // The parts of a drawing of `ww` x `wh` metres at 1:`N`: [{ col, row, cols, rows, x, y }], x and y the centre of each part in mm from the
  // centre of the drawing. Neighbours overlap by OVERLAP_MM. One part when it fits.
  partsOf(ww, wh, N, W, H) {
    const n = (len, S) => (len <= S ? 1 : Math.ceil((len - this.OVERLAP_MM) / (S - this.OVERLAP_MM))), w = ww * 1000 / N, h = wh * 1000 / N, cols = n(w, W), rows = n(h, H), out = [];
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) out.push({ col: c, row: r, cols, rows, x: (c - (cols - 1) / 2) * (W - this.OVERLAP_MM), y: (r - (rows - 1) / 2) * (H - this.OVERLAP_MM) });
    return out;
  },
  // Every floor's background pictures and DXF drawings, fetched before anything is drawn. Resolves false when some did not come.
  async _backgrounds() {
    const start = AppState.planMarkup.activeFloorId, X = typeof PlanDxfImport !== 'undefined' ? PlanDxfImport : null, want = new Set();
    PlanImages.syncCache();
    try { for (const fl of AppState.planMarkup.floors) { AppState.switchFloor(fl.id); if (X) for (const q of X.list()) if (!q.hidden && q.imageId != null && !X.dataOf(q)) { X._fetch(q); want.add(q); } } }
    finally { AppState.switchFloor(start); }
    const pics = AppState.planAllPlans().filter(p => p.visible !== false && p.imageId != null);
    const ok = () => pics.every(p => PlanImages._cache.has(p.imageId)) && [...want].every(q => X.dataOf(q));
    for (let i = 0; i < 150 && !ok(); i++) await new Promise(r => setTimeout(r, 200));
    return ok();
  },
  _legendRows(sh) {
    const rows = [], seen = new Map();
    for (const e of sh.els) { const k = PlanLayers.elementKeys(e)[0]; if (seen.has(k)) seen.get(k).n++; else seen.set(k, { n: 1, el: e }); }
    for (const q of seen.values()) rows.push({ el: q.el, text: (PLAN_DEFS.element(q.el.type) || {}).name || q.el.type, n: q.n });
    for (const k of new Set(sh.routes.map(r => r.type))) { const R = PLAN_DEFS.routes[k] || {}; rows.push({ line: R.color || '#475569', text: R.name || k }); }
    return rows;
  },
  // one symbol as a small picture, drawn by the plan itself
  _symbol(el) {
    const S = 96, c = document.createElement('canvas'); c.width = c.height = S; const x = c.getContext('2d'), E = PlanEngine, view = E.view;
    x.fillStyle = '#fff'; x.fillRect(0, 0, S, S); const half = E.glyphHalf(el.type, el.props, el) || 10, k = S * 0.42 / half;
    try { E.view = { zoom: k, panX: 0, panY: 0 }; E._clean = true; x.setTransform(k, 0, 0, k, S / 2, S / 2); E._drawElementEntity(x, Object.assign({}, el, { x: 0, y: 0, rotation: 0, name: '' }), false); } catch (e) { /* the row keeps its text */ } finally { E.view = view; E._clean = false; }
    return c.toDataURL('image/png');
  },
  async _plans(ctx) {
    const L = SheetPrint.layout({ paper: 'a3', landscape: true, titleBlock: 'formal' }), D = { x: L.draw.x, y: L.draw.y, w: L.draw.w - this.LEGEND_MM - 3, h: L.draw.h }, dpmm = ctx.dpi / 25.4;
    if (!(await this._backgrounds())) ctx.warn('A background drawing of a floor plan did not load, so its sheets show the design without it.');
    await VectorPDF.ensure();
    const pm = AppState.planMarkup, start = pm.activeFloorId, others = pm.settings.layerOthers, shots = [];
    // no await in here: nothing else may see the plan on another floor
    try {
      pm.settings.layerOthers = 'hide';
      for (const sh of this.sheets()) {
        AppState.switchFloor(sh.floor.id); if (typeof PlanDxfImport !== 'undefined') PlanDxfImport.syncFloor();
        let wr = PlanEngine.exportWorldRect(0.02); const f = PlanEngine.factor(); if (!wr) continue; const crop = pm.cropBox && pm.cropBox.w > 1 && pm.cropBox.h > 1;
        const ww = wr.maxX - wr.minX, wh = wr.maxY - wr.minY, ask = this.cfg().planScale, fit = f ? this.scaleFor(ww * f, wh * f, D.w, D.h) : null, cut = f && ask && fit > ask && !crop, N = cut ? ask : fit;
        const mm = N ? f * 1000 / N : Math.min(D.w / ww, D.h / wh), w = crop ? ww * mm : D.w, h = crop ? wh * mm : D.h;   // mm on paper per plan px
        const legend = this._legendRows(sh).map(r => Object.assign(r, r.el ? { pic: this._symbol(r.el) } : {})), cx = (wr.minX + wr.maxX) / 2, cy = (wr.minY + wr.maxY) / 2;
        for (const part of cut ? this.partsOf(ww * f, wh * f, N, D.w, D.h) : [{ cols: 1, rows: 1, x: 0, y: 0 }]) {
          // the whole drawing area, so a name at the edge of the plan is not cut off (a plan with a crop box shows the crop only)
          const px = cx + part.x / mm, py = cy + part.y / mm, r = crop ? wr : { minX: px - w / mm / 2, maxX: px + w / mm / 2, minY: py - h / mm / 2, maxY: py + h / mm / 2 }, cv = document.createElement('canvas');
          cv.width = Math.round(w * dpmm); cv.height = Math.round(h * dpmm); const x = cv.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, cv.width, cv.height);
          const left = PlanEngine.renderExport(x, r, mm * dpmm, { layerId: sh.layer.id, px: ctx.dpi / 127, also: this.ALSO, clean: true });
          shots.push({ sh, N, w, h, part, left, img: cv.toDataURL('image/jpeg', 0.88), legend });
        }
      }
    } finally {
      if (others === undefined) delete pm.settings.layerOthers; else pm.settings.layerOthers = others;
      AppState.switchFloor(start); if (typeof PlanDxfImport !== 'undefined') PlanDxfImport.syncFloor(); PlanEngine.requestDraw({ bg: true, fg: true });
    }
    const d = AppState.projectDetails || {}, revs = this.cfg().revisions, last = revs[revs.length - 1];
    const info = { project: AppState.projectName || 'Untitled Project', details: d, total: shots.length, rev: (last && last.rev) || d.revisionNumber || '', revisions: revs, date: d.date || this.today() };
    const out = [];
    for (let i = 0; i < shots.length; i++) {
      const s = shots[i], y = s.sh.layer, doc = new window.jspdf.jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a3', compress: true }); VectorPDF.registerFonts(doc);
      const P = s.part, many = P.cols * P.rows > 1, at = many ? P.row * P.cols + P.col : 0, nn = String(s.sh.no).padStart(2, '0'), no0 = y.drawingNo ? `${y.drawingNo}${pm.floors.length > 1 ? '-' + nn : ''}` : `${d.projectNumber || 'DWG'}-E-${this.CODES[y.id] || 'GEN'}-${nn}`, no = many ? `${no0}-${at + 1}` : no0;
      const svg = SheetPrint._svgRoot(L), title = `${s.sh.floor.name}: ${y.name}${many ? `, part ${at + 1} of ${P.cols * P.rows}` : ''}`;
      svg.innerHTML = SheetPrint._frameSVG(L) + SheetPrint._titleBlockSVG(L, { titleBlock: 'formal', paper: 'a3', landscape: true }, { title, sub: s.N ? `Scale 1:${s.N} on A3` : 'Not to scale: the plan has no scale set', no: i + 1, dwgNo: no, scale: s.N ? `1:${s.N}` : 'NTS' }, info);
      await VectorPDF.draw(doc, svg, L.pw, L.ph);
      doc.addImage(s.img, 'JPEG', D.x + (D.w - s.w) / 2, D.y + (D.h - s.h) / 2, s.w, s.h);
      this._legendOn(doc, D.x + D.w + 3, D.y, s); out.push({ title: `${title} (${no})`, blob: doc.output('blob') });
    }
    return out;
  },
  _legendOn(doc, x, y, s) {
    doc.setDrawColor(27, 31, 36); doc.setLineWidth(0.25); doc.line(x, y - 3, x, y + SheetPrint.layout({ paper: 'a3', landscape: true, titleBlock: 'formal' }).draw.h + 3);
    doc.setTextColor(27, 31, 36); doc.setFont('helvetica', 'bold'); doc.setFontSize(10); doc.text('Legend', x + 4, y + 5); doc.setFont('helvetica', 'normal'); doc.setFontSize(8);
    let q = y + 9;
    for (const r of s.legend.slice(0, 22)) {
      if (r.pic) doc.addImage(r.pic, 'PNG', x + 4, q, 7, 7); else { const c = typeof DxfExport !== 'undefined' && DxfExport.parseColor(r.line) || [71, 85, 105]; doc.setDrawColor(c[0], c[1], c[2]); doc.setLineWidth(0.6); doc.line(x + 3, q + 3.5, x + 12, q + 3.5); }
      doc.text(doc.splitTextToSize(this.t(r.text), 36).slice(0, 2), x + 14, q + 4.2); if (r.n) doc.text(String(r.n), x + this.LEGEND_MM - 2, q + 4.2, { align: 'right' });
      q += 9;
    }
    const P = s.part || { cols: 1, rows: 1 }, note = [], many = P.cols * P.rows > 1;
    if (many) note.push('Counts are for the whole floor.');
    if (s.left) note.push(`${s.left} name${s.left === 1 ? ' is' : 's are'} left out where there is no room.`);
    if (many) {                                                    // which part of the floor this is
      const bw = Math.min(12, 48 / P.cols), bh = bw * 0.66; q += 3;
      for (let r = 0; r < P.rows; r++) for (let c = 0; c < P.cols; c++) { const on = r === P.row && c === P.col, n = String(r * P.cols + c + 1); doc.setDrawColor(27, 31, 36); doc.setLineWidth(0.25); doc.setFillColor(on ? 27 : 255, on ? 31 : 255, on ? 36 : 255); doc.rect(x + 4 + c * bw, q + r * bh, bw, bh, 'FD'); doc.setTextColor(on ? 255 : 27, on ? 255 : 31, on ? 255 : 36); doc.text(n, x + 4 + (c + 0.5) * bw, q + (r + 0.5) * bh + 1, { align: 'center' }); }
      doc.setTextColor(27, 31, 36); q += P.rows * bh + 2;
    }
    if (note.length) { const T = doc.splitTextToSize(note.join(' '), this.LEGEND_MM - 8); doc.text(T, x + 4, q + 4); q += T.length * 3.6 + 2; }
    if (s.N) {                                                     // a bar to measure against, right at any print size
      const m = [1, 2, 5, 10, 20, 50, 100, 200, 500].filter(v => v * 1000 / s.N <= 50).pop() || 1, w = m * 1000 / s.N; q += 5;
      doc.setDrawColor(27, 31, 36); doc.setFillColor(27, 31, 36); doc.setLineWidth(0.25); doc.rect(x + 4, q, w / 2, 1.6, 'F'); doc.rect(x + 4, q, w, 1.6);
      doc.text(`${m} m`, x + 4 + w, q + 5, { align: 'right' }); doc.text('0', x + 4, q + 5);
    }
  },

  // ───────── build ─────────
  _b64(blob) { return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',', 2)[1] || ''); r.onerror = () => rej(r.error); r.readAsDataURL(blob); }); },
  async _parts(list, ctx, say) {
    const out = [];
    for (let i = 0; i < list.length; i++) {
      const s = list[i]; say(`${s.title} (${i + 1} of ${list.length})…`); await new Promise(r => setTimeout(r, 20));
      let got; try { got = await s.make(ctx); } catch (e) { console.error('Deliverables:', s.id, e); ctx.warn(`${s.title} could not be made and is not in the PDF: ${e.message || e}`); continue; }
      const files = Array.isArray(got) ? got : got ? [{ title: s.title, blob: got }] : [];
      if (!files.length) { ctx.warn(`${s.title} had nothing to print and is not in the PDF.`); continue; }
      for (const f of files) out.push({ id: s.id, group: s.group, title: f.title, pdf_b64: await this._b64(f.blob) });
    }
    return out;
  },
  _size(parts) { return parts.reduce((t, p) => t + p.pdf_b64.length, 0); },
  async build() {
    if (this._busy) return null; const c = this.cfg(), pick = () => this.sections().filter(s => !c.off[s.id] && !s.why()); if (!pick().length) return null;
    this._busy = true; const warns = []; this._show('Calculating…');
    try {
      if (c.calc !== false) await Overview.calcAll();
      const n = this._counts();
      if (n.fail || n.stale) {
        const bits = [n.fail ? `${n.fail} item${n.fail === 1 ? ' fails' : 's fail'}` : '', n.stale ? `${n.stale} ${n.stale === 1 ? 'is' : 'are'} out of date` : ''].filter(Boolean).join(' and ');
        if (!(await UI.confirm(`${bits}.\n\n${c.off.findings ? 'Open findings is not ticked, so the PDF will not say so.' : 'The PDF lists them under Open findings.'}\n\nBuild the PDF anyway?`))) { this._show(''); return null; }
      }
      this._refresh(); const list = pick();                                     // after the calculation: a section can have become possible
      const ctx = { dpi: this.DPI, warn: t => warns.push(t) }, say = t => this._show(t);
      let parts = await this._parts(list, ctx, say);
      if (this._size(parts) > this.MAX_B64 && parts.some(p => p.id === 'plans')) {
        const at = parts.findIndex(p => p.id === 'plans'), low = await this._parts(list.filter(s => s.id === 'plans'), Object.assign({}, ctx, { dpi: this.DPI_LOW }), say);
        parts = parts.filter(p => p.id !== 'plans'); parts.splice(at, 0, ...low); warns.push('The floor plans were made at a lower picture quality to keep the PDF within the size limit.');
      }
      if (this._size(parts) > this.MAX_B64) throw new Error(`The parts come to ${Math.round(this._size(parts) * 0.75 / 1e6)} MB and the limit is ${Math.round(this.MAX_B64 * 0.75 / 1e6)} MB. Untick a section and build it as a second PDF.`);
      if (!parts.length) throw new Error('None of the sections could be made.');
      say('Joining the PDF…');
      const d = AppState.projectDetails || {}, last = c.revisions[c.revisions.length - 1];
      const blob = await API.requestBlob('/reports/deliverables', { method: 'POST', errorLabel: 'The PDF could not be joined', body: {
        projectName: AppState.projectName || 'Untitled Project', parts: parts.map(({ group, title, pdf_b64 }) => ({ group, title: this.t(title), pdf_b64 })),
        projectDetails: { client: this.t(d.client), number: this.t(d.projectNumber), designer: this.t(d.engineerName), checker: this.t(d.checkedBy), revision: this.t((last && last.rev) || d.revisionNumber), date: this.t(d.date || this.today()) },
        revisions: c.revisions.map(r => ({ rev: this.t(r.rev), date: this.t(r.date), description: this.t(r.desc), by: this.t(r.by) })) } });
      const a = document.createElement('a'), url = URL.createObjectURL(blob); a.href = url; a.download = `${(AppState.projectName || 'project').replace(/[^\w-]+/g, '_')}_deliverables${last && last.rev ? '_rev' + String(last.rev).replace(/[^\w-]+/g, '') : ''}.pdf`;
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 5000);
      this._show(`Done: ${a.download} (${(blob.size / 1e6).toFixed(1)} MB).`, warns); return { size: blob.size, parts: parts.map(p => p.title), warns };
    } catch (e) { console.error('Deliverables:', e); this._show(`Not built. ${e.message || e}`, warns, true); return null; } finally { this._busy = false; this._buttons(); }
  },

  // ───────── the screen ─────────
  open() {
    this.close(); const ov = document.createElement('div'); this._ov = ov; ov.className = 'modal dlv-modal'; ov.style.display = 'flex';
    ov.setAttribute('role', 'dialog'); ov.setAttribute('aria-modal', 'true'); ov.setAttribute('aria-labelledby', 'dlv-title');
    document.body.appendChild(ov); this._from = document.activeElement; this.render();
    ov.addEventListener('click', e => this._click(e)); ov.addEventListener('change', e => this._change(e));
    ov.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); this.close(); } });
    const f = ov.querySelector('[data-dlv="build"]'); if (f) f.focus();
  },
  close() { if (!this._ov || this._busy) return; this._ov.remove(); this._ov = null; if (this._from && this._from.isConnected) this._from.focus(); },
  render() {
    if (!this._ov) return; const e = escHtml, c = this.cfg(), S = this.sections(), ro = AppState.readOnly;
    const row = s => { let why; try { why = s.why(); } catch (x) { console.error('Deliverables:', s.id, x); why = 'This section could not be read.'; } const sub = why || (s.note && s.note()) || '';
      return `<label class="lrp-zone${why ? ' off' : ''}"><input type="checkbox" data-dlv-sec="${e(s.id)}"${e(why ? ' disabled' : c.off[s.id] ? '' : ' checked')}><span><b>${e(s.title)}</b>${sub ? `<small>${e(sub)}</small>` : ''}</span></label>${s.price && !why
        ? `<label class="dlv-price">Prices in the bill <select data-dlv-price>${this.PRICES.map(([v, t]) => `<option value="${e(v)}"${c.price === v ? ' selected' : ''}>${e(t)}</option>`).join('')}</select></label>` : ''}${s.detail && !why
        ? `<label class="dlv-price">Detail <select data-dlv-scale>${this.PARTS.map(([v, t]) => `<option value="${e(v)}"${c.planScale === v ? ' selected' : ''}>${e(t)}</option>`).join('')}</select></label>` : ''}`; };
    const rev = (r, i) => `<tr>${[['rev', 'Rev', 5], ['date', 'Date', 11], ['desc', 'Description', 26], ['by', 'By', 6]].map(([k, t, w]) => `<td><input type="text" size="${e(w)}" data-dlv-rev="${e(i)}" data-k="${e(k)}" value="${e(r[k] || '')}" aria-label="${e(t)} ${e(i + 1)}"></td>`).join('')}<td><button type="button" class="btn-small" data-dlv="revdel" data-i="${e(i)}" aria-label="Remove revision ${e(i + 1)}">&times;</button></td></tr>`;
    this._ov.innerHTML = `<div class="modal-content lrp-content"><div class="modal-header"><h3 id="dlv-title">Build deliverables</h3><button type="button" class="modal-close" data-dlv="close" aria-label="Close">&times;</button></div>
      <div class="lrp-body"><div class="lrp-col"><div class="lrp-head"><b>Sections</b><span><button type="button" class="lw-link" data-dlv="all">All</button> · <button type="button" class="lw-link" data-dlv="none">None</button></span></div>
        <div class="lrp-zones">${[...new Set(S.map(s => s.group))].map(g => `<div class="lrp-floor">${e(g)}</div>${S.filter(s => s.group === g).map(row).join('')}`).join('')}</div></div>
      <div class="lrp-col"><div class="lrp-head"><b>Revisions</b><button type="button" class="lw-link" data-dlv="revadd">Add</button></div>
        ${c.revisions.length ? `<table class="dlv-revs"><thead><tr><th>Rev</th><th>Date</th><th>Description</th><th>By</th><th></th></tr></thead><tbody>${c.revisions.map(rev).join('')}</tbody></table>` : '<small class="lrp-note">No revisions. The cover and title blocks then use the revision in Project details.</small>'}
        <div class="lrp-head" style="margin-top:12px"><b>Before building</b></div>
        <label class="lrp-check"><input type="checkbox" data-dlv-calc${c.calc === false ? '' : ' checked'}><span>Calculate all first<small>Brings the results up to date. You are asked before building if something fails.</small></span></label>
        ${ro ? '<small class="lrp-note">This project is shared with you view-only: you can build the PDF, but your choices are not saved.</small>' : ''}</div></div>
      <div class="lrp-foot"><div class="lrp-count" data-dlv-msg role="status" aria-live="polite"></div><button type="button" class="btn-small" data-dlv="close">Close</button><button type="button" class="btn-primary" data-dlv="build">Build PDF</button></div></div>`;
    this._buttons();
  },
  _refresh() { if (!this._ov) return; this._busy = false; this.render(); this._busy = true; this._buttons(); },
  _buttons() {
    if (!this._ov) return; const b = this._ov.querySelector('[data-dlv="build"]'); b.disabled = this._busy || !this._ov.querySelector('[data-dlv-sec]:checked');
    this._ov.querySelectorAll('input, select, [data-dlv="close"], [data-dlv="revadd"], [data-dlv="revdel"], [data-dlv="all"], [data-dlv="none"]').forEach(x => { if (this._busy) { if (!x.disabled) { x.disabled = true; x.dataset.held = '1'; } } else if (x.dataset.held) { x.disabled = false; delete x.dataset.held; } });
  },
  _show(text, warns, bad) {
    const m = this._ov && this._ov.querySelector('[data-dlv-msg]'); if (!m) return; this._buttons();
    m.innerHTML = `<span${bad ? ' class="dlv-bad"' : ''}>${escHtml(text)}</span>${(warns || []).map(w => `<span class="dlv-warn">${escHtml(w)}</span>`).join('')}`;
  },
  _click(ev) {
    if (ev.target === this._ov) { this.close(); return; } const b = ev.target.closest('[data-dlv]'); if (!b) return; const a = b.dataset.dlv, c = this.cfg();
    if (a === 'close') this.close();
    else if (a === 'build') this.build();
    else if (a === 'all' || a === 'none') { this.sections().forEach(s => { if (a === 'all') delete c.off[s.id]; else c.off[s.id] = true; }); this._changed(); this.render(); }
    else if (a === 'revadd') {
      const l = c.revisions[c.revisions.length - 1], p = l ? String(l.rev) : '', rev = !l ? 'A' : /^\d+$/.test(p) ? String(+p + 1) : /^[A-Ya-y]$/.test(p) ? String.fromCharCode(p.charCodeAt(0) + 1) : '';
      c.revisions.push({ rev, date: this.today(), desc: '', by: '' }); this._changed(); this.render();
      const i = this._ov.querySelector(`[data-dlv-rev="${c.revisions.length - 1}"][data-k="desc"]`); if (i) i.focus();
    } else if (a === 'revdel') { c.revisions.splice(+b.dataset.i, 1); this._changed(); this.render(); }
  },
  _change(ev) {
    const t = ev.target, c = this.cfg();
    if (t.dataset.dlvSec) { if (t.checked) delete c.off[t.dataset.dlvSec]; else c.off[t.dataset.dlvSec] = true; this._buttons(); }
    else if (t.hasAttribute('data-dlv-price')) c.price = t.value;
    else if (t.hasAttribute('data-dlv-scale')) { c.planScale = Number(t.value) || 0; }
    else if (t.hasAttribute('data-dlv-calc')) c.calc = t.checked;
    else if (t.dataset.dlvRev) { const r = c.revisions[+t.dataset.dlvRev]; if (r) r[t.dataset.k] = t.value.trim(); }
    else return;
    this._changed();
  },
};
