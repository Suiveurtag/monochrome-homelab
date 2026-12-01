# AI lyrics service

Turns a catalogue track into syllable-synced TTML. It wraps
[Autolyrics](https://github.com/PianoNic/autolyrics) (pinned in the `Dockerfile`) and skips
its song-link and lyrics-provider stages: the audio comes from PocketBase, the text from the
member or, without any, from Whisper.

Pipeline: vocal separation → line anchoring (unsynced text) or transcription (no text) →
syllable alignment → TTML. One job runs at a time, in a child process, so the GPU is free
again afterwards. A job that runs out of GPU memory is retried on the CPU.

- Models are downloaded only when an administrator asks (Admin → AI lyrics). Jobs run with
  `HF_HUB_OFFLINE=1`.
- Authentication and permissions come from the caller's PocketBase token.
- State lives in `/data` (`models/`, `jobs/`). Audio copies and stems are deleted when a job ends.

Settings: see `lyrics_ai/config.py`.

Tests (no GPU or models needed): `pip install fastapi httpx pytest && python -m pytest tests`

## Licence

AGPL-3.0 (see `LICENSE`), because it builds on Autolyrics. It runs as its own process; the
rest of Monochrome only talks to it over HTTP. Model weights keep their own licences, some of
them non-commercial (MMS_FA is CC-BY-NC 4.0).
