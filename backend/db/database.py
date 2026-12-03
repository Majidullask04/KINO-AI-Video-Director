"""
SQLite WAL Database & State Machine for KINO-AI-Video-Director.
Single Source of Truth at `backend/data/kino.db`.
"""

import os
import json
import sqlite3
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

DATA_DIR = Path(__file__).resolve().parent.parent / "data"
DB_PATH = DATA_DIR / "kino.db"

_INIT_LOCK = threading.Lock()
_INITIALIZED = False


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def get_connection() -> sqlite3.Connection:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(DB_PATH), check_same_thread=False, timeout=30.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA foreign_keys=ON;")
    return conn


def init_db() -> None:
    global _INITIALIZED
    with _INIT_LOCK:
        if _INITIALIZED and DB_PATH.exists():
            return
        conn = get_connection()
        try:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS projects (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    aspect_ratio TEXT NOT NULL DEFAULT '16:9',
                    fps INTEGER NOT NULL DEFAULT 30,
                    width INTEGER NOT NULL DEFAULT 1920,
                    height INTEGER NOT NULL DEFAULT 1080,
                    timeline_json TEXT NOT NULL DEFAULT '{}',
                    revision_cursor INTEGER NOT NULL DEFAULT 0,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS project_revisions (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    project_id TEXT NOT NULL,
                    label TEXT NOT NULL DEFAULT 'Edit',
                    timeline_json TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
                );

                CREATE TABLE IF NOT EXISTS assets (
                    id TEXT PRIMARY KEY,
                    project_id TEXT NOT NULL,
                    filename TEXT NOT NULL,
                    original_name TEXT NOT NULL,
                    media_type TEXT NOT NULL DEFAULT 'video',
                    duration REAL NOT NULL DEFAULT 0.0,
                    width INTEGER NOT NULL DEFAULT 0,
                    height INTEGER NOT NULL DEFAULT 0,
                    fps REAL NOT NULL DEFAULT 30.0,
                    probe_json TEXT,
                    transcript_json TEXT,
                    is_derived BOOLEAN NOT NULL DEFAULT 0,
                    parent_asset_id TEXT,
                    created_at TEXT NOT NULL,
                    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
                );

                CREATE TABLE IF NOT EXISTS chat_messages (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    project_id TEXT NOT NULL,
                    role TEXT NOT NULL,
                    content TEXT NOT NULL,
                    tool_calls_json TEXT,
                    created_at TEXT NOT NULL,
                    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
                );

                CREATE TABLE IF NOT EXISTS jobs (
                    id TEXT PRIMARY KEY,
                    project_id TEXT NOT NULL,
                    status TEXT NOT NULL DEFAULT 'running',
                    pipeline_json TEXT,
                    logs_json TEXT,
                    output_asset_id TEXT,
                    contact_sheet_url TEXT,
                    error TEXT,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
                );

                CREATE TABLE IF NOT EXISTS settings (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE INDEX IF NOT EXISTS idx_revisions_proj ON project_revisions(project_id, id);
                CREATE INDEX IF NOT EXISTS idx_assets_proj ON assets(project_id, filename);
                CREATE INDEX IF NOT EXISTS idx_chat_proj ON chat_messages(project_id, id);
                CREATE INDEX IF NOT EXISTS idx_jobs_proj ON jobs(project_id, created_at);
                """
            )
            conn.commit()
            _INITIALIZED = True
        finally:
            conn.close()


def default_timeline(project_id: str, width: int = 1920, height: int = 1080, aspect_ratio: str = "16:9", fps: int = 30, duration: float = 12.0) -> Dict[str, Any]:
    return {
        "projectId": project_id,
        "duration": duration,
        "fps": fps,
        "width": width,
        "height": height,
        "aspectRatio": aspect_ratio,
        "background": {"type": "color", "value": "#0B0D10"},
        "tracks": [
            {"id": "track-0", "index": 0, "kind": "text", "name": "T0 Overlays & Text", "locked": False, "muted": False, "hidden": False},
            {"id": "track-1", "index": 1, "kind": "video", "name": "T1 Main Video", "locked": False, "muted": False, "hidden": False},
            {"id": "track-2", "index": 2, "kind": "overlay", "name": "T2 B-Roll & PIP", "locked": False, "muted": False, "hidden": False},
            {"id": "track-3", "index": 3, "kind": "audio", "name": "T3 Master Audio", "locked": False, "muted": False, "hidden": False},
        ],
        "clips": [],
    }


def upsert_project(
    project_id: str,
    name: str,
    aspect_ratio: str = "16:9",
    fps: int = 30,
    width: int = 1920,
    height: int = 1080,
    timeline: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    init_db()
    now = _utc_now()
    conn = get_connection()
    try:
        existing = conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
        if existing:
            tl_str = json.dumps(timeline) if timeline is not None else existing["timeline_json"]
            conn.execute(
                """
                UPDATE projects
                SET name = ?, aspect_ratio = ?, fps = ?, width = ?, height = ?, timeline_json = ?, updated_at = ?
                WHERE id = ?
                """,
                (name, aspect_ratio, fps, width, height, tl_str, now, project_id),
            )
            conn.commit()
            return get_project_row(project_id) or {}

        tl = timeline if timeline is not None else default_timeline(project_id, width, height, aspect_ratio, fps)
        tl_str = json.dumps(tl)
        conn.execute(
            """
            INSERT INTO projects (id, name, aspect_ratio, fps, width, height, timeline_json, revision_cursor, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
            """,
            (project_id, name, aspect_ratio, fps, width, height, tl_str, now, now),
        )
        cur = conn.execute(
            "INSERT INTO project_revisions (project_id, label, timeline_json, created_at) VALUES (?, ?, ?, ?)",
            (project_id, "Initial state", tl_str, now),
        )
        conn.execute("UPDATE projects SET revision_cursor = ? WHERE id = ?", (cur.lastrowid, project_id))
        conn.commit()
        return get_project_row(project_id) or {}
    finally:
        conn.close()


def _row_to_project(row: sqlite3.Row) -> Dict[str, Any]:
    d = dict(row)
    try:
        d["timeline"] = json.loads(d.get("timeline_json") or "{}")
    except Exception:
        d["timeline"] = {}
    return d


def get_project_row(project_id: str) -> Optional[Dict[str, Any]]:
    init_db()
    conn = get_connection()
    try:
        row = conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
        return _row_to_project(row) if row else None
    finally:
        conn.close()


def list_project_rows() -> List[Dict[str, Any]]:
    init_db()
    conn = get_connection()
    try:
        rows = conn.execute("SELECT * FROM projects ORDER BY updated_at DESC").fetchall()
        return [_row_to_project(r) for r in rows]
    finally:
        conn.close()


def delete_project_row(project_id: str) -> None:
    init_db()
    conn = get_connection()
    try:
        conn.execute("DELETE FROM projects WHERE id = ?", (project_id,))
        conn.commit()
    finally:
        conn.close()


def save_timeline_with_revision(
    project_id: str,
    timeline: Dict[str, Any],
    label: str = "Timeline edit",
    record_revision: bool = True,
) -> Dict[str, Any]:
    init_db()
    now = _utc_now()
    tl_str = json.dumps(timeline)
    conn = get_connection()
    try:
        proj = conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
        if not proj:
            upsert_project(
                project_id=project_id,
                name=project_id.replace("-", " ").title(),
                aspect_ratio=timeline.get("aspectRatio", "16:9"),
                fps=int(timeline.get("fps", 30)),
                width=int(timeline.get("width", 1920)),
                height=int(timeline.get("height", 1080)),
                timeline=timeline,
            )
            return get_project_row(project_id) or {}

        cursor_id = int(proj["revision_cursor"] or 0)
        if record_revision:
            # Prune redo tail if user edited after undo
            if cursor_id > 0:
                conn.execute(
                    "DELETE FROM project_revisions WHERE project_id = ? AND id > ?",
                    (project_id, cursor_id),
                )
            cur = conn.execute(
                "INSERT INTO project_revisions (project_id, label, timeline_json, created_at) VALUES (?, ?, ?, ?)",
                (project_id, label, tl_str, now),
            )
            cursor_id = cur.lastrowid

        conn.execute(
            """
            UPDATE projects
            SET timeline_json = ?, aspect_ratio = ?, fps = ?, width = ?, height = ?, revision_cursor = ?, updated_at = ?
            WHERE id = ?
            """,
            (
                tl_str,
                timeline.get("aspectRatio", proj["aspect_ratio"]),
                int(timeline.get("fps", proj["fps"])),
                int(timeline.get("width", proj["width"])),
                int(timeline.get("height", proj["height"])),
                cursor_id,
                now,
                project_id,
            ),
        )
        conn.commit()
        return get_project_row(project_id) or {}
    finally:
        conn.close()


def undo_project_timeline(project_id: str) -> Dict[str, Any]:
    init_db()
    conn = get_connection()
    try:
        proj = conn.execute("SELECT revision_cursor, timeline_json FROM projects WHERE id = ?", (project_id,)).fetchone()
        if not proj:
            raise ValueError(f"Project '{project_id}' not found")
        cursor_id = int(proj["revision_cursor"] or 0)
        prev_rev = conn.execute(
            "SELECT * FROM project_revisions WHERE project_id = ? AND id < ? ORDER BY id DESC LIMIT 1",
            (project_id, cursor_id),
        ).fetchone()
        if not prev_rev:
            return {"changed": False, "timeline": json.loads(proj["timeline_json"]), **get_revision_counts(project_id)}

        tl = json.loads(prev_rev["timeline_json"])
        conn.execute(
            "UPDATE projects SET timeline_json = ?, aspect_ratio = ?, width = ?, height = ?, revision_cursor = ?, updated_at = ? WHERE id = ?",
            (
                prev_rev["timeline_json"],
                tl.get("aspectRatio", "16:9"),
                int(tl.get("width", 1920)),
                int(tl.get("height", 1080)),
                prev_rev["id"],
                _utc_now(),
                project_id,
            ),
        )
        conn.commit()
        return {"changed": True, "label": prev_rev["label"], "timeline": tl, **get_revision_counts(project_id)}
    finally:
        conn.close()


def redo_project_timeline(project_id: str) -> Dict[str, Any]:
    init_db()
    conn = get_connection()
    try:
        proj = conn.execute("SELECT revision_cursor, timeline_json FROM projects WHERE id = ?", (project_id,)).fetchone()
        if not proj:
            raise ValueError(f"Project '{project_id}' not found")
        cursor_id = int(proj["revision_cursor"] or 0)
        next_rev = conn.execute(
            "SELECT * FROM project_revisions WHERE project_id = ? AND id > ? ORDER BY id ASC LIMIT 1",
            (project_id, cursor_id),
        ).fetchone()
        if not next_rev:
            return {"changed": False, "timeline": json.loads(proj["timeline_json"]), **get_revision_counts(project_id)}

        tl = json.loads(next_rev["timeline_json"])
        conn.execute(
            "UPDATE projects SET timeline_json = ?, aspect_ratio = ?, width = ?, height = ?, revision_cursor = ?, updated_at = ? WHERE id = ?",
            (
                next_rev["timeline_json"],
                tl.get("aspectRatio", "16:9"),
                int(tl.get("width", 1920)),
                int(tl.get("height", 1080)),
                next_rev["id"],
                _utc_now(),
                project_id,
            ),
        )
        conn.commit()
        return {"changed": True, "label": next_rev["label"], "timeline": tl, **get_revision_counts(project_id)}
    finally:
        conn.close()


def get_revision_counts(project_id: str) -> Dict[str, Any]:
    init_db()
    conn = get_connection()
    try:
        proj = conn.execute("SELECT revision_cursor FROM projects WHERE id = ?", (project_id,)).fetchone()
        cursor_id = int(proj["revision_cursor"] or 0) if proj else 0
        total = conn.execute("SELECT COUNT(*) FROM project_revisions WHERE project_id = ?", (project_id,)).fetchone()[0]
        can_undo = conn.execute("SELECT COUNT(*) FROM project_revisions WHERE project_id = ? AND id < ?", (project_id, cursor_id)).fetchone()[0] > 0
        can_redo = conn.execute("SELECT COUNT(*) FROM project_revisions WHERE project_id = ? AND id > ?", (project_id, cursor_id)).fetchone()[0] > 0
        return {"revision_count": total, "can_undo": can_undo, "can_redo": can_redo}
    finally:
        conn.close()


def upsert_asset(
    asset_id: str,
    project_id: str,
    filename: str,
    original_name: str,
    media_type: str,
    duration: float,
    width: int,
    height: int,
    fps: float,
    probe_data: Optional[Dict[str, Any]] = None,
    transcript_data: Optional[Dict[str, Any]] = None,
    is_derived: bool = False,
    parent_asset_id: Optional[str] = None,
) -> Dict[str, Any]:
    init_db()
    now = _utc_now()
    conn = get_connection()
    try:
        existing = conn.execute(
            "SELECT id FROM assets WHERE project_id = ? AND filename = ?",
            (project_id, filename),
        ).fetchone()
        probe_str = json.dumps(probe_data) if probe_data is not None else None
        trans_str = json.dumps(transcript_data) if transcript_data is not None else None

        if existing:
            conn.execute(
                """
                UPDATE assets
                SET media_type = ?, duration = ?, width = ?, height = ?, fps = ?,
                    probe_json = COALESCE(?, probe_json),
                    transcript_json = COALESCE(?, transcript_json)
                WHERE id = ?
                """,
                (media_type, duration, width, height, fps, probe_str, trans_str, existing["id"]),
            )
            aid = existing["id"]
        else:
            conn.execute(
                """
                INSERT INTO assets (id, project_id, filename, original_name, media_type, duration, width, height, fps, probe_json, transcript_json, is_derived, parent_asset_id, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    asset_id,
                    project_id,
                    filename,
                    original_name,
                    media_type,
                    duration,
                    width,
                    height,
                    fps,
                    probe_str,
                    trans_str,
                    1 if is_derived else 0,
                    parent_asset_id,
                    now,
                ),
            )
            aid = asset_id
        conn.commit()
        row = conn.execute("SELECT * FROM assets WHERE id = ?", (aid,)).fetchone()
        return _row_to_asset(row, project_id) if row else {}
    finally:
        conn.close()


def _row_to_asset(row: sqlite3.Row, project_id: str) -> Dict[str, Any]:
    d = dict(row)
    d["is_derived"] = bool(d.get("is_derived"))
    d["url"] = f"/api/projects/{project_id}/assets/{d['filename']}"
    d["video_url"] = d["url"]
    d["has_video"] = d.get("media_type") in ("video", "image")
    d["has_audio"] = d.get("media_type") in ("audio",) or bool((json.loads(d["probe_json"]) if d.get("probe_json") else {}).get("audio"))
    try:
        d["probe"] = json.loads(d["probe_json"]) if d.get("probe_json") else None
    except Exception:
        d["probe"] = None
    try:
        d["transcript"] = json.loads(d["transcript_json"]) if d.get("transcript_json") else None
    except Exception:
        d["transcript"] = None
    return d


def get_asset_by_filename(project_id: str, filename: str) -> Optional[Dict[str, Any]]:
    init_db()
    conn = get_connection()
    try:
        row = conn.execute(
            "SELECT * FROM assets WHERE project_id = ? AND filename = ?",
            (project_id, filename),
        ).fetchone()
        return _row_to_asset(row, project_id) if row else None
    finally:
        conn.close()


def list_project_assets(project_id: str) -> List[Dict[str, Any]]:
    init_db()
    conn = get_connection()
    try:
        rows = conn.execute(
            "SELECT * FROM assets WHERE project_id = ? ORDER BY created_at ASC",
            (project_id,),
        ).fetchall()
        return [_row_to_asset(r, project_id) for r in rows]
    finally:
        conn.close()


def update_asset_transcript(project_id: str, filename: str, transcript: Dict[str, Any]) -> None:
    init_db()
    conn = get_connection()
    try:
        conn.execute(
            "UPDATE assets SET transcript_json = ? WHERE project_id = ? AND filename = ?",
            (json.dumps(transcript), project_id, filename),
        )
        conn.commit()
    finally:
        conn.close()


def delete_asset_row(project_id: str, filename_or_id: str) -> None:
    init_db()
    conn = get_connection()
    try:
        conn.execute(
            "DELETE FROM assets WHERE project_id = ? AND (id = ? OR filename = ?)",
            (project_id, filename_or_id, filename_or_id),
        )
        conn.commit()
    finally:
        conn.close()


def append_chat_message(
    project_id: str,
    role: str,
    content: str,
    tool_calls: Optional[Any] = None,
) -> Dict[str, Any]:
    init_db()
    now = _utc_now()
    tc_str = json.dumps(tool_calls) if tool_calls is not None else None
    conn = get_connection()
    try:
        cur = conn.execute(
            "INSERT INTO chat_messages (project_id, role, content, tool_calls_json, created_at) VALUES (?, ?, ?, ?, ?)",
            (project_id, role, content, tc_str, now),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM chat_messages WHERE id = ?", (cur.lastrowid,)).fetchone()
        d = dict(row) if row else {}
        if d.get("tool_calls_json"):
            try:
                d["tool_calls"] = json.loads(d["tool_calls_json"])
            except Exception:
                d["tool_calls"] = None
        return d
    finally:
        conn.close()


def list_chat_messages(project_id: str) -> List[Dict[str, Any]]:
    init_db()
    conn = get_connection()
    try:
        rows = conn.execute(
            "SELECT * FROM chat_messages WHERE project_id = ? ORDER BY id ASC",
            (project_id,),
        ).fetchall()
        out = []
        for r in rows:
            d = dict(r)
            if d.get("tool_calls_json"):
                try:
                    d["tool_calls"] = json.loads(d["tool_calls_json"])
                except Exception:
                    d["tool_calls"] = None
            out.append(d)
        return out
    finally:
        conn.close()


def create_job_row(job_id: str, project_id: str, pipeline: Any) -> None:
    init_db()
    now = _utc_now()
    conn = get_connection()
    try:
        conn.execute(
            """
            INSERT INTO jobs (id, project_id, status, pipeline_json, logs_json, created_at, updated_at)
            VALUES (?, ?, 'running', ?, '[]', ?, ?)
            """,
            (job_id, project_id, json.dumps(pipeline), now, now),
        )
        conn.commit()
    finally:
        conn.close()


def update_job_row(
    job_id: str,
    status: str,
    logs: Optional[List[Dict[str, Any]]] = None,
    output_asset_id: Optional[str] = None,
    contact_sheet_url: Optional[str] = None,
    error: Optional[str] = None,
) -> None:
    init_db()
    conn = get_connection()
    try:
        conn.execute(
            """
            UPDATE jobs
            SET status = ?,
                logs_json = COALESCE(?, logs_json),
                output_asset_id = COALESCE(?, output_asset_id),
                contact_sheet_url = COALESCE(?, contact_sheet_url),
                error = COALESCE(?, error),
                updated_at = ?
            WHERE id = ?
            """,
            (
                status,
                json.dumps(logs) if logs is not None else None,
                output_asset_id,
                contact_sheet_url,
                error,
                _utc_now(),
                job_id,
            ),
        )
        conn.commit()
    finally:
        conn.close()


def get_job_row(job_id: str) -> Optional[Dict[str, Any]]:
    init_db()
    conn = get_connection()
    try:
        row = conn.execute("SELECT * FROM jobs WHERE id = ?", (job_id,)).fetchone()
        return dict(row) if row else None
    finally:
        conn.close()


def get_all_settings() -> Dict[str, str]:
    init_db()
    conn = get_connection()
    try:
        rows = conn.execute("SELECT key, value FROM settings").fetchall()
        return {r["key"]: r["value"] for r in rows}
    finally:
        conn.close()


def get_setting(key: str, default: str = "") -> str:
    return get_all_settings().get(key, default)


def _mask_secret(val: str) -> str:
    v = (val or "").strip()
    if len(v) <= 8:
        return "••••" if v else ""
    return f"{v[:4]}••••{v[-4:]}"


def get_masked_settings() -> Dict[str, Any]:
    raw = get_all_settings()
    secret_keys = {"gemini_api_key", "openai_api_key", "anthropic_api_key", "groq_api_key", "openrouter_api_key"}
    masked: Dict[str, Any] = {}
    for k, v in raw.items():
        if k in secret_keys:
            masked[k] = _mask_secret(v)
            masked[f"has_{k}"] = bool(v.strip())
        else:
            masked[k] = v
    masked.setdefault("active_provider", "gemini")
    masked.setdefault("active_model", "gemini-3.8-flash")
    return masked


def set_settings(updates: Dict[str, Any]) -> Dict[str, Any]:
    init_db()
    now = _utc_now()
    conn = get_connection()
    try:
        for k, v in updates.items():
            if v is None:
                continue
            val_str = str(v)
            # Don't overwrite a real key with a masked placeholder
            if "••••" in val_str:
                continue
            conn.execute(
                """
                INSERT INTO settings (key, value, updated_at)
                VALUES (?, ?, ?)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
                """,
                (k, val_str, now),
            )
        conn.commit()
        return get_masked_settings()
    finally:
        conn.close()
