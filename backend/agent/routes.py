"""FastAPI Route for the Unified AI Director Brain (`POST /api/agent/execute`)."""

import json
import logging
from typing import Optional
from fastapi import APIRouter, Depends
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from backend.db import get_current_user
from backend.agent.director import execute_agent_stream

logger = logging.getLogger("kino.agent.routes")
router = APIRouter(prefix="/api/agent", tags=["AI Director Brain"])


class AgentExecuteRequest(BaseModel):
    project_id: str
    prompt: str = Field(..., min_length=1)
    selected_clip_id: Optional[str] = None
    engine: str = Field(default="gemini")


@router.post("/execute")
async def execute_agent(req: AgentExecuteRequest, uid: str = Depends(get_current_user)):
    """Streams the 4-step PERCEIVE -> PLAN -> ACT -> VERIFY & PERSIST loop via SSE."""

    async def event_stream():
        try:
            async for evt in execute_agent_stream(
                project_id=req.project_id,
                prompt=req.prompt,
                selected_clip_id=req.selected_clip_id,
                engine=req.engine,
                uid=uid,
            ):
                yield f"data: {json.dumps(evt)}\n\n"
        except Exception as e:
            logger.error(f"Agent execute error: {e}")
            yield f"data: {json.dumps({'event': 'pipeline_error', 'error': str(e)})}\n\n"

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )
