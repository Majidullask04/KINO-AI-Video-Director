# KINO Desktop (macOS `.dmg` / Windows `.exe`) — build & run

The desktop shell wraps three processes:

| Piece | Dev | Packaged |
| --- | --- | --- |
| Next.js UI | `next dev` on `http://localhost:3000` | static export served by Electron on `http://127.0.0.1:3847` (increments if busy) |
| FastAPI backend | `backend/venv/bin/python -m uvicorn …` on `127.0.0.1:8001` | bundled PyInstaller binary `backend-bin/kino-backend/kino-backend` |
| FFmpeg / FFprobe | repo `bin/` or system FFmpeg | `Contents/Resources/bin/` inside the app |

Everything runs on `127.0.0.1:8001` — the same origin is baked into the static
frontend (`NEXT_PUBLIC_API_URL`), injected at runtime through
`window.kinoDesktop.getBackendUrl()`, and used by the CLI WebSocket bridge
(`ws://127.0.0.1:8001/api/cli/ws/<projectId>`).

## One-time setup

```bash
npm run desktop:install      # electron + electron-builder + typescript
npm run fetch:ffmpeg         # materialise ffmpeg/ffprobe into bin/ (sidecars)
```

`fetch:ffmpeg` copies a real binary into `bin/` instead of leaving a symlink into
a venv or Homebrew cell, because those targets are not shipped with the app.

## Develop

```bash
npm run desktop:dev
```

`desktop/scripts/dev.mjs` starts the Next.js dev server, waits for it, then starts
Electron with a clean environment (it also removes `ELECTRON_RUN_AS_NODE`, which
otherwise prevents the window from opening). In dev the backend is spawned from
`backend/venv/bin/python` (macOS/Linux) or `backend/venv/Scripts/python.exe`
(Windows) and only falls back to `python3` / `python` when no venv exists.

## Build

```bash
npm run bundle:backend       # PyInstaller -> desktop/resources/backend-bin/kino-backend/
npm run desktop:build:mac    # frontend export + backend bundle + dmg/dir (arm64 + x64)
npm run desktop:build:win    # frontend export + backend bundle + NSIS installer (x64)
```

`desktop:build:*` runs `scripts/build-frontend.mjs` (sets `NEXT_EXPORT=1` and
`NEXT_PUBLIC_API_URL=http://127.0.0.1:8001` without POSIX-only env prefixes) and
`scripts/bundle-backend.mjs` before invoking electron-builder.

### Backend bundling notes

* `scripts/bundle-backend.mjs` creates a build venv at `backend/.pyinstaller/venv`
  (via `uv` when available), installs `backend/requirements.txt`, then runs
  PyInstaller `--onedir` over `backend/desktop_entry.py`.
* It also writes `desktop/resources/backend-bin/backend.env` with **only**
  non-secret keys (`FIREBASE_PROJECT_ID`, `KINO_PORT`) so a packaged app can
  verify Firebase ID tokens. Service-account paths and API keys are never copied.
* `KINO_BUNDLE_SKIP_WHISPER=1` (or `--no-whisper`) drops `openai-whisper`/torch
  from the bundle — the app then reports `whisper_available: false` but still
  boots. Add `--force` to rebuild when sources are unchanged.
* PyInstaller cannot cross-compile: build the Windows installer on Windows and
  the Intel macOS app on an Intel Mac. The `x64` DMG built on Apple silicon
  contains an arm64 backend binary.

## Why the ports are fixed

`startStaticFrontendServer` holds a deterministic port (3847, then 3848, …).
An ephemeral port (`listen(0)`) changed the renderer origin on every launch, which
wiped `localStorage` / Zustand persisted stores and broke Firebase Auth authorized
domains.

## Writable storage

A packaged `.app` / installed `.exe` is read-only (and signed), so the shell sets:

```
KINO_PROJECTS_DIR = <userData>/projects    # e.g. ~/Library/Application Support/kino-ai-video-director-desktop/projects
KINO_DATA_DIR     = <userData>/state       # local-first JSON persistence (kino-local-state.json)
KINO_BIN_DIR      = <resources>/bin
KINO_TEMP_DIR     = <userData>/tmp
```

and spawns the backend with `cwd = app.getPath("userData")`. `GET /api/health`
returns the active `projects_root` plus `storage_writable` so the UI (and this
repo's verification steps) can confirm storage is writable.

## Local-first auth & persistence

The desktop shell sets `KINO_LOCAL_MODE=1`. In that mode FastAPI accepts
token-less requests as the single local user (`"default"`) and persists project
metadata, revisions, assets, messages and settings to
`KINO_DATA_DIR/kino-local-state.json`. A real Firebase Bearer token is still
verified when one is present, and `KINO_LOCAL_MODE=0` forces cloud-only
behaviour. A bare `FIREBASE_PROJECT_ID` (shipped in `backend.env`) is **not**
treated as credentials, so a packaged app never needs a service-account file to
boot.

## Troubleshooting

* Startup failures open a **KINO Startup Error** dialog with the last 30 lines of
  FastAPI `stderr`.
* On Windows the shell force-closes the backend tree with
  `taskkill /pid <pid> /T /F` when a graceful terminate does not exit.
* `npm run fetch:ffmpeg` must run on each platform before packaging; the media
  pipeline reports `ffmpeg_available: false` in `/api/health` otherwise.
