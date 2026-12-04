"""Ground-mounted PV arrays: single-axis trackers (backtracking), bifacial rear gain, row pitch on a slope.

Reference values:
- tracker angles: pvlib 0.11 `pvlib.tracking.singleaxis` (axis_tilt 0, axis_azimuth 0, max_angle 55, gcr 0.35), the values
  pinned below were produced by it and agree to 0.001 deg.
- row pitch on a slope: hand calculation, pitch = L cos b + L sin b / (tan a - k), k = -slope cos(aspect - azimuth).
"""
import gzip
import json
import math
import os

import numpy as np
import pytest

from backend.analysis import solar_hourly as sh
from backend.analysis import solar_pv as sp

HERE = os.path.dirname(__file__)
TMY = os.path.join(HERE, "..", "..", "testing", "solar", "tmy", "tmy_-28.45_21.26.json.gz")   # Upington


@pytest.fixture(scope="module")
def tmy():
    with gzip.open(TMY) as f:
        return json.load(f)


ZEN = np.array([30., 60., 75., 85., 45., 70.])
AZI = np.array([60., 80., 95., 100., 300., 270.])
PVLIB_BT = [26.565, 55.0, 32.857, 9.568, -40.893, -55.0]
PVLIB_TT = [26.565, 55.0, 55.0, 55.0, -40.893, -55.0]


@pytest.mark.parametrize("backtrack,ref", [(True, PVLIB_BT), (False, PVLIB_TT)])
def test_tracker_angles_match_pvlib(backtrack, ref):
    th, tilt, saz, _ = sh.tracker_angles(np.radians(90 - ZEN), np.radians(AZI), 0, 55, backtrack, 0.35)
    assert np.allclose(th, ref, atol=2e-3)
    assert np.allclose(tilt, np.abs(ref), atol=2e-3)
    assert list(saz) == [90.0, 90.0, 90.0, 90.0, 270.0, 270.0]


def test_backtracking_leaves_no_row_shade_and_true_tracking_does():
    el, az = np.radians([10.0]), np.radians([90.0])           # low sun due east, N-S axis: theta_T = 80 deg
    _, _, _, s_bt = sh.tracker_angles(el, az, 0, 90, True, 0.4)
    _, _, _, s_tt = sh.tracker_angles(el, az, 0, 90, False, 0.4)
    assert s_bt[0] == pytest.approx(0.0, abs=1e-9)
    assert s_tt[0] == pytest.approx(1 - math.cos(math.radians(80)) / 0.4, abs=1e-6)   # true tracking: 1 - cos(theta_T) / GCR


def test_tracker_flat_at_night():
    th, tilt, _, s = sh.tracker_angles(np.radians([-5.0]), np.radians([90.0]), 0, 55, True, 0.35)
    assert th[0] == 0 and tilt[0] == 0 and s[0] == 0


@pytest.mark.parametrize("slope,aspect", [(5.0, 0.0), (5.0, 180.0), (8.0, 90.0)])
def test_row_pitch_on_a_slope(slope, aspect):
    lat, tilt, L = -26.0, 25.0, 4.6
    level = sp.row_spacing(lat, tilt, L, 0.0)
    r = sp.row_spacing(lat, tilt, L, 0.0, None, slope, aspect, 0.0)
    a = math.radians(level["sun_elevation_deg"])
    k = -slope / 100 * math.cos(math.radians(aspect))
    b = math.radians(tilt)
    assert r["pitch_m"] == pytest.approx(L * math.cos(b) + L * math.sin(b) / (math.tan(a) - k), abs=2e-3)
    if aspect == 0.0:
        assert r["pitch_m"] < level["pitch_m"]                # falling toward the sun (north, southern hemisphere): shorter
    elif aspect == 180.0:
        assert r["pitch_m"] > level["pitch_m"]
    else:
        assert r["pitch_m"] == pytest.approx(level["pitch_m"], abs=1e-3)   # a slope across the rows does not change the pitch


def test_row_pitch_level_unchanged():
    assert sp.row_spacing(-26.0, 25.0, 2.28, 0.0, None, 0.0, 0.0, 0.0) == sp.row_spacing(-26.0, 25.0, 2.28, 0.0)


def test_tracker_beats_fixed_tilt_at_a_sunny_site(tmy):
    mod = sp.get_module("pv_550_mono")
    fixed = sh.hourly_yield(tmy, 100, 25, 0, mod)
    trk = sh.hourly_yield(tmy, 100, 0, 0, mod, mount={"type": "tracker", "gcr": 0.35})
    gain = trk["annual_kwh"] / fixed["annual_kwh"] - 1
    assert 0.12 < gain < 0.30                                 # Upington: a N-S tracker gives roughly 15-25 % over the best fixed tilt
    assert trk["row_shading_loss_pct"] == 0.0 and trk["mount"] == "tracker"
    tt = sh.hourly_yield(tmy, 100, 0, 0, mod, mount={"type": "tracker", "gcr": 0.35, "backtrack": False})
    assert tt["row_shading_loss_pct"] > 1.0


def test_bifacial_gain_grows_with_height_and_albedo(tmy):
    mod = sp.get_module("pv_550_mono")
    base = {"type": "fixed", "gcr": 0.4, "bifaciality": 0.7, "width_m": 4.6}
    g = lambda **k: sh.hourly_yield(tmy, 100, 25, 0, mod, mount=dict(base, **k))["bifacial_gain_pct"]
    low, high = g(clearance_m=0.3, albedo=0.2), g(clearance_m=2.0, albedo=0.2)
    bright = g(clearance_m=0.3, albedo=0.5)
    assert 2.0 < low < high < 15.0
    assert bright > low * 2
    mono = sh.hourly_yield(tmy, 100, 25, 0, mod, mount={"type": "fixed", "gcr": 0.4})
    assert "bifacial_gain_pct" not in mono
    assert mono["annual_kwh"] == sh.hourly_yield(tmy, 100, 25, 0, mod)["annual_kwh"]   # a monofacial fixed ground array = a roof at albedo 0.2


def test_monthly_table_model_takes_the_mount():
    mod = sp.get_module("pv_550_mono")
    fixed = sp.energy_yield("Upington", 1, 25, 0, mod)
    trk = sp.energy_yield("Upington", 1, 0, 0, mod, mount={"type": "tracker", "gcr": 0.35, "bifaciality": 0.7})
    assert trk["annual_kwh"] > fixed["annual_kwh"] * 1.1
    assert trk["bifacial_gain_pct"] > 0 and trk["row_shading_loss_pct"] == 0.0


def test_arrays_carry_the_mount_and_serialise(tmy):
    req = {"location": "Upington", "mode": "roof", "module": "pv_550_mono",
           "arrays": [{"name": "Ground 1", "area_m2": 2000, "packing": 0.4, "tilt_deg": 0, "azimuth_deg": 0,
                       "mount": {"type": "tracker", "gcr": 0.35, "bifaciality": 0.7}},
                      {"name": "Roof A", "area_m2": 100, "packing": 0.9, "tilt_deg": 25, "azimuth_deg": 0}]}
    out = sp.run_solar_size(req)
    g, r = out["arrays"]
    assert g["mount"] == "tracker" and g["bifacial_gain_pct"] > 0
    assert "mount" not in r
    json.dumps(out)                                           # native types only (FastAPI would 500 on numpy scalars)
    assert type(g["bifacial_gain_pct"]) is float


def test_bad_mount_rejected():
    with pytest.raises(ValueError):
        sh.mount_of({"type": "carousel"})
    with pytest.raises(ValueError):
        sh.mount_of({"type": "fixed", "gcr": 1.2})
