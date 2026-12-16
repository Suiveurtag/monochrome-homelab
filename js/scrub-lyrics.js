import { LyricsManager } from './lyrics.js';
import { parseTimedLyrics } from './lyrics-format.js';
import { playerBarEffectsSettings } from './storage.js';

// A silence this long between two lines gets its own "breathing dots" row.
const INTERLUDE_MIN_MS = 3500;
// Clicks shorter than this never open the preview, only real drags do.
const REVEAL_DELAY_MS = 140;
const SLOT_GUTTER_PX = 8;
// Room around the text for its blur to dissolve in; the rows are inset by BLEED_X_PX in player-refined.css.
const BLEED_X_PX = 14;
const BLEED_Y_PX = 6;
const NARROW_BAR_MAX_PX = 768;
// Below this width the time bubble stays visible and needs room above the track.
const TIME_BUBBLE_MAX_PX = 480;
const TIME_BUBBLE_SPACE_PX = 28;
// The line wheel is one spring chasing the current line, so fast drags and reversals keep their momentum.
const WHEEL_RESPONSE_S = 0.3;
const WHEEL_DAMPING = 0.86;
// The wheel never trails further than this many lines behind the thumb.
const WHEEL_MAX_LAG = 1.2;
const WHEEL_MIN_PITCH_PX = 18;
// Distance from the center, in lines, at which a row has fully dissolved.
const ROW_REACH = 0.85;
const ROW_BLUR_PX = 4;
// Smooths the word ink between pointer events.
const INK_LAG_MS = 45;

const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

function buildItems(lines) {
    const items = [];
    if (lines[0].begin >= INTERLUDE_MIN_MS) items.push({ type: 'gap', begin: 0, end: lines[0].begin });
    lines.forEach((line, index) => {
        items.push({ type: 'line', begin: line.begin, end: line.end, line });
        const next = lines[index + 1];
        if (next && next.begin - line.end >= INTERLUDE_MIN_MS) {
            items.push({ type: 'gap', begin: line.end, end: next.begin });
        }
    });
    return items;
}

function findFocus(items, timeMs) {
    let low = 0;
    let high = items.length - 1;
    let found = 0;
    while (low <= high) {
        const middle = (low + high) >> 1;
        if (items[middle].begin <= timeMs) {
            found = middle;
            low = middle + 1;
        } else {
            high = middle - 1;
        }
    }
    return found;
}

function progressBetween(timeMs, begin, end) {
    if (end <= begin) return timeMs >= end ? 1 : 0;
    return Math.max(0, Math.min(1, (timeMs - begin) / (end - begin)));
}

function buildLineElement(item) {
    const element = document.createElement('div');
    element.className = 'scrub-lyrics-row';

    if (item.type === 'gap') {
        element.classList.add('is-gap');
        for (let index = 0; index < 3; index++) {
            const dot = document.createElement('span');
            dot.className = 'scrub-lyrics-dot';
            element.appendChild(dot);
        }
        return element;
    }

    const text = document.createElement('span');
    text.className = 'scrub-lyrics-text';
    const { words } = item.line;
    if (!words) {
        text.textContent = item.line.text;
    } else {
        // Syllables of one word stay on one line; a space starts the next group.
        let group = null;
        words.forEach((word) => {
            if (!group) {
                group = document.createElement('span');
                group.className = 'scrub-lyrics-group';
                text.appendChild(group);
            }
            const span = document.createElement('span');
            span.className = word.background ? 'scrub-lyrics-word is-background' : 'scrub-lyrics-word';
            span.textContent = word.text;
            group.appendChild(span);
            if (word.space) {
                text.appendChild(document.createTextNode(' '));
                group = null;
            }
        });
    }
    element.appendChild(text);
    return element;
}

/**
 * Lyrics preview shown in place of the transport buttons while the seek bar is dragged.
 * Stays silent for tracks without time-synced lyrics.
 */
export function createScrubLyrics({ anchor, getTrack }) {
    let trackKey = null;
    let loadPromise = null;
    let items = null;
    let kind = 'line';

    let panel = null;
    let isActive = false;
    let isVisible = false;
    let revealTimer = 0;
    let frame = 0;
    let latestTimeSeconds = 0;
    let focus = null;
    let wheelPosition = 0;
    let wheelVelocity = 0;
    let wheelPitch = WHEEL_MIN_PITCH_PX;
    let inkTime = 0;
    let lastFrameAt = 0;
    const rows = new Map();
    const bar = anchor.closest('.now-playing-bar');

    const ensurePanel = () => {
        if (panel) return;
        panel = document.createElement('div');
        panel.className = 'scrub-lyrics';
        panel.setAttribute('aria-hidden', 'true');
        document.body.appendChild(panel);
    };

    const reset = () => {
        trackKey = null;
        loadPromise = null;
        items = null;
        hide();
    };

    const load = () => {
        const track = getTrack();
        if (!track) return Promise.resolve(null);
        const key = `${track.id}:${track.lyrics ? track.lyrics.length : 0}`;
        if (key === trackKey && loadPromise) return loadPromise;

        trackKey = key;
        items = null;
        loadPromise = (async () => {
            let manager;
            try {
                manager = LyricsManager.instance;
            } catch {
                return null;
            }
            const fetched = await manager.fetchLyrics(track.id, track);
            const candidates = [fetched?.ttml, fetched?.subtitles, track.lyrics];
            for (const candidate of candidates) {
                const parsed = parseTimedLyrics(candidate, track.duration);
                if (!parsed) continue;
                if (trackKey === key) {
                    items = buildItems(parsed.lines);
                    kind = parsed.kind;
                    if (isActive && !isVisible && !revealTimer) reveal();
                }
                return parsed;
            }
            return null;
        })().catch((error) => {
            console.warn('Scrub lyrics preview unavailable:', error);
            // Let the next hover or drag retry after a transient failure.
            if (trackKey === key) trackKey = null;
            return null;
        });
        return loadPromise;
    };

    const place = () => {
        const track = anchor.getBoundingClientRect();
        const barRect = bar.getBoundingClientRect();
        // Wide bars lend the column of the progress row, narrow ones their whole width.
        const isNarrow = window.innerWidth <= NARROW_BAR_MAX_PX;
        const column = isNarrow ? barRect : anchor.parentElement.getBoundingClientRect();
        const inset = isNarrow ? SLOT_GUTTER_PX * 2 : 0;
        const bubble = window.innerWidth <= TIME_BUBBLE_MAX_PX ? TIME_BUBBLE_SPACE_PX : 0;
        const top = barRect.top + SLOT_GUTTER_PX;
        panel.style.left = `${column.left + inset - BLEED_X_PX}px`;
        panel.style.width = `${column.width - (inset - BLEED_X_PX) * 2}px`;
        panel.style.top = `${top - BLEED_Y_PX}px`;
        const height = track.top - SLOT_GUTTER_PX - bubble - top;
        panel.style.height = `${height + BLEED_Y_PX * 2}px`;
        wheelPitch = Math.max(WHEEL_MIN_PITCH_PX, height * 0.6);
    };

    const fitRow = (row) => {
        row.classList.remove('is-long');
        const text = row.querySelector('.scrub-lyrics-text');
        row.classList.toggle('is-long', Boolean(text) && text.offsetWidth > row.clientWidth);
    };

    const timeMs = () => {
        let offset = 0;
        try {
            offset = LyricsManager.instance.getPlaybackOffset(getTrack()?.id);
        } catch {
            offset = 0;
        }
        // Same convention as the lyrics panel: a positive offset delays lyrics.
        return latestTimeSeconds * 1000 - offset;
    };

    const paintInk = (index) => {
        const item = items[index];
        const row = rows.get(index);
        if (item.type === 'gap') {
            const progress = progressBetween(inkTime, item.begin, item.end);
            row.querySelectorAll('.scrub-lyrics-dot').forEach((dot, dotIndex) => {
                dot.style.setProperty('--p', Math.max(0, Math.min(1, progress * 3 - dotIndex)).toFixed(3));
            });
            return;
        }
        const { words } = item.line;
        if (!words) return;
        row.querySelectorAll('.scrub-lyrics-word').forEach((span, wordIndex) => {
            const progress = progressBetween(inkTime, words[wordIndex].begin, words[wordIndex].end);
            span.style.setProperty('--p', progress.toFixed(3));
            span.classList.toggle('is-singing', progress > 0 && progress < 1);
        });
    };

    const paintRows = () => {
        rows.forEach((row, index) => {
            if (Math.abs(index - wheelPosition) < ROW_REACH) return;
            row.remove();
            rows.delete(index);
        });
        const first = Math.max(0, Math.ceil(wheelPosition - ROW_REACH));
        const last = Math.min(items.length - 1, Math.floor(wheelPosition + ROW_REACH));
        for (let index = first; index <= last; index++) {
            const offset = index - wheelPosition;
            const distance = Math.min(1, Math.abs(offset) / ROW_REACH);
            let row = rows.get(index);
            if (!row) {
                row = buildLineElement(items[index]);
                rows.set(index, row);
                panel.appendChild(row);
                fitRow(row);
            }
            row.style.opacity = (1 - distance).toFixed(3);
            row.style.transform = `translateY(${(offset * wheelPitch).toFixed(2)}px) scale(${(1 - distance * 0.1).toFixed(4)})`;
            row.style.filter = distance < 0.02 ? 'none' : `blur(${(distance * ROW_BLUR_PX).toFixed(2)}px)`;
            paintInk(index);
        }
    };

    const snap = () => {
        wheelPosition = focus;
        wheelVelocity = 0;
        inkTime = timeMs();
    };

    const advance = (seconds) => {
        wheelPosition = Math.max(focus - WHEEL_MAX_LAG, Math.min(focus + WHEEL_MAX_LAG, wheelPosition));
        const frequency = (2 * Math.PI) / WHEEL_RESPONSE_S;
        // Small fixed steps keep the spring stable when a frame is dropped.
        const steps = Math.max(1, Math.ceil(seconds / 0.004));
        const step = seconds / steps;
        for (let index = 0; index < steps; index++) {
            const pull = frequency * frequency * (focus - wheelPosition);
            wheelVelocity += (pull - 2 * WHEEL_DAMPING * frequency * wheelVelocity) * step;
            wheelPosition += wheelVelocity * step;
        }
        inkTime += (timeMs() - inkTime) * (1 - Math.exp((-seconds * 1000) / INK_LAG_MS));
    };

    const paint = (now) => {
        frame = 0;
        if (!items || focus == null) return;
        // Once released, the wheel only finishes its move while the panel fades out.
        if (isVisible) focus = findFocus(items, timeMs());
        const seconds = lastFrameAt ? Math.min(0.05, (now - lastFrameAt) / 1000) : 1 / 60;
        lastFrameAt = now;
        if (reduceMotion.matches) snap();
        else advance(seconds);

        const isSettled =
            Math.abs(focus - wheelPosition) < 0.002 &&
            Math.abs(wheelVelocity) < 0.02 &&
            Math.abs(timeMs() - inkTime) < 2;
        if (isSettled) snap();
        paintRows();
        if (isSettled) lastFrameAt = 0;
        else schedulePaint();
    };

    const schedulePaint = () => {
        if (!frame) frame = requestAnimationFrame(paint);
    };

    function reveal() {
        window.clearTimeout(revealTimer);
        revealTimer = 0;
        if (!isActive || !items) return;
        ensurePanel();
        panel.replaceChildren();
        rows.clear();
        panel.dataset.mode = kind;
        place();
        isVisible = true;
        focus = findFocus(items, timeMs());
        snap();
        paintRows();
        // Force the start state so the entrance transition runs on first show.
        void panel.offsetWidth;
        panel.classList.add('is-visible');
        bar.classList.add('is-previewing-lyrics');
    }

    function hide() {
        window.clearTimeout(revealTimer);
        revealTimer = 0;
        isActive = false;
        if (!isVisible) return;
        isVisible = false;
        panel?.classList.remove('is-visible');
        bar.classList.remove('is-previewing-lyrics');
    }

    window.addEventListener('player-track-changed', reset);
    window.addEventListener('resize', () => {
        if (!isVisible) return;
        place();
        rows.forEach(fitRow);
        paintRows();
    });

    return {
        prefetch: () => {
            if (playerBarEffectsSettings.areScrubLyricsEnabled()) load();
        },
        start(timeSeconds) {
            // Read on every drag so toggling the setting applies without a reload.
            if (!playerBarEffectsSettings.areScrubLyricsEnabled()) return;
            latestTimeSeconds = timeSeconds;
            isActive = true;
            load();
            window.clearTimeout(revealTimer);
            revealTimer = window.setTimeout(reveal, REVEAL_DELAY_MS);
        },
        update(timeSeconds) {
            if (!isActive) return;
            const moved = Math.abs(timeSeconds - latestTimeSeconds) > 0.25;
            latestTimeSeconds = timeSeconds;
            if (!isVisible && moved && revealTimer) reveal();
            schedulePaint();
        },
        end: hide,
    };
}
