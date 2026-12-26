// ============================================
// ADD FROM A LIST
// ============================================

const BULK_MAX_LABELS = 500;

/** "M{3,4}x{6..8}" -> every combination. Unmatched braces stay as typed. */
function expandPattern(text, limit = BULK_MAX_LABELS) {
    const match = text.match(/\{([^{}]*)\}/);
    if (!match) return [text];
    const range = match[1].match(/^\s*(-?\d+)\s*\.\.\s*(-?\d+)\s*$/);
    let options;
    if (range) {
        const from = Number(range[1]), to = Number(range[2]), step = from <= to ? 1 : -1;
        const count = Math.min(Math.abs(to - from) + 1, limit + 1);
        options = Array.from({ length: count }, (_, index) => String(from + index * step));
    } else {
        options = match[1].split(',').map(option => option.trim());
    }
    const head = text.slice(0, match.index);
    const tails = expandPattern(text.slice(match.index + match[0].length), limit);
    const results = [];
    for (const option of options) {
        for (const tail of tails) {
            results.push(head + option + tail);
            if (results.length > limit) return results;
        }
    }
    return results;
}

const BULK_PREVIEW_LABELS = 30;
// Words too common to say which icon is meant.
const BULK_WEAK_WORDS = new Set(['and', 'for', 'the', 'with', 'general', 'head', 'type', 'mm']);

let _bulkDraft = '';

/**
 * Lines of cells, split at "|" or tabs. Spreadsheets quote a cell that holds a
 * line break or a tab; its lines become cells of their own.
 */
function splitBulkCells(text) {
    const source = String(text || '').replace(/\r\n?/g, '\n');
    const spreadsheet = source.includes('\t');
    const cell = /("(?:[^"]|"")*"(?=[\t|\n]|$)|[^\t|\n]*)([\t|\n]|$)/y;
    const lines = [[]];
    while (cell.lastIndex < source.length) {
        const [, raw, separator] = cell.exec(source);
        let parts = [raw];
        if (/^"[\s\S]*"$/.test(raw) && (spreadsheet || raw.includes('\n') || raw.slice(1, -1).includes('""'))) {
            parts = raw.slice(1, -1).replace(/""/g, '"').split('\n').map(part => part.replace(/\t/g, ' '));
        }
        lines.at(-1).push(...parts);
        if (separator === '\n') lines.push([]);
    }
    return lines;
}

/** Take "x12", or a number in a spreadsheet's third column, off the end of a row. */
function takeBulkCopies(cells, spreadsheet) {
    const filled = cells.findLastIndex(Boolean);
    if (filled < 1) return 1;
    const match = cells[filled].match(/^[x×]\s*(\d+)$/i) || (spreadsheet && filled >= 2 && cells[filled].match(/^(\d+)$/));
    if (!match) return 1;
    const copies = Number(match[1]);
    if (copies < 1 || copies > CONFIG.maxCopies) throw new Error(`Copies go from 1 to ${CONFIG.maxCopies}, not ${match[1].slice(0, 12)}.`);
    cells.splice(filled);
    return copies;
}

/** One label per line as [first line, second line], with `.copies` when above 1. */
function parseBulkText(text) {
    const rows = [];
    const spreadsheet = text.includes('\t');
    for (const cells of splitBulkCells(text)) {
        const line = cells.join('\t');
        if (!line.trim()) continue;
        for (const expanded of expandPattern(line)) {
            const parts = expanded.split('\t').map(part => part.trim());
            const copies = takeBulkCopies(parts, spreadsheet);
            const [first = '', ...rest] = parts;
            const row = [first, rest.filter(Boolean).join(' ')];
            if (!row[0] && !row[1]) continue;
            if (row.some(part => part.length > 500)) throw new Error('Each text line can hold at most 500 characters.');
            if (copies > 1) row.copies = copies;
            rows.push(row);
            if (rows.length > BULK_MAX_LABELS) throw new Error(`Add at most ${BULK_MAX_LABELS} labels at a time.`);
        }
    }
    return rows;
}

// ---------- Icons ----------

function _bulkWords(text) {
    return String(text || '').toLowerCase().split(/[^\p{L}\p{N}]+/u)
        .map(word => word.length > 3 ? word.replace(/s$/, '') : word)
        .filter(word => word.length > 2 && !BULK_WEAK_WORDS.has(word));
}

/** The best icon for a line, only if the line names it. */
function _bulkConfidentIcon(text) {
    if (typeof suggestIcons !== 'function') return null;
    const [best] = suggestIcons(text, 1);
    const filename = typeof best === 'string' ? best : best?.filename;
    if (!filename) return null;
    const meta = getIconMetadata(filename);
    const own = findMyIcon(filename);
    const known = new Set(_bulkWords([meta?.displayName, ...(meta?.tags || []), ...(own?.tags || []), ...(state.iconTags[filename] || [])].join(' ')));
    return _bulkWords(text).some(word => known.has(word)) ? filename : null;
}

/** { filename, name } drawn or found for a row, or null. */
function pickBulkIcon(row) {
    const text = row.filter(Boolean).join(' ');
    const screw = typeof suggestScrew === 'function' ? suggestScrew(text) : null;
    if (screw) return { filename: screw.filename, name: screw.label };
    const filename = _bulkConfidentIcon(text);
    return filename ? { filename, name: getIconDisplayName({ filename, name: filename }) } : null;
}

// ---------- Labels ----------

/** The design new labels get when no saved label is chosen. */
function _bulkCurrentDesign() {
    const editing = typeof getEditingId === 'function' ? getEditingId() : null;
    const current = (typeof getWorkbenchTag === 'function' && getWorkbenchTag())
        || state.tags.find(tag => tag.id === editing) || state.tags[0];
    return current || normalizeTag({ leftLayout: '0' });
}

/**
 * New labels that look like `template`, or like the workbench when it is null.
 * `icons[i]` replaces the icons of row i; null there means no icon at all.
 */
function buildBulkTags(rows, template, { icons = [], keepIcons = true } = {}) {
    const base = template || _bulkCurrentDesign();
    const createdAt = Date.now();
    return rows.map((texts, index) => {
        const icon = icons[index];
        let { leftLayout } = base;
        let slots = keepIcons && icon === undefined ? base.icons : [null, null];
        if (icon) {
            slots = [icon, null];
            leftLayout = CONFIG.leftLayouts[leftLayout].arrangement === 'top' ? '1t' : '1';
        } else if (!slots.some(Boolean)) {
            leftLayout = '0';
        }
        const columns = base.rightLayout === '2c';
        return normalizeTag({
            size: base.size, labelShape: base.labelShape,
            customWidth: base.customWidth, customHeight: base.customHeight,
            contentColor: base.contentColor, backgroundColor: base.backgroundColor,
            textAlign: base.textAlign, iconSize: base.iconSize, textSize: base.textSize,
            leftLayout,
            rightLayout: texts[1] ? (columns ? '2c' : '2') : '1',
            icons: slots.map(slot => slot && { ...slot }),
            texts: [...texts],
            copies: texts.copies ?? 1,
            createdAt
        });
    });
}

// ---------- Dialog ----------

/** Everything the dialog needs to draw and add: rows, their labels and icons. */
function planBulkLabels(text, { template = null, pickIcons = true, cleared = new Set() } = {}) {
    const rows = parseBulkText(text);
    const picked = rows.map(row => (pickIcons ? pickBulkIcon(row) : null));
    const icons = rows.map((row, index) => {
        if (cleared.has(row.join('\t'))) return null;
        return picked[index] || undefined;
    });
    // Picking for you, the workbench lends its look but not its own icon.
    const keepIcons = Boolean(template) || !pickIcons;
    const tags = buildBulkTags(rows, template, { icons, keepIcons });
    return { rows, tags };
}

/** Add planned labels at the top, in list order, with undo. */
function addBulkLabels(tags) {
    if (!tags.length) return false;
    const added = tags.map(tag => ({ ...cloneTag(tag), id: generateId() }));
    if (!commitTags([...added, ...state.tags])) return false;
    offerUndo(`Added ${plural(added.length, 'label')}.`);
    return true;
}

function describeBulkCount(tags) {
    const total = tags.reduce((sum, tag) => sum + (tag.copies || 1), 0);
    return total === tags.length ? plural(total, 'label') : `${plural(tags.length, 'design')} · ${total} labels to print`;
}

function openBulkAdd() {
    const templates = state.tags.slice(0, 200);
    const dialog = openDialog({
        title: 'Add from a list',
        className: 'dialog-wide tray-bulk',
        body: `
            <div class="tray-bulk-columns">
                <div class="stack">
                    <div class="field">
                        <label for="bulkText">One label per line</label>
                        <textarea id="bulkText" rows="9" spellcheck="false" autofocus placeholder="M3x8 | Socket head&#10;M4x{10,12,16}&#10;Washers M5 | x3"></textarea>
                        <p class="hint">Use <code>|</code> for a second line. For three copies, add <code>| x3</code> at the end, like <code>M3x8 | Socket head | x3</code>. <code>{1..5}</code> makes one label per number. You can paste from a spreadsheet.</p>
                    </div>
                    <div class="field">
                        <label for="bulkTemplate">Look like</label>
                        <select id="bulkTemplate">
                            <option value="">The label on the workbench</option>
                            ${templates.map(tag => `<option value="${escapeHtml(tag.id)}">${escapeHtml(tag.name.slice(0, 80))}</option>`).join('')}
                        </select>
                    </div>
                    <label class="check"><input type="checkbox" id="bulkPick" checked> Pick icons for me</label>
                </div>
                <div class="tray-bulk-preview">
                    <p class="hint" data-part="status" role="status"></p>
                    <ul data-part="list"></ul>
                </div>
            </div>`,
        footer: `
            <button type="button" class="btn" data-dialog-close>Cancel</button>
            <button type="button" class="btn btn-primary" data-action="add" hidden></button>`
    });
    const find = selector => dialog.element.querySelector(selector);
    const text = find('textarea');
    const select = find('select');
    const pick = find('#bulkPick');
    const list = find('[data-part="list"]');
    const status = find('[data-part="status"]');
    const button = find('[data-action="add"]');
    const cleared = new Set();
    const drawn = new Map();   // signature -> label, so unchanged pictures are kept
    let plan = { rows: [], tags: [] };
    let timer = null;

    const read = () => planBulkLabels(text.value, {
        template: state.tags.find(tag => tag.id === select.value) || null,
        pickIcons: pick.checked,
        cleared
    });

    function update() {
        clearTimeout(timer);
        timer = null;
        _bulkDraft = text.value;
        let message = 'Your labels appear here as you type.';
        let failed = false;
        try {
            plan = read();
            if (plan.tags.length) message = describeBulkCount(plan.tags);
        } catch (error) {
            plan = { rows: [], tags: [] };
            message = error.message;
            failed = true;
        }
        status.textContent = message;
        status.classList.toggle('is-error', failed);
        button.hidden = !plan.tags.length;
        button.textContent = `Add ${plural(plan.tags.length, 'label')}`;

        const shown = plan.tags.slice(0, BULK_PREVIEW_LABELS).map((tag, index) => {
            const signature = JSON.stringify({ ...tag, id: '', createdAt: 0 });
            if (!drawn.has(signature)) drawn.set(signature, tag);
            return { tag: drawn.get(signature), row: plan.rows[index] };
        });
        const more = plan.tags.length - shown.length;
        list.innerHTML = shown.map(({ tag, row }, index) => {
            const removed = cleared.has(row.join('\t'));
            const toggle = removed || (pick.checked && tag.icons.some(Boolean))
                ? `<button type="button" class="chip" data-action="icon" data-index="${index}">${removed ? 'Put icon back' : 'Remove icon'}</button>` : '';
            const copies = tag.copies ? `<span class="count">× ${tag.copies}</span>` : '';
            return `<li><div class="stage">${renderPreviewHtml(tag)}</div>${copies}${toggle}</li>`;
        }).join('') + (more > 0 ? `<li class="hint tray-bulk-more">and ${more} more</li>` : '');
        hydratePreviews(list, shown.map(each => each.tag));
    }

    const later = () => {
        clearTimeout(timer);
        timer = setTimeout(update, 250);
    };
    text.value = _bulkDraft;
    text.addEventListener('input', later);
    select.addEventListener('change', update);
    pick.addEventListener('change', update);
    onAction(dialog.element, {
        icon(element) {
            const key = plan.rows[element.dataset.index].join('\t');
            if (!cleared.delete(key)) cleared.add(key);
            update();
        },
        add() {
            // Typing may be ahead of the preview.
            if (timer) update();
            if (!addBulkLabels(plan.tags)) return;
            _bulkDraft = '';
            text.value = '';
            dialog.close();
        }
    });
    dialog.closed.then(() => clearTimeout(timer));
    update();
}
