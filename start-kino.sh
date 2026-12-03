#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

PYTHON_BIN="$ROOT_DIR/backend/venv/bin/python"
if [ ! -x "$PYTHON_BIN" ]; then
  PYTHON_BIN="$(command -v python3)"
fi

echo "=== KINO-AI-Video-Director Production Launcher ==="

# 1. Verify Python 3, FFmpeg, and ffmpeg-skill doctor health
echo "[1/3] Checking Python, FFmpeg, and ffmpeg-skill health..."
"$PYTHON_BIN" -c '
import json, subprocess, sys
res = subprocess.run([sys.executable, "backend/skills/ffmpeg-skill/scripts/_contract.py", "doctor", "--json"], capture_output=True, text=True)
if res.returncode != 0:
    print("Doctor check failed:", res.stderr)
    sys.exit(1)
doc = json.loads(res.stdout)
if not doc.get("ok"):
    print("Doctor reported missing dependencies:", doc.get("missing"))
    sys.exit(1)
print(f"  OK: Python {doc.get(\"python\")} | FFmpeg {doc.get(\"ffmpeg\")} | Tools: {len(doc.get(\"tools\", {}))}/42")
'

BACKEND_PID=""
FRONTEND_PID=""

cleanup() {
  echo ""
  echo "Shutting down KINO services..."
  [ -n "$FRONTEND_PID" ] && kill "$FRONTEND_PID" 2>/dev/null || true
  [ -n "$BACKEND_PID" ] && kill "$BACKEND_PID" 2>/dev/null || true
  wait 2>/dev/null || true
  echo "Shutdown complete."
}
trap cleanup INT TERM EXIT

# 2. Start FastAPI Backend
echo "[2/3] Starting FastAPI Backend on http://127.0.0.1:8001 ..."
"$PYTHON_BIN" -m uvicorn backend.main:app --host 127.0.0.1 --port 8001 &
BACKEND_PID=$!

# Wait for backend health
for i in $(seq 1 20); do
  if curl -s -f http://127.0.0.1:8001/api/health >/dev/null 2>&1; then
    break
  fi
  sleep 0.5
done

# 3. Start Next.js Frontend
echo "[3/3] Starting Next.js Frontend on http://localhost:3000 ..."
npm --prefix frontend run dev &
FRONTEND_PID=$!

echo ""
echo "KINO Studio is live:"
echo "  Frontend: http://localhost:3000"
echo "  Backend:  http://127.0.0.1:8001"
echo "Press Ctrl+C to stop both services."

wait
