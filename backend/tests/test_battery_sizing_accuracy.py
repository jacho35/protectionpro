import pytest

from backend.analysis.battery_sizing import run_battery_sizing
from backend.tests.test_backup_autonomy_review import _net


@pytest.mark.parametrize("dod", [0, -1])
def test_nonpositive_depth_is_not_a_design_window(dod):
    project = _net()
    project.components[3].props["battery_dod_pct"] = dod
    result = run_battery_sizing(project)
    assert not result["converged"]
    assert "DoD" in result["note"]


@pytest.mark.parametrize("dod, expected", [(None, 44.45), (1, 4000)])
def test_only_missing_depth_defaults_to_ninety_percent(dod, expected):
    project = _net()
    project.components[3].props["battery_dod_pct"] = dod
    result = run_battery_sizing(project, duty_cycle=[dict(duration_min=60, load_kw=38)],
                                aging_factor=1, design_margin=1)
    assert result["required_kwh"] == expected


@pytest.mark.parametrize("duration, violation", [(1, True), (0.75, False)])
def test_floor_crossing_within_last_step(duration, violation):
    project = _net()
    project.components[3].props["battery_soc_pct"] = 20.5
    # 0.5 kWh at 38 / 0.95 = 40 kW DC lasts 45 seconds.
    result = run_battery_sizing(project, duty_cycle=[dict(duration_min=duration, load_kw=38)])
    assert result["runtime_to_floor_min"] == pytest.approx(0.75)
    assert any(v["kind"] == "capacity" for v in result["violations"]) is violation
