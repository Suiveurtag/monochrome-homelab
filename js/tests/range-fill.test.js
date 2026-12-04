import { expect, test } from 'vitest';
import { rangeFillFraction, setFilledRangeValue, syncRangeFill } from '../range-fill.js';

test('normalizes duration against the actual minimum and maximum', () => {
    expect(rangeFillFraction(1, 12, 1)).toBe(0);
    expect(rangeFillFraction(1, 12, 3)).toBe(2 / 11);
    expect(rangeFillFraction(1, 12, 12)).toBe(1);
    expect(rangeFillFraction(1, 12, 30)).toBe(1);
});

test('updates the CSS fill on native changes and programmatic resets', () => {
    const range = document.createElement('input');
    range.type = 'range';
    range.min = '1';
    range.max = '12';
    range.value = '8';
    syncRangeFill(range);
    expect(range.style.getPropertyValue('--range-fraction')).toBe(String(7 / 11));

    setFilledRangeValue(range, 3);
    expect(range.valueAsNumber).toBe(3);
    expect(range.style.getPropertyValue('--range-fraction')).toBe(String(2 / 11));
});
