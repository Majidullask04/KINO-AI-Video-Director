"""
Sandboxed `yt-dlp` URL Video/Audio Ingest Service for KINO.

Downloads remote `http://` / `https://` media directly into
`projects/{uid}/{project_id}/assets/import_<shortid>.<ext>` using the
`yt_dlp.YoutubeDL` Python API (never `shell=True`) and system FFmpeg 9.1+.
"""

import asyncio
import logging
import os
import re
import uuid
from pathlib import Path
from typing import Any, AsyncGenerator, Dict, Optional
from urllib.parse import urlparse

from backend.cli.runner import get_augmented_env, get_preferred_ffmpeg_path
from backend.db import get_project_row, upsert_asset, upsert_project
from backend.projects.manager import generate_project_manifest
from backend.skills.worker import resolve_sandboxed_path, run_single_tool

logger = logging.getLogger("kino.ingest.ytdlp")

_UNSAFE_URL_RE = re.compile(r"[\s\x00-\x1f;|&`$<>{}\[\]\\]")


def validate_ingest_url(url: str) -> str:
    """Validates that `url` is a clean `http://` or `https://` URL without shell metacharacters."""
    raw = (url or "").strip()
    if not raw:
        raise ValueError("URL cannot be empty")
    if _UNSAFE_URL_RE.search(raw):
        raise ValueError("URL contains invalid whitespace or shell characters")

    parsed = urlparse(raw)
    if parsed.scheme not in ("http", "https"):
        raise ValueError(f"Unsupported URL scheme '{parsed.scheme}'; only http:// and https:// are allowed")
    if not parsed.netloc or parsed.netloc.startswith("."):
        raise ValueError("Invalid URL host")
    if parsed.hostname in ("localhost", "127.0.0.1", "0.0.0.0", "::1"):
        raise ValueError("Refusing to ingest loopback/local addresses")
    return raw


async def ingest_url_stream(
    project_id: str,
    url: str,
    audio_only: bool = False,
    uid: str = "default",
) -> AsyncGenerator[Dict[str, Any], None]:
    """
    Streams `download_progress` SSE events while `yt-dlp` downloads & merges
    into `projects/{uid}/{project_id}/assets/`, then probes and persists to Firestore.
    """
    clean_url = validate_ingest_url(url)

    try:
        import yt_dlp  # type: ignore
    except ImportError as exc:
        yield {"event": "ingest_error", "error": f"yt-dlp is not installed: {exc}"}
        return

    short_id = uuid.uuid4().hex[:8]
    out_tmpl_path = resolve_sandboxed_path(
        project_id, f"import_{short_id}.%(ext)s", must_exist=False, uid=uid
    )
    assets_dir = out_tmpl_path.parent
    assets_dir.mkdir(parents=True, exist_ok=True)
    ffmpeg_bin = get_preferred_ffmpeg_path()

    yield {
        "event": "ingest_start",
        "url": clean_url,
        "audio_only": audio_only,
        "message": "Resolving remote media stream with yt-dlp...",
    }

    loop = asyncio.get_running_loop()
    queue: asyncio.Queue[Optional[Dict[str, Any]]] = asyncio.Queue()

    def _progress_hook(d: Dict[str, Any]) -> None:
        status = d.get("status")
        if status == "downloading":
            total = d.get("total_bytes") or d.get("total_bytes_estimate") or 0
            downloaded = d.get("downloaded_bytes") or 0
            pct = round((downloaded / total) * 100.0, 1) if total else None
            loop.call_soon_threadsafe(
                queue.put_nowait,
                {
                    "event": "download_progress",
                    "status": "downloading",
                    "percent": pct,
                    "speed": d.get("_speed_str", "").strip() or None,
                    "eta": d.get("_eta_str", "").strip() or None,
                    "downloaded_bytes": downloaded,
                    "total_bytes": total,
                },
            )
        elif status == "finished":
            loop.call_soon_threadsafe(
                queue.put_nowait,
                {
                    "event": "download_progress",
                    "status": "merging",
                    "percent": 100.0,
                    "message": "Merging streams with FFmpeg...",
                },
            )

    ydl_opts: Dict[str, Any] = {
        "outtmpl": str(out_tmpl_path),
        "noplaylist": True,
        "quiet": True,
        "no_warnings": True,
        "ffmpeg_location": os.path.dirname(ffmpeg_bin) if os.path.isfile(ffmpeg_bin) else ffmpeg_bin,
        "progress_hooks": [_progress_hook],
        "restrictfilenames": True,
    }
    if audio_only:
        ydl_opts["format"] = "ba[ext=m4a]/ba/best"
        ydl_opts["postprocessors"] = [
            {"key": "FFmpegExtractAudio", "preferredcodec": "m4a", "preferredquality": "192"}
        ]
    else:
        ydl_opts["format"] = "bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/best"
        ydl_opts["merge_output_format"] = "mp4"

    result_box: Dict[str, Any] = {"title": None, "error": None}

    def _run_download() -> None:
        env_backup = os.environ.get("PATH", "")
        os.environ["PATH"] = get_augmented_env().get("PATH", env_backup)
        try:
            with yt_dlp.YoutubeDL(ydl_opts) as ydl:
                info = ydl.extract_info(clean_url, download=True)
                result_box["title"] = (info or {}).get("title")
        except Exception as exc:
            result_box["error"] = str(exc)
        finally:
            os.environ["PATH"] = env_backup
            loop.call_soon_threadsafe(queue.put_nowait, None)

    worker_task = asyncio.create_task(asyncio.to_thread(_run_download))

    while True:
        item = await queue.get()
        if item is None:
            break
        yield item

    await worker_task

    if result_box["error"]:
        yield {"event": "ingest_error", "error": result_box["error"]}
        return

    # Locate the produced file inside assets_dir
    produced = sorted(assets_dir.glob(f"import_{short_id}.*"))
    media_file: Optional[Path] = next(
        (p for p in produced if p.is_file() and not p.name.endswith(".part")),
        None,
    )
    if not media_file:
        yield {"event": "ingest_error", "error": "Download completed but output file was not found in assets/"}
        return

    # Probe via ffmpeg-skill probe.py
    probe_data: Dict[str, Any] = {}
    try:
        p_res = await asyncio.to_thread(
            run_single_tool, project_id, "probe", {"inputs": [media_file.name]}, 60, None, uid
        )
        if p_res.get("success") and p_res.get("data"):
            raw = p_res["data"]
            if isinstance(raw, dict):
                probe_data = raw.get("files", [raw])[0] if "files" in raw else raw
    except Exception as exc:
        logger.warning("Probe after yt-dlp ingest failed: %s", exc)

    dur = float(probe_data.get("duration") or 0.0)
    w = int(probe_data.get("width") or (0 if audio_only else 1920))
    h = int(probe_data.get("height") or (0 if audio_only else 1080))
    fps = float(probe_data.get("fps") or 30.0)
    media_type = "audio" if audio_only else "video"
    asset_id = f"asset_{uuid.uuid4().hex[:10]}"

    try:
        if not get_project_row(uid, project_id):
            upsert_project(uid=uid, project_id=project_id, name=project_id.replace("-", " ").title())
        saved = upsert_asset(
            uid=uid,
            asset_id=asset_id,
            project_id=project_id,
            filename=media_file.name,
            original_name=result_box.get("title") or media_file.name,
            media_type=media_type,
            duration=dur,
            width=w,
            height=h,
            fps=fps,
            probe_data=probe_data,
            is_derived=False,
        )
    except Exception as exc:
        logger.warning("Firestore upsert_asset after ingest skipped: %s", exc)
        saved = {
            "id": asset_id,
            "filename": media_file.name,
            "original_name": result_box.get("title") or media_file.name,
            "media_type": media_type,
            "duration": dur,
            "width": w,
            "height": h,
            "fps": fps,
        }

    try:
        await asyncio.to_thread(generate_project_manifest, project_id, True, uid)
    except Exception:
        pass

    yield {
        "event": "ingest_complete",
        "success": True,
        "asset": {
            **saved,
            "url": f"/api/projects/{project_id}/assets/{media_file.name}",
            "title": result_box.get("title") or media_file.name,
        },
        "probe": probe_data,
    }
