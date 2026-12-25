// ============================================
// SOLIDS
// ============================================
// Turns the traced outlines of a label into closed bodies: a plate with shallow
// pockets, and one body per ink colour that fills them. The plate's top and all
// inks become ONE set of triangles, each of a single kind (bare plate, or one
// ink). Lowering and raising triangles by their kind gives bodies that are
// closed by construction, whatever the drawing looks like. Pure functions: no DOM.
//
// Everything lies on a grid of 1/1000 mm, so the side of a line a point is on is
// always calculated exactly. X runs right, y up and z out of the label, from
// the middle of the plate's underside.

const GRID = 1000; // steps per mm

const PLATE = {
    thickness: 0.8, chamfer: 0.2, cornerRadius: 0.9,
    // InfinityGrid and Pred: a body with a tab at each end that slides into the bin.
    depth: 11.5, sideMargin: 1.3, tabs: 2, tabDepth: 5.7, tabRadius: 0.2,
    // Pred's labels: the holes sit on the bumps that hold the label in the bin.
    holeRadius: 0.75, holeInset: 1.5,
    // Flat plates are this much larger than the printable face.
    plainMargin: 1
};
// Cullenect labels (https://github.com/CullenJWebb/Cullenect-Labels, MIT). The
// groove between the bottom and top layer clips onto the ribs of the socket.
// One-unit labels also get the gaps of the V1 latches, so that they fit both
// socket generations.
const CULLENECT = {
    thickness: 1.2, depth: 11, sideMargin: 1.5, cornerRadius: 0.5,
    bottom: 0.2, groove: 0.2, grooveTop: 0.8,
    v1Length: 36,
    v1Bottom: { segments: [5.395, 11.18, 11.18, 5.395], gap: 0.95 },
    v1Groove: { segments: [4.695, 10.18, 10.18, 4.695], gap: 1.95 }
};
// Pockets are slightly deeper than the ink in them, so that slicers never see
// two faces in the same place.
const INK_STYLES = {
    flush: { sink: 0.2, rise: 0, clearance: 0.02 },
    raised: { sink: 0.04, rise: 0.2, clearance: 0.01 }
};

const ARC_STEPS = 8; // straight pieces per quarter circle, within 0.005 mm of the real arc
const RIM_GUARD = 0.05; // mm between the rim of the plate and ink that would reach it
const SNAP = 30; // borders of two parts this close (0.03 mm) are the same border
const DUST = 0.005; // mm²; smaller patches are leftovers of the tracing
const MAX_WORK = 3e6; // steps; ends the odd drawing that would take for ever

const toGrid = mm => Math.round(mm * GRID);

/** Outer size of the printed plate in mm. `fit` widens or narrows it. */
function getPlateSize(labelShape, width, height, fit = 0) {
    const [alongX, alongY] = {
        cullenect: [width + CULLENECT.sideMargin, CULLENECT.depth],
        plain: [width + PLATE.plainMargin, height + PLATE.plainMargin]
    }[labelShape] || [width + PLATE.sideMargin + PLATE.tabs, PLATE.depth];
    return { width: alongX + fit, depth: alongY + fit };
}

// ============================================
// PLATES
// ============================================
// A ring is a closed outline as a list of corners, counter-clockwise:
// { x, y, r, quarter } is a quarter circle around (x, y) that starts at
// `quarter` × 90°, and { x, y, r: 0, inward: true } a sharp inner corner.
// A hoop is a ring at a height: { ring, z }.

function roundedRing(x, y, width, depth, r) {
    const right = x + width / 2 - r, left = x - width / 2 + r;
    const back = y + depth / 2 - r, front = y - depth / 2 + r;
    return [
        { x: right, y: front, r, quarter: 3 }, { x: right, y: back, r, quarter: 0 },
        { x: left, y: back, r, quarter: 1 }, { x: left, y: front, r, quarter: 2 }
    ];
}

/** A rounded body with a tab at each end. */
function tabbedRing(length, fit) {
    const body = roundedRing(0, 0, length, PLATE.depth + fit, PLATE.cornerRadius);
    const tabs = roundedRing(0, 0, length + PLATE.tabs, PLATE.tabDepth + fit, PLATE.tabRadius);
    const x = length / 2, y = (PLATE.tabDepth + fit) / 2;
    const inner = (cornerX, cornerY) => ({ x: cornerX, y: cornerY, r: 0, inward: true });
    return [
        body[0], inner(x, -y), tabs[0], tabs[1], inner(x, y), body[1],
        body[2], inner(-x, y), tabs[2], tabs[3], inner(-x, -y), body[3]
    ];
}

/** The ring moved inward by `distance` mm, or outward when negative. */
function insetRing(ring, distance) {
    return ring.map(corner => {
        const { x, y, r, quarter, inward } = corner;
        // A sharp corner moves as a whole; a round one first gets a smaller radius.
        const move = inward ? distance : Math.max(0, distance - r);
        const [right, back] = inward ? [Math.sign(x), Math.sign(y)] : [quarter % 3 ? -1 : 1, quarter < 2 ? 1 : -1];
        return { ...corner, x: x - right * move, y: y - back * move, r: inward ? 0 : Math.max(0, r - distance) };
    });
}

/** Corner points on the grid. Rings with the same corners give the same number of points. */
function getRingPoints(ring) {
    return ring.flatMap(({ x, y, r, quarter, inward }) => (inward ? [[toGrid(x), toGrid(y)]]
        : Array.from({ length: ARC_STEPS + 1 }, (_, step) => {
            const angle = (quarter + step / ARC_STEPS) * Math.PI / 2;
            return [toGrid(x + r * Math.cos(angle)), toGrid(y + r * Math.sin(angle))];
        })));
}

/**
 * The plate of a label without ink: { thickness, top, flats, walls }. `top` and
 * every flat is { outer, holes } of hoops, flats also say whether they face
 * `up`. A wall runs from its `low` hoop to its `high` one, around a `hole` or not.
 */
function buildPlate(labelShape, width, height, fit) {
    if (labelShape === 'cullenect') return buildCullenectPlate(width, fit);
    const { thickness, chamfer } = PLATE;
    const plain = labelShape === 'plain';
    const outline = plain
        ? roundedRing(0, 0, width + PLATE.plainMargin + fit, height + PLATE.plainMargin + fit, PLATE.cornerRadius)
        : tabbedRing(width + PLATE.sideMargin + fit, fit);
    const edge = insetRing(outline, chamfer);
    const hoops = [
        ...(plain ? [{ ring: outline, z: 0 }] : [{ ring: edge, z: 0 }, { ring: outline, z: chamfer }]),
        { ring: outline, z: thickness - chamfer }, { ring: edge, z: thickness }
    ];
    const holeX = (width + PLATE.sideMargin + PLATE.tabs) / 2 - PLATE.holeInset;
    const holes = (labelShape === 'pred' ? [-holeX, holeX] : []).map(x => {
        const ring = roundedRing(x, 0, 2 * PLATE.holeRadius, 2 * PLATE.holeRadius, PLATE.holeRadius);
        return { low: { ring, z: 0 }, high: { ring, z: thickness }, hole: true };
    });
    return {
        thickness,
        top: { outer: hoops.at(-1), holes: holes.map(hole => hole.high) },
        flats: [{ outer: hoops[0], holes: holes.map(hole => hole.low), up: false }],
        walls: [...hoops.slice(1).map((high, i) => ({ low: hoops[i], high })), ...holes]
    };
}

function buildCullenectPlate(width, fit) {
    const { thickness, depth, cornerRadius, bottom, groove, grooveTop } = CULLENECT;
    const length = width + CULLENECT.sideMargin;
    const latches = Math.abs(length - CULLENECT.v1Length) < 0.01;

    function segmentRings(inset, { segments, gap }) {
        let left = -(length + fit) / 2 + inset;
        return segments.map((segment, i) => {
            // The outer segments absorb the fit, so the latches stay in place.
            const wide = segment + (i === 0 ? fit / 2 : 0) + (i === segments.length - 1 ? fit / 2 : 0);
            const ring = roundedRing(left + wide / 2, 0, wide, depth + fit - 2 * inset, cornerRadius);
            left += wide + gap;
            return ring;
        });
    }
    const feet = segmentRings(0, latches ? CULLENECT.v1Bottom : { segments: [length], gap: 0 })
        .map(ring => ({ low: { ring, z: 0 }, high: { ring, z: bottom } }));
    const necks = segmentRings(groove, latches ? CULLENECT.v1Groove : { segments: [length - 2 * groove], gap: 0 })
        .map(ring => ({ low: { ring, z: bottom }, high: { ring, z: grooveTop } }));
    const [ring] = segmentRings(0, { segments: [length], gap: 0 });
    const cap = { low: { ring, z: grooveTop }, high: { ring, z: thickness } };
    return {
        thickness,
        top: { outer: cap.high, holes: [] },
        flats: [
            ...feet.map(foot => ({ outer: foot.low, holes: [], up: false })),
            ...feet.map((foot, i) => ({ outer: foot.high, holes: [necks[i].low], up: true })),
            { outer: cap.low, holes: necks.map(neck => neck.high), up: false }
        ],
        walls: [...feet, ...necks, cap]
    };
}

// ============================================
// TRIANGLES
// ============================================
// Half-edge h runs from point start[h] to the start of _next(h), with its
// triangle floor(h / 3) on the left. twin[h] is the same edge seen from the
// neighbouring triangle, or -1 at the edge of the sheet.

const _next = h => (h % 3 === 2 ? h - 2 : h + 1);
const _previous = h => (h % 3 === 0 ? h + 2 : h - 1);
const _edgeKey = (a, b) => (a < b ? a * 0x4000000 + b : b * 0x4000000 + a);

/**
 * A rectangular sheet of triangles that points and lines can be added to. Lines
 * become edges of the triangles, and lines that cross are split where they do.
 * A line carries `change`: by how much each layer's winding number is higher on
 * its left than on its right. Lines drawn over one another add up.
 */
function createSheet(reachX, reachY) {
    const xs = [-reachX, reachX, reachX, -reachX], ys = [-reachY, -reachY, reachY, reachY];
    const start = [0, 1, 2, 0, 2, 3], twin = [-1, -1, 3, 2, -1, -1];
    const leaving = [0, 1, 2, 5]; // an edge that starts at each point
    const owner = []; // the traced part a point belongs to
    const borders = new Map(); // edges that are part of a line: { from, change }
    let work = 0;
    let last = 0;

    function spend() {
        if (++work > MAX_WORK) throw new Error('This drawing has too many details.');
    }

    /** Twice the area of a triangle: positive when c is left of the line from a to b. */
    const turn = (a, b, c) => (xs[b] - xs[a]) * (ys[c] - ys[a]) - (ys[b] - ys[a]) * (xs[c] - xs[a]);

    /** Whether d is inside the circle through a, b and c. Says no when rounding
     *  leaves a doubt, so that flipping edges always comes to an end. */
    function inCircle(a, b, c, d) {
        const ax = xs[a] - xs[d], ay = ys[a] - ys[d], bx = xs[b] - xs[d], by = ys[b] - ys[d];
        const cx = xs[c] - xs[d], cy = ys[c] - ys[d];
        const p = (ax * ax + ay * ay) * (bx * cy - by * cx);
        const q = (bx * bx + by * by) * (cx * ay - cy * ax);
        const r = (cx * cx + cy * cy) * (ax * by - ay * bx);
        return p + q + r > 1e-14 * (Math.abs(p) + Math.abs(q) + Math.abs(r));
    }

    function link(h, g) {
        twin[h] = g;
        if (g >= 0) twin[g] = h;
    }

    /** Replace an edge by the other diagonal of the two triangles beside it. */
    function flip(h) {
        const g = twin[h], hNext = _next(h), gNext = _next(g);
        const u = start[h], w = start[g], x = start[_previous(h)], y = start[_previous(g)];
        const besideH = twin[gNext], besideG = twin[hNext];
        start[hNext] = y;
        start[gNext] = x;
        link(h, besideH);
        link(g, besideG);
        link(hNext, gNext);
        leaving[u] = h;
        leaving[w] = g;
        leaving[x] = gNext;
        leaving[y] = hNext;
    }

    /** Flip edges until no triangle is needlessly thin (Delaunay). Lines stay. */
    function relax(edges) {
        while (edges.length) {
            const h = edges.pop(), g = twin[h];
            if (g < 0 || borders.has(_edgeKey(start[h], start[g]))) continue;
            if (!inCircle(start[h], start[g], start[_previous(h)], start[_previous(g)])) continue;
            spend();
            flip(h);
            edges.push(h, _previous(h), g, _previous(g));
        }
    }

    /** The first edge of the triangle that (x, y) is in, found by walking towards it. */
    function locate(x, y) {
        const isOutside = h => {
            const a = start[h], b = start[_next(h)];
            return (xs[b] - xs[a]) * (y - ys[a]) - (ys[b] - ys[a]) * (x - xs[a]) < 0;
        };
        let t = last;
        for (let steps = 0; steps < start.length; steps++) {
            // Another edge first each time, so that the walk cannot go in circles.
            const way = [0, 1, 2].map(i => t + (i + steps) % 3).find(isOutside);
            if (way === undefined) return t;
            t = Math.floor(twin[way] / 3) * 3;
        }
        for (t = 0; [t, t + 1, t + 2].some(isOutside); t += 3) spend();
        return t;
    }

    /** The point at (x, y), new or existing. */
    function addPoint(x, y) {
        const t = locate(x, y);
        const edges = [t, t + 1, t + 2];
        const same = edges.find(h => xs[start[h]] === x && ys[start[h]] === y);
        if (same !== undefined) return start[same];

        const v = xs.push(x) - 1;
        ys.push(y);
        const onEdge = edges.find(h => turn(start[h], start[_next(h)], v) === 0);
        // Three triangles in place of one: a-b-v, b-c-v and c-a-v.
        const h = onEdge ?? t, hNext = _next(h), hPrevious = _previous(h);
        const a = start[h], b = start[hNext], c = start[hPrevious];
        const besideB = twin[hNext], besideC = twin[hPrevious];
        const k = start.length;
        start.push(b, c, v, c, a, v);
        start[hPrevious] = v;
        link(k, besideB);
        link(k + 3, besideC);
        link(hNext, k + 2);
        link(k + 1, k + 5);
        link(k + 4, hPrevious);
        leaving[a] = h;
        leaving[b] = k;
        leaving[c] = k + 3;
        leaving[v] = hPrevious;
        last = t;

        const changed = [h, k, k + 3];
        if (onEdge !== undefined) {
            // The point lies on a-b, so a-b-v is flat until that edge is flipped.
            const border = borders.get(_edgeKey(a, b));
            if (border) {
                const change = changeAlong(border, a);
                borders.delete(_edgeKey(a, b));
                addBorder(a, v, change);
                addBorder(v, b, change);
            }
            const g = twin[h];
            flip(h);
            changed.push(hPrevious, g, _previous(g));
        }
        relax(changed);
        return v;
    }

    const changeAlong = (border, a) => (border.from === a ? border.change : border.change.map(value => -value));

    function addBorder(a, b, change) {
        const key = _edgeKey(a, b), old = borders.get(key);
        const total = old ? changeAlong(old, a).map((value, i) => value + change[i]) : change;
        if (total.some(Boolean)) borders.set(key, { from: a, change: total });
        else borders.delete(key);
    }

    /** The edge from a to b, which must exist. */
    function findEdge(a, b) {
        let h = leaving[a];
        while (h >= 0 && start[_next(h)] !== b) h = twin[_previous(h)];
        if (h >= 0) return h;
        // A corner of the sheet has no full circle of triangles: search the other way.
        for (h = leaving[a]; start[_next(h)] !== b;) h = _next(twin[h]);
        return h;
    }

    /** Whether another part's point is so close to the line that both mean the same border. */
    function isSameBorder(v, a, b, part) {
        if (part === undefined || owner[v] === undefined || owner[v] === part || v === a || v === b) return false;
        const dx = xs[b] - xs[a], dy = ys[b] - ys[a];
        const length2 = dx * dx + dy * dy;
        const distance2 = u => (xs[v] - xs[u]) ** 2 + (ys[v] - ys[u]) ** 2;
        // Only a detour of shorter lines, which must come to an end.
        return turn(a, b, v) ** 2 <= SNAP * SNAP * length2 && distance2(a) < length2 && distance2(b) < length2;
    }

    /** What the line from a to b runs into: a point to go `via`, a line to `cut`,
     *  or else only edges that can be moved out of the way. */
    function follow(a, b, part) {
        const crossed = [];
        let h = leaving[a];
        for (; ;) {
            spend();
            const p = start[_next(h)], q = start[_previous(h)];
            if (p === b) return { crossed, via: [q, start[_previous(twin[h])]].find(v => isSameBorder(v, a, b, part)) };
            const side = turn(a, b, p);
            const ahead = (xs[p] - xs[a]) * (xs[b] - xs[a]) + (ys[p] - ys[a]) * (ys[b] - ys[a]) > 0;
            if (side === 0 && ahead) return { via: p };
            if (side < 0 && turn(a, b, q) > 0) break;
            h = twin[_previous(h)];
        }
        for (let e = _next(h); ;) {
            spend();
            const right = start[e], left = start[_next(e)];
            const via = [right, left].find(v => isSameBorder(v, a, b, part));
            if (via !== undefined) return { via };
            if (borders.has(_edgeKey(right, left))) return { cut: [right, left] };
            crossed.push([right, left]);
            const g = twin[e], v = start[_previous(g)];
            if (v === b) return { crossed };
            const side = turn(a, b, v);
            if (side === 0) return { via: v };
            e = side < 0 ? _previous(g) : _next(g);
        }
    }

    /** Flip the crossed edges away, so that a-b becomes an edge itself. Returns the new edges. */
    function clearWay(a, b, crossed) {
        const changed = [];
        const queue = [...crossed];
        for (let i = 0; i < queue.length; i++) {
            spend();
            const [p, q] = queue[i];
            const h = findEdge(p, q);
            const x = start[_previous(h)], y = start[_previous(twin[h])];
            if (turn(p, y, x) <= 0 || turn(q, x, y) <= 0) {
                queue.push([p, q]); // possible once its neighbours have been flipped
                continue;
            }
            flip(h);
            const sideX = turn(a, b, x), sideY = turn(a, b, y);
            if (sideX * sideY < 0) queue.push(sideX < 0 ? [x, y] : [y, x]);
            else changed.push([x, y]);
        }
        return changed;
    }

    /** Draw a line between two points. `part` joins it to borders of other parts beside it. */
    function drawLine(a, b, change, part) {
        const pending = [[a, b, change, part]];
        while (pending.length) {
            const [from, to, lineChange, linePart] = pending.pop();
            if (from === to) continue;
            const { crossed, via, cut } = follow(from, to, linePart);
            let middle = via;
            if (cut) {
                const [p, q] = cut;
                const sideP = turn(from, to, p), t = sideP / (sideP - turn(from, to, q));
                middle = addPoint(Math.round(xs[p] + t * (xs[q] - xs[p])), Math.round(ys[p] + t * (ys[q] - ys[p])));
                const border = borders.get(_edgeKey(p, q));
                // Rounding may have moved the crossing beside the line that is cut.
                if (border && middle !== p && middle !== q) {
                    const cutChange = changeAlong(border, p);
                    borders.delete(_edgeKey(p, q));
                    pending.push([p, middle, cutChange], [middle, q, cutChange]);
                }
            }
            if (middle !== undefined) {
                pending.push([from, middle, lineChange, linePart], [middle, to, lineChange, linePart]);
            } else {
                const changed = clearWay(from, to, crossed);
                addBorder(from, to, lineChange);
                relax(changed.map(([x, y]) => findEdge(x, y)));
            }
        }
    }

    return { xs, ys, start, twin, leaving, owner, borders, turn, changeAlong, addPoint, drawLine };
}

/** Twice the area of a loop of points, positive when it runs counter-clockwise. */
function _doubleArea(points) {
    return points.reduce((sum, [x, y], i) => {
        const [px, py] = points.at(i - 1);
        return sum + px * y - x * py;
    }, 0);
}

/**
 * Cut a flat face up into triangles. `outer` and `holes` are rings; inks is a
 * list of { loops: [{ points, hole, part }] }. Returns { sheet, kinds, rims }:
 * the kind of every triangle (-1 outside, 0 bare, 1 and up the ink) and for
 * every ring the points of the sheet it runs through.
 */
function divideFace({ outer, holes }, inks = []) {
    const rings = [outer, ...holes].map(getRingPoints);
    const every = [...rings, ...inks.flatMap(ink => ink.loops.map(loop => loop.points))].flat();
    const reach = axis => every.reduce((most, point) => Math.max(most, Math.abs(point[axis])), 0) + 10 * GRID;
    const sheet = createSheet(reach(0), reach(1));
    const lines = [];
    // Coarse before fine: outlines added point after point would make fans of
    // thin triangles that have to be flipped again and again.
    for (const stride of [512, 64, 8]) {
        for (let i = 0; i < every.length; i += stride) sheet.addPoint(...every[i]);
    }

    /** Adds the points now and the lines later, when all points are there. */
    function addLoop(points, hole, layer, part) {
        // Inside a loop, its layer's winding number is one higher, or lower for a hole.
        const sign = Math.sign(_doubleArea(points)) * (hole ? -1 : 1);
        const change = Array.from({ length: inks.length + 1 }, (_, i) => (i === layer ? sign : 0));
        const loop = points.map(([x, y]) => sheet.addPoint(x, y));
        if (sign) loop.forEach((point, i) => lines.push([loop.at(i - 1), point, change, part]));
        if (part !== undefined) {
            for (const point of loop) {
                const known = sheet.owner[point];
                sheet.owner[point] = known === undefined || known === part ? part : 'shared';
            }
        }
        return loop;
    }
    const rims = rings.map((points, i) => addLoop(points, i > 0, 0));
    inks.forEach((ink, i) => ink.loops.forEach(({ points, hole, part }) => addLoop(points, hole, i + 1, part)));
    lines.forEach(line => sheet.drawLine(...line));

    const kinds = readKinds(sheet, inks.length + 1);
    mergeDust(sheet, kinds);
    return { sheet, kinds, rims };
}

/** Count the lines between a corner of the sheet and every triangle. */
function readKinds({ start, twin, leaving, borders, changeAlong }, layers) {
    const first = Math.floor(leaving[0] / 3);
    const windings = [];
    windings[first] = new Array(layers).fill(0);
    for (const stack = [first]; stack.length;) {
        const t = stack.pop();
        for (let h = 3 * t; h < 3 * t + 3; h++) {
            const beside = Math.floor(twin[h] / 3);
            if (beside < 0 || windings[beside]) continue;
            const border = borders.get(_edgeKey(start[h], start[_next(h)]));
            const change = border && changeAlong(border, start[h]);
            windings[beside] = change ? windings[t].map((value, i) => value - change[i]) : windings[t];
            stack.push(beside);
        }
    }
    return windings.map(([plate, ...ink]) => (plate > 0 ? ink.findLastIndex(value => value > 0) + 1 : -1));
}

/** Give patches too small to print to what is around them. */
function mergeDust({ start, twin, turn }, kinds) {
    const seen = new Uint8Array(kinds.length);
    for (let first = 0; first < kinds.length; first++) {
        if (seen[first] || kinds[first] < 0) continue;
        const patch = [first];
        seen[first] = 1;
        let area = 0, around;
        for (let i = 0; i < patch.length; i++) {
            const h = 3 * patch[i];
            area += turn(start[h], start[h + 1], start[h + 2]);
            for (const beside of [h, h + 1, h + 2].map(edge => Math.floor(twin[edge] / 3))) {
                if (kinds[beside] !== kinds[first]) {
                    if (kinds[beside] >= 0) around = kinds[beside];
                } else if (!seen[beside]) {
                    seen[beside] = 1;
                    patch.push(beside);
                }
            }
        }
        if (area < 2 * DUST * GRID * GRID && around !== undefined) patch.forEach(t => { kinds[t] = around; });
    }
}

/**
 * The connected areas made of triangles of the kinds that `isInside` accepts.
 * Each is a list of closed loops of half-edges, with the area on their left.
 */
function outlineAreas({ sheet: { start, twin }, kinds }, isInside) {
    const inside = h => h >= 0 && isInside(kinds[Math.floor(h / 3)]);
    const areaOf = [], areas = [], seen = new Set();
    for (let t = 0; t < kinds.length; t++) {
        if (areaOf[t] !== undefined || !isInside(kinds[t])) continue;
        areaOf[t] = areas.push([]) - 1;
        for (const stack = [t]; stack.length;) {
            const h = 3 * stack.pop();
            for (const beside of [h, h + 1, h + 2].filter(edge => inside(twin[edge])).map(edge => Math.floor(twin[edge] / 3))) {
                if (areaOf[beside] !== undefined) continue;
                areaOf[beside] = areaOf[t];
                stack.push(beside);
            }
        }
    }
    for (let first = 0; first < start.length; first++) {
        if (seen.has(first) || !inside(first) || inside(twin[first])) continue;
        const loop = [];
        let h = first;
        do {
            loop.push(h);
            seen.add(h);
            // Around the end point, staying inside, up to the next border.
            h = _next(h);
            while (inside(twin[h])) h = _next(twin[h]);
        } while (h !== first);
        areas[areaOf[Math.floor(first / 3)]].push(loop);
    }
    return areas;
}

/**
 * One number for every corner of the triangles inside, by half-edge. Corners
 * that meet at a point share it, except where an area only touches itself: the
 * point then gets two numbers, as an edge may never belong to four faces.
 */
function numberCorners({ sheet: { start, twin }, kinds }, isInside, createNumber) {
    const inside = h => h >= 0 && isInside(kinds[Math.floor(h / 3)]);
    const numbers = [];
    for (let first = 0; first < start.length; first++) {
        if (numbers[first] !== undefined || !inside(first)) continue;
        const number = createNumber(start[first]);
        let h = first;
        do {
            numbers[h] = number;
            h = twin[_previous(h)];
        } while (inside(h) && numbers[h] === undefined);
        for (h = twin[first]; inside(h) && numbers[_next(h)] === undefined; h = twin[_next(h)]) numbers[_next(h)] = number;
    }
    return numbers;
}

// ============================================
// LABELS
// ============================================
/** The inks of a traced label, in grid steps from the middle: [{ color, loops }]. */
function readInks({ width, height, parts }, contentColor) {
    const inks = [];
    const place = points => points.map(([x, y]) => [toGrid(x - width / 2), toGrid(height / 2 - y)]);
    parts.forEach(({ color, shapes }, part) => {
        if (!shapes.length) return;
        const hex = (color || contentColor).toUpperCase();
        let ink = inks.find(entry => entry.color === hex);
        if (!ink) inks.push(ink = { color: hex, loops: [] });
        for (const { outer, holes } of shapes) {
            ink.loops.push({ points: place(outer), hole: false, part }, ...holes.map(hole => ({ points: place(hole), hole: true, part })));
        }
    });
    return inks;
}

/** Divide the plate's top. Its rim must keep its own points, as the walls below share them. */
function divideTop(top, inks) {
    const plan = divideFace({ outer: top.outer.ring, holes: top.holes.map(hoop => hoop.ring) }, inks);
    if (!isRimTouched(plan)) return plan;
    // Rare: ink that reaches the rim is cut back a little before it is drawn.
    const guarded = divideFace({
        outer: insetRing(top.outer.ring, RIM_GUARD), holes: top.holes.map(hoop => insetRing(hoop.ring, -RIM_GUARD))
    }, inks);
    const { xs, ys, start } = guarded.sheet;
    return divideFace({ outer: top.outer.ring, holes: top.holes.map(hoop => hoop.ring) }, inks.map((ink, i) => ({
        ...ink,
        loops: outlineAreas(guarded, kind => kind === i + 1).flat().map(loop => {
            const points = loop.map(h => [xs[start[h]], ys[start[h]]]);
            return { points, hole: _doubleArea(points) < 0, part: i };
        })
    })));
}

function isRimTouched({ sheet: { start, twin, leaving, borders }, kinds, rims }) {
    const touchesInk = point => {
        let h = leaving[point];
        do {
            if (kinds[Math.floor(h / 3)] > 0) return true;
            h = twin[_previous(h)];
        } while (h !== leaving[point]);
        return false;
    };
    return rims.some(rim => rim.some((point, i) =>
        (point !== rim.at(i - 1) && !borders.has(_edgeKey(point, rim.at(i - 1)))) || touchesInk(point)));
}

/**
 * Everything there is to know about a printed label: its `plate`, the `plan` of
 * the top, the `inks`, and the heights at which things start and end.
 * traced: see traceLabel(). colors: { base, content }.
 */
function buildSolid(traced, { labelShape = 'classic', style = 'flush', fit = 0, colors }) {
    const plate = buildPlate(labelShape, traced.width, traced.height, fit);
    const inks = readInks(traced, colors.content);
    const { sink, rise, clearance } = INK_STYLES[style];
    const top = plate.thickness;
    return {
        plate, inks, baseColor: colors.base.toUpperCase(),
        plan: divideTop(plate.top, inks),
        heights: { top, pocket: top - sink - clearance, inkLow: top - sink, inkHigh: top + rise }
    };
}

// ============================================
// MESHES
// ============================================
/** A growing mesh: flat lists of coordinates (grid steps) and of corner numbers. */
function createMesh(name, color) {
    const vertices = [], triangles = [];
    return {
        name, color, vertices, triangles,
        addVertex: (x, y, z) => vertices.push(x, y, toGrid(z)) / 3 - 1,
        addTriangle(a, b, c) { if (a !== b && b !== c && c !== a) triangles.push(a, b, c); }
    };
}

/** The label as closed triangle meshes: the plate, then one per ink. */
function buildMeshes(solid) {
    const named = solid.inks.map((ink, i) => ({ kind: i + 1, color: ink.color }))
        .filter(({ kind }) => solid.plan.kinds.includes(kind));
    return [
        buildPlateMesh(solid),
        ...named.map(({ kind, color }, i) => buildInkMesh(solid, kind, i ? `Content ${i + 1}` : 'Content', color))
    ];
}

function buildPlateMesh({ plate, plan, heights, baseColor }) {
    const mesh = createMesh('Base', baseColor);
    const { sheet: { xs, ys, start, twin }, kinds, rims } = plan;
    const hoopVertices = new Map();

    // The top and the pocket floors, with a wall wherever they meet.
    const topOf = numberCorners(plan, kind => kind === 0, point => mesh.addVertex(xs[point], ys[point], heights.top));
    const floors = [];
    const floorOf = h => (floors[start[h]] ??= mesh.addVertex(xs[start[h]], ys[start[h]], heights.pocket));
    for (let h = 0; h < start.length; h++) {
        const kind = kinds[Math.floor(h / 3)];
        if (h % 3 === 0 && kind === 0) mesh.addTriangle(topOf[h], topOf[h + 1], topOf[h + 2]);
        if (h % 3 === 0 && kind > 0) mesh.addTriangle(floorOf(h), floorOf(h + 1), floorOf(h + 2));
        if (kind === 0 && kinds[Math.floor(twin[h] / 3)] > 0) {
            const end = _next(h);
            mesh.addTriangle(topOf[end], topOf[h], floorOf(h));
            mesh.addTriangle(topOf[end], floorOf(h), floorOf(end));
        }
    }
    const rimOf = []; // the plate's top at each point of the rims
    topOf.forEach((vertex, h) => { rimOf[start[h]] = vertex; });
    [plate.top.outer, ...plate.top.holes].forEach((hoop, i) => hoopVertices.set(hoop, rims[i].map(point => rimOf[point])));

    // The rest of the plate: walls between hoops, and flat faces.
    function verticesOf(hoop) {
        if (!hoopVertices.has(hoop)) {
            const known = new Map();
            hoopVertices.set(hoop, getRingPoints(hoop.ring).map(([x, y]) => {
                if (!known.has(`${x} ${y}`)) known.set(`${x} ${y}`, mesh.addVertex(x, y, hoop.z));
                return known.get(`${x} ${y}`);
            }));
        }
        return hoopVertices.get(hoop);
    }
    for (const { low, high, hole } of plate.walls) {
        const below = verticesOf(low), above = verticesOf(high);
        below.forEach((_, i) => {
            const [from, to] = hole ? [i, i - 1] : [i - 1, i];
            mesh.addTriangle(below.at(from), below.at(to), above.at(to));
            mesh.addTriangle(below.at(from), above.at(to), above.at(from));
        });
    }
    for (const { outer, holes, up } of plate.flats) {
        const hoops = [outer, ...holes];
        const face = divideFace({ outer: outer.ring, holes: holes.map(hoop => hoop.ring) });
        const vertexOf = [];
        hoops.forEach((hoop, i) => verticesOf(hoop).forEach((vertex, j) => { vertexOf[face.rims[i][j]] = vertex; }));
        face.kinds.forEach((kind, t) => {
            const [a, b, c] = [0, 1, 2].map(i => vertexOf[face.sheet.start[3 * t + i]]);
            if (kind === 0) mesh.addTriangle(a, up ? b : c, up ? c : b);
        });
    }
    return mesh;
}

function buildInkMesh({ plan, heights }, kind, name, color) {
    const mesh = createMesh(name, color);
    const { sheet: { xs, ys, start, twin }, kinds } = plan;
    const lowOf = numberCorners(plan, other => other === kind, point => {
        const low = mesh.addVertex(xs[point], ys[point], heights.inkLow);
        mesh.addVertex(xs[point], ys[point], heights.inkHigh); // always the next number
        return low;
    });
    for (let h = 0; h < start.length; h++) {
        if (kinds[Math.floor(h / 3)] !== kind) continue;
        if (h % 3 === 0) {
            mesh.addTriangle(lowOf[h] + 1, lowOf[h + 1] + 1, lowOf[h + 2] + 1);
            mesh.addTriangle(lowOf[h + 2], lowOf[h + 1], lowOf[h]);
        }
        if (kinds[Math.floor(twin[h] / 3)] !== kind) {
            const from = lowOf[h], to = lowOf[_next(h)];
            mesh.addTriangle(to + 1, from + 1, from);
            mesh.addTriangle(to + 1, from, to);
        }
    }
    return mesh;
}
