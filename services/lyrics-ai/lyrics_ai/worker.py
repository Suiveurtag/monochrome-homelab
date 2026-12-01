"""The heavy half, run as a child process so the GPU memory is returned when it exits and a
job can be cancelled by killing it.

    python -m lyrics_ai.worker download
    python -m lyrics_ai.worker generate <job directory>

Progress goes to stdout as lines starting with `@@`, followed by JSON.
"""

import json
import logging
import sys
from pathlib import Path

from . import models
from .anchor import match_words, solid
from .config import Config
from .text import guess_language, is_evenly_spread, is_section_label, move_leading_spaces


def emit(**event) -> None:
    print("@@" + json.dumps(event), flush=True)


# -- download -------------------------------------------------------------------


def download(config: Config) -> None:
    root = config.models_dir
    root.mkdir(parents=True, exist_ok=True)
    (root / models.MANIFEST).unlink(missing_ok=True)

    emit(step="separator")
    _download_separator(root / "separator")

    emit(step="singing")
    from autolyrics.infrastructure.services.ml.singing.model_files import ModelFiles

    ModelFiles(root).singing_checkpoint()

    emit(step="mms")
    import torchaudio

    torchaudio.pipelines.MMS_FA.get_model(with_star=True)

    emit(step="whisper")
    from huggingface_hub import snapshot_download

    snapshot_download(config.whisper_model,
                      allow_patterns=["*.json", "*.txt", "model.safetensors", "model-*.safetensors"])

    files = [str(path.relative_to(root)) for path in root.rglob("*")
             if path.is_file() and path.suffix not in (".part", ".lock", ".incomplete")]
    manifest = {"whisper_model": config.whisper_model, "files": sorted(files)}
    (root / models.MANIFEST).write_text(json.dumps(manifest, indent=2))
    emit(step="done")


def _download_separator(target: Path) -> None:
    from audio_separator.separator import Separator

    class AtomicSeparator(Separator):
        """The library writes straight to the final name, so an interrupted download would
        look complete the next time."""

        def download_file_if_not_exists(self, url, output_path):
            output = Path(output_path)
            if output.is_file():
                return
            partial = output.with_name(output.name + ".part")
            partial.unlink(missing_ok=True)
            super().download_file_if_not_exists(url, str(partial))
            partial.replace(output)

    target.mkdir(parents=True, exist_ok=True)
    separator = AtomicSeparator(model_file_dir=str(target), log_level=logging.WARNING)
    for name in models.SEPARATOR_MODELS:
        separator.download_model_and_data(name)


# -- generate -------------------------------------------------------------------


class Progress:
    """Maps one pipeline step onto its slice of the job's progress bar."""

    def __init__(self, stage: str, start: float, end: float):
        self.stage, self.start, self.end = stage, start, end
        emit(stage=stage, progress=start)

    def update(self, fraction: float | None, detail: str = "") -> None:
        value = self.start if fraction is None else self.start + (self.end - self.start) * fraction
        emit(stage=self.stage, progress=round(value, 3), detail=detail)


def read_base_lyrics(formats, content: str, duration: float):
    """The member's text as Autolyrics lyrics: (lyrics, "plain" | "line")."""
    from autolyrics.domain.lyrics import SyncType

    content = content.lstrip("﻿").strip()
    if "<tt" in content[:2000]:
        # Some documents keep the space between words inside the next span; Autolyrics reads
        # it only between spans.
        content = move_leading_spaces(content)
        lyrics = formats.parse("ttml", content, duration)
    elif formats.parse("lrc", content, duration).lines:
        lyrics = formats.parse("lrc", content, duration)
    else:
        lyrics = formats.parse("plain", content, duration)

    lyrics.lines = [line for line in lyrics.lines if not is_section_label(line.display)]
    kind = "plain"
    if lyrics.sync_type != SyncType.UNSYNCED:
        bounds = [line.bounds() for line in lyrics.content_lines]
        if all(bounds) and not is_evenly_spread([b for b, _ in bounds], [e for _, e in bounds]):
            kind = "line"
    for line, bound in zip(lyrics.content_lines,
                           [line.bounds() for line in lyrics.content_lines]):
        line.begin, line.end = bound if kind == "line" else (None, None)
    for word in lyrics.all_words:
        word.begin = word.end = word.confidence = None
    return lyrics, kind


def _whole_words(lyrics) -> None:
    """Word-timed TTML arrives with one entry per syllable: join them back into words so the
    aligner times the whole word and splits it again from what it hears."""
    for line in lyrics.lines:
        for attribute in ("words", "background"):
            joined = []
            for word in getattr(line, attribute):
                previous = joined[-1] if joined else None
                if previous is not None and not previous.text.endswith(" "):
                    previous.text += word.text
                    previous.end = word.end if word.end is not None else previous.end
                else:
                    joined.append(word)
            setattr(line, attribute, joined)


# Whisper keeps the attention of every generated token for its word times, so a piece it
# hallucinates over ("da-da-da…") could grow past a small GPU's memory.
MAX_TOKENS_PER_PIECE = 224


class CappedPipeline:
    def __init__(self, pipeline):
        self._pipeline = pipeline

    def __call__(self, inputs, **kwargs):
        kwargs["generate_kwargs"] = {**kwargs.get("generate_kwargs", {}),
                                     "max_new_tokens": MAX_TOKENS_PER_PIECE}
        return self._pipeline(inputs, **kwargs)

    def __getattr__(self, name):
        return getattr(self._pipeline, name)


def transcribe(transcriber, vocals: Path, workspace: Path, language: str | None,
               progress: "Progress"):
    import torch

    load = type(transcriber)._ensure_pipeline

    def ensure_pipeline():
        pipeline = load(transcriber)
        if not isinstance(pipeline, CappedPipeline):
            pipeline = transcriber._pipeline = CappedPipeline(pipeline)
        return pipeline

    transcriber._ensure_pipeline = ensure_pipeline
    # GeForce GTX 16xx cards return nothing from cuDNN's half-precision convolutions.
    broken = torch.cuda.is_available() and "GTX 16" in torch.cuda.get_device_name(0)
    try:
        with torch.backends.cudnn.flags(enabled=not broken):
            return transcriber.transcribe(vocals, workspace, language, progress)
    finally:
        transcriber.release()


def anchor_lines(lyrics, heard, duration: float) -> int:
    """Autolyrics' line anchorer with the in-order matching of `anchor.py`."""
    from autolyrics.domain.services.line_anchorer import LineAnchorer

    anchorer = LineAnchorer()
    transcript = anchorer._timed_transcript_words(heard)
    lines = lyrics.content_lines
    ours = [(i, anchorer._key(w.text)) for i, line in enumerate(lines) for w in line.words]
    ours = [(i, key) for i, key in ours if key]
    keys = [key for _, key in ours]
    begins: list[float | None] = [None] * len(lines)
    for a, b in solid(match_words(keys, [key for key, _ in transcript]), keys):
        index, key = ours[a]
        if begins[index] is None:
            # Step back over the line's words before the first matched one.
            position = anchorer._word_position(lines[index], key)
            begins[index] = max(0.0, transcript[b][1] - position * 0.3)
    matched = sum(begin is not None for begin in begins)
    if not matched:
        return 0
    anchorer._enforce_order(begins)
    anchorer._interpolate(begins, lines, duration)
    for i, line in enumerate(lines):
        line.begin = begins[i]
        line.end = begins[i + 1] if i + 1 < len(lines) else min(
            duration, begins[i] + max(2.0, len(line.words) * 0.6))
        if line.end <= line.begin:
            line.end = line.begin + max(0.5, len(line.words) * 0.3)
    return matched


def _smooth(aligner, lyrics, stems, duration: float) -> None:
    from .flow import Voice, smooth

    # Already computed (and cached) by the aligner for the lead vocal.
    events = aligner._analyzer.analyze(stems.lead)
    smooth(lyrics.content_lines,
           Voice(events.frame_seconds, events.voiced, events.loudness_db), duration)


def generate(config: Config, job_dir: Path) -> None:
    import torch
    from autolyrics.composition.container import Container
    from autolyrics.infrastructure.config import Settings

    request = json.loads((job_dir / "request.json").read_text())
    audio = job_dir / request["audio"]
    workspace = job_dir / "work"
    workspace.mkdir(exist_ok=True)

    container = Container(Settings(
        models_dir=config.models_dir, jobs_dir=config.jobs_dir, whisper_model=config.whisper_model,
        separator="roformer", aligner="v2", separation_batch=1, separation_overlap=2))
    duration = container.ffmpeg.duration(audio)
    if duration > config.max_duration:
        raise ValueError(f"This track is longer than {config.max_duration // 60} minutes.")

    device = torch.cuda.get_device_name(0) if torch.cuda.is_available() else "CPU"
    report: dict = {"device": device}
    stems = container.separator.stems(audio, workspace, Progress("separating", 0.02, 0.5))

    language = request.get("language") or None
    text = (request.get("lyrics") or "").strip()
    if text:
        lyrics, kind = read_base_lyrics(container.formats, text, duration)
        _whole_words(lyrics)
        if not lyrics.content_lines:
            raise ValueError("No lyric lines were found in the text provided.")
        report["source"] = kind
        language = language or lyrics.metadata.language or guess_language(lyrics.plain_text)
        lyrics.metadata.language = language
        if kind == "plain":
            heard = transcribe(container.transcriber, stems.vocals, workspace, language,
                               Progress("locating", 0.5, 0.72))
            lyrics.metadata.language = language or heard.metadata.language
            report["anchored_lines"] = anchor_lines(lyrics, heard, duration)
    else:
        lyrics = transcribe(container.transcriber, stems.vocals, workspace, language,
                            Progress("transcribing", 0.5, 0.72))
        if not lyrics.lines:
            raise ValueError("No vocals were heard in this track.")
        for word in lyrics.all_words:
            word.begin = word.end = None
        container.tidier.tidy(lyrics)
        report["source"] = "transcribed"

    lyrics.metadata.title = request.get("title") or None
    lyrics.metadata.artists = [request["artist"]] if request.get("artist") else []
    lyrics.metadata.duration = duration
    stats = container.aligner.align(lyrics, stems, workspace, Progress("aligning", 0.72, 0.98))
    container.aligner.release()
    _smooth(container.aligner, lyrics, stems, duration)

    if not lyrics.sync_type.is_word_level:
        raise ValueError("The words could not be placed on this recording.")
    report.update(
        language=stats.get("language"), words=stats.get("words", 0),
        syllable_words=stats.get("syllable_words", 0),
        low_confidence=stats.get("low_confidence", 0), lines=len(lyrics.content_lines))
    preview = [
        {"begin": line.bounds()[0] if line.bounds() else 0,
         "words": [{"text": w.text, "doubtful": "low-confidence" in w.flags} for w in line.words],
         "background": line.background_text}
        for line in lyrics.content_lines
    ]
    (job_dir / "lyrics.ttml").write_text(container.ttml.write(lyrics), encoding="utf-8")
    (job_dir / "result.json").write_text(json.dumps({"report": report, "preview": preview}))
    emit(stage="done", progress=1.0)


def main(argv: list[str]) -> int:
    logging.basicConfig(level=logging.INFO, stream=sys.stderr, format="%(levelname)s %(message)s")
    config = Config()
    try:
        if argv[:1] == ["download"]:
            download(config)
        elif argv[:1] == ["generate"] and len(argv) == 2:
            generate(config, Path(argv[1]))
        else:
            print(__doc__, file=sys.stderr)
            return 2
    except Exception as error:  # noqa: BLE001 - reported to the person who asked
        logging.exception("worker failed")
        emit(error=str(error) or type(error).__name__)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
