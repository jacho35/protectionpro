"""Line capacitance in the studies [O5].

Every line used to be a pure series R + jX. This module supplies the shunt part:

  * load flow, unbalanced load flow, harmonics and the frequency scan: a nominal
    pi, half of each line's susceptance at each of its end buses;
  * fault study: the capacitive earth-fault current of an unearthed network,
    I_CE = 3 w C0 c U / sqrt(3), which the series model reported as zero.

Where C comes from: the pole-top geometry of an overhead line
(``line_geometry``, in-memory ``_c1_nf_km`` / ``_c0_nf_km``), or a value entered
on any feeder (``c1_nf_per_km`` / ``c0_nf_per_km``; for screened cable C0 = C1).
A line with neither adds nothing, and the unearthed-network note says how many
such lines there are, because leaving them out reads low.

The nominal pi is within 0.1 % of the exact line to about 250 km at 50 Hz. IEC 60909-0
2.3.1 neglects positive-sequence line capacitance in fault currents, so the fault
impedances are untouched.
"""

from __future__ import annotations

import math

from .network_parts import _is_transparent_and_closed

_NODES = ("bus", "distribution_board")


def _num(v):
    try:
        f = float(v)
    except (TypeError, ValueError):
        return 0.0
    return f if math.isfinite(f) and f > 0 else 0.0


def capacitance_nf(comp) -> tuple[float, float]:
    """(C1, C0) of the whole feeder in nF, parallel circuits included."""
    p = comp.props
    if str(p.get("system", "ac")).lower() == "dc":
        return 0.0, 0.0
    entered1, entered0 = _num(p.get("c1_nf_per_km")), _num(p.get("c0_nf_per_km"))
    c1 = entered1 or _num(p.get("_c1_nf_km"))
    c0 = entered0 or _num(p.get("_c0_nf_km"))
    if entered1 and not entered0 and str(p.get("construction", "")).lower() != "overhead":
        c0 = entered1                       # individually screened cores
    k = _num(p.get("length_km", 1)) * max(1, int(_num(p.get("num_parallel", 1)) or 1))
    return c1 * k, c0 * k


def _ids(adjacency, cid):
    return [a[0] if isinstance(a, (tuple, list)) else a for a in adjacency.get(cid, [])]


def _end_buses(cid, components, adjacency) -> list:
    """The bus at each end reached without crossing a transformer or open device."""
    ends = []
    for first in _ids(adjacency, cid):
        seen, stack, hit = {cid}, [first], None
        while stack and hit is None:
            nid = stack.pop()
            if nid in seen:
                continue
            seen.add(nid)
            c = components.get(nid)
            if c is None:
                continue
            if c.type in _NODES:
                hit = nid
            elif c.type == "cable" or _is_transparent_and_closed(c):
                stack.extend(_ids(adjacency, nid))
        if hit is not None and hit not in ends:
            ends.append(hit)
    return ends


def line_shunts(components: dict, adjacency: dict, base_mva: float, freq_hz: float) -> dict:
    """{bus_id: (b1_pu, b0_pu)}: line susceptance at fundamental frequency, on
    the study base at the bus's own nominal voltage."""
    w = 2 * math.pi * float(freq_hz or 50)
    out: dict = {}
    for c in components.values():
        if c.type != "cable":
            continue
        c1, c0 = capacitance_nf(c)
        if c1 <= 0 and c0 <= 0:
            continue
        ends = _end_buses(c.id, components, adjacency)
        for bid in ends:
            kv = _num(components[bid].props.get("voltage_kv", 0.4 if components[bid].type != "bus" else 11))
            s = w * 1e-9 * kv * kv / base_mva / len(ends)
            b1, b0 = out.get(bid, (0.0, 0.0))
            out[bid] = (b1 + c1 * s, b0 + c0 * s)
    return out


def capacitive_earth_fault(bus_id: str, components: dict, adjacency: dict,
                           freq_hz: float, c_factor: float) -> dict:
    """Capacitive current of an earth fault at ``bus_id`` in the galvanically
    connected network: {"ice_a", "lines", "missing"}."""
    seen, stack, lines, missing, total = set(), [bus_id], 0, 0, 0.0
    while stack:
        nid = stack.pop()
        if nid in seen:
            continue
        seen.add(nid)
        c = components.get(nid)
        if c is None:
            continue
        if c.type == "cable":
            c0 = capacitance_nf(c)[1]
            if c0 > 0:
                lines += 1
                total += c0
            elif not nid.startswith("__"):
                missing += 1
        elif c.type not in _NODES and not _is_transparent_and_closed(c):
            continue
        stack.extend(_ids(adjacency, nid))
    kv = _num(components[bus_id].props.get("voltage_kv", 11))
    ice = 3 * 2 * math.pi * float(freq_hz or 50) * total * 1e-9 * c_factor * kv * 1000 / math.sqrt(3)
    return {"ice_a": float(ice), "lines": lines, "missing": missing}


def charging_note(components: dict, adjacency: dict, freq_hz: float) -> str | None:
    """Total line charging at nominal voltage, for the study notes."""
    w, q, n = 2 * math.pi * float(freq_hz or 50), 0.0, 0
    for c in components.values():
        if c.type != "cable":
            continue
        c1, _c0 = capacitance_nf(c)
        ends = _end_buses(c.id, components, adjacency) if c1 > 0 else []
        if ends:
            kv = _num(components[ends[0]].props.get("voltage_kv", 11))
            q += w * c1 * 1e-9 * kv * kv
            n += 1
    if q < 0.01:
        return None
    return (f"Line charging of {n} line{'s' if n != 1 else ''} included: {q:.3g} Mvar at nominal "
            "voltage, half at each end.")
