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
import asyncio
import logging
from typing import Any, AsyncGenerator, Dict, List, Optional

import httpx

from backend.db import (
    get_project_row,
    upsert_project,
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

    plan: Optional[Dict[str, Any]] = None
    if engine == "gemini" and api_key.strip():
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
        g_res = await _call_gemini_planner(prompt, sys_prompt, api_key, active_model)
        if g_res.get("ok"):
            plan = g_res["plan"]

    if not plan:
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
