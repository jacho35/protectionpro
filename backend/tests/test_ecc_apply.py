"""Pass real sizing responses through the JS preview and Apply, then recheck."""
import json
from pathlib import Path
import shutil
import subprocess

import pytest

from backend.analysis.db_circuit_check import run_db_circuit_check, size_db_cables
from backend.tests.test_fixes import _board_project, _way


@pytest.mark.parametrize("phase,earth,construction,locked,expected", [
    (2.5, 10, "separate", False, [4, 10]),
    (25, 10, "flexible", False, [25, 25]),
    (25, 6, "flexible", False, [25, 25]),
    (25, 16, "flexible", True, [25, 25]),
    (25, 10, "separate", False, [25, 16]),
    (95, 35, "separate", False, [95, 50]),
    (2.5, 2.5, "separate", False, [4, 4]),
])
def test_apply_and_recheck(phase, earth, construction, locked, expected):
    way = _way(id="w1", way="1", breaker_a=32, cable_m=10, load_va=2000,
               cable_locked=locked, cable_mm2=phase, ecc_mm2=earth,
               ecc_construction=construction)
    project = _board_project([way], board_props={"way_install": {"standard": "sans"}})
    board = next(c for c in project.components if c.id == "db-1")
    result = size_db_cables(project, board.id)
    node = shutil.which("node")
    if not node:
        pytest.skip("Node required for the JS apply step")
    payload = [board.model_dump(mode="json"), result, run_db_circuit_check(project)]
    output = subprocess.run([node, "-e", APPLY], input=json.dumps(payload), text=True,
                            cwd=Path(__file__).resolve().parents[2], check=True,
                            capture_output=True, timeout=10)
    applied, preview = json.loads(output.stdout)
    assert [applied["cable_mm2"], applied["ecc_mm2"]] == expected
    assert preview == (expected[1] != earth)
    assert bool(applied.get("cable_locked")) == locked
    board.props["circuits"] = [applied]
    checked = run_db_circuit_check(project)["ways"][0]
    assert checked["ecc_status"] == "pass"
    assert checked["status"] != "fail"


APPLY = """
const fs = require('fs'), vm = require('vm');
const [board, sizing, dbCheckResults] = JSON.parse(fs.readFileSync(0, 'utf8'));
const stale = board.props.circuits[0].ecc_mm2 === 6;
if (stale) dbCheckResults.ways[0].ecc_status = 'pass';
const ctx = {escHtml: String, AppState: {dbCheckResults, isResultStale: () => stale}};
vm.createContext(ctx);
for (const name of ['dbschedule', 'dbcablesize']) {
  vm.runInContext(fs.readFileSync(`frontend/js/${name}.js`, 'utf8'), ctx);
}
const [C, grid] = vm.runInContext('[CableSize, DBSchedule]', ctx);
Object.assign(grid, {render(){}, _notifyEdited(){}, _status(){}});
const opts = {...C._opts, noSmaller: true};
const plan = C._plan(board, sizing, opts);
const table = {classList: {add(){}}};
C._renderPreview({querySelector: s => s === '#csz-table' ? table : {}, querySelectorAll: () => []}, plan, sizing);
const selected = table.innerHTML.includes('aria-label="Apply to way 1" checked');
C._apply(board, plan, new Set(selected ? ['w1'] : []), opts);
console.log(JSON.stringify([board.props.circuits[0], table.innerHTML.includes('title="Earth conductor change"')]));
"""
