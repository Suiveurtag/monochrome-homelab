// Pure helpers behind the Upload page library: dates, grouping, search and link detection.

// PocketBase writes "2026-07-12 18:04:11.123Z"; Safari and Firefox refuse the space separator.
export function parseServerDate(value) {
    if (value == null || value === '') return null;
    if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : null;
    const time = Date.parse(String(value).trim().replace(' ', 'T'));
    return Number.isFinite(time) && time > 0 ? time : null;
}

export function uploadDayKey(value) {
    const time = parseServerDate(value);
    if (time == null) return 'unknown';
    const date = new Date(time);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

const uploadTime = (track) => parseServerDate(track?.uploadedAt) ?? 0;

export function sortByUploadDate(tracks) {
    return [...tracks].sort((a, b) => uploadTime(b) - uploadTime(a));
}

export function groupTracksByUploadDay(tracks) {
    const groups = new Map();
    sortByUploadDate(tracks).forEach((track) => {
        const key = uploadDayKey(track.uploadedAt);
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(track);
    });
    const result = [...groups].map(([key, items]) => ({ key, tracks: items }));
    // Tracks imported before the server recorded dates go last, not first.
    return [...result.filter((group) => group.key !== 'unknown'), ...result.filter((group) => group.key === 'unknown')];
}

export function uploadDayLabel(key, now = new Date(), locale = undefined) {
    if (key === 'unknown') return 'Earlier';
    const date = new Date(`${key}T00:00:00`);
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const day = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    const difference = Math.round((today - day) / 86400000);
    if (difference === 0) return 'Today';
    if (difference === 1) return 'Yesterday';
    if (difference > 1 && difference < 7) return new Intl.DateTimeFormat(locale, { weekday: 'long' }).format(date);
    const sameYear = date.getFullYear() === today.getFullYear();
    return new Intl.DateTimeFormat(locale, {
        weekday: 'short',
        month: 'long',
        day: 'numeric',
        ...(sameYear ? {} : { year: 'numeric' }),
    }).format(date);
}

const byTrackOrder = (a, b) =>
    (Number(a.discNumber) || 1) - (Number(b.discNumber) || 1) ||
    (Number(a.trackNumber) || 0) - (Number(b.trackNumber) || 0) ||
    String(a.title || '').localeCompare(String(b.title || ''));

export function groupTracksByAlbum(tracks) {
    const albums = new Map();
    for (const track of tracks) {
        const album = track.album;
        if (!album?.title) continue;
        const id = String(album.id || `${album.artist?.name || track.artist?.name}|${album.title}`);
        if (!albums.has(id)) {
            albums.set(id, {
                id,
                title: album.title,
                artist: album.artist?.name || track.artist?.name || 'Unknown artist',
                artistId: album.artist?.id || track.artist?.id || null,
                cover: album.cover || track.cover || track.serverCoverUrl || null,
                year: String(album.releaseDate || '').slice(0, 4) || null,
                tracks: [],
                latest: 0,
            });
        }
        const entry = albums.get(id);
        entry.tracks.push(track);
        entry.latest = Math.max(entry.latest, uploadTime(track));
    }
    return [...albums.values()]
        .map((album) => ({
            ...album,
            tracks: album.tracks.sort(byTrackOrder),
            duration: album.tracks.reduce((sum, track) => sum + (Number(track.duration) || 0), 0),
        }))
        .sort((a, b) => b.latest - a.latest || a.title.localeCompare(b.title));
}

export function groupTracksByArtist(tracks) {
    const artists = new Map();
    for (const track of tracks) {
        const name = track.artist?.name || 'Unknown artist';
        const id = String(track.artist?.id || name);
        if (!artists.has(id)) {
            artists.set(id, { id, name, picture: null, tracks: [], albums: new Set(), latest: 0 });
        }
        const entry = artists.get(id);
        entry.tracks.push(track);
        if (track.album?.title) entry.albums.add(track.album.title.toLocaleLowerCase());
        entry.picture ||= track.artist?.picture || track.cover || track.album?.cover || null;
        entry.latest = Math.max(entry.latest, uploadTime(track));
    }
    return [...artists.values()]
        .map((artist) => ({ ...artist, albumCount: artist.albums.size, albums: undefined }))
        .sort((a, b) => b.tracks.length - a.tracks.length || a.name.localeCompare(b.name));
}

const fold = (value) =>
    String(value || '')
        .normalize('NFKD')
        .replace(/[̀-ͯ]/g, '')
        .toLocaleLowerCase();

export function trackMatchesQuery(track, query) {
    const needle = fold(query).trim();
    if (!needle) return true;
    const haystack = fold([track.title, track.artist?.name, track.album?.title].filter(Boolean).join(' '));
    return needle.split(/\s+/).every((word) => haystack.includes(word));
}

export function detectSpotifyLink(value) {
    const text = String(value || '').trim();
    if (!text) return { kind: null, valid: false };
    const uri = text.match(/^spotify:(track|album|playlist|artist):([a-z0-9]+)$/i);
    if (uri) return { kind: uri[1].toLowerCase(), valid: true };
    const url = text.match(
        /^(?:https?:\/\/)?(?:open|play)\.spotify\.com\/(?:intl-[a-z-]+\/)?(?:embed\/)?(track|album|playlist|artist)\/([a-z0-9]+)/i
    );
    if (url) return { kind: url[1].toLowerCase(), valid: true };
    if (/^(?:https?:\/\/)?spotify\.link\/\w+/i.test(text)) return { kind: 'link', valid: true };
    return { kind: null, valid: false };
}

export function patchTrackMetadata(track, changes) {
    const next = { ...track };
    if ('artist' in changes) {
        const artist = { ...(track.artist || {}), name: changes.artist };
        next.artist = artist;
        next.artists = (track.artists?.length ? track.artists : [artist]).map((item, index) =>
            index === 0 ? { ...item, name: changes.artist } : item
        );
        next.album = { ...(next.album || {}), artist: { ...(next.album?.artist || artist), name: changes.artist } };
    }
    if ('album' in changes) next.album = { ...(next.album || {}), title: changes.album };
    if ('releaseDate' in changes) {
        next.releaseDate = changes.releaseDate;
        next.album = { ...(next.album || {}), releaseDate: changes.releaseDate };
    }
    if ('explicit' in changes) next.explicit = changes.explicit;
    if ('lyrics' in changes) next.lyrics = changes.lyrics;
    return next;
}
