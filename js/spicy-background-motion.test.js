import { describe, expect, test } from 'vitest';
import { LiveTrackMotion, MotionClock, PAUSED_RATE, PLAYING_RATE, frameLoudnessDb } from './spicy-background-motion.js';

const record = (track, seconds, db) => {
    for (let time = 0; time < seconds; time += 0.1) track.record(time, db(time));
};

describe('frameLoudnessDb', () => {
    test('measures silence, a full-scale wave and an empty frame', () => {
        expect(frameLoudnessDb(new Uint8Array(64).fill(128))).toBe(-90);
        const square = Uint8Array.from({ length: 64 }, (_, index) => (index % 2 ? 0 : 255));
        expect(frameLoudnessDb(square)).toBeGreaterThan(-1);
        expect(frameLoudnessDb(new Uint8Array(0))).toBe(-90);
    });
});

describe('LiveTrackMotion', () => {
    test('is not trusted until five seconds have been heard', () => {
        const track = new LiveTrackMotion();
        record(track, 4, () => -20);
        expect(track.ready).toBe(false);
        record(track, 6, () => -20);
        expect(track.ready).toBe(true);
    });

    test('rates loud parts above quiet ones against the track itself', () => {
        const track = new LiveTrackMotion();
        record(track, 40, (time) => (time < 20 ? -38 : -12));
        expect(track.energyAt(30)).toBeGreaterThan(0.9);
        expect(track.energyAt(5)).toBeLessThan(0.1);
    });

    test('a replay reads the remembered envelope ahead of the playhead', () => {
        const track = new LiveTrackMotion();
        record(track, 40, (time) => (time < 20 ? -38 : -12));
        expect(track.energyAt(25)).toBeGreaterThan(track.energyAt(15));
    });
});

describe('MotionClock', () => {
    const run = (clock, input, seconds = 6) => {
        for (let step = 0; step < seconds * 10; step++) clock.step({ dt: 0.1, position: step / 10, ...input });
        return clock;
    };

    test('flows at the paused drift, then at the unanalysed rate while playing', () => {
        const paused = run(new MotionClock(), { playing: false, reducedMotion: false, track: null });
        expect(paused.rate).toBeCloseTo(PAUSED_RATE, 1);
        const playing = run(new MotionClock(), { playing: true, reducedMotion: false, track: null }, 20);
        expect(playing.rate).toBeCloseTo(PLAYING_RATE, 1);
    });

    test('flows faster and swells through a loud part than a quiet one', () => {
        const track = new LiveTrackMotion();
        record(track, 40, (time) => (time < 20 ? -38 : -12));
        const quiet = new MotionClock();
        const loud = new MotionClock();
        for (let step = 0; step < 200; step++) {
            quiet.step({ dt: 0.1, position: 2, playing: true, reducedMotion: false, track });
            loud.step({ dt: 0.1, position: 30, playing: true, reducedMotion: false, track });
        }
        expect(loud.rate).toBeGreaterThan(quiet.rate * 2);
        expect(loud.scale).toBeGreaterThan(quiet.scale);
    });

    test('reduced motion holds the paused drift', () => {
        const clock = run(new MotionClock(), { playing: true, reducedMotion: true, track: null }, 20);
        expect(clock.rate).toBeCloseTo(PAUSED_RATE, 1);
    });
});
