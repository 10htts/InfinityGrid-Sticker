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
 * line break or a tab. Keep each quoted cell together until the quantity
 * column has been identified.
 */
function splitBulkCells(text) {
    const source = String(text || '').replace(/\r\n?/g, '\n');
    const spreadsheet = source.includes('\t');
    const cell = /("(?:[^"]|"")*"(?=[\t|\n]|$)|[^\t|\n]*)([\t|\n]|$)/y;
    const lines = [[]];
    while (cell.lastIndex < source.length) {
        const [, raw, separator] = cell.exec(source);
        let value = raw;
        if (/^"[\s\S]*"$/.test(raw) && (spreadsheet || raw.includes('\n') || raw.slice(1, -1).includes('""'))) {
            value = raw.slice(1, -1).replace(/""/g, '"').replace(/\t/g, ' ');
        }
        lines.at(-1).push(value);
        if (separator === '\n') lines.push([]);
    }
    return lines;
}

const BULK_QUANTITY_HEADER = /^(qty\.?|quantity|count|copies)$/i;

/** A named quantity can be anywhere. Only guess from the last cell of a headerless row. */
function takeBulkCopies(cells, spreadsheet, column = null) {
    const named = column !== null;
    const index = named ? column : cells.findLastIndex(Boolean);
    if (index < 0 || (!named && index === 0)) return 1;
    const value = cells[index] || '';
    const match = value.match(/^[x×]\s*(\d+)$/i) || ((named || (spreadsheet && index >= 2)) && value.match(/^(\d+)$/));
    if (!match && !named) return 1;
    cells.splice(index, 1);
    if (!value) return 1;
    if (!match) throw new Error('Use a whole number in the quantity column.');
    const copies = Number(match[1]);
    if (copies < 1 || copies > CONFIG.maxCopies) throw new Error(`Copies go from 1 to ${CONFIG.maxCopies}, not ${match[1].slice(0, 12)}.`);
    return copies;
}

/** Require several familiar column names before suggesting a header. */
function bulkHeader(text) {
    if (!text.includes('\t')) return null;
    const rows = splitBulkCells(text).filter(row => row.some(cell => cell.trim()));
    if (rows.length < 2) return null;
    const first = rows[0].map(cell => cell.trim()).filter(Boolean);
    const heading = /^(part( number| name| no\.?)?|sku|name|size|label|text|line [12]|description|type)$/i;
    return { text: first.join(' · '), likely: first.length >= 2 && first.every(cell => heading.test(cell) || BULK_QUANTITY_HEADER.test(cell)) };
}

/** One label per line as [first line, second line], with `.copies` when above 1. */
function parseBulkText(text, skipHeader = false) {
    const rows = [];
    const spreadsheet = text.includes('\t');
    let quantityColumn = null;
    for (const cells of splitBulkCells(text)) {
        if (!cells.some(cell => cell.trim())) continue;
        if (skipHeader) {
            quantityColumn = cells.findIndex(cell => BULK_QUANTITY_HEADER.test(cell.trim()));
            skipHeader = false;
            continue;
        }
        // Without headings, preserve the old rule that each quoted line is its own cell.
        const line = quantityColumn === null ? cells.join('\t').replace(/\n/g, '\t') : cells.join('\t');
        for (const expanded of expandPattern(line)) {
            const parts = expanded.split('\t').map(part => part.trim());
            const copies = takeBulkCopies(parts, spreadsheet, quantityColumn);
            const [first = '', ...rest] = parts.flatMap(part => part.split('\n').map(line => line.trim()));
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
function planBulkLabels(text, { template = null, pickIcons = true, cleared = new Set(), skipHeader = false } = {}) {
    const rows = parseBulkText(text, skipHeader);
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

/** Compare designs, including dimensions and compartments, independently of names and copy counts. */
function bulkDesignKey(tag) {
    return JSON.stringify([tag.size, tag.labelShape, tag.customWidth, tag.customHeight, getPrintColors(tag),
        getCells(tag).map(cell => [cell.leftLayout, cell.rightLayout, cell.textAlign, cell.iconSize, cell.textSize,
            cell.icons.map(icon => icon?.filename), cell.texts])]);
}

/** Plan increases without touching saved objects. Overflow goes in a new row, never truncated. */
function bulkAdditions(tags, merge = false) {
    const known = new Map();
    const added = [], changes = new Map();
    let matches = 0;
    for (const tag of state.tags) {
        const key = bulkDesignKey(tag);
        if (!known.has(key)) known.set(key, tag);
    }
    for (const tag of tags) {
        const key = bulkDesignKey(tag);
        const previous = known.get(key);
        let count = tag.copies || 1;
        if (previous) {
            matches++;
            if (merge) {
                const before = previous.copies || 1;
                const increase = Math.min(count, CONFIG.maxCopies - before);
                if (increase) {
                    const next = trayWithCopies(previous, before + increase);
                    changes.set(previous.id, next);
                    known.set(key, next);
                    count -= increase;
                }
            }
        }
        if (count) {
            const row = count === (tag.copies || 1) ? tag : trayWithCopies(tag, count);
            added.push(row);
            known.set(key, row);
        }
    }
    const resolve = tag => changes.get(tag.id) || tag;
    return { matches, added: added.map(resolve), existing: state.tags.map(resolve) };
}

/** Add planned labels at the top, in list order, with undo. */
function addBulkLabels(tags, merge = false) {
    if (!tags.length) return false;
    const { added, existing } = bulkAdditions(tags, merge);
    const fresh = added.map(tag => ({ ...cloneTag(tag), id: generateId() }));
    if (!commitTags([...fresh, ...existing])) return false;
    const copies = tags.reduce((sum, tag) => sum + (tag.copies || 1), 0);
    offerUndo(`Added ${plural(copies, 'label')}.`);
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
                    </div>
                    <label class="check" hidden><input type="checkbox" id="bulkHeader"> <span>First row contains headings <span class="hint" data-part="heading"></span></span></label>
                    <div class="stack-s" data-part="matches" hidden>
                        <p class="hint"></p>
                        <label class="check"><input type="checkbox" id="bulkMerge"> Increase copies for matches</label>
                    </div>
                    <p class="hint" data-part="example">Use <code>|</code> for a second line and <code>| x3</code> for copies, like <code>M3x8 | Socket head | x3</code>. <code>{1..5}</code> makes one label per number. You can paste from a spreadsheet.</p>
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
                    <ul data-part="list"></ul>
                </div>
            </div>`,
        footer: `
            <p class="hint" data-part="status" role="status"></p>
            <button type="button" class="btn" data-dialog-close>Cancel</button>
            <button type="button" class="btn btn-primary" data-action="add" hidden></button>`
    });
    const find = selector => dialog.element.querySelector(selector);
    const text = find('textarea');
    const select = find('select');
    const pick = find('#bulkPick');
    const header = find('#bulkHeader');
    const matches = find('[data-part="matches"]');
    const merge = find('#bulkMerge');
    let heading = null;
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
        skipHeader: header.checked,
        cleared
    });

    function update() {
        clearTimeout(timer);
        timer = null;
        _bulkDraft = text.value;
        let message = 'Your labels appear here as you type.';
        let failed = false;
        try {
            const first = bulkHeader(text.value);
            if (first?.text !== heading) {
                heading = first?.text;
                header.parentElement.hidden = !first;
                find('[data-part="example"]').hidden = Boolean(first);
                header.checked = Boolean(first?.likely);
                find('[data-part="heading"]').textContent = first ? cutText(first.text, 80) : '';
            }
            plan = read();
            if (plan.tags.length) message = describeBulkCount(plan.tags);
        } catch (error) {
            plan = { rows: [], tags: [] };
            message = error.message;
            failed = true;
        }
        const addition = plan.tags.length ? bulkAdditions(plan.tags, merge.checked) : { matches: 0 };
        matches.hidden = !addition.matches;
        if (addition.matches) {
            const total = [...addition.added, ...addition.existing].reduce((sum, tag) => sum + (tag.copies || 1), 0);
            matches.querySelector('p').textContent = `${plural(addition.matches, 'row')} repeat${addition.matches === 1 ? 's' : ''} a design. Your collection will print ${plural(total, 'label')} in total.`;
        } else merge.checked = false;
        status.textContent = message;
        status.classList.toggle('is-error', failed);
        button.hidden = !plan.tags.length;
        button.disabled = false;
        const what = addition.matches ? 'separate label' : 'label';
        button.textContent = merge.checked ? (addition.added.length ? 'Add and increase copies' : 'Increase copies')
            : `Add ${plural(plan.tags.length, what)}`;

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
        _bulkDraft = text.value;
        button.disabled = true;
        timer = setTimeout(update, 250);
    };
    text.value = _bulkDraft;
    text.addEventListener('input', later);
    select.addEventListener('change', update);
    pick.addEventListener('change', update);
    header.addEventListener('change', update);
    merge.addEventListener('change', update);
    onAction(dialog.element, {
        icon(element) {
            const key = plan.rows[element.dataset.index].join('\t');
            if (!cleared.delete(key)) cleared.add(key);
            update();
        },
        add() {
            if (!addBulkLabels(plan.tags, merge.checked)) return;
            _bulkDraft = '';
            text.value = '';
            dialog.close();
        }
    });
    dialog.closed.then(() => clearTimeout(timer));
    update();
}
