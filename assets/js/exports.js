// ============================================
// EXPORTS
// ============================================
// Turns labels into files: plates, 3MF, STEP, SVG and pictures for label
// printers, all made here in the browser. No user interface; print.js is the screen.

const PRINT_BEDS = {
    // Bambu Lab keeps the front left corner of these beds for itself.
    '256x256': { label: '256 × 256 mm', width: 256, depth: 256, corner: { width: 18, depth: 28 } },
    '180x180': { label: '180 × 180 mm', width: 180, depth: 180 },
    '220x220': { label: '220 × 220 mm', width: 220, depth: 220 },
    '250x210': { label: '250 × 210 mm', width: 250, depth: 210 },
    '300x300': { label: '300 × 300 mm', width: 300, depth: 300 }
};
const CUSTOM_BED = { min: 50, max: 600 };
const PRINT_OUTPUTS = ['plate', '3mf', 'png', 'step', 'svg'];
const PRINT_STYLES = ['flush', 'raised'];
const PRINT_COLOURS = ['all', 'two']; // 'two' prints all ink in the label's own colour
// Changes the outline of the printed label, in mm. Negative prints looser.
const FIT_STEPS = [-0.2, -0.1, 0, 0.1, 0.2];
// Label printers. `dots` is the height the print head really prints and
// `lengthMm` the length of a cut label; without it the picture follows the label.
// 180 dpi: Brother's raster command reference, 50 and 70 dots on 9 and 12 mm
// tape. 203 dpi 12 mm printers have a 96 dot head.
const LABEL_TAPES = {
    'ptouch-12': { label: 'P-touch, 12 mm tape', dpi: 180, dots: 70 },
    'ptouch-9': { label: 'P-touch, 9 mm tape', dpi: 180, dots: 50 },
    'roll-12x22': { label: '12 × 22 mm label', dpi: 203, dots: 96, lengthMm: 22 },
    'roll-12x30': { label: '12 × 30 mm label', dpi: 203, dots: 96, lengthMm: 30 },
    'roll-12x40': { label: '12 × 40 mm label', dpi: 203, dots: 96, lengthMm: 40 },
    real: { label: 'Real size, 300 dpi', dpi: 300 }
};

/** The bed a setting stands for: a preset such as '256x256', or any 'WIDTHxDEPTH'. */
function parseBed(value) {
    if (Object.hasOwn(PRINT_BEDS, value)) return PRINT_BEDS[value];
    const [width, depth] = (/^(\d{2,3})x(\d{2,3})$/.exec(value) || []).slice(1).map(Number);
    const valid = side => side >= CUSTOM_BED.min && side <= CUSTOM_BED.max;
    return valid(width) && valid(depth) ? { label: `${width} × ${depth} mm`, width, depth } : null;
}

/** The saved print choices, with defaults in place of anything unknown. */
function getPrintSettings() {
    const { output, style, colours, bed, fit, tape } = state.settings;
    const known = (value, ok, key) => (ok ? value : DEFAULT_SETTINGS[key]);
    return {
        output: known(output, PRINT_OUTPUTS.includes(output), 'output'),
        style: known(style, PRINT_STYLES.includes(style), 'style'),
        colours: known(colours, PRINT_COLOURS.includes(colours), 'colours'),
        bed: known(bed, Boolean(parseBed(bed)), 'bed'),
        fit: known(fit, FIT_STEPS.includes(fit), 'fit'),
        tape: known(tape, Object.hasOwn(LABEL_TAPES, tape), 'tape')
    };
}

// ============================================
// PLATES
// ============================================
const PLATE_MARGIN = 5;
const PLATE_GAP = 3;

/** Outer size of the printed label in mm. */
function getFootprint(tag, fit = 0) {
    const { width, height } = getLabelSize(tag);
    return getPlateSize(tag.labelShape, width, height, fit);
}

function fitsBed(tag, bed, fit = 0) {
    const { width, depth } = getFootprint(tag, fit);
    return width <= bed.width - 2 * PLATE_MARGIN + 1e-9 && depth <= bed.depth - 2 * PLATE_MARGIN + 1e-9;
}

/**
 * Place every label `copies` times in rows, from the front left corner (x, y,
 * as slicers count), deepest first, each on the first plate with room. Returns plates of { item, x, y, width, depth } in mm.
 */
function packPlates(tags, bed, { fit = 0 } = {}) {
    const usable = { width: bed.width - 2 * PLATE_MARGIN, depth: bed.depth - 2 * PLATE_MARGIN };
    const plates = [];

    function findRow(plate, width, depth) {
        for (const row of plate.rows) {
            const last = row === plate.rows.at(-1);
            const fitsAcross = row.right + PLATE_GAP + width <= usable.width + 1e-9;
            // Only the last row can still become deeper.
            if (fitsAcross && (depth <= row.depth + 1e-9 || (last && row.y + depth <= usable.depth + 1e-9))) return row;
        }
        const previous = plate.rows.at(-1);
        const y = previous ? previous.y + previous.depth + PLATE_GAP : 0;
        if (y + depth > usable.depth + 1e-9) return null;
        // Even the widest label fits beside the corner.
        const start = bed.corner && y < bed.corner.depth ? bed.corner.width : 0;
        plate.rows.push({ y, depth, right: start - PLATE_GAP });
        return plate.rows.at(-1);
    }

    const sized = tags.map(item => {
        if (!fitsBed(item, bed, fit)) throw new Error(`"${item.name}" is larger than the print bed.`);
        return { item, ...getFootprint(item, fit) };
    });
    // Rows of one depth waste the least room.
    for (const { item, width, depth } of sized.sort((a, b) => b.depth - a.depth)) {
        let index = 0; // where one copy did not fit, the next one does not either
        for (let copy = 0; copy < (item.copies || 1); copy++) {
            let row = null;
            while (!row) {
                if (index === plates.length) plates.push({ labels: [], rows: [] });
                row = findRow(plates[index], width, depth);
                if (!row) index++;
            }
            const left = row.right + PLATE_GAP;
            row.right = left + width;
            row.depth = Math.max(row.depth, depth);
            plates[index].labels.push({ item, x: PLATE_MARGIN + left, y: PLATE_MARGIN + row.y, width, depth });
        }
    }
    return plates.map(entry => entry.labels);
}

// ============================================
// BUILDING LABELS
// ============================================
function stopIfAborted(signal) {
    if (signal?.aborted) throw Object.assign(new Error('The export was cancelled.'), { name: 'AbortError' });
}

/** Wait for work that cannot be stopped itself, but no longer than until the signal. */
async function untilAborted(work, signal) {
    await Promise.race([work, new Promise(resolve => signal?.addEventListener('abort', resolve, { once: true }))]);
    stopIfAborted(signal);
    return work;
}

/** Let the page draw and answer clicks. A timer would take a second in a tab in the background. */
function letPageRespond() {
    return new Promise(resolve => {
        const { port1, port2 } = new MessageChannel();
        port1.onmessage = () => { port1.close(); resolve(); };
        port2.postMessage(null);
    });
}

/** A label's bodies: traced, then raised. `fit` is in mm, colours one of PRINT_COLOURS. */
async function buildLabel(tag, { style, colours, fit }) {
    try {
        const traced = await traceLabel(tag);
        if (colours === 'two') traced.parts.forEach(part => { part.color = null; });
        return buildSolid(traced, { labelShape: tag.labelShape, style, fit, colors: getPrintColors(tag) });
    } catch (error) {
        throw Object.assign(error, { tag });
    }
}

/** Gives make(tag, options), which makes a label's meshes. Labels that look the same are made once. */
function createMeshMaker() {
    const made = new Map();
    return async (tag, options) => {
        const { id, name, copies, createdAt, updatedAt, ...look } = tag;
        const key = JSON.stringify([look, options]);
        if (!made.has(key)) made.set(key, buildMeshes(await buildLabel(tag, options)));
        return made.get(key);
    };
}

/** One 3MF of labels, each { tag, x, y, options } with its lower left corner at (x, y). */
async function exportThreemf(labels, { signal, makeMeshes = createMeshMaker(), onLabel = () => {} }) {
    const file = createThreemf();
    for (const [index, { tag, x, y, options }] of labels.entries()) {
        onLabel(index);
        file.add({ name: tag.name, x, y, meshes: await makeMeshes(tag, options) });
        await letPageRespond();
        stopIfAborted(signal);
    }
    return new Blob([await untilAborted(file.finish(), signal)], { type: 'model/3mf' });
}

function buildBatchFileName(tag, index, format) {
    const copies = tag.copies > 1 ? `_x${tag.copies}` : '';
    return `${index + 1}_${sanitizeFileName(tag.name)}${copies}.${format}`;
}

/** Outlines instead of <text>, as laser, plotter and CAD tools ignore embedded fonts. */
async function exportTagSVG(tag) {
    const { width, height, parts } = await traceLabel(tag);
    const paths = parts.flatMap(({ color, shapes }) => shapes.map(shape =>
        `<path fill="${escapeXml(color || tag.contentColor || 'black')}" fill-rule="evenodd" d="${shapeToPathData(shape)}"/>`));
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}mm" height="${height}mm" viewBox="0 0 ${width} ${height}">
<rect width="${width}" height="${height}" fill="${escapeXml(tag.backgroundColor || 'white')}"/>
${paths.join('\n')}
</svg>`;
    return new Blob([svg], { type: 'image/svg+xml' });
}

// ============================================
// LABEL PRINTER PICTURES
// ============================================
const DOT_SAMPLES = 4; // drawn this much finer, then reduced to black or white
const FIXED_LABEL_SIDE_DOTS = 8; // 1 mm that stays white at each end of a cut label

/** Size in dots of a label's picture and of the drawing inside it. */
function getTapeLayout(tag, tape) {
    const face = getLabelSize(tag);
    const toDots = mm => Math.round(mm / 25.4 * tape.dpi);
    if (tape.lengthMm) {
        const width = toDots(tape.lengthMm);
        const scale = Math.min((width - 2 * FIXED_LABEL_SIDE_DOTS) / face.width, tape.dots / face.height);
        const art = { width: Math.round(face.width * scale), height: Math.round(face.height * scale) };
        return { width, height: tape.dots, art: { ...art, x: Math.floor((width - art.width) / 2), y: Math.floor((tape.dots - art.height) / 2) } };
    }
    const height = tape.dots || toDots(face.height);
    const width = tape.dots ? Math.round(height * face.width / face.height) : toDots(face.width);
    return { width, height, art: { x: 0, y: 0, width, height } };
}

/** Black or white RGBA pixels, one for every `samples` × `samples` block. */
function reduceToDots({ width, height, data }, samples) {
    const w = Math.floor(width / samples), h = Math.floor(height / samples);
    const dots = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            let light = 0;
            for (let dy = 0; dy < samples; dy++) {
                let i = ((y * samples + dy) * width + x * samples) * 4;
                for (let dx = 0; dx < samples; dx++, i += 4) light += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
            }
            const value = light / (samples * samples) < 128 ? 0 : 255;
            dots.set([value, value, value, 255], (y * w + x) * 4);
        }
    }
    return { width: w, height: h, data: dots };
}

const _exportCrcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let bit = 0; bit < 8; bit++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
});

function crc32(bytes) {
    let crc = 0xffffffff;
    for (const byte of bytes) crc = _exportCrcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
}

/** The same PNG with its resolution stored, so that it prints at the right size. */
function setPngResolution(png, dpi) {
    const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
    const chunk = new Uint8Array(21);
    const out = new DataView(chunk.buffer);
    const perMetre = Math.round(dpi / 0.0254);
    out.setUint32(0, 9);
    chunk.set([0x70, 0x48, 0x59, 0x73], 4); // "pHYs"
    out.setUint32(8, perMetre);
    out.setUint32(12, perMetre);
    chunk[16] = 1; // the unit is the metre
    out.setUint32(17, crc32(chunk.subarray(4, 17)));

    const parts = [png.subarray(0, 8)];
    for (let start = 8; start < png.length;) {
        const end = start + 12 + view.getUint32(start);
        const type = String.fromCharCode(...png.subarray(start + 4, start + 8));
        if (type !== 'pHYs') parts.push(png.subarray(start, end));
        if (type === 'IHDR') parts.push(chunk);
        start = end;
    }
    const result = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
    parts.reduce((offset, part) => { result.set(part, offset); return offset + part.length; }, 0);
    return result;
}

/** A canvas holding the picture exactly as the label printer prints it. */
async function drawLabelDots(tag, tape) {
    const { width, height, art } = getTapeLayout(tag, tape);
    const image = new Image();
    image.src = svgToDataUrl(await generateSVGString(tag, true));
    await image.decode();

    const fine = document.createElement('canvas');
    fine.width = art.width * DOT_SAMPLES;
    fine.height = art.height * DOT_SAMPLES;
    const fineContext = fine.getContext('2d', { willReadFrequently: true });
    fineContext.fillStyle = 'white';
    fineContext.fillRect(0, 0, fine.width, fine.height);
    fineContext.drawImage(image, 0, 0, fine.width, fine.height);
    const dots = reduceToDots(fineContext.getImageData(0, 0, fine.width, fine.height), DOT_SAMPLES);

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    context.fillStyle = 'white';
    context.fillRect(0, 0, width, height);
    context.putImageData(new ImageData(dots.data, dots.width, dots.height), art.x, art.y);
    return canvas;
}

async function exportTagPNG(tag, tapeKey) {
    const tape = LABEL_TAPES[tapeKey];
    const canvas = await drawLabelDots(tag, tape);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw Object.assign(new Error(`"${tag.name}": the picture could not be created.`), { tag });
    return new Blob([setPngResolution(new Uint8Array(await blob.arrayBuffer()), tape.dpi)], { type: 'image/png' });
}

// ============================================
// EXPORT JOBS
// ============================================
/** A step makes one or more files; its progress runs from 0 to 1. */
function planPlates(tags, { bed, style, colours, fit }) {
    const plates = packPlates(tags, bed, { fit });
    const options = { style, colours, fit };
    return plates.map((plate, index) => {
        let makeMeshes = null; // kept until the plate is done, so that trying again is quick
        return {
            entries: plate,
            tagOf: entry => entry.item,
            async run(entries, { signal, onProgress }) {
                makeMeshes ||= createMeshMaker();
                const labels = entries.map(({ item, x, y }) => ({ tag: item, x, y, options }));
                const place = plates.length > 1 ? `Plate ${index + 1} of ${plates.length}: building` : 'Building';
                const blob = await exportThreemf(labels, {
                    signal, makeMeshes, onLabel: i => onProgress(`${place} label ${i + 1} of ${labels.length}`, i / labels.length)
                });
                makeMeshes = null;
                return [{ filename: `infinitygrid_plate${plates.length > 1 ? `_${index + 1}` : ''}.3mf`, blob }];
            }
        };
    });
}

/** Files of one label each: `make(tag)` gives the content. */
function planFiles(tags, output, word, make) {
    return tags.map((tag, index) => ({
        entries: [tag],
        tagOf: entry => entry,
        async run(entries, { signal, onProgress }) {
            onProgress(tags.length > 1 ? `Making ${word} ${index + 1} of ${tags.length}` : `Making the ${word}`, 0);
            try {
                const blob = await make(tag, signal);
                await letPageRespond();
                return [{ filename: buildBatchFileName(tag, index, output), blob }];
            } catch (error) {
                throw Object.assign(error, { tag });
            }
        }
    }));
}

function planExport(tags, options) {
    const { output } = options;
    switch (output) {
        case 'plate': return planPlates(tags, options);
        case '3mf': return planFiles(tags, output, 'file', (tag, signal) =>
            exportThreemf([{ tag, x: PLATE_MARGIN + (options.bed?.corner?.width || 0), y: PLATE_MARGIN, options }], { signal }));
        case 'step': return planFiles(tags, output, 'file', async tag =>
            new Blob([buildStepFile(tag.name, await buildLabel(tag, options))], { type: 'model/step' }));
        case 'svg': return planFiles(tags, output, 'drawing', exportTagSVG);
        default: return planFiles(tags, output, 'picture', tag => exportTagPNG(tag, options.tape));
    }
}

/**
 * An export that can be continued. run() builds the remaining steps and collects
 * them in `files`; after a failure it resumes at the failed step, and skip(tag)
 * leaves one label out of what is still to do.
 */
function createExportJob(tags, options) {
    const snapshot = tags.map(tag => cloneTag(tag));
    const originals = new Map(snapshot.map((copy, index) => [copy, tags[index]]));
    const skipped = new Set();
    let steps = null;
    let next = 0;
    const files = [];
    return {
        files,
        skip(tag) { skipped.add(originals.get(tag) || tag); },
        async run({ signal, onProgress = () => {} } = {}) {
            steps ||= planExport(snapshot, options);
            for (; next < steps.length; next++) {
                stopIfAborted(signal);
                const step = steps[next];
                const entries = step.entries.filter(entry => !skipped.has(originals.get(step.tagOf(entry))));
                if (!entries.length) continue;
                const report = (message, share) => onProgress(message, (next + share) / steps.length);
                files.push(...await step.run(entries, { signal, onProgress: report }));
            }
            return files;
        }
    };
}

// ============================================
// FIT TEST
// ============================================
function describeFit(fit) {
    return fit > 0 ? `+${fit}` : String(fit);
}

/** Five one-unit labels, each with its own fit and saying which. */
function buildFitTestTags(shape, colors = {}) {
    return FIT_STEPS.map(fit => ({
        fit,
        tag: normalizeTag({ ...colors, labelShape: shape, leftLayout: '0', rightLayout: '1', texts: [describeFit(fit), ''] })
    }));
}

async function exportFitTest({ shape, style, colors, bed, signal }) {
    const tests = buildFitTestTags(shape, colors);
    // On a very small bed they run off the edge together, and the slicer can arrange them.
    const room = { ...bed, width: Math.max(bed.width, 60), depth: Math.max(bed.depth, 100) };
    const [plate] = packPlates(tests.map(({ tag }) => tag), room, { fit: Math.max(...FIT_STEPS) });
    const labels = plate.map(({ item, x, y }, index) => ({ tag: item, x, y, options: { style, colours: 'all', fit: tests[index].fit } }));
    return { filename: 'infinitygrid_fit_test.3mf', blob: await exportThreemf(labels, { signal }) };
}
