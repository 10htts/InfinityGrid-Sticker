// ============================================
// OUTLINE TRACING
// ============================================
// Turns a rendered label into smooth closed outlines (marching squares with
// sub-pixel interpolation, then line simplification), and outlines into a few
// editable points joined by curves for the icon studio. Pure functions: no DOM.

/** Darkness (0 = white, 1 = black) of every pixel, with a one-pixel white border. */
function buildDarknessField({ width, height, data }) {
    const w = width + 2, h = height + 2;
    const field = new Float32Array(w * h);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const i = (y * width + x) * 4;
            const luma = (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255;
            field[(y + 1) * w + x + 1] = (1 - luma) * data[i + 3] / 255;
        }
    }
    return { field, w, h };
}

/** Take a round hole out of a field; everything in pixels of the picture. */
function clearDisc({ field, w, h }, cx, cy, radius) {
    // -0.5 as in traceField: samples are pixel centres, inside a border of one.
    const nearest = (value, count) => Math.max(0, Math.min(count - 1, Math.round(value)));
    for (let y = nearest(cy - radius - 1, h); y <= nearest(cy + radius + 2, h); y++) {
        for (let x = nearest(cx - radius - 1, w); x <= nearest(cx + radius + 2, w); x++) {
            const outside = Math.hypot(x - 0.5 - cx, y - 0.5 - cy) - radius + 0.5;
            field[y * w + x] = Math.min(field[y * w + x], Math.max(0, Math.min(1, outside)));
        }
    }
}

/** The largest or smallest value within `reach` samples of each one. */
function spreadField({ field, w, h }, reach, largest) {
    const sweep = (source, stride, length) => {
        const result = new Float32Array(source.length);
        for (let i = 0; i < source.length; i++) {
            const at = Math.floor(i / stride) % length;
            const end = i + Math.min(reach, length - 1 - at) * stride;
            let value = source[i];
            for (let j = i - Math.min(reach, at) * stride; j <= end; j += stride) {
                if (largest ? source[j] > value : source[j] < value) value = source[j];
            }
            result[i] = value;
        }
        return result;
    };
    return { field: sweep(sweep(field, 1, w), w, h), w, h };
}

/** The box around everything in a field, `margin` samples wider, or null if it is empty. */
function findInk({ field, w, h }, margin) {
    let left = w, right = -1, top = h, bottom = -1;
    for (let i = 0; i < field.length; i++) {
        if (field[i] < 0.001) continue; // white can end up a rounding error above 0
        const x = i % w, y = Math.floor(i / w);
        if (x < left) left = x;
        if (x > right) right = x;
        if (y < top) top = y;
        bottom = y;
    }
    if (right < 0) return null;
    const x = Math.max(0, left - margin), y = Math.max(0, top - margin);
    return { x, y, w: Math.min(w, right + margin + 1) - x, h: Math.min(h, bottom + margin + 1) - y };
}

/**
 * Take what `area` covers out of `ink`; both are changed, and together they are what `ink` was.
 * Two outlines along the same edge never match exactly. The hairlines that leaves go to the
 * area, or they would ask for a filament of their own.
 */
function splitField(ink, area, reach = 2) {
    // Only the surroundings of the area can change. Three sweeps look `reach` samples further each.
    const box = findInk(area, 3 * reach);
    if (!box) return;
    const crop = ({ field, w }) => {
        const part = new Float32Array(box.w * box.h);
        for (let y = 0; y < box.h; y++) part.set(field.subarray((box.y + y) * w + box.x, (box.y + y) * w + box.x + box.w), y * box.w);
        return { ...box, field: part };
    };
    const whole = crop(ink), covered = crop(area);
    const near = spreadField(covered, reach, true).field;
    const rest = { ...box, field: whole.field.map((value, i) => value - Math.min(value, covered.field[i])) };
    const wide = spreadField(spreadField(rest, reach, false), reach, true).field;
    for (let y = 0, i = 0; y < box.h; y++) {
        for (let x = 0, target = (box.y + y) * ink.w + box.x; x < box.w; x++, i++, target++) {
            const left = Math.max(wide[i], rest.field[i] - near[i]);
            area.field[target] = whole.field[i] - left;
            ink.field[target] = left;
        }
    }
}

/** Loops around everything at or above `level`. The outermost samples of the
 *  field are an empty border; they are not part of the picture. More than
 *  `maxPoints` points are an error. */
function traceField(field, w, h, level, maxPoints = Infinity) {
    const next = new Map();
    const points = new Map();

    // Every crossing lies on exactly one grid edge: horizontal edges get even
    // keys and vertical edges odd ones, so neighbouring cells share points.
    function crossing(x, y, vertical) {
        const key = (y * w + x) * 2 + (vertical ? 1 : 0);
        if (!points.has(key)) {
            const a = field[y * w + x];
            const b = vertical ? field[(y + 1) * w + x] : field[y * w + x + 1];
            const t = (level - a) / (b - a);
            if (points.size >= maxPoints) throw new Error('This drawing has too many details.');
            // -0.5 undoes the border and moves samples to pixel centres.
            points.set(key, vertical ? [x - 0.5, y + t - 0.5] : [x + t - 0.5, y - 0.5]);
        }
        return key;
    }

    for (let y = 0; y < h - 1; y++) {
        for (let x = 0; x < w - 1; x++) {
            const a = field[y * w + x], b = field[y * w + x + 1];
            const c = field[(y + 1) * w + x + 1], d = field[(y + 1) * w + x];
            const code = (a >= level ? 8 : 0) | (b >= level ? 4 : 0) | (c >= level ? 2 : 0) | (d >= level ? 1 : 0);
            if (code === 0 || code === 15) continue;
            const top = () => crossing(x, y, false), bottom = () => crossing(x, y + 1, false);
            const left = () => crossing(x, y, true), right = () => crossing(x + 1, y, true);
            const link = (from, to) => next.set(from, to);
            switch (code) {
                case 1: link(left(), bottom()); break;
                case 2: link(bottom(), right()); break;
                case 3: link(left(), right()); break;
                case 4: link(right(), top()); break;
                case 6: link(bottom(), top()); break;
                case 7: link(left(), top()); break;
                case 8: link(top(), left()); break;
                case 9: link(top(), bottom()); break;
                case 11: link(top(), right()); break;
                case 12: link(right(), left()); break;
                case 13: link(right(), bottom()); break;
                case 14: link(bottom(), left()); break;
                default: {
                    // Diagonal corners: the cell average decides whether they join.
                    const joined = (a + b + c + d) / 4 >= level;
                    if (code === 5) {
                        if (joined) { link(left(), top()); link(right(), bottom()); }
                        else { link(left(), bottom()); link(right(), top()); }
                    } else if (joined) { link(top(), right()); link(bottom(), left()); }
                    else { link(top(), left()); link(bottom(), right()); }
                }
            }
        }
    }

    const loops = [];
    while (next.size) {
        const start = next.keys().next().value;
        const loop = [];
        let key = start;
        do {
            loop.push(points.get(key));
            const following = next.get(key);
            next.delete(key);
            key = following;
        } while (key !== undefined && key !== start);
        if (loop.length >= 3) loops.push(loop);
    }
    return loops;
}

function signedArea(loop) {
    let sum = 0;
    for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
        sum += loop[j][0] * loop[i][1] - loop[i][0] * loop[j][1];
    }
    return sum / 2;
}

/** Douglas-Peucker for a closed loop, anchored at two far-apart points. */
function simplifyLoop(loop, tolerance) {
    if (loop.length < 4) return loop;
    let anchor = 0;
    for (let i = 1; i < loop.length; i++) {
        if (loop[i][0] < loop[anchor][0] || (loop[i][0] === loop[anchor][0] && loop[i][1] < loop[anchor][1])) anchor = i;
    }
    const ring = [...loop.slice(anchor), ...loop.slice(0, anchor)];
    ring.push(ring[0]);
    let far = 0, best = -1;
    ring.forEach(([x, y], i) => {
        const distance = (x - ring[0][0]) ** 2 + (y - ring[0][1]) ** 2;
        if (distance > best) { best = distance; far = i; }
    });
    const keep = markBends(ring, [0, far, ring.length - 1], tolerance);
    return ring.filter((_, i) => keep[i] && i < ring.length - 1);
}

/** Douglas-Peucker between the given anchors: 1 for every point worth keeping. */
function markBends(line, anchors, tolerance) {
    const keep = new Uint8Array(line.length);
    for (const anchor of anchors) keep[anchor] = 1;
    const stack = anchors.slice(1).map((anchor, i) => [anchors[i], anchor]);
    while (stack.length) {
        const [from, to] = stack.pop();
        const [ax, ay] = line[from], dx = line[to][0] - ax, dy = line[to][1] - ay;
        const length2 = dx * dx + dy * dy;
        let worst = tolerance * tolerance, index = -1;
        for (let i = from + 1; i < to; i++) {
            const px = line[i][0] - ax, py = line[i][1] - ay;
            const t = length2 ? Math.max(0, Math.min(1, (px * dx + py * dy) / length2)) : 0;
            const distance = (px - t * dx) ** 2 + (py - t * dy) ** 2;
            if (distance > worst) { worst = distance; index = i; }
        }
        if (index >= 0) { keep[index] = 1; stack.push([from, index], [index, to]); }
    }
    return keep;
}

function pointInLoop([x, y], loop) {
    let inside = false;
    for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
        const [xi, yi] = loop[i], [xj, yj] = loop[j];
        if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
}

// Points before simplification, one per pixel along the outlines. A large label full of
// small text has about 100,000; a drawing with far more only keeps the browser busy.
const MAX_TRACED_POINTS = 500000;

/** Shapes in millimetres, [{ outer, holes }], from what buildDarknessField() gives. Ink is
 *  always on the same side of the travel direction, so holes wind opposite to outlines.
 *  Specks no nozzle could print are dropped. */
function traceShapes({ field, w, h }, pxPerMM, { toleranceMM = 0.01, minAreaMM2 = 0.012 } = {}) {
    const loops = traceField(field, w, h, 0.5, MAX_TRACED_POINTS)
        .map(loop => simplifyLoop(loop, toleranceMM * pxPerMM).map(([x, y]) => [x / pxPerMM, y / pxPerMM]));
    return groupLoops(loops, minAreaMM2).map(({ outer, holes }) => ({ outer, holes }));
}

/** Every outline with the holes in it, smallest first: [{ outer, holes, size }]. */
function groupLoops(loops, minArea) {
    const measured = loops.map(points => ({ points, area: signedArea(points) }))
        .filter(({ points, area }) => points.length >= 3 && Math.abs(area) >= minArea);
    const boxes = new Map();
    const reaches = (outer, [x, y]) => {
        if (!boxes.has(outer)) {
            const box = [Infinity, Infinity, -Infinity, -Infinity];
            for (const [px, py] of outer) {
                box[0] = Math.min(box[0], px); box[1] = Math.min(box[1], py);
                box[2] = Math.max(box[2], px); box[3] = Math.max(box[3], py);
            }
            boxes.set(outer, box);
        }
        const [left, top, right, bottom] = boxes.get(outer);
        return x >= left && x <= right && y >= top && y <= bottom;
    };
    // Outlines run clockwise on screen (positive area with y down), holes the other way.
    const shapes = measured.filter(loop => loop.area > 0)
        .map(loop => ({ outer: loop.points, holes: [], size: loop.area }))
        .sort((a, b) => a.size - b.size);
    for (const hole of measured.filter(loop => loop.area < 0)) {
        shapes.find(shape => shape.size > -hole.area && reaches(shape.outer, hole.points[0]) && pointInLoop(hole.points[0], shape.outer))?.holes.push(hole.points);
    }
    return shapes;
}

function shapeToPathData({ outer, holes }) {
    const format = value => String(Number(value.toFixed(3)));
    return [outer, ...holes]
        .map(loop => `M${loop.map(([x, y]) => `${format(x)} ${format(y)}`).join('L')}Z`)
        .join('');
}

// ============================================
// CURVES
// ============================================
// The studio edits outlines as "knots". A corner between straight lines is
// [x, y]; with curves it is [x, y, inX, inY, outX, outY], where the last four
// are the two curve handles, relative to the knot.

// Outlines are turned this many degrees or more at a corner.
const CORNER_ANGLE = 28;

/**
 * The fewest knots that follow a dense line within about `tolerance`. Finds the
 * corners, keeps straight stretches straight and fits curves to the rest.
 */
function fitOutline(points, tolerance, closed = true) {
    const dense = resampleLine(points, tolerance / 2, closed);
    const count = dense.length;
    if (count < 8) return dense;
    const ellipse = closed && fitEllipse(dense, tolerance);
    if (ellipse) return ellipse;
    const at = index => dense[closed ? (index + 2 * count) % count : Math.max(0, Math.min(count - 1, index))];
    const spacing = Math.hypot(at(1)[0] - at(0)[0], at(1)[1] - at(0)[1]);
    const reach = Math.max(2, Math.min(Math.floor(count / 8), Math.round(Math.max(0.8, 4 * tolerance) / spacing)));
    const { corners, sharpest } = findCorners(at, count, reach, closed);

    // Unroll the outline so that every section between corners is a plain range.
    const start = !closed ? 0 : corners.length ? corners[0] : sharpest;
    const line = closed ? Array.from({ length: count + 1 }, (_, i) => at(start + i)) : dense;
    const last = line.length - 1;
    const breaks = [...new Set([0, ...corners.map(corner => corner - start), last])];
    const smoothStart = closed && !corners.length
        ? unitVector(at(start - reach), at(start + reach)) : null;

    const segments = [];
    for (let i = 1; i < breaks.length; i++) {
        const spans = findStraights(line, breaks[i - 1], breaks[i], tolerance);
        spans.forEach((span, s) => {
            if (span.straight) { segments.push(span); return; }
            const startTangent = (s === 0 && smoothStart) || joinTangent(line, span.from, 1, reach, spans[s - 1], span.to);
            const endTangent = (s === spans.length - 1 && smoothStart && smoothStart.map(value => -value))
                || joinTangent(line, span.to, -1, reach, spans[s + 1], span.from);
            fitCubics(line, span.from, span.to, startTangent, endTangent, tolerance, reach, segments);
        });
    }
    return knotsFromSegments(line, segments, closed, Math.max(0.5, 2 * tolerance));
}

/** Four knots at the extremes when the outline is an upright ellipse, else null. */
function fitEllipse(points, tolerance) {
    const xs = points.map(point => point[0]), ys = points.map(point => point[1]);
    const left = Math.min(...xs), right = Math.max(...xs), top = Math.min(...ys), bottom = Math.max(...ys);
    const cx = (left + right) / 2, cy = (top + bottom) / 2, a = (right - left) / 2, b = (bottom - top) / 2;
    const allowed = tolerance * 0.6 / Math.min(a, b);
    if (!points.every(([x, y]) => Math.abs(Math.hypot((x - cx) / a, (y - cy) / b) - 1) <= allowed)) return null;
    const hx = a * 0.5523, hy = b * 0.5523; // handles that make a quarter circle
    return [
        [cx, top, -hx, 0, hx, 0], [right, cy, 0, -hy, 0, hy],
        [cx, bottom, hx, 0, -hx, 0], [left, cy, 0, hy, 0, -hy]
    ];
}

/** The same line with evenly spaced points. A closed one does not repeat its start. */
function resampleLine(points, step, closed) {
    const line = closed ? [...points, points[0]] : points;
    const travelled = [0];
    for (let i = 1; i < line.length; i++) {
        travelled.push(travelled[i - 1] + Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]));
    }
    const total = travelled.at(-1);
    if (!total) return [points[0]];
    const count = Math.max(closed ? 3 : 1, Math.min(4000, Math.round(total / Math.max(step, 0.02))));
    const result = [];
    for (let i = 0, segment = 1; i < count + (closed ? 0 : 1); i++) {
        const target = total * i / count;
        while (segment < line.length - 1 && travelled[segment] < target) segment++;
        const length = travelled[segment] - travelled[segment - 1];
        const t = length ? Math.min(1, (target - travelled[segment - 1]) / length) : 0;
        const [ax, ay] = line[segment - 1], [bx, by] = line[segment];
        result.push([ax + (bx - ax) * t, ay + (by - ay) * t]);
    }
    return result;
}

function unitVector([ax, ay], [bx, by]) {
    const length = Math.hypot(bx - ax, by - ay) || 1;
    return [(bx - ax) / length, (by - ay) / length];
}

/** Unsigned angle in degrees between two directions of any length. */
function angleBetween([ax, ay], [bx, by]) {
    return Math.abs(Math.atan2(ax * by - ay * bx, ax * bx + ay * by)) * 180 / Math.PI;
}

/** Sharp turns, and the sharpest place of all as the start of a round outline. */
function findCorners(at, count, reach, closed) {
    const turnAt = (index, span) => {
        const [x, y] = at(index), before = at(index - span), after = at(index + span);
        return angleBetween([x - before[0], y - before[1]], [after[0] - x, after[1] - y]);
    };
    const turns = Array.from({ length: count }, (_, i) =>
        (!closed && (i < reach || i >= count - reach) ? 0 : turnAt(i, reach)));
    const corners = [];
    let sharpest = 0;
    for (let i = 0; i < count; i++) {
        if (turns[i] > turns[sharpest]) sharpest = i;
        if (turns[i] < CORNER_ANGLE) continue;
        let highest = true;
        for (let offset = -reach; offset <= reach && highest; offset++) {
            const other = turns[(i + offset + count) % count];
            highest = other < turns[i] || (other === turns[i] && offset >= 0);
        }
        // On a curve half the distance shows half the turn; at a corner it stays.
        if (highest && turnAt(i, Math.max(1, reach >> 1)) > 0.68 * turns[i]) corners.push(i);
    }
    return { corners, sharpest };
}

/** Split a section into straight stretches and what is between them. */
function findStraights(line, from, to, tolerance) {
    const section = line.slice(from, to + 1);
    const size = section.length - 1;
    let far = 0, best = -1;
    section.forEach(([x, y], i) => {
        const distance = (x - section[0][0]) ** 2 + (y - section[0][1]) ** 2;
        if (distance > best) { best = distance; far = i; }
    });
    const chordOnly = far === size;
    if (chordOnly && markBends(section, [0, size], tolerance / 2).every((kept, i) => !kept || i === 0 || i === size)) {
        return [{ from, to, straight: true }];
    }
    const keep = markBends(section, chordOnly ? [0, size] : [0, far, size], Math.min(tolerance, 0.25) * 0.6);
    const bends = [...keep.keys()].filter(i => keep[i]);
    const spans = [];
    for (let i = 1; i < bends.length; i++) {
        const a = bends[i - 1], b = bends[i];
        if (isStraight(section, a, b)) spans.push({ from: from + a, to: from + b, straight: true });
        else if (spans.length && !spans.at(-1).straight) spans.at(-1).to = from + b;
        else spans.push({ from: from + a, to: from + b, straight: false });
    }
    return spans;
}

/** Long enough, and its middle does not bulge the way a large arc does. */
function isStraight(line, from, to) {
    const [ax, ay] = line[from], [bx, by] = line[to];
    const length = Math.hypot(bx - ax, by - ay);
    if (length < 4 || to - from < 8) return false;
    const inset = Math.round((to - from) * 0.1), third = Math.round((to - from) / 3);
    const [sx, sy] = line[from + inset];
    const [dx, dy] = unitVector(line[from + inset], line[to - inset]);
    let bulge = 0;
    for (let i = from + third; i <= to - third; i++) bulge += (line[i][0] - sx) * dy - (line[i][1] - sy) * dx;
    return Math.abs(bulge / (to - from - 2 * third + 1)) < 0.0015 * length;
}

/** Direction in which a curve leaves `index`, walking in `direction` (1 or -1). */
function joinTangent(line, index, direction, reach, neighbour, limit) {
    const step = Math.max(1, Math.min(reach >> 1, Math.abs(limit - index) >> 1));
    const [x, y] = line[index];
    const near = line[index + direction * step], further = line[index + direction * Math.min(2 * step, Math.abs(limit - index))];
    // Extrapolated from two points, so a curve's own bend does not tilt it.
    const own = unitVector([0, 0], [4 * near[0] - 3 * x - further[0], 4 * near[1] - 3 * y - further[1]]);
    if (!neighbour?.straight) return own;
    const along = direction > 0
        ? unitVector(line[neighbour.from], line[neighbour.to]) : unitVector(line[neighbour.to], line[neighbour.from]);
    return angleBetween(along, own) < 25 ? along : own;
}

/** Schneider's curve fitting: fit one cubic, or split where it is worst. */
function fitCubics(line, from, to, startTangent, endTangent, tolerance, reach, segments) {
    const chord = Math.hypot(line[to][0] - line[from][0], line[to][1] - line[from][1]);
    if (to - from < 3) {
        const handle = chord / 3;
        segments.push({ from, to, c0: startTangent.map(v => v * handle), c1: endTangent.map(v => v * handle) });
        return;
    }
    const params = Float64Array.from({ length: to - from + 1 }, (_, i) => i / (to - from));
    let worst, cubic;
    for (let round = 0; round < 5; round++) {
        cubic = leastSquaresCubic(line, from, to, params, startTangent, endTangent, chord);
        worst = { error: 0, index: from + 1 };
        for (let i = from + 1; i < to; i++) {
            const [x, y] = cubicPoint(cubic, params[i - from]);
            const error = (x - line[i][0]) ** 2 + (y - line[i][1]) ** 2;
            if (error > worst.error) worst = { error, index: i };
        }
        if (worst.error <= tolerance * tolerance) {
            segments.push({
                from, to,
                c0: [cubic[1][0] - cubic[0][0], cubic[1][1] - cubic[0][1]],
                c1: [cubic[2][0] - cubic[3][0], cubic[2][1] - cubic[3][1]]
            });
            return;
        }
        if (worst.error > 30 * tolerance * tolerance) break;
        for (let i = from + 1; i < to; i++) params[i - from] = improveParameter(cubic, line[i], params[i - from]);
    }
    const margin = Math.max(1, Math.floor((to - from) * 0.15));
    const split = Math.max(from + margin, Math.min(to - margin, worst.index));
    const span = Math.min(reach, split - from, to - split);
    const tangent = unitVector(line[split - span], line[split + span]);
    fitCubics(line, from, split, startTangent, tangent.map(v => -v), tolerance, reach, segments);
    fitCubics(line, split, to, tangent, endTangent, tolerance, reach, segments);
}

function leastSquaresCubic(line, from, to, params, startTangent, endTangent, chord) {
    const [p0, p3] = [line[from], line[to]];
    let c00 = 0, c01 = 0, c11 = 0, x0 = 0, x1 = 0;
    for (let i = from; i <= to; i++) {
        const t = params[i - from], s = 1 - t;
        const b0 = s * s * s, b1 = 3 * t * s * s, b2 = 3 * t * t * s, b3 = t * t * t;
        const ax = startTangent[0] * b1, ay = startTangent[1] * b1, bx = endTangent[0] * b2, by = endTangent[1] * b2;
        const rx = line[i][0] - p0[0] * (b0 + b1) - p3[0] * (b2 + b3);
        const ry = line[i][1] - p0[1] * (b0 + b1) - p3[1] * (b2 + b3);
        c00 += ax * ax + ay * ay;
        c01 += ax * bx + ay * by;
        c11 += bx * bx + by * by;
        x0 += ax * rx + ay * ry;
        x1 += bx * rx + by * ry;
    }
    const determinant = c00 * c11 - c01 * c01;
    let first = determinant ? (x0 * c11 - x1 * c01) / determinant : 0;
    let second = determinant ? (c00 * x1 - c01 * x0) / determinant : 0;
    // Handles must point forwards; fall back to a plain curve when they do not.
    if (!(first > chord * 1e-3) || !(second > chord * 1e-3)) first = second = chord / 3;
    return [
        p0,
        [p0[0] + startTangent[0] * first, p0[1] + startTangent[1] * first],
        [p3[0] + endTangent[0] * second, p3[1] + endTangent[1] * second],
        p3
    ];
}

function cubicPoint([p0, p1, p2, p3], t) {
    const s = 1 - t, b0 = s * s * s, b1 = 3 * t * s * s, b2 = 3 * t * t * s, b3 = t * t * t;
    return [p0[0] * b0 + p1[0] * b1 + p2[0] * b2 + p3[0] * b3, p0[1] * b0 + p1[1] * b1 + p2[1] * b2 + p3[1] * b3];
}

/** One Newton step towards the curve parameter closest to `point`. */
function improveParameter(cubic, point, t) {
    const [p0, p1, p2, p3] = cubic, s = 1 - t;
    const [x, y] = cubicPoint(cubic, t);
    let slope = 0, bend = 0;
    [x - point[0], y - point[1]].forEach((offset, axis) => {
        const d1 = 3 * (s * s * (p1[axis] - p0[axis]) + 2 * s * t * (p2[axis] - p1[axis]) + t * t * (p3[axis] - p2[axis]));
        const d2 = 6 * (s * (p2[axis] - 2 * p1[axis] + p0[axis]) + t * (p3[axis] - 2 * p2[axis] + p1[axis]));
        slope += offset * d1;
        bend += d1 * d1 + offset * d2;
    });
    return bend ? Math.max(0, Math.min(1, t - slope / bend)) : t;
}

function knotsFromSegments(line, segments, closed, maxShift) {
    const knots = segments.map((segment, i) => {
        const previous = i ? segments[i - 1] : closed ? segments.at(-1) : null;
        const incoming = previous && !previous.straight ? previous.c1 : [0, 0];
        const outgoing = segment.straight ? [0, 0] : segment.c0;
        if (previous?.straight && segment.straight) return meetingPoint(line, previous, segment, maxShift);
        return [...line[segment.from], ...incoming, ...outgoing];
    });
    if (!closed) {
        const final = segments.at(-1);
        knots.push(final.straight ? line[final.to] : [...line[final.to], ...final.c1, 0, 0]);
    }
    return knots;
}

/** Where two straight stretches meet. Tracing rounds that corner off a little. */
function meetingPoint(line, before, after, maxShift) {
    const inner = ({ from, to }) => {
        const inset = Math.round((to - from) * 0.15);
        return [line[from + inset], line[to - inset]];
    };
    const corner = line[after.from];
    const [[ax, ay], [bx, by]] = inner(before), [[cx, cy], [dx, dy]] = inner(after);
    const cross = (bx - ax) * (dy - cy) - (by - ay) * (dx - cx);
    if (Math.abs(cross) < 1e-9) return corner;
    const t = ((cx - ax) * (dy - cy) - (cy - ay) * (dx - cx)) / cross;
    const point = [ax + (bx - ax) * t, ay + (by - ay) * t];
    return Math.hypot(point[0] - corner[0], point[1] - corner[1]) <= maxShift ? point : corner;
}

/** The two inner control points between neighbouring knots, or null for a straight line. */
function curveBetween(a, b) {
    const outX = a[4] || 0, outY = a[5] || 0, inX = b[2] || 0, inY = b[3] || 0;
    return outX || outY || inX || inY ? [[a[0] + outX, a[1] + outY], [b[0] + inX, b[1] + inY]] : null;
}

function knotsToPathData(knots, closed = true) {
    const format = value => String(Number(value.toFixed(2)) || 0);
    const pair = ([x, y]) => `${format(x)} ${format(y)}`;
    let path = `M${pair(knots[0])}`;
    for (let i = 1; i < knots.length + (closed ? 1 : 0); i++) {
        const to = knots[i % knots.length], curve = curveBetween(knots[i - 1], to);
        if (curve) path += `C${pair(curve[0])} ${pair(curve[1])} ${pair(to)}`;
        else if (i < knots.length) path += `L${pair(to)}`;
    }
    return closed ? `${path}Z` : path;
}

/** The outline as a dense line again, with `steps` points per curve. */
function sampleKnots(knots, closed = true, steps = 12) {
    const points = [];
    for (let i = 0; i < knots.length - (closed ? 0 : 1); i++) {
        const from = knots[i], to = knots[(i + 1) % knots.length], curve = curveBetween(from, to);
        points.push([from[0], from[1]]);
        if (!curve) continue;
        for (let step = 1; step < steps; step++) points.push(cubicPoint([from, ...curve, to], step / steps));
    }
    if (!closed) points.push([knots.at(-1)[0], knots.at(-1)[1]]);
    return points;
}
