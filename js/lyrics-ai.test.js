import { describe, expect, test } from 'vitest';
import { describeLyrics, editableLyrics, jobStatusText, lyricsAiRequest } from './lyrics-ai.js';
import { lrcToTtml, parseTimedLyrics, plainLyricsToTtml } from './lyrics-format.js';

describe('AI lyrics', () => {
    test('keeps real line times as LRC stamps', () => {
        const ttml = lrcToTtml('[00:12.50]Hello there\n[00:15.00]General\n[00:24.00]Kenobi', 60);
        expect(editableLyrics(ttml, 60)).toBe('[00:12.50]Hello there\n[00:15.00]General\n[00:24.00]Kenobi');
        expect(describeLyrics({ lyrics: ttml, duration: 60 }).kind).toBe('line');
    });

    test('drops the made-up times of plain text', () => {
        const ttml = plainLyricsToTtml('One\nTwo\nThree', 90);
        expect(editableLyrics(ttml, 90)).toBe('One\nTwo\nThree');
        expect(describeLyrics({ lyrics: ttml, duration: 90 }).kind).toBe('plain');
    });

    test('joins syllables and keeps background vocals in parentheses', () => {
        const ttml = `<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata"><body><div>
            <p begin="1.000s" end="3.000s"><span begin="1.000s" end="1.400s">Hel</span><span begin="1.400s" end="1.900s">lo</span> <span begin="2.000s" end="2.500s">you</span><span ttm:role="x-bg"><span begin="2.500s" end="3.000s">yeah</span></span></p>
        </div></body></tt>`;
        expect(editableLyrics(ttml, 10)).toBe('[00:01.00]Hello you (yeah)');
        expect(describeLyrics({ lyrics: ttml, duration: 10 }).kind).toBe('word');
    });

    test('leaves section headings out', () => {
        const ttml = plainLyricsToTtml('[Intro]\nOne\nTwo', 90);
        expect(editableLyrics(ttml, 90)).toBe('One\nTwo');
    });

    test('leaves plain text and empty lyrics alone', () => {
        expect(editableLyrics('Just words\nMore words')).toBe('Just words\nMore words');
        expect(editableLyrics('')).toBe('');
        expect(describeLyrics({ lyrics: '' }).kind).toBe('none');
    });

    test('reads the TTML the service writes', () => {
        const ttml = `<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" xmlns:itunes="http://music.apple.com/lyric-ttml-internal" itunes:timing="Word"><body><div>
      <p begin="0:01.000" end="0:03.000" itunes:key="L1" ttm:agent="v1"><span begin="0:01.000" end="0:01.400">slee</span><span begin="0:01.400" end="0:02.000">ping</span> <span begin="0:02.100" end="0:03.000">now</span></p>
    </div></body></tt>`;
        const [line] = parseTimedLyrics(ttml, 10).lines;
        expect(line.words.map((word) => [word.text, word.begin, word.space])).toEqual([
            ['slee', 1000, false],
            ['ping', 1400, true],
            ['now', 2100, false],
        ]);
    });

    test('explains a missing service', async () => {
        const client = { authStore: { token: 't' } };
        const fetchImpl = async () => new Response('<html>bad gateway</html>', { status: 502 });
        await expect(lyricsAiRequest('/status', { client, fetchImpl })).rejects.toMatchObject({
            unavailable: true,
            message: 'The AI lyrics service is not running on this server.',
        });
    });

    test('shows job progress', () => {
        expect(jobStatusText({ status: 'running', stage: 'aligning', progress: 0.8 })).toBe(
            'Timing every syllable · 80%'
        );
    });
});
