"""
Local Host CLI & PTY Execution Bridge for HyperFrames and AI Coding Agents.
Spawns subprocesses on the local machine with real-time stdout/stderr streaming.
Ensures local FFmpeg and Node.js >= 22 are configured on the process PATH.
"""

import os
import sys
import time
import shutil
import subprocess
import asyncio
import logging
from typing import Dict, Any, List, Optional, AsyncGenerator

logger = logging.getLogger("kino.cli")

BIN_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "bin"))
PROJECTS_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "projects"))

def _probe_ffmpeg_major(ffmpeg_bin: str) -> int:
    """Returns FFmpeg major version (e.g. 9 for 9.1), or 0 if unparseable."""
    try:
        res = subprocess.run([ffmpeg_bin, "-version"], capture_output=True, text=True, timeout=3)
        if res.returncode != 0:
            return 0
        first = res.stdout.split("\n")[0].replace("ffmpeg version ", "").strip()
        ver_token = first.split(" ")[0].lstrip("n")
        return int(ver_token.split(".")[0])
    except Exception:
        return 0


def get_augmented_env() -> Dict[str, str]:
    """
    Returns environment with the most capable FFmpeg/FFprobe binary directory at the front of PATH:
    prefers system FFmpeg >= 8.0 (e.g. /opt/homebrew/opt/ffmpeg-full/bin, FFmpeg 9.1),
    falling back to bundled bin/ (7.0) when system FFmpeg is unavailable or older.
    """
    env = os.environ.copy()
    current_path = env.get("PATH", "")

    candidates = [
        "/opt/homebrew/opt/ffmpeg-full/bin",
        "/opt/homebrew/bin",
        "/usr/local/bin",
        os.path.expanduser("~/.local/bin"),
    ]
    sys_ffmpeg = shutil.which("ffmpeg")
    if sys_ffmpeg:
        sys_dir = os.path.dirname(os.path.abspath(sys_ffmpeg))
        if sys_dir not in candidates:
            candidates.insert(0, sys_dir)

    preferred_dirs: List[str] = []
    fallback_dirs: List[str] = []
    for d in candidates:
        if not os.path.isdir(d):
            continue
        ff_path = os.path.join(d, "ffmpeg")
        if os.path.isfile(ff_path) and os.access(ff_path, os.X_OK):
            if _probe_ffmpeg_major(ff_path) >= 8:
                preferred_dirs.append(d)
            else:
                fallback_dirs.append(d)
        else:
            fallback_dirs.append(d)

    ordered = preferred_dirs + [BIN_DIR] + fallback_dirs
    if current_path:
        ordered.append(current_path)
    # Deduplicate while preserving order
    seen = set()
    final_paths = [p for p in ordered if p and not (p in seen or seen.add(p))]
    env["PATH"] = ":".join(final_paths)
    return env

# Prerequisites probing spawns 4 subprocesses (including `npx`, which costs seconds).
# The result is stable enough to cache briefly so /api/health stays instant.
    _prereq_cache = None
    _prereq_cache_at = 0.0


def get_preferred_ffmpeg_path() -> str:
    """Resolves the highest-capability FFmpeg binary using get_augmented_env() PATH."""
    env = get_augmented_env()
    found = shutil.which("ffmpeg", path=env.get("PATH"))
    if found:
        return found
    return os.path.join(BIN_DIR, "ffmpeg")


def get_media_ai_capabilities() -> Dict[str, Any]:
    """Reports yt-dlp and openai-whisper availability, version, and active compute device."""
    yt_dlp_available = False
    yt_dlp_version = None
    try:
        import yt_dlp  # type: ignore
        yt_dlp_available = True
        yt_dlp_version = getattr(yt_dlp, "version", None)
        if yt_dlp_version is not None:
            yt_dlp_version = getattr(yt_dlp_version, "__version__", str(yt_dlp_version))
    except Exception:
        pass

    whisper_available = False
    whisper_device = "cpu"
    whisper_model = "base"
    try:
        import whisper  # type: ignore
        whisper_available = True
        try:
            import torch  # type: ignore
            if getattr(torch.backends, "mps", None) and torch.backends.mps.is_available():
                whisper_device = "mps"
            elif torch.cuda.is_available():
                whisper_device = "cuda"
        except Exception:
            whisper_device = "cpu"
    except Exception:
        pass

    return {
        "yt_dlp_available": yt_dlp_available,
        "yt_dlp_version": yt_dlp_version,
        "whisper_available": whisper_available,
        "whisper_device": whisper_device,
        "whisper_model": whisper_model,
        "ffmpeg_bin": get_preferred_ffmpeg_path(),
    }

PREREQ_CACHE_TTL_SECONDS = 30.0
_prereq_cache: Optional[Dict[str, Any]] = None
_prereq_cache_at = 0.0

def check_system_prerequisites(force: bool = False) -> Dict[str, Any]:
    """
    Checks all host prerequisites required for HyperFrames and local agent execution:
    - Node.js >= 22.0.0
    - FFmpeg executable on PATH
    - FFprobe executable on PATH
    - HyperFrames CLI availability

    Results are memoized for PREREQ_CACHE_TTL_SECONDS to avoid re-spawning
    the probe subprocesses on every health check.
    """
    global _prereq_cache, _prereq_cache_at

    now = time.monotonic()
    if (
        not force
        and _prereq_cache is not None
        and (now - _prereq_cache_at) < PREREQ_CACHE_TTL_SECONDS
    ):
        return dict(_prereq_cache)

    env = get_augmented_env()

    # 1. Check Node.js
    node_version = "not_found"
    node_valid = False
    try:
        res = subprocess.run(["node", "--version"], env=env, capture_output=True, text=True, timeout=5)
        if res.returncode == 0:
            node_version = res.stdout.strip()
            # Parse major version (e.g. v24.12.0 -> 24)
            major = int(node_version.lstrip("v").split(".")[0])
            node_valid = major >= 22
    except Exception as e:
        logger.warning(f"Node.js check failed: {e}")

    # 2. Check FFmpeg
    ffmpeg_available = False
    ffmpeg_version = "not_found"
    try:
        res = subprocess.run(["ffmpeg", "-version"], env=env, capture_output=True, text=True, timeout=5)
        if res.returncode == 0:
            ffmpeg_available = True
            first_line = res.stdout.split("\n")[0]
            ffmpeg_version = first_line.replace("ffmpeg version ", "").split(" ")[0]
    except Exception as e:
        logger.warning(f"FFmpeg check failed: {e}")

    # 3. Check FFprobe
    ffprobe_available = False
    try:
        res = subprocess.run(["ffprobe", "-version"], env=env, capture_output=True, text=True, timeout=5)
        if res.returncode == 0:
            ffprobe_available = True
    except Exception as e:
        logger.warning(f"FFprobe check failed: {e}")

    # 4. Check HyperFrames CLI
    hyperframes_available = False
    hyperframes_version = "not_found"
    try:
        res = subprocess.run(["npx", "hyperframes", "--version"], env=env, capture_output=True, text=True, timeout=10)
        if res.returncode == 0:
            hyperframes_available = True
            hyperframes_version = res.stdout.strip()
    except Exception as e:
        logger.warning(f"HyperFrames CLI check failed: {e}")

    # 5. Check Python & ffmpeg-skill availability
    python_version = f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}"
    skill_script = os.path.abspath(
        os.path.join(os.path.dirname(__file__), "..", "skills", "ffmpeg-skill", "scripts", "_contract.py")
    )
    ffmpeg_skill_available = os.path.isfile(skill_script)

    ready = node_valid and ffmpeg_available and ffprobe_available

    caps = get_media_ai_capabilities()
    result = {
        "status": "ready" if ready else "incomplete",
        "node_version": node_version,
        "node_valid": node_valid,
        "python_version": python_version,
        "ffmpeg_available": ffmpeg_available,
        "ffmpeg_version": ffmpeg_version,
        "ffprobe_available": ffprobe_available,
        "hyperframes_available": hyperframes_available,
        "hyperframes_version": hyperframes_version,
        "ffmpeg_skill_available": ffmpeg_skill_available,
        "yt_dlp_available": caps["yt_dlp_available"],
        "yt_dlp_version": caps["yt_dlp_version"],
        "whisper_available": caps["whisper_available"],
        "whisper_device": caps["whisper_device"],
        "whisper_model": caps["whisper_model"],
        "platform": sys.platform,
        "bin_dir": BIN_DIR
    }

    _prereq_cache = dict(result)
    _prereq_cache_at = now
    return result

def run_command_sync(args: List[str], cwd: Optional[str] = None, timeout: int = 60) -> Dict[str, Any]:
    """Runs a host CLI command synchronously and returns stdout, stderr, and exit code."""
    env = get_augmented_env()
    try:
        proc = subprocess.run(
            args,
            cwd=cwd or PROJECTS_DIR,
            env=env,
            capture_output=True,
            text=True,
            timeout=timeout
        )
        return {
            "command": " ".join(args),
            "exit_code": proc.returncode,
            "stdout": proc.stdout,
            "stderr": proc.stderr,
            "success": proc.returncode == 0
        }
    except subprocess.TimeoutExpired:
        return {
            "command": " ".join(args),
            "exit_code": -1,
            "stdout": "",
            "stderr": f"Command timed out after {timeout} seconds",
            "success": False
        }
    except Exception as e:
        return {
            "command": " ".join(args),
            "exit_code": -1,
            "stdout": "",
            "stderr": str(e),
            "success": False
        }

async def run_command_stream(args: List[str], cwd: Optional[str] = None) -> AsyncGenerator[str, None]:
    """Runs a host command asynchronously and yields output lines in real time."""
    env = get_augmented_env()
    proc = await asyncio.create_subprocess_exec(
        *args,
        cwd=cwd or PROJECTS_DIR,
        env=env,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.STDOUT
    )

    if proc.stdout:
        while True:
            line = await proc.stdout.readline()
            if not line:
                break
            yield line.decode("utf-8", errors="replace")

    await proc.wait()
    yield f"\n[Process completed with exit code {proc.returncode}]\n"

# ----------------------------------------------------------------------
# CLI Agent Configurations
# ----------------------------------------------------------------------
AGENT_PROFILES = [
    {
        "id": "claude",
        "name": "Claude Code",
        "command": "claude",
        "args": ["--print"],
        "description": "Anthropic Claude Code CLI for terminal-based editing and reasoning",
        "available": shutil.which("claude") is not None
    },
    {
        "id": "gemini",
        "name": "Gemini CLI",
        "command": "gemini",
        "args": [],
        "description": "Google Gemini CLI for terminal assistance",
        "available": shutil.which("gemini") is not None
    },
    {
        "id": "opencode",
        "name": "OpenCode CLI",
        "command": "opencode",
        "args": [],
        "description": "Open-source terminal coding agent",
        "available": shutil.which("opencode") is not None
    },
    {
        "id": "codex",
        "name": "Codex CLI",
        "command": "codex",
        "args": [],
        "description": "Terminal code generation engine",
        "available": shutil.which("codex") is not None
    },
    {
        "id": "custom",
        "name": "Custom Shell Plan",
        "command": "sh",
        "args": ["-c"],
        "description": "User-defined custom terminal commands",
        "available": True
    }
]

def get_available_agents() -> List[Dict[str, Any]]:
    """Returns the list of agent profiles with local installation status."""
    return AGENT_PROFILES

