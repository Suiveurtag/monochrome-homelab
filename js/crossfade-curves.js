export const DEFAULT_CROSSFADE_CURVE = 'smooth-s';

export const CROSSFADE_CURVES = {
    'smooth-s': 'Smooth S-curve',
    'equal-power': 'Equal power',
    'subtle-hold': 'Subtle hold',
    'gentle-ease': 'Gentle ease',
};

export function getCrossfadeGains(curve, progress) {
    const t = Math.max(0, Math.min(1, progress));
    if (t === 0) return { outgoing: 1, incoming: 0 };
    if (t === 1) return { outgoing: 0, incoming: 1 };
    if (curve === 'equal-power') {
        return { outgoing: Math.cos(t * Math.PI / 2), incoming: Math.sin(t * Math.PI / 2) };
    }
    const smooth = t * t * (3 - 2 * t);
    if (curve === 'subtle-hold') {
        return { outgoing: (1 - smooth) ** 0.8, incoming: smooth ** 0.8 };
    }
    const incoming = curve === 'gentle-ease' ? (t + smooth) / 2 : smooth;
    return { outgoing: 1 - incoming, incoming };
}
