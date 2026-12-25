/* ProtectionPro — Constants & Configuration */

// Bump on any engine change that alters analysis results — saved study
// verdicts are provenance-stamped with this (state.js) and flagged stale on
// load. V5: 2026-07 calculation-verification P3 remediation (capacitor Q∝V²,
// fuse-curve clearing, CB thermal k/(M²−1), YNyn Z0 through-path, duty-check
// asym/making, CT knee, q-factor pole pairs, GS mismatch check, …).
// V6: time-series / quasi-dynamic load flow (BACKLOG item 4) — new study
// type, no change to any existing engine's results.
// V8: load-flow reactive-limit netting on mixed buses + signed-pf inverter
// mode + PV↔PQ clamp-latch (EE_REVIEW_INVERTER_REACTIVE_JACOBIAN.md #5-#7),
// overhead cable ampacity ambient scaler (#9) — all change computed results
// for existing projects using those features (mixed-bus regulators, negative
// pf, overhead cables sized at a non-40°C ambient).
// App version = 1.<PR number>b — set to the number of the PR that ships the change
// (CLAUDE.md › Development Workflow). It also stamps saved study results, so
// every bump marks results from older builds as stale.
const APP_VERSION = '2.873';

// Way poles (DB schedule, GA, drawings): '1P' live + neutral; '2P' live + neutral, or two
// phases (L–L) when `phase` is a pair RW / WB / BR; '3P' R W B; '4P' R W B + neutral.
// Legacy ways hold only 1P / 3P, so every helper reads a missing field as before.
const WAY_LL_PHASES = ['RW', 'WB', 'BR'];
function wayIsLL(c) { return !!c && c.poles === '2P' && WAY_LL_PHASES.includes(c.phase); }
function wayIs3(c) { return !!c && (c.poles === '3P' || c.poles === '4P' || c.phase === 'RWB'); }
// Not single-phase: three-phase, or two phases line-to-line.
function wayIsMulti(c) { return wayIs3(c) || wayIsLL(c); }
function wayPoleCount(c) {
  if (!c) return 1;
  const n = parseInt(String(c.poles || ''), 10);
  return n >= 1 && n <= 4 ? n : (wayIs3(c) ? 3 : 1);
}
// R / W / B for a single-phase way, 'RWB' for anything on more than one phase.
function wayPhaseKey(c) { return wayIsMulti(c) ? 'RWB' : ((c && c.phase) || 'R'); }
// What the schedule and drawings print: R, R–W, RWB.
function wayPhaseLabel(c) { return wayIsLL(c) ? c.phase[0] + '–' + c.phase[1] : wayIs3(c) ? 'RWB' : ((c && c.phase) || 'R'); }

const GRID_SIZE = 20;
const SNAP_SIZE = 20;
const MIN_ZOOM = 0.1;
const MAX_ZOOM = 5;
const ZOOM_STEP = 0.1;
const DEFAULT_BASE_MVA = 100;
const DEFAULT_FREQUENCY = 50;
// IEC 60909-0 Table 1 voltage factor c for maximum short-circuit currents.
// 1.10 is standard for MV/HV and modern +10 % LV systems; set to 1.0 to
// reproduce bolted-fault / V=1.0 studies that omit the voltage factor.
const DEFAULT_VOLTAGE_FACTOR = 1.10;

const API_BASE = '/api';

// ─── Standard Cable Library ───
// Typical MV/LV XLPE cable data per IEC 60502 / SANS 1339
// Values: AC resistance at 90°C conductor temperature (derived from IEC 60228
// 20°C DC values × temperature factor: Cu ×1.275, Al ×1.282; PVC entries at
// 70°C: ×1.20), trefoil formation. X values at 50 Hz.
// EXCEPTION (XLPE) — all XLPE entries: R = a.c. 90 °C value from IEC 60228 R20 × Annex B factor × IEC 60287-1-1 skin/proximity effect
// (insulation thickness IEC 60502-1 Table 6 = SANS 1507-4 Table 9 for LV, IEC 60502-2 Table 6 for 11 kV = 6/10, 22 kV = 12/20, 33 kV = 18/30 as the
// nearest class; MV cores treated as circular, LV as shaped). LV XLPE X = SANS 10142-1 Table D.1; MV X unchanged (no standard here).
// LV XLPE ratings (incl. 2c services, which reuse the 4-core value) = IEC 60364-5-52:2009 Table B.52.5, method C (on a wall /
// clipped direct, 3 loaded conductors, 90 °C, 30 °C air) — the counterpart of SANS 10142-1 "clipped direct" used for PVC.
// 11 and 22 kV ratings = IEC 60502-2 Annex B Tables B.6 / B.7 (3-core XLPE, armoured, in air, 30 °C — the app derates for the
// installation); 33 kV is outside Annex B (up to 18/30 kV) and keeps its old ratings. Cu 11 kV 300/400 mm² take CBI-electric
// Type A's lower in-air figure (592/678 A). MV X = worst case (highest) of CBI-electric SANS 1339 datasheets (Type A/B, 11/22/33 kV),
// Aberdare (from its tabulated impedance) and Torrent IS 7098 (11 kV); Polycab (AS/NZS) and IEC TR 60909-2 single-core data excluded
// (different construction). MV zero-sequence: CBI-electric 11 kV Type A SANS 1339 sheet (armoured 3-core; absolute R0/X0 at 11 kV; at 22/33 kV its
// X0/X1 ratio and its R0−R1 return component), consistent with IEC TR 60909-4 §3.3.2 (3-core cable, sheath return: R0 = 4.23·R1, X0 = 1.21·X1).
// IEC TR 60909-2 Tables 9/10 are single-core screened cables, so not used. Al = Cu return component added to the Al R1, same X0.
// EXCEPTION — the armoured PVC LV entries (cu_pvc_*_lv, al_pvc_*_lv and their 2c services): R = a.c. resistance at 70 °C
// calculated from IEC 60228 Table 2 (R20) × Annex B temperature factor × IEC 60287-1-1 skin/proximity (cl. 2.1.2–2.1.4,
// ks = kp = 1; insulation thickness IEC 60502-1 Table 5 = SANS 1507-3 Table 9, conductor diameter IEC 60502-1 Table A.1), 4 s.f. (SANS Table D.1 differs
// by up to 6.6 % at 50 mm²); X = SANS 10142-1:2026 Table D.1; ratings from SANS Table 6.4(a) col. 3 (Cu), 6.7(a) col. 3 (Al),
// 6.8 two-core buried (services). LV 4-core zero-sequence: r0 = 4.0·r1, x0 = 4.0·x1 (IEC TR 60909-2:2008 Table 12 / eq. 19, return through
// a full-size neutral); 2-core services keep their earlier ratios (no TR case).
// test_al_pvc_cables.py recomputes every R from the IEC formulas.
const STANDARD_CABLES = [
  // MV XLPE Copper (11kV) — r0: 3.8×r1, x0: 2.8×x1 per IEC 60502 (Cu XLPE MV screened)
  { id: 'cu_xlpe_16_11kv',  name: '16mm² Cu XLPE 11kV',   conductor: 'Cu', insulation: 'XLPE', size_mm2: 16,  voltage_kv: 11,  r_per_km: 1.467,   x_per_km: 0.138, r0_per_km: 2.935, x0_per_km: 0.154, rated_amps: 110 },
  { id: 'cu_xlpe_25_11kv',  name: '25mm² Cu XLPE 11kV',   conductor: 'Cu', insulation: 'XLPE', size_mm2: 25,  voltage_kv: 11,  r_per_km: 0.9272,  x_per_km: 0.126, r0_per_km: 2.109, x0_per_km: 0.149, rated_amps: 143 },
  { id: 'cu_xlpe_35_11kv',  name: '35mm² Cu XLPE 11kV',   conductor: 'Cu', insulation: 'XLPE', size_mm2: 35,  voltage_kv: 11,  r_per_km: 0.6685,  x_per_km: 0.118, r0_per_km: 1.777, x0_per_km: 0.142, rated_amps: 172 },
  { id: 'cu_xlpe_50_11kv',  name: '50mm² Cu XLPE 11kV',   conductor: 'Cu', insulation: 'XLPE', size_mm2: 50,  voltage_kv: 11,  r_per_km: 0.494,  x_per_km: 0.116, r0_per_km: 1.535, x0_per_km: 0.137, rated_amps: 205 },
  { id: 'cu_xlpe_70_11kv',  name: '70mm² Cu XLPE 11kV',   conductor: 'Cu', insulation: 'XLPE', size_mm2: 70,  voltage_kv: 11,  r_per_km: 0.3426,  x_per_km: 0.11, r0_per_km: 1.313, x0_per_km: 0.130, rated_amps: 253 },
  { id: 'cu_xlpe_95_11kv',  name: '95mm² Cu XLPE 11kV',   conductor: 'Cu', insulation: 'XLPE', size_mm2: 95,  voltage_kv: 11,  r_per_km: 0.2473,  x_per_km: 0.105, r0_per_km: 1.143, x0_per_km: 0.124, rated_amps: 307 },
  { id: 'cu_xlpe_120_11kv', name: '120mm² Cu XLPE 11kV',  conductor: 'Cu', insulation: 'XLPE', size_mm2: 120, voltage_kv: 11,  r_per_km: 0.1967,  x_per_km: 0.101, r0_per_km: 1.031, x0_per_km: 0.120, rated_amps: 352 },
  { id: 'cu_xlpe_150_11kv', name: '150mm² Cu XLPE 11kV',  conductor: 'Cu', insulation: 'XLPE', size_mm2: 150, voltage_kv: 11,  r_per_km: 0.1601,  x_per_km: 0.098, r0_per_km: 0.839, x0_per_km: 0.119, rated_amps: 397 },
  { id: 'cu_xlpe_185_11kv', name: '185mm² Cu XLPE 11kV',  conductor: 'Cu', insulation: 'XLPE', size_mm2: 185, voltage_kv: 11,  r_per_km: 0.129, x_per_km: 0.096, r0_per_km: 0.764, x0_per_km: 0.115, rated_amps: 453 },
  { id: 'cu_xlpe_240_11kv', name: '240mm² Cu XLPE 11kV',  conductor: 'Cu', insulation: 'XLPE', size_mm2: 240, voltage_kv: 11,  r_per_km: 0.09964, x_per_km: 0.093, r0_per_km: 0.685, x0_per_km: 0.110, rated_amps: 529 },
  { id: 'cu_xlpe_300_11kv', name: '300mm² Cu XLPE 11kV',  conductor: 'Cu', insulation: 'XLPE', size_mm2: 300, voltage_kv: 11,  r_per_km: 0.08107, x_per_km: 0.09, r0_per_km: 0.636, x0_per_km: 0.108, rated_amps: 592 },
  { id: 'cu_xlpe_400_11kv', name: '400mm² Cu XLPE 11kV',  conductor: 'Cu', insulation: 'XLPE', size_mm2: 400, voltage_kv: 11,  r_per_km: 0.06563, x_per_km: 0.087, r0_per_km: 0.55, x0_per_km: 0.103, rated_amps: 678 },
  // MV XLPE Aluminium (11kV) — r0: 3.4×r1, x0: 2.8×x1 per IEC 60502 (Al XLPE MV screened)
  { id: 'al_xlpe_35_11kv',  name: '35mm² Al XLPE 11kV',   conductor: 'Al', insulation: 'XLPE', size_mm2: 35,  voltage_kv: 11,  r_per_km: 1.113,  x_per_km: 0.118, r0_per_km: 2.221, x0_per_km: 0.142, rated_amps: 133 },
  { id: 'al_xlpe_50_11kv',  name: '50mm² Al XLPE 11kV',   conductor: 'Al', insulation: 'XLPE', size_mm2: 50,  voltage_kv: 11,  r_per_km: 0.8221,  x_per_km: 0.116, r0_per_km: 1.863, x0_per_km: 0.137, rated_amps: 159 },
  { id: 'al_xlpe_70_11kv',  name: '70mm² Al XLPE 11kV',   conductor: 'Al', insulation: 'XLPE', size_mm2: 70,  voltage_kv: 11,  r_per_km: 0.5685,  x_per_km: 0.11, r0_per_km: 1.539, x0_per_km: 0.130, rated_amps: 196 },
  { id: 'al_xlpe_95_11kv',  name: '95mm² Al XLPE 11kV',   conductor: 'Al', insulation: 'XLPE', size_mm2: 95,  voltage_kv: 11,  r_per_km: 0.411,  x_per_km: 0.105, r0_per_km: 1.307, x0_per_km: 0.124, rated_amps: 238 },
  { id: 'al_xlpe_120_11kv', name: '120mm² Al XLPE 11kV',  conductor: 'Al', insulation: 'XLPE', size_mm2: 120, voltage_kv: 11,  r_per_km: 0.3253,  x_per_km: 0.101, r0_per_km: 1.16, x0_per_km: 0.120, rated_amps: 274 },
  { id: 'al_xlpe_150_11kv', name: '150mm² Al XLPE 11kV',  conductor: 'Al', insulation: 'XLPE', size_mm2: 150, voltage_kv: 11,  r_per_km: 0.2653,  x_per_km: 0.098, r0_per_km: 0.9442, x0_per_km: 0.119, rated_amps: 309 },
  { id: 'al_xlpe_185_11kv', name: '185mm² Al XLPE 11kV',  conductor: 'Al', insulation: 'XLPE', size_mm2: 185, voltage_kv: 11,  r_per_km: 0.2118,  x_per_km: 0.096, r0_per_km: 0.8468, x0_per_km: 0.115, rated_amps: 354 },
  { id: 'al_xlpe_240_11kv', name: '240mm² Al XLPE 11kV',  conductor: 'Al', insulation: 'XLPE', size_mm2: 240, voltage_kv: 11,  r_per_km: 0.1624,  x_per_km: 0.093, r0_per_km: 0.7478, x0_per_km: 0.110, rated_amps: 415 },
  { id: 'al_xlpe_300_11kv', name: '300mm² Al XLPE 11kV',  conductor: 'Al', insulation: 'XLPE', size_mm2: 300, voltage_kv: 11,  r_per_km: 0.1309,  x_per_km: 0.09, r0_per_km: 0.6858, x0_per_km: 0.108, rated_amps: 472 },
  { id: 'al_xlpe_400_11kv', name: '400mm² Al XLPE 11kV',  conductor: 'Al', insulation: 'XLPE', size_mm2: 400, voltage_kv: 11,  r_per_km: 0.1033, x_per_km: 0.087, r0_per_km: 0.5877, x0_per_km: 0.103, rated_amps: 545 },
  // LV XLPE Copper (0.6/1kV) — r0: 3.8×r1, x0: 2.8×x1 per IEC 60502 (Cu XLPE)
  { id: 'cu_xlpe_16_lv',  name: '16mm² Cu XLPE LV',   conductor: 'Cu', insulation: 'XLPE', size_mm2: 16,  voltage_kv: 0.4, r_per_km: 1.467,   x_per_km: 0.08, r0_per_km: 5.868, x0_per_km: 0.32, rated_amps: 96  },
  { id: 'cu_xlpe_25_lv',  name: '25mm² Cu XLPE LV',   conductor: 'Cu', insulation: 'XLPE', size_mm2: 25,  voltage_kv: 0.4, r_per_km: 0.9273,  x_per_km: 0.079, r0_per_km: 3.709, x0_per_km: 0.316, rated_amps: 119 },
  { id: 'cu_xlpe_35_lv',  name: '35mm² Cu XLPE LV',   conductor: 'Cu', insulation: 'XLPE', size_mm2: 35,  voltage_kv: 0.4, r_per_km: 0.6686,  x_per_km: 0.076, r0_per_km: 2.674, x0_per_km: 0.304, rated_amps: 147 },
  { id: 'cu_xlpe_50_lv',  name: '50mm² Cu XLPE LV',   conductor: 'Cu', insulation: 'XLPE', size_mm2: 50,  voltage_kv: 0.4, r_per_km: 0.494,  x_per_km: 0.076, r0_per_km: 1.976, x0_per_km: 0.304, rated_amps: 179 },
  { id: 'cu_xlpe_70_lv',  name: '70mm² Cu XLPE LV',   conductor: 'Cu', insulation: 'XLPE', size_mm2: 70,  voltage_kv: 0.4, r_per_km: 0.3426,  x_per_km: 0.074, r0_per_km: 1.37, x0_per_km: 0.296, rated_amps: 229 },
  { id: 'cu_xlpe_95_lv',  name: '95mm² Cu XLPE LV',   conductor: 'Cu', insulation: 'XLPE', size_mm2: 95,  voltage_kv: 0.4, r_per_km: 0.2473,  x_per_km: 0.073, r0_per_km: 0.9892, x0_per_km: 0.292, rated_amps: 278 },
  { id: 'cu_xlpe_120_lv', name: '120mm² Cu XLPE LV',  conductor: 'Cu', insulation: 'XLPE', size_mm2: 120, voltage_kv: 0.4, r_per_km: 0.1966,  x_per_km: 0.072, r0_per_km: 0.7864, x0_per_km: 0.288, rated_amps: 322 },
  { id: 'cu_xlpe_150_lv', name: '150mm² Cu XLPE LV',  conductor: 'Cu', insulation: 'XLPE', size_mm2: 150, voltage_kv: 0.4, r_per_km: 0.1599,  x_per_km: 0.072, r0_per_km: 0.6396, x0_per_km: 0.288, rated_amps: 371 },
  { id: 'cu_xlpe_185_lv', name: '185mm² Cu XLPE LV',  conductor: 'Cu', insulation: 'XLPE', size_mm2: 185, voltage_kv: 0.4, r_per_km: 0.1286, x_per_km: 0.072, r0_per_km: 0.5144, x0_per_km: 0.288, rated_amps: 424 },
  { id: 'cu_xlpe_240_lv', name: '240mm² Cu XLPE LV',  conductor: 'Cu', insulation: 'XLPE', size_mm2: 240, voltage_kv: 0.4, r_per_km: 0.0991, x_per_km: 0.072, r0_per_km: 0.3964, x0_per_km: 0.288, rated_amps: 500 },
  { id: 'cu_xlpe_300_lv', name: '300mm² Cu XLPE LV',  conductor: 'Cu', insulation: 'XLPE', size_mm2: 300, voltage_kv: 0.4, r_per_km: 0.08032, x_per_km: 0.071, r0_per_km: 0.3213, x0_per_km: 0.284, rated_amps: 576 },
  // MV XLPE Copper (22kV) — r0: 3.8×r1, x0: 2.8×x1 per IEC 60502 (Cu XLPE MV screened)
  { id: 'cu_xlpe_35_22kv',  name: '35mm² Cu XLPE 22kV',   conductor: 'Cu', insulation: 'XLPE', size_mm2: 35,  voltage_kv: 22,  r_per_km: 0.6684,  x_per_km: 0.131, r0_per_km: 1.777, x0_per_km: 0.159, rated_amps: 172 },
  { id: 'cu_xlpe_50_22kv',  name: '50mm² Cu XLPE 22kV',   conductor: 'Cu', insulation: 'XLPE', size_mm2: 50,  voltage_kv: 22,  r_per_km: 0.4939,  x_per_km: 0.124, r0_per_km: 1.535, x0_per_km: 0.152, rated_amps: 205 },
  { id: 'cu_xlpe_70_22kv',  name: '70mm² Cu XLPE 22kV',   conductor: 'Cu', insulation: 'XLPE', size_mm2: 70,  voltage_kv: 22,  r_per_km: 0.3424,  x_per_km: 0.117, r0_per_km: 1.313, x0_per_km: 0.143, rated_amps: 253 },
  { id: 'cu_xlpe_95_22kv',  name: '95mm² Cu XLPE 22kV',   conductor: 'Cu', insulation: 'XLPE', size_mm2: 95,  voltage_kv: 22,  r_per_km: 0.2471,  x_per_km: 0.111, r0_per_km: 1.143, x0_per_km: 0.138, rated_amps: 307 },
  { id: 'cu_xlpe_120_22kv', name: '120mm² Cu XLPE 22kV',  conductor: 'Cu', insulation: 'XLPE', size_mm2: 120, voltage_kv: 22,  r_per_km: 0.1964,  x_per_km: 0.107, r0_per_km: 1.031, x0_per_km: 0.134, rated_amps: 352 },
  { id: 'cu_xlpe_150_22kv', name: '150mm² Cu XLPE 22kV',  conductor: 'Cu', insulation: 'XLPE', size_mm2: 150, voltage_kv: 22,  r_per_km: 0.1598,  x_per_km: 0.104, r0_per_km: 0.8398, x0_per_km: 0.132, rated_amps: 397 },
  { id: 'cu_xlpe_185_22kv', name: '185mm² Cu XLPE 22kV',  conductor: 'Cu', insulation: 'XLPE', size_mm2: 185, voltage_kv: 22,  r_per_km: 0.1286, x_per_km: 0.1, r0_per_km: 0.7646, x0_per_km: 0.126, rated_amps: 453 },
  { id: 'cu_xlpe_240_22kv', name: '240mm² Cu XLPE 22kV',  conductor: 'Cu', insulation: 'XLPE', size_mm2: 240, voltage_kv: 22,  r_per_km: 0.09916, x_per_km: 0.096, r0_per_km: 0.6852, x0_per_km: 0.120, rated_amps: 529 },
  { id: 'cu_xlpe_300_22kv', name: '300mm² Cu XLPE 22kV',  conductor: 'Cu', insulation: 'XLPE', size_mm2: 300, voltage_kv: 22,  r_per_km: 0.0805, x_per_km: 0.094, r0_per_km: 0.6365, x0_per_km: 0.118, rated_amps: 599 },
  // MV XLPE Copper (33kV) — r0: 3.8×r1, x0: 2.8×x1 per IEC 60502 (Cu XLPE MV screened)
  { id: 'cu_xlpe_50_33kv',  name: '50mm² Cu XLPE 33kV',   conductor: 'Cu', insulation: 'XLPE', size_mm2: 50,  voltage_kv: 33,  r_per_km: 0.4938,  x_per_km: 0.137, r0_per_km: 1.535, x0_per_km: 0.168, rated_amps: 175 },
  { id: 'cu_xlpe_70_33kv',  name: '70mm² Cu XLPE 33kV',   conductor: 'Cu', insulation: 'XLPE', size_mm2: 70,  voltage_kv: 33,  r_per_km: 0.3423,  x_per_km: 0.129, r0_per_km: 1.313, x0_per_km: 0.158, rated_amps: 220 },
  { id: 'cu_xlpe_95_33kv',  name: '95mm² Cu XLPE 33kV',   conductor: 'Cu', insulation: 'XLPE', size_mm2: 95,  voltage_kv: 33,  r_per_km: 0.2469,  x_per_km: 0.122, r0_per_km: 1.143, x0_per_km: 0.151, rated_amps: 265 },
  { id: 'cu_xlpe_120_33kv', name: '120mm² Cu XLPE 33kV',  conductor: 'Cu', insulation: 'XLPE', size_mm2: 120, voltage_kv: 33,  r_per_km: 0.1962,  x_per_km: 0.117, r0_per_km: 1.031, x0_per_km: 0.146, rated_amps: 300 },
  { id: 'cu_xlpe_150_33kv', name: '150mm² Cu XLPE 33kV',  conductor: 'Cu', insulation: 'XLPE', size_mm2: 150, voltage_kv: 33,  r_per_km: 0.1596,  x_per_km: 0.114, r0_per_km: 0.8396, x0_per_km: 0.144, rated_amps: 340 },
  { id: 'cu_xlpe_185_33kv', name: '185mm² Cu XLPE 33kV',  conductor: 'Cu', insulation: 'XLPE', size_mm2: 185, voltage_kv: 33,  r_per_km: 0.1282, x_per_km: 0.11, r0_per_km: 0.7642, x0_per_km: 0.139, rated_amps: 385 },
  { id: 'cu_xlpe_240_33kv', name: '240mm² Cu XLPE 33kV',  conductor: 'Cu', insulation: 'XLPE', size_mm2: 240, voltage_kv: 33,  r_per_km: 0.09874, x_per_km: 0.105, r0_per_km: 0.6847, x0_per_km: 0.131, rated_amps: 450 },
  { id: 'cu_xlpe_300_33kv', name: '300mm² Cu XLPE 33kV',  conductor: 'Cu', insulation: 'XLPE', size_mm2: 300, voltage_kv: 33,  r_per_km: 0.08, x_per_km: 0.103, r0_per_km: 0.636, x0_per_km: 0.129, rated_amps: 510 },
  { id: 'cu_xlpe_400_33kv', name: '400mm² Cu XLPE 33kV',  conductor: 'Cu', insulation: 'XLPE', size_mm2: 400, voltage_kv: 33,  r_per_km: 0.06437, x_per_km: 0.107, r0_per_km: 0.5504, x0_per_km: 0.131, rated_amps: 575 },
  // LV XLPE Aluminium (0.6/1kV) — r0: 3.4×r1, x0: 2.8×x1 per IEC 60502 (Al XLPE)
  { id: 'al_xlpe_16_lv',  name: '16mm² Al XLPE LV',   conductor: 'Al', insulation: 'XLPE', size_mm2: 16,  voltage_kv: 0.4, r_per_km: 2.449,   x_per_km: 0.08, r0_per_km: 9.796, x0_per_km: 0.32, rated_amps: 76  },
  { id: 'al_xlpe_25_lv',  name: '25mm² Al XLPE LV',   conductor: 'Al', insulation: 'XLPE', size_mm2: 25,  voltage_kv: 0.4, r_per_km: 1.539,   x_per_km: 0.079, r0_per_km: 6.156, x0_per_km: 0.316, rated_amps: 90  },
  { id: 'al_xlpe_35_lv',  name: '35mm² Al XLPE LV',   conductor: 'Al', insulation: 'XLPE', size_mm2: 35,  voltage_kv: 0.4, r_per_km: 1.113,  x_per_km: 0.076, r0_per_km: 4.452, x0_per_km: 0.304, rated_amps: 112 },
  { id: 'al_xlpe_50_lv',  name: '50mm² Al XLPE LV',   conductor: 'Al', insulation: 'XLPE', size_mm2: 50,  voltage_kv: 0.4, r_per_km: 0.8222,  x_per_km: 0.076, r0_per_km: 3.289, x0_per_km: 0.304, rated_amps: 136 },
  { id: 'al_xlpe_70_lv',  name: '70mm² Al XLPE LV',   conductor: 'Al', insulation: 'XLPE', size_mm2: 70,  voltage_kv: 0.4, r_per_km: 0.5685,  x_per_km: 0.074, r0_per_km: 2.274, x0_per_km: 0.296, rated_amps: 174 },
  { id: 'al_xlpe_95_lv',  name: '95mm² Al XLPE LV',   conductor: 'Al', insulation: 'XLPE', size_mm2: 95,  voltage_kv: 0.4, r_per_km: 0.411,  x_per_km: 0.073, r0_per_km: 1.644, x0_per_km: 0.292, rated_amps: 211 },
  { id: 'al_xlpe_120_lv', name: '120mm² Al XLPE LV',  conductor: 'Al', insulation: 'XLPE', size_mm2: 120, voltage_kv: 0.4, r_per_km: 0.3253,  x_per_km: 0.072, r0_per_km: 1.301, x0_per_km: 0.288, rated_amps: 245 },
  { id: 'al_xlpe_150_lv', name: '150mm² Al XLPE LV',  conductor: 'Al', insulation: 'XLPE', size_mm2: 150, voltage_kv: 0.4, r_per_km: 0.2652,  x_per_km: 0.072, r0_per_km: 1.061, x0_per_km: 0.288, rated_amps: 283 },
  { id: 'al_xlpe_185_lv', name: '185mm² Al XLPE LV',  conductor: 'Al', insulation: 'XLPE', size_mm2: 185, voltage_kv: 0.4, r_per_km: 0.2116,  x_per_km: 0.072, r0_per_km: 0.8464, x0_per_km: 0.288, rated_amps: 323 },
  { id: 'al_xlpe_240_lv', name: '240mm² Al XLPE LV',  conductor: 'Al', insulation: 'XLPE', size_mm2: 240, voltage_kv: 0.4, r_per_km: 0.1621,  x_per_km: 0.072, r0_per_km: 0.6484, x0_per_km: 0.288, rated_amps: 382 },
  { id: 'al_xlpe_300_lv', name: '300mm² Al XLPE LV',  conductor: 'Al', insulation: 'XLPE', size_mm2: 300, voltage_kv: 0.4, r_per_km: 0.1305,  x_per_km: 0.071, r0_per_km: 0.522, x0_per_km: 0.284, rated_amps: 440 },
  // LV PVC Aluminium (0.6/1kV) — r = IEC 60228 + 60287-1-1 calculation, x = SANS 10142-1 Table D.1; r0 = 3.8×r1, x0 = 3.2×x1 assumed;
  // rated_amps = SANS 10142-1 Table 6.7(a) col. 3 (multicore PVC armoured, clipped direct, 30 °C), the aluminium
  // twin of Table 6.4(a), which the Cu PVC ratings follow.
  // 2-core services: Table 6.8 two-core buried (25, 35 mm²); 16 mm² is not in 6.8 for Al, so Table 6.7(a) col. 2
  { id: 'al_pvc_16_lv', name: '16mm² Al PVC LV',   conductor: 'Al', insulation: 'PVC',  size_mm2: 16,  voltage_kv: 0.4, r_per_km: 2.295,   x_per_km: 0.080, r0_per_km: 9.18,   x0_per_km: 0.32, rated_amps: 58 },
  { id: 'al_pvc_25_lv', name: '25mm² Al PVC LV',   conductor: 'Al', insulation: 'PVC',  size_mm2: 25,  voltage_kv: 0.4, r_per_km: 1.442,    x_per_km: 0.079, r0_per_km: 5.768,  x0_per_km: 0.316, rated_amps: 76 },
  { id: 'al_pvc_35_lv', name: '35mm² Al PVC LV',   conductor: 'Al', insulation: 'PVC',  size_mm2: 35,  voltage_kv: 0.4, r_per_km: 1.043,   x_per_km: 0.076, r0_per_km: 4.172,   x0_per_km: 0.304, rated_amps: 94 },
  { id: 'al_pvc_50_lv', name: '50mm² Al PVC LV',   conductor: 'Al', insulation: 'PVC',  size_mm2: 50,  voltage_kv: 0.4, r_per_km: 0.7705,  x_per_km: 0.076, r0_per_km: 3.082,  x0_per_km: 0.304, rated_amps: 113 },
  { id: 'al_pvc_70_lv', name: '70mm² Al PVC LV',   conductor: 'Al', insulation: 'PVC',  size_mm2: 70,  voltage_kv: 0.4, r_per_km: 0.5328,  x_per_km: 0.074, r0_per_km: 2.131,   x0_per_km: 0.296, rated_amps: 143 },
  { id: 'al_pvc_95_lv', name: '95mm² Al PVC LV',   conductor: 'Al', insulation: 'PVC',  size_mm2: 95,  voltage_kv: 0.4, r_per_km: 0.3852,   x_per_km: 0.073, r0_per_km: 1.541,  x0_per_km: 0.292, rated_amps: 174 },
  { id: 'al_pvc_120_lv', name: '120mm² Al PVC LV',  conductor: 'Al', insulation: 'PVC',  size_mm2: 120, voltage_kv: 0.4, r_per_km: 0.3049,  x_per_km: 0.072, r0_per_km: 1.22,  x0_per_km: 0.288, rated_amps: 202 },
  { id: 'al_pvc_150_lv', name: '150mm² Al PVC LV',  conductor: 'Al', insulation: 'PVC',  size_mm2: 150, voltage_kv: 0.4, r_per_km: 0.2486,  x_per_km: 0.072, r0_per_km: 0.9944, x0_per_km: 0.288, rated_amps: 232 },
  { id: 'al_pvc_185_lv', name: '185mm² Al PVC LV',  conductor: 'Al', insulation: 'PVC',  size_mm2: 185, voltage_kv: 0.4, r_per_km: 0.1985,  x_per_km: 0.072, r0_per_km: 0.794, x0_per_km: 0.288, rated_amps: 265 },
  { id: 'al_pvc_240_lv', name: '240mm² Al PVC LV',  conductor: 'Al', insulation: 'PVC',  size_mm2: 240, voltage_kv: 0.4, r_per_km: 0.152,    x_per_km: 0.072, r0_per_km: 0.608,   x0_per_km: 0.288, rated_amps: 312 },
  { id: 'al_pvc_300_lv', name: '300mm² Al PVC LV',  conductor: 'Al', insulation: 'PVC',  size_mm2: 300, voltage_kv: 0.4, r_per_km: 0.1225,    x_per_km: 0.071, r0_per_km: 0.49,  x0_per_km: 0.284, rated_amps: 360 },
  // LV PVC Copper (0.6/1kV) — r0: 4.2×r1, x0: 3.2×x1 per IEC 60502 (Cu PVC)
  { id: 'cu_pvc_1.5_lv',  name: '1.5mm² Cu PVC LV',   conductor: 'Cu', insulation: 'PVC',  size_mm2: 1.5, voltage_kv: 0.4, r_per_km: 14.48,   x_per_km: 0.100, r0_per_km: 57.92, x0_per_km: 0.4, rated_amps: 18  },
  { id: 'cu_pvc_2.5_lv',  name: '2.5mm² Cu PVC LV',   conductor: 'Cu', insulation: 'PVC',  size_mm2: 2.5, voltage_kv: 0.4, r_per_km: 8.866,   x_per_km: 0.095, r0_per_km: 35.46, x0_per_km: 0.38, rated_amps: 25  },
  { id: 'cu_pvc_4_lv',    name: '4mm² Cu PVC LV',     conductor: 'Cu', insulation: 'PVC',  size_mm2: 4,   voltage_kv: 0.4, r_per_km: 5.516,   x_per_km: 0.093, r0_per_km: 22.06, x0_per_km: 0.372, rated_amps: 33  },
  { id: 'cu_pvc_6_lv',    name: '6mm² Cu PVC LV',     conductor: 'Cu', insulation: 'PVC',  size_mm2: 6,   voltage_kv: 0.4, r_per_km: 3.685,   x_per_km: 0.090, r0_per_km: 14.74, x0_per_km: 0.36, rated_amps: 42  },
  { id: 'cu_pvc_10_lv',   name: '10mm² Cu PVC LV',    conductor: 'Cu', insulation: 'PVC',  size_mm2: 10,  voltage_kv: 0.4, r_per_km: 2.19,   x_per_km: 0.084, r0_per_km: 8.76, x0_per_km: 0.336, rated_amps: 58  },
  { id: 'cu_pvc_16_lv',   name: '16mm² Cu PVC LV',    conductor: 'Cu', insulation: 'PVC',  size_mm2: 16,  voltage_kv: 0.4, r_per_km: 1.376,   x_per_km: 0.080, r0_per_km: 5.504, x0_per_km: 0.32, rated_amps: 77  },
  { id: 'cu_pvc_25_lv',   name: '25mm² Cu PVC LV',    conductor: 'Cu', insulation: 'PVC',  size_mm2: 25,  voltage_kv: 0.4, r_per_km: 0.8701,  x_per_km: 0.079, r0_per_km: 3.48, x0_per_km: 0.316, rated_amps: 102 },
  { id: 'cu_pvc_35_lv',   name: '35mm² Cu PVC LV',    conductor: 'Cu', insulation: 'PVC',  size_mm2: 35,  voltage_kv: 0.4, r_per_km: 0.6274,  x_per_km: 0.076, r0_per_km: 2.51, x0_per_km: 0.304, rated_amps: 125 },
  { id: 'cu_pvc_50_lv',   name: '50mm² Cu PVC LV',    conductor: 'Cu', insulation: 'PVC',  size_mm2: 50,  voltage_kv: 0.4, r_per_km: 0.4636,  x_per_km: 0.076, r0_per_km: 1.854, x0_per_km: 0.304, rated_amps: 151 },
  { id: 'cu_pvc_70_lv',   name: '70mm² Cu PVC LV',    conductor: 'Cu', insulation: 'PVC',  size_mm2: 70,  voltage_kv: 0.4, r_per_km: 0.3215,  x_per_km: 0.074, r0_per_km: 1.286, x0_per_km: 0.296, rated_amps: 192 },
  { id: 'cu_pvc_95_lv',   name: '95mm² Cu PVC LV',    conductor: 'Cu', insulation: 'PVC',  size_mm2: 95,  voltage_kv: 0.4, r_per_km: 0.2321,  x_per_km: 0.073, r0_per_km: 0.9284, x0_per_km: 0.292, rated_amps: 231 },
  { id: 'cu_pvc_120_lv',  name: '120mm² Cu PVC LV',   conductor: 'Cu', insulation: 'PVC',  size_mm2: 120, voltage_kv: 0.4, r_per_km: 0.1846,  x_per_km: 0.072, r0_per_km: 0.7384, x0_per_km: 0.288, rated_amps: 267 },
  { id: 'cu_pvc_150_lv',  name: '150mm² Cu PVC LV',   conductor: 'Cu', insulation: 'PVC',  size_mm2: 150, voltage_kv: 0.4, r_per_km: 0.1502,  x_per_km: 0.072, r0_per_km: 0.6008, x0_per_km: 0.288, rated_amps: 306 },
  { id: 'cu_pvc_185_lv',  name: '185mm² Cu PVC LV',   conductor: 'Cu', insulation: 'PVC',  size_mm2: 185, voltage_kv: 0.4, r_per_km: 0.1209, x_per_km: 0.072, r0_per_km: 0.4836, x0_per_km: 0.288, rated_amps: 348 },
  { id: 'cu_pvc_240_lv',  name: '240mm² Cu PVC LV',   conductor: 'Cu', insulation: 'PVC',  size_mm2: 240, voltage_kv: 0.4, r_per_km: 0.09324, x_per_km: 0.072, r0_per_km: 0.373, x0_per_km: 0.288, rated_amps: 409 },
  { id: 'cu_pvc_300_lv',  name: '300mm² Cu PVC LV',   conductor: 'Cu', insulation: 'PVC',  size_mm2: 300, voltage_kv: 0.4, r_per_km: 0.07565, x_per_km: 0.071, r0_per_km: 0.3026, x0_per_km: 0.284, rated_amps: 469 },

  // ── Unified library additions (2026-09-18) ────────────────────────────
  // One cable library for the whole app. Existing entries above are armoured
  // multicore (MV 3-core, LV 4-core); `cores` / `construction` default in
  // cablelib.js. The 2-core LV entries are single-phase service cables (a
  // 3-phase service uses the 4-core entry); their R/X/rating are the 4-core
  // sibling's values (conservative rating). The building-wiring entries
  // (T+E, H07V-R, Surfix, control) come from the former building library;
  // R0/X0 = 0 means "not tabulated": the fault engine then uses 3.5 × R1.
  // Building wiring (T+E, Surfix, H07V-R): R = IEC 60228 R20 × Annex B factor × IEC 60287-1-1 skin effect (proximity <0.1 % and
  // neglected), X = SANS 10142-1 Table D.1, ratings = SANS 10142-1 Table 6.2(a) col. 3 (H07V-R: method 2, two cables), 6.3(a)
  // col. 4 (T+E: method 2, two-core), col. 6 (Surfix 2C+E: method 3), col. 7 (Surfix 3C+E: method 3). r0/x0 not tabulated.
  // Building "x4C Cu PVC/SWA" names are aliases of the Cu PVC LV entries above.
  // Small 2-core PVC/SWA for single-phase street-lighting strings (same R/X as the 4-core; r0 = 4 × R1, 70 °C in ground).
  { id: 'cu_pvc_4_lv_2c', name: '4mm² 2c Cu PVC LV', conductor: 'Cu', insulation: 'PVC', size_mm2: 4, voltage_kv: 0.4, r_per_km: 5.516, x_per_km: 0.093, r0_per_km: 22.06, x0_per_km: 0.260, rated_amps: 50, cores: 2, construction: 'armoured' },
  { id: 'cu_pvc_6_lv_2c', name: '6mm² 2c Cu PVC LV', conductor: 'Cu', insulation: 'PVC', size_mm2: 6, voltage_kv: 0.4, r_per_km: 3.685, x_per_km: 0.090, r0_per_km: 14.74, x0_per_km: 0.252, rated_amps: 62, cores: 2, construction: 'armoured' },
  { id: 'cu_pvc_10_lv_2c', name: '10mm² 2c Cu PVC LV', conductor: 'Cu', insulation: 'PVC', size_mm2: 10, voltage_kv: 0.4, r_per_km: 2.19, x_per_km: 0.084, r0_per_km: 8.76, x0_per_km: 0.235, rated_amps: 83, cores: 2, construction: 'armoured' },
  { id: 'cu_xlpe_16_lv_2c', name: '16mm² 2c Cu XLPE LV', conductor: 'Cu', insulation: 'XLPE', size_mm2: 16, voltage_kv: 0.4, r_per_km: 1.467, x_per_km: 0.08, r0_per_km: 5.575, x0_per_km: 0.224, rated_amps: 96, cores: 2, construction: 'armoured' },
  { id: 'cu_xlpe_25_lv_2c', name: '25mm² 2c Cu XLPE LV', conductor: 'Cu', insulation: 'XLPE', size_mm2: 25, voltage_kv: 0.4, r_per_km: 0.9273, x_per_km: 0.079, r0_per_km: 3.524, x0_per_km: 0.2212, rated_amps: 119, cores: 2, construction: 'armoured' },
  { id: 'cu_xlpe_35_lv_2c', name: '35mm² 2c Cu XLPE LV', conductor: 'Cu', insulation: 'XLPE', size_mm2: 35, voltage_kv: 0.4, r_per_km: 0.6686, x_per_km: 0.076, r0_per_km: 2.541, x0_per_km: 0.2128, rated_amps: 147, cores: 2, construction: 'armoured' },
  { id: 'al_xlpe_16_lv_2c', name: '16mm² 2c Al XLPE LV', conductor: 'Al', insulation: 'XLPE', size_mm2: 16, voltage_kv: 0.4, r_per_km: 2.449, x_per_km: 0.08, r0_per_km: 8.327, x0_per_km: 0.224, rated_amps: 76, cores: 2, construction: 'armoured' },
  { id: 'al_xlpe_25_lv_2c', name: '25mm² 2c Al XLPE LV', conductor: 'Al', insulation: 'XLPE', size_mm2: 25, voltage_kv: 0.4, r_per_km: 1.539, x_per_km: 0.079, r0_per_km: 5.233, x0_per_km: 0.2212, rated_amps: 90, cores: 2, construction: 'armoured' },
  { id: 'al_xlpe_35_lv_2c', name: '35mm² 2c Al XLPE LV', conductor: 'Al', insulation: 'XLPE', size_mm2: 35, voltage_kv: 0.4, r_per_km: 1.113, x_per_km: 0.076, r0_per_km: 3.784, x0_per_km: 0.2128, rated_amps: 112, cores: 2, construction: 'armoured' },
  { id: 'al_pvc_16_lv_2c', name: '16mm² 2c Al PVC LV', conductor: 'Al', insulation: 'PVC', size_mm2: 16, voltage_kv: 0.4, r_per_km: 2.295, x_per_km: 0.080, r0_per_km: 8.721, x0_per_km: 0.256, rated_amps: 68, cores: 2, construction: 'armoured' },
  { id: 'al_pvc_25_lv_2c', name: '25mm² 2c Al PVC LV', conductor: 'Al', insulation: 'PVC', size_mm2: 25, voltage_kv: 0.4, r_per_km: 1.442, x_per_km: 0.079, r0_per_km: 5.48, x0_per_km: 0.2528, rated_amps: 106, cores: 2, construction: 'armoured' },
  { id: 'al_pvc_35_lv_2c', name: '35mm² 2c Al PVC LV', conductor: 'Al', insulation: 'PVC', size_mm2: 35, voltage_kv: 0.4, r_per_km: 1.043, x_per_km: 0.076, r0_per_km: 3.963, x0_per_km: 0.2432, rated_amps: 128, cores: 2, construction: 'armoured' },
  { id: 'te_cu_1.5', name: '1.5mm² T+E Cu PVC', conductor: 'Cu', insulation: 'PVC', size_mm2: 1.5, voltage_kv: 0.4, r_per_km: 14.48, x_per_km: 0.1, r0_per_km: 0, x0_per_km: 0, rated_amps: 16.5, cores: 2, construction: 'te' },
  { id: 'te_cu_2.5', name: '2.5mm² T+E Cu PVC', conductor: 'Cu', insulation: 'PVC', size_mm2: 2.5, voltage_kv: 0.4, r_per_km: 8.866, x_per_km: 0.095, r0_per_km: 0, x0_per_km: 0, rated_amps: 23, cores: 2, construction: 'te' },
  { id: 'te_cu_4', name: '4mm² T+E Cu PVC', conductor: 'Cu', insulation: 'PVC', size_mm2: 4, voltage_kv: 0.4, r_per_km: 5.516, x_per_km: 0.093, r0_per_km: 0, x0_per_km: 0, rated_amps: 30, cores: 2, construction: 'te' },
  { id: 'te_cu_6', name: '6mm² T+E Cu PVC', conductor: 'Cu', insulation: 'PVC', size_mm2: 6, voltage_kv: 0.4, r_per_km: 3.685, x_per_km: 0.09, r0_per_km: 0, x0_per_km: 0, rated_amps: 38, cores: 2, construction: 'te' },
  { id: 'te_cu_10', name: '10mm² T+E Cu PVC', conductor: 'Cu', insulation: 'PVC', size_mm2: 10, voltage_kv: 0.4, r_per_km: 2.19, x_per_km: 0.084, r0_per_km: 0, x0_per_km: 0, rated_amps: 52, cores: 2, construction: 'te' },
  { id: 'te_cu_16', name: '16mm² T+E Cu PVC', conductor: 'Cu', insulation: 'PVC', size_mm2: 16, voltage_kv: 0.4, r_per_km: 1.376, x_per_km: 0.08, r0_per_km: 0, x0_per_km: 0, rated_amps: 69, cores: 2, construction: 'te' },
  { id: 'h07vr_cu_1.5', name: '1.5mm² H07V-R Cu', conductor: 'Cu', insulation: 'PVC', size_mm2: 1.5, voltage_kv: 0.4, r_per_km: 14.48, x_per_km: 0.1, r0_per_km: 0, x0_per_km: 0, rated_amps: 17.5, cores: 1, construction: 'single' },
  { id: 'h07vr_cu_2.5', name: '2.5mm² H07V-R Cu', conductor: 'Cu', insulation: 'PVC', size_mm2: 2.5, voltage_kv: 0.4, r_per_km: 8.866, x_per_km: 0.095, r0_per_km: 0, x0_per_km: 0, rated_amps: 24, cores: 1, construction: 'single' },
  { id: 'h07vr_cu_4', name: '4mm² H07V-R Cu', conductor: 'Cu', insulation: 'PVC', size_mm2: 4, voltage_kv: 0.4, r_per_km: 5.516, x_per_km: 0.093, r0_per_km: 0, x0_per_km: 0, rated_amps: 32, cores: 1, construction: 'single' },
  { id: 'h07vr_cu_6', name: '6mm² H07V-R Cu', conductor: 'Cu', insulation: 'PVC', size_mm2: 6, voltage_kv: 0.4, r_per_km: 3.685, x_per_km: 0.09, r0_per_km: 0, x0_per_km: 0, rated_amps: 41, cores: 1, construction: 'single' },
  { id: 'h07vr_cu_10', name: '10mm² H07V-R Cu', conductor: 'Cu', insulation: 'PVC', size_mm2: 10, voltage_kv: 0.4, r_per_km: 2.19, x_per_km: 0.084, r0_per_km: 0, x0_per_km: 0, rated_amps: 57, cores: 1, construction: 'single' },
  { id: 'h07vr_cu_16', name: '16mm² H07V-R Cu', conductor: 'Cu', insulation: 'PVC', size_mm2: 16, voltage_kv: 0.4, r_per_km: 1.376, x_per_km: 0.08, r0_per_km: 0, x0_per_km: 0, rated_amps: 76, cores: 1, construction: 'single' },
  { id: 'h07vr_cu_25', name: '25mm² H07V-R Cu', conductor: 'Cu', insulation: 'PVC', size_mm2: 25, voltage_kv: 0.4, r_per_km: 0.87, x_per_km: 0.079, r0_per_km: 0, x0_per_km: 0, rated_amps: 101, cores: 1, construction: 'single' },
  { id: 'h07vr_cu_35', name: '35mm² H07V-R Cu', conductor: 'Cu', insulation: 'PVC', size_mm2: 35, voltage_kv: 0.4, r_per_km: 0.6271, x_per_km: 0.076, r0_per_km: 0, x0_per_km: 0, rated_amps: 125, cores: 1, construction: 'single' },
  { id: 'h07vr_cu_50', name: '50mm² H07V-R Cu', conductor: 'Cu', insulation: 'PVC', size_mm2: 50, voltage_kv: 0.4, r_per_km: 0.4632, x_per_km: 0.076, r0_per_km: 0, x0_per_km: 0, rated_amps: 151, cores: 1, construction: 'single' },
  { id: 'h07vr_cu_70', name: '70mm² H07V-R Cu', conductor: 'Cu', insulation: 'PVC', size_mm2: 70, voltage_kv: 0.4, r_per_km: 0.3209, x_per_km: 0.074, r0_per_km: 0, x0_per_km: 0, rated_amps: 192, cores: 1, construction: 'single' },
  { id: 'h07vr_cu_95', name: '95mm² H07V-R Cu', conductor: 'Cu', insulation: 'PVC', size_mm2: 95, voltage_kv: 0.4, r_per_km: 0.2313, x_per_km: 0.073, r0_per_km: 0, x0_per_km: 0, rated_amps: 232, cores: 1, construction: 'single' },
  // Earth conductors (insulated green/yellow, single-core): the CPC / earth conductor choices for the
  // earth-fault and ECC checks. R = IEC 60228 class 2 maximum R20 × 1.2 (70 °C PVC operating temperature);
  // ratings are indicative (single-core PVC in conduit). Copper 1.5–300 mm², aluminium 16–300 mm² (the smallest
  // aluminium conductor allowed for protective use).
  { id: 'earth_cu_1.5', name: '1.5mm² Cu Earth', conductor: 'Cu', insulation: 'PVC', size_mm2: 1.5, voltage_kv: 0.4, r_per_km: 14.52, x_per_km: 0, r0_per_km: 0, x0_per_km: 0, rated_amps: 17, cores: 1, construction: 'earth' },
  { id: 'earth_cu_2.5', name: '2.5mm² Cu Earth', conductor: 'Cu', insulation: 'PVC', size_mm2: 2.5, voltage_kv: 0.4, r_per_km: 8.892, x_per_km: 0, r0_per_km: 0, x0_per_km: 0, rated_amps: 24, cores: 1, construction: 'earth' },
  { id: 'earth_cu_4', name: '4mm² Cu Earth', conductor: 'Cu', insulation: 'PVC', size_mm2: 4, voltage_kv: 0.4, r_per_km: 5.532, x_per_km: 0, r0_per_km: 0, x0_per_km: 0, rated_amps: 32, cores: 1, construction: 'earth' },
  { id: 'earth_cu_6', name: '6mm² Cu Earth', conductor: 'Cu', insulation: 'PVC', size_mm2: 6, voltage_kv: 0.4, r_per_km: 3.696, x_per_km: 0, r0_per_km: 0, x0_per_km: 0, rated_amps: 41, cores: 1, construction: 'earth' },
  { id: 'earth_cu_10', name: '10mm² Cu Earth', conductor: 'Cu', insulation: 'PVC', size_mm2: 10, voltage_kv: 0.4, r_per_km: 2.196, x_per_km: 0, r0_per_km: 0, x0_per_km: 0, rated_amps: 57, cores: 1, construction: 'earth' },
  { id: 'earth_cu_16', name: '16mm² Cu Earth', conductor: 'Cu', insulation: 'PVC', size_mm2: 16, voltage_kv: 0.4, r_per_km: 1.38, x_per_km: 0, r0_per_km: 0, x0_per_km: 0, rated_amps: 76, cores: 1, construction: 'earth' },
  { id: 'earth_cu_25', name: '25mm² Cu Earth', conductor: 'Cu', insulation: 'PVC', size_mm2: 25, voltage_kv: 0.4, r_per_km: 0.8724, x_per_km: 0, r0_per_km: 0, x0_per_km: 0, rated_amps: 101, cores: 1, construction: 'earth' },
  { id: 'earth_cu_35', name: '35mm² Cu Earth', conductor: 'Cu', insulation: 'PVC', size_mm2: 35, voltage_kv: 0.4, r_per_km: 0.6288, x_per_km: 0, r0_per_km: 0, x0_per_km: 0, rated_amps: 125, cores: 1, construction: 'earth' },
  { id: 'earth_cu_50', name: '50mm² Cu Earth', conductor: 'Cu', insulation: 'PVC', size_mm2: 50, voltage_kv: 0.4, r_per_km: 0.4644, x_per_km: 0, r0_per_km: 0, x0_per_km: 0, rated_amps: 151, cores: 1, construction: 'earth' },
  { id: 'earth_cu_70', name: '70mm² Cu Earth', conductor: 'Cu', insulation: 'PVC', size_mm2: 70, voltage_kv: 0.4, r_per_km: 0.3216, x_per_km: 0, r0_per_km: 0, x0_per_km: 0, rated_amps: 192, cores: 1, construction: 'earth' },
  { id: 'earth_cu_95', name: '95mm² Cu Earth', conductor: 'Cu', insulation: 'PVC', size_mm2: 95, voltage_kv: 0.4, r_per_km: 0.2316, x_per_km: 0, r0_per_km: 0, x0_per_km: 0, rated_amps: 232, cores: 1, construction: 'earth' },
  { id: 'earth_cu_120', name: '120mm² Cu Earth', conductor: 'Cu', insulation: 'PVC', size_mm2: 120, voltage_kv: 0.4, r_per_km: 0.1836, x_per_km: 0, r0_per_km: 0, x0_per_km: 0, rated_amps: 269, cores: 1, construction: 'earth' },
  { id: 'earth_cu_150', name: '150mm² Cu Earth', conductor: 'Cu', insulation: 'PVC', size_mm2: 150, voltage_kv: 0.4, r_per_km: 0.1488, x_per_km: 0, r0_per_km: 0, x0_per_km: 0, rated_amps: 309, cores: 1, construction: 'earth' },
  { id: 'earth_cu_185', name: '185mm² Cu Earth', conductor: 'Cu', insulation: 'PVC', size_mm2: 185, voltage_kv: 0.4, r_per_km: 0.1189, x_per_km: 0, r0_per_km: 0, x0_per_km: 0, rated_amps: 353, cores: 1, construction: 'earth' },
  { id: 'earth_cu_240', name: '240mm² Cu Earth', conductor: 'Cu', insulation: 'PVC', size_mm2: 240, voltage_kv: 0.4, r_per_km: 0.09048, x_per_km: 0, r0_per_km: 0, x0_per_km: 0, rated_amps: 415, cores: 1, construction: 'earth' },
  { id: 'earth_cu_300', name: '300mm² Cu Earth', conductor: 'Cu', insulation: 'PVC', size_mm2: 300, voltage_kv: 0.4, r_per_km: 0.07212, x_per_km: 0, r0_per_km: 0, x0_per_km: 0, rated_amps: 477, cores: 1, construction: 'earth' },
  { id: 'earth_al_16', name: '16mm² Al Earth', conductor: 'Al', insulation: 'PVC', size_mm2: 16, voltage_kv: 0.4, r_per_km: 2.292, x_per_km: 0, r0_per_km: 0, x0_per_km: 0, rated_amps: 59, cores: 1, construction: 'earth' },
  { id: 'earth_al_25', name: '25mm² Al Earth', conductor: 'Al', insulation: 'PVC', size_mm2: 25, voltage_kv: 0.4, r_per_km: 1.44, x_per_km: 0, r0_per_km: 0, x0_per_km: 0, rated_amps: 79, cores: 1, construction: 'earth' },
  { id: 'earth_al_35', name: '35mm² Al Earth', conductor: 'Al', insulation: 'PVC', size_mm2: 35, voltage_kv: 0.4, r_per_km: 1.042, x_per_km: 0, r0_per_km: 0, x0_per_km: 0, rated_amps: 98, cores: 1, construction: 'earth' },
  { id: 'earth_al_50', name: '50mm² Al Earth', conductor: 'Al', insulation: 'PVC', size_mm2: 50, voltage_kv: 0.4, r_per_km: 0.7692, x_per_km: 0, r0_per_km: 0, x0_per_km: 0, rated_amps: 118, cores: 1, construction: 'earth' },
  { id: 'earth_al_70', name: '70mm² Al Earth', conductor: 'Al', insulation: 'PVC', size_mm2: 70, voltage_kv: 0.4, r_per_km: 0.5316, x_per_km: 0, r0_per_km: 0, x0_per_km: 0, rated_amps: 150, cores: 1, construction: 'earth' },
  { id: 'earth_al_95', name: '95mm² Al Earth', conductor: 'Al', insulation: 'PVC', size_mm2: 95, voltage_kv: 0.4, r_per_km: 0.384, x_per_km: 0, r0_per_km: 0, x0_per_km: 0, rated_amps: 181, cores: 1, construction: 'earth' },
  { id: 'earth_al_120', name: '120mm² Al Earth', conductor: 'Al', insulation: 'PVC', size_mm2: 120, voltage_kv: 0.4, r_per_km: 0.3036, x_per_km: 0, r0_per_km: 0, x0_per_km: 0, rated_amps: 210, cores: 1, construction: 'earth' },
  { id: 'earth_al_150', name: '150mm² Al Earth', conductor: 'Al', insulation: 'PVC', size_mm2: 150, voltage_kv: 0.4, r_per_km: 0.2472, x_per_km: 0, r0_per_km: 0, x0_per_km: 0, rated_amps: 241, cores: 1, construction: 'earth' },
  { id: 'earth_al_185', name: '185mm² Al Earth', conductor: 'Al', insulation: 'PVC', size_mm2: 185, voltage_kv: 0.4, r_per_km: 0.1968, x_per_km: 0, r0_per_km: 0, x0_per_km: 0, rated_amps: 275, cores: 1, construction: 'earth' },
  { id: 'earth_al_240', name: '240mm² Al Earth', conductor: 'Al', insulation: 'PVC', size_mm2: 240, voltage_kv: 0.4, r_per_km: 0.15, x_per_km: 0, r0_per_km: 0, x0_per_km: 0, rated_amps: 324, cores: 1, construction: 'earth' },
  { id: 'earth_al_300', name: '300mm² Al Earth', conductor: 'Al', insulation: 'PVC', size_mm2: 300, voltage_kv: 0.4, r_per_km: 0.12, x_per_km: 0, r0_per_km: 0, x0_per_km: 0, rated_amps: 372, cores: 1, construction: 'earth' },
  { id: 'surfix_2c_1.5', name: '1.5mm² Surfix 2C+E', conductor: 'Cu', insulation: 'PVC', size_mm2: 1.5, voltage_kv: 0.4, r_per_km: 14.48, x_per_km: 0.1, r0_per_km: 0, x0_per_km: 0, rated_amps: 19.5, cores: 2, construction: 'surfix' },
  { id: 'surfix_2c_2.5', name: '2.5mm² Surfix 2C+E', conductor: 'Cu', insulation: 'PVC', size_mm2: 2.5, voltage_kv: 0.4, r_per_km: 8.866, x_per_km: 0.095, r0_per_km: 0, x0_per_km: 0, rated_amps: 27, cores: 2, construction: 'surfix' },
  { id: 'surfix_2c_4', name: '4mm² Surfix 2C+E', conductor: 'Cu', insulation: 'PVC', size_mm2: 4, voltage_kv: 0.4, r_per_km: 5.516, x_per_km: 0.093, r0_per_km: 0, x0_per_km: 0, rated_amps: 36, cores: 2, construction: 'surfix' },
  { id: 'surfix_2c_6', name: '6mm² Surfix 2C+E', conductor: 'Cu', insulation: 'PVC', size_mm2: 6, voltage_kv: 0.4, r_per_km: 3.685, x_per_km: 0.09, r0_per_km: 0, x0_per_km: 0, rated_amps: 46, cores: 2, construction: 'surfix' },
  { id: 'surfix_3c_1.5', name: '1.5mm² Surfix 3C+E', conductor: 'Cu', insulation: 'PVC', size_mm2: 1.5, voltage_kv: 0.4, r_per_km: 14.48, x_per_km: 0.1, r0_per_km: 0, x0_per_km: 0, rated_amps: 17.5, cores: 3, construction: 'surfix' },
  { id: 'surfix_3c_2.5', name: '2.5mm² Surfix 3C+E', conductor: 'Cu', insulation: 'PVC', size_mm2: 2.5, voltage_kv: 0.4, r_per_km: 8.866, x_per_km: 0.095, r0_per_km: 0, x0_per_km: 0, rated_amps: 24, cores: 3, construction: 'surfix' },
  { id: 'surfix_3c_4', name: '4mm² Surfix 3C+E', conductor: 'Cu', insulation: 'PVC', size_mm2: 4, voltage_kv: 0.4, r_per_km: 5.516, x_per_km: 0.093, r0_per_km: 0, x0_per_km: 0, rated_amps: 32, cores: 3, construction: 'surfix' },
  { id: 'dali_2c_0.5', name: '0.5mm² x2C DALI', conductor: 'Cu', insulation: 'PVC', size_mm2: 0.5, voltage_kv: 0.4, r_per_km: 39, x_per_km: 0, r0_per_km: 0, x0_per_km: 0, rated_amps: 0, cores: 2, construction: 'control' },
  { id: 'dali_2c_1', name: '1mm² x2C DALI', conductor: 'Cu', insulation: 'PVC', size_mm2: 1, voltage_kv: 0.4, r_per_km: 19.5, x_per_km: 0, r0_per_km: 0, x0_per_km: 0, rated_amps: 0, cores: 2, construction: 'control' },
  { id: 'dali_2c_1.5', name: '1.5mm² x2C DALI', conductor: 'Cu', insulation: 'PVC', size_mm2: 1.5, voltage_kv: 0.4, r_per_km: 14.5, x_per_km: 0, r0_per_km: 0, x0_per_km: 0, rated_amps: 0, cores: 2, construction: 'control' },
  { id: 'sig010v_2c_1', name: '1.0mm² x2C 0-10V Signal', conductor: 'Cu', insulation: 'PVC', size_mm2: 1, voltage_kv: 0.4, r_per_km: 21.8, x_per_km: 0, r0_per_km: 0, x0_per_km: 0, rated_amps: 0, cores: 2, construction: 'control' },
  { id: 'bms_2c_1.5', name: '1.5mm² x2C Screened BMS', conductor: 'Cu', insulation: 'PVC', size_mm2: 1.5, voltage_kv: 0.4, r_per_km: 14.5, x_per_km: 0, r0_per_km: 0, x0_per_km: 0, rated_amps: 0, cores: 2, construction: 'control' },
];

// ─── Standard Overhead Line Conductor Library ───
// Bare overhead conductors by codeword (ACSR; Eskom AAAC) or area (other AAAC), used when a
// feeder's Feeder Type is "Overhead Line". Mirrored in
// backend/analysis/cable_sizing.py — a test fails when the two differ.
//   • size_mm2   — ALUMINIUM area (the area the fault-withstand check needs)
//   • strands / wire_mm / od_mm — aluminium strands (/ steel), strand and overall diameter
//   • r_per_km   — DC resistance at 20 °C (Eskom 240-152844641 Annex C where listed)
//   • x_per_km   — positive-sequence reactance at a nominal 1.2–1.7 m spacing
//   • r0/x0      — R0 = R1 + 0.148 (Carson earth return); X0 nominal, no earth wire
//   • rated_amps — 75 °C conductor, 30 °C ambient: Eskom 240-152844641 Rate A
//                 (mean of its 70 and 80 °C values). Conductors Eskom does not list
//                 are from an IEEE 738 heat balance at the conditions that
//                 reproduce its table (30 °C, 0.6 m/s, no sun), less 4 %. Only valid on a
//                 line whose clearances allow a 75 °C conductor.
//   • rate_name  — the name an item had before its area was corrected; keeps the
//                 user's saved unit rates attached.
const STANDARD_OVERHEAD_LINES = [
  { id: 'acsr_squirrel', name: 'ACSR Squirrel (21 mm²)', material: 'ACSR', size_mm2: 21, strands: '6/1', wire_mm: 2.11, od_mm: 6.33, r_per_km: 1.3677, x_per_km: 0.412, r0_per_km: 1.5157, x0_per_km: 1.442, rated_amps: 144, rate_name: 'ACSR Squirrel (20 mm²)' },
  { id: 'acsr_gopher', name: 'ACSR Gopher (26 mm²)', material: 'ACSR', size_mm2: 26, strands: '6/1', wire_mm: 2.36, od_mm: 7.08, r_per_km: 1.093, x_per_km: 0.4, r0_per_km: 1.241, x0_per_km: 1.4, rated_amps: 159 },
  { id: 'acsr_weasel', name: 'ACSR Weasel (32 mm²)', material: 'ACSR', size_mm2: 32, strands: '6/1', wire_mm: 2.59, od_mm: 7.77, r_per_km: 0.9077, x_per_km: 0.391, r0_per_km: 1.0557, x0_per_km: 1.369, rated_amps: 179, rate_name: 'ACSR Weasel (34 mm²)' },
  { id: 'acsr_fox', name: 'ACSR Fox (37 mm²)', material: 'ACSR', size_mm2: 37, strands: '6/1', wire_mm: 2.79, od_mm: 8.37, r_per_km: 0.7822, x_per_km: 0.388, r0_per_km: 0.9302, x0_per_km: 1.36, rated_amps: 204 },
  { id: 'acsr_ferret', name: 'ACSR Ferret (42 mm²)', material: 'ACSR', size_mm2: 42, strands: '6/1', wire_mm: 3.0, od_mm: 9.0, r_per_km: 0.6766, x_per_km: 0.383, r0_per_km: 0.8246, x0_per_km: 1.341, rated_amps: 217 },
  { id: 'acsr_rabbit', name: 'ACSR Rabbit (53 mm²)', material: 'ACSR', size_mm2: 53, strands: '6/1', wire_mm: 3.35, od_mm: 10.05, r_per_km: 0.5426, x_per_km: 0.371, r0_per_km: 0.6906, x0_per_km: 1.299, rated_amps: 250, rate_name: 'ACSR Rabbit (55 mm²)' },
  { id: 'acsr_mink', name: 'ACSR Mink (63 mm²)', material: 'ACSR', size_mm2: 63, strands: '6/1', wire_mm: 3.66, od_mm: 10.98, r_per_km: 0.4546, x_per_km: 0.366, r0_per_km: 0.6026, x0_per_km: 1.281, rated_amps: 282, rate_name: 'ACSR Mink (65 mm²)' },
  { id: 'acsr_dog', name: 'ACSR Dog (105 mm²)', material: 'ACSR', size_mm2: 105, strands: '6/7', wire_mm: 4.72, od_mm: 14.15, r_per_km: 0.2733, x_per_km: 0.35, r0_per_km: 0.4213, x0_per_km: 1.225, rated_amps: 393, rate_name: 'ACSR Dog (100 mm²)' },
  { id: 'acsr_hare', name: 'ACSR Hare (105 mm²)', material: 'ACSR', size_mm2: 105, strands: '6/1', wire_mm: 4.72, od_mm: 14.16, r_per_km: 0.2733, x_per_km: 0.348, r0_per_km: 0.4213, x0_per_km: 1.218, rated_amps: 393 },
  { id: 'acsr_wolf', name: 'ACSR Wolf (158 mm²)', material: 'ACSR', size_mm2: 158, strands: '30/7', wire_mm: 2.59, od_mm: 18.13, r_per_km: 0.1828, x_per_km: 0.331, r0_per_km: 0.3308, x0_per_km: 1.159, rated_amps: 522 },
  { id: 'acsr_lynx', name: 'ACSR Lynx (183 mm²)', material: 'ACSR', size_mm2: 183, strands: '30/7', wire_mm: 2.79, od_mm: 19.53, r_per_km: 0.1576, x_per_km: 0.32, r0_per_km: 0.3056, x0_per_km: 1.12, rated_amps: 571, rate_name: 'ACSR Lynx (226 mm²)' },
  { id: 'acsr_chickadee', name: 'ACSR Chickadee (201 mm²)', material: 'ACSR', size_mm2: 201, strands: '18/1', wire_mm: 3.77, od_mm: 18.87, r_per_km: 0.1427, x_per_km: 0.321, r0_per_km: 0.2907, x0_per_km: 1.126, rated_amps: 583 },
  { id: 'acsr_panther', name: 'ACSR Panther (212 mm²)', material: 'ACSR', size_mm2: 212, strands: '30/7', wire_mm: 3.0, od_mm: 21.0, r_per_km: 0.1363, x_per_km: 0.319, r0_per_km: 0.2843, x0_per_km: 1.117, rated_amps: 634 },
  { id: 'acsr_bear', name: 'ACSR Bear (264 mm²)', material: 'ACSR', size_mm2: 264, strands: '30/7', wire_mm: 3.35, od_mm: 23.45, r_per_km: 0.1093, x_per_km: 0.314, r0_per_km: 0.2573, x0_per_km: 1.098, rated_amps: 739 },
  { id: 'acsr_kingbird', name: 'ACSR Kingbird (323 mm²)', material: 'ACSR', size_mm2: 323, strands: '18/1', wire_mm: 4.78, od_mm: 23.9, r_per_km: 0.0891, x_per_km: 0.308, r0_per_km: 0.2371, x0_per_km: 1.077, rated_amps: 804 },
  { id: 'acsr_goat', name: 'ACSR Goat (324 mm²)', material: 'ACSR', size_mm2: 324, strands: '30/7', wire_mm: 3.71, od_mm: 25.97, r_per_km: 0.0891, x_per_km: 0.308, r0_per_km: 0.2371, x0_per_km: 1.077, rated_amps: 851 },
  { id: 'acsr_tern', name: 'ACSR Tern (404 mm²)', material: 'ACSR', size_mm2: 404, strands: '45/7', wire_mm: 3.38, od_mm: 27.0, r_per_km: 0.0718, x_per_km: 0.299, r0_per_km: 0.2198, x0_per_km: 1.049, rated_amps: 932 },
  { id: 'acsr_zebra', name: 'ACSR Zebra (429 mm²)', material: 'ACSR', size_mm2: 429, strands: '54/7', wire_mm: 3.18, od_mm: 28.62, r_per_km: 0.0674, x_per_km: 0.297, r0_per_km: 0.2154, x0_per_km: 1.04, rated_amps: 981, rate_name: 'ACSR Zebra (428 mm²)' },
  { id: 'aaac_acacia', name: 'AAAC Acacia (24 mm²)', material: 'AAAC', size_mm2: 24, strands: '7', wire_mm: 2.08, od_mm: 6.24, r_per_km: 1.39, x_per_km: 0.397, r0_per_km: 1.538, x0_per_km: 1.3895, rated_amps: 151 },
  { id: 'aaac_35', name: 'AAAC 35 (42 mm²)', material: 'AAAC', size_mm2: 42, strands: '7', wire_mm: 2.77, od_mm: 8.31, r_per_km: 0.785, x_per_km: 0.379, r0_per_km: 0.933, x0_per_km: 1.3265, rated_amps: 219 },
  { id: 'aaac_50', name: 'AAAC 50 mm²', material: 'AAAC', size_mm2: 50, strands: '7', wire_mm: 3.02, od_mm: 9.06, r_per_km: 0.6752, x_per_km: 0.372, r0_per_km: 0.8232, x0_per_km: 1.302, rated_amps: 220 },
  { id: 'aaac_pine', name: 'AAAC Pine (72 mm²)', material: 'AAAC', size_mm2: 72, strands: '7', wire_mm: 3.61, od_mm: 10.83, r_per_km: 0.462, x_per_km: 0.362, r0_per_km: 0.61, x0_per_km: 1.267, rated_amps: 306 },
  { id: 'aaac_100', name: 'AAAC 100 mm²', material: 'AAAC', size_mm2: 100, strands: '19', wire_mm: 2.59, od_mm: 12.95, r_per_km: 0.3388, x_per_km: 0.351, r0_per_km: 0.4868, x0_per_km: 1.229, rated_amps: 346 },
  { id: 'aaac_oak', name: 'AAAC Oak (119 mm²)', material: 'AAAC', size_mm2: 119, strands: '7', wire_mm: 4.65, od_mm: 13.95, r_per_km: 0.279, x_per_km: 0.346, r0_per_km: 0.427, x0_per_km: 1.211, rated_amps: 411 },
  { id: 'aaac_150', name: 'AAAC 150 mm²', material: 'AAAC', size_mm2: 150, strands: '19', wire_mm: 3.17, od_mm: 15.85, r_per_km: 0.2222, x_per_km: 0.336, r0_per_km: 0.3702, x0_per_km: 1.176, rated_amps: 454 },
  { id: 'aaac_200', name: 'AAAC 200 mm²', material: 'AAAC', size_mm2: 200, strands: '19', wire_mm: 3.66, od_mm: 18.3, r_per_km: 0.1657, x_per_km: 0.325, r0_per_km: 0.3137, x0_per_km: 1.138, rated_amps: 550 },
  // LV aerial bundled conductor, SANS 1418 supporting-core bundle, 0.6/1 kV XLPE.
  // R20, X and rating (90 °C, 35 °C still air, shade) from the CBi-electric:
  // african cables sheets (Feb 2026; 16 mm² May 2006). R0/X0 = the
  // phase cores with the whole return in the supporting neutral core.
  { id: 'abc_16', name: 'ABC 3×16 + 54.6 mm²', material: 'ABC', size_mm2: 16, strands: 'abc', wire_mm: 0, od_mm: 29.3, r_per_km: 1.91, x_per_km: 0.091, r0_per_km: 3.8, x0_per_km: 0.3406, rated_amps: 87 },
  { id: 'abc_25', name: 'ABC 3×25 + 54.6 mm²', material: 'ABC', size_mm2: 25, strands: 'abc', wire_mm: 0, od_mm: 33.0, r_per_km: 1.2, x_per_km: 0.09, r0_per_km: 3.09, x0_per_km: 0.3323, rated_amps: 111 },
  { id: 'abc_35', name: 'ABC 3×35 + 54.6 mm²', material: 'ABC', size_mm2: 35, strands: 'abc', wire_mm: 0, od_mm: 35.5, r_per_km: 0.868, x_per_km: 0.09, r0_per_km: 2.758, x0_per_km: 0.3292, rated_amps: 138 },
  { id: 'abc_50', name: 'ABC 3×50 + 54.6 mm²', material: 'ABC', size_mm2: 50, strands: 'abc', wire_mm: 0, od_mm: 38.0, r_per_km: 0.641, x_per_km: 0.084, r0_per_km: 2.531, x0_per_km: 0.3248, rated_amps: 168 },
  { id: 'abc_70', name: 'ABC 3×70 + 54.6 mm²', material: 'ABC', size_mm2: 70, strands: 'abc', wire_mm: 0, od_mm: 42.5, r_per_km: 0.443, x_per_km: 0.083, r0_per_km: 2.333, x0_per_km: 0.3243, rated_amps: 213 },
  { id: 'abc_95', name: 'ABC 3×95 + 54.6 mm²', material: 'ABC', size_mm2: 95, strands: 'abc', wire_mm: 0, od_mm: 46.5, r_per_km: 0.32, x_per_km: 0.08, r0_per_km: 2.21, x0_per_km: 0.3233, rated_amps: 258 },
  { id: 'abc_120', name: 'ABC 3×120 + 70 mm²', material: 'ABC', size_mm2: 120, strands: 'abc', wire_mm: 0, od_mm: 50.5, r_per_km: 0.253, x_per_km: 0.078, r0_per_km: 1.753, x0_per_km: 0.3179, rated_amps: 300 },
  { id: 'abc_150', name: 'ABC 3×150 + 70 mm²', material: 'ABC', size_mm2: 150, strands: 'abc', wire_mm: 0, od_mm: 52.5, r_per_km: 0.206, x_per_km: 0.077, r0_per_km: 1.706, x0_per_km: 0.3184, rated_amps: 339 },
];

// Structures the line geometry can start from. Coordinates and sources live in
// backend/analysis/line_geometry.py STRUCTURES (a test checks the ids match).
const LINE_STRUCTURES = [
  { value: 'auto', label: 'Typical for the voltage (assumed)' },
  { value: 'mv_delta_2500', label: 'MV delta, 2.5 m crossarm (D-DT-1743)' },
  { value: 'mv_delta_1300', label: 'MV delta, 1.3 m crossarm (D-DT-1734)' },
  { value: 'mv_vertical_800', label: 'MV vertical, 800 mm (D-DT-1711)' },
  { value: 'lv_vertical_300', label: 'LV open wire, 300 mm (typical)' },
  { value: 'hv66_flat', label: '66 kV flat, 2.5 m (typical)' },
  { value: 'hv132_delta_ew', label: '132 kV, 4 m, earth wire (typical)' },
];

// ─── Standard Transformer Library ───
// Typical distribution & power transformers per IEC 60076 / SANS 780
const STANDARD_TRANSFORMERS = [
  // Distribution transformers (11/0.42 kV)
  { id: 'xfmr_16kva',    name: '16 kVA 11/0.42kV',     rated_mva: 0.016,  voltage_hv_kv: 11,  voltage_lv_kv: 0.42, z_percent: 4.0,  x_r_ratio: 1.5, vector_group: 'Dyn11' },
  { id: 'xfmr_25kva',    name: '25 kVA 11/0.42kV',     rated_mva: 0.025,  voltage_hv_kv: 11,  voltage_lv_kv: 0.42, z_percent: 4.0,  x_r_ratio: 1.8, vector_group: 'Dyn11' },
  { id: 'xfmr_50kva',    name: '50 kVA 11/0.42kV',     rated_mva: 0.05,   voltage_hv_kv: 11,  voltage_lv_kv: 0.42, z_percent: 4.0,  x_r_ratio: 2.0, vector_group: 'Dyn11' },
  { id: 'xfmr_100kva',   name: '100 kVA 11/0.42kV',    rated_mva: 0.1,    voltage_hv_kv: 11,  voltage_lv_kv: 0.42, z_percent: 4.0,  x_r_ratio: 3.0, vector_group: 'Dyn11' },
  { id: 'xfmr_200kva',   name: '200 kVA 11/0.42kV',    rated_mva: 0.2,    voltage_hv_kv: 11,  voltage_lv_kv: 0.42, z_percent: 4.0,  x_r_ratio: 4.0, vector_group: 'Dyn11' },
  { id: 'xfmr_315kva',   name: '315 kVA 11/0.42kV',    rated_mva: 0.315,  voltage_hv_kv: 11,  voltage_lv_kv: 0.42, z_percent: 4.0,  x_r_ratio: 5.0, vector_group: 'Dyn11' },
  { id: 'xfmr_500kva',   name: '500 kVA 11/0.42kV',    rated_mva: 0.5,    voltage_hv_kv: 11,  voltage_lv_kv: 0.42, z_percent: 4.5,  x_r_ratio: 6.0, vector_group: 'Dyn11' },
  { id: 'xfmr_750kva',   name: '750 kVA 11/0.42kV',    rated_mva: 0.75,   voltage_hv_kv: 11,  voltage_lv_kv: 0.42, z_percent: 5.0,  x_r_ratio: 7.0, vector_group: 'Dyn11' },
  { id: 'xfmr_1000kva',  name: '1000 kVA 11/0.42kV',   rated_mva: 1.0,    voltage_hv_kv: 11,  voltage_lv_kv: 0.42, z_percent: 5.0,  x_r_ratio: 8.0, vector_group: 'Dyn11' },
  { id: 'xfmr_1500kva',  name: '1500 kVA 11/0.42kV',   rated_mva: 1.5,    voltage_hv_kv: 11,  voltage_lv_kv: 0.42, z_percent: 5.75, x_r_ratio: 9.0, vector_group: 'Dyn11' },
  { id: 'xfmr_2000kva',  name: '2000 kVA 11/0.42kV',   rated_mva: 2.0,    voltage_hv_kv: 11,  voltage_lv_kv: 0.42, z_percent: 6.0,  x_r_ratio: 10,  vector_group: 'Dyn11' },
  // Medium voltage transformers (33/11 kV)
  { id: 'xfmr_3150kva',  name: '3.15 MVA 33/11kV',     rated_mva: 3.15,   voltage_hv_kv: 33,  voltage_lv_kv: 11,   z_percent: 7.0,  x_r_ratio: 10,  vector_group: 'Dyn11' },
  { id: 'xfmr_5mva',     name: '5 MVA 33/11kV',        rated_mva: 5,      voltage_hv_kv: 33,  voltage_lv_kv: 11,   z_percent: 7.5,  x_r_ratio: 12,  vector_group: 'Dyn11' },
  { id: 'xfmr_10mva',    name: '10 MVA 33/11kV',       rated_mva: 10,     voltage_hv_kv: 33,  voltage_lv_kv: 11,   z_percent: 8.0,  x_r_ratio: 15,  vector_group: 'Dyn11' },
  { id: 'xfmr_20mva',    name: '20 MVA 33/11kV',       rated_mva: 20,     voltage_hv_kv: 33,  voltage_lv_kv: 11,   z_percent: 10.0, x_r_ratio: 18,  vector_group: 'Dyn11' },
  // Power transformers (132/33 kV)
  // YNd11 units: the delta LV winding provides no 33 kV earth-fault source —
  // these assume a separate NECRT (neutral earthing compensator/resistor
  // transformer) earths the 33 kV network, per common utility practice.
  { id: 'xfmr_20mva_hv', name: '20 MVA 132/33kV',      rated_mva: 20,     voltage_hv_kv: 132, voltage_lv_kv: 33,   z_percent: 10.0, x_r_ratio: 20,  vector_group: 'YNd11' },
  { id: 'xfmr_40mva',    name: '40 MVA 132/33kV',      rated_mva: 40,     voltage_hv_kv: 132, voltage_lv_kv: 33,   z_percent: 12.5, x_r_ratio: 25,  vector_group: 'YNd11' },
  { id: 'xfmr_80mva',    name: '80 MVA 132/33kV',      rated_mva: 80,     voltage_hv_kv: 132, voltage_lv_kv: 33,   z_percent: 14.0, x_r_ratio: 30,  vector_group: 'YNd11' },
  // Power transformers (132/11 kV)
  { id: 'xfmr_10mva_132', name: '10 MVA 132/11kV',     rated_mva: 10,     voltage_hv_kv: 132, voltage_lv_kv: 11,   z_percent: 9.0,  x_r_ratio: 15,  vector_group: 'YNd11' },
  { id: 'xfmr_20mva_132', name: '20 MVA 132/11kV',     rated_mva: 20,     voltage_hv_kv: 132, voltage_lv_kv: 11,   z_percent: 10.0, x_r_ratio: 20,  vector_group: 'YNd11' },
];

// ─── NRS 034-1 / CTEF100 Load-Class Library (ADMD demand estimation) ───
// Residential consumer classes for After-Diversity Maximum Demand (ADMD)
// reticulation design. Herman-Beta parameters a=α, b=β, c=scaling; admd is the
// per-consumer After-Diversity Maximum Demand (kVA); mu/sigma are the Normal-
// approximation mean/std-dev currents (A). phase 1 = single-phase (per consumer),
// phase 3 = three-phase (parameters are per-phase). Editable via Settings and sent
// to the backend /api/analysis/admd engine as loadClassLib.
// Source: CTEF100 Appendix A1 (CoCT-modified NRS 034-1 Table 3, 15-year) and
// NRS 034-1 Table 3a reference values.
const STANDARD_LOAD_CLASSES = [
  // CTEF100 Appendix A1 (active default set)
  { id: 'informal',      label: 'Informal Settlement',      lsm: '3-4', a: 0.87, b: 4.61, c: 40, admd: 1.46, mu: 6.33,  sigma: 5.73,  phase: 1 },
  { id: 'township',      label: 'Township Area',            lsm: '5-6', a: 0.98, b: 2.41, c: 40, admd: 2.66, mu: 11.54, sigma: 8.65,  phase: 1 },
  { id: 'urban1',        label: 'Urban Residential I',      lsm: '7',   a: 1.22, b: 2.96, c: 60, admd: 4.04, mu: 17.48, sigma: 11.98, phase: 1 },
  { id: 'urban2',        label: 'Urban Residential II',     lsm: '8-9', a: 1.05, b: 1.70, c: 60, admd: 5.31, mu: 22.98, sigma: 15.06, phase: 1 },
  { id: 'upmarket1',     label: 'Urban Upmarket I',         lsm: '10',  a: 0.94, b: 1.25, c: 60, admd: 5.96, mu: 25.80, sigma: 16.64, phase: 1 },
  { id: 'upmarket1_3ph', label: 'Urban Upmarket I (3Φ)',    lsm: '10',  a: 0.54, b: 3.25, c: 60, admd: 1.99, mu: 8.60,  sigma: 9.61,  phase: 3 },
  { id: 'upmarket2_3ph', label: 'Urban Upmarket II (3Φ)',   lsm: '>10', a: 0.50, b: 2.12, c: 60, admd: 2.65, mu: 11.47, sigma: 12.39, phase: 3 },
  // NRS 034-1 Table 3a reference values
  { id: 'ruralSet',      label: 'Rural Settlement',         lsm: '1',   a: 0.35, b: 2.88, c: 20, admd: 0.50, mu: 2.17,  sigma: 3.03,  phase: 1 },
  { id: 'ruralVil',      label: 'Rural Village',            lsm: '1-2', a: 0.48, b: 2.13, c: 20, admd: 0.84, mu: 3.65,  sigma: 4.07,  phase: 1 },
  { id: 'urbanTwn_nrs',  label: 'Urban Townhouse Complex',  lsm: '8',   a: 1.42, b: 4.13, c: 80, admd: 4.70, mu: 20.43, sigma: 13.63, phase: 1 },
  { id: 'urbanEst_nrs',  label: 'Urban Multi-Storey/Estate',lsm: '8+',  a: 1.37, b: 3.39, c: 80, admd: 5.30, mu: 23.04, sigma: 15.09, phase: 1 },
];

// Diversity/unbalance correction-factor method names (Empirical method only).
// The actual DCF/UCF formulae live in the backend engine (admd.py).
const LOAD_CLASS_CORRECTIONS = ['AMEU', 'British', 'None'];
const ESTIMATION_METHODS = ['Empirical', 'Herman Beta'];

// ─── IEC 60364-5-52 Standards Database ───
// [T1][T2][T3] Installation methods, current-carrying capacities and grouping
// factors are GENERATED into js/iec-60364-data.js (IEC_INSTALLATION_METHODS,
// IEC_AMPACITY, IEC_GROUPING, IEC_GROUPING_LABELS) from the same reference
// file as the backend's iec_60364_data.py. Look them up through IecAmpacity
// below, never directly.

// Ambient temperature correction factors — IEC 60364-5-52 Table B.52.14/15
// Reference ambient: 30°C for air, 20°C for ground
const IEC_TEMP_CORRECTION = {
  air: {
    pvc:  { 10: 1.22, 15: 1.17, 20: 1.12, 25: 1.06, 30: 1.00, 35: 0.94, 40: 0.87, 45: 0.79, 50: 0.71, 55: 0.61, 60: 0.50 },
    xlpe: { 10: 1.15, 15: 1.12, 20: 1.08, 25: 1.04, 30: 1.00, 35: 0.96, 40: 0.91, 45: 0.87, 50: 0.82, 55: 0.76, 60: 0.71, 65: 0.65, 70: 0.58, 75: 0.50, 80: 0.41 },
  },
  ground: {
    pvc:  { 10: 1.10, 15: 1.05, 20: 1.00, 25: 0.95, 30: 0.89, 35: 0.84, 40: 0.77, 45: 0.71, 50: 0.63, 55: 0.55, 60: 0.45 },
    xlpe: { 10: 1.07, 15: 1.04, 20: 1.00, 25: 0.96, 30: 0.93, 35: 0.89, 40: 0.85, 45: 0.80, 50: 0.76, 55: 0.71, 60: 0.65, 65: 0.60, 70: 0.53, 75: 0.46, 80: 0.38 },
  },
};

// Soil thermal resistivity correction — IEC 60364-5-52 Table B.52.16
// Reference: 2.5 K·m/W. [L2] Published for cables in buried ducts; direct-buried
// cables would get higher factors below 2.5 K·m/W, so this is conservative for D2.
const IEC_SOIL_RESISTIVITY_FACTORS = {
  0.5: 1.28,
  0.7: 1.20,
  1.0: 1.18,
  1.5: 1.10,
  2.0: 1.05,
  2.5: 1.00,
  3.0: 0.96,
};

// ─── NEC Article 310 Ampacity Tables ─────────────────────────────────────────

// NEC Article 310.16 — Allowable Ampacities of Insulated Conductors
// Rated Up to and Including 2000 Volts, 60°C Through 90°C
// Not More Than 3 Current-Carrying Conductors in Raceway, Cable, or Earth
// Based on Ambient Temperature of 30°C (86°F)
// Columns: 60°C (TW, UF) | 75°C (RHW, THHW, THW, THWN, XHHW, USE, ZW) | 90°C (THHN, THHW, THW-2, THWN-2, USE-2, XHH, XHHW, XHHW-2, ZW-2)
const NEC_310_AMPACITY_TABLE = {
  // AWG/kcmil: { cu_60: A, cu_75: A, cu_90: A, al_60: A, al_75: A, al_90: A }
  '14':   { cu_60: 15,  cu_75: 20,  cu_90: 25,  al_60: null, al_75: null, al_90: null },
  '12':   { cu_60: 20,  cu_75: 25,  cu_90: 30,  al_60: 15,   al_75: 20,   al_90: 25 },
  '10':   { cu_60: 30,  cu_75: 35,  cu_90: 40,  al_60: 25,   al_75: 30,   al_90: 35 },
  '8':    { cu_60: 40,  cu_75: 50,  cu_90: 55,  al_60: 35,   al_75: 40,   al_90: 45 },
  '6':    { cu_60: 55,  cu_75: 65,  cu_90: 75,  al_60: 40,   al_75: 50,   al_90: 55 },
  '4':    { cu_60: 70,  cu_75: 85,  cu_90: 95,  al_60: 55,   al_75: 65,   al_90: 75 },
  '3':    { cu_60: 85,  cu_75: 100, cu_90: 115, al_60: 65,   al_75: 75,   al_90: 85 },
  '2':    { cu_60: 95,  cu_75: 115, cu_90: 130, al_60: 75,   al_75: 90,   al_90: 100 },
  '1':    { cu_60: 110, cu_75: 130, cu_90: 145, al_60: 85,   al_75: 100,  al_90: 115 },
  '1/0':  { cu_60: 125, cu_75: 150, cu_90: 170, al_60: 100,  al_75: 120,  al_90: 135 },
  '2/0':  { cu_60: 145, cu_75: 175, cu_90: 195, al_60: 115,  al_75: 135,  al_90: 150 },
  '3/0':  { cu_60: 165, cu_75: 200, cu_90: 225, al_60: 130,  al_75: 155,  al_90: 175 },
  '4/0':  { cu_60: 195, cu_75: 230, cu_90: 260, al_60: 150,  al_75: 180,  al_90: 205 },
  '250':  { cu_60: 215, cu_75: 255, cu_90: 290, al_60: 170,  al_75: 205,  al_90: 230 },
  '300':  { cu_60: 240, cu_75: 285, cu_90: 320, al_60: 190,  al_75: 230,  al_90: 255 },
  '350':  { cu_60: 260, cu_75: 310, cu_90: 350, al_60: 210,  al_75: 250,  al_90: 280 },
  '400':  { cu_60: 280, cu_75: 335, cu_90: 380, al_60: 225,  al_75: 270,  al_90: 305 },
  '500':  { cu_60: 320, cu_75: 380, cu_90: 430, al_60: 260,  al_75: 310,  al_90: 350 },
  '600':  { cu_60: 355, cu_75: 420, cu_90: 475, al_60: 285,  al_75: 340,  al_90: 385 },
  '700':  { cu_60: 385, cu_75: 460, cu_90: 520, al_60: 310,  al_75: 375,  al_90: 420 },
  '750':  { cu_60: 400, cu_75: 475, cu_90: 535, al_60: 320,  al_75: 385,  al_90: 435 },
  '800':  { cu_60: 410, cu_75: 490, cu_90: 555, al_60: 330,  al_75: 395,  al_90: 450 },
  '900':  { cu_60: 435, cu_75: 520, cu_90: 585, al_60: 355,  al_75: 425,  al_90: 480 },
  '1000': { cu_60: 455, cu_75: 545, cu_90: 615, al_60: 375,  al_75: 445,  al_90: 500 },
};

// NEC Table 310.15(B)(1) — Ambient Temperature Correction Factors
const NEC_TEMP_CORRECTION = {
  // ambient_temp_c: { '60C': factor, '75C': factor, '90C': factor }
  21: { '60C': 1.08, '75C': 1.04, '90C': 1.04 },
  26: { '60C': 1.00, '75C': 1.00, '90C': 1.00 },
  30: { '60C': 1.00, '75C': 1.00, '90C': 1.00 },
  31: { '60C': 0.91, '75C': 0.94, '90C': 0.96 },
  36: { '60C': 0.91, '75C': 0.94, '90C': 0.96 },
  40: { '60C': 0.82, '75C': 0.88, '90C': 0.91 },
  41: { '60C': 0.82, '75C': 0.88, '90C': 0.91 },
  45: { '60C': 0.71, '75C': 0.82, '90C': 0.87 },
  46: { '60C': 0.71, '75C': 0.82, '90C': 0.87 },
  50: { '60C': 0.58, '75C': 0.75, '90C': 0.82 },
  51: { '60C': 0.58, '75C': 0.75, '90C': 0.82 },
  55: { '60C': 0.41, '75C': 0.67, '90C': 0.76 },
  60: { '60C': null, '75C': 0.58, '90C': 0.71 },
  65: { '60C': null, '75C': 0.47, '90C': 0.65 },
  70: { '60C': null, '75C': 0.33, '90C': 0.58 },
  75: { '60C': null, '75C': null, '90C': 0.50 },
  80: { '60C': null, '75C': null, '90C': 0.41 },
};

// NEC Table 310.15(C)(1) — Conduit Fill Adjustment Factors
const NEC_CONDUIT_FILL_FACTORS = {
  1: 1.00,
  2: 1.00,
  3: 1.00,
  4: 0.80,
  5: 0.80,
  6: 0.80,
  7: 0.70,
  8: 0.70,
  9: 0.70,
  10: 0.50,
  11: 0.50,
  20: 0.50,
  21: 0.45,
  30: 0.45,
  31: 0.40,
  40: 0.40,
};

// AWG/kcmil to mm² cross-reference for NEC ↔ IEC conversion
const AWG_TO_MM2 = {
  '14': 2.08, '12': 3.31, '10': 5.26, '8': 8.37, '6': 13.3,
  '4': 21.2, '3': 26.7, '2': 33.6, '1': 42.4,
  '1/0': 53.5, '2/0': 67.4, '3/0': 85.0, '4/0': 107.2,
  '250': 127, '300': 152, '350': 177, '400': 203,
  '500': 253, '600': 304, '700': 355, '750': 380,
  '800': 405, '900': 456, '1000': 507,
};

// IEC 60909 Voltage Factors — Table 1
const IEC_60909_VOLTAGE_FACTORS = {
  lv:  { cmax: 1.05, cmin: 0.95, description: 'Low voltage (≤ 1 kV)' },
  mv:  { cmax: 1.10, cmin: 1.00, description: 'Medium voltage (1–35 kV)' },
  hv:  { cmax: 1.10, cmin: 1.00, description: 'High voltage (> 35 kV)' },
};

// Standard cable sizes (mm²) per IEC
const IEC_STANDARD_SIZES = [1.5, 2.5, 4, 6, 10, 16, 25, 35, 50, 70, 95, 120, 150, 185, 240, 300, 400, 500, 630];

// ─── IEC 60364-5-52 lookups (mirror of backend/analysis/iec_60364_tables.py) ───
const IecAmpacity = {
  // Legacy grouping names saved in older projects → the IEC row they describe.
  LEGACY: {
    single_layer_wall: 'single_layer_wall_floor',
    single_layer_floor: 'single_layer_wall_floor',
    single_layer_tray_touching: 'single_layer_perforated_tray',
    single_layer_tray_spaced: 'single_layer_perforated_tray',
    trefoil_tray_touching: 'single_layer_perforated_tray',
  },

  method(code) {
    return IEC_INSTALLATION_METHODS.find(m => m.code === code) || null;
  },

  isBuried(code) {
    const m = this.method(code);
    return !!m && m.env === 'ground';
  },

  _key(conductor, insulation) {
    const c = String(conductor || 'cu').toLowerCase().startsWith('al') ? 'al' : 'cu';
    const i = String(insulation || 'pvc').toLowerCase() === 'xlpe' ? 'xlpe' : 'pvc';
    return `${i}_${c}`;
  },

  // Base capacity (A) or null. loaded: 2 = single-phase, 3 = three-phase (default).
  base(size, method, conductor, insulation, loaded = 3) {
    const cells = ((IEC_AMPACITY[this._key(conductor, insulation)] || {})[Number(loaded) === 2 ? 2 : 3] || {})[method];
    if (!cells) return null;
    const v = cells[String(Number(size))];
    return v != null ? v : null;
  },

  // Grouping rows offered for a method: air rows for A–C/E–G, B.52.19 for D1, B.52.18 for D2.
  groupingOptions(method) {
    const fam = method === 'D1' ? 'ducts' : method === 'D2' ? 'buried' : 'air';
    return Object.keys(IEC_GROUPING).filter(n => IEC_GROUPING[n].env === fam)
      .map(n => [n, IEC_GROUPING_LABELS[n] || n]);
  },

  // { name, note } — the IEC row actually used for this method.
  resolveGrouping(name, method) {
    let n = this.LEGACY[name] || name;
    if (!IEC_GROUPING[n]) n = 'bunched';
    const buried = this.isBuried(method);
    const fam = IEC_GROUPING[n].env;
    if (buried && fam === 'air') {
      return { name: method === 'D1' ? 'ducts_mc_touching' : 'buried_touching',
               note: `buried method ${method}: grouping from ${method === 'D1' ? 'B.52.19' : 'B.52.18'} (touching)` };
    }
    if (!buried && fam !== 'air') return { name: 'bunched', note: `air method ${method}: B.52.17 bunched` };
    return { name: n, note: '' };
  },

  // [L1] Step UP to the next tabulated circuit count (no interpolation).
  groupFactor(name, circuits) {
    const f = IEC_GROUPING[name].factors;
    const n = Math.max(1, parseInt(circuits, 10) || 1);
    const counts = Object.keys(f).map(Number).sort((a, b) => a - b);
    for (const c of counts) if (c >= n) return { factor: f[c], beyond: false };
    return { factor: f[counts[counts.length - 1]], beyond: name === 'bunched' || IEC_GROUPING[name].env !== 'air' };
  },

  _interp(table, x) {
    const keys = Object.keys(table).map(Number).sort((a, b) => a - b);
    if (x <= keys[0]) return table[keys[0]];
    if (x >= keys[keys.length - 1]) return table[keys[keys.length - 1]];
    for (let i = 0; i < keys.length - 1; i++) {
      if (keys[i] <= x && x <= keys[i + 1]) {
        const a = table[keys[i]], b = table[keys[i + 1]];
        return a + (x - keys[i]) / (keys[i + 1] - keys[i]) * (b - a);
      }
    }
    return 1.0;
  },

  // Combined derating per IEC 60364-5-52 (ambient × grouping × soil). No depth factor [T5].
  derating({ method, ambient = 30, insulation = 'pvc', grouping = 'bunched', circuits = 1, soil = 2.5 }) {
    const buried = this.isBuried(method);
    const env = buried ? 'ground' : 'air';
    const ins = String(insulation).toLowerCase() === 'xlpe' ? 'xlpe' : 'pvc';
    const temp = this._interp(IEC_TEMP_CORRECTION[env][ins], Number(ambient));
    const g = this.resolveGrouping(grouping, method);
    const gf = this.groupFactor(g.name, circuits);
    const soilF = buried ? this._interp(IEC_SOIL_RESISTIVITY_FACTORS, Number(soil)) : 1.0;
    return { env, temp, group: gf.factor, groupName: g.name, groupNote: g.note,
             beyond: gf.beyond, soil: soilF, combined: temp * gf.factor * soilF };
  },
};

// ─── IDMT Relay Curve Parameters ───
// IEC 60255 inverse-time curves: t = TDS * (k / (M^a - 1)) + c
// IEEE C37.112 curves: t = TDS * (A / (M^p - 1) + B)
// Definite Time: t = TDS (fixed delay for all currents above pickup)
// Where M = I/Ipickup (current multiple)
const IDMT_CURVES = {
  'IEC Standard Inverse':     { std: 'IEC', k: 0.14,   a: 0.02,  c: 0 },
  'IEC Very Inverse':         { std: 'IEC', k: 13.5,   a: 1.0,   c: 0 },
  'IEC Extremely Inverse':    { std: 'IEC', k: 80.0,   a: 2.0,   c: 0 },
  'IEC Long Time Inverse':    { std: 'IEC', k: 120.0,  a: 1.0,   c: 0 },
  'IEEE Moderately Inverse':  { std: 'IEEE', A: 0.0515, p: 0.02,  B: 0.114 },
  'IEEE Very Inverse':        { std: 'IEEE', A: 19.61,  p: 2.0,   B: 0.491 },
  'IEEE Extremely Inverse':   { std: 'IEEE', A: 28.2,   p: 2.0,   B: 0.1217 },
  'Definite Time':            { std: 'DT' },
};

// [TC2] IEC 60255-151 specifies the inverse characteristic between 2 and
// G_D = 20 x Gs (the value relay manufacturers ship); above G_D the operate
// time is held at t(G_D). Without the hold the pure equation keeps falling —
// IEC EI is 84 % faster at 50x than at 20x — understating arc-flash clearing
// and a downstream relay's time in grading. Per relay: idmt_max_multiple
// (0 = no limit). Mirrored in backend/analysis/arcflash.py.
const IDMT_MAX_MULTIPLE = 20;

// Calculate relay trip time for a given current multiple M and TDS
// Voltage-unbalance limit (%) for a bus voltage — the same rule as the
// unbalanced load flow's warning: LV the IEC 61000-2-2 compatibility level,
// MV / HV the IEC/TR 61000-3-13 indicative planning levels.
function vufLimitPct(kv) {
  const v = Number(kv) || 0;
  if (v <= 1.0) return 2.0;
  if (v <= 35.0) return 1.8;
  return 1.4;
}

function idmtTripTime(curveName, M, TDS, maxMultiple = IDMT_MAX_MULTIPLE) {
  if (M <= 1) return Infinity;
  const c = IDMT_CURVES[curveName];
  if (!c) return Infinity;
  if (c.std === 'DT') {
    return TDS; // Definite time: time_dial is the fixed operate delay in seconds
  }
  const lim = (maxMultiple === undefined || maxMultiple === null || maxMultiple === '')
    ? IDMT_MAX_MULTIPLE : Number(maxMultiple);
  if (lim > 1) M = Math.min(M, lim);
  if (c.std === 'IEC') {
    return TDS * (c.k / (Math.pow(M, c.a) - 1) + c.c);
  }
  return TDS * (c.A / (Math.pow(M, c.p) - 1) + c.B);
}

// ─── CT Saturation Model ───
// Models the effect of CT core saturation on the effective current seen by relays.
// Based on IEC 61869-2 accuracy limit factor (ALF) and knee-point voltage.
//
// When the CT saturates, the secondary waveform is clipped, reducing the RMS
// current the relay actually measures.  This increases relay operating time.

/**
 * Parse a CT ratio string like "400/5" → { primary: 400, secondary: 5, ratio: 80 }
 */
function parseCTRatio(ratioStr) {
  if (!ratioStr || typeof ratioStr !== 'string') return { primary: 400, secondary: 5, ratio: 80 };
  const parts = ratioStr.split('/').map(Number);
  if (parts.length === 2 && parts[0] > 0 && parts[1] > 0) {
    return { primary: parts[0], secondary: parts[1], ratio: parts[0] / parts[1] };
  }
  return { primary: 400, secondary: 5, ratio: 80 };
}

/**
 * Classify a CT accuracy class — mirrors backend ct_model.parse_ct_accuracy_class.
 * [C4] IEC 61869-2 5P20 / 10P10 / 5PR10 (low remanence), PX / PXR / TPx
 * (knee point must be entered), IEEE C-class (C200), measuring classes
 * (0.5, 0.2S, 0.5FS5 — FS is the limit factor). Guessed kinds carry a warning.
 * @returns {{kind: string, alf: number, cVoltage: number|null, warning: string|null}}
 */
function parseCTAccuracyClass(accuracyClass) {
  const s = typeof accuracyClass === 'string' ? accuracyClass.trim() : '';
  if (!s) return { kind: 'P', alf: 20, cVoltage: null, warning: null };
  let m = s.match(/(\d+(?:\.\d+)?)\s*P\s*(R?)\s*(\d+)/i);
  if (m) return { kind: 'P', alf: parseFloat(m[3]), cVoltage: null, warning: null };
  m = s.match(/^\s*[CK]\s*(\d+)\s*$/i);
  if (m) return { kind: 'C', alf: 20, cVoltage: parseFloat(m[1]), warning: null };
  if (/^\s*(PXR?|TP[XYZ])\s*$/i.test(s)) {
    return { kind: 'PX', alf: 20, cVoltage: null,
      warning: `class ${s} is specified by its knee-point EMF — enter the knee point voltage; ALF 20 assumed` };
  }
  m = s.match(/^\s*(\d+(?:\.\d+)?)\s*S?\s*(?:FS\s*(\d+))?\s*$/i);
  if (m) {
    const fs = m[2] ? parseFloat(m[2]) : null;
    return { kind: 'metering', alf: fs || 5, cVoltage: null,
      warning: `measuring class ${s} feeding a protection relay — a metering core is designed to saturate early` +
        (fs ? '' : '; FS 5 assumed') };
  }
  return { kind: 'unknown', alf: 20, cVoltage: null,
    warning: `accuracy class '${s}' not recognised — ALF 20 assumed` };
}

/** ALF of an accuracy class like "5P20" → 20 (see parseCTAccuracyClass). */
function parseCTAccuracyALF(accuracyClass) {
  return parseCTAccuracyClass(accuracyClass).alf;
}

/**
 * Calculate CT saturation parameters — mirrors backend ct_model.ct_saturation_params.
 * Square-loop core: the CT reproduces the current until the secondary EMF
 * reaches the saturation EMF V_sat, then clips. Symmetrical (steady-state)
 * only — the dc offset is evaluated in the time domain by the backend
 * arc-flash clearing time, not here (a chart cannot show a transient).
 * @param {object} ctProps - CT component props (ratio, accuracy_class, burden_va,
 *   connected_burden_va, knee_point_v, rct_ohm)
 * @returns {object} { ratio, iSatPrimary, kneePointV, rctOhm, burdenOhm, alf, alfEffective, totalZ, warnings }
 */
function ctSaturationParams(ctProps) {
  const ct = parseCTRatio(ctProps.ratio);
  const cls = parseCTAccuracyClass(ctProps.accuracy_class);
  const alf = cls.alf;
  const burdenVA = parseFloat(ctProps.burden_va) || 15;
  const iSecRated = ct.secondary; // Rated secondary current (5A or 1A)
  // [PS-16] Rct defaults to a typical secondary-winding resistance for the
  // rated secondary (≈0.3 Ω for 5 A cores, ≈3 Ω for 1 A cores).
  const rctOhm = parseFloat(ctProps.rct_ohm) || (iSecRated <= 1 ? 3.0 : 0.3);

  // Burden in ohms: Z = VA / I². [C2] The class is defined at the RATED
  // burden, but the CT drives its CONNECTED burden (relay + lead loop):
  // ALF' = ALF·(Rct + R_rated)/(Rct + R_connected). Using one burden for
  // both made them cancel — the onset never moved with the burden.
  const burdenOhm = burdenVA / (iSecRated * iSecRated);
  const connVA = parseFloat(ctProps.connected_burden_va) || 0;
  const connOhm = connVA > 0 ? connVA / (iSecRated * iSecRated) : burdenOhm;

  let warnings = cls.warning ? [cls.warning] : [];
  let kneePointV = parseFloat(ctProps.knee_point_v);
  if (kneePointV > 0) {
    // A rated (PX) knee sits below the saturation EMF — conservative.
    warnings = warnings.filter(w => !w.startsWith('class '));
  } else if (cls.kind === 'C') {
    // [C4] IEEE C57.13: V_C at the terminals at 20·I_sn → EMF = V_C + 20·I_sn·Rct
    kneePointV = cls.cVoltage + 20 * iSecRated * rctOhm;
  } else {
    // [L1] Class-derived: the saturation EMF is the accuracy-limit EMF
    // E_AL = ALF·I_sn·(Rct + R_rated) [IEC 61869-2]. The previous 0.8·E_AL
    // clipped a 5P20 core by 7.4 % at 20·I_n on rated burden, where the
    // class guarantees ≤ 5 % composite error.
    kneePointV = alf * iSecRated * (rctOhm + burdenOhm);
  }

  // Primary current at which the CT begins to saturate: V_sat / (Rct + R_connected)
  const totalZ = rctOhm + connOhm;
  const iSatSecondary = totalZ > 0 ? kneePointV / totalZ : Infinity;
  const iSatPrimary = iSatSecondary * ct.ratio;

  return { ratio: ct.ratio, primary: ct.primary, secondary: ct.secondary,
           iSatPrimary, kneePointV, rctOhm, burdenOhm, connectedBurdenOhm: connOhm, alf,
           alfEffective: iSatSecondary / iSecRated, totalZ, classKind: cls.kind, warnings };
}

/**
 * Calculate effective primary current accounting for CT saturation.
 * Below saturation: I_eff = I_primary (no effect).
 * Above: the FUNDAMENTAL of the clipped waveform — [C1] what a numerical
 * relay measures (DFT); the true RMS is 1.1–1.8× higher and understated
 * the saturation delay by up to half.
 *
 * Uses saturation angle model:
 *   Ks = V_sat / (I_sec_ideal × Z_total)
 *   θ  = arccos(1 - 2·Ks)
 *   η₁ = √((θ - sin(2θ)/2)² + sin⁴θ) / π
 *   I_eff = I_primary × η₁
 *
 * @param {number} iPrimary - Actual primary fault current (A)
 * @param {object} satParams - From ctSaturationParams()
 * @returns {number} Effective current the relay measures (primary A)
 */
function ctEffectiveCurrent(iPrimary, satParams) {
  if (!satParams || satParams.iSatPrimary === Infinity) return iPrimary;
  if (iPrimary <= satParams.iSatPrimary) return iPrimary;

  // Ideal secondary current
  const iSecIdeal = iPrimary / satParams.ratio;
  // Saturation factor
  const ks = satParams.kneePointV / (iSecIdeal * satParams.totalZ);
  if (ks >= 1) return iPrimary; // shouldn't happen but guard

  // Saturation angle (portion of cycle the CT is not saturated)
  const theta = Math.acos(1 - 2 * ks);
  // Fundamental reduction factor (Fourier b1, a1 of the clipped half-wave)
  const eta = Math.hypot(theta - Math.sin(2 * theta) / 2, Math.sin(theta) ** 2) / Math.PI;

  return iPrimary * Math.max(eta, 0.05); // floor at 5% to avoid zero
}

// ─── Distance Relay (21) Trip Time ───
// Converts impedance zones to equivalent current thresholds and returns
// the trip time for a given fault current.
// Zone reach (ohms) → pickup current: I = V_LL / (√3 × Z_reach)
// The relay trips at the fastest matching zone delay.
function distanceRelayTripTime(zones, currentA) {
  // zones: [{ reach_ohm, delay_s, pickup_a (pre-computed) }, ...]
  // Returns trip time for the fault current, or Infinity if below all zones
  let bestTime = Infinity;
  for (const z of zones) {
    if (currentA >= z.pickup_a) {
      bestTime = Math.min(bestTime, z.delay_s);
    }
  }
  return bestTime;
}

// Build zone array from distance relay component props
function buildDistanceRelayZones(props) {
  const vkv = props.voltage_kv || 11;
  const vLL = vkv * 1000; // Line-to-line voltage in V
  const zones = [];
  const zoneDefs = [
    { reach: props.z1_reach_ohm, delay: props.z1_delay_s, name: 'Z1' },
    { reach: props.z2_reach_ohm, delay: props.z2_delay_s, name: 'Z2' },
    { reach: props.z3_reach_ohm, delay: props.z3_delay_s, name: 'Z3' },
  ];
  for (const zd of zoneDefs) {
    if (zd.reach > 0) {
      // I = V_phase / Z = (V_LL / √3) / Z_reach
      const pickup_a = vLL / (Math.sqrt(3) * zd.reach);
      zones.push({
        name: zd.name,
        reach_ohm: zd.reach,
        delay_s: zd.delay != null ? zd.delay : 0,
        pickup_a,
      });
    }
  }
  // Sort by pickup current descending (smallest impedance = highest current = innermost zone first)
  zones.sort((a, b) => b.pickup_a - a.pickup_a);
  return zones;
}

// ─── IEC 60269 Fuse Curves (gG General Purpose) ───
// Pre-arcing (minimum melting) time-current points: [current_A, time_s].
//
// [TC1] Fitted per rating to the IEC 60269-1 Table 3 gG gates (built by
// testing/tcc-review/build_gg_curves.py): 1.6·In (If) -> 600 s; the geometric
// mid of Imin(10 s)/Imax(5 s) -> 7.07 s; the geometric mid of the two 0.1 s
// gate currents -> 0.1 s; then 0.04 / 0.01 / 0.004 s at 1.25x / 2x / 3.125x
// that current (the old table's tail shape), which puts the 0.01 s pre-arcing
// I²t inside the IEC 60269-1 Table 7 corridor for every rating. The previous table was one shape scaled by I/In with 0.1 s at
// 8·In — it read Imin(0.1 s) (the current at which the link must NOT melt
// within 0.1 s) as a "clears by" limit, so every rating from 100 A pre-arced
// faster than the standard allows (100 A: 0.090 s at 820 A), and from 200 A
// it also broke the 10 s gate; the large ratings' 0.01 s I²t fell below the
// Table 7 minimum pre-arcing I²t (400 A: 0.40e6 vs 0.76e6 A²s). Too fast = understated arc-flash energy and
// optimistic downstream selectivity. Log-log interpolation between points.
// NOTE: a representative mid-corridor curve, not a manufacturer's; use
// manufacturer data for precise grading.
// Mirrored VERBATIM in backend/analysis/arcflash.py `_FUSE_CURVES_GG`.
const FUSE_CURVES_GG = {
  16:  [[25.6,600],[46.3,7.07],[113,0.1],[141,0.04],[226,0.01],[353,0.004]],
  20:  [[32,600],[59.7,7.07],[148,0.1],[185,0.04],[297,0.01],[464,0.004]],
  25:  [[40,600],[75.6,7.07],[197,0.1],[247,0.04],[395,0.01],[617,0.004]],
  32:  [[51.2,600],[106,7.07],[265,0.1],[331,0.04],[529,0.01],[827,0.004]],
  40:  [[64,600],[134,7.07],[342,0.1],[428,0.04],[684,0.01],[1070,0.004]],
  50:  [[80,600],[177,7.07],[462,0.1],[578,0.04],[924,0.01],[1440,0.004]],
  63:  [[101,600],[226,7.07],[607,0.1],[759,0.04],[1210,0.01],[1900,0.004]],
  80:  [[128,600],[302,7.07],[819,0.1],[1020,0.04],[1640,0.01],[2560,0.004]],
  100: [[160,600],[410,7.07],[1090,0.1],[1360,0.04],[2180,0.01],[3410,0.004]],
  125: [[200,600],[504,7.07],[1450,0.1],[1810,0.04],[2900,0.01],[4530,0.004]],
  160: [[256,600],[661,7.07],[1940,0.1],[2420,0.04],[3880,0.01],[6060,0.004]],
  200: [[320,600],[873,7.07],[2560,0.1],[3190,0.04],[5110,0.01],[7990,0.004]],
  250: [[400,600],[1110,7.07],[3410,0.1],[4270,0.04],[6830,0.01],[10700,0.004]],
  315: [[504,600],[1520,7.07],[4530,0.1],[5660,0.04],[9060,0.01],[14200,0.004]],
  400: [[640,600],[2010,7.07],[6020,0.1],[7530,0.04],[12000,0.01],[18800,0.004]],
  500: [[800,600],[2600,7.07],[7970,0.1],[9970,0.04],[15900,0.01],[24900,0.004]],
  630: [[1010,600],[3350,7.07],[10700,0.1],[13300,0.04],[21400,0.01],[33400,0.004]],
};

// Get the gG pre-arcing curve points for an arbitrary rating.
// Ratings without a tabulated curve are ratio-scaled from the nearest standard
// curve (the table itself is one characteristic shape scaled per rating, so
// scaling is consistent with its construction). Returns null if rating invalid.
function fuseCurvePoints(ratingA) {
  if (FUSE_CURVES_GG[ratingA]) return FUSE_CURVES_GG[ratingA];
  if (!(ratingA > 0)) return null;
  let best = null;
  let bestDist = Infinity;
  for (const r of FUSE_RATINGS_GG) {
    const dist = Math.abs(Math.log(r / ratingA));
    if (dist < bestDist) { bestDist = dist; best = r; }
  }
  if (!best) return null;
  const scale = ratingA / best;
  return FUSE_CURVES_GG[best].map(([i, t]) => [i * scale, t]);
}

// Get fuse pre-arcing (melting) time by log-log interpolation of the characteristic points
function fuseTripTime(ratingA, currentA) {
  const points = fuseCurvePoints(ratingA);
  if (!points) return null;
  if (currentA <= points[0][0]) return Infinity; // Below minimum operating current
  if (currentA >= points[points.length - 1][0]) return points[points.length - 1][1];

  // Log-log interpolation
  for (let i = 0; i < points.length - 1; i++) {
    const [i1, t1] = points[i];
    const [i2, t2] = points[i + 1];
    if (currentA >= i1 && currentA <= i2) {
      const logI = Math.log10(currentA);
      const logI1 = Math.log10(i1);
      const logI2 = Math.log10(i2);
      const logT1 = Math.log10(t1);
      const logT2 = Math.log10(t2);
      const frac = (logI - logI1) / (logI2 - logI1);
      return Math.pow(10, logT1 + frac * (logT2 - logT1));
    }
  }
  return points[points.length - 1][1];
}

const FUSE_RATINGS_GG = [16, 20, 25, 32, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630];

// ─── Circuit Breaker Trip Curves (IEC 60947-2 / IEC 60898) ───
// Thermal-magnetic characteristics for MCB, MCCB and ACB
//
// MCB:  thermal (I²t inverse-time) region + fixed magnetic instantaneous,
//       magnetic pickup set by the IEC 60898-1 curve class (B/C/D)
// MCCB: thermal (I²t inverse-time) region + fixed magnetic instantaneous
// ACB:  long-time (thermal) + optional short-time + instantaneous
//
// Thermal region model: t = k / ((I/Ir)^2 - 1)
// where k = long_time_delay class factor, Ir = trip_rating × thermal_pickup
// Magnetic region: fixed total clearing time per type (CB_INSTANTANEOUS_CLEAR_S)

const CB_TRIP_CLASSES = {
  // Long-time delay band factors emulating generic electronic-trip-unit LTD bands.
  // t = k / (M² − Mnt²), calibrated so t(6×Ir) = class seconds → k = class × (36 − Mnt²).
  // Note: these are NOT the IEC 60947-4-1 motor-starter trip classes; they are
  // representative LTD time bands (class = seconds at 6× pickup).
  // Higher k = slower thermal trip at same overload.
  5:   { k: 175 },
  10:  { k: 350 },
  20:  { k: 700 },
  30:  { k: 1050 },
};

// [TC3] Conventional non-tripping current (× Ir): the device must NOT trip
// within the conventional time (1 h, 2 h above 63 A) at this current —
// IEC 60898-1 Table 7 (MCB, 1.13 In) and IEC 60947-2 Table 6 (MCCB/ACB,
// 1.05 Ir). The thermal curve's asymptote sits here, not at 1.0: the old
// k/(M²−1) tripped an MCB at 1.13 In in 21 min and an MCCB at 1.05 Ir in
// 57 min.
const CB_CONV_NON_TRIP = { mcb: 1.13, mccb: 1.05, acb: 1.05 };
// [TC3] MCB thermal constant at class 10: t(2.55 In) = 30 s, inside the
// IEC 60898-1 1–60 s gate (1–120 s above 32 A); the class-at-6× calibration
// gave 64–66 s, outside it. t(1.45 In) = 190 s (< 1 h).
const MCB_THERMAL_K = 30 * (2.55 * 2.55 - 1.13 * 1.13);

// Total clearing time (s) of a breaker's own instantaneous element, IEEE 1584
// Table 1: moulded-case integral trip 1.5 cycles = 0.025 s (MCB, MCCB), LV
// power / insulated-case breaker 3 cycles = 0.050 s (ACB). Mirrored by
// arcflash._CB_INSTANTANEOUS_CLEAR_S — the frontend used 20 ms for every
// type and the backend 50 ms, so compliance and Cable Sizing disagreed on
// the same cable near the adiabatic limit.
const CB_INSTANTANEOUS_CLEAR_S = { mcb: 0.025, mccb: 0.025, acb: 0.05 };
function cbInstantaneousClearTime(cbType) {
  return CB_INSTANTANEOUS_CLEAR_S[cbType] || CB_INSTANTANEOUS_CLEAR_S.mccb;
}

// A breaker whose trip unit has short-time / instantaneous elements (×Ir):
// every ACB, and an MCCB picked with an electronic trip-unit profile
// (trip_unit_kind 'electronic', written by TripUnit). Mirrored by
// arcflash._cb_has_electronic_trip.
function cbHasElectronicTrip(p) {
  const t = (p && p.cb_type) || 'mccb';
  return t === 'acb' || (t === 'mccb' && p.trip_unit_kind === 'electronic');
}

// ─── Reference current of a pickup setting ───
// The magnetic, short-time and instantaneous pickups are multiples of a
// reference current: Ir (= In × thermal_pickup), the convention of the free
// number fields and the generic trip units, or In (the trip-unit rating)
// where the manufacturer fixes the element against In — the Ii of Schneider's
// TM-D and MicroLogic, ABB's I3: lowering their Ir dial leaves Ii where it is.
// A trip-unit profile says which, per dial (`base: 'In'`); TripUnit copies the
// non-default ones onto the breaker as `pickup_base` ({ instantaneous: 'In' })
// so every engine reads the same thing. Absent = Ir, so a project saved
// before this reads exactly as it did. Mirrored by backend/analysis/cb_settings.py.
function cbPickupBase(params, which) {
  const b = params && params.pickup_base && params.pickup_base[which];
  return b === 'In' ? 'In' : 'Ir';
}

// Amps one unit of a pickup multiple stands for
function cbPickupRefA(params, which) {
  const inA = (params && params.trip_rating_a) || 630;
  return cbPickupBase(params, which) === 'In'
    ? inA
    : inA * ((params && params.thermal_pickup) || 1.0);
}

// A pickup multiple with the current it is a multiple of: '11.9×In', '10×Ir'
// (an MCB's Ir is its In — shown as the standard words it)
function cbPickupLabel(params, which, multiple) {
  const m = +(+multiple).toFixed(3);
  const base = params && params.cb_type === 'mcb' ? 'In' : cbPickupBase(params, which);
  return `${m}×${base}`;
}

// The trip currents (A) of a breaker's elements: Ir, the magnetic Im, and —
// for an electronic trip unit — the short-time Isd and instantaneous Ii
// (0 = element off). The ONE place a pickup multiple becomes amps.
function cbElementsA(params) {
  const p = params || {};
  const inA = p.trip_rating_a || 630;
  const el = cbHasElectronicTrip(p);
  return {
    inA,
    ir: inA * (p.thermal_pickup || 1.0),
    im: cbPickupRefA(p, 'magnetic') * (p.magnetic_pickup || 10),
    isd: el && p.short_time_pickup > 0 ? cbPickupRefA(p, 'short_time') * p.short_time_pickup : 0,
    ii: el && p.instantaneous_pickup > 0 ? cbPickupRefA(p, 'instantaneous') * p.instantaneous_pickup : 0,
  };
}

// The trip-unit facts a curve needs besides the numeric settings, as a CB
// parameter object carries them (only the ones the breaker has, so a plain
// breaker's saved props stay as they were)
function cbTripExtras(p) {
  const out = { trip_unit_kind: (p && p.trip_unit_kind) || '' };
  if (p && p.thermal_curve) out.thermal_curve = p.thermal_curve;
  if (p && p.pickup_base) out.pickup_base = p.pickup_base;
  if (p && p.trip_tol) out.trip_tol = p.trip_tol;
  return out;
}

/**
 * Manufacturer long-time curve from a trip-unit profile (`thermal_curve`):
 * `{ points: [[M, t], ...] }` or `{ param, tables: { '<value>': [[M, t], ...] } }`
 * where M is a multiple of Ir and t the published (maximum) trip time in s.
 * A smooth monotone log-log curve through the points (_cbLogLogCurve); below
 * the first point the first segment's slope is extended down to the 1.05 Ir
 * conventional non-trip current; above the last point I²t (t ∝ 1/M²) carries
 * on. Returns null when the breaker has no tabulated curve (the generic model
 * applies).
 * Mirrored in backend/analysis/arcflash.py (`_thermal_curve_time`).
 */
function cbThermalCurveTime(params, M) {
  const tc = params && params.thermal_curve;
  if (!tc) return null;
  // Formula curve t = T × (at_m / M)² (ABB Ekip: t1 at 3 × I1, t = k/I²), T the
  // trip unit's own `param` setting; `floor_s` the self-protection minimum
  if (tc.i2t) {
    if (M <= 1.05) return Infinity;
    const T = Number(params[tc.param]);
    if (!(T > 0)) return null;
    return Math.min(Math.max(T * Math.pow(tc.i2t / M, 2), tc.floor_s || 0), 10000);
  }
  let pts = tc.points;
  if (!pts && tc.tables) {
    const want = Number(params[tc.param]);
    let best = null;
    for (const k of Object.keys(tc.tables)) {
      if (best === null || Math.abs(Number(k) - want) < Math.abs(Number(best) - want)) best = k;
    }
    pts = best === null ? null : tc.tables[best];
  }
  if (!Array.isArray(pts) || pts.length < 2) return null;
  if (M <= 1.05) return Infinity;
  return Math.min(_cbLogLogCurve(pts, M), 10000);
}

// Smooth curve through published (M, t) points on log-log axes: a monotone
// cubic (Fritsch–Carlson) — exact at every point, no overshoot, no kink where
// two published segments meet. Below the first point the first segment's
// slope carries on (unpublished — drawn dotted); above the last, I²t (slope
// −2) takes over and the cubic ends on that slope so the join is smooth.
// Mirrored in backend/analysis/cb_settings.py (`thermal_curve_time`).
function _cbLogLogCurve(pts, M) {
  const n = pts.length;
  const x = pts.map(p => Math.log(p[0])), y = pts.map(p => Math.log(p[1]));
  const h = [], sec = [];
  for (let k = 0; k < n - 1; k++) { h.push(x[k + 1] - x[k]); sec.push((y[k + 1] - y[k]) / h[k]); }
  const d = new Array(n);
  d[0] = sec[0];
  for (let k = 1; k < n - 1; k++) {
    if (sec[k - 1] * sec[k] <= 0) d[k] = 0;
    else {
      const w1 = 2 * h[k] + h[k - 1], w2 = h[k] + 2 * h[k - 1];
      d[k] = (w1 + w2) / (w1 / sec[k - 1] + w2 / sec[k]);
    }
  }
  // end on the I²t slope when the curve falls (keeps it monotone: ≤ 3× the secant)
  const last = sec[n - 2];
  d[n - 1] = last < 0 ? Math.max(-2, 3 * last) : last;
  const lm = Math.log(M);
  if (lm <= x[0]) return Math.exp(y[0] + d[0] * (lm - x[0]));
  if (lm >= x[n - 1]) return Math.exp(y[n - 1] - 2 * (lm - x[n - 1]));
  let k = 0;
  while (x[k + 1] < lm) k++;
  const u = (lm - x[k]) / h[k], u2 = u * u, u3 = u2 * u;
  const ln = (2 * u3 - 3 * u2 + 1) * y[k] + (u3 - 2 * u2 + u) * h[k] * d[k]
    + (-2 * u3 + 3 * u2) * y[k + 1] + (u3 - u2) * h[k] * d[k + 1];
  return Math.exp(ln);
}

/**
 * Calculate CB trip time for a given current.
 * @param {object} params - { cb_type, trip_rating_a, thermal_pickup, magnetic_pickup,
 *                            long_time_delay, short_time_pickup, short_time_delay, instantaneous_pickup,
 *                            [trip_unit_kind, thermal_curve, pickup_base, trip_tol] }
 * @param {number} currentA - Fault/overload current in amps
 * @returns {number} Trip time in seconds, or Infinity if below pickup
 */
function cbTripTime(params, currentA) {
  // A manufacturer's published tolerances (trip_tol) make this the datasheet's
  // MAXIMUM curve — the time the breaker is guaranteed to have cleared by
  return params && params.trip_tol ? cbTripBand(params, currentA).tMax : _cbTripNominal(params, currentA);
}

// The nominal single-line model (generic trip units): one curve, pickups taken
// at their setting. Also the building block of cbTripBand.
function _cbTripNominal(params, currentA) {
  // Trip currents in amps — each pickup against its own reference (Ir or In)
  const { ir: Ir, im: Im, isd: stPickup, ii: instPickup } = cbElementsA(params);
  const M = currentA / Ir;  // Current as multiple of thermal pickup
  const cbType = params.cb_type || 'mccb';
  const Mnt = CB_CONV_NON_TRIP[cbType] || CB_CONV_NON_TRIP.mccb;

  if (M <= 1.0) return Infinity;  // Below thermal pickup — no trip

  // Electronic trip unit (every ACB, and an MCCB with an electronic trip-unit
  // profile) — short-time and instantaneous regions
  if (cbHasElectronicTrip(params)) {
    const stDelay = params.short_time_delay || 0.1;

    // Instantaneous region (highest priority)
    if (instPickup > 0 && currentA >= instPickup) {
      return cbInstantaneousClearTime(cbType);
    }
    // Short-time region
    if (stPickup > 0 && currentA >= stPickup) {
      return stDelay;  // Fixed short-time delay
    }
  }

  // MCCB magnetic instantaneous
  if (currentA >= Im) {
    return cbInstantaneousClearTime(cbType);
  }

  // Manufacturer long-time curve (a trip-unit profile's `thermal_curve`,
  // copied onto the breaker): tabulated points replace the generic formula
  const tc = cbThermalCurveTime(params, M);
  if (tc !== null) return tc;

  // Thermal (long-time) region: I²t inverse-time characteristic with its
  // asymptote at the conventional non-tripping current [TC3]
  if (M <= Mnt) return Infinity;
  const ltClass = params.long_time_delay || 10;
  const k = cbType === 'mcb'
    ? MCB_THERMAL_K * (ltClass / 10)
    : ltClass * (36 - Mnt * Mnt);
  const t = k / (M * M - Mnt * Mnt);

  // Clamp to reasonable range
  return Math.min(t, 10000);
}

// First current (× Ir) a breaker's published long-time curve covers, or null
// without one — below it the curve is not published
function cbThermalFirstM(params) {
  const tc = params && params.thermal_curve;
  if (!tc) return null;
  if (tc.i2t) return tc.first_m || null;
  const pts = tc.points || (tc.tables && Object.values(tc.tables)[0]);
  return Array.isArray(pts) && pts.length ? pts[0][0] : null;
}

// A tolerance that is one number, or [[upTo, tol], …, [null, tol]] by `x`
// (x × In: ±7 % up to 6 × In, ±10 % above)
function _cbTolAt(spec, x) {
  if (spec == null) return 0;
  if (typeof spec === 'number') return spec;
  for (const [upTo, t] of spec) if (upTo == null || x <= upTo) return t;
  return 0;
}

// Value of a manufacturer's table (`{ "<setting>": v }`) at the setting nearest
// `key`; `dflt` when the table is absent
function _cbTolLookup(table, key, dflt) {
  if (!table) return dflt;
  let best = null;
  for (const k of Object.keys(table)) {
    if (best === null || Math.abs(Number(k) - key) < Math.abs(Number(best) - key)) best = k;
  }
  return best === null ? dflt : table[best];
}

/**
 * Trip-time band of a breaker at a current: { tMin, tMax } in seconds
 * (Infinity = does not operate).
 *
 * A breaker without `trip_tol` has one curve (tMin = tMax = cbTripTime's
 * nominal). A manufacturer's trip unit carries its published tolerances
 * (`curve.tol` of its profile, copied onto the breaker as `trip_tol`):
 *   pickup        [lo, hi] × Ir — the long-time element picks up somewhere in
 *                 here: it never operates below lo, may not yet above lo,
 *                 certainly does above hi
 *   long_time     time_tol (± on the time; a number or [[upTo × In, tol], …]),
 *                 min_points (the fastest curve, published) or min_factor
 *                 (a number, or { "<param setting>": f }) × the maximum —
 *                 the published long-time time is the maximum
 *   short_time    pickup_tol (± on Isd), hold_s / break_s by tsd setting —
 *                 the shortest time before it may trip (non-tripping time)
 *                 and the longest it takes to have opened (maximum break time)
 *   instantaneous pickup_tol (± on Ii / Im), hold_s, break_s
 * So an element is *certainly* active above pickup × (1 + tol) and *possibly*
 * above pickup × (1 − tol): tMax follows the certain ones, tMin the possible
 * ones. Above a certain short-time / instantaneous pickup the published curve
 * is that element's break time — the long-time element is not carried on
 * beyond Isd (as on the manufacturer's own curves) — and the fastest the unit
 * may be is the shorter of that and the long-time minimum. Mirrored by
 * backend/analysis/arcflash.py (`_cb_band_max_time`) — the engines' clearing
 * time.
 */
function cbTripBand(params, currentA) {
  const tol = params && params.trip_tol;
  if (!tol) {
    const t = _cbTripNominal(params, currentA);
    return { tMin: t, tMax: t };
  }
  const e = cbElementsA(params);
  const cbType = params.cb_type || 'mccb';
  const M = currentA / e.ir;
  const [puLo, puHi] = tol.pickup || [1.05, 1.05];

  // Long-time element alone (the published curve; the generic model when the
  // breaker has no table)
  const ltNom = _cbTripNominal({ ...params, short_time_pickup: 0, instantaneous_pickup: 0, magnetic_pickup: 1e9 }, currentA);
  // fastest long-time curve: its own published points, else a factor of the
  // maximum (one number, or one per setting of `param` — a trip unit's
  // accuracy depends on its tr)
  const lt = tol.long_time || {};
  // a time tolerance that depends on the current (ABB: ±10 % up to 6 × In, ±20 % above)
  const tt = lt.time_tol ? _cbTolAt(lt.time_tol, currentA / e.inA) : 0;
  const ltMax = M <= puHi ? Infinity : ltNom * (1 + tt);
  let ltMin;
  if (M <= puLo) ltMin = Infinity;
  else if (Array.isArray(lt.min_points) && lt.min_points.length > 1) ltMin = Math.min(_cbLogLogCurve(lt.min_points, M), ltNom, 10000);
  else {
    const f = lt.min_factor && typeof lt.min_factor === 'object'
      ? _cbTolLookup(lt.min_factor, Number(params[lt.param || 'long_time_delay']), 1)
      : (lt.min_factor || 1);
    ltMin = ltNom * f * (1 - tt);
  }

  const st = tol.short_time || {}, ins = tol.instantaneous || {};
  const tsd = params.short_time_delay || 0;
  // short-time times: a published table by tsd setting, or the setting ± its
  // time tolerance (ABB: the better of ±10 % and ±40 ms)
  let stBreak, stHold;
  if (st.time_tol) {
    const d = Math.min(st.time_tol.rel * tsd, st.time_tol.abs);
    stBreak = tsd + d; stHold = Math.max(tsd - d, 0);
  } else {
    stBreak = _cbTolLookup(st.break_s, tsd, params.short_time_delay || 0.1);
    stHold = _cbTolLookup(st.hold_s, tsd, stBreak);
  }
  const instBreak = ins.break_s != null ? ins.break_s : cbInstantaneousClearTime(cbType);
  const instHold = ins.hold_s != null ? ins.hold_s : instBreak;
  // the instantaneous element: Ii of an electronic unit, else the magnetic pickup
  const inst = e.ii > 0 ? e.ii : e.im;
  // an instantaneous element at or below Isd supersedes the short-time one
  const hasST = e.isd > 0 && !(e.ii > 0 && e.ii <= e.isd);
  // the pickup tolerance may depend on the setting (ABB I2: ±7 % up to 6 × In, ±10 % above)
  const stTol = _cbTolAt(st.pickup_tol, e.isd / e.inA), inTol = _cbTolAt(ins.pickup_tol, inst / e.inA);

  let tMax = ltMax, tMin = ltMin;
  if (hasST && currentA >= e.isd * (1 + stTol)) tMax = stBreak;
  if (currentA >= inst * (1 + inTol)) tMax = instBreak;
  // (as for tMax the long-time curve is not carried on into a short-time /
  // instantaneous zone: the element's non-tripping time is the floor there)
  if (hasST && currentA >= e.isd * (1 - stTol)) tMin = stHold;
  if (currentA >= inst * (1 - inTol)) tMin = instHold;
  return { tMin: Math.min(tMin, tMax), tMax };
}

// IEC 60898-1 MCB instantaneous (magnetic) bands: B = 3–5×In, C = 5–10×In,
// D = 10–20×In. The single-line curve model uses the TOP of the band —
// conservative when checking that a fault level reaches the instantaneous
// region (the device is only guaranteed to trip magnetically above it).
const MCB_CURVE_MAGNETIC = { B: 5, C: 10, D: 20 };

// Typical inertia constant H (seconds, on the machine MVA base) per prime-mover
// type — used to auto-populate a generator's `inertia_h_s` when the Prime Mover
// selector changes. Mid-range representative values: reciprocating sets have the
// lowest stored energy, large steam turbo-sets the highest.
// Sources: IEEE Std 3002.3 / Kundur "Power System Stability and Control" §3.9.
// 'other' is intentionally absent — an unknown prime mover leaves H untouched.
// [P4] diesel was 1.5 — the TOP of the published 0.5-1.5 s band, not
// mid-range as the comment above claims; 1.0 s is the actual midpoint.
const PRIME_MOVER_INERTIA_H = {
  diesel: 1.0,
  gas_engine: 1.0,
  gas_turbine: 4.0,
  steam_turbine: 6.0,
  hydro: 3.0,
  wind: 3.0,
};

// Representative soil resistivity (Ω·m) per soil class — used to auto-populate
// a bus's grounding `soil_resistivity` when the Soil Type selector changes.
// Mid-range values from the IEEE 80 §12.2 typical bands (wet clay 20–100,
// sandy clay 50–200, gravel/sand 200–3000, rock 1000–10000). 'custom' is
// intentionally absent — it leaves the entered resistivity untouched.
const SOIL_TYPE_RESISTIVITY = {
  wet_clay: 50,
  moist_soil: 100,
  sandy_clay: 150,
  gravel_sand: 1000,
  rock: 3000,
};

// Common vertical ground-rod lengths (m) offered as a picker — used to fill
// `ground_rod_length` when the Rod Length preset changes. 'custom' leaves the
// entered length untouched so any non-standard value is still editable.
const STANDARD_ROD_LENGTHS = [2.4, 3.0, 6.0];

// Ground-grid conductor materials (keys match backend CONDUCTOR_MATERIALS in
// grounding_system.py — Onderdonk/IEEE 80 Table 1 thermal constants live there).
const GROUNDING_CONDUCTOR_MATERIALS = [
  { value: 'copper_annealed', label: 'Copper (annealed soft-drawn)' },
  { value: 'copper_hard', label: 'Copper (hard-drawn)' },
  { value: 'steel_galvanized', label: 'Steel (galvanized)' },
  { value: 'copper_clad_steel', label: 'Copper-clad steel' },
];

// ─── PV Module Library ───
// Typical STC datasheet values for common module classes; voltages/currents
// per module, temperature coefficients in %/°C (negative = falls with heat).
// Used by the Solar PV array mode for string sizing per IEC 62548.
const PV_PANELS = [
  { id: 'pv_330_poly',  name: '330 W Poly 72-cell',     w: 330, voc: 45.9, vmp: 37.8,  isc: 9.15, imp: 8.73,  beta_voc: -0.29, gamma_vmp: -0.37, k_pmax: -0.40, len: 1.96, wid: 0.99, noct: 45, sysv: 1000 },
  { id: 'pv_450_mono',  name: '450 W Mono PERC',        w: 450, voc: 41.5, vmp: 34.5,  isc: 13.9, imp: 13.05, beta_voc: -0.27, gamma_vmp: -0.35, k_pmax: -0.35, len: 1.91, wid: 1.13, noct: 44, sysv: 1500 },
  { id: 'pv_550_mono',  name: '550 W Mono PERC',        w: 550, voc: 49.9, vmp: 41.95, isc: 14.0, imp: 13.12, beta_voc: -0.26, gamma_vmp: -0.34, k_pmax: -0.35, len: 2.28, wid: 1.13, noct: 44, sysv: 1500 },
  { id: 'pv_600_ntype', name: '600 W N-type Bifacial',  w: 600, voc: 45.6, vmp: 38.0,  isc: 16.7, imp: 15.8,  beta_voc: -0.25, gamma_vmp: -0.30, k_pmax: -0.30, len: 2.38, wid: 1.30, noct: 43, sysv: 1500, bif: 0.70 },
];

// PV inverter library for the Solar design tool (frontend/js/solar.js). DC window, per-MPPT current
// limits and the fault current as a multiple of rated AC current. Mirrored by backend/analysis/pv_data.py.
const PV_INVERTERS = [
  { id: 'inv_10k_2mppt',   name: '10 kW, 2 MPPT, 1000 V',   ac_kw: 10,  phases: 3, dc_max_v: 1000, mppt_min_v: 200, mppt_max_v: 800, mppt_count: 2,  mppt_max_a: 30, eff_pct: 98.0, fault_x: 1.1 },
  { id: 'inv_8k_2mppt',    name: '8 kW, 2 MPPT, 1000 V',    ac_kw: 8,   phases: 3, dc_max_v: 1000, mppt_min_v: 200, mppt_max_v: 800, mppt_count: 2,  mppt_max_a: 30, eff_pct: 97.8, fault_x: 1.1 },
  { id: 'inv_5k_1mppt',    name: '5 kW, 1 MPPT, 600 V',     ac_kw: 5,   phases: 1, dc_max_v: 600,  mppt_min_v: 120, mppt_max_v: 500, mppt_count: 1,  mppt_max_a: 25, eff_pct: 97.5, fault_x: 1.1 },
  { id: 'inv_50k_6mppt',   name: '50 kW, 6 MPPT, 1100 V',   ac_kw: 50,  phases: 3, dc_max_v: 1100, mppt_min_v: 200, mppt_max_v: 950, mppt_count: 6,  mppt_max_a: 40, eff_pct: 98.5, fault_x: 1.1 },
  { id: 'inv_100k_10mppt', name: '100 kW, 10 MPPT, 1100 V', ac_kw: 100, phases: 3, dc_max_v: 1100, mppt_min_v: 200, mppt_max_v: 950, mppt_count: 10, mppt_max_a: 40, eff_pct: 98.6, fault_x: 1.1 },
];

// Standard MCCB frame sizes for the custom device dropdown
const CB_FRAME_SIZES = [16, 20, 25, 32, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 630, 800, 1000, 1250, 1600, 2000, 2500, 3200, 4000, 5000, 6300];

// ─── Trip-unit profiles (MCCB / ACB) ───
// A library breaker points at a trip-unit profile (entry.trip_units, else the
// rule in TripUnit.inferFor). The profile says which settings the unit has
// and the dial positions each can take; the LIBRARY ENTRY's own values are
// the defaults written when the breaker is picked (so company / shared / user
// library edits to an entry's settings are its defaults), falling back to the
// dial's `def`. Keys are the breaker props the engines already read, in the
// engines' units — Ir = trip_rating_a × thermal_pickup, and magnetic,
// short-time and instantaneous pickups are × Ir unless the dial says
// `base: 'In'` (× the trip-unit rating, see cbPickupRefA): a manufacturer's Ii
// is fixed against In, so it does not move with the Ir dial. A value of 0 on a
// dial with `off` means the element is switched off. `kind` 'electronic' gives
// an MCCB the ACB short-time / instantaneous behaviour (cbHasElectronicTrip).
// `maker` names a manufacturer library; `curve.thermal` is its published
// long-time curve (cbThermalCurveTime). Manufacturer profiles are generated
// into vendor-trip-units.js.
const TRIP_DIALS = {
  thermal_pickup:       { label: 'Ir',  unit: '× In',      ampsOf: 'In' },
  long_time_delay:      { label: 'tr',  unit: 's at 6 Ir' },
  magnetic_pickup:      { label: 'Im',  unit: '× Ir',      ampsOf: 'Ir' },
  short_time_pickup:    { label: 'Isd', unit: '× Ir',      ampsOf: 'Ir' },
  short_time_delay:     { label: 'tsd', unit: 's' },
  instantaneous_pickup: { label: 'Ii',  unit: '× Ir',      ampsOf: 'Ir' },
};
const _TU_IR_STEPS = [0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95, 1.0];
const TRIP_UNITS = {
  tm_fixed: {
    label: 'Thermal-magnetic (fixed)', kind: 'tm', maker: null, curve: { model: 'generic' },
    dials: {
      thermal_pickup:  { fixed: true, def: 1.0 },
      magnetic_pickup: { fixed: true, def: 10 },
    },
  },
  tm_adj: {
    label: 'Thermal-magnetic (adjustable)', kind: 'tm', maker: null, curve: { model: 'generic' },
    dials: {
      thermal_pickup:  { steps: [0.7, 0.75, 0.8, 0.85, 0.9, 0.95, 1.0], def: 1.0 },
      magnetic_pickup: { steps: [5, 6, 7, 8, 9, 10], def: 10 },
    },
  },
  // Short-time off and Ii = 10 × Ir by default: the same curve the MCCB
  // library gave before trip-unit profiles, until the engineer sets Isd.
  etu_lsi_mccb: {
    label: 'Electronic LSI', kind: 'electronic', maker: null, curve: { model: 'generic' },
    dials: {
      thermal_pickup:       { steps: _TU_IR_STEPS, def: 1.0 },
      long_time_delay:      { steps: [5, 10, 20, 30], def: 10 },
      short_time_pickup:    { steps: [0, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10], off: true, def: 0 },
      short_time_delay:     { steps: [0.1, 0.2, 0.3, 0.4], def: 0.1 },
      instantaneous_pickup: { steps: [2, 3, 4, 5, 6, 8, 10, 12, 15], def: 10 },
    },
  },
  etu_lsi: {
    label: 'Electronic LSI', kind: 'electronic', maker: null, curve: { model: 'generic' },
    dials: {
      thermal_pickup:       { steps: _TU_IR_STEPS, def: 1.0 },
      long_time_delay:      { steps: [5, 10, 20, 30], def: 10 },
      short_time_pickup:    { steps: [1.5, 2, 2.5, 3, 4, 5, 6, 8, 10], def: 6 },
      short_time_delay:     { steps: [0.1, 0.15, 0.2, 0.25, 0.3, 0.4], def: 0.1 },
      instantaneous_pickup: { steps: [0, 2, 3, 4, 6, 8, 10, 12, 15], off: true, def: 12 },
    },
  },
};

// ─── Standard Circuit Breaker Library ───
// Typical MCCB/ACB ratings per IEC 60947-2
const STANDARD_CBS = [
  // MCB — Low Voltage (IEC 60898-1 / SANS 156). Icn 6 kA up to 63 A,
  // 10 kA for the 80–125 A frames; magnetic pickup = top of the curve band.
  { id: 'mcb_b6',    name: 'MCB 6A (B)',    cb_type: 'mcb', mcb_curve: 'B', trip_rating_a: 6,   frame_a: 63,  rated_voltage_kv: 0.4, breaking_ka: 6,  thermal_pickup: 1.0, magnetic_pickup: 5,  long_time_delay: 10 },
  { id: 'mcb_b10',   name: 'MCB 10A (B)',   cb_type: 'mcb', mcb_curve: 'B', trip_rating_a: 10,  frame_a: 63,  rated_voltage_kv: 0.4, breaking_ka: 6,  thermal_pickup: 1.0, magnetic_pickup: 5,  long_time_delay: 10 },
  { id: 'mcb_b16',   name: 'MCB 16A (B)',   cb_type: 'mcb', mcb_curve: 'B', trip_rating_a: 16,  frame_a: 63,  rated_voltage_kv: 0.4, breaking_ka: 6,  thermal_pickup: 1.0, magnetic_pickup: 5,  long_time_delay: 10 },
  { id: 'mcb_b20',   name: 'MCB 20A (B)',   cb_type: 'mcb', mcb_curve: 'B', trip_rating_a: 20,  frame_a: 63,  rated_voltage_kv: 0.4, breaking_ka: 6,  thermal_pickup: 1.0, magnetic_pickup: 5,  long_time_delay: 10 },
  { id: 'mcb_b25',   name: 'MCB 25A (B)',   cb_type: 'mcb', mcb_curve: 'B', trip_rating_a: 25,  frame_a: 63,  rated_voltage_kv: 0.4, breaking_ka: 6,  thermal_pickup: 1.0, magnetic_pickup: 5,  long_time_delay: 10 },
  { id: 'mcb_b32',   name: 'MCB 32A (B)',   cb_type: 'mcb', mcb_curve: 'B', trip_rating_a: 32,  frame_a: 63,  rated_voltage_kv: 0.4, breaking_ka: 6,  thermal_pickup: 1.0, magnetic_pickup: 5,  long_time_delay: 10 },
  { id: 'mcb_b40',   name: 'MCB 40A (B)',   cb_type: 'mcb', mcb_curve: 'B', trip_rating_a: 40,  frame_a: 63,  rated_voltage_kv: 0.4, breaking_ka: 6,  thermal_pickup: 1.0, magnetic_pickup: 5,  long_time_delay: 10 },
  { id: 'mcb_b63',   name: 'MCB 63A (B)',   cb_type: 'mcb', mcb_curve: 'B', trip_rating_a: 63,  frame_a: 63,  rated_voltage_kv: 0.4, breaking_ka: 6,  thermal_pickup: 1.0, magnetic_pickup: 5,  long_time_delay: 10 },
  { id: 'mcb_c6',    name: 'MCB 6A (C)',    cb_type: 'mcb', mcb_curve: 'C', trip_rating_a: 6,   frame_a: 63,  rated_voltage_kv: 0.4, breaking_ka: 6,  thermal_pickup: 1.0, magnetic_pickup: 10, long_time_delay: 10 },
  { id: 'mcb_c10',   name: 'MCB 10A (C)',   cb_type: 'mcb', mcb_curve: 'C', trip_rating_a: 10,  frame_a: 63,  rated_voltage_kv: 0.4, breaking_ka: 6,  thermal_pickup: 1.0, magnetic_pickup: 10, long_time_delay: 10 },
  { id: 'mcb_c16',   name: 'MCB 16A (C)',   cb_type: 'mcb', mcb_curve: 'C', trip_rating_a: 16,  frame_a: 63,  rated_voltage_kv: 0.4, breaking_ka: 6,  thermal_pickup: 1.0, magnetic_pickup: 10, long_time_delay: 10 },
  { id: 'mcb_c20',   name: 'MCB 20A (C)',   cb_type: 'mcb', mcb_curve: 'C', trip_rating_a: 20,  frame_a: 63,  rated_voltage_kv: 0.4, breaking_ka: 6,  thermal_pickup: 1.0, magnetic_pickup: 10, long_time_delay: 10 },
  { id: 'mcb_c25',   name: 'MCB 25A (C)',   cb_type: 'mcb', mcb_curve: 'C', trip_rating_a: 25,  frame_a: 63,  rated_voltage_kv: 0.4, breaking_ka: 6,  thermal_pickup: 1.0, magnetic_pickup: 10, long_time_delay: 10 },
  { id: 'mcb_c32',   name: 'MCB 32A (C)',   cb_type: 'mcb', mcb_curve: 'C', trip_rating_a: 32,  frame_a: 63,  rated_voltage_kv: 0.4, breaking_ka: 6,  thermal_pickup: 1.0, magnetic_pickup: 10, long_time_delay: 10 },
  { id: 'mcb_c40',   name: 'MCB 40A (C)',   cb_type: 'mcb', mcb_curve: 'C', trip_rating_a: 40,  frame_a: 63,  rated_voltage_kv: 0.4, breaking_ka: 6,  thermal_pickup: 1.0, magnetic_pickup: 10, long_time_delay: 10 },
  { id: 'mcb_c50',   name: 'MCB 50A (C)',   cb_type: 'mcb', mcb_curve: 'C', trip_rating_a: 50,  frame_a: 63,  rated_voltage_kv: 0.4, breaking_ka: 6,  thermal_pickup: 1.0, magnetic_pickup: 10, long_time_delay: 10 },
  { id: 'mcb_c63',   name: 'MCB 63A (C)',   cb_type: 'mcb', mcb_curve: 'C', trip_rating_a: 63,  frame_a: 63,  rated_voltage_kv: 0.4, breaking_ka: 6,  thermal_pickup: 1.0, magnetic_pickup: 10, long_time_delay: 10 },
  { id: 'mcb_c80',   name: 'MCB 80A (C)',   cb_type: 'mcb', mcb_curve: 'C', trip_rating_a: 80,  frame_a: 125, rated_voltage_kv: 0.4, breaking_ka: 10, thermal_pickup: 1.0, magnetic_pickup: 10, long_time_delay: 10 },
  { id: 'mcb_c100',  name: 'MCB 100A (C)',  cb_type: 'mcb', mcb_curve: 'C', trip_rating_a: 100, frame_a: 125, rated_voltage_kv: 0.4, breaking_ka: 10, thermal_pickup: 1.0, magnetic_pickup: 10, long_time_delay: 10 },
  { id: 'mcb_c125',  name: 'MCB 125A (C)',  cb_type: 'mcb', mcb_curve: 'C', trip_rating_a: 125, frame_a: 125, rated_voltage_kv: 0.4, breaking_ka: 10, thermal_pickup: 1.0, magnetic_pickup: 10, long_time_delay: 10 },
  { id: 'mcb_d16',   name: 'MCB 16A (D)',   cb_type: 'mcb', mcb_curve: 'D', trip_rating_a: 16,  frame_a: 63,  rated_voltage_kv: 0.4, breaking_ka: 6,  thermal_pickup: 1.0, magnetic_pickup: 20, long_time_delay: 10 },
  { id: 'mcb_d25',   name: 'MCB 25A (D)',   cb_type: 'mcb', mcb_curve: 'D', trip_rating_a: 25,  frame_a: 63,  rated_voltage_kv: 0.4, breaking_ka: 6,  thermal_pickup: 1.0, magnetic_pickup: 20, long_time_delay: 10 },
  { id: 'mcb_d32',   name: 'MCB 32A (D)',   cb_type: 'mcb', mcb_curve: 'D', trip_rating_a: 32,  frame_a: 63,  rated_voltage_kv: 0.4, breaking_ka: 6,  thermal_pickup: 1.0, magnetic_pickup: 20, long_time_delay: 10 },
  { id: 'mcb_d40',   name: 'MCB 40A (D)',   cb_type: 'mcb', mcb_curve: 'D', trip_rating_a: 40,  frame_a: 63,  rated_voltage_kv: 0.4, breaking_ka: 6,  thermal_pickup: 1.0, magnetic_pickup: 20, long_time_delay: 10 },
  { id: 'mcb_d63',   name: 'MCB 63A (D)',   cb_type: 'mcb', mcb_curve: 'D', trip_rating_a: 63,  frame_a: 63,  rated_voltage_kv: 0.4, breaking_ka: 6,  thermal_pickup: 1.0, magnetic_pickup: 20, long_time_delay: 10 },
  // MCCB — Low Voltage (IEC 60947-2)
  { id: 'mccb_16a',   name: 'MCCB 16A',    cb_type: 'mccb', trip_rating_a: 16,   frame_a: 100,  rated_voltage_kv: 0.4, breaking_ka: 25,  thermal_pickup: 1.0, magnetic_pickup: 10, long_time_delay: 10 },
  { id: 'mccb_25a',   name: 'MCCB 25A',    cb_type: 'mccb', trip_rating_a: 25,   frame_a: 100,  rated_voltage_kv: 0.4, breaking_ka: 25,  thermal_pickup: 1.0, magnetic_pickup: 10, long_time_delay: 10 },
  { id: 'mccb_32a',   name: 'MCCB 32A',    cb_type: 'mccb', trip_rating_a: 32,   frame_a: 100,  rated_voltage_kv: 0.4, breaking_ka: 25,  thermal_pickup: 1.0, magnetic_pickup: 10, long_time_delay: 10 },
  { id: 'mccb_40a',   name: 'MCCB 40A',    cb_type: 'mccb', trip_rating_a: 40,   frame_a: 100,  rated_voltage_kv: 0.4, breaking_ka: 25,  thermal_pickup: 1.0, magnetic_pickup: 10, long_time_delay: 10 },
  { id: 'mccb_50a',   name: 'MCCB 50A',    cb_type: 'mccb', trip_rating_a: 50,   frame_a: 100,  rated_voltage_kv: 0.4, breaking_ka: 25,  thermal_pickup: 1.0, magnetic_pickup: 10, long_time_delay: 10 },
  { id: 'mccb_63a',   name: 'MCCB 63A',    cb_type: 'mccb', trip_rating_a: 63,   frame_a: 100,  rated_voltage_kv: 0.4, breaking_ka: 25,  thermal_pickup: 1.0, magnetic_pickup: 10, long_time_delay: 10 },
  { id: 'mccb_80a',   name: 'MCCB 80A',    cb_type: 'mccb', trip_rating_a: 80,   frame_a: 100,  rated_voltage_kv: 0.4, breaking_ka: 25,  thermal_pickup: 1.0, magnetic_pickup: 10, long_time_delay: 10 },
  { id: 'mccb_100a',  name: 'MCCB 100A',   cb_type: 'mccb', trip_rating_a: 100,  frame_a: 100,  rated_voltage_kv: 0.4, breaking_ka: 25,  thermal_pickup: 1.0, magnetic_pickup: 10, long_time_delay: 10 },
  { id: 'mccb_125a',  name: 'MCCB 125A',   cb_type: 'mccb', trip_rating_a: 125,  frame_a: 160,  rated_voltage_kv: 0.4, breaking_ka: 36,  thermal_pickup: 1.0, magnetic_pickup: 10, long_time_delay: 10 },
  { id: 'mccb_160a',  name: 'MCCB 160A',   cb_type: 'mccb', trip_rating_a: 160,  frame_a: 160,  rated_voltage_kv: 0.4, breaking_ka: 36,  thermal_pickup: 1.0, magnetic_pickup: 10, long_time_delay: 10 },
  { id: 'mccb_200a',  name: 'MCCB 200A',   cb_type: 'mccb', trip_rating_a: 200,  frame_a: 250,  rated_voltage_kv: 0.4, breaking_ka: 36,  thermal_pickup: 1.0, magnetic_pickup: 10, long_time_delay: 10 },
  { id: 'mccb_250a',  name: 'MCCB 250A',   cb_type: 'mccb', trip_rating_a: 250,  frame_a: 250,  rated_voltage_kv: 0.4, breaking_ka: 36,  thermal_pickup: 1.0, magnetic_pickup: 10, long_time_delay: 10 },
  { id: 'mccb_315a',  name: 'MCCB 315A',   cb_type: 'mccb', trip_rating_a: 315,  frame_a: 400,  rated_voltage_kv: 0.4, breaking_ka: 50,  thermal_pickup: 1.0, magnetic_pickup: 10, long_time_delay: 10 },
  { id: 'mccb_400a',  name: 'MCCB 400A',   cb_type: 'mccb', trip_rating_a: 400,  frame_a: 400,  rated_voltage_kv: 0.4, breaking_ka: 50,  thermal_pickup: 1.0, magnetic_pickup: 10, long_time_delay: 10 },
  { id: 'mccb_630a',  name: 'MCCB 630A',   cb_type: 'mccb', trip_rating_a: 630,  frame_a: 630,  rated_voltage_kv: 0.4, breaking_ka: 50,  thermal_pickup: 1.0, magnetic_pickup: 10, long_time_delay: 10 },
  { id: 'mccb_800a',  name: 'MCCB 800A',   cb_type: 'mccb', trip_rating_a: 800,  frame_a: 800,  rated_voltage_kv: 0.4, breaking_ka: 65,  thermal_pickup: 1.0, magnetic_pickup: 10, long_time_delay: 10 },
  // ACB — Low Voltage (IEC 60947-2)
  { id: 'acb_630a',   name: 'ACB 630A',    cb_type: 'acb',  trip_rating_a: 630,  frame_a: 630,  rated_voltage_kv: 0.4, breaking_ka: 65,  thermal_pickup: 1.0, magnetic_pickup: 10, long_time_delay: 10, short_time_pickup: 6,  short_time_delay: 0.1, instantaneous_pickup: 12 },
  { id: 'acb_800a',   name: 'ACB 800A',    cb_type: 'acb',  trip_rating_a: 800,  frame_a: 800,  rated_voltage_kv: 0.4, breaking_ka: 65,  thermal_pickup: 1.0, magnetic_pickup: 10, long_time_delay: 10, short_time_pickup: 6,  short_time_delay: 0.1, instantaneous_pickup: 12 },
  { id: 'acb_1000a',  name: 'ACB 1000A',   cb_type: 'acb',  trip_rating_a: 1000, frame_a: 1000, rated_voltage_kv: 0.4, breaking_ka: 65,  thermal_pickup: 1.0, magnetic_pickup: 10, long_time_delay: 10, short_time_pickup: 6,  short_time_delay: 0.1, instantaneous_pickup: 12 },
  { id: 'acb_1250a',  name: 'ACB 1250A',   cb_type: 'acb',  trip_rating_a: 1250, frame_a: 1250, rated_voltage_kv: 0.4, breaking_ka: 65,  thermal_pickup: 1.0, magnetic_pickup: 10, long_time_delay: 10, short_time_pickup: 6,  short_time_delay: 0.1, instantaneous_pickup: 12 },
  { id: 'acb_1600a',  name: 'ACB 1600A',   cb_type: 'acb',  trip_rating_a: 1600, frame_a: 1600, rated_voltage_kv: 0.4, breaking_ka: 85,  thermal_pickup: 1.0, magnetic_pickup: 10, long_time_delay: 10, short_time_pickup: 6,  short_time_delay: 0.1, instantaneous_pickup: 12 },
  { id: 'acb_2000a',  name: 'ACB 2000A',   cb_type: 'acb',  trip_rating_a: 2000, frame_a: 2000, rated_voltage_kv: 0.4, breaking_ka: 85,  thermal_pickup: 1.0, magnetic_pickup: 10, long_time_delay: 10, short_time_pickup: 6,  short_time_delay: 0.1, instantaneous_pickup: 12 },
  { id: 'acb_2500a',  name: 'ACB 2500A',   cb_type: 'acb',  trip_rating_a: 2500, frame_a: 2500, rated_voltage_kv: 0.4, breaking_ka: 100, thermal_pickup: 1.0, magnetic_pickup: 10, long_time_delay: 10, short_time_pickup: 6,  short_time_delay: 0.1, instantaneous_pickup: 12 },
  { id: 'acb_3200a',  name: 'ACB 3200A',   cb_type: 'acb',  trip_rating_a: 3200, frame_a: 3200, rated_voltage_kv: 0.4, breaking_ka: 100, thermal_pickup: 1.0, magnetic_pickup: 10, long_time_delay: 10, short_time_pickup: 6,  short_time_delay: 0.1, instantaneous_pickup: 12 },
  { id: 'acb_4000a',  name: 'ACB 4000A',   cb_type: 'acb',  trip_rating_a: 4000, frame_a: 4000, rated_voltage_kv: 0.4, breaking_ka: 100, thermal_pickup: 1.0, magnetic_pickup: 10, long_time_delay: 10, short_time_pickup: 6,  short_time_delay: 0.15, instantaneous_pickup: 15 },
  // MV Vacuum Breakers (IEC 62271-100) — MCCBs are LV devices (IEC 60947-2);
  // at 11 kV vacuum/SF6 breakers are used. cb_type stays 'mccb' so the
  // existing thermal-magnetic curve model is retained (ids kept for saved projects).
  { id: 'mccb_200a_11kv', name: 'VCB 200A 11kV', cb_type: 'mccb', trip_rating_a: 200,  frame_a: 200,  rated_voltage_kv: 11,  breaking_ka: 25,  thermal_pickup: 1.0, magnetic_pickup: 10, long_time_delay: 10 },
  { id: 'mccb_400a_11kv', name: 'VCB 400A 11kV', cb_type: 'mccb', trip_rating_a: 400,  frame_a: 400,  rated_voltage_kv: 11,  breaking_ka: 25,  thermal_pickup: 1.0, magnetic_pickup: 10, long_time_delay: 10 },
  { id: 'mccb_630a_11kv', name: 'VCB 630A 11kV', cb_type: 'mccb', trip_rating_a: 630,  frame_a: 630,  rated_voltage_kv: 11,  breaking_ka: 25,  thermal_pickup: 1.0, magnetic_pickup: 10, long_time_delay: 10 },
];

// ─── Standard Fuse Library ───
// Typical gG fuse-link ratings per IEC 60269
const STANDARD_FUSES = [
  // LV gG fuses (IEC 60269-2)
  { id: 'gg_6a',    name: 'gG 6A',     fuse_type: 'gG', rated_current_a: 6,    rated_voltage_kv: 0.4, breaking_ka: 80  },
  { id: 'gg_10a',   name: 'gG 10A',    fuse_type: 'gG', rated_current_a: 10,   rated_voltage_kv: 0.4, breaking_ka: 80  },
  { id: 'gg_16a',   name: 'gG 16A',    fuse_type: 'gG', rated_current_a: 16,   rated_voltage_kv: 0.4, breaking_ka: 80  },
  { id: 'gg_20a',   name: 'gG 20A',    fuse_type: 'gG', rated_current_a: 20,   rated_voltage_kv: 0.4, breaking_ka: 80  },
  { id: 'gg_25a',   name: 'gG 25A',    fuse_type: 'gG', rated_current_a: 25,   rated_voltage_kv: 0.4, breaking_ka: 80  },
  { id: 'gg_32a',   name: 'gG 32A',    fuse_type: 'gG', rated_current_a: 32,   rated_voltage_kv: 0.4, breaking_ka: 80  },
  { id: 'gg_40a',   name: 'gG 40A',    fuse_type: 'gG', rated_current_a: 40,   rated_voltage_kv: 0.4, breaking_ka: 80  },
  { id: 'gg_50a',   name: 'gG 50A',    fuse_type: 'gG', rated_current_a: 50,   rated_voltage_kv: 0.4, breaking_ka: 80  },
  { id: 'gg_63a',   name: 'gG 63A',    fuse_type: 'gG', rated_current_a: 63,   rated_voltage_kv: 0.4, breaking_ka: 80  },
  { id: 'gg_80a',   name: 'gG 80A',    fuse_type: 'gG', rated_current_a: 80,   rated_voltage_kv: 0.4, breaking_ka: 80  },
  { id: 'gg_100a',  name: 'gG 100A',   fuse_type: 'gG', rated_current_a: 100,  rated_voltage_kv: 0.4, breaking_ka: 80  },
  { id: 'gg_125a',  name: 'gG 125A',   fuse_type: 'gG', rated_current_a: 125,  rated_voltage_kv: 0.4, breaking_ka: 80  },
  { id: 'gg_160a',  name: 'gG 160A',   fuse_type: 'gG', rated_current_a: 160,  rated_voltage_kv: 0.4, breaking_ka: 80  },
  { id: 'gg_200a',  name: 'gG 200A',   fuse_type: 'gG', rated_current_a: 200,  rated_voltage_kv: 0.4, breaking_ka: 80  },
  { id: 'gg_250a',  name: 'gG 250A',   fuse_type: 'gG', rated_current_a: 250,  rated_voltage_kv: 0.4, breaking_ka: 80  },
  { id: 'gg_315a',  name: 'gG 315A',   fuse_type: 'gG', rated_current_a: 315,  rated_voltage_kv: 0.4, breaking_ka: 80  },
  { id: 'gg_400a',  name: 'gG 400A',   fuse_type: 'gG', rated_current_a: 400,  rated_voltage_kv: 0.4, breaking_ka: 80  },
  { id: 'gg_500a',  name: 'gG 500A',   fuse_type: 'gG', rated_current_a: 500,  rated_voltage_kv: 0.4, breaking_ka: 80  },
  { id: 'gg_630a',  name: 'gG 630A',   fuse_type: 'gG', rated_current_a: 630,  rated_voltage_kv: 0.4, breaking_ka: 80  },
  // MV fuses (IEC 60282-1) — MV current-limiting fuses are class "back-up"
  // per IEC 60282-1, not gG (an LV IEC 60269 class). fuse_type stays 'gG' so
  // the existing curve model is retained (ids kept for saved projects).
  { id: 'gg_6.3a_11kv',  name: 'MV Back-up 6.3A 11kV',  fuse_type: 'gG', rated_current_a: 6.3,  rated_voltage_kv: 11, breaking_ka: 50 },
  { id: 'gg_10a_11kv',   name: 'MV Back-up 10A 11kV',   fuse_type: 'gG', rated_current_a: 10,   rated_voltage_kv: 11, breaking_ka: 50 },
  { id: 'gg_16a_11kv',   name: 'MV Back-up 16A 11kV',   fuse_type: 'gG', rated_current_a: 16,   rated_voltage_kv: 11, breaking_ka: 50 },
  { id: 'gg_25a_11kv',   name: 'MV Back-up 25A 11kV',   fuse_type: 'gG', rated_current_a: 25,   rated_voltage_kv: 11, breaking_ka: 50 },
  { id: 'gg_40a_11kv',   name: 'MV Back-up 40A 11kV',   fuse_type: 'gG', rated_current_a: 40,   rated_voltage_kv: 11, breaking_ka: 50 },
  { id: 'gg_63a_11kv',   name: 'MV Back-up 63A 11kV',   fuse_type: 'gG', rated_current_a: 63,   rated_voltage_kv: 11, breaking_ka: 50 },
  { id: 'gg_100a_11kv',  name: 'MV Back-up 100A 11kV',  fuse_type: 'gG', rated_current_a: 100,  rated_voltage_kv: 11, breaking_ka: 50 },
];

// Interaction modes
// A demand factor, defaulting to 1 only when ABSENT. `Number(df) || 1` read a
// real 0 (a way switched off in a schedule) as 1 and counted its full load.
function demandFactorOr1(v) {
  const n = Number(v);
  return (v === undefined || v === null || v === '' || Number.isNaN(n)) ? 1 : n;
}

const MODE = {
  SELECT: 'select',
  WIRE: 'wire',
  PLACE: 'place',
  PAN: 'pan',
};

// Component categories for the sidebar palette
const COMPONENT_CATEGORIES = [
  {
    id: 'sources',
    name: 'Sources',
    items: ['utility', 'generator', 'solar_pv', 'wind_turbine', 'battery'],
  },
  {
    id: 'distribution',
    name: 'Distribution',
    items: ['bus', 'transformer', 'autotransformer', 'cable', 'bus_duct'],
  },
  {
    id: 'protection',
    name: 'Protection Devices',
    items: ['cb', 'fuse', 'relay', 'switch', 'changeover'],
  },
  {
    id: 'instruments',
    name: 'Instruments & Metering',
    items: ['ct', 'pt', 'energy_meter', 'bms_gateway', 'plant_controller'],
  },
  {
    id: 'loads',
    name: 'Loads',
    items: ['motor_induction', 'motor_synchronous', 'vfd', 'static_load', 'distribution_board', 'dc_load'],
  },
  {
    id: 'dc_systems',
    name: 'DC Systems',
    items: ['ups', 'rectifier', 'charger', 'dc_battery'],
  },
  {
    id: 'other',
    name: 'Other',
    items: ['capacitor_bank', 'svc', 'surge_arrester', 'offpage_connector'],
  },
  {
    id: 'control',
    name: 'Control Circuit',
    items: ['ctl_supply', 'ctl_breaker', 'ctl_pb_no', 'ctl_pb_nc', 'ctl_switch',
            'ctl_contact_no', 'ctl_contact_nc', 'ctl_coil', 'ctl_lamp'],
  },
];

// Component types that belong to control schematics (IEC 60617), simulated
// client-side by ControlSim and ignored by all power-system analyses.
const CONTROL_TYPES = new Set([
  'ctl_supply', 'ctl_breaker', 'ctl_pb_no', 'ctl_pb_nc', 'ctl_switch',
  'ctl_contact_no', 'ctl_contact_nc', 'ctl_coil', 'ctl_lamp',
]);

// Component type definitions with default properties
// ─── Default Value Source Information ───
// Describes the standard or reference for generic/default values shown to the user via ⓘ buttons.
// Keyed by "componentType.fieldKey".
const FIELD_INFO = {
  // Bus
  'bus.bus_type': 'How the load-flow solver treats this bus:\nPQ (load bus): real and reactive power are fixed (a load, or a pure junction with none); the solver finds its voltage. Most buses are PQ.\nPV (voltage-controlled): a local generator holds the voltage magnitude by adjusting its reactive output — real power is fixed. Use for a governed/AVR-regulated generator bus.\nSwing (slack): the reference bus — it fixes both voltage magnitude AND angle (0°) and supplies whatever real+reactive power balances the network. Exactly one per energised island, and it must be backed by a real infinite source (the utility/grid).\nThe engine auto-selects the utility-connected bus as the swing, so you only need to set this by hand for a network with no utility. A bus labelled Swing but with no source of its own is only honoured when its island has no other source (else the real source is used) — so an incomer bus left as Swing after its utility is switched out will not fabricate power.\nUsed by: Load Flow.',

  // SVC / STATCOM (FACTS shunt reactive compensation)
  'svc.device_mode': 'STATCOM: a voltage-source converter — its reactive output is a roughly constant MVAr limit, largely independent of bus voltage (so it holds voltage even during a sag).\nSVC (TCR/TSC): a susceptance-based compensator — its reactive output follows Q = B·V², so support collapses as V² at low voltage.\nUsed by: Load Flow.',
  'svc.control_mode': 'Voltage regulating: holds the connected bus at the voltage setpoint by injecting/absorbing reactive power, within the Q Min/Max limits (a PV bus that reverts to fixed-Q when a limit is reached).\nFixed reactive output: injects a set MVAr (like a controllable capacitor/reactor).',
  'svc.v_setpoint_pu': 'Target voltage (per-unit) the compensator holds at its bus while it has reactive headroom. Once it hits Q Max (capacitive) or Q Min (inductive) it can no longer hold the setpoint and the bus voltage drifts.',
  'svc.q_max_mvar': 'Maximum capacitive (voltage-supporting) reactive output. For an SVC this is the full-susceptance rating at 1.0 pu — the available MVAr scales with V².',
  'svc.coupling_x_pu': 'STATCOM phase reactor + coupling transformer reactance, per-unit on the converter rating (the larger of Q Max / Q Min). At harmonic frequencies a STATCOM is this reactance to a source holding no harmonic voltage — an inductive shunt X·h, not a capacitor. Typical 0.10–0.20 pu.\nUsed by: Harmonics, Frequency Scan.',
  'svc.q_min_mvar': 'Maximum inductive (voltage-lowering) reactive absorption — usually negative. Used to hold voltage down under light load / leading conditions.',

  // Autotransformer
  'autotransformer.windings': '2-winding: a single tapped winding shares the HV and LV circuits (series + common) — lighter and cheaper than a two-winding transformer for ratios up to ~3:1, at the cost of no galvanic isolation.\n3-winding: adds a delta tertiary (voltage stabilisation / auxiliary supply / 3rd-harmonic path). Modelled in load flow as a star (T) equivalent with an internal node.',
  'autotransformer.z_percent': 'Short-circuit impedance HV↔LV on the unit MVA base. An autotransformer\'s through-impedance is lower than an equivalent two-winding transformer by the co-ratio (1 − Vlv/Vhv), which is its efficiency advantage.',
  'autotransformer.z_ht_percent': '3-winding only: measured HV↔tertiary short-circuit impedance (% on the unit base). With Z(HV-LV) and Z(LV-TV) it sets the star-equivalent leg impedances Z_H, Z_L, Z_T = ½(sum of the two involving that winding − the third).',
  'autotransformer.z_lt_percent': '3-winding only: measured LV↔tertiary short-circuit impedance (% on the unit base).',
  'autotransformer.tap_mode': 'fixed: the tap stays at the entered Tap Position.\nregulating (OLTC): an on-load tap changer steps the tap between Tap Min/Max to hold the regulated bus at the Target Voltage (load flow iterates the tap to the nearest step within a deadband).',
  'autotransformer.tap_percent': 'Tap position as a % boost/buck on the HV (series) winding — the standard model puts the tap on the HV side. +% raises the HV turns, which lowers the LV voltage; −% raises it.',
  'autotransformer.v_target_pu': 'OLTC target voltage (per-unit) for the regulated bus. The tap changer moves toward the tap step that brings the regulated-bus voltage within half a step of this value.',
  'autotransformer.regulated_side': 'Which bus the OLTC holds at the target voltage — the LV (common) bus is the usual load-side regulation point.',

  // On-load tap changer (generic — used by both the standard two-winding
  // Transformer and the Autotransformer; autotransformer.* overrides above
  // take precedence there).
  'tap_mode': 'fixed: the tap stays at the entered Tap Position.\nregulating (OLTC): an on-load tap changer steps the tap between Tap Min/Max to hold the regulated bus at the Target Voltage (load flow iterates the tap to the nearest step within a deadband).\nUsed by: Load Flow.',
  'tap_percent': 'Tap position as a % boost/buck on the HV winding — the standard model puts the tap on the HV side. +% raises the HV turns, which lowers the LV voltage; −% raises it. With OLTC regulating this value is set automatically each solve.',
  'regulated_side': 'Which bus the OLTC holds at the target voltage — the LV bus is the usual load-side regulation point.\nUsed by: Load Flow (OLTC).',
  'v_target_pu': 'OLTC target voltage (per-unit) for the regulated bus. The tap changer moves toward the tap step that brings the regulated-bus voltage within half a step of this value.\nUsed by: Load Flow (OLTC).',
  'tap_min_pct': 'Lowest tap position the OLTC may select, % boost/buck on the HV winding. Typical ±10% over ±16 physical steps.\nUsed by: Load Flow (OLTC).',
  'tap_max_pct': 'Highest tap position the OLTC may select, % boost/buck on the HV winding.\nUsed by: Load Flow (OLTC).',
  'tap_step_pct': 'Size of one physical tap step, % — sets both the regulation resolution and the ±half-step deadband the OLTC settles within. Typical 1.25% (16-step ±10% changer).\nUsed by: Load Flow (OLTC).',

  // Variable Frequency Drive (VFD)
  'vfd.rated_kw':          'Mechanical rating of the driven motor / drive output (kW). Input electrical power = kW × loading ⁄ efficiency; this sets the fundamental (50/60 Hz) current the drive draws.',
  'vfd.displacement_pf':   'Fundamental displacement power factor at the drive input. A diode-front-end VFD draws near-unity displacement PF (≈0.95–0.98) regardless of motor PF, because the DC-link decouples the two.\nNote: total (true) PF is lower once harmonic current is included.',
  'vfd.pulse_number':      'Rectifier pulse number — sets which characteristic harmonics the drive injects (orders h = k·p ± 1):\n• 6-pulse: 5, 7, 11, 13 … (worst)\n• 12-pulse: 11, 13, 23, 25 (5th/7th cancelled)\n• 18-pulse: 17, 19 …\n• 24-pulse: 23, 25 …\nHigher pulse counts cancel the lower, larger harmonics.\nUsed by: Harmonic Analysis (IEEE 519).',
  'vfd.front_end':         'diode: a 6-pulse (or multi-pulse) diode bridge — the classic line-commutated harmonic source.\nafe: active front end (IGBT / PWM rectifier) — switches at high frequency, so line-current THD is very low (≈3–5 %) and displacement PF ≈ 1.\nUsed by: Harmonic Analysis.',
  'vfd.input_reactor_pct': 'Series AC line reactor or DC-link choke impedance as a % of the drive base. A 3–5 % reactor markedly attenuates the 5th/7th harmonic current a diode drive draws. 0 % = no reactor (highest distortion).\nUsed by: Harmonic Analysis.',

  // Utility Source
  'utility.fault_mva':   'Default 500 MVA represents a typical medium-strength distribution network.\nSource: IEC 60909-0 §2.1 — network feeder fault level.',
  'utility.x_r_ratio':   'Default X/R = 15 is typical for transmission/sub-transmission networks.\nSource: IEC 60909-0 Table 1 — X/R ratios for network feeders.',
  'utility.voltage_kv':  'Default 33 kV — standard sub-transmission voltage per IEC 60038.',
  'utility.lf_grid_model': 'How the load flow models the grid connection:\nInfinite bus (ideal, default): the connection bus is the swing reference, pinned at the voltage setpoint regardless of load — the declared fault level plays no part.\nThevenin — impedance from fault level: the utility is placed behind its Thevenin source impedance Z = U²/S″k (R+jX split by the X/R ratio), so the point-of-supply voltage sags with load. Use for weak/rural grids, and for voltage-stability or contingency studies where finite source strength matters.\nFault analysis always uses the fault level either way (IEC 60909); this setting only affects load-flow-based studies.\nUsed by: Load Flow, Voltage Stability, Contingency, Motor Starting baselines.',
  'utility.v_setpoint_pu': 'Voltage the utility holds at its swing reference, per-unit (default 1.0).\nWith the ideal grid model this is the connection-bus voltage; with the Thevenin model it is the internal EMF, so the point of supply sits slightly lower under load. Set e.g. 1.02–1.05 to represent an upstream system held above nominal.\nUsed by: Load Flow.',

  // Generator
  'generator.prime_mover': 'The generator\'s driving machine. Descriptive/documentation attribute with one side effect: changing it auto-fills the Stability section\'s Inertia Constant H with a representative value for that machine class — reciprocating sets (diesel/gas engine) H ≈ 1–3 s, hydro 2–4 s, and large steam/gas turbo-sets 4–9 s — but only until you edit H yourself; a hand-tuned H is never overwritten by a later Prime Mover change.',
  'generator.xd_pp':     'Default Xd″ = 0.15 p.u. is typical for salient-pole synchronous generators.\nSource: IEC 60034-4 Table 5 — sub-transient reactance range 0.10–0.25 p.u.\nAlso read by Transient Stability when Sub-transient Dynamics is on.',
  'generator.xd_p':      'Default Xd′ = 0.25 p.u. is typical transient reactance.\nSource: IEC 60034-4 Table 5 — transient reactance range 0.15–0.35 p.u.',
  'generator.xd':        'Default Xd = 1.2 p.u. is typical synchronous reactance.\nSource: IEC 60034-4 Table 5 — synchronous reactance range 0.8–1.8 p.u.',
  'generator.x_r_ratio': 'Leave blank to use the IEC 60909-0 §6.6.1 fictitious stator resistance for short circuit: R_G = 0.15·X″d (≤ 1 kV), 0.07·X″d (> 1 kV, < 100 MVA), 0.05·X″d (≥ 100 MVA) — the values the standard uses to set the peak current. Enter a datasheet X/R to override (it is also used by load flow and stability studies, which assume 40 when blank).\nSource: IEC 60909-0 §6.6.1.',
  'generator.power_factor': 'Default PF = 0.85 lagging, typical industrial generator rating.\nSource: IEC 60034-1 §8 — rated power factor.',
  'generator.voltage_setpoint_pu': 'Voltage (per-unit) the machine holds at its bus. Blank = 1.0 p.u. Applies only when the generator is its island\'s reference (no utility connected) or its bus is set to Bus Type = PV; with a utility connected and a PQ bus it is ignored. Voltage-regulating sources tied closely together (e.g. a genset and a voltage-mode inverter on one board) should use the same setpoint, or the one with less reactive capability ends up pinned at its limit.\nUsed by: Load Flow.',
  'generator.q_max_mvar': 'Maximum over-excited (lagging / capacitive) reactive output the machine can supply while regulating voltage on a PV bus. Leave blank to derive it automatically from the rating and rated power factor: Q = rated_MVA × sin(acos(pf)). Once the solver would demand more than this, the generator can no longer hold its setpoint — it clamps at this limit (PV→PQ) and the bus voltage drifts. Only used when the machine is on a voltage-controlled (PV) bus.\nUsed by: Load Flow.',
  'generator.q_min_mvar': 'Maximum under-excited (leading / inductive) reactive absorption — usually negative. Leave blank to default to −Q Max (a symmetric capability box); set an explicit value for an asymmetric under-excitation limit. When the machine must absorb more than this to hold its setpoint it clamps at the limit and the bus voltage rises. Only used on a voltage-controlled (PV) bus.\nUsed by: Load Flow.',
  'generator.min_load_pct': 'Default 30% — diesel sets running below ~30% of rating for extended periods suffer wet stacking (unburned fuel/carbon build-up).\nSources: engine manufacturers recommend 30–35% minimum (typical spec range 30–50%); NFPA 110 §8.4.2 requires monthly exercising at ≥30% of nameplate kW.\nThe dispatcher curtails solar/wind so a running generator carries at least this load.',
  'generator.max_load_pct': 'Default 100% — the ceiling (% of rating) a set is loaded to when it is dispatched (merit-order / must-run / standby). Lower it to hold spinning reserve or respect a site derating; demand beyond the cap flows to other sources or the island slack.\nApplies to dispatched sets — an island-slack generator still carries whatever residual the network balance requires.',

  // Dispatch (load-flow commitment) — shared by all sources via the bare-key
  // info fallback. Deliberately spells out that dispatch is NOT the stability
  // on/off switch (that is the breaker), since the two are easily conflated.
  'dispatch_mode': 'How the LOAD FLOW commits this source (economic dispatch). It does NOT switch the machine on or off in a stability study.\n• Must-run — always committed and generating.\n• Merit order — dispatched in priority order, only up to island demand (partial loading allowed).\n• Standby — held in reserve; committed only when the higher-priority sources cannot meet demand.\nStability note: whether a machine is ONLINE in Transient Stability is set by its BREAKER, not this field — a source behind an open breaker is out of the swing entirely (no inertia); a closed-breaker set the load flow leaves idle is modelled as a synchronous condenser (~0 MW). A machine\'s pre-fault output in the stability run follows the MW dispatched here.\nUsed by: Load Flow (and it sets the Transient Stability operating point).',
  'capacitor_bank.tuned_order': 'Turns the bank into a SINGLE-TUNED HARMONIC FILTER: a series reactor is added so the branch series-resonates at this harmonic order (design practice tunes a few % below the target, e.g. 4.7 for the 5th). The net fundamental kvar stays the rated value, so load flow is unchanged; harmonics and frequency-scan model the full C-L-R branch. 0 = plain capacitor.\nUsed by: Harmonics, Frequency Scan, Filter Sizing.',
  'capacitor_bank.quality_factor': 'Filter quality factor Q = X_n/R at the tuning frequency — sets the damping resistor R = (X_C/h_t)/Q. Typical 30–50 for a sharp single-tuned filter; lower Q broadens and damps the response.\nUsed by: Harmonics, Frequency Scan, Filter Sizing.',
  'capacitor_bank.steps_in_service': 'How many of the bank\'s steps are switched in (0 = bank off). The load flow, harmonics and frequency-scan engines model rated kVAr × in-service/steps; the OPF study uses this as its switched-VAR control. Leave blank/absent for the whole bank (legacy behaviour).\nUsed by: Load Flow, Harmonics, Frequency Scan, OPF.',
  'cost_per_mwh': 'Marginal generation cost (per MWh, currency-neutral) — fuel/energy cost used by the OPF study: economic dispatch is merit order by ascending marginal cost, and the optimized bill is Σ dispatched MW × cost. Typical: solar/wind 0, BESS cycling ~50, grid tariff ~120, diesel genset ~180-300.\nUsed by: Optimal Power Flow.',
  'failure_rate_per_yr': 'Sustained (permanent) failure rate λ, occurrences per year — for the utility this is upstream-grid sustained interruptions/yr. Blank = typical IEEE 493 default for the component type. Set 0 to exclude from the reliability FMEA.\nUsed by: Reliability Assessment.',
  'failure_rate_per_km_yr': 'Sustained failure rate per km-year (× route length). Blank = defaults: underground cable 0.05, overhead line 0.10.\nUsed by: Reliability Assessment.',
  'repair_time_h': 'Mean time to repair/restore, hours. Blank = type default (e.g. UG cable 26 h, OH line 5 h, transformer 72 h, grid 2 h).\nUsed by: Reliability Assessment.',
  'momentary_rate_per_km_yr': 'Momentary-interruption rate per km-year — overhead temporary faults cleared by reclosing (drives MAIFI). Blank = 0.30/km·yr for overhead lines.\nUsed by: Reliability Assessment.',
  'customers': 'Number of customers served by this load point (default 1) — the N in SAIFI/SAIDI. A distribution board counts its own customers in addition to any modelled loads.\nUsed by: Reliability Assessment.',
  'dispatch_priority': 'Merit-order rank for the load flow — 1 = dispatched first. Within an electrical island the highest-priority source that can balance acts as the slack; the rest are dispatched in order up to demand. Ties fall back to the type default (utility > generator > wind > solar/storage).\nThis is economic commitment only — it does not set stability on/off status (that is the breaker).\nUsed by: Load Flow.',
  'generator.gen_control': 'droop: all running sets share load in proportion to their ratings (isochronous/droop paralleling — the historical behaviour).\nsequential: load-demand start, like DSE/ComAp paralleling controllers — the lead set (lowest Dispatch Priority) is fully loaded before the next set starts; sets that are not needed stay off.\nSets paralleled on one bus should use the same scheme.',
  'generator.start_threshold_pct': 'Default 90% — the next set in the sequence starts when the running sets\' capacity utilisation would exceed this threshold.\nTypical load-demand start settings on paralleling controllers are 80–90% of running capacity.\nStart sequence follows Dispatch Priority (1 starts first).',

  // Transformer
  'transformer.z_percent':    'Default Z% = 8% is typical for 10 MVA distribution transformers.\nSource: IEC 60076-5 Table 2 — impedance voltage at rated current.\n• ≤630 kVA: 4–6%\n• 1–10 MVA: 6–9%\n• >10 MVA: 8–12%',
  'transformer.x_r_ratio':    'Default X/R = 10 for distribution transformers.\nSource: IEC 60076-5 — typical X/R ratios:\n• Small (<1 MVA): 3–6\n• Medium (1–10 MVA): 7–12\n• Large (>10 MVA): 15–40',
  'transformer.vector_group':  'Default Dyn11 — most common distribution transformer configuration.\nSource: IEC 60076-1 §5 — vector group designation.\nD = Delta HV, y = Star LV, n = LV neutral brought out, 11 = 30° lead.',
  'transformer.grounding_lv':  'Default: solidly grounded LV neutral. Common for Dyn transformers in TN systems.\nSource: IEC 60364-1 — system earthing arrangements.',
  'transformer.core_construction': 'Magnetic core type — sets the zero-sequence magnetising reactance Z₀ₘ, which only matters for a SINGLE-EARTHED star-star transformer (one neutral earthed, the other floating, no delta). There the earthed neutral can only source earth-fault current through the core.\n• three_limb: zero-sequence flux returns through the tank/air (lossy "phantom delta") → finite Z₀ₘ ≈ 0.3–1.0 pu → a limited but real earth-fault current the protection can see.\n• five_limb / shell / single_phase_bank: iron zero-sequence return path → Z₀ₘ ≈ open → earthed neutral sources negligible earth-fault current.\nIgnored for delta-backed (Dyn/YNd) or both-neutrals-earthed transformers, whose Z₀ path dominates.',
  'transformer.z0m_pu': 'Optional override for the zero-sequence magnetising impedance Z₀ₘ, in per-unit on the transformer MVA base (e.g. the open-circuit zero-sequence impedance from the datasheet/test report). 0 = use the Core Construction default (three-limb ≈ 0.6 pu; five-limb/shell/bank ≈ open). Only affects single-earthed star-star units.',
  'transformer.earthing_system': 'LV installation earthing arrangement (only for LV secondaries ≤1 kV).\nSource: IEC 60364-1 §312.2 / SANS 10142-1.\n• TN-S: separate N and PE throughout — metallic earth-fault return.\n• TN-C: combined PEN — no RCD permitted on the PEN.\n• TN-C-S: PEN upstream, split to N+PE at the installation (PME).\n• TT: installation earthed to a local electrode — fault returns through soil (R_A+R_B), so earth-fault current is low and an RCD is required.\n• IT: source unearthed / high-impedance — first fault ≈ 0 A, needs insulation monitoring.',
  'transformer.earth_electrode_r_source': 'TT/IT only: resistance of the SOURCE (substation) earth electrode R_B, in ohms.\nTypical 1–2 Ω. Appears as 3·R_B in the zero-sequence earth-fault loop.',
  'transformer.earth_electrode_r_installation': 'TT only: resistance of the INSTALLATION earth electrode R_A, in ohms.\nSANS 10142-1 requires R_A·IΔn ≤ 50 V for the protective RCD. Appears as 3·R_A in the zero-sequence earth-fault loop.',
  'utility.earthing_system': 'LV installation earthing arrangement (only when the supply voltage is ≤1 kV).\nSource: IEC 60364-1 §312.2 / SANS 10142-1.\nTN-S/TN-C/TN-C-S: metallic earth return. TT: soil return via local electrode (R_A+R_B) → low fault current, RCD required. IT: unearthed source, insulation monitoring required.',
  'utility.earth_electrode_r_source': 'TT/IT only: source earth electrode resistance R_B (Ω), typical 1–2 Ω. Enters the zero-sequence loop as 3·R_B.',
  'utility.earth_electrode_r_installation': 'TT only: installation earth electrode resistance R_A (Ω). SANS 10142-1 requires R_A·IΔn ≤ 50 V. Enters the zero-sequence loop as 3·R_A.',
  'transformer.voltage_hv_kv': 'Default 33 kV — standard sub-transmission voltage.\nSource: IEC 60038 — standard voltages above 1 kV.',
  'transformer.voltage_lv_kv': 'Default 11 kV — standard primary distribution voltage.\nSource: IEC 60038 — standard voltages above 1 kV.',

  // Cable
  'cable.temperature_c': 'Operating conductor temperature (°C) for an overhead line. The conductor library stores resistance at 20 °C (the BS 215 / IEC 61089 codeword convention), while the underground cable library stores HOT values (90 °C XLPE / 70 °C PVC) — so without this correction an overhead line would run cold in every engine and its losses and voltage drop would come out ~15–25 % optimistic.\nThe engines apply R(T) = R₂₀·[1 + α(T − 20)] with the conductor\'s own temperature coefficient (ACSR/AAC α ≈ 0.00403, AAAC ≈ 0.0036, copper ≈ 0.00393).\nDefault 75 °C — the conductor temperature the library\'s current rating is quoted at (30 °C ambient), so resistance and ampacity describe the same conductor state. Lower it to model a lightly-loaded line, raise it for summer or emergency ratings.\nUsed by: Load Flow, Fault Analysis, Harmonics, Unbalanced Load Flow, Contingency.',
  'cable.z0_coupling': 'How the zero-sequence impedance of PARALLEL overhead circuits is modelled (num_parallel > 1).\nZero-sequence current is in phase in all three conductors and returns through earth, so two circuits on a shared tower are strongly coupled through that common earth return. The mutual term RAISES the effective Z₀ well above the naive Z₀/n — by ~1.7× on a typical MV double-circuit tower — which directly changes every earth-fault current on the line.\n• Auto — Carson mutual impedance from the circuit spacing and soil resistivity: Z₀_eff = [Z₀s + (n−1)·Z₀m]/n.\n• None — the old plain Z₀/n divide; correct only for genuinely independent circuits on separate routes.\n• Manual ratio — enter Z₀m/Z₀s directly from a line-parameter study.\nSingle circuits are unaffected. Two or more overhead feeders DRAWN between the same two buses (through closed switchgear) are treated the same way — coupled as circuits on one tower — unless one of them is set to None.\nUsed by: Fault Analysis (SLG / LLG), Unbalanced Load Flow (zero-sequence network).',
  'cable.circuit_spacing_m': 'Geometric mean distance between the two parallel circuits\' conductors (m) — the geometric mean of the nine inter-circuit conductor distances on a double-circuit tower. Smaller spacing means tighter zero-sequence coupling and a higher effective Z₀. Typical: 6–12 m on a transmission tower, about 2 m for two 11/22 kV circuits on one pole (the 8 m default is a tower figure — on an MV pole it understates the coupling and overstates earth-fault current by several %).\nUsed by: Fault Analysis, Unbalanced Load Flow (parallel Z₀ coupling, Auto mode — also for two overhead feeders drawn between the same buses).',
  'cable.soil_resistivity_ohm_m': 'Soil resistivity ρ (Ω·m) for Carson\'s earth-return depth D_e = 658.87·√(ρ/f). Higher resistivity pushes the return current deeper, increasing the mutual reactance between parallel circuits. Typical: 30 Ω·m wet clay, 100 Ω·m average soil, 1000 Ω·m dry sand/rock.\nWith Line Impedance set to a structure, positions or GMD it also sets the line\'s own Z₀. With entered values it sets the MUTUAL term only: the line’s own Z₀ (r0/x0) is used as entered. Enter the resistivity that Z₀ was calculated at — the library’s Z₀ is a nominal figure with no stated soil basis, so leave 100 Ω·m with library conductors, or enter both r0/x0 and ρ from one line-parameter study.\nUsed by: Fault Analysis, Unbalanced Load Flow (parallel Z₀ coupling, Auto mode).',
  'cable.z0_mutual_factor': 'Zero-sequence mutual/self impedance ratio Z₀m/Z₀s, entered directly (Manual mode). Typical shared-tower double circuits: 0.5–0.7. Capped at 0.95 — the mutual can never reach the self impedance.\nUsed by: Fault Analysis, Unbalanced Load Flow (parallel Z₀ coupling, Manual mode).',
  'cable.rating_basis': 'Library: bare conductor is Eskom Rate A at a 75 °C conductor and 30 °C ambient; bundled conductor (ABC) is the CBi rating at 90 °C in 35 °C still air, in shade. The sizing study adjusts it for its own ambient.\nSANS 10280-1: the deterministic conditions of clause 8.3 (40 °C ambient, 0.6 m/s wind, 1000 W/m² sun). It gives about 20 to 25 % less than Eskom Rate A at 75 °C.\nCalculate for this line: IEEE 738 heat balance for the conditions below. Use it when the line clearances allow less than 75 °C, or for a site rating.\nUsed by: Load Flow (loading %), Cable Sizing, Contingency.',
  'cable.rating_conductor_c': 'Highest conductor temperature the ground clearances allow (the templating temperature). Many older lines are templated at 50 °C, which roughly halves the rating in summer sun. Blank = 75 °C.',
  'cable.rating_ambient_c': 'Air temperature for the rating. Blank = 30 °C.',
  'cable.rating_wind_ms': 'Wind across the line. 0.6 m/s is the usual design value; 0 gives natural convection only. Blank = 0.6 m/s.',
  'cable.rating_sun_w_m2': 'Solar radiation on the conductor. Full summer sun is about 1000 W/m². Blank = 0, which matches the Eskom table.',
  'cable.rating_altitude_m': 'Height above sea level: thinner air cools less. Blank = 0 m.',
  'cable.c1_nf_per_km': 'Capacitance to neutral per km and circuit. An overhead line with a geometry gets it automatically; enter it for a cable from the datasheet (11 kV XLPE is typically 200 to 500 nF/km). Blank or 0 = none.\nUsed by: Load Flow (line charging), Unbalanced Load Flow, Harmonics, Frequency Scan.',
  'cable.c0_nf_per_km': 'Zero-sequence capacitance per km and circuit. For individually screened cable it equals C₁ and may be left blank. It sets the capacitive earth-fault current of an unearthed network.\nUsed by: Fault Analysis (unearthed networks), Unbalanced Load Flow.',
  'cable.line_method': 'Where R, X, R₀ and X₀ of an overhead line come from.\n• From a structure — a pole-top layout; the typical one for the voltage is assumed until you choose.\n• From conductor positions — your own coordinates, earth wire and second circuit.\n• From GMD and height — early design; no earth wire.\n• Entered values — library figures, or data from the utility.\nThe first three use Carson\'s earth return with the soil resistivity below, so soil and geometry change the earth-fault current.\nUsed by: Fault Analysis, Load Flow, Unbalanced Load Flow, Harmonics.',
  'cable.line_structure': 'Pole-top layout. D-DT entries use the phase spacing on the Eskom drawing; the others are typical layouts, not from a drawing. Heights are averages above ground and only affect capacitance.',
  'cable.line_gmd_m': 'Geometric mean of the three phase-to-phase distances: ∛(D_ab · D_bc · D_ca).',
  'cable.line_height_m': 'Average conductor height above ground: attachment height less two thirds of the sag. Blank = 9 m. Affects capacitance only.',
  'cable.construction': 'How this feeder is built.\n• Underground Cable — insulated Cu/Al cable; the Cable Type library and the IEC 60364-5-52 installed-ampacity calculator (installation method, ambient/grouping derating) apply.\n• Overhead Line — bare ACSR/AAAC conductor, or LV aerial bundled conductor (ABC); the Conductor library provides the conductor with its reactance and current rating (75 °C conductor, 30 °C ambient; valid only if the line clearances allow 75 °C). The IEC install-method ampacity derating does not apply. Choose a conductor: without one the line keeps the default cable impedance and the studies stop.\nBoth types feed the same R/X/rating into the fault and load-flow engines, so switching type only changes which selector + defaults you see.',
  'cable.r_per_km':    'Default R = 0.1 Ω/km — typical for 240mm² Cu XLPE cable at 90°C.\nSource: IEC 60502-2 Table 2 — conductor resistance values.',
  'cable.x_per_km':    'Default X = 0.08 Ω/km — typical reactance for XLPE cables in trefoil.\nSource: IEC 60502-2 Annex C — cable reactance values.',
  'cable.rated_amps':  'Default 400A — typical rating for medium-voltage distribution cable.\nSource: IEC 60502 / IEC 60364-5-52 — current-carrying capacity tables.',

  // Circuit Breaker
  'cb.breaking_capacity_ka': 'Default 25 kA — typical for 11 kV distribution circuit breakers.\nSource: IEC 62271-100 — rated short-circuit breaking current. For an ANSI fault-duty study this is read as the C37.06 "rated short-circuit current" (symmetrical, at Rated Voltage as the rated max kV).',
  'cb.contact_parting_cycles': 'Contact parting time in cycles, for the ANSI fault-duty study: 4 for an 8-cycle breaker, 3 for 5-cycle (default), 2 for 3-cycle, 1.5 for 2-cycle. When the interrupting duty is above 80 % of capability and the X/R above 15, the duty is multiplied by the dc-decrement (remote) factor at this time — a conservative bound on the standard\'s remote/local curves. Not used for breakers at or below 1 kV.\nSource: ANSI/IEEE C37.010.',
  'cb.k_factor': 'ANSI/IEEE C37.06 voltage-range factor. 1.0 (default) for modern "preferred ratings" breakers (~1999+) — interrupting capability is flat at Breaking Cap. for any operating voltage up to Rated Voltage. Older "total current basis" breakers have K > 1 (typically 1.0–1.65, some up to ~2.5): capability scales up as 1/V below rated voltage, CAPPED at K × Breaking Cap. Only used by the ANSI fault-duty study, not the IEC one.\nSource: ANSI/IEEE C37.010 / C37.06.',
  'cb.thermal_pickup':       'Default 1.0×In — thermal overload pickup at rated current.\nSource: IEC 60947-2 §4.7 — thermal trip characteristics.',
  'cb.magnetic_pickup':      'Default 10×In — typical magnetic instantaneous pickup for MCCB.\nSource: IEC 60947-2 Annex F — magnetic trip range:\n• Type B: 3–5×In\n• Type C: 5–10×In\n• Type D: 10–20×In',
  'cb.long_time_delay':      'Default class 10 — standard long-time delay for motor and feeder protection.\nSource: IEC 60947-2 §4.7.1 — tripping classes:\n• Class 5: fast (motor starting)\n• Class 10: standard\n• Class 20: heavy-duty motor starts\n• Class 30: very heavy-duty.',
  'cb.ef_trip_ct':           'Core-balance CT whose residual output trips this breaker directly (integral earth-fault / shunt-trip release) — no separate relay needed.\nLeave blank for no integral earth-fault element. Common on MCCB/ACB earth-leakage releases.',
  'cb.ef_pickup_a':          'Earth-fault (residual) pickup in primary amps for the integral shunt-trip element.\nTypical sensitive-earth-fault settings: tens to a few hundred amps, well below phase pickup.',
  'cb.ef_delay_s':           'Definite-time delay of the integral earth-fault trip (s). 0 = instantaneous.\nGrade against downstream earth-fault devices at the single-line-to-ground fault current.',

  // Fuse
  'cb.rated_voltage_kv': 'Rated voltage Ur. For MV equipment IEC 62271-1 requires Ur ≥ Um, the highest voltage of the system (IEC 60038: 12 kV for an 11 kV system, 24 kV for 22 kV, 36 kV for 33 kV) — enter the IEC rated value, not the system nominal. LV: Ue ≥ the system voltage.\nUsed by: Equipment Duty Check.',
  'cb.icw_ka': 'Rated short-time withstand current Icw (IEC 60947-2, category B breakers) and its time. With a short-time delay the breaker carries the fault for that delay: the duty check verifies I²·t_delay ≤ Icw²·t_cw. Blank = not checked (a warning says so).',
  'cb.icw_time_s': 'Time for which Icw is rated (IEC 60947-2 preferred 0.05, 0.1, 0.25, 0.5, 1 s). Default 1 s.',
  'cb.contact_parting_s': 'MV breaker contact-parting time (minimum relay time + minimum opening time). The fault study evaluates the breaking current Ib and its DC component at 0.1 s; a faster breaker parts earlier, so below 0.1 s the duty check uses the undecayed I″k and re-evaluates the DC component at this time (IEC 62271-100 §4.101). Blank = 0.1 s.',
  'fuse.breaking_capacity_ka': 'Default 50 kA — typical for gG fuse-links.\nSource: IEC 60269-1 — rated breaking capacity for HRC fuses.',
  'fuse.fuse_type':            'Default gG — general purpose fuse for overload and short-circuit protection.\nSource: IEC 60269-1:\n• gG: general purpose full-range\n• aM: motor circuit partial-range (short-circuit only).',

  // Relay
  'relay.associated_ct': 'Select the current transformer (CT) that feeds this relay.\nThe CT measurement location determines where the relay measures fault current.\nThe relay pickup should be set in primary amps (before CT ratio).',
  'relay.voltage_kv': 'Distance (21) relay: the voltage its zone reaches (primary ohms) are converted at.\nOnly used when the relay has no Measuring CT, Measuring PT or Trip CB on the diagram; otherwise the voltage where it measures is used.',
  'relay.idmt_max_multiple': 'Current multiple (× pickup) above which the inverse curve stops getting faster — the operate time is held at its value there.\nDefault 20 — IEC 60255-151 specifies IDMT accuracy between 2 and 20 × the setting, and most relays hold the 20× time above it. Check the relay manual (some use 30× or 40×).\n0 = no limit (pure curve equation).\nUsed by: TCC, coordination checks, arc-flash clearing time.',
  'relay.associated_pt': 'Select the potential transformer (PT) that feeds this relay\'s voltage measurement (distance, directional, or voltage elements).\nUsed by: Duty Check — a PT is only checked for burden/accuracy adequacy once a relay declares it here (a metering-only PT is not a protection duty concern).',
  'relay.trip_cb': 'Select the circuit breaker that this relay trips.\nWhen the relay operates, it sends a trip signal to this CB to isolate the fault.',
  'relay.pickup_a':  'Set in PRIMARY amps (line current before the CT), not secondary/relay-terminal amps.\nWith a phase CT linked this is the phase current; with a core-balance CT it is the net residual (earth-fault, 3I0) current through the window.\nEither way the panel shows the equivalent secondary current (pickup ÷ CT ratio) the relay actually sees.\nDefault 100A — adjust to match load current and CT ratio.\nSource: IEC 60255-151 — overcurrent relay pickup setting.',
  'relay.inst_pickup_a': 'Instantaneous (50) element pickup in PRIMARY amps (line current before the CT). 0 disables it.\nWith a measuring CT linked, the panel shows the equivalent secondary current (pickup ÷ CT ratio).\nSource: IEC 60255-151.',
  'relay.time_dial':  'Default TDS = 1.0 — middle of adjustment range.\nSource: IEC 60255-151 / IEEE C37.112 — time dial setting (0.05–10).',
  'relay.curve':      'Default IEC Standard Inverse curve.\nSource: IEC 60255-151 §5.5 — IDMT characteristics:\nt = TDS × 0.14 / (M^0.02 − 1)',
  'relay.z1_reach_ohm': 'Zone 1 forward reach in primary ohms.\nTypically set to 80-85% of protected line impedance for instantaneous tripping.\nUse "Grade Distance Zones" (TCC → Distance Grading) to compute this from the actual line/transformer impedance and the Z1 Margin % below, instead of entering it by hand.\nSource: IEEE C37.113 / IEC 60255-121.',
  'relay.z2_reach_ohm': 'Zone 2 forward reach in primary ohms.\nTypically set to the protected line + 50% of the shortest downstream line (overreaches into next section).\nOperates with a time delay (typically 0.3-0.5s).\nUse "Grade Distance Zones" to compute this and flag over/under-reach (including infeed effect at the remote bus).\nSource: IEEE C37.113.',
  'relay.z3_reach_ohm': 'Zone 3 forward reach in primary ohms.\nTypically set to 120% of (protected line + the longest downstream line), as backup.\nOperates with a longer time delay (typically 0.6-1.2s).\nUse "Grade Distance Zones" to compute this and flag over/under-reach.\nSource: IEEE C37.113.',
  'relay.dist_fault_detect': 'Arms the distance zones only on a real disturbance — measured current above 1.25x, or voltage below 0.9x, the pre-fault value. Without it a long Zone 3 whose mho circle covers the steady load impedance simply times out and trips the feeder on load with no fault present. Used by Transient Stability; leave on unless you are deliberately studying load encroachment.',
  'relay.dist_psb': 'Power-swing blocking (ANSI 68), used by Transient Stability. During a stable rotor swing the apparent impedance sweeps across the R-X plane and passes straight through the zones; without blocking the relay trips the line and turns a stable case into a reported instability. A fault puts the impedance inside a zone almost instantly, a swing takes far longer — the zone entry is timed against the crossing of an outer characteristic (1.5x the widest zone) and blocked if it was too slow.',
  'relay.psb_transit_s': 'Transit time that separates a fault from a power swing: if the apparent impedance takes longer than this to travel from the outer characteristic into a tripping zone, the entry is declared a swing and that zone is blocked until the impedance leaves it. 20-50 ms is typical practice.',
  'relay.z1_margin_pct': 'Zone 1 = this % of the protected line\'s computed impedance, used by "Grade Distance Zones" (TCC → Distance Grading). 80-85% is typical practice — under 100% so CT/VT errors and fault resistance can\'t make Zone 1 overreach past the remote bus into the next line\'s own Zone 1 (loss of selectivity).',
  'relay.z2_next_line_pct': 'Zone 2 = protected line + this % of the SHORTEST downstream line\'s computed impedance, used by "Grade Distance Zones". 50% is typical — reaching further risks overlapping the next line\'s own Zone 1.',
  'relay.z3_next_line_pct': 'Zone 3 = protected line + this % of the LONGEST downstream line\'s computed impedance (before the Z3 Margin below), used by "Grade Distance Zones". 100% (the full next line) is typical backup practice.',
  'relay.z3_margin_pct': 'Zone 3\'s computed reach (line + Z3 Next-Line % of the longest downstream line) is multiplied by this %, used by "Grade Distance Zones". 120% is typical — Zone 3 needs more margin than Zone 2 since its estimate accumulates error over a longer reach.',
  'relay.direction': 'Operating direction for directional overcurrent (67) relay.\nForward: operates for faults downstream (current flowing from source to load).\nReverse: operates for faults upstream (reverse power flow).\nSource: IEC 60255-151 §6 — directional overcurrent relays.',
  'relay.characteristic_angle_deg': 'Relay characteristic angle (RCA) — the angle of maximum sensitivity.\nDefault 45° — typical for MV distribution feeders.\nSource: IEC 60255-151 — RCA depends on line impedance angle:\n• Cables (low X/R): 30-45°\n• Overhead lines: 45-65°\n• Transmission: 60-75°.',
  'relay.mho_angle_deg': 'Maximum torque angle (MTA) of the mho characteristic.\nTypically 60-85 degrees depending on line impedance angle.\nSource: IEC 60255-121 §5.3.',

  // CT
  'ct.ct_type':        'Phase: a per-phase measurement/protection CT feeding an overcurrent element.\nCore balance (residual): a window/toroidal CT that encircles all phase conductors and measures the residual (zero-sequence) current directly — used for sensitive earth-fault protection.\nAssociate a core-balance CT with a 50N/51N relay, or with an MCCB/ACB earth-fault (shunt-trip) release.',
  'ct.ratio':          'Default 400/5 — standard 5A secondary CT.\nSource: IEC 61869-2 — standard CT secondary current: 1A or 5A.\nCore-balance CTs use low ratios for sensitive earth fault (e.g. 100/1, 50/1).',
  'ct.accuracy_class': 'Default 5P20 — protection class.\nSource: IEC 61869-2:\n• 5P20: 5% composite error at 20× rated current (on rated burden)\n• 5PR10: low-remanence protection class\n• PX / TPX / TPY / TPZ: enter the knee point voltage\n• C200 (IEEE C57.13): 200 V at the terminals at 20× rated current\n• Measuring classes (0.5, 0.2S, 0.5FS5) are flagged when they feed a relay.',
  'ct.burden_va':      'RATED burden — the burden the accuracy class is defined at.\nSource: IEC 61869-2 — standard rated burden values (2.5–30 VA).\nEnter what the CT actually drives under Connected Burden.',
  'ct.connected_burden_va': 'Burden the CT actually drives: relay input plus the lead loop (I²·R_lead; one-way leads for phase faults, the full loop for earth faults).\nLeave 0 to assume the rated burden.\nThe effective limit factor is ALF\' = ALF × (Rct + R_rated) / (Rct + R_connected) — long leads on a 5 A secondary can halve it.\nUsed by: TCC saturation, arc-flash clearing time, Duty Check CT adequacy.',
  'ct.rct_ohm':        'CT secondary winding resistance. Leave 0 for a typical value: 0.3 Ω for a 5 A secondary, 3 Ω for a 1 A secondary.\nSource: IEC 61869-2 — typical Rct: 0.1–0.5 Ω (5 A CTs), 1–5 Ω (1 A CTs).\nA higher Rct (or a connected burden above rated) means earlier saturation.',
  'ct.knee_point_v':   'Leave 0 to derive the saturation EMF from the accuracy class: the accuracy-limit EMF E_AL = ALF × I_rated × (Rct + R_rated burden) [IEC 61869-2].\nManual entry (e.g. a PX-class rated knee) overrides it; the knee sits below true saturation, so this is conservative.\nThe dc offset of a fault is evaluated in the time domain by the arc-flash clearing time, not by this value.',

  // PT
  'pt.ratio':          'Default 11000/110 — standard 110V secondary.\nSource: IEC 61869-3 — standard secondary voltage: 100V or 110V (÷√3 for a phase-to-earth winding, ÷3 for a residual winding).\nAccepted forms: 11000/110, 11kV/110V, 11000/√3/110/√3.\nUsed by: Duty Check — the rated primary must be within 80–120% of the voltage applied (the bus line voltage, or line/√3 for a phase-to-earth unit).',
  'pt.accuracy_class': 'Default 0.5 — metering grade accuracy.\nSource: IEC 61869-3 — accuracy classes: 0.1, 0.2, 0.5, 1.0, 3.0 (measuring); 3P, 6P (protective).\nEach class sets a ratio-error / phase-displacement limit pair, e.g. 0.5 = ±0.5% / ±20\'.\nA dual-class winding (e.g. 0.5/3P) is judged on its protective class when it feeds a relay.',
  'pt.burden_va':      'Rated burden (VA) — the rated output the PT was tested and accuracy-classed at.\nSource: IEC 61869-3 — burden range I: 1 / 2.5 / 5 / 10 VA at unity pf (class holds from 0 VA); range II: 10 / 25 / 50 / 100 VA at 0.8 pf (class holds from 25%).\nUsed by: Duty Check — compared against Connected Burden below.',
  'pt.connection':    'Phase-to-earth: an earthed-star VT (single-phase units, or a three-phase unit nameplated by the line voltage). Its windings see the healthy-phase voltage rise of an earth fault.\nPhase-to-phase: windings across the line voltage (e.g. open-delta V-V) — no rise.',
  'pt.voltage_factor': 'Rated voltage factor — the multiple of rated voltage the VT withstands, and for how long.\nSource: IEC 61869-3 Table 303:\n• 1.2 continuous — every VT; phase-to-phase connections\n• 1.5 for 30 s — phase-to-earth, effectively earthed system (earth fault factor ≤ 1.4)\n• 1.9 for 30 s — non-effectively earthed, with automatic earth-fault tripping\n• 1.9 for 8 h — isolated or resonant-earthed, no automatic tripping\nUsed by: Duty Check — compared with the earth fault factor at the bus (from the fault study). Not declared: the required factor is reported, and a non-effectively earthed bus warns.',
  'pt.connected_burden_va': 'Actual VA drawn by everything wired to this PT\'s secondary (relays + meters combined). Leave at 0 if unknown/not modelled — the burden adequacy check is skipped (legacy behaviour).\nSource: IEC 61869-3 — the declared accuracy class (ratio error / phase displacement) is only guaranteed up to 100% of rated burden, and from 25% for burden range II (10 VA and above); above 100% the PT is overburdened, below the floor the classification is unproven at that loading.\nUsed by: Duty Check — "PT Burden Adequacy" (only evaluated for a PT with an associated_pt relay).',

  // Induction Motor
  'motor_induction.efficiency':           'Default 93% — typical for IE3 200 kW motor.\nSource: IEC 60034-30-1 Table 2 — efficiency classes for induction motors.',
  'motor_induction.power_factor':         'Default PF = 0.85 — typical for medium induction motors.\nSource: IEC 60034-1 — rated power factor varies with size (0.80–0.92).',
  'motor_induction.locked_rotor_current': 'Default 6×FLC — typical locked rotor (starting) current.\nSource: IEC 60034-1 §9.7 — starting current:\n• Most motors: 5–8× FLC\n• High-efficiency: 6–7× FLC.',
  'motor_induction.starting_method': 'Starting method — reduces the current drawn from the supply during start (I ∝ V²):\n• DOL: full locked-rotor current\n• Star-Delta: ⅓ of DOL\n• Autotransformer (80% tap): 0.64×\n• Soft Starter: ≈0.5×\n• VFD: ≈ full-load current.',
  'motor_synchronous.starting_method': 'Starting method — reduces the current drawn from the supply during the asynchronous start (I ∝ V²):\n• DOL: full locked-rotor current\n• Star-Delta: ⅓ of DOL\n• Autotransformer (80% tap): 0.64×\n• Soft Starter: ≈0.5×\n• VFD: ≈ full-load current.',
  'motor_synchronous.locked_rotor_current': 'Default 5.5×FLC — synchronous motors start asynchronously through the amortisseur winding.\nSource: IEC 60034-1 — starting current typically 4–7× FLC.',
  'flicker_starts_per_hour': 'How often this motor starts repeatedly (a compressor, pump, or intermittent process drive) — 0 (default) means a once-off start, which does not cause flicker and is excluded from the screening. A repetitively-switched motor causes a periodic voltage-change "flicker" the human eye can perceive as lamp flutter; this rate is the r in the IEC 61000-3-3 severity estimate.\nUsed by: Voltage Flicker.',
  'generator.inertia_h_s': 'Inertia constant H (seconds) on the machine MVA base — the stored rotor kinetic energy at rated speed divided by the rating (H = ½Jω²/S). Sets how fast the rotor angle swings after a disturbance. Typical: diesel/gas gensets 1–3 s, hydro 2–4 s, large steam turbo-sets 4–9 s.\nUsed by: Transient Stability.',
  'generator.damping_pu': 'Damping coefficient D (p.u. torque per p.u. speed deviation) in the swing equation. Represents damper-winding and load damping. Leave 0 for a conservative (undamped) first-swing result; 1–3 is typical when included.\nUsed by: Transient Stability.',
  'generator.machine_model': 'Synchronous-machine dynamic model.\n• Classical — a constant voltage E′ behind X′d (the AVR, if on, varies |E′| directly). Fast and standard for first-swing studies.\n• Two-axis — d/q transient EMFs E′q and E′d decay via the open-circuit time constants T′do / T′qo and the AVR drives the field voltage E_fd, so field flux dynamics and the exciter lag are represented (equal transient reactances X′q = X′d). Needs Xd, Xq, T′do, T′qo.\nUsed by: Transient Stability.',
  'generator.xq': 'Synchronous q-axis reactance Xq (p.u. on the machine base) — used by the two-axis model for the E′d equation and the rotor-angle construction. Typical: round-rotor Xq ≈ Xd; salient-pole (diesel/hydro) Xq ≈ 0.5–0.7·Xd.\nUsed by: Transient Stability (two-axis).',
  "generator.tdo_p": "d-axis transient open-circuit time constant T'do — how fast the field flux (E′q) responds to the exciter. Typical 4–8 s.\nUsed by: Transient Stability (two-axis).",
  "generator.tqo_p": "q-axis transient open-circuit time constant T'qo — decay of the q-axis transient EMF E′d. Typical 0.5–1.5 s.\nUsed by: Transient Stability (two-axis).",
  'generator.subtransient_on': 'Layers sub-transient (d/q″) flux dynamics on top of the two-axis model: faster EMFs E″q/E″d relax toward the existing E′q/E′d states via T″do/T″qo, refining the first few cycles after a disturbance. Unlike the transient level, X″q generally differs from X″d (saliency) — the engine handles this with an in-step correction rather than assuming a round-rotor machine. Needs Xd″ (reuses the Fault-section Xd″), Xq″, T″do, T″qo.\nUsed by: Transient Stability (two-axis).',
  'generator.xq_pp': 'Sub-transient q-axis reactance Xq″ (p.u. on the machine base). Defaults to Xd″ if left unset (round-rotor fallback). Typical salient-pole machines: Xq″ ≈ 1.0–1.5×Xd″.\nUsed by: Transient Stability (sub-transient).',
  'generator.tdo_pp': 'd-axis sub-transient open-circuit time constant T″do — how fast E″q relaxes toward E′q (the first-cycle "damper winding" decay). Typical 0.02–0.05 s.\nUsed by: Transient Stability (sub-transient).',
  'generator.tqo_pp': 'q-axis sub-transient open-circuit time constant T″qo — decay of E″d toward E′d. Typical 0.02–0.05 s.\nUsed by: Transient Stability (sub-transient).',
  'generator.gov_mode': 'Turbine-governor control that restores frequency after a load change.\n• Isochronous — returns frequency to nominal (integral/reset control); use for a set holding island frequency.\n• Droop — settles at a small steady offset set by the droop %; the standard scheme for paralleled sets sharing load.\n• None — mechanical power stays fixed (classical constant-Pm model); an islanded frequency then drifts and does not recover.\nUsed by: Transient Stability.',
  'generator.gov_droop_pct': 'Governor speed droop R (% speed change from no-load to full-load). Sets the primary frequency-response gain and how paralleled sets share a load change. Typical 3–5% (default 4%).\nUsed by: Transient Stability.',
  'generator.gov_time_const_s': 'Combined governor + turbine time constant Tg (first-order lag from a speed error to a change in mechanical power). Typical diesel/gas sets 0.3–1 s (default 0.5 s).\nUsed by: Transient Stability.',
  'generator.gov_reset_time_s': 'Isochronous reset (secondary/integral) time Tr — how quickly frequency is driven back to nominal after the primary response. Larger = slower, smoother recovery. Typical 3–8 s (default 5 s). Only used in isochronous mode.\nUsed by: Transient Stability.',
  'generator.avr_mode': 'Automatic Voltage Regulator / exciter. On — the field EMF is varied to hold the terminal voltage at its pre-fault value, so bus voltage recovers after a fault or load change (and boosts synchronising torque, improving first-swing stability). Off — the internal EMF E′ stays fixed (classical constant-voltage-behind-X′d model).\nUsed by: Transient Stability.',
  'generator.avr_gain': 'AVR steady-state gain Ka (p.u. field EMF per p.u. terminal-voltage error). Higher = tighter voltage regulation and stronger transient support, but too high can cause voltage/rotor oscillation. Typical 20–200 (default 25).\nUsed by: Transient Stability.',
  'generator.avr_time_const_s': 'Combined AVR + exciter time constant Ta (first-order lag from a voltage error to a change in field EMF). Smaller = faster voltage response. Typical 0.02–0.5 s (default 0.2 s).\nUsed by: Transient Stability.',
  'generator.gov_model': 'Turbine-dynamics shape (independent of the Governor mode above, which controls droop vs isochronous reset).\n• First order — the single Governor Time Const lag above (default, byte-identical to legacy studies).\n• DEGOV1 — diesel: actuator lag then a transport dead-time (delayed onset), the electronic-diesel-governor signature.\n• GAST — gas turbine: fuel-valve lag then a turbine lag, fuel capped by a simplified limit.\n• TGOV1 — steam: governor lag then a reheat lead-lag.\n• HYGOV — hydro: a temporary-droop dashpot feeding a gate/water-column model — shows the classic "power dips before it rises" water-hammer response.\nStandard-SHAPED reduced-order models for qualitative OEM step-response character, not certified vendor parameter sets.\nUsed by: Transient Stability.',
  'generator.degov_td_s': 'DEGOV1 transport dead-time TD — the combustion/actuation delay before a fuel-valve change reaches the crankshaft. Typical 0.05–0.15 s (default 0.1 s); much beyond that starts to erode the isochronous loop\'s phase margin (a real delay-vs-integral-control trade-off).\nUsed by: Transient Stability (DEGOV1).',
  'generator.gast_t1_s': 'GAST fuel-valve actuator lag T1. Typical 0.2–0.6 s (default 0.4 s).\nUsed by: Transient Stability (GAST).',
  'generator.gast_t2_s': 'GAST turbine (combustion-to-power) lag T2. Typical 0.05–0.3 s (default 0.1 s).\nUsed by: Transient Stability (GAST).',
  'generator.gast_fuel_limit_pu': 'GAST fuel/temperature limit — a simplified constant cap on fuel command standing in for the full temperature-control loop. Default 1.15 p.u.\nUsed by: Transient Stability (GAST).',
  'generator.tgov1_t1_s': 'TGOV1 governor (steam-valve) lag T1. Typical 0.2–0.8 s (default 0.5 s).\nUsed by: Transient Stability (TGOV1).',
  'generator.tgov1_t2_s': 'TGOV1 reheat lead time T2. Typical 1–4 s (default 2.5 s).\nUsed by: Transient Stability (TGOV1).',
  'generator.tgov1_t3_s': 'TGOV1 reheat lag time T3. Typical 5–10 s (default 7 s).\nUsed by: Transient Stability (TGOV1).',
  'generator.hygov_tw_s': 'HYGOV water starting time Tw — the penstock inertia that produces the non-minimum-phase "power dips before it rises" hydro response. Typical 0.5–2 s (default 1 s).\nUsed by: Transient Stability (HYGOV).',
  'generator.hygov_gate_tg_s': 'HYGOV gate-servo time constant — deliberately its own (slower) constant, not the Governor Time Const above: a real hydro gate servo moves a large mechanical gate and is inherently much slower than an electronic diesel/gas actuator. Needs to stay well above Water Starting Time Tw for the loop to stay damped (default 1.5 s vs. Tw = 1 s) — too fast a gate chases the water hammer\'s initial wrong-direction dip and can ring.\nUsed by: Transient Stability (HYGOV).',
  'generator.hygov_rt_pct': 'HYGOV temporary droop Rt (%) — a dashpot feedback around the gate servo that damps the water-hammer interaction (a non-minimum-phase plant under integral/isochronous control is a textbook hard-to-damp combination; this is the classical remedy). Washes out at steady state, so it does not add a steady-state droop offset. Default 40%; isochronous HYGOV on a small/fast island is a genuinely sensitive tuning problem even so — droop mode and/or site-specific tuning is the practical answer, mirroring real hydro-governor practice.\nUsed by: Transient Stability (HYGOV).',
  'generator.hygov_dashpot_tr_s': 'HYGOV dashpot reset (washout) time. Default 6 s.\nUsed by: Transient Stability (HYGOV).',
  'generator.exc_model': 'Exciter error-path shape feeding the field (independent of the AVR Gain/Time Const above, which stay the outer gain/lag for First order and SEXS).\n• First order — the AVR Gain/Time Const lag above (default, byte-identical to legacy studies).\n• SEXS — measured terminal voltage filtered by a lead-lag before the same Ka/Ta lag.\n• ST1 — fast potential-source static exciter: Vt measurement lag, error lead-lag, then its own (typically faster) output lag.\n• AC — adds self-excitation and a core-saturation term that softens the ceiling (vs. the hard field-ceiling clip alone), plus a rate-feedback stabilising loop.\nUsed by: Transient Stability.',
  'generator.sexs_tb_s': 'SEXS terminal-voltage filter lag Tb. Typical 5–15 s (default 10 s).\nUsed by: Transient Stability (SEXS).',
  'generator.sexs_tc_s': 'SEXS terminal-voltage filter lead Tc. Typical 0.5–2 s (default 1 s).\nUsed by: Transient Stability (SEXS).',
  'generator.st1_tr_s': 'ST1 terminal-voltage measurement lag Tr. Typical 0.01–0.05 s (default 0.02 s).\nUsed by: Transient Stability (ST1).',
  'generator.st1_tb_s': 'ST1 error-path lag Tb (lead-lag pair with Tc). Default 1 s (≈ pass-through) unless tuned.\nUsed by: Transient Stability (ST1).',
  'generator.st1_tc_s': 'ST1 error-path lead Tc (lead-lag pair with Tb). Default 1 s (≈ pass-through) unless tuned.\nUsed by: Transient Stability (ST1).',
  'generator.st1_ta_s': 'ST1 output lag Ta — ST1\'s own (typically much faster) final lag, distinct from the outer AVR Time Const. Typical 0.01–0.05 s (default 0.02 s).\nUsed by: Transient Stability (ST1).',
  'generator.ac_tr_s': 'AC terminal-voltage measurement lag Tr. Typical 0.01–0.05 s (default 0.02 s).\nUsed by: Transient Stability (AC).',
  'generator.ac_ta_s': 'AC output lag Ta — the exciter field-voltage build-up time. Typical 0.1–0.5 s (default 0.2 s).\nUsed by: Transient Stability (AC).',
  'generator.ac_ke': 'AC self-excitation constant Ke. Default 1.0.\nUsed by: Transient Stability (AC).',
  'generator.ac_sat_a': 'AC core-saturation coefficient A in SE(Efd)=A·exp(B·|Efd|) — softens the field ceiling instead of relying on the hard clip alone. Default 0.05 (≈0 near rated field, growing past ~1.5×).\nUsed by: Transient Stability (AC).',
  'generator.ac_sat_b': 'AC core-saturation coefficient B in SE(Efd)=A·exp(B·|Efd|). Default 0.8.\nUsed by: Transient Stability (AC).',
  'generator.ac_kf': 'AC rate-feedback gain Kf — a minor stabilising loop on the field voltage. Default 0.03.\nUsed by: Transient Stability (AC).',
  'generator.ac_tf': 'AC rate-feedback washout time Tf. Default 1 s.\nUsed by: Transient Stability (AC).',
  'generator.pss_on': 'Power System Stabiliser — a washout + two lead-lag stages on speed deviation (IEEE PSS1A shape), summed into the active exciter\'s voltage-error input. The engine\'s only oscillation-damping capability: a lightly-damped swing rings noticeably less with the PSS on. Requires the AVR to be on.\nUsed by: Transient Stability.',
  'generator.pss_kstab': 'PSS gain Kstab. Typical 5–20 (default 10) — too high can destabilise rather than damp.\nUsed by: Transient Stability (PSS).',
  'generator.pss_tw_s': 'PSS washout time Tw — blocks the PSS from responding to steady-state speed offsets (e.g. droop), passing only the swing. Typical 5–15 s (default 10 s).\nUsed by: Transient Stability (PSS).',
  'generator.pss_t1_s': 'PSS first lead-lag stage lead time T1. Default 0.2 s — a mild (2:1) lead; a much larger T1/T2 ratio compounded over both stages can overshoot into destabilising phase territory for a typical local electromechanical mode (~1 Hz), so tune cautiously.\nUsed by: Transient Stability (PSS).',
  'generator.pss_t2_s': 'PSS first lead-lag stage lag time T2. Default 0.1 s.\nUsed by: Transient Stability (PSS).',
  'generator.pss_t3_s': 'PSS second lead-lag stage lead time T3. Default 0.2 s.\nUsed by: Transient Stability (PSS).',
  'generator.pss_t4_s': 'PSS second lead-lag stage lag time T4. Default 0.1 s.\nUsed by: Transient Stability (PSS).',
  'generator.pss_vs_limit_pu': 'PSS output clamp Vs_limit (p.u.) — bounds how much the stabiliser can perturb the exciter reference. Default 0.1 p.u.\nUsed by: Transient Stability (PSS).',
  'motor_induction.dyn_role': 'How this motor appears in the shared-timeline Dynamic Motor Starting study:\n• Starts (staged) — cold-starts at its Start Time; its inrush sags every other energised motor.\n• Already running — a steady background load at its demand factor (present in the pre-start voltage and drawing running current throughout), not simulated as a start.',
  'motor_synchronous.dyn_role': 'How this motor appears in the shared-timeline Dynamic Motor Starting study:\n• Starts (staged) — cold-starts at its Start Time; its inrush sags every other energised motor.\n• Already running — a steady background load, not simulated as a start.',
  'motor_induction.start_time_s': 'When this motor energises on the shared simulation timeline (0 = at the start). Stagger start times to sequence a motor group and see how each start sags the buses the others sit on. Ignored when the Sequence Role is “Already running”.',
  'motor_synchronous.start_time_s': 'When this motor energises on the shared simulation timeline (0 = at the start). Stagger start times to sequence a motor group. Ignored when the Sequence Role is “Already running”.',
  'motor_induction.rated_speed_rpm': 'Nameplate full-load speed. Sets the rated slip s = 1 − n/n_sync used to fit the rotor circuit (1480 rpm ⇒ s = 1.33% on a 50 Hz 4-pole machine).\nUsed by: Dynamic Motor Starting.',
  'motor_induction.poles': 'Number of poles (2, 4, 6, …). When set, the breaking-current q-factor uses the IEC 60909-0 §9.1.2 argument m = rated MW per pole pair; when 0/unset the I″kM/I_rM current ratio is used as a proxy (conservative — overstates the motor Ib contribution).\nUsed by: Fault Analysis (Ib).',
  'motor_induction.accel_time_s': 'Estimated acceleration (run-up) time for the TCC starting-current overlay — the inrush segment is drawn at LRC×FLC×(starter factor) up to this time, then steps to FLC. Use the Dynamic Motor Starting study\'s accel time when known.\nUsed by: TCC motor-start overlay (relay-vs-start coordination).',
  'motor_synchronous.accel_time_s': 'Estimated acceleration (run-up) time for the TCC starting-current overlay — the inrush segment is drawn at the starting current up to this time, then steps to FLC.\nUsed by: TCC motor-start overlay (relay-vs-start coordination).',
  'cb.circuit_type': 'Circuit class for the SANS 10142-1 / IEC 60364-4-41 disconnection-time limit:\n• Final — socket outlets: Table 41.1 time (0.4 s at 230 V) up to In ≤ 63 A (§411.3.2.2)\n• Final — fixed equipment: Table 41.1 time up to In ≤ 32 A\n• Distribution / sub-main: 5 s (§411.3.2.3)\n• Auto: assumed FINAL circuit up to 63 A (conservative), 5 s above.\nUsed by: Compliance (earth-fault disconnection).',
  'fuse.circuit_type': 'Circuit class for the SANS 10142-1 / IEC 60364-4-41 disconnection-time limit:\n• Final — socket outlets: Table 41.1 time (0.4 s at 230 V) up to In ≤ 63 A (§411.3.2.2)\n• Final — fixed equipment: Table 41.1 time up to In ≤ 32 A\n• Distribution / sub-main: 5 s (§411.3.2.3)\n• Auto: assumed FINAL circuit up to 63 A (conservative), 5 s above.\nUsed by: Compliance (earth-fault disconnection).',
  'transformer.z0_z1_ratio': 'Zero-sequence to positive-sequence impedance ratio Z₀T/Z₁T from the datasheet/test report. Typical Dyn three-limb core-type units measure ≈ 0.85; five-limb/shell/bank ≈ 1.0. 0/unset = Z₀T = Z₁T (legacy screening convention).\nUsed by: Fault Analysis (SLG/LLG).',
  'motor_induction.locked_rotor_torque_pct': 'Locked-rotor (starting) torque as % of full-load torque.\nSource: IEC 60034-12 design N: typically 70–190% depending on rating; 150% is a common medium-motor value.\nUsed with LRC to fit the deep-bar rotor model.',
  'motor_induction.motor_j_kgm2': 'Rotor moment of inertia from the motor datasheet (J = GD²/4).\nLeave 0 to auto-estimate from the rating (H ≈ 0.12·P_kW^0.15 s) — the result then carries a warning.',
  'motor_induction.load_j_kgm2': 'Driven-load moment of inertia referred to the motor shaft.\nFans/large blowers: often 3–10× motor J. Pumps: ≈0.2–1× motor J. Direct-coupled loads only — refer through the gearbox ratio² if geared.',
  'motor_induction.load_torque_model': 'Load torque vs speed characteristic:\n• Quadratic — centrifugal fans/pumps, T ∝ n²\n• Linear — mixers, calenders\n• Constant — conveyors, compressors, hoists (hardest to start).',
  'motor_induction.load_torque_pct': 'Load torque at rated speed as % of motor full-load torque. 90% is a typical pump/fan sizing margin; 100% = fully loaded shaft.',
  'motor_induction.load_breakaway_pct': 'Static friction (breakaway) torque at standstill, % of the rated-speed load torque. Typical 5–20% for fans/pumps. Ignored for the constant-torque model (already 100% at standstill).',
  'motor_induction.transition_speed_pct': 'Speed (% of synchronous) at which a star-delta or autotransformer starter changes over to full voltage. Typical timers are set to fire near 75–85% speed.',
  'motor_induction.ss_current_limit_xflc': 'Soft starter current limit (×FLC). The starter holds this by reducing voltage — check the motor still develops enough torque to accelerate (T ∝ V²). Typical 2.5–4×.',
  'motor_induction.ss_ramp_s': 'Soft starter voltage ramp time from initial voltage to full voltage (if the current limit permits). Typical 5–30 s.',
  'motor_induction.ss_initial_v_pct': 'Soft starter initial (pedestal) voltage, % of supply. Typical 30–40% — must exceed the breakaway torque requirement (T ∝ V²).',
  'motor_induction.stall_time_hot_s': 'Permissible locked-rotor (stall) time from hot, from the motor thermal-limit curve.\nThe study integrates I²t over the start and reports the % of this withstand consumed.\nTypical 10–20 s.',
  'motor_induction.sim_t_max_s': 'Simulation window. Starts not completed within this time are flagged. High-inertia drives (large fans) may need 60–120 s.',
  'motor_synchronous.rated_speed_rpm': 'Synchronous speed (the machine runs at n_sync). The damper-cage start is modelled like an induction machine with an assumed 5% rated-point slip; pull-in by excitation is assumed at 95% speed.\nUsed by: Dynamic Motor Starting.',
  'motor_synchronous.locked_rotor_torque_pct': 'Amortisseur (damper) winding starting torque as % of rated torque.\nTypical 100–140% depending on damper design; check the machine data sheet.',
  'motor_synchronous.motor_j_kgm2': 'Rotor moment of inertia from the machine datasheet (J = GD²/4).\nLeave 0 to auto-estimate from the rating — the result then carries a warning.',
  'motor_synchronous.load_j_kgm2': 'Driven-load moment of inertia referred to the motor shaft. Refer through the gearbox ratio² if geared.',
  'motor_synchronous.load_torque_model': 'Load torque vs speed characteristic:\n• Quadratic — centrifugal fans/pumps, T ∝ n²\n• Linear — mixers\n• Constant — compressors, conveyors (hardest to start).',
  'motor_synchronous.load_torque_pct': 'Load torque at rated speed as % of rated torque. The damper cage must accelerate the load to ≥95% speed for excitation pull-in.',
  'motor_synchronous.load_breakaway_pct': 'Static friction (breakaway) torque at standstill, % of the rated-speed load torque. Ignored for the constant-torque model.',
  'motor_synchronous.transition_speed_pct': 'Speed (% of synchronous) at which a star-delta or autotransformer starter changes over to full voltage.',
  'motor_synchronous.ss_current_limit_xflc': 'Soft starter current limit (×FLC). Held by voltage reduction — torque falls with V².',
  'motor_synchronous.ss_ramp_s': 'Soft starter voltage ramp time from initial voltage to full voltage.',
  'motor_synchronous.ss_initial_v_pct': 'Soft starter initial (pedestal) voltage, % of supply.',
  'motor_synchronous.stall_time_hot_s': 'Permissible stall time from hot (damper thermal limit). The study integrates I²t over the start against this withstand.',
  'motor_synchronous.sim_t_max_s': 'Simulation window. Starts not reaching pull-in speed within this time are flagged.',
  'motor_induction.x_pp':                 'Sub-transient reactance X″ for fault contribution. Leave blank to derive it from the LRC field per IEC 60909-0 §3.8.2: |Z| = 1/LRC, X = |Z|/√(1+(R/X)²) (LRC 6 → ≈ 0.155 p.u. at X/R 2.4). Enter a datasheet value to override.\nUsed by: Short Circuit (IEC & ANSI), Harmonics, Unbalanced Load Flow.',

  // Synchronous Motor
  'generator.trip_of_hz': 'Over-frequency protection: the generator trips if its frequency stays above this for the trip delay (0 = disabled). Typical 51–52 Hz on a 50 Hz system.\nUsed by: Transient Stability.',
  'generator.trip_uf_hz': 'Under-frequency protection: the generator trips if its frequency stays below this for the trip delay (0 = disabled). Typical 47–48 Hz.\nUsed by: Transient Stability.',
  'generator.trip_uv_pu': 'Under-voltage protection: the generator trips if its terminal voltage stays below this for the trip delay (0 = disabled). Typical 0.7–0.8 p.u.\nUsed by: Transient Stability.',
  'generator.trip_rocof_hzs': 'ROCOF (df/dt, ANSI 81R) protection: the generator trips if its island\'s rate of change of frequency, measured over a ~0.1 s window, stays above this for the trip delay (0 = disabled). Typical anti-islanding settings 0.5–1.0 Hz/s.\nUsed by: Transient Stability.',
  'generator.trip_oos_deg': 'Out-of-step / loss-of-synchronism protection (ANSI 78): the generator trips if its rotor angle relative to its island\'s centre of inertia exceeds this for the trip delay (0 = disabled). A separate, opt-in PROTECTIVE trip — distinct from the engine\'s global first-swing stability verdict, which never removes anything from the network. Typical 90–120°.\nUsed by: Transient Stability.',
  'generator.trip_vhz_pu': 'Over-excitation / volts-per-hertz protection (ANSI 24): the generator trips if its terminal V/Hz ratio (per-unit voltage ÷ per-unit frequency) stays above this for the trip delay (0 = disabled). Guards against core saturation on load rejection / over-excitation. Typical continuous limit ≈1.05, short-time up to ≈1.18–1.25 p.u.\nUsed by: Transient Stability.',
  'generator.trip_delay_s': 'Definite-time delay a frequency/voltage/ROCOF/out-of-step/V-Hz violation must persist before the generator trips. Typical 0.1–0.5 s (default 0.2 s).\nUsed by: Transient Stability.',
  'static_load.uf_shed_hz': 'Under-frequency load shedding (UFLS): this load is disconnected when its island frequency stays below this threshold for the UFLS delay (0 = firm, never shed). Stage the site by giving successive load blocks 49.0 / 48.5 / 48.0 Hz.\nUsed by: Transient Stability.',
  'static_load.uf_shed_delay_s': 'Relay delay a UFLS under-frequency condition must persist before this load is shed. Typical 0.1–0.3 s (default 0.2 s).\nUsed by: Transient Stability.',
  'static_load.uv_trip_pu': 'Under-voltage trip: the load is disconnected if its bus voltage stays below this for the trip delay (0 = disabled). Typical 0.5–0.7 p.u.\nUsed by: Transient Stability.',
  'static_load.uv_trip_delay_s': 'Delay an under-voltage condition must persist before the load trips (default 0.2 s).\nUsed by: Transient Stability.',
  'motor_induction.uv_trip_pu': 'Contactor drop-out / under-voltage trip: the motor is disconnected if its terminal voltage stays below this for the trip delay (0 = disabled). Contactors typically drop out around 0.5–0.7 p.u.\nUsed by: Transient Stability.',
  'motor_induction.uv_trip_delay_s': 'Delay an under-voltage condition must persist before the motor trips (default 0.2 s; contactor drop-out is fast, ~0.05–0.2 s).\nUsed by: Transient Stability.',
  'static_load.load_type': 'Voltage dependence of the load in Transient Stability (load flow / fault use the rated draw).\n• Constant power — draws the same kW/kvar as voltage varies (current rises as V falls); the most onerous, can drive voltage collapse.\n• Constant current — magnitude holds, power falls with voltage.\n• Constant impedance — a fixed admittance; power falls with V² (the classical model, most benign).\nUsed by: Transient Stability.',
  'motor_induction.ts_dynamic': 'Transient-stability motor model.\n• On — a single-cage dynamic model: the motor slows on a voltage dip, drawing more current and possibly stalling (fitted from the nameplate LRC/LRT, speed and inertia; the load-torque curve shape and breakaway come from the fields below, its size is set so the motor starts at exactly the load-flow operating point, demand factor included).\n• Off — the motor is frozen as a constant-impedance load at its pre-fault operating point (the classical model).\nUsed by: Transient Stability.',
  'motor_synchronous.xd_pp': 'Default Xd″ = 0.15 p.u. — sub-transient reactance.\nSource: IEC 60034-4 Table 5 — synchronous motor Xd″ range 0.10–0.25 p.u.',
  'motor_synchronous.xd_p':  'Default Xd′ = 0.25 p.u. — transient reactance.\nSource: IEC 60034-4 Table 5 — synchronous motor Xd′ range 0.15–0.35 p.u.',
  'motor_synchronous.power_factor': 'Default PF = 0.9 leading — synchronous motors often operate at leading PF.\nSource: IEC 60034-1 — rated at unity or leading PF.',
  'motor_induction.locked_rotor_pf': 'Power factor of the locked-rotor (starting) current. 0 = derived from the nameplate fit (LRC, LRT, speed) that Dynamic Motor Starting uses; enter the datasheet value if you have it. Typical: 0.4–0.5 small LV motors, 0.15–0.25 large MV motors.\nUsed by: Motor Starting (the locked rotor is modelled as this constant impedance).',
  'motor_synchronous.locked_rotor_pf': 'Power factor of the starting (damper-cage) current. 0 = derived from the nameplate fit; enter the datasheet value if you have it.\nUsed by: Motor Starting.',
  'motor_synchronous.pf_mode': 'Whether the motor runs over-excited (Leading — it SUPPLIES reactive power, the usual rating and the reason to fit one for power-factor correction) or under-excited (Lagging — it absorbs vars like an induction motor).\nMotors saved before this setting existed are treated as Lagging, with a load-flow warning.\nUsed by: Load Flow and every study built on it, Unbalanced Load Flow, Backup Autonomy.',

  // Static Load
  'static_load.power_factor': 'Default PF = 0.85 lagging — typical mixed commercial/industrial load.\nSource: General practice — power factor range 0.7–0.95 depending on load type.',
  'static_load.demand_factor': 'Demand factor (0–1): ratio of this load\'s maximum demand to its installed rating.\nNo IEC standard tabulates these. SANS 10142-1 Annex C examples: residential lighting, heating, cooking and socket outlets 0.5; water heaters and motors 1.0; lifts 1 / 0.75 / 0.6 for 1 / 2 / 3+.\nThe Load Diversity study applies the IEC 61439 coincidence factor Ks per board on top.',
  'static_load.motor_fraction': 'Rotating share of this lumped load (0–1). When > 0 that fraction back-feeds short circuits as an induction-motor equivalent per IEC 60909-0 §13, instead of contributing nothing.\n0 = pure static load (default, unchanged). Typical mixed MCC 0.4–0.7.',
  'static_load.motor_lrc_ratio': 'Locked-rotor current ratio (LRC = I_start / I_FLC) of the motor fraction. Sets the sub-transient reactance X″ ≈ 1/LRC.\nSource: IEC 60909-0 §13. Typical DOL induction motors 5–7 (default 6).',
  'distribution_board.motor_fraction': 'Rotating share of the board load (0–1) that back-feeds short circuits as an induction-motor equivalent per IEC 60909-0 §13.\n0 = treat as pure static load (default).',
  'distribution_board.motor_lrc_ratio': 'Locked-rotor current ratio (I_start / I_FLC) of the board motor fraction; sets X″ ≈ 1/LRC per IEC 60909-0 §13. Typical 5–7 (default 6).',

  // Arc flash equipment class (IEEE 1584 Table 1/4)
  'bus.arc_flash_method': 'Which IEEE 1584 edition computes this bus\'s arc flash results. 2018 (current edition) adds electrode-configuration-specific coefficients, an equipment-enclosure-size correction, and a voltage-dependent reduced-arcing-current factor. 2002 is kept for byte-identical reproduction of older studies/labels.',
  'bus.equipment_class': 'Selects the IEEE 1584 conductor gap (and, for the 2018 method, typical enclosure size).\n"auto" infers from voltage (LV = MCC/panel 25 mm). Choose lv_switchgear (32 mm) to model LV switchgear, mv_switchgear_5kv (104 mm) / 15kv (153 mm) for MV, or open_air.\nSource: IEEE 1584 Table 1/4.',
  'bus.conductor_gap_mm': 'Explicit conductor gap override in mm (0 = use the equipment class / voltage default).\nSource: IEEE 1584 §5 / Table 1.',
  'bus.enclosure_size_mm': 'Enclosure width in mm, IEEE 1584-2018 enclosure-size correction (0 = auto from equipment class). Unused by the 2002 method.',
  'bus.enclosure_height_mm': 'Enclosure height in mm, IEEE 1584-2018 enclosure-size correction (0 = auto from equipment class). Unused by the 2002 method.',
  'bus.enclosure_depth_mm': 'Enclosure depth in mm — ≤ 203.2 mm (8 in) on a <600 V box qualifies for the 2018 "shallow" enclosure correction (0 = auto from equipment class). Unused by the 2002 method.',

  // Cable sizing — fault-withstand basis & standalone inputs
  'cable.adiabatic_basis': 'Fault-withstand current basis.\nThermal-equiv. Iₜₕ = Ik″·√(m+n) per IEC 60909-0 §12 (default, conservative — includes the DC component).\nBare Isc uses Ik″ directly, matching the simpler adiabatic hand-calc in many design guides.',
  'cable.standalone_current_a': 'Hand-entered design (load) current for a standalone sizing check, in A. 0 = take the current from the network load flow.\nUse when checking a cable without building/solving the full network.',
  'cable.standalone_isc_ka': 'Hand-entered prospective short-circuit current for the fault-withstand check, in kA. 0 = take Ik″ from the fault study.',
  'cable.standalone_clearing_s': 'Hand-entered protective-device clearing time for the fault-withstand check, in s. 0 = estimate from the upstream breaker.',

  // Motor demand factors
  'motor_induction.demand_factor': 'Demand factor (0–1): ratio of maximum demand to installed rating (input power kW/η).\nNo IEC standard tabulates these; SANS 10142-1 Annex C uses 1.0 for motors. Typical practice for a motor group: 0.75 per motor.\nThe Load Diversity study applies the IEC 61439 coincidence factor Ks per board on top.',

  // Grounding (IEEE 80)
  'bus.earth_grid_id': 'Use a project earth grid (any shape — diagonals, uneven spacing, L-shape, fences). The grid\'s soil, conductor and limit basis replace this bus\'s own grid fields; fault duration, clearing time and split factor stay per bus.',
  'bus.design_earth_fault_ka': 'Earth-fault current to design the grid for, instead of the fault study\'s I″k1 — enter I_C or I_RES for isolated or resonant-earthed systems (EN 50522 Table 1). Blank = from the fault study.',
  'bus.soil_type': 'Preset soil class — fills Soil Resistivity with a representative IEEE 80 §12.2 value:\n• Wet clay ≈ 50\n• Moist soil ≈ 100\n• Sandy clay ≈ 150\n• Gravel/sand ≈ 1000\n• Rock ≈ 3000 Ω·m\nPick "Custom" to enter your own (e.g. from a Wenner four-pin measurement). Selecting a type overwrites the resistivity; you can still edit it afterwards.',
  'bus.soil_resistivity': 'Soil resistivity in Ω·m.\nSource: IEEE 80 §12.2 — typical values:\n• Wet clay: 20–100\n• Sandy clay: 50–200\n• Gravel/sand: 200–3000\n• Rock: 1000–10000',
  'bus.crushed_rock_resistivity': 'Surface layer (crushed rock) resistivity ρ_s in Ω·m.\nA high-resistivity surface layer raises the tolerable touch/step voltages.\nSource: IEEE 80 §7.4 — typical crushed rock: 2000–5000 Ω·m (dry higher).',
  'bus.crushed_rock_depth': 'Thickness of the surface (crushed rock) layer in metres.\nSource: IEEE 80 §7.4 — typically 0.10–0.15 m.',
  'bus.two_layer_soil': 'Model the NATIVE soil as two layers (upper ρ₁/thickness h₁ over a semi-infinite lower ρ₂) instead of uniform — distinct from the crushed-rock surface layer above. When "on", the grid is solved numerically (method of moments) in the two-layer soil and in uniform ρ₁, and the IEEE 80 grid resistance, mesh (touch) and step voltages are scaled by the ratios — rock below raises all three, a water table lowers them. Off (default) reproduces the uniform-soil result exactly. Use the Wenner Test Interpreter (Analyse menu › Earthing & lightning) to derive ρ₁/ρ₂/h₁ from field four-pin readings.\nSource: IEEE 80 §13.4 (layered soil — computer analysis).',
  'bus.soil_resistivity_lower': 'Lower-layer resistivity ρ₂ in Ω·m (below the ρ₁/h₁ interface). ρ₂ > ρ₁ (e.g. rock under topsoil) raises grid resistance, GPR and the mesh/step voltages; ρ₂ < ρ₁ (e.g. a water table) lowers them.\nSource: IEEE 80 §13.4.',
  'bus.upper_layer_thickness': 'Thickness h₁ of the upper (ρ₁) soil layer, in metres, measured from the ground surface. A thin h₁ relative to the grid size pulls the result toward ρ₂; a thick h₁ recovers the uniform-soil (ρ₁-only) result.\nSource: IEEE 80 §13.4.',
  'bus.grid_joint_type': 'How the grid conductors are joined — sets the maximum temperature T_m for the Onderdonk conductor size.\n• Exothermic (welded): the conductor\'s fusing point (Cu 1083–1084 °C)\n• Brazed: 450 °C\n• Pressure-type connector: 350 °C\n• Bolted: 250 °C\nA mechanical joint needs a larger conductor (hard-drawn Cu: 67 % more area bolted than welded).\nSource: IEEE 80 §11.3.1.1.',
  'bus.current_split_factor': 'Current division (split) factor S_f: the share of the remote earth-fault current that flows into this grid rather than back through overhead earth wires, cable sheaths or other electrodes. 1.0 (default) is the conservative assumption. The part of the fault current sourced by a transformer or generator neutral at this bus is left out automatically — it returns through the grid conductors, not the soil. The grid conductor is always sized for the full fault current.\nSource: IEEE 80 §15.1, §15.9.',
  'bus.grid_length': 'Grounding grid length in metres.\nSource: IEEE 80 — grid dimensions define the protected area.',
  'bus.grid_width': 'Grounding grid width in metres.',
  'bus.grid_depth': 'Burial depth of grid conductors (typically 0.3–1.0 m).\nSource: IEEE 80 §14.3.',
  'bus.num_conductors_x': 'Number of parallel conductors in X direction.\nMore conductors reduce mesh voltage.',
  'bus.num_conductors_y': 'Number of parallel conductors in Y direction.',
  'bus.conductor_material': 'Grid conductor material — sets the Onderdonk/IEEE 80 Table 1 thermal constants used for minimum conductor sizing.\nCopper (hard-drawn) is the usual default; galvanized steel needs a much larger section for the same fault.',
  'bus.conductor_area_mm2': 'Grid conductor size in mm² (bare copper or steel, e.g. 50, 70, 95, 120 mm²).\nThe study checks it against the minimum size the fault current needs (IEEE 80 §11.3 Onderdonk) and uses its solid-equivalent diameter √(4A/π) for the grid geometry.',
  'bus.num_ground_rods': 'Number of vertical ground rods.\nSource: IEEE 80 §14.4 — rods help reduce grid resistance.',
  'bus.rod_length_preset': 'Common rod-length picker (2.4 m ≈ 8 ft, 3.0 m, 6.0 m) — fills Rod Length.\nPick "Custom" to keep a non-standard length entered below.',
  'bus.ground_rod_length': 'Length of each ground rod (typically 3 m).\nSource: IEEE 80 §14.4.',
  'bus.fault_duration': 'Shock duration t_s in seconds — the time body current flows.\nSource: IEEE 80 §8.2 — sets the tolerable touch/step voltages (∝ 1/√t_s).\nTypical: 0.15–1.0 s.',
  'bus.fault_clearing_time': 'Conductor heating time t_c in seconds — used for the adiabatic (Onderdonk) minimum conductor size.\nOften equal to t_s, but can differ (e.g. backup-clearing time for sizing).\nSource: IEEE 80 §11.3.',
  'bus.ambient_temp': 'Ambient temperature °C for the conductor-sizing thermal calc (reference for the allowed temperature rise).\nSource: IEEE 80 §11.3 — typically 40 °C.',
  'bus.body_weight': 'Body weight for the tolerable touch/step voltage limits: 50 kg (k = 0.116) is more conservative, 70 kg (k = 0.157) is the IEEE 80 default.\nSource: IEEE 80 §8.3.',
  'motor_synchronous.demand_factor': 'Demand factor (0–1): ratio of maximum demand to installed rating.\nNo IEC standard tabulates these; SANS 10142-1 Annex C uses 1.0 for motors.',

  // Surge Arrester
  'surge_arrester.mcov_kv': 'Default MCOV = 8.4 kV (for 11 kV system, ratio ≈ 0.76).\nSource: IEC 60099-4 §5.2 — maximum continuous operating voltage.\nMCOV ≥ Um / √3 for grounded systems.',

  // Solar PV — inverter & plant
  'solar_pv.rated_kw':      'AC nameplate of ONE inverter. Total plant = rated kW × No. of Inverters.\nIn array mode the output additionally clips at this value when the DC array out-produces it.',
  'solar_pv.num_inverters': 'Number of identical inverters; multiplies the rated power, DC array and battery limits.',
  'solar_pv.inverter_eff':  'DC→AC conversion efficiency. Default 0.97 — typical peak efficiency of modern string inverters (datasheet "max efficiency" 96–98.5%).\nApplied in array mode (AC output = DC array × irradiance × efficiency, clipped at the rated kW). In rated mode the rated kW is already the AC output, so efficiency does not change it.',
  'solar_pv.power_factor':  'Displacement power factor at the AC terminals. Default 1.0 — inverters normally export at unity unless the utility requires reactive support (e.g. 0.95 under grid codes). Below unity the inverter adds vars on top of the real output (P-priority) until it reaches its kVA rating.',
  'solar_pv.mppt_tracking': 'Informational: fixed-tilt vs tracking mounting. Does not change the electrical model — capture the yield difference via Irradiance %.',
  'solar_pv.irradiance_pct':'Availability scaling of the DC resource: 100% = STC full sun, 0% = night.\nUse it to study partial output (cloud, morning/evening) — in array mode output = min(DC × irradiance, inverter rating).',
  'solar_pv.inverter_type': 'grid_tied: PV only, shuts down on grid loss.\nhybrid: adds a DC-coupled battery behind the same inverter — enables the Battery Storage section and the Backup Autonomy study.',
  'var_mode': 'How the inverter controls reactive power. Its AC side is decoupled from the DC source, so it can supply/absorb VArs up to its kVA rating whether the energy comes from the PV array or the battery.\nFollow power factor (default): real power follows the resource (irradiance); the inverter adds reactive at the set power factor (Q = P·tan φ; a negative pf absorbs). If P and Q together exceed the inverter kVA rating, output is held at the rating and the set power factor, so real power is reduced. A hybrid on battery at night still gives VArs within the same kVA circle √(S²−P²).\nVoltage regulating: hold the bus voltage at the setpoint (a PV bus) up to the same reactive circle, clamping when the limit is reached.\nUnity: no reactive output — the Power Factor field is ignored.\nUsed by: Load Flow.',
  'v_setpoint_pu': 'Target bus voltage (per-unit) the inverter holds while voltage-regulating, as long as it has reactive headroom within its kVA circle. Once it hits the reactive limit it can no longer hold the setpoint and the voltage drifts.',
  'solar_pv.fault_contribution_pu': 'Inverter fault current limit as a multiple of rated current. Default 1.1×.\nSource: IEC TR 60909-4 — converter-based sources are current-limited (typ 1.0–1.5×, no decaying DC component).',

  // Inverter-based-resource transient-stability model (shared by Solar PV, BESS
  // and full-converter wind — bare keys, resolved for any IBR component).
  'ibr_ctrl': 'Converter dynamic model for Transient Stability.\n• Frozen — a constant admittance at the pre-fault operating point (the classical assumption; results unchanged).\n• Grid-following (GFL) — a current source synchronised to the grid: holds dispatched P (with optional fast frequency response) and Q (with voltage support on a dip), the total current hard-limited at I_max with reactive priority. Cannot form an island on its own — needs a grid or a grid-forming source.\n• Grid-forming (GFM) — a virtual synchronous machine: a voltage behind the coupling reactance with synthetic inertia and P-f droop, so it can hold an island and provide fast frequency response. Current is bounded by a virtual impedance.\nUsed by: Transient Stability.',
  'ibr_imax_pu': 'Converter current limit as a multiple of rated current (typ 1.1–1.3×). The defining converter trait — unlike a synchronous machine it will NOT push 5–15× fault current; it clips here.\nUsed by: Transient Stability.',
  'ibr_inertia_h_s': 'Synthetic (virtual) inertia constant H the grid-forming control emulates, seconds on the converter rating. Higher H slows the rate of change of frequency (df/dt) after a disturbance. 0–5 s typical; set low for a fast, near-droop response.\nUsed by: Transient Stability (grid-forming).',
  'ibr_pf_droop_pct': 'Active-power / frequency droop of the grid-forming control (% frequency change for 100% power change on the converter rating). Sets how the unit shares load and its steady frequency offset (Δf = −droop × ΔP). Typical 2–5%.\nUsed by: Transient Stability (grid-forming).',
  'ibr_xf_pu': 'Grid-forming coupling reactance (filter + step-up) in p.u. on the converter rating — the physical reactance the internal voltage sits behind. Typical 0.1–0.2 p.u. Not the fault-limit impedance; fault current is bounded by the current limit above.\nUsed by: Transient Stability (grid-forming).',
  'ibr_ffr_droop_pct': 'Fast-frequency-response droop of the grid-following control (% island-frequency change for 100% power change on the rating). The converter trims active power on the measured island frequency. 0 = no FFR (constant power). Typical 3–5% where a grid code requires it.\nUsed by: Transient Stability (grid-following).',
  'ibr_qv_gain': 'Dynamic voltage-support gain k (p.u. reactive current per p.u. voltage deviation) injected during a dip beyond a 0.1 p.u. deadband — grid-code reactive-current support (e.g. k≈2). 0 = constant reactive power.\nUsed by: Transient Stability (grid-following).',
  'ibr_p_headroom_pct': 'Upward active-power reserve above the dispatched output that fast frequency response may use (% of dispatched P). Default 0 — a PV/wind plant at its available power can only curtail, not raise. A BESS is bidirectional regardless.\nUsed by: Transient Stability (grid-following).',
  'ibr_uv_pu': 'Voltage ride-through: trip the inverter if its terminal voltage stays below this (p.u.) for longer than the ride-through delay. 0 disables. Set per the grid-code LVRT curve so a fault that clears in time is ridden through.\nUsed by: Transient Stability.',
  'ibr_uf_hz': 'Frequency ride-through: trip the inverter if the island frequency stays below this (Hz) for longer than the ride-through delay. 0 disables.\nUsed by: Transient Stability.',
  'ibr_of_hz': 'Frequency ride-through: trip the inverter if the island frequency stays above this (Hz) for longer than the ride-through delay. 0 disables.\nUsed by: Transient Stability.',
  'ibr_rocof_hzs': 'ROCOF (df/dt) anti-islanding: trip the inverter if its island\'s rate of change of frequency, measured over a ~0.1 s window, stays above this (Hz/s) for longer than the ride-through delay. 0 disables. Typical anti-islanding settings 0.5–1.0 Hz/s.\nUsed by: Transient Stability.',
  'ibr_oos_deg': 'Out-of-step / loss-of-synchronism: trip the grid-forming converter (a virtual synchronous machine with its own rotor angle) if its angle relative to its island\'s centre of inertia stays above this (°) for longer than the ride-through delay. 0 disables. No angle state exists for a grid-following converter (a current source), so this only applies in grid-forming mode.\nUsed by: Transient Stability.',
  'ibr_trip_delay_s': 'Ride-through time: how long a voltage/frequency/ROCOF/out-of-step violation must persist before the inverter trips. Model the grid-code ride-through window here (e.g. 0.15–0.5 s).\nUsed by: Transient Stability.',

  // Solar PV — array / DC strings (IEC 62548)
  'solar_pv.pv_array_mode': 'Rated kW (AC): enter the plant size directly (legacy behaviour).\nStrings × Panels (DC): size the array physically — output follows panels × strings × irradiance, clipped at the inverter, and IEC 62548 string checks run live in Calculated Values.',
  'solar_pv.pv_panel_type': 'Preset module classes with typical STC datasheet values (Voc, Vmp, Isc, Imp, temperature coefficients).\nPicking one fills the fields below; override any value from your module\'s datasheet.',
  'solar_pv.pv_panel_w':    'Module power at STC (1000 W/m², 25 °C cell, AM1.5). The kWp headline figure on the datasheet.',
  'solar_pv.pv_panels_per_string': 'Modules in series per string. Sets the string voltage:\n• too many → cold Voc exceeds the inverter max DC input\n• too few → hot Vmp drops out of the MPPT window.\nBoth are checked live below.',
  'solar_pv.pv_strings':    'Parallel strings per inverter. Sets the array current and DC kWp; strings are distributed across the MPPT trackers for the current check.',
  'solar_pv.pv_voc':        'Module open-circuit voltage at STC. Rises in cold weather — the coldest-morning value (checked below) must stay under the inverter\'s max DC input voltage.\nSource: IEC 62548 §7.2.',
  'solar_pv.pv_vmp':        'Module maximum-power-point voltage at STC. Falls with heat — the hot-cell value must stay inside the MPPT window for the inverter to track peak power.',
  'solar_pv.pv_isc':        'Module short-circuit current at STC. Design current per IEC 62548 §7.3 is 1.25 × Isc (irradiance can exceed STC); used for the MPPT input-current check.',
  'solar_pv.pv_imp':        'Module maximum-power-point current at STC. Informational for cable sizing; the string check uses 1.25 × Isc.',
  'solar_pv.pv_beta_voc':   'Voc temperature coefficient, %/°C (negative). Typical −0.24 to −0.30 for crystalline silicon.\nUsed to project Voc at the site minimum ambient: Voc × (1 + β(Tmin − 25)/100).',
  'solar_pv.pv_gamma_vmp':  'Vmp (or Pmax) temperature coefficient, %/°C (negative). Typically slightly more negative than β_Voc: −0.30 to −0.40.\nUsed to project Vmp at the maximum cell temperature.',
  'solar_pv.mppt_count':    'Independent MPPT trackers on the inverter (datasheet). Strings are assumed spread evenly — the current check uses ceil(strings ÷ trackers) per MPPT.',
  'solar_pv.mppt_min_v':    'Bottom of the inverter\'s MPPT operating window (datasheet "MPPT voltage range"). The hot-weather string Vmp must stay above it.',
  'solar_pv.mppt_max_v':    'Top of the MPPT operating window. The string Vmp must stay below it (Voc is checked against Max DC Input Voltage, which is usually higher).',
  'solar_pv.dc_max_v':      'Absolute maximum DC input voltage of the inverter (datasheet, typ. 600 V single-phase / 1000–1100 V three-phase).\nThe coldest-morning string Voc must never exceed it — hard equipment limit per IEC 62548 §7.2.',
  'solar_pv.mppt_max_a':    'Maximum input (or short-circuit) current per MPPT tracker from the datasheet.\nChecked against 1.25 × Isc × strings-per-MPPT.',
  'solar_pv.site_temp_min_c': 'Lowest expected ambient at the site — the worst case for Voc (record low, not average).\nDefault −5 °C suits most of South Africa; use site climate data.',
  'solar_pv.site_cell_temp_max_c': 'Highest expected CELL temperature — typically ambient + 25–35 °C for roof-mounted modules. Default 70 °C.\nWorst case for Vmp dropping out of the MPPT window.',

  // Solar PV — hybrid battery (shared with the BESS component)
  'solar_pv.battery_kwh':   'Total installed battery capacity (all units on this inverter). Usable energy = capacity × usable DoD.',
  'solar_pv.battery_dod_pct': 'Usable depth of discharge — how far the BMS lets the battery run down. LiFePO₄ typically 80–90%; the remainder is a protected reserve floor.',
  'solar_pv.battery_max_charge_kw': 'Battery-side charge power limit (BMS/inverter datasheet). Charging draws this from PV first, then the grid.',
  'solar_pv.battery_max_discharge_kw': 'Battery-side discharge power limit. In a DC-coupled hybrid the AC output is additionally capped by the inverter headroom left after PV output.',
  'solar_pv.battery_rt_eff': 'Round-trip (charge→discharge) energy efficiency. LiFePO₄ typically 0.92–0.96.\nAutonomy calculations derate stored energy by the one-way efficiency √η.',
  'solar_pv.battery_soc_pct': 'State of charge for this study snapshot. Gates behaviour: no discharge at the DoD reserve floor, no charging at 100%.',
  'solar_pv.battery_mode':  'auto: self-consumption — discharges into the site\'s renewable shortfall, charges from PV surplus (grid-following).\ncharging / discharging: force a fixed set-point.\nidle: battery inert. Only "discharging" lets the unit form an island in a grid outage.',

  // BESS (same battery parameters as the hybrid PV)
  'battery.rated_kva':      'AC nameplate of the battery inverter — caps charge and discharge power and sets the fault contribution base.',
  'battery.battery_kwh':    'Total installed battery capacity. Usable energy = capacity × usable DoD.',
  'battery.battery_dod_pct': 'Usable depth of discharge — how far the BMS lets the battery run down. LiFePO₄ typically 80–90%.',
  'battery.battery_max_charge_kw': 'Charge power limit (BMS/inverter datasheet), also capped by the inverter kVA.',
  'battery.battery_max_discharge_kw': 'Discharge power limit, also capped by the inverter kVA.',
  'battery.battery_rt_eff': 'Round-trip energy efficiency. LiFePO₄ typically 0.92–0.96; autonomy uses the one-way √η.',
  'battery.battery_chemistry': 'Cell chemistry — sets the discharge model: OCV-vs-SoC curve, 1C voltage sag (LFP 3% / NMC 5% / lead-acid 10%), low-voltage cutoff and the Peukert exponent (lead-acid k=1.25: a 2× discharge rate empties the bank in H/2^k hours, not H/2).\nUsed by: Battery Sizing & Discharge.',
  'battery.battery_nominal_v': 'Nominal DC bus voltage of the bank (e.g. 48 V). Only used to convert the required kWh into an Ah rating on the sizing report.\nUsed by: Battery Sizing & Discharge.',
  'battery.battery_hour_rating_h': 'Hour rating H the capacity is quoted at (lead-acid typically C10 = 10 h; Li-ion 1 h). The Peukert correction references this rate.\nUsed by: Battery Sizing & Discharge.',
  'battery.battery_soc_pct': 'State of charge for this study snapshot — gates charge/discharge availability.',
  'battery.battery_mode':   'auto: self-consumption (grid-following).\ncharging / discharging: fixed set-point.\nidle: inert. Only "discharging" lets the BESS act as the island reference in a grid outage.',
  'generator.rotor_type': 'Cylindrical (turbo / round-rotor) or salient-pole. Selects the IEC 60909-0 figure 18 or 19 family for the steady-state factor λ.\nUsed by: Fault Analysis (steady-state Ik).',
  'generator.scr': 'Saturated no-load short-circuit ratio from the machine datasheet. x_dsat = 1/SCR (IEC 60909-0 §4.6.1.1). 0 = not given: Xd is used instead, which is unsaturated and understates λ_max — disclosed in the study assumptions.\nUsed by: Fault Analysis (steady-state Ik).',
  'generator.excitation_series': 'Highest excitation voltage (ceiling) relative to rated excitation, IEC 60909-0 §4.6.1.1:\n• Series 1: 1.3× (turbo) / 1.6× (salient-pole)\n• Series 2: 1.6× (turbo) / 2.0× (salient-pole)\nSets λ_max via IEC TR 60909-1 Eq. 88.\nUsed by: Fault Analysis (steady-state Ik).',
  'generator.excitation_type': 'Rotating / independent: λ_max and λ_min from IEC 60909-0 figs. 18/19.\nStatic, terminal-fed: the field collapses with the terminal voltage, so a fault AT the terminals gives Ik = 0 (§4.6.1.1); faults beyond an impedance use the curves.\nCompound: Ik_min from Eq. 80 using the maker\'s sustained terminal short-circuit current (below).\nUsed by: Fault Analysis (steady-state Ik).',
  'generator.ikp_pu': 'Sustained three-phase terminal short-circuit current I_kP as a multiple of rated current, from the manufacturer (compound excitation). X_dP = U_rG/(√3·I_kP), IEC 60909-0 Eq. 81.\nUsed by: Fault Analysis (minimum steady-state Ik).',
  'motor_synchronous.voltage_regulated': 'yes: the motor has a voltage regulator and is treated like a generator for the steady-state short-circuit current (IEC 60909-0 §3.6.2).\nno: held at constant excitation (λ_min curve) — disclosed in the study assumptions.\nUsed by: Fault Analysis (steady-state Ik).',
  'motor_synchronous.scr': 'Saturated no-load short-circuit ratio (x_dsat = 1/SCR). 0 = not given: x_dsat 1.2 assumed.\nUsed by: Fault Analysis (steady-state Ik).',
  'ups.static_bypass': 'yes: on an output fault the static switch transfers to the mains, so the output bus sees the upstream fault level (maximum-duty assumption; also used for offline / line-interactive units).\nno: online double-conversion with no bypass — the output is fed only by the inverter, at the current limit below, and the output side contributes nothing to an input-side fault.\nUsed by: Fault Analysis.',
  'ups.fault_contribution_pu': 'Inverter short-circuit current as a multiple of rated current, used when the UPS is online with no static bypass. Typical 1.5–3×; default 2.0×. Take it from the UPS datasheet.\nUsed by: Fault Analysis.',
  'vfd.fault_contribution_pu': 'Drive output current limit for a fault on the motor side, as a multiple of rated current. Default 1.5×.\nA motor behind a diode-front-end drive does not feed a supply-side fault; an active front end (AFE) contributes as a motor with I_LR/I_rM = 3 (IEC 60909-0 §13.2.1).\nUsed by: Fault Analysis.',
  'battery.fault_contribution_pu': 'Inverter fault current limit as a multiple of rated current. Default 1.1×.\nSource: IEC TR 60909-4 — converter sources are current-limited.',

  // Bus — DC system
  'bus.system': 'AC bus (default) participates in fault / load-flow / arc-flash / grounding studies.\nDC bus feeds the DC Load Flow and DC Short Circuit (IEC 61660) studies instead, and is skipped by the AC engines.',
  'bus.dc_bolted_fault_ka': 'DC bolted fault current used by DC arc flash. 0 (default) takes the IEC 61660-1 quasi-steady short-circuit current the DC short-circuit study computes for this bus from its batteries, rectifiers and chargers; enter a value to override it (e.g. a manufacturer\'s figure).',
  'bus.voltage_dc_v': 'Nominal DC voltage of the busbar (e.g. 110 / 125 / 220 Vdc). Used as the reference for DC bus voltage-drop reporting.',

  // DC Battery (IEC 61660 battery source + DC load-flow source)
  'dc_battery.nominal_v': 'Nominal DC voltage U_nB of the bank (source voltage in DC load flow). For the IEC 61660-1 short-circuit calc the EMF defaults to E_B = 1.05·U_nB unless an explicit Open-circuit EMF is entered.',
  'dc_battery.ah_capacity': 'Ampere-hour capacity (C-rating basis). Used for the default load-flow discharge cap (10 C) when Max Discharge is left at 0.',
  'dc_battery.emf_v': 'Measured open-circuit EMF E_B (V) for the IEC 61660-1 short-circuit calc. Leave 0 to use the standard estimate E_B = 1.05·U_nB when the true OCV is unknown.',
  'dc_battery.internal_r_mohm': 'Battery internal resistance R_B including cell interconnectors (mΩ). Per IEC 61660-1 the peak uses 0.9·R_B and the quasi-steady I_k the full R_B: i_p = E_B/(0.9·R_B + R_net), I_k = 0.95·E_B/(R_B + R_net).',
  'dc_battery.internal_l_uh': 'Internal + connection inductance (µH). With the cable inductance it sets the IEC 61660-1 rise: 1/δ = 2/(R_BBr/L_BBr + 1/T_B), T_B = 30 ms, from which the time to peak t_pB and rise time constant τ_1B are read.',
  'rectifier.tx_kva': 'Rating of the converter transformer (or the AC supply rating of the bridge) for the IEC 61660-1 rectifier short-circuit procedure. 0 = 1.1 × the DC rating.',
  'rectifier.tx_uk_pct': 'Short-circuit impedance u_k of the converter transformer / commutating reactor (%). With the AC supply impedance at the input bus it sets Z_N, which limits the DC short-circuit current: I_kD = λ_D·(3√2/π)·c·U/(√3·Z_N). Default 5 %.',
  'rectifier.tx_xr': 'X/R ratio of the converter transformer. Sets R_N/X_N, which drives λ_D and the peak factor κ_D (IEC 61660-1 Annex A).',
  'rectifier.tx_secondary_v': 'Line-to-line AC voltage at the bridge (converter transformer secondary). 0 = the value whose ideal no-load DC voltage (3√2/π)·U equals the nominal DC voltage.',
  'rectifier.l_dc_uh': 'DC smoothing reactor on the output (µH). Adds to L_DBr, which lowers the peak factor κ_D and delays the peak.',
  'rectifier.dc_sc_factor': 'Switch-mode converters only: the output current limit during a short circuit, as a multiple of rated current (0 = default 3×). Modelled as a source that cannot exceed its own voltage. A diode or thyristor bridge is never current-limited for the maximum current (IEC 61660-1) — it follows the rectifier procedure from its AC supply.',
  'charger.tx_kva': 'Rating of the converter transformer (or the AC supply rating of the bridge) for the IEC 61660-1 rectifier short-circuit procedure. 0 = 1.1 × the DC rating.',
  'charger.tx_uk_pct': 'Short-circuit impedance u_k of the converter transformer / commutating reactor (%). With the AC supply impedance at the input bus it sets Z_N, which limits the DC short-circuit current: I_kD = λ_D·(3√2/π)·c·U/(√3·Z_N). Default 5 %.',
  'charger.tx_xr': 'X/R ratio of the converter transformer. Sets R_N/X_N, which drives λ_D and the peak factor κ_D (IEC 61660-1 Annex A).',
  'charger.tx_secondary_v': 'Line-to-line AC voltage at the bridge (converter transformer secondary). 0 = the value whose ideal no-load DC voltage (3√2/π)·U equals the nominal DC voltage.',
  'charger.l_dc_uh': 'DC smoothing reactor on the output (µH). Adds to L_DBr, which lowers the peak factor κ_D and delays the peak.',
  'charger.dc_sc_factor': 'Switch-mode converters only: the output current limit during a short circuit, as a multiple of rated current (0 = default 1.5×). Modelled as a source that cannot exceed its own voltage. A diode or thyristor bridge is never current-limited for the maximum current (IEC 61660-1) — it follows the rectifier procedure from its AC supply.',
  'charger.bridge_type': 'Power stage of the charger for the DC short circuit. Thyristor / diode: a line-commutated bridge, calculated with the IEC 61660-1 rectifier procedure from the AC supply at its input (its current limiter does not act fast enough to count for the maximum). Switch-mode: a current-limited electronic output.',
  'rectifier.rectifier_type': 'Power stage. Diode / thyristor: a line-commutated bridge, calculated for the DC short circuit with the IEC 61660-1 rectifier procedure from the AC supply at its input. IGBT: a switch-mode converter, current-limited at the Short-circuit Current Limit.',
  'dc_battery.max_discharge_a': 'Optional discharge current cap for load flow. 0 = auto (10 × capacity). Does not limit the short-circuit calc.',

  // DC Load
  'dc_load.load_model': 'constant_power: draws fixed kW (I = P/V — telecom/electronic loads).\nconstant_current: fixed A regardless of voltage.\nconstant_resistance: fixed Ω (heaters/lamps — I rises with voltage).',
  'dc_load.load_kw': 'Active power drawn at the DC bus (constant-power model).',
  'dc_load.load_a': 'Current drawn (constant-current model).',
  'dc_load.resistance_ohm': 'Load resistance (constant-resistance model). Current = V / R.',
  'dc_load.nominal_v': 'Nominal supply voltage for reference (display only).',
};

// ─── Distribution Board — default circuit load types ───
// Presets used by the DB circuit-schedule editor (DBSchedule) to pre-fill a
// way from a common load. `va` is the connected VA per unit; `unit` is the
// counted item (a lighting "point", a "socket", …). `df` is the per-way
// demand factor (IEC 60439/61439 typical: lighting 1.0, socket outlets 0.4,
// motor groups 0.5–0.8). `per_circuit` is the default number of units when a
// whole circuit is added at once. Breaker/curve/cable follow SANS 10142-1
// common practice for a domestic/commercial LV board.
// `leak_ma` is the typical standing earth-leakage per unit (mA) from EMC
// filter capacitors and insulation, taken from product-standard limits:
// IEC 60335-1 §13 (portable Class I ≤ 0.75 mA, heating 0.75 mA/kW capped
// at 5 mA), IEC 62368-1 (pluggable IT ≤ 3.5 mA), IEC 61851 (EV charger
// ≤ 3.5 mA on the AC side), IEC 61347 (LED drivers, typ. 0.3–0.5 mA).
// `pf` is each preset's typical circuit power factor. It seeds a new way's
// per-circuit power_factor, which DBSchedule.recompute rolls up (P/Q vector
// sum) into the board-level power_factor the analyses read.
const DB_LOAD_TYPES = [
  { key: 'lighting',   label: 'Lighting',          va: 100,  unit: 'point',   df: 1.0, poles: '1P', breaker_a: 10, curve: 'B', cable_mm2: 1.5, ecc_mm2: 1.5, per_circuit: 10, leak_ma: 0.4, pf: 0.95 },
  { key: 'socket',     label: 'Socket Outlet',     va: 200,  unit: 'socket',  df: 0.4, poles: '1P', breaker_a: 20, curve: 'B', cable_mm2: 2.5, ecc_mm2: 2.5, per_circuit: 6,  leak_ma: 0.75, pf: 0.9 },
  { key: 'geyser',     label: 'Geyser',            va: 3000, unit: 'geyser',  df: 1.0, poles: '1P', breaker_a: 20, curve: 'C', cable_mm2: 2.5, ecc_mm2: 2.5, per_circuit: 1,  leak_ma: 2.25, pf: 1.0 },
  { key: 'stove',      label: 'Stove / Oven',      va: 6000, unit: 'stove',   df: 1.0, poles: '1P', breaker_a: 40, curve: 'C', cable_mm2: 6,   ecc_mm2: 6,   per_circuit: 1,  leak_ma: 4.5, pf: 1.0 },
  { key: 'aircon',     label: 'Air Conditioner',   va: 2500, unit: 'unit',    df: 1.0, poles: '1P', breaker_a: 20, curve: 'C', cable_mm2: 2.5, ecc_mm2: 2.5, per_circuit: 1,  leak_ma: 1.5, pf: 0.85 },
  { key: 'ev_charger', label: 'EV Charger',        va: 7400, unit: 'charger', df: 1.0, poles: '1P', breaker_a: 40, curve: 'C', cable_mm2: 6,   ecc_mm2: 6,   per_circuit: 1,  leak_ma: 3.5, pf: 0.98 },
  { key: 'heat_pump',  label: 'Heat Pump',         va: 1500, unit: 'unit',    df: 1.0, poles: '1P', breaker_a: 16, curve: 'C', cable_mm2: 2.5, ecc_mm2: 2.5, per_circuit: 1,  leak_ma: 1.5, pf: 0.85 },
  { key: 'motor_3ph',  label: 'Motor (3φ)',        va: 4000, unit: 'motor',   df: 0.8, poles: '3P', breaker_a: 16, curve: 'D', cable_mm2: 2.5, ecc_mm2: 2.5, per_circuit: 1,  leak_ma: 2.0, pf: 0.85 },
  { key: 'spare',      label: 'Spare',             va: 0,    unit: 'way',     df: 1.0, poles: '1P', breaker_a: 20, curve: 'C', cable_mm2: 2.5, ecc_mm2: 2.5, per_circuit: 1,  leak_ma: 0, pf: 1.0 },
  // Outgoing feeder to a downstream sub-board. Carries no lumped load itself
  // (the sub-board models its own demand); on the SLD it renders as an
  // outgoing bus below the board that the sub-board's incomer connects to.
  { key: 'feeder_db',  label: 'Feeder to Sub-board', va: 0,  unit: 'board',   df: 1.0, poles: '3P', breaker_a: 63, curve: 'C', cable_mm2: 25,  ecc_mm2: 16,  per_circuit: 1,  leak_ma: 0, pf: 0.9 },
];

// Standing earth-leakage of the cable itself (insulation capacitance to
// earth): ≈ 0.5 mA per 100 m for LV PVC/XLPE, added per way from cable_m.
const DB_CABLE_LEAK_MA_PER_M = 0.005;
// IEC 60364-5-53 §531.3.2: standing leakage on an RCD-protected group
// should not exceed 30% of IΔn — an RCD is permitted to trip anywhere
// between 50% and 100% of its rated residual current.
const DB_EL_STANDING_LIMIT = 0.3;
// Common earth-leakage unit rated residual currents (IΔn, mA)
const DB_EL_RATINGS_MA = [10, 30, 100, 300, 500];

// ── Board accessories ───────────────────────────────────────────────────
// Everything mounted in a board that is NOT an outgoing circuit: indicator
// lamps, surge arrestors, metering, enclosure utilities. They occupy no way
// number and carry no lumped load, so they live in `props.accessories` rather
// than `props.circuits` and are drawn by DBDrawing, not graded by the per-way
// circuit check.
//
// Every kind shares the same four keys — `label`, `tap`, `fuse_a`, `fuse_type`
// — so the editor's rules ("is this accessory protected?") stay uniform. On an
// SPD that pair IS the backup fuse; the field is labelled accordingly.
//
// `tap` is where the accessory connects: 'supply' = ahead of the board main
// switch (stays live when the board is switched off), 'busbar' = after it.
const DB_ACCESSORY_TAPS = [
  { value: 'busbar', label: 'Busbar (after main switch)' },
  { value: 'supply', label: 'Supply side (before main switch)' },
];

const DB_ACCESSORY_FUSE_TYPES = ['gG', 'aM', 'HRC', 'ceramic', 'mcb', 'none'];

// Backup fuse an SPD needs when the upstream device is larger than the SPD's
// own maximum backup fuse rating. 125 A gG is the near-universal manufacturer
// figure for a Type 2 module, and the threshold the >125 A rule is written on.
const DB_SPD_MAX_BACKUP_FUSE_A = 125;

// Where each SPD type belongs (IEC 61643-11 / IEC 62305-4). Guidance shown in
// the editor — advisory, never a verdict.
const DB_SPD_TYPE_GUIDANCE = {
  1: 'Type 1 — origin of the installation where a lightning protection system or overhead supply is present (Iimp, 10/350 µs wave).',
  2: 'Type 2 — distribution board level, downstream of a Type 1 or on a fully underground supply (In/Imax, 8/20 µs wave).',
  3: 'Type 3 — at or near the equipment, always downstream of a Type 2 and coordinated with it.',
};

const DB_ACCESSORY_KINDS = [
  {
    key: 'indicator',
    label: 'Live / phase indicators',
    hint: 'Phase indicator lamps with their control fuses.',
    defaults: {
      label: 'Live indicators', tap: 'busbar', phases: 'RWB',
      lamp_type: 'led', lamp_v: 230, fuse_a: 2, fuse_type: 'gG',
    },
    fields: [
      { key: 'phases', label: 'Phases', type: 'select', options: ['RWB', 'R', 'W', 'B'] },
      { key: 'lamp_type', label: 'Lamp', type: 'select', options: [
        { value: 'led', label: 'LED' }, { value: 'neon', label: 'Neon' }, { value: 'filament', label: 'Filament' }] },
      { key: 'lamp_v', label: 'Lamp V', type: 'number', unit: 'V', min: 0, step: 5 },
      { key: 'fuse_a', label: 'Fuse', type: 'number', unit: 'A', min: 0, step: 1 },
      { key: 'fuse_type', label: 'Fuse type', type: 'select', options: DB_ACCESSORY_FUSE_TYPES },
    ],
  },
  {
    key: 'spd',
    label: 'Surge arrestor (SPD)',
    hint: 'IEC 61643-11 Type 1/2/3 arrestor with its backup fuse.',
    defaults: {
      label: 'Surge arrestor', tap: 'busbar', spd_type: 2, spd_mode: '3+1',
      in_ka: 20, imax_ka: 40, up_kv: 1.5, fuse_a: null, fuse_type: 'gG',
    },
    fields: [
      { key: 'spd_type', label: 'Type', type: 'select', options: [
        { value: 1, label: 'Type 1' }, { value: 2, label: 'Type 2' }, { value: 3, label: 'Type 3' }] },
      { key: 'spd_mode', label: 'Connection', type: 'select', options: [
        { value: '3+1', label: '3+1 (N–PE spark gap)' }, { value: '4+0', label: '4+0 (all to PE)' }] },
      // Type 1 is rated on Iimp (10/350 µs), Types 2/3 on In (8/20 µs) — one
      // field, one label, rather than a conditional the editor has to branch on.
      { key: 'in_ka', label: 'In / Iimp', type: 'number', unit: 'kA', min: 0, step: 1 },
      { key: 'imax_ka', label: 'Imax', type: 'number', unit: 'kA', min: 0, step: 1 },
      { key: 'up_kv', label: 'Up', type: 'number', unit: 'kV', min: 0, step: 0.1 },
      { key: 'fuse_a', label: 'Backup fuse', type: 'number', unit: 'A', min: 0, step: 1 },
      { key: 'fuse_type', label: 'Fuse type', type: 'select', options: DB_ACCESSORY_FUSE_TYPES },
    ],
  },
  {
    key: 'metering',
    label: 'Metering (V / A)',
    hint: 'Voltmeter and/or ammeter with selector switches.',
    defaults: {
      label: 'Metering', tap: 'supply', meter: 'both', phases: 'RWB',
      ct_ratio: '200/5', fuse_a: 2, fuse_type: 'gG',
    },
    fields: [
      { key: 'meter', label: 'Instrument', type: 'select', options: [
        { value: 'both', label: 'Voltmeter + ammeter' },
        { value: 'voltmeter', label: 'Voltmeter' },
        { value: 'ammeter', label: 'Ammeter' }] },
      { key: 'phases', label: 'Phases', type: 'select', options: ['RWB', 'R', 'W', 'B'] },
      { key: 'ct_ratio', label: 'CT ratio', type: 'text' },
      { key: 'fuse_a', label: 'VT fuse', type: 'number', unit: 'A', min: 0, step: 1 },
      { key: 'fuse_type', label: 'Fuse type', type: 'select', options: DB_ACCESSORY_FUSE_TYPES },
    ],
  },
  {
    key: 'utility',
    label: 'Board utility',
    hint: 'Enclosure socket, light, hour-run meter or control transformer.',
    defaults: {
      label: 'Enclosure socket', tap: 'busbar', utility_kind: 'socket',
      phases: 'R', fuse_a: 16, fuse_type: 'mcb',
    },
    fields: [
      { key: 'utility_kind', label: 'Item', type: 'select', options: [
        { value: 'socket', label: 'Socket outlet' },
        { value: 'light', label: 'Enclosure light' },
        { value: 'hour_meter', label: 'Hour-run meter' },
        { value: 'ctl_transformer', label: 'Control transformer' }] },
      { key: 'phases', label: 'Phase', type: 'select', options: ['R', 'W', 'B', 'RWB'] },
      { key: 'fuse_a', label: 'Protection', type: 'number', unit: 'A', min: 0, step: 1 },
      { key: 'fuse_type', label: 'Device', type: 'select', options: DB_ACCESSORY_FUSE_TYPES },
    ],
  },
];

// Fields of each breaker of an interlocked-breaker-pair changeover: every
// Circuit Breaker field (Standard CB, ratings, trip unit, Icw, E/F release)
// under the cb<n>_ prefix — cb1_* is the input I breaker, cb2_* input II. The
// analysis rewrite (backend/analysis/changeover.py) hands each leg its own
// cb<n>_* props as a plain CB (a leg's unset rating falls back to the
// changeover's), and the TCC plots both. Shown only for co_type breaker_pair;
// appended to COMPONENT_DEFS.changeover below, once the CB definition exists.
const CO_BREAKER_SKIP = new Set(['name', 'state', 'circuit_type']);
// Leg ratings left blank use the changeover's own value (shown as placeholder)
const CO_BREAKER_FALLBACK = new Set(['rated_voltage_kv', 'rated_current_a', 'breaking_capacity_ka']);
function changeoverBreakerFields(n) {
  const sec = `co_breaker_${n}`;
  const pair = { field: 'co_type', values: ['breaker_pair'] };
  const prefixRule = (rule) => rule
    ? { ...rule, field: `cb${n}_${rule.field}`, also: rule.also ? prefixRule(rule.also) : pair }
    : pair;
  return COMPONENT_DEFS.cb.fields.filter(f => !CO_BREAKER_SKIP.has(f.key)).map(f => ({
    ...f,
    key: `cb${n}_${f.key}`,
    section: sec,
    showWhen: prefixRule(f.showWhen),
    helpKey: f.key === 'trip_rating_a' ? 'changeover.cb_trip_rating_a' : `cb.${f.key}`,
    ...(CO_BREAKER_FALLBACK.has(f.key) ? { placeholderFrom: f.key } : {}),
  }));
}

// showWhen for the per-bus grounding fields a project earth grid replaces
const EG_NONE = { field: 'earth_grid_id', empty: true };

const COMPONENT_DEFS = {
  // --- Sources ---
  utility: {
    name: 'Utility Source',
    category: 'sources',
    ports: [{ id: 'out', side: 'bottom', offset: 0 }],
    width: 60,
    height: 50,
    defaults: {
      name: 'Utility',
      voltage_kv: 33,
      fault_mva: 500,
      x_r_ratio: 15,
      z2_z1_ratio: 1.0,
      z0_z1_ratio: 1.0,
      dispatch_priority: 3,
      cost_per_mwh: 120,
      allow_export: 'yes',
      supply_capacity_mva: 0,
      lf_grid_model: 'infinite',
      v_setpoint_pu: 1.0,
      earthing_system: 'TN-S',
      earth_electrode_r_source: 1.0,
      earth_electrode_r_installation: 20.0,
    },
    fields: [
      { key: 'name', label: 'Name', type: 'text' },
      { key: 'voltage_kv', label: 'Voltage', type: 'number', unit: 'kV', unitOptions: [{ label: 'kV', mult: 1 }, { label: 'V', mult: 0.001 }] },
      { key: 'fault_mva', label: 'Fault Level', type: 'number', unit: 'MVA', unitOptions: [{ label: 'MVA', mult: 1 }, { label: 'kVA', mult: 0.001 }] },
      { key: 'x_r_ratio', label: 'X/R Ratio', type: 'number' },
      { key: 'z2_z1_ratio', label: 'Z₂/Z₁ Ratio', type: 'number', min: 0.5, max: 2, step: 0.1, section: 'fault' },
      { key: 'z0_z1_ratio', label: 'Z₀/Z₁ Ratio', type: 'number', min: 0.5, max: 5, step: 0.1, section: 'fault' },
      { key: 'earthing_system', label: 'Earthing System (LV)', type: 'select',
        options: ['TN-S', 'TN-C', 'TN-C-S', 'TT', 'IT'],
        showWhen: { field: 'voltage_kv', max: 1.0 }, section: 'grounding' },
      { key: 'earth_electrode_r_source', label: 'Source Earth R_B', type: 'number', unit: 'Ω',
        showWhen: { field: 'earthing_system', values: ['TT', 'IT'] }, section: 'grounding' },
      { key: 'earth_electrode_r_installation', label: 'Installation Earth R_A', type: 'number', unit: 'Ω',
        showWhen: { field: 'earthing_system', values: ['TT'] }, section: 'grounding' },
      { key: 'dispatch_priority', label: 'Dispatch Priority', type: 'number', min: 1, max: 10, step: 1, section: 'loadflow' },
      { key: 'cost_per_mwh', label: 'Marginal Cost', type: 'number', unit: '/MWh', min: 0, step: 5, section: 'loadflow' },
      { key: 'allow_export', label: 'Allow Export', type: 'select', options: ['yes', 'no'], section: 'loadflow' },
      { key: 'supply_capacity_mva', label: 'Supply Capacity (0 = unlimited)', type: 'number', unit: 'MVA', min: 0, step: 0.1, section: 'loadflow' },
      { key: 'lf_grid_model', label: 'Grid Model (Load Flow)', type: 'select',
        options: [
          { value: 'infinite', label: 'Infinite bus (ideal)' },
          { value: 'thevenin', label: 'Thevenin — impedance from fault level' },
        ], section: 'loadflow' },
      { key: 'v_setpoint_pu', label: 'Voltage Setpoint', type: 'number', unit: 'pu', min: 0.9, max: 1.1, step: 0.005, section: 'loadflow' },
      { key: 'failure_rate_per_yr', label: 'Grid Interruptions', type: 'number', unit: '/yr', min: 0, step: 0.1, section: 'reliability' },
      { key: 'repair_time_h', label: 'Mean Duration', type: 'number', unit: 'h', min: 0, step: 0.5, section: 'reliability' },
    ],
  },
  generator: {
    name: 'Generator',
    category: 'sources',
    ports: [{ id: 'out', side: 'bottom', offset: 0 }],
    width: 60,
    height: 50,
    defaults: {
      name: 'Gen',
      prime_mover: 'diesel',
      rated_mva: 10,
      voltage_kv: 11,
      xd_pp: 0.15,
      xd_p: 0.25,
      xd: 1.2,
      power_factor: 0.85,
      x2: 0,
      x0: 0,
      rotor_type: 'cylindrical',
      scr: 0,
      excitation_series: 1,
      excitation_type: 'rotating',
      ikp_pu: 0,
      dispatch_priority: 2,
      cost_per_mwh: 180,
      dispatch_mode: 'standby',
      min_load_pct: 30,
      max_load_pct: 100,
      gen_control: 'droop',
      start_threshold_pct: 90,
      inertia_h_s: 1.0,   // [P4] matches PRIME_MOVER_INERTIA_H.diesel — the default prime_mover
      damping_pu: 0,
      machine_model: 'classical',
      xq: 0.7,
      tdo_p: 6.0,
      tqo_p: 1.0,
      subtransient_on: 'off',
      xq_pp: 0.15,
      tdo_pp: 0.03,
      tqo_pp: 0.03,
      gov_mode: 'isochronous',
      gov_droop_pct: 4,
      gov_time_const_s: 0.5,
      gov_reset_time_s: 5,
      gov_model: 'first_order',
      degov_td_s: 0.1,
      gast_t1_s: 0.4,
      gast_t2_s: 0.1,
      gast_fuel_limit_pu: 1.15,
      tgov1_t1_s: 0.5,
      tgov1_t2_s: 2.5,
      tgov1_t3_s: 7.0,
      hygov_tw_s: 1.0,
      hygov_gate_tg_s: 1.5,
      hygov_rt_pct: 40,
      hygov_dashpot_tr_s: 6.0,
      avr_mode: 'on',
      avr_gain: 25,
      avr_time_const_s: 0.2,
      exc_model: 'first_order',
      sexs_tb_s: 10,
      sexs_tc_s: 1,
      st1_tr_s: 0.02,
      st1_tb_s: 1,
      st1_tc_s: 1,
      st1_ta_s: 0.02,
      ac_tr_s: 0.02,
      ac_ta_s: 0.2,
      ac_ke: 1.0,
      ac_sat_a: 0.05,
      ac_sat_b: 0.8,
      ac_kf: 0.03,
      ac_tf: 1.0,
      pss_on: 'off',
      pss_kstab: 10,
      pss_tw_s: 10,
      pss_t1_s: 0.2,
      pss_t2_s: 0.1,
      pss_t3_s: 0.2,
      pss_t4_s: 0.1,
      pss_vs_limit_pu: 0.1,
      trip_of_hz: 0,
      trip_uf_hz: 0,
      trip_uv_pu: 0,
      trip_rocof_hzs: 0,
      trip_oos_deg: 0,
      trip_vhz_pu: 0,
      trip_delay_s: 0.2,
    },
    fields: [
      { key: 'name', label: 'Name', type: 'text' },
      { key: 'prime_mover', label: 'Prime Mover', type: 'select', options: [
        { value: 'diesel', label: 'Diesel Engine' },
        { value: 'gas_engine', label: 'Gas Engine' },
        { value: 'gas_turbine', label: 'Gas Turbine' },
        { value: 'steam_turbine', label: 'Steam Turbine' },
        { value: 'hydro', label: 'Hydro Turbine' },
        { value: 'wind', label: 'Wind Turbine' },
        { value: 'other', label: 'Other' },
      ] },
      { key: 'rated_mva', label: 'Rating', type: 'number', unit: 'MVA', unitOptions: [{ label: 'MVA', mult: 1 }, { label: 'kVA', mult: 0.001 }] },
      { key: 'voltage_kv', label: 'Voltage', type: 'number', unit: 'kV', unitOptions: [{ label: 'kV', mult: 1 }, { label: 'V', mult: 0.001 }] },
      { key: 'power_factor', label: 'Power Factor', type: 'number' },
      { key: 'dispatch_priority', label: 'Dispatch Priority', type: 'number', min: 1, max: 10, step: 1, section: 'loadflow' },
      { key: 'cost_per_mwh', label: 'Marginal Cost', type: 'number', unit: '/MWh', min: 0, step: 5, section: 'loadflow' },
      { key: 'dispatch_mode', label: 'Dispatch Mode', type: 'select', options: ['must_run', 'merit_order', 'standby'], section: 'loadflow' },
      { key: 'min_load_pct', label: 'Minimum Load', type: 'number', unit: '%', min: 0, max: 100, step: 5, section: 'loadflow' },
      { key: 'max_load_pct', label: 'Maximum Load', type: 'number', unit: '%', min: 0, max: 100, step: 5, section: 'loadflow' },
      { key: 'gen_control', label: 'Control Scheme', type: 'select', options: ['droop', 'sequential'], section: 'loadflow' },
      { key: 'start_threshold_pct', label: 'Start Threshold', type: 'number', unit: '%', min: 50, max: 100, step: 5, section: 'loadflow', showWhen: { field: 'gen_control', values: ['sequential'] } },
      { key: 'voltage_setpoint_pu', label: 'Voltage Setpoint', type: 'number', unit: 'pu', min: 0.9, max: 1.1, step: 0.005, placeholder: '1.0', clearable: true, section: 'loadflow' },
      { key: 'q_max_mvar', label: 'Q Max (over-excited)', type: 'number', unit: 'MVAr', step: 0.1, placeholder: 'auto (rated pf)', clearable: true, section: 'loadflow' },
      { key: 'q_min_mvar', label: 'Q Min (under-excited)', type: 'number', unit: 'MVAr', step: 0.1, placeholder: 'auto (rated pf)', clearable: true, section: 'loadflow' },
      { key: 'xd_pp', label: "Xd''", type: 'number', unit: 'p.u.', section: 'fault' },
      { key: 'xd_p', label: "Xd'", type: 'number', unit: 'p.u.', section: 'fault' },
      { key: 'xd', label: 'Xd', type: 'number', unit: 'p.u.', section: 'fault' },
      { key: 'x2', label: 'X₂ (neg. seq.)', type: 'number', unit: 'p.u.', section: 'fault' },
      { key: 'x0', label: 'X₀ (zero seq.)', type: 'number', unit: 'p.u.', section: 'fault' },
      { key: 'x_r_ratio', label: 'X/R Ratio', type: 'number', placeholder: 'auto (IEC 60909 R_G)', clearable: true, section: 'fault' },
      { key: 'rotor_type', label: 'Rotor Type', type: 'select', options: [{ value: 'cylindrical', label: 'Cylindrical (turbo)' }, { value: 'salient', label: 'Salient-pole' }], section: 'fault' },
      { key: 'scr', label: 'Short-Circuit Ratio (0 = use Xd)', type: 'number', min: 0, step: 0.05, section: 'fault' },
      { key: 'excitation_series', label: 'Excitation Ceiling', type: 'select', options: [{ value: 1, label: 'Series 1 (1.3× turbo / 1.6× salient)' }, { value: 2, label: 'Series 2 (1.6× turbo / 2.0× salient)' }], section: 'fault' },
      { key: 'excitation_type', label: 'Excitation System', type: 'select', options: [{ value: 'rotating', label: 'Rotating / independent' }, { value: 'static_terminal', label: 'Static, terminal-fed' }, { value: 'compound', label: 'Compound' }], section: 'fault' },
      { key: 'ikp_pu', label: 'Sustained Terminal Ik (× I_rG)', type: 'number', min: 0, step: 0.1, section: 'fault', showWhen: { field: 'excitation_type', values: ['compound'] } },
      { key: 'inertia_h_s', label: 'Inertia Constant H', type: 'number', unit: 's', section: 'stability', min: 0.1 },
      { key: 'damping_pu', label: 'Damping D', type: 'number', unit: 'p.u.', section: 'stability', min: 0 },
      { key: 'machine_model', label: 'Machine Model', type: 'select', options: ['classical', 'two_axis'], section: 'stability' },
      { key: 'xq', label: 'Xq (synchronous)', type: 'number', unit: 'p.u.', min: 0.1, step: 0.05, section: 'stability', showWhen: { field: 'machine_model', values: ['two_axis'] } },
      { key: 'tdo_p', label: "T'do", type: 'number', unit: 's', min: 0.1, step: 0.5, section: 'stability', showWhen: { field: 'machine_model', values: ['two_axis'] } },
      { key: 'tqo_p', label: "T'qo", type: 'number', unit: 's', min: 0.1, step: 0.5, section: 'stability', showWhen: { field: 'machine_model', values: ['two_axis'] } },
      { key: 'subtransient_on', label: 'Sub-transient Dynamics', type: 'select', options: ['off', 'on'], section: 'stability', showWhen: { field: 'machine_model', values: ['two_axis'] } },
      { key: 'xq_pp', label: "Xq''", type: 'number', unit: 'p.u.', min: 0.05, step: 0.01, section: 'stability', showWhen: { field: 'subtransient_on', values: ['on'] } },
      { key: 'tdo_pp', label: "T''do", type: 'number', unit: 's', min: 0.005, step: 0.005, section: 'stability', showWhen: { field: 'subtransient_on', values: ['on'] } },
      { key: 'tqo_pp', label: "T''qo", type: 'number', unit: 's', min: 0.005, step: 0.005, section: 'stability', showWhen: { field: 'subtransient_on', values: ['on'] } },
      { key: 'gov_mode', label: 'Governor', type: 'select', options: ['isochronous', 'droop', 'none'], section: 'stability' },
      { key: 'gov_droop_pct', label: 'Governor Droop', type: 'number', unit: '%', min: 0.5, max: 10, step: 0.5, section: 'stability', showWhen: { field: 'gov_mode', values: ['isochronous', 'droop'] } },
      { key: 'gov_time_const_s', label: 'Governor Time Const', type: 'number', unit: 's', min: 0.05, step: 0.05, section: 'stability', showWhen: { field: 'gov_mode', values: ['isochronous', 'droop'] } },
      { key: 'gov_reset_time_s', label: 'Isoch. Reset Time', type: 'number', unit: 's', min: 0.5, step: 0.5, section: 'stability', showWhen: { field: 'gov_mode', values: ['isochronous'] } },
      { key: 'gov_model', label: 'Turbine Model', type: 'select', options: ['first_order', 'degov1', 'gast', 'tgov1', 'hygov'], section: 'stability' },
      { key: 'degov_td_s', label: 'DEGOV1 Dead Time', type: 'number', unit: 's', min: 0.02, step: 0.05, section: 'stability', showWhen: { field: 'gov_model', values: ['degov1'] } },
      { key: 'gast_t1_s', label: 'GAST Fuel Valve Lag', type: 'number', unit: 's', min: 0.05, step: 0.05, section: 'stability', showWhen: { field: 'gov_model', values: ['gast'] } },
      { key: 'gast_t2_s', label: 'GAST Turbine Lag', type: 'number', unit: 's', min: 0.02, step: 0.02, section: 'stability', showWhen: { field: 'gov_model', values: ['gast'] } },
      { key: 'gast_fuel_limit_pu', label: 'GAST Fuel Limit', type: 'number', unit: 'p.u.', min: 0.5, step: 0.05, section: 'stability', showWhen: { field: 'gov_model', values: ['gast'] } },
      { key: 'tgov1_t1_s', label: 'TGOV1 Governor Lag', type: 'number', unit: 's', min: 0.05, step: 0.05, section: 'stability', showWhen: { field: 'gov_model', values: ['tgov1'] } },
      { key: 'tgov1_t2_s', label: 'TGOV1 Reheat Lead', type: 'number', unit: 's', min: 0.1, step: 0.1, section: 'stability', showWhen: { field: 'gov_model', values: ['tgov1'] } },
      { key: 'tgov1_t3_s', label: 'TGOV1 Reheat Lag', type: 'number', unit: 's', min: 0.5, step: 0.5, section: 'stability', showWhen: { field: 'gov_model', values: ['tgov1'] } },
      { key: 'hygov_tw_s', label: 'HYGOV Water Starting Time', type: 'number', unit: 's', min: 0.1, step: 0.1, section: 'stability', showWhen: { field: 'gov_model', values: ['hygov'] } },
      { key: 'hygov_gate_tg_s', label: 'HYGOV Gate Servo Time', type: 'number', unit: 's', min: 0.5, step: 0.1, section: 'stability', showWhen: { field: 'gov_model', values: ['hygov'] } },
      { key: 'hygov_rt_pct', label: 'HYGOV Temporary Droop', type: 'number', unit: '%', min: 5, max: 200, step: 5, section: 'stability', showWhen: { field: 'gov_model', values: ['hygov'] } },
      { key: 'hygov_dashpot_tr_s', label: 'HYGOV Dashpot Reset Time', type: 'number', unit: 's', min: 0.5, step: 0.5, section: 'stability', showWhen: { field: 'gov_model', values: ['hygov'] } },
      { key: 'avr_mode', label: 'AVR / Exciter', type: 'select', options: ['on', 'off'], section: 'stability' },
      { key: 'avr_gain', label: 'AVR Gain Ka', type: 'number', min: 1, step: 5, section: 'stability', showWhen: { field: 'avr_mode', values: ['on'] } },
      { key: 'avr_time_const_s', label: 'AVR Time Const', type: 'number', unit: 's', min: 0.01, step: 0.05, section: 'stability', showWhen: { field: 'avr_mode', values: ['on'] } },
      { key: 'exc_model', label: 'Exciter Model', type: 'select', options: ['first_order', 'sexs', 'st1', 'ac'], section: 'stability', showWhen: { field: 'avr_mode', values: ['on'] } },
      { key: 'sexs_tb_s', label: 'SEXS Filter Lag Tb', type: 'number', unit: 's', min: 0.1, step: 0.5, section: 'stability', showWhen: { field: 'exc_model', values: ['sexs'] } },
      { key: 'sexs_tc_s', label: 'SEXS Filter Lead Tc', type: 'number', unit: 's', min: 0.05, step: 0.1, section: 'stability', showWhen: { field: 'exc_model', values: ['sexs'] } },
      { key: 'st1_tr_s', label: 'ST1 Vt Measurement Lag', type: 'number', unit: 's', min: 0.005, step: 0.005, section: 'stability', showWhen: { field: 'exc_model', values: ['st1'] } },
      { key: 'st1_tb_s', label: 'ST1 Error Lag Tb', type: 'number', unit: 's', min: 0.05, step: 0.05, section: 'stability', showWhen: { field: 'exc_model', values: ['st1'] } },
      { key: 'st1_tc_s', label: 'ST1 Error Lead Tc', type: 'number', unit: 's', min: 0.05, step: 0.05, section: 'stability', showWhen: { field: 'exc_model', values: ['st1'] } },
      { key: 'st1_ta_s', label: 'ST1 Output Lag Ta', type: 'number', unit: 's', min: 0.005, step: 0.005, section: 'stability', showWhen: { field: 'exc_model', values: ['st1'] } },
      { key: 'ac_tr_s', label: 'AC Vt Measurement Lag', type: 'number', unit: 's', min: 0.005, step: 0.005, section: 'stability', showWhen: { field: 'exc_model', values: ['ac'] } },
      { key: 'ac_ta_s', label: 'AC Output Lag Ta', type: 'number', unit: 's', min: 0.02, step: 0.02, section: 'stability', showWhen: { field: 'exc_model', values: ['ac'] } },
      { key: 'ac_ke', label: 'AC Self-excitation Ke', type: 'number', min: 0, step: 0.1, section: 'stability', showWhen: { field: 'exc_model', values: ['ac'] } },
      { key: 'ac_sat_a', label: 'AC Saturation A', type: 'number', min: 0, step: 0.01, section: 'stability', showWhen: { field: 'exc_model', values: ['ac'] } },
      { key: 'ac_sat_b', label: 'AC Saturation B', type: 'number', min: 0, step: 0.1, section: 'stability', showWhen: { field: 'exc_model', values: ['ac'] } },
      { key: 'ac_kf', label: 'AC Rate-feedback Kf', type: 'number', min: 0, step: 0.01, section: 'stability', showWhen: { field: 'exc_model', values: ['ac'] } },
      { key: 'ac_tf', label: 'AC Rate-feedback Tf', type: 'number', unit: 's', min: 0.1, step: 0.1, section: 'stability', showWhen: { field: 'exc_model', values: ['ac'] } },
      { key: 'pss_on', label: 'Power System Stabiliser', type: 'select', options: ['off', 'on'], section: 'stability', showWhen: { field: 'avr_mode', values: ['on'] } },
      { key: 'pss_kstab', label: 'PSS Gain Kstab', type: 'number', min: 0, step: 1, section: 'stability', showWhen: { field: 'pss_on', values: ['on'] } },
      { key: 'pss_tw_s', label: 'PSS Washout Tw', type: 'number', unit: 's', min: 1, step: 1, section: 'stability', showWhen: { field: 'pss_on', values: ['on'] } },
      { key: 'pss_t1_s', label: 'PSS Lead T1', type: 'number', unit: 's', min: 0.05, step: 0.05, section: 'stability', showWhen: { field: 'pss_on', values: ['on'] } },
      { key: 'pss_t2_s', label: 'PSS Lag T2', type: 'number', unit: 's', min: 0.02, step: 0.01, section: 'stability', showWhen: { field: 'pss_on', values: ['on'] } },
      { key: 'pss_t3_s', label: 'PSS Lead T3', type: 'number', unit: 's', min: 0.05, step: 0.05, section: 'stability', showWhen: { field: 'pss_on', values: ['on'] } },
      { key: 'pss_t4_s', label: 'PSS Lag T4', type: 'number', unit: 's', min: 0.02, step: 0.01, section: 'stability', showWhen: { field: 'pss_on', values: ['on'] } },
      { key: 'pss_vs_limit_pu', label: 'PSS Output Limit', type: 'number', unit: 'p.u.', min: 0.01, step: 0.01, section: 'stability', showWhen: { field: 'pss_on', values: ['on'] } },
      { key: 'trip_of_hz', label: 'Over-freq Trip', type: 'number', unit: 'Hz', min: 0, step: 0.1, section: 'protection' },
      { key: 'trip_uf_hz', label: 'Under-freq Trip', type: 'number', unit: 'Hz', min: 0, step: 0.1, section: 'protection' },
      { key: 'trip_uv_pu', label: 'Under-voltage Trip', type: 'number', unit: 'p.u.', min: 0, max: 1, step: 0.05, section: 'protection' },
      { key: 'trip_rocof_hzs', label: 'ROCOF Trip', type: 'number', unit: 'Hz/s', min: 0, step: 0.1, section: 'protection' },
      { key: 'trip_oos_deg', label: 'Out-of-step Trip', type: 'number', unit: '°', min: 0, max: 180, step: 5, section: 'protection' },
      { key: 'trip_vhz_pu', label: 'Over-excitation (V/Hz) Trip', type: 'number', unit: 'p.u.', min: 0, step: 0.02, section: 'protection' },
      { key: 'trip_delay_s', label: 'Trip Delay', type: 'number', unit: 's', min: 0, step: 0.05, section: 'protection' },
    ],
  },

  solar_pv: {
    name: 'Solar PV',
    label: 'Solar PV Inverter',
    category: 'sources',
    ports: [{ id: 'out', side: 'bottom', offset: 0 }],
    width: 60,
    height: 50,
    defaults: {
      name: 'PV',
      rated_kw: 100,
      voltage_kv: 0.4,
      num_inverters: 1,
      inverter_eff: 0.97,
      power_factor: 1.0,
      var_mode: 'power_factor',
      v_setpoint_pu: 1.0,
      mppt_tracking: 'fixed',
      inverter_type: 'grid_tied',
      pv_array_mode: 'rated',
      pv_panel_type: '',
      pv_panel_w: 550,
      pv_panels_per_string: 10,
      pv_strings: 2,
      pv_voc: 49.9,
      pv_vmp: 41.95,
      pv_isc: 14.0,
      pv_imp: 13.12,
      pv_beta_voc: -0.26,
      pv_gamma_vmp: -0.34,
      mppt_min_v: 200,
      mppt_max_v: 800,
      dc_max_v: 1000,
      mppt_count: 2,
      mppt_max_a: 26,
      site_temp_min_c: -5,
      site_cell_temp_max_c: 70,
      battery_kwh: 100,
      battery_dod_pct: 90,
      battery_max_charge_kw: 50,
      battery_max_discharge_kw: 50,
      battery_rt_eff: 0.95,
      battery_soc_pct: 100,
      battery_chemistry: 'lfp',
      battery_nominal_v: 48,
      battery_hour_rating_h: 1,
      battery_mode: 'auto',
      fault_contribution_pu: 1.1,
      irradiance_pct: 100,
      dispatch_priority: 1,
      cost_per_mwh: 0,
      dispatch_mode: 'must_run',
      ibr_ctrl: 'frozen',
      ibr_imax_pu: 1.2,
      ibr_inertia_h_s: 3.0,
      ibr_pf_droop_pct: 5,
      ibr_xf_pu: 0.15,
      ibr_ffr_droop_pct: 0,
      ibr_qv_gain: 2.0,
      ibr_p_headroom_pct: 0,
      ibr_uv_pu: 0,
      ibr_uf_hz: 0,
      ibr_of_hz: 0,
      ibr_rocof_hzs: 0,
      ibr_oos_deg: 0,
      ibr_trip_delay_s: 0.2,
    },
    fields: [
      { key: 'name', label: 'Name', type: 'text' },
      { key: 'rated_kw', label: 'Rated Power (per inverter)', type: 'number', unit: 'kW', unitOptions: [{ label: 'kW', mult: 1 }, { label: 'MW', mult: 1000 }] },
      { key: 'voltage_kv', label: 'Voltage', type: 'number', unit: 'kV', unitOptions: [{ label: 'kV', mult: 1 }, { label: 'V', mult: 0.001 }] },
      { key: 'num_inverters', label: 'No. of Inverters (× rated power)', type: 'number', min: 1, step: 1 },
      { key: 'inverter_eff', label: 'Inverter Efficiency', type: 'number', unit: 'p.u.', min: 0.8, max: 1.0, step: 0.01 },
      { key: 'power_factor', label: 'Power Factor', type: 'number', min: -1, max: 1, step: 0.01 },
      { key: 'var_mode', label: 'Reactive Control', type: 'select', section: 'loadflow', options: [
        { value: 'power_factor', label: 'Follow power factor' },
        { value: 'voltage', label: 'Voltage regulating' },
        { value: 'unity', label: 'Unity (no vars)' },
      ] },
      { key: 'v_setpoint_pu', label: 'Voltage Setpoint', type: 'number', unit: 'pu', min: 0.9, max: 1.1,
        step: 0.005, section: 'loadflow', showWhen: { field: 'var_mode', values: ['voltage'] } },
      { key: 'mppt_tracking', label: 'MPPT Mode', type: 'select', options: ['fixed', 'tracking'] },
      { key: 'inverter_type', label: 'Inverter Type', type: 'select', options: ['grid_tied', 'hybrid'] },
      { key: 'pv_array_mode', label: 'PV Sizing Mode', type: 'select',
        options: [
          { value: 'rated', label: 'Rated kW (AC)' },
          { value: 'array', label: 'Strings × Panels (DC)' },
        ] },
      { key: 'pv_panel_type', label: 'Panel Module', type: 'standard_select', library: 'pv_panel',
        showWhen: { field: 'pv_array_mode', values: ['array'] }, section: 'pv' },
      { key: 'pv_panel_w', label: 'Panel Rating', type: 'number', unit: 'W', min: 50, step: 5,
        showWhen: { field: 'pv_array_mode', values: ['array'] }, section: 'pv' },
      { key: 'pv_panels_per_string', label: 'Panels per String', type: 'number', min: 1, step: 1,
        showWhen: { field: 'pv_array_mode', values: ['array'] }, section: 'pv' },
      { key: 'pv_strings', label: 'Strings (per inverter)', type: 'number', min: 1, step: 1,
        showWhen: { field: 'pv_array_mode', values: ['array'] }, section: 'pv' },
      { key: 'pv_voc', label: 'Panel Voc (STC)', type: 'number', unit: 'V', min: 0, step: 0.1,
        showWhen: { field: 'pv_array_mode', values: ['array'] }, section: 'pv' },
      { key: 'pv_vmp', label: 'Panel Vmp (STC)', type: 'number', unit: 'V', min: 0, step: 0.1,
        showWhen: { field: 'pv_array_mode', values: ['array'] }, section: 'pv' },
      { key: 'pv_isc', label: 'Panel Isc (STC)', type: 'number', unit: 'A', min: 0, step: 0.1,
        showWhen: { field: 'pv_array_mode', values: ['array'] }, section: 'pv' },
      { key: 'pv_imp', label: 'Panel Imp (STC)', type: 'number', unit: 'A', min: 0, step: 0.1,
        showWhen: { field: 'pv_array_mode', values: ['array'] }, section: 'pv' },
      { key: 'pv_beta_voc', label: 'Voc Temp Coeff', type: 'number', unit: '%/°C', min: -1, max: 0, step: 0.01,
        showWhen: { field: 'pv_array_mode', values: ['array'] }, section: 'pv' },
      { key: 'pv_gamma_vmp', label: 'Vmp Temp Coeff', type: 'number', unit: '%/°C', min: -1, max: 0, step: 0.01,
        showWhen: { field: 'pv_array_mode', values: ['array'] }, section: 'pv' },
      { key: 'mppt_count', label: 'MPPT Trackers', type: 'number', min: 1, step: 1,
        showWhen: { field: 'pv_array_mode', values: ['array'] }, section: 'pv' },
      { key: 'mppt_min_v', label: 'MPPT Min Voltage', type: 'number', unit: 'V', min: 0, step: 5,
        showWhen: { field: 'pv_array_mode', values: ['array'] }, section: 'pv' },
      { key: 'mppt_max_v', label: 'MPPT Max Voltage', type: 'number', unit: 'V', min: 0, step: 5,
        showWhen: { field: 'pv_array_mode', values: ['array'] }, section: 'pv' },
      { key: 'dc_max_v', label: 'Max DC Input Voltage', type: 'number', unit: 'V', min: 0, step: 10,
        showWhen: { field: 'pv_array_mode', values: ['array'] }, section: 'pv' },
      { key: 'mppt_max_a', label: 'Max Input Current / MPPT', type: 'number', unit: 'A', min: 0, step: 0.5,
        showWhen: { field: 'pv_array_mode', values: ['array'] }, section: 'pv' },
      { key: 'site_temp_min_c', label: 'Site Min Ambient', type: 'number', unit: '°C', min: -40, max: 25, step: 1,
        showWhen: { field: 'pv_array_mode', values: ['array'] }, section: 'pv' },
      { key: 'site_cell_temp_max_c', label: 'Max Cell Temperature', type: 'number', unit: '°C', min: 25, max: 100, step: 1,
        showWhen: { field: 'pv_array_mode', values: ['array'] }, section: 'pv' },
      { key: 'battery_kwh', label: 'Battery Capacity (total)', type: 'number', unit: 'kWh', min: 0, step: 1,
        showWhen: { field: 'inverter_type', values: ['hybrid'] }, section: 'battery' },
      { key: 'battery_dod_pct', label: 'Usable Depth of Discharge', type: 'number', unit: '%', min: 0, max: 100, step: 5,
        showWhen: { field: 'inverter_type', values: ['hybrid'] }, section: 'battery' },
      { key: 'battery_max_charge_kw', label: 'Max Charge Power', type: 'number', unit: 'kW', min: 0, step: 1,
        showWhen: { field: 'inverter_type', values: ['hybrid'] }, section: 'battery' },
      { key: 'battery_max_discharge_kw', label: 'Max Discharge Power', type: 'number', unit: 'kW', min: 0, step: 1,
        showWhen: { field: 'inverter_type', values: ['hybrid'] }, section: 'battery' },
      { key: 'battery_rt_eff', label: 'Round-trip Efficiency', type: 'number', unit: 'p.u.', min: 0.5, max: 1.0, step: 0.01,
        showWhen: { field: 'inverter_type', values: ['hybrid'] }, section: 'battery' },
      { key: 'battery_soc_pct', label: 'State of Charge', type: 'number', unit: '%', min: 0, max: 100, step: 5,
        showWhen: { field: 'inverter_type', values: ['hybrid'] }, section: 'battery' },
      { key: 'battery_chemistry', label: 'Chemistry', type: 'select',
        options: [{ value: 'lfp', label: 'LFP (LiFePO4)' }, { value: 'nmc', label: 'Li-ion NMC' }, { value: 'lead_acid', label: 'Lead-acid' }],
        showWhen: { field: 'inverter_type', values: ['hybrid'] }, section: 'battery' },
      { key: 'battery_nominal_v', label: 'Nominal DC Voltage', type: 'number', unit: 'V', min: 12, step: 1,
        showWhen: { field: 'inverter_type', values: ['hybrid'] }, section: 'battery' },
      { key: 'battery_hour_rating_h', label: 'Hour Rating', type: 'number', unit: 'h', min: 0.5, step: 0.5,
        showWhen: { field: 'inverter_type', values: ['hybrid'] }, section: 'battery' },
      { key: 'battery_mode', label: 'Battery Mode', type: 'select', options: ['auto', 'charging', 'discharging', 'idle'],
        showWhen: { field: 'inverter_type', values: ['hybrid'] }, section: 'battery' },
      { key: 'fault_contribution_pu', label: 'Fault Contribution', type: 'number', unit: '×Irated', min: 1.0, max: 2.0, step: 0.1, section: 'fault' },
      { key: 'irradiance_pct', label: 'Irradiance', type: 'number', unit: '%', min: 0, max: 100, step: 5 },
      { key: 'dispatch_priority', label: 'Dispatch Priority', type: 'number', min: 1, max: 10, step: 1, section: 'loadflow' },
      { key: 'cost_per_mwh', label: 'Marginal Cost', type: 'number', unit: '/MWh', min: 0, step: 5, section: 'loadflow' },
      { key: 'dispatch_mode', label: 'Dispatch Mode', type: 'select', options: ['must_run', 'merit_order', 'standby'], section: 'loadflow' },
      { key: 'ibr_ctrl', label: 'Converter Model (Stability)', type: 'select',
        options: [
          { value: 'frozen', label: 'Frozen (constant admittance)' },
          { value: 'grid_following', label: 'Grid-following (GFL)' },
          { value: 'grid_forming', label: 'Grid-forming (GFM)' },
        ], section: 'stability' },
      { key: 'ibr_imax_pu', label: 'Current Limit', type: 'number', unit: '×Irated', min: 1.0, max: 2.0, step: 0.05, section: 'stability',
        showWhen: { field: 'ibr_ctrl', values: ['grid_following', 'grid_forming'] } },
      { key: 'ibr_inertia_h_s', label: 'Synthetic Inertia H', type: 'number', unit: 's', min: 0, step: 0.5, section: 'stability',
        showWhen: { field: 'ibr_ctrl', values: ['grid_forming'] } },
      { key: 'ibr_pf_droop_pct', label: 'P-f Droop', type: 'number', unit: '%', min: 0.5, max: 20, step: 0.5, section: 'stability',
        showWhen: { field: 'ibr_ctrl', values: ['grid_forming'] } },
      { key: 'ibr_xf_pu', label: 'Coupling Reactance Xf', type: 'number', unit: 'p.u.', min: 0.02, max: 0.5, step: 0.01, section: 'stability',
        showWhen: { field: 'ibr_ctrl', values: ['grid_forming'] } },
      { key: 'ibr_ffr_droop_pct', label: 'Fast Freq Response Droop', type: 'number', unit: '%', min: 0, max: 20, step: 0.5, section: 'stability',
        showWhen: { field: 'ibr_ctrl', values: ['grid_following'] } },
      { key: 'ibr_qv_gain', label: 'Voltage Support Gain k', type: 'number', unit: 'p.u.', min: 0, max: 10, step: 0.5, section: 'stability',
        showWhen: { field: 'ibr_ctrl', values: ['grid_following'] } },
      { key: 'ibr_p_headroom_pct', label: 'Active Power Headroom', type: 'number', unit: '%', min: 0, max: 100, step: 5, section: 'stability',
        showWhen: { field: 'ibr_ctrl', values: ['grid_following'] } },
      { key: 'ibr_uv_pu', label: 'Ride-through UV Trip', type: 'number', unit: 'p.u.', min: 0, max: 1, step: 0.05, section: 'protection',
        showWhen: { field: 'ibr_ctrl', values: ['grid_following', 'grid_forming'] } },
      { key: 'ibr_uf_hz', label: 'IBR Under-freq Trip', type: 'number', unit: 'Hz', min: 0, step: 0.1, section: 'protection',
        showWhen: { field: 'ibr_ctrl', values: ['grid_following', 'grid_forming'] } },
      { key: 'ibr_of_hz', label: 'IBR Over-freq Trip', type: 'number', unit: 'Hz', min: 0, step: 0.1, section: 'protection',
        showWhen: { field: 'ibr_ctrl', values: ['grid_following', 'grid_forming'] } },
      { key: 'ibr_rocof_hzs', label: 'IBR ROCOF Trip', type: 'number', unit: 'Hz/s', min: 0, step: 0.1, section: 'protection',
        showWhen: { field: 'ibr_ctrl', values: ['grid_following', 'grid_forming'] } },
      { key: 'ibr_oos_deg', label: 'IBR Out-of-step Trip', type: 'number', unit: '°', min: 0, max: 180, step: 5, section: 'protection',
        showWhen: { field: 'ibr_ctrl', values: ['grid_forming'] } },
      { key: 'ibr_trip_delay_s', label: 'Ride-through Delay', type: 'number', unit: 's', min: 0, step: 0.05, section: 'protection',
        showWhen: { field: 'ibr_ctrl', values: ['grid_following', 'grid_forming'] } },
    ],
  },

  wind_turbine: {
    name: 'Wind Turbine',
    label: 'Wind Turbine Generator',
    category: 'sources',
    ports: [{ id: 'out', side: 'bottom', offset: 0 }],
    width: 60,
    height: 55,
    defaults: {
      name: 'WTG',
      rated_mva: 2.0,
      voltage_kv: 0.69,
      turbine_type: 'type3_dfig',
      xd_pp: 0.20,
      x_r_ratio: 30,
      power_factor: 0.95,
      num_turbines: 1,
      fault_contribution_pu: 1.1,
      wind_speed_pct: 100,
      dispatch_priority: 1,
      cost_per_mwh: 0,
      dispatch_mode: 'must_run',
      ibr_ctrl: 'frozen',
      ibr_imax_pu: 1.2,
      ibr_inertia_h_s: 3.0,
      ibr_pf_droop_pct: 5,
      ibr_xf_pu: 0.15,
      ibr_ffr_droop_pct: 0,
      ibr_qv_gain: 2.0,
      ibr_p_headroom_pct: 0,
      ibr_uv_pu: 0,
      ibr_uf_hz: 0,
      ibr_of_hz: 0,
      ibr_rocof_hzs: 0,
      ibr_oos_deg: 0,
      ibr_trip_delay_s: 0.2,
    },
    fields: [
      { key: 'name', label: 'Name', type: 'text' },
      { key: 'rated_mva', label: 'Rating (per turbine)', type: 'number', unit: 'MVA', unitOptions: [{ label: 'MVA', mult: 1 }, { label: 'kVA', mult: 0.001 }] },
      { key: 'voltage_kv', label: 'Voltage', type: 'number', unit: 'kV', unitOptions: [{ label: 'kV', mult: 1 }, { label: 'V', mult: 0.001 }] },
      { key: 'turbine_type', label: 'Turbine Type', type: 'select', options: ['type1_scig', 'type2_wrig', 'type3_dfig', 'type4_frc'] },
      { key: 'power_factor', label: 'Power Factor', type: 'number', min: -1, max: 1, step: 0.01 },
      { key: 'num_turbines', label: 'No. of Turbines (× rating)', type: 'number', min: 1, step: 1 },
      { key: 'xd_pp', label: "Xd'' (sub-transient)", type: 'number', unit: 'p.u.', min: 0.05, max: 1.0, step: 0.01, section: 'fault' },
      { key: 'x_r_ratio', label: 'X/R Ratio', type: 'number', min: 1, step: 1, section: 'fault' },
      { key: 'fault_contribution_pu', label: 'Fault Contribution', type: 'number', unit: '×Irated', min: 1.0, max: 6.0, step: 0.1, section: 'fault' },
      { key: 'wind_speed_pct', label: 'Wind Output', type: 'number', unit: '%', min: 0, max: 100, step: 5 },
      { key: 'dispatch_priority', label: 'Dispatch Priority', type: 'number', min: 1, max: 10, step: 1, section: 'loadflow' },
      { key: 'cost_per_mwh', label: 'Marginal Cost', type: 'number', unit: '/MWh', min: 0, step: 5, section: 'loadflow' },
      { key: 'dispatch_mode', label: 'Dispatch Mode', type: 'select', options: ['must_run', 'merit_order', 'standby'], section: 'loadflow' },
      { key: 'ibr_ctrl', label: 'Converter Model (Stability)', type: 'select',
        options: [
          { value: 'frozen', label: 'Frozen (constant admittance)' },
          { value: 'grid_following', label: 'Grid-following (GFL)' },
          { value: 'grid_forming', label: 'Grid-forming (GFM)' },
        ], section: 'stability', showWhen: { field: 'turbine_type', values: ['type4_frc'] } },
      { key: 'ibr_imax_pu', label: 'Current Limit', type: 'number', unit: '×Irated', min: 1.0, max: 2.0, step: 0.05, section: 'stability',
        showWhen: { field: 'ibr_ctrl', values: ['grid_following', 'grid_forming'] } },
      { key: 'ibr_inertia_h_s', label: 'Synthetic Inertia H', type: 'number', unit: 's', min: 0, step: 0.5, section: 'stability',
        showWhen: { field: 'ibr_ctrl', values: ['grid_forming'] } },
      { key: 'ibr_pf_droop_pct', label: 'P-f Droop', type: 'number', unit: '%', min: 0.5, max: 20, step: 0.5, section: 'stability',
        showWhen: { field: 'ibr_ctrl', values: ['grid_forming'] } },
      { key: 'ibr_xf_pu', label: 'Coupling Reactance Xf', type: 'number', unit: 'p.u.', min: 0.02, max: 0.5, step: 0.01, section: 'stability',
        showWhen: { field: 'ibr_ctrl', values: ['grid_forming'] } },
      { key: 'ibr_ffr_droop_pct', label: 'Fast Freq Response Droop', type: 'number', unit: '%', min: 0, max: 20, step: 0.5, section: 'stability',
        showWhen: { field: 'ibr_ctrl', values: ['grid_following'] } },
      { key: 'ibr_qv_gain', label: 'Voltage Support Gain k', type: 'number', unit: 'p.u.', min: 0, max: 10, step: 0.5, section: 'stability',
        showWhen: { field: 'ibr_ctrl', values: ['grid_following'] } },
      { key: 'ibr_p_headroom_pct', label: 'Active Power Headroom', type: 'number', unit: '%', min: 0, max: 100, step: 5, section: 'stability',
        showWhen: { field: 'ibr_ctrl', values: ['grid_following'] } },
      { key: 'ibr_uv_pu', label: 'Ride-through UV Trip', type: 'number', unit: 'p.u.', min: 0, max: 1, step: 0.05, section: 'protection',
        showWhen: { field: 'ibr_ctrl', values: ['grid_following', 'grid_forming'] } },
      { key: 'ibr_uf_hz', label: 'IBR Under-freq Trip', type: 'number', unit: 'Hz', min: 0, step: 0.1, section: 'protection',
        showWhen: { field: 'ibr_ctrl', values: ['grid_following', 'grid_forming'] } },
      { key: 'ibr_of_hz', label: 'IBR Over-freq Trip', type: 'number', unit: 'Hz', min: 0, step: 0.1, section: 'protection',
        showWhen: { field: 'ibr_ctrl', values: ['grid_following', 'grid_forming'] } },
      { key: 'ibr_rocof_hzs', label: 'IBR ROCOF Trip', type: 'number', unit: 'Hz/s', min: 0, step: 0.1, section: 'protection',
        showWhen: { field: 'ibr_ctrl', values: ['grid_following', 'grid_forming'] } },
      { key: 'ibr_oos_deg', label: 'IBR Out-of-step Trip', type: 'number', unit: '°', min: 0, max: 180, step: 5, section: 'protection',
        showWhen: { field: 'ibr_ctrl', values: ['grid_forming'] } },
      { key: 'ibr_trip_delay_s', label: 'Ride-through Delay', type: 'number', unit: 's', min: 0, step: 0.05, section: 'protection',
        showWhen: { field: 'ibr_ctrl', values: ['grid_following', 'grid_forming'] } },
    ],
  },

  battery: {
    name: 'Battery Storage',
    label: 'Battery Energy Storage (BESS)',
    category: 'sources',
    ports: [{ id: 'out', side: 'bottom', offset: 0 }],
    width: 60,
    height: 50,
    defaults: {
      name: 'BESS',
      rated_kva: 100,
      voltage_kv: 0.4,
      power_factor: 1.0,
      battery_kwh: 200,
      battery_dod_pct: 90,
      battery_max_charge_kw: 100,
      battery_max_discharge_kw: 100,
      battery_rt_eff: 0.95,
      battery_soc_pct: 100,
      battery_chemistry: 'lfp',
      battery_nominal_v: 48,
      battery_hour_rating_h: 1,
      battery_mode: 'auto',
      var_mode: 'power_factor',
      v_setpoint_pu: 1.0,
      fault_contribution_pu: 1.1,
      dispatch_priority: 1,
      cost_per_mwh: 50,
      ibr_ctrl: 'frozen',
      ibr_imax_pu: 1.2,
      ibr_inertia_h_s: 3.0,
      ibr_pf_droop_pct: 5,
      ibr_xf_pu: 0.15,
      ibr_ffr_droop_pct: 0,
      ibr_qv_gain: 2.0,
      ibr_uv_pu: 0,
      ibr_uf_hz: 0,
      ibr_of_hz: 0,
      ibr_rocof_hzs: 0,
      ibr_oos_deg: 0,
      ibr_trip_delay_s: 0.2,
    },
    fields: [
      { key: 'name', label: 'Name', type: 'text' },
      { key: 'rated_kva', label: 'Inverter Rating', type: 'number', unit: 'kVA', unitOptions: [{ label: 'kVA', mult: 1 }, { label: 'MVA', mult: 1000 }] },
      { key: 'voltage_kv', label: 'Voltage', type: 'number', unit: 'kV', unitOptions: [{ label: 'kV', mult: 1 }, { label: 'V', mult: 0.001 }] },
      { key: 'power_factor', label: 'Power Factor', type: 'number', min: -1, max: 1, step: 0.01 },
      { key: 'battery_kwh', label: 'Battery Capacity', type: 'number', unit: 'kWh', min: 0, step: 1, section: 'battery' },
      { key: 'battery_dod_pct', label: 'Usable Depth of Discharge', type: 'number', unit: '%', min: 0, max: 100, step: 5, section: 'battery' },
      { key: 'battery_max_charge_kw', label: 'Max Charge Power', type: 'number', unit: 'kW', min: 0, step: 1, section: 'battery' },
      { key: 'battery_max_discharge_kw', label: 'Max Discharge Power', type: 'number', unit: 'kW', min: 0, step: 1, section: 'battery' },
      { key: 'battery_rt_eff', label: 'Round-trip Efficiency', type: 'number', unit: 'p.u.', min: 0.5, max: 1.0, step: 0.01, section: 'battery' },
      { key: 'battery_soc_pct', label: 'State of Charge', type: 'number', unit: '%', min: 0, max: 100, step: 5, section: 'battery' },
      { key: 'battery_chemistry', label: 'Chemistry', type: 'select',
        options: [{ value: 'lfp', label: 'LFP (LiFePO4)' }, { value: 'nmc', label: 'Li-ion NMC' }, { value: 'lead_acid', label: 'Lead-acid' }], section: 'battery' },
      { key: 'battery_nominal_v', label: 'Nominal DC Voltage', type: 'number', unit: 'V', min: 12, step: 1, section: 'battery' },
      { key: 'battery_hour_rating_h', label: 'Hour Rating', type: 'number', unit: 'h', min: 0.5, step: 0.5, section: 'battery' },
      { key: 'battery_mode', label: 'Battery Mode', type: 'select', options: ['auto', 'charging', 'discharging', 'idle'], section: 'battery' },
      { key: 'var_mode', label: 'Reactive Control', type: 'select', section: 'loadflow', options: [
        { value: 'power_factor', label: 'Follow power factor' },
        { value: 'voltage', label: 'Voltage regulating' },
        { value: 'unity', label: 'Unity (no vars)' },
      ] },
      { key: 'v_setpoint_pu', label: 'Voltage Setpoint', type: 'number', unit: 'pu', min: 0.9, max: 1.1,
        step: 0.005, section: 'loadflow', showWhen: { field: 'var_mode', values: ['voltage'] } },
      { key: 'fault_contribution_pu', label: 'Fault Contribution', type: 'number', unit: '×Irated', min: 1.0, max: 2.0, step: 0.1, section: 'fault' },
      { key: 'dispatch_priority', label: 'Dispatch Priority', type: 'number', min: 1, max: 10, step: 1, section: 'loadflow' },
      { key: 'cost_per_mwh', label: 'Marginal Cost', type: 'number', unit: '/MWh', min: 0, step: 5, section: 'loadflow' },
      { key: 'ibr_ctrl', label: 'Converter Model (Stability)', type: 'select',
        options: [
          { value: 'frozen', label: 'Frozen (constant admittance)' },
          { value: 'grid_following', label: 'Grid-following (GFL)' },
          { value: 'grid_forming', label: 'Grid-forming (GFM)' },
        ], section: 'stability' },
      { key: 'ibr_imax_pu', label: 'Current Limit', type: 'number', unit: '×Irated', min: 1.0, max: 2.0, step: 0.05, section: 'stability',
        showWhen: { field: 'ibr_ctrl', values: ['grid_following', 'grid_forming'] } },
      { key: 'ibr_inertia_h_s', label: 'Synthetic Inertia H', type: 'number', unit: 's', min: 0, step: 0.5, section: 'stability',
        showWhen: { field: 'ibr_ctrl', values: ['grid_forming'] } },
      { key: 'ibr_pf_droop_pct', label: 'P-f Droop', type: 'number', unit: '%', min: 0.5, max: 20, step: 0.5, section: 'stability',
        showWhen: { field: 'ibr_ctrl', values: ['grid_forming'] } },
      { key: 'ibr_xf_pu', label: 'Coupling Reactance Xf', type: 'number', unit: 'p.u.', min: 0.02, max: 0.5, step: 0.01, section: 'stability',
        showWhen: { field: 'ibr_ctrl', values: ['grid_forming'] } },
      { key: 'ibr_ffr_droop_pct', label: 'Fast Freq Response Droop', type: 'number', unit: '%', min: 0, max: 20, step: 0.5, section: 'stability',
        showWhen: { field: 'ibr_ctrl', values: ['grid_following'] } },
      { key: 'ibr_qv_gain', label: 'Voltage Support Gain k', type: 'number', unit: 'p.u.', min: 0, max: 10, step: 0.5, section: 'stability',
        showWhen: { field: 'ibr_ctrl', values: ['grid_following'] } },
      { key: 'ibr_uv_pu', label: 'Ride-through UV Trip', type: 'number', unit: 'p.u.', min: 0, max: 1, step: 0.05, section: 'protection',
        showWhen: { field: 'ibr_ctrl', values: ['grid_following', 'grid_forming'] } },
      { key: 'ibr_uf_hz', label: 'IBR Under-freq Trip', type: 'number', unit: 'Hz', min: 0, step: 0.1, section: 'protection',
        showWhen: { field: 'ibr_ctrl', values: ['grid_following', 'grid_forming'] } },
      { key: 'ibr_of_hz', label: 'IBR Over-freq Trip', type: 'number', unit: 'Hz', min: 0, step: 0.1, section: 'protection',
        showWhen: { field: 'ibr_ctrl', values: ['grid_following', 'grid_forming'] } },
      { key: 'ibr_rocof_hzs', label: 'IBR ROCOF Trip', type: 'number', unit: 'Hz/s', min: 0, step: 0.1, section: 'protection',
        showWhen: { field: 'ibr_ctrl', values: ['grid_following', 'grid_forming'] } },
      { key: 'ibr_oos_deg', label: 'IBR Out-of-step Trip', type: 'number', unit: '°', min: 0, max: 180, step: 5, section: 'protection',
        showWhen: { field: 'ibr_ctrl', values: ['grid_forming'] } },
      { key: 'ibr_trip_delay_s', label: 'Ride-through Delay', type: 'number', unit: 's', min: 0, step: 0.05, section: 'protection',
        showWhen: { field: 'ibr_ctrl', values: ['grid_following', 'grid_forming'] } },
    ],
  },

  // --- Distribution ---
  bus: {
    name: 'Bus',
    category: 'distribution',
    ports: [
      // Base ports — additional ports are generated dynamically based on busWidth
      { id: 'top', side: 'top', offset: 0 },
      { id: 'bottom', side: 'bottom', offset: 0 },
      { id: 'left', side: 'left', offset: 0 },
      { id: 'right', side: 'right', offset: 0 },
    ],
    dynamicPorts: true, // flag indicating ports are generated at runtime
    width: 120,
    height: 10,
    defaults: {
      name: 'Bus',
      system: 'ac',
      voltage_kv: 11,
      voltage_dc_v: 125,
      bus_type: 'PQ',
      busWidth: 120,
      working_distance_mm: 455,
      arc_flash_method: 'IEEE 1584-2018',
      equipment_class: 'auto',
      conductor_gap_mm: 0,
      electrode_config: 'VCB',
      enclosure_size_mm: 0,
      enclosure_height_mm: 0,
      enclosure_depth_mm: 0,
      soil_type: 'custom',
      soil_resistivity: 100,
      crushed_rock_resistivity: 2500,
      crushed_rock_depth: 0.15,
      two_layer_soil: 'off',
      soil_resistivity_lower: 100,
      upper_layer_thickness: 3.0,
      grid_length: 30,
      grid_width: 30,
      grid_depth: 0.5,
      num_conductors_x: 6,
      num_conductors_y: 6,
      rod_length_preset: 'custom',
      ground_rod_length: 3.0,
      num_ground_rods: 20,
      conductor_material: 'copper_hard',
      conductor_area_mm2: 70,
      grid_joint_type: 'exothermic',
      current_split_factor: 1.0,
      fault_duration: 0.5,
      fault_clearing_time: 0.5,
      ambient_temp: 40,
      body_weight: 70,
    },
    fields: [
      { key: 'name', label: 'Name', type: 'text' },
      { key: 'system', label: 'System', type: 'select', options: ['ac', 'dc'] },
      { key: 'voltage_kv', label: 'Voltage', type: 'number', unit: 'kV', unitOptions: [{ label: 'kV', mult: 1 }, { label: 'V', mult: 0.001 }], showWhen: { field: 'system', values: ['ac'] } },
      { key: 'voltage_dc_v', label: 'DC Voltage', type: 'number', unit: 'Vdc', min: 0, showWhen: { field: 'system', values: ['dc'] } },
      { key: 'dc_bolted_fault_ka', label: 'DC Fault Current (0 = from DC short circuit)', type: 'number', unit: 'kA', min: 0, step: 0.1, section: 'arcflash', showWhen: { field: 'system', values: ['dc'] } },
      { key: 'bus_type', label: 'Bus Type', type: 'select', options: ['PQ', 'PV', 'Swing'], showWhen: { field: 'system', values: ['ac'] } },
      { key: 'busWidth', label: 'Width', type: 'number', unit: 'px', min: 60, step: 20 },
      { key: 'arc_flash_method', label: 'Arc Flash Method', type: 'select', options: ['IEEE 1584-2018', 'IEEE 1584-2002'], section: 'arcflash' },
      { key: 'working_distance_mm', label: 'Working Distance', type: 'number', unit: 'mm', min: 300, step: 5, section: 'arcflash' },
      { key: 'equipment_class', label: 'Equipment Class', type: 'select', options: ['auto', 'lv_switchgear', 'lv_mcc_panel', 'lv_cable', 'mv_switchgear_5kv', 'mv_switchgear_15kv', 'open_air'], section: 'arcflash' },
      { key: 'conductor_gap_mm', label: 'Conductor Gap (0 = auto)', type: 'number', unit: 'mm', min: 0, step: 1, section: 'arcflash' },
      { key: 'electrode_config', label: 'Electrode Config', type: 'select', options: ['VCB', 'VCBB', 'HCB', 'VOA', 'HOA'], section: 'arcflash' },
      { key: 'enclosure_size_mm', label: 'Enclosure Width (0 = auto, 2018 only)', type: 'number', unit: 'mm', min: 0, step: 10, section: 'arcflash' },
      { key: 'enclosure_height_mm', label: 'Enclosure Height (0 = auto, 2018 only)', type: 'number', unit: 'mm', min: 0, step: 10, section: 'arcflash' },
      { key: 'enclosure_depth_mm', label: 'Enclosure Depth (0 = auto, 2018 only)', type: 'number', unit: 'mm', min: 0, step: 10, section: 'arcflash' },
      { key: 'system_grounded', label: 'System Grounding', type: 'select', options: ['unknown', 'grounded', 'ungrounded'], section: 'arcflash' },
      // A project earth grid (earthgrid.js) replaces the bus's own grid, soil,
      // surface, conductor, rod and body-weight fields below (hidden while set).
      { key: 'earth_grid_id', label: 'Earth Grid', type: 'earth_grid_select', section: 'grounding' },
      { key: 'design_earth_fault_ka', label: 'Design Earth-Fault Current', type: 'number', unit: 'kA', min: 0, step: 0.1, placeholder: 'from the fault study', clearable: true, section: 'grounding', showWhen: { field: 'earth_grid_id', empty: false } },
      { key: 'soil_type', label: 'Soil Type', type: 'select', section: 'grounding', showWhen: EG_NONE, options: [
        { value: 'custom', label: 'Custom (use value below)' },
        { value: 'wet_clay', label: 'Wet clay (~50 Ω·m)' },
        { value: 'moist_soil', label: 'Moist soil (~100 Ω·m)' },
        { value: 'sandy_clay', label: 'Sandy clay (~150 Ω·m)' },
        { value: 'gravel_sand', label: 'Gravel / sand (~1000 Ω·m)' },
        { value: 'rock', label: 'Rock (~3000 Ω·m)' },
      ] },
      { key: 'soil_resistivity', label: 'Soil Resistivity', type: 'number', unit: 'Ω·m', section: 'grounding', showWhen: EG_NONE },
      { key: 'crushed_rock_resistivity', label: 'Surface Layer Resistivity', type: 'number', unit: 'Ω·m', section: 'grounding', showWhen: EG_NONE },
      { key: 'crushed_rock_depth', label: 'Surface Layer Depth', type: 'number', unit: 'm', step: 0.01, section: 'grounding', showWhen: EG_NONE },
      { key: 'two_layer_soil', label: 'Two-Layer Soil Model', type: 'select', options: ['off', 'on'], section: 'grounding', showWhen: EG_NONE },
      { key: 'soil_resistivity_lower', label: 'Lower Layer Resistivity (ρ₂)', type: 'number', unit: 'Ω·m', section: 'grounding', showWhen: { field: 'earth_grid_id', empty: true, also: { field: 'two_layer_soil', values: ['on'] } } },
      { key: 'upper_layer_thickness', label: 'Upper Layer Thickness (h₁)', type: 'number', unit: 'm', step: 0.1, section: 'grounding', showWhen: { field: 'earth_grid_id', empty: true, also: { field: 'two_layer_soil', values: ['on'] } } },
      { key: 'grid_length', label: 'Grid Length', type: 'number', unit: 'm', section: 'grounding', showWhen: EG_NONE },
      { key: 'grid_width', label: 'Grid Width', type: 'number', unit: 'm', section: 'grounding', showWhen: EG_NONE },
      { key: 'grid_depth', label: 'Grid Depth', type: 'number', unit: 'm', section: 'grounding', showWhen: EG_NONE },
      { key: 'num_conductors_x', label: 'Conductors (X)', type: 'number', section: 'grounding', showWhen: EG_NONE },
      { key: 'num_conductors_y', label: 'Conductors (Y)', type: 'number', section: 'grounding', showWhen: EG_NONE },
      { key: 'conductor_material', label: 'Conductor Material', type: 'select', section: 'grounding', showWhen: EG_NONE, options: GROUNDING_CONDUCTOR_MATERIALS },
      { key: 'conductor_area_mm2', label: 'Conductor Size', type: 'number', unit: 'mm²', step: 1, min: 1, section: 'grounding', showWhen: EG_NONE },
      { key: 'grid_joint_type', label: 'Grid Joints', type: 'select', section: 'grounding', showWhen: EG_NONE, options: [
        { value: 'exothermic', label: 'Exothermic (welded)' },
        { value: 'brazed', label: 'Brazed (450 °C)' },
        { value: 'pressure', label: 'Pressure connector (350 °C)' },
        { value: 'bolted', label: 'Bolted (250 °C)' },
      ] },
      { key: 'num_ground_rods', label: 'Ground Rods', type: 'number', section: 'grounding', showWhen: EG_NONE },
      { key: 'rod_length_preset', label: 'Rod Length Preset', type: 'select', section: 'grounding', showWhen: EG_NONE, options: [
        { value: 'custom', label: 'Custom (use value below)' },
        { value: '2.4', label: '2.4 m (8 ft)' },
        { value: '3.0', label: '3.0 m' },
        { value: '6.0', label: '6.0 m' },
      ] },
      { key: 'ground_rod_length', label: 'Rod Length', type: 'number', unit: 'm', step: 0.1, section: 'grounding', showWhen: EG_NONE },
      { key: 'fault_duration', label: 'Fault Duration (shock, t_s)', type: 'number', unit: 's', step: 0.05, section: 'grounding' },
      { key: 'fault_clearing_time', label: 'Clearing Time (conductor, t_c)', type: 'number', unit: 's', step: 0.05, section: 'grounding' },
      { key: 'current_split_factor', label: 'Current Split Factor (S_f)', type: 'number', step: 0.05, section: 'grounding' },
      { key: 'ambient_temp', label: 'Ambient Temperature', type: 'number', unit: '°C', section: 'grounding' },
      { key: 'body_weight', label: 'Body Weight', type: 'select', section: 'grounding', showWhen: EG_NONE, options: [
        { value: 50, label: '50 kg' },
        { value: 70, label: '70 kg' },
      ] },
    ],
  },
  transformer: {
    name: 'Transformer',
    category: 'distribution',
    ports: [
      { id: 'primary', side: 'top', offset: 0 },
      { id: 'secondary', side: 'bottom', offset: 0 },
    ],
    width: 60,
    height: 70,
    defaults: {
      name: 'Xfmr',
      standard_type: '',
      rated_mva: 10,
      voltage_hv_kv: 33,
      voltage_lv_kv: 11,
      z_percent: 8,
      x_r_ratio: 10,
      tap_mode: 'fixed',
      tap_percent: 0,
      tap_min_pct: -10,
      tap_max_pct: 10,
      tap_step_pct: 1.25,
      v_target_pu: 1.0,
      regulated_side: 'lv',
      vector_group: 'Dyn11',
      winding_config: 'step_down',
      grounding_hv: 'ungrounded',
      grounding_hv_resistance: 0,
      grounding_hv_reactance: 0,
      grounding_lv: 'solidly_grounded',
      grounding_lv_resistance: 0,
      grounding_lv_reactance: 0,
      core_construction: 'three_limb',
      z0m_pu: 0,
      z0_z1_ratio: 0,
      earthing_system: 'TN-S',
      earth_electrode_r_source: 1.0,
      earth_electrode_r_installation: 20.0,
    },
    fields: [
      { key: 'name', label: 'Name', type: 'text' },
      { key: 'standard_type', label: 'Standard Type', type: 'standard_select', library: 'transformer' },
      { key: 'winding_config', label: 'Configuration', type: 'select', options: ['step_down', 'step_up'] },
      { key: 'rated_mva', label: 'Rating', type: 'number', unit: 'MVA', unitOptions: [{ label: 'MVA', mult: 1 }, { label: 'kVA', mult: 0.001 }] },
      { key: 'voltage_hv_kv', label: 'HV Voltage', type: 'number', unit: 'kV', unitOptions: [{ label: 'kV', mult: 1 }, { label: 'V', mult: 0.001 }] },
      { key: 'voltage_lv_kv', label: 'LV Voltage', type: 'number', unit: 'kV', unitOptions: [{ label: 'kV', mult: 1 }, { label: 'V', mult: 0.001 }] },
      { key: 'z_percent', label: 'Z%', type: 'number', unit: '%', section: 'fault' },
      { key: 'x_r_ratio', label: 'X/R Ratio', type: 'number', section: 'fault' },
      { key: 'failure_rate_per_yr', label: 'Failure Rate', type: 'number', unit: '/yr', min: 0, step: 0.005, section: 'reliability' },
      { key: 'repair_time_h', label: 'Repair Time', type: 'number', unit: 'h', min: 0, step: 1, section: 'reliability' },
      { key: 'tap_mode', label: 'Tap Changer', type: 'select', options: [{ value: 'fixed', label: 'Fixed tap' }, { value: 'regulating', label: 'OLTC (regulating)' }], section: 'loadflow' },
      { key: 'tap_percent', label: 'Tap Position', type: 'number', unit: '%', section: 'loadflow' },
      { key: 'regulated_side', label: 'Regulated Side', type: 'select', options: [{ value: 'lv', label: 'LV' }, { value: 'hv', label: 'HV' }], section: 'loadflow', showWhen: { field: 'tap_mode', values: ['regulating'] } },
      { key: 'v_target_pu', label: 'Target Voltage', type: 'number', unit: 'pu', min: 0.9, max: 1.1, step: 0.005, section: 'loadflow', showWhen: { field: 'tap_mode', values: ['regulating'] } },
      { key: 'tap_min_pct', label: 'Tap Min', type: 'number', unit: '%', section: 'loadflow', showWhen: { field: 'tap_mode', values: ['regulating'] } },
      { key: 'tap_max_pct', label: 'Tap Max', type: 'number', unit: '%', section: 'loadflow', showWhen: { field: 'tap_mode', values: ['regulating'] } },
      { key: 'tap_step_pct', label: 'Tap Step', type: 'number', unit: '%', section: 'loadflow', showWhen: { field: 'tap_mode', values: ['regulating'] } },
      { key: 'vector_group', label: 'Vector Group', type: 'select', options: ['Dyn11', 'Dyn1', 'Dyn5', 'YNyn0', 'YNd11', 'YNd1', 'YNd5', 'Yyn0', 'Yzn11', 'Yzn1', 'Dd0', 'Dd6'] },
      { key: 'grounding_hv', label: 'HV Grounding', type: 'select', options: ['ungrounded', 'solidly_grounded', 'low_resistance', 'high_resistance', 'reactance_grounded'],
        showWhen: { field: 'vector_group', match: /^YN/i }, section: 'grounding' },
      { key: 'grounding_hv_resistance', label: 'HV Ground R', type: 'number', unit: 'Ω',
        showWhen: { field: 'grounding_hv', values: ['low_resistance', 'high_resistance'] }, section: 'grounding' },
      { key: 'grounding_hv_reactance', label: 'HV Ground X', type: 'number', unit: 'Ω',
        showWhen: { field: 'grounding_hv', values: ['reactance_grounded'] }, section: 'grounding' },
      { key: 'grounding_lv', label: 'LV Grounding', type: 'select', options: ['ungrounded', 'solidly_grounded', 'low_resistance', 'high_resistance', 'reactance_grounded'],
        showWhen: { field: 'vector_group', match: /[yY][nN]|[zZ][nN]/i, side: 'lv' }, section: 'grounding' },
      { key: 'grounding_lv_resistance', label: 'LV Ground R', type: 'number', unit: 'Ω',
        showWhen: { field: 'grounding_lv', values: ['low_resistance', 'high_resistance'] }, section: 'grounding' },
      { key: 'grounding_lv_reactance', label: 'LV Ground X', type: 'number', unit: 'Ω',
        showWhen: { field: 'grounding_lv', values: ['reactance_grounded'] }, section: 'grounding' },
      { key: 'core_construction', label: 'Core Construction', type: 'select',
        options: ['three_limb', 'five_limb', 'shell', 'single_phase_bank'],
        showWhen: { field: 'vector_group', match: /[yz]/i }, section: 'grounding' },
      { key: 'z0m_pu', label: 'Z₀ₘ override', type: 'number', unit: 'pu',
        showWhen: { field: 'vector_group', match: /[yz]/i }, section: 'grounding' },
      { key: 'z0_z1_ratio', label: 'Z₀/Z₁ Ratio', type: 'number', min: 0, max: 3, step: 0.05, section: 'fault' },
      { key: 'earthing_system', label: 'Earthing System (LV)', type: 'select',
        options: ['TN-S', 'TN-C', 'TN-C-S', 'TT', 'IT'],
        showWhen: { field: 'voltage_lv_kv', max: 1.0 }, section: 'grounding' },
      { key: 'earth_electrode_r_source', label: 'Source Earth R_B', type: 'number', unit: 'Ω',
        showWhen: { field: 'earthing_system', values: ['TT', 'IT'] }, section: 'grounding' },
      { key: 'earth_electrode_r_installation', label: 'Installation Earth R_A', type: 'number', unit: 'Ω',
        showWhen: { field: 'earthing_system', values: ['TT'] }, section: 'grounding' },
    ],
  },
  autotransformer: {
    name: 'Autotransformer',
    category: 'distribution',
    ports: [
      { id: 'primary', side: 'top', offset: 0 },
      { id: 'secondary', side: 'bottom', offset: 0 },
      { id: 'tertiary', side: 'right', offset: 0 },
    ],
    width: 60,
    height: 72,
    defaults: {
      name: 'AutoTX',
      windings: 2,
      rated_mva: 20,
      voltage_hv_kv: 132,
      voltage_lv_kv: 66,
      voltage_tv_kv: 11,
      z_percent: 8,
      z_ht_percent: 26,
      z_lt_percent: 16,
      x_r_ratio: 30,
      tap_mode: 'fixed',
      tap_percent: 0,
      tap_min_pct: -10,
      tap_max_pct: 10,
      tap_step_pct: 1.25,
      v_target_pu: 1.0,
      regulated_side: 'lv',
    },
    fields: [
      { key: 'name', label: 'Name', type: 'text' },
      { key: 'windings', label: 'Windings', type: 'select', options: [{ value: 2, label: '2-winding' }, { value: 3, label: '3-winding (+ tertiary)' }] },
      { key: 'rated_mva', label: 'Rating', type: 'number', unit: 'MVA', unitOptions: [{ label: 'MVA', mult: 1 }, { label: 'kVA', mult: 0.001 }] },
      { key: 'voltage_hv_kv', label: 'HV (series) Voltage', type: 'number', unit: 'kV' },
      { key: 'voltage_lv_kv', label: 'LV (common) Voltage', type: 'number', unit: 'kV' },
      { key: 'voltage_tv_kv', label: 'Tertiary Voltage', type: 'number', unit: 'kV', showWhen: { field: 'windings', values: [3, '3'] } },
      { key: 'z_percent', label: 'Z HV-LV %', type: 'number', unit: '%', section: 'fault' },
      { key: 'z_ht_percent', label: 'Z HV-TV %', type: 'number', unit: '%', section: 'fault', showWhen: { field: 'windings', values: [3, '3'] } },
      { key: 'z_lt_percent', label: 'Z LV-TV %', type: 'number', unit: '%', section: 'fault', showWhen: { field: 'windings', values: [3, '3'] } },
      { key: 'x_r_ratio', label: 'X/R Ratio', type: 'number', section: 'fault' },
      { key: 'tap_mode', label: 'Tap Changer', type: 'select', options: [{ value: 'fixed', label: 'Fixed tap' }, { value: 'regulating', label: 'OLTC (regulating)' }], section: 'loadflow' },
      { key: 'tap_percent', label: 'Tap Position', type: 'number', unit: '%', section: 'loadflow' },
      { key: 'regulated_side', label: 'Regulated Side', type: 'select', options: [{ value: 'lv', label: 'LV (common)' }, { value: 'hv', label: 'HV (series)' }], section: 'loadflow', showWhen: { field: 'tap_mode', values: ['regulating'] } },
      { key: 'v_target_pu', label: 'Target Voltage', type: 'number', unit: 'pu', min: 0.9, max: 1.1, step: 0.005, section: 'loadflow', showWhen: { field: 'tap_mode', values: ['regulating'] } },
      { key: 'tap_min_pct', label: 'Tap Min', type: 'number', unit: '%', section: 'loadflow', showWhen: { field: 'tap_mode', values: ['regulating'] } },
      { key: 'tap_max_pct', label: 'Tap Max', type: 'number', unit: '%', section: 'loadflow', showWhen: { field: 'tap_mode', values: ['regulating'] } },
      { key: 'tap_step_pct', label: 'Tap Step', type: 'number', unit: '%', section: 'loadflow', showWhen: { field: 'tap_mode', values: ['regulating'] } },
    ],
  },
  cable: {
    name: 'Cable / Feeder',
    category: 'distribution',
    ports: [
      { id: 'from', side: 'top', offset: 0 },
      { id: 'to', side: 'bottom', offset: 0 },
    ],
    width: 20,
    height: 60,
    defaults: {
      name: 'Cable',
      construction: 'cable',
      standard_type: '',
      overhead_type: '',
      line_method: 'preset',
      line_structure: 'auto',
      length_km: 0.1,
      r_per_km: 0.1,
      x_per_km: 0.08,
      r0_per_km: 0,
      x0_per_km: 0,
      rated_amps: 400,
      voltage_kv: 11,
      num_parallel: 1,
      ampacity_standard: 'IEC',
      temperature_c: 75,
      z0_coupling: '',
      circuit_spacing_m: 8,
      soil_resistivity_ohm_m: 100,
      z0_mutual_factor: 0,
    },
    fields: [
      { key: 'name', label: 'Name', type: 'text' },
      { key: '_flow_direction', label: 'Flow Direction', type: 'cable_direction' },
      { key: 'construction', label: 'Feeder Type', type: 'select', options: [{ value: 'cable', label: 'Underground Cable' }, { value: 'overhead', label: 'Overhead Line' }] },
      { key: 'standard_type', label: 'Cable Type', type: 'standard_select', library: 'cable', showWhen: { field: 'construction', values: ['cable'] } },
      { key: 'overhead_type', label: 'Conductor', type: 'standard_select', library: 'overhead', showWhen: { field: 'construction', values: ['overhead'] } },
      { key: 'line_method', label: 'Line Impedance', type: 'select', options: [{ value: 'preset', label: 'From a structure' }, { value: 'custom', label: 'From conductor positions' }, { value: 'gmd', label: 'From GMD and height' }, { value: '', label: 'Entered values' }], showWhen: { field: 'construction', values: ['overhead'] } },
      { key: 'line_structure', label: 'Structure', type: 'select', options: LINE_STRUCTURES, showWhen: { field: 'line_method', values: ['preset'], also: { field: 'construction', values: ['overhead'] } } },
      { key: 'line_gmd_m', label: 'Phase Spacing (GMD)', type: 'number', unit: 'm', min: 0.1, step: 0.1, showWhen: { field: 'line_method', values: ['gmd'], also: { field: 'construction', values: ['overhead'] } } },
      { key: 'line_height_m', label: 'Average Height', type: 'number', unit: 'm', min: 1, step: 0.5, showWhen: { field: 'line_method', values: ['gmd'], also: { field: 'construction', values: ['overhead'] } } },
      { key: '_line_geometry', label: 'Calculated line constants', type: 'line_geometry', showWhen: { field: 'construction', values: ['overhead'] } },
      { key: 'length_km', label: 'Length', type: 'number', unit: 'm', unitOptions: [{ label: 'm', mult: 0.001 }, { label: 'km', mult: 1 }] },
      { key: 'voltage_kv', label: 'Voltage', type: 'number', unit: 'kV', unitOptions: [{ label: 'kV', mult: 1 }, { label: 'V', mult: 0.001 }] },
      { key: 'ampacity_standard', label: 'Ampacity Standard', type: 'select', options: ['IEC', 'NEC'], section: 'cable_sizing', showWhen: { field: 'construction', values: ['cable'] } },
      { key: 'num_parallel', label: 'Parallel Circuits', type: 'number', min: 1, max: 20, step: 1, section: 'cable_sizing' },
      { key: 'failure_rate_per_km_yr', label: 'Failure Rate', type: 'number', unit: '/km·yr', min: 0, step: 0.01, section: 'reliability' },
      { key: 'repair_time_h', label: 'Repair Time', type: 'number', unit: 'h', min: 0, step: 1, section: 'reliability' },
      { key: 'momentary_rate_per_km_yr', label: 'Momentary Rate', type: 'number', unit: '/km·yr', min: 0, step: 0.05, section: 'reliability', showWhen: { field: 'construction', values: ['overhead'] } },
      { key: 'temperature_c', label: 'Conductor Temperature', type: 'number', unit: '°C', min: -20, max: 250, step: 1, section: 'fault', showWhen: { field: 'construction', values: ['overhead'] } },
      { key: 'z0_coupling', label: 'Parallel Z₀ Coupling', type: 'select', section: 'fault', options: [{ value: '', label: 'Auto (shared tower)' }, { value: 'none', label: 'None (independent circuits)' }, { value: 'manual', label: 'Manual ratio' }], showWhen: { field: 'construction', values: ['overhead'] } },
      { key: 'circuit_spacing_m', label: 'Circuit Spacing (GMD)', type: 'number', unit: 'm', min: 0.1, step: 0.5, section: 'fault', showWhen: { field: 'construction', values: ['overhead'] } },
      { key: 'soil_resistivity_ohm_m', label: 'Soil Resistivity', type: 'number', unit: 'Ω·m', min: 1, step: 10, section: 'fault', showWhen: { field: 'construction', values: ['overhead'] } },
      { key: 'z0_mutual_factor', label: 'Manual Z₀m / Z₀s Ratio', type: 'number', min: 0, max: 0.95, step: 0.05, section: 'fault', showWhen: { field: 'z0_coupling', values: ['manual'] } },
      { key: 'rating_basis', label: 'Current Rating', type: 'select', section: 'cable_sizing', options: [{ value: '', label: 'Library rating' }, { value: 'sans', label: 'SANS 10280-1 (40 °C, full sun)' }, { value: 'calc', label: 'Calculate for this line' }], showWhen: { field: 'construction', values: ['overhead'] } },
      { key: 'rating_conductor_c', label: 'Max Conductor Temp', type: 'number', unit: '°C', min: 30, step: 5, placeholder: '75', clearable: true, section: 'cable_sizing', showWhen: { field: 'rating_basis', values: ['calc', 'sans'], also: { field: 'construction', values: ['overhead'] } } },
      { key: 'rating_ambient_c', label: 'Ambient', type: 'number', unit: '°C', min: -20, step: 1, placeholder: '30', clearable: true, section: 'cable_sizing', showWhen: { field: 'rating_basis', values: ['calc'], also: { field: 'construction', values: ['overhead'] } } },
      { key: 'rating_wind_ms', label: 'Wind Speed', type: 'number', unit: 'm/s', min: 0, step: 0.1, placeholder: '0.6', clearable: true, section: 'cable_sizing', showWhen: { field: 'rating_basis', values: ['calc'], also: { field: 'construction', values: ['overhead'] } } },
      { key: 'rating_sun_w_m2', label: 'Sun', type: 'number', unit: 'W/m²', min: 0, step: 50, placeholder: '0', clearable: true, section: 'cable_sizing', showWhen: { field: 'rating_basis', values: ['calc'], also: { field: 'construction', values: ['overhead'] } } },
      { key: 'rating_altitude_m', label: 'Altitude', type: 'number', unit: 'm', min: 0, step: 100, placeholder: '0', clearable: true, section: 'cable_sizing', showWhen: { field: 'rating_basis', values: ['calc'], also: { field: 'construction', values: ['overhead'] } } },
      { key: '_line_sag', label: 'Sag and clearance', type: 'line_sag', section: 'cable_sizing', showWhen: { field: 'construction', values: ['overhead'] } },
      { key: 'c1_nf_per_km', label: 'C₁ (pos. seq.)', type: 'number', unit: 'nF/km', min: 0, step: 1, section: 'loadflow', placeholder: 'from geometry', clearable: true },
      { key: 'c0_nf_per_km', label: 'C₀ (zero seq.)', type: 'number', unit: 'nF/km', min: 0, step: 1, section: 'loadflow', placeholder: 'from geometry', clearable: true },
      { key: 'rated_amps', label: 'Rated Current (per circuit)', type: 'number', unit: 'A', section: 'cable_sizing' },
      { key: '_ampacity_calc', label: 'Installed Ampacity', type: 'ampacity_calc', section: 'cable_sizing', showWhen: { field: 'construction', values: ['cable'] } },
      { key: 'adiabatic_basis', label: 'Fault-withstand Basis', type: 'select', options: [{ value: '', label: 'Thermal-equiv. Iₜₕ (default)' }, { value: 'bare_isc', label: 'Bare Isc (hand-calc)' }], section: 'cable_sizing' },
      { key: 'standalone_current_a', label: 'Standalone Design Current (0 = use load flow)', type: 'number', unit: 'A', min: 0, step: 1, section: 'cable_sizing' },
      { key: 'standalone_isc_ka', label: 'Standalone Isc (0 = use fault study)', type: 'number', unit: 'kA', min: 0, step: 0.1, section: 'cable_sizing' },
      { key: 'standalone_clearing_s', label: 'Standalone Clearing Time (0 = auto)', type: 'number', unit: 's', min: 0, step: 0.01, section: 'cable_sizing' },
      { key: 'r_per_km', label: 'R₁ (pos. seq.)', type: 'number', unit: 'Ω/km', min: 0, step: 0.001, section: 'fault' },
      { key: 'x_per_km', label: 'X₁ (pos. seq.)', type: 'number', unit: 'Ω/km', min: 0, step: 0.001, section: 'fault' },
      { key: 'r0_per_km', label: 'R₀ (zero seq.)', type: 'number', unit: 'Ω/km', min: 0, step: 0.001, section: 'fault' },
      { key: 'x0_per_km', label: 'X₀ (zero seq.)', type: 'number', unit: 'Ω/km', min: 0, step: 0.001, section: 'fault' },
    ],
  },

  // --- Protection Devices ---
  cb: {
    name: 'Circuit Breaker',
    category: 'protection',
    ports: [
      { id: 'top', side: 'top', offset: 0 },
      { id: 'bottom', side: 'bottom', offset: 0 },
    ],
    width: 30,
    height: 40,
    defaults: {
      name: 'CB',
      rated_voltage_kv: 12,
      rated_current_a: 630,
      breaking_capacity_ka: 25,
      circuit_type: '',
      state: 'closed',
      poles: '3P',
      cb_type: 'mccb',
      mounting: 'fixed',
      mcb_curve: 'C',
      trip_rating_a: 630,
      thermal_pickup: 1.0,
      magnetic_pickup: 10,
      long_time_delay: 10,
      short_time_pickup: 0,
      short_time_delay: 0,
      instantaneous_pickup: 0,
      k_factor: 1.0,
      contact_parting_cycles: 3,
    },
    fields: [
      { key: 'name', label: 'Name', type: 'text' },
      { key: 'standard_type', label: 'Standard CB', type: 'standard_select', library: 'cb' },
      { key: 'rated_voltage_kv', label: 'Rated Voltage', type: 'number', unit: 'kV' },
      { key: 'rated_current_a', label: 'Rated Current', type: 'number', unit: 'A' },
      { key: 'poles', label: 'Poles', type: 'select', options: [{ value: '1P', label: '1P' }, { value: '2P', label: '2P' }, { value: '3P', label: '3P' }, { value: '4P', label: '4P' }] },
      { key: 'breaking_capacity_ka', label: 'Breaking Cap.', type: 'number', unit: 'kA' },
      { key: 'k_factor', label: 'ANSI K Factor', type: 'number', min: 1, step: 0.01, section: 'fault' },
      { key: 'contact_parting_cycles', label: 'ANSI Contact Parting (cycles)', type: 'number', min: 0, step: 0.5, section: 'fault' },
      { key: 'circuit_type', label: 'Circuit Type', type: 'select',
        options: [
          { value: '', label: 'Auto (assume final)' },
          { value: 'final_socket', label: 'Final — socket outlets' },
          { value: 'final_fixed', label: 'Final — fixed equipment' },
          { value: 'distribution', label: 'Distribution / sub-main' },
        ], section: 'protection' },
      { key: 'state', label: 'State', type: 'select', options: ['closed', 'open'] },
      { key: 'cb_type', label: 'CB Type', type: 'select', options: ['mcb', 'mccb', 'acb'] },
      { key: 'mounting', label: 'Mounting', type: 'select',
        options: [
          { value: 'fixed', label: 'Fixed' },
          { value: 'withdrawable', label: 'Withdrawable' },
        ] },
      { key: 'mcb_curve', label: 'Curve (IEC 60898)', type: 'select', options: ['B', 'C', 'D'],
        showWhen: { field: 'cb_type', values: ['mcb'] } },
      { key: 'trip_rating_a', label: 'Trip Rating', type: 'number', unit: 'A', section: 'protection' },
      { key: 'thermal_pickup', label: 'Thermal Pickup', type: 'number', unit: '×In', section: 'protection' },
      { key: 'magnetic_pickup', label: 'Magnetic Pickup', type: 'number', unit: '×Ir', section: 'protection' },
      { key: 'long_time_delay', label: 'LT Delay Class', type: 'number', section: 'protection' },
      { key: 'short_time_pickup', label: 'ST Pickup', type: 'number', unit: '×Ir',
        showWhen: { field: 'cb_type', values: ['acb'] }, section: 'protection' },
      { key: 'short_time_delay', label: 'ST Delay', type: 'number', unit: 's',
        showWhen: { field: 'cb_type', values: ['acb'] }, section: 'protection' },
      { key: 'instantaneous_pickup', label: 'Instantaneous', type: 'number', unit: '×Ir',
        showWhen: { field: 'cb_type', values: ['acb'] }, section: 'protection' },
      { key: 'icw_ka', label: 'Icw (short-time)', type: 'number', unit: 'kA', min: 0, step: 1,
        showWhen: { field: 'cb_type', values: ['acb'] }, section: 'fault' },
      { key: 'icw_time_s', label: 'Icw Time', type: 'number', unit: 's', min: 0.05, step: 0.05,
        showWhen: { field: 'cb_type', values: ['acb'] }, section: 'fault' },
      { key: 'contact_parting_s', label: 'Contact Parting Time', type: 'number', unit: 's', min: 0, step: 0.01, section: 'fault' },
      // Integral earth-fault (shunt-trip) release — a core-balance CT can trip
      // an MCCB/ACB directly, without a separate relay. Enabled by picking the
      // measuring CBCT; residual pickup + definite-time delay define the element.
      { key: 'ef_trip_ct', label: 'Earth-Fault CT', type: 'component_select', filter: 'ct',
        showWhen: { field: 'cb_type', values: ['mccb', 'acb'] }, section: 'protection' },
      { key: 'ef_pickup_a', label: 'E/F Pickup', type: 'number', unit: 'A', min: 0, step: 1,
        showWhen: { field: 'cb_type', values: ['mccb', 'acb'] }, section: 'protection' },
      { key: 'ef_delay_s', label: 'E/F Delay', type: 'number', unit: 's', min: 0, step: 0.01,
        showWhen: { field: 'cb_type', values: ['mccb', 'acb'] }, section: 'protection' },
    ],
  },
  fuse: {
    name: 'Fuse',
    category: 'protection',
    ports: [
      { id: 'top', side: 'top', offset: 0 },
      { id: 'bottom', side: 'bottom', offset: 0 },
    ],
    width: 20,
    height: 40,
    defaults: {
      name: 'Fuse',
      rated_voltage_kv: 12,
      rated_current_a: 100,
      breaking_capacity_ka: 50,
      fuse_type: 'gG',
      circuit_type: '',
    },
    fields: [
      { key: 'name', label: 'Name', type: 'text' },
      { key: 'standard_type', label: 'Standard Fuse', type: 'standard_select', library: 'fuse' },
      { key: 'fuse_type', label: 'Fuse Type', type: 'select', options: ['gG', 'aM'] },
      { key: 'rated_voltage_kv', label: 'Rated Voltage', type: 'number', unit: 'kV' },
      { key: 'rated_current_a', label: 'Rated Current', type: 'number', unit: 'A' },
      { key: 'breaking_capacity_ka', label: 'Breaking Cap.', type: 'number', unit: 'kA' },
      { key: 'circuit_type', label: 'Circuit Type', type: 'select',
        options: [
          { value: '', label: 'Auto (assume final)' },
          { value: 'final_socket', label: 'Final — socket outlets' },
          { value: 'final_fixed', label: 'Final — fixed equipment' },
          { value: 'distribution', label: 'Distribution / sub-main' },
        ] },
    ],
  },
  relay: {
    name: 'Relay',
    category: 'protection',
    ports: [],
    width: 36,
    height: 36,
    defaults: {
      name: 'Relay',
      relay_type: '50/51',
      associated_ct: '',
      associated_pt: '',
      trip_cb: '',
      pickup_a: 100,
      time_dial: 1.0,
      curve: 'IEC Standard Inverse',
      idmt_max_multiple: 20, // [TC2] operate time held at t(20×) above 20× pickup
      // Instantaneous (50) element: 0 = disabled
      inst_pickup_a: 0,
      inst_delay_s: 0.05,
      // Directional overcurrent (67) defaults
      direction: 'forward',
      characteristic_angle_deg: 45,
      // Distance relay (21) defaults
      voltage_kv: 11,
      z1_reach_ohm: 4.0,
      z1_delay_s: 0.0,
      z2_reach_ohm: 6.0,
      z2_delay_s: 0.3,
      z3_reach_ohm: 12.0,
      z3_delay_s: 0.8,
      z3_reverse: false,
      mho_angle_deg: 75,
      // [D4] Zone supervision used by the transient-stability engine: a fault
      // detector arms the zones (so steady load inside a long Z3 cannot trip
      // it) and an ANSI 68 power-swing block drops them when the apparent
      // impedance creeps into a zone rather than jumping into it.
      dist_fault_detect: 'on',
      dist_psb: 'on',
      psb_transit_s: 0.03,
      // Zone-grading margins ("Grade Distance Zones" in the TCC modal) —
      // textbook-typical defaults, overridable per relay.
      z1_margin_pct: 85,
      z2_next_line_pct: 50,
      z3_next_line_pct: 100,
      z3_margin_pct: 120,
    },
    fields: [
      { key: 'name', label: 'Name', type: 'text' },
      { key: 'relay_type', label: 'Type', type: 'select', options: ['50/51', '50N/51N', '67', '87', '21'] },
      { key: 'associated_ct', label: 'Measuring CT', type: 'component_select', filter: 'ct' },
      { key: 'associated_pt', label: 'Measuring PT', type: 'component_select', filter: 'pt' },
      { key: 'trip_cb', label: 'Trip CB', type: 'component_select', filter: 'cb' },
      // Overcurrent (50/51, 50N/51N, 67) fields
      { key: 'pickup_a', label: 'Pickup', type: 'number', unit: 'A', showWhen: { field: 'relay_type', values: ['50/51', '50N/51N', '67'] }, section: 'protection' },
      { key: 'time_dial', label: 'Time Dial', type: 'number', showWhen: { field: 'relay_type', values: ['50/51', '50N/51N', '67'] }, section: 'protection' },
      { key: 'curve', label: 'Curve', type: 'select', options: ['IEC Standard Inverse', 'IEC Very Inverse', 'IEC Extremely Inverse', 'IEC Long Time Inverse', 'IEEE Moderately Inverse', 'IEEE Very Inverse', 'IEEE Extremely Inverse', 'Definite Time'], showWhen: { field: 'relay_type', values: ['50/51', '50N/51N', '67'] }, section: 'protection' },
      { key: 'idmt_max_multiple', label: 'Curve Limit', type: 'number', unit: '× pickup', min: 0, step: 1, showWhen: { field: 'relay_type', values: ['50/51', '50N/51N', '67'] }, section: 'protection' },
      { key: 'inst_pickup_a', label: 'Inst. (50) Pickup', type: 'number', unit: 'A', min: 0, step: 1, showWhen: { field: 'relay_type', values: ['50/51', '50N/51N', '67'] }, section: 'protection' },
      { key: 'inst_delay_s', label: 'Inst. Delay', type: 'number', unit: 's', min: 0, step: 0.01, showWhen: { field: 'relay_type', values: ['50/51', '50N/51N', '67'] }, section: 'protection' },
      // Directional overcurrent (67) fields
      { key: 'direction', label: 'Direction', type: 'select', options: ['forward', 'reverse'], showWhen: { field: 'relay_type', values: ['67'] }, section: 'protection' },
      { key: 'characteristic_angle_deg', label: 'Char. Angle (RCA)', type: 'number', unit: '\u00B0', min: -90, max: 90, step: 1, showWhen: { field: 'relay_type', values: ['67'] }, section: 'protection' },
      // Distance relay (21) fields
      { key: 'voltage_kv', label: 'Voltage', type: 'number', unit: 'kV', showWhen: { field: 'relay_type', values: ['21'] }, section: 'protection' },
      { key: 'z1_reach_ohm', label: 'Z1 Reach', type: 'number', unit: '\u03A9', min: 0.01, step: 0.1, showWhen: { field: 'relay_type', values: ['21'] }, section: 'protection' },
      { key: 'z1_delay_s', label: 'Z1 Delay', type: 'number', unit: 's', min: 0, step: 0.01, showWhen: { field: 'relay_type', values: ['21'] }, section: 'protection' },
      { key: 'z2_reach_ohm', label: 'Z2 Reach', type: 'number', unit: '\u03A9', min: 0.01, step: 0.1, showWhen: { field: 'relay_type', values: ['21'] }, section: 'protection' },
      { key: 'z2_delay_s', label: 'Z2 Delay', type: 'number', unit: 's', min: 0, step: 0.01, showWhen: { field: 'relay_type', values: ['21'] }, section: 'protection' },
      { key: 'z3_reach_ohm', label: 'Z3 Reach', type: 'number', unit: '\u03A9', min: 0.01, step: 0.1, showWhen: { field: 'relay_type', values: ['21'] }, section: 'protection' },
      { key: 'z3_delay_s', label: 'Z3 Delay', type: 'number', unit: 's', min: 0, step: 0.01, showWhen: { field: 'relay_type', values: ['21'] }, section: 'protection' },
      { key: 'mho_angle_deg', label: 'Mho Angle', type: 'number', unit: '\u00B0', min: 30, max: 90, step: 1, showWhen: { field: 'relay_type', values: ['21'] }, section: 'protection' },
      { key: 'z1_margin_pct', label: 'Z1 Margin', type: 'number', unit: '%', min: 50, max: 100, step: 1, showWhen: { field: 'relay_type', values: ['21'] }, section: 'protection' },
      { key: 'z2_next_line_pct', label: 'Z2 Next-Line %', type: 'number', unit: '%', min: 0, max: 100, step: 1, showWhen: { field: 'relay_type', values: ['21'] }, section: 'protection' },
      { key: 'z3_next_line_pct', label: 'Z3 Next-Line %', type: 'number', unit: '%', min: 0, max: 200, step: 1, showWhen: { field: 'relay_type', values: ['21'] }, section: 'protection' },
      { key: 'z3_margin_pct', label: 'Z3 Margin', type: 'number', unit: '%', min: 100, max: 200, step: 1, showWhen: { field: 'relay_type', values: ['21'] }, section: 'protection' },
      { key: 'dist_fault_detect', label: 'Fault Detector', type: 'select', options: ['on', 'off'], showWhen: { field: 'relay_type', values: ['21'] }, section: 'protection' },
      { key: 'dist_psb', label: 'Power-Swing Block', type: 'select', options: ['on', 'off'], showWhen: { field: 'relay_type', values: ['21'] }, section: 'protection' },
      { key: 'psb_transit_s', label: 'PSB Transit Time', type: 'number', unit: 's', min: 0, step: 0.005, showWhen: { field: 'relay_type', values: ['21'] }, section: 'protection' },
    ],
  },
  switch: {
    name: 'Switch',
    category: 'protection',
    ports: [
      { id: 'top', side: 'top', offset: 0 },
      { id: 'bottom', side: 'bottom', offset: 0 },
    ],
    width: 30,
    height: 40,
    defaults: {
      name: 'Switch',
      switch_type: 'switch_disconnector',
      rated_voltage_kv: 11,
      rated_current_a: 630,
      state: 'closed',
    },
    fields: [
      { key: 'name', label: 'Name', type: 'text' },
      { key: 'switch_type', label: 'Switch Type', type: 'select',
        options: [
          { value: 'switch_disconnector', label: 'Switch-disconnector' },
          { value: 'load_break', label: 'Load-break switch' },
          { value: 'disconnector', label: 'Disconnector (off-load)' },
        ] },
      { key: 'rated_voltage_kv', label: 'Rated Voltage', type: 'number', unit: 'kV' },
      { key: 'rated_current_a', label: 'Rated Current', type: 'number', unit: 'A' },
      { key: 'state', label: 'State', type: 'select', options: ['closed', 'open'] },
    ],
  },
  // Changeover switch: THREE terminals — two supplies (in_1, in_2) and one
  // common output (out). `state` selects which input is wired through
  // (in_1 / off / in_2). The backend rewrites it into two-terminal devices
  // before analysis (backend/analysis/changeover.py); frontend walkers use
  // Components.topologyWires() / isOpenSwitching() for the same semantics.
  changeover: {
    name: 'Changeover Switch',
    category: 'protection',
    ports: [
      { id: 'in_1', side: 'top', offset: -20 },
      { id: 'in_2', side: 'top', offset: 20 },
      { id: 'out', side: 'bottom', offset: 0 },
    ],
    width: 60,
    height: 40,
    defaults: {
      name: 'CO',
      co_type: 'manual_i_0_ii',
      co_layout: 'two_in_one_out',
      state: 'in_1',
      contact_duty: 'switch_disconnector',
      input_1_label: 'Mains',
      input_2_label: 'Gen',
      rated_voltage_kv: 0.4,
      rated_current_a: 630,
      breaking_capacity_ka: 25,
      transfer_delay_s: 5,
      retransfer_delay_s: 300,
      cb1_poles: '3P', cb2_poles: '3P',
      cb1_cb_type: 'acb', cb1_thermal_pickup: 1.0, cb1_magnetic_pickup: 10, cb1_long_time_delay: 10,
      cb1_short_time_pickup: 0, cb1_short_time_delay: 0, cb1_instantaneous_pickup: 0,
      cb2_cb_type: 'acb', cb2_thermal_pickup: 1.0, cb2_magnetic_pickup: 10, cb2_long_time_delay: 10,
      cb2_short_time_pickup: 0, cb2_short_time_delay: 0, cb2_instantaneous_pickup: 0,
    },
    fields: [
      { key: 'name', label: 'Name', type: 'text' },
      { key: 'co_type', label: 'Type', type: 'select',
        options: [
          { value: 'manual_i_0_ii', label: 'Manual I–0–II (centre off)' },
          { value: 'manual_i_ii', label: 'Manual I–II (no off)' },
          { value: 'ats', label: 'Automatic transfer (ATS)' },
          { value: 'breaker_pair', label: 'Interlocked breaker pair' },
        ] },
      // Drawing only: terminals I / II on top (two supplies → one output) or
      // below (one supply → two outputs). Analysis is the same either way.
      { key: 'co_layout', label: 'Layout', type: 'select',
        options: [
          { value: 'two_in_one_out', label: '2 inputs → 1 output' },
          { value: 'one_in_two_out', label: '1 input → 2 outputs' },
        ] },
      { key: 'state', label: 'Position', type: 'select',
        options: [
          { value: 'in_1', label: 'I — input 1' },
          { value: 'off', label: '0 — off' },
          { value: 'in_2', label: 'II — input 2' },
        ] },
      { key: 'input_1_label', label: 'Terminal I Label', type: 'text' },
      { key: 'input_2_label', label: 'Terminal II Label', type: 'text' },
      { key: 'contact_duty', label: 'Contact Duty', type: 'select',
        options: [
          { value: 'switch_disconnector', label: 'Switch-disconnector' },
          { value: 'load_break', label: 'Load-break switch' },
          { value: 'disconnector', label: 'Disconnector (off-load)' },
        ],
        showWhen: { field: 'co_type', values: ['manual_i_0_ii', 'manual_i_ii', 'ats'] } },
      { key: 'rated_voltage_kv', label: 'Rated Voltage', type: 'number', unit: 'kV' },
      { key: 'rated_current_a', label: 'Rated Current', type: 'number', unit: 'A' },
      { key: 'breaking_capacity_ka', label: 'Breaking Cap.', type: 'number', unit: 'kA',
        showWhen: { field: 'co_type', values: ['breaker_pair'] } },
      { key: 'transfer_delay_s', label: 'Transfer Delay', type: 'number', unit: 's',
        showWhen: { field: 'co_type', values: ['ats'] } },
      { key: 'retransfer_delay_s', label: 'Retransfer Delay', type: 'number', unit: 's',
        showWhen: { field: 'co_type', values: ['ats'] } },
      // + changeoverBreakerFields(1) / (2), appended after COMPONENT_DEFS
    ],
  },

  // --- Instrument Transformers ---
  ct: {
    name: 'Current Transformer',
    category: 'instruments',
    ports: [
      { id: 'top', side: 'top', offset: 0 },
      { id: 'bottom', side: 'bottom', offset: 0 },
    ],
    width: 30,
    height: 30,
    defaults: {
      name: 'CT',
      ct_type: 'phase',
      ratio: '400/5',
      accuracy_class: '5P20',
      burden_va: 15,           // RATED burden (the class is defined at it)
      connected_burden_va: 0,  // [C2] burden actually driven (relay + leads); 0 = rated
      rct_ohm: 0,  // [L2] 0 = typical for the secondary (0.3 Ω at 5 A, 3 Ω at 1 A)
      knee_point_v: 0,  // 0 = auto-derive from the accuracy class
    },
    fields: [
      { key: 'name', label: 'Name', type: 'text' },
      { key: 'ct_type', label: 'CT Type', type: 'select', options: [
        { value: 'phase', label: 'Phase (measurement)' },
        { value: 'core_balance', label: 'Core balance (residual)' },
      ] },
      { key: 'ratio', label: 'Ratio', type: 'text' },
      { key: 'accuracy_class', label: 'Accuracy', type: 'text' },
      { key: 'burden_va', label: 'Rated Burden', type: 'number', unit: 'VA' },
      { key: 'connected_burden_va', label: 'Connected Burden', type: 'number', unit: 'VA', min: 0, step: 0.5, placeholder: 'Same as rated' },
      { key: 'rct_ohm', label: 'Winding Resistance', type: 'number', unit: '\u03A9', min: 0, step: 0.1, placeholder: 'Typical for secondary' },
      { key: 'knee_point_v', label: 'Knee Point Voltage', type: 'number', unit: 'V', min: 0, step: 1, placeholder: 'Auto from ALF' },
    ],
  },
  pt: {
    name: 'Potential Transformer',
    category: 'instruments',
    ports: [
      { id: 'top', side: 'top', offset: 0 },
      { id: 'bottom', side: 'bottom', offset: 0 },
    ],
    width: 30,
    height: 30,
    defaults: {
      name: 'PT',
      ratio: '11000/110',
      accuracy_class: '0.5',
      burden_va: 30,
      // 0 = not specified -> burden adequacy check skipped (legacy).
      connected_burden_va: 0,
      // [PT1] how the primary is connected, and its IEC 61869-3 rated
      // voltage factor ('' = not declared -> reported, not checked).
      connection: 'phase_earth',
      voltage_factor: '',
    },
    fields: [
      { key: 'name', label: 'Name', type: 'text' },
      { key: 'ratio', label: 'Ratio', type: 'text' },
      { key: 'accuracy_class', label: 'Accuracy', type: 'text' },
      { key: 'burden_va', label: 'Rated Burden', type: 'number', unit: 'VA' },
      { key: 'connected_burden_va', label: 'Connected Burden', type: 'number', unit: 'VA', min: 0, step: 1, placeholder: 'Not specified' },
      { key: 'connection', label: 'Connection', type: 'select', options: [
        { value: 'phase_earth', label: 'Phase-to-earth (earthed star)' },
        { value: 'phase_phase', label: 'Phase-to-phase' },
      ] },
      { key: 'voltage_factor', label: 'Voltage Factor', type: 'select', options: [
        { value: '', label: 'Not declared' },
        { value: '1.2', label: '1.2 continuous' },
        { value: '1.5/30s', label: '1.5 for 30 s' },
        { value: '1.9/30s', label: '1.9 for 30 s' },
        { value: '1.9/8h', label: '1.9 for 8 h' },
      ] },
    ],
  },

  // Energy meter: no power ports, like a relay — it names what it measures
  // (`measures`: the CT, or the breaker / cable it sits on) and the BMS Gateway
  // it reports through. Transparent to every study (no engine sees it). Board
  // meters live in the schedule instead (dbmeters.js); both are read by DBMeters.all().
  energy_meter: {
    name: 'Energy Meter',
    category: 'instruments',
    ports: [],
    width: 40,
    height: 30,
    defaults: {
      name: 'M-1',
      measures: '',
      meter_type: 'multifunction',
      cls: '0.5S',
      system: '3P4W',
      conn: 'ct5',
      ct_ratio: '',
      model: '',
      protocol: 'modbus_rtu',
      network: 'Loop A',
      address: '1',
      gateway: '',
      points: 'kWh, kW, kVAr, PF, V, I, MD',
    },
    fields: [
      { key: 'name', label: 'Tag', type: 'text' },
      { key: 'measures', label: 'Measures', type: 'component_select', filter: ['ct', 'cb', 'fuse', 'switch', 'cable', 'transformer', 'bus_duct'] },
      { key: 'meter_type', label: 'Type', type: 'select', options: [
        { value: 'multifunction', label: 'Multi-function power meter' },
        { value: 'kwh', label: 'kWh sub-meter' },
        { value: 'mid', label: 'MID billing meter' },
        { value: 'pulse', label: 'Pulse-output kWh meter' }] },
      { key: 'cls', label: 'Accuracy Class', type: 'select', options: ['0.2S', '0.5S', '1', '2', 'A (MID)', 'B (MID)', 'C (MID)'] },
      { key: 'system', label: 'System', type: 'select', options: [
        { value: '3P4W', label: '3P4W (3Φ + N)' }, { value: '1P2W', label: '1P2W (1Φ + N)' }, { value: '3P3W', label: '3P3W (3Φ, no N)' }] },
      { key: 'conn', label: 'Connection', type: 'select', options: [
        { value: 'direct63', label: 'Direct ≤ 63 A' }, { value: 'direct125', label: 'Direct ≤ 125 A' },
        { value: 'ct5', label: 'CT-operated, /5 A' }, { value: 'ct1', label: 'CT-operated, /1 A' }, { value: 'rogowski', label: 'Rogowski coils' }] },
      { key: 'ct_ratio', label: 'CT Ratio', type: 'text', placeholder: 'From its CT', showWhen: { field: 'conn', values: ['ct5', 'ct1', 'rogowski'] } },
      { key: 'model', label: 'Make / Model', type: 'text', placeholder: 'Optional' },
      { key: 'protocol', label: 'Protocol', type: 'select', section: 'comms', options: [
        { value: 'modbus_rtu', label: 'Modbus RTU (RS-485)' }, { value: 'modbus_tcp', label: 'Modbus TCP' },
        { value: 'bacnet_ip', label: 'BACnet/IP' }, { value: 'bacnet_mstp', label: 'BACnet MS/TP (RS-485)' },
        { value: 'mbus', label: 'M-Bus' }, { value: 'pulse', label: 'Pulse output to a BMS input' }, { value: 'none', label: 'None — local only' }] },
      { key: 'network', label: 'Network', type: 'text', section: 'comms', showWhen: { field: 'protocol', values: ['modbus_rtu', 'bacnet_mstp', 'mbus'] } },
      { key: 'address', label: 'Address', type: 'text', section: 'comms', showWhen: { field: 'protocol', values: ['modbus_rtu', 'modbus_tcp', 'bacnet_ip', 'bacnet_mstp', 'mbus', 'pulse'] } },
      { key: 'gateway', label: 'Gateway', type: 'component_select', filter: 'bms_gateway', section: 'comms', showWhen: { field: 'protocol', values: ['modbus_rtu', 'modbus_tcp', 'bacnet_ip', 'bacnet_mstp', 'mbus', 'pulse'] } },
      { key: 'points', label: 'BMS Points', type: 'text', section: 'comms' },
      { key: '_meter_check', label: 'Checks', type: 'meter_check', section: 'comms' },
    ],
  },
  // BMS / control-system gateway: the end of the meters' comms network. Comms
  // only — no power ports, no part in any study.
  bms_gateway: {
    name: 'BMS Gateway',
    category: 'instruments',
    ports: [],
    width: 50,
    height: 30,
    defaults: {
      name: 'GW-1',
      from_protocol: 'Modbus RTU',
      to_protocol: 'BACnet/IP',
      ip_address: '',
      bms: 'BMS',
    },
    fields: [
      { key: 'name', label: 'Tag', type: 'text' },
      { key: 'from_protocol', label: 'Field side', type: 'select', options: ['Modbus RTU', 'Modbus TCP', 'M-Bus', 'BACnet MS/TP', 'Pulse inputs'] },
      { key: 'to_protocol', label: 'BMS side', type: 'select', options: ['BACnet/IP', 'Modbus TCP', 'OPC UA', 'MQTT', 'KNX', 'Other'] },
      { key: 'ip_address', label: 'IP Address', type: 'text', placeholder: 'e.g. 10.20.4.10' },
      { key: 'bms', label: 'Reports to', type: 'text' },
      { key: '_meter_check', label: 'Meters', type: 'meter_check' },
    ],
  },

  // Power plant controller (PPC) for a generation plant: measures at the point
  // of connection, sets P / Q / PF / V on the plant's sources, talks to the
  // SCADA / utility. Signals only — no power ports, no part in any study; its
  // dashed links are drawn by Canvas.renderControllerLinks.
  plant_controller: {
    name: 'Plant Controller',
    category: 'instruments',
    ports: [],
    width: 70,
    height: 44,
    defaults: {
      name: 'PPC-1',
      model: '',
      control_mode: 'pq',
      measures: '',
      controlled: [],
      protocol: 'Modbus TCP',
      ip_address: '',
      remote: 'SCADA / utility',
    },
    fields: [
      { key: 'name', label: 'Tag', type: 'text' },
      { key: 'model', label: 'Make / Model', type: 'text', placeholder: 'e.g. plant controller make and model' },
      { key: 'control_mode', label: 'Control', type: 'select', options: [
        { value: 'p', label: 'Active power limit (P)' }, { value: 'pq', label: 'P limit + reactive power (Q)' },
        { value: 'pf', label: 'P limit + power factor (PF)' }, { value: 'pv', label: 'P limit + voltage (V)' }] },
      { key: 'measures', label: 'Measures at (PCC)', type: 'component_select', filter: ['bus', 'cb', 'ct', 'pt', 'energy_meter', 'cable', 'transformer', 'utility'] },
      { key: 'controlled', label: 'Controls', type: 'component_checks', filter: ['solar_pv', 'wind_turbine', 'battery', 'generator', 'svc'] },
      { key: 'protocol', label: 'Protocol', type: 'select', section: 'comms', options: ['Modbus TCP', 'Modbus RTU', 'IEC 61850', 'IEC 60870-5-104', 'DNP3', 'OPC UA', 'Other'] },
      { key: 'ip_address', label: 'IP Address', type: 'text', section: 'comms', placeholder: 'e.g. 10.20.4.20' },
      { key: 'remote', label: 'Reports to', type: 'text', section: 'comms' },
    ],
  },

  // --- Loads ---
  motor_induction: {
    name: 'Induction Motor',
    category: 'loads',
    ports: [{ id: 'in', side: 'top', offset: 0 }],
    width: 50,
    height: 50,
    defaults: {
      name: 'IM',
      rated_kw: 200,
      voltage_kv: 0.4,
      efficiency: 0.93,
      power_factor: 0.85,
      locked_rotor_current: 6,
      starting_method: 'dol',
      flicker_starts_per_hour: 0,
      dyn_role: 'starts',
      start_time_s: 0,
      x_r_ratio: 2.4, // IEC 60909-0: X/R ≈ 2.4 typical for LV motor groups (10 was a large-MV-motor value)
      demand_factor: 1.0,
      essential: 'yes',
      x2: 0,
      poles: 0,
      rated_speed_rpm: 1480,
      locked_rotor_torque_pct: 150,
      motor_j_kgm2: 0,
      load_j_kgm2: 0,
      load_torque_model: 'quadratic',
      load_torque_pct: 90,
      load_breakaway_pct: 10,
      transition_speed_pct: 80,
      ss_current_limit_xflc: 3.5,
      ss_ramp_s: 10,
      ss_initial_v_pct: 30,
      stall_time_hot_s: 15,
      accel_time_s: 5,
      sim_t_max_s: 30,
      ts_dynamic: 'on',
      uv_trip_pu: 0,
      uv_trip_delay_s: 0.2,
    },
    fields: [
      { key: 'name', label: 'Name', type: 'text' },
      { key: 'rated_kw', label: 'Rating', type: 'number', unit: 'kW' },
      { key: 'ts_dynamic', label: 'Stability Model', type: 'select', options: ['on', 'off'], section: 'stability' },
      { key: 'voltage_kv', label: 'Voltage', type: 'number', unit: 'kV' },
      { key: 'efficiency', label: 'Efficiency', type: 'number' },
      { key: 'power_factor', label: 'Power Factor', type: 'number' },
      { key: 'demand_factor', label: 'Demand Factor', type: 'number' },
      { key: 'customers', label: 'Customers Served', type: 'number', min: 0, step: 1, section: 'reliability' },
      { key: 'essential', label: 'Essential (Backup) Load', type: 'select', options: ['yes', 'no'], section: 'loadflow' },
      { key: 'locked_rotor_current', label: 'LRC (x FLC)', type: 'number', section: 'fault' },
      { key: 'locked_rotor_pf', label: 'Locked-rotor PF (0 = from LRC/LRT)', type: 'number', min: 0, max: 1, step: 0.01, section: 'fault' },
      { key: 'starting_method', label: 'Starting Method', type: 'select',
        options: [
          { value: 'dol',             label: 'Direct-on-Line (DOL)' },
          { value: 'star_delta',      label: 'Star-Delta' },
          { value: 'autotransformer', label: 'Autotransformer (80%)' },
          { value: 'soft_starter',    label: 'Soft Starter' },
          { value: 'vfd',             label: 'VFD' },
        ], section: 'fault' },
      { key: 'x_pp', label: "X''", type: 'number', unit: 'p.u.', placeholder: 'auto (1/LRC)', clearable: true, section: 'fault' },
      { key: 'x_r_ratio', label: 'X/R Ratio', type: 'number', section: 'fault' },
      { key: 'x2', label: 'X₂ (neg. seq.)', type: 'number', unit: 'p.u.', section: 'fault' },
      { key: 'poles', label: 'Poles', type: 'number', section: 'fault', min: 0, step: 2 },
      { key: 'flicker_starts_per_hour', label: 'Starts per Hour (0 = once-off)', type: 'number', min: 0, step: 0.1, section: 'flicker' },
      // Start staging (dyn_role / start_time_s) is configured in the Dynamic
      // Motor Starting timeline modal, not here — the props remain as data
      // defaults so older projects seed the modal on first open.
      { key: 'rated_speed_rpm', label: 'Rated Speed', type: 'number', unit: 'rpm', section: 'dynamic', min: 0 },
      { key: 'locked_rotor_torque_pct', label: 'LRT (% FLT)', type: 'number', unit: '%', section: 'dynamic', min: 20 },
      { key: 'motor_j_kgm2', label: 'Motor Inertia J', type: 'number', unit: 'kg·m²', section: 'dynamic', min: 0 },
      { key: 'load_j_kgm2', label: 'Load Inertia J', type: 'number', unit: 'kg·m²', section: 'dynamic', min: 0 },
      { key: 'load_torque_model', label: 'Load Torque Curve', type: 'select', section: 'dynamic',
        options: [
          { value: 'quadratic', label: 'Quadratic (fan / pump)' },
          { value: 'linear',    label: 'Linear (mixer)' },
          { value: 'constant',  label: 'Constant (conveyor / compressor)' },
        ] },
      { key: 'load_torque_pct', label: 'Load Torque (% FLT)', type: 'number', unit: '%', section: 'dynamic', min: 0 },
      { key: 'load_breakaway_pct', label: 'Breakaway Torque (% load)', type: 'number', unit: '%', section: 'dynamic', min: 0 },
      { key: 'transition_speed_pct', label: 'Starter Changeover Speed', type: 'number', unit: '%', section: 'dynamic', min: 10, max: 99 },
      { key: 'ss_current_limit_xflc', label: 'Soft-Start I Limit (×FLC)', type: 'number', section: 'dynamic', min: 1 },
      { key: 'ss_ramp_s', label: 'Soft-Start Ramp', type: 'number', unit: 's', section: 'dynamic', min: 0 },
      { key: 'ss_initial_v_pct', label: 'Soft-Start Initial V', type: 'number', unit: '%', section: 'dynamic', min: 0, max: 100 },
      { key: 'stall_time_hot_s', label: 'Hot Stall Time', type: 'number', unit: 's', section: 'dynamic', min: 1 },
      { key: 'accel_time_s', label: 'Accel Time (TCC)', type: 'number', unit: 's', section: 'dynamic', min: 0.1 },
      { key: 'sim_t_max_s', label: 'Max Simulation Time', type: 'number', unit: 's', section: 'dynamic', min: 1 },
      { key: 'uv_trip_pu', label: 'Under-voltage Trip', type: 'number', unit: 'p.u.', min: 0, max: 1, step: 0.05, section: 'protection' },
      { key: 'uv_trip_delay_s', label: 'U/V Trip Delay', type: 'number', unit: 's', min: 0, step: 0.05, section: 'protection', showWhen: { field: 'uv_trip_pu', min: 0.01 } },
    ],
  },
  motor_synchronous: {
    name: 'Synchronous Motor',
    category: 'loads',
    ports: [{ id: 'in', side: 'top', offset: 0 }],
    width: 50,
    height: 50,
    defaults: {
      name: 'SM',
      rated_kva: 500,
      voltage_kv: 3.3,
      power_factor: 0.9,
      pf_mode: 'leading',
      xd_pp: 0.15,
      xd_p: 0.25,
      locked_rotor_current: 5.5,
      starting_method: 'dol',
      flicker_starts_per_hour: 0,
      dyn_role: 'starts',
      start_time_s: 0,
      demand_factor: 1.0,
      essential: 'yes',
      x2: 0,
      x0: 0,
      voltage_regulated: 'no',
      scr: 0,
      rated_speed_rpm: 1500,
      locked_rotor_torque_pct: 120,
      motor_j_kgm2: 0,
      load_j_kgm2: 0,
      load_torque_model: 'quadratic',
      load_torque_pct: 90,
      load_breakaway_pct: 10,
      transition_speed_pct: 80,
      ss_current_limit_xflc: 3.5,
      ss_ramp_s: 10,
      ss_initial_v_pct: 30,
      stall_time_hot_s: 15,
      accel_time_s: 5,
      sim_t_max_s: 30,
    },
    fields: [
      { key: 'name', label: 'Name', type: 'text' },
      { key: 'rated_kva', label: 'Rating', type: 'number', unit: 'kVA' },
      { key: 'voltage_kv', label: 'Voltage', type: 'number', unit: 'kV' },
      { key: 'power_factor', label: 'Power Factor', type: 'number' },
      { key: 'pf_mode', label: 'PF Mode', type: 'select', options: [{ value: 'leading', label: 'Leading (over-excited, supplies vars)' }, { value: 'lagging', label: 'Lagging (absorbs vars)' }] },
      { key: 'demand_factor', label: 'Demand Factor', type: 'number' },
      { key: 'customers', label: 'Customers Served', type: 'number', min: 0, step: 1, section: 'reliability' },
      { key: 'essential', label: 'Essential (Backup) Load', type: 'select', options: ['yes', 'no'], section: 'loadflow' },
      { key: 'locked_rotor_current', label: 'LRC (x FLC)', type: 'number', section: 'fault' },
      { key: 'locked_rotor_pf', label: 'Locked-rotor PF (0 = from LRC/LRT)', type: 'number', min: 0, max: 1, step: 0.01, section: 'fault' },
      { key: 'starting_method', label: 'Starting Method', type: 'select',
        options: [
          { value: 'dol',             label: 'Direct-on-Line (DOL)' },
          { value: 'star_delta',      label: 'Star-Delta' },
          { value: 'autotransformer', label: 'Autotransformer (80%)' },
          { value: 'soft_starter',    label: 'Soft Starter' },
          { value: 'vfd',             label: 'VFD' },
        ], section: 'fault' },
      { key: 'xd_pp', label: "Xd''", type: 'number', unit: 'p.u.', section: 'fault' },
      { key: 'xd_p', label: "Xd'", type: 'number', unit: 'p.u.', section: 'fault' },
      { key: 'x2', label: 'X₂ (neg. seq.)', type: 'number', unit: 'p.u.', section: 'fault' },
      { key: 'x0', label: 'X₀ (zero seq.)', type: 'number', unit: 'p.u.', section: 'fault' },
      { key: 'voltage_regulated', label: 'Voltage Regulation', type: 'select', options: ['no', 'yes'], section: 'fault' },
      { key: 'scr', label: 'Short-Circuit Ratio (0 = Xd 1.2)', type: 'number', min: 0, step: 0.05, section: 'fault' },
      { key: 'flicker_starts_per_hour', label: 'Starts per Hour (0 = once-off)', type: 'number', min: 0, step: 0.1, section: 'flicker' },
      // Start staging is configured in the Dynamic Motor Starting timeline modal
      // (see motor_induction); the dyn_role / start_time_s defaults are kept for
      // seeding older projects.
      { key: 'rated_speed_rpm', label: 'Rated Speed', type: 'number', unit: 'rpm', section: 'dynamic', min: 0 },
      { key: 'locked_rotor_torque_pct', label: 'LRT (% FLT)', type: 'number', unit: '%', section: 'dynamic', min: 20 },
      { key: 'motor_j_kgm2', label: 'Motor Inertia J', type: 'number', unit: 'kg·m²', section: 'dynamic', min: 0 },
      { key: 'load_j_kgm2', label: 'Load Inertia J', type: 'number', unit: 'kg·m²', section: 'dynamic', min: 0 },
      { key: 'load_torque_model', label: 'Load Torque Curve', type: 'select', section: 'dynamic',
        options: [
          { value: 'quadratic', label: 'Quadratic (fan / pump)' },
          { value: 'linear',    label: 'Linear (mixer)' },
          { value: 'constant',  label: 'Constant (conveyor / compressor)' },
        ] },
      { key: 'load_torque_pct', label: 'Load Torque (% FLT)', type: 'number', unit: '%', section: 'dynamic', min: 0 },
      { key: 'load_breakaway_pct', label: 'Breakaway Torque (% load)', type: 'number', unit: '%', section: 'dynamic', min: 0 },
      { key: 'transition_speed_pct', label: 'Starter Changeover Speed', type: 'number', unit: '%', section: 'dynamic', min: 10, max: 99 },
      { key: 'ss_current_limit_xflc', label: 'Soft-Start I Limit (×FLC)', type: 'number', section: 'dynamic', min: 1 },
      { key: 'ss_ramp_s', label: 'Soft-Start Ramp', type: 'number', unit: 's', section: 'dynamic', min: 0 },
      { key: 'ss_initial_v_pct', label: 'Soft-Start Initial V', type: 'number', unit: '%', section: 'dynamic', min: 0, max: 100 },
      { key: 'stall_time_hot_s', label: 'Hot Stall Time', type: 'number', unit: 's', section: 'dynamic', min: 1 },
      { key: 'accel_time_s', label: 'Accel Time (TCC)', type: 'number', unit: 's', section: 'dynamic', min: 0.1 },
      { key: 'sim_t_max_s', label: 'Max Simulation Time', type: 'number', unit: 's', section: 'dynamic', min: 1 },
    ],
  },
  static_load: {
    name: 'Static Load',
    category: 'loads',
    ports: [{ id: 'in', side: 'top', offset: 0 }],
    width: 50,
    height: 45,
    defaults: {
      name: 'Load',
      rated_kva: 100,
      voltage_kv: 0.4,
      power_factor: 0.85,
      load_type: 'constant_power',
      demand_factor: 1.0,
      essential: 'yes',
      motor_fraction: 0,
      motor_lrc_ratio: 6,
      phase_connection: '3P',
      phase_a_pct: 33.33,
      phase_b_pct: 33.33,
      phase_c_pct: 33.34,
      uf_shed_hz: 0,
      uf_shed_delay_s: 0.2,
      uv_trip_pu: 0,
      uv_trip_delay_s: 0.2,
    },
    fields: [
      { key: 'name', label: 'Name', type: 'text' },
      { key: 'rated_kva', label: 'Rating', type: 'number', unit: 'kVA' },
      { key: 'voltage_kv', label: 'Voltage', type: 'number', unit: 'kV' },
      { key: 'power_factor', label: 'Power Factor', type: 'number' },
      { key: 'demand_factor', label: 'Demand Factor', type: 'number', section: 'loadflow' },
      { key: 'customers', label: 'Customers Served', type: 'number', min: 0, step: 1, section: 'reliability' },
      { key: 'essential', label: 'Essential (Backup) Load', type: 'select', options: ['yes', 'no'], section: 'loadflow' },
      { key: 'motor_fraction', label: 'Motor Fraction (0 = none)', type: 'number', min: 0, max: 1, step: 0.05, section: 'fault' },
      { key: 'motor_lrc_ratio', label: 'Motor LRC Ratio', type: 'number', min: 1, max: 10, step: 0.5, section: 'fault' },
      { key: 'phase_connection', label: 'Phase Connection', type: 'select',
        options: [
          { value: '3P',    label: '3-Phase (A-B-C)' },
          { value: '2P-AB', label: '2-Phase (A-B)' },
          { value: '2P-BC', label: '2-Phase (B-C)' },
          { value: '2P-CA', label: '2-Phase (C-A)' },
          { value: '1P-A',  label: '1-Phase (A-N)' },
          { value: '1P-B',  label: '1-Phase (B-N)' },
          { value: '1P-C',  label: '1-Phase (C-N)' },
        ],
        section: 'loadflow' },
      { key: 'load_type', label: 'Load Model', type: 'select', options: ['constant_power', 'constant_current', 'constant_impedance'], section: 'stability' },
      { key: 'phase_a_pct', label: 'Phase A %', type: 'number', unit: '%', section: 'loadflow', showWhen: { field: 'phase_connection', values: ['3P', ''] } },
      { key: 'phase_b_pct', label: 'Phase B %', type: 'number', unit: '%', section: 'loadflow', showWhen: { field: 'phase_connection', values: ['3P', ''] } },
      { key: 'phase_c_pct', label: 'Phase C %', type: 'number', unit: '%', section: 'loadflow', showWhen: { field: 'phase_connection', values: ['3P', ''] } },
      { key: 'uf_shed_hz', label: 'UFLS Shed Freq', type: 'number', unit: 'Hz', min: 0, step: 0.1, section: 'protection' },
      { key: 'uf_shed_delay_s', label: 'UFLS Delay', type: 'number', unit: 's', min: 0, step: 0.05, section: 'protection', showWhen: { field: 'uf_shed_hz', min: 0.01 } },
      { key: 'uv_trip_pu', label: 'Under-voltage Trip', type: 'number', unit: 'p.u.', min: 0, max: 1, step: 0.05, section: 'protection' },
      { key: 'uv_trip_delay_s', label: 'U/V Trip Delay', type: 'number', unit: 's', min: 0, step: 0.05, section: 'protection', showWhen: { field: 'uv_trip_pu', min: 0.01 } },
    ],
  },

  distribution_board: {
    name: 'Distribution Board',
    label: 'Distribution Board',
    category: 'loads',
    // 'in' = incomer; 'out' = downstream feed to a sub-board (used by the Plan
    // Markup building-domain sync, which wires MDB out -> cable -> SDB in).
    ports: [{ id: 'in', side: 'top', offset: 0 }, { id: 'out', side: 'bottom', offset: 0 }],
    width: 54,
    height: 46,
    defaults: {
      name: 'DB',
      voltage_kv: 0.4,
      power_factor: 0.85,
      board_diversity: 1.0,     // overall diversity applied on top of per-way DFs
      essential: 'yes',
      motor_fraction: 0,
      motor_lrc_ratio: 6,
      circuits: [],             // circuit schedule (ways) — edited in DBSchedule
      // Board accessories (indicator lamps, SPDs, metering, enclosure utilities).
      // Deliberately NOT ways: they take no way number, carry no lumped load and
      // are not graded by the per-way circuit check. They exist so the DB single
      // line (DBDrawing) is an issuable drawing rather than a picture of the grid.
      accessories: [],
      // Installation conditions the per-way cable check derates against
      // (IEC 60364-5-52). Edited in the Schedules workspace rail; absent means
      // the engine defaults (B1 / 30 °C / bunched / one circuit per group),
      // which reproduce the undegraded behaviour the check had before.
      way_install: null,
      // Measured external earth-loop impedance Ze (Ω). When set it overrides
      // the value derived from the SLD, for a board whose supply is known from
      // a test certificate rather than modelled.
      ze_ohm: null,
      // Derived lumped-load equivalents, recomputed by DBSchedule on save.
      // The analyses read these exactly like a static load's props.
      rated_kva: 0,
      demand_factor: 1.0,
      // power_factor is DERIVED too: the P/Q vector rollup of the per-circuit
      // power factors (DBSchedule.recompute). 0.85 is the empty-board fallback.
      load_type: 'constant_power',
      phase_connection: '3P',
      phase_a_pct: 33.33,
      phase_b_pct: 33.33,
      phase_c_pct: 33.34,
    },
    fields: [
      { key: 'name', label: 'Name', type: 'text' },
      { key: 'voltage_kv', label: 'Voltage', type: 'number', unit: 'kV' },
      // power_factor is derived per-circuit → shown read-only in Calculated
      // Values (see properties.js), not edited here.
      { key: 'supply_phase', label: 'Supply', type: 'select', options: [{ value: '', label: 'Three phase' }, { value: 'R', label: 'Single phase, red' }, { value: 'W', label: 'Single phase, white' }, { value: 'B', label: 'Single phase, blue' }] },
      { key: 'board_diversity', label: 'Board Diversity', type: 'number', min: 0.1, max: 1, step: 0.05, section: 'loadflow' },
      { key: 'housing_unit', label: 'Housing Unit', type: 'select', options: [{ value: '', label: 'No' }, { value: 'yes', label: 'Yes' }], section: 'loadflow' },
      { key: 'housing_diversity', label: 'Factor for Housing Units Below', type: 'select', options: [{ value: '', label: 'None' }, { value: 'annex_c', label: 'SANS 10142-1 Annex C' }], section: 'loadflow' },
      { key: 'ze_ohm', label: 'External Loop Ze', type: 'number', unit: 'Ω', min: 0, step: 0.01, section: 'cable_sizing' },
      { key: 'essential', label: 'Essential (Backup) Load', type: 'select', options: ['yes', 'no'], section: 'loadflow' },
      { key: 'motor_fraction', label: 'Motor Fraction (0 = none)', type: 'number', min: 0, max: 1, step: 0.05, section: 'fault' },
      { key: 'motor_lrc_ratio', label: 'Motor LRC Ratio', type: 'number', min: 1, max: 10, step: 0.5, section: 'fault' },
    ],
  },

  // Busway link between two switchboard bus sections — electrically transparent
  // (a low-impedance busbar), used by the Plan Markup multi-section switchboard.
  bus_duct: {
    name: 'Bus Duct',
    label: 'Bus Duct',
    category: 'distribution',
    ports: [{ id: 'from', side: 'left', offset: 0 }, { id: 'to', side: 'right', offset: 0 }],
    width: 60,
    height: 16,
    defaults: {
      name: 'BusDuct',
      rated_current_a: 800,
      length_m: 2,
    },
    fields: [
      { key: 'name', label: 'Name', type: 'text' },
      { key: 'rated_current_a', label: 'Rated Current', type: 'number', unit: 'A' },
      { key: 'length_m', label: 'Length', type: 'number', unit: 'm' },
    ],
  },

  // --- DC Systems ---
  ups: {
    name: 'UPS',
    label: 'Uninterruptible Power Supply',
    category: 'dc_systems',
    ports: [
      { id: 'ac_in', side: 'top', offset: 0 },
      { id: 'ac_out', side: 'bottom', offset: 0 },
    ],
    width: 60,
    height: 60,
    defaults: {
      name: 'UPS',
      rated_kva: 100,
      voltage_in_kv: 0.4,
      voltage_out_kv: 0.4,
      topology: 'online_double',
      efficiency: 0.94,
      power_factor: 0.9,
      battery_autonomy_min: 15,
      battery_voltage_vdc: 480,
      static_bypass: 'yes',
      fault_contribution_pu: 2.0,
    },
    fields: [
      { key: 'name', label: 'Name', type: 'text' },
      { key: 'rated_kva', label: 'Rating', type: 'number', unit: 'kVA', unitOptions: [{ label: 'kVA', mult: 1 }, { label: 'MVA', mult: 1000 }] },
      { key: 'voltage_in_kv', label: 'Input Voltage', type: 'number', unit: 'kV', unitOptions: [{ label: 'kV', mult: 1 }, { label: 'V', mult: 0.001 }] },
      { key: 'voltage_out_kv', label: 'Output Voltage', type: 'number', unit: 'kV', unitOptions: [{ label: 'kV', mult: 1 }, { label: 'V', mult: 0.001 }] },
      { key: 'topology', label: 'Topology', type: 'select', options: ['online_double', 'offline_standby', 'line_interactive'] },
      { key: 'static_bypass', label: 'Static Bypass', type: 'select', options: ['yes', 'no'], section: 'fault' },
      { key: 'fault_contribution_pu', label: 'Inverter Fault Current', type: 'number', unit: '× In', min: 1, max: 10, step: 0.1, section: 'fault' },
      { key: 'efficiency', label: 'Efficiency', type: 'number', min: 0.8, max: 1.0, step: 0.01 },
      { key: 'power_factor', label: 'Power Factor', type: 'number', min: 0.5, max: 1.0, step: 0.01 },
      { key: 'battery_autonomy_min', label: 'Battery Autonomy', type: 'number', unit: 'min' },
      { key: 'battery_voltage_vdc', label: 'Battery Voltage', type: 'number', unit: 'Vdc' },
    ],
  },
  rectifier: {
    name: 'Rectifier',
    label: 'AC/DC Rectifier',
    category: 'dc_systems',
    ports: [
      { id: 'ac_in', side: 'top', offset: 0 },
      { id: 'dc_out', side: 'bottom', offset: 0 },
    ],
    width: 60,
    height: 55,
    defaults: {
      name: 'Rect',
      rated_kw: 50,
      voltage_ac_kv: 0.4,
      voltage_dc_v: 125,
      rectifier_type: 'thyristor',
      efficiency: 0.92,
      ripple_pct: 5,
      num_pulses: '6', // string to match the select options
      tx_kva: 0,
      tx_uk_pct: 5,
      tx_xr: 4,
      tx_secondary_v: 0,
      l_dc_uh: 0,
      dc_sc_factor: 0,
    },
    fields: [
      { key: 'name', label: 'Name', type: 'text' },
      { key: 'rated_kw', label: 'Rating', type: 'number', unit: 'kW' },
      { key: 'voltage_ac_kv', label: 'AC Voltage', type: 'number', unit: 'kV', unitOptions: [{ label: 'kV', mult: 1 }, { label: 'V', mult: 0.001 }] },
      { key: 'voltage_dc_v', label: 'DC Voltage', type: 'number', unit: 'Vdc' },
      { key: 'rectifier_type', label: 'Type', type: 'select', options: ['diode', 'thyristor', 'igbt'] },
      { key: 'efficiency', label: 'Efficiency', type: 'number', min: 0.8, max: 1.0, step: 0.01 },
      { key: 'ripple_pct', label: 'Ripple', type: 'number', unit: '%', min: 0, max: 20, step: 0.5 },
      { key: 'num_pulses', label: 'Pulse Number', type: 'select', options: ['6', '12', '24'] },
      { key: 'tx_kva', label: 'Converter Tx Rating (0 = auto)', type: 'number', unit: 'kVA', min: 0, section: 'fault', showWhen: { field: 'rectifier_type', values: ['diode', 'thyristor'] } },
      { key: 'tx_uk_pct', label: 'Converter Tx Impedance', type: 'number', unit: '%', min: 0, step: 0.5, section: 'fault', showWhen: { field: 'rectifier_type', values: ['diode', 'thyristor'] } },
      { key: 'tx_xr', label: 'Converter Tx X/R', type: 'number', min: 0, step: 0.5, section: 'fault', showWhen: { field: 'rectifier_type', values: ['diode', 'thyristor'] } },
      { key: 'tx_secondary_v', label: 'Tx Secondary (0 = auto)', type: 'number', unit: 'V', min: 0, section: 'fault', showWhen: { field: 'rectifier_type', values: ['diode', 'thyristor'] } },
      { key: 'l_dc_uh', label: 'DC Smoothing Reactor', type: 'number', unit: 'µH', min: 0, section: 'fault', showWhen: { field: 'rectifier_type', values: ['diode', 'thyristor'] } },
      { key: 'dc_sc_factor', label: 'Short-circuit Current Limit (0 = default)', type: 'number', unit: '× In', min: 0, step: 0.1, section: 'fault', showWhen: { field: 'rectifier_type', values: ['igbt'] } },
    ],
  },
  charger: {
    name: 'Battery Charger',
    label: 'Battery Charger',
    category: 'dc_systems',
    ports: [
      { id: 'ac_in', side: 'top', offset: 0 },
      { id: 'dc_out', side: 'bottom', offset: 0 },
    ],
    width: 60,
    height: 55,
    defaults: {
      name: 'Chgr',
      rated_a: 200,
      voltage_ac_kv: 0.4,
      voltage_dc_v: 125,
      charger_type: 'float_equalize',
      float_voltage_v: 131,
      equalize_voltage_v: 140,
      efficiency: 0.90,
      current_limit_pct: 100,
      bridge_type: 'thyristor',
      tx_kva: 0,
      tx_uk_pct: 5,
      tx_xr: 4,
      tx_secondary_v: 0,
      l_dc_uh: 0,
      dc_sc_factor: 0,
    },
    fields: [
      { key: 'name', label: 'Name', type: 'text' },
      { key: 'rated_a', label: 'Rated Current', type: 'number', unit: 'A' },
      { key: 'voltage_ac_kv', label: 'AC Input Voltage', type: 'number', unit: 'kV', unitOptions: [{ label: 'kV', mult: 1 }, { label: 'V', mult: 0.001 }] },
      { key: 'voltage_dc_v', label: 'DC Output Voltage', type: 'number', unit: 'Vdc' },
      { key: 'charger_type', label: 'Charge Mode', type: 'select', options: ['float_equalize', 'float_only', 'constant_current'] },
      { key: 'float_voltage_v', label: 'Float Voltage', type: 'number', unit: 'V' },
      { key: 'equalize_voltage_v', label: 'Equalize Voltage', type: 'number', unit: 'V', showWhen: { field: 'charger_type', values: ['float_equalize'] } },
      { key: 'efficiency', label: 'Efficiency', type: 'number', min: 0.8, max: 1.0, step: 0.01 },
      { key: 'current_limit_pct', label: 'Current Limit', type: 'number', unit: '%', min: 10, max: 100, step: 5 },
      { key: 'bridge_type', label: 'Converter Type', type: 'select', options: ['thyristor', 'diode', 'switch_mode'], section: 'fault' },
      { key: 'tx_kva', label: 'Converter Tx Rating (0 = auto)', type: 'number', unit: 'kVA', min: 0, section: 'fault', showWhen: { field: 'bridge_type', values: ['thyristor', 'diode'] } },
      { key: 'tx_uk_pct', label: 'Converter Tx Impedance', type: 'number', unit: '%', min: 0, step: 0.5, section: 'fault', showWhen: { field: 'bridge_type', values: ['thyristor', 'diode'] } },
      { key: 'tx_xr', label: 'Converter Tx X/R', type: 'number', min: 0, step: 0.5, section: 'fault', showWhen: { field: 'bridge_type', values: ['thyristor', 'diode'] } },
      { key: 'tx_secondary_v', label: 'Tx Secondary (0 = auto)', type: 'number', unit: 'V', min: 0, section: 'fault', showWhen: { field: 'bridge_type', values: ['thyristor', 'diode'] } },
      { key: 'l_dc_uh', label: 'DC Smoothing Reactor', type: 'number', unit: 'µH', min: 0, section: 'fault', showWhen: { field: 'bridge_type', values: ['thyristor', 'diode'] } },
      { key: 'dc_sc_factor', label: 'Short-circuit Current Limit (0 = default)', type: 'number', unit: '× In', min: 0, step: 0.1, section: 'fault', showWhen: { field: 'bridge_type', values: ['switch_mode'] } },
    ],
  },

  dc_battery: {
    name: 'DC Battery',
    label: 'DC Battery Bank',
    category: 'dc_systems',
    ports: [{ id: 'dc', side: 'top', offset: 0 }],
    width: 50,
    height: 50,
    defaults: {
      name: 'Battery',
      nominal_v: 125,
      emf_v: 0,
      ah_capacity: 200,
      internal_r_mohm: 20,
      internal_l_uh: 0,
      max_discharge_a: 0,
    },
    fields: [
      { key: 'name', label: 'Name', type: 'text' },
      { key: 'nominal_v', label: 'Nominal Voltage', type: 'number', unit: 'Vdc', min: 0 },
      { key: 'ah_capacity', label: 'Capacity', type: 'number', unit: 'Ah', min: 0 },
      { key: 'emf_v', label: 'Open-circuit EMF (0 = 1.05·Unom)', type: 'number', unit: 'Vdc', min: 0, section: 'fault' },
      { key: 'internal_r_mohm', label: 'Internal Resistance', type: 'number', unit: 'mΩ', min: 0, step: 1, section: 'fault' },
      { key: 'internal_l_uh', label: 'Internal Inductance', type: 'number', unit: 'µH', min: 0, step: 1, section: 'fault' },
      { key: 'max_discharge_a', label: 'Max Discharge (0 = auto)', type: 'number', unit: 'A', min: 0, section: 'loadflow' },
    ],
  },
  dc_load: {
    name: 'DC Load',
    label: 'DC Load',
    category: 'loads',
    ports: [{ id: 'in', side: 'top', offset: 0 }],
    width: 40,
    height: 40,
    defaults: {
      name: 'DC Load',
      load_model: 'constant_power',
      load_kw: 1.0,
      load_a: 10,
      resistance_ohm: 10,
      nominal_v: 125,
    },
    fields: [
      { key: 'name', label: 'Name', type: 'text' },
      { key: 'load_model', label: 'Load Model', type: 'select', options: ['constant_power', 'constant_current', 'constant_resistance'] },
      { key: 'load_kw', label: 'Power', type: 'number', unit: 'kW', min: 0, step: 0.1, showWhen: { field: 'load_model', values: ['constant_power'] } },
      { key: 'load_a', label: 'Current', type: 'number', unit: 'A', min: 0, showWhen: { field: 'load_model', values: ['constant_current'] } },
      { key: 'resistance_ohm', label: 'Resistance', type: 'number', unit: 'Ω', min: 0, step: 0.1, showWhen: { field: 'load_model', values: ['constant_resistance'] } },
      { key: 'nominal_v', label: 'Nominal Voltage', type: 'number', unit: 'Vdc', min: 0 },
    ],
  },

  // --- Other ---
  vfd: {
    name: 'Variable Frequency Drive',
    category: 'loads',
    ports: [
      { id: 'in', side: 'top', offset: 0 },
      { id: 'out', side: 'bottom', offset: 0 },
    ],
    width: 50,
    height: 50,
    defaults: {
      name: 'VFD',
      rated_kw: 200,
      voltage_kv: 0.4,
      efficiency: 0.96,
      load_pct: 100,
      displacement_pf: 0.98,
      pulse_number: 6,
      front_end: 'diode',
      input_reactor_pct: 3,
      demand_factor: 1.0,
      fault_contribution_pu: 1.5,
    },
    fields: [
      { key: 'name', label: 'Name', type: 'text' },
      { key: 'rated_kw', label: 'Rating', type: 'number', unit: 'kW' },
      { key: 'voltage_kv', label: 'Voltage', type: 'number', unit: 'kV', unitOptions: [{ label: 'kV', mult: 1 }, { label: 'V', mult: 0.001 }] },
      { key: 'efficiency', label: 'Efficiency', type: 'number', min: 0.5, max: 1, step: 0.01 },
      { key: 'load_pct', label: 'Loading', type: 'number', unit: '%', min: 0, max: 100 },
      { key: 'displacement_pf', label: 'Displacement PF', type: 'number', min: 0.5, max: 1, step: 0.01 },
      { key: 'demand_factor', label: 'Demand Factor', type: 'number', min: 0, max: 1, step: 0.05, section: 'loadflow' },
      { key: 'customers', label: 'Customers Served', type: 'number', min: 0, step: 1, section: 'reliability' },
      { key: 'pulse_number', label: 'Rectifier Pulses', type: 'select', options: [{ value: 6, label: '6-pulse' }, { value: 12, label: '12-pulse' }, { value: 18, label: '18-pulse' }, { value: 24, label: '24-pulse' }], section: 'harmonics' },
      { key: 'front_end', label: 'Front End', type: 'select', options: [{ value: 'diode', label: 'Diode rectifier' }, { value: 'afe', label: 'Active front end (AFE)' }], section: 'harmonics' },
      { key: 'input_reactor_pct', label: 'AC/DC Reactor', type: 'number', unit: '%', min: 0, max: 10, step: 0.5, section: 'harmonics' },
      { key: 'fault_contribution_pu', label: 'Output Fault Current', type: 'number', unit: '× In', min: 1, max: 10, step: 0.1, section: 'fault' },
    ],
  },
  svc: {
    name: 'SVC / STATCOM',
    category: 'other',
    ports: [{ id: 'in', side: 'top', offset: 0 }],
    width: 44,
    height: 44,
    defaults: {
      name: 'SVC',
      device_mode: 'statcom',
      control_mode: 'voltage_regulating',
      voltage_kv: 33,
      v_setpoint_pu: 1.0,
      rated_mvar: 50,
      q_max_mvar: 50,
      q_min_mvar: -50,
      q_output_mvar: 0,
      coupling_x_pu: 0.15,
    },
    fields: [
      { key: 'name', label: 'Name', type: 'text' },
      { key: 'device_mode', label: 'Device', type: 'select', options: [{ value: 'statcom', label: 'STATCOM (constant Q)' }, { value: 'svc', label: 'SVC (susceptance, Q∝V²)' }] },
      { key: 'control_mode', label: 'Control', type: 'select', options: [{ value: 'voltage_regulating', label: 'Voltage regulating' }, { value: 'fixed_q', label: 'Fixed reactive output' }] },
      { key: 'voltage_kv', label: 'Voltage', type: 'number', unit: 'kV' },
      { key: 'v_setpoint_pu', label: 'Voltage Setpoint', type: 'number', unit: 'pu', min: 0.9, max: 1.1, step: 0.005, showWhen: { field: 'control_mode', values: ['voltage_regulating'] } },
      { key: 'q_output_mvar', label: 'Reactive Output', type: 'number', unit: 'MVAr', showWhen: { field: 'control_mode', values: ['fixed_q'] } },
      { key: 'q_max_mvar', label: 'Q Max (capacitive)', type: 'number', unit: 'MVAr', section: 'loadflow' },
      { key: 'q_min_mvar', label: 'Q Min (inductive)', type: 'number', unit: 'MVAr', section: 'loadflow' },
      { key: 'coupling_x_pu', label: 'Coupling Reactance', type: 'number', unit: 'pu', min: 0.01, max: 1, step: 0.01, section: 'harmonics', showWhen: { field: 'device_mode', values: ['statcom'] } },
    ],
  },
  capacitor_bank: {
    name: 'Capacitor Bank',
    category: 'other',
    ports: [{ id: 'in', side: 'top', offset: 0 }],
    width: 40,
    height: 35,
    defaults: {
      name: 'Cap',
      rated_kvar: 100,
      voltage_kv: 11,
      steps: 1,
      steps_in_service: 1,
      tuned_order: 0,
      quality_factor: 30,
    },
    fields: [
      { key: 'name', label: 'Name', type: 'text' },
      { key: 'rated_kvar', label: 'Rating', type: 'number', unit: 'kVAr' },
      { key: 'voltage_kv', label: 'Voltage', type: 'number', unit: 'kV' },
      { key: 'steps', label: 'Steps', type: 'number', min: 1, step: 1 },
      { key: 'steps_in_service', label: 'Steps In Service', type: 'number', min: 0, step: 1 },
      { key: 'tuned_order', label: 'Tuned Order (0 = plain cap)', type: 'number', min: 0, step: 0.1, section: 'harmonics' },
      { key: 'quality_factor', label: 'Quality Factor', type: 'number', min: 5, max: 150, step: 5, section: 'harmonics', showWhen: { field: 'tuned_order', min: 1.01 } },
    ],
  },
  surge_arrester: {
    name: 'Surge Arrester',
    category: 'other',
    ports: [
      { id: 'top', side: 'top', offset: 0 },
      { id: 'bottom', side: 'bottom', offset: 0 },
    ],
    width: 30,
    height: 50,
    defaults: {
      name: 'SA',
      rated_voltage_kv: 11,
      mcov_kv: 8.4,
      class: 'Station',
    },
    fields: [
      { key: 'name', label: 'Name', type: 'text' },
      { key: 'rated_voltage_kv', label: 'Rated Voltage', type: 'number', unit: 'kV' },
      { key: 'mcov_kv', label: 'MCOV', type: 'number', unit: 'kV' },
      { key: 'class', label: 'Class', type: 'select', options: ['Station', 'Intermediate', 'Distribution'] },
    ],
  },

  offpage_connector: {
    name: 'Off-Page Connector',
    label: 'Off-Page Connector',
    category: 'other',
    ports: [
      { id: 'port', side: 'bottom', offset: 0 },
    ],
    width: 40,
    height: 40,
    defaults: {
      name: 'X1',
      linked_to: '',   // id of the connector on another page this one is joined to
    },
    fields: [
      { key: 'name', label: 'Label', type: 'text' },
      { key: 'linked_to', label: 'Links to', type: 'offpage_link' },
    ],
  },

  // ── Control circuit components (IEC 60617) ──
  // Two-terminal series devices simulated by ControlSim; contacts bind to
  // coils via the `tag` prop (contact follows the coil with the same tag).

  ctl_supply: {
    name: 'Control Supply',
    category: 'control',
    ports: [
      { id: 'l', side: 'bottom', offset: -15 },
      { id: 'n', side: 'bottom', offset: 15 },
    ],
    width: 60,
    height: 36,
    defaults: {
      name: 'CTRL',
      supply_type: '230VAC',
    },
    fields: [
      { key: 'name', label: 'Name', type: 'text' },
      { key: 'supply_type', label: 'Supply', type: 'select',
        options: ['230VAC', '110VAC', '24VDC', '110VDC'] },
    ],
  },

  ctl_breaker: {
    name: 'Control Breaker (MCB)',
    category: 'control',
    ports: [
      { id: 'top', side: 'top', offset: 0 },
      { id: 'bottom', side: 'bottom', offset: 0 },
    ],
    width: 30,
    height: 40,
    defaults: {
      name: 'Q1',
      state: 'closed',
      rating_a: 6,
    },
    fields: [
      { key: 'name', label: 'Name', type: 'text' },
      { key: 'state', label: 'State', type: 'select', options: ['closed', 'open'] },
      { key: 'rating_a', label: 'Rating', type: 'number', unit: 'A' },
    ],
  },

  ctl_pb_no: {
    name: 'Pushbutton NO',
    category: 'control',
    ports: [
      { id: 'top', side: 'top', offset: 0 },
      { id: 'bottom', side: 'bottom', offset: 0 },
    ],
    width: 30,
    height: 40,
    defaults: { name: 'S1' },
    fields: [
      { key: 'name', label: 'Name', type: 'text' },
    ],
  },

  ctl_pb_nc: {
    name: 'Pushbutton NC',
    category: 'control',
    ports: [
      { id: 'top', side: 'top', offset: 0 },
      { id: 'bottom', side: 'bottom', offset: 0 },
    ],
    width: 30,
    height: 40,
    defaults: { name: 'S0' },
    fields: [
      { key: 'name', label: 'Name', type: 'text' },
    ],
  },

  ctl_switch: {
    name: 'Selector Switch',
    category: 'control',
    ports: [
      { id: 'top', side: 'top', offset: 0 },
      { id: 'bottom', side: 'bottom', offset: 0 },
    ],
    width: 30,
    height: 40,
    defaults: {
      name: 'SA1',
      state: 'open',
      contact_type: 'no',
    },
    fields: [
      { key: 'name', label: 'Name', type: 'text' },
      { key: 'state', label: 'State', type: 'select', options: ['open', 'closed'] },
      { key: 'contact_type', label: 'Contact', type: 'select', options: ['no', 'nc'] },
    ],
  },

  ctl_contact_no: {
    name: 'Contact NO',
    category: 'control',
    ports: [
      { id: 'top', side: 'top', offset: 0 },
      { id: 'bottom', side: 'bottom', offset: 0 },
    ],
    width: 30,
    height: 40,
    defaults: {
      name: 'K1.1',
      tag: 'K1',
    },
    fields: [
      { key: 'name', label: 'Name', type: 'text' },
      { key: 'tag', label: 'Coil Tag', type: 'text' },
    ],
  },

  ctl_contact_nc: {
    name: 'Contact NC',
    category: 'control',
    ports: [
      { id: 'top', side: 'top', offset: 0 },
      { id: 'bottom', side: 'bottom', offset: 0 },
    ],
    width: 30,
    height: 40,
    defaults: {
      name: 'K1.2',
      tag: 'K1',
    },
    fields: [
      { key: 'name', label: 'Name', type: 'text' },
      { key: 'tag', label: 'Coil Tag', type: 'text' },
    ],
  },

  ctl_coil: {
    name: 'Coil / Relay',
    category: 'control',
    ports: [
      { id: 'top', side: 'top', offset: 0 },
      { id: 'bottom', side: 'bottom', offset: 0 },
    ],
    width: 34,
    height: 44,
    defaults: {
      name: 'K1',
      tag: 'K1',
      coil_type: 'contactor',
      delay_s: 1.0,
    },
    fields: [
      { key: 'name', label: 'Name', type: 'text' },
      { key: 'tag', label: 'Tag', type: 'text' },
      { key: 'coil_type', label: 'Type', type: 'select',
        options: ['contactor', 'relay', 'timer_on', 'timer_off'] },
      { key: 'delay_s', label: 'Delay', type: 'number', unit: 's',
        showWhen: { field: 'coil_type', values: ['timer_on', 'timer_off'] } },
    ],
  },

  ctl_lamp: {
    name: 'Pilot Lamp',
    category: 'control',
    ports: [
      { id: 'top', side: 'top', offset: 0 },
      { id: 'bottom', side: 'bottom', offset: 0 },
    ],
    width: 30,
    height: 40,
    defaults: {
      name: 'H1',
      color: 'green',
    },
    fields: [
      { key: 'name', label: 'Name', type: 'text' },
      { key: 'color', label: 'Color', type: 'select',
        options: ['green', 'red', 'amber', 'white', 'blue'] },
    ],
  },
};

COMPONENT_DEFS.changeover.fields.push(...changeoverBreakerFields(1), ...changeoverBreakerFields(2));

// Component attributes that affect a (balanced) load-flow solution, per type,
// used by the Load Flow Study Manager (lfstudy.js) to build its editable
// attribute grid. Each key is resolved to its field descriptor (label / type /
// unit / options / min / max / step) in COMPONENT_DEFS[type].fields at render
// time, so labels and input kinds stay in sync with the properties panel.
const LF_ATTRS = {
  utility: ['supply_capacity_mva', 'allow_export', 'dispatch_priority', 'fault_mva',
            'lf_grid_model', 'v_setpoint_pu', 'cost_per_mwh'],
  generator: ['rated_mva', 'power_factor', 'dispatch_priority', 'dispatch_mode',
              'min_load_pct', 'max_load_pct', 'gen_control', 'start_threshold_pct',
              'voltage_setpoint_pu', 'q_max_mvar', 'q_min_mvar', 'cost_per_mwh'],
  solar_pv: ['rated_kw', 'num_inverters', 'inverter_eff', 'power_factor', 'irradiance_pct',
             'pv_array_mode', 'dispatch_priority', 'dispatch_mode', 'battery_mode',
             'battery_soc_pct', 'battery_max_discharge_kw', 'battery_max_charge_kw',
             'var_mode', 'v_setpoint_pu'],
  wind_turbine: ['rated_mva', 'num_turbines', 'power_factor', 'wind_speed_pct',
                 'dispatch_priority', 'dispatch_mode'],
  battery: ['rated_kva', 'battery_kwh', 'battery_mode', 'battery_soc_pct', 'battery_dod_pct',
            'battery_max_charge_kw', 'battery_max_discharge_kw', 'dispatch_priority',
            'var_mode', 'v_setpoint_pu'],
  bus: ['system', 'voltage_kv', 'bus_type'],
  // [P5] rated_kva/power_factor/demand_factor are DERIVED by DBSchedule.recompute()
  // from the board's per-way circuit schedule (dbschedule.js _DERIVED_KEYS) — a
  // case-level override here would silently be overwritten the next time the
  // schedule is opened/edited, so only the genuinely independent voltage_kv
  // is offered.
  distribution_board: ['voltage_kv'],
  transformer: ['rated_mva', 'z_percent', 'x_r_ratio', 'voltage_hv_kv', 'voltage_lv_kv', 'tap_mode', 'tap_percent'],
  autotransformer: ['windings', 'rated_mva', 'z_percent', 'voltage_hv_kv', 'voltage_lv_kv', 'tap_mode', 'tap_percent'],
  cable: ['voltage_kv', 'r_per_km', 'x_per_km', 'length_km', 'num_parallel', 'rated_amps'],
  static_load: ['rated_kva', 'power_factor', 'demand_factor'],
  motor_induction: ['rated_kw', 'efficiency', 'power_factor', 'demand_factor'],
  motor_synchronous: ['rated_kva', 'power_factor', 'pf_mode', 'demand_factor'],
  vfd: ['rated_kw', 'voltage_kv', 'displacement_pf', 'pulse_number', 'front_end', 'demand_factor'],
  capacitor_bank: ['rated_kvar'],
  svc: ['device_mode', 'control_mode', 'v_setpoint_pu', 'q_max_mvar', 'q_min_mvar'],
  cb: ['state'],
  switch: ['state'],
  changeover: ['state'],
};

// [N8] Induction motor X″ on its own base — mirrors fault.induction_motor_x_pp:
// an explicit x_pp wins, else IEC 60909-0 §3.8.2 from the locked-rotor current,
// |Z| = 1/LRC, X = |Z|/√(1 + (R/X)²).
function inductionMotorXpp(props, xr) {
  const x = parseFloat(props && props.x_pp);
  if (x > 0) return x;
  const lrc = parseFloat(props && props.locked_rotor_current) || 6;
  const rx = xr > 0 ? 1 / xr : 0;
  return (1 / Math.max(lrc, 1e-3)) / Math.sqrt(1 + rx * rx);
}
