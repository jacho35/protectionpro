"""Line on a ground profile. References are independent of the engine's closed
forms: a numerically integrated hanging cable, the published ruling-span change
of state, and dense sampling of the clearance."""
import math

import pytest

from backend.analysis import line_profile as LP
from backend.analysis import line_sag as LS

BASE = {"construction": "overhead", "overhead_type": "acsr_hare", "voltage_kv": 22}
FLAT = [[0, 100], [2000, 100]]


def run(poles, ground=FLAT, extra=None, **props):
    pr = {"ground": ground, "poles": [p if isinstance(p, dict) else {"d": p[0], "h": p[1]} for p in poles], **(extra or {})}
    return LP.line_profile({**BASE, "line_profile": pr, **props})


def integrate(H, w, L, h, n=20000):
    """Shoot y'' = (w/H) sqrt(1+y'^2) to the far support; return (length, integral of T ds, y samples)."""
    def shoot(s0):
        y, s, dx, ys, ln, tds = 0.0, s0, L / n, [0.0], 0.0, 0.0
        for _ in range(n):
            k1 = w / H * math.sqrt(1 + s * s)
            sm = s + k1 * dx / 2
            k2 = w / H * math.sqrt(1 + sm * sm)
            y += sm * dx
            ln += math.sqrt(1 + sm * sm) * dx
            tds += H * (1 + sm * sm) * dx
            s += k2 * dx
            ys.append(y)
        return y, ln, tds, ys
    lo, hi = h / L - 2, h / L + 2
    for _ in range(50):
        mid = (lo + hi) / 2
        lo, hi = (mid, hi) if shoot(mid)[0] < h else (lo, mid)
    _y, ln, tds, ys = shoot((lo + hi) / 2)
    return ln, tds, ys


@pytest.mark.parametrize("L,h,c", [(100, 0, 700), (150, 12, 1425), (300, -45, 900), (80, 25, 300)])
def test_span_geometry_against_numerical_integration(L, h, c):
    w = 4.19
    ln, tds, ys = integrate(c * w, w, L, h, 4000)
    assert LP._arc(c, L, h) == pytest.approx(ln, rel=1e-6)
    assert LP._tension_ds(c * w, c, L, h) == pytest.approx(tds, rel=1e-6)
    x0 = LP._low_point(c, L, h)
    assert LP._y(c, x0, L) == pytest.approx(h, abs=1e-9)
    for k in (1000, 2000, 3000):
        assert LP._y(c, x0, L * k / 4000) == pytest.approx(ys[k], abs=2e-3)


@pytest.mark.parametrize("span", [60, 100, 250])
def test_one_level_span_agrees_with_the_single_span_check(span):
    r = run([(0, 12), (span, 12)])
    s = LS.line_sag({**BASE, "sag_span_m": span, "sag_attach_m": 12})
    assert r["spans"][0]["sag_ref_m"] == pytest.approx(s["sag_ref_m"], rel=1e-6)
    assert r["spans"][0]["sag_hot_m"] == pytest.approx(s["sag_max_temp_m"], rel=2e-3)
    assert r["spans"][0]["clearance_m"] == pytest.approx(s["clearance_m"], abs=0.01)
    assert r["limit_temp_c"] == pytest.approx(s["limit_temp_c"], abs=0.5) if s["limit_temp_c"] else r["limit_temp_c"] is None


def test_level_section_follows_the_ruling_span():
    """Spans 80, 120, 100: every span takes the tension of sqrt(sum L^3 / sum L)."""
    r = run([(0, 14), (80, 14), (200, 14), (300, 14)])
    rs = math.sqrt((80 ** 3 + 120 ** 3 + 100 ** 3) / 300)
    sec = r["sections"][0]
    assert sec["ruling_span_m"] == pytest.approx(rs)
    m = LS.mechanical(LS._cond("acsr_hare"))
    w = m["mass"] / 1000 * LS.G
    h = LS.tension_at(1425 * w, w, rs, m["area"], m["e"], m["beta"], 60, LS.slack_of(LS._cond("acsr_hare"), m, 1425))
    assert sec["tension_hot_kn"] * 1000 == pytest.approx(h, rel=2e-3)
    for s in r["spans"]:
        assert s["sag_hot_m"] == pytest.approx(w * s["span_m"] ** 2 / 8 / h, rel=4e-3)


def test_inclined_section_conserves_unstressed_length(monkeypatch):
    monkeypatch.setattr(LS, "_SLACK_T0", {})                 # elastic; slack aluminium: test_line_slack
    ground = [[0, 100], [120, 118], [260, 109], [400, 140]]
    r = run([(0, 11), (120, 11), (260, 12), (400, 11)], ground)
    m = LS.mechanical(LS._cond("acsr_hare"))
    w, ae = m["mass"] / 1000 * LS.G, m["area"] * m["e"]
    tot = []
    for H, t in ((r["sections"][0]["tension_ref_kn"] * 1000, 0), (r["sections"][0]["tension_hot_kn"] * 1000, 60)):
        s = 0
        for sp in r["spans"]:
            ln, tds, _ = integrate(H, w, sp["span_m"], sp["rise_m"], 6000)
            s += ln - tds / ae
        tot.append(s / (1 + m["beta"] * t))
    assert tot[0] == pytest.approx(tot[1], rel=2e-6)


def test_clearance_is_the_true_minimum_on_rough_ground():
    ground = [[0, 100], [35, 101], [52, 104.5], [70, 102], [110, 99], [160, 103]]
    r = run([(0, 11), (160, 10)], ground)
    g = LP.Ground(ground)
    c = r["sections"][0]["tension_hot_kn"] * 1000 / (0.427 * 9.81)
    x0 = LP._low_point(c, 160, 2)
    dense = min((111 + LP._y(c, x0, x / 50) - g.at(x / 50), x / 50) for x in range(8001))
    s = r["spans"][0]
    assert s["clearance_m"] == pytest.approx(dense[0], abs=1e-4) and s["clearance_m"] <= dense[0] + 1e-12
    assert s["clearance_at_m"] == pytest.approx(dense[1], abs=0.05)


def test_strain_pole_separates_tensions():
    a = run([(0, 12), (60, 12), (260, 14)])
    b = run([(0, 12), {"d": 60, "h": 12, "strain": True}, (260, 14)])
    assert len(a["sections"]) == 1 and len(b["sections"]) == 2
    assert b["sections"][0]["tension_hot_kn"] < a["sections"][0]["tension_hot_kn"] < b["sections"][1]["tension_hot_kn"]
    c = run([{"d": 0, "h": 12, "c": 400}, {"d": 60, "h": 12, "strain": True}, (260, 14)])
    assert c["sections"][0]["c_ref_m"] == 400 and c["sections"][1]["c_ref_m"] == 1425


def test_road_zone_raises_the_requirement_only_there():
    z = {"zones": [{"from": 40, "to": 60, "place": "road"}]}
    r = run([(0, 9), (100, 9), (200, 9)], extra=z)
    assert [s["required_m"] for s in r["spans"]] == [6.4, 5.5]
    assert "roads" in r["spans"][0]["place"]
    assert 40 <= r["spans"][0]["clearance_at_m"] <= 60


def test_object_crossed():
    o = {"objects": [{"d": 50, "height": 5, "need": 2.5, "name": "Telkom line"}, {"d": 70, "height": 3}]}
    r = run([(0, 9), (100, 9)], extra=o)
    a, b = r["spans"][0]["objects"]
    assert a["clearance_m"] == pytest.approx(r["spans"][0]["clearance_m"] - 5, abs=1e-6) and a["ok"] is False
    assert r["ok"] is False and r["failing_spans"] == 1
    assert b["ok"] is None and any("not judged" in n for n in r["notes"])


def test_limit_temperature_just_meets_the_worst_span():
    g = [[0, 100], [150, 101.4], [420, 100]]
    p = [(0, 8.7), (140, 8.7), (290, 8.7), (420, 8.7)]
    r = run(p, g)
    assert r["ok"] is False and 50 < r["limit_temp_c"] < 75
    at = run(p, g, rating_conductor_c=r["limit_temp_c"])
    assert min(s["clearance_m"] - s["required_m"] for s in at["spans"]) == pytest.approx(0, abs=0.01)


def test_datum_and_direction_do_not_matter():
    g = [[0, 100], [90, 112], [210, 104]]
    a = run([(0, 11), (90, 12), (210, 11)], g)
    up = run([(0, 11), (90, 12), (210, 11)], [[x, z + 1500] for x, z in g])
    back = run([(0, 11), (120, 12), (210, 11)], [[210 - x, z] for x, z in reversed(g)])
    for q in (up, back):
        assert sorted(s["clearance_m"] for s in q["spans"]) == pytest.approx(sorted(s["clearance_m"] for s in a["spans"]), abs=1e-6)
        assert q["limit_temp_c"] == a["limit_temp_c"]


def test_above_765_kv_is_not_judged():
    r = run([(0, 25), (200, 25)], voltage_kv=800)
    assert r["ok"] is None and r["limit_temp_c"] is None


def test_feeder_length_mismatch_is_noted():
    assert any("feeder length" in n for n in run([(0, 11), (200, 11)], length_km=5)["notes"])
    assert not any("feeder length" in n for n in run([(0, 11), (200, 11)], length_km=0.2)["notes"])


def test_large_line_is_quick():
    import time
    g = [[10 * i, 100 + 8 * math.sin(i / 9)] for i in range(4001)]
    t = time.time()
    r = run([(100 * i, 11) for i in range(400)], g)
    assert len(r["spans"]) == 399 and time.time() - t < 12


@pytest.mark.parametrize("poles,ground,props", [
    ([(0, 10)], FLAT, {}), ([(0, 10), (0.5, 10)], FLAT, {}), ([(0, 10), (2500, 10)], FLAT, {}), ([(0, 0), (90, 10)], FLAT, {}),
    ([(0, "x"), (90, 10)], FLAT, {}), ([(0, 10), (90, 10)], [[0, 1]], {}), ([(0, 10), (90, 10)], [[0, 1], [0, 2], [100, 1]], {}),
    ([(0, 10), (90, 10)], FLAT, {"overhead_type": ""}), ([(0, 10), (90, 10)], FLAT, {"overhead_type": "abc_95"}),
    ([(0, 10), (90, 10)], FLAT, {"rating_conductor_c": 5}), ([(0, 10), (90, 10)], FLAT, {"sag_c_m": 20}),
    ([(0, 10), (900, 10)], FLAT, {"sag_c_m": 200})])
def test_refused_input(poles, ground, props):
    with pytest.raises(LS.SagError):
        run(poles, ground, **props)


def test_profile_survives_save_and_does_not_disturb_the_studies():
    from backend.analysis.loadflow import run_load_flow
    from backend.tests.test_overhead_line_audit import line_props, net
    pr = {"ground": [[0, 100.5], [200, 101]], "poles": [{"d": 0, "h": 10, "name": "007"}, {"d": 200, "h": 10}]}
    p = net(line_props("acsr_hare", 0.2, 22, line_profile=pr), 22, load={"rated_kva": 500, "power_factor": .9})
    assert p.model_dump()["components"][3]["props"]["line_profile"] == pr
    assert run_load_flow(p).converged
