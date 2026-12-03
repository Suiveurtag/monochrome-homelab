// The Upload page: import (Spotify link, files, Liked Songs), live activity and the shared library
// (tracks by upload day, albums, artists) with a context menu, multi-selection and bulk actions.
import I_CHECK from '!lucide/check.svg?svg&icon';
import I_PLAY from '!lucide/play.svg?svg&icon';
import I_MORE from '!lucide/ellipsis.svg?svg&icon';
import I_LIST_START from '!lucide/list-start.svg?svg&icon';
import I_LIST_PLUS from '!lucide/list-plus.svg?svg&icon';
import I_DISC from '!lucide/disc-3.svg?svg&icon';
import I_ARTIST from '!lucide/mic-vocal.svg?svg&icon';
import I_EDIT from '!lucide/pencil.svg?svg&icon';
import I_DOWNLOAD from '!lucide/download.svg?svg&icon';
import I_SELECT from '!lucide/circle-check.svg?svg&icon';
import I_TRASH from '!lucide/trash-2.svg?svg&icon';
import I_X from '!lucide/x.svg?svg&icon';
import I_SHUFFLE from '!lucide/shuffle.svg?svg&icon';
import I_CHECK_ALL from '!lucide/check-check.svg?svg&icon';
import I_SEARCH_X from '!lucide/search-x.svg?svg&icon';
import I_MUSIC from '!lucide/music-2.svg?svg&icon';
import I_FOLDER from '!lucide/folder-open.svg?svg&icon';
import '../upload-studio.css';

import { Player } from './player.js';
import { MusicAPI } from './music-api.js';
import { UIRenderer } from './ui.js';
import { LyricsManager } from './lyrics.js';
import { navigate } from './router.js';
import { db } from './db.js';
import { downloadTracks, showNotification } from './downloads.js';
import { downloadQualitySettings } from './storage.js';
import { authManager } from './accounts/auth.js';
import { canUsePermission, getCachedAppConfig } from './access-control.js';
import { hapticLight } from './haptics.js';
import { escapeHtml } from './utils.js';
import { ARTWORK_ACCEPT } from './animated-artwork.js';
import { createLyricsAiPanel } from './lyrics-ai-upload.js';
import { spotifyImportManager } from './spotify-import-manager.js';
import { spotifyLikesImporter } from './spotify-likes-importer.js';
import { isSupportedSelfHostedUploadFile, uploadSelfHostedFilesBatch } from './selfhost-upload-batch.js';
import {
    createSpotifyImport,
    deleteSelfHostedTrack,
    listSelfHostedTracks,
    updateSelfHostedTrack,
    uploadSelfHostedTrack,
} from './selfhost-server-api.js';
import { formatBytes, storageSummaryLabel, summarizeStorage, trackStorageBytes } from './storage-units.js';
import {
    detectSpotifyLink,
    groupTracksByAlbum,
    groupTracksByArtist,
    groupTracksByUploadDay,
    patchTrackMetadata,
    sortByUploadDate,
    trackMatchesQuery,
    uploadDayLabel,
} from './upload-gallery.js';

const EASE_OUT = 'cubic-bezier(0.22, 1, 0.36, 1)';
const EASE_SPRING = 'cubic-bezier(0.34, 1.4, 0.64, 1)';
const FALLBACK_COVER = '/assets/appicon.png';
const LINK_KIND_LABELS = { track: 'Track', album: 'Album', playlist: 'Playlist', artist: 'Artist', link: 'Link' };

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

function formatDuration(seconds) {
    const value = Math.max(0, Math.round(Number(seconds) || 0));
    return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}`;
}

function formatPlaytime(seconds) {
    const minutes = Math.round((Number(seconds) || 0) / 60);
    if (minutes < 60) return `${minutes} min`;
    return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')}`;
}

const coverOf = (track) => track?.album?.cover || track?.cover || track?.serverCoverUrl || FALLBACK_COVER;

function animate(element, keyframes, options) {
    if (!element?.animate || reducedMotion()) return null;
    return element.animate(keyframes, { fill: 'both', ...options });
}

/* ---------------------------------------------------------------- segmented control */

function createSegmented(root, { onChange }) {
    const pill = root.querySelector('.us-segmented-pill');
    const buttons = [...root.querySelectorAll('[role="tab"]')];
    const place = (instant = false) => {
        const active = buttons.find((button) => button.getAttribute('aria-selected') === 'true');
        if (!active || !pill || !active.offsetWidth) return;
        if (instant) pill.style.transition = 'none';
        pill.style.setProperty('--pill-x', `${active.offsetLeft}px`);
        pill.style.setProperty('--pill-w', `${active.offsetWidth}px`);
        if (instant) requestAnimationFrame(() => (pill.style.transition = ''));
        root.dataset.ready = 'true';
    };
    const select = (button, { focus = false, silent = false } = {}) => {
        if (!button || button.getAttribute('aria-selected') === 'true') return;
        const from = buttons.findIndex((item) => item.getAttribute('aria-selected') === 'true');
        buttons.forEach((item) => {
            const active = item === button;
            item.setAttribute('aria-selected', String(active));
            item.tabIndex = active ? 0 : -1;
        });
        if (focus) button.focus();
        place();
        // A little squash on the pill as it travels sells the motion.
        animate(pill, [{ scale: '1 1' }, { scale: '1.04 0.92' }, { scale: '1 1' }], {
            duration: 380,
            easing: EASE_OUT,
            fill: 'none',
        });
        if (!silent) onChange(button, buttons.indexOf(button) - from);
    };
    root.addEventListener('click', (event) => select(event.target.closest('[role="tab"]')));
    root.addEventListener('keydown', (event) => {
        const index = buttons.indexOf(document.activeElement);
        if (index < 0) return;
        const step = { ArrowRight: 1, ArrowLeft: -1, Home: -index, End: buttons.length - 1 - index }[event.key];
        if (step === undefined) return;
        event.preventDefault();
        select(buttons[(index + step + buttons.length) % buttons.length], { focus: true });
    });
    new ResizeObserver(() => place(true)).observe(root);
    place(true);
    return { select, place, buttons };
}

/* ---------------------------------------------------------------- context menu */

function createMenu() {
    let element = null;
    let cleanup = [];
    let restoreFocus = null;
    let onClosed = null;

    const close = ({ focus = true } = {}) => {
        if (!element) return;
        const menu = element;
        element = null;
        onClosed?.();
        onClosed = null;
        cleanup.forEach((fn) => fn());
        cleanup = [];
        menu.classList.add('is-closing');
        const remove = () => menu.remove();
        if (reducedMotion()) remove();
        else {
            menu.addEventListener('animationend', remove, { once: true });
            setTimeout(remove, 260);
        }
        if (focus && restoreFocus?.isConnected) restoreFocus.focus({ preventScroll: true });
        restoreFocus = null;
    };

    const open = ({ x, y, anchor, header = '', items, onClose = null }) => {
        close({ focus: false });
        onClosed = onClose;
        restoreFocus = anchor || document.activeElement;
        const menu = document.createElement('div');
        menu.className = 'us-menu';
        menu.setAttribute('role', 'menu');
        let index = 0;
        menu.innerHTML = `${header}${items
            .filter(Boolean)
            .map((item) =>
                item === 'divider'
                    ? '<div class="us-menu-divider" role="separator"></div>'
                    : `<button type="button" role="menuitem" class="us-menu-item${item.danger ? ' is-danger' : ''}" data-menu-id="${item.id}" style="--i:${index++}"${item.disabled ? ' disabled' : ''}>${item.icon(17)}<span>${escapeHtml(item.label)}</span>${item.hint ? `<kbd>${escapeHtml(item.hint)}</kbd>` : ''}</button>`
            )
            .join('')}`;
        document.body.appendChild(menu);
        element = menu;

        // Place at the pointer, or under the anchor; flip away from the viewport edges.
        // offset* ignore the scale of the entrance animation; getBoundingClientRect would not.
        const rect = { width: menu.offsetWidth, height: menu.offsetHeight };
        const margin = 10;
        const fromPoint = x != null && y != null;
        let left = x;
        let top = y;
        if (!fromPoint && anchor) {
            const box = anchor.getBoundingClientRect();
            left = box.right - rect.width;
            top = box.bottom + 6;
        }
        let originX = fromPoint ? 'left' : 'right';
        let originY = 'top';
        if (left + rect.width > innerWidth - margin) {
            left = fromPoint ? left - rect.width : innerWidth - margin - rect.width;
            originX = 'right';
        }
        if (top + rect.height > innerHeight - margin) {
            const above = fromPoint ? top - rect.height : anchor.getBoundingClientRect().top - rect.height - 6;
            // Flip up only when it fits better there; otherwise pin to the bottom edge.
            top = above >= margin ? above : innerHeight - margin - rect.height;
            originY = 'bottom';
        }
        menu.style.left = `${Math.max(margin, left)}px`;
        menu.style.top = `${Math.max(margin, top)}px`;
        menu.style.transformOrigin = `${originX} ${originY}`;

        const enabled = () => [...menu.querySelectorAll('.us-menu-item:not(:disabled)')];
        const byId = new Map(items.filter((item) => item && item !== 'divider').map((item) => [item.id, item]));
        const armed = new Map();

        menu.addEventListener('click', async (event) => {
            const button = event.target.closest('.us-menu-item');
            if (!button) return;
            const item = byId.get(button.dataset.menuId);
            if (!item) return;
            if (item.confirm && !armed.has(button)) {
                // First press arms the destructive action; the second one runs it.
                const label = button.querySelector('span');
                const original = label.textContent;
                label.textContent = item.confirm;
                button.classList.add('is-armed');
                animate(
                    button,
                    [
                        { transform: 'translateX(0)' },
                        { transform: 'translateX(-3px)' },
                        { transform: 'translateX(3px)' },
                        { transform: 'translateX(0)' },
                    ],
                    { duration: 240, fill: 'none' }
                );
                armed.set(
                    button,
                    setTimeout(() => {
                        armed.delete(button);
                        button.classList.remove('is-armed');
                        label.textContent = original;
                    }, 3200)
                );
                return;
            }
            clearTimeout(armed.get(button));
            close({ focus: false });
            await item.run();
        });
        menu.addEventListener('keydown', (event) => {
            const list = enabled();
            const current = list.indexOf(document.activeElement);
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                const step = event.key === 'ArrowDown' ? 1 : -1;
                list[(current + step + list.length) % list.length]?.focus();
            } else if (event.key === 'Home' || event.key === 'End') {
                event.preventDefault();
                list[event.key === 'Home' ? 0 : list.length - 1]?.focus();
            } else if (event.key === 'Escape' || event.key === 'Tab') {
                event.preventDefault();
                event.stopPropagation();
                close();
            }
        });

        const outside = (event) => {
            if (!menu.contains(event.target)) close({ focus: false });
        };
        const dismiss = () => close({ focus: false });
        // Defer so the opening click/contextmenu does not immediately close it.
        setTimeout(() => {
            if (element !== menu) return;
            document.addEventListener('pointerdown', outside, true);
            document.addEventListener('contextmenu', outside, true);
            window.addEventListener('blur', dismiss);
            window.addEventListener('resize', dismiss);
            document.querySelector('.main-content')?.addEventListener('scroll', dismiss, { passive: true });
            window.addEventListener('popstate', dismiss);
            cleanup.push(() => {
                document.removeEventListener('pointerdown', outside, true);
                document.removeEventListener('contextmenu', outside, true);
                window.removeEventListener('blur', dismiss);
                window.removeEventListener('resize', dismiss);
                document.querySelector('.main-content')?.removeEventListener('scroll', dismiss);
                window.removeEventListener('popstate', dismiss);
                armed.forEach((timer) => clearTimeout(timer));
            });
        });
        enabled()[0]?.focus({ preventScroll: true });
    };

    return { open, close, isOpen: () => Boolean(element) };
}

/* ---------------------------------------------------------------- modal helpers */

function showModal(modal) {
    modal.hidden = false;
    modal.classList.remove('is-closing');
    modal.querySelector('input:not([type="checkbox"]):not(:disabled), button:not(.us-modal-backdrop)')?.focus();
}

function hideModal(modal) {
    if (modal.hidden || modal.classList.contains('is-closing')) return;
    if (reducedMotion()) {
        modal.hidden = true;
        return;
    }
    modal.classList.add('is-closing');
    setTimeout(() => {
        modal.hidden = true;
        modal.classList.remove('is-closing');
    }, 220);
}

/* ---------------------------------------------------------------- page */

export async function initializeUploadStudio() {
    const page = document.getElementById('page-upload');
    const studio = document.getElementById('upload-studio');
    const gallery = document.getElementById('selfhost-uploaded-tracks');
    const input = document.getElementById('selfhost-upload-input');
    if (!page || !studio || !gallery || !input) return;

    const stats = document.getElementById('selfhost-upload-stats');
    const searchInput = document.getElementById('upload-library-search');
    const selectToggle = document.getElementById('upload-select-mode');
    const dropzone = document.getElementById('local-upload-dropzone');
    const dropveil = document.getElementById('upload-dropveil');
    const spotifyForm = document.getElementById('spotify-import-form');
    const spotifyInput = document.getElementById('spotify-import-url');
    const spotifyButton = document.getElementById('spotify-import-btn');
    const spotifyHint = document.getElementById('spotify-import-hint');
    const linkKind = studio.querySelector('[data-link-kind]');
    const pasteButton = studio.querySelector('[data-link-paste]');
    const panels = studio.querySelector('.us-panels');
    const activitySection = document.getElementById('upload-active-section');
    const activityList = document.getElementById('upload-active-jobs');
    const activitySummary = document.getElementById('upload-active-summary');

    const state = {
        tracks: [],
        loaded: false,
        view: 'tracks',
        query: '',
        selecting: false,
        selected: new Set(),
        anchorId: null,
        seen: new Set(),
        fresh: new Set(),
        jobs: [],
        local: new Map(),
        playingId: Player.instance?.currentTrack ? String(Player.instance.currentTrack.id) : null,
    };
    const menu = createMenu();
    const isActive = () => page.classList.contains('active');
    const trackById = (id) => state.tracks.find((track) => String(track.id) === String(id));
    const selectedTracks = () => state.tracks.filter((track) => state.selected.has(String(track.id)));
    const visibleTracks = () => sortByUploadDate(state.tracks.filter((track) => trackMatchesQuery(track, state.query)));
    const signedIn = () => Boolean(authManager.user);

    const lyricsAiSection = document.getElementById('upload-lyrics-ai');
    if (lyricsAiSection) {
        const lyricsAi = createLyricsAiPanel(lyricsAiSection);
        window.addEventListener('upload-page-shown', () => void lyricsAi.refresh());
        if (isActive()) void lyricsAi.refresh();
    }

    /* ------------------------------------------------------------ import tabs */

    let importTab = 'spotify';
    const importTabs = createSegmented(studio.querySelector('.us-dock-tabs'), {
        onChange: (button, direction) => switchImportPanel(button.dataset.importTab, direction),
    });

    function switchImportPanel(name, direction = 1) {
        if (name === importTab) return;
        const current = panels.querySelector(`[data-import-panel="${importTab}"]`);
        const next = panels.querySelector(`[data-import-panel="${name}"]`);
        if (!next) return;
        importTab = name;
        const from = panels.offsetHeight;
        current.hidden = true;
        next.hidden = false;
        const to = panels.offsetHeight;
        animate(panels, [{ height: `${from}px` }, { height: `${to}px` }], {
            duration: 420,
            easing: EASE_OUT,
            fill: 'none',
        });
        const shift = Math.sign(direction || 1) * 22;
        animate(
            next,
            [
                { opacity: 0, transform: `translateX(${shift}px)`, filter: 'blur(6px)' },
                { opacity: 1, transform: 'none', filter: 'blur(0)' },
            ],
            { duration: 420, easing: EASE_OUT, fill: 'none' }
        );
    }

    const showImportTab = (name) =>
        importTabs.select(importTabs.buttons.find((button) => button.dataset.importTab === name));

    /* ------------------------------------------------------------ Spotify link */

    const setHint = (message, tone = '') => {
        spotifyHint.textContent = message;
        spotifyHint.dataset.tone = tone;
    };
    const defaultHint = spotifyHint.textContent.trim();

    const updateLinkState = () => {
        const value = spotifyInput.value.trim();
        const { kind, valid } = detectSpotifyLink(value);
        const field = spotifyInput.closest('.us-link-field');
        field.dataset.state = !value ? '' : valid ? 'valid' : 'invalid';
        field.dataset.filled = String(Boolean(value));
        spotifyButton.disabled = !valid || spotifyButton.dataset.busy === 'true';
        const label = valid ? LINK_KIND_LABELS[kind] : '';
        if (label && linkKind.textContent !== label) {
            linkKind.textContent = label;
            linkKind.hidden = false;
            animate(
                linkKind,
                [
                    { opacity: 0, transform: 'scale(0.6)' },
                    { opacity: 1, transform: 'scale(1)' },
                ],
                { duration: 360, easing: EASE_SPRING, fill: 'none' }
            );
        } else if (!label) {
            linkKind.hidden = true;
            linkKind.textContent = '';
        }
        if (spotifyHint.dataset.tone === 'error') setHint(defaultHint);
    };
    spotifyInput.addEventListener('input', updateLinkState);
    spotifyInput.addEventListener('blur', () => {
        if (spotifyInput.closest('.us-link-field').dataset.state === 'invalid')
            setHint('That is not a Spotify track, album or playlist link.', 'error');
    });
    pasteButton?.addEventListener('click', async () => {
        try {
            const text = await navigator.clipboard.readText();
            spotifyInput.value = text.trim();
            updateLinkState();
            spotifyInput.focus();
        } catch {
            spotifyInput.focus();
            setHint('Press Ctrl+V (⌘V on Mac) to paste the link.', '');
        }
    });

    spotifyForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        const url = spotifyInput.value.trim();
        if (!detectSpotifyLink(url).valid) return;
        if (!canUsePermission('upload_music'))
            return setHint('Imports are turned off by the server administrator.', 'error');
        if (!signedIn()) return setHint('Sign in before importing music to the server.', 'error');
        spotifyButton.dataset.busy = 'true';
        spotifyButton.disabled = true;
        setHint('Finding the best lossless files…');
        try {
            await createSpotifyImport(url);
            spotifyInput.value = '';
            spotifyButton.dataset.busy = 'done';
            setHint('Import started. Follow it under In progress; you can leave this page.', 'success');
            await spotifyImportManager.refresh();
        } catch (error) {
            console.error('[Upload] Spotify import failed:', error);
            setHint(error?.message || 'The import could not start.', 'error');
            animate(
                spotifyInput.closest('.us-link-field'),
                [
                    { transform: 'translateX(0)' },
                    { transform: 'translateX(-6px)' },
                    { transform: 'translateX(5px)' },
                    { transform: 'translateX(-3px)' },
                    { transform: 'translateX(0)' },
                ],
                { duration: 380, fill: 'none' }
            );
            delete spotifyButton.dataset.busy;
        } finally {
            setTimeout(() => {
                if (spotifyButton.dataset.busy === 'done') delete spotifyButton.dataset.busy;
                updateLinkState();
            }, 1400);
            updateLinkState();
        }
    });

    /* ------------------------------------------------------------ local files */

    let batchCounter = 0;
    const uploadFiles = async (files) => {
        const supported = files.filter(isSupportedSelfHostedUploadFile);
        if (!supported.length) {
            showNotification('Choose music files (and optional lyrics files with the same name).');
            return;
        }
        if (!canUsePermission('upload_music')) {
            showNotification('Music uploads are turned off by the server administrator.', 'error');
            return;
        }
        const batch = ++batchCounter;
        const { readTrackMetadata } = await import('./metadata.js');
        const result = await uploadSelfHostedFilesBatch(supported, {
            authUser: authManager.user,
            useSpicyLyrics: Boolean(document.getElementById('upload-use-spicy-lyrics')?.checked),
            allowUnauthenticated: !authManager.user && document.documentElement.dataset.canUpload === 'true',
            readTrackMetadata,
            uploadTrack: (metadata, file, coverFile) => uploadSelfHostedTrack(metadata, file, coverFile),
            onProgress: (event) => {
                if (event.type === 'start') {
                    event.files.forEach((file, index) =>
                        state.local.set(`local-${batch}-${index}`, { name: file.name, status: 'waiting' })
                    );
                } else {
                    const item = state.local.get(`local-${batch}-${event.index}`);
                    if (!item) return;
                    item.status = event.status;
                    if (event.metadata) {
                        item.title = event.metadata.title || item.title;
                        item.artist = event.metadata.artist?.name || item.artist;
                        if (!item.cover && typeof event.metadata.album?.cover === 'string')
                            item.cover = event.metadata.album.cover;
                    }
                    if (event.error) item.error = event.error;
                    if (event.status === 'done') {
                        setTimeout(() => {
                            state.local.delete(`local-${batch}-${event.index}`);
                            renderActivity();
                        }, 2600);
                    }
                }
                renderActivity();
            },
        });
        input.value = '';
        if (result.successCount > 0) {
            await refresh();
            window.dispatchEvent(new CustomEvent('library-changed'));
        }
        if (result.finalMessage) showNotification(result.finalMessage);
    };

    input.addEventListener('change', () => void uploadFiles(Array.from(input.files || [])));
    dropzone?.addEventListener('click', (event) => {
        if (event.target.closest('label, input')) return;
        input.click();
    });

    // Drag files anywhere over the page: a full veil invites the drop.
    let dragDepth = 0;
    const hasFiles = (event) => [...(event.dataTransfer?.types || [])].includes('Files');
    const setVeil = (open, count = 0) => {
        dropveil.classList.toggle('is-open', open);
        dropzone?.classList.toggle('is-dragging', open);
        if (open)
            dropveil.querySelector('[data-dropveil-count]').textContent = count
                ? `${plural(count, 'file')} ready to upload`
                : 'Music and lyrics files';
    };
    window.addEventListener('dragenter', (event) => {
        if (!isActive() || !hasFiles(event)) return;
        event.preventDefault();
        if (dragDepth++ === 0) {
            setVeil(true, event.dataTransfer?.items?.length || 0);
            showImportTab('files');
        }
    });
    window.addEventListener('dragover', (event) => {
        if (!isActive() || !hasFiles(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
    });
    window.addEventListener('dragleave', (event) => {
        if (!isActive() || !hasFiles(event)) return;
        if (--dragDepth <= 0) {
            dragDepth = 0;
            setVeil(false);
        }
    });
    window.addEventListener('drop', (event) => {
        if (!isActive() || !hasFiles(event)) return;
        event.preventDefault();
        dragDepth = 0;
        setVeil(false);
        void uploadFiles(Array.from(event.dataTransfer?.files || []));
    });

    /* ------------------------------------------------------------ activity */

    const LOCAL_STATUS = {
        waiting: 'Waiting',
        reading: 'Reading tags',
        uploading: 'Uploading',
        done: 'Added to the library',
        failed: 'Failed',
    };

    function activityItems() {
        const jobs = state.jobs
            .filter((job) => ['queued', 'resolving', 'downloading'].includes(job.status))
            .map((job) => {
                const total = Number(job.total || 0);
                const done = Number(job.completed || 0) + Number(job.failed || 0);
                return {
                    key: `job-${job.id}`,
                    cover: job.cover || FALLBACK_COVER,
                    title: job.title || 'Spotify import',
                    subtitle: job.current_track || 'Reading Spotify metadata…',
                    meta: total ? `${done}/${total}` : '',
                    progress: total ? Math.max(4, Math.round((done / total) * 100)) : null,
                    status: 'running',
                    source: 'Spotify',
                };
            });
        const local = [...state.local].map(([key, item]) => ({
            key,
            cover: item.cover || null,
            title: item.title || item.name,
            subtitle: item.status === 'failed' ? item.error || 'Upload failed' : item.artist || item.name,
            meta: LOCAL_STATUS[item.status] || '',
            progress: item.status === 'done' ? 100 : item.status === 'failed' ? 100 : null,
            status: item.status === 'done' ? 'done' : item.status === 'failed' ? 'failed' : 'running',
            source: 'File',
        }));
        return [...local, ...jobs];
    }

    function renderActivity() {
        const items = activityItems();
        const running = items.filter((item) => item.status === 'running').length;
        if (items.length && activitySection.hidden) {
            activitySection.hidden = false;
            animate(
                activitySection,
                [
                    { opacity: 0, transform: 'translateY(-8px)' },
                    { opacity: 1, transform: 'none' },
                ],
                { duration: 360, easing: EASE_OUT, fill: 'none' }
            );
        }
        activitySummary.textContent = running ? `${plural(running, 'item')} running` : 'Finished';
        const keys = new Set(items.map((item) => item.key));
        activityList.querySelectorAll(':scope > li[data-key]').forEach((row) => {
            if (keys.has(row.dataset.key) || row.dataset.leaving) return;
            row.dataset.leaving = 'true';
            const done = () => {
                row.remove();
                if (!activityList.children.length) activitySection.hidden = true;
            };
            const motion = animate(
                row,
                [
                    { opacity: 1, height: `${row.offsetHeight}px` },
                    { opacity: 0, height: '0px', marginBottom: '-0.5rem' },
                ],
                { duration: 320, easing: EASE_OUT }
            );
            if (motion) motion.onfinish = done;
            else done();
        });
        items.forEach((item, index) => {
            let row = activityList.querySelector(`:scope > li[data-key="${CSS.escape(item.key)}"]`);
            if (!row) {
                row = document.createElement('li');
                row.className = 'us-activity-row';
                row.dataset.key = item.key;
                row.innerHTML = `<span class="us-activity-cover"></span><div class="us-activity-copy"><strong></strong><span></span></div><span class="us-activity-meta"></span><span class="us-activity-bar"><i></i></span>`;
                activityList.insertBefore(row, activityList.children[index] || null);
                animate(
                    row,
                    [
                        { opacity: 0, transform: 'translateY(10px) scale(0.98)' },
                        { opacity: 1, transform: 'none' },
                    ],
                    { duration: 420, delay: index * 40, easing: EASE_OUT }
                );
            }
            row.dataset.status = item.status;
            const cover = row.querySelector('.us-activity-cover');
            const coverHtml = item.cover
                ? `<img src="${escapeHtml(item.cover)}" alt="" />`
                : `<span class="us-activity-glyph">${I_MUSIC(18)}</span>`;
            if (cover.dataset.src !== (item.cover || '')) {
                cover.dataset.src = item.cover || '';
                cover.innerHTML = coverHtml;
            }
            row.querySelector('strong').textContent = item.title;
            row.querySelector('.us-activity-copy span').textContent = `${item.source} · ${item.subtitle}`;
            row.querySelector('.us-activity-meta').textContent = item.meta;
            const bar = row.querySelector('.us-activity-bar');
            bar.dataset.indeterminate = String(item.progress == null);
            bar.querySelector('i').style.width = item.progress == null ? '' : `${item.progress}%`;
        });
    }

    const completedJobs = new Set();
    let jobsPrimed = false;
    window.addEventListener('spotify-import-jobs', async (event) => {
        state.jobs = event.detail || [];
        renderActivity();
        const finished = state.jobs.filter((job) => ['completed', 'partial'].includes(job.status));
        const hasNew = jobsPrimed && finished.some((job) => !completedJobs.has(job.id));
        finished.forEach((job) => completedJobs.add(job.id));
        jobsPrimed = true;
        if (hasNew) await refresh();
    });

    /* ------------------------------------------------------------ stats */

    const counters = new Map();
    function countTo(element, value, format = String) {
        const from = counters.get(element) ?? 0;
        counters.set(element, value);
        if (from === value || reducedMotion() || !isActive()) {
            element.textContent = format(value);
            return;
        }
        const start = performance.now();
        const duration = 700;
        const tick = (now) => {
            const t = Math.min(1, (now - start) / duration);
            const eased = 1 - (1 - t) ** 3;
            element.textContent = format(Math.round(from + (value - from) * eased));
            if (t < 1 && counters.get(element) === value) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
    }

    function renderStats() {
        const albums = groupTracksByAlbum(state.tracks).length;
        const artists = groupTracksByArtist(state.tracks).length;
        const seconds = state.tracks.reduce((sum, track) => sum + (Number(track.duration) || 0), 0);
        countTo(stats.querySelector('[data-stat="tracks"]'), state.tracks.length);
        countTo(stats.querySelector('[data-stat="albums"]'), albums);
        countTo(stats.querySelector('[data-stat="artists"]'), artists);
        countTo(stats.querySelector('[data-stat="playtime"]'), Math.round(seconds), formatPlaytime);
        const { bytes } = summarizeStorage(state.tracks);
        const storage = stats.querySelector('[data-stat="storage"]');
        storage.textContent = state.tracks.length ? storageSummaryLabel(state.tracks) : '0 B';
        const limit = Number(getCachedAppConfig().storage_limit_bytes) || 0;
        const quota = stats.querySelector('[data-quota]');
        quota.hidden = !limit;
        if (limit) {
            const percent = Math.min(100, (bytes / limit) * 100);
            quota.querySelector('[data-quota-bar]').style.width = `${percent}%`;
            quota.dataset.level = percent >= 100 ? 'full' : percent >= 80 ? 'high' : '';
            quota.title = `${formatBytes(bytes)} of ${formatBytes(limit)} used`;
            storage.title = quota.title;
        }
    }
    window.addEventListener('instance-policy-applied', renderStats);

    /* ------------------------------------------------------------ library rendering */

    const libraryTabs = createSegmented(studio.querySelector('.us-view-tabs'), {
        onChange: (button, direction) => {
            state.view = button.dataset.libraryView;
            if (state.view !== 'tracks' && state.selecting) leaveSelection();
            renderLibrary({ direction });
        },
    });

    const trackCard = (track, index) => {
        const id = String(track.id);
        const title = track.title || 'Unknown title';
        const artist = track.artist?.name || 'Unknown artist';
        const selected = state.selected.has(id);
        const size = trackStorageBytes(track);
        return `<article class="us-card us-track${selected ? ' is-selected' : ''}${state.fresh.has(id) ? ' is-fresh' : ''}${state.playingId === id ? ' is-playing' : ''}" data-key="t:${escapeHtml(id)}" data-track-id="${escapeHtml(id)}" style="--i:${index}">
            <div class="us-card-art">
                <img src="${escapeHtml(coverOf(track))}" alt="" loading="lazy" decoding="async" />
                <span class="us-card-eq" aria-hidden="true"><i></i><i></i><i></i></span>
                <span class="us-card-duration">${formatDuration(track.duration)}</span>
            </div>
            <button type="button" class="us-card-hit" data-card-action="primary" aria-label="${escapeHtml(`${title} by ${artist}`)}" aria-pressed="${selected}"${size != null ? ` title="${escapeHtml(`${title} · ${formatBytes(size)}`)}"` : ''}></button>
            <button type="button" class="us-card-check" data-card-action="select" aria-label="${selected ? 'Deselect' : 'Select'} ${escapeHtml(title)}" tabindex="-1">${I_CHECK(15)}</button>
            <button type="button" class="us-card-more" data-card-action="menu" aria-label="More for ${escapeHtml(title)}" aria-haspopup="menu">${I_MORE(18)}</button>
            <button type="button" class="us-card-play" data-card-action="play" aria-label="Play ${escapeHtml(title)}" tabindex="-1">${I_PLAY(18)}</button>
            <div class="us-card-text">
                <strong>${track.explicit ? '<span class="us-explicit" title="Explicit">E</span>' : ''}${escapeHtml(title)}</strong>
                <span>${escapeHtml(artist)}</span>
            </div>
        </article>`;
    };

    const albumCard = (
        album,
        index
    ) => `<article class="us-card us-album" data-key="a:${escapeHtml(album.id)}" data-album-id="${escapeHtml(album.id)}" style="--i:${index}">
            <div class="us-card-art us-album-art">
                <span class="us-album-disc" aria-hidden="true" style="--cover:url('${escapeHtml(album.cover || FALLBACK_COVER)}')"></span>
                <img src="${escapeHtml(album.cover || FALLBACK_COVER)}" alt="" loading="lazy" decoding="async" />
                <span class="us-card-duration">${plural(album.tracks.length, 'track')}</span>
            </div>
            <button type="button" class="us-card-hit" data-card-action="primary" aria-label="Open ${escapeHtml(album.title)} by ${escapeHtml(album.artist)}"></button>
            <button type="button" class="us-card-more" data-card-action="menu" aria-label="More for ${escapeHtml(album.title)}" aria-haspopup="menu">${I_MORE(18)}</button>
            <button type="button" class="us-card-play" data-card-action="play" aria-label="Play ${escapeHtml(album.title)}" tabindex="-1">${I_PLAY(18)}</button>
            <div class="us-card-text">
                <strong>${escapeHtml(album.title)}</strong>
                <span>${escapeHtml(album.artist)}${album.year ? ` · ${escapeHtml(album.year)}` : ''}</span>
            </div>
        </article>`;

    const artistCard = (
        artist,
        index
    ) => `<article class="us-card us-artist" data-key="r:${escapeHtml(artist.id)}" data-artist-id="${escapeHtml(artist.id)}" style="--i:${index}">
            <div class="us-card-art us-artist-art">
                <img src="${escapeHtml(artist.picture || FALLBACK_COVER)}" alt="" loading="lazy" decoding="async" />
            </div>
            <button type="button" class="us-card-hit" data-card-action="primary" aria-label="Open ${escapeHtml(artist.name)}"></button>
            <button type="button" class="us-card-more" data-card-action="menu" aria-label="More for ${escapeHtml(artist.name)}" aria-haspopup="menu">${I_MORE(18)}</button>
            <button type="button" class="us-card-play" data-card-action="play" aria-label="Play ${escapeHtml(artist.name)}" tabindex="-1">${I_PLAY(18)}</button>
            <div class="us-card-text">
                <strong>${escapeHtml(artist.name)}</strong>
                <span>${plural(artist.tracks.length, 'track')}${artist.albumCount ? ` · ${plural(artist.albumCount, 'album')}` : ''}</span>
            </div>
        </article>`;

    const emptyState = (icon, title, text, action = '') => `<div class="us-empty" data-key="empty">
            <span class="us-empty-icon">${icon(26)}</span>
            <strong>${title}</strong><span>${text}</span>${action}
        </div>`;

    function libraryHtml() {
        if (!state.loaded)
            return `<div class="us-grid us-skeleton" aria-hidden="true">${Array.from({ length: 10 }, (_, i) => `<div class="us-skeleton-card" style="--i:${i}"><span></span><i></i><i></i></div>`).join('')}</div>`;
        if (!signedIn() && getCachedAppConfig().require_login !== false)
            return emptyState(
                I_MUSIC,
                'Sign in to see the shared library',
                'Everything uploaded to this server appears here.'
            );
        if (!state.tracks.length)
            return emptyState(
                I_FOLDER,
                'Nothing here yet',
                'Paste a Spotify link above, or drop music files anywhere on this page.',
                '<button type="button" class="us-ghost" data-empty-action="files">Choose files</button>'
            );
        const tracks = visibleTracks();
        if (!tracks.length)
            return emptyState(
                I_SEARCH_X,
                `Nothing matches “${escapeHtml(state.query)}”`,
                'Try a title, an artist or an album.',
                '<button type="button" class="us-ghost" data-empty-action="clear">Clear filter</button>'
            );
        if (state.view === 'albums') {
            const albums = groupTracksByAlbum(tracks);
            return albums.length
                ? `<div class="us-grid">${albums.map(albumCard).join('')}</div>`
                : emptyState(I_DISC, 'No albums', 'These songs have no album name yet.');
        }
        if (state.view === 'artists')
            return `<div class="us-grid us-grid-artists">${groupTracksByArtist(tracks).map(artistCard).join('')}</div>`;
        return groupTracksByUploadDay(tracks)
            .map((group) => {
                const seconds = group.tracks.reduce((sum, track) => sum + (Number(track.duration) || 0), 0);
                const label = uploadDayLabel(group.key);
                return `<section class="us-day" data-key="d:${group.key}" data-day="${group.key}" aria-label="${escapeHtml(label)}">
                    <header class="us-day-head">
                        <h4>${escapeHtml(label)}</h4>
                        <span class="us-muted">${plural(group.tracks.length, 'song')} · ${formatPlaytime(seconds)}</span>
                        <span class="us-day-actions">
                            <button type="button" class="us-chip" data-day-action="select">${I_CHECK_ALL(14)}<span>Select day</span></button>
                            <button type="button" class="us-chip" data-day-action="play">${I_PLAY(13)}<span>Play</span></button>
                        </span>
                    </header>
                    <div class="us-grid">${group.tracks.map(trackCard).join('')}</div>
                </section>`;
            })
            .join('');
    }

    function renderLibrary({ direction = 0, flip = true } = {}) {
        const tracks = visibleTracks();
        const albums = groupTracksByAlbum(tracks).length;
        const artists = groupTracksByArtist(tracks).length;
        studio.querySelector('[data-view-count="tracks"]').textContent = tracks.length;
        studio.querySelector('[data-view-count="albums"]').textContent = albums;
        studio.querySelector('[data-view-count="artists"]').textContent = artists;
        libraryTabs.place();

        // FLIP: remember where every keyed item was, render, then glide them from there.
        const before = new Map();
        if (flip && !direction && !reducedMotion())
            gallery
                .querySelectorAll('[data-key]')
                .forEach((element) => before.set(element.dataset.key, element.getBoundingClientRect()));
        const firstPaint = !gallery.dataset.painted && state.loaded;
        gallery.innerHTML = libraryHtml();
        gallery.dataset.view = state.view;
        if (state.loaded) gallery.dataset.painted = 'true';

        if (direction) {
            animate(
                gallery,
                [
                    { opacity: 0, transform: `translateX(${Math.sign(direction) * 26}px)`, filter: 'blur(5px)' },
                    { opacity: 1, transform: 'none', filter: 'blur(0)' },
                ],
                { duration: 440, easing: EASE_OUT, fill: 'none' }
            );
            gallery.querySelectorAll('.us-card').forEach((card, index) => {
                animate(
                    card,
                    [
                        { opacity: 0, transform: 'translateY(14px) scale(0.97)' },
                        { opacity: 1, transform: 'none' },
                    ],
                    { duration: 480, delay: Math.min(index, 18) * 22, easing: EASE_OUT, fill: 'backwards' }
                );
            });
        } else if (firstPaint) {
            gallery.querySelectorAll('.us-day-head, .us-card').forEach((element, index) => {
                animate(
                    element,
                    [
                        { opacity: 0, transform: 'translateY(22px) scale(0.96)' },
                        { opacity: 1, transform: 'none' },
                    ],
                    { duration: 620, delay: 80 + Math.min(index, 22) * 32, easing: EASE_OUT, fill: 'backwards' }
                );
            });
        } else if (before.size) {
            gallery.querySelectorAll('[data-key]').forEach((element) => {
                const old = before.get(element.dataset.key);
                if (!old) {
                    if (element.classList.contains('us-card') || element.classList.contains('us-day'))
                        animate(
                            element,
                            [
                                { opacity: 0, transform: 'scale(0.9)' },
                                { opacity: 1, transform: 'none' },
                            ],
                            { duration: 420, delay: 60, easing: EASE_SPRING, fill: 'backwards' }
                        );
                    return;
                }
                if (element.classList.contains('us-day')) return;
                const now = element.getBoundingClientRect();
                const dx = old.left - now.left;
                const dy = old.top - now.top;
                if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
                animate(element, [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], {
                    duration: 520,
                    easing: EASE_OUT,
                    fill: 'none',
                });
            });
        }
        syncSelection();
    }

    /* ------------------------------------------------------------ data */

    let refreshing = null;
    let refreshAgain = false;
    async function refresh() {
        if (refreshing) {
            refreshAgain = true;
            return refreshing;
        }
        refreshing = (async () => {
            const tracks = await listSelfHostedTracks().catch((error) => {
                console.warn('[Upload] Failed to list tracks:', error);
                return state.tracks;
            });
            if (state.loaded)
                tracks.forEach((track) => !state.seen.has(String(track.id)) && state.fresh.add(String(track.id)));
            tracks.forEach((track) => state.seen.add(String(track.id)));
            state.tracks = tracks;
            state.loaded = true;
            const ids = new Set(tracks.map((track) => String(track.id)));
            [...state.selected].forEach((id) => !ids.has(id) && state.selected.delete(id));
            renderStats();
            renderLibrary();
        })();
        try {
            await refreshing;
        } finally {
            refreshing = null;
        }
        if (refreshAgain) {
            refreshAgain = false;
            await refresh();
        }
    }

    /* ------------------------------------------------------------ playback */

    async function playTracks(tracks, index = 0, label = 'Uploaded tracks', { shuffle = false } = {}) {
        if (!tracks.length) return;
        const queue = shuffle ? [...tracks].sort(() => Math.random() - 0.5) : tracks;
        await Player.instance.setQueue(queue, shuffle ? 0 : index, false, {
            kind: 'unknown',
            id: null,
            label,
            href: '/upload',
        });
        document.getElementById('shuffle-btn')?.classList.remove('active');
        await Player.instance.playTrackFromQueue();
    }

    async function queueTracks(tracks, next = false) {
        if (!tracks.length) return;
        if (next) await Player.instance.addNextToQueue(tracks);
        else await Player.instance.addToQueue(tracks, { userInitiated: true });
        if (window.renderQueueFunction) await window.renderQueueFunction();
        showNotification(
            `${next ? 'Playing next' : 'Added to queue'}: ${tracks.length === 1 ? tracks[0].title : plural(tracks.length, 'track')}`
        );
    }

    async function downloadSome(tracks) {
        if (!canUsePermission('download_music'))
            return showNotification('Downloads are turned off by the server administrator.', 'error');
        await downloadTracks(tracks, MusicAPI.instance, downloadQualitySettings.getQuality(), LyricsManager.instance);
    }

    const canEdit = () => signedIn() && canUsePermission('edit_catalog');
    const canDelete = () => signedIn() && canUsePermission('delete_catalog');

    async function editTracks(tracks) {
        if (!canEdit()) return showNotification('Sign in with catalogue editing rights to edit songs.', 'error');
        if (tracks.length === 1) return UIRenderer.instance.openMetadataEditor('track', tracks[0]);
        openBulkEditor(tracks);
    }

    async function deleteTracks(tracks) {
        if (!canDelete()) return showNotification('Sign in with deletion rights to remove songs.', 'error');
        const ids = new Set(tracks.map((track) => String(track.id)));
        const cards = [...gallery.querySelectorAll('.us-track')].filter((card) => ids.has(card.dataset.trackId));
        cards.forEach((card) => card.classList.add('is-leaving'));
        await runOperation(
            tracks,
            async (track) => {
                await deleteSelfHostedTrack(track.id);
                await db.deleteUploadedTrack(track.id).catch(() => {});
            },
            'Deleting',
            (count) => `${plural(count, 'track')} deleted`
        );
    }

    /* ------------------------------------------------------------ menus */

    const menuHeader = (cover, title, subtitle, round = false) => `<div class="us-menu-head">
            <img src="${escapeHtml(cover || FALLBACK_COVER)}" alt=""${round ? ' class="is-round"' : ''} />
            <div><strong>${escapeHtml(title)}</strong><span>${escapeHtml(subtitle)}</span></div>
        </div>`;

    function trackMenuItems(track) {
        const inSelection = state.selected.has(String(track.id)) && state.selected.size > 1;
        const targets = inSelection ? selectedTracks() : [track];
        const many = targets.length > 1;
        return [
            {
                id: 'play',
                label: many ? `Play ${targets.length} tracks` : 'Play',
                icon: I_PLAY,
                run: () => (many ? playTracks(targets) : playTracks(visibleTracks(), visibleTracks().indexOf(track))),
            },
            { id: 'next', label: 'Play next', icon: I_LIST_START, run: () => queueTracks(targets, true) },
            { id: 'queue', label: 'Add to queue', icon: I_LIST_PLUS, run: () => queueTracks(targets) },
            'divider',
            !many &&
                track.album?.id && {
                    id: 'album',
                    label: 'Go to album',
                    icon: I_DISC,
                    run: () => navigate(`/album/${track.album.id}`),
                },
            !many &&
                track.artist?.id && {
                    id: 'artist',
                    label: 'Go to artist',
                    icon: I_ARTIST,
                    run: () => navigate(`/artist/${track.artist.id}`),
                },
            !many && 'divider',
            canEdit() && {
                id: 'edit',
                label: many ? `Edit ${targets.length} tracks` : 'Edit details',
                icon: I_EDIT,
                run: () => editTracks(targets),
            },
            { id: 'download', label: 'Download', icon: I_DOWNLOAD, run: () => downloadSome(targets) },
            {
                id: 'select',
                label: state.selected.has(String(track.id)) ? 'Deselect' : 'Select',
                icon: I_SELECT,
                run: () => toggleSelect(String(track.id)),
            },
            canDelete() && 'divider',
            canDelete() && {
                id: 'delete',
                label: many ? `Delete ${targets.length} tracks` : 'Delete',
                confirm: 'Delete for everyone?',
                icon: I_TRASH,
                danger: true,
                run: () => deleteTracks(targets),
            },
        ];
    }

    function collectionMenuItems(kind, entity) {
        const tracks = entity.tracks;
        return [
            { id: 'play', label: 'Play', icon: I_PLAY, run: () => playTracks(tracks, 0, entity.title || entity.name) },
            {
                id: 'shuffle',
                label: 'Shuffle',
                icon: I_SHUFFLE,
                run: () => playTracks(tracks, 0, entity.title || entity.name, { shuffle: true }),
            },
            { id: 'next', label: 'Play next', icon: I_LIST_START, run: () => queueTracks(tracks, true) },
            { id: 'queue', label: 'Add to queue', icon: I_LIST_PLUS, run: () => queueTracks(tracks) },
            'divider',
            kind === 'album' && {
                id: 'open',
                label: 'Open album',
                icon: I_DISC,
                run: () => navigate(`/album/${entity.id}`),
            },
            kind === 'album' &&
                entity.artistId && {
                    id: 'artist',
                    label: 'Go to artist',
                    icon: I_ARTIST,
                    run: () => navigate(`/artist/${entity.artistId}`),
                },
            kind === 'artist' && {
                id: 'open',
                label: 'Open artist',
                icon: I_ARTIST,
                run: () => navigate(`/artist/${entity.id}`),
            },
            'divider',
            {
                id: 'select',
                label: `Select ${plural(tracks.length, 'track')}`,
                icon: I_SELECT,
                run: () => selectTracksInLibrary(tracks),
            },
            { id: 'download', label: 'Download', icon: I_DOWNLOAD, run: () => downloadSome(tracks) },
            canEdit() && { id: 'edit', label: 'Edit tracks', icon: I_EDIT, run: () => editTracks(tracks) },
        ];
    }

    function openCardMenu(card, point) {
        const anchor = card.querySelector('.us-card-more');
        let config = null;
        if (card.dataset.trackId) {
            const track = trackById(card.dataset.trackId);
            const size = trackStorageBytes(track);
            if (track)
                config = {
                    header: menuHeader(
                        coverOf(track),
                        track.title || 'Unknown title',
                        [track.artist?.name, size != null ? formatBytes(size) : null].filter(Boolean).join(' · ')
                    ),
                    items: trackMenuItems(track),
                };
        } else if (card.dataset.albumId) {
            const album = groupTracksByAlbum(visibleTracks()).find((item) => item.id === card.dataset.albumId);
            if (album)
                config = {
                    header: menuHeader(
                        album.cover,
                        album.title,
                        `${album.artist} · ${plural(album.tracks.length, 'track')}`
                    ),
                    items: collectionMenuItems('album', album),
                };
        } else if (card.dataset.artistId) {
            const artist = groupTracksByArtist(visibleTracks()).find((item) => item.id === card.dataset.artistId);
            if (artist)
                config = {
                    header: menuHeader(artist.picture, artist.name, plural(artist.tracks.length, 'track'), true),
                    items: collectionMenuItems('artist', artist),
                };
        }
        if (!config) return;
        card.classList.add('is-menu-open');
        menu.open({
            ...(point ? { x: point.x, y: point.y } : {}),
            anchor,
            ...config,
            onClose: () => card.classList.remove('is-menu-open'),
        });
    }

    /* ------------------------------------------------------------ selection */

    const dock = document.createElement('div');
    dock.className = 'us-selection';
    dock.id = 'upload-selection-bar';
    dock.hidden = true;
    dock.setAttribute('role', 'toolbar');
    dock.setAttribute('aria-label', 'Selected tracks');
    dock.innerHTML = `<button type="button" class="us-selection-close" data-sel="close" aria-label="Leave selection (Esc)" title="Leave selection (Esc)">${I_X(18)}</button>
        <div class="us-selection-count"><strong><span data-sel-count>0</span><span> selected</span></strong><span data-sel-meta>Tap songs to select them</span></div>
        <div class="us-selection-actions">
            <button type="button" data-sel="all" title="Select all (Ctrl+A)">${I_CHECK_ALL(18)}<span>All</span></button>
            <span class="us-selection-sep" aria-hidden="true"></span>
            <button type="button" data-sel="play" title="Play" data-needs-selection>${I_PLAY(18)}<span>Play</span></button>
            <button type="button" data-sel="queue" title="Add to queue" data-needs-selection>${I_LIST_PLUS(18)}<span>Queue</span></button>
            <button type="button" data-sel="download" title="Download" data-needs-selection>${I_DOWNLOAD(18)}<span>Download</span></button>
            <button type="button" data-sel="edit" title="Edit" data-needs-selection data-needs-edit>${I_EDIT(18)}<span>Edit</span></button>
            <button type="button" data-sel="delete" title="Delete for everyone" class="is-danger" data-needs-selection data-needs-delete>${I_TRASH(18)}<span>Delete</span></button>
        </div>`;
    document.body.appendChild(dock);

    // Fixed, centred on the library column and above whichever player bar is on screen.
    let dockFrame = 0;
    const placeDock = () => {
        cancelAnimationFrame(dockFrame);
        dockFrame = requestAnimationFrame(() => {
            if (dock.hidden) return;
            const column = gallery.getBoundingClientRect();
            const main = document.querySelector('.main-content')?.getBoundingClientRect();
            const player = document.querySelector('.now-playing-bar')?.getBoundingClientRect();
            let floor = Math.min(innerHeight, main?.bottom ?? innerHeight);
            if (player?.height && player.top < floor && player.bottom > floor - 40) floor = player.top;
            dock.style.setProperty('--dock-x', `${column.left + column.width / 2}px`);
            dock.style.setProperty('--dock-max', `${Math.max(280, column.width)}px`);
            dock.dataset.compact = String(column.width < 900);
            dock.dataset.tiny = String(column.width < 480);
            dock.style.setProperty('--dock-bottom', `${Math.max(12, innerHeight - floor + 14)}px`);
        });
    };
    window.addEventListener('resize', placeDock);
    window.addEventListener('scroll', placeDock, { passive: true, capture: true });

    function syncSelection() {
        const count = state.selected.size;
        studio.classList.toggle('is-selecting', state.selecting);
        gallery.querySelectorAll('.us-track').forEach((card) => {
            const on = state.selected.has(card.dataset.trackId);
            card.classList.toggle('is-selected', on);
            card.querySelector('.us-card-hit')?.setAttribute('aria-pressed', String(on));
        });
        selectToggle.classList.toggle('is-on', state.selecting);
        selectToggle.querySelector('span').textContent = state.selecting ? 'Done' : 'Select';
        const counter = dock.querySelector('[data-sel-count]');
        if (counter.textContent !== String(count)) {
            const up = count > Number(counter.textContent);
            counter.textContent = String(count);
            animate(
                counter,
                [
                    { transform: `translateY(${up ? 8 : -8}px)`, opacity: 0 },
                    { transform: 'none', opacity: 1 },
                ],
                { duration: 260, easing: EASE_OUT, fill: 'none' }
            );
        }
        dock.querySelector('[data-sel-meta]').textContent = count
            ? storageSummaryLabel(selectedTracks())
            : 'Tap songs to select them';
        dock.querySelectorAll('[data-needs-selection]').forEach((button) => (button.disabled = count === 0));
        dock.querySelector('[data-needs-edit]').hidden = !canEdit();
        dock.querySelector('[data-needs-delete]').hidden = !canDelete();
        const allButton = dock.querySelector('[data-sel="all"] span');
        allButton.textContent = count && count === visibleTracks().length ? 'None' : 'All';
        setDockOpen(state.selecting);
    }

    function setDockOpen(open) {
        if (open === !dock.hidden && !dock.classList.contains('is-leaving')) return;
        if (open) {
            dock.hidden = false;
            dock.classList.remove('is-leaving');
            placeDock();
            animate(
                dock,
                [
                    { opacity: 0, transform: 'translateY(28px) scale(0.94)' },
                    { opacity: 1, transform: 'none' },
                ],
                { duration: 460, easing: EASE_SPRING, fill: 'none' }
            );
            return;
        }
        if (dock.hidden) return;
        dock.classList.add('is-leaving');
        const motion = animate(
            dock,
            [
                { opacity: 1, transform: 'none' },
                { opacity: 0, transform: 'translateY(24px) scale(0.96)' },
            ],
            { duration: 240, easing: 'ease-in' }
        );
        const end = () => {
            if (!dock.classList.contains('is-leaving')) return;
            dock.hidden = true;
            dock.classList.remove('is-leaving');
            motion?.cancel();
        };
        if (motion) motion.onfinish = end;
        else end();
    }

    function enterSelection() {
        if (state.view !== 'tracks') libraryTabs.select(libraryTabs.buttons[0]);
        state.selecting = true;
        syncSelection();
    }

    function leaveSelection() {
        state.selecting = false;
        state.selected.clear();
        state.anchorId = null;
        syncSelection();
    }

    function toggleSelect(id, { range = false } = {}) {
        if (range && state.anchorId) {
            const ids = [...gallery.querySelectorAll('.us-track')].map((card) => card.dataset.trackId);
            const from = ids.indexOf(state.anchorId);
            const to = ids.indexOf(id);
            if (from >= 0 && to >= 0)
                ids.slice(Math.min(from, to), Math.max(from, to) + 1).forEach((item) => state.selected.add(item));
        } else if (state.selected.has(id)) state.selected.delete(id);
        else state.selected.add(id);
        state.anchorId = id;
        state.selecting = true;
        syncSelection();
        const check = gallery.querySelector(`.us-track[data-track-id="${CSS.escape(id)}"] .us-card-check`);
        if (state.selected.has(id))
            animate(check, [{ transform: 'scale(0.5)' }, { transform: 'scale(1.18)' }, { transform: 'scale(1)' }], {
                duration: 380,
                easing: EASE_OUT,
                fill: 'none',
            });
        void hapticLight();
    }

    function selectTracksInLibrary(tracks) {
        if (state.query) {
            searchInput.value = '';
            state.query = '';
        }
        tracks.forEach((track) => state.selected.add(String(track.id)));
        state.selecting = true;
        if (state.view !== 'tracks') libraryTabs.select(libraryTabs.buttons[0]);
        else renderLibrary();
    }

    async function runOperation(tracks, operation, progressLabel, doneLabel) {
        const failures = [];
        const meta = dock.querySelector('[data-sel-meta]');
        state.selecting = true;
        setDockOpen(true);
        dock.classList.add('is-busy');
        for (let index = 0; index < tracks.length; index++) {
            meta.textContent = `${progressLabel} ${index + 1} of ${tracks.length}…`;
            try {
                await operation(tracks[index]);
                state.selected.delete(String(tracks[index].id));
            } catch (error) {
                console.error(`[Upload] ${progressLabel} failed for ${tracks[index].id}:`, error);
                failures.push(tracks[index]);
            }
        }
        dock.classList.remove('is-busy');
        gallery.querySelectorAll('.is-leaving').forEach((card) => card.classList.remove('is-leaving'));
        await refresh();
        window.dispatchEvent(new CustomEvent('library-changed'));
        if (failures.length) {
            showNotification(`${tracks.length - failures.length} done · ${failures.length} failed`, 'error');
            syncSelection();
        } else {
            showNotification(doneLabel(tracks.length));
            leaveSelection();
        }
    }

    let deleteArmed = null;
    dock.addEventListener('click', async (event) => {
        const button = event.target.closest('[data-sel]');
        if (!button || button.disabled) return;
        const action = button.dataset.sel;
        if (action !== 'delete' && deleteArmed) disarmDelete();
        if (action === 'close') return leaveSelection();
        if (action === 'all') {
            const ids = visibleTracks().map((track) => String(track.id));
            if (state.selected.size === ids.length) state.selected.clear();
            else ids.forEach((id) => state.selected.add(id));
            return syncSelection();
        }
        const tracks = selectedTracks();
        if (!tracks.length) return;
        if (action === 'play') return playTracks(tracks);
        if (action === 'queue') return queueTracks(tracks);
        if (action === 'download') return downloadSome(tracks);
        if (action === 'edit') return editTracks(tracks);
        if (action === 'delete') {
            if (!deleteArmed) {
                button.classList.add('is-armed');
                button.querySelector('span').textContent = `Delete ${tracks.length}?`;
                deleteArmed = setTimeout(disarmDelete, 3200);
                return;
            }
            disarmDelete();
            await deleteTracks(tracks);
        }
    });
    function disarmDelete() {
        clearTimeout(deleteArmed);
        deleteArmed = null;
        const button = dock.querySelector('[data-sel="delete"]');
        button.classList.remove('is-armed');
        button.querySelector('span').textContent = 'Delete';
    }

    selectToggle.addEventListener('click', () => (state.selecting ? leaveSelection() : enterSelection()));

    /* ------------------------------------------------------------ bulk editor */

    const bulkEditor = document.createElement('div');
    bulkEditor.className = 'us-modal';
    bulkEditor.hidden = true;
    bulkEditor.innerHTML = `<button class="us-modal-backdrop" type="button" data-close-bulk aria-label="Close"></button>
        <section class="us-modal-panel" role="dialog" aria-modal="true" aria-labelledby="upload-bulk-title">
            <button class="us-icon-button us-modal-close" type="button" data-close-bulk data-dismiss="modal" aria-label="Close">${I_X(18)}</button>
            <p class="us-eyebrow">Shared catalogue</p>
            <h3 id="upload-bulk-title">Edit tracks</h3>
            <p class="us-muted">Turn on only the fields you want to replace on every selected track.</p>
            <form id="upload-bulk-form" class="us-bulk-form">
                <label class="us-bulk-field"><input type="checkbox" class="us-switch" name="applyArtist" /><span>Artist</span><input type="text" name="artist" placeholder="Artist name" disabled /></label>
                <label class="us-bulk-field"><input type="checkbox" class="us-switch" name="applyAlbum" /><span>Album</span><input type="text" name="album" placeholder="Album title" disabled /></label>
                <label class="us-bulk-field"><input type="checkbox" class="us-switch" name="applyReleaseDate" /><span>Release date</span><input type="date" name="releaseDate" disabled /></label>
                <label class="us-bulk-field"><input type="checkbox" class="us-switch" name="applyExplicit" /><span>Explicit</span><select name="explicit" disabled><option value="true">Yes</option><option value="false">No</option></select></label>
                <label class="us-bulk-field is-wide"><input type="checkbox" class="us-switch" name="applyLyrics" /><span>Lyrics</span><textarea name="lyrics" rows="4" placeholder="Replaces the lyrics of every selected track" disabled></textarea></label>
                <label class="us-bulk-field is-wide"><input type="checkbox" class="us-switch" name="applyCover" /><span>Artwork</span><input type="file" name="cover" accept="${ARTWORK_ACCEPT}" disabled /></label>
                <div class="us-bulk-footer"><button type="button" class="us-ghost" data-close-bulk>Cancel</button><button class="us-primary" type="submit"><span>Apply to <span data-bulk-count>0</span> tracks</span></button></div>
            </form>
        </section>`;
    document.body.appendChild(bulkEditor);
    let bulkTargets = [];
    const bulkForm = bulkEditor.querySelector('form');

    function openBulkEditor(tracks) {
        bulkTargets = tracks;
        bulkForm.reset();
        bulkForm.querySelectorAll('.us-bulk-field').forEach((field) => {
            field.classList.remove('is-on');
            field
                .querySelectorAll('input:not(.us-switch), select, textarea')
                .forEach((control) => (control.disabled = true));
        });
        bulkEditor.querySelector('#upload-bulk-title').textContent = `Edit ${plural(tracks.length, 'track')}`;
        bulkEditor.querySelector('[data-bulk-count]').textContent = tracks.length;
        showModal(bulkEditor);
    }

    bulkForm.querySelectorAll('.us-bulk-field > .us-switch').forEach((toggle) => {
        toggle.addEventListener('change', () => {
            const field = toggle.parentElement;
            field.classList.toggle('is-on', toggle.checked);
            const control = field.querySelector('input:not(.us-switch), select, textarea');
            control.disabled = !toggle.checked;
            if (toggle.checked) control.focus();
        });
    });
    bulkEditor.addEventListener('click', (event) => {
        if (event.target.closest('[data-close-bulk]')) hideModal(bulkEditor);
    });
    bulkEditor.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') {
            event.stopPropagation();
            hideModal(bulkEditor);
        }
    });
    bulkForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        const form = new FormData(bulkForm);
        const text = (name) => (typeof form.get(name) === 'string' ? form.get(name) : '');
        const changes = {};
        if (form.has('applyArtist')) changes.artist = text('artist').trim() || 'Unknown Artist';
        if (form.has('applyAlbum')) changes.album = text('album').trim() || 'Unknown Album';
        if (form.has('applyReleaseDate')) changes.releaseDate = text('releaseDate');
        if (form.has('applyExplicit')) changes.explicit = form.get('explicit') === 'true';
        if (form.has('applyLyrics')) changes.lyrics = text('lyrics');
        const coverEntry = form.get('cover');
        const cover = form.has('applyCover') && coverEntry instanceof File && coverEntry.size ? coverEntry : null;
        if (!Object.keys(changes).length && !cover) {
            const first = bulkForm.querySelector('.us-bulk-field');
            animate(
                first,
                [
                    { transform: 'translateX(0)' },
                    { transform: 'translateX(-5px)' },
                    { transform: 'translateX(4px)' },
                    { transform: 'translateX(0)' },
                ],
                { duration: 320, fill: 'none' }
            );
            return showNotification('Turn on at least one field to change.', 'error');
        }
        hideModal(bulkEditor);
        await runOperation(
            bulkTargets,
            async (track) => {
                const updated = await updateSelfHostedTrack(track.id, patchTrackMetadata(track, changes), cover);
                await db.putUploadedTrack(updated);
            },
            'Editing',
            (count) => `${plural(count, 'track')} updated`
        );
    });

    /* ------------------------------------------------------------ gallery interactions */

    gallery.addEventListener('click', async (event) => {
        const empty = event.target.closest('[data-empty-action]');
        if (empty) {
            if (empty.dataset.emptyAction === 'files') input.click();
            else {
                searchInput.value = '';
                state.query = '';
                renderLibrary();
            }
            return;
        }
        const dayButton = event.target.closest('[data-day-action]');
        if (dayButton) {
            const day = dayButton.closest('.us-day');
            const ids = [...day.querySelectorAll('.us-track')].map((card) => card.dataset.trackId);
            if (dayButton.dataset.dayAction === 'play') return playTracks(ids.map(trackById).filter(Boolean));
            const all = ids.every((id) => state.selected.has(id));
            ids.forEach((id) => (all ? state.selected.delete(id) : state.selected.add(id)));
            state.selecting = true;
            return syncSelection();
        }
        const button = event.target.closest('[data-card-action]');
        const card = event.target.closest('.us-card');
        if (!button || !card) return;
        const action = button.dataset.cardAction;
        if (action === 'menu') return openCardMenu(card);

        if (card.dataset.trackId) {
            const id = card.dataset.trackId;
            if (
                action === 'select' ||
                (action === 'primary' && (state.selecting || event.ctrlKey || event.metaKey || event.shiftKey))
            )
                return toggleSelect(id, { range: event.shiftKey });
            const tracks = visibleTracks();
            const index = tracks.findIndex((track) => String(track.id) === id);
            pressCard(card);
            return playTracks(tracks, Math.max(0, index));
        }
        const albumOrArtist = card.dataset.albumId
            ? groupTracksByAlbum(visibleTracks()).find((item) => item.id === card.dataset.albumId)
            : groupTracksByArtist(visibleTracks()).find((item) => item.id === card.dataset.artistId);
        if (!albumOrArtist) return;
        if (action === 'play') {
            pressCard(card);
            return playTracks(albumOrArtist.tracks, 0, albumOrArtist.title || albumOrArtist.name);
        }
        navigate(card.dataset.albumId ? `/album/${albumOrArtist.id}` : `/artist/${albumOrArtist.id}`);
    });

    function pressCard(card) {
        animate(
            card.querySelector('.us-card-art'),
            [{ transform: 'scale(1)' }, { transform: 'scale(0.95)' }, { transform: 'scale(1)' }],
            { duration: 320, easing: EASE_OUT, fill: 'none' }
        );
    }

    gallery.addEventListener('contextmenu', (event) => {
        const card = event.target.closest('.us-card');
        if (!card) return;
        event.preventDefault();
        event.stopPropagation();
        openCardMenu(card, { x: event.clientX, y: event.clientY });
    });

    gallery.addEventListener('keydown', (event) => {
        const card = event.target.closest('.us-card');
        if (!card) return;
        if ((event.shiftKey && event.key === 'F10') || event.key === 'ContextMenu') {
            event.preventDefault();
            openCardMenu(card);
        } else if (event.key === ' ' && card.dataset.trackId && event.target.classList.contains('us-card-hit')) {
            event.preventDefault();
            toggleSelect(card.dataset.trackId);
        }
    });

    // Touch: long-press selects, like a photo library.
    let pressTimer = null;
    let pressOrigin = null;
    let swallowClick = false;
    gallery.addEventListener('pointerdown', (event) => {
        const card = event.target.closest('.us-track');
        if (!card || event.pointerType === 'mouse' || event.target.closest('.us-card-more')) return;
        pressOrigin = { x: event.clientX, y: event.clientY };
        card.classList.add('is-pressing');
        pressTimer = setTimeout(() => {
            pressTimer = null;
            swallowClick = true;
            card.classList.remove('is-pressing');
            toggleSelect(card.dataset.trackId);
        }, 450);
    });
    const cancelPress = (event) => {
        if (
            event?.type === 'pointermove' &&
            pressOrigin &&
            Math.hypot(event.clientX - pressOrigin.x, event.clientY - pressOrigin.y) < 8
        )
            return;
        clearTimeout(pressTimer);
        pressTimer = null;
        gallery.querySelectorAll('.is-pressing').forEach((card) => card.classList.remove('is-pressing'));
    };
    ['pointerup', 'pointercancel', 'pointermove'].forEach((name) => gallery.addEventListener(name, cancelPress));
    gallery.addEventListener(
        'click',
        (event) => {
            if (!swallowClick) return;
            swallowClick = false;
            event.preventDefault();
            event.stopImmediatePropagation();
        },
        true
    );

    /* ------------------------------------------------------------ search + keyboard */

    let searchTimer = null;
    searchInput.addEventListener('input', () => {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => {
            state.query = searchInput.value.trim();
            renderLibrary();
        }, 120);
    });
    searchInput.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && searchInput.value) {
            event.stopPropagation();
            searchInput.value = '';
            state.query = '';
            renderLibrary();
        }
    });

    // Capture phase: the app's global Escape shortcut would otherwise consume the key first.
    document.addEventListener(
        'keydown',
        (event) => {
            if (event.key !== 'Escape' || !isActive()) return;
            const otherDialog = [
                ...document.querySelectorAll('.modal.active, [role="dialog"][aria-modal="true"]'),
            ].some((dialog) => !bulkEditor.contains(dialog) && dialog.offsetParent !== null);
            if (menu.isOpen()) menu.close();
            else if (!bulkEditor.hidden) hideModal(bulkEditor);
            else if (state.selecting && !otherDialog) leaveSelection();
            else return;
            event.preventDefault();
            event.stopPropagation();
        },
        true
    );

    document.addEventListener('keydown', (event) => {
        if (!isActive() || event.defaultPrevented) return;
        const typing = event.target.closest?.('input, textarea, select, [contenteditable="true"]');
        if (typing) return;
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a' && state.selecting) {
            event.preventDefault();
            visibleTracks().forEach((track) => state.selected.add(String(track.id)));
            syncSelection();
        }
    });

    /* ------------------------------------------------------------ now playing */

    const markPlaying = (id) => {
        state.playingId = id ? String(id) : null;
        gallery.querySelectorAll('.us-track.is-playing').forEach((card) => card.classList.remove('is-playing'));
        if (state.playingId)
            gallery
                .querySelector(`.us-track[data-track-id="${CSS.escape(state.playingId)}"]`)
                ?.classList.add('is-playing');
    };
    window.addEventListener('player-track-changed', (event) => markPlaying(event.detail?.track?.id));
    const syncAudio = () =>
        studio.classList.toggle(
            'is-audio-playing',
            Boolean(Player.instance?.activeElement && !Player.instance.activeElement.paused)
        );
    document.addEventListener('play', syncAudio, true);
    document.addEventListener('pause', syncAudio, true);

    /* ------------------------------------------------------------ lifecycle */

    window.addEventListener('upload-page-shown', () => {
        studio.classList.remove('is-entering');
        void studio.offsetWidth;
        studio.classList.add('is-entering');
        importTabs.place(true);
        libraryTabs.place(true);
        void refresh();
    });
    window.addEventListener('upload-gallery-refresh', () => void refresh());
    window.addEventListener('track-metadata-updated', () => void refresh());
    window.addEventListener('popstate', () => {
        menu.close({ focus: false });
        if (state.selecting && !location.pathname.startsWith('/upload')) leaveSelection();
    });
    authManager.onAuthStateChanged(() => void refresh());

    spotifyImportManager.start();
    spotifyLikesImporter.init();
    const redirect = document.getElementById('spotify-redirect-uri');
    if (redirect) redirect.textContent = `${window.location.origin}/upload`;
    if (new URLSearchParams(location.search).has('code')) showImportTab('likes');

    updateLinkState();
    renderLibrary();
    await refresh();
}
