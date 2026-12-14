"""
Local Filesystem Workspace Manager for HyperFrames Projects.
Directly creates, reads, and mutates project folders and control documents:
- meta.json
- STORYBOARD.md
- frame.md
- SCRIPT.md
- HANDOFF.md
- index.html
- assets/ & manifest.json
- Local Git repository (.git/) for checkpoint history & rollback
- Agent skill rules (HYPERFRAMES_RULES.md, CLAUDE.md, GEMINI.md)
"""

import os
import re
import json
import time
import subprocess
import logging
from functools import lru_cache
from typing import Dict, Any, List, Optional

from backend.paths import get_bin_dir, get_projects_dir

logger = logging.getLogger("kino.workspace")

# KINO_PROJECTS_DIR is injected by the desktop shell (packaged apps cannot write
# inside the .app bundle); it falls back to <repo>/projects for source runs.
PROJECTS_DIR = get_projects_dir()
BIN_DIR = get_bin_dir()
BIN_FFPROBE = os.path.join(BIN_DIR, "ffprobe")
BIN_FFMPEG = os.path.join(BIN_DIR, "ffmpeg")


def ensure_projects_root() -> str:
    """Ensures the projects root exists and is writable (it lives in user data when packaged)."""
    os.makedirs(PROJECTS_DIR, exist_ok=True)
    if not os.access(PROJECTS_DIR, os.W_OK):
        logger.warning(
            "Projects root %s is not writable; set KINO_PROJECTS_DIR to a user-writable path.",
            PROJECTS_DIR,
        )
    return PROJECTS_DIR

def _safe_segment(val: str, fallback: str = "default") -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9_.\-]", "_", (val or "").strip())
    if not cleaned or cleaned in (".", ".."):
        return fallback
    return cleaned


def get_project_dir(project_id: str, uid: str = "default") -> str:
    """Returns the absolute project directory, preferring existing workspaces.

    Resolution order (matches the desktop upgrade contract):
        1. projects/<uid>/<projectId>/   — current user-scoped layout
        2. projects/<projectId>/         — legacy flat layout (showcase-production)
        3. projects/<uid>/<projectId>/   — path to create for a new project

    Existing directories always win, so the CLI bridge (which has no auth
    context) and older installs keep editing the workspace that is already on
    disk instead of silently creating a second copy.
    """
    ensure_projects_root()
    safe_uid = _safe_segment(uid, "default")
    safe_pid = _safe_segment(project_id, "project")
    scoped = os.path.join(PROJECTS_DIR, safe_uid, safe_pid)
    if os.path.isdir(scoped):
        return scoped

    legacy = os.path.join(PROJECTS_DIR, safe_pid)
    if os.path.isdir(legacy):
        return legacy

    return scoped


def find_project_dir(project_id: str, uid: str = "default") -> str:
    """Resolves an existing project directory across user scopes.

    The CLI bridge only knows the project id (it has no auth context), so it must
    not assume the "default" uid. Existing directories win; otherwise the default
    uid path is returned so callers keep their previous behaviour.
    """
    primary = get_project_dir(project_id, uid)
    if os.path.isdir(primary):
        return primary

    safe_pid = _safe_segment(project_id, "project")
    # Legacy layout: projects/<projectId>/ created before uid scoping.
    legacy = os.path.join(PROJECTS_DIR, safe_pid)
    if os.path.isdir(legacy):
        return legacy

    try:
        for entry in sorted(os.listdir(PROJECTS_DIR)):
            candidate = os.path.join(PROJECTS_DIR, entry, safe_pid)
            if os.path.isdir(candidate):
                return candidate
    except OSError:
        pass
    return primary

def probe_media_file(filepath: str) -> Dict[str, Any]:
    """
    Extracts exact media telemetry using bin/ffprobe:
    duration, resolution, fps, audio channels, bit rate, and codecs.

    Results are memoized per path+mtime+size so repeated manifest
    regeneration does not re-spawn ffprobe for unchanged files.

    Degraded results for unreadable/corrupt media are memoized too: they are
    deterministic for that exact file, and any rewrite changes mtime/size.
    """
    if not os.path.exists(filepath):
        return {}

    try:
        file_stat = os.stat(filepath)
    except OSError:
        return {}

    return dict(_probe_cached(os.path.abspath(filepath), file_stat.st_mtime, file_stat.st_size))

@lru_cache(maxsize=512)
def _probe_cached(abspath: str, mtime: float, size: int) -> Dict[str, Any]:
    """Memoized ffprobe pass keyed by path+mtime+size; edits produce a new key."""
    return _probe_media_file_uncached(abspath, size)

def _probe_media_file_uncached(filepath: str, filesize: int) -> Dict[str, Any]:
    """Runs the actual ffprobe process for a file (see probe_media_file for caching)."""
    filename = os.path.basename(filepath)

    if not os.path.exists(BIN_FFPROBE):
        return {
            "filename": filename,
            "duration": 4.0,
            "width": 1920,
            "height": 1080,
            "fps": 30.0,
            "filesize_bytes": filesize,
            "has_audio": False,
            "has_video": True,
            "codec": "unknown"
        }

    try:
        res = subprocess.run([
            BIN_FFPROBE, "-v", "error",
            "-show_format", "-show_streams",
            "-print_format", "json",
            filepath
        ], capture_output=True, text=True, timeout=10)

        if res.returncode != 0:
            logger.warning(f"ffprobe failed for {filename}: {res.stderr}")
            return {"filename": filename, "filesize_bytes": filesize}

        data = json.loads(res.stdout)
        fmt = data.get("format", {})
        streams = data.get("streams", [])

        duration = float(fmt.get("duration") or 0.0)
        bit_rate = int(fmt.get("bit_rate") or 0)

        video_stream = next((s for s in streams if s.get("codec_type") == "video"), None)
        audio_stream = next((s for s in streams if s.get("codec_type") == "audio"), None)

        width = int(video_stream.get("width") or 0) if video_stream else 0
        height = int(video_stream.get("height") or 0) if video_stream else 0

        # Calculate FPS
        fps = 30.0
        if video_stream:
            r_fps = video_stream.get("r_frame_rate", "30/1")
            try:
                num, den = map(float, r_fps.split("/"))
                fps = round(num / den, 2) if den > 0 else 30.0
            except Exception:
                fps = 30.0

        aspect_ratio = "16:9"
        if width > 0 and height > 0:
            if width == height:
                aspect_ratio = "1:1"
            elif height > width:
                aspect_ratio = "9:16"
            else:
                aspect_ratio = "16:9"

        return {
            "filename": filename,
            "filepath": os.path.abspath(filepath),
            "filesize_bytes": filesize,
            "duration": round(duration, 2),
            "width": width,
            "height": height,
            "fps": fps,
            "aspect_ratio": aspect_ratio,
            "has_video": video_stream is not None,
            "has_audio": audio_stream is not None,
            "video_codec": video_stream.get("codec_name") if video_stream else None,
            "audio_codec": audio_stream.get("codec_name") if audio_stream else None,
            "audio_channels": int(audio_stream.get("channels") or 0) if audio_stream else 0,
            "sample_rate": int(audio_stream.get("sample_rate") or 0) if audio_stream else 0,
            "bit_rate": bit_rate
        }
    except Exception as e:
        logger.error(f"Error probing {filepath} with ffprobe: {e}")
        return {"filename": filename, "filesize_bytes": filesize}

def _read_current_manifest(
    manifest_path: str,
    assets_dir: str,
    media_files: List[str]
) -> Optional[List[Dict[str, Any]]]:
    """
    Returns the cached manifest assets when they still describe the assets on disk.
    Returns None when the manifest is stale (missing, older than an asset, or the
    asset filename set changed because files were added or deleted).
    """
    try:
        manifest_mtime = os.path.getmtime(manifest_path)
        if any(
            os.path.getmtime(os.path.join(assets_dir, f)) > manifest_mtime
            for f in media_files
        ):
            return None

        with open(manifest_path, "r", encoding="utf-8") as mf:
            cached_assets = json.load(mf).get("assets", [])
    except Exception as e:
        logger.debug(f"Manifest unusable for {manifest_path}: {e}")
        return None

    if {a.get("filename") for a in cached_assets} != set(media_files):
        return None
    return cached_assets

def generate_project_manifest(project_id: str, force: bool = False, uid: str = "default") -> List[Dict[str, Any]]:
    """
    Inspects all media files in projects/<uid>/<id>/assets/,
    generates assets/manifest.json, and updates STORYBOARD.md.

    Skips the ffprobe pass entirely when every asset is older than the
    existing manifest (pass force=True to re-probe regardless).
    """
    proj_dir = get_project_dir(project_id, uid=uid)
    assets_dir = os.path.join(proj_dir, "assets")
    if not os.path.isdir(assets_dir):
        return []

    manifest_path = os.path.join(assets_dir, "manifest.json")
    media_files = [
        f for f in sorted(os.listdir(assets_dir))
        if not f.startswith(".") and f != "manifest.json"
        and os.path.isfile(os.path.join(assets_dir, f))
    ]

    if not force and os.path.exists(manifest_path):
        current = _read_current_manifest(manifest_path, assets_dir, media_files)
        if current is not None:
            return current

    manifest = []
    for f in media_files:
        full_path = os.path.join(assets_dir, f)

        telemetry = probe_media_file(full_path)
        f_lower = f.lower()
        shot_type = "BROLL"
        if "hook" in f_lower or "head" in f_lower:
            shot_type = "TALKING_HEAD"
        elif "code" in f_lower or "problem" in f_lower:
            shot_type = "CODE_SCREEN"
        elif "product" in f_lower or "solution" in f_lower or "demo" in f_lower:
            shot_type = "PRODUCT_SHOT"

        dur = telemetry.get("duration", 4.0)
        telemetry["clip_id"] = f"clip_{os.path.splitext(f)[0]}"
        telemetry["url"] = f"/api/projects/{project_id}/assets/{f}"
        telemetry["video_url"] = f"/api/projects/{project_id}/assets/{f}"
        telemetry["clip_duration"] = dur
        telemetry["in_sec"] = 0.0
        telemetry["out_sec"] = dur
        telemetry["shot_type"] = shot_type
        telemetry["energy_level"] = 4
        telemetry["motion_score"] = 0.35
        telemetry["edge_density"] = 0.08
        telemetry["tags"] = [shot_type, "READY"]
        telemetry["visual_summary"] = f"Media clip: {f} ({dur:.1f}s)"
        manifest.append(telemetry)

    # Save manifest.json
    try:
        with open(manifest_path, "w", encoding="utf-8") as f:
            json.dump({
                "project_id": project_id,
                "updated_at": int(time.time() * 1000),
                "total_assets": len(manifest),
                "assets": manifest
            }, f, indent=2)
    except Exception as e:
        logger.warning(f"Could not write manifest.json: {e}")

    # Inject asset table into STORYBOARD.md
    update_storyboard_with_manifest(project_id, manifest, uid=uid)

    return manifest

def update_storyboard_with_manifest(project_id: str, manifest: List[Dict[str, Any]], uid: str = "default"):
    """Appends or updates the Available Media Assets table in STORYBOARD.md."""
    proj_dir = get_project_dir(project_id, uid=uid)
    storyboard_path = os.path.join(proj_dir, "STORYBOARD.md")
    if not os.path.exists(storyboard_path):
        return

    try:
        with open(storyboard_path, "r", encoding="utf-8") as f:
            content = f.read()

        # Build Markdown table
        table_lines = [
            "## Available Media Assets (from assets/manifest.json)\n",
            "| Filename | Type | Duration | Resolution | FPS | Audio |",
            "| :--- | :--- | :--- | :--- | :--- | :--- |"
        ]
        for a in manifest:
            kind = "Video" if a.get("has_video") else ("Audio" if a.get("has_audio") else "Image/Other")
            dur = f"{a.get('duration', 0):.2f}s"
            res = f"{a.get('width', 0)}x{a.get('height', 0)}" if a.get("width") else "N/A"
            fps = f"{a.get('fps', 0):.0f}" if a.get("has_video") else "N/A"
            audio = "Yes" if a.get("has_audio") else "No"
            table_lines.append(f"| `{a.get('filename')}` | {kind} | {dur} | {res} | {fps} | {audio} |")
        table_str = "\n".join(table_lines) + "\n"

        # Replace existing table or append
        pattern = re.compile(r"## Available Media Assets.*?(?=\n## |\Z)", re.DOTALL)
        if pattern.search(content):
            updated = pattern.sub(table_str.strip(), content)
        else:
            updated = content.rstrip() + "\n\n" + table_str

        with open(storyboard_path, "w", encoding="utf-8") as f:
            f.write(updated)
    except Exception as e:
        logger.warning(f"Could not update STORYBOARD.md with manifest: {e}")

def provision_hyperframes_skills(proj_dir: str):
    """
    Provisions HyperFrames Agent Skill rules, contract specification,
    and automatic instructions (CLAUDE.md & GEMINI.md) into the workspace.
    """
    rules_content = """# HyperFrames Agent Skill & Render Contract Rules
> **Contract Requirement**: You are authoring a deterministic HyperFrames HTML video composition.
> Every change you make to `index.html` must pass `npx hyperframes check` with 0 errors.

## Core Rules for HTML/CSS/GSAP Compositions
1. **Root Stage Container**:
   - The stage must be `<div id="root" style="width: 1920px; height: 1080px; position: relative; overflow: hidden; background: #000;">`.
2. **Deterministic Clip Declaration**:
   - Every timed visual or audio clip MUST have `class="clip"`, `data-start="X.XX"`, and `data-duration="Y.YY"`.
   - Video clips on track 1: `<video class="clip" data-start="0.00" data-duration="3.00" data-track-index="1" data-track-kind="video" data-has-audio="false" muted preload="auto" playsinline style="position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; opacity: 1;">`
   - Audio tracks on track 3: `<audio id="master-audio" class="clip" src="assets/..." data-start="0.00" data-duration="..." data-track-index="3" data-track-kind="audio" preload="auto">`
3. **No Audio with Mute Conflict**:
   - If a `<video>` has `muted`, set `data-has-audio="false"`. If `data-has-audio="true"`, omit the `muted` attribute.
4. **GSAP Paused Root Timeline Contract**:
   - The root timeline MUST be created, attached to window, and paused on frame 0:
     ```javascript
     const tl = gsap.timeline({ paused: true });
     window.__timelines = window.__timelines || {};
     window.__timelines["main"] = tl;
     tl.seek(0);
     ```
5. **Initial Opacity for Overlays & Subsequent Cuts**:
   - Any element with `data-start > 0` must start with inline `style="opacity: 0;"` (or `gsap.set(el, { opacity: 0 })`) so it does not flash or cover earlier render frames.
6. **No CSS Transform Conflicts**:
   - Do NOT set `transform: scale(...)` in CSS if GSAP animates scale. Use GSAP `scale: ...` properties directly.
7. **Type Floor & Contrast**:
   - All reading text must have `font-size >= 28px` (2.6% of 1080px short side) or carry `data-layout-ignore="true"`.
   - All text must pass WCAG AA contrast against its background.
8. **Consult Telemetry Before Editing**:
   - Check `assets/manifest.json` and `STORYBOARD.md` to ensure your clip durations and source filenames match real media.
"""
    rules_file = os.path.join(proj_dir, "HYPERFRAMES_RULES.md")
    with open(rules_file, "w", encoding="utf-8") as f:
        f.write(rules_content)

    # Auto-provision CLAUDE.md & GEMINI.md for terminal agents
    agent_guide = f"""# Agent Instructions for this Video Project
Before writing code or editing files, read `HYPERFRAMES_RULES.md`, `STORYBOARD.md`, and `assets/manifest.json`.
When modifying `index.html`, always maintain the paused GSAP timeline on `window.__timelines['main']` and ensure `class="clip"`, `data-start`, and `data-duration` are preserved.
Run `npx hyperframes check` to verify your changes.
"""
    for ag_file in ["CLAUDE.md", "GEMINI.md"]:
        target = os.path.join(proj_dir, ag_file)
        with open(target, "w", encoding="utf-8") as f:
            f.write(agent_guide)

def list_projects(uid: str = "default") -> List[Dict[str, Any]]:
    """Scans the projects root and returns metadata for each project found.

    Both layouts are visible in local/desktop mode:
      * projects/<uid>/<project>/   (current)
      * projects/<project>/         (legacy flat workspaces such as showcase-production)

    Legacy folders are only listed for the default/local user so cloud users
    never see another tenant's pre-scoping directories.
    """
    ensure_projects_root()
    projects: List[Dict[str, Any]] = []
    seen: set[str] = set()

    def add_project(proj_path: str) -> None:
        name = os.path.basename(proj_path)
        if not name or name in seen or not os.path.isdir(proj_path):
            return
        seen.add(name)
        meta_file = os.path.join(proj_path, "meta.json")
        if os.path.exists(meta_file):
            try:
                with open(meta_file, "r", encoding="utf-8") as f:
                    meta = json.load(f)
                    meta.setdefault("id", name)
                    projects.append(meta)
                return
            except Exception as e:
                logger.warning(f"Error reading meta.json for {name}: {e}")
        projects.append({
            "id": name,
            "title": name.replace("_", " ").replace("-", " ").title(),
            "target_duration": 12.0,
            "aspect_ratio": "16:9",
            "created_at": int(os.path.getctime(proj_path) * 1000)
        })

    user_dir = os.path.join(PROJECTS_DIR, _safe_segment(uid, "default"))
    if os.path.exists(user_dir):
        for name in sorted(os.listdir(user_dir)):
            add_project(os.path.join(user_dir, name))

    if _safe_segment(uid, "default") == "default":
        try:
            for name in sorted(os.listdir(PROJECTS_DIR)):
                legacy_path = os.path.join(PROJECTS_DIR, name)
                if name.startswith(".") or name == "default" or not os.path.isdir(legacy_path):
                    continue
                # Only treat a top-level folder as a project when it looks like one.
                if os.path.exists(os.path.join(legacy_path, "meta.json")) or os.path.exists(
                    os.path.join(legacy_path, "index.html")
                ):
                    add_project(legacy_path)
        except OSError:
            pass

    return projects

def get_project(project_id: str, uid: str = "default") -> Optional[Dict[str, Any]]:
    """Retrieves full details of a project from disk including manifest and files."""
    proj_dir = get_project_dir(project_id, uid=uid)
    if not os.path.isdir(proj_dir):
        return None

    meta_file = os.path.join(proj_dir, "meta.json")
    meta = {}
    if os.path.exists(meta_file):
        try:
            with open(meta_file, "r", encoding="utf-8") as f:
                meta = json.load(f)
        except Exception as e:
            logger.error(f"Error reading {meta_file}: {e}")

    if not meta:
        meta = {
            "id": project_id,
            "title": project_id.replace("_", " ").title(),
            "target_duration": 12.0,
            "aspect_ratio": "16:9",
            "created_at": int(time.time() * 1000)
        }

    # Discover assets & manifest
    assets_dir = os.path.join(proj_dir, "assets")
    manifest_file = os.path.join(assets_dir, "manifest.json")
    if os.path.exists(manifest_file):
        try:
            with open(manifest_file, "r", encoding="utf-8") as mf:
                m_data = json.load(mf)
                meta["assets"] = m_data.get("assets", [])
        except Exception:
            meta["assets"] = []
    else:
        meta["assets"] = generate_project_manifest(project_id, uid=uid)

    meta["has_index_html"] = os.path.exists(os.path.join(proj_dir, "index.html"))
    meta["has_storyboard"] = os.path.exists(os.path.join(proj_dir, "STORYBOARD.md"))
    meta["has_frame_md"] = os.path.exists(os.path.join(proj_dir, "frame.md"))
    meta["has_handoff"] = os.path.exists(os.path.join(proj_dir, "HANDOFF.md"))

    return meta

def ensure_placeholder_assets(proj_dir: str):
    """Generates ultra-lightweight starter MP4/MP3 assets so HyperFrames validation passes."""
    assets_dir = os.path.join(proj_dir, "assets")
    os.makedirs(assets_dir, exist_ok=True)
    
    placeholders = ["hook.mp4", "problem.mp4", "solution.mp4", "cta.mp4"]
    colors = ["#1a1a24", "#161b22", "#1e1e2e", "#0f172a"]
    for i, name in enumerate(placeholders):
        p_path = os.path.join(assets_dir, name)
        if not os.path.exists(p_path) and os.path.exists(BIN_FFMPEG):
            try:
                subprocess.run([
                    BIN_FFMPEG, "-y", "-f", "lavfi",
                    "-i", f"color=c={colors[i]}:s=640x360:d=4",
                    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-t", "4",
                    p_path
                ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10)
            except Exception as e:
                logger.warning(f"Could not generate placeholder {name}: {e}")

    # Audio bed
    audio_path = os.path.join(assets_dir, "audio_bed.mp3")
    if not os.path.exists(audio_path) and os.path.exists(BIN_FFMPEG):
        try:
            subprocess.run([
                BIN_FFMPEG, "-y", "-f", "lavfi",
                "-i", "anullsrc=r=44100:cl=stereo",
                "-t", "12", "-c:a", "libmp3lame",
                audio_path
            ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10)
        except Exception as e:
            logger.warning(f"Could not generate placeholder audio: {e}")

def create_project(
    project_id: str,
    title: str,
    duration: float = 12.0,
    aspect_ratio: str = "16:9",
    category: str = "Standard Video",
    mood: str = "dynamic",
    seed_demo_assets: bool = False,
    uid: str = "default",
) -> Dict[str, Any]:
    """Scaffolds a complete HyperFrames workspace with git repo, skills, and manifest."""
    proj_dir = get_project_dir(project_id, uid=uid)
    os.makedirs(proj_dir, exist_ok=True)
    os.makedirs(os.path.join(proj_dir, "assets"), exist_ok=True)
    if seed_demo_assets:
        ensure_placeholder_assets(proj_dir)

    width, height = (1920, 1080) if aspect_ratio == "16:9" else (1080, 1920)

    # 1. meta.json
    meta = {
        "id": project_id,
        "title": title,
        "category": category,
        "target_duration": duration,
        "duration": duration,
        "aspect_ratio": aspect_ratio,
        "width": width,
        "height": height,
        "fps": 30,
        "mood": mood,
        "created_at": int(time.time() * 1000),
        "status": "ready"
    }
    with open(os.path.join(proj_dir, "meta.json"), "w", encoding="utf-8") as f:
        json.dump(meta, f, indent=2)

    # 2. STORYBOARD.md
    storyboard_content = f"""# Storyboard: {title}
**Target Duration:** {duration:.1f}s | **Aspect Ratio:** {aspect_ratio} ({width}x{height}) | **FPS:** 30

## Scene Beats & Timeline

### Beat 1: Hook (0.00s - 3.00s)
- **Role:** High-energy visual hook and problem framing.
- **Visual:** Dynamic foreground kinetic title with high-contrast badge.
- **Audio/VO:** "What if you could turn standard web code into frame-accurate video?"
- **GSAP Tweens:** Smooth scale-in from 1.05 to 1.0 with subtle glow pulse.

### Beat 2: Core Concept (3.00s - 6.00s)
- **Role:** Demonstration of the deterministic HTML composition model.
- **Visual:** Code breakdown or split-screen illustration.
- **Audio/VO:** "HyperFrames treats every element as an animated DOM node."
- **GSAP Tweens:** Horizontal slide transition with power2.out ease.

### Beat 3: Capabilities (6.00s - 9.50s)
- **Role:** Features, components, and registry block layering.
- **Visual:** Kinetic captions, social badges, and layered motion graphics.
- **Audio/VO:** "Over 450 registry blocks, driven by your local CLI agents."
- **GSAP Tweens:** Staggered fade and slide-up.

### Beat 4: Call to Action (9.50s - {duration:.2f}s)
- **Role:** Final takeaway and next steps.
- **Visual:** Centered CTA badge, animated button border, brand watermark.
- **Audio/VO:** "Start building deterministic video from your terminal today."
- **GSAP Tweens:** Scale-down exit transition.
"""
    with open(os.path.join(proj_dir, "STORYBOARD.md"), "w", encoding="utf-8") as f:
        f.write(storyboard_content)

    # 3. frame.md (Design System Tokens)
    frame_content = f"""# Design System & Motion Tokens: {title}

## Visual Identity
- **Primary Color:** #F59E0B (Amber Gold)
- **Secondary Color:** #10B981 (Emerald Accent)
- **Background:** #0A0A0C (Deep Obsidian)
- **Surface:** #141418 (Subtle Dark Slate)
- **Text Primary:** #F4F4F6 (Crisp Pure White)
- **Text Muted:** #8E8E98 (Muted Zinc)

## Typography
- **Headlines:** 'Inter', -apple-system, sans-serif (Font Weight: 800)
- **Timecode & Data:** 'IBM Plex Mono', 'Courier New', monospace
- **Body & Subtitles:** 'Inter', sans-serif (Font Weight: 500)

## Motion Rules
- **Camera Cuts:** Frame-accurate cuts aligned with data-start and data-duration attributes.
- **GSAP Timing:** Use `power2.out` for entries; `power1.in` for exits.
- **Root Timeline Contract:** Main timeline stored in `window.__timelines["main"]` and paused on frame 0.
"""
    with open(os.path.join(proj_dir, "frame.md"), "w", encoding="utf-8") as f:
        f.write(frame_content)

    # 4. SCRIPT.md
    script_content = f"""# Script & Dialogue: {title}

[00:00:00 - 00:03:00] [VOICE]: What if you could turn standard web code into frame-accurate video?
[00:03:00 - 00:06:00] [VOICE]: HyperFrames treats every element as an animated DOM node.
[00:06:00 - 00:09:15] [VOICE]: Over 450 registry blocks, driven by your local CLI agents.
[00:09:15 - {int(duration):02d}:00:00] [VOICE]: Start building deterministic video from your terminal today.
"""
    with open(os.path.join(proj_dir, "SCRIPT.md"), "w", encoding="utf-8") as f:
        f.write(script_content)

    # 5. HANDOFF.md
    handoff_content = f"""# Agent Handoff Log: {title}
**Status:** Initial Scaffolding Complete
**Timestamp:** {time.strftime('%Y-%m-%d %H:%M:%S')}

## Last Actions
1. Initialized HyperFrames project directory.
2. Created `STORYBOARD.md` with 4-beat narrative progression.
3. Created `frame.md` with Amber/Emerald brand design system.
4. Generated deterministic `index.html` root composition conforming to HyperFrames render contract.
5. Generated `assets/manifest.json` with media telemetry.
"""
    with open(os.path.join(proj_dir, "HANDOFF.md"), "w", encoding="utf-8") as f:
        f.write(handoff_content)

    # 6. index.html
    from backend.hyperframes.composition import build_hyperframes_html
    if seed_demo_assets:
        starter_decisions = [
            {"order": 1, "narrative_beat": "HOOK", "source_asset": "hook.mp4", "source_in_sec": 0.0, "source_out_sec": 3.0},
            {"order": 2, "narrative_beat": "PROBLEM", "source_asset": "problem.mp4", "source_in_sec": 0.0, "source_out_sec": 3.0},
            {"order": 3, "narrative_beat": "SOLUTION", "source_asset": "solution.mp4", "source_in_sec": 0.0, "source_out_sec": 3.5},
            {"order": 4, "narrative_beat": "CALL_TO_ACTION", "source_asset": "cta.mp4", "source_in_sec": 0.0, "source_out_sec": round(duration - 9.5, 2)},
        ]
    else:
        starter_decisions = []
    html_code = build_hyperframes_html(
        project_id=project_id,
        project_title=title,
        total_duration=duration,
        decisions=starter_decisions
    )
    with open(os.path.join(proj_dir, "index.html"), "w", encoding="utf-8") as f:
        f.write(html_code)

    # 7. Provision Agent Skills & Rules
    provision_hyperframes_skills(proj_dir)

    # 8. Generate Asset Manifest
    generate_project_manifest(project_id, uid=uid)

    # 9. Initialize Git repo in project folder & commit checkpoint
    try:
        subprocess.run(["git", "init"], cwd=proj_dir, check=False, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        subprocess.run(["git", "add", "."], cwd=proj_dir, check=False, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        subprocess.run(["git", "commit", "-m", "checkpoint(init): initial HyperFrames scaffolding"], cwd=proj_dir, check=False, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except Exception as e:
        logger.warning(f"Could not initialize git in {proj_dir}: {e}")

    return meta


def _write_if_missing(path: str, content: str) -> None:
    if os.path.exists(path):
        return
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as handle:
        handle.write(content)


def _scaffold_missing_workspace_files(proj_dir: str, project_id: str, uid: str) -> None:
    """Fills in the HyperFrames control documents without touching existing files."""
    from backend.hyperframes.composition import build_hyperframes_html

    title = project_id.replace("_", " ").replace("-", " ").title()
    meta_path = os.path.join(proj_dir, "meta.json")
    meta: Dict[str, Any] = {}
    if os.path.exists(meta_path):
        try:
            with open(meta_path, "r", encoding="utf-8") as handle:
                meta = json.load(handle)
            title = meta.get("title") or title
        except Exception:
            meta = {}

    duration = float(meta.get("duration") or meta.get("target_duration") or 12.0)
    width = int(meta.get("width") or 1920)
    height = int(meta.get("height") or 1080)
    aspect_ratio = meta.get("aspect_ratio") or ("16:9" if width >= height else "9:16")

    if not meta:
        meta = {
            "id": project_id,
            "title": title,
            "category": "Standard Video",
            "target_duration": duration,
            "duration": duration,
            "aspect_ratio": aspect_ratio,
            "width": width,
            "height": height,
            "fps": 30,
            "mood": "dynamic",
            "created_at": int(time.time() * 1000),
            "status": "ready",
        }
        with open(meta_path, "w", encoding="utf-8") as handle:
            json.dump(meta, handle, indent=2)

    os.makedirs(os.path.join(proj_dir, "assets"), exist_ok=True)

    _write_if_missing(
        os.path.join(proj_dir, "STORYBOARD.md"),
        f"""# Storyboard: {title}
**Target Duration:** {duration:.1f}s | **Aspect Ratio:** {aspect_ratio} ({width}x{height}) | **FPS:** 30

## Scene Beats & Timeline

### Beat 1: Hook (0.00s - 3.00s)
- **Role:** High-energy opening beat.
- **Visual:** Kinetic title over the first footage clip.

### Beat 2: Core Concept (3.00s - 6.00s)
- **Role:** Explain the idea with supporting footage.

### Beat 3: Call to Action (6.00s - {duration:.2f}s)
- **Role:** Close with the brand action.
""",
    )
    _write_if_missing(
        os.path.join(proj_dir, "frame.md"),
        f"""# Design System & Motion Tokens: {title}

## Visual Identity
- **Primary Color:** #F59E0B
- **Secondary Color:** #10B981
- **Background:** #0A0A0C
- **Text Primary:** #F4F4F6

## Typography
- **Headlines:** 'Inter', -apple-system, sans-serif (800)
- **Data & Timecode:** 'IBM Plex Mono', monospace

## Motion Rules
- Cuts are frame-accurate through `data-start` / `data-duration`.
- Root timeline stays paused on frame 0 in `window.__timelines["main"]`.
""",
    )
    _write_if_missing(
        os.path.join(proj_dir, "SCRIPT.md"),
        f"""# Script & Dialogue: {title}

[00:00 - 00:03] [VOICE]: Open with the hook.
[00:03 - 00:06] [VOICE]: Explain the core idea.
[00:06 - {duration:.2f}] [VOICE]: Close with the call to action.
""",
    )
    _write_if_missing(
        os.path.join(proj_dir, "HANDOFF.md"),
        f"""# Agent Handoff Log: {title}
**Status:** Workspace auto-repaired
**Timestamp:** {time.strftime('%Y-%m-%d %H:%M:%S')}

## Last Actions
1. Verified the project workspace on disk.
2. Restored missing HyperFrames control documents.
""",
    )

    index_path = os.path.join(proj_dir, "index.html")
    if not os.path.exists(index_path):
        html = build_hyperframes_html(
            project_id=project_id,
            project_title=title,
            total_duration=duration,
            decisions=[],
        )
        with open(index_path, "w", encoding="utf-8") as handle:
            handle.write(html)

    if not os.path.exists(os.path.join(proj_dir, "HYPERFRAMES_RULES.md")):
        provision_hyperframes_skills(proj_dir)
    generate_project_manifest(project_id, uid=uid)


def ensure_project_workspace(project_id: str, uid: str = "default") -> str:
    """Returns a usable project directory, scaffolding a brand-new one when needed.

    The CLI bridge, autonomous plans, and shell commands all resolve their cwd
    through this helper so a persisted/legacy project id never fails with
    `Project directory not found`.
    """
    proj_dir = find_project_dir(project_id, uid)
    if os.path.isdir(proj_dir):
        _scaffold_missing_workspace_files(proj_dir, project_id, uid)
        return proj_dir

    safe_pid = _safe_segment(project_id, "project")
    title = safe_pid.replace("_", " ").replace("-", " ").title() or "Untitled Production"
    create_project(project_id=safe_pid, title=title, uid=uid)
    return get_project_dir(safe_pid, uid=uid)


def read_file(project_id: str, filename: str, uid: str = "default") -> Optional[str]:
    """Reads a text file from a project directory safely."""
    proj_dir = get_project_dir(project_id, uid=uid)
    safe_name = os.path.basename(filename)
    target = os.path.join(proj_dir, safe_name)
    if not os.path.exists(target):
        return None
    try:
        with open(target, "r", encoding="utf-8") as f:
            return f.read()
    except Exception as e:
        logger.error(f"Error reading {target}: {e}")
        return None

def write_file(project_id: str, filename: str, content: str, uid: str = "default") -> bool:
    """Writes a text file to the project directory.

    `index.html` passes through StaticGuard first: saving a file that already
    violates HyperFrames' static contract would break the renderer and can only
    be fixed by re-editing, so the write is rejected with a logged reason.
    """
    proj_dir = get_project_dir(project_id, uid=uid)
    os.makedirs(proj_dir, exist_ok=True)
    safe_name = os.path.basename(filename)
    if safe_name == "index.html":
        from backend.hyperframes.linter import static_guard_html

        guard = static_guard_html(content)
        if not guard["ok"]:
            logger.error(
                "StaticGuard rejected index.html for %s: %s",
                project_id,
                "; ".join(issue["message"] for issue in guard["errors"]),
            )
            return False
    target = os.path.join(proj_dir, safe_name)
    try:
        with open(target, "w", encoding="utf-8") as f:
            f.write(content)
        return True
    except Exception as e:
        logger.error(f"Error writing to {target}: {e}")
        return False

def save_asset(project_id: str, filename: str, content_bytes: bytes, update_manifest: bool = True, uid: str = "default") -> str:
    """Saves a binary media asset, then updates manifest.json automatically."""
    proj_dir = get_project_dir(project_id, uid=uid)
    assets_dir = os.path.join(proj_dir, "assets")
    os.makedirs(assets_dir, exist_ok=True)
    safe_name = os.path.basename(filename)
    target = os.path.join(assets_dir, safe_name)
    with open(target, "wb") as f:
        f.write(content_bytes)

    if update_manifest:
        generate_project_manifest(project_id, uid=uid)
    return target

def save_asset_path(project_id: str, filename: str, source_path: str, update_manifest: bool = True, uid: str = "default") -> str:
    """Moves an already-written temp file into assets/ (no full in-memory copy)."""
    proj_dir = get_project_dir(project_id, uid=uid)
    assets_dir = os.path.join(proj_dir, "assets")
    os.makedirs(assets_dir, exist_ok=True)
    target = os.path.join(assets_dir, os.path.basename(filename))
    os.replace(source_path, target)

    if update_manifest:
        generate_project_manifest(project_id, uid=uid)
    return target

# ----------------------------------------------------------------------
# Git Checkpoint & Rollback Operations (Phase D)
# ----------------------------------------------------------------------

def create_git_checkpoint(project_id: str, message: str, uid: str = "default") -> Optional[str]:
    """Creates a local Git commit in projects/<uid>/<id>/ and returns commit hash."""
    proj_dir = get_project_dir(project_id, uid=uid)
    if not os.path.isdir(os.path.join(proj_dir, ".git")):
        subprocess.run(["git", "init"], cwd=proj_dir, check=False, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    try:
        subprocess.run(["git", "add", "-A"], cwd=proj_dir, check=False, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        res = subprocess.run(["git", "commit", "-m", message], cwd=proj_dir, capture_output=True, text=True)
        if res.returncode == 0:
            h = subprocess.run(["git", "rev-parse", "HEAD"], cwd=proj_dir, capture_output=True, text=True)
            return h.stdout.strip()
    except Exception as e:
        logger.error(f"Error creating git checkpoint in {proj_dir}: {e}")
    return None

def get_project_git_history(project_id: str, uid: str = "default") -> List[Dict[str, Any]]:
    """Returns the list of git commits for the project workspace."""
    proj_dir = get_project_dir(project_id, uid=uid)
    if not os.path.isdir(os.path.join(proj_dir, ".git")):
        return []

    try:
        res = subprocess.run(
            ["git", "log", "--pretty=format:%H|%s|%an|%ai", "-n", "30"],
            cwd=proj_dir,
            capture_output=True,
            text=True
        )
        if res.returncode != 0:
            return []

        commits = []
        for line in res.stdout.strip().split("\n"):
            if not line.strip():
                continue
            parts = line.split("|")
            if len(parts) >= 4:
                commits.append({
                    "hash": parts[0],
                    "short_hash": parts[0][:7],
                    "message": parts[1],
                    "author": parts[2],
                    "date": parts[3]
                })
        return commits
    except Exception as e:
        logger.error(f"Error fetching git history: {e}")
        return []

def get_commit_diff(project_id: str, commit_hash: str, uid: str = "default") -> str:
    """Returns git show diff output for a specific checkpoint."""
    proj_dir = get_project_dir(project_id, uid=uid)
    try:
        res = subprocess.run(
            ["git", "show", commit_hash, "--stat", "--patch"],
            cwd=proj_dir,
            capture_output=True,
            text=True
        )
        return res.stdout if res.returncode == 0 else res.stderr
    except Exception as e:
        return str(e)

def revert_to_checkpoint(project_id: str, commit_hash: str, uid: str = "default") -> bool:
    """Rolls back the project workspace to the exact state of commit_hash."""
    proj_dir = get_project_dir(project_id, uid=uid)
    try:
        res = subprocess.run(["git", "checkout", commit_hash, "--", "."], cwd=proj_dir, capture_output=True, text=True)
        if res.returncode == 0:
            create_git_checkpoint(project_id, f"checkpoint(rollback): restored to {commit_hash[:7]}", uid=uid)
            return True
        return False
    except Exception as e:
        logger.error(f"Error reverting checkpoint in {proj_dir}: {e}")
        return False
