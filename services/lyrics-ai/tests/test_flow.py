from dataclasses import dataclass, field

import numpy as np

from lyrics_ai.flow import Voice, smooth

FRAME = 0.01


@dataclass
class Word:
    begin: float
    end: float


@dataclass
class Line:
    words: list
    background: list = field(default_factory=list)


def voice(*sung, length=30.0):
    frames = int(length / FRAME)
    voiced = np.zeros(frames, bool)
    for start, end in sung:
        voiced[int(start / FRAME):int(end / FRAME)] = True
    return Voice(FRAME, voiced, np.where(voiced, -10.0, -80.0))


def test_syllables_fill_up_to_the_next_one():
    line = Line([Word(1.0, 1.07), Word(1.6, 1.7), Word(2.2, 2.27)])
    smooth([line], voice((1.0, 3.5)), 30)
    assert [w.end for w in line.words[:2]] == [1.6, 2.2]
    assert [w.begin for w in line.words] == [1.0, 1.6, 2.2]


def test_the_last_word_lasts_as_long_as_the_voice():
    first, second = Line([Word(1.0, 1.07)]), Line([Word(8.0, 8.1)])
    smooth([first, second], voice((1.0, 3.5), (8.0, 8.2)), 30)
    assert abs(first.words[0].end - 3.5) < 0.05
    assert abs(second.words[0].end - 8.45) < 0.01  # short, but still visible


def test_a_real_pause_inside_a_line_stays():
    line = Line([Word(1.0, 1.1), Word(5.0, 5.2)])
    smooth([line], voice((1.0, 1.8), (5.0, 5.4)), 30)
    assert abs(line.words[0].end - 1.8) < 0.05


def test_never_runs_into_the_next_line_and_never_shortens():
    first, second = Line([Word(1.0, 1.2)]), Line([Word(2.0, 2.5)])
    smooth([first, second], voice((0.0, 20.0)), 30)
    assert first.words[0].end == 2.0
    assert second.words[0].end >= 2.5
    overlapping = [Line([Word(5.0, 7.0)]), Line([Word(4.0, 4.5)])]
    smooth(overlapping, voice((4.0, 7.0)), 30)
    assert overlapping[0].words[0].end == 7.0
