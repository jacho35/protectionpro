"""Automatic placing of the intermediate poles of a line profile.

What stays: the first and last pole, every strain pole, and every pole with a
line angle or its own structure. The plain intermediate poles are replaced, and
so are those placed here before (``auto``).

Method: dynamic programming over a grid of positions and the allowed pole
sizes. A state is one span (left pole, right pole), so the limits that need the
spans on both sides of a pole (wind span, weight span, uplift) are exact. The
tension of a strain section depends on its spans, so the search is repeated
with the tension of its own last answer. ``line_profile`` judges every answer;
nothing that fails a check there is returned as a solution.

Goal: the fewest poles, or the lowest total of the entered prices. Ties go to
shorter poles and even spans.

Settings, ``props["line_profile"]["auto"]``::

    min, max   shortest and longest span (m)
    drop       lowest conductor below the pole top (m), with a chosen structure
    sizes      [{"len", "tip", "rate"}, ...] poles of that structure to use
    h          attachment height (m), without a chosen structure
"""

from __future__ import annotations

import math
import time

import numpy as np

from . import line_structures
from .line_loads import COLD_C
from .line_profile import MAX_POLES, Ground, _f, _poles, _rows, line_profile
from .line_rating import _cond, _num
from .line_sag import DEFAULT_C, DEFAULT_REF_C, G, PLACES, SagError, mechanical, required_clearance

STEP_M, SAMPLE_M, MAX_POINTS = 5.0, 2.5, 1600
MIN_SPAN_M, MAX_SPAN_M, MAX_SIZES = 50.0, 400.0, 8
BUDGET_S = 35.0
POLE_CHECKS = ("Wind span", "Weight span", "Uplift, cold", "Span for conductor spacing", "Attachment height")


def _stretches(prof):
    """Where no pole may stand: roads, and the stretches the user marked."""
    out = []
    for key in ("zones", "no_poles"):
        for i, z in enumerate(_rows(prof.get(key), "Stretches", 200), 1):
            if key == "zones" and z.get("place") != "road":
                continue
            a, b = _f(z.get("from"), f"Stretch {i}: start"), _f(z.get("to"), f"Stretch {i}: end")
            if b <= a:
                raise SagError(f"Stretch {i}: the end must be beyond the start.")
            out.append((a, b))
    return out


class _Line:
    """The fixed data of the search."""

    def __init__(self, props):
        cond = _cond(props.get("overhead_type"))
        if cond is None:
            raise SagError("Choose a conductor: the sag needs its mass and modulus.")
        self.cond, m = cond, mechanical(cond)
        self.w = m["mass"] / 1000 * G
        prof = props.get("line_profile")
        if not isinstance(prof, dict):
            raise SagError("Enter the ground profile first.")
        auto = prof.get("auto") if isinstance(prof.get("auto"), dict) else {}
        self.prof, self.kv = prof, _num(props.get("voltage_kv"), 11.0) or 11.0
        self.ground = g = Ground(prof.get("ground"))
        self.limits = prof.get("limits") if isinstance(prof.get("limits"), dict) else {}
        self._sizes(auto)
        given = prof.get("poles") or []
        if len(given) < 2:
            h = self.sizes[0]["h"]
            given = [{"d": g.x[0], "h": h, "strain": True}, {"d": g.x[-1], "h": h, "strain": True}]
        order = _poles(given, g, math.inf)          # the gaps are still to be filled
        raw = sorted(given, key=lambda p: _num(p.get("d"), 0))
        last = len(order) - 1
        keep = [i for i, p in enumerate(order) if i in (0, last) or p["strain"] or p["angle"] > 0
                or (p["pick"] and not raw[i].get("auto"))]
        self.fixed = [{**order[i], "raw": {k: v for k, v in raw[i].items()}, "end": i in (0, last)} for i in keep]
        self.lo = _num(auto.get("min"), MIN_SPAN_M) or MIN_SPAN_M
        self.hi = _num(auto.get("max"), MAX_SPAN_M) or MAX_SPAN_M
        if not 10 <= self.lo < self.hi <= 1000:
            raise SagError("The shortest span must be 10 m or more, and less than the longest span.")
        self.c = _num(props.get("sag_c_m"), DEFAULT_C) or DEFAULT_C
        self._needs(prof)
        self._points()

    def _sizes(self, auto):
        pick = self.limits.get("int_pick")
        if not pick:
            h = _num(auto.get("h"), 0) or 0
            if not 0 < h <= 100:
                raise SagError("Give the attachment height of the new poles.")
            wind, weight = (_num(self.limits.get(k), 0) or math.inf for k in ("int_wind", "int_weight"))
            self.sizes = [{"h": h, "wind": wind, "weight": weight, "span": math.inf, "rate": None, "len": h, "pick": ""}]
            self.priced = False
            return
        drop = _num(auto.get("drop"), None)
        if drop is None or not 0 <= drop <= 10:
            raise SagError("Give the distance from the pole top to the lowest conductor (0 to 10 m), from the structure drawing.")
        sid = str(pick).split("|")[0]
        rows = _rows(auto.get("sizes"), "Pole sizes", MAX_SIZES)
        if not rows:
            raise SagError("Tick at least one pole size.")
        self.sizes = []
        for r in rows:
            name = f"{_num(r.get('len'), 0) or 0:g} m, {_num(r.get('tip'), 0) or 0:g} mm"
            key = f"{sid}|{_num(r.get('len'), 0) or 0:g}|{_num(r.get('tip'), 0) or 0:g}"
            q = line_structures.resolve(self.cond["id"], key, "int", self.kv)
            if q is None:
                raise SagError(f"The {name} pole of {sid} may not be used with {self.cond['name']} at {self.kv:g} kV.")
            if q["wind"] is None:
                # strength not known: the typed limits, which hold for one pole size only (a taller pole carries less)
                typed = [_num(self.limits.get(k), 0) or 0 for k in ("int_wind", "int_weight")]
                if min(typed) <= 0:
                    raise SagError(f"The strength of {sid} is not known. Type the wind and weight span limits of the intermediate poles first.")
                if len(rows) > 1:
                    raise SagError(f"The limits you typed for {sid} hold for one pole size: tick only that size.")
                q = {**q, "wind": typed[0], "weight": typed[1]}
            if not q["top"]:
                raise SagError(f"The planting depth of a {name} pole is not known.")
            if q["top"] - drop <= 0:
                raise SagError(f"The {name} pole is too short for that distance to the lowest conductor.")
            rate = _num(r.get("rate"), 0) or 0
            self.sizes.append({"h": round(q["top"] - drop, 3), "wind": q["wind"], "weight": q["weight"], "span": q["span"],
                               "rate": rate if rate > 0 else None, "len": q["length"], "pick": key})
        given = sum(s["rate"] is not None for s in self.sizes)
        if 0 < given < len(self.sizes):
            raise SagError("Give a price for every ticked pole size, or for none.")
        self.priced = given > 0

    def _needs(self, prof):
        """Sample points: x and the level the conductor must clear there."""
        g, kv = self.ground, self.kv
        place = prof.get("place") if prof.get("place") in PLACES else "rural"
        base = required_clearance(kv, place) or 0.0
        roads = [(_f(z.get("from"), "Zone"), _f(z.get("to"), "Zone"), required_clearance(kv, z["place"]) or 0.0)
                 for z in _rows(prof.get("zones"), "Zones", 200) if z.get("place") in PLACES]
        x0, x1 = self.fixed[0]["d"], self.fixed[-1]["d"]
        xs = np.unique(np.concatenate([np.arange(x0, x1, SAMPLE_M), [x1], [x for x in g.x if x0 <= x <= x1],
                                       [min(max(e, x0), x1) for a, b, _ in roads for e in (a, b)]]))
        need = np.full(len(xs), base)
        for a, b, r in roads:
            need[(xs >= a) & (xs <= b)] = np.maximum(need[(xs >= a) & (xs <= b)], r)
        level = np.interp(xs, g.x, g.z) + need
        extra = []
        for o in _rows(prof.get("objects"), "Objects crossed", 200):
            n = _num(o.get("need"), 0) or 0
            if n <= 0 and o.get("kind") in ("line", "building"):
                n = required_clearance(kv, o["kind"]) or 0
            if n > 0:
                d = _f(o.get("d"), "Object: distance")
                extra.append((d, g.at(d) + _f(o.get("height"), "Object: height") + n))
        self.objects = [d for d, _ in extra]
        if extra:
            xs = np.concatenate([xs, [d for d, _ in extra]])
            level = np.concatenate([level, [z for _, z in extra]])
            i = np.argsort(xs, kind="stable")
            xs, level = xs[i], level[i]
        self.sx, self.sz = xs, level

    def _points(self):
        """Candidate positions, each with its allowed pole sizes."""
        x0, x1 = self.fixed[0]["d"], self.fixed[-1]["d"]
        self.step = max(STEP_M, math.ceil((x1 - x0) / MAX_POINTS))
        bars = _stretches(self.prof) + [(d - 2, d + 2) for d in self.objects]
        at = {round(p["d"], 3) for p in self.fixed}
        pts = []
        for x in np.arange(math.ceil(x0 / self.step) * self.step, x1, self.step):
            x = round(float(x), 3)
            if x in at or any(a <= x <= b for a, b in bars):
                continue
            pts.append((x, None))
        pts += [(p["d"], p) for p in self.fixed]
        pts.sort(key=lambda q: q[0])
        self.pts, sec, k = [], [], 0
        for x, p in pts:
            z = self.ground.at(x)
            if p is None:
                states = [{**s, "level": z + s["h"], "cost": s["rate"] if self.priced else 1.0} for s in self.sizes]
            else:
                states = [self._fixed_state(p)]
            self.pts.append({"d": x, "fixed": p, "states": states, "sec": k})
            if p is not None and p["strain"] and not p["end"]:
                k += 1
        self.nsec = k + 1

    def _fixed_state(self, p):
        klass = "end" if p["end"] else "str" if p["strain"] else "int"
        pick = p["pick"] or self.limits.get(klass + "_pick")
        s = {"h": p["h"], "level": p["level"], "cost": 0.0, "wind": math.inf, "weight": math.inf, "span": math.inf, "len": 0, "pick": p["pick"]}
        q = line_structures.resolve(self.cond["id"], pick, klass, self.kv) if pick else None
        if q:
            s.update(span=q["span"])
            if q["wind"] is not None:
                s.update(wind=q["wind"], weight=q["weight"])
        if not pick or (q and q["wind"] is None):
            own = klass != "end" or any(_num(self.limits.get(k), 0) for k in ("end_wind", "end_weight"))
            k = klass if own else "str"
            s.update(wind=_num(self.limits.get(k + "_wind"), 0) or math.inf, weight=_num(self.limits.get(k + "_weight"), 0) or math.inf)
        return s


def _search(ln, hot, cold, margin):
    """Cheapest chain for given catenary constants per section, or (None, reached m)."""
    pts = ln.pts
    n = len(pts)
    xs = np.array([p["d"] for p in pts])
    fixed_after = [n] * n                     # next fixed pole: no span may jump over it
    nxt = n - 1
    for i in range(n - 1, -1, -1):
        fixed_after[i] = nxt
        if pts[i]["fixed"] is not None:
            nxt = i
    arr = [[None] * len(p["states"]) for p in pts]        # arrivals per state: [cost, L, hot, cold, back] lists
    for p in arr:
        for s in range(len(p)):
            p[s] = [[], [], [], [], []]
    arr[0][0] = [[0.0], [0.0], [0.0], [0.0], [None]]
    reached = xs[0]
    for i in range(n - 1):
        pi = pts[i]
        live = [s for s in range(len(pi["states"])) if arr[i][s][0]]
        if not live:
            continue
        reached = max(reached, xs[i])
        stop = fixed_after[i]
        js = np.arange(i + 1, stop + 1)
        L = xs[js] - xs[i]
        isfix = np.array([pts[j]["fixed"] is not None for j in js])
        both = isfix & (pi["fixed"] is not None)
        js = js[(L <= ln.hi + 1e-9) & ((L >= ln.lo - 1e-9) | both)]
        if not len(js):
            continue
        L = xs[js] - xs[i]
        ch, cc = hot[pi_sec(pts, i)], cold[pi_sec(pts, i)]
        a, b = np.searchsorted(ln.sx, xs[i], "left"), np.searchsorted(ln.sx, xs[js[-1]], "right")
        X = ln.sx[a:b] - xs[i]
        Z = ln.sz[a:b]
        tgt, tst, tl, th = [], [], [], []
        for q, j in enumerate(js):
            for t, st in enumerate(pts[j]["states"]):
                tgt.append(j); tst.append(t); tl.append(L[q]); th.append(st["level"])
        tgt, tl, th = np.array(tgt), np.array(tl), np.array(th)
        tspan = np.array([pts[j]["states"][t]["span"] for j, t in zip(tgt, tst)])
        tcost = np.array([pts[j]["states"][t]["cost"] for j, t in zip(tgt, tst)])
        tlen = np.array([pts[j]["states"][t]["len"] for j, t in zip(tgt, tst)])
        inside = X[None, :] <= tl[:, None] + 1e-9
        unit = max(1.0, max((s["cost"] for p in (pts[1:-1] or pts) for s in p["states"]), default=1.0)) if i == 0 else unit
        for s in live:
            st = pi["states"][s]
            h = th - st["level"]
            low = tl / 2 - ch * np.arcsinh(h / (2 * ch * np.sinh(tl / (2 * ch))))
            y = st["level"] + ch * (np.cosh((low[:, None] - X[None, :]) / ch) - np.cosh(low / ch)[:, None])
            clear = np.where(inside, y - Z[None, :], np.inf).min(axis=1)
            ok = (clear >= margin) & (tl <= min(st["span"], 1e9) + 1e-9) & (tl <= tspan + 1e-9)
            if not ok.any():
                continue
            lowc = tl / 2 - cc * np.arcsinh(h / (2 * cc * np.sinh(tl / (2 * cc))))
            A = arr[i][s]
            cost, La, ha, ca = (np.array(v) for v in A[:4])
            D = np.nonzero(ok)[0]
            free = pi["fixed"] is not None and pi["fixed"]["strain"]      # strain and end poles: uplift is a note
            good = ((La[:, None] + tl[D][None, :]) / 2 <= st["wind"] * (1 - 1e-9)) \
                & (ha[:, None] + low[D][None, :] <= st["weight"] - margin) & (ca[:, None] + lowc[D][None, :] <= st["weight"] - margin)
            if not free:
                good &= ca[:, None] + lowc[D][None, :] >= margin
            total = np.where(good, cost[:, None], np.inf)
            best = total.argmin(axis=0)
            val = total[best, np.arange(len(D))]
            for k, d in enumerate(D):
                if not np.isfinite(val[k]):
                    continue
                e = arr[tgt[d]][tst[d]]
                tie = 1e-5 * tlen[d] + 1e-6 * (tl[d] / 100.0) ** 2
                e[0].append(float(val[k] + tcost[d] + unit * tie)); e[1].append(float(tl[d]))
                e[2].append(float(tl[d] - low[d])); e[3].append(float(tl[d] - lowc[d])); e[4].append((i, s, int(best[k])))
    st = pts[-1]["states"][0]
    A = arr[-1][0]
    ends = [k for k in range(len(A[0])) if A[1][k] / 2 <= st["wind"] and max(A[2][k], A[3][k]) <= st["weight"] - margin]
    if not ends:
        return None, float(reached)
    k = min(ends, key=lambda q: A[0][q])
    chain, node = [], (n - 1, 0, k)
    while node is not None:
        i, s, k = node
        chain.append((i, s))
        node = arr[i][s][4][k]
    return chain[::-1], None


def pi_sec(pts, i):
    """Section of the span that starts at point i."""
    p = pts[i]
    return p["sec"] + (1 if p["fixed"] is not None and p["fixed"]["strain"] and not p["fixed"]["end"] else 0)


def _build(ln, chain):
    out = []
    for i, s in chain:
        p, st = ln.pts[i], ln.pts[i]["states"][s]
        if p["fixed"] is not None:
            out.append(dict(p["fixed"]["raw"]))
            continue
        q = {"d": p["d"], "h": st["h"], "strain": False, "auto": True}
        if st["pick"] and st["pick"] != ln.limits.get("int_pick"):
            q["pick"] = st["pick"]
        out.append(q)
    return out


def place_poles(props: dict) -> dict:
    ln = _Line(props)
    if required_clearance(ln.kv, "rural") is None:
        raise SagError(f"No ground clearance is held for {ln.kv:g} kV, so poles cannot be placed.")
    t0 = time.monotonic()
    w = ln.w
    hot = cold = None
    # first guess: the tension of evenly spaced poles
    x = [p["d"] for p in ln.fixed]
    guess = []
    for a, b in zip(ln.fixed, ln.fixed[1:]):
        n = max(1, round((b["d"] - a["d"]) / min(ln.hi, max(ln.lo, 100.0))))
        guess += [dict(a["raw"])] + [{"d": a["d"] + (b["d"] - a["d"]) * k / n, "h": ln.sizes[0]["h"]} for k in range(1, n)]
    guess.append(dict(ln.fixed[-1]["raw"]))

    def judge(poles):
        prof = {k: v for k, v in ln.prof.items() if k not in ("auto", "no_poles")}
        return line_profile({**props, "line_profile": {**prof, "poles": poles}})

    def constants(r):
        return ([s["tension_hot_kn"] * 1000 / w for s in r["sections"]], [s["tension_cold_kn"] * 1000 / w for s in r["sections"]])

    hot, cold = constants(judge(guess))
    best, margin, reached, seen, tried = None, 0.01, x[0], set(), 0
    while tried < 14 and time.monotonic() - t0 < BUDGET_S:
        tried += 1
        chain, far = _search(ln, hot, cold, margin)
        if chain is None:
            reached = max(reached, far)
            if best:
                break
            # the guess may be too slack: once more with the tension of long spans
            if tried == 1:
                hot = [c * 1.08 for c in hot]
                continue
            break
        poles = _build(ln, chain)
        if len(poles) > MAX_POLES:
            raise SagError(f"That needs more than {MAX_POLES} poles. Split the line.")
        r = judge(poles)
        bad = [c for c in r["checks"] if not c["ok"] and c["name"] in POLE_CHECKS]
        ok = r["ok"] is not False and not bad
        cost = sum(ln.pts[i]["states"][s]["cost"] for i, s in chain)
        size = sum(ln.pts[i]["states"][s]["len"] for i, s in chain)
        if ok and (best is None or (cost, size) < best[0]):
            best = ((cost, size), poles, r)
        key = tuple(chain)
        if ok and key in seen:
            break
        if key in seen:
            margin = margin * 2 + 0.03
        seen.add(key)
        hot, cold = constants(r)
    if best is None:
        where = f" The search came to a stop at about {reached:.0f} m." if reached < x[-1] else ""
        raise SagError("No pole positions pass every check with these settings." + where
                       + " Allow longer poles or a stronger structure, change the shortest or longest span, or add a strain pole there.")
    (cost, _), poles, r = best
    new = [p for p in poles if p not in [f["raw"] for f in ln.fixed]]
    other = sorted({c["name"] for c in r["checks"] if not c["ok"]})
    return {"poles": poles, "placed": len(new), "kept": len(ln.fixed), "total": len(poles), "priced": ln.priced,
            "cost": cost if ln.priced else None, "step_m": ln.step, "other_failures": other}
