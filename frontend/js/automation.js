// automation.js — Automation: the app's own functions, callable headless.
//
// The MCP tools app_run / app_eval / app_export (backend/mcp_server.py) open a saved
// project in this app inside headless Chromium (backend/automation.py) and call
// Automation.open → Automation.run(action, args) or the agent's own script → optionally
// Automation.save. Each action calls exactly what the app's buttons call, so results
// match the app. Only does anything when window.__PP_AUTOMATION is set (the runner's
// init script); in a normal session it's an inert global.
//
// In a run: dialogs answer themselves (UI._dialog: alert → OK, confirm → args.confirm,
// default Cancel; prompt → null) and are listed with every toast in `messages`;
// live collaboration is off (an agent run is not a peer); downloads are captured as
// files (capture()) instead of saved.

const Automation = {
  _messages: [],
  _confirm: false,
  _files: null,

  isReady() {
    return typeof StartScreen !== 'undefined' && StartScreen.settled === true;
  },

  _install() {
    if (this._installed || !window.__PP_AUTOMATION) return;
    this._installed = true;
    // No live session for an agent run: it would join as a peer and stream diffs.
    if (typeof Collab !== 'undefined') {
      Collab._follow = () => {};
      try { Collab._close(); } catch (_) {}
    }
    if (typeof UI !== 'undefined') {
      UI._dialog = async ({ kind, message, title }) => {
        const answer = kind === 'alert' ? true : kind === 'confirm' ? !!this._confirm : null;
        this._messages.push({ dialog: kind, title, text: String(message || ''), answered: answer });
        return answer;
      };
      const toast = UI.toast.bind(UI);
      UI.toast = (message, type = 'info', ...rest) => {
        this._messages.push({ toast: type, text: String(message || '') });
        return toast(message, type, ...rest);
      };
      UI.setBusy = () => {};
    }
    // Downloads: jsPDF save, <a download> clicks and XLSX.writeFile become captured files.
    const self = this;
    // Remember each Blob behind an object URL: the app revokes the URL right after the click.
    this._blobs = new Map();
    const createURL = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (obj) => {
      const u = createURL(obj);
      if (self._files && obj instanceof Blob) self._blobs.set(u, obj);
      return u;
    };
    const origClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (self._files && this.download) {
        self._files.push({ name: this.download, url: this.href, blob: self._blobs.get(this.href) });
        return;
      }
      return origClick.call(this);
    };
    const patchPdf = () => {
      const J = window.jspdf && window.jspdf.jsPDF;
      if (!J || J.API.__ppPatched) return;
      const save = J.API.save;
      J.API.save = function (name, opts) {
        if (self._files) { self._files.push({ name: name || 'document.pdf', blob: this.output('blob') }); return this; }
        return save.call(this, name, opts);
      };
      J.API.__ppPatched = true;
    };
    patchPdf();
    this._patchPdf = patchPdf;
    if (window.XLSX && XLSX.writeFile) {
      const wf = XLSX.writeFile;
      XLSX.writeFile = function (wb, name, opts) {
        if (self._files) {
          const out = XLSX.write(wb, { ...(opts || {}), bookType: (name.split('.').pop() || 'xlsx'), type: 'array' });
          self._files.push({ name, blob: new Blob([out]) });
          return;
        }
        return wf.call(this, wb, name, opts);
      };
    }
  },

  async open(id) {
    this._install();
    if (typeof StartScreen !== 'undefined' && StartScreen.isOpen && StartScreen.isOpen()) StartScreen.close();
    AppState.dirty = false;
    const ok = await Project.openById(id);
    if (!ok) throw new Error(`Could not open project ${id}: ${this._lastText()}`);
    await this._idle();
    return this._brief();
  },

  _lastText() {
    const m = this._messages[this._messages.length - 1];
    return m ? m.text : 'unknown error';
  },

  // Let the app finish what opening a project kicks off (library compare, sync,
  // derived state) before acting.
  async _idle(ms = 400) {
    await new Promise(r => setTimeout(r, ms));
  },

  _brief() {
    return {
      id: AppState.projectId, name: AppState.projectName,
      type: typeof Workspaces !== 'undefined' && Workspaces.type ? Workspaces.type() : AppState.projectType,
      workspaces: typeof Workspaces !== 'undefined' && Workspaces.visible ? Workspaces.visible() : undefined,
      readOnly: !!AppState.readOnly,
    };
  },

  // Saved revision of the server copy first (the "before"), then a normal save.
  async save(label) {
    if (AppState.readOnly) return { __automationError: 'This project is shared with you view-only' };
    const id = AppState.projectId;
    try {
      await API.request(`/projects/${id}/revisions`, 'POST', { label: label || 'Before AI app save' });
      const r = await API.saveProject();
      AppState.dirty = false;
      return { id: r.id, version: r.version };
    } catch (e) {
      if (e.status === 409) {
        return { __automationError: 'Someone saved this project while the action ran — nothing was saved. Run it again.' };
      }
      return { __automationError: 'Save failed: ' + (e.message || e) };
    }
  },

  // Run fn (the agent's app_eval script) with dialogs/toasts recorded.
  async wrap(fn, args, isAction = false) {
    this._install();
    this._confirm = !!(args && args.confirm);
    this._messages = [];
    try {
      const value = await fn(args || {});
      return { value: this._plain(value), messages: this._messages };
    } catch (e) {
      // An action's error is a message for the agent; a script's keeps its first frames.
      const msg = isAction || !(e && e.stack) ? String((e && e.message) || e)
        : String(e.stack).split('\n').slice(0, 4).join('\n');
      const said = this._messages.filter(m => m.toast === 'error' || m.dialog).map(m => m.text);
      return { __automationError: msg + (said.length ? ` (app said: ${said.join(' | ')})` : '') };
    }
  },

  async run(name, args) {
    this._install();
    const a = this.ACTIONS[name];
    if (!a) return { __automationError: `No action '${name}'. Actions: ${Object.keys(this.ACTIONS).join(', ')}` };
    return this.wrap(() => a.run.call(this, args || {}), args, true);
  },

  // Anything JSON can't carry (Maps, Sets, functions, cycles) made plain.
  _plain(v) {
    const seen = new WeakSet();
    return JSON.parse(JSON.stringify(v === undefined ? null : v, (k, x) => {
      if (x instanceof Map) return Object.fromEntries(x);
      if (x instanceof Set) return [...x];
      if (typeof x === 'function') return undefined;
      if (x && typeof x === 'object') {
        if (x instanceof Element) return `<${x.tagName.toLowerCase()}>`;
        if (seen.has(x)) return '[cycle]';
        seen.add(x);
      }
      return x;
    }));
  },

  // Run fn and return the files it would have downloaded, as base64.
  async capture(fn) {
    this._install();
    if (this._patchPdf) this._patchPdf();
    this._files = [];
    try {
      await fn();
      await new Promise(r => setTimeout(r, 300));
      const out = [];
      for (const f of this._files) {
        const blob = f.blob || (f.url.startsWith('data:') || f.url.startsWith('blob:') ? await (await fetch(f.url)).blob() : null);
        if (!blob) continue;
        const buf = new Uint8Array(await blob.arrayBuffer());
        let bin = '';
        for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
        out.push({ name: f.name, mime: blob.type || this._mime(f.name), size: buf.length, base64: btoa(bin) });
      }
      return out;
    } finally {
      this._files = null;
      this._blobs.clear();
    }
  },

  _mime(name) {
    const ext = String(name).split('.').pop().toLowerCase();
    return { pdf: 'application/pdf', csv: 'text/csv', dxf: 'image/vnd.dxf', svg: 'image/svg+xml', png: 'image/png',
      json: 'application/json', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }[ext] || 'application/octet-stream';
  },

  // Every global module (classic-script const/class/function) and its functions.
  async _modules(filter, name) {
    if (name) {
      let obj;
      try { obj = (0, eval)(name); } catch (_) { return { __automationError: `No global '${name}'` }; }
      const out = {};
      const keys = new Set([...Object.keys(obj || {}),
        ...(obj && Object.getPrototypeOf(obj) && Object.getPrototypeOf(obj) !== Object.prototype
          ? Object.getOwnPropertyNames(Object.getPrototypeOf(obj)) : [])]);
      for (const k of keys) {
        if (k === 'constructor') continue;
        const v = obj[k];
        out[k] = typeof v === 'function'
          ? String(v).split('\n')[0].replace(/\s*\{\s*$/, '').slice(0, 160)
          : (v && typeof v === 'object') ? (Array.isArray(v) ? `array(${v.length})` : 'object') : typeof v;
      }
      return out;
    }
    if (!this._globals) {
      const names = new Set();
      const srcs = [...document.querySelectorAll('script[src]')].map(s => s.src).filter(s => s.startsWith(location.origin) && !s.includes('/lib/') && !s.includes('vendor-'));
      await Promise.all(srcs.map(async (src) => {
        try {
          const t = await (await fetch(src)).text();
          for (const m of t.matchAll(/^(?:const|let|var|class|function|async function)\s+([A-Z][A-Za-z0-9_]*)/gm)) names.add(m[1]);
          for (const m of t.matchAll(/^window\.([A-Z][A-Za-z0-9_]*)\s*=/gm)) names.add(m[1]);
        } catch (_) {}
      }));
      this._globals = [...names].sort();
    }
    const f = (filter || '').toLowerCase();
    const out = {};
    for (const n of this._globals) {
      if (f && !n.toLowerCase().includes(f)) continue;
      let obj;
      try { obj = (0, eval)(n); } catch (_) { continue; }
      if (obj && typeof obj === 'object') {
        out[n] = Object.keys(obj).filter(k => typeof obj[k] === 'function' && !k.startsWith('_')).slice(0, 60);
      } else if (typeof obj === 'function') {
        out[n] = 'function';
      }
    }
    return out;
  },

  _has(name) { try { return typeof (0, eval)(name) !== 'undefined'; } catch (_) { return false; } },

  _rows(fn) { try { return fn(); } catch (e) { return { error: String(e.message || e) }; } },

  _overview() {
    const O = typeof Overview !== 'undefined' ? Overview : null;
    const vis = (ws) => typeof Workspaces === 'undefined' || !Workspaces.isVisible || Workspaces.isVisible(ws);
    if (typeof Issues !== 'undefined') Issues.refresh();
    return {
      ...this._brief(),
      issues: typeof Issues !== 'undefined' ? Issues.counts() : undefined,
      minisubs: O && vis('retic') ? this._rows(() => O.minisubRows()) : undefined,
      streetCircuits: O && vis('streetlight') ? this._rows(() => O.circuitRows()) : undefined,
      boards: O ? this._rows(() => O.boardRows()) : undefined,
      rooms: O && vis('lighting') ? this._rows(() => O.roomRows()) : undefined,
      studies: O ? this._rows(() => O.studyRows()) : undefined,
    };
  },

  _study(s) {
    const map = {
      fault: 'faultResults', loadflow: 'loadFlowResults', 'unbalanced-loadflow': 'unbalancedLoadFlowResults',
      'dc-loadflow': 'dcLoadFlowResults', 'dc-shortcircuit': 'dcShortCircuitResults', arcflash: 'arcFlashResults',
      'dc-arcflash': 'dcArcFlashResults', 'cable-sizing': 'cableSizingResults', 'motor-starting': 'motorStartingResults',
      'duty-check': 'dutyCheckResults', 'fault-ansi': 'ansiFaultResults', 'load-diversity': 'loadDiversityResults',
      grounding: 'groundingResults',
    };
    return map[s] || s;
  },

  EXPORTS: {
    'boq.xlsx': { ws: 'quantities', run: () => BOQ.exportFile('xlsx') },
    'boq.csv': { ws: 'quantities', run: () => BOQ.exportFile('csv') },
    'boq.pdf': { ws: 'quantities', run: () => BOQ.exportPDF() },
    'results.csv': { ws: 'sld', run: () => Project.exportResultsCSV() },
    'sld.svg': { ws: 'sld', run: () => Project.exportSVG() },
    'sld.png': { ws: 'sld', run: () => Project.exportPNG() },
    'sld.pdf': { ws: 'sld', run: () => Project.exportDiagramPDF() },
    'sld.dxf': { ws: 'sld', run: () => Project.exportDXF() },
    'project.json': { run: () => Project.exportJSON() },
    'demand-report.pdf': { ws: 'retic', run: () => ReticReport.export() },
    'plan.pdf': { ws: 'plan', run: () => PlanExport.exportPDF() },
    'plan.png': { ws: 'plan', run: () => PlanExport.exportPNG() },
  },
};

// Named actions for app_run. Each: { ws, help, args, run(args) }. Keep them thin: call
// the same functions the app's own buttons call (see each module's entry in docs/CODEMAP.md).
Automation.ACTIONS = {
  actions: {
    help: 'This list.',
    run() {
      const out = {};
      for (const [k, a] of Object.entries(Automation.ACTIONS)) out[k] = { help: a.help, args: a.args || {} };
      return { actions: out, exports: Object.keys(Automation.EXPORTS) };
    },
  },
  modules: {
    help: 'Every global app module and its public functions (filter by name), or one module\'s members with signatures.',
    args: { filter: 'substring of a module name', name: 'one module, e.g. "Retic"' },
    run(a) { return Automation._modules(a.filter, a.name); },
  },
  overview: {
    help: 'The project at a glance: workspaces, issue counts, and the Overview tab\'s rows (minisubs, street-light circuits, boards, rooms, studies).',
    run() { return Automation._overview(); },
  },
  'calc.all': {
    help: 'Overview → Calculate all: Demand (ADMD + earth + motor start), street lighting, circuit check, lighting, out-of-date single-line studies. Then the overview.',
    async run() {
      await Overview.calcAll();
      if (Automation._has('Retic') && (Retic.kiosks || []).length && AppState.reticResults) await Retic._doMotorStart();
      return Automation._overview();
    },
  },
  issues: {
    help: 'The Issues list (fail / warn / stale rows from every workspace).',
    run() { Issues.refresh(); return { counts: Issues.counts(), items: Issues.list().map(i => ({ sev: i.sev, ws: i.ws, where: i.where, text: i.text, key: i.key })) }; },
  },

  // ── Demand (reticulation) ──
  'demand.compute': {
    help: 'Demand: run ADMD, then the earth-fault and motor-starting checks (as the Demand tab does). Save to keep reticResults.',
    async run() {
      if (!(Retic.kiosks || []).length) throw new Error('This project has no kiosks in Demand');
      await Retic._doCompute();
      if (!AppState.reticResults) throw new Error('ADMD failed: ' + Automation._lastText());
      await Retic._doEarth();
      await Retic._doMotorStart();
      return { current: Retic.resultIsCurrent(), minisubs: Overview.minisubRows(), results: AppState.reticResults };
    },
  },
  'demand.summary': {
    help: 'Demand: per-minisub rows (transformer, demand, utilisation, volt drop, earth fails, verdict) and whether the saved results match the inputs.',
    run() {
      return { current: AppState.reticResults ? Retic.resultIsCurrent() : false, minisubs: Overview.minisubRows(),
        kiosks: (Retic.kiosks || []).length, settings: Retic.settings };
    },
  },

  // ── Single-line studies ──
  'study.run': {
    help: 'Run a single-line study the way the Analyse menu does and store its result (save to keep it).',
    args: { study: 'fault | loadflow | unbalanced-loadflow | dc-loadflow | dc-shortcircuit | arcflash | dc-arcflash | cable-sizing | motor-starting | duty-check | fault-ansi | load-diversity | grounding',
      busId: 'fault / dc-shortcircuit: faulted bus (default all)', type: 'fault type', method: 'load flow method', busIds: 'grounding' },
    async run(a) {
      const slot = Automation._study(a.study);
      const fn = StaleResults.RUNNERS[slot];
      if (!fn) throw new Error(`Unknown study '${a.study}'. Other studies (contingency, harmonics, stability …): run_analysis or app_eval.`);
      const { study, ...opts } = a;
      delete opts.confirm;
      StaleResults.noteArgs(slot, opts);
      await fn(opts);
      return { slot, result: AppState[slot] };
    },
  },
  'studies.status': {
    help: 'Every single-line study: last run, out of date or not, verdict.',
    run() { return { studies: Overview.studyRows(), pending: StaleResults.pending() }; },
  },
  'studies.rerun': {
    help: 'Re-run every out-of-date single-line study (the stale chip).',
    async run() { await StaleResults.rerun(); return { studies: Overview.studyRows() }; },
  },
  'results.table': {
    help: 'A results-panel tab as a table model (key from ResultsPanel.TABS, e.g. fault, loadflow, arcflash, cable).',
    args: { key: 'results panel tab key' },
    run(a) { return { key: a.key, verdict: ResultsPanel.verdict(a.key), model: ResultsPanel.model(a.key) }; },
  },

  // ── Boards & schedules ──
  'boards.check': {
    help: 'Run the DB circuit check on every board (volt drop, Zs, cable, discrimination). Save to keep dbCheckResults.',
    async run() { await DBSchedule.runCheck(); return { boards: Overview.boardRows(), summary: (AppState.dbCheckResults || {}).summary }; },
  },
  'boards.list': {
    help: 'Every distribution board with its ways (the schedule).',
    run() {
      return [...AppState.components.values()].filter(c => c.type === 'distribution_board')
        .map(c => ({ id: c.id, name: c.props.name, circuits: c.props.circuits || [] }));
    },
  },

  // ── Quantities ──
  'boq.table': {
    help: 'The priced Bill of Quantities as data (sections, lines, totals), exactly as the Quantities tab builds it.',
    args: { price: 'both | supply | install' },
    run(a) {
      const opts = { ...BOQ._defaultOpts(), ...(a.price ? { price: a.price } : {}) };
      return BOQ.compute(opts);
    },
  },
  'cables.schedule': {
    help: 'Cable schedule rows (run Demand / load flow / circuit check first for current values).',
    args: { kind: 'retic | street | building' },
    run(a) {
      const k = a.kind || 'retic';
      return k === 'street' ? CableSchedules.streetRows() : k === 'building' ? CableSchedules.buildingRows() : CableSchedules.reticRows();
    },
  },

  // ── Lighting ──
  'lighting.calc': {
    help: 'Indoor / outdoor / sports / obtrusive / emergency lighting on every floor (session results: returned, not saved).',
    async run() {
      const keep = LightingWS.scope; LightingWS.scope = 'all';
      try { await LightingWS.calcAll(); } finally { LightingWS.scope = keep; }
      return { rooms: Overview.roomRows(), rows: Issues.lightRows(), results: RoomCalc.results };
    },
  },
  'streetlight.calc': {
    help: 'Street-light circuits: volt drop and earth loop per circuit (session results).',
    async run() { await StreetLight._doCompute(); return { circuits: Overview.circuitRows(), results: StreetLight._results }; },
  },
  'roadlight.calc': {
    help: 'Every road-lighting design (luminance / illuminance grids, session results).',
    async run() { await RoadLight.computeAll(); return RoadLight._results; },
  },

  // ── Plans ──
  'plan.floors': {
    help: 'Every plan floor with counts of what is on it.',
    run() {
      return AppState.planFloors().map(f => {
        const d = f.data || {};
        const n = {};
        for (const [k, v] of Object.entries(d)) if (Array.isArray(v)) n[k] = v.length;
        return { id: f.id, name: f.name, counts: n };
      });
    },
  },
  'layout.run': {
    help: 'Auto layout (reticulation cables, trenches, kiosks): solve, and with commit=true write it to the plan (save to keep).',
    args: { part: 'all | lv | fibre | mv (the MV network between the mini-subs)', commit: 'true to write the solved layout to the plan', confirm: 'answer OK to the app\'s questions' },
    async run(a) {
      if (a.part && PlanLayoutUI.setPart) PlanLayoutUI.setPart(a.part);
      if (PlanLayoutUI.part() === 'mv') {                                              // its supply and limits are set in its panel
        await PlanMvDesign.run(); const r = PlanMvDesign.result; if (!r) throw new Error(PlanMvDesign.err || 'The MV network could not be worked out.');
        const checks = PlanMvDesign.checks(), ok = !!(a.commit && r.res.cable); if (ok) PlanMvDesign.create();
        return { committed: ok, part: 'mv', checks, result: { cable: r.res.cable && r.res.cable.name, topology: r.res.topology, worst: r.res.worst, sections: r.secs.length } };
      }
      PlanLayoutUI.run();
      if (PlanLayoutUI.err) throw new Error(PlanLayoutUI.err);
      const res = PlanLayoutUI.result;
      const checks = PlanLayoutUI.checks ? PlanLayoutUI.checks() : undefined;
      if (a.commit) await PlanLayoutUI.commit();
      const brief = {};
      for (const [k, v] of Object.entries(res || {})) {
        if (Array.isArray(v)) brief[k] = v.length;
        else if (v == null || typeof v !== 'object') brief[k] = v;
      }
      return { committed: !!a.commit, part: PlanLayoutUI.part(), checks, result: brief };
    },
  },

  // ── Solar ──
  'solar.totals': {
    help: 'Solar roofs and placed panels (count, kWp per roof).',
    run() { return { roofs: PlanSolar.roofs().map(r => ({ id: r.id, name: r.name, on: r.on !== false })), totals: PlanSolarArray.totals() }; },
  },
  'solar.size': {
    help: 'Solar PV design: size the system (yield, kWp) with the project\'s settings (session result).',
    async run() { await Solar.runSize(); return Solar._res; },
  },

  // ── Exports ──
  export: {
    help: 'Produce a file the app would download (see "exports" in this list); returned as base64. app_export saves it for you.',
    args: { what: 'one of the export names' },
    async run(a) {
      const e = Automation.EXPORTS[a.what];
      if (!e) throw new Error(`No export '${a.what}'. Exports: ${Object.keys(Automation.EXPORTS).join(', ')}`);
      if (e.ws && typeof switchWorkspace === 'function') { switchWorkspace(e.ws); await Automation._idle(600); }
      const files = await Automation.capture(e.run);
      if (!files.length) throw new Error(`The app produced no file for ${a.what}: ${Automation._lastText()}`);
      return files;
    },
  },
};

if (typeof window !== 'undefined') window.Automation = Automation;
