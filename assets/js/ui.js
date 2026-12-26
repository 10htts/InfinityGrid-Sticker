// ============================================
// INTERFACE KIT
// ============================================
// Shared helpers for every screen: escaping, clicks, dialogs, messages, routing.

function generateId() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2);
}

function escapeHtml(text) {
    return String(text ?? '').replace(/[&<>"']/g, char => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[char]);
}

/** Also drops control characters, which are not allowed in XML at all. */
function escapeXml(text) {
    return escapeHtml(String(text ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, ''));
}

function plural(count, word) {
    return `${count} ${word}${count === 1 ? '' : 's'}`;
}

/** Letters and digits of every language; 60 of them fit the 255 bytes a file name may have. */
function sanitizeFileName(name) {
    return [...(name || 'label').replace(/[^\p{L}\p{M}\p{N}]+/gu, '_')].slice(0, 60).join('') || 'label';
}

function triggerBlobDownload(blob, fileName) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    link.rel = 'noopener';
    link.hidden = true;
    document.body.appendChild(link);
    // The link must be in the page before the click on some browsers.
    requestAnimationFrame(() => {
        link.click();
        link.remove();
    });
    // Some browsers start reading late, so keep the URL alive for a while.
    setTimeout(() => URL.revokeObjectURL(url), 30000);
}

/** Copy text; false when the browser refuses. */
async function copyText(text) {
    try {
        await navigator.clipboard.writeText(text);
        return true;
    } catch (error) {
        return false;
    }
}

// Stroke icons on a 24 × 24 grid.
const UI_ICONS = {
    add: '<path d="M12 5v14M5 12h14"/>',
    back: '<path d="M15 5l-7 7 7 7"/>',
    forward: '<path d="M9 5l7 7-7 7"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    close: '<path d="M6 6l12 12M18 6L6 18"/>',
    copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h8"/>',
    download: '<path d="M12 4v11M7.5 11L12 15.5 16.5 11M5 20h14"/>',
    edit: '<path d="M4 20l1-4L16 5l3 3L8 19z"/><path d="M14 7l3 3"/>',
    list: '<path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01"/>',
    more: '<path d="M5 12h.01M12 12h.01M19 12h.01"/>',
    print: '<path d="M7 9V4h10v5M7 17H4v-7h16v7h-3"/><path d="M7 14h10v6H7z"/>',
    redo: '<path d="M20 9H9a5 5 0 0 0 0 10h4M16 5l4 4-4 4"/>',
    search: '<circle cx="11" cy="11" r="6"/><path d="M15.5 15.5L20 20"/>',
    screw: '<path d="M7 4h10v4H7zM10 8v11l2 2 2-2V8M10 12l4-1.5M10 15.5l4-1.5"/>',
    share: '<path d="M12 15V4M8 7.5L12 4l4 3.5M5 12v7h14v-7"/>',
    sync: '<path d="M5 12a7 7 0 0 1 12-5l2 2M19 12a7 7 0 0 1-12 5l-2-2M19 4v5h-5M5 20v-5h5"/>',
    trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5"/>',
    undo: '<path d="M4 9h11a5 5 0 0 1 0 10h-4M8 5L4 9l4 4"/>',
    upload: '<path d="M12 20V9M7.5 13L12 8.5l4.5 4.5M5 4h14"/>'
};

function uiIcon(name) {
    return `<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true">${UI_ICONS[name] || ''}</svg>`;
}

/** <option> tags from { value: label }; labels are escaped. */
function renderOptions(options, selected) {
    return Object.entries(options)
        .map(([value, label]) => `<option value="${escapeHtml(value)}" ${value === String(selected) ? 'selected' : ''}>${escapeHtml(label)}</option>`)
        .join('');
}

const NEW_GROUP = '+new'; // no group can start with a plus and still be this

/** A list of the groups in use, with a text field that appears for a new one. */
function renderGroupField({ value = '', groups, label = 'Group' }) {
    const id = `group-${generateId()}`;
    const names = [...new Set([value, ...groups].filter(Boolean))].sort((a, b) => a.localeCompare(b));
    return `<div class="field group-field"><label for="${id}">${escapeHtml(label)}</label>
        <select id="${id}" name="group">
            ${value ? '' : '<option value="" selected disabled>Choose a group</option>'}
            ${renderOptions(Object.fromEntries(names.map(name => [name, name])), value)}
            <option value="${NEW_GROUP}">New group…</option>
        </select>
        <input type="text" name="newGroup" maxlength="60" aria-label="Name of the new group" placeholder="Name of the new group" autocomplete="off" hidden></div>`;
}

/** Show the text field for a new group when it is asked for. Call once per field. */
function listenToGroupField(root, onChange = () => {}) {
    const select = root.querySelector('[name="group"]'), input = root.querySelector('[name="newGroup"]');
    select.addEventListener('change', () => {
        input.hidden = select.value !== NEW_GROUP;
        if (!input.hidden) input.focus();
        onChange();
    });
    input.addEventListener('input', onChange);
}

/** The chosen group, or an empty text. */
function readGroupField(root) {
    const { value } = root.querySelector('[name="group"]');
    return (value === NEW_GROUP ? root.querySelector('[name="newGroup"]').value : value).trim();
}

/**
 * One listener for all [data-action] elements inside `root`, now and later.
 * handlers: { name(element, event) }. The page's security policy blocks inline
 * onclick="…" attributes, so every click goes through this.
 */
function onAction(root, handlers, eventName = 'click') {
    root.addEventListener(eventName, event => {
        const element = event.target.closest?.('[data-action]');
        if (!element || !root.contains(element) || element.disabled) return;
        handlers[element.dataset.action]?.(element, event);
    });
}

// ============================================
// MESSAGES
// ============================================
let _noticeTimer = null;

/** A short message with optional { label, run } actions. */
function showNotice(message, tone = 'info', action = null, otherAction = null) {
    let notice = document.getElementById('appNotice');
    if (!notice) {
        notice = document.createElement('div');
        notice.id = 'appNotice';
        notice.className = 'app-notice';
        notice.setAttribute('role', 'status');
        notice.setAttribute('aria-live', 'polite');
    }
    // Everything outside an open dialog is inert, so the message goes inside it.
    const host = [...document.querySelectorAll('dialog[open]')].at(-1) || document.body;
    if (notice.parentElement !== host) host.appendChild(notice);

    const text = document.createElement('span');
    text.textContent = message;
    notice.replaceChildren(text);
    for (const choice of [action, otherAction].filter(Boolean)) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'btn btn-sm';
        button.textContent = choice.label;
        button.onclick = () => { notice.hidden = true; choice.run(); };
        notice.append(button);
    }
    const dismiss = document.createElement('button');
    dismiss.type = 'button';
    dismiss.className = 'icon-btn';
    dismiss.setAttribute('aria-label', 'Dismiss');
    dismiss.innerHTML = uiIcon('close');
    dismiss.onclick = () => { notice.hidden = true; };
    notice.append(dismiss);
    notice.dataset.tone = tone;
    notice.hidden = !message;
    clearTimeout(_noticeTimer);
    // Errors stay until dismissed; an undo offer stays longer than a confirmation.
    if (tone !== 'error') _noticeTimer = setTimeout(() => { notice.hidden = true; }, action ? 10000 : 4000);
}

/** Whether a key belongs to an input method. Safari marks the one that ends a word only by its old code. */
function isComposingKey(event) {
    return event.isComposing || event.keyCode === 229;
}

// ============================================
// DIALOGS
// ============================================
/**
 * Open a modal dialog. The browser handles focus, Escape and the backdrop.
 * `body` and `footer` are trusted HTML: escape anything that came from a person.
 * Returns { element, body, close(result), closed }, where `closed` resolves to
 * the result (undefined when dismissed). beforeClose() may return false to stay.
 */
function openDialog({ title, body = '', footer = '', className = '', beforeClose = null }) {
    const element = document.createElement('dialog');
    const titleId = `dialog-${generateId()}`;
    element.className = `dialog ${className}`;
    element.setAttribute('aria-labelledby', titleId);
    element.innerHTML = `
        <div class="dialog-header">
            <h2 id="${titleId}">${escapeHtml(title)}</h2>
            <button type="button" class="icon-btn" data-dialog-close aria-label="Close">${uiIcon('close')}</button>
        </div>
        <div class="dialog-body">${body}</div>
        ${footer ? `<div class="dialog-footer">${footer}</div>` : ''}`;

    let result;
    let resolveClosed;
    const closed = new Promise(resolve => { resolveClosed = resolve; });
    const close = value => { result = value; element.close(); };
    const dismiss = async () => {
        if (!beforeClose || await beforeClose() !== false) close(undefined);
    };
    element.addEventListener('cancel', event => { event.preventDefault(); dismiss(); });
    element.addEventListener('click', event => {
        if (event.target.closest?.('[data-dialog-close]')) dismiss();
    });
    // Close on a click outside, but not when a text selection ends out there.
    let pressedBackdrop = false;
    element.addEventListener('pointerdown', event => { pressedBackdrop = event.target === element; });
    element.addEventListener('pointerup', event => { if (pressedBackdrop && event.target === element) dismiss(); });
    element.addEventListener('close', () => {
        const notice = document.getElementById('appNotice');
        if (notice && element.contains(notice)) document.body.appendChild(notice);
        element.remove();
        resolveClosed(result);
    });
    document.body.appendChild(element);
    element.showModal();
    return { element, body: element.querySelector('.dialog-body'), close, closed };
}

/** Ask before something that cannot be undone. Resolves to true or false. */
async function confirmDialog({ title, message, confirmLabel, cancelLabel = 'Cancel', danger = false }) {
    const dialog = openDialog({
        title,
        className: 'dialog-small',
        body: `<p>${escapeHtml(message)}</p>`,
        footer: `
            <button type="button" class="btn" data-action="cancel" autofocus>${escapeHtml(cancelLabel)}</button>
            <button type="button" class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-action="confirm">${escapeHtml(confirmLabel)}</button>`
    });
    onAction(dialog.element, { cancel: () => dialog.close(false), confirm: () => dialog.close(true) });
    return Boolean(await dialog.closed);
}

// ============================================
// SCREENS
// ============================================
// Screens are <section data-view="name"> elements, addressed as #name or
// #name/argument so the browser's back button and links work.
const _views = new Map();
let _currentView = null;

/** view: { show(argument), hide() }, both optional. */
function registerView(name, view) {
    _views.set(name, view);
}

function navigate(hash) {
    if (location.hash === `#${hash}`) showCurrentView();
    else location.hash = hash;
}

function showCurrentView() {
    let address = '';
    try { address = decodeURIComponent(location.hash.replace(/^#/, '')); } catch (error) { /* a broken link shows the labels */ }
    const [requested, ...rest] = address.split('/');
    const name = _views.has(requested) ? requested : 'labels';
    if (_currentView && _currentView !== name) _views.get(_currentView)?.hide?.();
    document.querySelectorAll('[data-view]').forEach(section => { section.hidden = section.dataset.view !== name; });
    document.querySelectorAll('[data-nav]').forEach(link => {
        if (link.dataset.nav === name) link.setAttribute('aria-current', 'page');
        else link.removeAttribute('aria-current');
    });
    if (_currentView !== name) globalThis.scrollTo?.(0, 0);
    _currentView = name;
    _views.get(name)?.show?.(rest.join('/'));
}

/** One-line rows of choices: the wheel moves them sideways, and a chosen
 *  item near the edge moves to the middle to show what comes next. */
function scrollRowSideways(row) {
    row.addEventListener('wheel', event => {
        if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
        const before = row.scrollLeft;
        row.scrollLeft += event.deltaMode ? event.deltaY * 30 : event.deltaY;
        if (row.scrollLeft !== before) event.preventDefault();
    }, { passive: false });
    row.addEventListener('click', event => {
        event.target.closest('button')?.scrollIntoView({ block: 'nearest', inline: 'center' });
    });
}
