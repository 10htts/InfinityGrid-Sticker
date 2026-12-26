// ============================================
// SHARED WITH EVERYONE
// ============================================
// Published icons, shared label sets, and the site owner's review screen. The
// server says who is the owner: whoever opened the site on its own network.
// Everything the server sends was written by a stranger: it is cleaned by the
// _clean… functions before anything draws it.

const COMMUNITY_REFRESH_MS = 10 * 60 * 1000;
const COMMUNITY_LICENSE = 'CC0-1.0';
const SET_MAX_LABELS = 100;
const SET_MAX_ICONS = 30;
const SET_MAX_BYTES = 1024 * 1024;
const REVIEW_PAGE_SIZE = 20;

const _COMMUNITY_ID = /^[0-9a-f]{16}$/;
const _COMMUNITY_FILE = /^community_[0-9a-f]{16}\.svg$/;
const _HEX_COLOR = /^#[0-9a-f]{6}$/;

let _community = { mode: 'off', sync: false, owner: false, words: false, version: '', icons: [], sets: [] };
let _communityLoadedAt = 0;
let _communityLoading = null;

// ============================================
// TALKING TO THE SERVER
// ============================================
class _CommunityError extends Error {
    constructor(status, message, retryAfter = 0, data = null) {
        super(message);
        this.status = status; // 0 when the server could not be reached
        this.retryAfter = retryAfter;
        this.data = data;
    }
}

/** Only ever called with this site's own /api/ paths, so a sync code stays here. */
async function _communityApi(url, { method = 'GET', body, headers = {} } = {}) {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 20000);
    let response, data = null;
    try {
        response = await fetch(url, {
            method,
            headers: body === undefined ? headers : { 'Content-Type': 'application/json', ...headers },
            body: body === undefined ? undefined : JSON.stringify(body),
            cache: 'no-store',
            signal: abort.signal
        });
        if (response.status !== 204) data = await response.json().catch(() => null);
    } catch (error) {
        throw new _CommunityError(0, 'No connection. Check your internet and try again.');
    } finally {
        clearTimeout(timer);
    }
    if (response.ok) {
        if (response.status !== 204 && !data) throw new _CommunityError(502, 'The server sent an answer that could not be read.');
        return data;
    }
    const retryAfter = Math.max(0, Number.parseInt(response.headers.get('Retry-After'), 10) || 0);
    throw new _CommunityError(response.status, _communityErrorText(response.status, data?.detail, retryAfter), retryAfter, data);
}

function _communityErrorText(status, detail, retryAfter = 0) {
    const sentence = typeof detail === 'string' ? cutText(detail, 200) : '';
    if (status === 429) {
        const wait = !retryAfter ? 'in a little while' : retryAfter < 90 ? `in ${plural(retryAfter, 'second')}` : `in ${plural(Math.ceil(retryAfter / 60), 'minute')}`;
        return `${sentence.replace(/ Please.*$/, '') || 'Too many requests right now.'} Try again ${wait}.`;
    }
    if (status === 507) return 'This site has no room left, so nothing could be added.';
    if (status === 503) return 'Sharing is not available right now. Try again later.';
    if (status === 413) return 'This is too large to send.';
    if (status >= 500) return 'The server had a problem. Try again later.';
    return sentence || 'That did not work. Try again.';
}

// ============================================
// CLEANING WHAT STRANGERS WROTE
// ============================================
/** One line of plain text, without control or direction-changing characters. */
function _communityText(value, max, fallback = '') {
    if (typeof value !== 'string') return fallback;
    const text = value.replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cs}]/gu, ' ').replace(/\s+/g, ' ').trim();
    return cutText(text, max).trim() || fallback;
}

/** "Group" or "Group / Sub"; null when the server would refuse it. */
function _communityGroup(value) {
    const parts = _communityText(value, 200).split('/').map(part => part.trim());
    const group = parts.join(' / ');
    return parts.length <= 2 && parts.every(Boolean) && group.length <= 60 ? group : null;
}

function _communityNumber(value) {
    return Number.isFinite(value) && value > 0 ? value : 0;
}

/** The coloured areas of an icon: at most four, each a colour and a safe outline. */
function _communityColors(value) {
    const seen = new Set();
    return (Array.isArray(value) ? value.slice(0, 20) : [])
        .filter(area => area && _HEX_COLOR.test(area.color) && isValidIconPath(area.path) && !seen.has(area.color) && seen.add(area.color))
        .slice(0, 4).map(({ color, path }) => ({ color, path }));
}

/** A published icon as the library shows it, or null. */
function _cleanPublicIcon(raw) {
    if (!raw || !_COMMUNITY_ID.test(raw.id) || raw.filename !== `community_${raw.id}.svg`) return null;
    const name = _communityText(raw.name, 60, 'Shared icon');
    const group = _communityGroup(raw.group) || 'Shared';
    const tags = normalizeIconTags(raw.tags);
    return {
        id: raw.id, filename: raw.filename, name, displayName: name, group, tags, source: 'community',
        colors: (Array.isArray(raw.colors) ? raw.colors : []).filter(color => _HEX_COLOR.test(color)).slice(0, 4),
        searchText: [name, group, ...tags].join(' ').toLowerCase(), created_at: _communityNumber(raw.created_at)
    };
}

function _cleanPublicSet(raw) {
    if (!raw || !_COMMUNITY_ID.test(raw.id)) return null;
    return {
        id: raw.id,
        name: _communityText(raw.name, 60, 'Label set'),
        group: _communityGroup(raw.group) || 'Other',
        description: _communityText(raw.description, 300),
        count: Math.min(Math.floor(_communityNumber(raw.count)), 200),
        created_at: _communityNumber(raw.created_at)
    };
}

/** An icon from a set or the review list, checked like an imported one; null when broken. */
function _cleanSharedIcon(raw, filename = raw?.filename) {
    try {
        const { path, tags, name, group } = normalizeMyIcon({
            filename, path: raw.path, tags: raw.tags,
            name: _communityText(raw.name, 60), group: _communityText(raw.group, 60)
        });
        const colors = _communityColors(raw.colors);
        return { filename, name, group, path, tags: tags || [], ...(colors.length && { colors }) };
    } catch (error) {
        return null;
    }
}

/**
 * The labels and icons of a shared set. Each label gets a new id. A label may
 * only use the set's own icons, never one of yours that happens to share a name.
 */
function _cleanSetContent(raw) {
    const icons = new Map();
    let droppedIcons = 0;
    for (const item of Array.isArray(raw?.icons) ? raw.icons.slice(0, 100) : []) {
        const icon = _cleanSharedIcon(item);
        if (icon && !icons.has(icon.filename)) icons.set(icon.filename, icon);
        else droppedIcons++;
    }
    const labels = [];
    let droppedLabels = 0;
    for (const item of Array.isArray(raw?.labels) ? raw.labels.slice(0, 200) : []) {
        try {
            if (!item || typeof item !== 'object') throw new Error('Not a label.');
            // How many to print is up to whoever adds the label.
            const label = normalizeTag({ ...item, id: undefined, createdAt: undefined, updatedAt: undefined, copies: undefined });
            for (const cell of getCells(label)) {
                cell.icons = cell.icons.map(icon => {
                    if (!icon) return null;
                    const { filename } = icon;
                    if (/^my_/i.test(filename)) return icons.has(filename) ? icon : null;
                    return /^community_/i.test(filename) && !_COMMUNITY_FILE.test(filename) ? null : icon;
                });
            }
            if (!hasContent(label)) throw new Error('Nothing on this label.');
            labels.push(label);
        } catch (error) {
            droppedLabels++;
        }
    }
    return { labels, icons, droppedLabels, droppedIcons };
}

function _droppedSentence({ droppedLabels, droppedIcons }) {
    const parts = [droppedLabels && plural(droppedLabels, 'label'), droppedIcons && plural(droppedIcons, 'icon')].filter(Boolean);
    return parts.length ? `${parts.join(' and ')} in this set could not be read and ${droppedLabels + droppedIcons === 1 ? 'is' : 'are'} left out.` : '';
}

// ============================================
// LOADING
// ============================================
function getCommunity() {
    return _community;
}

/** Load the shared library. Never rejects; the app works without it. */
function loadCommunity() {
    _communityLoading ||= _communityApi('/api/community').then(data => {
        const clean = (list, one) => (Array.isArray(list) ? list.slice(0, 5000).map(one).filter(Boolean) : []);
        const next = {
            mode: ['open', 'review'].includes(data.mode) ? data.mode : 'off',
            sync: data.sync === true,
            owner: data.owner === true,
            words: data.words === true,
            version: String(data.version).slice(0, 60),
            icons: clean(data.icons, _cleanPublicIcon),
            sets: clean(data.sets, _cleanPublicSet)
        };
        const changed = !_communityLoadedAt || ['version', 'mode', 'owner'].some(key => next[key] !== _community[key]);
        _community = next;
        _communityLoadedAt = Date.now();
        if (changed) {
            COMMUNITY_ICONS = next.icons;
            rebuildIconCatalog();
            emitStoreChange('icons');
            // A set's own page does not depend on the list, and may have labels picked.
            if (!_setsArgument) _renderSetsView();
        }
        return true;
    }).catch(error => {
        console.warn('The shared library could not be loaded:', error.message);
        return false;
    }).finally(() => { _communityLoading = null; });
    return _communityLoading;
}

// ============================================
// SMALL PARTS
// ============================================
function _existingGroups() {
    const own = typeof getIconGroups === 'function' ? getIconGroups() || [] : [];
    const names = [...own].sort((a, b) => b.count - a.count).map(item => item.group)
        // Known at once, even while the library is still loading.
        .concat(Object.values(BUILTIN_ICON_INFO).map(info => info.group))
        .concat(_community.icons.map(icon => icon.group), _community.sets.map(set => set.group));
    return [...new Set(names.map(name => _communityGroup(name)).filter(Boolean))];
}

/** The group list of the publish and edit dialogs. */
function _groupChoiceHtml(value) {
    return renderGroupField({ value: _communityGroup(value) || '', groups: _existingGroups().filter(group => group !== 'My icons') });
}

/** Search words as removable chips. Returns { get(), add(word) }; get() includes a half-typed word. */
function _wordsField(container, initial) {
    const id = `community-words-${generateId()}`;
    let words = normalizeIconTags(initial);
    container.className = 'field';
    container.innerHTML = `<label for="${id}">Other words people might search for</label>
        <div class="community-words"><span></span><input type="text" id="${id}" maxlength="200" placeholder="Add a word, then press Enter" autocomplete="off" enterkeyhint="done"></div>`;
    const list = container.querySelector('span');
    const input = container.querySelector('input');
    const draw = () => {
        list.innerHTML = words.map((word, index) => `<button type="button" class="chip" data-word="${index}" aria-label="Remove ${escapeHtml(word)}">${escapeHtml(word)}${uiIcon('close')}</button>`).join('');
    };
    const take = () => {
        words = normalizeIconTags([...words, ...input.value.split(/[,;]/)]);
        input.value = '';
        draw();
    };
    input.addEventListener('keydown', event => {
        if (isComposingKey(event)) return;
        if (event.key === 'Enter' || event.key === ',') {
            event.preventDefault();
            take();
        } else if (event.key === 'Backspace' && !input.value) {
            words.pop();
            draw();
        }
    });
    input.addEventListener('change', take);
    list.addEventListener('click', event => {
        const chip = event.target.closest('[data-word]');
        if (!chip) return;
        words.splice(Number(chip.dataset.word), 1);
        draw();
        input.focus();
    });
    draw();
    return {
        get: () => normalizeIconTags([...words, ...input.value.split(/[,;]/)]),
        add(word) {
            words = normalizeIconTags([...words, word]);
            draw();
        }
    };
}

/** Search words and the button that suggests more, for a form with a name and a group. */
function _wordsWithSuggestions(form) {
    const words = _wordsField(form.querySelector('[data-words]'), []);
    attachWordSuggestions(form.querySelector('[data-suggest]'), {
        getName: () => _communityText(form.querySelector('[name="iconName"]').value, 60),
        getGroup: () => _communityGroup(readGroupField(form)) || '',
        getWords: words.get,
        addWord: words.add
    });
    return words;
}

function _licenceHtml() {
    return `<div class="stack-s">
        <label class="check"><input type="checkbox" name="licence"><span>I made this, or I'm allowed to give it away. Anyone may use it for anything (CC0). No company logos.</span></label>
        <p class="hint community-indent">CC0 means you give up your rights: others may copy, change and sell it without naming you.</p>
    </div>`;
}

function _modeSentence() {
    const when = _community.mode === 'open' ? 'Yours appears at once.' : 'Yours appears after the site owner says OK.';
    return `Shared things are free for everyone. ${when} You cannot take it back yourself: ask the site owner through Report.`;
}

/** False, after saying why, when publishing is not possible here. */
async function _canPublish() {
    if (!_communityLoadedAt && !await loadCommunity()) {
        showNotice('Sharing cannot be reached right now. Check your connection and try again.', 'error');
        return false;
    }
    if (_community.mode !== 'off') return true;
    showNotice('Publishing is turned off on this site.', 'error');
    return false;
}

function _showProblem(status, message) {
    status.textContent = message;
    status.classList.add('is-error');
}

/** Run one request from a dialog button: busy while it runs, errors shown in the dialog. */
async function _withButton(button, status, work) {
    button.disabled = true;
    status.textContent = 'Sending…';
    status.classList.remove('is-error');
    try {
        await work();
    } catch (error) {
        _showProblem(status, error.message);
        button.disabled = false;
    }
}

// ============================================
// DRAWING LABELS WITH BORROWED ICONS
// ============================================
/**
 * A label face whose icons may not be on this device: `icons` maps a filename to
 * { path, colors? }. Those are placed by hand; everything else is drawn as usual.
 */
async function _labelSvgWithIcons(tag, icons) {
    const label = withPrintColors(cloneTag(tag));
    const cells = getCells(label);
    const borrowed = [];
    for (const slot of layoutLabel(label)) {
        const icon = slot.type === 'icon' ? cells[slot.section].icons[slot.index] : null;
        if (!icon || !icons.has(icon.filename)) continue;
        const { path, colors } = icons.get(icon.filename);
        // The ink prints in the label's own colour; the coloured areas keep theirs.
        borrowed.push(buildIconSvg(path, colors)
            .replace('fill="#000"', `fill="${escapeXml(label.contentColor)}"`)
            .replace('<svg ', `<svg x="${slot.x}" y="${slot.y}" width="${slot.w}" height="${slot.h}" `));
    }
    for (const cell of cells) cell.icons = cell.icons.map(icon => (icon && icons.has(icon.filename) ? null : icon));
    return (await generateSVGString(label)).replace(/<\/svg>\s*$/, `${borrowed.join('')}</svg>`);
}

function _usesIcons(tag, icons) {
    return getCells(tag).some(cell => cell.icons.some(icon => icon && icons.has(icon.filename)));
}

/** What a label says, also where its picture is too small or too faint to show it. */
function _labelWords(tag, icons) {
    const named = cloneTag(tag);
    const pictures = [];
    for (const cell of getCells(named)) {
        cell.icons = cell.icons.map(icon => {
            if (!icon) return null;
            const own = icons.get(icon.filename);
            const shown = own ? { ...icon, name: own.name } : icon;
            pictures.push(own ? own.name : getIconDisplayName(icon));
            return shown;
        });
    }
    const words = buildTagName(named);
    const unsaid = [...new Set(pictures)].filter(name => !words.toLowerCase().includes(name.toLowerCase()));
    return unsaid.length ? `${words}. Icons: ${unsaid.join(', ')}` : words;
}

function _reviewLabelHtml(tag, icons) {
    return `<div class="community-reviewed">
        <div class="community-label">${_labelHtml(tag, icons)}</div>
        <p>${escapeHtml(_labelWords(tag, icons))}</p>
        ${isHardToSee(tag) ? '<p class="badge badge-warn">Hard to see: text and background are almost the same colour</p>' : ''}
    </div>`;
}

/** A plate for one set label; _drawLabels() fills in its picture. */
function _labelHtml(tag, icons) {
    return _usesIcons(tag, icons)
        ? renderPlateHtml(tag, `<img data-borrowed="${escapeHtml(tag.id)}" alt="${escapeHtml(tag.name)}" draggable="false">`)
        : renderPreviewHtml(tag);
}

function _drawLabels(root, tags, icons, onPreviewError) {
    hydratePreviews(root, tags);
    for (const image of root.querySelectorAll('img[data-borrowed]')) {
        const tag = tags.find(item => item.id === image.dataset.borrowed);
        if (tag) _whenVisible(image, async () => {
            try {
                image.src = svgToDataUrl(await _labelSvgWithIcons(tag, icons));
                if (onPreviewError) await image.decode();
            } catch (error) {
                if (!onPreviewError) throw error;
                if (image.isConnected) onPreviewError();
            }
        });
    }
}

// Lazy work: run when the element nears the screen, a few at a time.
const _lazyJobs = new WeakMap();
const _lazyQueue = [];
let _lazyActive = 0;
let _lazyObserver = null;

function _whenVisible(element, job) {
    if (typeof IntersectionObserver !== 'function') { _queueLazy(element, job); return; }
    _lazyObserver ||= new IntersectionObserver(entries => {
        for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            _lazyObserver.unobserve(entry.target);
            _queueLazy(entry.target, _lazyJobs.get(entry.target));
        }
    }, { rootMargin: '300px' });
    _lazyJobs.set(element, job);
    _lazyObserver.observe(element);
}

function _queueLazy(element, job) {
    _lazyQueue.push({ element, job });
    _runLazy();
}

function _runLazy() {
    while (_lazyActive < 3 && _lazyQueue.length) {
        const { element, job } = _lazyQueue.shift();
        if (element.isConnected === false) continue;
        _lazyActive++;
        Promise.resolve().then(job)
            .catch(error => console.warn('A shared picture could not be drawn:', error.message))
            .finally(() => { _lazyActive--; _runLazy(); });
    }
}

// ============================================
// PUBLISH AN ICON
// ============================================
function _iconPictureHtml(path, alt, colors = []) {
    const isLight = isLightOnWhite(colors.map(({ color }) => color));
    return `<div class="community-picture tile-picture${isLight ? ' is-light' : ''}"><img src="${escapeHtml(svgToDataUrl(buildIconSvg(path, colors)))}" alt="${escapeHtml(alt)}"></div>`;
}

async function openPublishIcon(filename) {
    const icon = findMyIcon(filename);
    if (!icon) return showNotice('Only icons you made yourself can be published.', 'error');
    if (icon.published) return _openPublishedIcon(icon);
    if (!await _canPublish()) return;

    const colors = _communityColors(icon.colors);
    const dialog = openDialog({
        title: 'Publish this icon',
        body: `<form class="stack" novalidate>
            ${_iconPictureHtml(icon.path, 'Your icon', colors)}
            <div class="field"><label for="communityIconName">Name</label>
                <input type="text" id="communityIconName" name="iconName" maxlength="60" value="${escapeHtml(icon.name === 'My icon' ? '' : icon.name)}" placeholder="What is it?" autocomplete="off"></div>
            ${_groupChoiceHtml(icon.group === 'My icons' ? '' : icon.group)}
            <div class="stack-s"><div data-words></div><div data-suggest></div></div>
            ${_licenceHtml()}
            <p class="hint">${escapeHtml(_modeSentence())}</p>
            <p class="meta" role="status" data-status></p>
        </form>`,
        footer: '<button type="button" class="btn btn-primary" data-action="publish" disabled>Publish to everyone</button>'
    });
    const form = dialog.element.querySelector('form');
    const button = dialog.element.querySelector('[data-action="publish"]');
    const status = form.querySelector('[data-status]');
    const words = _wordsWithSuggestions(form);
    for (const word of [...(icon.tags || []), ...(state.iconTags[filename] || [])]) words.add(word);
    listenToGroupField(form);
    const { licence, iconName } = form.elements;
    licence.addEventListener('change', () => { button.disabled = !licence.checked; });

    const publish = () => {
        if (!licence.checked) return;
        const name = _communityText(iconName.value, 60);
        const group = _communityGroup(readGroupField(form));
        if (!name) return _showProblem(status, 'Give it a name first.');
        if (!group) return _showProblem(status, 'Choose a group, or name a new one (at most one "/").');
        _withButton(button, status, async () => {
            const tags = words.get();
            const result = await _communityApi('/api/community/icons', {
                method: 'POST', body: { name, group, tags, path: icon.path, ...(colors.length && { colors }), license: COMMUNITY_LICENSE }
            });
            if (!_COMMUNITY_ID.test(result.id)) throw new Error('The server sent an answer that could not be read.');
            saveMyIcon({ ...(findMyIcon(filename) || icon), tags, published: { id: result.id } });
            _showDone(dialog, result.status === 'approved');
            loadCommunity();
        });
    };
    form.addEventListener('submit', event => { event.preventDefault(); publish(); });
    button.addEventListener('click', publish);
}

/** Replace a publish form with what happens next. */
function _showDone(dialog, visible, extra = '') {
    dialog.body.innerHTML = `<div class="empty" role="status">
        <h3>${visible ? 'Published' : 'Sent for checking'}</h3>
        <p>${visible ? 'Everyone can see it now.' : 'Others see it after the site owner says OK.'}</p>
        ${extra}
    </div>`;
    const footer = dialog.element.querySelector('.dialog-footer');
    footer.innerHTML = '<button type="button" class="btn btn-primary" data-dialog-close>Done</button>';
    footer.querySelector('button').focus();
}

/** An icon of yours that you published: where it stands. */
async function _openPublishedIcon(icon) {
    const { id } = icon.published;
    const dialog = openDialog({
        title: 'Your published icon',
        className: 'dialog-small',
        body: `<div class="stack">${_iconPictureHtml(icon.path, icon.name, _communityColors(icon.colors))}<div class="stack-s community-state" data-state><p class="meta">Looking it up…</p></div></div>`,
        footer: '<button type="button" class="btn" data-dialog-close>Close</button>'
    });
    await loadCommunity();
    const shared = _community.icons.find(item => item.id === id);
    dialog.body.querySelector('[data-state]').innerHTML = shared
        ? `<p><span class="badge badge-ok">Visible to everyone</span></p>
            <p class="hint">${_community.owner ? 'It is in the shared library.' : 'To have it changed or removed, ask the site owner through Report.'}</p>`
        : `<p><span class="badge badge-warn">Waiting for approval</span></p>
            <p class="hint">Others see it after the site owner says OK. If it never appears, it was not accepted.</p>`;
    const footer = dialog.element.querySelector('.dialog-footer');
    if (shared && _community.owner) return _addOwnerButtons(footer, { ...shared, kind: 'icons' }, dialog);
    footer.insertAdjacentHTML('beforeend', shared
        ? '<button type="button" class="btn" data-action="report">Report</button>'
        : '<button type="button" class="btn" data-action="again">Publish again</button>');
    onAction(footer, {
        report: () => {
            dialog.close();
            openReport('icons', id);
        },
        again: () => {
            const { published, ...rest } = findMyIcon(icon.filename) || icon;
            if (!saveMyIcon(rest)) return;
            dialog.close();
            openPublishIcon(icon.filename);
        }
    });
}

// ============================================
// THE OWNER'S CHANGES
// ============================================
/** A request only the owner's network may make; the header keeps other sites from making it. */
function _ownerApi(url, options = {}) {
    return _communityApi(url, { ...options, headers: { 'X-InfinityGrid': '1' } });
}

/** After the owner changed or deleted something shared: show it everywhere. */
async function _sharedChanged(id, deleted = false) {
    _setDetails.delete(id);
    await loadCommunity();
    if (_reviewShown) await _loadReview();
    else await _refreshReviewCount();
    if (_setsArgument !== id) return;
    if (deleted) navigate('sets');
    else _renderSetsView();
}

/** Ask once, then delete for everyone. True when it is gone. item: { kind, id, name } */
async function _deleteShared({ kind, id, name }) {
    const yes = await confirmDialog({
        title: kind === 'icons' ? 'Delete this icon?' : 'Delete this set?',
        message: kind === 'icons'
            ? `“${name}” disappears from the shared library for everyone, for good. Labels that already use it will miss the icon.`
            : `“${name}” disappears from the shared sets for everyone, for good. Labels people already added stay theirs.`,
        confirmLabel: 'Delete for everyone',
        danger: true
    });
    if (!yes) return false;
    try {
        await _ownerApi(`/api/community/${kind}/${id}`, { method: 'DELETE' });
    } catch (error) {
        if (error.status !== 404) {
            showNotice(error.message, 'error');
            return false;
        }
    }
    showNotice(`Deleted: ${name}`, 'success');
    await _sharedChanged(id, true);
    return true;
}

/** item: { kind, id, name, group, tags?, path?, colors? } */
function openSharedEdit(item) {
    const icons = item.kind === 'icons';
    const picture = !icons ? '' : item.path ? _iconPictureHtml(item.path, item.name, item.colors)
        : `<div class="community-picture tile-picture"><img src="${escapeHtml(buildIconUrl(item.filename))}" alt="${escapeHtml(item.name)}"></div>`;
    const dialog = openDialog({
        title: icons ? 'Edit shared icon' : 'Edit shared set',
        body: `<form class="stack" novalidate>
            ${picture}
            <div class="field"><label for="communityEditName">Name</label>
                <input type="text" id="communityEditName" name="iconName" maxlength="60" value="${escapeHtml(item.name)}" autocomplete="off"></div>
            ${_groupChoiceHtml(item.group)}
            ${icons ? '<div class="stack-s"><div data-words></div><div data-suggest></div></div>' : ''}
            <p class="meta" role="status" data-status></p>
        </form>`,
        footer: '<button type="button" class="btn" data-dialog-close>Cancel</button><button type="button" class="btn btn-primary" data-action="save">Save</button>'
    });
    const form = dialog.element.querySelector('form');
    const button = dialog.element.querySelector('[data-action="save"]');
    const status = form.querySelector('[data-status]');
    const words = icons ? _wordsWithSuggestions(form) : null;
    for (const word of item.tags || []) words?.add(word);
    listenToGroupField(form);

    const save = () => {
        const name = _communityText(form.elements.iconName.value, 60);
        const group = _communityGroup(readGroupField(form));
        if (!name) return _showProblem(status, 'Give it a name first.');
        if (!group) return _showProblem(status, 'Choose a group, or name a new one (at most one "/").');
        const changes = {};
        if (name !== item.name) changes.name = name;
        if (group !== item.group) changes.group = group;
        if (words && words.get().join('\n') !== (item.tags || []).join('\n')) changes.tags = words.get();
        if (!Object.keys(changes).length) return dialog.close();
        _withButton(button, status, async () => {
            await _ownerApi(`/api/community/${item.kind}/${item.id}`, { method: 'PATCH', body: changes });
            dialog.close();
            showNotice(`Saved: ${name}`, 'success');
            await _sharedChanged(item.id);
        });
    };
    form.addEventListener('submit', event => { event.preventDefault(); save(); });
    button.addEventListener('click', save);
}

/** Edit and Delete for one shared thing, added to a dialog that shows it. */
function _addOwnerButtons(container, item, dialog) {
    const row = document.createElement('div');
    row.className = 'row community-owner';
    row.innerHTML = `<button type="button" class="btn" data-action="ownerEdit">${uiIcon('edit')}Edit shared icon</button>
        <button type="button" class="btn" data-action="ownerDelete">${uiIcon('trash')}Delete for everyone</button>`;
    container.appendChild(row);
    onAction(row, {
        ownerEdit: () => {
            dialog.close();
            openSharedEdit(item);
        },
        ownerDelete: async () => { if (await _deleteShared(item)) dialog.close(); }
    });
}

/** For the details of a shared icon: the owner edits and deletes where others report. */
function showOwnerIconActions(dialog, filename) {
    const shared = _community.owner && _community.icons.find(icon => icon.filename === filename);
    if (!shared) return;
    dialog.element.querySelector('.icon-detail-report')?.remove();
    _addOwnerButtons(dialog.body, { ...shared, kind: 'icons' }, dialog);
}

// ============================================
// REPORT
// ============================================
/** kind is 'icons' or 'sets'. */
function openReport(kind, id) {
    if (!['icons', 'sets'].includes(kind) || !_COMMUNITY_ID.test(id)) return;
    const dialog = openDialog({
        title: kind === 'icons' ? 'Report this icon' : 'Report this set',
        className: 'dialog-small',
        body: `<div class="stack-s"><p>Is something wrong, or is it yours and should go? The site owner will have a look.</p>
            <div class="field"><label for="communityReason">What should they know? (optional)</label>
                <textarea id="communityReason" rows="3" maxlength="200"></textarea></div>
            <p class="meta" role="status" data-status></p></div>`,
        footer: '<button type="button" class="btn" data-dialog-close>Cancel</button><button type="button" class="btn btn-primary" data-action="send">Send report</button>'
    });
    onAction(dialog.element, {
        send: button => _withButton(button, dialog.body.querySelector('[data-status]'), async () => {
            const reason = _communityText(dialog.body.querySelector('textarea').value, 200);
            await _communityApi(`/api/community/${kind}/${id}/report`, { method: 'POST', body: reason ? { reason } : {} });
            dialog.close();
            showNotice('Thank you. The site owner will have a look.', 'success');
        })
    });
}

// ============================================
// PUBLISH A SET
// ============================================
/** What is sent for these labels: only what they show, with your own icons alongside. */
function _setPayload(tags) {
    const icons = new Map();
    const plain = text => cutText(String(text).replace(/[\u0000-\u001f\u007f-\u009f]/g, ' '), 500);
    const labels = tags.map(tag => {
        const { id, createdAt, updatedAt, ...label } = cloneTag(normalizeTag(tag));
        for (const cell of getCells(label)) {
            const { iconCount } = CONFIG.leftLayouts[cell.leftLayout];
            const { textCount } = CONFIG.rightLayouts[cell.rightLayout];
            cell.texts = cell.texts.map((text, index) => (index < textCount ? plain(text) : ''));
            cell.icons = cell.icons.map((icon, index) => {
                if (!icon || index >= iconCount) return null;
                // Only your own icons travel with the set; the rest exist everywhere.
                if (!icon.filename.startsWith('my_')) return { filename: icon.filename, svg: icon.filename, name: plain(icon.name) };
                const own = findMyIcon(icon.filename);
                if (!own) return null;
                const name = _communityText(own.name, 60, 'Icon');
                const colors = _communityColors(own.colors);
                icons.set(own.filename, { filename: own.filename, name, path: own.path, tags: own.tags || [], ...(colors.length && { colors }) });
                return { filename: own.filename, svg: own.filename, name };
            });
        }
        label.name = plain(buildTagName(label));
        return label;
    });
    return { labels, icons: [...icons.values()] };
}

async function openPublishSet(ids) {
    const chosen = new Set(ids || []);
    const tags = state.tags.filter(tag => chosen.has(tag.id) && hasContent(tag));
    if (!await _canPublish()) return;
    if (tags.length) _openSetForm(tags);
    else _openSetPicker();
}

function _openSetPicker() {
    const tags = state.tags.filter(hasContent);
    if (!tags.length) {
        showNotice('Make some labels first, then share them.', 'info', { label: 'Make a label', run: () => navigate('labels') });
        return;
    }
    const picked = new Set();
    const dialog = openDialog({
        title: 'Which labels?',
        className: 'dialog-wide',
        body: `<div class="community-labels">${tags.map(tag => `
            <button type="button" class="community-label" data-action="pick" data-id="${escapeHtml(tag.id)}" aria-pressed="false">${renderPreviewHtml(tag)}</button>`).join('')}</div>`,
        footer: '<button type="button" class="btn" data-action="all">Select all</button><button type="button" class="btn btn-primary" data-action="next" disabled>Continue</button>'
    });
    const next = dialog.element.querySelector('[data-action="next"]');
    const sync = () => {
        next.disabled = !picked.size;
        next.textContent = picked.size ? `Continue with ${plural(picked.size, 'label')}` : 'Continue';
        dialog.body.querySelectorAll('[data-id]').forEach(button => button.setAttribute('aria-pressed', String(picked.has(button.dataset.id))));
    };
    hydratePreviews(dialog.body, tags);
    onAction(dialog.element, {
        pick: button => {
            if (!picked.delete(button.dataset.id)) picked.add(button.dataset.id);
            sync();
        },
        all: () => {
            const every = picked.size === tags.length;
            picked.clear();
            if (!every) tags.forEach(tag => picked.add(tag.id));
            sync();
        },
        next: () => {
            dialog.close();
            _openSetForm(tags.filter(tag => picked.has(tag.id)));
        }
    });
}

function _setLimitSentence(payload) {
    if (payload.labels.length > SET_MAX_LABELS) return `A set holds at most ${SET_MAX_LABELS} labels. You chose ${payload.labels.length}.`;
    if (payload.icons.length > SET_MAX_ICONS) return `A set can bring at most ${SET_MAX_ICONS} icons you made. These labels use ${payload.icons.length}.`;
    if (new Blob([JSON.stringify(payload)]).size > SET_MAX_BYTES - 4096) return 'These labels and icons are too large for one set. Choose fewer.';
    return '';
}

function _openSetForm(tags) {
    const payload = _setPayload(tags);
    const tooMuch = _setLimitSentence(payload);
    const shown = tags.slice(0, 6);
    const dialog = openDialog({
        title: 'Share these labels',
        body: `<form class="stack" novalidate>
            ${tooMuch ? `<p class="is-error" role="alert">${escapeHtml(tooMuch)}</p>` : ''}
            <div class="community-peek">${shown.map(tag => renderPreviewHtml(tag)).join('')}</div>
            <p class="meta">${plural(tags.length, 'label')}${tags.length > shown.length ? `, ${tags.length - shown.length} not shown here` : ''}. A set holds up to ${SET_MAX_LABELS} labels and ${SET_MAX_ICONS} icons you made.</p>
            <div class="field"><label for="communitySetName">Name</label>
                <input type="text" id="communitySetName" name="setName" maxlength="60" placeholder="Metric screws M3 to M8" autocomplete="off"></div>
            ${_groupChoiceHtml('')}
            <div class="field"><label for="communitySetAbout">Short description (optional)</label>
                <textarea id="communitySetAbout" name="about" rows="2" maxlength="300"></textarea></div>
            ${_licenceHtml()}
            <p class="hint">${escapeHtml(_modeSentence())}</p>
            <p class="meta" role="status" data-status></p>
        </form>`,
        footer: '<button type="button" class="btn btn-primary" data-action="publish" disabled>Publish to everyone</button>'
    });
    const form = dialog.element.querySelector('form');
    const button = dialog.element.querySelector('[data-action="publish"]');
    const status = form.querySelector('[data-status]');
    const { licence, setName, about } = form.elements;
    hydratePreviews(form, shown);
    listenToGroupField(form);
    licence.addEventListener('change', () => { button.disabled = !licence.checked || Boolean(tooMuch); });

    const publish = () => {
        if (!licence.checked || tooMuch) return;
        const name = _communityText(setName.value, 60);
        const group = _communityGroup(readGroupField(form));
        if (!name) return _showProblem(status, 'Give the set a name first.');
        if (!group) return _showProblem(status, 'Choose a group, or name a new one (at most one "/").');
        _withButton(button, status, async () => {
            const description = _communityText(about.value, 300);
            const result = await _communityApi('/api/community/sets', {
                method: 'POST', body: { name, group, description, ...payload, license: COMMUNITY_LICENSE }
            });
            if (!_COMMUNITY_ID.test(result.id)) throw new Error('The server sent an answer that could not be read.');
            const visible = result.status === 'approved';
            _showDone(dialog, visible, visible ? '<button type="button" class="btn" data-action="link">Copy link</button>' : '');
            onAction(dialog.body, { link: () => _copySetLink(result.id) });
            await loadCommunity();
            _renderSetsView();
        });
    };
    form.addEventListener('submit', event => { event.preventDefault(); publish(); });
    button.addEventListener('click', publish);
}

// ============================================
// SHARED SETS
// ============================================
const _setDetails = new Map(); // id → Promise of a cleaned set with its content
// Link a new local copy to its source for this visit only. Undo and deletion
// then need no separate bookkeeping and nothing is added to saved labels.
const _setCopies = new WeakMap();
let _setsArgument = null;      // null while the screen is hidden
let _openSet = null;           // what the buttons on a set's page act on
const _setsFilter = { query: '', group: '' };

function _loadSet(id) {
    if (!_setDetails.has(id)) {
        const request = _communityApi(`/api/community/sets/${id}`)
            .then(data => ({ ..._cleanPublicSet({ ...data, id }), ..._cleanSetContent(data) }));
        request.catch(() => _setDetails.delete(id));
        _setDetails.set(id, request);
    }
    return _setDetails.get(id);
}

function _setLink(id) {
    return `${location.origin}/#sets/${id}`;
}

async function _copySetLink(id) {
    const copied = await copyText(_setLink(id));
    showNotice(copied ? 'Link copied.' : `Copy this link: ${_setLink(id)}`, copied ? 'success' : 'info');
}

function _renderSetsView() {
    const root = document.getElementById('setsView');
    if (!root || _setsArgument === null) return;
    if (_setsArgument) _renderSetDetail(root, _setsArgument);
    else _renderSetList(root);
}

function _renderSetList(root) {
    const { sets, mode } = _community;
    const share = mode !== 'off';
    const header = `<div class="view-header">
        <div><h1>Shared sets</h1><p>Labels other people made. Add a set to yours and print it.</p></div>
        ${share && sets.length ? '<button type="button" class="btn" data-action="share">Share your labels</button>' : ''}
    </div>`;
    let body;
    if (!_communityLoadedAt) {
        body = _communityLoading
            ? '<div class="empty"><p>Loading…</p></div>'
            : '<div class="empty panel"><h2>Shared sets cannot be reached</h2><p>Your own labels work as usual.</p><button type="button" class="btn btn-primary" data-action="retry">Try again</button></div>';
    } else if (!sets.length) {
        body = `<div class="empty panel">
            <h2>No shared sets yet</h2>
            <p>A set is a group of labels, such as all the screws in a drawer cabinet. Publish yours and others can add them with one click.</p>
            ${share ? '<button type="button" class="btn btn-primary btn-lg" data-action="share">Share your labels</button>' : ''}
        </div>`;
    } else {
        const groups = [...new Set(sets.map(set => set.group))].sort((a, b) => a.localeCompare(b));
        const finder = sets.length > 6 ? `<div class="stack-s community-finder">
            <div class="search">${uiIcon('search')}<input type="search" data-search placeholder="Search sets" aria-label="Search sets" value="${escapeHtml(_setsFilter.query)}"></div>
            ${groups.length > 1 ? `<div class="chip-row">${['', ...groups].map(group => `<button type="button" class="chip" data-action="filter" data-value="${escapeHtml(group)}" aria-pressed="${group === _setsFilter.group}">${group ? escapeHtml(group) : 'All'}</button>`).join('')}</div>` : ''}
        </div>` : '';
        body = `${finder}<ul class="community-cards" data-cards></ul>`;
    }
    root.innerHTML = `${header}${body}`;
    root.querySelectorAll('.chip-row').forEach(scrollRowSideways);
    _renderSetCards(root);
}

function _renderSetCards(root) {
    const list = root.querySelector('[data-cards]');
    if (!list) return;
    const words = _setsFilter.query.toLowerCase().split(/\s+/).filter(Boolean);
    const sets = _community.sets.filter(set => (!_setsFilter.group || set.group === _setsFilter.group)
        && words.every(word => `${set.name} ${set.group} ${set.description}`.toLowerCase().includes(word)));
    list.innerHTML = sets.map(set => `<li><a class="community-card panel" href="#sets/${set.id}">
        <span class="community-card-peek stage" data-peek="${set.id}"></span>
        <span class="community-card-name truncate">${escapeHtml(set.name)}</span>
        <span class="meta truncate">${plural(set.count, 'label')} · ${escapeHtml(set.group)}</span>
    </a></li>`).join('') || '<li class="empty"><p>No set matches.</p></li>';
    for (const peek of list.querySelectorAll('[data-peek]')) {
        _whenVisible(peek, async () => {
            const set = await _loadSet(peek.dataset.peek);
            const first = set.labels.slice(0, 3);
            peek.innerHTML = first.map(tag => _labelHtml(tag, set.icons)).join('');
            _drawLabels(peek, first, set.icons);
        });
    }
}

async function _renderSetDetail(root, id) {
    const back = `<a class="btn btn-ghost community-back" href="#sets">${uiIcon('back')}All shared sets</a>`;
    _openSet = null;
    root.innerHTML = `${back}<div class="empty"><p>Loading…</p></div>`;
    let set = null, problem = 'This set does not exist any more.';
    // Whether this is the owner is part of the library.
    if (!_communityLoadedAt) await loadCommunity();
    if (_COMMUNITY_ID.test(id)) {
        try {
            set = await _loadSet(id);
        } catch (error) {
            if (error.status !== 404) problem = error.message;
        }
    }
    if (_setsArgument !== id) return;
    if (!set) {
        root.innerHTML = `${back}<div class="empty panel"><h2>Nothing to show</h2><p>${escapeHtml(problem)}</p><a class="btn btn-primary" href="#sets">See all shared sets</a></div>`;
        return;
    }
    const picked = new Set();
    const addText = () => picked.size ? `Add ${plural(picked.size, 'label')} to my labels`
        : set.labels.length === 1 ? 'Add this label to my labels' : `Add all ${set.labels.length} to my labels`;
    const warning = _droppedSentence(set);
    root.innerHTML = `${back}
        <div class="view-header">
            <div><h1>${escapeHtml(set.name)}</h1>
                <p>${plural(set.labels.length, 'label')} · ${escapeHtml(set.group)}</p>
                ${set.description ? `<p>${escapeHtml(set.description)}</p>` : ''}
                ${warning ? `<p class="is-error">${escapeHtml(warning)}</p>` : ''}
            </div>
            <div class="row">
                <button type="button" class="btn" data-action="link">${uiIcon('copy')}Copy link</button>
                ${_community.owner
        ? `<button type="button" class="btn" data-action="edit">${uiIcon('edit')}Edit</button>
                    <button type="button" class="btn" data-action="delete">${uiIcon('trash')}Delete</button>`
        : '<button type="button" class="btn btn-ghost" data-action="report">Report</button>'}
                ${set.labels.length ? `<button type="button" class="btn btn-primary" data-action="add"></button>
                    <a class="btn btn-primary" href="#labels" data-go hidden>Go to your labels</a>` : ''}
            </div>
        </div>
        <div class="row community-hint">
            <p class="hint" data-hint></p>
            <button type="button" class="btn" data-action="again" hidden>Add another copy</button>
        </div>
        <div class="community-labels">${set.labels.map(tag => `
            <button type="button" class="community-label" data-action="pick" data-id="${escapeHtml(tag.id)}" aria-pressed="false">${_labelHtml(tag, set.icons)}</button>`).join('')}</div>`;
    _drawLabels(root, set.labels, set.icons);
    const selected = () => picked.size ? set.labels.filter(tag => picked.has(tag.id)) : set.labels;
    const add = root.querySelector('[data-action="add"]');
    const go = root.querySelector('[data-go]');
    const again = root.querySelector('[data-action="again"]');
    let remaining = [];
    function refresh() {
        if (!add) return;
        const have = new Set(state.tags.map(tag => _setCopies.get(tag)));
        const labels = selected();
        remaining = labels.filter(tag => !have.has(tag));
        const already = labels.length - remaining.length;
        add.hidden = !remaining.length;
        add.textContent = already ? `Add ${plural(remaining.length, 'new label')}` : addText();
        go.hidden = again.hidden = !add.hidden;
        root.querySelector('[data-hint]').textContent = already
            ? `${plural(already, 'label')} already added.`
            : 'Tap labels to add only some of them.';
    }
    refresh();
    _openSet = {
        id,
        shared: { kind: 'sets', id, name: set.name, group: set.group },
        refresh,
        pick(button) {
            if (!picked.delete(button.dataset.id)) picked.add(button.dataset.id);
            button.setAttribute('aria-pressed', String(picked.has(button.dataset.id)));
            refresh();
        },
        add(button) {
            if (button.hidden || button.disabled) return;
            if (!_addSetLabels(button === again ? selected() : remaining, set.icons)) return;
            refresh();
            go.focus({ preventScroll: true });
            // A second tap can land on the repeat action as the header wraps.
            again.disabled = true;
            setTimeout(() => { again.disabled = false; }, 650);
        }
    };
}

/**
 * Copy shared labels into yours, with new ids. Their icons stay out of your
 * icon library (archived), and an icon of yours is never replaced.
 */
function _addSetLabels(labels, icons) {
    const renamed = new Map();
    const fresh = [];
    const filenameFor = filename => {
        if (!renamed.has(filename)) {
            const icon = icons.get(filename);
            const drawn = own => own?.path === icon.path && JSON.stringify(own.colors || []) === JSON.stringify(icon.colors || []);
            const same = drawn(findMyIcon(filename)) ? findMyIcon(filename)
                : state.icons.find(own => own.archived && drawn(own));
            const target = same?.filename || (findMyIcon(filename) ? createMyIconFilename() : filename);
            if (!same) fresh.push(normalizeMyIcon({ ...icon, filename: target, archived: true }));
            renamed.set(filename, target);
        }
        return renamed.get(filename);
    };
    const now = Date.now();
    const added = labels.map(label => {
        const copy = cloneTag(label);
        Object.assign(copy, { id: generateId(), createdAt: now });
        for (const cell of getCells(copy)) {
            cell.icons = cell.icons.map(icon => {
                if (!icon || !icons.has(icon.filename)) return icon;
                const filename = filenameFor(icon.filename);
                return { ...icon, filename, svg: filename };
            });
        }
        return copy;
    });
    try {
        mergeCollection({ tags: added, icons: fresh });
    } catch (error) {
        showNotice(error.message, 'error');
        return false;
    }
    added.forEach((copy, index) => _setCopies.set(copy, labels[index]));
    offerUndo(`${plural(added.length, 'label')} added.`);
    return true;
}

/** For what cannot be undone: true on the second press within a few seconds. */
function _armed(button, question) {
    if (button.dataset.armed) return true;
    const label = button.innerHTML;
    button.dataset.armed = 'yes';
    button.textContent = question;
    setTimeout(() => {
        delete button.dataset.armed;
        button.innerHTML = label;
    }, 4000);
    return false;
}

function _initSetsView() {
    const root = document.getElementById('setsView');
    registerView('sets', {
        show(argument) {
            _openSet = null;
            _setsArgument = argument || '';
            _renderSetsView();
            if (!_communityLoadedAt) loadCommunity().then(() => { if (!_communityLoadedAt) _renderSetsView(); });
        },
        hide() { _setsArgument = null; _openSet = null; }
    });
    if (!root) return;
    onStoreChange(kind => { if (kind === 'tags') _openSet?.refresh(); });
    onAction(root, {
        share: () => openPublishSet([]),
        retry: () => {
            loadCommunity().then(() => _renderSetsView());
            _renderSetsView();
        },
        filter: button => {
            _setsFilter.group = button.dataset.value;
            root.querySelectorAll('[data-action="filter"]').forEach(chip => chip.setAttribute('aria-pressed', String(chip === button)));
            _renderSetCards(root);
        },
        link: () => _copySetLink(_openSet.id),
        report: () => openReport('sets', _openSet.id),
        edit: () => openSharedEdit(_openSet.shared),
        delete: () => _deleteShared(_openSet.shared),
        pick: button => _openSet.pick(button),
        add: button => _openSet.add(button),
        again: button => _openSet.add(button)
    });
    root.addEventListener('input', event => {
        if (!event.target.matches('[data-search]')) return;
        _setsFilter.query = event.target.value;
        _renderSetCards(root);
    });
}

// ============================================
// REVIEW (SITE OWNER)
// ============================================
const _REVIEW_TABS = { pending: 'Waiting', approved: 'Shared', reported: 'Reported' };
const _emptyReview = () => ({ status: 'pending', offset: 0, items: [], total: 0, counts: {}, storage: null, problem: '', broken: 0 });
let _review = _emptyReview();
let _reviewShown = false;
let _reviewTicket = 0;

/** A link in the top bar, only for the owner. */
function _showReviewCount(count) {
    const host = document.getElementById('topbarEnd');
    if (!host) return;
    let link = document.getElementById('reviewCount');
    if (!_community.owner) { link?.remove(); return; }
    if (!link) {
        link = document.createElement('a');
        link.id = 'reviewCount';
        link.className = 'chip community-count';
        link.href = '#review';
        link.dataset.nav = 'review';
        if (_reviewShown) link.setAttribute('aria-current', 'page');
        host.appendChild(link);
    }
    link.textContent = count ? `Review ${count}` : 'Review';
    link.setAttribute('aria-label', count ? `Review, ${count} to look at` : 'Review');
}

function _countsFrom(data) {
    return Object.fromEntries(Object.keys(_REVIEW_TABS).map(status => [status, Math.floor(_communityNumber(data?.counts?.[status]))]));
}

async function _refreshReviewCount() {
    if (!_community.owner) return _showReviewCount(0);
    try {
        const counts = _countsFrom(await _ownerApi('/api/community/review?status=pending&offset=0'));
        _showReviewCount(counts.pending + counts.reported);
    } catch (error) { _showReviewCount(0); /* the next visit tries again */ }
}

/** A review entry with everything checked; a broken icon keeps only what removing needs. */
function _cleanReviewItem(raw) {
    if (!raw || !_COMMUNITY_ID.test(raw.id) || !['icons', 'sets'].includes(raw.kind)) return null;
    const base = raw.kind === 'sets' ? _cleanPublicSet(raw) : {
        id: raw.id, name: _communityText(raw.name, 60, 'Icon'), group: _communityGroup(raw.group) || 'Shared'
    };
    const icon = raw.kind === 'icons' ? _cleanSharedIcon(raw, `my_${raw.id}.svg`) : null;
    return {
        ...base,
        kind: raw.kind,
        status: Object.hasOwn(_REVIEW_TABS, raw.status) ? raw.status : '',
        path: icon?.path || '',
        colors: icon?.colors || [],
        tags: icon?.tags || [],
        reports: Math.floor(_communityNumber(raw.reports)),
        reasons: (Array.isArray(raw.reasons) ? raw.reasons.slice(0, 20) : []).map(reason => _communityText(reason, 200)).filter(Boolean),
        newGroup: raw.new_group === true
    };
}

/** What the review screen says to everyone who has nothing to review here. */
function _renderReviewClosed(root) {
    if (_communityLoadedAt) {
        root.innerHTML = '<div class="empty panel"><h1>Review</h1><p>Reviewing works on the owner’s own network only.</p></div>';
    } else if (_communityLoading) {
        root.innerHTML = '<div class="empty"><p>Loading…</p></div>';
    } else {
        root.innerHTML = '<div class="empty panel"><h1>Review</h1><p>The site cannot be reached right now.</p><button type="button" class="btn btn-primary" data-action="retry">Try again</button></div>';
    }
}

async function _loadReview() {
    const root = document.getElementById('reviewView');
    if (!root || !_reviewShown) return;
    if (!_communityLoadedAt) {
        const loading = loadCommunity();
        _renderReviewClosed(root);
        await loading;
        if (!_reviewShown) return;
    }
    if (!_community.owner) return _renderReviewClosed(root);
    const ticket = ++_reviewTicket;
    const { status, offset } = _review;
    let data = null, problem = '';
    try {
        data = await _ownerApi(`/api/community/review?status=${status}&offset=${offset}`);
    } catch (error) {
        problem = error.message;
    }
    if (ticket !== _reviewTicket || !_reviewShown) return;
    const items = Array.isArray(data?.items) ? data.items.slice(0, REVIEW_PAGE_SIZE) : [];
    _review.items = items.map(_cleanReviewItem).filter(Boolean);
    _review.broken = items.length - _review.items.length;
    _review.problem = problem;
    if (data) {
        _review.total = Math.floor(_communityNumber(data.total));
        _review.counts = _countsFrom(data);
        _review.storage = data.storage;
        _showReviewCount(_review.counts.pending + _review.counts.reported);
        // The last entry of the last page was just dealt with.
        if (!items.length && offset && _review.total) {
            _review.offset = Math.max(0, offset - REVIEW_PAGE_SIZE);
            return _loadReview();
        }
    }
    _renderReview();
}

function _megabytes(bytes) {
    return Number.isFinite(bytes) ? `${(bytes / 1048576).toFixed(bytes < 10485760 ? 1 : 0)} MB` : '?';
}

function _storageSentence(storage) {
    if (!storage) return '';
    const collections = Number.isInteger(storage.sync_collections) ? `, ${plural(storage.sync_collections, 'synced collection')}` : '';
    return `Storage ${_megabytes(storage.used)} of ${_megabytes(storage.limit)}. Sync ${_megabytes(storage.sync_used)} of ${_megabytes(storage.sync_limit)}${collections}.`;
}

/** One-colour printers and cutters use only the ink, which the colours could hide here. */
function _inkPictureHtml({ path, name, colors = [] }) {
    return colors.length ? `<div class="community-ink"><p class="hint">In one colour</p>${_iconPictureHtml(path, `${name} in one colour`)}</div>` : '';
}

const _SYNC_CLEANUP_DAYS = { 90: '90 days', 30: '30 days', 2: '2 days' };

/** Offered when the room for synced labels runs out. */
async function _openSyncCleanup() {
    const dialog = openDialog({
        title: 'Free space for sync',
        className: 'dialog-small',
        body: `<div class="stack">
            <p>Removes the copies on this server that no device has used for a while. Every device keeps its own labels and can turn sync on again.</p>
            <div class="field"><label for="syncCleanupDays">Not used for</label><select id="syncCleanupDays">${renderOptions(_SYNC_CLEANUP_DAYS, 90)}</select></div>
        </div>`,
        footer: '<button type="button" class="btn btn-danger" data-action="clean">Remove these copies</button>'
    });
    onAction(dialog.element, {
        clean: async button => {
            button.disabled = true;
            const days = Number(dialog.element.querySelector('select').value);
            try {
                const { removed } = await _ownerApi(`/api/sync/unused?days=${days}`, { method: 'DELETE' });
                dialog.close();
                showNotice(`Removed ${removed === 1 ? '1 copy' : `${Math.floor(_communityNumber(removed))} copies`}.`, 'success');
                _loadReview();
            } catch (error) {
                button.disabled = false;
                showNotice(error.message, 'error');
            }
        }
    });
}

function _reviewButtons(item) {
    const button = (action, text, extra = '') => `<button type="button" class="btn${extra}" data-action="${action}">${text}</button>`;
    const edit = item.kind === 'sets' || item.path ? button('edit', 'Edit') : '';
    const approve = text => (edit ? button('approve', text, ' community-approve') : '');
    if (_review.status === 'pending') return `${button('remove', 'Reject')}${edit}${approve('Approve')}`;
    return `${button('remove', 'Delete')}${edit}${_review.status === 'reported' ? approve('Keep it') : ''}`;
}

function _reviewItemHtml(item) {
    const reports = item.reports ? `<div class="community-reports">
        <strong>${plural(item.reports, 'report')}</strong>
        <ul>${item.reasons.map(reason => `<li>${escapeHtml(reason)}</li>`).join('')}</ul>
    </div>` : '';
    // The server only knows the groups of shared items, not those of the library.
    const newGroup = item.newGroup && !_existingGroups().includes(item.group) ? '<span class="badge badge-warn">New group</span>' : '';
    let content;
    if (item.kind === 'sets') {
        content = `<div class="stack-s">
            <h2>${escapeHtml(item.name)}</h2>
            <p class="meta">Label set · ${plural(item.count, 'label')} · ${escapeHtml(item.group)} ${newGroup}</p>
            ${item.description ? `<p>${escapeHtml(item.description)}</p>` : ''}
            <div data-labels><button type="button" class="btn" data-action="labels">Show the ${plural(item.count, 'label')}</button></div>
        </div>`;
    } else if (!item.path) {
        content = `<p class="is-error">The drawing of “${escapeHtml(item.name)}” is broken and is not shown.</p>`;
    } else {
        content = `<div class="community-review-icon">
            <div class="community-review-pictures">
                ${_iconPictureHtml(item.path, item.name, item.colors)}
                ${_inkPictureHtml(item)}
                <div class="stage" data-on-label></div>
            </div>
            <div class="stack-s">
                <h2>${escapeHtml(item.name)}</h2>
                <p class="meta">Icon · ${escapeHtml(item.group)} ${newGroup}</p>
                ${item.tags.length ? `<p class="hint">Also found by: ${escapeHtml(item.tags.join(', '))}</p>` : ''}
            </div>
        </div>`;
    }
    return `<li class="community-item panel" data-item="${item.id}" tabindex="-1">
        ${reports}${content}
        <div class="row community-item-actions">${_reviewButtons(item)}</div>
    </li>`;
}

function _renderReview() {
    const root = document.getElementById('reviewView');
    const { status, offset, total, counts, items, problem, broken } = _review;
    const pager = total > REVIEW_PAGE_SIZE ? `<div class="row row-between">
        <button type="button" class="btn" data-action="page" data-value="-1" ${offset ? '' : 'disabled'}>Previous</button>
        <span class="meta">${offset + 1}–${Math.min(total, offset + items.length)} of ${total}</span>
        <button type="button" class="btn" data-action="page" data-value="1" ${offset + REVIEW_PAGE_SIZE < total ? '' : 'disabled'}>Next</button>
    </div>` : '';
    const storage = _review.storage;
    root.innerHTML = `<div class="community-review stack">
        <div class="view-header">
            <div><h1>Review</h1><p class="meta">${escapeHtml(_storageSentence(storage))}</p></div>
            ${storage?.sync_used > 0.75 * storage?.sync_limit ? '<button type="button" class="btn" data-action="cleanSync">Free space</button>' : ''}
        </div>
        <div class="segmented community-tabs">${Object.entries(_REVIEW_TABS).map(([value, text]) =>
        `<button type="button" data-action="status" data-value="${value}" aria-pressed="${value === status}">${text} <span class="count">${counts[value] || 0}</span></button>`).join('')}</div>
        ${status === 'pending' && items.length ? '<p class="hint community-keys">Keys: A approve, R twice to reject, J and K to move.</p>' : ''}
        ${problem ? `<p class="is-error" role="alert">${escapeHtml(problem)}</p>` : ''}
        ${broken ? `<p class="is-error">${broken === 1 ? '1 entry' : `${broken} entries`} could not be read.</p>` : ''}
        <ul class="stack">${items.map(_reviewItemHtml).join('')}</ul>
        ${items.length || problem ? '' : `<div class="empty panel"><h2>Nothing here</h2><p>${status === 'pending' ? 'Nothing is waiting for you.' : 'This list is empty.'}</p></div>`}
        ${pager}
    </div>`;
    for (const card of root.querySelectorAll('[data-item]')) _fillReviewItem(card, items.find(item => item.id === card.dataset.item));
    _focusReviewItem(root.querySelector('[data-item]'), false);
}

/** The icon as it looks on a label. */
function _fillReviewItem(card, item) {
    if (!item.path) return;
    const plate = card.querySelector('[data-on-label]');
    const icon = { filename: `my_${item.id}.svg`, path: item.path, colors: item.colors };
    const label = normalizeTag({ size: '1u', icons: [{ filename: icon.filename }], texts: [item.name, ''] });
    plate.innerHTML = renderPlateHtml(label, '<img alt="On a label">');
    _whenVisible(plate, async () => {
        plate.querySelector('img').src = svgToDataUrl(await _labelSvgWithIcons(label, new Map([[icon.filename, icon]])));
    });
}

/** The keyboard acts on this card, and only its Approve button is the accented one. */
function _focusReviewItem(card, move = true) {
    if (!card) return;
    document.getElementById('reviewView').querySelectorAll('[data-item]').forEach(item => {
        item.classList.toggle('is-current', item === card);
        item.querySelector('.community-approve')?.classList.toggle('btn-primary', item === card);
    });
    if (move) {
        card.focus({ preventScroll: true });
        card.scrollIntoView({ block: 'nearest' });
    }
}

async function _showReviewLabels(card, button) {
    if (button.disabled) return;
    const host = card.querySelector('[data-labels]');
    button.disabled = true;
    try {
        const set = _cleanSetContent(await _ownerApi(`/api/community/sets/${card.dataset.item}`));
        const warning = _droppedSentence(set);
        host.innerHTML = `${warning ? `<p class="is-error">${escapeHtml(warning)}</p>` : ''}
            <div class="community-labels" tabindex="0" role="group" aria-label="Labels of this set">${set.labels.map(tag => _reviewLabelHtml(tag, set.icons)).join('')}</div>
            <div class="community-inks">${[...set.icons.values()].map(_inkPictureHtml).join('')}</div>`;
        _drawLabels(host, set.labels, set.icons, () => {
            if (host.contains(button)) return;
            button.textContent = 'A preview failed. Try again';
            button.disabled = false;
            host.append(button);
        });
    } catch (error) {
        // Keep approval behind a successful preview, even if drawing failed after
        // the button was replaced. The submission is still available for retry.
        host.replaceChildren(button);
        button.disabled = false;
        showNotice(error instanceof _CommunityError ? error.message : 'The labels could not be shown. Try opening the set again.', 'error');
    }
}

async function _actOnReviewItem(card, action, button) {
    const item = _review.items.find(entry => entry.id === card.dataset.item);
    if (!item || card.dataset.busy) return;
    if (action === 'edit') return openSharedEdit(item);
    // A set is not approved unseen.
    const unseen = action === 'approve' && card.querySelector('[data-action="labels"]');
    if (unseen) return _showReviewLabels(card, unseen);
    const waiting = _review.status === 'pending';
    // What nobody has seen yet goes with a second press; a shared thing is asked about.
    if (action === 'remove' && !waiting) return _deleteShared(item);
    if (action === 'remove' && !_armed(button, 'Press again to reject')) return;
    const url = `/api/community/${item.kind}/${item.id}`;
    card.dataset.busy = 'yes';
    try {
        if (action === 'remove') await _ownerApi(url, { method: 'DELETE' });
        else await _ownerApi(`${url}/approve`, { method: 'POST' });
        const done = action === 'remove' ? 'Rejected' : waiting ? 'Approved' : 'Kept';
        showNotice(`${done}: ${item.name}`, 'success');
        await _sharedChanged(item.id);
    } catch (error) {
        delete card.dataset.busy;
        showNotice(error.message, 'error');
    }
}

function _reviewKey(event) {
    if (!_reviewShown || !_community.owner || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.target.closest?.('input, textarea, select, dialog')) return;
    const cards = [...document.getElementById('reviewView').querySelectorAll('[data-item]')];
    const current = cards.find(card => card.classList.contains('is-current'));
    if (!current) return;
    const key = event.key.toLowerCase();
    const step = key === 'j' || key === 'arrowdown' ? 1 : key === 'k' || key === 'arrowup' ? -1 : 0;
    if (step) {
        event.preventDefault();
        _focusReviewItem(cards[cards.indexOf(current) + step]);
        return;
    }
    const action = key === 'a' ? 'approve' : key === 'r' ? 'remove' : '';
    const button = action && current.querySelector(`[data-action="${action}"]`);
    if (!button || event.repeat) return;
    event.preventDefault();
    button.click();
}

function _initReviewView() {
    const root = document.getElementById('reviewView');
    registerView('review', {
        show() {
            _reviewShown = true;
            _loadReview();
        },
        hide() {
            _reviewShown = false;
            if (root) root.innerHTML = '';
        }
    });
    if (!root) return;
    const switchList = changes => {
        Object.assign(_review, { offset: 0 }, changes);
        _loadReview();
    };
    const act = button => _actOnReviewItem(button.closest('[data-item]'), button.dataset.action, button);
    onAction(root, {
        retry: () => _loadReview(),
        status: button => switchList({ status: button.dataset.value }),
        page: button => switchList({ offset: Math.max(0, _review.offset + Number(button.dataset.value) * REVIEW_PAGE_SIZE) }),
        labels: button => _showReviewLabels(button.closest('[data-item]'), button),
        cleanSync: () => _openSyncCleanup(),
        approve: act, remove: act, edit: act
    });
    for (const type of ['focusin', 'pointerdown']) {
        root.addEventListener(type, event => _focusReviewItem(event.target.closest?.('[data-item]'), false));
    }
    document.addEventListener('keydown', _reviewKey);
}

// ============================================
// START
// ============================================
function initCommunity() {
    _initSetsView();
    _initReviewView();
    // Left over from when publishers could take things back.
    for (const key of ['infinitygrid_published_sets', 'infinitygrid_withdrawn_icons']) localStorage.removeItem(key);
    loadCommunity().then(_refreshReviewCount);
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'visible' || Date.now() - _communityLoadedAt < COMMUNITY_REFRESH_MS) return;
        _setDetails.clear();
        loadCommunity().then(_refreshReviewCount);
    });
}
