"""
Frozen entry point for the KINO FastAPI backend.

Used by PyInstaller (`scripts/bundle-backend.mjs`) so packaged desktop builds run
the API server as a self-contained executable instead of requiring a system
Python + uvicorn installation.

Host/port/projects root come from the environment injected by desktop/main.ts:
    KINO_BACKEND_HOST, KINO_BACKEND_PORT, KINO_PROJECTS_DIR, KINO_BIN_DIR
"""

import multiprocessing
import os
import sys


def _configure_frozen_paths() -> None:
    """Makes bundled data directories importable/usable in a frozen build."""
    if not getattr(sys, "frozen", False):
        return
    bundle_root = getattr(sys, "_MEIPASS", os.path.dirname(os.path.abspath(sys.executable)))
    if bundle_root not in sys.path:
        sys.path.insert(0, bundle_root)


def main() -> int:
    multiprocessing.freeze_support()
    _configure_frozen_paths()

    host = os.environ.get("KINO_BACKEND_HOST", "127.0.0.1")
    try:
        port = int(os.environ.get("KINO_BACKEND_PORT", "8001"))
    except ValueError:
        port = 8001

    import uvicorn  # imported lazily so --help style failures stay readable

    from backend.main import app

    uvicorn.run(
        app,
        host=host,
        port=port,
        log_level=os.environ.get("KINO_LOG_LEVEL", "info"),
        access_log=False,
        # Single-process: PyInstaller bundle + Electron lifecycle expect one PID
        # that can be terminated cleanly (taskkill /T on Windows).
        workers=1,
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
