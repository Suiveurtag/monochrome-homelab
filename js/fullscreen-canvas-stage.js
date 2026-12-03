// Canvas Stage for the fullscreen player, adapted from Spicy Lyrics' CanvasImmersive
// (src/components/DynamicBG/CanvasImmersive.ts and src/css/CanvasImmersive.css, revision 7c637a2).
// See SPICY-LYRICS-NOTICE.md for the license.
//
// The song's Canvas (or motion artwork) plays edge to edge on the media side of the screen,
// feathered only where it meets the lyrics. Behind it, an 80px-wide blurred render of the current
// frame is stretched over the whole page, so the blur costs a few thousand pixels instead of a
// full-screen filter and the two read as one surface. Two layers crossfade between songs, so a song
// change never shows the backdrop through the stage.
//
// Monochrome differences: Spotify's Canvas API, remote config and NowBar are replaced by a URL the
// player already knows (MP4 or HLS) and the fullscreen media column; placement is decided by the
// caller (ui.js) since both the Canvas and the motion artwork URL are known up front.

// Matches --fsp-canvas-fade in fullscreen.css.
const FADE_MS = 900;
const AMBIENT_WIDTH = 80;
// Canvases run at 24 to 30 fps, so redrawing the backdrop faster buys nothing.
const AMBIENT_INTERVAL_MS = 1000 / 30;
// Same grade as the Kawarp background, so lyrics contrast is unchanged.
const AMBIENT_FILTER = 'blur(5px) saturate(2.5) brightness(0.65)';
// The feather is this share of the NowBar width (--StageFeather in CanvasImmersive.css).
const FEATHER = 0.45;
// A canvas that has not produced a frame by then is treated as failed.
const FIRST_FRAME_TIMEOUT_MS = 8000;

const isHls = (url) => /\.m3u8(?:$|[?#])/i.test(String(url || ''));

function createVideo() {
    const video = document.createElement('video');
    video.muted = true;
    video.loop = true;
    video.playsInline = true;
    video.preload = 'auto';
    video.disablePictureInPicture = true;
    video.setAttribute('aria-hidden', 'true');
    video.tabIndex = -1;
    return video;
}

function createLayer() {
    const box = document.createElement('div');
    box.className = 'fsp-canvas-layer';
    const video = createVideo();
    box.append(video);
    return { box, video, detach: null, key: null, releaseTimer: null };
}

async function attachSource(video, url) {
    if (isHls(url) && !video.canPlayType('application/vnd.apple.mpegurl')) {
        const Hls = (await import('hls.js')).default;
        if (!Hls.isSupported()) throw new Error('HLS is not supported');
        const hls = new Hls({ capLevelToPlayerSize: true });
        hls.loadSource(url);
        hls.attachMedia(video);
        let failed = null;
        hls.on(Hls.Events.ERROR, (_event, data) => {
            if (data.fatal) failed = data;
        });
        return {
            detach: () => {
                hls.destroy();
                video.removeAttribute('src');
                video.load();
            },
            failed: () => failed,
        };
    }
    video.src = url;
    return {
        detach: () => {
            video.removeAttribute('src');
            video.load();
        },
        failed: () => video.error,
    };
}

function waitForFrame(video, isFailed) {
    if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && !video.seeking) return Promise.resolve(true);
    return new Promise((resolve) => {
        const cleanup = new AbortController();
        const done = (ok) => {
            cleanup.abort();
            window.clearInterval(poll);
            window.clearTimeout(timer);
            resolve(ok);
        };
        const check = () => {
            if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && !video.seeking) done(true);
        };
        video.addEventListener('loadeddata', check, { signal: cleanup.signal });
        video.addEventListener('seeked', check, { signal: cleanup.signal });
        video.addEventListener('error', () => done(false), { signal: cleanup.signal });
        // HLS errors arrive through hls.js, not the element.
        const poll = window.setInterval(() => {
            if (isFailed()) done(false);
        }, 250);
        const timer = window.setTimeout(() => done(false), FIRST_FRAME_TIMEOUT_MS);
    });
}

export class FullscreenCanvasStage {
    /**
     * @param {object} options
     * @param {HTMLElement} options.host The overlay; receives `.fsp-canvas-active` while the stage shows.
     * @param {HTMLElement} options.before The element the backdrop and stage are inserted before.
     * @param {() => HTMLElement | null} options.getMediaColumn The column the stage covers.
     * @param {() => 'left' | 'right'} options.getSide Which side the media column sits on.
     * @param {() => boolean} options.isCentered Whether the media column is alone and centred (lyrics hidden).
     */
    constructor({ host, before, getMediaColumn, getSide, isCentered }) {
        this.host = host;
        this.before = before;
        this.getMediaColumn = getMediaColumn;
        this.getSide = getSide;
        this.isCentered = isCentered;
        this.active = false;
        this.visible = true;
        this.shown = false;
        this.playing = false;
        this.generation = 0;
        this.failedKeys = new Set();
        /** Called with true once the stage covers the page, false once it gives it back. */
        this.onShownChange = null;
        /** Called just before the overlay's class flips; may return a function to run just after. */
        this.beforeShownChange = null;

        this.ambient = document.createElement('canvas');
        this.ambient.className = 'fsp-canvas-ambient';
        this.ambient.setAttribute('aria-hidden', 'true');
        this.ambient.width = AMBIENT_WIDTH;
        this.ambient.height = Math.round((AMBIENT_WIDTH * 9) / 16);
        this.ambientCtx = this.ambient.getContext('2d', { alpha: false });
        if (this.ambientCtx) this.ambientCtx.filter = AMBIENT_FILTER;
        this.ambientPrimed = false;
        this.lastAmbientDraw = 0;
        this.lastAmbientTime = -1;
        this.ambientFrame = 0;

        this.stage = document.createElement('div');
        this.stage.className = 'fsp-canvas-stage';
        this.stage.setAttribute('aria-hidden', 'true');
        // The stage masks the side; the frame carries the bottom veil (one mask per element).
        const frame = document.createElement('div');
        frame.className = 'fsp-canvas-frame';
        this.layers = [createLayer(), createLayer()];
        this.current = 0;
        frame.append(this.layers[0].box, this.layers[1].box);
        this.stage.append(frame);

        before.before(this.ambient, this.stage);

        this.resizeObserver = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => this.layout());
        this.resizeObserver?.observe(host);
        const column = getMediaColumn();
        if (column) this.resizeObserver?.observe(column);
        this.onVisibility = () => this.syncPlayback();
        document.addEventListener('visibilitychange', this.onVisibility);
        this.layout();
    }

    get currentKey() {
        return this.layers[this.current].key;
    }

    /** Places the stage over the media column and sizes the backdrop to the page's aspect ratio. */
    layout() {
        const column = this.getMediaColumn();
        const hostRect = this.host.getBoundingClientRect();
        if (column && hostRect.width) {
            const rect = column.getBoundingClientRect();
            // Spicy's geometry (CanvasImmersive.css + ContentBox.css): the stage is sized off the page,
            // not the cover, so the crop of the video doesn't change with the cover size or UI scale.
            // --NowBarWidth = min(30cqw, 52cqh) × 1.1, --StageFeather = 0.45 × that, and the side stage
            // runs from the screen edge over --NowBarLeftSpacing (50cqw − 1.25 × width) + the NowBar.
            const nowBar = Math.min(hostRect.width * 0.3, hostRect.height * 0.52) * 1.1;
            const feather = Math.round(nowBar * FEATHER);
            const centered = this.isCentered();
            let left;
            let width;
            if (centered) {
                width = nowBar + feather * 2;
                left = rect.left - hostRect.left + rect.width / 2 - width / 2;
            } else {
                const spicyWidth = hostRect.width / 2 - nowBar * 1.25 + nowBar + feather;
                if (this.getSide() === 'right') {
                    // Never narrower than the column itself, should a large cover push past it.
                    width = Math.max(spicyWidth, hostRect.right - rect.left + feather);
                    left = hostRect.width - width;
                } else {
                    width = Math.max(spicyWidth, rect.right - hostRect.left + feather);
                    left = 0;
                }
            }
            this.stage.style.setProperty('--fsp-stage-feather', `${feather}px`);
            this.stage.style.left = `${Math.round(left)}px`;
            this.stage.style.width = `${Math.round(width)}px`;
            this.stage.dataset.fade = centered ? 'both' : this.getSide() === 'right' ? 'left' : 'right';
        }
        const { clientWidth: w, clientHeight: h } = this.host;
        if (!w || !h || !this.ambientCtx) return;
        const height = Math.max(1, Math.round((AMBIENT_WIDTH * h) / w));
        if (this.ambient.height !== height) {
            // Resizing a canvas clears it and resets its context, the filter included.
            this.ambient.height = height;
            this.ambientCtx.filter = AMBIENT_FILTER;
            this.ambientPrimed = false;
            this.lastAmbientTime = -1;
        }
    }

    releaseLayer(layer) {
        window.clearTimeout(layer.releaseTimer);
        layer.releaseTimer = null;
        layer.video.pause();
        layer.box.classList.remove('is-current', 'is-leaving');
        if (layer.detach) {
            layer.detach();
            // Chromium keeps currentSrc after the source is gone; a fresh element doesn't.
            const fresh = createVideo();
            layer.video.replaceWith(fresh);
            layer.video = fresh;
        }
        layer.detach = null;
        layer.key = null;
        delete layer.box.dataset.source;
    }

    /**
     * Plays a source on the stage, crossfading from whatever shows now.
     * Resolves false when the source can't play; it is then remembered as failed.
     */
    async show({ key, url, kind = 'canvas' }) {
        if (!url || this.failedKeys.has(key)) {
            this.hide();
            return false;
        }
        const generation = ++this.generation;
        const currentLayer = this.layers[this.current];
        if (currentLayer.key === key) {
            this.activate();
            this.syncPlayback();
            return true;
        }

        const nextIndex = this.current === 0 ? 1 : 0;
        const next = this.layers[nextIndex];
        this.releaseLayer(next);
        let attached;
        try {
            attached = await attachSource(next.video, url);
        } catch (error) {
            if (generation !== this.generation) return false;
            return this.fail(key, error);
        }
        if (generation !== this.generation) {
            attached.detach();
            return false;
        }
        next.detach = attached.detach;
        next.key = key;
        next.box.dataset.source = kind;
        next.video.play().catch(() => {});
        const ok = await waitForFrame(next.video, attached.failed);
        if (generation !== this.generation) return false;
        if (!ok) {
            this.releaseLayer(next);
            return this.fail(key, attached.failed());
        }

        const previous = this.layers[this.current];
        this.current = nextIndex;
        next.box.classList.add('is-current');
        previous.box.classList.replace('is-current', 'is-leaving');
        this.activate();
        this.syncPlayback();

        window.clearTimeout(previous.releaseTimer);
        previous.releaseTimer = window.setTimeout(() => {
            previous.releaseTimer = null;
            if (this.layers[this.current] !== previous) this.releaseLayer(previous);
        }, FADE_MS);
        return true;
    }

    fail(key, error) {
        console.warn('Canvas stage could not play', key, error);
        this.failedKeys.add(key);
        this.hide();
        return false;
    }

    activate() {
        if (this.active) return;
        this.active = true;
        this.ambientPrimed = false;
        this.layout();
        this.updateShown();
        this.startAmbient();
    }

    /** Hides the stage without unloading it (the cover shows while paused, for instance). */
    setVisible(visible) {
        this.visible = Boolean(visible);
        this.updateShown();
        this.syncPlayback();
    }

    updateShown() {
        const shown = this.active && this.visible;
        const changing = shown !== this.host.classList.contains('fsp-canvas-active');
        const settle = changing ? this.beforeShownChange?.(shown) : null;
        this.host.classList.toggle('fsp-canvas-active', shown);
        settle?.();
        if (shown === this.shown) return;
        this.shown = shown;
        this.onShownChange?.(shown);
    }

    /** Fades the stage out and lets the cover and the regular background back in. */
    hide() {
        this.generation += 1;
        if (!this.active) {
            for (const layer of this.layers) if (!layer.box.classList.contains('is-current')) this.releaseLayer(layer);
            return;
        }
        this.active = false;
        this.updateShown();
        const generation = this.generation;
        window.setTimeout(() => {
            if (generation !== this.generation || this.active) return;
            for (const layer of this.layers) this.releaseLayer(layer);
            window.cancelAnimationFrame(this.ambientFrame);
            this.ambientFrame = 0;
        }, FADE_MS);
    }

    setPlaying(playing) {
        this.playing = Boolean(playing);
        this.syncPlayback();
    }

    syncPlayback() {
        // A hidden tab keeps decoding a playing video even though none of it is drawn.
        const shouldPlay = this.shown && this.playing && !document.hidden;
        this.layers.forEach((layer, index) => {
            if (!layer.key) return;
            if (shouldPlay && index === this.current) layer.video.play().catch(() => {});
            else layer.video.pause();
        });
        // A paused frame still has to reach the backdrop once.
        this.lastAmbientTime = -1;
    }

    startAmbient() {
        if (this.ambientFrame || !this.ambientCtx) return;
        const draw = (timestamp) => {
            this.ambientFrame = this.active ? requestAnimationFrame(draw) : 0;
            if (!this.active || timestamp - this.lastAmbientDraw < AMBIENT_INTERVAL_MS) return;
            const video = this.layers[this.current].video;
            if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || video.currentTime === this.lastAmbientTime)
                return;
            if (!video.videoWidth || !video.videoHeight) return;
            this.lastAmbientDraw = timestamp;
            this.lastAmbientTime = video.currentTime;
            const { width: w, height: h } = this.ambient;
            const scale = Math.max(w / video.videoWidth, h / video.videoHeight) * 1.3;
            const dw = video.videoWidth * scale;
            const dh = video.videoHeight * scale;
            // Blending into the previous frame keeps the glow from flickering with fast cuts.
            this.ambientCtx.globalAlpha = this.ambientPrimed ? 0.3 : 1;
            try {
                this.ambientCtx.drawImage(video, (w - dw) / 2, (h - dh) / 2, dw, dh);
                this.ambientPrimed = true;
            } catch {
                // A cross-origin frame taints nothing here (no readback), but a decode error can throw.
            }
        };
        this.ambientFrame = requestAnimationFrame(draw);
    }

    dispose() {
        this.generation += 1;
        this.active = false;
        window.cancelAnimationFrame(this.ambientFrame);
        this.ambientFrame = 0;
        this.resizeObserver?.disconnect();
        document.removeEventListener('visibilitychange', this.onVisibility);
        for (const layer of this.layers) this.releaseLayer(layer);
        this.active = false;
        this.updateShown();
        this.onShownChange = null;
        this.ambient.remove();
        this.stage.remove();
    }
}
