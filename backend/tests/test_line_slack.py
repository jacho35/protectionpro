"""Slack aluminium and new conductor: line_sag.Slack, creep_of, in line_sag and line_profile."""
import math

import pytest

from backend.analysis import line_profile as LP, line_sag as LS

A_AL, A_ST = 104.98, 17.50                       # Hare: 6/1 x 4.72 mm
E_ST, B_ST = 190000.0, 11.5e-6
W = 0.427 * 9.81


def run(spans, cid="acsr_hare", hot=70, c=1425, **prof):
    d, poles = 0, [{"d": 0, "h": 14}]
    for L in spans:
        d += L
        poles.append({"d": d, "h": 14})
    return LP.line_profile({"overhead_type": cid, "voltage_kv": 22, "rating_conductor_c": hot, "sag_c_m": c,
                            "line_profile": {"ground": [[0, 100], [d, 100]], "poles": poles, **prof}})


@pytest.mark.parametrize("span", [15, 45, 80, 200])
@pytest.mark.parametrize("t", [-5, 30, 50, 75, 100])
def test_against_two_separate_metals(span, t):
    """Steel and aluminium as two springs with one length; aluminium cannot push."""
    m = LS.mechanical(LS._cond("acsr_hare"))
    ea = m["area"] * m["e"]
    es = E_ST * m["area"] / 7
    el = ea - es
    b_al = (ea * m["beta"] - es * B_ST) / el
    s = LS.slack_of(LS._cond("acsr_hare"), m, 1425)
    h0 = 1425 * W
    # aluminium's share at 15 C, from its slack temperature at zero tension
    h_al = (h0 - s.k * (15 - s.t0)) * el / ea
    assert 0.3 < h_al / h0 < 0.6

    def pull(e):
        return max(0.0, h_al + el * (e - b_al * (t - 15))) + (h0 - h_al) + es * (e - B_ST * (t - 15))

    q = (W * span) ** 2 / 24
    lo, hi = -0.01, 0.01
    for _ in range(100):                         # strain at which the span is as long as the conductor
        e = (lo + hi) / 2
        h = pull(e)
        if h > 0 and q / h ** 2 - q / h0 ** 2 < e:
            hi = e
        else:
            lo = e
    assert LS.tension_at(h0, W, span, m["area"], m["e"], m["beta"], t - 15, s) == pytest.approx(pull((lo + hi) / 2), rel=1e-4)


@pytest.mark.parametrize("cid,spans", [("acsr_hare", [45]), ("acsr_hare", [80, 60, 95]), ("acsr_chickadee", [30]), ("acsr_fox", [70])])
def test_only_the_hot_side_changes(cid, spans, monkeypatch):
    a = run(spans, cid, damped=True)
    monkeypatch.setattr(LS, "_SLACK_T0", {})
    b = run(spans, cid, damped=True)
    for x, y in zip(a["spans"], b["spans"]):
        assert x["sag_hot_m"] < y["sag_hot_m"] and x["sag_ref_m"] == y["sag_ref_m"]
    for x, y in zip(a["sections"], b["sections"]):
        for k in ("tension_cold_kn", "tension_wind_kn", "tension_mv_kn", "c15_m"):
            assert x[k] == pytest.approx(y[k], rel=1e-9)
    less = max(y["sag_hot_m"] - x["sag_hot_m"] for x, y in zip(a["spans"], b["spans"]))
    said = [n for n in a["notes"] if "goes slack" in n]
    assert (f"{less:.2f} m less" in said[0]) if less >= 0.01 else not said
    assert not any("goes slack" in n for n in b["notes"])


def test_long_span_and_other_constructions_stay_elastic(monkeypatch):
    long, wolf, aaac = run([400]), run([60], "acsr_wolf"), run([60], "aaac_50")
    monkeypatch.setattr(LS, "_SLACK_T0", {})
    for x, y in ((long, run([400])), (wolf, run([60], "acsr_wolf")), (aaac, run([60], "aaac_50"))):
        assert x["spans"][0]["sag_hot_m"] == pytest.approx(y["spans"][0]["sag_hot_m"], abs=1e-6)


def test_hot_sag_still_grows_with_temperature_and_both_tools_agree():
    last = 0
    for t in range(50, 101, 5):
        r = run([60], hot=t)
        s = LS.line_sag({"overhead_type": "acsr_hare", "voltage_kv": 22, "sag_span_m": 60, "rating_conductor_c": t})
        assert r["spans"][0]["sag_hot_m"] > last
        assert s["sag_max_temp_m"] == pytest.approx(r["spans"][0]["sag_hot_m"], abs=2e-3)
        last = r["spans"][0]["sag_hot_m"]


def test_stringing_at_another_reference_temperature_is_the_same_line():
    a = run([80, 60])
    c5 = LP.section_tension(1425 * W, [(80, 0), (60, 0)], W, 122.48 * 80400, 19.31e-6, -10) / W
    b = LP.line_profile({"overhead_type": "acsr_hare", "voltage_kv": 22, "rating_conductor_c": 70, "sag_c_m": c5, "sag_ref_c": 5,
                         "line_profile": {"ground": [[0, 100], [140, 100]], "poles": [{"d": 0, "h": 14}, {"d": 80, "h": 14}, {"d": 140, "h": 14}]}})
    assert b["spans"][0]["sag_hot_m"] == pytest.approx(a["spans"][0]["sag_hot_m"], abs=1e-3)
    assert b["sections"][0]["stringing"][5]["tension_kn"] == pytest.approx(a["sections"][0]["stringing"][5]["tension_kn"], rel=1e-4)


def test_creep_of_the_conductor_the_users_own_and_none():
    st = lambda r: [q["tension_kn"] for q in r["sections"][0]["stringing"]]
    own, typed, final = run([80]), run([80], creep_c=16), run([80], creep_c=0)
    assert own["creep_c"] == 16 and st(own) == pytest.approx(st(typed)) and all(x > y for x, y in zip(st(own), st(final)))
    assert "for this conductor type" in own["creep_text"] and "you entered" in typed["creep_text"] and "final values" in final["creep_text"]
    assert run([80], c=1800, damped=True)["creep_c"] == 19
    wolf = run([80], "acsr_wolf")
    assert wolf["creep_c"] == 0 and "enter one" in wolf["creep_text"]
    assert run([80], "acsr_wolf", creep_c=12)["creep_c"] == 12
    assert own["spans"][0]["sag_hot_m"] == final["spans"][0]["sag_hot_m"]
