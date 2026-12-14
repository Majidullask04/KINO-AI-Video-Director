# Bundled backend runtime

`electron-builder` copies this folder into `<app>/Contents/Resources/backend-bin`
(macOS) or `<install>/resources/backend-bin` (Windows).

It is populated by `npm run bundle:backend` (`scripts/bundle-backend.mjs`), which
runs PyInstaller `--onedir` over `backend/main.py` and emits:

    backend-bin/
      kino-backend/            # macOS / Linux
        kino-backend           # executable launched by desktop/main.ts
        _internal/...
      kino-backend.exe         # Windows (flat or inside kino-backend/)

If the PyInstaller build is unavailable, the same script can bundle a relocatable
python-build-standalone environment instead:

    backend-bin/
      venv/bin/python          # macOS / Linux
      venv/Scripts/python.exe  # Windows

`desktop/main.ts` resolves the executable in this order and never falls back to a
system `python3` when `app.isPackaged` is true.

The folder must exist before packaging (electron-builder errors on a missing
`extraResources` source), hence this placeholder.
