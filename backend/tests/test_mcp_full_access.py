"""MCP access to every workspace: whole-project data tools, REST route rules, the relay's
session-token path, the tool list the relay ships, and the headless app runner's checks
(the browser itself is exercised by hand / the verify playbook, not in CI)."""

import json
import os
from pathlib import Path

os.environ.setdefault("SECRET_KEY", "test-secret-key-for-pytest")
os.environ["PUBLIC_URL"] = "https://pp.example.test"

import pytest

from backend import mcp_server
from backend.auth import _mcp_allowed, create_access_token
from backend.mcp_server import ToolError, _parse_path, _resolve
from backend.models.database import User
from backend.tests.test_oauth_mcp import client, connect, rpc  # noqa: F401  (fixture)

ROOT = Path(__file__).resolve().parents[2]


def _call(c, token, tool, headers=None, **args):
    r = c.post("/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "tools/call",
                             "params": {"name": tool, "arguments": args}},
               headers={"Authorization": f"Bearer {token}", **(headers or {})}).json()
    res = r.get("result")
    assert res is not None, r
    text = res["content"][0]["text"]
    if res["isError"]:
        raise ToolError(text)
    return json.loads(text) if text[:1] in "[{\"" or text[:1].isdigit() else text


def _session(c):
    return c.user_headers["Authorization"][7:]


# ── paths ──

def test_parse_path_forms():
    assert _parse_path("") == []
    assert _parse_path("reticulation.kiosks[2].name") == ["reticulation", "kiosks", 2, "name"]
    assert _parse_path("components[id=bus_3].props") == ["components", ("sel", "id", "bus_3"), "props"]
    assert _parse_path("/a/b~1c/0") == ["a", "b/c", 0]
    assert _parse_path('a["x.y"]') == ["a", "x.y"]
    doc = {"components": [{"id": "bus_3", "props": {"v": 1}}]}
    assert _resolve(doc, _parse_path("components[id=bus_3].props.v")) == 1
    with pytest.raises(ToolError):
        _resolve(doc, _parse_path("components[id=nope]"))
    with pytest.raises(ToolError):
        _resolve(doc, _parse_path("components.x"))


# ── route rules ──

@pytest.mark.parametrize("method,path,scope,ok", [
    ("GET", "/api/user-libraries", "mcp:read", True),
    ("PUT", "/api/user-libraries", "mcp:read", False),
    ("PUT", "/api/user-libraries", "mcp:read mcp:write", True),
    ("POST", "/api/analysis/street-lighting/split", "mcp:read", True),
    ("POST", "/api/reports/pdf", "mcp:read", True),
    ("POST", "/api/automation/run", "mcp:read", True),
    ("DELETE", "/api/projects/3", "mcp:read mcp:write", False),
    ("DELETE", "/api/shared-libraries/1/entries/cables/x", "mcp:read mcp:write", False),
    ("POST", "/api/projects/3/shares", "mcp:read mcp:write", False),
    ("GET", "/api/auth/users", "mcp:read mcp:write", False),
    ("GET", "/api/admin/projects", "mcp:read mcp:write", False),
    ("PUT", "/api/settings/email", "mcp:read mcp:write", False),
    ("GET", "/api/notifications", "mcp:read mcp:write", False),
    ("GET", "/api/projects/3/shares", "mcp:read mcp:write", False),
])
def test_mcp_route_rules(method, path, scope, ok):
    assert _mcp_allowed(method, path, scope) is ok


# ── the relay's tool list ──

def test_relay_tools_json_matches_backend():
    shipped = json.loads((ROOT / "clients/mcp/protectionpro_mcp/tools.json").read_text())
    assert shipped == json.loads(json.dumps(mcp_server.tool_manifest())), \
        "Rerun: python clients/mcp/build_tools.py"


# ── whole-project data through /mcp with the person's own token (the relay path) ──

def test_project_data_tools(client):
    t = _session(client)
    pid = _call(client, t, "create_project", name="Data")["id"]
    secs = _call(client, t, "project_sections", project_id=pid)
    assert "components" in secs
    _call(client, t, "set_project_data", project_id=pid, path="reticulation",
          value={"kiosks": [{"id": "k1", "name": "K-1"}], "settings": {"admd": 4}})
    assert _call(client, t, "get_project_data", project_id=pid, path="reticulation.kiosks[id=k1].name") == "K-1"
    _call(client, t, "set_project_data", project_id=pid, path="reticulation.kiosks",
          value={"id": "k2", "name": "K-2"}, mode="append")
    _call(client, t, "set_project_data", project_id=pid, path="reticulation.settings",
          value={"riskZ": 1.28}, mode="merge")
    p = client.get(f"/api/projects/{pid}", headers=client.user_headers).json()
    assert [k["name"] for k in p["reticulation"]["kiosks"]] == ["K-1", "K-2"]
    assert p["reticulation"]["settings"] == {"admd": 4, "riskZ": 1.28}
    hits = _call(client, t, "find_in_project", project_id=pid, text="k-2")
    assert hits[0]["path"] == "reticulation.kiosks[1].name"
    _call(client, t, "delete_project_data", project_id=pid, path="reticulation.kiosks[0]")
    assert _call(client, t, "get_project_data", project_id=pid, path="reticulation.kiosks[0].id") == "k2"
    revs = client.get(f"/api/projects/{pid}/revisions", headers=client.user_headers).json()
    assert len(revs) == 4                     # one snapshot before each edit
    with pytest.raises(ToolError):
        _call(client, t, "delete_project_data", project_id=pid, path="components[0]")


def test_api_request_follows_rules(client):
    t = _session(client)
    assert "data" in _call(client, t, "api_request", method="GET", path="/api/user-libraries")
    pid = _call(client, t, "create_project", name="Keep")["id"]
    for method, path in (("DELETE", f"/api/projects/{pid}"), ("GET", "/api/auth/users"),
                         ("POST", f"/api/projects/{pid}/shares")):
        with pytest.raises(ToolError, match="not available"):
            _call(client, t, "api_request", method=method, path=path)
    # a read-only relay can't write through api_request either
    with pytest.raises(ToolError, match="not available"):
        _call(client, t, "api_request", headers={"X-MCP-Scope": "mcp:read"},
              method="PUT", path="/api/user-libraries", body={"data": {}})


def test_read_only_relay_lists_no_write_tools(client):
    t = _session(client)
    r = client.post("/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "tools/list"},
                    headers={"Authorization": f"Bearer {t}", "X-MCP-Scope": "mcp:read"}).json()
    names = {x["name"] for x in r["result"]["tools"]}
    assert "get_project_data" in names and "set_project_data" not in names
    assert all(x["annotations"]["readOnlyHint"] for x in r["result"]["tools"])


def test_api_routes_listing_and_schema(client):
    t = _session(client)
    rows = _call(client, t, "list_api_routes", prefix="/api/analysis/admd")
    assert any(r["path"] == "/api/analysis/admd" for r in rows)
    assert not _call(client, t, "list_api_routes", prefix="/api/admin")
    d = _call(client, t, "describe_api_route", path="/api/analysis/admd")
    assert d["body"]["schema"] == "AdmdRequest"


def test_run_analysis_with_body(client):
    t = _session(client)
    r = _call(client, t, "run_analysis", kind="admd", body={"kiosks": []})
    assert isinstance(r, dict)


# ── the headless app runner: access checks before any browser starts ──

def test_automation_checks_access(client, monkeypatch):
    monkeypatch.setenv("PP_AUTOMATION", "0")
    h = client.user_headers
    pid = client.post("/api/projects", headers=h, json={"projectName": "A", "components": [], "wires": []}).json()["id"]
    assert client.post("/api/automation/run", headers=h, json={"project_id": 9999, "action": "overview"}).status_code == 404
    assert client.post("/api/automation/run", headers=h, json={}).status_code == 400
    r = client.post("/api/automation/run", headers=h, json={"project_id": pid, "action": "overview"})
    assert r.status_code == 501                       # no browser here
    # a read-only MCP caller can't ask to save
    _, ro = connect(client, approved="mcp:read")
    hr = {"Authorization": f"Bearer {ro['access_token']}"}
    r = client.post("/api/automation/run", headers=hr, json={"project_id": pid, "action": "overview", "save": True})
    assert r.status_code == 403
    r = client.post("/api/automation/run", headers={**h, "X-MCP-Scope": "mcp:read"},
                    json={"project_id": pid, "action": "overview", "save": True})
    assert r.status_code == 403
    with pytest.raises(ToolError, match="write access"):
        _call(client, _session(client), "app_run", headers={"X-MCP-Scope": "mcp:read"},
              project_id=pid, action="overview", save=True)


def test_scoped_automation_page_token_follows_mcp_rules(client, monkeypatch):
    monkeypatch.setenv("PP_AUTOMATION", "0")
    from backend.models.database import get_db
    from backend.main import app
    db = next(app.dependency_overrides[get_db]())
    user = db.query(User).first()
    page = create_access_token(user, amr="automation", extra={"scope": "mcp:read"})
    h = {"Authorization": f"Bearer {page}"}
    pid = client.post("/api/projects", headers=client.user_headers,
                      json={"projectName": "P", "components": [], "wires": []}).json()["id"]
    assert client.get(f"/api/projects/{pid}", headers=h).status_code == 200
    assert client.get("/api/user-libraries", headers=h).status_code == 200     # app load reads
    assert client.get("/api/notifications", headers=h).status_code == 403
    assert client.get(f"/api/projects/{pid}/shares", headers=h).status_code == 403
    assert client.put(f"/api/projects/{pid}", headers=h, json={"projectName": "x"}).status_code == 403
    assert client.get("/api/auth/users", headers=h).status_code == 403
    # an automation token is never an MCP client itself, and can't start another run —
    # with or without the scope header (no unscoped page from a scoped one)
    assert rpc(client, page, "ping").status_code == 401
    for extra in ({}, {"X-MCP-Scope": "mcp:read mcp:write"}):
        r = client.post("/api/automation/run", headers={**h, **extra}, json={"project_id": pid, "action": "overview"})
        assert r.status_code == 403
    # nor can an AI app's page token (amr mcp, marked page)
    _, tok = connect(client)
    from backend.auth import decode_token
    p = decode_token(tok["access_token"])
    mpage = create_access_token(user, amr="mcp", extra={"gid": p["gid"], "scope": p["scope"], "page": True})
    r = client.post("/api/automation/run", headers={"Authorization": f"Bearer {mpage}"},
                    json={"project_id": pid, "action": "overview"})
    assert r.status_code == 403
    assert rpc(client, mpage, "ping").status_code == 401
    # unscoped (plain REST caller's page) acts as the user
    full = create_access_token(user, amr="automation")
    assert client.put(f"/api/projects/{pid}", headers={"Authorization": f"Bearer {full}"},
                      json={"projectName": "y", "components": [], "wires": []}).status_code == 200
