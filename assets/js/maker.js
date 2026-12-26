// ============================================
// WORKBENCH
// ============================================
// One label at a time, typed and changed directly on its picture. It is either
// a new label (kept as a draft) or a saved one, whose changes save themselves.
//
// `_maker.label` can hold more than it shows: text and icons the layout has no
// room for, compartments in `spareCells`, and in `cellCount` how many of them
// the person asked for. _makerShown() is the part that gets saved. Labels are
// replaced, never modified, so an undo step is simply an earlier label.

const MAKER_DRAFT_KEY = 'infinitygrid_draft';
const MAKER_UNDO_STEPS = 50;
const MAKER_SAVE_DELAY = 400;
const MAKER_MIN_CELL_WIDTH = 11; // mm
const MAKER_HIDDEN = 'Done removes what is hidden.';
// The same conditions as in maker.css.
const MAKER_SMALL_SCREEN = '(max-width: 720px)';
const MAKER_FULL_SCREEN = '(min-width: 1000px) and (min-height: 700px)';

const MAKER_LAYOUTS = [
    ['1', '1', 'Icon and one line'],
    ['1', '2', 'Icon and two lines'],
    ['1t', '1', 'Icon above the text'],
    ['2h', '1', 'Two icons and one line'],
    ['0', '1', 'One line of text'],
    ['0', '2', 'Two lines of text'],
    ['0', '2c', 'Two columns of text'],
    ['1', '0', 'Icon only']
];

// Plate and content colours that are common as filament pairs.
const MAKER_COLORS = [
    ['White on black', '#000000', '#FFFFFF'],
    ['Black on white', '#FFFFFF', '#000000'],
    ['Black on yellow', '#F7C600', '#000000'],
    ['White on red', '#C4122F', '#FFFFFF'],
    ['White on blue', '#0A56A8', '#FFFFFF'],
    ['White on green', '#1B7A3D', '#FFFFFF'],
    ['Black on orange', '#F57C1F', '#000000'],
    ['Black on grey', '#A3A8AE', '#000000']
];

const _maker = {
    label: null,
    editingId: null,
    original: null,       // the edited label as it was when it was opened
    saved: null,          // the edited label as it is in state.tags now
    addedId: null,        // the saved label this new label was last added as
    parked: null,         // the new label, while a saved one is on the stage
    undo: [],
    redo: [],
    burst: '',            // the field being typed in or dragged: one undo step
    typedFrom: '',        // a text field's value when it got the focus
    unsaved: false,
    saveFailed: false,    // the last try; `unsaved` stays set until one works
    saveTimer: 0,
    section: 0,           // the compartment and icon the choices apply to
    iconIndex: 0,
    message: '',
    focusWhenShown: false
};

let _makerView = null;    // the screen's elements, once it exists

// ---------- Label changes ----------

function _makerIconCount(cell) {
    return CONFIG.leftLayouts[cell.leftLayout].iconCount;
}

function _makerTextCount(cell) {
    return CONFIG.rightLayouts[cell.rightLayout].textCount;
}

/** Print leaves out extra spaces. */
function _makerTidy(text) {
    return text.trim().replace(/\s+/g, ' ');
}

/** For the stage, so that a label looks there as it prints. */
function _makerTidyLabel(label) {
    const tidy = cell => ({ ...cell, texts: cell.texts.map(_makerTidy) });
    const next = tidy(label);
    for (const key of ['sections', 'spareCells']) if (label[key]) next[key] = label[key].map(tidy);
    return next;
}

/** The label as it is printed and saved: nothing its layout does not show. */
function _makerShown(label) {
    const strip = cell => ({
        ...cell,
        icons: cell.icons.map((icon, index) => index < _makerIconCount(cell) ? icon : null),
        texts: cell.texts.map((text, index) => index < _makerTextCount(cell) ? _makerTidy(text) : '')
    });
    const { name, ...shown } = strip(label);
    return normalizeTag({ ...shown, sections: (label.sections || []).map(strip) });
}

/** Whether text or icons are kept that the label's layout or size does not show. */
function _makerHides(label) {
    const filled = (items, from) => items.slice(from).some(item => item && (item.filename || item.trim()));
    return getCells(label).some(cell => filled(cell.icons, _makerIconCount(cell)) || filled(cell.texts, _makerTextCount(cell))) ||
        (label.spareCells || []).some(cell => filled(cell.icons, 0) || filled(cell.texts, 0));
}

/** Equal for labels that look and print the same. */
function _makerSignature(label) {
    const { id, name, createdAt, updatedAt, ...content } = _makerShown(label);
    return JSON.stringify(content);
}

/** Another layout with the same content. What does not fit is kept, not shown. */
function _makerWithLayout(cell, leftLayout, rightLayout) {
    // With room for one, show the one that is filled in.
    const forward = (items, count) => count === 1 && !items[0] && items[1] ? [items[1], items[0]] : items;
    const next = { ...cell, leftLayout, rightLayout };
    return { ...next, icons: forward(cell.icons, _makerIconCount(next)), texts: forward(cell.texts, _makerTextCount(next)) };
}

/** Put an icon in a place, or empty the place when `filename` is null. */
function _makerWithIcon(cell, index, filename) {
    const roomy = _makerIconCount(cell) ? cell : _makerWithLayout(cell, '1', cell.rightLayout);
    const target = Math.min(index, _makerIconCount(roomy) - 1);
    const icon = filename && {
        filename, svg: filename, name: getIconDisplayName({ filename, name: filename.replace(/\.svg$/i, '') })
    };
    return { ...roomy, icons: roomy.icons.map((current, each) => each === target ? icon : current) };
}

function _makerMaxCells(label) {
    const fitting = Math.floor(getLabelSize(label).width / MAKER_MIN_CELL_WIDTH);
    return Math.max(1, Math.min(CONFIG.maxSections, fitting));
}

/** Show the compartments asked for, as far as the size allows; the rest wait. */
function _makerWithCells(label, asked = label.cellCount ?? getCells(label).length) {
    const { sections = [], spareCells = [], ...rest } = label;
    const count = Math.min(asked, _makerMaxCells(label));
    const cells = [...sections, ...spareCells];
    // New ones start with text only: they are too narrow to spare room for an empty icon place.
    const { textAlign, iconSize, textSize } = label;
    const rightLayout = _makerTextCount(label) ? label.rightLayout : '1';
    while (cells.length < count - 1) cells.push(normalizeCell({ leftLayout: '0', rightLayout, textAlign, iconSize, textSize }));
    return { ...rest, cellCount: asked, sections: cells.slice(0, count - 1), spareCells: cells.slice(count - 1) };
}

/** Apply what changed elsewhere (copies, style, sync), except where this label changed too. */
function _makerMerge(label, before, after) {
    const [old, next, shown] = [before, after, label].map(_makerShown);
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const merged = { ...label };
    for (const key of new Set([...Object.keys(old), ...Object.keys(next)])) {
        if (!same(old[key], next[key]) && same(shown[key], old[key])) merged[key] = next[key];
    }
    return merged;
}

/** The size, shape and colours that new labels take over. */
function _makerLook({ size, customWidth, customHeight, labelShape, contentColor, backgroundColor } = {}) {
    return { size, customWidth, customHeight, labelShape, contentColor, backgroundColor };
}

/** The compartment the choices apply to. */
function _makerSection() {
    return Math.min(_maker.section, getCells(_maker.label).length - 1);
}

function _makerCell() {
    return getCells(_maker.label)[_makerSection()];
}

/** The place in that compartment that a picked icon goes to. */
function _makerIconIndex() {
    return Math.max(0, Math.min(_maker.iconIndex, _makerIconCount(_makerCell()) - 1));
}

function _makerCurrentIcon() {
    return _makerIconCount(_makerCell()) ? _makerCell().icons[_makerIconIndex()] : null;
}

/** The text shown in the current compartment. */
function _makerText() {
    const cell = _makerCell();
    return cell.texts.slice(0, _makerTextCount(cell)).join(' ').trim();
}

/** Every change of the label. Changes with the same `burst` are one undo step. */
function _makerChange(label, burst = '') {
    if (!burst || burst !== _maker.burst) _maker.undo = [..._maker.undo, _maker.label].slice(-MAKER_UNDO_STEPS);
    _maker.redo = [];
    _maker.burst = burst;
    const hid = _makerHides(_maker.label);
    _makerSet(label, burst);
    // As a message, because on a phone the suggestions cover the status.
    if (_maker.editingId && !hid && _makerHides(label)) _makerSay(MAKER_HIDDEN);
}

function _makerChangeCell(changes, burst) {
    _makerChange(withLabelCell(_maker.label, _makerSection(), changes), burst);
}

function _makerSet(label, burst = '') {
    _maker.label = label;
    _maker.message = '';
    _maker.unsaved = true;
    clearTimeout(_maker.saveTimer);
    if (burst) _maker.saveTimer = setTimeout(_makerSave, MAKER_SAVE_DELAY);
    else _makerSave();
    _makerRender(burst);
}

/** Undo, or redo with the lists swapped. */
function _makerStep(from, to) {
    // Undo inside a text field may already have brought the label back.
    const current = JSON.stringify(_maker.label);
    while (from.length && JSON.stringify(from.at(-1)) === current) from.pop();
    if (!from.length) return;
    to.push(_maker.label);
    _maker.burst = '';
    _makerSet(from.pop());
}

function _makerUndo() {
    _makerStep(_maker.undo, _maker.redo);
}

function _makerRedo() {
    _makerStep(_maker.redo, _maker.undo);
}

// ---------- Saving ----------

function _makerFindSaved(id) {
    return state.tags.find(tag => tag.id === id) || null;
}

/** Write waiting changes now: to the saved label, or to the draft. */
function _makerSave() {
    clearTimeout(_maker.saveTimer);
    if (!_maker.unsaved) return;
    // Another tab may have changed this label, or deleted it.
    if (_maker.editingId) refreshFromStorage();
    Object.assign(_maker, { unsaved: false, saveFailed: false });
    if (!_maker.editingId) {
        _makerSaveDraft();
        return;
    }
    const label = _makerShown(_maker.label);
    const { saved } = _maker;
    // An emptied label keeps its last version until there is something to save.
    if (hasContent(label) && _makerSignature(label) !== _makerSignature(saved)) {
        _maker.saved = { ...label, updatedAt: Date.now() };
        if (!saveTags(_maker.saved)) Object.assign(_maker, { saved, unsaved: true, saveFailed: true });
    }
    _makerRenderBar();
}

/**
 * Save before the next click, which may need the label. Not after a failed try:
 * its message would come back in the place of the button that is being pressed.
 */
function _makerSaveNow() {
    if (!_maker.saveFailed) _makerSave();
}

function _makerSaveDraft() {
    try {
        localStorage.setItem(MAKER_DRAFT_KEY, JSON.stringify({ label: _maker.label, addedId: _maker.addedId }));
    } catch (error) { /* a draft is not worth interrupting for */ }
}

function _makerReadDraft() {
    try {
        const { label, addedId } = JSON.parse(localStorage.getItem(MAKER_DRAFT_KEY));
        const draft = normalizeTag(label);
        // Saved labels have no waiting compartments, so normalizeTag drops them.
        const { cellCount, spareCells } = label;
        if (Number.isInteger(cellCount) && cellCount > 0 && cellCount <= CONFIG.maxSections) draft.cellCount = cellCount;
        if (Array.isArray(spareCells)) draft.spareCells = spareCells.slice(0, CONFIG.maxSections - getCells(draft).length).map(normalizeCell);
        return { label: _makerTidyLabel(draft), addedId: typeof addedId === 'string' ? addedId : null };
    } catch (error) {
        return null;
    }
}

/** Without an icon, the place kept for one would print as a gap: the text takes it. */
function _makerCloseGap(label) {
    const close = cell => (cell.icons.some(Boolean) || !cell.texts.some(Boolean) ? cell : { ...cell, leftLayout: '0' });
    return { ...close(label), ...(label.sections && { sections: label.sections.map(close) }) };
}

function _makerAdd() {
    const label = _makerCloseGap(_makerShown(_maker.label));
    const added = _makerFindSaved(_maker.addedId);
    if (!hasContent(label)) {
        _makerSay('Type something or pick an icon first.');
    } else if (added && _makerSignature(added) === _makerSignature(label)) {
        _makerSay(`Change the ${_makerText() ? 'text' : 'label'} to add another.`);
    } else {
        const { updatedAt, ...tag } = { ...label, id: generateId(), createdAt: Date.now() };
        if (!saveTags(tag)) return;
        _maker.addedId = tag.id;
        _maker.burst = '';
        _makerSaveDraft();
        _makerSay('Added. Type the next one.');
        _makerFlyToTray(tag.id);
    }
    _makerFocusText();
}

// ---------- New and saved labels ----------

/** Put a label on the stage with a clean history. */
function _makerPut(label) {
    Object.assign(_maker, {
        label: _makerTidyLabel(label), undo: [], redo: [], burst: '', unsaved: false, saveFailed: false, section: 0, iconIndex: 0, message: ''
    });
    clearTimeout(_maker.saveTimer);
    _makerRender();
    emitStoreChange('editing');
}

/** Back to the new label, exactly as it was left. */
function _makerUnpark() {
    const { label, addedId } = _maker.parked;
    Object.assign(_maker, { editingId: null, original: null, saved: null, parked: null, addedId });
    _makerPut(label);
}

/**
 * Finish editing a saved label. What changed can be taken back in one step.
 * Returns false, and stays, while the changes cannot be saved.
 */
function _makerLeave() {
    _makerSave();
    if (_maker.saveFailed) return false;
    if (!_maker.editingId) return true;
    const { original } = _maker;
    const saved = _makerFindSaved(_maker.editingId);
    const emptied = !hasContent(_makerShown(_maker.label));
    const changed = Boolean(saved) && _makerSignature(saved) !== _makerSignature(original);
    _makerUnpark();
    if (saved && (changed || emptied)) {
        showNotice(emptied ? `A label cannot be empty, so “${saved.name}” was kept.` : `Changes to “${saved.name}” saved.`, 'success',
            changed ? { label: 'Undo changes', run: () => _makerRestore(original, saved) } : null);
    }
    return true;
}

/** Back to `original`, unless the label was changed again since it was `left`. */
function _makerRestore(original, left) {
    refreshFromStorage();
    const current = _makerFindSaved(original.id);
    if (!current) showNotice('That label is no longer in your labels.', 'error');
    else if (_makerSignature(current) !== _makerSignature(left)) showNotice('This label was changed since then, so it stays as it is.', 'error');
    else if (saveTags(original)) showNotice(`“${original.name}” is back as it was.`, 'success');
}

/** Edit a saved label. */
function loadLabel(id) {
    if (!_makerFindSaved(id)) return;
    if (_maker.editingId !== id && _makerLeave()) {
        const saved = _makerFindSaved(id);
        if (!saved) return;
        _maker.parked = { label: _maker.label, addedId: _maker.addedId };
        Object.assign(_maker, { editingId: id, original: saved, saved });
        _makerPut(saved);
    }
    _makerReveal();
}

/** Put an icon on the current label, in an empty place if there is one. */
function useIcon(filename) {
    if (!ICON_FILENAME.test(filename)) return;
    const cell = _makerCell();
    const empty = cell.icons.slice(0, _makerIconCount(cell)).findIndex(icon => !icon);
    if (empty >= 0) _maker.iconIndex = empty;
    _makerPickIcon(filename);
    _makerReveal();
}

function getEditingId() {
    return _maker.editingId;
}

/** A copy of the label on the workbench, or null before there is one. */
function getWorkbenchTag() {
    return _maker.label && _makerShown(_maker.label);
}

function _makerPickIcon(filename) {
    _makerChangeCell(_makerWithIcon(_makerCell(), _makerIconIndex(), filename));
}

function _makerFollowStore(kind) {
    if (kind === 'icons') _makerRender();
    if (kind === 'settings' && _makerView) _makerRenderNote();
    if (kind !== 'tags') return;
    const saved = _makerFindSaved(_maker.editingId);
    if (_maker.editingId && !saved) {
        const { label, original } = _maker;
        // Another tab deleted it in the middle of a change here.
        const typed = (_maker.unsaved || _makerIsTyping()) && hasContent(label) && _makerSignature(label) !== _makerSignature(original);
        _makerUnpark();
        if (typed) _makerChange({ ...label, id: _maker.label.id });
        _makerSay(typed ? 'That label was deleted. Your text is here as a new one.' : 'That label was deleted, so here is a new one.');
    } else if (saved !== _maker.saved) {
        const merge = label => _makerMerge(label, _maker.saved, saved);
        const { label, undo, redo, original } = _maker;
        Object.assign(_maker, { label: merge(label), undo: undo.map(merge), redo: redo.map(merge), original: merge(original), saved });
        _makerRender();
    } else {
        _makerRenderBar();
    }
    // Something was saved, so there may be room again.
    if (_maker.saveFailed) _maker.saveTimer = setTimeout(_makerSave, MAKER_SAVE_DELAY);
}

// ---------- The label on the stage ----------

/** Place a box given in mm on the label; maker.css turns these into pixels. */
function _makerBox({ x, y, w, h }) {
    return `--x:${x};--y:${y};--bw:${w};--bh:${h}`;
}

/** Size and position that make typed text look exactly as it is printed. */
function _makerTextStyle(slot, text, align) {
    const { zone } = slot;
    const { fontSize, x: start } = fitText(text, slot, align);
    // The field fills the whole zone, so it is easy to hit; padding moves its
    // centre to where the text is drawn.
    const down = 2 * (slot.centerY - zone.y - zone.h / 2);
    const right = 2 * (slot.x + slot.w / 2 - zone.x - zone.w / 2);
    const x = align === 'left' ? Math.min(zone.x, start) : zone.x;
    const padding = align === 'left'
        ? { left: start - x, right: 0 }
        : { left: Math.max(0, right), right: Math.max(0, -right) };
    return `${_makerBox({ x, y: zone.y, w: zone.x + zone.w - x, h: zone.h })};--font:${fontSize * SVG_TEXT_SCALE};` +
        `--pt:${Math.max(0, down)};--pb:${Math.max(0, -down)};--pl:${padding.left};--pr:${padding.right}`;
}

function _makerPlaceholder(slot) {
    return slot.index ? 'Second line' : 'Type here';
}

function _makerTextHtml(slot, cell, isLast, cellName) {
    const text = cell.texts[slot.index];
    const place = _makerPlaceholder(slot);
    return `<input type="text" class="maker-slot maker-text" data-key="text-${slot.section}-${slot.index}" data-section="${slot.section}" data-index="${slot.index}"
        style="${_makerTextStyle(slot, text || place, cell.textAlign)}" data-align="${cell.textAlign}" value="${escapeHtml(text)}" placeholder="${place}"
        aria-label="${slot.index ? 'Second text' : 'Text'}${cellName}" maxlength="500" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="${isLast ? 'done' : 'next'}">`;
}

function _makerIconHtml(slot, cell, cellName) {
    const icon = cell.icons[slot.index];
    const label = `${icon ? `Icon: ${getIconDisplayName(icon)}. Change it` : 'Choose an icon'}${cellName}`;
    const { zone } = slot;
    return `<button type="button" class="maker-slot maker-icon" data-action="icon" data-key="icon-${slot.section}-${slot.index}" data-section="${slot.section}" data-index="${slot.index}"
        style="${_makerBox(zone)}" ${icon ? '' : 'data-empty'} aria-label="${escapeHtml(label)}">
        <span class="maker-slot" style="${_makerBox({ x: slot.x - zone.x, y: slot.y - zone.y, w: slot.w, h: slot.h })}">${icon ? '' : uiIcon('add')}</span></button>`;
}

function _makerCellName(cells, slot) {
    return cells.length > 1 ? `, compartment ${slot.section + 1}` : '';
}

function _makerFaceHtml(label) {
    const cells = getCells(label);
    const slots = layoutLabel(label);
    const lastText = slots.findLast(slot => slot.type === 'text');
    const controls = slots.map(slot => {
        const cellName = _makerCellName(cells, slot);
        return slot.type === 'text' ? _makerTextHtml(slot, cells[slot.section], slot === lastText, cellName) : _makerIconHtml(slot, cells[slot.section], cellName);
    });
    return controls.join('') + (cells.length > 1 ? '<span class="maker-slot maker-mark"></span>' : '');
}

/** Replace the HTML and keep the focus and the selection where they were. */
function _makerSetHtml(container, html) {
    const focused = container.contains(document.activeElement) ? document.activeElement : null;
    const { key } = focused?.dataset || {};
    const selection = focused?.matches('.maker-text') ? [focused.selectionStart, focused.selectionEnd] : null;
    // A field that is replaced reports a change, but nobody left it.
    _makerView.replacing = true;
    container.innerHTML = html;
    _makerView.replacing = false;
    const next = key && container.querySelector(`[data-key="${key}"]`);
    if (!next) return;
    next.focus({ preventScroll: true });
    if (selection) next.setSelectionRange(...selection);
}

function _makerRenderStage() {
    const { plate, drawing } = _makerView;
    const label = _maker.label;
    plate.style.setProperty('--content', getPrintColors(label).content);
    _makerSetHtml(plate, renderPlateHtml(label, _makerFaceHtml(label)));
    // The old drawing stays until the new one is ready.
    plate.querySelector('.label-face').prepend(drawing);
    _makerDrawFace(label);
    _makerMarkCurrent();
}

async function _makerDrawFace(label) {
    _makerView.drawnLabel = label;
    try {
        const next = new Image();
        next.src = svgToDataUrl(await generateSVGString(withPrintColors(label), false, { skipText: true }));
        await next.decode();
        if (_makerView.drawnLabel === label) _makerView.drawing.src = next.src;
    } catch (error) {
        console.error('The label could not be drawn:', error);
    }
}

function _makerFitTexts() {
    const cells = getCells(_maker.label);
    const drawn = getCells(_makerView.drawnLabel);
    // A resized screw changes all the hit areas beside it. Keep the actual
    // input nodes so typing, the caret and the browser's Undo are uninterrupted.
    const redraw = cells.some((cell, index) => cell.icons !== drawn[index].icons);
    for (const slot of layoutLabel(_maker.label)) {
        const cell = cells[slot.section];
        if (slot.type === 'text') {
            const input = _makerView.plate.querySelector(`[data-key="text-${slot.section}-${slot.index}"]`);
            input.setAttribute('style', _makerTextStyle(slot, cell.texts[slot.index] || _makerPlaceholder(slot), cell.textAlign));
        } else if (redraw) {
            const button = _makerView.plate.querySelector(`[data-key="icon-${slot.section}-${slot.index}"]`);
            button.outerHTML = _makerIconHtml(slot, cell, _makerCellName(cells, slot));
        }
    }
    if (redraw) {
        _makerDrawFace(_maker.label);
        _makerMarkCurrent();
    }
}

/** Show which compartment and icon the choices apply to, when there are several. */
function _makerMarkCurrent() {
    const { plate } = _makerView;
    const icons = [...plate.querySelectorAll('.maker-icon')];
    for (const icon of icons) {
        const current = Number(icon.dataset.section) === _makerSection() && Number(icon.dataset.index) === _makerIconIndex();
        if (icons.length > 1) icon.setAttribute('aria-pressed', String(current));
    }
    const { width, height } = getLabelSize(_maker.label);
    const w = width / getCells(_maker.label).length;
    plate.querySelector('.maker-mark')?.setAttribute('style', _makerBox({ x: _makerSection() * w, y: height, w, h: 0 }));
}

// ---------- Around the stage ----------

function _makerScrewNote(cell) {
    const filename = cell.icons[0]?.filename;
    const size = _makerIconCount(cell) && getIconNaturalSize(filename);
    if (!size) return '';
    const slot = layoutLabel(_maker.label).find(item => item.type === 'icon' && item.section === _makerSection());
    const scale = slot.w >= size.width * 0.97 ? 'Real size' : 'Scaled to fit';
    return `<p>${escapeHtml(describeGeneratedIcon(filename))} · ${scale}</p>`;
}

/** Under the label: a print warning and an offer to draw a screw, or a remark. */
function _makerRenderNote() {
    const cell = _makerCell();
    const screw = suggestScrew(_makerText());
    const offer = screw && !cell.icons.some(icon => icon?.filename === screw.filename) ? screw : null;
    const shown = _makerShown(_maker.label);
    const risk = getNozzleWarning(shown, state.settings.colours, _makerRenderNote);
    const warning = risk?.message || getPrintWarnings(shown)[0];
    let html = '';
    // Beside the offer there is only room for the warning itself, not its advice.
    if (warning) html = `<p class="maker-warning">${escapeHtml(offer ? warning.replace(/\. .*/, '.') : warning)}</p>`;
    if (risk?.canEnlarge) html += `<button type="button" class="btn btn-sm" data-action="enlarge" data-section="${risk.section}">Enlarge icon</button>`;
    if (offer) html += `<button type="button" class="maker-offer" data-action="screw">
        <img src="${escapeHtml(buildIconUrl(offer.filename))}" alt="">
        <span><span>Draw this ${escapeHtml(offer.label)}</span><br><small>Second line “${escapeHtml(offer.texts[1])}”</small></span></button>`;
    if (!html) html = _makerScrewNote(cell);
    _makerView.offer = offer;
    if (html !== _makerView.noteHtml) _makerView.note.innerHTML = html;
    _makerView.noteHtml = html;
}

/** Whether the line beside the buttons must be seen now. */
function _makerHasNews() {
    return Boolean(_maker.message) || _maker.saveFailed;
}

/** That line: news, or else how the label is kept. */
function _makerStatus() {
    const { label, editingId, message, saveFailed, undo } = _maker;
    if (saveFailed) return 'Not saved yet. Done tries again.';
    if (message) return message;
    if (!editingId) {
        if (label.labelShape === 'plain') return describeFlatSize(label);
        const { width, height } = getLabelSize(label);
        return `${width} × ${height} mm`;
    }
    if (!hasContent(label)) return 'The last version is kept until you add something.';
    // Without a step to undo nothing was changed, so nothing gets lost either.
    return undo.length && _makerHides(label) ? MAKER_HIDDEN : 'Saves as you go.';
}

function _makerRenderBar() {
    if (!_makerView) return;
    const view = _makerView;
    const editing = Boolean(_maker.editingId);
    const label = _makerShown(_maker.label);
    const filled = hasContent(label);
    view.maker.toggleAttribute('data-editing', editing);
    view.title.textContent = !editing ? 'New label' : filled ? `Editing “${label.name}”` : 'Editing an empty label';
    view.status.textContent = _makerStatus();
    view.status.toggleAttribute('data-message', _makerHasNews());
    view.download.hidden = !filled;
    view.duplicate.hidden = !editing;
    view.done.hidden = !editing;
    view.add.hidden = editing;
    view.undo.hidden = !_maker.undo.length;
    view.starters.hidden = editing || filled || state.tags.length > 0;
    view.screws.hidden = !view.starters.hidden;
    _makerRenderSuggestions();
}

/**
 * The icons that fit the text, right under the label. A phone has no room for
 * them beside the name, so there they take its place, only while typing.
 */
function _makerRenderSuggestions() {
    const { maker, suggestions, says } = _makerView;
    const small = _makerIsSmall();
    const wanted = !_makerHasNews() && (!small || _makerIsTyping());
    const icons = wanted ? suggestIcons(_makerText(), small ? 4 : 5) : [];
    const current = _makerCurrentIcon()?.filename;
    const html = icons.map(icon => {
        const name = escapeHtml(getIconDisplayName(icon));
        return `<button type="button" class="tile-picture" data-action="suggestion" data-value="${escapeHtml(icon.filename)}"
            aria-label="${name}" title="${name}"><img src="${escapeHtml(buildIconUrl(icon.filename))}" alt=""></button>`;
    }).join('');
    // Replacing the button that was just used would lose the keyboard focus.
    if (html !== _makerView.suggestionsHtml) suggestions.innerHTML = html;
    _makerView.suggestionsHtml = html;
    for (const button of suggestions.children) button.setAttribute('aria-pressed', String(button.dataset.value === current));
    suggestions.hidden = !icons.length;
    says.hidden = small && icons.length > 0;
    maker.toggleAttribute('data-suggesting', icons.length > 0);
}

function _makerSay(message) {
    _maker.message = message;
    _makerRenderBar();
}

/** A small picture of a layout, from the same measurements the real label uses. */
function _makerLayoutPicture(leftLayout, rightLayout) {
    const { width, height } = CONFIG.baseSizes['1u'];
    const marks = layoutCell(normalizeCell({ leftLayout, rightLayout }), { x: 0, width, height }).map(slot => {
        const x = slot.x + slot.w / 2, y = slot.centerY;
        if (slot.type === 'icon') {
            const r = slot.h * 0.44, side = r * 0.866, hole = r * 0.42;
            return `<path fill-rule="evenodd" d="M${x} ${y - r}l${side} ${r / 2}v${r}l${-side} ${r / 2}l${-side} ${-r / 2}v${-r}z
                M${x - hole} ${y}a${hole} ${hole} 0 1 0 ${2 * hole} 0a${hole} ${hole} 0 1 0 ${-2 * hole} 0z"/>`;
        }
        const h = Math.min(slot.h * 0.5, 3.4), w = Math.min(slot.w * 0.8, 20) * (rightLayout === '2' && slot.index ? 0.65 : 1);
        return `<rect x="${x - w / 2}" y="${y - h / 2}" width="${w}" height="${h}" rx="0.7"/>`;
    });
    return `<svg viewBox="0 0 ${width} ${height}" aria-hidden="true"><rect class="maker-picture-plate" width="${width}" height="${height}" rx="1.2"/>${marks.join('')}</svg>`;
}

/** Buttons of which one is chosen. choices: [{ value, html, name?, title?, disabled? }] */
function _makerChoices(action, selected, choices, className = '') {
    return choices.map(({ value, html, name = '', title = '', disabled = false }) => `
        <button type="button" class="${className}" data-action="${action}" data-value="${value}" data-key="${action}-${value}" aria-pressed="${value === selected}"
            ${name ? `aria-label="${escapeHtml(name)}"` : ''} ${title ? `title="${escapeHtml(title)}"` : ''} ${disabled ? 'disabled' : ''}>${html}</button>`).join('');
}

function _makerSegmented(label, action, selected, choices) {
    return `<div class="segmented" role="group" aria-label="${label}">${_makerChoices(action, selected, choices)}</div>`;
}

// Only flat plates are sized by their outside edges. Keep the saved face
// unchanged when opening older labels or switching mounting systems.
function _makerSizeMargin(label) {
    return label.labelShape === 'plain' ? PLATE.plainMargin : 0;
}

function _makerSizeHtml(label) {
    const sizes = Object.entries(CONFIG.baseSizes).map(([value, size]) => ({ value, html: size.short, name: size.label, title: size.hint }));
    const shape = CONFIG.labelShapes[label.labelShape].label;
    const toggle = (panel, text, title) => `
        <button type="button" class="btn maker-toggle" data-action="panel" data-value="${panel}" data-key="panel-${panel}"
            aria-expanded="${_makerView.openPanel === panel}" title="${title}"><span class="truncate">${escapeHtml(text)}</span>${uiIcon('forward')}</button>`;
    const measure = (key, name) => {
        const { min, max, fallback } = CONFIG[key];
        const margin = _makerSizeMargin(label);
        return `
            <label class="maker-measure"><span>${name}</span><input type="number" inputmode="decimal" step="0.5" min="${min + margin}" max="${max + margin}"
                data-field="${key}" data-key="${key}" value="${(label[key] ?? fallback) + margin}"><span>mm</span>
                <span class="hint">${min + margin} to ${max + margin}</span></label>`;
    };
    const measures = label.size !== 'custom' ? '' : `
        <div class="maker-measures">
            ${measure('customWidth', label.labelShape === 'plain' ? 'Outer width' : 'Width')}
            ${label.labelShape === 'plain' ? measure('customHeight', 'Outer height') : '<p class="hint">With the flat plate you can set the height too.</p>'}
        </div>`;
    return `
        <div class="maker-size">
            <span class="field-label" aria-hidden="true">Size</span>
            ${_makerSegmented('Size', 'size', label.size, sizes)}
            <div class="maker-toggles">
                ${toggle('shape', `Shape: ${shape}`, 'Shape of the plate')}
                ${toggle('style', 'Style', 'Colours, sizes, compartments and copies')}
            </div>
        </div>
        ${measures}`;
}

function _makerShapeHtml(label) {
    const shapes = Object.entries(CONFIG.labelShapes).map(([value, shape]) => ({
        value,
        html: `<span class="maker-shape-picture">${renderPlateHtml({ ..._makerLook(label), labelShape: value, size: '1u' }, '')}</span>
            <strong>${escapeHtml(shape.label)}</strong><span class="hint">${escapeHtml(shape.hint)}</span>`
    }));
    return `<div class="maker-panel maker-shapes" role="group" aria-label="Plate shape">${_makerChoices('shape', label.labelShape, shapes, 'tile')}</div>`;
}

function _makerColorsHtml(label) {
    const { base, content } = getPrintColors(label);
    const chosen = MAKER_COLORS.findIndex(([, plate, ink]) => plate === base && ink === content);
    const custom = _makerView.customColors || chosen < 0;
    const swatches = MAKER_COLORS.map(([name, plate, ink], index) => ({
        value: String(index), name, title: name, html: `<span style="background:${plate};color:${ink}">A</span>`
    }));
    const picker = (field, name, color) => `
        <label class="maker-color"><input type="color" data-field="${field}" data-key="${field}" value="${color.toLowerCase()}"><span>${name}</span></label>`;
    return `
        <div class="field maker-wide">
            <span class="field-label">Colours</span>
            <div class="maker-swatches" role="group" aria-label="Colours">
                ${_makerChoices('color', custom ? '' : String(chosen), swatches, 'maker-swatch')}
                <button type="button" class="chip" data-action="customColors" data-key="customColors" aria-pressed="${custom}">Custom colours</button>
            </div>
            ${custom ? `<div class="row">${picker('backgroundColor', 'Plate', base)}${picker('contentColor', 'Text and icon', content)}</div>` : ''}
        </div>`;
}

function _makerCellsHtml(label) {
    const count = getCells(label).length;
    const most = _makerMaxCells(label);
    const counts = [1, 2, 3, 4].map(value => ({
        value: String(value), html: value, name: value === 1 ? 'No compartments' : `${value} compartments`, disabled: value > most && value !== count
    }));
    const hint = most === CONFIG.maxSections ? 'For divided bins.'
        : `Each needs ${MAKER_MIN_CELL_WIDTH} mm, so ${most === 1 ? 'one' : most} at most.`;
    return `
        <div class="field">
            <span class="field-label">Compartments</span>
            ${_makerSegmented('Compartments', 'cells', String(count), counts)}
            <p class="hint">${hint}</p>
        </div>`;
}

function _makerStyleHtml(label) {
    const cell = _makerCell();
    const where = getCells(label).length > 1 ? `, compartment ${_makerSection() + 1}` : '';
    const copies = label.copies || 1;
    const slider = (key, name) => `
        <div class="field">
            <label for="maker-${key}">${name}${where} <output>${cell[key]}%</output></label>
            <input type="range" id="maker-${key}" min="10" max="100" step="5" data-field="${key}" data-key="${key}" value="${cell[key]}">
        </div>`;
    return `
        <div class="maker-panel maker-style">
            ${_makerColorsHtml(label)}
            ${_makerTextCount(cell) ? slider('textSize', 'Text size') : ''}
            ${_makerIconCount(cell) ? slider('iconSize', 'Icon size') : ''}
            <div class="field">
                <span class="field-label">Alignment${where}</span>
                ${_makerSegmented('Alignment', 'align', cell.textAlign, [{ value: 'center', html: 'Centred' }, { value: 'left', html: 'Left' }])}
            </div>
            ${_makerCellsHtml(label)}
            <div class="field">
                <span class="field-label">Copies to print</span>
                <div><span class="stepper" role="group" aria-label="Copies to print">
                    <button type="button" data-action="copies" data-value="-1" data-key="copies-less" aria-label="One copy fewer" ${copies <= 1 ? 'disabled' : ''}>−</button>
                    <output>${copies}</output>
                    <button type="button" data-action="copies" data-value="1" data-key="copies-more" aria-label="One copy more" ${copies >= CONFIG.maxCopies ? 'disabled' : ''}>+</button>
                </span></div>
            </div>
        </div>`;
}

function _makerLayoutHtml(label) {
    const cell = _makerCell();
    const current = `${cell.leftLayout}-${cell.rightLayout}`;
    const layouts = MAKER_LAYOUTS.map(([left, right, name]) => ({ left, right, name }));
    // Labels from older versions may have an arrangement that is not offered here.
    if (!layouts.some(({ left, right }) => `${left}-${right}` === current)) {
        layouts.push({ left: cell.leftLayout, right: cell.rightLayout, name: 'The arrangement this label has now' });
    }
    const several = getCells(label).length > 1;
    const title = several ? `Layout of compartment ${_makerSection() + 1}` : 'Layout';
    return `
        <div class="field">
            ${several ? `<span class="field-label">${title}</span>` : ''}
            <div class="maker-layouts" role="group" aria-label="${title}">
                ${_makerChoices('layout', current, layouts.map(({ left, right, name }) => ({
                    value: `${left}-${right}`, name, title: name, html: _makerLayoutPicture(left, right)
                })), 'tile')}
            </div>
        </div>`;
}

function _makerRenderChoices() {
    const label = _maker.label;
    const { openPanel, choices } = _makerView;
    const panel = openPanel === 'shape' ? _makerShapeHtml(label) : openPanel === 'style' ? _makerStyleHtml(label) : '';
    _makerSetHtml(choices, _makerSizeHtml(label) + panel + _makerLayoutHtml(label));
}

function _makerUpdatePicker() {
    const icon = _makerCurrentIcon();
    _makerView.picker.update({
        selected: icon?.filename || null,
        text: _makerText(),
        canRemove: Boolean(icon),
        suggest: _makerIsSmall() // elsewhere the bar has them all the time
    });
}

/** Update the screen. `burst` names the field in use, which must not be rebuilt. */
function _makerRender(burst = '') {
    if (!_makerView) return;
    if (burst.startsWith('text-')) _makerFitTexts();
    else _makerRenderStage();
    if (!burst) _makerRenderChoices();
    _makerRenderNote();
    _makerRenderBar();
    _makerUpdatePicker();
}

// ---------- Focus and motion ----------

function _makerIsTyping() {
    return Boolean(document.activeElement?.matches('.maker-text'));
}

function _makerIsSmall() {
    return matchMedia(MAKER_SMALL_SCREEN).matches;
}

function _makerHasMouse() {
    return matchMedia('(hover: hover) and (pointer: fine)').matches;
}

/** Select the first text. A phone's keyboard only comes up when a person asks for it. */
function _makerFocusText() {
    const input = _makerView?.plate.querySelector('.maker-text');
    if (!input || !(_makerIsTyping() || _makerHasMouse())) return;
    input.focus({ preventScroll: true });
    input.select();
}

function _makerReducedMotion() {
    return matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function _makerScrollTo(element) {
    element.scrollIntoView({ block: 'start', behavior: _makerReducedMotion() ? 'auto' : 'smooth' });
}

/** Show the workbench, wherever the person is now. */
function _makerReveal() {
    if (!_makerView) return;
    if (document.getElementById('labels').hidden) {
        _maker.focusWhenShown = true;
        navigate('labels');
        return;
    }
    const { top, bottom } = _makerView.top.getBoundingClientRect();
    if (top < 0 || bottom > innerHeight) _makerScrollTo(_makerView.maker);
    _makerFocusText();
}

function _makerShowIconPanel() {
    const { icons, top, picker } = _makerView;
    // Where the height is short, an open panel has taken the place of the icons.
    if (getComputedStyle(icons).display === 'none') {
        _makerView.openPanel = '';
        _makerRenderChoices();
    }
    // The stage stays in place while the page scrolls under it.
    const covered = getComputedStyle(top).position === 'sticky' ? top.offsetHeight : 0;
    const position = icons.getBoundingClientRect().top;
    if (position < covered || position > innerHeight * 0.5) _makerScrollTo(icons);
    if (_makerHasMouse()) picker.focusSearch();
}

/** The added label travels to its place in the tray. */
function _makerFlyToTray(id) {
    if (!_makerView || _makerReducedMotion()) return;
    const plate = _makerView.plate.querySelector('.label-plate');
    const from = plate.getBoundingClientRect();
    const target = document.querySelector(`#tray img[data-preview="${id}"]`)?.closest('.label-plate').getBoundingClientRect();
    const visible = target?.width && target.top < innerHeight && target.bottom > 0;
    // On small screens the tray is further down the page.
    const to = visible ? target : { left: from.left + from.width / 4, top: innerHeight, width: from.width / 2 };

    const ghost = document.createElement('div');
    ghost.className = 'maker-plate maker-ghost';
    ghost.inert = true;
    ghost.style.cssText = `left:${from.left}px;top:${from.top}px;width:${from.width}px;--content:${getPrintColors(_maker.label).content}`;
    ghost.append(plate.cloneNode(true));
    const typed = plate.querySelectorAll('.maker-text');
    ghost.querySelectorAll('.maker-text').forEach((input, index) => { input.value = typed[index].value; });
    document.body.append(ghost);
    ghost.animate([
        { transform: 'none', opacity: 1 },
        { transform: `translate(${to.left - from.left}px, ${to.top - from.top}px) scale(${to.width / from.width})`, opacity: visible ? 0.9 : 0 }
    ], { duration: 420, easing: 'cubic-bezier(0.3, 0, 0.2, 1)' }).finished.finally(() => ghost.remove());
}

// ---------- Events ----------

function _makerDone() {
    _makerLeave();
    _makerFocusText();
}

function _makerFinish() {
    if (_maker.editingId) _makerDone();
    else _makerAdd();
}

function _makerDuplicate() {
    _makerSave();
    if (_maker.saveFailed) return;
    const copy = duplicateTag(_maker.editingId);
    if (copy) loadLabel(copy.id);
}

function _makerAcceptScrew() {
    const { filename, texts: [first, second] } = _makerView.offer;
    const cell = _makerWithIcon(_makerCell(), 0, filename);
    _maker.iconIndex = 0;
    _makerChangeCell({ ...cell, rightLayout: _makerTextCount(cell) < 2 ? '2' : cell.rightLayout, texts: [first, second] });
}

function _makerSetSize(changes, burst) {
    const before = getCells(_maker.label).length;
    _makerChange(_makerWithCells({ ..._maker.label, ...changes }), burst);
    const after = getCells(_maker.label).length;
    if (after < before) {
        _makerSay(`This size fits ${plural(after, 'compartment')}. ${_maker.editingId ? 'Done removes the others.' : 'The others come back in a bigger size.'}`);
    }
}

/** A typed size out of range becomes the nearest one that is allowed. */
function _makerLimitSize({ dataset: { field }, valueAsNumber }) {
    if (!CONFIG[field]?.max || !Number.isFinite(valueAsNumber)) return;
    const { min, max } = CONFIG[field];
    const face = valueAsNumber - _makerSizeMargin(_maker.label);
    const value = Math.min(max, Math.max(min, face));
    if (value !== face) _makerSetSize({ [field]: value }, field);
}

/** Point the choices at the compartment and icon that were pressed. */
function _makerChooseSlot(element) {
    const section = Number(element.dataset.section);
    const sameSection = section === _makerSection();
    const iconIndex = element.matches('.maker-icon') ? Number(element.dataset.index) : sameSection ? _maker.iconIndex : 0;
    if (sameSection && iconIndex === _maker.iconIndex) return;
    Object.assign(_maker, { section, iconIndex });
    _makerMarkCurrent();
    _makerRenderChoices();
    _makerRenderNote();
    _makerUpdatePicker();
}

const _makerActions = {
    // The second click of a double click is not meant for the next label.
    add: (button, event) => { if (event.detail < 2) _makerAdd(); },
    done: (button, event) => { if (event.detail < 2) _makerDone(); },
    duplicate: _makerDuplicate,
    download: () => openLabelDownload(getEditingId() ? _makerShown(_maker.label) : _makerCloseGap(_makerShown(_maker.label))),
    undo: _makerUndo,
    icon: button => { _makerChooseSlot(button); _makerShowIconPanel(); },
    suggestion: button => _makerPickIcon(button.dataset.value),
    screw: _makerAcceptScrew,
    enlarge: button => _makerChange(withLabelCell(_maker.label, Number(button.dataset.section), { iconSize: 100 })),
    startScrew: () => openScrewBuilder(),
    startList: () => openBulkAdd(),
    startText: () => {
        _makerChangeCell(_makerWithLayout(_makerCell(), '0', '1'));
        _makerView.plate.querySelector('.maker-text').focus();
    },
    size: button => _makerSetSize({ size: button.dataset.value }),
    panel: button => {
        _makerView.openPanel = _makerView.openPanel === button.dataset.value ? '' : button.dataset.value;
        _makerRenderChoices();
    },
    shape: button => _makerChange({ ..._maker.label, labelShape: button.dataset.value }),
    color: button => {
        const [, backgroundColor, contentColor] = MAKER_COLORS[button.dataset.value];
        _makerView.customColors = false;
        _makerChange({ ..._maker.label, backgroundColor, contentColor });
    },
    customColors: () => {
        _makerView.customColors = !_makerView.customColors;
        _makerRenderChoices();
    },
    align: button => _makerChangeCell({ textAlign: button.dataset.value }),
    cells: button => {
        const count = Number(button.dataset.value);
        const label = _maker.label;
        const iconless = count > 1 && _makerTextCount(label) && !label.icons.some(Boolean);
        _makerChange(_makerWithCells(iconless ? { ...label, leftLayout: '0' } : label, count));
    },
    copies: button => _makerChange({ ..._maker.label, copies: (_maker.label.copies || 1) + Number(button.dataset.value) }),
    layout: button => _makerChangeCell(_makerWithLayout(_makerCell(), ...button.dataset.value.split('-')))
};

function _makerTypeText({ dataset: { section, index, key }, value }) {
    const cell = getCells(_maker.label)[section];
    const texts = cell.texts.map((text, each) => each === Number(index) ? value : text);
    const changes = { texts };
    if (_makerIconCount(cell) && isGeneratedIcon(cell.icons[0]?.filename)) {
        // Start from the same screw for the entire edit. An unfinished size
        // must not leave behind a valid intermediate size such as M4×2.
        const start = key === _maker.burst ? _maker.undo.at(-1) : null;
        const before = start ? getCells(start)[section] || cell : cell;
        const original = before.icons[0]?.filename;
        const filename = updatedScrewFilename(original, texts.slice(0, _makerTextCount(cell)));
        if (filename !== cell.icons[0].filename) {
            changes.icons = filename === original ? before.icons : _makerWithIcon(cell, 0, filename).icons;
        }
    }
    _makerChange(withLabelCell(_maker.label, Number(section), changes), key);
}

/** Typing on the label, and dragging or typing in the choices. */
function _makerInput({ target }) {
    const { field } = target.dataset;
    if (target.matches('.maker-text')) {
        _makerTypeText(target);
    } else if (field === 'textSize' || field === 'iconSize') {
        target.closest('.field').querySelector('output').textContent = `${target.value}%`;
        _makerChangeCell({ [field]: Number(target.value) }, field);
    } else if (field === 'contentColor' || field === 'backgroundColor') {
        const { base, content } = getPrintColors(_maker.label);
        _makerChange({ ..._maker.label, backgroundColor: base, contentColor: content, [field]: target.value.toUpperCase() }, field);
    } else if (field) {
        const value = target.valueAsNumber - _makerSizeMargin(_maker.label);
        if (value >= CONFIG[field].min && value <= CONFIG[field].max) _makerSetSize({ [field]: value }, field);
    }
}

/** Show the text of a field that was left as it prints. This is still part of the typing. */
function _makerTidyText(input) {
    const text = _makerTidy(input.value);
    if (text === input.value) return;
    input.value = text;
    _maker.burst = input.dataset.key;
    _makerTypeText(input);
}

/** A field is finished: its next change is a new undo step. */
function _makerEndBurst({ target }) {
    if (_makerView.replacing) return;
    _makerLimitSize(target);
    _maker.burst = '';
    _makerSaveNow();
    if (!target.dataset.field) return;
    // Show the size in use, whatever was typed. The focus is still on its way to
    // the next choice, so wait for it. Under a pressed button this would swallow
    // the click, and that click updates the choices anyway.
    setTimeout(() => { if (!_makerView.choices.querySelector('button:active')) _makerRenderChoices(); }, 0);
}

function _makerFaceKey(event) {
    const { target, key } = event;
    if (isComposingKey(event)) return;
    if (target.matches('.maker-text') && key === 'Enter' && !event.ctrlKey && !event.metaKey) {
        event.preventDefault();
        if (event.repeat) return;
        const texts = [..._makerView.plate.querySelectorAll('.maker-text')];
        const next = texts[texts.indexOf(target) + 1];
        if (!next) return _makerFinish();
        next.focus();
        next.select();
    } else if (target.matches('.maker-icon') && (key === 'Delete' || key === 'Backspace')) {
        event.preventDefault();
        _makerChooseSlot(target);
        if (_makerCurrentIcon()) _makerPickIcon(null);
    }
}

/** Shortcuts that work anywhere around the label, but leave other fields alone. */
function _makerShortcut(event) {
    const { target } = event;
    const key = event.key.toLowerCase();
    if (event.defaultPrevented || isComposingKey(event) || document.getElementById('labels').hidden || document.querySelector('dialog[open]')) return;
    if (target.closest?.('#tray')) return;
    if (key === 'escape' && _maker.editingId) {
        _makerDone();
        return;
    }
    const isText = target.matches?.('.maker-text');
    if (!(event.ctrlKey || event.metaKey) || (!isText && target.matches?.('input:not([type="range"], [type="color"])'))) return;
    if (key === 'enter') {
        event.preventDefault();
        if (!event.repeat) _makerFinish();
        return;
    }
    const redo = key === 'y' || (key === 'z' && event.shiftKey);
    // The browser undoes typing in a field bit by bit; leave that to it.
    if ((!redo && key !== 'z') || (isText && target.value !== _maker.typedFrom)) return;
    event.preventDefault();
    if (redo) _makerRedo();
    else _makerUndo();
}

/** With a phone's keyboard open there is only room for the label and one row. */
function _makerFitKeyboard() {
    const height = globalThis.visualViewport?.height ?? innerHeight;
    _makerView.maker.toggleAttribute('data-tight', _makerIsTyping() && height < 560);
    _makerRenderSuggestions();
}

/** iPhones zoom in on a field with small text. There this stops only that, not pinching. */
function _makerStopFocusZoom() {
    const isIos = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const viewport = document.querySelector('meta[name="viewport"]');
    if (isIos && viewport) viewport.content += ', maximum-scale=1';
}

// ---------- Start ----------

function _makerMarkup() {
    return `
        <h1 class="visually-hidden">Make a label</h1>
        <div class="panel">
            <div class="maker-top" data-part="top">
                <div class="stage stage-grid maker-stage">
                    <button type="button" class="icon-btn maker-undo" data-action="undo" data-part="undo" aria-label="Undo" title="Undo" hidden>${uiIcon('undo')}</button>
                    <div class="maker-plate" data-part="plate"></div>
                    <div class="maker-note" data-part="note"></div>
                </div>
                <div class="maker-bar" data-part="bar">
                    <div class="maker-says" data-part="says">
                        <strong class="truncate" data-part="title"></strong>
                        <span class="hint" role="status" data-part="status"></span>
                    </div>
                    <div class="maker-suggestions" role="group" aria-label="Suggested icons" data-part="suggestions" hidden></div>
                    <button type="button" class="btn btn-ghost maker-quiet" data-action="download" data-part="download" aria-label="Download this label" title="Download this label">${uiIcon('download')}<span>Download</span></button>
                    <button type="button" class="btn btn-ghost maker-quiet" data-action="duplicate" data-part="duplicate" aria-label="Duplicate this label" title="Duplicate this label">${uiIcon('copy')}<span>Duplicate</span></button>
                    <button type="button" class="btn btn-primary" data-action="done" data-part="done">${uiIcon('check')}Done</button>
                    <button type="button" class="btn btn-primary" data-action="add" data-part="add" aria-label="Add to labels">${uiIcon('add')}<span>Add<span class="maker-roomy"> to labels</span></span></button>
                </div>
            </div>
            <div class="maker-starters" data-part="starters" hidden>
                <span class="hint">Or start with</span>
                <button type="button" class="chip" data-action="startScrew">${uiIcon('screw')}A screw</button>
                <button type="button" class="chip" data-action="startList">${uiIcon('list')}A list</button>
                <button type="button" class="chip" data-action="startText">${uiIcon('edit')}Plain text</button>
            </div>
            <div class="maker-choices" data-part="choices"></div>
            <section class="maker-icons" data-part="icons" aria-label="Icon">
                <button type="button" class="btn btn-ghost maker-screws" data-part="screws" aria-label="Screw labels" title="Draw screws to size">${uiIcon('screw')}<span>Screw labels</span></button>
                <div data-part="pickerBox"></div>
            </section>
        </div>`;
}

function _makerListen() {
    const { top, starters, choices, screws, plate, bar } = _makerView;
    // Not on the whole panel: the icon picker in it has actions of its own.
    for (const area of [top, starters, choices]) {
        onAction(area, _makerActions);
        area.addEventListener('input', _makerInput);
        area.addEventListener('change', _makerEndBurst);
    }
    screws.addEventListener('click', () => openScrewBuilder());
    new ResizeObserver(() => _makerView.maker.style.setProperty('--maker-top', `${top.offsetHeight}px`)).observe(top);
    plate.addEventListener('keydown', _makerFaceKey);
    plate.addEventListener('focusin', ({ target }) => {
        if (!target.matches('.maker-text')) return;
        _maker.typedFrom = target.value;
        _makerChooseSlot(target);
        _makerFitKeyboard();
    });
    plate.addEventListener('focusout', ({ target }) => {
        if (!_makerView.replacing) {
            if (target.matches('.maker-text')) _makerTidyText(target);
            _maker.burst = '';
        }
        setTimeout(_makerFitKeyboard, 0);
    });
    // Pressing a button in the bar must not close a phone's keyboard.
    bar.addEventListener('mousedown', event => { if (_makerIsTyping()) event.preventDefault(); });
    globalThis.visualViewport?.addEventListener('resize', _makerFitKeyboard);
    for (const screen of [MAKER_SMALL_SCREEN, MAKER_FULL_SCREEN]) {
        matchMedia(screen).addEventListener('change', () => { _makerRenderBar(); _makerUpdatePicker(); });
    }
    document.addEventListener('keydown', _makerShortcut);
    // Whatever is pressed next may read the saved labels.
    document.addEventListener('pointerdown', _makerSaveNow, true);
    document.addEventListener('visibilitychange', () => { if (document.hidden) _makerSave(); });
    window.addEventListener('pagehide', _makerSave);
}

function initMaker() {
    const draft = _makerReadDraft();
    // Not in colours that would hide the text, which a shared set may bring.
    const like = state.tags.find(tag => !isHardToSee(tag));
    _maker.label = draft?.label || normalizeTag(_makerLook(like));
    _maker.addedId = draft?.addedId || null;
    onStoreChange(_makerFollowStore);
    registerView('labels', {
        show() {
            if (_maker.focusWhenShown) _makerFocusText();
            // A hidden section cannot receive native fragment focus until shown.
            else if (location.hash === '#labels') document.getElementById('labels').focus({ preventScroll: true });
            _maker.focusWhenShown = false;
        },
        hide: _makerSave
    });

    const maker = document.getElementById('maker');
    if (!maker) return;
    maker.innerHTML = _makerMarkup();
    const parts = Object.fromEntries([...maker.querySelectorAll('[data-part]')].map(element => [element.dataset.part, element]));
    const drawing = new Image();
    drawing.alt = '';
    drawing.draggable = false;
    _makerView = { ...parts, maker, drawing, replacing: false, openPanel: '', customColors: false, offer: null, noteHtml: '', suggestionsHtml: '', drawnLabel: null };
    _makerView.picker = createIconPicker(parts.pickerBox, { onPick: _makerPickIcon, onRemove: () => _makerPickIcon(null) });
    _makerListen();
    _makerStopFocusZoom();
    _maker.focusWhenShown = true;
    _makerRender();
    // Until then text is measured with a stand-in font.
    ensureTextFontLoaded().then(() => { _makerFitTexts(); _makerRenderNote(); });
}
