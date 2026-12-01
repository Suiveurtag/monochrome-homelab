// Fullscreen player chrome: the toolbar, the dock (title, timeline, transport, volume), the cover
// styles, the settings sheet, idle fading and the TV / remote-control mode.
//
// The DOM lives in index.html (#fullscreen-cover-overlay); it is bound once here and every
// per-session listener hangs off an AbortController that close() aborts, so reopening the player
// never stacks handlers. Lyrics, artwork and background stay with UIRenderer (ui.js).

import { db } from './db.js';
import { formatTime, REPEAT_MODE } from './utils.js';
import { createElasticVolume } from './elastic-volume.js';
import { bindIconMotion } from './player-icon-motion.js';
import { SpringTilt } from './spring-tilt.js';
import { canvasSettings, CANVAS_PAUSE_BEHAVIORS } from './canvas-settings.js';
import { visualizerSettings } from './storage.js';
import {
    getSpicyLyricsSetting,
    normalizeSpicyLyricsOffset,
    setSpicyLyricsSetting,
} from './spicy-lyrics-settings.js';
import {
    FULLSCREEN_PRESETS,
    FULLSCREEN_SETTINGS_EVENT,
    applyFullscreenPreset,
    getCoverRounded,
    getCoverStyle,
    getCoverTiltAngle,
    getFullscreenSetting,
    getFullscreenSettingRange,
    isFullscreenSettingOn,
    resetFullscreenSettings,
    setCoverRounded,
    setCoverStyle,
    setFullscreenSetting,
} from './fullscreen-settings.js';
import {
    SVG_MAXIMIZE,
    SVG_MUTE,
    SVG_REPEAT,
    SVG_REPEAT_ONE,
    SVG_VOLUME,
    SVG_VOLUME_1,
} from './icons.js';
import SVG_MINIMIZE from '!lucide/minimize.svg?svg&icon';

const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const coarsePointer = matchMedia('(hover: none), (pointer: coarse)');
const VOLUME_ICONS = { mute: SVG_MUTE, low: SVG_VOLUME_1, high: SVG_VOLUME };
const SWAP_OUT_MS = 160;
const SWAP_IN_MS = 420;
// Spicy Lyrics' Canvas Stage: the rows glide to their new place when the dock layout turns on or off.
const DOCK_GLIDE_MS = 600;
const DOCK_ROWS = '.fsp-meta, .fsp-like, .fsp-timeline, .fsp-transport, .fsp-volume-row';

const fsSetting = (key) => ({ get: () => getFullscreenSetting(key), set: (value) => setFullscreenSetting(key, value) });
const spicySetting = (key) => ({
    get: () => getSpicyLyricsSetting(key, { saved: true }),
    set: (value) => setSpicyLyricsSetting(key, value),
});

// The settings sheet, grouped in tabs. Each control reads and writes through `get`/`set`, so the
// sheet never keeps its own copy of a preference.
function settingsSchema(player) {
    const [coverMin, coverMax] = getFullscreenSettingRange('coverSize');
    const [scaleMin, scaleMax] = getFullscreenSettingRange('uiScale');
    const [stageMin, stageMax] = getFullscreenSettingRange('stageBrightness');
    return [
        {
            id: 'layout',
            label: 'Layout',
            groups: [
                {
                    title: 'Arrangement',
                    items: [
                        { kind: 'presets' },
                        {
                            kind: 'segmented',
                            label: 'Player side',
                            options: [
                                ['left', 'Left'],
                                ['right', 'Right'],
                            ],
                            ...fsSetting('side'),
                        },
                        {
                            kind: 'toggle',
                            label: 'Keep the controls under the cover',
                            description: 'Otherwise they sit at the bottom of the screen',
                            ...spicySetting('playerBelowCover'),
                        },
                        {
                            kind: 'toggle',
                            label: 'Group the top buttons',
                            ...spicySetting('groupedControls'),
                        },
                        {
                            kind: 'toggle',
                            label: 'Compact portrait layout',
                            description: 'Stack the player above the lyrics on tall screens',
                            ...spicySetting('portraitFullscreen'),
                        },
                    ],
                },
                {
                    title: 'Screen',
                    items: [
                        {
                            kind: 'segmented',
                            label: 'TV and cast mode',
                            description: 'Larger type, safe margins and arrow-key focus for remotes',
                            options: [
                                ['auto', 'Auto'],
                                ['on', 'On'],
                                ['off', 'Off'],
                            ],
                            ...fsSetting('tvMode'),
                        },
                        {
                            kind: 'range',
                            label: 'Interface size',
                            min: scaleMin,
                            max: scaleMax,
                            step: 5,
                            unit: '%',
                            ...fsSetting('uiScale'),
                        },
                        {
                            kind: 'select',
                            label: 'Hide the controls after',
                            options: [
                                ['never', 'Never'],
                                ['0.75', 'A moment (Spicy Lyrics)'],
                                ['2', '2 seconds'],
                                ['4', '4 seconds'],
                                ['8', '8 seconds'],
                                ['15', '15 seconds'],
                            ],
                            ...fsSetting('autoHide'),
                        },
                    ],
                },
                {
                    title: 'Show',
                    items: [
                        { kind: 'toggle', label: 'Cover', ...fsSetting('showCover') },
                        { kind: 'toggle', label: 'Title and artists', ...fsSetting('showMeta') },
                        { kind: 'toggle', label: 'Progress bar', ...fsSetting('showTimeline') },
                        { kind: 'toggle', label: 'Playback controls', ...fsSetting('showTransport') },
                        { kind: 'toggle', label: 'Volume', ...fsSetting('showVolume') },
                        { kind: 'toggle', label: 'Like button', ...fsSetting('showLike') },
                        { kind: 'toggle', label: 'Download and cast', ...fsSetting('showActions') },
                        { kind: 'toggle', label: 'Audio quality', ...fsSetting('showQuality') },
                        { kind: 'toggle', label: 'Clock', ...fsSetting('showClock') },
                        { kind: 'toggle', label: 'Floating lyrics button', ...fsSetting('showPopup') },
                        {
                            kind: 'select',
                            label: 'Release year',
                            options: [
                                ['off', 'Hidden'],
                                ['before', 'Before artists'],
                                ['after', 'After artists'],
                            ],
                            ...spicySetting('releaseYear'),
                        },
                        {
                            kind: 'toggle',
                            label: 'Next track in the final 30 seconds',
                            ...spicySetting('upNext'),
                        },
                        {
                            kind: 'toggle',
                            label: 'Show the queue when a song has no lyrics',
                            ...spicySetting('showQueueWithoutLyrics'),
                        },
                    ],
                },
            ],
        },
        {
            id: 'cover',
            label: 'Cover',
            groups: [
                {
                    title: 'Cover',
                    items: [
                        {
                            kind: 'segmented',
                            label: 'Style',
                            options: [
                                ['square', 'Square'],
                                ['cd', 'CD'],
                                ['tilt', '3D tilt'],
                            ],
                            get: getCoverStyle,
                            set: setCoverStyle,
                        },
                        {
                            kind: 'range',
                            label: 'Size',
                            min: coverMin,
                            max: coverMax,
                            step: 5,
                            unit: '%',
                            ...fsSetting('coverSize'),
                        },
                        {
                            kind: 'toggle',
                            label: 'Rounded corners',
                            get: () => String(getCoverRounded()),
                            set: (value) => setCoverRounded(value === 'true'),
                        },
                        { kind: 'toggle', label: 'Spin the CD while playing', ...fsSetting('cdSpin') },
                        {
                            kind: 'toggle',
                            label: 'Animate album artwork',
                            ...spicySetting('motionArtwork'),
                        },
                    ],
                },
            ],
        },
        {
            id: 'background',
            label: 'Background',
            groups: [
                {
                    title: 'Background',
                    items: [
                        {
                            kind: 'segmented',
                            label: 'Style',
                            options: [
                                ['spicy', 'Dynamic'],
                                ['solid', 'Solid'],
                                ['light', 'Visualizer'],
                            ],
                            get: () => {
                                const mode = visualizerSettings.getBackgroundMode();
                                return mode === 'fluid' ? 'spicy' : mode;
                            },
                            set: (value) => window.dispatchEvent(
                                new CustomEvent('fullscreen-background-request', { detail: { mode: value } })
                            ),
                        },
                        {
                            kind: 'toggle',
                            label: 'Music-reactive background',
                            ...spicySetting('reactiveBackground'),
                        },
                    ],
                },
                {
                    title: 'Canvas',
                    items: [
                        {
                            kind: 'toggle',
                            label: 'Play Canvas videos',
                            get: () => String(canvasSettings.isEnabled()),
                            set: (value) => canvasSettings.setEnabled(value === 'true'),
                        },
                        {
                            kind: 'segmented',
                            label: 'Canvas stage',
                            description: 'Fill the player side with the Canvas, like Spicy Lyrics',
                            options: [
                                ['auto', 'On'],
                                ['off', 'Off'],
                            ],
                            ...fsSetting('canvasStage'),
                        },
                        {
                            kind: 'range',
                            label: 'Stage brightness',
                            min: stageMin,
                            max: stageMax,
                            step: 5,
                            unit: '%',
                            ...fsSetting('stageBrightness'),
                        },
                        {
                            kind: 'select',
                            label: 'Prefer when both exist',
                            options: [
                                ['motion', 'Animated album artwork'],
                                ['canvas', 'Canvas'],
                            ],
                            ...spicySetting('canvasPreference'),
                        },
                        {
                            kind: 'toggle',
                            label: 'Use animated artwork on the stage',
                            ...spicySetting('motionOnStage'),
                        },
                        {
                            kind: 'select',
                            label: 'Background colors from',
                            options: [
                                ['canvas', 'Canvas'],
                                ['cover', 'Cover'],
                            ],
                            get: () => canvasSettings.getBackgroundSource(),
                            set: (value) => canvasSettings.setBackgroundSource(value),
                        },
                        {
                            kind: 'select',
                            label: 'While paused',
                            options: CANVAS_PAUSE_BEHAVIORS.map((value) => [
                                value,
                                { pause: 'Freeze the frame', cover: 'Show the cover', play: 'Keep playing' }[value],
                            ]),
                            get: () => canvasSettings.getPauseBehavior(),
                            set: (value) => canvasSettings.setPauseBehavior(value),
                        },
                    ],
                },
            ],
        },
        {
            id: 'lyrics',
            label: 'Lyrics',
            groups: [
                {
                    title: 'Spicy Lyrics',
                    items: [
                        {
                            kind: 'segmented',
                            label: 'Style',
                            options: [
                                ['spring', 'Spring'],
                                ['bloom', 'Bloom'],
                            ],
                            ...spicySetting('style'),
                        },
                        {
                            kind: 'segmented',
                            label: 'Font',
                            options: [
                                ['spicy', 'Spicy'],
                                ['system', 'System'],
                            ],
                            ...spicySetting('font'),
                        },
                        {
                            kind: 'range',
                            label: 'Size',
                            min: 60,
                            max: 200,
                            step: 5,
                            unit: '%',
                            ...spicySetting('size'),
                        },
                        { kind: 'offset', label: 'Timing offset', player },
                        {
                            kind: 'select',
                            label: 'Romanization',
                            options: [
                                ['off', 'Off'],
                                ['underLine', 'Under each line'],
                                ['replace', 'Replace each line'],
                            ],
                            ...spicySetting('romanization'),
                        },
                        { kind: 'toggle', label: 'Romaji as written', ...spicySetting('romajiAsWritten') },
                        {
                            kind: 'select',
                            label: 'Join split words',
                            options: [
                                ['off', 'Off'],
                                ['all', 'All words'],
                                ['steady', 'Steadily sung'],
                                ['held', 'Held words'],
                            ],
                            ...spicySetting('joinWords'),
                        },
                        { kind: 'toggle', label: 'Keep syllable pace when joining', ...spicySetting('keepSyllablePace') },
                        {
                            kind: 'select',
                            label: 'Credits',
                            options: [
                                ['off', 'Off'],
                                ['source', 'Lyrics provider'],
                                ['full', 'Provider and songwriters'],
                            ],
                            ...spicySetting('credits'),
                        },
                        { kind: 'toggle', label: 'Fade away previous lines', ...spicySetting('fadePrevious') },
                        { kind: 'toggle', label: 'Larger lyrics in Bloom', ...spicySetting('largerCinemaLyrics') },
                        { kind: 'toggle', label: 'Wider line spacing in Spring', ...spicySetting('springLineSpacing') },
                        { kind: 'toggle', label: 'Background vocal pop-out in Bloom', ...spicySetting('backgroundLinePop') },
                        { kind: 'toggle', label: 'Keep overlapping vocals visible', ...spicySetting('keepOverlappingLines') },
                    ],
                },
                {
                    title: 'Scrolling',
                    items: [
                        { kind: 'toggle', label: 'Smooth scrolling', ...spicySetting('smoothScrolling') },
                        { kind: 'toggle', label: 'Scroll-to-active button', ...spicySetting('scrollToActive') },
                        {
                            kind: 'select',
                            label: 'Auto-scroll unsynced lyrics',
                            options: [
                                ['off', 'Off'],
                                ['basic', 'Basic'],
                                ['advanced', 'Advanced'],
                            ],
                            ...spicySetting('staticScroll'),
                        },
                        {
                            kind: 'toggle',
                            label: 'Start slightly before a lyric when seeking',
                            ...spicySetting('seekCompensation'),
                        },
                    ],
                },
            ],
        },
    ];
}

let controlId = 0;
const nextControlId = (prefix) => `${prefix}-${++controlId}`;

function controlRow(label, description, control, labelFor) {
    const row = document.createElement('div');
    row.className = 'fsp-setting';
    const info = document.createElement(labelFor ? 'label' : 'div');
    info.className = 'fsp-setting-info';
    if (labelFor) info.htmlFor = labelFor;
    const name = document.createElement('span');
    name.className = 'fsp-setting-label';
    name.textContent = label;
    info.append(name);
    if (description) {
        const hint = document.createElement('span');
        hint.className = 'fsp-setting-hint';
        hint.textContent = description;
        info.append(hint);
    }
    row.append(info, control);
    return row;
}

function buildControl(item, refreshers) {
    if (item.kind === 'toggle') {
        const id = nextControlId('fsp-toggle');
        const wrap = document.createElement('span');
        wrap.className = 'fsp-switch';
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.id = id;
        input.setAttribute('role', 'switch');
        const track = document.createElement('span');
        track.className = 'fsp-switch-track';
        track.setAttribute('aria-hidden', 'true');
        wrap.append(input, track);
        input.addEventListener('change', () => item.set(String(input.checked)));
        refreshers.push(() => {
            input.checked = item.get() === 'true';
        });
        const row = controlRow(item.label, item.description, wrap, id);
        row.classList.add('is-toggle');
        return row;
    }

    if (item.kind === 'segmented') {
        const group = document.createElement('div');
        group.className = 'fsp-segmented';
        group.setAttribute('role', 'radiogroup');
        group.setAttribute('aria-label', item.label);
        const buttons = item.options.map(([value, text]) => {
            const button = document.createElement('button');
            button.type = 'button';
            button.setAttribute('role', 'radio');
            button.dataset.value = value;
            button.textContent = text;
            button.addEventListener('click', () => item.set(value));
            group.append(button);
            return button;
        });
        group.addEventListener('keydown', (event) => {
            if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
            const index = buttons.indexOf(document.activeElement);
            if (index < 0) return;
            event.preventDefault();
            event.stopPropagation();
            const next = buttons[(index + (event.key === 'ArrowRight' ? 1 : buttons.length - 1)) % buttons.length];
            next.focus();
            next.click();
        });
        refreshers.push(() => {
            const value = item.get();
            buttons.forEach((button) => {
                const on = button.dataset.value === value;
                button.setAttribute('aria-checked', String(on));
                button.tabIndex = on ? 0 : -1;
            });
        });
        const row = controlRow(item.label, item.description, group);
        row.classList.add('is-stacked');
        return row;
    }

    if (item.kind === 'select') {
        const id = nextControlId('fsp-select');
        const select = document.createElement('select');
        select.id = id;
        for (const [value, text] of item.options) select.add(new Option(text, value));
        select.addEventListener('change', () => item.set(select.value));
        refreshers.push(() => {
            select.value = item.get();
        });
        return controlRow(item.label, item.description, select, id);
    }

    if (item.kind === 'range') {
        const id = nextControlId('fsp-range');
        const wrap = document.createElement('div');
        wrap.className = 'fsp-range';
        const input = document.createElement('input');
        input.type = 'range';
        input.id = id;
        input.min = String(item.min);
        input.max = String(item.max);
        input.step = String(item.step ?? 1);
        const output = document.createElement('output');
        output.htmlFor = id;
        const paint = () => {
            output.textContent = `${input.value}${item.unit ?? ''}`;
            const fraction = (Number(input.value) - item.min) / (item.max - item.min || 1);
            input.style.setProperty('--fsp-range-fill', `${fraction * 100}%`);
        };
        input.addEventListener('input', () => {
            paint();
            item.set(input.value);
        });
        wrap.append(input, output);
        refreshers.push(() => {
            input.value = item.get();
            paint();
        });
        const row = controlRow(item.label, item.description, wrap, id);
        row.classList.add('is-stacked');
        return row;
    }

    if (item.kind === 'presets') {
        const wrap = document.createElement('div');
        wrap.className = 'fsp-presets';
        for (const [key, preset] of Object.entries(FULLSCREEN_PRESETS)) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'fsp-preset';
            button.dataset.preset = key;
            const name = document.createElement('strong');
            name.textContent = preset.label;
            const hint = document.createElement('span');
            hint.textContent = preset.description;
            button.append(name, hint);
            button.addEventListener('click', () => {
                if (preset.coverStyle) setCoverStyle(preset.coverStyle);
                applyFullscreenPreset(preset.values);
            });
            wrap.append(button);
        }
        const reset = document.createElement('button');
        reset.type = 'button';
        reset.className = 'fsp-preset-reset';
        reset.textContent = 'Reset layout';
        reset.addEventListener('click', () => resetFullscreenSettings());
        const row = document.createElement('div');
        row.className = 'fsp-setting is-stacked';
        row.append(wrap, reset);
        return row;
    }

    if (item.kind === 'offset') {
        const player = item.player;
        const wrap = document.createElement('div');
        wrap.className = 'fsp-offset';
        const scope = document.createElement('select');
        scope.setAttribute('aria-label', 'Offset applies to');
        scope.add(new Option('All songs', 'global'));
        scope.add(new Option('This song', 'track'));
        const value = document.createElement('output');
        value.setAttribute('aria-live', 'polite');
        const read = () => {
            const id = player.currentTrack?.id;
            return scope.value === 'track' && id != null
                ? normalizeSpicyLyricsOffset(localStorage.getItem(`lyrics-offset-${id}`))
                : Number(getSpicyLyricsSetting('offset', { saved: true }));
        };
        const write = (offset) => {
            const next = normalizeSpicyLyricsOffset(offset);
            const id = player.currentTrack?.id;
            if (scope.value === 'track' && id != null) {
                localStorage.setItem(`lyrics-offset-${id}`, String(next));
                window.dispatchEvent(new CustomEvent('spicy-lyrics-offset-changed', { detail: { trackId: id } }));
            } else {
                setSpicyLyricsSetting('offset', String(next));
            }
            refresh();
        };
        const steps = document.createElement('div');
        steps.className = 'fsp-offset-steps';
        for (const step of [-100, -10, 10, 100]) {
            if (step === 10) steps.append(value);
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = step > 0 ? `+${step}` : `−${Math.abs(step)}`;
            button.setAttribute('aria-label', `${step > 0 ? 'Delay' : 'Advance'} lyrics by ${Math.abs(step)} ms`);
            button.addEventListener('click', () => write(read() + step));
            steps.append(button);
        }
        const refresh = () => {
            scope.options[1].disabled = player.currentTrack?.id == null;
            if (scope.options[1].disabled) scope.value = 'global';
            value.textContent = `${read()} ms`;
        };
        scope.addEventListener('change', refresh);
        refreshers.push(refresh);
        wrap.append(scope, steps);
        const row = controlRow(item.label, 'Positive values delay the lyrics', wrap);
        row.classList.add('is-stacked');
        return row;
    }
    return document.createElement('div');
}

export class FullscreenPlayer {
    constructor({ ui, player }) {
        this.ui = ui;
        this.player = player;
        this.overlay = document.getElementById('fullscreen-cover-overlay');
        this.session = null;
        this.idleTimer = 0;
        this.clockTimer = 0;
        this.progressFrame = 0;
        this.isSeeking = false;
        this.seekFraction = 0;
        this.tilt = null;
        this.wakeLock = null;
        this.enteredDocumentFullscreen = false;
        this.settingsRefreshers = [];
        if (!this.overlay) return;

        const $ = (selector) => this.overlay.querySelector(selector);
        this.el = {
            content: $('.fsp-content'),
            layout: $('.fsp-layout'),
            media: $('.fsp-media'),
            art: $('#fullscreen-artwork-card'),
            artSurface: $('.fsp-art-surface'),
            artGlare: $('.fsp-art-glare'),
            toolbar: $('.fsp-toolbar'),
            lyricsPane: $('#fullscreen-lyrics-pane'),
            clock: $('#fsp-clock'),
            settings: $('#fsp-settings'),
            settingsButton: $('#fsp-settings-btn'),
            windowButton: $('#fsp-window-btn'),
            sideButton: $('#fsp-side-btn'),
            viewSwitch: $('.fsp-viewswitch'),
            play: $('#fs-play-pause-btn'),
            prev: $('#fs-prev-btn'),
            next: $('#fs-next-btn'),
            shuffle: $('#fs-shuffle-btn'),
            repeat: $('#fs-repeat-btn'),
            like: $('#fs-like-btn'),
            download: $('#fs-download-btn'),
            cast: $('#fs-cast-btn'),
            progressShell: $('.fsp-timeline .progress-track-shell'),
            progressBar: $('#fs-progress-bar'),
            progressFill: $('#fs-progress-fill'),
            progressHoverFill: $('#fs-progress-hover-fill'),
            progressHoverTime: $('#fs-progress-hover-time'),
            currentTime: $('#fs-current-time'),
            totalTime: $('#fs-total-duration'),
            volumeButton: $('#fs-volume-btn'),
            volumeBar: $('#fs-volume-bar'),
            volumeFill: $('#fs-volume-fill'),
            volumeHoverFill: $('#fs-volume-hover-fill'),
            volumeSlider: $('#fs-volume-slider'),
        };

        this.bindStatic();
    }

    // ---- One-time wiring --------------------------------------------------------------------

    bindStatic() {
        const { el, player } = this;
        el.play?.addEventListener('click', () => {
            player.handlePlayPause();
            this.syncPlayState();
        });
        el.prev?.addEventListener('click', () => player.playPrev());
        el.next?.addEventListener('click', () => player.playNext());
        el.shuffle?.addEventListener('click', async () => {
            await player.toggleShuffle();
            this.syncShuffle();
            if (window.renderQueueFunction) await window.renderQueueFunction();
        });
        el.repeat?.addEventListener('click', async () => {
            await player.toggleRepeat();
            this.syncRepeat();
        });
        el.like?.addEventListener('click', (event) => void this.handleLike(event));
        el.download?.addEventListener('click', () => document.getElementById('download-current-btn')?.click());
        el.cast?.addEventListener('click', () => document.getElementById('cast-btn')?.click());
        el.volumeButton?.addEventListener('click', () => this.toggleMute());

        for (const [button, recipe] of [
            [el.prev, '#prev-btn'],
            [el.next, '#next-btn'],
            [el.shuffle, '#shuffle-btn'],
            [el.repeat, '#repeat-btn'],
            [el.download, '#download-current-btn'],
            [el.cast, '#cast-btn'],
            [el.volumeButton, '#volume-btn'],
            [el.like, '#now-playing-like-btn'],
        ]) {
            bindIconMotion(button, recipe);
        }
        for (const [selector, recipe] of [
            ['#fsp-lyrics-btn', '#toggle-lyrics-btn'],
            ['#fsp-queue-btn', '#queue-btn'],
        ]) {
            bindIconMotion(this.overlay.querySelector(selector), recipe);
        }

        this.bindTimeline();
        this.bindVolume();
        this.bindToolbar();
        this.buildSettings();

        el.artSurface?.addEventListener('pointermove', (event) => {
            if (this.tilt && event.pointerType === 'mouse') this.tilt.update(event);
        });
        el.artSurface?.addEventListener('pointerleave', () => this.tilt?.reset());
        // The column slides (side swap, lyrics closing); the Canvas stage measures it once it lands.
        el.media?.addEventListener('transitionend', (event) => {
            if (event.target === el.media && event.propertyName === 'left') this.ui.fullscreenStage?.layout();
        });

        window.addEventListener(FULLSCREEN_SETTINGS_EVENT, () => this.applySettings());
        window.addEventListener('spicy-lyrics-settings-changed', () => this.applySettings());
        window.addEventListener('fullscreen-cover-settings-changed', () => this.applySettings());
        window.addEventListener('canvas-playback-preference-changed', () => this.refreshSettingsSheet());
        window.addEventListener('canvas-background-source-changed', () => this.refreshSettingsSheet());
        window.addEventListener('canvas-pause-behavior-changed', () => this.refreshSettingsSheet());
        document.addEventListener('fullscreenchange', () => this.syncWindowButton());
        this.applySettings();
    }

    bindTimeline() {
        const { progressBar: bar, progressHoverFill, progressHoverTime } = this.el;
        if (!bar) return;
        const fractionAt = (clientX) => {
            const rect = bar.getBoundingClientRect();
            return rect.width ? Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)) : 0;
        };
        const duration = () => {
            const value = this.player.activeElement?.duration;
            return Number.isFinite(value) && value > 0 ? value : this.player.currentTrack?.duration || 0;
        };
        const preview = (clientX) => {
            const fraction = fractionAt(clientX);
            if (progressHoverFill) progressHoverFill.style.width = `${fraction * 100}%`;
            if (progressHoverTime) {
                progressHoverTime.textContent = formatTime(fraction * duration());
                progressHoverTime.style.left = `${fraction * 100}%`;
            }
        };
        bar.addEventListener('pointerenter', (event) => {
            if (event.pointerType === 'touch') return;
            bar.classList.add('is-previewing');
            preview(event.clientX);
        });
        bar.addEventListener('pointermove', (event) => {
            if (event.pointerType !== 'touch' || this.isSeeking) preview(event.clientX);
            if (!this.isSeeking) return;
            this.seekFraction = fractionAt(event.clientX);
            this.paintProgress(this.seekFraction);
        });
        bar.addEventListener('pointerleave', () => bar.classList.remove('is-previewing'));
        bar.addEventListener('pointerdown', (event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            bar.setPointerCapture(event.pointerId);
            this.isSeeking = true;
            bar.classList.add('is-scrubbing');
            this.seekFraction = fractionAt(event.clientX);
            this.paintProgress(this.seekFraction);
        });
        const commit = (event) => {
            if (!this.isSeeking) return;
            this.isSeeking = false;
            bar.classList.remove('is-scrubbing');
            if (event.type === 'pointercancel') return;
            const total = duration();
            const media = this.player.activeElement;
            if (media && total) {
                media.currentTime = this.seekFraction * total;
                this.player.updateMediaSessionPositionState?.();
            }
        };
        bar.addEventListener('pointerup', commit);
        bar.addEventListener('pointercancel', commit);
        bar.addEventListener('keydown', (event) => {
            const media = this.player.activeElement;
            const total = duration();
            if (!media || !total) return;
            const step = event.shiftKey ? 30 : 5;
            let next = media.currentTime || 0;
            if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') next -= step;
            else if (event.key === 'ArrowRight' || event.key === 'ArrowUp') next += step;
            else if (event.key === 'Home') next = 0;
            else if (event.key === 'End') next = total - 1;
            else return;
            event.preventDefault();
            event.stopPropagation();
            media.currentTime = Math.max(0, Math.min(total, next));
            this.paintProgress(media.currentTime / total);
        });
    }

    bindVolume() {
        const { volumeBar: bar, volumeFill: fill, volumeSlider: input, volumeButton, volumeHoverFill } = this.el;
        if (!bar || !fill || !input) return;
        let pending = this.player.userVolume;
        let frame = 0;
        const commit = () => {
            frame = 0;
            const media = this.player.activeElement;
            if (media?.muted && pending > 0) this.setMuted(false);
            this.player.setVolume(pending);
            this.syncVolumeIcon(pending);
        };
        this.elasticVolume = createElasticVolume({
            bar,
            fill,
            input,
            startIcon: volumeButton,
            onInput: (fraction) => {
                pending = fraction;
                bar.style.setProperty('--fsp-volume-level', `${Math.round(fraction * 100)}%`);
                if (!frame) frame = requestAnimationFrame(commit);
            },
        });
        bar.addEventListener('pointermove', (event) => {
            if (event.pointerType === 'touch' || !volumeHoverFill) return;
            const rect = bar.getBoundingClientRect();
            volumeHoverFill.style.width = `${Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)) * 100}%`;
        });
        bar.addEventListener('pointerenter', () => bar.classList.add('is-previewing'));
        bar.addEventListener('pointerleave', () => bar.classList.remove('is-previewing'));
        const wheel = (event) => {
            event.preventDefault();
            const next = Math.max(0, Math.min(1, this.player.userVolume + (event.deltaY > 0 ? -0.05 : 0.05)));
            if (next > 0) this.setMuted(false);
            this.player.setVolume(next);
            this.syncVolume();
        };
        bar.addEventListener('wheel', wheel, { passive: false });
        volumeButton?.addEventListener('wheel', wheel, { passive: false });
        window.addEventListener('volume-change', () => this.syncVolume());
    }

    bindToolbar() {
        const actions = {
            lyrics: () => this.ui.toggleFullscreenLyrics(this.overlay),
            queue: () => this.ui.toggleFullscreenQueue?.(),
            'swap-side': () => this.swapSide(),
            window: () => void this.toggleDocumentFullscreen(),
            settings: () => this.toggleSettings(),
        };
        const run = (event) => {
            const button = event.target.closest('[data-fsp-action]');
            const action = button && actions[button.dataset.fspAction];
            if (!action) return;
            event.preventDefault();
            event.stopPropagation();
            action();
        };
        this.el.toolbar?.addEventListener('click', run);
        this.el.viewSwitch?.addEventListener('click', run);
    }

    buildSettings() {
        const sheet = this.el.settings;
        if (!sheet) return;
        const schema = settingsSchema(this.player);
        this.settingsRefreshers = [];
        const header = document.createElement('header');
        header.className = 'fsp-settings-header';
        const title = document.createElement('h2');
        title.id = 'fsp-settings-title';
        title.textContent = 'Fullscreen';
        const close = document.createElement('button');
        close.type = 'button';
        close.className = 'fsp-settings-close';
        close.setAttribute('aria-label', 'Close fullscreen settings');
        close.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';
        close.addEventListener('click', () => this.toggleSettings(false));
        header.append(title, close);

        const tabs = document.createElement('div');
        tabs.className = 'fsp-settings-tabs';
        tabs.setAttribute('role', 'tablist');
        tabs.setAttribute('aria-label', 'Fullscreen settings');
        const body = document.createElement('div');
        body.className = 'fsp-settings-body';
        const tabButtons = [];
        const panels = [];
        const select = (index, focus = false) => {
            tabButtons.forEach((button, i) => {
                const on = i === index;
                button.setAttribute('aria-selected', String(on));
                button.tabIndex = on ? 0 : -1;
                panels[i].hidden = !on;
            });
            if (focus) tabButtons[index].focus();
            this.settingsTab = schema[index].id;
            tabs.style.setProperty('--fsp-tab-index', String(index));
            body.scrollTop = 0;
        };
        schema.forEach((tab, index) => {
            const button = document.createElement('button');
            button.type = 'button';
            button.setAttribute('role', 'tab');
            button.id = `fsp-tab-${tab.id}`;
            button.setAttribute('aria-controls', `fsp-panel-${tab.id}`);
            button.textContent = tab.label;
            button.addEventListener('click', () => select(index));
            tabButtons.push(button);
            tabs.append(button);

            const panel = document.createElement('div');
            panel.className = 'fsp-settings-panel';
            panel.id = `fsp-panel-${tab.id}`;
            panel.setAttribute('role', 'tabpanel');
            panel.setAttribute('aria-labelledby', button.id);
            for (const group of tab.groups) {
                const section = document.createElement('section');
                section.className = 'fsp-settings-group';
                const heading = document.createElement('h3');
                heading.textContent = group.title;
                section.append(heading);
                for (const item of group.items) section.append(buildControl(item, this.settingsRefreshers));
                panel.append(section);
            }
            panels.push(panel);
            body.append(panel);
        });
        const indicator = document.createElement('span');
        indicator.className = 'fsp-settings-tab-indicator';
        indicator.setAttribute('aria-hidden', 'true');
        tabs.style.setProperty('--fsp-tab-count', String(schema.length));
        tabs.append(indicator);
        tabs.addEventListener('keydown', (event) => {
            if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
            const index = tabButtons.indexOf(document.activeElement);
            if (index < 0) return;
            event.preventDefault();
            event.stopPropagation();
            select((index + (event.key === 'ArrowRight' ? 1 : schema.length - 1)) % schema.length, true);
        });
        sheet.replaceChildren(header, tabs, body);
        sheet.setAttribute('aria-labelledby', title.id);
        select(0);
        this.refreshSettingsSheet();
        window.addEventListener('spicy-lyrics-offset-changed', () => this.refreshSettingsSheet());
        window.addEventListener('player-track-changed', () => this.refreshSettingsSheet());
    }

    refreshSettingsSheet() {
        for (const refresh of this.settingsRefreshers) refresh();
    }

    // ---- Session -----------------------------------------------------------------------------

    /** Called each time the fullscreen player is shown or its track changes. */
    open() {
        if (!this.overlay) return;
        if (!this.session) this.startSession();
        this.applySettings();
        this.syncAll();
        this.wake();
    }

    startSession() {
        const session = new AbortController();
        this.session = session;
        const { signal } = session;
        const wake = (event) => this.wake(event);
        for (const type of ['pointermove', 'pointerdown', 'wheel', 'touchstart']) {
            this.overlay.addEventListener(type, wake, { signal, passive: true });
        }
        // The player column (toolbar included) keeps the controls fully up while the pointer is on
        // it, as Spicy Lyrics' MediaBox does; the switch and the settings sheet keep them awake.
        const column = this.el.media;
        column?.addEventListener('pointerenter', (event) => {
            if (event.pointerType === 'touch') return;
            this.overlay.classList.add('fsp-controls-full');
            this.holdAwake(true);
        }, { signal });
        column?.addEventListener('pointerleave', (event) => {
            if (event.pointerType === 'touch' || !this.overlay.classList.contains('fsp-controls-full')) return;
            this.overlay.classList.remove('fsp-controls-full');
            this.holdAwake(false);
        }, { signal });
        for (const region of [this.el.viewSwitch, this.el.settings, this.el.toolbar]) {
            region?.addEventListener('pointerenter', () => this.holdAwake(true), { signal });
            region?.addEventListener('pointerleave', () => this.holdAwake(false), { signal });
        }
        // With the interface hidden nothing is left to click, so any click brings it back.
        this.overlay.addEventListener(
            'pointerdown',
            () => {
                if (this.overlay.classList.contains('ui-hidden')) this.toggleUiHidden(false);
            },
            { signal }
        );
        this.overlay.addEventListener('focusin', () => this.wake(), { signal });
        window.addEventListener('keydown', (event) => this.handleKeydown(event), { signal, capture: true });
        document.addEventListener(
            'pointerdown',
            (event) => {
                if (!this.isSettingsOpen()) return;
                if (this.el.settings.contains(event.target) || this.el.settingsButton?.contains(event.target)) return;
                this.toggleSettings(false);
            },
            { signal, capture: true }
        );

        const sync = () => this.syncPlayState();
        const media = () => [...(this.player.getAudioElements?.() ?? [this.player.activeElement]), this.player.video];
        for (const element of media()) {
            if (!element) continue;
            for (const type of ['play', 'pause', 'playing', 'ended']) element.addEventListener(type, sync, { signal });
            element.addEventListener('loadedmetadata', () => this.syncDuration(), { signal });
            element.addEventListener('volumechange', () => this.syncVolume(), { signal });
        }
        window.addEventListener('player-queue-changed', () => this.syncShuffle(), { signal });
        window.addEventListener('shuffle-mode-changed', () => this.syncShuffle(), { signal });
        window.addEventListener('player-repeat-changed', () => this.syncRepeat(), { signal });
        window.addEventListener('resize', () => this.applyResponsive(), { signal });
        coarsePointer.addEventListener('change', () => this.applySettings(), { signal });
        document.addEventListener('visibilitychange', () => void this.syncWakeLock(), { signal });

        const tick = () => {
            this.progressFrame = requestAnimationFrame(tick);
            if (document.hidden || this.isSeeking) return;
            const element = this.player.activeElement;
            const total = element?.duration;
            if (!element || !Number.isFinite(total) || total <= 0) return;
            this.paintProgress(element.currentTime / total, element.currentTime, total);
        };
        this.progressFrame = requestAnimationFrame(tick);
        this.updateClock();
        this.clockTimer = window.setInterval(() => this.updateClock(), 15000);
    }

    close() {
        this.session?.abort();
        this.session = null;
        cancelAnimationFrame(this.progressFrame);
        this.progressFrame = 0;
        window.clearTimeout(this.idleTimer);
        window.clearInterval(this.clockTimer);
        this.idleTimer = 0;
        this.clockTimer = 0;
        this.isSeeking = false;
        this.awakeHolds = 0;
        // A swap or glide still in flight would land on a hidden overlay.
        for (const animation of [...(this.swapAnimations ?? []), ...(this.dockGlides ?? [])]) animation.cancel();
        this.swapAnimations = null;
        this.dockGlides = null;
        this.toggleSettings(false, { restoreFocus: false });
        this.tilt?.destroy();
        this.tilt = null;
        this.overlay?.classList.remove('fsp-idle', 'ui-hidden', 'fsp-playing', 'fsp-controls-full', 'fsp-swapping');
        this.releaseWakeLock();
        if (this.enteredDocumentFullscreen && document.fullscreenElement) {
            void document.exitFullscreen?.().catch(() => {});
        }
        this.enteredDocumentFullscreen = false;
    }

    syncAll() {
        this.syncPlayState();
        this.syncShuffle();
        this.syncRepeat();
        this.syncVolume({ jump: true });
        this.syncDuration();
        this.syncWindowButton();
        this.refreshSettingsSheet();
    }

    // ---- State sync --------------------------------------------------------------------------

    syncPlayState() {
        const element = this.player.activeElement;
        const playing = Boolean(element && !element.paused && !element.ended);
        const { play } = this.el;
        if (play) {
            play.classList.toggle('is-paused-icon', playing);
            play.title = playing ? 'Pause' : 'Play';
            play.setAttribute('aria-label', playing ? 'Pause' : 'Play');
            play.setAttribute('aria-pressed', String(playing));
        }
        this.overlay?.classList.toggle('fsp-playing', playing);
        this.overlay?.classList.toggle('fullscreen-paused', !playing);
        this.ui.syncFullscreenStagePlayback?.(playing);
        void this.syncWakeLock();
    }

    syncShuffle() {
        const button = this.el.shuffle;
        if (!button) return;
        const active = Boolean(this.player.shuffleActive);
        button.classList.toggle('active', active);
        button.setAttribute('aria-pressed', String(active));
        button.title = active ? 'Shuffle on' : 'Shuffle off';
        button.setAttribute('aria-label', active ? 'Turn shuffle off' : 'Turn shuffle on');
    }

    syncRepeat() {
        const button = this.el.repeat;
        if (!button) return;
        const mode = this.player.repeatMode;
        const active = mode !== REPEAT_MODE.OFF;
        const one = mode === REPEAT_MODE.ONE;
        if (button.dataset.repeatMode !== String(mode)) {
            button.innerHTML = one ? SVG_REPEAT_ONE(22) : SVG_REPEAT(22);
            button.dataset.repeatMode = String(mode);
        }
        button.classList.toggle('active', active);
        button.classList.toggle('repeat-one', one);
        button.setAttribute('aria-pressed', String(active));
        const label = mode === REPEAT_MODE.OFF ? 'Repeat off' : mode === REPEAT_MODE.ALL ? 'Repeat queue' : 'Repeat one';
        button.title = label;
        button.setAttribute('aria-label', label);
    }

    syncDuration() {
        const element = this.player.activeElement;
        const total = Number.isFinite(element?.duration) && element.duration > 0
            ? element.duration
            : this.player.currentTrack?.duration || 0;
        if (this.el.totalTime) this.el.totalTime.textContent = formatTime(total);
        this.el.progressBar?.setAttribute('aria-valuemax', String(Math.round(total)));
        if (element && total) this.paintProgress(element.currentTime / total, element.currentTime, total);
        else this.paintProgress(0, 0, total);
    }

    paintProgress(fraction, current, total) {
        const { progressFill, currentTime, progressBar } = this.el;
        const clamped = Math.max(0, Math.min(1, fraction || 0));
        if (progressFill) progressFill.style.width = `${(clamped * 100).toFixed(3)}%`;
        const duration = total ?? (this.player.activeElement?.duration || this.player.currentTrack?.duration || 0);
        const position = current ?? clamped * duration;
        const label = formatTime(position);
        if (currentTime && currentTime.textContent !== label) {
            currentTime.textContent = label;
            progressBar?.setAttribute('aria-valuenow', String(Math.round(position)));
            progressBar?.setAttribute('aria-valuetext', `${label} of ${formatTime(duration)}`);
        }
    }

    syncVolumeIcon(level) {
        const button = this.el.volumeButton;
        if (!button) return;
        const state = level <= 0 ? 'mute' : level < 0.5 ? 'low' : 'high';
        if (button.dataset.volumeState === state) return;
        button.dataset.volumeFrom = button.dataset.volumeState || '';
        button.dataset.volumeState = state;
        button.innerHTML = VOLUME_ICONS[state](20);
        button.setAttribute('aria-label', state === 'mute' ? 'Unmute' : 'Mute');
        button.title = state === 'mute' ? 'Unmute' : 'Mute';
    }

    syncVolume({ jump = false } = {}) {
        const element = this.player.activeElement;
        const level = element?.muted ? 0 : this.player.userVolume;
        this.syncVolumeIcon(level);
        this.el.volumeBar?.style.setProperty('--fsp-volume-level', `${Math.round(level * 100)}%`);
        if (!this.elasticVolume) return;
        if (jump) this.elasticVolume.jump(level);
        else this.elasticVolume.sync(level);
    }

    setMuted(muted) {
        const elements = [...(this.player.getAudioElements?.() ?? []), this.player.video].filter(Boolean);
        for (const element of elements) element.muted = muted;
        localStorage.setItem('muted', String(muted));
    }

    toggleMute() {
        const element = this.player.activeElement;
        if (!element) return;
        this.setMuted(!element.muted);
        this.syncVolume();
    }

    async handleLike(event) {
        event.preventDefault();
        const track = this.player.currentTrack;
        if (!track) return;
        const type = track.type === 'video' ? 'video' : 'track';
        // A saved track opens the playlist sheet from this button, like the player bar does.
        if (await db.isFavorite(type, track.id)) {
            document.dispatchEvent(new CustomEvent('track-save-panel-open', { detail: { button: this.el.like } }));
            return;
        }
        document.getElementById('now-playing-like-btn')?.click();
    }

    // ---- Layout ------------------------------------------------------------------------------

    isTvMode() {
        const setting = getFullscreenSetting('tvMode');
        if (setting === 'on') return true;
        if (setting === 'off') return false;
        const params = new URLSearchParams(window.location.search);
        if (params.get('tv') === '1') return true;
        // Big screens driven without a fine pointer: TVs, cast receivers, set-top browsers.
        return coarsePointer.matches && window.innerWidth >= 1280 && !navigator.maxTouchPoints;
    }

    applySettings() {
        const overlay = this.overlay;
        if (!overlay) return;
        const side = getFullscreenSetting('side');
        const tv = this.isTvMode();
        const scale = Number(getFullscreenSetting('uiScale')) / 100;
        overlay.dataset.fspSide = side;
        overlay.classList.toggle('fsp-tv', tv);
        overlay.style.setProperty('--fsp-scale', String(tv ? Math.max(scale, 1.2) : scale));
        overlay.style.setProperty('--fsp-cover-scale', String(Number(getFullscreenSetting('coverSize')) / 100));
        overlay.style.setProperty('--fsp-stage-brightness', String(Number(getFullscreenSetting('stageBrightness')) / 100));
        for (const key of [
            'showCover',
            'showMeta',
            'showTimeline',
            'showTransport',
            'showVolume',
            'showLike',
            'showActions',
            'showQuality',
            'showClock',
            'showPopup',
        ]) {
            const name = key.replace(/^show/, '').toLowerCase();
            overlay.classList.toggle(`fsp-no-${name}`, !isFullscreenSettingOn(key));
        }
        for (const [setting, className] of [
            ['portraitFullscreen', 'fsp-portrait-compact'],
            ['playerBelowCover', 'fsp-dock-below-cover'],
            ['groupedControls', 'fsp-grouped-tools'],
        ]) {
            overlay.classList.toggle(className, getSpicyLyricsSetting(setting) === 'true');
        }

        const style = getCoverStyle();
        const art = this.el.art;
        if (art) {
            art.dataset.coverStyle = style;
            art.classList.toggle('is-rounded', getCoverRounded());
            art.classList.toggle('is-spinning', style === 'cd' && isFullscreenSettingOn('cdSpin'));
        }
        if (style === 'tilt' && this.session && !reduceMotion.matches) {
            if (!this.tilt) {
                this.tilt = new SpringTilt({
                    surface: this.el.artSurface,
                    card: this.el.artSurface,
                    glare: this.el.artGlare,
                    maxAngle: getCoverTiltAngle,
                });
            }
        } else if (this.tilt) {
            this.tilt.destroy();
            this.tilt = null;
        }

        if (this.el.sideButton) {
            const other = side === 'left' ? 'right' : 'left';
            this.el.sideButton.title = `Move the player to the ${other}`;
            this.el.sideButton.setAttribute('aria-label', `Move the player to the ${other}`);
        }
        this.applyResponsive();
        this.refreshSettingsSheet();
        this.scheduleIdle();
        this.updateClock();
        this.ui.onFullscreenLayoutChanged?.();
    }

    applyResponsive() {
        const overlay = this.overlay;
        if (!overlay) return;
        const { innerWidth: width, innerHeight: height } = window;
        const stacked = width <= 768 || (getSpicyLyricsSetting('portraitFullscreen') === 'true' && height > width * 1.15);
        if (overlay.classList.contains('fsp-stacked') === stacked) return;
        overlay.classList.toggle('fsp-stacked', stacked);
        this.scheduleIdle();
        this.ui.fullscreenStage?.layout();
    }

    swapSide() {
        const next = getFullscreenSetting('side') === 'left' ? 'right' : 'left';
        const overlay = this.overlay;
        const stage = overlay.querySelector('.fsp-canvas-stage');
        // Without a Canvas the column and the lyrics slide across (the `left` transitions in
        // fullscreen.css). Over a Canvas, as in Spicy Lyrics, the stage and the column drift toward
        // the new side and fade, the layout flips while nothing shows, then they drift back in.
        const dock = overlay.classList.contains('fsp-canvas-active') || overlay.classList.contains('is-video-mode');
        if (!dock || reduceMotion.matches || !this.el.media?.animate) {
            setFullscreenSetting('side', next);
            return;
        }
        this.swapAnimations?.forEach((animation) => animation.cancel());
        const drift = window.innerWidth * 0.025 * (next === 'left' ? -1 : 1);
        const targets = [this.el.media, this.el.lyricsPane, stage].filter(Boolean);
        const out = targets.map((target) =>
            target.animate([{ opacity: 1, transform: 'translateX(0)' }, { opacity: 0, transform: `translateX(${drift}px)` }], {
                duration: SWAP_OUT_MS,
                easing: 'cubic-bezier(0.4, 0, 1, 1)',
                fill: 'forwards',
            })
        );
        this.swapAnimations = out;
        out[0].finished
            .then(() => {
                if (this.swapAnimations !== out || !this.session) return;
                overlay.classList.add('fsp-swapping');
                setFullscreenSetting('side', next);
                // Style has to resolve with the slide off before it comes back.
                void this.el.media.offsetLeft;
                overlay.classList.remove('fsp-swapping');
                out.forEach((animation) => animation.cancel());
                this.swapAnimations = targets.map((target) =>
                    target.animate([{ opacity: 0, transform: `translateX(${-drift}px)` }, { opacity: 1, transform: 'translateX(0)' }], {
                        duration: SWAP_IN_MS,
                        easing: 'cubic-bezier(0.23, 1, 0.32, 1)',
                    })
                );
            })
            .catch(() => {});
    }

    /**
     * Called by the Canvas stage just before the dock layout turns on or off. Measures the rows, and
     * returns what plays them from there to their new place once the class has flipped (FLIP).
     */
    glideDock() {
        const media = this.el.media;
        if (!media || !this.session || reduceMotion.matches) return null;
        this.dockGlides?.forEach((animation) => animation.cancel());
        const rows = [...media.querySelectorAll(DOCK_ROWS)];
        const before = rows.map((row) => row.getBoundingClientRect());
        return () => {
            this.dockGlides = [];
            rows.forEach((row, index) => {
                const from = before[index];
                const to = row.getBoundingClientRect();
                const dx = from.left - to.left;
                const dy = from.top - to.top;
                if (!from.width || !to.width || (Math.abs(dx) < 1 && Math.abs(dy) < 1)) return;
                this.dockGlides.push(
                    row.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], {
                        duration: DOCK_GLIDE_MS,
                        easing: 'cubic-bezier(0.77, 0, 0.175, 1)',
                    })
                );
            });
            // The view controls change shape (a column beside the cover, a row in the corner), so they
            // fade into their new place instead of gliding.
            const toolbar = this.el.toolbar;
            if (toolbar) {
                this.dockGlides.push(
                    toolbar.animate([{ opacity: 0 }, { opacity: getComputedStyle(toolbar).opacity }], {
                        duration: DOCK_GLIDE_MS,
                        easing: 'cubic-bezier(0.23, 1, 0.32, 1)',
                    })
                );
            }
        };
    }

    // ---- Toolbar actions ---------------------------------------------------------------------

    toggleUiHidden(force) {
        const overlay = this.overlay;
        if (!overlay) return;
        const hidden = force ?? !overlay.classList.contains('ui-hidden');
        overlay.classList.toggle('ui-hidden', hidden);
        if (hidden) this.toggleSettings(false, { restoreFocus: false });
        this.wake();
    }

    async toggleDocumentFullscreen() {
        try {
            if (document.fullscreenElement) {
                await document.exitFullscreen();
                this.enteredDocumentFullscreen = false;
            } else {
                await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
                this.enteredDocumentFullscreen = true;
            }
        } catch (error) {
            console.warn('Browser fullscreen is unavailable:', error);
        }
        this.syncWindowButton();
    }

    syncWindowButton() {
        const button = this.el.windowButton;
        if (!button) return;
        const supported = 'requestFullscreen' in document.documentElement;
        button.hidden = !supported;
        const on = Boolean(document.fullscreenElement);
        if (button.dataset.state !== String(on)) {
            button.dataset.state = String(on);
            button.innerHTML = on ? SVG_MINIMIZE(20) : SVG_MAXIMIZE(20);
        }
        button.title = on ? 'Exit full screen' : 'Full screen';
        button.setAttribute('aria-label', button.title);
        button.setAttribute('aria-pressed', String(on));
    }

    isSettingsOpen() {
        return Boolean(this.el.settings && !this.el.settings.hidden);
    }

    toggleSettings(force, { restoreFocus = true } = {}) {
        const sheet = this.el.settings;
        if (!sheet) return;
        const open = force ?? sheet.hidden;
        if (open === !sheet.hidden) return;
        const button = this.el.settingsButton;
        button?.setAttribute('aria-expanded', String(open));
        if (open) {
            this.refreshSettingsSheet();
            sheet.hidden = false;
            this.overlay.classList.add('fsp-settings-open');
            requestAnimationFrame(() => {
                sheet.classList.add('is-open');
                sheet.querySelector('[role="tab"][aria-selected="true"]')?.focus({ preventScroll: true });
            });
            this.holdAwake(true);
            return;
        }
        sheet.classList.remove('is-open');
        this.overlay.classList.remove('fsp-settings-open');
        this.holdAwake(false);
        const finish = () => {
            if (!sheet.classList.contains('is-open')) sheet.hidden = true;
        };
        if (reduceMotion.matches) finish();
        else window.setTimeout(finish, 240);
        if (restoreFocus && sheet.contains(document.activeElement)) button?.focus({ preventScroll: true });
    }

    // ---- Idle and focus ----------------------------------------------------------------------

    holdAwake(on) {
        this.awakeHolds = Math.max(0, (this.awakeHolds || 0) + (on ? 1 : -1));
        if (on) this.wake();
        else this.scheduleIdle();
    }

    wake() {
        if (!this.session) return;
        this.overlay.classList.remove('fsp-idle');
        this.scheduleIdle();
    }

    scheduleIdle() {
        window.clearTimeout(this.idleTimer);
        this.idleTimer = 0;
        if (!this.session) return;
        const delay = getFullscreenSetting('autoHide');
        if (delay === 'never' || this.awakeHolds > 0 || this.isSettingsOpen() || this.isSeeking) return;
        // Phones keep their controls: a tap is the only way back, and it would land on a button.
        if (this.overlay.classList.contains('fsp-stacked') && !this.isTvMode()) {
            this.overlay.classList.remove('fsp-idle');
            return;
        }
        this.idleTimer = window.setTimeout(() => {
            if (this.awakeHolds > 0 || this.isSettingsOpen()) return;
            // Hiding the controls under a keyboard focus would lose the user's place.
            const focused = this.overlay.querySelector(':focus-visible');
            if (focused && !this.isTvMode()) return;
            this.overlay.classList.add('fsp-idle');
        }, Number(delay) * 1000);
    }

    updateClock() {
        const clock = this.el.clock;
        if (!clock || !isFullscreenSettingOn('showClock')) return;
        const now = new Date();
        clock.textContent = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        clock.dateTime = now.toISOString();
    }

    focusables(row) {
        return [...row.querySelectorAll('button, [role="slider"], input[type="range"]')].filter(
            (element) => !element.disabled && !element.hidden && element.offsetParent !== null && !element.closest('[hidden], [inert]')
        );
    }

    // Arrow keys move between the toolbar, the timeline, the transport and the extra actions,
    // so a TV remote or a keyboard reaches everything without a pointer.
    moveFocus(direction) {
        const rows = [...this.overlay.querySelectorAll('[data-fsp-row]')]
            .map((row) => ({ row, items: this.focusables(row), vertical: row.dataset.fspAxis === 'vertical' }))
            .filter(({ items }) => items.length);
        if (!rows.length) return false;
        const transport = rows.find(({ row }) => row.dataset.fspRow === 'transport') ?? rows[0];
        const focusPlay = () => (transport.items.find((item) => item === this.el.play) ?? transport.items[0]).focus();
        const active = document.activeElement;
        const current = rows.find(({ row }) => row.contains(active));
        if (!current) {
            focusPlay();
            return true;
        }
        const { items } = current;
        const index = items.indexOf(active);
        const horizontal = direction === 'left' || direction === 'right';
        const step = direction === 'right' || direction === 'down' ? 1 : -1;
        // A list (the queue) runs up and down; sideways leads back to the player.
        if (current.vertical) {
            if (horizontal) {
                focusPlay();
                return true;
            }
            const next = items[index + step];
            next?.focus();
            next?.scrollIntoView({ block: 'nearest' });
            return true;
        }
        if (horizontal) {
            const next = items[index + step];
            if (next) {
                next.focus();
                return true;
            }
            // Past the end of a row, the open list on the other side of the screen takes over.
            const list = rows.find((row) => row.vertical);
            if (list) list.items[0].focus();
            return true;
        }
        const lines = rows.filter((row) => !row.vertical);
        const target = lines[lines.indexOf(current) + step];
        if (!target) return true;
        const from = active.getBoundingClientRect();
        const center = from.left + from.width / 2;
        let best = target.items[0];
        let bestDistance = Infinity;
        for (const item of target.items) {
            const rect = item.getBoundingClientRect();
            const distance = Math.abs(rect.left + rect.width / 2 - center);
            if (distance < bestDistance) {
                best = item;
                bestDistance = distance;
            }
        }
        best.focus();
        return true;
    }

    handleKeydown(event) {
        if (!this.session || event.defaultPrevented || event.isComposing) return;
        if (event.metaKey || event.ctrlKey || event.altKey) return;
        const target = event.target;
        const editing = target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|SELECT|TEXTAREA)$/.test(target.tagName)) &&
            !(target instanceof HTMLInputElement && ['range', 'checkbox'].includes(target.type));
        const wasIdle = this.overlay.classList.contains('fsp-idle');
        this.wake();

        if (event.key === 'Escape') {
            // The quality picker opened from the title badge closes first (events.js).
            if (document.querySelector('#fullscreen-track-title .quality-badge[aria-expanded="true"]')) return;
            if (this.isSettingsOpen()) {
                event.preventDefault();
                event.stopImmediatePropagation();
                this.toggleSettings(false);
                return;
            }
            if (this.overlay.classList.contains('ui-hidden')) {
                event.preventDefault();
                event.stopImmediatePropagation();
                this.toggleUiHidden(false);
                return;
            }
            event.preventDefault();
            event.stopImmediatePropagation();
            void this.ui.dismissFullscreenCover();
            return;
        }
        if (editing) return;
        if (this.isSettingsOpen() && this.el.settings.contains(target)) {
            // Up and down walk the sheet; everything else belongs to the focused control.
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                const items = [...this.el.settings.querySelectorAll('button:not([tabindex="-1"]), select, input')].filter(
                    (element) => element.offsetParent !== null
                );
                const index = items.indexOf(target);
                const next = items[index + (event.key === 'ArrowDown' ? 1 : -1)];
                if (next) {
                    event.preventDefault();
                    event.stopImmediatePropagation();
                    next.focus();
                    next.scrollIntoView({ block: 'nearest' });
                }
            }
            return;
        }

        const key = event.key.toLowerCase();
        const handlers = {
            l: () => this.ui.toggleFullscreenLyrics(this.overlay),
            q: () => this.ui.toggleFullscreenQueue?.(),
            h: () => this.toggleUiHidden(),
            c: () => this.toggleSettings(),
        };
        if (!event.shiftKey && handlers[key]) {
            event.preventDefault();
            event.stopImmediatePropagation();
            handlers[key]();
            return;
        }

        const arrows = { arrowleft: 'left', arrowright: 'right', arrowup: 'up', arrowdown: 'down' };
        const direction = arrows[key];
        if (!direction || event.shiftKey) return;
        const insideControls = target instanceof Element && target.closest('[data-fsp-row]');
        // Without TV mode, arrows keep their global meaning (seek, volume) unless a control has focus.
        if (!this.isTvMode() && !insideControls) return;
        // Sliders use left and right themselves.
        if (insideControls && target.matches('[role="slider"], input[type="range"]') && (direction === 'left' || direction === 'right')) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        // The first press on a resting screen only brings the controls back, on the play button.
        if (wasIdle && !insideControls) {
            this.el.play?.focus();
            return;
        }
        this.moveFocus(direction);
    }

    // ---- Wake lock ---------------------------------------------------------------------------

    // A TV or cast screen should not dim while the music plays.
    async syncWakeLock() {
        const want = Boolean(this.session) && !document.hidden && this.overlay.classList.contains('fsp-playing');
        if (want && !this.wakeLock && navigator.wakeLock?.request) {
            try {
                this.wakeLock = await navigator.wakeLock.request('screen');
                this.wakeLock.addEventListener('release', () => {
                    this.wakeLock = null;
                });
            } catch {
                this.wakeLock = null;
            }
        } else if (!want) {
            this.releaseWakeLock();
        }
    }

    releaseWakeLock() {
        const lock = this.wakeLock;
        this.wakeLock = null;
        void lock?.release?.().catch(() => {});
    }
}
