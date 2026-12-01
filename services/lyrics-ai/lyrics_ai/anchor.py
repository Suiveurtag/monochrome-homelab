"""Matching the words of the lyrics with the words Whisper heard, to know roughly when each
line is sung.

Autolyrics takes the longest common blocks first, so in a song with repeated choruses one long
block can match a later repetition and drag every following line with it. Here the whole song
is solved at once, in order, and skipping words costs a little on both sides.
"""

from difflib import SequenceMatcher
from functools import lru_cache

SKIP = 0.05  # per word left unmatched, so that nearby matches win over distant ones
RUN = 0.5  # extra for two matches in a row: phrases are stronger evidence than single words


@lru_cache(maxsize=100_000)
def similarity(ours: str, heard: str) -> float:
    if ours == heard:
        return 0.5 + min(len(ours), 6) / 6
    if min(len(ours), len(heard)) < 4:
        return 0.0
    ratio = SequenceMatcher(None, ours, heard, autojunk=False).ratio()
    return 0.6 * ratio if ratio >= 0.75 else 0.0  # "colours" / "colors"


def match_words(ours: list[str], heard: list[str]) -> list[tuple[int, int]]:
    """Pairs (index in ours, index in heard), increasing on both sides, with the best total."""
    rows, columns = len(ours), len(heard)
    if not rows or not columns:
        return []
    lowest = float("-inf")
    # `free`: best score of the prefixes; `paired`: best score ending with these two matched.
    free = [[0.0] * (columns + 1) for _ in range(rows + 1)]
    paired = [[lowest] * (columns + 1) for _ in range(rows + 1)]
    for i in range(rows + 1):
        free[i][0] = -SKIP * i
    for j in range(columns + 1):
        free[0][j] = -SKIP * j
    for i in range(1, rows + 1):
        for j in range(1, columns + 1):
            value = similarity(ours[i - 1], heard[j - 1])
            if value:
                paired[i][j] = value + max(free[i - 1][j - 1], paired[i - 1][j - 1] + RUN)
            free[i][j] = max(paired[i][j], free[i - 1][j] - SKIP, free[i][j - 1] - SKIP)

    pairs, i, j, in_run = [], rows, columns, False
    while i > 0 and j > 0:
        if in_run or free[i][j] == paired[i][j]:
            value = similarity(ours[i - 1], heard[j - 1])
            pairs.append((i - 1, j - 1))
            in_run = paired[i][j] == value + (paired[i - 1][j - 1] + RUN)
            i, j = i - 1, j - 1
        elif free[i][j] == free[i - 1][j] - SKIP:
            i -= 1
        else:
            j -= 1
    return pairs[::-1]


def solid(pairs: list[tuple[int, int]], words: list[str]) -> list[tuple[int, int]]:
    """Drops lone short words: "the" matching somewhere says nothing about the time."""
    found = set(pairs)
    return [(i, j) for i, j in pairs
            if len(words[i]) >= 4 or (i - 1, j - 1) in found or (i + 1, j + 1) in found]
