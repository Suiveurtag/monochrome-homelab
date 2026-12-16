// Up Next in fullscreen, as Spicy Lyrics' NextUp.ts (Spikerko/spicy-lyrics, AGPL-3.0) builds it:
// a cover and two lines of type with no plate, at the bottom of the lyrics column. One body per
// track; a track that changes while it shows crossfades over the old one. Whether it is due (the
// last 30 seconds, the setting, repeat) is decided by the caller.

import { createTextScroller } from './text-scroller.js';

// The longest exit in fullscreen.css. Content is swapped only once it has finished.
const EXIT_MS = 220;
// The body crossfade when the next track changes while it shows.
const SWAP_MS = 180;

export function createNextUp(root) {
    let body = null;
    let shownId = null;
    let hiddenAt = 0;
    let pauseTimer = 0;

    function buildBody(next, shown) {
        const el = document.createElement('div');
        el.className = 'NextUpBody';

        const art = document.createElement('div');
        art.className = 'NextUpArt';
        if (next.image) {
            const img = document.createElement('img');
            img.alt = '';
            img.decoding = 'async';
            img.addEventListener('load', () => art.classList.add('Loaded'), { once: true });
            img.src = next.image;
            art.append(img);
        }

        const text = document.createElement('div');
        text.className = 'NextUpText';
        const label = document.createElement('span');
        label.className = 'NextUpLabel';
        label.textContent = 'Up Next';
        // Each line clips a single track the scroller moves.
        const line = (className, value) => {
            const box = document.createElement('span');
            box.className = className;
            const track = document.createElement('span');
            track.className = 'NextUpTrack';
            track.textContent = value;
            box.append(track);
            return box;
        };
        const title = line('NextUpTitle', next.title);
        const artist = line('NextUpArtist', next.artist);
        text.append(label, title, artist);
        el.append(art, text);
        root.append(el);

        // A body loaded ahead of its reveal waits paused; show() starts it.
        const scroller = createTextScroller(next.artist ? [title, artist] : [title], {
            holdOnReducedMotion: true,
            overflowClass: 'Overflowing',
            paused: !shown,
        });
        return { el, scroller };
    }

    function dropBody(old, fade) {
        if (!fade) {
            old.scroller.destroy();
            old.el.remove();
            return;
        }
        old.el.classList.add('Leaving');
        setTimeout(() => {
            old.scroller.destroy();
            old.el.remove();
        }, SWAP_MS + 40);
    }

    function setContent(next, crossfade) {
        if (body) dropBody(body, crossfade);
        body = buildBody(next, root.classList.contains('Shown'));
        shownId = next.id;
    }

    function show() {
        // Every reveal starts the title from its beginning.
        window.clearTimeout(pauseTimer);
        body?.scroller.resume();
        root.classList.add('Shown');
    }

    function hide() {
        root.classList.remove('Shown');
        hiddenAt = performance.now();
        // Hidden, the title's scroll would still restyle it every frame. It stops once the exit
        // has played, so it doesn't jump back to its start while still fading.
        const hiding = body;
        pauseTimer = window.setTimeout(() => {
            if (body === hiding && !root.classList.contains('Shown')) hiding?.scroller.pause();
        }, EXIT_MS);
    }

    return {
        /** `next` is { id, title, artist, image } or null; `wanted` says whether it is due. */
        update(next, wanted) {
            const isShown = root.classList.contains('Shown');
            if (!next || !wanted) {
                if (isShown) hide();
                // Loaded while hidden, so the cover is ready by the time it shows, and never
                // swapped during the exit.
                else if (next && next.id !== shownId && performance.now() - hiddenAt >= EXIT_MS)
                    setContent(next, false);
                return;
            }
            // The queue changed while it shows: the new track crossfades over the old.
            if (next.id !== shownId) setContent(next, isShown);
            if (!isShown) show();
        },
        destroy() {
            window.clearTimeout(pauseTimer);
            if (body) dropBody(body, false);
            body = null;
            shownId = null;
            root.classList.remove('Shown');
        },
    };
}
