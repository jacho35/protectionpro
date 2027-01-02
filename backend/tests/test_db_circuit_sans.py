"""SANS 10142-1 DB probes; independent of the IEC regression fixtures."""
import math

import pytest

from backend.analysis.db_circuit_check import run_db_circuit_check, size_db_cables
from backend.models.schemas import Component, ProjectData


def project(install=None, ratings=None, **changes):
    way = dict(id="u", way="1", description="Heater", poles="1P", phase="R",
               breaker_a=20, curve="C", ecc_mm2=2.5, cable_mm2=2.5, cable_m=20,
               load_va=4000 / math.sqrt(3), power_factor=1, demand_factor=1)
    way.update(changes)
    board = Component(id="db", type="distribution_board", x=0, y=0,
                      props=dict(voltage_kv=.4, circuits=[way], way_install=install or {},
                                 el_ratings=ratings or {}))
    return ProjectData(name="probe", components=[board], wires=[])


def check(*args, **kwargs):
    return run_db_circuit_check(project(*args, **kwargs), default_ze_ohm=.05)["ways"][0]


def size(p, **kwargs):
    return size_db_cables(p, "db", default_ze_ohm=.05, **kwargs)["ways"][0]


@pytest.mark.parametrize("description", ["Lighting", "Heater"])
def test_private_drop(description):
    p = project(dict(supply="private"), cable_m=75, description=description)
    row = run_db_circuit_check(p, vd_limit_general_pct=8)["ways"][0]
    assert row["vd_status"] == "fail"
    assert row["vd_limit_pct"] == 5
    assert row["vd_v"] == pytest.approx(13.338, abs=.005)
    assert row["vd_pct"] == pytest.approx(5.799, abs=.005)
    assert size(p, checks=["vd"])["proposed_mm2"] == 4
    assert check(cable_m=64.8)["vd_status"] == "fail"


@pytest.mark.parametrize("area,cap", [(1, 10), (1.5, 16), (2.5, 25)])
def test_small_pvc(area, cap):
    inst = dict(method="C", ambient_c=20)
    way = dict(cable_mm2=area, ecc_mm2=area, breaker_a=cap+1)
    row = check(inst, **way)
    assert row["coordination_status"] == "fail"
    assert "6.27" in row["coordination_message"]
    assert check(inst, **way, overload_basis="detailed")["pvc_cap_a"] is None
    assert check(dict(inst, insulation="XLPE"), **way)["pvc_cap_a"] is None
    assert check(dict(inst, standard="iec"), **way)["pvc_cap_a"] is None


def test_pvc_probe_and_exceptions():
    inst = dict(method="C", ambient_c=20)
    way = dict(cable_mm2=1.5, ecc_mm2=1.5)
    for breaker, expected in [(16, "pass"), (20, "fail"), (25, "fail")]:
        row = check(inst, **way, breaker_a=breaker)
        assert row["iz_derated_a"] == 21.84
        assert row["coordination_status"] == expected
    assert check(inst, **way, breaker_a=25, overload_basis="detailed")["coordination_status"] == "fail"
    assert check(inst, **way, breaker_a=25, overload_basis="danger")["coordination_status"] == "warn"
    assert size(project(inst, **way), checks=["iz"], min_power_mm2=1.5)["proposed_mm2"] == 2.5


def test_ecc_construction():
    w = dict(ecc_mm2=1.5)
    assert check(**w)["ecc_status"] == "info"
    assert check()["status"] != "pass"
    assert check(**w, ecc_construction="integral")["ecc_status"] == "info"
    assert check(**w, ecc_construction="flexible")["ecc_status"] == "fail"
    assert check(dict(standard="iec"), **w)["ecc_status"] == "pass"
    row = check(**w, ecc_construction="separate")
    assert row["ecc_status"] == "fail" and "6.25" in row["ecc_message"]
    assert check(ecc_construction="separate")["ecc_status"] == "pass"
    assert size(project(**w, ecc_construction="separate"), set_ecc=False)["proposed_mm2"] is None
    assert size(project(cable_mm2=2.5, ecc_construction="flexible"), min_power_mm2=25,
                max_mm2=35)["ecc_mm2"] == 25


@pytest.mark.parametrize("phase,minimum", [(16,16), (25,16), (35,16), (95,47.5),
                                           (400,200), (630,200), (800,200), (1000,250)])
def test_separate_table(phase, minimum):
    row = check(cable_mm2=phase, ecc_mm2=minimum, ecc_construction="separate")
    assert row["ecc_required_mm2"] == minimum


def test_length_not_iec_loop():
    w = dict(cable_m=54, ecc_construction="separate")
    row = check(**w)
    assert row["zs_status"] == "pass"
    assert row["ecc_max_m"] == 50
    assert row["ecc_status"] == "fail"
    assert size(project(**w))["proposed_mm2"] == 4
    assert check(cable_m=50, ecc_construction="separate")["ecc_status"] == "pass"
    assert check(ecc_mm2=1.5, ecc_construction="separate")["ecc_max_m"] == 37.5
    assert check(**w, im_a=185)["ecc_status"] == "pass"
    assert check(dict(standard="iec"), **w)["ecc_max_m"] is None
    assert check(cable_m=54, ecc_construction="integral")["ecc_max_m"] is None


def test_length_rcd():
    w = dict(cable_m=54, ecc_construction="separate", el_group="EL")
    assert check(**w, ratings={"EL": 30})["ecc_status"] == "pass"
    assert check(**w, ratings={"EL": 100})["ecc_status"] == "fail"
    assert check(**w, ratings={"EL": 30}, ecc_mm2=1.5)["ecc_status"] == "fail"
    assert check(cable_m=75, el_group="EL", ratings={"EL": 300})["zs_status"] == "fail"
    assert check(cable_m=54, ecc_construction="separate", leakage_ma=30)["ecc_status"] == "fail"


@pytest.mark.parametrize("metal,area,rho", [("Al",25,.037), ("Cu",120,.023),
                                            ("Cu",150,.023*1.15), ("Cu",185,.023*1.2),
                                            ("Cu",240,.023*1.25), ("Cu",300,.023*1.3)])
def test_length_material(metal, area, rho):
    row = check(dict(conductor=metal), cable_mm2=area, ecc_mm2=area/2, ecc_construction="separate")
    assert row["ecc_max_m"] == pytest.approx(.8*230*area/(rho*3*200), abs=.001)



def test_over_length_rcd_no_zs_is_not_established():
    # Over-length separate ECC with a 30 mA RCD but no supply impedance: the
    # (g) credit cannot be verified, so report not established (info), not a
    # failure — and sizing must not enlarge the cable to clear it.
    w = dict(cable_m=54, ecc_construction="separate", el_group="EL")
    p = project(**w, ratings={"EL": 30})
    row = run_db_circuit_check(p)["ways"][0]
    assert row["ecc_status"] == "info"
    assert row["status"] != "fail"
    assert "unavailable" in row["ecc_message"]
    sized = size_db_cables(p, "db")["ways"][0]
    assert sized["proposed_mm2"] == 2.5
    assert "ecc" not in (sized["failing"] or [])
