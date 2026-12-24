"""Overhead line audit, first-principles regression tests (findings O3, O4, O6, O7).

References come from outside the engine: Eskom 240-152844641 Rev 2 Annex C,
strand geometry, and hand IEC 60909 sums. IDs match the in-code markers.
"""
import json
import math
import re
from pathlib import Path

import pytest

from backend.analysis import conductor_temp as CT
from backend.analysis.cable_sizing import STANDARD_OVERHEAD_LINES as LIB, run_cable_sizing
from backend.analysis.fault import run_fault_analysis
from backend.analysis.line_sag import mechanical
from backend.analysis.loadflow import run_load_flow
from backend.models.schemas import Component, ProjectData, Wire

BY_ID = {r["id"]: r for r in LIB}
# Annex C: DC resistance at 20 C, Rate A at 70 C and 80 C
ESKOM = {"squirrel": (1.3677, 138, 150), "fox": (.7822, 196, 213), "mink": (.4546, 270, 294),
         "hare": (.2733, 376, 410), "wolf": (.1828, 498, 547), "chickadee": (.1427, 559, 608),
         "panther": (.1363, 606, 662), "bear": (.1093, 706, 773), "kingbird": (.0891, 771, 837),
         "aaac_acacia": (1.39, 145, 157), "aaac_35": (.785, 209, 230), "aaac_pine": (.462, 293, 320), "aaac_oak": (.279, 391, 432),
         "goat": (.0891, 813, 889), "tern": (.0718, 894, 970), "zebra": (.0674, 938, 1024)}


def eskom_row(name):
    return BY_ID.get(name) or BY_ID["acsr_" + name]


def line_props(cid, km=10, kv=11, **over):
    r = BY_ID[cid]
    p = {"name": "L", "construction": "overhead", "overhead_type": cid, "length_km": km,
         "voltage_kv": kv, "r_per_km": r["r_per_km"], "x_per_km": r["x_per_km"],
         "r0_per_km": r["r_per_km"] + 0.148, "x0_per_km": 3.5 * r["x_per_km"],
         "rated_amps": r["rated_amps"], "num_parallel": 1}
    p.update(over)
    return p


def net(line, kv=11, mva=250, load=None):
    c = lambda i, t, p: Component(id=i, type=t, x=0, y=0, props=p)
    w = lambda i, a, b: Wire(id=i, fromComponent=a, fromPort="o", toComponent=b, toPort="i")
    comps = [c("u", "utility", {"voltage_kv": kv, "fault_mva": mva, "x_r_ratio": 10, "z0_z1_ratio": 1.0}),
             c("A", "bus", {"voltage_kv": kv}), c("B", "bus", {"voltage_kv": kv}), c("L", "cable", line)]
    wires = [w("1", "u", "A"), w("2", "A", "L"), w("3", "L", "B")]
    if load:
        comps.append(c("ld", "static_load", dict(load, voltage_kv=kv)))
        wires.append(w("4", "B", "ld"))
    return ProjectData(projectName="t", baseMVA=100, frequency=50, components=comps, wires=wires)


class TestO3O7Library:
    def test_frontend_mirror_is_identical(self):
        js = (Path(__file__).parents[2] / "frontend/js/constants.js").read_text(encoding="utf-8")
        block = js.split("const STANDARD_OVERHEAD_LINES = [", 1)[1].split("];", 1)[0]
        rows = {}
        for line in block.strip().splitlines():
            if line.strip().startswith("//"):
                continue
            obj = re.sub(r"(\w+): ", r'"\1": ', line.strip().rstrip(",")).replace("'", '"')
            d = json.loads(obj)
            rows[d["id"]] = d
        assert list(rows) == [r["id"] for r in LIB]
        for r in LIB:
            for k, v in r.items():
                assert rows[r["id"]][k] == v, (r["id"], k)

    @pytest.mark.parametrize("name", ESKOM)
    def test_eskom_resistance_and_rate_a(self, name):
        r20, a70, a80 = ESKOM[name]
        row = eskom_row(name)
        assert row["r_per_km"] == r20
        assert row["rated_amps"] == pytest.approx((a70 + a80) / 2, abs=1)

    def test_area_is_the_aluminium_area(self):
        for r in LIB:
            if r["material"] == "ACSR":
                n = int(r["strands"].split("/")[0])
                assert r["size_mm2"] == pytest.approx(n * math.pi / 4 * r["wire_mm"] ** 2, abs=0.51), r["id"]

    def test_eskom_aaac_rows(self):
        for cid, area, mass, uts in (("aaac_acacia", 23.79, 65, 6.69), ("aaac_35", 42.18, 115, 11.86), ("aaac_pine", 71.65, 196, 20.2), ("aaac_oak", 118.9, 325, 33.33)):
            r, m = BY_ID[cid], mechanical(BY_ID[cid])
            assert (m["area"], m["mass"], m["uts"], m["derived"]) == (area, mass, uts, False)
            assert 7 * math.pi / 4 * r["wire_mm"] ** 2 == pytest.approx(area, abs=0.03) and r["size_mm2"] == round(area) and r["od_mm"] == pytest.approx(3 * r["wire_mm"])
            assert r["r_per_km"] == pytest.approx(32.8 / area * 1.013, rel=0.015)      # alloy strand with lay
        rows = [r for r in LIB if r["material"] == "AAAC"]
        for k, up in (("size_mm2", 1), ("rated_amps", 1), ("r_per_km", -1), ("x_per_km", -1)):
            v = [up * r[k] for r in rows]
            assert v == sorted(v), k

    @pytest.mark.parametrize("cid,kind", [("acsr_fox", "ACSR"), ("aaac_35", "AAAC"), ("aaac_200", "ACSR")])
    def test_a_larger_conductor_stays_in_its_own_kind(self, cid, kind):
        load = {"rated_kva": {"aaac_200": 23000}.get(cid, 9000), "power_factor": 0.95}
        c = run_cable_sizing(net(line_props(cid, 0.2, 22), 22, load=load))["cables"][0]
        assert c["status"] == "fail" and c["recommended_cable"].startswith(kind), c["recommended_cable"]

    def test_rating_rises_as_resistance_falls(self):
        """Fox 37 mm2 used to outrank Ferret 42, and Bear 264 outranked Zebra 428."""
        rows = sorted((r for r in LIB if r["material"] == "ACSR"), key=lambda r: -r["r_per_km"])
        amps = [r["rated_amps"] for r in rows]
        # Chickadee (18/1) is thinner than Lynx for less resistance: allow 2 %
        assert all(b >= a * 0.98 for a, b in zip(amps, amps[1:]))

    def test_default_ambient_does_not_inflate_the_rating(self):
        p = net(line_props("acsr_fox", 0.5, 22), 22, load={"rated_kva": 4000, "power_factor": 0.95})
        assert run_cable_sizing(p)["cables"][0]["derated_ampacity_a"] == pytest.approx(204, abs=0.1)


class TestO6EarthReturn:
    @pytest.mark.parametrize("cid,kv,mva,km", [("acsr_dog", 11, 250, 10), ("acsr_zebra", 132, 5000, 50)])
    def test_minimum_ik1_hand_sum(self, cid, kv, mva, km):
        p = line_props(cid, km, kv)
        rise = p["r_per_km"] * CT.TEMP_COEFF["ACSR"] * 180          # 20 -> 200 C
        zq = kv ** 2 / mva                                           # c = 1.0
        xq = zq / math.sqrt(1.01)
        q = complex(0.1 * xq, xq)
        z1 = q + complex(p["r_per_km"] + rise, p["x_per_km"]) * km
        z0 = q + complex(p["r0_per_km"] + rise, p["x0_per_km"]) * km
        hand = math.sqrt(3) * kv / abs(2 * z1 + z0)
        f = run_fault_analysis(net(p, kv, mva), fault_bus_id="B", fault_type="slg",
                               voltage_factor=1.0, conductor_temperature_c="final")
        assert f.buses["B"].ik1 == pytest.approx(hand, rel=1e-3)

    def test_unset_r0_stays_unset(self):
        p = {"construction": "overhead", "r_per_km": 0.3, "r0_per_km": 0}
        CT.apply_to_props(p)
        assert p["r0_per_km"] == 0

    def test_retarget_and_dump(self):
        p = net(line_props("acsr_dog"))
        d = p.model_dump()
        assert d["components"][3]["props"]["r0_per_km"] == pytest.approx(0.2733 + 0.148)


class TestO4MissingConductor:
    BLANK = {"name": "OHL 1", "construction": "overhead", "r_per_km": 0.1, "x_per_km": 0.08,
             "r0_per_km": 0, "x0_per_km": 0, "rated_amps": 400, "length_km": 10, "voltage_kv": 11}

    def test_disclosed_by_fault_and_load_flow(self):
        p = net(dict(self.BLANK), load={"rated_kva": 500, "power_factor": 0.9})
        f = run_fault_analysis(p, fault_bus_id="B")
        assert any("no conductor" in a and "OHL 1" in a for a in f.study_assumptions)
        lf = run_load_flow(p)
        assert any("no conductor" in w.message for w in lf.warnings)

    def test_typed_or_chosen_line_is_not_flagged(self):
        assert not CT.conductor_missing(dict(self.BLANK, r_per_km=0.3))
        assert not CT.conductor_missing(dict(self.BLANK, overhead_type="acsr_dog"))
        assert not CT.conductor_missing(dict(self.BLANK, construction="cable"))
