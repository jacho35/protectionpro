"""ADMD engine invariants (reviews/ADMD_REVIEW.md). These are properties of the
Herman-Beta / empirical formulae themselves, independent of the class tables,
which need NRS 034-1 / CTEF100 to confirm (see STANDARDS_NEEDED.md)."""
import math
import pytest

from backend.analysis.admd import (
    beta_params, herman_beta_demand, empirical_demand, kiosk_demand,
    feeder_demand, run_admd)
from backend.analysis.admd_data import LOAD_CLASSES, LOAD_CLASSES_NRS034

URBAN1 = next(c for c in LOAD_CLASSES if c["id"] == "urban1")


@pytest.mark.parametrize("cls", LOAD_CLASSES + LOAD_CLASSES_NRS034,
                         ids=lambda c: c["id"])
def test_tabulated_mu_sigma_admd_follow_from_abc(cls):
    """Beta(a,b)*c moments reproduce the tabulated mu / sigma (to the
    rounding of a, b) and the tabulated ADMD ~ mu*230 V."""
    bp = beta_params(cls)
    assert bp["mean"] == pytest.approx(cls["mu"], rel=0.01)
    assert bp["sigma"] == pytest.approx(cls["sigma"], rel=0.01)
    assert cls["mu"] * 0.23 == pytest.approx(cls["admd"], rel=0.01)


def test_herman_beta_closed_form():
    """D(N) = N mu + z sigma sqrt(N) + (z^2-1)/6 * skew * sigma  (first-order
    Cornish-Fisher; the skew term is N-independent)."""
    bp = beta_params(URBAN1)
    z = 1.28
    for n in (1, 7, 40, 500):
        d = (n * bp["mean"] + z * bp["sigma"] * math.sqrt(n)
             + (z * z - 1) / 6 * bp["skewness"] * bp["sigma"])
        assert herman_beta_demand(n, URBAN1)["currentA"] == pytest.approx(d, abs=0.01)


def test_diversity_limits():
    """Per-customer demand falls with N toward mu*230 V (Herman) / ADMD
    (empirical); the group never exceeds the sum of its parts."""
    per = lambda n: herman_beta_demand(n, URBAN1)["totalKVA"] / n
    assert per(1) > per(10) > per(100) > per(10000) > 0
    assert per(10000) == pytest.approx(URBAN1["mu"] * 0.23, rel=0.02)
    e = lambda n: empirical_demand(n, 4.04, "AMEU")["totalKVA"] / n
    assert e(100000) == pytest.approx(4.04, rel=1e-3)
    for n1, n2 in ((10, 10), (1, 99), (50, 50)):
        assert (herman_beta_demand(n1 + n2, URBAN1)["totalKVA"]
                <= herman_beta_demand(n1, URBAN1)["totalKVA"]
                + herman_beta_demand(n2, URBAN1)["totalKVA"] + 0.01)


def test_empirical_ameu_hand():
    """N x ADMD x (1 + 2/N): 20 x 4.04 x 1.1 = 88.88 kVA."""
    assert empirical_demand(20, 4.04, "AMEU")["totalKVA"] == pytest.approx(
        20 * 4.04 * 1.1, abs=0.01)


def test_single_kiosk_feeder_equals_kiosk():
    erfs = [{"length": 1, "phase": p} for p in
            ["Red"] * 6 + ["White"] * 5 + ["Blue"] * 4 + ["3 Phase"] * 2]
    kiosk = {"id": "k1", "erfs": erfs}
    for est in ("Herman Beta", "Empirical"):
        s = {"estimationMethod": est, "loadClass": "urban1"}
        assert (feeder_demand([kiosk], s)["totalKVA"]
                == pytest.approx(kiosk_demand(kiosk, s)["totalKVA"], abs=0.02))


def _rmb_project():
    """R5421-style: 82 consumers, 15 kiosks, feeder F1 = 19 consumers 7/6/6."""
    cols = ["Red", "White", "Blue"]

    def erfs(n, start):
        return [{"phase": cols[(start + i) % 3], "length": 10} for i in range(n)]

    def chain(prefix, sizes, start):
        out, i = [], start
        for j, n in enumerate(sizes):
            out.append({"id": f"{prefix}{j}", "name": f"{prefix}{j}",
                        "fedFrom": "ms" if j == 0 else f"{prefix}{j-1}",
                        "erfs": erfs(n, i)})
            i += n
        return out

    return (chain("A", [3, 3, 6, 7], 0) + chain("B", [6, 6, 6], 19)
            + chain("C", [6, 6], 37) + chain("D", [6, 6, 6], 49)
            + chain("E", [5, 5, 5], 67))


def test_feeder_current_is_worst_phase_and_trfr_confidence():
    """ReticMaster R5421 (LV 90 % / TRFR 50 %): feeders sized on the worst
    phase (F1 163.9 A, F2 143.5 A); the transformer total is at z = 0
    (332.9 kVA, 486.7 A)."""
    from backend.analysis.admd import run_admd
    ks = _rmb_project()
    base = {"estimationMethod": "Herman Beta", "correctionMethod": "AMEU",
            "riskZ": 1.28, "loadClass": "urban1"}
    legacy = run_admd({"settings": base, "kiosks": ks,
                       "minisubs": [{"id": "ms", "name": "M"}]})
    rm = run_admd({"settings": {**base, "trfrConfidence": 50}, "kiosks": ks,
                   "minisubs": [{"id": "ms", "name": "M"}]})
    fa = {k["name"]: k["feederA"] for k in rm["kiosks"]}
    assert fa["A0"] == pytest.approx(163.9, abs=0.5)
    assert fa["B0"] == pytest.approx(143.5, abs=0.5)
    # Feeder currents don't depend on the transformer confidence.
    assert fa == {k["name"]: k["feederA"] for k in legacy["kiosks"]}
    assert rm["total"]["totalKVA"] == pytest.approx(332.9, rel=0.02)
    assert rm["total"]["currentA"] == pytest.approx(486.7, rel=0.02)
    assert rm["total"]["totalKVA"] < legacy["total"]["totalKVA"]
    assert rm["total"]["conns"] == 82 and rm["total"]["numKiosks"] == 15


def test_herman_beta_ignores_correction_method():
    from backend.analysis.admd import run_admd
    ks = _rmb_project()
    out = [run_admd({"settings": {"estimationMethod": "Herman Beta",
                                  "correctionMethod": c, "loadClass": "urban1"},
                     "kiosks": ks, "minisubs": []})["total"]["totalKVA"]
           for c in ("AMEU", "British", "None")]
    assert out[0] == out[1] == out[2]


def test_kiosk_reports_worst_phase_current():
    from backend.analysis.admd import kiosk_demand
    erfs = [{"length": 1, "phase": p} for p in ["Red"] * 3 + ["White"] * 1 + ["Blue"] * 1]
    r = kiosk_demand({"id": "k", "erfs": erfs}, {"estimationMethod": "Herman Beta"})
    by = {b["phase"]: b["currentA"] for b in r["calc"]["buckets"]}
    assert r["worstPhaseA"] == pytest.approx(by["Red"], abs=0.01)
    assert r["worstPhaseA"] > r["currentA"]


def test_rollup_returns_per_phase_current_for_herman_beta():
    from backend.analysis.admd import feeder_tree_rollup
    erfs = [{"length": 1, "phase": p} for p in ["Red"] * 3 + ["White"] * 2 + ["Blue"] * 2]
    ks = [{"id": "k1", "fedFrom": "source", "erfs": erfs}]
    hb = feeder_tree_rollup(ks, {"estimationMethod": "Herman Beta", "loadClass": "urban1"})["k1"]
    assert set(hb["phaseA"]) == {"Red", "White", "Blue"}
    assert hb["feederA"] == pytest.approx(max(hb["phaseA"].values()), abs=0.01)
    assert hb["phaseA"]["Red"] > hb["phaseA"]["White"]


@pytest.mark.parametrize("method", ["Empirical", "Herman Beta"])
@pytest.mark.parametrize("entry", [{"ampsOverride": 60},
                                   {"overrideUnit": "kVA", "kvaOverride": 13.8, "ampsOverride": 99}])
@pytest.mark.parametrize("phases, expected", [
    (["Red"], (60, 0, 0)),
    (["Red", "Red"], (120, 0, 0)),
    (["Red", "White"], (60, 60, 0)),
    (["Red", "White", "Blue"], (60, 60, 60)),
])
def test_fixed_erfs_use_own_phase_even_on_three_phase_class(method, entry, phases, expected):
    erfs = [{"phase": p, "length": 10, **entry} for p in phases]
    k = {"id": "A", "loadClass": "upmarket1_3ph", "erfs": erfs}
    result = run_admd({"settings": {"estimationMethod": method}, "kiosks": [k]})
    row, ms = result["kiosks"][0], result["minisubs"][0]
    assert row["totalKVA"] == pytest.approx(13.8 * len(phases))
    assert row["worstPhaseA"] == row["feederA"] == ms["currentA"] == max(expected)
    assert row["calc"]["phaseA"] == row["phaseA"] == ms["phaseA"] == dict(zip(("Red", "White", "Blue"), expected))
    assert result["total"]["currentA"] == max(expected)


@pytest.mark.parametrize("method", ["Empirical", "Herman Beta"])
@pytest.mark.parametrize("field", ["streetLightKVA", "customLoadKVA", "mvCustomerKVA", "bulkLvKVA"])
@pytest.mark.parametrize("with_erf", [True, False])
def test_minisub_direct_load_reaches_every_phase(method, field, with_erf):
    ks = [{"id": "A", "erfs": [{"phase": "Red", "length": 1}]}] if with_erf else []
    result = run_admd({"settings": {"estimationMethod": method}, "kiosks": ks,
                       "minisubs": [{"id": "source", field: 6.9}]})
    ms = result["minisubs"][0]
    red = result["kiosks"][0]["worstPhaseA"] if with_erf else 0
    assert ms["phaseA"] == pytest.approx({"Red": red + 10, "White": 10, "Blue": 10})
    assert ms["worstPhaseA"] == max(ms["phaseA"].values())
    if method == "Herman Beta":
        assert ms["currentA"] == ms["worstPhaseA"]
    assert result["total"][field] == 6.9


@pytest.mark.parametrize("method", ["Empirical", "Herman Beta"])
@pytest.mark.parametrize("entry", [{"ampsOverride": 60},
                                   {"overrideUnit": "kVA", "kvaOverride": 60 * math.sqrt(3) * 0.4}])
def test_three_phase_override_preserves_line_amps(method, entry):
    k = {"id": "A", "erfs": [{"phase": "3 Phase", "length": 10, **entry}]}
    result = run_admd({"settings": {"estimationMethod": method}, "kiosks": [k]})
    row = result["kiosks"][0]
    assert row["totalKVA"] == pytest.approx(60 * math.sqrt(3) * 0.4, abs=0.005)
    assert row["phaseA"] == {"Red": 60, "White": 60, "Blue": 60}
    assert row["worstPhaseA"] == row["feederA"] == result["minisubs"][0]["currentA"] == 60


@pytest.mark.parametrize("method", ["Empirical", "Herman Beta"])
def test_mixed_chain_combines_class_counts_but_not_fixed_loads(method):
    red = {"length": 10, "phase": "Red"}
    ks = [{"id": "A", "erfs": [red, {**red, "phase": "White", "ampsOverride": 60}]},
          {"id": "B", "fedFrom": "A", "customLoadKVA": 6.9,
           "erfs": [red, {**red, "ampsOverride": 20}, {**red, "length": 0, "ampsOverride": 200}]}]
    result = run_admd({"settings": {"estimationMethod": method, "networkDiversity": 0.8},
                       "kiosks": ks, "minisubs": [{"id": "source", "bulkLvKVA": 6.9}]})
    head, tail = result["kiosks"]
    ms = result["minisubs"][0]
    demand = (lambda n: herman_beta_demand(n, URBAN1)) if method == "Herman Beta" else (
        lambda n: empirical_demand(n, 4.04, "AMEU"))
    one, two = demand(1)["currentA"], demand(2)["currentA"]
    assert head["calc"]["phaseA"] == {"Red": one, "White": 60, "Blue": 0}
    assert tail["feederA"] == pytest.approx(one + 30)
    assert head["phaseA"] == pytest.approx({"Red": two + 30, "White": 70, "Blue": 10})
    assert head["feederA"] == max(head["phaseA"].values())
    assert ms["phaseA"] == pytest.approx({"Red": two + 40, "White": 80, "Blue": 20})
    assert result["total"]["totalKVA"] == pytest.approx((demand(2)["totalKVA"] + 18.4 + 13.8) * 0.8, abs=0.005)


@pytest.mark.parametrize("method", ["Empirical", "Herman Beta"])
def test_r5421_fixed_tail_load_does_not_change_class_diversity(method):
    ks = _rmb_project()
    req = {"settings": {"estimationMethod": method, "riskZ": 1.28, "trfrConfidence": 50},
           "kiosks": ks, "minisubs": [{"id": "ms"}]}
    base = run_admd(req)
    ks[3]["erfs"].append({"phase": "Red", "length": 10, "ampsOverride": 60})
    changed = run_admd(req)
    for i, old in enumerate(base["kiosks"]):
        if method == "Empirical":
            if i >= 4:
                assert changed["kiosks"][i]["feederA"] == old["feederA"]
                continue
            original = _rmb_project()
            phases = feeder_demand(original[i:4], req['settings'])["phaseA"]
        else:
            phases = dict(old["phaseA"])
        if i < 4:  # Only the first string feeds A3.
            phases["Red"] += 60
        assert changed["kiosks"][i]["phaseA"] == pytest.approx(phases)
    assert changed["total"]["totalKVA"] == pytest.approx(base["total"]["totalKVA"] + 13.8)
    assert changed["total"]["currentA"] == pytest.approx(base["minisubs"][0]["worstPhaseA"] + 60)
    if method == "Empirical":
        assert "trfrZ" not in changed["total"]


def test_empirical_without_fixed_erven_preserves_equivalent_current():
    result = run_admd({'settings':{'estimationMethod':'Empirical','admd':4.04},
                       'kiosks':[{'id':'a','erfs':[{'phase':'Red','length':10}]}]})
    assert result['kiosks'][0]['feederA'] == 17.49
    assert result['total']['currentA'] == 17.49
