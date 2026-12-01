"""
FastAPI Routes for Sandboxed `ffmpeg-skill` Execution & Contract Discovery.
Exposes:
- GET  /api/skills/ffmpeg/doctor          -> System + 42-tool capability check
- GET  /api/skills/ffmpeg/tools           -> Contract-backed tool schemas + SKILL.md rules
- POST /api/skills/ffmpeg/run             -> Single validated tool execution
- POST /api/skills/ffmpeg/run-pipeline    -> SSE-streamed Probe -> Edit -> Check -> Verify loop
"""

import json
import logging
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from backend.skills.worker import (
    get_doctor_status,
    get_skill_prompt_context,
    run_single_tool,
    run_agentic_pipeline,
    cancel_skill_job,
    transcribe_asset,
    run_transcript_cuts_pipeline,
    generate_visual_look,
)

logger = logging.getLogger("kino.skills.routes")
router = APIRouter(prefix="/api/skills/ffmpeg", tags=["FFmpeg Agentic Skills"])


class SingleToolRequest(BaseModel):
    project_id: str
    tool: str = Field(..., example="probe")
    args: Dict[str, Any] = Field(default_factory=dict)
    timeout: int = Field(default=300)


class PipelineStep(BaseModel):
    tool: str
    args: Dict[str, Any] = Field(default_factory=dict)


class PipelineRequest(BaseModel):
    project_id: str
    source_asset: Optional[str] = None
    verify_platform: Optional[str] = None
    steps: List[PipelineStep] = Field(..., min_length=1)


class TranscribeRequest(BaseModel):
    project_id: str
    asset_filename: str
    language: Optional[str] = None
    force: bool = False


class KeepRange(BaseModel):
    start: float
    end: float


class TranscriptCutsRequest(BaseModel):
    project_id: str
    source_asset: str
    keep_ranges: Optional[List[KeepRange]] = None
    delete_segment_ids: Optional[List[str]] = None


class LookRequest(BaseModel):
    project_id: str
    asset_filename: str
    tiles: str = "3x2"
    safe: Optional[str] = None


@router.get("/doctor")
def ffmpeg_skill_doctor(force: bool = False):
    """Runs `ffmpeg-skill` doctor check (python3, ffmpeg, ffprobe, filters, GPU encoders, Whisper)."""
    return get_doctor_status(force=force)


@router.get("/tools")
def ffmpeg_skill_tools(full: bool = False):
    """Returns SKILL.md rules and machine-readable tool schemas from `_contract.py`."""
    return get_skill_prompt_context(include_all_tools=full)


@router.post("/run")
def run_ffmpeg_tool(req: SingleToolRequest):
    """Executes a single contract-validated `ffmpeg-skill` tool inside the project sandbox."""
    try:
        return run_single_tool(
            project_id=req.project_id,
            tool_name=req.tool,
            args=req.args,
            timeout=req.timeout,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except FileNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except Exception as e:
        logger.error(f"Error executing skill tool '{req.tool}': {e}")
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/run-pipeline")
async def run_ffmpeg_pipeline(req: PipelineRequest):
    """
    Streams an SSE `Probe -> Edit -> Check -> Verify` execution pipeline
    inside the project's sandboxed workspace.
    """
    steps_dicts = [{"tool": s.tool, "args": s.args} for s in req.steps]

    async def event_stream():
        try:
            async for evt in run_agentic_pipeline(
                project_id=req.project_id,
                steps=steps_dicts,
                source_asset=req.source_asset,
                verify_platform=req.verify_platform,
            ):
                yield f"data: {json.dumps(evt)}\n\n"
        except Exception as e:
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


@router.post("/look")
def generate_look_sheet(req: LookRequest):
    """Generates a contact sheet PNG (`look.py`) for visual verification in the Studio UI."""
    try:
        return generate_visual_look(
            project_id=req.project_id,
            asset_filename=req.asset_filename,
            tiles=req.tiles,
            safe=req.safe,
        )
    except FileNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        logger.error(f"Visual look error: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/cancel/{job_id}")
def cancel_ffmpeg_job(job_id: str):
    """Terminates an active skill pipeline subprocess and cleans up temp files."""
    return cancel_skill_job(job_id)


@router.post("/transcribe")
def transcribe_project_asset(req: TranscribeRequest):
    """Transcribes an asset into timestamped segments cached at `<stem>.transcript.json`."""
    try:
        return transcribe_asset(
            project_id=req.project_id,
            asset_filename=req.asset_filename,
            language=req.language,
            force=req.force,
        )
    except FileNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        logger.error(f"Transcription error: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/apply-transcript-cuts")
async def apply_transcript_cuts(req: TranscriptCutsRequest):
    """Applies text-based keep/delete transcript cuts via `Probe -> cut.py -> Verify` SSE stream."""
    keep_dicts = [{"start": r.start, "end": r.end} for r in (req.keep_ranges or [])]

    async def event_stream():
        try:
            async for evt in run_transcript_cuts_pipeline(
                project_id=req.project_id,
                source_asset=req.source_asset,
                keep_ranges=keep_dicts or None,
                delete_segment_ids=req.delete_segment_ids,
            ):
                yield f"data: {json.dumps(evt)}\n\n"
        except Exception as e:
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


@router.post("/look")
def generate_look_sheet(req: LookRequest):
    """Generates a contact sheet PNG (`look.py`) for visual verification in the Studio UI."""
    try:
        return generate_visual_look(
            project_id=req.project_id,
            asset_filename=req.asset_filename,
            tiles=req.tiles,
            safe=req.safe,
        )
    except FileNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        logger.error(f"Visual look error: {e}")
        raise HTTPException(status_code=500, detail=str(e))
