"""Line constants from geometry [O1, O2, O8].

External anchors: Kersting, Distribution System Modeling and Analysis, the
four-wire 336.4 kcmil ACSR line of Examples 4.1 and 5.1 (published phase
matrices), the closed forms for an equilateral line, and a 6-conductor phase
solve. None is taken from the engine.
"""
import math

import numpy as np
import pytest

from backend.analysis import line_geometry as LG
from backend.analysis.fault import run_fault_analysis
from backend.analysis.loadflow import run_load_flow
from backend.analysis.unbalanced_loadflow import run_unbalanced_load_flow
from backend.models.schemas import ProjectData
from backend.tests.test_overhead_line_audit import line_props, net

FT, MILE = 0.3048, 1.609344
K_POS = [(x * FT, y * FT) for x, y in ((0, 29), (2.5, 29), (7, 29), (4, 25))]


class TestKersting:
    def test_series_example_4_1(self):
        gmr = [0.0244 * FT] * 3 + [0.00814 * FT]
        r = [0.306 / MILE] * 3 + [0.5920 / MILE]
        z = LG.kron(LG.series_matrix(K_POS, gmr, r, 100, 60), 3) * MILE
        pub = np.array([[0.4576 + 1.0780j, 0.1560 + 0.5017j, 0.1535 + 0.3849j],
                        [0.1560 + 0.5017j, 0.4666 + 1.0482j, 0.1580 + 0.4236j],
                        [0.1535 + 0.3849j, 0.1580 + 0.4236j, 0.4615 + 1.0651j]])
        assert np.abs(z - pub).max() < 2e-3
        z0, z1 = LG._seq(z)
        assert z0 == pytest.approx(0.7735 + 1.9373j, abs=3e-3)
        assert z1 == pytest.approx(0.3061 + 0.6270j, abs=2e-3)

    def test_shunt_example_5_1(self):
        rad = [0.721 / 24 * FT] * 3 + [0.563 / 24 * FT]
        y = LG.capacitance_matrix(K_POS, rad)[:3, :3] * MILE * 2 * math.pi * 60 * 1e6
        pub = np.array([[5.6712, -1.8362, -0.7034], [-1.8362, 5.9774, -1.1690],
                        [-0.7034, -1.1690, 5.3911]])
        assert np.abs(y - pub).max() < 0.02


class TestConductorGmr:
    @pytest.mark.parametrize("strands,wire,od,ratio", [
        ("7", 3, 9, 0.7256), ("19", 3, 15, 0.7577), ("37", 3, 21, 0.7678),
        ("54/7", 3.18, 28.62, 0.810), ("30/7", 3.0, 21.0, 0.826)])
    def test_textbook_ratios(self, strands, wire, od, ratio):
        assert LG.conductor_gmr_m(strands, wire, od) / (od / 2000) == pytest.approx(ratio, abs=2e-3)


def geo(cid="acsr_dog", km=10, kv=22, **over):
    base = dict(line_method="gmd", line_gmd_m=1.5, line_height_m=9)
    return line_props(cid, km, kv, **{**base, **over})


class TestClosedForms:
    def test_equilateral(self):
        c = LG.line_constants(geo("acsr_zebra", line_gmd_m=5, line_height_m=15,
                                  soil_resistivity_ohm_m=250), 50)
        gmr, w = c["gmr_mm"] / 1000, 4 * math.pi * 50e-4
        de = 658.87 * math.sqrt(250 / 50)
        assert c["x_per_km"] == pytest.approx(w * math.log(5 / gmr), rel=1e-9)
        assert c["x0_per_km"] == pytest.approx(3 * w * math.log(de / (gmr * 25) ** (1 / 3)), rel=1e-9)
        assert c["r_per_km"] == pytest.approx(0.0674, rel=1e-9)
        assert c["r0_per_km"] - c["r_per_km"] == pytest.approx(3 * math.pi ** 2 * 50e-4, rel=1e-9)
        assert c["unbalance_pct"] == pytest.approx(0, abs=1e-6)
        # C1 ~ 2 pi eps0 / ln(GMD / r), earth raises it slightly
        assert c["c1_nf_per_km"] == pytest.approx(2 * math.pi * 8.8541878 / math.log(5 / 0.01431), rel=0.01)

    def test_soil_moves_a_single_circuit(self):
        lo, hi = (LG.line_constants(geo(soil_resistivity_ohm_m=r), 50)["x0_per_km"] for r in (100, 1000))
        assert hi - lo == pytest.approx(3 * 4 * math.pi * 50e-4 * math.log(math.sqrt(10)), rel=1e-9)

    def test_earth_wire_lowers_x0(self):
        a = "A -3 13; B 3 15; C -3 17"
        x = lambda t, **k: LG.line_constants(geo("acsr_zebra", kv=132, line_method="custom",
                                                 line_conductors=t, **k), 50)["x0_per_km"]
        assert x(a + "; E 0 22", line_ew_type="opgw_typical") < 0.9 * x(a)

    def test_frequency(self):
        c50, c60 = (LG.line_constants(geo(), f)["x_per_km"] for f in (50, 60))
        assert c60 / c50 == pytest.approx(1.2, rel=1e-9)


class TestDoubleCircuit:
    POS = "A -0.9 9; B -0.9 10.2; C -0.9 11.4; A2 0.9 9; B2 0.9 10.2; C2 0.9 11.4"

    @pytest.mark.parametrize("ew", ["", "; E 0 13"])
    def test_group_z0_vs_phase_domain(self, ew):
        from backend.analysis.line_coupling import parallel_z0_scale
        p = geo(line_method="custom", line_conductors=self.POS + ew, num_parallel=2,
                line_ew_type="opgw_typical")
        LG.apply_to_props(p, 50)
        zs = complex(p["r0_per_km"], p["x0_per_km"])
        pos = [(-.9, 9), (-.9, 10.2), (-.9, 11.4), (.9, 9), (.9, 10.2), (.9, 11.4)] + ([(0, 13)] if ew else [])
        g = 0.30 * 0.01415 / 2
        Z = np.zeros((len(pos),) * 2, complex)
        for i, a in enumerate(pos):
            for j, b in enumerate(pos):
                d = (g if i < 6 else 0.75 * 0.007) if i == j else math.dist(a, b)
                rr = (0.2733 if i < 6 else 0.5) if i == j else 0
                Z[i, j] = rr + math.pi ** 2 * 50e-4 + 1j * 4 * math.pi * 50e-4 * math.log(658.87 * math.sqrt(2) / d)
        Zp = np.linalg.inv(np.linalg.inv(Z)[:6, :6])      # earth wire eliminated
        eff = zs * parallel_z0_scale(p, zs, 50)
        # transposed (equal current in all six conductors): must be exact
        assert eff == pytest.approx(Zp.sum() / 12, rel=1e-6)
        # the untransposed line shares its current unequally; the gap is small
        ref = 3 / np.linalg.inv(Zp).sum()
        assert abs(eff - ref) / abs(ref) < 5e-3

    def test_mv_pole_default_spacing(self):
        p = geo(circuit_spacing_m=8)
        LG.apply_to_props(p, 50)
        assert p["circuit_spacing_m"] == 2.2


class TestProjectHook:
    def test_saved_lines_without_a_method_are_untouched(self):
        p = net(line_props("acsr_dog"))
        assert p.components[3].props["x_per_km"] == 0.350
        assert "_geom_saved" not in p.components[3].props

    def test_dump_is_byte_stable_and_rebuild_is_idempotent(self):
        src = geo(x_per_km=0.35)
        p = net(dict(src), 22)
        live = dict(p.components[3].props)
        assert live["x_per_km"] != 0.35
        d = p.model_dump()
        assert d["components"][3]["props"] == src
        q = ProjectData(**d)
        for k in ("r_per_km", "x_per_km", "r0_per_km", "x0_per_km"):
            assert q.components[3].props[k] == pytest.approx(live[k], rel=1e-12)
        again = ProjectData(**{**d, "components": p.components})
        assert again.components[3].props["r_per_km"] == pytest.approx(live["r_per_km"], rel=1e-12)

    @pytest.mark.parametrize("rho", [100, 1000])
    def test_fault_currents_hand(self, rho):
        """22 kV, 500 MVA, 20 km Dog, vertical 0.8 m: IEC 60909 by hand."""
        p = geo(km=20, line_method="preset", line_structure="mv_vertical_800", soil_resistivity_ohm_m=rho)
        k, gmr = 4 * math.pi * 50e-4, 0.30 * 0.01415 / 2
        gm = (0.8 * 0.8 * 1.6) ** (1 / 3)
        z1l = complex(0.2733, k * math.log(gm / gmr))
        z0l = complex(0.2733 + 3 * math.pi ** 2 * 50e-4,
                      3 * k * math.log(658.87 * math.sqrt(rho / 50) / (gmr * gm * gm) ** (1 / 3)))
        zq = 1.1 * 22 ** 2 / 500
        q = complex(0.1, 1) * zq / math.sqrt(1.01)
        b = run_fault_analysis(net(p, 22, 500), fault_bus_id="B").buses["B"]
        assert b.ik3 == pytest.approx(1.1 * 22 / math.sqrt(3) / abs(q + 20 * z1l), rel=1e-3)
        assert b.ik1 == pytest.approx(math.sqrt(3) * 1.1 * 22 / abs(3 * q + 40 * z1l + 20 * z0l), rel=1e-3)

    def test_assumed_structure_is_disclosed_everywhere(self):
        p = net(geo(line_method="preset", line_structure="auto"), 22, load={"rated_kva": 500, "power_factor": .9})
        assert any("assumed" in a for a in run_fault_analysis(p, fault_bus_id="B").study_assumptions)
        assert any("assumed" in w.message for w in run_load_flow(p).warnings)
        assert any("assumed" in w.message for w in run_unbalanced_load_flow(p).warnings)

    def test_bad_geometry_falls_back_and_says_so(self):
        p = net(geo(line_method="custom", line_conductors="A 0 9; B 1 9"), 22)
        assert p.components[3].props["x_per_km"] == 0.350
        assert any("could not be used" in a for a in run_fault_analysis(p, fault_bus_id="B").study_assumptions)

    @pytest.mark.parametrize("text", ["A 0 9; B 0 9; C 1 9", "A 0 -1; B 1 9; C 2 9", "Q 1 2", "A 0 9; B 1 9; C 2 9; A2 5 9"])
    def test_rejected_positions(self, text):
        with pytest.raises(LG.GeometryError):
            LG.line_constants(geo(line_method="custom", line_conductors=text), 50)

    def test_auto_structure_by_voltage(self):
        assert [LG.auto_structure(v) for v in (0.4, 11, 33, 66, 132)] == [
            "lv_vertical_300", "mv_delta_2500", "mv_delta_2500", "hv66_flat", "hv132_delta_ew"]


def test_endpoint():
    from backend.routes.analysis import LineConstantsRequest, line_constants_route
    r = line_constants_route(LineConstantsRequest(props=geo(), frequency=50))
    assert r["ok"] and r["x_per_km"] > 0.3
    bad = line_constants_route(LineConstantsRequest(props=geo(line_gmd_m=0), frequency=50))
    assert not bad["ok"] and "GMD" in bad["error"]
