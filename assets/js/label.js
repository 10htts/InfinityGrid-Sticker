// ============================================
// LABEL MODEL AND RENDERING
// ============================================
// What a label is, how it is laid out, and how it is drawn. No user interface.

const CONFIG = {
    // Face sizes in mm. The plate around the face is a little larger (solid.js).
    baseSizes: {
        '0.3u': { width: 9, height: 10.5, label: 'Third unit', short: '⅓', hint: 'Three fit side by side in one unit.' },
        '0.5u': { width: 15.4, height: 10.5, label: 'Half unit', short: '½', hint: 'Two fit side by side in one unit.' },
        '1u': { width: 34.5, height: 10.5, label: '1 unit', short: '1', hint: 'For a bin one unit wide.' },
        '2u': { width: 76.5, height: 10.5, label: '2 units', short: '2', hint: 'For a bin two units wide.' },
        '3u': { width: 118.5, height: 10.5, label: '3 units', short: '3', hint: 'For a bin three units wide.' },
        custom: { label: 'Custom', short: 'Custom', hint: 'Your own size in millimetres.' }
    },
    customWidth: { min: 8, max: 200, fallback: 50 },
    customHeight: { min: 6, max: 60, fallback: 15 },
    labelShapes: {
        classic: { label: 'InfinityGrid', hint: 'Slides in by its side tabs.' },
        cullenect: { label: 'Cullenect', hint: 'Clips into a Cullenect label socket.' },
        pred: { label: 'Pred', hint: 'Side tabs with latch holes, for Pred\'s bins.' },
        plain: { label: 'Flat plate', hint: 'A plain rounded plate to glue on, in any size.' }
    },
    leftLayouts: {
        '0': { label: 'No icon', iconCount: 0 },
        '1': { label: 'Icon left', iconCount: 1, arrangement: 'side' },
        '1t': { label: 'Icon on top', iconCount: 1, arrangement: 'top' },
        '2h': { label: 'Two icons left', iconCount: 2, arrangement: 'side' },
        '2v': { label: 'Two icons stacked', iconCount: 2, arrangement: 'stacked' },
        '2t': { label: 'Two icons on top', iconCount: 2, arrangement: 'top' }
    },
    rightLayouts: {
        '0': { label: 'No text', textCount: 0 },
        '1': { label: 'One line', textCount: 1 },
        '2': { label: 'Two lines', textCount: 2 },
        '2c': { label: 'Two columns', textCount: 2, arrangement: 'columns' }
    },
    maxSections: 4,
    maxCopies: 99,
    iconsBasePath: 'icons/' // Served from Icons_SVG
};

const DEFAULT_LABEL = Object.freeze({
    size: '1u', labelShape: 'classic', leftLayout: '1', rightLayout: '1',
    textAlign: 'center', iconSize: 100, textSize: 100
});

/** Width and height of the printable face in mm. */
function getLabelSize(tag) {
    if (tag.size !== 'custom') return CONFIG.baseSizes[tag.size];
    return {
        width: tag.customWidth ?? CONFIG.customWidth.fallback,
        // Only the flat plate has a free height; the others must fit their bin.
        height: tag.labelShape === 'plain' ? tag.customHeight ?? CONFIG.customHeight.fallback : CONFIG.baseSizes['1u'].height
    };
}

/** Flat plate controls describe the finished object. Saved sizes remain face sizes. */
function describeFlatSize(tag, fit = 0) {
    const { width, depth } = getFootprint(tag, fit);
    return `${Number(width.toFixed(3))} × ${Number(depth.toFixed(3))} mm`;
}

/** "1 unit", or "50 × 20 mm" for a custom size. */
function describeLabelSize(tag) {
    if (tag.size !== 'custom') return CONFIG.baseSizes[tag.size].label;
    if (tag.labelShape === 'plain') return describeFlatSize(tag);
    const { width, height } = getLabelSize(tag);
    return `${width} × ${height} mm`;
}

/** The label's compartments, left to right. The first one is the tag itself. */
function getCells(tag) {
    return [tag, ...(tag.sections || [])];
}

function withLabelCell(label, section, changes) {
    if (!section) return { ...label, ...changes };
    return { ...label, sections: label.sections.map((cell, index) => index === section - 1 ? { ...cell, ...changes } : cell) };
}

const ICON_FILENAME = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,150}\.svg$/i;

/** The content of one compartment: layout, icons, text and their sizes. */
function normalizeCell(cell) {
    if (!cell || typeof cell !== 'object' || Array.isArray(cell)) throw new Error('Each compartment must be an object.');
    const normalized = {};
    for (const [key, choices] of [['leftLayout', CONFIG.leftLayouts], ['rightLayout', CONFIG.rightLayouts]]) {
        const value = cell[key] ?? DEFAULT_LABEL[key];
        if (!Object.hasOwn(choices, value)) throw new Error(`Unknown ${key}: ${String(value).slice(0, 40)}`);
        normalized[key] = String(value);
    }
    for (const key of ['icons', 'texts']) {
        if (cell[key] != null && !Array.isArray(cell[key])) throw new Error(`${key} must be an array.`);
    }
    normalized.icons = [0, 1].map(index => {
        const icon = cell.icons?.[index];
        if (icon == null) return null;
        const original = icon.svg || icon.filename;
        if (typeof original !== 'string' || !ICON_FILENAME.test(original)) {
            throw new Error('Icons must refer to a local SVG filename.');
        }
        const filename = Object.hasOwn(ICON_ALIASES, original) ? ICON_ALIASES[original] : original;
        return { filename, svg: filename, name: typeof icon.name === 'string' ? cutText(icon.name, 200) : filename.replace(/\.svg$/i, '') };
    });
    normalized.texts = [0, 1].map(index => {
        const text = cell.texts?.[index] ?? '';
        if (typeof text !== 'string' || text.length > 500) throw new Error('Text lines must be strings of at most 500 characters.');
        return text;
    });
    normalized.textAlign = cell.textAlign === 'left' ? 'left' : 'center';
    for (const key of ['iconSize', 'textSize']) {
        const value = cell[key] ?? 100;
        if (!Number.isFinite(value) || value < 10 || value > 100) throw new Error(`${key} must be between 10 and 100.`);
        normalized[key] = value;
    }
    return normalized;
}

/**
 * A complete, trusted label from stored, imported or shared data. Throws on bad
 * data. The server keeps its own list of these fields (LABEL_KEYS and CELL_KEYS
 * in community.py); a field missing there is lost when a set is shared.
 */
function normalizeTag(tag) {
    if (!tag || typeof tag !== 'object' || Array.isArray(tag)) throw new Error('Each tag must be an object.');
    const normalized = {};
    for (const [key, choices] of [['size', CONFIG.baseSizes], ['labelShape', CONFIG.labelShapes]]) {
        const value = tag[key] ?? DEFAULT_LABEL[key];
        if (!Object.hasOwn(choices, value)) throw new Error(`Unknown ${key}: ${String(value).slice(0, 40)}`);
        normalized[key] = String(value);
    }
    if (tag.id != null && (typeof tag.id !== 'string' || !/^[a-zA-Z0-9_-]{1,120}$/.test(tag.id))) {
        throw new Error('Tag IDs must contain only letters, numbers, underscores or hyphens.');
    }
    normalized.id = tag.id || generateId();
    Object.assign(normalized, normalizeCell(tag));
    if (normalized.size === 'custom') {
        for (const key of ['customWidth', 'customHeight']) {
            const { min, max, fallback } = CONFIG[key];
            const value = tag[key] ?? fallback;
            if (!Number.isFinite(value) || value < min || value > max) throw new Error(`${key} must be between ${min} and ${max} mm.`);
            normalized[key] = value;
        }
    }
    if (tag.sections != null) {
        if (!Array.isArray(tag.sections) || tag.sections.length >= CONFIG.maxSections) {
            throw new Error(`A label can have at most ${CONFIG.maxSections} compartments.`);
        }
        if (tag.sections.length) normalized.sections = tag.sections.map(normalizeCell);
    }
    const copies = tag.copies ?? 1;
    if (!Number.isInteger(copies) || copies < 1 || copies > CONFIG.maxCopies) throw new Error(`copies must be between 1 and ${CONFIG.maxCopies}.`);
    if (copies > 1) normalized.copies = copies;
    normalized.name = typeof tag.name === 'string' && tag.name.trim() ? cutText(tag.name, 1000) : buildTagName(normalized);
    for (const key of ['createdAt', 'updatedAt']) {
        if (Number.isFinite(tag[key])) normalized[key] = tag[key];
    }
    for (const key of ['contentColor', 'backgroundColor']) {
        if (typeof tag[key] === 'string' && /^(#[0-9a-f]{3,8}|[a-z]+)$/i.test(tag[key])) normalized[key] = tag[key];
    }
    return normalized;
}

/** An independent copy, so edits never reach the saved label. */
function cloneTag(tag) {
    const cloneCell = cell => ({ ...cell, icons: cell.icons.map(icon => icon ? { ...icon } : null), texts: [...cell.texts] });
    const copy = cloneCell(tag);
    if (tag.sections) copy.sections = tag.sections.map(cloneCell);
    return copy;
}

function hasContent(tag) {
    return getCells(tag).some(cell =>
        cell.icons.slice(0, CONFIG.leftLayouts[cell.leftLayout].iconCount).some(Boolean) ||
        cell.texts.slice(0, CONFIG.rightLayouts[cell.rightLayout].textCount).some(text => (text || '').trim()));
}

/** Name built from the icons and text a layout actually shows. */
function buildTagName(tag) {
    const names = getCells(tag).map(cell => {
        const icons = cell.icons.slice(0, CONFIG.leftLayouts[cell.leftLayout].iconCount).filter(Boolean).map(getIconDisplayName);
        const texts = cell.texts.slice(0, CONFIG.rightLayouts[cell.rightLayout].textCount).map(text => (text || '').trim()).filter(Boolean);
        const used = new Set(texts.map(text => text.toLowerCase()));
        // The text says what the label is; the icon only names labels without text.
        return texts.length ? texts.join(' ') : icons.filter(name => !used.has(name.toLowerCase())).join(' ');
    }).filter(Boolean);
    return names.join(' / ') || 'Untitled';
}

// ============================================
// COLORS
// ============================================
const DEFAULT_PRINT_COLORS = { base: '#000000', content: '#FFFFFF' };

/** #rrggbb for any colour the app accepts (backups may hold names or short hex). */
function toHexColor(color, fallback) {
    if (/^#[0-9a-f]{6}$/i.test(color || '')) return color.toUpperCase();
    if (!color || !_textMeasureCtx) return fallback;
    _textMeasureCtx.fillStyle = fallback;
    _textMeasureCtx.fillStyle = color;
    const parsed = String(_textMeasureCtx.fillStyle);
    return /^#[0-9a-f]{6}$/i.test(parsed) ? parsed.toUpperCase() : fallback;
}

function getPrintColors(tag) {
    return {
        base: toHexColor(tag.backgroundColor, DEFAULT_PRINT_COLORS.base),
        content: toHexColor(tag.contentColor, DEFAULT_PRINT_COLORS.content)
    };
}

/** The colours, besides the label's own, of the icons a label shows. */
function getLabelIconColors(tag) {
    const filenames = getCells(tag).flatMap(cell =>
        cell.icons.slice(0, CONFIG.leftLayouts[cell.leftLayout].iconCount).filter(Boolean).map(icon => icon.filename));
    return [...new Set(filenames.flatMap(getIconColors))];
}

// Like traceLabel, subtract the painted areas from the silhouette. Only icon-only
// labels need this check. Cache the answer with the drawing, never the pixels.
const _unpaintedInk = new WeakMap();
function iconUsesTextColor(icon) {
    if (!icon) return false;
    const drawing = getLoadedDrawing(icon.filename);
    if (!drawing?.colors?.length) return true;
    if (drawing.colors.some(area => area.path === drawing.path)) return false;
    if (typeof Path2D !== 'function') return true;
    if (!_unpaintedInk.has(drawing)) {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 256;
        const ctx = canvas.getContext('2d');
        ctx.scale(canvas.width / 100, canvas.height / 100);
        ctx.fill(new Path2D(drawing.path), 'evenodd');
        ctx.globalCompositeOperation = 'destination-out';
        for (const area of drawing.colors) ctx.fill(new Path2D(area.path), 'evenodd');
        const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
        _unpaintedInk.set(drawing, data.some((value, i) => i % 4 === 3 && value > 127));
    }
    return _unpaintedInk.get(drawing);
}

function getLabelInkColors(tag, colours = 'all') {
    const { content } = getPrintColors(tag);
    if (colours === 'two') return [content];
    const colors = getLabelIconColors(tag);
    const usesText = !colors.length || getCells(tag).some(cell =>
        cell.texts.slice(0, CONFIG.rightLayouts[cell.rightLayout].textCount).some(text => text.trim()) ||
        cell.icons.slice(0, CONFIG.leftLayouts[cell.leftLayout].iconCount).some(iconUsesTextColor));
    return usesText ? [content, ...colors] : colors;
}

/** Whether one #rrggbb colour can hardly be told from another. */
function isAlmostSame(one, other) {
    const light = hex => [1, 3, 5].reduce((sum, at, i) => {
        const part = parseInt(hex.slice(at, at + 2), 16) / 255;
        return sum + [0.2126, 0.7152, 0.0722][i] * (part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4);
    }, 0.05);
    const [a, b] = [light(one), light(other)];
    return Math.max(a, b) / Math.min(a, b) < 1.5;
}

/** True when text or a part of an icon can hardly be told from the background. */
function isHardToSee(tag) {
    const { base } = getPrintColors(tag);
    return getLabelInkColors(tag).some(color => isAlmostSame(base, color));
}

/** The same label with the colours it is printed in, for previews. */
function withPrintColors(tag) {
    const { base, content } = getPrintColors(tag);
    return { ...tag, backgroundColor: base, contentColor: content };
}

// ============================================
// ICON SOURCES
// ============================================
// Filenames say where an icon comes from:
//   mechanical_nut_hex.svg   built in, served from Icons_SVG
//   my_<id>.svg              drawn here, stored on this device (store.js)
//   community_<id>.svg       published by someone, served by the server
//   gen_screw_....svg        drawn on the fly from its own name (screws.js)

let ICONS_FILES = [];
let ICONS_CACHE_TOKEN = String(Date.now());
const _iconSourceCache = new Map();

/** `path` is all the ink of an icon; `colors`, [{ color, path }], are areas drawn over it. */
function buildIconSvg(path, colors = []) {
    const areas = colors.map(area => `<path data-color="${area.color}" fill="${area.color}" fill-rule="evenodd" d="${area.path}"/>`);
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><path fill="#000" fill-rule="evenodd" d="${path}"/>${areas.join('')}</svg>`;
}

/** SVG text for icons made in the browser, or null when the server has the file. */
function getLocalIconSvg(filename) {
    if (isGeneratedIcon(filename)) return drawGeneratedIcon(filename);
    const own = findMyIcon(filename);
    return own ? buildIconSvg(own.path, own.colors) : null;
}

/** A URL for <img src>. */
function buildIconUrl(filename) {
    const local = getLocalIconSvg(filename);
    if (local) return svgToDataUrl(local);
    return `${CONFIG.iconsBasePath}${encodeURIComponent(String(filename || '').replace(/^\/+/, ''))}?v=${encodeURIComponent(ICONS_CACHE_TOKEN)}`;
}

function getIconSource(filename) {
    const local = getLocalIconSvg(filename);
    if (local) return Promise.resolve(local);
    const url = buildIconUrl(filename);
    if (!_iconSourceCache.has(url)) {
        const request = fetch(url).then(response => {
            if (!response.ok) throw new Error(`Icon could not be loaded (HTTP ${response.status}).`);
            return response.text();
        }).catch(error => {
            _iconSourceCache.delete(url);
            throw error;
        });
        _iconSourceCache.set(url, request);
    }
    return _iconSourceCache.get(url);
}

// ============================================
// TEXT
// ============================================
const TEXT_FONT_WEIGHT = 400;
const TEXT_FONT_FAMILY = '"StickerText", "Bungee", "Arial Black", Arial, sans-serif';
const TEXT_FONT_LOAD_SPEC = '400 16px "StickerText"';
const SVG_TEXT_SCALE = 1.2;
const TEXT_STROKE_RATIO = 0.04;
const TEXT_FIT_WIDTH_RATIO = 0.96;
const TEXT_FIT_HEIGHT_CAP = 0.9;
const _textMeasureCanvas = document.createElement('canvas');
const _textMeasureCtx = _textMeasureCanvas.getContext('2d');
let _textFontLoadPromise = null;
let _embeddedFontPromise = null;

function getEmbeddedFontCSS() {
    if (!_embeddedFontPromise) {
        _embeddedFontPromise = fetch('/assets/fonts/Bungee-Regular.ttf')
            .then(response => {
                if (!response.ok) throw new Error('The label font could not be loaded. Please reload and try again.');
                return response.arrayBuffer();
            }).then(buffer => {
                const bytes = new Uint8Array(buffer);
                let binary = '';
                for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
                return `@font-face { font-family: StickerText; src: url(data:font/ttf;base64,${btoa(binary)}) format('truetype'); font-weight: 400; }`;
            }).catch(error => {
                _embeddedFontPromise = null;
                throw error;
            });
    }
    return _embeddedFontPromise;
}

async function ensureTextFontLoaded() {
    if (!document.fonts || !document.fonts.load) return;
    if (!_textFontLoadPromise) {
        _textFontLoadPromise = document.fonts.load(TEXT_FONT_LOAD_SPEC).catch(() => { });
    }
    await _textFontLoadPromise;
}

function getTextMetrics(text, fontSize) {
    if (!_textMeasureCtx || !text || !fontSize) {
        return { width: 0, left: 0 };
    }

    _textMeasureCtx.font = `${TEXT_FONT_WEIGHT} ${fontSize}px ${TEXT_FONT_FAMILY}`;
    const metrics = _textMeasureCtx.measureText(text);
    const hasBoxMetrics = Number.isFinite(metrics.actualBoundingBoxLeft) && Number.isFinite(metrics.actualBoundingBoxRight);

    if (hasBoxMetrics) {
        return {
            width: metrics.actualBoundingBoxLeft + metrics.actualBoundingBoxRight,
            left: metrics.actualBoundingBoxLeft
        };
    }

    return {
        width: metrics.width,
        left: 0
    };
}

function getVisualTextStartX(text, targetLeftX, fontSize) {
    if (!text || fontSize <= 0) {
        return targetLeftX;
    }

    const svgFontSize = fontSize * SVG_TEXT_SCALE;
    const metrics = getTextMetrics(text, svgFontSize);
    return targetLeftX + metrics.left;
}

function createTextSVGElement(text, x, y, fontSize, anchor, color = 'black') {
    const svgFontSize = fontSize * SVG_TEXT_SCALE;
    const strokeWidth = Math.max(0.04, svgFontSize * TEXT_STROKE_RATIO);
    return `<text x="${x}" y="${y}" font-size="${svgFontSize}" text-anchor="${anchor}" dominant-baseline="central" fill="${escapeXml(color)}" stroke="${escapeXml(color)}" stroke-width="${strokeWidth}" paint-order="stroke fill">${escapeXml(text)}</text>\n`;
}

// Colour fonts can ignore SVG fill or disappear from SVG images entirely.
// Draw the whole line together to preserve shaping, then use only its alpha
// as a mask for the label ink. The print preview and all exports share it.
function emojiLineImage(text, slot, fontSize, align, color) {
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.ceil(slot.w * TRACE_PX_PER_MM));
    canvas.height = Math.max(1, Math.ceil(slot.h * TRACE_PX_PER_MM));
    const ctx = canvas.getContext('2d');
    const size = fontSize * SVG_TEXT_SCALE * TRACE_PX_PER_MM;
    ctx.font = `${TEXT_FONT_WEIGHT} ${size}px ${TEXT_FONT_FAMILY}`;
    ctx.lineWidth = Math.max(0.04 * TRACE_PX_PER_MM, size * TEXT_STROKE_RATIO);
    const metrics = ctx.measureText(text);
    const width = metrics.actualBoundingBoxLeft + metrics.actualBoundingBoxRight + ctx.lineWidth;
    const height = metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent + ctx.lineWidth;
    const scale = Math.min(1, canvas.width / width, canvas.height / height);
    const x = align === 'left' ? 0 : (canvas.width - scale * width) / 2;
    ctx.translate(x, (canvas.height - scale * height) / 2);
    ctx.scale(scale, scale);
    const start = metrics.actualBoundingBoxLeft + ctx.lineWidth / 2;
    const baseline = metrics.actualBoundingBoxAscent + ctx.lineWidth / 2;
    ctx.strokeText(text, start, baseline);
    ctx.fillText(text, start, baseline);
    ctx.resetTransform();
    ctx.globalCompositeOperation = 'source-in';
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    return `<image x="${slot.x}" y="${slot.y}" width="${slot.w}" height="${slot.h}" preserveAspectRatio="none" href="${canvas.toDataURL()}"/>`;
}

function calculateFontSize(text, availableWidth, maxHeight) {
    if (!text || availableWidth <= 0 || maxHeight <= 0) {
        return 0;
    }

    const usableWidth = availableWidth * TEXT_FIT_WIDTH_RATIO;
    const cappedMaxHeight = maxHeight * TEXT_FIT_HEIGHT_CAP;

    let min = 0;
    let max = cappedMaxHeight;
    let best = 0;

    for (let i = 0; i < 14; i++) {
        const mid = (min + max) / 2;
        const svgFontSize = mid * SVG_TEXT_SCALE;
        const metrics = getTextMetrics(text, svgFontSize);

        if (metrics.width <= usableWidth) {
            best = mid;
            min = mid;
        } else {
            max = mid;
        }
    }

    return Math.min(cappedMaxHeight, best);
}

// ============================================
// LAYOUT
// ============================================
const LABEL_MARGIN = 0.6;
const ICON_GAP = 0.6;
const ICON_TEXT_GAP = 0.25;
const TOP_LAYOUT_GAP = 0.3;
// Icons never take more than this share of a compartment that also has text.
const MIN_TEXT_SHARE = 0.4;
const DIVIDER_WIDTH = 0.5;
// Real-size drawings may come closer to the edge than other content.
const REAL_SIZE_MARGIN = 0.25;
const MIN_ICON_SHRINK = 0.6;

/**
 * Slots of one compartment, in mm from the label's top left corner.
 * Each is { type, index, x, y, w, h, zone }: the box its content is fitted to
 * and the larger area around it that selects it.
 */
function layoutCell(cell, { x: originX, width, height }) {
    const left = CONFIG.leftLayouts[cell.leftLayout];
    const right = CONFIG.rightLayouts[cell.rightLayout];
    const iconScale = (cell.iconSize ?? 100) / 100;
    const textScale = (cell.textSize ?? 100) / 100;
    const slots = [];
    // Boxes are placed by their vertical centre, so resizing never shifts them.
    const add = (type, index, x, centerY, w, h, zone) => slots.push({
        type, index, x: originX + x, y: centerY - h / 2, w, h, centerY,
        zone: { x: originX + zone.x, y: zone.y, w: zone.w, h: zone.h }
    });

    /** Icon boxes for a row this high. Drawings with a real size (screws) keep
     *  it for as long as possible: ordinary icons beside them shrink first. */
    function measureIcons(rowHeight, maxWidth, gap, realHeight = rowHeight) {
        const sizes = Array.from({ length: left.iconCount }, (_, index) => {
            const filename = cell.icons[index]?.filename;
            const natural = filename ? getIconNaturalSize(filename) : null;
            if (!natural) return { w: rowHeight, h: rowHeight };
            const scale = Math.min(1, realHeight / natural.height);
            return { w: natural.width * scale, h: natural.height * scale, real: true };
        });
        const room = maxWidth - (sizes.length - 1) * gap;
        const width = list => list.reduce((sum, size) => sum + size.w, 0);
        const plain = sizes.filter(size => !size.real);
        if (plain.length && plain.length < sizes.length) {
            const remaining = room - width(sizes.filter(size => size.real));
            const scale = Math.max(MIN_ICON_SHRINK, Math.min(1, remaining / width(plain)));
            plain.forEach(size => { size.w *= scale; size.h *= scale; });
        }
        const fit = Math.min(1, room / width(sizes)) * iconScale;
        return sizes.map(size => ({ w: size.w * fit, h: size.h * fit }));
    }

    function addText(x, y, w, h, zone) {
        if (right.arrangement === 'columns') {
            const column = (w - LABEL_MARGIN) / 2;
            for (let i = 0; i < 2; i++) {
                add('text', i, x + i * (column + LABEL_MARGIN), y + h / 2, column, h * textScale,
                    { x: zone.x + i * zone.w / 2, y: zone.y, w: zone.w / 2, h: zone.h });
            }
            return;
        }
        const count = right.textCount;
        const gap = left.arrangement === 'top' ? TOP_LAYOUT_GAP : LABEL_MARGIN;
        const row = (h - (count - 1) * gap) / count;
        for (let i = 0; i < count; i++) {
            add('text', i, x, y + i * (row + gap) + row / 2, w, row * textScale,
                { x: zone.x, y: zone.y + i * zone.h / count, w: zone.w, h: zone.h / count });
        }
    }

    if (left.arrangement === 'top' && right.textCount) {
        const row = (height - 3 * TOP_LAYOUT_GAP) / 2;
        const icons = measureIcons(row, width - 2 * LABEL_MARGIN, TOP_LAYOUT_GAP);
        const total = icons.reduce((sum, icon) => sum + icon.w, 0) + (icons.length - 1) * TOP_LAYOUT_GAP;
        let x = (width - total) / 2;
        icons.forEach((icon, i) => {
            add('icon', i, x, TOP_LAYOUT_GAP + row / 2, icon.w, icon.h,
                { x: i * width / icons.length, y: 0, w: width / icons.length, h: height / 2 });
            x += icon.w + TOP_LAYOUT_GAP;
        });
        addText(LABEL_MARGIN, 2 * TOP_LAYOUT_GAP + row, width - 2 * LABEL_MARGIN, row,
            { x: 0, y: height / 2, w: width, h: height / 2 });
        return slots;
    }

    const rowHeight = height - 2 * LABEL_MARGIN;
    const inner = width - 2 * LABEL_MARGIN;
    const iconRoom = right.textCount ? inner - ICON_TEXT_GAP - MIN_TEXT_SHARE * width : inner;
    let textX = LABEL_MARGIN;
    if (left.iconCount) {
        const stacked = left.arrangement === 'stacked';
        const slotHeight = stacked ? (rowHeight - ICON_GAP) / 2 : rowHeight;
        const icons = stacked
            ? Array.from({ length: 2 }, () => Math.min(slotHeight, iconRoom) * iconScale).map(side => ({ w: side, h: side }))
            : measureIcons(rowHeight, iconRoom, ICON_GAP, height - 2 * REAL_SIZE_MARGIN);
        const total = stacked ? icons[0].w : icons.reduce((sum, icon) => sum + icon.w, 0) + (icons.length - 1) * ICON_GAP;
        // Without text the icons are the label, so they follow its alignment.
        const start = right.textCount || cell.textAlign === 'left' ? LABEL_MARGIN : (width - total) / 2;
        const zoneWidth = right.textCount ? start + total + ICON_TEXT_GAP : width;
        let x = start;
        icons.forEach((icon, i) => {
            const top = LABEL_MARGIN + (stacked ? i * (slotHeight + ICON_GAP) : 0);
            add('icon', i, x, top + slotHeight / 2, icon.w, icon.h, stacked
                ? { x: 0, y: i * height / 2, w: zoneWidth, h: height / 2 }
                : { x: i * zoneWidth / icons.length, y: 0, w: zoneWidth / icons.length, h: height });
            if (!stacked) x += icon.w + ICON_GAP;
        });
        textX = start + total + ICON_TEXT_GAP;
    }
    if (right.textCount) {
        addText(textX, LABEL_MARGIN, width - textX - LABEL_MARGIN, rowHeight,
            { x: left.iconCount ? textX : 0, y: 0, w: width - (left.iconCount ? textX : 0), h: height });
    }
    return slots;
}

/** Every slot of a label, with its compartment in `section`. */
function layoutLabel(tag) {
    const { width, height } = getLabelSize(tag);
    const cells = getCells(tag);
    const cellWidth = width / cells.length;
    return cells.flatMap((cell, section) =>
        layoutCell(cell, { x: section * cellWidth, width: cellWidth, height }).map(slot => ({ ...slot, section })));
}

/** Font size and anchor position that fit `text` into a text slot. */
function fitText(text, slot, textAlign) {
    const fontSize = calculateFontSize(text, slot.w, slot.h);
    return {
        fontSize,
        x: textAlign === 'left' ? getVisualTextStartX(text, slot.x, fontSize) : slot.x + slot.w / 2,
        y: slot.centerY,
        anchor: textAlign === 'left' ? 'start' : 'middle'
    };
}

// A 0.4 mm nozzle needs about this much height for a letter or an icon to read well.
const MIN_LETTER_HEIGHT = 2;
const MIN_ICON_HEIGHT = 3.5;
const CAP_HEIGHT_RATIO = 0.72; // of the font size

/** Plain sentences about what will not print well; empty when all is fine. */
function getPrintWarnings(tag, colours = state.settings.colours) {
    const cells = getCells(tag);
    const { base } = getPrintColors(tag);
    const hidden = colours !== 'two' && getLabelIconColors(tag).some(color => isAlmostSame(base, color));
    let text = false, icon = false;
    for (const slot of layoutLabel(tag)) {
        const cell = cells[slot.section];
        if (slot.type === 'icon') icon ||= Boolean(cell.icons[slot.index]) && slot.h < MIN_ICON_HEIGHT && slot.w < MIN_ICON_HEIGHT;
        else {
            const value = (cell.texts[slot.index] || '').trim();
            text ||= Boolean(value) && fitText(value, slot, cell.textAlign).fontSize * SVG_TEXT_SCALE * CAP_HEIGHT_RATIO < MIN_LETTER_HEIGHT;
        }
    }
    return [
        ...(text ? ['This text will be tiny in print. Try two lines or a bigger label.'] : []),
        ...(icon ? ['This icon will be tiny in print. Try fewer icons or a bigger label.'] : []),
        ...(hidden ? ['A colour in this icon is almost the same as the plate. Try another plate colour.'] : [])
    ];
}

// ============================================
// DRAWING
// ============================================
/** The label face as SVG. `forceBlack` gives all ink black on white, for printing, and
 *  fails when an icon is missing; other pictures then show a crossed box.
 *  `skipText` leaves the text out, for the workbench's live text fields. */
async function generateSVGString(tag, forceBlack = false, { skipText = false, matchIcons = false } = {}) {
    await ensureTextFontLoaded();
    const fontCSS = skipText ? '' : await getEmbeddedFontCSS();
    const { width, height } = getLabelSize(tag);
    const cells = getCells(tag);
    const contentColor = forceBlack ? 'black' : (tag.contentColor || 'black');
    const backgroundColor = forceBlack ? 'white' : (tag.backgroundColor || 'white');

    let content = `<rect x="0" y="0" width="${width}" height="${height}" fill="${escapeXml(backgroundColor)}" />`;
    for (let i = 1; i < cells.length; i++) {
        content += `<rect x="${i * width / cells.length - DIVIDER_WIDTH / 2}" y="${height * 0.15}" width="${DIVIDER_WIDTH}" height="${height * 0.7}" fill="${escapeXml(contentColor)}" />`;
    }
    for (const slot of layoutLabel(tag)) {
        const cell = cells[slot.section];
        if (slot.type === 'icon') {
            const icon = cell.icons[slot.index];
            if (icon) content += await createIconSVGElement(icon, slot, contentColor, { forceBlack, matchIcons });
        } else if (!skipText) {
            const text = cell.texts[slot.index] || '';
            if (!text) continue;
            const { fontSize, x, y, anchor } = fitText(text, slot, cell.textAlign);
            content += /[\p{Extended_Pictographic}\p{Regional_Indicator}\u20e3]/u.test(text)
                ? emojiLineImage(text, slot, fontSize, cell.textAlign, contentColor)
                : createTextSVGElement(text, x, y, fontSize, anchor, contentColor);
        }
    }
    return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg"
     width="${width}mm"
     height="${height}mm"
     viewBox="0 0 ${width} ${height}">
  <style>
    ${fontCSS}
    text { font-family: "StickerText", "Bungee", "Arial Black", Arial, sans-serif; font-weight: 400; }
  </style>
  ${content}
</svg>`;
}

let _iconIdCounter = 0;

/** An icon in two layers: its ink as SVG, and the areas that have a colour of their own.
 *  `cutOut` leaves the areas out of the ink, or its edge would show around them. */
async function readIconDrawing(filename, { cutOut = false } = {}) {
    const svg = new DOMParser().parseFromString(await getIconSource(filename), 'image/svg+xml').querySelector('svg');
    const areas = [];
    for (const element of svg.querySelectorAll('path[data-color]')) {
        const [area] = normalizeIconColors([{ color: element.getAttribute('data-color'), path: element.getAttribute('d') }]);
        if (!area) continue;
        areas.push(area);
        element.remove();
    }
    if (cutOut && areas.length) {
        // With the even-odd rule, what is in a path twice is a hole.
        const path = svg.querySelector('path');
        path.setAttribute('d', [path.getAttribute('d'), ...areas.map(area => area.path)].join(''));
    }
    return { viewBox: svg.getAttribute('viewBox'), ink: svg.innerHTML, areas };
}

/** Nested <svg>: the browser handles viewBox mapping natively, including masks,
 *  clips, defs and non-zero viewBox origins. */
function placeIcon({ x, y, w, h }, viewBox, content) {
    return `<svg x="${x}" y="${y}" width="${w}" height="${h}" viewBox="${viewBox || `0 0 ${w} ${h}`}" overflow="hidden">${content}</svg>\n`;
}

async function createIconSVGElement(icon, slot, color, { forceBlack = false, matchIcons = false } = {}) {
    let drawing;
    try {
        drawing = await readIconDrawing(icon.filename, { cutOut: !forceBlack && !matchIcons });
    } catch (error) {
        console.error('Error loading an icon:', error);
        if (forceBlack) throw new Error(`The icon “${getIconDisplayName(icon)}” could not be loaded. Choose another icon, or try again.`);
        const { x, y, w, h } = slot, line = Math.min(w, h) / 12;
        const [left, top, right, bottom] = [x + line, y + line, x + w - line, y + h - line];
        return `<path d="M${left} ${top}H${right}V${bottom}H${left}ZL${right} ${bottom}M${right} ${top}L${left} ${bottom}" fill="none" stroke="${escapeXml(color)}" stroke-width="${line}"/>\n`;
    }

    // Make IDs unique to avoid conflicts between multiple icons
    const uid = 'ic' + (++_iconIdCounter);
    const ink = placeIcon(slot, drawing.viewBox, drawing.ink
        .replace(/\bid="([^"]*)"/g, `id="${uid}_$1"`)
        .replace(/url\(#([^)]*)\)/g, `url(#${uid}_$1)`)
        .replace(/href="#([^"]*)"/g, `href="#${uid}_$1"`));
    if (forceBlack) return ink;
    const areas = matchIcons ? '' : drawing.areas.map(area => `<path fill="${area.color}" fill-rule="evenodd" d="${area.path}"/>`).join('');
    const colored = areas && placeIcon(slot, drawing.viewBox, areas);
    if (color === 'black') return ink + colored;
    // Icons are drawn black on white or transparent. Turn darkness
    // into opacity and fill it, so white cut-outs show the base.
    return `<filter id="${uid}_tint" x="0" y="0" width="100%" height="100%" color-interpolation-filters="sRGB"><feColorMatrix values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  -0.2126 -0.7152 -0.0722 1 0" result="ink"/><feFlood flood-color="${escapeXml(color)}"/><feComposite operator="in" in2="ink"/></filter><g filter="url(#${uid}_tint)">${ink}</g>\n${colored}`;
}

function svgToDataUrl(svg) {
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

/** Picture of the physical label: base plate with its side tabs around the face. */
function renderPlateHtml(tag, face) {
    const { width, height } = getLabelSize(tag);
    return `<div class="label-plate" data-shape="${tag.labelShape || 'classic'}" style="--w:${width};--h:${height};--base:${getPrintColors(tag).base}"><div class="label-face">${face}</div></div>`;
}

async function svgToImageData(svgString, widthMM, heightMM, pxPerMM) {
    return new Promise((resolve, reject) => {
        const widthPx = widthMM * pxPerMM;
        const heightPx = heightMM * pxPerMM;

        const img = new Image();
        img.onload = () => {
            const canvas = document.createElement('canvas');
            canvas.width = widthPx;
            canvas.height = heightPx;
            const ctx = canvas.getContext('2d');

            // Draw white background
            ctx.fillStyle = 'white';
            ctx.fillRect(0, 0, widthPx, heightPx);

            // Draw the SVG text and icons (assuming they are black)
            ctx.drawImage(img, 0, 0, widthPx, heightPx);

            const imageData = ctx.getImageData(0, 0, widthPx, heightPx);
            resolve(imageData);
        };
        img.onerror = (e) => reject(new Error('Failed to load SVG into Image for contour extraction'));
        img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svgString);
    });
}

// Pred's latches go through the ends of the label, a little outside of its face.
const LATCH_HOLE = { outside: 0.15, radius: 0.75, gap: 0.1 };
const TRACE_PX_PER_MM = 28;

/** One black drawing for every colour that the label's icons have besides its own. */
async function drawIconColors(tag) {
    const { width, height } = getLabelSize(tag);
    const { content } = getPrintColors(tag);
    const cells = getCells(tag), drawings = new Map();
    for (const slot of layoutLabel(tag)) {
        const icon = slot.type === 'icon' && cells[slot.section].icons[slot.index];
        if (!icon) continue;
        const { viewBox, areas } = await readIconDrawing(icon.filename);
        for (const { color, path } of areas) {
            const key = color.toUpperCase();
            if (key === content) continue;
            drawings.set(key, (drawings.get(key) || '') + placeIcon(slot, viewBox, `<path fill-rule="evenodd" d="${path}"/>`));
        }
    }
    return [...drawings].map(([color, drawing]) => ({
        color, svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}mm" height="${height}mm" viewBox="0 0 ${width} ${height}">${drawing}</svg>`
    }));
}

/**
 * What is printed, colour by colour, in mm from the top left corner (y down):
 * { width, height, parts: [{ color, shapes: [{ outer, holes }] }] }. The first
 * part has color null, the label's own colour, and may be empty. Parts do not
 * overlap, except by the tracing tolerance.
 */
async function traceLabel(tag, { toleranceMM = 0.01 } = {}) {
    const { width, height } = getLabelSize(tag);
    const read = async svg => buildDarknessField(await svgToImageData(svg, width, height, TRACE_PX_PER_MM));
    const trace = ink => traceShapes(ink, TRACE_PX_PER_MM, { toleranceMM });
    const ink = await read(await generateSVGString(tag, true));
    if (tag.labelShape === 'pred') {
        const { outside, radius, gap } = LATCH_HOLE;
        for (const x of [-outside, width + outside]) {
            clearDisc(ink, x * TRACE_PX_PER_MM, height / 2 * TRACE_PX_PER_MM, (radius + gap) * TRACE_PX_PER_MM);
        }
    }
    const colored = [];
    for (const { color, svg } of await drawIconColors(tag)) {
        const area = await read(svg);
        splitField(ink, area);
        colored.push({ color, shapes: trace(area) });
    }
    const parts = [{ color: null, shapes: trace(ink) }, ...colored.filter(part => part.shapes.length)];
    if (!parts.some(part => part.shapes.length)) throw new Error('This label is empty. Add an icon or text first.');
    return { width, height, parts };
}
