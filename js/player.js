import {
    REPEAT_MODE,
    formatTime,
    getTrackArtists,
    getTrackTitle,
    getTrackArtistsHTML,
    createQualityBadgeHTML,
    escapeHtml,
    deriveTrackQuality,
} from './utils.js';
import {
    queueManager,
    replayGainSettings,
    exponentialVolumeSettings,
    audioEffectsSettings,
    radioSettings,
    autoplaySettings,
    binauralDspSettings,
    contentBlockingSettings,
    gaplessPlaybackSettings,
    crossfadeSettings,
    sleepTimerSettings,
} from './storage.js';
import { audioContextManager } from './audio-context.js';
import { isIos, isSafari } from './platform-detection.js';
import { db } from './db.js';
import { getProxyUrl } from './proxy-utils.js';
import { isVideoArtwork } from './animated-artwork.js';
import { hydrateQueuedTracks } from './queue-track-hydration.js';
import { getTrackDisplayAlbum, getTrackPlayerArtwork, getTrackPlayerCanvas } from './track-versions.js';
import { realRandom } from './recommendation-engine.js';
import { shuffleTracks } from './recommendation-settings.js';
import {
    getApiQuality,
    getAvailableQualityOptions,
    PLAYBACK_QUALITY_OPTIONS,
    getNextLowerQuality,
    getQualityOption,
    getTrackQualityAvailability,
    normalizePlaybackQuality,
    resolvePlaybackQuality,
} from './player-quality.js';

import { SVG_ATMOS } from './icons.js';

// The fade lasts up to a minute, never more than 40% of the timer, so short timers still play.
const SLEEP_FADE_MS = 60_000;

function describeSleepRemaining(ms) {
    const seconds = Math.ceil(ms / 1000);
    if (seconds < 60) return `${seconds} s`;
    const minutes = Math.ceil(seconds / 60);
    if (minutes < 60) return `${minutes} min`;
    const rest = minutes % 60;
    return rest ? `${Math.floor(minutes / 60)} h ${rest} min` : `${minutes / 60} h`;
}
import { UIRenderer } from './ui.js';
import { MediaSession } from '@capgo/capacitor-media-session';

export class Player {
    static #instance = null;

    static get instance() {
        if (!Player.#instance) {
            throw new Error('Player is not initialized. Call Player.initialize(audioElement, api) first.');
        }
        return Player.#instance;
    }

    /** @private */
    constructor(audioElement, api, quality = 'LOSSLESS') {
        this.audio = audioElement;
        this.audioDecks = [audioElement, document.getElementById('audio-player-gapless')].filter(Boolean);
        this.video = document.getElementById('video-player');
        this.api = api;
        this.quality = quality;
        this.requestedQualityProfile = normalizePlaybackQuality(
            localStorage.getItem('adaptive-playback-quality') || 'auto'
        );
        this.effectiveQualityProfile = null;
        this.qualityFallbackReason = null;
        this.qualityFallbackInFlight = false;
        this.queue = [];
        this.shuffledQueue = [];
        this.originalQueueBeforeShuffle = [];
        this.currentQueueIndex = -1;
        this.shuffleActive = false;
        this.repeatMode = REPEAT_MODE.OFF;
        this.preloadCache = new Map();
        this._pendingPreload = false;
        setInterval(this.checkPreloadConditions.bind(this), 2000);
        this.preloadAbortController = null;
        this.currentTrack = null;
        this.boundTrackMetadataUpdated = (event) => {
            const track = event.detail?.track;
            if (!track || event.detail?.trackId == null) return;
            const hydrated = hydrateQueuedTracks(
                [this.queue, this.shuffledQueue, this.originalQueueBeforeShuffle, [this.currentTrack]],
                [track]
            );
            if (!hydrated) return;
            queueManager.saveQueue({
                queue: this.queue,
                shuffledQueue: this.shuffledQueue,
                originalQueueBeforeShuffle: this.originalQueueBeforeShuffle,
                currentQueueIndex: this.currentQueueIndex,
                shuffleActive: this.shuffleActive,
                repeatMode: this.repeatMode,
                sourceContext: this.sourceContext,
            });
        };
        this.sourceContext = null;
        this.currentRgValues = null;
        this.userVolume = parseFloat(localStorage.getItem('volume') || '0.7');
        this.isFallbackRetry = false;
        this.isFallbackInProgress = false;
        this.autoplayBlocked = false;
        this._recentlyPlayedIds = [];
        this._maxRecentlyPlayed = 100;
        this._crossfadeInFlight = false;
        this._gaplessInFlight = false;
        this._crossfadeOutgoingTrackId = null;
        this.isIOS = isIos;
        this.isPwa =
            typeof window !== 'undefined' &&
            (window.matchMedia?.('(display-mode: standalone)')?.matches || window.navigator?.standalone === true);

        this.hls = null;
        // Sleep timer: { mode: 'duration' | 'track', endTime?, total } while running.
        this.sleepTimer = null;
        this.sleepTimerInterval = null;
        this.sleepFadeGain = 1;
        // Artist popular tracks state
        this.artistPopularTracksState = {
            artistId: null,
            offset: 0,
            initialTracks: [],
            isFetching: false,
            hasMore: true,
        };
    }

    static async initialize(audioElement, api, quality) {
        if (Player.#instance) {
            throw new Error('Player is already initialized');
        }

        const player = new Player(audioElement, api, quality);
        await player.init();
        Player.#instance = player;
        return player;
    }

    async init() {
        // Apply audio effects when track is ready
        this.audio.addEventListener('canplay', () => {
            this.applyAudioEffects();
        });
        if (this.video) {
            this.video.addEventListener('canplay', () => {
                this.applyAudioEffects();
            });
        }

        const waitForImagesLoading = () => {
            const images = Array.from(document.images).filter((img) => !img.complete);
            if (images.length === 0) return Promise.resolve();
            return Promise.all(
                images.map(
                    (img) =>
                        new Promise((res) => {
                            img.onload = img.onerror = res;
                        })
                )
            );
        };

        if (document.readyState !== 'complete') {
            await new Promise((resolve) => window.addEventListener('load', resolve));
        }
        await waitForImagesLoading();

        // Initialize Shaka player
        const shaka = await import('shaka-player');
        shaka.polyfill.installAll();
        if (shaka.Player.isBrowserSupported()) {
            this.shakaPlayer = new shaka.Player();
            this.shakaPlayer.configure({
                streaming: {
                    bufferingGoal: 30,
                    rebufferingGoal: 2,
                    bufferBehind: 30,
                    jumpLargeGaps: true,
                },
                abr: {
                    enabled: true,
                    defaultBandwidthEstimate: 100000,
                    switchInterval: 1,
                    bandwidthDowngradeTarget: 0.8,
                    restrictToElementSize: false,
                },
                mediaSource: {
                    codecSwitchingStrategy: 'smooth',
                },
            });
            this.shakaPlayer.getNetworkingEngine().registerRequestFilter((type, request) => {
                if (type === shaka.net.NetworkingEngine.RequestType.SEGMENT) {
                    const uris = request.uris;
                    for (let i = 0; i < uris.length; i++) {
                        if (uris[i].includes('tidal.com')) {
                            uris[i] = getProxyUrl(uris[i]);
                        }
                    }
                }
            });
            this.shakaPlayer.addEventListener('adaptation', this.updateAdaptiveQualityBadge.bind(this));
            this.shakaPlayer.addEventListener('variantchanged', this.updateAdaptiveQualityBadge.bind(this));

            this.shakaInitialized = false;

            // Monitor and bridge different codec groups (e.g. AAC to FLAC) since native ABR isolates them
            setInterval(this.evaluateCrossCodecAbr.bind(this), 3000);
        } else {
            console.error('Browser not supported for Shaka Player');
        }

        this.loadQueueState();
        await this.hydrateQueueMetadata();
        window.addEventListener('track-metadata-updated', this.boundTrackMetadataUpdated);
        await this.setupMediaSession();

        this.radioEnabled = radioSettings.isEnabled();
        this.radioSeeds = [];
        this.isFetchingRadio = false;
        this.radioFetchPromise = null;

        this.autoplayEnabled = autoplaySettings.isEnabled();
        this.autoplaySeeds = [];
        this.isFetchingAutoplay = false;
        this.autoplayFetchPromise = null;
        this._recentlyPlayedIds = [];
        this._maxRecentlyPlayed = 100;

        this.playbackSequence = 0;

        window.addEventListener('beforeunload', async () => {
            await this.saveQueueState();
            import('./listening-tracker.js')
                .then(({ listeningTracker }) => {
                    listeningTracker.onTrackEnd();
                    listeningTracker.forceFlush();
                })
                .catch(() => {});
        });

        // Handle visibility change - AudioContext can be suspended when backgrounded
        document.addEventListener('visibilitychange', async () => {
            const el = this.activeElement;
            if (document.visibilityState === 'hidden' && !el.paused) {
                // Proactively resume context when going to background to prevent suspension
                void audioContextManager.resume();
            }
            if (document.visibilityState === 'visible' && !el.paused) {
                // Ensure audio context is resumed when user returns to the app
                if (!audioContextManager.isReady()) {
                    audioContextManager.init(el);
                }
                await audioContextManager.resume();
            }
            if (document.visibilityState === 'visible' && this.autoplayBlocked) {
                this.autoplayBlocked = false;
                el.play().catch(() => {});
            }
        });

        this._setupVideoSync();
        this._setupAnimatedCoverSync();
    }

    _setupAnimatedCoverSync() {
        const syncPlayPause = () => {
            const isPaused = this.activeElement.paused;
            document.querySelectorAll('.cover, #fullscreen-cover-image').forEach((el) => {
                if (el.tagName === 'VIDEO' && el !== this.video) {
                    if (isPaused) {
                        el.pause();
                    } else {
                        el.play().catch(() => {});
                    }
                }
            });
        };

        this.audio.addEventListener('play', syncPlayPause);
        this.audio.addEventListener('pause', syncPlayPause);
        if (this.video) {
            this.video.addEventListener('play', syncPlayPause);
            this.video.addEventListener('pause', syncPlayPause);
        }
    }

    _setupVideoSync() {
        if (!this.video || !this.audio) return;

        const eventsToSync = ['timeupdate', 'seeking', 'seeked', 'volumechange'];
        eventsToSync.forEach((eventName) => {
            this.video.addEventListener(eventName, (e) => {
                if (this.currentTrack?.type === 'video') {
                    if (eventName === 'timeupdate' || eventName === 'seeking' || eventName === 'seeked') {
                        try {
                            if (this.video.readyState >= 2 && (this.audio.readyState > 0 || this.audio.src)) {
                                this.audio.currentTime = this.video.currentTime;
                            }
                        } catch {
                            // Video-to-audio time sync may fail if readyState is stale
                        }
                    }

                    const syncedEvent = new Event(eventName, { bubbles: e.bubbles, cancelable: e.cancelable });
                    this.audio.dispatchEvent(syncedEvent);
                }
            });
        });
    }

    setVolume(value) {
        this.userVolume = Math.max(0, Math.min(1, value));
        localStorage.setItem('volume', this.userVolume);
        this.applyReplayGain();
    }

    applyReplayGain() {
        const mode = replayGainSettings.getMode(); // 'off', 'track', 'album'
        let gainDb = 0;
        let peak = 1.0;

        if (mode !== 'off' && this.currentRgValues) {
            const { trackReplayGain, trackPeakAmplitude, albumReplayGain, albumPeakAmplitude } = this.currentRgValues;

            if (mode === 'album' && albumReplayGain !== undefined) {
                gainDb = albumReplayGain;
                peak = albumPeakAmplitude || 1.0;
            } else if (trackReplayGain !== undefined) {
                gainDb = trackReplayGain;
                peak = trackPeakAmplitude || 1.0;
            }

            // Apply Pre-Amp
            gainDb += replayGainSettings.getPreamp();
        }

        // Convert dB to linear scale: 10^(dB/20)
        let scale = Math.pow(10, gainDb / 20);

        // Peak protection (prevent clipping)
        if (scale * peak > 1.0) {
            scale = 1.0 / peak;
        }

        // Apply exponential volume curve if enabled
        const curvedVolume = exponentialVolumeSettings.applyCurve(this.userVolume);

        // Calculate effective volume
        const effectiveVolume = curvedVolume * scale * this.sleepFadeGain;

        const el = this.activeElement;

        el.volume = Math.max(0, Math.min(1, effectiveVolume));
    }

    applyAudioEffects() {
        const speed = audioEffectsSettings.getSpeed();
        const el = this.activeElement;

        if (el.playbackRate !== speed) {
            el.playbackRate = speed;
        }

        const preservePitch = audioEffectsSettings.isPreservePitchEnabled();
        if (el.preservesPitch !== preservePitch) {
            el.preservesPitch = preservePitch;
            // Firefox support
            if (el.mozPreservesPitch !== undefined) {
                el.mozPreservesPitch = preservePitch;
            }
        }
    }

    setPlaybackSpeed(speed) {
        const parsed = parseFloat(speed);
        const validSpeed = Math.max(0.01, Math.min(100, isNaN(parsed) ? 1.0 : parsed));
        audioEffectsSettings.setSpeed(validSpeed);
        this.applyAudioEffects();
    }

    setPreservePitch(enabled) {
        audioEffectsSettings.setPreservePitch(enabled);
        this.applyAudioEffects();
    }

    loadQueueState() {
        const savedState = queueManager.getQueue();
        if (savedState) {
            this.queue = savedState.queue || [];
            this.shuffledQueue = savedState.shuffledQueue || [];
            this.originalQueueBeforeShuffle = savedState.originalQueueBeforeShuffle || [];
            this.currentQueueIndex = savedState.currentQueueIndex ?? -1;
            this.shuffleActive = savedState.shuffleActive || false;
            this.repeatMode = savedState.repeatMode !== undefined ? savedState.repeatMode : REPEAT_MODE.OFF;
            this.sourceContext = savedState.sourceContext || null;

            // Restore current track if queue exists and index is valid
            const currentQueue = this.shuffleActive ? this.shuffledQueue : this.queue;
            if (this.currentQueueIndex >= 0 && this.currentQueueIndex < currentQueue.length) {
                this.currentTrack = currentQueue[this.currentQueueIndex];

                // Restore UI
                const track = this.currentTrack;
                const trackTitle = getTrackTitle(track);
                const trackArtistsHTML = getTrackArtistsHTML(track, { asButtons: true });
                const coverEl = document.querySelector('.now-playing-bar .cover');
                const titleEl = document.querySelector('.now-playing-bar .title');
                const albumEl = document.querySelector('.now-playing-bar .album');
                const artistEl = document.querySelector('.now-playing-bar .artist');

                if (coverEl) {
                    const videoCoverUrl = track.type === 'video' ? track.videoUrl || null : null;
                    const coverId = getTrackPlayerArtwork(track);
                    const coverUrl = videoCoverUrl || this.api.getCoverUrl(coverId);
                    const coverSrcset = videoCoverUrl ? null : this.api.getCoverSrcset(coverId);

                    if (videoCoverUrl) {
                        if (coverEl.tagName === 'IMG') {
                            const video = document.createElement('video');
                            video.src = videoCoverUrl;
                            video.autoplay = true;
                            video.loop = true;
                            video.muted = true;
                            video.playsInline = true;
                            video.className = coverEl.className;
                            video.id = coverEl.id;
                            video.style.objectFit = 'cover';
                            coverEl.replaceWith(video);
                        } else if (coverEl.tagName === 'VIDEO' && coverEl.src !== videoCoverUrl) {
                            coverEl.src = videoCoverUrl;
                        }
                    } else {
                        const setImgSrcset = (img) => {
                            if (img.getAttribute('src') !== coverUrl) img.src = coverUrl;
                            if (coverSrcset) {
                                img.setAttribute('srcset', coverSrcset);
                                img.setAttribute('sizes', '(max-width: 640px) 160px, (max-width: 1024px) 320px, 640px');
                            } else {
                                img.removeAttribute('srcset');
                                img.removeAttribute('sizes');
                            }
                        };
                        if (coverEl.tagName === 'VIDEO') {
                            const img = document.createElement('img');
                            img.className = coverEl.className;
                            img.id = coverEl.id;
                            setImgSrcset(img);
                            coverEl.replaceWith(img);
                        } else {
                            setImgSrcset(coverEl);
                        }
                    }
                    const currentCover = document.querySelector('.now-playing-bar .cover');
                    if (currentCover?.tagName === 'IMG') {
                        currentCover.alt = `${trackTitle} by ${getTrackArtists(track)} artwork`;
                    }
                }
                if (titleEl) {
                    const qualityBadge = createQualityBadgeHTML(track);
                    titleEl.innerHTML = `<button type="button" class="now-playing-title-link">${escapeHtml(
                        trackTitle
                    )}</button>${qualityBadge}`;
                }
                if (albumEl) {
                    const displayAlbum = getTrackDisplayAlbum(track);
                    const albumTitle = displayAlbum?.title || '';
                    if (albumTitle && albumTitle !== trackTitle) {
                        albumEl.textContent = albumTitle;
                        albumEl.hidden = false;
                        albumEl.disabled = false;
                        albumEl.style.display = 'block';
                    } else {
                        albumEl.textContent = '';
                        albumEl.hidden = true;
                        albumEl.style.display = 'none';
                    }
                }
                if (artistEl) artistEl.innerHTML = trackArtistsHTML;

                const mixBtn = document.getElementById('now-playing-mix-btn');
                const compactMixBtn = document.getElementById('compact-mix-btn');
                const hasTrackMix = Boolean(track.mixes?.TRACK_MIX);
                if (mixBtn) {
                    mixBtn.style.display = hasTrackMix ? 'flex' : 'none';
                }
                if (compactMixBtn) compactMixBtn.hidden = !hasTrackMix;
                const totalDurationEl = document.getElementById('total-duration');
                if (totalDurationEl) totalDurationEl.textContent = formatTime(track.duration);
                document.title = `${trackTitle} • ${getTrackArtists(track)}`;

                this.updatePlayingTrackIndicator();
                this.updateMediaSession(track);
                this.setCompactPlayerAvailability(true);
            }
        }
    }

    async hydrateQueueMetadata() {
        const getTracks = this.api?.getAPI?.()?.getTracks;
        if (typeof getTracks !== 'function' || (!this.queue.length && !this.shuffledQueue.length)) return;

        const queueGeneration = this._queueGeneration || 0;
        try {
            const latestTracks = await getTracks.call(this.api.getAPI());
            if (queueGeneration !== (this._queueGeneration || 0)) return;

            const currentQueue = this.getCurrentQueue();
            const currentTrackBeforeHydration =
                this.currentQueueIndex >= 0 && this.currentQueueIndex < currentQueue.length
                    ? currentQueue[this.currentQueueIndex]
                    : this.currentTrack;
            const currentTrackId = currentTrackBeforeHydration?.id == null ? null : String(currentTrackBeforeHydration.id);
            const currentCanvasBeforeHydration = getTrackPlayerCanvas(currentTrackBeforeHydration);
            const hydrated = hydrateQueuedTracks(
                [this.queue, this.shuffledQueue, this.originalQueueBeforeShuffle, [this.currentTrack]],
                latestTracks
            );
            if (!hydrated) return;

            if (this.currentQueueIndex >= 0 && this.currentQueueIndex < currentQueue.length) {
                this.currentTrack = currentQueue[this.currentQueueIndex];
            }
            queueManager.saveQueue({
                queue: this.queue,
                shuffledQueue: this.shuffledQueue,
                originalQueueBeforeShuffle: this.originalQueueBeforeShuffle,
                currentQueueIndex: this.currentQueueIndex,
                shuffleActive: this.shuffleActive,
                repeatMode: this.repeatMode,
                sourceContext: this.sourceContext,
            });

            const currentCanvas = getTrackPlayerCanvas(this.currentTrack);
            if (
                currentTrackId &&
                currentTrackId === String(this.currentTrack?.id ?? '') &&
                currentCanvas !== currentCanvasBeforeHydration
            ) {
                window.dispatchEvent(
                    new CustomEvent('player-canvas-changed', {
                        detail: { trackId: currentTrackId, track: this.currentTrack },
                    })
                );
            }
        } catch (error) {
            console.warn('[Player] Could not refresh queue metadata:', error);
        }
    }

    async saveQueueState(queueChange = null) {
        queueManager.saveQueue({
            queue: this.queue,
            shuffledQueue: this.shuffledQueue,
            originalQueueBeforeShuffle: this.originalQueueBeforeShuffle,
            currentQueueIndex: this.currentQueueIndex,
            shuffleActive: this.shuffleActive,
            repeatMode: this.repeatMode,
            sourceContext: this.sourceContext,
        });

        window.dispatchEvent(
            new CustomEvent('player-queue-changed', {
                detail: {
                    queue: this.getCurrentQueue(),
                    currentIndex: this.currentQueueIndex,
                    sourceContext: this.sourceContext,
                    ...(queueChange ? { queueChange } : {}),
                },
            })
        );

        if (window.renderQueueFunction) {
            await window.renderQueueFunction();
        }
    }

    async setupMediaSession() {
        const setHandlers = async () => {
            await MediaSession.setActionHandler({ action: 'play' }, async () => {
                const el = this.activeElement;
                // Initialize and resume audio context first (required for iOS lock screen)
                // Must happen before audio.play() or audio won't route through Web Audio
                if (!audioContextManager.isReady()) {
                    audioContextManager.init(el);
                    this.applyReplayGain();
                }
                await audioContextManager.resume();

                try {
                    await this.playWithFade(el);
                } catch (e) {
                    console.error('MediaSession play failed:', e);
                    // If play fails, try to handle it like a regular play/pause
                    await this.handlePlayPause();
                }
            });

            await MediaSession.setActionHandler({ action: 'pause' }, async () => {
                await this.pauseWithFade(this.activeElement);
            });

            await MediaSession.setActionHandler({ action: 'previoustrack' }, async () => {
                // Ensure audio context is active for iOS lock screen controls
                if (!audioContextManager.isReady()) {
                    audioContextManager.init(this.activeElement);
                    this.applyReplayGain();
                }
                await audioContextManager.resume();
                this.playPrev();
            });

            await MediaSession.setActionHandler({ action: 'nexttrack' }, async () => {
                // Ensure audio context is active for iOS lock screen controls
                if (!audioContextManager.isReady()) {
                    audioContextManager.init(this.activeElement);
                    this.applyReplayGain();
                }
                await audioContextManager.resume();
                await this.playNext();
            });

            if (!this.isIOS) {
                await MediaSession.setActionHandler({ action: 'seekbackward' }, (details) => {
                    const skipTime = details.seekOffset || 10;
                    this.seekBackward(skipTime);
                });
                await MediaSession.setActionHandler({ action: 'seekforward' }, (details) => {
                    const skipTime = details.seekOffset || 10;
                    this.seekForward(skipTime);
                });
            }

            await MediaSession.setActionHandler({ action: 'seekto' }, (details) => {
                if (details.seekTime !== undefined) {
                    this.activeElement.currentTime = Math.max(0, details.seekTime);
                    this.updateMediaSessionPositionState();
                }
            });

            await MediaSession.setActionHandler({ action: 'stop' }, () => {
                this.activeElement.pause();
                this.activeElement.currentTime = 0;
                this.updateMediaSessionPlaybackState();
            });
        };

        if (this.isIOS) {
            // iOS: set handlers only when playback starts. Setting them in the constructor makes
            // the lock screen show +10/-10. Registering on first 'playing' gives next/previous track
            this.audio.addEventListener('playing', () => setHandlers(), { once: true });
            if (this.video) {
                this.video.addEventListener('playing', () => setHandlers(), { once: true });
            }
        } else {
            await setHandlers();
        }
    }

    setQuality(quality) {
        this.quality = quality;
    }

    getQualityVariants() {
        if (!this.shakaInitialized || !this.shakaPlayer) return [];
        try {
            return this.shakaPlayer.getVariantTracks() || [];
        } catch {
            return [];
        }
    }

    getQualityState() {
        const variants = this.getQualityVariants();
        const requested = normalizePlaybackQuality(this.requestedQualityProfile);
        const effective =
            this.effectiveQualityProfile ||
            resolvePlaybackQuality(requested, this.currentTrack, variants, globalThis.navigator?.connection);
        return {
            requested,
            effective,
            fallbackReason: this.qualityFallbackReason,
            availability: getTrackQualityAvailability(this.currentTrack, variants),
            options: getAvailableQualityOptions(this.currentTrack, variants),
            allOptions: PLAYBACK_QUALITY_OPTIONS,
        };
    }

    prepareQualityForTrack(track) {
        this.requestedQualityProfile = normalizePlaybackQuality(
            localStorage.getItem('adaptive-playback-quality') || this.requestedQualityProfile || 'auto'
        );
        this.effectiveQualityProfile = resolvePlaybackQuality(
            this.requestedQualityProfile,
            track,
            [],
            globalThis.navigator?.connection
        );
        this.qualityFallbackReason = null;
        audioContextManager.setSanaQuality(this.effectiveQualityProfile === 'SANA');
        this.quality = getApiQuality(this.effectiveQualityProfile);
    }

    notifyQualityChanged() {
        this.updateAdaptiveQualityBadge();
        window.dispatchEvent(new CustomEvent('player-quality-changed', { detail: this.getQualityState() }));
    }

    notifyPlaybackStatus(state, message, actions = []) {
        window.dispatchEvent(
            new CustomEvent('player-playback-status', {
                detail: { state, message, actions },
            })
        );
    }

    setCompactPlayerAvailability(hasTrack) {
        document
            .querySelectorAll('.now-playing-bar [data-requires-track], .now-playing-bar [data-player-action]')
            .forEach((control) => {
                control.disabled = !hasTrack;
            });
        const progress = document.getElementById('progress-bar');
        if (progress) {
            progress.tabIndex = hasTrack ? 0 : -1;
            progress.setAttribute('aria-disabled', String(!hasTrack));
        }
    }

    resetCompactPlayerUI() {
        const title = document.querySelector('.now-playing-bar .title');
        const album = document.querySelector('.now-playing-bar .album');
        const artist = document.querySelector('.now-playing-bar .artist');
        const currentCover = document.querySelector('.now-playing-bar .cover');
        if (title) {
            title.innerHTML =
                '<button type="button" class="now-playing-title-link" data-requires-track disabled>Nothing playing</button>';
        }
        if (album) {
            album.textContent = '';
            album.hidden = true;
            album.disabled = true;
        }
        if (artist) artist.textContent = '';
        if (currentCover?.tagName === 'VIDEO') {
            const image = document.createElement('img');
            image.src = '/assets/appicon.png';
            image.alt = 'Monochrome app artwork';
            image.className = currentCover.className;
            currentCover.replaceWith(image);
        } else if (currentCover) {
            currentCover.src = '/assets/appicon.png';
            currentCover.alt = 'Monochrome app artwork';
            currentCover.removeAttribute('srcset');
            currentCover.removeAttribute('sizes');
        }
        const currentTime = document.getElementById('current-time');
        const totalDuration = document.getElementById('total-duration');
        const progressFill = document.getElementById('progress-fill');
        if (currentTime) currentTime.textContent = '0:00';
        if (totalDuration) totalDuration.textContent = '0:00';
        if (progressFill) progressFill.style.width = '0%';
        const compactMixBtn = document.getElementById('compact-mix-btn');
        if (compactMixBtn) compactMixBtn.hidden = true;
    }

    async selectPlaybackQuality(profile) {
        const normalized = normalizePlaybackQuality(profile);
        this.requestedQualityProfile = normalized;
        this.effectiveQualityProfile = resolvePlaybackQuality(
            normalized,
            this.currentTrack,
            this.getQualityVariants(),
            globalThis.navigator?.connection
        );
        this.qualityFallbackReason = null;
        audioContextManager.setSanaQuality(this.effectiveQualityProfile === 'SANA');
        this.quality = getApiQuality(this.effectiveQualityProfile);
        localStorage.setItem('adaptive-playback-quality', normalized);
        localStorage.setItem('playback-quality', this.quality);
        this.preloadCache.clear();

        if (!this.currentTrack) {
            this.notifyQualityChanged();
            return;
        }

        if (this.shakaInitialized) {
            this.forceQuality(this.effectiveQualityProfile);
            this.notifyQualityChanged();
            return;
        }

        const currentTime = Number.isFinite(this.activeElement?.currentTime) ? this.activeElement.currentTime : 0;
        await this.playTrackFromQueue(currentTime, 0, true);
        this.notifyQualityChanged();
    }

    stepDownPlaybackQuality(reason = 'Connection is unstable') {
        const current =
            this.effectiveQualityProfile ||
            resolvePlaybackQuality(
                this.requestedQualityProfile,
                this.currentTrack,
                this.getQualityVariants(),
                globalThis.navigator?.connection
            );
        const next = getNextLowerQuality(current, this.currentTrack, this.getQualityVariants());
        if (!next) return false;

        this.effectiveQualityProfile = next;
        this.quality = getApiQuality(next);
        this.qualityFallbackReason = reason;
        this.preloadCache.delete(this.currentTrack?.id);
        this.notifyQualityChanged();
        return true;
    }

    async fallbackPlaybackQuality(reason = 'Connection is unstable') {
        if (this.qualityFallbackInFlight || !this.currentTrack || !this.stepDownPlaybackQuality(reason)) return false;
        this.qualityFallbackInFlight = true;
        const state = this.getQualityState();
        const effectiveLabel = state.options.find((option) => option.id === state.effective)?.label || 'lower quality';
        this.notifyPlaybackStatus('recovering', `Trying ${effectiveLabel}…`, ['skip']);
        try {
            if (this.shakaInitialized) {
                this.forceQuality(this.effectiveQualityProfile);
            } else {
                const currentTime = Number.isFinite(this.activeElement?.currentTime)
                    ? this.activeElement.currentTime
                    : 0;
                await this.playTrackFromQueue(currentTime, 0, true);
            }
            this.notifyPlaybackStatus('success', `Continuing in ${effectiveLabel}`);
            return true;
        } finally {
            this.qualityFallbackInFlight = false;
        }
    }

    preloadNextTracks() {
        this._pendingPreload = true;
    }

    getAudioElements() {
        return [...this.audioDecks];
    }

    getStandbyAudioElement() {
        return this.audioDecks.find((element) => element !== this.audio) || null;
    }

    forgetPreloadedDeck(deck, keepTrackId) {
        for (const [id, info] of this.preloadCache) {
            if (id !== keepTrackId && info.preloader === deck) delete info.preloader;
        }
    }

    getManualCrossfadeDeck(track, element) {
        if (
            !crossfadeSettings.isEnabled() ||
            !crossfadeSettings.isManualEnabled() ||
            !this.currentTrack ||
            String(track.id) === String(this.currentTrack.id) ||
            [track, this.currentTrack].some(
                (item) => item.type === 'video' || item.isPodcast || String(item.id).startsWith('podcast_')
            ) ||
            !element ||
            element.paused ||
            element.ended ||
            this.shakaInitialized || // The shared DASH decoder cannot play two tracks at once.
            this.isRemotePlaybackActive()
        ) {
            return null;
        }

        const remaining = element.duration - element.currentTime;
        return Number.isFinite(remaining) && remaining > 0.05 ? this.getStandbyAudioElement() : null;
    }

    startPreparedCrossfade(outgoing, incoming, duration) {
        const remaining = (outgoing.duration - outgoing.currentTime) / (outgoing.playbackRate || 1);
        if (
            !crossfadeSettings.isEnabled() ||
            outgoing.paused ||
            remaining < 0.05 ||
            !audioContextManager.startCrossfade(
                outgoing,
                incoming,
                Number.isFinite(remaining) ? Math.min(duration, remaining) : duration,
                crossfadeSettings.getCurve()
            )
        ) {
            audioContextManager.cancelCrossfade();
        }
    }

    isRemotePlaybackActive() {
        return this.audio?.remote?.state === 'connected' || Boolean(this.audio?.webkitCurrentPlaybackTargetIsWireless);
    }

    isConstrainedConnection() {
        const connection = globalThis.navigator?.connection;
        return Boolean(connection?.saveData || ['slow-2g', '2g', '3g'].includes(connection?.effectiveType));
    }

    async checkPreloadConditions() {
        if (
            this.activeElement &&
            !this.activeElement.paused &&
            this.currentQueueIndex >= this.getCurrentQueue().length - 3
        ) {
            if (this.radioEnabled) void this.fetchRadioRecommendations();
            else if (this.autoplayEnabled) void this.fetchAutoplayRecommendations();
        }
        if (!this._pendingPreload || !this.activeElement || this.activeElement.paused) return;

        const currentTime = this.activeElement.currentTime || 0;
        const duration = this.activeElement.duration || 0;
        const timeRemaining = duration - currentTime;

        // Slow connections need a larger head start. The browser still fetches
        // media progressively (usually with byte ranges), so playback never
        // waits for an entire FLAC to be downloaded.
        const preloadLeadSeconds = this.isConstrainedConnection() ? 90 : 30;
        const shouldPreload = duration > 0 && timeRemaining <= preloadLeadSeconds;

        if (shouldPreload) {
            this._pendingPreload = false;
            void this._executePreloadNextTracks().catch(console.error);
        }
    }

    async _executePreloadNextTracks() {
        if (this.preloadAbortController) {
            this.preloadAbortController.abort();
        }

        this.preloadAbortController = new AbortController();
        const signal = this.preloadAbortController.signal;
        const currentQueue = this.shuffleActive ? this.shuffledQueue : this.queue;
        const tracksToPreload = [];

        // Only preload the next 1 song to prevent data waste
        for (let i = 1; i <= 1; i++) {
            const nextIndex = this.currentQueueIndex + i;
            if (nextIndex < currentQueue.length) {
                tracksToPreload.push({ track: currentQueue[nextIndex], index: nextIndex });
            }
        }

        for (const { track } of tracksToPreload) {
            if (this.preloadCache.has(track.id)) continue;
            const isPodcast = track.isPodcast || (track.id && String(track.id).startsWith('podcast_'));
            const isDeviceOnlyLocalTrack = track.isLocal && track.file && !track.serverAudioUrl;
            if (isDeviceOnlyLocalTrack || isPodcast) continue;
            try {
                const streamInfo =
                    track.type == 'video'
                        ? await this.api.getVideoStreamUrl(track.id)
                        : track.audioUrl && !track.isLocal
                          ? { url: track.audioUrl }
                          : await this.api.getStreamUrl(track.id, this.quality);

                if (signal.aborted) break;

                // Also preload ReplayGain legacy metadata if the fast manifest endpoint failed to provide it
                if (track.type !== 'video' && !streamInfo.rgInfo) {
                    try {
                        const trackData = await this.api.getTrack(track.id, this.quality);
                        if (trackData && trackData.info) {
                            streamInfo.rgInfoFallback = {
                                trackReplayGain: trackData.info.trackReplayGain,
                                trackPeakAmplitude: trackData.info.trackPeakAmplitude,
                                albumReplayGain: trackData.info.albumReplayGain,
                                albumPeakAmplitude: trackData.info.albumPeakAmplitude,
                            };
                        }
                    } catch (_e) {} // Fail silently
                }

                if (signal.aborted) break;
                this.preloadCache.set(track.id, streamInfo);
                const streamUrl = streamInfo.url;

                // Warm connection and pre-fetch
                if (!streamUrl.startsWith('blob:')) {
                    if (streamUrl.includes('.mpd') || streamUrl.includes('.m3u8')) {
                        if (
                            this.shakaInitialized &&
                            this.shakaPlayer &&
                            typeof this.shakaPlayer.preload === 'function'
                        ) {
                            try {
                                let preloadConfig = undefined;
                                if (typeof this.shakaPlayer.getConfiguration === 'function') {
                                    preloadConfig = this.shakaPlayer.getConfiguration();
                                    const stats =
                                        typeof this.shakaPlayer.getStats === 'function'
                                            ? this.shakaPlayer.getStats()
                                            : null;
                                    if (stats && stats.estimatedBandwidth) {
                                        preloadConfig.abr.defaultBandwidthEstimate = stats.estimatedBandwidth;
                                    }

                                    // Lock the preload to the exact current audio codec to prevent ABR mismatch,
                                    // which forces the player to discard and re-fetch chunks on slow connections.
                                    preloadConfig.abr.enabled = false;
                                    try {
                                        const variants =
                                            typeof this.shakaPlayer.getVariantTracks === 'function'
                                                ? this.shakaPlayer.getVariantTracks()
                                                : [];
                                        const activeVariant = variants.find((v) => v.active);
                                        if (activeVariant && activeVariant.audioCodec) {
                                            preloadConfig.preferredAudioCodecs = [activeVariant.audioCodec];
                                        }
                                    } catch (_e) {}
                                }
                                const preloadManager = await this.shakaPlayer.preload(
                                    streamUrl,
                                    null,
                                    null,
                                    preloadConfig
                                );
                                streamInfo.preloadManager = preloadManager;
                            } catch (_e) {
                                // Ignore preload errors, will just load fresh
                            }
                        } else {
                            fetch(streamUrl, { method: 'GET', signal }).catch(
                                () => {}
                            );
                        }
                    } else {
                        // Prepare the next static track in the inactive deck. Reusing this exact
                        // element for playback avoids tearing down and rebuilding the decoder at
                        // the album boundary. Constrained connections request metadata first;
                        // normal connections let the browser progressively fill the buffer.
                        const preloader =
                            (gaplessPlaybackSettings.isEnabled() || crossfadeSettings.isEnabled()) &&
                            !this.isRemotePlaybackActive()
                                ? this.getStandbyAudioElement()
                                : null;
                        if (preloader?.paused) {
                            this.forgetPreloadedDeck(preloader);
                            preloader.preload = this.isConstrainedConnection() ? 'metadata' : 'auto';
                            preloader.setAttribute('fetchpriority', 'low');
                            preloader.muted = this.audio.muted;
                            preloader.volume = this.audio.volume;
                            preloader.src = getProxyUrl(streamUrl);
                            preloader.load();
                            streamInfo.preloader = preloader;
                        }
                    }
                }
            } catch (error) {
                if (error.name !== 'AbortError') {
                    // console.debug('Failed to get stream URL for preload:', trackTitle);
                }
            }
        }
    }

    shouldFetchMoreArtistPopularTracks(currentQueue = this.getCurrentQueue()) {
        return (
            !this.radioEnabled &&
            this.artistPopularTracksState.artistId &&
            this.artistPopularTracksState.hasMore &&
            !this.artistPopularTracksState.isFetching &&
            this.currentQueueIndex >= currentQueue.length - 1
        );
    }

    async fetchMoreArtistPopularTracksForPlayback(currentQueue = this.getCurrentQueue()) {
        if (!this.shouldFetchMoreArtistPopularTracks(currentQueue)) {
            return;
        }

        const newTracks = await this.fetchMoreArtistPopularTracks();
        if (newTracks && newTracks.length > 0) {
            await this.addToQueue(newTracks, { userInitiated: false });
        }
    }

    backfillReplayGainFromTrack(track, currentSequence) {
        void this.api
            .getTrack(track.id, this.quality)
            .then((trackData) => {
                if (this.playbackSequence !== currentSequence || this.currentTrack?.id !== track.id) {
                    return;
                }

                if (trackData?.info) {
                    this.currentRgValues = {
                        trackReplayGain: trackData.info.trackReplayGain,
                        trackPeakAmplitude: trackData.info.trackPeakAmplitude,
                        albumReplayGain: trackData.info.albumReplayGain,
                        albumPeakAmplitude: trackData.info.albumPeakAmplitude,
                    };
                } else {
                    this.currentRgValues = null;
                }

                this.applyReplayGain();
            })
            .catch(() => {});
    }

    tryStartPreloadedTrackImmediately({
        track,
        activeElement,
        previousActiveElement,
        currentSequence,
        startTime = 0,
        recursiveCount = 0,
        crossfadeDuration = 0,
        gaplessFrom = null,
    }) {
        const streamInfo = this.preloadCache.get(track.id);
        const streamUrl = streamInfo?.url;
        const isDecodedStandbyDeck = streamInfo?.preloader === activeElement;
        const canReuseAudioElement =
            (previousActiveElement === this.audio && activeElement === this.audio) || isDecodedStandbyDeck;

        if (!canReuseAudioElement || !streamUrl) {
            return false;
        }

        const requiresShaka = !track.isLocal && (streamUrl.startsWith('blob:') || streamUrl.includes('.mpd'));
        if (requiresShaka && (!this.shakaPlayer || this.shakaPlayer.getMediaElement() !== activeElement)) {
            return false;
        }

        if (streamInfo.rgInfo) {
            this.currentRgValues = streamInfo.rgInfo;
            this.applyReplayGain();
        } else if (streamInfo.rgInfoFallback) {
            this.currentRgValues = streamInfo.rgInfoFallback;
            this.applyReplayGain();
        } else {
            this.currentRgValues = null;
            this.applyReplayGain();
            this.backfillReplayGainFromTrack(track, currentSequence);
        }

        const retryImmediateHandoff = async (error) => {
            if (this.playbackSequence !== currentSequence || this.currentTrack?.id !== track.id) {
                return;
            }

            console.error('Immediate preloaded handoff failed:', error);
            await this.playTrackFromQueue(startTime, recursiveCount, false);
        };

        const skipPlay = Symbol('skip-immediate-play');
        let handoffPromise = Promise.resolve();

        if (requiresShaka) {
            const loadTarget = streamInfo.preloadManager || streamUrl;
            handoffPromise =
                startTime > 0 ? this.shakaPlayer.load(loadTarget, startTime) : this.shakaPlayer.load(loadTarget);
            this.shakaInitialized = true;

            handoffPromise = handoffPromise.then(() => {
                if (this.playbackSequence !== currentSequence || this.currentTrack?.id !== track.id) {
                    return skipPlay;
                }

                this.applyAudioEffects();
                this.forceQuality(this.effectiveQualityProfile || this.requestedQualityProfile);
                this.updateAdaptiveQualityBadge();

                return this.safePlay(activeElement);
            });
        } else {
            if (!isDecodedStandbyDeck) {
                activeElement.src = streamUrl;
            }
            this.applyAudioEffects();
            this.updateAdaptiveQualityBadge();

            if (startTime > 0) {
                activeElement.currentTime = startTime;
            }
            handoffPromise = this.safePlay(activeElement);
        }

        void handoffPromise
            .then((played) => {
                if (played === skipPlay) {
                    return;
                }

                if (!played) {
                    return retryImmediateHandoff(new Error('Immediate handoff did not start playback')).catch(
                        console.error
                    );
                }

                if (this.playbackSequence !== currentSequence || this.currentTrack?.id !== track.id) {
                    return;
                }

                if (crossfadeDuration > 0) {
                    this.startPreparedCrossfade(previousActiveElement, activeElement, crossfadeDuration);
                } else if (gaplessFrom && gaplessFrom !== activeElement && !gaplessFrom.paused) {
                    gaplessFrom.pause();
                }
                this.preloadNextTracks();
            })
            .catch((error) => retryImmediateHandoff(error).catch(console.error));

        return true;
    }

    async setupHlsVideo(video, result, fallbackImg) {
        const url = result.videoUrl || result.hlsUrl || result;
        const Hls = (await import('hls.js')).default;
        if (!url) return;

        if (this.hls) {
            this.hls.destroy();
            this.hls = null;
        }

        const qualityBtn = document.getElementById('fs-quality-btn');
        const qualityMenu = document.getElementById('fs-quality-menu');
        if (qualityBtn) qualityBtn.style.display = 'none';
        if (qualityMenu) qualityMenu.style.display = 'none';

        if (typeof url === 'string' && (url.includes('.m3u8') || url.includes('application/vnd.apple.mpegurl'))) {
            if (Hls.isSupported()) {
                this.hls = new Hls();
                this.hls.loadSource(url);
                this.hls.attachMedia(video);
                this.hls.on(Hls.Events.MANIFEST_PARSED, async () => {
                    video.play().catch(() => {});
                    await this.setupVideoQualitySelector();
                });
                this.hls.on(Hls.Events.ERROR, (_event, data) => {
                    if (data.fatal) {
                        console.warn('HLS fatal error:', data.type);
                        if (fallbackImg) video.replaceWith(fallbackImg);
                        this.hls.destroy();
                        this.hls = null;
                    }
                });
            } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
                video.src = url;
            } else {
                if (fallbackImg) video.replaceWith(fallbackImg);
            }
        } else {
            video.src = url;
            video.onerror = async () => {
                if (result && result.hlsUrl) {
                    await this.setupHlsVideo(video, { videoUrl: null, hlsUrl: result.hlsUrl }, fallbackImg);
                } else if (fallbackImg) {
                    video.replaceWith(fallbackImg);
                }
            };
        }
    }

    async setupVideoQualitySelector() {
        if (!this.hls || !this.hls.levels || this.hls.levels.length === 0) return;
        const Hls = (await import('hls.js')).default;

        const qualityBtn = document.getElementById('fs-quality-btn');
        const qualityMenu = document.getElementById('fs-quality-menu');
        if (!qualityBtn || !qualityMenu) return;

        const levels = this.hls.levels;
        const qualityLabels = [
            'Auto',
            ...levels.map((level) => {
                const height = level.height || 0;
                const bandwidth = level.bitrate || 0;
                if (height >= 1080) return '1080p';
                if (height >= 720) return '720p';
                if (height >= 480) return '480p';
                if (height >= 360) return '360p';
                if (height >= 180) return '180p';
                return `${Math.round(bandwidth / 1000)}k`;
            }),
        ];

        const updateQualityMenu = () => {
            const currentLevel = this.hls.currentLevel;
            qualityMenu.innerHTML = qualityLabels
                .map((label, i) => {
                    const isActive = currentLevel === i - 1 || (i === 0 && currentLevel === -1);
                    return `<button class="fs-quality-option ${isActive ? 'active' : ''}" data-level="${i - 1}">${label}</button>`;
                })
                .join('');

            qualityMenu.querySelectorAll('.fs-quality-option').forEach((btn) => {
                btn.onclick = (e) => {
                    e.stopPropagation();
                    const level = parseInt(btn.dataset.level);
                    this.hls.currentLevel = level;
                    const labelSpan = qualityBtn.querySelector('.fs-quality-label');
                    if (labelSpan) labelSpan.textContent = level === -1 ? 'Auto' : qualityLabels[level + 1] || 'Auto';
                    qualityMenu.style.display = 'none';
                };
            });
        };

        qualityBtn.style.display = 'flex';
        qualityBtn.onclick = (e) => {
            e.stopPropagation();
            const isVisible = qualityMenu.style.display === 'block';
            qualityMenu.style.display = isVisible ? 'none' : 'block';
            if (!isVisible) {
                updateQualityMenu();
            }
        };

        this.hls.on(Hls.Events.LEVEL_SWITCHED, () => {
            updateQualityMenu();
            const labelSpan = qualityBtn.querySelector('.fs-quality-label');
            if (labelSpan) {
                const currentLevel = this.hls.currentLevel;
                labelSpan.textContent = currentLevel === -1 ? 'Auto' : qualityLabels[currentLevel + 1] || 'Auto';
            }
        });

        document.addEventListener('click', () => {
            qualityMenu.style.display = 'none';
        });

        qualityMenu.onclick = (e) => e.stopPropagation();
    }

    async playVideo(video) {
        if (!video) return;
        const videoTrack = {
            ...video,
            type: 'video',
            artist: video.artist || (video.artists && video.artists[0]) || 'Unknown Artist',
            album: video.album || { title: 'Video', cover: video.image || video.cover },
        };
        await this.setQueue([videoTrack], 0);
        await this.playTrackFromQueue();
    }

    async playTrackFromQueue(startTime = 0, recursiveCount = 0, isRetry = false, options = {}) {
        const {
            preserveGestureToken = false,
            crossfadeFrom = null,
            crossfadeDuration = 0,
            gaplessFrom = null,
            manual = !isRetry && !crossfadeFrom && !gaplessFrom,
        } = options;
        if (!isRetry) {
            this.isFallbackRetry = false;
        }

        const currentSequence = ++this.playbackSequence;
        const currentQueue = this.shuffleActive ? this.shuffledQueue : this.queue;
        if (this.currentQueueIndex < 0 || this.currentQueueIndex >= currentQueue.length) {
            return;
        }

        const track = currentQueue[this.currentQueueIndex];
        if (!isRetry) this.prepareQualityForTrack(track);
        if (track.isUnavailable) {
            console.warn(`Attempted to play unavailable track: ${track.title}. Skipping...`);
            await this.playNext(0, { manual: false });
            return;
        }

        if (contentBlockingSettings.shouldHideTrack(track)) {
            console.warn(`Attempted to play blocked track: ${track.title}. Skipping...`);
            await this.playNext(0, { manual: false });
            return;
        }

        const previousActiveElement = this.activeElement;
        const manualDeck = manual ? this.getManualCrossfadeDeck(track, previousActiveElement) : null;
        const shouldPreserveGestureToken =
            (preserveGestureToken || manualDeck) && previousActiveElement === this.audio && track.type !== 'video';

        // Proactively fetch more artist tracks when the last track starts playing
        console.log('[playTrackFromQueue] Check for fetch:', {
            radioEnabled: this.radioEnabled,
            artistId: this.artistPopularTracksState.artistId,
            hasMore: this.artistPopularTracksState.hasMore,
            isFetching: this.artistPopularTracksState.isFetching,
            currentIndex: this.currentQueueIndex,
            queueLength: currentQueue.length,
            isLastTrack: this.currentQueueIndex >= currentQueue.length - 1,
        });

        if (this.shouldFetchMoreArtistPopularTracks(currentQueue)) {
            if (shouldPreserveGestureToken) {
                void this.fetchMoreArtistPopularTracksForPlayback(currentQueue).catch(console.error);
            } else {
                await this.fetchMoreArtistPopularTracksForPlayback(currentQueue);
            }
        }

        const queueChange = { type: 'advance', index: this.currentQueueIndex };
        if (shouldPreserveGestureToken) {
            void this.saveQueueState(queueChange).catch(console.error);
        } else {
            await this.saveQueueState(queueChange);
        }

        if (this.playbackSequence !== currentSequence) return;
        this.preloadAbortController?.abort();
        // Finish a previous overlap before either of its decks can be repurposed.
        audioContextManager.cancelCrossfade();
        this.currentTrack = track;
        window.dispatchEvent(new CustomEvent('player-track-changed', { detail: { track } }));
        this.setCompactPlayerAvailability(true);
        this.notifyPlaybackStatus('loading', `Loading ${getTrackTitle(track)}…`, ['skip']);
        this.addToRecentlyPlayed(track.id);
        const preloadedAudioDeck =
            shouldPreserveGestureToken &&
            (gaplessPlaybackSettings.isEnabled() || crossfadeSettings.isEnabled()) &&
            !this.isRemotePlaybackActive() &&
            this.preloadCache.get(track.id)?.preloader;
        const incomingDeck = preloadedAudioDeck || manualDeck;
        if (incomingDeck) {
            incomingDeck.muted = previousActiveElement.muted;
            this.audio = incomingDeck;
        }
        const trackTitle = getTrackTitle(track);
        const artistName = getTrackArtists(track);
        const trackArtistsHTML = getTrackArtistsHTML(track, { asButtons: true });
        if (track.type !== 'video' && !getTrackPlayerCanvas(track)) {
            this.api.getVideoArtwork(trackTitle, artistName).then((result) => {
                if (this.currentTrack?.id === track.id && result && (result.videoUrl || result.hlsUrl)) {
                    track.videoCoverUrl = result.videoUrl || result.hlsUrl;
                    window.dispatchEvent(
                        new CustomEvent('player-canvas-changed', { detail: { trackId: track.id, track } })
                    );

                    if (
                        UIRenderer.instance &&
                        document.getElementById('fullscreen-cover-overlay')?.style.display === 'flex'
                    ) {
                        UIRenderer.instance.updateFullscreenMetadata(track, this.getNextTrack());
                    }
                }
            });
        }

        const trackInfo = document.querySelector('.now-playing-bar .track-info');
        const coverEl = trackInfo?.querySelector('.cover:not(#audio-player):not(#video-player)');

        const isVideoTrack = track.type === 'video';
        const activeElement = isVideoTrack ? this.video : this.audio;
        const inactiveElement = isVideoTrack ? this.audio : this.video;
        const shouldCrossfade = Boolean(
            (manualDeck || crossfadeFrom === previousActiveElement) &&
            incomingDeck === activeElement &&
            activeElement !== previousActiveElement &&
            !isVideoTrack
        );
        const shouldGapless = Boolean(
            gaplessFrom &&
            gaplessFrom === previousActiveElement &&
            preloadedAudioDeck === activeElement &&
            activeElement !== previousActiveElement &&
            !isVideoTrack &&
            gaplessPlaybackSettings.isEnabled() &&
            !(crossfadeSettings.isEnabled() && crossfadeSettings.isAutoEnabled())
        );
        const finishGaplessHandoff = () => {
            if (shouldGapless && !previousActiveElement.paused) previousActiveElement.pause();
        };
        let handoffStarted = false;
        const fadeDuration = manualDeck ? crossfadeSettings.getDuration() : crossfadeDuration;
        const finishAudioHandoff = () => {
            if (this.playbackSequence !== currentSequence) return;
            if (crossfadePrepared) {
                this.startPreparedCrossfade(previousActiveElement, activeElement, fadeDuration);
                handoffStarted = true;
            } else {
                finishGaplessHandoff();
            }
        };
        if (this.hls) {
            this.hls.destroy();
            this.hls = null;
        }

        // Retain the initialized Shaka player if we are remaining on the same HTMLMediaElement
        if (this.shakaInitialized && this.shakaPlayer) {
            if (this.shakaPlayer.getMediaElement() !== activeElement) {
                this.shakaPlayer.unload();
                this.shakaInitialized = false;
            }
        }

        if (inactiveElement) {
            inactiveElement.pause();
            inactiveElement.src = '';
            inactiveElement.removeAttribute('src');
            inactiveElement.style.display = 'none';
            if (inactiveElement.parentElement !== document.body) {
                document.body.appendChild(inactiveElement);
            }
        }

        if (activeElement) {
            // Let Shaka overwrite the activeElement's decoder pipeline gracefully if we're carrying it over.
            // It manages its own buffering teardown implicitly when `load()` is executed.
            if (!this.shakaInitialized && activeElement !== preloadedAudioDeck) {
                activeElement.pause();
                activeElement.src = '';
                activeElement.removeAttribute('src');
            }
        }

        this.forgetPreloadedDeck(activeElement, preloadedAudioDeck ? track.id : undefined);
        audioContextManager.changeSource(activeElement);
        const crossfadePrepared = shouldCrossfade
            ? audioContextManager.prepareCrossfade(previousActiveElement, activeElement)
            : false;
        if (incomingDeck && previousActiveElement !== activeElement && !crossfadePrepared && !shouldGapless) {
            previousActiveElement.pause();
        }

        if (isVideoTrack) {
            if (coverEl) coverEl.style.display = 'none';
            if (this.video) {
                const isInFullscreen = document.getElementById('fullscreen-cover-overlay')?.style.display === 'flex';

                if (!isInFullscreen) {
                    this.video.style.display = 'block';
                    this.video.className = 'cover video-cover-mirror';
                    this.video.style.width = '56px';
                    this.video.style.height = '56px';
                    this.video.style.borderRadius = 'var(--radius-sm)';
                    this.video.style.objectFit = 'cover';
                    this.video.style.gridArea = 'none';
                    this.video.muted = false;

                    if (trackInfo && this.video.parentElement !== trackInfo) {
                        trackInfo.insertBefore(this.video, trackInfo.firstChild);
                    }
                }
            }
        } else {
            if (coverEl) {
                coverEl.style.display = 'block';
                const coverId = getTrackPlayerArtwork(track);
                const coverUrl = this.api.getCoverUrl(coverId);
                const coverSrcset = this.api.getCoverSrcset(coverId);
                let imgEl = coverEl;
                if (coverEl.tagName === 'VIDEO') {
                    imgEl = document.createElement('img');
                    imgEl.className = coverEl.className;
                    imgEl.id = coverEl.id;
                    coverEl.replaceWith(imgEl);
                }

                if (imgEl.getAttribute('src') !== coverUrl) imgEl.src = coverUrl;
                if (coverSrcset) {
                    imgEl.setAttribute('srcset', coverSrcset);
                    imgEl.setAttribute('sizes', '(max-width: 640px) 160px, (max-width: 1024px) 320px, 640px');
                } else {
                    imgEl.removeAttribute('srcset');
                    imgEl.removeAttribute('sizes');
                }
                imgEl.alt = `${trackTitle} by ${artistName} artwork`;
            }
            if (this.audio) {
                const isInFullscreen = document.getElementById('fullscreen-cover-overlay')?.style.display === 'flex';
                if (!isInFullscreen) {
                    this.audio.style.display = 'none';
                }
            }
        }
        document.querySelector('.now-playing-bar .title').innerHTML =
            `<button type="button" class="now-playing-title-link">${escapeHtml(
                trackTitle
            )}</button>${createQualityBadgeHTML(track)}`;
        const albumEl = document.querySelector('.now-playing-bar .album');
        if (albumEl) {
            const displayAlbum = getTrackDisplayAlbum(track);
            const albumTitle = displayAlbum?.title || '';
            if (albumTitle && albumTitle !== trackTitle) {
                albumEl.textContent = albumTitle;
                albumEl.hidden = false;
                albumEl.disabled = false;
                albumEl.style.display = 'block';
            } else {
                albumEl.textContent = '';
                albumEl.hidden = true;
                albumEl.style.display = 'none';
            }
        }
        const artistEl = document.querySelector('.now-playing-bar .artist');
        artistEl.innerHTML = trackArtistsHTML;

        const mixBtn = document.getElementById('now-playing-mix-btn');
        const compactMixBtn = document.getElementById('compact-mix-btn');
        const hasTrackMix = Boolean(track.mixes?.TRACK_MIX);
        if (mixBtn) {
            mixBtn.style.display = hasTrackMix ? 'flex' : 'none';
        }
        if (compactMixBtn) compactMixBtn.hidden = !hasTrackMix;
        document.title = `${trackTitle} • ${getTrackArtists(track)}`;

        this.updatePlayingTrackIndicator();
        this.updateMediaSession(track);
        this.updateMediaSessionPlaybackState();

        try {
            let streamUrl;

            const isPodcast = track.isPodcast || (track.id && String(track.id).startsWith('podcast_'));

            const { offlineCache } = await import('./offline-cache.js');
            const offlineBlob =
                !preloadedAudioDeck && !isVideoTrack && !isPodcast
                    ? await offlineCache.playbackBlob(track.id).catch(() => null)
                    : null;
            if (this.playbackSequence !== currentSequence) return;
            if (!offlineBlob) offlineCache.activeId = null;
            // Keep URLs attached to their audio deck: a fading-out deck can still be playing.
            if (activeElement._offlineObjectUrl) {
                URL.revokeObjectURL(activeElement._offlineObjectUrl);
                activeElement._offlineObjectUrl = null;
            }
            if (offlineBlob) {
                streamUrl = URL.createObjectURL(offlineBlob);
                activeElement._offlineObjectUrl = streamUrl;
                activeElement.src = streamUrl;
                this.currentRgValues = null;
                this.applyReplayGain();
                this.applyAudioEffects();
                const canPlay = await this.waitForCanPlayOrTimeout(activeElement);
                if (!canPlay || this.playbackSequence !== currentSequence) return;
                if (startTime > 0) activeElement.currentTime = startTime;
                if (!(await this.safePlay(activeElement))) return;
                finishAudioHandoff();
            } else if (!preloadedAudioDeck && !navigator.onLine && !track.file) {
                offlineCache.activeId = null;
                const { showNotification } = await import('./downloads.js');
                showNotification('This song is not saved offline. Choose a downloaded song or reconnect.');
                activeElement.pause();
                return;
            } else if (isPodcast) {
                streamUrl = track.enclosureUrl;
                if (!streamUrl) {
                    console.warn(`Podcast episode ${trackTitle} audio URL is missing. Skipping.`);
                    track.isUnavailable = true;
                    await this.playNext(0, { manual: false });
                    return;
                }

                if (this.playbackSequence !== currentSequence) return;

                this.currentRgValues = null;
                this.applyReplayGain();

                activeElement.src = streamUrl;
                this.applyAudioEffects();

                const canPlay = await this.waitForCanPlayOrTimeout(activeElement);
                if (!canPlay || this.playbackSequence !== currentSequence) return;

                if (startTime > 0) {
                    activeElement.currentTime = startTime;
                }
                const played = await this.safePlay(activeElement);
                if (!played) return;
                finishAudioHandoff();
            } else if (track.audioUrl && !track.isLocal) {
                streamUrl = track.audioUrl;
                const isPreloadedDirectStream = this.preloadCache.get(track.id)?.preloader === activeElement;

                if (
                    (!streamUrl || (typeof streamUrl === 'string' && streamUrl.startsWith('blob:'))) &&
                    track.remoteUrl
                ) {
                    streamUrl = track.remoteUrl;
                }

                if (!streamUrl) {
                    console.warn(`Track ${trackTitle} audio URL is missing. Skipping.`);
                    track.isUnavailable = true;
                    await this.playNext(0, { manual: false });
                    return;
                }

                if (this.playbackSequence !== currentSequence) return;

                this.currentRgValues = null;
                this.applyReplayGain();

                if (!isPreloadedDirectStream) {
                    activeElement.src = streamUrl;
                }
                this.applyAudioEffects();

                if (!isPreloadedDirectStream) {
                    // Wait for audio to be ready before playing (prevents restart issues with blob URLs)
                    const canPlay = await this.waitForCanPlayOrTimeout(activeElement);
                    if (!canPlay || this.playbackSequence !== currentSequence) return;
                }

                if (startTime > 0) {
                    activeElement.currentTime = startTime;
                }
                const played = await this.safePlay(activeElement);
                if (!played) return;
                finishAudioHandoff();
            } else if (track.isLocal && track.file) {
                streamUrl = URL.createObjectURL(track.file);
                if (this.playbackSequence !== currentSequence) return;

                this.currentRgValues = null; // No replaygain for local files yet
                this.applyReplayGain();

                activeElement.src = streamUrl;
                this.applyAudioEffects();

                // Wait for audio to be ready before playing
                const canPlay = await this.waitForCanPlayOrTimeout(activeElement);
                if (!canPlay || this.playbackSequence !== currentSequence) return;

                if (startTime > 0) {
                    activeElement.currentTime = startTime;
                }
                const played = await this.safePlay(activeElement);
                if (!played) return;
                finishAudioHandoff();
            } else if (track.type === 'video') {
                if (UIRenderer.instance) {
                    const isInFullscreen =
                        document.getElementById('fullscreen-cover-overlay')?.style.display === 'flex';
                    if (!isInFullscreen) {
                        const lyricsManager = UIRenderer.instance.lyricsManager;
                        UIRenderer.instance.showFullscreenCover(
                            track,
                            this.getNextTrack(),
                            lyricsManager,
                            activeElement
                        );
                    }
                }

                streamUrl = await this.api.getVideoStreamUrl(track.id);
                if (this.playbackSequence !== currentSequence) return;

                if (streamUrl.includes('.m3u8') || streamUrl.includes('application/vnd.apple.mpegurl')) {
                    await this.setupHlsVideo(activeElement, streamUrl, null);
                } else if (streamUrl.startsWith('blob:') || streamUrl.includes('.mpd')) {
                    await this.shakaPlayer.attach(activeElement);

                    const loadTarget =
                        track.type == 'video' && this.preloadCache.has(track.id)
                            ? this.preloadCache.get(track.id).preloadManager || streamUrl
                            : streamUrl;

                    try {
                        await this.shakaPlayer.load(getProxyUrl(loadTarget));
                    } catch (e) {
                        console.error('PreloadManager load Error:', e);
                        if (loadTarget !== streamUrl) await this.shakaPlayer.load(getProxyUrl(streamUrl));
                        else throw e;
                    }

                    this.shakaInitialized = true;

                    this.forceQuality(this.effectiveQualityProfile || this.requestedQualityProfile);

                    this.updateAdaptiveQualityBadge();
                } else {
                    activeElement.src = streamUrl;
                }

                this.applyAudioEffects();

                if (startTime > 0) {
                    activeElement.currentTime = startTime;
                }

                await this.safePlay(activeElement);
            } else {
                if (
                    shouldPreserveGestureToken &&
                    this.tryStartPreloadedTrackImmediately({
                        track,
                        activeElement,
                        previousActiveElement,
                        currentSequence,
                        startTime,
                        recursiveCount,
                        crossfadeDuration: crossfadePrepared ? fadeDuration : 0,
                        gaplessFrom: shouldGapless ? previousActiveElement : null,
                    })
                ) {
                    handoffStarted = true; // The immediate path owns cleanup or its retry.
                    return;
                }

                // Tidal: Try to get ReplayGain from manifest first, supplement with track info if needed
                const streamInfoPromise = this.preloadCache.has(track.id)
                    ? Promise.resolve(this.preloadCache.get(track.id))
                    : this.api.getStreamUrl(track.id, this.quality);

                // We only need the legacy track info if we missed getting ReplayGain from the manifest endpoint
                const resolvedStreamInfo = await streamInfoPromise;
                if (this.playbackSequence !== currentSequence) return;

                streamUrl = resolvedStreamInfo.url;

                if (resolvedStreamInfo.rgInfo) {
                    this.currentRgValues = resolvedStreamInfo.rgInfo;
                    this.applyReplayGain();
                } else if (resolvedStreamInfo.rgInfoFallback) {
                    this.currentRgValues = resolvedStreamInfo.rgInfoFallback;
                    this.applyReplayGain();
                } else {
                    // Fallback to legacy metadata if manifest lacked normalization data
                    const trackData = await this.api.getTrack(track.id, this.quality).catch(() => null);
                    if (this.playbackSequence !== currentSequence) return;

                    if (trackData && trackData.info) {
                        this.currentRgValues = {
                            trackReplayGain: trackData.info.trackReplayGain,
                            trackPeakAmplitude: trackData.info.trackPeakAmplitude,
                            albumReplayGain: trackData.info.albumReplayGain,
                            albumPeakAmplitude: trackData.info.albumPeakAmplitude,
                        };
                    } else {
                        this.currentRgValues = null;
                    }
                    this.applyReplayGain();
                }

                if (this.playbackSequence !== currentSequence) return;

                // Handle playback
                if (streamUrl && (streamUrl.startsWith('blob:') || streamUrl.includes('.mpd')) && !track.isLocal) {
                    // It's likely a DASH manifest URL
                    if (this.shakaPlayer.getMediaElement() !== activeElement) {
                        await this.shakaPlayer.attach(activeElement);
                        this.shakaInitialized = true;
                    }

                    const loadTarget = resolvedStreamInfo.preloadManager || streamUrl;

                    try {
                        if (startTime > 0) {
                            await this.shakaPlayer.load(getProxyUrl(loadTarget), startTime);
                        } else {
                            await this.shakaPlayer.load(getProxyUrl(loadTarget));
                        }
                    } catch (e) {
                        console.error('PreloadManager load Error:', e);
                        if (loadTarget !== streamUrl) await this.shakaPlayer.load(getProxyUrl(streamUrl));
                        else throw e;
                    }

                    this.shakaInitialized = true;
                    this.applyAudioEffects();

                    this.forceQuality(this.effectiveQualityProfile || this.requestedQualityProfile);

                    this.updateAdaptiveQualityBadge();

                    // Instantly trigger playback rather than explicitly waiting for 'canplay'
                    // which delays the event loop and natively adds gap/latency
                    if (!(await this.safePlay(activeElement))) return;
                    finishAudioHandoff();
                } else {
                    if (this.shakaInitialized) {
                        try {
                            this.shakaPlayer.unload();
                            this.shakaPlayer.detach();
                        } catch {}
                        this.shakaInitialized = false;
                    }
                    activeElement.src = getProxyUrl(streamUrl);
                    this.applyAudioEffects();
                    this.updateAdaptiveQualityBadge();

                    if (startTime > 0) {
                        activeElement.currentTime = startTime;
                    }
                    const played = await this.safePlay(activeElement);
                    if (!played) return;
                    finishAudioHandoff();
                }
            }

            this.preloadNextTracks();
        } catch (error) {
            if (this.playbackSequence !== currentSequence) return;
            if (error && (error.name === 'NotAllowedError' || error.name === 'AbortError')) {
                this.autoplayBlocked = true;
                return;
            }

            if (this.stepDownPlaybackQuality('Playback failed, using a lighter stream')) {
                this.isFallbackRetry = true;
                this.isFallbackInProgress = true;
                try {
                    await this.playTrackFromQueue(startTime, recursiveCount, true);
                    return;
                } catch {
                    // The nested attempt applies the next step in the quality ladder.
                } finally {
                    this.isFallbackRetry = false;
                    this.isFallbackInProgress = false;
                }

                return;
            }

            console.error(`Could not play track: ${trackTitle}`, error);
            this.notifyPlaybackStatus('error', `Couldn’t play ${trackTitle}`, ['retry', 'lower-quality', 'skip']);
        } finally {
            if (crossfadePrepared && !handoffStarted && this.playbackSequence === currentSequence) {
                audioContextManager.cancelCrossfade();
            }
        }
    }

    async playAtIndex(index) {
        const currentQueue = this.shuffleActive ? this.shuffledQueue : this.queue;
        if (index >= 0 && index < currentQueue.length) {
            this.currentQueueIndex = index;
            await this.playTrackFromQueue(0, 0);
        }
    }

    async continueRecommendedPlayback(mode, options) {
        const generation = this._queueGeneration;
        const sequence = this.playbackSequence;
        const index = this.currentQueueIndex;
        await this.extendRecommendationQueue(mode);
        if (
            generation !== this._queueGeneration ||
            sequence !== this.playbackSequence ||
            index !== this.currentQueueIndex ||
            this.repeatMode !== REPEAT_MODE.OFF ||
            !(mode === 'radio' ? this.radioEnabled : this.autoplayEnabled)
        )
            return;
        if (index < this.getCurrentQueue().length - 1) await this.playNext(0, options);
        else this.activeElement.pause();
    }

    async playNext(recursiveCount = 0, options = {}) {
        try {
            const currentQueue = this.getCurrentQueue();
            const isLastTrack = this.currentQueueIndex >= currentQueue.length - 1;

            if (recursiveCount > currentQueue.length) {
                if (this.radioEnabled && isLastTrack && this.repeatMode === REPEAT_MODE.OFF) {
                    await this.continueRecommendedPlayback('radio', options);
                    return;
                }
                if (this.autoplayEnabled && isLastTrack && this.repeatMode === REPEAT_MODE.OFF) {
                    await this.continueRecommendedPlayback('autoplay', options);
                    return;
                }
                if (this.artistPopularTracksState.artistId && this.artistPopularTracksState.hasMore) {
                    const newTracks = await this.fetchMoreArtistPopularTracks();
                    if (newTracks && newTracks.length > 0) {
                        await this.addToQueue(newTracks, { userInitiated: false });
                        await this.playNext(0, options);
                    } else {
                        this.activeElement.pause();
                    }
                    return;
                }
                this.activeElement.pause();
                return;
            }

            if (
                this.repeatMode === REPEAT_MODE.ONE &&
                !currentQueue[this.currentQueueIndex]?.isUnavailable &&
                !contentBlockingSettings.shouldHideTrack(currentQueue[this.currentQueueIndex])
            ) {
                await this.playTrackFromQueue(0, recursiveCount, false, options);
                return;
            }

            if (!isLastTrack) {
                this.currentQueueIndex++;
                const track = currentQueue[this.currentQueueIndex];
                if (track?.isUnavailable || contentBlockingSettings.shouldHideTrack(track)) {
                    return this.playNext(recursiveCount + 1, options);
                }
            } else if (this.radioEnabled && this.repeatMode === REPEAT_MODE.OFF) {
                await this.continueRecommendedPlayback('radio', options);
                return;
            } else if (this.autoplayEnabled && this.repeatMode === REPEAT_MODE.OFF) {
                await this.continueRecommendedPlayback('autoplay', options);
                return;
            } else if (this.artistPopularTracksState.artistId && this.artistPopularTracksState.hasMore) {
                const newTracks = await this.fetchMoreArtistPopularTracks();
                if (newTracks && newTracks.length > 0) {
                    await this.addToQueue(newTracks, { userInitiated: false });
                    this.currentQueueIndex++;
                    await this.playTrackFromQueue(0, recursiveCount, false, options);
                    return;
                }

                if (this.repeatMode === REPEAT_MODE.ALL) {
                    this.currentQueueIndex = 0;
                    const track = currentQueue[this.currentQueueIndex];
                    if (track?.isUnavailable || contentBlockingSettings.shouldHideTrack(track)) {
                        return this.playNext(recursiveCount + 1, options);
                    }
                } else {
                    return;
                }
            } else if (this.repeatMode === REPEAT_MODE.ALL) {
                this.currentQueueIndex = 0;
                const track = currentQueue[this.currentQueueIndex];
                if (track?.isUnavailable || contentBlockingSettings.shouldHideTrack(track)) {
                    return this.playNext(recursiveCount + 1, options);
                }
            } else {
                return;
            }

            await this.playTrackFromQueue(0, recursiveCount, false, options);
        } catch (error) {
            console.error(error);
        }
    }

    async startCrossfadeIfNeeded(element = this.activeElement) {
        if (
            this._crossfadeInFlight ||
            this.sleepTimer?.mode === 'track' ||
            !crossfadeSettings.isEnabled() ||
            !crossfadeSettings.isAutoEnabled() ||
            element !== this.activeElement ||
            !this.currentTrack ||
            this.currentTrack.type === 'video' ||
            this.repeatMode === REPEAT_MODE.ONE ||
            this.isRemotePlaybackActive()
        ) {
            return false;
        }

        const duration = crossfadeSettings.getDuration();
        const remaining = element.duration - element.currentTime;
        if (!Number.isFinite(remaining) || remaining <= 0 || remaining > duration || element.currentTime < 1) {
            return false;
        }

        const currentQueue = this.getCurrentQueue();
        const nextTrack = currentQueue[this.currentQueueIndex + 1];
        const preload = nextTrack ? this.preloadCache.get(nextTrack.id) : null;
        if (
            !nextTrack ||
            nextTrack.type === 'video' ||
            nextTrack.isPodcast ||
            nextTrack.isUnavailable ||
            contentBlockingSettings.shouldHideTrack(nextTrack) ||
            !preload?.preloader ||
            preload.preloader === element
        ) {
            return false;
        }

        this._crossfadeInFlight = true;
        const outgoingTrackId = String(this.currentTrack.id);
        this._crossfadeOutgoingTrackId = outgoingTrackId;
        try {
            await this.playNext(0, {
                preserveGestureToken: true,
                crossfadeFrom: element,
                crossfadeDuration: Math.min(duration, remaining),
            });
            return true;
        } finally {
            this._crossfadeInFlight = false;
            window.setTimeout(
                () => {
                    if (this._crossfadeOutgoingTrackId === outgoingTrackId) this._crossfadeOutgoingTrackId = null;
                },
                duration * 1000 + 250
            );
        }
    }

    async startGaplessIfNeeded(element = this.activeElement) {
        if (
            this._crossfadeInFlight ||
            this._gaplessInFlight ||
            this.sleepTimer?.mode === 'track' ||
            !gaplessPlaybackSettings.isEnabled() ||
            (crossfadeSettings.isEnabled() && crossfadeSettings.isAutoEnabled()) ||
            element !== this.activeElement ||
            this.currentTrack?.type === 'video' ||
            this.repeatMode === REPEAT_MODE.ONE ||
            this.isRemotePlaybackActive()
        ) {
            return false;
        }

        const remaining = element.duration - element.currentTime;
        if (!Number.isFinite(remaining) || remaining <= 0 || remaining > 0.35 || element.currentTime < 1) {
            return false;
        }

        const currentQueue = this.getCurrentQueue();
        const nextTrack = currentQueue[this.currentQueueIndex + 1];
        const preload = nextTrack ? this.preloadCache.get(nextTrack.id) : null;
        const preloader = preload?.preloader;
        if (
            !nextTrack ||
            nextTrack.type === 'video' ||
            nextTrack.isPodcast ||
            nextTrack.isUnavailable ||
            contentBlockingSettings.shouldHideTrack(nextTrack) ||
            !preloader ||
            preloader === element ||
            preloader.readyState < HTMLMediaElement.HAVE_CURRENT_DATA
        ) {
            return false;
        }

        this._gaplessInFlight = true;
        try {
            await this.playNext(0, {
                preserveGestureToken: true,
                gaplessFrom: element,
            });
            return true;
        } finally {
            this._gaplessInFlight = false;
        }
    }

    isTransitionInFlight() {
        return this._crossfadeInFlight || this._gaplessInFlight;
    }

    isCrossfadeTransitionFrom(trackId) {
        return this._crossfadeOutgoingTrackId !== null && this._crossfadeOutgoingTrackId === trackId;
    }

    async enableRadio(seeds = [], sourceContext = null) {
        this.radioEnabled = true;
        radioSettings.setEnabled(true);

        if (seeds.length === 0) {
            await this.wipeQueue();
            const pickedSeeds = await this.pickRadioSeeds();
            if (pickedSeeds.length > 0) {
                this.radioSeeds = pickedSeeds;
                const initialQueue = realRandom(pickedSeeds).slice(0, 5);
                await this.setQueue(initialQueue, 0, true, sourceContext);
                await this.playAtIndex(0);
            }
        } else {
            this.radioSeeds = Array.isArray(seeds) ? seeds : [seeds];
            await this.wipeQueue();
            const initialQueue = Array.isArray(seeds) ? seeds.slice(0, 5) : [seeds];
            await this.setQueue(initialQueue, 0, true, sourceContext);
            await this.playAtIndex(0);
        }

        const currentQueue = this.getCurrentQueue();
        if (this.currentQueueIndex >= currentQueue.length - 2) {
            await this.fetchRadioRecommendations();
        }

        window.dispatchEvent(new CustomEvent('radio-state-changed', { detail: { enabled: true } }));
    }

    disableRadio() {
        if (!this.radioEnabled) return;
        this.radioEnabled = false;
        radioSettings.setEnabled(false);
        window.dispatchEvent(new CustomEvent('radio-state-changed', { detail: { enabled: false } }));
    }

    fetchRadioRecommendations() {
        return this.extendRecommendationQueue('radio');
    }

    extendRecommendationQueue(mode) {
        if (this._recommendationPromise) return this._recommendationPromise;
        if (!navigator.onLine || this.repeatMode !== REPEAT_MODE.OFF) return Promise.resolve();
        if (Date.now() < (this._recommendationRetryAt || 0)) return Promise.resolve();
        const generation = this._queueGeneration;
        const enabled = () => (mode === 'radio' ? this.radioEnabled : this.autoplayEnabled);
        if (!enabled()) return Promise.resolve();
        this.showRadioLoading(true);
        this._recommendationPromise = (async () => {
            try {
                const { recommendationService } = await import('./recommendation-service.js');
                const queue = this.getCurrentQueue();
                const seeds =
                    mode === 'radio' && this.radioSeeds.length
                        ? this.radioSeeds.slice(0, 16)
                        : queue.slice(Math.max(0, this.currentQueueIndex - 4), this.currentQueueIndex + 1);
                const catalog = this.api.localAPI || this.api;
                if (typeof catalog.getTracks !== 'function') return;
                const candidates = await catalog.getTracks();
                const upcoming = queue.slice(Math.max(0, this.currentQueueIndex));
                const protectedIds = new Set(upcoming.map((track) => String(track.id)));
                const recent = this._recentlyPlayedIds.slice(-20).map(String);
                let tracks = await recommendationService.rank(candidates, {
                    seeds,
                    excludeIds: [...protectedIds, ...recent],
                    limit: 5,
                });
                // A finite catalogue may eventually be exhausted. Allow older songs again,
                // keeping the current song and every upcoming queue item protected.
                if (!tracks.length)
                    tracks = await recommendationService.rank(candidates, {
                        seeds,
                        excludeIds: [...protectedIds],
                        limit: 5,
                    });
                if (generation !== this._queueGeneration || !enabled() || this.repeatMode !== REPEAT_MODE.OFF) return;
                const nowQueued = new Set(
                    this.getCurrentQueue()
                        .slice(Math.max(0, this.currentQueueIndex))
                        .map((track) => String(track.id))
                );
                tracks = tracks.filter((track) => !nowQueued.has(String(track.id)));
                if (tracks.length) await this.addToQueue(tracks, { userInitiated: false });
                else this._recommendationRetryAt = Date.now() + 30000;
            } catch (error) {
                if (generation === this._queueGeneration) this._recommendationRetryAt = Date.now() + 30000;
                console.warn('Could not extend the queue:', error);
            } finally {
                this._recommendationPromise = null;
                this.showRadioLoading(false);
            }
        })();
        return this._recommendationPromise;
    }

    async pickRadioSeeds() {
        try {
            const { smartRecommendations } = await import('./smart-recommendations.js');
            const smartSeeds = await smartRecommendations.getSmartSeeds(50);
            if (smartSeeds.length > 0) return smartSeeds;
        } catch (e) {
            console.warn('Smart seeds failed, falling back to basic seed selection:', e);
        }

        try {
            const [history, favorites, userPlaylists] = await Promise.all([
                db.getHistory(),
                db.getFavorites('track'),
                db.getAll('user_playlists'),
            ]);

            let potentialSeeds = [];

            if (history && history.length > 0) {
                const frequencyMap = new Map();
                history.forEach((t) => {
                    frequencyMap.set(t.id, (frequencyMap.get(t.id) || 0) + 1);
                });

                const historyTracks = Array.from(new Set(history.map((t) => t.id)))
                    .map((id) => history.find((t) => t.id === id))
                    .sort((a, b) => frequencyMap.get(b.id) - frequencyMap.get(a.id));

                potentialSeeds.push(...historyTracks.slice(0, 20));
            }

            if (favorites && favorites.length > 0) {
                potentialSeeds.push(...favorites);
            }

            if (userPlaylists && userPlaylists.length > 0) {
                userPlaylists.forEach((p) => {
                    if (p.tracks && p.tracks.length > 0) {
                        const randomTracks = realRandom(p.tracks).slice(0, 5);
                        potentialSeeds.push(...randomTracks);
                    }
                });
            }

            if (potentialSeeds.length === 0) return [];

            const uniqueSeeds = Array.from(new Set(potentialSeeds.map((s) => s.id))).map((id) =>
                potentialSeeds.find((s) => s.id === id)
            );

            return realRandom(uniqueSeeds).slice(0, 50);
        } catch (error) {
            console.error('Failed to pick radio seeds:', error);
            return this.currentTrack ? [this.currentTrack] : [];
        }
    }

    showRadioLoading(show) {
        const loadingEl = document.getElementById('radio-loading-indicator');
        if (loadingEl) {
            loadingEl.style.display = show ? 'flex' : 'none';
        }
    }

    enableAutoplay() {
        this.autoplayEnabled = true;
        autoplaySettings.setEnabled(true);
        window.dispatchEvent(new CustomEvent('autoplay-state-changed'));
    }

    disableAutoplay() {
        this.autoplayEnabled = false;
        autoplaySettings.setEnabled(false);
        window.dispatchEvent(new CustomEvent('autoplay-state-changed'));
    }

    addToRecentlyPlayed(trackId) {
        if (!trackId) return;
        this._recentlyPlayedIds = this._recentlyPlayedIds.filter((id) => id !== trackId);
        this._recentlyPlayedIds.push(trackId);
        if (this._recentlyPlayedIds.length > this._maxRecentlyPlayed) {
            this._recentlyPlayedIds = this._recentlyPlayedIds.slice(-this._maxRecentlyPlayed);
        }
    }

    fetchAutoplayRecommendations() {
        return this.extendRecommendationQueue('autoplay');
    }

    playPrev(recursiveCount = 0) {
        const el = this.activeElement;
        if (el.currentTime > 3) {
            el.currentTime = 0;
            this.updateMediaSessionPositionState();
        } else if (this.currentQueueIndex > 0) {
            this.currentQueueIndex--;
            const currentQueue = this.shuffleActive ? this.shuffledQueue : this.queue;

            if (recursiveCount > currentQueue.length) {
                console.error('All tracks in queue are unavailable or blocked.');
                el.pause();
                return;
            }

            import('./storage.js')
                .then(async ({ contentBlockingSettings }) => {
                    const track = currentQueue[this.currentQueueIndex];
                    if (track?.isUnavailable || contentBlockingSettings.shouldHideTrack(track)) {
                        return this.playPrev(recursiveCount + 1);
                    }
                    import('./listening-tracker.js')
                        .then(({ listeningTracker }) => {
                            listeningTracker.onSkip();
                            listeningTracker.forceFlush();
                        })
                        .catch(() => {});
                    await this.playTrackFromQueue(0, recursiveCount);
                })
                .catch(console.error);
        }
    }

    get activeElement() {
        return this.currentTrack?.type === 'video' ? this.video : this.audio;
    }

    async playWithFade(element = this.activeElement) {
        audioContextManager.preparePlaybackFadeIn();
        try {
            const started = await this.safePlay(element);
            if (!started) audioContextManager.resetPlaybackFade();
            return started;
        } catch (error) {
            audioContextManager.resetPlaybackFade();
            throw error;
        }
    }

    async pauseWithFade(element = this.activeElement) {
        if (element.paused) return;
        audioContextManager.cancelCrossfade();
        await audioContextManager.fadePlaybackOut(170);
        if (!element.paused) element.pause();
        audioContextManager.resetPlaybackFade();
    }

    async handlePlayPause() {
        const el = this.activeElement;
        const hasSource = el.src || el.currentSrc || el.srcObject || this.shakaInitialized;

        if (!hasSource || el.error) {
            if (this.currentTrack) {
                await this.playTrackFromQueue(0, 0);
            }
            return;
        }

        window.dispatchEvent(
            new CustomEvent('player-playback-intent', {
                detail: { playing: el.paused },
            })
        );

        if (el.paused) {
            try {
                await this.playWithFade(el);
            } catch (e) {
                window.dispatchEvent(
                    new CustomEvent('player-playback-intent', {
                        detail: { playing: !el.paused },
                    })
                );
                console.error('Play failed, reloading track:', e);
                if (this.currentTrack) {
                    await this.playTrackFromQueue(0, 0);
                }
            }
        } else {
            await this.pauseWithFade(el);
            await this.saveQueueState();
        }
    }

    async playFromTimestamp(timestampSeconds) {
        const startTime = Math.max(0, Number(timestampSeconds) || 0);
        let el = this.activeElement;
        const hasSource = el.src || el.currentSrc || el.srcObject || this.shakaInitialized;

        if (!hasSource || el.error) {
            if (!this.currentTrack) return false;
            await this.playTrackFromQueue(startTime, 0);
            return !this.activeElement.paused;
        }

        el.currentTime = startTime;
        if (!audioContextManager.isReady()) {
            audioContextManager.init(el);
            this.applyReplayGain();
        }
        await audioContextManager.resume();

        const started = await this.safePlay(el);
        if (!started || el.paused) {
            if (!this.currentTrack) return false;
            await this.playTrackFromQueue(startTime, 0);
            el = this.activeElement;
        }

        this.updateMediaSessionPositionState();
        return !el.paused;
    }

    seekBackward(seconds = 10) {
        const el = this.activeElement;
        const newTime = Math.max(0, el.currentTime - seconds);
        el.currentTime = newTime;
        this.updateMediaSessionPositionState();
    }

    seekForward(seconds = 10) {
        const el = this.activeElement;
        const duration = el.duration || 0;
        const newTime = Math.min(duration, el.currentTime + seconds);
        el.currentTime = newTime;
        this.updateMediaSessionPositionState();
    }

    async toggleShuffle() {
        this.shuffleActive = !this.shuffleActive;

        if (this.shuffleActive) {
            this.originalQueueBeforeShuffle = [...this.queue];
            const currentTrack = this.queue[this.currentQueueIndex];

            let tracksToShuffle = [...this.queue];
            if (currentTrack && this.currentQueueIndex >= 0) {
                tracksToShuffle.splice(this.currentQueueIndex, 1);
            }

            tracksToShuffle = shuffleTracks(tracksToShuffle, currentTrack);

            if (currentTrack) {
                this.shuffledQueue = [currentTrack, ...tracksToShuffle];
                this.currentQueueIndex = 0;
            } else {
                this.shuffledQueue = tracksToShuffle;
                this.currentQueueIndex = -1;
            }
        } else {
            const currentTrack = this.shuffledQueue[this.currentQueueIndex];
            this.queue = [...this.originalQueueBeforeShuffle];
            this.currentQueueIndex = this.queue.findIndex((t) => t.id === currentTrack?.id);
        }

        this.preloadCache.clear();
        this.preloadNextTracks();
        await this.saveQueueState();
    }

    async toggleRepeat() {
        this.repeatMode = (this.repeatMode + 1) % 3;
        await this.saveQueueState();
        window.dispatchEvent(new CustomEvent('player-repeat-changed', { detail: { mode: this.repeatMode } }));
        return this.repeatMode;
    }

    async setQueue(tracks, startIndex = 0, isRadio = false, sourceContext = null) {
        this._queueGeneration = (this._queueGeneration || 0) + 1;
        this._recommendationRetryAt = 0;
        if (!isRadio) {
            this.disableRadio();
        }
        this.queue = tracks;
        this.currentQueueIndex = startIndex;
        this.shuffleActive = false;
        this.sourceContext = sourceContext || {
            kind: isRadio ? 'radio' : tracks.length === 1 ? 'single' : 'unknown',
            id: null,
            label: isRadio ? 'Radio' : tracks.length === 1 ? 'Now playing' : 'Queue',
            href: null,
        };
        this.preloadCache.clear();
        await this.saveQueueState();
        void this.hydrateQueueMetadata();
    }

    async switchTrackVersion(track) {
        if (!track || this.currentQueueIndex < 0 || !this.currentTrack) return false;
        const currentId = String(this.currentTrack.id);
        const activeQueue = this.getCurrentQueue();
        activeQueue[this.currentQueueIndex] = track;
        for (const queue of [this.queue, this.shuffledQueue, this.originalQueueBeforeShuffle]) {
            if (queue === activeQueue) continue;
            const index = queue.findIndex((item) => String(item?.id) === currentId);
            if (index >= 0) queue[index] = track;
        }
        this.preloadCache.clear();
        await this.playTrackFromQueue(0, 0);
        return true;
    }

    setArtistPopularTracksContext(artistId, initialTracks, offset = 15, hasMore = true) {
        this.artistPopularTracksState = {
            artistId,
            offset,
            initialTracks,
            isFetching: false,
            hasMore,
        };
    }

    clearArtistPopularTracksContext() {
        this.artistPopularTracksState = {
            artistId: null,
            offset: 0,
            initialTracks: [],
            isFetching: false,
            hasMore: false,
        };
    }

    async fetchMoreArtistPopularTracks() {
        const state = this.artistPopularTracksState;
        console.log('[fetchMoreArtistPopularTracks] Called:', {
            artistId: state.artistId,
            offset: state.offset,
            isFetching: state.isFetching,
            hasMore: state.hasMore,
        });

        if (!state.artistId || state.isFetching || !state.hasMore) {
            console.log('[fetchMoreArtistPopularTracks] Early return');
            return [];
        }

        state.isFetching = true;

        try {
            console.log('[fetchMoreArtistPopularTracks] Fetching with offset:', state.offset);
            const result = await this.api.getArtistTopTracks(state.artistId, {
                offset: state.offset,
                limit: 15,
                firstTrackId: state.initialTracks[0]?.id,
            });

            console.log('[fetchMoreArtistPopularTracks] Result:', result);

            if (result.tracks && result.tracks.length > 0) {
                state.offset += result.tracks.length;
                state.hasMore = result.hasMore;

                return result.tracks;
            } else {
                state.hasMore = false;
                return [];
            }
        } catch (error) {
            console.warn('Failed to fetch more artist popular tracks:', error);
            state.hasMore = false;
            return [];
        } finally {
            state.isFetching = false;
        }
    }

    async addToQueue(trackOrTracks, { userInitiated = false } = {}) {
        const tracks = Array.isArray(trackOrTracks) ? trackOrTracks : [trackOrTracks];
        const insertionIndex = this.getCurrentQueue().length;
        this.queue.push(...tracks);

        if (this.shuffleActive) {
            this.shuffledQueue.push(...tracks);
            this.originalQueueBeforeShuffle.push(...tracks);
        }

        // Spotify-style queue add animation: dispatch before async state save so UI can animate immediately
        try {
            window.dispatchEvent(
                new CustomEvent('queue-tracks-added', {
                    detail: {
                        tracks,
                        ids: tracks.map((t) => t?.id).filter((v) => v != null),
                        mode: 'queue',
                        index: insertionIndex,
                        userInitiated,
                    },
                })
            );
        } catch {}

        if (!this.currentTrack || this.currentQueueIndex === -1) {
            this.currentQueueIndex = this.getCurrentQueue().length - tracks.length;
            await this.playTrackFromQueue(0, 0);
        }
        await this.saveQueueState({ type: 'insert', mode: 'queue', index: insertionIndex, count: tracks.length });
        void this.hydrateQueueMetadata();
    }

    async addNextToQueue(trackOrTracks) {
        const tracks = Array.isArray(trackOrTracks) ? trackOrTracks : [trackOrTracks];
        const currentQueue = this.shuffleActive ? this.shuffledQueue : this.queue;
        const insertIndex = this.currentQueueIndex + 1;

        // Insert after current track
        currentQueue.splice(insertIndex, 0, ...tracks);

        // If we are shuffling, we might want to also add it to the original queue for consistency,
        // though syncing that is tricky. The standard logic often just appends to the active queue view.
        if (this.shuffleActive) {
            this.originalQueueBeforeShuffle.push(...tracks); // Sync original queue
        }

        try {
            window.dispatchEvent(
                new CustomEvent('queue-tracks-added', {
                    detail: {
                        tracks,
                        ids: tracks.map((t) => t?.id).filter((v) => v != null),
                        mode: 'next',
                        index: insertIndex,
                        userInitiated: true,
                    },
                })
            );
        } catch {}

        await this.saveQueueState({ type: 'insert', mode: 'next', index: insertIndex, count: tracks.length });
        void this.hydrateQueueMetadata();
        this.preloadNextTracks(); // Update preload since next track changed
    }

    async removeFromQueue(index) {
        const currentQueue = this.shuffleActive ? this.shuffledQueue : this.queue;

        // If removing current track
        if (index === this.currentQueueIndex) {
            // If playing, we might want to stop or just let it finish?
            // For now, let's just remove it.
            // If it's the last track, playback will stop naturally or we handle it?
        }

        if (index < this.currentQueueIndex) {
            this.currentQueueIndex--;
        }

        const removedTrack = currentQueue.splice(index, 1)[0];

        if (this.shuffleActive) {
            // Also remove from original queue
            const originalIndex = this.originalQueueBeforeShuffle.findIndex((t) => t.id === removedTrack.id); // Simple ID check
            if (originalIndex !== -1) {
                this.originalQueueBeforeShuffle.splice(originalIndex, 1);
            }
        }

        await this.saveQueueState({ type: 'remove', index });
        this.preloadNextTracks();
    }

    async clearQueue() {
        this._queueGeneration = (this._queueGeneration || 0) + 1;
        this._recommendationRetryAt = 0;
        if (this.currentTrack) {
            this.queue = [this.currentTrack];

            if (this.shuffleActive) {
                this.shuffledQueue = [this.currentTrack];
                this.originalQueueBeforeShuffle = [this.currentTrack];
            } else {
                this.shuffledQueue = [];
                this.originalQueueBeforeShuffle = [];
            }
            this.currentQueueIndex = 0;
        } else {
            this.queue = [];
            this.shuffledQueue = [];
            this.originalQueueBeforeShuffle = [];
            this.currentQueueIndex = -1;
        }

        this.preloadCache.clear();
        await this.saveQueueState({ type: 'clear' });
    }

    async wipeQueue() {
        this._queueGeneration = (this._queueGeneration || 0) + 1;
        this._recommendationRetryAt = 0;
        const el = this.activeElement;
        el.pause();
        el.src = '';
        this.currentTrack = null;
        this.sourceContext = null;
        window.dispatchEvent(new CustomEvent('player-track-changed', { detail: { track: null } }));
        this.setCompactPlayerAvailability(false);
        this.resetCompactPlayerUI();
        this.notifyPlaybackStatus('idle', 'Choose something to play', ['browse']);
        this.queue = [];
        this.shuffledQueue = [];
        this.originalQueueBeforeShuffle = [];
        this.currentQueueIndex = -1;
        await this.saveQueueState({ type: 'clear' });
        if (UIRenderer.instance) {
            UIRenderer.instance.setCurrentTrack(null);
        }
        if (window.renderQueueFunction) {
            await window.renderQueueFunction();
        }
    }

    async moveInQueue(fromIndex, toIndex) {
        const currentQueue = this.shuffleActive ? this.shuffledQueue : this.queue;

        if (fromIndex < 0 || fromIndex >= currentQueue.length) return;
        if (toIndex < 0 || toIndex >= currentQueue.length) return;

        const [track] = currentQueue.splice(fromIndex, 1);
        currentQueue.splice(toIndex, 0, track);

        if (this.currentQueueIndex === fromIndex) {
            this.currentQueueIndex = toIndex;
        } else if (fromIndex < this.currentQueueIndex && toIndex >= this.currentQueueIndex) {
            this.currentQueueIndex--;
        } else if (fromIndex > this.currentQueueIndex && toIndex <= this.currentQueueIndex) {
            this.currentQueueIndex++;
        }
        await this.saveQueueState({ type: 'reorder', fromIndex, toIndex });
    }

    getCurrentQueue() {
        return this.shuffleActive ? this.shuffledQueue : this.queue;
    }

    getNextTrack() {
        const currentQueue = this.getCurrentQueue();
        if (this.currentQueueIndex === -1 || currentQueue.length === 0) return null;

        const nextIndex = this.currentQueueIndex + 1;
        if (nextIndex < currentQueue.length) {
            return currentQueue[nextIndex];
        } else if (this.repeatMode === REPEAT_MODE.ALL) {
            return currentQueue[0];
        }
        return null;
    }

    updatePlayingTrackIndicator() {
        const currentTrack = this.getCurrentQueue()[this.currentQueueIndex];
        document.querySelectorAll('.track-item').forEach((item) => {
            item.classList.toggle('playing', currentTrack && item.dataset.trackId == currentTrack.id);
        });

        document.querySelectorAll('.queue-track-row[data-queue-index]').forEach((item) => {
            const index = parseInt(item.dataset.queueIndex);
            item.classList.toggle('playing', index === this.currentQueueIndex);
        });
    }

    updateAdaptiveQualityBadge() {
        if (!this.currentTrack) return;

        try {
            const titleEl = document.querySelector('.now-playing-bar .title');
            if (!titleEl) return;

            let badgeEl = titleEl.querySelector('.shaka-quality-badge');

            // Determine if the track is inherently an Atmos track based on metadata
            const trackBaseQuality = deriveTrackQuality(this.currentTrack);
            const isTrackAtmos =
                trackBaseQuality === 'DOLBY_ATMOS' || this.currentTrack?.audioQuality === 'DOLBY_ATMOS';

            if (this.shakaInitialized) {
                const variants = this.shakaPlayer.getVariantTracks();
                const activeVariant = variants.find((t) => t.active);
                if (activeVariant) {
                    if (!badgeEl) {
                        badgeEl = document.createElement('span');
                        badgeEl.className = 'quality-badge quality-hires shaka-quality-badge';
                        badgeEl.title = 'Adaptive Stream Quality';
                        titleEl.appendChild(badgeEl);
                        const staticBadge = titleEl.querySelector('.quality-badge:not(.shaka-quality-badge)');
                        if (staticBadge) staticBadge.style.display = 'none';
                    }

                    let text = '';
                    let isAtmosPlaying = false;

                    if (activeVariant.videoBandwidth && activeVariant.height) {
                        text = `${activeVariant.height}p`;
                    } else if (activeVariant.audioCodec) {
                        const codec = activeVariant.audioCodec.toLowerCase();
                        if (codec.includes('flac')) {
                            const sampleRate = activeVariant.audioSamplingRate
                                ? activeVariant.audioSamplingRate / 1000
                                : 44.1;
                            if (sampleRate > 48 || activeVariant.audioBandwidth > 1200000) {
                                text = `HD 24/${sampleRate}`;
                            } else {
                                text = 'FLAC';
                            }
                        } else if (codec.includes('mp4a')) {
                            text = 'AAC';
                        } else if (codec.includes('ec-3') || codec.includes('ac-3')) {
                            if (codec.includes('joc') || codec === 'ec-3') {
                                isAtmosPlaying = true;
                            } else {
                                text = 'Dolby';
                            }
                        } else {
                            text = activeVariant.audioCodec;
                        }
                        if (
                            activeVariant.audioBandwidth &&
                            !text.includes('FLAC') &&
                            !text.includes('HD') &&
                            !isAtmosPlaying
                        ) {
                            text += ` ${Math.round(activeVariant.audioBandwidth / 1000)}k`;
                        }
                    } else {
                        text = 'Auto';
                    }

                    if (isAtmosPlaying) {
                        // Auto-enable binaural DSP for spatial content
                        if (binauralDspSettings.getAutoEnableForSpatial() && !binauralDspSettings.isEnabled()) {
                            void audioContextManager.toggleBinaural(true);
                            // Update toggle in settings UI if visible
                            const toggle = document.getElementById('binaural-dsp-toggle');
                            if (toggle) toggle.checked = true;
                            const container = document.getElementById('binaural-dsp-container');
                            if (container) container.style.display = 'block';
                        }
                        // Notify binaural DSP of the actual multichannel layout when Shaka exposes it.
                        const atmosChannelCount =
                            Number.isFinite(activeVariant.channelsCount) && activeVariant.channelsCount > 0
                                ? activeVariant.channelsCount
                                : 6;
                        void audioContextManager.notifyBinauralChannelCount(atmosChannelCount);

                        const binauralActive = audioContextManager.isBinauralActive();
                        badgeEl.className = 'quality-badge quality-atmos shaka-quality-badge';
                        badgeEl.innerHTML =
                            SVG_ATMOS(20) + (binauralActive ? ' <span class="binaural-badge">Binaural</span>' : '');
                    } else {
                        // Notify binaural DSP that we're in stereo mode
                        void audioContextManager.notifyBinauralChannelCount(2);
                        badgeEl.className = 'quality-badge quality-hires shaka-quality-badge';
                        badgeEl.textContent = text;
                    }
                    badgeEl.style.display = text || isAtmosPlaying ? 'inline-flex' : 'none';
                }
            } else if (
                (isIos || isSafari) &&
                this.activeElement &&
                this.activeElement.src &&
                (this.activeElement.src.includes('.m3u8') || this.currentTrack)
            ) {
                if (!badgeEl) {
                    badgeEl = document.createElement('span');
                    badgeEl.className = 'quality-badge quality-hires shaka-quality-badge';
                    badgeEl.title = 'HLS Stream Quality';
                    titleEl.appendChild(badgeEl);
                    const staticBadge = titleEl.querySelector('.quality-badge:not(.shaka-quality-badge)');
                    if (staticBadge) staticBadge.style.display = 'none';
                }

                let text = '';

                // Ensure device can actually decode Atmos before rendering logo for HLS
                let deviceSupportsAtmos = false;
                try {
                    if (window.MediaSource && typeof window.MediaSource.isTypeSupported === 'function') {
                        deviceSupportsAtmos =
                            MediaSource.isTypeSupported('audio/mp4; codecs="ec-3"') ||
                            MediaSource.isTypeSupported('audio/mp4; codecs="eac3"');
                    }
                    if (!deviceSupportsAtmos && typeof document !== 'undefined') {
                        const a = document.createElement('audio');
                        deviceSupportsAtmos = !!(
                            a.canPlayType('audio/mp4; codecs="ec-3"') || a.canPlayType('audio/mp4; codecs="eac3"')
                        );
                    }
                } catch {
                    // Atmos codec detection may fail on some browsers
                }

                let isAtmosPlaying = isTrackAtmos && deviceSupportsAtmos;
                const q = this.effectiveQualityProfile || this.quality || 'HIGH';

                if (!isAtmosPlaying) {
                    if (q === 'HI_RES_LOSSLESS') text = 'HD FLAC';
                    else if (q === 'LOSSLESS') text = 'FLAC';
                    else if (q === 'HIGH') text = 'AAC';
                    else if (q === 'LOW') text = 'AAC Low';
                    else if (q === 'auto') text = 'HLS Auto';
                    else text = 'HLS';
                }

                if (isAtmosPlaying) {
                    badgeEl.innerHTML = SVG_ATMOS(20);
                    badgeEl.className = 'quality-badge quality-atmos shaka-quality-badge';
                } else {
                    badgeEl.textContent = text;
                    badgeEl.className = 'quality-badge quality-hires shaka-quality-badge';
                }
                badgeEl.style.display = 'inline-flex';
            } else {
                if (!badgeEl) {
                    badgeEl = document.createElement('span');
                    badgeEl.className = 'quality-badge quality-hires shaka-quality-badge';
                    titleEl.appendChild(badgeEl);
                }
                const option = getQualityOption(this.effectiveQualityProfile || 'HIGH');
                badgeEl.textContent = option.id === 'HI_RES_LOSSLESS' ? 'HI-RES' : option.detail;
                badgeEl.style.display = 'inline-flex';
            }

            if (badgeEl) {
                const profile = this.effectiveQualityProfile || 'HIGH';
                const option = getQualityOption(profile);
                const staticBadge = titleEl.querySelector('.quality-badge:not(.shaka-quality-badge)');
                if (staticBadge) staticBadge.style.display = 'none';
                badgeEl.textContent = profile === 'HI_RES_LOSSLESS' ? 'Hi-Res' : option.label;
                badgeEl.dataset.qualityProfile = profile;
                badgeEl.classList.toggle('is-lossless-active', profile === 'LOSSLESS' || profile === 'HI_RES_LOSSLESS');
                badgeEl.title = `${option.label} · ${option.detail}. Click to change playback quality`;
                badgeEl.setAttribute('role', 'button');
                badgeEl.setAttribute('tabindex', '0');
                badgeEl.setAttribute('aria-haspopup', 'dialog');
                badgeEl.setAttribute('aria-label', `Playback quality: ${option.label}, ${option.detail}`);
            }
        } catch (e) {
            console.error('Failed to update adaptive quality badge', e);
        }
    }

    evaluateCrossCodecAbr() {
        if (!this.shakaInitialized || !this.shakaPlayer || this.shakaPlayer.isBuffering() || this.activeElement.paused)
            return;

        try {
            const stats = this.shakaPlayer.getStats();
            const estimatedBandwidth = stats.estimatedBandwidth;
            if (!estimatedBandwidth) return;

            const variants = this.shakaPlayer.getVariantTracks();
            if (variants.length < 2) return;

            const activeVariant = variants.find((v) => v.active);
            if (!activeVariant) return;

            // Sort variants by bandwidth descending
            const sortedVariants = [...variants].sort((a, b) => b.bandwidth - a.bandwidth);
            const safeUpBandwidth = estimatedBandwidth * 0.85;

            let bestVariant = sortedVariants[0];
            for (const variant of sortedVariants) {
                if (variant.bandwidth <= safeUpBandwidth) {
                    bestVariant = variant;
                    break;
                }
            }

            if (sortedVariants[sortedVariants.length - 1].bandwidth > safeUpBandwidth) {
                bestVariant = sortedVariants[sortedVariants.length - 1];
            }

            if (bestVariant.audioCodec !== activeVariant.audioCodec && bestVariant.id !== activeVariant.id) {
                // To safely cross AdaptationSet boundaries in Shaka, explicitly select the track
                this.shakaPlayer.configure({ preferredAudioCodecs: [bestVariant.audioCodec] });
                this.shakaPlayer.selectVariantTrack(bestVariant, false, 0); // false = don't clear buffer, smooth transition
                // Re-enable ABR so it can dynamically downgrade within that new codec family if needed
                this.shakaPlayer.configure({ abr: { enabled: true } });
            }
        } catch {
            // fail silently on abr checks
        }
    }

    forceQuality(quality) {
        if (!this.shakaInitialized || !this.shakaPlayer) return;

        try {
            if (quality === 'auto') {
                this.shakaPlayer.configure({
                    abr: { enabled: true },
                    preferredAudioCodecs: [],
                });
                return;
            }

            const variants = this.shakaPlayer.getVariantTracks();
            if (variants.length === 0) return;

            let bestVariant = variants[0];

            if (['SANA', 'LOWEST', 'LOW', 'NORMAL', 'HIGH'].includes(quality)) {
                const targetBandwidth = getQualityOption(quality).targetBandwidth;
                const aacVariants = variants.filter((v) => v.audioCodec && v.audioCodec.toLowerCase().includes('mp4a'));
                const searchVariants = aacVariants.length > 0 ? aacVariants : variants;

                let minDiff = Infinity;
                for (const variant of searchVariants) {
                    const bw = variant.audioBandwidth || variant.bandwidth;
                    const diff = Math.abs(bw - targetBandwidth);
                    if (diff < minDiff) {
                        minDiff = diff;
                        bestVariant = variant;
                    }
                }
            } else if (quality === 'LOSSLESS' || quality === 'HI_RES_LOSSLESS') {
                const flacVariants = variants.filter(
                    (v) => v.audioCodec && v.audioCodec.toLowerCase().includes('flac')
                );

                if (flacVariants.length > 0) {
                    if (quality === 'HI_RES_LOSSLESS') {
                        // Find highest quality FLAC
                        bestVariant = flacVariants.reduce((prev, current) => {
                            const prevBw = prev.audioBandwidth || prev.bandwidth || 0;
                            const currBw = current.audioBandwidth || current.bandwidth || 0;
                            return currBw > prevBw ? current : prev;
                        }, flacVariants[0]);
                    } else {
                        // Find standard lossless (lowest bandwidth FLAC, usually 16-bit 44.1kHz)
                        bestVariant = flacVariants.reduce((prev, current) => {
                            const prevBw = prev.audioBandwidth || prev.bandwidth || 0;
                            const currBw = current.audioBandwidth || current.bandwidth || 0;
                            return currBw < prevBw ? current : prev;
                        }, flacVariants[0]);
                    }
                } else {
                    // Fallback to highest overall
                    bestVariant = variants.reduce((prev, current) => {
                        const prevBw = prev.audioBandwidth || prev.bandwidth || 0;
                        const currBw = current.audioBandwidth || current.bandwidth || 0;
                        return currBw > prevBw ? current : prev;
                    }, variants[0]);
                }
            }

            this.shakaPlayer.configure({ abr: { enabled: false } });

            if (bestVariant.audioCodec) {
                this.shakaPlayer.configure({ preferredAudioCodecs: [bestVariant.audioCodec] });
            }
            this.shakaPlayer.selectVariantTrack(bestVariant, false, 0); // false = don't clear buffer, smooth transition
        } catch (e) {
            console.error('Failed to force quality', e);
        }
    }

    updateMediaSession(track) {
        const displayAlbum = getTrackDisplayAlbum(track);
        const coverId = getTrackPlayerArtwork(track);
        const trackTitle = getTrackTitle(track);

        // Force a refresh for picky Bluetooth systems by clearing metadata first
        MediaSession.setMetadata({})
            .finally(() =>
                MediaSession.setMetadata({
                    title: trackTitle || 'Unknown Title',
                    artist: getTrackArtists(track) || 'Unknown Artist',
                    album: displayAlbum?.title || 'Unknown Album',
                    artwork:
                        coverId && !isVideoArtwork(coverId)
                            ? [
                                  {
                                      src: this.api.getCoverUrl(coverId, '1280'),
                                      sizes: '1280x1280',
                                      type: 'image/jpeg',
                                  },
                              ]
                            : undefined,
                })
            )
            .catch(() => {})
            .finally(() => {
                this.updateMediaSessionPlaybackState();
                this.updateMediaSessionPositionState();
            });
    }

    updateMediaSessionPlaybackState() {
        const isPlaying = !this.activeElement.paused;
        void MediaSession.setPlaybackState({ playbackState: isPlaying ? 'playing' : 'paused' });

        // Start/stop Android foreground service to prevent background audio throttling
        this._updateBackgroundAudioService(isPlaying);
    }

    /**
     * On Android (Capacitor), start or stop the foreground service that keeps
     * the WebView alive so Web Audio EQ processing isn't throttled.
     */
    _updateBackgroundAudioService(isPlaying) {
        if (this._bgAudioPending) return;
        this._bgAudioPending = true;

        // Lazy-load Capacitor core; no-op on web/iOS
        void (async () => {
            try {
                const { Capacitor } = await import('@capacitor/core');
                if (Capacitor.getPlatform() !== 'android') return;
                const { registerPlugin } = await import('@capacitor/core');
                if (!this._bgAudioPlugin) {
                    this._bgAudioPlugin = registerPlugin('BackgroundAudio');
                }
                if (isPlaying) {
                    await this._bgAudioPlugin.start();
                } else {
                    await this._bgAudioPlugin.stop();
                }
            } catch {
                // Not running in Capacitor or plugin unavailable - ignore
            } finally {
                this._bgAudioPending = false;
            }
        })();
    }

    updateMediaSessionPositionState() {
        const el = this.activeElement;
        const duration = el.duration;

        if (!duration || isNaN(duration) || !isFinite(duration)) {
            return;
        }

        MediaSession.setPositionState({
            duration: duration,
            playbackRate: el.playbackRate || 1,
            position: Math.min(el.currentTime, duration),
        }).catch((error) => {
            console.log('Failed to update Media Session position:', error);
        });
    }

    async safePlay(element = this.activeElement) {
        try {
            await element.play();
            this.autoplayBlocked = false;
            return true;
        } catch (error) {
            if (error && (error.name === 'NotAllowedError' || error.name === 'AbortError')) {
                this.autoplayBlocked = true;
                return false;
            }
            throw error;
        }
    }

    async waitForCanPlayOrTimeout(element = this.activeElement, timeoutMs = 10000) {
        if (element.readyState >= 2) {
            return true;
        }

        return await new Promise((resolve, reject) => {
            const onCanPlay = () => {
                element.removeEventListener('canplay', onCanPlay);
                element.removeEventListener('error', onError);
                resolve(true);
            };
            const onError = (e) => {
                element.removeEventListener('canplay', onCanPlay);
                element.removeEventListener('error', onError);
                reject(e);
            };
            element.addEventListener('canplay', onCanPlay);
            element.addEventListener('error', onError);

            // Timeout after 10 seconds. Treat as autoplay blocked when backgrounded (esp. iOS PWA).
            setTimeout(() => {
                element.removeEventListener('canplay', onCanPlay);
                element.removeEventListener('error', onError);
                if (document.visibilityState === 'hidden' || (this.isIOS && this.isPwa)) {
                    this.autoplayBlocked = true;
                    resolve(false);
                    return;
                }
                reject(new Error('Timeout waiting for audio to load'));
            }, timeoutMs);
        });
    }

    // Sleep timer. 'duration' runs on the wall clock (it keeps counting while paused, like a bedside
    // timer); 'track' follows the media clock of whatever is playing. With fade on, the volume eases
    // down over the last stretch through sleepFadeGain, which applyReplayGain multiplies in.
    setSleepTimer(minutes) {
        const total = Math.max(1, minutes) * 60_000;
        this.startSleepTimer({ mode: 'duration', endTime: Date.now() + total, total });
    }

    setSleepTimerEndOfTrack() {
        const remaining = this.getTrackRemainingMs();
        if (remaining === null) return false;
        this.startSleepTimer({
            mode: 'track',
            total: Math.max(remaining, 1000),
            trackId: this.currentTrack?.id ?? null,
            lastRemaining: remaining,
        });
        return true;
    }

    extendSleepTimer(minutes) {
        const remaining = this.getSleepTimerRemainingMs();
        if (remaining === null) return;
        const total = remaining + minutes * 60_000;
        this.startSleepTimer({ mode: 'duration', endTime: Date.now() + total, total });
    }

    startSleepTimer(timer) {
        this.clearSleepTimer({ silent: true });
        this.sleepTimer = timer;
        this.sleepTimerInterval = setInterval(() => this.tickSleepTimer(), 250);
        this.tickSleepTimer();
    }

    clearSleepTimer({ finished = false, silent = false } = {}) {
        clearInterval(this.sleepTimerInterval);
        this.sleepTimerInterval = null;
        const wasActive = this.sleepTimer !== null;
        this.sleepTimer = null;
        if (this.sleepFadeGain !== 1) {
            this.sleepFadeGain = 1;
            this.applyReplayGain();
        }
        if (silent) return;
        this.updateSleepTimerUI();
        if (wasActive) window.dispatchEvent(new CustomEvent('sleep-timer-end', { detail: { finished } }));
    }

    // Called by the 'ended' handler: true when the timer was waiting for this end and playback must stop.
    consumeSleepTimerAtTrackEnd() {
        if (this.sleepTimer?.mode !== 'track') return false;
        this.clearSleepTimer({ finished: true });
        return true;
    }

    finishSleepTimer() {
        this.activeElement.pause();
        this.clearSleepTimer({ finished: true });
    }

    tickSleepTimer() {
        const timer = this.sleepTimer;
        if (!timer) return;
        const remaining = this.getSleepTimerRemainingMs();
        // End of track is finished only by the 'ended' handler (consumeSleepTimerAtTrackEnd): stopping
        // here could race the queued 'ended' event and let it start the next track.
        if (timer.mode === 'duration' && remaining <= 0) {
            this.finishSleepTimer();
            return;
        }
        const fadeWindow = Math.min(SLEEP_FADE_MS, timer.total * 0.4);
        const gain = sleepTimerSettings.isFadeEnabled() && remaining < fadeWindow ? (remaining / fadeWindow) ** 2 : 1;
        if (Math.abs(gain - this.sleepFadeGain) > 0.001 || (gain === 1 && this.sleepFadeGain !== 1)) {
            this.sleepFadeGain = gain;
            this.applyReplayGain();
        }
        this.updateSleepTimerUI();
    }

    getTrackRemainingMs() {
        const element = this.activeElement;
        if (!element || !Number.isFinite(element.duration) || element.duration <= 0) return null;
        return (Math.max(0, element.duration - element.currentTime) / (element.playbackRate || 1)) * 1000;
    }

    getSleepTimerRemainingMs() {
        const timer = this.sleepTimer;
        if (!timer) return null;
        if (timer.mode === 'track') {
            // End of track follows whatever is playing now. A new track refills the ring; while it
            // loads (no duration yet) the last known value holds instead of jumping.
            const remaining = this.getTrackRemainingMs();
            const trackId = this.currentTrack?.id ?? null;
            if (remaining !== null) {
                if (trackId !== timer.trackId) {
                    timer.trackId = trackId;
                    timer.total = Math.max(remaining, 1000);
                }
                timer.lastRemaining = remaining;
            }
            return timer.lastRemaining ?? timer.total;
        }
        return Math.max(0, timer.endTime - Date.now());
    }

    getSleepTimerRemaining() {
        const remaining = this.getSleepTimerRemainingMs();
        return remaining === null ? null : Math.ceil(remaining / 1000);
    }

    getSleepTimerState() {
        const timer = this.sleepTimer;
        if (!timer) return null;
        const remaining = this.getSleepTimerRemainingMs();
        return {
            mode: timer.mode,
            remaining,
            total: Math.max(timer.total, remaining),
            endsAt: Date.now() + remaining,
            fading: this.sleepFadeGain < 1,
        };
    }

    isSleepTimerActive() {
        return this.sleepTimer !== null;
    }

    updateSleepTimerUI() {
        const state = this.getSleepTimerState();
        const label = state ? `Sleep timer, ${describeSleepRemaining(state.remaining)} left` : 'Sleep timer';
        for (const id of ['sleep-timer-btn', 'sleep-timer-btn-desktop']) {
            const button = document.getElementById(id);
            if (!button) continue;
            button.classList.toggle('is-sleep-active', Boolean(state));
            // Idle keeps the last value so the ring fades out where it stood instead of sweeping back to full.
            if (state) button.style.setProperty('--sleep-left', (state.remaining / state.total).toFixed(4));
            if (button.title !== label) {
                button.title = label;
                button.setAttribute('aria-label', label);
            }
        }
        window.dispatchEvent(new CustomEvent('sleep-timer-tick', { detail: state }));
    }
}
