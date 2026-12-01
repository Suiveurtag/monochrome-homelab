"""One child process at a time: the model download and the lyric jobs share the GPU and disk."""

import asyncio
import json
import logging
import os
import signal
import sys
from collections.abc import Callable

log = logging.getLogger(__name__)


class Worker:
    def __init__(self, args: list[str], env: dict[str, str], log_path):
        self._args, self._env, self._log_path = args, env, log_path
        self._process: asyncio.subprocess.Process | None = None
        self.cancelled = False

    async def run(self, on_event: Callable[[dict], None], timeout: float) -> str | None:
        """Runs to the end. Returns None on success, else the error message."""
        error = None
        with open(self._log_path, "ab") as log_file:
            if self.cancelled:
                return "Cancelled."
            self._process = await asyncio.create_subprocess_exec(
                sys.executable, "-m", "lyrics_ai.worker", *self._args, env=self._env,
                stdout=asyncio.subprocess.PIPE, stderr=log_file, start_new_session=True,
                limit=1024 * 1024)
            if self.cancelled:
                self._kill()
            try:
                async with asyncio.timeout(timeout):
                    while line := await self._process.stdout.readline():
                        if not line.startswith(b"@@"):
                            log_file.write(line)
                            continue
                        event = json.loads(line[2:])
                        if "error" in event:
                            error = event["error"]
                        else:
                            on_event(event)
                    code = await self._process.wait()
            except TimeoutError:
                self._kill()
                await self._process.wait()
                return "Timed out."
            except BaseException:
                self._kill()
                raise
        if self.cancelled:
            return "Cancelled."
        if code != 0:
            return error or f"The worker stopped unexpectedly (code {code})."
        return None

    def cancel(self) -> None:
        self.cancelled = True
        self._kill()

    def _kill(self) -> None:
        if self._process is not None and self._process.returncode is None:
            try:
                os.killpg(self._process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
