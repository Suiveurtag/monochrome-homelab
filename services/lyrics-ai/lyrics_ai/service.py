"""Job queue, job files and the model download. The only state is on disk."""

import asyncio
import json
import logging
import shutil
import time
import uuid
from pathlib import Path

from . import models
from .config import Config
from .runner import Worker

log = logging.getLogger(__name__)

ACTIVE = ("queued", "running")
KEPT_FILES = ("job.json", "request.json", "result.json", "lyrics.ttml", "worker.log")
KEPT_JOBS_PER_USER = 50


class Conflict(Exception):
    pass


class Service:
    def __init__(self, config: Config, worker_factory=Worker):
        self.config = config
        self._worker = worker_factory
        self.jobs: dict[str, dict] = {}
        self._queue: asyncio.Queue[str] = asyncio.Queue()
        self._running: tuple[str, object] | None = None
        self._lock = asyncio.Lock()  # one worker process at a time
        self._download_task: asyncio.Task | None = None
        self._download_worker = None
        self._download: dict = {"step": None, "error": None}
        self._consumer: asyncio.Task | None = None

    # -- lifecycle -------------------------------------------------------------

    def start(self) -> None:
        self.config.jobs_dir.mkdir(parents=True, exist_ok=True)
        for path in sorted(self.config.jobs_dir.glob("*/job.json")):
            try:
                job = json.loads(path.read_text())
            except (OSError, ValueError):
                continue
            self.jobs[job["id"]] = job
            if job["status"] in ACTIVE:
                self._finish(job, "failed", "The service restarted before this job finished.")
        self._consumer = asyncio.create_task(self._consume())

    async def stop(self) -> None:
        tasks = [t for t in (self._consumer, self._download_task) if t]
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)

    # -- model -----------------------------------------------------------------

    @property
    def downloading(self) -> bool:
        return self._download_task is not None and not self._download_task.done()

    def model_state(self) -> dict:
        total = models.total_size(self.config)
        if self.downloading:
            done = models.downloaded_bytes(self.config)
            label = next((text for key, text, _ in models.STEPS if key == self._download["step"]),
                         "Starting")
            return {"state": "downloading", "step": label, "bytes": done, "totalBytes": total,
                    "progress": round(min(done / total, 0.99), 3)}
        if models.is_installed(self.config):
            return {"state": "installed", "bytes": models.downloaded_bytes(self.config),
                    "totalBytes": total}
        state = "error" if self._download["error"] else "missing"
        return {"state": state, "error": self._download["error"], "totalBytes": total}

    def start_download(self) -> None:
        if self.downloading or models.is_installed(self.config):
            raise Conflict("The model is already installed or downloading.")
        needed = models.total_size(self.config) - models.downloaded_bytes(self.config)
        self.config.data_dir.mkdir(parents=True, exist_ok=True)
        free = shutil.disk_usage(self.config.data_dir).free
        if free < needed + 1_000_000_000:
            raise Conflict(f"Not enough disk space: about {needed / 1e9:.1f} GB is needed.")
        self._download = {"step": None, "error": None}
        self._download_worker = self._worker(
            ["download"], models.environment(self.config, offline=False),
            self.config.data_dir / "download.log")
        self._download_task = asyncio.create_task(self._run_download(self._download_worker))

    async def _run_download(self, worker) -> None:
        def on_event(event: dict) -> None:
            self._download["step"] = event.get("step")

        async with self._lock:
            try:
                error = await worker.run(on_event, timeout=6 * 3600)
            except Exception as failure:  # noqa: BLE001
                log.exception("download crashed")
                error = str(failure)
        if error and not worker.cancelled:
            self._download["error"] = error

    async def cancel_download(self) -> None:
        if not self.downloading:
            raise Conflict("Nothing is downloading.")
        self._download_worker.cancel()
        await asyncio.gather(self._download_task, return_exceptions=True)

    def remove_model(self) -> None:
        if self.downloading or any(j["status"] in ACTIVE for j in self.jobs.values()):
            raise Conflict("Wait for the running download or jobs to finish first.")
        models.remove(self.config)
        self._download = {"step": None, "error": None}

    # -- jobs ------------------------------------------------------------------

    def new_job_dir(self) -> tuple[str, Path]:
        job_id = uuid.uuid4().hex
        path = self.config.jobs_dir / job_id
        path.mkdir(parents=True)
        return job_id, path

    def check_can_queue(self, owner: str, track_id: str) -> None:
        if not models.is_installed(self.config):
            raise Conflict("The AI model is not installed. Ask an administrator to download it.")
        active = [j for j in self.jobs.values() if j["status"] in ACTIVE]
        if any(j["trackId"] == track_id for j in active):
            raise Conflict("Lyrics are already being generated for this track.")
        if sum(j["owner"] == owner for j in active) >= self.config.max_active_jobs:
            raise Conflict("You have too many lyric jobs waiting. Try again when some finish.")

    def enqueue(self, job_id: str, owner: str, track: dict, has_lyrics: bool) -> dict:
        job = {"id": job_id, "owner": owner, "trackId": track["id"], "title": track["title"],
               "artist": track["artist"], "hasLyrics": has_lyrics, "status": "queued",
               "stage": "queued", "progress": 0.0, "error": None, "applied": False,
               "created": time.time()}
        self.jobs[job_id] = job
        self._save(job)
        self._queue.put_nowait(job_id)
        self._prune(owner)
        return job

    def result(self, job_id: str) -> dict:
        folder = self.config.jobs_dir / job_id
        data = json.loads((folder / "result.json").read_text())
        return {**data, "ttml": (folder / "lyrics.ttml").read_text(encoding="utf-8")}

    def cancel(self, job_id: str) -> dict:
        job = self.jobs[job_id]
        if job["status"] not in ACTIVE:
            raise Conflict("This job already finished.")
        if self._running and self._running[0] == job_id:
            self._running[1].cancel()
        self._finish(job, "cancelled", None)
        return job

    def mark_applied(self, job_id: str) -> dict:
        job = self.jobs[job_id]
        if job["status"] != "done":
            raise Conflict("This job has no lyrics yet.")
        job["applied"] = True
        self._save(job)
        return job

    def delete(self, job_id: str) -> None:
        if self.jobs[job_id]["status"] in ACTIVE:
            raise Conflict("Cancel the job before removing it.")
        del self.jobs[job_id]
        shutil.rmtree(self.config.jobs_dir / job_id, ignore_errors=True)

    def _prune(self, owner: str) -> None:
        finished = sorted((j for j in self.jobs.values()
                           if j["owner"] == owner and j["status"] not in ACTIVE),
                          key=lambda j: j["created"], reverse=True)
        for job in finished[KEPT_JOBS_PER_USER:]:
            self.delete(job["id"])

    def _save(self, job: dict) -> None:
        path = self.config.jobs_dir / job["id"] / "job.json"
        partial = path.with_suffix(".part")
        partial.write_text(json.dumps(job))
        partial.replace(path)

    def _finish(self, job: dict, status: str, error: str | None) -> None:
        job.update(status=status, stage=status, error=error, finished=time.time())
        if status == "done":
            job["progress"] = 1.0
        self._save(job)
        # The audio copy and the separated stems are large and no longer needed. A running
        # worker is killed first, and its folder is cleared again when it has exited.
        self._clean(job["id"])

    def _clean(self, job_id: str) -> None:
        for path in (self.config.jobs_dir / job_id).glob("*"):
            if path.name in KEPT_FILES:
                continue
            if path.is_dir():
                shutil.rmtree(path, ignore_errors=True)
            else:
                path.unlink(missing_ok=True)

    async def _consume(self) -> None:
        while True:
            job_id = await self._queue.get()
            try:
                async with self._lock:
                    await self._run_job(job_id)
            except asyncio.CancelledError:
                raise
            except Exception as error:  # noqa: BLE001 - the queue must survive any job
                log.exception("job %s crashed", job_id)
                if job := self.jobs.get(job_id):
                    self._finish(job, "failed", str(error))

    async def _run_job(self, job_id: str) -> None:
        job = self.jobs.get(job_id)
        if job is None or job["status"] != "queued":
            return
        folder = self.config.jobs_dir / job_id
        job.update(status="running", stage="starting")
        self._save(job)

        def on_event(event: dict) -> None:
            if job["status"] == "running":
                job["stage"] = event.get("stage", job["stage"])
                job["progress"] = event.get("progress", job["progress"])

        env = models.environment(self.config, offline=True)
        error = await self._attempt(job_id, folder, env, on_event)
        # A small GPU can run out of memory on a long or dense track: slower, but it finishes.
        # The stems already separated are reused.
        if error and "out of memory" in error.lower() and job["status"] == "running":
            job.update(stage="retrying on CPU", progress=0.0)
            error = await self._attempt(job_id, folder, {**env, "CUDA_VISIBLE_DEVICES": ""},
                                        on_event)
        if job_id not in self.jobs:
            return
        if job["status"] != "running":  # cancelled while the worker ran
            self._clean(job_id)
        elif error:
            self._finish(job, "failed", error[:600])
        elif not (folder / "lyrics.ttml").is_file():
            self._finish(job, "failed", "The worker produced no lyrics.")
        else:
            self._finish(job, "done", None)

    async def _attempt(self, job_id: str, folder: Path, env: dict, on_event) -> str | None:
        worker = self._worker(["generate", str(folder)], env, folder / "worker.log")
        self._running = (job_id, worker)
        try:
            return await worker.run(on_event, timeout=self.config.job_timeout)
        finally:
            self._running = None
