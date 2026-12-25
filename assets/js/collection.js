// ============================================
// COLLECTION TOOLS: bulk add, plate packing, batch export
// ============================================
// Loaded before app.js. The first half is pure; the export half uses helpers
// from app.js at call time only.

const BULK_MAX_LABELS = 500;

// Label footprint on the bed, including the side tabs (see cad_worker.py).
// Cullenect labels are slightly smaller and use the same grid.
const PLATE_LABEL_EXTRA_WIDTH = 3.3;
const PLATE_LABEL_DEPTH = 11.5;
const PLATE_MARGIN = 5;
const PLATE_GAP = 3;
const PRINT_BEDS = {
    '256x256': { label: '256 × 256 mm', width: 256, depth: 256 },
    '180x180': { label: '180 × 180 mm', width: 180, depth: 180 },
    '220x220': { label: '220 × 220 mm', width: 220, depth: 220 },
    '250x210': { label: '250 × 210 mm', width: 250, depth: 210 },
    '300x300': { label: '300 × 300 mm', width: 300, depth: 300 }
};
// Labels per server request, kept well inside the server's time limit.
const BATCH_CHUNK = { plate: 40, '3mf': 40, step: 12 };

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

/** One label per line; "|" or a tab (spreadsheet paste) starts the second line. */
function parseBulkText(text) {
    const rows = [];
    for (const line of String(text || '').split(/\r?\n/)) {
        if (!line.trim()) continue;
        for (const expanded of expandPattern(line)) {
            const [first, ...rest] = expanded.split(/[|\t]/).map(part => part.trim());
            const row = [first, rest.filter(Boolean).join(' ')];
            if (!row[0] && !row[1]) continue;
            if (row.some(part => part.length > 500)) throw new Error('Each text line can hold at most 500 characters.');
            rows.push(row);
            if (rows.length > BULK_MAX_LABELS) throw new Error(`Add at most ${BULK_MAX_LABELS} labels at a time.`);
        }
    }
    return rows;
}

/** Shelf packing. Returns plates of { item, x, y } with lower-left corners in mm. */
function packPlates(items, getWidth, bed, maxPerPlate = BATCH_CHUNK.plate) {
    const usable = bed.width - 2 * PLATE_MARGIN;
    const rowsPerPlate = Math.floor((bed.depth - 2 * PLATE_MARGIN + PLATE_GAP) / (PLATE_LABEL_DEPTH + PLATE_GAP));
    const plates = [];
    for (const item of items) {
        const width = getWidth(item) + PLATE_LABEL_EXTRA_WIDTH;
        if (width > usable || rowsPerPlate < 1) throw new Error('A label is larger than the selected print bed.');
        let plate = plates.at(-1);
        let row = null;
        if (plate && plate.items.length < maxPerPlate) {
            row = plate.rows.findIndex(end => end + PLATE_GAP + width <= usable + 1e-9);
            if (row < 0) row = plate.rows.length < rowsPerPlate ? plate.rows.push(-PLATE_GAP) - 1 : null;
        }
        if (row === null) {
            plate = { items: [], rows: [-PLATE_GAP] };
            plates.push(plate);
            row = 0;
        }
        const left = plate.rows[row] + PLATE_GAP;
        plate.rows[row] = left + width;
        plate.items.push({ item, x: PLATE_MARGIN + left, y: PLATE_MARGIN + row * (PLATE_LABEL_DEPTH + PLATE_GAP) });
    }
    return plates.map(plate => plate.items);
}

// ============================================
// BULK ADD
// ============================================
let _bulkPreviewSeq = 0;

function openBulkModal() {
    const select = document.getElementById('bulkTemplate');
    const previous = select.value;
    select.innerHTML = '<option value="">Plain text, 1 unit</option>' + state.tags.slice(0, 200)
        .map(tag => `<option value="${tag.id}">${escapeHtml(tag.name)} (${CONFIG.baseSizes[tag.size].label})</option>`).join('');
    const chosen = _selectedIds.size === 1 ? [..._selectedIds][0] : previous;
    select.value = state.tags.some(tag => tag.id === chosen) ? chosen : '';
    showModal('bulkModal');
    updateBulkPreview();
}

function closeBulkModal() {
    hideModal('bulkModal');
}

function buildBulkTags(rows, template) {
    const base = template || normalizeTag({ size: '1u', leftLayout: '0', labelShape: defaultLabelShape() });
    const { preview, previewVersion, updatedAt, ...design } = base;
    const createdAt = Date.now();
    return rows.map(texts => {
        const tag = {
            ...design,
            id: generateId(),
            icons: design.icons.map(icon => icon ? { ...icon } : null),
            texts: [...texts],
            rightLayout: texts[1] ? '2' : '1',
            createdAt
        };
        tag.name = buildTagName(tag);
        return tag;
    });
}

function readBulkForm() {
    const rows = parseBulkText(document.getElementById('bulkText').value);
    const template = state.tags.find(tag => tag.id === document.getElementById('bulkTemplate').value);
    return buildBulkTags(rows, template);
}

async function updateBulkPreview() {
    const seq = ++_bulkPreviewSeq;
    const status = document.getElementById('bulkStatus');
    const button = document.getElementById('bulkCreateBtn');
    const preview = document.getElementById('bulkPreview');
    let tags = [];
    let message = 'Labels appear here as you type.';
    try {
        tags = readBulkForm();
        if (tags.length) message = `${tags.length} label${tags.length === 1 ? '' : 's'}. First one shown.`;
        status.classList.remove('is-error');
    } catch (error) {
        message = error.message;
        status.classList.add('is-error');
    }
    status.textContent = message;
    button.disabled = !tags.length;
    button.textContent = tags.length ? `Add ${tags.length} label${tags.length === 1 ? '' : 's'}` : 'Add labels';
    if (!tags.length) { preview.innerHTML = ''; return; }
    const svg = await generateSVGString(withPrintColors(tags[0]));
    if (seq === _bulkPreviewSeq) preview.innerHTML = renderPlateHtml(tags[0], `<img src="${svgToDataUrl(svg)}" alt="${escapeHtml(tags[0].name)}">`);
}

function createBulkTags() {
    let tags;
    try { tags = readBulkForm(); } catch (error) { showNotice(error.message, 'error'); return; }
    if (!tags.length) return;
    const previous = state.tags;
    if (!commitTags([...tags, ...state.tags])) return;
    document.getElementById('bulkText').value = '';
    closeBulkModal();
    offerUndo(`Added ${tags.length} label${tags.length === 1 ? '' : 's'}.`, previous);
}

// ============================================
// BATCH EXPORT
// ============================================
async function buildBatchLabel(tag, position = {}) {
    const { width, height } = CONFIG.baseSizes[tag.size];
    const colors = getPrintColors(tag);
    try {
        return {
            name: tag.name, svg: await generateContourSVGString(tag), width, height,
            base_color: colors.base, content_color: colors.content,
            label_shape: tag.labelShape || 'classic', ...position
        };
    } catch (error) {
        throw new Error(`"${tag.name}": ${error.message}`);
    }
}

function requestBatchBlob(labels, output, style, signal) {
    return fetchExportWithRetry('/api/export_batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ labels, output, style })
    }, { signal, consume: response => response.blob() });
}

/** Files for a collection: [{ filename, blob }]. Every request builds many
 *  labels in one CAD process instead of starting one process per label. */
async function exportCollectionFiles(tags, { output, style, bed, signal, onProgress = () => {} }) {
    const snapshot = tags.map(cloneBatchTag);
    if (output === 'svg') return await runParallelBatchExport(snapshot, 'svg', style);

    const files = [];
    if (output === 'plate') {
        const plates = packPlates(snapshot, tag => CONFIG.baseSizes[tag.size].width, bed);
        for (const [index, plate] of plates.entries()) {
            onProgress(plates.length > 1 ? `Building plate ${index + 1} of ${plates.length}…` : `Building a plate with ${plate.length} labels…`);
            const labels = await Promise.all(plate.map(({ item, x, y }) => buildBatchLabel(item, { x, y })));
            const blob = await requestBatchBlob(labels, 'plate', style, signal);
            files.push({ filename: `infinitygrid_plate${plates.length > 1 ? `_${index + 1}` : ''}.3mf`, blob });
        }
        return files;
    }

    const size = BATCH_CHUNK[output];
    for (let start = 0; start < snapshot.length; start += size) {
        onProgress(`Building ${output.toUpperCase()} files… (${start}/${snapshot.length})`);
        const chunk = snapshot.slice(start, start + size);
        const labels = await Promise.all(chunk.map(tag => buildBatchLabel(tag)));
        const archive = await JSZip.loadAsync(await requestBatchBlob(labels, output, style, signal));
        // Entries keep request order; rename them so numbering spans all chunks.
        const entries = Object.values(archive.files);
        for (const [index, entry] of entries.entries()) {
            files.push({ filename: buildBatchFileName(chunk[index], start + index, output), blob: await entry.async('blob') });
        }
    }
    return files;
}
