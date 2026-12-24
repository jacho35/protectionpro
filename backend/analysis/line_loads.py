"""Load cases of an overhead line on its profile (stage 2 of ``line_profile``).

Wind across the whole line. A blown conductor hangs in a plane swung through
phi = atan(P d / w); in that plane it is a catenary with the resultant weight
w_e = sqrt(w^2 + (P d)^2), a chord of the same length, and supports whose
"vertical" difference is h cos(phi). The strain section keeps its unstressed
length, so the tension comes from the same change of state as for temperature.

Cases and limits
  wind       1050 Pa at 15 C (ultimate; all factors included)   70 % of UTS
             SANS 10280-1:2017 Table 4, Table 11
  mv         700 Pa on 0.6 of the diameter at -5 C              40 % of UTS
             Eskom 240-75883906 3.1.7.13, 3.1.8.2
  C15        catenary constant at 15 C after creep              1425 m, or 1800 m with dampers
  C5         the same at 5 C, with dampers                      2450 m
             SANS 10280-1:2017 7.3, 7.4
  swing      575 Pa at 50 C: how far the conductor blows out
             SANS 10280-1:2017 9.1.2, 9.2.4

The stringing C is the FINAL (after creep) condition, as the standard defines
everyday tension. New conductor is strung tighter: the creep, expressed as a
temperature, and a softer modulus (``line_sag.creep_of``) move the stringing table
only. ``creep_c`` replaces the creep of the conductor; 0 gives the final values.

Not covered: ice, wind at other angles, terrain factors, insulator swing,
broken conductor, pole, stay and foundation strength.
"""

from __future__ import annotations

import math

from . import line_structures

COLD_C = -5.0
WIND_ULT_PA, WIND_ULT_C, UTS_ULT_PCT = 1050.0, 15.0, 70.0
WIND_MV_PA, WIND_MV_C, UTS_MV_PCT = 700.0 * 0.6, -5.0, 40.0
SWING_PA, SWING_C, CORRIDOR_M = 575.0, 50.0, 3.0
C15_PLAIN, C15_DAMPED, C5_DAMPED = 1425.0, 1800.0, 2450.0
STRINGING_C = tuple(range(0, 45, 5))
# Horizontal clearance, conductor blown out, to buildings and vegetation (Table E.1 column 8)
SIDE_CLEARANCES = ((330, 3.0), (400, 3.2), (765, 5.5))


def swung(spans, w, od_mm, pa):
    """(resultant weight N/m, swing angle, spans in the swung plane)."""
    p = pa * od_mm / 1000.0
    phi = math.atan2(p, w)
    s, c = math.sin(phi), math.cos(phi)
    return math.hypot(w, p), phi, [(math.hypot(L, h * s), h * c) for L, h in spans]


def end_tension(H, w, spans, low_point) -> float:
    """Highest tension at any support of the section (N)."""
    c = H / w
    worst = 0.0
    for L, h in spans:
        x0 = low_point(c, L, h)
        worst = max(worst, math.cosh(x0 / c), math.cosh((L - x0) / c))
    return H * worst


def side_clearance(kv):
    return next((m for top, m in SIDE_CLEARANCES if kv <= top * 1.001), None)


class StructureError(ValueError):
    """A chosen structure that may not be used; the message is for the user."""


def load_cases(*, sections, spans, poles, cond, mech, w, ae, t_ref, t_max, kv, prof, num, low_point, solve, new_tension, creep_of) -> dict:
    """``solve(section, dt, w2, spans2)`` -> horizontal tension (N) of a section
    at ``dt`` above stringing with resultant weight w2 on spans2."""
    beta_dt = lambda t: t - t_ref
    uts = mech["uts"] * 1000 if mech["uts"] else None
    damped = bool(prof.get("damped"))
    typed = num(prof.get("creep_c"), None)
    typed = None if typed is None else min(60.0, max(0.0, typed))

    def stringing(s):
        own = creep_of(s)
        creep = typed if typed is not None else own[0] if own else 0.0
        soft = own[1] if own else 1.0
        return creep, [{"t": t, "tension_kn": (new_tension(s, t, creep, soft) if creep > 0 else solve(s, beta_dt(t), w, s["geo"])) / 1000}
                       for t in STRINGING_C]
    limits = prof.get("limits") if isinstance(prof.get("limits"), dict) else {}
    checks, notes, secs = [], [], []
    picks, missing = {}, False

    def choose(pick, klass, who):
        nonlocal missing
        if not pick:
            return None
        if line_structures.table() is None:
            missing = True
            return None
        q = line_structures.resolve(cond["id"], pick, klass, kv)
        if q is None:
            raise StructureError(f"The structure chosen for {who} ({str(pick).replace('|', ', ')[:60]}) may not be used there with "
                                 f"{cond['name']} at {kv:g} kV. Choose another structure or pole.")
        return q

    def klass_of(i):
        return ("str" if poles[i]["strain"] else "int") if 0 < i < len(poles) - 1 else "end"

    for klass, word in line_structures.KINDS.items():
        picks[klass] = choose(limits.get(klass + "_pick"), klass, f"the {word} poles")
    # a pole's own structure, else the one of its class
    chosen = [choose(p["pick"], klass_of(i), f"pole {p['name']}") or picks[klass_of(i)] for i, p in enumerate(poles)]
    named = [bool(p["pick"] or limits.get(klass_of(i) + "_pick")) for i, p in enumerate(poles)]

    def add(name, where, value, limit, unit, source):
        checks.append({"name": name, "where": where, "value": float(value), "limit": float(limit), "unit": unit,
                       "source": source, "ok": bool(value <= limit * (1 + 1e-9))})

    for s in sections:
        geo, where = s["geo"], f"{s['from']} to {s['to']}"
        we, _phi, g1 = swung(geo, w, cond["od_mm"], WIND_ULT_PA)
        t_ult = end_tension(solve(s, beta_dt(WIND_ULT_C), we, g1), we, g1, low_point)
        we2, _phi, g2 = swung(geo, w, cond["od_mm"], WIND_MV_PA)
        t_mv = end_tension(solve(s, beta_dt(WIND_MV_C), we2, g2), we2, g2, low_point)
        c15, c5 = (solve(s, beta_dt(t), w, geo) / w for t in (15.0, 5.0))
        if uts:
            add("Tension, ultimate wind", where, 100 * t_ult / uts, UTS_ULT_PCT, "% of strength",
                "1050 Pa at 15 °C, SANS 10280-1")
            if kv <= 33 * 1.001:
                add("Tension, cold with wind", where, 100 * t_mv / uts, UTS_MV_PCT, "% of strength",
                    "700 Pa on 0.6 of the diameter at −5 °C, Eskom 240-75883906")
        add("Vibration limit C at 15 °C", where, c15, C15_DAMPED if damped else C15_PLAIN, "m",
            ("with" if damped else "without") + " dampers, SANS 10280-1")
        if damped:
            add("Vibration limit C at 5 °C", where, c5, C5_DAMPED, "m", "with dampers, SANS 10280-1")
        creep, table = stringing(s)
        secs.append({"tension_wind_kn": t_ult / 1000, "tension_mv_kn": t_mv / 1000, "c15_m": c15,
                     "creep_c": creep, "stringing": table})
    used = sorted({round(s["creep_c"], 1) for s in secs})
    span = f"{used[0]:g} °C" if len(used) == 1 else f"{used[0]:g} to {used[-1]:g} °C"
    if used[-1] <= 0:
        creep_text = ("The stringing table gives the final values, after creep. " + ("No creep allowance is held for this conductor: enter one." if typed is None else "No creep allowance is included.")
                      + " New conductor must be strung tighter.")
    else:
        creep_text = (f"The stringing table is for new conductor, with a creep allowance of {span} "
                      + ("for this conductor type." if typed is None else "that you entered."))
    if not uts:
        notes.append("the conductor strength is not known, so its tension limits are not checked")

    # Swing, per span
    blow = []
    for i, s in enumerate(spans):
        sec = sections[s["sec"]]
        we, phi, g = swung(sec["geo"], w, cond["od_mm"], SWING_PA)
        H = solve(sec, beta_dt(SWING_C), we, g)
        L, h = math.hypot(s["L"], s["h"] * math.sin(phi)), s["h"] * math.cos(phi)
        c = H / we
        x0 = low_point(c, L, h)
        x = x0 + c * math.asinh(h / L)
        sag = h * x / L - c * (math.cosh((x - x0) / c) - math.cosh(x0 / c))
        blow.append({"swing_deg": math.degrees(phi), "blowout_m": sag * math.sin(phi)})
    side = side_clearance(kv)
    if blow and max(b["blowout_m"] for b in blow) > CORRIDOR_M:
        notes.append(f"the conductor blows out up to {max(b['blowout_m'] for b in blow):.1f} m, beyond the 3 m each side that the "
                     "ground profile covers: check the ground to the side"
                     + (f", and keep {side:g} m from the blown-out conductor to buildings and trees" if side else ""))

    # Wind and weight spans, uplift
    states = {"hot": [solve(s, beta_dt(t_max), w, s["geo"]) for s in sections],
              "cold": [solve(s, beta_dt(min(COLD_C, t_ref)), w, s["geo"]) for s in sections]}

    def reach(s, H):
        """Low point measured from each support, positive into the span."""
        x0 = low_point(H / w, s["L"], s["h"])
        return x0, s["L"] - x0

    def typed(i, what):
        """A typed limit. End poles without any of their own use the typed ones of the strain poles
        (never a strain STRUCTURE: that is not made to take the pull of one side only)."""
        k = klass_of(i)
        if k == "end" and not any(num(limits.get(q), 0) for q in ("end_wind", "end_weight")):
            k = "str"
        return num(limits.get(f"{k}_{what}"), 0) or 0

    for i, s in enumerate(spans):
        ends = [q for q in chosen[i:i + 2] if q]
        if ends:
            low = min(ends, key=lambda q: q["span"])
            add("Span for conductor spacing", f"{s['a']['name']} to {s['b']['name']}", s["L"], low["span"], "m", f"{low['id']}, {low['source']}")
    c_max = [q["c_max"] for q in chosen if q and q["c_max"]]
    if c_max and max(q["c15_m"] for q in secs) > min(c_max) * 1.001:
        notes.append(f"the structure limits hold for a C of {min(c_max):g} m at 15 °C or less: this line is strung tighter, so they do not apply")
    if missing:
        notes.append("the structure table is not on this server, so the chosen structures are not checked")
    out_poles, lifted, bare, pulled, over, worked = [], [], [], [], [], set()
    for i, p in enumerate(poles):
        left, right = (spans[i - 1] if i else None), (spans[i] if i < len(spans) else None)
        wind = ((left["L"] if left else 0) + (right["L"] if right else 0)) / 2
        ws = {k: (reach(left, hs[left["sec"]])[1] if left else 0) + (reach(right, hs[right["sec"]])[0] if right else 0)
              for k, hs in states.items()}
        # each side of a strain pole is held by its own insulator set
        sides = [(reach(left, states["cold"][left["sec"]])[1] if left else None),
                 (reach(right, states["cold"][right["sec"]])[0] if right else None)]
        up = min(x for x in sides if x is not None) < 0 if p["strain"] else ws["cold"] < 0
        q, klass = chosen[i], klass_of(i)
        if q:
            l_wind, l_weight, src = q["wind"], q["weight"], f"{q['id']}, {q['length']:g} m, {q['tip']:g} mm, {q['source']}"
            if q["top"]:
                add("Attachment height", f"pole {p['name']}", p["h"], q["top"], "m", f"{q['length']:g} m pole less its planting depth")
            if q["angle"] and klass != "end":
                a0, a1 = q["angle"]
                # tables step from 0 to 1 degree: a structure for a straight line is taken up to 1 degree
                add("Line angle", f"pole {p['name']}", p["angle"], max(a1, 1.0), "°",
                    f"{q['id']} is made for " + ("a straight line" if a1 < 1 else f"{a0:g} to {a1:g}°" if a0 < a1 else f"{a1:g}°"))
                if p["angle"] < a0 - 1:
                    over.append(p["name"])
            elif p["angle"] and klass != "end":
                pulled.append(p["name"])
            if q["calculated"]:
                worked.add(q["id"])
            if l_wind is None:                # strength not known: the typed limits, or not checked
                l_wind, l_weight, src = typed(i, "wind"), typed(i, "weight"), "limit entered for the structure"
                if not (l_wind and l_weight):
                    bare.append(p["name"])
        else:
            l_wind, l_weight = (0, 0) if named[i] else (typed(i, "wind"), typed(i, "weight"))
            src = "limit entered for the structure"
            if not named[i] and not (l_wind and l_weight):
                bare.append(p["name"])
            if p["angle"] and klass != "end":
                pulled.append(p["name"])
        most = max(ws.values())
        if l_wind > 0:
            add("Wind span", f"pole {p['name']}", wind, l_wind, "m", src)
        if l_weight > 0:
            add("Weight span", f"pole {p['name']}", most, l_weight, "m", src)
        # A strain pole is the normal cure for uplift, so there it is a note, not a failure.
        if p["strain"]:
            if up:
                lifted.append(p["name"])
        else:
            checks.append({"name": "Uplift, cold", "where": f"pole {p['name']}", "value": float(ws["cold"]), "limit": 0.0, "unit": "m",
                           "source": f"weight span at {min(COLD_C, t_ref):g} °C must not be negative", "ok": not up})
        out_poles.append({"wind_span_m": wind, "weight_hot_m": ws["hot"], "weight_cold_m": ws["cold"], "uplift": bool(up),
                          "wind_limit_m": l_wind or None, "weight_limit_m": l_weight or None,
                          "structure": f"{q['id']}, {q['length']:g} m, {q['tip']:g} mm" if q else None})
    def which(names):
        return f"pole{'s' if len(names) > 1 else ''} {', '.join(names[:8])}{' and others' if len(names) > 8 else ''}"

    if lifted:
        notes.append(f"the conductor pulls up on strain {which(lifted)} in the cold: check the strain assembly, jumpers and stays")
    if len(bare) == len(poles):
        notes.append("no wind and weight span limits are entered, so the poles are not checked for strength")
    elif bare:
        notes.append(f"{which(bare)}: no structure or no complete limits, so not fully checked for strength")
    if worked:
        notes.append(f"the wind and weight span limits of {', '.join(sorted(worked))} are calculated, not values from the standard: have them confirmed before construction")
    if pulled:
        notes.append(f"{which(pulled)}: the line angle pulls sideways on the pole. That is only covered if your limits allow for it")
    if over:
        notes.append(f"{which(over)}: the structure is made for a larger line angle: check that the stays suit")
    return {"checks": checks, "sections": secs, "poles": out_poles, "spans": blow, "creep_c": used[-1], "creep_text": creep_text, "damped": damped,
            "complete": not missing, "notes": notes}
