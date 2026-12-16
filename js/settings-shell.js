// Settings page shell: section navigation, panel motion, search and the richer
// controls (segmented pickers, quality cards, filled sliders) layered on top of
// the native inputs. The native inputs stay the source of truth: every enhanced
// control writes to its <select>/<input> and dispatches `change`, so the
// existing handlers in settings.js keep working untouched.

import { settingsUiState } from './storage.js';
import '../settings.css';

const EASE_OUT = 'cubic-bezier(0.22, 1, 0.36, 1)';
const SPRING = 'cubic-bezier(0.34, 1.56, 0.64, 1)';
const TAB_ALIASES = { canvas: 'now-playing', 'spicy-lyrics': 'lyrics' };

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function animate(element, keyframes, options) {
    if (!element?.animate || reducedMotion()) return null;
    return element.animate(keyframes, { fill: 'none', ...options });
}

const page = () => document.getElementById('page-settings');
const tabButtons = () => [...document.querySelectorAll('#page-settings .settings-tab')];

/* ------------------------------------------------------------------ navigation */

function resolveTab(name) {
    const resolved = TAB_ALIASES[name] || name;
    if (document.getElementById(`settings-tab-${resolved}`)) return resolved;
    return tabButtons()[0]?.dataset.tab || 'appearance';
}

function placePill({ instant = false } = {}) {
    const tabs = document.querySelector('#page-settings .settings-tabs');
    const pill = tabs?.querySelector('.settings-nav-pill');
    const active = tabs?.querySelector('.settings-tab.active');
    if (!pill || !active || !active.offsetWidth) return;
    if (instant) pill.style.transition = 'none';
    pill.style.setProperty('--pill-x', `${active.offsetLeft}px`);
    pill.style.setProperty('--pill-y', `${active.offsetTop}px`);
    pill.style.setProperty('--pill-w', `${active.offsetWidth}px`);
    pill.style.setProperty('--pill-h', `${active.offsetHeight}px`);
    tabs.dataset.ready = 'true';
    if (instant) {
        void pill.offsetWidth;
        pill.style.transition = '';
    }
}

function isHorizontalNav() {
    const tabs = document.querySelector('#page-settings .settings-tabs');
    return tabs ? getComputedStyle(tabs).flexDirection.startsWith('row') : false;
}

function revealActiveTab(button, smooth) {
    const tabs = button.closest('.settings-tabs');
    if (!tabs || !isHorizontalNav()) return;
    const left = button.offsetLeft - (tabs.clientWidth - button.offsetWidth) / 2;
    tabs.scrollTo({ left: Math.max(0, left), behavior: smooth && !reducedMotion() ? 'smooth' : 'auto' });
}

function playPanelEntrance(panel, direction) {
    const offset = 18 * (direction || 1);
    const head = panel.querySelector('.settings-panel-head');
    animate(
        head,
        [
            { opacity: 0, transform: `translateY(${offset * 0.6}px)`, filter: 'blur(6px)' },
            { opacity: 1, transform: 'none', filter: 'blur(0)' },
        ],
        { duration: 460, easing: EASE_OUT }
    );
    const groups = [...panel.querySelectorAll(':scope > .settings-list > .settings-group, :scope > .about-content')];
    groups.slice(0, 7).forEach((group, index) => {
        animate(
            group,
            [
                { opacity: 0, transform: `translateY(${offset}px) scale(0.985)` },
                { opacity: 1, transform: 'none' },
            ],
            { duration: 520, delay: 50 + index * 45, easing: EASE_OUT, fill: 'backwards' }
        );
    });
}

function bounceIcon(button) {
    animate(
        button.querySelector('.settings-tab-icon'),
        [
            { transform: 'scale(0.72) rotate(-10deg)' },
            { transform: 'scale(1.14) rotate(4deg)', offset: 0.55 },
            { transform: 'none' },
        ],
        { duration: 520, easing: EASE_OUT }
    );
}

function keepPanelInView() {
    const layout = document.querySelector('#page-settings .settings-layout');
    if (!layout) return;
    const top = layout.getBoundingClientRect().top;
    if (top < 0) layout.scrollIntoView({ block: 'start', behavior: reducedMotion() ? 'auto' : 'smooth' });
}

export function activateSettingsTab(name, { animate: withMotion = true, save = true } = {}) {
    const root = page();
    if (!root) return;
    const target = resolveTab(name);
    const buttons = tabButtons();
    const panels = [...root.querySelectorAll('.settings-tab-content')];
    const previous = buttons.findIndex((button) => button.classList.contains('active'));
    const nextIndex = buttons.findIndex((button) => button.dataset.tab === target);
    const wasShowing = root.querySelector('.settings-tab-content.active')?.id === `settings-tab-${target}`;

    if (root.classList.contains('is-searching')) clearSearch({ restore: false });

    buttons.forEach((button) => {
        const active = button.dataset.tab === target;
        button.classList.toggle('active', active);
        button.setAttribute('aria-selected', String(active));
        button.tabIndex = active ? 0 : -1;
    });
    panels.forEach((panel) => panel.classList.toggle('active', panel.id === `settings-tab-${target}`));

    const panel = document.getElementById(`settings-tab-${target}`);
    const button = buttons[nextIndex];
    placePill();
    if (panel) {
        syncEnhancedControls(panel);
        updatePanelCount(panel);
    }
    if (button) revealActiveTab(button, withMotion);

    if (withMotion && panel && !wasShowing) {
        const direction = previous < 0 ? 1 : Math.sign(nextIndex - previous) || 1;
        playPanelEntrance(panel, direction);
        if (button && previous >= 0) bounceIcon(button);
        const pill = root.querySelector('.settings-nav-pill');
        const vertical = !isHorizontalNav();
        animate(
            pill,
            [{ scale: '1 1' }, { scale: vertical ? '0.97 1.08' : '1.05 0.9', offset: 0.4 }, { scale: '1 1' }],
            { duration: 420, easing: EASE_OUT }
        );
        if (previous >= 0) keepPanelInView();
    }

    if (save) settingsUiState.setActiveTab(target);
}

export function restoreSettingsTab({ animate: withMotion = false } = {}) {
    activateSettingsTab(settingsUiState.getActiveTab(), { animate: withMotion, save: false });
}

function setupNavigation() {
    const tabs = document.querySelector('#page-settings .settings-tabs');
    if (!tabs || tabs.dataset.bound) return;
    tabs.dataset.bound = 'true';

    tabs.addEventListener('click', (event) => {
        const button = event.target.closest('.settings-tab');
        if (button) activateSettingsTab(button.dataset.tab);
    });

    // Left/Right is handled app-wide by keyboard-navigation.js; a vertical
    // rail also needs Up/Down.
    tabs.addEventListener('keydown', (event) => {
        if (!['ArrowUp', 'ArrowDown'].includes(event.key) || isHorizontalNav()) return;
        const buttons = tabButtons();
        const index = buttons.indexOf(document.activeElement);
        if (index < 0) return;
        event.preventDefault();
        const next = buttons[(index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length];
        next.focus();
        next.click();
    });

    const observer = new ResizeObserver(() => placePill({ instant: true }));
    observer.observe(tabs);

    // Horizontal rail: fade the edges only where there is more to scroll.
    const updateEdges = () => {
        const max = tabs.scrollWidth - tabs.clientWidth;
        tabs.classList.toggle('has-before', tabs.scrollLeft > 4);
        tabs.classList.toggle('has-after', tabs.scrollLeft < max - 4);
    };
    tabs.addEventListener('scroll', updateEdges, { passive: true });
    new ResizeObserver(updateEdges).observe(tabs);
}

/* ------------------------------------------------------------------ search */

let highlightRanges = [];

function normalise(value) {
    return value.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
}

function textOf(element) {
    return element ? normalise(element.textContent || '') : '';
}

function collectHighlights(element, tokens) {
    if (!element || typeof Highlight === 'undefined') return;
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node) {
        const value = normalise(node.nodeValue);
        for (const token of tokens) {
            let from = value.indexOf(token);
            while (from !== -1) {
                const range = new Range();
                range.setStart(node, from);
                range.setEnd(node, from + token.length);
                highlightRanges.push(range);
                from = value.indexOf(token, from + token.length);
            }
        }
        node = walker.nextNode();
    }
}

function applyHighlights() {
    if (typeof CSS === 'undefined' || !CSS.highlights || typeof Highlight === 'undefined') return;
    if (highlightRanges.length) CSS.highlights.set('settings-search', new Highlight(...highlightRanges));
    else CSS.highlights.delete('settings-search');
}

function setHidden(element, hidden) {
    element.classList.toggle('is-search-hidden', hidden);
}

// Rows already hidden by their own feature logic (inline display:none) do not
// count as results.
const isFeatureHidden = (element) => element.style.display === 'none' || element.hidden;

function itemMatches(item, tokens) {
    const haystack = `${textOf(item.querySelector('.label'))} ${textOf(item.querySelector('.description'))}`;
    return tokens.every((token) => haystack.includes(token));
}

function filterGroup(group, tokens) {
    const head = group.querySelector('.settings-group-head');
    const groupHit = tokens.every((token) => textOf(head).includes(token));
    const body = group.querySelector('.settings-group-body');
    let count = 0;

    for (const child of body?.children ?? []) {
        if (child.classList.contains('setting-item')) {
            const hit = groupHit || itemMatches(child, tokens);
            setHidden(child, !hit);
            if (hit && !isFeatureHidden(child)) {
                count += 1;
                if (!groupHit) {
                    collectHighlights(child.querySelector('.label'), tokens);
                    collectHighlights(child.querySelector('.description'), tokens);
                }
            }
            continue;
        }
        const nested = [...child.querySelectorAll('.setting-item')];
        if (!nested.length) {
            setHidden(child, !groupHit);
            continue;
        }
        let nestedHits = 0;
        for (const item of nested) {
            const hit = groupHit || itemMatches(item, tokens);
            setHidden(item, !hit);
            if (hit && !isFeatureHidden(item)) {
                nestedHits += 1;
                if (!groupHit) {
                    collectHighlights(item.querySelector('.label'), tokens);
                    collectHighlights(item.querySelector('.description'), tokens);
                }
            }
        }
        setHidden(child, nestedHits === 0 && !groupHit);
        count += nestedHits;
    }

    if (groupHit) {
        collectHighlights(head.querySelector('.settings-group-title'), tokens);
        count = Math.max(count, 1);
    }
    setHidden(group, count === 0);
    return count;
}

function clearSearch({ restore = true } = {}) {
    const root = page();
    if (!root) return;
    const input = document.getElementById('settings-search-input');
    if (input && input.value) input.value = '';
    root.classList.remove('is-searching');
    root.querySelectorAll('.is-search-hidden').forEach((element) => element.classList.remove('is-search-hidden'));
    tabButtons().forEach((button) => {
        delete button.dataset.count;
        button.classList.remove('has-results', 'no-results');
    });
    document.getElementById('settings-search-summary')?.setAttribute('hidden', '');
    document.getElementById('settings-search-empty')?.setAttribute('hidden', '');
    root.querySelector('.settings-search-clear')?.setAttribute('hidden', '');
    highlightRanges = [];
    applyHighlights();
    if (restore) restoreSettingsTab({ animate: true });
}

function runSearch(rawQuery) {
    const root = page();
    if (!root) return;
    const tokens = normalise(rawQuery).trim().split(/\s+/).filter(Boolean);
    if (!tokens.length) {
        clearSearch();
        return;
    }

    const entering = !root.classList.contains('is-searching');
    root.classList.add('is-searching');
    root.querySelector('.settings-search-clear')?.removeAttribute('hidden');
    highlightRanges = [];

    let total = 0;
    let sections = 0;
    for (const panel of root.querySelectorAll('.settings-tab-content')) {
        const tab = panel.id.replace('settings-tab-', '');
        const button = root.querySelector(`.settings-tab[data-tab="${tab}"]`);
        let count = 0;
        for (const group of panel.querySelectorAll(':scope > .settings-list > .settings-group')) {
            count += filterGroup(group, tokens);
        }
        if (!panel.querySelector('.settings-list')) {
            count = tokens.every((token) => textOf(panel).includes(token)) ? 1 : 0;
        }
        setHidden(panel, count === 0);
        panel.classList.toggle('active', count > 0);
        if (count) {
            total += count;
            sections += 1;
        }
        if (button) {
            button.dataset.count = String(count);
            button.classList.toggle('has-results', count > 0);
            button.classList.toggle('no-results', count === 0);
            button.classList.remove('active');
            button.setAttribute('aria-selected', 'false');
        }
    }
    root.querySelector('.settings-tabs')?.removeAttribute('data-ready');

    const summary = document.getElementById('settings-search-summary');
    const count = document.getElementById('settings-search-count');
    const empty = document.getElementById('settings-search-empty');
    if (count) {
        count.textContent = `${total} ${total === 1 ? 'setting' : 'settings'} in ${sections} ${
            sections === 1 ? 'section' : 'sections'
        }`;
    }
    summary?.toggleAttribute('hidden', total === 0);
    if (empty) {
        const wasHidden = empty.hidden;
        empty.hidden = total !== 0;
        if (wasHidden && !empty.hidden) {
            animate(
                empty,
                [
                    { opacity: 0, transform: 'translateY(10px) scale(0.96)' },
                    { opacity: 1, transform: 'none' },
                ],
                { duration: 420, easing: EASE_OUT }
            );
        }
    }
    applyHighlights();

    if (entering) {
        root.querySelectorAll('.settings-tab-content.active').forEach((panel, index) =>
            animate(
                panel,
                [
                    { opacity: 0, transform: 'translateY(8px)' },
                    { opacity: 1, transform: 'none' },
                ],
                { duration: 360, delay: index * 30, easing: EASE_OUT, fill: 'backwards' }
            )
        );
    }
    syncEnhancedControls(root);
}

function setupSearch() {
    const input = document.getElementById('settings-search-input');
    if (!input || input.dataset.bound) return;
    input.dataset.bound = 'true';
    const clear = page()?.querySelector('.settings-search-clear');
    let frame = 0;

    input.addEventListener('input', () => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => runSearch(input.value));
    });
    input.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && input.value) {
            event.preventDefault();
            event.stopPropagation();
            clearSearch();
        }
    });
    clear?.addEventListener('click', () => {
        clearSearch();
        input.focus();
    });

    document.addEventListener('keydown', (event) => {
        if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return;
        if (!page()?.classList.contains('active')) return;
        const typing = event.target.closest?.('input, textarea, select, [contenteditable="true"]');
        if (typing) return;
        event.preventDefault();
        input.focus();
        input.select();
    });
}

/* ------------------------------------------------------------------ enhanced controls */

const syncers = new Set();

export function syncEnhancedControls(scope = document) {
    for (const sync of syncers) {
        if (scope.contains(sync.element)) sync();
    }
}

function registerSync(element, fn) {
    fn.element = element;
    syncers.add(fn);
    fn();
}

// Short labels keep segmented controls on one line; the full option text stays
// on the native <select> and as the button's accessible name.
/** @type {Array<[string, Record<string, string>?]>} */
const SEGMENTED = [
    ['#now-playing-mode', { album: 'Go to album', cover: 'Fullscreen' }],
    ['#replay-gain-mode'],
    ['#stats-design-select'],
    ['#canvas-background-source-select'],
    ['#visualizer-mode-select', { solid: 'Solid', blended: 'On cover art' }],
    ['#binaural-crossfeed-level'],
    ['#font-type-select', { google: 'Google', upload: 'Upload' }],
    ['#canvas-pause-behavior-select', { pause: 'Pause', cover: 'Show cover', play: 'Keep playing' }],
    ['#spicy-offset-scope'],
    ['[data-spicy-setting="style"]'],
    ['[data-spicy-setting="font"]', { spicy: 'Spicy', system: 'System' }],
    ['[data-spicy-setting="romanization"]', { underLine: 'Under line', replace: 'Replace' }],
    ['[data-spicy-setting="joinWords"]', { all: 'All', steady: 'Steady', held: 'Held' }],
    ['[data-spicy-setting="credits"]', { source: 'Provider', full: '+ Writers' }],
    ['[data-spicy-setting="staticScroll"]', { advanced: 'Advanced' }],
    ['[data-spicy-setting="releaseYear"]', { before: 'Before', after: 'After' }],
    ['[data-spicy-setting="canvasPreference"]', { motion: 'Animated cover', canvas: 'Canvas' }],
];

const CHIPS = ['#like-burst-effect-select', '#bulk-download-method', '#fullscreen-cover-click-action'];

function buildChoiceGroup(select, { labels = {}, variant }) {
    const group = document.createElement('div');
    group.className = `settings-choice settings-choice--${variant}`;
    group.setAttribute('role', 'radiogroup');
    const label = select.closest('.setting-item')?.querySelector('.label')?.textContent?.trim();
    if (label) group.setAttribute('aria-label', label);

    const indicator = document.createElement('span');
    indicator.className = 'settings-choice-indicator';
    indicator.setAttribute('aria-hidden', 'true');
    if (variant === 'segmented') group.append(indicator);

    const buttons = [...select.options].map((option) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.setAttribute('role', 'radio');
        button.dataset.value = option.value;
        button.textContent = labels[option.value] || option.textContent.trim();
        if (labels[option.value]) button.setAttribute('aria-label', option.textContent.trim());
        group.append(button);
        return button;
    });

    let lastValue = null;
    const sync = () => {
        const value = select.value;
        group.classList.toggle('is-disabled', select.disabled);
        buttons.forEach((button) => {
            const on = button.dataset.value === value;
            button.setAttribute('aria-checked', String(on));
            button.tabIndex = on ? 0 : -1;
            button.disabled = select.disabled;
        });
        const active = buttons.find((button) => button.dataset.value === value);
        if (variant === 'segmented' && active && active.offsetWidth) {
            const instant = lastValue === null || !group.dataset.ready;
            if (instant) indicator.style.transition = 'none';
            indicator.style.setProperty('--x', `${active.offsetLeft}px`);
            indicator.style.setProperty('--w', `${active.offsetWidth}px`);
            group.dataset.ready = 'true';
            if (instant) {
                void indicator.offsetWidth;
                indicator.style.transition = '';
            }
        }
        lastValue = value;
    };

    const choose = (button, focus = false) => {
        if (!button || button.disabled || button.dataset.value === select.value) return;
        select.value = button.dataset.value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
        sync();
        if (focus) button.focus();
        if (variant === 'segmented') {
            animate(indicator, [{ scale: '1 1' }, { scale: '1.06 0.88', offset: 0.35 }, { scale: '1 1' }], {
                duration: 420,
                easing: EASE_OUT,
            });
        } else {
            animate(
                button,
                [{ transform: 'scale(0.9)' }, { transform: 'scale(1.06)', offset: 0.5 }, { transform: 'none' }],
                {
                    duration: 380,
                    easing: SPRING,
                }
            );
        }
    };

    group.addEventListener('click', (event) => choose(event.target.closest('button[role="radio"]')));
    group.addEventListener('keydown', (event) => {
        const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
        if (!step) return;
        event.preventDefault();
        event.stopPropagation();
        const index = buttons.findIndex((button) => button.dataset.value === select.value);
        choose(buttons[(index + step + buttons.length) % buttons.length], true);
    });
    select.addEventListener('change', sync);
    new ResizeObserver(() => {
        if (group.offsetWidth) sync();
    }).observe(group);

    select.classList.add('settings-native-enhanced');
    select.tabIndex = -1;
    select.setAttribute('aria-hidden', 'true');
    select.after(group);
    registerSync(group, sync);
    return group;
}

const QUALITY_DETAIL = {
    auto: { level: -1, name: 'Auto', detail: 'Adapts to your connection' },
    HI_RES_LOSSLESS: { level: 6, name: 'Hi-Res', detail: '24-bit lossless' },
    LOSSLESS: { level: 5, name: 'Lossless', detail: '16-bit · CD quality' },
    HIGH: { level: 4, name: 'Very high', detail: '320 kb/s' },
    NORMAL: { level: 3, name: 'High', detail: '160 kb/s' },
    LOW: { level: 2, name: 'Normal', detail: '96 kb/s' },
    LOWEST: { level: 1, name: 'Low', detail: '24 kb/s' },
};

const DOWNLOAD_DETAIL = {
    HI_RES_LOSSLESS: { level: 6, name: 'Hi-Res', detail: '24-bit FLAC' },
    LOSSLESS: { level: 5, name: 'Lossless', detail: '16-bit FLAC' },
    HIGH: { level: 4, name: '320 kb/s', detail: 'Near-transparent' },
    LOW: { level: 2, name: '96 kb/s', detail: 'Smallest files' },
};

// Download formats come grouped in <optgroup>s (Lossless, AAC, MP3, OGG…):
// one row per family, one chip per bitrate.
function buildFormatMatrix(select, details) {
    const matrix = document.createElement('div');
    matrix.className = 'settings-formats';
    matrix.setAttribute('role', 'radiogroup');
    matrix.setAttribute(
        'aria-label',
        select.closest('.setting-item')?.querySelector('.label')?.textContent?.trim() || ''
    );

    const families = select.querySelector('optgroup')
        ? [...select.querySelectorAll('optgroup')].map((group) => ({
              label: group.label,
              options: [...group.children],
          }))
        : [{ label: 'Format', options: [...select.options] }];

    const chips = [];
    for (const family of families) {
        const row = document.createElement('div');
        row.className = 'settings-formats-row';
        const name = document.createElement('span');
        name.className = 'settings-formats-family';
        name.textContent = family.label;
        const list = document.createElement('div');
        list.className = 'settings-formats-chips';
        for (const option of family.options) {
            const info = details[option.value];
            const full = option.textContent.trim();
            const short =
                info?.name ||
                full
                    .replace(new RegExp(`^${family.label}\\s*`, 'i'), '')
                    .replace(/kbps/i, ' kb/s')
                    .replace(/^\((.*)\)$/, '$1')
                    .trim() ||
                full;
            const chip = document.createElement('button');
            chip.type = 'button';
            chip.className = 'settings-formats-chip';
            chip.setAttribute('role', 'radio');
            chip.dataset.value = option.value;
            chip.setAttribute('aria-label', full);
            chip.innerHTML = '<span class="settings-formats-name"></span>';
            chip.firstChild.textContent = short;
            if (info?.detail) {
                const detail = document.createElement('span');
                detail.className = 'settings-formats-detail';
                detail.textContent = info.detail;
                chip.append(detail);
            }
            list.append(chip);
            chips.push(chip);
        }
        row.append(name, list);
        matrix.append(row);
    }

    const sync = () => {
        chips.forEach((chip) => {
            const on = chip.dataset.value === select.value;
            chip.setAttribute('aria-checked', String(on));
            chip.tabIndex = on ? 0 : -1;
        });
        matrix
            .querySelectorAll('.settings-formats-row')
            .forEach((row) => row.classList.toggle('is-current', Boolean(row.querySelector('[aria-checked="true"]'))));
    };
    const choose = (chip, focus = false) => {
        if (!chip || chip.dataset.value === select.value) return;
        select.value = chip.dataset.value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
        sync();
        if (focus) chip.focus();
        animate(chip, [{ transform: 'scale(0.9)' }, { transform: 'scale(1.05)', offset: 0.5 }, { transform: 'none' }], {
            duration: 380,
            easing: SPRING,
        });
    };
    matrix.addEventListener('click', (event) => choose(event.target.closest('.settings-formats-chip')));
    matrix.addEventListener('keydown', (event) => {
        const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
        if (!step) return;
        event.preventDefault();
        event.stopPropagation();
        const index = chips.findIndex((chip) => chip.dataset.value === select.value);
        choose(chips[(index + step + chips.length) % chips.length], true);
    });
    select.addEventListener('change', sync);

    select.classList.add('settings-native-enhanced');
    select.tabIndex = -1;
    select.setAttribute('aria-hidden', 'true');
    select.closest('.setting-item')?.classList.add('setting-item--stacked');
    select.after(matrix);
    registerSync(matrix, sync);
}

function buildQualityCards(select, details) {
    const group = document.createElement('div');
    group.className = 'settings-quality';
    group.setAttribute('role', 'radiogroup');
    group.setAttribute(
        'aria-label',
        select.closest('.setting-item')?.querySelector('.label')?.textContent?.trim() || ''
    );

    const cards = [...select.options].map((option) => {
        const info = details[option.value] || { level: 2, name: option.textContent.trim(), detail: '' };
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'settings-quality-card';
        card.setAttribute('role', 'radio');
        card.dataset.value = option.value;
        card.setAttribute('aria-label', option.textContent.trim());
        const meter =
            info.level < 0
                ? `<span class="settings-quality-auto" aria-hidden="true">${'<i></i>'.repeat(6)}</span>`
                : `<span class="settings-quality-meter" aria-hidden="true">${Array.from(
                      { length: 6 },
                      (_, index) => `<i${index < info.level ? ' class="on"' : ''}></i>`
                  ).join('')}</span>`;
        card.innerHTML = `${meter}<span class="settings-quality-name"></span><span class="settings-quality-detail"></span>`;
        card.querySelector('.settings-quality-name').textContent = info.name;
        card.querySelector('.settings-quality-detail').textContent = info.detail;
        group.append(card);
        return card;
    });

    const sync = () => {
        cards.forEach((card) => {
            const on = card.dataset.value === select.value;
            card.setAttribute('aria-checked', String(on));
            card.tabIndex = on ? 0 : -1;
        });
    };
    const choose = (card, focus = false) => {
        if (!card || card.dataset.value === select.value) return;
        select.value = card.dataset.value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
        sync();
        if (focus) card.focus();
        animate(
            card,
            [{ transform: 'scale(0.94)' }, { transform: 'scale(1.03)', offset: 0.5 }, { transform: 'none' }],
            {
                duration: 420,
                easing: SPRING,
            }
        );
        const bars = [...card.querySelectorAll('.settings-quality-meter i, .settings-quality-auto i')];
        bars.forEach((bar, index) =>
            animate(bar, [{ transform: 'scaleY(0.2)' }, { transform: 'none' }], {
                duration: 420,
                delay: index * 45,
                easing: SPRING,
                fill: 'backwards',
            })
        );
    };
    group.addEventListener('click', (event) => choose(event.target.closest('.settings-quality-card')));
    group.addEventListener('keydown', (event) => {
        const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
        if (!step) return;
        event.preventDefault();
        event.stopPropagation();
        const index = cards.findIndex((card) => card.dataset.value === select.value);
        choose(cards[(index + step + cards.length) % cards.length], true);
    });
    select.addEventListener('change', sync);

    select.classList.add('settings-native-enhanced');
    select.tabIndex = -1;
    select.setAttribute('aria-hidden', 'true');
    select.closest('.setting-item')?.classList.add('setting-item--stacked');
    select.after(group);
    registerSync(group, sync);
}

function setupRange(input) {
    if (input.dataset.fill) return;
    input.dataset.fill = 'true';
    const sync = () => {
        const min = Number(input.min || 0);
        const max = Number(input.max || 100);
        const value = Number(input.value);
        const pct = max > min ? ((value - min) / (max - min)) * 100 : 0;
        input.style.setProperty('--fill', `${Math.min(100, Math.max(0, pct))}%`);
    };
    input.addEventListener('input', sync);
    input.addEventListener('change', sync);
    registerSync(input, sync);
}

function setupFontSizePreview() {
    const slider = document.getElementById('font-size-slider');
    const item = slider?.closest('.setting-item');
    if (!item || item.querySelector('.settings-type-preview')) return;
    const preview = document.createElement('span');
    preview.className = 'settings-type-preview';
    preview.setAttribute('aria-hidden', 'true');
    preview.textContent = 'Aa';
    item.prepend(preview);
    const sync = () => preview.style.setProperty('--preview-scale', String(Number(slider.value || 100) / 100));
    slider.addEventListener('input', sync);
    document.getElementById('font-size-input')?.addEventListener('input', () => requestAnimationFrame(sync));
    document.getElementById('font-size-reset')?.addEventListener('click', () => requestAnimationFrame(sync));
    registerSync(preview, sync);
}

function setupControls() {
    const root = page();
    if (!root || root.dataset.enhanced) return;
    root.dataset.enhanced = 'true';

    for (const [selector, labels] of SEGMENTED) {
        const select = root.querySelector(`select${selector}`);
        if (select && select.options.length) buildChoiceGroup(select, { labels: labels || {}, variant: 'segmented' });
    }
    for (const selector of CHIPS) {
        const select = root.querySelector(`select${selector}`);
        if (!select) continue;
        buildChoiceGroup(select, { variant: 'chips' });
        select.closest('.setting-item')?.classList.add('setting-item--stacked');
    }
    const streaming = document.getElementById('streaming-quality-setting');
    if (streaming) buildQualityCards(streaming, QUALITY_DETAIL);
    const download = document.getElementById('download-quality-setting');
    if (download) buildFormatMatrix(download, DOWNLOAD_DETAIL);

    root.querySelectorAll('input[type="range"]').forEach(setupRange);
    setupFontSizePreview();
}

/* ------------------------------------------------------------------ saved feedback */

function setupSavedFeedback() {
    const root = page();
    const badge = document.getElementById('settings-saved');
    if (!root || !badge || root.dataset.savedBound) return;
    root.dataset.savedBound = 'true';
    let timer = 0;

    root.addEventListener('change', (event) => {
        const control = event.target;
        if (!control.closest?.('.settings-tab-content')) return;
        if (control.type === 'file') return;

        const row = control.closest('.setting-item');
        if (row) {
            row.classList.remove('is-saved');
            void row.offsetWidth;
            row.classList.add('is-saved');
        }
        if (control.type === 'checkbox') {
            const thumb = control.closest('.toggle-switch')?.querySelector('.slider');
            animate(
                thumb,
                [{ transform: 'scale(1)' }, { transform: 'scale(0.92, 1.06)', offset: 0.3 }, { transform: 'none' }],
                {
                    duration: 360,
                    easing: SPRING,
                }
            );
        }

        badge.classList.add('is-visible');
        clearTimeout(timer);
        timer = window.setTimeout(() => badge.classList.remove('is-visible'), 1600);
    });

    root.addEventListener('animationend', (event) => {
        if (event.animationName === 'settings-row-saved') event.target.classList.remove('is-saved');
    });
}

/* ------------------------------------------------------------------ panel extras */

function updatePanelCount(panel) {
    const head = panel.querySelector('.settings-panel-head > div');
    const count = panel.querySelectorAll('.settings-group-body .setting-item .label').length;
    if (!head || !count) return;
    let chip = head.querySelector('.settings-panel-count');
    if (!chip) {
        chip = document.createElement('span');
        chip.className = 'settings-panel-count';
        head.querySelector('.settings-panel-title')?.after(chip);
    }
    chip.textContent = `${count} ${count === 1 ? 'setting' : 'settings'}`;
}

function addPanelCounts() {
    document.querySelectorAll('#page-settings .settings-tab-content').forEach(updatePanelCount);
}

export function spotlightSetting(element) {
    if (!element) return;
    element.classList.remove('is-spotlit');
    void element.offsetWidth;
    element.classList.add('is-spotlit');
    window.setTimeout(() => element.classList.remove('is-spotlit'), 2200);
}

export function initializeSettingsShell() {
    setupNavigation();
    setupSearch();
    setupControls();
    setupSavedFeedback();
    addPanelCounts();
    restoreSettingsTab();
    requestAnimationFrame(() => placePill({ instant: true }));
}
