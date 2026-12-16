import { openSpicyLyricsPopup } from './spicy-lyrics-popup.js';
import { mountSpicyDynamicBackground } from './spicy-dynamic-background.js';
import { loadEdgeLight } from './edge-light.js';
import { buildNowPlayingPanelModel, normalizeSourceContext, resolveArtwork } from './now-playing-panel-model.js';
import { clearLyricsContainerSync, renderLyricsInContainer, renderLyricsInNowPanel } from './lyrics.js';
import { bindIconMotion } from './player-icon-motion.js';
import { getSpicyLyricsSetting } from './spicy-lyrics-settings.js';
import { setArtworkSource } from './artwork-media.js';
import { createTrackSaveIconHTML } from './track-save-ui.js';
import { escapeHtml, getTrackArtists, getTrackTitle, REPEAT_MODE } from './utils.js';
import { copyShareLink } from './share.js';
import { isVideoArtwork, renderArtworkElement } from './animated-artwork.js';
import { navigate } from './router.js';
import { showNotification } from './downloads.js';
import { db } from './db.js';
import { syncManager } from './accounts/pocketbase.js';
import { audioContextManager } from './audio-context.js';
import { listeningTracker } from './listening-tracker.js';
import { getShuffleMode, setShuffleMode } from './recommendation-settings.js';
import { canvasSettings } from './canvas-settings.js';
import { getTrackDisplayAlbum, getTrackPlayerArtwork } from './track-versions.js';
import { crossfadeSettings, gaplessPlaybackSettings, nowPlayingPanelSettings } from './storage.js';
import { keyboardShortcuts, matchesShortcut } from './keyboard-shortcuts.js';
import ICON_CHEVRON_RIGHT from '!lucide/chevron-right.svg?svg&icon';
import ICON_ELLIPSIS from '!lucide/ellipsis.svg?svg&icon';
import ICON_GRIP_VERTICAL from '!lucide/grip-vertical.svg?svg&icon';
import ICON_HEART from '!lucide/heart.svg?svg&icon';
import ICON_HISTORY from '!lucide/history.svg?svg&icon';
import ICON_INFINITY from '!lucide/infinity.svg?svg&icon';
import ICON_LIST_MUSIC from '!lucide/list-music.svg?svg&icon';
import ICON_PICTURE_IN_PICTURE from '!lucide/picture-in-picture.svg?svg&icon';
import ICON_PAUSE from '!lucide/pause.svg?svg&icon';
import ICON_PLAY from '!lucide/play.svg?svg&icon';
import ICON_REPEAT from '!lucide/repeat.svg?svg&icon';
import ICON_SEARCH from '!lucide/search.svg?svg&icon';
import ICON_SHARE from '!lucide/share-2.svg?svg&icon';
import ICON_SHUFFLE from '!lucide/shuffle.svg?svg&icon';
import ICON_SKIP_BACK from '!lucide/skip-back.svg?svg&icon';
import ICON_SKIP_FORWARD from '!lucide/skip-forward.svg?svg&icon';
import ICON_SPARKLES from '!lucide/sparkles.svg?svg&icon';
import ICON_SLIDERS_HORIZONTAL from '!lucide/sliders-horizontal.svg?svg&icon';
import ICON_TRASH from '!lucide/trash-2.svg?svg&icon';
import ICON_CLOSE from '!lucide/x.svg?svg&icon';

const DESKTOP_PANEL_QUERY = '(min-width: 769px)';
const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';
const CANVAS_LOAD_TIMEOUT = 20000;
const CANVAS_LOAD_RETRY_LIMIT = 2;
const CANVAS_RETRY_DELAY = 240;
const TRACK_FADE_OUT_DURATION = 180;
const TRACK_ARTWORK_FADE_DURATION = 520;
const QUEUE_OPEN_DURATION = 360;
const QUEUE_CLOSE_DURATION = 360;
const QUEUE_COVER_DURATION = 360;
const QUEUE_ROW_EXIT_DURATION = 190;
const QUEUE_ROW_EXIT_STAGGER = 28;
const QUEUE_ROW_RECONCILE_DURATION = 240;
const QUEUE_ROW_RECONCILE_STAGGER = 18;
const QUEUE_ROW_INSERT_STAGGER = 44;
const QUEUE_ROW_ARTWORK_DURATION = 280;
const QUEUE_ROW_MAX_STAGGER = 8;
const HISTORY_INITIAL_RENDER_COUNT = 32;
const HISTORY_RENDER_BATCH = 24;
const QUEUE_EASE_OUT = 'cubic-bezier(0.23, 1, 0.32, 1)';
const QUEUE_EASE_IN_OUT = 'cubic-bezier(0.77, 0, 0.175, 1)';
const MISSING_BIOGRAPHY = 'No biography is available for this artist yet.';
// Lyrics card controls from Spicy Lyrics' Icons.ts (OpenPage, CardExpand, CardToggle).
const spicyIcon = (body) => (size) =>
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const ICON_LYRICS_OPEN_PAGE = spicyIcon(
    '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M15 4v16"/><path class="spicy-icon-nudge" d="M11.5 12H6.5m2.5-2.5L6.5 12 9 14.5"/>'
);
const ICON_LYRICS_CARD_EXPAND = (size) =>
    `<span class="spicy-icon-stack">${spicyIcon(
        '<path d="M6 3.5h12"/><path d="M6 20.5h12"/><path d="M12 10.5v-4m-2.5 2.5L12 6.5l2.5 2.5"/><path d="M12 13.5v4m-2.5-2.5 2.5 2.5 2.5-2.5"/>'
    )(size)}${spicyIcon(
        '<path d="M6 3.5h12"/><path d="M6 20.5h12"/><path d="M12 6.5v4m-2.5-2.5 2.5 2.5 2.5-2.5"/><path d="M12 17.5v-4m-2.5 2.5 2.5-2.5 2.5 2.5"/>'
    )(size)}</span>`;
const ICON_LYRICS_SYNC = spicyIcon(
    '<path d="M20 11a8 8 0 0 0-14.3-4.5L4 8"/><path d="M4 4v4h4"/><path d="M4 13a8 8 0 0 0 14.3 4.5L20 16"/><path d="M20 20v-4h-4"/>'
);
const ICON_LYRICS_CARD_TOGGLE = spicyIcon('<path d="m6 15 6-6 6 6"/>');

function scaleMorphBorderRadius(borderRadius, scaleX, scaleY) {
    const value = String(borderRadius || '').trim();
    if (!value) return '0px';
    const [horizontalPart, verticalPart = horizontalPart] = value.split('/').map((part) => part.trim());
    const parsePart = (part) => {
        const values = part.split(/\s+/).map((item) => Number.parseFloat(item));
        return values.every(Number.isFinite) ? values : null;
    };
    const horizontal = parsePart(horizontalPart);
    const vertical = parsePart(verticalPart);
    if (!horizontal || !vertical) return value;
    const safeScaleX = Math.abs(scaleX) || 1;
    const safeScaleY = Math.abs(scaleY) || 1;
    return `${horizontal.map((radius) => `${radius / safeScaleX}px`).join(' ')} / ${vertical
        .map((radius) => `${radius / safeScaleY}px`)
        .join(' ')}`;
}

function icon(name, size = 20) {
    const icons = {
        'chevron-right': ICON_CHEVRON_RIGHT,
        ellipsis: ICON_ELLIPSIS,
        grip: ICON_GRIP_VERTICAL,
        heart: ICON_HEART,
        history: ICON_HISTORY,
        infinity: ICON_INFINITY,
        'list-music': ICON_LIST_MUSIC,
        pause: ICON_PAUSE,
        play: ICON_PLAY,
        repeat: ICON_REPEAT,
        search: ICON_SEARCH,
        'share-2': ICON_SHARE,
        shuffle: ICON_SHUFFLE,
        'skip-back': ICON_SKIP_BACK,
        'skip-forward': ICON_SKIP_FORWARD,
        sparkles: ICON_SPARKLES,
        sliders: ICON_SLIDERS_HORIZONTAL,
        trash: ICON_TRASH,
        x: ICON_CLOSE,
        'lyrics-open-page': ICON_LYRICS_OPEN_PAGE,
        'lyrics-card-expand': ICON_LYRICS_CARD_EXPAND,
        'lyrics-card-toggle': ICON_LYRICS_CARD_TOGGLE,
        'lyrics-sync': ICON_LYRICS_SYNC,
        'lyrics-popup': ICON_PICTURE_IN_PICTURE,
    };
    return icons[name]?.(size) || '';
}

function formatStreams(value) {
    const streams = Math.max(0, Number(value) || 0);
    return `${new Intl.NumberFormat().format(streams)} total ${streams === 1 ? 'stream' : 'streams'} in Monochrome`;
}

function formatTourDate(value) {
    const date = new Date(`${value}T12:00:00`);
    if (Number.isNaN(date.getTime())) return { month: '', day: value };
    return {
        month: new Intl.DateTimeFormat(undefined, { month: 'short' }).format(date),
        day: new Intl.DateTimeFormat(undefined, { day: 'numeric' }).format(date),
    };
}

export class NowPlayingPanel {
    constructor({ player, api, ui, lyricsManager }) {
        this.player = player;
        this.api = api;
        this.ui = ui;
        this.lyricsManager = lyricsManager;
        this.root = document.getElementById('now-playing-panel');
        this.content = this.root?.querySelector('.now-playing-panel-scroll');
        this.headerSlot = this.root?.querySelector('.now-playing-panel-header-slot');
        this.queueLayer = this.root?.querySelector('.now-playing-panel-queue-layer') || null;
        if (this.root && !this.queueLayer) {
            this.queueLayer = document.createElement('div');
            this.queueLayer.className = 'now-playing-panel-queue-layer';
            this.queueLayer.hidden = true;
            this.queueLayer.setAttribute('aria-hidden', 'true');
            this.root.append(this.queueLayer);
        }
        this.reopenButton = document.getElementById('now-playing-panel-reopen');
        this.resizer = this.root?.querySelector('.now-playing-panel-resizer');
        this.scrollbar = this.root?.querySelector('.now-playing-panel-scrollbar');
        this.scrollbarThumb = this.root?.querySelector('.now-playing-panel-scrollbar-thumb');
        this.sourceContext = normalizeSourceContext(player?.sourceContext);
        this.queueRenderSignature = this.getQueueRenderSignature();
        this.currentTrack = player?.currentTrack || null;
        this.currentTrackQueueIndex = Number(player?.currentQueueIndex ?? -1);
        this.queueChangeInfo = null;
        this.model = null;
        this.renderController = null;
        this.expandedLyrics = false;
        this.collapsedLyrics = false;
        this.lyricsViewTransition = null;
        this.canvasExpanded = false;
        this.canvasEnabled = canvasSettings.isEnabled();
        this.canvasBackgroundSource = canvasSettings.getBackgroundSource();
        this.canvasPauseBehavior = canvasSettings.getPauseBehavior();
        this.scrollByTrack = new Map();
        this.activeView = 'now-playing';
        this.queueView = 'up-next';
        this.queueHistory = [];
        this.historyItems = [];
        this.historyLoading = false;
        this.historyLoaded = false;
        this.historyError = false;
        this.historyLoadToken = 0;
        this.historySearchQuery = '';
        this.historyVisibleCount = HISTORY_INITIAL_RENDER_COUNT;
        this.historyRevealedKeys = new Set();
        this.historyRevealObserver = null;
        this.historyPaginationObserver = null;
        this.queueTabAnimation = null;
        this.queueViewScroll = { 'up-next': 0, history: 0 };
        this.queueSessionKey = this.getQueueSessionKey();
        this.transitionMenuOpen = false;
        this.manuallyQueuedTracks = new Map();
        this.queueMotionReason = null;
        this.queueInsertionInfo = null;
        this.queueRowMotionKeySequence = 0;
        this.queueDragIndex = null;
        this.queueDropTarget = null;
        this.queueViewTimer = null;
        this.queueTransitionCloseTimer = null;
        this.queueTransitionChangeTimer = null;
        this.queueCrossfadeAnimationTimer = null;
        this.queueTransitionToken = 0;
        this.queueTransition = null;
        this.queueCoverAnimation = null;
        this.queueCoverMorph = null;
        this.queueCanvasStage = null;
        this.queueCanvasAnimation = null;
        this.queueCoverTarget = null;
        this.queueCoverClosingTarget = null;
        this.queueCoverSourceElement = null;
        this.queueLayerAnimation = null;
        this.queueOpeningScheduled = false;
        this.queueLayerRefreshPending = false;
        this.queueOpeningSignature = null;
        this.queueRowsStatic = false;
        this.queueListAnimation = null;
        this.queueListAnimationToken = 0;
        this.queueRowReflowActive = false;
        this.queueRowReflowToken = 0;
        this.queueRowReflowTimer = null;
        this.queueRowReflowPending = null;
        this.queueRowReflowAnimations = [];
        this.queueAdvanceArtworkAnimation = null;
        this.queueAdvanceArtworkTarget = null;
        this.queueAdvanceArtworkMorph = null;
        this.queueAdvanceArtworkPreview = null;
        this.queueAdvanceArtworkContainer = null;
        this.nowPlayingNeedsRender = false;
        this.background = this.root
            ? mountSpicyDynamicBackground(this.root, {
                  className: 'now-playing-panel-spicy-bg',
                  foregroundClassName: 'now-playing-panel-top-bg',
              })
            : null;
        this.desktopMedia = matchMedia(DESKTOP_PANEL_QUERY);
        this.desktopOpenState = nowPlayingPanelSettings.isOpen();
        this.isOpen = this.desktopMedia.matches && this.desktopOpenState;
        this.fullscreenOverlay = document.getElementById('fullscreen-cover-overlay');
        this.fullscreenObserver = null;
        this.fullscreenVisible = false;
        this.canvasMedia = null;
        this.canvasStage = null;
        this.canvasVisibilityObserver = null;
        this.canvasLoadTimer = null;
        this.canvasLoadRetryCount = 0;
        this.canvasRetryTimer = null;
        this.canvasRetryCount = 0;
        this.canvasPlaybackElement = null;
        this.scrollResizeObserver = null;
        this.reducedMotionMedia = matchMedia(REDUCED_MOTION_QUERY);
        this.background?.connectPlayback?.({
            getElement: () => this.player?.activeElement,
            getAnalyser: () => audioContextManager.getAnalyser(),
        });
        this.boundSpicySettingsChanged = (event) => {
            if (
                ['motionArtwork', 'canvasPreference', 'motionOnStage', 'releaseYear', 'groupedControls'].includes(
                    event.detail?.key
                )
            ) {
                if (this.isOpen) void this.render({ preserveScroll: true });
                else this.nowPlayingNeedsRender = true;
            }
        };
        window.addEventListener('spicy-lyrics-settings-changed', this.boundSpicySettingsChanged);
        this.boundTrackChanged = (event) => {
            const nextTrack = event.detail?.track || null;
            const nextQueueIndex = Number(this.player?.currentQueueIndex ?? -1);
            const sameTrack =
                nextTrack?.id != null &&
                this.currentTrack?.id != null &&
                String(nextTrack.id) === String(this.currentTrack.id) &&
                nextQueueIndex === this.currentTrackQueueIndex;
            if (!sameTrack && this.currentTrack) this.recordQueueHistory(this.currentTrack);
            if (!sameTrack && nextTrack?.id != null) this.manuallyQueuedTracks.delete(String(nextTrack.id));
            this.currentTrack = nextTrack;
            this.currentTrackQueueIndex = nextQueueIndex;
            if (sameTrack) {
                this.syncPlaybackElement();
                this.syncCanvasPlayback();
                return;
            }
            if (this.activeView === 'queue') this.nowPlayingNeedsRender = true;
            this.queueRenderSignature = this.getQueueRenderSignature();
            if (this.activeView === 'queue') {
                this.queueMotionReason = 'advance';
                this.renderQueueControls({ preserveScroll: true });
                this.cleanupMedia();
                this.queueCanvasStage = null;
                void this.background?.setSource(nextTrack ? resolveArtwork(nextTrack, this.api).staticSrc : '', {
                    deferToVideo: false,
                });
            }
            this.canvasExpanded = false;
            void this.render({
                preserveScroll: this.activeView === 'queue',
                skipQueueRender: this.activeView === 'queue',
            });
        };
        this.boundCanvasChanged = (event) => {
            if (String(event.detail?.trackId) !== String(this.currentTrack?.id)) return;
            Object.assign(this.currentTrack, event.detail?.track || {});
            if (this.activeView === 'queue') this.nowPlayingNeedsRender = true;
            void this.render({ preserveScroll: true, skipQueueRender: this.activeView === 'queue' });
        };
        this.boundQueueChanged = (event) => {
            const nextSourceContext = normalizeSourceContext(event.detail?.sourceContext || this.player?.sourceContext);
            const nextCurrentIndex = Number(event.detail?.currentIndex ?? this.player?.currentQueueIndex ?? -1);
            const queueChangeInfo = event.detail?.queueChange || null;
            this.queueChangeInfo = this.activeView === 'queue' ? queueChangeInfo : null;
            const nextQueueSessionKey = this.getQueueSessionKey(event.detail, nextSourceContext);
            if (nextQueueSessionKey !== this.queueSessionKey) {
                this.queueSessionKey = nextQueueSessionKey;
                this.queueHistory = [];
                this.manuallyQueuedTracks.clear();
            }
            const nextSignature = this.getQueueRenderSignature(event.detail, nextSourceContext);
            if (nextSignature === this.queueRenderSignature && queueChangeInfo?.type !== 'reorder') {
                this.currentTrackQueueIndex = nextCurrentIndex;
                this.queueChangeInfo = null;
                return;
            }
            this.queueRenderSignature = nextSignature;
            const sourceChanged =
                nextSourceContext?.label !== this.sourceContext?.label ||
                nextSourceContext?.href !== this.sourceContext?.href;
            this.sourceContext = nextSourceContext;
            const nextQueue = event.detail?.queue || this.player?.getCurrentQueue?.() || [];
            const nextCurrentTrack = nextQueue[nextCurrentIndex];
            const currentTrackChanged =
                nextCurrentTrack?.id != null &&
                this.currentTrack?.id != null &&
                (String(nextCurrentTrack.id) !== String(this.currentTrack.id) ||
                    (queueChangeInfo?.type === 'advance' && nextCurrentIndex !== this.currentTrackQueueIndex));
            const queueChangeMotion = {
                advance: 'advance',
                insert: 'insert',
                remove: 'remove',
                clear: 'clear',
                reorder: 'reorder',
            }[queueChangeInfo?.type];
            if (currentTrackChanged) this.queueMotionReason = 'advance';
            else if (!this.queueMotionReason) this.queueMotionReason = queueChangeMotion || 'refresh';
            // playTrackFromQueue publishes the queue index before the matching track event.
            // Wait for that event so the queue never renders once with the previous Now Playing item.
            if (currentTrackChanged) return;
            this.currentTrackQueueIndex = nextCurrentIndex;
            if (this.activeView === 'queue') {
                this.renderQueueControls({ preserveScroll: true });
                return;
            }
            // Now Playing only shows the queue's source; tracks appended by endless playback must not rebuild it.
            if (sourceChanged) void this.render({ preserveScroll: true });
        };
        this.boundRepeatChanged = () => {
            this.syncQueueLoopButton({ animate: true });
            this.syncEndlessButton();
        };
        this.boundQueueTracksAdded = (event) => {
            const mode = event.detail?.mode === 'next' ? 'next' : 'queue';
            const tracks = event.detail?.tracks || [];
            const index = Number(event.detail?.index);
            for (const track of tracks) {
                if (track?.id != null) this.manuallyQueuedTracks.set(String(track.id), mode);
            }
            this.queueInsertionInfo = {
                mode,
                count: tracks.length,
                ...(Number.isInteger(index) ? { index } : {}),
            };
            this.queueMotionReason = 'insert';
        };
        this.boundMetadataChanged = (event) => {
            const currentTrackChanged =
                event.type === 'track-metadata-updated' &&
                String(event.detail?.trackId) === String(this.currentTrack?.id);
            const currentArtistChanged =
                event.type === 'artist-metadata-updated' &&
                this.model?.artists?.some((artist) => String(artist.id) === String(event.detail?.artistId));
            if (!currentTrackChanged && !currentArtistChanged) return;
            if (currentTrackChanged) {
                Object.assign(this.currentTrack, event.detail.track || {});
                if (this.activeView === 'queue') this.nowPlayingNeedsRender = true;
            }
            if (this.activeView === 'queue') this.nowPlayingNeedsRender = true;
            void this.render({ preserveScroll: true, skipQueueRender: this.activeView === 'queue' });
        };
        this.boundDesktopViewportChanged = (event) => {
            this.setOpen(this.activeView === 'queue' ? true : event.matches ? this.desktopOpenState : false, {
                restoreFocus: false,
                preserveDesktopState: true,
            });
        };
        this.boundListeningChanged = () => {
            queueMicrotask(() => this.syncArtistStreamCount());
        };
        this.boundPanelScroll = () => {
            if (!this.expandedLyrics && this.currentTrack?.id != null)
                this.scrollByTrack.set(String(this.currentTrack.id), this.content.scrollTop);
            this.syncScrolled();
            this.updateScrollbar();
        };
        this.boundQueueScroll = (event) => {
            const queueView = event.target.closest?.('.now-playing-panel-queue-view');
            if (queueView) queueView.classList.toggle('is-scrolled', queueView.scrollTop > 8);
        };
        this.boundVisibilityChanged = () => this.syncPanelActivity();
        this.boundReducedMotionChanged = () => {
            if (this.reducedMotionMedia.matches) this.cancelQueueRowReflow();
            void this.render({ preserveScroll: true });
        };
        this.boundPlaybackChanged = (event) => {
            if (event?.type === 'play') this.canvasRetryCount = 0;
            this.syncCanvasPlayback();
            this.syncQueuePlaybackIndicator();
            this.syncQueuePlaybackButtons();
        };
        this.boundCanvasPlaybackInterrupted = () => {
            if (!this.shouldCanvasPlay()) return;
            window.clearTimeout(this.canvasRetryTimer);
            const delay = CANVAS_RETRY_DELAY * 2 ** Math.min(this.canvasRetryCount, 4);
            this.canvasRetryCount += 1;
            this.canvasRetryTimer = window.setTimeout(() => this.syncCanvasPlayback(), delay);
        };
        this.boundCanvasPlaybackStarted = () => {
            window.clearTimeout(this.canvasRetryTimer);
            this.canvasRetryTimer = null;
            this.canvasRetryCount = 0;
            this.syncCanvasPlayback();
        };
        this.boundCanvasPreferenceChanged = (event) => {
            this.canvasEnabled = event.detail?.enabled ?? canvasSettings.isEnabled();
            this.canvasExpanded = false;
            this.canvasHandoff = true;
            void this.render({ preserveScroll: true }).finally(() => {
                this.canvasHandoff = false;
                this.content?.querySelector('.now-playing-panel-cover')?.classList.add('is-canvas-handoff');
            });
        };
        this.boundCanvasBackgroundSourceChanged = () => {
            this.canvasBackgroundSource = canvasSettings.getBackgroundSource();
            if (this.model) {
                void this.background?.setSource(this.model.artwork.staticSrc, {
                    deferToVideo:
                        this.canvasBackgroundSource === 'canvas' &&
                        this.canvasEnabled &&
                        this.model.artwork.isVideo &&
                        (!this.model.artwork.isMotion || getSpicyLyricsSetting('motionOnStage') === 'true') &&
                        !this.expandedLyrics &&
                        !this.reducedMotionMedia.matches,
                });
            }
            this.syncCanvasPlayback();
        };
        this.boundCanvasPauseBehaviorChanged = () => {
            this.canvasPauseBehavior = canvasSettings.getPauseBehavior();
            this.syncCanvasPlayback();
        };
        this.init();
    }

    init() {
        if (!this.root || !this.content) return;
        this.root.dataset.initialized = 'true';
        this.setOpen(this.isOpen, { restoreFocus: false, preserveDesktopState: true });
        this.root.addEventListener('click', (event) => this.handleClick(event));
        this.root.addEventListener('input', (event) => this.handleInput(event));
        this.root.addEventListener('dragstart', (event) => {
            const row = event.target.closest('.queue-track-row[data-queue-index]');
            if (!row || row.dataset.draggable !== 'true') return;
            this.queueDragIndex = Number(row.dataset.queueIndex);
            row.classList.add('is-dragging');
            this.root.classList.add('is-queue-dragging');
            if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
            event.dataTransfer?.setData('text/plain', String(this.queueDragIndex));
            event.dataTransfer?.setDragImage(row, row.clientWidth - 20, row.clientHeight / 2);
        });
        const queueDragRowAt = (event) => {
            const row = event.target.closest('.queue-track-row[data-queue-index]');
            if (row) return row;
            const view = event.target.closest('.now-playing-panel-queue-view');
            const rows = view?.querySelectorAll('.queue-track-list .queue-track-row[data-queue-index]');
            const first = rows?.[0];
            const last = rows?.[rows.length - 1];
            if (first && event.clientY < first.getBoundingClientRect().top) return first;
            return last && event.clientY >= last.getBoundingClientRect().bottom ? last : null;
        };
        this.root.addEventListener('dragover', (event) => {
            const row = queueDragRowAt(event);
            if (!row || this.queueDragIndex == null) return;
            event.preventDefault();
            if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
            if (this.queueDropTarget && this.queueDropTarget !== row) {
                this.queueDropTarget.classList.remove('is-drop-target');
                delete this.queueDropTarget.dataset.dropPosition;
            }
            const rect = row.getBoundingClientRect();
            row.dataset.dropPosition = event.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
            let toIndex = Number(row.dataset.queueIndex) + (row.dataset.dropPosition === 'after' ? 1 : 0);
            if (this.queueDragIndex < toIndex) toIndex -= 1;
            row.classList.toggle('is-drop-target', toIndex !== this.queueDragIndex);
            this.queueDropTarget = row;
        });
        this.root.addEventListener('drop', async (event) => {
            const row = queueDragRowAt(event);
            if (!row || this.queueDragIndex == null) return;
            event.preventDefault();
            const fromIndex = this.queueDragIndex;
            const queueLength = this.player?.getCurrentQueue?.().length || 0;
            const rect = row.getBoundingClientRect();
            let toIndex = Number(row.dataset.queueIndex) + (event.clientY >= rect.top + rect.height / 2 ? 1 : 0);
            if (fromIndex < toIndex) toIndex -= 1;
            toIndex = Math.max(0, Math.min(queueLength - 1, toIndex));
            this.queueMotionReason = 'reorder';
            this.cleanupQueueDrag();
            if (fromIndex !== toIndex) await this.player?.moveInQueue?.(fromIndex, toIndex);
        });
        this.root.addEventListener('dragend', () => this.cleanupQueueDrag());
        this.root.addEventListener('contextmenu', (event) => this.handleContextMenu(event));
        this.root.addEventListener('keydown', (event) => this.handleKeydown(event));
        this.reopenButton?.addEventListener('click', () => this.setOpen(true));
        this.content.addEventListener('scroll', this.boundPanelScroll, { passive: true });
        this.queueLayer?.addEventListener('scroll', this.boundQueueScroll, { passive: true, capture: true });
        if (typeof ResizeObserver !== 'undefined') {
            this.scrollResizeObserver = new ResizeObserver(() => this.updateScrollbar());
            this.scrollResizeObserver.observe(this.content);
        }
        this.setupResize();
        this.setupFullscreenVisibility();
        this.desktopMedia.addEventListener?.('change', this.boundDesktopViewportChanged);
        this.reducedMotionMedia.addEventListener?.('change', this.boundReducedMotionChanged);
        document.addEventListener('visibilitychange', this.boundVisibilityChanged);
        window.addEventListener('player-track-changed', this.boundTrackChanged);
        window.addEventListener('player-canvas-changed', this.boundCanvasChanged);
        window.addEventListener('canvas-playback-preference-changed', this.boundCanvasPreferenceChanged);
        window.addEventListener('canvas-background-source-changed', this.boundCanvasBackgroundSourceChanged);
        window.addEventListener('canvas-pause-behavior-changed', this.boundCanvasPauseBehaviorChanged);
        window.addEventListener('player-queue-changed', this.boundQueueChanged);
        window.addEventListener('player-repeat-changed', this.boundRepeatChanged);
        window.addEventListener('autoplay-state-changed', this.boundTransitionChanged);
        window.addEventListener('radio-state-changed', this.boundTransitionChanged);
        window.addEventListener('queue-tracks-added', this.boundQueueTracksAdded);
        window.addEventListener('track-metadata-updated', this.boundMetadataChanged);
        window.addEventListener('artist-metadata-updated', this.boundMetadataChanged);
        window.addEventListener('listening-data-updated', this.boundListeningChanged);
        this.syncPlaybackElement();
        void this.render();
    }

    setOpen(open, { restoreFocus = true, preserveDesktopState = false } = {}) {
        if (!open && this.activeView === 'queue') {
            this.closeQueue();
            return;
        }
        if (!open) this.cancelLyricsTransition();
        const desktopAvailable = this.desktopMedia.matches;
        const queueAvailable = this.activeView === 'queue';
        const panelAvailable = desktopAvailable || queueAvailable;
        if (!preserveDesktopState && desktopAvailable) {
            this.desktopOpenState = Boolean(open);
            nowPlayingPanelSettings.setOpen(this.desktopOpenState);
        }
        this.isOpen = panelAvailable && Boolean(open);
        this.root.classList.toggle('is-closed', !this.isOpen);
        this.root.setAttribute('aria-hidden', String(!this.isOpen));
        this.content.inert = !this.isOpen;
        this.resizer.inert = !this.isOpen;
        this.syncLyricsButtonState();
        this.syncQueueLayerState();
        this.reopenButton?.classList.toggle('is-visible', desktopAvailable && !this.isOpen && !queueAvailable);
        this.reopenButton?.setAttribute('aria-expanded', String(this.isOpen));
        document.body.classList.toggle('now-playing-panel-closed', desktopAvailable && !this.isOpen);
        this.root.setAttribute('role', queueAvailable ? 'dialog' : 'complementary');
        if (queueAvailable) this.root.setAttribute('aria-modal', 'true');
        else this.root.removeAttribute('aria-modal');
        this.syncFullscreenVisibility();
        this.syncPanelActivity();
        if (this.isOpen && restoreFocus) {
            requestAnimationFrame(() =>
                this.root
                    .querySelector(this.activeView === 'queue' ? '.queue-close-button' : '.now-playing-panel-close')
                    ?.focus({ preventScroll: true })
            );
        } else if (desktopAvailable && restoreFocus) {
            requestAnimationFrame(() => this.reopenButton?.focus({ preventScroll: true }));
        }
    }

    async openLyrics() {
        if (!this.root || !this.currentTrack) return false;
        if (this.lyricsViewTransition?.expanded ?? this.expandedLyrics) {
            this.setExpandedLyrics(false);
            return true;
        }
        if (!this.desktopMedia.matches) {
            await this.ui?.openCurrentTrackFullscreen?.();
            return true;
        }

        if (this.activeView === 'queue') {
            this.closeQueue();
            if (this.activeView === 'queue') {
                await new Promise((resolve) => {
                    const observer = new MutationObserver(() => {
                        if (this.activeView !== 'queue') {
                            observer.disconnect();
                            resolve();
                        }
                    });
                    observer.observe(this.root, { attributes: true, attributeFilter: ['class'] });
                    window.setTimeout(() => {
                        observer.disconnect();
                        resolve();
                    }, QUEUE_CLOSE_DURATION + 100);
                });
            }
        }

        this.setExpandedLyrics(true);
        return true;
    }

    syncQueueLayerState() {
        if (!this.queueLayer) return;
        const isQueue = this.activeView === 'queue';
        const isVisible = isQueue && this.queueLayer.classList.contains('is-visible');
        this.queueLayer.inert = !isVisible;
        this.queueLayer.setAttribute('aria-hidden', String(!isQueue));
    }

    setupFullscreenVisibility() {
        if (!this.fullscreenOverlay) return;
        this.fullscreenObserver = new MutationObserver(() => this.syncFullscreenVisibility());
        this.fullscreenObserver.observe(this.fullscreenOverlay, {
            attributes: true,
            attributeFilter: ['class', 'style'],
        });
        this.syncFullscreenVisibility();
    }

    syncFullscreenVisibility() {
        const fullscreenVisible = Boolean(
            this.fullscreenOverlay && getComputedStyle(this.fullscreenOverlay).display !== 'none'
        );
        this.fullscreenVisible = fullscreenVisible;
        const fullscreenBlocksPanel = fullscreenVisible && this.activeView !== 'queue';
        this.root.classList.toggle('is-fullscreen-hidden', fullscreenBlocksPanel);
        this.root.setAttribute('aria-hidden', String(!this.isOpen || fullscreenBlocksPanel));
        this.content.inert = !this.isOpen || fullscreenBlocksPanel;
        if (this.headerSlot) this.headerSlot.inert = this.content.inert;
        this.resizer.inert = !this.isOpen || fullscreenBlocksPanel;
        if (this.reopenButton) this.reopenButton.hidden = fullscreenVisible || !this.desktopMedia.matches;
        this.syncPanelActivity();
    }

    // The header lives outside the scroller (as in Spotify's Now Playing view), so the scroller can be
    // masked without touching it.
    // New content can reset the scroll position without a scroll event, which would leave the
    // scrolled look (header push and fade) on a panel that is back at the top.
    syncScrolled() {
        const scrolled = Boolean(this.content) && this.content.scrollTop > 0;
        this.root.classList.toggle('is-scrolled', scrolled);
        this.background?.setForegroundActive?.(scrolled && !this.expandedLyrics);
    }

    syncHeader() {
        const header = this.content?.querySelector(':scope > .now-playing-panel-header');
        if (header && this.headerSlot) this.headerSlot.replaceChildren(header);
        bindIconMotion(header?.querySelector('.now-playing-panel-open-queue'), '#queue-btn');
    }

    syncPlaybackElement() {
        const nextElement = this.player?.activeElement || null;
        if (nextElement === this.canvasPlaybackElement) return;
        this.canvasPlaybackElement?.removeEventListener('play', this.boundPlaybackChanged);
        this.canvasPlaybackElement?.removeEventListener('pause', this.boundPlaybackChanged);
        this.canvasPlaybackElement = nextElement;
        this.canvasPlaybackElement?.addEventListener('play', this.boundPlaybackChanged);
        this.canvasPlaybackElement?.addEventListener('pause', this.boundPlaybackChanged);
    }

    // The collapsed rail's edge light is lit by colours extracted from the artwork.
    syncEdgeLight(src) {
        if (!this.reopenButton || src === this.edgeLightSource) return;
        this.edgeLightSource = src;
        const apply = (value) => {
            if (this.edgeLightSource === src) this.reopenButton.style.setProperty('--reopen-light', value);
        };
        if (!src) {
            apply('none');
            return;
        }
        // Artwork the canvas can't read (no CORS) still lights the rail, just unsampled.
        loadEdgeLight(src).then(apply, () => apply(`url("${src}")`));
    }

    syncPanelActivity() {
        const active = this.isOpen && !this.fullscreenVisible && !document.hidden;
        this.background?.setActive?.(active);
        this.syncCanvasPlayback();
    }

    setupResize() {
        if (!this.resizer) return;
        let resizing = false;
        const setWidth = (width) => {
            const safeWidth = Math.max(360, Math.min(520, width));
            document.documentElement.style.setProperty('--now-playing-panel-width', `${safeWidth}px`);
            this.resizer.setAttribute('aria-valuenow', String(Math.round(safeWidth)));
        };
        const move = (event) => {
            if (!resizing) return;
            setWidth(window.innerWidth - event.clientX);
        };
        const stop = () => {
            if (!resizing) return;
            resizing = false;
            document.body.classList.remove('now-playing-panel-resizing');
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', stop);
        };
        this.resizer.addEventListener('pointerdown', (event) => {
            if (!this.desktopMedia.matches) return;
            event.preventDefault();
            resizing = true;
            this.resizer.setPointerCapture?.(event.pointerId);
            document.body.classList.add('now-playing-panel-resizing');
            window.addEventListener('pointermove', move);
            window.addEventListener('pointerup', stop);
        });
        this.resizer.addEventListener('keydown', (event) => {
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
            event.preventDefault();
            const current = Number.parseFloat(
                getComputedStyle(document.documentElement).getPropertyValue('--now-playing-panel-width')
            );
            if (event.key === 'Home') setWidth(360);
            else if (event.key === 'End') setWidth(520);
            else setWidth((Number.isFinite(current) ? current : 420) + (event.key === 'ArrowLeft' ? 12 : -12));
        });
    }

    getQueueRenderSignature(detail = {}, sourceContext = this.sourceContext) {
        const queue = detail.queue || this.player?.getCurrentQueue?.() || [];
        const currentIndex = Number(detail.currentIndex ?? this.player?.currentQueueIndex ?? -1);
        const nextTrack = queue[currentIndex + 1] || null;
        return JSON.stringify({
            currentIndex,
            repeatMode: this.player?.repeatMode ?? REPEAT_MODE.OFF,
            endless: !!(this.player?.autoplayEnabled || this.player?.radioEnabled),
            queueIds: queue.map((track) => String(track?.id ?? '')).join(','),
            nextTrackId: nextTrack?.id == null ? null : String(nextTrack.id),
            sourceLabel: sourceContext?.label || '',
            sourceHref: sourceContext?.href || '',
        });
    }

    getQueueSessionKey(detail = {}, sourceContext = this.sourceContext) {
        const queue = detail.queue || this.player?.getCurrentQueue?.() || [];
        const source = normalizeSourceContext(sourceContext);
        return [source.kind, source.id || '', queue[0]?.id || ''].join(':');
    }

    recordQueueHistory(track) {
        if (!track?.id) return;
        if (this.queueHistory.at(-1)?.id === track.id) return;
        this.queueHistory.push({ ...track, playedAt: Date.now() });
        if (this.queueHistory.length > 50) this.queueHistory.shift();
    }

    async loadHistory({ force = false } = {}) {
        if (this.historyLoading || (this.historyLoaded && !force) || typeof db.getHistory !== 'function') return;
        const token = ++this.historyLoadToken;
        this.historyLoading = true;
        this.historyError = false;
        if (this.queueView === 'history') this.refreshHistoryResults();
        try {
            const history = await db.getHistory();
            if (token !== this.historyLoadToken) return;
            this.historyItems = Array.isArray(history) ? history.filter(Boolean) : [];
            this.historyLoaded = true;
        } catch (error) {
            if (token !== this.historyLoadToken) return;
            this.historyError = true;
            console.warn('Failed to load listening history:', error);
        } finally {
            if (token === this.historyLoadToken) {
                this.historyLoading = false;
                if (this.queueView === 'history') this.refreshHistoryResults();
            }
        }
    }

    normalizeHistorySearch(value) {
        return String(value || '')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .trim()
            .toLocaleLowerCase();
    }

    historyTrackMatches(track, query = this.historySearchQuery) {
        const normalizedQuery = this.normalizeHistorySearch(query);
        if (!normalizedQuery) return true;
        const album = getTrackDisplayAlbum(track)?.title || track?.albumTitle || '';
        return this.normalizeHistorySearch(
            [getTrackTitle(track, { fallback: '' }), getTrackArtists(track, { fallback: '' }), album].join(' ')
        ).includes(normalizedQuery);
    }

    getHistoryTimestamp(track) {
        const timestamp = Number(track?.playedAt ?? track?.timestamp ?? track?.updatedAt ?? 0);
        return Number.isFinite(timestamp) ? timestamp : 0;
    }

    getHistoryDayKey(track) {
        const date = new Date(this.getHistoryTimestamp(track));
        if (Number.isNaN(date.getTime())) return 'unknown';
        return [
            date.getFullYear(),
            String(date.getMonth() + 1).padStart(2, '0'),
            String(date.getDate()).padStart(2, '0'),
        ].join('-');
    }

    getHistoryDayLabel(track) {
        const timestamp = this.getHistoryTimestamp(track);
        const date = new Date(timestamp);
        if (!timestamp || Number.isNaN(date.getTime())) return 'Earlier';
        const today = new Date();
        const todayStart = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
        const dateStart = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
        const dayDelta = Math.round((todayStart - dateStart) / 86400000);
        if (dayDelta === 0) return 'Today';
        if (dayDelta === 1) return 'Yesterday';
        return new Intl.DateTimeFormat(undefined, {
            weekday: 'long',
            month: 'long',
            day: 'numeric',
            year: date.getFullYear() === today.getFullYear() ? undefined : 'numeric',
        }).format(date);
    }

    getHistoryTimeLabel(track) {
        const timestamp = this.getHistoryTimestamp(track);
        const date = new Date(timestamp);
        if (!timestamp || Number.isNaN(date.getTime())) return '';
        return new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }).format(date);
    }

    getHistoryArtwork(track) {
        const source = getTrackPlayerArtwork(track);
        if (!source) return '/assets/appicon.png';
        return /^(?:data:|blob:|https?:|\/)/i.test(String(source))
            ? String(source)
            : this.api?.getCoverUrl?.(source) || String(source);
    }

    renderHistoryRow(track, offset, scope) {
        const title = getTrackTitle(track, { fallback: 'Unknown title' });
        const artist = getTrackArtists(track, { fallback: 'Unknown artist' });
        const album = getTrackDisplayAlbum(track)?.title || track?.albumTitle || '';
        const time = this.getHistoryTimeLabel(track);
        const metadata = album
            ? `<span>${escapeHtml(artist)}</span><span aria-hidden="true"> · </span><span>${escapeHtml(album)}</span>`
            : `<span>${escapeHtml(artist)}</span>`;
        const historyKey = `${scope}:${String(track.id)}:${this.getHistoryTimestamp(track)}`;
        const revealed = this.historyRevealedKeys.has(historyKey);
        return `<div class="queue-track-row queue-history-row queue-track-row-static${revealed ? ' is-history-revealed' : ' is-scroll-pending'}" data-track-id="${escapeHtml(String(track.id))}" data-history-key="${escapeHtml(historyKey)}" ${revealed ? '' : 'data-history-reveal'} data-history-scope="${scope}" style="--queue-order:${offset};--queue-delay:0ms"><button type="button" class="queue-track-main queue-history-main" data-history-track-id="${escapeHtml(String(track.id))}" aria-label="Play ${escapeHtml(title)}"><img src="${escapeHtml(this.getHistoryArtwork(track))}" alt="" loading="lazy" /><span class="queue-history-copy"><strong>${escapeHtml(title)}</strong><small>${metadata}</small></span></button>${time ? `<time class="queue-history-time" datetime="${new Date(this.getHistoryTimestamp(track)).toISOString()}">${escapeHtml(time)}</time>` : ''}</div>`;
    }

    getFilteredHistory() {
        const currentQueue = [...this.queueHistory].reverse().filter((track) => this.historyTrackMatches(track));
        const allHistory = this.historyItems.filter((track) => this.historyTrackMatches(track));
        return { currentQueue, allHistory };
    }

    renderHistorySections() {
        const { currentQueue, allHistory } = this.getFilteredHistory();
        let rowOffset = 0;
        const currentRows = currentQueue.map((track) => this.renderHistoryRow(track, rowOffset++, 'current')).join('');
        const currentEmpty = this.historySearchQuery
            ? 'No track from this queue matches your search.'
            : 'Tracks played from this queue will appear here.';
        const currentSection = `<section class="queue-history-current" aria-labelledby="queue-current-history-title"><div class="queue-history-section-heading"><div><h2 id="queue-current-history-title">This queue</h2><p>${currentQueue.length} ${currentQueue.length === 1 ? 'song' : 'songs'}</p></div></div>${currentRows ? `<div class="queue-track-list queue-history-list">${currentRows}</div>` : `<p class="queue-history-inline-empty">${currentEmpty}</p>`}</section>`;

        if (this.historyLoading && !this.historyLoaded) {
            return `${currentSection}<section class="queue-history-all"><div class="queue-history-status" role="status"><span class="queue-history-loading" aria-hidden="true"></span><p>Loading your listening history…</p></div></section>`;
        }
        if (this.historyError && !this.historyLoaded) {
            return `${currentSection}<section class="queue-history-all"><div class="queue-list-empty"><span>${icon('history', 18)}</span><strong>History is unavailable</strong><p>Your current queue history remains available above.</p></div></section>`;
        }

        const visibleHistory = allHistory.slice(0, this.historyVisibleCount);
        const dayCounts = new Map();
        for (const track of allHistory) {
            const key = this.getHistoryDayKey(track);
            dayCounts.set(key, (dayCounts.get(key) || 0) + 1);
        }
        const groups = [];
        for (const track of visibleHistory) {
            const key = this.getHistoryDayKey(track);
            let group = groups.at(-1);
            if (!group || group.key !== key) {
                group = { key, label: this.getHistoryDayLabel(track), tracks: [] };
                groups.push(group);
            }
            group.tracks.push(track);
        }
        const groupedMarkup = groups
            .map((group, groupIndex) => {
                const rows = group.tracks.map((track) => this.renderHistoryRow(track, rowOffset++, 'all')).join('');
                const headingId = `queue-history-day-${groupIndex}`;
                const songCount = dayCounts.get(group.key) || group.tracks.length;
                return `<section class="queue-history-day" aria-labelledby="${headingId}"><div class="queue-history-day-heading"><h3 id="${headingId}">${escapeHtml(group.label)}</h3><span>${songCount} ${songCount === 1 ? 'song' : 'songs'}</span></div><div class="queue-track-list queue-history-list">${rows}</div></section>`;
            })
            .join('');
        const allEmpty = this.historySearchQuery
            ? `<div class="queue-list-empty queue-history-no-results"><span>${icon('search', 18)}</span><strong>No other matches</strong><p>Try a track, album, or artist name.</p></div>`
            : `<div class="queue-list-empty"><span>${icon('history', 18)}</span><strong>No earlier listening yet</strong><p>Tracks listened to for at least ten seconds will appear here.</p></div>`;
        const remaining = Math.max(0, allHistory.length - visibleHistory.length);
        const pagination = remaining
            ? `<button type="button" class="queue-history-load-more" data-history-load-more><span>Continue through history</span><small>${remaining} more ${remaining === 1 ? 'song' : 'songs'}</small></button>`
            : '';
        return `${currentSection}<section class="queue-history-all" aria-labelledby="queue-all-history-title"><div class="queue-history-section-heading queue-history-all-heading"><div><h2 id="queue-all-history-title">All history</h2><p>Grouped by day</p></div></div>${groupedMarkup || allEmpty}${pagination}</section>`;
    }

    renderHistoryPanel() {
        const hasQuery = Boolean(this.historySearchQuery);
        return `<section class="queue-history-view" aria-label="Listening history"><div class="queue-history-toolbar"><div class="queue-history-search-shell"><div class="queue-history-search-field"><button type="button" class="queue-history-search-toggle" data-history-search-toggle aria-label="Focus history search">${icon('search', 17)}</button><input id="queue-history-search" type="search" value="${escapeHtml(this.historySearchQuery)}" placeholder="Tracks, albums, artists" aria-label="Search tracks, albums, and artists in listening history" autocomplete="off" /><button type="button" class="queue-history-search-close" data-history-search-clear aria-label="Clear history search"${hasQuery ? '' : ' hidden'}>${icon('x', 15)}</button></div></div></div><div class="queue-history-results" aria-live="polite">${this.renderHistorySections()}</div></section>`;
    }

    refreshHistoryResults() {
        const results = this.queueLayer?.querySelector('.queue-history-results');
        if (!results) return;
        results.innerHTML = this.renderHistorySections();
        this.setupHistoryRowReveal();
    }

    setupHistoryRowReveal() {
        this.historyRevealObserver?.disconnect?.();
        this.historyRevealObserver = null;
        this.historyPaginationObserver?.disconnect?.();
        this.historyPaginationObserver = null;
        const view = this.queueLayer?.querySelector('.now-playing-panel-queue-view');
        const rows = [...(view?.querySelectorAll('[data-history-reveal]') || [])];
        if (this.reducedMotionMedia.matches || typeof IntersectionObserver === 'undefined') {
            rows.forEach((row) => {
                row.classList.remove('is-scroll-pending');
                this.historyRevealedKeys.add(row.dataset.historyKey);
            });
            this.setupHistoryPagination();
            return;
        }
        const observer = new IntersectionObserver(
            (entries) => {
                let revealed = 0;
                for (const entry of entries) {
                    if (!entry.isIntersecting) continue;
                    entry.target.style.setProperty('--queue-delay', `${Math.min(revealed++, 4) * 34}ms`);
                    entry.target.classList.remove('is-scroll-pending');
                    entry.target.classList.add('is-scroll-visible');
                    this.historyRevealedKeys.add(entry.target.dataset.historyKey);
                    observer.unobserve?.(entry.target);
                }
            },
            { root: view, rootMargin: '0px 0px 56px', threshold: 0.08 }
        );
        rows.forEach((row) => observer.observe(row));
        this.historyRevealObserver = observer;
        this.setupHistoryPagination();
    }

    setupHistoryPagination() {
        this.historyPaginationObserver?.disconnect?.();
        this.historyPaginationObserver = null;
        const view = this.queueLayer?.querySelector('.now-playing-panel-queue-view');
        const trigger = view?.querySelector('[data-history-load-more]');
        if (!view || !trigger || typeof IntersectionObserver === 'undefined') return;
        const observer = new IntersectionObserver(
            (entries) => {
                if (!entries.some((entry) => entry.isIntersecting)) return;
                observer.disconnect();
                this.loadMoreHistory();
            },
            { root: view, rootMargin: '0px 0px 360px', threshold: 0.01 }
        );
        observer.observe(trigger);
        this.historyPaginationObserver = observer;
    }

    loadMoreHistory() {
        const { allHistory } = this.getFilteredHistory();
        if (this.historyVisibleCount >= allHistory.length) return;
        const view = this.queueLayer?.querySelector('.now-playing-panel-queue-view');
        const previousScroll = view?.scrollTop || 0;
        this.historyVisibleCount = Math.min(allHistory.length, this.historyVisibleCount + HISTORY_RENDER_BATCH);
        this.refreshHistoryResults();
        if (view) view.scrollTop = previousScroll;
    }

    syncQueueTabState(view = this.queueView) {
        const tabs = this.queueLayer?.querySelector('.queue-header-tabs');
        if (!tabs) return;
        tabs.classList.toggle('is-history', view === 'history');
        for (const tab of tabs.querySelectorAll('.queue-view-switch')) {
            const selected = tab.dataset.queueView === view;
            tab.classList.toggle('is-active', selected);
            tab.setAttribute('aria-selected', String(selected));
            tab.tabIndex = selected ? 0 : -1;
        }
    }

    switchQueueView(nextView) {
        if (!['up-next', 'history'].includes(nextView) || nextView === this.queueView) return;
        const queueView = this.queueLayer?.querySelector('.now-playing-panel-queue-view');
        const outgoingBody = queueView?.querySelector('.queue-panel-body');
        if (!queueView || !outgoingBody) return;
        const previousView = this.queueView;
        const previousScroll = queueView.scrollTop;
        this.queueViewScroll[previousView] = previousScroll;
        const direction = nextView === 'history' ? 1 : -1;
        const outgoingClone = outgoingBody.cloneNode(true);
        outgoingClone.removeAttribute('id');
        outgoingClone.querySelectorAll('[id]').forEach((element) => element.removeAttribute('id'));
        outgoingClone.setAttribute('aria-hidden', 'true');
        outgoingClone.inert = true;

        this.queueView = nextView;
        this.queueMotionReason = 'view';
        this.queueRowsStatic = true;
        const scratch = document.createElement('div');
        scratch.innerHTML = this.renderQueue(this.model || {});
        this.queueRowsStatic = false;
        const incomingBody = scratch.querySelector('.queue-panel-body');
        if (!incomingBody) {
            this.queueView = previousView;
            return;
        }
        outgoingBody.replaceWith(incomingBody);
        this.syncQueueTabState(nextView);
        queueView.scrollTop = this.queueViewScroll[nextView] || 0;
        queueView.classList.toggle('is-scrolled', queueView.scrollTop > 8);
        this.animateQueueTabSwitch(outgoingClone, incomingBody, direction, previousScroll);
        if (nextView === 'history') {
            this.setupHistoryRowReveal();
            void this.loadHistory();
        } else {
            this.historyRevealObserver?.disconnect?.();
            this.historyRevealObserver = null;
            this.historyPaginationObserver?.disconnect?.();
            this.historyPaginationObserver = null;
            this.syncQueuePlaybackButtons();
            this.syncQueueLoopButton();
        }
    }

    animateQueueTabSwitch(outgoingBody, incomingBody, direction, previousScroll) {
        this.queueTabAnimation?.cancel?.();
        this.queueTabAnimation = null;
        if (this.reducedMotionMedia.matches || typeof incomingBody.animate !== 'function') return;
        const snapshot = document.createElement('div');
        snapshot.className = 'queue-tab-panel-snapshot';
        outgoingBody.style.setProperty('transform', `translate3d(0, ${-previousScroll}px, 0)`);
        snapshot.append(outgoingBody);
        this.queueLayer.append(snapshot);
        const distance = 32 * direction;
        const outgoingAnimation = snapshot.animate(
            [
                { transform: 'translate3d(0, 0, 0)', opacity: 1 },
                { transform: `translate3d(${-distance}px, 0, 0)`, opacity: 0 },
            ],
            { duration: 240, easing: QUEUE_EASE_IN_OUT, fill: 'both' }
        );
        const incomingAnimation = incomingBody.animate(
            [
                { transform: `translate3d(${distance}px, 0, 0)`, opacity: 0 },
                { transform: 'translate3d(0, 0, 0)', opacity: 1 },
            ],
            { duration: 240, easing: QUEUE_EASE_IN_OUT, fill: 'both' }
        );
        const animationState = {
            cancel: () => {
                outgoingAnimation.cancel();
                incomingAnimation.cancel();
                snapshot.remove();
            },
        };
        this.queueTabAnimation = animationState;
        void Promise.allSettled([outgoingAnimation.finished, incomingAnimation.finished]).then(() => {
            if (this.queueTabAnimation !== animationState) return;
            animationState.cancel();
            this.queueTabAnimation = null;
        });
    }

    clearHistorySearch() {
        this.historySearchQuery = '';
        this.historyVisibleCount = HISTORY_INITIAL_RENDER_COUNT;
        this.historyRevealedKeys.clear();
        const input = this.queueLayer?.querySelector('#queue-history-search');
        const clearButton = this.queueLayer?.querySelector('[data-history-search-clear]');
        if (input) {
            input.value = '';
            input.focus({ preventScroll: true });
        }
        if (clearButton) clearButton.hidden = true;
        this.refreshHistoryResults();
    }

    async playHistoryTrack(trackId) {
        const track = [...this.queueHistory, ...this.historyItems].find(
            (item) => String(item?.id ?? '') === String(trackId ?? '')
        );
        if (!track || typeof this.player?.setQueue !== 'function') return;
        await this.player.setQueue([track], 0, false, {
            kind: 'single',
            id: String(track.id),
            label: getTrackTitle(track, { fallback: 'Listening history' }),
            href: `/track/${track.id}`,
        });
        await this.player.playTrackFromQueue?.();
    }

    openQueue() {
        if (this.activeView === 'queue') {
            this.reopenQueueTransition();
            return;
        }
        this.cancelLyricsTransition();
        if (this.expandedLyrics) {
            this.expandedLyrics = false;
            this.collapsedLyrics = false;
            this.applyLyricsMode();
        }
        const source = this.captureQueueCover(this.getNowPlayingCoverElement());
        this.cancelQueueCoverAnimation();
        const transitionToken = ++this.queueTransitionToken;
        this.queueOpeningScheduled = false;
        this.queueLayerRefreshPending = false;
        this.activeView = 'queue';
        this.queueView = 'up-next';
        this.historySearchQuery = '';
        this.historyVisibleCount = HISTORY_INITIAL_RENDER_COUNT;
        this.historyRevealedKeys.clear();
        this.queueViewScroll = { 'up-next': 0, history: 0 };
        this.transitionMenuOpen = false;
        this.queueInsertionInfo = null;
        this.queueMotionReason = 'open';
        this.queueOpeningSignature = this.getQueueRenderSignature();
        this.queueTransition = { type: 'opening', source, token: transitionToken };
        window.clearTimeout(this.queueViewTimer);
        this.queueLayer.hidden = false;
        this.queueLayer.classList.remove('is-visible', 'is-closing', 'is-measuring');
        this.root.classList.add('is-queue-view', 'is-queue-opening');
        document.body.classList.add('queue-panel-open');
        this.setOpen(true);
        this.queueRowsStatic = false;
        this.renderQueueLayer(this.model || {}, 0, { startTransition: false });
        this.queueRowsStatic = false;
        this.startQueueOpening(this.queueTransition);
        void this.loadHistory({ force: true });
        void this.render({ preserveScroll: false });
    }

    closeQueue() {
        if (this.activeView !== 'queue') return;
        this.historyRevealObserver?.disconnect?.();
        this.historyRevealObserver = null;
        this.historyPaginationObserver?.disconnect?.();
        this.historyPaginationObserver = null;
        this.queueTabAnimation?.cancel?.();
        this.queueTabAnimation = null;
        this.cancelQueueListAnimation();
        this.cancelQueueRowReflow();
        this.clearQueueAdvanceArtworkAnimation();
        const source = this.captureQueueCover(this.queueCoverMorph || this.getQueueCoverElement());
        const target = this.captureQueueCover(this.getNowPlayingCoverElement());
        const animateCover = !this.isNowPlayingPanelScrolled();
        const canvasStage = this.queueCanvasStage || this.getQueueCanvasStage();
        this.queueCanvasStage = canvasStage;
        const transitionToken = ++this.queueTransitionToken;
        this.queueOpeningScheduled = false;
        const layerState = this.freezeQueueMotion();
        this.queueTransition = { type: 'closing', source, target, token: transitionToken };
        if (animateCover) {
            source?.element?.style.setProperty('opacity', '0');
            target?.element?.style.setProperty('opacity', '0');
            this.queueCoverTarget = target?.element || null;
            this.queueCoverClosingTarget = target?.element || null;
        }
        const finish = () => {
            if (transitionToken !== this.queueTransitionToken) return;
            const complete = () => {
                if (transitionToken !== this.queueTransitionToken) return;
                window.clearTimeout(this.queueViewTimer);
                this.cleanupQueueDrag();
                this.activeView = 'now-playing';
                this.transitionMenuOpen = false;
                this.root.classList.remove('is-queue-view', 'is-queue-opening', 'is-queue-closing');
                document.body.classList.remove('queue-panel-open');
                this.clearQueueCoverAnimation();
                this.settleQueueCanvasStage();
                this.restoreQueueCoverSource();
                this.queueCanvasStage = null;
                this.queueLayer.classList.remove('is-visible', 'is-closing', 'is-measuring');
                this.queueLayer.hidden = true;
                this.queueLayer.innerHTML = '';
                this.queueLayer.inert = true;
                this.queueLayer.setAttribute('aria-hidden', 'true');
                this.queueTransition = null;
                this.queueCoverTarget = null;
                this.queueCoverClosingTarget = null;
                this.queueLayerRefreshPending = false;
                this.queueOpeningSignature = null;
                this.setOpen(this.desktopMedia.matches && this.desktopOpenState, { restoreFocus: false });
                if (this.nowPlayingNeedsRender) void this.render({ preserveScroll: false });
            };
            const animations = [this.queueCoverAnimation, this.queueCanvasAnimation].filter(
                (animation) => animation?.finished?.then
            );
            if (animations.length) {
                Promise.allSettled(animations.map((animation) => animation.finished)).then(complete, complete);
                return;
            }
            complete();
        };
        if (this.reducedMotionMedia.matches) {
            finish();
            return;
        }
        this.root.classList.remove('is-queue-opening');
        this.root.classList.add('is-queue-closing');
        this.queueLayer.classList.remove('is-visible', 'is-entering');
        this.queueLayer.classList.add('is-closing');
        this.syncQueueLayerState();
        this.animateQueueCanvasStage(canvasStage, transitionToken, 'closing');
        if (animateCover) this.animateQueueCover(source, target, transitionToken, 'closing');
        else this.clearQueueCoverAnimation();
        this.animateQueueLayer(layerState.offsetY, QUEUE_CLOSE_DURATION, transitionToken, finish, 'closing');
    }

    isNowPlayingPanelScrolled() {
        return Boolean(this.content && this.content.scrollTop > 8);
    }

    updateScrollbar() {
        if (!this.scrollbar || !this.scrollbarThumb || !this.content) return;
        const trackHeight = this.scrollbar.clientHeight;
        const maxScroll = Math.max(0, this.content.scrollHeight - this.content.clientHeight);
        const hasOverflow = maxScroll > 1 && trackHeight > 0;
        this.scrollbar.classList.toggle('has-overflow', hasOverflow);
        if (!hasOverflow) return;
        const thumbHeight = Math.max(34, (this.content.clientHeight / this.content.scrollHeight) * trackHeight);
        const travel = Math.max(0, trackHeight - thumbHeight);
        const top = maxScroll > 0 ? (this.content.scrollTop / maxScroll) * travel : 0;
        this.scrollbarThumb.style.height = `${thumbHeight}px`;
        this.scrollbarThumb.style.transform = `translateY(${top}px)`;
    }

    async render({ preserveScroll = false, skipQueueRender = false } = {}) {
        if (!this.root || !this.content) return;
        const isQueueView = this.activeView === 'queue';
        if (isQueueView && this.queueMotionReason === 'advance') {
            const queue = this.player?.getCurrentQueue?.() || [];
            const queueCurrentIndex = Number(this.player?.currentQueueIndex ?? -1);
            const queueCurrentTrack = queue[queueCurrentIndex];
            if (
                queueCurrentTrack?.id != null &&
                (String(queueCurrentTrack.id) !== String(this.currentTrack?.id ?? '') ||
                    queueCurrentIndex !== this.currentTrackQueueIndex)
            )
                return;
        }
        this.renderController?.abort();
        const controller = new AbortController();
        this.renderController = controller;
        const hadRenderedNowPlaying = Boolean(this.content.querySelector('.now-playing-panel-body'));
        const hadRenderedQueue = Boolean(this.queueLayer?.querySelector('.now-playing-panel-queue-view'));
        const hadRenderedContent = hadRenderedNowPlaying || hadRenderedQueue;
        const shouldRenderNowPlaying = !isQueueView || !hadRenderedNowPlaying || this.nowPlayingNeedsRender;
        const scrollContainer = isQueueView
            ? this.queueLayer?.querySelector('.now-playing-panel-queue-view') || this.queueLayer
            : this.content;
        const fadeOut =
            hadRenderedNowPlaying && !isQueueView
                ? new Promise((resolve) => window.setTimeout(resolve, TRACK_FADE_OUT_DURATION))
                : Promise.resolve();
        const previousScroll = isQueueView
            ? preserveScroll
                ? scrollContainer?.scrollTop || 0
                : 0
            : preserveScroll
              ? this.content.scrollTop
              : this.scrollByTrack.get(String(this.currentTrack?.id)) || 0;
        this.root.classList.toggle(
            'is-track-transitioning',
            hadRenderedNowPlaying && shouldRenderNowPlaying && !isQueueView
        );
        if (!hadRenderedContent) {
            this.content.innerHTML = '<div class="now-playing-panel-loading" role="status">Loading now playing…</div>';
        }
        try {
            const model = await buildNowPlayingPanelModel({
                track: this.currentTrack,
                player: this.player,
                api: this.api,
                sourceContext: this.sourceContext,
                signal: controller.signal,
            });
            if (controller.signal.aborted) return;
            this.model = model;
            this.syncEdgeLight(model.empty ? '' : model.artwork.staticSrc);
            if (shouldRenderNowPlaying) {
                void this.background?.setSource(model.empty ? '' : model.artwork.staticSrc, {
                    deferToVideo:
                        this.usesCanvasStage(model.artwork) &&
                        this.canvasBackgroundSource === 'canvas' &&
                        !this.expandedLyrics,
                });
            }
            await fadeOut;
            if (controller.signal.aborted) return;
            let leavingArtwork = null;
            if (shouldRenderNowPlaying) {
                leavingArtwork = isQueueView ? null : this.takeLeavingArtwork();
                this.cleanupMedia();
                if (isQueueView) this.queueCanvasStage = null;
                clearLyricsContainerSync(this.content);
                this.content.innerHTML = this.renderNowPlayingMarkup(model);
                this.fadeOutLeavingArtwork(leavingArtwork);
                this.syncHeader();
                this.content.scrollTop = previousScroll;
                this.syncScrolled();
                this.nowPlayingNeedsRender = false;
            }
            if (isQueueView) {
                const queueChangedDuringOpening =
                    this.queueOpeningSignature !== null &&
                    this.queueOpeningSignature !== this.getQueueRenderSignature();
                const queueIsStableAfterOpening =
                    this.queueOpeningSignature !== null &&
                    !queueChangedDuringOpening &&
                    this.queueTransition?.type !== 'closing' &&
                    !this.nowPlayingNeedsRender;
                if (!skipQueueRender && !queueIsStableAfterOpening) {
                    if (
                        (this.queueCoverAnimation ||
                            this.queueOpeningScheduled ||
                            this.queueTransition?.type === 'closing') &&
                        (this.queueTransition?.type !== 'opening' ||
                            queueChangedDuringOpening ||
                            this.nowPlayingNeedsRender)
                    ) {
                        this.queueLayerRefreshPending = true;
                    } else {
                        this.renderQueueLayer(model, previousScroll);
                    }
                }
                this.syncQueueLoopButton();
                if (this.root.classList.contains('is-queue-opening')) {
                    requestAnimationFrame(() =>
                        this.root.querySelector('.queue-close-button')?.focus({ preventScroll: true })
                    );
                }
            }
            this.updateScrollbar();
            if (!isQueueView) {
                await this.mountMedia(model, controller.signal, { crossfade: Boolean(leavingArtwork) });
                await this.mountLyrics(model, controller.signal);
                this.applyLyricsMode();
                await this.syncArtistLikeState();
                this.syncArtistStreamCount();
                if (this.currentTrack?.id != null) {
                    await this.ui?.refreshTrackSaveButtons?.(this.currentTrack.type || 'track', this.currentTrack.id);
                }
            }
            if (isQueueView && shouldRenderNowPlaying) {
                await this.mountMedia(model, controller.signal);
                await this.mountLyrics(model, controller.signal);
                this.applyLyricsMode();
                await this.syncArtistLikeState();
                this.syncArtistStreamCount();
                if (this.currentTrack?.id != null) {
                    await this.ui?.refreshTrackSaveButtons?.(this.currentTrack.type || 'track', this.currentTrack.id);
                }
            }
            requestAnimationFrame(() => {
                if (!controller.signal.aborted) this.root.classList.remove('is-track-transitioning');
            });
        } catch (error) {
            if (error?.name === 'AbortError') return;
            console.error('Failed to render Now Playing panel:', error);
            if (!isQueueView || shouldRenderNowPlaying) {
                this.cleanupMedia();
                clearLyricsContainerSync(this.content);
            }
            this.root.classList.remove('is-track-transitioning');
            const errorTarget = isQueueView && this.queueLayer ? this.queueLayer : this.content;
            errorTarget.innerHTML = '<div class="now-playing-panel-error">Now Playing could not be loaded.</div>';
        }
    }

    // The artwork on screen is kept out of the swap so it can fade over the next track's artwork.
    takeLeavingArtwork() {
        const stage = this.content?.querySelector('.now-playing-panel-media');
        if (!stage || this.reducedMotionMedia.matches) return null;
        const element = stage.classList.contains('is-canvas-playing')
            ? stage.querySelector('.now-playing-panel-canvas:not(.is-artwork-leaving)')
            : stage.querySelector(
                  ':is(.now-playing-panel-canvas-cover, .now-playing-panel-cover):not(.is-artwork-leaving)'
              );
        if (!element || typeof element.animate !== 'function') return null;
        const computed = getComputedStyle(element);
        const from = {
            offset: 0,
            opacity: computed.opacity,
            filter: computed.filter,
            transform: computed.transform,
            '--sl-videocanvas-mask-stop': computed.getPropertyValue('--sl-videocanvas-mask-stop'),
        };
        const playing = element.tagName === 'VIDEO' && !element.paused;
        // A Canvas may land on a cover layout, where it no longer has its tall masked surface: keep its look and place.
        const surface = {
            rect: element.getBoundingClientRect(),
            maskImage: computed.maskImage,
            objectFit: computed.objectFit,
            objectPosition: computed.objectPosition,
            transformOrigin: computed.transformOrigin,
        };
        element.remove();
        return { element, from, playing, surface };
    }

    // Missing end values fall back to the new stage's CSS, so a Canvas collapses the way it does on pause.
    fadeOutLeavingArtwork(leaving) {
        if (!leaving) return;
        const { element, from, playing, surface } = leaving;
        const release = () => {
            element.remove();
            if (element.tagName === 'VIDEO') this.releaseCanvasVideo(element);
        };
        const stage = this.content?.querySelector('.now-playing-panel-media');
        if (!stage) {
            release();
            return;
        }
        element.classList.add('is-artwork-leaving');
        const to = { opacity: 0 };
        if (element.tagName === 'VIDEO' && !stage.closest('.has-video-artwork') && this.root) {
            const rootRect = this.root.getBoundingClientRect();
            Object.assign(element.style, {
                left: `${surface.rect.left - rootRect.left}px`,
                top: `${surface.rect.top - rootRect.top}px`,
                width: `${surface.rect.width}px`,
                height: `${surface.rect.height}px`,
                maskImage: surface.maskImage,
                objectFit: surface.objectFit,
                objectPosition: surface.objectPosition,
                transformOrigin: surface.transformOrigin,
                borderRadius: '0',
            });
            Object.assign(to, { filter: 'brightness(0.65) blur(14px) saturate(1.5)', transform: 'scale(1.07)' });
            // Before the scroller, so it stays under the text and over the background.
            this.content.before(element);
        } else {
            stage.append(element);
        }
        if (playing) void element.play().catch(() => {});
        const animation = element.animate([from, to], {
            duration: TRACK_ARTWORK_FADE_DURATION,
            easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
            fill: 'forwards',
        });
        animation.finished.then(release, release);
    }

    renderMarkup(model) {
        if (this.activeView === 'queue') return this.renderQueueView(model);
        return this.renderNowPlayingMarkup(model);
    }

    renderNowPlayingMarkup(model) {
        const context = escapeHtml(model.source.label);
        const canvasLayout = this.usesCanvasStage(model.artwork);
        const groupedControls = getSpicyLyricsSetting('groupedControls') === 'true';
        const placement = getSpicyLyricsSetting('releaseYear');
        const releaseYear =
            model.releaseYear && placement !== 'off'
                ? `<span class="now-playing-release-year">${escapeHtml(model.releaseYear)}</span>`
                : '';
        const artistLinks = model.artists
            .map((artist) =>
                artist.id
                    ? `<button type="button" class="now-playing-panel-artist-link" data-artist-id="${escapeHtml(artist.id)}">${escapeHtml(artist.name)}</button>`
                    : `<span>${escapeHtml(artist.name)}</span>`
            )
            .join(', ');
        return `
            <header class="now-playing-panel-header">
                <button type="button" class="now-playing-panel-icon now-playing-panel-close panel-hover-action" aria-label="Close Now Playing">${icon('chevron-right')}</button>
                <button type="button" class="now-playing-panel-context" ${model.source.href ? `data-href="${escapeHtml(model.source.href)}"` : ''}>${context}</button>
                <div class="now-playing-panel-header-actions panel-hover-action">
                    <button type="button" class="now-playing-panel-icon now-playing-panel-open-queue" aria-label="Open queue" title="Queue">${icon('list-music')}</button>
                    <button type="button" class="now-playing-panel-icon now-playing-panel-menu" aria-label="More options">${icon('ellipsis')}</button>
                    <button type="button" class="now-playing-panel-icon now-playing-panel-fullscreen" aria-label="Open fullscreen player">${icon('maximize-2')}</button>
                </div>
            </header>
            <div class="now-playing-panel-body${canvasLayout ? ' has-video-artwork' : ''}${this.canvasExpanded ? ' is-canvas-expanded' : ''}${model.empty ? ' is-empty' : ''}">
                <div class="now-playing-panel-media-row">
                    <${canvasLayout ? `button type="button" data-canvas-toggle aria-expanded="${String(this.canvasExpanded)}"` : 'div'} class="now-playing-panel-media" aria-label="${escapeHtml(canvasLayout ? `${this.canvasExpanded ? 'Collapse' : 'Expand'} ${model.title} Canvas artwork` : `${model.title} artwork`)}">
                        ${canvasLayout ? '' : `<img class="now-playing-panel-cover" src="${escapeHtml(model.artwork.staticSrc)}" alt="" fetchpriority="high" />`}
                    </${canvasLayout ? 'button' : 'div'}>
                </div>
                <section class="now-playing-panel-metadata" aria-label="Current track">
                    <div class="now-playing-panel-track-copy">
                        <h2>${getTrackDisplayAlbum(this.currentTrack)?.id ? `<button type="button" class="now-playing-panel-track-title" data-album-id="${escapeHtml(getTrackDisplayAlbum(this.currentTrack).id)}" aria-label="Open ${escapeHtml(getTrackDisplayAlbum(this.currentTrack).title || model.title)} album">${escapeHtml(model.title)}</button>` : escapeHtml(model.title)}</h2>
                        <p>${placement === 'before' && releaseYear ? `${releaseYear} · ` : ''}${artistLinks || escapeHtml(model.artistLine)}${placement === 'after' && releaseYear ? ` · ${releaseYear}` : ''}${model.explicit ? '<span class="now-playing-panel-explicit" aria-label="Explicit">E</span>' : ''}</p>
                    </div>
                    <div class="now-playing-panel-track-actions">
                        <button type="button" class="now-playing-panel-icon now-playing-panel-share panel-hover-action" aria-label="Share current track">${icon('share-2')}</button>
                        <button type="button" class="now-playing-panel-icon now-playing-panel-save track-save-btn" data-action="toggle-like" data-track-save-id="${escapeHtml(String(this.currentTrack?.id || ''))}" aria-label="Add to playlist" title="Add to playlist">${createTrackSaveIconHTML(false)}</button>
                    </div>
                </section>
                <section class="now-playing-panel-card now-playing-panel-lyrics" aria-labelledby="now-playing-panel-lyrics-title" hidden>
                    <header>
                        <h3 id="now-playing-panel-lyrics-title">Lyrics</h3>
                        <div class="now-playing-panel-lyrics-actions${groupedControls ? ' is-grouped' : ''}" role="group" aria-label="Lyrics view">
                            ${!groupedControls && window.documentPictureInPicture ? `<button type="button" class="now-playing-panel-icon now-playing-panel-lyrics-popup" aria-label="Open floating lyrics" title="Open floating lyrics">${icon('lyrics-popup', 18)}</button>` : ''}
                            <button type="button" class="now-playing-panel-icon now-playing-panel-lyrics-fullscreen" aria-label="Open fullscreen lyrics" title="Open fullscreen lyrics">${icon('lyrics-open-page')}</button>
                            <button type="button" class="now-playing-panel-icon now-playing-panel-lyrics-expand" aria-label="Expand lyrics in panel">${icon('lyrics-card-expand')}</button>
                            <button type="button" class="now-playing-panel-icon now-playing-panel-lyrics-collapse" aria-label="Collapse lyrics preview">${icon('lyrics-card-toggle')}</button>
                        </div>
                    </header>
                    <div class="now-playing-panel-lyrics-host"></div>
                    <button type="button" class="now-playing-panel-lyrics-sync ScrollToActive" aria-label="Scroll down to the current line" title="Scroll down to the current line" aria-hidden="true" inert><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button>
                </section>
                ${this.renderRelatedVideos(model)}
                ${this.renderArtist(model)}
                ${this.renderCredits(model)}
                ${this.renderTour(model)}
            </div>`;
    }

    renderRelatedVideos(model) {
        if (!model.relatedVideos.length) return '';
        return `<section class="now-playing-panel-section now-playing-panel-related" aria-labelledby="now-playing-panel-related-title">
            <h3 id="now-playing-panel-related-title">Related music videos</h3>
            <div class="now-playing-panel-video-grid">${model.relatedVideos
                .slice(0, 4)
                .map(
                    (
                        video
                    ) => `<button type="button" class="now-playing-panel-video" ${video.trackId ? `data-track-id="${escapeHtml(video.trackId)}"` : ''} ${video.href ? `data-href="${escapeHtml(video.href)}"` : ''}>
                        <img src="${escapeHtml(video.thumbnail || '/assets/appicon.png')}" alt="" loading="lazy" />
                        <strong>${escapeHtml(video.title)}</strong><span>${escapeHtml(video.subtitle)}</span>
                    </button>`
                )
                .join('')}</div>
        </section>`;
    }

    renderArtist(model) {
        if (!model.artist) return '';
        const streams = listeningTracker.getArtistSignal(model.artist.id)?.playCount || 0;
        const biography = model.artist.biography.trim() || MISSING_BIOGRAPHY;
        const heartIcon = this.ui?.createHeartIcon?.(false) || icon('heart');
        return `<section class="now-playing-panel-card now-playing-panel-artist" aria-labelledby="now-playing-panel-artist-title">
            <button type="button" class="now-playing-panel-artist-visual" data-artist-id="${escapeHtml(model.artist.id || '')}">
                <img src="${escapeHtml(model.artist.banner || model.artwork.staticSrc)}" alt="" loading="lazy" />
                <span>About the artist</span>
            </button>
            <div class="now-playing-panel-artist-copy">
                <div><h3 id="now-playing-panel-artist-title">${escapeHtml(model.artist.name)}</h3>
                    <button type="button" class="now-playing-panel-artist-like" data-artist-id="${escapeHtml(model.artist.id || '')}" aria-label="Like ${escapeHtml(model.artist.name)}" aria-pressed="false" title="Like artist">${heartIcon}</button>
                </div>
                <p class="now-playing-panel-streams" data-artist-streams>${escapeHtml(formatStreams(streams))}</p>
                <p class="now-playing-panel-biography${model.artist.biography ? '' : ' is-placeholder'}">${escapeHtml(biography)}</p>
            </div>
        </section>`;
    }

    renderCredits(model) {
        if (!model.credits.length) return '';
        return `<section class="now-playing-panel-card now-playing-panel-credits" aria-labelledby="now-playing-panel-credits-title">
            <header><h3 id="now-playing-panel-credits-title">Credits</h3>${model.credits.length > 3 ? '<button type="button" class="now-playing-panel-show-credits">Show all</button>' : ''}</header>
            <div class="now-playing-panel-credit-list">${model.credits
                .slice(0, 3)
                .map(
                    (credit) =>
                        `<div><strong>${escapeHtml(credit.name)}</strong><span>${escapeHtml(credit.role)}</span></div>`
                )
                .join('')}</div>
        </section>`;
    }

    renderTour(model) {
        if (!model.tourDates.length) return '';
        return `<section class="now-playing-panel-card now-playing-panel-tour" aria-labelledby="now-playing-panel-tour-title">
            <header><h3 id="now-playing-panel-tour-title">On tour</h3>${model.tourDates.length > 2 ? '<button type="button" class="now-playing-panel-show-tour">Show all</button>' : ''}</header>
            <div class="now-playing-panel-tour-list">${model.tourDates
                .slice(0, 2)
                .map((event) => this.renderTourEvent(event))
                .join('')}</div>
        </section>`;
    }

    renderTourEvent(event) {
        const date = formatTourDate(event.date);
        const tag = event.href ? 'a' : 'div';
        return `<${tag} class="now-playing-panel-tour-event" ${event.href ? `href="${escapeHtml(event.href)}" target="_blank" rel="noreferrer"` : ''}>
            <time datetime="${escapeHtml(event.date)}"><span>${escapeHtml(date.month)}</span><strong>${escapeHtml(date.day)}</strong></time>
            <span><strong>${escapeHtml(event.city || event.venue)}</strong><small>${escapeHtml([event.venue, event.time].filter(Boolean).join(' · '))}</small></span>
        </${tag}>`;
    }

    getNowPlayingCoverElement() {
        return (
            this.content?.querySelector('.now-playing-panel-cover') ||
            this.content?.querySelector('.now-playing-panel-canvas-cover img') ||
            this.content?.querySelector('.now-playing-panel-media') ||
            null
        );
    }

    getNowPlayingCoverVisualElement() {
        const element = this.getNowPlayingCoverElement();
        return element?.closest('.now-playing-panel-media') || element || null;
    }

    getQueueCanvasStage() {
        const stage = this.canvasStage;
        const canvas = this.canvasMedia;
        if (!stage?.isConnected || !canvas?.isConnected || !stage.classList.contains('is-canvas-playing')) return null;
        return stage;
    }

    hideQueueCoverSource({ preserveCanvas = false } = {}) {
        const element = this.getNowPlayingCoverVisualElement();
        if (!element) return;
        this.queueCoverSourceElement = element;
        if (!preserveCanvas) element.style.setProperty('opacity', '0');
    }

    restoreQueueCoverSource() {
        const element = this.queueCoverSourceElement;
        if (element) {
            // The media has an opacity transition; without this the restored cover fades back in after the morph is gone.
            element.style.setProperty('transition', 'none');
            element.style.removeProperty('opacity');
            void element.offsetWidth;
            element.style.removeProperty('transition');
        }
        this.queueCoverSourceElement = null;
    }

    getQueueCoverElement() {
        return this.queueLayer?.querySelector('.queue-current-artwork img') || null;
    }

    captureQueueCover(element) {
        if (!element?.getBoundingClientRect) return null;
        const rect = element.getBoundingClientRect();
        if (!rect.width || !rect.height) return null;
        const visualElement =
            element.closest?.('.now-playing-panel-canvas-cover, .now-playing-panel-media, .queue-current-artwork') ||
            element;
        const computed = getComputedStyle(element);
        const visualComputed = getComputedStyle(visualElement);
        return {
            element,
            rect,
            src: element.currentSrc || element.src || element.poster || '',
            borderRadius: visualComputed.borderRadius || computed.borderRadius || '4px',
            filter: computed.filter || 'none',
        };
    }

    measureQueueCoverTarget() {
        const target = this.getQueueCoverElement();
        if (!target || !this.queueLayer) return null;
        const previousTransform = this.queueLayer.style.transform;
        const previousOpacity = this.queueLayer.style.opacity;
        this.queueLayer.classList.add('is-measuring');
        this.queueLayer.style.setProperty('transform', 'translate3d(0, 0, 0)');
        this.queueLayer.style.setProperty('opacity', '1');
        const snapshot = this.captureQueueCover(target);
        this.queueLayer.classList.remove('is-measuring');
        if (previousTransform) this.queueLayer.style.setProperty('transform', previousTransform);
        else this.queueLayer.style.removeProperty('transform');
        if (previousOpacity) this.queueLayer.style.setProperty('opacity', previousOpacity);
        else this.queueLayer.style.removeProperty('opacity');
        return snapshot;
    }

    renderQueueLayer(model, previousScroll = 0, { startTransition = true, skipRowExit = false } = {}) {
        if (!this.queueLayer) return;
        if (this.queueCoverAnimation || this.queueOpeningScheduled || this.queueTransition?.type === 'closing') {
            this.queueLayerRefreshPending = true;
            return;
        }
        if (this.queueListAnimation) {
            this.queueListAnimation.pending = { model, previousScroll, startTransition, skipRowExit };
            return;
        }
        const pendingTransition = this.queueTransition;
        if (!pendingTransition) this.cancelQueueCoverAnimation();
        const pendingQueueChange = this.queueChangeInfo;
        const queueChangeMotion = {
            advance: 'advance',
            insert: 'insert',
            remove: 'remove',
            clear: 'clear',
            reorder: 'reorder',
        }[pendingQueueChange?.type];
        let motionReason = this.queueMotionReason || queueChangeMotion || 'refresh';
        const queueChangeInfo = pendingQueueChange?.type === motionReason ? pendingQueueChange : null;
        const previousView = this.queueLayer.querySelector('.now-playing-panel-queue-view');
        const previousRows = this.getQueueTrackRows(previousView);
        const previousIds = previousRows.map((row) => row.dataset.trackId);
        const nextIds = this.getQueueVisibleTrackIds();
        const queueChange = this.getQueueRowChange(previousIds, nextIds);
        if (motionReason === 'refresh') {
            if (queueChange.reordered) motionReason = 'reorder';
            else if (queueChange.added) motionReason = 'insert';
            else if (queueChange.removed) motionReason = 'remove';
        }
        if (motionReason !== (this.queueMotionReason || 'refresh')) this.queueMotionReason = motionReason;
        let markup = this.renderQueueView(model);
        const nextMarkupRoot = document.createElement('div');
        nextMarkupRoot.innerHTML = markup;
        const nextView = nextMarkupRoot.querySelector('.now-playing-panel-queue-view');
        const nextRows = this.getQueueTrackRows(nextView);
        const insertionInfo = queueChangeInfo?.type === 'insert' ? queueChangeInfo : this.queueInsertionInfo;
        const previousQueueIndexForNewIndex = (newIndex) => {
            if (queueChangeInfo?.type === 'advance') return newIndex;
            if (queueChangeInfo?.type === 'remove') {
                return newIndex >= Number(queueChangeInfo.index) ? newIndex + 1 : newIndex;
            }
            if (queueChangeInfo?.type === 'reorder') {
                const from = Number(queueChangeInfo.fromIndex);
                const to = Number(queueChangeInfo.toIndex);
                if (newIndex === to) return from;
                if (from < to && newIndex >= from && newIndex < to) return newIndex + 1;
                if (from > to && newIndex > to && newIndex <= from) return newIndex - 1;
            }
            if (
                insertionInfo?.mode === 'next' &&
                Number.isInteger(Number(insertionInfo.index)) &&
                Number.isInteger(Number(insertionInfo.count)) &&
                newIndex >= Number(insertionInfo.index) + Number(insertionInfo.count)
            ) {
                return newIndex - Number(insertionInfo.count);
            }
            return newIndex;
        };
        if (motionReason === 'insert') {
            const previousEntries = this.getQueueRowEntries(previousRows, 'insert');
            const previousIds = previousRows.map((row) => row.dataset.trackId);
            const nextIds = nextRows.map((row) => row.dataset.trackId);
            const insertion = insertionInfo;
            const count = Math.max(0, nextRows.length - previousRows.length);
            const getOccurrenceKeys = (ids) => {
                const occurrences = new Map();
                return ids.map((id) => {
                    const occurrence = occurrences.get(id) || 0;
                    occurrences.set(id, occurrence + 1);
                    return JSON.stringify([id, occurrence]);
                });
            };
            const previousOccurrenceKeys = getOccurrenceKeys(previousIds);
            const nextOccurrenceKeys = getOccurrenceKeys(nextIds);
            const idsMatchAt = (offset) => previousIds.every((id, index) => id === nextIds[index + offset]);
            const insertionIndex = Number(insertion?.index);
            const insertionCount = Number(insertion?.count);
            const hasExactInsertion =
                Number.isInteger(insertionIndex) && Number.isInteger(insertionCount) && insertionCount > 0;
            const previousEntriesByQueueIndex = new Map(
                previousRows.map((row, index) => [Number(row.dataset.queueIndex), previousEntries[index]])
            );
            let insertionPlacement = null;
            if (!hasExactInsertion && insertion?.mode === 'next' && count === insertion.count && idsMatchAt(count)) {
                insertionPlacement = 'next';
            } else if (
                !hasExactInsertion &&
                insertion?.mode === 'queue' &&
                count === insertion.count &&
                idsMatchAt(0)
            ) {
                insertionPlacement = 'queue';
            }
            let addedRowSequence = 0;
            nextRows.forEach((row, index) => {
                const queueIndex = Number(row.dataset.queueIndex);
                let previousEntry = null;
                let isAdded = false;
                if (hasExactInsertion) {
                    isAdded = queueIndex >= insertionIndex && queueIndex < insertionIndex + insertionCount;
                    if (!isAdded) {
                        const previousIndex =
                            insertion.mode === 'next' && queueIndex >= insertionIndex + insertionCount
                                ? queueIndex - insertionCount
                                : queueIndex;
                        previousEntry = previousEntriesByQueueIndex.get(previousIndex) || null;
                    }
                } else {
                    let matchedPreviousIndex = previousOccurrenceKeys.indexOf(nextOccurrenceKeys[index]);
                    if (insertionPlacement === 'next') {
                        matchedPreviousIndex = index >= count ? index - count : -1;
                    } else if (insertionPlacement === 'queue') {
                        matchedPreviousIndex = index < previousRows.length ? index : -1;
                    }
                    previousEntry = matchedPreviousIndex >= 0 ? previousEntries[matchedPreviousIndex] : null;
                    isAdded = !previousEntry;
                }
                if (previousEntry && !isAdded) {
                    row.classList.add('queue-track-row-static');
                    row.dataset.queueMotionKey = previousEntry.key;
                } else if (isAdded) {
                    row.classList.add('queue-track-row-added');
                    row.dataset.queueAddedOrder = String(Math.min(addedRowSequence++, 5));
                    row.dataset.queueMotionKey = `inserted-${++this.queueRowMotionKeySequence}`;
                } else {
                    row.classList.add('queue-track-row-static');
                    row.dataset.queueMotionKey = `queue-position:${queueIndex}`;
                }
            });
            this.queueInsertionInfo = null;
            markup = nextMarkupRoot.innerHTML;
        }

        const activeEntryRowsByIndex = new Map(
            previousRows
                .filter((row) => row.classList.contains('queue-track-row-added'))
                .map((row) => [Number(row.dataset.queueIndex), row])
        );
        nextRows.forEach((row) => {
            if (row.classList.contains('queue-track-row-added')) return;
            const nextIndex = Number(row.dataset.queueIndex);
            const previousRow = activeEntryRowsByIndex.get(previousQueueIndexForNewIndex(nextIndex));
            if (!previousRow || previousRow.dataset.trackId !== row.dataset.trackId) return;
            row.classList.remove('queue-track-row-static');
            row.classList.add('queue-track-row-added');
            row.dataset.queueAddedOrder = previousRow.dataset.queueAddedOrder || '0';
            row.dataset.queueMotionKey =
                previousRow.dataset.queueMotionKey || `inserted-${++this.queueRowMotionKeySequence}`;
        });
        markup = nextMarkupRoot.innerHTML;

        if (queueChangeInfo && ['advance', 'remove', 'reorder'].includes(motionReason)) {
            nextRows.forEach((row) => {
                row.dataset.queueMotionKey = `queue-position:${previousQueueIndexForNewIndex(Number(row.dataset.queueIndex))}`;
            });
            markup = nextMarkupRoot.innerHTML;
        }

        let removedRows;
        if (queueChangeInfo?.type === 'remove') {
            const removedIndex = Number(queueChangeInfo.index);
            const exactRemovedRow = previousRows.filter((row) => Number(row.dataset.queueIndex) === removedIndex);
            removedRows = exactRemovedRow.length
                ? exactRemovedRow
                : this.getQueueRowsRemovedByCount(previousRows, nextRows);
        } else if (queueChangeInfo?.type === 'clear') {
            removedRows = previousRows;
        } else {
            removedRows = this.getQueueRowsRemovedByCount(previousRows, nextRows);
        }
        const previousContent = this.getQueueViewContentSignature(previousView);
        const nextContent = this.getQueueViewContentSignature(nextView);
        if (
            previousContent === nextContent &&
            previousView &&
            !(startTransition && pendingTransition?.type === 'opening') &&
            !(queueChangeInfo?.type === 'reorder')
        ) {
            previousView.scrollTop = previousScroll;
            previousView.classList.toggle('is-scrolled', previousScroll > 8);
            this.syncQueueLayerState();
            if (this.queueChangeInfo === pendingQueueChange) this.queueChangeInfo = null;
            return;
        }

        const hasStructuralMotion = ['advance', 'insert', 'remove', 'clear', 'reorder'].includes(motionReason);
        if (this.queueRowReflowActive && !hasStructuralMotion && !queueChange.reordered) {
            this.queueRowReflowPending = { model, previousScroll, startTransition, skipRowExit };
            return;
        }
        const shouldExitRows =
            !skipRowExit &&
            !this.reducedMotionMedia.matches &&
            removedRows.length > 0 &&
            (motionReason === 'remove' || motionReason === 'clear');

        if (shouldExitRows) {
            this.startQueueRowExit(
                removedRows,
                () => {
                    this.commitQueueLayerMarkup(markup, previousScroll, {
                        motionReason,
                        startTransition,
                        pendingTransition,
                        queueChangeInfo,
                    });
                },
                motionReason
            );
            if (this.queueChangeInfo === pendingQueueChange) this.queueChangeInfo = null;
            return;
        }

        this.commitQueueLayerMarkup(markup, previousScroll, {
            motionReason,
            startTransition,
            pendingTransition,
            queueChangeInfo,
        });
        if (this.queueChangeInfo === pendingQueueChange) this.queueChangeInfo = null;
    }

    getQueueTrackRows(container) {
        return [...(container?.querySelectorAll('.queue-track-row[data-track-id]') || [])];
    }

    getQueueRowsRemovedByCount(previousRows, nextRows) {
        const remainingCounts = new Map();
        for (const row of nextRows) {
            const id = row.dataset.trackId;
            remainingCounts.set(id, (remainingCounts.get(id) || 0) + 1);
        }
        return previousRows.filter((row) => {
            const id = row.dataset.trackId;
            const remaining = remainingCounts.get(id) || 0;
            if (remaining === 0) return true;
            remainingCounts.set(id, remaining - 1);
            return false;
        });
    }

    getQueueVisibleTrackIds() {
        const queue = this.player?.getCurrentQueue?.() || [];
        const currentIndex = Number(this.player?.currentQueueIndex ?? -1);
        const fallbackNext = this.model?.nextTrack && !queue.length ? [this.model.nextTrack] : [];
        return (queue.length ? queue.slice(Math.max(0, currentIndex + 1)) : fallbackNext)
            .filter(Boolean)
            .map((track) => String(track?.id ?? ''));
    }

    getQueueRowChange(previousIds, nextIds) {
        const previousCounts = new Map();
        const nextCounts = new Map();
        for (const id of previousIds) previousCounts.set(id, (previousCounts.get(id) || 0) + 1);
        for (const id of nextIds) nextCounts.set(id, (nextCounts.get(id) || 0) + 1);

        const commonCounts = new Map();
        for (const [id, count] of previousCounts) {
            const commonCount = Math.min(count, nextCounts.get(id) || 0);
            if (commonCount) commonCounts.set(id, commonCount);
        }
        const commonOrder = (ids) => {
            const seen = new Map();
            return ids.filter((id) => {
                const count = seen.get(id) || 0;
                if (count >= (commonCounts.get(id) || 0)) return false;
                seen.set(id, count + 1);
                return true;
            });
        };
        const previousCommon = commonOrder(previousIds);
        const nextCommon = commonOrder(nextIds);

        return {
            reordered: previousCommon.length > 1 && previousCommon.some((id, index) => id !== nextCommon[index]),
            added: [...nextCounts].some(([id, count]) => count > (previousCounts.get(id) || 0)),
            removed: [...previousCounts].some(([id, count]) => count > (nextCounts.get(id) || 0)),
        };
    }

    getQueueViewContentSignature(view) {
        if (!view) return null;
        const clone = view.cloneNode(true);
        for (const className of [...clone.classList]) {
            if (className.startsWith('queue-motion-')) clone.classList.remove(className);
        }
        clone
            .querySelectorAll('.queue-track-row-static')
            .forEach((row) => row.classList.remove('queue-track-row-static'));
        // Reflow is presentation state; including it here forces a DOM swap mid-animation.
        clone.querySelectorAll('.queue-track-row.is-reconciling').forEach((row) => {
            row.classList.remove('is-reconciling');
            row.style.removeProperty('transition');
            row.style.removeProperty('transform');
        });
        clone
            .querySelectorAll('[data-queue-motion-key]')
            .forEach((row) => row.removeAttribute('data-queue-motion-key'));
        clone.querySelectorAll('.queue-track-row-added').forEach((row) => {
            row.classList.remove('queue-track-row-added');
            row.removeAttribute('data-queue-added-order');
            row.style.removeProperty('animation');
        });
        return clone.innerHTML;
    }

    getQueueRowEntries(rows, motionReason = 'refresh', { useMappedQueuePosition = true } = {}) {
        const occurrences = new Map();
        const useQueuePosition = ['advance', 'remove', 'reorder'].includes(motionReason);
        return rows.map((row) => {
            const id = row.dataset.trackId;
            const occurrence = occurrences.get(id) || 0;
            occurrences.set(id, occurrence + 1);
            const mappedPositionKey = row.dataset.queueMotionKey?.startsWith('queue-position:')
                ? row.dataset.queueMotionKey
                : null;
            const key = useQueuePosition
                ? (useMappedQueuePosition ? mappedPositionKey : null) || `queue-position:${row.dataset.queueIndex}`
                : row.dataset.queueMotionKey || JSON.stringify([id, occurrence]);
            return { key, row };
        });
    }

    startQueueRowExit(rows, onfinish, motionReason = 'remove') {
        const token = ++this.queueListAnimationToken;
        const maxDelay = Math.min(Math.max(0, rows.length - 1), QUEUE_ROW_MAX_STAGGER) * QUEUE_ROW_EXIT_STAGGER;
        const animationState = { token, pending: null, motionReason, timer: null };
        this.queueListAnimation = animationState;
        rows.forEach((row, index) => {
            row.style.setProperty(
                '--queue-exit-delay',
                `${Math.min(index, QUEUE_ROW_MAX_STAGGER) * QUEUE_ROW_EXIT_STAGGER}ms`
            );
            row.classList.add('is-exiting');
        });
        animationState.timer = window.setTimeout(() => {
            if (this.queueListAnimation?.token !== token) return;
            const pending = this.queueListAnimation.pending;
            this.queueListAnimation = null;
            if (pending) {
                this.queueMotionReason = this.queueMotionReason || animationState.motionReason;
                this.renderQueueLayer(pending.model, pending.previousScroll, {
                    startTransition: pending.startTransition,
                    skipRowExit: true,
                });
                return;
            }
            onfinish?.();
        }, QUEUE_ROW_EXIT_DURATION + maxDelay);
    }

    cancelQueueListAnimation() {
        if (this.queueListAnimation?.timer) window.clearTimeout(this.queueListAnimation.timer);
        this.queueListAnimationToken += 1;
        this.queueListAnimation = null;
        this.queueLayer?.querySelectorAll('.queue-track-row.is-exiting').forEach((row) => {
            row.classList.remove('is-exiting');
            row.style.removeProperty('--queue-exit-delay');
        });
    }

    commitQueueLayerMarkup(
        markup,
        previousScroll,
        {
            motionReason = 'refresh',
            startTransition = true,
            pendingTransition = this.queueTransition,
            queueChangeInfo = null,
        } = {}
    ) {
        const previousView = this.queueLayer.querySelector('.now-playing-panel-queue-view');
        const previousRows = this.getQueueTrackRows(previousView);
        const previousRects = new Map(
            this.getQueueRowEntries(previousRows, motionReason, { useMappedQueuePosition: false }).map(
                ({ key, row }) => [key, { row, rect: row.getBoundingClientRect() }]
            )
        );
        const advanceTrackId = String(this.currentTrack?.id ?? '');
        const advanceSourceRow =
            motionReason === 'advance'
                ? previousRows.find((row) => Number(row.dataset.queueIndex) === Number(queueChangeInfo?.index)) ||
                  previousRows.find((row) => row.dataset.trackId === advanceTrackId) ||
                  previousRows[0]
                : null;
        const advanceSource = this.captureQueueCover(advanceSourceRow?.querySelector('img'));

        this.queueLayer.hidden = false;
        this.queueLayer.innerHTML = markup;
        const nextView = this.queueLayer.querySelector('.now-playing-panel-queue-view');
        if (!nextView) return;
        if (motionReason === 'remove' || motionReason === 'clear') {
            nextView.querySelectorAll('.queue-track-row').forEach((row) => row.classList.add('queue-track-row-static'));
        }
        nextView.querySelectorAll('.queue-track-row-added').forEach((row) => {
            const finishEntryAnimation = () => {
                if (!row.isConnected) return;
                row.style.removeProperty('animation');
                row.classList.remove('queue-track-row-added');
                row.classList.add('queue-track-row-static');
                row.removeAttribute('data-queue-added-order');
            };
            const order = Math.min(Number(row.dataset.queueAddedOrder) || 0, QUEUE_ROW_MAX_STAGGER);
            const delay = order * QUEUE_ROW_INSERT_STAGGER;
            if (typeof row.animate === 'function') {
                const reducedMotion = this.reducedMotionMedia.matches;
                // Start after insertion, and keep the CSS keyframe as a no-WAAPI fallback.
                row.style.setProperty('animation', 'none', 'important');
                const animation = row.animate(
                    reducedMotion
                        ? [{ opacity: 0 }, { opacity: 1 }]
                        : [
                              { opacity: 0, transform: 'translate3d(-18px, 0, 0)' },
                              { opacity: 1, transform: 'translate3d(0, 0, 0)' },
                          ],
                    {
                        duration: reducedMotion ? 160 : 240,
                        delay,
                        easing: QUEUE_EASE_OUT,
                        fill: 'both',
                    }
                );
                animation.onfinish = () => {
                    finishEntryAnimation();
                    animation.cancel();
                };
                animation.oncancel = () => {
                    if (row.isConnected && row.classList.contains('queue-track-row-added')) finishEntryAnimation();
                };
                return;
            }
            const finishCssEntryAnimation = (event) => {
                if (event.target !== row || !event.animationName.startsWith('queue-row-added')) return;
                finishEntryAnimation();
                row.removeEventListener('animationend', finishCssEntryAnimation);
            };
            row.addEventListener('animationend', finishCssEntryAnimation);
        });
        nextView.scrollTop = previousScroll;
        nextView.classList.toggle('is-scrolled', previousScroll > 8);
        this.syncQueueLayerState();
        this.animateQueueRowReflow(previousRects, nextView, motionReason);
        if (this.queueView === 'history') requestAnimationFrame(() => this.setupHistoryRowReveal());
        // The advance morph belongs to the queue's Now Playing slot. The underlying
        // Now Playing cover must stay untouched while the queue remains open.
        if (advanceSource)
            this.animateQueueAdvanceArtwork(advanceSource, nextView.querySelector('.queue-current-artwork img'));
        if (startTransition && pendingTransition?.type === 'opening') this.startQueueOpening(pendingTransition);
    }

    animateQueueRowReflow(previousRects, nextView, motionReason) {
        if (this.reducedMotionMedia.matches || !['advance', 'insert', 'remove', 'reorder'].includes(motionReason))
            return;
        for (const { row, animation } of this.queueRowReflowAnimations) {
            animation?.cancel?.();
            row.classList.remove('is-reconciling');
        }
        this.queueRowReflowAnimations = [];
        window.clearTimeout(this.queueRowReflowTimer);
        this.queueRowReflowTimer = null;
        this.queueRowReflowActive = false;
        const token = ++this.queueRowReflowToken;
        const animations = [];
        const rows = this.getQueueTrackRows(nextView);
        for (const { key, row } of this.getQueueRowEntries(rows, motionReason)) {
            if (row.classList.contains('queue-track-row-added')) continue;
            const previous = previousRects.get(key);
            if (!previous) continue;
            const nextRect = row.getBoundingClientRect();
            const deltaX = previous.rect.left - nextRect.left;
            const deltaY = previous.rect.top - nextRect.top;
            if (Math.abs(deltaX) < 1 && Math.abs(deltaY) < 1) continue;
            row.classList.add('is-reconciling');
            if (typeof row.animate !== 'function') {
                const delay =
                    Math.min(Number(row.style.getPropertyValue('--queue-order')) || 0, QUEUE_ROW_MAX_STAGGER) *
                    QUEUE_ROW_RECONCILE_STAGGER;
                row.style.setProperty('transition', 'none');
                row.style.setProperty('transform', `translate3d(${deltaX}px, ${deltaY}px, 0)`);
                void row.offsetWidth;
                requestAnimationFrame(() => {
                    if (!row.isConnected || token !== this.queueRowReflowToken) return;
                    row.style.setProperty(
                        'transition',
                        `transform ${QUEUE_ROW_RECONCILE_DURATION}ms ${QUEUE_EASE_OUT} ${delay}ms`
                    );
                    row.style.setProperty('transform', 'translate3d(0, 0, 0)');
                });
                animations.push({ row, delay, fallback: true });
                continue;
            }
            const animation = row.animate(
                [{ transform: `translate3d(${deltaX}px, ${deltaY}px, 0)` }, { transform: 'translate3d(0, 0, 0)' }],
                {
                    duration: QUEUE_ROW_RECONCILE_DURATION,
                    delay:
                        Math.min(Number(row.style.getPropertyValue('--queue-order')) || 0, QUEUE_ROW_MAX_STAGGER) *
                        QUEUE_ROW_RECONCILE_STAGGER,
                    easing: QUEUE_EASE_OUT,
                    fill: 'both',
                }
            );
            const delay =
                Math.min(Number(row.style.getPropertyValue('--queue-order')) || 0, QUEUE_ROW_MAX_STAGGER) *
                QUEUE_ROW_RECONCILE_STAGGER;
            animations.push({ row, animation, delay });
            animation.onfinish = () => {
                row.classList.remove('is-reconciling');
                animation.cancel();
            };
        }
        if (!animations.length) {
            const pending = this.queueRowReflowPending;
            this.queueRowReflowPending = null;
            if (pending) this.renderQueueLayer(pending.model, pending.previousScroll, pending);
            return;
        }

        this.queueRowReflowActive = true;
        this.queueRowReflowAnimations = animations;
        const maxDelay = Math.max(...animations.map(({ delay }) => delay));
        this.queueRowReflowTimer = window.setTimeout(
            () => {
                if (token !== this.queueRowReflowToken) return;
                this.queueRowReflowActive = false;
                this.queueRowReflowTimer = null;
                for (const { row, fallback } of animations) {
                    row.classList.remove('is-reconciling');
                    if (fallback) {
                        row.style.removeProperty('transition');
                        row.style.removeProperty('transform');
                    }
                }
                this.queueRowReflowAnimations = [];
                const pending = this.queueRowReflowPending;
                this.queueRowReflowPending = null;
                if (pending) this.renderQueueLayer(pending.model, pending.previousScroll, pending);
            },
            QUEUE_ROW_RECONCILE_DURATION + maxDelay + 40
        );
    }

    cancelQueueRowReflow() {
        window.clearTimeout(this.queueRowReflowTimer);
        this.queueRowReflowTimer = null;
        this.queueRowReflowActive = false;
        this.queueRowReflowPending = null;
        this.queueRowReflowToken += 1;
        for (const { row, animation } of this.queueRowReflowAnimations) {
            animation?.cancel?.();
            row.classList.remove('is-reconciling');
            row.style.removeProperty('transition');
            row.style.removeProperty('transform');
        }
        this.queueRowReflowAnimations = [];
        this.queueLayer?.querySelectorAll('.queue-track-row.is-reconciling').forEach((row) => {
            row.classList.remove('is-reconciling');
            row.style.removeProperty('transition');
            row.style.removeProperty('transform');
        });
    }

    animateQueueAdvanceArtwork(source, targetElement) {
        this.clearQueueAdvanceArtworkAnimation();
        if (this.reducedMotionMedia.matches || !source?.src) return;
        const target = this.captureQueueCover(targetElement);
        if (!target || !target.src) return;
        const rootRect = this.root.getBoundingClientRect();
        const fromX = source.rect.left - rootRect.left;
        const fromY = source.rect.top - rootRect.top;
        const toX = target.rect.left - rootRect.left;
        const toY = target.rect.top - rootRect.top;
        const morph = document.createElement('img');
        morph.className = 'now-playing-panel-queue-cover-morph queue-track-advance-morph';
        morph.src = source.src;
        morph.alt = '';
        morph.setAttribute('aria-hidden', 'true');
        morph.draggable = false;
        morph.style.left = `${fromX}px`;
        morph.style.top = `${fromY}px`;
        morph.style.width = `${source.rect.width}px`;
        morph.style.height = `${source.rect.height}px`;
        morph.style.borderRadius = source.borderRadius;
        morph.style.filter = source.filter;
        this.root.append(morph);
        this.queueAdvanceArtworkMorph = morph;
        const targetContainer = target.element.closest('.queue-current-artwork');
        if (targetContainer) {
            const preview = document.createElement('img');
            preview.className = 'queue-advance-artwork-preview';
            preview.src = source.src;
            preview.alt = '';
            preview.setAttribute('aria-hidden', 'true');
            preview.draggable = false;
            targetContainer.classList.add('is-morphing');
            targetContainer.append(preview);
            this.queueAdvanceArtworkPreview = preview;
            this.queueAdvanceArtworkContainer = targetContainer;
        }
        target.element.style.opacity = '0';
        this.queueAdvanceArtworkTarget = target.element;
        if (typeof morph.animate !== 'function') {
            target.element.style.removeProperty('opacity');
            morph.remove();
            this.queueAdvanceArtworkMorph = null;
            this.queueAdvanceArtworkTarget = null;
            this.queueAdvanceArtworkPreview?.remove();
            this.queueAdvanceArtworkContainer?.classList.remove('is-morphing');
            this.queueAdvanceArtworkPreview = null;
            this.queueAdvanceArtworkContainer = null;
            return;
        }
        const scaleX = target.rect.width / source.rect.width;
        const scaleY = target.rect.height / source.rect.height;
        const destination = `translate3d(${toX - fromX}px, ${toY - fromY}px, 0) scale(${scaleX}, ${scaleY})`;
        const sourceMorphBorderRadius = scaleMorphBorderRadius(source.borderRadius, 1, 1);
        const targetMorphBorderRadius = scaleMorphBorderRadius(target.borderRadius, scaleX, scaleY);
        const animation = morph.animate(
            [
                {
                    transform: 'translate3d(0, 0, 0) scale(1, 1)',
                    opacity: 1,
                    borderRadius: sourceMorphBorderRadius,
                    filter: source.filter,
                },
                { transform: destination, opacity: 1, borderRadius: targetMorphBorderRadius, filter: target.filter },
            ],
            { duration: QUEUE_ROW_ARTWORK_DURATION, easing: QUEUE_EASE_IN_OUT, fill: 'both' }
        );
        this.queueAdvanceArtworkAnimation = animation;
        animation.onfinish = () => {
            if (this.queueAdvanceArtworkAnimation !== animation) return;
            target.element.style.removeProperty('opacity');
            morph.remove();
            this.queueAdvanceArtworkAnimation = null;
            this.queueAdvanceArtworkTarget = null;
            this.queueAdvanceArtworkMorph = null;
            this.queueAdvanceArtworkPreview?.remove();
            this.queueAdvanceArtworkContainer?.classList.remove('is-morphing');
            this.queueAdvanceArtworkPreview = null;
            this.queueAdvanceArtworkContainer = null;
            animation.cancel();
        };
    }

    clearQueueAdvanceArtworkAnimation() {
        this.queueAdvanceArtworkAnimation?.cancel?.();
        this.queueAdvanceArtworkMorph?.remove();
        this.queueAdvanceArtworkPreview?.remove();
        this.queueAdvanceArtworkAnimation = null;
        this.queueAdvanceArtworkTarget?.style.removeProperty('opacity');
        this.queueAdvanceArtworkTarget = null;
        this.queueAdvanceArtworkMorph = null;
        this.queueAdvanceArtworkContainer?.classList.remove('is-morphing');
        this.queueAdvanceArtworkPreview = null;
        this.queueAdvanceArtworkContainer = null;
    }

    renderQueueOpeningShell() {
        if (!this.queueLayer) return;
        const queue = this.player?.getCurrentQueue?.() || [];
        const currentIndex = Number(this.player?.currentQueueIndex ?? -1);
        const currentTrack = this.currentTrack || queue[currentIndex] || null;
        const artwork = getTrackPlayerArtwork(currentTrack);
        const image = artwork
            ? /^(?:data:|blob:|https?:|\/)/i.test(String(artwork))
                ? String(artwork)
                : this.api?.getCoverUrl?.(artwork) || String(artwork)
            : '/assets/appicon.png';
        const title = getTrackTitle(currentTrack, { fallback: 'Unknown title' });
        const artist = getTrackArtists(currentTrack, { fallback: 'Unknown artist' });
        const isPaused = this.player?.activeElement?.paused !== false;
        const sourceLabel = this.sourceContext?.label || 'current queue';
        const source = this.sourceContext?.href
            ? `<button type="button" class="queue-source-link" data-queue-source-href="${escapeHtml(this.sourceContext.href)}">${escapeHtml(sourceLabel)}</button>`
            : `<span class="queue-source-link">${escapeHtml(sourceLabel)}</span>`;
        const currentMarkup = currentTrack
            ? `<div class="queue-playing-row">
                <div class="queue-current-artwork"><img src="${escapeHtml(image)}" alt="" loading="eager" /></div>
                <div class="queue-current-copy"><span class="queue-current-label">Now playing</span><strong class="queue-current-title"><span class="queue-playing-equalizer${isPaused ? ' is-paused' : ''}" aria-hidden="true"></span><span class="queue-current-title-text">${escapeHtml(title)}</span></strong><p>${escapeHtml(artist)}</p></div>
            </div>`
            : '<div class="queue-playing-row queue-playing-row-empty"><div class="queue-current-artwork queue-empty-artwork">—</div><div class="queue-current-copy"><span class="queue-current-label">Now playing</span><strong>Nothing is playing</strong></div></div>';
        this.queueLayer.innerHTML = `<div class="now-playing-panel-queue-view queue-motion-open" aria-labelledby="queue-panel-title"><header class="queue-panel-header"><div id="queue-panel-title" class="queue-header-tabs" role="tablist" aria-label="Queue panel"><button type="button" id="queue-tab-up-next" class="queue-view-switch is-active" role="tab" data-queue-view="up-next" aria-selected="true" aria-controls="queue-panel-body">Queue</button><button type="button" id="queue-tab-history" class="queue-view-switch" role="tab" data-queue-view="history" aria-selected="false" aria-controls="queue-panel-body" tabindex="-1">History</button></div><button type="button" class="queue-close-button" aria-label="Close queue">${icon('x', 18)}</button></header><main id="queue-panel-body" class="queue-panel-body" role="tabpanel" aria-labelledby="queue-tab-up-next"><section class="queue-playing-section" aria-labelledby="queue-playing-title"><div class="queue-section-heading"><h2 id="queue-playing-title">Playing from: ${source}</h2></div>${currentMarkup}</section></main></div>`;
        this.queueLayer.hidden = false;
    }

    startQueueOpening(transition) {
        if (!this.queueLayer || !transition || transition.token !== this.queueTransitionToken) return;
        if (this.queueOpeningScheduled) return;
        const target = this.measureQueueCoverTarget();
        const source = transition.source;
        const animateCover = !this.isNowPlayingPanelScrolled();
        this.queueCanvasStage = this.getQueueCanvasStage();
        if (!target || this.reducedMotionMedia.matches) {
            this.queueTransition = null;
            this.queueLayer.classList.add('is-visible');
            this.queueLayer.style.setProperty('transform', 'none');
            this.queueLayer.style.setProperty('opacity', '1');
            this.syncQueueLayerState();
            this.restoreQueueCoverSource();
            this.root.classList.remove('is-queue-opening');
            return;
        }
        if (animateCover) {
            target.element.style.opacity = '0';
            this.queueCoverTarget = target.element;
        }
        this.queueOpeningScheduled = true;
        requestAnimationFrame(() => {
            if (
                transition.token !== this.queueTransitionToken ||
                this.activeView !== 'queue' ||
                this.root.classList.contains('is-queue-closing')
            ) {
                this.queueOpeningScheduled = false;
                this.cancelQueueCoverAnimation();
                return;
            }
            this.queueTransition = null;
            this.queueOpeningScheduled = false;
            if (animateCover) this.hideQueueCoverSource({ preserveCanvas: Boolean(this.queueCanvasStage) });
            this.queueLayer.classList.add('is-visible');
            this.syncQueueLayerState();
            this.animateQueueLayer(
                this.getQueueLayerHeight(),
                QUEUE_OPEN_DURATION,
                transition.token,
                () => this.finishQueueOpening(transition.token),
                'opening'
            );
            this.animateQueueCanvasStage(this.queueCanvasStage, transition.token, 'opening');
            if (animateCover) this.animateQueueCover(source, target, transition.token, 'opening');
        });
    }

    reopenQueueTransition() {
        if (!this.queueLayer || !this.root.classList.contains('is-queue-closing')) return;
        const source = this.captureQueueCover(this.queueCoverMorph || this.getQueueCoverElement());
        const layerState = this.freezeQueueMotion();
        const transitionToken = ++this.queueTransitionToken;
        this.queueOpeningScheduled = true;
        const target = this.measureQueueCoverTarget();
        const animateCover = !this.isNowPlayingPanelScrolled();
        this.queueTransition = { type: 'opening', source, token: transitionToken };
        this.root.classList.remove('is-queue-closing');
        this.root.classList.add('is-queue-opening');
        this.queueLayer.classList.remove('is-closing');
        this.queueLayer.classList.add('is-visible');
        this.syncQueueLayerState();
        if (target && !this.reducedMotionMedia.matches) {
            if (animateCover) {
                target.element.style.opacity = '0';
                this.queueCoverTarget = target.element;
            }
            requestAnimationFrame(() => {
                if (transitionToken !== this.queueTransitionToken || this.activeView !== 'queue') {
                    this.queueOpeningScheduled = false;
                    return;
                }
                this.queueTransition = null;
                this.queueOpeningScheduled = false;
                if (animateCover) this.hideQueueCoverSource({ preserveCanvas: Boolean(this.queueCanvasStage) });
                this.animateQueueLayer(
                    layerState.offsetY,
                    QUEUE_OPEN_DURATION,
                    transitionToken,
                    () => this.finishQueueOpening(transitionToken),
                    'opening'
                );
                this.animateQueueCanvasStage(this.queueCanvasStage, transitionToken, 'opening');
                if (animateCover) this.animateQueueCover(source, target, transitionToken, 'opening');
            });
        } else {
            this.queueTransition = null;
            this.queueOpeningScheduled = false;
            this.queueLayer.style.setProperty('transform', 'none');
            this.queueLayer.style.setProperty('opacity', '1');
        }
    }

    getQueueLayerHeight() {
        return this.root?.getBoundingClientRect().height || this.queueLayer?.getBoundingClientRect().height || 0;
    }

    getQueueLayerOffset() {
        if (!this.root || !this.queueLayer) return { offsetY: this.getQueueLayerHeight(), opacity: 0 };
        const rootRect = this.root.getBoundingClientRect();
        const layerRect = this.queueLayer.getBoundingClientRect();
        return {
            offsetY: Math.max(0, Math.min(this.getQueueLayerHeight(), layerRect.top - rootRect.top)),
            opacity: Number(getComputedStyle(this.queueLayer).opacity) || 0,
        };
    }

    animateQueueLayer(fromY, duration, token, onfinish, direction) {
        if (!this.queueLayer || token !== this.queueTransitionToken) return;
        const toY = direction === 'closing' ? this.getQueueLayerHeight() : 0;
        this.queueLayer.style.setProperty('opacity', '1');
        const animation = this.queueLayer.animate(
            [{ transform: `translate3d(0, ${fromY}px, 0)` }, { transform: `translate3d(0, ${toY}px, 0)` }],
            {
                duration,
                easing: 'cubic-bezier(0.32, 0.72, 0, 1)',
                fill: 'both',
                // Keep the drawer on one compositor animation. No per-frame JS
                // work means the browser can pace it at the display refresh rate.
                composite: 'replace',
            }
        );
        this.queueLayerAnimation = animation;
        animation.onfinish = () => {
            if (token !== this.queueTransitionToken) return;
            this.queueLayer.style.setProperty('transform', direction === 'opening' ? 'none' : `translateY(${toY}px)`);
            animation.cancel();
            this.queueLayerAnimation = null;
            onfinish?.();
        };
    }

    finishQueueOpening(token) {
        if (token !== this.queueTransitionToken || this.activeView !== 'queue') return;
        this.root.classList.remove('is-queue-opening');
        this.queueTransition = null;
        const finish = () => {
            if (token !== this.queueTransitionToken || this.activeView !== 'queue') return;
            if (this.queueLayerRefreshPending) {
                this.queueLayerRefreshPending = false;
                const scrollTop = this.queueLayer.querySelector('.now-playing-panel-queue-view')?.scrollTop || 0;
                requestAnimationFrame(() => {
                    if (token === this.queueTransitionToken && this.activeView === 'queue') {
                        this.renderQueueLayer(this.model || {}, scrollTop);
                    }
                });
            }
        };
        const animations = [this.queueCoverAnimation, this.queueCanvasAnimation].filter(
            (animation) => animation?.finished?.then
        );
        if (animations.length) {
            Promise.allSettled(animations.map((animation) => animation.finished)).then(finish, finish);
            return;
        }
        finish();
    }

    // Opening plays the Canvas -> cover swap (mask collapses, Canvas blurs away) under the flying cover;
    // closing runs it back to the Canvas state from CSS. Starting from the computed style lets a reversal turn in place.
    animateQueueCanvasStage(stage, token, direction) {
        const canvas = stage?.querySelector('.now-playing-panel-canvas:not(.is-artwork-leaving)');
        if (!canvas || token !== this.queueTransitionToken || typeof canvas.animate !== 'function') return;
        const computed = getComputedStyle(canvas);
        const from = {
            offset: 0,
            opacity: computed.opacity,
            filter: computed.filter,
            transform: computed.transform,
            '--sl-videocanvas-mask-stop': computed.getPropertyValue('--sl-videocanvas-mask-stop'),
        };
        this.queueCanvasAnimation?.cancel?.();
        const collapsed = {
            opacity: 0,
            filter: 'brightness(0.65) blur(14px) saturate(1.5)',
            transform: 'scale(1.07)',
            '--sl-videocanvas-mask-stop': '0%',
        };
        this.queueCanvasAnimation = canvas.animate(direction === 'opening' ? [from, collapsed] : [from], {
            duration: QUEUE_COVER_DURATION,
            easing: QUEUE_EASE_IN_OUT,
            fill: 'both',
        });
    }

    settleQueueCanvasStage() {
        this.queueCanvasAnimation?.cancel?.();
        this.queueCanvasAnimation = null;
    }

    freezeQueueMotion() {
        const state = this.getQueueLayerOffset();
        if (this.queueLayerAnimation) {
            this.queueLayerAnimation.onfinish = null;
            this.queueLayerAnimation.cancel();
            this.queueLayerAnimation = null;
        }
        this.queueLayer.style.setProperty('transform', `translate3d(0, ${state.offsetY}px, 0)`);
        this.queueLayer.style.setProperty('opacity', String(state.opacity));
        this.clearQueueCoverAnimation();
        return state;
    }

    animateQueueCover(source, target, token, direction) {
        if (!this.root || !target?.element || token !== this.queueTransitionToken) return;
        const finish = () => {
            if (token !== this.queueTransitionToken) return;
            target.element.style.removeProperty('opacity');
            // The hidden media must come back with the morph's removal, not a frame later with the canvas animation.
            if (direction === 'closing') this.restoreQueueCoverSource();
            if (this.queueCoverMorph) this.queueCoverMorph.remove();
            this.queueCoverMorph = null;
            this.queueCoverAnimation = null;
            this.queueCoverTarget = null;
        };
        if (!source || !source.src || this.reducedMotionMedia.matches) {
            finish();
            if (direction === 'opening') this.restoreQueueCoverSource();
            return;
        }
        const rootRect = this.root.getBoundingClientRect();
        const fromX = source.rect.left - rootRect.left;
        const fromY = source.rect.top - rootRect.top;
        const toX = target.rect.left - rootRect.left;
        const toY = target.rect.top - rootRect.top;
        const morph = document.createElement('img');
        morph.className = 'now-playing-panel-queue-cover-morph';
        morph.src = source.src;
        morph.alt = '';
        morph.setAttribute('aria-hidden', 'true');
        morph.draggable = false;
        morph.style.left = `${fromX}px`;
        morph.style.top = `${fromY}px`;
        morph.style.width = `${source.rect.width}px`;
        morph.style.height = `${source.rect.height}px`;
        morph.style.borderRadius = source.borderRadius;
        morph.style.filter = source.filter;
        this.root.append(morph);
        this.queueCoverMorph = morph;
        // Over a playing Canvas the cover develops out of the same blur as the Canvas -> cover swap.
        const hasCanvasTransition = Boolean(this.getQueueCanvasStage());
        const canvasCoverFilter = 'blur(14px) brightness(1.2) saturate(1.3)';
        const morphFromOpacity = direction === 'opening' && hasCanvasTransition ? 0 : 1;
        const morphToOpacity = direction === 'closing' && hasCanvasTransition ? 0 : 1;
        const morphFromFilter = direction === 'opening' && hasCanvasTransition ? canvasCoverFilter : source.filter;
        const morphToFilter = direction === 'closing' && hasCanvasTransition ? canvasCoverFilter : target.filter;
        const duration = direction === 'closing' ? QUEUE_CLOSE_DURATION : QUEUE_COVER_DURATION;
        // Animate the box itself: Chrome keeps a scaled <img> rasterized at its starting size, which looks tiny mid-flight.
        const morphFrom = {
            left: `${fromX}px`,
            top: `${fromY}px`,
            width: `${source.rect.width}px`,
            height: `${source.rect.height}px`,
            opacity: morphFromOpacity,
            borderRadius: source.borderRadius,
            filter: morphFromFilter,
        };
        const morphTo = {
            left: `${toX}px`,
            top: `${toY}px`,
            width: `${target.rect.width}px`,
            height: `${target.rect.height}px`,
            opacity: morphToOpacity,
            borderRadius: target.borderRadius,
            filter: morphToFilter,
        };
        if (typeof morph.animate !== 'function') {
            Object.assign(morph.style, morphTo);
            window.setTimeout(finish, duration);
            return;
        }
        this.queueCoverAnimation = morph.animate([morphFrom, morphTo], {
            duration,
            easing: 'cubic-bezier(0.77, 0, 0.175, 1)',
            fill: 'both',
        });
        this.queueCoverAnimation.onfinish = finish;
    }

    clearQueueLayerAnimation() {
        this.queueLayerAnimation?.cancel?.();
        this.queueLayerAnimation = null;
    }

    clearQueueCoverAnimation() {
        this.queueCoverAnimation?.cancel?.();
        this.queueCoverAnimation = null;
        this.queueCoverMorph?.remove();
        this.queueCoverMorph = null;
        this.queueCoverTarget?.style.removeProperty('opacity');
        this.queueCoverTarget = null;
        this.queueCoverClosingTarget?.style.removeProperty('opacity');
        this.queueCoverClosingTarget = null;
    }

    cancelQueueCoverAnimation() {
        this.clearQueueCoverAnimation();
    }

    renderQueue(model = {}) {
        const queue = this.player?.getCurrentQueue?.() || [];
        const currentIndex = Number(this.player?.currentQueueIndex ?? -1);
        const currentTrack = this.currentTrack || queue[currentIndex] || null;
        const fallbackNext = model.nextTrack && !queue.length ? [model.nextTrack] : [];
        const upNext = (queue.length ? queue.slice(Math.max(0, currentIndex + 1)) : fallbackNext).filter(Boolean);
        const queueDuration = upNext.reduce((total, track) => total + (Number(track.duration) || 0), 0);
        const durationLabel =
            queueDuration > 0 ? this.formatQueueTime(queueDuration) : upNext.length ? 'duration unavailable' : '0 min';
        const repeatMode = this.player?.repeatMode ?? REPEAT_MODE.OFF;
        const isLooping = repeatMode === REPEAT_MODE.ALL;
        const media = this.player?.activeElement;
        const isPaused = media?.paused !== false;
        const motionReason = this.queueMotionReason || 'refresh';
        // A model refresh (for example playback state or metadata) must not
        // replay the list entrance. Only a structural queue change owns row motion.
        const rowMotionStyle = '';
        const staticRowClass =
            this.queueRowsStatic || ['advance', 'refresh', 'reorder'].includes(motionReason)
                ? ' queue-track-row-static'
                : '';
        this.queueMotionReason = null;
        const imageFor = (track) => {
            const source = getTrackPlayerArtwork(track);
            if (!source) return '/assets/appicon.png';
            return /^(?:data:|blob:|https?:|\/)/i.test(String(source))
                ? String(source)
                : this.api?.getCoverUrl?.(source) || String(source);
        };
        const titleFor = (track) => getTrackTitle(track, { fallback: 'Unknown title' });
        const artistFor = (track) => getTrackArtists(track, { fallback: 'Unknown artist' });
        const sourceLabel =
            this.sourceContext?.label && this.sourceContext.label !== 'Now playing'
                ? this.sourceContext.label
                : 'current queue';
        const sourceContext =
            this.sourceContext?.kind === 'album'
                ? `Continuing ${sourceLabel}`
                : this.sourceContext?.kind === 'playlist'
                  ? `From ${sourceLabel}`
                  : sourceLabel;
        const sourceLink = this.sourceContext?.href
            ? `<button type="button" class="queue-source-link" data-queue-source-href="${escapeHtml(this.sourceContext.href)}">${escapeHtml(sourceLabel)}</button>`
            : `<span class="queue-source-link">${escapeHtml(sourceLabel)}</span>`;
        const emptyQueueCopy =
            repeatMode === REPEAT_MODE.OFF && (this.player?.autoplayEnabled || this.player?.radioEnabled)
                ? 'Related songs will be added when available.'
                : isLooping
                  ? `Loop queue will restart ${sourceLabel}.`
                  : repeatMode === REPEAT_MODE.ONE
                    ? 'The current track will repeat.'
                    : this.sourceContext?.kind === 'album'
                      ? `End of ${sourceLabel}. Playback stops here.`
                      : 'Playback stops when this queue ends.';
        const currentMarkup = currentTrack
            ? `<div class="queue-playing-row">
                <div class="queue-current-artwork"><img src="${escapeHtml(imageFor(currentTrack))}" alt="" loading="eager" /></div>
                <div class="queue-current-copy"><span class="queue-current-label">Now playing</span><strong id="queue-current-title" class="queue-current-title"><span class="queue-playing-equalizer${isPaused ? ' is-paused' : ''}" aria-hidden="true"></span><span class="queue-current-title-text">${escapeHtml(titleFor(currentTrack))}</span></strong><p>${escapeHtml(artistFor(currentTrack))}</p></div>
            </div>`
            : `<div class="queue-playing-row queue-playing-row-empty"><div class="queue-empty-artwork">${icon('list-music', 20)}</div><div class="queue-current-copy"><span class="queue-current-label">Now playing</span><strong id="queue-current-title">Nothing playing</strong><p>Start a track to build your queue.</p></div></div>`;
        const rows = upNext.length
            ? upNext
                  .map((track, offset) => {
                      const index = currentIndex + offset + 1;
                      const queuedMode = this.manuallyQueuedTracks.get(String(track.id));
                      const isPinnedNext = queuedMode === 'next';
                      const isManualQueue = queuedMode === 'queue';
                      const rowClass = `queue-track-row${staticRowClass}${isPinnedNext ? ' is-pinned-next' : ''}${isManualQueue ? ' is-manually-queued' : ''}`;
                      const badge = isPinnedNext
                          ? `<span class="queue-track-badge">${icon('sparkles', 11)} Pinned next</span>`
                          : isManualQueue
                            ? '<span class="queue-track-badge">Added to queue</span>'
                            : '';
                      return `<div class="${rowClass}" style="--queue-order:${offset};--queue-delay:${Math.min(offset, 12) * 34}ms;${rowMotionStyle}" data-track-id="${escapeHtml(String(track.id))}" data-queue-index="${index}" data-draggable="${String(Boolean(queue.length))}" draggable="${String(Boolean(queue.length))}"><button type="button" class="queue-track-main" data-queue-index="${index}" ${queue.length ? '' : 'data-play-next'} aria-label="Play ${escapeHtml(titleFor(track))}"><img src="${escapeHtml(imageFor(track))}" alt="" loading="lazy" /><span class="queue-track-copy">${badge}<strong>${escapeHtml(titleFor(track))}</strong><small>${escapeHtml(artistFor(track))}</small></span></button><button type="button" class="queue-track-remove" data-remove-queue-index="${index}" aria-label="Remove ${escapeHtml(titleFor(track))} from queue">${icon('x', 16)}</button><span class="queue-drag-handle" aria-label="Drag ${escapeHtml(titleFor(track))} to reorder" title="Drag to reorder">${icon('grip', 16)}</span></div>`;
                  })
                  .join('')
            : `<div class="queue-list-empty"><span>${icon('list-music', 18)}</span><strong>Nothing else is lined up</strong><p>${escapeHtml(emptyQueueCopy)}</p></div>`;
        const listMarkup = `<section class="queue-list-section" aria-labelledby="queue-up-next-title"><div class="queue-list-heading"><div><h2 id="queue-up-next-title">Next Up from ${sourceLink}</h2><p>${upNext.length} ${upNext.length === 1 ? 'track' : 'tracks'} <span aria-hidden="true">·</span> ${escapeHtml(durationLabel)} <span class="queue-source-context">· ${escapeHtml(sourceContext)}</span></p></div><button type="button" class="queue-clear-button" data-queue-clear${upNext.length ? '' : ' disabled'}>Clear</button></div><div class="queue-track-list">${rows}</div></section>`;
        const endlessUnavailable = repeatMode !== REPEAT_MODE.OFF;
        const endlessPressed = !!(this.player?.autoplayEnabled || this.player?.radioEnabled) && !endlessUnavailable;
        const queueBody = `<section class="queue-playing-section" aria-labelledby="queue-playing-title"><div class="queue-section-heading"><h2 id="queue-playing-title">Playing from: ${sourceLink}</h2></div>${currentMarkup}</section><div class="queue-quick-actions" aria-label="Queue settings"><button type="button" role="switch" class="queue-quick-action queue-endless-card${endlessPressed ? ' is-enabled' : ''}${endlessUnavailable ? ' is-unavailable' : ''}" data-endless-toggle aria-pressed="${String(endlessPressed)}" aria-checked="${String(endlessPressed)}"><span class="queue-setting-copy"><span class="queue-setting-icon">${icon('infinity', 19)}</span><span><span class="queue-quick-label">Endless playback</span>${endlessUnavailable ? '<span class="queue-quick-status">Paused while repeat is on</span>' : ''}</span></span><span class="queue-switch" aria-hidden="true"><span class="queue-switch-thumb"></span></span></button>${this.renderQueueShuffleCard()}</div>${listMarkup}`;
        const isHistory = this.queueView === 'history';
        return `<div class="now-playing-panel-queue-view queue-motion-${motionReason}" aria-labelledby="queue-panel-title"><header class="queue-panel-header"><div id="queue-panel-title" class="queue-header-tabs${isHistory ? ' is-history' : ''}" role="tablist" aria-label="Queue panel"><button type="button" id="queue-tab-up-next" class="queue-view-switch${isHistory ? '' : ' is-active'}" role="tab" data-queue-view="up-next" aria-selected="${String(!isHistory)}" aria-controls="queue-panel-body" tabindex="${isHistory ? '-1' : '0'}">Queue</button><button type="button" id="queue-tab-history" class="queue-view-switch${isHistory ? ' is-active' : ''}" role="tab" data-queue-view="history" aria-selected="${String(isHistory)}" aria-controls="queue-panel-body" tabindex="${isHistory ? '0' : '-1'}">History</button></div><button type="button" class="queue-close-button" aria-label="Close queue">${icon('x', 18)}</button></header><main id="queue-panel-body" class="queue-panel-body" role="tabpanel" aria-labelledby="queue-tab-${isHistory ? 'history' : 'up-next'}">${isHistory ? this.renderHistoryPanel() : queueBody}</main></div>`;
    }

    renderQueueView(model = {}) {
        return this.renderQueue(model);
    }

    formatTrackTime(seconds, fallback = '--:--') {
        const value = Number(seconds);
        if (!Number.isFinite(value) || value < 0) return fallback;
        return `${Math.floor(value / 60)}:${String(Math.floor(value % 60)).padStart(2, '0')}`;
    }

    formatQueueTime(seconds) {
        const value = Math.max(0, Number(seconds) || 0);
        const hours = Math.floor(value / 3600);
        const minutes = Math.floor((value % 3600) / 60);
        return hours ? `${hours}h ${minutes}m` : `${minutes} min`;
    }

    getTransitionMode() {
        if (crossfadeSettings.isEnabled()) return 'crossfade';
        if (gaplessPlaybackSettings.isEnabled()) return 'gapless';
        return 'standard';
    }

    renderQueueShuffleCard() {
        const mode = getShuffleMode();
        const summary = mode === 'smart' ? 'Smart Random' : 'Real Random';
        const option = (value, label, detail) =>
            `<button type="button" class="queue-transition-option${mode === value ? ' is-selected' : ''}" data-shuffle-mode="${value}" aria-pressed="${String(mode === value)}"><span>${label}</span><small>${detail}</small>${mode === value ? '<span class="queue-option-check" aria-hidden="true"></span>' : ''}</button>`;
        return `<div class="queue-transition-card${this.transitionMenuOpen ? ' is-open' : ''}"><button type="button" class="queue-quick-action queue-transition-trigger" aria-expanded="${String(this.transitionMenuOpen)}" aria-controls="queue-shuffle-menu"><span class="queue-setting-copy"><span class="queue-setting-icon">${icon('shuffle', 19)}</span><span class="queue-transition-copy"><span class="queue-quick-label">Shuffle mode</span><small class="queue-transition-summary">${summary}</small></span></span>${icon('chevron-right', 15)}</button><div id="queue-shuffle-menu" class="queue-transition-menu"${this.transitionMenuOpen ? '' : ' hidden'}><div class="queue-transition-options">${option('smart', 'Smart Random', 'Spaces artists out')}${option('real', 'Real Random', 'Fully random order')}</div></div></div>`;
    }

    getTransitionSummary(mode) {
        if (mode === 'crossfade') return `Crossfade · ${crossfadeSettings.getDuration()} sec`;
        if (mode === 'gapless') return 'Gapless · no delay';
        return 'Standard · short delay';
    }

    renderTransitionMenu(selectedMode) {
        const option = (mode, label, detail) =>
            `<button type="button" class="queue-transition-option${selectedMode === mode ? ' is-selected' : ''}" data-transition-mode="${mode}" aria-pressed="${String(selectedMode === mode)}"><span>${label}</span><small>${detail}</small>${selectedMode === mode ? '<span class="queue-option-check" aria-hidden="true"></span>' : ''}</button>`;
        return `<div id="queue-transition-menu" class="queue-transition-menu"${this.transitionMenuOpen ? '' : ' hidden'}><div class="queue-transition-options">${option('gapless', 'Gapless', 'No space between tracks')}${option('standard', 'Standard', 'A short second of delay')}${option('crossfade', 'Crossfade', `${crossfadeSettings.getDuration()} second blend`)}</div>${selectedMode === 'crossfade' ? `<label class="queue-crossfade-control"><span>Crossfade length</span><output id="queue-crossfade-value" for="queue-crossfade-duration">${crossfadeSettings.getDuration()} s</output><input id="queue-crossfade-duration" type="range" min="1" max="12" step="1" value="${crossfadeSettings.getDuration()}" aria-label="Crossfade length" /></label>` : ''}</div>`;
    }

    renderQueueTransitionCard(transitionMode = this.getTransitionMode()) {
        return `<div class="queue-transition-card${this.transitionMenuOpen ? ' is-open' : ''}"><button type="button" class="queue-quick-action queue-transition-trigger" aria-expanded="${String(this.transitionMenuOpen)}" aria-controls="queue-transition-menu"><span class="queue-setting-icon">${icon('sliders', 17)}</span><span class="queue-transition-copy"><span class="queue-quick-label">Transition</span><small class="queue-transition-summary">${this.getTransitionSummary(transitionMode)}</small></span>${icon('chevron-right', 15)}</button>${this.renderTransitionMenu(transitionMode)}</div>`;
    }

    cleanupQueueDrag() {
        this.queueDragIndex = null;
        this.queueDropTarget = null;
        this.root?.classList.remove('is-queue-dragging');
        this.root?.querySelectorAll('.queue-track-row').forEach((row) => {
            row.classList.remove('is-dragging', 'is-drop-target');
            delete row.dataset.dropPosition;
        });
    }

    usesCanvasStage(artwork) {
        return (
            this.canvasEnabled &&
            artwork.isVideo &&
            !this.reducedMotionMedia.matches &&
            (!artwork.isMotion || getSpicyLyricsSetting('motionOnStage') === 'true')
        );
    }

    async mountMedia(model, signal, { crossfade = false } = {}) {
        if (signal.aborted || this.reducedMotionMedia.matches || !model.artwork.animatedSrc) return;
        if (!this.usesCanvasStage(model.artwork)) {
            if (!model.artwork.isMotion) return;
            const cover = this.content.querySelector('.now-playing-panel-cover');
            if (!cover) return;
            const isHls = /\.m3u8(?:$|[?#])/i.test(model.artwork.animatedSrc);
            const media = setArtworkSource(cover, model.artwork.animatedSrc, isHls ? 'video/mp4' : '');
            if (media.tagName === 'VIDEO') {
                media.poster = model.artwork.staticSrc;
                media.classList.add('cover');
                if (this.player.activeElement.paused) media.pause();
                if (isHls) {
                    await this.ui?.setupHlsVideo?.(media, { hlsUrl: model.artwork.animatedSrc }, cover, {
                        autoplay: !this.player.activeElement.paused,
                    });
                }
            }
            return;
        }
        const stage = this.content.querySelector('.now-playing-panel-media');
        if (!stage || signal.aborted || this.reducedMotionMedia.matches) return;

        const isHls = /\.m3u8(?:$|[?#])/i.test(model.artwork.animatedSrc);
        let video;
        if (isHls) {
            video = document.createElement('video');
            video.className = 'now-playing-panel-canvas';
            video.autoplay = false;
            video.loop = true;
            video.muted = true;
            video.defaultMuted = true;
            video.playsInline = true;
            video.preload = 'auto';
            video.dataset.canvasHlsUrl = model.artwork.animatedSrc;
            stage.append(video);
        } else {
            const candidate = document.createElement('img');
            candidate.className = 'now-playing-panel-canvas';
            stage.append(candidate);
            video = renderArtworkElement(candidate, model.artwork.animatedSrc, {
                video: true,
                autoplay: false,
                preload: 'auto',
            });
        }

        video.setAttribute('role', 'img');
        video.setAttribute('aria-label', `${model.title} animated artwork`);
        // The cover lives under the Canvas and takes over whenever the Canvas is not shown.
        const cover = document.createElement('div');
        cover.className = 'now-playing-panel-canvas-cover';
        cover.innerHTML = `<img src="${escapeHtml(model.artwork.staticSrc)}" alt="" draggable="false" />`;
        stage.prepend(cover);
        // A new track mounts straight into its final state; only a settings toggle plays the hand-off.
        // A skip keeps the transitions so the Canvas fades in over the previous track's fading artwork.
        if (!this.canvasHandoff) {
            if (!crossfade) stage.classList.add('is-canvas-instant');
            if (this.canvasPauseBehavior !== 'cover' || this.shouldCanvasPlay())
                stage.classList.add('is-canvas-pending');
        }
        this.canvasMedia = video;
        this.canvasStage = stage;

        const markReady = () => {
            if (
                signal.aborted ||
                video !== this.canvasMedia ||
                !video.isConnected ||
                video.dataset.canvasReady === 'true'
            )
                return;
            window.clearTimeout(this.canvasLoadTimer);
            this.canvasLoadTimer = null;
            this.canvasLoadRetryCount = 0;
            video.dataset.canvasReady = 'true';
            this.syncCanvasPlayback();
        };
        const handleLoadError = () => this.retryCanvasLoad(video);
        video.addEventListener('loadeddata', markReady);
        video.addEventListener('canplay', markReady);
        video.addEventListener('playing', markReady);
        video.addEventListener('error', handleLoadError);
        video.addEventListener('play', this.boundCanvasPlaybackStarted);
        video.addEventListener('pause', this.boundCanvasPlaybackInterrupted);
        video.addEventListener('stalled', this.boundCanvasPlaybackInterrupted);
        video.addEventListener('waiting', this.boundCanvasPlaybackInterrupted);
        if (video.readyState >= 2) markReady();

        if (typeof IntersectionObserver !== 'undefined') {
            this.canvasVisibilityObserver = new IntersectionObserver(
                () => {
                    // The player can swap to a preloaded audio deck after the
                    // panel has mounted. Re-sync after layout so Canvas follows
                    // that new active element. Visibility no longer disables it.
                    this.syncCanvasPlayback();
                },
                { root: this.content, threshold: [0, 0.01] }
            );
            this.canvasVisibilityObserver.observe(stage);
        }

        this.armCanvasLoadTimeout(video);
        if (isHls && this.ui?.setupHlsVideo) {
            await this.ui.setupHlsVideo(video, { hlsUrl: model.artwork.animatedSrc }, null, {
                preserveOnError: true,
                autoplay: false,
                onReady: () => this.syncCanvasPlayback(),
                onError: () => this.retryCanvasLoad(video),
            });
        } else if (isVideoArtwork(model.artwork.animatedSrc)) {
            video.load?.();
        }
        this.syncCanvasPlayback();
    }

    armCanvasLoadTimeout(video) {
        window.clearTimeout(this.canvasLoadTimer);
        this.canvasLoadTimer = window.setTimeout(() => {
            if (video !== this.canvasMedia || video.dataset.canvasReady === 'true') return;
            this.retryCanvasLoad(video);
        }, CANVAS_LOAD_TIMEOUT);
    }

    retryCanvasLoad(video) {
        if (video !== this.canvasMedia) return;
        if (!video.isConnected) {
            this.failCanvasMedia(video);
            return;
        }
        window.clearTimeout(this.canvasLoadTimer);
        this.canvasLoadTimer = null;
        if (this.canvasLoadRetryCount >= CANVAS_LOAD_RETRY_LIMIT) {
            this.failCanvasMedia(video);
            return;
        }

        this.canvasLoadRetryCount += 1;
        delete video.dataset.canvasReady;
        this.canvasStage?.classList.remove('is-canvas-ready', 'is-canvas-playing');
        this.canvasLoadTimer = window.setTimeout(() => {
            this.canvasLoadTimer = null;
            if (video !== this.canvasMedia || !video.isConnected) return;
            this.armCanvasLoadTimeout(video);
            const hlsUrl = video.dataset.canvasHlsUrl;
            if (hlsUrl && this.ui?.setupHlsVideo) {
                video._hls?.destroy?.();
                video._hls = null;
                void this.ui
                    .setupHlsVideo(video, { hlsUrl }, null, {
                        preserveOnError: true,
                        autoplay: false,
                        onReady: () => this.syncCanvasPlayback(),
                        onError: () => this.retryCanvasLoad(video),
                    })
                    .catch(() => this.retryCanvasLoad(video));
            } else {
                video.load?.();
            }
        }, CANVAS_RETRY_DELAY);
    }

    failCanvasMedia(video = this.canvasMedia) {
        if (!video || video !== this.canvasMedia) return;
        const failedStage = this.canvasStage;
        window.clearTimeout(this.canvasLoadTimer);
        this.canvasLoadTimer = null;
        this.canvasLoadRetryCount = 0;
        window.clearTimeout(this.canvasRetryTimer);
        this.canvasRetryTimer = null;
        this.canvasRetryCount = 0;
        this.canvasVisibilityObserver?.disconnect();
        this.canvasVisibilityObserver = null;
        this.background?.followVideo?.(null);
        // Without a Canvas to defer to, the background falls back to the cover.
        if (this.model) void this.background?.setSource(this.model.artwork.staticSrc, { deferToVideo: false });
        this.releaseCanvasVideo(video);
        video.remove();
        this.canvasMedia = null;
        if (failedStage) {
            const errorStage = document.createElement('div');
            errorStage.className = 'now-playing-panel-media is-canvas-failed';
            errorStage.setAttribute('role', 'status');
            errorStage.textContent = 'Canvas unavailable';
            failedStage.replaceWith(errorStage);
            this.canvasStage = errorStage;
        }
    }

    syncCanvasPlayback() {
        const video = this.canvasMedia;
        const stage = this.canvasStage;
        if (!video || !stage) return;
        this.syncPlaybackElement();
        const reducedMotion = this.reducedMotionMedia.matches;
        const shouldPlay = this.shouldCanvasPlay();
        stage.classList.toggle(
            'is-canvas-ready',
            this.canvasEnabled && video.dataset.canvasReady === 'true' && !reducedMotion
        );
        const ready = this.canvasEnabled && video.dataset.canvasReady === 'true' && !reducedMotion;
        // The first decoded frame is visible even when the music has not resumed yet.
        const keepFrame = ready && this.canvasPauseBehavior === 'pause';
        stage.classList.toggle('is-canvas-playing', keepFrame || (ready && shouldPlay && !video.paused));
        if (shouldPlay) {
            void video
                .play()
                .then(() => {
                    if (video === this.canvasMedia && video.isConnected) {
                        stage.classList.toggle('is-canvas-playing', ready);
                        this.settleCanvasStage(stage, ready, true);
                        this.syncCanvasBackground();
                    }
                })
                .catch(() => this.boundCanvasPlaybackInterrupted());
        } else {
            video.pause();
            stage.classList.toggle('is-canvas-playing', keepFrame);
            this.settleCanvasStage(stage, ready, false);
        }
        this.syncCanvasBackground();
    }

    // Once the first frame decision is made, drop the no-transition mount state so later changes animate.
    settleCanvasStage(stage, ready, playing) {
        if (
            !ready ||
            (!stage.classList.contains('is-canvas-instant') && !stage.classList.contains('is-canvas-pending'))
        )
            return;
        if (playing && !stage.classList.contains('is-canvas-playing')) return;
        stage.classList.remove('is-canvas-pending');
        window.setTimeout(() => stage.classList.remove('is-canvas-instant'), 80);
    }

    // The fluid background follows Canvas only while Canvas is what the panel shows.
    syncCanvasBackground() {
        const video = this.canvasMedia;
        const shown = Boolean(this.canvasStage?.classList.contains('is-canvas-playing'));
        const stageAllowed = !this.model?.artwork.isMotion || getSpicyLyricsSetting('motionOnStage') === 'true';
        const follow = shown && stageAllowed && !this.expandedLyrics && this.canvasBackgroundSource === 'canvas';
        // Back on the cover, the fluid background follows the cover instead of the frozen Canvas.
        const coverBackground =
            !shown &&
            this.canvasPauseBehavior === 'cover' &&
            this.canvasBackgroundSource === 'canvas' &&
            this.canvasStage?.classList.contains('is-canvas-ready') &&
            !this.expandedLyrics;
        if (coverBackground !== Boolean(this.canvasCoverBackground) && this.model) {
            this.canvasCoverBackground = coverBackground;
            void this.background?.setSource(this.model.artwork.staticSrc, { deferToVideo: !coverBackground });
            // A paused background is frozen, so it needs a moment of motion to crossfade to the cover.
            window.clearTimeout(this.canvasCoverSettleTimer);
            this.canvasCoverSettling = coverBackground;
            if (coverBackground) {
                this.canvasCoverSettleTimer = window.setTimeout(() => {
                    this.canvasCoverSettling = false;
                    this.background?.setKeepAnimating?.(false);
                }, 1600);
            }
        }
        this.background?.followVideo?.(follow ? video : null);
        this.background?.setKeepAnimating?.(
            (follow && this.canvasPauseBehavior === 'play') || Boolean(this.canvasCoverSettling)
        );
    }

    shouldCanvasPlay() {
        this.syncPlaybackElement();
        const audioPlaying = Boolean(this.canvasPlaybackElement && !this.canvasPlaybackElement.paused);
        const visible = this.isOpen && !this.fullscreenVisible && !this.expandedLyrics && !document.hidden;
        const mayPlay = audioPlaying || this.canvasPauseBehavior === 'play';
        return this.canvasEnabled && visible && mayPlay && !this.reducedMotionMedia.matches;
    }

    cleanupMedia() {
        this.canvasCoverBackground = false;
        this.canvasCoverSettling = false;
        window.clearTimeout(this.canvasCoverSettleTimer);
        window.clearTimeout(this.canvasLoadTimer);
        this.canvasLoadTimer = null;
        this.canvasLoadRetryCount = 0;
        window.clearTimeout(this.canvasRetryTimer);
        this.canvasRetryTimer = null;
        this.canvasVisibilityObserver?.disconnect();
        this.canvasVisibilityObserver = null;
        this.background?.followVideo?.(null);
        this.content?.querySelectorAll('video').forEach((video) => this.releaseCanvasVideo(video));
        this.canvasMedia = null;
        this.canvasStage = null;
        this.canvasRetryCount = 0;
    }

    releaseCanvasVideo(video) {
        video.removeEventListener('play', this.boundCanvasPlaybackStarted);
        video.removeEventListener('pause', this.boundCanvasPlaybackInterrupted);
        video.removeEventListener('stalled', this.boundCanvasPlaybackInterrupted);
        video.removeEventListener('waiting', this.boundCanvasPlaybackInterrupted);
        video._hls?.destroy?.();
        video.pause();
        video.removeAttribute('src');
        video.load?.();
    }

    async mountLyrics(model, signal) {
        const card = this.content.querySelector('.now-playing-panel-lyrics');
        const host = card?.querySelector('.now-playing-panel-lyrics-host');
        if (!host) return;
        const showUnavailable = () => {
            card.dataset.lyricsUnavailable = '';
            card.hidden = !this.expandedLyrics;
            host.innerHTML =
                '<div class="now-playing-panel-lyrics-empty" role="status"><strong>No lyrics available</strong><span>We couldn’t find lyrics for this track.</span></div>';
        };
        if (model.empty || this.currentTrack?.type === 'video') {
            showUnavailable();
            return;
        }
        card.hidden = false;
        const element = await renderLyricsInContainer(
            this.currentTrack,
            () => this.player.activeElement,
            this.lyricsManager,
            host,
            { signal, skeleton: true }
        );
        if (signal.aborted) return;
        if (!element) {
            showUnavailable();
            return;
        }
        this.lyricsSyncElement = element;
        const sync = card.querySelector('.now-playing-panel-lyrics-sync');
        element.addEventListener(
            'lyrics-sync-change',
            (event) => {
                const visible = !this.collapsedLyrics && event.detail.offSync;
                sync.classList.toggle('Visible', visible);
                sync.classList.toggle('Above', visible && event.detail.direction === 'Above');
                sync.inert = !visible;
                sync.setAttribute('aria-hidden', String(!visible));
                if (visible) {
                    const label =
                        event.detail.direction === 'Above'
                            ? 'Scroll up to the current line'
                            : 'Scroll down to the current line';
                    sync.setAttribute('aria-label', label);
                    sync.title = label;
                }
            },
            { signal }
        );
    }

    syncLyricsButtonState() {
        const button = document.getElementById('toggle-lyrics-btn');
        const active = this.isOpen && this.activeView !== 'queue' && this.expandedLyrics;
        button?.classList.toggle('active', active);
        button?.setAttribute('aria-pressed', String(active));
        button?.setAttribute('aria-label', active ? 'Close lyrics in Now Playing' : 'Open lyrics in Now Playing');
    }

    applyLyricsMode() {
        this.root.classList.toggle('lyrics-expanded', this.expandedLyrics);
        this.syncLyricsButtonState();
        const card = this.root.querySelector('.now-playing-panel-lyrics');
        card?.classList.toggle('is-collapsed', this.collapsedLyrics);
        if (card?.hasAttribute('data-lyrics-unavailable')) card.hidden = !this.expandedLyrics;
        const lyricsHost = this.root.querySelector('.now-playing-panel-lyrics-host');
        lyricsHost?.setAttribute('aria-hidden', String(this.collapsedLyrics));
        if (lyricsHost) lyricsHost.inert = this.collapsedLyrics;
        const sync = this.root.querySelector('.now-playing-panel-lyrics-sync');
        if (sync) {
            const direction = this.lyricsSyncElement?.getOffSyncDirection?.();
            const visible = !this.collapsedLyrics && direction !== null && direction !== undefined;
            sync.classList.toggle('Visible', visible);
            sync.classList.toggle('Above', visible && direction === 'Above');
            sync.inert = !visible;
            sync.setAttribute('aria-hidden', String(!visible));
        }
        const expand = this.root.querySelector('.now-playing-panel-lyrics-expand');
        expand?.setAttribute('aria-expanded', String(this.expandedLyrics));
        expand?.setAttribute('aria-label', this.expandedLyrics ? 'Collapse lyrics panel' : 'Expand lyrics in panel');
        const collapse = this.root.querySelector('.now-playing-panel-lyrics-collapse');
        collapse?.setAttribute('aria-expanded', String(!this.collapsedLyrics));
        collapse?.setAttribute(
            'aria-label',
            this.expandedLyrics
                ? 'Return to lyrics preview'
                : this.collapsedLyrics
                  ? 'Show lyrics preview'
                  : 'Hide lyrics preview'
        );
        this.applyCanvasMode();
        this.syncCanvasPlayback();
        this.syncScrolled();
    }

    cancelLyricsTransition() {
        if (!this.lyricsViewTransition) return;
        this.lyricsViewTransition.transition.skipTransition();
        this.lyricsViewTransition = null;
        const root = document.documentElement;
        delete root.dataset.lyricsMotion;
        root.style.removeProperty('--lyrics-preview-inset');
        root.style.removeProperty('--lyrics-preview-offset');
    }

    setLyricsPreviewInset() {
        const panel = this.content.parentElement.getBoundingClientRect();
        const card = this.root.querySelector('.now-playing-panel-lyrics');
        const preview = card?.getBoundingClientRect();
        if (!preview || !preview.width || preview.bottom <= panel.top || preview.top >= panel.bottom) return;

        const top = Math.max(0, preview.top - panel.top);
        const right = Math.max(0, panel.right - preview.right);
        const height = Math.min(panel.bottom, preview.bottom) - Math.max(panel.top, preview.top);
        const left = Math.max(0, preview.left - panel.left);
        const radius = getComputedStyle(card).borderTopLeftRadius;
        const style = document.documentElement.style;
        style.setProperty(
            '--lyrics-preview-inset',
            `inset(0 ${right}px ${panel.height - height}px ${left}px round ${radius})`
        );
        style.setProperty('--lyrics-preview-offset', `${top}px`);
    }

    setExpandedLyrics(expanded) {
        if (this.lyricsViewTransition?.expanded === expanded) return;
        this.cancelLyricsTransition();
        if (expanded === this.expandedLyrics) return;

        const update = () => {
            if (expanded) {
                this.lyricsPreviewScroll = { trackId: this.currentTrack?.id, top: this.content.scrollTop };
            }
            this.expandedLyrics = expanded;
            this.collapsedLyrics = false;
            if (expanded && !this.isOpen) this.setOpen(true, { restoreFocus: false });
            this.applyLyricsMode();
            if (!expanded && this.lyricsPreviewScroll?.trackId === this.currentTrack?.id) {
                this.content.scrollTop = this.lyricsPreviewScroll?.top ?? 0;
                this.syncScrolled();
                this.updateScrollbar();
            }
            if (expanded && !this.root.querySelector('.now-playing-panel-lyrics')) {
                void this.render({ preserveScroll: false });
            }
        };
        const focus = () => {
            const control = this.root.querySelector(
                expanded
                    ? '.now-playing-panel-lyrics-collapse'
                    : '.now-playing-panel-lyrics:not([hidden]) .now-playing-panel-lyrics-expand'
            );
            (control || document.getElementById('toggle-lyrics-btn'))?.focus({ preventScroll: true });
        };

        // The side panel already slides in from its collapsed rail.
        if (!this.isOpen || !document.startViewTransition) {
            update();
            focus();
            return;
        }

        const root = document.documentElement;
        root.dataset.lyricsMotion = expanded ? 'opening' : 'closing';
        if (expanded) this.setLyricsPreviewInset();
        const transition = document.startViewTransition(() => {
            if (this.lyricsViewTransition?.transition !== transition || !this.isOpen || this.activeView === 'queue')
                return;
            update();
            if (!expanded) this.setLyricsPreviewInset();
        });
        this.lyricsViewTransition = { expanded, transition };
        // Skipping before capture rejects ready even when the transition finishes cleanly.
        void transition.ready.catch(() => undefined);
        const finish = () => {
            if (this.lyricsViewTransition?.transition !== transition) return;
            this.lyricsViewTransition = null;
            delete root.dataset.lyricsMotion;
            root.style.removeProperty('--lyrics-preview-inset');
            root.style.removeProperty('--lyrics-preview-offset');
            if (this.isOpen && this.activeView !== 'queue') focus();
        };
        transition.finished.then(finish, finish);
    }

    applyCanvasMode() {
        const body = this.root.querySelector('.now-playing-panel-body');
        const toggle = this.root.querySelector('[data-canvas-toggle]');
        body?.classList.toggle('is-canvas-expanded', this.canvasExpanded);
        toggle?.setAttribute('aria-expanded', String(this.canvasExpanded));
        toggle?.setAttribute(
            'aria-label',
            `${this.canvasExpanded ? 'Collapse' : 'Expand'} ${this.model?.title || 'track'} Canvas artwork`
        );
    }

    async shareTrack() {
        if (!this.currentTrack) return;
        await copyShareLink('track', this.currentTrack);
    }

    showCredits() {
        const dialog = document.createElement('dialog');
        dialog.className = 'now-playing-panel-dialog';
        dialog.innerHTML = `<div><header><h2>Credits</h2><button type="button" aria-label="Close">${icon('x')}</button></header>${this.model.credits
            .map(
                (credit) => `<p><strong>${escapeHtml(credit.name)}</strong><span>${escapeHtml(credit.role)}</span></p>`
            )
            .join('')}</div>`;
        document.body.appendChild(dialog);
        dialog.querySelector('button').addEventListener('click', () => dialog.close());
        dialog.addEventListener('close', () => dialog.remove());
        dialog.showModal();
    }

    async syncArtistLikeState() {
        const button = this.root.querySelector('.now-playing-panel-artist-like');
        if (!button || !this.model?.artist?.id) return;
        const liked = await db.isFavorite('artist', this.model.artist.id);
        button.innerHTML = this.ui?.createHeartIcon?.(liked) || icon('heart');
        button.classList.toggle('active', liked);
        button.setAttribute('aria-pressed', String(liked));
        button.setAttribute('aria-label', `${liked ? 'Unlike' : 'Like'} ${this.model.artist.name}`);
        button.title = liked ? 'Unlike artist' : 'Like artist';
    }

    syncArtistStreamCount() {
        const element = this.root.querySelector('[data-artist-streams]');
        if (!element || !this.model?.artist?.id) return;
        const streams = listeningTracker.getArtistSignal(this.model.artist.id)?.playCount || 0;
        element.textContent = formatStreams(streams);
    }

    handleContextMenu(event) {
        const button = event.target.closest('.now-playing-panel-save');
        if (!button || !this.currentTrack) return;
        event.preventDefault();
        document.dispatchEvent(new CustomEvent('track-save-panel-open', { detail: { button } }));
    }

    async handleClick(event) {
        const canvasToggle = event.target.closest('[data-canvas-toggle]');
        if (canvasToggle) {
            this.canvasExpanded = !this.canvasExpanded;
            this.applyCanvasMode();
            return;
        }
        const button = event.target.closest('button, a');
        if (!button) return;
        if (button.matches('.now-playing-panel-close')) return this.setOpen(false);
        if (button.matches('.now-playing-panel-context') && button.dataset.href) return navigate(button.dataset.href);
        if (button.matches('.now-playing-panel-track-title') && button.dataset.albumId)
            return navigate(`/album/${button.dataset.albumId}`);
        if (button.matches('.now-playing-panel-menu') && this.currentTrack) {
            document.dispatchEvent(
                new CustomEvent('open-current-track-context-menu', {
                    detail: { track: this.currentTrack, anchor: button },
                })
            );
            return;
        }
        if (button.matches('.now-playing-panel-fullscreen')) return void this.ui?.openCurrentTrackFullscreen?.();
        if (button.matches('.now-playing-panel-share')) return void this.shareTrack();
        if (button.matches('.now-playing-panel-save')) {
            document.getElementById('now-playing-like-btn')?.click();
            return;
        }
        if (button.matches('.now-playing-panel-lyrics-sync')) {
            this.lyricsSyncElement?.resync?.();
            button.hidden = true;
            return;
        }
        if (button.matches('.now-playing-panel-lyrics-popup')) {
            void openSpicyLyricsPopup(this.player, this.lyricsManager).catch((error) =>
                showNotification(error.message)
            );
            return;
        }
        if (button.matches('.now-playing-panel-lyrics-fullscreen')) {
            void Promise.resolve(this.ui?.openCurrentTrackFullscreen?.()).then(() => {
                const overlay = document.getElementById('fullscreen-cover-overlay');
                if (overlay && (!this.ui.fullscreenLyricsVisible || this.ui.fullscreenQueueVisible)) {
                    this.ui.toggleFullscreenLyrics(overlay);
                }
            });
            return;
        }
        if (button.matches('.now-playing-panel-lyrics-expand')) {
            this.setExpandedLyrics(!(this.lyricsViewTransition?.expanded ?? this.expandedLyrics));
            return;
        }
        if (button.matches('.now-playing-panel-lyrics-collapse')) {
            if (this.expandedLyrics) {
                this.setExpandedLyrics(false);
            } else {
                const card = this.root.querySelector('.now-playing-panel-lyrics');
                const fromHeight = card?.getBoundingClientRect().height;
                const collapseButton = card?.querySelector('.now-playing-panel-lyrics-collapse');
                const buttons = [
                    ...(card?.querySelectorAll(
                        '.now-playing-panel-lyrics-actions :is(.now-playing-panel-lyrics-fullscreen, .now-playing-panel-lyrics-expand)'
                    ) || []),
                ];
                const closing = !this.collapsedLyrics;
                const buttonRects = closing
                    ? new Map(buttons.map((item) => [item, item.getBoundingClientRect()]))
                    : null;
                card?.classList.add('lyrics-controls-transitioning');
                this.collapsedLyrics = !this.collapsedLyrics;
                this.applyLyricsMode();
                const destinationRects = closing
                    ? buttonRects
                    : new Map(buttons.map((item) => [item, item.getBoundingClientRect()]));
                const buttonAnimations = [];
                const toHeight = this.collapsedLyrics ? 56 : 300;
                if (card && fromHeight > 0 && typeof card.animate === 'function') {
                    const animation = card.animate(
                        [
                            { height: `${fromHeight}px`, minHeight: `${fromHeight}px` },
                            { height: `${toHeight}px`, minHeight: `${toHeight}px` },
                        ],
                        {
                            duration: this.reducedMotionMedia?.matches ? 1 : 360,
                            easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
                        }
                    );
                    animation.onfinish = () => animation.cancel();
                }
                const collapseRect = collapseButton?.getBoundingClientRect();
                if (collapseRect && !this.reducedMotionMedia?.matches) {
                    for (const button of buttons) {
                        const rect = destinationRects.get(button);
                        if (!rect) continue;
                        const dx = collapseRect.left + collapseRect.width / 2 - (rect.left + rect.width / 2);
                        const dy = collapseRect.top + collapseRect.height / 2 - (rect.top + rect.height / 2);
                        const frames = closing
                            ? [
                                  { opacity: 1, transform: 'translate(0, 0) scale(1)' },
                                  { opacity: 0, transform: `translate(${dx}px, ${dy}px) scale(0.65)` },
                              ]
                            : [
                                  { opacity: 0, transform: `translate(${dx}px, ${dy}px) scale(0.65)` },
                                  { opacity: 1, transform: 'translate(0, 0) scale(1)' },
                              ];
                        const animation = button.animate(frames, {
                            duration: 280,
                            easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
                            fill: 'forwards',
                        });
                        buttonAnimations.push(animation);
                    }
                }
                window.setTimeout(
                    () => {
                        card?.classList.remove('lyrics-controls-transitioning');
                        buttonAnimations.forEach((animation) => animation.cancel());
                    },
                    this.reducedMotionMedia?.matches ? 20 : 380
                );
            }
            return;
        }
        if (button.matches('.queue-close-button')) return this.closeQueue();
        if (button.matches('.queue-view-switch')) {
            const nextView = button.dataset.queueView || 'up-next';
            this.switchQueueView(nextView);
            return;
        }
        if (button.matches('[data-history-search-toggle]')) {
            this.queueLayer?.querySelector('#queue-history-search')?.focus({ preventScroll: true });
            return;
        }
        if (button.matches('[data-history-search-clear]')) {
            this.clearHistorySearch();
            return;
        }
        if (button.matches('[data-history-load-more]')) {
            this.loadMoreHistory();
            return;
        }
        if (button.matches('[data-history-track-id]')) {
            event.stopPropagation();
            await this.playHistoryTrack(button.dataset.historyTrackId);
            return;
        }
        if (button.matches('.queue-source-link') && button.dataset.queueSourceHref)
            return navigate(button.dataset.queueSourceHref);
        if (button.matches('[data-queue-clear]')) {
            if (!this.player?.clearQueue || !this.player.getCurrentQueue?.().length) return;
            this.queueMotionReason = 'clear';
            await this.player.clearQueue();
            showNotification('Queue cleared');
            return;
        }
        if (button.matches('[data-queue-playback-toggle]')) {
            const primaryControl = document.querySelector('.now-playing-bar .play-pause-btn');
            if (primaryControl) primaryControl.click();
            else if (this.player?.activeElement?.paused) await this.player.activeElement.play?.();
            else this.player?.activeElement?.pause?.();
            this.syncQueuePlaybackButtons();
            return;
        }
        if (button.matches('[data-endless-toggle]')) {
            if ((this.player?.repeatMode ?? REPEAT_MODE.OFF) !== REPEAT_MODE.OFF) {
                return;
            }
            if (this.player.autoplayEnabled || this.player.radioEnabled) {
                this.player.disableRadio();
                this.player.disableAutoplay();
            } else {
                this.player.enableAutoplay();
                const queue = this.player.getCurrentQueue();
                if (this.player.currentQueueIndex >= queue.length - 3 && queue.length) {
                    void this.player.fetchAutoplayRecommendations();
                }
            }
            this.syncEndlessButton();
            this.root.querySelector('[data-endless-toggle]')?.focus({ preventScroll: true });
            return;
        }
        if (button.matches('.queue-transition-trigger')) {
            this.transitionMenuOpen = !this.transitionMenuOpen;
            const transitionCard = button.closest('.queue-transition-card');
            const transitionMenu = transitionCard?.querySelector('.queue-transition-menu');
            window.clearTimeout(this.queueTransitionCloseTimer);
            if (this.transitionMenuOpen) transitionMenu?.removeAttribute('hidden');
            transitionCard?.classList.toggle('is-open', this.transitionMenuOpen);
            button.setAttribute('aria-expanded', String(this.transitionMenuOpen));
            if (!this.transitionMenuOpen) {
                this.queueTransitionCloseTimer = window.setTimeout(() => {
                    if (!this.transitionMenuOpen) transitionMenu?.setAttribute('hidden', '');
                }, 240);
            }
            return;
        }
        if (button.matches('[data-shuffle-mode]')) {
            this.setQueueShuffleMode(button.dataset.shuffleMode);
            return;
        }
        if (button.matches('.queue-loop-button')) {
            await this.cycleQueueRepeatMode();
            return;
        }
        if (button.matches('.queue-track-remove')) {
            event.stopPropagation();
            this.queueMotionReason = 'remove';
            await this.player?.removeFromQueue?.(Number(button.dataset.removeQueueIndex));
            return;
        }
        if (button.matches('.queue-track-main[data-queue-index]') && !button.matches('[data-play-next]')) {
            await this.player?.playAtIndex?.(Number(button.dataset.queueIndex));
            return;
        }
        if (button.matches('[data-play-next]')) {
            await this.player?.playAtIndex?.(this.player.currentQueueIndex + 1);
            return;
        }
        if (button.matches('.now-playing-panel-open-queue')) return this.openQueue();
        if (button.matches('.now-playing-panel-show-credits')) return this.showCredits();
        if (button.matches('.now-playing-panel-show-tour')) {
            const list = this.root.querySelector('.now-playing-panel-tour-list');
            list.innerHTML = this.model.tourDates.map((item) => this.renderTourEvent(item)).join('');
            button.remove();
            return;
        }
        if (button.matches('.now-playing-panel-artist-like') && this.model?.artist?.id) {
            const artist = { ...this.model.artist, type: 'artist' };
            const liked = await db.toggleFavorite('artist', artist);
            await syncManager.syncLibraryItem('artist', artist, liked);
            await this.syncArtistLikeState();
            showNotification(`${liked ? 'Liked' : 'Unliked'} ${artist.name}`);
            return;
        }
        const artistButton = button.closest('[data-artist-id]');
        if (artistButton?.dataset.artistId) return navigate(`/artist/${artistButton.dataset.artistId}`);
        if (button.matches('.now-playing-panel-video')) {
            if (button.dataset.trackId) return navigate(`/track/${button.dataset.trackId}`);
            if (button.dataset.href) window.open(button.dataset.href, '_blank', 'noopener,noreferrer');
        }
    }

    handleInput(event) {
        if (event.target.matches('#queue-history-search')) {
            this.historySearchQuery = event.target.value;
            this.historyVisibleCount = HISTORY_INITIAL_RENDER_COUNT;
            this.historyRevealedKeys.clear();
            const clearButton = this.queueLayer?.querySelector('[data-history-search-clear]');
            if (clearButton) clearButton.hidden = !this.historySearchQuery;
            this.refreshHistoryResults();
            return;
        }
        if (!event.target.matches('#queue-crossfade-duration')) return;
        const duration = crossfadeSettings.setDuration(event.target.value);
        const output = this.root.querySelector('#queue-crossfade-value');
        if (output) output.textContent = `${duration} s`;
        const control = event.target.closest('.queue-crossfade-control');
        control?.classList.add('is-adjusting');
        window.clearTimeout(this.queueCrossfadeAnimationTimer);
        this.queueCrossfadeAnimationTimer = window.setTimeout(() => control?.classList.remove('is-adjusting'), 180);
    }

    syncQueuePlaybackIndicator() {
        const paused = this.player?.activeElement?.paused !== false;
        for (const indicator of this.root.querySelectorAll('.queue-playing-equalizer')) {
            indicator.classList.toggle('is-paused', paused);
        }
    }

    syncQueuePlaybackButtons() {
        if (this.activeView !== 'queue') return;
        const paused = this.player?.activeElement?.paused !== false;
        for (const button of this.root.querySelectorAll('[data-queue-playback-toggle]')) {
            button.innerHTML = icon(paused ? 'play' : 'pause', 17);
            button.setAttribute('aria-label', paused ? 'Play' : 'Pause');
            button.setAttribute('aria-pressed', String(!paused));
        }
    }

    syncEndlessButton() {
        const button = this.root?.querySelector('[data-endless-toggle]');
        if (!button) return;
        const unavailable = (this.player?.repeatMode ?? REPEAT_MODE.OFF) !== REPEAT_MODE.OFF;
        const enabled = Boolean(this.player?.autoplayEnabled || this.player?.radioEnabled) && !unavailable;
        button.classList.toggle('is-enabled', enabled);
        button.classList.toggle('is-unavailable', unavailable);
        button.setAttribute('aria-pressed', String(enabled));
        button.setAttribute('aria-checked', String(enabled));
        const status = button.querySelector('.queue-quick-status');
        if (unavailable && !status) {
            const copy = button.querySelector('.queue-setting-copy > span:last-child');
            copy?.insertAdjacentHTML('beforeend', '<span class="queue-quick-status">Paused while repeat is on</span>');
        } else if (!unavailable) {
            status?.remove();
        }
    }

    renderQueueControls({ preserveScroll = true } = {}) {
        if (this.activeView !== 'queue' || !this.queueLayer) return;
        if (this.queueView === 'history' && this.queueLayer.querySelector('.queue-history-results')) {
            this.queueMotionReason = null;
            this.queueInsertionInfo = null;
            this.queueChangeInfo = null;
            this.refreshHistoryResults();
            return;
        }
        const queueView = this.queueLayer.querySelector('.now-playing-panel-queue-view');
        const previousScroll = preserveScroll ? queueView?.scrollTop || 0 : 0;
        const motionReason = this.queueMotionReason || 'refresh';
        this.queueRowsStatic = !['advance', 'insert', 'remove', 'clear', 'reorder'].includes(motionReason);
        if (queueView) {
            this.renderQueueLayer(this.model || {}, previousScroll, { startTransition: false });
        } else if (this.content?.querySelector('.now-playing-panel-queue-view')) {
            this.headerSlot?.replaceChildren();
            this.content.innerHTML = this.renderQueueView(this.model || {});
            this.content.querySelector('.now-playing-panel-queue-view').scrollTop = previousScroll;
        }
        this.queueRowsStatic = false;
        this.syncQueueLoopButton();
    }

    getQueueRepeatState(mode = this.player?.repeatMode ?? REPEAT_MODE.OFF) {
        if (mode === REPEAT_MODE.ALL) {
            return {
                active: true,
                title: 'Repeat queue',
                actionLabel: 'Repeat queue enabled. Switch to repeat one',
            };
        }
        if (mode === REPEAT_MODE.ONE) {
            return {
                active: true,
                title: 'Repeat one',
                actionLabel: 'Repeat one enabled. Turn repeat off',
            };
        }
        return {
            active: false,
            title: 'Repeat off',
            actionLabel: 'Turn repeat on',
        };
    }

    syncQueueLoopButton({ animate = false } = {}) {
        const button = this.root?.querySelector('.queue-list-loop-button');
        if (!button) return;
        const mode = this.player?.repeatMode ?? REPEAT_MODE.OFF;
        const state = this.getQueueRepeatState(mode);
        button.classList.toggle('active', state.active);
        button.classList.toggle('is-active', state.active);
        button.classList.toggle('repeat-one', mode === REPEAT_MODE.ONE);
        button.setAttribute('aria-pressed', String(state.active));
        button.title = state.title;
        button.setAttribute('aria-label', state.actionLabel);
        if (animate) {
            button.classList.remove('icon-activated');
            void button.offsetWidth;
            button.classList.add('icon-activated');
        }
    }

    async cycleQueueRepeatMode() {
        if (typeof this.player?.toggleRepeat !== 'function') return;
        await this.player.toggleRepeat();
        this.syncQueueLoopButton();
    }

    async setQueueTransition(mode) {
        this.transitionMenuOpen = true;
        if (mode === 'crossfade') {
            gaplessPlaybackSettings.setEnabled(false);
            crossfadeSettings.setEnabled(true);
        } else if (mode === 'gapless') {
            crossfadeSettings.setEnabled(false);
            gaplessPlaybackSettings.setEnabled(true);
        } else {
            crossfadeSettings.setEnabled(false);
            gaplessPlaybackSettings.setEnabled(false);
        }
        const transitionCard = this.root?.querySelector('.queue-transition-card');
        const triggerHadFocus = document.activeElement === transitionCard?.querySelector('.queue-transition-trigger');
        if (!transitionCard) return;
        transitionCard.outerHTML = this.renderQueueTransitionCard(this.getTransitionMode());
        const nextCard = this.root?.querySelector('.queue-transition-card');
        const nextSelectedOption = nextCard?.querySelector(`[data-transition-mode="${mode}"]`);
        nextCard?.classList.add('is-changing');
        nextSelectedOption?.classList.add('is-changing');
        window.clearTimeout(this.queueTransitionChangeTimer);
        this.queueTransitionChangeTimer = window.setTimeout(() => {
            nextCard?.classList.remove('is-changing');
            nextSelectedOption?.classList.remove('is-changing');
        }, 280);
        if (triggerHadFocus) nextCard?.querySelector('.queue-transition-trigger')?.focus({ preventScroll: true });
    }

    setQueueShuffleMode(mode) {
        setShuffleMode(mode);
        const card = this.root?.querySelector('.queue-transition-card');
        const triggerHadFocus = document.activeElement === card?.querySelector('.queue-transition-trigger');
        if (!card) return;
        card.outerHTML = this.renderQueueShuffleCard();
        const nextCard = this.root?.querySelector('.queue-transition-card');
        nextCard?.classList.add('is-changing');
        nextCard?.querySelector(`[data-shuffle-mode="${mode}"]`)?.classList.add('is-changing');
        window.clearTimeout(this.queueTransitionChangeTimer);
        this.queueTransitionChangeTimer = window.setTimeout(() => {
            nextCard?.classList.remove('is-changing');
            nextCard?.querySelector(`[data-shuffle-mode="${mode}"]`)?.classList.remove('is-changing');
        }, 280);
        if (triggerHadFocus) nextCard?.querySelector('.queue-transition-trigger')?.focus({ preventScroll: true });
    }

    handleKeydown(event) {
        if (event.defaultPrevented || event.isComposing) return;
        const queueTab = event.target.closest('.queue-view-switch[role="tab"]');
        if (queueTab && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
            event.preventDefault();
            const nextView = event.key === 'ArrowLeft' || event.key === 'Home' ? 'up-next' : 'history';
            this.switchQueueView(nextView);
            this.queueLayer?.querySelector(`.queue-view-switch[data-queue-view="${nextView}"]`)?.focus();
            return;
        }
        const row = event.target.closest('.queue-track-row[data-queue-index]');
        if (row && !event.target.closest('input, textarea, select, [contenteditable="true"]')) {
            const direction = matchesShortcut(event, keyboardShortcuts.getShortcutForAction('moveTrackUp'))
                ? -1
                : matchesShortcut(event, keyboardShortcuts.getShortcutForAction('moveTrackDown'))
                  ? 1
                  : 0;
            if (direction) {
                event.preventDefault();
                event.stopPropagation();
                const from = Number(row.dataset.queueIndex);
                const to = from + direction;
                if (event.repeat || to <= this.player.currentQueueIndex || to >= this.player.getCurrentQueue().length)
                    return;
                void (async () => {
                    this.queueMotionReason = 'reorder';
                    await this.player.moveInQueue(from, to);
                    this.root
                        .querySelector(`.queue-track-main[data-queue-index="${to}"]`)
                        ?.focus({ preventScroll: true });
                })().catch(() => showNotification('Could not reorder the queue. Try again.'));
                return;
            }
        }
        if (event.key === 'Escape') {
            event.preventDefault();
            if (event.target.matches('#queue-history-search') && this.historySearchQuery) {
                this.clearHistorySearch();
                return;
            }
            if (this.activeView === 'queue') {
                this.closeQueue();
            } else if (this.lyricsViewTransition?.expanded ?? this.expandedLyrics) {
                this.setExpandedLyrics(false);
            } else {
                this.setOpen(false);
            }
            return;
        }
    }

    destroy() {
        this.cancelLyricsTransition();
        this.renderController?.abort();
        window.removeEventListener('spicy-lyrics-settings-changed', this.boundSpicySettingsChanged);
        window.clearTimeout(this.queueViewTimer);
        window.clearTimeout(this.queueTransitionCloseTimer);
        window.clearTimeout(this.queueTransitionChangeTimer);
        window.clearTimeout(this.queueCrossfadeAnimationTimer);
        ++this.queueTransitionToken;
        this.queueOpeningScheduled = false;
        this.clearQueueLayerAnimation();
        this.cancelQueueListAnimation();
        this.cancelQueueRowReflow();
        this.clearQueueAdvanceArtworkAnimation();
        this.cancelQueueCoverAnimation();
        this.historyLoadToken += 1;
        this.historyRevealObserver?.disconnect?.();
        this.historyRevealObserver = null;
        this.historyPaginationObserver?.disconnect?.();
        this.historyPaginationObserver = null;
        this.queueTabAnimation?.cancel?.();
        this.queueTabAnimation = null;
        this.queueCanvasAnimation?.cancel?.();
        this.queueCanvasAnimation = null;
        this.queueCanvasStage = null;
        this.restoreQueueCoverSource();
        this.cleanupQueueDrag();
        document.body.classList.remove('queue-panel-open');
        this.cleanupMedia();
        clearLyricsContainerSync(this.content);
        this.background?.dispose();
        this.fullscreenObserver?.disconnect();
        this.canvasPlaybackElement?.removeEventListener('play', this.boundPlaybackChanged);
        this.canvasPlaybackElement?.removeEventListener('pause', this.boundPlaybackChanged);
        this.canvasPlaybackElement = null;
        this.content?.removeEventListener('scroll', this.boundPanelScroll);
        this.queueLayer?.removeEventListener('scroll', this.boundQueueScroll, true);
        this.queueLayer?.remove();
        this.scrollResizeObserver?.disconnect();
        this.scrollResizeObserver = null;
        this.desktopMedia.removeEventListener?.('change', this.boundDesktopViewportChanged);
        this.reducedMotionMedia.removeEventListener?.('change', this.boundReducedMotionChanged);
        document.removeEventListener('visibilitychange', this.boundVisibilityChanged);
        window.removeEventListener('player-track-changed', this.boundTrackChanged);
        window.removeEventListener('player-canvas-changed', this.boundCanvasChanged);
        window.removeEventListener('canvas-playback-preference-changed', this.boundCanvasPreferenceChanged);
        window.removeEventListener('canvas-background-source-changed', this.boundCanvasBackgroundSourceChanged);
        window.removeEventListener('canvas-pause-behavior-changed', this.boundCanvasPauseBehaviorChanged);
        window.removeEventListener('player-queue-changed', this.boundQueueChanged);
        window.removeEventListener('player-repeat-changed', this.boundRepeatChanged);
        window.removeEventListener('autoplay-state-changed', this.boundTransitionChanged);
        window.removeEventListener('radio-state-changed', this.boundTransitionChanged);
        window.removeEventListener('queue-tracks-added', this.boundQueueTracksAdded);
        window.removeEventListener('track-metadata-updated', this.boundMetadataChanged);
        window.removeEventListener('artist-metadata-updated', this.boundMetadataChanged);
        window.removeEventListener('listening-data-updated', this.boundListeningChanged);
    }
}
