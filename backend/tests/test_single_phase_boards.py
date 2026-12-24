"""Single-phase boards in the balanced studies, against hand calculations."""
import math

import pytest

from backend.analysis.fault import run_fault_analysis
from backend.analysis.loadflow import run_load_flow
from backend.analysis.single_phase import refer_single_phase, single_phase_cables, single_phase_nodes
from backend.models.schemas import Component, ProjectData, Wire

KVA, PF, R_KM, X_KM, KM = 9.2, 1.0, 1.15, 0.08, 0.04


def project(phase="W", **board):
    c = lambda i, t, **p: Component(id=i, type=t, x=0, y=0, props=p)
    w = lambda i, a, ap, b, bp: Wire(id=i, fromComponent=a, fromPort=ap, toComponent=b, toPort=bp)
    return ProjectData(projectName="t", baseMVA=1.0, frequency=50, components=[
        c("u", "utility", name="Grid", voltage_kv=0.4, fault_mva=10, x_r_ratio=5),
        c("b", "bus", name="Main", voltage_kv=0.4),
        c("k", "cable", name="Feeder", voltage_kv=0.4, r_per_km=R_KM, x_per_km=X_KM, length_km=KM, rated_amps=80),
        c("d", "distribution_board", name="Apartment", voltage_kv=0.4, rated_kva=KVA, demand_factor=1,
          power_factor=PF, supply_phase=phase, **board)],
        wires=[w("1", "u", "bottom", "b", "top"), w("2", "b", "bottom", "k", "from"), w("3", "k", "to", "d", "in")])


def test_current_drop_and_losses_are_those_of_phase_and_neutral():
    r = run_load_flow(project())
    assert r.converged
    row = next(b for b in r.branches if b.elementId == "k")
    v = r.buses["d"].voltage_pu * 400 / math.sqrt(3)
    amps = KVA * 1000 / v
    assert row.i_amps == pytest.approx(amps, rel=0.005)
    assert row.loading_pct == pytest.approx(amps / 80 * 100, rel=0.005)
    drop = 2 * amps * R_KM * KM                       # pf 1: 2·I·R
    got = (r.buses["b"].voltage_pu - r.buses["d"].voltage_pu) * 400 / math.sqrt(3)
    assert got == pytest.approx(drop, rel=0.01)
    assert row.losses_mw * 1e6 == pytest.approx(2 * amps ** 2 * R_KM * KM, rel=0.02)


def test_three_phase_board_is_untouched():
    p = project(phase="")
    same, cables = refer_single_phase(p)
    assert same is p and cables == {}
    row = next(b for b in run_load_flow(p).branches if b.elementId == "k")
    assert row.i_amps == pytest.approx(KVA / (math.sqrt(3) * 0.4), rel=0.01)


def test_referring_twice_changes_nothing_more():
    once, _ = refer_single_phase(project())
    twice, cables = refer_single_phase(once)
    k = lambda q: next(c for c in q.components if c.id == "k").props["r_per_km"]
    assert k(once) == k(twice) == pytest.approx(6 * R_KM) and cables == {"k": "W"}


def test_only_the_board_side_is_single_phase():
    p = project()
    assert single_phase_nodes(p) == {"d": "W"} and single_phase_cables(p) == {"k": "W"}


def test_fault_at_the_board_is_phase_to_neutral_only():
    three, one = run_fault_analysis(project(phase="")).buses, run_fault_analysis(project()).buses
    assert one["d"].ik3 == 0 and one["d"].ikLL == 0
    assert one["d"].ik1 == three["d"].ik1 and one["d"].ik1 > 0
    assert one["d"].ip == pytest.approx(one["d"].kappa * math.sqrt(2) * one["d"].ik1, rel=0.01)
    assert one["b"].ik3 == three["b"].ik3


def _ways(p, *ways):
    next(c for c in p.components if c.id == "d").props["circuits"] = [
        {"id": f"w{i}", "way": str(i), "poles": po, "phase": ph, "breaker_a": 20, "curve": "C", "cable_mm2": 2.5,
         "cable_m": 5, "load_va": 1000, "description": "Load"} for i, (po, ph) in enumerate(ways)]
    return p


def test_a_three_phase_circuit_on_a_single_phase_board_fails():
    from backend.analysis.db_circuit_check import run_db_circuit_check
    msg = "needs more than one phase"
    for phase, hits in (("W", ["w1", "w2"]), ("", [])):
        r = run_db_circuit_check(_ways(project(phase=phase), ("1P", "W"), ("3P", "RWB"), ("2P", "RW")))
        assert [w["way_id"] for w in r["ways"] if msg in str(w)] == hits


def test_arc_flash_and_duty_know_the_board_is_live():
    from backend.analysis.arcflash import run_arc_flash
    p = project()
    r = run_arc_flash(p, run_fault_analysis(p))
    text = str(r)
    assert "single phase" in text and "de-energized" not in text
