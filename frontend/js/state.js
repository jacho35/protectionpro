/* ProtectionPro — Application State */

// Study-result slots that carry a stability/analysis verdict. Every one is
// stamped with provenance (app version + time) when computed so a result left
// over from an OLDER engine version — which a network/topology hash can't
// detect, because the network is unchanged — is flagged stale on load.
const RESULT_SLOTS = [
  'faultResults', 'faultResultsMin', 'loadFlowResults', 'unbalancedLoadFlowResults', 'arcFlashResults',
  'dcArcFlashResults', 'dcLoadFlowResults', 'dcShortCircuitResults', 'cableSizingResults',
  'motorStartingResults', 'dynamicMotorResults', 'stabilityResults', 'dutyCheckResults',
  'loadDiversityResults', 'groundingResults', 'studyManagerResults', 'ansiFaultResults',
  'dbCheckResults', 'reticResults',
];

// Human labels for the stale-results notice.
const RESULT_SLOT_LABELS = {
  faultResults: 'Short Circuit', faultResultsMin: 'Short Circuit (minimum)',
  loadFlowResults: 'Load Flow',
  unbalancedLoadFlowResults: 'Unbalanced Load Flow', arcFlashResults: 'Arc Flash',
  dcArcFlashResults: 'DC Arc Flash', dcLoadFlowResults: 'DC Load Flow',
  dcShortCircuitResults: 'DC Short Circuit', cableSizingResults: 'Cable Sizing',
  motorStartingResults: 'Motor Starting', dynamicMotorResults: 'Dynamic Motor Starting',
  stabilityResults: 'Transient Stability', dutyCheckResults: 'Duty Check',
  loadDiversityResults: 'Load Diversity', groundingResults: 'Grounding',
  studyManagerResults: 'Study Manager', ansiFaultResults: 'ANSI Fault Duty',
  dbCheckResults: 'DB Circuit Check', reticResults: 'Reticulation (ADMD)',
};

// Live checks that re-run themselves after an edit and dim their own columns
// (the DB schedule circuit check, Demand's ADMD): an edit still clears the
// circuit check, and neither is judged against the network signature.
const LIVE_RESULT_SLOTS = new Set(['dbCheckResults', 'reticResults']);

const AppState = {
  // Project
  projectId: null,
  projectVersion: null,      // server save counter we last loaded/saved (edit-conflict check); not cleared by reset()
  projectName: 'Untitled Project',
  symbolSet: 'iec',         // SLD symbol set — see reset()
  cascading: true,           // credit tested back-up combinations — see reset()
  keepInSync: true,          // the sync pass keeps every workspace current (sync.js) — see reset()
  syncOverrides: {},         // values typed where another workspace owns them (sync.js)
  dirty: false,

  // Project details for report covers
  projectDetails: {
    projectNumber: '',
    client: '',
    company: '',
    engineerName: '',
    checkedBy: '',
    approvedBy: '',
    revisionNumber: '',
    date: '',
    description: '',
    companyLogo: null,  // base64 data URL
  },

  // System base settings
  baseMVA: DEFAULT_BASE_MVA,
  frequency: DEFAULT_FREQUENCY,
  voltageFactor: DEFAULT_VOLTAGE_FACTOR,  // IEC 60909 voltage factor c for fault analysis
  defaultLengthUnit: 'm',  // Default display unit for cable length ('m' or 'km')
  voltageDisplayUnit: 'kV',  // Display unit for voltages in result boxes ('kV' or 'V')

  // Canvas transform
  zoom: 1,
  panX: 0,
  panY: 0,

  // Interaction mode
  mode: MODE.SELECT,
  placingType: null, // component type being placed

  // Component data: Map<id, componentData>
  components: new Map(),
  wires: new Map(),
  nextId: 1,

  // Selection
  selectedIds: new Set(),
  hoveredId: null,

  // Wire drawing state
  wireStart: null, // {componentId, portId, x, y}

  // Drag state
  dragState: null, // {startX, startY, offsetX, offsetY, ids}

  // Display toggles
  showCableLabels: true,
  showDeviceLabels: true,
  showWarnings: true,
  showFaultAngles: false,
  showRatingFlags: true,  // on-diagram warning markers for under-rated devices
  // Branch-flow labels are compact (P + loading) by default so they don't
  // overlap adjacent components (H20); flip to show full P/Q/S/I/loading.
  branchFlowDetailed: false,

  // Flow arrow visibility — per analysis type
  studyOptions: {},   // how the studies run (studyoptions.js): { loadflowMethod, faultType, simSeries, simShunt }, only what is not the default
  showFlowArrows: {
    loadflow: false,
    fault: false,
  },

  // Other per-project display choices (saved in `viewSettings`): units of the load-flow
  // dispatch summary ('kva' | 'kw') and the DB-drawing detail switches that differ from
  // DBDrawing.DETAIL_DEFAULTS.
  dispatchUnits: 'kva',
  dbDrawingDetail: {},

  // Result box visibility — per analysis type
  showResultBoxes: {
    fault: true,
    loadflow: true,
    unbalancedLF: true,
    arcflash: true,
    cable: true,
    motor: true,
    dynMotor: true,
    duty: true,
    loadDiversity: true,
    grounding: true,
    dcLoadflow: true,
    dcShortCircuit: true,
    retic: true,
  },

  // Per-value visibility within each result box, keyed [type][field]. Only
  // fields explicitly set to false are hidden; absent ⇒ shown. Field keys are
  // defined by RESULT_TYPE_DEFS (annotations.js). Persisted with the project.
  resultBoxFields: {},

  // Clipboard for copy/paste
  clipboard: null, // { components: [], wires: [] }

  // Analysis results — the RESULT_SLOTS listed above are exposed as accessors
  // (defined after this literal) that stamp provenance on assignment; the
  // backing store is AppState._results and provenance is AppState.resultsMeta.
  faultedBusId: null,  // ID of the specific bus that was faulted (null = all buses)

  // Scenarios — saved snapshots of network configuration
  cases: [],      // the one list of named network variants (cases.js); `scenarios` and `loadFlowCases` below are the same list
  _scenarioNextId: 1,
  get scenarios() { return this.cases; },
  set scenarios(v) { this.cases = v; },

  // Study config persisted with the project (NOT results, so it survives
  // topology edits — see clearResults). Transient-stability disturbance cases;
  // dynamic-motor start schedule + named saved schedules. See transient.js /
  // dynmotor.js.
  stabilityCases: [],          // [{id, name, disturbance}]
  dynamicMotorSchedule: null,  // {motors: [{id, role, start_time_s}]}
  dynamicMotorCases: [],       // [{id, name, schedule}]
  get loadFlowCases() { return this.cases; },
  set loadFlowCases(v) { this.cases = v; },
  interlockLogic: { nodes: [], links: [] },  // CB interlocking boolean-gate diagram (Interlock workspace)
  lfPreviewCaseId: null,       // transient (NOT persisted): a saved load-flow case currently previewed on the diagram — overrides cb/switch state in the symbol render. See lfstudy.js.

  // Component groups — reusable blocks
  groups: new Map(), // Map<groupId, {id, name, memberIds: Set<string>, collapsed: boolean}>
  _groupNextId: 1,

  // Multi-page diagram sheets
  pages: [{ id: 'page_1', name: 'Sheet 1' }],
  activePageId: 'page_1',
  _pageNextId: 2,

  // Wire routing mode: 'orthogonal' | 'diagonal' | 'spline'
  wireRouteMode: 'orthogonal',

  // ─── Reticulation module (LV distribution / NRS 034-1 ADMD design) ───
  // Raceway/conduit-fill study definitions: {id, name, nominal_mm,
  // custom_id_mm, cableIds: []} — persisted with the project.
  raceways: [],
  // Drawing sets (drawingset.js): named sheet sets of the single line, each for one
  // diagram tab — sheets of buses or saved views, set options, revisions.
  drawingSets: [],
  // Build deliverables (deliverables.js): { off: {section id: true}, price, calc, revisions: [{rev, date, desc, by}] }
  deliverables: null,
  // Saved views of the single line: {id, name, pageId, kind:'parts'|'window', parts, window}
  sldViews: [],
  // Information-only annotation shapes on the single line (shapes.js): rectangles, ellipses, notes
  sldShapes: [],
  // Quoted-project freeze (quote.js); reset() and fromJSON() keep these in step.
  quoted: null,
  quotedLibrary: null,
  quoteLog: [],

  // Independent workspace from the SLD canvas. Kiosks feed groups of erven
  // (stands); demand is estimated via the backend /api/analysis/admd engine.
  reticulation: {
    settings: {
      estimationMethod: 'Empirical',   // 'Empirical' | 'Herman Beta'
      correctionMethod: 'AMEU',        // 'AMEU' | 'British' | 'None'
      loadClass: 'urban1',             // default load-class id
      admd: 4.04,                      // default ADMD (kVA) for Empirical
      riskZ: 1.28,                     // Herman-Beta risk factor
      maxRunVD: 5,                     // service/erf volt-drop limit (%)
      maxFeederVD: 7,                  // feeder volt-drop limit (%)
      // Quick Build defaults (also used by the per-kiosk quick-add buttons)
      quickKiosks: 4,                  // kiosks to add per build
      quickErven: 6,                   // erven per kiosk
      quickServiceCable: '',           // service cable applied to each erf
      quickServiceLen: 60,             // worst-case service run length (m)
      quickFeederCable: '',            // feeder cable applied to each kiosk
      quickFeederLen: 100,             // feeder segment length (m)
      quickMvCable: '',                // default MV cable (MV routes between transformers)
      quickChain: true,                // daisy-chain kiosks (else star from minisub)
      quickFeedFrom: 'source',         // minisub the quick build feeds from
      networkDiversity: 1.0,           // × on Σ minisub demands (NMD estimate)
    },
    // Minisubs/transformer sources: ADMD diversity is applied per minisub
    // across its downstream kiosks. The first id is 'source' so legacy
    // kiosk.fedFrom values resolve unchanged.
    minisubs: [{ id: 'source', name: 'Minisub 1' }],
    kiosks: [],   // [{id,name,fedFrom,loadClass,admdOverride,feederCable,feederLength,erfs:[]}]
    _kioskSeq: 1,
    _erfSeq: 1,
    _msSeq: 2,
    _loadSeq: 1,   // custom loads: kiosk.loads / minisub.loads rows [{id,name,loadType,kw,cableType,length}]
  },
  // reticResults (latest /api/analysis/admd response) is a RESULT_SLOTS accessor: saved with the project

  // Plan Markup workspace: geographic markup over an imported site/floor plan.
  // Geometry is stored in plan-image pixels; metres derived via scale.factor.
  // Background images live on the backend (referenced by integer id here), so
  // this object stays small enough to ride in the project JSON + revisions.
  // Initialized just after the AppState literal (needs PLAN_DEFAULT_LAYERS).
  planMarkup: null,

  // Earth grids of any shape (earthgrid.js) — [{id, name, soil, surface,
  // conductor, layout, rods, fences, extra_conductors, extra_rods, method,
  // limits, …}]; a bus uses one through its `earth_grid_id` prop.
  earthGrids: [],

  // Generate unique ID
  genId(prefix) {
    return `${prefix}_${this.nextId++}`;
  },

  // Synthetic load-terminal buses the backend inserts for a load wired behind
  // a cable/transformer with no busbar of its own (see loadflow.py
  // SYNTHETIC_BUS_PREFIX). They exist only in analysis results, not on the
  // diagram; the id encodes the load: `__term__<loadId>`.
  SYNTHETIC_BUS_PREFIX: '__term__',
  isSyntheticBus(id) {
    return typeof id === 'string' && id.startsWith(this.SYNTHETIC_BUS_PREFIX);
  },
  syntheticBusLoadId(id) {
    return this.isSyntheticBus(id) ? id.slice(this.SYNTHETIC_BUS_PREFIX.length) : null;
  },
  // Resolve the on-diagram component that a result bus id belongs to — the bus
  // itself, or (for a synthetic terminal) the load it hangs off — so a badge
  // has somewhere to anchor. Returns null if nothing on the active page matches.
  resultBusComponent(busId, pageComps = null) {
    const get = pageComps ? (id) => pageComps.get(id) : (id) => this.components.get(id);
    return get(busId) || (this.isSyntheticBus(busId) ? get(this.syntheticBusLoadId(busId)) : null) || null;
  },

  // ─── Reticulation helpers ───
  _defaultReticulation() {
    return {
      settings: {
        estimationMethod: 'Empirical', correctionMethod: 'AMEU',
        loadClass: 'urban1', admd: 4.04, riskZ: 1.28,
        maxRunVD: 5, maxFeederVD: 7,
        quickKiosks: 4, quickErven: 6,
        quickServiceCable: '', quickServiceLen: 60,
        quickFeederCable: '', quickFeederLen: 100, quickChain: true, quickMvCable: '',
        quickFeedFrom: 'source', networkDiversity: 1.0,
        lvConductor: '', mvConductor: '',   // project standard conductor ('Al' | 'Cu' | '' = any): listed first in cable pickers
      },
      minisubs: [{ id: 'source', name: 'Minisub 1' }],
      kiosks: [], _kioskSeq: 1, _erfSeq: 1, _msSeq: 2, _loadSeq: 1,
      streetLighting: this._defaultStreetLighting(),
    };
  },
  _restoreStreetLighting(sl) {
    const def = this._defaultStreetLighting();
    if (!sl || typeof sl !== 'object') return def;
    const circuits = Array.isArray(sl.circuits) ? sl.circuits.filter(c => c && c.id) : [];
    let maxC = 0, maxP = 0;
    for (const c of circuits) {
      if (!Array.isArray(c.poles)) c.poles = [];
      const mc = /^slc_(\d+)$/.exec(String(c.id)); if (mc) maxC = Math.max(maxC, +mc[1]);
      for (const p of c.poles) { const mp = /^slp_(\d+)$/.exec(String(p.id || '')); if (mp) maxP = Math.max(maxP, +mp[1]); }
    }
    return {
      settings: { ...def.settings, ...(sl.settings || {}) },
      circuits,
      _circSeq: Math.max(sl._circSeq || 1, maxC + 1),
      _poleSeq: Math.max(sl._poleSeq || 1, maxP + 1),
      // Road lighting designs + the photometry they use (js/roadlight.js).
      roadDesigns: Array.isArray(sl.roadDesigns) ? sl.roadDesigns.filter(d => d && d.id) : [],
      roadSections: Array.isArray(sl.roadSections) ? sl.roadSections.filter(x => x && /^rs_\d+$/.test(String(x.id)) && Array.isArray(x.strips)) : [],
      photometry: sl.photometry && typeof sl.photometry === 'object' ? sl.photometry : {},
      _rdSeq: this._maxSeq(sl.roadDesigns, /^rd_(\d+)$/, sl._rdSeq),
      _phSeq: this._maxSeq(Object.keys(sl.photometry || {}).map(id => ({ id })), /^ph_(\d+)$/, sl._phSeq),
      roadPlan: this._restoreRoadPlan(sl.roadPlan),
    };
  },
  _restoreRoadPlan(rp) {
    const def = this._defaultRoadPlan();
    if (!rp || typeof rp !== 'object') return def;
    // ids end up in markup attributes — keep only well-formed ones
    const roads = Array.isArray(rp.roads) ? rp.roads.filter(r => r && /^rpr_\d+$/.test(String(r.id))) : [];
    for (const r of roads) if (Array.isArray(r.poles)) r.poles = r.poles.filter(p => p && /^rpp_\d+$/.test(String(p.id)));
    // ids are '<prefix>_<n>' from one counter (roads 'rpr', poles 'rpp')
    let max = 0;
    for (const r of roads) {
      if (!Array.isArray(r.poles)) r.poles = [];
      for (const x of [r, ...r.poles]) { const m = /_(\d+)$/.exec(String(x.id)); if (m) max = Math.max(max, +m[1]); }
    }
    return {
      roads,
      junctionCls: rp.junctionCls && typeof rp.junctionCls === 'object' ? rp.junctionCls : {},
      bg: rp.bg && Array.isArray(rp.bg.ents) ? {
        ...rp.bg,
        layers: (Array.isArray(rp.bg.layers) ? rp.bg.layers : []).map(l => ({ name: String(l && l.name), color: String((l && l.color) || '#8a8f98'), hidden: !!(l && l.hidden) })),
        ents: rp.bg.ents.map(e => ({ l: String(e && e.l), p: (Array.isArray(e && e.p) ? e.p : []).map(Number).filter(isFinite), c: e && e.c ? 1 : 0 })),
      } : null,
      settings: rp.settings && typeof rp.settings === 'object' ? rp.settings : {},
      scene: this._restoreRoadScene(rp.scene),
      _seq: Math.max(rp._seq || 1, max + 1, this._maxSeq([].concat(...['objects', 'surfaces', 'points'].map(k => (rp.scene && Array.isArray(rp.scene[k]) ? rp.scene[k] : []))), /^rp[osq]_(\d+)$/, 1)),
    };
  },
  // The road plan's 3D objects (js/road3d.js): ids end up in markup attributes,
  // numbers are numbers.
  _restoreRoadScene(sc) {
    if (!sc || typeof sc !== 'object') return undefined;
    const num = (o, keys) => { for (const k of keys) if (o[k] !== undefined) o[k] = Number(o[k]) || 0; return o; };
    const keep = (list, re, keys) => (Array.isArray(list) ? list : []).filter(o => o && re.test(String(o.id)))
      .map(o => num(Object.assign({}, o, { name: String(o.name || '') }), keys));
    return {
      objects: keep(sc.objects, /^rpo_\d+$/, ['x', 'y', 'w', 'd', 'h', 'z', 'rot', 'crownR', 'crownBase', 'trunk', 'opacity']),
      surfaces: keep(sc.surfaces, /^rps_\d+$/, ['x', 'y', 'w', 'rot', 'z0', 'z1', 'target']),
      points: keep(sc.points, /^rpq_\d+$/, ['x', 'y', 'z', 'dir', 'target']),
    };
  },
  _maxSeq(list, re, stored) {
    let max = 0;
    for (const x of Array.isArray(list) ? list : []) { const m = re.exec(String(x && x.id)); if (m) max = Math.max(max, +m[1]); }
    return Math.max(stored || 1, max + 1);
  },
  // Street lighting circuits (js/streetlight.js), kept inside the reticulation.
  _defaultStreetLighting() {
    return {
      settings: {
        vdLimitPct: 5,          // volt drop from the source kiosk / minisub
        cumVdLimitPct: 10,      // supply drop at the source + circuit drop
        snakingPct: 3, loopInM: 2,
        system: '3ph', luminaireId: 'led70', protection: 'B10', spacingM: 35, cable: '',
      },
      circuits: [],             // [{id, name, source:{kind,id}, system, …, poles:[{id,name,parent,…}]}]
      _circSeq: 1, _poleSeq: 1,
      roadDesigns: [],          // lighting designs on a road cross-section (js/roadlight.js)
      roadSections: [],         // the project's road sections: strips + services, shared by lighting designs, roads and Auto layout (js/roadsections.js)
      photometry: {},           // id → canonical Type C web (IES / LDT / generic)
      _rdSeq: 1, _phSeq: 1,
      roadPlan: this._defaultRoadPlan(),   // roads of any shape + their poles (js/roadplan.js)
    };
  },
  _defaultRoadPlan() {
    return { roads: [], junctionCls: {}, bg: null, settings: {}, _seq: 1 };
  },

  reticGenKioskId() {
    return `kiosk_${this.reticulation._kioskSeq++}`;
  },

  reticGenErfId() {
    return `erf_${this.reticulation._erfSeq++}`;
  },

  reticGenLoadId() {
    return `rload_${this.reticulation._loadSeq++}`;
  },

  reticGenMinisubId() {
    return `minisub_${this.reticulation._msSeq++}`;
  },

  // ─── Plan Markup helpers ───

  // The per-floor drawing collections. Each floor owns its own copy of these;
  // the active floor's copies are mirrored onto planMarkup.<key> as the live
  // working set the engine + tools read/write directly (see switchFloor).
  _PLAN_FLOOR_KEYS: ['plans', 'scale', 'cropBox', 'workArea', 'dxfs', 'elements', 'routes',
    'trenches', 'crossings', 'rooms', 'texts', 'measurements', 'walls', 'wallNodes', 'fireZones'],

  // A fresh, empty per-floor data bundle.
  _newPlanFloorData() {
    return {
      plans: [],          // background images: {id,name,imageId,sourcePdfId,pdfPage,
                          //   pdfPages,imgW,imgH,opacity,visible,offX,offY,rotation,scaleAdj}
      scale: null,        // {p1,p2,realDist,pxDist,factor}  factor = metres per pixel
      cropBox: null,      // {x,y,w,h}
      workArea: null,     // {points:[{x,y}…]} world polygon: detection / layout / take-off ignore the drawing outside it (PlanWorkArea)
      dxfs: [],           // imported DXF drawings (several per floor, e.g.
                          //   architectural + services): {id,imageId,name,count,
                          //   unitM,origin,bbox,k,offX,offY,rotation,scaleAdj,
                          //   hidden,opacity,colorMode,layers,converted} — the
                          //   parsed drawing lives in the plan-image store, so
                          //   only this descriptor is in the project

      elements: [],       // {id,type,x,y,rotation,name,reticId,props}
      routes: [],         // {id,type,fromId,toId,points:[{x,y,snappedTo}],cableType,curved,props}
      trenches: [],       // {id,name,excType,points:[{x,y}],widthOverride,depthOverride}
      crossings: [],      // {id,name,size,p1,p2}
      rooms: [],          // {id,name,points:[{x,y}],color}  (closed polygon zones)
      texts: [],          // {id,x,y,text,fontSize,color}
      measurements: [],   // {id,points:[{x,y}]}
      walls: [],          // {id,a,b,t,fin,kind}  wall centrelines between two wallNodes (plan-walls.js); t / fin in metres
      wallNodes: [],      // {id,x,y}  wall corners and junctions
      fireZones: [],      // {id,name,points:[{x,y}],color}  user-drawn fire zones (plan-firezones.js); fire devices take the name of the zone holding them
    };
  },

  // A named floor sheet. `level` is the storey index (Ground = 0, up positive,
  // basements negative); `height` is its floor-to-floor height in metres, used
  // for vertical riser cable runs. `data` holds this floor's drawing.
  _newPlanFloor(name, level, height) {
    return {
      id: this.planGenId('pmfloor'),
      name: name || 'Ground',
      level: level == null ? 0 : level,
      height: height == null ? 3.5 : height,
      data: this._newPlanFloorData(),
    };
  },

  _defaultPlanMarkup() {
    const layers = (typeof PLAN_DEFAULT_LAYERS !== 'undefined')
      ? PLAN_DEFAULT_LAYERS.map(l => ({ ...l }))
      : [];
    const pm = {
      version: 2,
      floors: [],         // [{id,name,level,height,data:{…per-floor collections}}]
      activeFloorId: null,
      layers,             // discipline layers (filter by entity type) — shared
      activeLayerId: null,
      layersVersion: 5,   // 5 = the Custom Loads layer holds erven (a service cable ends on one); 2 = the Custom Loads layer exists; 3 = the LV layer holds custom loads; 4 = the Custom Loads layer holds every load type (older projects get both added on load)
      loadTypes: (typeof PLAN_DEFAULT_LOAD_TYPES !== 'undefined') ? JSON.parse(JSON.stringify(PLAN_DEFAULT_LOAD_TYPES)) : [],  // custom load types (plan-loads.js) — shared
      styles: {},         // sparse overrides merged over PLAN_DEFS defaults — shared
      settings: {
        domain: 'retic', gridSize: 0.5,
        snapGrid: true, snapEl: true, snapVtx: true, snapRoute: true, snapDxf: true, snapRoof: true,
        routeLabels: 'all',   // route length labels: 'all' | 'selected' | 'none'
        layerOthers: 'ghost',   // other layers while one is shown: 'ghost' (faded) | 'hide'
        showGrid: true, greyBg: false, invertBg: false, slPoleKVA: 0.15,
        floorHeight: 3.5,   // default storey height (m) for new floors
        riserFactor: 1.1,   // vertical-run slack multiplier (bends/terminations)
        // Legacy flat BOQ rates, superseded by AppState.rateLibrary (rates.js);
        // kept so older projects load unchanged. Nothing reads them now.
        rates: { cablePerM: 0, equipUnit: 0, trenchPerM: 0, wasteFactorPct: 5 },
      },
      _seq: 1,            // single counter for all pm* ids
      nameCounters: {},   // per-type auto-name numbering {kiosk:4, pole:12, ...}
    };
    // Seed the Ground floor (mint its id from pm._seq directly — planGenId reads
    // this.planMarkup, which isn't this object yet).
    const gf = { id: `pmfloor_${pm._seq++}`, name: 'Ground', level: 0, height: 3.5, data: this._newPlanFloorData() };
    pm.floors = [gf];
    pm.activeFloorId = gf.id;
    // Mirror the active floor's (empty) collections onto the live working set.
    for (const k of this._PLAN_FLOOR_KEYS) pm[k] = gf.data[k];
    return pm;
  },

  // Mint a plan-markup id. All prefixes start with "pm" so they can never
  // collide with SLD ids (<type>_<n>) or reticulation ids (kiosk_/erf_/minisub_).
  planGenId(prefix) {
    return `${prefix}_${this.planMarkup._seq++}`;
  },

  // ─── Floor sheets ───
  // The active floor's collections live on planMarkup.<key> directly (the live
  // working set). switchFloor() stashes those back into the outgoing floor's
  // `data` and hydrates the incoming floor's — so the engine/tools keep reading
  // planMarkup.elements etc. unaware of which floor is showing.

  planActiveFloor() {
    const p = this.planMarkup;
    if (!p || !Array.isArray(p.floors)) return null;
    return p.floors.find(f => f.id === p.activeFloorId) || p.floors[0] || null;
  },

  // Copy the live working collections back into the active floor's `data`, so
  // `data` is authoritative before serialising or reading across all floors.
  _stashActiveFloor() {
    const p = this.planMarkup;
    const fl = this.planActiveFloor();
    if (!fl) return;
    fl.data = fl.data || {};
    for (const k of this._PLAN_FLOOR_KEYS) fl.data[k] = p[k];
  },

  // Make `id` the active floor, mirroring its data onto the live working set.
  switchFloor(id) {
    const p = this.planMarkup;
    if (!p) return false;
    const target = p.floors.find(f => f.id === id);
    if (!target || target.id === p.activeFloorId) return false;
    this._stashActiveFloor();
    p.activeFloorId = target.id;
    target.data = target.data || this._newPlanFloorData();
    for (const k of this._PLAN_FLOOR_KEYS) {
      if (target.data[k] === undefined) target.data[k] = this._newPlanFloorData()[k];
      p[k] = target.data[k];
    }
    return true;
  },

  // Add a new floor above the highest existing level; returns it (not switched).
  addPlanFloor(name) {
    const p = this.planMarkup;
    const maxLevel = p.floors.reduce((m, f) => Math.max(m, f.level || 0), -Infinity);
    const level = isFinite(maxLevel) ? maxLevel + 1 : 0;
    const h = (p.settings && p.settings.floorHeight) || 3.5;
    const fl = this._newPlanFloor(name || `Floor ${level}`, level, h);
    p.floors.push(fl);
    return fl;
  },

  // Remove a floor (never the last one). If it was active, switches to a
  // neighbour first. Its background images are dropped from the project.
  removePlanFloor(id) {
    const p = this.planMarkup;
    if (!p || p.floors.length <= 1) return false;
    const idx = p.floors.findIndex(f => f.id === id);
    if (idx < 0) return false;
    if (p.activeFloorId === id) {
      const neighbour = p.floors[idx + 1] || p.floors[idx - 1];
      this.switchFloor(neighbour.id);
    } else {
      this._stashActiveFloor();
    }
    p.floors.splice(idx, 1);
    return true;
  },

  // Re-point the live working keys at the active floor's data refs. Call after
  // wholesale replacing planMarkup (e.g. undo restore via JSON.parse) so the
  // mirror + floor.data share array refs again and scalars are consistent.
  _hydrateActiveFloor() {
    const p = this.planMarkup;
    const fl = this.planActiveFloor();
    if (!fl) return;
    fl.data = fl.data || this._newPlanFloorData();
    for (const k of this._PLAN_FLOOR_KEYS) {
      if (fl.data[k] === undefined) fl.data[k] = this._newPlanFloorData()[k];
      p[k] = fl.data[k];
    }
  },

  // All floors with their `data` current (active floor stashed first). Use for
  // whole-building reads (SLD sync, schedules, BOQ, DXF, drawing register).
  planFloors() {
    this._stashActiveFloor();
    return (this.planMarkup && this.planMarkup.floors) || [];
  },

  // Flatten one per-floor collection across every floor. Returns the real
  // object refs (active-floor items alias planMarkup.<key>), so callers may
  // mutate in place; no transient keys are added.
  _planAllOf(key) {
    const out = [];
    for (const fl of this.planFloors()) {
      const arr = (fl.data && fl.data[key]) || [];
      for (const it of arr) out.push(it);
    }
    return out;
  },
  // Board way ids ('w<n>') are minted from planMarkup._seq, but the load-time
  // _seq repair only scans '_<n>' plan ids — so a reloaded project reissued
  // ids its schedules already used, and ways ended up sharing an id (within a
  // board as well as across boards). Lift _seq past every way id, and re-mint
  // a repeat inside one board, moving the plan devices tagged to that way
  // (same board, same way number) onto the new id.
  _repairWayIds() {
    const pm = this.planMarkup;
    const boards = [...this.components.values()]
      .filter(c => c.type === 'distribution_board' && Array.isArray(c.props && c.props.circuits));
    let maxSeq = 0;
    for (const b of boards) {
      for (const w of b.props.circuits) {
        const m = /^w(\d+)$/.exec(String((w && w.id) || ''));
        if (m) maxSeq = Math.max(maxSeq, +m[1]);
      }
    }
    pm._seq = Math.max(pm._seq || 1, maxSeq + 1);
    let planEls = null;
    for (const b of boards) {
      const seen = new Set();
      for (const w of b.props.circuits) {
        if (!w || !w.id) continue;
        if (!seen.has(w.id)) { seen.add(w.id); continue; }
        const old = w.id;
        w.id = 'w' + (pm._seq++);
        seen.add(w.id);
        if (!planEls) planEls = this.planAllElements();
        const dbEls = new Set(planEls.filter(e => e.type === 'bd_db' && e.sldId === b.id).map(e => e.id));
        for (const el of planEls) {
          const p = el.props || {};
          if (dbEls.has(p.circuitDbId) && p.circuitWid === old && String(p.circuitNo) === String(w.way)) p.circuitWid = w.id;
        }
      }
    }
  },

  planAllElements() { return this._planAllOf('elements'); },
  planAllRoutes() { return this._planAllOf('routes'); },
  planAllPlans() { return this._planAllOf('plans'); },

  // Vertical cable run (metres) between two storey levels, through the riser
  // shaft: the floor-to-floor heights spanned, inflated by the riser factor for
  // bends/terminations. Mirrors Distribution Designer's riser breakdown.
  // Drawn length of a plan route in plan pixels. A curved route is a
  // Catmull-Rom spline (same control points as PlanEngine._pathPoly), so it is
  // measured by sampling the spline — summing the chords understates it.
  planRoutePx(r) {
    const pts = (r && r.points) || [];
    if (pts.length < 2) return 0;
    if (!r.curved || pts.length < 3) {
      let px = 0;
      for (let i = 1; i < pts.length; i++) px += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
      return px;
    }
    const N = 16;
    let px = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i - 1] || pts[i], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] || p2;
      const c1x = p1.x + (p2.x - p0.x) / 6, c1y = p1.y + (p2.y - p0.y) / 6;
      const c2x = p2.x - (p3.x - p1.x) / 6, c2y = p2.y - (p3.y - p1.y) / 6;
      let px0 = p1.x, py0 = p1.y;
      for (let k = 1; k <= N; k++) {
        const t = k / N, u = 1 - t;
        const x = u * u * u * p1.x + 3 * u * u * t * c1x + 3 * u * t * t * c2x + t * t * t * p2.x;
        const y = u * u * u * p1.y + 3 * u * u * t * c1y + 3 * u * t * t * c2y + t * t * t * p2.y;
        px += Math.hypot(x - px0, y - py0); px0 = x; py0 = y;
      }
    }
    return px;
  },

  planVerticalRunM(levelA, levelB) {
    const p = this.planMarkup;
    const lo = Math.min(levelA, levelB), hi = Math.max(levelA, levelB);
    if (lo === hi) return 0;
    let sum = 0;
    for (const f of (p.floors || [])) {
      // A floor's `height` is its floor-to-next height, so count [lo, hi).
      if ((f.level || 0) >= lo && (f.level || 0) < hi) sum += (f.height || 0);
    }
    const rf = (p.settings && p.settings.riserFactor) || 1;
    return +(sum * rf).toFixed(3);
  },

  // Risers on other floors sharing this riser's (case-insensitive) name form one
  // vertical shaft — DD's convention. Returns the shaft's floors sorted by level
  // as [{floor, riser}] (excluding none; includes the given riser's floor).
  planRiserShaft(name) {
    const key = String(name || '').trim().toLowerCase();
    if (!key) return [];
    const out = [];
    for (const fl of this.planFloors()) {
      for (const e of (fl.data.elements || [])) {
        if (e.type === 'bd_riser' && String(e.name || '').trim().toLowerCase() === key) {
          out.push({ floor: fl, riser: e });
          break;
        }
      }
    }
    return out.sort((a, b) => (a.floor.level || 0) - (b.floor.level || 0));
  },

  // Map every element/route id → the floor object it lives on (across floors).
  planEntityFloorMap() {
    const m = new Map();
    for (const fl of this.planFloors()) {
      for (const e of (fl.data.elements || [])) m.set(e.id, fl);
      for (const r of (fl.data.routes || [])) m.set(r.id, fl);
    }
    return m;
  },

  // A floor's DXF list. Projects saved before multi-DXF carried one
  // `dxfUnderlay` {imageId,name,count,bbox,scale,offX,offY,hidden} placing
  // absolute DXF coords at (x-minX)·scale, (maxY-y)·scale; fold that into the
  // general placement world = off + (X·k, −Y·k) with k = scale.
  _planDxfsFrom(d) {
    if (Array.isArray(d.dxfs)) return d.dxfs;
    const u = d.dxfUnderlay;
    if (!u || !u.bbox) return [];
    const k = u.scale || 1;
    return [{
      id: this.planGenId('pmdxf'), imageId: u.imageId == null ? null : u.imageId,
      name: u.name || 'DXF', count: u.count || 0, unitM: null, origin: [0, 0],
      bbox: [u.bbox.minX, u.bbox.minY, u.bbox.maxX, u.bbox.maxY], k,
      offX: (u.offX || 0) - u.bbox.minX * k, offY: (u.offY || 0) + u.bbox.maxY * k,
      rotation: 0, scaleAdj: 1, hidden: !!u.hidden, opacity: 1, colorMode: 'mono',
      layers: {}, converted: [],
    }];
  },

  // Persistable form of planMarkup: floors[] are the single source of truth for
  // the per-floor collections, so stash the active floor and drop the live
  // top-level mirror keys (they'd otherwise duplicate floors[active].data).
  _planMarkupToJSON() {
    this._stashActiveFloor();
    const p = this.planMarkup;
    const out = {};
    for (const k of Object.keys(p)) {
      if (this._PLAN_FLOOR_KEYS.includes(k)) continue;   // mirror of active floor
      out[k] = p[k];
    }
    return out;
  },

  // True when the module holds nothing worth persisting — keeps toJSON() from
  // adding a planMarkup key to projects that never used the workspace.
  _planMarkupIsEmpty() {
    const p = this.planMarkup;
    if (!p) return true;
    this._stashActiveFloor();
    const floors = p.floors || [];
    // A lone empty floor with no scale is "unused".
    if (floors.length > 1) return false;
    const d = (floors[0] && floors[0].data) || {};
    return !((d.plans || []).length) && !((d.elements || []).length) && !((d.routes || []).length) &&
      !((d.trenches || []).length) && !((d.crossings || []).length) && !((d.texts || []).length) &&
      !((d.measurements || []).length) && !((d.rooms || []).length) && !((d.walls || []).length) && !d.scale &&
      // An imported DXF is on its own worth persisting — it's a real import
      // the user is about to draw on top of, not an empty workspace.
      !((d.dxfs || []).length);
  },

  // Add component
  addComponent(type, x, y) {
    const def = COMPONENT_DEFS[type];
    if (!def) return null;
    const id = this.genId(type);
    const comp = {
      id,
      type,
      x: snapToGrid(x),
      y: snapToGrid(y),
      rotation: 0,
      pageId: this.activePageId,
      // Deep-clone so nested props (e.g. distribution_board `circuits`, `el_ratings`)
      // are not shared by reference across components or with the global default.
      props: structuredClone(def.defaults),
    };
    // Auto-increment names
    const count = [...this.components.values()].filter(c => c.type === type).length;
    comp.props.name = `${def.defaults.name}${count > 0 ? count + 1 : ''}`;
    this.components.set(id, comp);
    this.dirty = true;
    if (typeof UndoManager !== 'undefined') UndoManager.snapshot();
    return comp;
  },

  // Remove component
  removeComponent(id) {
    // A linked part deleted by the user (not by the sync pass): the Building
    // sync carries the deletion to the floor plan (Sync.markDeleted).
    if (typeof Sync !== 'undefined' && Sync.markDeleted) Sync.markDeleted('sld', id);
    // Remove connected wires
    for (const [wid, w] of this.wires) {
      if (w.fromComponent === id || w.toComponent === id) {
        this.wires.delete(wid);
      }
    }
    // Drop off-page links that pointed at the removed connector
    for (const c of this.components.values()) {
      if (c.type === 'offpage_connector' && c.props && c.props.linked_to === id) c.props.linked_to = '';
    }
    this.components.delete(id);
    this.selectedIds.delete(id);
    this.dirty = true;
  },

  // Add wire
  addWire(fromComp, fromPort, toComp, toPort, skipSnapshot = false) {
    const id = this.genId('wire');
    const wire = {
      id,
      fromComponent: fromComp,
      fromPort: fromPort,
      toComponent: toComp,
      toPort: toPort,
    };
    this.wires.set(id, wire);
    this.dirty = true;
    if (!skipSnapshot && typeof UndoManager !== 'undefined') UndoManager.snapshot();
    return wire;
  },

  // Remove wire
  removeWire(id) {
    this.wires.delete(id);
    this.selectedIds.delete(id);
    this.dirty = true;
  },

  // Clear selection
  clearSelection() {
    this.selectedIds.clear();
  },

  // Select single
  select(id) {
    this.selectedIds.clear();
    this.selectedIds.add(id);
  },

  // Toggle selection
  toggleSelect(id) {
    if (this.selectedIds.has(id)) {
      this.selectedIds.delete(id);
    } else {
      this.selectedIds.add(id);
    }
  },

  // Delete selected
  deleteSelected() {
    let removed = 0;
    for (const id of this.selectedIds) {
      if (this.components.has(id)) {
        this.removeComponent(id);
        removed++;
      } else if (this.wires.has(id)) {
        this.removeWire(id);
        removed++;
      }
    }
    this.selectedIds.clear();
    if (removed === 0) return; // nothing mutated — keep results and history
    this.invalidateResults();
    if (typeof UndoManager !== 'undefined') UndoManager.snapshot();
  },

  // Copy selected components and their connecting wires to clipboard
  copySelected() {
    if (this.selectedIds.size === 0) return;
    const comps = [];
    const compIds = new Set();
    for (const id of this.selectedIds) {
      const comp = this.components.get(id);
      if (comp) {
        comps.push(JSON.parse(JSON.stringify(comp)));
        compIds.add(id);
      }
    }
    // Copy wires that connect two selected components
    const wires = [];
    for (const [wid, wire] of this.wires) {
      if (compIds.has(wire.fromComponent) && compIds.has(wire.toComponent)) {
        wires.push(JSON.parse(JSON.stringify(wire)));
      }
    }
    this.clipboard = { components: comps, wires };
  },

  // Generate a unique "Name copy" / "Name copy 2" / ... name for pasted components
  _uniqueCopyName(name, taken) {
    const base = String(name || 'Component').replace(/ copy( \d+)?$/, '');
    let candidate = `${base} copy`;
    let n = 2;
    while (taken.has(candidate)) {
      candidate = `${base} copy ${n++}`;
    }
    taken.add(candidate);
    return candidate;
  },

  // Paste clipboard contents with an offset.
  // Optional `target` ({x, y} world point, e.g. the context-menu cursor):
  // the pasted selection's centroid is shifted onto it BEFORE the undo
  // snapshot below, so undo/redo restore the final positions. Without a
  // target (Ctrl+V / Ctrl+D) behaviour is unchanged: a fixed +40px offset.
  pasteClipboard(target = null) {
    if (!this.clipboard || this.clipboard.components.length === 0) return;
    const offset = 40; // paste offset in world coords
    const idMap = new Map(); // old id -> new id
    this.clearSelection();
    // Existing names, for unique copy-name generation
    const takenNames = new Set([...this.components.values()].map(c => c.props?.name));
    // Paste components
    for (const comp of this.clipboard.components) {
      const newId = this.genId(comp.type);
      idMap.set(comp.id, newId);
      const newComp = {
        ...comp,
        id: newId,
        x: comp.x + offset,
        y: comp.y + offset,
        pageId: this.activePageId,
        // Deep-clone so a pasted component's nested props (e.g. distribution_board
        // `circuits`) are independent of the clipboard and of sibling pastes.
        props: { ...structuredClone(comp.props), name: this._uniqueCopyName(comp.props.name, takenNames) },
      };
      this.components.set(newId, newComp);
      this.selectedIds.add(newId);
    }
    // Paste wires with remapped IDs (skip per-wire snapshots; one is taken below)
    for (const wire of this.clipboard.wires) {
      const newFrom = idMap.get(wire.fromComponent);
      const newTo = idMap.get(wire.toComponent);
      if (newFrom && newTo) {
        this.addWire(newFrom, wire.fromPort, newTo, wire.toPort, true);
      }
    }
    // Shift the pasted selection so its centroid lands at the target point
    // (grid-snapped delta). Must happen before the snapshot below.
    if (target) {
      const pasted = [...this.selectedIds]
        .map(id => this.components.get(id)).filter(Boolean);
      if (pasted.length > 0) {
        const cx = pasted.reduce((s, c) => s + c.x, 0) / pasted.length;
        const cy = pasted.reduce((s, c) => s + c.y, 0) / pasted.length;
        const dx = snapToGrid(target.x - cx);
        const dy = snapToGrid(target.y - cy);
        for (const c of pasted) { c.x += dx; c.y += dy; }
      }
    }
    this.dirty = true;
    this.invalidateResults();
    if (typeof UndoManager !== 'undefined') UndoManager.snapshot();
  },

  // Save current network configuration as a scenario
  saveScenario(name, description = '', applies = null) {
    const id = `case_${Math.max(this._scenarioNextId++, Cases.nextNumber(this.cases))}`;
    const scenario = {
      id,
      name,
      description,
      timestamp: new Date().toISOString(),
      components: JSON.parse(JSON.stringify([...this.components.values()])),
      wires: JSON.parse(JSON.stringify([...this.wires.values()])),
      nextId: this.nextId,
      // Groups and pages belong to the snapshot too — restoring components
      // without them desyncs comp.groupId / comp.pageId references. Legacy
      // scenarios without these fields get reconciled on load instead.
      groups: [...this.groups.values()].map(g => ({ ...g, memberIds: [...g.memberIds] })),
      pages: JSON.parse(JSON.stringify(this.pages)),
      activePageId: this.activePageId,
      // What loading this scenario applies (snapshot always stores everything;
      // names are never applied). Missing/legacy → all true.
      applies: applies || { ...Cases.DEFAULT_APPLIES },
    };
    this.scenarios.push(scenario);
    this.dirty = true;
    return scenario;
  },

  // Load a scenario. What it applies is controlled by the scenario's saved
  // `applies` flags (switching / settings / layout — legacy scenarios apply
  // all). Device NAMES are never applied: renames made after a scenario was
  // saved always survive loading it.
  //
  // All flags ticked → full snapshot restore (components/wires added or
  // removed since the save are restored/removed too). Any flag unticked →
  // overlay mode: the selected categories are applied onto the CURRENT
  // network, matched by component id; topology is left untouched.
  loadScenario(scenarioId) {
    const scenario = this.scenarios.find(s => s.id === scenarioId);
    if (!scenario) return false;
    const applies = scenario.applies || { switching: true, settings: true, layout: true };
    const full = applies.switching && applies.settings && applies.layout;
    const SWITCHING_TYPES = new Set(['cb', 'switch', 'changeover']);

    this.selectedIds.clear();
    this.faultResults = null;
    this.faultResultsMin = null;
    this.faultedBusId = null;
    this.loadFlowResults = null;
    this.unbalancedLoadFlowResults = null;
    this.arcFlashResults = null;
    this.dcLoadFlowResults = null;
    this.dcShortCircuitResults = null;

    if (full) {
      // Full restore, preserving current device names by id
      const currentNames = new Map();
      for (const [id, c] of this.components) {
        if (c.props && c.props.name != null) currentNames.set(id, c.props.name);
      }
      this.components.clear();
      this.wires.clear();
      for (const c of scenario.components) {
        const copy = JSON.parse(JSON.stringify(c));
        if (currentNames.has(c.id)) copy.props.name = currentNames.get(c.id);
        this.components.set(c.id, copy);
      }
      for (const w of scenario.wires) {
        this.wires.set(w.id, JSON.parse(JSON.stringify(w)));
      }
      this.nextId = scenario.nextId;
      // Restore groups/pages when the snapshot carries them (newer scenarios);
      // legacy snapshots keep the current groups/pages and rely on the
      // reconciliation below to drop anything that no longer lines up.
      if (Array.isArray(scenario.groups)) {
        this.groups.clear();
        for (const g of scenario.groups) {
          const copy = JSON.parse(JSON.stringify(g));
          this.groups.set(g.id, { ...copy, memberIds: new Set(copy.memberIds) });
        }
        this._groupNextId = Math.max(this._groupNextId,
          ...scenario.groups.map(g => (parseInt(String(g.id).replace('group_', '')) || 0) + 1));
      }
      if (Array.isArray(scenario.pages) && scenario.pages.length > 0) {
        this.pages = JSON.parse(JSON.stringify(scenario.pages));
        this.activePageId = this.pages.some(p => p.id === scenario.activePageId)
          ? scenario.activePageId
          : this.pages[0].id;
        this._pageNextId = Math.max(this._pageNextId,
          ...this.pages.map(p => (parseInt(String(p.id).replace('page_', '')) || 0) + 1));
      }
      // A full snapshot can resurrect stale groupId/pageId references
      // (groups deleted since the save, pages added since, …) — reconcile.
      this._reconcileGroupsAndPages();
    } else {
      // Overlay: apply selected categories to matching current components
      for (const snap of scenario.components) {
        const cur = this.components.get(snap.id);
        if (!cur) continue;
        if (applies.layout) {
          cur.x = snap.x;
          cur.y = snap.y;
          cur.rotation = snap.rotation || 0;
        }
        if (!snap.props) continue;
        const isSwitchgear = SWITCHING_TYPES.has(cur.type);
        for (const [k, v] of Object.entries(snap.props)) {
          if (k === 'name') continue;                       // identity: never applied
          if (k === 'state' && isSwitchgear) {
            if (applies.switching) cur.props[k] = JSON.parse(JSON.stringify(v));
            continue;
          }
          if (k === 'busWidth') {
            if (applies.layout) cur.props[k] = v;
            continue;
          }
          if (applies.settings) cur.props[k] = JSON.parse(JSON.stringify(v));
        }
      }
    }
    this.dirty = true;
    return true;
  },

  // Reconcile group and page references after a full-snapshot restore:
  //  - drop group memberIds that reference missing components;
  //  - delete groups left with <2 members (createGroup requires ≥2) and
  //    untag any surviving member;
  //  - strip comp.groupId when the group no longer exists;
  //  - remap comp.pageId (and activePageId) referencing a nonexistent page
  //    to the active/first page so components can't become unreachable.
  _reconcileGroupsAndPages() {
    for (const [gid, group] of [...this.groups]) {
      for (const cid of [...group.memberIds]) {
        if (!this.components.has(cid)) group.memberIds.delete(cid);
      }
      if (group.memberIds.size < 2) {
        for (const cid of group.memberIds) {
          const comp = this.components.get(cid);
          if (comp) delete comp.groupId;
        }
        this.groups.delete(gid);
      }
    }
    const pageIds = new Set(this.pages.map(p => p.id));
    if (!pageIds.has(this.activePageId)) this.activePageId = this.pages[0].id;
    for (const comp of this.components.values()) {
      if (comp.groupId && !this.groups.has(comp.groupId)) delete comp.groupId;
      // Components without pageId belong to page_1 (legacy convention)
      if (!pageIds.has(comp.pageId || 'page_1')) comp.pageId = this.activePageId;
    }
  },

  // Update scenario description
  updateScenario(scenarioId, name, description) {
    const scenario = this.scenarios.find(s => s.id === scenarioId);
    if (!scenario) return false;
    if (name != null) scenario.name = name;
    if (description != null) scenario.description = description;
    this.dirty = true;
    return true;
  },

  // Delete a scenario
  deleteScenario(scenarioId) {
    const idx = this.scenarios.findIndex(s => s.id === scenarioId);
    if (idx === -1) return false;
    this.scenarios.splice(idx, 1);
    this.dirty = true;
    return true;
  },

  // Apply a Load Flow Study case snapshot onto the live network — a full
  // restore of topology + attributes (mirrors loadScenario's full branch),
  // preserving current device names by id. Used by the Study Manager's
  // "Apply to network". loadFlowMethod is a per-run choice, not a live field,
  // so it is not applied here; baseMVA is.
  applyLoadFlowCase(caseObj) {
    if (!caseObj || !Array.isArray(caseObj.components)) return false;
    this.selectedIds.clear();
    this.clearResults();
    const currentNames = new Map();
    for (const [id, c] of this.components) {
      if (c.props && c.props.name != null) currentNames.set(id, c.props.name);
    }
    this.components.clear();
    this.wires.clear();
    for (const c of caseObj.components) {
      const copy = JSON.parse(JSON.stringify(c));
      if (currentNames.has(c.id)) copy.props.name = currentNames.get(c.id);
      this.components.set(c.id, copy);
    }
    for (const w of (caseObj.wires || [])) {
      this.wires.set(w.id, JSON.parse(JSON.stringify(w)));
    }
    if (Number.isFinite(caseObj.nextId)) {
      this.nextId = caseObj.nextId;
    } else {
      let maxN = 0;
      for (const id of this.components.keys()) {
        const m = /(\d+)$/.exec(id);
        if (m) maxN = Math.max(maxN, parseInt(m[1], 10));
      }
      this.nextId = Math.max(this.nextId, maxN + 1);
    }
    if (caseObj.baseMVA != null) this.baseMVA = caseObj.baseMVA;
    this._reconcileGroupsAndPages();
    this.dirty = true;
    return true;
  },

  // ── Component Grouping ──

  createGroup(name) {
    const selectedComps = [...this.selectedIds].filter(id => this.components.has(id));
    if (selectedComps.length < 2) return null;
    const id = `group_${this._groupNextId++}`;
    const group = { id, name: name || `Group ${this._groupNextId - 1}`, memberIds: new Set(selectedComps), collapsed: false };
    this.groups.set(id, group);
    // Tag components with groupId
    for (const cid of selectedComps) {
      const comp = this.components.get(cid);
      if (comp) comp.groupId = id;
    }
    this.dirty = true;
    if (typeof UndoManager !== 'undefined') UndoManager.snapshot();
    return group;
  },

  ungroupSelected() {
    const groupIds = new Set();
    for (const id of this.selectedIds) {
      const comp = this.components.get(id);
      if (comp?.groupId) groupIds.add(comp.groupId);
    }
    for (const gid of groupIds) {
      const group = this.groups.get(gid);
      if (!group) continue;
      for (const cid of group.memberIds) {
        const comp = this.components.get(cid);
        if (comp) delete comp.groupId;
      }
      this.groups.delete(gid);
    }
    this.dirty = true;
    if (typeof UndoManager !== 'undefined') UndoManager.snapshot();
  },

  getGroupBounds(groupId) {
    const group = this.groups.get(groupId);
    if (!group) return null;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const cid of group.memberIds) {
      const comp = this.components.get(cid);
      if (!comp) continue;
      const def = COMPONENT_DEFS[comp.type];
      const hw = (def?.width || 60) / 2;
      const hh = (def?.height || 60) / 2;
      minX = Math.min(minX, comp.x - hw);
      minY = Math.min(minY, comp.y - hh);
      maxX = Math.max(maxX, comp.x + hw);
      maxY = Math.max(maxY, comp.y + hh);
    }
    // Every member missing (e.g. stale group after a snapshot restore):
    // never emit an Infinity rect — callers treat null as "nothing to draw".
    if (!isFinite(minX)) return null;
    return { x: minX - 10, y: minY - 10, w: maxX - minX + 20, h: maxY - minY + 20 };
  },

  selectGroup(groupId) {
    const group = this.groups.get(groupId);
    if (!group) return;
    for (const cid of group.memberIds) this.selectedIds.add(cid);
  },

  // ── Multi-Page Diagrams ──

  addPage(name) {
    const id = `page_${this._pageNextId++}`;
    this.pages.push({ id, name: name || `Sheet ${this.pages.length + 1}` });
    this.dirty = true;
    return id;
  },

  deletePage(pageId) {
    if (this.pages.length <= 1) return false;
    // Remove components on this page
    for (const [cid, comp] of this.components) {
      if (comp.pageId === pageId) this.removeComponent(cid);
    }
    this.sldShapes = this.sldShapes.filter(s => (s.pageId || 'page_1') !== pageId);
    this.pages = this.pages.filter(p => p.id !== pageId);
    if (this.activePageId === pageId) this.activePageId = this.pages[0].id;
    this.dirty = true;
    if (typeof UndoManager !== 'undefined') UndoManager.snapshot();
    return true;
  },

  renamePage(pageId, name) {
    const page = this.pages.find(p => p.id === pageId);
    if (page) { page.name = name; this.dirty = true; }
  },

  getActivePageComponents() {
    // Components without pageId belong to page_1 (legacy)
    const result = new Map();
    for (const [id, comp] of this.components) {
      const cPage = comp.pageId || 'page_1';
      if (cPage === this.activePageId) result.set(id, comp);
    }
    return result;
  },

  getActivePageWires() {
    const pageComps = this.getActivePageComponents();
    const result = new Map();
    for (const [id, wire] of this.wires) {
      if (pageComps.has(wire.fromComponent) || pageComps.has(wire.toComponent)) {
        result.set(id, wire);
      }
    }
    return result;
  },

  // Call from every path that edits the network (a property, delete, cut,
  // paste, a new wire, bus resize, undo, a remote edit). Study results are
  // KEPT: each was stamped with the network signature it was computed on, so
  // after an edit it reads as out of date (dimmed, "Re-run" chip, kept out of
  // reports) until it is re-run — or the edit is undone. Only the live
  // circuit check is cleared (it re-runs itself).
  invalidateResults() {
    this._netSeq = (this._netSeq || 0) + 1;
    this.dbCheckResults = null;
    if (typeof StaleResults !== 'undefined' && StaleResults.refresh) StaleResults.refresh();
  },

  // Clear all results
  clearResults() {
    this.faultResults = null;
    this.faultResultsMin = null;
    this.faultedBusId = null;
    this.loadFlowResults = null;
    this.unbalancedLoadFlowResults = null;
    this.arcFlashResults = null;
    this.dcArcFlashResults = null;
    this.dcLoadFlowResults = null;
    this.dcShortCircuitResults = null;
    this.cableSizingResults = null;
    this.dbCheckResults = null;
    this.motorStartingResults = null;
    this.dynamicMotorResults = null;
    this.stabilityResults = null;
    // NB: stabilityCases / dynamicMotorCases / loadFlowCases are project config,
    // NOT results — they must survive topology edits (clearResults runs on every
    // mutation), so they are reset only in reset() / reloaded in fromJSON.
    this.dutyCheckResults = null;
    this.loadDiversityResults = null;
    this.groundingResults = null;
    this.studyManagerResults = null;
    this.ansiFaultResults = null;
    // Results kept only for the session (contingency, harmonics, …).
    if (typeof ResultsPanel !== 'undefined' && ResultsPanel.clearSession) ResultsPanel.clearSession();
  },

  // Reset entire state
  reset() {
    this.projectId = null;
    this.projectName = 'Untitled Project';
    // Project type ('retic' | 'building' | 'network') decides the workspace tabs
    // (workspaces.js). null = never chosen: inferred from the content. A project
    // saved as the old 'lighting' type loads as 'building' (Workspaces.migrateLighting).
    this.projectType = null;
    // Road lighting has street-light circuits (its Circuits view; always on in Reticulation).
    this.roadCircuits = false;
    // SLD symbol set: 'iec' (IEC 60617 contacts/qualifiers) or 'classic'.
    // New projects start IEC; fromJSON keeps a save without the field on
    // 'classic' so drawings issued before the setting don't change.
    this.symbolSet = 'iec';
    if (typeof Sidebar !== 'undefined') Sidebar.syncSymbolSet();
    this.extraWorkspaces = [];   // workspaces switched on beyond the type's own
    this.hiddenWorkspaces = [];  // a Site and buildings project's studies switched off (Workspaces.SWITCHABLE); a tab that holds data stays visible
    this.dirty = false;
    this.projectDetails = {
      projectNumber: '', client: '', company: '', engineerName: '',
      checkedBy: '', approvedBy: '', revisionNumber: '',
      date: '', description: '', companyLogo: null,
    };
    this.components.clear();
    this.wires.clear();
    this.nextId = 1;
    this.selectedIds.clear();
    this.clearResults();
    this.stabilityCases = [];  // saved transient-stability disturbance cases
    this.dynamicMotorSchedule = null;
    this.dynamicMotorCases = [];
    this.interlockLogic = { nodes: [], links: [] };  // CB interlocking diagram
    this.zoom = 1;
    this.panX = 0;
    if (typeof PlanEngine !== 'undefined') PlanEngine.viewSet = false;   // a new project is fitted on first open
    this.panY = 0;
    this.mode = MODE.SELECT;
    this.placingType = null;
    this.wireStart = null;
    this.dragState = null;
    this.cases = [];
    this._scenarioNextId = 1;
    this.groups.clear();
    this._groupNextId = 1;
    this.pages = [{ id: 'page_1', name: 'Sheet 1' }];
    this.activePageId = 'page_1';
    this._pageNextId = 2;
    this.wireRouteMode = 'orthogonal';
    this.reticulation = this._defaultReticulation();
    this.reticResults = null;
    this._applyViewSettings(null);   // display toggles back to their defaults
    // Entries brought in "for this project only" belong to the project being left.
    if (typeof StandardData !== 'undefined') StandardData.clearProjectOnly();
    this.planMarkup = this._defaultPlanMarkup();
    // IEC 62305-2 lightning risk: named assessments (one per structure), each
    // {id, name, inputs, result, resultKey, updatedAt} — see lightning.js.
    this.lightningAssessments = [];
    this.lightningActiveId = null;
    // Earth grids of any shape (earthgrid.js); a bus uses one by `earth_grid_id`.
    this.earthGrids = [];
    // Time-current curves: named chart arrangements ("views": grading point, visible
    // curves, zoom, colours…), the last one used, user-added relays/fuses/breakers/
    // curves, and the grading margin — see tcc.js.
    this.tccViews = [];
    this.tccActiveViewId = null;
    this.tccCustomDevices = [];
    this.tccGradingMargin = null;
    this.tccFaultOpts = null;      // fault-level display options (kinds, scope, extra buses)
    this.tccLabels = null;         // TCC labels: { mode: boxes|short|off, dev: { id: { hide, note } } }
    this.harmonicsLimits = null;   // harmonics limit basis: null/'ieee519' (IEEE 519-2014) or 'iec'
    this.cascading = true;         // breaking-capacity checks credit tested back-up combinations (cascading.js)
    // Keep workspaces in sync (sync.js): on for a new project.
    this.keepInSync = true;
    this.syncOverrides = {};
    this._syncAdoptPending = false;
    // Bill-of-quantities rate library — only the entries the user has set
    // (rates.js builds the catalogue of item keys itself).
    this.rateLibrary = null;
    // Quoted-project freeze (quote.js): { at, by, note } while the prices are locked, else null.
    // quotedLibrary = the library entries (+ origins) this project used when it was quoted, kept as they were.
    // quoteLog = every quoted / reopened event, oldest first.
    this.quoted = null;
    this.quotedLibrary = null;
    this.quoteLog = [];
    this.raceways = [];
    this.drawingSets = [];
    this.deliverables = null;
    this.sldViews = [];
    this.sldShapes = [];
    // Clear annotation drag offsets + hidden result boxes
    if (typeof Annotations !== 'undefined') {
      Annotations.offsets.clear();
      Annotations.hiddenResultBoxes.clear();
    }
    // Project identity changed (new project, import, load, template…):
    // rotate the local-revision namespace so revisions of the previous
    // unsaved project can never leak into this one — even from a switch
    // path that forgot to call RevisionTimeline.clearLocal().
    if (typeof RevisionTimeline !== 'undefined' && RevisionTimeline.onProjectIdentityReset) {
      RevisionTimeline.onProjectIdentityReset();
    }
    // Reticulation workspace: drop its local undo history and refresh its view
    if (typeof Retic !== 'undefined' && Retic.onProjectChanged) {
      Retic.onProjectChanged();
    }
    if (typeof StreetLight !== 'undefined' && StreetLight.onProjectChanged) StreetLight.onProjectChanged();
    if (typeof Quantities !== 'undefined' && Quantities.onProjectChanged) Quantities.onProjectChanged();
    // Plan Markup workspace: same — re-baseline its local undo + image cache
    if (typeof PlanMarkup !== 'undefined' && PlanMarkup.onProjectChanged) {
      PlanMarkup.onProjectChanged();
    }
    // Workspace tabs follow the (now cleared) project type.
    if (typeof Workspaces !== 'undefined' && Workspaces.onProjectChanged) {
      Workspaces.onProjectChanged();
    }
  },

  // Migrate pre-v2 cable resistances (20°C DC) to operating-temperature values
  // to match the corrected cable library and the backend's hot-resistance
  // convention. Operates in place on a plain components array (main diagram or
  // a scenario snapshot). Returns per-category counts so the caller can log a
  // diagnosable summary: {snapped, scaled, skipped}.
  //   snapped — stored value matched the OLD (20°C) library value → replaced
  //             with the corrected hot library value;
  //   scaled  — user-edited (or library-less) 20°C value → multiplied by the
  //             temperature factor;
  //   skipped — stored value ALREADY matches the current (hot) library value
  //             (v1-era file saved after the library hot-correction but before
  //             dataVersion stamping) → normalized to the exact library figure,
  //             NOT scaled again.
  _migrateCableResistances(components) {
    const round4 = (v) => Number(v.toPrecision(4));
    // Within 1% of a reference value
    const near = (v, ref) => typeof ref === 'number' && ref > 0 &&
      Math.abs(v - ref) / ref < 0.01;
    const factorFor = (stdType) => {
      const t = String(stdType || '').toLowerCase();
      if (t.includes('cu_xlpe')) return 1.275;
      if (t.includes('al_xlpe')) return 1.282;
      if (t.includes('cu_pvc')) return 1.20;
      if (t.includes('al_pvc')) return 1.213;
      return 1.275; // default: assume Cu XLPE (pre-v2 data was 20°C DC)
    };
    const lib = (typeof STANDARD_CABLES !== 'undefined') ? STANDARD_CABLES : [];
    const stats = { snapped: 0, scaled: 0, skipped: 0 };
    for (const c of components) {
      if (!c || c.type !== 'cable' || !c.props) continue;
      const p = c.props;
      if (typeof p.r_per_km !== 'number' || p.r_per_km <= 0) continue;
      const factor = factorFor(p.standard_type);
      const std = p.standard_type ? lib.find(l => l.id === p.standard_type) : null;
      const hasR0 = typeof p.r0_per_km === 'number' && p.r0_per_km > 0;
      if (std && near(p.r_per_km, std.r_per_km)) {
        // Already stores the CURRENT (operating-temperature) library value —
        // a file from the window after the library hot-correction but before
        // dataVersion stamping. Snap to the exact library figure; do NOT
        // scale again (scaling here permanently inflated R by ×factor).
        p.r_per_km = std.r_per_km;
        if (hasR0 && near(p.r0_per_km, std.r0_per_km)) {
          p.r0_per_km = std.r0_per_km;
        }
        stats.skipped++;
      } else if (std) {
        // If the stored value still matches the OLD (20°C) library value, snap
        // to the library's corrected figures exactly; otherwise the user edited
        // it, so scale the user's value by the temperature factor.
        const oldLibR = std.r_per_km / factor;
        if (near(p.r_per_km, oldLibR)) {
          p.r_per_km = std.r_per_km;
          if (std.r0_per_km != null) p.r0_per_km = std.r0_per_km;
          stats.snapped++;
        } else {
          p.r_per_km = round4(p.r_per_km * factor);
          if (hasR0) {
            // Same already-hot guard per field: an r0 that already matches
            // the current library value must not be re-scaled.
            if (near(p.r0_per_km, std.r0_per_km)) {
              p.r0_per_km = std.r0_per_km;
            } else if (near(p.r0_per_km, std.r0_per_km != null ? std.r0_per_km / factor : null)) {
              p.r0_per_km = std.r0_per_km;
            } else {
              p.r0_per_km = round4(p.r0_per_km * factor);
            }
          }
          stats.scaled++;
        }
      } else {
        // No library entry to compare against — assume 20°C and scale.
        p.r_per_km = round4(p.r_per_km * factor);
        if (hasR0) p.r0_per_km = round4(p.r0_per_km * factor);
        stats.scaled++;
      }
    }
    return stats;
  },

  // Export to JSON
  // The display toggles are project settings (a teammate opening the project sees the diagram
  // as it was left). Only values that differ from the defaults are written.
  _viewSettingsToJSON() {
    const out = {};
    if (!this.showCableLabels) out.showCableLabels = false;
    if (!this.showDeviceLabels) out.showDeviceLabels = false;
    if (!this.showWarnings) out.showWarnings = false;
    if (this.showFaultAngles) out.showFaultAngles = true;
    if (!this.showRatingFlags) out.showRatingFlags = false;
    if (this.branchFlowDetailed) out.branchFlowDetailed = true;
    const fa = {};
    if (this.showFlowArrows.fault) fa.fault = true;
    if (this.showFlowArrows.loadflow) fa.loadflow = true;
    if (Object.keys(fa).length) out.showFlowArrows = fa;
    if (this.studyOptions && Object.keys(this.studyOptions).length) out.studyOptions = { ...this.studyOptions };
    if (this.dispatchUnits === 'kw') out.dispatchUnits = 'kw';
    if (this.dbDrawingDetail && Object.keys(this.dbDrawingDetail).length) out.dbDrawingDetail = { ...this.dbDrawingDetail };
    return Object.keys(out).length ? out : undefined;
  },
  _applyViewSettings(v) {
    v = (v && typeof v === 'object') ? v : {};
    this.showCableLabels = v.showCableLabels !== false;
    this.showDeviceLabels = v.showDeviceLabels !== false;
    this.showWarnings = v.showWarnings !== false;
    this.showFaultAngles = v.showFaultAngles === true;
    this.showRatingFlags = v.showRatingFlags !== false;
    this.branchFlowDetailed = v.branchFlowDetailed === true;
    this.showFlowArrows = {
      fault: !!(v.showFlowArrows && v.showFlowArrows.fault),
      loadflow: !!(v.showFlowArrows && v.showFlowArrows.loadflow),
    };
    this.studyOptions = (v.studyOptions && typeof v.studyOptions === 'object' && !Array.isArray(v.studyOptions)) ? { ...v.studyOptions } : {};
    this.dispatchUnits = v.dispatchUnits === 'kw' ? 'kw' : 'kva';
    this.dbDrawingDetail = (v.dbDrawingDetail && typeof v.dbDrawingDetail === 'object' && !Array.isArray(v.dbDrawingDetail))
      ? { ...v.dbDrawingDetail } : {};
    if (typeof syncViewToggles === 'function') syncViewToggles();
  },

  // Where the user was when this was saved: workspace tab and the SLD / plan
  // pan + zoom. Restored by fromJSON so a project opens where it was left.
  _lastViewToJSON() {
    const r = (n) => Math.round(n * 100) / 100;
    // switchWorkspace() records the tab (two tabs can share a workspace pane).
    let workspace = (typeof window !== 'undefined' && window.activeWorkspace) || 'sld';
    const v = { workspace, zoom: r(this.zoom), panX: r(this.panX), panY: r(this.panY) };
    if (typeof PlanEngine !== 'undefined' && PlanEngine.view && !this._planMarkupIsEmpty()) {
      v.plan = { zoom: r(PlanEngine.view.zoom), panX: r(PlanEngine.view.panX), panY: r(PlanEngine.view.panY) };
    }
    return v;
  },

  _applyLastView(v) {
    // No tab saved with the project: open on its Overview.
    if (!v || typeof v !== 'object' || typeof v.workspace !== 'string') {
      if (typeof window !== 'undefined' && typeof window.switchWorkspace === 'function' && typeof Workspaces !== 'undefined') {
        setTimeout(() => {
          const ov = Workspaces.visible().find(ws => ws === 'overview');
          if (ov) window.switchWorkspace(ov);
        }, 0);
      }
      if (!v || typeof v !== 'object') return;
    }
    const ok = (n) => typeof n === 'number' && isFinite(n);
    if (ok(v.zoom) && v.zoom > 0 && ok(v.panX) && ok(v.panY)) {
      this.zoom = v.zoom; this.panX = v.panX; this.panY = v.panY;
    }
    const p = v.plan;
    if (p && ok(p.zoom) && p.zoom > 0 && ok(p.panX) && ok(p.panY) && typeof PlanEngine !== 'undefined') {
      PlanEngine.view = { zoom: p.zoom, panX: p.panX, panY: p.panY };
      PlanEngine.viewSet = true;   // the saved view is the user's own
    }
    // Switch tab once the load has finished rendering (and tabs are re-evaluated).
    if (typeof v.workspace === 'string' && typeof window !== 'undefined' && typeof window.switchWorkspace === 'function') {
      setTimeout(() => {
        const btn = document.getElementById('btn-workspace-' + v.workspace);
        if (v.workspace === 'sld' || (btn && !btn.hidden && btn.style.display !== 'none')) window.switchWorkspace(v.workspace);
        else if (v.workspace === 'lightov') window.switchWorkspace('overview');   // the old Lighting project's Overview
      }, 0);
    }
  },

  toJSON() {
    return {
      // Schema version. v2: cable r_per_km/r0_per_km store conductor
      // operating-temperature resistance (was 20°C DC in v1).
      dataVersion: 2,
      projectName: this.projectName,
      projectType: this.projectType || undefined,
      roadCircuits: this.roadCircuits ? true : undefined,
      symbolSet: this.symbolSet,
      extraWorkspaces: (this.extraWorkspaces && this.extraWorkspaces.length) ? this.extraWorkspaces : undefined,
      hiddenWorkspaces: (this.hiddenWorkspaces && this.hiddenWorkspaces.length) ? this.hiddenWorkspaces : undefined,
      projectDetails: this.projectDetails,
      baseMVA: this.baseMVA,
      frequency: this.frequency,
      voltageFactor: this.voltageFactor,
      defaultLengthUnit: this.defaultLengthUnit,
      voltageDisplayUnit: this.voltageDisplayUnit,
      showResultBoxes: { ...this.showResultBoxes },
      viewSettings: this._viewSettingsToJSON(),
      lastView: this._lastViewToJSON(),
      resultBoxFields: (this.resultBoxFields && Object.keys(this.resultBoxFields).length)
        ? this.resultBoxFields : undefined,
      components: [...this.components.values()],
      wires: [...this.wires.values()],
      nextId: this.nextId,
      cases: this.cases,
      groups: [...this.groups.values()].map(g => ({ ...g, memberIds: [...g.memberIds] })),
      pages: this.pages,
      activePageId: this.activePageId,
      wireRouteMode: this.wireRouteMode,
      reticulation: this.reticulation,
      planMarkup: this._planMarkupIsEmpty() ? undefined : this._planMarkupToJSON(),
      annotationOffsets: Annotations.offsets.size > 0
        ? Object.fromEntries(Annotations.offsets)
        : undefined,
      hiddenResultBoxes: Annotations.hiddenResultBoxes.size > 0
        ? [...Annotations.hiddenResultBoxes]
        : undefined,
      // Persist analysis results so result boxes survive save/load
      faultResults: this.faultResults || undefined,
      faultResultsMin: this.faultResultsMin || undefined,
      faultedBusId: this.faultedBusId || undefined,
      loadFlowResults: this.loadFlowResults || undefined,
      unbalancedLoadFlowResults: this.unbalancedLoadFlowResults || undefined,
      arcFlashResults: this.arcFlashResults || undefined,
      dcArcFlashResults: this.dcArcFlashResults || undefined,
      dcLoadFlowResults: this.dcLoadFlowResults || undefined,
      dcShortCircuitResults: this.dcShortCircuitResults || undefined,
      cableSizingResults: this.cableSizingResults || undefined,
      dbCheckResults: this.dbCheckResults || undefined,
      reticResults: this.reticResults || undefined,
      motorStartingResults: this.motorStartingResults || undefined,
      dynamicMotorResults: this.dynamicMotorResults || undefined,
      stabilityResults: this.stabilityResults || undefined,
      stabilityCases: (this.stabilityCases && this.stabilityCases.length) ? this.stabilityCases : undefined,
      dynamicMotorSchedule: (this.dynamicMotorSchedule && this.dynamicMotorSchedule.motors
        && this.dynamicMotorSchedule.motors.length) ? this.dynamicMotorSchedule : undefined,
      dynamicMotorCases: (this.dynamicMotorCases && this.dynamicMotorCases.length) ? this.dynamicMotorCases : undefined,
      interlockLogic: (this.interlockLogic && this.interlockLogic.nodes && this.interlockLogic.nodes.length) ? this.interlockLogic : undefined,
      dutyCheckResults: this.dutyCheckResults || undefined,
      loadDiversityResults: this.loadDiversityResults || undefined,
      groundingResults: this.groundingResults || undefined,
      studyManagerResults: this.studyManagerResults || undefined,
      ansiFaultResults: this.ansiFaultResults || undefined,
      // Provenance for the persisted results (app version + time per slot) so a
      // result computed on an older engine version is detected as stale on load.
      resultsMeta: (this.resultsMeta && Object.keys(this.resultsMeta).length)
        ? this._resultsMetaToJSON() : undefined,
      lightningAssessments: (this.lightningAssessments && this.lightningAssessments.length) ? this.lightningAssessments : undefined,
      lightningActiveId: this.lightningActiveId || undefined,
      earthGrids: (this.earthGrids && this.earthGrids.length) ? this.earthGrids : undefined,
      tccViews: (this.tccViews && this.tccViews.length) ? this.tccViews : undefined,
      tccActiveViewId: this.tccActiveViewId || undefined,
      tccCustomDevices: (this.tccCustomDevices && this.tccCustomDevices.length) ? this.tccCustomDevices : undefined,
      tccGradingMargin: (typeof this.tccGradingMargin === 'number') ? this.tccGradingMargin : undefined,
      tccFaultOpts: this.tccFaultOpts || undefined,
      tccLabels: this.tccLabels || undefined,
      harmonicsLimits: this.harmonicsLimits === 'iec' ? 'iec' : undefined,
      cascading: this.cascading === false ? false : undefined,
      // Always written, so a project saved from now on is never taken for one
      // saved before the sync pass (which opens with an adopt pass).
      keepInSync: this.keepInSync !== false,
      syncOverrides: (this.syncOverrides && Object.keys(this.syncOverrides).length) ? this.syncOverrides : undefined,
      // Pre-assessments field (the active assessment's inputs), still written
      // so an older build of the app opens the project with its inputs.
      lightningRisk: (() => {
        const a = (this.lightningAssessments || []).find(x => x.id === this.lightningActiveId) || (this.lightningAssessments || [])[0];
        return a ? a.inputs : undefined;
      })(),
      rateLibrary: this.rateLibrary || undefined,
      // Library entries this project uses that are custom/edited (your libraries
      // stay yours; on open they are compared and you choose — see StandardData).
      // A quoted project keeps the entries it was quoted with, whatever the libraries hold now.
      libraryItems: this.quoted && this.quotedLibrary ? this.quotedLibrary.items : (typeof StandardData !== 'undefined') ? StandardData.usedLibraryItems() : undefined,
      // Where each of those entries came from (custom / edited shipped / shared library / company)
      libraryOrigins: this.quoted && this.quotedLibrary ? this.quotedLibrary.origins : (typeof StandardData !== 'undefined') ? StandardData.usedLibraryOrigins() : undefined,
      // Same cables as libraryItems.cables, still written for older builds.
      customCables: (() => { const c = this.quoted && this.quotedLibrary ? (this.quotedLibrary.items || {}).cables : typeof StandardData !== 'undefined' ? (StandardData.usedLibraryItems() || {}).cables : undefined; return c && c.length ? c : undefined; })(),
      quoted: this.quoted || undefined,
      quotedLibrary: this.quoted && this.quotedLibrary ? this.quotedLibrary : undefined,
      quoteLog: this.quoteLog.length ? this.quoteLog : undefined,
      raceways: this.raceways.length ? this.raceways : undefined,
      drawingSets: this.drawingSets.length ? this.drawingSets : undefined,
      deliverables: this.deliverables || undefined,
      sldViews: this.sldViews.length ? this.sldViews : undefined,
      sldShapes: this.sldShapes.length ? this.sldShapes : undefined,
    };
  },

  // Import from JSON
  // Validate that `data` is a plausible ProtectionPro project before we
  // discard the current one. JSON.parse accepts ANY valid JSON, so without
  // this an unrelated file ({}, [], or another app's export) would silently
  // load as an empty diagram and report success. Throwing lets the import
  // caller's catch surface a clear error, and — because callers validate
  // before touching state — leaves the current project intact on a bad file.
  _validateProjectData(data) {
    if (data === null || typeof data !== 'object' || Array.isArray(data)) {
      throw new Error('not a ProtectionPro project — expected a JSON object.');
    }
    if (!Array.isArray(data.components)) {
      throw new Error('not a ProtectionPro project — missing a "components" array.');
    }
    if (data.wires !== undefined && !Array.isArray(data.wires)) {
      throw new Error('malformed project — "wires" must be an array.');
    }
    data.components.forEach((c, i) => {
      if (c === null || typeof c !== 'object' || Array.isArray(c) ||
          c.id === undefined || c.type === undefined) {
        throw new Error(`malformed project — components[${i}] is not a valid component (needs id and type).`);
      }
      if (!isPlainId(c.id)) throw new Error(`malformed project — components[${i}] has an id with spaces, quotes or markup.`);
    });
    (data.wires || []).forEach((w, i) => {
      if (w === null || typeof w !== 'object' || Array.isArray(w) || w.id === undefined) {
        throw new Error(`malformed project — wires[${i}] is not a valid wire (needs an id).`);
      }
      if (!isPlainId(w.id)) throw new Error(`malformed project — wires[${i}] has an id with spaces, quotes or markup.`);
    });
  },

  fromJSON(data) {
    this._validateProjectData(data);
    this.reset();
    this.projectName = data.projectName || 'Untitled Project';
    this.symbolSet = data.symbolSet === 'iec' ? 'iec' : 'classic';
    if (typeof Sidebar !== 'undefined') Sidebar.syncSymbolSet();
    if (data.projectDetails) {
      this.projectDetails = {
        projectNumber: data.projectDetails.projectNumber || '',
        // Accept legacy 'clientCompany' key for backward compatibility
        client: data.projectDetails.client || data.projectDetails.clientCompany || '',
        company: data.projectDetails.company || '',
        engineerName: data.projectDetails.engineerName || '',
        checkedBy: data.projectDetails.checkedBy || '',
        approvedBy: data.projectDetails.approvedBy || '',
        revisionNumber: data.projectDetails.revisionNumber || '',
        date: data.projectDetails.date || '',
        description: data.projectDetails.description || '',
        companyLogo: (typeof data.projectDetails.companyLogo === 'string' && /^data:image\/(png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=]+$/.test(data.projectDetails.companyLogo)) ? data.projectDetails.companyLogo : null,
      };
    }
    this.baseMVA = Number(data.baseMVA) || DEFAULT_BASE_MVA;
    this.frequency = data.frequency || DEFAULT_FREQUENCY;
    this.voltageFactor = data.voltageFactor || DEFAULT_VOLTAGE_FACTOR;
    this.defaultLengthUnit = data.defaultLengthUnit || 'm';
    this.voltageDisplayUnit = data.voltageDisplayUnit === 'V' ? 'V' : 'kV';
    // Result-box visibility is a saved display preference. Merge onto the
    // defaults so analysis types added in later versions default to visible.
    if (data.showResultBoxes && typeof data.showResultBoxes === 'object') {
      Object.assign(this.showResultBoxes, data.showResultBoxes);
    }
    this._applyViewSettings(data.viewSettings);
    this._applyLastView(data.lastView);
    // Per-value visibility: replace wholesale (absent ⇒ all fields shown, so a
    // project saved without the setting clears any previous project's choices).
    this.resultBoxFields = (data.resultBoxFields && typeof data.resultBoxFields === 'object'
      && !Array.isArray(data.resultBoxFields)) ? data.resultBoxFields : {};
    // nextId must clear every loaded id: a stale/hand-edited nextId below an
    // existing suffix would let genId() mint a duplicate id, and Map.set would
    // silently overwrite that component (its wires re-attaching to the new
    // one). Take the max of the stored counter and (highest numeric suffix
    // across all component AND wire ids) + 1.
    let maxIdSuffix = 0;
    for (const list of [data.components || [], data.wires || []]) {
      for (const item of list) {
        const m = /_(\d+)$/.exec(String(item && item.id || ''));
        if (m) maxIdSuffix = Math.max(maxIdSuffix, parseInt(m[1], 10));
      }
    }
    this.nextId = Math.max(data.nextId || 1, maxIdSuffix + 1);
    this.cases = Cases.fromProject(data);   // an older file's Scenarios and Load Flow cases are joined here
    this._scenarioNextId = Cases.nextNumber(this.cases);

    // Migrate legacy cable resistances (pre-v2 projects stored 20°C DC values;
    // the backend now treats cable r_per_km as operating-temperature). Applies
    // to the main diagram and every scenario snapshot.
    if (!data.dataVersion || data.dataVersion < 2) {
      const stats = this._migrateCableResistances(data.components || []);
      for (const sc of this.scenarios) {
        const s = this._migrateCableResistances(sc.components || []);
        stats.snapped += s.snapped;
        stats.scaled += s.scaled;
        stats.skipped += s.skipped;
      }
      if (stats.snapped + stats.scaled + stats.skipped > 0) {
        if (stats.snapped + stats.scaled > 0) this.dirty = true;
        console.warn(
          `[migration] "${this.projectName}": dataVersion 1→2 cable resistance migration — ` +
          `${stats.snapped} snapped to hot library values, ` +
          `${stats.scaled} scaled by temperature factor, ` +
          `${stats.skipped} already at operating temperature (left unscaled).`
        );
      }
    }

    for (const c of data.components || []) {
      // The grid conductor is specified by its size in mm²; a bus saved with
      // only a diameter (m) gets its solid-equivalent size (to 0.01 mm², so the
      // engine's √(4A/π) returns the diameter to within 3·10⁻⁵ — no visible change).
      if (c.type === 'bus' && c.props && c.props.conductor_area_mm2 == null && c.props.conductor_diameter != null) {
        const d = parseFloat(c.props.conductor_diameter);
        if (Number.isFinite(d) && d > 0) c.props.conductor_area_mm2 = Math.round(Math.PI / 4 * Math.pow(d * 1000, 2) * 100) / 100;
        delete c.props.conductor_diameter;
      }
      this.components.set(c.id, c);
    }
    for (const w of data.wires || []) {
      this.wires.set(w.id, w);
    }
    // Migrate legacy bus port ids (left/right/top_i/bottom_i) to free-position
    // 'at_<x>' attachments so they stay put through bus resizes. The render
    // fallback still resolves unmigrated ids, so this is safe best-effort.
    if (typeof Symbols !== 'undefined' && Symbols.getBusPortLocal) {
      for (const w of this.wires.values()) {
        for (const [compKey, portKey] of [['fromComponent', 'fromPort'], ['toComponent', 'toPort']]) {
          const comp = this.components.get(w[compKey]);
          if (!comp || comp.type !== 'bus') continue;
          const pid = String(w[portKey] || '');
          if (pid.startsWith('at_')) continue;
          const loc = Symbols.getBusPortLocal(comp, pid);
          if (loc) w[portKey] = `at_${Math.round(loc.x)}`;
        }
      }
    }
    // Restore groups
    if (data.groups) {
      for (const g of data.groups) {
        this.groups.set(g.id, { ...g, memberIds: new Set(g.memberIds) });
      }
      this._groupNextId = data.groups.length > 0
        ? Math.max(...data.groups.map(g => parseInt(g.id.replace('group_', '')) || 0)) + 1 : 1;
    }
    // Restore pages
    if (data.pages && data.pages.length > 0) {
      this.pages = data.pages;
      this.activePageId = data.activePageId || data.pages[0].id;
      this._pageNextId = Math.max(...data.pages.map(p => parseInt(p.id.replace('page_', '')) || 0)) + 1;
    }
    if (data.wireRouteMode) this.wireRouteMode = data.wireRouteMode;
    // Restore reticulation module (backfill defaults for older projects)
    if (data.reticulation && typeof data.reticulation === 'object') {
      const def = this._defaultReticulation();
      const r = data.reticulation;
      this.reticulation = {
        settings: { ...def.settings, ...(r.settings || {}) },
        minisubs: Array.isArray(r.minisubs) && r.minisubs.length
          ? r.minisubs : [{ id: 'source', name: 'Minisub 1' }],
        kiosks: Array.isArray(r.kiosks) ? r.kiosks : [],
        _kioskSeq: r._kioskSeq || 1,
        _erfSeq: r._erfSeq || 1,
        _msSeq: r._msSeq || 2,
        _loadSeq: r._loadSeq || 1,
        streetLighting: this._restoreStreetLighting(r.streetLighting),
      };
      // Repair id sequence counters so genId never collides with loaded ids
      let maxK = 0, maxE = 0, maxM = 0;
      for (const k of this.reticulation.kiosks) {
        const mk = /_(\d+)$/.exec(String(k.id || '')); if (mk) maxK = Math.max(maxK, +mk[1]);
        for (const e of (k.erfs || [])) {
          const me = /_(\d+)$/.exec(String(e.id || '')); if (me) maxE = Math.max(maxE, +me[1]);
        }
      }
      let maxL = 0;
      const seeLoads = (owner) => { for (const l of (owner.loads || [])) { const ml = /_(\d+)$/.exec(String(l.id || '')); if (ml) maxL = Math.max(maxL, +ml[1]); } };
      for (const k of this.reticulation.kiosks) seeLoads(k);
      for (const m of this.reticulation.minisubs) {
        const mm = /^minisub_(\d+)$/.exec(String(m.id || '')); if (mm) maxM = Math.max(maxM, +mm[1]);
        seeLoads(m);
      }
      this.reticulation._loadSeq = Math.max(this.reticulation._loadSeq, maxL + 1);
      this.reticulation._kioskSeq = Math.max(this.reticulation._kioskSeq, maxK + 1);
      this.reticulation._erfSeq = Math.max(this.reticulation._erfSeq, maxE + 1);
      this.reticulation._msSeq = Math.max(this.reticulation._msSeq, maxM + 1);
    }
    // Restore plan-markup module (backfill defaults for older projects)
    if (data.planMarkup && typeof data.planMarkup === 'object') {
      const pdef = this._defaultPlanMarkup();
      const p = data.planMarkup;
      const arr = (v) => (Array.isArray(v) ? v : []);
      const settings = { ...pdef.settings, ...(p.settings || {}) };
      // Normalise a per-floor drawing bundle (from a floor.data, or — for
      // legacy pre-floors projects — from the flat top-level planMarkup).
      const normData = (d) => {
        d = d || {};
        return {
          plans: arr(d.plans), scale: d.scale || null, cropBox: d.cropBox || null, workArea: d.workArea || null,
          dxfs: this._planDxfsFrom(d),
          elements: arr(d.elements), routes: arr(d.routes), trenches: arr(d.trenches),
          crossings: arr(d.crossings), rooms: arr(d.rooms), texts: arr(d.texts),
          measurements: arr(d.measurements), walls: arr(d.walls), wallNodes: arr(d.wallNodes), fireZones: arr(d.fireZones),
        };
      };
      // v2+ carries floors[]; older projects had one flat plan → wrap it as the
      // Ground floor (floors[] is designed so this needs no other migration).
      let floors;
      if (Array.isArray(p.floors) && p.floors.length) {
        floors = p.floors.map((f, i) => ({
          id: f.id || `pmfloor_leg${i}`,
          name: f.name || (i === 0 ? 'Ground' : `Floor ${i}`),
          level: (f.level == null ? i : f.level),
          height: (f.height == null ? (settings.floorHeight || 3.5) : f.height),
          data: normData(f.data),
        }));
      } else {
        floors = [{ id: 'pmfloor_leg0', name: 'Ground', level: 0,
          height: (settings.floorHeight || 3.5), data: normData(p) }];
      }
      const activeFloorId = (p.activeFloorId && floors.some(f => f.id === p.activeFloorId))
        ? p.activeFloorId : floors[0].id;
      this.planMarkup = {
        version: 2,
        floors, activeFloorId,
        layers: (() => {
          const L = (Array.isArray(p.layers) && p.layers.length) ? p.layers : pdef.layers;
          // Projects saved before custom loads gain the Custom Loads layer once.
          if ((p.layersVersion || 1) < 2 && !L.some(l => l.id === 'loads') && typeof PLAN_DEFAULT_LAYERS !== 'undefined') {
            const d = PLAN_DEFAULT_LAYERS.find(l => l.id === 'loads');
            if (d) L.push(JSON.parse(JSON.stringify(d)));
          }
          // Version 3: the LV layer holds custom loads, so LV / service cables can end on one.
          if ((p.layersVersion || 1) < 5) {
            const lv = L.find(l => l.id === 'lv');
            if (lv && Array.isArray(lv.visibleElementTypes) && !lv.visibleElementTypes.includes('load')) lv.visibleElementTypes.push('load');
            const ld = L.find(l => l.id === 'loads');
            if (ld && Array.isArray(ld.visibleElementTypes)) for (const k of ['load', 'erf']) if (!ld.visibleElementTypes.includes(k)) ld.visibleElementTypes.push(k);
            if (ld && Array.isArray(ld.routeTypes)) for (const r of ['lv', 'service']) if (!ld.routeTypes.includes(r)) ld.routeTypes.push(r);
          }
          return L;
        })(),
        layersVersion: 5,
        loadTypes: Array.isArray(p.loadTypes) ? p.loadTypes : pdef.loadTypes,
        activeLayerId: p.activeLayerId || null,
        styles: (p.styles && typeof p.styles === 'object') ? p.styles : {},
        settings,
        _seq: p._seq || 1,
        nameCounters: (p.nameCounters && typeof p.nameCounters === 'object') ? p.nameCounters : {},
      };
      // Migrate consolidated / dynamic-block types. Main DB → one DB; old
      // Main/Sub-Main feeders → one Feeder; and the separate socket/light/
      // switch variants collapse into parametric families driven by props.
      const ELEM_MIGRATE = {
        bd_mdb: { type: 'bd_db' },
        bd_socket2: { type: 'bd_socket', props: { gangs: '2' } },
        bd_socket_ip: { type: 'bd_socket', props: { weatherproof: true } },
        bd_downlight: { type: 'bd_light', props: { kind: 'downlight' } },
        bd_batten: { type: 'bd_light', props: { kind: 'batten' } },
        bd_floodlight: { type: 'bd_light', props: { kind: 'floodlight' } },
        bd_emergency: { type: 'bd_light', props: { kind: 'emergency' } },
        bd_exit: { type: 'bd_light', props: { kind: 'exit' } },
        bd_switch2: { type: 'bd_switch', props: { gangs: '2' } },
        bd_dimmer: { type: 'bd_switch', props: { kind: 'dimmer' } },
      };
      const ROUTE_MIGRATE = { main_feeder: 'feeder', sub_main: 'feeder' };
      const pm = this.planMarkup;
      // Repair _seq so planGenId never collides with a loaded id
      let maxSeq = 0;
      const scanSeq = (a) => {
        for (const it of a) {
          const m = /_(\d+)$/.exec(String((it && it.id) || ''));
          if (m) maxSeq = Math.max(maxSeq, +m[1]);
        }
      };
      const reticIds = new Set([
        ...this.reticulation.minisubs.map(m => m.id),
        ...this.reticulation.kiosks.map(k => k.id),
        ...this.reticulation.kiosks.flatMap(k => (k.erfs || []).map(e => e.id)),
      ]);
      for (const fl of pm.floors) {
        const d = fl.data;
        for (const el of d.elements) {
          const m = ELEM_MIGRATE[el.type];
          if (m) { el.type = m.type; if (m.props) el.props = { ...(el.props || {}), ...m.props }; }
          // Sockets: legacy `gangs` (1/2/3) → `outlets` (single/double).
          if (el.type === 'bd_socket' && el.props && el.props.gangs != null && el.props.outlets == null) {
            el.props.outlets = (String(el.props.gangs) === '1') ? 'single' : 'double';
            delete el.props.gangs;
          }
          if (el.reticId && !reticIds.has(el.reticId)) el.reticId = null;   // drop dangling backrefs
        }
        for (const rt of d.routes) if (ROUTE_MIGRATE[rt.type]) rt.type = ROUTE_MIGRATE[rt.type];
        scanSeq(d.plans); scanSeq(d.elements); scanSeq(d.routes);
        scanSeq(d.trenches); scanSeq(d.crossings); scanSeq(d.rooms);
        scanSeq(d.texts); scanSeq(d.measurements); scanSeq(d.walls); scanSeq(d.wallNodes); scanSeq(d.fireZones || []);
      }
      scanSeq(pm.floors);
      pm._seq = Math.max(pm._seq, maxSeq + 1);
      // Mirror the active floor's collections onto the live working set.
      const active = pm.floors.find(f => f.id === pm.activeFloorId) || pm.floors[0];
      for (const k of this._PLAN_FLOOR_KEYS) pm[k] = active.data[k];
      if (typeof RoomUses !== 'undefined') RoomUses.migrate(pm);   // the shared room use / ceiling height from the old per-tool fields
    }
    this._repairWayIds();
    // Restore annotation badge positions
    if (data.annotationOffsets && typeof Annotations !== 'undefined') {
      Annotations.offsets.clear();
      for (const [key, val] of Object.entries(data.annotationOffsets)) {
        Annotations.offsets.set(key, val);
      }
    }
    // Restore hidden result boxes (absent key ⇒ nothing hidden)
    if (typeof Annotations !== 'undefined') {
      Annotations.hiddenResultBoxes.clear();
      if (Array.isArray(data.hiddenResultBoxes)) {
        for (const key of data.hiddenResultBoxes) Annotations.hiddenResultBoxes.add(key);
      }
    }
    // Restore analysis results so result boxes appear on load. Write straight
    // into the backing store (NOT through the stamping accessors) and restore
    // the saved provenance verbatim — so a result computed on an older app/
    // engine version stays flagged stale (see resultsMeta / isResultStale).
    // A save that predates provenance has no resultsMeta ⇒ every result reads
    // as stale, which is the safe default.
    this._results = {};
    this.resultsMeta = (data.resultsMeta && typeof data.resultsMeta === 'object')
      ? { ...data.resultsMeta } : {};
    for (const slot of RESULT_SLOTS) {
      if (data[slot] != null) this._results[slot] = data[slot];
    }
    this._rebaseLoadedSignatures();
    this.faultedBusId = data.faultedBusId || null;
    this.stabilityCases = Array.isArray(data.stabilityCases) ? data.stabilityCases : [];
    this.dynamicMotorSchedule = (data.dynamicMotorSchedule && Array.isArray(data.dynamicMotorSchedule.motors))
      ? data.dynamicMotorSchedule : null;
    this.dynamicMotorCases = Array.isArray(data.dynamicMotorCases) ? data.dynamicMotorCases : [];
    this.interlockLogic = (data.interlockLogic && Array.isArray(data.interlockLogic.nodes))
      ? data.interlockLogic : { nodes: [], links: [] };
    // Named assessments; a project from before them carries one set of inputs
    // (lightningRisk), which becomes "Assessment 1".
    if (Array.isArray(data.lightningAssessments) && data.lightningAssessments.length) {
      this.lightningAssessments = data.lightningAssessments.filter(a => a && a.id);
    } else if (data.lightningRisk && typeof data.lightningRisk === 'object') {
      this.lightningAssessments = [{ id: 'lra_1', name: 'Assessment 1', inputs: data.lightningRisk, result: null, resultKey: null, updatedAt: null }];
    } else {
      this.lightningAssessments = [];
    }
    this.lightningActiveId = this.lightningAssessments.some(a => a.id === data.lightningActiveId)
      ? data.lightningActiveId : ((this.lightningAssessments[0] || {}).id || null);
    // Earth grids (earthgrid.js) — a project from before them has none.
    this.earthGrids = Array.isArray(data.earthGrids) ? data.earthGrids.filter(g => g && typeof g === 'object' && g.id) : [];
    this.tccViews = Array.isArray(data.tccViews) ? data.tccViews.filter(v => v && v.id && v.name) : [];
    this.tccActiveViewId = this.tccViews.some(v => v.id === data.tccActiveViewId) ? data.tccActiveViewId : null;
    this.tccCustomDevices = Array.isArray(data.tccCustomDevices) ? data.tccCustomDevices.filter(d => d && d.id && d.deviceType) : [];
    this.tccGradingMargin = (typeof data.tccGradingMargin === 'number' && data.tccGradingMargin > 0) ? data.tccGradingMargin : null;
    this.tccFaultOpts = (data.tccFaultOpts && typeof data.tccFaultOpts === 'object') ? data.tccFaultOpts : null;
    this.tccLabels = (data.tccLabels && typeof data.tccLabels === 'object') ? data.tccLabels : null;
    this.harmonicsLimits = data.harmonicsLimits === 'iec' ? 'iec' : null;
    this.cascading = data.cascading !== false;
    // Keep workspaces in sync. A project saved before the setting existed has
    // no field: sync is switched on, and its first pass adopts what is there —
    // every value that differs from its source is kept as an override, so
    // nothing changes on open (Sync.adoptOnOpen).
    this.syncOverrides = (data.syncOverrides && typeof data.syncOverrides === 'object' && !Array.isArray(data.syncOverrides))
      ? data.syncOverrides : {};
    if (typeof data.keepInSync === 'boolean') {
      this.keepInSync = data.keepInSync;
      this._syncAdoptPending = false;
    } else {
      this.keepInSync = true;
      this._syncAdoptPending = true;
    }
    if (typeof Sync !== 'undefined' && Sync.adoptOnOpen) setTimeout(() => Sync.adoptOnOpen(), 0);
    this.rateLibrary = (data.rateLibrary && typeof data.rateLibrary === 'object') ? data.rateLibrary : null;
    this.quoted = (data.quoted && typeof data.quoted === 'object' && data.quoted.at) ? { at: String(data.quoted.at), by: String(data.quoted.by || ''), note: String(data.quoted.note || '') } : null;
    this.quotedLibrary = (this.quoted && data.quotedLibrary && typeof data.quotedLibrary === 'object') ? data.quotedLibrary : null;
    this.quoteLog = Array.isArray(data.quoteLog) ? data.quoteLog.filter(e => e && typeof e === 'object') : [];
    // Cable rate keys come from library ids now; move name-keyed rates once.
    if (this.rateLibrary && typeof Rates !== 'undefined' && Rates._migrateKeys) Rates._migrateKeys(this.rateLibrary);
    this.raceways = Array.isArray(data.raceways) ? data.raceways : [];
    this.deliverables = data.deliverables && typeof data.deliverables === 'object' && !Array.isArray(data.deliverables) ? data.deliverables : null;
    this.drawingSets = Array.isArray(data.drawingSets) ? data.drawingSets.filter(d => d && d.id && Array.isArray(d.sheets)) : [];
    this.sldViews = Array.isArray(data.sldViews) ? data.sldViews.filter(v => v && typeof v.id === 'string').map(v => {
      // geometry goes into SVG markup: numbers only
      const n = (x) => (Number.isFinite(+x) ? +x : 0);
      const out = Object.assign({}, v, { name: String(v.name || 'View'), kind: v.kind === 'window' ? 'window' : 'parts' });
      if (out.kind === 'window') out.window = { x: n(v.window && v.window.x), y: n(v.window && v.window.y), w: Math.max(20, n(v.window && v.window.w)), h: Math.max(20, n(v.window && v.window.h)) };
      else out.parts = Array.isArray(v.parts) ? v.parts.filter(id => typeof id === 'string') : [];
      return out;
    }) : [];
    this.sldShapes = Array.isArray(data.sldShapes) && typeof SldShapes !== 'undefined' ? data.sldShapes.map(s => SldShapes.sanitize(s)).filter(Boolean) : [];
    this.projectType = ['retic', 'building', 'network'].includes(data.projectType) ? data.projectType : null;
    this.roadCircuits = data.roadCircuits === true;
    this.extraWorkspaces = Array.isArray(data.extraWorkspaces) ? data.extraWorkspaces.filter(w => typeof w === 'string') : [];
    this.hiddenWorkspaces = Array.isArray(data.hiddenWorkspaces) ? data.hiddenWorkspaces.filter(w => typeof w === 'string') : [];
    // The old Lighting type is Site and buildings with its designs as studies (same tabs).
    if (data.projectType === 'lighting' && typeof Workspaces !== 'undefined' && Workspaces.migrateLighting) {
      const m = Workspaces.migrateLighting(data);
      this.projectType = m.projectType; this.hiddenWorkspaces = m.hiddenWorkspaces; this.extraWorkspaces = m.extraWorkspaces; this.roadCircuits = m.roadCircuits;
    }
    // One cable library: rewrite retired names. Custom/edited library entries the project
    // uses are compared with YOUR libraries and offered, never applied silently.
    if (typeof CableLib !== 'undefined') CableLib.onProjectLoaded();
    // A loaded project may use RETIRED library entries: keep them resolvable in the pickers' lists.
    if (typeof StandardData !== 'undefined' && StandardData._hasRetired && StandardData._hasRetired()) StandardData._syncAllQuiet();
    if (typeof StandardData !== 'undefined') {
      const items = data.libraryItems || (Array.isArray(data.customCables) ? { cables: data.customCables } : null);
      if (items) setTimeout(() => StandardData.reviewProjectLibraries(items, data.libraryOrigins), 600);
    }
    // Road sections: an older project's Auto layout sections (+ section lines) and lighting designs' own strips become road sections, once.
    if (typeof RoadSections !== 'undefined') {
      try {
        const sl = this.reticulation && this.reticulation.streetLighting, st = this.planMarkup && this.planMarkup.settings;
        RoadSections.migrate(st && st.layout, sl && sl.roadDesigns, null);
        // the kiosk / manhole / trench sizes set once for the project (an older project: from what it already used)
        const fl = this.planFloors ? this.planFloors() : null, hasTr = (fl && fl.length ? fl.map(f => f.data) : [this.planMarkup]).some(d => d && (d.trenches || []).length);
        RoadSections.migrateStd(st && st.layout, hasTr);
        RoadSections.migrateVerge();
      } catch (e) { console.warn('Road sections: could not convert the older sections', e); }
    }
    this.dirty = false;
    // Re-baseline the reticulation workspace on the loaded project's data
    // (reset() above ran with the default empty reticulation).
    if (typeof Retic !== 'undefined' && Retic.onProjectChanged) {
      Retic.onProjectChanged();
    }
    if (typeof StreetLight !== 'undefined' && StreetLight.onProjectChanged) StreetLight.onProjectChanged();
    if (typeof PlanMarkup !== 'undefined' && PlanMarkup.onProjectChanged) {
      PlanMarkup.onProjectChanged();
    }
    if (typeof Interlocking !== 'undefined' && Interlocking.onProjectChanged) {
      Interlocking.onProjectChanged();
    }
    if (typeof Schedules !== 'undefined' && Schedules.onProjectChanged) {
      Schedules.onProjectChanged();
    }
    // Last: the tabs depend on the loaded type and on which workspaces hold data.
    if (typeof Workspaces !== 'undefined' && Workspaces.onProjectChanged) {
      Workspaces.onProjectChanged();
    }
  },
};

// Initialize the Plan Markup sub-store now that the AppState methods exist.
// (PLAN_DEFAULT_LAYERS comes from plan-defs.js, loaded before this file.)
AppState.planMarkup = AppState._defaultPlanMarkup();

// ── Study-result provenance ────────────────────────────────────────────────
// Expose every RESULT_SLOTS entry as an accessor over AppState._results so that
// EVERY assignment (from any run path — no compute site can be missed) records
// when and by which app version the result was produced. On load, fromJSON
// writes the backing store directly and restores the saved provenance, so a
// result computed on an older engine version reads as stale. This catches the
// case a topology hash cannot: an engine fix that changes the verdict without
// changing the network (e.g. the per-island transient-stability COI fix).
AppState._results = AppState._results || {};
AppState.resultsMeta = AppState.resultsMeta || {};   // slot -> { v, at, run }
AppState._runSeq = 0;
for (const slot of RESULT_SLOTS) {
  Object.defineProperty(AppState, slot, {
    configurable: true,
    enumerable: true,
    get() {
      const v = this._results[slot];
      return v == null ? null : v;
    },
    set(v) {
      if (v == null) {
        delete this._results[slot];
        delete this.resultsMeta[slot];
        return;
      }
      this._results[slot] = v;
      this.resultsMeta[slot] = {
        v: (typeof APP_VERSION !== 'undefined' ? APP_VERSION : null),
        at: Date.now(),
        run: ++this._runSeq,
        sig: LIVE_RESULT_SLOTS.has(slot) ? undefined : this.networkSignature(),
      };
      if (typeof StaleResults !== 'undefined' && StaleResults.refresh) StaleResults.refresh();
      if (typeof ResultView !== 'undefined') ResultView.onResult(slot);
      if (typeof Issues !== 'undefined') Issues.kick();
    },
  });
}

// ── Network signature ─────────────────────────────────────────────────────
// A hash of everything the studies read: each component's type and props
// (not its position, rotation or name), each wire's ends (not its route) and
// the study settings. A result is stamped with it when stored; when the
// network's signature no longer matches, the result is out of date. Undoing
// back to the same network matches again. Cached until the next edit
// (invalidateResults bumps _netSeq).
AppState._netSeq = 0;
AppState._sigCache = null;
// Any edit marks the project dirty: drop the cached signature too, so a path
// that edits without calling invalidateResults() is still judged afresh.
// (Collab wraps this accessor and chains to it.)
{
  let dirtyValue = AppState.dirty;
  Object.defineProperty(AppState, 'dirty', {
    configurable: true,
    enumerable: true,
    get() { return dirtyValue; },
    set(v) {
      dirtyValue = v;
      if (typeof SaveState !== 'undefined') SaveState.onDirty(v);   // the save chip + autosave (savestate.js)
      if (!v) return;
      this._sigCache = null;
      if (typeof Sync !== 'undefined') Sync.kick();   // the sync pass (sync.js)
      if (typeof Issues !== 'undefined') Issues.onEdit();   // the Issues list (issues.js)
    },
  });
}
const _SIG_SKIP_PROP = (k) => k === 'name' || k.startsWith('label_') || k.startsWith('show_');
AppState._signatureText = function () {
  const byId = (a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
  const comps = [...this.components.values()].map((c) => {
    const props = {};
    for (const k of Object.keys(c.props || {})) if (!_SIG_SKIP_PROP(k)) props[k] = c.props[k];
    return [c.id, c.type, props];
  }).sort(byId);
  const wires = [...this.wires.values()]
    .map((w) => [w.fromComponent + '|' + w.fromPort + '|' + w.toComponent + '|' + w.toPort])
    .sort(byId);
  return JSON.stringify([comps, wires, this.baseMVA, this.frequency, this.voltageFactor,
    this.cascading !== false, this.earthGrids || null, this.stabilityCases || null,
    this.dynamicMotorSchedule || null]);
};
// FNV-1a over the text, two seeds, plus its length.
AppState._hashText = function (t) {
  let a = 0x811c9dc5, b = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < t.length; i++) {
    const c = t.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x01000193) ^ (b >>> 13);
  }
  return t.length.toString(36) + '.' + (a >>> 0).toString(36) + '.' + (b >>> 0).toString(36);
};
AppState.networkSignature = function () {
  if (this._sigCache && this._sigCache.seq === this._netSeq) return this._sigCache.sig;
  const sig = this._hashText(this._signatureText());
  this._sigCache = { seq: this._netSeq, sig };
  return sig;
};

// Why a stored result is out of date: 'version' (computed on another app
// version, or saved before provenance existed), 'edited' (the network changed
// since it was computed), or null (current, or no result).
AppState.staleReason = function (slot) {
  if (this._results[slot] == null) return null;
  const m = this.resultsMeta[slot];
  if (!m || m.v !== (typeof APP_VERSION !== 'undefined' ? APP_VERSION : null)) return 'version';
  if (LIVE_RESULT_SLOTS.has(slot) || !m.sig || m.sig === '?') return null;
  return m.sig === this.networkSignature() ? null : 'edited';
};
AppState.isResultStale = function (slot) {
  return this.staleReason(slot) != null;
};

// Saved provenance: a result that was out of date because of an edit stays out
// of date on reopening (`edited`); the signature itself is not saved — it is
// taken again after the project has loaded (see _rebaseLoadedSignatures), so
// a load-time migration that touches props cannot make every result look
// out of date.
AppState._resultsMetaToJSON = function () {
  const out = {};
  for (const [slot, m] of Object.entries(this.resultsMeta || {})) {
    if (!m) continue;
    const { sig, ...rest } = m;
    if (this.staleReason(slot) === 'edited') rest.edited = true;
    out[slot] = rest;
  }
  return out;
};
AppState._rebaseLoadedSignatures = function () {
  this._netSeq++;
  for (const m of Object.values(this.resultsMeta || {})) {
    if (!m) continue;
    m.sig = m.edited ? '!edited' : '?';
    delete m.edited;
  }
  // After the load (and the migrations the open path runs straight after
  // fromJSON) has finished, take the signature the results now match.
  const adopt = () => {
    let sig = null;
    for (const m of Object.values(this.resultsMeta || {})) {
      if (m && m.sig === '?') m.sig = sig || (sig = this.networkSignature());
    }
  };
  if (typeof queueMicrotask === 'function') queueMicrotask(adopt); else adopt();
};

AppState.resultMetaInfo = function (slot) {
  return this.resultsMeta[slot] || null;
};

AppState.staleResultSlots = function () {
  return RESULT_SLOTS.filter((s) => this.isResultStale(s));
};

// The result for a slot, or null when it is stale — used to keep out-of-date
// results out of reports.
AppState.freshResult = function (slot) {
  return this.isResultStale(slot) ? null : (this._results[slot] || null);
};

// Shared "out of date — re-run" banner for a study view. Returns '' when the
// slot's result is current (or absent), so callers can prepend it blindly.
AppState.staleBannerHTML = function (slot) {
  const reason = this.staleReason(slot);
  if (!reason) return '';
  const m = this.resultsMeta[slot];
  let when = '';
  if (m && m.at) {
    try { when = ' (' + escHtml(new Date(m.at).toLocaleString()) + ')'; } catch (e) { when = ''; }
  }
  const why = reason === 'edited'
    ? 'The network has changed since these results were computed' + when + '. '
    : 'These results were computed on ' + ((m && m.v) ? escHtml(m.v) : 'an earlier version') + when
      + ', not the current version. ';
  return '<div class="stale-result-banner" role="alert" style="'
    + 'display:flex;gap:8px;align-items:flex-start;margin:0 0 10px;padding:8px 11px;'
    + 'border:1px solid #e0a800;border-radius:6px;background:#fff8e1;color:#7a5c00;'
    + 'font-size:12px;line-height:1.4">'
    + '<span style="font-size:14px">⚠</span><span><strong>Out of date.</strong> '
    + why
    + 'Re-run the study to update — they are shown for reference and are excluded from reports.'
    + '</span></div>';
};

// Snap coordinate to grid
function snapToGrid(val) {
  return Math.round(val / SNAP_SIZE) * SNAP_SIZE;
}

// A number for a value="…" attribute: anything that is not a finite number (text or markup that
// arrived in a project file where a number belongs) becomes empty.
function numAttr(v) {
  if (v === '' || v == null) return '';
  const n = Number(v);
  return Number.isFinite(n) ? String(n) : '';
}

// Ids are written into HTML/SVG attributes and selectors. The app only makes ids like `bus_12`;
// one that could carry markup comes from a tampered file or a hostile co-editor.
function isPlainId(id) {
  return (typeof id === 'string' || typeof id === 'number') && !/[<>"'&`\\\s]/.test(id);
}

// Escape a string for safe interpolation into HTML/SVG markup
function escHtml(str) {
  if (typeof str === 'string' && !/[&<>"']/.test(str)) return str;   // nothing to escape: the common case
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
