import { expect, test } from 'vitest';
import { CROSSFADE_CURVES, DEFAULT_CROSSFADE_CURVE, getCrossfadeGains } from '../crossfade-curves.js';

test('the reference S-curve crosses at 50% and uses complementary smoothstep gains', () => {
    for (const [t, incoming] of [[0, 0], [0.1, 0.028], [0.25, 0.15625], [0.5, 0.5], [0.75, 0.84375], [1, 1]]) {
        const gains = getCrossfadeGains(DEFAULT_CROSSFADE_CURVE, t);
        expect(gains.incoming).toBeCloseTo(incoming, 8);
        expect(gains.outgoing).toBeCloseTo(1 - incoming, 8);
    }
});

test.each(Object.keys(CROSSFADE_CURVES))('%s starts and ends at full gain on the correct deck', (curve) => {
    expect(getCrossfadeGains(curve, -1)).toEqual({ outgoing: 1, incoming: 0 });
    expect(getCrossfadeGains(curve, 2)).toEqual({ outgoing: 0, incoming: 1 });
});
