// The "AI lyrics" part of the Upload page: ask for lyrics, follow the jobs, review, apply.
import I_X from '!lucide/x.svg?svg&icon';
import { pb } from './accounts/config.js';
import { authManager } from './accounts/auth.js';
import { db } from './db.js';
import { showNotification } from './downloads.js';
import {
    ACTIVE_JOB_STATES,
    LYRICS_AI_LANGUAGES,
    describeLyrics,
    editableLyrics,
    jobStatusText,
    lyricsAiRequest,
} from './lyrics-ai.js';
import { listSelfHostedTracks, mapPocketBaseTrack } from './selfhost-server-api.js';
import { escapeHtml } from './utils.js';

const POLL_MS = 2500;
const MAX_RESULTS = 60;

export function createLyricsAiPanel(section) {
    const state = { jobs: [], tracks: [], track: null, status: null, timer: null, review: null };
    const list = section.querySelector('[data-ai-jobs]');
    const hint = section.querySelector('[data-ai-hint]');
    const openButton = section.querySelector('[data-ai-open]');
    const isVisible = () => document.getElementById('page-upload')?.classList.contains('active');

    const compose = modal(
        'lyrics-ai-compose',
        `<h3 id="lyrics-ai-compose-title">Create synced lyrics</h3>
        <p>The AI listens to the vocals and times every syllable. Add the lyrics if you have them: the result is much more accurate.</p>
        <form>
            <label class="lyrics-ai-field"><span>Track</span><input type="search" name="search" placeholder="Search by title or artist" autocomplete="off" /></label>
            <div class="lyrics-ai-tracks" role="listbox" aria-label="Matching tracks"></div>
            <label class="lyrics-ai-field"><span>Lyrics <small>optional</small></span><textarea name="lyrics" rows="9" spellcheck="false" placeholder="One sung line per row, background vocals (in parentheses).&#10;LRC timestamps are used too."></textarea></label>
            <div class="lyrics-ai-row">
                <label class="lyrics-ai-file">Import a file<input type="file" name="file" accept=".txt,.lrc,.irc,.ttml,text/plain" /></label>
                <label class="lyrics-ai-language"><span>Language</span><select name="language">${LYRICS_AI_LANGUAGES.map(([value, label]) => `<option value="${value}">${label}</option>`).join('')}</select></label>
            </div>
            <div class="lyrics-ai-footer"><p role="status" aria-live="polite"></p><button class="btn-primary" type="submit" disabled>Create lyrics</button></div>
        </form>`
    );
    const review = modal(
        'lyrics-ai-review',
        `<h3 id="lyrics-ai-review-title"></h3>
        <p data-review-summary></p>
        <div class="lyrics-ai-preview" tabindex="0" aria-label="Generated lyrics"></div>
        <div class="lyrics-ai-footer"><p role="status" aria-live="polite"></p>
            <button class="btn-secondary" type="button" data-review-download>Download TTML</button>
            <button class="btn-primary" type="button" data-review-apply>Add to the track</button>
        </div>`
    );

    const form = compose.element.querySelector('form');
    const results = compose.element.querySelector('.lyrics-ai-tracks');
    const submit = form.querySelector('[type="submit"]');
    const composeStatus = compose.element.querySelector('[role="status"]');

    function renderTracks() {
        const query = form.elements.search.value.trim().toLocaleLowerCase();
        const matches = state.tracks.filter((track) =>
            `${track.title} ${track.artist?.name}`.toLocaleLowerCase().includes(query)
        );
        results.innerHTML = matches.length
            ? matches
                  .slice(0, MAX_RESULTS)
                  .map((track) => {
                      const selected = state.track?.id === track.id;
                      return `<button type="button" role="option" aria-selected="${selected}" class="lyrics-ai-track" data-track="${escapeHtml(track.id)}">
                          <img src="${escapeHtml(track.album?.cover || track.serverCoverUrl || '/assets/appicon.png')}" alt="" loading="lazy" />
                          <span><strong>${escapeHtml(track.title)}</strong><small>${escapeHtml(track.artist?.name || '')}</small></span>
                          <em>${describeLyrics(track).label}</em>
                      </button>`;
                  })
                  .join('')
            : `<p class="lyrics-ai-none">${state.tracks.length ? 'No track matches this search.' : 'Upload a track first.'}</p>`;
    }

    function selectTrack(id) {
        const track = state.tracks.find((item) => String(item.id) === String(id));
        if (!track) return;
        state.track = track;
        form.elements.lyrics.value = editableLyrics(track.lyrics, track.duration);
        submit.disabled = false;
        composeStatus.textContent =
            describeLyrics(track).kind === 'word'
                ? 'This track already has word-synced lyrics. Adding a new result will replace them.'
                : '';
        results.querySelectorAll('[data-track]').forEach((button) => {
            button.setAttribute('aria-selected', String(button.dataset.track === String(id)));
        });
    }

    async function openCompose() {
        state.track = null;
        form.reset();
        submit.disabled = true;
        composeStatus.textContent = '';
        results.innerHTML = '<p class="lyrics-ai-none">Loading tracks…</p>';
        compose.open(form.elements.search);
        try {
            state.tracks = (await listSelfHostedTracks()).sort((a, b) => b.uploadedAt - a.uploadedAt);
            renderTracks();
        } catch (error) {
            results.innerHTML = `<p class="lyrics-ai-none">${escapeHtml(error.message)}</p>`;
        }
    }

    form.elements.search.addEventListener('input', renderTracks);
    results.addEventListener('click', (event) => {
        const button = event.target.closest('[data-track]');
        if (button) selectTrack(button.dataset.track);
    });
    form.elements.file.addEventListener('change', async () => {
        const file = form.elements.file.files?.[0];
        if (!file) return;
        if (file.size > 200_000) composeStatus.textContent = 'This lyrics file is too large.';
        else form.elements.lyrics.value = editableLyrics(await file.text(), state.track?.duration);
        form.elements.file.value = '';
    });
    form.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (!state.track) return;
        submit.disabled = true;
        composeStatus.textContent = 'Sending the track to the AI…';
        try {
            await lyricsAiRequest('/jobs', {
                method: 'POST',
                body: JSON.stringify({
                    trackId: String(state.track.id),
                    lyrics: form.elements.lyrics.value,
                    language: form.elements.language.value || null,
                }),
            });
            compose.close();
            await refresh();
        } catch (error) {
            composeStatus.textContent = error.message;
            submit.disabled = false;
        }
    });

    function renderJobs() {
        section.querySelector('[data-ai-empty]').hidden = state.jobs.length > 0;
        const focused = document.activeElement?.closest?.('[data-job]');
        const focus = focused && [focused.dataset.job, document.activeElement.dataset.jobAction];
        list.innerHTML = state.jobs
            .map((job) => {
                const active = ACTIVE_JOB_STATES.has(job.status);
                const action = (name, label, kind = 'btn-secondary') =>
                    `<button type="button" class="${kind}" data-job-action="${name}">${label}</button>`;
                return `<li class="lyrics-ai-job" data-job="${job.id}" data-state="${job.status}">
                    <div class="lyrics-ai-job-copy">
                        <strong>${escapeHtml(job.title)}</strong>
                        <small>${escapeHtml(job.artist)} · ${job.hasLyrics ? 'from your lyrics' : 'from audio only'}</small>
                        <span class="lyrics-ai-job-status">${escapeHtml(jobStatusText(job))}</span>
                        ${active ? `<progress max="1" value="${Number(job.progress) || 0}" aria-label="Progress"></progress>` : ''}
                    </div>
                    <div class="lyrics-ai-job-actions">
                        ${job.status === 'done' ? action('review', 'Review', job.applied ? 'btn-secondary' : 'btn-primary') : ''}
                        ${active ? action('cancel', 'Cancel') : `<button type="button" class="icon-btn" data-job-action="delete" aria-label="Remove from this list" title="Remove from this list">${I_X(18)}</button>`}
                    </div>
                </li>`;
            })
            .join('');
        if (focus) list.querySelector(`[data-job="${focus[0]}"] [data-job-action="${focus[1]}"]`)?.focus();
    }

    async function openReview(id) {
        const job = await lyricsAiRequest(`/jobs/${id}`);
        state.review = job;
        const report = job.report;
        const element = review.element;
        element.querySelector('h3').textContent = job.title;
        const source = {
            transcribed: 'Written from the audio, so check the words.',
            line: 'Timed from your line-synced lyrics.',
            plain: 'Timed from your lyrics.',
        };
        element.querySelector('[data-review-summary]').textContent =
            `${source[report.source] || ''} ${report.words} words, ${report.syllable_words} split into syllables. ` +
            (report.anchored_lines !== undefined && report.anchored_lines < report.lines / 3
                ? 'Few lines could be located by ear, so check the timing carefully. '
                : '') +
            (report.low_confidence
                ? `Words with uncertain timing: ${report.low_confidence} (underlined).`
                : 'No uncertain timing was found.');
        element.querySelector('.lyrics-ai-preview').innerHTML = job.preview
            .map((line) => {
                const seconds = Math.floor(line.begin);
                const words = line.words
                    .map((word) => {
                        const text = escapeHtml(word.text.trimEnd());
                        const space = /\s$/.test(word.text) ? ' ' : '';
                        return `${word.doubtful ? `<mark title="Uncertain timing">${text}</mark>` : text}${space}`;
                    })
                    .join('');
                const background = line.background ? ` <small>(${escapeHtml(line.background)})</small>` : '';
                return `<p><time>${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}</time><span>${words}${background}</span></p>`;
            })
            .join('');
        element.querySelector('[role="status"]').textContent = '';
        element.querySelector('[data-review-apply]').disabled = false;
        review.open(element.querySelector('[data-review-apply]'));
    }

    review.element.querySelector('[data-review-download]').addEventListener('click', () => {
        const link = document.createElement('a');
        link.href = URL.createObjectURL(new Blob([state.review.ttml], { type: 'application/ttml+xml' }));
        link.download = `${state.review.title.replace(/[\\/:*?"<>|]+/g, '_') || 'lyrics'}.ttml`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    });
    review.element.querySelector('[data-review-apply]').addEventListener('click', async (event) => {
        const button = event.currentTarget;
        const job = state.review;
        button.disabled = true;
        try {
            const record = await pb
                .collection('music_tracks')
                .update(job.trackId, { lyrics: job.ttml, use_spicy_lyrics: false });
            const track = mapPocketBaseTrack(record, pb);
            await db.putUploadedTrack(track);
            window.dispatchEvent(new CustomEvent('track-metadata-updated', { detail: { trackId: track.id, track } }));
            await lyricsAiRequest(`/jobs/${job.id}/applied`, { method: 'POST' }).catch(() => {});
            review.close();
            showNotification(`Synced lyrics added to ${track.title}.`);
            await refresh();
        } catch (error) {
            review.element.querySelector('[role="status"]').textContent =
                error.status === 403 || error.status === 404
                    ? 'You are not allowed to edit this track.'
                    : error.message;
            button.disabled = false;
        }
    });

    list.addEventListener('click', async (event) => {
        const button = event.target.closest('[data-job-action]');
        if (!button) return;
        const id = button.closest('[data-job]').dataset.job;
        const action = button.dataset.jobAction;
        button.disabled = true;
        try {
            if (action === 'review') await openReview(id);
            else if (action === 'cancel') await lyricsAiRequest(`/jobs/${id}/cancel`, { method: 'POST' });
            else await lyricsAiRequest(`/jobs/${id}`, { method: 'DELETE' });
            if (action !== 'review') await refresh();
        } catch (error) {
            showNotification(error.message);
        } finally {
            button.disabled = false;
        }
    });

    async function refresh() {
        clearTimeout(state.timer);
        // The panel stays out of the way for guests and on servers without the service.
        if (!authManager.user) {
            section.hidden = true;
            return;
        }
        try {
            state.status = await lyricsAiRequest('/status');
            state.jobs = (await lyricsAiRequest('/jobs')).items;
        } catch (error) {
            section.hidden = Boolean(error.unavailable || error.status === 403) && !state.jobs.length;
            hint.textContent = error.message;
            if (state.jobs.some((job) => ACTIVE_JOB_STATES.has(job.status))) schedule();
            return;
        }
        section.hidden = false;
        const ready = state.status.model.state === 'installed';
        openButton.disabled = !ready || !state.status.canGenerate;
        hint.textContent = !state.status.canGenerate
            ? 'Catalogue editing is disabled by the instance administrator.'
            : ready
              ? 'Syllable-synced lyrics, created on this server.'
              : authManager.user.role === 'admin'
                ? 'Download the model in Admin to turn this on.'
                : 'An administrator has not downloaded the AI model yet.';
        renderJobs();
        if (state.jobs.some((job) => ACTIVE_JOB_STATES.has(job.status))) schedule();
    }

    function schedule() {
        clearTimeout(state.timer);
        state.timer = setTimeout(() => {
            if (isVisible()) void refresh();
        }, POLL_MS);
    }

    openButton.addEventListener('click', () => void openCompose());
    return { refresh };
}

function modal(id, content) {
    const element = document.createElement('div');
    element.className = 'us-modal lyrics-ai-modal';
    element.hidden = true;
    element.innerHTML = `<button class="us-modal-backdrop" type="button" data-ai-close aria-label="Close"></button>
        <section class="us-modal-panel lyrics-ai-panel" role="dialog" aria-modal="true" aria-labelledby="${id}-title">
            <button class="us-icon-button us-modal-close" type="button" data-ai-close data-dismiss="modal" aria-label="Close">${I_X(20)}</button>
            ${content}
        </section>`;
    document.body.appendChild(element);
    let returnFocus = null;
    const close = () => {
        element.hidden = true;
        returnFocus?.focus?.();
    };
    element.querySelectorAll('[data-ai-close]').forEach((button) => button.addEventListener('click', close));
    element.addEventListener('keydown', (event) => {
        // Typing here must not trigger the player's keyboard shortcuts.
        event.stopPropagation();
        if (event.key === 'Escape') return close();
        if (event.key !== 'Tab') return;
        const items = [
            ...element.querySelectorAll('section :is(button, input, select, textarea, [tabindex="0"])'),
        ].filter((item) => !item.disabled);
        const edge = event.shiftKey ? items[0] : items.at(-1);
        if (document.activeElement === edge) {
            event.preventDefault();
            (event.shiftKey ? items.at(-1) : items[0]).focus();
        }
    });
    window.addEventListener('popstate', () => (element.hidden = true));
    return {
        element,
        close,
        open(target) {
            returnFocus = document.activeElement;
            element.hidden = false;
            target?.focus();
        },
    };
}
