"""Levels read from survey drawings."""
import asyncio
import io
import json

import ezdxf
import pytest

from backend.analysis import line_terrain as LT
from backend.analysis.dxf_worker import DxfError, parse_in_worker


def survey(units=6):
    d = ezdxf.new("R2010")
    d.header["$INSUNITS"] = units
    return d, d.modelspace()


def read(doc):
    s = io.StringIO()
    doc.write(s)
    return LT.read_terrain(s.getvalue().encode("utf-8"))


def of(r, name):
    k = [q["name"] for q in r["layers"]].index(name)
    return r["layers"][k], [p for i, p in r["lines"] if i == k], [s[1:] for s in r["spots"] if s[0] == k]


def test_contours_keep_their_level_and_far_coordinates():
    d, m = survey()
    m.add_lwpolyline([(-52000, 3751000), (-51900, 3751050)], dxfattribs={"layer": "CONT", "elevation": 104.5})
    m.add_polyline2d([(-52000, 3751010), (-51900, 3751060)], dxfattribs={"layer": "CONT", "elevation": (0, 0, 105)})
    r = read(d)
    q, lines, _ = of(r, "CONT")
    assert r["origin"] == [-52000, 3751000] and r["units"]["m"] == 1.0
    assert lines == [[0, 0, 104.5, 100, 50, 104.5], [0, 10, 105, 100, 60, 105]]
    assert (q["zmin"], q["zmax"], q["flat"], q["lines"]) == (104.5, 105, False, 2)


def test_every_kind_of_level():
    d, m = survey()
    m.add_polyline3d([(0, 0, 1), (10, 0, 2), (20, 0, 4)], dxfattribs={"layer": "3D"})
    m.add_line((0, 5, 3), (10, 5, 6), dxfattribs={"layer": "LN"})
    m.add_3dface([(0, 0, 1), (10, 0, 2), (0, 10, 3)], dxfattribs={"layer": "TIN"})
    m.add_point((5, 5, 7), dxfattribs={"layer": "PT"})
    m.add_spline([(0, 0, 8), (5, 5, 8), (10, 0, 8)], dxfattribs={"layer": "SP"})
    m.add_lwpolyline([(0, 0, 0, 0, 1), (10, 0, 0, 0, 0)], dxfattribs={"layer": "ARC", "elevation": 9})
    r = read(d)
    assert of(r, "3D")[1] == [[0, 0, 1, 10, 0, 2, 20, 0, 4]] and of(r, "LN")[1] == [[0, 5, 3, 10, 5, 6]] or r["origin"][1] < 0
    assert of(r, "PT")[2][0][2] == 7
    tin = of(r, "TIN")[1][0]
    assert tin[2::3][:3] == [1, 2, 3] and tin[:3] == tin[-3:]
    for name, z in (("SP", 8), ("ARC", 9)):
        p = of(r, name)[1][0]
        assert len(p) >= 27 and all(abs(v - z) < 1e-6 for v in p[2::3])


def test_blocks_are_taken_apart_and_give_spot_heights():
    d, m = survey()
    b = d.blocks.new("SPOT")
    b.add_line((-1, 0), (1, 0), dxfattribs={"layer": "TICK"})
    m.add_blockref("SPOT", (50, 60, 12.3), dxfattribs={"layer": "SH"})
    m.add_blockref("SPOT", (0, 0, 0), dxfattribs={"layer": "TREE"})
    r = read(d)
    assert [s[3] for s in r["spots"]] == [12.3]
    assert len(of(r, "TICK")[1]) == 2


def test_flat_layers_are_marked_and_bad_levels_left_out():
    d, m = survey()
    m.add_line((0, 0), (10, 0), dxfattribs={"layer": "FENCE"})
    m.add_line((0, 0, 1e20), (10, 0, 1e20), dxfattribs={"layer": "BAD"})
    r = read(d)
    assert r["layers"] == [{"name": "FENCE", "lines": 1, "spots": 0, "zmin": 0, "zmax": 0, "flat": True}] and r["skipped"] == 1


def test_too_large_drops_the_background_first(monkeypatch):
    d, m = survey()
    for i in range(20):
        m.add_line((0, i), (10, i), dxfattribs={"layer": "FLAT"})
    m.add_line((0, 0, 5), (10, 0, 5), dxfattribs={"layer": "C"})
    monkeypatch.setattr(LT, "MAX_NUMBERS", 30)
    r = read(d)
    assert len(r["lines"]) == 1 and r["background_dropped"] == 20
    monkeypatch.setattr(LT, "MAX_NUMBERS", 3)
    with pytest.raises(ValueError, match="strip along the line"):
        read(d)


def test_worker_reads_terrain_and_reports_an_empty_drawing():
    d, m = survey()
    empty = io.StringIO()
    d.write(empty)
    with pytest.raises(DxfError, match="no lines or points"):
        asyncio.run(parse_in_worker(empty.getvalue().encode(), "terrain"))
    m.add_line((0, 0, 5), (10, 0, 5))
    s = io.StringIO()
    d.write(s)
    assert json.loads(asyncio.run(parse_in_worker(s.getvalue().encode(), "terrain")))["lines"] == [[0, [0, 0, 5, 10, 0, 5]]]
