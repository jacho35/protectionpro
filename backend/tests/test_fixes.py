"""Tests for proposed fixes and Fix all.

Cable fixes are judged by the circuit check itself: the proposal must clear the
issue when re-run on a copy, and the project handed in is never modified.
Hand-typed values are never in the automatic set.
"""

import pytest

from backend.analysis.db_circuit_check import run_db_circuit_check
from backend.analysis.fixes import fix_all, propose_fixes
from backend.tests.test_db_circuit_check import _board_project, _way


def _project():
    ways = [
        _way(id="w1", way="1", breaker_a=32, load_va=3000, cable_m=10, cable_mm2=2.5),
        _way(id="w2", way="2", breaker_a=32, load_va=3000, cable_m=10, cable_mm2=2.5, cable_locked=True),
        _way(id="w3", way="3", breaker_a=10, load_va=1000, cable_m=10, cable_mm2=2.5),
    ]
    return _board_project(ways)


def _issue(way):
    return {"key": f"db-1:{way}", "kind": "db_way", "board_id": "db-1", "way_id": way}


def _cable(project, way):
    for c in project.components:
        if c.id == "db-1":
            return next(w for w in c.props["circuits"] if w["id"] == way)["cable_mm2"]


class TestPropose:
    def test_undersized_cable_gets_the_next_passing_size(self):
        f = propose_fixes(_project(), [_issue("w1")])[0]
        assert f["fix"] and f["manual"] is False
        ch = f["changes"][0]
        assert (ch["field"], ch["from"], ch["to"]) == ("cable_mm2", 2.5, 10)  # three bunched circuits derate 2.5 mm² to 16.8 A
        assert f["before"]["failing"] == ["coordination_status"]
        assert f["after"]["failing"] == [] and f["clears"] is True

    def test_the_project_is_not_changed(self):
        p = _project()
        propose_fixes(p, [_issue("w1")])
        assert _cable(p, "w1") == 2.5

    def test_hand_typed_cable_is_flagged_manual(self):
        assert propose_fixes(_project(), [_issue("w2")])[0]["manual"] is True

    def test_a_way_that_is_not_failing_on_its_cable_has_no_fix(self):
        f = propose_fixes(_project(), [_issue("w3")])[0]
        assert f["fix"] is None and "cable" in f["reason"].lower()

    def test_unknown_way(self):
        f = propose_fixes(_project(), [{"key": "k", "kind": "db_way", "board_id": "db-1", "way_id": "nope"}])[0]
        assert f["fix"] is None

    def test_unknown_kind(self):
        f = propose_fixes(_project(), [{"key": "k", "kind": "mystery"}])[0]
        assert f["fix"] is None

    def test_ecc_only_change_is_proposed(self):
        # B3: a separate ECC smaller than its phase fails, but the phase itself is
        # already the smallest that passes — the fix is an ECC change, not "nothing".
        ways = [_way(id="w1", way="1", breaker_a=20, load_va=2000, cable_m=20,
                     cable_mm2=2.5, ecc_mm2=1.5, ecc_construction="separate")]
        p = _board_project(ways, board_props={"way_install": {"standard": "sans"}})
        rows = {r["way_id"]: r for r in run_db_circuit_check(p)["ways"]}
        assert rows["w1"]["ecc_status"] == "fail"
        f = propose_fixes(p, [_issue("w1")])[0]
        assert f["fix"] is True
        assert all(ch["field"] != "cable_mm2" for ch in f["changes"])
        ecc = next(ch for ch in f["changes"] if ch["field"] == "ecc_mm2")
        assert (ecc["from"], ecc["to"]) == (1.5, 2.5)

    def test_ecc_kept_phase_proposes_the_installed_phase_size(self):
        # B3a: a 4 mm² phase with a separate ECC below the Table 6.25 minimum
        # fails; the fix keeps the 4 mm² phase and sizes the ECC for it
        # (4 mm²), not for the smaller size the sizer would down-size to.
        ways = [_way(id="w1", way="1", breaker_a=20, load_va=2000, cable_m=20,
                     cable_mm2=4, ecc_mm2=2.5, ecc_construction="separate")]
        p = _board_project(ways, board_props={"way_install": {"standard": "sans"}})
        rows = {r["way_id"]: r for r in run_db_circuit_check(p)["ways"]}
        assert rows["w1"]["ecc_status"] == "fail"
        f = propose_fixes(p, [_issue("w1")])[0]
        assert f["fix"] is True and f["clears"] is True
        assert all(ch["field"] != "cable_mm2" for ch in f["changes"])
        ecc = next(ch for ch in f["changes"] if ch["field"] == "ecc_mm2")
        assert (ecc["from"], ecc["to"]) == (2.5, 4.0)

    def test_ecc_only_change_that_does_not_clear_is_not_proposed(self, monkeypatch):
        # B3a: an ECC-only change that leaves the way failing is never proposed.
        ways = [_way(id="w1", way="1", breaker_a=20, load_va=2000, cable_m=20,
                     cable_mm2=4, ecc_mm2=2.5, ecc_construction="separate")]
        p = _board_project(ways, board_props={"way_install": {"standard": "sans"}})
        import backend.analysis.fixes as fixes
        real_rows = fixes._rows

        def patched(project):
            rows = real_rows(project)
            out = {}
            for k, r in rows.items():
                r = dict(r)
                if r.get("ecc_status") == "pass":
                    r["ecc_status"] = "fail"
                out[k] = r
            return out

        monkeypatch.setattr(fixes, "_rows", patched)
        f = propose_fixes(p, [_issue("w1")])[0]
        assert f["fix"] is None
        assert "clear" in f["reason"].lower()


class TestLadder:
    def _tx(self, **kw):
        i = {"key": "t1", "kind": "ladder", "label": "Transformer T1", "unit": " kVA",
             "target": {"id": "tx-1"}, "field": "rated_kva", "current": 800, "required": 900,
             "ladder": [{"value": v} for v in (500, 630, 800, 1000, 1250)]}
        i.update(kw)
        return i

    def test_next_standard_size_that_reaches_the_requirement(self):
        f = propose_fixes(_project(), [self._tx()])[0]
        assert f["changes"][0]["to"] == 1000 and f["after"]["ok"] is True
        assert f["before"]["ok"] is False

    def test_skips_a_size_that_is_not_enough(self):
        f = propose_fixes(_project(), [self._tx(required=1100)])[0]
        assert f["changes"][0]["to"] == 1250

    def test_end_of_the_list(self):
        f = propose_fixes(_project(), [self._tx(required=5000)])[0]
        assert f["fix"] is None

    def test_manual_flag_carries_over(self):
        assert propose_fixes(_project(), [self._tx(manual=True)])[0]["manual"] is True

    def test_breaker_id_is_returned_for_a_library_swap(self):
        f = propose_fixes(_project(), [self._tx(ladder=[{"value": 36, "id": "cb:36"}], current=25, required=30)])[0]
        assert f["changes"][0]["to_id"] == "cb:36"


class TestFixAll:
    def test_automatic_values_are_ticked_and_hand_typed_ones_wait(self):
        r = fix_all(_project(), [_issue("w1"), _issue("w2")])
        assert [f["issue_key"] for f in r["automatic"]] == ["db-1:w1"]
        assert [f["issue_key"] for f in r["needs_approval"]] == ["db-1:w2"]
        assert r["summary"]["automatic"] >= 1 and r["summary"]["needs_approval"] >= 1
        assert r["summary"]["new_failures"] == 0

    def test_approving_a_hand_typed_value_moves_it_to_the_automatic_set(self):
        r = fix_all(_project(), [_issue("w1"), _issue("w2")], approved_keys=["db-1:w2"])
        assert {f["issue_key"] for f in r["automatic"]} == {"db-1:w1", "db-1:w2"}
        assert r["needs_approval"] == []

    def test_unfixable_issues_are_listed_with_a_reason(self):
        r = fix_all(_project(), [_issue("w1"), _issue("w3")])
        assert [n["issue_key"] for n in r["not_fixed"]] == ["db-1:w3"]
        assert r["not_fixed"][0]["reason"]

    def test_two_fixes_on_one_value_keep_the_larger(self):
        a = {"key": "a", "kind": "ladder", "target": {"id": "tx-1"}, "field": "rated_kva",
             "current": 800, "required": 900, "ladder": [{"value": v} for v in (1000, 1250)]}
        b = {**a, "key": "b", "required": 1100}
        r = fix_all(_project(), [a, b])
        assert [f["issue_key"] for f in r["automatic"]] == ["b"]
        assert r["not_fixed"][0]["issue_key"] == "a"

    def test_applying_the_automatic_set_leaves_no_new_failure(self):
        p = _project()
        r = fix_all(p, [_issue("w1")])
        trial = p.model_copy(deep=True)
        for f in r["automatic"]:
            for ch in f["changes"]:
                for c in trial.components:
                    if c.id == ch["target"]["board_id"]:
                        for w in c.props["circuits"]:
                            if w["id"] == ch["target"]["way_id"]:
                                w[ch["field"]] = ch["to"]
        rows = {x["way_id"]: x for x in run_db_circuit_check(trial)["ways"]}
        assert rows["w1"]["coordination_status"] != "fail"


    def test_ecc_only_when_circuit_needs_larger_than_size_limit(self):
        # B3d: the sizer stops at its default 16 mm2, but the installed 25 mm2
        # phase already passes current; only the separate ECC is undersized.
        # The Fixes tool must keep the phase and correct the ECC, not give up.
        from backend.analysis.db_circuit_check import size_db_cables
        ways = [_way(id="w1", way="1", breaker_a=80, load_va=2000, cable_m=20,
                     cable_mm2=25, ecc_mm2=10, ecc_construction="separate")]
        p = _board_project(ways, board_props={"way_install": {"standard": "sans"}})
        sized = size_db_cables(p, "db-1", way_ids=["w1"], max_mm2=16.0)
        assert sized["ways"][0]["proposed_mm2"] is None
        f = propose_fixes(p, [_issue("w1")])[0]
        assert f["fix"] is True and f["clears"] is True
        assert all(ch["field"] != "cable_mm2" for ch in f["changes"])
        ecc = next(ch for ch in f["changes"] if ch["field"] == "ecc_mm2")
        assert (ecc["from"], ecc["to"]) == (10, 16.0)  # Table 6.25 for 25 mm2 phase

    def test_ecc_kept_phase_rounds_to_stock_size(self):
        # Nonblocking: a 95 mm2 separate ECC needs 47.5 mm2 (Table 6.25), which
        # must round up to the 50 mm2 stock size, not be proposed as 47.5.
        ways = [_way(id="w1", way="1", breaker_a=63, load_va=2000, cable_m=20,
                     cable_mm2=95, ecc_mm2=35, ecc_construction="separate")]
        p = _board_project(ways, board_props={"way_install": {"standard": "sans"}})
        f = propose_fixes(p, [_issue("w1")])[0]
        assert f["fix"] is True
        ecc = next(ch for ch in f["changes"] if ch["field"] == "ecc_mm2")
        assert ecc["to"] == 50.0
