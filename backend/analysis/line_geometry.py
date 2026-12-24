"""Overhead line constants from pole-top geometry.

One calculation, fed four ways (``line_method`` on an overhead feeder):

  * ``preset``  a structure from STRUCTURES (``line_structure``; ``auto`` picks a
                typical one for the voltage and says so in the results);
  * ``custom``  conductor positions typed by the user (``line_conductors``);
  * ``gmd``     phase GMD and average height only: no earth wire, no unbalance;
  * absent/''   the impedances as entered (library or utility data).

Series impedance, Carson's earth return in the form of IEC 60909-3 eq. (33)-(36)::

    z_ii = R_i + pi^2 f 1e-4 + j 4 pi f 1e-4 ln(De / GMR_i)     ohm/km
    z_ij =       pi^2 f 1e-4 + j 4 pi f 1e-4 ln(De / D_ij)
    De   = 658.87 sqrt(rho / f)                                   m

Earth wires are eliminated by Kron reduction (earthed at every structure). The
sequence values are those of the transposed line: Z1 = Zs - Zm, Z0 = Zs + 2 Zm.
Shunt capacitance comes from Maxwell's potential coefficients with images.

The result replaces r/x/r0/x0 in memory only, when a ProjectData is built. The
saved project keeps what the user entered (schemas.Component serialiser).
"""

from __future__ import annotations

import math

import numpy as np

EPS0_F_PER_KM = 8.8541878e-9
DEFAULT_RHO = 100.0

# Effective GMR / overall radius of single-layer ACSR. The steel core of a 6/1
# conductor is magnetised by the one layer spiralling round it, so its internal
# reactance is far above that of its aluminium strands alone (which would give
# 0.77). Back-calculated from the 1 ft inductive reactance a manufacturer
# publishes for 6/1 ACSR at 75 C (Swan 0.27, Sparrow 0.28, Raven 0.30,
# Quail 0.31, Penguin 0.31, Pigeon 0.32). Lower current gives up to about 0.37,
# which would lower X by 0.013 ohm/km.
SINGLE_LAYER_ACSR = 0.30

# Aluminium layers: (strands per layer), innermost first; steel strands inside.
_LAYERS = {"30/7": ((12, 18), 7), "45/7": ((9, 15, 21), 7), "54/7": ((12, 18, 24), 7),
           "18/1": ((6, 12), 1), "7": ((1, 6), 0), "19": ((1, 6, 12), 0),
           "37": ((1, 6, 12, 18), 0)}


def conductor_gmr_m(strands: str, wire_mm: float, od_mm: float) -> float:
    """GMR (m) of a stranded conductor, current shared equally by its Al strands."""
    r_out = od_mm / 2000.0
    if strands in ("6/1", "6/7"):
        return SINGLE_LAYER_ACSR * r_out
    if strands not in _LAYERS:
        return 0.7788 * r_out
    layers, _core = _LAYERS[strands]
    w = wire_mm / 1000.0
    # layers sit outside-in from the overall diameter, one wire diameter apart
    pts = []
    for k, n in enumerate(reversed(layers)):
        rad = r_out - w / 2 - k * w
        if n == 1:
            rad = 0.0
        pts += [(rad * math.cos(2 * math.pi * i / n), rad * math.sin(2 * math.pi * i / n))
                for i in range(n)]
    total = 0.0
    for i, p in enumerate(pts):
        for j, q in enumerate(pts):
            total += math.log(w / 2 * math.exp(-0.25)) if i == j else math.log(math.dist(p, q))
    return math.exp(total / len(pts) ** 2)


# Positions in m: x from the pole, y = average height above ground.
# ``source`` is shown to the user; ``not_for`` are conductors a drawing excludes.
STRUCTURES = {
    "mv_delta_2500": {
        "name": "MV delta, 2.5 m crossarm, 600 mm spacing", "max_kv": 36,
        "phases": [(-0.6, 9.0), (0.6, 9.0), (0.0, 9.6)], "earth": [],
        "source": "Eskom D-DT-1743 / 1747 spacing", "assumed": False,
        "not_for": ("acsr_mink", "acsr_hare")},
    "mv_delta_1300": {
        "name": "MV delta, 1.3 m steel crossarm", "max_kv": 24,
        "phases": [(-0.4, 9.0), (0.4, 9.0), (0.0, 9.45)], "earth": [],
        "source": "Eskom D-DT-1734 spacing (not for 33 kV)", "assumed": False},
    "mv_vertical_800": {
        "name": "MV vertical, 800 mm spacing", "max_kv": 36,
        "phases": [(0.0, 8.2), (0.0, 9.0), (0.0, 9.8)], "earth": [],
        "source": "Eskom D-DT-1711 / 1713 spacing", "assumed": False},
    "lv_vertical_300": {
        "name": "LV open wire, vertical, 300 mm spacing, neutral below", "max_kv": 1.0,
        "phases": [(0.0, 7.3), (0.0, 7.0), (0.0, 6.7)], "earth": [(0.0, 6.4)],
        "earth_type": "phase", "source": "typical layout, not from a drawing", "assumed": True},
    "hv66_flat": {
        "name": "66 kV flat, 2.5 m spacing", "max_kv": 100,
        "phases": [(-2.5, 11.0), (0.0, 11.0), (2.5, 11.0)], "earth": [],
        "source": "typical layout, not from a drawing", "assumed": True},
    "hv132_delta_ew": {
        "name": "132 kV staggered, 4 m spacing, one earth wire", "max_kv": 170,
        "phases": [(-3.0, 13.0), (3.0, 15.0), (-3.0, 17.0)], "earth": [(0.0, 22.0)],
        "earth_type": "steel_7_3.35", "source": "typical layout, not from a drawing", "assumed": True},
}

# Earth wires: DC resistance at 20 C (ohm/km), overall diameter (mm), GMR/radius.
# Typical values; the user can enter R and diameter from the datasheet.
EARTH_WIRES = {
    "steel_7_3.35": {"name": "Steel 7/3.35", "r_per_km": 3.2, "od_mm": 10.05, "gmr_ratio": 0.1},
    "opgw_typical": {"name": "OPGW, typical 14 mm", "r_per_km": 0.5, "od_mm": 14.0, "gmr_ratio": 0.75},
}

METHODS = ("preset", "custom", "gmd")


class GeometryError(ValueError):
    """The geometry entered cannot be calculated; the message is for the user."""


def _num(v, default=None):
    try:
        f = float(v)
    except (TypeError, ValueError):
        return default
    return f if math.isfinite(f) else default


def method_of(props: dict) -> str:
    if str(props.get("construction", "")).strip().lower() != "overhead":
        return ""
    if str(props.get("overhead_type") or "").startswith("abc_"):
        return ""                 # the bundle is its own geometry
    m = str(props.get("line_method") or "").strip().lower()
    return m if m in METHODS else ""


def auto_structure(kv: float) -> str:
    kv = kv or 11.0
    if kv <= 1.0:
        return "lv_vertical_300"
    if kv <= 36:
        return "mv_delta_2500"
    return "hv66_flat" if kv <= 100 else "hv132_delta_ew"


def parse_conductors(text) -> dict:
    """``"A -0.6 9; B 0.6 9; C 0 9.6; E 0 12"`` -> positions. A2/B2/C2 = second
    circuit, E (or N) = earth wire / multiple-earthed neutral, repeatable."""
    out = {"phases": {}, "circuit2": {}, "earth": []}
    for part in str(text or "").replace("\n", ";").split(";"):
        t = part.replace(",", " ").split()
        if not t:
            continue
        x, y = (_num(t[1]), _num(t[2])) if len(t) == 3 else (None, None)
        key = t[0].upper()
        if x is None or y is None:
            raise GeometryError(f"Conductor '{part.strip()}': give a letter, x and height in metres.")
        if y <= 0:
            raise GeometryError(f"Conductor {key}: the height must be above ground.")
        if key in ("A", "B", "C"):
            out["phases"][key] = (x, y)
        elif key in ("A2", "B2", "C2"):
            out["circuit2"][key[0]] = (x, y)
        elif key[0] in "EN":
            out["earth"].append((x, y))
        else:
            raise GeometryError(f"Conductor '{key}': use A, B, C, A2, B2, C2 or E.")
    if len(out["phases"]) != 3:
        raise GeometryError("Give the positions of all three phase conductors A, B and C.")
    if out["circuit2"] and len(out["circuit2"]) != 3:
        raise GeometryError("Give all three conductors of the second circuit (A2, B2, C2).")
    out["phases"] = [out["phases"][k] for k in "ABC"]
    out["circuit2"] = [out["circuit2"][k] for k in "ABC"] if out["circuit2"] else []
    return out


def series_matrix(pos, gmr, r, rho=DEFAULT_RHO, freq=50.0) -> np.ndarray:
    """Primitive series impedance matrix (ohm/km) with earth return."""
    n = len(pos)
    de = 658.87 * math.sqrt(rho / freq)
    re = math.pi ** 2 * freq * 1e-4
    k = 4 * math.pi * freq * 1e-4
    z = np.zeros((n, n), dtype=complex)
    for i in range(n):
        for j in range(n):
            d = gmr[i] if i == j else math.dist(pos[i], pos[j])
            z[i, j] = complex((r[i] if i == j else 0.0) + re, k * math.log(de / d))
    return z


def kron(m: np.ndarray, keep: int) -> np.ndarray:
    if len(m) == keep:
        return m
    return m[:keep, :keep] - m[:keep, keep:] @ np.linalg.solve(m[keep:, keep:], m[keep:, :keep])


def capacitance_matrix(pos, radius) -> np.ndarray:
    """Phase capacitance matrix (F/km) for all conductors, earth wires included."""
    n = len(pos)
    p = np.zeros((n, n))
    for i in range(n):
        for j in range(n):
            if i == j:
                p[i, j] = math.log(2 * pos[i][1] / radius[i])
            else:
                img = math.hypot(pos[i][0] - pos[j][0], pos[i][1] + pos[j][1])
                p[i, j] = math.log(img / math.dist(pos[i], pos[j]))
    return np.linalg.inv(p / (2 * math.pi * EPS0_F_PER_KM))


def _seq(m: np.ndarray) -> tuple:
    """(self, mutual) averages of a 3x3 block -> transposed (zero, positive)."""
    s = np.trace(m) / 3
    mu = (m.sum() - np.trace(m)) / 6
    return s + 2 * mu, s - mu


def gmd(points) -> float:
    a, b, c = points
    return (math.dist(a, b) * math.dist(b, c) * math.dist(a, c)) ** (1 / 3)


def _conductor(props):
    from .overhead_library import STANDARD_OVERHEAD_LINES
    oid = props.get("overhead_type")
    return next((c for c in STANDARD_OVERHEAD_LINES if c["id"] == oid), None)


def _earth_wire(props, kind, cond):
    kind = str(props.get("line_ew_type") or kind or "steel_7_3.35")
    if kind == "phase":
        ew = {"name": "same as phase", "r_per_km": cond["r_per_km"], "od_mm": cond["od_mm"],
              "gmr": conductor_gmr_m(cond["strands"], cond["wire_mm"], cond["od_mm"])}
    else:
        base = EARTH_WIRES.get(kind, EARTH_WIRES["steel_7_3.35"])
        ew = dict(base, gmr=base["gmr_ratio"] * base["od_mm"] / 2000)
    r, od = _num(props.get("line_ew_r_per_km"), 0) or 0, _num(props.get("line_ew_od_mm"), 0) or 0
    if od > 0:
        ew["gmr"] *= od / ew["od_mm"]
        ew["od_mm"] = od
    if r > 0:
        ew["r_per_km"] = r
    return ew


def line_constants(props: dict, freq_hz: float = 50.0) -> dict | None:
    """Constants of ONE circuit per km at 20 C, or None when the line uses its
    entered impedances. Raises GeometryError for unusable input."""
    method = method_of(props)
    if not method:
        return None
    cond = _conductor(props)
    if cond is None:
        raise GeometryError("Choose a conductor: the geometry calculation needs its "
                            "diameter and resistance.")
    freq = float(freq_hz or 50)
    rho = _num(props.get("soil_resistivity_ohm_m"), DEFAULT_RHO) or DEFAULT_RHO
    if rho <= 0:
        rho = DEFAULT_RHO
    r20 = cond["r_per_km"]
    gmr_c = conductor_gmr_m(cond["strands"], cond["wire_mm"], cond["od_mm"])
    rad = cond["od_mm"] / 2000
    kv = _num(props.get("voltage_kv"), 11.0) or 11.0
    notes, assumed = [], False
    ew_kind = None

    if method == "gmd":
        d = _num(props.get("line_gmd_m"), 0) or 0
        h = _num(props.get("line_height_m"), 0) or 9.0
        if d <= 2 * rad:
            raise GeometryError("Enter the phase spacing (GMD) in metres.")
        # an equilateral arrangement has this GMD exactly
        s = math.sqrt(3) / 2 * d
        phases, c2, earth = [(-d / 2, h - s / 3), (d / 2, h - s / 3), (0.0, h + 2 * s / 3)], [], []
        if h - s / 3 <= 0:
            raise GeometryError("The average height is too small for this spacing.")
        label = f"GMD {d:g} m, average height {h:g} m, no earth wire"
    elif method == "custom":
        g = parse_conductors(props.get("line_conductors"))
        phases, c2, earth = g["phases"], g["circuit2"], g["earth"]
        label = "entered conductor positions"
    else:
        sid = str(props.get("line_structure") or "auto")
        auto = sid not in STRUCTURES
        if auto:
            sid = auto_structure(kv)
        st = STRUCTURES[sid]
        phases, c2, earth = st["phases"], [], st["earth"]
        ew_kind = st.get("earth_type")
        label = f"{st['name']} ({st['source']})"
        assumed = auto or st["assumed"]
        if auto:
            notes.append(f"no structure chosen: a typical one for {kv:g} kV is assumed")
        if kv > st["max_kv"]:
            notes.append(f"the structure is for up to {st['max_kv']:g} kV")
        if props.get("overhead_type") in st.get("not_for", ()):
            notes.append(f"the drawing excludes {cond['name']}")

    ew = _earth_wire(props, ew_kind, cond) if earth else None
    pos = [tuple(map(float, p)) for p in list(phases) + list(c2) + list(earth)]
    for i in range(len(pos)):
        for j in range(i):
            if math.dist(pos[i], pos[j]) <= rad + (ew["od_mm"] / 2000 if ew else rad):
                raise GeometryError("Two conductors are at the same position.")
    nph = 3 + len(c2)
    ne = len(earth)
    z = kron(series_matrix(pos, [gmr_c] * nph + ([ew["gmr"]] * ne if ew else []),
                           [r20] * nph + ([ew["r_per_km"]] * ne if ew else []), rho, freq), nph)
    cap = capacitance_matrix(pos, [rad] * nph + ([ew["od_mm"] / 2000] * ne if ew else []))
    z0, z1 = _seq(z[:3, :3])
    c0, c1 = _seq(cap[:3, :3])
    out = {}
    if c2:
        z0b, z1b = _seq(z[3:, 3:])
        c0b, c1b = _seq(cap[3:, 3:])
        z0, z1, c0, c1 = (z0 + z0b) / 2, (z1 + z1b) / 2, (c0 + c0b) / 2, (c1 + c1b) / 2
        c0 += cap[:3, 3:].sum() / 3        # both circuits at the same V0
        z0m = z[:3, 3:].sum() / 3
        out["z0m_per_km"] = [float(z0m.real), float(z0m.imag)]
        out["circuit_gmd_m"] = float(math.prod(math.dist(p, q) for p in phases for q in c2) ** (1 / 9))
    a = complex(-0.5, math.sqrt(3) / 2)
    inv = np.array([[1, 1, 1], [1, a, a * a], [1, a * a, a]]) / 3
    fwd = np.array([[1, 1, 1], [1, a * a, a], [1, a, a * a]])
    zs = inv @ z[:3, :3] @ fwd
    out.update({
        "method": method, "label": label, "assumed": bool(assumed), "notes": notes,
        "conductor": cond["name"], "freq_hz": freq, "soil_resistivity_ohm_m": float(rho),
        "gmd_m": float(gmd(phases)), "gmr_mm": float(gmr_c * 1000),
        "earth_wire": (f"{ne} x {ew['name']}" if ew else ""),
        "r_per_km": float(z1.real), "x_per_km": float(z1.imag),
        "r0_per_km": float(z0.real), "x0_per_km": float(z0.imag),
        "c1_nf_per_km": float(c1 * 1e9), "c0_nf_per_km": float(c0 * 1e9),
        "unbalance_pct": float(abs(zs[2, 1]) / abs(zs[1, 1]) * 100),
        "single_layer_acsr": cond["strands"] in ("6/1", "6/7"),
        "positions": {"phases": [list(p) for p in phases], "circuit2": [list(p) for p in c2],
                      "earth": [list(p) for p in earth]},
    })
    return out


# ── In-memory application to a project ───────────────────────────────────
_KEYS = ("r_per_km", "x_per_km", "r0_per_km", "x0_per_km", "circuit_spacing_m")
IN_MEMORY_KEYS = ("_geom_saved", "_geom_sig", "_geom_error", "_z0m_per_km",
                  "_c1_nf_km", "_c0_nf_km", "_geom_label", "_geom_assumed")
_INPUTS = ("construction", "line_method", "line_structure", "line_conductors", "line_gmd_m",
           "line_height_m", "line_ew_type", "line_ew_r_per_km", "line_ew_od_mm",
           "overhead_type", "voltage_kv", "soil_resistivity_ohm_m", "num_parallel")
MV_POLE_CIRCUIT_SPACING_M = 2.2     # two 11/22 kV circuits on one pole


def apply_to_props(props: dict, freq_hz: float = 50.0) -> bool:
    """Replace one line's impedances with its geometry's. Idempotent; the entered
    values are kept in ``_geom_saved`` and restored by the serialiser."""
    if not isinstance(props, dict) or not method_of(props):
        return False
    sig = repr([props.get(k) for k in _INPUTS] + [freq_hz])
    if props.get("_geom_sig") == sig:
        return False
    if "_geom_saved" not in props:
        # the 20 C value, when the temperature correction already ran
        saved = {k: props.get(k) for k in _KEYS if k in props}
        for k, b in (("r_per_km", "_r20_per_km"), ("r0_per_km", "_r0_20_per_km")):
            if props.get(b) is not None:
                saved[k] = props[b]
        props["_geom_saved"] = saved
    try:
        c = line_constants(props, freq_hz)
    except GeometryError as e:
        props["_geom_error"] = str(e)
        props.update(props["_geom_saved"])
        for k in ("_z0m_per_km", "_c1_nf_km", "_c0_nf_km"):
            props.pop(k, None)
        props["_geom_sig"] = sig
        return False
    props.pop("_geom_error", None)
    for k in ("r_per_km", "x_per_km", "r0_per_km", "x0_per_km"):
        props[k] = c[k]
    props["_c1_nf_km"], props["_c0_nf_km"] = c["c1_nf_per_km"], c["c0_nf_per_km"]
    props["_geom_label"] = c["label"] + (f"; {'; '.join(c['notes'])}" if c["notes"] else "")
    props["_geom_assumed"] = c["assumed"]
    props.pop("_z0m_per_km", None)
    if "z0m_per_km" in c:
        props["_z0m_per_km"] = c["z0m_per_km"]
        props["circuit_spacing_m"] = c["circuit_gmd_m"]
    elif (_num(props.get("circuit_spacing_m"), 8.0) == 8.0
          and (_num(props.get("voltage_kv"), 11) or 11) <= 36):
        # [O8] 8 m is a tower figure; two circuits on an MV pole are ~2.2 m apart
        props["circuit_spacing_m"] = MV_POLE_CIRCUIT_SPACING_M
    # the temperature correction must start again from the new 20 C values
    for k in ("_r20_per_km", "_r0_20_per_km", "_r_temp_applied_c"):
        props.pop(k, None)
    props["_geom_sig"] = sig
    return True


def apply_to_components(components, freq_hz: float = 50.0) -> int:
    n = 0
    for comp in components or []:
        if getattr(comp, "type", None) == "cable" and apply_to_props(comp.props, freq_hz):
            n += 1
    return n


def restore_saved(props: dict, out: dict) -> None:
    """Serialiser half: put the entered values back into a dumped prop dict."""
    saved = props.get("_geom_saved")
    if saved is not None:
        for k in _KEYS:
            if k in saved:
                out[k] = saved[k]
            else:
                out.pop(k, None)
    for k in IN_MEMORY_KEYS:
        out.pop(k, None)


def disclosure(components) -> list[tuple[str, str, str, bool]]:
    """(id, name, message, needs_attention) for every overhead line."""
    out = []
    for c in components or []:
        if getattr(c, "type", None) != "cable" \
                or str(c.props.get("construction", "")).strip().lower() != "overhead":
            continue
        p, name = c.props, str(c.props.get("name") or c.id)
        rho = _num(p.get("soil_resistivity_ohm_m"), DEFAULT_RHO)
        if str(p.get("overhead_type") or "").startswith("abc_"):
            kv = _num(p.get("voltage_kv"), 0) or 0
            out.append((c.id, name, f"'{name}': aerial bundled conductor, datasheet impedance; the "
                        "earth-fault return is taken wholly in the neutral core."
                        + (f" It is rated 0.6/1 kV but runs at {kv:g} kV." if kv > 1.0 else ""), kv > 1.0))
        elif p.get("_geom_error"):
            out.append((c.id, name, f"'{name}': the line geometry could not be used, so the "
                        f"entered impedances are. {p['_geom_error']}", True))
        elif method_of(p):
            out.append((c.id, name, f"'{name}': impedance from geometry, {p.get('_geom_label', '')}; "
                        f"soil {rho:g} Ω·m.", bool(p.get("_geom_assumed"))))
        else:
            out.append((c.id, name, f"'{name}': impedances as entered, not calculated from the "
                        "pole-top geometry. Library values assume a 1.2 to 1.7 m spacing and no "
                        "earth wire, so earth-fault current usually reads high. Set Line "
                        "Impedance to a structure to calculate them.", False))
    return out
