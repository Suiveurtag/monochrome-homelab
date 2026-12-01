// Layout preferences for the fullscreen player. Everything the fullscreen settings sheet can change
// that is not already a Spicy Lyrics setting (spicy-lyrics-settings.js) or a legacy cover setting
// (storage.js) lives here, so one event tells the player to restyle itself.

import {
    fullscreenCoverNoRoundSettings,
    fullscreenCoverTiltDistanceSettings,
    fullscreenCoverVanillaTiltSettings,
    visualizerSettings,
} from './storage.js';

const STORAGE_KEY = 'fullscreen-layout';
export const FULLSCREEN_SETTINGS_EVENT = 'fullscreen-layout-changed';

const DEFAULTS = {
    // Which side the cover, title and transport sit on; the lyrics take the other.
    side: 'left',
    // Cover width as a share of its column.
    coverSize: '100',
    // Canvas or motion artwork fills the media side edge to edge (Spicy Lyrics' Canvas Stage).
    canvasStage: 'auto',
    // How bright the stage video plays behind the dock.
    stageBrightness: '80',
    // Spin the CD cover while the track plays.
    cdSpin: 'true',
    // Seconds of inactivity before the controls fade away; 'never' keeps them up.
    autoHide: '4',
    // Large type, overscan-safe margins and arrow-key focus for TVs and cast screens.
    tvMode: 'auto',
    // Overall interface size in percent; the TV mode raises the floor.
    uiScale: '100',
    showCover: 'true',
    showMeta: 'true',
    showTimeline: 'true',
    showTransport: 'true',
    showVolume: 'true',
    showLike: 'true',
    showActions: 'true',
    showQuality: 'true',
    showClock: 'false',
};

const CHOICES = {
    side: ['left', 'right'],
    canvasStage: ['auto', 'off'],
    autoHide: ['never', '2', '4', '8', '15'],
    tvMode: ['auto', 'on', 'off'],
};

const RANGES = {
    coverSize: [50, 120],
    stageBrightness: [30, 100],
    uiScale: [80, 170],
};

export const COVER_STYLES = ['square', 'cd', 'tilt'];

function read() {
    try {
        const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
        return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
        return {};
    }
}

function valid(key, value) {
    if (!Object.hasOwn(DEFAULTS, key) || typeof value !== 'string') return false;
    if (RANGES[key]) {
        const [min, max] = RANGES[key];
        return /^\d+$/.test(value) && Number(value) >= min && Number(value) <= max;
    }
    return (CHOICES[key] ?? ['true', 'false']).includes(value);
}

function emit(key) {
    window.dispatchEvent(new CustomEvent(FULLSCREEN_SETTINGS_EVENT, { detail: { key } }));
}

export function getFullscreenSetting(key) {
    const value = read()[key];
    return valid(key, value) ? value : DEFAULTS[key];
}

export function isFullscreenSettingOn(key) {
    return getFullscreenSetting(key) === 'true';
}

export function setFullscreenSetting(key, value) {
    const next = String(value);
    if (!valid(key, next)) return false;
    const stored = read();
    stored[key] = next;
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(stored));
    } catch {
        return false;
    }
    emit(key);
    return true;
}

export function getFullscreenSettingRange(key) {
    return RANGES[key] ?? null;
}

export function resetFullscreenSettings() {
    try {
        localStorage.removeItem(STORAGE_KEY);
    } catch {
        // Nothing stored.
    }
    emit('*');
}

/** Replaces the layout with a preset (unlisted keys go back to their defaults) as one change. */
export function applyFullscreenPreset(values) {
    const stored = {};
    for (const [key, value] of Object.entries(values)) {
        if (valid(key, String(value))) stored[key] = String(value);
    }
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(stored));
    } catch {
        return;
    }
    emit('*');
}

// The cover style keeps writing the two settings the Settings page already shows (CD cover, 3D tilt),
// so both places always agree.
export function getCoverStyle() {
    if (visualizerSettings.isCdAlbumCoverEnabled()) return 'cd';
    if (fullscreenCoverVanillaTiltSettings.isEnabled()) return 'tilt';
    return 'square';
}

export function setCoverStyle(style) {
    if (!COVER_STYLES.includes(style)) return;
    visualizerSettings.setCdAlbumCoverEnabled(style === 'cd');
    fullscreenCoverVanillaTiltSettings.setEnabled(style === 'tilt');
    window.dispatchEvent(new CustomEvent('fullscreen-cover-settings-changed'));
    emit('coverStyle');
}

export function getCoverRounded() {
    return !fullscreenCoverNoRoundSettings.isEnabled();
}

export function setCoverRounded(rounded) {
    fullscreenCoverNoRoundSettings.setEnabled(!rounded);
    window.dispatchEvent(new CustomEvent('fullscreen-cover-settings-changed'));
    emit('coverRounded');
}

export function getCoverTiltAngle() {
    const value = Number(fullscreenCoverTiltDistanceSettings.getValue());
    return Number.isFinite(value) ? Math.min(30, Math.max(2, value)) : 12;
}

/** Ready-made arrangements, applied on top of the defaults. */
export const FULLSCREEN_PRESETS = {
    spicy: {
        label: 'Spicy',
        description: 'Cover and lyrics side by side, Canvas on stage',
        values: {
            side: 'left',
            canvasStage: 'auto',
            showCover: 'true',
            showMeta: 'true',
            showTimeline: 'true',
            showTransport: 'true',
            showVolume: 'true',
            showLike: 'true',
            showActions: 'true',
            autoHide: '4',
            uiScale: '100',
            tvMode: 'auto',
            showClock: 'false',
        },
    },
    cinema: {
        label: 'Cinema',
        description: 'Lyrics first, the player fades out of the way',
        values: {
            canvasStage: 'auto',
            showActions: 'false',
            showVolume: 'false',
            showLike: 'false',
            autoHide: '2',
        },
    },
    minimal: {
        label: 'Minimal',
        description: 'Cover, title and progress only',
        values: {
            showTransport: 'false',
            showVolume: 'false',
            showLike: 'false',
            showActions: 'false',
            showQuality: 'false',
            autoHide: '2',
        },
    },
    tv: {
        label: 'TV',
        description: 'Big type, safe margins, remote-friendly focus and a clock',
        values: {
            tvMode: 'on',
            uiScale: '125',
            autoHide: '8',
            showClock: 'true',
            showActions: 'false',
        },
    },
};
