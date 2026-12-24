/* ProtectionPro — API Client (Backend Communication) */

const API = {
  // Abort in-flight requests after this many milliseconds
  REQUEST_TIMEOUT_MS: 60000,

  // ── Auth token (JWT bearer, persisted in localStorage) ──
  _tokenKey: 'protectionpro-token',
  getToken() {
    try { return localStorage.getItem(this._tokenKey); } catch (_) { return null; }
  },
  setToken(t) {
    try { t ? localStorage.setItem(this._tokenKey, t) : localStorage.removeItem(this._tokenKey); } catch (_) {}
  },
  clearToken() { this.setToken(null); },

  // Bearer header for callers that build their own fetch (multipart uploads,
  // binary GETs) and so can't go through request()/requestBlob(). Every API
  // router except /auth/* is behind the auth gate, so a bare fetch to API_BASE
  // is always a 401 — use this for the headers.
  authHeaders(extra) {
    const h = { ...(extra || {}) };
    const token = this.getToken();
    if (token) h['Authorization'] = `Bearer ${token}`;
    return h;
  },

  // Shared 401 handler: an expired/invalid token clears itself and re-shows
  // the login gate — but NOT for the /auth/* endpoints, where a 401 is a
  // legitimate result (bad login) whose real message the caller should see.
  _handleUnauthorized(endpoint, sentToken) {
    if (endpoint.startsWith('/auth/')) return false;
    // A reply to a request sent under an older token must not sign out a newer session
    // (e.g. one that has just changed its password).
    if (sentToken !== undefined && this.getToken() !== sentToken) return false;
    this.clearToken();
    if (typeof Auth !== 'undefined' && Auth.onUnauthorized) Auth.onUnauthorized(endpoint);
    return true;
  },

  // extra: { headers } added to the request, { onResponse(resp) } called on success
  async request(endpoint, method = 'GET', body = null, extra = null) {
    const sentToken = this.getToken();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.REQUEST_TIMEOUT_MS);
    const opts = {
      method,
      headers: { 'Content-Type': 'application/json', ...((extra && extra.headers) || {}) },
      signal: controller.signal,
    };
    const token = this.getToken();
    if (token) opts.headers['Authorization'] = `Bearer ${token}`;
    if (body) opts.body = JSON.stringify(body);

    try {
      const resp = await fetch(`${API_BASE}${endpoint}`, opts);
      if (!resp.ok) {
        if (resp.status === 401 && this._handleUnauthorized(endpoint, sentToken)) {
          throw new Error('Your session has expired — please sign in again.');
        }
        let detail = `HTTP ${resp.status}`;
        let body = null;
        try {
          const err = await resp.json();
          body = err;
          // FastAPI returns {detail: "..."} for HTTPException
          // and {detail: [{msg: "...", ...}]} for validation errors
          if (typeof err.detail === 'string') {
            detail = err.detail;
          } else if (Array.isArray(err.detail)) {
            detail = err.detail.map(d => d.msg || d.message || JSON.stringify(d)).join('; ');
          } else if (err.message) {
            detail = err.message;
          }
        } catch (_) {
          // Response wasn't JSON — try reading as text
          try {
            const text = await resp.text();
            if (text.length < 300) detail = text;
          } catch (_2) { /* use default */ }
        }
        const failure = new Error(detail);
        failure.status = resp.status;   // callers can react to e.g. 409 (edit conflict)
        failure.body = body;
        throw failure;
      }
      if (extra && extra.onResponse) extra.onResponse(resp);
      return await resp.json();
    } catch (e) {
      if (e.name === 'AbortError') {
        const err = new Error(`Request timed out after ${this.REQUEST_TIMEOUT_MS / 1000} s — the backend may be hung or unreachable.`);
        console.error(`API timeout [${endpoint}]:`, err);
        throw err;
      }
      console.error(`API error [${endpoint}]:`, e);
      throw e;
    } finally {
      clearTimeout(timer);
    }
  },

  // Blob-response variant of request() for report/label/export downloads.
  // Same AbortController timeout, so a hung backend can't leave
  // "Generating PDF report..." spinning forever.
  async requestBlob(endpoint, { method = 'GET', body = null, errorLabel = 'Export failed' } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.REQUEST_TIMEOUT_MS);
    const opts = { method, headers: {}, signal: controller.signal };
    const token = this.getToken();
    const sentToken = token;
    if (token) opts.headers['Authorization'] = `Bearer ${token}`;
    if (body) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    try {
      const resp = await fetch(`${API_BASE}${endpoint}`, opts);
      if (!resp.ok) {
        if (resp.status === 401 && this._handleUnauthorized(endpoint, sentToken)) {
          throw new Error('Your session has expired — please sign in again.');
        }
        const err = await resp.json().catch(() => ({ detail: errorLabel }));
        throw new Error(typeof err.detail === 'string' ? err.detail : errorLabel);
      }
      return await resp.blob();
    } catch (e) {
      if (e.name === 'AbortError') {
        const timeoutErr = new Error(`Request timed out after ${this.REQUEST_TIMEOUT_MS / 1000} s — the backend may be hung or unreachable.`);
        console.error(`API timeout [${endpoint}]:`, timeoutErr);
        throw timeoutErr;
      }
      console.error(`API error [${endpoint}]:`, e);
      throw e;
    } finally {
      clearTimeout(timer);
    }
  },

  // Run fault analysis
  async runFaultAnalysis(faultBusId = null, faultType = null) {
    const data = AppState.toJSON();
    if (faultBusId) data.faultBusId = faultBusId;
    if (faultType) data.faultType = faultType;
    return this.request('/analysis/fault', 'POST', data);
  },

  // [PS-3] Companion MINIMUM-current fault study (IEC 60909-0 §2.5):
  // c_min = 0.95 and [CT2] each line at its end-of-fault temperature
  // ('final': eq. 3 on the 20 °C resistance — PVC 160 °C, XLPE 250 °C, bare
  // overhead 200 °C; a number puts every line at that temperature). Used by
  // the compliance engine to verify earth-fault disconnection against the
  // current that may ACTUALLY flow — checking against the maximum-current
  // study passes circuits the standard fails.
  async runFaultAnalysisMin(faultBusId = null, faultType = null, conductorTempC = 'final') {
    const data = AppState.toJSON();
    if (faultBusId) data.faultBusId = faultBusId;
    if (faultType) data.faultType = faultType;
    data.voltageFactor = 0.95;
    data.conductorTemperatureC = conductorTempC;
    return this.request('/analysis/fault', 'POST', data);
  },

  // Run one-conductor-open (single-phasing) series fault analysis on a cable branch
  async runOpenConductorAnalysis(branchId) {
    const data = AppState.toJSON();
    data.openConductorBranchId = branchId;
    return this.request('/analysis/open-conductor', 'POST', data);
  },

  // Run two-conductors-open series fault analysis on a cable branch
  async runTwoConductorOpenAnalysis(branchId) {
    const data = AppState.toJSON();
    data.twoConductorOpenBranchId = branchId;
    return this.request('/analysis/two-conductor-open', 'POST', data);
  },

  // Run a simultaneous series (open-conductor) + shunt fault: branchId opens
  // (seriesType) at the same time as a shunt fault (shuntType) at busId,
  // elsewhere in the network.
  async runSimultaneousFaultAnalysis(branchId, seriesType, busId, shuntType) {
    const data = AppState.toJSON();
    data.simultaneousFaultBranchId = branchId;
    data.simultaneousFaultSeriesType = seriesType;
    data.simultaneousFaultBusId = busId;
    data.simultaneousFaultShuntType = shuntType;
    return this.request('/analysis/simultaneous-fault', 'POST', data);
  },

  // Run arc flash analysis
  async runArcFlash() {
    const data = AppState.toJSON();
    return this.request('/analysis/arcflash', 'POST', data);
  },

  // Run DC arc flash analysis
  async runDCArcFlash() {
    const data = AppState.toJSON();
    return this.request('/analysis/dc-arcflash', 'POST', data);
  },

  // Run load flow
  async runLoadFlow(method = 'newton_raphson') {
    const data = AppState.toJSON();
    data.loadFlowMethod = method;
    return this.request('/analysis/loadflow', 'POST', data);
  },

  // Run unbalanced three-phase load flow
  async runUnbalancedLoadFlow(method = 'newton_raphson') {
    const data = AppState.toJSON();
    data.loadFlowMethod = method;
    return this.request('/analysis/unbalanced-loadflow', 'POST', data);
  },

  // Run DC load flow (resistive nodal solve on the DC bus network)
  async runDCLoadFlow() {
    const data = AppState.toJSON();
    return this.request('/analysis/dc-loadflow', 'POST', data);
  },

  // Run DC short circuit (IEC 61660-1) on the DC bus network
  async runDCShortCircuit(faultBusId = null) {
    const data = AppState.toJSON();
    if (faultBusId) data.faultBusId = faultBusId;
    return this.request('/analysis/dc-shortcircuit', 'POST', data);
  },

  // Overhead line R, X, R0, X0 and capacitance from its pole-top geometry
  async lineConstants(data) {
    return this.request('/analysis/line-constants', 'POST', data);
  },

  // Heat-balance current rating of an overhead line
  async lineRating(data) {
    return this.request('/analysis/line-rating', 'POST', data);
  },

  // Sag, tension and ground clearance of one level span
  async lineSag(data) {
    return this.request('/analysis/line-sag', 'POST', data);
  },

  // Levels in a survey DXF (contours, 3D lines, spot heights)
  async dxfTerrain(file) {
    const fd = new FormData();
    fd.append('file', file, file.name || 'survey.dxf');
    const resp = await fetch(`${API_BASE}/plan/dxf-terrain`, { method: 'POST', body: fd, headers: this.authHeaders() });
    if (resp.ok) return resp.json();
    let detail = `HTTP ${resp.status}`;
    try { const j = await resp.json(); if (typeof j.detail === 'string') detail = j.detail; } catch (_) { /* no JSON body */ }
    throw new Error(detail);
  },

  // Automatic placing of the intermediate poles of an overhead line
  async lineSpotting(data) {
    return this.request('/analysis/line-spotting', 'POST', data);
  },

  // Structures and poles with their span limits, for one overhead conductor
  async lineStructures(conductor) {
    return this.request('/analysis/line-structures?conductor=' + encodeURIComponent(conductor || ''));
  },

  // Sag, tension and clearance of an overhead line on its ground profile
  async lineProfile(data) {
    return this.request('/analysis/line-profile', 'POST', data);
  },

  // Run cable sizing analysis
  async runCableSizing(options = {}) {
    const data = { ...AppState.toJSON(), ...options };
    return this.request('/analysis/cable-sizing', 'POST', data);
  },

  // Run the distribution-board per-way circuit check (ampacity, volt drop,
  // ECC, earth-fault loop Zs across every board's schedule)
  async runDbCircuitCheck(options = {}) {
    const data = { ...AppState.toJSON(), ...options };
    return this.request('/analysis/db-circuit-check', 'POST', data);
  },

  // Size the cables of one board's ways (smallest that passes the circuit
  // check) — options: board_id, way_ids, min/max sizes, checks, set_ecc
  async runDbCableSize(options = {}) {
    const data = { ...AppState.toJSON(), ...options };
    return this.request('/analysis/db-cable-size', 'POST', data);
  },

  // Building circuiting: rooms → placed boards, devices → circuits, routes (nothing is written)
  async buildingCircuits(req) {
    return this.request('/analysis/building-circuits', 'POST', req);
  },

  // Proposed fixes for issues (nothing is applied): [{ key, kind: 'db_way', board_id, way_id }]
  async proposeFixes(issues) {
    return this.request('/analysis/fixes', 'POST', { ...AppState.toJSON(), issues, approved_keys: [] });
  },

  // Every fix checked together; hand-typed values only when their key is in approvedKeys
  async fixAll(issues, approvedKeys = []) {
    return this.request('/analysis/fix-all', 'POST', { ...AppState.toJSON(), issues, approved_keys: approvedKeys });
  },

  // Run motor starting voltage dip analysis
  async runMotorStarting() {
    const data = AppState.toJSON();
    return this.request('/analysis/motor-starting', 'POST', data);
  },

  // Run dynamic motor starting (time-domain acceleration) analysis.
  // An explicit start-timeline schedule (from the config modal) overrides
  // whatever toJSON already carries; batch runs use the persisted schedule.
  async runDynamicMotorStarting(schedule) {
    const data = AppState.toJSON();
    if (schedule) data.dynamicMotorSchedule = schedule;
    return this.request('/analysis/dynamic-motor-starting', 'POST', data);
  },

  // Run load flow across several named study cases (Load Flow Study Manager).
  // The request body is the live project (the implicit "Current network" case)
  // plus the saved cases; each case carries its own full network snapshot.
  async runLoadFlowCases(cases, method = 'newton_raphson', includeCurrent = true) {
    const data = AppState.toJSON();
    data.loadFlowMethod = method;
    data.cases = cases;
    data.includeCurrent = includeCurrent;
    return this.request('/analysis/loadflow-cases', 'POST', data);
  },

  // Run steady-state voltage stability (P-V nose curves + Q-V reactive margin).
  // opts: { qvBusId, step, lambdaMax, vFloor } — all optional (engine defaults).
  async runVoltageStability(opts = {}) {
    const data = AppState.toJSON();
    if (opts.qvBusId) data.qv_bus_id = opts.qvBusId;
    if (opts.step != null) data.step = opts.step;
    if (opts.lambdaMax != null) data.lambda_max = opts.lambdaMax;
    if (opts.vFloor != null) data.v_floor = opts.vFloor;
    return this.request('/analysis/voltage-stability', 'POST', data);
  },

  // Run optimal capacitor placement (greedy loss-sensitivity).
  // opts: { candidateBusIds, unitKvar, maxKvarPerBus, maxTotalKvar,
  //         vMin, vMax } — optional.
  async runCapacitorPlacement(opts = {}) {
    const data = AppState.toJSON();
    if (opts.candidateBusIds && opts.candidateBusIds.length) data.candidate_bus_ids = opts.candidateBusIds;
    if (opts.unitKvar != null) data.unit_kvar = opts.unitKvar;
    if (opts.maxKvarPerBus != null) data.max_kvar_per_bus = opts.maxKvarPerBus;
    if (opts.maxTotalKvar != null) data.max_total_kvar = opts.maxTotalKvar;
    if (opts.vMin != null) data.v_min = opts.vMin;
    if (opts.vMax != null) data.v_max = opts.vMax;
    return this.request('/analysis/capacitor-placement', 'POST', data);
  },

  // Run passive filter sizing (single-tuned branches to meet IEEE 519).
  // opts: { filterBusId, totalKvar, qualityFactor, maxBranches } — optional.
  async runFilterSizing(opts = {}) {
    const data = AppState.toJSON();
    if (opts.filterBusId) data.filter_bus_id = opts.filterBusId;
    if (opts.totalKvar != null) data.total_kvar = opts.totalKvar;
    if (opts.qualityFactor != null) data.quality_factor = opts.qualityFactor;
    if (opts.maxBranches != null) data.max_branches = opts.maxBranches;
    return this.request('/analysis/filter-sizing', 'POST', data);
  },

  // Run the reliability assessment (SAIDI/SAIFI/MAIFI, IEEE 1366 FMEA).
  async runReliability() {
    const data = AppState.toJSON();
    return this.request('/analysis/reliability', 'POST', data);
  },

  // Run voltage flicker screening (IEC 61000-3-3 / IEC 61000-4-15).
  // opts: { pstLimit, pltLimit, shapeFactor } — optional (limits default by voltage).
  async runFlickerAnalysis(opts = {}) {
    const data = AppState.toJSON();
    if (opts.pstLimit != null) data.pst_limit = opts.pstLimit;
    if (opts.pltLimit != null) data.plt_limit = opts.pltLimit;
    if (opts.shapeFactor != null) data.shape_factor = opts.shapeFactor;
    return this.request('/analysis/flicker', 'POST', data);
  },

  // Run nodal hosting capacity (max DER interconnection per bus).
  // opts: { candidateBusIds, hcPowerFactor, vMin, vMax, loadingLimitPct,
  //         stepMw, maxMwPerBus } — optional.
  async runHostingCapacity(opts = {}) {
    const data = AppState.toJSON();
    if (opts.candidateBusIds && opts.candidateBusIds.length) data.candidate_bus_ids = opts.candidateBusIds;
    if (opts.hcPowerFactor != null) data.hc_power_factor = opts.hcPowerFactor;
    if (opts.vMin != null) data.v_min = opts.vMin;
    if (opts.vMax != null) data.v_max = opts.vMax;
    if (opts.loadingLimitPct != null) data.loading_limit_pct = opts.loadingLimitPct;
    if (opts.stepMw != null) data.step_mw = opts.stepMw;
    if (opts.maxMwPerBus != null) data.max_mw_per_bus = opts.maxMwPerBus;
    if (opts.faultScreen != null) data.fault_screen = !!opts.faultScreen;
    if (opts.faultRiseLimitPct != null) data.fault_rise_limit_pct = opts.faultRiseLimitPct;
    if (opts.derShareLimitPct != null) data.der_share_limit_pct = opts.derShareLimitPct;
    return this.request('/analysis/hosting-capacity', 'POST', data);
  },

  // Run optimal power flow (economic dispatch + Volt/VAR).
  // opts: { objective, vMin, vMax, loadingLimitPct, useDispatch,
  //         useCapacitors, useTaps, useSetpoints, maxMoves } — optional.
  async runOPF(opts = {}) {
    const data = AppState.toJSON();
    if (opts.objective) data.objective = opts.objective;
    if (opts.vMin != null) data.v_min = opts.vMin;
    if (opts.vMax != null) data.v_max = opts.vMax;
    if (opts.loadingLimitPct != null) data.loading_limit_pct = opts.loadingLimitPct;
    if (opts.useDispatch != null) data.use_dispatch = opts.useDispatch;
    if (opts.useCapacitors != null) data.use_capacitors = opts.useCapacitors;
    if (opts.useTaps != null) data.use_taps = opts.useTaps;
    if (opts.useSetpoints != null) data.use_setpoints = opts.useSetpoints;
    if (opts.maxMoves != null) data.max_moves = opts.maxMoves;
    return this.request('/analysis/opf', 'POST', data);
  },

  // Run battery sizing & discharge simulation.
  // opts: { batteryId, dutyCycle, agingFactor, designMargin, temperatureC,
  //         autonomyTargetMin } — optional.
  async runBatterySizing(opts = {}) {
    const data = AppState.toJSON();
    if (opts.batteryId) data.battery_id = opts.batteryId;
    if (opts.dutyCycle) data.duty_cycle = opts.dutyCycle;
    if (opts.agingFactor != null) data.aging_factor = opts.agingFactor;
    if (opts.designMargin != null) data.design_margin = opts.designMargin;
    if (opts.temperatureC != null) data.temperature_c = opts.temperatureC;
    if (opts.autonomyTargetMin != null) data.autonomy_target_min = opts.autonomyTargetMin;
    return this.request('/analysis/battery-sizing', 'POST', data);
  },

  // Run the frequency scan (driving-point impedance vs frequency).
  // opts: { busIds, hMax, hStep } — optional.
  async runFrequencyScan(opts = {}) {
    const data = AppState.toJSON();
    if (opts.busIds && opts.busIds.length) data.scan_bus_ids = opts.busIds;
    if (opts.hMax != null) data.h_max = opts.hMax;
    if (opts.hStep != null) data.h_step = opts.hStep;
    return this.request('/analysis/frequency-scan', 'POST', data);
  },

  // Run N-1 / N-2 contingency screening.
  // opts: { includeN2, vMin, vMax, loadingLimitPct, maxContingencies } — optional.
  async runContingency(opts = {}) {
    const data = AppState.toJSON();
    if (opts.includeN2 != null) data.include_n2 = opts.includeN2;
    if (opts.vMin != null) data.v_min = opts.vMin;
    if (opts.vMax != null) data.v_max = opts.vMax;
    if (opts.loadingLimitPct != null) data.loading_limit_pct = opts.loadingLimitPct;
    if (opts.maxContingencies != null) data.max_contingencies = opts.maxContingencies;
    return this.request('/analysis/contingency', 'POST', data);
  },

  // Run the quasi-dynamic time-series load flow over a 24h/8760h profile.
  // opts: { horizonHours, stepMinutes, defaultProfile, profileOverrides,
  //         vMin, vMax, loadingLimitPct } — all optional (engine defaults).
  async runTimeSeriesLoadFlow(opts = {}) {
    const data = AppState.toJSON();
    if (opts.horizonHours != null) data.horizon_hours = opts.horizonHours;
    if (opts.stepMinutes != null) data.step_minutes = opts.stepMinutes;
    if (opts.defaultProfile) data.default_profile = opts.defaultProfile;
    if (opts.profileOverrides) data.profile_overrides = opts.profileOverrides;
    if (opts.vMin != null) data.v_min = opts.vMin;
    if (opts.vMax != null) data.v_max = opts.vMax;
    if (opts.loadingLimitPct != null) data.loading_limit_pct = opts.loadingLimitPct;
    return this.request('/analysis/timeseries-loadflow', 'POST', data);
  },

  // Run harmonic penetration analysis (IEEE 519) — VFDs as current sources
  async runHarmonics(method = 'newton_raphson') {
    const data = AppState.toJSON();
    data.loadFlowMethod = method;
    return this.request('/analysis/harmonics', 'POST', data);
  },

  // Run classical transient stability (time-domain rotor angle)
  async runTransientStability(disturbance) {
    const data = AppState.toJSON();
    data.stabilityDisturbance = disturbance;
    return this.request('/analysis/transient-stability', 'POST', data);
  },

  // Run equipment duty check
  async runDutyCheck() {
    const data = AppState.toJSON();
    return this.request('/analysis/duty-check', 'POST', data);
  },

  // Run ANSI/IEEE C37.010 3-phase fault duty analysis
  async runAnsiFaultAnalysis() {
    const data = AppState.toJSON();
    return this.request('/analysis/fault-ansi', 'POST', data);
  },

  // Run load diversity analysis
  async runLoadDiversity() {
    const data = AppState.toJSON();
    return this.request('/analysis/load-diversity', 'POST', data);
  },

  // Run grid-outage backup adequacy & battery autonomy study
  async runBackupAutonomy() {
    const data = AppState.toJSON();
    return this.request('/analysis/backup', 'POST', data);
  },

  // Run grounding system analysis (IEEE 80 per bus, or a project earth grid —
  // AppState.toJSON carries earthGrids)
  // busIds: evaluate only these buses (the fault study still covers the
  // whole network); omitted = every AC bus.
  async runGroundingAnalysis(busIds) {
    const data = AppState.toJSON();
    if (Array.isArray(busIds) && busIds.length) data.groundingBusIds = busIds;
    return this.request('/analysis/grounding', 'POST', data);
  },

  // Earth grid geometry for the editor's live plan (no solve): element count,
  // connectivity, IEEE 80 applicability, plan. 400 on bad geometry.
  async previewEarthGrid(grid) {
    return this.request('/analysis/earth-grid/preview', 'POST', { grid });
  },

  // Interpret a Wenner four-pin soil resistivity test into a two-layer
  // model (ρ1, ρ2, h1) — params form (readings list), not ProjectData
  async runWennerInterpret(readings) {
    return this.request('/analysis/wenner-interpret', 'POST', { readings });
  },

  // Run lightning risk assessment (IEC 62305-2) — params form, not ProjectData
  async runLightningRisk(params) {
    return this.request('/analysis/lightning-risk', 'POST', params);
  },

  // Run raceway conduit-fill / grouping-derating analysis
  async runRacewayAnalysis(raceways) {
    return this.request('/analysis/raceway', 'POST', { raceways });
  },

  // Run ADMD reticulation demand estimation (NRS 034-1 / CTEF100).
  // Diversity is applied per minisub across its downstream kiosks.
  async runAdmd(settings, kiosks, minisubs = []) {
    return this.request('/analysis/admd', 'POST', { settings, kiosks, minisubs });
  },

  // Reticulation motor starting check (custom motor loads in Demand)
  async runReticMotorStart(body) {
    return this.request('/analysis/retic-motor-start', 'POST', body);
  },

  // Reticulation earth-fault loop + ECC size per LV cable (minisub device disconnection)
  async runReticEarth(body) {
    return this.request('/analysis/retic-earth-check', 'POST', body);
  },

  // The Auto layout's LV design: head breakers, the smallest uniform LV cable that passes, the taper, or why it cannot pass
  async runReticLvDesign(body) {
    return this.request('/analysis/retic-lv-design', 'POST', body);
  },

  // The Auto layout's MV network: ring or radial between the mini-subs, the smallest cable that passes every check
  async runReticMvDesign(body) {
    return this.request('/analysis/retic-mv-design', 'POST', body);
  },

  // Street lighting circuits (Reticulation › Street lighting)
  async runStreetLighting(body) {
    return this.request('/analysis/street-lighting', 'POST', body);
  },
  // Street lighting layout: rows of poles split into circuits (smallest cable + breaker that pass)
  async splitStreetLighting(body) {
    return this.request('/analysis/street-lighting/split', 'POST', body);
  },

  // Run study manager (batch all analyses)
  async runStudyManager(enabledStudies = null, project = null) {
    const data = project || AppState.toJSON();
    delete data.cases;   // the saved cases are not an input to a study (and would be sent with every request)
    if (enabledStudies) data.enabled_studies = enabledStudies;
    return this.request('/analysis/study-manager', 'POST', data);
  },

  // Save project
  async saveProject({ overwrite = false } = {}) {
    const data = AppState.toJSON();
    // Hashed before sending: toJSON holds live objects, and edits made while the request
    // is out are not on the server.
    const sentHashes = typeof SaveBackup !== 'undefined' ? SaveBackup.safeHashes(data) : null;
    let r;
    if (AppState.projectId) {
      // Send the version we loaded/last saved: the server refuses (409) if someone
      // else saved since. Overwrite = pass overwrite:true to skip the check.
      const headers = {};
      if (AppState.projectVersion != null && !overwrite) headers['X-Base-Version'] = String(AppState.projectVersion);
      r = await this.request(`/projects/${AppState.projectId}`, 'PUT', data, { headers });
      if (r && r.version != null) AppState.projectVersion = r.version;
    } else {
      r = await this.request('/projects', 'POST', data);
      AppState.projectVersion = 1;
    }
    // What the server now holds: a later conflict is compared against it.
    if (typeof SaveBackup !== 'undefined') SaveBackup.setBase(r && r.id != null ? r.id : AppState.projectId, AppState.projectVersion, sentHashes);
    return r;
  },

  // A project's data and server version, without opening it.
  async fetchProject(id) {
    let version = null;
    const data = await this.request(`/projects/${id}`, 'GET', null, {
      onResponse: resp => { const v = resp.headers.get('X-Project-Version'); if (v) version = Number(v); },
    });
    return { data, version };
  },

  // The server version of a project and who saved it (no data): { id, name, version, updated_at, updated_by, access }
  async projectMeta(id) {
    return this.request(`/projects/${id}/meta`);
  },

  // Load project; remembers the server version for the save-conflict check
  async loadProject(id) {
    const { data, version } = await this.fetchProject(id);
    AppState.projectVersion = version;
    if (typeof SaveBackup !== 'undefined') SaveBackup.markBase(id, version, data);
    return data;
  },

  // The signed-in user's component libraries (cables, transformers, CBs, fuses, load classes)
  async getUserLibraries() { return this.request('/user-libraries'); },
  async saveUserLibraries(data) { return this.request('/user-libraries', 'PUT', { data }); },
  async resetUserLibraries() { return this.request('/user-libraries', 'DELETE'); },
  // Shared (team) libraries the signed-in user can read (owned, member, company standard), with entries
  // ── Library activity, retiring, ownership, notification email ──
  async getLibraryActivity({ libraryId, kind, entryId, action, limit } = {}) {
    const q = new URLSearchParams();
    if (libraryId != null) q.set('library_id', libraryId);
    if (kind) q.set('kind', kind);
    if (entryId) q.set('entry_id', entryId);
    if (action) q.set('action', action);
    if (limit) q.set('limit', limit);
    const qs = q.toString();
    return this.request('/shared-libraries/activity' + (qs ? '?' + qs : ''));
  },
  async setEntryRetired(id, kind, entryId, value) { return this.request(`/shared-libraries/${id}/entries/${kind}/${encodeURIComponent(entryId)}/retired`, 'PUT', { value }); },
  async changeLibraryOwner(id, userId) { return this.request(`/shared-libraries/${id}/owner`, 'PUT', { user_id: userId }); },
  async getNotificationPrefs() { return this.request('/notifications/preferences'); },
  async setNotificationPrefs(p) { return this.request('/notifications/preferences', 'PUT', p); },

  // ── Company library submissions ──
  async submitToCompany(entries, note) { return this.request('/library-submissions', 'POST', { entries, note: note || '' }); },
  async listSubmissions({ status, mine } = {}) {
    const q = new URLSearchParams();
    if (status) q.set('status', status);
    if (mine) q.set('mine', 'true');
    const qs = q.toString();
    return this.request('/library-submissions' + (qs ? '?' + qs : ''));
  },
  async getSubmission(id) { return this.request(`/library-submissions/${id}`); },
  async getSubmissionCounts() { return this.request('/library-submissions/counts'); },
  async decideSubmissions(ids, action, note, force) { return this.request('/library-submissions/decide', 'POST', { ids, action, note: note || '', force: !!force }); },
  async resubmitSubmission(id, data, note) {
    const body = {};
    if (data !== undefined) body.data = data;
    if (note !== undefined) body.note = note;
    return this.request(`/library-submissions/${id}/resubmit`, 'POST', body);
  },
  async withdrawSubmission(id) { return this.request(`/library-submissions/${id}`, 'DELETE'); },

  // ── Notifications center ──
  async getNotifications({ category, unreadOnly, beforeId, limit } = {}) {
    const q = new URLSearchParams();
    if (category) q.set('category', category);
    if (unreadOnly) q.set('unread_only', 'true');
    if (beforeId) q.set('before_id', beforeId);
    if (limit) q.set('limit', limit);
    const qs = q.toString();
    return this.request('/notifications' + (qs ? '?' + qs : ''));
  },
  async getUnreadCount() { return this.request('/notifications/unread-count'); },
  async markNotificationsRead({ ids, category } = {}) {
    const body = {};
    if (ids) body.ids = ids; else if (category) body.category = category;
    return this.request('/notifications/read', 'POST', body);
  },
  async deleteNotification(id) { return this.request(`/notifications/${id}`, 'DELETE'); },

  async upsertSharedEntries(id, entries) { return this.request(`/shared-libraries/${id}/entries/upsert`, 'POST', { entries }); },
  async setLibraryCurrency(id, currency) { return this.request(`/shared-libraries/${id}/currency`, 'PUT', { currency }); },
  async getSharedLibraries() { return this.request('/shared-libraries'); },
  async createSharedLibrary(name) { return this.request('/shared-libraries', 'POST', { name }); },
  async renameSharedLibrary(id, name) { return this.request(`/shared-libraries/${id}`, 'PATCH', { name }); },
  async deleteSharedLibrary(id) { return this.request(`/shared-libraries/${id}`, 'DELETE'); },
  async setCompanyLibrary(id, value) { return this.request(`/shared-libraries/${id}/company-default`, 'PUT', { value }); },
  async getLibraryMembers(id) { return this.request(`/shared-libraries/${id}/members`); },
  async addLibraryMember(id, email, role) { return this.request(`/shared-libraries/${id}/members`, 'POST', { email, role }); },
  async setLibraryMemberRole(id, userId, role) { return this.request(`/shared-libraries/${id}/members/${userId}`, 'PATCH', { role }); },
  async removeLibraryMember(id, userId) { return this.request(`/shared-libraries/${id}/members/${userId}`, 'DELETE'); },
  // baseVersion: the version being replaced (omit/null to create). 409 = someone changed it first.
  async putSharedEntry(id, kind, entryId, data, baseVersion) {
    return this.request(`/shared-libraries/${id}/entries/${kind}/${encodeURIComponent(entryId)}`, 'PUT',
      { data, base_version: baseVersion == null ? null : baseVersion });
  },
  async deleteSharedEntry(id, kind, entryId, baseVersion) {
    const q = baseVersion == null ? '' : `?base_version=${baseVersion}`;
    return this.request(`/shared-libraries/${id}/entries/${kind}/${encodeURIComponent(entryId)}${q}`, 'DELETE');
  },
  async importSharedEntries(id, entries) { return this.request(`/shared-libraries/${id}/entries/import`, 'POST', { entries }); },
  // The signed-in user's saved default rates (seed for a new project's rate library)
  async getUserDefaultRates() { return this.request('/user-libraries/default-rates'); },
  async saveUserDefaultRates(data) { return this.request('/user-libraries/default-rates', 'PUT', { data }); },

  // List projects
  async listProjects() {
    return this.request('/projects');
  },

  // Delete project
  async deleteProject(id) {
    return this.request(`/projects/${id}`, 'DELETE');
  },

  // Rename project
  async renameProject(id, name) {
    return this.request(`/projects/${id}/rename`, 'PATCH', { name });
  },

  // Move project to folder
  async moveProject(id, folderId) {
    return this.request(`/projects/${id}/move`, 'PATCH', { folder_id: folderId });
  },

  // Folder CRUD
  async listFolders() {
    return this.request('/projects/folders');
  },

  async createFolder(name, parentId = null) {
    return this.request('/projects/folders', 'POST', { name, parent_id: parentId });
  },

  async updateFolder(id, data) {
    return this.request(`/projects/folders/${id}`, 'PUT', data);
  },

  async deleteFolder(id) {
    return this.request(`/projects/folders/${id}`, 'DELETE');
  },

  // ── Auth ──
  async login(email, password) {
    return this.request('/auth/login', 'POST', { email, password });
  },
  async register(payload) {
    // payload: { email, password, name?, invite_code? }
    return this.request('/auth/register', 'POST', payload);
  },
  async me() {
    return this.request('/auth/me');
  },
  async logout() {
    return this.request('/auth/logout', 'POST');
  },

  // ── Admin invites ──
  async listInvites() {
    return this.request('/auth/invites');
  },
  async createInvite(opts = {}) {
    // { email?, expires_days?, send_email?, note?, base_url? } → { link, emailed, email_error }
    return this.request('/auth/invites', 'POST', opts);
  },
  async resendInvite(id, base_url) {
    return this.request(`/auth/invites/${id}/send`, 'POST', { base_url });
  },
  async inviteCheck(code) {
    return this.request(`/auth/invite-check/${encodeURIComponent(code)}`);
  },
  async forgotPassword(email) {
    return this.request('/auth/forgot', 'POST', { email, base_url: location.origin + location.pathname.replace(/\/[^/]*$/, '') });
  },
  async resetPassword(token, password) {
    return this.request('/auth/reset', 'POST', { token, password });
  },
  async listUsers() {
    return this.request('/auth/users');
  },
  async userResetLink(id, send_email, base_url) {
    return this.request(`/auth/users/${id}/reset-link`, 'POST', { send_email, base_url });
  },
  async setActive(id, is_active) {
    return this.request(`/auth/users/${id}/active`, 'PATCH', { is_active });
  },
  async deleteUser(id, transferTo) {
    return this.request(`/auth/users/${id}${transferTo ? `?transfer_to=${transferTo}` : ''}`, 'DELETE');
  },
  async adminProjects() {
    return this.request('/admin/projects');
  },
  async transferProject(id, to_user_id, keep_access) {
    return this.request(`/admin/projects/${id}/transfer`, 'POST', { to_user_id, keep_access });
  },
  async setApprover(id, is_approver) {
    return this.request(`/auth/users/${id}/approver`, 'PATCH', { is_approver });
  },
  async setAdmin(id, is_admin) {
    return this.request(`/auth/users/${id}/admin`, 'PATCH', { is_admin });
  },
  async changePassword(current_password, new_password) {
    return this.request('/auth/change-password', 'POST', { current_password, new_password });
  },
  async sendWelcome(id) {
    return this.request(`/auth/users/${id}/welcome`, 'POST');
  },
  async getEmailSettings() {
    return this.request('/settings/email');
  },
  async saveEmailSettings(cfg) {
    return this.request('/settings/email', 'PUT', cfg);
  },
  async testEmailSettings(cfg) {
    return this.request('/settings/email/test', 'POST', cfg);
  },
  async deleteInvite(id) {
    return this.request(`/auth/invites/${id}`, 'DELETE');
  },

  // ── Project sharing (grants keyed by the collaborator's user id) ──
  async listShares(projectId) {
    return this.request(`/projects/${projectId}/shares`);
  },
  async searchUsers(q) {
    return this.request(`/auth/users/search?q=${encodeURIComponent(q)}`);
  },
  async shareProject(projectId, email, role) {
    return this.request(`/projects/${projectId}/shares`, 'POST', { email, role });
  },
  async updateShare(projectId, userId, role) {
    return this.request(`/projects/${projectId}/shares/${userId}`, 'PATCH', { role });
  },
  async unshareProject(projectId, userId) {
    return this.request(`/projects/${projectId}/shares/${userId}`, 'DELETE');
  },

  // ── Revisions ──

  async listRevisions(projectId) {
    return this.request(`/projects/${projectId}/revisions`);
  },

  // `data` (optional): snapshot this state instead of the project as last saved
  async createRevision(projectId, label = '', data = undefined) {
    return this.request(`/projects/${projectId}/revisions`, 'POST', data ? { label, data } : { label });
  },

  async getRevision(projectId, revisionId) {
    return this.request(`/projects/${projectId}/revisions/${revisionId}`);
  },

  async deleteRevision(projectId, revisionId) {
    return this.request(`/projects/${projectId}/revisions/${revisionId}`, 'DELETE');
  },

  // Export project as JSON
  async exportJSON(id) {
    return this.request(`/projects/${id}/export/json`);
  },

  // Export report as CSV
  async exportCSV(id) {
    return this.requestBlob(`/projects/${id}/export/csv`, { errorLabel: 'CSV export failed' });
  },

  // Server-side PDF report generation (from current app state)
  async generateReport(sections = null, diagramImage = null, dbDiagrams = null) {
    const body = {
      projectName: AppState.projectName || 'Untitled Project',
      baseMVA: AppState.baseMVA,
      frequency: AppState.frequency,
      components: Array.from(AppState.components.values()).map(c => ({
        id: c.id, type: c.type, props: c.props,
      })),
      faultResults: AppState.freshResult('faultResults'),
      loadFlowResults: AppState.freshResult('loadFlowResults'),
      arcFlashResults: AppState.freshResult('arcFlashResults'),
      dbCheckResults: AppState.freshResult('dbCheckResults'),
      projectDetails: AppState.projectDetails || {},
    };
    if (sections) body.sections = sections;
    if (diagramImage) body.diagramImage = diagramImage;
    // { board component id -> base64 PNG } for the DB single-line section
    if (dbDiagrams && Object.keys(dbDiagrams).length) body.dbDiagrams = dbDiagrams;
    return this.requestBlob('/reports/pdf', {
      method: 'POST', body, errorLabel: 'PDF generation failed',
    });
  },

  // Detailed calculations report PDF (all available analysis results)
  async generateCalculationsReport() {
    const body = {
      projectName: AppState.projectName || 'Untitled Project',
      baseMVA: AppState.baseMVA,
      frequency: AppState.frequency,
      components: Array.from(AppState.components.values()).map(c => ({
        id: c.id, type: c.type, props: c.props,
      })),
      // Out-of-date results (computed on an older engine version) are sent as
      // null so they are excluded from the report until re-run.
      faultResults: AppState.freshResult('faultResults'),
      loadFlowResults: AppState.freshResult('loadFlowResults'),
      arcFlashResults: AppState.freshResult('arcFlashResults'),
      cableSizingResults: AppState.freshResult('cableSizingResults'),
      motorStartingResults: AppState.freshResult('motorStartingResults'),
      dynamicMotorResults: AppState.freshResult('dynamicMotorResults'),
      stabilityResults: AppState.freshResult('stabilityResults'),
      dutyCheckResults: AppState.freshResult('dutyCheckResults'),
      loadDiversityResults: AppState.freshResult('loadDiversityResults'),
      groundingResults: AppState.freshResult('groundingResults'),
      projectDetails: AppState.projectDetails || {},
    };
    return this.requestBlob('/reports/calculations', {
      method: 'POST', body, errorLabel: 'Calculations report generation failed',
    });
  },

  // Solar PV design report: the Solar PV Design modal's own results (nothing is recalculated server-side)
  async generateSolarReport(design) {
    return this.requestBlob('/reports/solar', {
      method: 'POST', errorLabel: 'Solar report generation failed',
      body: Object.assign({ projectName: AppState.projectName || 'Untitled Project', projectDetails: AppState.projectDetails || {} }, design),
    });
  },

  // Server-side arc flash label PDF
  async generateArcFlashLabels() {
    const body = {
      projectName: AppState.projectName || 'Untitled Project',
      components: Array.from(AppState.components.values()).map(c => ({
        id: c.id, type: c.type, props: c.props,
      })),
      arcFlashResults: AppState.freshResult('arcFlashResults'),
      projectDetails: AppState.projectDetails || {},
    };
    return this.requestBlob('/reports/arcflash-labels', {
      method: 'POST', body, errorLabel: 'Arc flash labels export failed',
    });
  },
};
