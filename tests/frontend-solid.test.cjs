const assert = require('node:assert/strict');
const test = require('node:test');
const { loadApp } = require('./frontend-harness.cjs');

const { context, evaluate } = loadApp();
const SHAPES = ['classic', 'pred', 'plain', 'cullenect'];
const STYLES = { flush: [0.2, 0.22], raised: [0.24, 0.05] }; // height of the ink, depth of the pocket
const COLORS = { base: '#000000', content: '#ffffff' };
const WIDTH = 34.5, HEIGHT = 10.5;

const square = (x, y, size, depth = size) => [[x, y], [x + size, y], [x + size, y + depth], [x, y + depth]];
const circle = (x, y, r, count) => Array.from({ length: count }, (_, i) => {
    const angle = 2 * Math.PI * i / count;
    return [x + r * Math.cos(angle), y + r * Math.sin(angle)];
});
const hole = loop => [...loop].reverse();
const shape = (outer, ...holes) => ({ outer, holes });
const areaOf = loop => Math.abs(context.signedArea(loop));

function solidOf(parts, options = {}, width = WIDTH, height = HEIGHT) {
    return context.buildSolid({ width, height, parts }, { colors: COLORS, ...options });
}

/** Fails unless every edge joins exactly two triangles that run the same way round. Returns the volume in mm³. */
function measure({ vertices, triangles, name }) {
    const edges = new Set();
    const at = i => [vertices[3 * i], vertices[3 * i + 1], vertices[3 * i + 2]];
    let volume = 0;
    assert.ok(triangles.length, `${name} is not empty`);
    for (let i = 0; i < triangles.length; i += 3) {
        const [a, b, c] = [triangles[i], triangles[i + 1], triangles[i + 2]];
        for (const [from, to] of [[a, b], [b, c], [c, a]]) {
            const key = from * 1e7 + to;
            assert.ok(from !== to && !edges.has(key), `${name}: an edge is used twice in one direction`);
            edges.add(key);
        }
        const [[ax, ay, az], [bx, by, bz], [cx, cy, cz]] = [at(a), at(b), at(c)];
        volume += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
    }
    for (const key of edges) assert.ok(edges.has(key % 1e7 * 1e7 + Math.floor(key / 1e7)), `${name}: an edge is open`);
    return volume / 6 / 1e9;
}

/** Checks all bodies of a drawing and returns the area of every ink in mm². */
function check(parts, options = {}, width, height) {
    const solid = solidOf(parts, options, width, height);
    const plain = solidOf([], options, width, height);
    const [base, ...inks] = context.buildMeshes(solid).map(measure);
    const [bare] = context.buildMeshes(plain).map(measure);
    const [inkHeight, pocket] = STYLES[options.style || 'flush'];
    const areas = inks.map(volume => volume / inkHeight);
    assert.ok(areas.every(area => area > 0), 'every ink has a volume');
    const sum = areas.reduce((total, area) => total + area, 0);
    assert.ok(Math.abs(bare - base - sum * pocket) < 1e-6 * bare, 'the pockets are exactly as large as the inks');
    return areas;
}

const close = (actual, expected, tolerance = 1e-3) =>
    assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not about ${expected}`);

test('every plate shape, surface and fit gives closed bodies of the right size', () => {
    const letters = [shape(square(3, 2, 6), hole(square(4, 3, 4))), shape(square(5, 4, 2)), shape(square(1, 3, 1, 4))];
    for (const labelShape of SHAPES) {
        for (const style of Object.keys(STYLES)) {
            for (const fit of [-0.2, -0.1, 0, 0.1, 0.2]) {
                for (const width of [12, 34.5, 76.5, 200]) {
                    const options = { labelShape, style, fit };
                    const [area] = check([{ color: null, shapes: letters }], options, width);
                    close(area, 36 - 16 + 4 + 4, 1e-6);
                    const [plate, ink] = context.buildMeshes(solidOf([{ color: null, shapes: letters }], options, width));
                    const size = axis => {
                        const values = plate.vertices.filter((_, i) => i % 3 === axis);
                        return (Math.max(...values) - Math.min(...values)) / 1000;
                    };
                    const expected = context.getPlateSize(labelShape, width, HEIGHT, fit);
                    close(size(0), expected.width);
                    close(size(1), expected.depth);
                    const thickness = labelShape === 'cullenect' ? 1.2 : 0.8;
                    close(size(2), thickness);
                    const heights = ink.vertices.filter((_, i) => i % 3 === 2);
                    assert.equal(Math.max(...heights), (style === 'flush' ? thickness : thickness + 0.2) * 1000);
                    assert.equal(Math.min(...heights), Math.round((thickness - (style === 'flush' ? 0.2 : 0.04)) * 1000));
                }
            }
        }
    }
});

test('plates have the volume of the old CAD models', () => {
    // Measured with build123d: true arcs, so a little more than our straight pieces.
    const old = {
        classic: [92.36, 334.04, 717.08], pred: [89.5326, 331.2126, 714.2526],
        plain: [81.463, 324.203, 708.923], cullenect: [120.3185, 419.7674, 1008.0785]
    };
    for (const [labelShape, volumes] of Object.entries(old)) {
        [8, 34.5, 76.5].forEach((width, i) => {
            const [volume] = context.buildMeshes(solidOf([], { labelShape }, width)).map(measure);
            assert.ok(Math.abs(volume - volumes[i]) < 0.025, `${labelShape} ${width}: ${volume} instead of ${volumes[i]}`);
        });
    }
});

test('ink lands where the drawing puts it', () => {
    const [, ink] = context.buildMeshes(solidOf([{ color: null, shapes: [shape(square(3, 2, 5))] }]));
    const range = axis => {
        const values = ink.vertices.filter((_, i) => i % 3 === axis);
        return [Math.min(...values) / 1000, Math.max(...values) / 1000];
    };
    // 3 to 8 mm from the left edge and 2 to 7 mm from the top.
    assert.deepEqual([range(0), range(1)], [[-14.25, -9.25], [-1.75, 3.25]]);
});

test('the direction of the loops does not matter', () => {
    const outer = square(3, 2, 6), inner = square(4, 3, 2);
    for (const loops of [shape(outer, inner), shape(hole(outer), inner), shape(outer, hole(inner)), shape(hole(outer), hole(inner))]) {
        close(check([{ color: null, shapes: [loops] }])[0], 32, 1e-6);
    }
});

test('ink that touches itself, or other ink, at a single point stays closed', () => {
    const diamond = (x, y) => [[x, y - 1], [x + 1, y], [x, y + 1], [x - 1, y]];
    const cases = {
        'two shapes corner to corner': [[shape(square(3, 2, 2)), shape(square(5, 4, 2))], 8],
        'a corner on the middle of an edge': [[shape(square(3, 2, 2)), shape(diamond(6, 3))], 6],
        'a hole that touches the outline': [[shape(square(3, 2, 4), diamond(4, 4))], 14],
        'two holes that touch': [[shape(square(3, 2, 6), diamond(5, 5), diamond(7, 5))], 32],
        'one outline through a point twice': [[shape([[3, 2], [5, 4], [7, 2], [7, 6], [5, 4], [3, 6]])], 8],
        'a full edge in common': [[shape(square(3, 2, 2)), shape(square(5, 2, 2))], 8]
    };
    for (const [name, [shapes, area]] of Object.entries(cases)) {
        for (const style of Object.keys(STYLES)) {
            const [measured] = check([{ color: null, shapes }], { style });
            assert.ok(Math.abs(measured - area) < 1e-6, `${name}: ${measured}`);
        }
    }
});

test('crossing outlines count once, and simplified loops may cross their holes', () => {
    close(check([{ color: null, shapes: [shape(square(3, 2, 4)), shape(square(5, 4, 4))] }])[0], 28, 1e-6);
    // The hole sticks out of the outline: only the part inside is cut out.
    close(check([{ color: null, shapes: [shape(square(3, 2, 4), square(6, 3, 2))] }])[0], 14, 1e-6);
    // A figure of eight: the half that runs backwards is not ink.
    close(check([{ color: null, shapes: [shape([[3, 2], [7, 6], [7, 2], [3, 5.9]])] }])[0], 4, 0.3);
});

test('thin slivers and tiny details stay closed', () => {
    const needle = shape([[2, 5], [30, 5.004], [30, 5.006]]);
    const comb = shape([[2, 8], ...Array.from({ length: 400 }, (_, i) => [2 + i * 0.07, i % 2 ? 7.99 : 6]), [30, 8]]);
    const dots = Array.from({ length: 60 }, (_, i) => shape(circle(2 + i * 0.5, 2, 0.1, 12)));
    const areas = check([{ color: null, shapes: [needle, comb, ...dots] }]);
    assert.equal(areas.length, 1);
});

test('ink beyond the face is cut back from the rim and the latch holes', () => {
    for (const labelShape of SHAPES) {
        for (const fit of [-0.2, 0]) {
            const covering = [shape(square(-5, -5, 50, 20))];
            const [area] = check([{ color: null, shapes: covering }], { labelShape, fit });
            const size = context.getPlateSize(labelShape, WIDTH, HEIGHT, fit);
            assert.ok(area < size.width * size.depth && area > WIDTH * HEIGHT * 0.95, `${labelShape}: ${area}`);
        }
    }
    const overHole = [shape(square(0, 3, 6)), shape(square(30, 4, 4.5, 2))];
    const [cut] = check([{ color: null, shapes: overHole }], { labelShape: 'pred' });
    assert.ok(cut < 45 && cut > 42.5, `${cut}`);
});

test('three colours that share borders fill the drawing without gaps or overlaps', () => {
    const wave = Array.from({ length: 200 }, (_, i) => [2 + i * 0.1, 5 + Math.sin(i / 9)]);
    const noise = (loop, seed) => loop.map(([x, y], i) => [x + 0.008 * Math.sin(i * 12.9 + seed), y + 0.008 * Math.cos(i * 78.2 + seed)]);
    // The same wave, traced twice with other points and small errors.
    const above = shape([[2, 2], [21.9, 2], ...hole(noise(wave, 1))]);
    const below = shape([...noise(wave, 2).filter((_, i) => i % 3 || !i), [21.9, 9], [2, 9]]);
    const disc = shape(circle(12, 7.5, 1, 40)), gap = hole(noise(circle(12, 7.5, 1, 57), 3));
    const parts = [
        { color: null, shapes: [above] },
        { color: '#ff0000', shapes: [shape(below.outer, gap)] },
        { color: '#00ff00', shapes: [disc] }
    ];
    const solid = solidOf(parts);
    assert.deepEqual(JSON.parse(JSON.stringify(solid.inks.map(ink => ink.color))), ['#FFFFFF', '#FF0000', '#00FF00']);
    const areas = check(parts);
    assert.equal(areas.length, 3);
    close(areas.reduce((sum, area) => sum + area, 0), 19.9 * 7, 0.15);
    close(areas[2], areaOf(circle(12, 7.5, 1, 40)), 0.05);

    // Where two inks meet there is no hair of bare plate between them.
    const { sheet: { start, xs, ys }, kinds } = solid.plan;
    kinds.forEach((kind, t) => {
        const middle = values => (values[start[3 * t]] + values[start[3 * t + 1]] + values[start[3 * t + 2]]) / 3000;
        const [x, y] = [middle(xs) + WIDTH / 2, HEIGHT / 2 - middle(ys)];
        if (kind === 0) assert.ok(x < 2.1 || x > 21.8 || y < 2.1 || y > 8.9, `bare plate at ${x}, ${y}`);
    });
});

test('parts in the same colour become one body, whatever the letter case', () => {
    const parts = [{ color: null, shapes: [shape(square(3, 2, 2))] }, { color: '#FFFFFF', shapes: [shape(square(5, 2, 2))] },
        { color: '#ffffff', shapes: [shape(square(9, 2, 2))] }];
    const meshes = context.buildMeshes(solidOf(parts));
    assert.deepEqual(JSON.parse(JSON.stringify(meshes.map(mesh => [mesh.name, mesh.color]))), [['Base', '#000000'], ['Content', '#FFFFFF']]);
    close(measure(meshes[1]) / 0.2, 12, 1e-6);
    // Everything is coloured: the label's own colour has nothing to print.
    const coloured = context.buildMeshes(solidOf([{ color: null, shapes: [] }, { color: '#ff0000', shapes: [shape(square(3, 2, 2))] }]));
    assert.deepEqual(JSON.parse(JSON.stringify(coloured.map(mesh => mesh.color))), ['#000000', '#FF0000']);
});

// ---------- Random drawings ----------
function createRandom(seed) {
    return () => (seed = seed * 48271 % 2147483647) / 2147483647;
}

/** The area where any loop winds around more often forwards than backwards, by lines through the drawing. */
function scanArea(loops) {
    const step = 0.01;
    let area = 0;
    for (let y = step / 2; y < HEIGHT; y += step) {
        const crossings = [];
        for (const { points, sign } of loops) {
            points.forEach(([x2, y2], i) => {
                const [x1, y1] = points.at(i - 1);
                if ((y1 > y) !== (y2 > y)) crossings.push([x1 + (y - y1) / (y2 - y1) * (x2 - x1), (y2 > y1 ? -1 : 1) * sign]);
            });
        }
        crossings.sort((a, b) => a[0] - b[0]);
        let winding = 0;
        crossings.forEach(([x, change], i) => {
            if (winding > 0) area += (x - crossings[i - 1][0]) * step;
            winding += change;
        });
    }
    return area;
}

test('random loops, crossing wildly, always give closed bodies of the right area', () => {
    const random = createRandom(20261225);
    for (let round = 0; round < 120; round++) {
        const coarse = round % 3 === 0 ? 4 : 1000; // points on a coarse grid touch and overlap often
        const point = () => [2 + 30 * random(), 1 + 8.5 * random()].map(value => Math.round(value * coarse) / coarse);
        const shapes = Array.from({ length: 1 + Math.floor(random() * 4) }, () =>
            shape(Array.from({ length: 3 + Math.floor(random() * 25) }, point)));
        const options = { labelShape: SHAPES[round % 4], style: round % 2 ? 'raised' : 'flush' };
        const areas = check([{ color: null, shapes }], options);
        const expected = scanArea(shapes.map(({ outer }) => ({ points: outer, sign: Math.sign(context.signedArea(outer)) })));
        close(areas[0] || 0, expected, 0.02 + expected * 0.01);
    }
});

test('random overlapping colours always give closed bodies', () => {
    const random = createRandom(7);
    for (let round = 0; round < 80; round++) {
        const blob = () => {
            const [x, y, r] = [4 + 26 * random(), 2 + 6 * random(), 0.3 + 3 * random()];
            return shape(circle(x, y, r, 5 + Math.floor(random() * 80)).map(([px, py]) => [px + 0.02 * random(), Math.min(10, Math.max(0.5, py))]));
        };
        const parts = [null, '#ff0000', '#00ff00', '#0000ff', '#ffff00'].map(color => ({
            color, shapes: Array.from({ length: Math.floor(random() * 4) }, blob)
        }));
        check(parts, { labelShape: SHAPES[round % 4] });
    }
});

test('dense raw outlines are quick, and a hopeless drawing ends with an error', () => {
    const started = Date.now();
    const rings = Array.from({ length: 12 }, (_, i) => shape(circle(17, 5.2, 5 - i * 0.4, 1500), hole(circle(17, 5.2, 4.8 - i * 0.4, 1500))));
    check([{ color: null, shapes: rings }]);
    assert.ok(Date.now() - started < 8000, `took ${Date.now() - started} ms`);

    const random = createRandom(3);
    const scribble = shape(Array.from({ length: 6000 }, () => [1 + 32 * random(), 1 + 8 * random()]));
    assert.throws(() => solidOf([{ color: null, shapes: [scribble] }]), /too many details/);
});

test('footprints on the bed are the size of the real plate', () => {
    const limits = evaluate('CONFIG.customWidth');
    for (const labelShape of SHAPES) {
        for (const customWidth of [limits.min, limits.max]) {
            const tag = context.normalizeTag({ size: 'custom', labelShape, customWidth, customHeight: 12 });
            const { width, depth } = context.getFootprint(tag, 0.1);
            const { width: faceWidth, height } = context.getLabelSize(tag);
            const [{ vertices }] = context.buildMeshes(solidOf([], { labelShape, fit: 0.1 }, faceWidth, height));
            const size = axis => 2 * Math.max(...vertices.filter((_, i) => i % 3 === axis)) / 1000;
            close(size(0), width);
            close(size(1), depth);
        }
    }
});
