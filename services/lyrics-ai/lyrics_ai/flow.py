"""Gives the timed words the legato of hand-synced lyrics.

The aligner marks where it recognised each word, so words end early and leave holes: the
highlight jumps from word to word. Lyrics synced by hand fill a syllable until the next one
starts, and hold the last one of a line for as long as the voice does. Only word ends move;
every start stays where the aligner heard it.
"""

import numpy as np

PAUSE = 1.0  # a silent hole at least this long inside a line stays a hole
BREATH = 0.25  # silence shorter than this does not end a held note
MAX_HOLD = 8.0  # longest a final word is held
MIN_FINAL = 0.45  # a final word is shown at least this long, when there is room
JOIN = 0.3  # a line ending this close to the next one runs into it
QUIET_DB = 30.0  # below the song's loud singing by this much counts as silence


class Voice:
    """Where somebody can be heard singing, frame by frame."""

    def __init__(self, frame_seconds: float, voiced: np.ndarray, loudness_db: np.ndarray):
        self.frame_seconds = frame_seconds
        frames = min(len(voiced), len(loudness_db))
        voiced = np.asarray(voiced[:frames], bool)
        loudness = np.asarray(loudness_db[:frames], float)
        # "Loud" is measured against the singing itself: a song may be mostly instrumental.
        sung = loudness[voiced] if voiced.any() else loudness
        loud = loudness > np.percentile(sung, 90) - QUIET_DB if frames else voiced
        # Pitch alone misses breathy and rapped syllables.
        self.active = voiced | loud

    def frame(self, seconds: float) -> int:
        return min(max(0, round(seconds / self.frame_seconds)), len(self.active))

    def share(self, start: float, end: float) -> float:
        part = self.active[self.frame(start):self.frame(end)]
        return float(part.mean()) if part.size else 0.0

    def release(self, start: float, limit: float) -> float:
        """Until when the voice heard from `start` carries on, at most `limit`."""
        last, silent = start, 0.0
        for t in range(self.frame(start), self.frame(limit)):
            if self.active[t]:
                last, silent = (t + 1) * self.frame_seconds, 0.0
            else:
                silent += self.frame_seconds
                if silent >= BREATH:
                    break
        return min(limit, max(start, last))


def _legato(words: list, limit: float, voice: Voice) -> None:
    """`words` of one voice in one line, in order; `limit` is where the next line begins."""
    for word, following in zip(words, words[1:]):
        hole = following.begin - word.end
        if hole <= 0:
            continue
        if hole < PAUSE or voice.share(word.end, following.begin) >= 0.5:
            word.end = following.begin
        else:
            word.end = round(voice.release(word.end, following.begin), 3)
    last = words[-1]
    room = max(last.end, limit)
    end = voice.release(last.end, min(room, last.begin + MAX_HOLD))
    end = max(end, min(room, last.begin + MIN_FINAL), last.end)
    if limit - end < JOIN:
        end = max(end, limit)
    last.end = round(end, 3)


def smooth(lines: list, voice: Voice, duration: float) -> None:
    """Adjusts the `end` of every word of Autolyrics lines, in place."""
    for attribute in ("words", "background"):
        groups = [[w for w in getattr(line, attribute) if w.begin is not None and w.end is not None]
                  for line in lines]
        groups = [group for group in groups if group]
        for i, group in enumerate(groups):
            later = [g[0].begin for g in groups[i + 1:i + 2]]
            # Lines may overlap (two singers): a line that starts earlier does not cut this one.
            limit = later[0] if later and later[0] >= group[-1].begin else (
                duration if not later else group[-1].end)
            _legato(group, limit, voice)
