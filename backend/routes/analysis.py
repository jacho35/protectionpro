"""Analysis routes — fault analysis, load flow, arc flash, cable sizing,
motor starting, equipment duty check, load diversity, grounding system,
and study manager."""

import functools
import traceback
from typing import List, Optional, Union
from fastapi import APIRouter, HTTPException, Query
from fastapi.routing import APIRoute
from pydantic import BaseModel, Field
from ..models.schemas import ProjectData, FaultResults, LoadFlowResults, ArcFlashResults, DCArcFlashResults, UnbalancedLoadFlowResults, AdmdRequest, AdmdResults, ReticEarthRequest, ReticLvDesignRequest, ReticMotorStartRequest, StreetLightingRequest, StreetLightingSplitRequest, RoadLightingRequest, RoadPlanRequest, RoomLightingRequest, ReluxReferenceRequest, AreaLightingRequest, SportsLightingRequest, ObtrusiveLightRequest, EmergencyLightingRequest, PhotometryFileRequest, GenericOpticRequest, LightningRiskRequest, LightningRiskResult, RacewayRequest, RacewayResults, DCLoadFlowResults, DCShortCircuitResults, LoadFlowCasesRequest, LoadFlowCasesResults, VoltageStabilityRequest, VoltageStabilityResults, ContingencyRequest, ContingencyResults, TimeSeriesLoadFlowRequest, TimeSeriesLoadFlowResults, HarmonicsResults, FrequencyScanRequest, FrequencyScanResults, BatterySizingRequest, BatterySizingResults, OPFRequest, OPFResults, ReliabilityResults, FilterSizingRequest, FilterSizingResults, CapacitorPlacementRequest, CapacitorPlacementResults, FlickerAnalysisRequest, FlickerAnalysisResults, HostingCapacityRequest, HostingCapacityResults, OpenConductorResults, TwoConductorOpenResults, SimultaneousFaultResults, WennerTestRequest, WennerTestResults
from ..analysis.loadflow_cases import run_loadflow_cases
from ..analysis.voltage_stability import run_voltage_stability
from ..analysis.contingency import run_contingency
from ..analysis.timeseries_loadflow import run_timeseries_loadflow
from ..analysis.harmonics import run_harmonics
from ..analysis.frequency_scan import run_frequency_scan
from ..analysis.battery_sizing import run_battery_sizing
from ..analysis import solar_pv
from ..analysis.pv_data import PV_INVERTERS, PV_MODULES, DEFAULT_LOSSES
from ..analysis.solar_irradiance_data import CITIES as SOLAR_CITIES, SOURCE_NOTE as SOLAR_NOTE
from ..analysis.optimal_powerflow import run_opf
from ..analysis.reliability import run_reliability
from ..analysis.filter_sizing import run_filter_sizing
from ..analysis.capacitor_placement import run_capacitor_placement
from ..analysis.flicker import run_flicker_analysis
from ..analysis.hosting_capacity import run_hosting_capacity
from ..analysis.admd import run_admd
from ..analysis.retic_earth import run_retic_earth_check
from ..analysis.retic_lv_design import run_retic_lv_design
from ..analysis.retic_mv_design import design_mv
from ..analysis.building_circuits import design_circuits
from ..analysis.fixes import propose_fixes, fix_all
from ..analysis.retic_motor_start import run_retic_motor_start
from ..analysis.street_lighting import run_street_lighting, split_strings
from ..analysis.road_lighting import run_road_lighting
from ..analysis.road_plan import conflict_contributions, run_road_plan
from ..analysis.room_lighting import run_room_lighting, suggest_layout
from ..analysis.relux_reference import parse_relux_pdf
from ..analysis.area_lighting import run_area_lighting, suggest_area_layout
from ..analysis.emergency_lighting import run_emergency_lighting
from ..analysis.sports_lighting import run_sports_lighting, optimise_aiming
from ..analysis.sports_aiming import compare as compare_aiming
from ..analysis.obtrusive_light import run_obtrusive_light
from ..analysis.photometry import parse_photometry, generic_optic, GENERIC_OPTICS, INDOOR_OPTICS
from ..analysis.lightning_risk import run_lightning_risk
from ..analysis.raceway import run_raceway_analysis
from ..analysis.backup_autonomy import run_backup_autonomy
from ..analysis.fault import (
    run_fault_analysis, run_open_conductor_analysis, run_two_conductor_open_analysis,
    run_simultaneous_fault_analysis,
)
from ..analysis.fault_ansi import run_ansi_fault_analysis
from ..analysis.loadflow import run_load_flow
from ..analysis.unbalanced_loadflow import run_unbalanced_load_flow
from ..analysis.dc_loadflow import run_dc_load_flow
from ..analysis.dc_shortcircuit import run_dc_short_circuit
from ..analysis.arcflash import run_arc_flash
from ..analysis.dc_arcflash import run_dc_arc_flash
from ..analysis.cable_sizing import run_cable_sizing
from ..analysis.db_circuit_check import run_db_circuit_check, size_db_cables
from ..analysis.motor_starting import run_motor_starting
from ..analysis.dynamic_motor_starting import run_dynamic_motor_starting
from ..analysis.transient_stability import run_transient_stability
from ..analysis.duty_check import run_duty_check
from ..analysis.load_diversity import run_load_diversity
from ..analysis.grounding_system import run_grounding_analysis, interpret_wenner_test
from ..analysis.study_manager import run_study_manager
from ..analysis.changeover import expand_changeovers
from ..analysis.offpage import expand_offpage_links


def _with_changeovers_expanded(endpoint):
    """Rewrite changeover switches (3 terminals) into the 2-terminal devices
    every engine understands, and join linked off-page connectors, before the
    endpoint sees the project — see analysis/changeover.py and offpage.py.
    Signature is preserved for FastAPI."""
    @functools.wraps(endpoint)
    def wrapper(*args, **kwargs):
        kwargs = {k: expand_offpage_links(expand_changeovers(v)) if isinstance(v, ProjectData) else v
                  for k, v in kwargs.items()}
        return endpoint(*args, **kwargs)
    return wrapper


class _AnalysisRoute(APIRoute):
    def __init__(self, path, endpoint, **kwargs):
        super().__init__(path, _with_changeovers_expanded(endpoint), **kwargs)


router = APIRouter(prefix="/analysis", tags=["analysis"], route_class=_AnalysisRoute)


@router.post("/fault", response_model=FaultResults)
def fault_analysis(data: ProjectData):
    """Run IEC 60909 short-circuit analysis."""
    try:
        return run_fault_analysis(data, fault_bus_id=data.faultBusId, fault_type=data.faultType,
                                  voltage_factor=data.voltageFactor,
                                  conductor_temperature_c=data.conductorTemperatureC)
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Fault analysis error: {e}")


@router.post("/open-conductor", response_model=OpenConductorResults)
def open_conductor(data: ProjectData):
    """Run one-conductor-open (single-phasing) series fault analysis on the
    cable branch identified by data.openConductorBranchId."""
    if not data.openConductorBranchId:
        raise HTTPException(status_code=400, detail="openConductorBranchId is required.")
    try:
        return run_open_conductor_analysis(data, data.openConductorBranchId,
                                           voltage_factor=data.voltageFactor)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Open-conductor analysis error: {e}")


@router.post("/two-conductor-open", response_model=TwoConductorOpenResults)
def two_conductor_open(data: ProjectData):
    """Run two-conductors-open series fault analysis on the cable branch
    identified by data.twoConductorOpenBranchId."""
    if not data.twoConductorOpenBranchId:
        raise HTTPException(status_code=400, detail="twoConductorOpenBranchId is required.")
    try:
        return run_two_conductor_open_analysis(data, data.twoConductorOpenBranchId,
                                               voltage_factor=data.voltageFactor)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Two-conductor-open analysis error: {e}")


@router.post("/simultaneous-fault", response_model=SimultaneousFaultResults)
def simultaneous_fault(data: ProjectData):
    """Run a simultaneous series (open-conductor) + shunt fault analysis:
    the branch identified by data.simultaneousFaultBranchId opens
    (data.simultaneousFaultSeriesType) at the same time as a shunt fault
    (data.simultaneousFaultShuntType) occurs at
    data.simultaneousFaultBusId, elsewhere in the network."""
    if not data.simultaneousFaultBranchId:
        raise HTTPException(status_code=400, detail="simultaneousFaultBranchId is required.")
    if not data.simultaneousFaultSeriesType:
        raise HTTPException(status_code=400, detail="simultaneousFaultSeriesType is required.")
    if not data.simultaneousFaultBusId:
        raise HTTPException(status_code=400, detail="simultaneousFaultBusId is required.")
    if not data.simultaneousFaultShuntType:
        raise HTTPException(status_code=400, detail="simultaneousFaultShuntType is required.")
    try:
        return run_simultaneous_fault_analysis(
            data, data.simultaneousFaultBranchId, data.simultaneousFaultSeriesType,
            data.simultaneousFaultBusId, data.simultaneousFaultShuntType,
            voltage_factor=data.voltageFactor)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Simultaneous fault analysis error: {e}")


@router.post("/loadflow", response_model=LoadFlowResults)
def load_flow(data: ProjectData):
    """Run power flow analysis (Newton-Raphson or Gauss-Seidel)."""
    try:
        method = data.loadFlowMethod or "newton_raphson"
        return run_load_flow(data, method)
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Load flow error: {e}")


@router.post("/loadflow-cases", response_model=LoadFlowCasesResults)
def loadflow_cases(data: LoadFlowCasesRequest):
    """Run load flow across several named network cases (Load Flow Study
    Manager) plus the current network, and summarise each for comparison."""
    try:
        method = data.loadFlowMethod or "newton_raphson"
        results = run_loadflow_cases(data, data.cases, method, data.includeCurrent)
        return LoadFlowCasesResults(cases=results, method=method)
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Load flow cases error: {e}")


@router.post("/voltage-stability", response_model=VoltageStabilityResults)
def voltage_stability(data: VoltageStabilityRequest):
    """Run steady-state voltage stability — P-V nose curves, loadability margin,
    and a Q-V reactive-margin curve at the weakest (or requested) bus."""
    try:
        method = data.loadFlowMethod or "newton_raphson"
        kwargs = {}
        if data.qv_bus_id:
            kwargs["qv_bus_id"] = data.qv_bus_id
        if data.step is not None:
            kwargs["step"] = data.step
        if data.lambda_max is not None:
            kwargs["lambda_max"] = data.lambda_max
        if data.v_floor is not None:
            kwargs["v_floor"] = data.v_floor
        return run_voltage_stability(data, method, **kwargs)
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Voltage stability error: {e}")


@router.post("/contingency", response_model=ContingencyResults)
def contingency(data: ContingencyRequest):
    """Run N-1 (and optionally N-2) contingency screening — flag thermal
    overloads, voltage violations and loss of supply for each element outage."""
    try:
        method = data.loadFlowMethod or "newton_raphson"
        kwargs = {"include_n2": data.include_n2}
        if data.v_min is not None:
            kwargs["v_min"] = data.v_min
        if data.v_max is not None:
            kwargs["v_max"] = data.v_max
        if data.loading_limit_pct is not None:
            kwargs["loading_limit_pct"] = data.loading_limit_pct
        if data.max_contingencies is not None:
            kwargs["max_contingencies"] = data.max_contingencies
        return run_contingency(data, method, **kwargs)
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Contingency analysis error: {e}")


@router.post("/timeseries-loadflow", response_model=TimeSeriesLoadFlowResults)
def timeseries_loadflow(data: TimeSeriesLoadFlowRequest):
    """Run the quasi-dynamic time-series load flow — the existing solver
    re-run over a 24 h / 8760 h load & generation profile, with BESS state of
    charge and OLTC tap position carried forward between steps."""
    try:
        method = data.loadFlowMethod or "newton_raphson"
        kwargs = {}
        if data.horizon_hours is not None:
            kwargs["horizon_hours"] = data.horizon_hours
        if data.step_minutes is not None:
            kwargs["step_minutes"] = data.step_minutes
        if data.default_profile:
            kwargs["default_profile"] = data.default_profile
        if data.profile_overrides:
            kwargs["profile_overrides"] = data.profile_overrides
        if data.v_min is not None:
            kwargs["v_min"] = data.v_min
        if data.v_max is not None:
            kwargs["v_max"] = data.v_max
        if data.loading_limit_pct is not None:
            kwargs["loading_limit_pct"] = data.loading_limit_pct
        return run_timeseries_loadflow(data, method, **kwargs)
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Time-series load flow error: {e}")


@router.post("/harmonics", response_model=HarmonicsResults)
def harmonics(data: ProjectData):
    """Run harmonic penetration analysis — VFDs modelled as harmonic current
    sources, per-bus voltage THD and PCC current TDD checked against IEEE 519."""
    try:
        method = data.loadFlowMethod or "newton_raphson"
        return run_harmonics(data, method)
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Harmonic analysis error: {e}")


@router.post("/frequency-scan", response_model=FrequencyScanResults)
def frequency_scan(data: FrequencyScanRequest):
    """Run the impedance-vs-frequency sweep — per-bus driving-point |Z(h)| on
    the harmonic network model, with parallel/series resonance identification."""
    try:
        kwargs = {}
        if data.scan_bus_ids:
            kwargs["bus_ids"] = data.scan_bus_ids
        if data.h_max is not None:
            kwargs["h_max"] = data.h_max
        if data.h_step is not None:
            kwargs["h_step"] = data.h_step
        return run_frequency_scan(data, **kwargs)
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Frequency scan error: {e}")


@router.post("/opf", response_model=OPFResults)
def optimal_power_flow(data: OPFRequest):
    """Optimal power flow — merit-order economic dispatch by marginal cost +
    greedy discrete Volt/VAR optimization (caps / taps / setpoints)."""
    try:
        kwargs = {"method": data.loadFlowMethod or "newton_raphson"}
        for f in ("objective", "v_min", "v_max", "loading_limit_pct",
                  "use_dispatch", "use_capacitors", "use_taps",
                  "use_setpoints", "max_moves"):
            v = getattr(data, f)
            if v is not None:
                kwargs[f] = v
        return run_opf(data, **kwargs)
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"OPF error: {e}")


@router.post("/filter-sizing", response_model=FilterSizingResults)
def filter_sizing(data: FilterSizingRequest):
    """Size single-tuned passive harmonic filters to meet IEEE 519, verified
    by re-running the harmonic penetration study with the design in place."""
    try:
        kwargs = {"method": data.loadFlowMethod or "newton_raphson"}
        if data.filter_bus_id:
            kwargs["bus_id"] = data.filter_bus_id
        if data.total_kvar is not None:
            kwargs["total_kvar"] = data.total_kvar
        if data.quality_factor is not None:
            kwargs["quality_factor"] = data.quality_factor
        if data.max_branches is not None:
            kwargs["max_branches"] = data.max_branches
        return run_filter_sizing(data, **kwargs)
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Filter sizing error: {e}")


@router.post("/capacitor-placement", response_model=CapacitorPlacementResults)
def capacitor_placement(data: CapacitorPlacementRequest):
    """Optimal capacitor placement — greedy loss-sensitivity placement of
    standard bank units, each trial scored by a full load-flow solve."""
    try:
        kwargs = {"method": data.loadFlowMethod or "newton_raphson"}
        if data.candidate_bus_ids:
            kwargs["bus_ids"] = data.candidate_bus_ids
        for f in ("unit_kvar", "max_kvar_per_bus", "max_total_kvar",
                  "v_min", "v_max"):
            v = getattr(data, f)
            if v is not None:
                kwargs[f] = v
        return run_capacitor_placement(data, **kwargs)
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500,
                            detail=f"Capacitor placement error: {e}")


@router.post("/flicker", response_model=FlickerAnalysisResults)
def flicker_analysis(data: FlickerAnalysisRequest):
    """Voltage flicker screening (IEC 61000-3-3 / IEC 61000-4-15) — Pst/Plt
    planning-level estimate for motors flagged with a repetitive starting
    rate, from a rigorous Thevenin relative-voltage-change calculation."""
    try:
        kwargs = {}
        for f in ("pst_limit", "plt_limit", "shape_factor", "d_anchor_pct", "exponent"):
            v = getattr(data, f)
            if v is not None:
                kwargs[f] = v
        return run_flicker_analysis(data, **kwargs)
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Flicker analysis error: {e}")


@router.post("/hosting-capacity", response_model=HostingCapacityResults)
def hosting_capacity(data: HostingCapacityRequest):
    """Nodal hosting capacity — maximum unity-pf PV interconnection at each
    candidate bus before a voltage-rise, thermal-overload or fault-level /
    protection limit is hit (sweep-then-bisect DER injection search, LF-scored,
    then Fault Analysis + Duty Check re-run at the discovered capacity)."""
    try:
        kwargs = {}
        if data.candidate_bus_ids:
            kwargs["bus_ids"] = data.candidate_bus_ids
        if data.fault_screen is not None:
            kwargs["fault_screen"] = bool(data.fault_screen)
        for req_field, kw in (("hc_power_factor", "power_factor"),
                              ("v_min", "v_min"), ("v_max", "v_max"),
                              ("loading_limit_pct", "loading_limit_pct"),
                              ("step_mw", "step_mw"),
                              ("max_mw_per_bus", "max_mw_per_bus"),
                              ("fault_rise_limit_pct", "fault_rise_limit_pct"),
                              ("der_share_limit_pct", "der_share_limit_pct")):
            v = getattr(data, req_field)
            if v is not None:
                kwargs[kw] = v
        return run_hosting_capacity(data, **kwargs)
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500,
                            detail=f"Hosting capacity error: {e}")


@router.post("/reliability", response_model=ReliabilityResults)
def reliability(data: ProjectData):
    """Distribution reliability — SAIDI/SAIFI/MAIFI (IEEE 1366) via
    analytical FMEA over source-connectivity outages."""
    try:
        return run_reliability(data)
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Reliability error: {e}")


@router.post("/battery-sizing", response_model=BatterySizingResults)
def battery_sizing(data: BatterySizingRequest):
    """Size a battery for a duty cycle (IEEE 485-style factors) and simulate
    the discharge (SoC + terminal voltage vs time, per-chemistry model)."""
    try:
        kwargs = {}
        if data.battery_id:
            kwargs["battery_id"] = data.battery_id
        if data.duty_cycle is not None:
            kwargs["duty_cycle"] = data.duty_cycle
        if data.aging_factor is not None:
            kwargs["aging_factor"] = data.aging_factor
        if data.design_margin is not None:
            kwargs["design_margin"] = data.design_margin
        if data.temperature_c is not None:
            kwargs["temperature_c"] = data.temperature_c
        if data.autonomy_target_min is not None:
            kwargs["autonomy_target_min"] = data.autonomy_target_min
        return run_battery_sizing(data, **kwargs)
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Battery sizing error: {e}")


@router.post("/unbalanced-loadflow", response_model=UnbalancedLoadFlowResults)
def unbalanced_load_flow(data: ProjectData):
    """Run three-phase unbalanced load flow using symmetrical component method."""
    try:
        method = data.loadFlowMethod or "newton_raphson"
        return run_unbalanced_load_flow(data, method)
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Unbalanced load flow error: {e}")


@router.post("/dc-loadflow", response_model=DCLoadFlowResults)
def dc_load_flow(data: ProjectData):
    """Run DC load flow (resistive nodal solve) on the DC bus network."""
    try:
        return run_dc_load_flow(data)
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"DC load flow error: {e}")


@router.post("/dc-shortcircuit", response_model=DCShortCircuitResults)
def dc_short_circuit(data: ProjectData):
    """Run DC short-circuit analysis (IEC 61660-1) on the DC bus network."""
    try:
        return run_dc_short_circuit(data, fault_bus_id=data.faultBusId)
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"DC short circuit error: {e}")


@router.post("/arcflash", response_model=ArcFlashResults)
def arc_flash(data: ProjectData):
    """Run IEEE 1584 arc flash analysis (2002 or 2018, selectable per bus).

    Requires fault analysis data. Runs fault analysis first if needed.
    """
    try:
        fault_results = run_fault_analysis(data, fault_bus_id=None, fault_type=None)
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Fault analysis (pre-arc-flash) error: {e}")

    try:
        return run_arc_flash(data, fault_results)
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Arc flash analysis error: {e}")


@router.post("/dc-arcflash", response_model=DCArcFlashResults)
def dc_arc_flash(data: ProjectData):
    """Run DC arc flash per Stokes & Oppenlander on every DC bus, with the DC
    bolted fault current from the IEC 61660-1 short-circuit engine."""
    try:
        return run_dc_arc_flash(data)
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"DC arc flash analysis error: {e}")


class LineConstantsRequest(BaseModel):
    """One overhead feeder's props; only the line-geometry inputs are read."""
    props: dict
    frequency: float = Field(default=50, gt=0, le=1000)


@router.post("/line-constants")
def line_constants_route(data: LineConstantsRequest):
    """R, X, R0, X0 and capacitance per km of an overhead line from its geometry."""
    from ..analysis.line_geometry import GeometryError, line_constants
    try:
        r = line_constants({**data.props, "construction": "overhead"}, data.frequency)
    except GeometryError as e:
        return {"ok": False, "error": str(e)}
    if r is None:
        return {"ok": False, "error": "This line uses its entered impedances."}
    return {"ok": True, **r}


@router.post("/line-rating")
def line_rating_route(data: LineConstantsRequest):
    """Heat-balance current rating of a bare overhead conductor (IEEE 738)."""
    from ..analysis.line_rating import RatingError, line_rating
    try:
        return {"ok": True, **line_rating(data.props)}
    except RatingError as e:
        return {"ok": False, "error": str(e)}


@router.post("/line-sag")
def line_sag_route(data: LineConstantsRequest):
    """Sag, tension and ground clearance of one level span."""
    from ..analysis.line_sag import SagError, line_sag
    try:
        return {"ok": True, **line_sag(data.props)}
    except SagError as e:
        return {"ok": False, "error": str(e)}


@router.post("/line-spotting")
def line_spotting_route(data: LineConstantsRequest):
    """Places the intermediate poles of an overhead line (fewest poles or lowest price)."""
    from ..analysis.line_sag import SagError
    from ..analysis.line_spotting import place_poles
    try:
        return {"ok_input": True, **place_poles(data.props)}
    except SagError as e:
        return {"ok_input": False, "error": str(e)}


@router.get("/line-structures")
def line_structures_route(conductor: str = Query("", max_length=60)):
    """Structures and poles with their span limits, for one overhead conductor."""
    from ..analysis.line_structures import options
    return options(conductor)


@router.post("/line-profile")
def line_profile_route(data: LineConstantsRequest):
    """Sag, tension and clearance of an overhead line on its ground profile."""
    from ..analysis.line_profile import line_profile
    from ..analysis.line_sag import SagError
    try:
        return {"ok_input": True, **line_profile(data.props)}
    except SagError as e:
        return {"ok_input": False, "error": str(e)}


class CableSizingRequest(ProjectData):
    """Extends ProjectData with cable sizing options (all optional —
    engine defaults are used when a field is omitted)."""
    ambient_temp_c: Optional[float] = None
    install_method: Optional[str] = None
    max_voltage_drop_pct: Optional[float] = None
    adiabatic_basis: Optional[str] = None


@router.post("/cable-sizing")
def cable_sizing(data: CableSizingRequest):
    """Run cable sizing analysis — thermal, voltage drop, and fault withstand checks."""
    try:
        return run_cable_sizing(
            data,
            ambient_temp_c=data.ambient_temp_c if data.ambient_temp_c is not None else 30,
            install_method=data.install_method or "trefoil",
            max_voltage_drop_pct=(data.max_voltage_drop_pct
                                  if data.max_voltage_drop_pct is not None else 5.0),
            adiabatic_basis=data.adiabatic_basis or "thermal_equivalent",
        )
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Cable sizing error: {e}")


class DbCircuitCheckRequest(ProjectData):
    """Extends ProjectData with DB circuit-check options (all optional —
    each board's own `way_install` prop, then the engine defaults, are used
    when a field is omitted)."""
    ambient_temp_c: Optional[float] = None
    install_method: Optional[str] = None
    grouping: Optional[str] = None
    grouping_circuits: Optional[int] = None
    vd_limit_lighting_pct: Optional[float] = None
    vd_limit_general_pct: Optional[float] = None
    default_ze_ohm: Optional[float] = None


@router.post("/db-circuit-check")
def db_circuit_check(data: DbCircuitCheckRequest):
    """Per-way cable check for every distribution-board circuit schedule —
    derated ampacity, Ib <= In <= Iz coordination, voltage drop, ECC size and
    earth-fault loop impedance."""
    try:
        return run_db_circuit_check(
            data,
            ambient_temp_c=data.ambient_temp_c,
            install_method=data.install_method,
            grouping=data.grouping,
            grouping_circuits=data.grouping_circuits,
            vd_limit_lighting_pct=data.vd_limit_lighting_pct,
            vd_limit_general_pct=data.vd_limit_general_pct,
            default_ze_ohm=data.default_ze_ohm,
        )
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"DB circuit check error: {e}")


class DbCableSizeRequest(DbCircuitCheckRequest):
    """DB circuit-check options plus what to size: one board, optionally
    only some of its ways, the size range and the checks a size must pass."""
    board_id: str
    way_ids: Optional[List[str]] = None
    min_lighting_mm2: float = 1.5
    min_power_mm2: float = 2.5
    max_mm2: float = 16.0
    checks: List[str] = ["iz", "vd", "zs"]
    set_ecc: bool = True


@router.post("/db-cable-size")
def db_cable_size(data: DbCableSizeRequest):
    """Smallest cable per way that passes the circuit check's current, volt
    drop and earth-loop checks (the frontend adds the breaker I²t check)."""
    try:
        return size_db_cables(
            data, data.board_id, way_ids=data.way_ids,
            min_lighting_mm2=data.min_lighting_mm2, min_power_mm2=data.min_power_mm2,
            max_mm2=data.max_mm2, checks=data.checks, set_ecc=data.set_ecc,
            ambient_temp_c=data.ambient_temp_c, install_method=data.install_method,
            grouping=data.grouping, grouping_circuits=data.grouping_circuits,
            vd_limit_lighting_pct=data.vd_limit_lighting_pct,
            vd_limit_general_pct=data.vd_limit_general_pct,
            default_ze_ohm=data.default_ze_ohm,
        )
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"DB cable sizing error: {e}")


class BuildingCircuitsRequest(BaseModel):
    """Building circuiting (analysis/building_circuits.py): placed boards, rooms, devices, doors and drawn
    containment in metres, the project's circuit rules and the route mode."""
    model_config = {"extra": "allow"}

    mode: str = "walls"
    mode_by_group: dict = {}
    mode_overrides: dict = {}
    boards: List[dict] = []
    rooms: List[dict] = []
    devices: List[dict] = []
    doors: List[dict] = []
    containment: List[List[List[float]]] = []
    rules: dict = {}


@router.post("/building-circuits")
def building_circuits(data: BuildingCircuitsRequest):
    """Rooms to the boards already placed, devices to circuits under the project rules, and a cable route per
    circuit (containment / along walls / direct in ceiling). Proposes only; nothing is written."""
    try:
        return design_circuits(data.model_dump())
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Building circuiting error: {e}")


class FixesRequest(DbCircuitCheckRequest):
    """The project plus the issues to fix (kinds db_way / ladder, see analysis/fixes.py)."""
    issues: List[dict] = []
    approved_keys: List[str] = []


@router.post("/fixes")
def fixes(data: FixesRequest):
    """A proposed fix per issue with the check result before and after (nothing is applied)."""
    try:
        return {"fixes": propose_fixes(data, data.issues)}
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Fixes error: {e}")


@router.post("/fix-all")
def fix_all_route(data: FixesRequest):
    """Every available fix checked together on a copy. Hand-entered values are listed under needs_approval and
    join the automatic set only when their issue key is in approved_keys."""
    try:
        return fix_all(data, data.issues, data.approved_keys)
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Fix all error: {e}")


class ReticMvDesignRequest(BaseModel):
    """MV network between the mini-subs (analysis/retic_mv_design.py): supply, mini-subs with kVA, street
    centrelines, the cable ladder as plain numbers, the limits."""
    model_config = {"extra": "allow"}

    topology: str = "radial"
    voltage_kv: float = 11.0
    supply: dict
    subs: List[dict] = []
    network: List[List[List[float]]] = []
    legs: List[dict] = []
    order: List[str] = []
    cables: List[dict] = []
    limits: dict = {}
    laying: dict = {}


@router.post("/retic-mv-design")
def retic_mv_design(data: ReticMvDesignRequest):
    """Radial or ring MV cable between the mini-subs, the smallest cable that passes volt drop, fault level and
    cable rating (a ring with every single section out in turn)."""
    try:
        return design_mv(data.model_dump())
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"MV design error: {e}")


@router.post("/motor-starting")
def motor_starting(data: ProjectData):
    """Run motor starting voltage dip analysis."""
    try:
        return run_motor_starting(data)
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Motor starting analysis error: {e}")


@router.post("/dynamic-motor-starting")
def dynamic_motor_starting(data: ProjectData):
    """Run dynamic motor starting (time-domain acceleration) analysis."""
    try:
        return run_dynamic_motor_starting(data)
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Dynamic motor starting error: {e}")


@router.post("/transient-stability")
def transient_stability(data: ProjectData):
    """Run classical multi-machine transient stability (time-domain rotor angle)."""
    try:
        return run_transient_stability(data, data.stabilityDisturbance)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Transient stability error: {e}")


@router.post("/duty-check")
def duty_check(data: ProjectData):
    """Run equipment duty check — fault current vs. device ratings."""
    try:
        return run_duty_check(data)
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Duty check error: {e}")


@router.post("/fault-ansi")
def fault_ansi(data: ProjectData):
    """Run ANSI/IEEE C37.010 3-phase fault-duty analysis (E/X method) and
    compare against C37.06 circuit-breaker ratings."""
    try:
        return run_ansi_fault_analysis(data, fault_bus_id=data.faultBusId)
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"ANSI fault duty error: {e}")


@router.post("/load-diversity")
def load_diversity(data: ProjectData):
    """Run load diversity and demand factor analysis."""
    try:
        return run_load_diversity(data)
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Load diversity error: {e}")


@router.post("/backup")
def backup_autonomy(data: ProjectData):
    """Grid-outage backup adequacy & battery autonomy study."""
    try:
        return run_backup_autonomy(data)
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Backup study error: {e}")


@router.post("/grounding")
def grounding_analysis(data: ProjectData):
    """Run the grounding study: per-bus IEEE 80, or an earth grid of any
    shape (numerical, IEEE 80 or EN 50522 limits) for buses that use one."""
    try:
        return run_grounding_analysis(data)
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Grounding analysis error: {e}")


class EarthGridPreviewRequest(BaseModel):
    grid: dict


@router.post("/earth-grid/preview")
def earth_grid_preview(data: EarthGridPreviewRequest):
    """Geometry of an earth grid for the editor (no solve): plan, element
    count, connectivity and whether the IEEE 80 simplified equations apply."""
    from ..analysis.earth_grid import preview
    from ..analysis.earth_grid_study import ieee80_applicability, to_native
    try:
        out = preview(data.grid)
        ok, why = ieee80_applicability(data.grid)
        out["ieee80_applicable"] = ok
        out["ieee80_not_applicable_reason"] = None if ok else why
        return to_native(out)
    except (ValueError, KeyError, TypeError, ZeroDivisionError) as e:
        raise HTTPException(status_code=400, detail=f"Earth grid geometry error: {e}")
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Earth grid preview error: {e}")


@router.post("/wenner-interpret", response_model=WennerTestResults)
def wenner_interpret(data: WennerTestRequest):
    """Fit a two-layer soil model (ρ1, ρ2, h1) to Wenner four-pin field readings."""
    try:
        readings = [(r.spacing_m, r.apparent_resistivity_ohm_m) for r in data.readings]
        return interpret_wenner_test(readings)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Wenner interpretation error: {e}")


@router.post("/admd", response_model=AdmdResults)
def admd(data: AdmdRequest):
    """Estimate After Diversity Maximum Demand (NRS 034-1 / CTEF100).

    Supports the Empirical (ADMD × DCF) and Herman-Beta (statistical) methods.
    Returns per-kiosk diversified demand and the combined feeder total.
    """
    try:
        return run_admd(data.model_dump())
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"ADMD analysis error: {e}")


@router.post("/retic-earth-check")
def retic_earth_check(data: ReticEarthRequest):
    """Reticulation earth-fault loop (disconnection by the minisub's device)
    and earth-conductor size per LV cable: IEC 60364-4-41 and -5-54."""
    try:
        return run_retic_earth_check(data.model_dump())
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Retic earth check error: {e}")


@router.post("/retic-lv-design")
def retic_lv_design(data: ReticLvDesignRequest):
    """The Auto layout's LV design: a breaker on each string head, the smallest uniform LV cable that passes every
    check, then the taper (smaller feeders further out, never making a check worse), or why it cannot pass."""
    try:
        return run_retic_lv_design(data.model_dump())
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"LV design error: {e}")


@router.post("/retic-motor-start")
def retic_motor_start(data: ReticMotorStartRequest):
    """Motor starting check for the custom motor loads in Demand: the static
    Motor Starting criteria on the minisub transformer and kiosk feeders."""
    try:
        return run_retic_motor_start(data.model_dump())
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Retic motor start error: {e}")


@router.post("/street-lighting")
def street_lighting(data: StreetLightingRequest):
    """Street lighting circuits: phasor volt drop per pole (3Φ R-W-B rotation
    or 1Φ string), cumulative VD incl. the supply drop, earth-loop Zs vs the
    device's disconnection current, phase balance and kVA to the source, plus
    the max-poles solver and the smallest passing cable."""
    try:
        return run_street_lighting(data.model_dump())
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Street lighting error: {e}")


@router.post("/street-lighting/split")
def street_lighting_split(data: StreetLightingSplitRequest):
    """Street lighting auto layout: each row of poles from its source split
    into as many circuits as the checks need, each on the smallest cable and
    breaker that pass (same engine as /street-lighting)."""
    try:
        return split_strings(data.model_dump())
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Street lighting layout error: {e}")


@router.post("/road-lighting")
def road_lighting(data: RoadLightingRequest):
    """Road lighting on a cross-section (EN 13201-3): illuminance, luminance
    (CIE r-tables), TI, REI and Uo/Ul against the EN 13201-2 / SANS 10098-1
    classes; mode maxSpacing sweeps the spacing, optimise sweeps height ×
    tilt × overhang × luminaire × dimming."""
    try:
        return run_road_lighting(data.model_dump())
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Road lighting error: {e}")


@router.post("/road-plan")
def road_plan(data: RoadPlanRequest):
    """Road lighting on the plan: roads of any shape (centreline + swept
    cross-section) lit by luminaires at their plan positions — per-segment
    EN 13201-2 / SANS 10098-1 checks, junction conflict areas, and the
    illuminance / luminance display grids for the plan heatmap."""
    try:
        return run_road_plan(data.model_dump())
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Road plan error: {e}")


@router.post("/road-plan/contributions")
def road_plan_contributions(data: RoadPlanRequest):
    """Road plan › Lay out for the checks: each junction conflict area's grid, class requirements, the illuminance of
    the fixed luminaires and what each candidate pole gives every grid point (illuminance adds up, so the client
    scores any set of candidates by summing)."""
    try:
        return conflict_contributions(data.model_dump())
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Road plan error: {e}")


@router.post("/road-lighting/photometry")
def road_lighting_photometry(data: PhotometryFileRequest):
    """Parse an IES LM-63 / EULUMDAT file into the canonical Type C web the
    road-lighting engine takes (symmetry expanded, 0-360 C planes)."""
    try:
        return parse_photometry(data.text, data.filename)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=f"Photometry file: {e}")
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=400, detail=f"Photometry file could not be read: {e}")


@router.post("/room-lighting")
def room_lighting(data: RoomLightingRequest):
    """Room lighting: direct + radiosity interreflection on a polygon room,
    work-plane Em/U0, walls/ceiling, cylindrical Ez, UGR (CIE 117) and W/m²."""
    try:
        return run_room_lighting(data.model_dump())
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Room lighting error: {e}")


@router.post("/relux-reference")
def relux_reference(data: ReluxReferenceRequest):
    """Per-room reference figures (Em, Emin, Uo, walls, ceiling, RUG, fittings) read from a Relux
    results PDF. For comparison only: nothing here feeds the calculation."""
    import base64
    try:
        raw = base64.b64decode(data.pdf, validate=False)
        if len(raw) > 60 * 1024 * 1024:
            raise ValueError("PDF is larger than 60 MB")
        return parse_relux_pdf(raw)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=400, detail=f"Relux PDF could not be read: {e}")


@router.post("/room-lighting/layout")
def room_lighting_layout(data: RoomLightingRequest):
    """Suggest luminaire grids (rows x columns) that meet a room's targets."""
    try:
        return suggest_layout(data.model_dump())
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Layout error: {e}")


@router.post("/area-lighting")
def area_lighting(data: AreaLightingRequest):
    """Outdoor areas (ground Em, U0, GR to CIE 112) and perimeters (vertical Ev)."""
    try:
        return run_area_lighting(data.model_dump())
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Area lighting error: {e}")


@router.post("/area-lighting/layout")
def area_lighting_layout(data: dict):
    """Suggest pole grids that meet an outdoor area's targets."""
    try:
        return suggest_area_layout(data)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Layout error: {e}")


@router.post("/sports-lighting")
def sports_lighting(data: SportsLightingRequest):
    """Floodlit sports fields: Eh grid (U1, U2), vertical E to cameras / players, GR (CIE 112), aiming."""
    try:
        return run_sports_lighting(data.model_dump())
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Sports lighting error: {e}")


@router.post("/sports-lighting/aim")
def sports_lighting_aim(data: dict):
    """Move a sports field's flood aim points until the horizontal illuminance is even."""
    try:
        return optimise_aiming(data)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Aiming error: {e}")


@router.post("/sports-lighting/aim/compare")
def sports_lighting_aim_compare(data: dict):
    """Every standard aiming pattern applied and optimised, beside the current aiming."""
    try:
        return compare_aiming(data)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Aiming error: {e}")


@router.post("/obtrusive-light")
def obtrusive_light(data: ObtrusiveLightRequest):
    """Obtrusive light (EN 12464-2 Table 4 / 5): Ev and I at properties, facade Lb, TI on roads, RUL."""
    try:
        return run_obtrusive_light(data.model_dump())
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Obtrusive light error: {e}")


@router.post("/emergency-lighting")
def emergency_lighting(data: EmergencyLightingRequest):
    """Emergency lighting on escape routes, open areas and high-risk task areas."""
    try:
        return run_emergency_lighting(data.model_dump())
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Emergency lighting error: {e}")


@router.get("/road-lighting/generic")
def road_lighting_generic_list():
    out = [{"kind": k, "name": v["name"], "group": "road"} for k, v in GENERIC_OPTICS.items()]
    out += [{"kind": k, "name": v["name"], "group": v["group"]} for k, v in INDOOR_OPTICS.items()]
    return out


@router.post("/road-lighting/generic")
def road_lighting_generic(data: GenericOpticRequest):
    """A generic road distribution (feasibility only) scaled to lumens/watts."""
    try:
        return generic_optic(data.kind, data.lumens, data.watts)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/lightning-risk", response_model=LightningRiskResult)
def lightning_risk(data: LightningRiskRequest):
    """Run IEC 62305-2 lightning risk assessment (R1, loss of human life)."""
    try:
        return run_lightning_risk(data)
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Lightning risk error: {e}")


@router.post("/raceway", response_model=RacewayResults)
def raceway_analysis(data: RacewayRequest):
    """Run conduit fill, jam ratio, and grouping-derating analysis."""
    try:
        return run_raceway_analysis(data)
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Raceway analysis error: {e}")


class StudyManagerRequest(ProjectData):
    """Extends ProjectData with study manager options."""
    enabled_studies: Optional[list[str]] = None


@router.post("/study-manager")
def study_manager(data: StudyManagerRequest):
    """Run all enabled studies in batch and return consolidated results."""
    try:
        return run_study_manager(data, enabled_studies=data.enabled_studies)
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Study manager error: {e}")


# ---------------------------------------------------------------- Solar PV design (phase 1)
class SolarSizeRequest(BaseModel):
    location: str = "Pretoria"
    module: Union[str, dict] = "pv_550_mono"
    inverter: Optional[Union[str, dict]] = None
    num_inverters: int = 1
    tilt_deg: float = 20.0
    azimuth_deg: float = 0.0            # degrees from north; 0 = north-facing (southern hemisphere)
    mode: str = "min"                    # kwp (the design's target) | roof (fill it) | load | min
    target_kwp: Optional[float] = None   # mode kwp: the array size set in the design, capped by what the roof holds
    usable_area_m2: Optional[float] = None
    packing: float = 0.8
    annual_kwh: Optional[float] = None
    share_pct: float = 70.0
    losses: Optional[dict] = None
    irradiance_source: str = "table"     # table (bundled monthly, screening grade) | pvgis (hourly typical year for lat / lon, falls back to the table)
    transposition: Optional[str] = None  # pvgis hourly model: perez (default) | isotropic (for comparison with the old model)
    lid_pct: Optional[float] = None      # first-year light-induced degradation, % (default 1.0)
    degradation_pct: Optional[float] = None   # annual degradation after year 1, % per year (default 0.4)
    lat: Optional[float] = None          # pvgis: site coordinates (default: the named location's)
    lon: Optional[float] = None
    obstructions: Optional[List[dict]] = None   # [{height_m, distance_m, bearing_deg, width_m}] above the array
    arrays: Optional[List[dict]] = None         # roofs drawn on the plan: [{name, area_m2, packing, tilt_deg, azimuth_deg, modules?, mount?}] (modules = already laid out, kept as is; mount = a ground array: {type fixed | tracker, gcr, axis_azimuth_deg, max_angle_deg, backtrack, albedo, bifaciality, clearance_m, width_m})


class SolarRowSpacingRequest(BaseModel):
    lat: float
    tilt_deg: float
    module_length_m: float
    hour_angle_deg: float = 0.0          # 0 = solar noon, 15 deg per hour
    roof_depth_m: Optional[float] = None
    slope_pct: float = 0.0               # a ground array on a slope: grade in %, downhill toward slope_aspect_deg (true)
    slope_aspect_deg: float = 0.0
    azimuth_deg: float = 0.0             # the way the rows face (true), for the slope


def _solar_call(fn, payload):
    try:
        return fn(payload)
    except (ValueError, KeyError) as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Solar error: {e}")


@router.get("/solar-library")
def solar_library():
    """Default PV modules, inverters, loss stack and the irradiance locations."""
    return {"modules": PV_MODULES, "inverters": PV_INVERTERS, "losses": DEFAULT_LOSSES,
            "locations": [{"name": n, "lat": c["lat"], "lon": c["lon"], "tmin_c": c["tmin_c"]}
                          for n, c in SOLAR_CITIES.items()],
            "data_note": SOLAR_NOTE}


@router.post("/solar-size")
def solar_size(data: SolarSizeRequest):
    """Size a PV array from roof area and / or load, with monthly and annual yield."""
    return _solar_call(solar_pv.run_solar_size, data.model_dump())


@router.post("/solar-row-spacing")
def solar_row_spacing(data: SolarRowSpacingRequest):
    """Row pitch and ground cover ratio for tilted racks on a flat roof."""
    return _solar_call(lambda d: solar_pv.row_spacing(d["lat"], d["tilt_deg"], d["module_length_m"],
                                                      d["hour_angle_deg"], d["roof_depth_m"], d["slope_pct"],
                                                      d["slope_aspect_deg"], d["azimuth_deg"]), data.model_dump())


class SolarProtectionRequest(BaseModel):
    module: Union[str, dict]
    inverter: Union[str, dict]
    modules_per_string: int
    strings_per_mppt: List[int]
    string_cable_m: float = 30.0
    vd_limit_pct: float = 1.0
    num_inverters: int = 1
    t_min_c: float = -5.0
    export_limit_kw: Optional[float] = None   # set on the connection point


class SolarSunGridRequest(BaseModel):
    location: str = "Pretoria"
    lat: Optional[float] = None


@router.post("/solar-sun-grid")
def solar_sun_grid(data: SolarSunGridRequest):
    """The sun positions (middle day of each month, every solar hour) the 3D roof scene is checked at for annual shading."""
    return _solar_call(solar_pv.sun_grid, data.model_dump())


@router.post("/solar-shading")
def solar_shading(data: SolarSizeRequest):
    """Annual shading loss from the 3D scene's per-module shade flags (`arrays[].shade`), on the PVGIS hourly year."""
    return _solar_call(solar_pv.run_solar_shading, data.model_dump())


@router.post("/solar-protection")
def solar_protection(data: SolarProtectionRequest):
    """String fuses, DC isolator, DC string cable and the export limit."""
    return _solar_call(solar_pv.size_protection, data.model_dump())


class SolarSunRequest(BaseModel):
    lat: float
    hour_angle_deg: float = 0.0          # 0 = solar noon, 15 deg per hour, negative = morning
    month: Optional[int] = Field(None, ge=1, le=12)   # middle day of this month; None = winter solstice


@router.post("/solar-sun")
def solar_sun(data: SolarSunRequest):
    """Sun elevation and azimuth on the winter solstice, or the middle day of a month (for the 3D shadows)."""
    return _solar_call(lambda d: solar_pv.sun_position(d["lat"], d["hour_angle_deg"], d.get("month")), data.model_dump())
