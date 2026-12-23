"""Levels in a survey DXF: contours, 3D lines, triangle faces and spot heights.

Runs inside ``dxf_worker`` (time and memory limits). Everything is returned in
drawing units, shifted by ``origin``; the browser scales it and cuts the ground
profile along the line (``frontend/js/line-terrain.js``).
"""

from __future__ import annotations

import math

from ezdxf import path as ezpath

MAX_NUMBERS = 1_500_000        # x, y, z values sent to the browser
MAX_LEVEL = 1e7                # beyond this a level is a drawing error


def _walk(entities, depth=0):
    """Entities with the blocks taken apart. A block reference gives its own point too."""
    for e in entities:
        if e.dxftype() != "INSERT":
            yield e, None
            continue
        p = e.dxf.insert
        yield e, (p.x, p.y, p.z)
        if depth < 6:
            for ins in (e.multi_insert() if e.mcount > 1 else (e,)):
                for sub, at in _walk(ins.virtual_entities(), depth + 1):
                    yield sub, at


def _runs(e):
    """The lines of one entity, as lists of (x, y, z)."""
    t = e.dxftype()
    if t == "LINE":
        return [[e.dxf.start, e.dxf.end]]
    if t == "LWPOLYLINE" and not e.has_arc:
        pts = list(e.vertices_in_wcs())
        return [pts + pts[:1] if e.closed else pts]
    if t == "POLYLINE":
        if e.is_poly_face_mesh or e.is_polygon_mesh:
            return [r for f in e.virtual_entities() for r in _runs(f)]
        if not e.has_arc:
            pts = list(e.points_in_wcs())
            return [pts + pts[:1] if e.is_closed else pts]
    if t in ("3DFACE", "SOLID", "TRACE"):
        if t != "3DFACE":
            return []
        pts = list(e.wcs_vertices())
        return [pts + pts[:1]]
    if t in ("LWPOLYLINE", "POLYLINE", "ARC", "CIRCLE", "ELLIPSE", "SPLINE"):
        return [list(ezpath.make_path(e).approximate(segments=8))]
    if t == "MESH":
        v = list(e.vertices)
        return [[v[i] for i in (*f, f[0])] for f in e.faces if len(f) > 2]
    return []


def read_terrain(data: bytes) -> dict:
    from .plan_dxf import _UNIT_M, _UNIT_NAME, _read_doc
    doc = _read_doc(data)
    layers, index, lines, spots, skipped = [], {}, [], [], 0

    def layer(name):
        if name not in index:
            index[name] = len(layers)
            layers.append({"name": name, "lines": 0, "spots": 0, "zmin": None, "zmax": None})
        return index[name]

    def good(p):
        return all(math.isfinite(c) for c in p) and abs(p[2]) <= MAX_LEVEL

    def level(k, z):
        q = layers[k]
        q["zmin"] = z if q["zmin"] is None else min(q["zmin"], z)
        q["zmax"] = z if q["zmax"] is None else max(q["zmax"], z)

    total = 0
    for e, at in _walk(doc.modelspace()):
        name = e.dxf.get("layer", "0")
        if e.dxftype() == "POINT":
            at = tuple(e.dxf.location)
        if at is not None:
            if good(at) and at[2] != 0:              # a block at level 0 is a symbol, not a spot height
                k = layer(name)
                spots.append((k, *at))
                layers[k]["spots"] += 1
                level(k, at[2])
                total += 3
            if e.dxftype() in ("INSERT", "POINT"):
                continue
        try:
            runs = _runs(e)
        except (ValueError, TypeError, ArithmeticError, AttributeError):
            skipped += 1
            continue
        for run in runs:
            pts = [(p[0], p[1], p[2]) for p in run]
            if len(pts) < 2:
                continue
            if not all(good(p) for p in pts):
                skipped += 1
                continue
            k = layer(name)
            lines.append((k, pts))
            layers[k]["lines"] += 1
            for p in pts:
                level(k, p[2])
            total += 3 * len(pts)
    if not lines and not spots:
        raise ValueError("there are no lines or points in model space.")
    for q in layers:
        q["flat"] = not q["zmin"] and not q["zmax"]
    dropped = 0
    if total > MAX_NUMBERS:                          # the flat background goes first
        keep = [r for r in lines if not layers[r[0]]["flat"]]
        dropped, lines = len(lines) - len(keep), keep
        if 3 * (len(spots) + sum(len(p) for _, p in lines)) > MAX_NUMBERS:
            raise ValueError("it holds too many levels. Cut it down to a strip along the line and try again.")
    xs = [p[0] for _, r in lines for p in r] + [s[1] for s in spots]
    ys = [p[1] for _, r in lines for p in r] + [s[2] for s in spots]
    ox, oy = math.floor(min(xs)), math.floor(min(ys))
    code = int(doc.header.get("$INSUNITS", 0) or 0)
    return {"units": {"code": code, "m": _UNIT_M.get(code), "name": _UNIT_NAME.get(code, "")},
            "origin": [ox, oy], "bbox": [min(xs) - ox, min(ys) - oy, max(xs) - ox, max(ys) - oy], "layers": layers,
            "lines": [[k, [round(c, 4) for p in r for c in (p[0] - ox, p[1] - oy, p[2])]] for k, r in lines],
            "spots": [[k, round(x - ox, 4), round(y - oy, 4), round(z, 4)] for k, x, y, z in spots],
            "skipped": skipped, "background_dropped": dropped}
