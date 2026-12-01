// Client for the optional AI lyrics service (services/lyrics-ai).
import { pb } from './accounts/config.js';
import { isTtml, parseLrc, parseTimedLyrics } from './lyrics-format.js';

export const LYRICS_AI_LANGUAGES = [
    ['', 'Detect automatically'],
    ['en', 'English'],
    ['fr', 'French'],
    ['de', 'German'],
    ['es', 'Spanish'],
    ['it', 'Italian'],
    ['pt', 'Portuguese'],
    ['nl', 'Dutch'],
    ['ja', 'Japanese'],
    ['ko', 'Korean'],
    ['zh', 'Chinese'],
    ['ru', 'Russian'],
];

export const ACTIVE_JOB_STATES = new Set(['queued', 'running']);

export async function lyricsAiRequest(path, { client = pb, fetchImpl = fetch, ...options } = {}) {
    let response;
    try {
        response = await fetchImpl(`/api/lyrics-ai${path}`, {
            ...options,
            headers: {
                Authorization: `Bearer ${client.authStore.token}`,
                ...(options.body ? { 'Content-Type': 'application/json' } : {}),
            },
        });
    } catch {
        throw Object.assign(new Error('Could not reach the server. Check your connection.'), { status: 0 });
    }
    if (response.status === 204) return null;
    const result = await response.json().catch(() => null);
    if (response.ok && result) return result;
    // Without the service, the proxy answers with an HTML error page or the app shell.
    const unavailable = !result || [502, 503, 504].includes(response.status);
    const message = unavailable
        ? 'The AI lyrics service is not running on this server.'
        : result.error || result.message || 'The AI lyrics request failed.';
    throw Object.assign(new Error(message), { status: response.status, unavailable });
}

const timestamp = (milliseconds) => {
    const centiseconds = Math.max(0, Math.round(milliseconds / 10));
    const pad = (value) => String(value).padStart(2, '0');
    return `[${pad(Math.floor(centiseconds / 6000))}:${pad(Math.floor(centiseconds / 100) % 60)}.${pad(centiseconds % 100)}]`;
};

// Monochrome shares the song equally between the lines of plain text. Those times mean nothing.
function isEvenlySpread(lines) {
    if (lines.length < 3 || lines[0].begin > 10) return false;
    const lengths = lines.map((line) => line.end - line.begin);
    return Math.max(...lengths) - Math.min(...lengths) <= 5;
}

// "[Chorus]" and the like are headings, not words anyone sings.
const isHeading = (text) => /^\s*\[[^\]]*\]\s*$/.test(text);

function lineText(line) {
    if (!line.words?.some((word) => word.background)) return line.text;
    const join = (words) => words.reduce((text, word) => text + word.text + (word.space ? ' ' : ''), '').trim();
    const main = join(line.words.filter((word) => !word.background));
    return `${main} (${join(line.words.filter((word) => word.background))})`.trim();
}

/**
 * A track's stored lyrics as text a person can read and correct. Real line times are kept as
 * LRC stamps because they make the result more accurate.
 */
export function editableLyrics(content, durationSeconds = 0) {
    const source = String(content || '').trim();
    if (!source) return '';
    const timed = parseTimedLyrics(source, durationSeconds);
    if (timed) {
        const spread = isEvenlySpread(timed.lines);
        return timed.lines
            .filter((line) => !isHeading(line.text))
            .map((line) => `${spread ? '' : timestamp(line.begin)}${lineText(line)}`)
            .join('\n');
    }
    if (!isTtml(source)) return source;
    const document = new DOMParser().parseFromString(source, 'application/xml');
    return Array.from(document.getElementsByTagNameNS('*', 'p'))
        .map((paragraph) => paragraph.textContent.replace(/\s+/g, ' ').trim())
        .filter((line) => line && !isHeading(line))
        .join('\n');
}

export function describeLyrics(track) {
    const source = String(track?.lyrics || '').trim();
    if (!source) return { kind: 'none', label: track?.useSpicyLyrics ? 'Spicy Lyrics' : 'No lyrics' };
    const timed = parseTimedLyrics(source, track.duration);
    if (timed?.kind === 'word') return { kind: 'word', label: 'Word-synced' };
    if (timed && !isEvenlySpread(timed.lines)) return { kind: 'line', label: 'Line-synced' };
    if (timed || isTtml(source) || !parseLrc(source).length) return { kind: 'plain', label: 'Unsynced lyrics' };
    return { kind: 'line', label: 'Line-synced' };
}

export function jobStatusText(job) {
    if (job.status === 'queued') return 'Waiting in line';
    if (job.status === 'failed') return job.error || 'Generation failed';
    if (job.status === 'cancelled') return 'Cancelled';
    if (job.status === 'done') return job.applied ? 'Added to the track' : 'Ready to review';
    const stages = {
        starting: 'Starting',
        separating: 'Isolating the vocals',
        transcribing: 'Writing down the lyrics',
        locating: 'Finding where each line is sung',
        aligning: 'Timing every syllable',
        'retrying on CPU': 'Not enough GPU memory, retrying on the CPU',
    };
    return `${stages[job.stage] || 'Working'} · ${Math.round((job.progress || 0) * 100)}%`;
}
