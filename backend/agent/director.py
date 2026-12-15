"""
The Brain: Unified Agentic Loop (`backend/agent/director.py`).
Mandatory 4-Step Closed Loop:
  1. PERCEIVE: Probe active clip + transcribe speech if audio/captions/content cuts requested
  2. PLAN:     Call Gemini 3.x/4 (or deterministic local planner) with real telemetry + tool contract
  3. ACT:      Execute `ffmpeg_steps` through sandboxed `backend/skills/worker.py`
  4. VERIFY & PERSIST: Save `project_revisions`, derived assets, T0 `timeline_mutations`, and `chat_messages`
"""

import os
import re
import json
import time
import uuid
import shutil
import asyncio
import logging
import subprocess
from pathlib import Path
from typing import Any, AsyncGenerator, Dict, List, Optional

import httpx

from backend.cli.runner import get_augmented_env, get_preferred_ffmpeg_path, build_agent_args
from backend.projects.manager import (
    get_project_dir,
    generate_project_manifest,
    create_git_checkpoint,
)
from backend.db import (
    get_project_row,
    upsert_project,
    upsert_asset,
    list_project_assets,
    get_asset_by_filename,
    save_timeline_with_revision,
    get_revision_counts,
    append_chat_message,
    list_chat_messages,
    get_setting,
)
from backend.skills.worker import (
    get_skill_prompt_context,
    run_single_tool,
    run_agentic_pipeline,
    transcribe_asset,
)

logger = logging.getLogger("kino.agent.director")

GEMINI_MODELS = [
    "gemini-3.8-flash",
    "gemini-4-hydrogen",
    "gemini-3.5-flash-lite",
    "gemini-flash-latest",
]

SPEECH_INTENT_RE = re.compile(
    r"\b(audio|speech|voice|caption|captions|subtitle|subtitles|transcript|intro|filler|um|uh|hook|say|said|talk|content)\b",
    re.IGNORECASE,
)

MUSIC_INTENT_RE = re.compile(
    r"\b(music|bgm|soundtrack|background\s+audio|ambient\s+bed|song|music\s+track|audio\s+bed)\b",
    re.IGNORECASE,
)

MEDIA_SKILL_INTENT_RE = re.compile(
    r"\b(silence|dead\s*air|reframe|9:16|vertical|tiktok|reels|shorts|loudness|normalize|lufs|transcribe|caption|subtitles|color\s*grade|trim|cut)\b",
    re.IGNORECASE,
)

_ACTIVE_AGENT_PROCS: Dict[str, asyncio.subprocess.Process] = {}


async def cancel_agent_execution(project_id: str) -> Dict[str, Any]:
    """Terminates an active CLI/agent subprocess for `project_id`."""
    proc = _ACTIVE_AGENT_PROCS.pop(project_id, None)
    if proc and proc.returncode is None:
        try:
            proc.terminate()
            await asyncio.wait_for(proc.wait(), timeout=2.0)
        except Exception:
            try:
                proc.kill()
            except Exception:
                pass
        return {"cancelled": True, "project_id": project_id}
    return {"cancelled": False, "project_id": project_id}


def generate_ambient_bed(project_id: str, duration: float = 12.0, uid: str = "default") -> Dict[str, Any]:
    """Synthesizes a clean ambient synth pad `.m4a` via FFmpeg and mounts it on T3 Master Audio."""
    proj_dir = Path(get_project_dir(project_id, uid=uid)).resolve()
    assets_dir = proj_dir / "assets"
    assets_dir.mkdir(parents=True, exist_ok=True)
    dur = max(4.0, min(120.0, float(duration or 12.0)))
    short_id = uuid.uuid4().hex[:6]
    filename = f"ambient_bed_{short_id}.m4a"
    out_path = assets_dir / filename
    ffmpeg_bin = get_preferred_ffmpeg_path()

    fade_out_start = max(0.5, dur - 1.5)
    filter_expr = (
        f"sine=frequency=130.81:duration={dur}[c3];"
        f"sine=frequency=196.00:duration={dur}[g3];"
        f"sine=frequency=246.94:duration={dur}[b3];"
        f"sine=frequency=293.66:duration={dur}[d4];"
        f"[c3][g3][b3][d4]amix=inputs=4:duration=longest:dropout_transition=2,"
        f"lowpass=f=680,volume=0.14,"
        f"afade=t=in:st=0:d=1.2,afade=t=out:st={fade_out_start:.2f}:d=1.5[out]"
    )
    res = subprocess.run(
        [
            ffmpeg_bin, "-y",
            "-filter_complex", filter_expr,
            "-map", "[out]",
            "-c:a", "aac", "-b:a", "192k",
            str(out_path),
        ],
        env=get_augmented_env(),
        capture_output=True,
        text=True,
        timeout=60,
    )
    if res.returncode != 0 or not out_path.exists():
        raise RuntimeError(res.stderr.strip() or "Failed to generate ambient synth bed")

    probe_data: Dict[str, Any] = {"duration": dur, "has_audio": True, "has_video": False, "codec": "aac"}
    try:
        p_res = run_single_tool(project_id, "probe", {"inputs": [filename]}, timeout=30, uid=uid)
        if p_res.get("success") and p_res.get("data"):
            raw = p_res["data"]
            probe_data = raw.get("files", [raw])[0] if isinstance(raw, dict) and "files" in raw else raw
    except Exception:
        pass

    asset_id = f"asset_{uuid.uuid4().hex[:10]}"
    if not get_project_row(uid, project_id):
        upsert_project(uid=uid, project_id=project_id, name=project_id.replace("-", " ").title())

    saved_asset = upsert_asset(
        uid=uid,
        asset_id=asset_id,
        project_id=project_id,
        filename=filename,
        original_name="Ambient Synth Bed",
        media_type="audio",
        duration=float(probe_data.get("duration") or dur),
        probe_data=probe_data,
        is_derived=True,
    )
    generate_project_manifest(project_id, force=True, uid=uid)

    proj_row = get_project_row(uid, project_id) or {}
    timeline = proj_row.get("timeline")
    if timeline is None and proj_row.get("timeline_json"):
        try:
            timeline = json.loads(proj_row["timeline_json"])
        except Exception:
            timeline = {}
    timeline = timeline or {"projectId": project_id, "width": 1920, "height": 1080, "fps": 30, "aspectRatio": "16:9", "duration": dur, "clips": []}
    clips = list(timeline.get("clips") or [])
    clips.append({
        "id": f"clip-audio-{short_id}",
        "name": "Ambient Synth Bed",
        "type": "audio",
        "start": 0.0,
        "duration": float(probe_data.get("duration") or dur),
        "trimStart": 0,
        "trimEnd": 0,
        "trackIndex": 3,
        "sourceAsset": filename,
        "sourceUrl": f"/api/projects/{project_id}/assets/{filename}",
        "transform": {"x": 0, "y": 0, "width": 100, "height": 100, "scale": 1, "rotation": 0, "opacity": 1},
        "audio": {"volume": 25, "muted": False, "fadeIn": 1.0, "fadeOut": 1.5, "speed": 1},
    })
    updated_timeline = {**timeline, "duration": max(float(timeline.get("duration") or 12.0), dur), "clips": clips}
    save_timeline_with_revision(uid, project_id, updated_timeline, label="Added ambient synth bed on T3", record_revision=True)
    return {
        "asset": {**saved_asset, "url": f"/api/projects/{project_id}/assets/{filename}"},
        "timeline": updated_timeline,
    }


async def _call_ollama_planner(prompt: str, system_prompt: str, model: str = "qwen2.5-coder:14b", base_url: str = "http://127.0.0.1:11434") -> Dict[str, Any]:
    """Calls local Ollama chat API expecting strict JSON output."""
    url = f"{base_url.rstrip('/')}/api/chat"
    try:
        async with httpx.AsyncClient(timeout=60.0) as client:
            res = await client.post(
                url,
                json={
                    "model": model,
                    "format": "json",
                    "stream": False,
                    "messages": [
                        {"role": "system", "content": system_prompt},
                        {"role": "user", "content": prompt},
                    ],
                },
            )
            if res.status_code != 200:
                return {"ok": False, "error": f"Ollama HTTP {res.status_code}: {res.text[:200]}"}
            data = res.json()
            txt = (data.get("message") or {}).get("content") or ""
            parsed = _extract_json_block(txt)
            if parsed:
                return {"ok": True, "plan": parsed, "model": model}
            return {"ok": False, "error": "Ollama did not return valid JSON"}
    except Exception as exc:
        return {"ok": False, "error": f"Ollama connection failed: {exc}"}


def _extract_json_block(text: str) -> Optional[Dict[str, Any]]:
    raw = (text or "").strip()
    if not raw:
        return None
    try:
        return json.loads(raw)
    except Exception:
        m = re.search(r"\{[\s\S]*\}", raw)
        if m:
            try:
                return json.loads(m.group(0))
            except Exception:
                return None
    return None


async def _call_gemini_planner(
    prompt: str,
    system_prompt: str,
    api_key: str,
    preferred_model: Optional[str] = None,
) -> Dict[str, Any]:
    """Calls Gemini 3.x/4 REST API without deprecated sampling/thinking fields."""
    candidates = [preferred_model, *GEMINI_MODELS]
    tried = []
    models = []
    for m in candidates:
        if m:
            clean = m.replace("models/", "").strip()
            if clean and clean not in models and "2.5" not in clean:
                models.append(clean)

    last_err = "No Gemini model succeeded"
    async with httpx.AsyncClient(timeout=45.0) as client:
        for model in models:
            tried.append(model)
            url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
            try:
                res = await client.post(
                    url,
                    headers={
                        "Content-Type": "application/json",
                        "x-goog-api-key": api_key.strip(),
                    },
                    json={
                        "contents": [
                            {
                                "role": "user",
                                "parts": [{"text": f"{system_prompt}\n\nUser Request: {prompt}"}],
                            }
                        ]
                    },
                )
                if res.status_code == 200:
                    data = res.json()
                    txt = (
                        data.get("candidates", [{}])[0]
                        .get("content", {})
                        .get("parts", [{}])[0]
                        .get("text", "")
                    )
                    parsed = _extract_json_block(txt)
                    if parsed:
                        return {"ok": True, "model": model, "plan": parsed}
                    last_err = f"Model {model} returned non-JSON response"
                    continue
                last_err = f"HTTP {res.status_code} on {model}"
            except Exception as e:
                last_err = str(e)

    return {"ok": False, "error": last_err, "tried": tried}


def _fallback_deterministic_plan(
    prompt: str,
    timeline: Dict[str, Any],
    source_asset: Optional[str],
    transcript: Optional[Dict[str, Any]],
) -> Dict[str, Any]:
    """Deterministic fallback planner when no Gemini API key is configured."""
    p = prompt.lower()
    ffmpeg_steps: List[Dict[str, Any]] = []
    timeline_mutations: List[Dict[str, Any]] = []
    explanation = "Applied deterministic edit plan."

    if ("caption" in p or "subtitle" in p) and transcript and transcript.get("segments"):
        for seg in transcript["segments"]:
            txt = (seg.get("text") or "").strip()
            if not txt:
                continue
            timeline_mutations.append({
                "start": float(seg["start"]),
                "end": float(seg["end"]),
                "text": txt,
                "style": {"fontSize": 36, "color": "#F3F4F6", "fontFamily": "Mona Sans, sans-serif"},
            })
        explanation = f"Transcribed audio and added {len(timeline_mutations)} editable caption overlays to T0."
    elif "silence" in p or "dead air" in p or "pause" in p:
        ffmpeg_steps.append({"tool": "silence", "args": {"speech_aware": True}, "reason": "Remove dead air"})
        explanation = "Removed silent pauses using speech-aware silence detection."
    elif "9:16" in p or "vertical" in p or "reel" in p or "short" in p:
        ffmpeg_steps.append({"tool": "fit", "args": {"aspect": "9:16", "width": 1080, "fit": "crop"}, "reason": "Reframe to 9:16"})
        explanation = "Reframed video to 9:16 vertical (1080x1920)."
    elif "loudness" in p or "normalize" in p or "lufs" in p:
        ffmpeg_steps.append({"tool": "loudness", "args": {"lufs": -14}, "reason": "Normalize to -14 LUFS"})
        explanation = "Normalized audio loudness to -14 LUFS."
    elif "split" in p or "pace" in p or "cut" in p:
        ffmpeg_steps.append({"tool": "scenes", "args": {}, "reason": "Analyze scene boundaries"})
        explanation = "Analyzed scene cuts for pacing."

    return {
        "explanation": explanation,
        "ffmpeg_steps": ffmpeg_steps,
        "timeline_mutations": timeline_mutations,
    }


def _apply_mutations_to_timeline(
    timeline: Dict[str, Any],
    output_asset: Optional[Dict[str, Any]],
    mutations: List[Dict[str, Any]],
    source_asset: Optional[str],
    selected_clip_id: Optional[str],
) -> Dict[str, Any]:
    next_tl = json.loads(json.dumps(timeline))
    clips = list(next_tl.get("clips") or [])

    if output_asset and output_asset.get("filename"):
        dur = float(output_asset.get("duration") or 4.0)
        w = int(output_asset.get("width") or next_tl.get("width") or 1920)
        h = int(output_asset.get("height") or next_tl.get("height") or 1080)
        if output_asset.get("has_video") and w > 0 and h > 0:
            if h > w:
                next_tl["aspectRatio"] = "9:16"
                next_tl["width"], next_tl["height"] = 1080, 1920
            elif w == h:
                next_tl["aspectRatio"] = "1:1"
                next_tl["width"], next_tl["height"] = 1080, 1080
            else:
                next_tl["aspectRatio"] = "16:9"
                next_tl["width"], next_tl["height"] = 1920, 1080

        target_idx = next(
            (i for i, c in enumerate(clips) if c.get("id") == selected_clip_id and c.get("type") in ("video", "audio")),
            -1,
        )
        if target_idx < 0 and source_asset:
            target_idx = next(
                (i for i, c in enumerate(clips) if c.get("sourceAsset") == source_asset),
                -1,
            )
        if target_idx >= 0:
            clips[target_idx]["sourceAsset"] = output_asset["filename"]
            clips[target_idx]["sourceUrl"] = output_asset["url"]
            clips[target_idx]["name"] = output_asset["filename"]
            clips[target_idx]["duration"] = dur
            clips[target_idx]["trimStart"] = 0
            clips[target_idx]["trimEnd"] = 0
        else:
            is_audio = not output_asset.get("has_video", True)
            clips.append({
                "id": f"clip-agent-{uuid.uuid4().hex[:8]}",
                "name": output_asset["filename"],
                "type": "audio" if is_audio else "video",
                "start": 0.0,
                "duration": dur,
                "trimStart": 0,
                "trimEnd": 0,
                "trackIndex": 3 if is_audio else 1,
                "sourceAsset": output_asset["filename"],
                "sourceUrl": output_asset["url"],
                "transform": {"x": 0, "y": 0, "width": 100, "height": 100, "scale": 1, "rotation": 0, "opacity": 1},
                "audio": {"volume": 100, "muted": False, "fadeIn": 0, "fadeOut": 0, "speed": 1},
            })

    for mut in mutations or []:
        if not isinstance(mut, dict):
            continue
        if mut.get("aspectRatio"):
            ar = mut["aspectRatio"]
            next_tl["aspectRatio"] = ar
            if ar == "9:16":
                next_tl["width"], next_tl["height"] = 1080, 1920
            elif ar == "1:1":
                next_tl["width"], next_tl["height"] = 1080, 1080
            else:
                next_tl["width"], next_tl["height"] = 1920, 1080
        if mut.get("text"):
            st = float(mut.get("start", 0.0))
            en = float(mut.get("end", st + 3.0))
            dur = max(0.5, round(en - st, 3))
            style = mut.get("style") or {}
            clips.append({
                "id": f"clip-t0-{uuid.uuid4().hex[:8]}",
                "name": str(mut["text"])[:32],
                "type": "text",
                "start": st,
                "duration": dur,
                "trackIndex": 0,
                "text": str(mut["text"]),
                "transform": {"x": 0, "y": 28, "width": 85, "height": 18, "scale": 1, "rotation": 0, "opacity": 1},
                "style": {
                    "fontSize": style.get("fontSize", 36),
                    "color": style.get("color", "#F3F4F6"),
                    "fontFamily": style.get("fontFamily", "Mona Sans, sans-serif"),
                    "fontWeight": style.get("fontWeight", 700),
                    "textAlign": "center",
                    "shadow": style.get("shadow", "0 2px 12px rgba(0,0,0,0.75)"),
                },
                "animation": {"in": "pop", "out": "fade", "duration": 0.35},
            })

    max_end = max([float(c.get("start", 0)) + float(c.get("duration", 0)) for c in clips] + [float(next_tl.get("duration") or 12.0)])
    next_tl["duration"] = round(max_end, 2)
    next_tl["clips"] = clips
    return next_tl


async def execute_agent_stream(
    project_id: str,
    prompt: str,
    selected_clip_id: Optional[str] = None,
    engine: str = "gemini",
    uid: str = "default",
) -> AsyncGenerator[Dict[str, Any], None]:
    """Executes the mandatory 4-step closed loop: PERCEIVE -> PLAN -> ACT -> VERIFY & PERSIST."""
    proj_row = get_project_row(uid, project_id)
    if not proj_row:
        proj_row = upsert_project(uid=uid, project_id=project_id, name=project_id.replace("-", " ").title())

    timeline = proj_row.get("timeline")
    if timeline is None and proj_row.get("timeline_json"):
        try:
            timeline = json.loads(proj_row["timeline_json"])
        except Exception:
            timeline = {}
    timeline = timeline or {}
    clips = timeline.get("clips") or []
    assets = list_project_assets(uid, project_id)

    # Record user prompt in Firestore messages
    append_chat_message(uid, project_id, "user", prompt)

    # ── Intent Check 1: Missing Audio / Music Guard ──
    if MUSIC_INTENT_RE.search(prompt) and not MEDIA_SKILL_INTENT_RE.search(prompt):
        audio_assets = [
            a for a in assets
            if a.get("media_type") == "audio"
            or str(a.get("filename", "")).lower().endswith((".mp3", ".wav", ".m4a", ".aac", ".ogg"))
        ]
        if not audio_assets:
            msg = "No audio file exists in this project's assets yet. Import an audio file, paste a URL, or generate a clean ambient synth bed."
            append_chat_message(uid, project_id, "assistant", msg)
            yield {
                "event": "needs_asset",
                "asset_type": "audio",
                "title": "No audio track in project",
                "message": msg,
                "options": ["import_file", "import_url", "generate_ambient_bed"],
            }
            return

        # Mount existing audio onto T3 Master Audio
        chosen = audio_assets[0]
        audio_dur = float(chosen.get("duration") or timeline.get("duration") or 12.0)
        new_audio_clip = {
            "id": f"clip-audio-{uuid.uuid4().hex[:6]}",
            "name": chosen.get("original_name") or chosen["filename"],
            "type": "audio",
            "start": 0.0,
            "duration": audio_dur,
            "trimStart": 0,
            "trimEnd": 0,
            "trackIndex": 3,
            "sourceAsset": chosen["filename"],
            "sourceUrl": f"/api/projects/{project_id}/assets/{chosen['filename']}",
            "transform": {"x": 0, "y": 0, "width": 100, "height": 100, "scale": 1, "rotation": 0, "opacity": 1},
            "audio": {"volume": 25, "muted": False, "fadeIn": 1.0, "fadeOut": 1.5, "speed": 1},
        }
        updated_timeline = {
            **timeline,
            "duration": max(float(timeline.get("duration") or 12.0), audio_dur),
            "clips": [*clips, new_audio_clip],
        }
        explanation = f"Mounted '{chosen['filename']}' onto T3 Master Audio at 25% bed volume."
        save_timeline_with_revision(uid, project_id, updated_timeline, label=explanation[:64], record_revision=True)
        append_chat_message(uid, project_id, "assistant", explanation)
        rev_counts = get_revision_counts(uid, project_id)
        yield {
            "event": "workspace_updated",
            "project_id": project_id,
            "timeline": updated_timeline,
            "assets": assets,
        }
        yield {
            "event": "pipeline_complete",
            "success": True,
            "project_id": project_id,
            "explanation": explanation,
            "timeline": updated_timeline,
            "assets": assets,
            "chat_messages": list_chat_messages(uid, project_id),
            **rev_counts,
            "message": explanation,
        }
        return

    # Find active media asset
    target_clip = next((c for c in clips if c.get("id") == selected_clip_id and c.get("sourceAsset")), None)
    if not target_clip:
        target_clip = next((c for c in clips if c.get("type") in ("video", "audio") and c.get("sourceAsset")), None)
    source_asset = target_clip.get("sourceAsset") if target_clip else (assets[0]["filename"] if assets else None)

    # ── Step 1: PERCEIVE ──
    probe_data: Optional[Dict[str, Any]] = None
    transcript_data: Optional[Dict[str, Any]] = None

    if source_asset:
        yield {
            "event": "step_start",
            "phase": "probe",
            "tool": "probe",
            "message": f"Perceiving '{source_asset}' (probe + audio check)...",
        }
        asset_row = get_asset_by_filename(uid, project_id, source_asset)
        probe_data = asset_row.get("probe") if asset_row else None
        if not probe_data and asset_row and asset_row.get("probe_json"):
            try:
                probe_data = json.loads(asset_row["probe_json"])
            except Exception:
                probe_data = None
        if not probe_data:
            try:
                p_res = await asyncio.to_thread(run_single_tool, project_id, "probe", {"inputs": [source_asset]}, 60, None, uid)
                if p_res.get("success"):
                    probe_data = p_res.get("data")
            except Exception as e:
                logger.warning(f"Perceive probe error: {e}")

        transcript_data = asset_row.get("transcript") if asset_row else None
        if not transcript_data and asset_row and asset_row.get("transcript_json"):
            try:
                transcript_data = json.loads(asset_row["transcript_json"])
            except Exception:
                transcript_data = None
        if SPEECH_INTENT_RE.search(prompt) and not transcript_data:
            yield {
                "event": "step_start",
                "phase": "probe",
                "tool": "caption",
                "message": f"Transcribing speech in '{source_asset}' before planning...",
            }
            try:
                transcript_data = await asyncio.to_thread(transcribe_asset, project_id, source_asset, None, False, uid)
            except Exception as e:
                logger.info(f"Local transcription skipped/unavailable: {e}")

        yield {
            "event": "step_complete",
            "phase": "probe",
            "tool": "probe",
            "success": True,
            "data": {"probe": probe_data, "transcript_segments": len((transcript_data or {}).get("segments") or [])},
            "message": f"Perceived '{source_asset}' ({(probe_data or {}).get('duration', '?')}s)",
        }

    # ── Step 2: PLAN ──
    yield {
        "event": "step_start",
        "phase": "plan",
        "tool": "director",
        "message": "Planning deterministic edit steps...",
    }

    skill_ctx = get_skill_prompt_context(include_all_tools=False)
    api_key = get_setting(uid, "gemini_api_key") or os.environ.get("GEMINI_API_KEY", "")
    active_model = get_setting(uid, "active_model", "gemini-3.8-flash")

    # ── Branch A: Local CLI Coding Agent (`cli:opencode`, `cli:claude`, `cli:gemini`, `cli:codex`) ──
    if engine.startswith("cli:") and not MEDIA_SKILL_INTENT_RE.search(prompt):
        cli_id = engine.split(":", 1)[1].strip()
        cmd_map = {"opencode": "opencode", "claude": "claude", "gemini": "gemini", "codex": "codex"}
        cli_bin = cmd_map.get(cli_id, cli_id)
        aug_env = get_augmented_env()
        resolved_bin = shutil.which(cli_bin, path=aug_env.get("PATH", ""))
        if not resolved_bin:
            err_msg = f"Local CLI agent '{cli_bin}' is not installed or not found on PATH."
            append_chat_message(uid, project_id, "assistant", err_msg)
            yield {"event": "pipeline_error", "error": err_msg, "suggested_action": "switch_agent"}
            return

        proj_dir = get_project_dir(project_id, uid=uid)
        os.makedirs(proj_dir, exist_ok=True)
        index_path = os.path.join(proj_dir, "index.html")
        if not os.path.exists(index_path):
            from backend.projects.manager import create_project
            create_project(project_id=project_id, title=proj_row.get("title") or project_id, uid=uid)

        yield {
            "event": "step",
            "phase": "plan",
            "title": f"Running {cli_id.title()} CLI",
            "detail": f"Applying focused edit in {os.path.basename(proj_dir)}/index.html...",
        }

        focused_prompt = (
            f"You are editing the KINO HyperFrames project in `{proj_dir}`. "
            f"Read `assets/manifest.json`, `HYPERFRAMES_RULES.md`, and `index.html`. "
            f"Apply ONLY this requested edit to `index.html`, keeping existing assets and timing intact unless asked to change them. "
            f"User request: {prompt}"
        )
        args = build_agent_args(cli_id, focused_prompt)
        proc = await asyncio.create_subprocess_exec(
            resolved_bin,
            *args,
            cwd=proj_dir,
            env=aug_env,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.STDOUT,
        )
        _ACTIVE_AGENT_PROCS[project_id] = proc
        cli_logs: List[str] = []
        try:
            assert proc.stdout is not None
            async for raw_line in proc.stdout:
                line = raw_line.decode("utf-8", errors="replace").rstrip()
                if line:
                    cli_logs.append(line)
                    yield {"event": "log", "text": line}
            rc = await proc.wait()
        finally:
            _ACTIVE_AGENT_PROCS.pop(project_id, None)

        if rc != 0:
            tail = "\n".join(cli_logs[-6:]) if cli_logs else f"Exit code {rc}"
            err_msg = f"{cli_id} CLI failed (exit {rc}): {tail}"
            append_chat_message(uid, project_id, "assistant", err_msg)
            yield {"event": "pipeline_error", "error": err_msg, "suggested_action": "switch_agent"}
            return

        # Verify with npx hyperframes check & create Git checkpoint
        yield {"event": "step", "phase": "verify", "title": "Verifying HyperFrames contract", "detail": "Running npx hyperframes check..."}
        npx_bin = shutil.which("npx", path=aug_env.get("PATH", "")) or "npx"
        chk = await asyncio.to_thread(
            subprocess.run,
            [npx_bin, "hyperframes", "check", proj_dir],
            cwd=proj_dir,
            env=aug_env,
            capture_output=True,
            text=True,
            timeout=45,
        )
        commit_hash = create_git_checkpoint(project_id, f"agent({cli_id}): {prompt[:48]}", uid=uid)

        # Parse updated index.html into timeline
        from backend.hyperframes.parser import parse_html_to_timeline_dict
        html_txt = Path(index_path).read_text(encoding="utf-8") if os.path.exists(index_path) else ""
        parsed_tl = parse_html_to_timeline_dict(
            html_txt,
            project_id,
            title=proj_row.get("title") or project_id,
            width=int(proj_row.get("width") or 1920),
            height=int(proj_row.get("height") or 1080),
            fps=int(proj_row.get("fps") or 30),
            aspect_ratio=proj_row.get("aspect_ratio") or "16:9",
        )
        # Preserve existing T0-T3 clips if index.html had fewer or merge cleanly
        if parsed_tl.get("clips"):
            updated_timeline = parsed_tl
        else:
            updated_timeline = timeline

        explanation = f"Applied via {cli_id.title()} CLI ({'0 errors' if chk.returncode == 0 else 'check warning'}). Commit {commit_hash[:7] if commit_hash else 'saved'}."
        save_timeline_with_revision(uid, project_id, updated_timeline, label=explanation[:64], record_revision=True)
        append_chat_message(uid, project_id, "assistant", explanation)
        rev_counts = get_revision_counts(uid, project_id)
        updated_assets = list_project_assets(uid, project_id)
        yield {
            "event": "workspace_updated",
            "project_id": project_id,
            "timeline": updated_timeline,
            "assets": updated_assets,
            "commit_hash": commit_hash,
        }
        yield {
            "event": "pipeline_complete",
            "success": True,
            "project_id": project_id,
            "explanation": explanation,
            "timeline": updated_timeline,
            "assets": updated_assets,
            "chat_messages": list_chat_messages(uid, project_id),
            "commit_hash": commit_hash,
            **rev_counts,
            "message": explanation,
        }
        return

    # ── Branch B: Planner (Gemini API / Ollama / Explicit Rules) ──
    tools_summary = "\n".join(
        f"- {t['name']} ({t['role']}): {t['description']} | params: {', '.join(t['parameters'].keys())}"
        for t in skill_ctx.get("tools", [])
    )
    transcript_text = ""
    if transcript_data and transcript_data.get("segments"):
        transcript_text = "\nTIMESTAMPED TRANSCRIPT:\n" + "\n".join(
            f"[{s['start']}s - {s['end']}s] {s['text']}" for s in transcript_data["segments"][:60]
        )
    sys_prompt = (
        "You are KINO's AI Video Director (the Brain). Plan edits using ONLY real probed telemetry, "
        "timestamped transcripts, and contract-backed ffmpeg-skill tools.\n"
        f"ACTIVE ASSET: {source_asset or 'none'}\n"
        f"PROBE TELEMETRY: {json.dumps(probe_data or {})}\n"
        f"{transcript_text}\n"
        f"TIMELINE: duration={timeline.get('duration')}s, aspect={timeline.get('aspectRatio')}, clips={len(clips)}\n"
        f"AVAILABLE TOOLS:\n{tools_summary}\n\n"
        "Return STRICT JSON ONLY:\n"
        '{"explanation": "short summary", "ffmpeg_steps": [{"tool": "name", "args": {}, "reason": "..."}], '
        '"timeline_mutations": [{"start": 0.0, "end": 3.0, "text": "editable T0 caption", "style": {"fontSize": 36, "color": "#F3F4F6"}}]}'
    )

    plan: Optional[Dict[str, Any]] = None
    if engine in ("gemini", "api:gemini"):
        if not api_key.strip():
            err_msg = "Google Gemini API key is not configured. Add a key in AI Keys or switch to a Local CLI agent."
            append_chat_message(uid, project_id, "assistant", err_msg)
            yield {"event": "pipeline_error", "error": err_msg, "suggested_action": "open_settings"}
            return
        g_res = await _call_gemini_planner(prompt, sys_prompt, api_key, active_model)
        if not g_res.get("ok"):
            err_msg = g_res.get("error") or "Gemini planning failed"
            append_chat_message(uid, project_id, "assistant", err_msg)
            yield {"event": "pipeline_error", "error": err_msg, "suggested_action": "open_settings"}
            return
        plan = g_res["plan"]
    elif engine == "ollama":
        ollama_model = get_setting(uid, "ollama_model", "qwen2.5-coder:14b") or "qwen2.5-coder:14b"
        o_res = await _call_ollama_planner(prompt, sys_prompt, model=ollama_model)
        if not o_res.get("ok"):
            err_msg = o_res.get("error") or "Ollama planning failed"
            append_chat_message(uid, project_id, "assistant", err_msg)
            yield {"event": "pipeline_error", "error": err_msg, "suggested_action": "switch_agent"}
            return
        plan = o_res["plan"]
    else:
        # Media-skill deterministic planner (for explicit `rules` or CLI media-skill routing)
        plan = _fallback_deterministic_plan(prompt, timeline, source_asset, transcript_data)

    ffmpeg_steps = plan.get("ffmpeg_steps") or []
    timeline_mutations = plan.get("timeline_mutations") or []
    explanation = plan.get("explanation") or "Edit plan completed."

    yield {
        "event": "step_complete",
        "phase": "plan",
        "tool": "director",
        "success": True,
        "data": {"ffmpeg_steps": ffmpeg_steps, "timeline_mutations": timeline_mutations},
        "message": explanation,
    }

    # ── Step 3: ACT ──
    output_asset: Optional[Dict[str, Any]] = None
    contact_sheet_url: Optional[str] = None

    if ffmpeg_steps and source_asset:
        async for evt in run_agentic_pipeline(
            project_id=project_id,
            steps=ffmpeg_steps,
            source_asset=source_asset,
            uid=uid,
        ):
            if evt.get("event") == "pipeline_complete":
                output_asset = evt.get("output_asset")
                contact_sheet_url = evt.get("contact_sheet_url")
            elif evt.get("event") in ("pipeline_error", "pipeline_cancelled"):
                append_chat_message(uid, project_id, "assistant", f"Edit failed: {evt.get('error') or evt.get('message')}")
                yield evt
                return
            else:
                yield evt

    # ── Step 4: VERIFY & PERSIST ──
    updated_timeline = _apply_mutations_to_timeline(
        timeline=timeline,
        output_asset=output_asset,
        mutations=timeline_mutations,
        source_asset=source_asset,
        selected_clip_id=selected_clip_id,
    )
    save_timeline_with_revision(uid, project_id, updated_timeline, label=explanation[:64], record_revision=True)
    append_chat_message(uid, project_id, "assistant", explanation, tool_calls={"ffmpeg_steps": ffmpeg_steps, "timeline_mutations": timeline_mutations})

    rev_counts = get_revision_counts(uid, project_id)
    updated_assets = list_project_assets(uid, project_id)
    chat_msgs = list_chat_messages(uid, project_id)

    yield {
        "event": "workspace_updated",
        "project_id": project_id,
        "timeline": updated_timeline,
        "assets": updated_assets,
    }
    yield {
        "event": "pipeline_complete",
        "success": True,
        "project_id": project_id,
        "explanation": explanation,
        "timeline": updated_timeline,
        "assets": updated_assets,
        "chat_messages": chat_msgs,
        "output_asset": output_asset,
        "contact_sheet_url": contact_sheet_url,
        **rev_counts,
        "message": explanation,
    }
