"""POST /api/automation/run — run the real app headless on a saved project (backend/automation.py).

Used by both MCP servers (backend/mcp_server.py in-process, clients/mcp over HTTP) for
everything that only exists as browser JavaScript. The page is signed in with a
15-minute token for the caller: a connected AI app's token (amr "mcp") passes on its own
grant and exactly its scope (every read the app makes while loading is in auth.py's
MCP read rules; it just gets 403 for notifications), so the page can never do more
than the caller; saving needs "mcp:write". A person's own token sent by an MCP tool
(header X-MCP-Scope) gets a page under the same rules; a plain REST caller's page acts
as the caller. A page's own token can't start another run (no nesting: a scoped page
could otherwise ask for an unscoped one).
"""

from datetime import timedelta
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from .. import automation
from ..auth import create_access_token, decode_token, get_current_user, resolve_access
from ..models.database import get_db, Project, User

router = APIRouter(prefix="/automation", tags=["automation"])

PAGE_TOKEN_TTL = timedelta(minutes=15)


class AutomationRequest(BaseModel):
    project_id: Optional[int] = None    # None: run against an empty app (e.g. list actions)
    action: Optional[str] = None        # an Automation action name (see action "actions")
    args: dict[str, Any] = {}
    script: Optional[str] = Field(None, max_length=200_000)  # body of an async JS function
    save: bool = False
    label: str = ""
    timeout_s: float = Field(120, ge=5, le=600)


def _page_token(request: Request, user: User, save: bool) -> str:
    raw = request.headers.get("authorization", "")[7:].strip()
    payload = decode_token(raw)
    if payload.get("amr") == "automation" or payload.get("page"):
        raise HTTPException(status_code=403, detail="A headless page can't start another run")
    if payload.get("amr") == "mcp":
        scope = str(payload.get("scope", ""))
        if save and "mcp:write" not in scope.split():
            raise HTTPException(status_code=403, detail="Saving needs write access (mcp:write)")
        return create_access_token(user, amr="mcp", ttl=PAGE_TOKEN_TTL,
                                   extra={"gid": payload.get("gid"), "scope": scope, "page": True})
    # The MCP relay / built-in tools say which scope they act with (X-MCP-Scope); the page
    # then follows the same MCP route rules. A plain REST caller gets a page as itself.
    asked = request.headers.get("x-mcp-scope")
    if asked is not None:
        scopes = set(asked.split()) & {"mcp:read", "mcp:write"}
        if save and "mcp:write" not in scopes:
            raise HTTPException(status_code=403, detail="Saving needs write access (mcp:write)")
        return create_access_token(user, amr="automation", ttl=PAGE_TOKEN_TTL,
                                   extra={"scope": " ".join(sorted(scopes | {"mcp:read"}))})
    return create_access_token(user, amr="automation", ttl=PAGE_TOKEN_TTL)


@router.post("/run")
async def run(body: AutomationRequest, request: Request,
              user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    if body.script is None and not body.action and body.project_id is None:
        raise HTTPException(status_code=400, detail="Give an action, a script or a project_id")
    if body.project_id is not None:
        project = db.query(Project).filter(Project.id == body.project_id).first()
        level = resolve_access(db, project, user) if project else None
        if level is None:
            raise HTTPException(status_code=404, detail="Project not found")
        if body.save and level == "view":
            raise HTTPException(status_code=403, detail="This project is shared with you view-only")
    token = _page_token(request, user, body.save)
    db.close()                     # don't hold a session while the page calls back into the API
    if not automation.available():
        raise HTTPException(status_code=501, detail="The headless app runner is not installed "
                                                    "on this server (playwright + chromium)")
    try:
        return await automation.run(token, project_id=body.project_id, action=body.action,
                                    args=body.args, script=body.script, save=body.save,
                                    label=body.label, timeout_s=body.timeout_s)
    except automation.AutomationError as e:
        raise HTTPException(status_code=422, detail=str(e))
