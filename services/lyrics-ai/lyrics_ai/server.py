import json
import logging
import shutil
import subprocess
from contextlib import asynccontextmanager
from dataclasses import dataclass

import httpx
from fastapi import APIRouter, Depends, FastAPI, Header, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from .config import Config
from .pocketbase import Denied, PocketBase
from .service import ACTIVE, Conflict, Service
from .text import LANGUAGES

router = APIRouter(prefix="/api/lyrics-ai")


@dataclass
class Member:
    id: str
    admin: bool
    token: str
    record: dict


class JobRequest(BaseModel):
    trackId: str
    lyrics: str | None = Field(None, max_length=200_000)
    language: str | None = None


async def member(request: Request, authorization: str = Header("")) -> Member:
    token = authorization.removeprefix("Bearer ").strip()
    if not token:
        raise Denied(401, "Sign in to use AI lyrics.")
    record = await request.app.state.pocketbase.user(token)
    return Member(record["id"], record.get("role") == "admin", token, record)


async def admin(user: Member = Depends(member)) -> Member:
    if not user.admin:
        raise Denied(403, "Administrator access is required.")
    return user


def service(request: Request) -> Service:
    return request.app.state.service


def own_job(job_id: str, user: Member = Depends(member), jobs: Service = Depends(service)) -> dict:
    job = jobs.jobs.get(job_id)
    if job is None or (job["owner"] != user.id and not user.admin):
        raise HTTPException(404, "Job not found.")
    return job


def public(job: dict) -> dict:
    return {key: value for key, value in job.items() if key != "owner"}


def gpu_name() -> str | None:
    tool = shutil.which("nvidia-smi")
    if not tool:
        return None
    try:
        out = subprocess.run([tool, "--query-gpu=name,memory.total", "--format=csv,noheader"],
                             capture_output=True, text=True, timeout=10, check=True)
    except (OSError, subprocess.SubprocessError):
        return None
    return out.stdout.strip().splitlines()[0] if out.stdout.strip() else None


@router.get("/status")
async def status(request: Request, user: Member = Depends(member),
                 jobs: Service = Depends(service)) -> dict:
    model = jobs.model_state()
    allowed = await request.app.state.pocketbase.can_edit_catalogue(user.record, user.token)
    result = {"model": model if user.admin else {"state": model["state"]}, "canGenerate": allowed}
    if user.admin:
        result["device"] = request.app.state.device
        result["activeJobs"] = sum(j["status"] in ACTIVE for j in jobs.jobs.values())
    return result


@router.post("/model/download", status_code=202)
async def download_model(_: Member = Depends(admin), jobs: Service = Depends(service)) -> dict:
    jobs.start_download()
    return jobs.model_state()


@router.post("/model/cancel")
async def cancel_download(_: Member = Depends(admin), jobs: Service = Depends(service)) -> dict:
    await jobs.cancel_download()
    return jobs.model_state()


@router.delete("/model")
async def remove_model(_: Member = Depends(admin), jobs: Service = Depends(service)) -> dict:
    jobs.remove_model()
    return jobs.model_state()


@router.get("/jobs")
async def list_jobs(user: Member = Depends(member), jobs: Service = Depends(service)) -> dict:
    mine = [j for j in jobs.jobs.values() if j["owner"] == user.id]
    return {"items": [public(j) for j in sorted(mine, key=lambda j: j["created"], reverse=True)]}


@router.post("/jobs", status_code=201)
async def create_job(body: JobRequest, request: Request, user: Member = Depends(member),
                     jobs: Service = Depends(service)) -> dict:
    pocketbase: PocketBase = request.app.state.pocketbase
    if not await pocketbase.can_edit_catalogue(user.record, user.token):
        raise Denied(403, "Editing the catalogue is disabled by the instance administrator.")
    language = (body.language or "").strip().lower() or None
    if language and language not in LANGUAGES:
        raise HTTPException(400, "Unsupported language.")
    track = await pocketbase.track(body.trackId, user.token)
    jobs.check_can_queue(user.id, track["id"])
    job_id, folder = jobs.new_job_dir()
    try:
        audio = await pocketbase.download_audio(track, user.token, folder,
                                                jobs.config.max_audio_bytes)
        lyrics = (body.lyrics or "").strip()
        request_file = {"audio": audio, "lyrics": lyrics, "language": language,
                        "title": track.get("title", ""), "artist": track.get("artist", "")}
        (folder / "request.json").write_text(json.dumps(request_file))
        # Checked again: another request may have queued this track during the audio copy.
        jobs.check_can_queue(user.id, track["id"])
        job = jobs.enqueue(job_id, user.id, {"id": track["id"], "title": track.get("title", ""),
                                             "artist": track.get("artist", "")}, bool(lyrics))
    except BaseException:
        shutil.rmtree(folder, ignore_errors=True)
        raise
    return public(job)


@router.get("/jobs/{job_id}")
async def get_job(job: dict = Depends(own_job), jobs: Service = Depends(service)) -> dict:
    result = public(job)
    if job["status"] == "done":
        result.update(jobs.result(job["id"]))
    return result


@router.post("/jobs/{job_id}/cancel")
async def cancel_job(job: dict = Depends(own_job), jobs: Service = Depends(service)) -> dict:
    return public(jobs.cancel(job["id"]))


@router.post("/jobs/{job_id}/applied")
async def job_applied(job: dict = Depends(own_job), jobs: Service = Depends(service)) -> dict:
    return public(jobs.mark_applied(job["id"]))


@router.delete("/jobs/{job_id}", status_code=204)
async def delete_job(job: dict = Depends(own_job), jobs: Service = Depends(service)) -> None:
    jobs.delete(job["id"])


def create_app(config: Config | None = None, transport: httpx.AsyncBaseTransport | None = None,
               service_instance: Service | None = None) -> FastAPI:
    config = config or Config()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        client = httpx.AsyncClient(base_url=config.pocketbase_url, transport=transport,
                                   timeout=httpx.Timeout(30, read=600))
        app.state.pocketbase = PocketBase(client)
        app.state.service = service_instance or Service(config)
        app.state.device = gpu_name()
        app.state.service.start()
        try:
            yield
        finally:
            await app.state.service.stop()
            await client.aclose()

    app = FastAPI(title="Monochrome AI lyrics", lifespan=lifespan, docs_url=None, redoc_url=None,
                  openapi_url=None)

    # The same error shape as the importer: {"error": "..."}.
    @app.exception_handler(Denied)
    async def denied(_request, error: Denied):
        return JSONResponse({"error": str(error)}, status_code=error.status)

    @app.exception_handler(Conflict)
    async def conflict(_request, error: Conflict):
        return JSONResponse({"error": str(error)}, status_code=409)

    @app.exception_handler(HTTPException)
    async def failed(_request, error: HTTPException):
        return JSONResponse({"error": error.detail}, status_code=error.status_code)

    @app.get("/health")
    async def health() -> dict:
        return {"ok": True}

    app.include_router(router)
    logging.basicConfig(level=logging.INFO)
    return app
