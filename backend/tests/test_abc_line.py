"""LV aerial bundled conductor. Anchors: the SANS 1418 supplier datasheet
(R at 90 C, Z, mV/A/m) and a four-conductor loop solved without earth."""
import math

import numpy as np
import pytest

from backend.analysis import conductor_temp as CT
from backend.analysis.cable_sizing import run_cable_sizing
from backend.analysis.fault import run_fault_analysis
from backend.analysis.loadflow import run_load_flow
from backend.tests.test_overhead_line_audit import BY_ID, net

# size: R ac 90 C, Z, mV/A/m three-phase
# 16 mm²: the sheet prints 2.372 / 2.374 / 4.11 at 90 °C, 3 % below its own 1.91 at
# 20 °C corrected to 90 °C as every other size is. The consistent, higher value is used.
SHEET = {16: (2.449, 2.451, 4.245), 25: (1.539, 1.541, 2.67), 35: (1.113, 1.117, 1.93), 50: (.822, .826, 1.43), 70: (.568, .574, .99),
         95: (.411, .419, .73), 120: (.325, .334, .58), 150: (.265, .276, .48)}
NEUTRAL = {54.6: (12.4, 9.45, .630), 70: (13.5, 10.5, .500)}
CORE = {16: (5.0, 7.5), 25: (6.2, 9.2), 35: (7.0, 10.3), 50: (8.2, 11.5), 70: (9.8, 13.6), 95: (11.6, 15.4), 120: (13.5, 17.3), 150: (14.4, 18.2)}


def loop_z0(s):
    dc, core = CORE[s]
    dn, bn, rn = NEUTRAL[70 if s >= 120 else 54.6]
    g = [.7577 * dc / 2] * 3 + [.7256 * bn / 2]
    r = [BY_ID[f"abc_{s}"]["r_per_km"]] * 3 + [rn]
    Z = np.zeros((4, 4), complex)
    for i in range(4):
        for j in range(4):
            d = g[i] if i == j else (core if i < 3 and j < 3 else (core + dn) / 2)
            Z[i, j] = (r[i] if i == j else 0) - 1j * 4 * math.pi * 50e-4 * math.log(d)
    v = Z @ np.array([1, 1, 1, -3])
    return v[0] - v[3]


def props(s, km=0.3, **o):
    r = BY_ID[f"abc_{s}"]
    z0 = loop_z0(s)
    return {**{"name": "L", "construction": "overhead", "overhead_type": f"abc_{s}", "length_km": km, "voltage_kv": 0.4,
               "r_per_km": r["r_per_km"], "x_per_km": r["x_per_km"], "r0_per_km": z0.real, "x0_per_km": z0.imag,
               "rated_amps": r["rated_amps"], "temperature_c": 90, "num_parallel": 1, "line_method": "preset"}, **o}


@pytest.mark.parametrize("s", SHEET)
def test_datasheet_values(s):
    r90, z, mv = SHEET[s]
    row = BY_ID[f"abc_{s}"]
    r = CT.resistance_at(row["r_per_km"], 90, "ABC")
    assert r == pytest.approx(r90, rel=0.004)
    assert abs(complex(r, row["x_per_km"])) == pytest.approx(z, rel=0.004)
    assert math.sqrt(3) * abs(complex(r, row["x_per_km"])) == pytest.approx(mv, abs=0.012)


def test_frontend_zero_sequence_matches_the_loop():
    import re
    from pathlib import Path
    js = (Path(__file__).parents[2] / "frontend/js/constants.js").read_text(encoding="utf-8")
    for s in SHEET:
        m = re.search(rf"id: 'abc_{s}'.*?r0_per_km: ([\d.]+), x0_per_km: ([\d.]+)", js)
        assert complex(float(m[1]), float(m[2])) == pytest.approx(loop_z0(s), abs=2e-4)


def test_geometry_settings_do_not_touch_a_bundle():
    p = net(props(95), 0.4, 20).components[3].props
    assert p["x_per_km"] == 0.080 and "_geom_saved" not in p


def test_minimum_earth_fault_heats_the_whole_loop():
    p = props(35, 0.3)
    k = 1 + 0.00403 * 230
    q = complex(.1, 1) * (0.95 * .16 / 20) / math.sqrt(1.01)
    z1 = q + 0.3 * complex(p["r_per_km"] * k, p["x_per_km"])
    z0 = q + 0.3 * complex(p["r0_per_km"] * k, p["x0_per_km"])
    b = run_fault_analysis(net(p, 0.4, 20), fault_bus_id="B", voltage_factor=0.95, conductor_temperature_c="final").buses["B"]
    assert b.ik1 == pytest.approx(math.sqrt(3) * .95 * .4 / abs(2 * z1 + z0), rel=0.005)


def test_sizing_treats_it_as_insulated_and_recommends_a_bundle():
    c = run_cable_sizing(net(props(25, 0.05), 0.4, 20, load={"rated_kva": 130, "power_factor": .95}))["cables"][0]
    assert c["derated_ampacity_a"] == pytest.approx(111 * math.sqrt(60 / 55), abs=0.1)   # 30 °C default
    assert c["status"] == "fail"
    assert c["recommended_cable"].startswith("ABC") or "No standard" in c["recommended_cable"]
    hot = run_cable_sizing(net(props(95, 0.05), 0.4, 20, load={"rated_kva": 50, "power_factor": .95}), ambient_temp_c=45)["cables"][0]
    assert hot["derated_ampacity_a"] == pytest.approx(258 * math.sqrt(45 / 55), abs=0.2)


@pytest.mark.parametrize("s,amps", [(16, 87), (25, 111), (35, 138), (50, 168), (70, 213), (95, 258), (120, 300), (150, 339)])
def test_rating_is_the_sheet_value_at_35_c(s, amps):
    c = run_cable_sizing(net(props(s, 0.05), 0.4, 20, load={"rated_kva": 20, "power_factor": .95}), ambient_temp_c=35)["cables"][0]
    assert c["derated_ampacity_a"] == pytest.approx(amps, abs=0.1)


def test_bare_line_never_gets_a_bundle():
    from backend.tests.test_overhead_line_audit import line_props
    c = run_cable_sizing(net(line_props("acsr_squirrel", 0.5, 22), 22, load={"rated_kva": 8000, "power_factor": .95}))["cables"][0]
    assert c["status"] == "fail" and not c["recommended_cable"].startswith("ABC")


def test_bundle_on_mv_is_flagged():
    r = run_load_flow(net(props(95, voltage_kv=11), 11, load={"rated_kva": 100, "power_factor": .9}))
    assert any("0.6/1 kV" in w.message for w in r.warnings)
