/* ProtectionPro — Plan Markup entity registry.
 *
 * One declarative registry drives the whole markup workspace: the palette,
 * the properties panel, canvas rendering, the push-to-schedules sync and the
 * CSV/DXF exports all read from here. Two domains share one engine — 'retic'
 * (outdoor reticulation, the phase-1 set) and 'building' (floor-plan
 * distribution, a starter set now / full port later). Adding entity types
 * later means adding rows here, not touching the engine.
 *
 * Colours, scales, widths and default styles below are taken from the source
 * apps (Retic Builder Pro's sitePlan styles block; Distribution Designer's
 * FP tables) so a faithful port keeps their visual conventions.
 */

const PLAN_DOMAINS = [
  { id: 'retic', name: 'Reticulation (Site)' },
  { id: 'building', name: 'Building Distribution' },
];

// Element-field key → AutoCAD LISP ATTRIB tag name. Applied generically by
// the DXF exporter/importer to any element whose type has a `dxfBlock` (a
// direct LISP block counterpart), on top of the core REF/TYPE/DBFED/CIRCUIT/
// PHASE/LOAD_VA/CABLE attribute set every device carries. A field with no
// entry here (kind/outlets/gangs/weatherproof — LISP has no attribute
// equivalent for these) isn't written as a LISP-style tag; ProtectionPro's
// own round-trip instead recovers them from a `PP_VARIANT` tag (see
// plan-dxf.js), which a plain AutoCAD/LISP reader simply ignores.
const PLAN_DXF_FIELD_TAGS = {
  watts: 'WATTS',
  lumens: 'LUMENS',
  zone: 'ZONE',
  height: 'HEIGHT',
  size: 'SIZE',
  conductor: 'CONDUCTOR',
};

/* Cables for every route come from the one cable library (STANDARD_CABLES,
 * the Libraries manager) via CableLib. A route's cable_select field names which
 * kinds it offers: `voltage` 'lv' | 'mv' (reticulation: armoured distribution
 * cables) or `uses` (building: a list of CableLib constructions). */

// The plan's DXF export: the layer of every plan item and the layout sheets (paper-space layouts of the one DXF file) it shows on.
// One table, so a layer or a sheet is changed here only. A layer's sheets are the union of its items' (an item on a layer shows
// on every sheet that layer shows on); 'all' = every sheet the file has. A sheet is written only when something on it is not 'all'.
const PLAN_DXF_SHEETS = [
  { id: 'MV', name: 'MV' }, { id: 'LV', name: 'LV' }, { id: 'SL', name: 'SL' }, { id: 'FIBRE', name: 'Fibre' }, { id: 'DUCTS', name: 'Ducts' },
  { id: 'LIGHTING', name: 'Lighting' }, { id: 'POWER', name: 'Power' }, { id: 'FIRE', name: 'Fire Detection' }, { id: 'ELV', name: 'Electronics' },
];
const PLAN_DXF_LAYERS = {
  // plan symbols (element type → [layer, sheets])
  elements: {
    minisub: ['EL_MV', ['MV', 'LV']], substation: ['EL_MV', ['MV', 'LV']], rmu: ['EL_MV', ['MV', 'LV']], kiosk: ['EL_LV', ['MV', 'LV']],
    cam: ['EL_CCTV', ['ELV']], camhub: ['EL_CCTV', ['ELV']], pole: ['EL_SL', ['SL']], erf: ['EL_ERF', ['LV']], load: ['EL_LOAD', ['LV']], manhole: ['EL_FI', ['FIBRE']],
    bd_utility: ['EL_POWER', ['MV', 'LV']], bd_transformer: ['EL_POWER', ['MV', 'LV']], bd_generator: ['EL_POWER', ['MV', 'LV']],
    bd_switchboard: ['EL_POWER', ['MV', 'LV']], bd_jb: ['EL_POWER', ['MV', 'LV']],
    bd_db: ['EL_DB', ['LV']], bd_riser: ['EL_RISER', ['MV', 'LV']],
    bd_light: ['EL_LIGHTING', ['LIGHTING']],
    bd_socket: ['EL_SOCKET', ['POWER']], bd_isolator: ['EL_ISOLATOR', ['POWER']], bd_fcu: ['EL_SMALL_POWER', ['POWER']],
    bd_switch: ['EL_SWITCH', ['POWER']], bd_outlet: ['EL_OUTLET', ['POWER']],
    bd_smoke: ['EL_FIRE', ['FIRE']], bd_heat: ['EL_FIRE', ['FIRE']], bd_firecombo: ['EL_FIRE', ['FIRE']], bd_firedetector: ['EL_FIRE', ['FIRE']],
    bd_call: ['EL_FIRE', ['FIRE']], bd_strobe: ['EL_FIRE', ['FIRE']], bd_sounder: ['EL_FIRE', ['FIRE']], bd_soundersstrobe: ['EL_FIRE', ['FIRE']],
    bd_cctv: ['EL_CCTV', ['ELV']], bd_nvr: ['EL_CCTV', ['ELV']], bd_datapoint: ['EL_DATA', ['ELV']], bd_wap: ['EL_DATA', ['ELV']],
    bd_sensor: ['EL_CONTROL', ['ELV']], bd_dali: ['EL_CONTROL', ['ELV']],
    bd_groundbar: ['EL_EARTH', ['POWER']], bd_groundpoint: ['EL_EARTH', ['POWER']],
  },
  // routes (route type → [layer, sheets]); each cable layer's labels go on <layer>_LABELS, on the same sheets
  routes: {
    mv: ['EL_MV', ['MV', 'LV']], lv: ['EL_LV', ['MV', 'LV']], service: ['EL_LV', ['MV', 'LV']], sl: ['EL_SL', ['SL']],
    street: ['EL_STREETS', 'all'], pipe: ['EL_CIVIL_PIPE', ['DUCTS']], fibreBB: ['EL_FI', ['FIBRE']], fibreErf: ['EL_FI', ['FIBRE']],
    feeder: ['EL_FEEDER', ['LV']], circuit: ['EL_FINAL_CIRCUIT', ['POWER', 'LV']], lighting_ckt: ['EL_LIGHTING_CIRCUIT', ['LIGHTING']],
    conduit: ['EL_CONDUIT', ['POWER', 'LIGHTING', 'LV']], cable_tray: ['EL_CABLE_TRAY', ['MV', 'LV']],
    data_cable: ['EL_DATA_CABLE', ['ELV']], fire_cable: ['EL_FIRE_CABLE', ['FIRE']], dali_bus: ['EL_DALI_BUS', ['ELV']],
    ground_conductor: ['EL_EARTH_CABLE', ['MV', 'LV']], power_skirting: ['EL_POWER_SKIRTING', ['POWER', 'LV']],
    fibre_duct: ['EL_FIBRE_DUCT', ['FIBRE']],
  },
  // the rest of the plan (the importer also reads the older PP_ names of these)
  fixed: {
    trench: ['EL_TRENCH', ['MV', 'LV', 'SL', 'FIBRE']], crossing: ['EL_DUCTS', ['MV', 'LV', 'SL', 'FIBRE', 'DUCTS']],   // DUCTS: a sheet of the road crossing ducts alone
    room: ['EL_ROOMS', 'all'], measurement: ['EL_DIM', 'all'], text: ['EL_TEXT', 'all'],
    wall: ['EL_WALLS', 'all'], opening: ['EL_DOORS', 'all'],   // walls (plan-walls.js): hatch + outline; doors and windows in them
    strip: ['EL_STRIP', ['DUCTS']], xpos: ['EL_CROSSING_POS', ['DUCTS']],   // for the civil engineer (civil-sheet.js): the strip the electrical services take along each road; each crossing's centre line, number and state
    cctv: ['EL_CCTV_COVERAGE', ['ELV']],   // the CCTV tab's DORI zone outlines (CctvWS.dxfZones); written only when a camera is on the plan
    wifi: ['EL_WIFI_COVERAGE', ['ELV']],   // the WiFi tab's predicted-signal contour lines (WifiWS.dxfZones); written only when an access point is on the plan
  },
  // an item type with no row: its palette group's layer, on every sheet
  fallback(kind, type, def) {
    return kind === 'route' ? ['RT_' + String(type).toUpperCase(), 'all']
      : ['EL_' + String((def && def.group) || 'MISC').toUpperCase().replace(/[^A-Z0-9]+/g, '_'), 'all'];
  },
  // [layer, sheets] of an element / route type, or of a fixed kind ('trench', 'crossing', …)
  of(kind, type, def) {
    const row = kind === 'element' ? this.elements[type] : kind === 'route' ? this.routes[type] : this.fixed[type];
    return row || this.fallback(kind, type, def);
  },
};

// CCTV camera values the CCTV tab predicts from (cctv-engine.js). A blank value falls back to the manufacturer model, else the generic camera.
const _CCTV_DEFAULTS = { libId: '', model: '', kind: 'dome', mountH: '', tilt: '', hfov: '', res: '', fps: '', codec: '', watts: '' };
const _CCTV_FIELDS = [{ key: 'name', label: 'Ref', type: 'text' }, { key: 'zone', label: 'Zone', type: 'text' },
  { key: 'libId', label: 'Manufacturer model', type: 'select', options: [{ value: '', label: 'Generic (4 MP, 100°)' }].concat(typeof VENDOR_CAMERAS !== 'undefined' ? VENDOR_CAMERAS.map(c => ({ value: c.id, label: `${c.vendor} ${c.model}` })) : []) },
  { key: 'model', label: 'Note / part number', type: 'text' },
  { key: 'kind', label: 'Type', type: 'select', options: [{ value: 'dome', label: 'Dome' }, { value: 'bullet', label: 'Bullet' }, { value: 'ptz', label: 'PTZ' }] },
  { key: 'mountH', label: 'Mounting height (blank = 2.8 m indoors, 6 m on a pole)', type: 'number', unit: 'm', min: 0.5, max: 30, step: 0.1 },
  { key: 'tilt', label: 'Tilt below horizontal (blank = 25° indoors, 20° outdoors)', type: 'number', unit: '°', min: 0, max: 90, step: 1 },
  { key: 'hfov', label: 'Horizontal field of view (blank = the model\'s)', type: 'number', unit: '°', min: 10, max: 180, step: 1 },
  { key: 'res', label: 'Resolution (blank = the model\'s)', type: 'select', options: [{ value: '', label: 'The model\'s' }, { value: '1920x1080', label: '2 MP 1920×1080' }, { value: '2688x1520', label: '4 MP 2688×1520' }, { value: '2592x1944', label: '5 MP 2592×1944' }, { value: '3840x2160', label: '8 MP 3840×2160' }] },
  { key: 'fps', label: 'Frame rate (blank = project)', type: 'number', unit: 'fps', min: 1, max: 60, step: 1 },
  { key: 'codec', label: 'Codec (blank = project)', type: 'select', options: [{ value: '', label: 'Project default' }, { value: 'h264', label: 'H.264' }, { value: 'h265', label: 'H.265' }, { value: 'h265s', label: 'H.265 + smart codec' }, { value: 'mjpeg', label: 'MJPEG' }] },
  { key: 'watts', label: 'PoE draw (blank = the model\'s)', type: 'number', unit: 'W', min: 0, max: 90, step: 0.1 }];
const PLAN_DEFS = {
  // Point elements. `fields[]` follow the Properties.renderField conventions
  // ({key,label,type,unit,options,...}); `cable_select` is a plan-specific
  // field type (a select of STANDARD_CABLES names filtered by voltage).
  elements: {
    // ── retic domain ──
    minisub: {
      name: 'Minisub / TX', domain: 'retic', group: 'Plant', color: '#3b82f6', scale: 1,
      symbol: 'square', dxf: { shape: 'square', sizeM: 2.5 }, rotatable: true,
      schedule: 'minisub', namePrefix: 'TX',
      defaults: {},
      // openPoint: the MV ring is open here (plan-mvnet.js: the network walk stops at it, drawn as a circle with a slash)
      fields: [
        { key: 'name', label: 'Name', type: 'text' },
        { key: 'rotation', label: 'Rotation', type: 'number', unit: '°', min: 0, max: 355, step: 5 },
        { key: 'openPoint', label: 'Open point at this minisub (the MV ring is open here)', type: 'checkbox' },
      ],
    },
    kiosk: {
      name: 'Kiosk', domain: 'retic', group: 'Plant', color: '#22c55e', scale: 1,
      symbol: 'square', dxf: { shape: 'square', sizeM: 1.2 }, rotatable: true,
      schedule: 'kiosk', namePrefix: 'K',
      defaults: {},
      fields: [
        { key: 'name', label: 'Name', type: 'text' },
        { key: 'rotation', label: 'Rotation', type: 'number', unit: '°', min: 0, max: 355, step: 5 },
      ],
    },
    rmu: {
      name: 'RMU', domain: 'retic', group: 'Plant', color: '#ef4444', scale: 1,
      symbol: 'square', dxf: { shape: 'square', sizeM: 1.8 }, rotatable: true,
      schedule: null, namePrefix: 'RMU',
      defaults: {},
      fields: [{ key: 'name', label: 'Name', type: 'text' }, { key: 'openPoint', label: 'Open point at this RMU (the MV ring is open here)', type: 'checkbox' }],
    },
    // A footprint drawn to scale (plan-substation.js): length × width in metres, its Type draws the rooms / bays inside.
    substation: {
      name: 'Substation', domain: 'retic', group: 'Plant', color: '#0f766e', scale: 1,
      symbol: 'substation', dxf: { shape: 'square', sizeM: 14 }, rotatable: true, trueSize: true,
      schedule: null, namePrefix: 'SS',
      defaults: { kind: 'building', lengthM: 14, widthM: 9, fenceM: 2, rooms: true, fence: true, dims: true, dimsOn: 'site', voltage: '11/0.4 kV', transformers: '' },
      desc: 'Drawn to scale: click to drop the preset size, or drag a box',
      fields: [
        { key: 'name', label: 'Name', type: 'text' },
        { key: 'kind', label: 'Type', type: 'select', options: (typeof PlanSubstation !== 'undefined' ? PlanSubstation.kindOptions() : []) },
        { key: 'lengthM', label: 'Building length', type: 'number', unit: 'm', min: 1, max: 1000, step: 0.5 },
        { key: 'widthM', label: 'Building width', type: 'number', unit: 'm', min: 1, max: 1000, step: 0.5 },
        { key: 'rotation', label: 'Rotation', type: 'number', unit: '°', min: 0, max: 359, step: 1 },
        { key: 'fenceM', label: 'Yard clearance (fence out from the footprint)', type: 'number', unit: 'm', min: 0, max: 50, step: 0.5 },
        { key: 'voltage', label: 'Voltage (MV / LV)', type: 'text' },
        { key: 'transformers', label: 'Transformers (e.g. 2 × 1000 kVA)', type: 'text' },
        { key: 'rooms', label: 'Show rooms and bays', type: 'checkbox' },
        { key: 'fence', label: 'Show yard fence', type: 'checkbox' },
        { key: 'dims', label: 'Show dimensions', type: 'checkbox' },
        { key: 'dimsOn', label: 'Dimensions on', type: 'select', options: [{ value: 'site', label: 'Overall site (fence included)' }, { value: 'building', label: 'Building footprint' }] },
      ],
    },
    pole: {
      name: 'Streetlight Pole', domain: 'retic', group: 'Street Lighting', color: '#f59e0b', scale: 1,
      symbol: 'circle', dxf: { shape: 'circle', sizeM: 0.4 }, rotatable: false,
      schedule: 'pole', namePrefix: 'P',
      defaults: {},
      fields: [{ key: 'name', label: 'Name', type: 'text' }],
    },
    erf: {
      name: 'Erf (Stand)', domain: 'retic', group: 'Consumers', color: '#6b7280', scale: 1,
      symbol: 'x', dxf: { shape: 'circle', sizeM: 0.8 }, rotatable: false,
      schedule: 'erf', namePrefix: 'ERF',
      defaults: {},
      // unserviced: a park, open space or servitude — no service, fibre duct or Demand row; Auto layout's cables go round it (PlanSync.setUnserviced)
      fields: [{ key: 'name', label: 'Erf Number', type: 'text' }, { key: 'unserviced', label: 'Unserviced (no supply; cables go round it)', type: 'checkbox' }],
    },
    // A project-defined load (pump, borehole, motor…). Its look, rating and
    // allowed supply come from a load type (plan-loads.js); `fields` here are
    // the ones bulk edit can set — the single-item panel adds type / fed-from.
    load: {
      name: 'Custom Load', domain: 'retic', group: 'Loads', color: '#0ea5e9', scale: 1,
      symbol: 'circle', dxf: { shape: 'circle', sizeM: 1.0 }, rotatable: false,
      schedule: null, namePrefix: 'LD',
      defaults: { loadType: '', fedFrom: '', kw: '', cableType: '' },
      fields: [
        { key: 'name', label: 'Name', type: 'text' },
        { key: 'kw', label: 'Power', type: 'number', unit: 'kW', min: 0, step: 0.1 },
        { key: 'cableType', label: 'Supply cable', type: 'cable_select', voltage: 'lv' },
      ],
    },
    manhole: {
      name: 'Manhole', domain: 'retic', group: 'Fibre', color: '#a855f7', scale: 1,
      symbol: 'square', dxf: { shape: 'square', sizeM: 1.0 }, rotatable: false,
      schedule: null, namePrefix: 'MH',
      defaults: {},
      fields: [{ key: 'name', label: 'Name', type: 'text' }],
    },
    cam: { name: 'CCTV Camera', domain: 'retic', group: 'Security', color: '#7c3aed', scale: 1, symbol: 'circle', dxf: { shape: 'circle', sizeM: 0.5 }, rotatable: true, schedule: null, namePrefix: 'CAM',
      defaults: _CCTV_DEFAULTS, fields: _CCTV_FIELDS },
    camhub: { name: 'CCTV Control Room / NVR', domain: 'retic', group: 'Security', color: '#6d28d9', scale: 1, symbol: 'square', dxf: { shape: 'square', sizeM: 1.0 }, rotatable: false, schedule: null, namePrefix: 'CR',
      defaults: {}, fields: [{ key: 'name', label: 'Ref', type: 'text' }] },
    // ── building domain (floor-plan distribution) ──
    // Power / distribution
    bd_utility: { name: 'Utility Intake', domain: 'building', group: 'Power', color: '#ef4444', scale: 1, symbol: 'square', dxf: { shape: 'square', sizeM: 0.8 }, rotatable: true, schedule: null, namePrefix: 'UT', defaults: {}, fields: [{ key: 'name', label: 'Name', type: 'text' }] },
    bd_transformer: { name: 'Transformer', domain: 'building', group: 'Power', color: '#f59e0b', scale: 1, symbol: 'square', dxf: { shape: 'square', sizeM: 1.2 }, rotatable: true, schedule: null, namePrefix: 'TX', defaults: {}, fields: [{ key: 'name', label: 'Name', type: 'text' }] },
    bd_generator: { name: 'Generator', domain: 'building', group: 'Power', color: '#22c55e', scale: 1, symbol: 'circle', dxf: { shape: 'circle', sizeM: 1.0 }, rotatable: true, schedule: null, namePrefix: 'GEN', defaults: {}, fields: [{ key: 'name', label: 'Name', type: 'text' }] },
    bd_db: { name: 'Distribution Board', domain: 'building', group: 'Power', color: '#8b5cf6', scale: 1, symbol: 'square', dxf: { shape: 'square', sizeM: 0.7 }, rotatable: true, schedule: null, namePrefix: 'DB', dxfBlock: 'DB', defaults: {}, fields: [{ key: 'name', label: 'Name', type: 'text' }] },
    bd_riser: { name: 'Riser', domain: 'building', group: 'Power', color: '#6366f1', scale: 1, symbol: 'circle', dxf: { shape: 'circle', sizeM: 0.4 }, rotatable: false, schedule: null, namePrefix: 'RS', dxfBlock: 'RISER', defaults: {}, fields: [{ key: 'name', label: 'Name', type: 'text' }] },
    // Switchboard = an SLD bus (+ its CBs/fuses, possibly multi-section joined
    // by a coupler/bus-duct) grouped as one board. Adopt-only (created by
    // picking a bus in "From SLD"), so it's not offered in the palette.
    bd_switchboard: { name: 'Switchboard', domain: 'building', group: 'Power', color: '#ef4444', scale: 1, symbol: 'square', dxf: { shape: 'square', sizeM: 1.5 }, rotatable: true, schedule: null, namePrefix: 'SB', adoptOnly: true, defaults: {}, fields: [{ key: 'name', label: 'Name', type: 'text' }] },
    bd_jb: { name: 'Junction Box', domain: 'building', group: 'Power', color: '#94a3b8', scale: 1, symbol: 'square', dxf: { shape: 'square', sizeM: 0.2 }, rotatable: false, schedule: null, namePrefix: 'JB', defaults: {}, fields: [{ key: 'name', label: 'Ref', type: 'text' }] },
    // Lighting — one dynamic-block family; `kind` renders the permutation.
    bd_light: {
      name: 'Light Fitting', domain: 'building', group: 'Lighting', color: '#d29922', scale: 1,
      symbol: 'circle', dxf: { shape: 'circle', sizeM: 0.3 }, rotatable: true, schedule: null, namePrefix: 'L',
      dxfBlock: 'LUMINAIRE',
      defaults: { kind: 'ceiling', watts: 20, mount: 'recessed', fluxPct: 100, mountH: 8, tilt: 0, emergPct: 0 },
      fields: [
        { key: 'name', label: 'Ref', type: 'text' },
        { key: 'kind', label: 'Type', type: 'select', options: [
          { value: 'ceiling', label: 'Ceiling / Surface' }, { value: 'downlight', label: 'Downlight' },
          { value: 'batten', label: 'Batten / Linear' }, { value: 'floodlight', label: 'Floodlight' },
          { value: 'wall', label: 'Wall / Bulkhead' }, { value: 'highbay', label: 'High-bay' },
          { value: 'area', label: 'Area / pole light' }, { value: 'emergency', label: 'Emergency' }, { value: 'exit', label: 'Exit Sign' },
        ] },
        { key: 'watts', label: 'Load', type: 'number', unit: 'W' },
        { key: 'lumens', label: 'Output', type: 'number', unit: 'lm' },
        { key: 'photoId', label: 'Luminaire (library)', type: 'photo_select' },
        { key: 'mount', label: 'Mounting', type: 'select', options: [
          { value: 'recessed', label: 'Recessed' }, { value: 'surface', label: 'Surface' }, { value: 'suspended', label: 'Suspended' },
          { value: 'pendant', label: 'Pendant at a height' }, { value: 'wall', label: 'On the wall' } ] },
        { key: 'drop', label: 'Suspension drop', type: 'number', unit: 'm', min: 0, step: 0.1 },
        { key: 'hangH', label: 'Height above floor (pendant, wall)', type: 'number', unit: 'm', min: 0.1, step: 0.1 },
        { key: 'wallAim', label: 'Wall light aim (0 down, 90 across, 180 up)', type: 'number', unit: '°', min: 0, max: 180, step: 15 },
        { key: 'fluxPct', label: 'Flux / dimming', type: 'number', unit: '%', min: 0, max: 100, step: 5 },
        { key: 'emergPct', label: 'Emergency output (0 = not on battery)', type: 'number', unit: '%', min: 0, max: 100, step: 5 },
        { key: 'mountH', label: 'Mounting height (outdoor pole / floodlight)', type: 'number', unit: 'm', min: 0.5, step: 0.5 },
        { key: 'tilt', label: 'Tilt towards front (outdoor pole / floodlight)', type: 'number', unit: '°', min: -90, max: 90, step: 5 },
      ],
    },
    // Small power
    bd_socket: {
      name: 'Socket Outlet', domain: 'building', group: 'Small Power', color: '#3b82f6', scale: 1,
      symbol: 'circle', dxf: { shape: 'circle', sizeM: 0.25 }, rotatable: false, schedule: null, namePrefix: 'S',
      dxfBlock: 'SOCKET',
      defaults: { outlets: 'single', weatherproof: false },
      fields: [
        { key: 'name', label: 'Ref', type: 'text' },
        { key: 'outlets', label: 'Outlets', type: 'select', options: [
          { value: 'single', label: 'Single' }, { value: 'double', label: 'Double' },
          { value: 'double_usb', label: 'Double + USB' }] },
        { key: 'weatherproof', label: 'Weatherproof', type: 'checkbox' },
      ],
    },
    bd_isolator: { name: 'Isolator', domain: 'building', group: 'Small Power', color: '#0ea5e9', scale: 1, symbol: 'square', dxf: { shape: 'square', sizeM: 0.25 }, rotatable: false, schedule: null, namePrefix: 'IS', dxfBlock: 'ISOLATOR', defaults: {}, fields: [{ key: 'name', label: 'Ref', type: 'text' }] },
    bd_fcu: { name: 'Fused Spur (FCU)', domain: 'building', group: 'Small Power', color: '#06b6d4', scale: 1, symbol: 'square', dxf: { shape: 'square', sizeM: 0.2 }, rotatable: false, schedule: null, namePrefix: 'FCU', defaults: {}, fields: [{ key: 'name', label: 'Ref', type: 'text' }] },
    // Switches — one dynamic-block family; `gangs` + `kind` render the permutation.
    bd_switch: {
      name: 'Switch', domain: 'building', group: 'Switches', color: '#10b981', scale: 1,
      symbol: 'circle', dxf: { shape: 'circle', sizeM: 0.2 }, rotatable: false, schedule: null, namePrefix: 'SW',
      dxfBlock: 'SWITCH',
      defaults: { gangs: '1', kind: 'standard' },
      fields: [
        { key: 'name', label: 'Ref', type: 'text' },
        { key: 'gangs', label: 'Gangs', type: 'select', options: [
          { value: '1', label: '1 gang' }, { value: '2', label: '2 gang' }, { value: '3', label: '3 gang' }] },
        { key: 'kind', label: 'Type', type: 'select', options: [
          { value: 'standard', label: '1-way' }, { value: '2way', label: '2-way' },
          { value: 'intermediate', label: 'Intermediate' }, { value: 'dimmer', label: 'Dimmer' },
          { value: 'pir', label: 'PIR / Occupancy' }, { value: 'key', label: 'Key switch' },
          { value: 'timer', label: 'Timer' }, { value: 'photocell', label: 'Photocell' },
        ] },
        { key: 'height', label: 'Mounting height (AFF)', type: 'number', unit: 'mm' },
      ],
    },
    // Circuit-device outlet point — round outlet box carrying full circuit data
    // (mirrors AutoCAD LISP's OUTLETPOINT), used where a socket/switch symbol
    // doesn't fit (e.g. a floor box or an isolator-style connection point that
    // still needs to participate in a circuit).
    bd_outlet: { name: 'Outlet Point', domain: 'building', group: 'Small Power', color: '#0284c7', scale: 1, symbol: 'circle', dxf: { shape: 'circle', sizeM: 0.2 }, rotatable: false, schedule: null, namePrefix: 'OP', dxfBlock: 'OUTLETPOINT', defaults: {}, fields: [{ key: 'name', label: 'Ref', type: 'text' }] },
    // ELV / fire / security
    bd_smoke: { name: 'Smoke Detector', domain: 'building', group: 'ELV & Fire', color: '#dc2626', scale: 1, symbol: 'circle', dxf: { shape: 'circle', sizeM: 0.3 }, rotatable: false, schedule: null, namePrefix: 'SD', dxfBlock: 'SMOKE-DETECTOR', defaults: {}, fields: [{ key: 'name', label: 'Ref', type: 'text' }, { key: 'zone', label: 'Zone', type: 'text' }] },
    bd_heat: { name: 'Heat Detector', domain: 'building', group: 'ELV & Fire', color: '#b91c1c', scale: 1, symbol: 'circle', dxf: { shape: 'circle', sizeM: 0.3 }, rotatable: false, schedule: null, namePrefix: 'HD', dxfBlock: 'HEAT-DETECTOR', defaults: {}, fields: [{ key: 'name', label: 'Ref', type: 'text' }, { key: 'zone', label: 'Zone', type: 'text' }] },
    bd_firecombo: { name: 'Smoke/Heat Combo Detector', domain: 'building', group: 'ELV & Fire', color: '#c2410c', scale: 1, symbol: 'circle', dxf: { shape: 'circle', sizeM: 0.3 }, rotatable: false, schedule: null, namePrefix: 'SHD', dxfBlock: 'SMOKE-HEAT-DETECTOR', defaults: {}, fields: [{ key: 'name', label: 'Ref', type: 'text' }, { key: 'zone', label: 'Zone', type: 'text' }] },
    bd_firedetector: { name: 'Fire Detector (generic)', domain: 'building', group: 'ELV & Fire', color: '#ea580c', scale: 1, symbol: 'circle', dxf: { shape: 'circle', sizeM: 0.3 }, rotatable: false, schedule: null, namePrefix: 'FD', dxfBlock: 'FIRE-DETECTOR', defaults: {}, fields: [{ key: 'name', label: 'Ref', type: 'text' }, { key: 'zone', label: 'Zone', type: 'text' }] },
    bd_call: { name: 'Call Point', domain: 'building', group: 'ELV & Fire', color: '#991b1b', scale: 1, symbol: 'square', dxf: { shape: 'square', sizeM: 0.2 }, rotatable: false, schedule: null, namePrefix: 'CP', defaults: {}, fields: [{ key: 'name', label: 'Ref', type: 'text' }, { key: 'zone', label: 'Zone', type: 'text' }] },
    bd_strobe: { name: 'Strobe', domain: 'building', group: 'ELV & Fire', color: '#f97316', scale: 1, symbol: 'square', dxf: { shape: 'square', sizeM: 0.2 }, rotatable: false, schedule: null, namePrefix: 'STR', dxfBlock: 'STROBE', defaults: {}, fields: [{ key: 'name', label: 'Ref', type: 'text' }, { key: 'zone', label: 'Zone', type: 'text' }] },
    bd_sounder: { name: 'Sounder', domain: 'building', group: 'ELV & Fire', color: '#fb923c', scale: 1, symbol: 'square', dxf: { shape: 'square', sizeM: 0.2 }, rotatable: false, schedule: null, namePrefix: 'SND', dxfBlock: 'SOUNDER', defaults: {}, fields: [{ key: 'name', label: 'Ref', type: 'text' }, { key: 'zone', label: 'Zone', type: 'text' }] },
    bd_soundersstrobe: { name: 'Sounder/Strobe', domain: 'building', group: 'ELV & Fire', color: '#f59e0b', scale: 1, symbol: 'square', dxf: { shape: 'square', sizeM: 0.2 }, rotatable: false, schedule: null, namePrefix: 'SS', dxfBlock: 'SOUNDER-STROBE', defaults: {}, fields: [{ key: 'name', label: 'Ref', type: 'text' }, { key: 'zone', label: 'Zone', type: 'text' }] },
    bd_cctv: { name: 'CCTV Camera', domain: 'building', group: 'ELV & Fire', color: '#7c3aed', scale: 1, symbol: 'circle', dxf: { shape: 'circle', sizeM: 0.3 }, rotatable: true, schedule: null, namePrefix: 'CAM', dxfBlock: 'CCTV', defaults: _CCTV_DEFAULTS, fields: _CCTV_FIELDS },
    bd_nvr: { name: 'NVR', domain: 'building', group: 'ELV & Fire', color: '#6d28d9', scale: 1, symbol: 'square', dxf: { shape: 'square', sizeM: 0.3 }, rotatable: false, schedule: null, namePrefix: 'NVR', dxfBlock: 'NVR', defaults: {}, fields: [{ key: 'name', label: 'Ref', type: 'text' }, { key: 'zone', label: 'Zone', type: 'text' }] },
    bd_datapoint: { name: 'Data Outlet', domain: 'building', group: 'ELV & Fire', color: '#db2777', scale: 1, symbol: 'square', dxf: { shape: 'square', sizeM: 0.2 }, rotatable: false, schedule: null, namePrefix: 'DP', defaults: {}, fields: [{ key: 'name', label: 'Ref', type: 'text' }] },
    bd_wap: { name: 'Wireless AP', domain: 'building', group: 'ELV & Fire', color: '#0e7490', scale: 1, symbol: 'circle', dxf: { shape: 'circle', sizeM: 0.3 }, rotatable: false, schedule: null, namePrefix: 'AP',
      // The WiFi tab predicts from these (wifi-engine.js): Tx power and antenna gain per radio, the channel (blank = Auto), PoE draw.
      defaults: { libId: '', model: '', tx: '', gain: '', channel: '', mountH: 2.7, watts: '' },   // libId: a new one takes the WiFi tab's *New access points use* (PLAN_DEFS.defaults)
      fields: [{ key: 'name', label: 'Ref', type: 'text' },
        { key: 'libId', label: 'Manufacturer model', type: 'select', options: [{ value: '', label: 'Generic (17 dBm, 4 dBi)' }].concat(typeof VENDOR_APS !== 'undefined' ? VENDOR_APS.map(a => ({ value: a.id, label: `${a.vendor} ${a.model}` })) : []) },
        { key: 'model', label: 'Note / part number', type: 'text' },
        { key: 'tx', label: 'Tx power (blank = the model\'s)', type: 'number', unit: 'dBm', min: 0, max: 30, step: 1 },
        { key: 'gain', label: 'Antenna gain (blank = the model\'s)', type: 'number', unit: 'dBi', min: 0, max: 15, step: 0.5 },
        { key: 'channel', label: 'Channel (blank = Auto)', type: 'number', min: 1, max: 233, step: 1 },
        { key: 'mountH', label: 'Mounting height', type: 'number', unit: 'm', min: 0, max: 20, step: 0.1 },
        { key: 'watts', label: 'PoE draw (blank = the model\'s)', type: 'number', unit: 'W', min: 0, max: 90, step: 0.1 }] },
    // Control
    bd_sensor: { name: 'Occupancy Sensor', domain: 'building', group: 'Control', color: '#e11d48', scale: 1, symbol: 'circle', dxf: { shape: 'circle', sizeM: 0.25 }, rotatable: false, schedule: null, namePrefix: 'PIR', defaults: {}, fields: [{ key: 'name', label: 'Ref', type: 'text' }] },
    bd_dali: { name: 'DALI Controller', domain: 'building', group: 'Control', color: '#db2777', scale: 1, symbol: 'square', dxf: { shape: 'square', sizeM: 0.3 }, rotatable: true, schedule: null, namePrefix: 'DAL', defaults: {}, fields: [{ key: 'name', label: 'Ref', type: 'text' }] },
    // Earthing
    bd_groundbar: { name: 'Earth Bar', domain: 'building', group: 'Earthing', color: '#65a30d', scale: 1, symbol: 'square', dxf: { shape: 'square', sizeM: 0.3 }, rotatable: true, schedule: null, namePrefix: 'EB', dxfBlock: 'GROUNDBAR', defaults: {}, fields: [{ key: 'name', label: 'Ref', type: 'text' }, { key: 'size', label: 'Size', type: 'text' }] },
    bd_groundpoint: { name: 'Earth Point', domain: 'building', group: 'Earthing', color: '#4d7c0f', scale: 1, symbol: 'circle', dxf: { shape: 'circle', sizeM: 0.25 }, rotatable: false, schedule: null, namePrefix: 'EP', dxfBlock: 'GROUNDPOINT', defaults: {}, fields: [{ key: 'name', label: 'Ref', type: 'text' }, { key: 'conductor', label: 'Conductor', type: 'text' }] },
  },

  // Linear routes (polyline; endpoints may snap to elements).
  routes: {
    mv: {
      name: 'MV Cable', domain: 'retic', color: '#ef4444', width: 2, lineStyle: 'solid',
      cableVoltage: 'mv', schedule: null, requiresEndpoints: false,
      defaults: { cableType: '' },
      fields: [{ key: 'cableType', label: 'Cable Type', type: 'cable_select', voltage: 'mv' }],
    },
    lv: {
      name: 'LV Feeder', domain: 'retic', color: '#3b82f6', width: 2, lineStyle: 'solid',
      cableVoltage: 'lv', schedule: 'feeder', requiresEndpoints: true,
      defaults: { cableType: '' },
      fields: [{ key: 'cableType', label: 'Cable Type', type: 'cable_select', voltage: 'lv' }],
    },
    service: {
      name: 'Service Cable', domain: 'retic', color: '#22c55e', width: 1.5, lineStyle: 'solid',
      cableVoltage: 'lv', schedule: 'service', requiresEndpoints: true,
      defaults: { cableType: '' },
      fields: [{ key: 'cableType', label: 'Cable Type', type: 'cable_select', voltage: 'lv' }],
    },
    sl: {
      name: 'Street Lighting', domain: 'retic', color: '#f59e0b', width: 1.5, lineStyle: 'solid',
      cableVoltage: 'lv', schedule: 'sl', requiresEndpoints: false,
      defaults: { cableType: '' },
      fields: [{ key: 'cableType', label: 'Cable Type', type: 'cable_select', voltage: 'lv' }],
    },
    // A street centreline: information only (no take-off). Auto layout reads these with the erf boundaries.
    street: {
      name: 'Road centreline', domain: 'retic', color: '#64748b', width: 3, lineStyle: 'dashed',
      cableVoltage: null, schedule: null, requiresEndpoints: false, noTakeoff: true,
      defaults: {},
      fields: [{ key: 'name', label: 'Road name', type: 'text' },
        { key: 'section', label: 'Road section', type: 'select', get options() { return typeof RoadSections !== 'undefined' ? RoadSections.options(true) : [{ value: '', label: 'Default' }]; } },
        { key: 'width', label: 'Reserve width (m, blank = from the road section)', type: 'number', unit: 'm', min: 6, max: 40, step: 0.5 }, { key: 'carriageW', label: 'Carriageway width (m, 0 = from the road section)', type: 'number', unit: 'm', min: 0, max: 40, step: 0.5 }, { key: 'cwOffset', label: 'Carriageway offset (m, + = left)', type: 'number', unit: 'm', min: -20, max: 20, step: 0.5 }],
    },
    // a water, sewer or stormwater pipe whose position is known: information only, the clearance check measures against it (civil-pipes.js)
    pipe: {
      name: 'Civil pipe (known)', domain: 'retic', color: '#0e7490', width: 2, lineStyle: 'dashed',
      cableVoltage: null, schedule: null, requiresEndpoints: false, noTakeoff: true,
      defaults: { svc: 'w' },
      fields: [{ key: 'svc', label: 'Service', type: 'select', options: [{ value: 'w', label: 'Water' }, { value: 's', label: 'Sewer' }, { value: 'd', label: 'Stormwater' }, { value: 'o', label: 'Other' }] },
        { key: 'od', label: 'Outside diameter (mm, blank = not known)', type: 'number', unit: 'mm', min: 0, max: 3000, step: 5 }],
    },
    fibreBB: {
      name: 'Fibre Backbone', domain: 'retic', color: '#a855f7', width: 1.5, lineStyle: 'dashed',
      cableVoltage: null, schedule: null, requiresEndpoints: false,
      defaults: { cableType: '' }, fields: [],
    },
    fibreErf: {
      name: 'Fibre Drop', domain: 'retic', color: '#db2777', width: 1, lineStyle: 'solid',          // pink: reads apart from the purple backbone (trunk) and from the green services / blue LV
      cableVoltage: null, schedule: null, requiresEndpoints: false,
      defaults: { cableType: '' }, fields: [],
    },
    // ── building domain routes ── (cables from the one library, filtered by
    //    construction per route type — see the cable_select `uses`)
    // (DXF layers and layout sheets of every type: PLAN_DXF_LAYERS above)
    feeder: { name: 'Feeder', domain: 'building', color: '#ef4444', width: 2.5, lineStyle: 'solid', cableVoltage: 'lv', schedule: null, requiresEndpoints: true, defaults: { cableType: '' }, fields: [{ key: 'cableType', label: 'Cable Type', type: 'cable_select', uses: ['armoured-lv', 'single'] }] },
    circuit: { name: 'Final Circuit', domain: 'building', color: '#3b82f6', width: 1.5, lineStyle: 'solid', cableVoltage: 'lv', schedule: null, requiresEndpoints: false, defaults: { cableType: '' }, fields: [{ key: 'cableType', label: 'Cable Type', type: 'cable_select', uses: ['te', 'single', 'surfix', 'armoured-lv'] }] },
    lighting_ckt: { name: 'Lighting Circuit', domain: 'building', color: '#eab308', width: 1.5, lineStyle: 'solid', cableVoltage: 'lv', schedule: null, requiresEndpoints: false, defaults: { cableType: '' }, fields: [{ key: 'cableType', label: 'Cable Type', type: 'cable_select', uses: ['te', 'surfix', 'single'] }] },
    conduit: { name: 'Conduit', domain: 'building', color: '#64748b', width: 2, lineStyle: 'solid', cableVoltage: null, schedule: null, requiresEndpoints: false, defaults: {}, fields: [] },
    cable_tray: { name: 'Cable Tray', domain: 'building', color: '#475569', width: 3, lineStyle: 'solid', cableVoltage: null, schedule: null, requiresEndpoints: false, defaults: {}, fields: [] },
    data_cable: { name: 'Data Cable', domain: 'building', color: '#db2777', width: 1, lineStyle: 'dashed', cableVoltage: null, schedule: null, requiresEndpoints: false, defaults: {}, fields: [] },
    fire_cable: { name: 'Fire Cable', domain: 'building', color: '#dc2626', width: 1.5, lineStyle: 'dashed', cableVoltage: null, schedule: null, requiresEndpoints: false, defaults: {}, fields: [] },
    dali_bus: { name: 'DALI Bus', domain: 'building', color: '#db2777', width: 1, lineStyle: 'dashed', cableVoltage: null, schedule: null, requiresEndpoints: false, defaults: { cableType: '' }, fields: [{ key: 'cableType', label: 'Cable Type', type: 'cable_select', uses: ['control'] }] },
    ground_conductor: { name: 'Earth Conductor', domain: 'building', color: '#65a30d', width: 1.5, lineStyle: 'dashed', cableVoltage: null, schedule: null, requiresEndpoints: false, defaults: {}, fields: [] },
    // Power skirting / dado trunking, and fibre duct containment — separate
    // from the data_cable route, which is the cable riding inside the duct.
    power_skirting: { name: 'Power Skirting', domain: 'building', color: '#78716c', width: 2.5, lineStyle: 'dashed', cableVoltage: null, schedule: null, requiresEndpoints: false, defaults: {}, fields: [] },
    fibre_duct: { name: 'Fibre Duct', domain: 'building', color: '#a855f7', width: 3, lineStyle: 'dashed', cableVoltage: null, schedule: null, requiresEndpoints: false, defaults: {}, fields: [] },
  },

  // Trench excavation bands (open polyline drawn as a band of real width).
  trenchTypes: {
    'MV': { name: 'MV Trench', color: 'rgba(220,38,38,0.5)', width: 0.6, depth: 1.0 },
    'LV/SL': { name: 'LV/SL Trench', color: 'rgba(37,99,235,0.38)', width: 0.5, depth: 0.8 },
    'MV/LV/SL': { name: 'Combined Trench', color: 'rgba(124,58,237,0.38)', width: 0.9, depth: 1.0 },
    'FI': { name: 'Fibre Trench', color: 'rgba(245,146,0,0.38)', width: 0.3, depth: 0.6 },
  },

  // road crossing ducts: colour and drawn width (px) per size, so a 160 mm (MV) sleeve reads apart from a 110 mm one
  crossings: { sizes: ['110', '160'], defaultSize: '110', color: '#f97316',
    style: { '110': { color: '#f97316', width: 2.5 }, '160': { color: '#b91c1c', width: 4.5 } } },

  // Closed-polygon zones (rooms / areas). Used for area take-off and the lux
  // model. Available in both domains.
  room: {
    fill: 'rgba(56,189,248,0.14)', stroke: '#0ea5e9',
    defaults: { name: 'Room' },
    fields: [{ key: 'name', label: 'Name', type: 'text' }],
  },

  // SLD component types that can be adopted into the building plan (placed
  // "From SLD"), mapped to the building symbol they render as.
  sldLinkTypes: {
    distribution_board: 'bd_db',
    transformer: 'bd_transformer',
    generator: 'bd_generator',
    utility: 'bd_utility',
    bus: 'bd_switchboard',   // a bus (+ its CBs) adopts as a Switchboard
  },

  annotations: {
    text: {
      defaults: { text: 'Note', fontSize: 14, color: '#111827' },
      fields: [
        { key: 'text', label: 'Text', type: 'text' },
        { key: 'fontSize', label: 'Size', type: 'number', unit: 'px' },
        { key: 'color', label: 'Colour', type: 'text' },
      ],
    },
    measurement: { color: '#0ea5e9' },
  },

  // ─── Lookup / helper API (consumed by the engine, palette, props, exports) ───

  element(type) { return this.elements[type] || null; },
  route(type) { return this.routes[type] || null; },

  // A property just set on an element by hand: fill in what follows from it. Returns true
  // when other fields changed (the panel re-renders). A light made Wall / bulkhead goes on
  // the wall (2.4 m, aimed down); one taken off that type comes off the wall.
  afterPropSet(item, key) {
    if (item && item.type === 'substation' && typeof PlanSubstation !== 'undefined') return PlanSubstation.afterPropSet(item, key);
    if (key === 'openPoint' && typeof PlanMvNet !== 'undefined') { PlanMvNet.invalidate(); return true; }   // the ring splits somewhere else: neighbours and tags change
    if (!item || item.type !== 'bd_light' || key !== 'kind') return false;
    const p = item.props = item.props || {};
    if (p.kind === 'wall') {
      if (p.mount === 'wall') return false;
      p.mount = 'wall';
      if (!(Number(p.hangH) > 0)) p.hangH = 2.4;
      if (p.wallAim == null || p.wallAim === '') p.wallAim = 0;
      return true;
    }
    if (p.mount === 'wall') { p.mount = (p.kind === 'floodlight' || p.kind === 'area') ? 'surface' : 'recessed'; return true; }
    return false;
  },

  // Default props object for a freshly placed element/route of `type`.
  // The ring colour of an access point's manufacturer model (VENDOR_APS `border`), or null.
  apBorder(el) {
    const id = el && el.props && el.props.libId, a = id && typeof VENDOR_APS !== 'undefined' ? VENDOR_APS.find(x => x.id === id) : null;
    return (a && a.border) || null;
  },
  // `at` (plan point, optional): a light fitting placed in an outdoor area starts as an Area / pole light.
  defaults(type, at) {
    const d = (this.elements[type] || this.routes[type] || {}).defaults;
    const out = d ? { ...d } : {};
    if (type === 'bd_light' && at && typeof AreaCalc !== 'undefined' && AreaCalc.outdoorAt(at)) { out.kind = 'area'; out.mount = 'surface'; }
    // Emergency luminaire / exit sign rows of the Lighting tab arm the place tool with their kind.
    if (type === 'bd_light' && typeof PlanTools !== 'undefined' && PlanTools.opts && PlanTools.opts.lightKind) { out.kind = PlanTools.opts.lightKind; out.mount = 'surface'; }
    // A light fitting takes the project's luminaire (the one picked in Lighting's Luminaires step).
    if (type === 'bd_light' && typeof LightingWS !== 'undefined' && LightingWS.placeDefaults) LightingWS.placeDefaults(out);
    // An access point takes the WiFi tab's model (Model › New access points use).
    if (type === 'bd_wap') { const w = typeof AppState !== 'undefined' && AppState.planMarkup && AppState.planMarkup.settings && AppState.planMarkup.settings.wifi; if (w && w.apModel) out.libId = w.apModel; }
    return out;
  },

  // Resolved fill colour for an element type, honoring project style overrides.
  elementColor(type, styles) {
    const ov = styles && styles.elementColors && styles.elementColors[type];
    return ov || (this.elements[type] && this.elements[type].color) || '#6b7280';
  },
  routeColor(type, styles) {
    const ov = styles && styles.routeColors && styles.routeColors[type];
    return ov || (this.routes[type] && this.routes[type].color) || '#3b82f6';
  },

  // Palette groups for a domain: [{label, items:[{type, kind, name, color}]}].
  paletteGroups(domain) {
    const groups = new Map();
    const push = (label, item) => {
      if (!groups.has(label)) groups.set(label, []);
      groups.get(label).push(item);
    };
    if (domain === 'retic') {
      push('Detect', { type: 'erfdetect', kind: 'erfdetect', name: 'Detect erven', color: this.elements.erf.color, desc: 'Find every closed erf on the DXF / plan image, or click inside one' });
      push('Detect', { type: 'layout', kind: 'layout', name: 'Auto layout', color: '#16a34a', desc: 'Erf markers, kiosks, mini-sub, LV / MV, fibre and shared road crossings from the erven and the road centrelines' });
      push('Detect', { type: 'sllayout', kind: 'sllayout', name: 'Street lighting layout', color: '#f59e0b', desc: 'The street-light cables: poles in circuits from the kiosks you pick or place, sized by the street-light checks, with trenches and crossings; the circuits go to Street lighting' });
    }
    if (domain === 'building') {
      push('Detect', { type: 'firezone', kind: 'firezone', name: 'Fire zones', color: '#dc2626', desc: 'Draw each fire zone round the rooms it covers; fire devices take its name' });
      push('Detect', { type: 'firedesign', kind: 'firedesign', name: 'Auto fire detection', color: '#b91c1c', desc: 'Detectors, call points and sounders for every room on this floor, with the coverage proof and checks' });
    }
    if (domain === 'retic' || domain === 'building') {
      // The solar tools (Roof, Roof editor, Keep-out, Place array, aisles, Design parameters) live in the Solar mode's toolbar (solar-bar.js).
    }
    for (const [type, def] of Object.entries(this.elements)) {
      if (def.domain !== domain || def.adoptOnly) continue;   // adopt-only types are placed via "From SLD"
      if (type === 'load') {                                  // one palette item per project load type
        const lt = (typeof PlanLoads !== 'undefined') ? PlanLoads.list() : [];
        for (const t of lt) push('Loads', { type, kind: 'element', name: t.name, color: t.color, loadType: t.id });
        continue;
      }
      push(def.group || 'Other', { type, kind: 'element', name: def.name, color: def.color, ...(def.desc ? { desc: def.desc } : {}) });
    }
    for (const [type, def] of Object.entries(this.routes)) {
      if (def.domain !== domain) continue;
      push('Routes', { type, kind: 'route', name: def.name, color: def.color });
    }
    if (domain === 'retic' || domain === 'building') {
      for (const [type, def] of Object.entries(this.trenchTypes)) {
        push('Trenches', { type, kind: 'trench', name: def.name, color: def.color });
      }
      push('Other', { type: 'crossing', kind: 'crossing', name: 'Road Crossing', color: this.crossings.color });
    }
    // Rooms and walls: the Space group of a Building plan (PlanSpace.paletteHtml, in plan-ui.js); areas, fences and
    // escape routes are drawn on the Lighting tab (lightingTools below).
    push('Annotate', { type: 'text', kind: 'text', name: 'Text', color: '#111827' });
    push('Annotate', { type: 'measurement', kind: 'measurement', name: 'Measure', color: this.annotations.measurement.color });
    push('Annotate', { type: 'area', kind: 'measurement', name: 'Measure area', color: this.annotations.measurement.color });
    return [...groups.entries()].map(([label, items]) => ({ label, items }));
  },

  // The Lighting tab's drawing tools: zones the lighting is calculated over.
  lightingTools() {
    return [
      { type: 'draw', kind: 'draw', name: 'Draw', color: this.room.stroke, desc: 'The building’s outside walls (Envelope), walls, a room, a rectangle or a shape' },
      { type: 'detect', kind: 'spacedetect', name: 'Detect', color: this.room.stroke, desc: 'Walls, rooms and doors from the architect’s DXF, or rooms from a plan image' },
      { type: 'door', kind: 'wallopening', name: 'Openings', color: '#475569', desc: 'Doors, windows and openings: click on a wall' },
      { type: 'outdoor', kind: 'room', name: 'Outdoor area', color: '#16a34a', desc: 'Car park, yard, walkway: drag a rectangle or click the corners. Buildings inside it are cut out' },
      { type: 'perimeter', kind: 'perimeter', name: 'Fence / perimeter', color: '#7c3aed', desc: 'Vertical lux along a line' },
      { type: 'sportsfield', kind: 'sportsfield', name: 'Sports field', color: '#15803d', desc: 'Click the centre spot' },
      { type: 'obtrusive', kind: 'perimeter', name: 'Obtrusive light check', color: '#b45309', desc: 'Property line, windows or a road' },
      { type: 'escape', kind: 'perimeter', name: 'Escape route', color: '#dc2626', desc: 'Emergency lux along the route' },
      { kind: 'roomschedule', type: 'roomschedule', name: 'Room schedule', color: '#0f766e', desc: 'Every room in one table: use, ceiling and escape route, one room or many at once; CSV' },
    ];
  },

  // Canvas symbol renderer for a point element, in WORLD units (metres if
  // calibrated). The engine sets up the transform + stroke scale; this just
  // paints the glyph centred at (0,0). `opts`: {sizePx, color, selected}.
  // sizePx is the fallback size to use when the plan is not calibrated
  // (no metres-per-pixel), so glyphs stay visible.
  drawElement(ctx, def, opts) {
    const color = opts.color || (def && def.color) || '#6b7280';
    const shape = (def && def.symbol) || 'circle';
    const r = opts.sizePx;
    ctx.lineWidth = opts.strokeW;
    ctx.strokeStyle = color;
    ctx.fillStyle = opts.selected ? color : (color + '33'); // 20% alpha fill
    if (shape === 'square') {
      ctx.beginPath();
      ctx.rect(-r, -r, r * 2, r * 2);
      ctx.fill(); ctx.stroke();
    } else if (shape === 'x') {
      ctx.beginPath();
      ctx.moveTo(-r, -r); ctx.lineTo(r, r);
      ctx.moveTo(-r, r); ctx.lineTo(r, -r);
      ctx.stroke();
    } else { // circle
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fill(); ctx.stroke();
    }
  },
};

// The load types a new project starts with (plan-loads.js owns the rest).
const PLAN_DEFAULT_LOAD_TYPES = [{
  id: 'pump', name: 'Pump', letter: 'P', color: '#0ea5e9', kw: 15, volt: 400, phases: 3, pf: 0.85, diversity: 1,
  start: 'Star-delta', duty: 'Continuous', supply: { minisub: true, kiosk: true },
}];

// Discipline layers (from Retic Builder's sitePlan.drawings defaults). These
// filter what is emphasized per sheet; entities are matched by TYPE, so an
// entity can appear (dimmed) on non-primary layers.
const PLAN_DEFAULT_LAYERS = [
  {
    id: 'mv', name: 'MV Reticulation', discipline: 'mv', color: '#ef4444',
    visibleElementTypes: ['substation', 'minisub', 'rmu'], routeTypes: ['mv'],
    trenchTypes: ['MV', 'MV/LV/SL'], showCrossings: true, drawingNo: '', revision: '',
  },
  {
    id: 'lv', name: 'LV Reticulation', discipline: 'lv', color: '#3b82f6',
    visibleElementTypes: ['substation', 'minisub', 'kiosk', 'erf', 'load'], routeTypes: ['lv', 'service', 'street'],
    trenchTypes: ['LV/SL', 'MV/LV/SL'], showCrossings: true, drawingNo: '', revision: '',
  },
  {
    id: 'trenching', name: 'Trenching Layout', discipline: 'trenching', color: '#7c3aed',
    visibleElementTypes: ['substation', 'minisub', 'kiosk', 'manhole', 'rmu'], routeTypes: [],
    trenchTypes: ['MV', 'LV/SL', 'MV/LV/SL', 'FI'], showCrossings: true, drawingNo: '', revision: '',
  },
  {
    id: 'fibre', name: 'Fibre Layout', discipline: 'fibre', color: '#f59e0b',
    visibleElementTypes: ['manhole', 'erf'], routeTypes: ['fibreBB', 'fibreErf', 'street'],
    trenchTypes: ['FI'], showCrossings: false, drawingNo: '', revision: '',
  },
  {
    id: 'sl', name: 'Street Lighting', discipline: 'sl', color: '#22c55e',
    visibleElementTypes: ['pole', 'kiosk'], routeTypes: ['sl'],
    trenchTypes: ['LV/SL'], showCrossings: false, drawingNo: '', revision: '',
  },
  {
    id: 'cctv', name: 'CCTV', discipline: 'cctv', color: '#7c3aed',
    visibleElementTypes: ['cam', 'camhub', 'pole'], routeTypes: ['data_cable', 'fibreErf'],
    trenchTypes: ['FI'], showCrossings: false, drawingNo: '', revision: '',
  },
  {
    id: 'loads', name: 'Custom Loads', discipline: 'loads', color: '#0ea5e9',
    visibleElementTypes: ['minisub', 'kiosk', 'erf', 'load', 'load:pump'], routeTypes: ['loadfeed', 'lv', 'service'],
    trenchTypes: [], showCrossings: false, drawingNo: '', revision: '',
  },
  // Building-distribution discipline layers (used when the Building domain is active)
  {
    id: 'b_power', name: 'Power Distribution', discipline: 'building', color: '#ef4444',
    visibleElementTypes: ['bd_utility', 'bd_transformer', 'bd_generator', 'bd_db', 'bd_riser', 'bd_jb'],
    routeTypes: ['feeder'], trenchTypes: [], showCrossings: false, drawingNo: '', revision: '',
  },
  {
    id: 'b_circuits', name: 'Final Circuits', discipline: 'building', color: '#3b82f6',
    visibleElementTypes: ['bd_db', 'bd_socket', 'bd_isolator', 'bd_fcu'],
    routeTypes: ['circuit'], trenchTypes: [], showCrossings: false, drawingNo: '', revision: '',
  },
  {
    id: 'b_lighting', name: 'Lighting', discipline: 'building', color: '#eab308',
    visibleElementTypes: ['bd_light', 'bd_switch'],
    routeTypes: ['lighting_ckt'], trenchTypes: [], showCrossings: false, drawingNo: '', revision: '',
  },
  {
    id: 'b_containment', name: 'Cable Containment', discipline: 'building', color: '#475569',
    visibleElementTypes: ['bd_riser', 'bd_jb'], routeTypes: ['conduit', 'cable_tray', 'power_skirting', 'fibre_duct'],
    trenchTypes: ['MV', 'LV/SL', 'MV/LV/SL', 'FI'], showCrossings: true, drawingNo: '', revision: '',
  },
  {
    id: 'b_elv', name: 'ELV & Fire', discipline: 'building', color: '#7c3aed',
    visibleElementTypes: ['bd_smoke', 'bd_heat', 'bd_firecombo', 'bd_firedetector', 'bd_call', 'bd_strobe',
      'bd_sounder', 'bd_soundersstrobe', 'bd_cctv', 'bd_nvr', 'bd_datapoint', 'bd_wap'],
    routeTypes: ['data_cable', 'fire_cable'], trenchTypes: [], showCrossings: false, drawingNo: '', revision: '',
  },
  {
    id: 'b_control', name: 'Control', discipline: 'building', color: '#db2777',
    visibleElementTypes: ['bd_sensor', 'bd_dali'], routeTypes: ['dali_bus'],
    trenchTypes: [], showCrossings: false, drawingNo: '', revision: '',
  },
  {
    id: 'b_earthing', name: 'Earthing', discipline: 'building', color: '#65a30d',
    visibleElementTypes: ['bd_groundbar', 'bd_groundpoint'], routeTypes: ['ground_conductor'],
    trenchTypes: [], showCrossings: false, drawingNo: '', revision: '',
  },
];

// Seed styles (Retic Builder's sitePlan.styles). A project overrides sparsely
// via planMarkup.styles; precedence is `styles.X ?? PLAN_DEFS default`.
const PLAN_DEFAULT_STYLES = {
  elementColors: {
    kiosk: '#22c55e', minisub: '#3b82f6', manhole: '#a855f7',
    pole: '#f59e0b', rmu: '#ef4444', erf: '#6b7280', substation: '#0f766e',
  },
  elementScales: { kiosk: 1, minisub: 1, manhole: 1, pole: 1, rmu: 1, erf: 1 },
  routeColors: {
    mv: '#ef4444', lv: '#3b82f6', service: '#22c55e',
    fibreBB: '#a855f7', fibreErf: '#db2777', sl: '#f59e0b',
  },
  defaultCableTypes: { mv: '', lv: '', service: '', sl: '' },
  routeLineStyles: {
    mv: 'solid', lv: 'solid', service: 'solid',
    fibreBB: 'dashed', fibreErf: 'solid', sl: 'solid',
  },
  routeLabelPosition: 'along',
};
