"""Independent edge cases from the 2.877 calculation review."""
import pytest
from backend.analysis import building_circuits as bc, cable_sizing, dynamic_motor_starting as motor
from backend.analysis.grounding_formulas import wenner_apparent_resistivity as wenner, interpret_wenner_test


def _design(loads, capacities):
    return bc.design_circuits(dict(mode='ceiling', rooms=[dict(id='r')],
        boards=[dict(id=str(i), x=-10*i, y=0, ways_total=n) for i,n in enumerate(capacities)],
        devices=[dict(id=str(i), room_id='r', x=x, y=0, va=v, type='light', poles='3P')
                 for i,(x,v) in enumerate(loads)], rules=dict(max_va=dict(light=1000), spare_ways=0)))


def test_routed_order_determines_way_count():
    loads = [(1,600),(3,400),(2,600),(4,400)]
    r = _design(loads, [2,3])
    assert [b['ways_new'] for b in r['boards']] == [0,3]
    r = _design(loads, [2])
    assert not r['circuits'] and len(r['unplaced_device_ids']) == 4
    assert any(c['severity']=='fail' for c in r['checks'])


def test_single_device_cannot_escape_a_va_limit():
    assert any(c['severity']=='fail' for c in _design([(1,1500)], [2])['checks'])
    assert any(c['code']=='all_ok' for c in _design([(1,1000)], [2])['checks'])


def test_fallback_tracks_conductor_size():
    for cond, small, large in [('Al',76,68), ('Cu',115,103)]:
        assert cable_sizing._k_factor(cond,'unknown',300) == small
        assert cable_sizing._k_factor(cond,'unknown',400) == large


def test_motor_speed_consistent_with_positive_slip():
    assert motor._rated_slip(850,50) == pytest.approx(.15)
    assert motor._rated_slip(450,50) == pytest.approx(.10)
    assert motor._rated_slip(1770,60) == pytest.approx(1-1770/1800)
    warnings = []
    assert motor._rated_slip(1500,50,warnings) == .002 and warnings


def test_wenner_high_contrast_forward_and_fit():
    assert wenner(10,10000,.1,100) == pytest.approx(6280.564,abs=.001)
    samples = [(a,wenner(10,10000,.1,a,20000)) for a in (.025,.05,.1,.2,1,10,100)]
    fit = interpret_wenner_test(samples)
    assert fit['converged'] and fit['rmse_pct'] < .01
    assert fit['rho2_ohm_m'] == pytest.approx(10000,rel=.01)


def test_unresolved_wenner_sum_is_not_reported_as_a_result():
    with pytest.raises(ValueError, match='did not converge'):
        wenner(1, 1e6, .01, 100)


@pytest.mark.parametrize('rpm, expected', [(850, 1000), (1501, 1500)])
def test_motor_nameplate_speed(rpm, expected):
    from backend.tests.test_dynamic_motor_starting import _run_one, _motor_props
    assert _run_one(_motor_props(rated_speed_rpm=rpm))['model']['sync_speed_rpm'] == expected


def test_existing_board_over_capacity():
    result = bc.design_circuits(dict(rooms=[], devices=[], boards=[dict(id='B', x=0, y=0, ways_total=2, ways_used=3)]))
    assert any(c['code']=='board_over_capacity' and c['severity']=='fail' for c in result['checks'])


def test_legacy_fixed_demand_without_phase():
    from backend.analysis.admd import feeder_demand
    r = feeder_demand([dict(id='K', erfs=[dict(length=10, ampsOverride=60)])], {'estimationMethod':'Empirical'})
    assert r['phaseA'] == dict(Red=20, White=20, Blue=20)
