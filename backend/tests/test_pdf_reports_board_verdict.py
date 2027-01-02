"""Board-level circuit-check compliance verdict in the PDF (Opus-880 blockers
B1 and B2).

B1: a way not fully evaluated (status 'info', e.g. an unestablished ECC) must
never roll up to a board-level pass — its unresolved ways and reasons are
listed instead.  B2: a board run in IEC mode is never presented as a SANS
10142-1 pass.
"""
import backend.analysis.pdf_reports as pr


def _results(boards, ways):
    return {"boards": boards, "ways": ways}


def test_info_way_is_not_a_pass_and_lists_the_reason():
    res = _results(
        boards=[{"id": "db1", "name": "DB-1", "way_count": 2,
                 "counts": {"pass": 1, "info": 1},
                 "install": {"standard": "sans"}}],
        ways=[
            {"board_id": "db1", "way_id": "w1", "way": "1", "status": "pass"},
            {"board_id": "db1", "way_id": "w2", "way": "2", "status": "info",
             "ecc_message": "SANS ECC not established — blank ECC and no size.",
             "messages": ["SANS ECC not established — blank ECC and no size."]},
        ],
    )
    s = pr._db_board_summary("db1", res)
    assert s["verdict"] == "info"
    assert s["unresolved"] == [("2", "SANS ECC not established — blank ECC and no size.")]


def test_pass_board_stays_a_pass():
    res = _results(
        boards=[{"id": "db1", "way_count": 1, "counts": {"pass": 1},
                 "install": {"standard": "sans"}}],
        ways=[{"board_id": "db1", "way_id": "w1", "way": "1", "status": "pass"}],
    )
    s = pr._db_board_summary("db1", res)
    assert s["verdict"] == "pass"
    assert s["standard"] == "sans"
    assert s["unresolved"] == []


def test_iec_board_is_never_a_sans_pass():
    res = _results(
        boards=[{"id": "db1", "way_count": 1, "counts": {"pass": 1},
                 "install": {"standard": "iec"}}],
        ways=[{"board_id": "db1", "way_id": "w1", "way": "1", "status": "pass"}],
    )
    s = pr._db_board_summary("db1", res)
    assert s["standard"] == "iec"


def test_missing_install_defaults_to_sans():
    res = _results(
        boards=[{"id": "db1", "way_count": 1, "counts": {"pass": 1}}],
        ways=[{"board_id": "db1", "way_id": "w1", "way": "1", "status": "pass"}],
    )
    s = pr._db_board_summary("db1", res)
    assert s["standard"] == "sans"
