"""Heat-balance rating [O3]. Anchors: the IEEE 738-2012 Drake worked example
(1025 A) and Eskom 240-152844641 Annex C."""
import math

import pytest

from backend.analysis import line_rating as LR
from backend.analysis.cable_sizing import run_cable_sizing
from backend.analysis.loadflow import run_load_flow
from backend.tests.test_overhead_line_audit import BY_ID, ESKOM, eskom_row, line_props, net

LOAD = {"rated_kva": 4000, "power_factor": 0.95}


def test_ieee_738_drake_example():
    """28.14 mm, 100 C / 40 C, 0.61 m/s across, R(100 C) = 9.390e-5 ohm/m,
    solar gain 22.44 W/m: q_c 81.9, q_r 39.1 W/m, 1025 A."""
    sun = 22.44 / (0.8 * 0.02814)
    qc, qr, qs = LR.heat_terms(28.14, 100, 40, 0.61, sun)
    assert (qc, qr, qs) == (pytest.approx(81.93, rel=0.01), pytest.approx(39.1, rel=0.01), pytest.approx(22.44, rel=1e-6))
    assert LR.ampacity(28.14, 9.390e-5, 100, 40, 0.61, sun) == pytest.approx(1025, rel=0.01)


@pytest.mark.parametrize("name", ESKOM)
def test_library_conditions_reproduce_eskom_rate_a(name):
    _r, a70, a80 = ESKOM[name]
    i = LR.conductor_ampacity(eskom_row(name), 75, 30, 0.6, 0)
    assert i == pytest.approx((a70 + a80) / 2, rel=0.065)


def _size(p, **k):
    return run_cable_sizing(p, **k)["cables"][0]


def test_hotter_ambient_cuts_more_than_the_square_root_law():
    p = net(line_props("acsr_zebra", 1, 22), 22, load=LOAD)
    at30, at50 = (_size(p, ambient_temp_c=t)["derated_ampacity_a"] for t in (30, 50))
    assert at30 == pytest.approx(BY_ID["acsr_zebra"]["rated_amps"], abs=0.1)
    c = BY_ID["acsr_zebra"]
    assert at50 / at30 == pytest.approx(
        LR.conductor_ampacity(c, 75, 50, .6, 0) / LR.conductor_ampacity(c, 75, 30, .6, 0), rel=1e-3)
    assert at50 / at30 < math.sqrt(25 / 45) + 0.03


def calc(cid="acsr_hare", **k):
    return line_props(cid, 1, 22, rating_basis="calc", **{**dict(rating_conductor_c=50, rating_ambient_c=35,
                                                                 rating_wind_ms=0.6, rating_sun_w_m2=1000), **k})


def test_own_conditions_reach_sizing_and_load_flow():
    p = net(calc(), 22, load=LOAD)
    want = LR.conductor_ampacity(BY_ID["acsr_hare"], 50, 35, 0.6, 1000)
    assert want < 0.5 * BY_ID["acsr_hare"]["rated_amps"]        # a 50 C line carries far less
    for amb in (20, 45):                                         # the study ambient must not move it
        assert _size(p, ambient_temp_c=amb)["derated_ampacity_a"] == pytest.approx(want, abs=0.2)
    br = next(b for b in run_load_flow(p).branches if b.elementId == "L")
    assert br.loading_pct == pytest.approx(br.i_amps / want * 100, rel=5e-3)


def test_recommendation_uses_the_same_conditions():
    p = net(calc("acsr_squirrel"), 22, load={"rated_kva": 8000, "power_factor": .95})
    c = _size(p)
    assert c["status"] == "fail"
    rec = next(r for r in BY_ID.values() if r["name"] == c["recommended_cable"])
    assert LR.conductor_ampacity(rec, 50, 35, 0.6, 1000) >= c["load_current_a"]


def test_saved_value_is_restored_on_dump():
    src = calc(rated_amps=393)
    p = net(dict(src), 22)
    assert p.components[3].props["rated_amps"] != 393
    assert p.model_dump()["components"][3]["props"] == src


@pytest.mark.parametrize("bad", [dict(rating_conductor_c=30), dict(rating_conductor_c=150), dict(overhead_type="")])
def test_refused_conditions(bad):
    with pytest.raises(LR.RatingError):
        LR.line_rating(calc(**bad))


@pytest.mark.parametrize("cid,amps", [("acsr_fox", 162), ("acsr_mink", 227), ("acsr_hare", 312), ("acsr_wolf", 405), ("acsr_zebra", 745)])
def test_sans_deterministic_basis(cid, amps):
    """SANS 10280-1 8.3: 40 C, 0.6 m/s, 1000 W/m2, 0.8. Typed conditions are ignored."""
    p = line_props(cid, 1, 22, rating_basis="sans", rating_ambient_c=10, rating_sun_w_m2=0)
    assert LR.line_rating(p)["amps"] == pytest.approx(amps, abs=1)
    c = _size(net(p, 22, load={"rated_kva": 1000, "power_factor": .95}), ambient_temp_c=20)
    assert c["derated_ampacity_a"] == pytest.approx(amps, abs=1)
