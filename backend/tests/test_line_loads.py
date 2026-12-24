"""Load cases on the line profile. References: force balance on a numerically
integrated blown cable, the SANS 10280-1 Annex C change-of-state equation
(solved here from the printed formula), and hand arithmetic."""
import math

import pytest

from backend.analysis import line_loads as LL
from backend.analysis import line_profile as LP
from backend.analysis import line_sag as LS
from backend.tests.test_line_profile import BASE, FLAT, run

HARE = LS.mechanical(LS._cond("acsr_hare"))
W = HARE["mass"] / 1000 * LS.G
D = LS._cond("acsr_hare")["od_mm"] / 1000


def annex_c(S, w0, C, wind, dt, area, e, alpha):
    """SANS 10280-1:2017 Annex C with no added weight or support movement:
    S + S^3 M1^2 / 24 T^2 = L0 (1 + (T - T0) / AE + alpha dt)."""
    T0, M1 = w0 * C, math.hypot(w0, wind)
    L0 = S + S ** 3 * w0 ** 2 / (24 * T0 ** 2)
    lo, hi = 100.0, 60000.0
    for _ in range(200):
        T = (lo + hi) / 2
        f = S + S ** 3 * M1 ** 2 / (24 * T ** 2) - L0 * (1 + (T - T0) / (area * e) + alpha * dt)
        lo, hi = (T, hi) if f > 0 else (lo, T)
    return T


def by(r, name):
    return [c for c in r["checks"] if c["name"] == name]


@pytest.mark.parametrize("span", [80, 150, 300])
def test_wind_tension_against_annex_c(span):
    r = run([(0, 20), (span, 20)])
    s = r["sections"][0]
    for key, pa, dt in (("tension_wind_kn", 1050, 0), ("tension_mv_kn", 420, -20)):
        H = annex_c(span, W, 1425, pa * D, dt, HARE["area"], HARE["e"], HARE["beta"])
        top = H * math.cosh(math.hypot(W, pa * D) * span / 2 / H)      # at the support
        assert s[key] * 1000 == pytest.approx(top, rel=4e-3), key
    assert by(r, "Tension, ultimate wind")[0]["value"] == pytest.approx(s["tension_wind_kn"] / 36 * 100, rel=1e-6)


def test_blown_inclined_span_is_in_equilibrium():
    """March the 3-D cable ODE from one support with the engine's tension: it
    must land on the other support, blown out by the reported amount."""
    L, h, pa = 200.0, 30.0, 575.0
    r = run([(0, 12), (200, 12)], [[0, 100], [200, 130]])
    we, phi, g = LL.swung([(L, h)], W, D * 1000, pa)
    # tension at 50 C from conservation of length, re-derived by bisection on the 3-D arc
    c0 = 1425
    L0 = LP._arc(c0, L, h) - LP._tension_ds(c0 * W, c0, L, h) / (HARE["area"] * HARE["e"])
    L0 *= 1 + HARE["beta"] * 35

    def cable(H, n=4000):
        """Resultant load is steady along the wire: integrate in the swung frame, then rotate."""
        lp, hp = g[0]
        lo, hi = -2.0, 2.0
        for _ in range(60):
            m = (lo + hi) / 2
            y, sl, ln, tds, ys = 0.0, m, 0.0, 0.0, [0.0]
            dx = lp / n
            for _i in range(n):
                k = we / H * math.sqrt(1 + sl * sl)
                sm = sl + k * dx / 2
                y += sm * dx
                q = math.sqrt(1 + sm * sm)
                ln += q * dx
                tds += H * q * q * dx
                sl += we / H * q * dx
                ys.append(y)
            lo, hi = (m, hi) if y < hp else (lo, m)
        return ln - tds / (HARE["area"] * HARE["e"]), ys
    lo, hi = 1000.0, 30000.0
    for _ in range(30):
        H = (lo + hi) / 2
        lo, hi = (H, hi) if cable(H)[0] > L0 else (lo, H)
    ys = cable(H)[1]
    hp = g[0][1]
    sag = max(hp * i / 4000 - y for i, y in enumerate(ys))
    assert r["spans"][0]["blowout_m"] == pytest.approx(sag * math.sin(phi), rel=2e-3)
    assert r["spans"][0]["swing_deg"] == pytest.approx(math.degrees(math.atan(575 * D / W)))


def test_vibration_limit_and_dampers():
    r = run([(0, 11), (100, 11)])
    assert by(r, "Vibration limit C at 15 °C")[0]["ok"] and not by(r, "Vibration limit C at 5 °C")
    r = run([(0, 11), (100, 11)], sag_c_m=1700)
    c = by(r, "Vibration limit C at 15 °C")[0]
    assert c["value"] == pytest.approx(1700) and c["limit"] == 1425 and not c["ok"] and r["all_ok"] is False
    r = run([(0, 11), (100, 11)], extra={"damped": True}, sag_c_m=1700)
    assert by(r, "Vibration limit C at 15 °C")[0]["ok"] and by(r, "Vibration limit C at 5 °C")[0]["limit"] == 2450


def test_level_line_wind_and_weight_spans():
    r = run([(0, 12), (80, 12), (200, 12)])
    p = r["poles"]
    assert [q["wind_span_m"] for q in p] == [40, 100, 60]
    for q in p:                                             # level supports: equal
        assert q["weight_hot_m"] == pytest.approx(q["wind_span_m"], abs=1e-6)
        assert q["weight_cold_m"] == pytest.approx(q["wind_span_m"], abs=1e-6) and not q["uplift"]


def test_weight_spans_add_up_to_the_line():
    r = run([(0, 11), (120, 11), (260, 12), (400, 11)], [[0, 100], [120, 118], [260, 109], [400, 140]])
    for k in ("weight_hot_m", "weight_cold_m"):
        assert sum(p[k] for p in r["poles"]) == pytest.approx(400, abs=1e-6)


def test_uplift_in_a_dip():
    g = [[0, 120], [100, 104], [200, 120]]
    r = run([(0, 11), (100, 11), (200, 11)], g)
    p = r["poles"][1]
    c = r["sections"][0]["tension_cold_kn"] * 1000 / W
    assert p["weight_cold_m"] == pytest.approx(100 - 2 * c * 16 / 100, rel=0.02) and p["weight_cold_m"] < 0   # parabola
    assert p["uplift"] and r["all_ok"] is False
    assert p["weight_hot_m"] > p["weight_cold_m"]


def test_strain_pole_is_looked_at_side_by_side_and_only_noted():
    """A pole high above one neighbour and low under the other: the total weight
    span is positive, but one insulator set is lifted."""
    g = [[0, 100], [100, 100], [200, 125]]
    dip = [[0, 85], [100, 100], [200, 112]]
    ra, rb = (run([(0, 11), {"d": 100, "h": 14, "strain": k}, (200, 11)], dip) for k in (False, True))
    a, b = ra["poles"][1], rb["poles"][1]
    assert [c["where"] for c in by(ra, "Uplift, cold")] == ["pole 2"] and not by(rb, "Uplift, cold")
    assert any("strain poles" in n and "2" in n for n in rb["notes"])
    assert a["weight_cold_m"] > 0 and not a["uplift"]
    assert b["weight_cold_m"] > 0 and b["uplift"]
    assert run([(0, 11), (100, 11), (200, 11)], g)["poles"][1]["uplift"]


def test_structure_limits():
    lim = {"limits": {"int_wind": 90, "int_weight": 150, "str_wind": 200}}
    r = run([(0, 12), (80, 12), (200, 12)], extra=lim)
    w = {c["where"]: c for c in by(r, "Wind span")}
    assert not w["pole 2"]["ok"] and w["pole 1"]["ok"] and w["pole 1"]["limit"] == 200
    assert [c["where"] for c in by(r, "Weight span")] == ["pole 2"]
    assert not any("limits are entered" in n for n in r["notes"])
    assert any("limits are entered" in n for n in run([(0, 12), (80, 12)])["notes"])


def test_stringing_table():
    r = run([(0, 12), (80, 12), (200, 12)], extra={"creep_c": 0})
    st = {q["t"]: q["tension_kn"] for q in r["sections"][0]["stringing"]}
    assert st[15] == pytest.approx(1425 * W / 1000, rel=1e-9)
    assert list(st.values()) == sorted(st.values(), reverse=True)
    c = run([(0, 12), (80, 12), (200, 12)], extra={"creep_c": 10})
    st2 = {q["t"]: q["tension_kn"] for q in c["sections"][0]["stringing"]}
    assert st2[15] == pytest.approx(st[5]) and st[15] < st2[25] < st[10]     # softer when new: less change per degree
    sag = r["spans"][1]["stringing_sag_m"]
    H = st[30] * 1000
    assert sag[LL.STRINGING_C.index(30)] == pytest.approx(H / W * (math.cosh(120 * W / 2 / H) - 1), rel=1e-6)
    assert c["spans"][0]["sag_hot_m"] == r["spans"][0]["sag_hot_m"]          # final sag is not moved


def test_object_kind_brings_its_clearance():
    r = run([(0, 12), (100, 12)], extra={"objects": [{"d": 50, "height": 5, "kind": "line"}, {"d": 60, "height": 3, "kind": "building"},
                                                     {"d": 70, "height": 3, "kind": "line", "need": 2}]})
    assert [o["required_m"] for o in r["spans"][0]["objects"]] == [0.9, 3.0, 2]


def test_unknown_strength_is_said():
    r = LP.line_profile({**BASE, "overhead_type": "aaac_100", "line_profile": {"ground": FLAT, "poles": [{"d": 0, "h": 11}, {"d": 90, "h": 11}]}})
    assert not by(r, "Tension, ultimate wind") and any("strength is not known" in n for n in r["notes"])


def test_mv_rule_only_to_33_kv():
    assert by(run([(0, 14), (100, 14)], voltage_kv=33), "Tension, cold with wind")
    assert not by(run([(0, 14), (100, 14)], voltage_kv=66), "Tension, cold with wind")


def test_side_clearance_table():
    assert [LL.side_clearance(k) for k in (11, 330, 400, 765, 800)] == [3.0, 3.0, 3.2, 5.5, None]
