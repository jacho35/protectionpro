"""Plan Markup DXF export/import endpoints (ezdxf; export R2010)."""
from ._http import content_disposition
from urllib.parse import quote

from fastapi import APIRouter, HTTPException, UploadFile, File, Request, Depends
from fastapi.responses import Response
from sqlalchemy.orm import Session

from ..analysis.dxf_worker import DxfError, DxfTooHeavy, parse_in_worker
from ..analysis.plan_dxf import build_dxf
from ..analysis import plan_dxf_sheets as sheets_mod
from ..analysis.plan_dxf_sheets import template_info
from ..auth import get_current_user, require_admin
from ..models.database import get_db, User
from .plan_images import _load as _load_image

router = APIRouter(prefix="/plan", tags=["plan-dxf"])


@router.get("/dxf-template")
async def dxf_template(user: User = Depends(get_current_user)):
    """Whether the server has a title-block template for the layout sheets, and its paper sizes."""
    try:
        return template_info()
    except Exception:
        return {"available": False, "papers": []}


@router.post("/dxf-template")
async def dxf_template_upload(file: UploadFile = File(...), user: User = Depends(require_admin)):
    """Admin: make this DXF the server's title-block template (kept next to the database, so it survives a rebuild)."""
    raw = await file.read()
    if len(raw) > 30 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="Template too large (30 MB limit).")
    try:
        sheets_mod.validate_template(raw)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    dest = sheets_mod.uploaded_path()
    try:
        dest.parent.mkdir(parents=True, exist_ok=True)
        tmp = dest.with_suffix(".tmp")
        tmp.write_bytes(raw)
        tmp.replace(dest)
    except OSError as e:
        raise HTTPException(status_code=500, detail=f"Could not save the template: {e}")
    return template_info()


@router.delete("/dxf-template")
async def dxf_template_remove(user: User = Depends(require_admin)):
    """Admin: drop the uploaded template (a template in the server's template folder, if any, is used again)."""
    try:
        sheets_mod.uploaded_path().unlink()
    except FileNotFoundError:
        pass
    return template_info()


@router.post("/dxf-export")
async def dxf_export(request: Request, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    payload = await request.json()
    notes: list = []
    # a background's stored drawing (original DXF or the plan's parsed copy), with the caller's own access to it
    load = lambda image_id: _load_image(db, int(image_id), user, "view").data
    try:
        data = build_dxf(payload, load_image=load, notes=notes)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:  # pragma: no cover - defensive
        raise HTTPException(status_code=500, detail=f"DXF export failed: {e}")
    disposition = content_disposition(payload.get("fileName") or "plan_markup", "dxf", "plan_markup")
    return Response(
        content=data,
        media_type="application/dxf",
        # how each background went in (the original drawing, or rebuilt from the plan's copy), for the toast
        headers={"Content-Disposition": disposition, "X-PP-Notes": quote(" | ".join(notes)[:1500]),
                 "Access-Control-Expose-Headers": "X-PP-Notes"},
    )


async def _import(file: UploadFile, what: str) -> Response:
    raw = await file.read()
    if len(raw) > 60 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="DXF too large (60 MB limit).")
    try:
        body = await parse_in_worker(raw, what)
    except DxfTooHeavy as e:
        raise HTTPException(status_code=413, detail=f"That DXF is too heavy to import: {e}")
    except DxfError as e:
        raise HTTPException(status_code=400, detail=f"Could not read that DXF: {e}")
    return Response(body, media_type="application/json")


@router.post("/dxf-import")
async def dxf_import(file: UploadFile = File(...)):
    return await _import(file, "plan")


@router.post("/dxf-terrain")
async def dxf_terrain(file: UploadFile = File(...)):
    """Contours, 3D lines and spot heights of a survey drawing, for the ground of a line profile."""
    return await _import(file, "terrain")
