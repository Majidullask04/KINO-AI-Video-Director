"""
FastAPI Routes for Local Host CLI & Agent Execution.
Exposes real subprocess execution, system prerequisites checking,
and interactive WebSocket/SSE streaming for autonomous plans.
"""

import os
import json
import shlex
import logging
from typing import Dict, Any, List, Optional

from fastapi import APIRouter, HTTPException, Body, WebSocket, WebSocketDisconnect
from pydantic import BaseModel, Field

from backend.cli.runner import (
    check_system_prerequisites,
    run_command_async,
    stream_command,
    resolve_tool_versions,
    get_available_agents,
    build_agent_args,
    kill_project_process,
    PROJECTS_DIR,
    BIN_DIR,
)
from backend.cli.plans import (
    get_plan_blueprints,
    run_autonomous_plan_stream,
    kill_active_plan_process,
)
from backend.db.firebase import is_local_mode
from backend.paths import get_projects_dir
from backend.projects.manager import ensure_project_workspace

logger = logging.getLogger("kino.cli.routes")
router = APIRouter(prefix="/api/cli", tags=["CLI Bridge"])


class RunCommandRequest(BaseModel):
    command: str = Field(..., example="npx hyperframes check")
    project_id: Optional[str] = None
    timeout: int = Field(default=60)

class AddBlockRequest(BaseModel):
    block_id: str = Field(..., example="kinetic-title")
    project_id: str

class RenderRequest(BaseModel):
    project_id: str
    output_filename: Optional[str] = None

class AgentPlanRequest(BaseModel):
    project_id: str
    agent_id: str = Field(default="claude", example="claude")
    prompt: str = Field(..., example="Add kinetic caption overlays to Beat 2 and tune GSAP transitions")
    timeout: int = Field(default=180)

class AutonomousPlanRequest(BaseModel):
    project_id: str
    plan_id: str = Field(default="full_production", example="full_production")
    agent_id: str = Field(default="claude", example="claude")
    brief: str = Field(default="High-energy product reveal video", example="High-energy product reveal video")
    custom_stages: Optional[List[Dict[str, Any]]] = None


def resolve_cli_cwd(project_id: Optional[str]) -> str:
    """Working directory for shell commands in the CLI terminal.

    Resolves through `ensure_project_workspace` so a persisted active project id
    from an older install (or a legacy flat `projects/<id>/` folder) gets a
    usable workspace instead of failing with `No such file or directory`.
    """
    if not project_id:
        return PROJECTS_DIR
    try:
        return ensure_project_workspace(project_id)
    except Exception as exc:
        logger.warning("Could not ensure workspace for %s: %s", project_id, exc)
        return PROJECTS_DIR


def split_command(command: str) -> List[str]:
    """Parses a terminal line into argv without losing quoted arguments.

    `cmd.split(" ")` broke `--message "hello world"` into three arguments; the
    WebSocket terminal sends the raw line, so parse it exactly like a shell
    would. POSIX semantics are used everywhere except Windows.
    """
    try:
        return shlex.split(command, posix=(os.name != "nt"))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=f"Invalid command syntax: {exc}")


@router.get("/prerequisites")
def get_prerequisites(force: bool = False):
    """Checks host system for Node >= 22, FFmpeg, FFprobe, and HyperFrames.

    Results are cached briefly; pass ?force=1 for an explicit re-scan.
    """
    return check_system_prerequisites(force=force)

@router.get("/agents")
def list_agents():
    """Returns supported terminal coding agent configurations."""
    return {"agents": get_available_agents()}

@router.get("/plans")
def list_plan_blueprints():
    """Returns available autonomous CLI plan blueprints."""
    return {"plans": get_plan_blueprints()}

@router.get("/doctor")
def cli_doctor():
    """Local environment report used by the terminal drawer's status pill.

    Lists resolved binary paths/versions for node, npx, ffmpeg/ffprobe and the
    supported coding agents, plus the writable project root. The desktop shell
    can render actionable install hints when an agent is missing.
    """
    tools = resolve_tool_versions()
    agents = get_available_agents()
    projects_root = get_projects_dir()
    try:
        writable = os.access(projects_root, os.W_OK)
    except Exception:
        writable = False

    available_agent_ids = [a["id"] for a in agents if a.get("available")]

    return {
        "ok": bool(tools.get("ok")),
        "local_mode": is_local_mode(),
        "platform": tools.get("platform"),
        "projects_root": projects_root,
        "projects_writable": writable,
        "bin_dir": BIN_DIR,
        "path": tools.get("path"),
        "tools": tools.get("tools", {}),
        "agents": agents,
        "available_agents": available_agent_ids,
    }


@router.post("/execute")
async def execute_command(req: RunCommandRequest):
    """Executes a host command inside a project directory (non-blocking)."""
    cwd = resolve_cli_cwd(req.project_id)
    args = split_command(req.command)
    if not args:
        raise HTTPException(status_code=400, detail="Empty command")

    res = await run_command_async(args, cwd=cwd, timeout=req.timeout, project_id=req.project_id)
    res["cwd"] = cwd
    res["workspace_updated"] = bool(req.project_id and res.get("exit_code") == 0)
    return res


@router.post("/kill")
def kill_process(project_id: str = Body(..., embed=True)):
    """Kills any active subprocess or plan running for the specified project."""
    plan_killed = kill_active_plan_process(project_id)
    command_killed = kill_project_process(project_id)
    return {"project_id": project_id, "killed": plan_killed or command_killed}


@router.post("/hyperframes/check")
async def hyperframes_check(project_id: str = Body(..., embed=True)):
    """Runs `npx hyperframes check` in the project folder."""
    cwd = resolve_cli_cwd(project_id)
    res = await run_command_async(["npx", "hyperframes", "check"], cwd=cwd, timeout=30)
    return res


@router.post("/hyperframes/render")
async def hyperframes_render(req: RenderRequest):
    """Runs `npx hyperframes render` to export deterministic MP4 video."""
    cwd = resolve_cli_cwd(req.project_id)
    out_name = req.output_filename or f"{req.project_id}.mp4"
    res = await run_command_async(["npx", "hyperframes", "render", "-o", out_name], cwd=cwd, timeout=120)

    mp4_path = os.path.join(cwd, out_name)
    if not os.path.exists(mp4_path):
        alt_path = os.path.join(cwd, "assets", os.path.basename(out_name))
        if os.path.exists(alt_path):
            mp4_path = alt_path

    has_rendered = os.path.exists(mp4_path)

    return {
        **res,
        "rendered_file": out_name,
        "mp4_path": mp4_path if has_rendered else None,
        "video_url": f"/api/projects/{req.project_id}/assets/{os.path.basename(out_name)}" if has_rendered else None,
        "file_exists": has_rendered,
        "workspace_updated": has_rendered,
    }


@router.post("/hyperframes/add")
async def hyperframes_add(req: AddBlockRequest):
    """Runs `npx hyperframes add <block-id>` in the project folder."""
    cwd = resolve_cli_cwd(req.project_id)
    res = await run_command_async(["npx", "hyperframes", "add", req.block_id], cwd=cwd, timeout=45)
    res["workspace_updated"] = bool(res.get("exit_code") == 0)
    return res


@router.post("/agent/plan")
async def run_agent_plan(req: AgentPlanRequest):
    """Executes a single agent directive inside the project workspace."""
    cwd = resolve_cli_cwd(req.project_id)
    try:
        cmd = build_agent_args(req.agent_id, req.prompt)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    res = await run_command_async(cmd, cwd=cwd, timeout=req.timeout, project_id=req.project_id)
    res["cwd"] = cwd
    res["agent_id"] = req.agent_id
    res["workspace_updated"] = bool(res.get("exit_code") == 0)
    return res


# ----------------------------------------------------------------------
# Interactive Terminal WebSocket Bridge (Phase A & C)
# ----------------------------------------------------------------------

@router.websocket("/ws/{project_id}")
async def cli_terminal_websocket(websocket: WebSocket, project_id: str):
    """
    Bi-directional interactive terminal WebSocket:
    Streams command output, plan stage transitions, and self-healing events line by line.
    Supports real-time process cancellation and `workspace_updated` refresh hints.
    """
    await websocket.accept()
    logger.info(f"CLI Terminal WebSocket connected for project: {project_id}")

    try:
        while True:
            raw_msg = await websocket.receive_text()
            try:
                data = json.loads(raw_msg)
            except json.JSONDecodeError:
                await websocket.send_json({"type": "error", "message": "Invalid JSON message"})
                continue

            action = data.get("action")

            if action in ("kill", "cancel"):
                killed = kill_active_plan_process(project_id) or kill_project_process(project_id)
                await websocket.send_json({"type": "cancelled", "killed": killed})

            elif action == "run_command":
                cmd = (data.get("command") or "").strip()
                if not cmd:
                    continue
                try:
                    args = shlex.split(cmd, posix=(os.name != "nt"))
                except ValueError as exc:
                    await websocket.send_json({"type": "error", "message": f"Invalid command syntax: {exc}"})
                    continue
                if not args:
                    continue

                await websocket.send_json({"type": "stdout", "text": f"\n$ {cmd}\n", "raw": f"\n$ {cmd}\n"})
                cwd = resolve_cli_cwd(project_id)
                async for event in stream_command(
                    args, cwd=cwd, timeout=int(data.get("timeout") or 120), project_id=project_id
                ):
                    if event.get("type") == "exit":
                        exit_code = int(event.get("exit_code", -1))
                        await websocket.send_json({"type": "command_complete", "exit_code": exit_code})
                        if exit_code == 0:
                            await websocket.send_json({
                                "type": "workspace_updated",
                                "project_id": project_id,
                                "source": "terminal",
                            })
                    else:
                        await websocket.send_json(event)

            elif action == "run_plan":
                plan_id = data.get("plan_id", "full_production")
                agent_id = data.get("agent_id", "claude")
                brief = data.get("brief", "High-energy product reveal video")
                custom_stages = data.get("custom_stages")

                async for event in run_autonomous_plan_stream(
                    project_id=project_id,
                    plan_id=plan_id,
                    agent_id=agent_id,
                    brief=brief,
                    custom_stages=custom_stages
                ):
                    await websocket.send_json(event)
                    if event.get("type") == "plan_complete":
                        await websocket.send_json({
                            "type": "workspace_updated",
                            "project_id": project_id,
                            "source": "plan",
                        })

            else:
                await websocket.send_json({
                    "type": "error",
                    "message": f"Unsupported action: {action}",
                })

    except WebSocketDisconnect:
        logger.info(f"WebSocket client disconnected for {project_id}")
        kill_active_plan_process(project_id)
        kill_project_process(project_id)
    except Exception as e:
        logger.error(f"WebSocket error: {e}")
        try:
            await websocket.send_json({"type": "error", "message": str(e)})
        except Exception:
            pass
