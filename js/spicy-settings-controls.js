// Vanilla port of Spicy Lyrics' settings controls (src/components/ReactComponents/SettingsPanel/
// components.tsx, Spikerko/spicy-lyrics, AGPL-3.0). Same DOM, same class names, same keyboard
// behaviour, so fullscreen-settings-modal.css (their stylesheet) applies untouched.

const SVG_NS = 'http://www.w3.org/2000/svg';

export function h(tag, className, props = {}) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    for (const [key, value] of Object.entries(props)) {
        if (value === undefined || value === null || value === false) continue;
        if (key === 'text') node.textContent = value;
        else if (key === 'html') node.innerHTML = value;
        else node.setAttribute(key, value === true ? '' : String(value));
    }
    return node;
}

export function svg(markup) {
    const wrapper = document.createElementNS(SVG_NS, 'svg');
    wrapper.innerHTML = markup;
    return wrapper;
}

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// Keys the controls handle themselves; the player's own shortcuts must not also fire.
function consume(event) {
    event.preventDefault();
    event.stopPropagation();
}

const isPrintable = (event) => event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey;

let ids = 0;
const nextId = (prefix) => `${prefix}-${++ids}`;

/** One settings row: label, optional description, then the control (or an aside for stacked rows). */
export function row({ label, description, stacked = false, aside = null, control }) {
    const labelText = h('span', 'sl-sp-label', { text: label });
    const wrap = h('div', 'sl-sp-label-wrap');
    wrap.append(labelText);
    if (description) wrap.append(h('span', 'sl-sp-description', { text: description }));
    const node = h('div', `sl-sp-row${stacked ? ' sl-sp-row--stacked' : ''}`);
    if (aside) {
        const head = h('div', 'sl-sp-row-head');
        head.append(wrap, h('div', 'sl-sp-row-aside'));
        head.lastChild.append(aside);
        node.append(head);
    } else {
        node.append(wrap);
    }
    const holder = h('div', 'sl-sp-control');
    holder.append(control);
    node.append(holder);
    return { node, labelText, label, description: description ?? '' };
}

export function toggle({ label, get, set }) {
    const node = h('label', 'sl-sp-toggle');
    const input = h('input', '', { type: 'checkbox', role: 'switch', 'aria-label': label });
    node.append(input, h('span', 'sl-sp-toggle-track'));
    input.addEventListener('change', () => set(input.checked));
    return {
        node,
        refresh() {
            input.checked = get();
        },
    };
}

export function segmented({ label, options, get, set }) {
    const node = h('div', 'sl-sp-segmented', { role: 'radiogroup', 'aria-label': label });
    const thumb = h('span', 'sl-sp-segmented-thumb', { 'aria-hidden': 'true' });
    thumb.style.width = `calc((100% - 4px) / ${options.length})`;
    node.append(thumb);
    let picked = 0;
    const buttons = options.map(([, text], i) => {
        const button = h('button', 'sl-sp-segmented-option', { type: 'button', role: 'radio', text });
        button.addEventListener('click', () => pick(i, false));
        node.append(button);
        return button;
    });
    function pick(i, fromKeyboard) {
        // The flag is cleared ahead of the move so the thumb's transition isn't skipped.
        node.toggleAttribute('data-instant', fromKeyboard);
        if (options[i][0] !== options[picked][0]) set(options[i][0]);
    }
    node.addEventListener('pointerdown', () => node.removeAttribute('data-instant'));
    node.addEventListener('keydown', (event) => {
        const count = options.length;
        const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
        let target;
        if (step) target = (picked + step + count) % count;
        else if (event.key === 'Home') target = 0;
        else if (event.key === 'End') target = count - 1;
        else if (event.key === ' ' || event.key === 'Enter') return consume(event);
        if (target === undefined) return;
        consume(event);
        pick(target, true);
        buttons[target].focus();
    });
    return {
        node,
        refresh() {
            const value = get();
            picked = Math.max(
                0,
                options.findIndex(([v]) => v === value)
            );
            thumb.style.transform = `translateX(${picked * 100}%)`;
            buttons.forEach((button, i) => {
                button.setAttribute('aria-checked', String(i === picked));
                button.tabIndex = i === picked ? 0 : -1;
            });
        },
    };
}

const LISTBOX_EDGE = 8;
const LISTBOX_GAP = 6;

/** A select-only combobox whose list is a top-layer popover; focus stays on the button. */
export function select({ label, options, get, set }) {
    const listId = nextId('sl-sp-listbox');
    const optionId = (i) => `${listId}-${i}`;
    const trigger = h('button', 'sl-sp-select', {
        type: 'button',
        role: 'combobox',
        'aria-label': label,
        'aria-haspopup': 'listbox',
        'aria-expanded': 'false',
        'aria-controls': listId,
    });
    const valueBox = h('span', 'sl-sp-select-value');
    const spans = options.map(([, text]) => valueBox.appendChild(h('span', '', { text })));
    trigger.append(valueBox);
    trigger.insertAdjacentHTML(
        'beforeend',
        '<svg class="sl-sp-select-chevron" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 3.75 5 6.75 8 3.75" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>'
    );
    const list = h('ul', 'sl-sp-listbox', { id: listId, role: 'listbox', 'aria-label': label, popover: 'manual' });
    const items = options.map(([, text], i) => {
        const item = h('li', 'sl-sp-option', { id: optionId(i), role: 'option' });
        item.append(h('span', '', { text }));
        item.insertAdjacentHTML(
            'beforeend',
            '<svg class="sl-sp-option-check" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 6.25 5 8.75 9.5 3.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>'
        );
        item.addEventListener('pointermove', () => active !== i && setActive(i));
        item.addEventListener('click', () => commit(i));
        list.append(item);
        return item;
    });
    // Keeps focus on the button while an option is pressed.
    list.addEventListener('mousedown', (event) => event.preventDefault());

    let selected = 0;
    let active = 0;
    let open = false;
    let stopListening = null;
    const typeahead = { text: '', at: 0 };
    const labelOf = (i) => options[i][1];

    function setActive(i) {
        active = i;
        items.forEach((item, index) => {
            if (open && index === i) item.setAttribute('data-active', '');
            else item.removeAttribute('data-active');
        });
        trigger.setAttribute('aria-activedescendant', optionId(i));
        items[i].scrollIntoView({ block: 'nearest' });
    }

    function findTyped(char, from) {
        const now = Date.now();
        typeahead.text = now - typeahead.at > 500 ? char : typeahead.text + char;
        typeahead.at = now;
        const text = typeahead.text.toLowerCase();
        const cycling = [...text].every((c) => c === text[0]);
        const needle = cycling ? text[0] : text;
        for (let step = cycling ? 1 : 0; step < options.length + (cycling ? 1 : 0); step++) {
            const i = (from + step) % options.length;
            if (labelOf(i).toLowerCase().startsWith(needle)) return i;
        }
        return undefined;
    }

    function place() {
        const box = trigger.getBoundingClientRect();
        list.style.minWidth = `${box.width}px`;
        const { offsetWidth: width, offsetHeight: height } = list;
        const roomBelow = window.innerHeight - box.bottom - LISTBOX_GAP - LISTBOX_EDGE;
        const roomAbove = box.top - LISTBOX_GAP - LISTBOX_EDGE;
        const above = height > roomBelow && roomAbove > roomBelow;
        list.dataset.placement = above ? 'above' : 'below';
        list.style.maxHeight = `${Math.max(120, above ? roomAbove : roomBelow)}px`;
        // Trailing edges line up: the button sits at the end of its row.
        const left = Math.min(Math.max(LISTBOX_EDGE, box.right - width), window.innerWidth - width - LISTBOX_EDGE);
        list.style.left = `${left}px`;
        list.style.top = above
            ? `${box.top - LISTBOX_GAP - Math.min(height, roomAbove)}px`
            : `${box.bottom + LISTBOX_GAP}px`;
    }

    function show(fromKeyboard, at = selected) {
        if (open) return;
        open = true;
        list.toggleAttribute('data-instant', fromKeyboard);
        trigger.setAttribute('aria-expanded', 'true');
        list.showPopover();
        place();
        setActive(at);
        const close = () => hide();
        const onPress = (event) => {
            if (!trigger.contains(event.target) && !list.contains(event.target)) close();
        };
        const onScroll = (event) => {
            if (event.target.contains?.(trigger)) close();
        };
        // The player's own Escape handler would close the whole window first.
        const onEscape = (event) => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            event.stopImmediatePropagation();
            close();
        };
        window.addEventListener('keydown', onEscape, true);
        document.addEventListener('pointerdown', onPress, true);
        document.addEventListener('scroll', onScroll, true);
        window.addEventListener('resize', close);
        window.addEventListener('blur', close);
        stopListening = () => {
            window.removeEventListener('keydown', onEscape, true);
            document.removeEventListener('pointerdown', onPress, true);
            document.removeEventListener('scroll', onScroll, true);
            window.removeEventListener('resize', close);
            window.removeEventListener('blur', close);
        };
    }

    function hide() {
        if (!open) return;
        open = false;
        stopListening?.();
        stopListening = null;
        trigger.setAttribute('aria-expanded', 'false');
        trigger.removeAttribute('aria-activedescendant');
        items.forEach((item) => item.removeAttribute('data-active'));
        if (list.matches(':popover-open')) list.hidePopover();
    }

    function commit(i) {
        typeahead.at = 0;
        hide();
        if (options[i][0] !== options[selected][0]) set(options[i][0]);
    }

    // Ahead of the click that opens the list, so its entrance isn't skipped.
    trigger.addEventListener('pointerdown', () => list.removeAttribute('data-instant'));
    trigger.addEventListener('click', () => (open ? hide() : show(false)));
    trigger.addEventListener('keydown', (event) => {
        const last = options.length - 1;
        if (!open) {
            if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(event.key)) {
                consume(event);
                show(true);
            } else if (event.key === 'Home' || event.key === 'End') {
                consume(event);
                show(true, event.key === 'Home' ? 0 : last);
            } else if (isPrintable(event)) {
                consume(event);
                show(true, findTyped(event.key, selected) ?? selected);
            }
            return;
        }
        switch (event.key) {
            case 'ArrowDown':
                consume(event);
                setActive(Math.min(last, active + 1));
                return;
            case 'ArrowUp':
                consume(event);
                if (event.altKey) commit(active);
                else setActive(Math.max(0, active - 1));
                return;
            case 'Home':
            case 'PageUp':
                consume(event);
                setActive(0);
                return;
            case 'End':
            case 'PageDown':
                consume(event);
                setActive(last);
                return;
            case 'Enter':
                consume(event);
                commit(active);
                return;
            case 'Tab':
                commit(active);
                return;
            case ' ':
                consume(event);
                if (Date.now() - typeahead.at < 500) {
                    const match = findTyped(' ', active);
                    if (match !== undefined) setActive(match);
                } else {
                    commit(active);
                }
                return;
            default:
                if (isPrintable(event)) {
                    consume(event);
                    const match = findTyped(event.key, active);
                    if (match !== undefined) setActive(match);
                }
        }
    });

    const node = document.createDocumentFragment();
    node.append(trigger, list);
    return {
        node,
        hide,
        refresh() {
            const value = get();
            selected = Math.max(
                0,
                options.findIndex(([v]) => v === value)
            );
            spans.forEach((span, i) => {
                if (i === selected) {
                    span.setAttribute('data-current', '');
                    span.removeAttribute('aria-hidden');
                } else {
                    span.removeAttribute('data-current');
                    span.setAttribute('aria-hidden', 'true');
                }
            });
            items.forEach((item, i) => item.setAttribute('aria-selected', String(i === selected)));
        },
    };
}

const THUMB = 16;

/** Range slider with the filled track, optional centre tick, -/+ nudges, typed value and Reset. */
export function slider({ label, min, max, step = 1, defaultValue, unit, get, set, nudges, editable, peek }) {
    const range = max - min || 1;
    const isBipolar = min < 0 && max > 0;
    const zeroFrac = ((isBipolar ? 0 : min) - min) / range;
    const posFor = (f) => `calc(${(f * 100).toFixed(4)}% + ${((0.5 - f) * THUMB).toFixed(3)}px)`;
    const clamp = (v) => Math.min(max, Math.max(min, v));
    const commit = (v) => set(clamp(Math.round(v / step) * step));

    const node = h('div', 'sl-sp-slider');
    const trackWrap = h('div', 'sl-sp-slider-track-wrap');
    const fill = h('span', 'sl-sp-slider-fill');
    const input = h('input', 'sl-sp-slider-input', { type: 'range', 'aria-label': label, min, max, step });
    trackWrap.append(h('span', 'sl-sp-slider-track'), fill);
    if (isBipolar) {
        const center = h('span', 'sl-sp-slider-center');
        center.style.left = posFor(zeroFrac);
        trackWrap.append(center);
    }
    trackWrap.append(input);

    const meta = h('div', `sl-sp-slider-meta${nudges ? ' sl-sp-slider-meta--nudges' : ''}`);
    let valueNode;
    let valueInput = null;
    if (editable) {
        valueNode = h('label', 'sl-sp-slider-value sl-sp-slider-value--editable');
        valueInput = h('input', 'sl-sp-slider-value-input', {
            type: 'text',
            inputmode: 'numeric',
            'aria-label': label,
        });
        valueNode.append(valueInput);
        if (unit) valueNode.append(h('span', 'sl-sp-slider-value-unit', { text: unit }));
        let editing = false;
        const apply = () => {
            if (!editing) return;
            editing = false;
            const parsed = Number.parseInt(valueInput.value.replace(/[^\d+-]/g, ''), 10);
            if (Number.isFinite(parsed) && parsed !== clamp(Number(input.value))) commit(parsed);
            paint();
        };
        valueInput.addEventListener('focus', () => {
            editing = true;
            valueInput.select();
        });
        valueInput.addEventListener('input', () => {
            editing = true;
            valueInput.size = Math.max(valueInput.value.length, 2);
        });
        valueInput.addEventListener('blur', apply);
        valueInput.addEventListener('keydown', (event) => {
            event.stopPropagation();
            if (event.key !== 'Enter') return;
            apply();
            valueInput.blur();
        });
        valueInput.addEventListener('focus', () => (editing = true));
    } else {
        valueNode = h('span', 'sl-sp-slider-value');
    }
    const reset = h('button', 'sl-sp-slider-reset', { type: 'button', text: 'Reset' });
    reset.addEventListener('click', () => set(defaultValue));
    const nudgeButtons = [];
    if (nudges) {
        const group = h('div', 'sl-sp-slider-nudges');
        const make = (by) => {
            const button = h('button', 'sl-sp-slider-nudge', { type: 'button', text: by > 0 ? `+${by}` : String(by) });
            button.addEventListener('click', () => commit(clamp(Number(input.value)) + by));
            nudgeButtons.push(button);
            return button;
        };
        group.append(make(-nudges[1]), make(-nudges[0]), valueNode, make(nudges[0]), make(nudges[1]));
        meta.append(group);
    } else {
        meta.append(valueNode);
    }
    if (defaultValue !== undefined) meta.append(reset);
    node.append(trackWrap, meta);

    function paint() {
        const value = clamp(Number(get()));
        const frac = (value - min) / range;
        input.value = String(value);
        if (isBipolar) {
            const from = Math.min(zeroFrac, frac);
            const span = Math.abs(frac - zeroFrac);
            fill.style.left = posFor(from);
            fill.style.width = `calc(${(span * 100).toFixed(4)}% - ${(span * THUMB).toFixed(3)}px)`;
        } else {
            fill.style.left = '0px';
            fill.style.width = posFor(frac);
        }
        const sign = isBipolar && value > 0 ? '+' : '';
        input.setAttribute('aria-valuetext', `${sign}${value}${unit ? ` ${unit}` : ''}`);
        if (valueInput) {
            if (document.activeElement !== valueInput) {
                valueInput.value = `${sign}${value}`;
                valueInput.size = Math.max(valueInput.value.length, 2);
            }
        } else {
            valueNode.textContent = `${sign}${value}${unit ? ` ${unit}` : ''}`;
        }
        reset.hidden = defaultValue === undefined || value === defaultValue;
    }

    input.addEventListener('input', () => set(Number(input.value)));
    // Dragging shows the effect live: the window steps aside until the release.
    input.addEventListener('pointerdown', (event) => {
        if (event.button !== 0 || !peek) return;
        peek.start(input.closest('.sl-sp-row'));
        const release = () => {
            peek.end();
            window.removeEventListener('pointerup', release, true);
            window.removeEventListener('pointercancel', release, true);
        };
        window.addEventListener('pointerup', release, true);
        window.addEventListener('pointercancel', release, true);
    });
    return { node, refresh: paint };
}

export function searchBar({ onInput }) {
    const node = h('div', 'sl-sp-search-wrap');
    node.insertAdjacentHTML(
        'beforeend',
        '<svg class="sl-sp-search-icon" width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true"><circle cx="6" cy="6" r="4.5" stroke="currentColor" stroke-width="1.5"/><line x1="9.5" y1="9.5" x2="13" y2="13" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>'
    );
    const input = h('input', 'sl-sp-search', {
        type: 'search',
        'aria-label': 'Search all settings',
        placeholder: 'Search settings',
        spellcheck: 'false',
    });
    const clear = h('button', 'sl-sp-search-clear', { type: 'button', 'aria-label': 'Clear search', hidden: true });
    clear.innerHTML =
        '<svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true"><line x1="1" y1="1" x2="9" y2="9" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><line x1="9" y1="1" x2="1" y2="9" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';
    const change = () => {
        clear.hidden = !input.value;
        onInput(input.value);
    };
    input.addEventListener('input', change);
    clear.addEventListener('click', () => {
        input.value = '';
        change();
        input.focus();
    });
    node.append(input, clear);
    return {
        node,
        input,
        clear() {
            input.value = '';
            clear.hidden = true;
        },
    };
}

export { reducedMotion };
