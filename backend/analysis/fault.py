"""IEC 60909 Short-Circuit Current Calculation.

Implements the full IEC 60909-0 fault current characterisation:
- I"k: Initial symmetrical short-circuit current (3Φ, SLG, LL, LLG)
- ip:  Peak short-circuit current (κ × √2 × I"k)
- Ib:  Symmetrical breaking current (μ/q decay factors)
- Ik:  Steady-state short-circuit current (synchronous reactance)

Includes motor contribution per IEC 60909-0 §13:
- Induction motors contribute sub-transient current that decays
- Synchronous motors contribute like generators (sustained)

Per-unit method on a common MVA base.
"""

import contextvars
import math
import re
from typing import Optional

import numpy as np
from ..models.schemas import ProjectData, FaultResults, FaultBranchContribution
from ..models.schemas import FaultResultBus as _FaultResultBusSchema


# IEC 60909-0 Table 1 voltage factor c_max: 1.10 for MV/HV, and 1.10 for LV
# systems with +10% voltage tolerance (modern standard practice; 1.05 applies
# only to legacy +6% LV systems). There is no project-level tolerance setting
# yet, so the +10% value is used everywhere — both in the fault equations and
# in the network-feeder equivalent impedance (IEC 60909-0 Eq. 15).
C_MAX = 1.10


class FaultResultBus(_FaultResultBusSchema):
    """Per-bus fault result extended with the 2026-07 audit-fix fields.

    Extends the schema model here (schemas.py is concurrently owned by
    another workstream). NOTE: for these fields to survive FastAPI's
    response_model serialization the same Optional fields must also be
    declared on schemas.FaultResultBus — in-process consumers (arc flash,
    duty check, cable sizing, grounding, tests) see them regardless.
    """
    # [EE-7 contract] frontend SLG calc-display inputs
    z2_mag: Optional[float] = None      # |Z2| used for Ik1/IkLL (p.u.)
    z_slg_mag: Optional[float] = None   # |Z1 + Z2 + Z0| complex sum in the Ik1 denominator (p.u.)
    # [EE-11] Thermal-equivalent short-circuit current Ith = Ik″·√(m+n)
    ith_ka: Optional[float] = None


def thermal_m_factor(kappa, duration_s, freq_hz=50.0):
    """DC heat-effect factor m per IEC 60909-0 §12 (thermal equivalent
    short-circuit current Ith = Ik″·√(m + n)):

        m = (1 / (2·f·Tk·ln(κ−1))) · (e^(4·f·Tk·ln(κ−1)) − 1)

    where κ is the IEC 60909 peak factor (1.02 ≤ κ < 2.0) and Tk the fault
    duration. Guards:
      - κ ≤ 1 (fully damped DC component), Tk ≤ 0 or f ≤ 0 → m = 0
      - κ → 2 (ln(κ−1) → 0): analytic limit m → 2

    Shared helper: used for the per-bus Ith report here (EE-11) and by
    cable_sizing.py's adiabatic fault-withstand check (EE-5).
    """
    if not kappa or kappa <= 1.0 + 1e-9 or duration_s <= 0 or freq_hz <= 0:
        return 0.0
    x = math.log(min(kappa, 2.0) - 1.0)  # ln(κ−1) ≤ 0
    if abs(x) < 1e-9:
        return 2.0  # κ → 2 analytic limit
    ft = freq_hz * duration_s
    return (math.exp(4.0 * ft * x) - 1.0) / (2.0 * ft * x)


def _lines_at_study_temperature(project: ProjectData, conductor_temperature_c) -> ProjectData:
    """Every cable and overhead line at the resistance temperature of the study.

    [CT1] IEC 60909-0 §2.4: a MAXIMUM-current study takes line resistance at
    20 °C. The insulated-cable library (and the palette's documented basis for
    a typed value) is quoted hot — 90 °C XLPE / 70 °C PVC — and the central
    overhead correction (``conductor_temp``) runs overhead lines at their 75 °C
    operating temperature, which is right for load flow but made every maximum
    Ik″ 6–21 % low: non-conservative for breaking duty, withstand and arc flash.

    [CT2] IEC 60909-0 §2.5 eq. (3): a MINIMUM-current study takes
    R_L = [1 + 0.004·(θe − 20)]·R_L20 — the factor multiplies the 20 °C
    resistance. It used to multiply the hot library value, so "70 °C" really
    ran XLPE cable at R20 × 1.53 (≈152 °C). ``conductor_temperature_c``:

      * None / 20 → maximum study, every line at 20 °C;
      * a number → every line at that θe;
      * ``conductor_temp.END_OF_FAULT`` ("final") → each line at its own θe:
        IEC 60364-4-43 Table 43A for insulated cables (PVC 160 °C, XLPE/EPR
        250 °C), IEC 60865-1 for bare overhead conductors (200 °C).

    Overhead lines are re-targeted through the central correction (their own
    α, from the stored 20 °C base); insulated cables have the library factor
    divided back out first. Returns a rebuilt project; the caller's is untouched.
    """
    import json as _json
    from .conductor_temp import (END_OF_FAULT, final_temp_c, insulated_hot_factor,
                                 is_overhead)

    mode_final = conductor_temperature_c == END_OF_FAULT
    fixed_temp = None
    if not mode_final:
        fixed_temp = 20.0 if conductor_temperature_c is None else float(conductor_temperature_c)

    data = _json.loads(project.model_dump_json())
    for c in data.get("components", []):
        if c.get("type") != "cable":
            continue
        props = c.setdefault("props", {})
        theta = final_temp_c(props) if mode_final else fixed_temp
        if is_overhead(props):
            # model_dump restored the 20 °C base; the rebuild re-applies the
            # correction at the study temperature.
            props["temperature_c"] = theta
            props.pop("_r_temp_applied_c", None)
            continue
        factor = (1.0 + 0.004 * (theta - 20.0)) / insulated_hot_factor(props)
        if factor <= 0:
            continue
        # 0.1 Ω/km is the engine default when the prop is absent — materialize
        # it so the correction still applies.
        try:
            props["r_per_km"] = float(props.get("r_per_km", 0.1)) * factor
        except (TypeError, ValueError):
            pass
        r0 = props.get("r0_per_km")
        if r0:
            try:
                props["r0_per_km"] = float(r0) * factor
            except (TypeError, ValueError):
                pass
    return ProjectData(**data)


from .line_coupling import drawn_coupling_scope


def _neglect_motors(project: ProjectData) -> ProjectData:
    """[CR-F07] IEC 60909-0 §2.5: motors are neglected for MINIMUM
    short-circuit currents. Every machine load becomes a passive load (its
    terminal, and so its fault result, stays), rotating fractions of lumped
    loads and boards go to zero, and an active-front-end drive stops
    regenerating."""
    import json as _json
    if not any(c.type in ("motor_induction", "motor_synchronous", "static_load",
                          "distribution_board", "vfd") for c in project.components):
        return project
    data = _json.loads(project.model_dump_json())
    for c in data.get("components", []):
        props = c.setdefault("props", {})
        if c.get("type") in ("motor_induction", "motor_synchronous"):
            c["type"] = "static_load"
            props["motor_fraction"] = 0
        elif c.get("type") in ("static_load", "distribution_board"):
            props["motor_fraction"] = 0
        elif c.get("type") == "vfd":
            props["front_end"] = "diode"
    return ProjectData(**data)

THREE_WINDING_STAR_PREFIX = "__at3w__"


def _kt_pair(z_pct, xr):
    """IEC 60909-0 Eq. (13): K_T of one measured winding pair."""
    x = (z_pct / 100.0) * xr / math.sqrt(1 + xr * xr)
    return 0.95 * C_MAX / (1 + 0.6 * x)


def _expand_three_winding_fault(project: ProjectData) -> ProjectData:
    """[CR-F01] Three-winding autotransformers (``windings`` = 3, tertiary
    wired) as an internal star node and three two-winding legs, for the
    short-circuit study.

    IEC 60909-0 §6.3.2/§6.3.3: K_T is applied to each measured pair
    impedance (Z_AB, Z_AC, Z_BC, Eq. 13) and the corrected pairs are then
    converted to the star (Eq. 10). The legs carry the corrected value with
    their own K_T fixed at 1 (``_fault_kt``) and the uncorrected value for
    nameplate (voltage-dip) studies.

    Zero sequence: the series (HV) and common (LV) windings form a metallic
    path, so the H and L legs pass zero-sequence current (YNyn, both neutrals
    solid); the delta tertiary circulates it, so the T leg is a YNd unit:
    a zero-sequence source at the star point, open from the tertiary bus.

    Load flow keeps its own expansion (loadflow._expand_three_winding), which
    has no K_T. A unit whose tertiary port is unwired stays two-winding.
    """
    import json as _json
    targets = [c for c in project.components
               if c.type == "autotransformer" and int(float(c.props.get("windings", 2) or 2)) == 3]
    if not targets:
        return project
    data = _json.loads(project.model_dump_json())
    wires, comps = data["wires"], data["components"]

    def _nb(cid, port):
        for w in wires:
            if w.get("fromComponent") == cid and w.get("fromPort") == port:
                return w.get("toComponent"), w.get("toPort")
            if w.get("toComponent") == cid and w.get("toPort") == port:
                return w.get("fromComponent"), w.get("fromPort")
        return None, None

    for at in targets:
        prim, sec, ter = _nb(at.id, "primary"), _nb(at.id, "secondary"), _nb(at.id, "tertiary")
        if not (prim[0] and sec[0] and ter[0]):
            continue
        p = at.props
        rated = float(p.get("rated_mva", 20) or 20)
        xr = float(p.get("x_r_ratio", 30) or 30)
        v_hv = float(p.get("voltage_hv_kv", 132) or 132)
        v_lv = float(p.get("voltage_lv_kv", 66) or 66)
        v_tv = float(p.get("voltage_tv_kv", 11) or 11)
        z_hl = float(p.get("z_percent", 8) or 0)
        z_ht = float(p.get("z_ht_percent", 26) or 0)
        z_lt = float(p.get("z_lt_percent", 16) or 0)
        c_hl, c_ht, c_lt = (z_hl * _kt_pair(z_hl, xr), z_ht * _kt_pair(z_ht, xr),
                            z_lt * _kt_pair(z_lt, xr))
        star = lambda a, b, cc: (0.5 * (a + b - cc), 0.5 * (a + cc - b), 0.5 * (b + cc - a))
        zh, zl, zt = star(c_hl, c_ht, c_lt)
        nh, nl, nt = star(z_hl, z_ht, z_lt)
        sid = f"{THREE_WINDING_STAR_PREFIX}{at.id}"
        comps[:] = [c for c in comps if c["id"] != at.id]
        wires[:] = [w for w in wires
                    if w.get("fromComponent") != at.id and w.get("toComponent") != at.id]
        comps.append({"id": sid, "type": "bus", "x": at.x, "y": at.y, "rotation": 0,
                      "props": {"name": f"{p.get('name', at.id)} star", "voltage_kv": v_hv,
                                "system": "ac", "synthetic": True}})

        def _leg(suffix, v_high, v_low, z_pct, z_np, vg, g_hv, g_lv):
            return {"id": f"{sid}_{suffix}", "type": "transformer", "x": at.x, "y": at.y, "rotation": 0,
                    "props": {"name": f"{p.get('name', at.id)}-{suffix.upper()}", "rated_mva": rated,
                              "z_percent": z_pct, "_nameplate_z_percent": z_np, "_fault_kt": 1.0,
                              "x_r_ratio": xr, "voltage_hv_kv": v_high, "voltage_lv_kv": v_low,
                              "vector_group": vg, "grounding_hv": g_hv, "grounding_lv": g_lv,
                              "winding_config": "step_down", "synthetic": True}}
        comps.append(_leg("h", v_hv, v_hv, zh, nh, "YNyn0", "solidly_grounded", "solidly_grounded"))
        comps.append(_leg("l", v_hv, v_lv, zl, nl, "YNyn0", "solidly_grounded", "solidly_grounded"))
        comps.append(_leg("t", v_hv, v_tv, zt, nt, "YNd1", "solidly_grounded", "ungrounded"))

        def _w(wid, fc, fp, tc, tp):
            wires.append({"id": wid, "fromComponent": fc, "fromPort": fp, "toComponent": tc, "toPort": tp})
        _w(f"{sid}_wh1", prim[0], prim[1], f"{sid}_h", "primary")
        _w(f"{sid}_wh2", f"{sid}_h", "secondary", sid, "at_0")
        _w(f"{sid}_wl1", sid, "at_1", f"{sid}_l", "primary")
        _w(f"{sid}_wl2", f"{sid}_l", "secondary", sec[0], sec[1])
        _w(f"{sid}_wt1", sid, "at_2", f"{sid}_t", "primary")
        _w(f"{sid}_wt2", f"{sid}_t", "secondary", ter[0], ter[1])
    return ProjectData(**data)


def _fault_prepasses(project: ProjectData) -> ProjectData:
    """Topology pre-passes every fault entry point shares: three-winding
    expansion ([CR-F01]), tee junctions ([F2]), implicit terminal buses."""
    from .loadflow import insert_implicit_load_buses, insert_junction_buses
    return insert_implicit_load_buses(insert_junction_buses(_expand_three_winding_fault(project)))


@drawn_coupling_scope
def run_fault_analysis(project: ProjectData, fault_bus_id: str = None, fault_type: str = None,
                       thermal_duration_s: float = 1.0, voltage_factor: float = None,
                       conductor_temperature_c=None) -> FaultResults:
    """Run IEC 60909 fault analysis.

    Args:
        project: The project data.
        fault_bus_id: If set, only compute fault on this bus.
        fault_type: "3phase", "slg", "ll", "llg", or None for all types.
        thermal_duration_s: Fault duration Tk (s) for the thermal-equivalent
            current Ith = Ik″·√(m+n) — IEC 60909-0 §12 convention, 1.0 s default.
        voltage_factor: IEC 60909-0 Table 1 voltage factor c to apply in the
            fault equations AND the network-feeder equivalent impedance
            (Eq. 15). None → C_MAX (1.10). Set to 1.0 to reproduce results
            that omit the voltage factor (e.g. bolted-fault / V=1.0 studies).
            NOTE: the transformer correction factor K_T always uses c_max=1.10
            internally per §6.3.3 regardless of this value.
        conductor_temperature_c: [PS-3] Line resistance temperature.
            None or 20 → maximum study, every line at 20 °C (IEC 60909-0
            §2.4, [CT1]). A number, or "final" (each line at its own
            end-of-fault temperature, [CT2]) → a MINIMUM study per §2.5
            eq. (3): R_L = [1 + 0.004·(θe − 20)]·R_L20. Combine with
            voltage_factor = 0.95 (c_min) so disconnection/protection-reach
            checks are made against the current that may actually flow.
            See _lines_at_study_temperature.
    """
    # Resolve the voltage factor once; a positive override wins, else C_MAX.
    c_resolved = voltage_factor if (voltage_factor is not None and voltage_factor > 0) else C_MAX
    _rated_v_notes = set()
    _RATED_V_NOTES.set(_rated_v_notes)   # [CR-F05/F14] machines with implausible U_r

    project_in = project
    project = _lines_at_study_temperature(project, conductor_temperature_c)
    _min_study = not (conductor_temperature_c is None
                      or (conductor_temperature_c != "final"
                          and abs(float(conductor_temperature_c) - 20.0) < 1e-9))
    if _min_study:
        project = _neglect_motors(project)   # [CR-F07] IEC 60909-0 §2.5

    # Give any load wired behind a cable/transformer a terminal bus, so a fault
    # level is reported at that terminal too (as if the user had drawn a bus
    # there). Idempotent; leaves well-modelled networks unchanged. Unlike load
    # flow, these nodes are kept in the results — the terminal fault level is
    # the useful output. A single-bus fault (fault_bus_id set to a real bus)
    # never computes them, since the bus filter below drops them.
    from .loadflow import insert_implicit_load_buses, insert_junction_buses
    # [F2] A node at every cable tee the drawing left without a bus (shared
    # with load flow). Without it the nodal builders reach two buses through
    # one tee leg and stamp each PAIR of legs as its own bus-to-bus branch —
    # not the star — overstating Ik3 at a teed bus by ~23 %. The tee node is
    # kept in the results: its fault level is a real, useful figure.
    project = _fault_prepasses(project)

    base_mva = project.baseMVA
    components = {c.id: c for c in project.components}
    wires = project.wires

    # Build adjacency: which components connect to which
    adjacency = {}  # component_id -> [(connected_id, from_port, to_port)]
    for w in wires:
        adjacency.setdefault(w.fromComponent, []).append(
            (w.toComponent, w.fromPort, w.toPort))
        adjacency.setdefault(w.toComponent, []).append(
            (w.fromComponent, w.toPort, w.fromPort))

    # [LC1] Overhead feeders drawn in parallel between the same two buses
    # share a tower: exact coupled equivalents for the zero-sequence network.
    from .line_coupling import set_drawn_coupling
    _drawn_groups = set_drawn_coupling(components, adjacency, _cable_z0_self_per_km,
                                       float(project.frequency or 50))

    # Identify buses — filter to selected bus if specified
    # distribution_board is treated as a bus-like node (busbar + lumped load),
    # so a fault level IS computed at each board and the walk passes through a
    # board to reach sub-boards and upstream sources (EE-1).
    buses = [c for c in project.components
             if c.type in ("bus", "distribution_board")
             and str(c.props.get("system", "ac")).lower() != "dc"]
    all_buses = list(buses)  # full bus set — used for nodal/Zbus solutions
    # [CR-F01] the internal star node of an expanded three-winding unit is
    # part of the network, not a reportable bus
    buses = [b for b in buses if not b.id.startswith(THREE_WINDING_STAR_PREFIX)]
    if fault_bus_id:
        buses = [c for c in buses if c.id == fault_bus_id]

    # Which components actually have a supply. Motor / lumped-load back-feed
    # is gated on this so dead switchgear reports 0 kA instead of a fault level
    # sourced from machines that cannot be running (IEC 60909-0 §13).
    energized = _energized_components(components, adjacency)

    # [PS-1] Bus-level sequence networks, built lazily on the first meshed
    # fault location (radial networks never need them).
    net_cache = None
    net_cache_min = {}   # [F9] c_min → bus network, for meshed Ik_min

    # [CT2] Ik_min (§4.6, with §2.5's conditions) needs the lines at their
    # end-of-fault temperature. A minimum study already has them; a maximum
    # study (lines at 20 °C, [CT1]) builds that companion set once, lazily.
    _is_max_study = (conductor_temperature_c is None
                     or (conductor_temperature_c != "final"
                         and abs(float(conductor_temperature_c) - 20.0) < 1e-9))
    _comps_min_cache = []

    def _components_min():
        if not _is_max_study:
            return components
        if not _comps_min_cache:
            from .conductor_temp import END_OF_FAULT
            pm = _fault_prepasses(_lines_at_study_temperature(project_in, END_OF_FAULT))
            cm = {c.id: c for c in pm.components}
            _comps_min_cache.append(cm if cm.keys() == components.keys() else components)
        return _comps_min_cache[0]

    _net_holder = []

    def _get_net():
        if not _net_holder:
            nc = _build_bus_network(all_buses, components, adjacency, base_mva, c_resolved,
                                    freq_hz=(project.frequency or 50))
            nc["shunts1"] = {bid: [t[0] for t in lst] for bid, lst in nc["shunts12"].items()}
            nc["shunts2"] = {bid: [t[1] for t in lst] for bid, lst in nc["shunts12"].items()}
            _net_holder.append(nc)
        return _net_holder[0]

    # For each bus, compute equivalent impedance seen from that bus
    results = {}
    for bus in buses:
        voltage_kv = bus.props.get("voltage_kv", 0.4 if bus.type == "distribution_board" else 11)
        i_base_ka = base_mva / (math.sqrt(3) * voltage_kv)  # kA

        # Collect all source paths with component trail
        paths_meta = {}
        source_paths = _collect_source_paths(bus.id, components, adjacency, base_mva,
                                             c=c_resolved, meta=paths_meta,
                                             energized=energized)

        if not source_paths:
            # No sources connected — infinite impedance (no fault current).
            # Distinguish "isolated by a breaker" from "nothing drawn": the
            # first is a switching state the user chose and should recognise,
            # and it is the case that used to report a phantom motor-fed level.
            _note = ("No source path to this bus — no prospective fault "
                     "current.")
            if bus.id not in energized:
                _cut = _isolating_devices(bus.id, components, adjacency, energized)
                _note = ("Bus is de-energized (no supply reaches it), so there "
                         "is no prospective fault current. Any motor on this "
                         "island cannot be running and therefore contributes "
                         "nothing.")
                if _cut:
                    _note += " Isolated by open " + ", ".join(_cut) + "."
            results[bus.id] = FaultResultBus(
                bus_id=bus.id,
                bus_name=bus.props.get("name", bus.id),
                voltage_kv=voltage_kv,
                ik3=0, ik1=0, ikLL=0, ikLLG=0,
                topology_warnings=[_note],
            )
            continue

        z_sources = [p["z_total"] for p in source_paths]
        z2_sources = [p.get("z2_total", p["z_total"]) for p in source_paths]

        # Separate motor and network source paths
        motor_paths = [p for p in source_paths if p.get("is_motor")]
        network_paths = [p for p in source_paths if not p.get("is_motor")]

        # Parallel combination of all source impedances — exact for radial
        # topologies (no element shared between paths)
        z_eq_paths = _parallel_impedances(z_sources)
        # Negative-sequence equivalent impedance (may differ from Z1 for generators/motors)
        z2_eq_paths = _parallel_impedances(z2_sources)
        z_eq, z2_eq = z_eq_paths, z2_eq_paths

        # [PS-1] Meshed/parallel-path topology: per-path parallel combination
        # double-counts shared upstream impedance — solve the Thevenin
        # impedance nodally (Zbus) instead. meshed_scale re-anchors the
        # current-summing quantities (Ib, Ik_steady, motor split) that are
        # built from per-path currents.
        study_warnings = []
        thevenin_basis = None  # [R3] "per-path-fallback" when the nodal solve fails
        # [CR-F06] A truncated enumeration has dropped sources: the per-path
        # combination would UNDERSTATE the current, so solve nodally.
        truncated = bool(paths_meta.get("truncated"))
        if truncated:
            study_warnings.append(
                "Source-path enumeration truncated (more than "
                f"{MAX_FAULT_PATHS} source paths) — currents solved nodally (Zbus).")
        meshed = truncated or _paths_are_meshed(source_paths, components)
        meshed_scale = 1.0
        nodal_parts = None
        if meshed:
            net_cache = _get_net()
            z1_kk = _nodal_thevenin(net_cache["bus_ids"], net_cache["branches1"],
                                    net_cache["shunts1"], bus.id)
            z2_kk = _nodal_thevenin(net_cache["bus_ids"], net_cache["branches1"],
                                    net_cache["shunts2"], bus.id)
            if z1_kk is not None:
                if abs(z_eq_paths) > 1e-15:
                    meshed_scale = abs(z_eq_paths) / abs(z1_kk)
                z_eq = z1_kk
                z2_eq = z2_kk if z2_kk is not None else z1_kk
                # [CR-F08/F09] exact partial currents from the same solve
                nodal_parts = _nodal_fault_partials(net_cache, bus.id)
                study_warnings.append(
                    "Meshed/parallel-path topology: Thevenin impedance, branch "
                    "currents and breaking current solved nodally (Zbus)."
                    if nodal_parts is not None else
                    "Meshed/parallel-path topology: Thevenin impedance solved "
                    "nodally (Zbus); per-branch contributions remain "
                    "path-divider approximations.")
            else:
                # [R3/PS-1 fallback] Machine-checkable flag: consumers (arc
                # flash, duty check, compliance) must not treat this bus's
                # currents as a solved meshed result — the per-path number
                # OVERSTATES the current, which is non-conservative for
                # arc-flash clearing times and minimum-current reasoning.
                thevenin_basis = "per-path-fallback"
                study_warnings.append(
                    "Meshed topology detected but the nodal solution failed — "
                    "falling back to per-path parallel combination, which "
                    "OVERSTATES fault current when paths share impedance.")

        # IEC 60909-0 Table 1 voltage factor (see C_MAX above; overridable per request)
        c_factor = c_resolved

        ik3_ka = None
        ik1_ka = None
        ikLL_ka = None
        ikLLG_ka = None

        ik3_angle = None
        ik1_angle = None
        ikLL_angle = None
        ikLLG_angle = None

        ice_a = None                    # [O5] set when Ik1 has no earth path

        # Three-phase fault: I"k3 = c * V_n / (sqrt(3) * |Z_eq|)
        if not fault_type or fault_type == "3phase":
            ik3_pu = c_factor / abs(z_eq) if abs(z_eq) > 1e-10 else 0
            ik3_ka = round(ik3_pu * i_base_ka, 3)
            ik3_angle = round(-math.degrees(math.atan2(z_eq.imag, z_eq.real)), 2) if abs(z_eq) > 1e-10 else None

        # Compute Z0 once for fault types that need it (SLG, LLG)
        needs_z0 = not fault_type or fault_type in ("slg", "llg")
        z0 = complex(1e10, 0)  # Default: no zero-sequence path
        has_z0_path = False
        z0_detail = []  # descriptive strings for each Z0 source path
        ik1_remote_fraction = None
        if needs_z0:
            z0_meta = []
            z0_source_tuples = _collect_zero_seq_impedances(bus.id, components, adjacency, base_mva, c=c_resolved,
                                                            freq_hz=(project.frequency or 50), meta_out=z0_meta)
            if z0_source_tuples:
                z0_impedances = [t[0] for t in z0_source_tuples]
                z0_detail = [t[1] for t in z0_source_tuples]
                # [G2] Share of 3I0 returning through REMOTE neutrals (and so
                # through earth) — zero-sequence current divides between the
                # source paths by admittance. Local neutrals (bonded to this
                # bus's own earthing grid) return their share metallically.
                y_all = sum(1 / z for z in z0_impedances if abs(z) > 1e-15)
                y_rem = sum(1 / z for z, m in zip(z0_impedances, z0_meta)
                            if abs(z) > 1e-15 and not m["local"])
                if abs(y_all) > 1e-15:
                    ik1_remote_fraction = round(min(1.0, max(0.0, abs(y_rem / y_all))), 4)
                z0 = _parallel_impedances(z0_impedances)
                has_z0_path = True
            # [PS-1] Meshed topology: the zero-sequence path enumeration has
            # the same shared-element defect — use the nodal Z0 when solvable.
            # [CR-F02] Zero-sequence paths can share an impedance (a YNyn
            # unit, an autotransformer, a line from a bus with several earthed
            # sources) when the positive sequence is radial: test them too.
            if meshed or _z0_paths_share(z0_meta, components):
                net_cache = _get_net()
                z0_kk = _nodal_thevenin(net_cache["bus_ids"], net_cache["branches0"],
                                        net_cache["shunts0"], bus.id)
                if z0_kk is not None:
                    z0 = z0_kk
                    has_z0_path = True

        # SLG fault: I"k1 = 3 * c * V_n / (sqrt(3) * |Z1 + Z2 + Z0|)
        if not fault_type or fault_type == "slg":
            if has_z0_path:
                z_slg = z_eq + z2_eq + z0  # Z1 + Z2 + Z0
                ik1_pu = 3 * c_factor / abs(z_slg) if abs(z_slg) > 1e-10 else 0
                ik1_ka = round(ik1_pu * i_base_ka, 3)
                ik1_angle = round(-math.degrees(math.atan2(z_slg.imag, z_slg.real)), 2) if abs(z_slg) > 1e-10 else None
            else:
                # No zero-sequence path exists (e.g. bus between delta windings)
                # Z0 → ∞, so SLG fault current ≈ 0
                ik1_ka = 0.0
                # [O5] …except the capacitive current of the healthy phases,
                # which is what earth-fault relays on such a network see.
                if _bus_kv(bus) > 1.0:
                    from .line_charging import capacitive_earth_fault
                    _ice = capacitive_earth_fault(bus.id, components, adjacency,
                                                  float(project.frequency or 50), c_factor)
                    _miss = _ice["missing"]
                    _mtxt = (f" {_miss} connected line{'s have' if _miss != 1 else ' has'} no "
                             "capacitance entered, so the real current is higher.") if _miss else ""
                    if _ice["ice_a"] > 0:
                        ice_a = round(_ice["ice_a"], 2)
                        study_warnings.append(
                            f"No earthed neutral feeds this bus: an earth fault draws "
                            f"{_ice['ice_a']:.1f} A capacitive (3ωC0·c·U/√3)." + _mtxt)
                    elif _miss:
                        study_warnings.append(
                            "No earthed neutral feeds this bus, so Ik1 is only capacitive." + _mtxt)

        # Line-to-line fault: I"kLL = c * V_n / |Z1 + Z2|
        if not fault_type or fault_type == "ll":
            z_ll = z_eq + z2_eq
            ikLL_pu = c_factor * math.sqrt(3) / abs(z_ll) if abs(z_ll) > 1e-10 else 0
            ikLL_ka = round(ikLL_pu * i_base_ka, 3)
            ikLL_angle = round(-math.degrees(math.atan2(z_ll.imag, z_ll.real)) - 30, 2) if abs(z_ll) > 1e-10 else None

        # Double line-to-ground fault (IEC 60909 earth fault current):
        # Ia1 = c / (Z1 + Z2‖Z0),  Ia0 = -Ia1 × Z2 / (Z2 + Z0)
        # I"kE2E = |3 × Ia0| = 3c × Z2 / |Z2 × (Z1 + Z2 + Z0) + Z1 × Z0|
        if not fault_type or fault_type == "llg":
            if has_z0_path:
                # Z2 parallel Z0
                z2_par_z0 = (z2_eq * z0) / (z2_eq + z0) if abs(z2_eq + z0) > 1e-15 else complex(0, 0)
                # Ia1 = c / (Z1 + Z2‖Z0)
                z_llg_a1 = z_eq + z2_par_z0
                ia1 = c_factor / z_llg_a1 if abs(z_llg_a1) > 1e-10 else complex(0, 0)
                # Ia0 = -Ia1 × Z2 / (Z2 + Z0)
                ia0 = -ia1 * z2_eq / (z2_eq + z0) if abs(z2_eq + z0) > 1e-15 else complex(0, 0)
                # I"kE2E = |3 × Ia0|
                i_llg = 3 * ia0
                ikLLG_pu = abs(i_llg)
                ikLLG_ka = round(ikLLG_pu * i_base_ka, 3)
                ikLLG_angle = round(math.degrees(math.atan2(i_llg.imag, i_llg.real)), 2) if ikLLG_pu > 1e-10 else None
            else:
                # [PS-12] No zero-sequence path: Z0 → ∞ and the fault
                # degenerates to a line-to-line fault — but ikLLG is defined
                # as the EARTH-RETURN current I″kE2E = |3·Ia0|, which is then
                # exactly 0. Previously the LL phase current was reported in
                # this field; a nonzero value in an earth-current field could
                # mislead earth-fault relay reach/sensitivity reasoning.
                # (The phase current is available separately as ikLL.)
                ikLLG_ka = 0.0
                ikLLG_angle = None

        # Compute branch contributions using current divider
        # For selected fault type, determine total fault current in p.u.
        # When no specific fault type, default to 3-phase for branch display
        active_type = fault_type or "3phase"
        if active_type == "slg":
            z_slg_br = z_eq + z2_eq + z0
            ik_total_pu = 3 * c_factor / abs(z_slg_br) if abs(z_slg_br) > 1e-10 else 0
        elif active_type == "ll":
            z_ll_br = z_eq + z2_eq
            ik_total_pu = c_factor * math.sqrt(3) / abs(z_ll_br) if abs(z_ll_br) > 1e-10 else 0
        elif active_type == "llg":
            z2_par_z0_br = (z2_eq * z0) / (z2_eq + z0) if abs(z2_eq + z0) > 1e-15 else complex(0, 0)
            z_llg_a1_br = z_eq + z2_par_z0_br
            ia1_br = c_factor / z_llg_a1_br if abs(z_llg_a1_br) > 1e-10 else complex(0, 0)
            ia0_br = -ia1_br * z2_eq / (z2_eq + z0) if abs(z2_eq + z0) > 1e-15 else complex(0, 0)
            ik_total_pu = abs(3 * ia0_br)
        else:
            ik_total_pu = c_factor / abs(z_eq) if abs(z_eq) > 1e-10 else 0

        ik_total_ka = ik_total_pu * i_base_ka

        # Branch shares use the per-path parallel z_eq (admittance weighting)
        # anchored to the corrected bus total — for a shared-source parallel
        # feeder this reproduces the physical 50/50 cable split.
        branches = _compute_branch_contributions(
            source_paths, z_eq_paths, c_factor, i_base_ka, ik_total_ka, components, active_type, bus.id,
            base_mva=base_mva, faulted_bus_voltage_kv=voltage_kv
        )
        if nodal_parts is not None and ik_total_ka > 1e-10:
            # [CR-F09] every element the nodal solve sees carries its exact
            # share; elements it cannot place keep the path figure.
            for br in branches:
                hit = nodal_parts["elements"].get(br.element_id)
                if hit is None:
                    continue
                share, rho, from_bus = hit
                from_kv = _bus_kv(components[from_bus]) if from_bus in components else voltage_kv
                # per unit on the from-bus base → kA there, referred through rho
                br.ik_ka = round(share * rho * ik_total_ka * voltage_kv / from_kv, 3)
                br.contribution_pct = round(share * 100.0, 1)
            branches.sort(key=lambda b: b.ik_ka, reverse=True)

        # Motor contribution summary (3-phase current split)
        motor_count = len(motor_paths)
        ik3_motor = None
        ik3_network = None
        if motor_count > 0 and ik3_ka and ik3_ka > 0:
            # Sum motor contributions via current divider: I_motor = c / |Z_motor_path|
            # ([PS-1] × meshed_scale when the per-path currents overstate)
            motor_pu = sum(
                c_factor / abs(p["z_total"]) for p in motor_paths if abs(p["z_total"]) > 1e-15
            ) * meshed_scale
            network_pu = sum(
                c_factor / abs(p["z_total"]) for p in network_paths if abs(p["z_total"]) > 1e-15
            ) * meshed_scale
            ik3_motor = round(motor_pu * i_base_ka, 3)
            ik3_network = round(network_pu * i_base_ka, 3)
            if nodal_parts is not None:
                _m = sum(abs(src[4]) for src in nodal_parts["sources"] if src[3] == "motor_induction"
                         or src[3] == "motor_synchronous") * c_factor
                _n = sum(abs(src[4]) for src in nodal_parts["sources"] if src[3] not in
                         ("motor_induction", "motor_synchronous")) * c_factor
                ik3_motor = round(_m * i_base_ka, 3)
                ik3_network = round(_n * i_base_ka, 3)

        # IEC 60909 time-varying fault currents (3-phase)
        freq = project.frequency or 50  # Hz
        ip_ka, kappa = _compute_peak_current(ik3_ka, z_eq, meshed=meshed, voltage_kv=voltage_kv)
        # [F6] IEC 60909-0 §8.1.2: a fault fed from a NON-meshed network
        # through several independent branches has ip = Σ ip,i, each branch
        # with its own κ_i. One κ from the combined R/X understated ip when
        # the branches' X/R differ (−4.4 % for a weak X/R 3 grid in parallel
        # with an X/R 40 generator). κ is reported as the equivalent
        # ip / (√2·I″k3). Single-path and meshed buses are unchanged.
        if ip_ka is not None and not meshed and len(source_paths) > 1:
            ip_sum = 0.0
            for _p in source_paths:
                _z = _p["z_total"]
                if abs(_z) < 1e-15:
                    continue
                _rx = abs(_z.real / _z.imag) if abs(_z.imag) > 1e-15 else 10.0
                ip_sum += _compute_kappa(_rx) * math.sqrt(2) * c_factor / abs(_z) * i_base_ka
            ip_ka = round(ip_sum, 3)
            kappa = round(ip_sum / (math.sqrt(2) * ik3_ka), 3)
        ib_ka = _compute_breaking_current(ik3_ka, source_paths, c_factor, i_base_ka, base_mva)
        # [PS-1] Per-path current sums inherit the shared-impedance overstatement
        if meshed_scale != 1.0 and ib_ka is not None:
            ib_ka = round(ib_ka * meshed_scale, 3)
        if nodal_parts is not None and ik3_ka:
            # [CR-F08] IEC 60909-0 Eq. (75) for meshed networks:
            #   Ib = I″k − Σ (ΔU″_i / (c·U_n/√3))·(1 − μ_i[·q_i])·I″k_i,
            #   ΔU″_i = jX″_i·I″k_i — the voltage across each machine's own
            #   subtransient reactance, from its exact partial current.
            ib_pu = abs(nodal_parts["i_f"]) * c_factor
            for _b, z1s, sid, st, i_s in nodal_parts["sources"]:
                i_m = abs(i_s) * c_factor
                decay = _decay_factor(components.get(sid), st, i_m, base_mva)
                if decay < 1.0:
                    ib_pu -= abs(z1s.imag) * i_m / c_factor * (1.0 - decay) * i_m
            ib_ka = round(max(ib_pu, 0.0) * i_base_ka, 3)

        # [F9] Steady-state short-circuit current, IEC 60909-0:2001 §4.6 —
        # both the maximum (study c) and the minimum (Table 1 c_min, motors
        # neglected per §2.5) on every run.
        c_min_bus = _c_min(voltage_kv)
        ik_steady_ka = ik_steady_min_ka = None
        if meshed and net_cache is not None:
            # §4.6.3 Eq. (84)/(85): Ik_max ≈ I″k without asynchronous motors,
            # Ik_min ≈ I″k_min (c_min, all motors neglected).
            sh_max = {bid: [t[0] for t in lst if t[3] != "motor_induction"]
                      for bid, lst in net_cache["shunts12"].items()}
            z_max = _nodal_thevenin(net_cache["bus_ids"], net_cache["branches1"], sh_max, bus.id)
            if z_max is not None and abs(z_max) > 1e-12:
                ik_steady_ka = round(c_factor / abs(z_max) * i_base_ka, 3)
            if c_min_bus not in net_cache_min:
                net_cache_min[c_min_bus] = _build_bus_network(
                    all_buses, _components_min(), adjacency, base_mva, c_min_bus,
                    freq_hz=(project.frequency or 50))
            nm = net_cache_min[c_min_bus]
            sh_min = {bid: [t[0] for t in lst if t[3] not in ("motor_induction", "motor_synchronous")]
                      for bid, lst in nm["shunts12"].items()}
            z_min = _nodal_thevenin(nm["bus_ids"], nm["branches1"], sh_min, bus.id)
            if z_min is not None and abs(z_min) > 1e-12:
                ik_steady_min_ka = round(c_min_bus / abs(z_min) * i_base_ka, 3)
        if ik_steady_ka is None or ik_steady_min_ka is None:
            # §4.6.2 non-meshed: Ik = Σ Ik,i (also the fallback if the nodal
            # solve failed)
            if ik_steady_ka is None:
                ik_steady_ka = _compute_steady_state_current(
                    source_paths, c_factor, i_base_ka, base_mva, voltage_kv, mode="max")
            if ik_steady_min_ka is None:
                paths_min = [p for p in _collect_source_paths(
                                 bus.id, _components_min(), adjacency, base_mva, c=c_min_bus,
                                 energized=energized)
                             if not p.get("is_motor")]
                ik_steady_min_ka = _compute_steady_state_current(
                    paths_min, c_min_bus, i_base_ka, base_mva, voltage_kv, mode="min")

        # [EE-11] Thermal-equivalent short-circuit current per IEC 60909-0 §12:
        #   Ith = Ik″ × √(m + n)
        # m: DC heat-effect factor from the bus κ and the fault duration Tk
        #    (thermal_duration_s, default 1.0 s);
        # n: AC decay factor — n = 1 assumed (far-from-generator, Ik = Ik″),
        #    which is the conservative upper bound (n ≤ 1).
        ith_ka = None
        if ik3_ka and kappa:
            m_dc = thermal_m_factor(kappa, thermal_duration_s, freq)
            ith_ka = round(ik3_ka * math.sqrt(m_dc + 1.0), 3)

        # Asymmetric breaking current: Ib_asym = √(Ib² + (2fτ × ip × e^(-t/τ))²)
        # Simplified per IEC 60909-0 §9.1.3: use DC component at t_min
        ib_asym_ka = None
        if ib_ka and ip_ka and kappa:
            # DC decay time constant τ ≈ X/(2πfR), approximate from R/X
            r_x = abs(z_eq.real / z_eq.imag) if abs(z_eq.imag) > 1e-15 else 1.0
            tau = 1 / (2 * math.pi * freq * r_x) if r_x > 1e-10 else 0.1
            t_min = 0.1  # 100ms default breaking time
            i_dc = math.sqrt(2) * ik3_ka * math.exp(-t_min / tau)
            ib_asym_ka = round(math.sqrt(ib_ka ** 2 + i_dc ** 2), 3)

        results[bus.id] = FaultResultBus(
            bus_id=bus.id,
            bus_name=bus.props.get("name", bus.id),
            voltage_kv=voltage_kv,
            ik3=ik3_ka,
            ik3_angle=ik3_angle,
            ik1=ik1_ka,
            ik1_angle=ik1_angle,
            ikLL=ikLL_ka,
            ikLL_angle=ikLL_angle,
            ikLLG=ikLLG_ka,
            ikLLG_angle=ikLLG_angle,
            z_eq_real=round(z_eq.real, 6),
            z_eq_imag=round(z_eq.imag, 6),
            z_eq_mag=round(abs(z_eq), 6),
            z0_real=round(z0.real, 6) if has_z0_path else None,
            z0_imag=round(z0.imag, 6) if has_z0_path else None,
            z0_mag=round(abs(z0), 6) if has_z0_path else None,
            # [EE-7] |Z2| actually used and the COMPLEX-sum SLG denominator
            # |Z1+Z2+Z0| — so the frontend calc display can show the complex-
            # magnitude step instead of summing magnitudes arithmetically.
            z2_mag=round(abs(z2_eq), 6),
            z_slg_mag=round(abs(z_eq + z2_eq + z0), 6) if has_z0_path else None,
            z0_source_count=len(z0_detail) if z0_detail else None,
            z0_sources_detail=z0_detail if z0_detail else None,
            ik1_remote_fraction=ik1_remote_fraction,
            motor_count=motor_count,
            ik3_motor=ik3_motor,
            ik3_network=ik3_network,
            ip=ip_ka,
            kappa=kappa,
            ib=ib_ka,
            ith_ka=ith_ka,
            ib_asymmetric=ib_asym_ka,
            ik_steady=ik_steady_ka,
            ik_steady_min=ik_steady_min_ka,
            branches=branches,
            network_topology="meshed" if meshed else "radial",
            topology_warnings=study_warnings or None,
            ice_a=ice_a,
            thevenin_basis=thevenin_basis,
        )

    # ── Voltage Depression Calculation (IEC 60909 §3.6) ──
    # Build Zbus matrix for all buses and compute retained voltage at each bus
    # during a fault at each faulted bus: V_j = 1 - Z_jk / Z_kk
    # (all_buses computed above — full bus set regardless of fault_bus_id)
    if len(all_buses) >= 2:
        try:
            _compute_voltage_depression(
                all_buses, components, adjacency, wires, base_mva, results,
                energized=energized,
            )
        except Exception:
            # [PS-R2-7] Non-critical (informational output, headline currents
            # unaffected) — but don't swallow silently: say WHY the report
            # shows no retained voltages.
            for _r in results.values():
                _r.topology_warnings = (_r.topology_warnings or []) + [
                    "Voltage-depression calculation failed — retained "
                    "voltages not available."]

    # A single-phase board has no three-phase or phase-to-phase fault.
    from .single_phase import single_phase_fault, single_phase_nodes
    for _nid in single_phase_nodes(project):
        if _nid in results and results[_nid].ik3:
            single_phase_fault(results[_nid])

    # [PS-10/PS-11] Disclose the fixed study conventions on the result so
    # reports and compliance documents can print them as assumptions — a
    # condition of the 2026-07 verification sign-off. All are conservative
    # or neutral screening conventions, but they belong on the record.
    _assumptions = [
        f"Voltage factor c = {c_resolved:.2f} applied at every voltage level "
        "(IEC 60909-0 Table 1; the 1.05 option for legacy +6% LV systems is "
        "not automatically selected).",
        "Breaking current Ib evaluated at minimum breaking time "
        "t_min = 0.1 s; asymmetrical breaking current at a fixed 100 ms "
        "with the DC time constant from the reduced Z_eq.",
        "Steady-state Ik per IEC 60909-0:2001 §4.6: synchronous machines "
        "λ·I_rG (λ_max from IEC TR 60909-1 Eq. 88 with each machine's own "
        "x″d and cos φ; λ_min from the figs. 18/19 curve); network feeders "
        "and converter sources Ik = I″k; asynchronous motors 0. Meshed "
        "buses: Ik_max ≈ I″k without asynchronous motors, Ik_min ≈ I″k_min "
        "(§4.6.3). Ik_min uses c_min (Table 1) with motors neglected (§2.5) "
        "and the study's conductor temperature. Unbalanced steady-state "
        "currents equal the initial values (§4.6.4).",
        f"Thermal-equivalent current Ith uses Tk = {thermal_duration_s:g} s "
        "with n = 1 (full AC heat effect — conservative upper bound).",
        "Multi-source Ib, Ik and branch contributions sum per-path current "
        "magnitudes arithmetically (sum of |I| exceeds |vector sum|) — "
        "totals are conservative and branch percentages can exceed 100% "
        "when path angles differ.",
    ]
    if _is_max_study:
        _assumptions.append(
            "Line resistances at 20 °C for the maximum currents (IEC 60909-0 "
            "§2.4); Ik_min takes each line at its end-of-fault temperature "
            "(§2.5 eq. 3: PVC 160 °C, XLPE/EPR 250 °C, bare overhead 200 °C).")
    elif conductor_temperature_c == "final":
        _assumptions.append(
            "Minimum-current study: each line at its end-of-fault temperature "
            "(IEC 60909-0 §2.5 eq. 3; IEC 60364-4-43 Table 43A: PVC 160 °C, "
            "140 °C above 300 mm², XLPE/EPR 250 °C; bare overhead 200 °C, "
            "IEC 60865-1).")
    else:
        _assumptions.append(
            f"Minimum-current study: line resistances at "
            f"{float(conductor_temperature_c):g} °C (IEC 60909-0 §2.5 eq. 3).")
    if _min_study:
        _assumptions.append(
            "Minimum-current study: motors, rotating fractions of lumped loads "
            "and drive regeneration neglected (IEC 60909-0 §2.5).")
    _assumptions.extend(_converter_assumptions(project))
    _assumptions.extend(_steady_state_assumptions(project))
    _assumptions.extend(_coupling_assumptions(project))
    from .line_geometry import disclosure as _line_disclosure   # [O1]/[O2]
    _assumptions.extend(m for _i, _n, m, _a in _line_disclosure(project.components)[:MAX_COUPLING_ASSUMPTIONS])
    from .conductor_temp import missing_conductor_notes   # [O4]
    _assumptions.extend(m for _i, _n, m in missing_conductor_notes(project.components))
    if _drawn_groups:
        from .line_coupling import drawn_coupling_note
        for _g in _drawn_groups[:MAX_COUPLING_ASSUMPTIONS]:
            _names = ", ".join(str(c.props.get("name") or c.id) for c in _g)
            _assumptions.append(f"Parallel zero-sequence coupling — {_names}: "
                                f"{drawn_coupling_note(_g)}")
    _assumptions.extend(_z0_source_assumptions(project))
    if _rated_v_notes:
        _shown = sorted(_rated_v_notes)
        _txt = ", ".join(f"{n} ({u:g} kV on {b:g} kV)" for n, u, b in _shown[:4])
        if len(_shown) > 4:
            _txt += f" +{len(_shown) - 4} more"
        _assumptions.append(
            f"{_txt}: rated voltage more than 25 % from the bus voltage — taken as a "
            "stale entry and the machine modelled as rated at the bus voltage. "
            "Correct the machine's voltage.")
    return FaultResults(
        buses=results,
        base_mva=base_mva,
        method="IEC 60909 (symmetrical)",
        study_assumptions=_assumptions,
    )


# Cap on enumerated source/Z0 paths to avoid exponential blowup on heavily
# meshed networks (per-path DFS enumerates all simple paths).
MAX_FAULT_PATHS = 200
# Hard cap on DFS node expansions. The path-count cap alone does NOT bound work:
# on a meshed/source-free region almost every branch dead-ends on the per-path
# cycle check without ever appending a path, so len(paths) never advances while
# recursion grows exponentially. This budget bounds the traversal itself.
MAX_FAULT_EXPANSIONS = 20000


def _bus_kv(bus_comp):
    """Nominal kV of a bus-like node (the per-unit base the walks use)."""
    return float(bus_comp.props.get(
        "voltage_kv", 0.4 if bus_comp.type == "distribution_board" else 11) or 11)


def _zone_scale(v_kv, rho, v_ref):
    """Factor referring a per-unit impedance on zone base *v_kv* to the
    reference (faulted / from) bus, base *v_ref*, through the RATED ratios
    crossed so far.

    IEC 60909 refers impedances through the transformers' rated transformation
    ratios (U_rTHV/U_rTLV), not the ratio of the drawn bus voltages. The walks
    keep each element on its own zone base, so *rho* carries the product of the
    rated ratios (near/far) met since the reference bus; the ohms of an element
    on zone base v_kv, referred to the reference side, are then (v_kv·rho/v_ref)²
    times its per-unit value on the reference base. An 11/0.42 kV unit feeding a
    0.4 kV bus therefore adds (0.42/0.4)² to its own impedance AND to the grid
    behind it, as seen from the LV fault. When every nameplate matches its buses
    this is exactly 1 and is snapped to 1, so those results are unchanged.
    """
    if not v_kv or not v_ref or v_kv <= 0 or v_ref <= 0:
        return 1.0
    f = (v_kv * rho / v_ref) ** 2
    return 1.0 if abs(f - 1.0) < 1e-9 else f


def _transformer_rated_step(comp, v_near):
    """(U_r near, U_r far): the transformer's rated voltages on the winding
    entered from zone *v_near* and on the opposite winding (the same side
    choice as _transformer_far_voltage). The unit's own z% (and neutral
    impedances) are on its rated voltages, so it refers to the reference side
    as _zone_scale(U_r near, rho, v_ref); crossing it multiplies rho by
    U_r near / U_r far."""
    hv = float(comp.props.get("voltage_hv_kv", 11) or 0)
    lv = float(comp.props.get("voltage_lv_kv", 0.4) or 0)
    if hv > 0 and lv > 0:
        return (lv, hv) if abs(v_near - lv) < abs(v_near - hv) else (hv, lv)
    return v_near, v_near


def _branch_ratio(v_to, rho, v_from):
    """Off-nominal ratio k of a nodal branch from bus *v_from* to bus *v_to*
    through rated ratio *rho*: 1 pu at the to-bus is k pu on the from-bus side
    of the branch impedance. Exactly 1 (snapped) when nameplates match buses."""
    if not v_to or not v_from or v_to <= 0 or v_from <= 0:
        return 1.0
    k = v_to * rho / v_from
    return 1.0 if abs(k - 1.0) < 1e-9 else k


def _transformer_far_voltage(comp, v_near):
    """Voltage (kV) of the transformer winding OPPOSITE the side entered at
    voltage v_near — used to track the voltage zone across a walk."""
    hv = float(comp.props.get("voltage_hv_kv", 11) or 0)
    lv = float(comp.props.get("voltage_lv_kv", 0.4) or 0)
    if hv > 0 and lv > 0:
        return hv if abs(v_near - lv) < abs(v_near - hv) else lv
    return v_near


_REAL_SOURCE_TYPES = ("utility", "generator", "solar_pv", "wind_turbine", "battery")

# [F5] Power-electronic two-ports. Before this they fell through every walker
# as zero-impedance links: a UPS output bus reported the full upstream fault
# level and a motor behind a VFD back-fed an upstream fault.
_CONVERTER_TYPES = ("ups", "vfd", "rectifier", "charger")
_UPS_IN_PORTS = ("ac_in",)
_UPS_OUT_PORTS = ("ac_out",)


def _ups_is_pass_through(comp):
    """A UPS passes fault current like a closed link unless it is an online
    double-conversion unit with no static bypass. Offline / line-interactive
    units feed the load straight from the mains in normal operation, and a
    static bypass transfers the load (and the upstream fault level) to the
    mains on an output fault — the max-duty assumption."""
    topo = str(comp.props.get("topology", "online_double")).lower()
    bypass = str(comp.props.get("static_bypass", "yes")).lower()
    return topo != "online_double" or bypass not in ("no", "false", "0")


def _converter_action(comp, entry_port, base_mva, c=C_MAX):
    """How a fault walk treats a converter entered through *entry_port*.

    Returns None for "not a converter / behaves as a closed link" (the legacy
    treatment, also used when the entry port is unknown), "block" when no
    fault current passes, or a source dict {z, rated_mva, source_type,
    is_motor[, rated_mw]} when the converter itself feeds the fault from the
    side the walk came from:

    - VFD entered on its supply side ('in'): IEC 60909-0 §13.2.1 — a motor fed
      through a static converter contributes only if the converter can return
      braking energy. A diode front end blocks; an active front end ('afe')
      contributes as a motor with I_LR/I_rM = 3 and R_M/X_M = 0.10.
    - VFD entered on its output ('out', fault on the motor side): the drive's
      output is current-limited to fault_contribution_pu × I_r (default 1.5).
    - Online double-conversion UPS without a static bypass: blocks from the
      input side; from the output side the inverter is current-limited to
      fault_contribution_pu × I_r (default 2.0). Otherwise a closed link.
    - Rectifier / charger: an AC fault walk never passes to the DC side.
    """
    t = comp.type
    if t not in _CONVERTER_TYPES:
        return None
    if t in ("rectifier", "charger"):
        return "block"
    port = str(entry_port or "")
    if t == "ups":
        if _ups_is_pass_through(comp) or port not in _UPS_IN_PORTS + _UPS_OUT_PORTS:
            return None
        if port in _UPS_IN_PORTS:
            return "block"
        s_mva = float(comp.props.get("rated_kva", 100) or 0) / 1000.0
        k = float(comp.props.get("fault_contribution_pu", 2.0) or 2.0)
        return _converter_source(s_mva, k, base_mva, "converter", c=c)
    # vfd
    if port not in ("in", "out"):
        return None
    eff = float(comp.props.get("efficiency", 0.96) or 0.96)
    s_mva = float(comp.props.get("rated_kw", 200) or 0) / 1000.0 / max(eff, 1e-3)
    if port == "out":
        k = float(comp.props.get("fault_contribution_pu", 1.5) or 1.5)
        return _converter_source(s_mva, k, base_mva, "converter", c=c)
    if str(comp.props.get("front_end", "diode")).lower() != "afe":
        return "block"
    # IEC 60909-0 §13.2.1: Z_M = (1/3)·U_rM²/S_rM, R_M/X_M = 0.10
    src = _converter_source(s_mva, 3.0, base_mva, "motor_induction", xr=10.0)
    if isinstance(src, dict):
        src["is_motor"] = True
        src["rated_mw"] = s_mva * eff
    return src


def _converter_source(s_mva, k, base_mva, source_type, xr=10.0, c=1.0):
    """Current-limited equivalent, X/R = xr. For a converter current limit
    (c passed) |Z| = c/k on the unit base, so the walkers' c/|Z| reproduces
    exactly k × I_r at the terminals — a current limit is a current, not a
    voltage behind an impedance, so the IEC voltage factor must not scale it.
    The AFE motor equivalent (I_LR/I_rM) keeps c = 1, like any motor."""
    if s_mva <= 1e-9:
        return "block"
    z_mag = c / max(k, 0.1) * base_mva / s_mva
    x = z_mag * xr / math.hypot(1.0, xr)
    return {"z": complex(x / xr, x), "rated_mva": s_mva,
            "source_type": source_type, "is_motor": False}


def _energized_components(components, adjacency):
    """Component ids reachable from a real source through CLOSED devices.

    A motor — or the rotating fraction of a lumped load — only feeds a fault if
    it was RUNNING immediately before it (IEC 60909-0 §13). On a board isolated
    by an open breaker nothing is spinning, so those infeeds must not be
    counted. Without this gate the engine reported a prospective fault level on
    dead switchgear sourced entirely from machines that cannot be turning (a
    farm network with its incomer and generator-main both open reported ~100 A
    on all 19 de-energized buses, from two motors on the dead island).

    Real sources are seeded as energized by definition — a source behind an
    open breaker still energizes its own side. The walk stops AT an open
    cb/switch, so the far side of it stays dark.
    """
    energized = {cid for cid, comp in components.items()
                 if comp.type in _REAL_SOURCE_TYPES}
    stack = list(energized)
    while stack:
        cid = stack.pop()
        comp = components.get(cid)
        if (comp and comp.type in ("cb", "switch")
                and str(comp.props.get("state", "closed")).lower() == "open"):
            continue  # open device blocks the path onward
        for nb, _fp, _tp in adjacency.get(cid, []):
            if nb not in energized:
                energized.add(nb)
                stack.append(nb)
    return energized


def _isolating_devices(bus_id, components, adjacency, energized):
    """Names of the open cb/switch devices that cut this bus off from supply.

    Walks the bus's own de-energized island and returns any open device on its
    boundary that has an energized side — i.e. the breaker(s) you would close
    to bring the board back. Purely for the explanatory note; never affects a
    computed value.
    """
    seen = {bus_id}
    stack = [bus_id]
    found = []
    while stack:
        cid = stack.pop()
        for nb, _fp, _tp in adjacency.get(cid, []):
            if nb in seen:
                continue
            seen.add(nb)
            comp = components.get(nb)
            if not comp:
                continue
            is_open = (comp.type in ("cb", "switch")
                       and str(comp.props.get("state", "closed")).lower() == "open")
            if is_open:
                if any(n in energized for n, _a, _b in adjacency.get(nb, [])):
                    name = str(comp.props.get("name", nb))
                    if name not in found:
                        found.append(name)
                continue  # don't walk past it
            if nb not in energized:
                stack.append(nb)
    return found


def _collect_source_paths(bus_id, components, adjacency, base_mva, c=C_MAX, meta=None,
                          energized=None):
    """Walk the network from a bus and collect source paths with component trails.

    Uses a per-path visited set (one copy per recursion branch) so that
    parallel/ring paths to the same source are each enumerated — a single
    shared visited set would silently drop every path after the first,
    understating fault current. Cycle prevention is per-path: a component
    may appear in many paths but never twice in the same path.

    [EE-12] The walk tracks the voltage zone (from bus props, flipped at
    transformer windings) and uses it as the per-unit base for cable
    impedances — the cable's own voltage_kv prop is never trusted here,
    mirroring loadflow.py's convention.

    *energized* (from ``_energized_components``) gates motor/lumped-load
    back-feed on whether that machine has a supply. ``None`` disables the gate
    and counts every machine, preserving the historical behaviour for direct
    callers.
    """
    paths = []
    expansions = [0]

    def walk(comp_id, z_path, trail, path_visited, v_kv, rho=1.0, entry_port=None):
        if len(paths) >= MAX_FAULT_PATHS or expansions[0] >= MAX_FAULT_EXPANSIONS:
            return
        expansions[0] += 1
        if comp_id in path_visited:
            return  # Cycle on this path
        path_visited = path_visited | {comp_id}
        comp = components.get(comp_id)
        if not comp:
            return
        s = _zone_scale(v_kv, rho, _v_start)   # this zone → reference bus, rated ratios

        # [F5] Converters: block, feed a current-limited contribution, or pass
        conv = _converter_action(comp, entry_port, base_mva, c)
        if conv == "block":
            return
        if isinstance(conv, dict):
            if conv["is_motor"] and energized is not None and comp_id not in energized:
                return  # drive not running — no regenerative contribution
            path = {
                "z_total": z_path + s * conv["z"],
                "z2_total": z_path + s * conv["z"],
                "trail": trail + [comp_id],
                "source_id": comp_id,
                "source_type": conv["source_type"],
                "rated_mva": conv["rated_mva"],
            }
            if conv["is_motor"]:
                path["is_motor"] = True
                path["rated_mw"] = conv.get("rated_mw")
                path["pole_pairs"] = None
            paths.append(path)
            return

        # If we hit a source, record the complete path
        if comp.type == "utility":
            z_src = _utility_impedance(comp, base_mva, c)
            z2_src = _source_z2(comp, z_src, base_mva)
            paths.append({
                "z_total": z_path + s * z_src,
                "z2_total": z_path + s * z2_src,
                "trail": trail + [comp_id],
                "source_id": comp_id,
                "source_type": "utility",
            })
            return
        if comp.type == "generator":
            z_src = _generator_impedance(comp, base_mva, v_kv)
            rated_mva = comp.props.get("rated_mva", 10)
            z2_src = _source_z2(comp, z_src, base_mva)
            paths.append({
                "z_total": z_path + s * z_src,
                "z2_total": z_path + s * z2_src,
                "trail": trail + [comp_id],
                "source_id": comp_id,
                "source_type": "generator",
                # [F9] IEC 60909-0 §4.6 steady-state inputs: the machine part
                # of z_total, the zone scale, the cumulative RATED ratio from
                # the faulted bus (I at the machine = I at the fault × rho)
                # and the machine's own rated voltage.
                "z_src_scaled": s * z_src,
                "zone_scale": s,
                "rho": rho,
                "u_rg_kv": v_kv * _rated_ratio(comp, v_kv),   # [CR-F05] effective U_r
                "props": comp.props,
                "xd_pp": comp.props.get("xd_pp", 0.15),
                "xd_p": comp.props.get("xd_p", 0.25),
                "xd": comp.props.get("xd", 1.2),
                "rated_mva": rated_mva,
            })
            return

        # Motors contribute sub-transient fault current (IEC 60909-0 §13) —
        # but only while RUNNING, so a machine with no supply feeds nothing.
        if comp.type == "motor_induction":
            if energized is not None and comp_id not in energized:
                return
            z_src = _motor_induction_impedance(comp, base_mva, v_kv)
            rated_kw = comp.props.get("rated_kw", 200)
            eff = comp.props.get("efficiency", 0.93)
            pf = comp.props.get("power_factor", 0.85)
            # IEC 60909-0 §3.8: S_rM = P_rM / (η × cosφ)
            motor_mva = rated_kw / (eff * pf * 1000)
            z2_src = _source_z2(comp, z_src, base_mva)
            paths.append({
                "z_total": z_path + s * z_src,
                "z2_total": z_path + s * z2_src,
                "trail": trail + [comp_id],
                "source_id": comp_id,
                "source_type": "motor_induction",
                "is_motor": True,
                "rated_mva": motor_mva,
                # [PS-7] q-factor argument per IEC 60909-0 §9.1.2 is the
                # rated ACTIVE power per pole pair (MW) — carried when the
                # motor has pole data, else Ib falls back to the ratio proxy.
                "rated_mw": rated_kw / 1000.0,
                "pole_pairs": _motor_pole_pairs(comp),
            })
            return
        if comp.type == "motor_synchronous":
            if energized is not None and comp_id not in energized:
                return  # not running — no back-feed
            z_src = _motor_synchronous_impedance(comp, base_mva, v_kv)
            rated_kva = comp.props.get("rated_kva", 500)
            z2_src = _source_z2(comp, z_src, base_mva)
            paths.append({
                "z_total": z_path + s * z_src,
                "z2_total": z_path + s * z2_src,
                "trail": trail + [comp_id],
                "source_id": comp_id,
                "source_type": "motor_synchronous",
                "z_src_scaled": s * z_src,   # [F9] see the generator branch
                "zone_scale": s,
                "rho": rho,
                "u_rg_kv": v_kv * _rated_ratio(comp, v_kv),   # [CR-F05] effective U_r
                "props": comp.props,
                "is_motor": True,
                "xd_pp": comp.props.get("xd_pp", 0.15),
                "xd_p": comp.props.get("xd_p", 0.25),
                "rated_mva": rated_kva / 1000,
            })
            return

        # Solar PV inverter-based source (IEC 60909-0 §11 / IEC TR 60909-4)
        if comp.type == "solar_pv":
            z_src = _solar_pv_impedance(comp, base_mva, c)
            rated_kw = comp.props.get("rated_kw", 100)
            n_inv = comp.props.get("num_inverters", 1)
            paths.append({
                "z_total": z_path + s * z_src,
                "z2_total": z_path + s * z_src,
                "trail": trail + [comp_id],
                "source_id": comp_id,
                "source_type": "solar_pv",
                "rated_mva": rated_kw * n_inv / 1000,
            })
            return

        # Battery storage inverter (BESS) — current-limited like solar PV
        if comp.type == "battery":
            z_src = _battery_impedance(comp, base_mva, c)
            paths.append({
                "z_total": z_path + s * z_src,
                "z2_total": z_path + s * z_src,
                "trail": trail + [comp_id],
                "source_id": comp_id,
                "source_type": "battery",
                "rated_mva": comp.props.get("rated_kva", 100) / 1000,
            })
            return

        # Wind turbine generator
        if comp.type == "wind_turbine":
            z_src = _wind_turbine_impedance(comp, base_mva, c)
            rated_mva = comp.props.get("rated_mva", 2.0)
            n_turb = comp.props.get("num_turbines", 1)
            t_type = comp.props.get("turbine_type", "type3_dfig")
            paths.append({
                "z_total": z_path + s * z_src,
                "z2_total": z_path + s * z_src,
                "trail": trail + [comp_id],
                "source_id": comp_id,
                "source_type": "wind_turbine",
                "rated_mva": rated_mva * n_turb,
                "turbine_type": t_type,
            })
            return

        # Static/lumped load with a rotating fraction ([gap #2]) — back-feeds
        # the fault as an induction-motor equivalent (decays for Ib like any
        # induction motor via source_type "motor_induction").
        if comp.type in ("static_load", "distribution_board"):
            # De-energized board/load: its rotating fraction is not turning.
            # A distribution_board still falls through below so the walk can
            # pass along the busbar.
            _live = energized is None or comp_id in energized
            z_src, motor_mva = _static_load_motor_impedance(comp, base_mva)
            if z_src is not None and _live:
                paths.append({
                    "z_total": z_path + s * z_src,
                    "z2_total": z_path + s * z_src,
                    "trail": trail + [comp_id],
                    "source_id": comp_id,
                    "source_type": "motor_induction",
                    "is_motor": True,
                    "rated_mva": motor_mva,
                })
            if comp.type == "static_load":
                return
            # A distribution board also passes fault current through (in→out) as
            # a near-zero-impedance busbar, so upstream sources beyond the board
            # and downstream sub-boards are still reached (EE-1). Fall through to
            # the branch-walk below with zero added impedance rather than
            # terminating the walk here.

        # Accumulate impedance through branch elements, tracking the
        # voltage zone for cable per-unit conversion ([EE-12])
        z_element = complex(0, 0)
        v_next = v_kv
        rho_next = rho
        if comp.type == "bus":
            v_next = float(comp.props.get("voltage_kv", v_kv) or v_kv)
        elif comp.type in ("transformer", "autotransformer"):
            u_near, u_far = _transformer_rated_step(comp, v_kv)
            z_element = _transformer_impedance(comp, base_mva) * _zone_scale(u_near, rho, _v_start)
            v_next = _transformer_far_voltage(comp, v_kv)
            rho_next = rho * u_near / u_far
        elif comp.type == "cable":
            z_element = _cable_impedance(comp, base_mva, v_kv) * s
        elif comp.type in ("cb", "switch"):
            state = comp.props.get("state", "closed")
            if state == "open":
                return  # Open device blocks fault current
        elif comp.type == "fuse":
            pass  # Zero impedance for fault calc

        # Continue walking
        for neighbor_id, _, remote_port in adjacency.get(comp_id, []):
            if neighbor_id != bus_id or comp_id == bus_id:
                walk(neighbor_id, z_path + z_element, trail + [comp_id], path_visited, v_next, rho_next,
                     remote_port)

    # Start from bus's neighbors at the faulted bus's voltage
    _bus_comp = components.get(bus_id)
    _v_start = float(_bus_comp.props.get("voltage_kv", 0.4 if _bus_comp.type == "distribution_board" else 11) or 11) if _bus_comp else 11.0
    # [F3] A faulted distribution board's OWN rotating-load fraction feeds the
    # fault directly (zero series impedance). The walk below starts at the
    # board's neighbours, so without this seed the board's motors counted for
    # every other bus but not for the board itself (−16 % at a board with a
    # 50 % motor fraction), and the nodal builder — which does add it — gave
    # a different answer on meshed networks.
    if (_bus_comp is not None and _bus_comp.type == "distribution_board"
            and (energized is None or bus_id in energized)):
        z_own, mva_own = _static_load_motor_impedance(_bus_comp, base_mva)
        if z_own is not None:
            paths.append({
                "z_total": z_own,
                "z2_total": z_own,
                "trail": [],
                "source_id": bus_id,
                "source_type": "motor_induction",
                "is_motor": True,
                "rated_mva": mva_own,
            })
    for neighbor_id, _, remote_port in adjacency.get(bus_id, []):
        walk(neighbor_id, complex(0, 0), [], {bus_id}, _v_start, 1.0, remote_port)

    if len(paths) >= MAX_FAULT_PATHS or expansions[0] >= MAX_FAULT_EXPANSIONS:
        print(f"[fault] Warning: source path enumeration truncated for bus {bus_id} "
              f"({len(paths)} paths, {expansions[0]} expansions) — heavily meshed "
              f"network, results may omit paths")
        if meta is not None:
            meta["truncated"] = True

    return paths


def _compute_branch_contributions(source_paths, z_eq, c_factor, i_base_ka, ik_total_ka, components, fault_type, faulted_bus_id="",
                                   base_mva=None, faulted_bus_voltage_kv=None):
    """Compute fault current contribution through each branch element.

    Uses current divider: I_path = V_fault / Z_path
    where V_fault = c (in p.u.), so I_path_pu = c / |Z_path|

    Each element's actual kA is converted using the base current at its own
    voltage level, not the faulted bus voltage.  This correctly accounts for
    transformer turns ratios when displaying branch fault currents.
    """
    if not source_paths or ik_total_ka < 1e-10:
        return []

    # Per-unit total fault current (for contribution % calculation)
    ik_total_pu = ik_total_ka / i_base_ka if i_base_ka > 1e-15 else 0

    # For each path, compute the per-unit current it carries.
    # Each path takes its positive-sequence current-divider share of the
    # ACTUAL bus fault current for the selected fault type:
    #   share = |y_path / Σy| = |z_eq / z_path|,  i_path = share × Ik_total
    # This keeps per-branch contributions consistent with the bus total for
    # all fault types (3ph/SLG/LL/LLG) — for 3-phase it reduces exactly to
    # the previous c/|z_path| divider.
    # NOTE: shares are applied as magnitudes (arithmetic sum) because full
    # per-path phase information is not available in this radial path model;
    # contributions may not sum to exactly 100% when path impedance angles
    # differ between parallel paths.
    path_currents_pu = []
    for path in source_paths:
        z_path = path["z_total"]
        if abs(z_path) > 1e-15:
            i_path_pu = abs(z_eq / z_path) * ik_total_pu
        else:
            i_path_pu = 0
        path_currents_pu.append(i_path_pu)

    # Aggregate per-unit current per branch element across all paths
    # Element may appear in multiple paths — sum contributions
    element_current_pu = {}  # element_id -> total per-unit current
    element_z_path = {}   # element_id -> z_path of first path containing it (for display)
    element_source = {}   # element_id -> source names
    element_rho = {}      # element_id -> current ratio vs the faulted bus ([F7])
    # Track from_bus (source side) and to_bus (faulted bus side) for each element
    # Trail is ordered from faulted bus outward, so trail[k-1] is toward the fault
    element_from_bus = {}  # element_id -> source-side neighbor
    element_to_bus = {}    # element_id -> faulted-bus-side neighbor

    for i, path in enumerate(source_paths):
        trail = path["trail"]
        i_pu = path_currents_pu[i]
        source_id = path["source_id"]
        source_comp = components.get(source_id)
        source_name = source_comp.props.get("name", source_id) if source_comp else source_id

        # Current ratio for each element along this trail. [F7] Across a
        # transformer the current scales by the RATED ratio (ampere-turn
        # balance), not by the ratio of the drawn bus voltages: an 11/0.42 kV
        # unit on a 0.4 kV bus carries I_LV × 0.42/11 on its HV side. rho is
        # the cumulative U_near/U_far product since the faulted bus, so the
        # element's kA = (per-unit current on the faulted-bus base) ×
        # I_base(faulted bus) × rho. Exactly the old bus-voltage conversion
        # when every nameplate matches its buses.
        current_voltage = float(faulted_bus_voltage_kv or 0)
        rho_cum = 1.0
        trail_rho = {}
        for k, elem_id in enumerate(trail):
            comp = components.get(elem_id)
            if comp and comp.type == "bus":
                current_voltage = float(comp.props.get("voltage_kv", current_voltage) or current_voltage)
            elif comp and comp.type in ("transformer", "autotransformer") and current_voltage > 0:
                u_near, u_far = _transformer_rated_step(comp, current_voltage)
                if u_near > 0 and u_far > 0:
                    rho_cum *= u_near / u_far
                current_voltage = _transformer_far_voltage(comp, current_voltage)
            # Transformer current is shown on its source side (after crossing)
            trail_rho[elem_id] = rho_cum

        for k, elem_id in enumerate(trail):
            if elem_id not in element_current_pu:
                element_current_pu[elem_id] = 0
                element_z_path[elem_id] = path["z_total"]
                element_source[elem_id] = set()
                element_rho[elem_id] = trail_rho.get(elem_id, 1.0)
                # to_bus: faulted-bus side (trail[k-1] or faulted_bus_id if first in trail)
                element_to_bus[elem_id] = trail[k - 1] if k > 0 else faulted_bus_id
                # from_bus: source side (trail[k+1] or source_id if last in trail)
                element_from_bus[elem_id] = trail[k + 1] if k < len(trail) - 1 else source_id
            element_current_pu[elem_id] += i_pu
            element_source[elem_id].add(source_name)

    # Build branch contribution objects
    branches = []
    for elem_id, ik_pu in element_current_pu.items():
        comp = components.get(elem_id)
        if not comp:
            continue
        # Skip buses from branch display — they aren't "branches"
        if comp.type in ("bus",):
            continue

        z_path = element_z_path[elem_id]
        contribution_pct = (ik_pu / ik_total_pu * 100) if ik_total_pu > 1e-10 else 0

        # Per-unit current on the faulted-bus base → kA in the element ([F7])
        ik_ka = ik_pu * i_base_ka * element_rho.get(elem_id, 1.0)

        branches.append(FaultBranchContribution(
            element_id=elem_id,
            element_name=comp.props.get("name", elem_id),
            element_type=comp.type,
            from_bus=element_from_bus.get(elem_id, ""),
            to_bus=element_to_bus.get(elem_id, ""),
            ik_ka=round(ik_ka, 3),
            z_path_real=round(z_path.real, 6),
            z_path_imag=round(z_path.imag, 6),
            z_path_mag=round(abs(z_path), 6),
            contribution_pct=round(contribution_pct, 1),
            # map(str, …) guards against non-string names (schemas.py coerces
            # digit-string props to numbers, so a name like "123" arrives as int)
            source_name=", ".join(sorted(map(str, element_source[elem_id]))),
        ))

    # Sort by current descending
    branches.sort(key=lambda b: b.ik_ka, reverse=True)
    return branches


def _utility_impedance(comp, base_mva, c=C_MAX):
    """Utility (network feeder) per-unit impedance per IEC 60909-0 §6.2, Eq. 15.

    Z_Q = c × U_nQ² / S″_kQ  →  on a common MVA base: z_pu = c × S_base / S″_kQ.

    The voltage factor c (the same c the fault equations use, [EE-4]) must be
    INCLUDED here so that I″k = c·U_n/(√3·|Z_Q|) computed at the connection
    point reproduces the utility's declared fault level exactly — omitting it
    returned 1.1× the declared level. c defaults to c_max = 1.10 but is
    overridable per request (e.g. c = 1.0 for V=1.0 / bolted-fault studies).
    """
    fault_mva = comp.props.get("fault_mva", 500)
    xr = comp.props.get("x_r_ratio", 15)
    z_pu = c * base_mva / fault_mva
    x_pu = z_pu * xr / math.sqrt(1 + xr * xr)
    r_pu = x_pu / xr
    return complex(r_pu, x_pu)


def _utility_z0(comp, base_mva, c, v_kv):
    """Zero-sequence impedance of a network feeder on its zone base, or None
    when it sources no zero-sequence current.

    Z0 = Z1 × z0_z1_ratio (legacy "x0_ratio"), only for an earthed neutral.
    [CR-F04] An LV feeder (≤ 1 kV) carries its IEC 60364-1 earthing system:
    IT has no first-fault return (None); TT returns through the source and
    installation electrodes, adding 3·(R_A + R_B) to the loop — the same
    model the transformer LV winding uses.
    """
    grounding = str(comp.props.get("grounding", "solidly")).lower()
    if grounding in _UNGROUNDED_VALUES:
        return None
    z_src = _utility_impedance(comp, base_mva, c)
    z0_z1 = float(comp.props.get("z0_z1_ratio", 0) or comp.props.get("x0_ratio", 0))
    z0 = z_src * z0_z1 if z0_z1 > 0 else z_src
    try:
        u = float(v_kv or comp.props.get("voltage_kv", 0) or 0)
    except (TypeError, ValueError):
        u = 0.0
    es = str(comp.props.get("earthing_system", "") or "").upper()
    if es and 0 < u <= 1.0:
        if es == "IT":
            return None
        if es == "TT":
            r_b = float(comp.props.get("earth_electrode_r_source", 0) or 0)
            r_a = float(comp.props.get("earth_electrode_r_installation", 0) or 0)
            z0 = z0 + 3 * complex((r_a + r_b) / (u * u / base_mva), 0)
    return z0


# IEC 60909 impedance correction factors (K_T, K_G) belong to short-circuit
# calculations only. Voltage-dip studies (motor starting, flicker, dynamic
# motor starting) ask thevenin_z1_at_bus for NAMEPLATE impedances instead;
# the flag is context-local, so a concurrent fault run is unaffected.
_NAMEPLATE_IMPEDANCE = contextvars.ContextVar("_NAMEPLATE_IMPEDANCE", default=False)


# [CR-F05/F14] A machine's rated voltage may sit a few percent off the
# nominal voltage of its bus (a 10.5 kV generator on a 10 kV network, a 380 V
# motor on 400 V). Further off than this it is taken as a stale default and
# the machine as rated at the bus voltage — disclosed in the assumptions.
RATED_VOLTAGE_BAND = (0.8, 1.25)
_RATED_V_NOTES = contextvars.ContextVar("_RATED_V_NOTES", default=None)


def _rated_ratio(comp, v_bus_kv):
    """U_r / U_n of a machine on a bus of nominal *v_bus_kv*: its own
    ``voltage_kv`` when plausible, else 1 (rated at the bus voltage)."""
    try:
        u_r = float(comp.props.get("voltage_kv", 0) or 0)
        u_n = float(v_bus_kv or 0)
    except (TypeError, ValueError):
        return 1.0
    if u_r <= 0 or u_n <= 0:
        return 1.0
    r = u_r / u_n
    if abs(r - 1.0) < 1e-9:
        return 1.0
    if RATED_VOLTAGE_BAND[0] <= r <= RATED_VOLTAGE_BAND[1]:
        return r
    notes = _RATED_V_NOTES.get()
    if notes is not None:
        notes.add((str(comp.props.get("name") or comp.id), u_r, u_n))
    return 1.0


def _generator_impedance(comp, base_mva, v_system_kv=None):
    """Generator sub-transient impedance in per-unit, corrected per
    IEC 60909-0 §6.6.1:

        Z_GK = K_G × (R_G + jX″d),
        K_G  = (U_n / U_rG) × c_max / (1 + x″d · sin φ_rG)     (Eq. 18)

    [PS-6] U_n is the nominal system voltage at the connection point — the
    caller's bus-inferred voltage zone when available, else assumed equal to
    the machine rated voltage U_rG (K_G voltage ratio = 1). φ_rG is the rated
    power-factor angle (props ``power_factor``, default 0.85).

    R_G: an explicit ``x_r_ratio`` prop wins; otherwise the fictitious
    resistances of §6.6.1 are used (they set the correct κ decay, not the
    winding loss): R_G = 0.05·X″d (U_rG > 1 kV, S_rG ≥ 100 MVA),
    0.07·X″d (U_rG > 1 kV, S_rG < 100 MVA), 0.15·X″d (U_rG ≤ 1 kV).
    """
    rated_mva = comp.props.get("rated_mva", 10)
    xd_pp = comp.props.get("xd_pp", 0.15)
    # [CR-F05] x″d is on the machine's own rating (S_rG, U_rG): referred to
    # the bus base it carries (U_rG/U_n)².
    ratio = _rated_ratio(comp, v_system_kv) if v_system_kv else 1.0
    x_pu = xd_pp * base_mva / rated_mva * ratio * ratio

    u_rg = float(comp.props.get("voltage_kv", 0) or 0)
    xr_prop = comp.props.get("x_r_ratio", None)
    try:
        xr = float(xr_prop) if xr_prop is not None else 0.0
    except (TypeError, ValueError):
        xr = 0.0
    if xr > 0:
        r_pu = x_pu / xr
    else:
        # IEC 60909-0 §6.6.1 fictitious resistance classes
        if 0 < u_rg <= 1.0:
            r_pu = 0.15 * x_pu
        elif rated_mva >= 100:
            r_pu = 0.05 * x_pu
        else:
            r_pu = 0.07 * x_pu

    # Impedance correction factor K_G (Eq. 18); c_max = 1.10 per Table 1.
    pf = float(comp.props.get("power_factor", 0.85) or 0.85)
    pf = min(max(pf, 0.0), 1.0)
    sin_phi = math.sqrt(max(0.0, 1.0 - pf * pf))
    k_g = (1.0 / ratio) * 1.10 / (1.0 + xd_pp * sin_phi)     # U_n/U_rG = 1/ratio
    if _NAMEPLATE_IMPEDANCE.get():
        return complex(r_pu, x_pu)
    return complex(r_pu, x_pu) * k_g


def _machine_scale(comp, z1_src):
    """[CR-F16] Per-unit-on-machine-rating → study-base factor of a
    generator, INCLUDING K_G and the rated-voltage referral, read off its
    corrected positive-sequence impedance (Im Z1 = factor × x″d). IEC 60909-0
    §6.6.1 applies K_G to Z(2)G and Z(0)G as well (not to 3·Z_N)."""
    xd_pp = float(comp.props.get("xd_pp", 0.15) or 0.15)
    return z1_src.imag / xd_pp if xd_pp > 0 else 0.0


def _source_z2(comp, z1_src, base_mva):
    """Negative-sequence source impedance — shared by the path walker and the
    nodal (meshed) network builder so the two can never drift ([PS-1]).

    Utility: Z2 = Z1 × z2_z1_ratio (legacy "x2_ratio"), default Z1.
    Machines: the x2 prop (legacy "x2_pu" for motors) on the machine base wins;
    otherwise Z2 = Z1. Inverter sources: Z2 = Z1 (current-limited either way).
    """
    t = comp.type
    if t == "utility":
        z2_z1 = float(comp.props.get("z2_z1_ratio", 0) or comp.props.get("x2_ratio", 0))
        return z1_src * z2_z1 if z2_z1 > 0 else z1_src
    if t == "generator":
        x2_val = float(comp.props.get("x2", 0))
        if x2_val > 0:
            xr = comp.props.get("x_r_ratio", 40)
            return complex(x2_val / xr, x2_val) * _machine_scale(comp, z1_src)
        return z1_src
    if t == "motor_induction":
        x2_val = float(comp.props.get("x2", 0) or comp.props.get("x2_pu", 0))
        if x2_val > 0:
            rated_kw = comp.props.get("rated_kw", 200)
            eff = comp.props.get("efficiency", 0.93)
            pf = comp.props.get("power_factor", 0.85)
            motor_mva = rated_kw / (eff * pf * 1000)  # IEC 60909-0 §3.8
            xr = comp.props.get("x_r_ratio", 10)
            x2_pu = x2_val * base_mva / motor_mva
            return complex(x2_pu / xr, x2_pu)
        return z1_src
    if t == "motor_synchronous":
        x2_val = float(comp.props.get("x2", 0) or comp.props.get("x2_pu", 0))
        if x2_val > 0:
            rated_mva = comp.props.get("rated_kva", 500) / 1000
            x2_pu = x2_val * base_mva / rated_mva
            return complex(x2_pu * _sync_motor_r_over_x(comp), x2_pu)   # [N6]
        return z1_src
    return z1_src


# Component types that carry series impedance or source internal impedance.
# A component of one of these types appearing in MORE THAN ONE enumerated
# source path means parallel paths share an impedance element — paralleling
# per-path totals then double-counts the shared impedance ([PS-1]).
_IMPEDANCE_TYPES = frozenset((
    "cable", "transformer", "autotransformer",
    "utility", "generator", "motor_induction", "motor_synchronous",
    "solar_pv", "battery", "wind_turbine",
    "ups", "vfd",   # [F5] converter-limited contributions
))


def _z0_paths_share(z0_meta, components):
    """[CR-F02] True when two zero-sequence source paths cross the same
    impedance-carrying element (or end at the same source), or when the
    zero-sequence enumeration was truncated."""
    first = {}
    for i, m in enumerate(z0_meta or []):
        if m.get("truncated"):
            return True
        for cid in m.get("elements", ()):
            comp = components.get(cid)
            if not comp or (comp.type not in _IMPEDANCE_TYPES and cid != m.get("source_id")):
                continue
            if cid in first and first[cid] != i:
                return True
            first.setdefault(cid, i)
    return False


def _paths_are_meshed(source_paths, components):
    """True when any impedance-carrying component (or source) is shared by two
    or more enumerated source paths ([PS-1]). Shared zero-impedance elements
    (buses, closed CBs/switches/fuses, board pass-throughs) do not invalidate
    the per-path parallel combination and are ignored.
    """
    first_path_of = {}
    for i, p in enumerate(source_paths):
        # [CR-F10] the path's own source counts too: a board's or static
        # load's rotating fraction reached along two paths is one source
        sid = p.get("source_id")
        for cid in set(p["trail"]) | ({sid} if sid else set()):
            comp = components.get(cid)
            if not comp or (comp.type not in _IMPEDANCE_TYPES and cid != sid):
                continue
            if cid in first_path_of and first_path_of[cid] != i:
                return True
            first_path_of.setdefault(cid, i)
    return False


_UNGROUNDED_VALUES = ("ungrounded", "isolated", "none", "unearthed", "")

# [MG4] Generator zero-sequence impedance when no ``x0`` is given, as a
# fraction of the (K_G-corrected) positive-sequence Z1. A synchronous machine's
# X0 is set by stator slot leakage only and is typically 0.3–0.6·X″d; the old
# fallback Z0 = Z1 made Ik1 = Ik3 at a solidly earthed genset and understated
# the earth-fault current 16–22 % against a datasheet X0 of 0.05–0.08 p.u.
# Shared by the path walker, the nodal builder and unbalanced load flow.
GEN_Z0_Z1_DEFAULT = 0.5


def _machine_neutral_z(comp, v_kv, base_mva):
    """Neutral earthing impedance Zn (per-unit) of a machine star point,
    from its ``grounding`` prop ([PS-2]). Returns None when the star point is
    unearthed (no zero-sequence path), complex(0,0) when solidly earthed."""
    grounding = str(comp.props.get("grounding", "solidly")).lower()
    if grounding in _UNGROUNDED_VALUES:
        return None
    # [CR-F05] ohms → per unit on the base of the zone the machine sits in
    v = float(v_kv or 0) or float(comp.props.get("voltage_kv", 0) or 0) or 11.0
    z_base = (v ** 2) / base_mva if v > 0 else 1.0
    r_ohm = float(comp.props.get("grounding_resistance_ohm",
                                 comp.props.get("grounding_resistance", 0)) or 0)
    x_ohm = float(comp.props.get("grounding_reactance_ohm",
                                 comp.props.get("grounding_reactance", 0)) or 0)
    return complex(r_ohm / z_base, x_ohm / z_base)


def _cable_z0_self_per_km(comp):
    """Zero-sequence SELF impedance of ONE circuit (Ω/km), before any parallel
    treatment. Split out so ``_cable_z0`` and the study disclosure below are
    guaranteed to describe the same quantity.

    Explicit r0/x0 props win; fallback is 3.5× the positive-sequence per-km
    value, or 3× the composite Z1 when neither r0 nor x0 is set.
    """
    r0_per_km = float(comp.props.get("r0_per_km", 0))
    x0_per_km = float(comp.props.get("x0_per_km", 0))
    if r0_per_km > 0 or x0_per_km > 0:
        return complex(
            r0_per_km if r0_per_km > 0 else comp.props.get("r_per_km", 0.1) * 3.5,
            x0_per_km if x0_per_km > 0 else comp.props.get("x_per_km", 0.08) * 3.5)
    return 3.0 * complex(comp.props.get("r_per_km", 0.1),
                         comp.props.get("x_per_km", 0.08))


# Cap on parallel-coupling disclosure lines in study_assumptions. Lines are
# grouped by identical treatment first, so this only bites on a project with
# many DISTINCT coupling configurations, not merely many parallel cables.
MAX_COUPLING_ASSUMPTIONS = 8


def _converter_assumptions(project):
    """[F5] Disclose how converters were treated, when the project has any."""
    out = []
    types = {c.type for c in project.components}
    if "vfd" in types:
        out.append(
            "VFDs (IEC 60909-0 §13.2.1): a motor behind a diode-front-end drive "
            "does not feed a supply-side fault; an active front end contributes "
            "as a motor with I_LR/I_rM = 3, R/X = 0.1. A fault on the drive output "
            "is fed at fault_contribution_pu × I_r (default 1.5).")
    ups = [c for c in project.components if c.type == "ups"]
    if any(_ups_is_pass_through(c) for c in ups):
        out.append(
            "UPS with a static bypass (or offline / line-interactive): the "
            "upstream fault level passes to the output — maximum-duty assumption.")
    if any(not _ups_is_pass_through(c) for c in ups):
        out.append(
            "Online UPS without static bypass: output faults fed by the inverter "
            "at fault_contribution_pu × I_r (default 2.0); input-side faults see "
            "no contribution from the output side.")
    return out


def _steady_state_assumptions(project):
    """[F9] Name the machines whose steady-state inputs were defaulted."""
    out = []
    no_x0 = [str(c.props.get("name") or c.id) for c in project.components
             if c.type == "generator"
             and str(c.props.get("grounding", "solidly")).lower() not in _UNGROUNDED_VALUES
             and not float(c.props.get("x0", 0) or 0)]
    if no_x0:
        shown = ", ".join(no_x0[:4]) + (f" +{len(no_x0) - 4} more" if len(no_x0) > 4 else "")
        out.append(f"{shown}: no zero-sequence reactance X0 given — taken as "
                   f"{GEN_Z0_Z1_DEFAULT:g}·Z1 (typical machine X0 is 0.3–0.6·X″d). "
                   "Enter X0 from the machine datasheet for earth-fault duty.")
    no_scr = [str(c.props.get("name") or c.id) for c in project.components
              if c.type in ("generator", "motor_synchronous")
              and not float(c.props.get("scr", 0) or 0)]
    if no_scr:
        shown = ", ".join(no_scr[:4]) + (f" +{len(no_scr) - 4} more" if len(no_scr) > 4 else "")
        out.append(f"{shown}: no short-circuit ratio given — x_dsat taken as Xd "
                   "(unsaturated; understates λ). Enter the saturated SCR from the "
                   "machine datasheet.")
    unreg = [str(c.props.get("name") or c.id) for c in project.components
             if c.type == "motor_synchronous"
             and str(c.props.get("voltage_regulated", "no")).lower() not in ("yes", "true", "1")]
    if unreg:
        out.append(", ".join(unreg[:4]) + ": synchronous motor without voltage "
                   "regulation — steady-state contribution held at constant "
                   "excitation (λ_min curve) for Ik_max (IEC 60909-0 §3.6.2).")
    no_ikp = [str(c.props.get("name") or c.id) for c in project.components
              if c.type == "generator"
              and str(c.props.get("excitation_type", "")).lower() == "compound"
              and not float(c.props.get("ikp_pu", 0) or 0)]
    if no_ikp:
        out.append(", ".join(no_ikp[:4]) + ": compound excitation without I_kP — "
                   "Ik_min falls back to the λ_min curve instead of Eq. (80).")
    return out


def _coupling_assumptions(project):
    """Disclosure lines for every cable whose parallel Z0 treatment is worth
    stating — see line_coupling.coupling_note for what qualifies.

    Grouped by identical note so a feeder built from twenty identically
    configured double circuits produces one line, not twenty.
    """
    from .line_coupling import coupling_note
    freq_hz = float(getattr(project, "frequency", 50) or 50)
    grouped: dict[str, list[str]] = {}
    for comp in project.components:
        if comp.type != "cable":
            continue
        note = coupling_note(comp.props, _cable_z0_self_per_km(comp), freq_hz)
        if note:
            grouped.setdefault(note, []).append(
                str(comp.props.get("name") or comp.id))

    out = []
    for note, names in list(grouped.items())[:MAX_COUPLING_ASSUMPTIONS]:
        shown = ", ".join(names[:4])
        if len(names) > 4:
            shown += f" +{len(names) - 4} more"
        out.append(f"Parallel zero-sequence coupling — {shown}: {note}")
    if len(grouped) > MAX_COUPLING_ASSUMPTIONS:
        out.append(
            f"Parallel zero-sequence coupling: "
            f"{len(grouped) - MAX_COUPLING_ASSUMPTIONS} further "
            f"configuration(s) applied but not listed.")
    return out


def _z0_source_assumptions(project):
    """Disclosure lines for cables whose Z0 was INFERRED rather than read from
    explicit r0/x0 props.

    The fallback is not a detail: with neither prop set this engine uses a
    composite 3xZ1 while the unbalanced solver uses 3.5x per component, so the
    same network yields earth-fault quantities from two different Z0 networks.
    Neither convention is wrong and neither is being changed — but a study that
    leaned on one is not reproducible unless it says so.

    Grouped by identical note and capped exactly as _coupling_assumptions does,
    so a feeder of twenty identically under-specified cables is one line.
    """
    from .line_coupling import z0_source_note
    grouped: dict[str, list[str]] = {}
    for comp in project.components:
        if comp.type != "cable":
            continue
        note = z0_source_note(comp.props, composite_fallback=True)
        if note:
            grouped.setdefault(note, []).append(
                str(comp.props.get("name") or comp.id))

    out = []
    for note, names in list(grouped.items())[:MAX_COUPLING_ASSUMPTIONS]:
        shown = ", ".join(names[:4])
        if len(names) > 4:
            shown += f" +{len(names) - 4} more"
        out.append(f"{shown}: {note}")
    if len(grouped) > MAX_COUPLING_ASSUMPTIONS:
        out.append(
            f"Zero-sequence data: "
            f"{len(grouped) - MAX_COUPLING_ASSUMPTIONS} further "
            f"configuration(s) inferred but not listed.")
    return out


def _cable_z0(comp, base_mva, v_kv, freq_hz=50.0):
    """Cable zero-sequence per-unit impedance — the walker's math, factored
    out so the nodal Z0 network builder uses the identical formula ([PS-1]).
    Self impedance per ``_cable_z0_self_per_km``.

    Parallel circuits are NOT a plain Z0/n divide. Zero-sequence current is in
    phase in all three conductors and returns through earth, so circuits sharing
    a tower are strongly mutually coupled through that common return and the
    mutual term raises the effective Z0 well above Z0/n (see line_coupling).

    The coupling used to be applied ONLY when explicit r0/x0 props were set —
    the composite 3×Z1 fallback went through ``_cable_impedance``, which does
    the plain positive-sequence /n divide. Whether the user typed an r0 value
    is not a physical property of the tower, so a parallel overhead line with
    no zero-sequence data silently got the naive model (and disagreed with
    unbalanced_loadflow.py, which couples on both paths). The scale now applies
    on both. Single circuits are bit-identical either way (scale = 1), as is
    any cable with ``z0_coupling: none`` (scale = 1/n, the old divide).
    """
    from .line_coupling import parallel_z0_scale
    if v_kv is None or v_kv <= 0:
        v_kv = comp.props.get("voltage_kv", 11)
    z_base = (v_kv ** 2) / base_mva
    length = comp.props.get("length_km", 1)
    from .line_coupling import equivalent_z0_ohm
    z0_ohm = equivalent_z0_ohm(comp.id)   # [LC1] drawn parallel group
    if z0_ohm is None:
        z0_self_per_km = _cable_z0_self_per_km(comp)
        z0_ohm = z0_self_per_km * length * parallel_z0_scale(
            comp.props, z0_self_per_km, freq_hz)
    return complex(z0_ohm.real / z_base, z0_ohm.imag / z_base)


def _transformer_impedance(comp, base_mva):
    """Transformer per-unit impedance with IEC 60909 correction factor K_T.

    K_T = 0.95 × c_max / (1 + 0.6 × x_T)  per IEC 60909-0 §6.3.3
    where x_T is the transformer reactance p.u. on its own rating.
    """
    rated_mva = comp.props.get("rated_mva", 10)
    z_pct = comp.props.get("z_percent", 8)
    xr = comp.props.get("x_r_ratio", 10)

    # [CR-F01] A star leg of an expanded three-winding unit already carries
    # its K_T (IEC 60909-0 Eq. 13 corrects each measured PAIR before the star
    # conversion), so its own correction is fixed at 1.
    leg_kt = comp.props.get("_fault_kt")
    if leg_kt is not None:
        if _NAMEPLATE_IMPEDANCE.get():
            z_pct = comp.props.get("_nameplate_z_percent", z_pct)
        z_pu = (z_pct / 100) * base_mva / rated_mva
        x_pu = z_pu * xr / math.sqrt(1 + xr * xr)
        return complex(x_pu / xr, x_pu)

    # Uncorrected impedance on system base
    z_pu = (z_pct / 100) * base_mva / rated_mva
    x_pu = z_pu * xr / math.sqrt(1 + xr * xr)
    r_pu = x_pu / xr

    # IEC 60909 impedance correction factor K_T
    # x_T is reactance p.u. on transformer's own rating
    x_t = (z_pct / 100) * xr / math.sqrt(1 + xr * xr)
    # IEC 60909-0 §6.3.3: c_max is taken from the LOW-voltage side nominal
    # voltage of the transformer (not the HV side). Per Table 1 we use
    # c_max = 1.10 for LV systems with +10% voltage tolerance (modern
    # standard practice) as well as for MV/HV.
    c_max = 1.10
    k_t = 0.95 * c_max / (1 + 0.6 * x_t)
    if _NAMEPLATE_IMPEDANCE.get():
        return complex(r_pu, x_pu)

    return complex(r_pu * k_t, x_pu * k_t)


def _cable_impedance(comp, base_mva, v_kv=None):
    """Cable per-unit impedance (accounts for parallel cables).

    [EE-12] Callers that walk the network pass the BUS-inferred voltage of
    the zone the cable sits in (v_kv) as the per-unit base — the cable's own
    voltage_kv prop may be stale/defaulted (e.g. 11 kV left on a 0.4 kV run,
    which near-zeroes its fault-path impedance by (11/0.4)² ≈ 756×). This is
    the same convention loadflow.py uses for cables in transformer chains.
    The prop is only a fallback when no network context is available.
    """
    if v_kv is None or v_kv <= 0:
        v_kv = comp.props.get("voltage_kv", 11)
    z_base = (v_kv ** 2) / base_mva
    r = comp.props.get("r_per_km", 0.1) * comp.props.get("length_km", 1)
    x = comp.props.get("x_per_km", 0.08) * comp.props.get("length_km", 1)
    n = max(1, int(comp.props.get("num_parallel", 1)))
    return complex(r / z_base, x / z_base) / n


def induction_motor_x_pp(props, xr):
    """[N8] Induction motor X″ on its own base. An explicit ``x_pp`` wins;
    otherwise IEC 60909-0 §3.8.2 from the locked-rotor current the user
    enters: |Z_M| = 1/(I_LR/I_rM), X_M = |Z_M|/√(1 + (R/X)²). The palette
    used to carry a fixed x_pp 0.17 beside the LRC field, so editing LRC
    (shown under Fault) never moved a fault result. Shared by the IEC and
    ANSI fault engines, harmonics and unbalanced load flow."""
    try:
        x = float(props.get("x_pp", 0) or 0)
    except (TypeError, ValueError):
        x = 0.0
    if x > 0:
        return x
    try:
        lrc = float(props.get("locked_rotor_current", 6.0) or 6.0)
    except (TypeError, ValueError):
        lrc = 6.0
    r_x = 1.0 / xr if xr and xr > 0 else 0.0
    return (1.0 / max(lrc, 1e-3)) / math.sqrt(1.0 + r_x * r_x)


def _motor_induction_impedance(comp, base_mva, v_kv=None):
    """Induction motor sub-transient impedance per IEC 60909-0 §13.

    Uses X" (locked-rotor reactance) on motor base, converted to system base.
    Motor MVA = rated_kW / (efficiency × power factor) per IEC 60909-0 §3.8.
    """
    rated_kw = comp.props.get("rated_kw", 200)
    efficiency = comp.props.get("efficiency", 0.93)
    pf = comp.props.get("power_factor", 0.85)
    xr = comp.props.get("x_r_ratio", 10)
    x_pp = induction_motor_x_pp(comp.props, xr)  # [N8] X″ p.u. on motor base

    rated_mva = rated_kw / (efficiency * pf * 1000)  # Input apparent power (MVA)
    # [CR-F14] Z_M = (1/(I_LR/I_rM))·U_rM²/S_rM on the motor's own voltage
    ratio = _rated_ratio(comp, v_kv) if v_kv else 1.0
    x_pu = x_pp * base_mva / rated_mva * ratio * ratio
    r_pu = x_pu / xr
    return complex(r_pu, x_pu)


def _motor_pole_pairs(comp):
    """[PS-7] Pole pairs from the motor's ``pole_pairs`` or ``poles`` prop.

    Returns None when neither is set — the breaking-current q-factor then
    falls back to the legacy I″kM/IrM proxy (conservative).
    """
    try:
        pp = float(comp.props.get("pole_pairs", 0) or 0)
        if pp >= 1:
            return max(1, int(round(pp)))
        poles = float(comp.props.get("poles", 0) or 0)
        if poles >= 2:
            return max(1, int(round(poles / 2.0)))
    except (TypeError, ValueError):
        pass
    return None


def _static_load_motor_impedance(comp, base_mva):
    """Motor-equivalent sub-transient impedance for the rotating fraction of a
    static/lumped load, per IEC 60909-0 §13 ([gap #2]).

    Returns (z_src, motor_mva) or (None, 0) when no motor fraction is set.
    The rotating share (motor_fraction × rated_kVA) is modelled as an
    induction motor with X" ≈ 1/LRC (locked-rotor current ratio) on its own
    base, so lumped loads with a motor component back-feed the fault instead
    of being ignored.
    """
    mf = float(comp.props.get("motor_fraction", 0) or 0)
    if mf <= 0:
        return None, 0.0
    mf = min(mf, 1.0)
    rated_kva = float(comp.props.get("rated_kva", 0) or 0)
    motor_mva = rated_kva / 1000.0 * mf
    if motor_mva <= 1e-9:
        return None, 0.0
    lrc = float(comp.props.get("motor_lrc_ratio", 6) or 6)  # locked-rotor / FLC
    x_pp = 1.0 / max(lrc, 1e-3)                              # p.u. on motor base
    xr = float(comp.props.get("x_r_ratio", 10) or 10)
    x_pu = x_pp * base_mva / motor_mva
    r_pu = x_pu / xr
    return complex(r_pu, x_pu), motor_mva


def _sync_motor_r_over_x(comp):
    """[N6] R/X of a synchronous motor: an explicit ``x_r_ratio`` wins, else
    the IEC 60909-0 §6.6.1 fictitious resistance classes it shares with
    generators (§3.8.1 treats synchronous motors as generators):
    0.15 (≤ 1 kV), 0.07 (> 1 kV, < 100 MVA), 0.05 (> 1 kV, ≥ 100 MVA). The
    palette carries no X/R for a synchronous motor, so the old X/R 40
    fallback applied to every one of them."""
    xr_prop = comp.props.get("x_r_ratio", None)
    try:
        xr = float(xr_prop) if xr_prop is not None else 0.0
    except (TypeError, ValueError):
        xr = 0.0
    if xr > 0:
        return 1.0 / xr
    u_r = float(comp.props.get("voltage_kv", 0) or 0)
    rated_mva = float(comp.props.get("rated_kva", 500) or 500) / 1000.0
    if 0 < u_r <= 1.0:
        return 0.15
    return 0.05 if rated_mva >= 100 else 0.07


def _motor_synchronous_impedance(comp, base_mva, v_kv=None):
    """Synchronous motor sub-transient impedance per IEC 60909-0 §13.

    Uses X"d (sub-transient reactance) on motor base, converted to system base.
    Treated as a synchronous generator (IEC 60909-0 §3.8.1) — [N6] including
    the K_G correction of Eq. 18, K = c_max/(1 + x″d·sin φ_rM) with the
    motor's rated power factor (U_n = U_rM), and the fictitious resistance
    classes when no X/R is given. The correction is short-circuit only:
    voltage-dip studies (nameplate context) get the bare impedance.
    """
    rated_kva = comp.props.get("rated_kva", 500)
    xd_pp = comp.props.get("xd_pp", 0.15)

    rated_mva = rated_kva / 1000
    # [CR-F14] own rated voltage, and K_G's U_n/U_rM (Eq. 18)
    ratio = _rated_ratio(comp, v_kv) if v_kv else 1.0
    x_pu = xd_pp * base_mva / rated_mva * ratio * ratio
    r_pu = x_pu * _sync_motor_r_over_x(comp)
    z = complex(r_pu, x_pu)
    if _NAMEPLATE_IMPEDANCE.get():
        return z
    pf = float(comp.props.get("power_factor", 0.9) or 0.9)
    pf = min(max(abs(pf), 0.0), 1.0)
    k = (1.0 / ratio) * 1.10 / (1.0 + float(xd_pp) * math.sqrt(max(0.0, 1.0 - pf * pf)))
    return z * k


def _current_limit_z(c, k, base_mva, s_mva, xr=10.0):
    """[CR-F17] Equivalent impedance of a current-limited converter source:
    |Z| = c/k on its own rating, so the engine's c/|Z| gives exactly k × I_r.
    A current limit is a current (IEC 60909-0:2016 models full-converter
    units as current sources), so the voltage factor must not scale it."""
    z_mag = c / max(float(k or 1.1), 0.1) * base_mva / s_mva
    x = z_mag * xr / math.hypot(1.0, xr)
    return complex(x / xr, x)


def _solar_pv_impedance(comp, base_mva, c=None):
    """Solar PV inverter fault impedance per IEC TR 60909-4.

    Inverter-based sources are current-limited. Fault contribution is modeled as:
      I_fault = fault_contribution_pu × I_rated
    The equivalent impedance is derived so that V/Z gives the correct current.

    Z_pv = V_rated / (fault_contribution × I_rated) in p.u. on system base
    """
    rated_kw = comp.props.get("rated_kw", 100)
    num_inv = comp.props.get("num_inverters", 1)
    voltage_kv = comp.props.get("voltage_kv", 0.4)
    fault_pu = comp.props.get("fault_contribution_pu", 1.1)

    # Total rated apparent power (assume PF=1 for sizing). rated_kw is the
    # inverter's AC nameplate, so the DC→AC efficiency does not enlarge it.
    total_kw = rated_kw * num_inv
    rated_mva = total_kw / 1000

    if rated_mva < 1e-10:
        return complex(1e6, 1e6)  # Effectively infinite impedance

    if c is not None:
        return _current_limit_z(c, fault_pu, base_mva, rated_mva)   # [CR-F17]

    # Equivalent reactance: X = 1 / fault_contribution (p.u. on machine base)
    # Then convert to system base
    x_machine_pu = 1.0 / max(fault_pu, 0.1)
    x_pu = x_machine_pu * base_mva / rated_mva

    # Inverters are predominantly reactive (high X/R ≈ 10)
    xr = 10
    r_pu = x_pu / xr
    return complex(r_pu, x_pu)


def _battery_impedance(comp, base_mva, c=None):
    """BESS inverter fault impedance — current-limited like solar PV
    (IEC TR 60909-4): I_fault = fault_contribution_pu × I_rated, X/R ≈ 10.
    The inverter contributes regardless of charge/discharge state — a fault
    collapses the terminal voltage and the converter feeds its current limit."""
    rated_mva = float(comp.props.get("rated_kva", 100) or 0) / 1000
    fault_pu = comp.props.get("fault_contribution_pu", 1.1)
    if rated_mva < 1e-10:
        return complex(1e6, 1e6)  # Effectively infinite impedance
    if c is not None:
        return _current_limit_z(c, fault_pu, base_mva, rated_mva)   # [CR-F17]
    x_pu = (1.0 / max(fault_pu, 0.1)) * base_mva / rated_mva
    xr = 10
    return complex(x_pu / xr, x_pu)


def _wind_turbine_impedance(comp, base_mva, c=None):
    """Wind turbine generator fault impedance.

    Type 1/2 (SCIG/WRIG): Modeled like induction motors with Xd'' on machine base.
    Type 3 (DFIG): Crowbar-protected, contributes ~3-5× rated current; uses Xd''.
    Type 4 (Full converter): Current-limited like solar PV inverters (~1.1× rated).
    """
    rated_mva = comp.props.get("rated_mva", 2.0)
    num_turbines = comp.props.get("num_turbines", 1)
    turbine_type = comp.props.get("turbine_type", "type3_dfig")
    xr = comp.props.get("x_r_ratio", 30)

    total_mva = rated_mva * num_turbines
    if total_mva < 1e-10:
        return complex(1e6, 1e6)

    if turbine_type == "type4_frc":
        # Full converter: current-limited like inverter
        fault_pu = comp.props.get("fault_contribution_pu", 1.1)
        if c is not None:
            return _current_limit_z(c, fault_pu, base_mva, total_mva)   # [CR-F17]
        x_machine_pu = 1.0 / max(fault_pu, 0.1)
        x_pu = x_machine_pu * base_mva / total_mva
        xr = 10  # Converter X/R
    else:
        # Type 1/2/3: Use sub-transient reactance
        xd_pp = comp.props.get("xd_pp", 0.20)
        x_pu = xd_pp * base_mva / total_mva

    r_pu = x_pu / xr
    return complex(r_pu, x_pu)


def _collect_zero_seq_impedances(bus_id, components, adjacency, base_mva, c=C_MAX, freq_hz=50.0,
                                 meta_out=None):
    """Collect zero-sequence impedances from sources feeding a bus.

    Zero-sequence current can only flow through grounded transformer windings.
    The zero-sequence impedance depends on vector group and grounding method.
    The winding facing the fault bus must provide a zero-sequence path — a
    delta winding on the bus side blocks zero-sequence regardless of the
    other winding's grounding.

    Returns a list of (z0_impedance, detail_string) tuples.

    ``meta_out`` (optional list) receives one dict per returned tuple, in the
    same order: ``{"source_id", "local"}``. ``local`` is True when the source
    is an earthed neutral reached from the bus through switchgear only (no
    cable, transformer or autotransformer in between) and is not a utility:
    a transformer winding sourcing Z0 (delta / magnetising return), or an
    earthed generator / inverter. Its neutral is bonded to the same earthing
    grid as the bus, so its share of 3I0 returns through grid conductors
    rather than through earth (IEEE 80 §15.1; used by grounding, [G2]).

    Uses a per-path visited set (one copy per recursion branch) so parallel/
    ring zero-sequence paths are each found; capped at MAX_FAULT_PATHS.
    """
    z0_sources = []  # list of (complex, str)
    expansions = [0]

    def _add(z_total, desc, comp, local, visited=frozenset()):
        z0_sources.append((z_total, desc))
        if meta_out is not None:
            # [CR-F02] the components this zero-sequence path crosses, so the
            # caller can tell when two paths share an impedance
            meta_out.append({"source_id": comp.id, "local": bool(local),
                             "elements": frozenset(visited) | {comp.id}})

    def _comp_name(comp):
        return comp.props.get("name", comp.id) if comp else "?"

    def walk(comp_id, z0_path, trail, entry_port=None, path_visited=frozenset(), v_kv=11.0,
             rho=1.0, series=False):
        if len(z0_sources) >= MAX_FAULT_PATHS or expansions[0] >= MAX_FAULT_EXPANSIONS:
            return
        expansions[0] += 1
        if comp_id in path_visited:
            return  # Cycle on this path
        path_visited = path_visited | {comp_id}
        comp = components.get(comp_id)
        if not comp:
            return
        s = _zone_scale(v_kv, rho, _v_start)   # this zone → reference bus, rated ratios

        # [F5] A converter that is not a closed link neither passes nor
        # sources zero-sequence current (3-wire / isolated DC link).
        if _converter_action(comp, entry_port, base_mva) is not None:
            return

        if comp.type == "utility":
            # A zero-sequence source only exists if the utility neutral is
            # grounded (IEC 60909-0 §6.4). An ungrounded/isolated neutral has
            # Z0 → ∞ and must NOT feed an SLG/LLG fault — otherwise the earth-
            # fault current is overstated (non-conservative for relay reach).
            # Default "solidly" preserves prior behaviour; users model
            # impedance grounding by raising z0_z1_ratio. Mirrors the
            # transformer neutral gating and the unbalanced-LF utility check.
            z0_src = _utility_z0(comp, base_mva, c, v_kv)
            if z0_src is None:
                return
            z_total = z0_path + s * z0_src
            desc = " → ".join(trail + [f"Utility '{_comp_name(comp)}' (Z0_src={abs(z0_src):.4f})"])
            _add(z_total, desc, comp, False, path_visited)
            return

        if comp.type == "generator":
            # [PS-2] A machine sources zero-sequence current only if its star
            # point is earthed (IEC 60909-0 §6.4) — mirror the utility gate.
            # The `grounding` prop is authoritative; default "solidly"
            # preserves legacy results. An impedance-earthed neutral adds
            # 3·Zn to the zero-sequence loop.
            zn = _machine_neutral_z(comp, v_kv, base_mva)
            if zn is None:
                return  # unearthed star point — no Z0 path
            z_src = _generator_impedance(comp, base_mva, v_kv)
            x0_val = float(comp.props.get("x0", 0))
            if x0_val > 0:
                xr = comp.props.get("x_r_ratio", 40)
                z0_src = complex(x0_val / xr, x0_val) * _machine_scale(comp, z_src)   # [CR-F16]
            else:
                z0_src = GEN_Z0_Z1_DEFAULT * z_src   # [MG4]
            z0_src = z0_src + 3 * zn
            z_total = z0_path + s * z0_src
            desc = " → ".join(trail + [f"Generator '{_comp_name(comp)}' (Z0_src={abs(z0_src):.4f})"])
            _add(z_total, desc, comp, not series, path_visited)
            return

        if comp.type in ("solar_pv", "battery", "wind_turbine"):
            # [PS-2] Inverter-coupled sources present NO zero-sequence path by
            # default: 3-wire or delta/ungrounded-star coupled converters (and
            # Type 1–3 wind machine stators) have Z0 → ∞ per IEC 60909-0 §6.4
            # — the previous positive-sequence fallback fabricated earth-fault
            # current that the real installation cannot deliver. An
            # installation with an effectively earthed neutral (e.g. an
            # earthed-star coupling winding) can opt in by setting the
            # `grounding` prop to an earthed value; Z0 then uses the x0 prop
            # (machine base) if given, else the positive-sequence impedance,
            # plus 3·Zn. DELIBERATE BEHAVIOUR CHANGE (2026-07 verification):
            # SLG results on PV/BESS/wind-fed buses previously reported
            # phantom current.
            grounding = str(comp.props.get("grounding", "ungrounded")).lower()
            if grounding in _UNGROUNDED_VALUES:
                return
            zn = _machine_neutral_z(comp, v_kv, base_mva)
            if zn is None:
                return
            if comp.type == "solar_pv":
                z_src = _solar_pv_impedance(comp, base_mva, c)
                label = "Solar PV"
            elif comp.type == "battery":
                z_src = _battery_impedance(comp, base_mva, c)
                label = "BESS"
            else:
                z_src = _wind_turbine_impedance(comp, base_mva, c)
                label = "Wind Turbine"
            x0_val = float(comp.props.get("x0", 0))
            if x0_val > 0:
                rated = {
                    "solar_pv": comp.props.get("rated_kw", 100) * comp.props.get("num_inverters", 1) / 1000,
                    "battery": comp.props.get("rated_kva", 100) / 1000,
                    "wind_turbine": comp.props.get("rated_mva", 2.0) * comp.props.get("num_turbines", 1),
                }[comp.type]
                if rated > 1e-9:
                    x0_pu = x0_val * base_mva / rated
                    z_src = complex(x0_pu / 10, x0_pu)
            z0_src = z_src + 3 * zn
            z_total = z0_path + s * z0_src
            # [PS-R2-2] Disclose the Z0 = Z1 screening default on the detail
            # string so an opted-in earthed inverter without an x0 prop is
            # visibly an assumption, not a datasheet value.
            _z0_note = ", earthed" if x0_val > 0 else ", earthed, Z0=Z1 default — set x0"
            desc = " → ".join(trail + [f"{label} '{_comp_name(comp)}' (Z0_src={abs(z0_src):.4f}{_z0_note})"])
            _add(z_total, desc, comp, not series, path_visited)
            return

        if comp.type == "transformer":
            z_xfmr = _transformer_z0_impedance(comp, base_mva)  # [PS-8c]
            z_gnd, far_side = _transformer_zero_seq(comp, base_mva, entry_port)
            vg = comp.props.get("vector_group", "Dyn11")
            name = _comp_name(comp)
            if z_gnd is None:
                return  # No zero-sequence path through this transformer
            # Winding and neutral impedances are on the unit's rated
            # voltages — refer them through the rated ratio.
            u_near, u_far = _transformer_rated_step(comp, v_kv)
            z0_element = (z_xfmr + z_gnd) * _zone_scale(u_near, rho, _v_start)
            es_lv = str(comp.props.get("earthing_system", "") or "").upper()
            es_tag = f", {es_lv}" if es_lv == 'TT' and comp.props.get("voltage_lv_kv", 11) <= 1.0 else ""
            xfmr_label = f"Xfmr '{name}' ({vg}{es_tag}, Z0={abs(z0_element):.4f})"
            if far_side == 'delta':
                # Delta/zigzag on far side provides Z0 circulation —
                # transformer itself is a Z0 source (e.g. Dyn11 from yn side).
                z_total = z0_path + z0_element
                _zig = _bus_side_is_zigzag(comp, entry_port)
                desc = " → ".join(trail + [xfmr_label + (" [earthed zigzag provides Z0]" if _zig
                                                          else " [Δ provides Z0 return]")])
                _add(z_total, desc, comp, not series and es_tag == "", path_visited)
            elif far_side == 'magnetizing':
                # Single-earthed star-star (one neutral earthed, the other
                # floating, no delta): the far winding cannot pass I0, so the
                # earthed neutral is a LOCAL earth-fault source limited by the
                # transformer's zero-sequence magnetising reactance Z0m (core
                # dependent — folded into z_gnd). Three-limb cores give a
                # finite Z0m (tank phantom-delta); five-limb/shell/bank cores
                # approach open-circuit and are reported as blocked instead.
                z_total = z0_path + z0_element
                desc = " → ".join(trail + [xfmr_label + " [single-earthed: Z0 via core magnetising path]"])
                _add(z_total, desc, comp, not series and es_tag == "", path_visited)
            elif far_side == 'grounded':
                # Grounded star on far side — Z0 passes through,
                # continue walking to find source (e.g. YNyn0).
                # [PS-8b] Forward the far-end entry port exactly as the cable
                # branch and the nodal walk0 do — a transformer met right
                # after the pass-through previously received entry_port=None
                # and fell into the "port unknown" fallback, which can
                # classify a Dyn unit as a Z0 source from its delta side.
                new_trail = trail + [xfmr_label + " [YN pass-through]"]
                v_far = _transformer_far_voltage(comp, v_kv)
                for neighbor_id, local_port, remote_port in adjacency.get(comp_id, []):
                    if neighbor_id != bus_id or comp_id == bus_id:
                        walk(neighbor_id, z0_path + z0_element, new_trail, remote_port, path_visited, v_far,
                             rho * u_near / u_far, True)
            # else far_side == 'blocked': ungrounded star, no Z0 path
            return

        if comp.type == "autotransformer":
            # Autotransformer: the series + common winding form a metallic
            # connection, so zero-sequence passes HV↔LV (unlike a two-winding
            # transformer, which needs a grounded-star/delta path). Screening
            # model — Z0 ≈ the positive-sequence impedance, continue through
            # it with the winding voltage transformation.
            u_near, u_far = _transformer_rated_step(comp, v_kv)
            z0_element = _transformer_impedance(comp, base_mva) * _zone_scale(u_near, rho, _v_start)
            v_far = _transformer_far_voltage(comp, v_kv)
            new_trail = trail + [f"AutoXfmr '{_comp_name(comp)}' (Z0≈{abs(z0_element):.4f})"]
            for neighbor_id, _lp, _ in adjacency.get(comp_id, []):
                if neighbor_id != bus_id or comp_id == bus_id:
                    walk(neighbor_id, z0_path + z0_element, new_trail, None, path_visited, v_far,
                         rho * u_near / u_far, True)
            return

        if comp.type == "cable":
            # [EE-12] per-unit base from the bus-inferred voltage zone,
            # not the cable's own voltage_kv prop
            z_cable = _cable_z0(comp, base_mva, v_kv, freq_hz) * s
            new_trail = trail + [f"Cable '{_comp_name(comp)}' (Z0={abs(z_cable):.4f})"]
            # Forward the far-end port (the port by which the neighbor is
            # entered) exactly as the transparent-element branch does — a
            # transformer reached through a cable must still know which
            # winding faces the fault, otherwise it falls into the
            # "port unknown" fallback and a Dyn unit behind a cable becomes
            # a phantom Z0 source as seen from its delta side.
            for neighbor_id, _, remote_port in adjacency.get(comp_id, []):
                walk(neighbor_id, z0_path + z_cable, new_trail, remote_port, path_visited, v_kv, rho, True)
            return

        if comp.type in ("cb", "switch"):
            state = comp.props.get("state", "closed")
            if state == "open":
                return
        # Transparent elements (CB, fuse, bus, etc.)
        v_next = v_kv
        if comp.type == "bus":
            v_next = float(comp.props.get("voltage_kv", v_kv) or v_kv)
        for neighbor_id, _, remote_port in adjacency.get(comp_id, []):
            if neighbor_id != bus_id or comp_id == bus_id:
                walk(neighbor_id, z0_path, trail, remote_port, path_visited, v_next, rho, series)

    _bus_comp = components.get(bus_id)
    _v_start = float(_bus_comp.props.get("voltage_kv", 0.4 if _bus_comp.type == "distribution_board" else 11) or 11) if _bus_comp else 11.0
    for neighbor_id, _, remote_port in adjacency.get(bus_id, []):
        walk(neighbor_id, complex(0, 0), [], remote_port, frozenset({bus_id}), _v_start)

    if len(z0_sources) >= MAX_FAULT_PATHS or expansions[0] >= MAX_FAULT_EXPANSIONS:
        print(f"[fault] Warning: zero-sequence path enumeration truncated for bus "
              f"{bus_id} ({len(z0_sources)} paths, {expansions[0]} expansions)")
        if meta_out is not None:
            meta_out.append({"truncated": True})

    return z0_sources


def _bus_side_is_zigzag(comp, entry_port):
    """True when the winding a zero-sequence walk enters is a zigzag (label only)."""
    vg = str(comp.props.get("vector_group", "Dyn11"))
    lv_part = re.sub(r'^[A-Z]+', '', vg)
    step_up = comp.props.get("winding_config") == "step_up"
    if entry_port == "primary":
        side = "lv" if step_up else "hv"
    elif entry_port == "secondary":
        side = "hv" if step_up else "lv"
    else:
        return False
    return (vg[:1].upper() == "Z") if side == "hv" else lv_part[:1].lower() == "z"


def _transformer_zero_seq(comp, base_mva, entry_port=None):
    """Compute zero-sequence grounding impedance contribution.

    Returns (z_gnd, far_side) tuple:
      - z_gnd: grounding impedance in per-unit, or None if Z0 is blocked.
      - far_side: 'delta' if the far winding provides Z0 circulation
        (transformer is itself a Z0 source), 'grounded' if Z0 can pass
        through to the far-side network, or 'blocked' if the far side
        has no Z0 path (ungrounded star).

    The entry_port parameter indicates which transformer port faces the
    fault bus ('primary' = top port, 'secondary' = bottom port).
    For step-down transformers: primary=HV, secondary=LV.
    For step-up transformers: primary=LV, secondary=HV.
    """
    vg = comp.props.get("vector_group", "Dyn11")
    is_step_up = comp.props.get("winding_config") == "step_up"

    # Parse vector group — strip uppercase HV designation to find LV part
    # HV winding: leading uppercase letters (D, Y, YN, Z, ZN)
    lv_part = re.sub(r'^[A-Z]+', '', vg)  # e.g. "Dyn11" → "yn11", "YNyn0" → "yn0"

    hv_delta = vg[0].upper() == 'D'
    lv_delta = lv_part.lower().startswith("d")

    # The vector-group 'n' letter gives only the LEGACY grounded interpretation.
    _vg_hv_grounded = vg.upper().startswith("YN") or vg.upper().startswith("ZN")
    _vg_lv_grounded = lv_part.lower().startswith("yn") or lv_part.lower().startswith("zn")

    # The grounding_* prop is AUTHORITATIVE for a star winding: whether its
    # neutral is earthed is what decides if it can carry/pass zero-sequence
    # current, not the vector-group letters. A YNyn0 with one neutral left
    # ungrounded (and no delta) is a single-earthed star-star — it cannot pass
    # I0 through the floating winding. A delta/zigzag winding circulates I0
    # internally regardless of earthing, so it is never a grounded-star path.
    # When the prop is absent (legacy projects that set only the vector group)
    # we fall back to the vector-group letter so existing studies are unchanged.
    def _star_grounded(prop_key, vg_grounded):
        val = comp.props.get(prop_key, None)
        if val is None:
            return vg_grounded
        return str(val).lower() not in ("ungrounded", "isolated", "none", "unearthed")

    # [CR-F03] An EARTHED zigzag winding passes zero-sequence current to
    # earth through its own low leakage (the two half-windings on a limb
    # cancel the zero-sequence flux), so it is a zero-sequence source at its
    # own terminals. It cannot balance zero-sequence ampere-turns from the
    # OTHER winding, so as the far side it behaves like an unearthed star.
    hv_zig = vg[0].upper() == 'Z'
    lv_zig = len(lv_part) > 0 and lv_part[0].lower() == 'z'
    hv_grounded = (not hv_delta) and _star_grounded("grounding_hv", _vg_hv_grounded)
    lv_grounded = (not lv_delta) and _star_grounded("grounding_lv", _vg_lv_grounded)

    # [CR-F15] Earthing impedance: the grounding prop when present, else the
    # vector-group letter (solid when it says 'n') — the same fallback the
    # earthed test above uses, so a legacy YNd1 is a zero-sequence source.
    def _cfg(key, grounded):
        val = comp.props.get(key, None)
        if val is None:
            return "solidly_grounded" if grounded else "ungrounded"
        return val
    grounding_hv = _cfg("grounding_hv", hv_grounded)
    grounding_lv = _cfg("grounding_lv", lv_grounded)

    # Map port to winding side, accounting for step-up inversion
    # step_down (default): primary(top)=HV, secondary(bottom)=LV
    # step_up: primary(top)=LV, secondary(bottom)=HV
    if entry_port == 'primary':
        bus_side = 'lv' if is_step_up else 'hv'
    elif entry_port == 'secondary':
        bus_side = 'hv' if is_step_up else 'lv'
    else:
        bus_side = None  # Unknown — check both

    bus_side_zig = False
    if bus_side == 'hv':
        bus_side_delta = hv_delta
        bus_side_zig = hv_zig
        bus_side_grounded = hv_grounded
        far_delta_or_zigzag = lv_delta
        far_grounded = lv_grounded and not lv_zig
    elif bus_side == 'lv':
        bus_side_delta = lv_delta
        bus_side_zig = lv_zig
        bus_side_grounded = lv_grounded
        far_delta_or_zigzag = hv_delta
        far_grounded = hv_grounded and not hv_zig
    else:
        # Port unknown — fall back to checking both sides
        bus_side_delta = False
        bus_side_grounded = hv_grounded or lv_grounded
        far_delta_or_zigzag = hv_delta or lv_delta
        far_grounded = (hv_grounded and not hv_zig) or (lv_grounded and not lv_zig)

    # A delta winding on the bus side presents infinite zero-sequence
    # impedance to the fault bus — zero-sequence current cannot enter.
    if bus_side_delta:
        return None, 'blocked'

    # The bus-side winding must be grounded star for Z0 to flow
    if not bus_side_grounded:
        return None, 'blocked'  # Ungrounded star — no zero-sequence path

    # Determine far-side behaviour:
    # - Delta/zigzag: provides zero-sequence circulation — transformer
    #   is itself a Z0 source.  Walk stops here.
    # - Grounded star: Z0 passes through — walk continues to far side.
    # - Ungrounded star + no delta (single-earthed star-star): the far
    #   winding cannot pass I0, but the earthed bus-side neutral is still a
    #   LOCAL earth-fault source limited by the core zero-sequence magnetising
    #   reactance Z0m — finite on a three-limb core, ≈ open on five-limb/
    #   shell/bank (then blocked).
    z0m = None
    if bus_side_zig:
        far_side = 'delta'    # [CR-F03] earthed zigzag: source at its own terminals
    elif far_delta_or_zigzag:
        far_side = 'delta'
    elif far_grounded:
        far_side = 'grounded'
    else:
        z0m = _zero_seq_magnetizing(comp, base_mva)
        far_side = 'magnetizing' if z0m is not None else 'blocked'

    # Compute grounding impedance from the user-specified grounding config.
    # The grounding prop is authoritative — if the user sets "ungrounded",
    # Z0 is blocked even when the vector group says YN/yn.
    v_hv = comp.props.get("voltage_hv_kv", 33)
    v_lv = comp.props.get("voltage_lv_kv", 11)
    z_base_hv = (v_hv ** 2) / base_mva
    z_base_lv = (v_lv ** 2) / base_mva

    def _get_grounding(side):
        """Get grounding impedance for a winding side."""
        grounding_cfg = grounding_hv if side == 'hv' else grounding_lv
        z_b = z_base_hv if side == 'hv' else z_base_lv
        return _grounding_impedance(grounding_cfg, comp, side, z_b)

    if bus_side:
        z_gnd = _get_grounding(bus_side)
        # [PS-8a] YNyn pass-through: both neutrals carry the same I0 loop, so
        # the FAR-side neutral impedance is in series in the zero-sequence
        # through path too. Previously only the bus-side 3Zn was added —
        # optimistic Ik1 for impedance-earthed YNyn banks. Solidly earthed
        # far neutrals contribute 0 here, so legacy solid-solid results are
        # unchanged.
        if far_side == 'grounded' and z_gnd is not None:
            far_name = 'lv' if bus_side == 'hv' else 'hv'
            z_far = _get_grounding(far_name)
            if z_far is not None:
                z_gnd = z_gnd + z_far
    elif lv_grounded:
        z_gnd = _get_grounding('lv')
    elif hv_grounded:
        z_gnd = _get_grounding('hv')
    else:
        z_gnd = None

    if z_gnd is None:
        return None, 'blocked'

    # LV earthing-system arrangement (IEC 60364-1 §312.2 / SANS 10142-1).
    # Only meaningful for an LV winding (≤1 kV) facing the fault — the system
    # earthing (TN/TT/IT) is defined on the LV side of the source. MV/HV faults
    # and legacy projects without the field are unaffected (es == '').
    es = str(comp.props.get("earthing_system", "") or "").upper()
    lv_faces_fault = (bus_side == 'lv') or (bus_side is None and lv_grounded)
    if es and lv_faces_fault and v_lv <= 1.0:
        if es == 'IT':
            # Source unearthed / high-impedance: no zero-sequence return for the
            # first earth fault, so Ik1 ≈ 0 (insulation-monitoring territory).
            return None, 'blocked'
        if es == 'TT':
            # The fault current returns through soil, not a metallic PE. Add the
            # source (R_B) and installation (R_A) earth-electrode resistances.
            # An earth-return resistance appears as 3·Z_E in the zero-sequence
            # network — the ×3 below supplies that factor, so add R_A+R_B here.
            r_b = float(comp.props.get("earth_electrode_r_source", 0) or 0)
            r_a = float(comp.props.get("earth_electrode_r_installation", 0) or 0)
            z_gnd = z_gnd + complex((r_a + r_b) / z_base_lv, 0)

    # 3*Zn appears in the zero-sequence circuit
    z0_seq = z_gnd * 3
    # Single-earthed star-star: add the core zero-sequence magnetising branch
    # (Z0m is already a zero-sequence impedance — no ×3), so the earthed
    # neutral sources a finite, limited earth-fault current instead of zero.
    if far_side == 'magnetizing' and z0m is not None:
        z0_seq = z0_seq + z0m
    return z0_seq, far_side


def _transformer_z0_impedance(comp, base_mva):
    """[PS-8c] Transformer zero-sequence series impedance Z0T.

    Z0T = z0_z1_ratio × Z1T when the ``z0_z1_ratio`` prop is set (e.g. the
    datasheet X0/X1 — a typical Dyn three-limb core-type unit measures
    Z0T ≈ 0.85·Z1T; five-limb/shell/bank ≈ 1.0). Absent prop → Z0T = Z1T,
    the legacy screening convention, so existing studies are unchanged.
    """
    z1 = _transformer_impedance(comp, base_mva)
    ratio = float(comp.props.get("z0_z1_ratio", 0) or 0)
    return z1 * ratio if ratio > 0 else z1


def _zero_seq_magnetizing(comp, base_mva):
    """Zero-sequence magnetising impedance of a single-earthed star-star
    transformer (one neutral earthed, the other floating, no delta), in
    per-unit on the study base — or None if the core presents an effectively
    open zero-sequence path.

    A three-limb core forces the (in-phase) zero-sequence flux out through the
    tank and air — a lossy "phantom delta" — giving a finite Z0m (~0.3–1.0 pu
    on the unit base) that lets the earthed neutral drive a limited earth-fault
    current. Five-limb, shell and single-phase-bank cores have an iron return
    path, so Z0m approaches open circuit and the earthed neutral sources
    negligible earth-fault current (returned as None → blocked). An explicit
    ``z0m_pu`` prop (e.g. the datasheet open-circuit zero-sequence impedance)
    overrides the core-type default for any construction.
    """
    override = comp.props.get("z0m_pu", None)
    core = str(comp.props.get("core_construction", "three_limb")).lower().replace("-", "_")
    if override not in (None, "", 0, 0.0):
        z0m_own = float(override)
    elif core in ("three_limb", "3_limb"):
        z0m_own = 0.6  # representative tank-return value; override with datasheet X0
    else:
        return None  # five-limb / shell / single-phase bank ≈ open circuit
    if z0m_own <= 0:
        return None
    # per-unit on the unit MVA base → study base
    rated_mva = float(comp.props.get("rated_mva", 1.0) or 1.0)
    z0m_study = z0m_own * base_mva / max(rated_mva, 1e-9)
    # [PS-R2-3] The magnetising branch's X/R is set by tank/air return-path
    # losses, not the winding resistance, and generally exceeds the leakage
    # X/R. A dedicated `z0m_x_r_ratio` prop takes precedence; falling back to
    # the leakage `x_r_ratio` keeps legacy studies byte-identical (numeric
    # effect on |Z0m| is < 1% either way — the tank loss itself is the
    # dominant uncertainty).
    xr = float(comp.props.get("z0m_x_r_ratio", 0) or 0) \
        or float(comp.props.get("x_r_ratio", 10) or 10)
    x = z0m_study
    r = x / xr if xr > 0 else 0.0
    return complex(r, x)


def _grounding_impedance(grounding_type, comp, side, z_base):
    """Convert grounding configuration to per-unit impedance.

    Returns None for ungrounded (no zero-sequence path).
    """
    if grounding_type == "ungrounded":
        return None
    if grounding_type == "solidly_grounded":
        return complex(0, 0)

    r_key = f"grounding_{side}_resistance"
    x_key = f"grounding_{side}_reactance"

    if grounding_type in ("low_resistance", "high_resistance"):
        r_ohm = comp.props.get(r_key, 0)
        return complex(r_ohm / z_base, 0)
    if grounding_type == "reactance_grounded":
        x_ohm = comp.props.get(x_key, 0)
        return complex(0, x_ohm / z_base)

    return complex(0, 0)


def _parallel_impedances(impedances):
    """Parallel combination of complex impedances."""
    if len(impedances) == 0:
        return complex(1e10, 0)
    if len(impedances) == 1:
        return impedances[0]
    y_total = sum(1 / z for z in impedances if abs(z) > 1e-15)
    if abs(y_total) < 1e-15:
        return complex(1e10, 0)
    return 1 / y_total


# ─── [PS-1] Nodal (Zbus) sequence networks for meshed topologies ─────────────
#
# Paralleling per-path impedance totals is exact ONLY when parallel paths share
# no element. On ring / parallel-feeder / bus-coupler networks the shared
# upstream impedance is duplicated into each path and then halved by the
# parallel combination, overstating fault currents (measured +58 % on two
# parallel feeders from one utility). When _paths_are_meshed() detects sharing,
# the headline Thevenin impedances (Z1, Z2, Z0) are instead taken from the bus
# impedance matrix Z_kk of a nodally-built network. Radial networks never
# enter this code path, keeping legacy results byte-identical.


def _build_bus_network(net_buses, components, adjacency, base_mva, c, freq_hz=50.0):
    """Build bus-level sequence networks: series branches between bus-like
    nodes and source shunts at each node, for the positive/negative and zero
    sequence. Source shunts INCLUDE the series impedance accumulated between
    the bus and the source (a generator behind a cable keeps its cable).

    Returns a dict with bus ids, branch lists and per-bus shunt lists.
    """
    bus_ids = [b.id for b in net_buses]
    bus_set = set(bus_ids)
    # Branches are (from_bus, to_bus, z, k): z on the from-bus side, and an
    # ideal off-nominal ratio k (1 pu at to-bus = k pu on the from side) for a
    # transformer whose rated ratio differs from its buses' — see _branch_ratio.
    branches1 = []                      # (from_bus, to_bus, z1, k) — z2 identical for static elements
    shunts12 = {bid: [] for bid in bus_ids}  # (z1_total, z2_total, source_id, source_type)
    branches0 = []                      # (from_bus, to_bus, z0, k)
    shunts0 = {bid: [] for bid in bus_ids}   # z0_total

    chains1 = []        # [CR-F09] (from_bus, to_bus, z, k, ((elem_id, rho), …)) — both directions
    shunt_elems = {bid: [] for bid in bus_ids}   # aligned with shunts12: ((elem_id, rho), …)

    def _shunt(bus_id, z1, z2, sid, st, elems):
        shunts12[bus_id].append((z1, z2, sid, st))
        shunt_elems[bus_id].append(elems)

    def walk1(comp_id, z_path, visited, from_bus_id, v_kv, v_ref, rho=1.0, entry_port=None, elems=()):
        if comp_id in visited:
            return
        visited.add(comp_id)
        comp = components.get(comp_id)
        if not comp:
            return
        s = _zone_scale(v_kv, rho, v_ref)   # this zone → reference bus, rated ratios

        conv = _converter_action(comp, entry_port, base_mva, c)   # [F5]
        if conv == "block":
            return
        if isinstance(conv, dict):
            st = "motor_induction" if conv["is_motor"] else conv["source_type"]
            _shunt(from_bus_id, z_path + s * conv["z"], z_path + s * conv["z"], comp_id, st, elems + ((comp_id, rho),))
            return

        if comp_id in bus_set:
            if comp_id != from_bus_id:
                z = z_path if abs(z_path) > 1e-15 else complex(1e-6, 1e-6)
                k_ratio = _branch_ratio(_bus_kv(comp), rho, v_ref)
                branches1.append((from_bus_id, comp_id, z, k_ratio))
                chains1.append((from_bus_id, comp_id, z, k_ratio, elems))
            return

        t = comp.type
        if t == "utility":
            z_src = _utility_impedance(comp, base_mva, c)
            _shunt(from_bus_id, z_path + s * z_src, z_path + s * _source_z2(comp, z_src, base_mva), comp_id, t, elems + ((comp_id, rho),))
            return
        if t == "generator":
            z_src = _generator_impedance(comp, base_mva, v_kv)
            _shunt(from_bus_id, z_path + s * z_src, z_path + s * _source_z2(comp, z_src, base_mva), comp_id, t, elems + ((comp_id, rho),))
            return
        if t == "motor_induction":
            z_src = _motor_induction_impedance(comp, base_mva, v_kv)
            _shunt(from_bus_id, z_path + s * z_src, z_path + s * _source_z2(comp, z_src, base_mva), comp_id, t, elems + ((comp_id, rho),))
            return
        if t == "motor_synchronous":
            z_src = _motor_synchronous_impedance(comp, base_mva, v_kv)
            _shunt(from_bus_id, z_path + s * z_src, z_path + s * _source_z2(comp, z_src, base_mva), comp_id, t, elems + ((comp_id, rho),))
            return
        if t == "solar_pv":
            z_src = _solar_pv_impedance(comp, base_mva, c)
            _shunt(from_bus_id, z_path + s * z_src, z_path + s * z_src, comp_id, t, elems + ((comp_id, rho),))
            return
        if t == "battery":
            z_src = _battery_impedance(comp, base_mva, c)
            _shunt(from_bus_id, z_path + s * z_src, z_path + s * z_src, comp_id, t, elems + ((comp_id, rho),))
            return
        if t == "wind_turbine":
            z_src = _wind_turbine_impedance(comp, base_mva, c)
            _shunt(from_bus_id, z_path + s * z_src, z_path + s * z_src, comp_id, t, elems + ((comp_id, rho),))
            return
        if t == "static_load":
            z_src, _mva = _static_load_motor_impedance(comp, base_mva)
            if z_src is not None:
                # motor-equivalent fraction — classified as a motor infeed
                _shunt(from_bus_id, z_path + s * z_src, z_path + s * z_src, comp_id, "motor_induction", elems + ((comp_id, rho),))
            return

        z_element = complex(0, 0)
        v_next = v_kv
        rho_next = rho
        if t in ("transformer", "autotransformer"):
            u_near, u_far = _transformer_rated_step(comp, v_kv)
            z_element = _transformer_impedance(comp, base_mva) * _zone_scale(u_near, rho, v_ref)
            v_next = _transformer_far_voltage(comp, v_kv)
            rho_next = rho * u_near / u_far
        elif t == "cable":
            z_element = _cable_impedance(comp, base_mva, v_kv) * s
        elif t in ("cb", "switch"):
            if comp.props.get("state", "closed") == "open":
                return
        for neighbor_id, _, remote_port in adjacency.get(comp_id, []):
            walk1(neighbor_id, z_path + z_element, visited, from_bus_id, v_next, v_ref, rho_next,
                  remote_port, elems + ((comp_id, rho_next),))

    def walk0(comp_id, z0_path, visited, from_bus_id, entry_port, v_kv, v_ref, rho=1.0):
        if comp_id in visited:
            return
        visited.add(comp_id)
        comp = components.get(comp_id)
        if not comp:
            return
        s = _zone_scale(v_kv, rho, v_ref)   # this zone → reference bus, rated ratios

        if _converter_action(comp, entry_port, base_mva) is not None:
            return  # [F5] no zero-sequence path through / from a converter

        if comp_id in bus_set:
            if comp_id != from_bus_id:
                z = z0_path if abs(z0_path) > 1e-15 else complex(1e-6, 1e-6)
                branches0.append((from_bus_id, comp_id, z,
                                  _branch_ratio(_bus_kv(comp), rho, v_ref)))
            return

        t = comp.type
        if t == "utility":
            z0_src = _utility_z0(comp, base_mva, c, v_kv)
            if z0_src is None:
                return
            shunts0[from_bus_id].append(z0_path + s * z0_src)
            return
        if t == "generator":
            zn = _machine_neutral_z(comp, v_kv, base_mva)
            if zn is None:
                return
            z_src = _generator_impedance(comp, base_mva, v_kv)
            x0_val = float(comp.props.get("x0", 0))
            if x0_val > 0:
                xr = comp.props.get("x_r_ratio", 40)
                z_src = complex(x0_val / xr, x0_val) * _machine_scale(comp, z_src)   # [CR-F16]
            else:
                z_src = GEN_Z0_Z1_DEFAULT * z_src   # [MG4] same as the path walker
            shunts0[from_bus_id].append(z0_path + s * (z_src + 3 * zn))
            return
        if t in ("solar_pv", "battery", "wind_turbine"):
            # [PS-2] blocked unless explicitly earthed (see the path walker)
            grounding = str(comp.props.get("grounding", "ungrounded")).lower()
            if grounding in _UNGROUNDED_VALUES:
                return
            zn = _machine_neutral_z(comp, v_kv, base_mva)
            if zn is None:
                return
            if t == "solar_pv":
                z_src = _solar_pv_impedance(comp, base_mva, c)
            elif t == "battery":
                z_src = _battery_impedance(comp, base_mva, c)
            else:
                z_src = _wind_turbine_impedance(comp, base_mva, c)
            # [R3-2] Honor the x0 prop exactly as the path walker does —
            # previously the nodal builder ignored it, so radial and meshed
            # SLG answers diverged for the identical earthed inverter.
            x0_val = float(comp.props.get("x0", 0))
            if x0_val > 0:
                rated = {
                    "solar_pv": comp.props.get("rated_kw", 100) * comp.props.get("num_inverters", 1) / 1000,
                    "battery": comp.props.get("rated_kva", 100) / 1000,
                    "wind_turbine": comp.props.get("rated_mva", 2.0) * comp.props.get("num_turbines", 1),
                }[t]
                if rated > 1e-9:
                    x0_pu = x0_val * base_mva / rated
                    z_src = complex(x0_pu / 10, x0_pu)
            shunts0[from_bus_id].append(z0_path + s * (z_src + 3 * zn))
            return
        if t == "transformer":
            z_gnd, far_side = _transformer_zero_seq(comp, base_mva, entry_port)
            if z_gnd is None:
                return
            u_near, u_far = _transformer_rated_step(comp, v_kv)
            z0_element = ((_transformer_z0_impedance(comp, base_mva) + z_gnd)  # [PS-8c]
                          * _zone_scale(u_near, rho, v_ref))
            if far_side in ("delta", "magnetizing"):
                shunts0[from_bus_id].append(z0_path + z0_element)
                return
            # 'grounded' — Z0 passes through to the far-side network
            v_far = _transformer_far_voltage(comp, v_kv)
            for neighbor_id, _, remote_port in adjacency.get(comp_id, []):
                walk0(neighbor_id, z0_path + z0_element, visited, from_bus_id, remote_port, v_far,
                      v_ref, rho * u_near / u_far)
            return
        if t == "autotransformer":
            u_near, u_far = _transformer_rated_step(comp, v_kv)
            z0_element = _transformer_impedance(comp, base_mva) * _zone_scale(u_near, rho, v_ref)
            v_far = _transformer_far_voltage(comp, v_kv)
            for neighbor_id, _, remote_port in adjacency.get(comp_id, []):
                walk0(neighbor_id, z0_path + z0_element, visited, from_bus_id, remote_port, v_far,
                      v_ref, rho * u_near / u_far)
            return
        if t == "cable":
            z_cable = _cable_z0(comp, base_mva, v_kv, freq_hz) * s
            for neighbor_id, _, remote_port in adjacency.get(comp_id, []):
                walk0(neighbor_id, z0_path + z_cable, visited, from_bus_id, remote_port, v_kv, v_ref, rho)
            return
        if t in ("cb", "switch"):
            if comp.props.get("state", "closed") == "open":
                return
        # Transparent element (closed CB/switch, fuse, CT/PT, …)
        for neighbor_id, _, remote_port in adjacency.get(comp_id, []):
            walk0(neighbor_id, z0_path, visited, from_bus_id, remote_port, v_kv, v_ref, rho)

    for b in net_buses:
        v_start = float(b.props.get("voltage_kv", 0.4 if b.type == "distribution_board" else 11) or 11)
        for neighbor_id, _, remote_port in adjacency.get(b.id, []):
            walk1(neighbor_id, complex(0, 0), {b.id}, b.id, v_start, v_start, 1.0, remote_port)
            walk0(neighbor_id, complex(0, 0), {b.id}, b.id, remote_port, v_start, v_start)
        # A distribution board's own rotating load fraction is a shunt at the
        # node itself (the path walker models it the same way).
        if b.type == "distribution_board":
            z_src, _mva = _static_load_motor_impedance(b, base_mva)
            if z_src is not None:
                shunts12[b.id].append((z_src, z_src, b.id, "motor_induction"))
                shunt_elems[b.id].append(((b.id, 1.0),))

    def _dedupe(branch_list):
        # Each physical chain is discovered once from each endpoint — keep the
        # lower-ordered discovery, preserving genuinely parallel branches. A
        # branch kept from its far end is re-expressed from the near end:
        # the impedance moves across the ideal ratio (z/k²) and k inverts.
        unique, kept_pairs = [], set()
        for bi, bj, z, k in branch_list:
            if bi < bj:
                unique.append((bi, bj, z, k))
                kept_pairs.add((bi, bj))
        for bi, bj, z, k in branch_list:
            if bi > bj and (bj, bi) not in kept_pairs:
                unique.append((bj, bi, z / (k * k), 1.0 / k) if k != 1.0 else (bj, bi, z, 1.0))
        return unique

    return {
        "bus_ids": bus_ids,
        "chains1": chains1,
        "shunt_elems": shunt_elems,
        "branches1": _dedupe(branches1),
        "shunts12": shunts12,
        "branches0": _dedupe(branches0),
        "shunts0": shunts0,
    }


def _nodal_zbus_multi(bus_ids, branches, shunts, node_ids):
    """Full Zbus submatrix for an arbitrary set of nodes, restricted to the
    connected component of ``node_ids[0]`` (the anchor). Generalizes the
    single-diagonal-entry ``_nodal_thevenin`` below to also return TRANSFER
    impedances between nodes — needed by the simultaneous series+shunt fault
    engine to couple a series-fault break point to a shunt fault elsewhere in
    the same sub-network (Anderson-style two-port compensation network).

    Returns a dict-of-dicts ``{node_id: {node_id: Z_pu}}`` covering exactly
    ``node_ids`` (reciprocal network: ``Z[a][b] == Z[b][a]``), or None if any
    requested node is unreachable from the anchor, the component has no
    source, or the solve fails.
    """
    if not node_ids:
        return None
    anchor = node_ids[0]
    if anchor not in set(bus_ids):
        return None
    # Connected component of the anchor bus over the branch graph
    adj = {}
    for bi, bj, *_rest in branches:
        adj.setdefault(bi, set()).add(bj)
        adj.setdefault(bj, set()).add(bi)
    comp_nodes, frontier = {anchor}, [anchor]
    while frontier:
        nxt = frontier.pop()
        for nb in adj.get(nxt, ()):
            if nb not in comp_nodes:
                comp_nodes.add(nb)
                frontier.append(nb)
    if any(nid not in comp_nodes for nid in node_ids):
        return None  # a requested node isn't reachable from the anchor
    nodes = [bid for bid in bus_ids if bid in comp_nodes]
    if not any(shunts.get(n) for n in nodes):
        return None  # no source reachable — no fault current path
    idx = {bid: i for i, bid in enumerate(nodes)}
    n = len(nodes)
    ybus = np.zeros((n, n), dtype=complex)
    for bi, bj, z, *rest in branches:
        if bi not in idx or bj not in idx or bi == bj:
            continue
        k = rest[0] if rest else 1.0   # off-nominal ratio (see _build_bus_network)
        if abs(z) < 1e-15:
            z = complex(1e-6, 1e-6)
        y = 1.0 / z
        i, j = idx[bi], idx[bj]
        ybus[i, i] += y
        ybus[j, j] += y * k * k
        ybus[i, j] -= y * k
        ybus[j, i] -= y * k
    for bid in nodes:
        for z_src in shunts.get(bid, []):
            if abs(z_src) > 1e-15:
                ybus[idx[bid], idx[bid]] += 1.0 / z_src
    try:
        zbus = np.linalg.inv(ybus)
    except np.linalg.LinAlgError:
        return None
    result = {}
    for a in node_ids:
        row = {}
        for b in node_ids:
            z_ab = zbus[idx[a], idx[b]]
            if not np.isfinite(z_ab):
                return None
            row[b] = complex(z_ab)
        result[a] = row
    z_aa = result[anchor][anchor]
    if abs(z_aa) < 1e-15 or abs(z_aa) > 1e9:
        return None
    return result


def _nodal_fault_partials(net, faulted_id):
    """[CR-F08/F09] Exact positive-sequence partial currents for a three-phase
    fault at *faulted_id*, from the nodal network of ``_build_bus_network``,
    per unit of the driving voltage (multiply by c).

    Returns None when the solve fails, else a dict:
      ``i_f``       complex fault current;
      ``sources``   [(bus_id, z1_shunt, source_id, source_type, I_src)];
      ``elements``  {element_id: (|I|/|I_f|, rho, from_bus_id)} for every
                    element on a bus-to-bus chain or a source path — rho as in
                    _compute_branch_contributions (current referred through the
                    rated ratios crossed from that bus).
    """
    bus_ids, branches, shunts = net["bus_ids"], net["branches1"], net["shunts1"]
    if faulted_id not in set(bus_ids):
        return None
    adj = {}
    for bi, bj, *_r in branches:
        adj.setdefault(bi, set()).add(bj)
        adj.setdefault(bj, set()).add(bi)
    comp_nodes, frontier = {faulted_id}, [faulted_id]
    while frontier:
        u = frontier.pop()
        for v in adj.get(u, ()):
            if v not in comp_nodes:
                comp_nodes.add(v)
                frontier.append(v)
    nodes = [b for b in bus_ids if b in comp_nodes]
    if not any(shunts.get(b) for b in nodes):
        return None
    idx = {b: i for i, b in enumerate(nodes)}
    n = len(nodes)
    ybus = np.zeros((n, n), dtype=complex)

    def _z(z):
        return z if abs(z) >= 1e-15 else complex(1e-6, 1e-6)
    for bi, bj, z, *rest in branches:
        if bi not in idx or bj not in idx or bi == bj:
            continue
        k = rest[0] if rest else 1.0
        y = 1.0 / _z(z)
        i, j = idx[bi], idx[bj]
        ybus[i, i] += y
        ybus[j, j] += y * k * k
        ybus[i, j] -= y * k
        ybus[j, i] -= y * k
    for b in nodes:
        for zs in shunts.get(b, []):
            if abs(zs) > 1e-15:
                ybus[idx[b], idx[b]] += 1.0 / zs
    e = np.zeros(n, dtype=complex)
    e[idx[faulted_id]] = 1.0
    try:
        col = np.linalg.solve(ybus, e)
    except np.linalg.LinAlgError:
        return None
    z_kk = col[idx[faulted_id]]
    if not np.isfinite(z_kk) or abs(z_kk) < 1e-15:
        return None
    i_f = 1.0 / z_kk
    dv = {b: -col[idx[b]] * i_f for b in nodes}
    sources, elements = [], {}
    a_f = abs(i_f)

    def _put(eid, share, rho, from_bus):
        # A chain is recorded from both ends. Keep the reading taken from the
        # end NEARER the fault (the deeper voltage drop), so a transformer's
        # current is referred to its far (source) side as the path method does.
        old = elements.get(eid)
        if old is None or abs(dv[from_bus]) > abs(dv[old[2]]) + 1e-12:
            elements[eid] = (share, rho, from_bus)
    for b in nodes:
        for (z1, _z2, sid, st), elems in zip(net["shunts12"].get(b, []), net["shunt_elems"].get(b, [])):
            if abs(z1) <= 1e-15:
                continue
            i_s = -dv[b] / z1
            sources.append((b, z1, sid, st, i_s))
            for eid, rho in elems:
                _put(eid, abs(i_s) / a_f, rho, b)
    for fb, tb, z, k, elems in net["chains1"]:
        if fb not in idx or tb not in idx:
            continue
        i_br = (dv[fb] - k * dv[tb]) / _z(z)
        for eid, rho in elems:
            _put(eid, abs(i_br) / a_f, rho, fb)
    return {"i_f": i_f, "sources": sources, "elements": elements}


def _decay_factor(comp, source_type, i_pu, base_mva, t_min=0.1):
    """μ (generators) or μ·q (asynchronous machines) of one partial current
    i_pu (per unit on the study base) — IEC 60909-0 §9.1.1/§9.1.2, the same
    rules _compute_breaking_current applies per path. 1 for network feeders
    and converter-limited sources."""
    p = comp.props if comp is not None else {}
    if source_type in ("generator", "motor_synchronous"):
        s_r = (float(p.get("rated_mva", 10) or 10) if source_type == "generator"
               else float(p.get("rated_kva", 500) or 500) / 1000.0)
        return _mu_factor(i_pu * base_mva / s_r, t_min) if s_r > 1e-9 else 1.0
    if source_type == "motor_induction":
        rated_mw, pole_pairs = None, None
        if comp is not None and comp.type == "motor_induction":
            kw = float(p.get("rated_kw", 200) or 200)
            s_r = kw / (float(p.get("efficiency", 0.93) or 0.93) * float(p.get("power_factor", 0.85) or 0.85) * 1000)
            rated_mw, pole_pairs = kw / 1000.0, _motor_pole_pairs(comp)
        elif comp is not None and comp.type == "vfd":
            eff = float(p.get("efficiency", 0.96) or 0.96)
            s_r = float(p.get("rated_kw", 200) or 0) / 1000.0 / max(eff, 1e-3)
        elif comp is not None:
            _z, s_r = _static_load_motor_impedance(comp, base_mva)
        else:
            return 1.0
        if not s_r or s_r <= 1e-9:
            return 1.0
        r = i_pu * base_mva / s_r
        mu = _mu_factor(r, t_min)
        q = (_q_factor(rated_mw / pole_pairs, t_min, proxy=False) if (pole_pairs and rated_mw)
             else _q_factor(r, t_min))
        return mu * q
    if source_type == "wind_turbine":
        t_type = p.get("turbine_type", "type3_dfig")
        if t_type == "type4_frc":
            return 1.0
        s_r = float(p.get("rated_mva", 2.0) or 2.0) * float(p.get("num_turbines", 1) or 1)
        r = i_pu * base_mva / s_r
        mu = _mu_factor(r, t_min)
        return mu * _q_factor(r, t_min) if t_type in ("type1_scig", "type2_wrig") else mu
    return 1.0


def _nodal_thevenin(bus_ids, branches, shunts, faulted_id):
    """Thevenin impedance Z_kk at faulted_id from a nodal network solution.

    Restricts the solve to the connected component containing the faulted bus
    (isolated islands would make Ybus singular). Returns None when the faulted
    bus has no source in its component or the solve fails — callers fall back
    to the per-path result. Thin wrapper around ``_nodal_zbus_multi`` for the
    single-node case.
    """
    zbus = _nodal_zbus_multi(bus_ids, branches, shunts, [faulted_id])
    return zbus[faulted_id][faulted_id] if zbus is not None else None


def thevenin_z1_at_bus(project, bus_id, c=1.0, exclude_motor_paths=True,
                       exclude_source_ids=(), nameplate=False):
    """Positive-sequence Thevenin impedance at a bus (p.u. on the system base
    at the bus voltage zone), for voltage-dip / motor-starting studies.

    Radial topologies use the per-path parallel combination (exact); meshed
    topologies are solved nodally so shared upstream impedance is not
    double-counted ([PS-1]). Motor infeeds (including the motor-equivalent
    fraction of lumped loads) are excluded by default — they are loads, not
    sustaining sources, for a starting study. Returns None when no
    qualifying source feeds the bus.

    ``nameplate=True`` drops the IEC 60909 short-circuit correction factors
    (transformer K_T, generator K_G) so the impedance is the equipment's
    nameplate value — what a voltage-dip study wants.
    """
    token = _NAMEPLATE_IMPEDANCE.set(bool(nameplate))
    try:
        return _thevenin_z1_at_bus(project, bus_id, c, exclude_motor_paths,
                                   exclude_source_ids)
    finally:
        _NAMEPLATE_IMPEDANCE.reset(token)


def _thevenin_z1_at_bus(project, bus_id, c, exclude_motor_paths, exclude_source_ids):
    from .loadflow import insert_junction_buses
    project = insert_junction_buses(_expand_three_winding_fault(project))   # [F2], [CR-F01]
    components = {comp.id: comp for comp in project.components}
    adjacency = {}
    for w in project.wires:
        adjacency.setdefault(w.fromComponent, []).append(
            (w.toComponent, w.fromPort, w.toPort))
        adjacency.setdefault(w.toComponent, []).append(
            (w.fromComponent, w.toPort, w.fromPort))

    excluded = set(exclude_source_ids)

    def _path_ok(p):
        if p.get("source_id") in excluded:
            return False
        if exclude_motor_paths and (
                p.get("is_motor")
                or p.get("source_type") in ("motor_induction", "motor_synchronous")):
            return False
        return True

    _meta = {}
    paths = _collect_source_paths(bus_id, components, adjacency,
                                  project.baseMVA, c=c, meta=_meta)
    keep = [p for p in paths if _path_ok(p)]
    if not keep:
        return None
    z_paths = _parallel_impedances([p["z_total"] for p in keep])
    # [R3-3] A truncated enumeration may have dropped the path that would
    # have revealed sharing — treat it as meshed so the nodal solve (which
    # does not depend on path completeness) provides the answer.
    if not _meta.get("truncated") and not _paths_are_meshed(keep, components):
        return z_paths

    net_buses = [comp for comp in project.components
                 if comp.type in ("bus", "distribution_board")
                 and str(comp.props.get("system", "ac")).lower() != "dc"]
    net = _build_bus_network(net_buses, components, adjacency,
                             project.baseMVA, c, freq_hz=(project.frequency or 50))
    shunts = {}
    for bid, lst in net["shunts12"].items():
        shunts[bid] = [z1 for (z1, _z2, sid, st) in lst
                       if sid not in excluded
                       and not (exclude_motor_paths
                                and st in ("motor_induction", "motor_synchronous"))]
    z_kk = _nodal_thevenin(net["bus_ids"], net["branches1"], shunts, bus_id)
    return z_kk if z_kk is not None else z_paths


@drawn_coupling_scope
def thevenin_sequence_at_bus(project, bus_id, c=1.0, exclude_motor_paths=False,
                             exclude_source_ids=()):
    """Positive/negative/zero-sequence Thevenin impedances (Z1, Z2, Z0) at a
    bus, for time-domain unbalanced-fault modelling (transient stability).

    Sibling to ``thevenin_z1_at_bus`` — same self-contained pattern (builds its
    own components/adjacency from ``project.wires``, no caller-supplied ctx),
    and the same radial-exact / meshed-nodal-Zbus split ([PS-1]) used by
    ``run_fault_analysis``. Unlike the starting-study helper, motor/IBR infeeds
    are INCLUDED by default (``exclude_motor_paths=False``) — during a fault
    they are legitimate fault contributors, matching ``run_fault_analysis``.

    Z0 is ``complex(1e10, 0)`` (no zero-sequence return path — e.g. a bus
    behind an unearthed delta winding) when no source provides one; callers
    should treat that as "no ground-fault path" rather than an error, exactly
    as ``run_fault_analysis``'s ``has_z0_path`` does.

    Returns (z1, z2, z0), each a complex p.u. impedance on the system base.
    """
    from .loadflow import insert_junction_buses
    project = insert_junction_buses(_expand_three_winding_fault(project))   # [F2], [CR-F01]
    components = {comp.id: comp for comp in project.components}
    adjacency = {}
    for w in project.wires:
        adjacency.setdefault(w.fromComponent, []).append(
            (w.toComponent, w.fromPort, w.toPort))
        adjacency.setdefault(w.toComponent, []).append(
            (w.fromComponent, w.toPort, w.fromPort))

    from .line_coupling import set_drawn_coupling
    set_drawn_coupling(components, adjacency, _cable_z0_self_per_km,   # [LC1]
                       float(getattr(project, "frequency", 50) or 50))

    excluded = set(exclude_source_ids)

    def _path_ok(p):
        if p.get("source_id") in excluded:
            return False
        if exclude_motor_paths and (
                p.get("is_motor")
                or p.get("source_type") in ("motor_induction", "motor_synchronous")):
            return False
        return True

    base_mva = project.baseMVA
    freq_hz = project.frequency or 50

    _meta = {}
    paths = _collect_source_paths(bus_id, components, adjacency, base_mva,
                                  c=c, meta=_meta)
    keep = [p for p in paths if _path_ok(p)]
    if not keep:
        return complex(1e10, 0), complex(1e10, 0), complex(1e10, 0)
    z1_paths = _parallel_impedances([p["z_total"] for p in keep])
    z2_paths = _parallel_impedances([p.get("z2_total", p["z_total"]) for p in keep])

    z0_source_tuples = _collect_zero_seq_impedances(bus_id, components, adjacency,
                                                    base_mva, c=c, freq_hz=freq_hz)
    z0_paths = (_parallel_impedances([t[0] for t in z0_source_tuples])
               if z0_source_tuples else complex(1e10, 0))

    # [PS-1] radial-exact shortcut, mirroring thevenin_z1_at_bus: a truncated
    # enumeration may have hidden sharing, so treat it as meshed too.
    radial_exact = not _meta.get("truncated") and not _paths_are_meshed(keep, components)
    if radial_exact:
        return z1_paths, z2_paths, z0_paths

    net_buses = [comp for comp in project.components
                 if comp.type in ("bus", "distribution_board")
                 and str(comp.props.get("system", "ac")).lower() != "dc"]
    net = _build_bus_network(net_buses, components, adjacency, base_mva, c,
                             freq_hz=freq_hz)
    shunts1, shunts2, shunts0 = {}, {}, {}
    for bid, lst in net["shunts12"].items():
        shunts1[bid] = [z1 for (z1, _z2, sid, st) in lst
                        if sid not in excluded
                        and not (exclude_motor_paths
                                 and st in ("motor_induction", "motor_synchronous"))]
        shunts2[bid] = [z2 for (_z1, z2, sid, st) in lst
                        if sid not in excluded
                        and not (exclude_motor_paths
                                 and st in ("motor_induction", "motor_synchronous"))]
    for bid, lst in net["shunts0"].items():
        shunts0[bid] = list(lst)

    z1_kk = _nodal_thevenin(net["bus_ids"], net["branches1"], shunts1, bus_id)
    z2_kk = _nodal_thevenin(net["bus_ids"], net["branches1"], shunts2, bus_id)
    z0_kk = _nodal_thevenin(net["bus_ids"], net["branches0"], shunts0, bus_id)
    # Matches run_fault_analysis's meshed branch exactly: if the nodal Z1 solve
    # succeeds, use it (falling back to it for Z2 too if Z2's own solve fails);
    # if the nodal Z1 solve fails outright, fall back to per-path for BOTH.
    if z1_kk is not None:
        z1 = z1_kk
        z2 = z2_kk if z2_kk is not None else z1_kk
    else:
        z1, z2 = z1_paths, z2_paths
    z0 = z0_kk if z0_kk is not None else z0_paths
    return z1, z2, z0


# ─── IEC 60909 Time-Varying Fault Currents ───────────────────────────────────


def _compute_kappa(r_over_x):
    """Compute peak factor κ per IEC 60909-0 §8.1, Eq. (55).

    κ = 1.02 + 0.98 × e^(−3 × R/X)
    Range: 1.02 (pure R) to 2.0 (pure X).
    """
    return 1.02 + 0.98 * math.exp(-3 * r_over_x)


def _compute_peak_current(ik3_ka, z_eq, meshed=False, voltage_kv=None):
    """Compute peak short-circuit current ip per IEC 60909-0 §8.1.

    ip = κ × √2 × I"k3

    The R/X ratio is taken from the complex equivalent impedance Z_eq at the
    fault point (R_eq/X_eq). For radial networks this is exact (single-path
    κ). [PS-5] For MESHED networks IEC 60909-0 §8.1.2.2 Method b requires
    κ_b = 1.15 × κ(R/X), capped at 1.8 for LV networks (U_n ≤ 1 kV) and 2.0
    for HV — applied when the caller detected a meshed topology. (Method c,
    the equivalent-frequency procedure, remains future work.)

    Returns (ip_ka, kappa) — kappa is the effective (capped) value used.
    """
    if ik3_ka is None or ik3_ka < 1e-10 or abs(z_eq) < 1e-15:
        return None, None

    r = z_eq.real
    x = z_eq.imag
    r_over_x = abs(r / x) if abs(x) > 1e-15 else 10.0  # High R/X → low κ
    kappa = _compute_kappa(r_over_x)
    if meshed:
        cap = 1.8 if (voltage_kv is not None and voltage_kv <= 1.0) else 2.0
        kappa = min(1.15 * kappa, cap)
    ip_ka = kappa * math.sqrt(2) * ik3_ka
    return round(ip_ka, 3), round(kappa, 3)


def _compute_breaking_current(ik3_ka, source_paths, c_factor, i_base_ka, base_mva, t_min=0.1):
    """Compute symmetrical breaking current Ib per IEC 60909-0 §9.1.

    For near-to-generator faults:
      Ib = μ × I"k   (per source contribution)

    Factor μ depends on I"k/I_rG ratio and minimum breaking time t_min.
    Per IEC 60909-0 §9.1.1, Eq. (70):
      μ = 0.84 + 0.26 × e^(−0.26 × I"kG/I_rG)  for t_min = 0.02s
      μ = 0.71 + 0.51 × e^(−0.30 × I"kG/I_rG)  for t_min = 0.05s
      μ = 0.62 + 0.72 × e^(−0.32 × I"kG/I_rG)  for t_min = 0.10s
      μ = 0.56 + 0.94 × e^(−0.38 × I"kG/I_rG)  for t_min ≥ 0.25s

    For far-from-generator faults (utility sources): μ = 1 (no decay).
    For induction motors: μ determined by I"k/I_rM and t_min per §13.
    Motor q factor: q = 1.03 + 0.12 × ln(m) for t_min = 0.02s, etc.

    Returns Ib in kA.
    """
    if ik3_ka is None or ik3_ka < 1e-10:
        return None

    ib_total = 0

    for path in source_paths:
        z_path = path["z_total"]
        if abs(z_path) < 1e-15:
            continue

        ik_path_pu = c_factor / abs(z_path)
        ik_path_ka = ik_path_pu * i_base_ka
        source_type = path.get("source_type", "utility")

        if source_type == "utility":
            # Far-from-generator: no decay, μ = 1
            ib_total += ik_path_ka

        elif source_type == "generator":
            # I"kG/IrG evaluated at the FAULT POINT per IEC 60909-0 §9.1.1:
            # the p.u. fault current on the system base, referred to the
            # machine's rated current (× base_mva/rated_mva). This accounts
            # for the external impedance between the machine and the fault
            # (for a terminal fault it reduces to c/x"d). Using the machine-
            # terminal ratio c/x"d overstates the ratio for remote faults,
            # giving too small a μ and understating Ib.
            rated_mva = path.get("rated_mva", 10)
            ik_over_ir = (ik_path_pu * base_mva / rated_mva if rated_mva > 1e-6
                          else c_factor / path.get("xd_pp", 0.15))
            mu = _mu_factor(ik_over_ir, t_min)
            ib_total += mu * ik_path_ka

        elif source_type == "motor_synchronous":
            # Synchronous motors: same fault-point ratio as the generator branch.
            rated_mva = path.get("rated_mva", 0.5)
            ik_over_ir = (ik_path_pu * base_mva / rated_mva if rated_mva > 1e-6
                          else c_factor / path.get("xd_pp", 0.15))
            mu = _mu_factor(ik_over_ir, t_min)
            ib_total += mu * ik_path_ka

        elif source_type == "motor_induction":
            # Induction motors: current decays rapidly
            # Per IEC 60909-0 §13.2, use μ × q factor
            rated_mva = path.get("rated_mva", 0.2)
            ik_over_ir = ik_path_pu * base_mva / rated_mva if rated_mva > 1e-6 else 6
            mu = _mu_factor(ik_over_ir, t_min)
            # [PS-7] The q-factor argument per IEC 60909-0 §9.1.2 Eq. (71)
            # is m = rated active power PER POLE PAIR (MW). Use it when the
            # motor carries pole data (`pole_pairs`/`poles` prop); otherwise
            # fall back to the legacy I″kM/IrM current-ratio proxy — a
            # documented approximation that overstates q (and hence Ib from
            # motors), conservative for breaking duty.
            pole_pairs = path.get("pole_pairs")
            rated_mw = path.get("rated_mw")
            if pole_pairs and rated_mw:
                q = _q_factor(rated_mw / pole_pairs, t_min, proxy=False)
            else:
                q = _q_factor(ik_over_ir, t_min)
            ib_total += mu * q * ik_path_ka

        elif source_type in ("solar_pv", "battery", "converter"):
            # Inverter-based: no decay, current-limited at fault contribution level
            ib_total += ik_path_ka

        elif source_type == "wind_turbine":
            t_type = path.get("turbine_type", "type3_dfig")
            if t_type == "type4_frc":
                # Full converter: no decay, current-limited
                ib_total += ik_path_ka
            elif t_type in ("type1_scig", "type2_wrig"):
                # Induction-machine based: decays like induction motor
                rated_mva = path.get("rated_mva", 2.0)
                ik_over_ir = ik_path_pu * base_mva / rated_mva if rated_mva > 1e-6 else 5
                mu = _mu_factor(ik_over_ir, t_min)
                q = _q_factor(ik_over_ir, t_min)
                ib_total += mu * q * ik_path_ka
            else:
                # Type 3 DFIG: partial converter, use μ factor like generator
                # with the fault-point I"k/Ir ratio (see the generator branch).
                rated_mva = path.get("rated_mva", 2.0)
                ik_over_ir = (ik_path_pu * base_mva / rated_mva if rated_mva > 1e-6
                              else c_factor / path.get("xd_pp", 0.20))
                mu = _mu_factor(ik_over_ir, t_min)
                ib_total += mu * ik_path_ka

    return round(ib_total, 3)


def _mu_factor(ik_over_ir, t_min):
    """Decay factor μ per IEC 60909-0 §9.1.1, Eq. (70)-(73).

    Applies the standard's curve for the enclosing breaking-time bracket
    (0.02 / 0.05 / 0.10 / ≥0.25 s) — stepped, NOT interpolated between
    brackets ([PS-7] docstring correction; the implementation was always
    stepped).
    """
    if ik_over_ir < 2:
        return 1.0  # Far from generator — no significant decay

    if t_min <= 0.02:
        mu = 0.84 + 0.26 * math.exp(-0.26 * ik_over_ir)
    elif t_min <= 0.05:
        mu = 0.71 + 0.51 * math.exp(-0.30 * ik_over_ir)
    elif t_min <= 0.10:
        mu = 0.62 + 0.72 * math.exp(-0.32 * ik_over_ir)
    else:  # t_min >= 0.25
        mu = 0.56 + 0.94 * math.exp(-0.38 * ik_over_ir)

    return min(mu, 1.0)  # μ ≤ 1


def _q_factor(m, t_min, proxy=True):
    """Motor decay factor q per IEC 60909-0 §9.1.2 Eq. (71) / §13.2.

    The standard's argument m is the motor's rated active power per pole
    pair in MW ([PS-7]); q approaches 0 for small motors at longer breaking
    times. When pole data is absent the caller passes the I″kM/IrM current
    ratio as a proxy (``proxy=True``), which keeps the legacy m < 1 → q = 1
    short-circuit — meaningless for true MW-per-pole-pair inputs, where
    m < 1 is the common case and the formula must be evaluated.
    """
    if m <= 0 or (proxy and m < 1):
        return 1.0
    if t_min <= 0.02:
        q = 1.03 + 0.12 * math.log(m) if m > 0 else 1.0
    elif t_min <= 0.05:
        q = 0.79 + 0.12 * math.log(m) if m > 0 else 0.79
    elif t_min <= 0.10:
        q = 0.57 + 0.12 * math.log(m) if m > 0 else 0.57
    else:
        q = 0.26 + 0.10 * math.log(m) if m > 0 else 0.26

    return max(min(q, 1.0), 0.0)  # 0 ≤ q ≤ 1


# ─── [F9] Steady-state short-circuit current Ik (IEC 60909-0:2001 §4.6) ─────
#
# λ_max: IEC TR 60909-1:2002 §2.6.2.2 Eq. (88)–(90) — the closed form the
# IEC 60909-0 figures 18/19 were drawn from (with x″d = 0.2, cos φ = 0.85):
#
#   λ_max = u_fmax·√(1 + 2·x_dsat·sin φ + x_dsat²)
#           / (x_dsat − x″d + (1 + x″d·sin φ)·I_rG/I″kG)
#
# evaluated here with the machine's own x″d and power factor, and limited to
# λ ≤ I″kG/I_rG (the steady-state current cannot exceed the initial current —
# the figures' curves join the λ = I″kG/I_rG line at low ratios).
#
# λ_min: the figures give ONE curve per rotor type (constant no-load
# excitation, no regulator). TR 60909-1 gives no closed form for it; the curve
# is reproduced to reading accuracy by the same structure with no-load EMF 1
# and a fixed x_dsat (2.0 turbo, 0.97 salient), with the figures' x″d = 0.2 and
# cos φ = 0.85. It is the standard's single curve, deliberately NOT the
# machine's own x_dsat (that would give λ_min ≈ 0.88 at x_dsat 1.2 against the
# standard's 0.52 — non-conservative for protection reach).

_U_FMAX = {("cylindrical", 1): 1.3, ("cylindrical", 2): 1.6,   # TR 60909-1 §2.6.2.2
           ("salient", 1): 1.6, ("salient", 2): 2.0}
_LAMBDA_MIN_X_REF = {"cylindrical": 2.0, "salient": 0.97}
_LAMBDA_MIN_E_PP = 1.0 + 0.2 * math.sqrt(1 - 0.85 ** 2)           # figures' E″


def _c_min(voltage_kv):
    """IEC 60909-0 Table 1 c_min: 0.95 for LV (≤ 1 kV), 1.00 above."""
    return 0.95 if (voltage_kv or 0) <= 1.0 else 1.00


def _machine_steady_data(props, default_rotor="cylindrical"):
    """(rotor, x_dsat, x″d, sin φ, u_fmax, excitation_type) from machine props."""
    rotor = "salient" if str(props.get("rotor_type", default_rotor)).lower().startswith("salient") \
        else "cylindrical"
    try:
        scr = float(props.get("scr", 0) or 0)
    except (TypeError, ValueError):
        scr = 0.0
    x_dsat = 1.0 / scr if scr > 0 else float(props.get("xd", 1.2) or 1.2)
    xd_pp = float(props.get("xd_pp", 0.15) or 0.15)
    pf = min(max(float(props.get("power_factor", 0.85) or 0.85), 0.0), 1.0)
    sin_phi = math.sqrt(max(0.0, 1.0 - pf * pf))
    try:
        series = 2 if int(float(props.get("excitation_series", 1) or 1)) == 2 else 1
    except (TypeError, ValueError):
        series = 1
    exc = str(props.get("excitation_type", "rotating")).lower()
    return rotor, x_dsat, xd_pp, sin_phi, _U_FMAX[(rotor, series)], exc


def _lambda_max(r, x_dsat, xd_pp, sin_phi, u_fmax):
    """TR 60909-1 Eq. (88), limited to λ ≤ r = I″kG/I_rG."""
    if r <= 0:
        return 0.0
    denom = x_dsat - xd_pp + (1.0 + xd_pp * sin_phi) / r
    if denom <= 1e-9:
        return r
    lam = u_fmax * math.sqrt(1.0 + 2.0 * x_dsat * sin_phi + x_dsat ** 2) / denom
    return min(r, lam)


def _lambda_min(r, rotor):
    """IEC 60909-0 figs. 18/19 λ_min curve (see block comment), λ ≤ r."""
    if r <= 0:
        return 0.0
    lam = 1.0 / (_LAMBDA_MIN_X_REF[rotor] - 0.2 + _LAMBDA_MIN_E_PP / r)
    return min(r, lam)


def _machine_steady_ka(path, c_factor, i_base_ka, base_mva, mode):
    """Steady-state contribution (kA at the faulted bus) of one synchronous
    machine path — IEC 60909-0 §4.6.1 / §4.6.2 (Ik,i = λ·I_rGt).

    I″kG/I_rG is taken at the machine (the fault-side path current × rho,
    rho = cumulative rated ratio), and λ·I_rG is referred back to the fault
    side through the same ratios (I_rGt, §4.6.2). mode "max" / "min".
    """
    props = path.get("props") or {}
    z_path = path["z_total"]
    if abs(z_path) < 1e-15:
        return 0.0
    rho = path.get("rho", 1.0) or 1.0
    s_mva = float(path.get("rated_mva", 0) or 0)
    u_rg = float(path.get("u_rg_kv", 0) or 0)
    if s_mva <= 0 or u_rg <= 0:
        return 0.0
    i_rg_ka = s_mva / (math.sqrt(3) * u_rg)                 # at the machine
    i_kg_ka = c_factor / abs(z_path) * i_base_ka * rho      # I″kG at the machine
    r = i_kg_ka / i_rg_ka
    is_sync_motor = path.get("source_type") == "motor_synchronous"
    rotor, x_dsat, xd_pp, sin_phi, u_fmax, exc = _machine_steady_data(
        props, "salient" if is_sync_motor else "cylindrical")

    z_m = path.get("z_src_scaled")
    at_terminals = z_m is not None and abs(z_path - z_m) < 1e-9
    if exc == "static_terminal" and at_terminals:
        return 0.0          # §4.6.1.1: field voltage collapses with the terminals

    regulated = (not is_sync_motor
                 or str(props.get("voltage_regulated", "no")).lower() in ("yes", "true", "1"))

    if mode == "max":
        # §3.6.2: a synchronous motor WITH voltage regulation is treated like a
        # generator; without it, "additional considerations" apply — held here
        # at constant excitation (the λ_min curve), disclosed.
        lam = (_lambda_max(r, x_dsat, xd_pp, sin_phi, u_fmax) if regulated
               else _lambda_min(r, rotor))
        return lam * i_rg_ka / rho

    # mode == "min"
    if exc == "compound" and z_m is not None:
        # §4.6.1.2 Eq. (80)/(81): c_min·U_n/(√3·|Z_k|) with the machine's
        # reactance replaced by X_dP = U_rG/(√3·I_kP) (I_kP from the maker).
        try:
            ikp = float(props.get("ikp_pu", 0) or 0)
        except (TypeError, ValueError):
            ikp = 0.0
        if ikp > 0:
            x_dp_sys = (1.0 / ikp) * base_mva / s_mva
            z_k = z_path - z_m + (path.get("zone_scale", 1.0) or 1.0) * complex(0, x_dp_sys)
            return c_factor / abs(z_k) * i_base_ka if abs(z_k) > 1e-12 else 0.0
    return _lambda_min(r, rotor) * i_rg_ka / rho


def _compute_steady_state_current(source_paths, c_factor, i_base_ka, base_mva, voltage_kv,
                                  mode="max"):
    """Steady-state short-circuit current Ik (kA), IEC 60909-0:2001 §4.6, for a
    NON-meshed network: Ik = Σ Ik,i (§4.6.2, Eq. 82).

    - Network feeders (also in series with transformers): Ik = I″k.
    - Synchronous generators / compensators: λ·I_rGt (§4.6.1, see
      _machine_steady_ka); synchronous motors per §3.6.2.
    - Asynchronous motors: 0 (§4.6.2, Table 3 Eq. 99).
    - Converter-limited sources (PV, BESS, Type 4 wind, UPS/VFD output):
      hold their current limit, Ik = I″k.

    mode "min": call with c_factor = c_min and motor paths already removed
    (§2.5: motors are neglected for minimum currents); machines use λ_min, or
    Eq. (80) for compound excitation.
    """
    ik_total = 0.0
    for path in source_paths:
        z_path = path["z_total"]
        if abs(z_path) < 1e-15:
            continue
        ik_path_ka = c_factor / abs(z_path) * i_base_ka
        source_type = path.get("source_type", "utility")
        if source_type in ("utility", "solar_pv", "battery", "converter"):
            ik_total += ik_path_ka
        elif source_type == "wind_turbine":
            if path.get("turbine_type") == "type4_frc":
                ik_total += ik_path_ka
        elif source_type in ("generator", "motor_synchronous"):
            ik_total += _machine_steady_ka(path, c_factor, i_base_ka, base_mva, mode)
        # motor_induction (incl. lumped-load and AFE-drive equivalents): 0
    return round(ik_total, 3) if ik_total > 1e-10 else None


# ─── Voltage Depression (IEC 60909 §3.6 / Zbus Method) ──────────────────────


def _compute_voltage_depression(all_buses, components, adjacency, wires, base_mva, results,
                                energized=None):
    """Compute voltage depression at all buses during fault at each faulted bus.

    Builds the bus admittance matrix (Ybus) from branch impedances and source
    shunt admittances, inverts to get the bus impedance matrix (Zbus), then
    applies: V_j = 1 - Z_jk / Z_kk  (retained voltage at bus j for fault at bus k).

    Three impedance modes are computed:
      - Sub-transient: generators use Xd'', motors use X''
      - Transient: generators use Xd', motors decayed (removed)
      - Steady-state: generators use Xd, motors removed

    Motor reacceleration recovery is computed for buses with connected motors.
    """
    bus_ids = [b.id for b in all_buses]
    n = len(bus_ids)
    if n < 2:
        return
    bus_idx = {bid: i for i, bid in enumerate(bus_ids)}
    bus_voltage = {b.id: b.props.get("voltage_kv", 11) for b in all_buses}

    # Build adjacency info: find branches between buses and sources at buses
    branches = []   # (bus_i_id, bus_j_id, z_branch, k) — k: off-nominal ratio (_branch_ratio)
    bus_shunts = {bid: [] for bid in bus_ids}  # bus_id -> [(z_source, source_type, comp)]

    # Find bus-to-bus connections through transformers/cables
    # Walk from each bus to find directly connected buses via branch elements
    for bus in all_buses:
        _find_bus_branches(bus.id, bus_ids, components, adjacency, branches, bus_shunts, base_mva)
        # [CR-F18] a board's own rotating fraction is a shunt at its node
        # (the walk records a board as a branch end, never as a source)
        if bus.type == "distribution_board" and (energized is None or bus.id in energized):
            z_own, _mva = _static_load_motor_impedance(bus, base_mva)
            if z_own is not None:
                bus_shunts[bus.id].append((z_own, "motor_induction", bus))

    # Deduplicate branches: each physical branch is discovered once from each
    # endpoint, so keep only the entries found from the lower-ordered bus.
    # Unlike a bus-pair keyed dedup, this preserves genuinely PARALLEL
    # branches between the same bus pair — their admittances are summed
    # into Ybus below.
    unique_branches = []
    kept_pairs = set()
    for bi, bj, z, k in branches:
        if bi < bj:
            unique_branches.append((bi, bj, z, k))
            kept_pairs.add((bi, bj))
    # Defensive: keep reverse-direction entries whose pair was never seen
    # from the lower-ordered side (asymmetric discovery).
    for bi, bj, z, k in branches:
        if bi > bj and (bj, bi) not in kept_pairs:
            unique_branches.append((bi, bj, z, k))

    # [F4] Connected islands over the branch graph (index lists)
    _nbr = {i: set() for i in range(n)}
    for bi, bj, _z, _k in unique_branches:
        if bi in bus_idx and bj in bus_idx and bi != bj:
            _nbr[bus_idx[bi]].add(bus_idx[bj])
            _nbr[bus_idx[bj]].add(bus_idx[bi])
    islands, _seen = [], set()
    for start in range(n):
        if start in _seen:
            continue
        stack, members = [start], []
        _seen.add(start)
        while stack:
            u = stack.pop()
            members.append(u)
            for v in _nbr[u]:
                if v not in _seen:
                    _seen.add(v)
                    stack.append(v)
        islands.append(sorted(members))

    island_of = {i: n_i for n_i, isl in enumerate(islands) for i in isl}
    zbus_by_mode = {}

    # Build Ybus and compute Zbus for three impedance modes
    modes = ["subtransient", "transient", "steadystate"]
    for mode in modes:
        ybus = np.zeros((n, n), dtype=complex)

        # Add branch admittances
        for bi, bj, z, k in unique_branches:
            if bi not in bus_idx or bj not in bus_idx:
                continue
            i, j = bus_idx[bi], bus_idx[bj]
            if abs(z) < 1e-15:
                z = complex(1e-6, 1e-6)  # Avoid division by zero
            y = 1.0 / z
            # z on bi's side, ideal off-nominal ratio k toward bj (k = 1
            # unless a transformer's rated ratio differs from its buses').
            ybus[i, i] += y
            ybus[j, j] += y * k * k
            ybus[i, j] -= y * k
            ybus[j, i] -= y * k

        # Add source shunt admittances (mode-dependent)
        shunt_y = np.zeros(n, dtype=complex)
        for bid in bus_ids:
            i = bus_idx[bid]
            for z_src, src_type, comp in bus_shunts[bid]:
                z_mode = _get_mode_impedance(z_src, src_type, comp, base_mva, mode)
                if z_mode is not None and abs(z_mode) > 1e-15:
                    ybus[i, i] += 1.0 / z_mode
                    shunt_y[i] += 1.0 / z_mode

        # [F4] Solve each connected island on its own. One Ybus for the whole
        # project is singular as soon as ANY island has no source admittance
        # (a spare board, a board behind an open breaker), and the old single
        # inversion then skipped the mode for every bus, silently. A bus in an
        # unsourced island is dead: it is left out of the table rather than
        # reported at a fictitious retained voltage.
        zbus = np.zeros((n, n), dtype=complex)
        solved = np.zeros(n, dtype=bool)
        for island in islands:
            sub = np.ix_(island, island)
            if not any(abs(shunt_y[i]) > 1e-15 for i in island):
                continue  # no source in this island for this mode
            try:
                zbus[sub] = np.linalg.inv(ybus[sub])
            except np.linalg.LinAlgError:
                continue
            solved[island] = True
        zbus_by_mode[mode] = (zbus, solved)

        # Compute retained voltage: V_j = 1 - Z_jk / Z_kk
        for faulted_bus_id, fault_result in results.items():
            if faulted_bus_id not in bus_idx:
                continue
            k = bus_idx[faulted_bus_id]
            if not solved[k]:
                continue
            z_kk = zbus[k, k]
            if abs(z_kk) < 1e-15:
                continue

            if fault_result.voltage_depression is None:
                fault_result.voltage_depression = {}

            # NOTE: retained voltage uses the 1.0 p.u. prefault convention
            # (V_j = 1 − Z_jk/Z_kk). The IEC 60909 c-factor is deliberately
            # NOT applied here: scaling the fault current by c would show a
            # nonzero retained voltage at the bolted-fault bus itself.

            for other_bus in all_buses:
                j = bus_idx[other_bus.id]
                if not solved[j]:
                    continue  # [F4] dead island — no voltage to retain
                z_jk = zbus[j, k]
                v_retained_pu = abs(1.0 - z_jk / z_kk)
                # Clamp to [0, 1.2] — can exceed 1.0 due to voltage factor
                v_retained_pu = max(0.0, min(v_retained_pu, 1.2))
                v_kv = bus_voltage.get(other_bus.id, 11)

                key = other_bus.id
                if key not in fault_result.voltage_depression:
                    fault_result.voltage_depression[key] = {
                        "bus_name": other_bus.props.get("name", other_bus.id),
                        "voltage_kv": v_kv,
                    }
                fault_result.voltage_depression[key][f"{mode}_pu"] = round(v_retained_pu, 4)
                fault_result.voltage_depression[key]["retained_kv"] = round(
                    v_retained_pu * v_kv, 3
                )

    # Motor reacceleration recovery for each faulted bus.
    # [F8] Only RUNNING motors in the faulted bus's own island take part, and
    # their re-acceleration current depresses the voltage through the
    # post-fault (transient-mode) network: ΔV_k = Σ_j |Z_kj|·|I_j(t)|. The old
    # version summed every motor in the project against the impedance of a
    # utility wired DIRECTLY to the faulted bus — zero for any bus fed through
    # a transformer, so the curve was flat at 1.0 p.u. — and guessed the
    # clearing time from a breaker's long-time delay. Clearing time is now the
    # fixed 0.1 s used for Ib (t_min).
    zt = zbus_by_mode.get("transient")
    if zt is None:
        return
    zbus_t, solved_t = zt
    for faulted_bus_id, fault_result in results.items():
        k = bus_idx.get(faulted_bus_id)
        if k is None or not solved_t[k]:
            continue
        motor_data = [
            m for m in _collect_motor_data(faulted_bus_id, all_buses, components, adjacency, base_mva)
            if island_of.get(bus_idx[m["bus_id"]]) == island_of.get(k)
            and (energized is None or m["comp_id"] in energized)
        ]
        if motor_data:
            fault_result.motor_recovery = _calc_motor_reacceleration(
                motor_data, zbus_t, bus_idx, faulted_bus_id, base_mva, clearing_time=0.1)


def _find_bus_branches(start_bus_id, all_bus_ids, components, adjacency, branches, bus_shunts, base_mva):
    """Walk from a bus to find connected buses (through transformers/cables) and sources."""
    bus_set = set(all_bus_ids)

    def walk(comp_id, z_path, visited, from_bus_id, v_kv, rho=1.0, entry_port=None):
        if comp_id in visited:
            return
        visited.add(comp_id)
        comp = components.get(comp_id)
        if not comp:
            return
        s = _zone_scale(v_kv, rho, _v_start)   # this zone → reference bus, rated ratios

        conv = _converter_action(comp, entry_port, base_mva)   # [F5]
        if conv == "block":
            return
        if isinstance(conv, dict):
            st = "motor_induction" if conv["is_motor"] else conv["source_type"]
            bus_shunts[from_bus_id].append((z_path + s * conv["z"], st, comp))
            return

        # Hit another bus-like node (bus or distribution board) — record branch
        if comp_id in bus_set and comp_id != from_bus_id:
            k = _branch_ratio(_bus_kv(comp), rho, _v_start)
            if abs(z_path) > 1e-15:
                branches.append((from_bus_id, comp_id, z_path, k))
            else:
                # Direct bus coupler — very low impedance
                branches.append((from_bus_id, comp_id, complex(1e-6, 1e-6), k))
            return

        # Source — record as shunt on the originating bus
        if comp.type == "utility":
            z_src = _utility_impedance(comp, base_mva)
            bus_shunts[from_bus_id].append((s * z_src, "utility", comp))
            return
        if comp.type == "generator":
            z_src = _generator_impedance(comp, base_mva, v_kv)
            bus_shunts[from_bus_id].append((s * z_src, "generator", comp))
            return
        if comp.type == "solar_pv":
            z_src = _solar_pv_impedance(comp, base_mva)
            bus_shunts[from_bus_id].append((s * z_src, "solar_pv", comp))
            return
        if comp.type == "battery":
            z_src = _battery_impedance(comp, base_mva)
            bus_shunts[from_bus_id].append((s * z_src, "battery", comp))
            return
        if comp.type == "wind_turbine":
            z_src = _wind_turbine_impedance(comp, base_mva)
            bus_shunts[from_bus_id].append((s * z_src, "wind_turbine", comp))
            return
        if comp.type in ("motor_induction", "motor_synchronous"):
            if comp.type == "motor_induction":
                z_src = _motor_induction_impedance(comp, base_mva, v_kv)
            else:
                z_src = _motor_synchronous_impedance(comp, base_mva, v_kv)
            bus_shunts[from_bus_id].append((s * z_src, comp.type, comp))
            return
        if comp.type in ("static_load", "distribution_board"):
            # [gap #2] rotating fraction of a lumped load contributes like a
            # motor to the fault-induced voltage depression
            z_src, _mva = _static_load_motor_impedance(comp, base_mva)
            if z_src is not None:
                bus_shunts[from_bus_id].append((s * z_src, "motor_induction", comp))
            return

        # Accumulate impedance through branch elements, tracking the voltage
        # zone for cable per-unit conversion ([EE-12])
        z_element = complex(0, 0)
        v_next = v_kv
        rho_next = rho
        if comp.type in ("transformer", "autotransformer"):
            u_near, u_far = _transformer_rated_step(comp, v_kv)
            z_element = _transformer_impedance(comp, base_mva) * _zone_scale(u_near, rho, _v_start)
            v_next = _transformer_far_voltage(comp, v_kv)
            rho_next = rho * u_near / u_far
        elif comp.type == "cable":
            z_element = _cable_impedance(comp, base_mva, v_kv) * s
        elif comp.type in ("cb", "switch"):
            state = comp.props.get("state", "closed")
            if state == "open":
                return
        # Continue walking
        for neighbor_id, _, remote_port in adjacency.get(comp_id, []):
            walk(neighbor_id, z_path + z_element, visited, from_bus_id, v_next, rho_next, remote_port)

    visited = {start_bus_id}
    _start_comp = components.get(start_bus_id)
    _v_start = float(_start_comp.props.get("voltage_kv", 0.4 if _start_comp.type == "distribution_board" else 11) or 11) if _start_comp else 11.0
    for neighbor_id, _, remote_port in adjacency.get(start_bus_id, []):
        walk(neighbor_id, complex(0, 0), set(visited), start_bus_id, _v_start, 1.0, remote_port)


def _get_mode_impedance(z_subtransient, source_type, comp, base_mva, mode):
    """Get source impedance for the given time period (mode).

    Sub-transient: Xd'' (generators), X'' (motors)
    Transient: Xd' (generators), motors removed
    Steady-state: Xd (generators), motors removed
    """
    if source_type == "utility":
        return z_subtransient  # Utility impedance doesn't change with time

    if source_type == "solar_pv":
        return z_subtransient  # Inverter-limited, constant

    if source_type == "wind_turbine":
        t_type = comp.props.get("turbine_type", "type3_dfig") if comp else "type3_dfig"
        if t_type == "type4_frc":
            return z_subtransient  # Converter-limited, constant
        # Type 1-3: like generators/motors below

    if source_type in ("generator", "motor_synchronous", "wind_turbine"):
        if mode == "subtransient":
            return z_subtransient  # Already Xd''
        elif mode == "transient":
            # Use Xd' instead of Xd''
            xd_p = comp.props.get("xd_p", 0.25) if comp else 0.25
            xd_pp = comp.props.get("xd_pp", 0.15) if comp else 0.15
            if abs(xd_pp) > 1e-10:
                ratio = xd_p / xd_pp
                return z_subtransient * ratio
            return z_subtransient
        else:  # steadystate
            xd = comp.props.get("xd", 1.2) if comp else 1.2
            xd_pp = comp.props.get("xd_pp", 0.15) if comp else 0.15
            if abs(xd_pp) > 1e-10:
                ratio = xd / xd_pp
                return z_subtransient * ratio
            return z_subtransient

    if source_type == "motor_induction":
        if mode == "subtransient":
            return z_subtransient  # Motors contribute during sub-transient
        else:
            return None  # Motors decayed — remove from network

    return z_subtransient


def _collect_motor_data(faulted_bus_id, all_buses, components, adjacency, base_mva):
    """Collect motor data for reacceleration calculation."""
    motors = []
    for bus in all_buses:
        for nid, _, _ in adjacency.get(bus.id, []):
            comp = components.get(nid)
            if not comp:
                continue
            if comp.type == "motor_induction":
                rated_kw = comp.props.get("rated_kw", 200)
                eff = comp.props.get("efficiency", 0.93)
                pf = comp.props.get("power_factor", 0.85)
                # IEC 60909-0 §3.8: S_rM = P_rM / (η × cosφ)
                rated_mva = rated_kw / (eff * pf * 1000)
                lra_mult = comp.props.get("lra_multiplier", 6.0)
                h_constant = comp.props.get("h_constant", 0.5)  # Inertia constant (s)
                motors.append({
                    "bus_id": bus.id,
                    "comp_id": comp.id,
                    "rated_mva": rated_mva,
                    "lra_multiplier": lra_mult,
                    "h_constant": max(h_constant, 0.1),
                    "type": "induction",
                })
            elif comp.type == "motor_synchronous":
                rated_kva = comp.props.get("rated_kva", 500)
                rated_mva = rated_kva / 1000
                h_constant = comp.props.get("h_constant", 1.0)
                motors.append({
                    "bus_id": bus.id,
                    "comp_id": comp.id,
                    "rated_mva": rated_mva,
                    "lra_multiplier": comp.props.get("lra_multiplier", 5.0),
                    "h_constant": max(h_constant, 0.1),
                    "type": "synchronous",
                })
    return motors


def _calc_motor_reacceleration(motor_data, zbus_t, bus_idx, faulted_bus_id,
                                base_mva, clearing_time):
    """Post-fault voltage recovery at the faulted bus while motors re-accelerate.

    During the fault each motor decelerates by Δω ≈ t_clear/(2H) (capped at
    80 %); after clearing it draws ≈ LRA × Δω, decaying with τ ≈ 2H. Each
    motor's current flows into the post-fault network (transient-mode Zbus:
    generators behind X′d, motors removed as sources), so the dip at the
    faulted bus k is Σ_j |Z_kj|·|I_j| — magnitudes added (in-phase
    assumption, conservative). Screening estimate, not a dynamic simulation.

    Returns list of {t_ms, v_pu} points for 0 to 5 seconds post-clearing.
    """
    if not motor_data:
        return None
    k = bus_idx[faulted_bus_id]
    profile = []
    dt_ms = 50
    max_t_ms = 5000
    for t_ms in range(0, max_t_ms + dt_ms, dt_ms):
        t_s = t_ms / 1000.0
        v_drop = 0.0
        for motor in motor_data:
            h = motor["h_constant"]
            speed_drop = min(clearing_time / (2 * h), 0.8)
            i_pu = (motor["lra_multiplier"] * speed_drop * math.exp(-t_s / (2 * h))
                    * motor["rated_mva"] / base_mva)
            v_drop += abs(zbus_t[k, bus_idx[motor["bus_id"]]]) * i_pu
        v_pu = max(0.0, min(1.0 - v_drop, 1.05))
        profile.append({"t_ms": t_ms, "v_pu": round(v_pu, 4)})
        if t_ms > 500 and v_pu >= 0.98:
            profile.append({"t_ms": t_ms + dt_ms, "v_pu": 1.0})
            break
    return profile


# ═══════════════════════════════════════════════════════════════════════════
# Open-conductor (series) fault — one conductor open
# ═══════════════════════════════════════════════════════════════════════════
#
# Unlike the shunt faults above (3φ/SLG/LL/LLG, which short sequence networks
# together AT a bus), an open conductor is a SERIES discontinuity along a
# branch: one phase of a cable/line opens (a broken conductor, a blown
# single-phase cutout fuse element) while the other two phases stay intact.
# The standard symmetrical-components treatment (Stevenson, "Elements of
# Power System Analysis" §9.9; Blackburn & Domin, "Protective Relaying" ch.4)
# derives the boundary conditions directly from Ia=0 (the broken phase),
# ΔVb=0, ΔVc=0 (the two healthy phases are still solid conductors, so no
# voltage difference develops across the break in those phases). Transformed
# to sequence components this gives Ia0+Ia1+Ia2=0 and ΔVa0=ΔVa1=ΔVa2 — i.e.
# the positive-, negative- and zero-sequence NETWORKS (each network being the
# series sum of a source-side and a load-side Thevenin impedance, Za_k =
# Zx_k + Zy_k) are connected in PARALLEL across the break, with only the
# positive-sequence network carrying an EMF:
#
#   Ea1 = I_L,prefault(pu) × Za1        (compensation theorem: the open-
#                                         circuit voltage that appears across
#                                         a zero-impedance point carrying
#                                         prefault current I_L, once opened,
#                                         equals I_L × the network's own
#                                         Thevenin impedance at that point)
#   Ia1 = Ea1 / (Za1 + Za2‖Za0)
#   Ia2 = -Ia1 × Za0/(Za2+Za0)
#   Ia0 = -Ia1 × Za2/(Za2+Za0)
#
# These are the TOTAL (not incremental) post-event sequence currents through
# the break — Ia0+Ia1+Ia2=0 by construction, matching Ia=0. The healthy-phase
# currents follow by inverse transform (Ib = Ia0+a²Ia1+aIa2, etc.), and the
# downstream (load-side) bus's sequence voltages are Vn_k = Ia_k × Zy_k
# (voltage across the load-side impedance, which is exactly where the break's
# far-side node sits) — the quantity that matters for assessing a downstream
# motor's undervoltage/negative-sequence single-phasing stress.
#
# Scope of this first cut (BACKLOG "Open-conductor / series & simultaneous
# faults"): ONE conductor open, on a single CABLE branch whose both ends
# terminate directly on a bus/distribution_board (radial topology — removing
# the branch must split the network into two pieces). Two-conductor-open and
# simultaneous-fault combinations are follow-up work (still tracked in
# BACKLOG.md), as is a downstream network deeper than the immediate branch's
# far bus feeding an independent second source (handled here as a documented
# single-infeed approximation with a warning, not full two-source
# superposition).

def _static_load_full_impedance(comp, base_mva):
    """Full-load constant-impedance equivalent of a static/lumped load,
    Z = V²/S* at rated (1.0 p.u.) voltage, on system base.

    Used ONLY by the open-conductor engine's load-side Thevenin. Unlike a
    shunt fault (where a passive load never SOURCES fault current, so it is
    correctly ignored everywhere else in this module), the load is what
    completes the current path once a conductor opens upstream of it — its
    steady-state impedance is the physically relevant quantity here, not its
    (absent) fault contribution.
    """
    # [EE-8] rated_kva/power_factor/demand_factor — the SAME props and
    # defaults loadflow.py's static_load dispatch uses, so the impedance
    # implied here reproduces the actual prefault operating point rather
    # than the nameplate rating.
    kva = float(comp.props.get("rated_kva", 100) or 0)
    pf = float(comp.props.get("power_factor", 0.85) or 0.85)
    df = float(comp.props.get("demand_factor", 1.0) or 1.0)
    if kva <= 1e-9 or abs(pf) < 1e-6:
        return None
    kw = kva * pf * df
    kvar = kva * math.sqrt(max(0.0, 1.0 - pf * pf)) * df
    s_mva = complex(kw, kvar) / 1000.0  # lagging (inductive) load assumed
    if abs(s_mva) < 1e-9:
        return None
    return base_mva / s_mva.conjugate()


def _collect_load_side_impedances(bus_id, components, adjacency, base_mva, c=C_MAX):
    """Walk the network from a bus collecting BOTH active-source impedances
    (utility/generator/motor/inverter, via the same per-type helpers as
    ``_collect_source_paths``) and passive STATIC LOAD constant-impedance
    equivalents (``_static_load_full_impedance``), all in parallel.

    Deliberately a separate, leaner walk rather than a flag on
    ``_collect_source_paths`` — that function's shunt-fault correctness
    (static loads never source fault current) must not change; this one is
    only ever used for the open-conductor engine's downstream Thevenin,
    where load impedance genuinely carries current once the upstream
    conductor opens.

    Returns (z1_list, z2_list, has_active_source, total_source_mva).
    """
    z1_list, z2_list = [], []
    has_source = [False]
    source_mva = [0.0]
    expansions = [0]

    def walk(comp_id, z_path, path_visited, v_kv, rho=1.0, entry_port=None):
        if expansions[0] >= MAX_FAULT_EXPANSIONS:
            return
        expansions[0] += 1
        if comp_id in path_visited:
            return
        path_visited = path_visited | {comp_id}
        comp = components.get(comp_id)
        if not comp:
            return
        s = _zone_scale(v_kv, rho, _v_start)   # this zone → reference bus, rated ratios

        conv = _converter_action(comp, entry_port, base_mva, c)   # [F5]
        if conv == "block":
            return
        if isinstance(conv, dict):
            z1_list.append(z_path + s * conv["z"])
            z2_list.append(z_path + s * conv["z"])
            has_source[0] = True
            return

        if comp.type == "utility":
            z_src = _utility_impedance(comp, base_mva, c)
            z1_list.append(z_path + s * z_src)
            z2_list.append(z_path + s * _source_z2(comp, z_src, base_mva))
            has_source[0] = True
            source_mva[0] += float(comp.props.get("fault_mva", 500) or 500)
            return
        if comp.type == "generator":
            z_src = _generator_impedance(comp, base_mva, v_kv)
            z1_list.append(z_path + s * z_src)
            z2_list.append(z_path + s * _source_z2(comp, z_src, base_mva))
            has_source[0] = True
            source_mva[0] += float(comp.props.get("rated_mva", 10) or 10)
            return
        if comp.type == "motor_induction":
            z_src = _motor_induction_impedance(comp, base_mva, v_kv)
            z1_list.append(z_path + s * z_src)
            z2_list.append(z_path + s * _source_z2(comp, z_src, base_mva))
            has_source[0] = True
            return
        if comp.type == "motor_synchronous":
            z_src = _motor_synchronous_impedance(comp, base_mva, v_kv)
            z1_list.append(z_path + s * z_src)
            z2_list.append(z_path + s * _source_z2(comp, z_src, base_mva))
            has_source[0] = True
            return
        if comp.type == "solar_pv":
            z_src = _solar_pv_impedance(comp, base_mva, c)
            z1_list.append(z_path + s * z_src)
            z2_list.append(z_path + s * z_src)
            has_source[0] = True
            return
        if comp.type == "battery":
            z_src = _battery_impedance(comp, base_mva, c)
            z1_list.append(z_path + s * z_src)
            z2_list.append(z_path + s * z_src)
            has_source[0] = True
            return
        if comp.type == "wind_turbine":
            z_src = _wind_turbine_impedance(comp, base_mva, c)
            z1_list.append(z_path + s * z_src)
            z2_list.append(z_path + s * z_src)
            has_source[0] = True
            return
        if comp.type in ("static_load", "distribution_board"):
            z_load = _static_load_full_impedance(comp, base_mva)
            if z_load is not None:
                z1_list.append(z_path + s * z_load)
                z2_list.append(z_path + s * z_load)
            z_mot, _mva = _static_load_motor_impedance(comp, base_mva)
            if z_mot is not None:
                z1_list.append(z_path + s * z_mot)
                z2_list.append(z_path + s * _source_z2(comp, z_mot, base_mva))
                has_source[0] = True
            if comp.type == "static_load":
                return
            # A distribution board also passes current through — continue
            # walking downstream (sub-boards, further loads/sources).

        z_element = complex(0, 0)
        v_next = v_kv
        rho_next = rho
        if comp.type == "bus":
            v_next = float(comp.props.get("voltage_kv", v_kv) or v_kv)
        elif comp.type in ("transformer", "autotransformer"):
            u_near, u_far = _transformer_rated_step(comp, v_kv)
            z_element = _transformer_impedance(comp, base_mva) * _zone_scale(u_near, rho, _v_start)
            v_next = _transformer_far_voltage(comp, v_kv)
            rho_next = rho * u_near / u_far
        elif comp.type == "cable":
            z_element = _cable_impedance(comp, base_mva, v_kv) * s
        elif comp.type in ("cb", "switch"):
            if comp.props.get("state", "closed") == "open":
                return
        elif comp.type == "fuse":
            pass

        for neighbor_id, _, remote_port in adjacency.get(comp_id, []):
            if neighbor_id != bus_id or comp_id == bus_id:
                walk(neighbor_id, z_path + z_element, path_visited, v_next, rho_next, remote_port)

    _bus_comp = components.get(bus_id)
    _v_start = float(_bus_comp.props.get("voltage_kv", 0.4 if _bus_comp.type == "distribution_board" else 11) or 11) if _bus_comp else 11.0
    # [F3] A distribution board at the load-side terminal carries its own
    # lumped load (and rotating fraction) — the walk starts at its
    # neighbours, so add them here or the break sees an open circuit.
    if _bus_comp is not None and _bus_comp.type == "distribution_board":
        z_load = _static_load_full_impedance(_bus_comp, base_mva)
        if z_load is not None:
            z1_list.append(z_load)
            z2_list.append(z_load)
        z_mot, _mva = _static_load_motor_impedance(_bus_comp, base_mva)
        if z_mot is not None:
            z1_list.append(z_mot)
            z2_list.append(z_mot)
            has_source[0] = True
    for neighbor_id, _, remote_port in adjacency.get(bus_id, []):
        walk(neighbor_id, complex(0, 0), {bus_id}, _v_start, 1.0, remote_port)

    return z1_list, z2_list, has_source[0], source_mva[0]


def _series_fault_break_thevenin(project: ProjectData, branch_id: str,
                                 voltage_factor: float = None) -> dict:
    """Shared preamble for the series (open-conductor) fault family: validate
    the target branch, split the network at the break, and collect the
    upstream/downstream sequence Thevenins plus the prefault compensation
    current. Used by ``run_open_conductor_analysis``,
    ``run_two_conductor_open_analysis`` and
    ``run_simultaneous_fault_analysis`` — see the first for the
    compensation-theorem theory.

    Returns a dict (not a dataclass — the simultaneous-fault engine also
    needs ``adjacency``/``components``/``bus_up``/``bus_down`` to build the
    shunt-fault side's Zbus, which the two standalone engines don't use).
    """
    from .loadflow import insert_implicit_load_buses, insert_junction_buses, run_load_flow

    # [CT1] Fault impedances with lines at 20 °C (IEC 60909-0 §2.4), like the
    # shunt study; the prefault load flow keeps operating temperatures.
    project_lf = insert_implicit_load_buses(insert_junction_buses(project))
    project = _lines_at_study_temperature(project, None)
    project = _fault_prepasses(project)   # [F2], [CR-F01]
    base_mva = project.baseMVA
    freq_hz = project.frequency or 50
    c_resolved = voltage_factor if (voltage_factor is not None and voltage_factor > 0) else C_MAX
    components = {c.id: c for c in project.components}

    branch = components.get(branch_id)
    if not branch:
        raise ValueError(f"Component '{branch_id}' not found.")
    if branch.type != "cable":
        raise ValueError("Series-fault analysis currently supports cable/feeder branches only.")

    touching = [w for w in project.wires if w.fromComponent == branch_id or w.toComponent == branch_id]
    if len(touching) != 2:
        raise ValueError("The selected branch must have exactly two connections (one per terminal) "
                          "to run series-fault analysis.")
    bus_ends = []
    for w in touching:
        other_id = w.toComponent if w.fromComponent == branch_id else w.fromComponent
        other = components.get(other_id)
        bus_ends.append(other)
    if any(b is None or b.type not in ("bus", "distribution_board") for b in bus_ends):
        raise ValueError("Both ends of the selected branch must connect directly to a bus or "
                          "distribution board for series-fault analysis.")
    busA, busB = bus_ends[0], bus_ends[1]

    # Network with the target branch's wires removed — splits the network
    # into the source-side and load-side pieces the break creates.
    wires_without_branch = [w for w in project.wires
                             if w.fromComponent != branch_id and w.toComponent != branch_id]
    adjacency = {}
    for w in wires_without_branch:
        adjacency.setdefault(w.fromComponent, []).append((w.toComponent, w.fromPort, w.toPort))
        adjacency.setdefault(w.toComponent, []).append((w.fromComponent, w.toPort, w.fromPort))

    warnings = []

    paths_a = _collect_source_paths(busA.id, components, adjacency, base_mva, c=c_resolved)
    paths_b = _collect_source_paths(busB.id, components, adjacency, base_mva, c=c_resolved)
    has_a, has_b = len(paths_a) > 0, len(paths_b) > 0

    if not has_a and not has_b:
        raise ValueError("No active source (utility/generator/motor) found feeding either side of "
                          "the selected branch — series-fault analysis requires a source.")
    elif has_a and has_b:
        z1a = _parallel_impedances([p["z_total"] for p in paths_a])
        z1b = _parallel_impedances([p["z_total"] for p in paths_b])
        if abs(z1a) <= abs(z1b):
            bus_up, bus_down, paths_up = busA, busB, paths_a
        else:
            bus_up, bus_down, paths_up = busB, busA, paths_b
        warnings.append(
            f"Both ends of '{branch.props.get('name', branch_id)}' have an active source — the "
            f"analysis uses the stiffer side ('{bus_up.props.get('name', bus_up.id)}') as the "
            f"driving EMF; the other side's own generation is represented only as an impedance "
            f"(independent multi-infeed superposition is not modelled).")
    elif has_a:
        bus_up, bus_down, paths_up = busA, busB, paths_a
    else:
        bus_up, bus_down, paths_up = busB, busA, paths_b

    v_kv_up = float(bus_up.props.get("voltage_kv", 0.4 if bus_up.type == "distribution_board" else 11) or 11)

    # Source-side (upstream) Thevenin — includes the branch's own impedance
    # (the open point is modelled at the branch's load-end terminal).
    z1_up_net = _parallel_impedances([p["z_total"] for p in paths_up])
    z2_up_net = _parallel_impedances([p.get("z2_total", p["z_total"]) for p in paths_up])
    z0_up_tuples = _collect_zero_seq_impedances(bus_up.id, components, adjacency, base_mva,
                                                c=c_resolved, freq_hz=freq_hz)
    z0_up_net = _parallel_impedances([t[0] for t in z0_up_tuples]) if z0_up_tuples else complex(1e10, 0)

    z_cable1 = _cable_impedance(branch, base_mva, v_kv_up)
    z_cable0 = _cable_z0(branch, base_mva, v_kv_up, freq_hz)

    zx1 = z1_up_net + z_cable1
    zx2 = z2_up_net + z_cable1  # cables are passive/symmetric: Z2 = Z1
    zx0 = z0_up_net + z_cable0

    # Load-side (downstream) Thevenin — active sources beyond bus_down PLUS
    # the passive load impedance (which is what actually completes the loop
    # when there is no downstream source).
    z1_down_list, z2_down_list, has_src_down, _src_mva_down = _collect_load_side_impedances(
        bus_down.id, components, adjacency, base_mva, c=c_resolved)
    zy1 = _parallel_impedances(z1_down_list)
    zy2 = _parallel_impedances(z2_down_list)
    z0_down_tuples = _collect_zero_seq_impedances(bus_down.id, components, adjacency, base_mva,
                                                  c=c_resolved, freq_hz=freq_hz)
    zy0 = _parallel_impedances([t[0] for t in z0_down_tuples]) if z0_down_tuples else complex(1e10, 0)

    if not z1_down_list:
        warnings.append(
            f"No load or downstream source found beyond '{bus_down.props.get('name', bus_down.id)}' "
            f"— the branch appears to feed a dead end, so little or no current is expected to flow "
            f"through the break.")

    za1 = zx1 + zy1
    za2 = zx2 + zy2
    za0 = zx0 + zy0

    # Prefault current through the branch, from an ordinary (un-broken)
    # load flow — the compensation-theorem driving quantity. Only the
    # MAGNITUDE matters (see module comment): with I_L taken as the 0°
    # reference, Za1/Za2/Za0 (pure impedances) carry all the phase
    # information needed for every downstream result.
    il_amps = 0.0
    try:
        lf = run_load_flow(project_lf, "newton_raphson")
        if not lf.converged:
            warnings.append("Prefault load flow did not converge — prefault current through the "
                            "branch is assumed zero, which UNDERSTATES the result.")
        else:
            bflow = next((b for b in lf.branches if b.elementId == branch_id), None)
            if bflow is not None:
                il_amps = bflow.i_amps
            else:
                warnings.append("Prefault load flow did not report a flow for this branch — "
                                "prefault current assumed zero, which UNDERSTATES the result.")
    except Exception as e:
        warnings.append(f"Prefault load flow failed ({e}) — prefault current through the branch "
                        "assumed zero, which UNDERSTATES the result.")

    i_base_ka = base_mva / (math.sqrt(3) * v_kv_up) if v_kv_up > 0 else 0.0
    il_pu = (il_amps / 1000.0) / i_base_ka if i_base_ka > 1e-12 else 0.0

    return {
        "branch": branch, "busA": busA, "busB": busB, "bus_up": bus_up, "bus_down": bus_down,
        "adjacency": adjacency, "components": components, "base_mva": base_mva, "freq_hz": freq_hz,
        "c_resolved": c_resolved, "v_kv_up": v_kv_up, "i_base_ka": i_base_ka,
        "il_amps": il_amps, "il_pu": il_pu,
        "zx1": zx1, "zx2": zx2, "zx0": zx0, "zy1": zy1, "zy2": zy2, "zy0": zy0,
        "za1": za1, "za2": za2, "za0": za0,
        "has_src_down": has_src_down, "warnings": warnings,
    }


def run_open_conductor_analysis(project: ProjectData, branch_id: str,
                                voltage_factor: float = None) -> "OpenConductorResults":
    """One-conductor-open (single-phasing) series fault analysis on a cable
    branch. See the module comment above for the theory and scope.

    Args:
        project: The project data.
        branch_id: id of the CABLE component whose conductor opens. Both
            ends must connect directly to a bus/distribution_board.
        voltage_factor: unused for the fault-current calculation itself
            (there is no shunt fault here) but accepted for signature
            symmetry with the other fault entry points.
    """
    from ..models.schemas import OpenConductorResults

    t = _series_fault_break_thevenin(project, branch_id, voltage_factor)
    branch, bus_up, bus_down = t["branch"], t["bus_up"], t["bus_down"]
    v_kv_up, base_mva, i_base_ka = t["v_kv_up"], t["base_mva"], t["i_base_ka"]
    zx1, zy1, zy2, zy0 = t["zx1"], t["zy1"], t["zy2"], t["zy0"]
    za1, za2, za0 = t["za1"], t["za2"], t["za0"]
    il_amps, il_pu = t["il_amps"], t["il_pu"]
    warnings = t["warnings"]
    has_src_down = t["has_src_down"]

    ea1 = complex(il_pu, 0.0) * za1
    za_sum = za2 + za0
    za2_par_za0 = (za2 * za0) / za_sum if abs(za_sum) > 1e-15 else complex(0, 0)
    denom = za1 + za2_par_za0
    ia1 = ea1 / denom if abs(denom) > 1e-12 else complex(0, 0)
    ia2 = -ia1 * za0 / za_sum if abs(za_sum) > 1e-15 else complex(0, 0)
    ia0 = -ia1 * za2 / za_sum if abs(za_sum) > 1e-15 else complex(0, 0)

    a_op = complex(-0.5, math.sqrt(3) / 2.0)
    ib = ia0 + a_op * a_op * ia1 + a_op * ia2
    ic = ia0 + a_op * ia1 + a_op * a_op * ia2

    # Downstream (load-side) bus sequence/phase voltages: Vn_k = Ia_k × Zy_k
    vn1, vn2, vn0 = ia1 * zy1, ia2 * zy2, ia0 * zy0
    van = vn0 + vn1 + vn2
    vbn = vn0 + a_op * a_op * vn1 + a_op * vn2
    vcn = vn0 + a_op * vn1 + a_op * a_op * vn2

    def _ka(i_pu):
        return round(abs(i_pu) * i_base_ka, 4)

    return OpenConductorResults(
        branch_id=branch_id,
        branch_name=branch.props.get("name", branch_id),
        source_bus_id=bus_up.id,
        source_bus_name=bus_up.props.get("name", bus_up.id),
        load_bus_id=bus_down.id,
        load_bus_name=bus_down.props.get("name", bus_down.id),
        voltage_kv=v_kv_up,
        base_mva=base_mva,
        prefault_current_a=round(il_amps, 2),
        z1_pu=[round(za1.real, 6), round(za1.imag, 6)],
        z2_pu=[round(za2.real, 6), round(za2.imag, 6)],
        z0_pu=[round(za0.real, 6), round(za0.imag, 6)],
        z1_source_pu=[round(zx1.real, 6), round(zx1.imag, 6)],
        z1_load_pu=[round(zy1.real, 6), round(zy1.imag, 6)],
        ia1_ka=_ka(ia1), ia2_ka=_ka(ia2), ia0_ka=_ka(ia0),
        ib_ka=_ka(ib), ic_ka=_ka(ic),
        ig_ka=round(3 * abs(ia0) * i_base_ka, 4),  # residual/ground current 3·Ia0
        negative_seq_pct=round(100.0 * abs(ia2) / max(abs(ia1), 1e-12), 2) if abs(ia1) > 1e-12 else 0.0,
        downstream_va_pu=round(abs(van), 4),
        downstream_vb_pu=round(abs(vbn), 4),
        downstream_vc_pu=round(abs(vcn), 4),
        has_downstream_source=has_src_down,
        warnings=warnings,
        method="Open conductor (Stevenson/Blackburn symmetrical-component series-fault method)",
    )


def run_two_conductor_open_analysis(project: ProjectData, branch_id: str,
                                    voltage_factor: float = None) -> "TwoConductorOpenResults":
    """Two-conductors-open (single-phasing-to-one-phase) series fault on a
    cable branch — the SAME family as ``run_open_conductor_analysis`` above,
    reusing all of its Thevenin-collection machinery, but with the OTHER
    sequence-network interconnection.

    Boundary conditions at the break (phase a stays closed, b and c open):
    Ib = Ic = 0 and ΔVa = 0 (the surviving conductor has no discontinuity).
    Substituting the standard phase→sequence relations shows this forces
    Ia1 = Ia2 = Ia0 identically — the THREE SEQUENCE NETWORKS IN SERIES,
    structurally identical to a bolted single-line-to-ground SHUNT fault
    (I1 = Ea1 / (Z1+Z2+Z0)), rather than the one-conductor-open engine's
    parallel Z2‖Z0 connection (which is instead the structural dual of an
    LLG shunt fault). This one-open/two-open ↔ LLG/SLG correspondence is
    the standard shunt/series fault duality (Anderson, "Analysis of Faulted
    Power Systems", ch.7; Blackburn & Domin ch.4).

    The driving EMF Ea1 = I_L,prefault × Za1 (compensation theorem) is
    UNCHANGED from the one-conductor-open derivation — it represents the
    open-circuit voltage a zero-impedance point carrying prefault current
    develops once cut, which does not depend on what boundary condition is
    subsequently imposed on the other two phases. Only the network
    interconnection (and therefore the resulting Ia1/Ia2/Ia0 relationship)
    differs.

    With Ia1=Ia2=Ia0 the phase decomposition collapses to Ib=Ic=0 exactly
    (algebraic identity, 1+a+a²=0) and Ia = 3·Ia1 — the single surviving
    phase carries the branch's entire remaining current. Ig = 3·Ia0 = Ia
    identically (KCL: with Ib=Ic=0 the residual current IS the phase-a
    current), and the negative-sequence fraction Ia2/Ia1 = 100% ALWAYS
    (forced by the boundary condition, not by network symmetry) — a
    downstream induction motor sees full single-phase-equivalent stress.

    Same scope restrictions as the one-conductor-open engine (one cable
    branch, both ends on a bus/distribution_board, radial removal splits
    the network in two; a source on both sides falls back to a documented
    single-infeed approximation).
    """
    from ..models.schemas import TwoConductorOpenResults

    t = _series_fault_break_thevenin(project, branch_id, voltage_factor)
    branch, bus_up, bus_down = t["branch"], t["bus_up"], t["bus_down"]
    v_kv_up, base_mva, i_base_ka = t["v_kv_up"], t["base_mva"], t["i_base_ka"]
    zx1, zy1, zy2, zy0 = t["zx1"], t["zy1"], t["zy2"], t["zy0"]
    za1, za2, za0 = t["za1"], t["za2"], t["za0"]
    il_amps, il_pu = t["il_amps"], t["il_pu"]
    warnings = t["warnings"]
    has_src_down = t["has_src_down"]

    ea1 = complex(il_pu, 0.0) * za1

    # Series connection (SLG-dual): Ia1 = Ia2 = Ia0.
    za_series = za1 + za2 + za0
    ia1 = ea1 / za_series if abs(za_series) > 1e-12 else complex(0, 0)
    ia2 = ia1
    ia0 = ia1

    ia = ia0 + ia1 + ia2  # = 3·Ia1, the sole surviving phase current

    # Downstream (load-side) bus sequence/phase voltages: Vn_k = Ia_k × Zy_k
    vn1, vn2, vn0 = ia1 * zy1, ia2 * zy2, ia0 * zy0
    a_op = complex(-0.5, math.sqrt(3) / 2.0)
    van = vn0 + vn1 + vn2
    vbn = vn0 + a_op * a_op * vn1 + a_op * vn2
    vcn = vn0 + a_op * vn1 + a_op * a_op * vn2

    def _ka(i_pu):
        return round(abs(i_pu) * i_base_ka, 4)

    return TwoConductorOpenResults(
        branch_id=branch_id,
        branch_name=branch.props.get("name", branch_id),
        source_bus_id=bus_up.id,
        source_bus_name=bus_up.props.get("name", bus_up.id),
        load_bus_id=bus_down.id,
        load_bus_name=bus_down.props.get("name", bus_down.id),
        voltage_kv=v_kv_up,
        base_mva=base_mva,
        prefault_current_a=round(il_amps, 2),
        z1_pu=[round(za1.real, 6), round(za1.imag, 6)],
        z2_pu=[round(za2.real, 6), round(za2.imag, 6)],
        z0_pu=[round(za0.real, 6), round(za0.imag, 6)],
        z1_source_pu=[round(zx1.real, 6), round(zx1.imag, 6)],
        z1_load_pu=[round(zy1.real, 6), round(zy1.imag, 6)],
        ia1_ka=_ka(ia1), ia2_ka=_ka(ia2), ia0_ka=_ka(ia0),
        ia_ka=_ka(ia),
        ig_ka=round(3 * abs(ia0) * i_base_ka, 4),  # residual current 3·Ia0 — identically equals Ia here
        negative_seq_pct=round(100.0 * abs(ia2) / max(abs(ia1), 1e-12), 2) if abs(ia1) > 1e-12 else 0.0,
        downstream_va_pu=round(abs(van), 4),
        downstream_vb_pu=round(abs(vbn), 4),
        downstream_vc_pu=round(abs(vcn), 4),
        has_downstream_source=has_src_down,
        warnings=warnings,
        method="Two-conductor-open (series dual of a bolted SLG shunt fault; Ia1=Ia2=Ia0)",
    )


def _series_boundary_rows(series_type):
    """3 boundary-condition rows (coeffs on [IF1,IF2,IF0,VF1,VF2,VF0], rhs)
    for the series (break) port of a simultaneous fault — see
    ``run_simultaneous_fault_analysis`` for the derivation."""
    if series_type == "open_conductor":
        return [
            ([1, 1, 1, 0, 0, 0], 0),   # IF1 + IF2 + IF0 = 0
            ([0, 0, 0, 1, -1, 0], 0),  # VF1 = VF2
            ([0, 0, 0, 0, 1, -1], 0),  # VF2 = VF0
        ]
    elif series_type == "two_conductor_open":
        return [
            ([1, -1, 0, 0, 0, 0], 0),  # IF1 = IF2
            ([0, 1, -1, 0, 0, 0], 0),  # IF2 = IF0
            ([0, 0, 0, 1, 1, 1], 0),   # VF1 + VF2 + VF0 = 0
        ]
    raise ValueError(f"Unknown series fault type '{series_type}' — expected "
                      "'open_conductor' or 'two_conductor_open'.")


def _shunt_boundary_rows(shunt_type):
    """3 boundary-condition rows (coeffs on [IP1,IP2,IP0,VP1,VP2,VP0], rhs)
    for the shunt-fault port of a simultaneous fault, bolted (Zf=0) — see
    ``run_simultaneous_fault_analysis`` for the derivation."""
    if shunt_type == "3phase":
        return [
            ([0, 0, 0, 1, 0, 0], 0),   # VP1 = 0
            ([0, 0, 0, 0, 1, 0], 0),   # VP2 = 0
            ([0, 0, 0, 0, 0, 1], 0),   # VP0 = 0
        ]
    elif shunt_type == "slg":
        return [
            ([1, -1, 0, 0, 0, 0], 0),  # IP1 = IP2
            ([1, 0, -1, 0, 0, 0], 0),  # IP1 = IP0
            ([0, 0, 0, 1, 1, 1], 0),   # VP1 + VP2 + VP0 = 0
        ]
    elif shunt_type == "ll":
        return [
            ([0, 0, 1, 0, 0, 0], 0),   # IP0 = 0
            ([1, 1, 0, 0, 0, 0], 0),   # IP1 + IP2 = 0
            ([0, 0, 0, 1, -1, 0], 0),  # VP1 = VP2
        ]
    elif shunt_type == "llg":
        return [
            ([1, 1, 1, 0, 0, 0], 0),   # IP1 + IP2 + IP0 = 0
            ([0, 0, 0, 1, -1, 0], 0),  # VP1 = VP2
            ([0, 0, 0, 0, 1, -1], 0),  # VP2 = VP0
        ]
    raise ValueError(f"Unknown shunt fault type '{shunt_type}' — expected "
                      "'3phase', 'slg', 'll' or 'llg'.")


def _solve_simultaneous_fault(za1, za2, za0, zp1, zp2, zp0, zfp1, zfp2, zfp0,
                              ea, ep, series_type, shunt_type):
    """Solve the coupled 12-equation boundary-value system for a series
    (break) fault at port F simultaneous with a shunt fault at port P, given
    each port's self-impedance, the transfer impedance between them, and
    each port's independent driving EMF (positive-sequence only). See
    ``run_simultaneous_fault_analysis`` for the full derivation.

    Unknowns (index order): IF1,IF2,IF0, VF1,VF2,VF0, IP1,IP2,IP0, VP1,VP2,VP0.
    Rows 0-5: the 2-port sequence-network KVL relations. Rows 6-8: the
    series-port boundary conditions. Rows 9-11: the shunt-port boundary
    conditions.
    """
    n = 12
    A = np.zeros((n, n), dtype=complex)
    b = np.zeros(n, dtype=complex)
    za = (za1, za2, za0)
    zp = (zp1, zp2, zp0)
    zfp = (zfp1, zfp2, zfp0)
    ea_seq = (ea, 0, 0)
    ep_seq = (ep, 0, 0)
    for s in range(3):
        row = 2 * s
        A[row, s] = za[s]        # IF,s coefficient
        A[row, 3 + s] = 1        # VF,s coefficient
        A[row, 6 + s] = zfp[s]   # IP,s coefficient
        b[row] = ea_seq[s]
        row = 2 * s + 1
        A[row, s] = zfp[s]       # IF,s coefficient
        A[row, 6 + s] = zp[s]    # IP,s coefficient
        A[row, 9 + s] = 1        # VP,s coefficient
        b[row] = ep_seq[s]
    row = 6
    for coeffs, rhs in _series_boundary_rows(series_type):
        for i, c in enumerate(coeffs):
            A[row, i] = c
        b[row] = rhs
        row += 1
    for coeffs, rhs in _shunt_boundary_rows(shunt_type):
        for i, c in enumerate(coeffs):
            A[row, 6 + i] = c
        b[row] = rhs
        row += 1
    x = np.linalg.solve(A, b)
    return tuple(complex(v) for v in x)


def run_simultaneous_fault_analysis(project: ProjectData, branch_id: str, series_type: str,
                                    shunt_bus_id: str, shunt_type: str,
                                    voltage_factor: float = None) -> "SimultaneousFaultResults":
    """Simultaneous series (open-conductor) + shunt fault at two DIFFERENT
    network locations — an open conductor coincident with a ground/phase
    fault elsewhere in the network. The two shipped series-fault engines
    (``run_open_conductor_analysis``, ``run_two_conductor_open_analysis``)
    each model a SINGLE fault point via a one-port Thevenin/compensation
    representation; a second, independent fault elsewhere is coupled to the
    first through the network's sequence TRANSFER impedance, which needs a
    genuinely different (2-port) representation (Anderson, "Analysis of
    Faulted Power Systems", ch. 8; Blackburn & Domin, "Protective Relaying",
    ch. 4).

    Both fault points are bus-level: the series fault's own scope
    restriction already requires both branch terminals to sit on a
    bus/distribution_board (see ``_series_fault_break_thevenin``), and the
    shunt fault point is a bus by definition — so no new network primitive
    is needed beyond a 2-node reduction of the existing per-sequence bus
    admittance network (``_build_bus_network`` / ``_nodal_zbus_multi``).

    Scope (matches the two existing series engines): radial only. The
    target branch's removal must split the network into two pieces, and the
    shunt-fault bus must be reachable from exactly one of them. A shunt bus
    reachable from BOTH sides (still meshed after the branch is removed)
    falls back to the source side with a warning — the same
    approximate-and-warn precedent the two standalone engines already use
    for a branch fed from both ends.

    Driving sources are each engine's own convention, kept independent and
    combined by superposition on the SAME passive (all real EMFs zeroed)
    network — the series break is driven by the compensation-theorem EMF
    ``Ea = I_L,prefault × Za1`` (unchanged from the two standalone engines);
    the shunt fault is driven by the IEC-60909-style equivalent voltage
    source ``Ep = c × 1.0 pu`` (unchanged from ``run_fault_analysis``'s own
    SLG/LL/LLG formulas). Keeping each fault's native convention — rather
    than inventing a third hybrid — is what makes the electrically-decoupled
    limit (Z_FP → 0) reproduce the two standalone engines exactly, which is
    the primary regression-test correctness gate for this engine (the
    boundary-condition tables in ``_series_boundary_rows``/
    ``_shunt_boundary_rows`` aren't independently hand-verified against a
    textbook worked example).

    Args:
        project: The project data.
        branch_id: id of the CABLE component whose conductor(s) open. Both
            ends must connect directly to a bus/distribution_board.
        series_type: "open_conductor" (one phase opens) or
            "two_conductor_open" (two phases open).
        shunt_bus_id: id of the bus/distribution_board where the
            simultaneous shunt fault occurs — must be a DIFFERENT location
            from the branch's own terminals (use the standalone engines for
            a fault at the break itself).
        shunt_type: "3phase", "slg", "ll" or "llg". Bolted (no fault
            impedance) — matches all other engines in this family.
        voltage_factor: IEC 60909 voltage factor c for the shunt-fault
            driving source; None → C_MAX (1.10).
    """
    from ..models.schemas import SimultaneousFaultResults

    if series_type not in ("open_conductor", "two_conductor_open"):
        raise ValueError("series_type must be 'open_conductor' or 'two_conductor_open'.")
    if shunt_type not in ("3phase", "slg", "ll", "llg"):
        raise ValueError("shunt_type must be '3phase', 'slg', 'll' or 'llg'.")
    if shunt_bus_id == branch_id:
        raise ValueError("The shunt fault must be at a bus, not on the series-fault branch itself.")

    t = _series_fault_break_thevenin(project, branch_id, voltage_factor)
    branch, bus_up, bus_down = t["branch"], t["bus_up"], t["bus_down"]
    components, adjacency = t["components"], t["adjacency"]
    base_mva, freq_hz, c_resolved = t["base_mva"], t["freq_hz"], t["c_resolved"]
    v_kv_up, i_base_ka = t["v_kv_up"], t["i_base_ka"]
    za1, za2, za0 = t["za1"], t["za2"], t["za0"]
    il_amps, il_pu = t["il_amps"], t["il_pu"]
    warnings = list(t["warnings"])
    has_src_down = t["has_src_down"]

    shunt_bus = components.get(shunt_bus_id)
    if shunt_bus is None or shunt_bus.type not in ("bus", "distribution_board"):
        raise ValueError("The shunt-fault location must be a bus or distribution board.")

    # Bus set for the Zbus reduction must come from the SAME (implicit-load-
    # bus-augmented) component set _series_fault_break_thevenin already
    # built, not the caller's raw project.components — insert_implicit_load_
    # buses returns a copy rather than mutating in place.
    all_buses = [c for c in components.values()
                 if c.type in ("bus", "distribution_board")
                 and str(c.props.get("system", "ac")).lower() != "dc"]

    net = _build_bus_network(all_buses, components, adjacency, base_mva, c_resolved, freq_hz=freq_hz)
    bus_ids = net["bus_ids"]
    shunts1 = {bid: [x[0] for x in lst] for bid, lst in net["shunts12"].items()}
    shunts2 = {bid: [x[1] for x in lst] for bid, lst in net["shunts12"].items()}

    zbus_up1 = _nodal_zbus_multi(bus_ids, net["branches1"], shunts1, [bus_up.id, shunt_bus_id])
    zbus_down1 = _nodal_zbus_multi(bus_ids, net["branches1"], shunts1, [bus_down.id, shunt_bus_id])
    if zbus_up1 is not None and zbus_down1 is not None:
        warnings.append(
            "The network remains meshed after removing the series-fault branch (the shunt-fault "
            "bus is reachable from both the source and load side) — the source/load Thevenin split "
            "at the break is an approximation in this case; defaulting to the source side for the "
            "coupling calculation.")
        attach_bus, zbus1 = bus_up, zbus_up1
    elif zbus_up1 is not None:
        attach_bus, zbus1 = bus_up, zbus_up1
    elif zbus_down1 is not None:
        attach_bus, zbus1 = bus_down, zbus_down1
    else:
        raise ValueError(
            f"'{shunt_bus.props.get('name', shunt_bus_id)}' is not reachable from either side of "
            f"the break at '{branch.props.get('name', branch_id)}' — check network connectivity.")

    zbus2 = _nodal_zbus_multi(bus_ids, net["branches1"], shunts2, [attach_bus.id, shunt_bus_id])
    zbus0 = _nodal_zbus_multi(bus_ids, net["branches0"], net["shunts0"], [attach_bus.id, shunt_bus_id])

    zp1, zfp1 = zbus1[shunt_bus_id][shunt_bus_id], zbus1[attach_bus.id][shunt_bus_id]
    if zbus2 is not None:
        zp2, zfp2 = zbus2[shunt_bus_id][shunt_bus_id], zbus2[attach_bus.id][shunt_bus_id]
    else:
        zp2, zfp2 = zp1, zfp1  # defensive — same topology/source-presence as seq1, shouldn't diverge

    if zbus0 is not None:
        zp0, zfp0 = zbus0[shunt_bus_id][shunt_bus_id], zbus0[attach_bus.id][shunt_bus_id]
    else:
        zp0, zfp0 = complex(1e10, 0), complex(0, 0)
        warnings.append(
            f"No zero-sequence path found to '{shunt_bus.props.get('name', shunt_bus_id)}' from the "
            f"break (isolating transformer winding, ungrounded source, or no source in that side's "
            f"zero-sequence network) — treated as an open zero-sequence circuit there (no coupling).")

    shunt_v_kv = float(shunt_bus.props.get("voltage_kv", 0.4 if shunt_bus.type == "distribution_board" else 11) or 11)
    ea = complex(il_pu, 0.0) * za1
    ep = complex(c_resolved, 0.0)

    # [F1] Sign of the coupling term. The series-port current IF leaves the
    # branch-removed network at bus_up and re-enters it at bus_down, so the
    # break voltage and the shunt-bus voltage couple through (Z_up,P − Z_down,P).
    # With the network split radially only one of those is nonzero: +Z_up,P
    # for a shunt bus on the source side, −Z_down,P on the load side. Using +
    # for both left a downstream shunt fault with the wrong relative phase
    # between the break EMF and the shunt EMF (break current ~18 % low).
    # Invisible with zero prefault current — the series-port boundary
    # conditions are invariant under (IF, VF) → (−IF, −VF).
    k_sign = 1.0 if attach_bus.id == bus_up.id else -1.0
    try:
        if1, if2, if0, vf1, vf2, vf0, ip1, ip2, ip0, vp1, vp2, vp0 = _solve_simultaneous_fault(
            za1, za2, za0, zp1, zp2, zp0, k_sign * zfp1, k_sign * zfp2, k_sign * zfp0,
            ea, ep, series_type, shunt_type)
    except np.linalg.LinAlgError:
        raise ValueError("Simultaneous fault linear system is singular — check for a zero-impedance "
                          "path between the break and the shunt fault, or a missing source reference.")

    a_op = complex(-0.5, math.sqrt(3) / 2.0)

    def _phase_currents(i1, i2, i0):
        ia = i0 + i1 + i2
        ib = i0 + a_op * a_op * i1 + a_op * i2
        ic = i0 + a_op * i1 + a_op * a_op * i2
        return ia, ib, ic

    ifa, ifb, ifc = _phase_currents(if1, if2, if0)
    ipa, ipb, ipc = _phase_currents(ip1, ip2, ip0)

    def _ka(z):
        return round(abs(z) * i_base_ka, 4)

    i_base_ka_p = base_mva / (math.sqrt(3) * shunt_v_kv) if shunt_v_kv > 0 else 0.0

    def _ka_p(z):
        return round(abs(z) * i_base_ka_p, 4)

    return SimultaneousFaultResults(
        branch_id=branch_id,
        branch_name=branch.props.get("name", branch_id),
        series_type=series_type,
        source_bus_id=bus_up.id,
        source_bus_name=bus_up.props.get("name", bus_up.id),
        load_bus_id=bus_down.id,
        load_bus_name=bus_down.props.get("name", bus_down.id),
        voltage_kv=v_kv_up,
        prefault_current_a=round(il_amps, 2),
        ia1_ka=_ka(if1), ia2_ka=_ka(if2), ia0_ka=_ka(if0),
        ib_ka=_ka(ifb) if series_type == "open_conductor" else 0.0,
        ic_ka=_ka(ifc) if series_type == "open_conductor" else 0.0,
        ia_ka=_ka(ifa) if series_type == "two_conductor_open" else 0.0,
        ig_ka=round(3 * abs(if0) * i_base_ka, 4),
        negative_seq_pct=round(100.0 * abs(if2) / max(abs(if1), 1e-12), 2) if abs(if1) > 1e-12 else 0.0,
        shunt_bus_id=shunt_bus_id,
        shunt_bus_name=shunt_bus.props.get("name", shunt_bus_id),
        shunt_type=shunt_type,
        shunt_voltage_kv=shunt_v_kv,
        ip1_ka=_ka_p(ip1), ip2_ka=_ka_p(ip2), ip0_ka=_ka_p(ip0),
        ipa_ka=_ka_p(ipa), ipb_ka=_ka_p(ipb), ipc_ka=_ka_p(ipc),
        ig_shunt_ka=round(3 * abs(ip0) * i_base_ka_p, 4),
        base_mva=base_mva,
        za1_pu=[round(za1.real, 6), round(za1.imag, 6)],
        za2_pu=[round(za2.real, 6), round(za2.imag, 6)],
        za0_pu=[round(za0.real, 6), round(za0.imag, 6)],
        zp1_pu=[round(zp1.real, 6), round(zp1.imag, 6)],
        zp2_pu=[round(zp2.real, 6), round(zp2.imag, 6)],
        zp0_pu=[round(zp0.real, 6), round(zp0.imag, 6)],
        zfp1_pu=[round(zfp1.real, 6), round(zfp1.imag, 6)],
        zfp2_pu=[round(zfp2.real, 6), round(zfp2.imag, 6)],
        zfp0_pu=[round(zfp0.real, 6), round(zfp0.imag, 6)],
        has_downstream_source=has_src_down,
        warnings=warnings,
        method="Simultaneous series+shunt fault (2-port coupled sequence-network compensation method)",
    )
