"""
Sandboxed Local FFmpeg Skill Worker.
Wraps `backend/skills/ffmpeg-skill` scripts and `_contract.py` for KINO:
- Loads machine-readable tool schemas from `_contract.py`
- Runs `doctor --json` environment diagnostics
- Enforces strict project workspace path sandboxing (no `..` escape, no raw shell)
- Executes deterministic `Probe -> Edit -> Check -> Verify` pipelines with SSE streaming
- Syncs verified outputs back to `projects/<id>/assets/manifest.json`
"""

import os
import sys
import json
import time
import uuid
import asyncio
import logging
import threading
import subprocess
from pathlib import Path
from typing import Any, AsyncGenerator, Dict, List, Optional, Tuple

from backend.cli.runner import get_augmented_env, get_media_ai_capabilities
from backend.projects.manager import get_project_dir, generate_project_manifest, probe_media_file
from backend.db import (
    upsert_asset,
    get_asset_by_filename,
    update_asset_transcript,
    create_job_row,
    update_job_row,
)

logger = logging.getLogger("kino.skills.worker")

FFMPEG_SKILL_DIR = Path(__file__).resolve().parent / "ffmpeg-skill"
SCRIPTS_DIR = FFMPEG_SKILL_DIR / "scripts"
SKILL_MD_PATH = FFMPEG_SKILL_DIR / "SKILL.md"

_SPECS_CACHE: Dict[str, Dict[str, Any]] = {}
_SPECS_LOCK = threading.Lock()
_DOCTOR_CACHE: Optional[Dict[str, Any]] = None
_DOCTOR_CACHE_AT = 0.0
DOCTOR_TTL_SECONDS = 60.0

_ACTIVE_JOBS: Dict[str, Dict[str, Any]] = {}
_JOBS_LOCK = threading.Lock()

# Core tools exposed by default in LLM tool schemas to keep context compact & accurate
KINO_CORE_SKILL_TOOLS = [
    "probe",
    "look",
    "scenes",
    "cropdetect",
    "cut",
    "silence",
    "join",
    "broll",
    "fit",
    "crop",
    "overlay",
    "graphics",
    "color",
    "stabilize",
    "speedramp",
    "audio",
    "loudness",
    "caption",
    "sync",
    "export",
    "check",
    "verify",
]


def _load_contract_module():
    """Imports `_contract` and `_common` from embedded ffmpeg-skill/scripts."""
    scripts_str = str(SCRIPTS_DIR)
    if scripts_str not in sys.path:
        sys.path.insert(0, scripts_str)
    import _contract  # type: ignore
    import _common  # type: ignore
    return _contract, _common


def get_contract_specs() -> Dict[str, Dict[str, Any]]:
    """Returns all 42 ToolSpecs from `_contract.py`, cached once per process."""
    global _SPECS_CACHE
    if not _SPECS_CACHE:
        with _SPECS_LOCK:
            if not _SPECS_CACHE:
                _contract, _ = _load_contract_module()
                built = _contract.build(detect=False)
                _SPECS_CACHE = {spec["name"]: spec for spec in built.get("tools", [])}
    return _SPECS_CACHE


def get_doctor_status(force: bool = False) -> Dict[str, Any]:
    """Runs `scripts/_contract.py doctor --json` and caches briefly."""
    global _DOCTOR_CACHE, _DOCTOR_CACHE_AT
    now = time.monotonic()
    if not force and _DOCTOR_CACHE is not None and (now - _DOCTOR_CACHE_AT) < DOCTOR_TTL_SECONDS:
        return dict(_DOCTOR_CACHE)

    contract_script = SCRIPTS_DIR / "_contract.py"
    if not contract_script.is_file():
        return {"ok": False, "error": "ffmpeg-skill/_contract.py not found", "tools": {}}

    try:
        res = subprocess.run(
            [sys.executable, str(contract_script), "doctor", "--json"],
            env=get_augmented_env(),
            capture_output=True,
            text=True,
            timeout=20,
        )
        data = json.loads(res.stdout) if res.stdout.strip() else {}
        if not data:
            data = {"ok": False, "error": res.stderr.strip() or "Empty doctor output", "tools": {}}
        caps = get_media_ai_capabilities()
        data.update({
            "yt_dlp_available": caps["yt_dlp_available"],
            "yt_dlp_version": caps["yt_dlp_version"],
            "whisper_available": caps["whisper_available"],
            "whisper_device": caps["whisper_device"],
            "whisper_model": caps["whisper_model"],
        })
        _DOCTOR_CACHE = dict(data)
        _DOCTOR_CACHE_AT = now
        return data
    except Exception as e:
        logger.warning(f"ffmpeg-skill doctor failed: {e}")
        return {"ok": False, "error": str(e), "tools": {}}


def get_skill_prompt_context(include_all_tools: bool = False) -> Dict[str, Any]:
    """Returns SKILL.md rules and compact JSON tool schemas for the AI Director."""
    specs = get_contract_specs()
    skill_md = ""
    if SKILL_MD_PATH.is_file():
        skill_md = SKILL_MD_PATH.read_text(encoding="utf-8")

    selected = list(specs.keys()) if include_all_tools else [t for t in KINO_CORE_SKILL_TOOLS if t in specs]
    tool_schemas = []
    for name in selected:
        spec = specs[name]
        if "alias_of" in spec and not include_all_tools:
            continue
        props = spec.get("input_schema", {}).get("properties", {})
        compact_props = {
            k: {
                "type": v.get("type", "string"),
                "description": (v.get("description") or "")[:140],
                **({"enum": v["enum"]} if "enum" in v else {}),
            }
            for k, v in props.items()
            if k not in ("json", "json_brief", "quiet", "verbose", "timeout", "hw")
        }
        tool_schemas.append({
            "name": name,
            "role": spec.get("role", "execution"),
            "description": spec.get("summary") or spec.get("description") or "",
            "positional": spec.get("mcp", {}).get("positional", ["input"]),
            "parameters": compact_props,
        })

    return {
        "skill_name": "ffmpeg-skill",
        "skill_rules": skill_md[:6000],
        "tools": tool_schemas,
    }


def _strip_api_asset_prefix(project_id: str, raw_path: str) -> str:
    """Normalizes `/api/projects/<id>/assets/<name>` or `assets/<name>` to relative filename."""
    s = str(raw_path).strip()
    prefixes = [
        f"/api/projects/{project_id}/assets/",
        f"api/projects/{project_id}/assets/",
        "assets/",
    ]
    for p in prefixes:
        if p in s:
            s = s.split(p, 1)[1]
            break
    # Strip query string if any (e.g. ?t=123)
    if "?" in s:
        s = s.split("?", 1)[0]
    return s


def resolve_sandboxed_path(project_id: str, rel_or_name: str, must_exist: bool = False, uid: str = "default") -> Path:
    """
    Resolves a media path strictly inside `projects/<uid>/<project_id>/`.
    Prevents directory traversal or access outside the project workspace.
    """
    proj_dir = Path(get_project_dir(project_id, uid=uid)).resolve()
    assets_dir = (proj_dir / "assets").resolve()
    assets_dir.mkdir(parents=True, exist_ok=True)

    cleaned = _strip_api_asset_prefix(project_id, rel_or_name)
    if not cleaned or cleaned.startswith("/") or ".." in Path(cleaned).parts:
        raise ValueError(f"Invalid or unsafe workspace path: '{rel_or_name}'")

    candidate = (assets_dir / cleaned).resolve()
    if not candidate.is_relative_to(proj_dir):
        raise ValueError(f"Path '{rel_or_name}' escapes project sandbox")

    if must_exist and not candidate.exists():
        alt = (proj_dir / cleaned).resolve()
        if alt.is_relative_to(proj_dir) and alt.exists():
            return alt
        raise FileNotFoundError(f"Asset not found in project workspace: '{cleaned}'")

    return candidate


def _is_path_param(key: str) -> bool:
    return key in {
        "input", "inputs", "output", "video", "image", "audio", "music",
        "srt", "cues", "words", "brand", "insert", "bg", "mask", "lut",
    }


def _default_output_path(input_path: Optional[Path], tool_name: str, assets_dir: Path) -> Path:
    ext = input_path.suffix if (input_path and input_path.suffix) else ".mp4"
    if tool_name in ("audio", "loudness") and ext.lower() in (".mp3", ".wav", ".m4a", ".aac"):
        pass
    elif tool_name == "look":
        ext = ".jpg"
    elif tool_name == "report":
        ext = ".html"
    elif ext.lower() not in (".mp4", ".mov", ".webm", ".mkv", ".wav", ".mp3", ".m4a", ".png", ".jpg", ".gif"):
        ext = ".mp4"
    short_id = uuid.uuid4().hex[:8]
    return assets_dir / f"out_{tool_name}_{short_id}{ext}"


def build_tool_argv(
    project_id: str,
    tool_name: str,
    raw_args: Dict[str, Any],
    uid: str = "default",
) -> Tuple[List[str], Optional[Path]]:
    """
    Validates `tool_name` against `_contract.py` and builds a safe CLI argv list.
    Returns `(argv, expected_output_path)`.
    """
    specs = get_contract_specs()
    if tool_name not in specs:
        raise ValueError(f"Unknown ffmpeg-skill tool: '{tool_name}'")

    _contract, _common = _load_contract_module()
    spec = specs[tool_name]
    exceptions = spec.get("mcp", {}).get("argument_exceptions", {})
    positional_keys = list(spec.get("mcp", {}).get("positional", ["input"]))
    props = spec.get("input_schema", {}).get("properties", {})
    role = spec.get("role", "execution")

    proj_dir = Path(get_project_dir(project_id, uid=uid)).resolve()
    assets_dir = (proj_dir / "assets").resolve()
    assets_dir.mkdir(parents=True, exist_ok=True)

    args = dict(raw_args or {})
    positionals: List[str] = []
    first_input_path: Optional[Path] = None

    for key in positional_keys:
        val = args.pop(key, None)
        if val is None:
            continue
        vals = val if isinstance(val, list) else [val]
        for v in vals:
            p = resolve_sandboxed_path(project_id, str(v), must_exist=True, uid=uid)
            if first_input_path is None:
                first_input_path = p
            positionals.append(str(p))

    # Determine expected output path for writing tools
    expected_output: Optional[Path] = None
    if "output" in args and args["output"]:
        expected_output = resolve_sandboxed_path(project_id, str(args["output"]), must_exist=False, uid=uid)
        args["output"] = str(expected_output)
    elif role in ("execution", "analysis_and_execution") and "output" in props and not args.get("dry_run"):
        # Tools like silence/loudness/fit/cut/caption/audio/export accept -o / --output
        # Only auto-generate output if not running a pure analysis flag like --measure or --list
        if not args.get("measure") and not args.get("list"):
            expected_output = _default_output_path(first_input_path, tool_name, assets_dir)
            args["output"] = str(expected_output)

    options: List[str] = []
    for key, val in args.items():
        if val is None or val is False:
            continue
        if key not in props and key not in exceptions:
            logger.warning(f"Ignoring unknown argument '{key}' for tool '{tool_name}'")
            continue

        # Sandbox any path-like option values
        if _is_path_param(key):
            must_exist = key != "output"
            if isinstance(val, list):
                val = [str(resolve_sandboxed_path(project_id, str(v), must_exist=must_exist, uid=uid)) for v in val]
            else:
                val = str(resolve_sandboxed_path(project_id, str(val), must_exist=must_exist, uid=uid))

        flag = exceptions.get(key, "--" + key.replace("_", "-"))
        if val is True:
            options.append(flag)
            continue

        cli = props.get(key, {}).get("cli")
        longs = [f for f in cli if f.startswith("--")] if isinstance(cli, list) else []
        long_flag = flag if flag.startswith("--") or not longs else longs[0]
        for v in (val if isinstance(val, list) else [val]):
            if str(v).startswith("-"):
                options.extend(_common.option_args(long_flag, v))
            else:
                options.extend([flag, str(v)])

    if tool_name not in _contract.MCP_JSON_EXEMPT and "--json" not in options:
        options.append("--json")

    if any(p.startswith("-") for p in positionals):
        argv = options + ["--"] + positionals
    else:
        argv = positionals + options

    return argv, expected_output


def _parse_json_stdout(stdout: str) -> Optional[Dict[str, Any]]:
    text = (stdout or "").strip()
    if not text:
        return None
    try:
        parsed = json.loads(text)
        return parsed if isinstance(parsed, dict) else {"result": parsed}
    except Exception:
        # Some tools emit progress lines before final JSON object
        idx = text.rfind("\n{")
        if idx != -1:
            try:
                parsed = json.loads(text[idx + 1:])
                if isinstance(parsed, dict):
                    return parsed
            except Exception:
                pass
    return None


def cancel_skill_job(job_id: str) -> Dict[str, Any]:
    """Terminates an active skill pipeline subprocess (SIGTERM -> 3s -> SIGKILL)."""
    with _JOBS_LOCK:
        entry = _ACTIVE_JOBS.get(job_id)
        if not entry:
            return {"job_id": job_id, "cancelled": False, "reason": "Job not found or already finished"}
        entry["cancelled"] = True
        proc: Optional[subprocess.Popen] = entry.get("proc")

    if proc and proc.poll() is None:
        try:
            proc.terminate()
            try:
                proc.wait(timeout=3.0)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=2.0)
        except Exception as e:
            logger.warning(f"Error terminating job {job_id}: {e}")

    return {"job_id": job_id, "cancelled": True}


def _is_job_cancelled(job_id: Optional[str]) -> bool:
    if not job_id:
        return False
    with _JOBS_LOCK:
        entry = _ACTIVE_JOBS.get(job_id)
        return bool(entry and entry.get("cancelled"))


def _cleanup_temp_files(paths: List[Path], keep_path: Optional[Path] = None) -> None:
    """Removes intermediate temp files inside project assets/ without touching kept/source files."""
    for p in paths:
        try:
            if keep_path and p.resolve() == keep_path.resolve():
                continue
            if p.exists() and p.is_file():
                p.unlink()
                logger.info(f"[ffmpeg-skill] Cleaned intermediate file: {p.name}")
        except Exception as e:
            logger.warning(f"Could not clean temp file {p}: {e}")


def run_single_tool(
    project_id: str,
    tool_name: str,
    args: Dict[str, Any],
    timeout: int = 300,
    job_id: Optional[str] = None,
    uid: str = "default",
) -> Dict[str, Any]:
    """Executes a single validated `ffmpeg-skill` script synchronously inside the project sandbox."""
    script_path = SCRIPTS_DIR / f"{tool_name}.py"
    if not script_path.is_file():
        raise ValueError(f"Script not found for tool '{tool_name}'")

    argv, expected_output = build_tool_argv(project_id, tool_name, args, uid=uid)
    proj_dir = Path(get_project_dir(project_id, uid=uid)).resolve()
    assets_dir = (proj_dir / "assets").resolve()

    cmd = [sys.executable, str(script_path), *argv]
    logger.info(f"[ffmpeg-skill] Running: {tool_name}.py {' '.join(argv[:6])}")

    proc = subprocess.Popen(
        cmd,
        cwd=str(assets_dir),
        env=get_augmented_env(),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )

    if job_id:
        with _JOBS_LOCK:
            if job_id in _ACTIVE_JOBS:
                if _ACTIVE_JOBS[job_id]["cancelled"]:
                    proc.terminate()
                _ACTIVE_JOBS[job_id]["proc"] = proc

    try:
        stdout, stderr = proc.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        proc.kill()
        stdout, stderr = proc.communicate()
        return {
            "tool": tool_name,
            "success": False,
            "exit_code": -1,
            "data": None,
            "stdout": (stdout or "")[-2000:],
            "stderr": f"Tool timed out after {timeout}s",
            "output_file": None,
            "output_path": None,
            "cancelled": False,
        }
    finally:
        if job_id:
            with _JOBS_LOCK:
                if job_id in _ACTIVE_JOBS:
                    _ACTIVE_JOBS[job_id]["proc"] = None

    cancelled = _is_job_cancelled(job_id)
    structured = _parse_json_stdout(stdout)
    success = (proc.returncode == 0) and not cancelled
    if structured and structured.get("status") == "error":
        success = False

    # Resolve actual output file path if reported by the tool
    actual_output = expected_output
    if structured:
        wrote_obj = structured.get("wrote")
        out_field = structured.get("output") or (wrote_obj.get("file") if isinstance(wrote_obj, dict) else None)
        if isinstance(out_field, str) and out_field:
            p = Path(out_field)
            if p.is_absolute() and p.is_relative_to(proj_dir) and p.exists():
                actual_output = p

    return {
        "tool": tool_name,
        "success": success,
        "exit_code": proc.returncode,
        "data": structured,
        "stdout": (stdout or "")[-2000:],
        "stderr": (stderr or "")[-2000:],
        "output_file": actual_output.name if (actual_output and actual_output.exists()) else None,
        "output_path": str(actual_output) if (actual_output and actual_output.exists()) else None,
        "cancelled": cancelled,
    }


async def run_agentic_pipeline(
    project_id: str,
    steps: List[Dict[str, Any]],
    source_asset: Optional[str] = None,
    verify_platform: Optional[str] = None,
    uid: str = "default",
) -> AsyncGenerator[Dict[str, Any], None]:
    """
    Enforces the 4-stage `Probe -> Edit -> Check -> Verify` pipeline:
    1. Probe input asset(s) first (unless first step is already `probe`)
    2. Execute each typed `ffmpeg-skill` tool step inside the project sandbox
    3. Check & Verify final output with `probe.py` (and `check.py` if platform given)
    4. Clean intermediate `$prev` temp files, refresh `assets/manifest.json`, and emit verified telemetry
    """
    job_id = f"job-{uuid.uuid4().hex[:10]}"
    with _JOBS_LOCK:
        _ACTIVE_JOBS[job_id] = {"proc": None, "cancelled": False}

    try:
        create_job_row(uid, job_id, project_id, steps)
    except Exception as e:
        logger.warning(f"Could not create job row: {e}")

    current_asset = source_asset
    last_output_file: Optional[str] = None
    last_output_path: Optional[Path] = None
    intermediate_paths: List[Path] = []
    visual_tools_used = any(
        s.get("tool") in {"fit", "crop", "cut", "join", "overlay", "color", "caption"}
        for s in steps
    )

    yield {
        "event": "pipeline_started",
        "job_id": job_id,
        "message": f"Started job {job_id}",
    }

    try:
        # Stage 1: Probe source asset before planning/editing
        if current_asset and (not steps or steps[0].get("tool") != "probe"):
            if _is_job_cancelled(job_id):
                yield {"event": "pipeline_cancelled", "job_id": job_id, "message": "Job cancelled by user"}
                return

            yield {
                "event": "step_start",
                "phase": "probe",
                "tool": "probe",
                "job_id": job_id,
                "message": f"Probing source asset '{current_asset}'...",
            }
            try:
                probe_res = await asyncio.to_thread(
                    run_single_tool, project_id, "probe", {"inputs": [current_asset]}, 120, job_id, uid
                )
                if probe_res.get("cancelled") or _is_job_cancelled(job_id):
                    yield {"event": "pipeline_cancelled", "job_id": job_id, "message": "Job cancelled during probe"}
                    return
                yield {
                    "event": "step_complete",
                    "phase": "probe",
                    "tool": "probe",
                    "success": probe_res["success"],
                    "data": probe_res["data"],
                    "message": f"Probed '{current_asset}' successfully" if probe_res["success"] else "Probe failed",
                }
                if not probe_res["success"]:
                    yield {"event": "pipeline_error", "job_id": job_id, "error": probe_res["stderr"] or "Source probe failed"}
                    return
            except Exception as e:
                yield {"event": "pipeline_error", "job_id": job_id, "error": f"Probe error: {e}"}
                return

        # Stage 2: Execute Edit steps sequentially, chaining outputs
        for idx, step in enumerate(steps):
            if _is_job_cancelled(job_id):
                _cleanup_temp_files(intermediate_paths)
                yield {"event": "pipeline_cancelled", "job_id": job_id, "message": "Job cancelled by user"}
                return

            tool_name = step.get("tool", "")
            step_args = dict(step.get("args") or {})

            specs = get_contract_specs()
            pos_keys = specs.get(tool_name, {}).get("mcp", {}).get("positional", ["input"])
            primary_key = pos_keys[0] if pos_keys else "input"

            if step_args.get(primary_key) == "$prev" or (primary_key not in step_args and current_asset):
                if primary_key == "inputs":
                    step_args[primary_key] = [current_asset]
                elif current_asset:
                    step_args[primary_key] = current_asset

            yield {
                "event": "step_start",
                "phase": "edit",
                "step_index": idx + 1,
                "tool": tool_name,
                "job_id": job_id,
                "args": step_args,
                "message": f"Running {tool_name}.py on '{current_asset or 'workspace'}'...",
            }

            try:
                res = await asyncio.to_thread(run_single_tool, project_id, tool_name, step_args, 300, job_id, uid)
                if res.get("output_path"):
                    out_p = Path(res["output_path"])
                    intermediate_paths.append(out_p)

                if res.get("cancelled") or _is_job_cancelled(job_id):
                    _cleanup_temp_files(intermediate_paths)
                    yield {"event": "pipeline_cancelled", "job_id": job_id, "message": f"Cancelled during {tool_name}.py"}
                    return

                if not res["success"]:
                    _cleanup_temp_files(intermediate_paths)
                    err_msg = (
                        (res["data"] or {}).get("error", {}).get("message")
                        if isinstance((res["data"] or {}).get("error"), dict)
                        else res["stderr"] or f"{tool_name} exited with code {res['exit_code']}"
                    )
                    yield {
                        "event": "step_error",
                        "phase": "edit",
                        "tool": tool_name,
                        "error": err_msg,
                        "data": res["data"],
                    }
                    yield {"event": "pipeline_error", "job_id": job_id, "error": err_msg}
                    return

                if res["output_file"]:
                    current_asset = res["output_file"]
                    last_output_file = res["output_file"]
                    last_output_path = Path(res["output_path"]) if res.get("output_path") else None

                yield {
                    "event": "step_complete",
                    "phase": "edit",
                    "step_index": idx + 1,
                    "tool": tool_name,
                    "success": True,
                    "output_file": res["output_file"],
                    "data": res["data"],
                    "message": f"Completed {tool_name}.py" + (f" -> {res['output_file']}" if res["output_file"] else ""),
                }
            except Exception as e:
                _cleanup_temp_files(intermediate_paths)
                yield {"event": "step_error", "phase": "edit", "tool": tool_name, "error": str(e)}
                yield {"event": "pipeline_error", "job_id": job_id, "error": str(e)}
                return

        # Stage 3: Check & Verify final output
        verified_telemetry: Optional[Dict[str, Any]] = None
        if last_output_file:
            if verify_platform:
                yield {
                    "event": "step_start",
                    "phase": "check",
                    "tool": "check",
                    "job_id": job_id,
                    "message": f"Checking '{last_output_file}' against '{verify_platform}' spec...",
                }
                try:
                    chk = await asyncio.to_thread(
                        run_single_tool,
                        project_id,
                        "check",
                        {"input": last_output_file, "platform": verify_platform},
                        120,
                        job_id,
                        uid,
                    )
                    yield {
                        "event": "step_complete",
                        "phase": "check",
                        "tool": "check",
                        "success": chk["success"],
                        "data": chk["data"],
                        "message": f"Platform check ({verify_platform}) completed",
                    }
                except Exception as e:
                    logger.warning(f"Platform check warning: {e}")

            yield {
                "event": "step_start",
                "phase": "verify",
                "tool": "probe",
                "job_id": job_id,
                "message": f"Verifying output '{last_output_file}'...",
            }
            try:
                v_res = await asyncio.to_thread(
                    run_single_tool, project_id, "probe", {"inputs": [last_output_file]}, 120, job_id, uid
                )
                proj_dir = Path(get_project_dir(project_id, uid=uid)).resolve()
                out_path = proj_dir / "assets" / last_output_file
                ff_meta = probe_media_file(str(out_path))
                verified_telemetry = {
                    **ff_meta,
                    "filename": last_output_file,
                    "url": f"/api/projects/{project_id}/assets/{last_output_file}",
                    "video_url": f"/api/projects/{project_id}/assets/{last_output_file}",
                    "probe": v_res["data"],
                }
                yield {
                    "event": "step_complete",
                    "phase": "verify",
                    "tool": "probe",
                    "success": v_res["success"],
                    "data": verified_telemetry,
                    "message": (
                        f"Verified {last_output_file}: "
                        f"{ff_meta.get('duration', 0):.2f}s, "
                        f"{ff_meta.get('width', 0)}x{ff_meta.get('height', 0)}"
                    ),
                }
            except Exception as e:
                _cleanup_temp_files(intermediate_paths)
                yield {"event": "pipeline_error", "job_id": job_id, "error": f"Verification failed: {e}"}
                return

        # Clean intermediate $prev files, keeping only the final verified output
        _cleanup_temp_files(intermediate_paths, keep_path=last_output_path)

        # Auto-generate 3x2 contact sheet via look.py after visual edits
        contact_sheet_url: Optional[str] = None
        if last_output_file and visual_tools_used and (verified_telemetry or {}).get("has_video", True):
            try:
                look_res = await asyncio.to_thread(
                    generate_visual_look,
                    project_id,
                    last_output_file,
                    "3x2",
                    verify_platform if verify_platform in ("reels", "tiktok", "youtube") else None,
                    f"{Path(last_output_file).stem}_verify.png",
                    uid,
                )
                contact_sheet_url = look_res.get("sheet_url")
                yield {
                    "event": "step_complete",
                    "phase": "verify",
                    "tool": "look",
                    "success": True,
                    "data": {"contact_sheet_url": contact_sheet_url},
                    "message": f"Generated 3x2 visual verification sheet: {look_res.get('sheet_file')}",
                }
            except Exception as e:
                logger.warning(f"Auto look.py verify warning: {e}")

        # Persist derived output asset to SQLite
        derived_asset_id: Optional[str] = None
        if last_output_file and verified_telemetry:
            try:
                parent_row = get_asset_by_filename(uid, project_id, source_asset) if source_asset else None
                derived_asset_id = f"asset_{uuid.uuid4().hex[:10]}"
                saved_asset = upsert_asset(
                    uid=uid,
                    asset_id=derived_asset_id,
                    project_id=project_id,
                    filename=last_output_file,
                    original_name=last_output_file,
                    media_type="video" if verified_telemetry.get("has_video") else "audio",
                    duration=float(verified_telemetry.get("duration") or 0.0),
                    width=int(verified_telemetry.get("width") or 0),
                    height=int(verified_telemetry.get("height") or 0),
                    fps=float(verified_telemetry.get("fps") or 30.0),
                    probe_data=verified_telemetry.get("probe"),
                    is_derived=True,
                    parent_asset_id=parent_row["id"] if parent_row else None,
                    contact_sheet_url=contact_sheet_url,
                )
                verified_telemetry["id"] = saved_asset.get("id", derived_asset_id)
                verified_telemetry["is_derived"] = True
            except Exception as e:
                logger.warning(f"Could not persist derived asset to Firestore: {e}")

        try:
            update_job_row(
                uid=uid,
                job_id=job_id,
                project_id=project_id,
                status="completed",
                output_asset_id=derived_asset_id,
                contact_sheet_url=contact_sheet_url,
            )
        except Exception:
            pass

        # Stage 4: Refresh project manifest on disk
        try:
            await asyncio.to_thread(generate_project_manifest, project_id, False, uid)
        except Exception as e:
            logger.warning(f"Manifest refresh warning: {e}")

        yield {
            "event": "pipeline_complete",
            "job_id": job_id,
            "success": True,
            "output_file": last_output_file,
            "output_asset": verified_telemetry,
            "contact_sheet_url": contact_sheet_url,
            "message": f"Pipeline complete: {last_output_file or 'analysis finished'}",
        }
    finally:
        with _JOBS_LOCK:
            _ACTIVE_JOBS.pop(job_id, None)


# ----------------------------------------------------------------------
# Milestone 2: Transcript-First Editing (Transcribe + Text-to-Cut)
# ----------------------------------------------------------------------

def _fmt_srt_ts(seconds: float) -> str:
    ms_total = max(0, int(round(seconds * 1000)))
    hrs, rem = divmod(ms_total, 3_600_000)
    mins, rem = divmod(rem, 60_000)
    secs, ms = divmod(rem, 1000)
    return f"{hrs:02d}:{mins:02d}:{secs:02d},{ms:03d}"


def _write_srt_sidecar(srt_path: Path, segments: List[Dict[str, Any]]) -> None:
    lines: List[str] = []
    for idx, seg in enumerate(segments, start=1):
        st = _fmt_srt_ts(float(seg.get("start") or 0.0))
        en = _fmt_srt_ts(float(seg.get("end") or 0.0))
        txt = str(seg.get("text") or "").strip()
        if txt:
            lines.append(f"{idx}\n{st} --> {en}\n{txt}\n")
    srt_path.write_text("\n".join(lines), encoding="utf-8")


def transcribe_asset(
    project_id: str,
    asset_filename: str,
    language: Optional[str] = None,
    force: bool = False,
    uid: str = "default",
) -> Dict[str, Any]:
    """
    Generates timestamped transcript segments + word timings using `ffmpeg-skill`'s
    local ASR bridge (`_common/asr.py`), caching the result as `<stem>.transcript.json`.
    """
    input_path = resolve_sandboxed_path(project_id, asset_filename, must_exist=True, uid=uid)
    sidecar_path = input_path.parent / f"{input_path.stem}.transcript.json"

    if not force:
        db_asset = get_asset_by_filename(uid, project_id, input_path.name)
        if db_asset and db_asset.get("transcript"):
            return {**db_asset["transcript"], "cached": True, "transcript_file": sidecar_path.name}
        if sidecar_path.is_file():
            try:
                cached = json.loads(sidecar_path.read_text(encoding="utf-8"))
                update_asset_transcript(uid, project_id, input_path.name, cached)
                return {**cached, "cached": True, "transcript_file": sidecar_path.name}
            except Exception:
                pass

    # Run _common.asr or openai-whisper in an isolated subprocess with FFmpeg 9.1+ on PATH
    runner_code = """
import json, sys, tempfile, os
sys.path.insert(0, sys.argv[1])
video = sys.argv[2]
lang = sys.argv[3] if sys.argv[3] else None

def run_openai_whisper():
    import whisper, torch
    device = "mps" if (getattr(torch.backends, "mps", None) and torch.backends.mps.is_available()) else ("cuda" if torch.cuda.is_available() else "cpu")
    try:
        model = whisper.load_model("base", device=device)
    except Exception:
        device = "cpu"
        model = whisper.load_model("base", device="cpu")
    res = model.transcribe(video, language=lang, word_timestamps=True, fp16=(device == "cuda"))
    segments = []
    for idx, seg in enumerate(res.get("segments") or []):
        seg_words = [
            {
                "word": str(w.get("word", "")).strip(),
                "start": round(float(w.get("start", 0.0)), 3),
                "end": round(float(w.get("end", 0.0)), 3),
            }
            for w in (seg.get("words") or [])
            if str(w.get("word", "")).strip()
        ]
        segments.append({
            "id": f"seg-{idx + 1}",
            "start": round(float(seg.get("start", 0.0)), 3),
            "end": round(float(seg.get("end", 0.0)), 3),
            "text": str(seg.get("text", "")).strip(),
            "words": seg_words,
        })
    return {
        "ok": True,
        "engine": f"openai-whisper:{device}",
        "language": res.get("language") or lang or "auto",
        "segments": segments,
    }

try:
    import whisper  # prefer openai/whisper when installed for accurate word-level timestamps
    print(json.dumps(run_openai_whisper()))
except Exception:
    from _common import asr
    with tempfile.NamedTemporaryFile(suffix=".srt", delete=False) as tf:
        srt_path = tf.name
    try:
        res = asr.transcribe_result(video, srt_path, lang, None)
        words = []
        try:
            wres = asr.transcribe_words_result(video, lang, None)
            words = list(wres.words or [])
        except SystemExit:
            words = []
        except Exception:
            words = []
        segments = []
        for idx, (st, en, txt) in enumerate(res.cues or []):
            seg_words = [w for w in words if w.get("start", 0) >= st - 0.05 and w.get("end", 0) <= en + 0.05]
            segments.append({
                "id": f"seg-{idx + 1}",
                "start": round(float(st), 3),
                "end": round(float(en), 3),
                "text": str(txt).strip(),
                "words": seg_words,
            })
        print(json.dumps({
            "ok": True,
            "engine": res.engine,
            "language": res.language or lang or "auto",
            "segments": segments,
        }))
    finally:
        if os.path.exists(srt_path):
            os.remove(srt_path)
"""
    proc = subprocess.run(
        [sys.executable, "-c", runner_code, str(SCRIPTS_DIR), str(input_path), language or ""],
        cwd=str(input_path.parent),
        env=get_augmented_env(),
        capture_output=True,
        text=True,
        timeout=300,
    )

    parsed = _parse_json_stdout(proc.stdout)
    if proc.returncode != 0 or not parsed or not parsed.get("ok"):
        err = (
            (parsed or {}).get("error", {}).get("message")
            if isinstance((parsed or {}).get("error"), dict)
            else proc.stderr.strip() or proc.stdout.strip() or "Transcription failed"
        )
        raise RuntimeError(err)

    payload = {
        "project_id": project_id,
        "asset": input_path.name,
        "engine": parsed.get("engine"),
        "language": parsed.get("language", "auto"),
        "segments": parsed.get("segments", []),
        "created_at": int(time.time() * 1000),
    }
    sidecar_path.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    srt_sidecar_path = input_path.parent / f"{input_path.stem}.srt"
    _write_srt_sidecar(srt_sidecar_path, payload["segments"])
    try:
        update_asset_transcript(uid, project_id, input_path.name, payload)
    except Exception:
        pass
    return {**payload, "cached": False, "transcript_file": sidecar_path.name, "srt_file": srt_sidecar_path.name}


async def run_transcript_cuts_pipeline(
    project_id: str,
    source_asset: str,
    keep_ranges: Optional[List[Dict[str, float]]] = None,
    delete_segment_ids: Optional[List[str]] = None,
    uid: str = "default",
) -> AsyncGenerator[Dict[str, Any], None]:
    """
    Resolves keep_ranges (either directly or by excluding `delete_segment_ids` from `<stem>.transcript.json`)
    and runs `Probe -> cut.py --segments -> Verify` to produce `<stem>_textcut_<shortid>.mp4`.
    """
    input_path = resolve_sandboxed_path(project_id, source_asset, must_exist=True, uid=uid)
    ranges = list(keep_ranges or [])

    if not ranges and delete_segment_ids:
        sidecar_path = input_path.parent / f"{input_path.stem}.transcript.json"
        if not sidecar_path.is_file():
            yield {"event": "pipeline_error", "error": "Transcript sidecar not found. Transcribe clip first."}
            return
        tdata = json.loads(sidecar_path.read_text(encoding="utf-8"))
        del_set = set(delete_segment_ids)
        for seg in tdata.get("segments", []):
            if seg.get("id") not in del_set:
                st = float(seg["start"])
                en = float(seg["end"])
                if en > st:
                    ranges.append({"start": st, "end": en})

    if not ranges:
        yield {"event": "pipeline_error", "error": "No keep_ranges remaining after cuts"}
        return

    # Merge adjacent/overlapping keep ranges within 0.05s for clean cuts
    ranges.sort(key=lambda r: float(r["start"]))
    merged: List[Dict[str, float]] = []
    for r in ranges:
        st, en = round(float(r["start"]), 3), round(float(r["end"]), 3)
        if en <= st:
            continue
        if merged and st <= merged[-1]["end"] + 0.05:
            merged[-1]["end"] = max(merged[-1]["end"], en)
        else:
            merged.append({"start": st, "end": en})

    segments_str = ",".join(f"{r['start']:.3f}-{r['end']:.3f}" for r in merged)
    short_id = uuid.uuid4().hex[:6]
    out_name = f"{input_path.stem}_textcut_{short_id}{input_path.suffix or '.mp4'}"

    steps = [
        {
            "tool": "cut",
            "args": {
                "input": input_path.name,
                "segments": segments_str,
                "accurate": True,
                "output": out_name,
            },
        }
    ]

    async for evt in run_agentic_pipeline(
        project_id=project_id,
        steps=steps,
        source_asset=input_path.name,
        uid=uid,
    ):
        yield evt


# ----------------------------------------------------------------------
# Milestone 3: Visual Verification (look.py contact sheet)
# ----------------------------------------------------------------------

def generate_visual_look(
    project_id: str,
    asset_filename: str,
    tiles: str = "3x2",
    safe: Optional[str] = None,
    output_filename: Optional[str] = None,
    uid: str = "default",
) -> Dict[str, Any]:
    """Generates a PNG contact sheet via `look.py` for visual inspection of edits."""
    input_path = resolve_sandboxed_path(project_id, asset_filename, must_exist=True, uid=uid)
    sheet_name = output_filename or f"{input_path.stem}_verify.png"
    args: Dict[str, Any] = {
        "input": input_path.name,
        "tiles": tiles,
        "width": 960,
        "output": sheet_name,
        "overwrite": True,
    }
    if safe:
        args["safe"] = safe

    res = run_single_tool(project_id, "look", args, timeout=120, uid=uid)
    if not res["success"]:
        raise RuntimeError(res["stderr"] or "look.py failed to generate contact sheet")

    return {
        "ok": True,
        "asset": input_path.name,
        "sheet_file": sheet_name,
        "sheet_url": f"/api/projects/{project_id}/assets/{sheet_name}",
        "data": res["data"],
    }
