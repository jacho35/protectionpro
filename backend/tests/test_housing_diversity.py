"""SANS 10142-1 Annex C diversity for groups of housing units, against hand calculations."""
import math

import pytest

from backend.analysis.housing import annex_c_factor, refer_housing
from backend.analysis.loadflow import run_load_flow
from backend.models.schemas import Component, ProjectData, Wire

VPH = 400 / math.sqrt(3)


def block(floors=3, per_floor=12, group="annex_c", unit_kva=10.0, house_kva=0.0, busbars=False):
    c = lambda i, t, **p: Component(id=i, type=t, x=0, y=0, props={"name": i, "voltage_kv": 0.4, **p})
    comps = [c("u", "utility", fault_mva=50, x_r_ratio=5), c("sb", "bus"),
             c("kM", "cable", r_per_km=0.1, x_per_km=0.07, length_km=0.01, rated_amps=400),
             c("main", "distribution_board", rated_kva=house_kva, demand_factor=1, power_factor=1, housing_diversity=group)]
    ws = [("u", "bottom", "sb", "top"), ("sb", "bottom", "kM", "from"), ("kM", "to", "main", "in")]
    for f in range(floors):
        comps += [c(f"k{f}", "cable", r_per_km=0.3, x_per_km=0.08, length_km=0.01, rated_amps=200),
                  c(f"f{f}", "distribution_board", rated_kva=0, demand_factor=1, power_factor=1)]
        ws += [("main", "out", f"k{f}", "from"), (f"k{f}", "to", f"f{f}", "in")]
        for n in range(per_floor):
            i = f"{f}-{n}"
            comps += [c("k" + i, "cable", r_per_km=1.15, x_per_km=0.08, length_km=0.03, rated_amps=80),
                      c("a" + i, "distribution_board", rated_kva=unit_kva, demand_factor=1, power_factor=1,
                        housing_unit="yes", supply_phase="RWB"[n % 3])]
            ws += [(f"f{f}", "out", "k" + i, "from"), ("k" + i, "to", "a" + i, "in")]
    if busbars:                                        # an outgoing busbar under every board that feeds others
        for b in ["main"] + [f"f{f}" for f in range(floors)]:
            comps.append(c(b + "-bus", "bus"))
            ws = [(b + "-bus", "bottom", y, yp) if (a, ap) == (b, "out") else (a, ap, y, yp) for a, ap, y, yp in ws]
            ws.append((b, "out", b + "-bus", "top"))
    return ProjectData(projectName="t", baseMVA=1.0, frequency=50, components=comps,
                       wires=[Wire(id=f"w{i}", fromComponent=a, fromPort=ap, toComponent=b, toPort=bp)
                              for i, (a, ap, b, bp) in enumerate(ws)])


def amps(r, cable):
    return next(b for b in r.branches if b.elementId == cable)


def test_table_values_and_between():
    assert [annex_c_factor(n) for n in (0, 1, 4, 10, 100, 500)] == [1, 1, .57, .45, .34, .34]
    assert annex_c_factor(12) == pytest.approx(0.438)


def test_each_cable_has_the_factor_of_its_own_units():
    r = run_load_flow(block())
    assert r.converged
    v = lambda b: r.buses[b].voltage_pu
    # main feeder: 12 units a phase; floor feeder: 4 a phase; apartment: 1
    assert amps(r, "kM").i_amps == pytest.approx(12 * 10000 * annex_c_factor(12) / VPH, rel=0.03)
    assert amps(r, "k0").i_amps == pytest.approx(4 * 10000 * .57 / VPH, rel=0.03)
    one = 10000 / VPH
    assert amps(r, "k0-0").i_amps == pytest.approx(one, rel=0.03)
    assert amps(r, "k0-0").loading_pct == pytest.approx(amps(r, "k0-0").i_amps / 80 * 100, rel=0.005)
    assert (v("f0") - v("a0-0")) * VPH == pytest.approx(2 * amps(r, "k0-0").i_amps * 1.15 * .03, rel=0.02)
    assert (v("main") - v("f0")) * VPH == pytest.approx(amps(r, "k0").i_amps * .3 * .01, rel=0.02)


def test_other_loads_keep_their_full_demand():
    r = run_load_flow(block(house_kva=30))
    want = (12 * 10000 * annex_c_factor(12) + 10000) / VPH
    assert amps(r, "kM").i_amps == pytest.approx(want, rel=0.03)


def test_off_by_default():
    p = block(group="")
    same, ratio = refer_housing(p)
    assert same is p and ratio == {}
    assert amps(run_load_flow(p), "kM").i_amps == pytest.approx(12 * 10000 / VPH, rel=0.06)


def test_applied_once():
    once, _ = refer_housing(block())
    twice, ratio = refer_housing(once)
    assert twice is once and ratio["k0"] == pytest.approx(.57 / annex_c_factor(12))


def test_load_diversity_study_uses_the_factor_in_place_of_ks():
    from backend.analysis.load_diversity import run_load_diversity
    rows = {b["bus_id"]: b for b in run_load_diversity(block())["buses"]}
    f, m = rows["f0"], rows["main"]
    assert (f["housing_units"], f["housing_factor"]) == (12, .57)
    assert (m["housing_units"], m["housing_factor"]) == (36, pytest.approx(annex_c_factor(12), abs=.001))
    assert next(v for k, v in m.items() if k.startswith("diversified") and k.endswith("kva")) == pytest.approx(360 * .438, rel=.01)
    off = {b["bus_id"]: b for b in run_load_diversity(block(group=""))["buses"]}
    assert off["main"]["housing_factor"] is None


def test_unbalanced_load_flow_agrees_on_a_balanced_block():
    from backend.analysis.unbalanced_loadflow import run_unbalanced_load_flow
    r = run_unbalanced_load_flow(block())
    row = {b.elementId: b for b in r.branches}
    assert row["kM"].ia_amps == pytest.approx(12 * 10000 * annex_c_factor(12) / VPH, rel=.04)
    assert row["k0"].ib_amps == pytest.approx(4 * 10000 * .57 / VPH, rel=.04)
    a = row["k0-0"]
    assert a.ia_amps == pytest.approx(10000 / VPH, rel=.05) and a.ib_amps < .5 and a.ic_amps < .5


@pytest.mark.parametrize("spread", ["even", "one phase"])
def test_unbalanced_load_flow_settles_on_a_large_base(spread):
    from backend.analysis.unbalanced_loadflow import run_unbalanced_load_flow
    out = []
    for base in (1.0, 100.0):
        p = block(busbars=True)
        p.baseMVA = base
        for n, c in enumerate(p.components):          # uneven, short feeders, as in a real building
            if c.type == "cable":
                c.props["length_km"] = round(0.004 + 0.0013 * (n * 7 % 23), 4)
        if spread == "one phase":
            for c in p.components:
                if c.props.get("supply_phase") == "B":
                    c.props["supply_phase"] = "R"
        r = run_unbalanced_load_flow(p)
        assert r.converged, base
        out.append({b.elementId: (b.ia_amps, b.ib_amps, b.ic_amps) for b in r.branches})
    for k, v in out[0].items():
        assert out[1][k] == pytest.approx(v, abs=0.05), k


def test_unbalanced_load_flow_accepts_its_rounding_floor(monkeypatch):
    """The change between passes cannot fall below the inner solver's rounding: once it stops falling it has settled."""
    from backend.analysis import unbalanced_loadflow as u
    want = {b.elementId: b.ia_amps for b in u.run_unbalanced_load_flow(block()).branches}
    monkeypatch.setattr(u, "SEQ_TOLERANCE", 0.0)
    r = u.run_unbalanced_load_flow(block())
    assert r.converged
    assert {b.elementId: b.ia_amps for b in r.branches} == pytest.approx(want, abs=0.02)
