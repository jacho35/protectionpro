"""Sag and clearance. Anchors: the catenary arc length (exact elastic + thermal
balance, no parabola), the hand sum in the audit report, and the regulation table."""
import math

import pytest

from backend.analysis import line_sag as LS

HARE = {"overhead_type": "acsr_hare", "voltage_kv": 22, "sag_span_m": 100}


def arc(c, span):
    return 2 * c * math.sinh(span / (2 * c))


@pytest.mark.parametrize("cid,span", [("acsr_fox", 80), ("acsr_hare", 100), ("acsr_hare", 250), ("acsr_zebra", 300), ("aaac_50", 90)])
@pytest.mark.parametrize("t", [50, 75])
def test_unstretched_length_is_conserved(cid, span, t, monkeypatch):
    monkeypatch.setattr(LS, "_SLACK_T0", {})                 # elastic; slack aluminium: test_line_slack
    p = {"overhead_type": cid, "voltage_kv": 22, "sag_span_m": span, "rating_conductor_c": t}
    r = LS.line_sag(p)
    m = LS.mechanical(LS._cond(cid))
    w = m["mass"] / 1000 * LS.G
    l0 = []
    for h, temp in ((r["tension_ref_kn"] * 1000, 15), (r["tension_max_temp_kn"] * 1000, t)):
        l0.append(arc(h / w, span) / ((1 + h / (m["area"] * m["e"])) * (1 + m["beta"] * (temp - 15))))
    assert l0[0] == pytest.approx(l0[1], rel=3e-6)


def test_hand_value_from_the_audit(monkeypatch):
    """Hare, 100 m, 7.2 kN at 15 C: 0.727 m. C = H / w."""
    monkeypatch.setattr(LS, "_SLACK_T0", {})
    w = 0.427 * 9.81
    r = LS.line_sag({**HARE, "sag_c_m": 7200 / w})
    assert r["sag_ref_m"] == pytest.approx(w * 100 ** 2 / 8 / 7200, rel=1e-3) == pytest.approx(0.727, abs=1e-3)
    assert r["sag_max_temp_m"] == pytest.approx(1.80, abs=0.03)
    assert r["tension_ref_pct"] == pytest.approx(20, abs=0.05)


def test_no_temperature_change_changes_nothing():
    r = LS.line_sag({**HARE, "sag_ref_c": 50, "rating_conductor_c": 50})
    assert r["sag_max_temp_m"] == pytest.approx(r["sag_ref_m"], rel=1e-6)


@pytest.mark.parametrize("kv,place,need", [
    (0.4, "rural", 4.9), (0.4, "road", 6.1), (6.6, "rural", 5.5), (11, "rural", 5.5), (11, "road", 6.3), (22, "rural", 5.5),
    (22, "township", 5.5), (22, "road", 6.4), (22, "line", 0.9), (33, "rural", 5.5), (66, "rural", 5.7), (66, "road", 6.9),
    (88, "building", 3.4), (132, "rural", 6.3), (132, "road", 7.5), (275, "rural", 7.4), (400, "road", 9.3), (765, "rural", 10.4),
    (20, "road", 6.4), (800, "rural", None)])
def test_clearance_table(kv, place, need):
    assert LS.required_clearance(kv, place) == need


def test_limit_temperature_is_where_the_clearance_is_just_met():
    r = LS.line_sag({**HARE, "sag_span_m": 150, "sag_attach_m": 8.6})
    assert r["clearance_ok"] is False and 50 < r["limit_temp_c"] < 75
    at = LS.line_sag({**HARE, "sag_span_m": 150, "sag_attach_m": 8.6, "rating_conductor_c": r["limit_temp_c"]})
    assert at["clearance_m"] == pytest.approx(5.5, abs=1e-3)


def test_impossible_clearance_says_so():
    r = LS.line_sag({**HARE, "sag_attach_m": 5.0})
    assert r["clearance_ok"] is False and r["limit_temp_c"] is None
    assert any("even with a cold" in n for n in r["notes"])


def test_derived_mass_matches_eskom_where_both_exist():
    c = dict(LS._cond("acsr_hare"), id="x")
    assert LS.mechanical(c)["mass"] == pytest.approx(427, rel=0.01)


@pytest.mark.parametrize("bad", [dict(sag_span_m=0), dict(overhead_type=""), dict(overhead_type="abc_95"), dict(sag_c_m=20), dict(rating_conductor_c=5)])
def test_refused_input(bad):
    with pytest.raises(LS.SagError):
        LS.line_sag({**HARE, **bad})


def test_clearance_is_never_checked_below_50_c():
    """SANS 10280-1 9.1.1. The line may be rated lower; its clearance may not be."""
    a, b = (LS.line_sag({**HARE, "sag_attach_m": 9, "rating_conductor_c": t}) for t in (35, 50))
    assert a["clearance_m"] == b["clearance_m"] and any("50 °C" in n for n in a["notes"]) and not any("50 °C" in n for n in b["notes"])
