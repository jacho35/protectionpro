"""Line capacitance [O5]: exact transmission-line and hand references."""
import cmath
import math

import pytest

from backend.analysis.fault import run_fault_analysis
from backend.analysis.frequency_scan import run_frequency_scan
from backend.analysis.loadflow import run_load_flow
from backend.analysis.unbalanced_loadflow import run_unbalanced_load_flow
from backend.tests.test_line_geometry import geo
from backend.tests.test_overhead_line_audit import line_props, net

HV = dict(line_method="custom", line_conductors="A -3 13; B 3 15; C -3 17")


def _live(p):
    return p.components[3].props


@pytest.mark.parametrize("km", [50, 100, 200])
def test_ferranti_rise(km):
    """Open-ended 132 kV Zebra: V_R / V_S = 1 / cosh(gamma l)."""
    p = net(geo("acsr_zebra", km, 132, **HV), 132, 1e6, load={"rated_kva": 1, "power_factor": 1})
    q = _live(p)
    z = complex(q["r_per_km"], q["x_per_km"])
    y = 2j * math.pi * 50 * q["_c1_nf_km"] * 1e-9
    exact = abs(1 / cmath.cosh(cmath.sqrt(z * y) * km))
    r = run_load_flow(p)
    assert r.converged
    assert exact > 1
    assert r.buses["B"].voltage_pu == pytest.approx(exact, abs=1.5e-4)
    assert any("charging" in w.message for w in r.warnings)


def test_balanced_and_unbalanced_agree():
    p = net(geo("acsr_zebra", 100, 132, **HV), 132, 1e6, load={"rated_kva": 40000, "power_factor": .95})
    a = run_load_flow(p).buses["B"].voltage_pu
    b = run_unbalanced_load_flow(p).buses["B"]
    v1 = getattr(b, "v1_pu", None) or getattr(b, "voltage_pu", None) or getattr(b, "va_pu")
    assert v1 == pytest.approx(a, abs=2e-3)


def test_line_without_capacitance_is_unchanged():
    load = {"rated_kva": 1500, "power_factor": .9}
    r = run_load_flow(net(line_props("acsr_dog"), load=load))
    z = complex(0.2733 * (1 + 0.00403 * 55), 0.35) * 10
    v = 11 + 0j
    s = complex(1.35, 1.5 * math.sqrt(1 - .81))
    for _ in range(200):
        v = 11 - z * (s / v).conjugate()
    assert r.buses["B"].voltage_pu == pytest.approx(abs(v) / 11, abs=2e-4)


class TestCapacitiveEarthFault:
    def _p(self, km=200, **line):
        p = net(geo("acsr_fox", km, 22, line_method="preset", line_structure="mv_delta_2500", **line), 22, 500)
        p.components[0].props["grounding"] = "unearthed"
        return p

    def test_hand_value(self):
        p = self._p()
        c0 = _live(p)["_c0_nf_km"]
        assert c0 == pytest.approx(3.9, abs=0.1)              # audit report, section O5
        b = run_fault_analysis(p, fault_bus_id="B").buses["B"]
        hand = 3 * 2 * math.pi * 50 * c0 * 1e-9 * 200 * 1.1 * 22000 / math.sqrt(3)
        assert b.ik1 == 0
        assert b.ice_a == pytest.approx(hand, abs=0.06)
        assert any("capacitive" in w for w in b.topology_warnings)

    def test_parallel_circuits_add(self):
        one, two = (run_fault_analysis(self._p(num_parallel=n), fault_bus_id="B").buses["B"].ice_a for n in (1, 2))
        assert two == pytest.approx(2 * one, rel=0.02)

    def test_unknown_capacitance_is_counted(self):
        p = net(line_props("acsr_fox", 20, 22), 22, 500)
        p.components[0].props["grounding"] = "unearthed"
        b = run_fault_analysis(p, fault_bus_id="B").buses["B"]
        assert b.ice_a is None
        assert any("no capacitance" in w for w in b.topology_warnings)

    def test_entered_cable_value(self):
        cab = {"name": "K", "length_km": 20, "voltage_kv": 11, "r_per_km": .2, "x_per_km": .1,
               "r0_per_km": .6, "x0_per_km": .1, "rated_amps": 300, "c1_nf_per_km": 300}
        p = net(cab, 11, 250)
        p.components[0].props["grounding"] = "unearthed"
        b = run_fault_analysis(p, fault_bus_id="B").buses["B"]
        assert b.ice_a == pytest.approx(3 * 100 * math.pi * 6e-6 * 1.1 * 11000 / math.sqrt(3), abs=0.06)

    def test_earthed_network_unchanged(self):
        b = run_fault_analysis(net(geo(), 22, 500), fault_bus_id="B").buses["B"]
        assert b.ik1 > 0 and b.ice_a is None


def test_cable_resonance_appears_in_the_scan():
    """Source reactance against cable capacitance: h = sqrt(S_sc / Q_c)."""
    cab = {"name": "K", "length_km": 0.01, "voltage_kv": 11, "r_per_km": 1e-4, "x_per_km": 1e-4,
           "rated_amps": 300, "c1_nf_per_km": 3.0e6}
    p = net(cab, 11, 100)
    qc = 100 * math.pi * 3.0e4 * 1e-9 * 121
    r = run_frequency_scan(p, h_max=25)
    d = r if isinstance(r, dict) else r.model_dump()
    h = math.sqrt(100 / qc)
    orders = [x["h"] for x in d["resonances"] if x["kind"] == "parallel"]
    assert orders
    assert min(abs(o - h) for o in orders) < 0.03 * h
