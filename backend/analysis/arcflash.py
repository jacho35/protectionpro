"""Arc flash analysis per IEEE 1584-2002 and IEEE 1584-2018.

Two independent, selectable models are implemented (per-bus `arc_flash_method`
prop; absent ⇒ "IEEE 1584-2002" for byte-identical legacy behaviour on
projects saved before the 2018 method was added — new buses default to
"IEEE 1584-2018", the current edition):

IEEE 1584-2002 (functions without a `_2018` suffix):
- Arcing current (kA) — Eq. 1 & 2
- Incident energy (cal/cm²) — Eq. 3-6
- Arc flash boundary (mm), solved by bisection
- Electrode configuration distinguishes open-air (VOA/HOA) from enclosed
  (VCB/VCBB/HCB) only (its K1 "open air" vs "box" factor) — no
  enclosure-size correction, no per-configuration coefficients.

IEEE 1584-2018 (`_2018`-suffixed functions): the three-current-anchor
regression model — arcing current and incident energy are each computed at
three fixed anchor voltages (600 V / 2700 V / 14,300 V) via per-electrode-
-configuration (VCB/VCBB/HCB/VOA/HOA) coefficient tables, then blended by
voltage range; incident energy additionally applies an equipment-enclosure-
-size correction factor (CF, box configs only — VOA/HOA are always CF=1);
the boundary is solved at the anchors before voltage interpolation.
Coefficients (Tables 1-7) were transcribed from the official IEEE 1584-2018
validation spreadsheet via the open-source (MIT) reference implementation
github.com/jgrimard/arc-flash-calculator. The arc flash review (2026-10-02)
ran the engine against all 144,000 rows of that spreadsheet: arcing current,
incident energy and boundary (full and reduced) agree to ≤ 2.4e-6 relative,
every electrode configuration, voltage-blend region and enclosure-size branch
included. The variation factor `_VARCF_2018` is the standard's Table 2
(Iarc_min = Iarc·(1 − 0.5·VarCf), Eq. 2).

References:
- IEEE 1584-2002 "Guide for Performing Arc-Flash Hazard Calculations"
- IEEE 1584-2018 "Guide for Performing Arc-Flash Hazard Calculations"
- NFPA 70E "Standard for Electrical Safety in the Workplace"

Valid ranges (checked per bus, see _validity_warnings):
  IEEE 1584-2002 (§1.2):
  - Voltage: 208V to 15,000V (3-phase); frequency 50/60 Hz
  - Bolted fault current: 700A to 106,000A
  - Gap between conductors: 13mm to 152mm
  - Working distance: ≥ 305mm; fault clearing time: up to 2 seconds
  IEEE 1584-2018 (§4.2):
  - Voltage: 208V to 15,000V (3-phase)
  - Bolted fault current: 500A-106,000A (≤600V) or 200A-65,000A (>600V)
  - Gap: 6.35-76.2mm (≤600V) or 19.05-254mm (>600V)
  - Working distance: ≥ 305mm; enclosure width/height ≤ 1244.6mm
"""

import math
from collections import deque
from dataclasses import dataclass, field

from .cb_settings import pickup_amps, table_lookup, thermal_curve_time, tol_at
from .ct_model import (ct_saturation_params, ct_effective_current,
                       ct_fundamental_series, ct_transient_saturates,
                       x_r_from_kappa)


# Typical gap between conductors (mm) by voltage level
_TYPICAL_GAP = {
    0.208: 25,
    0.240: 25,
    0.400: 25,
    0.480: 25,
    0.600: 25,
    2.4: 102,
    4.16: 102,
    6.9: 153,
    11: 153,
    13.8: 153,
    15: 153,
}

# NFPA 70E PPE categories (cal/cm²)
# Note: "Category 0" was removed from NFPA 70E in the 2015 edition;
# below 1.2 cal/cm² no arc-rated PPE is required. The numeric category
# value 0 is retained for API compatibility.
PPE_CATEGORIES = [
    (0, 1.2, 0, "No arc-rated PPE required", "Below 1.2 cal/cm² — no arc-rated PPE required (NFPA 70E)"),
    (1.2, 4.0, 1, "Category 1", "Arc-rated shirt, pants, safety glasses"),
    (4.0, 8.0, 2, "Category 2", "Arc-rated shirt, pants, flash suit hood, hard hat"),
    (8.0, 25.0, 3, "Category 3", "Arc flash suit, hard hat, balaclava"),
    (25.0, 40.0, 4, "Category 4", "Multi-layer arc flash suit"),
    # NFPA 70E has no PPE category above 40 cal/cm² (Table 130.7(C)(15)(c)
    # stops there) and §130.2 requires a justified energized work permit —
    # it does not forbid the work outright.
    (40.0, 1e6, -1, "DANGER", "Exceeds 40 cal/cm² — no PPE category applies; de-energize (NFPA 70E §130.2)"),
]


# Typical conductor gap (mm) by equipment class, IEEE 1584-2002 Table 4.
# The gap encodes the equipment class the incident-energy x-factor keys off
# (25 mm LV MCC/panel x=1.641; 32 mm LV switchgear x=1.473; 102/153 mm MV
# switchgear x=0.973; open-air uses the VOA/HOA config factors).
_GAP_BY_CLASS = {
    "lv_switchgear": 32,
    "lv_mcc_panel": 25,
    "lv_cable": 13,
    "mv_switchgear_5kv": 104,
    "mv_switchgear_15kv": 153,
    "open_air": 40,
}

# [PS-4] Distance exponent x by equipment class — IEEE 1584-2002 Table 4.
# Cables are x = 2.000 (the gap-based inference used to lump the 13 mm cable
# gap into the MCC/panel exponent 1.641, understating incident energy ~11 %
# at 455 mm working distance — non-conservative on a printed safety label).
_X_BY_CLASS = {
    "lv_switchgear": 1.473,
    "lv_mcc_panel": 1.641,
    "lv_cable": 2.0,
    "mv_switchgear_5kv": 0.973,
    "mv_switchgear_15kv": 0.973,
    "open_air": 2.0,
}


def _get_gap(voltage_kv, equipment_class=None):
    """Get the conductor gap (mm) for a bus.

    An explicit equipment_class selects the IEEE 1584-2002 Table 4 gap
    (letting LV switchgear be distinguished from MCC/panel); otherwise the
    gap is inferred from the voltage level as before.
    """
    if equipment_class and equipment_class in _GAP_BY_CLASS:
        return _GAP_BY_CLASS[equipment_class]
    # Find closest match by voltage
    best_gap = 25
    best_diff = 1e6
    for v, g in _TYPICAL_GAP.items():
        diff = abs(v - voltage_kv)
        if diff < best_diff:
            best_diff = diff
            best_gap = g
    return best_gap


def _get_ppe(incident_energy):
    """Determine PPE category from incident energy (cal/cm²)."""
    for low, high, cat, name, desc in PPE_CATEGORIES:
        if low <= incident_energy < high:
            return cat, name, desc
    return -1, "DANGER", PPE_CATEGORIES[-1][4]


@dataclass
class ArcFlashBusResult:
    """Arc flash results for a single bus."""
    bus_id: str
    bus_name: str
    voltage_kv: float
    bolted_fault_ka: float
    arcing_current_ka: float
    arcing_current_reduced_ka: float  # For reduced arcing current variation
    incident_energy_cal: float  # cal/cm²
    incident_energy_reduced_cal: float  # For reduced arcing current
    arc_flash_boundary_mm: float
    clearing_time_s: float
    working_distance_mm: float
    electrode_config: str
    gap_mm: float
    ppe_category: int
    ppe_name: str
    ppe_description: str
    method: str = "IEEE 1584-2002"  # per-bus arc_flash_method actually used
    warning: str = ""
    label_html: str = ""  # Pre-formatted NFPA 70E label HTML
    recommendations: list = field(default_factory=list)


@dataclass
class ArcFlashResults:
    """Complete arc flash analysis results."""
    buses: dict  # bus_id -> ArcFlashBusResult
    method: str = "IEEE 1584-2002"
    warnings: list = field(default_factory=list)


def calc_arcing_current(ibf_ka, voc_kv, gap_mm, config="VCB"):
    """Calculate arcing current per IEEE 1584-2002 Eq. 1 & 2.

    IEEE 1584-2002 empirical model:
      For V < 1kV:  log(Ia) = K + 0.662×log(Ibf) + 0.0966×V + 0.000526×G
                              + 0.5588×V×log(Ibf) - 0.00304×G×log(Ibf)
      For V >= 1kV: log(Ia) = 0.00402 + 0.983×log(Ibf)

    Where: Ia, Ibf in kA; V in kV; G in mm;
           K = -0.153 (open air) or -0.097 (box/enclosed)

    Args:
        ibf_ka: Bolted fault current (kA rms)
        voc_kv: Open-circuit voltage (kV)
        gap_mm: Conductor gap (mm)
        config: Electrode configuration

    Returns:
        (iarc_ka, iarc_reduced_ka): Arcing current and reduced variation (kA)
    """
    ibf = max(ibf_ka, 0.01)  # kA
    log_ibf = math.log10(ibf)

    if voc_kv <= 1.0:
        # Low voltage model (IEEE 1584-2002 Eq. 1)
        # K = -0.153 for open air, -0.097 for enclosed
        K = -0.153 if config in ("VOA", "HOA") else -0.097
        log_iarc = (K
                    + 0.662 * log_ibf
                    + 0.0966 * voc_kv
                    + 0.000526 * gap_mm
                    + 0.5588 * voc_kv * log_ibf
                    - 0.00304 * gap_mm * log_ibf)
    else:
        # Medium voltage model (IEEE 1584-2002 Eq. 2)
        log_iarc = 0.00402 + 0.983 * log_ibf

    iarc = 10 ** log_iarc

    # Clamp: arcing current cannot exceed bolted fault current
    iarc = min(iarc, ibf)

    # Reduced arcing current variation factor (IEEE 1584-2002 §5.5)
    if voc_kv <= 1.0:
        # LV: the standard's 85% second calculation (§5.5 applies < 1 kV)
        iarc_reduced = iarc * 0.85
    else:
        # MV: INTENTIONAL conservative extension beyond the standard — the
        # 2002 §5.5 85% second calculation is defined only below 1 kV, so
        # no reduced-current check is required here at all. A milder 0.90
        # variation is evaluated anyway to catch protection that slows down
        # near its pickup at MV. Deliberate; do NOT "fix" this to 0.85.
        iarc_reduced = iarc * 0.90

    return iarc, iarc_reduced


def _distance_exponent_2002(voc_kv, gap_mm, config, equipment_class=None):
    """Distance exponent x (IEEE 1584-2002 Table 4).

    [PS-4] An explicit equipment class keys x directly (the authoritative
    Table 4 mapping). The gap-based fallback covers legacy calls: 25 mm LV
    MCC/panel, 32 mm LV switchgear, 102/153 mm MV switchgear — and ≤15 mm
    is the cable class, x = 2.000 at every voltage level (previously
    misread as MCC/panel 1.641, understating energy).
    """
    if config in ("VOA", "HOA"):
        return 2.0  # Open air (all voltages)
    if equipment_class and equipment_class in _X_BY_CLASS:
        return _X_BY_CLASS[equipment_class]
    if gap_mm <= 15:
        return 2.0  # Cable class (13 mm gap), Table 4
    if voc_kv <= 1.0:
        # LV enclosed: switchgear (gap ≥ 32mm) x=1.473; MCC/panel x=1.641
        return 1.473 if gap_mm >= 32 else 1.641
    return 0.973  # MV enclosed (5/15 kV switchgear)


def calc_incident_energy(iarc_ka, voc_kv, t_arc_s, gap_mm, dist_mm,
                         config="VCB", enclosure_mm=508, grounded=False,
                         equipment_class=None):
    """Calculate incident energy per IEEE 1584-2002 Eq. 3-5.

    IEEE 1584-2002:
      log(En) = K1 + K2 + 1.081×log(Ia) + 0.0011×G
      E = 4.184 × Cf × En × (t/0.2) × (610/D)^x

    Where:
      K1 = -0.792 (open air) or -0.555 (box/enclosed)
      K2 = 0 (ungrounded/HRG) or -0.113 (grounded) — use 0 as default
      Cf = 1.5 for V≤1kV, 1.0 above (Eq. 6)
      x = distance exponent from IEEE 1584 Table 4
      En in J/cm²; E in J/cm²; convert to cal/cm² by dividing by 4.184

    Args:
        iarc_ka: Arcing current (kA)
        voc_kv: Open-circuit voltage (kV)
        t_arc_s: Arc duration / clearing time (seconds)
        gap_mm: Conductor gap (mm)
        dist_mm: Working distance (mm)
        config: Electrode configuration (open air vs enclosed only)
        enclosure_mm: Enclosure width/depth (mm) — accepted for API
            compatibility but UNUSED: the 2002 model has no
            enclosure-size correction (that is a 1584-2018 feature)
        equipment_class: [PS-4] IEEE 1584-2002 Table 4 equipment class key
            (see _X_BY_CLASS). When given it selects the distance exponent x
            AUTHORITATIVELY — the gap-based inference misclassified the cable
            class (13 mm gap → MCC/panel x=1.641 instead of the Table 4 cable
            value x=2.000, understating energy ~11 % at 455 mm).

    Returns:
        Incident energy in cal/cm²
    """
    if iarc_ka <= 0 or t_arc_s <= 0:
        return 0.0

    # K1: configuration factor
    K1 = -0.792 if config in ("VOA", "HOA") else -0.555
    # K2: grounding factor (IEEE 1584-2002 Eq. 3): −0.113 for grounded
    # systems, 0 for ungrounded/high-resistance-grounded. Defaulting to 0
    # when the system grounding is unknown is conservative (overstates energy
    # by ~30% for grounded systems).
    K2 = -0.113 if grounded else 0

    # Normalized incident energy at 610mm, 0.2s (IEEE 1584-2002 Eq. 3)
    log_en = K1 + K2 + 1.081 * math.log10(iarc_ka) + 0.0011 * gap_mm
    en = 10 ** log_en  # J/cm²

    # Cf: calculation factor for voltage (IEEE 1584-2002 Eq. 6: 1.5 for ≤1kV, 1.0 above)
    cf = 1.5 if voc_kv <= 1.0 else 1.0

    x_factor = _distance_exponent_2002(voc_kv, gap_mm, config, equipment_class)

    # Scale to actual time and distance (IEEE 1584-2002 Eq. 5)
    # E = 4.184 × Cf × En × (t/0.2) × (610/D)^x  → in J/cm²
    e_joules = 4.184 * cf * en * (t_arc_s / 0.2) * (610.0 / dist_mm) ** x_factor

    # Convert J/cm² to cal/cm²
    e_cal = e_joules / 4.184

    return max(0, e_cal)


def calc_arc_flash_boundary(iarc_ka, voc_kv, t_arc_s, gap_mm,
                            config="VCB", enclosure_mm=508,
                            threshold_cal=1.2, grounded=False,
                            equipment_class=None):
    """Calculate arc flash boundary distance per IEEE 1584-2002.

    The arc flash boundary is the distance where incident energy
    equals the threshold (default 1.2 cal/cm² per NFPA 70E).

    Args:
        iarc_ka: Arcing current (kA)
        voc_kv: Open-circuit voltage (kV)
        t_arc_s: Arc duration (seconds)
        gap_mm: Conductor gap (mm)
        config: Electrode configuration
        enclosure_mm: Enclosure width (mm) — unused in the 2002 model
        threshold_cal: Energy threshold (cal/cm²)

    Returns:
        Arc flash boundary in mm
    """
    if iarc_ka <= 0 or t_arc_s <= 0 or threshold_cal <= 0:
        return 0.0

    # [AF2] Closed form, IEEE 1584-2002 Eq. 7:
    #   D_B = 610·[4.184·Cf·En·(t/0.2)/E_B]^(1/x)
    # i.e. the distance at which Eq. 5 falls to the threshold. E is a pure
    # power law in D, so D_B = 610·(E_610/E_B)^(1/x) with E_610 the energy
    # at the 610 mm normalising distance. This replaced a bisection held
    # between 300 mm and 50 m: a slow MV clearance (25 kA, 2 s, x = 0.973)
    # has a 73 m boundary and was reported as 50 m — 32 % short — and a
    # small LV boundary was reported at the 300 mm floor.
    e_610 = calc_incident_energy(iarc_ka, voc_kv, t_arc_s, gap_mm, 610.0,
                                 config, enclosure_mm, grounded,
                                 equipment_class=equipment_class)
    if e_610 <= 0:
        return 0.0
    x = _distance_exponent_2002(voc_kv, gap_mm, config, equipment_class)
    return round(610.0 * (e_610 / threshold_cal) ** (1.0 / x), 0)


# ── IEEE 1584-2018 model ─────────────────────────────────────────────────
# See module docstring for provenance/verification. Electrode configurations:
# VCB (vertical conductors, metal box), VCBB (vertical conductors, box,
# insulating barrier), HCB (horizontal conductors, box), VOA (vertical
# conductors, open air), HOA (horizontal conductors, open air).

# Table 1 — arcing-current regression coefficients at the three anchor
# voltages, per electrode configuration. Ia[kA] = 10^(k1+k2·lg(Ibf)+k3·lg(G))
# × (k4·Ibf⁶+k5·Ibf⁵+k6·Ibf⁴+k7·Ibf³+k8·Ibf²+k9·Ibf+k10), Ibf in kA, G in mm.
_TABLE1_2018 = {
    ("600", "VCB"): dict(k1=-0.04287, k2=1.035, k3=-0.083, k4=0, k5=0, k6=-4.783e-09, k7=1.962e-06, k8=-0.000229, k9=0.003141, k10=1.092),
    ("2700", "VCB"): dict(k1=0.0065, k2=1.001, k3=-0.024, k4=-1.557e-12, k5=4.556e-10, k6=-4.186e-08, k7=8.346e-07, k8=5.482e-05, k9=-0.003191, k10=0.9729),
    ("14300", "VCB"): dict(k1=0.005795, k2=1.015, k3=-0.011, k4=-1.557e-12, k5=4.556e-10, k6=-4.186e-08, k7=8.346e-07, k8=5.482e-05, k9=-0.003191, k10=0.9729),
    ("600", "VCBB"): dict(k1=-0.017432, k2=0.98, k3=-0.05, k4=0, k5=0, k6=-5.767e-09, k7=2.524e-06, k8=-0.00034, k9=0.01187, k10=1.013),
    ("2700", "VCBB"): dict(k1=0.002823, k2=0.995, k3=-0.0125, k4=0, k5=-9.204e-11, k6=2.901e-08, k7=-3.262e-06, k8=0.0001569, k9=-0.004003, k10=0.9825),
    ("14300", "VCBB"): dict(k1=0.014827, k2=1.01, k3=-0.01, k4=0, k5=-9.204e-11, k6=2.901e-08, k7=-3.262e-06, k8=0.0001569, k9=-0.004003, k10=0.9825),
    ("600", "HCB"): dict(k1=0.054922, k2=0.988, k3=-0.11, k4=0, k5=0, k6=-5.382e-09, k7=2.316e-06, k8=-0.000302, k9=0.0091, k10=0.9725),
    ("2700", "HCB"): dict(k1=0.001011, k2=1.003, k3=-0.0249, k4=0, k5=0, k6=4.859e-10, k7=-1.814e-07, k8=-9.128e-06, k9=-0.0007, k10=0.9881),
    ("14300", "HCB"): dict(k1=0.008693, k2=0.999, k3=-0.02, k4=0, k5=-5.043e-11, k6=2.233e-08, k7=-3.046e-06, k8=0.000116, k9=-0.001145, k10=0.9839),
    ("600", "VOA"): dict(k1=0.043785, k2=1.04, k3=-0.18, k4=0, k5=0, k6=-4.783e-09, k7=1.962e-06, k8=-0.000229, k9=0.003141, k10=1.092),
    ("2700", "VOA"): dict(k1=-0.02395, k2=1.006, k3=-0.0188, k4=-1.557e-12, k5=4.556e-10, k6=-4.186e-08, k7=8.346e-07, k8=5.482e-05, k9=-0.003191, k10=0.9729),
    ("14300", "VOA"): dict(k1=0.005371, k2=1.0102, k3=-0.029, k4=-1.557e-12, k5=4.556e-10, k6=-4.186e-08, k7=8.346e-07, k8=5.482e-05, k9=-0.003191, k10=0.9729),
    ("600", "HOA"): dict(k1=0.111147, k2=1.008, k3=-0.24, k4=0, k5=0, k6=-3.895e-09, k7=1.641e-06, k8=-0.000197, k9=0.002615, k10=1.1),
    ("2700", "HOA"): dict(k1=0.000435, k2=1.006, k3=-0.038, k4=0, k5=0, k6=7.859e-10, k7=-1.914e-07, k8=-9.128e-06, k9=-0.0007, k10=0.9981),
    ("14300", "HOA"): dict(k1=0.000904, k2=0.999, k3=-0.02, k4=0, k5=0, k6=7.859e-10, k7=-1.914e-07, k8=-9.128e-06, k9=-0.0007, k10=0.9981),
}

# Table 3/4/5 — normalised incident-energy regression coefficients at the
# 600 V / 2700 V / 14,300 V anchors respectively, per electrode configuration.
_TABLE3_2018 = {  # 600 V anchor
    "VCB": dict(k1=0.753364, k2=0.566, k3=1.752636, k4=0, k5=0, k6=-4.783e-09, k7=1.962e-06, k8=-0.000229, k9=0.003141, k10=1.092, k11=0, k12=-1.598, k13=0.957),
    "VCBB": dict(k1=3.068459, k2=0.26, k3=-0.098107, k4=0, k5=0, k6=-5.767e-09, k7=2.524e-06, k8=-0.00034, k9=0.01187, k10=1.013, k11=-0.06, k12=-1.809, k13=1.19),
    "HCB": dict(k1=4.073745, k2=0.344, k3=-0.370259, k4=0, k5=0, k6=-5.382e-09, k7=2.316e-06, k8=-0.000302, k9=0.0091, k10=0.9725, k11=0, k12=-2.03, k13=1.036),
    "VOA": dict(k1=0.679294, k2=0.746, k3=1.222636, k4=0, k5=0, k6=-4.783e-09, k7=1.962e-06, k8=-0.000229, k9=0.003141, k10=1.092, k11=0, k12=-1.598, k13=0.997),
    "HOA": dict(k1=3.470417, k2=0.465, k3=-0.261863, k4=0, k5=0, k6=-3.895e-09, k7=1.641e-06, k8=-0.000197, k9=0.002615, k10=1.1, k11=0, k12=-1.99, k13=1.04),
}
_TABLE4_2018 = {  # 2700 V anchor
    "VCB": dict(k1=2.40021, k2=0.165, k3=0.354202, k4=-1.557e-12, k5=4.556e-10, k6=-4.186e-08, k7=8.346e-07, k8=5.482e-05, k9=-0.003191, k10=0.9729, k11=0, k12=-1.569, k13=0.9778),
    "VCBB": dict(k1=3.870592, k2=0.185, k3=-0.736618, k4=0, k5=-9.204e-11, k6=2.901e-08, k7=-3.262e-06, k8=0.0001569, k9=-0.004003, k10=0.9825, k11=0, k12=-1.742, k13=1.09),
    "HCB": dict(k1=3.486391, k2=0.177, k3=-0.193101, k4=0, k5=0, k6=4.859e-10, k7=-1.814e-07, k8=-9.128e-06, k9=-0.0007, k10=0.9881, k11=0.027, k12=-1.723, k13=1.055),
    "VOA": dict(k1=3.880724, k2=0.105, k3=-1.906033, k4=-1.557e-12, k5=4.556e-10, k6=-4.186e-08, k7=8.346e-07, k8=5.482e-05, k9=-0.003191, k10=0.9729, k11=0, k12=-1.515, k13=1.115),
    "HOA": dict(k1=3.616266, k2=0.149, k3=-0.761561, k4=0, k5=0, k6=7.859e-10, k7=-1.914e-07, k8=-9.128e-06, k9=-0.0007, k10=0.9981, k11=0, k12=-1.639, k13=1.078),
}
_TABLE5_2018 = {  # 14,300 V anchor
    "VCB": dict(k1=3.825917, k2=0.11, k3=-0.999749, k4=-1.557e-12, k5=4.556e-10, k6=-4.186e-08, k7=8.346e-07, k8=5.482e-05, k9=-0.003191, k10=0.9729, k11=0, k12=-1.568, k13=0.99),
    "VCBB": dict(k1=3.644309, k2=0.215, k3=-0.585522, k4=0, k5=-9.204e-11, k6=2.901e-08, k7=-3.262e-06, k8=0.0001569, k9=-0.004003, k10=0.9825, k11=0, k12=-1.677, k13=1.06),
    "HCB": dict(k1=3.044516, k2=0.125, k3=0.245106, k4=0, k5=-5.043e-11, k6=2.233e-08, k7=-3.046e-06, k8=0.000116, k9=-0.001145, k10=0.9839, k11=0, k12=-1.655, k13=1.084),
    "VOA": dict(k1=3.405454, k2=0.12, k3=-0.93245, k4=-1.557e-12, k5=4.556e-10, k6=-4.186e-08, k7=8.346e-07, k8=5.482e-05, k9=-0.003191, k10=0.9729, k11=0, k12=-1.534, k13=0.979),
    "HOA": dict(k1=2.04049, k2=0.177, k3=1.005092, k4=0, k5=0, k6=7.859e-10, k7=-1.914e-07, k8=-9.128e-06, k9=-0.0007, k10=0.9981, k11=-0.05, k12=-1.633, k13=1.151),
}

# Table 7 — enclosure-size correction-factor CF(EES) quadratic coefficients,
# box configs only (VOA/HOA are always CF=1). "Typical" applies except for
# a small (<600V, <508×508×≤203.2mm) box, which uses "Shallow" (and inverts
# the quadratic — see _enclosure_correction_factor_2018).
_TABLE7_TYPICAL_2018 = {
    "VCB": (-0.000302, 0.03441, 0.4325),
    "VCBB": (-0.0002976, 0.032, 0.479),
    "HCB": (-0.0001923, 0.01935, 0.6899),
}
_TABLE7_SHALLOW_2018 = {
    "VCB": (0.002222, -0.02556, 0.6222),
    "VCBB": (-0.002778, 0.1194, -0.2778),
    "HCB": (-0.0005556, 0.03722, 0.4778),
}
_ENCLOSURE_AB_2018 = {"VCB": (4, 20), "VCBB": (10, 24), "HCB": (10, 22)}

# Typical equipment gap (mm) / enclosure width,height,depth (mm) by class —
# IEEE 1584-2018 Table 1 typical box sizes, keyed to match the existing
# 2002-model _GAP_BY_CLASS keys (equipment_class prop) 1:1.
_ENCLOSURE_DIMS_BY_CLASS_2018 = {
    "lv_switchgear": (508.0, 508.0, 508.0),       # 20x20x20 in
    "lv_mcc_panel": (355.6, 304.8, 203.2),         # 14x12x8 in (shallow-eligible)
    "lv_cable": (355.6, 304.8, 203.2),             # cable junction box, shallow
    "mv_switchgear_5kv": (914.4, 914.4, 914.4),    # 36x36x36 in
    "mv_switchgear_15kv": (1143.0, 762.0, 762.0),  # 45x30x30 in
}

# Table 2 — arcing-current variation correction factor VarCf as a degree-6
# polynomial in Voc (kV), k1..k7 highest degree first (Eq. 2):
#   VarCf = k1·V⁶ + k2·V⁵ + k3·V⁴ + k4·V³ + k5·V² + k6·V + k7
#   Iarc_min = Iarc · (1 − 0.5·VarCf)
# IEEE 1584-2018's analogue of the 2002 model's fixed 0.85 second
# calculation (§5.5). [AF-L1] This replaced a polynomial fitted to the seven
# spreadsheet voltages; the review found the fit was exactly 1 − 0.5·Table 2
# (to 1e-15), so the standard's own coefficients are now held instead.
_VARCF_2018 = {
    "VCB":  (0.0, -0.0000014269, 0.000083137, -0.0019382, 0.022366, -0.12645, 0.30226),
    "VCBB": (1.138e-06, -6.0287e-05, 0.0012758, -0.013778, 0.080217, -0.24066, 0.33524),
    "HCB":  (0.0, -3.097e-06, 0.00016405, -0.0033609, 0.033308, -0.16182, 0.34627),
    "VOA":  (9.5606e-07, -5.1543e-05, 0.0011161, -0.01242, 0.075125, -0.23584, 0.33696),
    "HOA":  (0.0, -3.1555e-06, 0.0001682, -0.0034607, 0.034124, -0.1599, 0.34629),
}


def _get_enclosure_dims_2018(bus_props, equipment_class):
    """Enclosure width/height/depth (mm): an explicit per-bus override (0 =
    auto) wins, else the equipment-class typical size, else a generic 508mm
    (20in) cube — mirroring the gap override pattern (conductor_gap_mm)."""
    w_override = float(bus_props.get("enclosure_size_mm", 0) or 0)
    h_override = float(bus_props.get("enclosure_height_mm", 0) or 0)
    d_override = float(bus_props.get("enclosure_depth_mm", 0) or 0)
    class_dims = _ENCLOSURE_DIMS_BY_CLASS_2018.get(equipment_class, (508.0, 508.0, 508.0))
    width = w_override if w_override > 0 else class_dims[0]
    height = h_override if h_override > 0 else class_dims[1]
    depth = d_override if d_override > 0 else class_dims[2]
    return width, height, depth


def _iarc_anchor_2018(ibf_ka, gap_mm, coef):
    """Arcing current (kA) at one Table 1 anchor voltage."""
    log_ia = coef["k1"] + coef["k2"] * math.log10(ibf_ka) + coef["k3"] * math.log10(gap_mm)
    poly = (coef["k4"] * ibf_ka ** 6 + coef["k5"] * ibf_ka ** 5 + coef["k6"] * ibf_ka ** 4
            + coef["k7"] * ibf_ka ** 3 + coef["k8"] * ibf_ka ** 2 + coef["k9"] * ibf_ka + coef["k10"])
    return (10 ** log_ia) * poly


def _iarc_anchors_2018(ibf_ka, gap_mm, config):
    return (
        _iarc_anchor_2018(ibf_ka, gap_mm, _TABLE1_2018[("600", config)]),
        _iarc_anchor_2018(ibf_ka, gap_mm, _TABLE1_2018[("2700", config)]),
        _iarc_anchor_2018(ibf_ka, gap_mm, _TABLE1_2018[("14300", config)]),
    )


def _reduced_current_ratio_2018(voc_kv, config):
    """Iarc_min / Iarc = 1 − 0.5·VarCf (IEEE 1584-2018 Eq. 2, Table 2)."""
    var_cf = 0.0
    for c in _VARCF_2018[config]:
        var_cf = var_cf * voc_kv + c
    return 1.0 - 0.5 * var_cf


def calc_arcing_current_2018(ibf_ka, voc_kv, gap_mm, config="VCB"):
    """Arcing current per IEEE 1584-2018: three-anchor regression (Table 1),
    blended by system voltage — a closed-form quadratic-in-1/Ia² combination
    below 600V, linear extrapolation/interpolation between the 600/2700/
    14,300V anchors above that.

    Returns (iarc_ka, iarc_reduced_ka, ratio) — `ratio` (Iarc_reduced/Iarc,
    the arcing-current variation factor at this voltage/config) is also
    needed by calc_incident_energy_2018/calc_arc_flash_boundary_2018 for
    their own reduced-current pass, which is NOT simply "substitute the
    reduced current into the existing formula" (see those functions).
    """
    ibf = max(ibf_ka, 0.01)
    ia600, ia2700, ia14300 = _iarc_anchors_2018(ibf, gap_mm, config)

    if voc_kv <= 0.6:
        term = ((0.6 / voc_kv) ** 2) * (1.0 / ia600 ** 2 - (0.36 - voc_kv ** 2) / (0.36 * ibf ** 2))
        iarc = 1.0 / math.sqrt(term) if term > 0 else ia600
    else:
        ia_1 = (ia2700 - ia600) / 2.1 * (voc_kv - 2.7) + ia2700
        ia_2 = (ia14300 - ia2700) / 11.6 * (voc_kv - 14.3) + ia14300
        iarc = ia_2 if voc_kv > 2.7 else (ia_1 * (2.7 - voc_kv) / 2.1 + ia_2 * (voc_kv - 0.6) / 2.1)

    iarc = min(iarc, ibf)  # clamp: arcing current cannot exceed bolted fault current
    ratio = _reduced_current_ratio_2018(voc_kv, config)
    return iarc, iarc * ratio, ratio


def _enclosure_correction_factor_2018(config, voc_kv, width_mm, height_mm, depth_mm):
    """Equipment enclosure size correction factor CF, IEEE 1584-2018.

    VOA/HOA (open air) are always CF=1 — the correction only applies to
    box configurations, whose energy scales with how much the enclosure
    walls redirect/concentrate the arc plasma relative to the "typical"
    test-box size the base regression (Table 3-5) was fitted at.
    """
    if config in ("VOA", "HOA"):
        return 1.0
    a, b = _ENCLOSURE_AB_2018[config]
    shallow = voc_kv < 0.6 and width_mm < 508 and height_mm < 508 and depth_mm <= 203.2
    width_capped = min(width_mm, 1244.6)
    height_capped = min(height_mm, 1244.6)

    def eq(dim_mm):
        return (660.4 + (dim_mm - 660.4) * (voc_kv + a) / b) / 25.4

    if width_mm < 508:
        width_1 = 20.0 if not shallow else 0.03937 * width_mm
    elif width_mm <= 660.4:
        width_1 = 0.03937 * width_mm
    elif width_mm <= 1244.6:
        width_1 = eq(width_mm)
    else:
        width_1 = eq(width_capped)

    # Height branches identically to width, EXCEPT that VCB (only) uses a
    # plain mm->in conversion instead of EQ_12 above 660.4mm — an asymmetry
    # in the source model, not a transcription simplification here.
    if height_mm < 508:
        height_1 = 20.0 if not shallow else 0.03937 * height_mm
    elif height_mm <= 660.4:
        height_1 = 0.03937 * height_mm
    elif height_mm <= 1244.6:
        height_1 = 0.03937 * height_mm if config == "VCB" else eq(height_mm)
    else:
        height_1 = 49.0 if config == "VCB" else eq(height_capped)

    ees = (height_1 + width_1) / 2.0
    b1, b2, b3 = (_TABLE7_SHALLOW_2018 if shallow else _TABLE7_TYPICAL_2018)[config]
    poly = b1 * ees ** 2 + b2 * ees + b3
    return (1.0 / poly) if shallow else poly


def _e_afb_denom_2018(ibf_ka, coef):
    return (coef["k4"] * ibf_ka ** 7 + coef["k5"] * ibf_ka ** 6 + coef["k6"] * ibf_ka ** 5
            + coef["k7"] * ibf_ka ** 4 + coef["k8"] * ibf_ka ** 3 + coef["k9"] * ibf_ka ** 2
            + coef["k10"] * ibf_ka)


def _e_anchor_2018(t_ms, gap_mm, ibf_ka, dist_mm, iarc_k3, iarc_k13, cf, coef):
    denom = _e_afb_denom_2018(ibf_ka, coef)
    exponent = (coef["k1"] + coef["k2"] * math.log10(gap_mm)
                + coef["k3"] * iarc_k3 / denom
                + coef["k11"] * math.log10(ibf_ka)
                + coef["k12"] * math.log10(dist_mm)
                + coef["k13"] * math.log10(iarc_k13)
                + math.log10(1.0 / cf))
    return (12.552 / 50.0) * t_ms * (10 ** exponent)


def calc_incident_energy_2018(iarc_ka, ratio, ibf_ka, voc_kv, t_arc_s, gap_mm,
                              dist_mm, config="VCB", cf=1.0):
    """Incident energy (cal/cm²) per IEEE 1584-2018.

    ``iarc_ka``: the resolved arcing current for THIS pass (either the full
    Iarc or the reduced Iarc from calc_arcing_current_2018).
    ``ratio``: Iarc_reduced/Iarc at this voltage/config from
    calc_arcing_current_2018 (pass 1.0 for the full-current pass).

    At V<=600V there is a single 600V-anchor formula (Table 3), and
    ``iarc_ka`` plugs directly into its current term — the reduced pass is
    just "the same formula, fed the reduced current" as in the 2002 model.
    Above 600V the anchor formulas (Table 3/4/5) do NOT reference the
    blended arcing current at all in the full-current pass (each anchor's
    OWN anchor current appears in both its terms) — so a reduced pass
    instead re-scales EACH of the three anchor currents by ``ratio``
    (verified empirically against the official spreadsheet's reduced-energy
    column; substituting only the final blended current, as the <=600V case
    might suggest by analogy, does NOT reproduce it — see
    backend/tests/test_regression.py::TestArcFlash2018).
    """
    if iarc_ka <= 0 or t_arc_s <= 0:
        return 0.0
    ibf = max(ibf_ka, 0.01)
    t_ms = t_arc_s * 1000.0
    ia600, ia2700, ia14300 = _iarc_anchors_2018(ibf, gap_mm, config)

    if voc_kv <= 0.6:
        e = _e_anchor_2018(t_ms, gap_mm, ibf, dist_mm, ia600, iarc_ka, cf, _TABLE3_2018[config])
        return max(0.0, e * 0.2390057356)

    ia600, ia2700, ia14300 = ia600 * ratio, ia2700 * ratio, ia14300 * ratio
    e600 = _e_anchor_2018(t_ms, gap_mm, ibf, dist_mm, ia600, ia600, cf, _TABLE3_2018[config])
    e2700 = _e_anchor_2018(t_ms, gap_mm, ibf, dist_mm, ia2700, ia2700, cf, _TABLE4_2018[config])
    e14300 = _e_anchor_2018(t_ms, gap_mm, ibf, dist_mm, ia14300, ia14300, cf, _TABLE5_2018[config])
    if voc_kv > 2.7:
        e = (e14300 - e2700) / 11.6 * (voc_kv - 14.3) + e14300
    else:
        e1 = (e2700 - e600) / 2.1 * (voc_kv - 2.7) + e2700
        e2 = (e14300 - e2700) / 11.6 * (voc_kv - 14.3) + e14300
        e = e1 * (2.7 - voc_kv) / 2.1 + e2 * (voc_kv - 0.6) / 2.1
    return max(0.0, e * 0.2390057356)


def calc_arc_flash_boundary_2018(iarc_ka, ratio, ibf_ka, voc_kv, t_arc_s, gap_mm,
                                 config="VCB", cf=1.0, threshold_cal=1.2):
    """Arc flash boundary (mm) per IEEE 1584-2018 — calculated at each anchor,
    then interpolated. This need not exactly invert interpolated incident energy
    at intermediate voltages. At each anchor solve for D at incident energy
    = ``threshold_cal`` (default 1.2 cal/cm², NFPA 70E bare-skin threshold),
    so unlike the 2002 model this needs no bisection. Same ``iarc_ka``/
    ``ratio``/reduced-pass semantics as calc_incident_energy_2018.
    """
    if iarc_ka <= 0 or t_arc_s <= 0 or threshold_cal <= 0:
        return 0.0
    ibf = max(ibf_ka, 0.01)
    t_ms = t_arc_s * 1000.0
    eb_const = threshold_cal * 50.0 / 3.0  # cal/cm² -> the model's internal "20" constant, generalised
    ia600, ia2700, ia14300 = _iarc_anchors_2018(ibf, gap_mm, config)

    def afb_anchor(iarc_k3, iarc_k13, coef):
        denom = _e_afb_denom_2018(ibf, coef)
        log_d = ((coef["k1"] + coef["k2"] * math.log10(gap_mm)
                  + coef["k3"] * iarc_k3 / denom
                  + coef["k11"] * math.log10(ibf)
                  + coef["k13"] * math.log10(iarc_k13)
                  + math.log10(1.0 / cf)
                  - math.log10(eb_const / t_ms))
                 / (-coef["k12"]))
        return 10 ** log_d

    if voc_kv <= 0.6:
        return round(afb_anchor(ia600, iarc_ka, _TABLE3_2018[config]), 0)

    ia600r, ia2700r, ia14300r = ia600 * ratio, ia2700 * ratio, ia14300 * ratio
    afb600 = afb_anchor(ia600r, ia600r, _TABLE3_2018[config])
    afb2700 = afb_anchor(ia2700r, ia2700r, _TABLE4_2018[config])
    afb14300 = afb_anchor(ia14300r, ia14300r, _TABLE5_2018[config])
    if voc_kv > 2.7:
        afb = (afb14300 - afb2700) / 11.6 * (voc_kv - 14.3) + afb14300
    else:
        afb1 = (afb2700 - afb600) / 2.1 * (voc_kv - 2.7) + afb2700
        afb2 = (afb14300 - afb2700) / 11.6 * (voc_kv - 14.3) + afb14300
        afb = afb1 * (2.7 - voc_kv) / 2.1 + afb2 * (voc_kv - 0.6) / 2.1
    return round(afb, 0)


# Source component types — used to identify the upstream (source) side of a bus.
# [AF4] Battery storage is a fault source in fault.py (_REAL_SOURCE_TYPES): a
# breaker on a BESS infeed was treated as a downstream feeder and skipped, so
# the arc was taken as cleared when the grid side opened while the BESS kept
# feeding it.
_SOURCE_TYPES = {"utility", "generator", "solar_pv", "wind_turbine", "battery"}

# Circuit-breaker mechanical opening time (s) added on top of a relay operate
# time — a typical 3-5 cycle breaker opens in 60-100 ms.
_BREAKER_OPENING_TIME_S = 0.08

# Total clearing time (s) of a breaker's own instantaneous element, IEEE 1584
# Table 1: moulded-case integral trip 1.5 cycles = 0.025 s (MCB, MCCB), LV
# power / insulated-case breaker 3 cycles = 0.050 s (ACB). Mirrors
# CB_INSTANTANEOUS_CLEAR_S in constants.js — this used 50 ms for every type
# and the frontend 20 ms, so Cable Sizing and compliance disagreed.
_CB_INSTANTANEOUS_CLEAR_S = {"mcb": 0.025, "mccb": 0.025, "acb": 0.05}


def _cb_instantaneous_clear_time(cb_type):
    return _CB_INSTANTANEOUS_CLEAR_S.get(str(cb_type or "mccb").lower(),
                                         _CB_INSTANTANEOUS_CLEAR_S["mccb"])


# Maximum clearing time per IEEE 1584 (2 s arc-sustainability assumption)
_MAX_CLEARING_TIME_S = 2.0

# [AF3] Shortest fuse clearing time credited: IEEE 1584 fuse guidance — when
# the arcing current lies beyond the bottom of the time-current curve, use
# 0.01 s (the curves are published down to 10 ms; the model's linear-in-time
# energy is not validated for shorter arcs). The gG table is extended below
# 10 ms by its I²t line, so a fuse deep in its current-limiting region was
# credited with 4.8 ms and its incident energy came out half the guide's.
_FUSE_MIN_CLEAR_S = 0.01

# ── gG fuse pre-arcing curves (IEC 60269) ────────────────────────────────
# Pre-arcing (minimum melting) time-current points: [current_A, time_s].
# Ported VERBATIM from frontend/js/constants.js FUSE_CURVES_GG so the arc
# flash engine and the frontend TCC display evaluate the same characteristic.
# [TC1] Fitted per rating to the IEC 60269-1 Table 3 gG gates
# (testing/tcc-review/build_gg_curves.py) — the previous single scaled shape
# pre-arced faster than Imin(0.1 s) for every rating from 100 A, understating
# the arc-flash clearing time. See constants.js for the construction.
_FUSE_CURVES_GG = {
    16:  [(25.6, 600), (46.3, 7.07), (113, 0.1), (141, 0.04), (226, 0.01), (353, 0.004)],
    20:  [(32, 600), (59.7, 7.07), (148, 0.1), (185, 0.04), (297, 0.01), (464, 0.004)],
    25:  [(40, 600), (75.6, 7.07), (197, 0.1), (247, 0.04), (395, 0.01), (617, 0.004)],
    32:  [(51.2, 600), (106, 7.07), (265, 0.1), (331, 0.04), (529, 0.01), (827, 0.004)],
    40:  [(64, 600), (134, 7.07), (342, 0.1), (428, 0.04), (684, 0.01), (1070, 0.004)],
    50:  [(80, 600), (177, 7.07), (462, 0.1), (578, 0.04), (924, 0.01), (1440, 0.004)],
    63:  [(101, 600), (226, 7.07), (607, 0.1), (759, 0.04), (1210, 0.01), (1900, 0.004)],
    80:  [(128, 600), (302, 7.07), (819, 0.1), (1020, 0.04), (1640, 0.01), (2560, 0.004)],
    100: [(160, 600), (410, 7.07), (1090, 0.1), (1360, 0.04), (2180, 0.01), (3410, 0.004)],
    125: [(200, 600), (504, 7.07), (1450, 0.1), (1810, 0.04), (2900, 0.01), (4530, 0.004)],
    160: [(256, 600), (661, 7.07), (1940, 0.1), (2420, 0.04), (3880, 0.01), (6060, 0.004)],
    200: [(320, 600), (873, 7.07), (2560, 0.1), (3190, 0.04), (5110, 0.01), (7990, 0.004)],
    250: [(400, 600), (1110, 7.07), (3410, 0.1), (4270, 0.04), (6830, 0.01), (10700, 0.004)],
    315: [(504, 600), (1520, 7.07), (4530, 0.1), (5660, 0.04), (9060, 0.01), (14200, 0.004)],
    400: [(640, 600), (2010, 7.07), (6020, 0.1), (7530, 0.04), (12000, 0.01), (18800, 0.004)],
    500: [(800, 600), (2600, 7.07), (7970, 0.1), (9970, 0.04), (15900, 0.01), (24900, 0.004)],
    630: [(1010, 600), (3350, 7.07), (10700, 0.1), (13300, 0.04), (21400, 0.01), (33400, 0.004)],
}

_FUSE_RATINGS_GG = sorted(_FUSE_CURVES_GG)


def _fuse_curve_points(rating_a):
    """gG pre-arcing curve points for an arbitrary rating.

    Mirrors frontend fuseCurvePoints(): tabulated ratings are returned
    directly; other ratings are ratio-scaled from the geometrically nearest
    standard curve (the table is one characteristic shape scaled per rating,
    so scaling is consistent with its construction). Returns None if the
    rating is invalid.
    """
    if not (rating_a > 0):
        return None
    key = int(rating_a)
    if key == rating_a and key in _FUSE_CURVES_GG:
        return _FUSE_CURVES_GG[key]
    best = min(_FUSE_RATINGS_GG, key=lambda r: abs(math.log(r / rating_a)))
    scale = rating_a / best
    return [[i * scale, t] for i, t in _FUSE_CURVES_GG[best]]


def _fuse_prearc_time(rating_a, current_a):
    """Fuse pre-arcing (melting) time by log-log interpolation of the
    characteristic points — same convention as frontend fuseTripTime().

    Returns math.inf below the minimum operating current, None if the
    rating is invalid.
    """
    points = _fuse_curve_points(rating_a)
    if not points:
        return None
    if current_a <= points[0][0]:
        return math.inf  # Below minimum operating current — fuse never melts
    if current_a >= points[-1][0]:
        return points[-1][1]
    for (i1, t1), (i2, t2) in zip(points, points[1:]):
        if i1 <= current_a <= i2:
            frac = (math.log10(current_a) - math.log10(i1)) / (math.log10(i2) - math.log10(i1))
            return 10 ** (math.log10(t1) + frac * (math.log10(t2) - math.log10(t1)))
    return points[-1][1]


# ── IDMT relay curves ────────────────────────────────────────────────────
# IEC 60255-151 / IEEE C37.112 constants, matching frontend/js/constants.js
# IDMT_CURVES:  t = TDS × (k / (M^a − 1) + c)   where M = I/Ipickup.
# 'Definite Time' is handled separately (t = time_dial seconds).
_IDMT_CURVES = {
    "IEC Standard Inverse": (0.14, 0.02, 0.0),
    "IEC Very Inverse": (13.5, 1.0, 0.0),
    "IEC Extremely Inverse": (80.0, 2.0, 0.0),
    "IEC Long Time Inverse": (120.0, 1.0, 0.0),
    "IEEE Moderately Inverse": (0.0515, 0.02, 0.114),
    "IEEE Very Inverse": (19.61, 2.0, 0.491),
    "IEEE Extremely Inverse": (28.2, 2.0, 0.1217),
}
_IDMT_DEFAULT_MAX_MULTIPLE = 20.0

# [TC3] Conventional non-tripping current (x Ir) and the MCB thermal constant,
# mirroring constants.js CB_CONV_NON_TRIP / MCB_THERMAL_K.
_CB_CONV_NON_TRIP = {"mcb": 1.13, "mccb": 1.05, "acb": 1.05}
_MCB_THERMAL_K = 30.0 * (2.55 ** 2 - 1.13 ** 2)  # [TC2] mirrors constants.js IDMT_MAX_MULTIPLE


def _relay_settings(props):
    """(pickup, tds, inst_pickup, inst_delay, curve, max_multiple) or None."""
    try:
        pickup = float(props.get("pickup_a", 100) or 0)
        tds = float(props.get("time_dial", 1.0) or 0)
        inst_pickup = float(props.get("inst_pickup_a", 0) or 0)
    except (TypeError, ValueError):
        return None
    inst_delay = props.get("inst_delay_s")
    inst_delay = 0.05 if inst_delay is None else float(inst_delay)
    # [TC2] IEC 60255-151 specifies the inverse characteristic up to G_D
    # (20 x Gs as shipped by relay manufacturers); above it the operate
    # time is held at t(G_D). 0 = no limit (pure equation). Absent -> 20.
    raw = props.get("idmt_max_multiple")
    try:
        max_multiple = _IDMT_DEFAULT_MAX_MULTIPLE if raw is None or raw == "" else float(raw)
    except (TypeError, ValueError):
        max_multiple = _IDMT_DEFAULT_MAX_MULTIPLE
    return (pickup, tds, inst_pickup, inst_delay,
            props.get("curve", "IEC Standard Inverse"), max_multiple)


def _idmt_time(settings, current_a):
    """Time-overcurrent (51) element operate time at a steady current, or None."""
    pickup, tds, _, _, curve, max_multiple = settings
    if pickup > 0 and current_a > pickup:
        if curve == "Definite Time":
            return tds  # time_dial is the fixed operate delay in seconds
        if curve in _IDMT_CURVES:
            k, a, c = _IDMT_CURVES[curve]
            m = current_a / pickup
            if max_multiple and max_multiple > 1:
                m = min(m, max_multiple)  # [TC2] held at t(G_D) above G_D
            return tds * (k / (m ** a - 1) + c)
    return None


def _static_operate_time(settings, current_a):
    t = _idmt_time(settings, current_a)
    _, _, inst_pickup, inst_delay, _, _ = settings
    # Instantaneous (50) element overrides when picked up
    if inst_pickup > 0 and current_a >= inst_pickup:
        t = inst_delay if t is None else min(t, inst_delay)
    return t


_DYN_T_MAX_S = 2.0   # IEEE 1584 clearing-time cap — nothing beyond matters


def _dynamic_operate_time(settings, series):
    """[C3] Operate time over a time-varying measured current: the 51
    element integrates its characteristic (IEC 60255-151 dynamic
    definition, integral of dt / t(I) = 1); the 50 element is a definite
    timer that resets on drop-off. Past _DYN_T_MAX_S the last measured value
    is extrapolated (the dc offset has decayed by then). None = no trip."""
    _, _, inst_pickup, inst_delay, _, _ = settings
    acc = 0.0
    inst_timer = 0.0
    t_prev = 0.0
    i_meas = 0.0
    for t, i_meas in series:
        dt = t - t_prev
        t_prev = t
        t51 = _idmt_time(settings, i_meas)
        if t51:
            acc += dt / t51
            if acc >= 1.0:
                return t
        if inst_pickup > 0 and i_meas >= inst_pickup:
            inst_timer += dt
            if inst_timer >= inst_delay:
                return t
        else:
            inst_timer = 0.0
        if t >= _DYN_T_MAX_S:
            break
    rem = []
    t51 = _idmt_time(settings, i_meas)
    if t51:
        rem.append((1.0 - acc) * t51)
    if inst_pickup > 0 and i_meas >= inst_pickup:
        rem.append(max(inst_delay - inst_timer, 0.0))
    return t_prev + min(rem) if rem else None


def _ct_dc_offset_delay(settings, current_a, sat, x_r, freq_hz):
    """[C3] Extra operate time caused by the dc offset: the relay's
    operate time over a fully offset fault minus over the symmetrical one,
    both through the same time-domain square-loop CT and one-cycle DFT (so
    the measuring window cancels). 0 when the core cannot saturate
    transiently (peak flux demand (1 + X/R) I Z <= V_sat)."""
    if x_r <= 0 or not ct_transient_saturates(current_a, sat, x_r):
        return 0.0
    t_off = _dynamic_operate_time(
        settings, ct_fundamental_series(current_a, sat, x_r, freq_hz, offset=True))
    t_sym = _dynamic_operate_time(
        settings, ct_fundamental_series(current_a, sat, x_r, freq_hz, offset=False))
    if t_off is None or t_sym is None:
        return 0.0
    return max(t_off - t_sym, 0.0)


def _relay_operate_time(props, current_a, ct_props=None, kappa=None, freq_hz=50.0):
    """Operate time (s) of an overcurrent relay at current_a (primary amps).

    Evaluates the relay's IDMT curve (curve/pickup_a/time_dial) and its
    instantaneous (50) element (inst_pickup_a/inst_delay_s, 0 = disabled),
    matching the frontend idmtTripTime() convention. Returns None when the
    relay never trips at this current (I ≤ pickup and no instantaneous).

    [PS-9 residual] When ``ct_props`` (the relay's associated CT's props)
    are given, current_a is first passed through the symmetrical CT
    saturation model (ct_model.py) — the TCC's ctEffectiveCurrent() step —
    so a relay fed by an undersized CT is evaluated at the fundamental it
    actually measures. [C3] ``kappa`` (IEC 60909 peak factor at the fault
    point) gives the X/R for the dc offset: the delay a fully offset fault
    adds through the time-domain CT is added on top (it replaced a kappa
    derating of the knee, which is not how dc saturation works).
    """
    settings = _relay_settings(props)
    if settings is None:
        return None
    if not ct_props:
        return _static_operate_time(settings, current_a)
    sat = ct_saturation_params(ct_props)
    t = _static_operate_time(settings, ct_effective_current(current_a, sat))
    if t is None:
        return None
    return t + _ct_dc_offset_delay(settings, current_a, sat,
                                   x_r_from_kappa(kappa), freq_hz)


def _build_relay_maps(components):
    """Map CT ids and CB ids to the overcurrent relay associated with them.

    Relays have no ports (they never appear in the wire graph) — they are
    resolved via their association props: associated_ct (measuring CT on the
    wire path) and trip_cb (CB the relay trips). Only phase-overcurrent
    relays (50/51, 67 — the default relay_type is 50/51) are considered:
    earth-fault (50N/51N), differential (87) and distance (21) elements do
    not carry the IDMT phase-curve semantics evaluated here.
    """
    relay_by_ct = {}
    relay_by_cb = {}
    for comp in components.values():
        if comp.type != "relay":
            continue
        if str(comp.props.get("relay_type", "50/51")) not in ("50/51", "67"):
            continue
        ct_id = comp.props.get("associated_ct")
        cb_id = comp.props.get("trip_cb")
        if ct_id:
            relay_by_ct[ct_id] = comp
        if cb_id:
            relay_by_cb[cb_id] = comp
    return relay_by_ct, relay_by_cb


def _leads_to_source(start_id, bus_id, components, adjacency, source_types=None):
    """Return True if a source is reachable from start_id without passing
    back through bus_id (i.e. the component sits on the source side of the bus)."""
    source_types = source_types or _SOURCE_TYPES
    visited = {bus_id, start_id}
    stack = [start_id]
    while stack:
        nid = stack.pop()
        comp = components.get(nid)
        if not comp:
            continue
        if comp.type in source_types:
            return True
        # An open CB/switch carries no fault current — it cannot connect the
        # bus to a source, so do not traverse through it (mirrors fault.py).
        if comp.type in ("cb", "switch") and comp.props.get("state") == "open":
            continue
        for neighbor_id, _, _ in adjacency.get(nid, []):
            if neighbor_id not in visited:
                visited.add(neighbor_id)
                stack.append(neighbor_id)
    return False


def _lv_small_transformer_exemption(bus, components, adjacency, voltage_kv):
    """[PS-13b] IEEE 1584-2002 §9.3.2: equipment below 240 V fed from a
    single transformer rated less than 125 kVA "need not be considered"
    for arc-flash assessment (the arc is unlikely to sustain).

    The engine conservatively computes the incident energy anyway; this
    helper returns True when the exemption's conditions hold so the result
    carries an advisory note. The walk stops at the first transformer or
    source on every branch from the bus; the exemption applies only when
    exactly one feeding transformer is found and it is < 125 kVA.
    """
    if voltage_kv >= 0.240:
        return False
    feeders = []
    visited = {bus.id}
    stack = [nid for nid, _, _ in adjacency.get(bus.id, [])]
    while stack:
        nid = stack.pop()
        if nid in visited:
            continue
        visited.add(nid)
        comp = components.get(nid)
        if not comp:
            continue
        if comp.type in ("transformer", "autotransformer"):
            feeders.append(float(comp.props.get("rated_mva", 1.0) or 1.0))
            continue  # the transformer defines this branch's source
        if comp.type in _SOURCE_TYPES:
            feeders.append(float("inf"))  # direct source — no exemption
            continue
        if comp.type in ("cb", "switch") and comp.props.get("state") == "open":
            continue
        for neighbor_id, _, _ in adjacency.get(nid, []):
            if neighbor_id not in visited:
                stack.append(neighbor_id)
    return len(feeders) == 1 and feeders[0] < 0.125


def _cb_has_electronic_trip(props):
    """Short-time / instantaneous elements apply: every ACB, and an MCCB
    picked with an electronic trip-unit profile (``trip_unit_kind`` written by
    the frontend TripUnit). Mirrors cbHasElectronicTrip in constants.js; a
    breaker without the prop keeps its thermal-magnetic model."""
    cb_type = props.get("cb_type", "mccb") or "mccb"
    return cb_type == "acb" or (cb_type == "mccb"
                                and props.get("trip_unit_kind") == "electronic")


def _cb_thermal_time(props, current_a, ir):
    """Long-time region of a breaker alone: the manufacturer's published curve
    when it has one, else the generic I²t model ([TC3], see below)."""
    cb_type = props.get("cb_type", "mccb") or "mccb"
    m = current_a / ir if ir > 0 else 0.0
    tabulated = thermal_curve_time(props.get("thermal_curve"), m, props)
    if tabulated is not None:
        return tabulated
    mnt = _CB_CONV_NON_TRIP.get(cb_type, _CB_CONV_NON_TRIP["mccb"])
    try:
        lt_class = float(props.get("long_time_delay", 10) or 10)
    except (TypeError, ValueError):
        lt_class = 10.0
    k = (_MCB_THERMAL_K * (lt_class / 10.0) if cb_type == "mcb"
         else lt_class * (36.0 - mnt * mnt))
    if m <= mnt:
        return 10000.0  # below conventional non-tripping current — no trip
    return min(k / (m * m - mnt * mnt), 10000.0)


def _cb_band_max_time(props, current_a, in_a, ir, magnetic_pickup):
    """Maximum clearing time (s) of a breaker that carries its manufacturer's
    published tolerances (``trip_tol``). Mirrors the frontend cbTripBand tMax
    (constants.js): an element is *certainly* active above pickup × (1 + tol);
    above a certain short-time / instantaneous pickup the published curve is
    that element's break time (the long-time element is not carried on beyond
    Isd, as on the manufacturer's own curves); below, the long-time element's
    maximum (10000 s = never). Short-time uses the published maximum BREAK
    time of the tsd setting — it already contains the opening time, so none is
    added."""
    tol = props["trip_tol"]
    cb_type = props.get("cb_type", "mccb") or "mccb"
    m = current_a / ir if ir > 0 else 0.0
    pu = tol.get("pickup") or [1.05, 1.05]
    lt = tol.get("long_time") or {}
    t = 10000.0
    if m > pu[1]:
        # the published time is nominal for a formula curve with a time tolerance
        # (ABB ±10 % up to 6 x In, ±20 % above): the slowest unit is the maximum
        t = _cb_thermal_time(props, current_a, ir) * (1 + tol_at(lt.get("time_tol"), current_a / in_a if in_a else 0))

    st = tol.get("short_time") or {}
    ins = tol.get("instantaneous") or {}
    electronic = _cb_has_electronic_trip(props)
    isd = pickup_amps(props, "short_time", float(props.get("short_time_pickup", 0) or 0),
                      in_a, ir) if electronic else 0.0
    ii = pickup_amps(props, "instantaneous", float(props.get("instantaneous_pickup", 0) or 0),
                     in_a, ir) if electronic else 0.0
    inst = ii if ii > 0 else pickup_amps(props, "magnetic", magnetic_pickup, in_a, ir)
    has_st = isd > 0 and not (ii > 0 and ii <= isd)
    if has_st and current_a >= isd * (1 + tol_at(st.get("pickup_tol"), isd / in_a if in_a else 0)):
        tsd = float(props.get("short_time_delay", 0) or 0)
        if isinstance(st.get("time_tol"), dict):
            tt = st["time_tol"]
            t = tsd + min(float(tt["rel"]) * tsd, float(tt["abs"]))
        else:
            default = (tsd or 0.1) + _BREAKER_OPENING_TIME_S
            t = float(table_lookup(st.get("break_s"), tsd, default))
    if current_a >= inst * (1 + tol_at(ins.get("pickup_tol"), inst / in_a if in_a else 0)):
        brk = ins.get("break_s")
        t = float(brk) if brk is not None else _cb_instantaneous_clear_time(cb_type)
    return min(t, 10000.0)


def _cb_self_clearing_time(props, current_a):
    """Clearing time of a CB from its own trip-unit model.

    [PROT-11] Mirrors the frontend cbTripTime() priority (constants.js).
    Each pickup is a multiple of its reference current — Ir = trip_rating ×
    thermal_pickup, or In = trip_rating where the trip unit fixes the element
    against In (``pickup_base``, see cb_settings.py):

      ACB (electronic trip unit):
        1. instantaneous:  instantaneous_pickup > 0 and I ≥ Ii → 0.05 s
        2. short-time:     short_time_pickup > 0 and I ≥ Isd
                           → short_time_delay + breaker opening time
                           (an ST-only ZSI/selectivity setup clears at the
                           intentional ST delay, NOT instantaneously)
      All types (MCCB magnetic / ACB fallback):
        3. magnetic:       I ≥ magnetic_pickup → 0.025 s MCB/MCCB,
                           0.05 s ACB (IEEE 1584 Table 1)
        4. thermal region: I²t inverse-time t = k/(M²−Mnt²) ([TC3]),
           exactly mirroring the frontend cbTripTime() TCC model ([PS-9] —
           previously a 0.5/1.0/2.0 s bucket heuristic that diverged from
           the device model the TCC plots).
    """
    trip_rating = float(props.get("trip_rating_a", 630))
    thermal_pickup = float(props.get("thermal_pickup", 1.0) or 1.0)
    ir = trip_rating * thermal_pickup  # primary amps at pickup
    magnetic_pickup = float(props.get("magnetic_pickup", 10))

    # A manufacturer's published tolerances: the MAXIMUM clearing time — the
    # time the breaker is guaranteed to have cleared by (the conservative
    # figure for incident energy and for the downstream side of grading)
    if isinstance(props.get("trip_tol"), dict):
        return _cb_band_max_time(props, current_a, trip_rating, ir, magnetic_pickup)

    # Electronic-trip short-time / instantaneous settings: every ACB, and an
    # MCCB with an electronic trip-unit profile
    if _cb_has_electronic_trip(props):
        inst_pickup = pickup_amps(props, "instantaneous",
                                  float(props.get("instantaneous_pickup", 0) or 0),
                                  trip_rating, ir)
        st_pickup = pickup_amps(props, "short_time",
                                float(props.get("short_time_pickup", 0) or 0),
                                trip_rating, ir)
        st_delay = float(props.get("short_time_delay", 0.1) or 0.1)
        if inst_pickup > 0 and current_a >= inst_pickup:
            return _cb_instantaneous_clear_time(props.get("cb_type", "mccb"))
        if st_pickup > 0 and current_a >= st_pickup:
            # Intentional short-time delay + breaker opening time
            return st_delay + _BREAKER_OPENING_TIME_S

    inst_threshold = pickup_amps(props, "magnetic", magnetic_pickup,
                                 trip_rating, ir)  # primary amps
    if current_a > 0 and current_a >= inst_threshold:
        # Instantaneous trip, total clearing per IEEE 1584 Table 1
        return _cb_instantaneous_clear_time(props.get("cb_type", "mccb"))
    # [PS-9] Thermal (long-time) region — _cb_thermal_time: the I²t
    # characteristic the frontend TCC plots (cbTripTime in constants.js) with
    # [TC3] its asymptote at the conventional non-tripping current (1.13 In
    # MCB, IEC 60898-1 Table 7; 1.05 Ir MCCB/ACB, IEC 60947-2 Table 6) and
    # t = k/(M² − Mnt²), k = class × (36 − Mnt²) so t(6×Ir) = class seconds
    # (an MCB: t(2.55 In) = 30 s at class 10). Below the non-tripping current
    # the device never trips on its own — a large time, so the caller's 2 s
    # IEEE 1584 cap (or an upstream device) governs.
    return _cb_thermal_time(props, current_a, ir)


def _device_clearing_time(comp, current_a, relay_by_ct, relay_by_cb,
                          components=None, kappa=None, freq_hz=50.0):
    """Clearing time (s) of a single protective element at current_a
    (primary amps at the device's voltage level), capped at 2.0 s.

    - CT with an associated relay: the relay's curve governs
      (relay operate time + breaker opening time). The CT IS `comp` here,
      so its own props are the saturation model input.
    - CB tripped by a relay (trip_cb): the relay's curve governs INSTEAD
      of the CB's own thermal-magnetic model. The relay's associated_ct
      (if any, resolved via `components`) feeds the same saturation model.
    - CB without a relay: thermal-magnetic model (no external CT — the
      trip unit's internal sensing is not modelled as a separate CT).
    - Fuse: gG pre-arcing curve evaluated at the arcing current, × 1.2
      for total clearing time (IEC 60269 practice, matching the frontend
      TCC convention); 2.0 s when the current is below the curve's
      minimum operating point.
    A relay that never picks up (I ≤ pickup, no instantaneous) leaves the
    path unprotected → 2.0 s.
    """
    if comp.type == "ct":
        relay = relay_by_ct.get(comp.id)
        t = (_relay_operate_time(relay.props, current_a, comp.props, kappa, freq_hz)
             if relay else None)
        if t is None:
            return _MAX_CLEARING_TIME_S
        return min(t + _BREAKER_OPENING_TIME_S, _MAX_CLEARING_TIME_S)

    if comp.type == "cb":
        relay = relay_by_cb.get(comp.id)
        if relay is not None:
            ct_id = relay.props.get("associated_ct")
            ct_comp = components.get(ct_id) if (ct_id and components) else None
            ct_props = ct_comp.props if ct_comp else None
            t = _relay_operate_time(relay.props, current_a, ct_props, kappa, freq_hz)
            if t is None:
                return _MAX_CLEARING_TIME_S
            return min(t + _BREAKER_OPENING_TIME_S, _MAX_CLEARING_TIME_S)
        return min(_cb_self_clearing_time(comp.props, current_a),
                   _MAX_CLEARING_TIME_S)

    if comp.type == "fuse":
        rating = float(comp.props.get("rated_current_a", 100) or 0)
        t_pre = _fuse_prearc_time(rating, current_a)
        if t_pre is None or math.isinf(t_pre):
            return _MAX_CLEARING_TIME_S
        # Pre-arc → total clearing: × 1.2 (project convention, tcc.js —
        # at least IEEE 1584's +15 % / +10 % melt-to-clear allowance).
        # [AF3] Floored at 0.01 s: the guide's value beyond the bottom of
        # the curve, however fast the fuse limits.
        return min(max(t_pre * 1.2, _FUSE_MIN_CLEAR_S), _MAX_CLEARING_TIME_S)

    return _MAX_CLEARING_TIME_S


def device_current_shares(fault_bus):
    """[AF1] Share of the bus's bolted 3-phase current carried by each
    element on an infeed path, in that element's own amps: element id →
    I_bf,element / I_bf,bus (from the fault study's branch contributions,
    which are referred across transformers by the rated ratio [F7]).
    Empty when the fault result has no branch detail."""
    ibf = getattr(fault_bus, "ik3", 0) or 0
    if ibf <= 0:
        return {}
    shares = {}
    for br in getattr(fault_bus, "branches", None) or []:
        if br.ik_ka and br.ik_ka > 0:
            shares[br.element_id] = br.ik_ka / ibf
    return shares


def get_clearing_time(bus, components, adjacency, iarc_ka=None, kappa=None,
                      freq_hz=50.0, device_share=None, source_types=None):
    """Estimate fault clearing time from upstream protection devices.

    ``kappa``: IEC 60909 peak factor at the faulted bus (fault_bus.kappa
    from the prior fault-analysis call); it gives the X/R for the CT's
    dc-offset (transient) saturation delay — see ct_model.py. ``freq_hz``:
    system frequency for that time-domain CT evaluation.

    ``device_share`` [AF1]: element id → the element's share of the bus
    bolted current (device_current_shares). Each device is timed at ITS OWN
    arcing current, I_arc × I_bf,device / I_bf (the IEEE 1584 procedure
    reads each device's curve at the arcing current flowing through it). Without it every infeed
    breaker was timed at the TOTAL arcing current, so on a board with two
    infeeds (or motor contribution) each breaker was credited with tripping
    faster than it does — a utility relay instantaneous set above the grid
    share but below the total read 0.08 s instead of 0.76 s, and the label
    came out at 40 % of the energy. Devices without a share (no branch
    detail) fall back to the total, referred across transformers.

    BFS from the faulted bus toward the source(s): the walk passes through
    non-device components (cables, buses, closed switches, CTs without
    relays, PTs, transformers, ...) and stops each branch at the NEAREST
    protective element found on it — a CB, a fuse, or a CT whose associated
    relay measures that path. Transformers are traversable (an upstream
    primary-side CB legitimately clears a secondary-side bus fault through
    the transformer), with the arcing current referred across the winding
    ratio (I_device = Iarc × V_bus / V_device, as the frontend TCC does).

    Only devices on the source side of the bus are considered — a
    downstream feeder breaker carries no bus-fault current and cannot
    clear a bus fault. A device is treated as upstream when a source
    (utility/generator/PV/wind) is reachable from it without passing
    back through the faulted bus. Open CBs/switches block the walk.

    Relays are resolved via their association props (associated_ct /
    trip_cb) since they have no ports and never appear in the wire graph;
    when a relay governs a device its IDMT curve is evaluated at the
    arcing current plus breaker opening time.

    Conservative assumption: with multiple upstream infeeds the arc is
    fed until the SLOWEST infeed path clears, so the maximum clearing
    time across infeed paths is used. An infeed path that reaches a
    source with no protective element on it — or whose relay never picks
    up at Iarc — counts as unprotected (2.0 s, the IEEE 1584 maximum).
    Falls back to 2.0 s when no upstream device is found.
    """
    # [DA3] source_types: the DC study passes its own (battery, rectifier,
    # charger) — with the AC set no DC source was ever reached, every DC
    # device was skipped as a "feeder" and every DC bus fell to 2.0 s.
    source_types = source_types or _SOURCE_TYPES
    iarc_a = (iarc_ka or 0) * 1000
    v_bus = float(bus.props.get("voltage_kv", 11) or 11)
    relay_by_ct, relay_by_cb = _build_relay_maps(components)

    path_times = []
    visited = {bus.id}
    queue = deque()
    for neighbor_id, _, _ in adjacency.get(bus.id, []):
        if neighbor_id not in visited:
            visited.add(neighbor_id)
            queue.append((neighbor_id, v_bus))

    while queue:
        nid, v_here = queue.popleft()
        comp = components.get(nid)
        if not comp:
            continue
        # An open device carries no fault current — it cannot connect the
        # bus to a source or clear the fault, so it blocks the walk.
        if comp.type in ("cb", "switch") and comp.props.get("state") == "open":
            continue
        if comp.type in source_types:
            # Source reached with no protective element on this infeed
            # path — the arc is fed for the full IEEE 1584 maximum.
            path_times.append(_MAX_CLEARING_TIME_S)
            continue

        is_device = comp.type in ("cb", "fuse") or (
            comp.type == "ct" and nid in relay_by_ct)
        if is_device:
            # Skip downstream feeder devices — they do not clear a bus fault
            if not _leads_to_source(nid, bus.id, components, adjacency, source_types):
                continue
            if device_share and nid in device_share:
                # [AF1] This device's own share, already in its own amps
                i_dev = iarc_a * device_share[nid]
            else:
                # Refer the arcing current to the device's voltage level
                i_dev = iarc_a * v_bus / v_here if v_here > 0 else iarc_a
            path_times.append(
                _device_clearing_time(comp, i_dev, relay_by_ct, relay_by_cb,
                                      components, kappa, freq_hz))
            continue  # nearest device found — stop this branch

        # Transparent element — keep walking; track the voltage level
        # across transformers for current referral.
        v_next = v_here
        if comp.type == "transformer":
            hv = float(comp.props.get("voltage_hv_kv", 11) or 0)
            lv = float(comp.props.get("voltage_lv_kv", 0.4) or 0)
            if hv > 0 and lv > 0:
                v_next = hv if abs(v_here - lv) < abs(v_here - hv) else lv
        for neighbor_id, _, _ in adjacency.get(nid, []):
            if neighbor_id not in visited:
                visited.add(neighbor_id)
                queue.append((neighbor_id, v_next))

    if not path_times:
        return _MAX_CLEARING_TIME_S  # Maximum clearing time per IEEE 1584

    # Slowest infeed path governs (conservative for multi-infeed buses)
    return min(max(path_times), _MAX_CLEARING_TIME_S)


def run_arc_flash(project_data, fault_results):
    """Run arc flash analysis using fault analysis results.

    Args:
        project_data: ProjectData with all components
        fault_results: FaultResults from prior fault analysis

    Returns:
        ArcFlashResults
    """
    components = {c.id: c for c in project_data.components}
    # distribution_board is a bus-like node (see EE-1): a fault level is now
    # computed at each board, so arc flash is evaluated there too.
    buses = {c.id: c for c in project_data.components
             if c.type in ("bus", "distribution_board")
             and str(c.props.get("system", "ac")).lower() != "dc"}

    # Build adjacency
    adjacency = {}
    for w in project_data.wires:
        fc, tc = w.fromComponent, w.toComponent
        if fc not in adjacency:
            adjacency[fc] = []
        if tc not in adjacency:
            adjacency[tc] = []
        adjacency[fc].append((tc, w.fromPort, w.toPort))
        adjacency[tc].append((fc, w.toPort, w.fromPort))

    results = {}
    warnings = []
    try:
        freq_hz = float(getattr(project_data, "frequency", 50) or 50)
    except (TypeError, ValueError):
        freq_hz = 50.0

    methods_used = set()
    from .single_phase import single_phase_nodes
    single_phase = single_phase_nodes(project_data)

    for bus_id, bus in buses.items():
        voltage_kv = float(bus.props.get("voltage_kv", 0.4 if bus.type == "distribution_board" else 11))
        bus_name = bus.props.get("name", bus_id)
        working_dist = float(bus.props.get("working_distance_mm", 455))
        electrode_config = bus.props.get("electrode_config", "VCB")
        enclosure_mm = float(bus.props.get("enclosure_size_mm", 508))
        # Absent ⇒ "IEEE 1584-2002" so projects saved before the 2018 method
        # was added stay byte-identical; new buses default to 2018 (the
        # current edition) via their constants.js COMPONENT_DEFS.
        method = bus.props.get("arc_flash_method") or "IEEE 1584-2002"
        methods_used.add(method)

        # Get bolted fault current from fault results
        fault_bus = fault_results.buses.get(bus_id)
        if not fault_bus or not fault_bus.ik3:
            if fault_bus is not None and bus_id in single_phase and fault_bus.ik1:
                warnings.append(
                    f"Board '{bus_name}' is single phase: IEEE 1584 covers three-phase arcs only, "
                    "so no arc flash label is produced for it")
            elif fault_bus is not None:
                # A bus with a fault result but zero current is de-energized
                # (isolated by an open device) — no arc is possible, so no
                # label is produced for it. Saying "run fault analysis first"
                # here would send the user chasing a study they already ran.
                warnings.append(
                    f"Bus '{bus_name}' is de-energized (no prospective fault "
                    "current) — no arc flash label produced")
            else:
                warnings.append(f"No fault data for bus '{bus_name}' — run fault analysis first")
            continue

        ibf_ka = fault_bus.ik3  # 3-phase bolted fault current
        # [AF1] Each infeed device is timed at its own share of Iarc
        shares = device_current_shares(fault_bus)

        # [gap #7] Conductor gap: an explicit per-bus override wins, then the
        # equipment class (so LV switchgear 32 mm vs MCC/panel 25 mm can be
        # modelled), else inferred from voltage.
        equipment_class = bus.props.get("equipment_class") or None
        gap_override = float(bus.props.get("conductor_gap_mm", 0) or 0)
        gap_mm = gap_override if gap_override > 0 else _get_gap(voltage_kv, equipment_class)

        # Validate IEEE 1584 applicability — collect all warnings (not just the last)
        validity_warnings = []
        ibf_a = ibf_ka * 1000
        if method == "IEEE 1584-2018":
            # IEEE 1584-2018's bolted-current validity range is split by
            # voltage class (differs from the 2002 model's flat 700A floor).
            if voltage_kv <= 0.6:
                if ibf_a < 500:
                    validity_warnings.append("Below IEEE 1584-2018 range for ≤600V (< 500A)")
                elif ibf_a > 106000:
                    validity_warnings.append("Above IEEE 1584-2018 range (> 106kA)")
                gap_lo, gap_hi = 6.35, 76.2
            else:
                if ibf_a < 200:
                    validity_warnings.append("Below IEEE 1584-2018 range for >600V (< 200A)")
                elif ibf_a > 65000:
                    validity_warnings.append("Above IEEE 1584-2018 range for >600V (> 65kA)")
                gap_lo, gap_hi = 19.05, 254.0
        else:
            # [EE-10] 700 A model floor per IEEE 1584-2002 §1.2 (and the module
            # header) — the previous 500 A check under-warned
            if ibf_a < 700:
                validity_warnings.append("Below IEEE 1584 range (< 700A)")
            elif ibf_a > 106000:
                validity_warnings.append("Above IEEE 1584 range (> 106kA)")
            # §1.2 states 13-152 mm; the 153 mm 15 kV switchgear gap this
            # module uses (Table 4) is not treated as extrapolation.
            gap_lo, gap_hi = 13.0, 153.0
        # [AF7] Gap range per edition. The 2002 check used 6.35-76.2 mm (the
        # 2018 LV range), so every 2002 MV switchgear bus (104/153 mm) carried
        # an "extrapolated" warning, while 2018 buses were never checked.
        if gap_mm < gap_lo or gap_mm > gap_hi:
            validity_warnings.append(
                f"Gap {gap_mm:g} mm outside the {method} model range "
                f"({gap_lo:g}-{gap_hi:g} mm) — results extrapolated")
        # [AF7] Both editions are fitted at working distances of 305 mm and up.
        if working_dist < 305:
            validity_warnings.append(
                f"Working distance {working_dist:g} mm below the IEEE 1584 model "
                "range (≥ 305 mm) — results extrapolated")
        if voltage_kv > 15:
            validity_warnings.append(f"Voltage {voltage_kv}kV exceeds IEEE 1584 range (≤ 15kV)")
        if voltage_kv < 0.208:
            validity_warnings.append(f"Voltage {voltage_kv}kV below IEEE 1584 range (≥ 208V)")
        # [R3/PS-1 fallback] An overstated bolted current means a HIGHER
        # assumed arcing current → faster assumed device clearing → LOWER
        # incident energy: non-conservative on a printed safety label.
        if getattr(fault_bus, "thevenin_basis", None) == "per-path-fallback":
            validity_warnings.append(
                "UNRELIABLE: fault current is a per-path fallback on a meshed "
                "topology (nodal solve failed) — bolted current overstated, "
                "incident energy may be UNDERSTATED; do not use for labels")
        warn = "; ".join(validity_warnings)

        if method == "IEEE 1584-2018":
            width_mm, height_mm, depth_mm = _get_enclosure_dims_2018(bus.props, equipment_class)
            cf = _enclosure_correction_factor_2018(electrode_config, voltage_kv,
                                                   width_mm, height_mm, depth_mm)
            if electrode_config not in ("VOA", "HOA") and max(width_mm, height_mm) > 1244.6:
                # [AF7] Table 6 caps the enclosure at 1244.6 mm (49 in); a
                # larger box is evaluated as 1244.6 mm.
                warn = "; ".join(([warn] if warn else []) + [
                    "Enclosure larger than the IEEE 1584-2018 range (1244.6 mm) "
                    "— evaluated at 1244.6 mm"])

            iarc, iarc_reduced, ratio = calc_arcing_current_2018(
                ibf_ka, voltage_kv, gap_mm, electrode_config)

            t_clear = get_clearing_time(bus, components, adjacency, iarc,
                                        kappa=fault_bus.kappa, freq_hz=freq_hz,
                                        device_share=shares)
            e_cal = calc_incident_energy_2018(iarc, 1.0, ibf_ka, voltage_kv,
                                              t_clear, gap_mm, working_dist,
                                              electrode_config, cf)

            # Reduced arcing current (IEEE 1584-2018's voltage/config-dependent
            # variation factor, replacing 2002's flat 0.85): re-evaluate the
            # actual protective-device TCC at the reduced current too.
            t_clear_reduced = get_clearing_time(bus, components, adjacency,
                                                iarc_reduced, kappa=fault_bus.kappa, freq_hz=freq_hz,
                                        device_share=shares)
            e_cal_reduced = calc_incident_energy_2018(iarc_reduced, ratio, ibf_ka,
                                                      voltage_kv, t_clear_reduced,
                                                      gap_mm, working_dist,
                                                      electrode_config, cf)

            e_worst = max(e_cal, e_cal_reduced)

            afb_full = calc_arc_flash_boundary_2018(iarc, 1.0, ibf_ka, voltage_kv,
                                                     t_clear, gap_mm, electrode_config, cf)
            afb_reduced = calc_arc_flash_boundary_2018(iarc_reduced, ratio, ibf_ka,
                                                        voltage_kv, t_clear_reduced,
                                                        gap_mm, electrode_config, cf)
            afb = max(afb_full, afb_reduced)
        else:
            # System grounding for the K2 factor (IEEE 1584-2002 Eq. 3). Unknown
            # → treated as ungrounded (K2=0), which is conservative.
            grounded = str(bus.props.get("system_grounded", "unknown")).lower() in (
                "grounded", "solidly", "effectively", "yes", "true")

            # Calculate arcing current
            iarc, iarc_reduced = calc_arcing_current(ibf_ka, voltage_kv, gap_mm,
                                                      electrode_config)

            # Estimate clearing time from upstream protection devices,
            # using the arcing current to resolve instantaneous vs delayed trips
            t_clear = get_clearing_time(bus, components, adjacency, iarc,
                                        kappa=fault_bus.kappa, freq_hz=freq_hz,
                                        device_share=shares)

            # Incident energy at working distance
            e_cal = calc_incident_energy(iarc, voltage_kv, t_clear, gap_mm,
                                         working_dist, electrode_config,
                                         enclosure_mm, grounded,
                                         equipment_class=equipment_class)

            # Reduced arcing current check (IEEE 1584-2002 §5.5): the lower current
            # may sit below instantaneous pickups, slowing protection. Re-evaluate
            # the actual protective-device TCC at the reduced current rather than
            # scaling t_clear by a fixed heuristic — the true ratio for an IDMT
            # relay near pickup can be several×, not 1.5×.
            t_clear_reduced = get_clearing_time(bus, components, adjacency,
                                                iarc_reduced, kappa=fault_bus.kappa, freq_hz=freq_hz,
                                        device_share=shares)
            e_cal_reduced = calc_incident_energy(iarc_reduced, voltage_kv,
                                                  t_clear_reduced, gap_mm,
                                                  working_dist, electrode_config,
                                                  enclosure_mm, grounded,
                                                  equipment_class=equipment_class)

            # Use worst case (higher energy)
            e_worst = max(e_cal, e_cal_reduced)

            # Arc flash boundary — evaluate for both the full and reduced arcing
            # current (the reduced current clears more slowly, so it can push the
            # boundary further out) and report the worst (largest) distance.
            afb_full = calc_arc_flash_boundary(iarc, voltage_kv, t_clear, gap_mm,
                                               electrode_config, enclosure_mm,
                                               grounded=grounded,
                                               equipment_class=equipment_class)
            afb_reduced = calc_arc_flash_boundary(iarc_reduced, voltage_kv,
                                                  t_clear_reduced, gap_mm,
                                                  electrode_config, enclosure_mm,
                                                  grounded=grounded,
                                                  equipment_class=equipment_class)
            afb = max(afb_full, afb_reduced)

        # [AF-L2] The clearing time reported (and printed on the label) is the
        # one behind the reported energy — the reduced-current pass when that
        # governs, not always the full-current one.
        t_governing = t_clear_reduced if e_cal_reduced > e_cal else t_clear

        # [PS-13b/c] Advisory notes (conservative direction: the energy is
        # reported anyway). [AF-L3] Each edition's own wording.
        _notes = []
        if method == "IEEE 1584-2018":
            if voltage_kv <= 0.240 and ibf_ka < 2.0:
                _notes.append(
                    "IEEE 1584-2018: a sustained arc is less likely at 240 V or "
                    "below with under 2 kA available; incident energy is "
                    "conservatively reported anyway")
        elif _lv_small_transformer_exemption(bus, components, adjacency, voltage_kv):
            _notes.append(
                "IEEE 1584-2002: <240 V bus fed by a single transformer <125 kVA "
                "may be exempted from arc-flash assessment; incident energy "
                "is conservatively reported anyway")
        if _notes:
            warn = "; ".join(([warn] if warn else []) + _notes)

        # PPE category
        ppe_cat, ppe_name, ppe_desc = _get_ppe(e_worst)

        # Generate NFPA 70E label
        label = _generate_label(bus_name, voltage_kv, e_worst, afb, ppe_cat,
                                ppe_name, ppe_desc, ibf_ka, t_governing, method,
                                working_dist)

        results[bus_id] = ArcFlashBusResult(
            bus_id=bus_id,
            bus_name=bus_name,
            voltage_kv=voltage_kv,
            bolted_fault_ka=round(ibf_ka, 2),
            arcing_current_ka=round(iarc, 2),
            arcing_current_reduced_ka=round(iarc_reduced, 2),
            incident_energy_cal=round(e_worst, 2),
            incident_energy_reduced_cal=round(e_cal_reduced, 2),
            arc_flash_boundary_mm=round(afb, 0),
            clearing_time_s=round(t_governing, 3),
            working_distance_mm=working_dist,
            electrode_config=electrode_config,
            gap_mm=gap_mm,
            ppe_category=ppe_cat,
            ppe_name=ppe_name,
            ppe_description=ppe_desc,
            method=method,
            warning=warn,
            label_html=label,
        )

    # Generate recommendations for each bus
    for bus_id, r in results.items():
        r.recommendations = _generate_recommendations(r, buses[bus_id], components, adjacency)

    overall_method = methods_used.pop() if len(methods_used) == 1 else (
        "IEEE 1584-2002 / 2018 (per bus)" if methods_used else "IEEE 1584-2002")
    return ArcFlashResults(buses=results, warnings=warnings, method=overall_method)


def _generate_recommendations(result, bus, components, adjacency):
    """Generate actionable recommendations to reduce arc flash incident energy.

    Analyzes the key factors (clearing time, working distance, electrode config,
    available fault current) and suggests practical mitigation strategies.
    """
    recs = []
    e = result.incident_energy_cal
    t = result.clearing_time_s
    ppe = result.ppe_category
    vkv = result.voltage_kv

    if ppe <= 0:
        return recs  # Already safe — no recommendations needed

    # 1. Reduce clearing time (biggest impact on incident energy)
    if t > 0.1:
        recs.append(
            f"Reduce clearing time (currently {t*1000:.0f} ms). "
            "Install or enable instantaneous trip on upstream circuit breakers. "
            "A zone-selective interlocking (ZSI) scheme can reduce trip times to <100 ms."
        )
    if t > 0.5:
        recs.append(
            "Consider adding a bus differential relay (87B) for sub-cycle clearing (<50 ms). "
            "This is one of the most effective methods to reduce arc flash energy."
        )

    # 2. Maintenance mode / temporary settings
    if ppe >= 2:
        recs.append(
            "Use a maintenance mode switch on upstream breakers to temporarily lower "
            "instantaneous pickup during maintenance. This reduces clearing time when "
            "workers are exposed."
        )

    # 3. Arc flash relay
    if e > 4.0:
        recs.append(
            "Install an arc flash detection relay (light/pressure sensor) for <35 ms clearing. "
            "Arc flash relays detect UV light and current simultaneously, providing "
            "the fastest possible fault clearing."
        )

    # 4. Increase working distance
    if result.working_distance_mm < 610:
        recs.append(
            f"Increase working distance from {result.working_distance_mm} mm to 610 mm or more. "
            "Incident energy decreases significantly with distance (inverse square relationship)."
        )

    # 5. Remote operation
    if ppe >= 3:
        recs.append(
            "Implement remote racking and remote operation of circuit breakers "
            "to eliminate personnel exposure during switching operations."
        )

    # 6. Reduce available fault current
    if result.bolted_fault_ka > 30:
        recs.append(
            f"Available fault current is high ({result.bolted_fault_ka:.1f} kA). "
            "Consider current-limiting fuses or current-limiting reactors to reduce "
            "the available fault level at this bus."
        )

    # 7. Current-limiting fuses
    has_fuse = False
    for neighbor_id, _, _ in adjacency.get(bus.id, []):
        comp = components.get(neighbor_id)
        if comp and comp.type == "fuse":
            has_fuse = True
            break
    if not has_fuse and ppe >= 2:
        recs.append(
            "Install current-limiting fuses upstream. Current-limiting fuses can "
            "clear faults in less than half a cycle, dramatically reducing incident energy."
        )

    # 8. Electrode configuration change
    if result.electrode_config in ("VCB", "VCBB"):
        recs.append(
            "Evaluate changing to open-air electrode configuration (VOA/HOA) where possible. "
            "Enclosed configurations concentrate arc energy, increasing incident energy."
        )

    # 9. Voltage-specific: MV
    if vkv > 1.0 and ppe >= 3:
        recs.append(
            "For medium-voltage equipment, consider vacuum circuit breakers with 3-cycle "
            "clearing or SF6 breakers. Ensure protection relay settings are coordinated "
            "for minimum operating time at the available fault current."
        )

    # 10. Engineering controls
    if ppe >= 4 or ppe == -1:
        recs.append(
            "CRITICAL: Incident energy exceeds safe work limits. "
            "Evaluate de-energizing the equipment before work (NFPA 70E §130.2). "
            "If energized work is necessary, perform an energized electrical work permit "
            "per NFPA 70E §130.2(A) and ensure a qualified safety observer is present."
        )

    return recs


def min_arc_rating_text(energy_cal):
    """Minimum arc rating of clothing for a label (NFPA 70E §130.5(H)): the
    incident energy rounded UP to 0.1 cal/cm²; none needed below 1.2."""
    if energy_cal < 1.2:
        return "not required (< 1.2 cal/cm²)"
    if energy_cal >= 40.0:
        return "no PPE category applies (> 40 cal/cm²)"
    return f"{math.ceil(energy_cal * 10 - 1e-9) / 10:.1f} cal/cm²"


def _generate_label(bus_name, voltage_kv, energy, boundary_mm, ppe_cat,
                    ppe_name, ppe_desc, ibf_ka, t_clear, method="IEEE 1584-2002",
                    working_dist_mm=None):
    """Generate NFPA 70E arc flash warning label text.

    [AF6] NFPA 70E §130.5(H): nominal voltage, arc flash boundary, and the
    available incident energy WITH its working distance or the PPE category
    — not both — plus optionally the minimum arc rating of clothing. The
    label printed the energy with no working distance and the category
    beside it; it now gives energy at the working distance and the minimum
    arc rating, and no category. (The results table keeps the category.)
    """
    boundary_in = round(boundary_mm / 25.4, 1)
    boundary_ft = round(boundary_in / 12, 1)

    if ppe_cat == -1:
        header = "⚠ DANGER — ARC FLASH HAZARD"
    elif ppe_cat >= 3:
        header = "⚠ WARNING — ARC FLASH HAZARD"
    else:
        header = "⚡ CAUTION — ARC FLASH HAZARD"

    at_wd = f" at {working_dist_mm:.0f} mm" if working_dist_mm else ""
    label = f"""{header}
Equipment: {bus_name}
Nominal Voltage: {voltage_kv} kV
Arc Flash Boundary: {boundary_ft} ft ({boundary_mm:.0f} mm)
Incident Energy: {energy:.1f} cal/cm²{at_wd}
Minimum Arc Rating: {min_arc_rating_text(energy)}
Bolted Fault: {ibf_ka:.1f} kA
Clearing Time: {t_clear:.3f} s
Method: {method}"""

    return label
