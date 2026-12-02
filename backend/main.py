"""ProtectionPro — FastAPI Backend Server."""

from fastapi import FastAPI, Depends
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from sqlalchemy.orm import Session
from pathlib import Path

from .models.database import init_db, get_db, User
from .routes import projects, analysis, reports, plan_images, plan_dxf, drawing_dxf, auth, user_libraries, shared_libraries, email_settings, admin, notifications, library_submissions, collab, oauth, automation
from . import mcp_server
from .auth import get_current_user

app = FastAPI(
    title="ProtectionPro",
    description="Single Line Diagram Builder with IEC 60909 Fault Analysis and Load Flow",
    version="1.0.0",
    # Under /api so it is reachable through the nginx /api/ proxy (the MCP servers'
    # list_api_routes / describe_api_route read it).
    openapi_url="/api/openapi.json",
)

# CORS for frontend dev
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,   # bearer-token auth: no cookies, so nothing for a cross-site page to ride on
    allow_methods=["*"],
    allow_headers=["*"],
)

_SECURITY_HEADERS = {
    "Content-Security-Policy": (
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'"
    ),
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "same-origin",
    "X-Frame-Options": "DENY",
}


@app.middleware("http")
async def security_headers(request, call_next):
    response = await call_next(request)
    docs = request.url.path in ("/docs", "/redoc", "/docs/oauth2-redirect")   # Swagger loads from a CDN
    for k, v in _SECURITY_HEADERS.items():
        if docs and k == "Content-Security-Policy":
            continue
        response.headers.setdefault(k, v)
    return response


# Public liveness/first-run endpoint. Unauthenticated on purpose (the
# docker-compose healthcheck hits it, and the frontend uses `setup_done` to decide
# whether to show first-run admin signup vs login).
@app.get("/api/health")
def health(db: Session = Depends(get_db)):
    from . import mailer
    return {"ok": True, "setup_done": db.query(User).count() > 0,
            "email_configured": mailer.get_config(db) is not None}


# API routes. auth.router is public/self-guarding. Every other router requires
# a logged-in user; project/report routes additionally enforce per-project
# access via require_project(...) inside their handlers.
_auth_gate = [Depends(get_current_user)]
app.include_router(auth.router, prefix="/api")
app.include_router(projects.router, prefix="/api")
# MCP: discovery + OAuth endpoints and /mcp live at the root (clients find them by URL);
# the consent screen's calls are ordinary signed-in API routes.
app.include_router(oauth.public)
app.include_router(mcp_server.router)
app.include_router(oauth.app_router, prefix="/api")
# WebSocket relay authenticates itself (first message), so it sits outside the bearer gate.
app.include_router(collab.router, prefix="/api")
app.include_router(reports.router, prefix="/api")
from .routes.reports import report_router
app.include_router(analysis.router, prefix="/api", dependencies=_auth_gate)
app.include_router(report_router, prefix="/api", dependencies=_auth_gate)
app.include_router(plan_images.router, prefix="/api", dependencies=_auth_gate)
app.include_router(plan_dxf.router, prefix="/api", dependencies=_auth_gate)
app.include_router(drawing_dxf.router, prefix="/api", dependencies=_auth_gate)
app.include_router(user_libraries.router, prefix="/api", dependencies=_auth_gate)
app.include_router(shared_libraries.router, prefix="/api", dependencies=_auth_gate)
app.include_router(email_settings.router, prefix="/api", dependencies=_auth_gate)
app.include_router(admin.router, prefix="/api", dependencies=_auth_gate)
app.include_router(notifications.router, prefix="/api", dependencies=_auth_gate)
app.include_router(library_submissions.router, prefix="/api", dependencies=_auth_gate)
app.include_router(automation.router, prefix="/api")

# Serve frontend static files
frontend_path = Path(__file__).parent.parent / "frontend"
if frontend_path.exists():
    app.mount("/", StaticFiles(directory=str(frontend_path), html=True), name="frontend")


@app.on_event("startup")
def startup():
    init_db()


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("backend.main:app", host="0.0.0.0", port=8000, reload=True)
