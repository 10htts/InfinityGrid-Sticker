// ============================================
// STUDIO SHAPES
// ============================================
// What a drawing is made of, and everything that can be worked out without a
// screen: moving and resizing, points, snapping, undo, reading pictures and
// finding details too thin to print. No user interface.
//
// A shape: { id, kind, cut, x, y, w, h, rotation, flipX, flipY, grow, color?, group? }
// on a 100 × 100 canvas. x and y are its centre; w and h its size before
// rotation. `cut` shapes remove what is under them. `grow` thickens a shape by
// a line around it. `color` is '#rrggbb'; without it a shape prints in the
// label's own colour. Every kind adds its own fields, see STUDIO_KINDS.
// A drawing is { shapes, imports }, both only ever replaced, never modified.

const STUDIO_MM_PER_UNIT = 0.093;        // an icon prints about 9.3 mm high
const STUDIO_NOZZLES = [0.2, 0.4, 0.6, 0.8]; // mm, also the narrowest line each can print
const STUDIO_STROKE_WIDTH = 6;
const STUDIO_MAX_SHAPES = 200;
const STUDIO_MAX_POINTS = 2000;
const STUDIO_MAX_BYTES = 60 * 1024;      // browsers keep about 5 MB for the whole app
const STUDIO_MAX_TEXT = 24;
const STUDIO_MAX_PARTS = 80;             // separate parts kept from one picture
const STUDIO_MAX_SIZES = { w: 500, h: 500, radius: 250, line: 50, thickness: 50, grow: 20 };
const STUDIO_MAX_SVG_WORK = 20000;       // see measureSvgWork()

const STUDIO_KINDS = {
    rect: { label: 'Rectangle', fields: { radius: 0, line: 0 } },
    ellipse: { label: 'Circle', fields: { line: 0 } },
    // inner: how deep the notches of a star go, 0 for a plain polygon.
    polygon: { label: 'Polygon', fields: { sides: 6, inner: 0, line: 0 } },
    // loops: [[knot]], see "Curves" in contours.js, around the shape's centre.
    stroke: { label: 'Line', fields: { thickness: STUDIO_STROKE_WIDTH, round: true, closed: false } },
    text: { label: 'Text', fields: { text: 'M3' } },
    outline: { label: 'Outline', fields: {} }
};
const _STUDIO_COMMON = { cut: false, rotation: 0, flipX: false, flipY: false, grow: 0 };

let _studioIdCounter = 0;

function createStudioId(prefix = 's') {
    return `${prefix}${++_studioIdCounter}`;
}

function createStudioShape(kind, fields) {
    return { id: createStudioId(), kind, ..._STUDIO_COMMON, ...STUDIO_KINDS[kind].fields, ...fields };
}

// ============================================
// SAVING AND CHECKING
// ============================================
function countStudioPoints(shapes) {
    return shapes.reduce((sum, shape) => sum + (shape.loops || []).reduce((count, knots) => count + knots.length, 0), 0);
}

function roundStudioNumber(value) {
    return Math.round(value * 100) / 100 || 0;
}

/** The compact form that is stored: two decimals, and nothing that is a default. */
function packStudioShapes(shapes) {
    const round = roundStudioNumber;
    // Numbered in order: the same drawing must always be saved the same way,
    // or sync would see a change.
    const groups = [...new Set(shapes.map(shape => shape.group).filter(Boolean))];
    return shapes.map(({ id, kind, x, y, w, h, loops, group, ...rest }) => {
        const packed = { kind, x: round(x), y: round(y), w: round(w), h: round(h) };
        const defaults = { ..._STUDIO_COMMON, ...STUDIO_KINDS[kind].fields };
        for (const [key, value] of Object.entries(rest)) {
            const stored = typeof value === 'number' ? round(value) : value;
            if (stored !== defaults[key]) packed[key] = stored;
        }
        if (group) packed.group = `g${groups.indexOf(group) + 1}`;
        if (loops) packed.loops = loops.map(knots => knots.map(knot => knot.map(round)));
        return packed;
    });
}

/**
 * Shapes from storage, backups and other people's sets, as the studio needs
 * them. Drops what is not a proper shape and keeps no text except in `text`,
 * which is only ever painted. Packing the result and reading it again gives
 * the same, or sync would see a change where there is none.
 */
function normalizeStudioShapes(raw) {
    if (!Array.isArray(raw)) return [];
    const groups = new Map();
    const shapes = [];
    let points = 0;
    for (const item of raw.slice(0, STUDIO_MAX_SHAPES)) {
        const shape = normalizeStudioShape(item);
        if (!shape) continue;
        points += countStudioPoints([shape]);
        if (points > STUDIO_MAX_POINTS) break;
        if (typeof item.group === 'string') {
            if (!groups.has(item.group)) groups.set(item.group, createStudioId('g'));
            shape.group = groups.get(item.group);
        }
        shapes.push(shape);
    }
    return limitStudioColors(shapes);
}

function normalizeStudioShape(item) {
    if (!item || typeof item !== 'object' || !Object.hasOwn(STUDIO_KINDS, item.kind)) return null;
    const number = (key, min, max, fallback) =>
        (Number.isFinite(item[key]) ? roundStudioNumber(Math.max(min, Math.min(max, item[key]))) : fallback);
    const size = (key, min, fallback) => number(key, min, STUDIO_MAX_SIZES[key], fallback);
    const shape = createStudioShape(item.kind, {
        x: number('x', -200, 300, null), y: number('y', -200, 300, null),
        w: size('w', 0, null), h: size('h', 0, null),
        rotation: normalizeAngle(number('rotation', -3600, 3600, 0)),
        grow: size('grow', 0, 0),
        cut: item.cut === true, flipX: item.flipX === true, flipY: item.flipY === true
    });
    if ([shape.x, shape.y, shape.w, shape.h].includes(null)) return null;
    if (!shape.cut && typeof item.color === 'string' && /^#[0-9a-f]{6}$/i.test(item.color)) shape.color = item.color.toLowerCase();
    if ('line' in shape) shape.line = size('line', 0, 0);
    if (shape.kind === 'rect') shape.radius = size('radius', 0, 0);
    if (shape.kind === 'polygon') {
        shape.sides = Math.round(number('sides', 3, 12, 6));
        shape.inner = item.inner > 0 ? number('inner', 0.2, 0.95, 0) : 0;
    }
    if (shape.kind === 'text') {
        const text = item.text ?? shape.text; // the default is not stored
        if (typeof text !== 'string') return null;
        shape.text = cleanStudioText(text);
        if (!shape.text.trim()) return null;
    }
    if (shape.kind === 'stroke') {
        shape.thickness = size('thickness', 0.5, STUDIO_STROKE_WIDTH);
        shape.round = item.round !== false;
        shape.closed = item.closed === true;
    }
    if (shape.kind === 'stroke' || shape.kind === 'outline') {
        const loops = normalizeLoops(item.loops, hasClosedLoops(shape) ? 3 : 2);
        return loops.length ? settleLoops(shape, loops) : null;
    }
    return shape.w > 0 && shape.h > 0 ? shape : null;
}

/** Centre rounded loops once. Rounding moves their middle a little; following that would never end. */
function settleLoops(shape, loops) {
    const centred = withLoops(shape, loops);
    if (Math.hypot(centred.x - shape.x, centred.y - shape.y) < 0.02) return { ...centred, x: shape.x, y: shape.y, loops };
    const place = value => roundStudioNumber(Math.max(-200, Math.min(300, value)));
    return settleLoops({ ...centred, x: place(centred.x), y: place(centred.y) },
        centred.loops.map(knots => knots.map(knot => knot.map(roundStudioNumber))));
}

function normalizeLoops(raw, fewest) {
    if (!Array.isArray(raw)) return [];
    let room = STUDIO_MAX_POINTS + 1;
    return raw.slice(0, STUDIO_MAX_POINTS).map(loop => {
        const knots = (Array.isArray(loop) ? loop.slice(0, room) : [])
            .filter(knot => Array.isArray(knot) && (knot.length === 2 || knot.length === 6)
                && knot.every(value => Number.isFinite(value) && Math.abs(value) <= 500))
            .map(knot => knot.map(roundStudioNumber));
        room -= knots.length;
        return knots;
    }).filter(knots => knots.length >= fewest);
}

function cleanStudioText(text) {
    return [...text.replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu, '')].slice(0, STUDIO_MAX_TEXT).join('');
}

/** The same drawing, simplified as far as needed to be small enough to save. */
function fitStudioBudget(shapes) {
    const fits = list => list.length <= STUDIO_MAX_SHAPES && countStudioPoints(list) <= STUDIO_MAX_POINTS
        && JSON.stringify(packStudioShapes(list)).length <= STUDIO_MAX_BYTES;
    if (fits(shapes)) return { shapes, simplified: false };
    let result = shapes;
    for (const tolerance of [0.5, 0.8, 1.3, 2, 3]) {
        result = result.map(shape => (shape.loops ? simplifyShape(shape, tolerance) : shape));
        if (fits(result)) return { shapes: result, simplified: true };
    }
    // Still too much: the smallest parts are the ones nobody will miss.
    const bySize = result.filter(shape => shape.loops).sort((a, b) => a.w * a.h - b.w * b.h);
    while (!fits(result) && bySize.length) {
        const dropped = new Set(bySize.splice(0, Math.max(1, bySize.length >> 3)));
        result = result.filter(shape => !dropped.has(shape));
    }
    return { shapes: result, simplified: true };
}

// ============================================
// COLOURS
// ============================================
/** The extra colours of a drawing, in the order they first appear. */
function getStudioColors(shapes) {
    return [...new Set(shapes.map(shape => shape.color).filter(Boolean))];
}

/** The shape in another colour, or without a color in the label's own. A hole has none, so this fills it. */
function colorShape({ color: before, ...shape }, color) {
    return { ...shape, cut: false, ...(color && { color }) };
}

function cutShape({ color, ...shape }, cut) {
    return cut ? { ...shape, cut } : { ...shape, cut, ...(color && { color }) };
}

/** 0 for the same colour, 441 between black and white. */
function colorDistance(one, other) {
    const [a, b] = [one, other].map(color => parseInt(color.slice(1), 16));
    return Math.hypot((a >> 16) - (b >> 16), ((a >> 8) & 255) - ((b >> 8) & 255), (a & 255) - (b & 255));
}

function nearestColor(color, colors) {
    return colors.reduce((best, other) => (colorDistance(color, other) < colorDistance(color, best) ? other : best));
}

/** Whether one of these colours would get lost on white paper. */
function isLightOnWhite(colors) {
    return colors.some(color => colorDistance(color, '#ffffff') < 60);
}

/** With more colours than an icon can have, the later ones become the nearest of the first. */
function limitStudioColors(shapes) {
    const colors = getStudioColors(shapes), kept = colors.slice(0, MAX_ICON_COLORS);
    if (colors.length === kept.length) return shapes;
    return shapes.map(shape => (shape.color ? { ...shape, color: nearestColor(shape.color, kept) } : shape));
}

// ============================================
// PLACING
// ============================================
function normalizeAngle(degrees) {
    const angle = ((degrees % 360) + 360) % 360;
    return angle > 180 ? angle - 360 : angle;
}

function rotatePoint([x, y], degrees) {
    const angle = degrees * Math.PI / 180, cos = Math.cos(angle), sin = Math.sin(angle);
    return [x * cos - y * sin, x * sin + y * cos];
}

function shapeToCanvas(shape, [x, y]) {
    const [rx, ry] = rotatePoint([shape.flipX ? -x : x, shape.flipY ? -y : y], shape.rotation);
    return [shape.x + rx, shape.y + ry];
}

function canvasToShape(shape, [x, y]) {
    const [rx, ry] = rotatePoint([x - shape.x, y - shape.y], -shape.rotation);
    return [shape.flipX ? -rx : rx, shape.flipY ? -ry : ry];
}

function moveShape(shape, dx, dy) {
    return { ...shape, x: shape.x + dx, y: shape.y + dy };
}

function rotateShape(shape, degrees, [cx, cy]) {
    const [x, y] = rotatePoint([shape.x - cx, shape.y - cy], degrees);
    return { ...shape, x: cx + x, y: cy + y, rotation: normalizeAngle(shape.rotation + degrees) };
}

/** Mirror across the vertical line x = at ('x') or the horizontal line y = at ('y'). */
function flipShape(shape, axis, at) {
    const flipped = { ...shape, [axis]: 2 * at - shape[axis], rotation: normalizeAngle(-shape.rotation) };
    if (axis === 'x') flipped.flipX = !shape.flipX;
    else flipped.flipY = !shape.flipY;
    return flipped;
}

/** Drawings of these kinds look wrong when they are squashed by accident. */
function keepsProportions(shape) {
    return shape.kind !== 'rect' && shape.kind !== 'ellipse';
}

/** How many times larger all shapes can get before one passes a limit. */
function largestScale(shapes, keys = Object.keys(STUDIO_MAX_SIZES)) {
    return Math.min(...shapes.flatMap(shape => keys.map(key => (shape[key] > 0 ? STUDIO_MAX_SIZES[key] / shape[key] : Infinity))));
}

/** The same shape, smaller when it became larger than a shape can be. */
function limitSize(shape) {
    const scale = Math.min(1, largestScale([shape], ['w', 'h']));
    return scale < 1 ? { ...shape, w: shape.w * scale, h: shape.h * scale } : shape;
}

/**
 * Drag one of the eight handles of a single shape to `pointer`. handle is
 * [-1|0|1, -1|0|1] in the shape's own, rotated frame; the opposite side stays
 * where it is. Dragging past that side mirrors the shape.
 */
function resizeShape(shape, [hx, hy], pointer, proportional = false) {
    const [px, py] = rotatePoint([pointer[0] - shape.x, pointer[1] - shape.y], -shape.rotation);
    const fixedX = -hx * shape.w / 2, fixedY = -hy * shape.h / 2;
    let width = hx ? (px - fixedX) * hx : shape.w;
    let height = hy ? (py - fixedY) * hy : shape.h;
    if (proportional && hx && hy) {
        const wanted = (width * shape.w + height * shape.h) / (shape.w ** 2 + shape.h ** 2);
        const scale = Math.sign(wanted) * Math.min(Math.abs(wanted), largestScale([shape], ['w', 'h']));
        width = shape.w * scale;
        height = shape.h * scale;
    }
    const flipX = width < 0, flipY = height < 0;
    const w = Math.min(STUDIO_MAX_SIZES.w, Math.max(1, Math.abs(width)));
    const h = Math.min(STUDIO_MAX_SIZES.h, Math.max(1, Math.abs(height)));
    const centre = rotatePoint([
        hx ? fixedX + hx * (flipX ? -w : w) / 2 : 0,
        hy ? fixedY + hy * (flipY ? -h : h) / 2 : 0
    ], shape.rotation);
    return {
        ...stretchShape(shape, w / (shape.w || w), h / (shape.h || h)), w, h,
        x: shape.x + centre[0], y: shape.y + centre[1],
        flipX: shape.flipX !== flipX, flipY: shape.flipY !== flipY
    };
}

function stretchShape(shape, sx, sy) {
    const stretched = { ...shape, w: shape.w * sx, h: shape.h * sy };
    if (shape.loops) stretched.loops = mapLoops(shape.loops, [sx, 0, 0, sy, 0, 0]);
    return stretched;
}

/** Whether a shape can be made wider without being skewed. */
function canStretch(shape) {
    return Boolean(shape.loops) || shape.rotation % 90 === 0;
}

/** Scale about a point, as part of a larger selection. Unequal scales need canStretch(). */
function scaleShape(shape, sx, sy, [ax, ay]) {
    const moved = { ...shape, x: ax + (shape.x - ax) * sx, y: ay + (shape.y - ay) * sy };
    if (sx === sy) {
        const scaled = stretchShape(moved, sx, sy);
        for (const key of ['line', 'radius', 'thickness', 'grow']) if (scaled[key]) scaled[key] *= sx;
        return scaled;
    }
    if (shape.rotation % 180 === 0) return stretchShape(moved, sx, sy);
    if (shape.rotation % 90 === 0) return stretchShape(moved, sy, sx);
    const [a, b, c, d] = shapeMatrix({ ...shape, w: 1, h: 1 });
    return withLoops({ ...moved, rotation: 0, flipX: false, flipY: false },
        mapLoops(shape.loops, [a * sx, b * sy, c * sx, d * sy, 0, 0]));
}

// ---------- Matrices, [a, b, c, d, e, f] as in SVG ----------
function applyMatrix([a, b, c, d, e, f], [x, y]) {
    return [a * x + c * y + e, b * x + d * y + f];
}

function multiplyMatrices([a, b, c, d, e, f], [A, B, C, D, E, F]) {
    return [a * A + c * B, b * A + d * B, a * C + c * D, b * C + d * D, a * E + c * F + e, b * E + d * F + f];
}

function invertMatrix([a, b, c, d, e, f]) {
    const determinant = a * d - b * c;
    return [d / determinant, -b / determinant, -c / determinant, a / determinant,
        (c * f - d * e) / determinant, (b * e - a * f) / determinant];
}

/** From a box of size 1 around the origin to where the shape is. */
function shapeMatrix(shape) {
    const [ax, ay] = rotatePoint([shape.flipX ? -shape.w : shape.w, 0], shape.rotation);
    const [cx, cy] = rotatePoint([0, shape.flipY ? -shape.h : shape.h], shape.rotation);
    return [ax, ay, cx, cy, shape.x, shape.y];
}

function mapLoops(loops, matrix) {
    const [a, b, c, d] = matrix;
    return loops.map(knots => knots.map(([x, y, ...handles]) => {
        const knot = applyMatrix(matrix, [x, y]);
        for (let i = 0; i < handles.length; i += 2) {
            knot.push(a * handles[i] + c * handles[i + 1], b * handles[i] + d * handles[i + 1]);
        }
        return knot;
    }));
}

// ============================================
// OUTLINES AND BOUNDS
// ============================================
function hasClosedLoops(shape) {
    return shape.kind === 'outline' || shape.closed === true;
}

/** Use these loops and put the shape's centre back in the middle of them. */
function withLoops(shape, loops) {
    const box = boundsOfPoints(loops.flatMap(knots => sampleKnots(knots, hasClosedLoops(shape))));
    const cx = (box.left + box.right) / 2, cy = (box.top + box.bottom) / 2;
    const [x, y] = shapeToCanvas(shape, [cx, cy]);
    const smallest = shape.kind === 'outline' ? 0.1 : 0;
    return {
        ...shape, x, y,
        w: Math.max(smallest, box.right - box.left), h: Math.max(smallest, box.bottom - box.top),
        loops: mapLoops(loops, [1, 0, 0, 1, -cx, -cy])
    };
}

/** A shape from loops of knots in canvas coordinates. */
function shapeFromLoops(kind, loops, fields = {}) {
    return withLoops(createStudioShape(kind, { x: 0, y: 0, ...fields }), loops);
}

function boundsOfPoints(points) {
    const box = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
    for (const [x, y] of points) {
        if (x < box.left) box.left = x;
        if (x > box.right) box.right = x;
        if (y < box.top) box.top = y;
        if (y > box.bottom) box.bottom = y;
    }
    return box;
}

/** Corners of a regular polygon or star in a box of size 1, and its natural width / height. */
function polygonCorners(sides, inner) {
    const count = inner ? sides * 2 : sides;
    // A point on top, or a flat top when that makes the shape symmetrical.
    const start = -Math.PI / 2 + (inner || sides % 2 ? 0 : Math.PI / sides);
    const corners = Array.from({ length: count }, (_, i) => {
        const radius = inner && i % 2 ? inner : 1, angle = start + i * 2 * Math.PI / count;
        return [radius * Math.cos(angle), radius * Math.sin(angle)];
    });
    const { left, top, right, bottom } = boundsOfPoints(corners);
    const width = right - left, height = bottom - top;
    return {
        aspect: width / height,
        corners: corners.map(([x, y]) => [(x - left) / width - 0.5, (y - top) / height - 0.5])
    };
}

/** Another number of corners, keeping the height and how much it was stretched. */
function reshapePolygon(shape, changes) {
    const next = { ...shape, ...changes };
    const before = polygonCorners(shape.sides, shape.inner).aspect, after = polygonCorners(next.sides, next.inner).aspect;
    return limitSize({ ...next, w: shape.w * after / before });
}

const _studioBounds = new WeakMap();

/** The upright box around a shape's ink on the canvas. */
function shapeBounds(shape) {
    if (!_studioBounds.has(shape)) _studioBounds.set(shape, measureShape(shape));
    return _studioBounds.get(shape);
}

function measureShape(shape) {
    const margin = ((shape.kind === 'stroke' ? shape.thickness : 0) + shape.grow) / 2;
    let box;
    if (shape.kind === 'ellipse') {
        const [a, b, c, d] = shapeMatrix(shape);
        const x = Math.hypot(a, c) / 2, y = Math.hypot(b, d) / 2;
        box = { left: shape.x - x, right: shape.x + x, top: shape.y - y, bottom: shape.y + y };
    } else {
        const matrix = shapeMatrix(shape);
        const points = shape.loops
            ? shape.loops.flatMap(knots => sampleKnots(knots, hasClosedLoops(shape)).map(point => shapeToCanvas(shape, point)))
            : (shape.kind === 'polygon' ? polygonCorners(shape.sides, shape.inner).corners : [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]])
                .map(point => applyMatrix(matrix, point));
        box = boundsOfPoints(points);
    }
    return { left: box.left - margin, top: box.top - margin, right: box.right + margin, bottom: box.bottom + margin };
}

function joinBounds(shapes) {
    const boxes = shapes.map(shapeBounds);
    return {
        left: Math.min(...boxes.map(box => box.left)), top: Math.min(...boxes.map(box => box.top)),
        right: Math.max(...boxes.map(box => box.right)), bottom: Math.max(...boxes.map(box => box.bottom))
    };
}

/** The shape's edge around its own centre, as path data. Text has none. */
function shapeEdgePath(shape) {
    const { w, h } = shape;
    if (shape.loops) return shape.loops.map(knots => knotsToPathData(knots, hasClosedLoops(shape))).join('');
    if (shape.kind === 'ellipse') {
        return `M${-w / 2} 0A${w / 2} ${h / 2} 0 1 1 ${w / 2} 0A${w / 2} ${h / 2} 0 1 1 ${-w / 2} 0Z`;
    }
    if (shape.kind === 'polygon') {
        return `M${polygonCorners(shape.sides, shape.inner).corners.map(([x, y]) => `${x * w} ${y * h}`).join('L')}Z`;
    }
    const r = Math.min(shape.radius || 0, w / 2, h / 2);
    if (!r) return `M${-w / 2} ${-h / 2}H${w / 2}V${h / 2}H${-w / 2}Z`;
    const arc = (x, y) => `A${r} ${r} 0 0 1 ${x} ${y}`;
    return `M${r - w / 2} ${-h / 2}H${w / 2 - r}${arc(w / 2, r - h / 2)}V${h / 2 - r}${arc(w / 2 - r, h / 2)}`
        + `H${r - w / 2}${arc(-w / 2, h / 2 - r)}V${r - h / 2}${arc(r - w / 2, -h / 2)}Z`;
}

// ============================================
// POINTS
// ============================================
// A point of a shape is named by its key, "loop:index".
function readPointKey(key) {
    return key.split(':').map(Number);
}

function getPoint(shape, key) {
    const [loop, index] = readPointKey(key);
    return shape.loops[loop]?.[index] || null;
}

function mapPoints(shape, keys, change) {
    return withLoops(shape, shape.loops.map((knots, loop) =>
        knots.map((knot, index) => (keys.has(`${loop}:${index}`) ? change(knot, knots, index) : knot))));
}

/** Move points by a distance on the canvas. */
function movePoints(shape, keys, dx, dy) {
    const [x, y] = canvasToShape({ ...shape, x: 0, y: 0 }, [dx, dy]);
    return mapPoints(shape, keys, ([kx, ky, ...handles]) => [kx + x, ky + y, ...handles]);
}

/** Drag one curve handle ('in' or 'out') to a place on the canvas. */
function movePointHandle(shape, key, side, canvasPoint) {
    const [x, y] = canvasToShape(shape, canvasPoint);
    return mapPoints(shape, new Set([key]), knot => {
        const handle = [x - knot[0], y - knot[1]];
        const other = side === 'in' ? knot.slice(4) : knot.slice(2, 4);
        // On a smooth point both handles stay on one line.
        if (isSmoothPoint(knot)) {
            const scale = -Math.hypot(...other) / (Math.hypot(...handle) || 1);
            other[0] = handle[0] * scale;
            other[1] = handle[1] * scale;
        }
        return side === 'in' ? [knot[0], knot[1], ...handle, ...other] : [knot[0], knot[1], ...other, ...handle];
    });
}

function isSmoothPoint([, , inX = 0, inY = 0, outX = 0, outY = 0]) {
    return Boolean((inX || inY) && (outX || outY)) && angleBetween([-inX, -inY], [outX, outY]) < 8;
}

function setPointsSmooth(shape, keys, smooth) {
    const closed = hasClosedLoops(shape);
    return mapPoints(shape, keys, (knot, knots, index) => {
        const [x, y] = knot;
        const before = knots[index - 1] || (closed && knots.at(-1)), after = knots[index + 1] || (closed && knots[0]);
        if (!smooth || !before || !after) return [x, y];
        const back = [x - before[0], y - before[1]], forth = [after[0] - x, after[1] - y];
        const backLength = Math.hypot(...back) || 1, forthLength = Math.hypot(...forth) || 1;
        // Direction of the circle through the three points.
        const [tx, ty] = unitVector([0, 0], [0, 1].map(axis => back[axis] / backLength ** 2 + forth[axis] / forthLength ** 2));
        return [x, y, -tx * backLength / 3, -ty * backLength / 3, tx * forthLength / 3, ty * forthLength / 3];
    });
}

/** The place on the shape's outline closest to a point given around its centre. */
function nearestOnOutline(shape, [x, y]) {
    const closed = hasClosedLoops(shape), steps = 20;
    let best = { distance: Infinity };
    shape.loops.forEach((knots, loop) => {
        for (let segment = 0; segment < knots.length - (closed ? 0 : 1); segment++) {
            const from = knots[segment], to = knots[(segment + 1) % knots.length];
            const curve = curveBetween(from, to), pieces = curve ? steps : 1;
            let start = from;
            for (let piece = 1; piece <= pieces; piece++) {
                const end = piece === pieces ? to : cubicPoint([from, ...curve, to], piece / pieces);
                const dx = end[0] - start[0], dy = end[1] - start[1], length2 = dx * dx + dy * dy;
                const t = length2 ? Math.max(0, Math.min(1, ((x - start[0]) * dx + (y - start[1]) * dy) / length2)) : 0;
                const point = [start[0] + t * dx, start[1] + t * dy];
                const distance = Math.hypot(point[0] - x, point[1] - y);
                if (distance < best.distance) best = { distance, loop, segment, t: (piece - 1 + t) / pieces, point };
                start = end;
            }
        }
    });
    return best;
}

/** Add a point on the outline without changing how it looks. */
function insertPoint(shape, { loop, segment, t }) {
    const loops = shape.loops.map(knots => [...knots]);
    const knots = loops[loop], next = (segment + 1) % knots.length;
    const from = knots[segment], to = knots[next], curve = curveBetween(from, to);
    const mix = (a, b) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    const minus = (a, b) => [a[0] - b[0], a[1] - b[1]];
    let knot = mix(from, to);
    if (curve) {
        const a = mix(from, curve[0]), b = mix(curve[0], curve[1]), c = mix(curve[1], to);
        const ab = mix(a, b), bc = mix(b, c);
        knot = mix(ab, bc);
        knots[segment] = [from[0], from[1], from[2] || 0, from[3] || 0, ...minus(a, from)];
        knots[next] = [to[0], to[1], ...minus(c, to), to[4] || 0, to[5] || 0];
        knot.push(...minus(ab, knot), ...minus(bc, knot));
    }
    knots.splice(segment + 1, 0, knot);
    return { shape: withLoops(shape, loops), key: `${loop}:${segment + 1}` };
}

/** Without these points; null when nothing is left of the shape. */
function removePoints(shape, keys) {
    const fewest = hasClosedLoops(shape) ? 3 : 2;
    const loops = shape.loops
        .map((knots, loop) => knots.filter((_, index) => !keys.has(`${loop}:${index}`)))
        .filter(knots => knots.length >= fewest);
    return loops.length ? withLoops(shape, loops) : null;
}

/** Knots for a line drawn by hand: without the shaking, and closed when it ends where it began. */
function fitPenStroke(points) {
    const drawn = resampleLine(points, 0.5, false);
    if (drawn.length < 4) return null;
    const closed = drawn.length > 50 && Math.hypot(drawn[0][0] - drawn.at(-1)[0], drawn[0][1] - drawn.at(-1)[1]) < 6;
    let line = closed ? resampleLine(drawn, 0.5, true) : drawn;
    for (let pass = 0; pass < 6; pass++) {
        const last = line.length - 1;
        line = line.map((point, i) => {
            const before = line[i - 1] || (closed && line[last]), after = line[i + 1] || (closed && line[0]);
            return before && after ? [0, 1].map(axis => (before[axis] + 2 * point[axis] + after[axis]) / 4) : point;
        });
    }
    return { closed, knots: fitOutline(line, 0.6, closed) };
}

/** Fewer points, with the outline at most about `tolerance` off. */
function simplifyShape(shape, tolerance) {
    const closed = hasClosedLoops(shape);
    return withLoops(shape, shape.loops.map(knots => {
        const fitted = fitOutline(sampleKnots(knots, closed, 24), tolerance, closed);
        return fitted.length < knots.length && fitted.length >= (closed ? 3 : 2) ? fitted : knots;
    }));
}

// ============================================
// CHANGING A DRAWING
// ============================================
/**
 * Replace shapes. `imports` remembers how each picture was placed, so it can be
 * traced again: moving a whole picture ('place') moves that along, changing how
 * all of it looks ('style') does not matter, and anything else makes it edited.
 * So does painting over the colours it came with.
 */
function replaceShapes(drawing, changed, reason) {
    const imports = { ...drawing.imports };
    for (const [group, picture] of Object.entries(imports)) {
        const parts = drawing.shapes.filter(shape => shape.group === group);
        const touched = parts.filter(shape => changed.has(shape.id));
        if (!touched.length) continue;
        const isPainted = picture.colored && touched.some(shape => changed.get(shape.id).color !== shape.color);
        if (reason === 'edit' || isPainted || touched.length < parts.length) imports[group] = { ...picture, edited: true };
        else if (reason === 'place') {
            const [before] = touched, after = changed.get(before.id);
            const step = multiplyMatrices(shapeMatrix(after), invertMatrix(shapeMatrix(before)));
            imports[group] = { ...picture, matrix: multiplyMatrices(step, picture.matrix) };
        }
    }
    return { shapes: drawing.shapes.map(shape => changed.get(shape.id) || shape), imports };
}

function removeShapes(drawing, ids) {
    const shapes = drawing.shapes.filter(shape => !ids.has(shape.id));
    const imports = Object.fromEntries(Object.entries(drawing.imports)
        .filter(([group]) => shapes.some(shape => shape.group === group))
        .map(([group, picture]) => [group, drawing.shapes.some(shape => shape.group === group && ids.has(shape.id))
            ? { ...picture, edited: true } : picture]));
    return { shapes, imports };
}

/** Copies with their own ids and groups, each changed by change(shape). */
function copyShapes(shapes, change) {
    const groups = new Map();
    return shapes.map(shape => {
        const copy = { ...change(shape), id: createStudioId() };
        if (shape.group) {
            if (!groups.has(shape.group)) groups.set(shape.group, createStudioId('g'));
            copy.group = groups.get(shape.group);
        }
        return copy;
    });
}

/** Move the shapes one step to the front (1) or back (-1), past a whole group at once. */
function restackShapes(shapes, ids, step) {
    const list = step > 0 ? shapes : [...shapes].reverse();
    const selected = list.filter(shape => ids.has(shape.id));
    const lastSelected = list.findLastIndex(shape => ids.has(shape.id));
    const next = list.slice(lastSelected + 1)[0];
    const rest = list.filter(shape => !ids.has(shape.id));
    const past = next
        ? rest.findLastIndex(shape => shape === next || (next.group && shape.group === next.group)) + 1
        : rest.length;
    const result = [...rest.slice(0, past), ...selected, ...rest.slice(past)];
    return step > 0 ? result : result.reverse();
}

function createStudioHistory(first, limit = 200) {
    let past = [], present = first, future = [], mergeKey = null, mergeUntil = 0;
    return {
        get present() { return present; },
        get canUndo() { return past.length > 0; },
        get canRedo() { return future.length > 0; },
        /** Changes with the same key in quick succession become one step. */
        commit(next, key = null, now = Date.now()) {
            if (next === present) return;
            if (!key || key !== mergeKey || now > mergeUntil) past = [...past.slice(1 - limit), present];
            present = next;
            future = [];
            mergeKey = key;
            mergeUntil = now + 1000;
        },
        undo() {
            if (!past.length) return;
            future.push(present);
            present = past.pop();
            mergeKey = null;
        },
        redo() {
            if (!future.length) return;
            past.push(present);
            present = future.pop();
            mergeKey = null;
        }
    };
}

// ============================================
// SNAPPING
// ============================================
const STUDIO_GRID = 5;

/** Lines worth lining up with: the canvas and the edges and middles of shapes. */
function collectSnapLines(shapes) {
    const lines = { x: [50, 0, 100], y: [50, 0, 100] };
    for (const box of shapes.map(shapeBounds)) {
        lines.x.push(box.left, (box.left + box.right) / 2, box.right);
        lines.y.push(box.top, (box.top + box.bottom) / 2, box.bottom);
    }
    return lines;
}

/**
 * The smallest shift within `reach` that puts one of `values` on one of
 * `lines`, or else on the grid. `line` is the line to show, null for the grid.
 */
function snapToLines(values, lines, reach) {
    let best = { shift: 0, line: null }, distance = reach;
    for (const value of values) {
        for (const line of lines) {
            if (Math.abs(line - value) >= distance) continue;
            distance = Math.abs(line - value);
            best = { shift: line - value, line };
        }
    }
    if (best.line !== null) return best;
    distance = reach * 0.6;
    for (const value of values) {
        const shift = Math.round(value / STUDIO_GRID) * STUDIO_GRID - value;
        if (Math.abs(shift) >= distance) continue;
        distance = Math.abs(shift);
        best = { shift, line: null };
    }
    return best;
}

// ============================================
// WHAT A NOZZLE CAN PRINT
// ============================================
/** How far every sample is from the nearest of these closed lines, or `far` where that is further. */
function distancesTo(loops, w, h, far) {
    const nearest = new Float32Array(w * h).fill(far * far); // squared
    const clamp = (value, last) => Math.max(0, Math.min(last, value));
    for (const loop of loops) {
        let [ax, ay] = loop.at(-1);
        for (const [bx, by] of loop) {
            const dx = bx - ax, dy = by - ay, length2 = dx * dx + dy * dy;
            // A sample lies half a pixel before its number, see traceField().
            const last = clamp(Math.floor(Math.max(ay, by) + far + 0.5), h - 1);
            for (let y = clamp(Math.ceil(Math.min(ay, by) - far + 0.5), h - 1); y <= last; y++) {
                const py = y - 0.5 - ay;
                // The part of the line that this row can be close to.
                const from = dy ? clamp((py - Math.sign(dy) * far) / dy, 1) : 0, to = dy ? clamp((py + Math.sign(dy) * far) / dy, 1) : 1;
                const left = ax + Math.min(from * dx, to * dx) - far, right = ax + Math.max(from * dx, to * dx) + far;
                const end = clamp(Math.floor(right + 0.5), w - 1);
                for (let x = clamp(Math.ceil(left + 0.5), w - 1), i = y * w + x; x <= end; x++, i++) {
                    const px = x - 0.5 - ax;
                    const t = length2 ? clamp((px * dx + py * dy) / length2, 1) : 0;
                    const distance = (px - t * dx) ** 2 + (py - t * dy) ** 2;
                    if (distance < nearest[i]) nearest[i] = distance;
                }
            }
            [ax, ay] = [bx, by];
        }
    }
    return nearest.map(Math.sqrt);
}

/**
 * What a round nozzle makes of some ink, as loops in pixels of the picture. `path` is the way of
 * the nozzle along the edges, half a line inside them; ink narrower than `width` has none. `printed`
 * is the outline of what comes out: a disc moved along the path, so no outer corner is sharper than
 * the nozzle. `inner` is where this first line ends. `ink` is a field as traceField() takes it.
 */
function traceNozzle({ field, w, h }, width) {
    const trace = (values, level) => traceField(values, w, h, level).map(loop => simplifyLoop(loop, 0.1));
    const toEdge = distancesTo(trace(field, 0.5), w, h, width + 2);
    const depths = toEdge.map((distance, i) => (field[i] >= 0.5 ? distance : 0));
    // Slicers squeeze a line in where it is a tenth too narrow, and samples miss the exact middle.
    const radius = width / 2 - Math.max(0.6, width / 20);
    const path = trace(depths, radius);
    const toPath = distancesTo(path, w, h, radius + 2);
    const printed = trace(toPath.map((distance, i) => (depths[i] >= radius ? radius : radius - distance) + 1), 1);
    return { path, printed, inner: trace(depths, width) };
}

/** Squared distance of every sample to the nearest one where source is 1 (exact, linear time). */
function squaredDistances(source, w, h) {
    const FAR = 1e12;
    const result = new Float64Array(w * h);
    for (let i = 0; i < result.length; i++) result[i] = source[i] ? 0 : FAR;
    const longest = Math.max(w, h);
    const values = new Float64Array(longest), hull = new Int32Array(longest), edges = new Float64Array(longest + 1);
    // Lower envelope of parabolas along one line (Felzenszwalb and Huttenlocher).
    const sweep = (offset, stride, length) => {
        for (let i = 0; i < length; i++) values[i] = result[offset + i * stride];
        let k = 0;
        hull[0] = 0; edges[0] = -Infinity; edges[1] = Infinity;
        for (let q = 1; q < length; q++) {
            let edge;
            do {
                const p = hull[k];
                edge = (values[q] + q * q - values[p] - p * p) / (2 * (q - p));
            } while (edge <= edges[k] && --k >= 0);
            k++;
            hull[k] = q; edges[k] = edge; edges[k + 1] = Infinity;
        }
        k = 0;
        for (let i = 0; i < length; i++) {
            while (edges[k + 1] < i) k++;
            result[offset + i * stride] = (i - hull[k]) ** 2 + values[hull[k]];
        }
    };
    for (let x = 0; x < w; x++) sweep(x, w, h);
    for (let y = 0; y < h; y++) sweep(y * w, 1, w);
    return result;
}

/**
 * Ink and gaps narrower than `minWidth` samples. `ink` is 1 where it prints and
 * needs an empty border of at least `minWidth`. Returns `marks` (1 thin ink,
 * 2 narrow gap) and `spots`: [{ gap, width, x, y }], one per place.
 */
function findThinDetails(ink, w, h, minWidth, { gaps = true } = {}) {
    const marks = new Uint8Array(w * h), spots = [];
    const radius = minWidth / 2;
    for (const gap of gaps ? [false, true] : [false]) {
        const inside = gap ? ink.map(value => 1 - value) : ink;
        const depth = squaredDistances(inside.map(value => 1 - value), w, h);
        // Everything a disc of the smallest width can reach is wide enough.
        const reached = squaredDistances(depth.map(value => (value > radius * radius ? 1 : 0)), w, h);
        const isThin = index => inside[index] && reached[index] > (radius + 0.5) ** 2;
        const seen = new Uint8Array(w * h);
        for (let start = 0; start < seen.length; start++) {
            if (seen[start] || !isThin(start)) continue;
            const spot = { gap, width: 0, x: 0, y: 0 }, pixels = [start];
            let furthest = 0, attached = false;
            seen[start] = 1;
            for (let next = 0; next < pixels.length; next++) {
                const index = pixels[next], x = index % w;
                furthest = Math.max(furthest, reached[index]);
                const width = 2 * Math.sqrt(depth[index]) - 1;
                if (width > spot.width) Object.assign(spot, { width, x, y: (index - x) / w });
                for (const neighbour of [index - 1, index + 1, index - w, index + w]) {
                    if (!inside[neighbour] || seen[neighbour]) continue;
                    if (!isThin(neighbour)) { attached = true; continue; }
                    seen[neighbour] = 1;
                    pixels.push(neighbour);
                }
            }
            // The tip of a corner is always narrow; that is not worth a warning.
            if (attached ? Math.sqrt(furthest) < 3.4 * radius : pixels.length < 4) continue;
            for (const index of pixels) marks[index] = gap ? 2 : 1;
            spots.push(spot);
        }
    }
    return { marks, spots };
}

/** Check gaps in the whole drawing, then each filament by itself. The ink
 *  buffer starts as the whole silhouette and ends as the label-colour part. */
function hasThinFilaments(ink, colors, size, width) {
    const thin = (field, gaps) => findThinDetails(field, size, size, width, { gaps }).spots.length > 0;
    if (thin(ink, true)) return true;
    for (const color of colors) {
        if (thin(color, false)) return true;
        for (let i = 0; i < ink.length; i++) if (color[i]) ink[i] = 0;
    }
    return colors.length > 0 && thin(ink, false);
}

// ============================================
// PICTURES
// ============================================
/**
 * Prepare a picture for tracing. Works out what the background is (transparent,
 * or the colour along the edges, even when the light falls off to one side) and
 * whether the drawing is dark on light or the other way round. `smooth` is how
 * often to even out noise. Returns a small copy with only what tracing needs.
 */
function readPicture({ width, height, data }, smooth = 0) {
    const count = width * height;
    const luma = new Float32Array(count), alpha = new Float32Array(count);
    let clear = 0, dark = 0;
    for (let i = 0; i < count; i++) alpha[i] = data[i * 4 + 3] / 255;
    // A drawing that is see-through all over counts as a solid one.
    const solid = brightestLevel(alpha.filter(value => value > 0.05), 1) || 1;
    for (let i = 0; i < count; i++) {
        alpha[i] = Math.min(1, alpha[i] / solid);
        luma[i] = (0.2126 * data[i * 4] + 0.7152 * data[i * 4 + 1] + 0.0722 * data[i * 4 + 2]) / 255;
        if (alpha[i] < 0.5) clear++;
        else if (luma[i] < 0.45) dark++;
    }
    const picture = { width, height, smooth, darkness: new Float32Array(count), alpha: null, invert: false };
    if (clear > count * 0.01) {
        for (let i = 0; i < count; i++) picture.darkness[i] = 1 - luma[i];
        picture.alpha = alpha;
        // A white icon on nothing: the drawing itself is the light part.
        picture.invert = dark < (count - clear) * 0.05;
        return picture;
    }
    for (let i = 0; i < count; i++) luma[i] = 1 - (1 - luma[i]) * alpha[i];
    const background = fitBackground(luma, width, height);
    let darker = 0, lighter = 0;
    for (let y = 0, i = 0; y < height; y++) {
        for (let x = 0; x < width; x++, i++) {
            luma[i] -= background(x, y);
            if (luma[i] < -0.06) darker -= luma[i];
            else if (luma[i] > 0.06) lighter += luma[i];
        }
    }
    picture.invert = lighter > darker;
    // Stretch the contrast, so a pencil drawing works like black ink.
    const sign = picture.invert ? 1 : -1;
    const strongest = Math.max(0.12, brightestLevel(luma, sign));
    for (let i = 0; i < count; i++) {
        const contrast = Math.max(0, Math.min(1, sign * luma[i] / strongest));
        picture.darkness[i] = picture.invert ? 1 - contrast : contrast;
    }
    return picture;
}

/** Brightness of the paper at (x, y): a flat slope through the picture's edges. */
function fitBackground(luma, width, height) {
    const samples = [];
    const add = (x, y) => samples.push([x / width - 0.5, y / height - 0.5, luma[y * width + x]]);
    for (let x = 0; x < width; x++) { add(x, 0); add(x, height - 1); }
    for (let y = 1; y < height - 1; y++) { add(0, y); add(width - 1, y); }
    const median = samples.map(sample => sample[2]).sort((a, b) => a - b)[samples.length >> 1];
    // Drawing that runs off the edge must not tilt the result.
    const paper = samples.filter(sample => Math.abs(sample[2] - median) < 0.2);
    const mean = [0, 1, 2].map(axis => paper.reduce((sum, sample) => sum + sample[axis], 0) / paper.length);
    let xx = 0, xy = 0, yy = 0, xv = 0, yv = 0;
    for (const sample of paper) {
        const x = sample[0] - mean[0], y = sample[1] - mean[1], v = sample[2] - mean[2];
        xx += x * x; xy += x * y; yy += y * y; xv += x * v; yv += y * v;
    }
    const determinant = xx * yy - xy * xy;
    const slopeX = determinant > 1e-9 ? (xv * yy - yv * xy) / determinant : 0;
    const slopeY = determinant > 1e-9 ? (yv * xx - xv * xy) / determinant : 0;
    return (x, y) => mean[2] + slopeX * (x / width - 0.5 - mean[0]) + slopeY * (y / height - 0.5 - mean[1]);
}

/** The value only two in a thousand samples exceed, so one bright speck does not count. */
function brightestLevel(values, sign) {
    const counts = new Uint32Array(256);
    for (const value of values) counts[Math.max(0, Math.min(255, Math.round(sign * value * 255)))]++;
    let left = values.length * 0.002, level = 255;
    while (level > 0 && (left -= counts[level]) > 0) level--;
    return level / 255;
}

/** How much each sample counts as drawing, 0 to 1, with an empty border around it. */
function getInkField(picture, invert) {
    picture.fields ||= {};
    if (picture.fields[invert]) return picture.fields[invert];
    const { width, height, darkness, alpha } = picture;
    const w = width + 2, h = height + 2;
    let field = new Float32Array(w * h);
    for (let y = 0, i = 0; y < height; y++) {
        for (let x = 0; x < width; x++, i++) {
            field[(y + 1) * w + x + 1] = (invert ? 1 - darkness[i] : darkness[i]) * (alpha ? alpha[i] : 1);
        }
    }
    for (let pass = 0; pass < picture.smooth; pass++) field = smoothField(field, w, h);
    return (picture.fields[invert] = field);
}

function smoothField(field, w, h) {
    const across = new Float32Array(field.length), result = new Float32Array(field.length);
    // The border stays empty, so every outline closes inside the picture.
    for (let y = 1; y < h - 1; y++) {
        for (let x = 1, i = y * w + 1; x < w - 1; x++, i++) across[i] = (field[i - 1] + 2 * field[i] + field[i + 1]) / 4;
    }
    for (let y = 1; y < h - 1; y++) {
        for (let x = 1, i = y * w + 1; x < w - 1; x++, i++) result[i] = (across[i - w] + 2 * across[i] + across[i + w]) / 4;
    }
    return result;
}

/** The level halfway between the drawing and its background. */
function suggestThreshold(picture, invert = picture.invert) {
    const counts = new Uint32Array(256);
    for (const value of getInkField(picture, invert)) counts[Math.round(value * 255)]++;
    let level = 127;
    for (let round = 0; round < 30; round++) {
        let below = 0, belowSum = 0, above = 0, aboveSum = 0;
        counts.forEach((count, value) => {
            if (value <= level) { below += count; belowSum += count * value; } else { above += count; aboveSum += count * value; }
        });
        const next = Math.round((belowSum / (below || 1) + (above ? aboveSum / above : 255)) / 2);
        if (next === level) break;
        level = next;
    }
    return Math.max(0.05, Math.min(0.95, level / 255));
}

/** Where to put a picture: the drawing in it large and centred, or all of it as it is. */
function placePicture(picture, groups, whole) {
    const box = whole || !groups.length
        ? { left: 0, top: 0, right: picture.width, bottom: picture.height }
        : boundsOfPoints(groups.flatMap(group => group.outer));
    const scale = (whole ? 100 : 90) / Math.max(box.right - box.left, box.bottom - box.top);
    return [scale, 0, 0, scale, 50 - scale * (box.left + box.right) / 2, 50 - scale * (box.top + box.bottom) / 2];
}

/**
 * Trace a prepared picture. settings: { invert, threshold (0-1), speck and
 * detail (canvas units), matrix (picture to canvas; null to place it), whole }.
 * `others` are the shapes it has to fit in with. Returns { parts: [loops of
 * knots, on the canvas], matrix, simplified, isFull }, where isFull means that
 * there is something to see but no room for it.
 */
function tracePicture(picture, settings, others = []) {
    const maxPoints = STUDIO_MAX_POINTS - countStudioPoints(others);
    const maxParts = Math.max(0, Math.min(STUDIO_MAX_PARTS, STUDIO_MAX_SHAPES - others.length));
    const field = getInkField(picture, settings.invert);
    const loops = traceField(field, picture.width + 2, picture.height + 2, settings.threshold);
    const group = scale => groupLoops(loops, Math.max(2, (settings.speck / scale) ** 2 * Math.PI / 4))
        .sort((a, b) => b.size - a.size);
    let groups = group(100 / Math.max(picture.width, picture.height));
    const matrix = settings.matrix || placePicture(picture, groups, settings.whole);
    const scale = Math.sqrt(Math.abs(matrix[0] * matrix[3] - matrix[1] * matrix[2]));
    groups = group(scale);

    const outlines = groups.slice(0, maxParts).map(({ outer, holes }) =>
        [outer, ...holes].map(loop => loop.map(point => applyMatrix(matrix, point))));
    let detail = settings.detail, parts, points;
    for (let round = 0; ; round++) {
        parts = outlines.map(part => part.map(loop => fitOutline(loop, detail)).filter(knots => knots.length >= 3));
        points = parts.flat().reduce((sum, knots) => sum + knots.length, 0);
        if (points <= maxPoints || round === 6) break;
        detail *= 1.6;
    }
    const simplified = detail !== settings.detail || groups.length > maxParts;
    while (parts.length && points > maxPoints) points -= parts.pop().reduce((sum, knots) => sum + knots.length, 0);
    parts = parts.filter(part => part.length);
    return { parts, matrix, simplified, isFull: groups.length > 0 && !parts.length };
}

// ---------- Pictures in several colours ----------
/**
 * The flat colours of a drawing, the most common first, without its background:
 * { colors: [#rrggbb, or null for what is nearly black], owner }. `owner` says
 * for every sample, in a border of one, which colour it has, counted from 1.
 * Colours less than `same` apart are one, less than `black` from black is black.
 */
function readPictureColors({ width, height, data }, { same, black }) {
    const w = width + 2, count = width * height;
    const read = i => (data[i * 4] << 16) | (data[i * 4 + 1] << 8) | data[i * 4 + 2];
    const isInk = i => data[i * 4 + 3] > 127;
    const hex = value => `#${value.toString(16).padStart(6, '0')}`;
    const add = (uses, value) => uses.set(value, (uses.get(value) || 0) + 1);

    // Where colours meet there are mixtures of them, which are no colours of the drawing.
    const flat = new Uint8Array(count), uses = new Map(), usesAtEdge = new Map();
    let clear = 0;
    for (let y = 0, i = 0; y < height; y++) {
        for (let x = 0; x < width; x++, i++) {
            if (!isInk(i)) { clear++; continue; }
            const isEdge = !x || !y || x === width - 1 || y === height - 1;
            if (isEdge) add(usesAtEdge, read(i));
            else if (![i - 1, i + 1, i - width, i + width].every(j => isInk(j) && read(j) === read(i))) continue;
            flat[i] = 1;
            add(uses, read(i));
        }
    }

    const mostUsed = (map, least) => [...map].filter(([, times]) => times > least).sort((a, b) => b[1] - a[1]).map(([value]) => hex(value));
    const [paper] = clear < count * 0.01 ? mostUsed(usesAtEdge, 0) : [];
    const isBlack = color => color !== paper && colorDistance(color, '#000000') < black;
    const found = paper ? [paper] : [], room = { true: 1, false: MAX_ICON_COLORS };
    for (const color of mostUsed(uses, count * 0.0005)) {
        if (found.some(other => colorDistance(color, other) < same) || !room[isBlack(color)]) continue;
        room[isBlack(color)]--;
        found.push(color);
    }

    const colors = found.filter(color => color !== paper), owner = new Uint8Array(w * (height + 2));
    const known = new Map();
    const closest = value => {
        if (!known.has(value)) known.set(value, nearestColor(hex(value), found));
        return known.get(value);
    };
    // A mixture belongs to one of the colours next to it.
    const closestAround = (x, y, value) => {
        const around = new Set();
        for (let j = Math.max(0, y - 2); j <= Math.min(height - 1, y + 2); j++) {
            for (let i = Math.max(0, x - 2); i <= Math.min(width - 1, x + 2); i++) {
                if (flat[j * width + i]) around.add(closest(read(j * width + i)));
            }
        }
        return around.size ? nearestColor(hex(value), [...around]) : closest(value);
    };
    for (let y = 0, i = 0; found.length && y < height; y++) {
        for (let x = 0; x < width; x++, i++) {
            if (isInk(i)) owner[(y + 1) * w + x + 1] = colors.indexOf(flat[i] ? closest(read(i)) : closestAround(x, y, read(i))) + 1;
        }
    }
    return { colors: colors.map(color => (isBlack(color) ? null : color)), owner };
}

/** A picture to trace for every colour. Each reaches a little under those that
 *  come after it, or hairlines would show where they meet. */
function getPictureLayers(picture) {
    const { width, height, colors: { colors, owner } } = picture, w = width + 2, h = height + 2;
    picture.layers ||= colors.map((color, index) => {
        const distances = squaredDistances(owner.map(value => (value === index + 1 ? 1 : 0)), w, h);
        const field = Float32Array.from(owner, (value, i) => (value > index && distances[i] < 36 ? 1 : 0));
        return { color, picture: { width, height, fields: { false: smoothField(field, w, h) } } };
    });
    return picture.layers;
}

/** The same picture with everything that has a colour as ink. */
function getColoredInk({ width, height, colors: { owner } }) {
    return { width, height, fields: { false: smoothField(Float32Array.from(owner, value => (value ? 1 : 0)), width + 2, height + 2) } };
}

// ---------- SVG files ----------
/** The markup with the namespaces that copied SVGs often lack. */
function repairSvg(text) {
    return text.replace(/<svg(?=[\s/>])[^>]*/, tag => {
        const missing = (name, url) => (new RegExp(`\\s${name}\\s*=`).test(tag) ? '' : ` ${name}="${url}"`);
        return `<svg${missing('xmlns', 'http://www.w3.org/2000/svg')}${missing('xmlns:xlink', 'http://www.w3.org/1999/xlink')}${tag.slice(4)}`;
    });
}

/** A style attribute without the size; fill, stroke and the like belong to the drawing. */
function dropStyleSize(style) {
    return style.split(';').filter(rule => !/^\s*(min-|max-)?(width|height)\s*:/i.test(rule)).join(';');
}

/**
 * Roughly how much there is to draw in an SVG: its elements, and what they
 * refer to counted again for every use. A few lines of <use> within <use> stand
 * for millions of shapes, and a browser cannot be stopped once it draws them.
 * Infinity above the limit, for something that contains itself, and for an SVG
 * within the SVG, which cannot be counted.
 */
function measureSvgWork(root) {
    const elements = [root, ...root.querySelectorAll('*')], rules = readSvgStyles(elements);
    if (elements.length * rules.length > 2e6) return Infinity;
    const byId = new Map();
    for (const element of elements) {
        const id = element.getAttribute('id');
        if (id && !byId.has(id)) byId.set(id, element);
    }
    const known = new Map();
    const measure = (element, depth) => {
        if (known.has(element)) return known.get(element);
        known.set(element, Infinity); // stays when it is reached again from within itself
        if (depth > 500) return Infinity;
        const { own, references } = readSvgElement(element, rules);
        const parts = [...element.children].map(target => ({ target, times: 1 }));
        for (const { id, times } of references) {
            const target = byId.get(id) || byId.get(decodeSvgId(id));
            if (target) parts.push({ target, times });
        }
        let work = own;
        for (const { target, times } of parts) {
            work += times * measure(target, depth + 1);
            if (work > STUDIO_MAX_SVG_WORK) return Infinity;
        }
        known.set(element, work);
        return work;
    };
    return measure(root, 0);
}

/** The style rules that refer to something in the file: [{ selector, body }]. */
function readSvgStyles(elements) {
    return elements.filter(element => element.localName === 'style')
        .flatMap(element => element.textContent.split('}'))
        .filter(rule => /url\(/i.test(rule))
        .map(rule => {
            const parts = rule.split('{');
            return { selector: (parts.at(-2) || '').trim(), body: parts.at(-1) };
        });
}

function decodeSvgId(id) {
    try { return decodeURIComponent(id); } catch (error) { return id; }
}

/** The work of one element without its children, and the ids it draws with how often. */
function readSvgElement(element, rules) {
    const outline = element.getAttribute('d') || element.getAttribute('points') || (element.localName === 'text' ? element.textContent : '');
    const references = [];
    let holdsSvg = false;
    const look = text => {
        holdsSvg ||= /data:image\/svg/i.test(text.replace(/\s/g, ''));
        // A marker is drawn at every point of a line.
        const times = text.includes('marker') ? 1 + outline.length / 4 : 1;
        for (const [, id] of text.matchAll(/url\(\s*["']?#([^"')]+)/gi)) references.push({ id, times });
    };
    for (const { name, localName, value } of element.attributes) {
        if (name !== 'd') look(`${name}:${value}`);
        if (localName === 'href' && ['use', 'pattern', 'textPath', 'feImage'].includes(element.localName)) references.push({ id: value.trim().slice(1), times: 1 });
    }
    for (const { selector, body } of rules) {
        try { if (element.matches(selector)) look(body); } catch (error) { /* not a selector, so it styles nothing */ }
    }
    // Filters work on every pixel, long outlines on every point. What only holds others is quick.
    const base = element.localName.startsWith('fe') ? 50 : ['g', 'use', 'symbol', 'defs'].includes(element.localName) ? 0.1 : 1;
    return { own: holdsSvg ? Infinity : base + outline.length / 250, references };
}
