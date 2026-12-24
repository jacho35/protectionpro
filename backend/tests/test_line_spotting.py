"""Automatic pole placing. The full line check judges every answer, and small
cases are compared with a brute-force search over every combination."""
import itertools
import json
import math

import pytest

from backend.analysis import line_spotting as SP
from backend.analysis.line_profile import line_profile
from backend.analysis.line_sag import SagError

TABLE = {"source": "Test table", "c_max_m": 1425, "conductors": {"acsr_hare": "h"}, "planting_m": {"11": 1.8, "12": 2.0, "14": 2.2},
         "groups": {"h": {"I1": {"name": "Inter", "kind": "int", "span33_m": 150, "span22_m": 180, "angle_deg": [0, 0],
                                 "poles": [[11, 160, 110, 220], [12, 180, 130, 260], [14, 180, 120, 240]]},
                          "S1": {"name": "Strain", "kind": "strain", "span33_m": 200, "span22_m": 400, "angle_deg": [0, 0], "poles": [[12, 180, 300, 500]]},
                          "E1": {"name": "End", "kind": "end", "span33_m": 200, "span22_m": 400, "poles": [[12, 180, 155, 390]]}}}}
PICKS = {"int_pick": "I1|12|180", "str_pick": "S1|12|180", "end_pick": "E1|12|180"}
ROUGH = [[25 * i, round(140 + 3 * math.sin(25 * i / 140) + 2.5 * math.exp(-((25 * i - 355) / 40) ** 2), 2)] for i in range(37)]


@pytest.fixture(autouse=True)
def folder(tmp_path, monkeypatch):
    (tmp_path / "line_structures.json").write_text(json.dumps(TABLE))
    monkeypatch.setenv("PP_DXF_TEMPLATES", str(tmp_path))


def props(ground=ROUGH, poles=None, auto=None, limits=PICKS, **extra):
    end = ground[-1][0]
    poles = poles or [{"d": 0, "h": 9, "strain": True}, {"d": end, "h": 9, "strain": True}]
    auto = {"drop": 1.0, "sizes": [{"len": 12, "tip": 180}], **(auto or {})}
    return {"construction": "overhead", "overhead_type": "acsr_hare", "voltage_kv": 22,
            "line_profile": {"ground": ground, "poles": poles, "limits": limits, "auto": auto, **extra}}


def passes(p, poles):
    r = line_profile({**p, "line_profile": {**p["line_profile"], "poles": poles}})
    return r["ok"] is True and all(c["ok"] for c in r["checks"])


def test_result_passes_the_full_check():
    p = props()
    r = SP.place_poles(p)
    assert passes(p, r["poles"]) and r["other_failures"] == [] and r["placed"] == r["total"] - 2
    d = [q["d"] for q in r["poles"]]
    assert d[0] == 0 and d[-1] == 900 and min(b - a for a, b in zip(d, d[1:])) >= 50


@pytest.mark.parametrize("ground,limits", [
    ([[0, 100], [420, 100]], PICKS), ([[0, 100], [150, 104], [300, 98], [450, 101]], PICKS),
    ([[0, 120], [160, 104], [330, 118], [480, 116]], PICKS), ([[0, 100], [200, 107], [240, 107], [440, 100]], PICKS),
    ([[0, 100], [90, 103], [180, 99], [390, 104]], {"int_wind": 105, "int_weight": 190})])
def test_fewest_poles_against_brute_force(ground, limits, monkeypatch):
    """Every subset of a 30 m grid, judged by the full check."""
    monkeypatch.setattr(SP, "STEP_M", 30.0)
    p = props(ground, limits=limits, auto={"h": 9.0})
    end = ground[-1][0]
    grid = [x for x in range(30, int(end), 30)]
    least = None
    for n in range(1, 8):
        for c in itertools.combinations(grid, n):
            d = [0, *c, end]
            if min(b - a for a, b in zip(d, d[1:])) < 50 or max(b - a for a, b in zip(d, d[1:])) > 260:
                continue
            if passes(p, [{"d": x, "h": 9.0, "strain": x in (0, end)} for x in d]):
                least = n
                break
        if least:
            break
    if least is None:
        with pytest.raises(SagError):
            SP.place_poles(p)
    else:
        assert SP.place_poles(p)["placed"] == least


def test_prices_change_the_answer():
    sizes = lambda a, b: {"sizes": [{"len": 11, "tip": 160, "rate": a}, {"len": 14, "tip": 180, "rate": b}]}
    cheap_long = SP.place_poles(props(auto=sizes(1000, 1001)))
    dear_long = SP.place_poles(props(auto=sizes(1000, 9000)))
    n = lambda r, k: sum(str(k) in q.get("pick", "") for q in r["poles"])
    assert cheap_long["priced"] and cheap_long["placed"] <= dear_long["placed"] and n(cheap_long, "|14|") > n(dear_long, "|14|")
    assert dear_long["cost"] == pytest.approx(1000 * n(dear_long, "|11|") + 9000 * n(dear_long, "|14|"))
    fixed_price = lambda r: 1000 * n(r, "|11|") + 9000 * n(r, "|14|")
    assert fixed_price(dear_long) <= fixed_price(cheap_long)


def test_a_longer_pole_is_used_only_where_it_saves_a_pole():
    one = SP.place_poles(props())
    two = SP.place_poles(props(auto={"sizes": [{"len": 12, "tip": 180}, {"len": 14, "tip": 180}]}))
    assert two["placed"] <= one["placed"]
    assert any("pick" not in q for q in two["poles"][1:-1])            # the structure of the class needs no own pick
    assert {q["h"] for q in two["poles"][1:-1]} <= {9.0, 10.8}


def test_kept_poles_stay_untouched():
    poles = [{"d": 0, "h": 9, "strain": True}, {"d": 111, "h": 9}, {"d": 333.3, "h": 9.5, "angle": 1, "name": "bend"},
             {"d": 600, "h": 9, "strain": True, "name": "S"}, {"d": 700, "h": 9}, {"d": 900, "h": 9, "strain": True}]
    p = props(poles=poles)
    r = SP.place_poles(p)
    assert r["kept"] == 4 and passes(p, r["poles"])
    for q in (poles[0], poles[2], poles[3], poles[5]):
        assert q in r["poles"]
    assert 111 not in [q["d"] for q in r["poles"]]


def test_no_pole_on_roads_stretches_or_objects():
    free = [q["d"] for q in SP.place_poles(props())["poles"][1:-1]]
    p = props(zones=[{"from": free[0] - 6, "to": free[0] + 6, "place": "road"}], no_poles=[{"from": free[2] - 12, "to": free[2] + 12}],
              objects=[{"d": free[4], "height": 2, "kind": "line"}])
    r = SP.place_poles(p)
    d = [q["d"] for q in r["poles"][1:-1]]
    assert passes(p, r["poles"])
    assert not any(free[0] - 6 <= x <= free[0] + 6 or free[2] - 12 <= x <= free[2] + 12 or abs(x - free[4]) <= 2 for x in d)


def test_span_limits_are_kept():
    d = [q["d"] for q in SP.place_poles(props(auto={"min": 70, "max": 95}))["poles"]]
    s = [b - a for a, b in zip(d, d[1:])]
    assert min(s) >= 70 and max(s) <= 95


def test_impossible_line_says_where():
    g = [[0, 100], [400, 100], [420, 130], [440, 100], [900, 100]]
    with pytest.raises(SagError, match=r"at about \d+ m"):
        SP.place_poles(props(g, no_poles=[{"from": 380, "to": 700}]))


@pytest.mark.parametrize("auto,text", [({"drop": None}, "pole top"), ({"sizes": []}, "Tick"), ({"min": 200, "max": 100}, "shortest"),
                                       ({"sizes": [{"len": 13, "tip": 160}]}, "may not be used"),
                                       ({"sizes": [{"len": 11, "tip": 160, "rate": 5}, {"len": 12, "tip": 180}]}, "price for every")])
def test_bad_settings(auto, text):
    with pytest.raises(SagError, match=text):
        SP.place_poles(props(auto=auto))


def test_typed_limits_need_a_height():
    with pytest.raises(SagError, match="attachment height"):
        SP.place_poles(props(limits={}))
    r = SP.place_poles(props(limits={}, auto={"h": 9.0, "max": 120}))
    assert all(q["h"] == 9.0 and "pick" not in q for q in r["poles"][1:-1])


def test_long_line_in_time():
    import time
    g = [[20 * i, round(100 + 9 * math.sin(i / 11) + 2 * math.sin(i / 3), 2)] for i in range(501)]
    t = time.time()
    p = props(g, auto={"sizes": [{"len": 12, "tip": 180}, {"len": 14, "tip": 180}]})
    r = SP.place_poles(p)
    assert passes(p, r["poles"]) and time.time() - t < 45


def test_placing_again_replaces_the_placed_poles():
    p = props(auto={"sizes": [{"len": 11, "tip": 160}, {"len": 14, "tip": 180}]})
    first = SP.place_poles(p)
    assert any("pick" in q for q in first["poles"]) and first["kept"] == 2
    again = SP.place_poles({**p, "line_profile": {**p["line_profile"], "poles": first["poles"]}})
    assert again["poles"] == first["poles"] and again["placed"] == first["placed"] and again["kept"] == 2


def test_a_placed_pole_given_an_angle_is_kept():
    p = props()
    poles = SP.place_poles(p)["poles"]
    poles[2] = {**poles[2], "angle": 1}
    r = SP.place_poles({**p, "line_profile": {**p["line_profile"], "poles": poles}})
    assert r["kept"] == 3 and poles[2] in r["poles"]


def test_a_structure_of_unknown_strength():
    """Poles are not placed with it; a fixed pole that has it falls back to the typed limits."""
    import os
    from pathlib import Path
    t = json.loads(json.dumps(TABLE))
    t["groups"]["h"]["I0"] = {**t["groups"]["h"]["I1"], "poles": [[12, 180, None, None]]}
    t["groups"]["h"]["S0"] = {**t["groups"]["h"]["S1"], "poles": [[12, 180, None, None]]}
    (Path(os.environ["PP_DXF_TEMPLATES"]) / "line_structures.json").write_text(json.dumps(t))
    from backend.analysis import line_structures as ST
    assert ST.resolve("acsr_hare", "I0|12|180", "int", 22)["wind"] is None

    class Bare:
        cond, kv = {"id": "acsr_hare"}, 22
        limits = {"str_pick": "S0|12|180", "str_wind": 90}
    pole = {"end": False, "strain": True, "pick": "", "h": 9, "level": 109}
    st = next(c for c in vars(SP).values() if isinstance(c, type) and hasattr(c, "_fixed_state"))._fixed_state(Bare(), pole)
    assert st["wind"] == 90 and st["weight"] == math.inf and st["span"] == 400

    sizes = next(c for c in vars(SP).values() if isinstance(c, type) and hasattr(c, "_sizes"))._sizes
    me = Bare(); one = [{"len": 12, "tip": 180}]
    t["groups"]["h"]["I0"]["poles"].append([14, 180, None, None])
    (Path(os.environ["PP_DXF_TEMPLATES"]) / "line_structures.json").write_text(json.dumps(t, indent=1))
    for limits, rows, word in (({}, one, "not known"), ({"int_wind": 80}, one, "not known"),
                               ({"int_wind": 80, "int_weight": 150}, one + [{"len": 14, "tip": 180}], "one pole size")):
        me.limits = {"int_pick": "I0|12|180", **limits}
        with pytest.raises(SagError, match=word):
            sizes(me, {"drop": 1, "sizes": rows})
    sizes(me, {"drop": 1, "sizes": one})
    assert [(q["wind"], q["weight"], q["span"], q["h"]) for q in me.sizes] == [(80, 150, 180, 9)]
