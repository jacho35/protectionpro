"""Single-span sag, tension and ground clearance of an overhead line.

Level span, bare conductor, no wind or ice. The stringing condition is a catenary
constant C = H / w at a reference temperature (Eskom 240-75884040 bases its MV
tables on C = 1425 m at 15 C); the tension at any other temperature follows from
the change-of-state equation on the final modulus::

    H2^2 (H2 + K - H1) = A E w^2 L^2 / 24,   K = A E w^2 L^2 / (24 H1^2) + A E b (T2 - T1)

Sag is the exact catenary, C (cosh(L / 2C) - 1).

Slack aluminium: above some temperature the aluminium of a steel-cored conductor
carries nothing, and the steel alone expands and stretches (``Slack``). Without it
the hot sag is overstated, most on short spans.

Clearance is checked at the hottest conductor temperature, because that is what
limits the current rating. Not covered: ruling span of uneven spans, sloping
ground, wind and ice loads, broken conductor, structure strength. This is
a check, not a line design.
"""

from __future__ import annotations

import math

from .line_rating import _cond, _num

G = 9.81

# Eskom 240-152844641 Annex A, by strand construction: final modulus (MPa),
# linear expansion (1/C).
_ELASTIC = {"6/1": (80400, 19.31e-6), "6/7": (80400, 19.31e-6), "30/7": (83400, 18.43e-6),
            "18/1": (66200, 21.5e-6), "45/7": (66600, 21.12e-6), "54/7": (73200, 19.91e-6),
            "7": (61000, 23e-6), "19": (61000, 23e-6)}
# Eskom Annex C: total area (mm2), mass (kg/km, ungreased), UTS (kN)
_MECH = {"acsr_squirrel": (24.48, 85.2, 8.02), "acsr_fox": (42.8, 149, 13.1), "acsr_mink": (73.65, 257, 21.9),
         "acsr_hare": (122.48, 427, 36.0), "acsr_wolf": (194.94, 730, 69.2), "acsr_chickadee": (212.09, 643, 44.9),
         "acsr_panther": (261.54, 970, 90.8), "acsr_bear": (326.12, 1220, 112), "acsr_kingbird": (340.96, 1038, 71.32),
         "acsr_goat": (399.98, 1500, 136), "acsr_tern": (431.6, 1340, 98.7), "acsr_zebra": (484.48, 1630, 133),
         "aaac_acacia": (23.79, 65, 6.69), "aaac_35": (42.18, 115, 11.86), "aaac_pine": (71.65, 196, 20.2),
         "aaac_oak": (118.9, 325, 33.33)}
_STEEL = {"6/1": (1, None), "6/7": (7, 1.57), "30/7": (7, None)}      # wires, diameter (None = as Al)

# Slack aluminium, per construction: the temperature (C) at which the aluminium goes
# slack at zero tension, for a final C of 1425 m at 15 C, and its change per metre of C.
# Calibrated on PLS-CADD results (6/1: four conductors, C 1425 and 1800 m, -5 to 70 C;
# 18/1: one conductor, C 1425 m, 70 C), then moved 4 C to the side of more sag. Best
# fits: -44 and -36 C. A construction that is not listed stays elastic: more sag.
_SLACK_T0 = {"6/1": (-40.0, -0.045), "18/1": (-32.0, 0.0)}
_E_STEEL, _B_STEEL = 190000.0, 11.5e-6
# New conductor: creep as a temperature (C) at C 1425 m, its change per metre of C, and
# initial / final modulus. Same calibration, within about 0.02 m of sag on spans to 150 m.
_CREEP = {"6/1": (16.0, 0.008, 0.70), "18/1": (18.0, 0.0, 0.85), "7": (16.0, 0.0, 0.80), "19": (16.0, 0.0, 0.80)}
_CREEP_OWN = {"acsr_squirrel": (19.0, 0.0133, 0.80)}

# Minimum vertical clearance (m) by nominal voltage: ground in all areas; proclaimed
# and township roads and railways; buildings, structures and vegetation; other power
# and telecommunication lines. SANS 10280-1:2017 (Ed 2.1) Table E.1; up to 1.1 kV
# Table E.2, bare conductor.
CLEARANCES = ((1.1, 4.9, 6.1, 3.0, 0.6), (6.6, 5.5, 6.2, 3.0, 0.7), (11, 5.5, 6.3, 3.0, 0.8), (22, 5.5, 6.4, 3.0, 0.9),
              (33, 5.5, 6.5, 3.0, 1.0), (44, 5.5, 6.6, 3.0, 1.1), (66, 5.7, 6.9, 3.2, 1.4), (88, 5.9, 7.1, 3.4, 1.6),
              (132, 6.3, 7.5, 3.8, 2.0), (220, 7.0, 8.2, 4.5, 2.7), (275, 7.4, 8.6, 4.9, 3.1), (330, 7.8, 9.0, 5.3, 3.5),
              (400, 8.1, 9.3, 5.6, 3.8), (765, 10.4, 11.6, 8.5, 6.1))
# "township" is kept for saved projects: the standard has one ground value for all areas.
PLACES = {"rural": (1, "above ground"), "township": (1, "above ground"),
          "road": (2, "above roads and railways"), "building": (3, "to buildings and vegetation"),
          "line": (4, "to other power and telecommunication lines")}
MIN_CLEARANCE_TEMP_C = 50.0      # SANS 10280-1 9.1.1: design temperature, not less than 50 C
DEFAULT_C, DEFAULT_REF_C = 1425.0, 15.0


class SagError(ValueError):
    """Input that cannot be calculated; the message is for the user."""


def required_clearance(kv: float, place: str) -> float | None:
    """None above 765 kV. A voltage between two rows takes the higher row."""
    row = next((r for r in CLEARANCES if kv <= r[0] * 1.001), None)
    return row[PLACES[place][0]] if row else None


class Slack:
    """Extra shortening (strain) of a conductor whose aluminium has gone slack.

    The aluminium is slack while the tension is below ``k (t - t0)``: the steel's own
    expansion is then too small to keep it stretched."""

    def __init__(self, area, e, beta, wires, slope, t0, c15):
        ea, es = area * e, area / wires * _E_STEEL
        b_al = (ea * beta - es * _B_STEEL) / (ea - es)
        self.k = es * (b_al - _B_STEEL)
        self.t0 = t0 + slope * (min(max(c15, 100.0), 1800.0) - 1425.0)
        self.inv = 1 / es - 1 / ea

    def strain(self, tension, t):
        return max(0.0, self.k * (t - self.t0) - tension) * self.inv


def slack_of(cond, m, c15) -> Slack | None:
    p = _SLACK_T0.get(cond["strands"]) if cond["material"] == "ACSR" else None
    return Slack(m["area"], m["e"], m["beta"], 1 + int(cond["strands"].split("/")[0]), p[1], p[0], c15) if p else None


def creep_of(cond, c15):
    """(creep as a temperature, initial / final modulus) of new conductor, or None."""
    p = _CREEP_OWN.get(cond["id"]) or _CREEP.get(cond["strands"])
    return (max(0.0, p[0] + p[1] * (min(c15, 1800.0) - 1425.0)), p[2]) if p else None


def mechanical(cond) -> dict:
    if cond["material"] == "ABC":
        raise SagError("Sag of bundled conductor is not covered: use the supplier's tables.")
    e, beta = _ELASTIC[cond["strands"]]
    if cond["id"] in _MECH:
        area, mass, uts = _MECH[cond["id"]]
        return {"area": area, "mass": mass, "uts": uts, "e": e, "beta": beta, "derived": False}
    al = cond["size_mm2"] if cond["material"] == "AAAC" else \
        int(cond["strands"].split("/")[0]) * math.pi / 4 * cond["wire_mm"] ** 2
    n, d = _STEEL.get(cond["strands"], (0, None))
    st = n * math.pi / 4 * (d or cond["wire_mm"]) ** 2
    mass = (al * 2.703 + st * 7.78) * 1.02          # lay
    return {"area": al + st, "mass": mass, "uts": None, "e": e, "beta": beta, "derived": True}


def catenary_sag(c: float, span: float) -> float:
    return c * (math.cosh(span / (2 * c)) - 1)


def tension_at(h1, w, span, area, e_mpa, beta, dt, slack=None, t1=DEFAULT_REF_C) -> float:
    """Horizontal tension (N) after a temperature change ``dt`` (C) from ``t1``."""
    ae = area * e_mpa
    if slack is not None and abs(dt) > 1e-12:
        q = (w * span) ** 2 / 24
        target = q / h1 ** 2 - h1 / ae + slack.strain(h1, t1)
        lo, hi = 1e-3, h1 + abs(ae * beta * dt) + (ae * q) ** (1 / 3) + 1
        for _ in range(100):
            mid = (lo + hi) / 2
            if q / mid ** 2 - mid / ae - beta * dt + slack.strain(mid, t1 + dt) > target:
                lo = mid
            else:
                hi = mid
        return (lo + hi) / 2
    load = ae * (w * span) ** 2 / 24
    k = load / h1 ** 2 + ae * beta * dt - h1
    lo, hi = 1e-3, h1 + abs(ae * beta * dt) + load ** (1 / 3) + 1
    for _ in range(200):                             # f is increasing for H > 0 at the root
        mid = (lo + hi) / 2
        if mid * mid * (mid + k) > load:
            hi = mid
        else:
            lo = mid
    return (lo + hi) / 2


def slack_note(less) -> str:
    return (f"the aluminium goes slack before the hottest temperature and the steel carries the load: the hot sag is up to "
            f"{less:.2f} m less than for a conductor that stays fully elastic")


def line_sag(props: dict) -> dict:
    cond = _cond(props.get("overhead_type"))
    if cond is None:
        raise SagError("Choose a conductor: the sag needs its mass and modulus.")
    m = mechanical(cond)
    span = _num(props.get("sag_span_m"), 0)
    if not 5 <= span <= 1000:
        raise SagError("Enter a span between 5 and 1000 m.")
    c_ref = _num(props.get("sag_c_m"), DEFAULT_C) or DEFAULT_C
    if not 100 <= c_ref <= 3000:
        raise SagError("The catenary constant C must be between 100 and 3000 m.")
    t_ref = _num(props.get("sag_ref_c"), DEFAULT_REF_C)
    t_line = _num(props.get("rating_conductor_c"), 75.0) or 75.0
    t_max = max(t_line, MIN_CLEARANCE_TEMP_C)
    if t_line < t_ref:
        raise SagError("The maximum conductor temperature is below the stringing temperature.")
    kv = _num(props.get("voltage_kv"), 11.0) or 11.0
    place = props.get("sag_place") if props.get("sag_place") in PLACES else "rural"
    w = m["mass"] / 1000 * G
    h_ref = c_ref * w

    mech = (w, span, m["area"], m["e"], m["beta"])
    slack = slack_of(cond, m, tension_at(h_ref, *mech, 15.0 - t_ref) / w)

    def sag_at(t):
        h = tension_at(h_ref, *mech, t - t_ref, slack, t_ref)
        return h, catenary_sag(h / w, span)

    h_max, s_max = sag_at(t_max)
    h_cold, s_cold = sag_at(min(-5.0, t_ref))
    out = {
        "conductor": cond["name"], "span_m": span, "c_ref_m": c_ref, "t_ref_c": t_ref, "t_max_c": t_max,
        "tension_ref_kn": h_ref / 1000, "sag_ref_m": catenary_sag(c_ref, span),
        "tension_max_temp_kn": h_max / 1000, "sag_max_temp_m": s_max,
        "tension_cold_kn": h_cold / 1000, "sag_cold_m": s_cold,
        "uts_kn": m["uts"], "tension_ref_pct": (h_ref / 10 / m["uts"]) if m["uts"] else None,
        "tension_cold_pct": (h_cold / 10 / m["uts"]) if m["uts"] else None,
        "place": PLACES[place][1], "required_m": required_clearance(kv, place),
        "clearance_m": None, "clearance_ok": None, "limit_temp_c": None, "notes": [],
    }
    if t_line < t_max:
        out["notes"].append(f"checked at {t_max:g} °C: SANS 10280-1 does not allow a lower temperature for clearances")
    less = catenary_sag(tension_at(h_ref, *mech, t_max - t_ref) / w, span) - s_max
    if less >= 0.01:
        out["notes"].append(slack_note(less))
    if m["derived"]:
        out["notes"].append("mass and area are calculated from the strands; the strength is not known")
    if out["required_m"] is None:
        out["notes"].append(f"no clearance is held for {kv:g} kV: check SANS 10280-1")
    attach = _num(props.get("sag_attach_m"), 0) or 0
    if attach > 0:
        out["clearance_m"] = attach - s_max
        out["average_height_m"] = attach - 2 * s_max / 3
        if out["required_m"] is not None:
            need = out["required_m"]
            out["clearance_ok"] = bool(out["clearance_m"] >= need - 1e-9)
            if attach - sag_at(-5.0)[1] < need:
                out["notes"].append("the clearance is not met even with a cold conductor")
            else:
                lo, hi = -5.0, 100.0
                if attach - sag_at(hi)[1] >= need:
                    lo = hi
                else:
                    for _ in range(60):
                        mid = (lo + hi) / 2
                        lo, hi = (mid, hi) if attach - sag_at(mid)[1] >= need else (lo, mid)
                out["limit_temp_c"] = lo
    return {k: (float(v) if isinstance(v, float) else v) for k, v in out.items()}
