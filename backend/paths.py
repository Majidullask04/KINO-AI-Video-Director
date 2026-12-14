"""
Central path resolution for the KINO backend.

Packaged desktop builds run from a read-only .app / .exe bundle, so every
writable location (projects/, temp renders) must be redirected somewhere the
user owns. The Electron shell injects `KINO_PROJECTS_DIR` (and `KINO_BIN_DIR`
for the bundled FFmpeg sidecars) before spawning the backend.

Resolution order for the projects root:
    1. KINO_PROJECTS_DIR                       (desktop shell / packaged app)
    2. <repo>/projects                         (dev + docker)
"""

import os
import sys
from typing import Optional


def _repo_root() -> str:
    """Repo root for source runs; PyInstaller bundle dir for frozen runs."""
    if getattr(sys, "frozen", False):  # PyInstaller --onedir
        return getattr(sys, "_MEIPASS", os.path.dirname(os.path.abspath(sys.executable)))
    return os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))


def get_projects_dir() -> str:
    """Returns the absolute projects/ root, honoring KINO_PROJECTS_DIR first."""
    override = os.environ.get("KINO_PROJECTS_DIR", "").strip()
    if override:
        return os.path.abspath(os.path.expanduser(override))
    return os.path.join(_repo_root(), "projects")


def get_bin_dir() -> str:
    """Returns the directory holding ffmpeg/ffprobe sidecars."""
    override = os.environ.get("KINO_BIN_DIR", "").strip()
    if override:
        return os.path.abspath(os.path.expanduser(override))
    candidates = [
        os.path.join(_repo_root(), "bin"),
        os.path.join(os.path.dirname(os.path.abspath(sys.executable)), "bin"),
    ]
    for candidate in candidates:
        if os.path.isdir(candidate):
            return candidate
    return candidates[0]


def get_temp_dir() -> Optional[str]:
    """Writable scratch directory (never inside the app bundle)."""
    override = os.environ.get("KINO_TEMP_DIR", "").strip()
    if override:
        return os.path.abspath(os.path.expanduser(override))
    return None
