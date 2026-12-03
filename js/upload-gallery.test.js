import { describe, expect, test } from 'vitest';
import {
    detectSpotifyLink,
    groupTracksByAlbum,
    groupTracksByArtist,
    groupTracksByUploadDay,
    parseServerDate,
    patchTrackMetadata,
    trackMatchesQuery,
    uploadDayLabel,
} from './upload-gallery.js';

describe('upload gallery helpers', () => {
    test('sorts newest first and groups tracks by local calendar day', () => {
        const groups = groupTracksByUploadDay([
            { id: 'old', uploadedAt: new Date(2026, 6, 10, 18).getTime() },
            { id: 'new', uploadedAt: new Date(2026, 6, 12, 8).getTime() },
            { id: 'same', uploadedAt: new Date(2026, 6, 12, 7).getTime() },
        ]);
        expect(groups.map((group) => group.tracks.map((track) => track.id))).toEqual([['new', 'same'], ['old']]);
    });

    test('uses friendly labels for today and yesterday', () => {
        const now = new Date(2026, 6, 12, 12);
        expect(uploadDayLabel('2026-07-12', now)).toBe('Today');
        expect(uploadDayLabel('2026-07-11', now)).toBe('Yesterday');
    });

    test('only changes explicitly supplied shared metadata', () => {
        const original = {
            title: 'Keep me',
            artist: { name: 'Old' },
            album: { title: 'Album', releaseDate: '2020-01-01' },
        };
        const changed = patchTrackMetadata(original, { artist: 'New' });
        expect(changed.title).toBe('Keep me');
        expect(changed.artist.name).toBe('New');
        expect(changed.album.title).toBe('Album');
        expect(changed.album.releaseDate).toBe('2020-01-01');
    });

    test('parses PocketBase dates with a space separator and rejects empty ones', () => {
        expect(parseServerDate('2026-08-02 23:19:30.000Z')).toBe(Date.UTC(2026, 7, 2, 23, 19, 30));
        expect(parseServerDate('')).toBeNull();
        expect(parseServerDate(null)).toBeNull();
        expect(parseServerDate('not a date')).toBeNull();
    });

    test('puts songs without an upload date last instead of under Today', () => {
        const groups = groupTracksByUploadDay([
            { id: 'undated', uploadedAt: null },
            { id: 'dated', uploadedAt: new Date(2026, 6, 12, 8).getTime() },
        ]);
        expect(groups.map((group) => group.key)).toEqual(['2026-07-12', 'unknown']);
        expect(uploadDayLabel('unknown')).toBe('Earlier');
    });

    test('names recent days by weekday and older ones by date', () => {
        const now = new Date(2026, 6, 12, 12);
        expect(uploadDayLabel('2026-07-09', now, 'en-US')).toBe('Thursday');
        expect(uploadDayLabel('2026-06-01', now, 'en-US')).toBe('Mon, June 1');
        expect(uploadDayLabel('2025-06-01', now, 'en-US')).toBe('Sun, June 1, 2025');
    });

    test('groups albums in track order and artists by song count', () => {
        const tracks = [
            { id: '2', title: 'B', trackNumber: 2, artist: { id: 'a1', name: 'One' }, album: { id: 'x', title: 'X' } },
            { id: '1', title: 'A', trackNumber: 1, artist: { id: 'a1', name: 'One' }, album: { id: 'x', title: 'X' } },
            { id: '3', title: 'C', artist: { id: 'a2', name: 'Two' }, album: null },
        ];
        const albums = groupTracksByAlbum(tracks);
        expect(albums).toHaveLength(1);
        expect(albums[0].tracks.map((track) => track.id)).toEqual(['1', '2']);
        const artists = groupTracksByArtist(tracks);
        expect(artists.map((artist) => [artist.name, artist.tracks.length, artist.albumCount])).toEqual([
            ['One', 2, 1],
            ['Two', 1, 0],
        ]);
    });

    test('filters on title, artist and album, ignoring accents and word order', () => {
        const track = { title: 'Leçon de choses', artist: { name: 'Gemroz' }, album: { title: 'Canal Fantôme' } };
        expect(trackMatchesQuery(track, 'fantome lecon')).toBe(true);
        expect(trackMatchesQuery(track, 'tame')).toBe(false);
    });

    test('recognises Spotify links and URIs', () => {
        expect(detectSpotifyLink('https://open.spotify.com/intl-fr/album/4ZNfY6GjHgr1OQAsy5ZVOv?si=1')).toEqual({
            kind: 'album',
            valid: true,
        });
        expect(detectSpotifyLink('spotify:playlist:37i9dQZF1DXcBWIGoYBM5M').kind).toBe('playlist');
        expect(detectSpotifyLink('https://example.com/track/1').valid).toBe(false);
    });
});
