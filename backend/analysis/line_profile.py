"""Overhead line on a ground profile: sag, tension and clearance, span by span.

Input (``props["line_profile"]`` of one overhead feeder, distances in m along
the line)::

    ground   [[distance, level], ...]          straight between points
    poles    [{d, h, strain, c, name,          h = lowest attachment above ground
               angle, pick}, ...]              line angle (degrees); own structure
    zones    [{from, to, place}, ...]          road / township stretches
    objects  [{d, height, need, name}, ...]    something crossed: top above ground,
                                               clearance required to it; kind line / building
                                               takes it from SANS 10280-1 Table E.1
    place    default clearance rule            ("rural")

Method
  * Each strain section (between strain poles) has ONE horizontal tension, the
    ruling-span assumption. It is not reduced to an equivalent level span: the
    tension at another temperature is the one that keeps the section's total
    unstressed conductor length, summed over the true inclined catenaries.
  * The aluminium of a steel-cored conductor may go slack when hot
    (``line_sag.Slack``); the steel then carries the load.
  * Stringing condition per section: catenary constant C = H / w at a reference
    temperature. ``c`` on the pole that opens a section overrides the feeder's.
  * Vertical clearance is conductor minus ground. On a straight piece of ground
    its minimum is where the catenary slope equals the ground slope, so it is
    exact, not sampled.

Wind, swing, uplift, tension limits and stringing tables: ``line_loads``.

Not covered: ice, side slope, pole and stay strength, tension differences
across pin insulators.
"""

from __future__ import annotations

import bisect
import math

from .line_loads import StructureError, load_cases
from .line_rating import _cond, _num
from .line_sag import DEFAULT_C, DEFAULT_REF_C, G, MIN_CLEARANCE_TEMP_C, PLACES, SagError, creep_of, mechanical, required_clearance, slack_note, slack_of

MAX_GROUND, MAX_POLES, MAX_ITEMS = 5000, 400, 200
COLD_C, HOT_LIMIT_C = -5.0, 100.0


def _f(v, what):
    x = _num(v, None)
    if x is None or isinstance(v, bool):
        raise SagError(f"{what} is not a number.")
    return x


def _rows(v, what, most):
    if v is None:
        return []
    if not isinstance(v, list):
        raise SagError(f"{what}: a list is expected.")
    if len(v) > most:
        raise SagError(f"{what}: at most {most} are allowed.")
    return v


class Ground:
    def __init__(self, pts):
        rows = _rows(pts, "Ground", MAX_GROUND)
        if len(rows) < 2:
            raise SagError("Enter at least two ground points.")
        self.x, self.z = [], []
        for i, p in enumerate(rows, 1):
            if not isinstance(p, (list, tuple)) or len(p) != 2:
                raise SagError(f"Ground point {i}: a distance and a level are expected.")
            x, z = _f(p[0], f"Ground point {i}: distance"), _f(p[1], f"Ground point {i}: level")
            if self.x and x <= self.x[-1]:
                raise SagError(f"Ground point {i}: the distance must be more than that of the point before it.")
            self.x.append(x)
            self.z.append(z)

    def at(self, d):
        i = min(max(bisect.bisect_right(self.x, d), 1), len(self.x) - 1)
        x0, x1, z0, z1 = self.x[i - 1], self.x[i], self.z[i - 1], self.z[i]
        return z0 + (z1 - z0) * (d - x0) / (x1 - x0)


# ── One span: left support at x = 0, y = 0; right at x = L, y = h ──
def _low_point(c, L, h):
    """x of the catenary's lowest point (may lie outside the span)."""
    return L / 2 - c * math.asinh(h / (2 * c * math.sinh(L / (2 * c))))


def _y(c, x0, x):
    """Height above the left support."""
    return c * (math.cosh((x - x0) / c) - math.cosh(x0 / c))


def _arc(c, L, h):
    return math.hypot(h, 2 * c * math.sinh(L / (2 * c)))


def _tension_ds(H, c, L, h):
    """Integral of the tension along the conductor, for the elastic stretch."""
    x0 = _low_point(c, L, h)
    return H * (L / 2 + c / 4 * (math.sinh(2 * (L - x0) / c) + math.sinh(2 * x0 / c)))


def _unstressed(H, spans, w, ae, beta, dt, slack=None, t=0.0):
    c = H / w
    if slack is None:
        return sum(_arc(c, L, h) - _tension_ds(H, c, L, h) / ae for L, h in spans) / (1 + beta * dt)
    tot = 0.0
    for L, h in spans:
        arc, tds = _arc(c, L, h), _tension_ds(H, c, L, h)
        tot += arc - tds / ae + arc * slack.strain(tds / arc, t)
    return tot / (1 + beta * dt)


def section_tension(h_ref, spans, w, ae, beta, dt, w2=None, spans2=None, slack=None, t_ref=DEFAULT_REF_C) -> float:
    """Horizontal tension (N) of a strain section ``dt`` above the stringing
    temperature, optionally under another resultant weight on swung spans."""
    if abs(dt) < 1e-12 and w2 is None:
        return h_ref
    target = _unstressed(h_ref, spans, w, ae, beta, 0.0, slack, t_ref)
    if w2 is not None:
        spans, w = spans2, w2
    lo, hi = math.log(w * max(L for L, _h in spans) / 8), math.log(h_ref + ae * beta * abs(dt) + 20 * w * max(L for L, _h in spans) + 1)
    for _ in range(46):
        mid = (lo + hi) / 2
        if _unstressed(math.exp(mid), spans, w, ae, beta, dt, slack, t_ref + dt) > target:
            lo = mid                       # too long: the real tension is higher
        else:
            hi = mid
    return math.exp((lo + hi) / 2)


def _poles(rows, ground, longest=1500.0):
    rows = _rows(rows, "Poles", MAX_POLES)
    if len(rows) < 2:
        raise SagError("Place at least two poles.")
    out = []
    for i, p in enumerate(rows, 1):
        if not isinstance(p, dict):
            raise SagError(f"Pole {i}: no data.")
        name = str(p.get("name") or i)[:40]
        d, h = _f(p.get("d"), f"Pole {name}: distance"), _f(p.get("h"), f"Pole {name}: attachment height")
        if not ground.x[0] - 1e-6 <= d <= ground.x[-1] + 1e-6:
            raise SagError(f"Pole {name}: {d:g} m is outside the ground profile ({ground.x[0]:g} to {ground.x[-1]:g} m).")
        if not 0 < h <= 100:
            raise SagError(f"Pole {name}: the attachment height must be between 0 and 100 m.")
        angle = _f(p["angle"], f"Pole {name}: line angle") if p.get("angle") not in (None, "") else 0.0
        if not 0 <= angle <= 120:
            raise SagError(f"Pole {name}: the line angle must be between 0 and 120°.")
        out.append({"name": name, "d": d, "h": h, "angle": angle, "pick": str(p.get("pick") or "")[:80], "strain": bool(p.get("strain")), "c": _num(p.get("c"), 0) or 0,
                    "ground": ground.at(d), "level": ground.at(d) + h})
    out.sort(key=lambda p: p["d"])
    for a, b in zip(out, out[1:]):
        if b["d"] - a["d"] < 1:
            raise SagError(f"Poles {a['name']} and {b['name']} are less than 1 m apart.")
        if b["d"] - a["d"] > longest:
            raise SagError(f"The span from {a['name']} to {b['name']} is over 1500 m.")
    out[0]["strain"] = out[-1]["strain"] = True          # the line ends there
    return out


def line_profile(props: dict) -> dict:
    cond = _cond(props.get("overhead_type"))
    if cond is None:
        raise SagError("Choose a conductor: the sag needs its mass and modulus.")
    m = mechanical(cond)
    prof = props.get("line_profile")
    if not isinstance(prof, dict):
        raise SagError("Enter the ground profile and the poles.")
    ground = Ground(prof.get("ground"))
    poles = _poles(prof.get("poles"), ground)
    kv = _num(props.get("voltage_kv"), 11.0) or 11.0
    c_line = _num(props.get("sag_c_m"), DEFAULT_C) or DEFAULT_C
    t_ref = _num(props.get("sag_ref_c"), DEFAULT_REF_C)
    t_line = _num(props.get("rating_conductor_c"), 75.0) or 75.0
    t_max = max(t_line, MIN_CLEARANCE_TEMP_C)
    if t_line < t_ref:
        raise SagError("The maximum conductor temperature is below the stringing temperature.")
    if t_max > 150:
        raise SagError("The maximum conductor temperature must be 150 °C or less.")
    place = prof.get("place") if prof.get("place") in PLACES else "rural"
    zones = []
    for i, z in enumerate(_rows(prof.get("zones"), "Roads and townships", MAX_ITEMS), 1):
        a, b = _f(z.get("from"), f"Zone {i}: start"), _f(z.get("to"), f"Zone {i}: end")
        if z.get("place") not in PLACES or b <= a:
            raise SagError(f"Zone {i}: give a type, and an end beyond its start.")
        zones.append((a, b, z["place"]))
    objects = []
    for i, o in enumerate(_rows(prof.get("objects"), "Objects crossed", MAX_ITEMS), 1):
        name = str(o.get("name") or f"Object {i}")[:60]
        d = _f(o.get("d"), f"{name}: distance")
        if not poles[0]["d"] <= d <= poles[-1]["d"]:
            raise SagError(f"{name}: {d:g} m is not between the first and the last pole.")
        need = _num(o.get("need"), 0) or 0
        if need <= 0 and o.get("kind") in ("line", "building"):
            need = required_clearance(kv, o["kind"]) or 0
        objects.append({"name": name, "d": d, "top": ground.at(d) + _f(o.get("height"), f"{name}: height"),
                        "need": need if need > 0 else None})

    w, ae = m["mass"] / 1000 * G, m["area"] * m["e"]
    spans, sections, start = [], [], 0
    for i in range(1, len(poles)):
        a, b = poles[i - 1], poles[i]
        spans.append({"a": a, "b": b, "L": b["d"] - a["d"], "h": b["level"] - a["level"], "sec": len(sections)})
        if b["strain"]:
            c = poles[start]["c"] or c_line
            if not 100 <= c <= 3000:
                raise SagError("The catenary constant C must be between 100 and 3000 m.")
            geo = [(s["L"], s["h"]) for s in spans[start:i]]
            if max(L for L, _h in geo) > 2 * c:
                raise SagError(f"The span is too long for a catenary constant of {c:g} m.")
            sections.append({"from": poles[start]["name"], "to": b["name"], "geo": geo, "h_ref": c * w, "c": c,
                             "c15": section_tension(c * w, geo, w, ae, m["beta"], 15.0 - t_ref) / w})
            sections[-1]["slack"] = slack_of(cond, m, sections[-1]["c15"])
            start = i

    # Ground pieces under each span, each with one slope and one clearance rule.
    def rule(x):
        best = required_clearance(kv, place)
        which = place
        for a, b, pl in zones:
            if a <= x <= b:
                r = required_clearance(kv, pl)
                if r is not None and (best is None or r > best):
                    best, which = r, pl
        return best, which

    cuts = sorted({*ground.x, *(z[0] for z in zones), *(z[1] for z in zones)})
    for s in spans:
        x0, x1 = s["a"]["d"], s["b"]["d"]
        inner = cuts[bisect.bisect_right(cuts, x0):bisect.bisect_left(cuts, x1)]
        edge = [x0, *inner, x1]
        s["pieces"] = [(p, q, ground.at(p), (ground.at(q) - ground.at(p)) / (q - p), *rule((p + q) / 2))
                       for p, q in zip(edge, edge[1:]) if q - p > 1e-9]
        s["objects"] = [o for o in objects if x0 <= o["d"] < x1 or (o["d"] == x1 and s["b"] is poles[-1])]

    def tensions(t):
        return [section_tension(s["h_ref"], s["geo"], w, ae, m["beta"], t - t_ref, slack=s["slack"], t_ref=t_ref) for s in sections]

    def new_tension(s, t, creep, soft):
        """New conductor: strung so that it reaches the final state after its creep.
        It is softer, and its aluminium has not yet stretched, so it never goes slack."""
        h15 = section_tension(s["h_ref"], s["geo"], w, ae, m["beta"], 15.0 - creep - t_ref)
        return section_tension(h15, s["geo"], w, ae * soft, m["beta"], t - 15.0)

    def check(s, H):
        """Worst ground clearance and the objects of one span."""
        c = H / w
        low = _low_point(c, s["L"], s["h"])
        y = lambda d: s["a"]["level"] + _y(c, low, d - s["a"]["d"])
        worst = None
        for p, q, z, g, need, pl in s["pieces"]:
            d = min(max(s["a"]["d"] + low + c * math.asinh(g), p), q)
            clr = y(d) - (z + g * (d - p))
            margin = clr - need if need is not None else clr
            if worst is None or margin < worst["margin"]:
                worst = {"margin": margin, "clearance_m": clr, "required_m": need, "place": pl, "d": d}
        obj = [{"name": o["name"], "d": o["d"], "clearance_m": y(o["d"]) - o["top"], "required_m": o["need"],
                "ok": None if o["need"] is None else y(o["d"]) - o["top"] >= o["need"] - 1e-9} for o in s["objects"]]
        return worst, obj, c, low, y

    def least_margin(t):
        hs = tensions(t)
        least = math.inf
        for s in spans:
            wst, obj, *_ = check(s, hs[s["sec"]])
            if wst["required_m"] is not None:
                least = min(least, wst["margin"])
            for o in obj:
                if o["required_m"] is not None:
                    least = min(least, o["clearance_m"] - o["required_m"])
        return least

    hot, cold = tensions(t_max), tensions(min(COLD_C, t_ref))
    out_spans, length = [], 0.0
    elastic = [section_tension(s["h_ref"], s["geo"], w, ae, m["beta"], t_max - t_ref) if s["slack"] else hot[i] for i, s in enumerate(sections)]
    less = 0.0
    curve_hot, curve_ref = [], []
    for s in spans:
        wst, obj, c, low, y = check(s, hot[s["sec"]])
        c_ref = sections[s["sec"]]["c"]
        low_ref = _low_point(c_ref, s["L"], s["h"])
        dm = low + c * math.asinh(s["h"] / s["L"])       # slope = chord: the sag point
        dr = low_ref + c_ref * math.asinh(s["h"] / s["L"])
        ce = elastic[s["sec"]] / w
        le = _low_point(ce, s["L"], s["h"])
        de = le + ce * math.asinh(s["h"] / s["L"])
        less = max(less, _y(c, low, dm) - s["h"] * dm / s["L"] - _y(ce, le, de) + s["h"] * de / s["L"])
        n = max(12, min(40, int(s["L"] / 5)))
        for k in range(n + 1):
            x = s["L"] * k / n
            curve_hot.append([s["a"]["d"] + x, y(s["a"]["d"] + x)])
            curve_ref.append([s["a"]["d"] + x, s["a"]["level"] + _y(c_ref, low_ref, x)])
        length += _arc(c_ref, s["L"], s["h"])
        ok = None if wst["required_m"] is None else wst["margin"] >= -1e-9
        if any(o["ok"] is False for o in obj):
            ok = False
        out_spans.append({"from": s["a"]["name"], "to": s["b"]["name"], "d0": s["a"]["d"], "span_m": s["L"], "rise_m": s["h"],
                          "sag_hot_m": s["h"] * dm / s["L"] - _y(c, low, dm),
                          "sag_ref_m": s["h"] * dr / s["L"] - _y(c_ref, low_ref, dr),
                          "clearance_m": wst["clearance_m"], "clearance_at_m": wst["d"], "required_m": wst["required_m"],
                          "place": PLACES[wst["place"]][1], "objects": obj, "ok": ok})
    try:
        loads = load_cases(sections=sections, spans=spans, poles=poles, cond=cond, mech=m, w=w, ae=ae, t_ref=t_ref, t_max=t_max,
                           kv=kv, prof=prof, num=_num, low_point=_low_point,
                           solve=lambda s, dt, w2, sp2: section_tension(s["h_ref"], s["geo"], w, ae, m["beta"], dt, w2, sp2, s["slack"], t_ref),
                           new_tension=new_tension, creep_of=lambda s: creep_of(cond, s["c15"]))
    except StructureError as e:
        raise SagError(str(e)) from None
    for s, o, b in zip(spans, out_spans, loads["spans"]):
        o.update(b)
        sags = []
        for q in loads["sections"][s["sec"]]["stringing"]:
            c = q["tension_kn"] * 1000 / w
            x0 = _low_point(c, s["L"], s["h"])
            x = x0 + c * math.asinh(s["h"] / s["L"])
            sags.append(s["h"] * x / s["L"] - _y(c, x0, x))
        o["stringing_sag_m"] = sags
    judged = any(s["required_m"] is not None or any(o["required_m"] is not None for o in s["objects"]) for s in out_spans)
    limit = None
    notes = []
    if judged:
        if least_margin(HOT_LIMIT_C) >= 0:
            limit = HOT_LIMIT_C
        elif least_margin(COLD_C) >= 0:
            lo, hi = COLD_C, HOT_LIMIT_C
            for _ in range(14):
                mid = (lo + hi) / 2
                lo, hi = (mid, hi) if least_margin(mid) >= 0 else (lo, mid)
            limit = lo
        else:
            notes.append("the clearance is not met even with a cold conductor")
    if required_clearance(kv, place) is None:
        notes.append(f"no ground clearance is held for {kv:g} kV: check SANS 10280-1")
    if any(o["required_m"] is None for s in out_spans for o in s["objects"]):
        notes.append("an object without a required clearance is shown but not judged")
    if t_line < t_max:
        notes.append(f"checked at {t_max:g} °C: SANS 10280-1 does not allow a lower temperature for clearances")
    if less >= 0.01:
        notes.append(slack_note(less))
    if m["derived"]:
        notes.append("mass and area are calculated from the strands")
    notes += loads["notes"]
    feeder = (_num(props.get("length_km"), 0) or 0) * 1000
    if feeder > 0 and abs(feeder - length) > 0.02 * length:
        notes.append(f"the feeder length is {feeder:.0f} m, but the conductor along these poles is {length:.0f} m")
    secs = [{"from": s["from"], "to": s["to"], "spans": len(s["geo"]), "c_ref_m": s["c"],
             "ruling_span_m": math.sqrt(sum(L ** 3 for L, _h in s["geo"]) / sum(L for L, _h in s["geo"])),
             "tension_ref_kn": s["h_ref"] / 1000, "tension_hot_kn": hot[i] / 1000, "tension_cold_kn": cold[i] / 1000,
             "tension_cold_pct": cold[i] / 10 / m["uts"] if m["uts"] else None} for i, s in enumerate(sections)]
    for s, extra in zip(secs, loads["sections"]):
        s.update(extra)
    fails = [s for s in out_spans if s["ok"] is False]
    all_ok = not fails and loads["complete"] and all(c["ok"] for c in loads["checks"])
    return {"conductor": cond["name"], "t_ref_c": t_ref, "t_max_c": t_max, "voltage_kv": kv,
            "ok": None if not judged else not fails, "failing_spans": len(fails), "limit_temp_c": limit,
            "route_m": poles[-1]["d"] - poles[0]["d"], "conductor_m": length,
            "all_ok": all_ok, "checks": loads["checks"], "creep_c": loads["creep_c"], "creep_text": loads["creep_text"], "damped": loads["damped"],
            "poles": [{**{k: p[k] for k in ("name", "d", "h", "ground", "level", "strain", "angle")}, **q} for p, q in zip(poles, loads["poles"])],
            "sections": secs, "spans": out_spans, "curve_hot": curve_hot, "curve_ref": curve_ref,
            "clearance_line": [[x, zg + need] for s in spans for p, q, z, g, need, _pl in s["pieces"] if need is not None
                               for x, zg in ((p, z), (q, z + g * (q - p)))],
            "notes": notes}
