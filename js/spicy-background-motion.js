// The music-driven clock behind the Spicy Lyrics background. MotionClock is Spicy Lyrics' own
// (BackgroundMotion.ts, release 6.5.10) with its constants unchanged: the flow rate follows how loud
// the track is against its own quiet and loud parts, and loud passages swell the field a little.
//
// Spotify hands Spicy Lyrics a finished analysis of the track (audio-analysis segments). There is no
// such service here, so LiveTrackMotion builds the same loudness envelope from the audio itself, as
// the track plays, and remembers it so a replay or a seek back reads the real envelope, lead included.

// ─── Tuning (BackgroundMotion.ts) ───────────────────────────────────────────

export const MOTION_INTENSITY = 1.5;
const RATE_QUIET = 0.66;
const RATE_LOUD = 2.76;
export const PAUSED_RATE = 0.1;
const RATE_UNANALYZED = 1.44;
const NEUTRAL_ENERGY = 0.35;
/** Flow rate with no analysis to follow, once playing. */
export const PLAYING_RATE = RATE_UNANALYZED * MOTION_INTENSITY;
const ENERGY_ATTACK = 1.1;
const ENERGY_RELEASE = 2.8;
const ENERGY_LEAD = 0.6;
const SCALE_PER_ENERGY = 0.025;
const PLAY_EASE = 0.6;
const FOLLOW_EASE = 0.8;
const MAX_FRAME_STEP = 0.1;

const ease = (dt, tau) => 1 - Math.exp(-dt / tau);

export class MotionClock {
    /** Zoom handed to Kawarp, 1 at rest. */
    scale = 1;
    /** Current flow rate (Kawarp time per second). */
    rate = RATE_UNANALYZED;
    time = 0;
    energy = NEUTRAL_ENERGY;
    /** 1 while playing with motion allowed, 0 paused or under reduced motion; eased. */
    play = 0;
    /** 1 while an analysis drives the motion, 0 without one; eased. */
    follow = 0;

    seed(time) {
        if (Number.isFinite(time)) this.time = time;
    }

    step({ dt: rawDt, position, playing, reducedMotion, track }) {
        const dt = Math.min(Math.max(rawDt, 0), MAX_FRAME_STEP);
        this.play += ((playing && !reducedMotion ? 1 : 0) - this.play) * ease(dt, PLAY_EASE);
        this.follow += ((track ? 1 : 0) - this.follow) * ease(dt, FOLLOW_EASE);

        const target = track ? track.energyAt(position + ENERGY_LEAD) : NEUTRAL_ENERGY;
        if (dt > 0) {
            const tau = target > this.energy ? ENERGY_ATTACK : ENERGY_RELEASE;
            this.energy += (target - this.energy) * ease(dt, tau);
        }

        const musicRate = RATE_QUIET + (RATE_LOUD - RATE_QUIET) * this.energy;
        const playingRate = (RATE_UNANALYZED + (musicRate - RATE_UNANALYZED) * this.follow) * MOTION_INTENSITY;
        this.rate = PAUSED_RATE + (playingRate - PAUSED_RATE) * this.play;
        this.time += dt * this.rate;

        this.scale = 1 + SCALE_PER_ENERGY * this.energy * MOTION_INTENSITY * this.play * this.follow;
        return this;
    }
}

// ─── The analysis, built while the track plays ──────────────────────────────

/** Loudness is kept per bucket of this many seconds. */
const BUCKET = 0.25;
/** Buckets heard before the envelope is trusted (five seconds). */
const MIN_BUCKETS = 20;
/** Percentiles of bucket loudness that map to energy 0 and 1 (BackgroundMotion.ts). */
const ENERGY_LOW_PERCENTILE = 0.1;
const ENERGY_HIGH_PERCENTILE = 0.95;
/** Narrowest loudness window used for that mapping, so a flat track doesn't turn noise into motion (dB). */
const MIN_ENERGY_RANGE_DB = 6;
const SILENCE_DB = -90;

/** Loudness in dB of one analyser time-domain frame (bytes centred on 128). */
export function frameLoudnessDb(samples) {
    if (!samples?.length) return SILENCE_DB;
    let sum = 0;
    for (let index = 0; index < samples.length; index++) {
        const value = (samples[index] - 128) / 128;
        sum += value * value;
    }
    const rms = Math.sqrt(sum / samples.length);
    return rms > 0 ? Math.max(SILENCE_DB, 20 * Math.log10(rms)) : SILENCE_DB;
}

export class LiveTrackMotion {
    constructor() {
        this.levels = [];
        this.heard = 0;
        this.latest = null;
        this.quietDb = -40;
        this.loudDb = -14;
        this.statsAt = 0;
    }

    /** Takes the loudness heard at playback position `time` (seconds). */
    record(time, db) {
        if (!Number.isFinite(time) || time < 0 || !Number.isFinite(db)) return;
        const index = Math.floor(time / BUCKET);
        const known = this.levels[index];
        if (known === undefined) this.heard++;
        // A bucket keeps its loudest frame, like the peak of an analysis segment.
        if (known === undefined || db > known) this.levels[index] = db;
        this.latest = this.levels[index];
    }

    get ready() {
        return this.heard >= MIN_BUCKETS;
    }

    updateStats() {
        if (this.heard - this.statsAt < 8 && this.statsAt > 0) return;
        this.statsAt = this.heard;
        const values = this.levels.filter((value) => value !== undefined).sort((a, b) => a - b);
        if (!values.length) return;
        const quiet = values[Math.floor((values.length - 1) * ENERGY_LOW_PERCENTILE)];
        const loud = values[Math.floor((values.length - 1) * ENERGY_HIGH_PERCENTILE)];
        const mid = (quiet + loud) / 2;
        const half = Math.max(loud - quiet, MIN_ENERGY_RANGE_DB) / 2;
        this.quietDb = mid - half;
        this.loudDb = mid + half;
    }

    /** Energy 0..1 at `time`. Ahead of what has been heard, the latest level stands in for it. */
    energyAt(time) {
        this.updateStats();
        const index = Math.floor(Math.max(0, time) / BUCKET);
        const near = [this.levels[index - 1], this.levels[index], this.levels[index + 1]].filter(
            (value) => value !== undefined
        );
        const db = near.length ? near.reduce((sum, value) => sum + value, 0) / near.length : this.latest;
        if (db === null || db === undefined) return NEUTRAL_ENERGY;
        return Math.min(1, Math.max(0, (db - this.quietDb) / (this.loudDb - this.quietDb)));
    }
}
