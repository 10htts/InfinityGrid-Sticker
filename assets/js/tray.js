// ============================================
// LABEL TRAY
// ============================================
// Where finished labels collect. One list item per saved label is kept and
// updated in place, so 1000 labels stay quick and focus and scroll stay put.

const TRAY_TOOLS_FROM = 9;       // search and sorting appear from this many labels
const TRAY_SMALL_TEXT_MM = 2.4;  // smaller text than this is unreadable in the tray

const _trayItems = new Map();    // id -> { element, tag }
const _traySelected = new Set();
const _traySearchText = new WeakMap();
let _trayElements = null;
let _trayQuery = '';
let _traySort = 'newest';
let _trayAnchorId = null;        // where a Shift-click range starts
let _trayEditingId = null;

// ---------- What is shown and selected ----------

function _trayIconWords(filename) {
    const meta = getIconMetadata(filename);
    const own = findMyIcon(filename);
    return [meta?.displayName, meta?.searchText, ...(meta?.tags || []), own?.name, ...(own?.tags || []), ...(state.iconTags[filename] || [])];
}

function traySearchText(tag) {
    let text = _traySearchText.get(tag);
    if (text === undefined) {
        text = [tag.name, ...getCells(tag).flatMap(cell => [
            ...cell.texts,
            ...cell.icons.filter(Boolean).flatMap(icon => [icon.name, ..._trayIconWords(icon.filename)])
        ])].filter(Boolean).join(' ').toLowerCase();
        _traySearchText.set(tag, text);
    }
    return text;
}

/** Every word of the search must appear somewhere on the label. */
function trayMatches(tag, query) {
    const text = traySearchText(tag);
    return query.toLowerCase().split(/\s+/).every(word => text.includes(word));
}

function traySortTags(tags, sort) {
    if (sort !== 'name') return tags;
    return [...tags].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
}

function _trayOrderedTags() {
    return traySortTags(state.tags, _traySort);
}

function _trayShownTags() {
    return _trayOrderedTags().filter(tag => trayMatches(tag, _trayQuery));
}

/** Select or unselect one label, or with `range` everything from the last one. */
function trayToggle(id, selected, { range = false } = {}) {
    const ids = _trayShownTags().map(tag => tag.id);
    const to = ids.indexOf(id);
    const from = range ? ids.indexOf(_trayAnchorId) : -1;
    const affected = from >= 0 && to >= 0 ? ids.slice(Math.min(from, to), Math.max(from, to) + 1) : [id];
    for (const each of affected) {
        if (selected) _traySelected.add(each);
        else _traySelected.delete(each);
    }
    _trayAnchorId = id;
}

function traySelectShown() {
    for (const tag of _trayShownTags()) _traySelected.add(tag.id);
}

function trayClearSelection() {
    _traySelected.clear();
    _trayAnchorId = null;
}

function traySetQuery(query) {
    _trayQuery = query.trim();
}

/** Ids of the selected labels, in the order they are listed. */
function getSelectedIds() {
    return new Set(_trayOrderedTags().filter(tag => _traySelected.has(tag.id)).map(tag => tag.id));
}

function _traySelectedTags() {
    const ids = getSelectedIds();
    return state.tags.filter(tag => ids.has(tag.id));
}

// ---------- Changes ----------

function trayWithCopies(tag, copies) {
    const { copies: previous, ...rest } = tag;
    const count = Math.min(CONFIG.maxCopies, Math.max(1, Math.round(copies) || 1));
    return { ...rest, ...(count > 1 && { copies: count }), updatedAt: Date.now() };
}

/** `changes` may hold size, labelShape, contentColor and backgroundColor. */
function trayRestyle(tag, changes) {
    const next = { ...cloneTag(tag), ...changes, updatedAt: Date.now() };
    if (next.size !== 'custom') {
        delete next.customWidth;
        delete next.customHeight;
    }
    return normalizeTag(next);
}

/** Save several labels at once, with one undo. */
function _trayApply(tags, message) {
    if (tags.length && saveTags(...tags)) offerUndo(message);
}

function trayCopySelected(copies) {
    const tags = _traySelectedTags().map(tag => trayWithCopies(tag, copies));
    _trayApply(tags, `Copies set for ${plural(tags.length, 'label')}.`);
}

function trayStyleSelected(changes) {
    if (!Object.keys(changes).length) return;
    const tags = _traySelectedTags().map(tag => trayRestyle(tag, changes));
    _trayApply(tags, `${plural(tags.length, 'label')} changed.`);
}

function trayDeleteSelected() {
    const ids = getSelectedIds();
    if (ids.size) removeTags(ids);
}

// ---------- List items ----------

/** The picture does not say enough: no text, tiny text, or a name of its own. */
function trayNeedsName(tag) {
    const cells = getCells(tag);
    const shown = slot => (cells[slot.section].texts[slot.index] || '').trim();
    const texts = layoutLabel(tag).filter(slot => slot.type === 'text' && shown(slot));
    if (!texts.length || tag.name !== buildTagName(tag)) return true;
    return texts.some(slot => fitText(shown(slot), slot, 'center').fontSize < TRAY_SMALL_TEXT_MM);
}

function _trayDescribe(tag) {
    return [tag.name, describeLabelSize(tag), tag.copies ? `${tag.copies} copies` : ''].filter(Boolean).join(', ');
}

function _trayCreateItem(tag) {
    const element = document.createElement('li');
    element.className = 'tray-item';
    element.dataset.id = tag.id;
    element.innerHTML = `
        <button type="button" class="tray-open" data-action="open"><span class="stage tray-stage"></span></button>
        <label class="tray-check"><input type="checkbox" data-role="check"></label>
        <div class="tray-foot">
            <span class="tray-caption" aria-hidden="true">
                <span class="tray-editing badge">Editing</span>
                <span class="tray-name truncate"></span><span class="tray-size"></span><span class="tray-copies"></span>
            </span>
            <div class="tray-actions">
                <span class="stepper" role="group" aria-label="Copies">
                    <button type="button" data-action="fewer" aria-label="One copy fewer">−</button>
                    <output></output>
                    <button type="button" data-action="extra" aria-label="One copy more">+</button>
                </span>
                <button type="button" class="icon-btn" data-action="duplicate" aria-label="Duplicate" title="Duplicate">${uiIcon('copy')}</button>
                <button type="button" class="icon-btn" data-action="delete" aria-label="Delete" title="Delete">${uiIcon('trash')}</button>
            </div>
            <button type="button" class="icon-btn tray-options" data-action="options">${uiIcon('more')}</button>
        </div>`;
    return element;
}

function _trayFillItem(element, tag) {
    const part = selector => element.querySelector(selector);
    const stage = part('.tray-stage');
    // Keep showing the old picture until the new one is drawn.
    const previous = stage.querySelector('img')?.getAttribute('src');
    stage.innerHTML = renderPreviewHtml(tag, { alt: '' });
    if (previous) stage.querySelector('img').setAttribute('src', previous);
    // Longer labels take more columns, so their pictures keep the same scale.
    const { width } = getLabelSize(tag);
    element.dataset.span = width <= 40 ? 1 : width <= 80 ? 2 : 3;
    part('.tray-open').setAttribute('aria-label', `Edit ${_trayDescribe(tag)}`);
    part('.tray-options').setAttribute('aria-label', `Options for ${tag.name}`);
    part('input[data-role="check"]').setAttribute('aria-label', `Select ${tag.name}`);
    part('.tray-name').textContent = trayNeedsName(tag) ? tag.name : '';
    part('.tray-size').textContent = tag.size === '1u' ? '' : describeLabelSize(tag);
    part('.tray-copies').textContent = tag.copies ? `× ${tag.copies}` : '';
    part('output').textContent = tag.copies || 1;
    hydratePreviews(element, [tag]);
}

/** Match the list to the saved labels, touching only what changed. */
function _traySyncList({ redraw = false } = {}) {
    const list = _trayElements.list;
    const tags = _trayOrderedTags();
    const ids = new Set(tags.map(tag => tag.id));
    for (const [id, item] of _trayItems) {
        if (ids.has(id)) continue;
        item.element.remove();
        _trayItems.delete(id);
        _traySelected.delete(id);
    }
    let next = list.firstElementChild;
    for (const tag of tags) {
        let item = _trayItems.get(tag.id);
        if (!item) {
            item = { element: _trayCreateItem(tag), tag: null };
            _trayItems.set(tag.id, item);
        }
        if (item.element === next) next = next.nextElementSibling;
        else list.insertBefore(item.element, next);
        if (item.tag !== tag || redraw) {
            item.tag = tag;
            _trayFillItem(item.element, tag);
        }
    }
}

function _trayShowMatches() {
    let shown = 0;
    for (const { element, tag } of _trayItems.values()) {
        element.hidden = !trayMatches(tag, _trayQuery);
        if (!element.hidden) shown++;
    }
    _trayElements.noMatch.hidden = shown > 0 || !state.tags.length;
}

function _trayShowSelection() {
    const count = _traySelected.size;
    for (const [id, { element }] of _trayItems) {
        const selected = _traySelected.has(id);
        element.toggleAttribute('data-selected', selected);
        element.querySelector('input').checked = selected;
    }
    const hidden = count ? _traySelectedTags().filter(tag => !trayMatches(tag, _trayQuery)).length : 0;
    _trayElements.list.toggleAttribute('data-selecting', count > 0);
    _trayElements.selection.hidden = !count;
    _trayElements.selected.textContent = `${count} selected${hidden ? `, ${hidden} not shown` : ''}`;
    _trayElements.print.innerHTML = `${uiIcon('print')}${count ? `Print ${count}` : 'Print'}`;
}

function _trayMarkEditing() {
    const id = typeof getEditingId === 'function' ? getEditingId() : null;
    const mark = (itemId, editing) => {
        const element = _trayItems.get(itemId)?.element;
        if (!element) return;
        element.toggleAttribute('data-editing', editing);
        element.querySelector('.tray-open').setAttribute('aria-current', String(editing));
    };
    if (_trayEditingId !== id) mark(_trayEditingId, false);
    _trayEditingId = id;
    mark(id, true);
}

function _trayRender(options) {
    const count = state.tags.length;
    const unreadable = _unreadStorageData !== null;
    _trayElements.count.textContent = count || '';
    _trayElements.jump.hidden = !count;
    _trayElements.jump.textContent = plural(count, 'label');
    _trayElements.jump.setAttribute('aria-label', `Go to your ${plural(count, 'label')}`);
    _trayElements.print.hidden = !count;
    _trayElements.add.hidden = !count;
    _trayElements.empty.hidden = count > 0 || unreadable;
    _trayElements.unreadable.hidden = !unreadable;
    _trayElements.tools.hidden = count < TRAY_TOOLS_FROM;
    if (count < TRAY_TOOLS_FROM) {
        _trayQuery = '';
        _trayElements.search.value = '';
    }
    _traySyncList(options);
    _trayShowMatches();
    _trayShowSelection();
    _trayMarkEditing();
}

// ---------- Dialogs ----------

function _trayOpenOptions(id) {
    const tag = state.tags.find(each => each.id === id);
    if (!tag) return;
    const dialog = openDialog({
        title: tag.name,
        className: 'dialog-small tray-options-dialog',
        body: `
            <div class="stage tray-stage">${renderPreviewHtml(tag)}</div>
            <div class="row row-between">
                <span>Copies</span>
                <span class="stepper" role="group" aria-label="Copies">
                    <button type="button" data-action="fewer" aria-label="One copy fewer">−</button>
                    <output>${tag.copies || 1}</output>
                    <button type="button" data-action="extra" aria-label="One copy more">+</button>
                </span>
            </div>
            <div class="row">
                <button type="button" class="btn grow" data-action="duplicate">${uiIcon('copy')}Duplicate</button>
                <button type="button" class="btn grow" data-action="delete">${uiIcon('trash')}Delete</button>
            </div>`,
        footer: '<button type="button" class="btn btn-primary" data-dialog-close>Done</button>'
    });
    hydratePreviews(dialog.body, [tag]);
    const step = change => {
        _trayStep(id, change);
        dialog.body.querySelector('output').textContent = state.tags.find(each => each.id === id)?.copies || 1;
    };
    onAction(dialog.body, {
        fewer: () => step(-1),
        extra: () => step(1),
        duplicate: () => { dialog.close(); duplicateTag(id); },
        delete: () => { dialog.close(); removeTags(new Set([id])); }
    });
}

function _trayOpenCopies() {
    const tags = _traySelectedTags();
    if (!tags.length) return;
    let copies = tags[0].copies || 1;
    const dialog = openDialog({
        title: `Copies of ${plural(tags.length, 'label')}`,
        className: 'dialog-small',
        body: `
            <div class="row row-between">
                <label for="trayCopies">Copies of each</label>
                <span class="stepper">
                    <button type="button" data-action="fewer" aria-label="One copy fewer">−</button>
                    <input id="trayCopies" class="tray-copies-input" inputmode="numeric" maxlength="2" value="${copies}">
                    <button type="button" data-action="extra" aria-label="One copy more">+</button>
                </span>
            </div>`,
        footer: '<button type="button" class="btn btn-primary" data-action="apply">Set copies</button>'
    });
    const input = dialog.body.querySelector('input');
    const show = value => {
        copies = Math.min(CONFIG.maxCopies, Math.max(1, value || 1));
        input.value = copies;
    };
    input.addEventListener('change', () => show(parseInt(input.value, 10)));
    onAction(dialog.element, {
        fewer: () => show(copies - 1),
        extra: () => show(copies + 1),
        apply: () => { show(parseInt(input.value, 10)); dialog.close(); trayCopySelected(copies); }
    });
}

function _trayOpenStyle() {
    const tags = _traySelectedTags();
    if (!tags.length) return;
    const changes = {};
    let recolor = false;
    const colors = getPrintColors(tags[0]);
    const chips = (key, choices) => `<div class="row" role="group">${[['', { label: 'Keep' }], ...Object.entries(choices)]
        .map(([value, choice]) => `<button type="button" class="chip" data-action="choose" data-key="${key}" data-value="${value}" aria-pressed="${!value}">${escapeHtml(choice.label)}</button>`).join('')}</div>`;
    const sizes = Object.fromEntries(Object.entries(CONFIG.baseSizes).filter(([value]) => value !== 'custom'));
    const dialog = openDialog({
        title: `Change ${plural(tags.length, 'label')}`,
        body: `
            <div class="stack">
                <div class="field"><span class="field-label">Size</span>${chips('size', sizes)}</div>
                <div class="field"><span class="field-label">Shape</span>${chips('labelShape', CONFIG.labelShapes)}</div>
                <div class="field"><span class="field-label">Colours</span>${chips('colors', { new: { label: 'Change' } })}
                    <div class="row tray-colors" hidden>
                        <label class="row">Label <input type="color" name="backgroundColor" value="${colors.base.toLowerCase()}"></label>
                        <label class="row">Text and icons <input type="color" name="contentColor" value="${colors.content.toLowerCase()}"></label>
                    </div>
                </div>
            </div>`,
        footer: `<button type="button" class="btn btn-primary" data-action="apply">Apply to ${tags.length}</button>`
    });
    onAction(dialog.element, {
        choose(button) {
            const { key, value } = button.dataset;
            for (const each of button.parentElement.children) each.setAttribute('aria-pressed', String(each === button));
            if (key === 'colors') {
                recolor = Boolean(value);
                dialog.body.querySelector('.tray-colors').hidden = !recolor;
            } else if (value) changes[key] = value;
            else delete changes[key];
        },
        apply() {
            if (recolor) {
                for (const input of dialog.body.querySelectorAll('input[type="color"]')) changes[input.name] = input.value;
            }
            dialog.close();
            trayStyleSelected(changes);
        }
    });
}

async function _trayRemoveAll() {
    const count = state.tags.length;
    const confirmed = await confirmDialog({
        title: 'Remove all labels?',
        message: `This removes ${count ? plural(count, 'label') : 'the saved labels'} from ${isSyncOn() ? 'all your synced devices' : 'this device'}. A backup file is the only way to get them back.`,
        confirmLabel: 'Remove all',
        danger: true
    });
    if (confirmed && clearAllTags()) showNotice('All labels removed.', 'success');
}

// ---------- Events ----------

function _trayStep(id, change) {
    const tag = state.tags.find(each => each.id === id);
    if (!tag) return;
    const next = trayWithCopies(tag, (tag.copies || 1) + change);
    if ((next.copies || 1) !== (tag.copies || 1)) saveTags(next);
}

function _trayDelete(element) {
    const neighbour = [element.nextElementSibling, element.previousElementSibling].find(each => each && !each.hidden);
    removeTags(new Set([element.dataset.id]));
    neighbour?.querySelector('.tray-open')?.focus({ preventScroll: true });
}

function _trayCloseMenu() {
    _trayElements.menu.hidden = true;
    _trayElements.menuButton.setAttribute('aria-expanded', 'false');
}

function _trayHandlers() {
    const item = element => element.closest('.tray-item');
    const fromMenu = run => () => { _trayCloseMenu(); run(); };
    return {
        open: element => { loadLabel(item(element).dataset.id); _trayMarkEditing(); },
        fewer: element => _trayStep(item(element).dataset.id, -1),
        extra: element => _trayStep(item(element).dataset.id, 1),
        duplicate: element => duplicateTag(item(element).dataset.id),
        delete: element => _trayDelete(item(element)),
        options: element => _trayOpenOptions(item(element).dataset.id),
        print: () => openPrint(_traySelected.size ? getSelectedIds() : null),
        menu: element => {
            const open = _trayElements.menu.hidden;
            _trayElements.menu.hidden = !open;
            element.setAttribute('aria-expanded', String(open));
            _trayElements.menu.querySelector('[data-action="remove-all"]').hidden = !state.tags.length && _unreadStorageData === null;
        },
        add: fromMenu(() => openBulkAdd()),
        backup: fromMenu(() => openBackup()),
        import: fromMenu(() => openImport()),
        sync: fromMenu(() => openSync()),
        'remove-all': fromMenu(_trayRemoveAll),
        'select-all': () => { traySelectShown(); _trayShowSelection(); },
        'clear-selection': () => { trayClearSelection(); _trayShowSelection(); },
        copies: _trayOpenCopies,
        style: _trayOpenStyle,
        share: () => openPublishSet(getSelectedIds()),
        'delete-selected': trayDeleteSelected
    };
}

function _trayMarkup() {
    return `
        <div class="tray-top">
            <header class="tray-head">
                <h2>Your labels <span class="count" data-part="count"></span></h2>
                <button type="button" class="btn btn-ghost tray-add" data-action="add" data-part="add">${uiIcon('list')}Add from a list</button>
                <div class="tray-more">
                    <button type="button" class="icon-btn" data-action="menu" data-part="menuButton" aria-label="More" aria-expanded="false">${uiIcon('more')}</button>
                    <div class="tray-menu panel" data-part="menu" hidden>
                        <button type="button" data-action="add">${uiIcon('list')}Add from a list</button>
                        <button type="button" data-action="backup">${uiIcon('download')}Back up</button>
                        <button type="button" data-action="import">${uiIcon('upload')}Import</button>
                        <button type="button" data-action="sync">${uiIcon('sync')}Sync between devices</button>
                        <button type="button" data-action="remove-all">${uiIcon('trash')}Remove all</button>
                    </div>
                </div>
                <button type="button" class="btn btn-primary" data-action="print" data-part="print"></button>
            </header>
            <div class="tray-tools" data-part="tools">
                <div class="search grow">${uiIcon('search')}<input type="search" data-part="search" placeholder="Search your labels" aria-label="Search your labels" autocomplete="off"></div>
                <select data-part="sort" aria-label="Sort by"><option value="newest">Newest</option><option value="name">Name</option></select>
                <button type="button" class="btn btn-ghost" data-action="select-all">Select all</button>
            </div>
            <div class="tray-selection panel" data-part="selection" role="group" aria-label="Selected labels" hidden>
                <div class="tray-selection-head">
                    <strong class="grow" data-part="selected" aria-live="polite"></strong>
                    <button type="button" class="btn btn-sm btn-ghost" data-action="select-all">Select all</button>
                    <button type="button" class="icon-btn" data-action="clear-selection" aria-label="Clear selection" title="Clear selection">${uiIcon('close')}</button>
                </div>
                <div class="tray-selection-actions">
                    <button type="button" class="btn btn-sm" data-action="copies">Copies</button>
                    <button type="button" class="btn btn-sm" data-action="style">Change style</button>
                    <button type="button" class="btn btn-sm" data-action="share">Share as a set</button>
                    <button type="button" class="btn btn-sm" data-action="delete-selected">Delete</button>
                </div>
            </div>
        </div>
        <ul class="tray-list" data-part="list"></ul>
        <p class="hint tray-no-match" data-part="noMatch" hidden>No label matches your search.</p>
        <div class="empty" data-part="empty" hidden>
            <p>Labels you add collect here, ready to print together.</p>
            <button type="button" class="btn" data-action="add">${uiIcon('list')}Add from a list</button>
        </div>
        <div class="empty" data-part="unreadable" hidden>
            <p>Your saved labels could not be read. Download them before you import or remove anything.</p>
            <button type="button" class="btn" data-action="backup">${uiIcon('download')}Download saved data</button>
        </div>`;
}

function initTray() {
    const root = document.getElementById('tray');
    if (!root) return;
    root.innerHTML = _trayMarkup();
    _trayElements = Object.fromEntries([...root.querySelectorAll('[data-part]')].map(element => [element.dataset.part, element]));
    onAction(root, _trayHandlers());

    _trayElements.search.addEventListener('input', event => {
        traySetQuery(event.target.value);
        _trayShowMatches();
        _trayShowSelection();
    });
    _trayElements.sort.addEventListener('change', event => {
        _traySort = event.target.value;
        _traySyncList();
    });
    _trayElements.list.addEventListener('click', event => {
        const check = event.target.closest?.('input[data-role="check"]');
        if (!check) return;
        trayToggle(check.closest('.tray-item').dataset.id, check.checked, { range: event.shiftKey });
        _trayShowSelection();
    });
    root.addEventListener('keydown', event => {
        if (event.key !== 'Escape') return;
        if (!_trayElements.menu.hidden) {
            _trayCloseMenu();
            _trayElements.menuButton.focus();
        } else if (_traySelected.size && !event.target.closest('input[type="search"]')) {
            trayClearSelection();
            _trayShowSelection();
        }
    });
    document.addEventListener('pointerdown', event => {
        if (!event.target.closest?.('.tray-more')) _trayCloseMenu();
    });
    // On small screens the labels are far below the workbench.
    const jump = document.createElement('button');
    jump.type = 'button';
    jump.className = 'btn btn-sm tray-jump';
    jump.addEventListener('click', () => {
        root.scrollIntoView();
        _trayElements.print.focus({ preventScroll: true });
    });
    _trayElements.jump = jump;
    document.getElementById('topbarEnd')?.prepend(jump);

    onStoreChange(kind => {
        if (kind === 'icons') {
            state.tags.forEach(tag => _traySearchText.delete(tag));
            forgetPreviews(state.tags.filter(tag => getCells(tag).some(cell => cell.icons.some(icon => icon && findMyIcon(icon.filename)))));
            _trayRender({ redraw: true });
        } else if (kind === 'editing') {
            _trayMarkEditing();
        } else if (kind === 'tags') {
            _trayRender();
        }
    });
    _trayRender();
}
