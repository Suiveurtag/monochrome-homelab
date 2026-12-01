from lyrics_ai.anchor import match_words, solid


def test_repeated_choruses_stay_in_order():
    verse = "seems youre coming on".split()
    chorus = "breathe deeper let those colours run".split()
    ours = verse + chorus + ["interlude"] + verse + chorus
    # The first chorus was heard slightly wrong, the second one perfectly.
    heard = verse + "breathe deeper let those colors roll".split() + verse + chorus
    found = dict(match_words(ours, heard))
    assert found[len(verse)] == len(verse)
    assert found[len(verse) + 4] == len(verse) + 4  # "colours" / "colors"
    assert found[len(ours) - 1] == len(heard) - 1


def test_lone_short_words_are_not_evidence():
    words = ["the", "mountain", "of", "gold"]
    assert solid([(0, 0)], words) == []
    assert solid([(1, 0)], words) == [(1, 0)]
    assert solid([(2, 4), (3, 5)], words) == [(2, 4), (3, 5)]


def test_empty_input():
    assert match_words([], ["a"]) == [] and match_words(["a"], []) == []
