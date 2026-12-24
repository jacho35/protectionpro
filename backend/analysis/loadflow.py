"""Load Flow Analysis — Newton-Raphson and Gauss-Seidel solvers.

Solves the power flow equations for bus voltages and branch flows
using per-unit system on a common MVA base.
"""

import math
import numpy as np
from ..models.schemas import (
    ProjectData, LoadFlowResults, LoadFlowBus, LoadFlowBranch, LoadFlowWarning,
    DispatchEntry,
)


MAX_ITERATIONS = 100
# The solver builds dense n x n complex matrices; refuse sizes that would exhaust memory.
MAX_DENSE_BUSES = 3000
TOLERANCE = 1e-6
# Newton-Raphson power-mismatch target (pu on the study base). TOLERANCE is
# absolute on that base — 100 W at 100 MVA, enough to leave ~3e-5 pu at a weak
# LV bus — so NR, which converges quadratically, takes the one extra
# iteration to 1e-9. It still accepts TOLERANCE once the mismatch stops
# halving (round-off floor, e.g. a 1e6 pu bus link).
NR_TOLERANCE = 1e-9
# [EE-11] Gauss-Seidel final power-mismatch acceptance (pu on the study base).
# GS converges geometrically, so the per-sweep ΔV under-states the true error
# by 1/(1−ρ); a converged verdict additionally requires the power balance.
GS_MISMATCH_TOLERANCE = 1e-5

# On a *converged* solve, an energized bus below this per-unit voltage is not a
# credible operating point — normal networks run ~0.9–1.1 p.u., and even a badly
# sagging weak feeder stays well above this. A converged solution this low is
# almost always the low-voltage/collapse root (the lower P-V branch) or an
# infeasible operating point that Newton-Raphson happened to settle into, and
# must not be presented as a valid answer. Set conservatively low to avoid
# flagging legitimately weak-but-operable buses.
V_IMPLAUSIBLE_PU = 0.5

# [P4] Below this, a converged energized bus is merely advisory-worthy (not
# flagged as the low-voltage/collapse root outright): normal operation is
# ~0.9-1.1 p.u., and a bus that converges lower — while still above
# V_IMPLAUSIBLE_PU — is usually a genuinely weak feeder or heavy loading, but
# with leading-pf/compensated loads a true low-voltage root can sit above the
# 0.5 floor too. The canvas LOW badge already flags this visually; this adds
# the same signal to the warnings list so it isn't canvas-only.
V_ADVISORY_PU = 0.9
# Its over-voltage twin: a converged energized bus above this (a capacitor
# bank on a lightly loaded feeder, a high source setpoint or tap) is outside
# the ~0.9-1.1 p.u. operating range and gets the same warnings-list entry.
V_HIGH_ADVISORY_PU = 1.1

# Newton-Raphson Jacobian condition-number ceiling. A well-posed power-flow
# Jacobian is well-conditioned (cond ~ 1e1–1e4); it blows up towards ∞ only when
# the system is structurally singular (a subnetwork with no voltage reference)
# or sitting on the voltage-collapse boundary (the P-V nose). Past this ceiling
# the linear solve is numerical garbage, so we stop and report a singular
# Jacobian rather than stepping on a meaningless dx or letting np.linalg.solve
# raise an unhandled LinAlgError. Set far above any well-posed network.
JACOBIAN_COND_LIMIT = 1e12

# Components that are "transparent" — zero impedance pass-through
from .network_parts import TRANSPARENT_TYPES, _is_transparent_and_closed  # noqa: E402

# [P4] A PV-bus regulating unit (generator / voltage-mode storage inverter)
# that clamps to its reactive limit and then reverts, repeatedly, is hunting
# around an operating point exactly at its own Q boundary — each clamp/revert
# re-seeds NR from a different bus type/injection, and enough cycles can turn
# an otherwise-solvable case non-convergent. After this many flips (clamp OR
# revert) a single unit is latched at its current clamped state for the rest
# of the solve rather than left to keep hunting — a small conservatism (the
# unit may in reality be able to briefly regulate again) traded for a stable,
# reportable answer instead of a spurious "did not converge".
CLAMP_FLIP_LATCH = 4


def _prop_float(props, key, default):
    """Numeric prop, falling back to *default* only when the prop is missing,
    blank or unparsable — NOT when it is 0. The `props.get(k, d) or d` idiom
    turns a meaningful 0 into the default: a battery at 0 % state of charge
    read as full, a tap limit of 0 % (no buck) read as −10 %, a STATCOM with
    Q_min = 0 (capacitive-only) read as −50 MVAr."""
    v = props.get(key)
    if v is None or v == "":
        return float(default)
    try:
        return float(v)
    except (TypeError, ValueError):
        return float(default)


def _build_bus_groups(buses, adjacency, components, bus_idx):
    """Build bus groups: each bus and all transparent elements reachable from it.
    Returns bus_of dict mapping component_id -> bus_id for all group members."""
    bus_of = {}
    for bus in buses:
        stack = [bus.id]
        while stack:
            nid = stack.pop()
            if nid in bus_of:
                continue
            bus_of[nid] = bus.id
            for neighbor in adjacency.get(nid, []):
                if neighbor in bus_of:
                    continue
                # Don't cross into another bus
                if neighbor in bus_idx and neighbor != bus.id:
                    continue
                comp = components.get(neighbor)
                if comp and _is_transparent_and_closed(comp):
                    stack.append(neighbor)
    return bus_of


def _find_bus_paths(comp_id, adjacency, components, bus_of):
    """BFS from a branch element through transparent elements AND other branch elements
    to find connected buses. Returns list of (bus_id, path_of_branch_components).
    Stops at bus boundaries — does not walk past a bus."""
    visited = {comp_id}
    start_comp = components.get(comp_id)
    start_path = [start_comp] if start_comp and start_comp.type in ("cable", "transformer", "autotransformer") else []

    queue = [(nid, list(start_path)) for nid in adjacency.get(comp_id, [])]
    found = []

    while queue:
        nid, path = queue.pop(0)
        if nid in visited:
            continue
        visited.add(nid)

        # Check if this node is in a bus group
        if nid in bus_of:
            found.append((bus_of[nid], path))
            continue  # Don't walk past a bus

        comp = components.get(nid)
        if not comp:
            continue

        if _is_transparent_and_closed(comp):
            for neighbor in adjacency.get(nid, []):
                if neighbor not in visited:
                    queue.append((neighbor, list(path)))
        elif comp.type in ("cable", "transformer", "autotransformer"):
            new_path = path + [comp]
            for neighbor in adjacency.get(nid, []):
                if neighbor not in visited:
                    queue.append((neighbor, new_path))
        # else: blocked (open CB or unknown component type)

    return found


def _bus_via_port(comp_id, port_id, adjacency_ports, adjacency, components, bus_of):
    """Return the bus-group id reachable from a specific port of a component,
    walking through transparent closed devices. None if no bus is found.

    Used to orient a standalone cable branch by its drawn ports so the reported
    from→to direction is deterministic (rather than depending on graph-walk
    order), matching the frontend's port-based direction display."""
    visited = {comp_id}
    queue = list(adjacency_ports.get((comp_id, port_id), []))
    while queue:
        nid = queue.pop(0)
        if nid in visited:
            continue
        visited.add(nid)
        if nid in bus_of:
            return bus_of[nid]
        comp = components.get(nid)
        if not comp:
            continue
        if _is_transparent_and_closed(comp):
            for neighbor in adjacency.get(nid, []):
                if neighbor not in visited:
                    queue.append(neighbor)
    return None


def _find_components_at_bus(bus_id, adjacency, components):
    """Find non-transparent components connected to a bus through transparent elements."""
    visited = {bus_id}
    queue = list(adjacency.get(bus_id, []))
    found = []
    while queue:
        nid = queue.pop(0)
        if nid in visited:
            continue
        visited.add(nid)
        comp = components.get(nid)
        if not comp:
            continue
        if _is_transparent_and_closed(comp):
            for neighbor_id in adjacency.get(nid, []):
                if neighbor_id not in visited:
                    queue.append(neighbor_id)
        else:
            found.append(comp)
    return found


# ── Implicit terminal buses ──────────────────────────────────────────
# A load (motor, static load, capacitor bank) wired to the network only
# through a series element (cable/transformer) has no busbar at its own
# terminal. The solver gathers loads by walking out from each bus through
# TRANSPARENT devices only, so such a load is never attached to any bus and
# silently vanishes from the solve — and the cable feeding it, reaching just
# one bus, is dropped as a branch too. Drawing a bus between the load and its
# cable fixes it, so we synthesise exactly that node here, transparently.
#
# A SOURCE in the same position fails differently but just as silently. It is
# still found (_source_connection_bus walks straight through cables and
# transformers, so it anchors its island and dispatches normally), but the
# element between it and the bus reaches only ONE bus, so the chain builder
# drops it: no Y-bus stamp, no voltage drop, no branch flow, no loading check.
# The source ends up modelled as if bolted directly onto the far bus. The same
# synthesised terminal node fixes that, so source types are included below.
SYNTHETIC_BUS_PREFIX = "__term__"
LOAD_TERMINAL_TYPES = {"motor_induction", "motor_synchronous",
                       "static_load", "capacitor_bank", "vfd", "svc"}
SOURCE_TERMINAL_TYPES = {"utility", "generator", "solar_pv",
                         "wind_turbine", "battery"}
TERMINAL_BUS_TYPES = LOAD_TERMINAL_TYPES | SOURCE_TERMINAL_TYPES


def is_synthetic_bus(bus_id):
    """True if bus_id is an auto-inserted load-terminal node."""
    return bool(bus_id) and bus_id.startswith(SYNTHETIC_BUS_PREFIX)


def _load_reaches_bus(load_id, adjacency, components):
    """True if a bus is reachable from a load or source through transparent
    devices only."""
    visited = {load_id}
    stack = list(adjacency.get(load_id, []))
    while stack:
        nid = stack.pop()
        if nid in visited:
            continue
        visited.add(nid)
        comp = components.get(nid)
        if not comp:
            continue
        if comp.type in ("bus", "distribution_board"):
            return True
        if _is_transparent_and_closed(comp):
            for nb in adjacency.get(nid, []):
                if nb not in visited:
                    stack.append(nb)
    return False


def _reaches_series_element(comp_id, adjacency, components):
    """True if a cable/transformer is reachable through closed transparent
    devices only — i.e. this element genuinely hangs off a series branch.

    Distinguishes "needs a terminal bus" from "switched out". A source behind
    an OPEN CB also reaches no bus, but giving it a terminal node would turn
    it into its own live one-bus island instead of leaving it offline.
    """
    visited = {comp_id}
    stack = list(adjacency.get(comp_id, []))
    while stack:
        nid = stack.pop()
        if nid in visited:
            continue
        visited.add(nid)
        comp = components.get(nid)
        if not comp:
            continue
        if comp.type in ("cable", "transformer", "autotransformer"):
            return True
        if _is_transparent_and_closed(comp):
            for nb in adjacency.get(nid, []):
                if nb not in visited:
                    stack.append(nb)
    return False


# [CR-F11] Two-port terminal elements and the port that faces the supply.
TWO_PORT_TERMINALS = {"vfd": "in"}


def _terminal_zone_kv(term, wires, components, only_port=None):
    """[CR-F13] Nominal voltage of the node a dangling terminal sits on: a
    bus or board reached through cables and closed transparent devices, else
    the winding of the transformer it reaches, else None."""
    adj = {}
    for w in wires:
        adj.setdefault(w.fromComponent, []).append((w.toComponent, w.toPort, w.fromPort))
        adj.setdefault(w.toComponent, []).append((w.fromComponent, w.fromPort, w.toPort))
    start = [(nb, nport) for nb, nport, own in adj.get(term.id, [])
             if only_port is None or own == only_port]
    seen, xf_kv = {term.id}, None
    queue = list(start)
    while queue:
        nid, port = queue.pop(0)
        if nid in seen:
            continue
        seen.add(nid)
        c = components.get(nid)
        if not c:
            continue
        if c.type in ("bus", "distribution_board"):
            v = c.props.get("voltage_kv")
            try:
                if v and float(v) > 0:
                    return float(v)
            except (TypeError, ValueError):
                pass
            continue
        if c.type in ("transformer", "autotransformer"):
            if xf_kv is None:
                step_up = c.props.get("winding_config") == "step_up"
                hv_port = "secondary" if step_up else "primary"
                key = "voltage_hv_kv" if port == hv_port else "voltage_lv_kv"
                if c.type == "autotransformer" and port == "tertiary":
                    key = "voltage_tv_kv"
                try:
                    xf_kv = float(c.props.get(key) or 0) or None
                except (TypeError, ValueError):
                    xf_kv = None
            continue
        if c.type == "cable" or _is_transparent_and_closed(c):
            queue.extend((nb, nport) for nb, nport, _own in adj.get(nid, []))
    return xf_kv


def insert_implicit_load_buses(project: ProjectData) -> ProjectData:
    """Return a copy of *project* with a synthetic terminal bus inserted at
    every dangling load OR source — one wired to the rest of the network only
    through a series cable/transformer, with no busbar of its own.

    Idempotent: a load or source that already reaches a bus (directly or
    through a CB/switch) is left untouched, so well-modelled projects and
    repeated calls are unchanged. Synthetic buses carry an id prefix (see
    SYNTHETIC_BUS_PREFIX) so callers can strip them from user-facing output.

    Without the source case, a `generator ── cable ── bus` drawing loses the
    cable entirely from the solve (see the block comment above): the generator
    is modelled as if it sat on the far bus, with no feeder voltage drop and
    no loading check on the cable.
    """
    import json
    components = {c.id: c for c in project.components}
    adjacency = {}
    for w in project.wires:
        adjacency.setdefault(w.fromComponent, []).append(w.toComponent)
        adjacency.setdefault(w.toComponent, []).append(w.fromComponent)

    # [CR-F11] A drive is a two-port: only its SUPPLY port is a load
    # terminal. Its output side (the motor) keeps its own wiring, so the
    # converter stays between the network and the motor.
    supply_nbrs = {}
    for w in project.wires:
        for cid, port, other in ((w.fromComponent, w.fromPort, w.toComponent),
                                 (w.toComponent, w.toPort, w.fromComponent)):
            comp = components.get(cid)
            if comp is not None and comp.type in TWO_PORT_TERMINALS \
                    and port == TWO_PORT_TERMINALS[comp.type]:
                supply_nbrs.setdefault(cid, []).append(other)

    dangling = []
    for c in project.components:
        if c.type not in TERMINAL_BUS_TYPES:
            continue
        if str(c.props.get("system", "ac")).lower() == "dc":
            continue  # DC loads/sources belong to the DC solver
        if not adjacency.get(c.id):
            continue  # truly isolated — nothing to attach
        if c.type in TWO_PORT_TERMINALS:
            if not supply_nbrs.get(c.id):
                continue
            if _load_reaches_bus(c.id, {**adjacency, c.id: supply_nbrs[c.id]}, components):
                continue
        elif _load_reaches_bus(c.id, adjacency, components):
            continue  # already has a terminal bus
        if (c.type in SOURCE_TERMINAL_TYPES
                and not _reaches_series_element(c.id, adjacency, components)):
            # Switched out (open CB) rather than needing a terminal node —
            # leave it offline instead of promoting it to its own island.
            # Loads are deliberately not guarded this way: their existing
            # behaviour is pinned and a dead load island is harmless.
            continue
        dangling.append(c)

    if not dangling:
        return project

    data = json.loads(project.model_dump_json())
    wires = data["wires"]
    for term in dangling:
        syn_id = f"{SYNTHETIC_BUS_PREFIX}{term.id}"
        only_port = TWO_PORT_TERMINALS.get(term.type)
        # [CR-F13] Terminal voltage base: the nominal voltage of the network
        # the element hangs on (a bus reached along cables, else the facing
        # transformer winding), not the element's nameplate — a 380 V motor
        # on a 400 V cable is on a 400 V node.
        v_kv = _terminal_zone_kv(term, project.wires, components, only_port) \
            or term.props.get("voltage_kv")
        # Rewire: the element hangs off the new bus, and everything it used to
        # touch now hangs off the new bus instead (elem → syn → cable → …).
        term_port = only_port or "in"
        for w in wires:
            if only_port and not ((w["fromComponent"] == term.id and w.get("fromPort") == only_port)
                                  or (w["toComponent"] == term.id and w.get("toPort") == only_port)):
                continue
            if w["fromComponent"] == term.id:
                term_port = w.get("fromPort", "in")
                w["fromComponent"], w["fromPort"] = syn_id, "at_0"
            elif w["toComponent"] == term.id:
                term_port = w.get("toPort", "in")
                w["toComponent"], w["toPort"] = syn_id, "at_0"
        wires.append({
            "id": f"{SYNTHETIC_BUS_PREFIX}w_{term.id}",
            "fromComponent": term.id, "fromPort": term_port,
            "toComponent": syn_id, "toPort": "at_0",
        })
        data["components"].append({
            "id": syn_id, "type": "bus", "x": term.x, "y": term.y, "rotation": 0,
            "props": {
                "name": f"{term.props.get('name', term.id)} terminal",
                "voltage_kv": float(v_kv or 0.4),
                "bus_type": "PQ", "system": "ac",
                "synthetic": True,
            },
        })

    return ProjectData(**data)


# ── Junction (tee) buses ─────────────────────────────────────────────
# A cable tee-off drawn without a busbar — A ─ c1 ─┬─ c2 ─ B
#                                                 └─ c3 ─ C
# has no node at the tee for the chain builder to stop at: walking from c1
# reaches B and C through c2/c3, so c1 lands in BOTH chains, is stamped twice
# as two parallel copies, carries half its real current and shows up as two
# rows. The same happens to a cable joint with a load hanging off it. The
# electrical fix is the node the drawing omits, so a junction bus is inserted
# wherever three or more elements meet at one port node with no bus there.
# Unlike the terminal buses above it stays in the results (named for its
# branches): the tee voltage is a real, useful figure, and the canvas simply
# has no component to draw it on.
JUNCTION_BUS_PREFIX = "__tee__"
SERIES_TYPES = ("cable", "transformer", "autotransformer")


def insert_junction_buses(project: ProjectData) -> ProjectData:
    """Return a copy of *project* with a junction bus at every port node where
    three or more elements meet, at least two of them series elements
    (cable/transformer), with no bus or board among them.

    Port nodes are built from the wires' (component, port) endpoints, so two
    wires landing on the same port of one element share a node. A switching
    device (CB/switch/fuse/…) may be one of the members — a tee made through
    a breaker (c1 → CB → {c2, c3}) gets its junction on the breaker's far
    side, so the breaker still sits between c1 and the junction and an OPEN
    breaker still isolates c1. The device must be a proper two-port here,
    though: one also wired on another port. A device whose every wire lands
    on this one port (an API payload reusing a generic port name for both
    sides) is ambiguous, and the node is left alone rather than risk
    bridging an open breaker. Idempotent: after insertion the node contains
    a bus and is skipped.
    """
    import json
    components = {c.id: c for c in project.components}
    parent = {}

    def find(k):
        parent.setdefault(k, k)
        while parent[k] != k:
            parent[k] = parent[parent[k]]
            k = parent[k]
        return k

    for w in project.wires:
        a, b = find((w.fromComponent, w.fromPort)), find((w.toComponent, w.toPort))
        if a != b:
            parent[a] = b
    nodes = {}
    for key in list(parent):
        nodes.setdefault(find(key), []).append(key)
    ports_used = {}
    for w in project.wires:
        ports_used.setdefault(w.fromComponent, set()).add(w.fromPort)
        ports_used.setdefault(w.toComponent, set()).add(w.toPort)

    junctions = []   # (endpoints, member components)
    for endpoints in nodes.values():
        members = [components[cid] for cid, _p in endpoints if cid in components]
        if len(members) < 3:
            continue
        if any(m.type in ("bus", "distribution_board", "changeover") for m in members):
            continue
        node_ports = {}
        for cid, port in endpoints:
            node_ports.setdefault(cid, set()).add(port)
        if any((m.type in TRANSPARENT_TYPES or m.type in ("cb", "switch"))
               and not (ports_used.get(m.id, set()) - node_ports.get(m.id, set()))
               for m in members):
            continue   # a switching device wired on this port only — ambiguous
        if str(members[0].props.get("system", "ac")).lower() == "dc":
            continue
        n_series = sum(1 for m in members if m.type in SERIES_TYPES)
        # [CR-F12] also a node where one series element feeds two or more
        # loads/sources with no bus: each would otherwise get its own terminal
        # bus and reach the other through the cable.
        n_terms = sum(1 for m in members if m.type in TERMINAL_BUS_TYPES)
        if n_series < 2 and not (n_series >= 1 and n_terms >= 2):
            continue
        junctions.append((endpoints, members))
    if not junctions:
        return project

    adjacency = {}
    for w in project.wires:
        adjacency.setdefault(w.fromComponent, []).append(w.toComponent)
        adjacency.setdefault(w.toComponent, []).append(w.fromComponent)

    def _zone_kv(members):
        # Nominal voltage of the node: a bus reached along cables only (same
        # zone), else a cable's own rating, else LV.
        seen = {m.id for m in members}
        queue = [m.id for m in members if m.type == "cable"]
        while queue:
            nid = queue.pop(0)
            for nb in adjacency.get(nid, []):
                if nb in seen:
                    continue
                seen.add(nb)
                c = components.get(nb)
                if not c:
                    continue
                if c.type in ("bus", "distribution_board"):
                    return float(c.props.get("voltage_kv", 0) or 0) or None
                if c.type == "cable" or _is_transparent_and_closed(c):
                    queue.append(nb)
        for m in members:
            if m.type == "cable" and m.props.get("voltage_kv"):
                return float(m.props["voltage_kv"])
        return None

    data = json.loads(project.model_dump_json())
    for n, (endpoints, members) in enumerate(junctions):
        ep = set(endpoints)
        jid = f"{JUNCTION_BUS_PREFIX}{members[0].id}_{n}"
        data["wires"] = [w for w in data["wires"]
                         if not ((w["fromComponent"], w["fromPort"]) in ep
                                 and (w["toComponent"], w["toPort"]) in ep)]
        for k, (cid, port) in enumerate(sorted(ep)):
            data["wires"].append({
                "id": f"{jid}_w{k}", "fromComponent": cid, "fromPort": port,
                "toComponent": jid, "toPort": f"at_{k}"})
        first = members[0]
        names = ", ".join(sorted(str(m.props.get("name", m.id)) for m in members))
        data["components"].append({
            "id": jid, "type": "bus", "x": first.x, "y": first.y, "rotation": 0,
            "props": {"name": f"Junction ({names})",
                      "voltage_kv": _zone_kv(members) or 0.4,
                      "bus_type": "PQ", "system": "ac", "synthetic": True},
        })
    return ProjectData(**data)


# ── Transformer HV port (voltage-tie orientation) ───────────────────────
# The chain walkers decide which winding faces which bus by voltage
# nearness. On a unit with the same voltage both sides (an 11/11 kV
# regulating transformer, a 400/400 V isolation unit, a 3-winding unit's
# 1:1 HV leg) that is a tie, and the tap landed on whichever side the walk
# happened to enter from — the order the wires were drawn. Each two-winding
# unit therefore carries, in the engine's working copy, the ids met on its
# HV port (through closed switchgear and bus couplers): `_hv_side`. The
# walkers consult it only on a tie, so a unit wired the other way round
# but with distinct voltages is still oriented by voltage, as before.
HV_SIDE_PROP = "_hv_side"


def _hv_port(comp):
    """Port id of a transformer's HV winding: primary, unless a two-winding
    unit is configured step-up (fault.py uses the same rule)."""
    if comp.type == "transformer" and comp.props.get("winding_config") == "step_up":
        return "secondary"
    return "primary"


def tag_transformer_hv_ports(project: ProjectData) -> ProjectData:
    """Return a copy of *project* with `_hv_side` (the ids reached from the HV
    port through closed transparent devices and buses) on every two-winding
    transformer / autotransformer. Idempotent."""
    import json
    xfmrs = [c for c in project.components
             if c.type in ("transformer", "autotransformer")
             and HV_SIDE_PROP not in c.props
             and int(c.props.get("windings", 2) or 2) != 3]
    if not xfmrs:
        return project
    components = {c.id: c for c in project.components}
    adjacency, port_adj = {}, {}
    for w in project.wires:
        adjacency.setdefault(w.fromComponent, []).append(w.toComponent)
        adjacency.setdefault(w.toComponent, []).append(w.fromComponent)
        port_adj.setdefault((w.fromComponent, w.fromPort), []).append(w.toComponent)
        port_adj.setdefault((w.toComponent, w.toPort), []).append(w.fromComponent)
    sides = {}
    for x in xfmrs:
        seen, found = {x.id}, set()
        queue = list(port_adj.get((x.id, _hv_port(x)), []))
        while queue:
            nid = queue.pop(0)
            if nid in seen:
                continue
            seen.add(nid)
            found.add(nid)
            c = components.get(nid)
            if c and (_is_transparent_and_closed(c)
                      or c.type in ("bus", "distribution_board")):
                queue.extend(nb for nb in adjacency.get(nid, []) if nb not in seen)
        sides[x.id] = sorted(found)
    data = json.loads(project.model_dump_json())
    for c in data["components"]:
        if c["id"] in sides:
            c["props"][HV_SIDE_PROP] = sides[c["id"]]
    return ProjectData(**data)


def _faces_hv(elem, v, near_id=None, far_id=None):
    """True if the winding of *elem* facing a zone at *v* kV is its HV winding.
    Voltage nearness decides; on a tie (equal winding voltages) the drawn HV
    port does, via `_hv_side` and the ids on either side of the element."""
    v_hv = elem.props.get("voltage_hv_kv", 33)
    v_lv = elem.props.get("voltage_lv_kv", 11)
    d_hv, d_lv = abs(v - v_hv), abs(v - v_lv)
    if abs(d_hv - d_lv) <= 1e-9 * max(1.0, abs(v_hv), abs(v_lv)):
        side = elem.props.get(HV_SIDE_PROP)
        if side:
            if near_id is not None and near_id in side:
                return True
            if far_id is not None and far_id in side:
                return False
    return d_hv <= d_lv


def _chain_neighbours(ordered, bus_a_id, bus_b_id):
    """(prev_id, next_id) for each position of an electrically ordered chain
    bus_a → bus_b."""
    ids = [bus_a_id] + [e.id for e in ordered] + [bus_b_id]
    return [(ids[m], ids[m + 2]) for m in range(len(ordered))]


# ── Three-winding autotransformer expansion ─────────────────────────────


THREE_WINDING_STAR_PREFIX = "__at3w__"


def _neighbor_on_port(comp_id, port, wires):
    """Return (neighbor_component_id, neighbor_port) wired to comp_id's port."""
    for w in wires:
        if w.get("fromComponent") == comp_id and w.get("fromPort") == port:
            return w.get("toComponent"), w.get("toPort")
        if w.get("toComponent") == comp_id and w.get("toPort") == port:
            return w.get("fromComponent"), w.get("fromPort")
    return None, None


def _star_impedances_pct(z_hl, z_ht, z_lt):
    """Star (T) equivalent leg impedances from the three measured pair
    short-circuit impedances (all % on the same base). Standard three-winding
    transformer decomposition — a leg may be negative, which is physical."""
    z_h = 0.5 * (z_hl + z_ht - z_lt)
    z_l = 0.5 * (z_hl + z_lt - z_ht)
    z_t = 0.5 * (z_ht + z_lt - z_hl)
    return z_h, z_l, z_t


def _expand_three_winding(project: ProjectData) -> ProjectData:
    """Replace each fully-wired 3-winding autotransformer with an internal star
    node and three equivalent two-winding transformer legs, so the standard
    load-flow branch machinery (which already models two-winding transformers)
    handles it unchanged.

    Idempotent: after expansion no ``windings == 3`` autotransformer remains, so
    a second call is a no-op. A 3-winding unit whose tertiary port is unwired is
    left alone (it then behaves as an ordinary HV–LV branch)."""
    import json

    targets = []
    for c in project.components:
        if c.type != "autotransformer":
            continue
        if int(c.props.get("windings", 2) or 2) != 3:
            continue
        targets.append(c)
    if not targets:
        return project

    data = json.loads(project.model_dump_json())
    wires = data["wires"]
    comps = data["components"]

    for at in targets:
        prim = _neighbor_on_port(at.id, "primary", wires)
        sec = _neighbor_on_port(at.id, "secondary", wires)
        ter = _neighbor_on_port(at.id, "tertiary", wires)
        if not (prim[0] and sec[0] and ter[0]):
            continue  # tertiary (or another port) not wired — treat as 2-winding

        p = at.props
        rated = p.get("rated_mva", 20)
        xr = p.get("x_r_ratio", 30)
        v_hv = p.get("voltage_hv_kv", 132)
        v_lv = p.get("voltage_lv_kv", 66)
        v_tv = p.get("voltage_tv_kv", 11)
        z_h, z_l, z_t = _star_impedances_pct(
            float(p.get("z_percent", 8) or 0),
            float(p.get("z_ht_percent", 26) or 0),
            float(p.get("z_lt_percent", 16) or 0))
        tap = float(p.get("tap_percent", 0) or 0)
        star_id = f"{THREE_WINDING_STAR_PREFIX}{at.id}"

        # Remove the original autotransformer and its port wires.
        comps[:] = [c for c in comps if c["id"] != at.id]
        wires[:] = [w for w in wires
                    if w.get("fromComponent") != at.id and w.get("toComponent") != at.id]

        # Internal star node (voltage base = HV side; the pu leg impedances
        # already carry each winding's turns ratio).
        comps.append({
            "id": star_id, "type": "bus", "x": at.x, "y": at.y, "rotation": 0,
            "props": {"name": f"{p.get('name', at.id)} star", "voltage_kv": float(v_hv),
                      "bus_type": "PQ", "system": "ac", "synthetic": True},
        })

        def _leg(suffix, v_high, v_low, z_pct, tap_pct):
            return {
                "id": f"{THREE_WINDING_STAR_PREFIX}{at.id}_{suffix}",
                "type": "transformer", "x": at.x, "y": at.y, "rotation": 0,
                "props": {"name": f"{p.get('name', at.id)}-{suffix.upper()}",
                          "rated_mva": rated, "z_percent": z_pct, "x_r_ratio": xr,
                          "voltage_hv_kv": v_high, "voltage_lv_kv": v_low,
                          "tap_percent": tap_pct, "synthetic": True},
            }

        # HV leg carries the tap; star sits at HV base so H-leg is ~1:1(+tap).
        comps.append(_leg("h", v_hv, v_hv, z_h, tap))
        comps.append(_leg("l", v_hv, v_lv, z_l, 0.0))
        comps.append(_leg("t", v_hv, v_tv, z_t, 0.0))

        def _w(wid, fc, fp, tc, tp):
            wires.append({"id": wid, "fromComponent": fc, "fromPort": fp,
                          "toComponent": tc, "toPort": tp})

        hid = f"{THREE_WINDING_STAR_PREFIX}{at.id}_h"
        lid = f"{THREE_WINDING_STAR_PREFIX}{at.id}_l"
        tid = f"{THREE_WINDING_STAR_PREFIX}{at.id}_t"
        # primary-net — H — star — L — secondary-net ; star — T — tertiary-net
        _w(f"{hid}_p", prim[0], prim[1], hid, "primary")
        _w(f"{hid}_s", hid, "secondary", star_id, "at_0")
        _w(f"{lid}_p", star_id, "at_1", lid, "primary")
        _w(f"{lid}_s", lid, "secondary", sec[0], sec[1])
        _w(f"{tid}_p", star_id, "at_2", tid, "primary")
        _w(f"{tid}_s", tid, "secondary", ter[0], ter[1])

    return ProjectData(**data)


# ── Utility Thevenin source impedance (weak-grid modelling) ─────────────
#
# By default the utility is an ideal infinite bus: its connection bus is the
# swing, pinned at the setpoint voltage, and the declared fault level plays no
# part in the load flow. Setting the utility prop `lf_grid_model` to
# 'thevenin' re-hangs the utility behind an internal EMF bus and a series
# impedance Z_Q = U_n²/S″_kQ (split R + jX by the utility's x_r_ratio — the
# same Thevenin the fault engine uses, without the IEC 60909 c factor, which
# is a fault-calculation convention, not an operating-point one). The internal
# bus becomes the island swing, so the point of supply sags with load — and
# every study built on run_load_flow (voltage stability, contingency, motor
# starting baselines) inherits the finite grid strength.

GRID_BUS_PREFIX = "__grid__"
GRID_Z_PREFIX = "__gridz__"


def is_grid_bus(bus_id):
    """True if bus_id is the internal EMF node of a Thevenin-modelled utility."""
    return bool(bus_id) and bus_id.startswith(GRID_BUS_PREFIX)


def _utility_models_impedance(util):
    """True when this utility opts into Thevenin source-impedance modelling."""
    if str(util.props.get("lf_grid_model", "infinite") or "infinite") != "thevenin":
        return False
    try:
        return float(util.props.get("fault_mva", 500) or 0) > 0
    except (TypeError, ValueError):
        return False


def _insert_grid_source_impedance(project: ProjectData):
    """Return (project, warnings) with each opted-in utility re-hung behind an
    internal EMF bus and a series Thevenin impedance element:

        utility ── [EMF bus] ── [Z_s element] ── (original neighbours)

    The EMF bus is picked up as the island swing by plan_dispatch (the utility
    connects directly to it); both synthetic pieces are collapsed out of
    user-facing results at the end of run_load_flow.

    Idempotent: a utility already wired to its EMF bus is left untouched, so
    the OLTC re-solve loop and repeated calls are unchanged. Utilities without
    the opt-in prop are byte-identical (legacy infinite-bus behaviour).
    """
    import json
    adjacency = {}
    for w in project.wires:
        adjacency.setdefault(w.fromComponent, []).append(w.toComponent)
        adjacency.setdefault(w.toComponent, []).append(w.fromComponent)
    targets = []
    for c in project.components:
        if c.type != "utility" or not _utility_models_impedance(c):
            continue
        neighbors = adjacency.get(c.id, [])
        if not neighbors:
            continue  # unwired — nothing to re-hang
        if any(is_grid_bus(nid) for nid in neighbors):
            continue  # already inserted (idempotency)
        targets.append(c)
    if not targets:
        return project, []

    warnings = []
    data = json.loads(project.model_dump_json())
    wires = data["wires"]
    for util in targets:
        uid = util.id
        uname = str(util.props.get("name", uid))
        v_kv = float(util.props.get("voltage_kv", 33) or 33)
        fault_mva = float(util.props.get("fault_mva", 500) or 500)
        xr = max(float(util.props.get("x_r_ratio", 15) or 15), 0.01)
        z_ohm = (v_kv ** 2) / fault_mva
        x_ohm = z_ohm * xr / math.sqrt(1 + xr * xr)
        r_ohm = x_ohm / xr
        grid_id = f"{GRID_BUS_PREFIX}{uid}"
        zs_id = f"{GRID_Z_PREFIX}{uid}"
        # Re-hang: everything the utility used to feed now hangs off the far
        # end of the impedance element (utility → EMF bus → Z_s → network).
        for w in wires:
            if w["fromComponent"] == uid:
                w["fromComponent"], w["fromPort"] = zs_id, "to"
            elif w["toComponent"] == uid:
                w["toComponent"], w["toPort"] = zs_id, "to"
        wires.append({"id": f"{GRID_BUS_PREFIX}w1_{uid}",
                      "fromComponent": uid, "fromPort": "out",
                      "toComponent": grid_id, "toPort": "at_0"})
        wires.append({"id": f"{GRID_BUS_PREFIX}w2_{uid}",
                      "fromComponent": grid_id, "fromPort": "at_1",
                      "toComponent": zs_id, "toPort": "from"})
        data["components"].append({
            "id": grid_id, "type": "bus", "x": util.x, "y": util.y,
            "rotation": 0,
            "props": {"name": f"{uname} internal grid", "voltage_kv": v_kv,
                      "bus_type": "PQ", "system": "ac", "synthetic": True},
        })
        # rated_amps sized to the full fault level so loading % reads
        # S/S″_kQ — indicative of grid-capacity draw, and far too large to
        # ever raise a false thermal-overload flag on the synthetic element.
        data["components"].append({
            "id": zs_id, "type": "cable", "x": util.x, "y": util.y,
            "rotation": 0,
            "props": {"name": f"{uname} source impedance", "voltage_kv": v_kv,
                      "r_per_km": r_ohm, "x_per_km": x_ohm, "length_km": 1.0,
                      "num_parallel": 1,
                      "rated_amps": fault_mva * 1000 / (math.sqrt(3) * v_kv),
                      "synthetic": True},
        })
        warnings.append(LoadFlowWarning(
            elementId=uid, element_name=uname,
            message=(f"Utility '{uname}' modelled as a Thevenin source — "
                     f"{fault_mva:g} MVA at X/R {xr:g} ({z_ohm:.4g} Ω at "
                     f"{v_kv:g} kV) behind the point of supply, so its "
                     "voltage sags with load (infinite-bus model disabled)."),
        ))
    return ProjectData(**data), warnings


def _regulated_bus(xfmr, adjacency, components, bus_of):
    """Return (regulated_bus_id, hv_bus_id) for a regulating 2-winding
    transformer or autotransformer, or (None, None) if it does not span two
    buses. Type-agnostic: both models put the tap on the HV winding and are
    walked by the same chain/turns-ratio machinery."""
    results = _find_bus_paths(xfmr.id, adjacency, components, bus_of)
    if len(results) < 2:
        return None, None
    ba = results[0][0]
    bb = results[1][0]
    _t, hv = _get_chain_turns_ratio({xfmr.id: xfmr}, ba, bb, components)
    lv = bb if hv == ba else ba
    side = str(xfmr.props.get("regulated_side", "lv") or "lv").lower()
    return (hv if side == "hv" else lv), hv


def _run_oltc(project: ProjectData, method: str, regulators, max_passes=None,
              warnings=None) -> ProjectData:
    """Iterate the on-load tap changer of each regulating transformer or
    autotransformer to hold its regulated bus at the target voltage. Mutates
    and returns a working copy of *project* with the converged tap positions;
    each pass re-solves the load flow with regulation disabled to read the
    controlled voltages.

    The tap moves one step per pass, so the pass budget (max_passes=None) is
    sized to traverse the widest regulator's whole range plus margin — a fixed
    12 could not get from one end of a ±10 % / 1.25 % changer (16 steps) to the
    other. When *warnings* (a list) is given, a regulator left outside its
    deadband — pinned at a tap limit, or still moving when the budget ran out —
    appends a LoadFlowWarning instead of silently reporting an unregulated bus.
    """
    import json
    work = ProjectData(**json.loads(project.model_dump_json()))

    components = {c.id: c for c in work.components}
    adjacency = {}
    for w in work.wires:
        adjacency.setdefault(w.fromComponent, []).append(w.toComponent)
        adjacency.setdefault(w.toComponent, []).append(w.fromComponent)
    buses = [c for c in work.components
             if c.type in ("bus", "distribution_board")
             and str(c.props.get("system", "ac")).lower() != "dc"]
    bus_idx = {b.id: i for i, b in enumerate(buses)}
    bus_of = _build_bus_groups(buses, adjacency, components, bus_idx)

    def _tap_settings(at):
        step = abs(float(at.props.get("tap_step_pct", 1.25) or 1.25)) or 1.25
        return (step, _prop_float(at.props, "tap_min_pct", -10),
                _prop_float(at.props, "tap_max_pct", 10))

    reg_info = []
    for at in regulators:
        reg_bus, hv_bus = _regulated_bus(at, adjacency, components, bus_of)
        if reg_bus is not None:
            reg_info.append((at.id, reg_bus))
    if not reg_info:
        return work

    if max_passes is None:
        spans = []
        for at_id, _rb in reg_info:
            step, tmin, tmax = _tap_settings(components[at_id])
            spans.append(math.ceil(max(0.0, tmax - tmin) / step))
        max_passes = max(12, max(spans) + 2)

    status = {}   # at_id -> (v, target, at_limit) from the last evaluated pass
    changed, moved = False, set()
    for _pass in range(max_passes):
        res = run_load_flow(work, method, include_synthetic=True, _regulate=False)
        changed = False
        status = {}
        moved = set()
        for at_id, reg_bus in reg_info:
            at = next(c for c in work.components if c.id == at_id)
            vb = (res.buses or {}).get(reg_bus)
            if not vb or getattr(vb, "energized", True) is False:
                continue
            v = abs(vb.voltage_pu)
            target = float(at.props.get("v_target_pu", 1.0) or 1.0)
            step, tmin, tmax = _tap_settings(at)
            tap = float(at.props.get("tap_percent", 0) or 0)
            side = str(at.props.get("regulated_side", "lv") or "lv").lower()
            deadband = step / 200.0            # half a tap step, in per-unit
            if abs(v - target) <= deadband:
                continue
            # Tap is on the HV winding: raising it lowers the LV voltage.
            raise_v = v < target
            direction = -1 if raise_v else 1
            if side == "hv":
                direction = -direction
            desired = tap + direction * step
            desired = max(tmin, min(tmax, desired))
            if abs(desired - tap) > 1e-9:
                at.props["tap_percent"] = round(desired, 4)
                changed = True
                moved.add(at_id)
            else:
                status[at_id] = (v, target, True)   # wants to move, pinned at a limit
        if not changed:
            break

    if warnings is not None:
        for at_id, _rb in reg_info:
            at = next(c for c in work.components if c.id == at_id)
            name = str(at.props.get("name", at_id))
            tap = float(at.props.get("tap_percent", 0) or 0)
            if at_id in status:
                v, target, _lim = status[at_id]
                warnings.append(LoadFlowWarning(
                    elementId=at_id, element_name=name,
                    message=(f"Tap changer '{name}' is at its tap limit ({tap:+g} %) and "
                             f"cannot hold the {target:.3f} p.u. target — the regulated "
                             f"bus sits at {v:.3f} p.u. Widen the tap range or check "
                             "the loading.")))
            elif changed and at_id in moved:
                warnings.append(LoadFlowWarning(
                    elementId=at_id, element_name=name,
                    message=(f"Tap changer '{name}' was still stepping after "
                             f"{max_passes} passes (tap {tap:+g} %) — the regulated "
                             "voltage may not have settled at its target (e.g. a "
                             "deadband narrower than one tap step's effect).")))

    return work


# ── Generation dispatch (merit order) ───────────────────────────────
#
# Sources carry three optional props:
#   dispatch_priority — merit order, 1 = dispatched first (defaults below)
#   dispatch_mode     — "must_run" (always inject full available output,
#                       the historical behaviour) or "merit_order"
#                       (dispatched only up to remaining island demand)
#   allow_export      — utility only: "yes" lets the swing absorb excess
#                       generation (export); "no" curtails instead
#
# Within each electrical island the source with the HIGHEST priority
# number acts as the balancer (slack): utility by default, else a
# generator, else an inverter source. Islands with no source are
# reported de-energized instead of making the whole solve singular.

DEFAULT_DISPATCH_PRIORITY = {"solar_pv": 1, "wind_turbine": 1, "generator": 2,
                             "utility": 3, "battery": 1}
_BALANCER_TYPE_RANK = {"utility": 3, "generator": 2, "wind_turbine": 1,
                       "solar_pv": 0, "battery": 1}
DISPATCHABLE_SOURCE_TYPES = ("generator", "solar_pv", "wind_turbine")


def _battery_params(comp):
    """Normalized storage parameters for a BESS or a hybrid solar_pv.

    Battery power is AC-side and inverter-limited: a standalone BESS by its
    rated_kva; a DC-coupled hybrid's discharge by the inverter headroom the
    PV output leaves (charging from PV/grid uses the full inverter rating).
    A snapshot solve has no time axis, so state of charge only GATES
    charge/discharge (above the DoD reserve floor / below 100%), it does not
    scale power. Returns None when the component has no battery.
    """
    p = comp.props
    if comp.type == "battery":
        kwh = float(p.get("battery_kwh", 200) or 0)
        inverter_mva = float(p.get("rated_kva", 100) or 0) / 1000
        headroom_mva = inverter_mva
    elif comp.type == "solar_pv" and str(p.get("inverter_type", "")) == "hybrid":
        kwh = float(p.get("battery_kwh", 0) or 0)
        _pp, _qq, s_now, rated_full = _source_output_mva(comp)
        inverter_mva = rated_full
        headroom_mva = max(0.0, rated_full - s_now)
    else:
        return None
    if kwh <= 0 or inverter_mva <= 0:
        return None
    mode = str(p.get("battery_mode", "auto") or "auto")
    if mode not in ("auto", "charging", "discharging", "idle"):
        mode = "auto"
    dod = min(100.0, max(0.0, float(p.get("battery_dod_pct", 90) or 0)))
    soc = min(100.0, max(0.0, _prop_float(p, "battery_soc_pct", 100)))
    max_ch = float(p.get("battery_max_charge_kw", 0) or 0) / 1000
    max_dis = float(p.get("battery_max_discharge_kw", 0) or 0) / 1000
    avail_kwh = kwh * max(0.0, soc - (100.0 - dod)) / 100.0
    return {
        "mode": mode,
        "max_charge_mw": min(max_ch, inverter_mva),
        "max_discharge_mw": min(max_dis, headroom_mva),
        "can_charge": soc < 100.0 - 1e-9 and max_ch > 0,
        "can_discharge": avail_kwh > 1e-9 and max_dis > 0,
        "available_kwh": avail_kwh,
    }


def _battery_is_grid_forming(comp):
    """A storage unit anchors an island (may act as slack) only when the user
    explicitly set it to discharge — 'auto' is grid-following self-consumption."""
    bp = _battery_params(comp)
    return bool(bp and bp["mode"] == "discharging" and bp["can_discharge"])


def _fmt_power_mw(mw):
    """Format a MW quantity with adaptive units (kW below 1 MW)."""
    if abs(mw) < 1.0:
        return f"{mw * 1000:.0f} kW"
    return f"{mw:.2f} MW"


def _dispatch_priority(comp):
    try:
        p = float(comp.props.get("dispatch_priority", 0) or 0)
    except (TypeError, ValueError):
        p = 0
    return p if p > 0 else DEFAULT_DISPATCH_PRIORITY.get(comp.type, 2)


_DEFAULT_DISPATCH_MODE = {"generator": "standby"}  # others default to must_run


def _dispatch_mode(comp):
    default = _DEFAULT_DISPATCH_MODE.get(comp.type, "must_run")
    mode = str(comp.props.get("dispatch_mode", default) or default)
    return mode if mode in ("must_run", "merit_order", "standby") else default


def _utility_allows_export(util):
    return str(util.props.get("allow_export", "yes")).lower() != "no"


def _gen_control(comp):
    """Paralleling scheme: 'droop' (rating-proportional sharing, historical)
    or 'sequential' (load-demand start: lead set fully loaded before the
    next starts, DSE/ComAp controller style)."""
    mode = str(comp.props.get("gen_control", "droop") or "droop")
    return mode if mode in ("droop", "sequential") else "droop"


def _start_threshold(comp):
    """Load-demand start threshold, % of running capacity (default 90)."""
    return max(50.0, min(100.0, _prop_float(comp.props, "start_threshold_pct", 90)))


def _gen_min_load_mw(comp):
    """Minimum running load for a generator, MW (wet-stacking floor).

    Diesel sets running below ~30% of rating for extended periods suffer
    wet stacking; manufacturers recommend 30-35% minimum and NFPA 110
    exercises at >=30% of nameplate. Settable via min_load_pct (default 30)."""
    if comp.type != "generator":
        return 0.0
    try:
        pct = float(comp.props.get("min_load_pct", 30) or 0)
    except (TypeError, ValueError):
        pct = 30.0
    rated = comp.props.get("rated_mva", 10)
    pf = comp.props.get("power_factor", 0.85)
    return rated * pf * max(0.0, min(100.0, pct)) / 100.0


def _gen_max_load_mw(comp):
    """Maximum running load for a generator, MW (dispatch ceiling).

    Caps how heavily a set is loaded — e.g. to hold spinning reserve or
    respect a site derating. Settable via max_load_pct; the absent field
    (or 100) means no cap (legacy-identical). Returns +inf for non-generators
    so the merit/standby loops can apply it unconditionally. Note this ceiling
    binds only on dispatched (merit/must-run/standby) sets — an island-slack
    generator carries the residual set by the solve, not this plan."""
    if comp.type != "generator":
        return float("inf")
    pct = max(0.0, min(100.0, _prop_float(comp.props, "max_load_pct", 100)))
    if pct >= 100.0:
        return float("inf")   # no cap — keep legacy behaviour byte-identical
    rated = comp.props.get("rated_mva", 10)
    pf = comp.props.get("power_factor", 0.85)
    return rated * pf * pct / 100.0


def _utility_supply_capacity(util):
    """Utility supply capacity in MVA; 0 = unlimited (infinite bus)."""
    try:
        return float(util.props.get("supply_capacity_mva", 0) or 0)
    except (TypeError, ValueError):
        return 0.0


def _source_connection_bus(src, adjacency, components, bus_idx):
    """Nearest bus reachable from a source through closed elements.

    Walks through cables/transformers/transparent devices, blocked by open
    CBs/switches. Returns a bus id, or None if the source is disconnected."""
    visited = {src.id}
    queue = list(adjacency.get(src.id, []))
    while queue:
        nid = queue.pop(0)
        if nid in visited:
            continue
        visited.add(nid)
        if nid in bus_idx:
            return nid
        comp = components.get(nid)
        if not comp:
            continue
        if comp.type in ("cb", "switch") and comp.props.get("state", "closed") == "open":
            continue  # Open device blocks the path
        for nb in adjacency.get(nid, []):
            if nb not in visited:
                queue.append(nb)
    return None


def _compute_islands(n, bus_idx, branch_pairs):
    """Union-find over bus indices; returns island id per bus index."""
    parent = list(range(n))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    for a, b in branch_pairs:
        ra, rb = find(bus_idx[a]), find(bus_idx[b])
        if ra != rb:
            parent[ra] = rb

    island_of = {}
    island_ids = {}
    for i in range(n):
        root = find(i)
        island_ids.setdefault(root, len(island_ids) + 1)
        island_of[i] = island_ids[root]
    return island_of


def plan_dispatch(project, components, adjacency, bus_idx, buses,
                  branch_pairs, bus_load_p_mw, loss_adders=None,
                  regulated_q=None, droop_q=None):
    """Island detection, per-island swing selection, and merit-order dispatch.

    bus_load_p_mw: per-bus-index total load MW (positive = consumption).
    loss_adders: optional {island_number: MW} added to that island's demand —
    used by the loss-compensation pass so curtailed sources also cover the
    measured network losses instead of leaving them on a no-export utility,
    and so droop-paralleled gensets share the losses in rating proportion
    instead of leaving them all on the reference set.
    regulated_q: optional {"gen_buses": set(bus_index), "ibr_ids": set(comp_id)}
    naming the voltage-regulating units (PV-bus generators / voltage-mode
    inverters). Their reactive comes from the solver (PV bus) or the
    reactive-limit clamp (fixed-Q PQ), never from the pf-split schedule, so
    their scheduled Q is zeroed here — otherwise it would stack on top of the
    pinned limit once the unit clamps (delivered Q = Q_limit + rated·sinφ).
    droop_q: optional {island: MVAr} — the reactive the droop-paralleled sets
    of that island carry together, measured by the caller on the previous
    solve. Each non-reference set is scheduled its rating share of it (the
    reference set takes its own share through the solve), so paralleled sets
    share vars by rating as reactive droop makes them; without it a
    non-reference set runs at its rated pf and the reference set takes the
    difference (absorbing vars at a unity-pf load).

    Returns dict with:
      swing_idx     — set of bus indices to run as Swing
      dead_idx      — set of bus indices in de-energized (sourceless) islands
      injections    — {bus_index: [p_mw, q_mvar]} dispatched output of
                      non-balancer direct sources (to add to P_spec/Q_spec)
      dispatched_by_comp — {comp_id: (p_mw, q_mvar)} same data per source
      entries       — list of dicts for the DispatchEntry results table
                      (balancer output is filled in post-solve by the caller)
      warnings      — list of LoadFlowWarning
      island_of     — {bus_index: island number}
      droop_ref     — {island: {"bus_id", "share_mw", "fixed_ids"}}
                      droop-parallel reference set's proportional share and
                      the other committed sets, for the caller's
                      loss-compensation and var-sharing passes
    """
    n = len(buses)
    island_of = _compute_islands(n, bus_idx, branch_pairs)
    warnings = []
    entries = []
    injections = {}
    dispatched_by_comp = {}
    swing_idx = set()
    dead_idx = set()
    droop_ref = {}   # island -> {"bus_id", "share_mw", "fixed_ids"} of the droop reference set
    droop_fixed_q = {}  # comp_id -> scheduled MVAr of a non-reference droop set

    # ── Locate every source's connection bus ──
    # Direct sources (reachable through transparent elements only) can be
    # dispatched via P_spec. Sources behind a cable/transformer only anchor
    # the island's reference (matching the historical utility-behind-TX
    # promotion); their output is recovered from the slack solution.
    direct_src_bus = {}   # comp_id -> bus_index
    for bus in buses:
        for comp in _find_components_at_bus(bus.id, adjacency, components):
            if (comp.type in DISPATCHABLE_SOURCE_TYPES or comp.type == "utility"
                    or comp.type == "battery"):
                direct_src_bus.setdefault(comp.id, bus_idx[bus.id])

    island_sources = {}   # island -> list of (comp, bus_index, direct)
    for comp in project.components:
        if comp.type == "battery" and not _battery_is_grid_forming(comp):
            continue  # auto/charging/idle storage never anchors an island
        if (comp.type not in DISPATCHABLE_SOURCE_TYPES and comp.type != "utility"
                and comp.type != "battery"):
            continue
        if comp.id in direct_src_bus:
            bi = direct_src_bus[comp.id]
            direct = True
        else:
            conn = _source_connection_bus(comp, adjacency, components, bus_idx)
            if conn is None:
                entries.append({
                    "source_id": comp.id,
                    "source_name": str(comp.props.get("name", comp.type)),
                    "source_type": comp.type, "bus_id": "", "island": 0,
                    "priority": _dispatch_priority(comp), "mode": _dispatch_mode(comp),
                    "role": "offline",
                    "available_mw": round(_source_output_mva(comp)[0], 4),
                    "dispatched_mw": 0.0, "curtailed_mw": 0.0,
                    "available_mvar": round(_source_output_mva(comp)[1], 4),
                    "dispatched_mvar": 0.0, "curtailed_mvar": 0.0,
                })
                continue  # Disconnected (e.g. behind an open CB)
            bi = bus_idx[conn]
            direct = False
        island_sources.setdefault(island_of[bi], []).append((comp, bi, direct))

    # ── Locate storage units (BESS + hybrid solar_pv batteries) per island ──
    island_batts = {}   # island -> list of (comp, bus_index, params)
    for comp in project.components:
        if comp.type not in ("battery", "solar_pv"):
            continue
        bp = _battery_params(comp)
        if not bp or bp["mode"] == "idle":
            continue
        if comp.id in direct_src_bus:
            bi = direct_src_bus[comp.id]
        else:
            conn = _source_connection_bus(comp, adjacency, components, bus_idx)
            if conn is None:
                continue  # disconnected (e.g. behind an open CB)
            bi = bus_idx[conn]
        island_batts.setdefault(island_of[bi], []).append((comp, bi, bp))

    user_swing_islands = {}
    for bus in buses:
        if bus.props.get("bus_type", "PQ") == "Swing":
            user_swing_islands.setdefault(island_of[bus_idx[bus.id]], bus_idx[bus.id])

    # ── Per-island swing selection and dispatch ──
    islands = sorted({island_of[i] for i in range(n)})
    for isl in islands:
        isl_buses = [i for i in range(n) if island_of[i] == isl]
        sources = island_sources.get(isl, [])
        utilities = [(c, bi, d) for c, bi, d in sources if c.type == "utility"]

        if not sources:
            # An island with no source is de-energized, FULL STOP — a
            # user-labelled Swing bus does not override this. The label says
            # WHERE the slack should sit, not that generation exists: a bus is
            # not a source. Honouring it here fabricated an infinite infeed out
            # of nothing (a utility-incomer bus left labelled Swing after its
            # utility is islanded away by an open breaker held the bus at
            # exactly 1.000 pu and pushed full load current down a dead feeder,
            # while every real source correctly reported 0 MW). The same guard
            # already applies to islands that DO have sources — see the
            # user_swing_islands check below; this closes the more dangerous
            # gap where there is no source at all.
            dead_idx.update(isl_buses)
            _bname = buses[isl_buses[0]].props.get("name", buses[isl_buses[0]].id)
            warnings.append(LoadFlowWarning(
                elementId=buses[isl_buses[0]].id,
                element_name=str(_bname),
                message=(f"Island containing bus '{_bname}' has no connected "
                         "source — reported de-energized (0 V)."),
            ))
            if isl in user_swing_islands:
                _sw = buses[user_swing_islands[isl]]
                _swname = _sw.props.get("name", _sw.id)
                warnings.append(LoadFlowWarning(
                    elementId=_sw.id,
                    element_name=str(_swname),
                    message=(f"Bus '{_swname}' is labelled Swing but no source "
                             "reaches it — the label is ignored rather than "
                             "treated as an infeed. Check for an open breaker "
                             "upstream, or add a utility/generator if this "
                             "point really is supplied."),
                ))
            continue

        demand_mw = (sum(bus_load_p_mw[i] for i in isl_buses)
                     + (loss_adders or {}).get(isl, 0.0))

        # Balancer: highest dispatch priority number; ties broken by type
        # (utility > generator > wind > solar) then largest available output.
        def _balancer_key(entry):
            comp = entry[0]
            return (_dispatch_priority(comp),
                    _BALANCER_TYPE_RANK.get(comp.type, 0),
                    _source_output_mva(comp)[0] if comp.type != "utility" else float("inf"))

        # ── Idle island: sources energise it, but nothing draws power ──
        # E.g. a generator sync bus whose outgoing changeover is off while the
        # set breakers stay closed. The sets are live but unloaded — not a
        # dispatch problem — so run no commitment, droop sharing, minimum-load
        # or curtailment checks (each would warn about the empty island).
        # One source still holds the voltage reference so the buses solve
        # live; every source reports role 'idle' at 0 output, with one note.
        if (not utilities and not island_batts.get(isl)
                and sum(bus_load_p_mw[i] for i in isl_buses) <= 1e-9):
            ref = max(sources, key=_balancer_key)
            source_bis = {bi for _c, bi, _d in sources}
            uidx = user_swing_islands.get(isl)
            swing_idx.add(uidx if uidx in source_bis else ref[1])
            for comp, bi, _d in sources:
                dispatched_by_comp[comp.id] = (0.0, 0.0)
                entries.append({
                    "source_id": comp.id,
                    "source_name": str(comp.props.get("name", comp.type)),
                    "source_type": comp.type,
                    "bus_id": buses[bi].id, "island": isl,
                    "priority": _dispatch_priority(comp), "mode": _dispatch_mode(comp),
                    "role": "idle",
                    "available_mw": round(_source_output_mva(comp)[0], 4),
                    "dispatched_mw": 0.0, "curtailed_mw": 0.0,
                    "available_mvar": round(_source_output_mva(comp)[1], 4),
                    "dispatched_mvar": 0.0, "curtailed_mvar": 0.0,
                })
            names = ", ".join(f"'{c.props.get('name', c.id)}'" for c, _b, _d in sources)
            shown = ([i for i in isl_buses if not is_synthetic_bus(buses[i].id)]
                     or sorted({bi for _c, bi, _d in sources}))
            bnames = ", ".join(f"'{buses[i].props.get('name', buses[i].id)}'"
                               for i in shown)
            warnings.append(LoadFlowWarning(
                elementId=ref[0].id,
                element_name=str(ref[0].props.get("name", ref[0].type)),
                message=(f"{names} energise{'s' if len(sources) == 1 else ''} "
                         f"{bnames} only — no load connected (island isolated "
                         "from the network); treated as idle."),
            ))
            continue

        # ── Battery storage pass (BESS + hybrid PV batteries) ──
        # Resolved BEFORE generator commitment and merit dispatch so both see
        # the storage-adjusted demand:
        #   charging    — draws from the bus (grid/PV charges the battery)
        #   discharging — fixed injection, applied after the plan loop
        #                 (a balancer battery is skipped — slack covers it)
        #   auto        — self-consumption: discharges into the island's
        #                 renewable shortfall, else charges from the surplus
        isl_batts = island_batts.get(isl, [])
        batt_charge = []      # (comp, bus_index, p_mw drawn, params)
        batt_discharge = []   # (comp, bus_index, p_mw injected, params)
        if isl_batts:
            renewable_avail_mw = sum(
                _source_output_mva(c)[0] for c, _bi, d in sources
                if d and c.type in ("solar_pv", "wind_turbine"))
            deficit = max(0.0, demand_mw - renewable_avail_mw)
            surplus = max(0.0, renewable_avail_mw - demand_mw)
            for comp, bi, bp in isl_batts:
                if bp["mode"] == "charging" and bp["can_charge"]:
                    batt_charge.append((comp, bi, bp["max_charge_mw"], bp))
                elif bp["mode"] == "discharging" and bp["can_discharge"]:
                    batt_discharge.append((comp, bi, bp["max_discharge_mw"], bp))
                elif bp["mode"] == "auto":
                    if deficit > 1e-9 and bp["can_discharge"]:
                        p = min(bp["max_discharge_mw"], deficit)
                        deficit -= p
                        if p > 1e-9:
                            batt_discharge.append((comp, bi, p, bp))
                    elif surplus > 1e-9 and bp["can_charge"]:
                        p = min(bp["max_charge_mw"], surplus)
                        surplus -= p
                        if p > 1e-9:
                            batt_charge.append((comp, bi, p, bp))
            # Charging is extra island demand; renewables then serve it
            # instead of being curtailed, or the balancer imports it
            for _c, _bi, p, _bp in batt_charge:
                demand_mw += p

        # ── Sequential generator commitment (load-demand start) ──
        # Islanded sets with gen_control='sequential' commit in dispatch_priority
        # order: the lead set runs first; the next starts only when the running
        # capacity utilisation would exceed the start threshold. Committed sets
        # before the last run FIXED at full output; the last committed set is
        # the island balancer (slack). Uncommitted sets are OFF.
        # (Grid-tied sequential sets keep their dispatch_mode behaviour —
        # 'standby' already fills shortfall in priority order.)
        seq_gens = sorted(
            [(c, bi, d) for c, bi, d in sources
             if c.type == "generator" and _gen_control(c) == "sequential"],
            key=lambda e: (_dispatch_priority(e[0]), str(e[0].props.get("name", e[0].id))))
        seq_balancer_entry = None
        seq_fixed = []     # committed, non-last: fixed-output entries
        seq_off = []       # uncommitted entries
        seq_fixed_target = {}  # comp_id -> fixed MW (fill-first allocation)
        if seq_gens and not utilities:
            renewable_mw = sum(
                _source_output_mva(c)[0] for c, _bi, d in sources
                if d and c.type in ("solar_pv", "wind_turbine"))
            batt_mw = sum(p for _c, _bi, p, _bp in batt_discharge)
            gen_borne = max(0.0, demand_mw - renewable_mw - batt_mw)
            committed = [seq_gens[0]]   # lead set always runs (island slack)
            for entry in seq_gens[1:]:
                cap = sum(_source_output_mva(c)[0] for c, _b, _d in committed)
                thr = _start_threshold(committed[-1][0])
                if gen_borne > cap * thr / 100.0:
                    committed.append(entry)
                    warnings.append(LoadFlowWarning(
                        elementId=entry[0].id,
                        element_name=str(entry[0].props.get("name", entry[0].type)),
                        message=(f"Set '{entry[0].props.get('name', entry[0].id)}' brought "
                                 f"online — running capacity exceeded the {thr:.0f}% "
                                 "start threshold."),
                    ))
                else:
                    seq_off.append(entry)
            seq_balancer_entry = committed[-1]
            seq_fixed = committed[:-1]
            # Fill-first sharing with a floor for the balancing set: earlier
            # sets take as much as possible, but leave the last-committed set
            # at least its minimum load (so a set brought online just past
            # the threshold doesn't backfeed — the lead set backs off instead)
            avail_for_fixed = max(0.0, gen_borne - min(
                _source_output_mva(seq_balancer_entry[0])[0],
                _gen_min_load_mw(seq_balancer_entry[0])) if seq_fixed else gen_borne)
            for c, _b, _d in seq_fixed:
                rated = _source_output_mva(c)[0]
                seq_fixed_target[c.id] = min(rated, avail_for_fixed)
                avail_for_fixed = max(0.0, avail_for_fixed - seq_fixed_target[c.id])
            if seq_off:
                held = ", ".join(f"'{e[0].props.get('name', e[0].id)}'" for e in seq_off)
                warnings.append(LoadFlowWarning(
                    elementId=seq_off[0][0].id,
                    element_name=str(seq_off[0][0].props.get("name", "generator")),
                    message=(f"Sequence set(s) {held} held off — committed capacity "
                             "covers the island demand."),
                ))

        # ── Droop parallel load-sharing (islanded synchronous gensets) ──
        # With no utility to hold the island, two or more droop-controlled
        # generators run in parallel and share the load in proportion to their
        # ratings — the physical behaviour of governor droop, and what the
        # 'droop' control scheme has always promised. (The 'sequential' scheme
        # handled above instead fills one set before starting the next.)
        # Without this, the engine nominated a single slack machine and loaded
        # it up to its full rating first, so the reference set could show a
        # false overload while a parallel set sat lightly loaded.
        #
        # Committed sets each carry a fixed share proportional to rating; the
        # reference (slack) set carries its own share plus the network losses
        # via the solve. Sets are committed in dispatch-priority order until the
        # committed capacity covers the genset-borne demand, so a lightly-loaded
        # island doesn't parallel more sets than it needs (a must-run set is
        # always committed). This reuses the seq_* plan variables the sequential
        # scheme feeds — it is mutually exclusive with sequential (only runs when
        # no sequential set has already claimed the balancer).
        droop_share = {}   # comp_id -> proportional MW share (only when ≥2 run)
        if seq_balancer_entry is None and not utilities:
            droop_gens = [(c, bi, d) for c, bi, d in sources
                          if c.type == "generator" and d
                          and _gen_control(c) != "sequential"]
            if len(droop_gens) >= 2:
                renewable_mw = sum(
                    _source_output_mva(c)[0] for c, _bi, dd in sources
                    if dd and c.type in ("solar_pv", "wind_turbine"))
                batt_mw = sum(p for _c, _bi, p, _bp in batt_discharge)
                gen_borne = max(0.0, demand_mw - renewable_mw - batt_mw)
                # Reference set (always committed): highest priority, then
                # largest — it holds the island frequency and has the most
                # headroom to absorb the losses on top of its share. Additional
                # sets parallel in, most-preferred first, only while the running
                # capacity can't yet cover the demand — so a lightly-loaded
                # island runs a single set rather than paralleling needlessly.
                # A must-run set is always committed.
                ref = max(droop_gens, key=_balancer_key)
                ordered = [ref] + sorted(
                    [e for e in droop_gens if e[0].id != ref[0].id],
                    key=_balancer_key, reverse=True)
                committed, off, cap = [], [], 0.0
                for entry in ordered:
                    forced = _dispatch_mode(entry[0]) == "must_run"
                    if not committed or forced or cap < gen_borne - 1e-9:
                        committed.append(entry)
                        cap += _source_output_mva(entry[0])[0]
                    else:
                        off.append(entry)
                # Only engage proportional sharing when ≥2 sets actually run;
                # a single committed set falls through to the ordinary
                # single-balancer path (and any surplus set is left off there).
                if len(committed) >= 2:
                    share_base = sum(_source_output_mva(c)[0]
                                     for c, _b, _d in committed)
                    seq_balancer_entry = ref
                    seq_fixed = [e for e in committed if e[0].id != ref[0].id]
                    seq_off = off
                    for c, _b, _d in committed:
                        rated = _source_output_mva(c)[0]
                        droop_share[c.id] = (gen_borne * rated / share_base
                                             if share_base > 0 else 0.0)
                    for c, _b, _d in seq_fixed:
                        seq_fixed_target[c.id] = droop_share[c.id]
                    # Reactive shared by rating (MVA) once the caller has
                    # measured the sets' total on a previous solve.
                    if droop_q and isl in droop_q:
                        q_base = sum(_source_output_mva(c)[3]
                                     for c, _b, _d in committed)
                        for c, _b, _d in seq_fixed:
                            droop_fixed_q[c.id] = (droop_q[isl] * _source_output_mva(c)[3]
                                                   / q_base if q_base > 0 else 0.0)
                    # Expose the reference set's share so the caller's
                    # loss-compensation pass can measure the residual it
                    # carries beyond that share (= the island's network
                    # losses) and fold it back into the demand — which
                    # re-splits the losses across the paralleled sets in
                    # rating proportion (distributed slack).
                    droop_ref[isl] = {"bus_id": buses[ref[1]].id,
                                      "share_mw": droop_share[ref[0].id],
                                      "fixed_ids": [c.id for c, _b, _d in seq_fixed]}
                    shared = ", ".join(
                        f"'{c.props.get('name', c.id)}' {_fmt_power_mw(droop_share[c.id])}"
                        for c, _b, _d in committed)
                    warnings.append(LoadFlowWarning(
                        elementId=ref[0].id,
                        element_name=str(ref[0].props.get("name", "generator")),
                        message=(f"Droop parallel operation — island load and "
                                 f"network losses shared in proportion to rating "
                                 f"across {shared}."),
                    ))
                    if seq_off:
                        held = ", ".join(f"'{e[0].props.get('name', e[0].id)}'"
                                         for e in seq_off)
                        warnings.append(LoadFlowWarning(
                            elementId=seq_off[0][0].id,
                            element_name=str(seq_off[0][0].props.get("name", "generator")),
                            message=(f"Generator(s) {held} held off — the paralleled "
                                     "set(s) already cover the island demand."),
                        ))

        if utilities:
            balancers = utilities
            if len(utilities) > 1:
                # Every utility holds its own connection bus at its setpoint
                # and angle 0°, so the island has several stiff references and
                # the split between them is set by the network impedance alone
                # — not by any real grid dispatch. Say so rather than let the
                # per-utility figures read as a planned share.
                _unames = ", ".join(f"'{u.props.get('name', u.id)}'" for u, _b, _d in utilities)
                warnings.append(LoadFlowWarning(
                    elementId=utilities[0][0].id,
                    element_name=str(utilities[0][0].props.get("name", "Utility")),
                    message=(f"{len(utilities)} utilities ({_unames}) supply one island, "
                             "each held as a fixed voltage reference at 0°. The power "
                             "split between them follows the network impedance only — "
                             "a real split depends on the upstream grid (angle "
                             "difference, source impedance). Open a bus coupler to "
                             "study each supply alone, or model one as a Thevenin "
                             "source (lf_grid_model).")))
        elif seq_balancer_entry is not None:
            balancers = [seq_balancer_entry]
        else:
            balancers = [max(sources, key=_balancer_key)]
        balancer_ids = {c.id for c, _bi, _d in balancers}

        for comp, bi, _d in balancers:
            swing_idx.add(bi)
        if not utilities and isl in user_swing_islands:
            # No utility: a user-labelled Swing bus overrides the automatic
            # source choice — but ONLY if that bus is itself backed by a real
            # source in this island. A Swing bus with no source cannot act as
            # an infinite slack; honouring it there fabricates power (e.g. a
            # utility-incomer bus left labelled Swing after its utility is
            # islanded away by an open breaker would inject phantom current
            # down the dead feeder). When the labelled bus has no source, keep
            # the real island source as the reference instead.
            uidx = user_swing_islands[isl]
            source_bis = {bi for _c, bi, _d in sources}
            if uidx in source_bis:
                swing_idx -= {bi for _c, bi, _d in balancers}
                swing_idx.add(uidx)

        bcomp = balancers[0][0]
        if not utilities and bcomp.type == "generator" and not droop_share:
            # (When droop sharing is active a dedicated warning already names
            # the reference set and its parallel partners — don't double up.)
            warnings.append(LoadFlowWarning(
                elementId=bcomp.id,
                element_name=str(bcomp.props.get("name", bcomp.type)),
                message=(f"Island without utility — generator "
                         f"'{bcomp.props.get('name', bcomp.id)}' acts as the "
                         "reference (slack) source."),
            ))
        elif not utilities and bcomp.type in ("solar_pv", "wind_turbine", "battery"):
            warnings.append(LoadFlowWarning(
                elementId=bcomp.id,
                element_name=str(bcomp.props.get("name", bcomp.type)),
                message=(f"Island without utility — inverter source "
                         f"'{bcomp.props.get('name', bcomp.id)}' acts as the "
                         "reference. A real island requires grid-forming "
                         "inverter capability."),
            ))

        # ── Merit-order dispatch of the non-balancer direct sources ──
        seq_managed_ids = ({c.id for c, _b, _d in seq_fixed} |
                           {c.id for c, _b, _d in seq_off})
        dispatchable = [(c, bi) for c, bi, d in sources
                        if d and c.type in DISPATCHABLE_SOURCE_TYPES
                        and c.id not in balancer_ids
                        and c.id not in seq_managed_ids]

        _merit_key = lambda e: (_dispatch_priority(e[0]),
                                str(e[0].props.get("name", e[0].id)))
        plan = []  # [comp, bus_index, p_avail, q_avail, p_dispatch, p_target]
        must_run = [e for e in dispatchable if _dispatch_mode(e[0]) == "must_run"]
        merit = [e for e in dispatchable if _dispatch_mode(e[0]) == "merit_order"]
        standby = [e for e in dispatchable if _dispatch_mode(e[0]) == "standby"]
        # Committed sequential sets before the last run fixed at full output
        must_run += [(c, bi) for c, bi, d in seq_fixed if d]
        # Uncommitted sequence sets are OFF: zero output, own role in the table
        for comp, bi, _d in seq_off:
            dispatched_by_comp[comp.id] = (0.0, 0.0)
            entries.append({
                "source_id": comp.id,
                "source_name": str(comp.props.get("name", comp.type)),
                "source_type": comp.type,
                "bus_id": buses[bi].id, "island": isl,
                "priority": _dispatch_priority(comp), "mode": "sequential",
                "role": "off",
                "available_mw": round(_source_output_mva(comp)[0], 4),
                "dispatched_mw": 0.0, "curtailed_mw": 0.0,
                "available_mvar": round(_source_output_mva(comp)[1], 4),
                "dispatched_mvar": 0.0, "curtailed_mvar": 0.0,
            })
        standby_origin_ids = set()
        if not utilities:
            # Islanded from the utility: standby sources join the merit order.
            # Remember which entered as 'standby' so the balancer fill-first
            # guard below applies to them only — not to genuinely economic
            # merit_order units (OPF re-dispatch), which must load ahead of the
            # more-expensive balancer. [OPF-1]
            standby_origin_ids = {c.id for c, _bi in standby}
            merit += standby
            standby = []
        merit.sort(key=_merit_key)
        standby.sort(key=_merit_key)

        for comp, bi in must_run:
            p_av, q_av, _s, _r = _source_output_mva(comp)
            p_av = min(p_av, _gen_max_load_mw(comp))   # generator dispatch ceiling
            # Committed sequential sets run at their fill-first allocation
            p_tgt = min(seq_fixed_target.get(comp.id, p_av), p_av)
            plan.append([comp, bi, p_av, q_av, p_tgt, p_tgt])

        # A fixed (must-run/discharging) battery is committed generation just
        # like a must-run source: it must reduce the demand that merit
        # generators are sized against and count toward the excess/curtailment
        # check. Omitting it over-commits generators and dumps the surplus onto
        # the slack source as negative power (a diesel set cannot motor). A
        # battery that is itself the island balancer is excluded — its output
        # is recovered from the slack solution, not a fixed injection.
        batt_discharge_mw = sum(p for c, _bi, p, _bp in batt_discharge
                                if c.id not in balancer_ids)

        remaining = demand_mw - sum(e[4] for e in plan) - batt_discharge_mw
        # Balancer fill-first guard [OPF-1]: the island balancer (slack)
        # generator is already committed as the reference set, so a *standby*
        # set should only fire for demand beyond what the balancer can itself
        # absorb — otherwise a standby set starts just to serve a small residual
        # the running slack set could easily cover (e.g. a second genset
        # starting for a few kW when a must-run battery already meets nearly all
        # the island load). A genuine merit_order unit is economic dispatch and
        # MUST load ahead of the balancer (which, under cost-ranked priority, is
        # the most-expensive committed unit) — holding it back behind the
        # balancer inverts the merit order and can return a costlier dispatch
        # than the input. So the guard subtracts the balancer capacity only for
        # standby-origin units. Skipped when a sequential-commitment scheme owns
        # the balancer.
        balancer_gen_cap = (
            sum(_source_output_mva(c)[0] for c, _bi, _d in balancers
                if c.type == "generator")
            if seq_balancer_entry is None else 0.0)
        for comp, bi in merit:
            p_av, q_av, _s, _r = _source_output_mva(comp)
            p_av = min(p_av, _gen_max_load_mw(comp))   # generator dispatch ceiling
            headroom = remaining
            if comp.id in standby_origin_ids:
                headroom = remaining - balancer_gen_cap
            p_disp = min(p_av, max(0.0, headroom))
            remaining -= p_disp
            plan.append([comp, bi, p_av, q_av, p_disp, p_disp])

        # ── Standby sources: run only for demand beyond the utility's
        # supply capacity (utility supply_capacity_mva; 0 = unlimited) ──
        if standby:
            caps = [_utility_supply_capacity(u) for u, _b, _d in utilities]
            cap = None if any(c <= 0 for c in caps) else sum(caps)
            # A discharging battery is committed supply exactly like the plan
            # entries — leaving it out started a standby set (and then raised
            # it to its minimum load) for a shortfall the battery already met.
            shortfall = ((demand_mw - sum(e[4] for e in plan) - batt_discharge_mw - cap)
                         if cap is not None else 0.0)
            for comp, bi in standby:
                p_av, q_av, _s, _r = _source_output_mva(comp)
                p_av = min(p_av, _gen_max_load_mw(comp))   # generator dispatch ceiling
                p_disp = min(p_av, max(0.0, shortfall))
                shortfall -= p_disp
                if p_disp > 1e-9:
                    plan.append([comp, bi, p_av, q_av, p_disp, p_disp])
                    warnings.append(LoadFlowWarning(
                        elementId=comp.id,
                        element_name=str(comp.props.get("name", comp.type)),
                        message=(f"Standby source '{comp.props.get('name', comp.id)}' "
                                 f"dispatched at {_fmt_power_mw(p_disp)} — island demand "
                                 f"exceeds the utility supply capacity ({_fmt_power_mw(cap)})."),
                    ))
                else:
                    # Idle standby: record an explicit zero so branch badges
                    # don't fall back to rated output
                    dispatched_by_comp[comp.id] = (0.0, 0.0)
                    entries.append({
                        "source_id": comp.id,
                        "source_name": str(comp.props.get("name", comp.type)),
                        "source_type": comp.type,
                        "bus_id": buses[bi].id, "island": isl,
                        "priority": _dispatch_priority(comp), "mode": "standby",
                        "role": "standby",
                        "available_mw": round(p_av, 4),
                        "dispatched_mw": 0.0, "curtailed_mw": 0.0,
                        "available_mvar": round(q_av, 4),
                        "dispatched_mvar": 0.0, "curtailed_mvar": 0.0,
                    })

        # ── Generator minimum load (wet-stacking floor) ──
        # Any RUNNING generator is raised to at least min_load_pct of its
        # rating, and that floor is protected from the curtailment pass so
        # solar/wind give way first.
        min_floor = {}
        for e in plan:
            comp = e[0]
            if comp.type == "generator" and e[4] > 1e-9:
                floor = min(e[2], _gen_min_load_mw(comp))
                if floor > 0:
                    min_floor[comp.id] = floor
                    if e[4] < floor - 1e-9:
                        warnings.append(LoadFlowWarning(
                            elementId=comp.id,
                            element_name=str(comp.props.get("name", comp.type)),
                            message=(f"Generator '{comp.props.get('name', comp.id)}' "
                                     f"raised to its minimum load "
                                     f"({_fmt_power_mw(floor)}) to avoid wet stacking."),
                        ))
                        e[4] = floor
                        e[5] = max(e[5], floor)

        # ── Curtail when there is no export path for the excess ──
        export_ok = bool(utilities) and all(_utility_allows_export(u) for u, _b, _d in utilities)
        total = sum(e[4] for e in plan) + batt_discharge_mw
        if total > demand_mw and not export_ok:
            excess = total - demand_mw
            # Curtail least-preferred sources first (highest priority number),
            # never below a running generator's minimum-load floor
            for e in sorted(plan, key=lambda e: -_dispatch_priority(e[0])):
                if excess <= 1e-9:
                    break
                cut = min(max(0.0, e[4] - min_floor.get(e[0].id, 0.0)), excess)
                e[4] -= cut
                excess -= cut
                if cut > 1e-9:
                    warnings.append(LoadFlowWarning(
                        elementId=e[0].id,
                        element_name=str(e[0].props.get("name", e[0].type)),
                        message=(f"'{e[0].props.get('name', e[0].id)}' curtailed by "
                                 f"{_fmt_power_mw(cut)} — generation exceeds island "
                                 "demand and no export path exists."),
                    ))

        # ── Balancer generators (islanded): curtail solar/wind so the slack
        # generator itself carries at least its minimum load ──
        gen_balancers = [c for c, _b, _d in balancers if c.type == "generator"]
        gen_balancer_min = sum(min(_source_output_mva(c)[0], _gen_min_load_mw(c))
                               for c in gen_balancers)
        if gen_balancer_min > 0:
            expected = demand_mw - sum(e[4] for e in plan) - batt_discharge_mw
            shortfall = gen_balancer_min - expected
            bname = gen_balancers[0].props.get("name", gen_balancers[0].id)
            if shortfall > 1e-9:
                renewables = [e for e in plan
                              if e[0].type in ("solar_pv", "wind_turbine") and e[4] > 1e-9]
                for e in sorted(renewables, key=lambda e: -_dispatch_priority(e[0])):
                    if shortfall <= 1e-9:
                        break
                    cut = min(e[4], shortfall)
                    e[4] -= cut
                    shortfall -= cut
                    warnings.append(LoadFlowWarning(
                        elementId=e[0].id,
                        element_name=str(e[0].props.get("name", e[0].type)),
                        message=(f"'{e[0].props.get('name', e[0].id)}' curtailed by "
                                 f"{_fmt_power_mw(cut)} — keeps generator '{bname}' at "
                                 f"its minimum load ({_fmt_power_mw(gen_balancer_min)})."),
                    ))
                if shortfall > 1e-9:
                    warnings.append(LoadFlowWarning(
                        elementId=gen_balancers[0].id,
                        element_name=str(bname),
                        message=(f"Generator '{bname}' runs {_fmt_power_mw(shortfall)} below "
                                 f"its minimum load ({_fmt_power_mw(gen_balancer_min)}) — "
                                 "wet-stacking risk; island demand is too low."),
                    ))

        for comp, bi, p_av, q_av, p_disp, p_target in plan:
            q_disp = q_av * (p_disp / p_av) if p_av > 0 else 0.0
            if comp.id in droop_fixed_q:
                q_disp = droop_fixed_q[comp.id]
            # A voltage-regulating unit's Q is solver/clamp-determined (see
            # regulated_q in the docstring) — never scheduled here.
            if regulated_q and (
                    (comp.type == "generator" and bi in regulated_q["gen_buses"])
                    or comp.id in regulated_q["ibr_ids"]):
                q_disp = 0.0
            inj = injections.setdefault(bi, [0.0, 0.0])
            inj[0] += p_disp
            inj[1] += q_disp
            dispatched_by_comp[comp.id] = (p_disp, q_disp)
            # "Curtailed" means output was actively cut below its target;
            # a merit-order source dispatched below capacity is just partial.
            curtailed = max(0.0, p_target - p_disp)
            # Reactive follows the same loading fraction the real dispatch was
            # scaled by, so an apparent-power view of the row stays on the
            # source's own power-factor line.
            q_target = q_av * (p_target / p_av) if p_av > 0 else 0.0
            curtailed_q = max(0.0, q_target - q_disp)
            entries.append({
                "source_id": comp.id,
                "source_name": str(comp.props.get("name", comp.type)),
                "source_type": comp.type,
                "bus_id": buses[bi].id, "island": isl,
                "priority": _dispatch_priority(comp), "mode": _dispatch_mode(comp),
                "role": "curtailed" if curtailed > 1e-9 else "dispatched",
                "available_mw": round(p_av, 4),
                "dispatched_mw": round(p_disp, 4),
                "curtailed_mw": round(curtailed, 4),
                "available_mvar": round(q_av, 4),
                "dispatched_mvar": round(q_disp, 4),
                "curtailed_mvar": round(curtailed_q, 4),
            })

        # ── Apply storage set-points (accumulating: a hybrid PV shares its
        # component id between the PV plan entry and its battery) ──
        for comp, bi, p_ch, bp in batt_charge:
            inj = injections.setdefault(bi, [0.0, 0.0])
            inj[0] -= p_ch
            prev = dispatched_by_comp.get(comp.id, (0.0, 0.0))
            dispatched_by_comp[comp.id] = (prev[0] - p_ch, prev[1])
            entries.append({
                "source_id": comp.id,
                "source_name": (str(comp.props.get("name", comp.type))
                                + (" (battery)" if comp.type == "solar_pv" else "")),
                "source_type": "battery",
                "bus_id": buses[bi].id, "island": isl,
                "priority": _dispatch_priority(comp), "mode": bp["mode"],
                "role": "charging",
                "available_mw": round(bp["max_charge_mw"], 4),
                "dispatched_mw": round(-p_ch, 4), "curtailed_mw": 0.0,
                # A charging unit draws no scheduled vars (inj[1] untouched),
                # so its apparent power is its real power.
                "available_mvar": 0.0,
                "dispatched_mvar": 0.0, "curtailed_mvar": 0.0,
            })
        for comp, bi, p_dis, bp in batt_discharge:
            if comp.id in balancer_ids:
                continue   # island slack — output comes from the solve
            inj = injections.setdefault(bi, [0.0, 0.0])
            inj[0] += p_dis
            prev = dispatched_by_comp.get(comp.id, (0.0, 0.0))
            # Reactive from the storage inverter (power-factor mode): follow the
            # set pf, bounded by the kVA circle shared with any PV real output
            # already committed (prev). This is why a hybrid inverter running on
            # battery at zero irradiance still supplies vars.
            q_dis = _inverter_discharge_q(comp, p_dis, prev[0], prev[1])
            inj[1] += q_dis
            dispatched_by_comp[comp.id] = (prev[0] + p_dis, prev[1] + q_dis)
            entries.append({
                "source_id": comp.id,
                "source_name": (str(comp.props.get("name", comp.type))
                                + (" (battery)" if comp.type == "solar_pv" else "")),
                "source_type": "battery",
                "bus_id": buses[bi].id, "island": isl,
                "priority": _dispatch_priority(comp), "mode": bp["mode"],
                "role": "discharging",
                "available_mw": round(bp["max_discharge_mw"], 4),
                "dispatched_mw": round(p_dis, 4), "curtailed_mw": 0.0,
                # max_discharge_mw is the inverter's real-power rating; the
                # scheduled vars are what the pf-mode inverter actually gives.
                "available_mvar": 0.0,
                "dispatched_mvar": round(q_dis, 4), "curtailed_mvar": 0.0,
            })

        for comp, bi, _d in balancers:
            p_av = (_source_output_mva(comp)[0] if comp.type != "utility"
                    else _utility_supply_capacity(comp))
            # A utility's declared capacity is already an MVA figure, so it
            # carries no separate reactive part — √(P²+0²) reproduces it.
            q_av = (_source_output_mva(comp)[1] if comp.type != "utility" else 0.0)
            _bmode = ("sequential" if comp.type == "generator"
                      and _gen_control(comp) == "sequential" else _dispatch_mode(comp))
            entries.append({
                "source_id": comp.id,
                "source_name": str(comp.props.get("name", comp.type)),
                "source_type": comp.type,
                "bus_id": buses[bi].id, "island": isl,
                "priority": _dispatch_priority(comp), "mode": _bmode,
                "role": "balancer",
                "available_mw": round(p_av, 4),
                "dispatched_mw": 0.0,   # filled post-solve from the slack solution
                "curtailed_mw": 0.0,
                "available_mvar": round(q_av, 4),
                "dispatched_mvar": 0.0,  # filled post-solve, as dispatched_mw
                "curtailed_mvar": 0.0,
            })

    return {
        "swing_idx": swing_idx,
        "dead_idx": dead_idx,
        "injections": injections,
        "dispatched_by_comp": dispatched_by_comp,
        "entries": entries,
        "warnings": warnings,
        "island_of": island_of,
        "droop_ref": droop_ref,
    }


def solve_with_islands(Y, P_spec, Q_spec, V_spec, bus_types, dead_idx, method):
    """Run NR/GS excluding de-energized buses; returns full-size V with 0 V there.

    Returns (V, converged, iterations, reason); `reason` propagates the solver's
    non-convergence classification ("" | "max_iterations" | "singular_jacobian").
    """
    n = len(P_spec)
    if not dead_idx:
        if method == "gauss_seidel":
            return _gauss_seidel(Y, P_spec, Q_spec, V_spec, bus_types)
        return _newton_raphson(Y, P_spec, Q_spec, V_spec, bus_types)

    alive = [i for i in range(n) if i not in dead_idx]
    V = np.zeros(n, dtype=complex)
    if not alive:
        return V, True, 0, ""
    idx = np.array(alive)
    Y_s = Y[np.ix_(idx, idx)]
    bt_s = [bus_types[i] for i in alive]
    if method == "gauss_seidel":
        V_s, converged, iterations, reason = _gauss_seidel(
            Y_s, P_spec[idx], Q_spec[idx], V_spec[idx], bt_s)
    else:
        V_s, converged, iterations, reason = _newton_raphson(
            Y_s, P_spec[idx], Q_spec[idx], V_spec[idx], bt_s)
    V[idx] = V_s
    return V, converged, iterations, reason


def _find_source_side_neighbor(elem_id, bus_id, adjacency, bus_of):
    """Find the immediate neighbor of an element on its non-bus side.

    For source-connected elements (e.g. utility incomer TX), walks from the
    element away from the bus to find the first non-bus-group neighbor.
    Returns the neighbor component ID, or elem_id as fallback.
    """
    for neighbor_id in adjacency.get(elem_id, []):
        # Skip components that belong to the bus cluster
        if neighbor_id == bus_id or bus_of.get(neighbor_id) == bus_id:
            continue
        return neighbor_id
    return elem_id  # fallback: use the element itself


def _get_impedance(comp, base_mva, v_kv=None, v_lv_kv=None):
    """Get branch impedance in per-unit on common MVA base.

    v_kv — optional bus-inferred zone voltage used as the per-unit base for
    CABLES (see [EE-12 mirror] below). Default None keeps the legacy
    behaviour of reading the cable's own voltage_kv prop.

    v_lv_kv — optional nominal voltage of the zone on a TRANSFORMER's LV side.
    The nameplate z% is on the transformer's own rated voltage; the branch
    model stamps the series impedance on the LV side (tap on HV), in per-unit
    of that zone's base, so it is re-based by (U_rLV / U_zone)². An 11/0.42 kV
    unit on a 0.4 kV bus therefore carries its true ohmic impedance (×1.1025)
    rather than ~10 % too little. None, or a zone equal to the nameplate,
    leaves the legacy value unchanged.

    [EE-14] Series R + jX only. Line shunt capacitance is added at the end
    buses, where the line has a value for it (line_charging, [O5]).
    """
    if comp.type in ("transformer", "autotransformer"):
        rated_mva = comp.props.get("rated_mva", 10)
        z_pct = comp.props.get("z_percent", 8)
        xr = comp.props.get("x_r_ratio", 10)
        z_pu = (z_pct / 100) * base_mva / rated_mva
        v_lv_rated = comp.props.get("voltage_lv_kv", 0) or 0
        if v_lv_kv and v_lv_kv > 0 and v_lv_rated > 0:
            z_pu *= (v_lv_rated / v_lv_kv) ** 2
        x_pu = z_pu * xr / math.sqrt(1 + xr * xr)
        r_pu = x_pu / xr
        return complex(r_pu, x_pu)
    elif comp.type == "cable":
        # [EE-12 mirror] Callers that walk the network pass the BUS-inferred
        # voltage of the zone the cable sits in (v_kv) as the per-unit base —
        # the cable's own voltage_kv prop may be stale/defaulted (e.g. the
        # 11 kV palette default left on a 0.4 kV run, which near-zeroes its
        # impedance by (11/0.4)² ≈ 756×). Same convention as
        # fault.py::_cable_impedance. The prop is only a fallback when no
        # network context is available.
        if v_kv is None or v_kv <= 0:
            v_kv = comp.props.get("voltage_kv", 11)
        z_base = (v_kv ** 2) / base_mva
        r = comp.props.get("r_per_km", 0.1) * comp.props.get("length_km", 1)
        x = comp.props.get("x_per_km", 0.08) * comp.props.get("length_km", 1)
        n = max(1, int(comp.props.get("num_parallel", 1) or 1))
        return complex(r / z_base, x / z_base) / n
    return complex(0, 0)


def _reduce_chain_two_port(chain_order, xfmr_positions, hv_bus_id, bus_a, bus_b,
                           bus_a_v, bus_b_v, base_mva):
    """[EE-10] Exact series two-port reduction of a chain containing ONE OR
    MORE cascaded transformers/autotransformers plus one or more cables,
    all sharing one branch (no bus between them) — replacing the old "sum
    every element's impedance, then apply ONE tap-ratio stamp to the total"
    approximation, which mis-refers a cable's impedance by up to t²
    whenever the cable sits on the tap-referred side of ANY transformer in
    the chain.

    This generalizes the original single-transformer reduction to N>=1
    cascaded units rather than special-casing N==1: each transformer
    contributes its OWN ideal-ratio pi-model stamp at its true chain
    position, using a LOCAL off-nominal ratio referred to the voltage zone
    immediately either side of IT — not one ratio for the whole chain. A
    zone bounded by a real bus (the chain's own bus_a/bus_b ends) uses that
    bus's actual voltage_kv; a zone between two internal chain nodes (no
    real bus — e.g. between transformer 1 and transformer 2) takes the
    nameplate voltage of the nearer transformer terminal, i.e. exactly the
    value a user would type into an explicit intermediate bus, so the
    lumped chain and an explicit-bus redraw are electrically identical
    (see test_ee10_n_port.py's cross-validation). `_walk_chain_zones` does
    this walk once and hands the per-element (t_m, orientation) / (v_kv)
    facts to `_kron_reduce_two_port`, the pure matrix-algebra core.

    For N==1 this degenerates bit-for-bit to the original formula: the
    chain's only transformer IS both the first and last, so its local zones
    are exactly bus_a_v and bus_b_v — the same two values (and the same
    division order) the old code used. TestReduceChainTwoPortMath pins this
    equivalence directly against the Kron-elimination core.

    Returns (y_eff, t_eff, hv_bus_id) matching the caller's existing tuple.
    """
    t_local, near_hv, zone_v = _walk_chain_zones(chain_order, bus_a_v, bus_b_v,
                                                 bus_a, bus_b)
    xfmr_set = set(xfmr_positions)
    cable_v_kv = {m: zone_v[m] for m in range(len(chain_order)) if m not in xfmr_set}
    xfmr_lv_kv = {m: zone_v[m] for m in xfmr_set}
    return _kron_reduce_two_port(chain_order, xfmr_set, t_local, near_hv,
                                  cable_v_kv, hv_bus_id, bus_a, bus_b, base_mva,
                                  xfmr_lv_kv=xfmr_lv_kv)


def _walk_chain_zones(chain_order, bus_a_v, bus_b_v, bus_a_id=None, bus_b_id=None):
    """Walk an electrically-ordered branch chain (bus_a → bus_b) tracking the
    nominal voltage zone each element sits in.

    Returns (t_local, near_hv, zone_v), keyed by chain index:
      t_local — transformer's own local off-nominal ratio
      near_hv — True if the transformer's HV winding faces the bus_a side
      zone_v  — a cable's zone voltage; for a transformer, the voltage of the
                zone on its LV side (the per-unit base its series impedance is
                referred to — see _get_impedance's v_lv_kv)

    A zone bounded by a real bus uses that bus's voltage_kv; a zone between
    two cascaded transformers takes the nearer transformer's far-side
    nameplate voltage (there is no bus to consult).

    Cable zones come from the element's POSITION in the chain, never from which
    walk-path happened to reach it: the chain seed is whichever element comes
    first in project.components, so path membership put every cable between a
    far-side seed and the transformer on the wrong side's base — a 0.4 kV cable
    referred to 11 kV, ~756× too little impedance, and a result that changed
    with the order components were drawn.

    bus_a_id / bus_b_id let a transformer with equal winding voltages be
    oriented by its drawn HV port (see _faces_hv) instead of walk order.
    """
    nbrs = _chain_neighbours(chain_order, bus_a_id, bus_b_id)
    xfmr_positions = [m for m, e in enumerate(chain_order)
                      if e.type in ("transformer", "autotransformer")]
    last_xfmr_pos = max(xfmr_positions) if xfmr_positions else -1
    t_local, near_hv, zone_v = {}, {}, {}
    v = bus_a_v  # nominal voltage of the zone the walk is currently in
    for m, elem in enumerate(chain_order):
        if m in xfmr_positions:
            v_hv = elem.props.get("voltage_hv_kv", 33)
            v_lv = elem.props.get("voltage_lv_kv", 11)
            tap_pct = elem.props.get("tap_percent", 0)
            nominal = v_hv / v_lv if v_lv > 0 else 1.0
            actual = nominal * (1 + tap_pct / 100)
            is_hv_near = _faces_hv(elem, v, *nbrs[m])
            # The zone AFTER this transformer: bus_b_v if it's the last
            # transformer in the chain (that zone is bounded by the real
            # bus_b, exactly like the legacy single-transformer code used
            # bus_b_v for every trailing cable, regardless of the
            # transformer's own nameplate) — otherwise the transformer's
            # own far-side nameplate voltage (no real bus there to consult).
            v_out = bus_b_v if m == last_xfmr_pos else (v_lv if is_hv_near else v_hv)
            v_hv_zone, v_lv_zone = (v, v_out) if is_hv_near else (v_out, v)
            base_ratio = v_hv_zone / v_lv_zone if v_lv_zone > 0 else 1.0
            t_local[m] = actual / base_ratio
            near_hv[m] = is_hv_near
            zone_v[m] = v_lv_zone
            v = v_out
        else:  # cable — zone-invariant, takes whatever zone it sits in
            zone_v[m] = v
    return t_local, near_hv, zone_v


def _cable_chain_zone_kv(chain_order, bus_a_v, bus_b_v):
    """Voltage zone of a chain with no transformer: its buses' common
    voltage. When the two disagree (a drawing error), the bus nearer the
    first cable's own rating, the higher on a tie — fixed by the network,
    not by which end the walk reached first."""
    if abs(bus_a_v - bus_b_v) <= 1e-9 * max(1.0, bus_a_v, bus_b_v):
        return bus_a_v
    rated = next((_prop_float(e.props, "voltage_kv", 0.0) for e in chain_order
                  if e.type == "cable" and _prop_float(e.props, "voltage_kv", 0.0) > 0), 0.0)
    if rated > 0:
        da, db = abs(bus_a_v - rated), abs(bus_b_v - rated)
        if abs(da - db) > 1e-9 * rated:
            return bus_a_v if da < db else bus_b_v
    return max(bus_a_v, bus_b_v)


def chain_order_from_paths(path_a, path_b):
    """Electrically-ordered chain (bus_a → bus_b) from _find_bus_paths' two
    walks: path_a runs seed→bus_a and path_b seed→bus_b, so the chain is
    reversed(path_a) + path_b with the shared seed deduplicated."""
    seen, order = set(), []
    for e in list(reversed(path_a)) + list(path_b):
        if e.id not in seen:
            seen.add(e.id)
            order.append(e)
    return order


def chain_element_zones(chain_order, bus_a_v, bus_b_v, bus_a_id=None, bus_b_id=None):
    """{element_id: zone voltage_kv} for every element of an ordered chain —
    a cable's own zone, and a transformer's LV-side zone. These are the
    per-unit bases the impedances must be referred to: pass a cable's as
    _get_impedance(v_kv=…) and a transformer's as _get_impedance(v_lv_kv=…).
    Shared by every engine that builds branch chains (load flow, unbalanced,
    harmonics, network reduction) so they agree on one zone rule."""
    _t, _nh, zone_v = _walk_chain_zones(chain_order, bus_a_v, bus_b_v,
                                        bus_a_id, bus_b_id)
    return {e.id: zone_v[m] for m, e in enumerate(chain_order)}


def element_impedance_in_zone(elem, base_mva, zones):
    """Series impedance of a chain element on its zone base (see
    chain_element_zones): cables at their zone voltage, transformers re-based
    to their LV zone."""
    if elem.type in ("transformer", "autotransformer"):
        return _get_impedance(elem, base_mva, v_lv_kv=zones.get(elem.id))
    return _get_impedance(elem, base_mva, v_kv=zones.get(elem.id))


def _kron_reduce_two_port(chain_order, xfmr_set, t_local, near_hv, cable_v_kv,
                          hv_bus_id, bus_a, bus_b, base_mva, xfmr_lv_kv=None):
    """[EE-10] Pure Kron-elimination core for `_reduce_chain_two_port` —
    takes each element's already-resolved local two-port facts (transformer
    ratio + HV orientation, or cable zone voltage) and does the matrix
    algebra only, so the reduction itself is unit-testable independent of
    how those facts were derived (TestReduceChainTwoPortMath drives it
    directly with hand-picked values).

    Builds a local admittance matrix over the chain's own internal nodes
    (node 0 = bus_a, ..., node k = bus_b, one node per element junction),
    stamping each transformer as its own ideal-ratio pi-model and each
    cable as a plain series admittance at its assigned zone base, then
    eliminates every internal node via Kron reduction (Gaussian elimination
    of a passive node with no independent injection — exact, not an
    approximation, since no load/generation sits on an internal chain node
    by construction, for any number of internal nodes).

    The resulting exact 2x2 boundary admittance block is always re-
    expressible in the SAME (y, t, hv_bus) canonical pi-model form the
    caller already stamps into the global Y-bus — a chain with no shunt
    elements at its internal nodes is, from the outside, indistinguishable
    from "one ideal transformer + one lumped series admittance" regardless
    of how many real transformers it cascades — so no downstream consumer
    (branch-flow reporting, per-element loss-share) needs to change.
    """
    k = len(chain_order)
    Yl, _stamps = _chain_local_y(chain_order, xfmr_set, t_local, near_hv,
                                 cable_v_kv, base_mva, xfmr_lv_kv)

    # Kron-reduce out every internal node (1..k-1), keeping {0, k}.
    for internal in range(1, k):
        piv = Yl[internal, internal]
        if abs(piv) < 1e-15:
            continue  # degenerate — shouldn't occur given the y-floor above
        row = Yl[internal, :].copy()
        col = Yl[:, internal].copy()
        Yl -= np.outer(col, row) / piv
        Yl[internal, :] = 0
        Yl[:, internal] = 0

    a, b, c = Yl[0, 0], Yl[k, k], -Yl[0, k]
    if abs(c) < 1e-15:
        # No coupling survived reduction (shouldn't occur for a connected
        # chain) — fall back to a unity-ratio direct sum.
        y_eff = a if abs(a) > 1e-15 else complex(0, -1e6)
        return y_eff, 1.0, None
    # Same canonical form as the caller's stamp: HV-side diagonal carries
    # y/t², LV-side carries y bare — so y_eff reads straight off whichever
    # diagonal entry is the LV side, and t_eff = y_eff / c.
    y_eff = b if hv_bus_id == bus_a else a
    t_eff = y_eff / c
    t_eff = t_eff.real  # off-nominal ratio is a pure real scalar (no phase
                        # shift possible from real series impedances) —
                        # any imaginary residue is floating-point noise.
    return y_eff, t_eff, hv_bus_id


def _chain_local_y(chain_order, xfmr_set, t_local, near_hv, cable_v_kv, base_mva,
                   xfmr_lv_kv=None):
    """Admittance matrix over a chain's own nodes (node 0 = bus_a, node m+1
    after element m, node k = bus_b): each transformer its ideal-ratio
    pi-model, each cable a series admittance at its zone base. Returns
    (Yl, stamps) with stamps[m] = (y, t, from_node, to_node) — t None for a
    cable, and for a transformer from_node is its HV node, to_node its LV
    node."""
    k = len(chain_order)
    Yl = np.zeros((k + 1, k + 1), dtype=complex)

    def _series_y(z):
        if abs(z) > 1e-15:
            return 1.0 / z
        return complex(0, -1e6)

    stamps = []
    for m, elem in enumerate(chain_order):
        na, nb = m, m + 1
        if m in xfmr_set:
            t = t_local[m]
            y_t = _series_y(_get_impedance(
                elem, base_mva, v_lv_kv=(xfmr_lv_kv or {}).get(m)))
            hv_node, lv_node = (na, nb) if near_hv[m] else (nb, na)
            Yl[hv_node, hv_node] += y_t / (t * t)
            Yl[lv_node, lv_node] += y_t
            Yl[hv_node, lv_node] -= y_t / t
            Yl[lv_node, hv_node] -= y_t / t
            stamps.append((y_t, t, hv_node, lv_node))
        else:  # cable
            v_kv = cable_v_kv[m]
            z_base = (v_kv ** 2) / base_mva if v_kv > 0 else 1.0
            r = elem.props.get("r_per_km", 0.1) * elem.props.get("length_km", 1)
            x = elem.props.get("x_per_km", 0.08) * elem.props.get("length_km", 1)
            n = max(1, int(elem.props.get("num_parallel", 1)))
            y_c = _series_y(complex(r / z_base, x / z_base) / n)
            Yl[na, na] += y_c
            Yl[nb, nb] += y_c
            Yl[na, nb] -= y_c
            Yl[nb, na] -= y_c
            stamps.append((y_c, None, na, nb))
    return Yl, stamps


def chain_element_currents_a(chain_order, bus_a_id, bus_b_id, bus_a_v, bus_b_v,
                             base_mva, v_a, v_b):
    """{element_id: current in A} for every element of an ordered chain,
    given the solved complex voltages (pu) of its two end buses.

    A chain with no bus inside it is stamped as one equivalent branch, whose
    current is only known at its two ends; with cascaded transformers on
    different taps the current changes at every ratio, so one end's figure is
    wrong for the rest (a step-up / step-down link with taps +2.5 % and −5 %
    reported the step-down unit at the step-up unit's 92 % instead of 85 %).
    The internal node voltages follow exactly from the end voltages (the
    nodes carry no injection): Y_II·V_I = −Y_IB·V_B. A cable reports its
    series current at its zone voltage, a transformer the current in its LV
    winding at its LV zone voltage."""
    t_local, near_hv, zone_v = _walk_chain_zones(chain_order, bus_a_v, bus_b_v,
                                                 bus_a_id, bus_b_id)
    xfmr_set = {m for m, e in enumerate(chain_order)
                if e.type in ("transformer", "autotransformer")}
    cable_v = {m: zone_v[m] for m in range(len(chain_order)) if m not in xfmr_set}
    xfmr_lv = {m: zone_v[m] for m in xfmr_set}
    Yl, stamps = _chain_local_y(chain_order, xfmr_set, t_local, near_hv, cable_v,
                                base_mva, xfmr_lv)
    k = len(chain_order)
    vn = np.zeros(k + 1, dtype=complex)
    vn[0], vn[k] = v_a, v_b
    if k > 1:
        rhs = -(Yl[1:k, 0] * v_a + Yl[1:k, k] * v_b)
        try:
            vn[1:k] = np.linalg.solve(Yl[1:k, 1:k], rhs)
        except np.linalg.LinAlgError:
            return {}
    out = {}
    for m, elem in enumerate(chain_order):
        y, t, n1, n2 = stamps[m]
        if t is None:
            i_pu = y * (vn[n1] - vn[n2])
        else:
            i_pu = y * vn[n2] - (y / t) * vn[n1]   # into the LV winding
        kv = zone_v[m]
        out[elem.id] = (abs(i_pu) * base_mva * 1000 / (math.sqrt(3) * kv)
                        if kv > 0 else 0.0)
    return out


def _get_chain_turns_ratio(elems, bus_a_id, bus_b_id, components):
    """Off-nominal turns ratio of a branch chain between two buses.

    Uses the standard transformer model where the tap is on the HV side.
    The turns ratio t accounts for both tap position and any mismatch between
    transformer rated voltages and bus base voltages.

    [EE-2] A chain may contain MORE THAN ONE transformer (cascaded units
    drawn without a bus between them). The chain ratio is the PRODUCT of
    every transformer's oriented ratio, walked in ELECTRICAL ORDER while
    tracking the running voltage zone. The previous implementation returned
    on the first transformer found, so a 33/11 + 11/0.4 cascade got a single
    unit's ratio — wrong by the other unit's full ratio (×27.5) — and
    produced a numerically converged but physically meaningless solution.
    Callers should pass `elems` as an electrically-ordered list from bus_a
    to bus_b (a dict, in whatever order, is accepted for single-transformer
    chains, e.g. the OLTC regulated-bus lookup).

    Returns (t, hv_bus_id) where t is the per-unit turns ratio expressed from
    hv_bus_id — the bus on the HV side of the first transformer met from
    bus_a (identical to the legacy convention for single-transformer chains)
    — or (1.0, None) if the chain has no transformer.
    """
    ordered = list(elems.values()) if isinstance(elems, dict) else list(elems)
    xfmrs = [e for e in ordered if e.type in ("transformer", "autotransformer")]
    if not xfmrs:
        return 1.0, None

    bus_a_comp = components.get(bus_a_id)
    bus_b_comp = components.get(bus_b_id)
    bus_a_v = bus_a_comp.props.get("voltage_kv", 11) if bus_a_comp else 11
    bus_b_v = bus_b_comp.props.get("voltage_kv", 11) if bus_b_comp else 11

    def _winding(e):
        v_hv = e.props.get("voltage_hv_kv", 33)
        v_lv = e.props.get("voltage_lv_kv", 11)
        tap_pct = e.props.get("tap_percent", 0)
        nominal = v_hv / v_lv if v_lv > 0 else 1.0
        return v_hv, v_lv, nominal * (1 + tap_pct / 100)

    # The tap-side bus: whichever bus faces the FIRST transformer's HV winding
    # (walked from bus_a, tracking the voltage zone).
    nbrs = {e.id: nb for e, nb in zip(ordered, _chain_neighbours(ordered, bus_a_id, bus_b_id))}
    v = bus_a_v
    hv_bus_id = None
    for e in ordered:
        if e.type not in ("transformer", "autotransformer"):
            continue
        v_hv, v_lv, _actual = _winding(e)
        near_is_hv = _faces_hv(e, v, *nbrs[e.id])
        if hv_bus_id is None:
            hv_bus_id = bus_a_id if near_is_hv else bus_b_id
        v = v_lv if near_is_hv else v_hv

    # Accumulate the oriented ratio product walking FROM the tap-side bus, so
    # single-transformer chains reproduce the legacy arithmetic exactly.
    if hv_bus_id == bus_a_id:
        seq, start_v, end_v, fwd = ordered, bus_a_v, bus_b_v, True
    else:
        seq, start_v, end_v, fwd = list(reversed(ordered)), bus_b_v, bus_a_v, False
    v = start_v
    ratio = 1.0
    for e in seq:
        if e.type not in ("transformer", "autotransformer"):
            continue
        v_hv, v_lv, actual = _winding(e)
        prev_id, next_id = nbrs[e.id]
        if _faces_hv(e, v, *((prev_id, next_id) if fwd else (next_id, prev_id))):
            ratio *= actual       # stepping down through this unit
            v = v_lv
        else:
            ratio /= actual       # stepping up through this unit
            v = v_hv

    base_ratio = start_v / end_v if end_v > 0 else 1.0
    t = ratio / base_ratio if base_ratio > 0 else 1.0
    return t, hv_bus_id


def _xfmr_loading_pct(tx, i_lv_amps):
    """Transformer loading % as a CURRENT ratio — LV winding current over its
    rated current S_r / (√3·U_rLV) (IEC 60076-7 load factor K). An S/S_r ratio
    equals it only while the terminal sits at nameplate voltage: it under-reads
    at a depressed bus, and on a unit whose nameplate differs from its bus
    (33/11.5 kV on an 11 kV bus)."""
    rated = _prop_float(tx.props, "rated_mva", 10)
    u_lv = min(_prop_float(tx.props, "voltage_hv_kv", 11),
               _prop_float(tx.props, "voltage_lv_kv", 0.42))
    if rated <= 0 or u_lv <= 0:
        return 0.0
    return i_lv_amps / (rated * 1000 / (math.sqrt(3) * u_lv)) * 100


def _utility_loading_base_mva(util):
    """Denominator for utility 'loading %' annotations.

    Uses a rated/contracted MVA prop when present; falls back to fault_mva.
    Loading vs fault level is only indicative — fault_mva is a short-circuit
    capacity, not a supply rating.
    """
    return (util.props.get("rated_mva", 0)
            or util.props.get("contract_mva", 0)
            or util.props.get("fault_mva", 500))


def _pf_limited_output(p_avail, pf, s_rated):
    """(P, Q) of a converter source at a fixed power factor, P-priority.

    Real power follows the resource (irradiance / wind), and the converter adds
    Q = P·tan φ on top — a PF below unity does not throw real power away. Only
    when P and Q together would exceed the kVA rating is the output held on the
    rating circle at the set PF (P = S·|pf|). [P3] Signed pf: a negative pf
    absorbs (leading) vars, matching _inverter_discharge_q and the UI range.
    """
    apf = min(1.0, abs(pf)) or 1.0
    sin_phi = math.sqrt(max(0.0, 1 - apf ** 2)) * (-1.0 if pf < 0 else 1.0)
    s = p_avail / apf
    if s_rated > 0 and s > s_rated:
        s = s_rated
    return s * apf, s * sin_phi


def _source_output_mva(comp):
    """Return (p_mw, q_mvar, s_mva, rated_mva) for a directly-connected source component."""
    if comp.type == "generator":
        rated = comp.props.get("rated_mva", 10)
        pf = comp.props.get("power_factor", 0.85)
        p = rated * pf
        q = rated * math.sqrt(max(0.0, 1 - pf ** 2))
        return p, q, rated, rated
    elif comp.type == "solar_pv":
        rated_kw = comp.props.get("rated_kw", 100)
        n_inv = comp.props.get("num_inverters", 1)
        eff = comp.props.get("inverter_eff", 0.97)
        pf = comp.props.get("power_factor", 1.0)
        irr = comp.props.get("irradiance_pct", 100) / 100.0
        # rated_kw is ONE inverter's AC nameplate, so it IS the full-sun AC
        # capacity — dividing by the DC→AC efficiency let a 100 kW inverter
        # export 103 kW.
        rated_full = rated_kw * n_inv / 1000
        if str(comp.props.get("pv_array_mode", "rated")) == "array":
            # Array mode: output follows the DC array (panels × strings) at
            # the modelled irradiance, converted DC→AC at the inverter
            # efficiency and clipped at the inverter's AC nameplate — an
            # oversized array (DC/AC > 1) clips near full sun.
            dc_kw = (float(comp.props.get("pv_panel_w", 550) or 0)
                     * max(1, int(comp.props.get("pv_panels_per_string", 1) or 1))
                     * max(1, int(comp.props.get("pv_strings", 1) or 1))) / 1000
            p_avail = min(dc_kw * irr * eff, rated_kw) * n_inv / 1000
        else:
            p_avail = rated_full * irr
        if _inverter_var_mode(comp) == "unity":
            pf = 1.0   # 'Unity (no vars)' overrides the power factor
        p, q = _pf_limited_output(p_avail, pf, rated_full)
        return p, q, math.hypot(p, q), rated_full
    elif comp.type == "wind_turbine":
        rated = comp.props.get("rated_mva", 2.0)
        n_turb = comp.props.get("num_turbines", 1)
        pf = comp.props.get("power_factor", 0.95)
        wind_pct = comp.props.get("wind_speed_pct", 100) / 100.0
        rated_full = rated * n_turb
        p, q = _pf_limited_output(rated_full * wind_pct, pf, rated_full)
        return p, q, math.hypot(p, q), rated_full
    elif comp.type == "battery":
        # Available output only in explicit 'discharging' mode; auto-mode
        # storage is dispatched by the battery pass, not the merit order
        rated_mva = float(comp.props.get("rated_kva", 100) or 0) / 1000
        bp = _battery_params(comp)
        if bp and bp["mode"] == "discharging" and bp["can_discharge"]:
            return bp["max_discharge_mw"], 0.0, bp["max_discharge_mw"], rated_mva
        return 0.0, 0.0, 0.0, rated_mva
    return 0.0, 0.0, 0.0, 0.0


def _inverter_var_mode(comp):
    """Reactive-control mode for a grid-following storage inverter (battery or
    hybrid PV). The inverter's AC side is decoupled from its DC source, so it can
    supply/absorb reactive power up to its kVA rating whether the energy comes
    from the PV array or the battery:
      • 'power_factor' (default) — follow the inverter's set power factor,
        bounded by the kVA circle √(S²−P²);
      • 'voltage' — regulate the bus voltage (a PV bus) up to that circle;
      • 'unity' — inject no reactive (legacy behaviour).
    """
    return str(comp.props.get("var_mode", "power_factor") or "power_factor").lower()


def _inverter_rating_mva(comp):
    """Apparent-power (kVA) rating of a storage/PV inverter, MVA — the radius of
    its reactive capability circle."""
    if comp.type == "battery":
        return float(comp.props.get("rated_kva", 100) or 0) / 1000
    if comp.type == "solar_pv":
        rated_kw = float(comp.props.get("rated_kw", 100) or 0)
        n_inv = max(1, int(comp.props.get("num_inverters", 1) or 1))
        return rated_kw * n_inv / 1000   # rated_kw is the AC (kVA) nameplate
    return 0.0


def _inverter_discharge_q(comp, p_dis, p_already, q_already):
    """Reactive (MVAr) a storage inverter injects for its battery discharge in
    power-factor mode, bounded by the kVA circle it shares with any PV real
    output already committed (`p_already`/`q_already`). Voltage/unity modes inject
    none here (voltage regulation is handled as a PV bus in the solver loop).

    [P3] Signed pf, matching the q_min/q_max "under-excited (absorbs vars)"
    convention used for the generator capability box elsewhere in this module:
    a positive pf supplies (lagging) vars, a negative pf absorbs (leading)
    them — consistent with the field's UI range (-1..1) and the var_mode
    tooltip's "supply/absorb reactive power" promise.
    """
    if _inverter_var_mode(comp) != "power_factor":
        return 0.0
    pf = float(comp.props.get("power_factor", 1.0) or 1.0)
    if abs(pf) <= 0 or abs(pf) >= 1:
        return 0.0
    q_target = p_dis * math.sqrt(max(0.0, 1 - pf ** 2)) / abs(pf)
    if pf < 0:
        q_target = -q_target
    s_rated = _inverter_rating_mva(comp)
    p_total = abs(p_already) + p_dis
    q_room = max(0.0, math.sqrt(max(0.0, s_rated ** 2 - p_total ** 2)) - abs(q_already))
    return max(-q_room, min(q_target, q_room))


def sync_motor_q_sign(props) -> float:
    """[MG5] Sign of a synchronous motor's reactive DRAW: +1 lagging (absorbs
    vars, like an induction motor), −1 leading (over-excited — supplies vars).

    ``power_factor`` is a magnitude, so the direction needs its own prop,
    ``pf_mode``. The engine always read it as lagging, while the UI documents
    the default 0.9 as LEADING — the usual rating for a synchronous motor, and
    its whole point for power-factor correction — so every such motor had the
    wrong-signed Q. New motors carry ``pf_mode: 'leading'``; a motor saved
    before the prop existed keeps the old lagging reading (results unchanged)
    and the load flow warns about it."""
    mode = str((props or {}).get("pf_mode", "lagging") or "lagging").lower()
    return -1.0 if mode == "leading" else 1.0


def _connected_bus_loads(project: ProjectData, include_vfd: bool = False) -> dict:
    """Per-bus local load ``{bus_id: (p_mw, q_mvar)}``, gathered exactly as
    ``run_load_flow`` does (P = rated·pf·df, Q = rated·√(1−pf²)·df; induction
    motors on the S = kW/(η·pf) convention). Buses with no local load are
    omitted. Synthetic load-terminal buses are included so a load wired behind
    a cable is still counted; their id carries the synthetic prefix (see
    ``is_synthetic_bus``). Capacitor banks are excluded — they are voltage-
    dependent Q *sources* ([EE-9]), not load demand.
    """
    project = insert_implicit_load_buses(insert_junction_buses(project))
    components = {c.id: c for c in project.components}
    adjacency = {}
    for w in project.wires:
        adjacency.setdefault(w.fromComponent, []).append(w.toComponent)
        adjacency.setdefault(w.toComponent, []).append(w.fromComponent)
    buses = [c for c in project.components
             if c.type in ("bus", "distribution_board")
             and str(c.props.get("system", "ac")).lower() != "dc"]
    loads = {}
    for bus in buses:
        p = q = 0.0
        if bus.type == "distribution_board":
            rated = bus.props.get("rated_kva", 100) / 1000
            pf = bus.props.get("power_factor", 0.85)
            df = bus.props.get("demand_factor", 1.0)
            p += rated * pf * df
            q += rated * math.sqrt(max(0.0, 1 - pf ** 2)) * df
        for comp in _find_components_at_bus(bus.id, adjacency, components):
            if comp.type == "static_load":
                rated = comp.props.get("rated_kva", 100) / 1000
                pf = comp.props.get("power_factor", 0.85)
                df = comp.props.get("demand_factor", 1.0)
                p += rated * pf * df
                q += rated * math.sqrt(max(0.0, 1 - pf ** 2)) * df
            elif comp.type == "motor_induction":
                rated_kw = comp.props.get("rated_kw", 200)
                eff = comp.props.get("efficiency", 0.93)
                pf = comp.props.get("power_factor", 0.85)
                df = comp.props.get("demand_factor", 1.0)
                rated_mva = (rated_kw / (eff * pf * 1000) if pf > 0
                             else rated_kw / (eff * 1000))
                p += rated_mva * pf * df
                q += rated_mva * math.sqrt(max(0.0, 1 - pf ** 2)) * df
            elif comp.type == "motor_synchronous":
                rated_kva = comp.props.get("rated_kva", 500)
                pf = comp.props.get("power_factor", 0.9)
                df = comp.props.get("demand_factor", 1.0)
                p += (rated_kva / 1000) * pf * df
                q += (sync_motor_q_sign(comp.props) * (rated_kva / 1000)
                      * math.sqrt(max(0.0, 1 - pf ** 2)) * df)   # [MG5]
            elif comp.type == "vfd" and include_vfd:
                # [VS1] a VFD is a load in the solver (shaft kW ÷ efficiency at
                # its displacement pf). The public MW/Mvar helpers below ask
                # for it (P-V sweep, contingency lost load); the private
                # callers (filter default size, transient-stability netting)
                # keep their reviewed behaviour.
                eff = comp.props.get("efficiency", 0.96) or 0.96
                load = float(comp.props.get("load_pct", 100) or 0) / 100.0
                dpf = float(comp.props.get("displacement_pf", 0.98) or 0.98)
                df = comp.props.get("demand_factor", 1.0)
                p_mw = comp.props.get("rated_kw", 200) * load / (eff * 1000)
                q_mvar = (p_mw * math.sqrt(max(0.0, 1 - dpf ** 2)) / dpf
                          if dpf > 0 else 0.0)
                p += p_mw * df
                q += q_mvar * df
        if abs(p) > 1e-12 or abs(q) > 1e-12:
            loads[bus.id] = (p, q)
    return loads


def connected_bus_loads_mw(project: ProjectData) -> dict:
    """Per-bus local real load (MW), gathered exactly as ``run_load_flow`` does.

    Returns ``{bus_id: p_mw}`` (buses with no local load are omitted). Shared by
    the voltage-stability engine (total demand for the P-V x-axis) and the
    contingency engine (load lost when a bus de-energizes), so both agree with
    the solver's own load model.
    """
    return {bid: pq[0]
            for bid, pq in _connected_bus_loads(project, include_vfd=True).items()
            if abs(pq[0]) > 1e-12}


def connected_bus_loads_mvar(project: ProjectData) -> dict:
    """[EE-R2-2] Per-bus local reactive load (MVAr) — the Q sibling of
    ``connected_bus_loads_mw``, on the same walker and load model. Lets result
    consumers convert a net-injection Q figure back to source/condenser output
    (condenser Q = net injection + local Q load).
    """
    return {bid: pq[1]
            for bid, pq in _connected_bus_loads(project, include_vfd=True).items()
            if abs(pq[1]) > 1e-12}


def _assess_solution(bus_results, converged, iterations, reason="", oscillation_hint=""):
    """Classify a load-flow solution beyond raw convergence, and produce any
    solution-level warnings. Returns (quality: str, warnings: list).

    Three failure modes the raw `converged` flag alone hides:
      • a singular / near-singular Jacobian — a structurally under-determined
        network (a subnetwork with no voltage reference) or an operating point
        exactly on the voltage-collapse boundary; caught and named, never left
        as an unhandled solver error (`reason == "singular_jacobian"`);
      • non-convergence — surfaced with an actionable message (an infeasible
        operating point, i.e. load beyond the loadability limit / collapse,
        looks the same to the solver as any other divergence); [P4] when the
        run's reactive-limit units flipped clamp state repeatedly beforehand
        (`oscillation_hint`, built by the caller from `CLAMP_FLIP_LATCH`
        activity), that is named as the likely cause instead of leaving the
        generic loadability message to misdirect a case that a wider Q range
        would actually fix;
      • a converged but implausibly low-voltage root — a mathematically valid
        power-flow solution on the lower P-V branch that must not be handed back
        as a normal operating point (the "clean-looking but wrong" case).
    """
    if not converged:
        if reason == "singular_jacobian":
            return "non_converged", [LoadFlowWarning(
                elementId="", element_name="Load Flow",
                message=("Load flow could not solve: the system Jacobian is "
                         "singular. The network is structurally under-determined "
                         "(a subnetwork with no voltage reference / all-swing "
                         "island) or sitting exactly on the voltage-collapse "
                         "boundary. Check that every energized island has one "
                         "swing/reference source and is not loaded to its "
                         "collapse point."))]
        if oscillation_hint:
            return "non_converged", [LoadFlowWarning(
                elementId="", element_name="Load Flow",
                message=(f"Load flow did not converge after {iterations} iterations — "
                         f"results are unreliable. Reactive-limit clamp/revert "
                         f"oscillation was observed during the solve ({oscillation_hint}) "
                         "and is the likely cause, not a loadability/collapse limit: "
                         "the unit kept hunting between voltage-regulating and "
                         "clamped-Q states without settling. Widen its Q range, "
                         "check its voltage setpoint against the network it's "
                         "regulating, or fix its output at a known value."))]
        return "non_converged", [LoadFlowWarning(
            elementId="", element_name="Load Flow",
            message=(f"Load flow did not converge after {iterations} iterations — "
                     "results are unreliable. The operating point may be "
                     "infeasible: load beyond the network's loadability limit "
                     "(voltage collapse), a source too weak for the demand, or an "
                     "overloaded transformer. Check source strength, transformer "
                     "ratings and total load."))]

    lows = [(bid, b) for bid, b in bus_results.items()
            if getattr(b, "energized", True) and 1e-6 < b.voltage_pu < V_IMPLAUSIBLE_PU]
    if lows:
        worst_id, worst = min(lows, key=lambda kv: kv[1].voltage_pu)
        extra = (f" ({len(lows)} energized buses below {V_IMPLAUSIBLE_PU:.2f} p.u.)"
                 if len(lows) > 1 else "")
        return "low_voltage_root", [LoadFlowWarning(
            elementId=worst_id, element_name=worst.bus_name,
            message=(f"Converged to an implausibly low voltage — {worst.voltage_pu:.3f} "
                     f"p.u. at '{worst.bus_name}'{extra}. This is almost certainly the "
                     "low-voltage/collapse root or an infeasible operating point, not a "
                     "normal operating solution. Verify source strength and loading; the "
                     "network may be past its loadability limit."))]

    out = []
    advisories = [(bid, b) for bid, b in bus_results.items()
                  if getattr(b, "energized", True)
                  and V_IMPLAUSIBLE_PU <= b.voltage_pu < V_ADVISORY_PU]
    if advisories:
        worst_id, worst = min(advisories, key=lambda kv: kv[1].voltage_pu)
        extra = (f" ({len(advisories)} energized buses below {V_ADVISORY_PU:.2f} p.u.)"
                 if len(advisories) > 1 else "")
        out.append(LoadFlowWarning(
            elementId=worst_id, element_name=worst.bus_name,
            message=(f"Advisory: '{worst.bus_name}' converged at {worst.voltage_pu:.3f} "
                     f"p.u.{extra} — below typical operating range (~0.9-1.1 p.u.), though "
                     f"above the {V_IMPLAUSIBLE_PU:.2f} p.u. floor this tool treats as an "
                     "implausible/collapse root. Usually a genuinely weak feeder or heavy "
                     "loading; verify source strength if unexpected.")))

    highs = [(bid, b) for bid, b in bus_results.items()
             if getattr(b, "energized", True) and b.voltage_pu > V_HIGH_ADVISORY_PU]
    if highs:
        worst_id, worst = max(highs, key=lambda kv: kv[1].voltage_pu)
        extra = (f" ({len(highs)} energized buses above {V_HIGH_ADVISORY_PU:.2f} p.u.)"
                 if len(highs) > 1 else "")
        out.append(LoadFlowWarning(
            elementId=worst_id, element_name=worst.bus_name,
            message=(f"Over-voltage: '{worst.bus_name}' converged at {worst.voltage_pu:.3f} "
                     f"p.u.{extra} — above the typical operating range (~0.9-1.1 p.u.). "
                     "Check capacitor banks on lightly loaded feeders, source voltage "
                     "setpoints and transformer taps.")))

    return "ok", out


def run_load_flow(project: ProjectData, method: str = "newton_raphson",
                  include_synthetic: bool = False,
                  _regulate: bool = True) -> LoadFlowResults:
    """Run load flow analysis.

    include_synthetic: keep auto-inserted load-terminal buses (see
    insert_implicit_load_buses) in the results. Off by default so they stay
    invisible to the UI/reports; motor-starting turns it on to read the motor
    terminal voltage.

    _regulate: when True (default), on-load tap changers of regulating
    autotransformers are iterated to hold their target voltage before the final
    solve. Set False internally to break the tap-solve recursion.
    """
    # Cables of single-phase boards at their phase + neutral equivalent
    # (single_phase.py; the project itself when there are none, idempotent).
    from .single_phase import refer_single_phase, true_amps
    # Housing units at their group's demand, each cable corrected to its own
    # number of units (housing.py; nothing without a group board).
    from .housing import refer_housing
    project, _housing = refer_housing(project)
    project, _single_phase = refer_single_phase(project)
    # A node at every cable tee / joint the drawing left without a bus, so no
    # series element is shared between two chains (idempotent).
    project = insert_junction_buses(project)
    # Give any load wired behind a cable/transformer a terminal bus so its
    # demand is modelled instead of silently dropped (idempotent).
    project = insert_implicit_load_buses(project)
    # Expand 3-winding autotransformers into a star node + three 2-winding legs
    # (idempotent) so the standard branch machinery handles them.
    project = _expand_three_winding(project)
    # Re-hang each weak-grid utility behind its Thevenin source impedance
    # (idempotent; no-op unless a utility opts in via lf_grid_model).
    project, grid_impedance_warnings = _insert_grid_source_impedance(project)
    # Record each transformer's drawn HV port so a unit with equal winding
    # voltages is oriented by its ports, not by wire order (idempotent).
    project = tag_transformer_hv_ports(project)
    # Iterate OLTC taps of regulating transformers/autotransformers to their
    # setpoint (standard 2-winding units regulate the same way — the tap sits
    # on the HV winding in both models).
    oltc_warnings = []
    if _regulate:
        regulators = [c for c in project.components
                      if c.type in ("transformer", "autotransformer")
                      and str(c.props.get("tap_mode", "fixed") or "fixed").lower() == "regulating"]
        if regulators:
            project = _run_oltc(project, method, regulators,
                                warnings=oltc_warnings)
    base_mva = project.baseMVA
    components = {c.id: c for c in project.components}
    wires = project.wires

    # Build bus list and index.
    # A distribution_board is modelled as a bus-like node: it is a busbar that
    # carries its own lumped load AND passes current through (in→out) to any
    # sub-board it feeds. Without this, a board blocks every network walk, so a
    # feeder cable to a sub-board never becomes a branch and the sub-board's
    # demand vanishes from the solution (see EE-1).
    buses = [c for c in project.components
             if c.type in ("bus", "distribution_board")
             and str(c.props.get("system", "ac")).lower() != "dc"]
    if not buses:
        return LoadFlowResults(
            buses={}, branches=[], converged=False, iterations=0, method=method
        )

    n = len(buses)
    if n > MAX_DENSE_BUSES:
        raise ValueError(
            f"Network has {n} buses; the load-flow solver is limited to {MAX_DENSE_BUSES}.")
    bus_idx = {b.id: i for i, b in enumerate(buses)}

    # Build adjacency
    adjacency = {}
    for w in wires:
        adjacency.setdefault(w.fromComponent, []).append(w.toComponent)
        adjacency.setdefault(w.toComponent, []).append(w.fromComponent)

    # Port-aware adjacency: (component_id, port_id) -> [neighbor_ids]. Used to
    # orient a standalone cable branch by its own from/to ports (see the cable
    # branch emission below), so reported flow direction is deterministic.
    adjacency_ports = {}
    for w in wires:
        adjacency_ports.setdefault((w.fromComponent, w.fromPort), []).append(w.toComponent)
        adjacency_ports.setdefault((w.toComponent, w.toPort), []).append(w.fromComponent)

    # Build bus groups (bus + reachable transparent elements)
    bus_of = _build_bus_groups(buses, adjacency, components, bus_idx)

    # Build Y-bus admittance matrix
    Y = np.zeros((n, n), dtype=complex)

    # ── Find all branch chains between buses ──
    # A chain is a series path of cables/transformers (with transparent elements)
    # between two buses. Series impedances are summed.
    processed_chains = set()  # frozenset of element IDs to avoid duplicates
    multi_xfmr_chain_warnings = []  # [EE-2] cascaded transformers in one chain
    input_warnings = []  # [EE-8] bad user props clamped instead of crashing
    from .line_geometry import disclosure as _line_disclosure
    for _cid, _cname, _msg, _attn in _line_disclosure(project.components):
        if _attn:
            input_warnings.append(LoadFlowWarning(elementId=_cid, element_name=_cname, message=_msg))
    from .conductor_temp import missing_conductor_notes   # [O4]
    for _cid, _cname, _msg in missing_conductor_notes(project.components):
        input_warnings.append(LoadFlowWarning(elementId=_cid, element_name=_cname, message=_msg))
    branch_chains = []  # list of (elements_dict, bus_a, bus_b, admittance)
    chain_order_of = {}  # frozenset(element ids) -> electrically ordered chain
    tee_warned = set()  # elements already named in an unresolved-tee warning

    def _load_pf(pf, comp_name):
        """[EE-8] Clamp a load power factor into (0, 1].

        A pf > 1 (bad user input) previously raised an unhandled
        ``math domain error`` from √(1−pf²) → HTTP 500 for the whole study;
        now it is clamped with a per-component warning.
        """
        try:
            pf = float(pf)
        except (TypeError, ValueError):
            return 0.85
        if 0.0 < pf <= 1.0:
            return pf
        clamped = 1.0 if pf > 1.0 else 0.85
        input_warnings.append(LoadFlowWarning(
            elementId="", element_name=str(comp_name),
            message=(f"'{comp_name}': power factor {pf:g} is outside (0, 1] "
                     f"— clamped to {clamped:g} for this study.")))
        return clamped

    for comp in project.components:
        if comp.type not in ("cable", "transformer", "autotransformer"):
            continue
        if comp.id in bus_of:
            continue  # Inside a bus group — shouldn't happen

        # Check if already processed as part of another chain
        if comp.id in {eid for chain_key in processed_chains for eid in chain_key}:
            continue

        # Find buses reachable from this element (walking through everything)
        results = _find_bus_paths(comp.id, adjacency, components, bus_of)

        if len(results) < 2:
            continue
        if len({b for b, _p in results}) > 2 and comp.id not in tee_warned:
            # A branch reaching 3+ buses with no node between them (a tee the
            # junction pre-pass could not resolve, e.g. one made through a
            # breaker) can only be modelled as two of its legs.
            _legs = {e.id for _b, _p in results for e in _p}
            tee_warned.update(_legs)
            input_warnings.append(LoadFlowWarning(
                elementId=comp.id, element_name=str(comp.props.get("name", comp.id)),
                message=(f"'{comp.props.get('name', comp.id)}' tees off to "
                         f"{len({b for b, _p in results})} buses with no bus at the "
                         "junction — only two legs can be modelled, so the flows and "
                         "voltage drops on this feeder are unreliable. Draw a bus "
                         "at the tee point.")))

        bus_a, path_a = results[0]
        bus_b, path_b = results[1]

        if bus_a == bus_b:
            continue  # Loop to same bus — skip

        # Combine all unique branch elements from both direction paths
        all_elems = {}
        for _, path in results[:2]:
            for elem in path:
                all_elems[elem.id] = elem

        chain_key = frozenset(all_elems.keys())
        if chain_key in processed_chains:
            continue
        processed_chains.add(chain_key)

        # Electrical order bus_a → bus_b. [EE-2] path_a is walked seed→bus_a
        # and path_b seed→bus_b, so the ordered chain is reversed(path_a) +
        # path_b (seed deduplicated). Cascaded transformers then contribute
        # their ratio PRODUCT instead of the first unit's ratio alone, and
        # every element's voltage zone follows from its POSITION in the chain.
        chain_order = chain_order_from_paths(path_a, path_b)

        # Compute total series impedance. Each cable is referred to the zone
        # its position puts it in — the bus voltage on its side of the
        # transformer, never its own voltage_kv prop (which may be stale) —
        # and each transformer is re-based to the zone on its LV side.
        has_xfmr = any(e.type in ("transformer", "autotransformer") for e in all_elems.values())
        cable_voltages = {}  # cable id -> zone voltage_kv; transformer id -> LV-zone voltage_kv

        bus_a_comp = components.get(bus_a)
        bus_b_comp = components.get(bus_b)
        bus_a_v = bus_a_comp.props.get("voltage_kv", 11) if bus_a_comp else 11
        bus_b_v = bus_b_comp.props.get("voltage_kv", 11) if bus_b_comp else 11

        if has_xfmr:
            cable_voltages = chain_element_zones(chain_order, bus_a_v, bus_b_v,
                                                 bus_a, bus_b)
            z_total = sum((element_impedance_in_zone(e, base_mva, cable_voltages)
                           for e in all_elems.values()), complex(0, 0))
        else:
            # No transformer ⇒ the whole chain sits in ONE voltage zone, the
            # one its bounding buses define. Pass that zone voltage so a cable
            # carrying a stale voltage_kv prop is still referred to the right
            # per-unit base ([EE-12 mirror], see _get_impedance).
            zone_v = _cable_chain_zone_kv(chain_order, bus_a_v, bus_b_v)
            if abs(bus_a_v - bus_b_v) > 0.15 * max(bus_a_v, bus_b_v):
                # Two buses of different nominal voltage joined by cable(s)
                # alone — a drawing error (a missing transformer, or a bus
                # left at the wrong kV). Refer the chain to one fixed side so
                # the answer does not depend on which bus the walk met first.
                _ca = next((e for e in chain_order if e.type == "cable"), chain_order[0])
                _nm = lambda b: str(components[b].props.get("name", b)) if b in components else b
                input_warnings.append(LoadFlowWarning(
                    elementId=_ca.id, element_name=str(_ca.props.get("name", _ca.id)),
                    message=(f"'{_ca.props.get('name', _ca.id)}' joins '{_nm(bus_a)}' "
                             f"({bus_a_v:g} kV) and '{_nm(bus_b)}' ({bus_b_v:g} kV) with "
                             f"no transformer between them. It is modelled on a "
                             f"{zone_v:g} kV base; check the bus voltages or draw the "
                             "transformer."),
                    expected_kv=round(zone_v, 3),
                ))
            for e in all_elems.values():
                if e.type == "cable":
                    cable_voltages[e.id] = zone_v
            z_total = sum(
                (_get_impedance(e, base_mva, v_kv=zone_v) for e in all_elems.values()),
                complex(0, 0))

        if abs(z_total) > 1e-15:
            y = 1 / z_total
        else:
            # Zero-impedance chain: model as a tiny series REACTANCE
            # (large susceptance) — a real conductance of 1e6 would inject
            # fictitious resistive losses into the solution.
            y = complex(0, -1e6)

        i = bus_idx[bus_a]
        j = bus_idx[bus_b]

        n_chain_xfmrs = sum(1 for e in chain_order
                            if e.type in ("transformer", "autotransformer"))
        if n_chain_xfmrs >= 2:
            _names = ", ".join(str(e.props.get("name", e.id)) for e in chain_order
                               if e.type in ("transformer", "autotransformer"))
            multi_xfmr_chain_warnings.append(LoadFlowWarning(
                elementId=chain_order[0].id,
                element_name=_names,
                message=(f"{n_chain_xfmrs} cascaded transformers ({_names}) share one "
                         f"branch chain with no bus between them. Their combined "
                         f"effect (turns ratios, and any shared cable's impedance) is "
                         f"modelled exactly — but no load, generation, or protection "
                         f"device can be attached at the junction between them, since "
                         f"there is no bus there to attach it to; draw one if you need "
                         f"to model equipment at that point."),
            ))
        t, hv_bus = _get_chain_turns_ratio(chain_order, bus_a, bus_b, components)

        # [EE-10] A chain of one OR MORE tapped transformers sharing its
        # branch with one or more cables is modelled EXACTLY: Kron-reduce
        # the chain's own internal (non-bus) nodes instead of lumping every
        # element's impedance into one sum before applying a single
        # tap-ratio stamp (which mis-refers a cable's impedance by up to t²
        # whenever it sits on the tap-referred side of ANY transformer in
        # the chain — generalized from the original single-transformer fix,
        # see _reduce_chain_two_port). The N==1, combined-ratio-exactly-1
        # case is left on the legacy path deliberately: with the chain's one
        # transformer sitting exactly on the bus_a/bus_b nominal voltages
        # (no tap, no nameplate/bus mismatch) the plain z_total sum above is
        # already exact, and re-deriving it through the Kron reduction would
        # only add floating-point noise to an already-shipped, byte-pinned
        # result. N>=2 always takes the exact path regardless of the
        # COMBINED ratio: two individual zone mismatches can cancel in the
        # product while an intermediate cable still sits on the wrong local
        # voltage base, so "combined t == 1" does not certify N>=2 chains
        # the way it does a lone transformer — and a cable is not required
        # either. Cascaded transformers mis-refer EACH OTHER: summing their
        # per-unit impedances is only exact when every unit sits on its
        # nominal zone voltages, so a tapped 33/11 + 11/0.4 cascade drawn
        # with no cable and no intervening bus was ~5e-4 pu off an
        # explicit-bus redraw before this. N>=2 therefore always takes the
        # exact path, which is also what makes the "modelled exactly"
        # wording of the cascaded-transformer warning above true.
        has_cable_in_chain = any(e.type == "cable" for e in chain_order)
        if n_chain_xfmrs >= 1 and (
                n_chain_xfmrs >= 2
                or (has_cable_in_chain and abs(t - 1.0) > 1e-9)):
            xfmr_positions = [idx for idx, e in enumerate(chain_order)
                              if e.type in ("transformer", "autotransformer")]
            y, t, hv_bus = _reduce_chain_two_port(
                chain_order, xfmr_positions, hv_bus, bus_a, bus_b,
                bus_a_v, bus_b_v, base_mva)

        if hv_bus == bus_a:
            # Tap on bus_a (i) side — standard transformer pi-model
            Y[i, i] += y / (t * t)
            Y[j, j] += y
            Y[i, j] -= y / t
            Y[j, i] -= y / t
        elif hv_bus == bus_b:
            # Tap on bus_b (j) side
            Y[i, i] += y
            Y[j, j] += y / (t * t)
            Y[i, j] -= y / t
            Y[j, i] -= y / t
        else:
            # No transformer — simple series element
            Y[i, i] += y
            Y[j, j] += y
            Y[i, j] -= y
            Y[j, i] -= y

        branch_chains.append((all_elems, bus_a, bus_b, y, t, hv_bus, cable_voltages))
        chain_order_of[chain_key] = chain_order

    # ── Find direct bus-to-bus connections (solid links through transparent elements only) ──
    linked_pairs = set()
    link_ducts = {}   # pair -> [bus_duct components on the link path]
    for bus in buses:
        # Walk from bus through ONLY transparent elements, remembering the
        # path so bus ducts on a bus-section link can be given its flow.
        visited = {bus.id}
        came_from = {}
        queue = []
        for nb in adjacency.get(bus.id, []):
            came_from.setdefault(nb, bus.id)
            queue.append(nb)
        while queue:
            nid = queue.pop(0)
            if nid in visited:
                continue
            visited.add(nid)
            if nid in bus_idx:
                pair = tuple(sorted([bus.id, nid]))
                if pair not in linked_pairs:
                    linked_pairs.add(pair)
                    ducts, k = [], came_from.get(nid)
                    while k is not None and k != bus.id:
                        if components.get(k) is not None and components[k].type == "bus_duct":
                            ducts.append(components[k])
                        k = came_from.get(k)
                    link_ducts[pair] = ducts
                continue
            comp = components.get(nid)
            if comp and _is_transparent_and_closed(comp):
                for neighbor in adjacency.get(nid, []):
                    if neighbor not in visited:
                        came_from.setdefault(neighbor, nid)
                        queue.append(neighbor)

    for pair in linked_pairs:
        i = bus_idx[pair[0]]
        j = bus_idx[pair[1]]
        # Bus link: tiny series reactance (large susceptance) rather than a
        # real conductance, to avoid fictitious resistive losses.
        y_link = complex(0, -1e6)
        Y[i, i] += y_link
        Y[j, j] += y_link
        Y[i, j] -= y_link
        Y[j, i] -= y_link
        branch_chains.append((None, pair[0], pair[1], y_link, 1.0, None, {}))

    # ── Pre-scan: identify which buses have a utility source ──
    # A utility source is an "infinite bus" in power systems — it should be the
    # NR slack/swing reference, not a passive shunt admittance to ground.
    # We collect these bus IDs first so that bus_type assignment can use the info.
    _utility_bus_ids = set()
    for _bus in buses:
        if any(c.type == "utility"
               for c in _find_components_at_bus(_bus.id, adjacency, components)):
            _utility_bus_ids.add(_bus.id)

    # ── Set up power injections ──
    P_spec = np.zeros(n)
    Q_spec = np.zeros(n)
    bus_types = []  # 0=PQ, 1=PV, 2=Swing
    V_spec = np.ones(n)
    bus_load_p_mw = np.zeros(n)  # per-bus load (consumption, MW) for dispatch
    bus_load_q_mvar = np.zeros(n)  # per-bus load Q, for swing-bus source badges
    svc_units = []  # FACTS shunt compensators: list of dicts (see svc branch below)
    cap_units = []  # [EE-9] capacitor banks — constant susceptance (Q ∝ V²)
    cap_b = np.zeros(n)  # per-bus capacitor susceptance, pu on the study base
    gen_pv_units = {}  # bus index -> PV-generator reactive-limit unit (see below)
    gen_vset = {}      # bus index -> generator voltage setpoint (used if it becomes the swing)
    ibr_pv_units = {}  # bus index -> voltage-regulating storage-inverter unit

    for bus in buses:
        i = bus_idx[bus.id]
        bt = bus.props.get("bus_type", "PQ")

        # Initial bus type from user setting; Swing assignment is decided
        # per-island by plan_dispatch below (utility connection bus, else
        # user-labelled Swing, else the lowest-merit source acting as balancer).
        bus_types.append(1 if bt == "PV" else 0)

        # A distribution board carries its own lumped load at its own node.
        # (It is not found by _find_components_at_bus below — that walk starts
        # from the node's neighbours — so inject it explicitly here. The load
        # type list below no longer includes distribution_board, so a board wired
        # to another bus is not double-counted at that neighbour.)
        if bus.type == "distribution_board":
            rated = bus.props.get("rated_kva", 100) / 1000
            pf = bus.props.get("power_factor", 0.85)
            df = bus.props.get("demand_factor", 1.0)
            P_spec[i] -= rated * pf * df / base_mva
            Q_spec[i] -= rated * math.sqrt(max(0, 1 - pf ** 2)) * df / base_mva
            bus_load_p_mw[i] += rated * pf * df
            bus_load_q_mvar[i] += rated * math.sqrt(max(0, 1 - pf ** 2)) * df

        # Find all components connected to this bus (walking through CBs/switches)
        connected = _find_components_at_bus(bus.id, adjacency, components)
        for comp in connected:
            if comp.type == "utility":
                # Utility bus is the NR swing reference — voltage is held at the
                # setpoint (v_setpoint_pu, default 1 pu; on a Thevenin-modelled
                # utility this is the internal EMF magnitude).
                # Do NOT add a shunt admittance: y_shunt to ground models the
                # utility as a passive load (draining current), which is wrong.
                # Power balance is handled by the swing-bus voltage constraint.
                try:
                    _uvset = float(comp.props.get("v_setpoint_pu", 1.0) or 1.0)
                except (TypeError, ValueError):
                    _uvset = 1.0
                if _uvset > 0:
                    V_spec[i] = _uvset
            elif comp.type == "generator":
                # Output injection comes from the merit-order dispatcher
                # (plan_dispatch) below. Only the PV voltage setpoint is
                # read here.
                vset = float(comp.props.get("voltage_setpoint_pu", 0)
                             or comp.props.get("v_setpoint_pu", 0) or 0)
                if vset > 0 and bt == "PV":
                    V_spec[i] = vset
                if vset > 0:
                    gen_vset[i] = vset
                # A generator on a PV bus regulates voltage with unbounded Q
                # unless we cap it. Register its reactive capability so the outer
                # loop can clamp it PV→PQ at Q_max/Q_min (see the SVC loop). The
                # capability defaults to the rated-power-factor limit of the
                # machine (a symmetric ±Q box); explicit props override. Skipped
                # when the bus is the island swing (bus_types set to 2 below) —
                # a slack has no Q constraint. Multiple generators on one bus
                # sum their capability into a single unit.
                if bt == "PV":
                    cp = comp.props
                    # [P5] Match _source_output_mva's rated_mva default (10):
                    # this used to default to 0 here — a zero-Q capability box
                    # that instant-clamps to 0 MVAr — for an API-only payload
                    # that omits the prop (the frontend always writes it).
                    rated_mva = float(cp.get("rated_mva", 10) or 0)
                    pf = float(cp.get("power_factor", 0.85) or 0.85)
                    q_cap = rated_mva * math.sqrt(max(0.0, 1 - pf ** 2))
                    # An explicit 0 is a valid limit (unity-pf machine), so only
                    # a missing/blank prop falls back to the rated-pf capability.
                    _qmx, _qmn = cp.get("q_max_mvar"), cp.get("q_min_mvar")
                    q_max = float(_qmx) if _qmx not in (None, "") else q_cap     # over-excited (supplies vars)
                    q_min = float(_qmn) if _qmn not in (None, "") else -q_cap    # under-excited (absorbs vars)
                    ge = gen_pv_units.get(i)
                    if ge is None:
                        ge = {"i": i, "id": comp.id, "name": cp.get("name", comp.id),
                              "q_max": 0.0, "q_min": 0.0, "vset": vset if vset > 0 else 1.0,
                              "clamped": None, "inj_q": 0.0, "flips": 0, "latched": False}
                        gen_pv_units[i] = ge
                    ge["q_max"] += q_max
                    ge["q_min"] += q_min
                    if vset > 0:
                        ge["vset"] = vset
            elif comp.type in ("solar_pv", "wind_turbine", "battery"):
                # Real-power injection comes from the dispatcher / battery pass
                # below. A storage inverter (battery / hybrid PV) in voltage mode
                # additionally holds its bus voltage — a PV bus — up to its
                # reactive capability circle √(S²−P²). The limit is P-dependent
                # (P is only known after dispatch), so it's applied in the outer
                # loop; here we just mark the bus PV and register the unit.
                if comp.type in ("battery", "solar_pv") and _inverter_var_mode(comp) == "voltage":
                    s_rated = _inverter_rating_mva(comp)
                    if s_rated > 0:
                        vset = float(comp.props.get("v_setpoint_pu", 1.0) or 1.0)
                        bus_types[i] = 1
                        V_spec[i] = vset
                        ibr = ibr_pv_units.get(i)
                        if ibr is None:
                            ibr = {"i": i, "name": comp.props.get("name", comp.id),
                                   "s_rated": 0.0, "vset": vset,
                                   "clamped": None, "inj_q": 0.0, "ids": [],
                                   "flips": 0, "latched": False}
                            ibr_pv_units[i] = ibr
                        ibr["s_rated"] += s_rated
                        ibr["ids"].append(comp.id)
            elif comp.type == "static_load":
                rated = comp.props.get("rated_kva", 100) / 1000
                pf = _load_pf(comp.props.get("power_factor", 0.85),
                              comp.props.get("name", comp.id))  # [EE-8]
                df = comp.props.get("demand_factor", 1.0)
                P_spec[i] -= rated * pf * df / base_mva
                Q_spec[i] -= rated * math.sqrt(1 - pf**2) * df / base_mva
                bus_load_p_mw[i] += rated * pf * df
                bus_load_q_mvar[i] += rated * math.sqrt(1 - pf**2) * df
            elif comp.type == "motor_induction":
                rated_kw = comp.props.get("rated_kw", 200)
                eff = comp.props.get("efficiency", 0.93)
                pf = _load_pf(comp.props.get("power_factor", 0.85),
                              comp.props.get("name", comp.id))  # [EE-8]
                df = comp.props.get("demand_factor", 1.0)
                # IEC 60909-0 §3.8 / load_diversity.py convention:
                # S = kW/(η·pf), so P = S·pf = kW/η (unchanged) and Q is
                # consistent with the rated power factor.
                rated_mva = rated_kw / (eff * pf * 1000) if pf > 0 else rated_kw / (eff * 1000)
                P_spec[i] -= rated_mva * pf * df / base_mva
                Q_spec[i] -= rated_mva * math.sqrt(1 - pf**2) * df / base_mva
                bus_load_p_mw[i] += rated_mva * pf * df
                bus_load_q_mvar[i] += rated_mva * math.sqrt(1 - pf**2) * df
            elif comp.type == "motor_synchronous":
                rated_kva = comp.props.get("rated_kva", 500)
                pf = _load_pf(comp.props.get("power_factor", 0.9),
                              comp.props.get("name", comp.id))  # [EE-8]
                df = comp.props.get("demand_factor", 1.0)
                rated_mva = rated_kva / 1000
                # [MG5] a leading (over-excited) motor supplies its vars
                q_sgn = sync_motor_q_sign(comp.props)
                if "pf_mode" not in comp.props:
                    input_warnings.append(LoadFlowWarning(
                        elementId=comp.id, element_name=str(comp.props.get("name", comp.id)),
                        message=(f"'{comp.props.get('name', comp.id)}': synchronous motor "
                                 f"has no leading/lagging setting — treated as LAGGING "
                                 f"(absorbing vars). Set 'PF Mode' to Leading if it runs "
                                 f"over-excited.")))
                P_spec[i] -= rated_mva * pf * df / base_mva
                Q_spec[i] -= q_sgn * rated_mva * math.sqrt(1 - pf**2) * df / base_mva
                bus_load_p_mw[i] += rated_mva * pf * df
                bus_load_q_mvar[i] += q_sgn * rated_mva * math.sqrt(1 - pf**2) * df
            elif comp.type == "capacitor_bank":
                # [EE-9] A capacitor bank is a constant SUSCEPTANCE, not a
                # constant-Q source: its output falls with V² (a "4 Mvar"
                # bank at 0.9 p.u. delivers 3.24). The previous constant-Q
                # injection credited full output at depressed voltage —
                # optimistic exactly where capacitors matter (P-V
                # continuation near the nose). The susceptance B = Q_rated
                # (pu) is stamped on the diagonal of the matrix the solver
                # uses (Y_solve), so Q = Q_rated·V² holds exactly in one
                # solve. Reporting keeps the branch-only Y and books the bank
                # as a negative load at its solved Q (see the cap_units pass).
                kvar = comp.props.get("rated_kvar", 100)
                # Switched bank: only steps_in_service/steps of the rating is
                # connected (OPF's Volt/VAR control). Absent prop ⇒ the whole
                # bank, exactly the legacy behaviour.
                _steps = max(1, int(comp.props.get("steps", 1) or 1))
                _sis = comp.props.get("steps_in_service")
                if _sis not in (None, ""):
                    kvar = kvar * min(_steps, max(0, int(_sis))) / _steps
                q_rated = kvar / 1000
                # The kvar is quoted at the bank's rated voltage: on a bus of
                # nominal U it delivers Q_r·(U/U_r)² at 1 pu (a 525 V bank on
                # a 400 V bus gives 58 % of its rating). A rating far from the
                # bus (the 11 kV palette default left on an LV bank, which
                # the app's voltage sync normally overwrites) is taken as a
                # stale value, not a rating: the bank is credited its kvar at
                # the bus voltage and the mismatch is reported.
                u_bus = _prop_float(bus.props, "voltage_kv", 0.0)
                u_r = _prop_float(comp.props, "voltage_kv", 0.0)
                if u_bus > 0 and u_r > 0 and abs(u_r - u_bus) > 1e-9 * u_bus:
                    if 1 / 1.4 <= u_r / u_bus <= 1.4:
                        q_rated *= (u_bus / u_r) ** 2
                    else:
                        input_warnings.append(LoadFlowWarning(
                            elementId=comp.id,
                            element_name=str(comp.props.get("name", comp.id)),
                            message=(f"Capacitor bank '{comp.props.get('name', comp.id)}' "
                                     f"is rated {u_r:g} kV on a {u_bus:g} kV bus — taken "
                                     f"as {kvar:g} kvar at {u_bus:g} kV; check its "
                                     "voltage rating."),
                            expected_kv=round(u_bus, 3), actual_kv=round(u_r, 3)))
                cap_b[i] += q_rated / base_mva
                bus_load_q_mvar[i] -= q_rated  # capacitor supplies Q
                cap_units.append({"i": i, "q_rated": q_rated, "inj_q": q_rated})
            elif comp.type == "vfd":
                # A VFD is a converter load: the DC link decouples the motor
                # from the supply, so the drive draws a near-unity DISPLACEMENT
                # power factor at fundamental frequency regardless of motor PF.
                # (Harmonic current is handled by the harmonics engine, not the
                # fundamental load flow.) Input real power = shaft kW ÷ efficiency.
                rated_kw = comp.props.get("rated_kw", 200)
                eff = comp.props.get("efficiency", 0.96) or 0.96
                load = float(comp.props.get("load_pct", 100) or 0) / 100.0
                dpf = float(comp.props.get("displacement_pf", 0.98) or 0.98)
                df = comp.props.get("demand_factor", 1.0)
                p_mw = rated_kw * load / (eff * 1000)
                q_mvar = p_mw * math.sqrt(max(0.0, 1 - dpf ** 2)) / dpf if dpf > 0 else 0.0
                P_spec[i] -= p_mw * df / base_mva
                Q_spec[i] -= q_mvar * df / base_mva
                bus_load_p_mw[i] += p_mw * df
                bus_load_q_mvar[i] += q_mvar * df
            elif comp.type == "svc":
                # SVC / STATCOM — a FACTS shunt reactive compensator (P ≈ 0).
                # Voltage-regulating: hold the bus at the setpoint (a PV bus,
                # like a synchronous condenser) within its reactive limits;
                # a hit limit converts it to a fixed-Q shunt (see the Q-limit
                # loop below). Fixed mode simply injects a set Q.
                cp = comp.props
                mode = str(cp.get("device_mode", "statcom") or "statcom").lower()
                _rated_mvar = abs(_prop_float(cp, "rated_mvar", 50))
                q_max = _prop_float(cp, "q_max_mvar", _rated_mvar)    # capacitive
                q_min = _prop_float(cp, "q_min_mvar", -_rated_mvar)   # inductive
                ctrl = str(cp.get("control_mode", "voltage_regulating") or "voltage_regulating").lower()
                if ctrl == "fixed_q":
                    q_out = float(cp.get("q_output_mvar", 0) or 0)
                    Q_spec[i] += q_out / base_mva
                    bus_load_q_mvar[i] -= q_out
                else:
                    vset = float(cp.get("v_setpoint_pu", 1.0) or 1.0)
                    if bus.id not in _utility_bus_ids:
                        # PV — hold |V| at setpoint. On a utility's bus the
                        # utility's setpoint wins (as for a generator there):
                        # the SVC cannot move a stiff swing bus, it saturates.
                        bus_types[i] = 1
                        V_spec[i] = vset
                    svc_units.append({
                        "i": i, "id": comp.id, "name": cp.get("name", comp.id),
                        "device": mode, "q_max": q_max, "q_min": q_min,
                        "vset": vset, "clamped": None, "inj_q": 0.0,
                    })

    # A bus labelled PV holds its voltage with the reactive output of a
    # regulating unit AT that bus. With none there (no generator, voltage-mode
    # inverter or SVC), the label alone would pin |V| with unlimited, unclamped
    # Q — reactive power fabricated from nothing, the PV twin of the Swing-label
    # fix in plan_dispatch. Treat such a bus as PQ and say so.
    _svc_buses = {u["i"] for u in svc_units}
    for bus in buses:
        i = bus_idx[bus.id]
        if (bus.props.get("bus_type", "PQ") == "PV" and bus_types[i] == 1
                and i not in gen_pv_units and i not in ibr_pv_units
                and i not in _svc_buses):
            bus_types[i] = 0
            _bname = str(bus.props.get("name", bus.id))
            input_warnings.append(LoadFlowWarning(
                elementId=bus.id, element_name=_bname,
                message=(f"Bus '{_bname}' is labelled PV but has no voltage-"
                         "regulating source on it (generator, voltage-mode "
                         "inverter or SVC) — solved as a PQ bus instead of "
                         "holding its voltage with reactive power from nothing.")))
    bus_types_base = list(bus_types)   # per-bus type before any swing assignment

    # ── Island detection, per-island swing selection, and dispatch ──
    # Each electrical island gets its own slack (utility connection bus,
    # else user-labelled Swing bus, else the lowest-merit source). Islands
    # with no source are excluded from the solve and reported de-energized.
    branch_pairs = [(ba, bb) for _e, ba, bb, _y, _t, _hv, _cv in branch_chains]

    # ── Dispatch + solve, with loss compensation ──
    # When a no-export utility ends up carrying only the network losses while
    # a curtailed source still has headroom, add the measured losses to the
    # island demand and re-dispatch, so "PV covers the load" really leaves
    # the utility at ~0 kW instead of importing the losses.
    # The same feedback distributes losses across droop-paralleled gensets:
    # the reference (slack) set's solved output above its proportional share
    # IS the island's network losses, so folding that residual into the
    # island demand re-splits it across all paralleled sets in rating
    # proportion (a distributed slack) instead of leaving it on one machine.
    P_base, Q_base = P_spec.copy(), Q_spec.copy()
    # [O5] Line capacitance: half of each line's susceptance at each end bus,
    # solved and booked exactly like a capacitor bank (Q = B·V²).
    from .line_charging import charging_note, line_shunts
    for _bid, (_b1, _b0) in line_shunts(components, adjacency, base_mva,
                                        float(project.frequency or 50)).items():
        _i = bus_idx.get(_bid)
        if _i is None or _b1 <= 0:
            continue
        cap_b[_i] += _b1
        bus_load_q_mvar[_i] -= _b1 * base_mva
        cap_units.append({"i": _i, "q_rated": _b1 * base_mva, "inj_q": _b1 * base_mva})
    _chg = charging_note(components, adjacency, float(project.frequency or 50))
    if _chg:
        input_warnings.append(LoadFlowWarning(elementId="", element_name="Line charging", message=_chg))
    # The solver's matrix: branches plus the capacitor susceptances.
    Y_solve = Y + np.diag(1j * cap_b) if cap_units else Y
    loss_adders = {}
    droop_q = {}   # island -> MVAr the droop-paralleled sets carry together
    prev_swing = set()
    # Voltage-regulating units whose scheduled pf-split Q the dispatcher must
    # zero (their Q comes from the solve or the reactive-limit clamp). Passing
    # this prevents the scheduled Q from stacking on top of the pinned limit
    # once a unit clamps PV→PQ. SVCs are not dispatched sources and need no
    # entry here.
    regulated_q = {
        "gen_buses": set(gen_pv_units),
        "ibr_ids": {cid for u in ibr_pv_units.values() for cid in u["ids"]},
    }
    def _demanded_q(bi, exclude):
        """[P3] Q (MVAr) bus `bi`'s PV constraint is demanding specifically of
        the regulating unit `exclude`, on a "mixed" bus that also carries
        OTHER co-located regulating units. `S_reg[bi].imag*base_mva +
        bus_load_q_mvar[bi]` alone charges the *entire* net bus injection to
        whichever single unit asks — correct only when it's the sole
        regulator at that node. When another co-located unit (svc/gen/ibr)
        has ALREADY clamped to a fixed Q at this bus in an earlier pass, its
        fixed `inj_q` is a real, solved contribution baked into `S_reg[bi]`
        from here on (the bus is PQ from that point, so this IS enforced,
        unlike a merely-*scheduled* pf-mode Q — see the note below) and must
        be netted out of every other still-regulating unit's own demanded-Q
        check, or its Q gets double-attributed and the unit clamps too soon.

        NOT netted here: a co-located, non-regulating DISPATCHED source's own
        *scheduled* Q (e.g. a pf-mode solar/battery inverter sharing a bus
        with a still-PV-regulating generator). Its `dispatch["injections"]`
        entry is carried in `Q_spec`, but this solver's NR formulation never
        enforces the Q mismatch at a PV bus (`_newton_raphson` includes `dQ`
        only for `pq_idx`) — so while the bus stays PV, that scheduled Q is
        inert and never actually flows; S_reg[bi] already reflects the WHOLE
        true burden landing on the regulator. Subtracting the scheduled
        figure anyway would credit Q the co-located source never delivered,
        letting the regulator under-report and stay unclamped past its real
        limit — verified in-engine to reproduce a silent, un-warned,
        physically-impossible held setpoint (the same failure class as the
        P1 post-clamp double-count, in the opposite direction). Properly
        crediting a co-located dispatched source would require making its
        scheduled Q a real enforced injection at a PV bus — an architecture
        change beyond this fix's scope.
        """
        total = S_reg[bi].imag * base_mva + bus_load_q_mvar[bi]
        for group in (svc_units, gen_pv_units.values(), ibr_pv_units.values()):
            for other in group:
                if other is exclude or other["i"] != bi or other["clamped"] is None:
                    continue
                total -= other["inj_q"]
        return total

    _rescue_count = 0
    _rescued_names = set()

    def _rescue_regulators():
        """Clamp every unclamped PV-bus regulator at a reactive limit, chosen
        from a solve with all of them released to PQ. Returns the names
        clamped (empty if there is nothing to release or that solve fails)."""
        # SVCs are left out: a clamped SVC is never reverted to regulation.
        units = [("gen", u) for u in gen_pv_units.values()] + \
                [("ibr", u) for u in ibr_pv_units.values()]
        free = [(k, u) for k, u in units
                if u["clamped"] is None and not u.get("latched")
                and bus_types[u["i"]] == 1]
        if not free:
            return []
        # A PQ bus's V_spec is only the NR starting guess: start the released
        # buses flat, not at the setpoint that caused the divergence (1.1 p.u.
        # across a stiff bus link is a ~1e5 p.u. first mismatch). The revert
        # below restores V_spec to the setpoint if regulation is handed back.
        bt_pq = list(bus_types)
        for _k, u in free:
            bt_pq[u["i"]] = 0
            V_spec[u["i"]] = 1.0
        V0, ok, _it, _r = solve_with_islands(
            Y_solve, P_spec, Q_spec, V_spec, bt_pq, dispatch["dead_idx"], method)
        if not ok:
            return []
        names = []
        for kind, u in free:
            bi = u["i"]
            vmag = abs(V0[bi]) if abs(V0[bi]) > 1e-6 else 1.0
            raise_v = u["vset"] >= vmag
            if kind == "gen":
                u["clamped"] = "over" if raise_v else "under"
                q_lim = u["q_max"] if raise_v else u["q_min"]
                u["flips"] += 1
            else:
                p_inv = sum(dispatch["dispatched_by_comp"].get(cid, (0.0, 0.0))[0]
                            for cid in u["ids"])
                q_cap = math.sqrt(max(0.0, u["s_rated"] ** 2
                                      - min(abs(p_inv), u["s_rated"]) ** 2))
                u["clamped"] = "cap" if raise_v else "ind"
                q_lim = q_cap if raise_v else -q_cap
                u["flips"] += 1
            bus_types[bi] = 0
            Q_base[bi] += (q_lim - u["inj_q"]) / base_mva
            u["inj_q"] = q_lim
            if kind == "ibr":   # one unit per bus: name every inverter on it
                names.extend(str(components[cid].props.get("name", cid))
                             for cid in u["ids"] if cid in components)
            else:
                names.append(str(u["name"]))
        return names

    # Outer loop enforces reactive limits on voltage-regulating buses: a
    # SVC/STATCOM or a PV generator that would exceed its Q range is clamped to
    # the limit and switched from a voltage-holding PV bus to a fixed-Q PQ
    # injection, then the network is re-solved (one extra pass per unit that
    # hits a limit; the bound allows a clamp and a later revert per unit).
    for _svc_pass in range(2 * (len(svc_units) + len(gen_pv_units) + len(ibr_pv_units) + len(cap_units)) + 3):
        for _pass in range(3):
            dispatch = plan_dispatch(project, components, adjacency, bus_idx, buses,
                                     branch_pairs, bus_load_p_mw, loss_adders,
                                     regulated_q, droop_q)
            # A bus that was the swing on an earlier pass but no longer is
            # (e.g. sequential commitment moved the balancer once the loss
            # adders grew the demand) reverts to its own type — otherwise the
            # island is left with two voltage references.
            for i in prev_swing - dispatch["swing_idx"]:
                bus_types[i] = bus_types_base[i]
            prev_swing = set(dispatch["swing_idx"])
            for i in dispatch["swing_idx"]:
                bus_types[i] = 2
                # An island generator acting as the reference holds its own
                # voltage setpoint (the utility's setpoint wins on its bus).
                if i in gen_vset and buses[i].id not in _utility_bus_ids:
                    V_spec[i] = gen_vset[i]
            P_spec, Q_spec = P_base.copy(), Q_base.copy()
            for i, (p_mw, q_mvar) in dispatch["injections"].items():
                P_spec[i] += p_mw / base_mva
                Q_spec[i] += q_mvar / base_mva

            V, converged, iterations, solve_reason = solve_with_islands(
                Y_solve, P_spec, Q_spec, V_spec, bus_types, dispatch["dead_idx"], method)
            if not converged:
                break
            # [EE-9] Capacitor banks: the solve holds Q = Q_rated·V² exactly
            # (susceptance in Y_solve). bus_load_q_mvar carries each bank as a
            # negative load at that solved output, so everything reading the
            # branch-only Y (regulator checks, droop vars, reporting) sees it.
            for u in cap_units:
                vmag = abs(V[u["i"]])
                inj = u["q_rated"] * vmag * vmag
                bus_load_q_mvar[u["i"]] += u["inj_q"] - inj
                u["inj_q"] = inj

            S_tmp = V * np.conj(Y @ V)
            util_import = {}   # island -> utility balancer real import (MW)
            headroom = {}      # island -> curtailed MW still available
            for e in dispatch["entries"]:
                if e["role"] == "balancer" and e["source_type"] == "utility" and e["bus_id"]:
                    bi = bus_idx[e["bus_id"]]
                    inj = dispatch["injections"].get(bi, (0.0, 0.0))
                    util_import[e["island"]] = (util_import.get(e["island"], 0.0)
                                                + S_tmp[bi].real * base_mva
                                                + bus_load_p_mw[bi] - inj[0])
                elif e["role"] == "curtailed":
                    headroom[e["island"]] = headroom.get(e["island"], 0.0) + e["curtailed_mw"]

            adjusted = False
            for isl, imp in util_import.items():
                prev = loss_adders.get(isl, 0.0)
                if headroom.get(isl, 0.0) > 1e-6 and imp > 2e-4:
                    loss_adders[isl] = prev + min(imp, headroom[isl])
                    adjusted = True
                elif prev > 0 and imp < -2e-4:
                    # Overshoot (losses dropped once the source supplied locally)
                    loss_adders[isl] = max(0.0, prev + imp)
                    adjusted = True
            # Droop-parallel islands (disjoint from the utility case above —
            # droop only engages with no utility in the island): the reference
            # set's residual above its proportional share is the measured
            # network losses. Fold it into the island demand so the next
            # dispatch splits it across the paralleled sets in rating ratio.
            for isl, ref_info in dispatch["droop_ref"].items():
                bi = bus_idx[ref_info["bus_id"]]
                if bus_types[bi] != 2:
                    continue   # user-labelled swing elsewhere — ref isn't slack
                inj = dispatch["injections"].get(bi, (0.0, 0.0))
                p_ref = S_tmp[bi].real * base_mva + bus_load_p_mw[bi] - inj[0]
                resid = p_ref - ref_info["share_mw"]
                prev = loss_adders.get(isl, 0.0)
                if resid > 2e-4 or (prev > 0 and resid < -2e-4):
                    loss_adders[isl] = max(0.0, prev + resid)
                    adjusted = True
                # Vars: the sets' total = the reference set's solved Q plus
                # what the others were scheduled; the next dispatch splits it
                # by rating (a regulating set's Q is the solver's, not shared).
                q_ref = S_tmp[bi].imag * base_mva + bus_load_q_mvar[bi] - inj[1]
                q_tot = q_ref + sum(dispatch["dispatched_by_comp"].get(cid, (0.0, 0.0))[1]
                                    for cid in ref_info.get("fixed_ids", []))
                if abs(q_tot - droop_q.get(isl, float("inf"))) > 2e-4:
                    droop_q[isl] = q_tot
                    adjusted = True
            if not adjusted:
                break

        # Divergence rescue. The Q-limit check below only runs on a CONVERGED
        # solution, but a regulator whose setpoint needs far more Q than it can
        # give (a 65 kW inverter told to hold 1.1 p.u. next to a 1.0 p.u.
        # genset or grid) makes NR diverge first, so the clamp never engages.
        # Solve once with every unclamped regulator released to PQ, clamp each
        # at the limit on the side its setpoint pulls towards, and let the
        # normal clamp/revert passes hand regulation back where it is holdable.
        if not converged and _rescue_count < 2:
            _rescued = _rescue_regulators()
            if _rescued:
                _rescue_count += 1
                _rescued_names.update(_rescued)
                continue

        # Reactive-limit check on the converged solution (SVC/STATCOM, then PV
        # generators). A regulating unit that would exceed its Q range is
        # clamped to the limit and reverts to a fixed-Q PQ injection. A STATCOM
        # holds a constant MVAr at the limit; an SVC is susceptance-limited, so
        # its delivered Q follows Q = Q_nom·V² — refined across passes as V settles.
        if not converged or (not svc_units and not gen_pv_units
                             and not ibr_pv_units and not cap_units):
            break
        S_reg = V * np.conj(Y @ V)
        changed = False
        for u in svc_units:
            bi = u["i"]
            if bus_types[bi] == 2:
                continue   # the swing source holds this bus — nothing to regulate
            vmag = abs(V[bi]) if abs(V[bi]) > 1e-6 else 1.0
            if u["clamped"] is None:
                # Reactive output the PV constraint is currently demanding —
                # see _demanded_q for the [P3] mixed-bus netting.
                q_svc = _demanded_q(bi, u)
                v2 = vmag * vmag if u["device"] == "svc" else 1.0
                if q_svc > u["q_max"] * v2 + 1e-6:
                    u["clamped"], q_nom = "cap", u["q_max"]
                elif q_svc < u["q_min"] * v2 - 1e-6:
                    u["clamped"], q_nom = "ind", u["q_min"]
                else:
                    continue
                bus_types[bi] = 0                # PV → PQ at the reactive limit
                inj = q_nom * (vmag * vmag if u["device"] == "svc" else 1.0)
                Q_base[bi] += (inj - u["inj_q"]) / base_mva
                u["inj_q"] = inj
                changed = True
            elif u["device"] == "svc":
                # Already limited: keep the susceptance fixed → track Q_nom·V².
                q_nom = u["q_max"] if u["clamped"] == "cap" else u["q_min"]
                inj = q_nom * vmag * vmag
                if abs(inj - u["inj_q"]) > 1e-3:
                    Q_base[bi] += (inj - u["inj_q"]) / base_mva
                    u["inj_q"] = inj
                    changed = True

        # PV-generator reactive-limit check (over-/under-excitation). A generator
        # holding voltage with more Q than its capability box is clamped to the
        # limit (PV → fixed-Q PQ). Once clamped it stays a constant MVAr source,
        # but reverts to voltage regulation if the setpoint becomes holdable
        # within limits again — the classic PV↔PQ switching heuristic.
        for u in gen_pv_units.values():
            bi = u["i"]
            if bus_types[bi] == 2:
                continue   # generator is this island's swing — no Q constraint
            if u["latched"]:
                continue   # [P4] hunting too many times — held at its clamp
            vmag = abs(V[bi]) if abs(V[bi]) > 1e-6 else 1.0
            if u["clamped"] is None:
                q_gen = _demanded_q(bi, u)   # [P3] mixed-bus netting
                if q_gen > u["q_max"] + 1e-6:
                    u["clamped"], q_lim = "over", u["q_max"]
                elif q_gen < u["q_min"] - 1e-6:
                    u["clamped"], q_lim = "under", u["q_min"]
                else:
                    continue
                u["flips"] += 1
                bus_types[bi] = 0                # PV → PQ at the reactive limit
                V_spec[bi] = 1.0                 # now only the NR start: flat
                Q_base[bi] += (q_lim - u["inj_q"]) / base_mva
                u["inj_q"] = q_lim
                changed = True
            else:
                # Revert to voltage regulation when the setpoint is again
                # holdable within limits: clamped over-excited (Q_max) but the
                # bus has risen above setpoint ⇒ it now needs less Q; clamped
                # under-excited (Q_min) but the bus is below setpoint ⇒ it now
                # needs to absorb less.
                if ((u["clamped"] == "over" and vmag > u["vset"] + 1e-6) or
                        (u["clamped"] == "under" and vmag < u["vset"] - 1e-6)):
                    if u["flips"] >= CLAMP_FLIP_LATCH:
                        u["latched"] = True   # [P4] stop hunting; hold this clamp
                        continue
                    u["flips"] += 1
                    Q_base[bi] -= u["inj_q"] / base_mva
                    u["inj_q"] = 0.0
                    u["clamped"] = None
                    bus_types[bi] = 1               # restore PV regulation
                    V_spec[bi] = u["vset"]
                    changed = True

        # Voltage-regulating storage inverter (battery / hybrid PV). Its reactive
        # capability is the kVA circle √(S²−P²) evaluated at the inverter's
        # dispatched real output P (recomputed each pass as P settles); clamp
        # PV→PQ when the demanded Q exceeds it, and revert on recovery. Skipped
        # when the inverter is its island's grid-forming swing (no Q limit).
        for u in ibr_pv_units.values():
            bi = u["i"]
            if bus_types[bi] == 2:
                continue
            if u["latched"]:
                continue   # [P4] hunting too many times — held at its clamp
            vmag = abs(V[bi]) if abs(V[bi]) > 1e-6 else 1.0
            p_inv = sum(dispatch["dispatched_by_comp"].get(cid, (0.0, 0.0))[0]
                        for cid in u["ids"])
            q_cap = math.sqrt(max(0.0, u["s_rated"] ** 2
                                  - min(abs(p_inv), u["s_rated"]) ** 2))
            if u["clamped"] is None:
                q_ibr = _demanded_q(bi, u)   # [P3] mixed-bus netting
                if q_ibr > q_cap + 1e-6:
                    u["clamped"], q_lim = "cap", q_cap
                elif q_ibr < -q_cap - 1e-6:
                    u["clamped"], q_lim = "ind", -q_cap
                else:
                    continue
                u["flips"] += 1
                bus_types[bi] = 0                # PV → PQ at the reactive limit
                V_spec[bi] = 1.0                 # now only the NR start: flat
                Q_base[bi] += (q_lim - u["inj_q"]) / base_mva
                u["inj_q"] = q_lim
                changed = True
            else:
                if ((u["clamped"] == "cap" and vmag > u["vset"] + 1e-6) or
                        (u["clamped"] == "ind" and vmag < u["vset"] - 1e-6)):
                    if u["flips"] >= CLAMP_FLIP_LATCH:
                        u["latched"] = True   # [P4] stop hunting; hold this clamp
                        continue
                    u["flips"] += 1
                    Q_base[bi] -= u["inj_q"] / base_mva
                    u["inj_q"] = 0.0
                    u["clamped"] = None
                    bus_types[bi] = 1
                    V_spec[bi] = u["vset"]
                    changed = True
        if not changed:
            break

    # Final SVC/STATCOM output summary (for reporting).
    svc_results = []
    if svc_units and converged:
        S_svc = V * np.conj(Y @ V)
        for u in svc_units:
            bi = u["i"]
            if bus_types[bi] == 2:
                # On a swing bus the source holds the voltage and S_bus is its
                # supply of the whole network's Q. An SVC whose setpoint the
                # swing already meets has nothing to do (zero output); one set
                # above / below it runs to its capacitive / inductive limit
                # trying to reach it. That output is booked as a negative load
                # so the source's own Q excludes it.
                vmag = abs(V[bi])
                v2 = vmag * vmag if u["device"] == "svc" else 1.0
                err = u["vset"] - vmag
                q_out = (u["q_max"] * v2 if err > 1e-4
                         else u["q_min"] * v2 if err < -1e-4 else 0.0)
                bus_load_q_mvar[bi] -= q_out
                svc_results.append({
                    "id": u["id"], "name": u["name"], "device": u["device"],
                    "bus_id": buses[bi].id if bi < len(buses) else "",
                    "q_mvar": round(q_out, 3), "v_pu": round(vmag, 4),
                    "v_setpoint_pu": u["vset"], "q_min_mvar": u["q_min"],
                    "q_max_mvar": u["q_max"], "at_limit": q_out != 0.0,
                })
                continue
            q_out = (u["inj_q"] if u["clamped"] is not None
                     else S_svc[bi].imag * base_mva + bus_load_q_mvar[bi])
            svc_results.append({
                "id": u["id"], "name": u["name"], "device": u["device"],
                "bus_id": buses[bi].id if bi < len(buses) else "",
                "q_mvar": round(q_out, 3), "v_pu": round(abs(V[bi]), 4),
                "v_setpoint_pu": u["vset"], "q_min_mvar": u["q_min"],
                "q_max_mvar": u["q_max"], "at_limit": u["clamped"] is not None,
            })

    # ── Build results ──
    # Compute actual bus power injections from solved voltages.
    # S_bus = V * conj(Y @ V) gives the true injection at each bus,
    # including the swing bus whose scheduled injection is zero but
    # which actually supplies all system losses and unspecified power.
    I_bus = Y @ V
    S_bus = V * np.conj(I_bus)

    # Power carried by each busbar: outgoing branch flows plus local load.
    # Accumulated in the branch loop below; net injection (S_bus) alone is
    # ~0 for pass-through buses and for swing buses serving local load.
    s_through = np.zeros(n, dtype=complex)  # MVA

    # ── Branch flows ──
    # Currents are S / (√3 · V_actual): the SOLVED voltage magnitude at the
    # side the flow is measured at, not the nominal kV. At a sagging bus the
    # nominal-kV figure under-states the current by 1/V (0.92 pu → 8 %) and can
    # hide an overload. De-energized buses (V = 0) carry no flow; fall back to
    # 1 pu there only to avoid a divide-by-zero.
    def _vpu(k):
        return abs(V[k]) if abs(V[k]) > 1e-6 else 1.0

    # Bus ducts between a bus and a series branch (bus ─ duct ─ … ─ cable):
    # transparent, so they sit inside the bus group, but they carry that
    # branch's current at the bus end and have their own rating. Map each to
    # (bus, first series element) so the branch loop can report it. Ducts on
    # a bus-to-bus link are reported with the link instead (link_ducts).
    _link_duct_ids = {d.id for ds in link_ducts.values() for d in ds}

    def _duct_side(duct_id, port):
        """(bus_id, series_elem_id) first met from one port of a duct,
        walking closed transparent devices only; either may be None."""
        seen = {duct_id}
        queue = list(adjacency_ports.get((duct_id, port), []))
        while queue:
            nid = queue.pop(0)
            if nid in seen:
                continue
            seen.add(nid)
            if nid in bus_idx:
                return nid, None
            c = components.get(nid)
            if not c:
                continue
            if c.type in ("cable", "transformer", "autotransformer"):
                return None, nid
            if _is_transparent_and_closed(c):
                queue.extend(nb for nb in adjacency.get(nid, []) if nb not in seen)
        return None, None

    duct_on_branch = {}   # series elem id -> [(duct comp, bus id)]
    for c in project.components:
        if c.type != "bus_duct" or c.id in _link_duct_ids:
            continue
        (b1, e1), (b2, e2) = _duct_side(c.id, "from"), _duct_side(c.id, "to")
        if b1 and e2:
            duct_on_branch.setdefault(e2, []).append((c, b1))
        elif b2 and e1:
            duct_on_branch.setdefault(e1, []).append((c, b2))

    branch_results = []
    for elems, from_bus, to_bus, y, t, hv_bus, cable_voltages in branch_chains:
        i = bus_idx[from_bus]
        j = bus_idx[to_bus]

        if hv_bus is not None:
            # Transformer branch — use pi-model current equations
            if hv_bus == from_bus:
                # Tap on i (from) side
                I_i = (y / (t * t)) * V[i] - (y / t) * V[j]
                I_j = -(y / t) * V[i] + y * V[j]
            else:
                # Tap on j (to) side
                I_i = y * V[i] - (y / t) * V[j]
                I_j = -(y / t) * V[i] + (y / (t * t)) * V[j]
            s_ij = V[i] * np.conj(I_i)
            s_ji = V[j] * np.conj(I_j)
        else:
            # Simple series element
            i_branch_pu = (V[i] - V[j]) * y
            s_ij = V[i] * np.conj(i_branch_pu)
            s_ji = V[j] * np.conj(-i_branch_pu)

        p_mw = s_ij.real * base_mva
        q_mvar = s_ij.imag * base_mva
        s_mva = abs(s_ij) * base_mva
        losses_mw = (s_ij.real + s_ji.real) * base_mva

        # Outgoing flow counts toward the sending bus's through-power
        if s_ij.real > 0:
            s_through[i] += s_ij * base_mva
        if s_ji.real > 0:
            s_through[j] += s_ji * base_mva

        if elems is None:
            # Bus-to-bus link (no branch elements)
            from_bus_comp = components.get(from_bus)
            v_kv_from = from_bus_comp.props.get("voltage_kv", 11) if from_bus_comp else 11
            i_amps = (s_mva * 1000) / (math.sqrt(3) * v_kv_from * _vpu(i)) if v_kv_from > 0 else 0
            branch_results.append(LoadFlowBranch(
                elementId=f"link_{from_bus}_{to_bus}",
                element_name="Bus Link",
                from_bus=from_bus, to_bus=to_bus,
                p_mw=round(p_mw, 4), q_mvar=round(q_mvar, 4),
                s_mva=round(s_mva, 4), i_amps=round(i_amps, 2),
                loading_pct=0, losses_mw=round(losses_mw, 6),
            ))
            # A bus duct linking two bus sections carries the link's flow and
            # has its own current rating — report it like a cable, so an
            # overloaded busway is flagged instead of passing unchecked.
            for duct in link_ducts.get((from_bus, to_bus), []):
                rated_a = _prop_float(duct.props, "rated_current_a", 0)
                branch_results.append(LoadFlowBranch(
                    elementId=duct.id,
                    element_name=duct.props.get("name", duct.type),
                    from_bus=from_bus, to_bus=to_bus,
                    p_mw=round(p_mw, 4), q_mvar=round(q_mvar, 4),
                    s_mva=round(s_mva, 4), i_amps=round(i_amps, 2),
                    loading_pct=round(i_amps / rated_a * 100, 2) if rated_a > 0 else 0,
                    losses_mw=0,
                ))
        else:
            # Report flow for each element in the series chain.
            # NOTE (display-level): every element in a series chain carries the
            # SAME branch flow, so each element row repeats the chain's
            # p_mw/q_mvar. [EE-3] LOSSES are apportioned by each element's
            # I²R (resistance) share of the chain, so summing rows over a
            # chain now recovers the true chain loss — previously every row
            # repeated the FULL chain loss and the Load Flow Study Manager's
            # summed total was a multiple of the real figure.
            # For transformer chains, compute LV-side apparent power for accurate reporting
            s_lv_mva = abs(s_ji) * base_mva if hv_bus == from_bus else s_mva
            s_hv_mva = s_mva if hv_bus == from_bus else abs(s_ji) * base_mva
            hv_i, lv_i = (i, j) if hv_bus == from_bus else (j, i)

            # Per-element series impedance, mirroring the chain-assembly
            # arithmetic exactly (cables in transformer chains use the
            # bus-inferred voltage base) so the shares sum to 1.
            _elem_z = {}
            for elem in elems.values():
                if elem.type == "cable" and elem.id in cable_voltages:
                    _v = cable_voltages[elem.id]
                    _zb = (_v ** 2) / base_mva
                    _r = elem.props.get("r_per_km", 0.1) * elem.props.get("length_km", 1)
                    _x = elem.props.get("x_per_km", 0.08) * elem.props.get("length_km", 1)
                    # /n exactly as the chain assembly above and _get_impedance
                    # do — without it a parallel cable's I²R share is n× too
                    # large and the chain's losses are mis-apportioned against
                    # the transformer sharing its chain.
                    _npar = max(1, int(elem.props.get("num_parallel", 1) or 1))
                    _elem_z[elem.id] = complex(_r / _zb, _x / _zb) / _npar
                else:
                    _elem_z[elem.id] = _get_impedance(
                        elem, base_mva, v_lv_kv=cable_voltages.get(elem.id))
            _r_chain = sum(z.real for z in _elem_z.values())
            _mag_chain = sum(abs(z) for z in _elem_z.values())

            # Each element's own current in a chain with a transformer and no
            # bus inside: the chain is one stamped branch, but the current
            # changes at every turns ratio along it (see
            # chain_element_currents_a). Empty for a one-element or
            # cable-only chain, which carries one current throughout.
            _elem_amps = {}
            _order = chain_order_of.get(frozenset(elems.keys()))
            if hv_bus is not None and _order and len(_order) > 1:
                _ca, _cb = components.get(from_bus), components.get(to_bus)
                _elem_amps = chain_element_currents_a(
                    _order, from_bus, to_bus,
                    _ca.props.get("voltage_kv", 11) if _ca else 11,
                    _cb.props.get("voltage_kv", 11) if _cb else 11,
                    base_mva, V[i], V[j])

            for elem in elems.values():
                for duct, duct_bus in duct_on_branch.get(elem.id, []):
                    if duct_bus not in (from_bus, to_bus):
                        continue
                    # The branch's flow at the duct's bus end, at that bus's
                    # actual voltage.
                    k_end = i if duct_bus == from_bus else j
                    s_end = abs(s_ij if duct_bus == from_bus else s_ji) * base_mva
                    kv_end = components[duct_bus].props.get("voltage_kv", 11) or 11
                    i_duct = s_end * 1000 / (math.sqrt(3) * kv_end * _vpu(k_end))
                    rated_d = _prop_float(duct.props, "rated_current_a", 0)
                    branch_results.append(LoadFlowBranch(
                        elementId=duct.id, element_name=duct.props.get("name", duct.type),
                        from_bus=from_bus, to_bus=to_bus,
                        p_mw=round(p_mw, 4), q_mvar=round(q_mvar, 4),
                        s_mva=round(s_end, 4), i_amps=round(i_duct, 2),
                        loading_pct=round(i_duct / rated_d * 100, 2) if rated_d > 0 else 0,
                        losses_mw=0,
                    ))
                loading = 0
                # Row-local reporting direction; may be flipped for standalone
                # cables (see below). Magnitudes (s_mva, i_amps, losses) are
                # direction-independent, so only from/to and P/Q signs change.
                row_from, row_to = from_bus, to_bus
                row_p, row_q = p_mw, q_mvar
                if elem.type == "cable":
                    # Use the bus-inferred voltage for cables in transformer chains,
                    # falling back to the cable's own voltage_kv property
                    v_kv = cable_voltages.get(elem.id, elem.props.get("voltage_kv", 11))
                    # Use the power at the cable's voltage level
                    cable_s_mva, cable_v_pu = s_mva, _vpu(i)
                    if hv_bus is not None:
                        hv_v_kv = components.get(hv_bus).props.get("voltage_kv", 33) if components.get(hv_bus) else 33
                        # Cable on HV side uses HV power, LV side uses LV power
                        if abs(v_kv - hv_v_kv) <= abs(v_kv) * 0.5:
                            cable_s_mva, cable_v_pu = s_hv_mva, _vpu(hv_i)
                        else:
                            cable_s_mva, cable_v_pu = s_lv_mva, _vpu(lv_i)
                    elem_i_amps = ((cable_s_mva * 1000) / (math.sqrt(3) * v_kv * cable_v_pu)
                                   if v_kv > 0 else 0)
                    elem_i_amps = _elem_amps.get(elem.id, elem_i_amps)
                    rated_a = elem.props.get("rated_amps", 400) * max(1, int(elem.props.get("num_parallel", 1) or 1))
                    # Thermal loading is a CURRENT ratio (I / Iz), not S / S_nominal.
                    loading = (elem_i_amps / rated_a * 100) if rated_a > 0 else 0
                    # Orient a standalone cable branch by its own 'from'→'to'
                    # ports so the reported direction is deterministic (as drawn,
                    # typically source→load) instead of graph-walk order, then
                    # apply the user's optional manual flip (props.reverse).
                    if len(elems) == 1 and hv_bus is None:
                        port_from = _bus_via_port(elem.id, "from", adjacency_ports,
                                                  adjacency, components, bus_of)
                        swap = port_from == to_bus  # 'from' port sits on the to-side
                        if bool(elem.props.get("reverse", False)):
                            swap = not swap
                        if swap:
                            row_from, row_to = row_to, row_from
                            row_p, row_q = -row_p, -row_q
                elif elem.type in ("transformer", "autotransformer"):
                    # Report current at the LV side (higher current) using
                    # LV-side power at the LV zone's actual voltage (the zone
                    # voltage the impedance is based on, else the nameplate).
                    lv_kv = cable_voltages.get(elem.id) or min(
                        elem.props.get("voltage_hv_kv", 11),
                        elem.props.get("voltage_lv_kv", 0.42)
                    )
                    elem_i_amps = ((s_lv_mva * 1000) / (math.sqrt(3) * lv_kv * _vpu(lv_i))
                                   if lv_kv > 0 else 0)
                    elem_i_amps = _elem_amps.get(elem.id, elem_i_amps)
                    loading = _xfmr_loading_pct(elem, elem_i_amps)
                else:
                    from_bus_comp = components.get(from_bus)
                    v_kv_fb = from_bus_comp.props.get("voltage_kv", 11) if from_bus_comp else 11
                    elem_i_amps = ((s_mva * 1000) / (math.sqrt(3) * v_kv_fb * _vpu(i))
                                   if v_kv_fb > 0 else 0)

                # [EE-3] this element's I²R share of the chain loss
                if _r_chain > 1e-12:
                    _share = max(0.0, _elem_z[elem.id].real) / _r_chain
                elif _mag_chain > 1e-12:
                    _share = abs(_elem_z[elem.id]) / _mag_chain
                else:
                    _share = 1.0 / max(1, len(elems))

                branch_results.append(LoadFlowBranch(
                    elementId=elem.id,
                    element_name=elem.props.get("name", elem.type),
                    from_bus=row_from, to_bus=row_to,
                    p_mw=round(row_p, 4), q_mvar=round(row_q, 4),
                    s_mva=round(s_mva, 4), i_amps=round(elem_i_amps, 2),
                    loading_pct=round(loading, 2),
                    losses_mw=round(losses_mw * _share, 6),
                ))

    # ── Bus results ──
    def _through(branch, local):
        """Combine branch through-flow with the local P (or Q) at a bus.

        A local CONSUMER (positive `local`: loads, motors) is served in addition
        to whatever the bar passes downstream, so it adds on top of the outgoing
        branch flow. A local INJECTOR (negative `local`: capacitor banks,
        over-excited machines) instead FEEDS the bar — its output leaves through
        the branches and is therefore already captured in `s_through`. Adding the
        negative load on top then cancels the value to ~0 (the "capacitor bus
        reports 0 kVAr" bug), so a net injection is reported directly with its
        own (leading/supplying) sign rather than double-counted against its own
        export.
        """
        return branch + local if local >= 0 else local

    bus_results = {}
    for bus in buses:
        i = bus_idx[bus.id]
        v_kv = bus.props.get("voltage_kv", 0.4 if bus.type == "distribution_board" else 11)
        # Busbar through-power: outgoing branch flows + the local load it
        # serves (zero for de-energized buses — their load is unserved)
        s_th = (complex(_through(s_through[i].real, bus_load_p_mw[i]),
                        _through(s_through[i].imag, bus_load_q_mvar[i]))
                if i not in dispatch["dead_idx"] else complex(0, 0))
        bus_results[bus.id] = LoadFlowBus(
            bus_id=bus.id,
            bus_name=bus.props.get("name", bus.id),
            voltage_pu=round(abs(V[i]), 6),
            voltage_kv=round(abs(V[i]) * v_kv, 4),
            angle_deg=round(math.degrees(np.angle(V[i])), 4),
            p_mw=round(S_bus[i].real * base_mva, 4),
            q_mvar=round(S_bus[i].imag * base_mva, 4),
            energized=i not in dispatch["dead_idx"],
            p_through_mw=round(s_th.real, 4),
            q_through_mvar=round(s_th.imag, 4),
        )

    # ── Source-connected transformers (one bus end, one source end) ──
    # Transformers whose HV side connects to a utility/generator (not a bus) are
    # skipped by the bus-to-bus chain logic above, so their loading is never computed.
    # We handle them here: find the single connected bus, then split the bus's
    # total source injection equally among all active source-connected transformers
    # at that bus (handles the case of parallel utility + generator incomer TXs).
    processed_elem_ids = {eid for chain_key in processed_chains for eid in chain_key}

    # Map bus_id -> list of active source-connected transformer components
    source_tx_by_bus: dict[str, list] = {}
    for comp in project.components:
        if comp.type not in ("transformer", "autotransformer") or comp.id in processed_elem_ids:
            continue
        results = _find_bus_paths(comp.id, adjacency, components, bus_of)
        if len(results) != 1:
            continue  # 0 buses (isolated) or 2 buses (already handled above)
        bus_id = results[0][0]
        source_tx_by_bus.setdefault(bus_id, []).append(comp)

    # Detect which source-connected TXs connect to a utility source.
    # Walk from each TX away from the bus to find what's on the other side.
    _utility_tx_bus_map: dict[str, list] = {}  # bus_id -> [(tx_comp, util_comp)]
    _utility_tx_ids = set()
    for bus_id, tx_list in source_tx_by_bus.items():
        for tx in tx_list:
            visited_src = set()
            for cid, mapped in bus_of.items():
                if mapped == bus_id:
                    visited_src.add(cid)
            visited_src.add(tx.id)
            src_queue = [nb for nb in adjacency.get(tx.id, []) if nb not in visited_src]
            util_found = None
            while src_queue and not util_found:
                nid = src_queue.pop(0)
                if nid in visited_src:
                    continue
                visited_src.add(nid)
                c = components.get(nid)
                if not c:
                    continue
                if c.type == "utility":
                    util_found = c
                elif _is_transparent_and_closed(c):
                    for nb in adjacency.get(nid, []):
                        if nb not in visited_src:
                            src_queue.append(nb)
            if util_found:
                _utility_tx_bus_map.setdefault(bus_id, []).append((tx, util_found))
                _utility_tx_ids.add(tx.id)

    # Non-utility source-connected TXs (generator incomers, etc.)
    def _live_source_beyond(tx, bus_id):
        """True if a source is reachable from *tx* away from its bus through
        closed devices and series elements. A live source behind a
        transformer normally gets its own terminal bus (insert_implicit_load_
        buses), making the unit a two-bus branch — so a transformer left here
        with no live source beyond is OPEN-ENDED (e.g. a generator incomer
        behind an open breaker) and carries no power."""
        seen = {cid for cid, mapped in bus_of.items() if mapped == bus_id} | {tx.id}
        queue = [nb for nb in adjacency.get(tx.id, []) if nb not in seen]
        while queue:
            nid = queue.pop(0)
            if nid in seen:
                continue
            seen.add(nid)
            c = components.get(nid)
            if not c:
                continue
            if c.type in DISPATCHABLE_SOURCE_TYPES or c.type in ("battery", "utility"):
                return True
            if _is_transparent_and_closed(c) or c.type in ("cable", "transformer", "autotransformer"):
                queue.extend(nb for nb in adjacency.get(nid, []) if nb not in seen)
        return False

    for bus_id, tx_list in source_tx_by_bus.items():
        non_util_txs = [tx for tx in tx_list if tx.id not in _utility_tx_ids]
        if not non_util_txs:
            continue
        bus_i = bus_idx[bus_id]
        # Open-ended units carry nothing: report them at zero rather than
        # handing them a share of the bus injection (which on a swing bus
        # is the whole island's supply — a dead incomer read 40 % loaded).
        for tx in [t for t in non_util_txs if not _live_source_beyond(t, bus_id)]:
            branch_results.append(LoadFlowBranch(
                elementId=tx.id, element_name=tx.props.get("name", tx.type),
                from_bus=_find_source_side_neighbor(tx.id, bus_id, adjacency, bus_of),
                to_bus=bus_id, p_mw=0.0, q_mvar=0.0, s_mva=0.0, i_amps=0.0,
                loading_pct=0.0, losses_mw=0,
            ))
        non_util_txs = [t for t in non_util_txs if _live_source_beyond(t, bus_id)]
        if not non_util_txs:
            continue
        n_sources = len(non_util_txs)
        s_net_pu = S_bus[bus_i] - complex(P_spec[bus_i], Q_spec[bus_i])
        s_net_mva = abs(s_net_pu) * base_mva
        s_per_tx = s_net_mva / n_sources if n_sources > 0 else 0
        p_per_tx = (s_net_pu.real * base_mva) / n_sources if n_sources > 0 else 0
        q_per_tx = (s_net_pu.imag * base_mva) / n_sources if n_sources > 0 else 0

        for tx in non_util_txs:
            lv_kv = min(
                tx.props.get("voltage_hv_kv", 11),
                tx.props.get("voltage_lv_kv", 0.42)
            )
            elem_i_amps = (s_per_tx * 1000) / (math.sqrt(3) * lv_kv * _vpu(bus_i)) if lv_kv > 0 else 0
            loading = _xfmr_loading_pct(tx, elem_i_amps)
            source_side = _find_source_side_neighbor(tx.id, bus_id, adjacency, bus_of)
            branch_results.append(LoadFlowBranch(
                elementId=tx.id,
                element_name=tx.props.get("name", tx.type),
                from_bus=source_side, to_bus=bus_id,
                p_mw=round(p_per_tx, 4), q_mvar=round(q_per_tx, 4),
                s_mva=round(s_per_tx, 4), i_amps=round(elem_i_amps, 2),
                loading_pct=round(loading, 2), losses_mw=0,
            ))

    # ── Source output annotations ──
    #
    # SOURCE MODEL — PROPORTIONAL LOAD SHARING (DROOP)
    # ──────────────────────────────────────────────────
    # On a swing bus, S_bus = total injection the bus must provide to the network.
    # ALL sources at that bus (generators + utility TX) share S_bus proportionally
    # by their rated MVA.  This models droop-based load sharing and gives uniform
    # loading across all sources connected to the bus.
    #
    # When utility is directly connected (infinite bus): generators at rated,
    # utility absorbs/supplies the residual (standard swing model).
    #
    # On non-swing PQ buses: NR enforces P_spec → generators at scheduled output.
    _SOURCE_TYPES = {"generator", "solar_pv", "wind_turbine", "battery"}

    for bus in buses:
        bus_i = bus_idx[bus.id]
        v_kv_actual = abs(V[bus_i]) * bus.props.get("voltage_kv", 11)
        is_swing = (bus_types[bus_i] == 2)
        has_utility = bus.id in _utility_bus_ids
        has_utility_via_tx = bus.id in _utility_tx_bus_map

        all_at_bus = _find_components_at_bus(bus.id, adjacency, components)
        gen_sources = [s for s in all_at_bus if s.type in _SOURCE_TYPES]
        util_sources = [s for s in all_at_bus if s.type == "utility"]

        # ── Swing bus: attribute each merit-dispatched source its dispatched
        # output; the residual (remainder + losses) is shared among the
        # balancing entries (utility TX / balancer generators) by rating ──
        if is_swing and gen_sources:
            # Total demand on this bus's sources: network injection plus the
            # local load, which NR's slack accounting cannot see (local P/Q
            # specs are ignored at the swing bus).
            s_actual = (S_bus[bus_i] * base_mva
                        + complex(bus_load_p_mw[bus_i], bus_load_q_mvar[bus_i]))

            dispatched_here = []  # (src, p_mw, q_mvar)
            source_pool = []      # residual sharers: (kind, object(s), rated_mva)
            for src in gen_sources:
                if src.id in dispatch["dispatched_by_comp"]:
                    p_d, q_d = dispatch["dispatched_by_comp"][src.id]
                    dispatched_here.append((src, p_d, q_d))
                else:
                    _p, _q, s_rated, rated_mva = _source_output_mva(src)
                    source_pool.append(('gen', src, rated_mva))

            if has_utility_via_tx and not has_utility:
                # Utility behind TX: TX rating limits utility contribution
                for tx, util in _utility_tx_bus_map[bus.id]:
                    tx_rated = tx.props.get("rated_mva", 10)
                    source_pool.append(('util_tx', (tx, util), tx_rated))

            s_residual = s_actual - complex(
                sum(p for _s, p, _q in dispatched_here),
                sum(q for _s, _p, q in dispatched_here))
            total_pool_mva = sum(entry[2] for entry in source_pool)

            for src, p_out, q_out in dispatched_here:
                _p, _q, _s, rated_mva = _source_output_mva(src)
                s_out = math.hypot(p_out, q_out)
                loading = (s_out / rated_mva * 100) if rated_mva > 0 else 0
                i_amps = (s_out * 1000) / (math.sqrt(3) * v_kv_actual) if v_kv_actual > 0 else 0
                branch_results.append(LoadFlowBranch(
                    elementId=src.id,
                    element_name=src.props.get("name", src.type),
                    from_bus=src.id, to_bus=bus.id,
                    p_mw=round(p_out, 4), q_mvar=round(q_out, 4),
                    s_mva=round(s_out, 4), i_amps=round(i_amps, 2),
                    loading_pct=round(loading, 2), losses_mw=0,
                ))

            for kind, obj, rated_mva in source_pool:
                if total_pool_mva <= 0 or rated_mva <= 0:
                    continue
                fraction = rated_mva / total_pool_mva
                p_out = s_residual.real * fraction
                q_out = s_residual.imag * fraction
                s_out = abs(s_residual) * fraction
                loading = s_out / rated_mva * 100

                if kind == 'gen':
                    src = obj
                    i_amps = (s_out * 1000) / (math.sqrt(3) * v_kv_actual) if v_kv_actual > 0 else 0
                    branch_results.append(LoadFlowBranch(
                        elementId=src.id,
                        element_name=src.props.get("name", src.type),
                        from_bus=src.id, to_bus=bus.id,
                        p_mw=round(p_out, 4), q_mvar=round(q_out, 4),
                        s_mva=round(s_out, 4), i_amps=round(i_amps, 2),
                        loading_pct=round(loading, 2), losses_mw=0,
                    ))
                elif kind == 'util_tx':
                    tx, util = obj
                    # Utility TX annotation
                    lv_kv = min(tx.props.get("voltage_hv_kv", 11),
                                tx.props.get("voltage_lv_kv", 0.42))
                    tx_i_amps = (s_out * 1000) / (math.sqrt(3) * lv_kv * _vpu(bus_i)) if lv_kv > 0 else 0
                    branch_results.append(LoadFlowBranch(
                        elementId=tx.id,
                        element_name=tx.props.get("name", tx.type),
                        from_bus=util.id, to_bus=bus.id,
                        p_mw=round(p_out, 4), q_mvar=round(q_out, 4),
                        s_mva=round(s_out, 4), i_amps=round(tx_i_amps, 2),
                        loading_pct=round(loading, 2), losses_mw=0,
                    ))
                    # Utility source annotation
                    util_base = _utility_loading_base_mva(util)
                    util_loading = (s_out / util_base * 100) if util_base > 0 else 0
                    util_i_amps = (s_out * 1000) / (math.sqrt(3) * v_kv_actual) if v_kv_actual > 0 else 0
                    branch_results.append(LoadFlowBranch(
                        elementId=util.id,
                        element_name=util.props.get("name", "Utility"),
                        from_bus=util.id, to_bus=bus.id,
                        p_mw=round(p_out, 4), q_mvar=round(q_out, 4),
                        s_mva=round(s_out, 4), i_amps=round(util_i_amps, 2),
                        loading_pct=round(util_loading, 2), losses_mw=0,
                    ))

            # Track actual gen output for direct-utility residual calc
            gen_pool_mva = sum(e[2] for e in source_pool if e[0] == 'gen')
            _gen_share = gen_pool_mva / total_pool_mva if total_pool_mva > 0 else 0
            _gen_actual_p = (sum(p for _s, p, _q in dispatched_here)
                             + s_residual.real * _gen_share)
            _gen_actual_q = (sum(q for _s, _p, q in dispatched_here)
                             + s_residual.imag * _gen_share)

        elif gen_sources:
            # Non-swing bus: NR enforces P_spec → sources sit at their
            # dispatched output (full available for must_run, merit-order
            # allocation otherwise).
            # [gap #6] At a PV bus the generator's reactive output is whatever
            # holds the setpoint voltage, not its scheduled/dispatched Q.
            # Recover the true Q from the converged solution — net reactive
            # injection at the bus (Im{V·conj(Y·V)}) plus the local load Q —
            # and split it across the bus's generators by rating. P is
            # unchanged (NR enforced P_spec).
            # Recover the source's true reactive from the solved bus injection
            # whenever this bus regulates voltage — either currently a PV bus, or
            # a voltage-regulating generator/inverter that has clamped to PQ at
            # its reactive limit (the pinned Q lives in the solution, not in the
            # scheduled dispatch). Otherwise use the scheduled/dispatched Q.
            pv_q_solved = None
            gen_rated_total = 0.0
            if bus_types[bus_i] == 1 or bus_i in gen_pv_units or bus_i in ibr_pv_units:
                q_inj = (V[bus_i] * np.conj(Y[bus_i, :] @ V)).imag * base_mva
                pv_q_solved = q_inj + bus_load_q_mvar[bus_i]
                gen_rated_total = sum(_source_output_mva(s)[3] for s in gen_sources
                                      if _source_output_mva(s)[3] > 0)
            for src in gen_sources:
                _p, _q, s_rated, rated_mva = _source_output_mva(src)
                if rated_mva <= 0:
                    continue
                _p, _q = dispatch["dispatched_by_comp"].get(src.id, (_p, _q))
                if pv_q_solved is not None and gen_rated_total > 0:
                    _q = pv_q_solved * (rated_mva / gen_rated_total)
                s_disp = math.hypot(_p, _q)
                i_amps = (s_disp * 1000) / (math.sqrt(3) * v_kv_actual) if v_kv_actual > 0 else 0
                branch_results.append(LoadFlowBranch(
                    elementId=src.id,
                    element_name=src.props.get("name", src.type),
                    from_bus=src.id, to_bus=bus.id,
                    p_mw=round(_p, 4), q_mvar=round(_q, 4),
                    s_mva=round(s_disp, 4), i_amps=round(i_amps, 2),
                    loading_pct=round(s_disp / rated_mva * 100, 2), losses_mw=0,
                ))

        # ── Utility source annotations (directly connected) ──
        if util_sources:
            s_bus_total = S_bus[bus_i] * base_mva
            # On the swing bus, NR ignores local P/Q specs: loads and source
            # injections at this bus are invisible to S_bus. The utility's
            # real output = network injection + local load − local generation,
            # otherwise PV serving a local load shows up as phantom utility
            # import/export.
            s_local_load = complex(bus_load_p_mw[bus_i], bus_load_q_mvar[bus_i]) \
                if is_swing else complex(0, 0)
            if gen_sources and is_swing:
                s_util = complex(s_bus_total.real + s_local_load.real - _gen_actual_p,
                                 s_bus_total.imag + s_local_load.imag - _gen_actual_q)
            elif gen_sources:
                gen_p_disp = sum(dispatch["dispatched_by_comp"].get(
                    s.id, _source_output_mva(s)[:2])[0] for s in gen_sources)
                gen_q_disp = sum(dispatch["dispatched_by_comp"].get(
                    s.id, _source_output_mva(s)[:2])[1] for s in gen_sources)
                s_util = complex(s_bus_total.real - gen_p_disp,
                                 s_bus_total.imag - gen_q_disp)
            else:
                s_util = s_bus_total + s_local_load

            for util in util_sources:
                util_base = _utility_loading_base_mva(util)
                s_out = abs(s_util)
                loading = (s_out / util_base * 100) if util_base > 0 else 0
                i_amps = (s_out * 1000) / (math.sqrt(3) * v_kv_actual) if v_kv_actual > 0 else 0
                branch_results.append(LoadFlowBranch(
                    elementId=util.id,
                    element_name=util.props.get("name", "Utility"),
                    from_bus=util.id, to_bus=bus.id,
                    p_mw=round(s_util.real, 4), q_mvar=round(s_util.imag, 4),
                    s_mva=round(s_out, 4), i_amps=round(i_amps, 2),
                    loading_pct=round(loading, 2), losses_mw=0,
                ))

        # ── Utility behind TX (no generators at this bus) ──
        # When there are no generators, the utility TX handles the full S_bus.
        # (When generators ARE present, utility TX is handled in the pool above.)
        if has_utility_via_tx and not gen_sources:
            s_bus_total = S_bus[bus_i] * base_mva
            # Same swing-bus correction as above: count the local load the
            # solver's slack accounting can't see.
            if is_swing:
                s_bus_total += complex(bus_load_p_mw[bus_i], bus_load_q_mvar[bus_i])
            tx_util_list = _utility_tx_bus_map[bus.id]
            n_util_tx = len(tx_util_list)
            for tx, util in tx_util_list:
                s_this_tx = complex(s_bus_total.real / n_util_tx,
                                    s_bus_total.imag / n_util_tx)
                s_this_mva = abs(s_this_tx)

                lv_kv = min(tx.props.get("voltage_hv_kv", 11),
                            tx.props.get("voltage_lv_kv", 0.42))
                tx_i_amps = (s_this_mva * 1000) / (math.sqrt(3) * lv_kv * _vpu(bus_i)) if lv_kv > 0 else 0
                tx_loading = _xfmr_loading_pct(tx, tx_i_amps)
                branch_results.append(LoadFlowBranch(
                    elementId=tx.id,
                    element_name=tx.props.get("name", tx.type),
                    from_bus=util.id, to_bus=bus.id,
                    p_mw=round(s_this_tx.real, 4), q_mvar=round(s_this_tx.imag, 4),
                    s_mva=round(s_this_mva, 4), i_amps=round(tx_i_amps, 2),
                    loading_pct=round(tx_loading, 2), losses_mw=0,
                ))

                util_base = _utility_loading_base_mva(util)
                util_loading = (s_this_mva / util_base * 100) if util_base > 0 else 0
                util_i_amps = (s_this_mva * 1000) / (math.sqrt(3) * v_kv_actual) if v_kv_actual > 0 else 0
                branch_results.append(LoadFlowBranch(
                    elementId=util.id,
                    element_name=util.props.get("name", "Utility"),
                    from_bus=util.id, to_bus=bus.id,
                    p_mw=round(s_this_tx.real, 4), q_mvar=round(s_this_tx.imag, 4),
                    s_mva=round(s_this_mva, 4), i_amps=round(util_i_amps, 2),
                    loading_pct=round(util_loading, 2), losses_mw=0,
                ))

    # ── Voltage mismatch warnings ──
    # Check every device in transformer chains for incorrect voltage ratings.
    # Walk from each bus through transparent devices to find all components
    # on each side of the transformer and verify their voltage ratings.
    voltage_warnings = []
    voltage_warnings.extend(grid_impedance_warnings)  # weak-grid utilities
    voltage_warnings.extend(multi_xfmr_chain_warnings)  # [EE-2]
    voltage_warnings.extend(input_warnings)  # [EE-8]
    voltage_warnings.extend(oltc_warnings)  # tap changer at limit / unsettled
    # A load/source behind a cable or transformer whose own rating disagrees
    # with the zone it hangs in: its terminal is modelled at the zone voltage
    # (insert_implicit_load_buses), and the rating is the likely error.
    for b in buses:
        if not b.id.startswith(SYNTHETIC_BUS_PREFIX):
            continue
        el = components.get(b.id[len(SYNTHETIC_BUS_PREFIX):])
        if el is None:
            continue
        own = _prop_float(el.props, "voltage_kv", 0.0)
        zone = _prop_float(b.props, "voltage_kv", 0.0)
        if own > 0 and zone > 0 and abs(own - zone) > 0.15 * zone:
            voltage_warnings.append(LoadFlowWarning(
                elementId=el.id, element_name=str(el.props.get("name", el.id)),
                message=(f"Voltage mismatch: rated {own:g} kV, but it is fed at "
                         f"{zone:g} kV through its cable/transformer — modelled at "
                         f"{zone:g} kV; check its rating."),
                expected_kv=round(zone, 3), actual_kv=round(own, 3),
            ))
    voltage_warnings.extend(dispatch["warnings"])

    # PV generators that hit their reactive capability: they can no longer hold
    # their voltage setpoint (this is exactly the "reported holding voltage
    # while demanding Q it can't supply" failure — now flagged, not hidden).
    for u in gen_pv_units.values():
        if u["clamped"] is not None:
            _lim = "over-excitation (Q_max)" if u["clamped"] == "over" else "under-excitation (Q_min)"
            _latch_note = (f" [P4] Clamp/revert oscillated {u['flips']} times — "
                            "latched at this clamp for the rest of the solve rather "
                            "than left hunting." if u["latched"] else "")
            voltage_warnings.append(LoadFlowWarning(
                elementId=u["id"],
                element_name=str(u["name"]),
                message=(f"Generator hit its reactive limit at {_lim}: pinned at "
                         f"{round(u['inj_q'], 2)} MVAr and no longer holding "
                         f"{round(u['vset'], 3)} p.u. — bus voltage floats.{_latch_note}"),
            ))

    # Voltage-regulating storage inverters that hit their kVA capability circle:
    # the same hidden-infeasibility flag as generators — a clamped inverter is
    # pinned at its reactive limit and no longer holds its voltage setpoint.
    for u in ibr_pv_units.values():
        if u["clamped"] is not None:
            _lim = ("capacitive limit (supplying vars)" if u["clamped"] == "cap"
                    else "inductive limit (absorbing vars)")
            _latch_note = (f" [P4] Clamp/revert oscillated {u['flips']} times — "
                            "latched at this clamp for the rest of the solve rather "
                            "than left hunting." if u["latched"] else "")
            voltage_warnings.append(LoadFlowWarning(
                elementId=u["ids"][0],
                element_name=str(u["name"]),
                message=(f"Inverter hit its reactive capability at the {_lim}: "
                         f"pinned at {round(u['inj_q'], 2)} MVAr and no longer "
                         f"holding {round(u['vset'], 3)} p.u. — bus voltage floats."
                         f"{_latch_note}"),
            ))

    if _rescued_names:
        _rn = ", ".join(sorted(_rescued_names))
        voltage_warnings.append(LoadFlowWarning(
            elementId="", element_name=_rn,
            message=(f"The solve diverged with {_rn} holding "
                     f"{'its' if len(_rescued_names) == 1 else 'their'} voltage "
                     "setpoint — the setpoint needs more reactive power than the "
                     "rating allows (or conflicts with a nearby source's setpoint). "
                     "Solved with the unit(s) started at their reactive limit; any "
                     "still pinned there are listed separately.")))

    warned_ids = set()  # Avoid duplicate warnings for the same component
    tolerance = 0.15  # 15% mismatch threshold

    for elems, from_bus, to_bus, y, t, hv_bus, cvs in branch_chains:
        if elems is None:
            continue  # Skip bus links — they carry no elements

        if hv_bus is None:
            # Cable-only chain: no transformer, so there is no boundary to
            # walk — the whole chain sits in ONE voltage zone, and the chain
            # builder has already resolved it into cvs. The engine now refers
            # every cable to that zone's base whatever its own voltage_kv prop
            # says ([EE-12 mirror], see _get_impedance), so this warning is
            # about the DRAWING disagreeing with the network, not about a
            # wrong answer. It still earns its place: the frontend guards
            # (voltage.js zone propagation, Components.validate's own 15%
            # cable-vs-bus check) do not exist for API / Python-client
            # payloads, and the bus-change dialog can be dismissed.
            for eid, e in elems.items():
                if e.type != "cable" or eid in warned_ids:
                    continue
                expected_v = cvs.get(eid, 0) or 0
                actual_v = e.props.get("voltage_kv", 0) or 0
                if expected_v <= 0 or actual_v <= 0:
                    continue
                if abs(actual_v - expected_v) / expected_v > tolerance:
                    warned_ids.add(eid)
                    voltage_warnings.append(LoadFlowWarning(
                        elementId=eid,
                        element_name=e.props.get("name", e.type),
                        message=(f"Voltage mismatch: rated {actual_v} kV, "
                                 f"expected {expected_v} kV from connected bus"),
                        expected_kv=round(expected_v, 3),
                        actual_kv=round(actual_v, 3),
                    ))
            continue

        # Determine bus voltages for each side
        from_v = components[from_bus].props.get("voltage_kv", 0) if from_bus in components else 0
        to_v = components[to_bus].props.get("voltage_kv", 0) if to_bus in components else 0

        # Every transformer in the chain is a walk boundary. Stopping at only
        # the first one let the walk from the far bus cross a second
        # (cascaded, e.g. step-up/step-down) unit and judge the cable between
        # them against the wrong bus voltage.
        xfmr_ids = {eid for eid, e in elems.items()
                    if e.type in ("transformer", "autotransformer")}
        if not xfmr_ids:
            continue

        # Walk from each bus toward the transformer, collecting ALL components on that side
        for side_bus, expected_v in [(from_bus, from_v), (to_bus, to_v)]:
            if expected_v <= 0:
                continue
            visited = {side_bus}
            stack = list(adjacency.get(side_bus, []))
            while stack:
                nid = stack.pop()
                if nid in visited or nid in xfmr_ids:
                    continue
                visited.add(nid)
                # Don't cross into another bus
                if nid in bus_idx and nid != side_bus:
                    continue
                comp = components.get(nid)
                if not comp:
                    continue

                # Check voltage property based on component type
                actual_v = 0
                if comp.type == "cable":
                    actual_v = comp.props.get("voltage_kv", 0)
                elif comp.type in ("cb", "switch", "fuse", "surge_arrester"):
                    actual_v = comp.props.get("rated_voltage_kv", 0)
                elif comp.type in ("ct", "pt"):
                    actual_v = comp.props.get("voltage_kv", 0)

                if actual_v > 0 and abs(actual_v - expected_v) / expected_v > tolerance and comp.id not in warned_ids:
                    warned_ids.add(comp.id)
                    voltage_warnings.append(LoadFlowWarning(
                        elementId=comp.id,
                        element_name=comp.props.get("name", comp.type),
                        message=f"Voltage mismatch: rated {actual_v} kV, expected {expected_v} kV from connected bus",
                        expected_kv=round(expected_v, 3),
                        actual_kv=round(actual_v, 3),
                    ))

                # Continue walking through chain elements and transparent devices
                if comp.id in elems or _is_transparent_and_closed(comp):
                    for neighbor in adjacency.get(nid, []):
                        if neighbor not in visited:
                            stack.append(neighbor)

        # Cables between cascaded transformers touch neither bus; judge them
        # against the zone voltage the chain builder resolved for them.
        for eid, e in elems.items():
            if e.type != "cable" or eid in warned_ids:
                continue
            expected_v = cvs.get(eid, 0) or 0
            actual_v = e.props.get("voltage_kv", 0) or 0
            if expected_v > 0 and actual_v > 0 and abs(actual_v - expected_v) / expected_v > tolerance:
                warned_ids.add(eid)
                voltage_warnings.append(LoadFlowWarning(
                    elementId=eid,
                    element_name=e.props.get("name", e.type),
                    message=(f"Voltage mismatch: rated {actual_v} kV, "
                             f"expected {expected_v} kV for its position in the chain"),
                    expected_kv=round(expected_v, 3),
                    actual_kv=round(actual_v, 3),
                ))

    # ── Dispatch summary ──
    # Balancer (slack) sources: actual output = network injection at the
    # swing bus plus the local load it also serves, split proportionally by
    # rating when several balancers share a bus (droop, as in the annotations).
    # GENERATOR balancers are attributed ISLAND-wide instead (slack output =
    # Σ island net injections + island load − island dispatched injections):
    # their connection bus is not necessarily the island's swing bus (e.g. a
    # user-labelled Swing bus elsewhere), where the per-bus formula reads ~0.
    island_of = dispatch.get("island_of", {})
    # Buses whose reactive output is held by a voltage-regulating unit of
    # their own (SVC/STATCOM, PV-bus generator, voltage-mode inverter —
    # regulating or clamped at a limit). Their solved Q is that unit's, never
    # the island balancer's, so the island-wide Q sum leaves them out.
    _reg_q_buses = ({u["i"] for u in svc_units} | set(gen_pv_units)
                    | set(ibr_pv_units))
    balancer_entries = {}
    for entry in dispatch["entries"]:
        if entry["role"] == "balancer" and entry["bus_id"]:
            balancer_entries.setdefault(entry["bus_id"], []).append(entry)
    for bus_id, entries_at_bus in balancer_entries.items():
        bi = bus_idx[bus_id]
        inj = dispatch["injections"].get(bi, (0.0, 0.0))
        gen_balanced = all(e["source_type"] == "generator" for e in entries_at_bus)
        if gen_balanced:
            isl = island_of.get(bi)
            isl_buses = [i for i in range(len(buses)) if island_of.get(i) == isl]
            p_out = (sum(S_bus[i].real * base_mva + bus_load_p_mw[i] for i in isl_buses)
                     - sum(dispatch["injections"].get(i, (0.0, 0.0))[0] for i in isl_buses))
            q_buses = [i for i in isl_buses
                       if i == bi or i not in _reg_q_buses or bus_types[i] == 2]
            q_out = (sum(S_bus[i].imag * base_mva + bus_load_q_mvar[i] for i in q_buses)
                     - sum(dispatch["injections"].get(i, (0.0, 0.0))[1] for i in q_buses))
        else:
            p_out = S_bus[bi].real * base_mva + bus_load_p_mw[bi] - inj[0]
            q_out = S_bus[bi].imag * base_mva + bus_load_q_mvar[bi] - inj[1]
        n_bal = len(entries_at_bus)
        weights = []
        for entry in entries_at_bus:
            comp = components.get(entry["source_id"])
            if comp is not None and comp.type == "utility":
                weights.append(_utility_loading_base_mva(comp))
            elif comp is not None:
                weights.append(_source_output_mva(comp)[3] or 1.0)
            else:
                weights.append(1.0)
        w_total = sum(weights) or float(n_bal)
        for entry, w in zip(entries_at_bus, weights):
            entry["dispatched_mw"] = round(p_out * (w / w_total), 4)
            entry["dispatched_mvar"] = round(q_out * (w / w_total), 4)
            # Sync the canvas badge for generator balancers — the annotation
            # pass ran before this fill and fell back to rated output
            if entry["source_type"] == "generator":
                comp = components.get(entry["source_id"])
                rated = _source_output_mva(comp)[3] if comp is not None else 0
                # The slack's reactive output is whatever the solve demanded of
                # it — NOT rated-pf Q. Rebuilding Q from the nameplate pf hid a
                # reactive overload (a 0.6 pf island load read 42 % instead of
                # 60 %) and over-stated a unity-pf one.
                p_b = entry["dispatched_mw"]
                q_b = entry["dispatched_mvar"]
                s_b = math.hypot(p_b, q_b)
                v_pu_b = abs(V[bi]) if abs(V[bi]) > 1e-6 else 1.0
                for br in branch_results:
                    if br.elementId == entry["source_id"]:
                        br.p_mw = round(p_b, 4)
                        br.q_mvar = round(q_b, 4)
                        br.s_mva = round(s_b, 4)
                        br.loading_pct = round(s_b / rated * 100, 2) if rated > 0 else 0
                        # Current at the bus it feeds, as every other source
                        # row is reported (its own voltage_kv may be absent
                        # or stale).
                        v_kv_b = _prop_float(buses[bi].props, "voltage_kv", 0.0) or (
                            _prop_float(comp.props, "voltage_kv", 0.4) if comp is not None else 0.4)
                        br.i_amps = (round((s_b * 1000) / (math.sqrt(3) * v_kv_b * v_pu_b), 2)
                                     if v_kv_b > 0 else 0)
                        break
            # Utility supplying beyond its declared capacity → overload warning
            cap = entry["available_mw"]
            if (entry["source_type"] == "utility" and cap > 0
                    and entry["dispatched_mw"] > cap * 1.005):
                voltage_warnings.append(LoadFlowWarning(
                    elementId=entry["source_id"],
                    element_name=entry["source_name"],
                    message=(f"Utility '{entry['source_name']}' supplies "
                             f"{_fmt_power_mw(entry['dispatched_mw'])}, exceeding its "
                             f"supply capacity of {_fmt_power_mw(cap)} — consider "
                             "standby generation or load reduction."),
                ))

    dispatch_results = [DispatchEntry(**e) for e in dispatch["entries"]]

    # Collapse synthetic terminal buses out of the user-facing result: drop
    # their bus rows and re-point any branch endpoint that lands on one back
    # to the real load/source it represents (syn id = prefix + component id).
    #
    # A SOURCE terminal needs the extra step the weak-grid block below also
    # takes: the source's OWN row (source → its terminal bus) and its dispatch
    # entry would otherwise collapse to a self-loop, so those re-anchor to the
    # point of supply — the far end of the feeder — leaving the result reading
    # exactly like the equivalent user-drawn-bus network.
    if not include_synthetic:
        syn_ids = {bid for bid in bus_results if is_synthetic_bus(bid)}
        if syn_ids:
            comp_of = {bid: bid[len(SYNTHETIC_BUS_PREFIX):] for bid in syn_ids}
            pos_of = {}  # terminal bus -> point-of-supply bus (far end of feeder)
            for _elems, _a, _b, *_rest in branch_chains:
                if _a in syn_ids and _b not in syn_ids and not is_grid_bus(_b):
                    pos_of[_a] = _b
                elif _b in syn_ids and _a not in syn_ids and not is_grid_bus(_a):
                    pos_of[_b] = _a
            for bid in syn_ids:
                bus_results.pop(bid, None)
            for br in branch_results:
                for _attr in ("from_bus", "to_bus"):
                    _bid = getattr(br, _attr)
                    if _bid not in syn_ids:
                        continue
                    _other = br.to_bus if _attr == "from_bus" else br.from_bus
                    setattr(br, _attr,
                            pos_of.get(_bid, comp_of[_bid])
                            if _other == comp_of[_bid] else comp_of[_bid])
            for de in dispatch_results:
                if de.bus_id in syn_ids:
                    de.bus_id = pos_of.get(de.bus_id, comp_of[de.bus_id])

    # Collapse the weak-grid synthetic pieces (internal EMF bus + Thevenin
    # element, see _insert_grid_source_impedance): the EMF bus row disappears,
    # rows through the Z_s element read utility → point-of-supply, and the
    # utility's own source row / dispatch entry re-anchor to the real bus.
    if not include_synthetic:
        grid_ids = {bid for bid in bus_results if is_grid_bus(bid)}
        if grid_ids:
            util_of = {bid: bid[len(GRID_BUS_PREFIX):] for bid in grid_ids}
            pos_of = {}  # EMF bus -> point-of-supply bus (far end of Z_s)
            for _elems, _a, _b, *_rest in branch_chains:
                if _a in grid_ids and _b not in grid_ids:
                    pos_of[_a] = _b
                elif _b in grid_ids and _a not in grid_ids:
                    pos_of[_b] = _a
            for bid in grid_ids:
                bus_results.pop(bid, None)
            for br in branch_results:
                for _attr in ("from_bus", "to_bus"):
                    _bid = getattr(br, _attr)
                    if _bid not in grid_ids:
                        continue
                    _other = br.to_bus if _attr == "from_bus" else br.from_bus
                    # The utility's own source row (utility → EMF bus) lands
                    # on the point of supply; network rows land on the utility.
                    setattr(br, _attr,
                            pos_of.get(_bid, util_of[_bid])
                            if _other == util_of[_bid] else util_of[_bid])
            for de in dispatch_results:
                if de.bus_id in grid_ids:
                    de.bus_id = pos_of.get(de.bus_id, util_of[de.bus_id])

    # Calculated power factor of each flow (|P|/S) — shown on branch/source
    # annotations. Zero when the apparent power is ~0 (an idle element).
    for br in branch_results:
        br.pf = round(abs(br.p_mw) / br.s_mva, 3) if br.s_mva > 1e-9 else 0.0

    # [P4] Name reactive-limit clamp/revert oscillation as the likely
    # non-convergence cause when it happened, instead of a generic
    # loadability message. Any unit that actually flipped (clamped or
    # reverted at least once) counts, whether or not it went on to latch.
    _hunted = [u["name"] for u in list(gen_pv_units.values()) + list(ibr_pv_units.values())
               if u["flips"] >= 2]
    oscillation_hint = ", ".join(str(n) for n in _hunted) if _hunted else ""

    # Classify the solution (non-convergence / low-voltage-collapse root) and
    # surface it at the top of the warnings so a suspect-but-converged result
    # isn't mistaken for a valid operating point.
    solution_quality, solution_warnings = _assess_solution(
        bus_results, converged, iterations, solve_reason, oscillation_hint)
    voltage_warnings = solution_warnings + voltage_warnings

    return true_amps(LoadFlowResults(
        buses=bus_results,
        branches=branch_results,
        warnings=voltage_warnings,
        converged=converged,
        iterations=iterations,
        method=method,
        dispatch=dispatch_results,
        svc=svc_results,
        solution_quality=solution_quality,
    ), _single_phase, _housing)


def _newton_raphson(Y, P_spec, Q_spec, V_mag, bus_types):
    """Newton-Raphson power flow solver.

    Returns (V, converged, iterations, reason), where `reason` is "" on success,
    "max_iterations" when the iteration limit is hit while still stepping, or
    "singular_jacobian" when the Jacobian is (near-)singular and no reliable step
    can be taken.
    """
    n = len(P_spec)
    Vm = np.abs(np.array(V_mag, dtype=float))
    theta = np.zeros(n)
    reason = "max_iterations"
    G, B = Y.real, Y.imag

    # Index lists are fixed for the whole solve (bus types do not change here).
    pq_idx = [i for i in range(n) if bus_types[i] == 0]
    non_swing = [i for i in range(n) if bus_types[i] != 2]
    ns, pq = np.array(non_swing, dtype=int), np.array(pq_idx, dtype=int)

    prev_mis = math.inf
    for iteration in range(MAX_ITERATIONS):
        # Power mismatches — vectorized form of
        #   P_i = Σ_j |Vi||Vj|(G_ij cosθ_ij + B_ij sinθ_ij)
        #   Q_i = Σ_j |Vi||Vj|(G_ij sinθ_ij − B_ij cosθ_ij)
        th = theta[:, None] - theta[None, :]
        cos_t, sin_t = np.cos(th), np.sin(th)
        VV = np.outer(Vm, Vm)
        gc_bs = G * cos_t + B * sin_t
        gs_bc = G * sin_t - B * cos_t
        P_calc = (VV * gc_bs).sum(axis=1)
        Q_calc = (VV * gs_bc).sum(axis=1)

        dP = P_spec - P_calc
        dQ = Q_spec - Q_calc

        # Check convergence (swing buses excluded; Q only at PQ buses)
        mismatch = np.concatenate([dP[ns], dQ[pq]])
        max_mis = float(np.max(np.abs(mismatch))) if len(mismatch) else 0.0
        if max_mis < NR_TOLERANCE or (max_mis < TOLERANCE and max_mis > 0.5 * prev_mis):
            V = Vm * np.exp(1j * theta)
            return V, True, iteration + 1, ""
        prev_mis = max_mis

        # Jacobian blocks. J1: dP/dθ, J2: dP/d|V|, J3: dQ/dθ, J4: dQ/d|V|.
        # Off-diagonal terms from the full matrices, then the diagonals.
        J1f = VV * gs_bc
        J2f = Vm[:, None] * gc_bs
        J3f = -VV * gc_bs
        J4f = Vm[:, None] * gs_bc
        d = np.arange(n)
        J1f[d, d] = -Q_calc - Vm ** 2 * B[d, d]
        J2f[d, d] = P_calc / Vm + Vm * G[d, d]
        J3f[d, d] = P_calc - Vm ** 2 * G[d, d]
        J4f[d, d] = Q_calc / Vm - Vm * B[d, d]
        J = np.block([
            [J1f[np.ix_(ns, ns)], J2f[np.ix_(ns, pq)]],
            [J3f[np.ix_(pq, ns)], J4f[np.ix_(pq, pq)]],
        ])

        # Guard against a singular / near-singular Jacobian before using its
        # solve: a subnetwork with no voltage reference, an all-swing island, or
        # an operating point on the voltage-collapse boundary drives cond(J) → ∞,
        # and stepping on that solve would fabricate a meaningless "solution".
        # np.linalg.cond returns inf for an exactly singular J (it does not
        # raise), so this also subsumes the LinAlgError case; the except below
        # stays as a backstop. [P5] This is an SVD, same asymptotic cost as
        # the solve() below it — a deliberate per-iteration trade-off, not an
        # oversight: `dx`'s own isfinite() check (further down) only catches
        # an exactly-singular solve; a merely ILL-conditioned J can return a
        # finite but numerically-garbage dx that would silently corrupt NR's
        # iteration without this check. That cost compounds across the many
        # repeated solves in voltage-stability continuation and contingency
        # N-1/N-2 screening; not optimized further without a benchmark-backed
        # case, since weakening it reopens the exact defect this was added to
        # close (see the git history for "trap singular / near-singular
        # Jacobian and classify it").
        if not np.all(np.isfinite(J)) or np.linalg.cond(J) > JACOBIAN_COND_LIMIT:
            reason = "singular_jacobian"
            break

        # Solve J * dx = mismatch
        try:
            dx = np.linalg.solve(J, mismatch)
        except np.linalg.LinAlgError:
            reason = "singular_jacobian"
            break
        if not np.all(np.isfinite(dx)):
            reason = "singular_jacobian"
            break

        # Update
        theta[ns] += dx[:len(non_swing)]
        # [EE-11] Floor the magnitude at a small positive value: a violent
        # step can drive |V| negative, which would silently flip the phase
        # 180° on the next iteration.
        Vm[pq] = np.maximum(Vm[pq] + dx[len(non_swing):], 0.01)

    # Rebuild complex V. Report the iteration actually reached — MAX_ITERATIONS
    # for a genuine iteration-limit failure, or the (small) break iteration when
    # a singular Jacobian stopped us early — so the count isn't misleading.
    V = Vm * np.exp(1j * theta)
    return V, False, iteration + 1, reason


# Off-diagonal admittance at/above which a Y-bus entry is a zero-impedance
# bus link (closed CB/switch between buses, or a zero-impedance chain — both
# stamped as 1e6 pu). No real branch comes near it: 1 m of 0.02 Ω/km cable at
# 0.4 kV on a 100 MVA base is ~80 pu.
LINK_Y_THRESHOLD = 1e5


def _gauss_seidel(Y, P_spec, Q_spec, V_mag, bus_types):
    """Gauss-Seidel power flow solver.

    Returns (V, converged, iterations, reason) — same contract as the NR solver.
    Gauss-Seidel builds no Jacobian, so it never reports "singular_jacobian";
    a failure is always "max_iterations".

    Buses joined by a zero-impedance link are solved as ONE supernode. On the
    raw Y-bus a 1e6 pu link makes each sweep move the linked pair's common
    voltage by only ~y_network/1e6 of the needed correction, so a single closed
    bus coupler stalled GS at the iteration limit. The linked buses share one
    voltage to within the link's tiny drop, which is recovered afterwards from
    the link Laplacian so link flows stay correct. With no links this is the
    plain sweep, unchanged.
    """
    n = len(P_spec)
    parent = list(range(n))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    rows, cols = np.nonzero(np.abs(Y) >= LINK_Y_THRESHOLD)
    for i, j in zip(rows, cols):
        if i != j:
            ri, rj = find(i), find(j)
            if ri != rj:
                parent[ri] = rj
    groups = {}
    for i in range(n):
        groups.setdefault(find(i), []).append(i)
    if len(groups) == n:
        return _gauss_seidel_core(Y, P_spec, Q_spec, V_mag, bus_types)

    members = list(groups.values())
    m = len(members)
    A = np.zeros((n, m))
    for g, idx in enumerate(members):
        A[idx, g] = 1.0
    Y_r = A.T @ Y @ A                      # link admittances cancel inside a group
    P_r, Q_r = A.T @ np.asarray(P_spec), A.T @ np.asarray(Q_spec)
    bt_r, V_r = [], np.ones(m)
    for g, idx in enumerate(members):
        kinds = [bus_types[i] for i in idx]
        t = 2 if 2 in kinds else (1 if 1 in kinds else 0)
        bt_r.append(t)
        ref = next((i for i in idx if bus_types[i] == t), idx[0])
        V_r[g] = abs(V_mag[ref])
    Vg, converged, iterations, reason = _gauss_seidel_core(Y_r, P_r, Q_r, V_r, bt_r)

    V = A @ Vg
    for g, idx in enumerate(members):
        if len(idx) < 2 or abs(Vg[g]) < 1e-10:
            continue
        # Link Laplacian inside the group and the current each member pushes
        # into its links: I_link = I_inj − (non-link part of Y)·V.
        L = np.zeros((len(idx), len(idx)), dtype=complex)
        for a_, i in enumerate(idx):
            for b_, j in enumerate(idx):
                if a_ != b_ and abs(Y[i, j]) >= LINK_Y_THRESHOLD:
                    L[a_, b_] = Y[i, j]
            L[a_, a_] = -L[a_].sum()
        ref_a = next((a_ for a_, i in enumerate(idx) if bus_types[i] != 0), 0)
        I_link = np.zeros(len(idx), dtype=complex)
        for a_, i in enumerate(idx):
            y_nl = Y[i, :].copy()
            y_nl[idx] -= L[a_]
            i_net = y_nl @ V
            if bus_types[i] == 0:
                I_link[a_] = np.conj(complex(P_spec[i], Q_spec[i]) / Vg[g]) - i_net
            # A regulating member other than the reference has no separate
            # schedule to honour (its share is undetermined across a zero-
            # impedance tie); it pushes no link current.
        keep = [a_ for a_ in range(len(idx)) if a_ != ref_a]
        try:
            dV = np.linalg.solve(L[np.ix_(keep, keep)], I_link[keep])
        except np.linalg.LinAlgError:
            continue
        for k, a_ in enumerate(keep):
            V[idx[a_]] += dV[k]
    return V, converged, iterations, reason


def _gauss_seidel_core(Y, P_spec, Q_spec, V_mag, bus_types):
    """The plain Gauss-Seidel sweep (see _gauss_seidel)."""
    n = len(P_spec)
    V = np.array(V_mag, dtype=complex)

    for iteration in range(MAX_ITERATIONS):
        V_old = V.copy()

        for i in range(n):
            if bus_types[i] == 2:  # Swing bus — fixed voltage
                continue

            # Sum Y[i,j] * V[j] for j != i
            sum_yv = sum(Y[i, j] * V[j] for j in range(n) if j != i)

            if bus_types[i] == 0:  # PQ bus
                S_spec = complex(P_spec[i], Q_spec[i])
                if abs(V[i]) > 1e-10:
                    V[i] = (1 / Y[i, i]) * (np.conj(S_spec) / np.conj(V[i]) - sum_yv)
            elif bus_types[i] == 1:  # PV bus
                # Q_i = Im{S_i} = Im{V_i · conj(Σ_j Y_ij V_j)} — same sign
                # convention as the NR Q_calc (G·sinθ − B·cosθ form).
                # (A leading minus here would require conj(V_i)·I_i, not
                # V_i·conj(I_i), and reverses the PV reactive injection.)
                Q_calc = (V[i] * np.conj(sum_yv + Y[i, i] * V[i])).imag
                S_spec = complex(P_spec[i], Q_calc)
                if abs(V[i]) > 1e-10:
                    V[i] = (1 / Y[i, i]) * (np.conj(S_spec) / np.conj(V[i]) - sum_yv)
                # Fix voltage magnitude
                V[i] = V_mag[i] * V[i] / abs(V[i])

        # Check convergence
        diff = np.abs(V - V_old)
        max_diff = np.max(diff) if len(diff) > 0 else 0.0
        if max_diff < TOLERANCE:
            # [EE-11] ΔV per sweep under-states the true error for a
            # geometrically-converging iteration (error ≈ ΔV/(1−ρ), ρ → 1 on
            # meshed networks) — confirm with a final power-mismatch check
            # before reporting converged; otherwise keep sweeping.
            S_calc = V * np.conj(Y @ V)
            mism = 0.0
            for i in range(n):
                if bus_types[i] == 2:
                    continue
                mism = max(mism, abs(S_calc[i].real - P_spec[i]))
                if bus_types[i] == 0:
                    mism = max(mism, abs(S_calc[i].imag - Q_spec[i]))
            if mism < GS_MISMATCH_TOLERANCE:
                return V, True, iteration + 1, ""

    return V, False, MAX_ITERATIONS, "max_iterations"


def _utility_admittance(comp, base_mva):
    """Utility source admittance."""
    fault_mva = comp.props.get("fault_mva", 500)
    xr = comp.props.get("x_r_ratio", 15)
    z_pu = base_mva / fault_mva
    x_pu = z_pu * xr / math.sqrt(1 + xr * xr)
    r_pu = x_pu / xr
    z = complex(r_pu, x_pu)
    return 1 / z if abs(z) > 1e-15 else complex(0, 0)
