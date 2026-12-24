"""Diversity for blocks or groups of housing units (SANS 10142-1 Annex C, C.3 b, informative).

A board marked ``housing_unit`` = 'yes' (an apartment) is one unit. A board with ``housing_diversity`` = 'annex_c' turns
the factor on for every unit below it; without one nothing changes. The factor depends on the units PER PHASE behind the
point looked at: a floor feeder with 4 per phase takes 0.57, the main board with 12 per phase 0.44.

One load-flow solution can hold only one demand per unit, so ``refer_housing`` gives each unit the factor of the whole
group and then corrects every cable below by

    ratio = demand with the factor for the units behind THIS cable / demand the solver sends through it

(impedance x ratio, rating / ratio): its drop, its loading and, through ``branch_scale``, its current are those of its
own number of units, while the transformer above carries the group's demand.
"""
import math

ANNEX_C = ((1, 1.00), (2, 0.72), (3, 0.62), (4, 0.57), (5, 0.53), (6, 0.50), (7, 0.48), (8, 0.47), (9, 0.46),
           (10, 0.45), (15, 0.42), (20, 0.40), (30, 0.38), (40, 0.37), (50, 0.36), (100, 0.34))
PHASES = ("R", "W", "B")


def annex_c_factor(n):
    """Factor for n units per phase; linear between the tabulated counts, the last value above 100."""
    if n <= 1:
        return 1.0
    for (a, fa), (b, fb) in zip(ANNEX_C, ANNEX_C[1:]):
        if n <= b:
            return fa + (fb - fa) * (n - a) / (b - a)
    return ANNEX_C[-1][1]


def is_unit(comp):
    return comp.type == "distribution_board" and str(comp.props.get("housing_unit") or "").lower() in ("yes", "true")


def is_group(comp):
    return comp.type == "distribution_board" and str(comp.props.get("housing_diversity") or "") == "annex_c"


class Tree:
    """Who feeds whom, from the load diversity study's network walk."""

    def __init__(self, project):
        from .load_diversity import NODE_TYPES, _branches, _build_graph, _depths
        from .single_phase import single_phase_nodes
        self.comps = {c.id: c for c in project.components}
        self.units = {c.id for c in project.components if is_unit(c)}
        self.groups = {c.id for c in project.components if is_group(c)}
        self.active = bool(self.units and self.groups)
        if not self.active:
            return
        adj = _build_graph(project, self.comps)
        nodes = {c.id for c in project.components if c.type in NODE_TYPES
                 and str(c.props.get("system", "ac")).lower() != "dc"}
        self.branches = _branches(nodes, self.comps, adj)
        self.depth, _ = _depths(nodes, self.branches, self.comps)
        self.phase = single_phase_nodes(project)
        self.children = {n: set() for n in nodes}
        for b in self.branches:
            ends = [n for n in b["ends"] if n in self.depth]
            if b["has_source"] or not ends:
                b["down"] = set()
                continue
            top = min(self.depth[n] for n in ends)
            b["down"] = {n for n in ends if self.depth[n] > top}
            for a in ends:
                if self.depth[a] == top:
                    self.children[a] |= b["down"]

    def below(self, starts):
        out, stack = set(), list(starts)
        while stack:
            n = stack.pop()
            if n not in out:
                out.add(n)
                stack.extend(self.children.get(n, ()))
        return out

    def top_units(self, nodes):
        """Units among `nodes`; a board fed from a unit belongs to that unit."""
        us = [n for n in nodes if n in self.units]
        inner = set().union(*(self.below([u]) - {u} for u in us)) if us else set()
        return [u for u in us if u not in inner]

    def per_phase(self, units):
        """{phase: units on it}. A three-phase unit counts on all three."""
        out = dict.fromkeys(PHASES, 0)
        for u in units:
            for p in ([self.phase[u]] if u in self.phase else PHASES):
                out[p] += 1
        return out

    def factor(self, unit, counts):
        """The unit's factor among `counts` units per phase."""
        ph = [self.phase[unit]] if unit in self.phase else PHASES
        return sum(annex_c_factor(counts[p]) for p in ph) / len(ph)


def _demand_kva(comp):
    from .load_diversity import _load_demand
    _, _, _, p, q, _ = _load_demand(comp)
    return math.hypot(p, q)


def refer_housing(project):
    """(project with the group's demand on each unit and each cable corrected, {cable id: current ratio})."""
    if any(c.props.get("_housing_ref") for c in project.components):
        return project, {c.id: c.props["_housing_ref"] for c in project.components
                         if c.type == "cable" and c.props.get("_housing_ref")}
    t = Tree(project)
    if not t.active:
        return project, {}
    from .load_diversity import LOAD_TYPES
    group_of = {}
    for g in sorted(t.groups, key=lambda n: t.depth.get(n, 0)):       # the topmost group wins
        for n in t.below([g]):
            group_of.setdefault(n, g)
    k_unit, member = {}, {}
    for g in set(group_of.values()):
        us = t.top_units(t.below([g]))
        counts = t.per_phase(us)
        for u in us:
            k_unit[u] = t.factor(u, counts)
            for n in t.below([u]):
                member[n] = u                                          # a unit's own sub-boards share its factor
    full = {n: _demand_kva(t.comps[n]) if t.comps[n].type == "distribution_board" else 0.0 for n in t.depth}
    for b in t.branches:
        extra = sum(_demand_kva(t.comps[x]) for x in b["loads"])
        if extra:
            for n in b["ends"]:
                if n in t.depth and t.depth[n] == min(t.depth[e] for e in b["ends"] if e in t.depth):
                    full[n] += extra
                    break
    ratio = {}
    for b in t.branches:
        if not b["down"] or not any(n in group_of for n in b["down"]):
            continue
        below = t.below(b["down"])
        us = [u for u in t.top_units(below) if u in k_unit]
        inside = {member[n] for n in below if n in member}
        if us:
            counts, unit_nodes = t.per_phase(us), t.below(us)
            size = {u: sum(full[n] for n in t.below([u])) for u in us}
            other = sum(full[n] for n in below if n not in unit_nodes)
            local = other + sum(t.factor(u, counts) * size[u] for u in us)
            solved = other + sum(k_unit[u] * size[u] for u in us)
        elif inside:                                                    # a cable inside one unit: its full demand
            solved, local = k_unit[next(iter(inside))], 1.0
        else:
            continue
        if solved > 0 and abs(local / solved - 1) > 1e-9:
            for m in b["members"]:
                if t.comps[m].type == "cable":
                    ratio[m] = local / solved
    out = []
    for c in project.components:
        p = None
        if c.id in member:
            p = dict(c.props)
            p["demand_factor"] = float(p.get("demand_factor", 1) if p.get("demand_factor") is not None else 1) * k_unit[member[c.id]]
            p["_housing_ref"] = k_unit[member[c.id]]
        elif c.id in ratio:
            p = dict(c.props)
            p["r_per_km"] = float(p.get("r_per_km", 0.1) or 0) * ratio[c.id]
            p["x_per_km"] = float(p.get("x_per_km", 0.08) or 0) * ratio[c.id]
            p["rated_amps"] = float(p.get("rated_amps", 400) or 0) / ratio[c.id]
            p["_housing_ref"] = ratio[c.id]
        out.append(c if p is None else c.model_copy(update={"props": p}))
    return project.model_copy(update={"components": out}), ratio
