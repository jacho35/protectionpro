"""Single-phase distribution boards in the three-phase studies.

A board with ``supply_phase`` R / W / B (an apartment, a cottage, a kiosk's metered unit) is fed by a phase + neutral
cable. The balanced load flow carries every load as a third on each phase, which gives such a cable a third of its
current and a sixth of its voltage drop:

    true drop      = I · 2Z            (out on the phase, back on the neutral), I = S / Vph
    balanced drop  = I/3 · Z

``refer_single_phase`` therefore gives the solver each such cable at 6·Z, and a third of its rating: the drop at the
board (6·Z·I/3 = 2·Z·I), the losses (3·(I/3)²·6R = 2·I²R) and the loading are then the real ones; the current shown is
three times the solver's (``true_amps``). The rest of the network keeps seeing the balanced share, which is right when
the units are spread evenly; the unbalanced load flow, which needs no such step, shows what an uneven spread does.
"""

SINGLE = {"R": "A", "W": "B", "B": "C"}
Z_FACTOR = 6.0
I_FACTOR = 3.0
_NODES = ("bus", "distribution_board")


def supply_phase(comp):
    """'R' / 'W' / 'B' for a single-phase board, else ''."""
    if comp is None or comp.type != "distribution_board":
        return ""
    p = str(comp.props.get("supply_phase") or "").upper()
    return p if p in SINGLE else ""


def single_phase_nodes(project):
    """{node id: phase}: the single-phase boards, and every board / bus fed from one of them."""
    comps = {c.id: c for c in project.components}
    out = {c.id: supply_phase(c) for c in project.components if supply_phase(c)}
    if not out:
        return {}
    adj = {}
    for w in project.wires:
        adj.setdefault(w.fromComponent, []).append((w.fromPort, w.toComponent))
        adj.setdefault(w.toComponent, []).append((w.toPort, w.fromComponent))
    for bid, ph in list(out.items()):
        stack = [n for port, n in adj.get(bid, []) if port != "in"]      # downstream only: never back up the feeder
        seen = {bid}
        while stack:
            nid = stack.pop()
            if nid in seen or nid not in comps:
                continue
            seen.add(nid)
            if comps[nid].type in _NODES:
                out.setdefault(nid, ph)
            stack.extend(n for _, n in adj.get(nid, []) if n not in seen)
    return out


def single_phase_cables(project):
    """{cable id: phase} of every cable that ends on a single-phase node (through switchgear)."""
    nodes = single_phase_nodes(project)
    if not nodes:
        return {}
    comps = {c.id: c for c in project.components}
    adj = {}
    for w in project.wires:
        adj.setdefault(w.fromComponent, []).append(w.toComponent)
        adj.setdefault(w.toComponent, []).append(w.fromComponent)
    out = {}
    for c in project.components:
        if c.type != "cable":
            continue
        seen, stack = {c.id}, list(adj.get(c.id, []))
        while stack:
            nid = stack.pop()
            if nid in seen or nid not in comps:
                continue
            seen.add(nid)
            if nid in nodes:
                # a cable leaving a three-phase board reaches it as well: one single-phase end is enough
                out[c.id] = nodes[nid]
                break
            if comps[nid].type not in _NODES and comps[nid].type not in ("cable", "transformer", "autotransformer"):
                stack.extend(adj.get(nid, []))
    return out


def refer_single_phase(project):
    """(project for the balanced solver, {cable id: phase}). The project itself comes back when it has no such cable."""
    cables = single_phase_cables(project)
    if not cables:
        return project, {}
    out = []
    for c in project.components:
        if c.id not in cables or c.props.get("_single_phase_ref"):
            out.append(c)
            continue
        p = dict(c.props)
        p["r_per_km"] = float(p.get("r_per_km", 0.1) or 0) * Z_FACTOR
        p["x_per_km"] = float(p.get("x_per_km", 0.08) or 0) * Z_FACTOR
        p["rated_amps"] = float(p.get("rated_amps", 400) or 0) / I_FACTOR
        p["_single_phase_ref"] = True
        out.append(c.model_copy(update={"props": p}))
    return project.model_copy(update={"components": out}), cables


def true_amps(results, cables, housing=None):
    """The real phase current on the single-phase cables of a balanced load-flow result, and on cables corrected for
    their own number of housing units (in place)."""
    for b in results.branches:
        k = (I_FACTOR if b.elementId in cables else 1.0) * (housing or {}).get(b.elementId, 1.0)
        if k != 1.0:
            b.i_amps = round(b.i_amps * k, 2)
    return results


FAULT_NOTE = ("Single-phase board: only a phase-to-neutral or phase-to-earth fault can occur here. The largest fault "
              "current is the single-phase one (Ik1).")


def single_phase_fault(bus, sqrt2=2 ** 0.5):
    """A fault result at a single-phase board (in place): no three-phase or phase-to-phase fault; the peak and breaking
    currents are those of Ik1."""
    ik1 = bus.ik1 or 0
    bus.ik3 = bus.ikLL = bus.ikLLG = 0
    bus.ip = round((bus.kappa or 1.02) * sqrt2 * ik1, 3) if ik1 else 0
    bus.ib = ik1
    bus.ib_asymmetric = bus.ith_ka = bus.ik3_motor = bus.ik3_network = None
    bus.topology_warnings = [*(bus.topology_warnings or []), FAULT_NOTE]
    return bus
