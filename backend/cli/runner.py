"""
Local Host CLI & PTY Execution Bridge for HyperFrames and AI Coding Agents.
Spawns subprocesses on the local machine with real-time stdout/stderr streaming.
Ensures local FFmpeg and Node.js >= 22 are configured on the process PATH.
"""

import os
import sys
import time
import shutil
import signal
import asyncio
import logging
import subprocess
from typing import Dict, Any, List, Optional, AsyncGenerator

from backend.paths import get_bin_dir, get_projects_dir

logger = logging.getLogger("kino.cli")

# Honors KINO_BIN_DIR / KINO_PROJECTS_DIR set by the Electron shell so packaged
# builds use bundled sidecars and a writable user-data projects root.
BIN_DIR = get_bin_dir()
PROJECTS_DIR = get_projects_dir()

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
        os.path.expanduser("~/.npm-global/bin"),
        os.path.expanduser("~/.bun/bin"),
        os.path.expanduser("~/.deno/bin"),
    ]
    if os.name == "nt":
        app_data = os.environ.get("APPDATA") or ""
        local_app_data = os.environ.get("LOCALAPPDATA") or ""
        candidates.extend([
            os.path.join(app_data, "npm"),
            os.path.join(local_app_data, "Programs", "nodejs"),
        ])
        # `PATH` is semicolon-delimited on Windows.
        candidates = [c for c in candidates if c]
        path_sep = ";"
    else:
        path_sep = ":"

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
    env["PATH"] = path_sep.join(final_paths)
    return env

# Prerequisites probing spawns 4 subprocesses (including `npx`, which costs seconds).
# The result is stable enough to cache briefly so /api/health stays instant.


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

# ----------------------------------------------------------------------
# Async streaming execution & per-project process registry
# ----------------------------------------------------------------------

# project_id -> live subprocess. The terminal/plan bridges register here so a
# single "Abort" click (or a closed WebSocket) terminates the whole tree.
ACTIVE_PROCESSES: Dict[str, asyncio.subprocess.Process] = {}


def _subprocess_group_kwargs() -> Dict[str, Any]:
    """Start each command in its own process group for clean tree termination."""
    if os.name == "nt":
        return {"creationflags": getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)}
    return {"start_new_session": True}


def register_process(project_id: Optional[str], proc: asyncio.subprocess.Process) -> None:
    if project_id:
        ACTIVE_PROCESSES[project_id] = proc


def pop_process(project_id: Optional[str], proc: Optional[asyncio.subprocess.Process] = None) -> None:
    if not project_id:
        return
    current = ACTIVE_PROCESSES.get(project_id)
    if proc is None or current is proc:
        ACTIVE_PROCESSES.pop(project_id, None)


def _terminate_process_tree(proc: asyncio.subprocess.Process) -> None:
    """Terminates a subprocess and all of its children (POSIX + Windows)."""
    if proc.returncode is not None:
        return
    try:
        if os.name == "nt":
            subprocess.run(
                ["taskkill", "/pid", str(proc.pid), "/T", "/F"],
                capture_output=True,
                timeout=5,
            )
            return
        os.killpg(os.getpgid(proc.pid), signal.SIGTERM)
    except ProcessLookupError:
        return
    except Exception as exc:
        logger.warning("Graceful process termination failed: %s", exc)
        try:
            proc.kill()
        except Exception:
            pass


def kill_project_process(project_id: str) -> bool:
    """Kills the active command/plan for a project. Returns True when one was running."""
    proc = ACTIVE_PROCESSES.get(project_id)
    if not proc:
        return False
    try:
        _terminate_process_tree(proc)
        return True
    finally:
        ACTIVE_PROCESSES.pop(project_id, None)


async def stream_command(
    args: List[str],
    cwd: Optional[str] = None,
    timeout: int = 180,
    project_id: Optional[str] = None,
) -> AsyncGenerator[Dict[str, Any], None]:
    """Runs a host command asynchronously and streams stdout/stderr line by line.

    The FastAPI event loop is never blocked (unlike the old
    `run_command_sync(cmd.split(" "))` call in the terminal WebSocket), quoted
    arguments survive, and the process is registered per project so it can be
    cancelled from the UI.
    """
    env = get_augmented_env()
    workdir = cwd or PROJECTS_DIR

    try:
        proc = await asyncio.create_subprocess_exec(
            *args,
            cwd=workdir,
            env=env,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            **_subprocess_group_kwargs(),
        )
    except FileNotFoundError:
        yield {"type": "stdout", "stream": "stderr", "text": f"[error] command not found: {args[0]}\n", "raw": f"command not found: {args[0]}"}
        yield {"type": "exit", "exit_code": 127, "command": " ".join(args)}
        return
    except Exception as exc:
        yield {"type": "stdout", "stream": "stderr", "text": f"[error] {exc}\n", "raw": str(exc)}
        yield {"type": "exit", "exit_code": -1, "command": " ".join(args)}
        return

    register_process(project_id, proc)
    queue: asyncio.Queue = asyncio.Queue()
    finished_streams = {"stdout": False, "stderr": False}

    async def pump(stream, name: str) -> None:
        if stream is None:
            finished_streams[name] = True
            await queue.put((name, None))
            return
        while True:
            line = await stream.readline()
            if not line:
                break
            await queue.put((name, line.decode("utf-8", errors="replace")))
        finished_streams[name] = True
        await queue.put((name, None))

    pumps = [
        asyncio.create_task(pump(proc.stdout, "stdout")),
        asyncio.create_task(pump(proc.stderr, "stderr")),
    ]

    timed_out = False
    deadline = time.monotonic() + max(1, timeout)
    try:
        while not (finished_streams["stdout"] and finished_streams["stderr"]):
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                timed_out = True
                _terminate_process_tree(proc)
                break
            try:
                name, text = await asyncio.wait_for(queue.get(), timeout=remaining)
            except asyncio.TimeoutError:
                timed_out = True
                _terminate_process_tree(proc)
                break
            if text is None:
                continue
            display = text if name == "stdout" else f"[stderr] {text}"
            yield {"type": "stdout", "stream": name, "text": display, "raw": text}

        try:
            await asyncio.wait_for(proc.wait(), timeout=5 if timed_out else timeout)
        except asyncio.TimeoutError:
            _terminate_process_tree(proc)
            await proc.wait()

        exit_code = proc.returncode if proc.returncode is not None else -1
        if timed_out:
            message = f"[timeout] Command exceeded {timeout}s and was stopped.\n"
            yield {"type": "stdout", "stream": "stderr", "text": message, "raw": message}
            exit_code = -1
        yield {"type": "exit", "exit_code": exit_code, "command": " ".join(args)}
    finally:
        for task in pumps:
            if not task.done():
                task.cancel()
        pop_process(project_id, proc)
        if proc.returncode is None:
            _terminate_process_tree(proc)


async def run_command_async(
    args: List[str],
    cwd: Optional[str] = None,
    timeout: int = 180,
    project_id: Optional[str] = None,
) -> Dict[str, Any]:
    """Collects `stream_command` output for request/response endpoints."""
    stdout_parts: List[str] = []
    stderr_parts: List[str] = []
    exit_code = -1
    async for event in stream_command(args, cwd=cwd, timeout=timeout, project_id=project_id):
        if event.get("type") == "exit":
            exit_code = int(event.get("exit_code", -1))
            continue
        raw = event.get("raw") or event.get("text") or ""
        if event.get("stream") == "stderr":
            stderr_parts.append(raw)
        else:
            stdout_parts.append(raw)
    return {
        "command": " ".join(args),
        "exit_code": exit_code,
        "stdout": "".join(stdout_parts),
        "stderr": "".join(stderr_parts),
        "success": exit_code == 0,
    }


# ----------------------------------------------------------------------
# Local CLI doctor
# ----------------------------------------------------------------------

DOCTOR_TOOLS = ["node", "npx", "ffmpeg", "ffprobe", "claude", "gemini", "opencode", "codex"]


def _version_command(tool: str) -> List[str]:
    if tool == "ffmpeg" or tool == "ffprobe":
        return [tool, "-version"]
    return [tool, "--version"]


def resolve_tool_versions() -> Dict[str, Any]:
    """Resolves exact binary paths + versions for the CLIs the studio invokes."""
    env = get_augmented_env()
    search_path = env.get("PATH", "")
    tools: Dict[str, Any] = {}

    for tool in DOCTOR_TOOLS:
        resolved = shutil.which(tool, path=search_path)
        entry: Dict[str, Any] = {"path": resolved, "available": bool(resolved), "version": None}
        if resolved:
            try:
                res = subprocess.run(
                    _version_command(tool),
                    env=env,
                    capture_output=True,
                    text=True,
                    timeout=6,
                )
                output = (res.stdout or res.stderr or "").strip()
                entry["version"] = output.splitlines()[0] if output else None
            except Exception as exc:
                entry["version"] = f"error: {exc}"
        tools[tool] = entry

    # HyperFrames ships as an npx package; report the resolver plus the version
    # already probed by the prerequisites check (cached, so /doctor stays fast).
    prereqs = check_system_prerequisites(force=False)
    tools["hyperframes"] = {
        "path": tools["npx"]["path"],
        "available": bool(prereqs.get("hyperframes_available")),
        "version": prereqs.get("hyperframes_version"),
        "resolver": "npx hyperframes",
    }

    return {
        "ok": all(tools[name]["available"] for name in ("node", "npx", "ffmpeg", "ffprobe")),
        "platform": sys.platform,
        "path": search_path,
        "tools": tools,
    }


# ----------------------------------------------------------------------
# CLI Agent Configurations
# ----------------------------------------------------------------------
AGENT_PROFILES = [
    {
        "id": "claude",
        "name": "Claude Code",
        "command": "claude",
        # `--print` needs the prompt as its value; acceptEdits keeps autonomous
        # plan stages from stalling on an interactive permission prompt.
        "args": ["-p", "{prompt}", "--permission-mode", "acceptEdits"],
        "description": "Anthropic Claude Code CLI for terminal-based editing and reasoning",
        "available": shutil.which("claude") is not None
    },
    {
        "id": "gemini",
        "name": "Gemini CLI",
        "command": "gemini",
        "args": ["-p", "{prompt}", "--yolo"],
        "description": "Google Gemini CLI for terminal assistance",
        "available": shutil.which("gemini") is not None
    },
    {
        "id": "opencode",
        "name": "OpenCode CLI",
        "command": "opencode",
        "args": ["run", "{prompt}"],
        "description": "Open-source terminal coding agent",
        "available": shutil.which("opencode") is not None
    },
    {
        "id": "codex",
        "name": "Codex CLI",
        "command": "codex",
        "args": ["exec", "{prompt}"],
        "description": "Terminal code generation engine",
        "available": shutil.which("codex") is not None
    },
    {
        "id": "custom",
        "name": "Custom Shell Plan",
        "command": "sh",
        "args": ["-c", "{prompt}"],
        "description": "User-defined custom terminal commands",
        "available": True
    }
]


def get_agent_profile(agent_id: str) -> Optional[Dict[str, Any]]:
    return next((p for p in AGENT_PROFILES if p["id"] == agent_id), None)


def build_agent_args(agent_id: str, prompt: str) -> List[str]:
    """Builds the argv for a coding-agent invocation.

    Each CLI has a different non-interactive contract, so this is the single
    place that knows them:

        claude -p <prompt> --permission-mode acceptEdits
        gemini -p <prompt> --yolo
        opencode run <prompt>
        codex exec <prompt>

    A one-element argv is passed straight through `create_subprocess_exec`, so
    prompts with quotes/newlines never need shell escaping.
    """
    profile = get_agent_profile(agent_id)
    if profile:
        command = profile["command"]
        if shutil.which(command) is None and agent_id != "custom":
            raise FileNotFoundError(f"{command} is not installed or not on PATH")
        args: List[str] = []
        for arg in profile["args"]:
            if arg == "{prompt}":
                args.append(prompt)
            else:
                args.append(arg)
        return [command] + args

    # Unknown agent id: treat it as a custom executable on PATH.
    if shutil.which(agent_id):
        return [agent_id, prompt]
    raise FileNotFoundError(f"Unknown agent '{agent_id}' and no matching executable on PATH")


def get_available_agents() -> List[Dict[str, Any]]:
    """Returns the list of agent profiles with live local installation status."""
    path_env = get_augmented_env().get("PATH", "")
    out: List[Dict[str, Any]] = []
    for prof in AGENT_PROFILES:
        item = dict(prof)
        cmd = item.get("command", "")
        if cmd == "sh":
            item["available"] = True
        else:
            item["available"] = shutil.which(cmd, path=path_env) is not None
        out.append(item)
    return out

