"""Reflected light beside walls and objects: patches near a point are taken in pieces, patches behind an object are cut.

Reference values: a separately written backward ray trace (3000 paths a point), maintenance factor 1.
"""
import pytest

from backend.analysis import room_lighting as RL
from backend.analysis.photometry import generic_optic


def _prof():
    p = generic_optic("generic_panel", 2562.0, 25.0)
    p.pop("sizeM", None)
    p["luminousM2"] = 0
    return p


def _box(i, x0, x1, y0, y1, z0, z1):
    return dict(id=i, cx=(x0 + x1) / 2, cy=(y0 + y1) / 2, w=x1 - x0, d=y1 - y0, z0=z0, h=z1 - z0, rot=0, rho=.5)


def _run(X, Y, wp, lamps, boxes=(), surfaces=(), detail="full"):
    room = {"id": "r", "name": "r", "polygon": [[0, 0], [X, 0], [X, Y], [0, Y]], "ceilH": 2.7, "workH": wp, "rhoC": .7, "rhoW": .5, "rhoF": .2,
            "mf": 1, "targets": {"em": 100}, "obstacles": list(boxes), "surfaces": list(surfaces),
            "luminaires": [{"id": str(i), "x": x, "y": y, "photometryId": "p", "mount": "surface"} for i, (x, y) in enumerate(lamps)]}
    return RL.run_room_lighting({"rooms": [room], "photometry": {"p": _prof()}, "detail": detail})["rooms"][0]


def _mean(values):
    v = [q for q in values if q is not None]
    return sum(v) / len(v), min(v)


def test_empty_room_up_to_the_walls():
    m, lo = _mean(_run(3.6, 3.2, .75, [(1.8, 1.6)])["grid"]["values"])
    assert m == pytest.approx(166.2, rel=0.01) and lo == pytest.approx(87.1, rel=0.02)         # were 162.1 and 78.1


def test_cabinets_against_the_wall():
    boxes = [_box(0, 0, 6.0, 4.35, 4.8, 0, 1.2), _box(1, 0, .45, 0, 2.4, 0, 1.2)]
    top = {"id": "t", "name": "t", "cx": 3.0, "cy": 4.575, "w": 5.6, "d": .35, "z": 1.2, "face": "up", "grid": .2}
    r = _run(6.0, 4.8, .75, [(1.5, 1.2), (4.5, 1.2), (1.5, 3.6), (4.5, 3.6)], boxes, [top])
    assert r["surfaces"][0]["Em"] == pytest.approx(252.2, rel=0.015)                            # was 233.1
    assert r["surfaces"][0]["Emin"] == pytest.approx(159.6, rel=0.02)                           # was 137.0
    assert r["fluxBalance"]["absorbed"] == pytest.approx(r["fluxBalance"]["emitted"], rel=0.03)


def test_worktop_below_wall_units():
    boxes = [_box(0, 0, 3.4, 2.4, 3.0, 0, .9), _box(1, 0, .6, 0, 2.4, 0, .9), _box(2, 0, 3.4, 2.65, 3.0, 1.45, 2.15)]
    top = {"id": "t", "name": "t", "cx": 1.7, "cy": 2.7, "w": 3.2, "d": .5, "z": .9, "face": "up", "grid": .2}
    r = _run(3.4, 3.0, .75, [(1.7, 1.5)], boxes, [top])
    assert r["surfaces"][0]["Em"] == pytest.approx(145.1, rel=0.035)                            # was 138.9


def test_a_wall_patch_behind_a_cupboard_keeps_its_open_part():
    r = RL._Room({"id": "r", "polygon": [[0, 0], [4, 0], [4, 3], [0, 3]], "ceilH": 2.7, "obstacles": [_box(0, 0, 4, 2.4, 3, 0, 1.0)]}, {}, "full")
    r.lum = r._luminaires([], {})
    S = RL._solve(r, {})
    back = (S["kind"] == 2) & (abs(S["pos"][:, 1] - 3) < 1e-6)
    assert S["area"][back].sum() == pytest.approx(4 * 1.7, rel=0.05)                            # the wall above the cupboard, no more, no less


def test_quick_layout_screen_keeps_the_quick_method():
    r = RL._Room({"id": "r", "polygon": [[0, 0], [4, 0], [4, 3], [0, 3]], "ceilH": 2.7, "obstacles": [_box(0, 0, 4, 2.4, 3, 0, 1.0)]}, {}, "fast")
    assert not RL._cutting(r)
