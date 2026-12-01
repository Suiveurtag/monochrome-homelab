"""PocketBase decides who someone is and what they may read; this service holds no accounts."""

import re
from pathlib import Path
from urllib.parse import quote

import httpx

TRACK_ID = re.compile(r"^[a-zA-Z0-9]{15}$")


class Denied(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status


class PocketBase:
    def __init__(self, client: httpx.AsyncClient):
        self._client = client

    async def user(self, token: str) -> dict:
        response = await self._send("POST", "/api/collections/users/auth-refresh", token)
        if response.status_code != 200:
            raise Denied(401, "Your session has expired. Sign in again.")
        record = response.json().get("record") or {}
        if not record.get("id"):
            raise Denied(401, "Your session has expired. Sign in again.")
        if record.get("role") != "admin" and record.get("access_status") != "active":
            raise Denied(403, "An active account is required.")
        return record

    async def can_edit_catalogue(self, user: dict, token: str) -> bool:
        if user.get("role") == "admin":
            return True
        response = await self._send("GET", "/api/collections/app_config/records?perPage=1", token)
        if response.status_code != 200:
            return False
        items = response.json().get("items") or []
        return bool(items and items[0].get("allow_catalog_edits"))

    async def track(self, track_id: str, token: str) -> dict:
        if not TRACK_ID.match(track_id):
            raise Denied(400, "A valid catalogue track is required.")
        response = await self._send("GET", f"/api/collections/music_tracks/records/{track_id}", token)
        if response.status_code != 200:
            raise Denied(404, "This track was not found.")
        record = response.json()
        if not record.get("audio"):
            raise Denied(400, "This track has no audio file.")
        return record

    async def download_audio(self, track: dict, token: str, folder: Path, limit: int) -> str:
        suffix = Path(track["audio"]).suffix.lower()
        name = "audio" + (suffix if re.fullmatch(r"\.[a-z0-9]{1,5}", suffix) else "")
        url = f"/api/files/music_tracks/{track['id']}/{quote(track['audio'], safe='')}"
        try:
            async with self._client.stream("GET", url, headers=self._headers(token)) as response:
                if response.status_code != 200:
                    raise Denied(502, "The audio file could not be read.")
                size = 0
                with open(folder / name, "wb") as target:
                    async for chunk in response.aiter_bytes(1024 * 1024):
                        size += len(chunk)
                        if size > limit:
                            raise Denied(413, "This audio file is too large for lyric generation.")
                        target.write(chunk)
        except httpx.HTTPError as error:
            raise Denied(502, "The catalogue could not be reached.") from error
        return name

    async def _send(self, method: str, url: str, token: str) -> httpx.Response:
        try:
            return await self._client.request(method, url, headers=self._headers(token))
        except httpx.HTTPError as error:
            raise Denied(502, "The catalogue could not be reached.") from error

    @staticmethod
    def _headers(token: str) -> dict:
        return {"Authorization": f"Bearer {token}"}
