"""Automated Phase 1-3 & Phase 6 backend verification with mocked Firebase Auth & Firestore."""

import copy
import json
import shutil
from pathlib import Path
from typing import Any, Dict, List, Optional

import pytest
from fastapi.testclient import TestClient


class _FakeSnapshot:
    def __init__(self, doc_id: str, data: Optional[Dict[str, Any]], ref):
        self.id = doc_id
        self._data = copy.deepcopy(data) if data is not None else None
        self.reference = ref

    @property
    def exists(self) -> bool:
        return self._data is not None

    def to_dict(self) -> Optional[Dict[str, Any]]:
        return copy.deepcopy(self._data)


class _FakeQuery:
    def __init__(self, docs: List[_FakeSnapshot]):
        self._docs = docs

    def limit(self, n: int):
        return _FakeQuery(self._docs[:n])

    def stream(self):
        return iter(self._docs)


class _FakeCollection:
    def __init__(self, store: Dict[str, Any], path: str):
        self._store = store
        self._path = path

    def document(self, doc_id: str):
        return _FakeDocument(self._store, f"{self._path}/{doc_id}", doc_id)

    def stream(self):
        prefix = f"{self._path}/"
        out = []
        for k, v in list(self._store.items()):
            if k.startswith(prefix) and "/" not in k[len(prefix):]:
                doc_id = k[len(prefix):]
                out.append(_FakeSnapshot(doc_id, v, self.document(doc_id)))
        return iter(out)

    def where(self, field: str, op: str, value: Any):
        assert op == "=="
        matched = [s for s in self.stream() if (s.to_dict() or {}).get(field) == value]
        return _FakeQuery(matched)

    def limit(self, n: int):
        return _FakeQuery(list(self.stream())[:n])


class _FakeDocument:
    def __init__(self, store: Dict[str, Any], path: str, doc_id: str):
        self._store = store
        self._path = path
        self.id = doc_id

    def collection(self, name: str):
        return _FakeCollection(self._store, f"{self._path}/{name}")

    def get(self):
        return _FakeSnapshot(self.id, self._store.get(self._path), self)

    def set(self, data: Dict[str, Any], merge: bool = False):
        if merge and self._path in self._store:
            self._store[self._path] = {**self._store[self._path], **copy.deepcopy(data)}
        else:
            self._store[self._path] = copy.deepcopy(data)

    def update(self, data: Dict[str, Any]):
        if self._path not in self._store:
            raise KeyError(f"Missing doc {self._path}")
        self._store[self._path] = {**self._store[self._path], **copy.deepcopy(data)}

    def delete(self):
        self._store.pop(self._path, None)


class _FakeFirestoreClient:
    def __init__(self, store: Optional[Dict[str, Any]] = None):
        self._store = store if store is not None else {}

    def collection(self, name: str):
        return _FakeCollection(self._store, name)


@pytest.fixture
def fake_firebase(monkeypatch, tmp_path):
    store: Dict[str, Any] = {}
    client = _FakeFirestoreClient(store)

    def _verify(token: str):
        if token == "token-alice":
            return {"uid": "uid_alice"}
        if token == "token-bob":
            return {"uid": "uid_bob"}
        raise ValueError("bad token")

    import backend.db.firebase as fb_mod
    import backend.projects.manager as mgr

    # These tests exercise the cloud auth contract explicitly.
    monkeypatch.setenv("KINO_LOCAL_MODE", "0")
    monkeypatch.setattr(fb_mod, "get_firestore_client", lambda: client)
    monkeypatch.setattr(fb_mod.fb_auth, "verify_id_token", _verify)
    monkeypatch.setattr(fb_mod, "init_firebase", lambda: None)

    test_projects_dir = str(tmp_path / "projects")
    monkeypatch.setattr(mgr, "PROJECTS_DIR", test_projects_dir)

    yield store, test_projects_dir
    shutil.rmtree(test_projects_dir, ignore_errors=True)


def test_auth_guard_returns_401_without_or_invalid_token(fake_firebase):
    from backend.main import app

    client = TestClient(app)
    for method, url, kwargs in [
        ("get", "/api/projects", {}),
        ("get", "/api/settings", {}),
        ("post", "/api/agent/execute", {"json": {"project_id": "p1", "prompt": "cut"}}),
        ("post", "/api/skills/ffmpeg/run", {"json": {"project_id": "p1", "tool": "probe", "args": {}}}),
    ]:
        r = getattr(client, method)(url, **kwargs)
        assert r.status_code == 401, f"{method.upper()} {url} returned {r.status_code}"

        r_bad = getattr(client, method)(url, headers={"Authorization": "Bearer invalid"}, **kwargs)
        assert r_bad.status_code == 401


def test_user_scoped_firestore_persistence_across_restart(fake_firebase):
    from backend.main import app

    alice_headers = {"Authorization": "Bearer token-alice"}
    bob_headers = {"Authorization": "Bearer token-bob"}

    c1 = TestClient(app)
    # Alice creates project and saves timeline + settings
    r_create = c1.post("/api/projects", headers=alice_headers, json={"title": "Alice Reel", "aspect_ratio": "9:16"})
    assert r_create.status_code == 200
    pid = r_create.json()["project"]["id"]

    timeline_v1 = {
        "duration": 10.0,
        "clips": [{"id": "c1", "type": "video", "start": 0, "duration": 10}],
    }
    r_tl = c1.put(f"/api/projects/{pid}/timeline", headers=alice_headers, json={"timeline": timeline_v1, "label": "Initial"})
    assert r_tl.status_code == 200

    r_set = c1.put("/api/settings", headers=alice_headers, json={"gemini_api_key": "AIzaSecret1234", "active_model": "gemini-3.8-flash"})
    assert r_set.status_code == 200
    assert r_set.json()["gemini_api_key"] == "****1234"

    # Bob cannot see Alice's project
    r_bob = c1.get(f"/api/projects/{pid}", headers=bob_headers)
    assert r_bob.status_code == 404

    # Simulate backend restart with a fresh TestClient reading from the same Firestore store
    c2 = TestClient(app)
    r_alice = c2.get(f"/api/projects/{pid}", headers=alice_headers)
    assert r_alice.status_code == 200
    assert r_alice.json()["timeline"]["clips"][0]["id"] == "c1"


def test_sandbox_traversal_rejected_and_uid_scoped(fake_firebase):
    from backend.skills.worker import resolve_sandboxed_path

    _, test_projects_dir = fake_firebase
    p = resolve_sandboxed_path("demo", "clip.mp4", must_exist=False, uid="uid_alice")
    assert Path(test_projects_dir, "uid_alice", "demo", "assets").resolve() in p.parents

    with pytest.raises(ValueError):
        resolve_sandboxed_path("demo", "../../etc/passwd", must_exist=False, uid="uid_alice")


def test_ffmpeg_doctor_reports_42_tools_usable(fake_firebase):
    from backend.main import app

    client = TestClient(app)
    r = client.get("/api/skills/ffmpeg/doctor?force=true")
    assert r.status_code == 200
    data = r.json()
    assert data["ok"] is True
    tools = data.get("tools", {})
    assert len(tools) == 42
    assert sum(1 for v in tools.values() if v.get("usable")) == 42
    assert data.get("yt_dlp_available") is True
    assert data.get("whisper_available") is True


def test_ytdlp_url_validation_and_auth_guard(fake_firebase):
    from backend.ingest.ytdlp_service import validate_ingest_url
    from backend.main import app

    assert validate_ingest_url("https://www.youtube.com/watch?v=dQw4w9WgXcQ").startswith("https://")
    for bad in ("file:///etc/passwd", "/tmp/local.mp4", "https://example.com;rm -rf /", "http://127.0.0.1:8001/secret"):
        with pytest.raises(ValueError):
            validate_ingest_url(bad)

    client = TestClient(app)
    r = client.post("/api/ingest/url", json={"project_id": "p1", "url": "https://example.com/v.mp4"})
    assert r.status_code == 401


def test_temp_cleanup_and_transcribe_endpoint(fake_firebase, monkeypatch):
    from backend.skills.worker import _cleanup_temp_files, resolve_sandboxed_path
    from backend.main import app

    _, test_projects_dir = fake_firebase
    assets_dir = Path(test_projects_dir, "uid_alice", "demo", "assets")
    assets_dir.mkdir(parents=True, exist_ok=True)
    raw_file = assets_dir / "raw_clip.mp4"
    tmp_prev = assets_dir / "out_fit_tmp123.mp4"
    final_out = assets_dir / "out_export_final.mp4"
    raw_file.write_bytes(b"raw")
    tmp_prev.write_bytes(b"prev")
    final_out.write_bytes(b"final")

    _cleanup_temp_files([tmp_prev, final_out], keep_path=final_out)
    assert raw_file.exists()
    assert not tmp_prev.exists()
    assert final_out.exists()

    # Mock subprocess.run inside transcribe_asset to verify .transcript.json + .srt caching
    import subprocess
    import backend.skills.worker as wk

    fake_stdout = json.dumps({
        "ok": True,
        "engine": "openai-whisper:cpu",
        "language": "en",
        "segments": [{"id": "seg-1", "start": 0.0, "end": 1.8, "text": "Hello KINO", "words": []}],
    })

    def _fake_subproc(*args, **kwargs):
        return subprocess.CompletedProcess(args=args[0], returncode=0, stdout=fake_stdout, stderr="")

    monkeypatch.setattr(wk.subprocess, "run", _fake_subproc)
    client = TestClient(app)
    r = client.post(
        "/api/skills/ffmpeg/transcribe",
        headers={"Authorization": "Bearer token-alice"},
        json={"project_id": "demo", "asset_filename": "raw_clip.mp4", "force": True},
    )
    assert r.status_code == 200
    body = r.json()
    assert body["segments"][0]["text"] == "Hello KINO"
    assert (assets_dir / "raw_clip.transcript.json").is_file()
    assert (assets_dir / "raw_clip.srt").is_file()


def test_unified_agent_missing_audio_guard_and_no_silent_fallback(fake_firebase):
    from backend.main import app

    client = TestClient(app)
    headers = {"Authorization": "Bearer token-alice"}

    # Create empty project (no audio files)
    r_proj = client.post("/api/projects", headers=headers, json={"title": "Audio Guard Test"})
    assert r_proj.status_code == 200
    pid = r_proj.json()["project"]["id"]

    # 1. "add music" with zero audio assets must emit `needs_asset`, never a fake text clip
    r_music = client.post(
        "/api/agent/execute",
        headers=headers,
        json={"project_id": pid, "prompt": "add music", "engine": "cli:opencode"},
    )
    assert r_music.status_code == 200
    assert '"event": "needs_asset"' in r_music.text
    assert '"asset_type": "audio"' in r_music.text

    # 2. Uninstalled CLI agent must emit `pipeline_error`, never silently fall back to rules
    r_cli = client.post(
        "/api/agent/execute",
        headers=headers,
        json={"project_id": pid, "prompt": "add bold title", "engine": "cli:nonexistent_cli_xyz"},
    )
    assert r_cli.status_code == 200
    assert '"event": "pipeline_error"' in r_cli.text
    assert "not installed" in r_cli.text

    # 3. Generate ambient synth bed and verify it mounts onto T3 Master Audio
    r_bed = client.post(
        "/api/agent/generate-ambient-bed",
        headers=headers,
        json={"project_id": pid, "duration": 4.0},
    )
    assert r_bed.status_code == 200
    bed_data = r_bed.json()
    assert bed_data["asset"]["filename"].startswith("ambient_bed_")
    assert any(c.get("trackIndex") == 3 for c in bed_data["timeline"]["clips"])
