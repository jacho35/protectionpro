"""Staircase lighting: geometry, light on the treads, floors above and below, emergency route."""
import math

import numpy as np
import pytest

from backend.analysis import room_lighting as RL
from backend.analysis import stair_lighting as SL
from backend.analysis.photometry import generic_optic

POLY = [[0, 0], [4.94, 0], [4.94, 2.6], [0, 2.6]]


def lum(x, y, **k):
    return dict({"id": f"{x}", "name": f"L{x}", "x": x, "y": y, "photometryId": "p", "mount": "surface"}, **k)


def stair(me=0, lums=None, n=2, poly=POLY, **k):
    lums = [lum(.75, 1.3), lum(4.3, 1.3)] if lums is None else lums
    lv = [{"z": 3.0 * i, "up": 3.0 if i < n - 1 else 0, "ceilH": 2.6, "here": i == me, "luminaires": lums, "emerg": [dict(q, emergPct=20) for q in lums]}
          for i in range(max(me - 1, 0), min(me + 2, n))]
    s = dict({"type": "half", "turn": "left", "dir": 0, "risers": 18, "going": .28, "width": 1.25, "start": 1.5, "standard": "SANS", "levels": lv}, **k)
    return {"id": "s", "name": "Stair", "polygon": poly, "rhoC": .7, "rhoW": .5, "rhoF": .2, "mf": .8, "targets": {"em": 100, "uo": .4}, "stair": s}


def run(r):
    out = RL.run_room_lighting({"rooms": [r], "photometry": {"p": generic_optic("generic_panel", 2562.0, 25.0)}})
    return (out.get("rooms") or out.get("results"))[0]


def test_steps_and_landings():
    st = SL.Stair(stair()["stair"], np.array(POLY, float), "S")
    t = st.steps(3.0)
    assert len(t) == 16 and st.n1 == 9 and st.end == pytest.approx(3.74)
    assert t[0][4] == pytest.approx(3 / 18) and t[7][4] == pytest.approx(8 * 3 / 18) and t[8][4] == pytest.approx(10 * 3 / 18)
    z, _ = st.walk(np.array([.5, 4.5, 2.0, 2.0]), np.array([1.3, 1.3, .5, 1.3]), 3.0, False)
    assert z[0] == 0 and z[1] == pytest.approx(1.5) and z[2] == pytest.approx(2 * 3 / 18) and math.isnan(z[3])   # the open well
    way = st.route(3.0)
    assert np.isfinite(st.walk(way[:, 0], way[:, 1], 3.0, False)[0]).all()


def test_matches_ray_trace():
    """Backward Monte Carlo of the same stair, written apart from the engine: means 135.0 and 161.5 lx at 24 points each."""
    r = run(stair(0, n=3))
    g = r["grid"]
    want = [((.48, .07), 126.8), ((3.36, .75), 117.4), ((2.26, .89), 112.7), ((2.40, 2.26), 80.8), ((4.46, 1.44), 171.2), ((1.30, 1.03), 164.8)]
    for (x, y), lx in want:
        k = int((y - g["y0"]) / g["dy"]) * g["nx"] + int((x - g["x0"]) / g["dx"])
        assert g["values"][k] == pytest.approx(lx, rel=0.06)


def test_flux_is_conserved():
    f = run(stair(1, n=3))["fluxBalance"]
    assert f["absorbed"] == pytest.approx(f["emitted"], rel=0.02)


def test_turned_and_mirrored_stairs_agree():
    a = run(stair())["workplane"]["Em"]
    P = [[-y, x] for x, y in POLY]
    b = run(stair(lums=[lum(-1.3, .75, rotate=90), lum(-1.3, 4.3, rotate=90)], poly=P, dir=90))["workplane"]["Em"]
    c = run(stair(turn="right"))["workplane"]["Em"]
    assert b == pytest.approx(a, rel=0.02) and c == pytest.approx(a, rel=0.02)


def test_light_of_the_next_floor_counts_and_flights_shade():
    both = stair()
    alone = stair()
    alone["stair"]["levels"][1]["luminaires"] = []
    assert run(both)["workplane"]["Em"] > 1.2 * run(alone)["workplane"]["Em"]
    flat = dict(both, ceilH=2.6, workH=0, luminaires=both["stair"]["levels"][0]["luminaires"])
    flat.pop("stair")
    assert run(flat)["workplane"]["Em"] > run(alone)["workplane"]["Em"]


def test_fitting_over_the_open_well_is_left_out_and_said():
    r = run(stair(lums=[lum(.75, 1.3), lum(2.6, 1.3)]))
    assert any("open well" in w for w in r["warnings"])


def test_emergency_route_and_fire_clause():
    r = run(stair())
    c = {q["key"]: q for q in r["checks"]}
    assert c["fire"]["req"] == 50 and c["emC"]["req"] == 1 and c["emR"]["req"] == 40
    s = stair()
    for L in s["stair"]["levels"]:
        L["emerg"] = []
    r = run(s)
    assert "emC" not in {q["key"] for q in r["checks"]} and any("not checked" in n for n in r["notes"])


def test_top_floor_is_its_landing_only():
    r = run(stair(1))
    assert [p["part"] for p in r["stair"]["parts"]] == ["Landing"]


def test_straight_stair():
    r = run(stair(type="straight", risers=10, poly=[[0, 0], [5, 0], [5, 1.2], [0, 1.2]], width=0, start=0, lums=[lum(.6, .6), lum(4.4, .6)]))
    assert r.get("error") is None and len([p for p in r["stair"]["parts"] if p["part"].startswith("Tread")]) == 9


def test_too_long_is_an_error_not_a_guess():
    assert "too long" in run(stair(going=.45))["error"]
    assert "does not fit" in run(stair(width=1.6))["error"]


def test_cells_fill_every_tread_and_landing_exactly():
    """Each cell lies on one tread or landing, and together they cover it: nothing over an edge, no bare strip."""
    r = run(stair())
    st = SL.Stair(stair()["stair"], np.array(POLY, float), "S")
    rects = [(0, 1.5, 0, 2.6, 0.0), st.half(3.0)] + [t[:5] for t in st.steps(3.0)]
    left = r["stair"]["cells"]
    for a, b, c, d, z in rects:
        on = [q for q in left if abs(q["z"] - z) < 1e-3]
        assert on
        for q in on:
            assert all(a - 1e-3 <= x <= b + 1e-3 and c - 1e-3 <= y <= d + 1e-3 for x, y in q["p"])
        assert sum((q["p"][1][0] - q["p"][0][0]) * (q["p"][2][1] - q["p"][1][1]) for q in on) == pytest.approx((b - a) * (d - c), rel=2e-3)
    assert min(v for v in r["grid"]["values"] if v is not None) >= r["workplane"]["Emin"]
