export function rangeFillFraction(min, max, value) {
    return max > min ? Math.max(0, Math.min(1, (value - min) / (max - min))) : 0;
}

export function syncRangeFill(input) {
    input.style.setProperty('--range-fraction', String(rangeFillFraction(
        Number(input.min || 0),
        Number(input.max || 100),
        input.valueAsNumber
    )));
}

export function setFilledRangeValue(input, value) {
    input.value = value;
    syncRangeFill(input);
}
