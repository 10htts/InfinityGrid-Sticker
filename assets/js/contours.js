// ============================================
// OUTLINE TRACING
// ============================================
// Turns a rendered label into smooth closed outlines (marching squares with
// sub-pixel interpolation, then line simplification). Pure functions: no DOM.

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

/** Closed loops along the 50% darkness level, in pixel units. Ink is always on
 *  the same side of the travel direction, so holes wind opposite to outlines. */
function traceLoops(imageData) {
    const { field, w, h } = buildDarknessField(imageData);
    const level = 0.5;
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
    const keep = new Uint8Array(ring.length);
    keep[0] = keep[far] = keep[ring.length - 1] = 1;
    const stack = [[0, far], [far, ring.length - 1]];
    while (stack.length) {
        const [from, to] = stack.pop();
        const [ax, ay] = ring[from], dx = ring[to][0] - ax, dy = ring[to][1] - ay;
        const length2 = dx * dx + dy * dy;
        let worst = tolerance * tolerance, index = -1;
        for (let i = from + 1; i < to; i++) {
            const px = ring[i][0] - ax, py = ring[i][1] - ay;
            const t = length2 ? Math.max(0, Math.min(1, (px * dx + py * dy) / length2)) : 0;
            const distance = (px - t * dx) ** 2 + (py - t * dy) ** 2;
            if (distance > worst) { worst = distance; index = i; }
        }
        if (index >= 0) { keep[index] = 1; stack.push([from, index], [index, to]); }
    }
    return ring.filter((_, i) => keep[i] && i < ring.length - 1);
}

function pointInLoop([x, y], loop) {
    let inside = false;
    for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
        const [xi, yi] = loop[i], [xj, yj] = loop[j];
        if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
}

/** Shapes in millimetres: [{ outer, holes }]. Specks no nozzle could print are dropped. */
function traceShapes(imageData, pxPerMM, { toleranceMM = 0.01, minAreaMM2 = 0.012 } = {}) {
    const loops = traceLoops(imageData)
        .map(loop => simplifyLoop(loop, toleranceMM * pxPerMM).map(([x, y]) => [x / pxPerMM, y / pxPerMM]))
        .map(points => ({ points, area: signedArea(points) }))
        .filter(({ points, area }) => points.length >= 3 && Math.abs(area) >= minAreaMM2);
    // Outlines run clockwise on screen (positive area with y down), holes the other way.
    const shapes = loops.filter(loop => loop.area > 0)
        .map(loop => ({ outer: loop.points, holes: [], size: loop.area }))
        .sort((a, b) => a.size - b.size);
    for (const hole of loops.filter(loop => loop.area < 0)) {
        shapes.find(shape => shape.size > -hole.area && pointInLoop(hole.points[0], shape.outer))?.holes.push(hole.points);
    }
    return shapes.map(({ outer, holes }) => ({ outer, holes }));
}

function shapeToPathData({ outer, holes }) {
    const format = value => String(Number(value.toFixed(3)));
    return [outer, ...holes]
        .map(loop => `M${loop.map(([x, y]) => `${format(x)} ${format(y)}`).join('L')}Z`)
        .join('');
}
