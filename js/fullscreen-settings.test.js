import { afterEach, describe, expect, test, vi } from 'vitest';

vi.mock('./profile.js', () => ({ loadProfile: vi.fn(), openEditProfile: vi.fn() }));

import {
    FULLSCREEN_PRESETS,
    FULLSCREEN_SETTINGS_EVENT,
    applyFullscreenPreset,
    getCoverStyle,
    getFullscreenSetting,
    resetFullscreenSettings,
    setCoverStyle,
    setFullscreenSetting,
} from './fullscreen-settings.js';
import { UIRenderer } from './ui.js';

afterEach(() => localStorage.clear());

describe('fullscreen layout settings', () => {
    test('falls back to defaults and rejects values outside their choices or range', () => {
        expect(getFullscreenSetting('side')).toBe('left');
        expect(setFullscreenSetting('side', 'top')).toBe(false);
        expect(setFullscreenSetting('uiScale', '400')).toBe(false);
        expect(setFullscreenSetting('uiScale', '125')).toBe(true);
        expect(getFullscreenSetting('uiScale')).toBe('125');
    });

    test('announces each change', () => {
        const listener = vi.fn();
        window.addEventListener(FULLSCREEN_SETTINGS_EVENT, listener);
        setFullscreenSetting('autoHide', 'never');
        resetFullscreenSettings();
        window.removeEventListener(FULLSCREEN_SETTINGS_EVENT, listener);
        expect(listener.mock.calls.map(([event]) => event.detail.key)).toEqual(['autoHide', '*']);
        expect(getFullscreenSetting('autoHide')).toBe('0.75');
    });

    test('a preset replaces the whole layout', () => {
        setFullscreenSetting('side', 'right');
        applyFullscreenPreset(FULLSCREEN_PRESETS.tv.values);
        expect(getFullscreenSetting('tvMode')).toBe('on');
        expect(getFullscreenSetting('showClock')).toBe('true');
        expect(getFullscreenSetting('side')).toBe('left');
    });

    test('only the Spicy and TV presets remain, Spicy defaulting to the tilted cover', () => {
        expect(Object.keys(FULLSCREEN_PRESETS)).toEqual(['spicy', 'tv']);
        expect(FULLSCREEN_PRESETS.spicy.coverStyle).toBe('tilt');
    });

    test('the cover style writes the settings page toggles', () => {
        setCoverStyle('tilt');
        expect(localStorage.getItem('cd-album-cover-enabled')).toBe('false');
        expect(localStorage.getItem('fullscreen-cover-vanilla-tilt')).toBe('true');
        expect(getCoverStyle()).toBe('tilt');
        setCoverStyle('square');
        expect(getCoverStyle()).toBe('square');
        setCoverStyle('cd');
        expect(getCoverStyle()).toBe('cd');
    });
});

describe('fullscreen artwork placement', () => {
    const renderer = (overrides = {}) => ({
        fullscreenStage: { failedKeys: new Set() },
        fullscreenBackgroundMode: 'spicy',
        getEffectiveFullscreenBackgroundMode(mode) {
            return UIRenderer.prototype.getEffectiveFullscreenBackgroundMode.call(this, mode);
        },
        ...overrides,
    });
    const decide = (context, input) => UIRenderer.prototype.decideFullscreenArtwork.call(context, input);

    test('puts the Canvas on the stage and leaves the cover still', () => {
        const placement = decide(renderer(), { canvas: '/canvas.mp4', motion: null, cover: '/canvas.mp4' });
        expect(placement.stage).toMatchObject({ kind: 'canvas', url: '/canvas.mp4' });
        expect(placement.cover).toBeNull();
    });

    test('keeps motion artwork on the cover when it is not allowed on the stage', () => {
        localStorage.setItem('spicyLyrics.motionOnStage', 'false');
        const placement = decide(renderer(), { canvas: '/canvas.mp4', motion: '/motion.mp4', cover: '/motion.mp4' });
        expect(placement).toEqual({ stage: null, cover: '/motion.mp4' });
    });

    test('a failed source, a solid background or the setting off leave the cover in charge', () => {
        const failed = renderer({ fullscreenStage: { failedKeys: new Set(['canvas:/canvas.mp4']) } });
        expect(decide(failed, { canvas: '/canvas.mp4', motion: null, cover: '/canvas.mp4' }).stage).toBeNull();
        expect(
            decide(renderer({ fullscreenBackgroundMode: 'solid' }), { canvas: '/canvas.mp4', motion: null, cover: null })
                .stage
        ).toBeNull();
        setFullscreenSetting('canvasStage', 'off');
        expect(decide(renderer(), { canvas: '/canvas.mp4', motion: null, cover: '/canvas.mp4' })).toEqual({
            stage: null,
            cover: '/canvas.mp4',
        });
    });
});
