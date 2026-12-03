"""FastAPI Routes for Sandboxed `yt-dlp` URL Ingest."""

import json
import logging
from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from backend.db import get_current_user
from backend.ingest.ytdlp_service import ingest_url_stream, validate_ingest_url

logger = logging.getLogger("kino.ingest.routes")
router = APIRouter(prefix="/api/ingest", tags=["URL Media Ingest"])


class IngestUrlRequest(BaseModel):
    project_id: str
    url: str = Field(..., min_length=8)
    audio_only: bool = False
    auto_add_to_timeline: bool = True


@router.post("/url")
async def ingest_remote_url(req: IngestUrlRequest, uid: str = Depends(get_current_user)):
    """Downloads a remote HTTP(S) video/audio URL into `projects/{uid}/{project_id}/assets/` via SSE."""
    try:
        validate_ingest_url(req.url)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    async def event_stream():
        try:
            async for evt in ingest_url_stream(
                project_id=req.project_id,
                url=req.url,
                audio_only=req.audio_only,
                uid=uid,
            ):
                yield f"data: {json.dumps(evt)}\n\n"
        except Exception as exc:
            logger.error("URL ingest error: %s", exc)
            yield f"data: {json.dumps({'event': 'ingest_error', 'error': str(exc)})}\n\n"

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )
