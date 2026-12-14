"""
Firebase Admin Auth Middleware & Cloud Firestore Persistence Layer for KINO.

All structured data is scoped strictly under `users/{uid}/...`:
- `users/{uid}/settings/config`
- `users/{uid}/projects/{projectId}`
- `users/{uid}/projects/{projectId}/revisions/{revId}`
- `users/{uid}/projects/{projectId}/assets/{assetId}`
- `users/{uid}/projects/{projectId}/messages/{msgId}`
- `users/{uid}/projects/{projectId}/jobs/{jobId}`
"""

import os
import json
import uuid
import time
import logging
import functools
from typing import Any, Callable, Dict, List, Optional

from dotenv import load_dotenv
from fastapi import Header, HTTPException, Query
import firebase_admin
from firebase_admin import auth as fb_auth
from firebase_admin import credentials, firestore

from backend.db import local_store

logger = logging.getLogger("kino.db.firebase")

_firebase_initialized = False


# ─── Local desktop mode ──────────────────────────────────────────────────────


def firebase_credentials_configured() -> bool:
    """True when Firebase Admin has real service-account credentials on disk.

    A bare `FIREBASE_PROJECT_ID` is not enough: ID-token verification and
    Firestore both need credentials, so the Desktop shell treats that as
    "cloud unavailable" and keeps working on local disk state instead. Do not
    probe `firebase_admin._apps` here — `init_firebase()` may have created an
    app from a project id alone, and that app cannot authenticate anything.
    """
    sa_path = (
        os.environ.get("FIREBASE_SERVICE_ACCOUNT_PATH")
        or os.environ.get("GOOGLE_APPLICATION_CREDENTIALS")
        or ""
    ).strip()
    return bool(sa_path and os.path.isfile(os.path.expanduser(sa_path)))


def is_local_mode() -> bool:
    """Resolves whether auth/persistence may use the local desktop fallback.

    `KINO_LOCAL_MODE=1` forces it (the Electron shell always sets this) and
    `KINO_LOCAL_MODE=0` forces cloud-only. When unset, a machine with no
    Firebase credentials automatically behaves as a local desktop install so
    `python -m uvicorn backend.main:app` works out of the box.
    """
    flag = (os.environ.get("KINO_LOCAL_MODE") or "").strip().lower()
    if flag in ("1", "true", "yes", "on"):
        return True
    if flag in ("0", "false", "no", "off"):
        return False
    return not firebase_credentials_configured()


def _local_fallback(fn: Callable) -> Callable:
    """Delegates persistence to the JSON store whenever cloud mode is inactive."""

    @functools.wraps(fn)
    def wrapper(*args, **kwargs):
        if is_local_mode():
            local_fn = getattr(local_store, fn.__name__)
            return local_fn(*args, **kwargs)
        try:
            return fn(*args, **kwargs)
        except RuntimeError as exc:
            # Firebase configured at import time but client creation failed
            # (offline machine, revoked service account): degrade gracefully.
            if "not initialized" in str(exc):
                logger.warning("Firestore unavailable, using local store: %s", exc)
                return getattr(local_store, fn.__name__)(*args, **kwargs)
            raise

    return wrapper


def init_firebase() -> Optional[firebase_admin.App]:
    """Initializes Firebase Admin SDK idempotently from env credentials."""
    global _firebase_initialized
    if firebase_admin._apps:
        _firebase_initialized = True
        return firebase_admin.get_app()

    # Load backend/.env and repo-root .env if present
    load_dotenv(os.path.join(os.path.dirname(__file__), "..", ".env"), override=False)
    load_dotenv(override=False)

    sa_path = (
        os.environ.get("FIREBASE_SERVICE_ACCOUNT_PATH")
        or os.environ.get("GOOGLE_APPLICATION_CREDENTIALS")
        or ""
    ).strip()

    project_id = (
        os.environ.get("FIREBASE_PROJECT_ID")
        or os.environ.get("NEXT_PUBLIC_FIREBASE_PROJECT_ID")
        or ""
    ).strip()

    try:
        if sa_path and os.path.isfile(sa_path):
            cred = credentials.Certificate(sa_path)
            opts = {"projectId": project_id} if project_id else None
            app = firebase_admin.initialize_app(cred, options=opts)
            _firebase_initialized = True
            logger.info("Firebase Admin SDK initialized with service account: %s", sa_path)
            return app

        if project_id:
            app = firebase_admin.initialize_app(options={"projectId": project_id})
            _firebase_initialized = True
            logger.info("Firebase Admin SDK initialized with projectId: %s", project_id)
            return app

        logger.warning(
            "Firebase credentials not configured (FIREBASE_SERVICE_ACCOUNT_PATH / "
            "GOOGLE_APPLICATION_CREDENTIALS / FIREBASE_PROJECT_ID). "
            "Protected routes will reject requests until configured."
        )
        return None
    except Exception as exc:
        logger.warning("Firebase Admin initialization deferred: %s", exc)
        return None


def get_firestore_client():
    """Returns a Cloud Firestore client, initializing Firebase if needed."""
    if not firebase_admin._apps:
        init_firebase()
    if not firebase_admin._apps:
        raise RuntimeError(
            "Firebase Admin SDK is not initialized. Set FIREBASE_SERVICE_ACCOUNT_PATH "
            "or GOOGLE_APPLICATION_CREDENTIALS in backend/.env."
        )
    return firestore.client()


def get_current_user(authorization: Optional[str] = Header(None)) -> str:
    """
    FastAPI dependency that verifies `Authorization: Bearer <idToken>`
    via `firebase_admin.auth.verify_id_token()` and returns the user's `uid`.

    In local desktop mode (`KINO_LOCAL_MODE=1`, or no Firebase credentials) a
    missing token resolves to the single local user `"default"`. A *present*
    token is still fully verified, so cloud sessions never silently downgrade.
    """
    if not authorization or not authorization.startswith("Bearer "):
        if is_local_mode():
            return "default"
        raise HTTPException(
            status_code=401,
            detail="Missing or invalid Authorization header (expected Bearer <token>)",
        )

    token = authorization[len("Bearer "):].strip()
    if not token:
        if is_local_mode():
            return "default"
        raise HTTPException(status_code=401, detail="Empty Firebase ID token")

    if not firebase_admin._apps:
        init_firebase()

    try:
        decoded = fb_auth.verify_id_token(token)
    except Exception as exc:
        # Local desktop mode is single-user: unauthenticated requests already
        # resolve to "default", so a stale/expired browser token must not lock
        # the operator out when the machine has no Firebase credentials.
        if is_local_mode() and not firebase_credentials_configured():
            logger.info("Ignoring unverifiable Firebase token in local mode: %s", exc)
            return "default"
        raise HTTPException(
            status_code=401,
            detail=f"Invalid or expired Firebase ID token: {exc}",
        )

    uid = decoded.get("uid") or decoded.get("sub")
    if not uid or not isinstance(uid, str):
        raise HTTPException(status_code=401, detail="Token missing uid claim")
    return uid


def get_current_user_media(
    authorization: Optional[str] = Header(None),
    token: Optional[str] = Query(None),
) -> str:
    """Auth dependency for <video>/<img> asset URLs: accepts Bearer header or ?token=<idToken>."""
    if authorization and authorization.startswith("Bearer "):
        return get_current_user(authorization=authorization)
    if token:
        return get_current_user(authorization=f"Bearer {token}")
    if is_local_mode():
        return "default"
    raise HTTPException(status_code=401, detail="Missing Firebase ID token for media asset")


def _now() -> float:
    return time.time()


def _user_doc(db, uid: str):
    return db.collection("users").document(uid)


def _project_doc(db, uid: str, project_id: str):
    return _user_doc(db, uid).collection("projects").document(project_id)


def _delete_subcollection(col_ref, batch_size: int = 100) -> None:
    """Deletes all documents in a Firestore subcollection."""
    docs = list(col_ref.limit(batch_size).stream())
    while docs:
        for d in docs:
            d.reference.delete()
        if len(docs) < batch_size:
            break
        docs = list(col_ref.limit(batch_size).stream())


# ─── Projects ────────────────────────────────────────────────────────────────


@_local_fallback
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
    db = get_firestore_client()
    now = _now()
    ref = _project_doc(db, uid, project_id)
    snap = ref.get()
    proj_name = name or title or project_id
    timeline_str = json.dumps(timeline or {})

    if snap.exists:
        existing = snap.to_dict() or {}
        updates: Dict[str, Any] = {
            "name": proj_name,
            "title": proj_name,
            "aspect_ratio": aspect_ratio,
            "fps": fps,
            "width": width,
            "height": height,
            "duration": float(duration),
            "updated_at": now,
        }
        if timeline is not None:
            updates["timeline_json"] = timeline_str
            updates["timeline"] = timeline
        ref.update(updates)
        merged = {**existing, **updates, "id": project_id}
        return merged

    data = {
        "id": project_id,
        "name": proj_name,
        "title": proj_name,
        "aspect_ratio": aspect_ratio,
        "fps": fps,
        "width": width,
        "height": height,
        "duration": float(duration),
        "timeline": timeline or {},
        "timeline_json": timeline_str,
        "revision_index": 0,
        "created_at": now,
        "updated_at": now,
    }
    ref.set(data)
    return data


@_local_fallback
def get_project_row(uid: str, project_id: str) -> Optional[Dict[str, Any]]:
    db = get_firestore_client()
    snap = _project_doc(db, uid, project_id).get()
    if not snap.exists:
        return None
    data = snap.to_dict() or {}
    data.setdefault("id", snap.id)
    return data


@_local_fallback
def list_project_rows(uid: str) -> List[Dict[str, Any]]:
    db = get_firestore_client()
    snaps = _user_doc(db, uid).collection("projects").stream()
    rows: List[Dict[str, Any]] = []
    for s in snaps:
        d = s.to_dict() or {}
        d.setdefault("id", s.id)
        rows.append(d)
    rows.sort(key=lambda r: float(r.get("updated_at") or 0.0), reverse=True)
    return rows


@_local_fallback
def delete_project_row(uid: str, project_id: str) -> None:
    db = get_firestore_client()
    proj_ref = _project_doc(db, uid, project_id)
    for sub in ("revisions", "assets", "messages", "jobs"):
        _delete_subcollection(proj_ref.collection(sub))
    proj_ref.delete()


# ─── Revisions (Undo / Redo) ──────────────────────────────────────────────────


def _list_revisions_ordered(proj_ref) -> List[Dict[str, Any]]:
    snaps = proj_ref.collection("revisions").stream()
    revs: List[Dict[str, Any]] = []
    for s in snaps:
        d = s.to_dict() or {}
        d["_doc_id"] = s.id
        revs.append(d)
    revs.sort(key=lambda r: (int(r.get("seq") or 0), float(r.get("created_at") or 0.0)))
    return revs


@_local_fallback
def save_timeline_with_revision(
    uid: str,
    project_id: str,
    timeline: Dict[str, Any],
    label: str = "Manual edit",
    summary: Optional[str] = None,
    actor: str = "user",
    record_revision: bool = True,
) -> Dict[str, Any]:
    db = get_firestore_client()
    now = _now()
    proj_ref = _project_doc(db, uid, project_id)
    snap = proj_ref.get()
    timeline_str = json.dumps(timeline)
    rev_label = summary or label

    if not snap.exists:
        proj_ref.set({
            "id": project_id,
            "name": project_id,
            "title": project_id,
            "aspect_ratio": "16:9",
            "fps": 30,
            "duration": float(timeline.get("duration") or 0.0),
            "timeline": timeline,
            "timeline_json": timeline_str,
            "revision_index": 0,
            "created_at": now,
            "updated_at": now,
        })
        cur_idx = 0
    else:
        cur_idx = int((snap.to_dict() or {}).get("revision_index") or 0)

    if not record_revision:
        proj_ref.update({
            "timeline": timeline,
            "timeline_json": timeline_str,
            "duration": float(timeline.get("duration") or 0.0),
            "updated_at": now,
        })
        return {"timeline": timeline, "revision_id": cur_idx}

    revs = _list_revisions_ordered(proj_ref)
    if cur_idx > 0:
        for r in revs:
            if int(r.get("seq") or 0) > cur_idx:
                proj_ref.collection("revisions").document(r["_doc_id"]).delete()
        revs = [r for r in revs if int(r.get("seq") or 0) <= cur_idx]

    next_seq = (int(revs[-1].get("seq") or 0) + 1) if revs else 1
    rev_id = f"rev_{next_seq:08d}"
    proj_ref.collection("revisions").document(rev_id).set({
        "seq": next_seq,
        "timeline_json": timeline_str,
        "label": rev_label,
        "summary": rev_label,
        "actor": actor,
        "created_at": now,
    })

    proj_ref.update({
        "timeline": timeline,
        "timeline_json": timeline_str,
        "revision_index": next_seq,
        "duration": float(timeline.get("duration") or 0.0),
        "updated_at": now,
    })

    if len(revs) + 1 > 50:
        to_trim = (len(revs) + 1) - 50
        for old in revs[:to_trim]:
            proj_ref.collection("revisions").document(old["_doc_id"]).delete()

    return {
        "timeline": timeline,
        "revision_id": next_seq,
        "can_undo": next_seq > 1,
        "can_redo": False,
    }


@_local_fallback
def undo_project_timeline(uid: str, project_id: str) -> Optional[Dict[str, Any]]:
    db = get_firestore_client()
    proj_ref = _project_doc(db, uid, project_id)
    snap = proj_ref.get()
    if not snap.exists:
        return None
    cur_idx = int((snap.to_dict() or {}).get("revision_index") or 0)
    revs = _list_revisions_ordered(proj_ref)
    prev_revs = [r for r in revs if int(r.get("seq") or 0) < cur_idx]
    if not prev_revs:
        return None
    target = prev_revs[-1]
    target_seq = int(target.get("seq") or 0)
    timeline = json.loads(target.get("timeline_json") or "{}")
    proj_ref.update({
        "timeline_json": target.get("timeline_json") or "{}",
        "revision_index": target_seq,
        "updated_at": _now(),
    })
    return {
        "timeline": timeline,
        "revision_id": target_seq,
        "summary": target.get("summary") or "",
        "can_undo": len(prev_revs) > 1,
        "can_redo": True,
    }


@_local_fallback
def redo_project_timeline(uid: str, project_id: str) -> Optional[Dict[str, Any]]:
    db = get_firestore_client()
    proj_ref = _project_doc(db, uid, project_id)
    snap = proj_ref.get()
    if not snap.exists:
        return None
    cur_idx = int((snap.to_dict() or {}).get("revision_index") or 0)
    revs = _list_revisions_ordered(proj_ref)
    next_revs = [r for r in revs if int(r.get("seq") or 0) > cur_idx]
    if not next_revs:
        return None
    target = next_revs[0]
    target_seq = int(target.get("seq") or 0)
    timeline = json.loads(target.get("timeline_json") or "{}")
    proj_ref.update({
        "timeline_json": target.get("timeline_json") or "{}",
        "revision_index": target_seq,
        "updated_at": _now(),
    })
    return {
        "timeline": timeline,
        "revision_id": target_seq,
        "summary": target.get("summary") or "",
        "can_undo": True,
        "can_redo": len(next_revs) > 1,
    }


@_local_fallback
def get_revision_counts(uid: str, project_id: str) -> Dict[str, Any]:
    db = get_firestore_client()
    proj_ref = _project_doc(db, uid, project_id)
    snap = proj_ref.get()
    if not snap.exists:
        return {"can_undo": False, "can_redo": False, "revision_index": 0}
    cur_idx = int((snap.to_dict() or {}).get("revision_index") or 0)
    revs = _list_revisions_ordered(proj_ref)
    prev_count = sum(1 for r in revs if int(r.get("seq") or 0) < cur_idx)
    next_count = sum(1 for r in revs if int(r.get("seq") or 0) > cur_idx)
    return {
        "can_undo": prev_count > 0,
        "can_redo": next_count > 0,
        "revision_index": cur_idx,
    }


# ─── Assets & Transcripts ─────────────────────────────────────────────────────


@_local_fallback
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
    db = get_firestore_client()
    now = _now()
    p = probe_data or probe or {}
    m_type = media_type or kind or "video"
    l_path = local_path or path or ""
    orig = original_name or filename
    dur_val = float(duration if duration is not None else (p.get("duration") or 0.0))
    w_val = int(width if width is not None else (p.get("width") or 0))
    h_val = int(height if height is not None else (p.get("height") or 0))
    fps_val = float(fps if fps is not None else (p.get("fps") or 0.0))
    assets_col = _project_doc(db, uid, project_id).collection("assets")

    existing_snaps = list(assets_col.where("filename", "==", filename).limit(1).stream())
    if existing_snaps:
        doc_ref = existing_snaps[0].reference
        existing = existing_snaps[0].to_dict() or {}
        updates: Dict[str, Any] = {
            "kind": m_type,
            "media_type": m_type,
            "original_name": orig,
            "path": l_path,
            "local_path": l_path,
            "is_derived": is_derived,
            "parent_asset_id": parent_asset_id,
            "duration": dur_val or float(existing.get("duration") or 0.0),
            "width": w_val or int(existing.get("width") or 0),
            "height": h_val or int(existing.get("height") or 0),
            "fps": fps_val or float(existing.get("fps") or 0.0),
            "has_audio": bool(p.get("has_audio", existing.get("has_audio", False))),
            "codec": str(p.get("codec") or existing.get("codec") or ""),
            "filesize_bytes": int(p.get("filesize_bytes") or existing.get("filesize_bytes") or 0),
            "probe_json": json.dumps(p) if p else existing.get("probe_json"),
        }
        if transcript is not None:
            updates["transcript_json"] = json.dumps(transcript)
        if contact_sheet_url is not None:
            updates["contact_sheet_url"] = contact_sheet_url
        doc_ref.update(updates)
        return {**existing, **updates, "id": doc_ref.id, "project_id": project_id, "filename": filename}

    data = {
        "id": asset_id,
        "project_id": project_id,
        "filename": filename,
        "original_name": orig,
        "kind": m_type,
        "media_type": m_type,
        "path": l_path,
        "local_path": l_path,
        "is_derived": is_derived,
        "parent_asset_id": parent_asset_id,
        "duration": dur_val,
        "width": w_val,
        "height": h_val,
        "fps": fps_val,
        "has_audio": bool(p.get("has_audio", False)),
        "codec": str(p.get("codec") or ""),
        "filesize_bytes": int(p.get("filesize_bytes") or 0),
        "probe_json": json.dumps(p) if p else None,
        "transcript_json": json.dumps(transcript) if transcript is not None else None,
        "contact_sheet_url": contact_sheet_url,
        "created_at": now,
    }
    assets_col.document(asset_id).set(data)
    return data


@_local_fallback
def get_asset_by_filename(uid: str, project_id: str, filename: str) -> Optional[Dict[str, Any]]:
    db = get_firestore_client()
    snaps = list(
        _project_doc(db, uid, project_id)
        .collection("assets")
        .where("filename", "==", filename)
        .limit(1)
        .stream()
    )
    if not snaps:
        return None
    d = snaps[0].to_dict() or {}
    d.setdefault("id", snaps[0].id)
    return d


@_local_fallback
def list_project_assets(uid: str, project_id: str) -> List[Dict[str, Any]]:
    db = get_firestore_client()
    snaps = _project_doc(db, uid, project_id).collection("assets").stream()
    rows: List[Dict[str, Any]] = []
    for s in snaps:
        d = s.to_dict() or {}
        d.setdefault("id", s.id)
        rows.append(d)
    rows.sort(key=lambda r: float(r.get("created_at") or 0.0))
    return rows


@_local_fallback
def update_asset_transcript(
    uid: str, project_id: str, filename: str, transcript: Dict[str, Any]
) -> None:
    db = get_firestore_client()
    assets_col = _project_doc(db, uid, project_id).collection("assets")
    snaps = list(assets_col.where("filename", "==", filename).limit(1).stream())
    if snaps:
        snaps[0].reference.update({"transcript_json": json.dumps(transcript)})


@_local_fallback
def update_asset_contact_sheet(
    uid: str, project_id: str, filename: str, contact_sheet_url: str
) -> None:
    db = get_firestore_client()
    assets_col = _project_doc(db, uid, project_id).collection("assets")
    snaps = list(assets_col.where("filename", "==", filename).limit(1).stream())
    if snaps:
        snaps[0].reference.update({"contact_sheet_url": contact_sheet_url})


@_local_fallback
def delete_asset_row(uid: str, project_id: str, filename: str) -> None:
    db = get_firestore_client()
    assets_col = _project_doc(db, uid, project_id).collection("assets")
    for s in assets_col.where("filename", "==", filename).stream():
        s.reference.delete()


# ─── Chat Messages ────────────────────────────────────────────────────────────


@_local_fallback
def append_chat_message(
    uid: str,
    project_id: str,
    role: str,
    content: str,
    plan: Optional[Dict[str, Any]] = None,
    tool_calls: Optional[Dict[str, Any]] = None,
    job_id: Optional[str] = None,
) -> str:
    db = get_firestore_client()
    msg_id = f"msg_{uuid.uuid4().hex[:12]}"
    payload = tool_calls if tool_calls is not None else plan
    _project_doc(db, uid, project_id).collection("messages").document(msg_id).set({
        "id": msg_id,
        "project_id": project_id,
        "role": role,
        "content": content,
        "tool_calls": payload,
        "plan_json": json.dumps(payload) if payload is not None else None,
        "job_id": job_id,
        "created_at": _now(),
    })
    return msg_id


@_local_fallback
def list_chat_messages(uid: str, project_id: str, limit: int = 100) -> List[Dict[str, Any]]:
    db = get_firestore_client()
    snaps = _project_doc(db, uid, project_id).collection("messages").stream()
    rows: List[Dict[str, Any]] = []
    for s in snaps:
        d = s.to_dict() or {}
        d.setdefault("id", s.id)
        rows.append(d)
    rows.sort(key=lambda r: float(r.get("created_at") or 0.0))
    return rows[-limit:]


# ─── Jobs ─────────────────────────────────────────────────────────────────────


@_local_fallback
def create_job_row(
    uid: str,
    job_id: str,
    project_id: str,
    kind_or_steps: Any = "pipeline",
) -> None:
    db = get_firestore_client()
    now = _now()
    is_list = isinstance(kind_or_steps, list)
    _project_doc(db, uid, project_id).collection("jobs").document(job_id).set({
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
    })


@_local_fallback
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
    db = get_firestore_client()
    updates: Dict[str, Any] = {"updated_at": _now()}
    if status is not None:
        updates["status"] = status
    if logs is not None:
        updates["logs_json"] = json.dumps(logs)
    if result is not None:
        updates["result_json"] = json.dumps(result)
    if output_asset_id is not None:
        updates["output_asset_id"] = output_asset_id
    if contact_sheet_url is not None:
        updates["contact_sheet_url"] = contact_sheet_url
    if error is not None:
        updates["error"] = error
    _project_doc(db, uid, project_id).collection("jobs").document(job_id).set(updates, merge=True)


@_local_fallback
def get_job_row(uid: str, project_id: str, job_id: str) -> Optional[Dict[str, Any]]:
    db = get_firestore_client()
    snap = _project_doc(db, uid, project_id).collection("jobs").document(job_id).get()
    if not snap.exists:
        return None
    d = snap.to_dict() or {}
    d.setdefault("id", snap.id)
    return d


# ─── Settings (Per-User in Firestore) ─────────────────────────────────────────


def _settings_doc(db, uid: str):
    return _user_doc(db, uid).collection("settings").document("config")


@_local_fallback
def get_all_settings(uid: str) -> Dict[str, str]:
    db = get_firestore_client()
    snap = _settings_doc(db, uid).get()
    if not snap.exists:
        return {}
    raw = snap.to_dict() or {}
    return {str(k): str(v) for k, v in raw.items() if k != "updated_at" and v is not None}


@_local_fallback
def get_masked_settings(uid: str) -> Dict[str, Any]:
    raw = get_all_settings(uid)
    out: Dict[str, Any] = {}
    for k, v in raw.items():
        if "key" in k.lower() and v:
            out[k] = f"****{v[-4:]}" if len(v) >= 4 else "****"
            out[f"has_{k}"] = True
        else:
            out[k] = v
    if "gemini_api_key" not in out:
        out["has_gemini_api_key"] = False
    return out


@_local_fallback
def set_settings(uid: str, updates: Dict[str, Optional[str]]) -> None:
    db = get_firestore_client()
    doc_ref = _settings_doc(db, uid)
    to_set: Dict[str, Any] = {"updated_at": _now()}
    to_delete: List[str] = []
    for k, v in updates.items():
        if v is None or v == "":
            to_delete.append(k)
        else:
            to_set[k] = str(v)
    if to_set:
        doc_ref.set(to_set, merge=True)
    if to_delete:
        snap = doc_ref.get()
        if snap.exists:
            data = snap.to_dict() or {}
            for k in to_delete:
                data.pop(k, None)
            doc_ref.set(data)


@_local_fallback
def get_setting(uid: str, key: str, default: Optional[str] = None) -> Optional[str]:
    settings = get_all_settings(uid)
    return settings.get(key, default)
