"""Regression tests for the 2026-12-22 security review (C-01 .. C-06, C-08)."""

import io
import time

import ezdxf
import pytest
from starlette.websockets import WebSocketDisconnect

from backend.analysis import dxf_worker, plan_dxf
from backend.auth import create_access_token
from backend.models.database import DeviceAuth, User
from backend.tests.test_auth import client, _hdr, _register, _two_users  # noqa: F401
from backend.tests.test_collab import _open
from backend.tests.test_oauth_mcp import REDIRECT, connect  # noqa: F401
from sqlalchemy.orm import sessionmaker


def _session(client):
    return sessionmaker(bind=client._engine)()


def _invite(client, admin, email):
    code = client.post("/api/auth/invites", json={"email": email}, headers=_hdr(admin)).json()["code"]
    r = _register(client, email, invite=code)
    assert r.status_code == 200
    return r.json()["access_token"], r.json()["user"]["id"]


def _array_dxf(rows, cols):
    doc = ezdxf.new()
    doc.blocks.new("A").add_line((0, 0), (1, 1))
    doc.modelspace().add_line((0, 0), (5, 5))
    ins = doc.modelspace().add_blockref("A", (0, 0))
    ins.dxf.row_count, ins.dxf.column_count = rows, cols
    ins.dxf.row_spacing = ins.dxf.column_spacing = 1
    f = io.StringIO()
    doc.write(f)
    return f.getvalue().encode()


# ── C-04: a deleted project's live socket, and its id ──

def test_deleting_a_project_closes_its_live_sockets_and_retires_the_id(client):
    admin, bob, _ = _two_users(client)
    bait = client.post("/api/projects", json={"projectName": "bait"}, headers=_hdr(bob)).json()["id"]
    cm, ws = _open(client, bait, bob)
    try:
        assert ws.receive_json()["type"] == "welcome"
        assert client.delete(f"/api/projects/{bait}", headers=_hdr(bob)).status_code == 200
        with pytest.raises(WebSocketDisconnect) as e:
            ws.receive_json()
        assert e.value.code == 4404
    finally:
        cm.__exit__(None, None, None)
    new = client.post("/api/projects", json={"projectName": "secret"}, headers=_hdr(admin)).json()["id"]
    assert new > bait


# ── C-03: a deleted user's token ──

def test_deleted_users_token_does_not_open_the_next_account(client):
    admin = _register(client, "admin@x.com").json()["access_token"]
    old, old_id = _invite(client, admin, "carol@x.com")
    assert client.delete(f"/api/auth/users/{old_id}", headers=_hdr(admin)).status_code == 200
    _, new_id = _invite(client, admin, "dave@x.com")
    assert new_id > old_id
    assert client.get("/api/auth/me", headers=_hdr(old)).status_code == 401


def test_token_older_than_the_account_is_refused(client):
    from datetime import datetime, timedelta, timezone
    token = _register(client, "admin@x.com").json()["access_token"]
    assert client.get("/api/auth/me", headers=_hdr(token)).status_code == 200
    db = _session(client)
    db.query(User).update({User.created_at: datetime.now(timezone.utc) + timedelta(seconds=5)})
    db.commit()
    db.close()
    assert client.get("/api/auth/me", headers=_hdr(token)).status_code == 401


# ── C-02 / C-08: what a new password ends ──

def _grant(client, token):
    """Connect an AI app as this user; returns (client_id, refresh_token)."""
    import base64
    import hashlib
    from urllib.parse import parse_qs, urlsplit
    ver = "v" * 50
    ch = base64.urlsafe_b64encode(hashlib.sha256(ver.encode()).digest()).rstrip(b"=").decode()
    cid = client.post("/oauth/register", json={"redirect_uris": [REDIRECT]}).json()["client_id"]
    loc = client.get("/oauth/authorize", params=dict(
        client_id=cid, redirect_uri=REDIRECT, response_type="code", code_challenge=ch,
        code_challenge_method="S256", scope="mcp:read mcp:write"), follow_redirects=False).headers["location"]
    rid = loc.split("=", 1)[1]
    url = client.post(f"/api/oauth/consent/{rid}/approve", json={}, headers=_hdr(token)).json()["redirect_url"]
    code = parse_qs(urlsplit(url).query)["code"][0]

    def swap():
        return client.post("/oauth/token", data=dict(grant_type="authorization_code", code=code, client_id=cid,
                                                     redirect_uri=REDIRECT, code_verifier=ver))
    return cid, swap


def _refresh(client, cid, refresh):
    return client.post("/oauth/token", data=dict(grant_type="refresh_token", refresh_token=refresh, client_id=cid))


def _change(client, token):
    r = client.post("/api/auth/change-password", headers=_hdr(token),
                    json={"current_password": "password123", "new_password": "newpassword456"})
    assert r.status_code == 200
    return r.json()["access_token"]


def _reset_token(client):
    from backend.routes.auth import _new_reset
    db = _session(client)
    t = _new_reset(db, db.query(User).first())
    db.close()
    return t


def test_password_change_ends_connected_apps_pending_codes_and_reset_links(client):
    token = _register(client, "admin@x.com").json()["access_token"]
    cid, swap = _grant(client, token)
    refresh = swap().json()["refresh_token"]
    _, pending = _grant(client, token)
    link = _reset_token(client)
    dev = client.post("/api/auth/device/start", json={}).json()
    assert client.post(f"/api/auth/device/{dev['user_code']}/approve", headers=_hdr(token)).status_code == 200

    fresh = _change(client, token)
    assert _refresh(client, cid, refresh).status_code == 400
    assert pending().status_code == 400
    assert client.post("/api/auth/reset", json={"token": link, "password": "attackerpw00"}).status_code == 400
    assert client.post("/api/auth/device/poll", json={"device_code": dev["device_code"]}).json()["status"] == "denied"
    assert client.get("/api/auth/me", headers=_hdr(fresh)).status_code == 200   # this session carries on


def test_password_reset_ends_connected_apps_but_logout_does_not(client):
    token = _register(client, "admin@x.com").json()["access_token"]
    cid, swap = _grant(client, token)
    refresh = swap().json()["refresh_token"]
    assert client.post("/api/auth/logout", headers=_hdr(token)).status_code == 200
    r = _refresh(client, cid, refresh)
    assert r.status_code == 200
    link, other = _reset_token(client), _reset_token(client)
    assert client.post("/api/auth/reset", json={"token": link, "password": "newpassword456"}).status_code == 200
    assert _refresh(client, cid, r.json()["refresh_token"]).status_code == 400
    assert client.post("/api/auth/reset", json={"token": other, "password": "attackerpw00"}).status_code == 400


# ── C-01: heavy drawings ──

def test_huge_block_array_is_dropped_and_reported():
    t = time.monotonic()
    r = plan_dxf.parse_dxf(_array_dxf(3000, 3000))
    assert time.monotonic() - t < 5
    assert r["inserts"] == [] and len(r["entities"]) == 1
    assert r["skipped"] == {"oversized block array": 1}


def test_ordinary_block_array_is_still_read():
    r = plan_dxf.parse_dxf(_array_dxf(10, 12))
    assert len(r["inserts"]) == 120 and not r["skipped"]


def _post_dxf(client, raw, token):
    return client.post("/api/plan/dxf-import", files={"file": ("a.dxf", raw, "application/dxf")}, headers=_hdr(token))


def test_import_route_reports_bad_and_overrunning_files(client, monkeypatch):
    token = _register(client, "admin@x.com").json()["access_token"]
    ok = _post_dxf(client, _array_dxf(2, 2), token)
    assert ok.status_code == 200 and len(ok.json()["inserts"]) == 4
    bad = _post_dxf(client, b"not a drawing", token)
    assert bad.status_code == 400 and "Could not read that DXF" in bad.json()["detail"]
    monkeypatch.setattr(dxf_worker, "TIME_LIMIT_S", 0.05)
    slow = _post_dxf(client, _array_dxf(2, 2), token)
    assert slow.status_code == 413 and "too heavy" in slow.json()["detail"]


def test_import_worker_memory_limit(client, monkeypatch):
    token = _register(client, "admin@x.com").json()["access_token"]
    monkeypatch.setenv("PP_DXF_MEM_MB", "40")   # read by the child process
    r = _post_dxf(client, _array_dxf(2, 2), token)
    assert r.status_code in (400, 413)
    assert client.get("/api/health").status_code == 200


# ── C-05: ids that carry markup ──

@pytest.mark.parametrize("bad", ['a"><x y="', "a b", "<b>", "a'b", "a&b"])
def test_save_refuses_ids_with_markup(client, bad):
    token = _register(client, "admin@x.com").json()["access_token"]
    comp = {"id": bad, "type": "bus", "x": 0, "y": 0, "props": {}}
    assert client.post("/api/projects", json={"projectName": "p", "components": [comp]}, headers=_hdr(token)).status_code == 422
    good = {**comp, "id": "bus_1"}
    wire = {"id": bad, "fromComponent": "bus_1", "fromPort": "a", "toComponent": "bus_1", "toPort": "b"}
    assert client.post("/api/projects", json={"projectName": "p", "components": [good], "wires": [wire]}, headers=_hdr(token)).status_code == 422
    assert client.post("/api/projects", json={"projectName": "p", "components": [good]}, headers=_hdr(token)).status_code == 200
