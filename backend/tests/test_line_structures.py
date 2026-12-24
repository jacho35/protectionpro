"""Structure table: synthetic values only (the real table is not in the repository)."""
import json

import pytest

from backend.analysis import line_structures as ST
from backend.analysis.line_sag import SagError
from backend.tests.test_line_profile import run

TABLE = {"source": "Test table", "c_max_m": 1425, "conductors": {"acsr_hare": "h", "acsr_fox": "f"}, "planting_m": {"11": 1.8, "12": 2.0},
         "groups": {"h": {"I1": {"name": "Inter", "kind": "int", "span33_m": 90, "span22_m": 150, "angle_deg": [0, 0], "poles": [[11, 160, 110, 200], [12, 160, 95, 0], [12, 180, 130, 260]]},
                          "I5": {"name": "Inter small angle", "kind": "int", "span33_m": 80, "span22_m": 120, "angle_deg": [1, 5], "poles": [[11, 160, 140, 210]]},
                          "S30": {"name": "Strain angle", "kind": "strain", "span33_m": 200, "span22_m": 400, "angle_deg": [11, 30], "poles": [[12, 180, 250, 450]]},
                          "S1": {"name": "Strain", "kind": "strain", "span33_m": 200, "span22_m": 400, "poles": [[11, 160, 300, 500], [12, 160, -1, 500]]},
                          "E1": {"name": "End", "kind": "end", "span33_m": 200, "span22_m": 400, "poles": [[11, 160, 55, 90]]},
                          "Z": {"name": "None usable", "kind": "int", "span33_m": 1, "span22_m": 1, "poles": [[11, 160, 0, 0]]}},
                    "f": {}}}


@pytest.fixture(autouse=True)
def folder(tmp_path, monkeypatch):
    (tmp_path / "line_structures.json").write_text(json.dumps(TABLE))
    monkeypatch.setenv("PP_DXF_TEMPLATES", str(tmp_path))
    return tmp_path


def named(r, name):
    return {c["where"]: c for c in r["checks"] if c["name"] == name}


def line(picks, h=9, **kw):
    return run([(0, h), (100, h), {"d": 220, "h": h, "strain": True}, (300, h)], extra={"limits": picks}, **kw)


ALL = {"int_pick": "I1|11|160", "str_pick": "S1|11|160", "end_pick": "E1|11|160"}


def test_each_pole_class_takes_its_own_limits():
    w = named(line(ALL), "Wind span")
    assert {k: c["limit"] for k, c in w.items()} == {"pole 1": 55, "pole 2": 110, "pole 3": 300, "pole 4": 55}
    assert w["pole 2"]["value"] == 110 and w["pole 2"]["ok"] and "Test table" in w["pole 2"]["source"]
    assert {k: c["limit"] for k, c in named(line(ALL), "Weight span").items()}["pole 2"] == 200


def test_unusable_poles_are_never_offered():
    s = {x["id"]: x["poles"] for x in ST.options("acsr_hare")["structures"]}
    assert s["I1"] == [[11, 160, 110, 200], [12, 180, 130, 260]] and s["S1"] == [[11, 160, 300, 500]] and "Z" not in s
    assert ST.options("acsr_fox") == {"available": True, "source": "Test table", "structures": []}


@pytest.mark.parametrize("pick", ["I1|12|160", "S1|11|160", "Z|11|160", "nope|11|160", "I1|13|160", "I1", "I1|x|y"])
def test_a_choice_that_may_not_be_used_is_refused(pick):
    """Zero, negative, wrong class, unknown: an error, never an unchecked pole."""
    with pytest.raises(SagError, match="intermediate"):
        line({**ALL, "int_pick": pick})


def test_changed_conductor_or_voltage_is_refused():
    for kw in ({"overhead_type": "acsr_fox"}, {"voltage_kv": 66}):
        with pytest.raises(SagError):
            line(ALL, h=20, **kw)


def test_a_choice_beats_typed_numbers():
    assert named(line({**ALL, "int_wind": 9999}), "Wind span")["pole 2"]["limit"] == 110


def test_typed_strain_limits_still_cover_the_end_poles():
    w = named(line({"str_wind": 70}), "Wind span")
    assert set(w) == {"pole 1", "pole 3", "pole 4"}
    w = named(line({"str_wind": 70, "end_wind": 45}), "Wind span")
    assert w["pole 1"]["limit"] == 45 and w["pole 3"]["limit"] == 70


def test_span_for_conductor_spacing_uses_the_tighter_end():
    a = named(line(ALL), "Span for conductor spacing")
    assert {k: c["limit"] for k, c in a.items()} == {"1 to 2": 150, "2 to 3": 150, "3 to 4": 400} and all(c["ok"] for c in a.values())
    b = named(line(ALL, voltage_kv=33), "Span for conductor spacing")
    assert b["1 to 2"]["limit"] == 90 and not b["1 to 2"]["ok"] and b["3 to 4"]["ok"]


def test_attachment_must_be_reachable():
    a = named(line(ALL, h=9.2), "Attachment height")
    assert a["pole 2"]["limit"] == pytest.approx(9.2) and all(c["ok"] for c in a.values())
    assert not named(line(ALL, h=9.3), "Attachment height")["pole 2"]["ok"]


def test_tighter_stringing_than_the_table_is_said():
    assert not any("C of" in n for n in line(ALL)["notes"])
    assert any("1425 m" in n for n in line(ALL, sag_c_m=1600)["notes"])


def test_no_table_on_the_server(folder):
    (folder / "line_structures.json").unlink()
    assert ST.options("acsr_hare") == {"available": False, "source": "", "structures": []}
    r = line(ALL)
    assert r["all_ok"] is False and not named(r, "Wind span")
    assert any("not on this server" in n for n in r["notes"])


def test_broken_file_counts_as_none(folder):
    (folder / "line_structures.json").write_text("{")
    assert ST.options("acsr_hare")["available"] is False


def bent(poles, picks=ALL, **kw):
    base = [{"d": 0, "h": 9}, {"d": 100, "h": 9}, {"d": 220, "h": 9, "strain": True}, {"d": 300, "h": 9}]
    for i, extra in poles.items():
        base[i].update(extra)
    return run(base, extra={"limits": picks}, **kw)


def test_one_pole_can_have_its_own_structure():
    r = bent({1: {"pick": "I5|11|160"}})
    w = named(r, "Wind span")
    assert w["pole 2"]["limit"] == 140 and w["pole 3"]["limit"] == 300 and w["pole 1"]["limit"] == 55
    assert [p["structure"] for p in r["poles"]] == ["E1, 11 m, 160 mm", "I5, 11 m, 160 mm", "S1, 11 m, 160 mm", "E1, 11 m, 160 mm"]
    assert named(r, "Span for conductor spacing")["1 to 2"]["limit"] == 120          # its spacing counts on both sides
    assert named(r, "Span for conductor spacing")["2 to 3"]["limit"] == 120


def test_own_structure_works_without_a_class_structure():
    r = bent({1: {"pick": "I1|11|160"}}, picks={})
    assert set(named(r, "Wind span")) == {"pole 2"}
    assert any("poles 1, 3, 4" in n and "not fully checked" in n for n in r["notes"])


@pytest.mark.parametrize("i,pick", [(1, "S1|11|160"), (2, "I1|11|160"), (0, "S1|11|160"), (1, "I1|12|160"), (1, "x")])
def test_own_structure_that_may_not_be_used_names_the_pole(i, pick):
    with pytest.raises(SagError, match=f"pole {i + 1} "):
        bent({i: {"pick": pick}})


@pytest.mark.parametrize("angle,pick,ok", [(0, "I1|11|160", True), (0.9, "I1|11|160", True), (1.1, "I1|11|160", False), (5, "I5|11|160", True), (5.1, "I5|11|160", False)])
def test_line_angle_against_the_structure(angle, pick, ok):
    c = named(bent({1: {"pick": pick, "angle": angle}}), "Line angle")["pole 2"]
    assert c["value"] == angle and c["ok"] is ok


def test_structure_for_a_larger_angle_is_noted_not_failed():
    r = bent({2: {"pick": "S30|12|180", "angle": 5}})
    assert named(r, "Line angle")["pole 3"]["ok"] and any("larger line angle" in n and "pole 3" in n for n in r["notes"])


def test_angle_without_a_known_range_is_said():
    assert any("pulls sideways" in n and "pole 3" in n for n in bent({2: {"angle": 20}})["notes"])      # S1 has no range
    assert any("pulls sideways" in n for n in bent({1: {"angle": 3}}, picks={"int_wind": 200, "int_weight": 200})["notes"])
    assert not any("pulls sideways" in n for n in bent({})["notes"])


@pytest.mark.parametrize("angle", [-1, 121, "x", float("nan")])
def test_bad_angle_is_refused(angle):
    with pytest.raises(SagError):
        bent({1: {"angle": angle}})


def test_a_strain_structure_is_never_used_for_an_end_pole():
    r = bent({}, picks={"str_pick": "S1|11|160"})
    assert set(named(r, "Wind span")) == {"pole 3"}
    assert any("poles 1, 2, 4" in n for n in r["notes"])


# ── Strength not known, or calculated ──
def extended(folder):
    t = json.loads(json.dumps(TABLE))
    t["groups"]["h"].update({
        "A1": {"name": "A int", "kind": "int", "span33_m": None, "span22_m": 145, "angle_deg": [0, 0], "source": "worked out", "calculated": True, "poles": [[11, 160, 115, 170]]},
        "A3": {"name": "A angle", "kind": "strain", "span33_m": None, "span22_m": 130, "angle_deg": [1, 60], "source": "drawing", "poles": [[11, 160, None, None], [12, 160, None, 90], [12, 180, 90, None]]}})
    (folder / "line_structures.json").write_text(json.dumps(t))


def test_calculated_limits_are_marked(folder):
    extended(folder)
    r = line({**ALL, "int_pick": "A1|11|160"})
    c = named(r, "Wind span")["pole 2"]
    assert c["limit"] == 115 and "worked out" in c["source"] and "Test table" not in c["source"]
    assert any("A1 are calculated" in n for n in r["notes"]) and not any("calculated, not" in n for n in line(ALL)["notes"])
    with pytest.raises(SagError):
        line({**ALL, "int_pick": "A1|11|160"}, voltage_kv=33)      # no span for spacing at that voltage


def test_unknown_strength_is_never_a_pass(folder):
    extended(folder)
    assert {x["id"]: x["poles"] for x in ST.options("acsr_hare")["structures"]}["A3"] == [[11, 160, None, None]]   # half a row is unusable
    picks = {**ALL, "str_pick": "A3|11|160"}
    r = line(picks)
    assert "pole 3" not in named(r, "Wind span") and any("pole 3" in n and "not fully checked" in n for n in r["notes"])
    assert named(r, "Span for conductor spacing")["3 to 4"]["limit"] == 130
    w = named(line({**picks, "str_wind": 80, "str_weight": 300}), "Wind span")["pole 3"]
    assert w["limit"] == 80 and not w["ok"] and "entered" in w["source"]
