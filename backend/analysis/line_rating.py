"""Current rating of a bare overhead conductor from its heat balance [O3].

IEEE 738 steady state: q_c + q_r = q_s + I^2 R(Tc), so

    I = sqrt((q_c + q_r - q_s) / R(Tc))

``rating_basis`` on an overhead feeder:

  * absent / ''  the library rating (75 C conductor, 30 C ambient), scaled to the
                 study ambient with the heat balance at 0.6 m/s and no sun, the
                 conditions that reproduce Eskom 240-152844641 Rate A;
  * ``sans``     SANS 10280-1:2017 8.3 deterministic weather: 40 C, 0.6 m/s, 1000 W/m2;
  * ``calc``     rated for the line's own conditions: ``rating_conductor_c`` (the
                 temperature its clearances allow), ``rating_ambient_c``,
                 ``rating_wind_ms``, ``rating_sun_w_m2``. The study ambient does
                 not change it.

Not modelled: the extra AC resistance of single-layer ACSR at high current.
"""

from __future__ import annotations

import math

from .conductor_temp import alpha_for

LIB_CONDUCTOR_C, LIB_AMBIENT_C, LIB_WIND_MS, LIB_SUN = 75.0, 30.0, 0.6, 0.0
EMISSIVITY = ABSORPTIVITY = 0.8          # weathered conductor


class RatingError(ValueError):
    """Conditions that cannot be rated; the message is for the user."""


def heat_terms(od_mm, tc, ta, wind, sun, altitude_m=0.0):
    """(convection, radiation, solar gain) in W/m, wind across the line."""
    d = od_mm / 1000.0
    tf = (tc + ta) / 2
    mu = 1.458e-6 * (tf + 273) ** 1.5 / (tf + 383.4)
    rho = (1.293 - 1.525e-4 * altitude_m + 6.379e-9 * altitude_m ** 2) / (1 + 0.00367 * tf)
    k = 2.424e-2 + 7.477e-5 * tf - 4.407e-9 * tf ** 2
    dt = max(0.0, tc - ta)
    re = d * rho * wind / mu
    natural = 3.645 * rho ** 0.5 * d ** 0.75 * dt ** 1.25
    low = (1.01 + 1.35 * re ** 0.52) * k * dt if wind > 0 else 0.0
    high = 0.754 * re ** 0.6 * k * dt if wind > 0 else 0.0
    qr = 17.8 * d * EMISSIVITY * (((tc + 273) / 100) ** 4 - ((ta + 273) / 100) ** 4)
    return max(natural, low, high), qr, ABSORPTIVITY * sun * d


def ampacity(od_mm, r_ohm_per_m, tc, ta, wind, sun, altitude_m=0.0) -> float:
    if tc <= ta:
        return 0.0
    qc, qr, qs = heat_terms(od_mm, tc, ta, wind, sun, altitude_m)
    return math.sqrt(max(0.0, qc + qr - qs) / r_ohm_per_m)


def conductor_ampacity(cond, tc, ta, wind, sun, altitude_m=0.0) -> float:
    r = cond["r_per_km"] * (1 + alpha_for(cond["material"]) * (tc - 20)) / 1000
    return ampacity(cond["od_mm"], r, tc, ta, wind, sun, altitude_m)


def _num(v, default):
    try:
        f = float(v)
    except (TypeError, ValueError):
        return default
    return f if math.isfinite(f) else default


def _cond(oid):
    from .overhead_library import STANDARD_OVERHEAD_LINES
    return next((c for c in STANDARD_OVERHEAD_LINES if c["id"] == oid), None)


def is_calc(props) -> bool:
    return (str(props.get("construction", "")).strip().lower() == "overhead"
            and not str(props.get("overhead_type") or "").startswith("abc_")
            and str(props.get("rating_basis") or "") in ("calc", "sans"))


def conditions(props) -> dict:
    if str(props.get("rating_basis") or "") == "sans":      # SANS 10280-1:2017 8.3, deterministic
        return {"tc": _num(props.get("rating_conductor_c"), LIB_CONDUCTOR_C), "ta": 40.0, "wind": 0.6,
                "sun": 1000.0, "altitude_m": 0.0}
    return {"tc": _num(props.get("rating_conductor_c"), LIB_CONDUCTOR_C),
            "ta": _num(props.get("rating_ambient_c"), LIB_AMBIENT_C),
            "wind": max(0.0, _num(props.get("rating_wind_ms"), LIB_WIND_MS)),
            "sun": max(0.0, _num(props.get("rating_sun_w_m2"), LIB_SUN)),
            "altitude_m": min(4000.0, max(0.0, _num(props.get("rating_altitude_m"), 0.0)))}


def line_rating(props) -> dict:
    """Rating of one feeder for its own conditions."""
    cond = _cond(props.get("overhead_type"))
    if cond is not None and cond["material"] == "ABC":
        raise RatingError("Bundled conductor uses its datasheet rating.")
    if cond is None:
        raise RatingError("Choose a conductor: the rating needs its diameter and resistance.")
    c = conditions(props)
    if c["tc"] <= c["ta"]:
        raise RatingError("The conductor temperature must be above the ambient temperature.")
    if c["tc"] > 100:
        raise RatingError("Above 100 °C aluminium anneals: enter 100 °C or less.")
    qc, qr, qs = heat_terms(cond["od_mm"], **{k: c[k] for k in ("tc", "ta", "wind", "sun", "altitude_m")})
    amps = conductor_ampacity(cond, **c)
    return {"conductor": cond["name"], "amps": float(amps), "library_amps": float(cond["rated_amps"]),
            "convection_w_m": float(qc), "radiation_w_m": float(qr), "solar_w_m": float(qs), **c}


def overhead_rating_at(cond_id, rated_amps, props, ambient_c, sqrt_factor) -> tuple[float, str]:
    """(amps, basis text) of a conductor under the line's rating basis at the
    study ambient. ``sqrt_factor`` is the fallback for an unknown conductor."""
    cond = _cond(cond_id)
    if is_calc(props) and cond is not None:
        c = conditions(props)
        sun = f", sun {c['sun']:g} W/m²" if c["sun"] else ", no sun"
        return (conductor_ampacity(cond, **c),
                f"bare conductor: heat balance (IEEE 738) at {c['tc']:g} °C conductor, "
                f"{c['ta']:g} °C ambient, {c['wind']:g} m/s{sun}")
    if cond is None:
        return rated_amps * sqrt_factor, (
            f"bare conductor: rating at 75 °C conductor / 30 °C ambient × √-law ambient "
            f"factor {sqrt_factor:.2f} (approximate: conductor not in the library)")
    ref = conductor_ampacity(cond, LIB_CONDUCTOR_C, LIB_AMBIENT_C, LIB_WIND_MS, LIB_SUN)
    f = conductor_ampacity(cond, LIB_CONDUCTOR_C, ambient_c, LIB_WIND_MS, LIB_SUN) / ref
    return rated_amps * f, (
        f"bare conductor: rating at 75 °C conductor / 30 °C ambient × heat-balance ambient "
        f"factor {f:.2f} (approximate; needs clearances that allow 75 °C)")


# ── In-memory application, restored on dump (schemas.Component serialiser) ──
def apply_to_components(components) -> None:
    for comp in components or []:
        p = getattr(comp, "props", None)
        if getattr(comp, "type", None) != "cable" or not isinstance(p, dict) or not is_calc(p):
            continue
        try:
            amps = line_rating(p)["amps"]
        except RatingError:
            continue
        if "_rated_saved" not in p:
            p["_rated_saved"] = p.get("rated_amps")
        p["rated_amps"] = round(amps, 1)


def restore_saved(props: dict, out: dict) -> None:
    if "_rated_saved" in props:
        out["rated_amps"] = props["_rated_saved"]
        if props["_rated_saved"] is None:
            out.pop("rated_amps", None)
    out.pop("_rated_saved", None)
