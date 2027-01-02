"""Emergency lighting (analysis/emergency_lighting.py): exact floor lux, EN 1838
criteria for routes, open areas and high-risk areas, walls blocking light."""
import math

import numpy as np

from backend.analysis import emergency_lighting as EM
from backend.analysis.photometry import generic_optic
from backend.analysis.road_lighting import _Web


def _prof(kind="generic_downlight_wide", lm=400.0):
    return generic_optic(kind, lm, 4.0)


def _lum(x, y, h=2.7, pct=100.0, **kw):
    d = {"id": f"e{x}_{y}", "x": x, "y": y, "h": h, "photometryId": "p", "emergPct": pct}
    d.update(kw)
    return d


def _run(item, prof=None):
    return EM.run_emergency_lighting({"items": [item], "photometry": {"p": prof or _prof()}})["items"][0]


def test_floor_lux_is_exact_inverse_square():
    prof = _prof()
    webs = {"p": _Web(prof)}
    E = EM._floor_lx(webs, [dict(x=0.0, y=0.0, h=2.7, photometryId="p", scale=1.0)], np.array([[0.0, 0.0]]), None, 1.0)[0]
    assert abs(E - prof["cd"][0][0] / 2.7 ** 2) / E < 1e-6
    half = EM._floor_lx(webs, [dict(x=0.0, y=0.0, h=2.7, photometryId="p", scale=0.5)], np.array([[0.0, 0.0]]), None, 1.0)[0]
    assert abs(half - E / 2) < 1e-9


def test_route_criteria_and_spacing():
    corridor = {"id": "r", "name": "Corridor", "type": "route", "line": [[0, 0], [24, 0]], "width": 1.2, "mf": 1.0,
                "luminaires": [_lum(x, 0.0) for x in (3, 9, 15, 21)]}
    ok = _run(dict(corridor, luminaires=[_lum(x, 0.0, pct=100) for x in range(2, 24, 4)]), _prof(lm=600))
    assert ok["pass"] is True and ok["centre"]["Emin"] >= 1.0 and ok["ratio"] <= 40
    far = _run(corridor, _prof(lm=60))
    assert far["pass"] is False
    assert any(c["key"] == "centre" and c["pass"] is False for c in far["checks"])
    # nothing in emergency mode → not compliant, with a reason
    none = _run(dict(corridor, luminaires=[_lum(3, 0.0, pct=0.0)]))
    assert none["pass"] is False and none["notes"]


def test_open_area_border_excluded_and_ratio():
    poly = [[0, 0], [10, 0], [10, 8], [0, 8]]
    item = {"id": "o", "name": "Hall", "type": "open", "polygon": poly, "mf": 1.0,
            "luminaires": [_lum(2.5, 2.0), _lum(7.5, 2.0), _lum(2.5, 6.0), _lum(7.5, 6.0)]}
    r = _run(item, _prof(lm=300))
    assert r["floor"]["Emin"] > 0.5 and r["pass"] is True
    r2 = _run(dict(item, luminaires=[_lum(5.0, 4.0)]), _prof(lm=100))
    assert r2["pass"] is False


def test_high_risk_needs_ten_percent_of_task_and_15_lx():
    poly = [[0, 0], [4, 0], [4, 4], [0, 4]]
    base = {"id": "h", "name": "Machine", "type": "highrisk", "polygon": poly, "mf": 1.0, "taskE": 500,
            "luminaires": [_lum(1.0, 1.0), _lum(3.0, 1.0), _lum(1.0, 3.0), _lum(3.0, 3.0)]}
    r = _run(base, _prof(lm=400))
    assert r["required"] == 50.0                           # 10 % of 500 lx beats the 15 lx floor
    assert _run(dict(base, taskE=100), _prof(lm=400))["required"] == 15.0


def test_walls_stop_light_in_an_l_shaped_room():
    poly = [[0, 0], [10, 0], [10, 2], [2, 2], [2, 10], [0, 10]]
    prof = _prof(lm=800)
    lone = [_lum(8.0, 1.0)]
    lit = _run({"id": "a", "name": "A", "type": "route", "line": [[5, 1], [9, 1]], "width": 1.0, "mf": 1.0,
                "luminaires": lone, "bounds": poly}, prof)
    dark = _run({"id": "b", "name": "B", "type": "route", "line": [[1, 5], [1, 9]], "width": 1.0, "mf": 1.0,
                 "luminaires": lone, "bounds": poly}, prof)
    through = _run({"id": "c", "name": "C", "type": "route", "line": [[1, 5], [1, 9]], "width": 1.0, "mf": 1.0,
                    "luminaires": lone}, prof)
    assert lit["centre"]["Emin"] > 1.0
    assert dark["centre"]["Emax"] == 0.0 and through["centre"]["Emax"] > 0.0


def test_errors_are_reported():
    out = EM.run_emergency_lighting({"items": [{"id": "x", "type": "route", "line": [[0, 0]]}, {"id": "y", "type": "nope"}],
                                     "photometry": {"p": _prof()}})
    assert all("error" in i for i in out["items"])


def test_sans_10114_2_limits_differ_from_en_1838():
    poly = [[0, 0], [4, 0], [4, 4], [0, 4]]
    hr = {"id": "h", "name": "Machine", "type": "highrisk", "polygon": poly, "mf": 1.0, "taskE": 100,
          "luminaires": [_lum(1.0, 1.0), _lum(3.0, 1.0), _lum(1.0, 3.0), _lum(3.0, 3.0)]}
    en = _run(hr, _prof(lm=400))
    sans = _run(dict(hr, standard="SANS"), _prof(lm=400))
    assert en["required"] == 15.0 and en["standard"] == "EN 1838"          # EN 1838 4.4.1: 10 % but ≥ 15 lx
    assert sans["required"] == 20.0 and sans["standard"] == "SANS 10114-2"  # SANS 10114-2 5.4.1: 10 % or 20 lx

    hall = {"id": "o", "name": "Hall", "type": "open", "polygon": [[0, 0], [10, 0], [10, 8], [0, 8]], "mf": 1.0,
            "luminaires": [_lum(2.5, 2.0), _lum(7.5, 2.0), _lum(2.5, 6.0), _lum(7.5, 6.0)]}
    prof = _prof(lm=300)
    en_o = _run(hall, prof)
    sans_o = _run(dict(hall, standard="SANS 10114-2"), prof)
    assert next(c for c in en_o["checks"] if c["key"] == "open")["req"] == 0.5
    assert next(c for c in sans_o["checks"] if c["key"] == "open")["req"] == 1.0
    # SANS measures up to the perimeter (no border left out), so it samples more floor
    assert sans_o["floor"]["n"] > en_o["floor"]["n"]


def test_sans_route_has_no_central_band_check():
    route = {"id": "r", "name": "Corridor", "type": "route", "line": [[0, 0], [24, 0]], "width": 1.2, "mf": 1.0,
             "luminaires": [_lum(x, 0.0, pct=100) for x in range(2, 24, 4)]}
    prof = _prof(lm=600)
    assert any(c["key"] == "band" for c in _run(route, prof)["checks"])
    assert not any(c["key"] == "band" for c in _run(dict(route, standard="SANS"), prof)["checks"])


def _constant(cd):
    return dict(c=[0, 180, 360], g=[0, 90], cd=[[cd, cd]] * 3, lumens=2 * math.pi * cd, watts=30)


def test_sans_wide_route_checks_each_equal_strip_not_original_axis():
    route = dict(type='route', standard='SANS', width=4, mf=1, line=[[-1, 0], [1, 0]], luminaires=[_lum(0, 0, 2)])
    r = _run(route, _constant(6))
    assert r['pass'] is False and r['centre']['Emin'] == 0.816
    assert [s['offset'] for s in r['strips']] == [-1, 1]
    assert all(not s['pass'] and s['ratio'] == 1.3 for s in r['strips'])
    assert len(r['checks']) == 4
    r = _run(dict(route, width=5, luminaires=[_lum(0, -5/3, 2)]), _constant(12))
    assert [s['pass'] for s in r['strips']] == [True, True, False] and not r['pass']
    assert all(math.isclose(s['width'], 5/3) for s in r['strips'])
    assert {q['y'] for q in r['profile']} == {-1.667, 0, 1.667}
    assert _run(dict(route, width=4.01), _constant(60))['pass']
    assert 'strips' not in _run(dict(route, standard='EN'), _constant(60))


def _task(**overrides):
    room = [[-6, -6], [6, -6], [6, 6], [-6, 6]]
    item = dict(type='highrisk', standard='SANS', polygon=room, bounds=room, taskPoint=[0, 0],
                taskSize=[2.5, 2.5], taskE=100, mf=1, luminaires=[_lum(0, 0, 2)])
    return dict(item, **overrides)


def test_sans_task_uses_explicit_point_and_worst_five_metre_floor_sample():
    r = _run(_task(), _constant(160))
    assert r['area'] == 6.25 and r['floor']['Eavg'] > 20
    assert r['taskLux'] == 40 and r['reference5m']['Emin'] == 2.049
    assert r['ratio'] == 19.5 and r['pass'] is False
    assert r['checks'][0]['pass'] and not r['checks'][1]['pass']
    lit = _run(_task(luminaires=[_lum(0, 0, 5)]), _constant(600))
    assert lit['pass'] and lit['ratio'] == 2.8
    assert not _run(_task(luminaires=[_lum(0, 0, 5)], taskE=500), _constant(600))['pass']


def test_sans_invalid_context_never_passes_or_substitutes_floor_extrema():
    small = [[-2, -2], [2, -2], [2, 2], [-2, 2]]
    notch = [[-6,-6], [6,-6], [6,6], [1,6], [1,0], [.9,0], [.9,6], [-6,6]]
    crossed = [[-6,-6], [6,6], [6,-6], [-7,6]]
    for override in (dict(taskPoint=None), dict(taskSize=None), dict(bounds=None), dict(bounds=small),
                     dict(bounds=notch), dict(bounds=crossed), dict(taskPoint=[5, 0]), dict(taskSize=[-1, 2]),
                     dict(taskSize=[1, None]), dict(taskPoint=[True, 0]), dict(taskE=0), dict(bounds=[[0], [1], None])):
        item = _task(**override)
        item['luminaires'] = [_lum(0, 0, 5)]
        r = _run(item, _constant(900))
        assert r['pass'] is None and r['incomplete'] and r['ratio'] is None, override


def test_sans_dark_reference_is_failure_and_partial_ring_uses_only_room():
    room = [[-6, -2], [6, -2], [6, 2], [-6, 2]]
    r = _run(_task(bounds=room), _constant(160))
    assert 0 < r['reference5m']['n'] < 360
    assert math.isclose(math.hypot(*r['reference5m']['point']), 5)
    dark = _run(_task(luminaires=[]))
    assert dark['pass'] is False and dark['checks'][1]['pass'] is False


def test_emergency_detail_names_the_method_and_governing_values():
    r = _run(_task(), _constant(160))
    assert '5 m' in r['detail'] and '2.049' in r['detail'] and '40.000' in r['detail']
    route = dict(type='route', standard='SANS', width=4, mf=1, line=[[0, 0], [5, 0], [5, 5]], luminaires=[_lum(0, 0, 2)])
    r = _run(route, _constant(6))
    assert '2 strips' in r['detail'] and '0.816' not in r['detail']
    assert {(q['x'], q['y']) for q in r['profile']} >= {(6, -1), (4, 1)}


def test_sans_room_cannot_be_lit_from_outside_or_with_invalid_geometry():
    for item in (_task(luminaires=[_lum(7, 0, 50)]), _task(taskPoint=[float('nan'), 0]),
                 _task(taskSize=[float('inf'), 2]), _task(bounds=[[0,0], [1,0], [3,0]])):
        assert _run(item, _constant(1e6))['pass'] is not True

def test_sans_large_task_returns_incomplete_not_a_false_pass():
    # A 12 x 12 m task centred in a 24 x 24 m room: every 5 m ring point falls
    # inside the task, so no valid in-room sample remains outside it and the
    # check is incomplete rather than a 2.8:1 self-comparison that reads as a pass.
    room = [[-12, -12], [12, -12], [12, 12], [-12, 12]]
    item = dict(type='highrisk', standard='SANS', polygon=room, bounds=room,
                taskPoint=[0, 0], taskSize=[12, 12], taskE=100, mf=1,
                luminaires=[_lum(0, 0, 5)])
    r = _run(item, _constant(600))
    assert r['pass'] is None and r['ratio'] is None and 'reference5m' not in r
    assert r['incomplete'] and 'outside the task' in r['incomplete']


def test_sans_task_ring_excludes_points_inside_the_task():
    # A 12 m x 8 m task: the 5 m ring crosses the 6 m half-width along x (inside
    # the task) but clears the 4 m half-depth along y (outside). Only points
    # outside the task rectangle may serve as the reference, so the check still
    # runs rather than comparing the task with itself.
    room = [[-12, -12], [12, -12], [12, 12], [-12, 12]]
    item = dict(type='highrisk', standard='SANS', polygon=room, bounds=room,
                taskPoint=[0, 0], taskSize=[12, 8], taskE=100, mf=1,
                luminaires=[_lum(0, 0, 5)])
    r = _run(item, _constant(600))
    assert r['pass'] is not None and r['ratio'] is not None
    assert 0 < r['reference5m']['n'] < 360
    pt = np.asarray(r['reference5m']['point'])
    corners = np.asarray([[-6, -4], [6, -4], [6, 4], [-6, 4]], float)
    assert not bool(EM._pip(corners, np.array([pt[0]]), np.array([pt[1]]))[0])


def test_sans_task_ring_excludes_points_on_the_task_boundary():
    # A 10 x 10 m task: the 5 m ring falls exactly on the task edge, so every
    # ring sample lies on the boundary (or inside). A boundary sample is not
    # "5 m outside the task"; excluding it leaves no valid reference, so the
    # check is incomplete rather than a 2.83:1 self-comparison that reads as a
    # pass.
    room = [[-12, -12], [12, -12], [12, 12], [-12, 12]]
    item = dict(type='highrisk', standard='SANS', polygon=room, bounds=room,
                taskPoint=[0, 0], taskSize=[10, 10], taskE=100, mf=1,
                luminaires=[_lum(0, 0, 5)])
    r = _run(item, _constant(600))
    assert r['pass'] is None and r['ratio'] is None and 'reference5m' not in r
    assert r['incomplete'] and 'outside the task' in r['incomplete']
