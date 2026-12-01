"""Reading the lyrics a member already has, before the aligner times them. Pure text work."""

import re

LANGUAGES = ("en", "fr", "de", "es", "it", "ja", "ko", "zh", "ru", "pt", "nl")

# Autolyrics only tells English from German; French text would otherwise be phonemised as
# English, which ruins its syllable timing.
STOP_WORDS = {
    "en": "the and you i'm is my it to me don't that of your with what know can't".split(),
    "fr": "je tu le la les et des est pas que qui dans mon ma j'ai c'est moi toi une pour avec ne sur".split(),
    "de": "ich und nicht der die das ist du mit auf bin mein ein mir dich wir".split(),
    "es": "que de no el los y es mi tu yo por con una pero como cuando estoy".split(),
    "it": "che non il di e sono mi ti per una con ma come io della nel più".split(),
}

SCRIPTS = (("ko", 0xAC00, 0xD7A3, 0.2), ("ja", 0x3040, 0x30FF, 0.05),
           ("zh", 0x4E00, 0x9FFF, 0.2), ("ru", 0x0400, 0x04FF, 0.2))


def guess_language(text: str) -> str | None:
    letters = [ord(c) for c in text if c.isalpha()]
    if not letters:
        return None
    for language, first, last, share in SCRIPTS:
        if sum(first <= c <= last for c in letters) / len(letters) >= share:
            return language
    words = re.findall(r"[^\W\d_]+(?:'[^\W\d_]+)?", text.lower().replace("’", "'"))
    votes = {lang: sum(w in set(hints) for w in words) for lang, hints in STOP_WORDS.items()}
    best = max(votes, key=votes.get)
    return best if votes[best] else None


def is_evenly_spread(begins: list[float], ends: list[float]) -> bool:
    """Monochrome turns plain text into TTML by sharing the song equally between the lines.
    Those times mean nothing and must not guide the aligner."""
    if len(begins) < 3 or begins[0] > 0.01:
        return False
    lengths = [end - begin for begin, end in zip(begins, ends)]
    return max(lengths) - min(lengths) <= 0.005


def is_section_label(line: str) -> bool:
    """"[Chorus]" and the like are headings, not words anyone sings."""
    return re.fullmatch(r"\s*\[[^\]]*\]\s*", line) is not None


def move_leading_spaces(ttml: str) -> str:
    return re.sub(r"(<span\b[^>]*(?<!/)>)(\s+)", r"\2\1", ttml)
