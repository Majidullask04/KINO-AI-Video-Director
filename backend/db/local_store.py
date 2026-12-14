"""
Local-first persistence fallback for the desktop app ("KINO_LOCAL_MODE").

When Firebase Admin is not configured (or the Electron shell explicitly asks for
local mode) the API must keep working without a cloud account. Firestore-backed
routes call the same function names exposed by `backend.db.firebase`, so this
module mirrors that surface with a small JSON document store on disk.

The store lives next to the writable projects root:

    KINO_DATA_DIR / kino-local-state.json          (when set)
    <projects_root>/../kino-local-state.json       (default)

Packaged builds therefore write inside `<userData>/`, never inside the signed
`.app` bundle. The store is single-user (uid is accepted and ignored) because a
local desktop installation has exactly one operator.
"""

from __future__ import annotations

import json
import logging
import os
import re
import tempfile
import threading
import time
from typing import Any, Dict, Iterable, List, Optional

from backend.paths import get_projects_dir

logger = logging.getLogger("kino.db.local")

STATE_FILENAME = "kino-local-state.json"
_LOCK = threading.RLock()


# ─── Storage primitives ──────────────────────────────────────────────────────


def get_state_path() -> str:
    override = (os.environ.get("KINO_DATA_DIR") or "").strip()
    if override:
        base = os.path.abspath(os.path.expanduser(override))
    else:
        projects_root = get_projects_dir()
        base = os.path.dirname(projects_root) or projects_root
    os.makedirs(base, exist_ok=True)
    return os.path.join(base, STATE_FILENAME)


def _load() -> Dict[str, Any]:
    path = get_state_path()
    if not os.path.isfile(path):
        return {"version": 1, "users": {}}
    try:
        with open(path, "r", encoding="utf-8") as handle:
            data = json.load(handle)
        if not isinstance(data, dict) or not isinstance(data.get("users"), dict):
            raise ValueError("invalid state shape")
        return data
    except Exception as exc:  # corrupt file: start clean instead of crashing routes
        logger.warning("Could not read local state %s: %s", path, exc)
        return {"version": 1, "users": {}}


def _save(state: Dict[str, Any]) -> None:
    path = get_state_path()
    directory = os.path.dirname(path)
    os.makedirs(directory, exist_ok=True)
    fd, tmp_path = tempfile.mkstemp(dir=directory, prefix=".kino-state-", suffix=".json")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(state, handle, indent=2)
        os.replace(tmp_path, path)
    except Exception:
        if os.path.exists(tmp_path):
            os.unlink(tmp_path)
        raise


def _user(state: Dict[str, Any], uid: str) -> Dict[str, Any]:
    users = state.setdefault("users", {})
    user = users.setdefault(uid or "default", {})
    for key in ("projects", "revisions", "assets", "messages", "jobs", "settings"):
        user.setdefault(key, {})
    return user


def _now() -> float:
    return time.time()


def reset_local_store() -> None:
    """Test helper: removes the local state document."""
    path = get_state_path()
    if os.path.exists(path):
        os.unlink(path)


# ─── Projects ────────────────────────────────────────────────────────────────


def upsert_project(
    uid: str,
    project_id: str,
    name: Optional[str] = None,
    title: Optional[str] = None,
    aspect_ratio: str = "16:9",
    fps: int = 30,
    width: int = 1920,
    height: int = 1080,
    duration: float = 0.0,
    timeline: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    with _LOCK:
        state = _load()
        user = _user(state, uid)
        projects = user["projects"]
        existing = projects.get(project_id) or {}
        now = _now()
        proj_name = name or title or existing.get("name") or project_id
        data = {
            **existing,
            "id": project_id,
            "name": proj_name,
            "title": proj_name,
            "aspect_ratio": aspect_ratio,
            "fps": fps,
            "width": width,
            "height": height,
            "duration": float(duration),
            "revision_index": int(existing.get("revision_index") or 0),
            "created_at": float(existing.get("created_at") or now),
            "updated_at": now,
        }
        if timeline is not None:
            data["timeline"] = timeline
            data["timeline_json"] = json.dumps(timeline)
        else:
            data.setdefault("timeline", {})
            data.setdefault("timeline_json", "{}")
        projects[project_id] = data
        _save(state)
        return dict(data)


def get_project_row(uid: str, project_id: str) -> Optional[Dict[str, Any]]:
    with _LOCK:
        row = _load()["users"].get(uid or "default", {}).get("projects", {}).get(project_id)
        return dict(row) if row else None


def list_project_rows(uid: str) -> List[Dict[str, Any]]:
    with _LOCK:
        rows = list(_load()["users"].get(uid or "default", {}).get("projects", {}).values())
        return sorted(
            (dict(row) for row in rows),
            key=lambda row: float(row.get("updated_at") or 0.0),
            reverse=True,
        )


def delete_project_row(uid: str, project_id: str) -> None:
    with _LOCK:
        state = _load()
        user = _user(state, uid)
        user["projects"].pop(project_id, None)
        for bucket in ("revisions", "assets", "messages", "jobs"):
            user[bucket].pop(project_id, None)
        _save(state)


# ─── Revisions ───────────────────────────────────────────────────────────────


def _revisions(user: Dict[str, Any], project_id: str) -> List[Dict[str, Any]]:
    revisions = user["revisions"].setdefault(project_id, [])
    revisions.sort(key=lambda rev: (int(rev.get("seq") or 0), float(rev.get("created_at") or 0.0)))
    return revisions


def save_timeline_with_revision(
    uid: str,
    project_id: str,
    timeline: Dict[str, Any],
    label: str = "Manual edit",
    summary: Optional[str] = None,
    actor: str = "user",
    record_revision: bool = True,
) -> Dict[str, Any]:
    with _LOCK:
        state = _load()
        user = _user(state, uid)
        projects = user["projects"]
        existing = projects.get(project_id)
        now = _now()
        timeline_str = json.dumps(timeline)
        rev_label = summary or label

        if not existing:
            projects[project_id] = {
                "id": project_id,
                "name": project_id,
                "title": project_id,
                "aspect_ratio": "16:9",
                "fps": 30,
                "width": int(timeline.get("width") or 1920),
                "height": int(timeline.get("height") or 1080),
                "duration": float(timeline.get("duration") or 0.0),
                "timeline": timeline,
                "timeline_json": timeline_str,
                "revision_index": 0,
                "created_at": now,
                "updated_at": now,
            }
            existing = projects[project_id]

        revisions = _revisions(user, project_id)
        current_seq = int(existing.get("revision_index") or 0)

        if record_revision:
            # Drop the redo tail when a new edit lands after an undo.
            revisions[:] = [rev for rev in revisions if int(rev.get("seq") or 0) <= current_seq]
            next_seq = (int(revisions[-1].get("seq") or 0) + 1) if revisions else 1
            revisions.append({
                "seq": next_seq,
                "timeline_json": timeline_str,
                "label": rev_label,
                "summary": rev_label,
                "actor": actor,
                "created_at": now,
            })
            current_seq = next_seq
            if len(revisions) > 50:
                del revisions[: len(revisions) - 50]

        existing.update({
            "timeline": timeline,
            "timeline_json": timeline_str,
            "revision_index": current_seq,
            "duration": float(timeline.get("duration") or 0.0),
            "updated_at": now,
        })
        _save(state)
        return {
            "timeline": timeline,
            "revision_id": current_seq,
            "can_undo": current_seq > 1,
            "can_redo": False,
        }


def undo_project_timeline(uid: str, project_id: str) -> Optional[Dict[str, Any]]:
    with _LOCK:
        state = _load()
        user = _user(state, uid)
        project = user["projects"].get(project_id)
        if not project:
            return None
        current_seq = int(project.get("revision_index") or 0)
        previous = [
            rev for rev in _revisions(user, project_id) if int(rev.get("seq") or 0) < current_seq
        ]
        if not previous:
            return None
        target = previous[-1]
        target_seq = int(target.get("seq") or 0)
        timeline = json.loads(target.get("timeline_json") or "{}")
        project.update({
            "timeline": timeline,
            "timeline_json": target.get("timeline_json") or "{}",
            "revision_index": target_seq,
            "updated_at": _now(),
        })
        _save(state)
        return {
            "timeline": timeline,
            "revision_id": target_seq,
            "summary": target.get("summary") or "",
            "can_undo": len(previous) > 1,
            "can_redo": True,
        }


def redo_project_timeline(uid: str, project_id: str) -> Optional[Dict[str, Any]]:
    with _LOCK:
        state = _load()
        user = _user(state, uid)
        project = user["projects"].get(project_id)
        if not project:
            return None
        current_seq = int(project.get("revision_index") or 0)
        following = [
            rev for rev in _revisions(user, project_id) if int(rev.get("seq") or 0) > current_seq
        ]
        if not following:
            return None
        target = following[0]
        target_seq = int(target.get("seq") or 0)
        timeline = json.loads(target.get("timeline_json") or "{}")
        project.update({
            "timeline": timeline,
            "timeline_json": target.get("timeline_json") or "{}",
            "revision_index": target_seq,
            "updated_at": _now(),
        })
        _save(state)
        return {
            "timeline": timeline,
            "revision_id": target_seq,
            "summary": target.get("summary") or "",
            "can_undo": True,
            "can_redo": len(following) > 1,
        }


def get_revision_counts(uid: str, project_id: str) -> Dict[str, Any]:
    with _LOCK:
        user = _user(_load(), uid)
        project = user["projects"].get(project_id)
        if not project:
            return {"can_undo": False, "can_redo": False, "revision_index": 0}
        current_seq = int(project.get("revision_index") or 0)
        revisions = _revisions(user, project_id)
        return {
            "can_undo": any(int(rev.get("seq") or 0) < current_seq for rev in revisions),
            "can_redo": any(int(rev.get("seq") or 0) > current_seq for rev in revisions),
            "revision_index": current_seq,
        }


# ─── Assets ──────────────────────────────────────────────────────────────────


def upsert_asset(
    uid: str,
    project_id: str,
    asset_id: str,
    filename: str,
    kind: Optional[str] = None,
    path: Optional[str] = None,
    original_name: Optional[str] = None,
    media_type: Optional[str] = None,
    local_path: Optional[str] = None,
    duration: Optional[float] = None,
    width: Optional[int] = None,
    height: Optional[int] = None,
    fps: Optional[float] = None,
    probe_data: Optional[Dict[str, Any]] = None,
    is_derived: bool = False,
    parent_asset_id: Optional[str] = None,
    probe: Optional[Dict[str, Any]] = None,
    transcript: Optional[Dict[str, Any]] = None,
    contact_sheet_url: Optional[str] = None,
) -> Dict[str, Any]:
    with _LOCK:
        state = _load()
        user = _user(state, uid)
        assets = user["assets"].setdefault(project_id, {})
        now = _now()
        probe_payload = probe_data or probe or {}
        media_kind = media_type or kind or "video"
        local = local_path or path or ""
        existing_id = next(
            (key for key, row in assets.items() if row.get("filename") == filename),
            None,
        )
        key = existing_id or asset_id
        existing = assets.get(key) or {}
        data = {
            **existing,
            "id": key,
            "project_id": project_id,
            "filename": filename,
            "original_name": original_name or filename,
            "kind": media_kind,
            "media_type": media_kind,
            "path": local,
            "local_path": local,
            "is_derived": bool(is_derived),
            "parent_asset_id": parent_asset_id,
            "duration": float(duration if duration is not None else (probe_payload.get("duration") or 0.0)),
            "width": int(width if width is not None else (probe_payload.get("width") or 0)),
            "height": int(height if height is not None else (probe_payload.get("height") or 0)),
            "fps": float(fps if fps is not None else (probe_payload.get("fps") or 0.0)),
            "has_audio": bool(probe_payload.get("has_audio", existing.get("has_audio", False))),
            "codec": str(probe_payload.get("codec") or existing.get("codec") or ""),
            "filesize_bytes": int(probe_payload.get("filesize_bytes") or existing.get("filesize_bytes") or 0),
            "probe_json": json.dumps(probe_payload) if probe_payload else existing.get("probe_json"),
            "created_at": float(existing.get("created_at") or now),
        }
        if transcript is not None:
            data["transcript_json"] = json.dumps(transcript)
        if contact_sheet_url is not None:
            data["contact_sheet_url"] = contact_sheet_url
        assets[key] = data
        _save(state)
        return dict(data)


def get_asset_by_filename(uid: str, project_id: str, filename: str) -> Optional[Dict[str, Any]]:
    with _LOCK:
        assets = _user(_load(), uid)["assets"].get(project_id, {})
        for row in assets.values():
            if row.get("filename") == filename:
                return dict(row)
        return None


def list_project_assets(uid: str, project_id: str) -> List[Dict[str, Any]]:
    with _LOCK:
        assets = _user(_load(), uid)["assets"].get(project_id, {})
        return sorted(
            (dict(row) for row in assets.values()),
            key=lambda row: float(row.get("created_at") or 0.0),
        )


def update_asset_transcript(
    uid: str, project_id: str, filename: str, transcript: Dict[str, Any]
) -> None:
    with _LOCK:
        state = _load()
        assets = _user(state, uid)["assets"].setdefault(project_id, {})
        for row in assets.values():
            if row.get("filename") == filename:
                row["transcript_json"] = json.dumps(transcript)
        _save(state)


def update_asset_contact_sheet(
    uid: str, project_id: str, filename: str, contact_sheet_url: str
) -> None:
    with _LOCK:
        state = _load()
        assets = _user(state, uid)["assets"].setdefault(project_id, {})
        for row in assets.values():
            if row.get("filename") == filename:
                row["contact_sheet_url"] = contact_sheet_url
        _save(state)


def delete_asset_row(uid: str, project_id: str, filename: str) -> None:
    with _LOCK:
        state = _load()
        assets = _user(state, uid)["assets"].setdefault(project_id, {})
        for key in [k for k, row in assets.items() if row.get("filename") == filename]:
            assets.pop(key, None)
        _save(state)


# ─── Chat messages ───────────────────────────────────────────────────────────


def append_chat_message(
    uid: str,
    project_id: str,
    role: str,
    content: str,
    plan: Optional[Dict[str, Any]] = None,
    tool_calls: Optional[Dict[str, Any]] = None,
    job_id: Optional[str] = None,
) -> str:
    with _LOCK:
        state = _load()
        user = _user(state, uid)
        messages = user["messages"].setdefault(project_id, [])
        message_id = f"msg_{int(time.time() * 1000)}_{len(messages) + 1}"
        payload = tool_calls if tool_calls is not None else plan
        messages.append({
            "id": message_id,
            "project_id": project_id,
            "role": role,
            "content": content,
            "tool_calls": payload,
            "plan_json": json.dumps(payload) if payload is not None else None,
            "job_id": job_id,
            "created_at": _now(),
        })
        _save(state)
        return message_id


def list_chat_messages(uid: str, project_id: str, limit: int = 100) -> List[Dict[str, Any]]:
    with _LOCK:
        messages = list(_user(_load(), uid)["messages"].get(project_id, []))
        messages.sort(key=lambda row: float(row.get("created_at") or 0.0))
        return [dict(row) for row in messages[-limit:]]


# ─── Jobs ────────────────────────────────────────────────────────────────────


def create_job_row(
    uid: str,
    job_id: str,
    project_id: str,
    kind_or_steps: Any = "pipeline",
) -> None:
    with _LOCK:
        state = _load()
        jobs = _user(state, uid)["jobs"].setdefault(project_id, {})
        now = _now()
        is_list = isinstance(kind_or_steps, list)
        jobs[job_id] = {
            "id": job_id,
            "project_id": project_id,
            "kind": "pipeline" if is_list else str(kind_or_steps),
            "pipeline": kind_or_steps if is_list else None,
            "status": "running",
            "logs_json": "[]",
            "result_json": None,
            "output_asset_id": None,
            "contact_sheet_url": None,
            "error": None,
            "created_at": now,
            "updated_at": now,
        }
        _save(state)


def update_job_row(
    uid: str,
    job_id: str,
    project_id: str,
    status: Optional[str] = None,
    logs: Optional[List[Any]] = None,
    result: Optional[Dict[str, Any]] = None,
    output_asset_id: Optional[str] = None,
    contact_sheet_url: Optional[str] = None,
    error: Optional[str] = None,
) -> None:
    with _LOCK:
        state = _load()
        jobs = _user(state, uid)["jobs"].setdefault(project_id, {})
        row = jobs.setdefault(job_id, {"id": job_id, "project_id": project_id, "created_at": _now()})
        row["updated_at"] = _now()
        if status is not None:
            row["status"] = status
        if logs is not None:
            row["logs_json"] = json.dumps(logs)
        if result is not None:
            row["result_json"] = json.dumps(result)
        if output_asset_id is not None:
            row["output_asset_id"] = output_asset_id
        if contact_sheet_url is not None:
            row["contact_sheet_url"] = contact_sheet_url
        if error is not None:
            row["error"] = error
        _save(state)


def get_job_row(uid: str, project_id: str, job_id: str) -> Optional[Dict[str, Any]]:
    with _LOCK:
        row = _user(_load(), uid)["jobs"].get(project_id, {}).get(job_id)
        return dict(row) if row else None


# ─── Settings ────────────────────────────────────────────────────────────────


def get_all_settings(uid: str) -> Dict[str, str]:
    with _LOCK:
        raw = _user(_load(), uid)["settings"]
        return {str(key): str(value) for key, value in raw.items() if value is not None}


def _mask_value(value: str) -> str:
    if len(value) >= 4:
        return f"****{value[-4:]}"
    return "****"


def get_masked_settings(uid: str) -> Dict[str, Any]:
    raw = get_all_settings(uid)
    out: Dict[str, Any] = {}
    for key, value in raw.items():
        if "key" in key.lower() and value:
            out[key] = _mask_value(value)
            out[f"has_{key}"] = True
        else:
            out[key] = value
    out.setdefault("has_gemini_api_key", False)
    return out


def set_settings(uid: str, updates: Dict[str, Optional[str]]) -> None:
    with _LOCK:
        state = _load()
        settings = _user(state, uid)["settings"]
        for key, value in updates.items():
            if value is None or value == "":
                settings.pop(key, None)
            elif "••••" in str(value) or "****" in str(value):
                # Never overwrite a stored secret with its masked echo from the UI.
                continue
            else:
                settings[key] = str(value)
        _save(state)


def get_setting(uid: str, key: str, default: Optional[str] = None) -> Optional[str]:
    return get_all_settings(uid).get(key, default)
