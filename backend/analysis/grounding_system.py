"""Grounding System Analysis — IEEE 80 (Guide for Safety in AC Substation Grounding).

Calculates ground grid resistance, touch and step potentials, ground
potential rise (GPR), and conductor sizing for each bus/substation.
Uses fault current results from IEC 60909 analysis.

Key IEEE 80 equations (uniform soil):
  - Grid resistance (Sverak, IEEE 80 §14.2):
      R_g = ρ × [1/L_T + 1/√(20A) × (1 + 1/(1 + h√(20/A)))]
  - Ground potential rise: GPR = I_G × R_g,  I_G = D_f × S_f × 3I₀ (remote share)
  - Touch voltage limit: E_touch = (1000 + 1.5 × C_s × ρ_s) × k / √t_s
  - Step voltage limit: E_step = (1000 + 6 × C_s × ρ_s) × k / √t_s
    (k = 0.116 for 50 kg body weight, 0.157 for 70 kg)
  - Mesh voltage (actual touch): E_m = ρ × I_G × K_m × K_i / L_M
  - Step voltage (actual step): E_s = ρ × I_G × K_s × K_i / L_S
  - Conductor sizing (Onderdonk, IEEE 80-2013 Eq. 37):
      A_mm² = I_kA × √(t_c × α_r × ρ_r × 10⁴ / (TCAP × ln((K_0 + T_m)/(K_0 + T_a))))
    T_m = the lower of the material's fusing point and the joint limit.

Two-layer soil model (optional, off by default):
  The simplified E_m / E_s / R_g formulas are for uniform soil only; IEEE 80
  sends layered soil to computer analysis. [G1] When two-layer soil is on,
  the SAME grid (conductors, perimeter rods) is solved numerically twice by
  the method of moments with the exact two-layer image Green's functions —
  once in the real ρ1/ρ2/h1 soil and once in uniform ρ1 — and the uniform
  IEEE 80 values are scaled by the ratios R, E_m and E_s gain from the
  layering (`_two_layer_grid_ratios`). Uniform soil is untouched, so the
  IEEE 80 hand calculation stays exact there.

Wenner four-pin interpreter (`interpret_wenner_test`):
  Fits a two-layer model (ρ1, ρ2, h1) to a set of field apparent-resistivity
  readings ρa(a) at increasing probe spacing a, using the same Sunde
  two-layer forward model (`wenner_apparent_resistivity`) and SciPy nonlinear
  least squares — an analytic alternative to the traditional graphical
  curve-matching method.
"""

import math
from ..models.schemas import ProjectData


from .grounding_formulas import (  # noqa: E402,F401  (some are only read from here by callers)
    _compute_conductor_size, _compute_decrement_factor, _compute_grid_resistance, _compute_K_i,
    _compute_K_ii, _compute_K_m, _compute_K_s, _compute_L_M, _compute_mesh_voltage, _compute_n,
    _compute_step_voltage, _compute_surface_derating, _compute_tolerable_voltages,
    CONDUCTOR_MATERIALS, _count, DEFAULT_PARAMS, EN50522_IB_MA, en50522_touch_limits, EN50522_UTP,
    EN50522_ZT, _interp_log_t, _interp_zt, interpret_wenner_test, JOINT_MAX_TEMP_C,
    _max_conductor_temp, _mom_grid_segments, _MOM_IMAGE_TOL, _mom_images, _mom_matrix,
    _mom_prefactor, _MOM_SCALE, _mom_solve, _segment_integral, _select_standard_size,
    STANDARD_SIZES_MM2, _two_layer_grid_ratios, _two_layer_reflection_factor,
    wenner_apparent_resistivity,
)


def _build_adjacency(project):
    """Build adjacency map: component_id -> [neighbor_id, ...]."""
    adj = {}
    for w in project.wires:
        adj.setdefault(w.fromComponent, []).append(w.toComponent)
        adj.setdefault(w.toComponent, []).append(w.fromComponent)
    return adj


def run_grounding_analysis(project: ProjectData):
    """Run IEEE 80 grounding system analysis for all buses.

    Uses fault analysis results internally for fault current at each bus.
    Returns dict with 'buses' list, 'summary', and 'material_options'.
    """
    from .fault import run_fault_analysis

    comp_map = {c.id: c for c in project.components}

    # Run fault analysis to get fault currents
    fault_results = None
    try:
        fault_results = run_fault_analysis(project, fault_bus_id=None, fault_type=None)
    except Exception:
        return {"buses": [], "warnings": ["Fault analysis failed — cannot compute grounding."], "summary": {}}

    buses = [c for c in project.components if c.type == "bus" and str(c.props.get("system", "ac")).lower() != "dc"]
    scope = None
    if project.groundingBusIds:
        wanted = {str(b) for b in project.groundingBusIds}
        scope = [b.id for b in buses if b.id in wanted]
        buses = [b for b in buses if b.id in wanted]
        if not buses:
            return {"buses": [], "warnings": ["None of the selected buses is an AC bus — nothing to evaluate."],
                    "summary": {}, "scope": {"bus_ids": []}}
    if not buses:
        return {"buses": [], "warnings": ["No buses found."], "summary": {}}

    results = []
    analysis_warnings = []
    # Earth grids of any shape (earth_grid.py) — a bus that names one is
    # solved numerically / against EN 50522 by earth_grid_study; every other
    # bus keeps the per-bus IEEE 80 calculation below, unchanged.
    grids = {str(g.get("id")): g for g in (project.earthGrids or [])
             if isinstance(g, dict) and g.get("id") is not None}
    grid_cache = {}

    for bus in buses:
        bp = bus.props
        bus_name = bp.get("name", bus.id)
        voltage_kv = float(bp.get("voltage_kv", 11))
        gid = bp.get("earth_grid_id")
        if gid not in (None, "", "none"):
            if str(gid) in grids:
                from .earth_grid_study import grid_bus_result
                r = grid_bus_result(bus, grids[str(gid)], grid_cache, fault_results,
                                    project.frequency or 50, analysis_warnings)
                if r:
                    results.append(r)
                continue
            analysis_warnings.append(f"Bus '{bus_name}': earth grid '{gid}' not found in the project — "
                                     f"its own grid data are used.")

        # Get grounding parameters (from bus props or defaults)
        rho = float(bp.get("soil_resistivity", DEFAULT_PARAMS["soil_resistivity"]))
        rho_s = float(bp.get("crushed_rock_resistivity", DEFAULT_PARAMS["crushed_rock_resistivity"]))
        h_s = float(bp.get("crushed_rock_depth", DEFAULT_PARAMS["crushed_rock_depth"]))
        two_layer_enabled = str(bp.get("two_layer_soil", DEFAULT_PARAMS["two_layer_soil"])).lower() in ("on", "true", "1")
        rho2 = float(bp.get("soil_resistivity_lower", DEFAULT_PARAMS["soil_resistivity_lower"]))
        h1_layer = float(bp.get("upper_layer_thickness", DEFAULT_PARAMS["upper_layer_thickness"]))
        L_x = float(bp.get("grid_length", DEFAULT_PARAMS["grid_length"]))
        L_y = float(bp.get("grid_width", DEFAULT_PARAMS["grid_width"]))
        h = float(bp.get("grid_depth", DEFAULT_PARAMS["grid_depth"]))
        n_x = int(bp.get("num_conductors_x", DEFAULT_PARAMS["num_conductors_x"]))
        n_y = int(bp.get("num_conductors_y", DEFAULT_PARAMS["num_conductors_y"]))
        L_r = float(bp.get("ground_rod_length", DEFAULT_PARAMS["ground_rod_length"]))
        n_R = int(bp.get("num_ground_rods", DEFAULT_PARAMS["num_ground_rods"]))
        # The conductor is specified by its size in mm² (conductor_area_mm2);
        # older projects carry a diameter. Solid-equivalent d = √(4A/π).
        area_mm2 = bp.get("conductor_area_mm2")
        if area_mm2 not in (None, ""):
            area_mm2 = float(area_mm2)
            d = math.sqrt(4.0 * area_mm2 / math.pi) / 1000.0
        else:
            area_mm2 = None
            d = float(bp.get("conductor_diameter", DEFAULT_PARAMS["conductor_diameter"]))
        mat_key = bp.get("conductor_material", DEFAULT_PARAMS["conductor_material"])
        t_s = float(bp.get("fault_duration", DEFAULT_PARAMS["fault_duration"]))
        t_c = float(bp.get("fault_clearing_time", DEFAULT_PARAMS["fault_clearing_time"]))
        T_a = float(bp.get("ambient_temp", DEFAULT_PARAMS["ambient_temp"]))
        body_weight = int(bp.get("body_weight", DEFAULT_PARAMS["body_weight"]))

        # Grid geometry
        A = L_x * L_y  # grid area (m²)
        L_c = n_x * L_y + n_y * L_x  # total conductor length (m)
        L_rod = n_R * L_r  # total rod length (m)
        L_T = L_c + L_rod  # total buried conductor length (m)
        L_S = 0.75 * L_c + 0.85 * L_rod  # effective length for step voltage (Eq. 98)
        has_rods = n_R > 0 and L_r > 0
        # IEEE 80 Eq. 96 effective length for mesh voltage (rod-weighted)
        L_M = _compute_L_M(L_c, L_rod, L_r, L_x, L_y, has_rods)

        # Conductor spacing
        D_x = L_x / max(n_x - 1, 1)  # spacing between x conductors
        D_y = L_y / max(n_y - 1, 1)
        D = (D_x + D_y) / 2  # average spacing
        # IEEE 80 Eq. 89–93 effective n (equals max(n_x,n_y) for square grids)
        n = _compute_n(L_c, L_x, L_y, A)
        K_ii = _compute_K_ii(n, has_rods)

        joint_type = str(bp.get("grid_joint_type", DEFAULT_PARAMS["grid_joint_type"]) or "exothermic").lower()
        try:
            S_f = float(bp.get("current_split_factor", DEFAULT_PARAMS["current_split_factor"]))
        except (TypeError, ValueError):
            S_f = 1.0
        S_f = min(max(S_f, 0.0), 1.0)
        notes = []

        # Get fault current at this bus
        I_fault_ka = 0
        I_fault_1ph_ka = 0
        kappa = 1.8
        remote_fraction = 1.0
        if fault_results and bus.id in fault_results.buses:
            bus_fault = fault_results.buses[bus.id]
            I_fault_ka = bus_fault.ik3 or 0
            I_fault_1ph_ka = bus_fault.ik1 or 0
            if bus_fault.kappa:
                kappa = bus_fault.kappa
            if I_fault_1ph_ka > 0 and bus_fault.ik1_remote_fraction is not None:
                remote_fraction = float(bus_fault.ik1_remote_fraction)

        # Use single-phase fault for grounding (if available, else 3-phase)
        I_sym_ka = I_fault_1ph_ka if I_fault_1ph_ka > 0 else I_fault_ka
        if I_fault_1ph_ka <= 0 < I_fault_ka:
            # [G4] No earth-fault path (unearthed / isolated neutral): the
            # 3-phase current stands in, which is conservative but is not the
            # earth-fault current (capacitive on an isolated system).
            notes.append(f"No earth-fault current at this bus (unearthed or isolated neutral) — "
                         f"the 3-phase current {I_fault_ka:.2f} kA is used instead, which overstates "
                         f"the grid current; enter the earth-fault current as the design basis.")

        # [EE-5] IEEE 80 Eq. 3/4: I_G = D_f × S_f × 3I₀ — apply the
        # decrement factor D_f (asymmetrical DC-offset heating over the
        # fault duration t_s) to the symmetrical earth fault current.
        # X/R is derived from the κ carried in the fault results.
        # [G2] Only the part of 3I₀ fed from REMOTE neutrals flows through
        # earth into the grid (IEEE 80 §15.1): the share sourced by a
        # transformer / generator neutral at this bus returns to it through
        # the grid conductors. S_f (IEEE 80 §15.9: shield wires, cable
        # sheaths, other electrodes) then scales the remote share; it
        # defaults to 1.0, the conservative assumption.
        freq = project.frequency or 50
        D_f = _compute_decrement_factor(kappa, t_s, freq)
        I_G_ka = D_f * S_f * remote_fraction * I_sym_ka
        I_G = I_G_ka * 1000  # convert to amps
        # The grid conductor still carries the whole fault current (it is the
        # return path to the local neutral), so conductor sizing uses the full
        # D_f × 3I₀ over the clearing time t_c — not the reduced I_G.
        D_f_c = _compute_decrement_factor(kappa, t_c, freq)
        I_cond = D_f_c * I_sym_ka * 1000

        if I_sym_ka <= 0:
            analysis_warnings.append(f"Bus '{bus_name}': no fault current available, skipping.")
            continue
        if remote_fraction < 1.0:
            notes.append(f"{(1 - remote_fraction) * 100:.0f}% of the earth-fault current returns through a "
                         f"transformer or generator neutral at this bus (bonded to this grid), so it does "
                         f"not enter the soil (IEEE 80 §15.1). A fault on the supply side of that "
                         f"transformer may be the design case.")

        # ── IEEE 80 Calculations ──

        # Surface layer derating
        C_s = _compute_surface_derating(rho, rho_s, h_s)

        # Tolerable voltages
        E_touch_tol, E_step_tol = _compute_tolerable_voltages(rho_s, C_s, t_s, body_weight)

        # Uniform-soil IEEE 80 values (per the simplified equations)
        R_g = _compute_grid_resistance(rho, A, L_T, h, d)
        K_m = _compute_K_m(D, d, h, n, K_ii)
        K_s = _compute_K_s(D, h, n)
        K_i = _compute_K_i(n)
        E_mesh = _compute_mesh_voltage(rho, I_G, K_m, K_i, L_M)
        E_step = _compute_step_voltage(rho, I_G, K_s, K_i, L_S)

        # [G1] Two-layer soil: scale the uniform values by the ratios the
        # layering produces on this grid (method of moments). The previous
        # equivalent-hemisphere ρ_eq applied to R_g only and kept ρ1 for
        # E_m / E_s — up to 2.4× low on E_m over rock and 3× low on R_g
        # over a conductive lower layer.
        two_layer_K = 0.0
        ratio_R = ratio_m = ratio_s = 1.0
        if two_layer_enabled and rho > 0 and rho2 > 0 and h1_layer > 0 and abs(rho2 - rho) > 1e-9:
            two_layer_K = _two_layer_reflection_factor(rho, rho2)
            ratio_R, ratio_m, ratio_s = _two_layer_grid_ratios(
                L_x, L_y, n_x, n_y, h, d, n_R, L_r, rho, rho2, h1_layer)
            R_g *= ratio_R
            E_mesh *= ratio_m
            E_step *= ratio_s
        rho_eq = rho * ratio_R

        # Ground potential rise
        GPR = I_G * R_g

        # Conductor sizing
        min_conductor_mm2 = _compute_conductor_size(I_cond, t_c, mat_key, T_a, joint_type)
        recommended_size_mm2 = _select_standard_size(min_conductor_mm2)
        conductor_ok = None if area_mm2 is None else area_mm2 >= min_conductor_mm2

        # [L1] Range the simplified equations were compared over (IEEE 80-2013
        # §16.7: area 6.25–10 000 m², 1–40 meshes a side, mesh 2.5–22.5 m) and
        # the burial depth of the K_s equation (§16.5.2, 0.25 < h < 2.5 m).
        meshes = max(n_x, n_y) - 1
        if not 6.25 <= A <= 10000.0:
            notes.append(f"Grid area {A:.0f} m² is outside the 6.25–10 000 m² range the IEEE 80 equations were checked over (§16.7).")
        if meshes > 40:
            notes.append(f"{meshes} meshes along a side is outside the 1–40 range of IEEE 80 §16.7.")
        if not (2.5 <= min(D_x, D_y) and max(D_x, D_y) <= 22.5):
            notes.append(f"Conductor spacing {D_x:.2f} × {D_y:.2f} m is outside the 2.5–22.5 m mesh range of IEEE 80 §16.7.")
        if not 0.25 <= h <= 2.5:
            notes.append(f"Grid depth {h} m is outside 0.25–2.5 m — the IEEE 80 E_m / E_s equations are not validated there (§16.5.2).")
        if all(float(bp.get(k, v)) == float(v) for k, v in DEFAULT_PARAMS.items()
               if k in ("soil_resistivity", "grid_length", "grid_width", "num_conductors_x",
                        "num_conductors_y", "num_ground_rods", "ground_rod_length")):
            notes.append("Grid and soil data are the shipped defaults (100 Ω·m, 30 × 30 m, 6 × 6, 20 rods) — "
                         "enter this bus's measured soil and grid design.")

        # Safety checks
        touch_ok = E_mesh <= E_touch_tol
        step_ok = E_step <= E_step_tol
        gpr_exceeds_touch = GPR > E_touch_tol  # if GPR < E_touch, grid is inherently safe

        # Status and issues
        issues = []
        if not touch_ok:
            issues.append(f"Mesh voltage {E_mesh:.0f}V exceeds touch limit {E_touch_tol:.0f}V")
        if not step_ok:
            issues.append(f"Step voltage {E_step:.0f}V exceeds step limit {E_step_tol:.0f}V")
        if GPR > E_touch_tol and touch_ok:
            issues.append(f"GPR {GPR:.0f}V exceeds touch limit but mesh voltage is safe — verify transferred potentials")

        if conductor_ok is False:
            issues.append(f"Grid conductor {area_mm2:g} mm² is below the {min_conductor_mm2:.1f} mm² the fault "
                          f"current needs for {t_c:g} s (IEEE 80 §11.3) — use {recommended_size_mm2} mm²")

        if not touch_ok or not step_ok or conductor_ok is False:
            status = "fail"
        elif GPR > E_touch_tol:
            status = "warning"
        else:
            status = "pass"

        mat = CONDUCTOR_MATERIALS.get(mat_key, CONDUCTOR_MATERIALS["copper_hard"])

        results.append({
            "bus_id": bus.id,
            "bus_name": bus_name,
            "voltage_kv": voltage_kv,
            # Inputs
            "soil_resistivity": rho,
            "two_layer_soil_enabled": two_layer_enabled,
            "soil_resistivity_lower": rho2 if two_layer_enabled else None,
            "upper_layer_thickness_m": h1_layer if two_layer_enabled else None,
            "two_layer_reflection_factor_K": round(two_layer_K, 4) if two_layer_enabled else None,
            "equivalent_resistivity_ohm_m": round(rho_eq, 2) if two_layer_enabled else None,
            "two_layer_ratio_R": round(ratio_R, 4) if two_layer_enabled else None,
            "two_layer_ratio_Em": round(ratio_m, 4) if two_layer_enabled else None,
            "two_layer_ratio_Es": round(ratio_s, 4) if two_layer_enabled else None,
            "grid_area_m2": round(A, 1),
            "grid_dimensions": f"{L_x}m × {L_y}m",
            "total_conductor_length_m": round(L_T, 1),
            "num_ground_rods": n_R,
            # Raw grid geometry (plan-view diagram passthrough — no calc effect)
            "grid_length_m": round(L_x, 3),
            "grid_width_m": round(L_y, 3),
            "num_conductors_x": n_x,
            "num_conductors_y": n_y,
            "conductor_spacing_x_m": round(D_x, 3),
            "conductor_spacing_y_m": round(D_y, 3),
            "ground_rod_length_m": round(L_r, 3),
            "conductor_material": mat["name"],
            "fault_current_ka": round(I_G_ka, 2),
            "symmetrical_fault_ka": round(I_sym_ka, 2),
            "decrement_factor_df": round(D_f, 4),
            "remote_fraction": round(remote_fraction, 4),
            "current_split_factor": S_f,
            "conductor_current_ka": round(I_cond / 1000, 2),
            "grid_joint_type": joint_type,
            "conductor_max_temp_c": _max_conductor_temp(mat_key, joint_type),
            "fault_duration_s": t_s,
            # Results
            "grid_resistance_ohm": round(R_g, 4),
            "gpr_v": round(GPR, 0),
            "surface_derating_Cs": round(C_s, 4),
            "tolerable_touch_v": round(E_touch_tol, 0),
            "tolerable_step_v": round(E_step_tol, 0),
            "mesh_voltage_v": round(E_mesh, 0),
            "step_voltage_v": round(E_step, 0),
            "touch_ok": touch_ok,
            "step_ok": step_ok,
            "min_conductor_mm2": round(min_conductor_mm2, 1),
            "recommended_conductor_mm2": recommended_size_mm2,
            "conductor_area_mm2": area_mm2,
            "conductor_ok": conductor_ok,
            "status": status,
            "issues": issues,
            "notes": notes,
        })

    # Summary
    n_pass = sum(1 for r in results if r["status"] == "pass")
    n_warn = sum(1 for r in results if r["status"] == "warning")
    n_fail = sum(1 for r in results if r["status"] == "fail")

    out_grids = {}
    if grid_cache:
        from .earth_grid_study import grids_summary
        out_grids = grids_summary(grid_cache)
    return {
        "buses": results,
        "grids": out_grids,
        "summary": {
            "total": len(results),
            "pass": n_pass,
            "warning": n_warn,
            "fail": n_fail,
        },
        "warnings": analysis_warnings,
        "scope": {"bus_ids": scope} if scope is not None else None,
        "material_options": {k: v["name"] for k, v in CONDUCTOR_MATERIALS.items()},
    }
