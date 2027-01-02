"""Emergency lighting — floor illuminance from the luminaires in emergency mode,
judged against the EN 1838 / SANS 10114-2 criteria for the three kinds of area:

  • escape route — a centre line of width w (≤ 2 m): at least 1 lx on the centre
    line, (EN 1838 only) 0.5 lx across the central band (the middle half of the
    width), and Emax / Emin ≤ 40 : 1 along the centre line;
  • open area (anti-panic, over 60 m²) — EN 1838: 0.5 lx over the floor with a
    0.5 m border left out; SANS 10114-2: 1 lx up to the perimeter; Emax / Emin ≤ 40 : 1;
  • high-risk task area — at least 10 % of the maintained task illuminance and
    never less than 15 lx (EN 1838, Emin / Emax ≥ 0.1) or 20 lx (SANS 10114-2,
    task average and task centre / lowest sampled at 5 m ≤ 10).

Only direct light counts (no reflected component), on the floor, with each
luminaire at its emergency output. Obstruction: where a `bounds` polygon is
given (the room the item sits in) a luminaire only lights points it can see
inside that outline — it does not shine through walls. The limits are
values of the standard named by the request (EN 1838:1999 or SANS 10114-2:2020).

Request (camelCase): { items:[{ id, name, type:'route'|'open'|'highrisk',
line:[[x,y]…] + width (route) | polygon (open, highrisk), taskE (highrisk),
SANS high risk: taskPoint:[x,y], taskSize:[width,depth] in metres and bounds required;
bounds?, mf, luminaires:[{ id, x, y, h, photometryId, emergPct, watts? }] }],
photometry:{id: web} }.
"""

from __future__ import annotations

import math

import numpy as np

from .road_lighting import _Web
from .room_lighting import _pip, _dist_to_edges, _signed_area, _f, _clear, _is_convex

ROUTE_CENTRE_LX = 1.0
RATIO_MAX = 40.0
HIGHRISK_FRAC = 0.10

# The two standards differ, so the request names one (`standard`; absent ⇒ EN).
#   EN   EN 1838:1999 — 4.2 route (central band ≥ half the width at 0.5 lx), 4.3 open area
#        0.5 lx with a 0.5 m border left out, 4.4 high risk 10 % of the task level, ≥ 15 lx
#   SANS SANS 10114-2:2020 — 5.2 route (no band requirement), 5.3 open area 1 lx up to the
#        perimeter, 5.4 high risk 10 % or 20 lx whichever is greater
LIMITS = {
    "EN":   {"label": "EN 1838", "band": 0.5, "open": 0.5, "border": 0.5, "highrisk_min": 15.0},
    "SANS": {"label": "SANS 10114-2", "band": None, "open": 1.0, "border": 0.0, "highrisk_min": 20.0},
}


def _limits(it: dict) -> dict:
    return LIMITS["SANS" if str(it.get("standard") or "EN").upper().startswith("SANS") else "EN"]


def _floor_lx(webs, lums, pts, bounds, mf):
    """Direct illuminance on the floor [lx] at points [n,2], unit flux factor × emergency output."""
    n = len(pts)
    if not lums or n == 0:
        return np.zeros(n)
    x = np.array([l["x"] for l in lums]); y = np.array([l["y"] for l in lums]); h = np.array([max(l["h"], 0.3) for l in lums])
    sc = np.array([l["scale"] for l in lums])
    pid = np.array([l["photometryId"] for l in lums], dtype=object)
    E = np.zeros(n)
    for s in range(0, n, 500):
        p = pts[s:s + 500]
        dx = p[:, 0:1] - x[None, :]
        dy = p[:, 1:2] - y[None, :]
        dz = -np.broadcast_to(h[None, :], dx.shape)
        d = np.sqrt(dx * dx + dy * dy + dz * dz)
        g = np.degrees(np.arccos(np.clip(-dz / d, -1, 1)))
        c = np.degrees(np.arctan2(dy, dx))
        I = np.zeros(d.shape)
        for k in set(pid.tolist()):
            m = pid == k
            I[:, m] = webs[k].intensity(c[:, m], g[:, m])
        e = I * sc[None, :] * (np.broadcast_to(h[None, :], d.shape) / d) / (d * d)
        if bounds is not None:
            e = np.where(_clear(bounds, p[:, 0:1], p[:, 1:2], x[None, :], y[None, :]), e, 0.0)
        E[s:s + 500] = e.sum(axis=1)
    return E * mf


def _check(key, label, value, req, op, unit):
    if value is None:
        return {"key": key, "label": label, "value": None, "req": req, "op": op, "unit": unit, "pass": None}
    ok = (value >= req - 1e-9) if op == ">=" else (value <= req + 1e-9)
    return {"key": key, "label": label, "value": round(float(value), 3), "req": req, "op": op, "unit": unit, "pass": bool(ok)}


def _prep(it, webs):
    lums = []
    for l in it.get("luminaires") or []:
        p = l.get("photometryId")
        pct = max(_f(l.get("emergPct"), 0.0), 0.0)
        if p not in webs or pct <= 0:
            continue
        w = webs[p]
        lm = _f(l.get("lumens"), 0.0) or w.lumens
        lums.append({"x": _f(l.get("x"), 0.0), "y": _f(l.get("y"), 0.0), "h": _f(l.get("h"), 2.7), "photometryId": p,
                     "scale": (lm / w.lumens) * pct / 100.0, "id": l.get("id")})
    return lums


def _route(L, width, lim, webs, lums, bounds, mf):
    res = {}
    step = 0.5
    cl, bands, s_acc = [], [], []
    s0 = 0.0
    for k in range(len(L) - 1):
        a, b = L[k], L[k + 1]
        seg = b - a
        ln = float(np.hypot(*seg))
        if ln < 1e-9:
            continue
        t = seg / ln
        nrm = np.array([-t[1], t[0]])
        m = max(int(math.ceil(ln / step)), 1)
        for i in range(m + 1 if k == len(L) - 2 else m):
            u = i / m
            c = a + seg * u
            cl.append(c)
            s_acc.append(s0 + u * ln)
            for off in (-width / 4.0, width / 4.0):
                bands.append(c + nrm * off)
        s0 += ln
    cl, bands = np.array(cl), np.array(bands)
    Ec = _floor_lx(webs, lums, cl, bounds, mf)
    Eb = _floor_lx(webs, lums, bands, bounds, mf)
    e_min, e_max = float(Ec.min()), float(Ec.max())
    res["centre"] = {"Emin": round(e_min, 3), "Emax": round(e_max, 3), "n": int(len(Ec))}
    res["band"] = {"Emin": round(float(min(Eb.min(), e_min)), 3)}
    ratio = (e_max / e_min) if e_min > 1e-9 else None
    res["ratio"] = None if ratio is None else round(ratio, 1)
    res["profile"] = [{"s": round(float(s), 2), "x": round(float(c[0]), 3), "y": round(float(c[1]), 3), "E": round(float(e), 3)}
                      for s, c, e in zip(s_acc, cl, Ec)]
    checks = [_check("centre", "Centre line Emin", e_min, ROUTE_CENTRE_LX, ">=", "lx")]
    if lim["band"] is not None:
        checks.append(_check("band", "Central band Emin", res["band"]["Emin"], lim["band"], ">=", "lx"))
    checks.append(_check("ratio", "Emax / Emin", ratio if ratio is not None else 1e9, RATIO_MAX, "<=", ":1"))
    return dict(res, checks=checks)


def _strips(line, width, lim, webs, lums, bounds, mf):
    # SANS 10400-T 4.30.12. Intersect adjacent parallel offsets at bends.
    line = line[np.r_[True, np.linalg.norm(np.diff(line, axis=0), axis=1) > 1e-9]]
    if len(line) < 2:
        raise ValueError('A route needs a nonzero length')
    delta = np.diff(line, axis=0)
    tangent = delta / np.linalg.norm(delta, axis=1)[:, None]
    normals = np.column_stack((-tangent[:, 1], tangent[:, 0]))
    denom = 1 + (normals[:-1] * normals[1:]).sum(axis=1)
    if np.any(denom < 1e-8):
        raise ValueError('Split the route at the reversal')
    joins = (normals[:-1] + normals[1:]) / denom[:, None]
    offsets = np.vstack((normals[0], joins, normals[-1]))
    count = math.ceil(width / 2)
    w = width / count
    strips, checks, profile = [], [], []
    for i in range(count):
        off = (i - (count - 1) / 2) * w
        axis = line + off * offsets
        if np.any((np.diff(axis, axis=0) * tangent).sum(axis=1) <= 1e-9):
            raise ValueError('Split the route at the tight bend: strip centres overlap')
        strip = _route(axis, w, lim, webs, lums, bounds, mf)
        profile.extend(dict(q, strip=i + 1) for q in strip.pop('profile'))
        strip.pop('band')
        strip.update({'width': w, 'offset': off, 'pass': all(c['pass'] for c in strip['checks'])})
        strips.append(strip)
        for c in strip['checks']:
            checks.append(dict(c, label=f"Strip {i+1}/{count} ({w:.3g} m) {c['label']}"))
    centre = dict(Emin=min(s['centre']['Emin'] for s in strips), Emax=max(s['centre']['Emax'] for s in strips), n=len(profile))
    ratios = [s['ratio'] for s in strips]
    worst = max((r for r in ratios if r is not None), default=None)
    detail = (f'{count} strips of {w:.3g} m each (SANS 10400-T 4.30.12): '
              f"worst centre-line Emin {centre['Emin']:.3f} lx"
              + (f', worst ratio {worst:.1f}:1' if worst is not None else ''))
    return dict(strips=strips, checks=checks, profile=profile, centre=centre, detail=detail,
                ratio=None if None in ratios else max(ratios))


def _intersects(a, b, c, d):
    # Closed segments: touching a wall also requires clarification.
    def side(p, q, r):
        return (q[0]-p[0]) * (r[1]-p[1]) - (q[1]-p[1]) * (r[0]-p[0])

    for k in (0, 1):
        if max(a[k], b[k]) < min(c[k], d[k]) or max(c[k], d[k]) < min(a[k], b[k]):
            return False
    return side(a, b, c) * side(a, b, d) <= 0 and side(c, d, a) * side(c, d, b) <= 0


def _task_geometry(it):
    def number(x):
        return type(x) in (int, float) and -1e7 < x < 1e7

    def pair(p):
        return isinstance(p, (list, tuple)) and len(p) == 2 and all(number(x) for x in p)

    room = it.get('bounds')
    if not isinstance(room, list) or not 3 <= len(room) <= 1000 or not all(map(pair, room)):
        raise ValueError('Supply a valid room outline (3 to 1000 vertices)')
    if room[0] == room[-1]:
        room = room[:-1]
    B = np.asarray(room, float)
    if len(room) < 3 or abs(_signed_area(B)) < 1e-6 or len(set(map(tuple, room))) != len(room):
        raise ValueError('Invalid room outline')
    edges = list(zip(room, room[1:] + room[:1]))
    for i, (a, b) in enumerate(edges):
        for j in range(i + 2, len(edges)):
            if (i or j != len(edges)-1) and _intersects(a, b, *edges[j]):
                raise ValueError('Room outline crosses itself')
    if not pair(it.get('taskPoint')) or not pair(it.get('taskSize')) or min(it['taskSize']) <= 0:
        raise ValueError('Specify task centre and positive width and depth')
    point = np.asarray(it['taskPoint'], float)
    size = np.asarray(it['taskSize'], float)
    corners = point + size * np.array([[-.5, -.5], [.5, -.5], [.5, .5], [-.5, .5]])
    if (size.prod() < 1e-6 or not _pip(B, *corners.T).all() or
            any(_intersects(corners[i-1], corners[i], a, b) for i in range(4) for a, b in edges)):
        raise ValueError('Place the whole task rectangle strictly inside the room')
    return room, point, corners


def _incomplete(res, reason):
    res['notes'].append(reason)
    res.update({'pass': None, 'incomplete': reason, 'ratio': None,
                'checks': [_check('ratio', 'Incomplete: ' + reason, None, 10, '<=', ':1')]})
    return res


def evaluate_item(it: dict, webs: dict) -> dict:
    name = it.get("name") or "Emergency"
    typ = it.get("type")
    mf = min(max(_f(it.get("mf"), 0.8), 0.05), 1.0)
    lums = _prep(it, webs)
    lim = _limits(it)
    task = typ == 'highrisk' and lim is LIMITS['SANS']
    res = {"id": it.get("id"), "name": name, "type": typ, "luminaires": len(lums), "notes": [], "standard": lim["label"]}
    if task:
        normal = it.get('taskE')
        if type(normal) not in (int, float) or not 0 < normal <= 20000:
            return _incomplete(res, 'Specify normal task illuminance (0 to 20000 lx, excluding zero)')
        need = max(lim['highrisk_min'], HIGHRISK_FRAC * normal)
        res['required'] = round(need, 1)
        try:
            room, point, corners = _task_geometry(it)
        except ValueError as exc:
            return _incomplete(res, str(exc))
        it = dict(it, polygon=corners.tolist(), bounds=room)
        room_poly = np.asarray(room, float)
    bounds = None
    if it.get("bounds"):
        B = np.array([(_f(p[0], 0.0), _f(p[1], 0.0)) for p in it["bounds"]], float)
        if len(B) >= 3 and abs(_signed_area(B)) > 1e-6 and not _is_convex(B if _signed_area(B) > 0 else B[::-1]):
            bounds = B if _signed_area(B) > 0 else B[::-1].copy()
    if task:
        bounds = room_poly if _signed_area(room_poly) > 0 else room_poly[::-1]
    if not lums:
        res["notes"].append("No luminaires in emergency mode here — set an emergency output on the fittings")
    checks = []
    if typ == "route":
        L = np.array([(_f(p[0], 0.0), _f(p[1], 0.0)) for p in (it.get("line") or [])], float)
        if len(L) < 2:
            raise ValueError(f"{name}: a route needs at least 2 points")
        width = max(_f(it.get('width'), 1.2), 0.3)
        if lim is LIMITS['SANS'] and width > 2:
            if width > 20:
                raise ValueError(f'{name}: maximum supported route width is 20 m')
            res.update(_strips(L, width, lim, webs, lums, bounds, mf))
        else:
            width = min(width, 20.0)
            if width > 2:
                res['notes'].append('Wider than 2 m: EN 1838 treats this as several 2 m strips or an open area')
            res.update(_route(L, width, lim, webs, lums, bounds, mf))
        checks = res['checks']
    elif typ in ("open", "highrisk"):
        P = np.array([(_f(p[0], 0.0), _f(p[1], 0.0)) for p in (it.get("polygon") or [])], float)
        if len(P) < 3 or abs(_signed_area(P)) < 1e-6:
            raise ValueError(f"{name}: an area needs an outline with at least 3 corners")
        area = abs(_signed_area(P))
        border = lim["border"] if typ == "open" else 0.0
        asked = max(_f(it.get("gridStep"), 0.0), 0.0)     # the room's grid size; 0 = automatic
        step = float(np.clip(asked, 0.05, 5.0)) if asked > 0 else (0.5 if area < 400 else 1.0)
        xmin, ymin = P.min(axis=0); xmax, ymax = P.max(axis=0)
        nx = max(int(math.ceil((xmax - xmin) / step)), 1); ny = max(int(math.ceil((ymax - ymin) / step)), 1)
        while nx * ny > 8000:
            step *= 1.3
            nx = max(int(math.ceil((xmax - xmin) / step)), 1); ny = max(int(math.ceil((ymax - ymin) / step)), 1)
        xs = xmin + (np.arange(nx) + 0.5) * (xmax - xmin) / nx
        ys = ymin + (np.arange(ny) + 0.5) * (ymax - ymin) / ny
        X, Y = np.meshgrid(xs, ys)
        fx, fy = X.ravel(), Y.ravel()
        ok = _pip(P, fx, fy) & (_dist_to_edges(P, fx, fy) >= border)
        pts = np.stack([fx[ok], fy[ok]], axis=1)
        if len(pts) == 0:
            raise ValueError(f"{name}: the area is too small for the calculation")
        E = _floor_lx(webs, lums, pts, bounds if bounds is not None else (None), mf)
        e_min, e_max = float(E.min()), float(E.max())
        ratio = (e_max / e_min) if e_min > 1e-9 else None
        res["area"] = round(area, 2)
        res["floor"] = {"Emin": round(e_min, 3), "Emax": round(e_max, 3), "Eavg": round(float(E.mean()), 3), "n": int(len(E))}
        res["ratio"] = None if ratio is None else round(ratio, 1)
        if typ == "open":
            if area < 60.0:
                res["notes"].append(f"Under 60 m²: not an anti-panic area by {lim['label']} — checked as one anyway")
            checks = [_check("open", "Floor Emin", e_min, lim["open"], ">=", "lx"),
                      _check("ratio", "Emax / Emin", ratio if ratio is not None else 1e9, RATIO_MAX, "<=", ":1")]
        elif not task:
            need = max(lim["highrisk_min"], HIGHRISK_FRAC * _f(it.get("taskE"), 0.0))
            res["required"] = round(need, 1)
            checks = [_check("highrisk", "Floor Emin", e_min, need, ">=", "lx"),
                      _check("ratio", "Emax / Emin", ratio if ratio is not None else 1e9, 10.0, "<=", ":1")]
        if task:
            angles = np.radians(np.arange(360))
            ring = point + 5 * np.column_stack((np.cos(angles), np.sin(angles)))
            # Exclude walls and points across a re-entrant wall, not just the bounding box.
            valid = _pip(B, *ring.T) & (_dist_to_edges(B, *ring.T) > 1e-8)
            if bounds is not None:
                valid &= _clear(bounds, *point, *ring.T)
            # A sample inside the task rectangle — or lying on its boundary — is
            # not 5 m from the task on either an edge or a whole-task reading,
            # and comparing the task centre to it would compare the task with
            # itself: drop those points.  A boundary sample is not "5 m outside
            # the task" either (a 10 × 10 m task keeps the ring exactly on its
            # own edge), so exclude it too.
            valid &= ~_pip(corners, *ring.T) & (_dist_to_edges(corners, *ring.T) > 1e-8)
            ring = ring[valid]
            if not len(ring):
                return _incomplete(res, 'No in-room sample at 5 m outside the task')
            task_lx = float(_floor_lx(webs, lums, point[None, :], bounds, mf)[0])
            ref = _floor_lx(webs, lums, ring, bounds, mf)
            idx = int(ref.argmin())
            worst = float(ref[idx])
            ratio = task_lx / worst if worst > 0 else None
            res.update(taskLux=round(task_lx, 3), reference5m=dict(Emin=round(worst, 3), n=len(ref), point=ring[idx].tolist()),
                       ratio=None if ratio is None else round(ratio, 1),
                       detail=(f'SANS 10114-2 5.4.2: task centre {task_lx:.3f} lx vs the lowest in-room floor '
                               f'sample at 5 m ({worst:.3f} lx), ratio '
                               + ('∞:1' if ratio is None else f'{ratio:.1f}:1')
                               + ' against the 10:1 limit.'))
            checks = [_check('highrisk', 'Task floor Eavg', float(E.mean()), need, '>=', 'lx'),
                      _check('ratio', 'Task centre / lowest at 5 m', ratio if ratio is not None else 1e9, 10, '<=', ':1')]
        vals = np.full(X.shape, np.nan)
        flat = vals.ravel()
        flat[np.flatnonzero(ok)] = E
        res["grid"] = {"x0": float(xs[0] - (xs[1] - xs[0]) / 2.0) if len(xs) > 1 else float(xmin),
                       "y0": float(ys[0] - (ys[1] - ys[0]) / 2.0) if len(ys) > 1 else float(ymin),
                       "dx": float(xs[1] - xs[0]) if len(xs) > 1 else float(xmax - xmin),
                       "dy": float(ys[1] - ys[0]) if len(ys) > 1 else float(ymax - ymin),
                       "nx": int(len(xs)), "ny": int(len(ys)),
                       "values": [None if not math.isfinite(v) else round(float(v), 3) for v in flat]}
    else:
        raise ValueError(f"{name}: unknown emergency item type '{typ}'")
    res["checks"] = checks
    res["pass"] = (all(c["pass"] for c in checks if c["pass"] is not None) and bool(lums)) if lums else False
    return res


def run_emergency_lighting(req: dict) -> dict:
    webs = {k: _Web(v) for k, v in (req.get("photometry") or {}).items()}
    out = []
    for it in (req.get("items") or []):
        try:
            out.append(evaluate_item(it, webs))
        except ValueError as e:
            out.append({"id": it.get("id"), "name": it.get("name") or "Emergency", "error": str(e)})
    return {"items": out}
