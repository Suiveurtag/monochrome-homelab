// Admin page: download or remove the AI lyrics model.
import { lyricsAiRequest } from './lyrics-ai.js';
import { formatBytes } from './storage-units.js';

const POLL_MS = 2000;
let timer = null;
let bound = false;

const element = (id) => document.getElementById(`admin-lyrics-ai${id ? `-${id}` : ''}`);

function show(message, kind) {
    element('status').dataset.state = kind;
    element('status-text').textContent = message;
}

function render(status) {
    const { model } = status;
    const size = formatBytes(model.totalBytes);
    const messages = {
        missing: ['The model is not downloaded. Nothing is fetched until you ask.', 'empty'],
        downloading: [
            `${model.step}… ${Math.round((model.progress || 0) * 100)}% (${formatBytes(model.bytes)} of about ${size})`,
            'loading',
        ],
        installed: [`Model installed (${formatBytes(model.bytes)}). Members can create lyrics from Upload.`, 'success'],
        error: [`Download failed: ${model.error}`, 'error'],
    };
    show(...messages[model.state]);
    const progress = element('progress');
    progress.hidden = model.state !== 'downloading';
    progress.value = model.progress || 0;
    const download = element('download');
    download.hidden = !['missing', 'error'].includes(model.state);
    download.querySelector('span').textContent =
        model.state === 'error' ? 'Retry download' : `Download model (about ${size})`;
    element('cancel').hidden = model.state !== 'downloading';
    const remove = element('remove');
    remove.hidden = model.state !== 'installed';
    remove.disabled = status.activeJobs > 0;
    element('device').textContent = status.device
        ? `Runs on ${status.device}.`
        : 'No NVIDIA GPU is available to the service: generation runs on the CPU and takes much longer.';
}

async function refresh() {
    clearTimeout(timer);
    try {
        const status = await lyricsAiRequest('/status');
        render(status);
        if (status.model.state === 'downloading' || status.activeJobs > 0) schedule();
    } catch (error) {
        show(error.message, 'error');
        for (const id of ['download', 'cancel', 'remove', 'progress']) element(id).hidden = true;
        element('device').textContent = '';
    }
}

function schedule() {
    timer = setTimeout(() => {
        if (document.getElementById('page-admin')?.classList.contains('active')) void refresh();
    }, POLL_MS);
}

async function act(button, path, method) {
    button.disabled = true;
    try {
        await lyricsAiRequest(path, { method });
        await refresh();
    } catch (error) {
        show(error.message, 'error');
    } finally {
        button.disabled = false;
    }
}

export function initLyricsAiAdmin() {
    if (!element()) return;
    if (!bound) {
        bound = true;
        element('download').addEventListener(
            'click',
            (event) => void act(event.currentTarget, '/model/download', 'POST')
        );
        element('cancel').addEventListener('click', (event) => void act(event.currentTarget, '/model/cancel', 'POST'));
        element('remove').addEventListener('click', (event) => {
            if (
                confirm(
                    'Delete the downloaded AI model? It has to be downloaded again before new lyrics can be created.'
                )
            )
                void act(event.currentTarget, '/model', 'DELETE');
        });
    }
    show('Checking the service…', 'loading');
    void refresh();
}
