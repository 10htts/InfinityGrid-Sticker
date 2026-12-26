// ============================================
// ICON STUDIO
// ============================================
// The full-screen drawing tool. The model and all geometry are in
// studio-shapes.js, tracing and curves in contours.js; this file is the screen:
// painting, pointers, keys, the panel, pictures, the print check and saving.

const STUDIO_DRAFT_KEY = 'infinitygrid_studio_draft';
const STUDIO_OLDER_DRAFT_KEY = 'infinitygrid_studio_draft_older';
const STUDIO_MAX_FILE_BYTES = 20 * 1024 * 1024;
const STUDIO_MAX_PIXELS = 40e6;
// See readPictureColors(). The colours of icons are exact, those of other files hardly ever.
const STUDIO_ICON_COLORS = { same: 1, black: 1 };
const STUDIO_FILE_COLORS = { same: 60, black: 100 };
const STUDIO_NAME_FALLBACK = 'My icon';
const STUDIO_GROUP_FALLBACK = 'My icons';
const STUDIO_COLORS = {
    '#d62828': 'Red', '#f77f00': 'Orange', '#ffd000': 'Yellow', '#2e9e4f': 'Green', '#1f6fd1': 'Blue',
    '#7b3fb5': 'Purple', '#8a5a35': 'Brown', '#8e959e': 'Grey', '#ffffff': 'White', '#1a1a1a': 'Black'
};
const STUDIO_PEN_SIZES = [4.5, 6, 10, 16]; // from the thinnest that prints well
const STUDIO_SLOW_LINES = 40; // ms; slower than this they do not follow the hand

const _studioTools = {
    select: { label: 'Select', key: 'V', icon: '<path d="M6 3.5l12 9-5.4.9 3 5.6-2.6 1.4-3-5.7L6 18.5z"/>' },
    rect: { label: 'Rectangle', key: 'R', icon: '<rect x="4" y="6" width="16" height="12" rx="1.5"/>' },
    ellipse: { label: 'Circle', key: 'C', icon: '<circle cx="12" cy="12" r="8"/>' },
    polygon: { label: 'Polygon or star', key: 'G', icon: '<path d="M8 4.5h8l4 7.5-4 7.5H8L4 12z"/>' },
    line: { label: 'Straight line', key: 'L', icon: '<path d="M5 19L19 5"/>' },
    pen: { label: 'Pen', key: 'P', icon: '<path d="M4 16c3-9 6-9 7-4s3 6 9-4"/>' },
    text: { label: 'Text', key: 'T', icon: '<path d="M5 7V5h14v2M12 5v14M9 19h6"/>' }
};

const _studioIcons = {
    picture: '<rect x="3.5" y="5" width="17" height="14" rx="2"/><path d="M4 16l5-5 4 4 2.5-2.5L20 17M15.5 9h.01"/>',
    mirror: '<path d="M12 3v18" stroke-dasharray="2.5 3"/><path d="M8.5 7v10H3zM15.5 7v10H21z"/>',
    repeat: '<circle cx="12" cy="4.5" r="2"/><circle cx="18.5" cy="15.8" r="2"/><circle cx="5.5" cy="15.8" r="2"/><path d="M8 6.5a7.5 7.5 0 0 0-3.5 5M16 6.5a7.5 7.5 0 0 1 3.5 5M9 19a7.5 7.5 0 0 0 6 0"/>',
    flipX: '<path d="M4 12h16M8 8l-4 4 4 4M16 8l4 4-4 4"/>',
    flipY: '<path d="M12 4v16M8 8l4-4 4 4M8 16l4 4 4-4"/>',
    centre: '<circle cx="12" cy="12" r="3"/><path d="M12 3v4M12 17v4M3 12h4M17 12h4"/>',
    front: '<rect x="4" y="4" width="11" height="11" rx="1.5" fill="currentColor"/><path d="M19 10v9h-9"/>',
    backward: '<rect x="9" y="9" width="11" height="11" rx="1.5"/><path d="M5 14V5h9" />',
    group: '<path d="M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4"/><rect x="8" y="8" width="8" height="8" rx="1"/>',
    ungroup: '<rect x="4" y="4" width="7" height="7" rx="1"/><rect x="13" y="13" width="7" height="7" rx="1"/>',
    points: '<path d="M6.5 16.5C8 9 14 6.5 17.5 7"/><rect x="3.5" y="16" width="4" height="4"/><rect x="16.5" y="5" width="4" height="4"/>',
    magnet: '<path d="M6 4v8a6 6 0 0 0 12 0V4h-4v8a2 2 0 0 1-4 0V4zM6 8h4M14 8h4"/>',
    fit: '<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/>',
    minus: '<path d="M5 12h14"/>',
    nozzle: '<path d="M7 3.5h10V10l-3.5 5h-3L7 10zM4 20h16"/>',
    up: '<path d="M6 15l6-6 6 6"/>',
    help: '<path d="M9 9a3 3 0 1 1 4 2.8c-.7.3-1 .8-1 1.7M12 17h.01"/><circle cx="12" cy="12" r="9"/>'
};

let _studio = null; // everything about the open studio
// Unsaved drawings closed on this page, with the pictures and steps that are not stored.
let _studioKept = [];

function _studioIcon(name) {
    const drawing = _studioIcons[name] || _studioTools[name]?.icon;
    return drawing ? `<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true">${drawing}</svg>` : uiIcon(name);
}

// ============================================
// OPENING AND CLOSING
// ============================================
/**
 * Open the drawing studio. `icon` is a filename to start from: an icon drawn
 * here is edited, any other is copied. onSaved(filename) runs after saving.
 * `draft` is one of _studioDrafts() to go on with.
 */
function openStudio({ icon = null, onSaved = null, draft = null, suggestedName = '' } = {}) {
    if (_studio) return;
    const byKeyboard = Boolean(document.activeElement?.matches(':focus-visible'));
    const own = icon ? findMyIcon(icon) : null;
    const ownShapes = normalizeStudioShapes(own?.shapes);
    const drawing = draft?.drawing || { shapes: ownShapes, imports: {} };
    const details = draft ? _studioDraftDetails(draft.details) : _studioDetailsOf(icon, own, ownShapes.length > 0);
    if (!icon && !draft) details.name = cutText(suggestedName.trim(), 60);

    const dialog = openDialog({
        title: details.filename ? `Edit “${details.name}”` : 'Draw an icon',
        className: 'studio-dialog',
        body: _studioLayoutHtml()
    });
    dialog.element.classList.toggle('is-keyed', byKeyboard);
    const find = selector => dialog.element.querySelector(selector);
    _studio = {
        dialog, onSaved, details, draftId: draft?.id || generateId(),
        work: find('.studio-work'), stage: find('.studio-stage'), paper: find('.studio-paper'), canvas: find('.studio-canvas'),
        overlay: find('.studio-overlay'), panel: find('.studio-panel'), file: find('input[type="file"]'),
        history: draft?.history || createStudioHistory(drawing), drawing, opened: draft ? null : drawing, saved: false,
        selection: new Set(), openGroup: null, points: null,
        tool: 'select', newCut: false, brush: { size: STUDIO_STROKE_WIDTH, color: null }, snap: true, sheetOpen: false,
        view: { scale: 5, x: 0, y: 0, moved: false }, pointers: new Map(), gesture: null, panning: false,
        guides: null, marquee: null, brushAt: null, spots: null, marks: null, lines: null,
        pictures: draft?.pictures || new Map(), repeat: null, simplify: null, covered: 0, frame: 0, checkTimer: 0, draftTimer: 0, busy: ''
    };
    _studioBuildHeader();
    _studioListen();
    _studioFitView();
    _studioRefresh();
    _studioCheckSoon();
    _studio.stage.focus({ preventScroll: true });
    ensureTextFontLoaded().then(() => { _studioTextBoxes.clear(); if (_studio) { _studio.lines = null; _studioRefresh(); } });
    if (icon && !draft && !ownShapes.length) _studioImportIcon(icon);
    if (!draft && ownShapes.length) _studioOfferDraft();
}

/** Name, group and words to start with, and the file to replace when it may be replaced. */
function _studioDetailsOf(filename, own, editable) {
    if (!filename) return { filename: null, name: '', group: '', tags: [], wasShared: false };
    const entry = getIconMetadata(filename);
    const generated = isGeneratedIcon(filename) ? describeGeneratedIcon(filename) : '';
    const wasShared = Boolean(own?.published);
    return {
        filename: editable && !wasShared ? filename : null,
        name: own?.name || generated || entry?.displayName || '',
        group: own?.group || entry?.group || '',
        tags: [...(own?.tags || entry?.tags || [])],
        wasShared
    };
}

function _studioLayoutHtml() {
    const tool = ([name, { label, key }]) => `
        <button type="button" class="icon-btn" data-action="tool" data-tool="${name}" aria-label="${label}" title="${label} (${key})">${_studioIcon(name)}</button>`;
    const view = (action, icon, label) => `
        <button type="button" class="icon-btn" data-action="${action}" aria-label="${label}" title="${label}">${_studioIcon(icon)}</button>`;
    return `
        <div class="studio-tools" role="group" aria-label="Tools">
            ${Object.entries(_studioTools).map(tool).join('')}
            <span class="studio-tools-gap"></span>
            ${view('upload', 'picture', 'Add a picture')}
        </div>
        <div class="studio-work">
            <div class="studio-stage" tabindex="0" role="application" aria-label="Canvas. Arrow keys move the selection, square brackets step through the shapes.">
                <div class="studio-paper"></div>
                <canvas class="studio-canvas"></canvas>
                <svg class="studio-overlay" aria-hidden="true"></svg>
            </div>
            <div class="studio-start" hidden></div>
            <div class="studio-message" role="status"></div>
            <div class="studio-view">
                <div class="studio-nozzle" role="group" aria-label="Nozzle size in millimetres" hidden>
                    <span>Nozzle</span>
                    <div class="segmented">${STUDIO_NOZZLES.map(size => `<button type="button" data-action="nozzle" data-nozzle="${size}">${size}</button>`).join('')}</div>
                    <span>mm</span>
                </div>
                <div class="studio-view-buttons" role="group" aria-label="View">
                    <button type="button" class="icon-btn studio-check" data-action="nozzleLines"
                        title="Show how it prints (N)" aria-label="Check how it prints with the selected nozzle (N)">
                        ${_studioIcon('nozzle')} Check <span class="studio-check-size"></span>
                    </button>
                    ${view('snap', 'magnet', 'Snap to lines and shapes')}
                    ${view('zoomOut', 'minus', 'Zoom out')}
                    ${view('zoomIn', 'add', 'Zoom in')}
                    ${view('fit', 'fit', 'Show the whole icon')}
                    ${view('help', 'help', 'Keyboard and touch help')}
                </div>
            </div>
        </div>
        <div class="studio-side">
            <div class="studio-preview" aria-label="Printed on a label" role="img"></div>
            <div class="studio-panel" role="group" aria-label="Settings of the selection"></div>
        </div>
        <input type="file" accept="image/svg+xml,image/png,image/jpeg,image/webp,.svg" hidden>`;
}

function _studioBuildHeader() {
    const actions = document.createElement('div');
    actions.className = 'studio-header-actions';
    actions.innerHTML = `
        <button type="button" class="icon-btn" data-action="undo" aria-label="Undo" title="Undo (Ctrl+Z)">${uiIcon('undo')}</button>
        <button type="button" class="icon-btn" data-action="redo" aria-label="Redo" title="Redo (Ctrl+Shift+Z)">${uiIcon('redo')}</button>
        <button type="button" class="btn btn-primary" data-action="save">Save</button>`;
    _studio.dialog.element.querySelector('[data-dialog-close]').before(actions);

    const preview = _studio.dialog.element.querySelector('.studio-preview');
    _studio.label = _studioPreviewLabel();
    preview.innerHTML = `
        <div class="studio-preview-large">${renderPlateHtml(_studio.label, '<canvas></canvas>')}</div>
        <div class="studio-preview-real">${renderPlateHtml(_studio.label, '<canvas></canvas>')}<span class="hint">Real size</span></div>`;
}

function _studioListen() {
    const { dialog, stage, file } = _studio;
    onAction(dialog.element, _studioActions);
    dialog.element.addEventListener('input', event => _studioFieldChanged(event, false));
    dialog.element.addEventListener('change', event => _studioFieldChanged(event, true));
    dialog.element.addEventListener('pointerdown', () => dialog.element.classList.remove('is-keyed'));
    dialog.element.addEventListener('keyup', event => { if (event.key === ' ') _studioSetPanning(false); });
    file.addEventListener('change', () => { if (file.files[0]) _studioImportFile(file.files[0]); file.value = ''; });
    dialog.element.addEventListener('dragover', event => {
        event.preventDefault();
        dialog.element.classList.add('is-dropping');
    });
    dialog.element.addEventListener('dragleave', event => {
        if (!dialog.element.contains(event.relatedTarget)) dialog.element.classList.remove('is-dropping');
    });
    dialog.element.addEventListener('drop', event => {
        event.preventDefault();
        dialog.element.classList.remove('is-dropping');
        const dropped = event.dataTransfer?.files[0];
        if (dropped) _studioImportFile(dropped);
    });

    stage.addEventListener('pointerdown', _studioPointerDown);
    stage.addEventListener('pointermove', _studioPointerMove);
    stage.addEventListener('pointerup', _studioPointerUp);
    stage.addEventListener('pointercancel', event => { _studio.pointers.delete(event.pointerId); _studioCancelGesture(); });
    stage.addEventListener('pointerleave', () => _studioShowBrush(null));
    stage.addEventListener('dblclick', event => _studioDoubleClick(_studioEventPoint(event)));
    stage.addEventListener('wheel', _studioWheel, { passive: false });

    const resized = new ResizeObserver(() => {
        if (!_studio) return;
        _studioMakeRoom();
        if (!_studio.view.moved) _studioFitView();
        _studioPaintSoon();
    });
    resized.observe(stage);
    document.addEventListener('keydown', _studioKeyDown);
    document.addEventListener('paste', _studioPaste);
    window.addEventListener('pagehide', _studioWriteDraft);
    window.addEventListener('hashchange', _studioLeave);
    dialog.closed.then(() => {
        resized.disconnect();
        document.removeEventListener('keydown', _studioKeyDown);
        document.removeEventListener('paste', _studioPaste);
        window.removeEventListener('pagehide', _studioWriteDraft);
        window.removeEventListener('hashchange', _studioLeave);
        _studioClosed();
    });
}

/** The browser's back button shows another screen, so the studio and what is on top of it close. */
function _studioLeave() {
    const { element } = _studio.dialog;
    if (!element.open) return;
    const dialogs = [...document.querySelectorAll('dialog[open]')];
    dialogs.slice(dialogs.indexOf(element)).reverse().forEach(dialog => dialog.close());
}

/** Escape and the close button: unsaved work stays as a draft instead of a question. */
function _studioClosed() {
    const { saved, onSaved, draftId, details, history, pictures } = _studio;
    const drawing = _studioLatest();
    const isStored = _studioWriteDraft();
    const isKept = !saved && _studioIsChanged() && drawing.shapes.length > 0;
    clearTimeout(_studio.checkTimer);
    clearTimeout(_studio.draftTimer);
    cancelAnimationFrame(_studio.frame);
    _studio = null;
    if (!isKept) return;
    history.commit(drawing);
    const kept = { id: draftId, savedAt: Date.now(), drawing, details, history, pictures };
    _studioKept = [kept, ..._studioKept.filter(other => other.id !== draftId)].slice(0, 2);
    showNotice(isStored ? 'Your drawing is kept on this device.'
        : 'Your drawing could not be stored. It is only kept until you leave this page.', isStored ? 'info' : 'error', {
        label: 'Continue', run: () => _studioResume(draftId, onSaved)
    });
}

// ============================================
// DRAFTS
// ============================================
// Two unfinished drawings are stored, each with an id: going on with one
// replaces only its own copy, and starting another moves it to second place.
function _studioIsChanged() {
    return _studioLatest() !== _studio.opened;
}

/** The drawing with what is being typed or slid right now, but without half a gesture or an empty text. */
function _studioLatest() {
    const { drawing, history, gesture } = _studio;
    const isWhole = !gesture && drawing.shapes.every(shape => shape.kind !== 'text' || shape.text.trim());
    return isWhole ? drawing : history.present;
}

function _studioDraftSoon() {
    clearTimeout(_studio.draftTimer);
    _studio.draftTimer = setTimeout(_studioWriteDraft, 600);
}

/** Store unsaved changes. Returns false when they could not be stored. */
function _studioWriteDraft() {
    if (!_studio || _studio.saved || !_studioIsChanged()) return true;
    const { shapes } = _studioLatest(), { draftId: id, details } = _studio;
    if (!shapes.length) { _studioForgetDraft(id); return true; }
    const text = JSON.stringify({ id, savedAt: Date.now(), details, shapes: packStudioShapes(fitStudioBudget(shapes).shapes) });
    let older = null;
    try {
        older = localStorage.getItem(STUDIO_OLDER_DRAFT_KEY);
        const other = _studioReadDraft(STUDIO_DRAFT_KEY);
        if (other && other.id !== id) localStorage.setItem(STUDIO_OLDER_DRAFT_KEY, localStorage.getItem(STUDIO_DRAFT_KEY));
        localStorage.setItem(STUDIO_DRAFT_KEY, text);
        return true;
    } catch (error) {
        // The older draft made room for nothing, so it comes back.
        try { if (older) localStorage.setItem(STUDIO_OLDER_DRAFT_KEY, older); } catch (again) { /* storing is not allowed at all */ }
        return false;
    }
}

function _studioReadDraft(key) {
    try {
        const { id, savedAt, details, shapes: stored } = JSON.parse(localStorage.getItem(key)) || {};
        const shapes = normalizeStudioShapes(stored);
        if (!shapes.length) return null;
        return {
            id: typeof id === 'string' && /^[a-z0-9]{1,40}$/.test(id) ? id : 'draft', savedAt: Number.isFinite(savedAt) ? savedAt : 0,
            drawing: { shapes, imports: {} }, details: _studioDraftDetails(details)
        };
    } catch (error) { return null; }
}

/** An icon that was deleted or shared in the meantime is not replaced. */
function _studioDraftDetails(details) {
    const { filename, name, group, tags, wasShared } = details || {};
    const text = value => (typeof value === 'string' ? cutText(value, 60) : '');
    const own = typeof filename === 'string' ? findMyIcon(filename) : null;
    return {
        filename: own && !own.published ? own.filename : null,
        name: text(name), group: text(group), tags: normalizeIconTags(tags), wasShared: wasShared === true || Boolean(own?.published)
    };
}

/** Unfinished drawings, the last one first. */
function _studioDrafts() {
    const drafts = new Map();
    for (const draft of [..._studioKept, _studioReadDraft(STUDIO_DRAFT_KEY), _studioReadDraft(STUDIO_OLDER_DRAFT_KEY)]) {
        // Another tab may have gone on with the same drawing.
        if (draft && !(drafts.get(draft.id)?.savedAt >= draft.savedAt)) drafts.set(draft.id, draft);
    }
    return [...drafts.values()].sort((a, b) => b.savedAt - a.savedAt);
}

function _studioForgetDraft(id) {
    _studioKept = _studioKept.filter(draft => draft.id !== id);
    for (const key of [STUDIO_DRAFT_KEY, STUDIO_OLDER_DRAFT_KEY]) {
        if (_studioReadDraft(key)?.id === id) localStorage.removeItem(key);
    }
}

function _studioOfferDraft() {
    const [draft] = _studioDrafts();
    if (draft) showNotice('You have an unfinished drawing.', 'info', { label: 'Continue it', run: () => _studioResume(draft.id) });
}

/** Go on with an unfinished drawing, in place of the one that is open. */
function _studioResume(id, onSaved = _studio?.onSaved) {
    const draft = _studioDrafts().find(item => item.id === id);
    if (!draft) return;
    if (!_studio) { openStudio({ draft, onSaved }); return; }
    _studio.dialog.closed.then(() => openStudio({ draft, onSaved }));
    _studio.dialog.close();
}

// ============================================
// CHANGES
// ============================================
function _studioSelected() {
    return _studio.drawing.shapes.filter(shape => _studio.selection.has(shape.id));
}

/** Show a drawing without making it a step to undo yet. */
function _studioShow(drawing) {
    _studio.drawing = drawing;
    _studio.marks = null;
    _studioPaintSoon();
}

/** Make what is shown one step that can be undone. */
function _studioCommit(mergeKey = null) {
    const { history, drawing } = _studio;
    _studio.guides = _studio.marquee = null;
    if (drawing === history.present) { _studioPaintSoon(); return; }
    history.commit(drawing, mergeKey);
    _studioChanged();
}

function _studioChanged() {
    _studioDraftSoon();
    _studioRefresh();
    _studioCheckSoon();
}

/** Show the selection changed by change(shape), starting from the last step. */
function _studioPreviewChange(reason, change, ids = _studio.selection) {
    const base = _studio.history.present;
    const changed = new Map(base.shapes.filter(shape => ids.has(shape.id)).map(shape => [shape.id, change(shape)]));
    _studioShow(replaceShapes(base, changed, reason));
}

function _studioChangeSelection(reason, change, mergeKey = null) {
    if (!_studio.selection.size) return;
    _studioPreviewChange(reason, change);
    _studioCommit(mergeKey);
}

/** Whether this many more shapes are too many. Then it also says so. */
function _studioIsFull(shapes = _studio.drawing.shapes, added = 1) {
    if (shapes.length + added <= STUDIO_MAX_SHAPES) return false;
    showNotice(`An icon can have at most ${STUDIO_MAX_SHAPES} shapes. Remove some first.`);
    return true;
}

function _studioAddShapes(shapes, { select = true } = {}) {
    const { drawing } = _studio;
    if (_studioIsFull(drawing.shapes, shapes.length)) { _studioRefresh(); return; }
    const all = [...drawing.shapes, ...shapes], limited = limitStudioColors(all);
    if (limited !== all) showNotice(`An icon can have ${MAX_ICON_COLORS} extra colours, so some became the closest of those.`);
    _studioShow({ ...drawing, shapes: limited });
    if (select) _studio.selection = new Set(shapes.map(shape => shape.id));
    _studio.openGroup = null;
    _studioCommit();
}

function _studioTravel(direction) {
    _studioCancelGesture();
    const groups = new Set(_studioSelected().map(shape => shape.group).filter(Boolean));
    _studio.history[direction]();
    _studioShow(_studio.history.present);
    const { shapes } = _studio.drawing;
    const kept = shapes.filter(shape => _studio.selection.has(shape.id));
    // Reading a picture again replaces its parts, so follow the group instead.
    const chosen = kept.length ? kept : shapes.filter(shape => groups.has(shape.group));
    _studio.selection = new Set(chosen.map(shape => shape.id));
    if (_studio.points && !_studio.drawing.shapes.find(shape => shape.id === _studio.points.id)?.loops) _studio.points = null;
    _studio.points?.keys.clear();
    _studioChanged();
}

function _studioSelect(ids, openGroup = null) {
    _studio.selection = new Set(ids);
    _studio.openGroup = openGroup;
    _studio.points = null;
    _studioRefresh();
}

function _studioSetTool(tool) {
    if (tool !== 'select' && _studioIsFull()) return;
    _studioCancelGesture();
    _studio.tool = tool;
    _studio.newCut = false;
    _studio.points = null;
    if (tool !== 'select') { _studio.selection.clear(); _studio.openGroup = null; }
    _studioRefresh();
}

/** Undo one level of what is going on. False when there is nothing left to leave. */
function _studioEscape() {
    if (_studio.gesture) _studioCancelGesture();
    else if (_studio.tool !== 'select') _studioSetTool('select');
    else if (_studio.points) { _studio.points = null; _studioRefresh(); }
    else if (_studio.openGroup) _studioSelect(_studioGroupIds(_studio.openGroup));
    else if (_studio.selection.size) _studioSelect([]);
    else return false;
    return true;
}

// ============================================
// VIEW
// ============================================
function _studioIsPhone() {
    return matchMedia('(max-width: 720px)').matches;
}

function _studioFitView() {
    const { stage, view } = _studio;
    const width = stage.clientWidth || 400, height = stage.clientHeight || 400;
    // On phones the preview floats above the canvas and the settings below it. There is
    // always room for the settings of the pen, so that the canvas stays where it is.
    const nozzle = _studio.work.querySelector('.studio-nozzle').offsetHeight || 0;
    const [top, bottom, side] = _studioIsPhone() ? [68 + nozzle, Math.max(194, _studio.covered) + 14, 14]
        : [36, 76 + (width < height + 450 ? nozzle : 0), 36]; // elsewhere it is beside the paper
    view.scale = Math.max(1, Math.min(width - 2 * side, height - top - bottom) / 100);
    view.x = (width - 100 * view.scale) / 2;
    view.y = top + (height - top - bottom - 100 * view.scale) / (_studioIsPhone() ? 4 : 2);
    view.moved = false;
}

function _studioZoom(factor, [x, y] = [_studio.stage.clientWidth / 2, _studio.stage.clientHeight / 2]) {
    const { view } = _studio;
    const scale = Math.max(1.5, Math.min(80, view.scale * factor));
    view.x = x - (x - view.x) * scale / view.scale;
    view.y = y - (y - view.y) * scale / view.scale;
    view.scale = scale;
    view.moved = true;
    _studioPaintSoon();
}

function _studioWheel(event) {
    event.preventDefault();
    if (event.shiftKey || (event.deltaX && !event.ctrlKey)) {
        _studio.view.x -= event.deltaX || event.deltaY;
        _studio.view.y -= event.deltaX ? event.deltaY : 0;
        _studio.view.moved = true;
        _studioPaintSoon();
        return;
    }
    const lines = event.deltaMode === 1 ? 16 : 1;
    _studioZoom(Math.exp(-event.deltaY * lines * (event.ctrlKey ? 0.01 : 0.0015)), _studioScreenPoint(event));
}

function _studioScreenPoint(event) {
    const box = _studio.stage.getBoundingClientRect();
    return [event.clientX - box.left, event.clientY - box.top];
}

function _studioToScreen([x, y]) {
    const { view } = _studio;
    return [x * view.scale + view.x, y * view.scale + view.y];
}

function _studioToCanvas([x, y]) {
    const { view } = _studio;
    return [(x - view.x) / view.scale, (y - view.y) / view.scale];
}

function _studioEventPoint(event) {
    return _studioToCanvas(_studioScreenPoint(event));
}

// ============================================
// PAINTING
// ============================================
const _studioScratch = document.createElement('canvas').getContext('2d');
const _studioEdges = new WeakMap();
const _studioTextBoxes = new Map();

function _studioEdge(shape) {
    if (!_studioEdges.has(shape)) _studioEdges.set(shape, new Path2D(shapeEdgePath(shape)));
    return _studioEdges.get(shape);
}

/** Where the ink of a text is when written at 100 px at the origin. */
function _studioTextBox(text) {
    if (!text.trim()) return { x: 0, y: -70, width: 50, height: 70 };
    if (!_studioTextBoxes.has(text)) {
        _studioScratch.font = `${TEXT_FONT_WEIGHT} 100px ${TEXT_FONT_FAMILY}`;
        const metrics = _studioScratch.measureText(text);
        _studioTextBoxes.set(text, {
            x: -metrics.actualBoundingBoxLeft, y: -metrics.actualBoundingBoxAscent,
            width: Math.max(1, metrics.actualBoundingBoxLeft + metrics.actualBoundingBoxRight),
            height: Math.max(1, metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent)
        });
    }
    return _studioTextBoxes.get(text);
}

/** Paint a shape in its colour or else in `ink`, or erase with it. The context's unit is the canvas unit. */
function _studioPaintShape(ctx, shape, ink = '#000') {
    ctx.save();
    ctx.globalCompositeOperation = shape.cut ? 'destination-out' : 'source-over';
    ctx.fillStyle = ctx.strokeStyle = shape.color || ink;
    ctx.lineJoin = 'round';
    ctx.translate(shape.x, shape.y);
    ctx.rotate(shape.rotation * Math.PI / 180);
    ctx.scale(shape.flipX ? -1 : 1, shape.flipY ? -1 : 1);
    if (shape.kind === 'text') {
        const box = _studioTextBox(shape.text);
        const sx = shape.w / box.width, sy = shape.h / box.height;
        ctx.scale(sx, sy);
        ctx.translate(-box.x - box.width / 2, -box.y - box.height / 2);
        ctx.font = `${TEXT_FONT_WEIGHT} 100px ${TEXT_FONT_FAMILY}`;
        ctx.fillText(shape.text, 0, 0);
        if (shape.grow) { ctx.lineWidth = shape.grow / Math.sqrt(sx * sy); ctx.strokeText(shape.text, 0, 0); }
    } else {
        const edge = _studioEdge(shape);
        if (shape.kind === 'stroke') {
            ctx.lineCap = shape.round ? 'round' : 'butt';
            ctx.lineWidth = shape.thickness + shape.grow;
            ctx.stroke(edge);
        } else if (shape.line) {
            // Twice as wide and clipped, so the line stays inside the shape's size.
            ctx.clip(edge);
            ctx.lineJoin = 'miter';
            ctx.lineWidth = 2 * shape.line;
            ctx.stroke(edge);
        } else {
            ctx.fill(edge, 'evenodd');
            if (shape.grow) { ctx.lineWidth = shape.grow; ctx.stroke(edge); }
        }
    }
    ctx.restore();
}

/** The shapes on their own, `px` pixels per unit, with `margin` units around the canvas. */
function _studioRaster(shapes, px, margin = 0, ink = '#000') {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = Math.round((100 + 2 * margin) * px);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.setTransform(px, 0, 0, px, margin * px, margin * px);
    ctx.beginPath();
    ctx.rect(0, 0, 100, 100);
    ctx.clip();
    shapes.forEach(shape => _studioPaintShape(ctx, shape, ink));
    return canvas;
}

/** How much of every pixel these shapes cover, ready for traceField(). */
function _studioField(shapes, px) {
    const canvas = _studioRaster(shapes, px), size = canvas.width;
    const { data } = canvas.getContext('2d').getImageData(0, 0, size, size);
    const w = size + 2, field = new Float32Array(w * w);
    for (let y = 0, i = 3; y < size; y++) {
        for (let x = 0; x < size; x++, i += 4) field[(y + 1) * w + x + 1] = data[i] / 255;
    }
    return { field, w, h: w };
}

function _studioPictureOf(shapes, px = 1.6) {
    return _studioRaster(shapes, px).toDataURL();
}

function _studioPaintSoon() {
    if (_studio && !_studio.frame) _studio.frame = requestAnimationFrame(_studioPaint);
}

function _studioPaint() {
    if (!_studio) return;
    _studio.frame = 0;
    const { stage, canvas, paper, view, drawing, marks } = _studio;
    const ratio = Math.min(3, devicePixelRatio || 1);
    const width = Math.round(stage.clientWidth * ratio), height = Math.round(stage.clientHeight * ratio);
    if (!width || !height) return;
    if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
    const side = 100 * view.scale;
    Object.assign(paper.style, { left: `${view.x}px`, top: `${view.y}px`, width: `${side}px`, height: `${side}px` });
    paper.classList.toggle('is-light', isLightOnWhite(getStudioColors(drawing.shapes)));

    const ctx = canvas.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.setTransform(ratio * view.scale, 0, 0, ratio * view.scale, ratio * view.x, ratio * view.y);
    drawing.shapes.forEach(shape => _studioPaintShape(ctx, shape));
    const lines = _studioLines();
    // What is not printed shows only faintly: all outside the paper, and between the lines of the nozzle.
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = 'rgb(0 0 0 / 80%)';
    ctx.beginPath();
    const [left, top] = _studioToCanvas([0, 0]), [right, bottom] = _studioToCanvas([stage.clientWidth, stage.clientHeight]);
    ctx.rect(left, top, right - left, bottom - top);
    if (!lines) ctx.rect(0, 0, 100, 100);
    ctx.fill('evenodd');
    ctx.globalCompositeOperation = 'source-over';
    lines?.layers.forEach(layer => _studioPaintLines(ctx, layer));
    if (marks) ctx.drawImage(marks.canvas, -marks.margin, -marks.margin, marks.size, marks.size);

    _studio.overlay.innerHTML = _studioOverlayHtml();
    _studioPaintPreview();
}

// ---------- The lines of the nozzle ----------
function _studioNozzle() {
    const { nozzle } = state.settings;
    return STUDIO_NOZZLES.includes(nozzle) ? nozzle : DEFAULT_SETTINGS.nozzle;
}

/** What the nozzle makes of the drawing, or null while that is off or too slow to follow a change. */
function _studioLines() {
    const { drawing, history, lines } = _studio, nozzle = _studioNozzle();
    if (!state.settings.nozzleLines || !drawing.shapes.length) return null;
    if (lines?.drawing === drawing && lines.nozzle === nozzle) return lines;
    if (lines?.time > STUDIO_SLOW_LINES && drawing !== history.present) return null;
    const start = performance.now(), layers = _studioTraceLines(drawing.shapes, nozzle / STUDIO_MM_PER_UNIT);
    _studio.lines = { drawing, nozzle, layers, time: performance.now() - start };
    return _studio.lines;
}

/** The first line around every colour, because each is printed on its own. */
function _studioTraceLines(shapes, width) {
    const px = 4;
    const pathOf = loops => new Path2D(loops.map(loop => `M${loop.map(([x, y]) => `${x / px} ${y / px}`).join('L')}Z`).join(''));
    return [undefined, ...getStudioColors(shapes)].filter(color => shapes.some(shape => !shape.cut && shape.color === color)).map(color => {
        // What lies over a colour takes that part of it away.
        const own = shapes.map(shape => (shape.cut || shape.color === color ? shape : { ...shape, cut: true }));
        const { printed, inner } = traceNozzle(_studioField(own, px), width * px);
        return { color, printed: pathOf(printed), inner: pathOf(inner), film: pathOf([...printed, ...inner]) };
    });
}

function _studioPaintLines(ctx, { color = '#000', printed, inner, film }) {
    const style = getComputedStyle(_studio.dialog.element);
    // First the drawing as it prints, then its outer line, thin enough to see the drawing through.
    ctx.fillStyle = color;
    ctx.fill(printed, 'evenodd');
    ctx.fillStyle = style.getPropertyValue('--studio-film').trim();
    ctx.fill(film, 'evenodd');
    // Both sides of the line, equally thin at every zoom.
    ctx.strokeStyle = style.getPropertyValue('--studio-line').trim();
    ctx.lineWidth = 1.5 / _studio.view.scale;
    ctx.stroke(printed);
    ctx.stroke(inner);
}

function _studioShowLines(changes) {
    updateSettings(changes);
    _studioRefresh();
    if (!_studio.view.moved) _studioFitView();
    _studioCheck();
}

// ---------- The drawing on a label ----------
/** One label like the person's own: their latest colours. */
function _studioPreviewLabel() {
    const { contentColor, backgroundColor } = state.tags[0] || {};
    return withPrintColors(normalizeTag({ size: '1u', leftLayout: '1', rightLayout: '1', texts: ['M3'], contentColor, backgroundColor }));
}

function _studioPaintPreview() {
    const { label, drawing, dialog } = _studio;
    const { width, height } = getLabelSize(label);
    const [iconSlot, textSlot] = layoutLabel(label);
    const icon = _studioRaster(drawing.shapes, 2.4, 0, label.contentColor);
    for (const canvas of dialog.element.querySelectorAll('.studio-preview canvas')) {
        const px = Math.max(3, canvas.clientWidth / width) * Math.min(3, devicePixelRatio || 1);
        canvas.width = Math.round(width * px);
        canvas.height = Math.round(height * px);
        const ctx = canvas.getContext('2d');
        ctx.scale(px, px);
        ctx.fillStyle = label.backgroundColor;
        ctx.fillRect(0, 0, width, height);
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(icon, iconSlot.x, iconSlot.y, iconSlot.w, iconSlot.h);
        const { fontSize, x, y } = fitText('M3', textSlot, 'center');
        ctx.font = `${TEXT_FONT_WEIGHT} ${fontSize * SVG_TEXT_SCALE}px ${TEXT_FONT_FAMILY}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = label.contentColor;
        ctx.fillText('M3', x, y);
    }
}

// ---------- Selection, handles and guides ----------
/** The box the handles sit on: turned with a single shape, upright around several. */
function _studioFrameBox() {
    const selected = _studioSelected();
    if (!selected.length) return null;
    if (selected.length === 1) {
        const [shape] = selected;
        return { shape, x: shape.x, y: shape.y, w: shape.w, h: shape.h, rotation: shape.rotation };
    }
    const box = joinBounds(selected);
    return {
        shape: null, x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2,
        w: box.right - box.left, h: box.bottom - box.top, rotation: 0
    };
}

function _studioIsPlainLine(shape) {
    return shape?.kind === 'stroke' && !shape.closed && shape.loops[0].length === 2 && shape.loops[0].every(knot => knot.length === 2);
}

function _studioFramePoint(frame, hx, hy) {
    const [x, y] = rotatePoint([hx * frame.w / 2, hy * frame.h / 2], frame.rotation);
    return [frame.x + x, frame.y + y];
}

/** What can be grabbed around the selection, as [{ type, at, screen }]. */
function _studioHandles() {
    const frame = _studio.tool === 'select' && !_studio.points ? _studioFrameBox() : null;
    if (!frame) return [];
    if (_studioIsPlainLine(frame.shape)) {
        return [0, 1].map(index => ({
            type: 'end', at: `0:${index}`, screen: _studioToScreen(shapeToCanvas(frame.shape, frame.shape.loops[0][index]))
        }));
    }
    const { scale } = _studio.view;
    const stretch = frame.shape || _studioSelected().every(canStretch);
    const handles = [];
    for (const [hx, hy] of [[0, -1], [1, 0], [0, 1], [-1, 0], [-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        const isSide = !hx || !hy;
        // Sides give way to corners when there is no room for both.
        if (isSide && (!stretch || (hx ? frame.h : frame.w) * scale < 48)) continue;
        handles.push({ type: 'resize', at: [hx, hy], screen: _studioToScreen(_studioFramePoint(frame, hx, hy)) });
    }
    const [x, y] = _studioToScreen(_studioFramePoint(frame, 0, -1));
    const [dx, dy] = rotatePoint([0, -30], frame.rotation);
    handles.push({ type: 'rotate', at: null, screen: [x + dx, y + dy], from: [x, y] });
    return handles;
}

function _studioOverlayHtml() {
    const { drawing, selection, points, view, guides, marquee, brushAt, stage } = _studio;
    const n = value => Number(value.toFixed(2));
    const edge = (shape, className) => {
        const [a, b, c, d, e, f] = multiplyMatrices([view.scale, 0, 0, view.scale, view.x, view.y], shapeMatrix({ ...shape, w: 1, h: 1 }));
        const path = shape.kind === 'text' ? shapeEdgePath({ ...shape, kind: 'rect' }) : shapeEdgePath(shape);
        return `<path class="${className}" d="${path}" transform="matrix(${[a, b, c, d, e, f].map(n).join(' ')})"/>`;
    };
    let html = drawing.shapes.filter(shape => shape.cut && !selection.has(shape.id)).map(shape => edge(shape, 'studio-hole-edge')).join('');

    const selected = _studioSelected();
    if (points) html += _studioPointsHtml(selected[0], edge, n);
    else if (selected.length) {
        if (selected.length <= 40) html += selected.map(shape => edge(shape, shape.cut ? 'studio-hole-edge is-selected' : 'studio-edge')).join('');
        const frame = _studioFrameBox(), handles = _studioHandles();
        if (!_studioIsPlainLine(frame.shape)) {
            const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([hx, hy]) => _studioToScreen(_studioFramePoint(frame, hx, hy)).map(n).join(' '));
            html += `<path class="studio-frame" d="M${corners.join('L')}Z"/>`;
        }
        for (const { type, at, screen: [x, y], from } of handles) {
            if (type === 'rotate') html += `<path class="studio-frame" d="M${from.map(n).join(' ')}L${n(x)} ${n(y)}"/>`;
            const isSide = type === 'resize' && (!at[0] || !at[1]);
            html += isSide
                ? `<rect class="studio-handle" x="-3.5" y="-8" width="7" height="16" rx="3.5" transform="translate(${n(x)} ${n(y)}) rotate(${n(frame.rotation + (at[0] ? 0 : 90))})"/>`
                : `<circle class="studio-handle" cx="${n(x)}" cy="${n(y)}" r="${type === 'rotate' ? 6 : 6.5}"/>`;
        }
    }
    if (guides?.x != null) { const [x] = _studioToScreen([guides.x, 0]); html += `<path class="studio-guide" d="M${n(x)} 0V${stage.clientHeight}"/>`; }
    if (guides?.y != null) { const [, y] = _studioToScreen([0, guides.y]); html += `<path class="studio-guide" d="M0 ${n(y)}H${stage.clientWidth}"/>`; }
    if (marquee) {
        const [x, y] = _studioToScreen([marquee.left, marquee.top]);
        html += `<rect class="studio-marquee" x="${n(x)}" y="${n(y)}" width="${n((marquee.right - marquee.left) * view.scale)}" height="${n((marquee.bottom - marquee.top) * view.scale)}"/>`;
    }
    if (brushAt && _studioHasSize()) {
        const { size, color } = _studio.brush, r = n(size * view.scale / 2);
        const fill = _studio.newCut ? 'none' : color || '#000';
        html += `<circle class="studio-brush" cx="${n(brushAt[0])}" cy="${n(brushAt[1])}" r="${r}" fill="${fill}"/>`;
    }
    return html;
}

/** Whether the tool in hand draws with the chosen size. */
function _studioHasSize() {
    return ['pen', 'line'].includes(_studio.tool);
}

/** Where to show how large the pen is; null for nowhere. */
function _studioShowBrush(screen) {
    if (!_studio) return;
    _studio.brushAt = screen;
    if (_studioHasSize() && !_studio.frame) _studio.overlay.innerHTML = _studioOverlayHtml();
}

function _studioPointsHtml(shape, edge, n) {
    const { keys } = _studio.points;
    let html = edge(shape, 'studio-edge');
    const dots = [];
    shape.loops.forEach((knots, loop) => knots.forEach((knot, index) => {
        const chosen = keys.has(`${loop}:${index}`);
        const [x, y] = _studioToScreen(shapeToCanvas(shape, knot)).map(n);
        dots.push(isSmoothPoint(knot)
            ? `<circle class="studio-point${chosen ? ' is-chosen' : ''}" cx="${x}" cy="${y}" r="5"/>`
            : `<rect class="studio-point${chosen ? ' is-chosen' : ''}" x="${x - 4.5}" y="${y - 4.5}" width="9" height="9"/>`);
    }));
    for (const handle of _studioCurveHandles(shape)) {
        const [x, y] = handle.screen.map(n);
        html += `<path class="studio-frame" d="M${handle.from.map(n).join(' ')}L${x} ${y}"/><circle class="studio-curve-handle" cx="${x}" cy="${y}" r="4.5"/>`;
    }
    return html + dots.join('');
}

/** The curve handles of the one chosen point. */
function _studioCurveHandles(shape) {
    const { keys } = _studio.points;
    if (keys.size !== 1) return [];
    const [key] = keys, knot = getPoint(shape, key);
    if (!knot || knot.length < 6) return [];
    const from = _studioToScreen(shapeToCanvas(shape, knot));
    return [['in', knot[2], knot[3]], ['out', knot[4], knot[5]]].filter(([, x, y]) => x || y)
        .map(([side, x, y]) => ({ side, key, from, screen: _studioToScreen(shapeToCanvas(shape, [knot[0] + x, knot[1] + y])) }));
}

// ============================================
// FINDING WHAT WAS CLICKED
// ============================================
/** The topmost shape within `reach` units of a point; hollow shapes also count inside. */
function _studioHit(point, reach, shapes = _studio.drawing.shapes) {
    const topDown = [...shapes].reverse();
    return topDown.find(shape => _studioTouches(shape, canvasToShape(shape, point), reach))
        || topDown.filter(shape => _studioIsInside(shape, canvasToShape(shape, point))).sort((a, b) => a.w * a.h - b.w * b.h)[0]
        || null;
}

function _studioTouches(shape, [x, y], reach) {
    if (shape.kind === 'text') return Math.abs(x) <= shape.w / 2 + reach && Math.abs(y) <= shape.h / 2 + reach;
    const edge = _studioEdge(shape), ctx = _studioScratch;
    ctx.lineWidth = Math.max(2 * reach, shape.kind === 'stroke' ? shape.thickness : 0, 2 * (shape.line || 0));
    if (ctx.isPointInStroke(edge, x, y)) return true;
    return shape.kind !== 'stroke' && !shape.line && ctx.isPointInPath(edge, x, y, 'evenodd');
}

function _studioIsInside(shape, [x, y]) {
    if (shape.loops) return hasClosedLoops(shape) && shape.loops.some(knots => pointInLoop([x, y], sampleKnots(knots)));
    return _studioScratch.isPointInPath(_studioEdge(shape), x, y);
}

function _studioNearest(items, [x, y], reach) {
    let best = null, distance = reach;
    for (const item of items) {
        const length = Math.hypot(item.screen[0] - x, item.screen[1] - y);
        if (length <= distance) { distance = length; best = item; }
    }
    return best;
}

function _studioGroupIds(group) {
    return _studio.drawing.shapes.filter(shape => shape.group === group).map(shape => shape.id);
}

/** A click takes the whole group, unless that group is open. */
function _studioIdsFor(shape) {
    return shape.group && shape.group !== _studio.openGroup ? _studioGroupIds(shape.group) : [shape.id];
}

// ============================================
// POINTERS
// ============================================
// A gesture is { move(point, event), end(moved), cancel? }. move() starts once
// the pointer has really moved; everything is shown live and becomes one step.

function _studioPointerDown(event) {
    const { stage, pointers } = _studio;
    try { stage.setPointerCapture(event.pointerId); } catch (error) { /* the pointer is already gone */ }
    const screen = _studioScreenPoint(event);
    pointers.set(event.pointerId, screen);
    if (pointers.size === 2) {
        _studioCancelGesture();
        _studio.gesture = { pinch: true, start: screen, moved: true };
        return;
    }
    if (pointers.size > 2 || ![0, 1].includes(event.button)) return;
    if (event.button === 1) event.preventDefault();
    const gesture = event.button === 1 || _studio.panning ? _studioPanGesture(screen) : _studioStartGesture(event, _studioToCanvas(screen), screen);
    _studio.gesture = gesture && { ...gesture, start: screen, slack: event.pointerType === 'mouse' ? 3 : 8, moved: false };
    _studioPaintSoon();
}

function _studioPointerMove(event) {
    const { gesture, pointers } = _studio;
    const screen = _studioScreenPoint(event);
    _studioShowBrush(screen);
    if (!pointers.has(event.pointerId)) { _studioHover(screen); return; }
    if (gesture?.pinch) { _studioPinch(event.pointerId, screen); return; }
    pointers.set(event.pointerId, screen);
    if (!gesture) return;
    if (!gesture.moved && Math.hypot(screen[0] - gesture.start[0], screen[1] - gesture.start[1]) < gesture.slack) return;
    gesture.moved = true;
    gesture.move(_studioToCanvas(screen), event, screen);
}

function _studioPointerUp(event) {
    const { gesture, pointers } = _studio;
    pointers.delete(event.pointerId);
    if (gesture?.pinch) {
        // The finger that stays down must not start to draw.
        if (!pointers.size) _studio.gesture = null;
        return;
    }
    if (!gesture || pointers.size) return;
    _studio.gesture = null;
    gesture.end(gesture.moved);
}

function _studioCancelGesture() {
    const { gesture } = _studio;
    if (!gesture) return;
    _studio.gesture = null;
    _studio.guides = _studio.marquee = null;
    if (gesture.pinch) return;
    gesture.cancel?.();
    _studioShow(_studio.history.present);
}

function _studioPinch(id, screen) {
    const { pointers, view } = _studio;
    const other = [...pointers].find(([pointer]) => pointer !== id)?.[1];
    const before = pointers.get(id);
    pointers.set(id, screen);
    if (!other) return;
    const spread = (a, b) => Math.max(20, Math.hypot(a[0] - b[0], a[1] - b[1]));
    view.x += (screen[0] - before[0]) / 2;
    view.y += (screen[1] - before[1]) / 2;
    _studioZoom(spread(screen, other) / spread(before, other), [(screen[0] + other[0]) / 2, (screen[1] + other[1]) / 2]);
}

function _studioHover(screen) {
    _studio.stage.style.cursor = _studioCursor(screen);
}

function _studioCursor(screen) {
    if (_studio.panning) return 'grab';
    if (_studio.tool !== 'select') return 'crosshair';
    if (_studio.points) return '';
    const handle = _studioNearest(_studioHandles(), screen, 11);
    if (handle?.type === 'rotate') return 'grab';
    if (handle?.type === 'end') return 'move';
    if (handle) {
        const angle = Math.atan2(handle.at[1], handle.at[0]) * 180 / Math.PI + _studioFrameBox().rotation;
        return ['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize'][((Math.round(angle / 45) % 4) + 4) % 4];
    }
    return _studioHit(_studioToCanvas(screen), 4 / _studio.view.scale) ? 'move' : '';
}

function _studioStartGesture(event, point, screen) {
    const touch = event.pointerType !== 'mouse';
    if (_studio.tool === 'pen') return _studioPenGesture(point);
    if (_studio.tool !== 'select') return _studioDrawGesture(point);
    if (_studio.points) return _studioPointGesture(event, point, screen, touch);
    const handle = _studioNearest(_studioHandles(), screen, touch ? 24 : 11);
    if (handle?.type === 'rotate') return _studioRotateGesture(point);
    if (handle?.type === 'end') return _studioDragPointGesture(point, _studioSelected()[0], handle.at);
    if (handle) return _studioResizeGesture(point, handle.at);

    const hit = _studioHit(point, (touch ? 12 : 4) / _studio.view.scale);
    if (!hit) return _studioMarqueeGesture(point, event.shiftKey);
    if (hit.group !== _studio.openGroup) _studio.openGroup = null;
    const ids = _studioIdsFor(hit), before = new Set(_studio.selection);
    const wasSelected = ids.every(id => before.has(id));
    if (!wasSelected) {
        _studio.selection = new Set(event.shiftKey ? [...before, ...ids] : ids);
        _studioRefresh();
    }
    return _studioMoveGesture(point, () => {
        if (!wasSelected) return;
        if (event.shiftKey) _studioSelect([...before].filter(id => !ids.includes(id)), _studio.openGroup);
        // A second click on a group reaches the part under the pointer.
        else if (hit.group && before.size === ids.length) _studioSelect([hit.id], hit.group);
        else _studioSelect(ids, _studio.openGroup);
    });
}

function _studioPanGesture(start) {
    const { view } = _studio, from = { ...view };
    return {
        move(point, event, screen) {
            Object.assign(view, { x: from.x + screen[0] - start[0], y: from.y + screen[1] - start[1], moved: true });
            _studioPaintSoon();
        },
        end() {}
    };
}

/** Snapping for one gesture: shifts by axis, and the lines to show. */
function _studioSnapper(movingIds) {
    const lines = collectSnapLines(_studio.drawing.shapes.filter(shape => !movingIds.has(shape.id)));
    return (event, values) => {
        _studio.guides = null;
        if (!_studio.snap || event.altKey) return [0, 0];
        const reach = 7 / _studio.view.scale;
        const [x, y] = ['x', 'y'].map(axis => snapToLines(values[axis], lines[axis], reach));
        _studio.guides = { x: x.line, y: y.line };
        return [x.shift, y.shift];
    };
}

function _studioSnapPoint(snap, event, [x, y], [useX, useY] = [true, true]) {
    const [dx, dy] = snap(event, { x: useX ? [x] : [], y: useY ? [y] : [] });
    return [x + dx, y + dy];
}

function _studioMoveGesture(start, onClick) {
    const box = joinBounds(_studioSelected());
    const snap = _studioSnapper(_studio.selection);
    return {
        move(point, event) {
            let dx = point[0] - start[0], dy = point[1] - start[1];
            if (event.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
            const [sx, sy] = snap(event, {
                x: [box.left + dx, (box.left + box.right) / 2 + dx, box.right + dx],
                y: [box.top + dy, (box.top + box.bottom) / 2 + dy, box.bottom + dy]
            });
            _studioPreviewChange('place', shape => moveShape(shape, dx + sx, dy + sy));
        },
        end(moved) { if (moved) _studioCommit(); else onClick(); }
    };
}

function _studioResizeGesture(start, at) {
    const frame = _studioFrameBox(), grabbed = _studioFramePoint(frame, ...at);
    const fixed = _studioFramePoint(frame, -at[0], -at[1]);
    const snap = _studioSnapper(_studio.selection), isUpright = frame.rotation % 180 === 0;
    // Lines only become thicker when both directions grow.
    const largest = largestScale(_studioSelected(), at[0] && at[1] ? undefined : ['w', 'h']);
    return {
        move(point, event) {
            let target = [point[0] - start[0] + grabbed[0], point[1] - start[1] + grabbed[1]];
            target = isUpright ? _studioSnapPoint(snap, event, target, at) : target;
            if (frame.shape) {
                const proportional = keepsProportions(frame.shape) !== event.shiftKey;
                _studioPreviewChange('place', shape => resizeShape(shape, at, target, proportional));
                return;
            }
            const scales = [0, 1].map(axis => (at[axis]
                ? Math.max(0.02, Math.min(largest, (target[axis] - fixed[axis]) / (grabbed[axis] - fixed[axis]))) : 1));
            const same = Math.max(...scales);
            const [sx, sy] = at[0] && at[1] ? [same, same] : scales;
            const anchor = [at[0] ? fixed[0] : frame.x, at[1] ? fixed[1] : frame.y];
            _studioPreviewChange('place', shape => scaleShape(shape, sx, sy, anchor));
        },
        end: () => _studioCommit()
    };
}

function _studioRotateGesture(start) {
    const frame = _studioFrameBox(), centre = [frame.x, frame.y];
    const angleOf = ([x, y]) => Math.atan2(y - centre[1], x - centre[0]) * 180 / Math.PI;
    return {
        move(point, event) {
            let angle = frame.rotation + angleOf(point) - angleOf(start);
            const nearest = Math.round(angle / 45) * 45;
            if (event.shiftKey) angle = Math.round(angle / 15) * 15;
            else if (_studio.snap && !event.altKey && Math.abs(angle - nearest) < 4) angle = nearest;
            _studioPreviewChange('place', shape => rotateShape(shape, angle - frame.rotation, centre));
        },
        end: () => _studioCommit()
    };
}

function _studioMarqueeGesture(start, add) {
    const before = add ? [..._studio.selection] : [];
    return {
        move(point) {
            const box = boundsOfPoints([start, point]);
            const inside = _studio.drawing.shapes.filter(shape => {
                const { left, top, right, bottom } = shapeBounds(shape);
                return right > box.left && left < box.right && bottom > box.top && top < box.bottom;
            });
            _studio.marquee = box;
            _studio.openGroup = null;
            _studio.selection = new Set([...before, ...inside.flatMap(_studioIdsFor)]);
            _studioPaintSoon();
        },
        end(moved) {
            _studio.marquee = null;
            _studioSelect(moved || add ? [..._studio.selection] : []);
        },
        cancel() { _studioSelect(before); }
    };
}

// ---------- Drawing ----------
/** What every new shape gets from the settings of the tools. */
function _studioNewLook() {
    const { newCut: cut, brush: { color } } = _studio;
    return { cut, ...(color && !cut && { color }) };
}

/** A new shape between two corners. Regular shapes stay regular; `even` evens out the others. */
function _studioShapeBetween(tool, [ax, ay], [bx, by], even) {
    const look = _studioNewLook();
    if (tool === 'line') {
        if (even) {
            const length = Math.hypot(bx - ax, by - ay), angle = Math.round(Math.atan2(by - ay, bx - ax) / (Math.PI / 4)) * Math.PI / 4;
            [bx, by] = [ax + length * Math.cos(angle), ay + length * Math.sin(angle)];
        }
        return shapeFromLoops('stroke', [[[ax, ay], [bx, by]]], { ...look, thickness: _studio.brush.size });
    }
    let w = Math.max(1, Math.abs(bx - ax)), h = Math.max(1, Math.abs(by - ay));
    const aspect = _studioNaturalAspect(tool);
    if (aspect) { h = Math.max(h, w / aspect); w = h * aspect; } else if (even) w = h = Math.max(w, h);
    return createStudioShape(tool, { ...look, w, h, x: ax + Math.sign(bx - ax || 1) * w / 2, y: ay + Math.sign(by - ay || 1) * h / 2 });
}

/** Width / height of a new shape, or null when any will do. */
function _studioNaturalAspect(tool) {
    if (tool === 'polygon') return polygonCorners(6, 0).aspect;
    if (tool === 'text') { const box = _studioTextBox(STUDIO_KINDS.text.fields.text); return box.width / box.height; }
    return null;
}

function _studioDefaultShape(tool, [x, y]) {
    const { size } = _studio.brush;
    if (tool === 'pen') return createStudioShape('ellipse', { ..._studioNewLook(), x, y, w: size, h: size });
    if (tool === 'line') return _studioShapeBetween('line', [x - 20, y], [x + 20, y]);
    const h = tool === 'rect' ? 24 : tool === 'text' ? 28 : 36, w = tool === 'text' ? 28 * _studioNaturalAspect('text') : 36;
    return { ..._studioShapeBetween(tool, [x - w / 2, y - h / 2], [x + w / 2, y + h / 2]), x, y };
}

function _studioDrawGesture(start) {
    const { tool } = _studio, snap = _studioSnapper(new Set());
    let from = null, shape = null;
    return {
        move(point, event) {
            from ||= _studioSnapPoint(snap, event, start);
            shape = _studioShapeBetween(tool, from, _studioSnapPoint(snap, event, point), event.shiftKey);
            _studioShowNew(shape);
        },
        end(moved) { _studioFinishDrawing(moved ? shape : _studioDefaultShape(tool, start)); }
    };
}

function _studioPenGesture(start) {
    const points = [start], look = { ..._studioNewLook(), thickness: _studio.brush.size };
    return {
        move(point, event) {
            const events = event.getCoalescedEvents?.() || [];
            points.push(...(events.length ? events.map(_studioEventPoint) : [point]));
            _studioShowNew(shapeFromLoops('stroke', [points.map(([x, y]) => [x, y])], look));
        },
        end(moved) {
            const drawn = moved && fitPenStroke(points);
            _studioFinishDrawing(drawn
                ? shapeFromLoops('stroke', [drawn.knots], { ...look, closed: drawn.closed })
                : _studioDefaultShape('pen', start));
        }
    };
}

function _studioShowNew(shape) {
    const { present } = _studio.history;
    _studioShow({ ...present, shapes: [...present.shapes, shape] });
}

function _studioFinishDrawing(shape) {
    _studio.drawing = _studio.history.present;
    // Few drawings are one line, so the pen stays in hand.
    if (_studio.tool === 'pen') { _studioAddShapes([shape], { select: false }); return; }
    _studio.tool = 'select';
    _studio.newCut = false;
    _studioAddShapes([shape]);
    if (shape.kind === 'text') _studio.panel.querySelector('[data-field="text"]')?.select();
}

// ---------- Points ----------
function _studioPointGesture(event, point, screen, touch) {
    const { points } = _studio, [shape] = _studioSelected();
    const handle = _studioNearest(_studioCurveHandles(shape), screen, touch ? 20 : 9);
    if (handle) {
        return {
            move: place => _studioPreviewChange('edit', item => movePointHandle(item, handle.key, handle.side, place)),
            end: () => _studioCommit()
        };
    }
    const dots = shape.loops.flatMap((knots, loop) => knots.map((knot, index) =>
        ({ key: `${loop}:${index}`, screen: _studioToScreen(shapeToCanvas(shape, knot)) })));
    const dot = _studioNearest(dots, screen, touch ? 22 : 10);
    if (dot) {
        const wasChosen = points.keys.has(dot.key);
        if (event.shiftKey && wasChosen) points.keys.delete(dot.key);
        else if (event.shiftKey) points.keys.add(dot.key);
        else if (!wasChosen) points.keys = new Set([dot.key]);
        _studioRenderPanel();
        return _studioDragPointGesture(point, shape, dot.key, () => {
            if (wasChosen && !event.shiftKey) points.keys = new Set([dot.key]);
            _studioRefresh();
        });
    }
    const nearest = nearestOnOutline(shape, canvasToShape(shape, point));
    if (nearest.distance * _studio.view.scale <= (touch ? 14 : 8)) {
        const added = insertPoint(shape, nearest);
        points.keys = new Set([added.key]);
        const base = replaceShapes(_studio.history.present, new Map([[shape.id, added.shape]]), 'edit');
        _studioShow(base);
        return _studioDragPointGesture(point, added.shape, added.key, () => _studioCommit(), base);
    }
    return _studioPointMarquee(shape, point, event.shiftKey);
}

/** Drag the chosen points, or one end of a line. */
function _studioDragPointGesture(start, shape, key, onClick = () => {}, base = null) {
    const from = shapeToCanvas(shape, getPoint(shape, key));
    const snap = _studioSnapper(new Set([shape.id]));
    const other = _studioIsPlainLine(shape) && !_studio.points && shapeToCanvas(shape, shape.loops[0][key === '0:0' ? 1 : 0]);
    return {
        move(point, event) {
            let target = _studioSnapPoint(snap, event, [from[0] + point[0] - start[0], from[1] + point[1] - start[1]]);
            if (other && event.shiftKey) {
                const length = Math.hypot(target[0] - other[0], target[1] - other[1]);
                const angle = Math.round(Math.atan2(target[1] - other[1], target[0] - other[0]) / (Math.PI / 4)) * Math.PI / 4;
                target = [other[0] + length * Math.cos(angle), other[1] + length * Math.sin(angle)];
            }
            const keys = _studio.points?.keys.has(key) ? _studio.points.keys : new Set([key]);
            const moved = movePoints(shape, keys, target[0] - from[0], target[1] - from[1]);
            _studioShow(replaceShapes(base || _studio.history.present, new Map([[shape.id, moved]]), _studio.points ? 'edit' : 'place'));
        },
        end(moved) { if (moved) _studioCommit(); else onClick(); },
        cancel() { _studio.points?.keys.clear(); }
    };
}

function _studioPointMarquee(shape, start, add) {
    const { points } = _studio, before = add ? [...points.keys] : [];
    return {
        move(point) {
            const box = _studio.marquee = boundsOfPoints([start, point]);
            const inside = shape.loops.flatMap((knots, loop) => knots.flatMap((knot, index) => {
                const [x, y] = shapeToCanvas(shape, knot);
                return x > box.left && x < box.right && y > box.top && y < box.bottom ? [`${loop}:${index}`] : [];
            }));
            points.keys = new Set([...before, ...inside]);
            _studioPaintSoon();
        },
        end(moved) {
            _studio.marquee = null;
            // A click next to the shape first lets go of the points, then of the shape.
            if (!moved && !points.keys.size) _studio.points = null;
            else if (!moved) points.keys.clear();
            _studioRefresh();
        }
    };
}

function _studioEditPoints() {
    const [shape, ...others] = _studioSelected();
    if (!shape?.loops || others.length) return;
    _studio.points = { id: shape.id, keys: new Set() };
    _studioRefresh();
    _studio.stage.focus({ preventScroll: true });
}

function _studioDoubleClick(point) {
    if (_studio.tool !== 'select' || _studio.points) return;
    const hit = _studioHit(point, 4 / _studio.view.scale);
    if (!hit) return;
    if (hit.kind === 'text') { _studio.panel.querySelector('[data-field="text"]')?.select(); return; }
    if (!hit.loops || _studioIsPlainLine(hit)) return;
    _studioSelect([hit.id], hit.group || null);
    _studioEditPoints();
}

function _studioDeletePoints() {
    const [shape] = _studioSelected();
    const left = removePoints(shape, _studio.points.keys);
    _studio.points.keys = new Set();
    if (!left) { _studio.points = null; _studioDelete(); return; }
    _studioShow(replaceShapes(_studio.history.present, new Map([[shape.id, left]]), 'edit'));
    _studioCommit();
}

// ============================================
// KEYS
// ============================================
function _studioSetPanning(panning) {
    if (!_studio || _studio.panning === panning) return;
    _studio.panning = panning;
    _studio.stage.style.cursor = panning ? 'grab' : '';
}

/** Whether keys belong to what is being typed. A switch or slider has no use for Delete or Ctrl+Z. */
function _studioIsTyping({ tagName, type }) {
    return ['SELECT', 'TEXTAREA'].includes(tagName) || (tagName === 'INPUT' && !['range', 'checkbox'].includes(type));
}

/** Listens on the document, because after a click on plain ground nothing has the focus. */
function _studioKeyDown(event) {
    if (isComposingKey(event) || [...document.querySelectorAll('dialog[open]')].at(-1) !== _studio.dialog.element) return;
    if (event.key === 'Tab') _studio.dialog.element.classList.add('is-keyed');
    const typing = _studioIsTyping(event.target);
    if (event.key === 'Escape') {
        if (typing) { event.target.blur(); _studio.stage.focus({ preventScroll: true }); event.preventDefault(); } else if (_studioEscape()) event.preventDefault();
        return;
    }
    if (typing) return;
    const handled = event.ctrlKey || event.metaKey ? _studioShortcut(event) : _studioPlainKey(event);
    if (handled) event.preventDefault();
}

function _studioShortcut(event) {
    const actions = {
        z: () => _studioTravel(event.shiftKey ? 'redo' : 'undo'),
        y: () => _studioTravel('redo'),
        d: () => _studioDuplicate(),
        g: () => (event.shiftKey ? _studioUngroup() : _studioGroup()),
        s: () => _studioOpenSave(),
        a: () => {
            const { points } = _studio;
            if (!points) { _studioSelect(_studio.drawing.shapes.map(shape => shape.id)); return; }
            points.keys = new Set(_studioSelected()[0].loops.flatMap((knots, loop) => knots.map((_, index) => `${loop}:${index}`)));
            _studioRefresh();
        }
    };
    const action = actions[event.key.toLowerCase()];
    action?.();
    return Boolean(action);
}

function _studioPlainKey(event) {
    const { key, shiftKey, target } = event;
    const onStage = target === _studio.stage || target === document.body;
    const step = shiftKey ? 5 : 1;
    const arrow = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[key];
    if (arrow) {
        if (target.matches('input[type="range"]')) return false;
        if (_studio.points?.keys.size) {
            _studioChangeSelection('edit', shape => movePoints(shape, _studio.points.keys, ...arrow), 'nudge');
        } else _studioChangeSelection('place', shape => moveShape(shape, ...arrow), 'nudge');
        return true;
    }
    if (key === 'Delete' || key === 'Backspace') {
        if (_studio.points) { if (_studio.points.keys.size) _studioDeletePoints(); } else _studioDelete();
        return true;
    }
    if (key === '[' || key === ']') { _studioStep(key === ']' ? 1 : -1); return true; }
    if (key === '+' || key === '=') { _studioZoom(1.25); return true; }
    if (key === '-') { _studioZoom(0.8); return true; }
    if (key === '0') { _studioFitView(); _studioPaintSoon(); return true; }
    if (key.toLowerCase() === 'n') { _studioActions.nozzleLines(); return true; }
    if (key === ' ' && onStage) { _studioSetPanning(true); return true; }
    if (key === 'Enter' && onStage) {
        if (_studio.tool !== 'select') _studioFinishDrawing(_studioDefaultShape(_studio.tool, [50, 50]));
        else _studioEditPoints();
        return true;
    }
    const tool = Object.entries(_studioTools).find(([, item]) => item.key.toLowerCase() === key.toLowerCase());
    if (tool) { _studioSetTool(tool[0]); return true; }
    return false;
}

/** Choose the next or previous shape, or point. */
function _studioStep(direction) {
    const { points } = _studio;
    const next = (list, current) => list[(list.indexOf(current) + direction + list.length) % list.length];
    if (points) {
        const keys = _studioSelected()[0].loops.flatMap((knots, loop) => knots.map((_, index) => `${loop}:${index}`));
        const [current] = points.keys;
        points.keys = new Set([current ? next(keys, current) : keys[0]]);
        _studioRefresh();
        return;
    }
    const ids = _studio.drawing.shapes.map(shape => shape.id);
    if (!ids.length) return;
    const [current] = _studio.selection;
    const id = current ? next(ids, current) : ids[direction > 0 ? 0 : ids.length - 1];
    _studioSelect([id], _studio.drawing.shapes.find(shape => shape.id === id).group || null);
}

// ============================================
// ACTIONS
// ============================================
const _studioActions = {
    tool(button, event) {
        _studioSetTool(button.dataset.tool);
        // From the keyboard the next thing is Enter on the canvas.
        if (event.detail === 0) _studio.stage.focus({ preventScroll: true });
    },
    upload: () => _studio.file.click(),
    browse: () => _studioPickIcon(),
    part: button => _studioAddReadyPart(button.dataset.part),
    resume: button => _studioResume(button.dataset.id),
    forget: button => {
        _studioForgetDraft(button.dataset.id);
        button.closest('.studio-draft').remove();
        _studio.stage.focus({ preventScroll: true });
    },
    undo: () => _studioTravel('undo'),
    redo: () => _studioTravel('redo'),
    save: () => _studioOpenSave(),
    snap: () => { _studio.snap = !_studio.snap; _studioRefresh(); },
    nozzleLines: () => _studioShowLines({ nozzleLines: !state.settings.nozzleLines }),
    nozzle: button => _studioShowLines({ nozzle: Number(button.dataset.nozzle) }),
    zoomIn: () => _studioZoom(1.25),
    zoomOut: () => _studioZoom(0.8),
    fit: () => { _studioFitView(); _studioPaintSoon(); },
    help: () => _studioShowHelp(),
    sheet: () => { _studio.sheetOpen = !_studio.sheetOpen; _studioRenderPanel(); },
    thicken: () => _studioThicken(),
    solid: () => _studioSetCut(false),
    hole: () => _studioSetCut(true),
    size: button => _studioSetSize(Number(button.dataset.size)),
    color: button => _studioSetColor(button.dataset.color === 'label' ? null : button.dataset.color),
    filled: () => _studioChangeSelection('style', shape => ({ ...shape, line: 0 })),
    hollow: () => _studioChangeSelection('style', shape => ({ ...shape, line: shape.line || STUDIO_STROKE_WIDTH })),
    straightSides: () => _studioChangeSelection('style', shape => reshapePolygon(shape, { inner: 0 })),
    star: () => _studioChangeSelection('style', shape => reshapePolygon(shape, { inner: shape.inner || 0.5, sides: shape.inner ? shape.sides : 5 })),
    sides: button => _studioChangeSelection('style', shape =>
        reshapePolygon(shape, { sides: Math.max(3, Math.min(12, shape.sides + Number(button.dataset.step))) })),
    round: () => _studioChangeSelection('style', shape => ({ ...shape, round: true })),
    flat: () => _studioChangeSelection('style', shape => ({ ...shape, round: false })),
    points: () => _studioEditPoints(),
    pointsDone: () => { _studio.points = null; _studioRefresh(); },
    corner: () => _studioSetSmooth(false),
    smooth: () => _studioSetSmooth(true),
    deletePoints: () => _studioDeletePoints(),
    delete: () => _studioDelete(),
    duplicate: () => _studioDuplicate(),
    mirror: () => _studioMirrorCopy(),
    repeat: () => _studioRepeat(6),
    copies: button => _studioRepeat(_studio.repeat.count + Number(button.dataset.step)),
    flipX: () => _studioFlip('x'),
    flipY: () => _studioFlip('y'),
    centre: () => _studioCentre(),
    front: () => _studioRestack(1),
    backward: () => _studioRestack(-1),
    group: () => _studioGroup(),
    ungroup: () => _studioUngroup(),
    pick(button, event) {
        const ids = button.dataset.ids.split(' ');
        _studioSelect(event.shiftKey ? [..._studio.selection, ...ids] : ids);
    },
    invert: button => {
        const { group, picture } = _studioWholePicture();
        const invert = button.checked, source = _studio.pictures.get(group);
        const { shapes } = _studioRetrace(group, { ...picture, invert, threshold: suggestThreshold(source, invert), matrix: null });
        if (shapes.length) { _studioCommit(); return; }
        showNotice('Nothing would be left of this picture.');
        _studioRenderPanel(); // the switch goes back
    },
    keepColors: button => _studioKeepColors(_studioWholePicture().group, button.checked),
    retrace: () => {
        const { group, picture } = _studioWholePicture();
        _studioRetrace(group, { ...picture, edited: false });
        _studioCommit();
    }
};

/** Holes go to the front: a hole under something would do nothing. */
function _studioSetCut(cut) {
    if (_studio.tool !== 'select') { _studio.newCut = cut; _studioRenderPanel(); return; }
    _studioPreviewChange('style', shape => cutShape(shape, cut));
    if (cut) {
        const { drawing, selection } = _studio;
        const isMoved = shape => selection.has(shape.id);
        _studioShow({ ...drawing, shapes: [...drawing.shapes.filter(shape => !isMoved(shape)), ...drawing.shapes.filter(isMoved)] });
    }
    _studioCommit();
}

function _studioSetSize(size) {
    if (_studio.tool === 'select') { _studioChangeSelection('style', shape => ({ ...shape, thickness: size })); return; }
    _studio.brush.size = size;
    // Without a mouse over the canvas, the size shows in the middle of it.
    _studioShowBrush(_studioToScreen([50, 50]));
    _studioRenderPanel();
}

/** What a colour is for: the solid shapes of the selection, or its holes when there is nothing else. */
function _studioColorable() {
    const selected = _studioSelected(), solid = selected.filter(shape => !shape.cut);
    return solid.length ? solid : selected;
}

function _studioPreviewColor(color) {
    _studioPreviewChange('style', shape => colorShape(shape, color), new Set(_studioColorable().map(shape => shape.id)));
}

/** Give the selection, or what is drawn next, a colour; null is the label's own. */
function _studioSetColor(color) {
    const { history, tool, brush } = _studio;
    const isDrawing = tool !== 'select';
    if (!isDrawing) _studioPreviewColor(color);
    const used = getStudioColors(_studio.drawing.shapes);
    if (new Set(isDrawing && color ? [...used, color] : used).size > MAX_ICON_COLORS) {
        const closest = nearestColor(color, getStudioColors(history.present.shapes));
        _studioShow(history.present);
        _studioRenderPanel();
        showNotice(`An icon can have ${MAX_ICON_COLORS} extra colours, and they are all in use.`, 'info', {
            label: `Use ${STUDIO_COLORS[closest]?.toLowerCase() || 'the closest one'}`, run: () => { if (_studio) _studioSetColor(closest); }
        });
        return;
    }
    if (!isDrawing) { _studioCommit(); return; }
    brush.color = color;
    _studio.newCut = false;
    _studioRenderPanel();
}

function _studioSetSmooth(smooth) {
    _studioChangeSelection('edit', shape => setPointsSmooth(shape, _studio.points.keys, smooth));
}

function _studioDelete() {
    if (!_studio.selection.size) return;
    _studioShow(removeShapes(_studio.drawing, _studio.selection));
    _studio.selection = new Set();
    _studio.openGroup = null;
    _studioCommit();
}

function _studioDuplicate() {
    const selected = _studioSelected();
    if (selected.length) _studioAddShapes(copyShapes(selected, shape => moveShape(shape, 5, 5)));
}

function _studioMirrorCopy() {
    const box = joinBounds(_studioSelected());
    const x = (box.left + box.right) / 2 - 50, y = (box.top + box.bottom) / 2 - 50;
    if (Math.max(Math.abs(x), Math.abs(y)) < 1) {
        showNotice('This is already in the middle. Move it to one side first.');
        return;
    }
    const axis = Math.abs(x) >= Math.abs(y) ? 'x' : 'y';
    _studioAddShapes(copyShapes(_studioSelected(), shape => flipShape(shape, axis, 50)));
}

/** Copies in a circle. Asking again changes how many there are. */
function _studioRepeat(count) {
    const again = _studio.repeat?.result === _studio.history.present ? _studio.repeat : null;
    const before = again?.before || _studio.history.present;
    const originals = again?.originals || _studioSelected();
    if (!originals.length || count < 2 || count > 24 || _studioIsFull(before.shapes, originals.length * (count - 1))) return;
    if (again) { _studio.history.undo(); _studio.drawing = before; }
    const group = originals.some(shape => shape.group) ? null : createStudioId('g');
    const copies = Array.from({ length: count - 1 }, (_, i) =>
        copyShapes(originals, shape => rotateShape(shape, 360 * (i + 1) / count, [50, 50]))).flat();
    if (group) {
        copies.forEach(shape => { shape.group = group; });
        const ids = new Set(originals.map(shape => shape.id));
        _studio.drawing = { ...before, shapes: before.shapes.map(shape => (ids.has(shape.id) ? { ...shape, group } : shape)) };
    }
    _studioAddShapes(copies);
    _studio.selection = new Set([...originals, ...copies].map(shape => shape.id));
    _studio.repeat = { before, originals, count, result: _studio.history.present };
    _studioRefresh();
}

function _studioFlip(axis) {
    const frame = _studioFrameBox();
    _studioChangeSelection('place', shape => flipShape(shape, axis, frame[axis]));
}

function _studioCentre() {
    const box = joinBounds(_studioSelected());
    const dx = 50 - (box.left + box.right) / 2, dy = 50 - (box.top + box.bottom) / 2;
    _studioChangeSelection('place', shape => moveShape(shape, dx, dy));
}

function _studioRestack(step) {
    const { drawing, selection } = _studio;
    _studioShow({ ...drawing, shapes: restackShapes(drawing.shapes, selection, step) });
    _studioCommit();
}

function _studioGroup() {
    if (_studio.selection.size < 2) return;
    const group = createStudioId('g');
    _studioRegroup(shape => ({ ...shape, group }));
}

function _studioUngroup() {
    if (_studioSelected().some(shape => shape.group)) _studioRegroup(({ group, ...shape }) => shape);
}

function _studioRegroup(change) {
    const { drawing, selection } = _studio;
    const shapes = drawing.shapes.map(shape => (selection.has(shape.id) ? change(shape) : shape));
    const imports = Object.fromEntries(Object.entries(drawing.imports).filter(([group]) => shapes.some(shape => shape.group === group)));
    _studio.openGroup = null;
    _studioShow({ shapes, imports });
    _studioCommit();
}

// ============================================
// PANEL
// ============================================
/** Bring everything around the canvas in line with the current state. */
function _studioRefresh() {
    const { dialog, drawing, history, tool, snap, work } = _studio;
    const find = selector => dialog.element.querySelector(selector);
    find('[data-action="undo"]').disabled = !history.canUndo;
    find('[data-action="redo"]').disabled = !history.canRedo;
    find('[data-action="save"]').disabled = !drawing.shapes.length;
    find('[data-action="snap"]').setAttribute('aria-pressed', String(snap));
    find('[data-action="nozzleLines"]').setAttribute('aria-pressed', String(state.settings.nozzleLines));
    find('.studio-check-size').textContent = `${_studioNozzle()} mm`;
    find('.studio-nozzle').hidden = !state.settings.nozzleLines;
    dialog.element.querySelectorAll('[data-nozzle]').forEach(button => button.setAttribute('aria-pressed', String(Number(button.dataset.nozzle) === _studioNozzle())));
    dialog.element.querySelectorAll('[data-tool]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.tool === tool)));
    const start = find('.studio-start');
    const isEmpty = !drawing.shapes.length && tool === 'select' && !_studio.busy;
    if (isEmpty && start.hidden) start.innerHTML = _studioStartHtml();
    start.hidden = !isEmpty;
    work.classList.toggle('is-empty', isEmpty);
    _studioRenderPanel();
    _studioRenderMessage();
    _studioPaintSoon();
}

function _studioRenderPanel() {
    const { panel, sheetOpen } = _studio;
    const focused = panel.contains(document.activeElement) ? document.activeElement : null;
    const openDetails = [...panel.querySelectorAll('details[open]')].map(details => details.dataset.name);
    const { head, more } = _studioPanelParts();
    panel.hidden = !head;
    panel.classList.toggle('is-open', sheetOpen && Boolean(more));
    panel.innerHTML = head + (more ? `<div class="studio-panel-more"${sheetOpen ? '' : ' data-closed'}>${more}</div>` : '');
    panel.querySelectorAll('details').forEach(details => { details.open = openDetails.includes(details.dataset.name); });
    _studioMakeRoom();
    if (!focused) return;
    // The control was drawn anew: give the focus back to its successor.
    const selector = _studioSelectorOf(focused.dataset);
    ((selector && panel.querySelector(selector)) || _studio.stage).focus({ preventScroll: true });
}

/** Finds a control of the panel again by what sets it apart. */
function _studioSelectorOf(dataset) {
    return ['field', 'action', 'step', 'ids', 'size', 'color'].filter(key => dataset[key]).map(key => `[data-${key}="${dataset[key]}"]`).join('');
}

/** On phones the settings lie over the canvas: show the drawing in what they leave. */
function _studioMakeRoom() {
    const { panel, view, work } = _studio;
    const covered = _studioIsPhone() ? panel.offsetHeight : 0;
    work.style.setProperty('--sheet', `${covered}px`);
    // While there is little room or someone draws, no message lies over the canvas.
    work.classList.toggle('is-covered', panel.classList.contains('is-open') || _studio.tool !== 'select');
    if (covered === _studio.covered) return;
    _studio.covered = covered;
    if (!view.moved) { _studioFitView(); _studioPaintSoon(); }
}

function _studioSegment(label, options) {
    return `<div class="segmented" role="group" aria-label="${label}">${options.map(([action, text, pressed]) =>
        `<button type="button" data-action="${action}" aria-pressed="${pressed}">${text}</button>`).join('')}</div>`;
}

function _studioSlider(field, label, value, { min = 0, max = 100, step = 1, output = '' } = {}) {
    return `<div class="field"><label for="studio-${field}">${label} <output>${output}</output></label>
        <input type="range" id="studio-${field}" data-field="${field}" min="${min}" max="${max}" step="${step}" value="${value}"></div>`;
}

function _studioMillimetres(units) {
    return `${(units * STUDIO_MM_PER_UNIT).toFixed(2)} mm`;
}

function _studioCutSwitch(cut) {
    return `<div class="studio-cut">${_studioSegment('What the shape does', [
        ['solid', '<span class="studio-swatch"></span>Solid', cut === false],
        ['hole', '<span class="studio-swatch is-hole"></span>Hole', cut === true]
    ])}</div>`;
}

function _studioSizeHtml(field, label, value, min) {
    const dots = STUDIO_PEN_SIZES.map(size => `
        <button type="button" class="icon-btn" data-action="size" data-size="${size}" aria-pressed="${size === value}" aria-label="${_studioMillimetres(size)}">
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="${size * 0.6}"/></svg></button>`);
    return `<div class="studio-size"><div class="studio-size-dots" role="group" aria-label="${label}">${dots.join('')}</div>
        ${_studioSlider(field, label, value, { min, max: 30, step: 0.5, output: _studioMillimetres(value) })}</div>`;
}

const _studioFilamentHint = '<p class="hint studio-filament">Every extra colour needs its own filament.</p>';

/** color: '#rrggbb', null for the label's own, or undefined for several colours or none. */
function _studioColorsHtml(color) {
    const used = getStudioColors(_studio.drawing.shapes);
    const others = [...new Set([...used, color].filter(item => item && !STUDIO_COLORS[item]))];
    const swatch = (value, name) => `
        <button type="button" class="studio-color" data-action="color" data-color="${value}" aria-pressed="${value === color}" aria-label="${name}" title="${name}">
            <span style="background:${value}"></span></button>`;
    return `<div class="field studio-colors"><span class="field-label">Colour</span>
        <div class="studio-color-list" role="group" aria-label="Colour">
            <button type="button" class="chip" data-action="color" data-color="label" aria-pressed="${color === null}" title="The colour of the label’s text">Label colour</button>
            ${Object.entries(STUDIO_COLORS).map(([value, name]) => swatch(value, name)).join('')}
            ${others.map(value => swatch(value, `Your colour ${value}`)).join('')}
            <label class="studio-color is-custom" title="Another colour"><span>${uiIcon('add')}</span><input type="color" data-field="color" aria-label="Another colour" value="${color || '#e0457b'}"></label>
        </div>
        ${used.length || color ? _studioFilamentHint : ''}</div>`;
}

/** head is always in view; on phones `more` opens as a sheet. Both are trusted HTML. */
function _studioPanelParts() {
    const { tool, points, newCut, brush, drawing } = _studio;
    const selected = _studioSelected();
    if (tool !== 'select') {
        const hint = tool === 'pen' ? 'Draw as many lines as you like. Pick Select to change one.' : 'Drag on the canvas, or click for a standard size.';
        return {
            head: `<div class="studio-tool-title"><h3>${_studioTools[tool].label}</h3><p class="hint">${hint}</p></div>
                ${_studioCutSwitch(newCut)}
                ${_studioHasSize() ? _studioSizeHtml('size', 'Size', brush.size, STUDIO_PEN_SIZES[0]) : ''}
                ${_studioColorsHtml(newCut ? undefined : brush.color)}`,
            more: ''
        };
    }
    if (points) return _studioPointsPanel(selected[0]);
    const list = drawing.shapes.length > 1 ? _studioShapeListHtml() : '';
    if (!selected.length) {
        if (_studioIsPhone() || !drawing.shapes.length) return { head: '', more: '' };
        return { head: '<p class="hint">Click something to change it, or pick a tool to draw more.</p>', more: list };
    }

    const cuts = new Set(selected.map(shape => shape.cut));
    const colors = new Set(selected.filter(shape => !shape.cut).map(shape => shape.color || null));
    const whole = _studioWholePicture();
    const only = selected.length === 1 ? selected[0] : null;
    const iconButton = (action, icon, label) =>
        `<button type="button" class="icon-btn" data-action="${action}" aria-label="${label}" title="${label}">${_studioIcon(icon)}</button>`;
    const head = `
        <div class="studio-panel-title">
            <h3 class="truncate">${escapeHtml(_studioSelectionName(selected, whole))}</h3>
            ${iconButton('duplicate', 'copy', 'Duplicate')}${iconButton('delete', 'trash', 'Delete')}
            <button type="button" class="icon-btn studio-sheet-toggle" data-action="sheet" aria-expanded="${_studio.sheetOpen}" aria-label="More settings">${_studioIcon('up')}</button>
        </div>
        ${only?.kind === 'text' ? `<input type="text" data-field="text" aria-label="Text" maxlength="${STUDIO_MAX_TEXT}" value="${escapeHtml(only.text)}" autocomplete="off">` : ''}
        ${_studioCutSwitch(cuts.size === 1 ? [...cuts][0] : null)}
        ${_studioColorsHtml(colors.size === 1 ? [...colors][0] : undefined)}`;
    const more = [
        whole ? _studioPictureHtml(whole) : '',
        _studioKindHtml(selected, whole),
        _studioActionsHtml(selected),
        only ? _studioExactHtml(only) : '',
        list
    ].join('');
    return { head, more };
}

function _studioSelectionName(selected, whole) {
    if (whole) return whole.picture.name || 'Picture';
    if (selected.length > 1) return plural(selected.length, 'shape');
    const [shape] = selected;
    if (shape.kind === 'polygon' && shape.inner) return 'Star';
    return shape.group && shape.kind === 'outline' ? 'Part of a picture' : STUDIO_KINDS[shape.kind].label;
}

/** The imported picture that is selected as a whole and can still be traced again. */
function _studioWholePicture() {
    const group = _studioSelected()[0]?.group;
    const picture = group && _studio.drawing.imports[group];
    if (!picture || !_studio.pictures.has(group)) return null;
    const ids = _studioGroupIds(group);
    return ids.length === _studio.selection.size && ids.every(id => _studio.selection.has(id)) ? { group, picture, ids } : null;
}

function _studioPictureHtml({ group, picture, ids }) {
    const hint = ids.length > 1 ? '<p class="hint">Click a part again to change only that part.</p>' : '';
    if (picture.edited) {
        return `${hint}<div class="stack-s"><p class="hint">You changed parts of this picture. Reading it again brings back the original parts.</p>
            <button type="button" class="btn btn-sm" data-action="retrace">Read the picture again</button></div>`;
    }
    const { colors } = _studio.pictures.get(group);
    return `${hint}
        ${colors?.colors.length > 1 ? `<label class="check"><input type="checkbox" data-action="keepColors" ${picture.colored ? 'checked' : ''}> Keep its colours</label>` : ''}
        ${picture.colored ? '' : _studioSlider('lighter', 'Include lighter spots', Math.round(100 - picture.threshold * 100), { min: 5, max: 95 })}
        ${_studioSlider('speck', 'Ignore small specks', picture.speck, { min: 0.5, max: 12, step: 0.5 })}
        ${_studioSlider('detail', 'Simplify', _studioFromTolerance(picture.detail), { output: plural(_studioPointCount(), 'point') })}
        ${picture.colored ? '' : `<label class="check"><input type="checkbox" data-action="invert" ${picture.invert ? 'checked' : ''}> Swap light and dark</label>`}
        ${picture.simplified ? '<p class="hint">This picture is very detailed. It was simplified.</p>' : ''}
        <p class="hint">Set these before you save. Later you can still change the shapes.</p>`;
}

function _studioPointCount() {
    return countStudioPoints(_studioSelected());
}

/** Settings that only make sense for the kind of shape that is selected. */
function _studioKindHtml(selected, whole) {
    const [shape] = selected, kinds = new Set(selected.map(item => item.kind));
    if (kinds.size > 1) return '';
    const parts = [];
    if ('line' in shape) {
        parts.push(_studioSegment('Filling', [['filled', 'Filled', !shape.line], ['hollow', 'Outline', shape.line > 0]]));
        if (shape.line) parts.push(_studioSlider('line', 'Line thickness', shape.line, { min: 1, max: 25, step: 0.5, output: _studioMillimetres(shape.line) }));
    }
    if (shape.kind === 'rect') parts.push(_studioSlider('radius', 'Round corners', shape.radius, { max: Math.max(1, Math.floor(Math.min(shape.w, shape.h) / 2)) }));
    if (shape.kind === 'polygon') {
        const button = (step, label, sign) => `<button type="button" data-action="sides" data-step="${step}" aria-label="${label}">${sign}</button>`;
        parts.push(_studioSegment('Shape', [['straightSides', 'Polygon', !shape.inner], ['star', 'Star', shape.inner > 0]]));
        parts.push(`<div class="row row-between"><span class="field-label">${shape.inner ? 'Points' : 'Sides'}</span>
            <span class="stepper">${button(-1, 'Fewer', '−')}<output>${shape.sides}</output>${button(1, 'More', '+')}</span></div>`);
        if (shape.inner) parts.push(_studioSlider('inner', 'Depth', Math.round(100 - shape.inner * 100), { min: 10, max: 75 }));
    }
    if (shape.kind === 'stroke') {
        parts.push(_studioSizeHtml('thickness', 'Thickness', shape.thickness, 1));
        if (!shape.closed) parts.push(_studioSegment('Ends', [['round', 'Round ends', shape.round], ['flat', 'Flat ends', !shape.round]]));
    }
    if (shape.loops && selected.length === 1 && !_studioIsPlainLine(shape)) {
        parts.push(`<button type="button" class="btn" data-action="points">${_studioIcon('points')} Edit points</button>`);
    }
    if (shape.kind === 'outline') {
        if (!whole || whole.picture.edited) parts.push(_studioSimplifySlider());
        parts.push(_studioSlider('grow', 'Thicken', shape.grow, { max: 10, step: 0.5, output: shape.grow ? `+${_studioMillimetres(shape.grow)}` : '' }));
    }
    return parts.join('');
}

function _studioSimplifySlider() {
    const value = _studio.simplify?.result === _studio.drawing ? _studio.simplify.value : 0;
    return _studioSlider('simplify', 'Simplify', value, { output: plural(_studioPointCount(), 'point') });
}

function _studioActionsHtml(selected) {
    const button = (action, icon, caption, label = caption) => `
        <button type="button" class="tile studio-action" data-action="${action}" aria-label="${label}">${_studioIcon(icon)}<span>${caption}</span></button>`;
    const isGrouped = selected.some(shape => shape.group), { repeat, history } = _studio;
    const several = selected.length > 1;
    const step = (value, label, sign) => `<button type="button" data-action="copies" data-step="${value}" aria-label="${label}">${sign}</button>`;
    return `
        <div class="studio-actions">
            ${button('mirror', 'mirror', 'Mirror copy', 'Mirror a copy to the other side')}
            ${button('repeat', 'repeat', 'Repeat', 'Repeat around the centre')}
            ${button('flipX', 'flipX', 'Flip across', 'Flip left to right')}
            ${button('flipY', 'flipY', 'Flip over', 'Flip top to bottom')}
            ${button('centre', 'centre', 'Centre', 'Move to the centre')}
            ${button('front', 'front', 'Forward', 'Bring forward')}
            ${button('backward', 'backward', 'Back', 'Send back')}
            ${several ? (isGrouped ? button('ungroup', 'ungroup', 'Ungroup') : button('group', 'group', 'Group')) : ''}
        </div>
        ${repeat && repeat.result === history.present ? `<div class="row row-between"><span class="field-label">Around the centre</span>
            <span class="stepper">${step(-1, 'Fewer', '−')}<output>${repeat.count}</output>${step(1, 'More', '+')}</span></div>` : ''}`;
}

function _studioExactHtml(shape) {
    const field = (name, label, value) => `<div class="field"><label for="studio-${name}">${label}</label>
        <input type="number" id="studio-${name}" data-field="${name}" step="1" value="${Math.round(value * 10) / 10}"></div>`;
    return `<details data-name="exact"><summary>Exact size and position</summary><div class="studio-exact">
        ${field('w', 'Width', shape.w)}${field('h', 'Height', shape.h)}${field('rotation', 'Angle', shape.rotation)}
        ${field('x', 'Across', shape.x)}${field('y', 'Down', shape.y)}</div>
        <p class="hint">The canvas is 100 wide and 100 high. The sample uses a ${(100 * STUDIO_MM_PER_UNIT).toFixed(1)} mm icon. Your label may fit it at a different size.</p></details>`;
}

/** Every shape from front to back, for the keyboard and for shapes that are hard to reach. */
function _studioShapeListHtml() {
    const { drawing, selection } = _studio, rows = new Map();
    for (const shape of [...drawing.shapes].reverse()) {
        const key = shape.group || shape.id;
        rows.set(key, [...(rows.get(key) || []), shape]);
    }
    const items = [...rows].map(([key, shapes]) => {
        const name = shapes.length > 1 ? `${drawing.imports[key]?.name || 'Group'} (${shapes.length})` : STUDIO_KINDS[shapes[0].kind].label;
        const colors = getStudioColors(shapes).map(color => `<span class="studio-list-color" style="background:${color}"></span>`).join('');
        const badge = shapes.every(shape => shape.cut) ? '<span class="badge">Hole</span>' : colors && `<span class="row">${colors}</span>`;
        return `<li><button type="button" class="btn btn-ghost btn-sm" data-action="pick" data-ids="${shapes.map(shape => shape.id).join(' ')}"
            aria-pressed="${shapes.every(shape => selection.has(shape.id))}"><span class="truncate">${escapeHtml(name)}</span>${badge}</button></li>`;
    });
    return `<details data-name="list"><summary>All shapes</summary><ul class="studio-list">${items.join('')}</ul></details>`;
}

function _studioPointsPanel(shape) {
    const chosen = [..._studio.points.keys].map(key => getPoint(shape, key)).filter(Boolean);
    const smooth = chosen.filter(isSmoothPoint).length;
    const head = `
        <div class="studio-panel-title"><h3>Edit points</h3><button type="button" class="btn btn-sm" data-action="pointsDone">Done</button></div>
        ${chosen.length ? `
            ${_studioSegment('Kind of point', [['corner', 'Corner', smooth === 0], ['smooth', 'Curve', smooth === chosen.length]])}
            <button type="button" class="btn" data-action="deletePoints">${uiIcon('trash')} Delete ${chosen.length > 1 ? `${chosen.length} points` : 'point'}</button>`
        : '<p class="hint">Drag a point to move it. Click the outline to add one.</p>'}`;
    return { head, more: _studioSimplifySlider() };
}

// ============================================
// FIELDS
// ============================================
function _studioToTolerance(value) {
    return 0.25 * 16 ** (value / 100);
}

function _studioFromTolerance(tolerance) {
    return Math.round(100 * Math.log(tolerance / 0.25) / Math.log(16));
}

function _studioFieldChanged({ target }, isDone) {
    const { field } = target.dataset;
    if (!field) return;
    if (field === 'color') {
        // The colour window stays open while colours are tried in it.
        if (isDone) _studioSetColor(target.value); else if (_studio.tool === 'select') _studioPreviewColor(target.value);
        return;
    }
    if (field === 'size') {
        _studio.brush.size = Number(target.value);
        _studioShowBrush(_studioToScreen([50, 50]));
        if (isDone) _studioRenderPanel();
    } else if (['lighter', 'speck', 'detail'].includes(field)) _studioPictureField(field, Number(target.value));
    else if (field === 'simplify') _studioSimplify(Number(target.value));
    else if (field === 'text') _studioTextField(target.value, isDone);
    else if (target.value === '') { if (isDone) _studioRenderPanel(); return; } // an empty number keeps the old one
    else if (isDone || target.type === 'range') _studioShapeField(field, Number(target.value));
    const output = target.closest('.field')?.querySelector('output');
    if (output) output.textContent = _studioFieldOutput(field, Number(target.value));
    if (isDone) _studioCommit(); else _studioDraftSoon();
}

function _studioFieldOutput(field, value) {
    if (['line', 'size', 'thickness', 'grow'].includes(field)) return `${field === 'grow' ? '+' : ''}${_studioMillimetres(value)}`;
    return ['simplify', 'detail'].includes(field) ? plural(_studioPointCount(), 'point') : '';
}

function _studioShapeField(field, value) {
    if (!Number.isFinite(value)) return;
    const looks = {
        radius: shape => ({ ...shape, radius: value }),
        line: shape => ({ ...shape, line: value }),
        thickness: shape => ({ ...shape, thickness: value }),
        grow: shape => ({ ...shape, grow: value }),
        inner: shape => reshapePolygon(shape, { inner: 1 - value / 100 })
    };
    const places = {
        w: shape => stretchShape(shape, shape.w ? Math.max(1, Math.min(500, value)) / shape.w : 1, 1),
        h: shape => stretchShape(shape, 1, shape.h ? Math.max(1, Math.min(500, value)) / shape.h : 1),
        x: shape => ({ ...shape, x: Math.max(-200, Math.min(300, value)) }),
        y: shape => ({ ...shape, y: Math.max(-200, Math.min(300, value)) }),
        rotation: shape => ({ ...shape, rotation: normalizeAngle(value) })
    };
    if (looks[field]) _studioPreviewChange('style', looks[field]);
    else if (places[field]) _studioPreviewChange('place', places[field]);
}

function _studioTextField(value, isDone) {
    const text = cleanStudioText(value);
    // An empty text is only allowed while typing.
    if (!text.trim() && isDone) { _studioShow(_studio.history.present); _studioRenderPanel(); return; }
    const aspect = item => { const box = _studioTextBox(item); return box.width / box.height; };
    _studioPreviewChange('style', shape => limitSize({ ...shape, text, w: shape.w * aspect(text) / aspect(shape.text) }));
}

function _studioSimplify(value) {
    const { history, drawing } = _studio;
    // Always from the shapes as they were, so sliding back brings detail back.
    if (_studio.simplify?.result !== drawing) _studio.simplify = { before: history.present };
    const { before } = _studio.simplify;
    const changed = new Map(before.shapes.filter(shape => _studio.selection.has(shape.id) && shape.loops)
        .map(shape => [shape.id, value ? simplifyShape(shape, _studioToTolerance(value)) : shape]));
    const result = replaceShapes(before, changed, 'edit');
    _studio.points?.keys.clear();
    _studioShow(result);
    Object.assign(_studio.simplify, { result, value });
}

function _studioPictureField(field, value) {
    const whole = _studioWholePicture();
    if (!whole) return;
    const setting = {
        lighter: () => ({ threshold: 1 - value / 100 }), speck: () => ({ speck: value }), detail: () => ({ detail: _studioToTolerance(value) })
    }[field]();
    _studioRetrace(whole.group, { ...whole.picture, ...setting });
}

// ============================================
// PICTURES
// ============================================
async function _studioImportFile(file) {
    if (file.size > STUDIO_MAX_FILE_BYTES) {
        showNotice('This picture is larger than 20 MB. Save a smaller copy and try again.', 'error');
        return;
    }
    const isSvg = file.type === 'image/svg+xml' || /\.svg$/i.test(file.name);
    const name = file.name.replace(/\.[^.]*$/, '').replace(/[-_\s]+/g, ' ').trim().slice(0, 60);
    await _studioImport({ name: name && name[0].toUpperCase() + name.slice(1) }, async () => {
        if (isSvg) return _studioReadSvg(await file.text(), true);
        const url = URL.createObjectURL(file);
        try { return await _studioReadPhoto(url); } finally { URL.revokeObjectURL(url); }
    });
}

function _studioImportIcon(filename) {
    const name = getIconMetadata(filename)?.displayName || '';
    return _studioImport({ name, whole: true }, async () => _studioReadSvg(await getIconSource(filename)));
}

/** Read a picture, trace it and add its parts as one group. */
async function _studioImport({ name = '', whole = false }, read) {
    const studio = _studio;
    if (_studioIsFull()) return;
    showNotice(''); // what was wrong with the last file is not true of this one
    _studio.busy = 'Reading the picture…';
    _studioSetTool('select');
    try {
        // Let the message appear before the work starts.
        await new Promise(resolve => setTimeout(resolve, 30));
        const { picture, isDrawing, colored = false } = await read();
        if (_studio !== studio) return;
        _studio.busy = '';
        const group = createStudioId('g');
        _studio.pictures.set(group, picture);
        const settings = {
            name, whole, colored, invert: picture.invert, threshold: suggestThreshold(picture),
            speck: isDrawing ? 0.5 : 2, detail: isDrawing ? 0.25 : 0.4, matrix: null
        };
        let traced = _studioRetrace(group, settings);
        // A picture made of small dots only has specks.
        if (!traced.shapes.length && !traced.isFull) traced = _studioRetrace(group, { ...settings, speck: 0.5 });
        if (!traced.shapes.length) {
            _studio.pictures.delete(group);
            throw new Error(traced.isFull ? 'This drawing has no room for more detail. Simplify or remove some shapes first.'
                : 'No shapes were found in this picture. Try one with more contrast.');
        }
        if (!_studio.details.name) _studio.details.name = name;
        const { simplified } = _studio.drawing.imports[group];
        // Opening an icon to copy it is where that drawing starts, not a change to it.
        if (whole && _studio.opened === _studio.history.present && !_studio.opened.shapes.length) {
            _studio.history = createStudioHistory(_studio.drawing);
            _studio.opened = _studio.drawing;
            _studioRefresh();
            _studioCheckSoon();
        } else _studioCommit();
        if (simplified) showNotice('This picture is very detailed. It was simplified.');
        else if (picture.colors?.colors.length > 1 && !colored) {
            showNotice('This picture has several colours.', 'info', { label: 'Keep its colours', run: () => _studioKeepColors(group) });
        }
    } catch (error) {
        if (_studio !== studio) return;
        _studio.busy = '';
        _studioRefresh();
        showNotice(error.message, 'error');
    }
}

/** Trace a picture with these settings in place of its current parts, which stay when nothing is found. */
function _studioRetrace(group, settings) {
    const { drawing, pictures } = _studio;
    const old = drawing.shapes.filter(shape => shape.group === group);
    const others = drawing.shapes.filter(shape => shape.group !== group);
    const { cut = false, grow = 0, color = null } = old[0] || {};
    const asInk = { invert: false, threshold: 0.5 };
    const layers = settings.colored ? getPictureLayers(pictures.get(group)).map(layer => ({ ...layer, ...asInk }))
        : [{ picture: pictures.get(group), color: drawing.imports[group]?.colored ? null : color }];
    const shapes = [];
    let { matrix } = settings, simplified = false, isFull = false;
    // All colours together say where the picture goes, not the first of them.
    if (settings.colored && !matrix) ({ matrix } = tracePicture(getColoredInk(pictures.get(group)), { ...settings, ...asInk }));
    for (const { picture, ...layer } of layers) {
        const traced = tracePicture(picture, { ...settings, ...layer, matrix }, [...others, ...shapes]);
        const look = { group, cut, grow, ...(layer.color && !cut && { color: layer.color }) };
        shapes.push(...traced.parts.map(loops => shapeFromLoops('outline', loops, look)));
        ({ matrix } = traced);
        simplified ||= traced.simplified;
        isFull ||= traced.isFull;
    }
    if (!shapes.length) return { shapes, isFull };
    const index = old.length ? drawing.shapes.indexOf(old[0]) : drawing.shapes.length;
    _studio.selection = new Set(shapes.map(shape => shape.id));
    _studio.openGroup = null;
    _studioShow({
        shapes: limitStudioColors([...drawing.shapes.slice(0, index), ...shapes, ...drawing.shapes.slice(index).filter(shape => shape.group !== group)]),
        imports: { ...drawing.imports, [group]: { ...settings, matrix, simplified, edited: false } }
    });
    return { shapes, isFull };
}

/** Read a picture again with or without its own colours, if it is still there.
 *  Light colours are no ink without them, so it is also placed again. */
function _studioKeepColors(group, colored = true) {
    const picture = _studio?.drawing.imports[group];
    if (!picture) return;
    const { shapes } = _studioRetrace(group, { ...picture, colored, matrix: null });
    if (shapes.length) _studioCommit(); else _studioRenderPanel();
}

/** Pictures are only ever loaded as images: nothing inside them can run or load. */
function _studioLoadImage(url) {
    return new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error('This picture could not be opened. Use an SVG, PNG, JPG or WebP file.'));
        image.src = url;
    });
}

async function _studioReadPhoto(url) {
    const image = await _studioLoadImage(url);
    const width = image.naturalWidth, height = image.naturalHeight;
    if (width * height > STUDIO_MAX_PIXELS) throw new Error('This picture has more than 40 megapixels. Save a smaller copy and try again.');
    return { picture: readPicture(_studioRasterise(image, width, height, 800), 2), isDrawing: false };
}

/** An icon with colours of its own keeps them. In other files (`isFile`) they are only looked for. */
async function _studioReadSvg(text, isFile = false) {
    const { svg, width, height } = _studioSizeSvg(text);
    const pixels = _studioRasterise(await _studioLoadImage(svgToDataUrl(svg)), width, height, 1000);
    const picture = readPicture(pixels), isColored = text.includes('data-color="');
    const found = isColored || isFile ? readPictureColors(pixels, isColored ? STUDIO_ICON_COLORS : STUDIO_FILE_COLORS) : null;
    if (found?.colors.some(Boolean)) picture.colors = found;
    return { picture, isDrawing: true, colored: isColored && Boolean(picture.colors) };
}

/** Small and unsized SVGs are drawn blurry or not at all, so give each a large, fixed size. */
function _studioSizeSvg(text) {
    const parse = source => {
        const root = new DOMParser().parseFromString(source, 'image/svg+xml').documentElement;
        const isRead = root.localName === 'svg' && root.namespaceURI === 'http://www.w3.org/2000/svg' && !root.querySelector('parsererror');
        return isRead ? root : null;
    };
    const root = parse(text) || parse(repairSvg(text));
    if (!root) throw new Error('This SVG file is damaged and could not be read.');
    if (measureSvgWork(root) === Infinity) throw new Error('This SVG file is too complex to read here. Save it as a PNG and try again.');
    const box = (root.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
    const hasBox = box.length === 4 && box.every(Number.isFinite) && box[2] > 0 && box[3] > 0;
    const size = name => { const value = root.getAttribute(name) || ''; return value.includes('%') ? 0 : parseFloat(value) || 0; };
    const width = hasBox ? box[2] : size('width') || 300, height = hasBox ? box[3] : size('height') || 150;
    const scale = 1000 / Math.max(width, height);
    if (!hasBox) root.setAttribute('viewBox', `0 0 ${width} ${height}`);
    root.setAttribute('width', width * scale);
    root.setAttribute('height', height * scale);
    root.setAttribute('style', dropStyleSize(root.getAttribute('style') || ''));
    return { svg: new XMLSerializer().serializeToString(root), width: width * scale, height: height * scale };
}

function _studioRasterise(image, width, height, longest) {
    const scale = longest / Math.max(width, height);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(8, Math.round(width * scale));
    canvas.height = Math.max(8, Math.round(height * scale));
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    try {
        return ctx.getImageData(0, 0, canvas.width, canvas.height);
    } catch (error) {
        throw new Error('The browser does not allow reading this picture. Save it as a PNG and try again.');
    }
}

function _studioPaste(event) {
    if (!_studio || event.target.matches?.('input, textarea')) return;
    const file = [...(event.clipboardData?.files || [])].find(item => item.type.startsWith('image/'));
    const text = event.clipboardData?.getData('text/plain') || '';
    if (file) _studioImportFile(file);
    else if (/^\s*(<\?xml|<!--|<svg)/i.test(text) && text.length < STUDIO_MAX_FILE_BYTES) _studioImport({}, () => _studioReadSvg(text, true));
    else return;
    event.preventDefault();
}

// ============================================
// STARTING POINTS
// ============================================
function _studioReadyParts() {
    const shape = (kind, x, y, w, h, fields) => createStudioShape(kind, { x, y, w, h, ...fields });
    const hexagon = 84 * polygonCorners(6, 0).aspect;
    return {
        nut: { name: 'Hexagon nut', shapes: [shape('polygon', 50, 50, hexagon, 84), shape('ellipse', 50, 50, 46, 46, { cut: true })] },
        washer: { name: 'Washer', shapes: [shape('ellipse', 50, 50, 88, 88), shape('ellipse', 50, 50, 42, 42, { cut: true })] },
        plug: {
            name: 'Plug',
            shapes: [
                shape('rect', 36, 17, 9, 24, { radius: 3 }), shape('rect', 64, 17, 9, 24, { radius: 3 }),
                shape('rect', 50, 44, 60, 32, { radius: 6 }), shape('rect', 50, 66, 30, 14, { radius: 4 }),
                shapeFromLoops('stroke', [[[50, 72], [50, 94]]], { thickness: 9 })
            ]
        },
        box: {
            name: 'Box',
            shapes: [
                shape('rect', 50, 23, 92, 20, { radius: 4 }), shape('rect', 50, 64, 80, 52, { radius: 4 }),
                shape('rect', 50, 52, 30, 9, { radius: 4.5, cut: true })
            ]
        }
    };
}

const STUDIO_START_SCREW = 'gen_screw_socket_300_800.svg';

function _studioStartHtml() {
    const picture = url => `<span class="tile-picture"><img src="${url}" alt=""></span>`;
    const tile = (action, content, name, data = '') =>
        `<button type="button" class="tile" data-action="${action}" ${data}>${content}<span>${name}</span></button>`;
    const parts = Object.entries(_studioReadyParts()).map(([key, { name, shapes }]) =>
        tile('part', picture(_studioPictureOf(shapes)), name, `data-part="${key}"`));
    parts.splice(2, 0, tile('part', picture(buildIconUrl(STUDIO_START_SCREW)), 'Screw', 'data-part="screw"'));
    const drafts = _studioDrafts().filter(draft => draft.id !== _studio.draftId).map(({ id, drawing, details }) => {
        const name = details.name ? `Unfinished “${escapeHtml(details.name)}”` : 'Your unfinished drawing';
        return `<div class="studio-draft">${tile('resume', picture(_studioPictureOf(drawing.shapes)), name, `data-id="${id}"`)}
            <button type="button" class="icon-btn" data-action="forget" data-id="${id}" aria-label="Delete this drawing" title="Delete this drawing">${uiIcon('close')}</button></div>`;
    });
    return `
        <h3>Start with</h3>
        <div class="studio-start-main">
            ${drafts.join('')}
            <button type="button" class="btn btn-primary btn-lg" data-action="upload">${_studioIcon('picture')} Upload a picture</button>
            <button type="button" class="btn btn-lg" data-action="browse">${uiIcon('search')} Start from an icon</button>
        </div>
        <div class="studio-start-parts">${parts.join('')}</div>
        <p class="hint">Or pick a tool and draw. <span class="studio-desktop-hint">You can also drop or paste a picture here.</span></p>`;
}

function _studioAddReadyPart(key) {
    if (key === 'screw') {
        _studioImport({ name: 'Screw' }, () => _studioReadSvg(drawGeneratedIcon(STUDIO_START_SCREW)));
        return;
    }
    const { name, shapes } = _studioReadyParts()[key];
    if (!_studio.details.name) _studio.details.name = name;
    _studioAddShapes(shapes, { select: false });
    _studio.stage.focus({ preventScroll: true });
}

function _studioPickIcon() {
    const dialog = openDialog({ title: 'Start from an icon', className: 'dialog-wide studio-picker', body: '<div></div>' });
    const picker = createIconPicker(dialog.body.firstElementChild, {
        onPick: filename => { dialog.close(); _studioAddIcon(filename); },
        onRemove() {}
    });
    picker.update({});
    dialog.closed.then(() => picker.destroy());
}

/** An icon drawn here brings its own shapes, any other is traced. */
function _studioAddIcon(filename) {
    const own = findMyIcon(filename), shapes = normalizeStudioShapes(own?.shapes);
    if (!shapes.length) { _studioImportIcon(filename); return; }
    if (!_studio.details.name) _studio.details.name = own.name;
    _studioAddShapes(copyShapes(shapes, shape => shape));
}

function _studioShowHelp() {
    const rows = [
        ['Move a little', 'Arrow keys, with Shift for more'], ['Next or previous shape', '[ and ]'], ['Select several', 'Shift and click, or drag around them'],
        ['Turn off snapping for a moment', 'Alt'], ['Resize evenly, or freely', 'Shift'], ['Duplicate', 'Ctrl+D'], ['Undo, redo', 'Ctrl+Z, Ctrl+Shift+Z'],
        ['Group, ungroup', 'Ctrl+G, Ctrl+Shift+G'], ['Edit points', 'Double-click, or Enter'], ['Zoom', 'Mouse wheel, two fingers, or + and −'],
        ['Move the canvas', 'Space and drag, or two fingers'],
        ['Show how it prints', 'N']
    ];
    openDialog({
        title: 'Keyboard and touch',
        className: 'dialog-small',
        body: `<dl class="studio-help">${rows.map(([what, how]) => `<div><dt>${what}</dt><dd>${how}</dd></div>`).join('')}</dl>`
    });
}

// ============================================
// PRINT CHECK
// ============================================
// A Studio drawing occupies a 100 × 100 square. The workbench may fit that
// square into a much smaller slot than the example label shown in Studio.
const _nozzleResults = new WeakMap();
const _nozzleShared = new WeakMap();

/** Palette reads must not start another request, especially after a failed preview. */
function getLoadedDrawing(filename) {
    if (!COMMUNITY_ICON_FILENAME.test(filename)) return findMyIcon(filename);
    return _nozzleShared.get(_iconSourceCache.get(buildIconUrl(filename)))?.drawing;
}

/** Shared drawings arrive with the preview. Recheck once their outlines are available. */
function _nozzleDrawing(filename, onReady, pending) {
    if (!COMMUNITY_ICON_FILENAME.test(filename)) return findMyIcon(filename);
    const source = getIconSource(filename);
    let entry = _nozzleShared.get(source);
    if (!entry) {
        entry = { waiting: new Set(), drawing: null };
        _nozzleShared.set(source, entry);
        source.then(text => {
            const svg = new DOMParser().parseFromString(text, 'image/svg+xml');
            const path = svg.querySelector('path')?.getAttribute('d');
            if (!isValidIconPath(path)) return;
            const colors = [...svg.querySelectorAll('path[data-color]')].map(area =>
                ({ color: area.getAttribute('data-color'), path: area.getAttribute('d') }));
            entry.drawing = { path, colors: normalizeIconColors(colors) };
            for (const refresh of entry.waiting) refresh();
        }, () => { /* The preview and export already handle missing icons. */ })
            .finally(() => { entry.waiting = null; });
    }
    if (!entry.drawing && entry.waiting) {
        if (onReady) entry.waiting.add(onReady);
        pending?.add(source);
    }
    return entry.drawing;
}

/** Check the silhouette and gaps, then the separate islands of each filament. */
function _nozzleRisk(drawing, side, nozzle, areas) {
    if (side <= nozzle) return true;
    // Aim for five samples across a nozzle, with bounds for small symbols
    // and very tall custom labels. Larger buffers slow down the size slider.
    const pixels = Math.max(128, Math.min(320, Math.ceil(5 * side / nozzle)));
    const width = pixels * nozzle / side;
    const border = Math.ceil(width) + 2;
    const size = pixels + 2 * border;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.setTransform(pixels / 100, 0, 0, pixels / 100, border, border);
    const mask = path => {
        ctx.clearRect(0, 0, 100, 100);
        ctx.fill(new Path2D(path), 'evenodd');
        const { data } = ctx.getImageData(0, 0, size, size);
        const ink = new Uint8Array(size * size);
        for (let i = 0; i < ink.length; i++) ink[i] = data[i * 4 + 3] > 127 ? 1 : 0;
        return ink;
    };
    return hasThinFilaments(mask(drawing.path), areas.map(area => mask(area.path)), size, width);
}

/** First risky visible Studio icon, at its actual printed size. No saved label is changed. */
function getNozzleWarning(tag, colours = state.settings.colours, onReady, pending) {
    if (typeof Path2D !== 'function') return null;
    const cells = getCells(tag), nozzle = _studioNozzle();
    const { content } = getPrintColors(tag);
    for (const { type, section, index, w, h } of layoutLabel(tag)) {
        const cell = cells[section];
        const icon = type === 'icon' && cell.icons[index];
        if (!icon) continue;
        const drawing = _nozzleDrawing(icon.filename, onReady, pending);
        if (!drawing) continue;
        const areas = colours === 'two' ? [] : (drawing.colors || []).filter(area => area.color.toUpperCase() !== content);
        const side = Math.min(w, h);
        // Icons in the store are replaced on edit. Repeated labels and typing
        // into an unchanged layout reuse the check without retaining any pixels.
        const key = [side, nozzle, ...areas.map(area => area.color)].join('/');
        if (!_nozzleResults.has(drawing)) _nozzleResults.set(drawing, new Map());
        const results = _nozzleResults.get(drawing);
        if (!results.has(key)) results.set(key, _nozzleRisk(drawing, side, nozzle, areas));
        if (results.get(key)) {
            const where = cells.length > 1 ? ` in compartment ${section + 1}` : '';
            return {
                section, index, nozzle, canEnlarge: cell.iconSize < 100,
                message: `At this size, icon details${where} may not print with a ${nozzle} mm nozzle.`
            };
        }
    }
    return null;
}

function _studioCheckSoon() {
    clearTimeout(_studio.checkTimer);
    _studio.checkTimer = setTimeout(_studioCheck, 250);
}

/** Look for lines and gaps too narrow to print, once the hands are still. */
function _studioCheck() {
    if (!_studio) return;
    if (_studio.gesture) { _studioCheckSoon(); return; }
    const width = _studioNozzle() / STUDIO_MM_PER_UNIT;
    const px = width < 4 ? 4 : 2.5, margin = Math.ceil(width) + 2;
    const canvas = _studioRaster(_studio.drawing.shapes, px, margin);
    const ctx = canvas.getContext('2d'), size = canvas.width;
    const image = ctx.getImageData(0, 0, size, size), ink = new Uint8Array(size * size);
    for (let i = 0; i < ink.length; i++) ink[i] = image.data[i * 4 + 3] > 127 ? 1 : 0;
    const { marks, spots } = findThinDetails(ink, size, size, width * px);
    _studio.spots = spots.map(({ gap, width, x, y }) => ({ gap, width: width / px, point: [(x + 0.5) / px - margin, (y + 0.5) / px - margin] }));
    if (spots.length) {
        const [red, green, blue] = _studioMarkColour();
        // Gaps get a lighter tint, so the drawing stays readable under the marks.
        for (let i = 0; i < marks.length; i++) image.data.set([red, green, blue, [0, 255, 90][marks[i]]], i * 4);
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.putImageData(image, 0, 0);
        _studio.marks = { canvas, margin, size: size / px };
    } else _studio.marks = null;
    _studioRenderMessage();
    _studioPaintSoon();
}

function _studioMarkColour() {
    _studioScratch.fillStyle = getComputedStyle(_studio.dialog.element).getPropertyValue('--studio-mark').trim();
    const value = parseInt(_studioScratch.fillStyle.slice(1), 16);
    return [value >> 16, (value >> 8) & 255, value & 255];
}

function _studioRenderMessage() {
    const { spots, busy, dialog, drawing } = _studio;
    const message = dialog.element.querySelector('.studio-message');
    const thin = spots?.some(spot => !spot.gap), gaps = spots?.some(spot => spot.gap);
    const isFine = !busy && drawing.shapes.length > 0 && state.settings.nozzleLines && spots?.length === 0;
    let text = busy;
    if (!busy && drawing.shapes.length && (thin || gaps)) {
        text = thin && gaps ? `The marked lines and gaps are narrower than ${_studioNozzle()} mm and may not print.`
            : thin ? `The marked lines are thinner than ${_studioNozzle()} mm and may not print.`
                : `The marked gaps are narrower than ${_studioNozzle()} mm and may close up.`;
    } else if (isFine) text = `At ${(100 * STUDIO_MM_PER_UNIT).toFixed(1)} mm, a ${_studioNozzle()} mm nozzle may miss faded parts.`;
    const html = text ? `<span${isFine ? ' class="is-fine"' : ''}>${text}</span>${thin && !busy ? '<button type="button" class="btn btn-sm" data-action="thicken">Thicken</button>' : ''}` : '';
    // Unchanged messages are left alone, so they are not read out again.
    if (message.dataset.text === html) return;
    message.dataset.text = html;
    message.innerHTML = html;
}

/** Make every shape with a thin line just wide enough. */
function _studioThicken() {
    const { drawing, spots } = _studio, missing = new Map();
    const solid = drawing.shapes.filter(shape => !shape.cut);
    for (const { gap, width, point } of spots) {
        const shape = gap ? null : _studioHit(point, 0.5, solid);
        if (!shape) continue;
        // All parts of a picture together, so they keep matching each other.
        const parts = drawing.imports[shape.group] ? _studioGroupIds(shape.group) : [shape.id];
        for (const id of parts) missing.set(id, Math.max(missing.get(id) || 0, _studioNozzle() / STUDIO_MM_PER_UNIT + 0.4 - width));
    }
    const changed = new Map(drawing.shapes.filter(shape => missing.has(shape.id)).map(shape => {
        const field = shape.kind === 'stroke' ? 'thickness' : shape.line ? 'line' : 'grow';
        return [shape.id, { ...shape, [field]: Math.round((shape[field] + missing.get(shape.id)) * 10) / 10 }];
    }));
    _studioShow(replaceShapes(drawing, changed, 'style'));
    _studioCommit();
}

// ============================================
// SAVING
// ============================================
/** Closed outlines around the ink of these shapes: painted large, then traced. */
function _studioOutline(shapes) {
    const px = 12, { field, w, h } = _studioField(shapes, px);
    const loops = traceField(field, w, h, 0.5).map(loop => loop.map(([x, y]) => [x / px, y / px]));
    return groupLoops(loops, 0.4).flatMap(({ outer, holes }) => [outer, ...holes]);
}

/** The drawing as an icon is stored: { path, colors }, all ink and the areas in other colours. */
async function _studioFlatten(shapes) {
    await ensureTextFontLoaded();
    const ink = _studioOutline(shapes);
    if (!ink.length) throw new Error('There is nothing left to print. Turn a hole into a solid shape first.');
    // What lies over a colour takes that part of it away.
    const areas = getStudioColors(shapes)
        .map(color => ({ color, outlines: _studioOutline(shapes.map(shape => ({ ...shape, cut: shape.color !== color }))) }))
        .filter(({ outlines }) => outlines.length);
    for (const tolerance of [0.1, 0.2, 0.4, 0.8, 1.6]) {
        const fit = outlines => outlines.map(loop => fitOutline(loop, tolerance)).filter(loop => loop.length >= 3);
        const drawn = [ink, ...areas.map(area => area.outlines)].map(fit);
        const paths = drawn.map(loops => loops.map(loop => knotsToPathData(loop)).join(''));
        const [path, ...others] = paths;
        // A small area can be simplified away.
        const colors = areas.map(({ color }, index) => ({ color, path: others[index] })).filter(area => area.path);
        if ([path, ...colors.map(area => area.path)].every(isValidIconPath) && paths.join('').length < 50000
            && countStudioPoints([{ loops: drawn.flat() }]) < 5000) return { path, colors };
    }
    throw new Error('This drawing is too detailed to save. Simplify it or remove some parts.');
}

async function _studioOpenSave() {
    if (!_studio.drawing.shapes.length) return;
    _studioCancelGesture();
    const { details, drawing, onSaved } = _studio;
    let flat;
    try { flat = await _studioFlatten(drawing.shapes); } catch (error) { showNotice(error.message, 'error'); return; }
    if (!_studio) return;
    let tags = [...details.tags];
    const dialog = openDialog({
        title: 'Save your icon',
        className: 'studio-save',
        body: `
            <div class="studio-save-top">
                <span class="tile-picture${isLightOnWhite(getStudioColors(drawing.shapes)) ? ' is-light' : ''}"><img src="${svgToDataUrl(buildIconSvg(flat.path, flat.colors))}" alt=""></span>
                <div class="stack">
                    <div class="field"><label for="studioName">Name</label>
                        <input type="text" id="studioName" maxlength="60" value="${escapeHtml(details.name)}" placeholder="${STUDIO_NAME_FALLBACK}" autocomplete="off" autofocus></div>
                    ${renderGroupField({ value: details.group || STUDIO_GROUP_FALLBACK, groups: [STUDIO_GROUP_FALLBACK, ...getIconGroups().map(({ group }) => group)] })}
                </div>
            </div>
            <div class="field"><label for="studioWord">Other words people might search for</label>
                <div class="studio-words"><span class="studio-word-list"></span>
                    <input type="text" id="studioWord" maxlength="${MAX_ICON_TAG_LENGTH}" placeholder="bolt, cap screw, M3" autocomplete="off"></div>
                <div class="studio-suggest"></div></div>
            ${flat.colors.length ? _studioFilamentHint : ''}
            ${details.wasShared ? '<p class="hint">This icon is shared with everyone, so your changes are saved as a new icon.</p>' : ''}`,
        footer: `${onSaved ? '' : '<button type="button" class="btn" data-action="use">Save and use on a label</button>'}
            <button type="button" class="btn btn-primary" data-action="save">Save</button>`
    });
    const field = id => dialog.element.querySelector(`#${id}`);
    const word = field('studioWord');
    const renderWords = () => {
        dialog.element.querySelector('.studio-word-list').innerHTML = tags.map((tag, index) =>
            `<button type="button" class="chip" data-action="dropWord" data-index="${index}" aria-label="Remove ${escapeHtml(tag)}">${escapeHtml(tag)} ${uiIcon('close')}</button>`).join('');
    };
    const takeWord = () => {
        if (!word.value.trim()) return;
        tags = normalizeIconTags([...tags, ...normalizeIconTags(word.value)]);
        word.value = '';
        renderWords();
    };
    const keepDetails = () => Object.assign(details, { name: field('studioName').value.trim(), group: readGroupField(dialog.element), tags });
    const save = use => {
        takeWord();
        keepDetails();
        if (!details.group) {
            showNotice('Give the new group a name, or choose another one.');
            dialog.element.querySelector('[name="newGroup"]').focus();
        } else if (_studioSave(flat, use)) dialog.close();
    };
    word.addEventListener('input', () => { if (/[,;]/.test(word.value)) takeWord(); });
    word.addEventListener('change', takeWord);
    dialog.element.addEventListener('keydown', event => {
        // While composing, Enter accepts a word of the input method.
        if (event.key !== 'Enter' || isComposingKey(event) || !event.target.matches('input')) return;
        event.preventDefault();
        if (event.target === word && word.value.trim()) takeWord(); else save(false);
    });
    onAction(dialog.element, {
        save: () => save(false),
        use: () => save(true),
        dropWord: button => { tags.splice(Number(button.dataset.index), 1); renderWords(); word.focus(); }
    });
    // Closing without saving keeps what was typed for the next time.
    dialog.closed.then(() => { if (_studio && !_studio.saved) { takeWord(); keepDetails(); } });
    renderWords();
    listenToGroupField(dialog.element);
    if (typeof attachWordSuggestions === 'function') {
        attachWordSuggestions(dialog.element.querySelector('.studio-suggest'), {
            getName: () => field('studioName').value, getGroup: () => readGroupField(dialog.element), getWords: () => tags,
            addWord: added => { tags = normalizeIconTags([...tags, added]); renderWords(); }
        });
    }
}

/** flat: what _studioFlatten() made of the drawing. */
function _studioSave({ path, colors }, use) {
    refreshFromStorage();
    const { details, drawing, dialog, draftId, onSaved } = _studio;
    const { shapes, simplified } = fitStudioBudget(drawing.shapes);
    const own = details.filename ? findMyIcon(details.filename) : null;
    const previous = own && !own.published ? own : null;
    const filename = previous?.filename || createMyIconFilename();
    const icon = {
        ...previous, filename, path, colors, shapes: packStudioShapes(shapes),
        name: details.name || STUDIO_NAME_FALLBACK, group: details.group || STUDIO_GROUP_FALLBACK, tags: details.tags
    };
    const before = state.icons, uses = _studioForgetPreviews(filename);
    if (!saveMyIcon(icon)) return false;
    const after = state.icons;
    _studio.saved = true;
    _studioForgetDraft(draftId);
    dialog.close();
    onSaved?.(filename);
    if (use) useIcon(filename);
    // Let the caller close the Save dialog first so the library can take focus.
    else if (!onSaved && !previous) dialog.closed.then(() => revealSavedIcon(filename));
    const message = `“${findMyIcon(filename).name}” saved${uses ? `, also on ${plural(uses, 'label')}` : ''}.`
        + (simplified ? ' It is very detailed, so it was simplified.' : '');
    const share = ['open', 'review'].includes(getCommunity()?.mode) ? { label: 'Share it', run: () => openPublishIcon(filename) } : null;
    const apply = !previous && !onSaved && !use ? { label: 'Use on a label', run: () => useIcon(filename) } : null;
    const undo = previous ? { label: 'Undo', run: () => _studioUndoSave(filename, before, after) } : null;
    showNotice(message, 'success', undo || apply || share, apply && share);
    return true;
}

/** Labels that use an icon must be drawn again. Returns how many there are. */
function _studioForgetPreviews(filename) {
    const tags = state.tags.filter(tag => isIconUsed(filename, [tag]));
    forgetPreviews(tags);
    return tags.length;
}

function _studioUndoSave(filename, before, after) {
    refreshFromStorage();
    const icons = applyChange(after, before, state.icons, 'filename');
    if (icons.every((icon, index) => icon === state.icons[index])) {
        showNotice('This icon was changed since then, so it can no longer be undone.', 'error');
        return;
    }
    _studioForgetPreviews(filename);
    if (commitIcons(icons)) showNotice('Undone.', 'success');
}

function initStudio() {}
