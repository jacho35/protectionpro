"""Built-in MCP endpoint (POST /mcp) — the one implementation of ProtectionPro's MCP tools.

Stateless MCP "streamable HTTP": each POST carries one JSON-RPC message (or a batch) and
is answered with application/json. Signing in is OAuth (routes/oauth.py); the access
token (amr "mcp") names the account and the scope. The local stdio server (clients/mcp)
is a relay to this endpoint with the person's own token (scope read + write). Tools call
the app's own REST routes in-process with that same token, so every project permission
check applies exactly as over the network; api_request also applies auth.py's MCP route
rules itself, whatever the token. Workspaces that only exist as browser JavaScript are
reached through the headless app runner (app_run / app_eval / app_export →
routes/automation.py).
"""

import copy
import inspect
import json
import os
import re
import typing
from pathlib import Path
from typing import Any, Optional
from urllib.parse import quote, urlsplit

import httpx
import jwt
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, Response
from pydantic import ValidationError, create_model

from .auth import decode_token
from fastapi import Depends
from sqlalchemy.orm import Session

from .models.database import get_db, OAuthGrant, User
from .routes.oauth import public_url, SCOPES

router = APIRouter(tags=["mcp"])

MAX_CHARS = 60_000
PROTOCOLS = ("2025-06-18", "2025-03-26", "2024-11-05")
CATALOG = json.loads((Path(__file__).parent / "mcp_catalog.json").read_text())

INSTRUCTIONS = ("ProtectionPro: read and edit single-line diagrams and run power-system studies. "
                "Start with list_projects. Every edit saves a revision snapshot first.")


class ToolError(Exception):
    pass


# ── tool registry ──

TOOLS: dict[str, dict] = {}


def tool(write: bool = False):
    def deco(fn):
        sig = inspect.signature(fn)
        fields = {}
        for n, p in sig.parameters.items():
            if n == "api":
                continue
            ann = p.annotation if p.annotation is not inspect._empty else Any
            fields[n] = (ann, ... if p.default is inspect._empty else p.default)
        model = create_model(fn.__name__ + "_args", **fields)
        schema = model.model_json_schema()
        schema.pop("title", None)
        for prop in schema.get("properties", {}).values():
            prop.pop("title", None)
        TOOLS[fn.__name__] = {"fn": fn, "model": model, "write": write,
                              "description": inspect.cleandoc(fn.__doc__ or ""),
                              "schema": schema}
        return fn
    return deco


class Api:
    """The caller's view of the app: REST routes called in-process with their own token."""

    def __init__(self, app, token: str, scope: str = "mcp:read"):
        self._http = httpx.AsyncClient(transport=httpx.ASGITransport(app=app),
                                       base_url="http://mcp.internal", timeout=900.0)
        self._token = token
        self.scope = scope

    @property
    def can_write(self) -> bool:
        return "mcp:write" in self.scope.split()

    async def req(self, method: str, path: str, json: Any = None) -> Any:
        r = await self._http.request(method, path, json=json,
                                     headers={"Authorization": f"Bearer {self._token}",
                                              "X-MCP-Scope": self.scope})
        if r.status_code >= 400:
            try:
                detail = r.json().get("detail", r.text)
            except Exception:
                detail = r.text
            raise ToolError(f"HTTP {r.status_code}: {detail}")
        return r.json()

    async def project(self, pid: int) -> dict:
        return await self.req("GET", f"/api/projects/{pid}")

    async def aclose(self):
        await self._http.aclose()


def _out(data: Any) -> str:
    text = json.dumps(data, indent=1, default=str)
    if len(text) > MAX_CHARS:
        text = text[:MAX_CHARS] + f"\n… truncated ({len(text)} chars total)"
    return text


def _find(project: dict, component_id: str) -> dict:
    for c in project.get("components", []):
        if c.get("id") == component_id:
            return c
    raise ToolError(f"No component '{component_id}' in this project")


async def _mutate(api: Api, pid: int, label: str, fn) -> Any:
    """GET, apply fn(project) (raise to abort), snapshot a revision, PUT."""
    p = await api.project(pid)
    result = fn(p)
    await api.req("POST", f"/api/projects/{pid}/revisions", {"label": label})
    await api.req("PUT", f"/api/projects/{pid}", p)
    return result


def _next_id(p: dict, prefix: str) -> str:
    used = {c["id"] for c in p.get("components", [])} | {w["id"] for w in p.get("wires", [])}
    n = int(p.get("nextId") or 1)
    while f"{prefix}_{n}" in used:
        n += 1
    p["nextId"] = n + 1
    return f"{prefix}_{n}"


def _check_port(comp: dict, port: str):
    spec = CATALOG.get(comp["type"])
    if spec is None:
        return
    if comp["type"] == "bus":
        bw = (comp.get("props") or {}).get("busWidth") or 120
        n = max(1, int(bw // 40))
        m = re.fullmatch(r"(top|bottom)_(\d+)", port)
        if port in ("left", "right", "top", "bottom") or re.fullmatch(r"at_-?\d+(\.\d+)?", port) \
                or (m and int(m.group(2)) < n):
            return
        raise ToolError(f"Bus {comp['id']} has no port '{port}'. Use left, right, "
                        f"top_0..top_{n-1}, bottom_0..bottom_{n-1} or at_<x offset>.")
    if port not in spec["ports"]:
        raise ToolError(f"{comp['type']} {comp['id']} has no port '{port}'. "
                        f"Ports: {spec['ports'] or 'none (not wired)'}")


# ── read tools ──

@tool()
async def list_projects(api: Api) -> str:
    """List the projects this account can open (id, name, timestamps, access)."""
    return _out(await api.req("GET", "/api/projects"))


@tool()
async def project_overview(api: Api, project_id: int) -> str:
    """Project name, base MVA, frequency, and component counts by type."""
    p = await api.project(project_id)
    counts: dict[str, int] = {}
    for c in p.get("components", []):
        counts[c["type"]] = counts.get(c["type"], 0) + 1
    return _out({"name": p.get("projectName"), "baseMVA": p.get("baseMVA"),
                 "frequency": p.get("frequency"), "components": counts,
                 "wires": len(p.get("wires", []))})


@tool()
async def list_components(api: Api, project_id: int, type: Optional[str] = None,
                          name_contains: Optional[str] = None) -> str:
    """List components as {id, type, name}. Optionally filter by type (e.g. 'bus',
    'transformer', 'cable') and/or a case-insensitive substring of the name."""
    p = await api.project(project_id)
    rows = []
    for c in p.get("components", []):
        name = (c.get("props") or {}).get("name", "")
        if type and c["type"] != type:
            continue
        if name_contains and name_contains.lower() not in str(name).lower():
            continue
        rows.append({"id": c["id"], "type": c["type"], "name": name})
    return _out(rows)


@tool()
async def get_component(api: Api, project_id: int, component_id: str) -> str:
    """Full detail of one component (all props) plus the wires attached to it."""
    p = await api.project(project_id)
    c = _find(p, component_id)
    wires = [w for w in p.get("wires", [])
             if component_id in (w.get("fromComponent"), w.get("toComponent"))]
    return _out({"component": c, "wires": wires})


@tool()
async def list_revisions(api: Api, project_id: int) -> str:
    """Saved revision snapshots of a project (newest first)."""
    return _out(await api.req("GET", f"/api/projects/{project_id}/revisions"))


@tool()
async def run_analysis(api: Api, project_id: Optional[int] = None, kind: str = "",
                       params: Optional[dict] = None, body: Optional[dict] = None) -> str:
    """Run a study and return the results (large results are truncated). `kind` is
    the endpoint name under /api/analysis, e.g. 'fault', 'loadflow', 'arcflash',
    'cable-sizing', 'duty-check', 'contingency', 'voltage-stability',
    'motor-starting', 'street-lighting/split' (list_api_routes('/api/analysis')
    lists all ~70). Single-line studies take the project: give project_id and
    `params` (that study's options, e.g. {"faultType": "3phase"}, merged into the
    project). Studies with their own request form (admd, retic-*, lighting, solar,
    earth-grid …) take `body` instead (describe_api_route shows its schema; the
    app's own way to build and run them is app_run). Nothing is saved."""
    if not re.fullmatch(r"[a-z0-9_-]+(/[a-z0-9_-]+)?", kind or ""):
        raise ToolError("Invalid study name")
    if body is not None:
        payload = body
    elif project_id is not None:
        p = await api.project(project_id)
        payload = {**p, **{k: v for k, v in (params or {}).items() if v is not None}}
    else:
        raise ToolError("Give project_id (single-line studies) or body (form studies)")
    return _out(await api.req("POST", f"/api/analysis/{kind.replace('_', '-')}", payload))


@tool()
async def list_component_types(api: Api) -> str:
    """Every component type that add_component accepts, with category, wiring ports
    (bus ports depend on its width: left, right, top_N, bottom_N, at_<x>) and the
    names of its default props."""
    return _out({t: {"name": v["name"], "category": v["category"],
                     "ports": v["ports"] or "none", "props": sorted(v["defaults"])}
                 for t, v in CATALOG.items()})


# ── write tools ──

@tool(write=True)
async def update_component_props(api: Api, project_id: int, component_id: str, props: dict,
                                 allow_new_keys: bool = False) -> str:
    """Change properties of ONE component, e.g. {"name": "TX1", "rated_mva": 2.5}.
    Only the given props change. Unknown prop names are rejected (catches typos)
    unless allow_new_keys=True — call get_component first to see valid names.
    A revision snapshot is saved before the change."""
    def edit(p):
        comp = _find(p, component_id)
        existing = comp.setdefault("props", {})
        unknown = [k for k in props if k not in existing]
        if unknown and not allow_new_keys:
            raise ToolError(f"Unknown props for {comp['type']} {component_id}: {unknown}. "
                            f"Valid: {sorted(existing)}")
        before = {k: existing.get(k) for k in props}
        existing.update(props)
        return {"updated": component_id, "before": before, "after": props}
    return _out(await _mutate(api, project_id, f"Before MCP update of {component_id}", edit))


@tool(write=True)
async def add_component(api: Api, project_id: int, type: str, x: float, y: float,
                        props: Optional[dict] = None, rotation: int = 0) -> str:
    """Add a component at diagram position (x, y) (snapped to the 20 px grid) with
    the app's default props for its type, overridden by `props`. Returns the new
    id — use it with add_wire. See list_component_types for types and ports."""
    if type not in CATALOG:
        raise ToolError(f"Unknown component type '{type}'. Use list_component_types.")
    if rotation not in (0, 90, 180, 270):
        raise ToolError("rotation must be 0, 90, 180 or 270")

    def edit(p):
        spec = CATALOG[type]
        cprops = copy.deepcopy(spec["defaults"])
        count = sum(1 for c in p.get("components", []) if c["type"] == type)
        cprops["name"] = f"{spec['defaults'].get('name', type)}{count + 1 if count else ''}"
        unknown = [k for k in (props or {}) if k not in cprops]
        if unknown:
            raise ToolError(f"Unknown props for {type}: {unknown}. Valid: {sorted(cprops)}")
        cprops.update(props or {})
        comp = {"id": _next_id(p, type), "type": type,
                "x": round(x / 20) * 20, "y": round(y / 20) * 20,
                "rotation": rotation, "props": cprops}
        pages = p.get("pages") or []
        page = p.get("activePageId") or (pages[0]["id"] if pages else None)
        if page:
            comp["pageId"] = page
        p.setdefault("components", []).append(comp)
        return {"added": comp["id"], "type": type, "name": cprops["name"],
                "x": comp["x"], "y": comp["y"]}
    return _out(await _mutate(api, project_id, f"Before MCP add {type}", edit))


@tool(write=True)
async def move_component(api: Api, project_id: int, component_id: str, x: float, y: float,
                         rotation: Optional[int] = None) -> str:
    """Move a component (snapped to the 20 px grid), optionally rotating it
    (0/90/180/270). Attached wires follow."""
    if rotation not in (None, 0, 90, 180, 270):
        raise ToolError("rotation must be 0, 90, 180 or 270")

    def edit(p):
        c = _find(p, component_id)
        c["x"], c["y"] = round(x / 20) * 20, round(y / 20) * 20
        if rotation is not None:
            c["rotation"] = rotation
        return {"moved": component_id, "x": c["x"], "y": c["y"], "rotation": c.get("rotation", 0)}
    return _out(await _mutate(api, project_id, f"Before MCP move of {component_id}", edit))


@tool(write=True)
async def delete_component(api: Api, project_id: int, component_id: str) -> str:
    """Delete a component AND every wire attached to it. A revision snapshot is
    saved first, so it can be restored from the app's revision history."""
    def edit(p):
        _find(p, component_id)
        gone = [w["id"] for w in p["wires"]
                if component_id in (w["fromComponent"], w["toComponent"])]
        p["components"] = [c for c in p["components"] if c["id"] != component_id]
        p["wires"] = [w for w in p["wires"] if w["id"] not in gone]
        return {"deleted": component_id, "wires_removed": gone}
    return _out(await _mutate(api, project_id, f"Before MCP delete of {component_id}", edit))


@tool(write=True)
async def add_wire(api: Api, project_id: int, from_component: str, from_port: str,
                   to_component: str, to_port: str) -> str:
    """Connect two component ports. Ports are checked against the component type
    (see list_component_types; bus ports: left, right, top_N, bottom_N, at_<x>).
    Returns the new wire id."""
    def edit(p):
        a, b = _find(p, from_component), _find(p, to_component)
        if from_component == to_component:
            raise ToolError("Cannot wire a component to itself")
        _check_port(a, from_port)
        _check_port(b, to_port)
        for w in p.get("wires", []):
            if {(w["fromComponent"], w["fromPort"]), (w["toComponent"], w["toPort"])} == \
                    {(from_component, from_port), (to_component, to_port)}:
                raise ToolError(f"Already connected by {w['id']}")
        wire = {"id": _next_id(p, "wire"), "fromComponent": from_component,
                "fromPort": from_port, "toComponent": to_component, "toPort": to_port}
        pages = p.get("pages") or []
        page = a.get("pageId") or p.get("activePageId") or (pages[0]["id"] if pages else None)
        if page:
            wire["pageId"] = page
        p.setdefault("wires", []).append(wire)
        return {"added": wire["id"]}
    return _out(await _mutate(api, project_id, "Before MCP add wire", edit))


@tool(write=True)
async def delete_wire(api: Api, project_id: int, wire_id: str) -> str:
    """Remove one wire (the components stay)."""
    def edit(p):
        if not any(w["id"] == wire_id for w in p["wires"]):
            raise ToolError(f"No wire '{wire_id}' in this project")
        p["wires"] = [w for w in p["wires"] if w["id"] != wire_id]
        return {"deleted": wire_id}
    return _out(await _mutate(api, project_id, f"Before MCP delete of {wire_id}", edit))


@tool(write=True)
async def create_project(api: Api, name: str, base_mva: float = 100.0, frequency: int = 50) -> str:
    """Create a new empty project owned by your account → {id, name}."""
    return _out(await api.req("POST", "/api/projects", {
        "projectName": name, "baseMVA": base_mva, "frequency": frequency,
        "components": [], "wires": [], "nextId": 1}))


@tool(write=True)
async def rename_project(api: Api, project_id: int, name: str) -> str:
    """Rename a project (revision snapshot saved first)."""
    def edit(p):
        p["projectName"] = name
        return {"id": project_id, "name": name}
    return _out(await _mutate(api, project_id, "Before MCP rename", edit))


@tool(write=True)
async def create_revision(api: Api, project_id: int, label: str = "") -> str:
    """Save a labelled snapshot of the project's current state."""
    await api.req("POST", f"/api/projects/{project_id}/revisions", {"label": label})
    return "Revision saved."


# ── whole-project data (every workspace) ──
#
# A project is one JSON document (AppState.toJSON in frontend/js/state.js): the single
# line (components, wires, pages …), Demand (reticulation), plans (planMarkup), lighting,
# earth grids, TCC views, raceways, drawing sets, rates, saved study results … These tools
# read and write any part of it by path, so every workspace's data is reachable.

_SEG = re.compile(r"""\[(?:(\d+)|([A-Za-z0-9_]+)=([^\]]*)|"([^"]*)"|'([^']*)')\]|([^.\[\]]+)""")


def _parse_path(path: str) -> list:
    """'reticulation.kiosks[2].name', 'components[id=bus_3].props', '/a/b/0' → parts.
    A part is a str key, an int index, or ('sel', key, value) for [key=value]."""
    path = (path or "").strip()
    if path in ("", "/", "."):
        return []
    if path.startswith("/"):
        return [int(t) if t.isdigit() else t.replace("~1", "/").replace("~0", "~")
                for t in path[1:].split("/")]
    parts, pos = [], 0
    for m in _SEG.finditer(path):
        gap = path[pos:m.start()]
        if gap not in ("", "."):
            raise ToolError(f"Can't read path '{path}' near '{gap}'")
        pos = m.end()
        idx, sk, sv, dq, sq, name = m.groups()
        if idx is not None:
            parts.append(int(idx))
        elif sk is not None:
            parts.append(("sel", sk, sv.strip().strip("'\""))) 
        else:
            parts.append(dq if dq is not None else sq if sq is not None else name)
    if path[pos:] not in ("", "."):
        raise ToolError(f"Can't read path '{path}' near '{path[pos:]}'")
    return parts


def _step(node: Any, part, path: str):
    if isinstance(part, tuple):
        _, k, v = part
        if not isinstance(node, list):
            raise ToolError(f"[{k}={v}] needs a list at '{path}'")
        for i, el in enumerate(node):
            if isinstance(el, dict) and str(el.get(k)) == v:
                return i
        raise ToolError(f"No item with {k}={v} at '{path}'")
    if isinstance(node, list):
        if isinstance(part, str) and part.lstrip("-").isdigit():
            part = int(part)
        if not isinstance(part, int):
            raise ToolError(f"'{path}' is a list: use an index or [key=value]")
        if not -len(node) <= part < len(node):
            raise ToolError(f"Index {part} out of range at '{path}' (length {len(node)})")
        return part
    if isinstance(node, dict):
        if part not in node:
            keys = sorted(node)[:40]
            raise ToolError(f"No key '{part}' at '{path}'. Keys: {keys}")
        return part
    raise ToolError(f"'{path}' is a {type(node).__name__}, not a list or object")


def _resolve(doc: Any, parts: list, upto: int | None = None):
    node, trail = doc, ""
    for part in parts[:upto]:
        key = _step(node, part, trail or "(root)")
        node = node[key]
        trail += f"[{key}]" if isinstance(key, int) else (f".{key}" if trail else str(key))
    return node


def _shape(v: Any, depth: int = 1) -> Any:
    """A short description of a value: type, size and (for objects) its keys."""
    if isinstance(v, dict):
        if depth <= 0:
            return f"object ({len(v)} keys)"
        return {k: _shape(x, depth - 1) for k, x in list(v.items())[:60]} | (
            {"…": f"{len(v) - 60} more keys"} if len(v) > 60 else {})
    if isinstance(v, list):
        first = v[0] if v else None
        hint = ""
        if isinstance(first, dict):
            hint = f" of objects, e.g. keys {list(first)[:12]}"
        return f"list ({len(v)} items){hint}"
    if isinstance(v, str) and len(v) > 80:
        return f"string ({len(v)} chars)"
    return v


@tool()
async def project_sections(api: Api, project_id: int) -> str:
    """Every top-level section of a project's data with its size, so you know where
    things live: components / wires / pages (single line), reticulation (Demand),
    planMarkup (site plans, lighting, solar, WiFi/CCTV), earthGrids, tccViews,
    raceways, drawingSets, rateLibrary, *Results (saved study results) … Read one
    with get_project_data."""
    p = await api.project(project_id)
    out = {}
    for k, v in p.items():
        size = len(json.dumps(v, default=str))
        out[k] = {"shape": _shape(v, 0), "json_chars": size} if isinstance(v, (dict, list)) else v
    return _out(out)


@tool()
async def get_project_data(api: Api, project_id: int, path: str = "", shape_only: bool = False,
                           offset: int = 0, limit: int = 100) -> str:
    """Read any part of a project's data. `path` is dotted with [index] or
    [key=value] picks, e.g. 'reticulation', 'reticulation.kiosks[0]',
    'components[id=bus_3].props', 'planMarkup.plans[0].routes' (a JSON pointer
    '/reticulation/kiosks/0' also works). A list returns items offset..offset+limit.
    shape_only=True returns the keys / sizes one level down instead of the values
    (use it first on big sections)."""
    p = await api.project(project_id)
    v = _resolve(p, _parse_path(path))
    if shape_only:
        return _out(_shape(v, 2))
    if isinstance(v, list) and (offset or len(v) > limit):
        return _out({"total": len(v), "offset": offset, "items": v[offset:offset + limit]})
    return _out(v)


@tool()
async def find_in_project(api: Api, project_id: int, text: str, path: str = "",
                          max_hits: int = 50) -> str:
    """Find where a name, id or value occurs in a project's data (case-insensitive,
    keys and values). Returns the paths, for get_project_data / set_project_data."""
    p = await api.project(project_id)
    root = _resolve(p, _parse_path(path))
    needle, hits = text.lower(), []

    def walk(v, at):
        if len(hits) >= max_hits:
            return
        if isinstance(v, dict):
            for k, x in v.items():
                sub = f"{at}.{k}" if at else str(k)
                if needle in str(k).lower():
                    hits.append({"path": sub, "key_match": True})
                walk(x, sub)
        elif isinstance(v, list):
            for i, x in enumerate(v):
                walk(x, f"{at}[{i}]")
        elif needle in str(v).lower():
            hits.append({"path": at, "value": v if len(str(v)) < 200 else str(v)[:200] + "…"})
    walk(root, path.strip("/.") if path else "")
    return _out(hits)


@tool(write=True)
async def set_project_data(api: Api, project_id: int, path: str, value: Any,
                           mode: str = "replace") -> str:
    """Write any part of a project's data (a revision snapshot is saved first).
    `path` as in get_project_data. mode: 'replace' sets the value at path (the
    parent must exist; a new key on an object is allowed); 'merge' shallow-merges an
    object into the object at path; 'append' adds value to the list at path;
    'insert' puts value before the list index the path ends in. Prefer the specific
    tools (update_component_props, add_wire …) and app_run actions where they exist:
    they check what this tool can't. Saved study results don't update on their own —
    rerun the study (app_run) after changing inputs."""
    parts = _parse_path(path)
    if not parts:
        raise ToolError("Give a path below the project root")
    if mode not in ("replace", "merge", "append", "insert"):
        raise ToolError("mode is replace, merge, append or insert")

    def edit(p):
        if mode == "merge":
            target = _resolve(p, parts)
            if not isinstance(target, dict) or not isinstance(value, dict):
                raise ToolError("merge needs an object at path and an object value")
            before = {k: target.get(k) for k in value}
            target.update(value)
            return {"path": path, "merged": list(value), "before": before}
        if mode == "append":
            target = _resolve(p, parts)
            if not isinstance(target, list):
                raise ToolError("append needs a list at path")
            target.append(value)
            return {"path": path, "appended_at": len(target) - 1}
        parent = _resolve(p, parts, -1)
        last = parts[-1]
        if mode == "insert":
            if not isinstance(parent, list) or not isinstance(last, int):
                raise ToolError("insert needs a path ending in a list index")
            parent.insert(last, value)
            return {"path": path, "inserted": True}
        if isinstance(parent, dict) and isinstance(last, str):
            before = parent.get(last)
            parent[last] = value
        else:
            key = _step(parent, last, path)
            before = parent[key]
            parent[key] = value
        return {"path": path, "before": _shape(before, 1)}
    return _out(await _mutate(api, project_id, f"Before MCP edit of {path}", edit))


@tool(write=True)
async def delete_project_data(api: Api, project_id: int, path: str) -> str:
    """Remove the key or list item at `path` (a revision snapshot is saved first).
    For single-line components use delete_component (it also removes their wires)."""
    parts = _parse_path(path)
    if not parts:
        raise ToolError("Give a path below the project root")
    if parts[0] in ("components", "wires") and len(parts) == 2:
        raise ToolError("Use delete_component / delete_wire for the single line")

    def edit(p):
        parent = _resolve(p, parts, -1)
        key = _step(parent, parts[-1], path)
        gone = parent.pop(key)
        return {"deleted": path, "was": _shape(gone, 1)}
    return _out(await _mutate(api, project_id, f"Before MCP delete of {path}", edit))


# ── every REST route ──

_API_ROUTES_CACHE: dict = {}


async def _openapi(api: Api) -> dict:
    if "doc" not in _API_ROUTES_CACHE:
        _API_ROUTES_CACHE["doc"] = await api.req("GET", "/api/openapi.json")
    return _API_ROUTES_CACHE["doc"]


def _route_ok(method: str, path: str, scope: str) -> bool:
    from .auth import _mcp_allowed
    return _mcp_allowed(method, path.split("?")[0], scope)


@tool()
async def list_api_routes(api: Api, prefix: str = "/api") -> str:
    """The app's REST routes this connection may call with api_request (method, path,
    summary), filtered by path prefix, e.g. '/api/analysis', '/api/reports',
    '/api/shared-libraries'. Account, admin, sharing and deleting are never
    available to an AI app."""
    doc = await _openapi(api)
    rows = []
    for path, ops in doc.get("paths", {}).items():
        if not path.startswith(prefix):
            continue
        sample = re.sub(r"\{[^}]+\}", "1", path)
        for method, op in ops.items():
            m = method.upper()
            if _route_ok(m, sample, api.scope):
                rows.append({"method": m, "path": path,
                             "summary": (op.get("summary") or op.get("description") or "")
                             .strip().split("\n")[0][:160]})
    return _out(rows)


def _deref(doc: dict, node: Any, depth: int = 0) -> Any:
    if depth > 6:
        return "…"
    if isinstance(node, dict):
        if "$ref" in node:
            name = node["$ref"].rsplit("/", 1)[-1]
            target = doc.get("components", {}).get("schemas", {}).get(name, {})
            return {"schema": name, **_deref(doc, target, depth + 1)} if isinstance(target, dict) else name
        return {k: _deref(doc, v, depth + 1) for k, v in node.items() if k != "title"}
    if isinstance(node, list):
        return [_deref(doc, v, depth + 1) for v in node]
    return node


@tool()
async def describe_api_route(api: Api, path: str, method: str = "POST") -> str:
    """The request body schema, parameters and description of one REST route (e.g.
    '/api/analysis/admd'), with every referenced model expanded."""
    doc = await _openapi(api)
    op = (doc.get("paths", {}).get(path) or {}).get(method.lower())
    if op is None:
        raise ToolError(f"No {method.upper()} {path}. See list_api_routes.")
    return _out({"description": op.get("description") or op.get("summary"),
                 "parameters": _deref(doc, op.get("parameters", [])),
                 "body": _deref(doc, ((op.get("requestBody") or {}).get("content") or {})
                                .get("application/json", {}).get("schema"))})


@tool()
async def api_request(api: Api, method: str, path: str, body: Any = None) -> str:
    """Call any app REST route this connection may use (see list_api_routes): e.g.
    GET /api/user-libraries, POST /api/reports/pdf, POST /api/plan/dxf-export,
    PUT /api/shared-libraries/3/entries/cables/<id>. Writes need write access.
    Account, admin, sharing and deleting are refused."""
    method = method.upper()
    if not path.startswith("/api/"):
        raise ToolError("path starts with /api/")
    if not _route_ok(method, path, api.scope):
        raise ToolError(f"{method} {path} is not available to an AI app "
                        "(account, admin, sharing and deleting never are; writes need write access)")
    return _out(await api.req(method, path, body))


# ── the app itself, headless (backend/automation.py, frontend/js/automation.js) ──

async def _app(api: Api, *, save: bool, timeout_s: float, **kw) -> dict:
    """POST /api/automation/run → {value, messages (the app's toasts / dialogs),
    saved, page_errors} (empty parts left out)."""
    if save and not api.can_write:
        raise ToolError("Saving needs write access")
    r = await api.req("POST", "/api/automation/run", {**kw, "save": save, "timeout_s": timeout_s})
    res = r.get("result") or {}
    out = {"value": res.get("value"), "messages": res.get("messages"),
           "saved": r.get("saved"), "page_errors": r.get("errors")}
    return {k: v for k, v in out.items() if v not in (None, [], {})} | {"value": out["value"]}


@tool()
async def app_actions(api: Api) -> str:
    """The named actions app_run can do, per workspace (Demand, BOQ, schedules,
    lighting, plans, solar, single-line studies, issues, exports …), each with
    its arguments. Read this before app_run."""
    return _out((await _app(api, save=False, timeout_s=120, action="actions"))["value"])


@tool()
async def app_run(api: Api, project_id: int, action: str, args: Optional[dict] = None,
                  save: bool = False, timeout_s: float = 180) -> str:
    """Open the project in the real app (headless) and run one of its named actions
    (app_actions lists them), e.g. 'demand.compute' (Demand's ADMD, earth-fault and
    motor-start checks), 'boq.table', 'issues', 'study.run' {'study': 'fault'}.
    The app's own code runs, exactly as when the buttons are pressed. save=True saves
    the project afterwards (revision snapshot first) — needed to keep what the action
    computed or changed; save=False just returns the result."""
    r = await _app(api, save=save, timeout_s=timeout_s, project_id=project_id,
                   action=action, args=args or {}, label=f"Before MCP app_run {action}")
    return _out(r)


@tool()
async def app_eval(api: Api, project_id: Optional[int], script: str,
                   args: Optional[dict] = None, save: bool = False,
                   timeout_s: float = 180) -> str:
    """Run JavaScript inside the real app (headless) with the project open, for
    anything app_run has no action for. `script` is the body of an async function
    with `args` in scope; return a JSON-serialisable value. Every app module is a
    global by its bare name (AppState, Retic, Canvas, Issues …; app_run 'modules'
    lists them and their functions). save=True saves the project afterwards
    (revision snapshot first). Example: "return AppState.toJSON().reticulation.settings"."""
    r = await _app(api, save=save, timeout_s=timeout_s, project_id=project_id,
                   script=script, args=args or {}, label="Before MCP app_eval")
    return _out(r)


MAX_FILE_BYTES = 12 * 1024 * 1024


@tool()
async def app_export(api: Api, project_id: int, what: str, timeout_s: float = 240) -> list:
    """Produce a file the app would download and return it: 'boq.xlsx', 'boq.csv',
    'boq.pdf', 'results.csv', 'sld.svg', 'sld.png', 'sld.pdf', 'sld.dxf',
    'project.json', 'demand-report.pdf', 'plan.pdf', 'plan.png' (app_actions lists
    the current set). Made by the app itself, headless. The local ProtectionPro MCP
    server saves it to disk and returns the path."""
    r = await _app(api, save=False, timeout_s=timeout_s, project_id=project_id,
                   action="export", args={"what": what})
    files = r.get("value") or []
    content = []
    for f in files:
        if f.get("size", 0) > MAX_FILE_BYTES:
            content.append({"type": "text", "text": f"{f['name']}: {f['size']} bytes — too big to return"})
            continue
        content.append({"type": "text", "text": f"{f['name']} ({f.get('mime')}, {f.get('size')} bytes)"})
        content.append({"type": "resource", "resource": {
            "uri": f"protectionpro://project/{project_id}/export/{quote(f['name'])}",
            "mimeType": f.get("mime") or "application/octet-stream", "blob": f["base64"]}})
    return content or [{"type": "text", "text": "No file was produced."}]


def tool_manifest() -> list[dict]:
    """Every tool with its schema and whether it writes — clients/mcp/build_tools.py
    writes this to clients/mcp/protectionpro_mcp/tools.json for the local relay."""
    return [{"name": n, "description": t["description"], "inputSchema": t["schema"],
             "write": t["write"]} for n, t in TOOLS.items()]


# ── transport ──

def _origin_ok(request: Request) -> bool:
    origin = request.headers.get("origin")
    if not origin:
        return True                      # not a browser: nothing to defend against
    host = urlsplit(origin).hostname or ""
    allowed = {urlsplit(public_url(request)).hostname}
    allowed |= {h.strip() for h in os.environ.get("PP_MCP_ALLOWED_ORIGINS", "").split(",") if h.strip()}
    return host in allowed or host in ("localhost", "127.0.0.1", "::1")


def _unauthorized(request: Request, detail: str):
    meta = f"{public_url(request)}/.well-known/oauth-protected-resource"
    return JSONResponse({"error": "invalid_token", "error_description": detail}, status_code=401,
                        headers={"WWW-Authenticate": f'Bearer resource_metadata="{meta}"'})


def _principal(request: Request, db):
    """(token, scope) for a valid, unrevoked MCP access token, else None."""
    auth = request.headers.get("authorization", "")
    if not auth.lower().startswith("bearer "):
        return None
    token = auth[7:].strip()
    try:
        payload = decode_token(token)
        uid = int(payload["sub"])
        gid = int(payload["gid"]) if payload.get("amr") == "mcp" else None
    except (jwt.PyJWTError, KeyError, ValueError, TypeError):
        return None
    if payload.get("amr") == "automation" or payload.get("page"):
        return None                      # a headless page's token is not an MCP client
    user = db.query(User).filter(User.id == uid).first()
    if user is None or not user.is_active or int(payload.get("tv", 0) or 0) != (user.token_version or 0):
        return None
    if gid is None:
        # The local relay (clients/mcp) signs in as the person (link sign-in or
        # password); it may do what they may, within the same MCP rules. A read-only
        # relay says so (X-MCP-Scope: mcp:read).
        ro = request.headers.get("x-mcp-scope", "").split() == ["mcp:read"]
        return token, "mcp:read" if ro else "mcp:read mcp:write"
    grant = db.query(OAuthGrant).filter(OAuthGrant.id == gid).first()
    if grant is None or grant.revoked:
        return None
    return token, str(payload.get("scope", ""))


def _visible(scope: str):
    can_write = "mcp:write" in scope.split()
    return {n: t for n, t in TOOLS.items() if can_write or not t["write"]}


def _err(rid, code, msg):
    return {"jsonrpc": "2.0", "id": rid, "error": {"code": code, "message": msg}}


async def _handle(msg: Any, request: Request, token: str, scope: str):
    if not isinstance(msg, dict) or msg.get("jsonrpc") != "2.0":
        return _err(None, -32600, "Invalid request")
    rid, method, params = msg.get("id"), msg.get("method"), msg.get("params") or {}
    if "id" not in msg:
        return None                                  # notification: nothing to answer
    if method == "initialize":
        want = params.get("protocolVersion")
        return {"jsonrpc": "2.0", "id": rid, "result": {
            "protocolVersion": want if want in PROTOCOLS else PROTOCOLS[0],
            "capabilities": {"tools": {"listChanged": False}},
            "serverInfo": {"name": "protectionpro", "version": "1.0"},
            "instructions": INSTRUCTIONS}}
    if method == "ping":
        return {"jsonrpc": "2.0", "id": rid, "result": {}}
    tools = _visible(scope)
    if method == "tools/list":
        return {"jsonrpc": "2.0", "id": rid, "result": {"tools": [
            {"name": n, "description": t["description"], "inputSchema": t["schema"],
             "annotations": {"readOnlyHint": not t["write"]}}
            for n, t in tools.items()]}}
    if method == "tools/call":
        t = tools.get(params.get("name"))
        if t is None:
            return _err(rid, -32602, f"Unknown tool '{params.get('name')}'")
        try:
            args = t["model"](**(params.get("arguments") or {}))
        except ValidationError as e:
            return {"jsonrpc": "2.0", "id": rid, "result": {
                "isError": True, "content": [{"type": "text", "text": f"Invalid arguments: {e}"}]}}
        api = Api(request.app, token, scope)
        try:
            out = await t["fn"](api, **{k: getattr(args, k) for k in type(args).model_fields})
            is_err = False
        except ToolError as e:
            out, is_err = str(e), True
        except Exception as e:                       # a tool bug must not become a 500 for the client
            out, is_err = f"{type(e).__name__}: {e}", True
        finally:
            await api.aclose()
        content = out if isinstance(out, list) else [{"type": "text", "text": out}]
        return {"jsonrpc": "2.0", "id": rid, "result": {"isError": is_err, "content": content}}
    return _err(rid, -32601, f"Method not found: {method}")


@router.post("/mcp")
async def mcp_post(request: Request, db: Session = Depends(get_db)):
    if not _origin_ok(request):
        return JSONResponse({"error": "forbidden_origin"}, status_code=403)
    who = _principal(request, db)
    if who is None:
        return _unauthorized(request, "Missing, expired or revoked access token")
    token, scope = who
    try:
        body = await request.json()
    except Exception:
        return JSONResponse(_err(None, -32700, "Parse error"), status_code=400)
    if isinstance(body, list):
        replies = [r for r in [await _handle(m, request, token, scope) for m in body] if r is not None]
        return JSONResponse(replies) if replies else Response(status_code=202)
    reply = await _handle(body, request, token, scope)
    return JSONResponse(reply) if reply is not None else Response(status_code=202)


@router.get("/mcp")
@router.delete("/mcp")
async def mcp_other():
    # No server-initiated stream and no sessions to end.
    return Response(status_code=405, headers={"Allow": "POST"})
