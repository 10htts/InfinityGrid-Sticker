// ============================================
// SCREWS
// ============================================
// Screw drawings at their real size, understanding typed screw names, and the
// builder that makes a drawer of screw labels in one go.
//
// A drawing is stored nowhere: its filename says what it shows and it is drawn
// on demand. Labels, backups and shared sets keep these names, so the format is
// public and must keep meaning the same screw:
//   gen_screw_<head>_<thread diameter, mm × 100>_<length, mm × 100>.svg
// The length is measured under the head, but overall for countersunk, set and
// wood screws.

// `table` rows are [thread diameter, head diameter, head height] in mm.
const _screwHeads = {
    // ISO 4762
    socket: {
        name: 'socket head screw', short: 'Socket',
        table: [[1.6, 3, 1.6], [2, 3.8, 2], [2.5, 4.5, 2.5], [3, 5.5, 3], [4, 7, 4], [5, 8.5, 5], [6, 10, 6], [8, 13, 8], [10, 16, 10], [12, 18, 12]]
    },
    // ISO 7380-1 from M3; the smaller sizes are not standardised.
    button: {
        name: 'button head screw', short: 'Button',
        table: [[1.6, 2.9, 0.9], [2, 3.5, 1.3], [2.5, 4.7, 1.5], [3, 5.7, 1.65], [4, 7.6, 2.2], [5, 9.5, 2.75], [6, 10.5, 3.3], [8, 14, 4.4], [10, 17.5, 5.5], [12, 21, 6.6]]
    },
    // ISO 7046-1 up to M2.5, then the DIN 7991 heads that shops sell as ISO 10642.
    countersunk: {
        name: 'countersunk screw', short: 'Countersunk', overall: true,
        table: [[1.6, 3, 1], [2, 3.8, 1.2], [2.5, 4.7, 1.5], [3, 6, 1.7], [4, 8, 2.3], [5, 10, 2.8], [6, 12, 3.3], [8, 16, 4.4], [10, 20, 5.5], [12, 24, 6.5]]
    },
    // ISO 7045
    pan: {
        name: 'pan head screw', short: 'Pan',
        table: [[1.6, 3.2, 1.3], [2, 4, 1.6], [2.5, 5, 2.1], [3, 5.6, 2.4], [4, 8, 3.1], [5, 9.5, 3.7], [6, 12, 4.6], [8, 16, 6], [10, 20, 7.5]]
    },
    // ISO 4017: the middle column is the width across flats.
    hex: {
        name: 'hex head screw', short: 'Hex',
        table: [[1.6, 3.2, 1.1], [2, 4, 1.4], [2.5, 5, 1.7], [3, 5.5, 2], [4, 7, 2.8], [5, 8, 3.5], [6, 10, 4], [8, 13, 5.3], [10, 16, 6.4], [12, 18, 7.5]]
    },
    // DIN 7984 from M3; the smaller sizes are not standardised.
    low: {
        name: 'low head screw', short: 'Low head',
        table: [[1.6, 3, 1.1], [2, 3.8, 1.3], [2.5, 4.5, 1.6], [3, 5.5, 2], [4, 7, 2.8], [5, 8.5, 3.5], [6, 10, 4], [8, 13, 5], [10, 16, 6], [12, 18, 7]]
    },
    // ISO 7380-2: the middle column is the flange diameter.
    flange: {
        name: 'flanged button head screw', short: 'Flange',
        table: [[2, 4.7, 1.3], [2.5, 5.8, 1.5], [3, 6.9, 1.65], [4, 9.4, 2.2], [5, 11.8, 2.75], [6, 13.6, 3.3], [8, 17.8, 4.4], [10, 21.9, 5.5], [12, 26, 6.6]]
    },
    set: { name: 'set screw', short: 'Set screw', overall: true },
    wood: { name: 'wood screw', short: 'Wood', overall: true }
};

// ISO coarse thread.
const _screwPitches = [[1.6, 0.35], [2, 0.4], [2.5, 0.45], [3, 0.5], [4, 0.7], [5, 0.8], [6, 1], [8, 1.25], [10, 1.5], [12, 1.75]];

// Anything that prints narrower than this is lost by a 0.4 mm nozzle.
const _screwMinFeature = 0.45;

const _screwName = /^gen_screw_(socket|button|countersunk|pan|hex|low|flange|set|wood)_([1-9]\d{2,3})_([1-9]\d{2,4})\.svg$/;

function isGeneratedIcon(filename) {
    return /^gen_/.test(filename || '');
}

/** { head, diameter, length } in mm, or null for any name we would not draw. */
function _screwFromFilename(filename) {
    const match = _screwName.exec(typeof filename === 'string' ? filename : '');
    if (!match) return null;
    const diameter = Number(match[2]) / 100;
    const length = Number(match[3]) / 100;
    return _screwInRange(diameter, length) ? { head: match[1], diameter, length } : null;
}

function _screwInRange(diameter, length) {
    return diameter >= 1 && diameter <= 20 && length >= 2 && length <= 200;
}

function screwIconFilename(spec) {
    const head = spec?.head || 'socket';
    const diameter = Math.round(spec?.diameter * 100);
    const length = Math.round(spec?.length * 100);
    if (!Object.hasOwn(_screwHeads, head) || !_screwInRange(diameter / 100, length / 100)) return null;
    return `gen_screw_${head}_${diameter}_${length}.svg`;
}

// ============================================
// DRAWING
// ============================================
// A screw lies down, head on the left. Its outline is described by the points
// above the axis and the points below it: [x, distance from the axis] in mm.

/** Straight lines between table rows; in proportion outside the table. */
function _screwLookup(table, diameter, column) {
    const first = table[0];
    const last = table.at(-1);
    if (diameter <= first[0]) return first[column] * diameter / first[0];
    if (diameter >= last[0]) return last[column] * diameter / last[0];
    const upper = table.findIndex(row => row[0] >= diameter);
    const [a, b] = [table[upper - 1], table[upper]];
    return a[column] + (b[column] - a[column]) * (diameter - a[0]) / (b[0] - a[0]);
}

function _screwThread(diameter) {
    const depth = Math.min(Math.max(0.12 * diameter, 0.3), 1.1, 0.22 * diameter);
    const pitch = Math.max(1, _screwLookup(_screwPitches, diameter, 1));
    return { pitch, depth, mouth: pitch / 2, floor: Math.max(_screwMinFeature, 0.35 * pitch) };
}

/** Wood threads are coarse and deep, with sharp leaning ridges. */
function _screwWoodThread(diameter) {
    const pitch = Math.max(1.4, 0.45 * diameter);
    return { pitch, depth: 0.2 * diameter, mouth: pitch - _screwMinFeature, floor: _screwMinFeature };
}

/** One edge of a wood screw: the thread runs on into the point. */
function _screwWoodEdge(start, end, radius, neck, offset) {
    const thread = _screwWoodThread(2 * radius);
    const { pitch, depth, mouth, floor } = thread;
    const point = Math.min(3.2 * radius, 0.55 * (end - neck));
    const tip = Math.min(_screwMinFeature / 2, radius);
    const surface = x => x <= end - point ? radius : radius - (radius - tip) * (x - (end - point)) / point;
    const lean = (mouth - floor) * 0.15;
    const points = [[start, radius]];
    for (let x = start + _screwMinFeature + offset; x + mouth <= end - 2 * _screwMinFeature; x += pitch) {
        const root = at => [at, Math.max(tip, surface(at) - depth)];
        points.push([x, surface(x)], root(x + lean), root(x + lean + floor), [x + mouth, surface(x + mouth)]);
    }
    // Keep the corner where the point begins, unless a notch is cut there.
    const corner = end - point;
    if (!points.some((a, i) => i && points[i - 1][0] <= corner && a[0] >= corner)) points.push([corner, radius]);
    points.push([end, tip]);
    return points.sort((a, b) => a[0] - b[0]);
}

/** One threaded edge from `start` to `end`, with a chamfered tip when asked. */
function _screwThreadEdge(start, end, radius, thread, offset, chamfer) {
    const { pitch, depth, mouth, floor } = thread;
    const tip = Math.max(0, Math.min(chamfer, (end - start) / 2));
    const points = [[start, radius]];
    for (let x = start + pitch - mouth + offset; x + mouth <= end - tip - _screwMinFeature + 1e-6; x += pitch) {
        const slope = (mouth - floor) / 2;
        points.push([x, radius], [x + slope, radius - depth], [x + mouth - slope, radius - depth], [x + mouth, radius]);
    }
    points.push([end - tip, radius], [end, radius - tip]);
    return points;
}

/** A quarter round from the face of a head out to its widest point. */
function _screwRound(width, inner, outer) {
    return Array.from({ length: 9 }, (_, step) => {
        const angle = step / 8 * Math.PI / 2;
        return [width * (1 - Math.cos(angle)), inner + (outer - inner) * Math.sin(angle)];
    });
}

/** Outline of a head that sits in front of the measured length, `k` mm long. */
function _screwHeadOutline(head, width, k) {
    const half = width / 2;
    if (head === 'socket' || head === 'low') {
        const chamfer = Math.min(0.12 * k, 0.1 * width);
        return [[0, half - chamfer], [chamfer, half], [k, half]];
    }
    if (head === 'button') {
        const lip = Math.max(0.2 * k, 0.3);
        return [..._screwRound(k - lip, 0.45 * half, half), [k, half]];
    }
    if (head === 'pan') {
        const corner = Math.min(0.55 * k, half);
        return [..._screwRound(corner, half - corner, half), [k, half]];
    }
    // Hex: across the corners, with the sharp front edges knocked off.
    const corner = half / Math.cos(Math.PI / 6);
    return [[0, 0.84 * corner], [0.1 * corner, corner], [k, corner]];
}

/** The two lines that show a hex head's three faces, as holes. */
function _screwHexLines(width, k, axis) {
    const corner = width / Math.sqrt(3);
    const length = k - 2 * _screwMinFeature;
    if (length < _screwMinFeature || corner < 1.35) return [];
    return [-corner / 2, corner / 2].map(offset => {
        const top = axis + offset - _screwMinFeature / 2;
        return [[_screwMinFeature, top], [_screwMinFeature + length, top],
            [_screwMinFeature + length, top + _screwMinFeature], [_screwMinFeature, top + _screwMinFeature]];
    });
}

/** Both edges of the whole screw. */
function _screwEdges({ head, diameter, length }) {
    const radius = diameter / 2;
    const thread = _screwThread(diameter);
    const bothEdges = (front, start, end) => [0, thread.pitch / 2]
        .map(offset => [...front, ..._screwThreadEdge(start, end, radius, thread, offset, thread.depth)]);

    if (head === 'set') {
        // The hex socket in the end is what tells a set screw from a threaded rod.
        const depth = Math.min(Math.max(0.5 * diameter, 1), 0.4 * length);
        const socket = Math.max(_screwMinFeature / 2, 0.2 * diameter);
        const front = [[depth + socket / 2, 0], [depth, socket], [0, socket], [0, radius - thread.depth], [thread.depth, radius]];
        return bothEdges(front, depth + _screwMinFeature, length);
    }

    if (head === 'countersunk' || head === 'wood') {
        const width = head === 'wood' ? 2 * diameter : _screwLookup(_screwHeads.countersunk.table, diameter, 1);
        const cone = (width - diameter) / 2; // 90 degrees
        const height = head === 'wood' ? 0.6 * diameter : _screwLookup(_screwHeads.countersunk.table, diameter, 2);
        const rim = Math.max(0.1, height - cone);
        const neck = Math.min(rim + cone, length);
        const front = [[0, width / 2], [Math.min(rim, neck), width / 2], [neck, width / 2 - Math.max(0, neck - rim)]];
        if (neck >= length) return [front, front];
        if (head === 'countersunk') return bothEdges(front, neck, length);
        // Longer wood screws have a bare shank under the head.
        const shank = length > 4 * diameter ? Math.max(neck, 0.3 * length) : neck;
        return [0, _screwWoodThread(diameter).pitch / 2]
            .map(offset => [...front, ..._screwWoodEdge(shank, length, radius, neck, offset)]);
    }

    const k = _screwLookup(_screwHeads[head].table, diameter, 2);
    const width = _screwLookup(_screwHeads[head].table, diameter, 1);
    let front;
    if (head === 'flange') {
        const collar = Math.min(Math.max(0.25 * k, 0.5), 1.2);
        const dome = k - collar;
        // ISO 7380-2 heads are a little narrower than the plain button head.
        const crown = 0.38 * width;
        front = [..._screwRound(dome, 0.45 * crown, crown), [dome, width / 2], [k, width / 2]];
    } else {
        front = _screwHeadOutline(head, width, k);
    }
    return bothEdges(front, k, k + length);
}

/** Closed loops in mm from the top left corner, and the box around them. */
function _screwShape(screw) {
    const [upper, lower] = _screwEdges(screw);
    const points = [...upper, ...lower];
    const half = Math.max(...points.map(point => point[1]));
    const outline = [
        ...upper.map(([x, h]) => [x, half - h]),
        ...lower.map(([x, h]) => [x, half + h]).reverse()
    ];
    const holes = screw.head === 'hex'
        ? _screwHexLines(_screwLookup(_screwHeads.hex.table, screw.diameter, 1),
            _screwLookup(_screwHeads.hex.table, screw.diameter, 2), half)
        : [];
    return {
        loops: [outline, ...holes],
        width: _screwRounded(Math.max(...points.map(point => point[0]))),
        height: _screwRounded(2 * half)
    };
}

function _screwRounded(value) {
    return Math.round(value * 1000) / 1000;
}

function _screwSvg(loops, width, height) {
    const path = loops.map(loop => `M${loop.map(([x, y]) => `${_screwRounded(x)} ${_screwRounded(y)}`).join('L')}Z`).join('');
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}mm" height="${height}mm" viewBox="0 0 ${width} ${height}"><path fill="#000" fill-rule="evenodd" d="${path}"/></svg>`;
}

/** An empty frame: what an unknown drawing name shows. */
function _screwUnknownSvg() {
    const square = (a, b) => [[a, a], [b, a], [b, b], [a, b]];
    return _screwSvg([square(1, 9), square(2, 8)], 10, 10);
}

function drawGeneratedIcon(filename) {
    const screw = _screwFromFilename(filename);
    if (!screw) return _screwUnknownSvg();
    const { loops, width, height } = _screwShape(screw);
    return _screwSvg(loops, width, height);
}

/** Real size in mm of a drawing made to scale, or null. */
function getIconNaturalSize(filename) {
    const screw = _screwFromFilename(filename);
    if (!screw) return null;
    const { width, height } = _screwShape(screw);
    return { width, height };
}

// ============================================
// NAMES AND TYPED TEXT
// ============================================
// Unified thread sizes by diameter in inches.
const _screwInchSizes = [
    ...Array.from({ length: 13 }, (_, number) => [`#${number}`, (60 + 13 * number) / 1000]),
    ...['1/4', '5/16', '3/8', '7/16', '1/2', '9/16', '5/8', '3/4'].map(text => [text, _screwNumber(text)])
];

/** "8", "2.5", "3/4" or "1-1/4" as a number; NaN otherwise. */
function _screwNumber(text) {
    const fraction = /^(?:(\d+)[- ])?(\d+)\/(\d+)$/.exec(text);
    if (fraction) return Number(fraction[1] || 0) + Number(fraction[2]) / Number(fraction[3]);
    return /^\d*\.?\d+$/.test(text) ? Number(text) : NaN;
}

/** A length in mm as inches in sixty-fourths, or null when it is not one. */
function _screwInchText(mm) {
    const parts = Math.round(mm / 25.4 * 64);
    if (Math.abs(parts / 64 * 25.4 - mm) > 0.006) return null;
    let numerator = parts % 64;
    let denominator = 64;
    while (numerator && numerator % 2 === 0) { numerator /= 2; denominator /= 2; }
    const whole = Math.floor(parts / 64);
    if (!numerator) return String(whole);
    return `${whole ? `${whole}-` : ''}${numerator}/${denominator}`;
}

/** "M3 × 8 socket head screw", or null for other names. */
function describeGeneratedIcon(filename) {
    const screw = _screwFromFilename(filename);
    if (!screw) return isGeneratedIcon(filename) ? 'Unknown drawing' : null;
    const { head, diameter, length } = screw;
    const inch = _screwInchSizes.find(([, inches]) => Math.round(inches * 2540) === Math.round(diameter * 100));
    let size;
    if (inch) {
        const [name] = inch;
        const text = _screwInchText(length);
        size = `${name}${name.startsWith('#') ? '' : '"'} × ${text ? `${text}"` : `${length} mm`}`;
    } else {
        size = `${head === 'wood' ? '' : 'M'}${diameter} × ${length}`;
    }
    return `${size} ${_screwHeads[head].name}`;
}

// Each phrase is taken out of the text once found; what is left must be a size.
// Order matters: longer phrases come before the words inside them.
const _screwWords = [
    ['drive', 'slotted', /\b(?:slot(?:ted)?(?: drive)?|flat ?blade)\b/g],
    ['drive', 'torx', /\b(?:torx|tx ?\d{0,2})\b/g],
    ['drive', 'phillips', /\b(?:phillips|philips|pozi(?:driv)?|cross(?: recess(?:ed)?)?|ph ?\d?|pz ?\d?)\b/g],
    ['drive', 'square', /\b(?:square|robertson)(?: drive)?\b/g],
    ['head', 'set', /\b(?:(?:socket )?set[ -]?screws?|grub(?:[ -]?screws?)?|din ?91[346]|iso ?402[679])\b/g],
    ['head', 'flange', /\b(?:flanged?(?: button)?(?: head)?|button(?: head)? flanged?|iso ?7380-2)\b/g],
    ['head', 'low', /\b(?:low[ -](?:head|profile)(?: socket)?(?: head)?(?: cap)?|lhcs|din ?7984)\b/g],
    ['head', 'button', /\b(?:button(?: socket)?(?: head)?(?: cap)?|bhcs|bhs|iso ?7380(?:-1)?)\b/g],
    ['head', 'countersunk', /\b(?:counter[ -]?sunk(?: head)?|csk|fhcs|fhs|flat(?:[ -]?head)?(?: socket)?(?: cap)?|din ?(?:965|7991)|iso ?(?:10642|7046))\b/g],
    ['head', 'pan', /\b(?:pan(?:[ -]?head)?|phs|din ?7985|iso ?7045)\b/g],
    ['socket', 'hex', /\b(?:hex(?:agon)? socket(?: head)?(?: cap)?)\b/g],
    ['drive', 'hex', /\b(?:hex(?:agon)? (?:drive|key)|allen|inbus)(?: (?:drive|key))?\b/g],
    ['head', 'hex', /\b(?:hex(?:agon)?(?: head)?(?: cap)?|hhcs|din ?93[13]|iso ?401[47])\b/g],
    ['head', 'socket', /\b(?:socket(?: head)?(?: cap)?|cap(?: head)?|shcs|din ?912|iso ?4762)\b/g],
    ['head', 'wood', /\b(?:wood|chipboard)\b/g],
    ['screw', true, /\b(?:screws?|bolts?)\b/g],
    ['noise', true, /\b(?:head|drive|machine|metric|stainless|steel|a2|a4|black|oxide|zinc|plated|brass|nylon|galvani[sz]ed)\b/g]
];

function _screwCleanText(text) {
    const vulgar = { '¼': '1/4', '½': '1/2', '¾': '3/4', '⅛': '1/8', '⅜': '3/8', '⅝': '5/8', '⅞': '7/8' };
    return text.toLowerCase()
        .replace(/(\d)?\s*([¼½¾⅛⅜⅝⅞])/g, (match, whole, part) => `${whole ? `${whole}-` : ' '}${vulgar[part]}`)
        .replace(/⁄/g, '/')
        .replace(/[×✕✖*]/g, 'x')
        .replace(/[–—−]/g, '-')
        .replace(/["″”“]|''/g, ' in ')
        .replace(/(\d),(\d)/g, '$1.$2')
        .replace(/(\d)([a-wyz]{3,})/g, '$1 $2')
        .replace(/\b(?:inches|inch)\b/g, 'in')
        .replace(/[,;()]/g, ' ')
        .replace(/\s+/g, ' ');
}

/** Head and drive words found in the text, and the size that is left over. */
function _screwReadWords(text) {
    const found = { head: new Set(), drive: new Set(), socket: false, screw: false };
    let rest = text;
    for (const [kind, value, pattern] of _screwWords) {
        rest = rest.replace(pattern, () => {
            if (kind === 'head' || kind === 'drive') found[kind].add(value);
            if (kind === 'socket') { found.socket = true; found.drive.add(value); }
            if (kind === 'screw') found.screw = true;
            return ' ';
        });
    }
    // "set screw" and "wood screw" say screw too, and a socket set screw is a set screw.
    if (found.head.size > 1) found.head.delete('socket');
    if (found.head.has('wood') && found.head.size > 1) found.head.delete(found.head.has('countersunk') ? 'countersunk' : 'wood');
    if (!found.head.size && found.socket) found.head.add('socket');
    return { found, rest: rest.replace(/\s+/g, ' ').trim().replace(/^[- ]+|[- .]+$/g, '') };
}

const _screwLength = String.raw`(\d+[- ]\d+\/\d+|\d+\/\d+|\d*\.?\d+) ?(mm|in)?`;
const _screwMetric = new RegExp(String.raw`^m ?(\d+(?:\.\d+)?)(?: ?x ?[01]?\.\d+(?= ?x))?(?: ?x ?| ?- ?| )${_screwLength}$`);
const _screwBare = new RegExp(String.raw`^(\d+(?:\.\d+)?) ?x ?${_screwLength}$`);
const _screwInch = new RegExp(String.raw`^(?:(?:#|no\.? ?)(\d{1,2})|(\d{1,2}\/\d{1,2}))(?: ?in)?(?: ?-(\d{2}))?(?: ?x ?| ?- ?| )${_screwLength}$`);
// "8-32": a number size written without its "#".
const _screwUnified = new RegExp(String.raw`^(2-56|4-40|6-32|8-32|10-24|10-32|12-24)(?: ?x ?| ?- ?| )${_screwLength}$`);

/** Thread and length of a size on its own. `screwish`: the words said it is a screw. */
function _screwReadSize(size, screwish) {
    const metric = _screwMetric.exec(size) || (screwish && _screwBare.exec(size));
    if (metric) {
        const [, diameter, length, unit] = metric;
        if (unit === 'in' || length.includes('/')) return null;
        return { inch: false, diameter: Number(diameter), thread: `M${Number(diameter)}`, length: Number(length), lengthLabel: String(Number(length)) };
    }
    let number, fraction, pitch, length, unit;
    const unified = _screwUnified.exec(size);
    const inch = _screwInch.exec(size);
    if (unified) {
        [number, pitch] = unified[1].split('-');
        [, , length, unit] = unified;
    } else if (inch) {
        [, number, fraction, pitch, length, unit] = inch;
        if (fraction && !pitch && !screwish) return null;
    } else {
        return null;
    }
    const name = fraction || `#${Number(number)}`;
    const known = _screwInchSizes.find(([text]) => text === name);
    const inches = _screwNumber(length);
    if (!known || !Number.isFinite(inches)) return null;
    const mm = unit === 'mm';
    return {
        inch: true,
        diameter: known[1] * 25.4,
        thread: pitch ? `${name}-${pitch}` : name,
        length: mm ? inches : inches * 25.4,
        lengthLabel: mm ? `${inches}mm` : length.replace(' ', '-')
    };
}

/** What a person typed, as a screw: { head, diameter, length, thread, lengthLabel, drive? } or null.
 *  `head` is null when they did not say. */
function parseScrewText(text) {
    if (typeof text !== 'string' || text.length > 100) return null;
    const { found, rest } = _screwReadWords(_screwCleanText(text));
    if (found.head.size > 1 || found.drive.size > 1) return null;
    const [head = null] = found.head;
    const [drive] = found.drive;
    const size = _screwReadSize(rest, Boolean(head || drive || found.screw));
    if (!size) return null;
    // Halves round up despite binary fractions, so typed and picked sizes share a filename.
    const hundredths = mm => Math.round(mm * 100 + 1e-6) / 100;
    const diameter = hundredths(size.diameter);
    const length = hundredths(size.length);
    if (!_screwInRange(diameter, length)) return null;
    // Wood screws are sold as "4 × 40", not "M4".
    const thread = head === 'wood' ? size.thread.replace(/^M/, '') : size.thread;
    const spec = { head, diameter, length, thread, lengthLabel: size.lengthLabel };
    if (drive) spec.drive = drive;
    return spec;
}

function _screwSizeText(spec) {
    return `${spec.thread}×${spec.lengthLabel}`;
}

/** The drawing, name and label text for typed text, or null. */
function suggestScrew(text) {
    const spec = parseScrewText(text);
    // Without a head type, a metric screw is most likely a socket head; inch ones vary.
    if (!spec || (!spec.head && !/^M/.test(spec.thread))) return null;
    const head = spec.head || 'socket';
    const filename = screwIconFilename({ ...spec, head });
    return { filename, label: describeGeneratedIcon(filename), texts: [_screwSizeText(spec), _screwHeads[head].short] };
}

/** A generated screw follows the typed size. Keep the chosen head if the other
 *  line is a material, a personal note, or absent (including inch and wood sizes). */
function updatedScrewFilename(filename, texts) {
    const current = _screwFromFilename(filename);
    if (!current) return filename;
    const spec = parseScrewText(texts.join(' ')) || parseScrewText(`${texts[0]} screw`);
    if (!spec) return filename;
    return screwIconFilename({ ...spec, head: spec.head || current.head });
}

// ============================================
// BUILDER: CHOICES
// ============================================
const _screwStorageKey = 'infinitygrid_screw_builder';
const _screwThreads = {
    metric: ['M2', 'M2.5', 'M3', 'M4', 'M5', 'M6', 'M8', 'M10', 'M12', 'M1.6'],
    wood: ['2.5', '3', '3.5', '4', '4.5', '5', '6'],
    inch: ['#2', '#4', '#6', '#8', '#10', '1/4', '5/16', '3/8']
};
const _screwMetricLengths = [2, 3, 4, 5, 6, 8, 10, 12, 14, 16, 18, 20, 25, 30, 35, 40, 45, 50, 55, 60, 65, 70, 80, 90, 100, 110, 120];
const _screwMetricRanges = { M1: [2, 16], M2: [3, 20], M3: [4, 40], M4: [5, 50], M5: [6, 60], M6: [8, 80], M8: [10, 100], M10: [16, 100], M12: [20, 120] };
const _screwWoodLengths = [10, 12, 16, 20, 25, 30, 35, 40, 45, 50, 60, 70, 80];
const _screwInchLengths = ['1/8', '3/16', '1/4', '5/16', '3/8', '1/2', '5/8', '3/4', '7/8', '1', '1-1/4', '1-1/2', '1-3/4', '2', '2-1/2', '3'];
const _screwMaxLengths = 40;
const _screwDrives = { '': 'None', hex: 'Hex', phillips: 'Phillips', slotted: 'Slotted', square: 'Square', torx: 'Torx' };
const _screwSeconds = { head: 'Head type', material: 'Material', none: 'Nothing' };
const _screwSizes = { auto: 'Auto', '1u': '1 unit', '2u': '2 units', '3u': '3 units' };

function _screwDefaultChoices() {
    return {
        head: 'socket', system: 'metric',
        threads: { metric: 'M3', wood: '4', inch: '#8' },
        lengths: { metric: ['6', '8', '10', '12'], inch: ['1/4', '1/2', '3/4'] },
        drive: '', second: 'head', material: '', size: 'auto'
    };
}

/** Only values the builder offers, whatever was stored. */
function _screwLoadChoices() {
    const choices = _screwDefaultChoices();
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(_screwStorageKey)); } catch (error) { /* use the defaults */ }
    if (!saved || typeof saved !== 'object') return choices;
    for (const [key, options] of [['head', _screwHeads], ['drive', _screwDrives], ['second', _screwSeconds], ['size', _screwSizes]]) {
        if (typeof saved[key] === 'string' && Object.hasOwn(options, saved[key])) choices[key] = saved[key];
    }
    if (saved.system === 'inch') choices.system = 'inch';
    for (const [kind, offered] of Object.entries(_screwThreads)) {
        if (offered.includes(saved.threads?.[kind])) choices.threads[kind] = saved.threads[kind];
    }
    for (const system of ['metric', 'inch']) {
        const lengths = saved.lengths?.[system];
        if (Array.isArray(lengths)) {
            choices.lengths[system] = lengths.filter(text => typeof text === 'string' && _screwLengthMm(text, system))
                .slice(0, _screwMaxLengths);
        }
    }
    if (typeof saved.material === 'string') choices.material = saved.material.slice(0, 30);
    return choices;
}

function _screwSaveChoices(choices) {
    try { localStorage.setItem(_screwStorageKey, JSON.stringify(choices)); } catch (error) { /* only a convenience */ }
}

/** mm for a length as the builder writes it, or null when out of range. */
function _screwLengthMm(text, system) {
    const mm = Math.round(_screwNumber(text) * (system === 'inch' ? 2540 : 100)) / 100;
    return mm >= 2 && mm <= 200 ? mm : null;
}

function _screwThreadKind(choices) {
    if (choices.system === 'inch') return 'inch';
    return choices.head === 'wood' ? 'wood' : 'metric';
}

function _screwCommonLengths(choices) {
    const kind = _screwThreadKind(choices);
    if (kind === 'inch') return _screwInchLengths;
    if (kind === 'wood') return _screwWoodLengths.map(String);
    const thread = choices.threads.metric;
    const [min, max] = _screwMetricRanges[thread] || _screwMetricRanges[thread.split('.')[0]];
    return _screwMetricLengths.filter(length => length >= min && length <= max).map(String);
}

/** "6, 8, 10-20" or "1/2, 1-1/4": lengths, where a range takes the common ones inside it. */
function _screwTypedLengths(text, choices) {
    const system = choices.system;
    const common = _screwCommonLengths(choices);
    const found = [];
    const parts = text.replace(/["″]|mm/g, '').replace(/\s*-\s*/g, '-').trim().split(/\s*[,;]\s*|\s+(?!\d+\/)/);
    for (const part of parts) {
        const range = /^(\d*\.?\d+(?:\/\d+)?)-(\d*\.?\d+(?:\/\d+)?)$/.exec(part);
        // "1-1/4" is one and a quarter, not a range.
        if (range && !/^\d+-\d+\/\d+$/.test(part)) {
            const [low, high] = [_screwNumber(range[1]), _screwNumber(range[2])];
            found.push(range[1], ...common.filter(length => _screwNumber(length) > low && _screwNumber(length) < high), range[2]);
        } else if (part) {
            found.push(part);
        }
    }
    return found.filter(length => _screwLengthMm(length, system))
        .map(length => (length.includes('/') ? length : String(Number(length))));
}

/** The screws chosen so far, shortest first. */
function _screwChosenSpecs(choices, typed = '') {
    const thread = choices.threads[_screwThreadKind(choices)];
    const inch = choices.system === 'inch';
    const diameter = inch
        ? Math.round(_screwInchSizes.find(([name]) => name === thread)[1] * 2540) / 100
        : Number(thread.replace('M', ''));
    const lengths = [...choices.lengths[choices.system], ..._screwTypedLengths(typed, choices)];
    const byLength = new Map(lengths.map(label => [_screwLengthMm(label, choices.system), label]));
    return [...byLength].sort((a, b) => a[0] - b[0]).slice(0, _screwMaxLengths)
        .map(([length, lengthLabel]) => ({ head: choices.head, diameter, length, thread, lengthLabel }));
}

// ============================================
// BUILDER: LABELS
// ============================================
function _screwLabel(spec, choices, size) {
    const second = { head: _screwHeads[spec.head].short, material: choices.material.trim(), none: '' }[choices.second];
    const filename = screwIconFilename(spec);
    const drive = choices.drive && `mechanical_screw_drive_${choices.drive}.svg`;
    const newest = state.tags[0] || {};
    return normalizeTag({
        // Match the labels this person makes: same plate and colours as the newest one.
        labelShape: newest.labelShape,
        contentColor: newest.contentColor,
        backgroundColor: newest.backgroundColor,
        size,
        leftLayout: drive ? '2h' : '1',
        rightLayout: second ? '2' : '1',
        icons: [
            { filename, name: describeGeneratedIcon(filename) },
            drive ? { filename: drive, name: _screwDrives[choices.drive] } : null
        ],
        texts: [_screwSizeText(spec), second],
        createdAt: Date.now()
    });
}

/** How large the screw comes out on this label: 1 is its real size. */
function _screwScale(tag) {
    const slot = layoutLabel(tag).find(item => item.type === 'icon' && item.index === 0);
    return slot.w / getIconNaturalSize(tag.icons[0].filename).width;
}

/** The smallest label that draws every screw as large as the biggest label would. */
function _screwAutoSize(specs, choices) {
    const scales = size => specs.map(spec => _screwScale(_screwLabel(spec, choices, size)));
    const best = scales('3u');
    return ['1u', '2u'].find(size => scales(size).every((scale, i) => scale >= best[i] - 0.001)) || '3u';
}

function _screwLabels(choices, typed) {
    const specs = _screwChosenSpecs(choices, typed);
    if (!specs.length) return [];
    const size = choices.size === 'auto' ? _screwAutoSize(specs, choices) : choices.size;
    return specs.map(spec => _screwLabel(spec, choices, size));
}

/** Why a screw is not drawn at its real size, or ''. */
function _screwScaledReason(tag) {
    // A few percent short is less than anyone can see when holding a screw to it.
    if (_screwScale(tag) >= 0.97) return '';
    const natural = getIconNaturalSize(tag.icons[0].filename);
    return natural.height > getLabelSize(tag).height - 2 * LABEL_MARGIN
        ? 'Head too big to draw at real size'
        : 'Too long to draw at real size';
}

/** Everything that makes two labels look the same. */
function _screwSignature(tag) {
    return JSON.stringify([tag.size, tag.labelShape, tag.leftLayout, tag.rightLayout, tag.textAlign, tag.iconSize, tag.textSize,
        tag.icons.map(icon => icon?.filename || null), tag.texts, tag.sections || null, getPrintColors(tag)]);
}

/** Add the labels that are not there yet, with undo. */
function _screwAddLabels(labels) {
    const known = new Set(state.tags.map(_screwSignature));
    const added = labels.filter(tag => !known.has(_screwSignature(tag)));
    if (!added.length || !commitTags([...added, ...state.tags])) return false;
    const skipped = labels.length - added.length;
    offerUndo(`${plural(added.length, 'label')} added.${skipped ? ` ${skipped} you already had.` : ''}`);
    return true;
}

// ============================================
// BUILDER: DIALOG
// ============================================
function _screwChip(action, value, text, picture = '') {
    return `<button type="button" class="chip" data-action="${action}" data-value="${escapeHtml(value)}" aria-pressed="false">${picture}${escapeHtml(text)}</button>`;
}

function _screwSegmented(action, options, label) {
    const buttons = Object.entries(options).map(([value, text]) =>
        `<button type="button" data-action="${action}" data-value="${value}" aria-pressed="false">${text}</button>`).join('');
    return `<div class="segmented" role="group" aria-label="${label}">${buttons}</div>`;
}

function _screwBuilderHtml() {
    const heads = Object.entries(_screwHeads).map(([value, head]) => {
        const sample = screwIconFilename({ head: value, diameter: value === 'wood' ? 4 : 5, length: value === 'set' ? 12 : 10 });
        return `<button type="button" class="tile" data-action="head" data-value="${value}" aria-pressed="false">
            <span class="screws-head-picture"><img src="${escapeHtml(svgToDataUrl(drawGeneratedIcon(sample)))}" alt=""></span>${head.short}</button>`;
    }).join('');
    const drives = Object.entries(_screwDrives).map(([value, text]) => _screwChip('drive', value, text,
        value ? `<img class="screws-drive" src="${escapeHtml(buildIconUrl(`mechanical_screw_drive_${value}.svg`))}" alt="">` : '')).join('');
    return `
        <div class="screws">
            <div class="screws-controls">
                <div class="stack-s" role="group" aria-label="Head type">
                    <span class="field-label">Head type</span>
                    <div class="screws-heads">${heads}</div>
                </div>
                <div class="stack-s">
                    <div class="row row-between">
                        <span class="field-label">Thread</span>
                        ${_screwSegmented('system', { metric: 'Metric', inch: 'Inch' }, 'Measuring system')}
                    </div>
                    <div class="row" data-screws="threads" role="group" aria-label="Thread"></div>
                </div>
                <div class="stack-s">
                    <span class="field-label">Lengths <span class="screws-unit"></span></span>
                    <div class="row" data-screws="lengths" role="group" aria-label="Lengths"></div>
                    <input type="text" data-screws="typed" autocomplete="off" aria-label="Other lengths" maxlength="200">
                </div>
                <div class="stack-s">
                    <span class="field-label">Drive picture (optional)</span>
                    <div class="row" role="group" aria-label="Drive picture">${drives}</div>
                </div>
                <div class="stack-s">
                    <span class="field-label">Second line</span>
                    ${_screwSegmented('second', _screwSeconds, 'Second line')}
                    <input type="text" data-screws="material" autocomplete="off" aria-label="Material or finish" placeholder="Stainless, black, brass…" maxlength="30">
                </div>
                <div class="stack-s">
                    <span class="field-label">Label width</span>
                    ${_screwSegmented('size', _screwSizes, 'Label width')}
                </div>
            </div>
            <div class="screws-preview">
                <p class="meta" data-screws="note" role="status"></p>
                <ul class="screws-list" data-screws="list"></ul>
            </div>
        </div>`;
}

/** Chips for a list that changes; keeps the keyboard focus where it was. */
function _screwFillChips(container, action, values) {
    const key = values.join('|');
    if (container.dataset.values === key) return;
    container.dataset.values = key;
    const focused = container.contains(document.activeElement) ? document.activeElement.dataset.value : null;
    container.innerHTML = values.map(value => _screwChip(action, value, value)).join('');
    [...container.children].find(button => button.dataset.value === focused)?.focus();
}

function openScrewBuilder() {
    const choices = _screwLoadChoices();
    const dialog = openDialog({
        title: 'Screw labels',
        className: 'dialog-wide screws-dialog',
        body: _screwBuilderHtml(),
        footer: '<p class="meta screws-status" role="status"></p><button type="button" class="btn btn-primary" data-action="add"></button>'
    });
    const part = name => dialog.element.querySelector(`[data-screws="${name}"]`);
    const typed = part('typed');
    const material = part('material');
    const add = dialog.element.querySelector('[data-action="add"]');
    const rendered = new Map(); // keeps each preview's picture while it stays the same
    let labels = [];

    function refresh() {
        const inch = choices.system === 'inch';
        const kind = _screwThreadKind(choices);
        _screwFillChips(part('threads'), 'thread', _screwThreads[kind]);
        const selected = choices.lengths[choices.system];
        const lengths = [...new Set([..._screwCommonLengths(choices), ...selected])]
            .sort((a, b) => _screwNumber(a) - _screwNumber(b));
        _screwFillChips(part('lengths'), 'length', lengths);
        const current = { head: choices.head, system: choices.system, thread: choices.threads[kind], drive: choices.drive, second: choices.second, size: choices.size };
        for (const button of dialog.element.querySelectorAll('[data-value]')) {
            const { action, value } = button.dataset;
            button.setAttribute('aria-pressed', String(action === 'length' ? selected.includes(value) : current[action] === value));
        }
        dialog.element.querySelector('.screws-unit').textContent = inch ? 'in inches' : 'in mm';
        typed.placeholder = inch ? 'Other lengths, such as 5/8, 2-3' : 'Other lengths, such as 7, 10-20';
        material.hidden = choices.second !== 'material';
        _screwSaveChoices(choices);
        refreshPreview();
    }

    function refreshPreview() {
        labels = _screwLabels(choices, typed.value).map(tag => {
            const signature = _screwSignature(tag);
            if (!rendered.has(signature)) rendered.set(signature, tag);
            return rendered.get(signature);
        });
        const reasons = labels.map(_screwScaledReason);
        const list = part('list');
        list.innerHTML = labels.map((tag, i) =>
            `<li>${renderPreviewHtml(tag)}${reasons[i] ? `<span class="meta">${reasons[i]}</span>` : ''}</li>`).join('');
        hydratePreviews(list, labels);
        part('note').textContent = !labels.length ? 'Pick at least one length to see your labels.'
            : reasons.some(Boolean) ? 'Screws without a note are drawn at real size.'
                : 'Drawn at real size. Hold a screw against its label to check it.';

        const known = new Set(state.tags.map(_screwSignature));
        const fresh = labels.filter(tag => !known.has(_screwSignature(tag))).length;
        const skipped = labels.length - fresh;
        add.disabled = !fresh;
        add.textContent = fresh ? `Add ${plural(fresh, 'label')}` : 'Add labels';
        dialog.element.querySelector('.screws-status').textContent = !skipped ? ''
            : fresh ? `${skipped} you already have will be skipped.` : 'You already have these labels.';
    }

    /** Move what was typed into the chips. */
    function keepTyped() {
        const found = _screwTypedLengths(typed.value, choices);
        if (!found.length) return;
        choices.lengths[choices.system] = [...new Set([...choices.lengths[choices.system], ...found])].slice(0, _screwMaxLengths);
        typed.value = '';
        refresh();
    }

    const set = key => element => { choices[key] = element.dataset.value; refresh(); };
    onAction(dialog.element, {
        head: set('head'),
        drive: set('drive'),
        second: set('second'),
        size: set('size'),
        system: element => { typed.value = ''; set('system')(element); },
        thread: element => { choices.threads[_screwThreadKind(choices)] = element.dataset.value; refresh(); },
        length: element => {
            const selected = choices.lengths[choices.system];
            const { value } = element.dataset;
            choices.lengths[choices.system] = selected.includes(value)
                ? selected.filter(length => length !== value)
                : [...selected, value].slice(0, _screwMaxLengths);
            refresh();
        },
        add: () => {
            choices.lengths[choices.system] = _screwChosenSpecs(choices, typed.value).map(spec => spec.lengthLabel);
            _screwSaveChoices(choices);
            // Close first, so the undo message is not tied to the dialog.
            if (labels.length) { dialog.close(); _screwAddLabels(labels); }
        }
    });
    typed.addEventListener('input', refreshPreview);
    typed.addEventListener('change', keepTyped);
    typed.addEventListener('keydown', event => {
        if (event.key === 'Enter') { event.preventDefault(); keepTyped(); }
    });
    material.value = choices.material;
    material.addEventListener('input', () => {
        choices.material = material.value;
        _screwSaveChoices(choices);
        refreshPreview();
    });
    refresh();
    return dialog;
}
