"""Structure strength limits for the line profile (wind span, weight span, span
for conductor spacing), from a table kept on the server.

The table is NOT in this repository: such tables come from a utility's own
standard and may not be published. It is read from ``line_structures.json`` in
the template folder (``PP_DXF_TEMPLATES``, default ``<repo>/templates``). With
no file the user types the limits, as before.

File::

    {"source": "...", "c_max_m": 1425, "conductors": {"acsr_x": "group"},
     "planting_m": {"11": 1.8},
     "groups": {"group": {"ID": {"name": "...", "kind": "int|strain|end",
        "span33_m": 200, "span22_m": 400,
        "angle_deg": [1, 5],
        "poles": [[length_m, tip_mm, wind_m, weight_m], ...]}}}}

``angle_deg`` is the line angle the structure is made for, null for a terminal.
A pole that is missing, or whose wind or weight span is 0 or less, may not be
used: it is never offered and a saved choice of it is refused. A pole with null for
BOTH spans may be used, but its strength is not known: the user types the limits.
A structure may have its own ``source``, and ``"calculated": true`` when its limits
are worked out and not taken from the standard: the results then say so.
"""

from __future__ import annotations

import json
import math
import os
from pathlib import Path

KINDS = {"int": "intermediate", "str": "strain", "end": "end"}
# which structures each pole class may use
_FITS = {"int": ("int",), "str": ("strain",), "end": ("end",)}
_cache: dict = {}


def _path() -> Path:
    env = os.environ.get("PP_DXF_TEMPLATES")
    return (Path(env) if env else Path(__file__).resolve().parents[2] / "templates") / "line_structures.json"


def table() -> dict | None:
    p = _path()
    try:
        key = (str(p), p.stat().st_mtime_ns)
        if key not in _cache:
            data = json.loads(p.read_text(encoding="utf-8"))
            if not isinstance(data.get("groups"), dict) or not isinstance(data.get("conductors"), dict):
                raise ValueError("groups / conductors missing")
            _cache.clear()
            _cache[key] = data
        return _cache[key]
    except FileNotFoundError:
        return None
    except (OSError, ValueError, AttributeError):
        return None


def _usable(row) -> bool:
    if not (isinstance(row, list) and len(row) == 4):
        return False
    known = row[:2] if row[2] is None and row[3] is None else row
    return all(isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x) and x > 0 for x in known)


def angle_range(s) -> list | None:
    a = s.get("angle_deg")
    ok = (isinstance(a, list) and len(a) == 2 and all(isinstance(x, (int, float)) and not isinstance(x, bool) and 0 <= x <= 180 for x in a)
          and a[0] <= a[1])
    return a if ok else None


def options(conductor: str) -> dict:
    """What the dialog may offer for one conductor."""
    t = table()
    group = (t or {}).get("conductors", {}).get(conductor)
    out = {"available": t is not None, "source": (t or {}).get("source", ""), "structures": []}
    for sid, s in ((t or {}).get("groups", {}).get(group) or {}).items():
        poles = [r for r in s.get("poles", []) if _usable(r)]
        if poles:
            out["structures"].append({"id": sid, "name": s["name"], "kind": s["kind"], "poles": poles,
                                      "span33_m": s.get("span33_m"), "span22_m": s.get("span22_m"), "angle_deg": angle_range(s),
                                      "source": s.get("source") or "", "calculated": bool(s.get("calculated"))})
    return out


def resolve(conductor: str, pick: str, klass: str, kv: float) -> dict | None:
    """``pick`` is "ID|length|tip". None when that pole may not be used."""
    t = table() or {}
    try:
        sid, length, tip = str(pick).split("|")
        length, tip = float(length), float(tip)
    except ValueError:
        return None
    s = (t.get("groups", {}).get(t.get("conductors", {}).get(conductor)) or {}).get(sid)
    if not s or s.get("kind") not in _FITS[klass]:
        return None
    row = next((r for r in s.get("poles", []) if _usable(r) and r[0] == length and r[1] == tip), None)
    if row is None:
        return None
    span = s.get("span22_m") if kv <= 22 * 1.001 else s.get("span33_m") if kv <= 33 * 1.001 else None
    if span is None:                      # above 33 kV these structures do not apply
        return None
    depth = (t.get("planting_m") or {}).get(f"{length:g}")
    return {"id": sid, "wind": row[2], "weight": row[3], "span": span, "length": length, "tip": tip, "angle": angle_range(s),
            "top": length - depth if depth else None, "c_max": t.get("c_max_m"), "source": s.get("source") or t.get("source") or "structure table",
            "calculated": bool(s.get("calculated"))}
