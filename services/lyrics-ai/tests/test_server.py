import json
import shutil
import time

import httpx
import pytest
from fastapi.testclient import TestClient

from lyrics_ai import models
from lyrics_ai.config import Config
from lyrics_ai.server import create_app
from lyrics_ai.service import Service
from lyrics_ai.text import (guess_language, is_evenly_spread, is_section_label,
                            move_leading_spaces)

TRACK = "abcdefghij12345"
USERS = {
    "admin": {"id": "admin", "role": "admin", "access_status": "active"},
    "member": {"id": "member", "role": "member", "access_status": "active"},
    "other": {"id": "other", "role": "member", "access_status": "active"},
    "pending": {"id": "pending", "role": "member", "access_status": "pending"},
}


class FakeWorker:
    """Stands in for the machine-learning process."""

    behaviour = "ok"  # "ok" | "oom-then-ok" | "fail" | "hang"
    runs: list = []

    def __init__(self, args, env, log_path):
        self.args, self.env, self.cancelled = args, env, False

    async def run(self, on_event, timeout):
        import asyncio
        from pathlib import Path

        FakeWorker.runs.append((self.args, self.env))
        while FakeWorker.behaviour == "hang" and not self.cancelled:
            await asyncio.sleep(0.01)
        if self.cancelled:
            return "Cancelled."
        if FakeWorker.behaviour == "fail":
            return "boom"
        if FakeWorker.behaviour == "oom-then-ok" and "CUDA_VISIBLE_DEVICES" not in self.env:
            return "CUDA out of memory"
        if self.args[0] == "download":
            root = Path(self.env["LYRICS_AI_DATA_DIR"]) / "models"
            root.mkdir(parents=True, exist_ok=True)
            (root / "weights").write_bytes(b"x")
            (root / models.MANIFEST).write_text(json.dumps(
                {"whisper_model": self.env["LYRICS_AI_WHISPER_MODEL"], "files": ["weights"]}))
        else:
            folder = Path(self.args[1])
            (folder / "lyrics.ttml").write_text("<tt/>")
            (folder / "result.json").write_text(json.dumps({"report": {}, "preview": []}))
        return None

    def cancel(self):
        self.cancelled = True


def pocketbase(allow_edits=True):
    def handle(request: httpx.Request) -> httpx.Response:
        token = request.headers.get("authorization", "").removeprefix("Bearer ")
        path = request.url.path
        if path.endswith("/auth-refresh"):
            user = USERS.get(token)
            return httpx.Response(200, json={"record": user}) if user else httpx.Response(401)
        if "app_config" in path:
            return httpx.Response(200, json={"items": [{"allow_catalog_edits": allow_edits}]})
        if path.endswith(f"/records/{TRACK}"):
            return httpx.Response(200, json={"id": TRACK, "audio": "song.flac", "title": "Song",
                                             "artist": "Singer"})
        if path.startswith("/api/files/"):
            return httpx.Response(200, content=b"fLaC")
        return httpx.Response(404)

    return httpx.MockTransport(handle)


@pytest.fixture
def make(tmp_path, monkeypatch):
    FakeWorker.behaviour, FakeWorker.runs = "ok", []
    # The free-space check must not depend on the machine running the tests.
    monkeypatch.setattr(shutil, "disk_usage", lambda _: shutil._ntuple_diskusage(10**12, 0, 10**12))
    clients = []

    def build(allow_edits=True):
        config = Config(data_dir=tmp_path)
        app = create_app(config, pocketbase(allow_edits), Service(config, FakeWorker))
        client = TestClient(app).__enter__()
        clients.append(client)
        return client

    yield build
    for client in clients:
        client.__exit__(None, None, None)


def as_user(name):
    return {"Authorization": f"Bearer {name}"}


def wait(check):
    for _ in range(300):
        value = check()
        if value:
            return value
        time.sleep(0.01)
    raise AssertionError("timed out")


def install(client):
    assert client.post("/api/lyrics-ai/model/download", headers=as_user("admin")).status_code == 202
    wait(lambda: client.get("/api/lyrics-ai/status", headers=as_user("admin"))
         .json()["model"]["state"] == "installed")


def queue(client, user="member", **body):
    return client.post("/api/lyrics-ai/jobs", headers=as_user(user),
                       json={"trackId": TRACK, **body})


def finished(client, job_id, user="member"):
    def check():
        job = client.get(f"/api/lyrics-ai/jobs/{job_id}", headers=as_user(user)).json()
        return job if job["status"] not in ("queued", "running") else None

    return wait(check)


def test_nothing_is_downloaded_until_an_admin_asks(make):
    client = make()
    status = client.get("/api/lyrics-ai/status", headers=as_user("admin")).json()
    assert status["model"]["state"] == "missing"
    assert queue(client).status_code == 409
    assert FakeWorker.runs == []


def test_only_admins_manage_the_model(make):
    client = make()
    for method, path in (("post", "/model/download"), ("post", "/model/cancel"), ("delete", "/model")):
        response = getattr(client, method)(f"/api/lyrics-ai{path}", headers=as_user("member"))
        assert response.status_code == 403


@pytest.mark.parametrize("token, expected", [("", 401), ("nobody", 401), ("pending", 403)])
def test_rejects_visitors_and_inactive_accounts(make, token, expected):
    assert make().get("/api/lyrics-ai/status", headers=as_user(token)).status_code == expected


def test_members_cannot_generate_when_catalogue_edits_are_off(make):
    client = make(allow_edits=False)
    install(client)
    assert queue(client).status_code == 403
    assert queue(client, "admin").status_code == 201


def test_a_job_runs_offline_and_is_private_to_its_owner(make, tmp_path):
    client = make()
    install(client)
    job = queue(client, lyrics="hello world").json()
    done = finished(client, job["id"])
    assert done["status"] == "done" and done["ttml"] == "<tt/>" and done["hasLyrics"]
    args, env = FakeWorker.runs[-1]
    assert args[0] == "generate" and env["HF_HUB_OFFLINE"] == "1"
    assert "HF_HUB_OFFLINE" not in FakeWorker.runs[0][1]
    assert not (tmp_path / "jobs" / job["id"] / "audio.flac").exists()
    assert client.get(f"/api/lyrics-ai/jobs/{job['id']}", headers=as_user("other")).status_code == 404
    assert client.get("/api/lyrics-ai/jobs", headers=as_user("other")).json() == {"items": []}


def test_one_active_job_per_track_and_cancel(make):
    client = make()
    install(client)
    FakeWorker.behaviour = "hang"
    job = queue(client).json()
    assert queue(client, "other").status_code == 409
    assert client.delete("/api/lyrics-ai/model", headers=as_user("admin")).status_code == 409
    cancelled = client.post(f"/api/lyrics-ai/jobs/{job['id']}/cancel", headers=as_user("member"))
    assert cancelled.json()["status"] == "cancelled"
    FakeWorker.behaviour = "ok"
    assert finished(client, queue(client).json()["id"])["status"] == "done"


def test_gpu_out_of_memory_retries_on_the_cpu(make):
    client = make()
    install(client)
    FakeWorker.behaviour = "oom-then-ok"
    assert finished(client, queue(client).json()["id"])["status"] == "done"
    assert FakeWorker.runs[-1][1]["CUDA_VISIBLE_DEVICES"] == ""


def test_failures_are_reported_and_unfinished_jobs_fail_after_a_restart(make, tmp_path):
    client = make()
    install(client)
    FakeWorker.behaviour = "fail"
    job = finished(client, queue(client).json()["id"])
    assert job["status"] == "failed" and job["error"] == "boom"
    path = tmp_path / "jobs" / job["id"] / "job.json"
    path.write_text(json.dumps({**json.loads(path.read_text()), "status": "running"}))
    restarted = make()
    jobs = restarted.get("/api/lyrics-ai/jobs", headers=as_user("member")).json()["items"]
    assert jobs[0]["status"] == "failed" and "restarted" in jobs[0]["error"]


def test_invalid_requests(make):
    client = make()
    install(client)
    assert client.post("/api/lyrics-ai/jobs", headers=as_user("member"),
                       json={"trackId": "../etc"}).status_code == 400
    assert queue(client, language="xx").status_code == 400
    assert queue(client, lyrics="a" * 200_001).status_code == 422


def test_language_guess():
    assert guess_language("Je ne sais pas pourquoi tu es dans mon coeur") == "fr"
    assert guess_language("I don't know what you are to me") == "en"
    assert guess_language("Ich bin nicht mit dir und mein Herz") == "de"
    assert guess_language("안녕하세요 반가워요") == "ko"
    assert guess_language("la la la 123") in (None, "fr", "es", "it")


def test_synthetic_line_times_are_recognised():
    assert is_evenly_spread([0, 3, 6, 9], [3, 6, 9, 12])
    assert not is_evenly_spread([0.5, 3.1, 7.9], [3.1, 7.9, 9])


def test_headings_are_not_lyrics_and_word_spaces_survive():
    assert is_section_label("[Intro]") and not is_section_label("Hello [x] there")
    source = '<span begin="1s">If</span><span begin="2s"> you</span>'
    assert move_leading_spaces(source) == '<span begin="1s">If</span> <span begin="2s">you</span>'
