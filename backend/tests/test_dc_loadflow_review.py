"""DC load flow review (reviews/DC_LOADFLOW_REVIEW.md). Hand references:
constant-power load on a Thevenin source behind a loop cable,
V2 = (E + sqrt(E^2 - 4 P R)) / 2; constant-I and constant-R closed forms;
KCL at the bus."""
import math
import pytest

from backend.analysis.dc_loadflow import run_dc_load_flow
from backend.models.schemas import ProjectData
from backend.tests.test_regression import _comp, _wire

E = 125.0
RS = 0.01 * E / (50e3 / E)          # 1 % regulation at 400 A rated
R_LOOP = 2 * 0.05 * 0.1


def _net(load_kw=10.0, model="constant_power", battery=False):
    comps = [
        _comp("bus-1", "bus", {"name": "DC1", "system": "dc", "voltage_dc_v": E}),
        _comp("rect-1", "rectifier", {"name": "R", "voltage_dc_v": E,
                                      "rated_kw": 50.0}),
        _comp("cable-1", "cable", {"name": "C", "r_per_km": 0.05,
                                   "length_km": 0.1, "rated_amps": 1000}),
        _comp("bus-2", "bus", {"name": "DC2", "system": "dc", "voltage_dc_v": E}),
        _comp("dcload-1", "dc_load", {"name": "L", "load_kw": load_kw,
                                      "load_model": model, "load_a": 80.0,
                                      "resistance_ohm": 1.5}),
    ]
    wires = [_wire("w1", "rect-1", "bus-1"), _wire("w2", "bus-1", "cable-1"),
             _wire("w3", "cable-1", "bus-2"), _wire("w4", "bus-2", "dcload-1")]
    if battery:
        comps.append(_comp("batt-1", "dc_battery", {
            "name": "BAT", "nominal_v": E, "ah_capacity": 200.0,
            "internal_r_mohm": 20.0}))
        wires.append(_wire("w5", "batt-1", "bus-1"))
    return ProjectData(projectName="t", baseMVA=100.0, frequency=50,
                       components=comps, wires=wires)


@pytest.mark.parametrize("p_kw", [10.0, 40.0])
def test_constant_power_closed_form(p_kw):
    v2 = (E + math.sqrt(E * E - 4 * p_kw * 1000 * (RS + R_LOOP))) / 2
    r = run_dc_load_flow(_net(p_kw))
    assert r.converged
    assert r.buses["bus-2"].voltage_v == pytest.approx(v2, abs=0.01)
    assert r.sources[0].current_a == pytest.approx(p_kw * 1000 / v2, abs=0.01)


def test_constant_current_and_resistance():
    r = run_dc_load_flow(_net(model="constant_current"))
    assert r.buses["bus-2"].voltage_v == pytest.approx(E - 80 * (RS + R_LOOP), abs=0.01)
    r = run_dc_load_flow(_net(model="constant_resistance"))
    assert r.buses["bus-2"].voltage_v == pytest.approx(
        E * 1.5 / (1.5 + RS + R_LOOP), abs=0.01)


def test_battery_takes_over_when_the_converter_is_limited():
    """[DC2] 70 kW on a 50 kW rectifier: the rectifier clamps at 400 A and the
    battery supplies the rest; KCL closes at the load bus."""
    r = run_dc_load_flow(_net(70.0, battery=True))
    assert r.converged
    src = {s.source_type: s for s in r.sources}
    assert src["rectifier"].current_limited
    assert src["rectifier"].current_a == pytest.approx(400.0, abs=0.01)
    assert src["dc_battery"].current_a > 100.0
    v2 = r.buses["bus-2"].voltage_v
    assert src["rectifier"].current_a + src["dc_battery"].current_a == pytest.approx(
        70000.0 / v2, abs=0.5)


def test_overloaded_sole_converter_collapses_instead_of_lying():
    """[DC1] The singular system used to be swallowed and reported converged
    with 595 A of load on 400 A of supply."""
    r = run_dc_load_flow(_net(70.0))
    assert not r.converged
    assert not r.buses["bus-2"].energized
    assert any("cannot be supplied" in w.message for w in r.warnings)

@pytest.mark.parametrize("lead", ["load", "battery", "charger_with_battery"])
def test_cable_terminal_retains_voltage_drop_and_loss(lead):
    # 120 V behind 20 mΩ + 30 mΩ cable supplies 11.5 kW at 115 V.
    comps = [
        _comp("bus", "bus", {"system": "dc", "voltage_dc_v": 120}),
        _comp("bat", "dc_battery", {"nominal_v": 120, "internal_r_mohm": 20}),
        _comp("line", "cable", {"r_per_km": 0.15, "length_km": 0.1, "rated_amps": 400}),
        _comp("load", "dc_load", {"load_kw": 11.5}),
    ]
    path = ["bat", "bus", "line", "load"] if lead == "load" else ["bat", "line", "bus", "load"]
    wires = []
    if lead == "charger_with_battery":
        # 1% regulation at 200 A: 0.006 Ω. At 100 A, 120 - 0.6 - 3 = 116.4 V.
        comps.append(_comp("charger", "charger", {"float_voltage_v": 120, "rated_a": 200}))
        comps[3].props["load_kw"] = 11.64
        path[0] = "charger"
        wires.append(_wire("extra", "bat", "bus"))
    wires.extend(_wire(str(i), a, b) for i, (a, b) in enumerate(zip(path, path[1:])))
    result = run_dc_load_flow(ProjectData(projectName="t", components=comps, wires=wires))
    assert result.converged and result.buses["bus"].energized
    sources = {s.source_id: s for s in result.sources}
    assert sources[path[0]].current_a == 100
    if lead == "charger_with_battery":
        assert sources["bat"].current_a == 0
    assert result.buses["bus"].voltage_v == {"load": 118, "battery": 115, "charger_with_battery": 116.4}[lead]
    assert sources[path[0]].voltage_v == (119.4 if lead == "charger_with_battery" else 118)
    branch, = result.branches
    assert branch.voltage_drop_v == 3 and branch.loss_kw == 0.3 and branch.loading_pct == 25
    if lead == "load":
        assert result.buses["load"].voltage_v == 115
        assert result.buses["load"].load_kw == 11.5


@pytest.mark.parametrize('reverse', [False, True])
@pytest.mark.parametrize('extra', [
    [('c','L'), ('c','b2'), ('b2','L2')],
    [('c','c2'), ('c','c3'), ('c2','L'), ('c3','L2')],
    [('c','L'), ('c','L2')],
])
def test_no_silent_branch_truncation(extra, reverse):
    edges = [('bat','b1'), ('b1','c')] + extra
    kinds = {'b': ('bus', {'system':'dc', 'voltage_dc_v':120}),
             'c': ('cable', {'length_km':.1, 'r_per_km':.15, 'rated_amps':80}),
             'L': ('dc_load', {'load_model':'constant_current', 'load_a':50})}
    comps = [_comp('bat','dc_battery', {'nominal_v':120,'internal_r_mohm':20})]
    comps += [_comp(i,*kinds[i[0]]) for i in sorted(set(sum(edges,()))) if i!='bat']
    wires = [_wire(str(i),a,b) for i,(a,b) in enumerate(edges)]
    r = run_dc_load_flow(ProjectData(projectName='test', components=comps, wires=wires[::-1] if reverse else wires))
    assert not r.converged and any('explicit DC bus' in w.message for w in r.warnings)


def test_explicit_dc_junction_sums_downstream_currents():
    comps = [_comp('bat','dc_battery',{'nominal_v':120,'internal_r_mohm':20})]
    comps += [_comp(i,'bus',{'system':'dc','voltage_dc_v':120}) for i in ('b1','b2')]
    comps += [_comp(i,'cable',{'r_per_km':.15,'length_km':.1,'rated_amps':80}) for i in ('c','c2','c3')]
    comps += [_comp(i,'dc_load',{'load_model':'constant_current','load_a':50}) for i in ('L','L2')]
    edges = [('bat','b1'),('b1','c'),('c','b2'),('b2','c2'),('b2','c3'),('c2','L'),('c3','L2')]
    r = run_dc_load_flow(ProjectData(projectName='test', components=comps,
                                    wires=[_wire(str(i),a,b) for i,(a,b) in enumerate(edges)]))
    assert r.converged and r.buses['L'].voltage_v == r.buses['L2'].voltage_v == 113.5
    assert max(b.loading_pct for b in r.branches) == 125


@pytest.mark.parametrize('reverse', [False, True])
@pytest.mark.parametrize('case', ['breaker_split', 'daisy_chain', 'shared_ac', 'shared_ac_lead'])
def test_dc_port_connectivity(case, reverse):
    comps = [_comp('b','bus',{'system':'dc','voltage_dc_v':120}),
             _comp('cb','cb',{'state':'closed'})]
    loads = [_comp(i,'dc_load',{'load_model':'constant_current','load_a':50}) for i in ('l1','l2')]
    comps.extend(loads)
    def cable(i):
        comps.append(_comp(i,'cable',{'r_per_km':.15,'length_km':.1,'rated_amps':80}))
    if case.startswith('shared_ac'):
        edges = [('b','l1'),('b','l2')]
        for n in ('1','2'):
            c = 'c'+n
            cable(c)
            src = 's'+n
            comps.append(_comp(src,'charger',{'float_voltage_v':120,'rated_a':200}))
            ac = 'cb'
            if case=='shared_ac_lead':
                ac='ac'+n
                cable(ac)
                edges.append(('cb',ac))
            edges.extend([(ac,src,'bottom','ac_in'),(src,c,'dc_out','top'),(c,'b')])
    else:
        comps.append(_comp('bat','dc_battery',{'nominal_v':120,'internal_r_mohm':20}))
        edges = [('bat','b')]
        if case=='breaker_split':
            edges.extend([('b','cb'),('cb','l1'),('cb','l2')])
        else:
            cable('c1'); cable('c2')
            edges.extend([('b','c1'),('c1','l1'),('l1','c2'),('c2','l2')])
    wires = [_wire(str(i),*e) for i,e in enumerate(edges)]
    r = run_dc_load_flow(ProjectData(projectName='test',components=comps,wires=wires[::-1] if reverse else wires))
    assert r.converged
    assert r.buses['b'].voltage_v == (118.2 if case.startswith('shared_ac') else 118)
    if case=='daisy_chain':
        assert (r.buses['l1'].voltage_v,r.buses['l2'].voltage_v)==(115,113.5)
    if case.startswith('shared_ac'):
        assert [s.current_a for s in r.sources] == [50,50]
        assert len(r.branches)==2
