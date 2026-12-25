const assert = require('node:assert/strict');
const test = require('node:test');
const { loadApp } = require('./frontend-harness.cjs');

const studio = loadApp().context;
const plain = value => JSON.parse(JSON.stringify(value));
const near = (actual, expected, tolerance, message) =>
    assert.ok(Math.abs(actual - expected) <= tolerance, `${message}: ${actual} is not ${expected} ± ${tolerance}`);
const nearPoint = (actual, expected, tolerance, message) =>
    actual.forEach((value, axis) => near(value, expected[axis], tolerance, message));

/** A picture of a 100 × 100 canvas. tone(x, y) is the ink from 0 to 1. */
function paint(tone, { px = 6, paper = () => 255, ink = 0, noise = 0, alpha = null, width = 100, height = 100 } = {}) {
    const w = width * px, h = height * px, data = new Uint8ClampedArray(w * h * 4);
    let seed = 7;
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            let covered = 0;
            for (const [dx, dy] of [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]]) {
                covered += tone((x + dx) / px, (y + dy) / px) / 4;
            }
            seed = (seed * 16807) % 2147483647;
            const i = (y * w + x) * 4;
            const value = paper(x / px, y / px) * (1 - covered) + ink * covered + (seed / 2147483647 - 0.5) * noise;
            data[i] = data[i + 1] = data[i + 2] = value;
            data[i + 3] = alpha ? 255 * alpha(covered) : 255;
        }
    }
    return { width: w, height: h, data };
}

const disc = (cx, cy, r) => (x, y) => (Math.hypot(x - cx, y - cy) < r ? 1 : 0);
const box = (left, top, right, bottom) => (x, y) => (x > left && x < right && y > top && y < bottom ? 1 : 0);

function trace(image, { smooth = 0, ...overrides } = {}) {
    const picture = studio.readPicture(image, smooth);
    const settings = {
        invert: picture.invert, threshold: studio.suggestThreshold(picture),
        speck: 1.5, detail: 0.25, matrix: null, whole: true, ...overrides
    };
    return { picture, ...studio.tracePicture(picture, settings) };
}

/** Furthest distance between an outline and a circle. */
function roundness(knots, cx, cy, r) {
    return Math.max(...studio.sampleKnots(knots, true, 20).map(([x, y]) => Math.abs(Math.hypot(x - cx, y - cy) - r)));
}

function rect(fields) {
    return studio.createStudioShape('rect', { x: 50, y: 50, w: 40, h: 20, ...fields });
}

/** An outline of 900 points around (50, 50) that nobody would draw by hand. */
function wobbly(radius = 20) {
    const at = i => radius + Math.sin(i * 5) * 0.4;
    return studio.shapeFromLoops('outline', [Array.from({ length: 900 }, (_, i) =>
        [50 + at(i) * Math.cos(i * Math.PI / 450), 50 + at(i) * Math.sin(i * Math.PI / 450)])]);
}

// ---------- Tracing ----------
test('a circle becomes four points that follow it closely', () => {
    const { parts } = trace(paint(disc(50, 50, 40)));
    assert.equal(parts.length, 1);
    assert.equal(parts[0].length, 1);
    assert.equal(parts[0][0].length, 4);
    assert.ok(roundness(parts[0][0], 50, 50, 40) < 0.15);
});

test('straight edges and sharp corners stay exactly that', () => {
    const { parts } = trace(paint(box(12, 20, 81, 61)));
    assert.equal(parts[0][0].length, 4);
    assert.ok(parts[0][0].every(knot => knot.length === 2), 'corners between lines have no curves');
    for (const corner of [[12, 20], [81, 20], [81, 61], [12, 61]]) {
        assert.ok(parts[0][0].some(([x, y]) => Math.hypot(x - corner[0], y - corner[1]) < 0.15), `corner ${corner}`);
    }
});

test('a ring with an island is two parts, and the ring keeps its hole', () => {
    const { parts } = trace(paint((x, y) => disc(50, 50, 40)(x, y) - disc(50, 50, 28)(x, y) + disc(50, 50, 12)(x, y)));
    assert.deepEqual(plain(parts).map(part => part.length), [2, 1]);
    assert.ok(roundness(parts[0][1], 50, 50, 28) < 0.15);
    assert.ok(roundness(parts[1][0], 50, 50, 12) < 0.15);
});

test('a thin slanted line survives with four points', () => {
    const { parts } = trace(paint((x, y) => (Math.abs(x - y) < 1.4 && x > 10 && x < 90 ? 1 : 0)));
    assert.equal(parts.length, 1);
    assert.equal(parts[0][0].length, 4);
});

test('gears and rounded boxes need few points', () => {
    const gear = trace(paint((x, y) => (Math.hypot(x - 50, y - 50) < (Math.cos(12 * Math.atan2(y - 50, x - 50)) > 0 ? 45 : 38) ? 1 : 0)));
    assert.ok(gear.parts[0][0].length <= 60, `gear: ${gear.parts[0][0].length}`);
    const rounded = trace(paint((x, y) => {
        const dx = Math.max(Math.abs(x - 50) - 30, 0), dy = Math.max(Math.abs(y - 50) - 15, 0);
        return Math.hypot(dx, dy) < 10 ? 1 : 0;
    }));
    assert.ok(rounded.parts[0][0].length <= 10, `rounded box: ${rounded.parts[0][0].length}`);
});

test('noise, grey paper and uneven light do not add specks', () => {
    const image = paint((x, y) => disc(35, 50, 20)(x, y) + box(65, 30, 85, 70)(x, y), { paper: (x, y) => 215 - 0.5 * x - 0.4 * y, ink: 60, noise: 50 });
    const { picture, parts } = trace(image, { smooth: 2, detail: 0.4 });
    assert.equal(picture.invert, false);
    assert.equal(parts.length, 2);
    const circle = parts.find(part => studio.boundsOfPoints(part[0]).left < 50)[0];
    assert.ok(roundness(circle, 35, 50, 20) < 0.7);
});

test('light drawings are recognised on dark paper and on nothing', () => {
    const chalk = trace(paint(disc(50, 50, 20), { paper: () => 30, ink: 240 }));
    assert.equal(chalk.picture.invert, true);
    assert.ok(roundness(chalk.parts[0][0], 50, 50, 20) < 0.2);
    const white = trace(paint(disc(50, 50, 20), { paper: () => 255, ink: 255, alpha: covered => covered }));
    assert.equal(white.picture.invert, true);
    assert.equal(white.parts.length, 1);
    const black = trace(paint(disc(50, 50, 20), { paper: () => 0, ink: 0, alpha: covered => covered }));
    assert.equal(black.picture.invert, false);
    assert.equal(black.parts.length, 1);
});

test('specks disappear below the chosen size, holes too', () => {
    const image = paint((x, y) => disc(50, 50, 30)(x, y) - disc(50, 50, 2)(x, y) + disc(92, 8, 2)(x, y));
    const loopCounts = speck => plain(trace(image, { speck }).parts).map(part => part.length);
    assert.deepEqual(loopCounts(1), [2, 1]);
    assert.deepEqual(loopCounts(5), [1]);
});

test('an upload is placed large and centred; tracing it again keeps the place', () => {
    const image = paint(disc(20, 20, 8));
    const first = trace(image, { whole: false });
    assert.ok(roundness(first.parts[0][0], 50, 50, 45) < 0.4);
    const moved = studio.multiplyMatrices([0.5, 0, 0, 0.5, 5, 0], first.matrix);
    assert.ok(roundness(trace(image, { matrix: moved }).parts[0][0], 30, 25, 22.5) < 0.4);
});

test('a blank picture gives no parts', () => {
    assert.equal(trace(paint(() => 0, { noise: 12 }), { smooth: 2 }).parts.length, 0);
});

test('a very detailed picture is simplified to the point limit', () => {
    const image = paint((x, y) => (Math.sin(x * 2) * Math.sin(y * 2) > 0.1 ? 1 : 0));
    const settings = { invert: false, threshold: 0.5, speck: 0.2, detail: 0.05, matrix: null, whole: true };
    const picture = studio.readPicture(image);
    const others = [studio.createStudioShape('outline', { loops: [Array(1700).fill([1, 1])] })];
    const { parts, simplified, isFull } = studio.tracePicture(picture, settings, others);
    assert.equal(simplified, true);
    assert.equal(isFull, false);
    assert.ok(parts.length && parts.flat(2).length <= 300);
});

test('a picture that finds no room says so, one that is empty does not', () => {
    const picture = studio.readPicture(paint(disc(50, 50, 30)));
    const settings = { invert: false, threshold: 0.5, speck: 0.5, detail: 0.25, matrix: null, whole: true };
    const result = others => { const { parts, isFull } = studio.tracePicture(picture, settings, others); return [parts.length, isFull]; };
    assert.deepEqual(result([]), [1, false]);
    assert.deepEqual(result(Array(199).fill(rect())), [1, false]);
    assert.deepEqual(result(Array(200).fill(rect())), [0, true]);
    assert.deepEqual(result([studio.createStudioShape('outline', { loops: [Array(2100).fill([1, 1])] })]), [0, true]);
    const blank = studio.tracePicture(studio.readPicture(paint(() => 0)), settings);
    assert.deepEqual([blank.parts.length, blank.isFull], [0, false]);
});

test('a drawing that is see-through all over is read like a solid one', () => {
    for (const strength of [0.3, 0.6]) {
        const image = paint(disc(50, 50, 30), { paper: () => 0, ink: 0, alpha: covered => covered * strength });
        const { picture, parts } = trace(image);
        assert.equal(picture.invert, false);
        assert.equal(parts.length, 1, `${strength} strong`);
        assert.ok(roundness(parts[0][0], 50, 50, 30) < 0.2);
    }
});

test('more parts than fit in one icon count as simplified, the largest stay', () => {
    const image = paint((x, y) => (Math.hypot((x % 10) - 5, (y % 10) - 5) < (y < 10 ? 3.5 : 2.5) ? 1 : 0));
    const settings = { invert: false, threshold: 0.5, speck: 0.5, detail: 0.25, matrix: null, whole: true };
    const { parts, simplified } = studio.tracePicture(studio.readPicture(image), settings);
    assert.equal(parts.length, 80);
    assert.equal(simplified, true);
    const tops = parts.map(([outer]) => Math.min(...outer.map(([, y]) => y)));
    assert.equal(tops.filter(y => y < 5).length, 10);
});

test('a shaky pen line becomes a smooth one, and a loop closes', () => {
    const shaky = Array.from({ length: 81 }, (_, i) => [10 + i, 50 + 12 * Math.sin(i / 12) + (i % 3 - 1) * 0.5]);
    const line = studio.fitPenStroke(shaky);
    assert.equal(line.closed, false);
    assert.ok(line.knots.length <= 8, `${line.knots.length} points`);
    const loop = studio.fitPenStroke(Array.from({ length: 64 }, (_, i) => [50 + 30 * Math.cos(i / 10), 50 + 30 * Math.sin(i / 10)]));
    assert.equal(loop.closed, true);
    assert.ok(roundness(loop.knots, 50, 50, 30) < 1.5);
    assert.equal(studio.fitPenStroke([[10, 10], [10.4, 10]]), null);
});

test('path data from curves is accepted as an icon', () => {
    const { parts } = trace(paint((x, y) => disc(50, 50, 40)(x, y) - box(30, 30, 60, 70)(x, y)));
    const outline = parts[0].map(knots => studio.knotsToPathData(knots)).join('');
    assert.equal(studio.isValidIconPath(outline), true);
    assert.match(outline, /C.*Z.*L.*Z/);
});

test('existing exports still get straight outlines with holes', () => {
    const shapes = plain(studio.traceShapes(studio.buildDarknessField(paint((x, y) => disc(50, 50, 40)(x, y) - disc(50, 50, 20)(x, y))), 6));
    assert.equal(shapes.length, 1);
    assert.deepEqual(Object.keys(shapes[0]), ['outer', 'holes']);
    const written = studio.shapeToPathData(shapes[0]);
    assert.match(written, /^M[\dL .-]+ZM[\dL .-]+Z$/);
    // What is written has to be the ring, on every point and between them.
    const loops = written.split('Z').filter(Boolean).map(loop => loop.slice(1).split('L').map(point => point.split(' ').map(Number)));
    assert.equal(loops.length, 2);
    loops.forEach((loop, i) => {
        const radius = i ? 20 : 40;
        loop.forEach(([x, y], index) => {
            const [nextX, nextY] = loop[(index + 1) % loop.length];
            near(Math.hypot(x - 50, y - 50), radius, 0.05, 'a point of the ring');
            near(Math.hypot((x + nextX) / 2 - 50, (y + nextY) / 2 - 50), radius, 0.05, 'the middle of an edge');
        });
        near(studio.signedArea(loop), (i ? -1 : 1) * Math.PI * radius ** 2, 5, 'area and direction');
    });
});

// ---------- SVG files ----------
/** A stand-in for one element of a parsed SVG. */
function svg(localName, attributes = {}, children = [], textContent = '') {
    return {
        localName, children, textContent,
        attributes: Object.entries(attributes).map(([name, value]) => ({ name, localName: name.replace(/^.*:/, ''), value })),
        getAttribute: name => attributes[name] ?? null,
        matches: selector => selector === `.${attributes.class}`,
        querySelectorAll: () => children.flatMap(child => [child, ...child.querySelectorAll('*')])
    };
}

/** Every level uses the one below it ten times. */
function nested(levels, link) {
    const groups = Array.from({ length: levels }, (_, i) =>
        svg('g', { id: `l${i + 1}` }, Array.from({ length: 10 }, () => link(`l${i}`))));
    return svg('svg', {}, [svg('defs', {}, [svg('path', { id: 'l0', d: 'M0 0H9V9Z' }), ...groups]), link(`l${levels}`)]);
}

test('SVGs that stand for millions of shapes are refused at once', () => {
    const start = performance.now();
    const use = id => svg('use', { 'xlink:href': `#${id}` });
    // Browsers also expand what waits in <defs>, so a thousand shapes count twice.
    near(studio.measureSvgWork(nested(3, use)), 2400, 200, '3 levels');
    for (const levels of [4, 5, 6, 7, 8, 400]) assert.equal(studio.measureSvgWork(nested(levels, use)), Infinity, `${levels} levels`);
    for (const attribute of ['fill', 'mask', 'clip-path', 'style']) {
        const link = id => svg('rect', { [attribute]: `${attribute === 'style' ? 'mask:' : ''}url("#${id}")` });
        assert.equal(studio.measureSvgWork(nested(6, link)), Infinity, attribute);
    }
    const styles = Array.from({ length: 7 }, (_, i) => `@media all{.c${i}{mask:url(#l${i})}}`).join('\n');
    const styled = nested(6, id => svg('rect', { class: id.replace('l', 'c') }));
    assert.ok(Number.isFinite(studio.measureSvgWork(styled)));
    styled.children.push(svg('style', {}, [], styles));
    assert.equal(studio.measureSvgWork(styled), Infinity, 'style sheet');
    assert.ok(performance.now() - start < 1000);
});

test('SVGs that contain themselves, or too much of anything, are refused', () => {
    const loop = svg('svg', {}, [svg('g', { id: 'a' }, [svg('use', { href: '#b' })]), svg('g', { id: 'b' }, [svg('use', { href: '#a' })])]);
    assert.equal(studio.measureSvgWork(loop), Infinity);
    const paths = count => svg('svg', {}, Array.from({ length: count }, () => svg('path', { d: 'M0 0H9V9Z' })));
    assert.ok(Number.isFinite(studio.measureSvgWork(paths(15000))));
    assert.equal(studio.measureSvgWork(paths(60000)), Infinity);
    const long = svg('path', { id: 'p', d: 'L1 1'.repeat(25000) });
    assert.ok(Number.isFinite(studio.measureSvgWork(svg('svg', {}, [long]))));
    assert.equal(studio.measureSvgWork(svg('svg', {}, [long, ...Array.from({ length: 200 }, () => svg('use', { href: '#p' }))])), Infinity);
    const arrows = svg('marker', { id: 'm' }, Array.from({ length: 50 }, () => svg('path', { d: 'M0 0H9' })));
    assert.equal(studio.measureSvgWork(svg('svg', {}, [arrows, svg('path', { d: 'L1 1'.repeat(1000), 'marker-mid': 'url(#m)' })])), Infinity);
});

test('escaped references are counted too, and an SVG within an SVG is refused', () => {
    const link = id => svg('use', { href: `#%6C${id.slice(1)}` });
    assert.equal(studio.measureSvgWork(nested(6, link)), Infinity, 'percent signs');
    assert.equal(studio.measureSvgWork(nested(6, id => svg('rect', { mask: `URL(#${id})` }))), Infinity, 'capitals');
    assert.ok(Number.isFinite(studio.measureSvgWork(svg('svg', {}, [svg('use', { href: '#100%' })]))));
    const picture = url => svg('svg', {}, [svg('image', { 'xlink:href': url })]);
    assert.equal(studio.measureSvgWork(picture('data:image/SVG+xml;base64,PHN2Zz4=')), Infinity);
    assert.equal(studio.measureSvgWork(picture(' data:image/\nsvg+xml,x')), Infinity);
    assert.ok(Number.isFinite(studio.measureSvgWork(picture('data:image/png;base64,iVBORw0KGgo='))));
});

test('usual SVGs are not refused: gradients, clips, shadows and links', () => {
    const file = svg('svg', {}, [
        svg('style', {}, [], '.a{fill:url(#shade)}.b{clip-path:url(#clip)}@font-face{font-family:x}'),
        svg('linearGradient', { id: 'shade' }, [svg('stop'), svg('stop')]),
        svg('clipPath', { id: 'clip' }, [svg('rect')]),
        svg('filter', { id: 'shadow' }, Array.from({ length: 6 }, () => svg('feOffset'))),
        svg('g', { id: 'page', filter: 'url(#shadow)' }, [
            svg('a', { href: '#page' }, [svg('path', { class: 'a' })]),
            ...Array.from({ length: 2000 }, (_, i) => svg('path', { class: i % 2 ? 'a' : 'b', d: 'M0 0C1 1 2 2 3 3Z', mask: 'url(#gone)' }))
        ])
    ]);
    assert.ok(studio.measureSvgWork(file) < 10000);
});

test('copied SVGs get the namespaces they lack, once', () => {
    const [plainName, linkName] = ['xmlns="http://www.w3.org/2000/svg"', 'xmlns:xlink="http://www.w3.org/1999/xlink"'];
    const bare = studio.repairSvg('<?xml version="1.0"?>\n<svg viewBox="0 0 9 9"><use xlink:href="#a"/></svg>');
    assert.equal(bare, `<?xml version="1.0"?>\n<svg ${plainName} ${linkName} viewBox="0 0 9 9"><use xlink:href="#a"/></svg>`);
    assert.equal(studio.repairSvg(bare), bare);
    assert.equal(studio.repairSvg(`<svg\n  ${plainName}><svg/></svg>`), `<svg ${linkName}\n  ${plainName}><svg/></svg>`);
});

test('only the size is taken out of the style of an SVG', () => {
    assert.equal(studio.dropStyleSize('fill-rule:evenodd; Width: 100%;max-height:5px;stroke-width:2; min-width : 0;fill:none'),
        'fill-rule:evenodd;stroke-width:2;fill:none');
    assert.equal(studio.dropStyleSize('fill:url(data:a;height,b)'), 'fill:url(data:a;height,b)');
});

// ---------- Placing ----------
test('resizing a rotated and mirrored shape keeps the opposite corner in place', () => {
    for (const shape of [rect({ rotation: 30 }), rect({ rotation: -75, flipX: true }), rect({ rotation: 140, flipX: true, flipY: true })]) {
        const corner = (item, hx, hy) => {
            const [x, y] = studio.rotatePoint([hx * item.w / 2, hy * item.h / 2], item.rotation);
            return [item.x + x, item.y + y];
        };
        const [dx, dy] = studio.rotatePoint([12, 5], shape.rotation);
        const grabbed = corner(shape, 1, 1);
        const resized = studio.resizeShape(shape, [1, 1], [grabbed[0] + dx, grabbed[1] + dy]);
        near(resized.w, 52, 1e-9, 'width');
        near(resized.h, 25, 1e-9, 'height');
        nearPoint(corner(resized, -1, -1), corner(shape, -1, -1), 1e-9, 'fixed corner');
    }
});

test('dragging a side past the opposite one mirrors the shape', () => {
    const resized = studio.resizeShape(rect(), [1, 0], [10, 50]);
    assert.equal(resized.flipX, true);
    near(resized.w, 20, 1e-9, 'width');
    near(resized.x, 20, 1e-9, 'centre');
    near(resized.h, 20, 1e-9, 'height is untouched');
});

test('proportional resizing keeps the ratio', () => {
    const resized = studio.resizeShape(rect(), [1, 1], [110, 62], true);
    near(resized.w / resized.h, 2, 1e-9, 'ratio');
});

test('no shape grows past what can be saved', () => {
    const wide = studio.resizeShape(rect(), [1, 0], [5000, 50]);
    assert.deepEqual([wide.w, wide.h], [500, 20]);
    near(wide.x - wide.w / 2, 30, 1e-9, 'the other side stays');
    const even = studio.resizeShape(rect(), [1, 1], [5000, 5000], true);
    assert.deepEqual([even.w, even.h], [500, 250]);
    const line = studio.shapeFromLoops('stroke', [[[10, 50], [90, 50]]], { thickness: 20 });
    assert.equal(studio.largestScale([rect(), line]), 2.5);
    assert.equal(studio.largestScale([rect(), line], ['w', 'h']), 6.25);
    const large = studio.scaleShape(line, 2.5, 2.5, [50, 50]);
    const [opened] = studio.normalizeStudioShapes(plain(studio.packStudioShapes([large])));
    assert.deepEqual([opened.thickness, opened.w], [large.thickness, large.w]);
    const triangle = studio.reshapePolygon(studio.createStudioShape('polygon', { x: 50, y: 50, w: 500, h: 500, sides: 4 }), { sides: 3 });
    near(triangle.w, 500, 1e-9, 'more corners');
    near(triangle.w / triangle.h, 2 / Math.sqrt(3), 1e-9, 'and still regular');
    const text = studio.limitSize(studio.createStudioShape('text', { x: 0, y: 0, w: 1000, h: 100 }));
    assert.deepEqual([text.w, text.h], [500, 50]);
});

test('an outline scales, turns and mirrors like the picture it is', () => {
    const shape = studio.shapeFromLoops('outline', [[[10, 10], [40, 10], [40, 30, 0, -5, 0, 5], [10, 30]]]);
    const onCanvas = item => plain(item.loops[0].map(point => studio.shapeToCanvas(item, point)));
    nearPoint(onCanvas(shape)[2], [40, 30], 1e-9, 'loops keep their place');
    nearPoint(onCanvas(studio.scaleShape(shape, 2, 1, [10, 10]))[2], [70, 30], 1e-9, 'stretched');
    const turned = studio.rotateShape(shape, 30, [50, 50]);
    const stretched = studio.scaleShape(turned, 1, 2, [0, 0]);
    onCanvas(turned).forEach(([x, y], i) => nearPoint(onCanvas(stretched)[i], [x, 2 * y], 1e-9, 'stretched after turning'));
    onCanvas(turned).forEach(([x, y], i) => nearPoint(onCanvas(studio.flipShape(turned, 'x', 50))[i], [100 - x, y], 1e-9, 'mirrored'));
});

test('bounds cover rotated shapes and the thickness of lines', () => {
    const ellipse = studio.shapeBounds(studio.createStudioShape('ellipse', { x: 50, y: 50, w: 40, h: 20, rotation: 90 }));
    near(ellipse.right - ellipse.left, 20, 1e-9, 'ellipse');
    const line = studio.shapeBounds(studio.shapeFromLoops('stroke', [[[10, 50], [90, 50]]], { thickness: 6 }));
    assert.deepEqual(plain(line), { left: 7, top: 47, right: 93, bottom: 53 });
});

test('snapping prefers lines over the grid and has a limited reach', () => {
    const lines = studio.collectSnapLines([rect({ x: 20, w: 11.4 })]);
    assert.ok(lines.x.includes(25.7) && lines.x.includes(50));
    assert.deepEqual(plain(studio.snapToLines([49.2, 70], [50], 1.5)).line, 50);
    near(studio.snapToLines([49.2, 70], [50], 1.5).shift, 0.8, 1e-9, 'shift');
    assert.equal(studio.snapToLines([33, 47], [50], 1.5).shift, 0);
    const grid = studio.snapToLines([34.5], [50], 1.5);
    assert.equal(grid.line, null);
    near(grid.shift, 0.5, 1e-9, 'grid');
});

// ---------- Points ----------
test('adding a point leaves the outline as it was; removing and moving work', () => {
    const circle = studio.shapeFromLoops('outline', [studio.fitOutline(
        Array.from({ length: 200 }, (_, i) => [50 + 30 * Math.cos(i * Math.PI / 100), 50 + 30 * Math.sin(i * Math.PI / 100)]), 0.2)]);
    const spot = studio.nearestOnOutline(circle, [25, -25]);
    near(spot.distance, Math.hypot(25, 25) - 30, 0.1, 'distance');
    const { shape, key } = studio.insertPoint(circle, spot);
    assert.equal(shape.loops[0].length, 5);
    const canvas = shape.loops[0].map(([x, y, ...handles]) => [...studio.shapeToCanvas(shape, [x, y]), ...handles]);
    assert.ok(roundness(canvas, 50, 50, 30) < 0.05);
    assert.equal(studio.isSmoothPoint(studio.getPoint(shape, key)), true);
    assert.equal(studio.removePoints(shape, new Set([key])).loops[0].length, 4);
    assert.equal(studio.removePoints(shape, new Set(['0:0', '0:1', '0:2'])), null);
    const before = studio.shapeToCanvas(shape, studio.getPoint(shape, key));
    const moved = studio.movePoints(shape, new Set([key]), 6, -4);
    nearPoint(studio.shapeToCanvas(moved, studio.getPoint(moved, key)), [before[0] + 6, before[1] - 4], 1e-9, 'moved');
});

test('points switch between corner and smooth', () => {
    const square = studio.shapeFromLoops('outline', [[[0, 0], [40, 0], [40, 40], [0, 40]]]);
    const smooth = studio.setPointsSmooth(square, new Set(['0:0', '0:1', '0:2', '0:3']), true);
    assert.ok(smooth.loops[0].every(knot => studio.isSmoothPoint(knot)));
    const corner = studio.setPointsSmooth(smooth, new Set(['0:1']), false);
    assert.equal(corner.loops[0][1].length, 2);
    const bent = studio.movePointHandle(smooth, '0:0', 'out', studio.shapeToCanvas(smooth, [smooth.loops[0][0][0] + 9, smooth.loops[0][0][1]]));
    assert.equal(studio.isSmoothPoint(bent.loops[0][0]), true, 'the other handle follows');
});

test('simplifying lowers the number of points and stays close', () => {
    const wobbly = studio.shapeFromLoops('outline', [Array.from({ length: 120 }, (_, i) => {
        const radius = 30 + Math.sin(i * 7) * 0.3;
        return [50 + radius * Math.cos(i * Math.PI / 60), 50 + radius * Math.sin(i * Math.PI / 60)];
    })]);
    const simple = studio.simplifyShape(wobbly, 1);
    assert.ok(simple.loops[0].length < 12, `${simple.loops[0].length} points`);
    near(simple.w, 60, 1.5, 'width');
});

// ---------- Drawings ----------
test('undo, redo and merging of quick changes', () => {
    const history = studio.createStudioHistory('a');
    history.commit('b');
    history.commit('c', 'nudge', 1000);
    history.commit('d', 'nudge', 1200);
    history.commit('e', 'nudge', 9000);
    history.undo();
    assert.equal(history.present, 'd');
    history.undo();
    assert.equal(history.present, 'b');
    history.redo();
    assert.equal(history.present, 'd');
    history.commit('f');
    assert.equal(history.canRedo, false);
    history.undo(); history.undo(); history.undo(); history.undo();
    assert.equal(history.present, 'a');
    assert.equal(history.canUndo, false);
});

test('a picture follows when it is moved whole, and is edited when a part changes', () => {
    const parts = [rect({ x: 20, group: 'g1' }), rect({ x: 70, group: 'g1' })];
    const drawing = { shapes: [...parts, rect()], imports: { g1: { matrix: [1, 0, 0, 1, 0, 0] } } };
    const changed = new Map(parts.map(shape => [shape.id, studio.scaleShape(studio.moveShape(shape, 5, 0), 2, 2, [0, 0])]));
    const moved = studio.replaceShapes(drawing, changed, 'place');
    assert.deepEqual(plain(moved.imports.g1.matrix).map(value => Math.round(value * 1e6) / 1e6), [2, 0, 0, 2, 10, 0]);
    assert.equal(moved.imports.g1.edited, undefined);
    const single = new Map([[parts[0].id, studio.moveShape(parts[0], 5, 0)]]);
    assert.equal(studio.replaceShapes(drawing, single, 'place').imports.g1.edited, true);
    assert.equal(studio.replaceShapes(drawing, changed, 'style').imports.g1.edited, undefined);
    assert.equal(studio.removeShapes(drawing, new Set([parts[0].id])).imports.g1.edited, true);
    assert.deepEqual(plain(studio.removeShapes(drawing, new Set(parts.map(shape => shape.id))).imports), {});
});

test('bringing forward passes a whole group at once', () => {
    const [a, b, c, d] = [rect(), rect({ group: 'g' }), rect({ group: 'g' }), rect()];
    const order = (ids, step) => studio.restackShapes([a, b, c, d], new Set(ids.map(shape => shape.id)), step);
    assert.deepEqual([...order([a], 1)], [b, c, a, d]);
    assert.deepEqual([...order([d], -1)], [a, d, b, c]);
    assert.deepEqual([...order([d], 1)], [a, b, c, d]);
    assert.deepEqual([...order([b, c], 1)], [a, d, b, c]);
});

test('saved shapes open again unchanged', () => {
    const shapes = [
        rect({ rotation: 33.333333, radius: 4, cut: true, group: 'g9' }),
        studio.createStudioShape('polygon', { x: 1, y: 2, w: 30, h: 30, sides: 5, inner: 0.5, line: 5, group: 'g7' }),
        studio.createStudioShape('text', { x: 50, y: 50, w: 30, h: 20, text: 'M3 <b>', group: 'g9' }),
        studio.shapeFromLoops('stroke', [[[10, 10, 0, 0, 5, 5], [40, 60, -3, 1, 0, 0]]], { thickness: 7, round: false }),
        studio.shapeFromLoops('outline', [[[0, 0], [40, 0], [40, 40]], [[10, 5], [20, 5], [20, 9]]], { flipX: true, group: 'g7' })
    ];
    const packed = plain(studio.packStudioShapes(shapes));
    assert.deepEqual(packed.map(shape => shape.group), ['g1', 'g2', 'g1', undefined, 'g2']);
    const opened = studio.normalizeStudioShapes(packed);
    assert.deepEqual(plain(studio.packStudioShapes(opened)), packed);
    const [m3] = studio.normalizeStudioShapes(plain(studio.packStudioShapes([studio.createStudioShape('text', { x: 50, y: 50, w: 30, h: 20 })])));
    assert.equal(m3.text, 'M3', 'the default text is not lost');
    assert.equal(opened[0].group, opened[2].group);
    assert.notEqual(opened[0].group, opened[1].group);
    assert.equal(packed[0].rotation, 33.33);
    assert.ok(!('id' in packed[0]) && !('flipY' in packed[0]), 'defaults are not stored');
    const [nearly] = studio.packStudioShapes([rect({ rotation: 0.001, grow: 0.004 })]);
    assert.ok(!('rotation' in nearly) && !('grow' in nearly), 'nor what is rounded to one');
});

test('reading what was read before changes nothing, whatever it was', () => {
    let seed = 11;
    const random = (min, max) => { seed = (seed * 16807) % 2147483647; return min + (max - min) * seed / 2147483647; };
    const read = raw => plain(studio.packStudioShapes(studio.normalizeStudioShapes(raw)));
    const kinds = ['rect', 'ellipse', 'polygon', 'stroke', 'text', 'outline'];
    for (let round = 0; round < 1500; round++) {
        const knot = () => Array.from({ length: random(0, 1) < 0.5 ? 2 : 6 }, (_, i) => random(-60, 60) / (i > 1 ? 4 : 1));
        const once = read([{
            kind: kinds[round % 6], x: random(-250, 350), y: random(0, 100), w: random(0, 90), h: random(-0.02, 0.05) * random(0, 2000),
            rotation: random(-1, 1) < 0 ? random(-180.01, -179.99) : random(-400, 400), grow: random(-0.01, 0.02), line: random(-0.01, 0.02),
            radius: random(0, 0.01), inner: random(0, 1), sides: random(2, 14), thickness: random(0, 60), flipX: random(0, 1) < 0.5, text: 'M3',
            loops: Array.from({ length: 1 + round % 3 }, () => Array.from({ length: 3 + round % 5 }, knot))
        }]);
        assert.deepEqual(read(once), once);
    }
});

test('hostile shapes are dropped, limited or cleaned', () => {
    const evil = '"><img src=x onerror=alert(1)>';
    const good = { kind: 'rect', x: 50, y: 50, w: 10, h: 10 };
    const read = raw => plain(studio.normalizeStudioShapes(raw));
    for (const raw of [null, 'x', {}, 5, [null], [[]], [{ kind: 'constructor', x: 1, y: 1, w: 1, h: 1 }], [{ kind: evil }],
        [{ ...good, x: '50' }], [{ ...good, w: NaN }], [{ ...good, h: Infinity }], [{ ...good, w: 0 }],
        [{ ...good, kind: 'outline', loops: [[[evil, 1], [2, 2], [3, 3]]] }], [{ ...good, kind: 'outline', loops: 'M0 0' }],
        [{ ...good, kind: 'stroke' }], [{ ...good, kind: 'text', text: { toString: 1 } }], [{ ...good, kind: 'text', text: '\u0000\u200b' }]]) {
        assert.deepEqual(read(raw), [], JSON.stringify(raw));
    }
    const [shape] = read([{ ...good, id: evil, group: evil, fill: evil, rotation: evil, radius: evil, cut: 'yes', grow: 1e9, x: 1e9 }]);
    assert.ok(!JSON.stringify(shape).includes('onerror'));
    assert.match(shape.id, /^s\d+$/);
    assert.match(shape.group, /^g\d+$/);
    assert.deepEqual([shape.rotation, shape.radius, shape.cut, shape.grow, shape.x], [0, 0, false, 20, 300]);
    assert.equal(read([{ ...good, kind: 'polygon', sides: 1e6 }])[0].sides, 12);
    assert.equal(read(Array(5000).fill(good)).length, 200);
    const many = Array.from({ length: 1500 }, (_, i) => [i % 90, i % 70]);
    assert.equal(read([{ ...good, kind: 'outline', loops: [many] }, { ...good, kind: 'outline', loops: [many] }]).length, 1);
    assert.equal(read([{ ...good, kind: 'outline', loops: [Array(1e5).fill([1, 2])] }]).length, 0);
    assert.equal(read([{ ...good, kind: 'text', text: 'x'.repeat(9999) }])[0].text.length, 24);
});

test('a drawing too large to save is simplified until it fits', () => {
    const fits = shapes => studio.countStudioPoints(shapes) <= 2000 && JSON.stringify(studio.packStudioShapes(shapes)).length <= 60 * 1024;
    const pen = studio.shapeFromLoops('stroke', [Array.from({ length: 900 }, (_, i) => [5 + i / 10, 50 + 20 * Math.sin(i / 90) + (i % 2) * 0.2])]);
    // Smaller than everything else, but they take no room, so they are never what goes.
    const others = [rect({ w: 2, h: 2, group: 'g1' }), studio.createStudioShape('text', { x: 9, y: 9, w: 2, h: 2 })];
    const { shapes, simplified } = studio.fitStudioBudget([pen, wobbly(), ...others, wobbly(30)]);
    assert.equal(simplified, true);
    assert.ok(fits(shapes));
    assert.deepEqual([...shapes].map(shape => shape.kind), ['stroke', 'outline', 'rect', 'text', 'outline']);
    assert.deepEqual([shapes[2], shapes[3]], others, 'what has no points stays as it is');
    // The pen line is still that line: open, with its ends and its bends in place.
    const line = studio.sampleKnots(shapes[0].loops[0], false).map(point => plain(studio.shapeToCanvas(shapes[0], point)));
    nearPoint(line[0], [5, 50], 0.6, 'start');
    nearPoint(line.at(-1), [94.9, 50 + 20 * Math.sin(899 / 90)], 0.6, 'end');
    line.forEach(([x, y]) => near(y, 50 + 20 * Math.sin((x - 5) / 9), 1, 'on the way'));

    // When simplifying is not enough, the smallest outlines go and nothing else.
    const crumbs = Array.from({ length: 60 }, () => studio.shapeFromLoops('outline',
        Array.from({ length: 20 }, (_, i) => [[i, 0], [i + 0.5, 0], [i, 0.5]])));
    const crowded = studio.fitStudioBudget([...crumbs, ...others, wobbly(30)]).shapes;
    assert.ok(fits(crowded) && crowded.length > 20 && crowded.length < 63);
    assert.deepEqual([...crowded.slice(-3)].map(shape => shape.kind), ['rect', 'text', 'outline']);
    assert.ok(crowded.at(-1).w > 55);

    const small = [rect()];
    const untouched = studio.fitStudioBudget(small);
    assert.equal(untouched.shapes, small);
    assert.equal(untouched.simplified, false);
});

// ---------- Thin details ----------
function thin(tone, px = 3) {
    const margin = 8, size = (100 + 2 * margin) * px, ink = new Uint8Array(size * size);
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) ink[y * size + x] = tone((x + 0.5) / px - margin, (y + 0.5) / px - margin) ? 1 : 0;
    }
    return plain(studio.findThinDetails(ink, size, size, 4.3 * px).spots);
}

test('thin lines and narrow gaps are found, wide ones and corners are not', () => {
    assert.deepEqual(thin(box(10, 40, 90, 60)), []);
    assert.deepEqual(thin(box(10, 48, 90, 52.6)), [], 'just wide enough');
    const [line, ...others] = thin((x, y) => box(10, 49, 90, 51)(x, y) || disc(50, 50, 20)(x, y));
    assert.equal(line.gap, false);
    near(line.width / 3, 2, 0.4, 'width of the line');
    assert.equal(others.length, 1, 'the line sticks out on both sides');
    const gaps = thin((x, y) => box(10, 20, 48, 80)(x, y) || box(50, 20, 90, 80)(x, y));
    assert.equal(gaps.length, 1);
    assert.equal(gaps[0].gap, true);
    assert.equal(thin((x, y) => disc(50, 50, 40)(x, y) && !disc(50, 50, 1.5)(x, y)).length, 1, 'a tiny hole');
    const triangle = (x, y) => y < 85 && y > 15 && Math.abs(x - 50) < (y - 15) * 0.577;
    assert.deepEqual(thin(triangle), [], 'the tips of a triangle are fine');
});

test('looking for thin details is quick', () => {
    // The fastest of five: a busy test machine can slow down some of them.
    const times = Array.from({ length: 5 }, () => {
        const start = performance.now();
        thin((x, y) => Math.sin(x) > 0 && y > 0 && y < 100);
        return performance.now() - start;
    });
    assert.ok(Math.min(...times) < 500, `took ${times.map(Math.round).join(', ')} ms`);
});

// ---------- The lines of the nozzle ----------
const PX = 4;
const nozzle = (tone, width) => Object.fromEntries(
    Object.entries(plain(studio.traceNozzle(studio.buildDarknessField(paint(tone, { px: PX })), width * PX)))
        .map(([name, loops]) => [name, loops.map(loop => loop.map(([x, y]) => [x / PX, y / PX]))]));
/** Half a line, less the tenth that a slicer squeezes. */
const radiusOf = width => width / 2 - Math.max(0.6 / PX, width / 20);
/** Points along closed loops, a quarter unit apart. */
const along = loops => loops.flatMap(loop => loop.flatMap(([bx, by], i) => {
    const [ax, ay] = loop.at(i - 1), steps = Math.ceil(Math.hypot(bx - ax, by - ay) * 4);
    return Array.from({ length: steps }, (_, step) => [ax + (bx - ax) * step / steps, ay + (by - ay) * step / steps]);
}));
const closest = (loops, [cx, cy]) => Math.min(...along(loops).map(([x, y]) => Math.hypot(x - cx, y - cy)));

test('the nozzle runs half a line inside the edges, around holes too', () => {
    for (const mm of [0.2, 0.4, 0.6, 0.8]) {
        const width = mm / 0.093;
        const lines = nozzle((x, y) => disc(50, 50, 40)(x, y) - disc(50, 50, 12)(x, y), width);
        for (const [name, inset] of [['printed', 0], ['path', radiusOf(width)], ['inner', width]]) {
            assert.equal(lines[name].length, 2, `${mm} mm: ${name}`);
            for (const [x, y] of along(lines[name])) {
                const r = Math.hypot(x - 50, y - 50);
                near(r > 26 ? 40 - r : r - 12, inset, 0.15, `${mm} mm: ${name}`);
            }
        }
    }
});

test('the way of the nozzle is right for edges in every direction', () => {
    // A star with edges both steep and flat, against distances worked out the slow way.
    const corners = Array.from({ length: 14 }, (_, i) => {
        const angle = i * Math.PI / 7 + 0.1, r = i % 2 ? 24 : 46;
        return [50 + r * Math.cos(angle), 50 + r * Math.sin(angle)];
    });
    const { path } = nozzle((x, y) => (studio.pointInLoop([x, y], corners) ? 1 : 0), 4.3);
    assert.equal(path.length, 1);
    const toEdge = ([x, y]) => Math.min(...corners.map(([bx, by], i) => {
        const [ax, ay] = corners.at(i - 1), dx = bx - ax, dy = by - ay;
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
        return Math.hypot(x - ax - t * dx, y - ay - t * dy);
    }));
    along(path).forEach(point => near(toEdge(point), radiusOf(4.3), 0.2, `at ${point}`));
});

test('outer corners come out as round as the nozzle, inner ones stay sharp', () => {
    for (const mm of [0.2, 0.4, 0.8]) { // 0.2 is about 0.02 mm on a label
        const width = mm / 0.093, radius = radiusOf(width);
        // An L: five outer corners and one inner one.
        const { printed } = nozzle((x, y) => box(10, 10, 90, 50)(x, y) || box(10, 10, 50, 90)(x, y), width);
        assert.equal(printed.length, 1);
        for (const corner of [[10, 10], [90, 10], [90, 50], [50, 90], [10, 90]]) {
            near(closest(printed, corner), radius * (Math.SQRT2 - 1), 0.2, `${mm} mm: outer corner ${corner}`);
        }
        near(closest(printed, [50, 50]), 0, 0.15, `${mm} mm: inner corner`);
        near(closest(printed, [10, 50]), 0, 0.15, `${mm} mm: straight edge`);
        // The sharper a tip is, the more of it is lost: here half of its angle has a tangent of 0.3.
        const spike = nozzle((x, y) => (y > 10 && y < 80 && Math.abs(x - 50) < (y - 10) * 0.3 ? 1 : 0), width).printed;
        const lost = closest(spike, [50, 10]), lostWith = r => r / Math.sin(Math.atan(0.3)) - r;
        assert.ok(lost > lostWith(radius) - 0.2 && lost < lostWith(width / 2) + 0.2, `${mm} mm: ${lost} of the tip is lost`);
    }
});

test('nothing is printed where the ink is narrower than the line', () => {
    const bar = thickness => nozzle(box(10, 50 - thickness / 2, 90, 50 + thickness / 2), 4.3);
    assert.deepEqual([2, 3, 3.6].map(thickness => bar(thickness).printed.length), [0, 0, 0]);
    assert.deepEqual([4.3, 4.5, 6].map(thickness => bar(thickness).printed.length), [1, 1, 1]);
    assert.equal(bar(6).inner.length, 0, 'filled by its lines');
    // A plate with a thin arm: the line stays in the plate.
    const { printed } = nozzle((x, y) => box(10, 30, 50, 70)(x, y) || box(50, 49, 90, 51)(x, y), 4.3);
    assert.equal(printed.length, 1);
    assert.ok(Math.max(...printed[0].map(([x]) => x)) < 51);
});

test('nothing at all and a full canvas are no trouble for the nozzle', () => {
    assert.deepEqual(nozzle(() => 0, 4.3), { path: [], printed: [], inner: [] });
    const { printed, inner } = nozzle(() => 1, 4.3);
    for (const [loops, inset] of [[printed, 0], [inner, 4.3]]) {
        assert.equal(loops.length, 1);
        const { left, right, top, bottom } = studio.boundsOfPoints(loops[0]);
        [left, top, 100 - right, 100 - bottom].forEach(value => near(value, inset, 0.15, 'from the edge of the paper'));
    }
});

// ---------- The studio itself ----------
const FLAT = { path: 'M0 0L9 0L9 9Z', colors: [] };
const DRAFT = 'infinitygrid_studio_draft', OLDER_DRAFT = 'infinitygrid_studio_draft_older';
const settle = () => new Promise(resolve => setTimeout(resolve, 5));

async function until(isDone, message) {
    for (let tries = 0; !isDone(); tries++) {
        assert.ok(tries < 1000, message);
        await settle();
    }
}

/**
 * The app with a page that shows nothing but remembers what is written into it.
 * Pictures load at once and all look like a disc. `disk.isFull(key)` decides
 * whether storing fails, `files.read(text)` what is found in an SVG file.
 */
function openPage(stored = new Map()) {
    const written = [], loaded = [], dialogs = [], notices = [];
    const disk = { isFull: () => false }, files = { read: () => ({}) };
    const ink = disc(50, 50, 30);
    const pen = new Proxy({
        measureText: text => ({ width: 60 * text.length, actualBoundingBoxLeft: 0, actualBoundingBoxRight: 60 * text.length, actualBoundingBoxAscent: 70, actualBoundingBoxDescent: 0 }),
        getImageData: (left, top, width, height) => {
            const data = new Uint8ClampedArray(width * height * 4);
            for (let i = 0; i < width * height; i++) data[i * 4 + 3] = 255 * ink((i % width) * 100 / width, Math.floor(i / width) * 100 / height);
            return { width, height, data };
        }
    }, { get: (target, key) => target[key] || (() => {}), set: () => true });
    const write = (...items) => { written.push(...items.map(item => (typeof item === 'string' ? item : item.innerHTML))); };
    function element(tagName) {
        const listeners = [], found = new Map(), attributes = new Map();
        let markup = '';
        const self = {
            tagName: tagName.toUpperCase(), dataset: {}, style: { setProperty() {} }, value: '', open: false,
            classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
            get innerHTML() { return markup; },
            set innerHTML(value) { markup = value; written.push(value); },
            append: write, before: write, after: write, appendChild: write, prepend: write, replaceChildren: write, replaceWith: write,
            insertAdjacentHTML: (place, value) => written.push(value),
            setAttribute: (name, value) => attributes.set(name, value), removeAttribute: name => attributes.delete(name),
            getAttribute: name => attributes.get(name) ?? null,
            querySelector: selector => found.get(selector) || found.set(selector, element('div')).get(selector),
            querySelectorAll: () => [], contains: () => false, matches: () => false, closest: () => null,
            addEventListener: (type, run) => listeners.push({ type, run }), removeEventListener() {},
            fire: (type, event) => listeners.filter(item => item.type === type).forEach(({ run }) => run({ type, target: self, preventDefault() {}, ...event })),
            focus() {}, blur() {}, select() {}, click() {}, remove() {}, setPointerCapture() {},
            getBoundingClientRect: () => ({ left: 0, top: 0, width: 0, height: 0 }),
            getContext: () => pen, toDataURL: () => 'data:image/png;base64,',
            showModal() { self.open = true; dialogs.push(self); },
            close() { if (self.open) { self.open = false; self.fire('close'); } }
        };
        return self;
    }
    const app = loadApp({ globals: {
        document: {
            fonts: { load: async () => [], check: () => true }, body: element('body'), documentElement: element('html'), activeElement: null,
            createElement: element, getElementById: () => null, querySelector: () => null, addEventListener() {}, removeEventListener() {},
            querySelectorAll: selector => (selector === 'dialog[open]' ? dialogs.filter(dialog => dialog.open) : [])
        },
        localStorage: {
            getItem: key => stored.get(key) ?? null,
            setItem(key, value) { if (disk.isFull(key)) throw new Error('The quota has been exceeded.'); stored.set(key, String(value)); },
            removeItem: key => stored.delete(key)
        },
        removeEventListener() {}, matchMedia: () => ({ matches: false }), devicePixelRatio: 1,
        getComputedStyle: () => ({ getPropertyValue: () => '#ff9d00' }),
        ResizeObserver: class { observe() {} disconnect() {} }, Path2D: class {},
        DOMParser: class {
            parseFromString(text) {
                const { isBroken = false, attributes = {}, children = [] } = files.read(text), written = {};
                return { documentElement: {
                    ...svg('svg', { viewBox: '0 0 100 100', ...attributes }, children), namespaceURI: 'http://www.w3.org/2000/svg',
                    querySelector: () => (isBroken ? {} : null), setAttribute: (name, value) => { written[name] = value; }, text, written
                } };
            }
        },
        XMLSerializer: class { serializeToString({ text, written }) { return `${text}<!--${JSON.stringify(written)}-->`; } },
        Image: class {
            naturalWidth = 100; naturalHeight = 100;
            set src(url) { loaded.push(url); setTimeout(() => this.onload(), 0); }
        }
    } });
    const { context } = app;
    let shown = '';
    context.showNotice = (message, tone = 'info', action = null) => {
        shown = message;
        if (message) notices.push({ message, tone, action });
    };
    context._studioFlatten = async () => FLAT;
    return {
        app, context, stored, disk, files, written, loaded, notices,
        get studio() { return app.evaluate('_studio'); },
        get notice() { return notices.at(-1); },
        get shown() { return shown; },
        get dialogs() { return dialogs.filter(dialog => dialog.open); },
        shapes: () => plain(app.evaluate('_studio.drawing.shapes')),
        add: (kind, fields) => context._studioAddShapes([context.createStudioShape(kind, { x: 50, y: 50, w: 20, h: 20, ...fields })]),
        type: (field, value, isDone) => context._studioFieldChanged({ target: { type: field === 'text' ? 'text' : 'number', value, dataset: { field }, closest: () => null } }, isDone),
        importSvg: (text, name = 'disc.svg') => context._studioImportFile({ name, type: 'image/svg+xml', size: text.length, text: async () => text }),
        close: async () => { app.evaluate('_studio').dialog.close(); await settle(); }
    };
}

test('closing never claims that a drawing is stored when it is not', async () => {
    for (const isFull of [false, true]) {
        const page = openPage();
        page.disk.isFull = () => isFull;
        page.context.openStudio();
        page.add('rect');
        await page.importSvg('<svg/>');
        const before = page.shapes();
        assert.equal(before.length, 2);
        await page.close();
        assert.equal(page.stored.has(DRAFT), !isFull);
        assert.equal(/could not be stored/.test(page.notice.message), isFull);
        assert.equal(/is kept on this device/.test(page.notice.message), !isFull);

        page.notice.action.run();
        assert.deepEqual(page.shapes(), before, 'Continue brings everything back');
        const { drawing, pictures, history } = page.studio;
        const [group] = Object.keys(drawing.imports);
        assert.ok(pictures.has(group), 'with the picture, so its sliders still work');
        assert.ok(history.canUndo, 'and the steps to undo');
        assert.equal(page.context._studioWriteDraft(), !isFull);
    }
});

test('starting another drawing keeps the unfinished one', async () => {
    const page = openPage();
    const draw = async kind => { page.context.openStudio(); page.add(kind); await page.close(); };
    const kinds = target => [...target.context._studioDrafts()].map(draft => draft.drawing.shapes[0].kind);
    await draw('rect');
    await new Promise(resolve => setTimeout(resolve, 3));
    await draw('ellipse');
    assert.deepEqual(kinds(page), ['ellipse', 'rect']);
    const reloaded = openPage(page.stored);
    assert.deepEqual(kinds(reloaded), ['ellipse', 'rect'], 'after loading the page again too');

    // Going on with the older one swaps them, and saving it leaves the other.
    reloaded.context.openStudio({ draft: reloaded.context._studioDrafts()[1] });
    reloaded.add('polygon');
    assert.equal(reloaded.context._studioWriteDraft(), true);
    assert.deepEqual(kinds(reloaded), ['rect', 'ellipse']);
    assert.equal(reloaded.context._studioSave(FLAT, false), true);
    assert.deepEqual(kinds(reloaded), ['ellipse']);
    reloaded.context._studioForgetDraft(reloaded.context._studioDrafts()[0].id);
    assert.deepEqual([reloaded.stored.has(DRAFT), reloaded.stored.has(OLDER_DRAFT)], [false, false]);
});

test('Continue also works while another drawing is open, and keeps that one', async () => {
    const page = openPage();
    page.context.openStudio();
    page.add('rect');
    await page.close();
    const { action } = page.notice;
    page.context.openStudio();
    page.add('ellipse');
    action.run();
    await settle();
    assert.deepEqual([page.shapes()[0].kind, page.dialogs.length], ['rect', 1]);
    assert.ok([...page.context._studioDrafts()].some(draft => draft.drawing.shapes[0].kind === 'ellipse'));
});

test('a draft that cannot be stored costs no other draft', async () => {
    const page = openPage();
    const draw = async kind => {
        page.context.openStudio();
        page.add(kind);
        await page.close();
        await new Promise(resolve => setTimeout(resolve, 3));
    };
    await draw('rect');
    await draw('ellipse');
    const [first, older] = [page.stored.get(DRAFT), page.stored.get(OLDER_DRAFT)];
    page.disk.isFull = key => key === DRAFT;
    await draw('polygon');
    assert.match(page.notice.message, /could not be stored/);
    assert.deepEqual([page.stored.get(DRAFT), page.stored.get(OLDER_DRAFT)], [first, older]);
});

test('an icon that could not be saved stays open and stays a draft', async () => {
    const page = openPage();
    page.context.openStudio();
    page.add('rect');
    page.disk.isFull = key => key === 'infinitygrid_icons';
    assert.equal(page.context._studioSave(FLAT, false), false);
    assert.equal(page.app.state.icons.length, 0);
    assert.ok(page.studio.dialog.element.open && !page.studio.saved);
    assert.deepEqual(page.notices.map(notice => notice.tone), ['error']);
    await page.close();
    assert.ok(page.stored.has(DRAFT));

    page.disk.isFull = () => false;
    page.notice.action.run();
    assert.equal(page.context._studioSave(FLAT, false), true);
    assert.equal(page.app.state.icons.length, 1);
    assert.ok(!page.stored.has(DRAFT));
});

test('saving over an icon says which labels change, and can be undone', async () => {
    const page = openPage(), { context, app } = page;
    const icon = { filename: 'my_abcdef1.svg', name: 'Plug', group: 'Mine', path: 'M0 0L5 0L5 5Z', shapes: [{ kind: 'rect', x: 50, y: 50, w: 9, h: 9 }] };
    context.saveMyIcon(icon);
    const label = () => context.normalizeTag({ leftLayout: '1', rightLayout: '1', icons: [{ filename: icon.filename }], texts: ['M3'] });
    context.commitTags([label(), label(), context.normalizeTag({ texts: ['M4'] })]);
    const change = async () => {
        context.openStudio({ icon: icon.filename });
        page.add('ellipse');
        assert.equal(context._studioSave(FLAT, false), true);
        await page.close();
    };
    await change();
    assert.equal(page.notice.message, '“Plug” saved, also on 2 labels.');
    assert.equal(context.findMyIcon(icon.filename).path, 'M0 0L9 0L9 9Z');
    page.notice.action.run();
    assert.equal(context.findMyIcon(icon.filename).path, icon.path);
    assert.equal(JSON.parse(page.stored.get('infinitygrid_icons'))[0].path, icon.path);

    // A newer change is not thrown away.
    await change();
    const { action } = page.notice;
    context.saveMyIcon({ ...context.findMyIcon(icon.filename), name: 'Socket' });
    action.run();
    assert.equal(page.notice.tone, 'error');
    assert.equal(context.findMyIcon(icon.filename).name, 'Socket');
});

test('an uploaded SVG is only ever loaded as a picture, never written into the page', async () => {
    const page = openPage();
    page.context.openStudio();
    const evil = '<svg xmlns="http://www.w3.org/2000/svg" onload="stolen()"><script>stolen()</script></svg>';
    await page.importSvg(evil, '<img src=x onerror=stolen()>.svg');
    page.context._studioPaste({ target: {}, preventDefault() {}, clipboardData: { files: [], getData: () => evil } });
    await until(() => page.shapes().length === 2, 'both were read');
    assert.equal(page.loaded.length, 2);
    for (const url of page.loaded) assert.match(url, /^data:image\/svg\+xml/);
    const markup = page.written.join('\n');
    assert.ok(markup.includes('&lt;img src=x onerror=stolen()&gt;'), 'its name is shown');
    assert.ok(!markup.includes('<script') && !/<[^>]*stolen/.test(markup));
});

test('an SVG that is too much is not even loaded', async () => {
    const page = openPage();
    page.context.openStudio();
    page.files.read = () => ({ children: nested(6, id => svg('use', { href: `#${id}` })).children });
    await page.importSvg('<svg/>');
    assert.deepEqual([page.loaded.length, page.shapes().length, page.notice.tone], [0, 0, 'error']);
    assert.match(page.shown, /too complex/);
    page.files.read = () => ({});
    await page.importSvg('<svg/>');
    assert.deepEqual([page.shapes().length, page.shown], [1, ''], 'the next file is not blamed for it');
});

test('an SVG keeps its style without the size, and is repaired when it has to be', async () => {
    const page = openPage(), sent = () => decodeURIComponent(page.loaded.at(-1));
    page.context.openStudio();
    page.files.read = () => ({ attributes: { style: 'width:100%;fill-rule:evenodd;fill:none' } });
    await page.importSvg('<svg id="affinity"/>');
    assert.match(sent(), /"style":"fill-rule:evenodd;fill:none"/);
    assert.match(sent(), /<svg id="affinity"/, 'a file that can be read stays as it is');

    page.files.read = text => ({ isBroken: !text.includes('xmlns:xlink=') });
    await page.importSvg('<svg id="old"/>');
    assert.match(sent(), /<svg [^>]*xmlns:xlink="[^>]*id="old"/);
    assert.equal(page.shapes().length, 2);
    page.files.read = () => ({ isBroken: true });
    await page.importSvg('<svg/>');
    assert.match(page.notice.message, /damaged/);
});

test('swapping light and dark never empties a picture', async () => {
    const page = openPage(), { app, context } = page;
    context.openStudio();
    await page.importSvg('<svg/>'); // dark on nothing, so there is nothing light
    const before = page.shapes();
    app.evaluate('_studioActions.invert({ checked: true })');
    assert.deepEqual(page.shapes(), before);
    assert.equal(page.shown, 'Nothing would be left of this picture.');
    const [picture] = Object.values(page.studio.drawing.imports);
    assert.equal(picture.invert, false);
    assert.match(page.studio.panel.innerHTML, /type="checkbox"/);
    assert.doesNotMatch(page.studio.panel.innerHTML, /type="checkbox"[^>]*checked/);
});

test('a full drawing takes nothing more and says why', async () => {
    const page = openPage(), { context } = page;
    context.openStudio();
    context._studioAddShapes(Array.from({ length: 199 }, () => rect()));
    context._studioSelect([page.shapes()[0].id]);
    const before = page.notices.length;
    context._studioRepeat(6);
    assert.equal(page.shapes().length, 199);
    context._studioRepeat(2);
    assert.equal(page.shapes().length, 200, 'one more fits');
    for (const attempt of [() => page.add('rect'), () => context._studioDuplicate(), () => context._studioRepeat(3), () => context._studioSetTool('pen'), () => page.importSvg('<svg/>')]) {
        await attempt();
        assert.equal(page.shapes().length, 200);
        assert.equal(page.studio.tool, 'select');
    }
    const said = page.notices.slice(before).map(notice => notice.message);
    assert.deepEqual(said, Array(6).fill('An icon can have at most 200 shapes. Remove some first.'));

    await page.close();
    context.openStudio();
    context._studioAddShapes([context.shapeFromLoops('outline', [Array.from({ length: 1999 }, (_, i) => [i % 90, i % 70])])]);
    await page.importSvg('<svg/>');
    assert.match(page.notice.message, /^This drawing has no room for more detail/);
    assert.equal(page.shapes().length, 1);
});

test('text is in the draft while it is typed, and an emptied field keeps its value', () => {
    const page = openPage(), { context } = page;
    const draft = () => JSON.parse(page.stored.get(DRAFT)).shapes[0].text;
    context.openStudio();
    page.add('text', { text: 'Nuts' });
    page.type('text', 'Nuts M4', false);
    context._studioWriteDraft();
    assert.equal(draft(), 'Nuts M4');
    page.type('text', '', false);
    context._studioWriteDraft();
    assert.equal(draft(), 'Nuts');
    page.type('text', 'M3', true);
    page.type('w', '100', true);
    page.type('text', 'x'.repeat(24), true);
    const [{ w, h }] = page.shapes();
    near(w, 500, 1e-9, 'a long text stays small enough to be saved');
    page.type('w', '', true);
    assert.deepEqual(page.shapes().map(shape => [shape.w, shape.h]), [[w, h]]);
});

test('Enter while composing a word does not save', async () => {
    const page = openPage(), { context, app } = page;
    context.openStudio();
    page.add('rect');
    await context._studioOpenSave();
    const [, save] = page.dialogs;
    save.querySelector('[name="group"]').value = 'My icons';
    const name = { matches: () => true, value: 'ね' };
    save.fire('keydown', { key: 'Enter', isComposing: true, target: name });
    assert.equal(app.state.icons.length, 0);
    save.fire('keydown', { key: 'Enter', isComposing: false, target: name });
    assert.equal(app.state.icons.length, 1);
});

test('a group is chosen from those in use, and a new one needs a name', async () => {
    const page = openPage(), { context, app } = page;
    app.evaluate("ICONS_FILES = ['mechanical_nut_hex.svg']; rebuildIconCatalog()");
    const suggest = [];
    context.attachWordSuggestions = (container, options) => suggest.push(options);
    context.openStudio();
    page.add('rect');
    await context._studioOpenSave();
    const [, save] = page.dialogs, choice = save.querySelector('[name="group"]'), added = save.querySelector('[name="newGroup"]');
    const offered = [...page.written.join('').matchAll(/<option value="([^"]*)" ?(selected)?/g)].map(([, group, selected]) => [group, Boolean(selected)]);
    assert.ok(offered.some(([group, selected]) => group === 'My icons' && selected), 'chosen from the start');
    assert.ok(offered.some(([group, selected]) => group.startsWith('Fasteners') && !selected));

    choice.value = '+new';
    choice.fire('change');
    assert.equal(added.hidden, false);
    const press = action => save.fire('click', { target: { closest: () => ({ dataset: { action } }) } });
    save.contains = () => true;
    press('save');
    assert.match(page.notice.message, /^Give the new group a name/);
    assert.equal(app.state.icons.length, 0);
    added.value = ' Garden ';
    assert.equal(suggest[0].getGroup(), 'Garden');
    suggest[0].addWord('Hose ');
    assert.deepEqual([...suggest[0].getWords()], ['hose']);
    press('save');
    assert.deepEqual([app.state.icons[0].group, ...app.state.icons[0].tags], ['Garden', 'hose']);
});

test('the back button closes the studio and what is on top of it', async () => {
    const page = openPage();
    page.context.openStudio();
    page.add('rect');
    await page.context._studioOpenSave();
    assert.equal(page.dialogs.length, 2);
    page.app.listeners.get('window:hashchange')();
    await settle();
    assert.equal(page.dialogs.length, 0);
    assert.equal(page.studio, null);
    assert.ok(page.stored.has(DRAFT));
});

test('shortcuts work after using a switch or slider, and rows are found again', () => {
    const typing = (tagName, type) => studio._studioIsTyping({ tagName, type });
    assert.deepEqual([typing('INPUT', 'text'), typing('INPUT', 'number'), typing('SELECT'), typing('TEXTAREA')], [true, true, true, true]);
    assert.deepEqual([typing('INPUT', 'checkbox'), typing('INPUT', 'range'), typing('BUTTON'), typing('DIV')], [false, false, false, false]);
    assert.equal(studio._studioSelectorOf({ action: 'pick', ids: 's4 s5' }), '[data-action="pick"][data-ids="s4 s5"]');
    assert.equal(studio._studioSelectorOf({ action: 'sides', step: '-1' }), '[data-action="sides"][data-step="-1"]');
    assert.equal(studio._studioSelectorOf({ field: 'radius' }), '[data-field="radius"]');
});

test('the lines of the nozzle are switched with a button or N, and remembered with their size', async () => {
    const page = openPage(), { context, app } = page;
    const saved = () => { const { nozzle: size, nozzleLines } = JSON.parse(page.stored.get('infinitygrid_settings')); return [size, nozzleLines]; };
    const message = () => page.studio.dialog.element.querySelector('.studio-message').innerHTML;
    context.openStudio();
    page.add('ellipse');
    context._studioCheck();
    assert.equal(context._studioLines(), null, 'off at first');
    assert.equal(message(), '');

    assert.equal(context._studioPlainKey({ key: 'n', target: { matches: () => false } }), true);
    assert.equal(page.studio.dialog.element.querySelector('.studio-nozzle').hidden, false);
    assert.deepEqual(saved(), [0.4, true]);
    const lines = context._studioLines();
    assert.equal(lines.layers.length, 1);
    assert.equal(context._studioLines(), lines, 'not worked out again for the same drawing');
    assert.match(message(), /is-fine.*0\.4 mm nozzle/);

    app.evaluate("_studioActions.nozzle({ dataset: { nozzle: '0.8' } })");
    assert.deepEqual(saved(), [0.8, true]);
    assert.equal(context._studioLines().nozzle, 0.8);
    assert.match(message(), /0\.8 mm nozzle/);

    // On a slow device they wait until the change is done.
    app.evaluate('_studio.lines.time = 500');
    context._studioPreviewChange('place', shape => ({ ...shape, x: 40 }));
    assert.equal(context._studioLines(), null);
    context._studioCommit();
    assert.equal(context._studioLines().drawing, page.studio.drawing);

    context._studioPlainKey({ key: 'N', target: { matches: () => false } });
    assert.equal(context._studioLines(), null);
    assert.equal(message(), '');
    await page.close();
});

test('the print check goes by the chosen nozzle, also without its lines', () => {
    const page = openPage(new Map([['infinitygrid_settings', JSON.stringify({ nozzle: 0.6, nozzleLines: false })]])), { context, app } = page;
    const widths = [];
    context.findThinDetails = (ink, w, h, width) => { widths.push([w, width]); return { marks: new Uint8Array(w * h), spots: [{ gap: false, width: width / 2, x: w / 2, y: h / 2 }] }; };
    context._studioMarkColour = () => [255, 157, 0];
    context._studioHit = (point, reach, shapes) => shapes[0];
    app.evaluate('loadSettings()');
    context.openStudio();
    page.add('stroke', { loops: [[[-10, 0], [10, 0]]], thickness: 3 });
    context._studioCheck();
    const [[size, width]] = widths;
    near(width / size * (100 + 2 * (Math.ceil(0.6 / 0.093) + 2)), 0.6 / 0.093, 1e-6, 'in units of the canvas');
    assert.match(page.studio.dialog.element.querySelector('.studio-message').innerHTML, /thinner than 0\.6 mm/);
    context._studioThicken();
    near(page.shapes()[0].thickness, 3 + 0.6 / 0.093 / 2 + 0.4, 0.06, 'just wide enough for it');

    app.evaluate('state.settings.nozzle = 7');
    assert.equal(context._studioNozzle(), 0.4, 'an unknown size is the usual one');
});

test('every colour has lines of its own', () => {
    const page = openPage(), { context } = page, painted = [];
    context.openStudio();
    page.add('rect');
    page.add('rect', { cut: true });
    page.add('rect', { color: '#d62828' });
    const raster = context._studioRaster;
    context._studioRaster = (shapes, px) => { painted.push(plain(shapes.map(shape => shape.cut))); return raster(shapes, px); };
    const layers = context._studioTraceLines(page.studio.drawing.shapes, 4.3);
    assert.deepEqual(plain(layers.map(({ color }) => color ?? null)), [null, '#d62828']);
    assert.deepEqual(painted, [[false, true, true], [true, true, false]], 'what lies over a colour takes that part away');
});

// ---------- Colours ----------
const RED = '#d62828', BLUE = '#1f6fd1', GREEN = '#2e9e4f', YELLOW = '#ffd000', WHITE = '#ffffff';
const colorsOf = page => page.shapes().map(shape => shape.color ?? null);

test('colours are stored with the shapes, and only good ones are read', () => {
    const read = item => plain(studio.normalizeStudioShapes([{ kind: 'rect', x: 50, y: 50, w: 9, h: 9, ...item }]))[0].color ?? null;
    assert.equal(read({ color: '#D62828' }), RED);
    for (const color of [undefined, null, 5, 'red', '#fff', '#d62828;x', ['#d62828']]) assert.equal(read({ color }), null, String(color));
    assert.equal(read({ color: RED, cut: true }), null, 'a hole has no colour');
    const five = [RED, BLUE, YELLOW, WHITE, '#d63030', RED].map(color => rect({ color }));
    const kept = studio.normalizeStudioShapes(plain(studio.packStudioShapes(five)));
    assert.deepEqual(plain(kept.map(shape => shape.color)), [RED, BLUE, YELLOW, WHITE, RED, RED], 'a fifth colour becomes the closest one');
    assert.deepEqual(plain(studio.packStudioShapes(kept)), plain(studio.packStudioShapes(studio.normalizeStudioShapes(studio.packStudioShapes(kept)))));
    assert.equal('color' in studio.packStudioShapes([rect()])[0], false);
});

test('the pen keeps its size and colour, and stays in hand', () => {
    const page = openPage(), { context } = page;
    context.openStudio();
    context._studioSetTool('pen');
    context._studioSetSize(10);
    context._studioSetColor(RED);
    const stroke = y => {
        const gesture = context._studioPenGesture([10, y]);
        for (let x = 12; x < 60; x += 2) gesture.move([x, y], {});
        gesture.end(true);
    };
    stroke(20);
    stroke(40);
    assert.deepEqual(page.shapes().map(shape => [shape.kind, shape.thickness, shape.color]), [['stroke', 10, RED], ['stroke', 10, RED]]);
    assert.equal(page.studio.tool, 'pen');
    context._studioPenGesture([50, 80]).end(false);
    assert.deepEqual(page.shapes().at(-1).w, 10, 'a tap is a dot as large as the pen');

    // The next tool takes the colour, a line also the size.
    context._studioSetTool('line');
    context._studioDrawGesture([10, 60]).end(false);
    context._studioSetTool('rect');
    context._studioSetCut(true);
    context._studioDrawGesture([50, 50]).end(false);
    const [line, hole] = page.shapes().slice(-2);
    assert.deepEqual([line.thickness, line.color, page.studio.tool], [10, RED, 'select']);
    assert.deepEqual([hole.cut, 'color' in hole], [true, false]);
    context._studioSetTool('ellipse');
    context._studioSetColor(null);
    context._studioDrawGesture([50, 50]).end(false);
    assert.equal('color' in page.shapes().at(-1), false);
});

test('a colour goes to the solid shapes of a selection, or fills its holes', () => {
    const page = openPage(), { context } = page;
    context.openStudio();
    page.add('rect');
    page.add('ellipse', { cut: true });
    const [solid, hole] = page.shapes().map(shape => shape.id);
    context._studioSelect([solid, hole]);
    context._studioSetColor(RED);
    assert.deepEqual(page.shapes().map(shape => [shape.cut, shape.color ?? null]), [[false, RED], [true, null]]);
    context._studioSelect([hole]);
    context._studioSetColor(BLUE);
    assert.deepEqual(page.shapes().map(shape => [shape.cut, shape.color]), [[false, RED], [false, BLUE]]);
    context._studioSetCut(true);
    assert.deepEqual(colorsOf(page), [RED, null]);
    context._studioTravel('undo');
    context._studioTravel('undo');
    assert.deepEqual(page.shapes().map(shape => [shape.cut, shape.color ?? null]), [[false, RED], [true, null]]);
});

test('every change to a shape keeps its colour, and so does the draft', async () => {
    const page = openPage(), { context } = page;
    context.openStudio();
    context._studioAddShapes([context.shapeFromLoops('outline', [[[10, 10], [30, 10], [20, 11], [30, 30]]], { color: RED }), rect({ x: 20, y: 80, color: BLUE })]);
    for (const change of [
        () => context._studioDuplicate(), () => context._studioFlip('x'), () => context._studioGroup(), () => context._studioCentre(),
        () => context._studioRestack(-1), () => context._studioUngroup(), () => context._studioSelect([page.shapes()[0].id]),
        () => context._studioMirrorCopy(), () => context._studioRepeat(3), () => context._studioSimplify(60)
    ]) {
        change();
        assert.ok(colorsOf(page).every(Boolean), String(change));
    }
    page.app.evaluate("_studio.spots = [{ gap: false, width: 1, point: [50, 50] }]");
    context._studioThicken();
    assert.ok(colorsOf(page).every(Boolean));
    const before = colorsOf(page);
    await page.close();
    const reloaded = openPage(page.stored);
    reloaded.context.openStudio({ draft: reloaded.context._studioDrafts()[0] });
    assert.deepEqual(colorsOf(reloaded), before);
});

test('a fifth colour is refused kindly, with the closest one on offer', () => {
    const page = openPage(), { context } = page;
    context.openStudio();
    for (const color of [RED, BLUE, YELLOW, WHITE]) page.add('rect', { color });
    page.add('rect');
    const count = page.notices.length;
    context._studioSetColor('#ff3020');
    assert.equal(page.notices.length, count + 1);
    assert.match(page.notice.message, /4 extra colours/);
    assert.equal(page.notice.action.label, 'Use red');
    assert.deepEqual(colorsOf(page), [RED, BLUE, YELLOW, WHITE, null]);
    page.notice.action.run();
    assert.equal(colorsOf(page).at(-1), RED);
    // Recolouring the only shape of a colour makes room for another.
    context._studioSelect([page.shapes()[1].id]);
    context._studioSetColor(GREEN);
    assert.deepEqual(colorsOf(page), [RED, GREEN, YELLOW, WHITE, RED]);

    context._studioSetTool('pen');
    context._studioSetColor(BLUE);
    assert.equal(page.studio.brush.color, null);
    context._studioSetColor(GREEN);
    assert.equal(page.studio.brush.color, GREEN);
    page.add('rect', { color: '#7b3fb5' });
    assert.equal(new Set(colorsOf(page)).size, 4, 'also for what is added from elsewhere');
});

test('a colour that is being tried in the colour window is one step', () => {
    const page = openPage(), { context } = page;
    context.openStudio();
    page.add('rect');
    for (const value of ['#111111', '#222222', '#333333']) {
        page.type('color', value, false);
        assert.deepEqual(colorsOf(page), [value]);
    }
    page.type('color', '#444444', true);
    assert.deepEqual(colorsOf(page), ['#444444']);
    context._studioTravel('undo');
    assert.deepEqual(colorsOf(page), [null]);
});

test('a drawing is saved as all its ink and the areas in other colours, which never overlap', async () => {
    const { context } = loadApp();
    context.ensureTextFontLoaded = async () => {};
    // Upright rectangles are all this can paint.
    context._studioRaster = (shapes, px) => {
        const size = 100 * px, data = new Uint8ClampedArray(size * size * 4);
        for (const { x, y, w, h, cut } of shapes) {
            for (let py = Math.round((y - h / 2) * px); py < (y + h / 2) * px; py++) {
                for (let i = Math.round((x - w / 2) * px); i < (x + w / 2) * px; i++) data[(py * size + i) * 4 + 3] = cut ? 0 : 255;
            }
        }
        return { width: size, getContext: () => ({ getImageData: () => ({ data }) }) };
    };
    const areaOf = path => path.split('Z').filter(Boolean)
        .reduce((sum, loop) => sum + context.signedArea(loop.slice(1).split('L').map(point => point.split(' ').map(Number))), 0);
    const { path, colors } = await context._studioFlatten([
        rect({ x: 30, y: 50, w: 40, h: 40, color: RED }), rect({ x: 50, y: 50, w: 40, h: 20, color: BLUE }),
        rect({ x: 60, y: 50, w: 10, h: 10 }), rect({ x: 20, y: 50, w: 10, h: 10, cut: true }), rect({ x: 60, y: 50, w: 4, h: 4, color: GREEN }), rect({ x: 60, y: 50, w: 10, h: 10 })
    ]);
    near(areaOf(path), 1600 + 400 - 100, 5, 'all ink');
    assert.deepEqual(plain(colors.map(({ color }) => color)), [RED, BLUE], 'a colour that is covered is left out');
    near(areaOf(colors[0].path), 1600 - 400 - 100, 5, 'red without what lies over it');
    near(areaOf(colors[1].path), 800 - 100, 5, 'blue');
    assert.ok(colors.every(area => context.isValidIconPath(area.path)));
    assert.deepEqual(plain((await context._studioFlatten([rect()])).colors), []);
});

/** A picture painted with [tone, [red, green, blue]] pairs, one over the other. */
function paintColors(layers, { px = 6, paper = null } = {}) {
    const size = 100 * px, data = new Uint8ClampedArray(size * size * 4);
    for (let i = 0; i < size * size; i++) {
        const mixed = paper ? [...paper, 1] : [0, 0, 0, 0];
        for (const [tone, color] of layers) {
            let covered = 0;
            for (const [dx, dy] of [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]]) covered += tone((i % size + dx) / px, (Math.floor(i / size) + dy) / px) / 4;
            const alpha = covered + mixed[3] * (1 - covered);
            for (let c = 0; c < 3; c++) if (alpha) mixed[c] = (color[c] * covered + mixed[c] * mixed[3] * (1 - covered)) / alpha;
            mixed[3] = alpha;
        }
        data.set([mixed[0], mixed[1], mixed[2], mixed[3] * 255], i * 4);
    }
    return { width: size, height: size, data };
}

test('the colours of a drawing are found, without its paper and the mixtures between them', () => {
    const lamp = [[disc(50, 50, 40), [35, 31, 32]], [disc(50, 50, 34), [255, 204, 77]], [box(45, 40, 55, 60), [221, 34, 34]], [box(46, 45, 54, 50), [214, 44, 40]]];
    for (const paper of [null, [255, 255, 255]]) {
        const image = paintColors(lamp, { paper }), found = studio.readPictureColors(image, { same: 60, black: 100 });
        assert.deepEqual(plain(found.colors), ['#ffcc4d', null, '#dd2222']);
        const shares = [1, 2, 3].map(index => found.owner.filter(value => value === index).length / 36);
        near(shares[0], Math.PI * 34 ** 2 - 200, 15, 'yellow');
        near(shares[1], Math.PI * (40 ** 2 - 34 ** 2), 15, 'the outline');
        near(shares[2], 200, 6, 'red');
    }
    const exact = studio.readPictureColors(paintColors([[box(0, 0, 40, 100), [0, 0, 0]], [box(50, 0, 90, 100), [26, 26, 26]]]), { same: 1, black: 1 });
    assert.deepEqual(plain(exact.colors).sort(), ['#1a1a1a', null].sort(), 'black filament is not the label colour');
    assert.deepEqual(plain(studio.readPictureColors(paintColors([]), { same: 60, black: 100 }).colors), []);
});

test('a picture that keeps its colours is placed by all of them, also the light ones', async () => {
    const image = paintColors([[disc(50, 50, 45), [255, 204, 77]], [box(30, 30, 70, 50), [221, 34, 34]], [box(30, 60, 70, 70), [0, 0, 0]]]);
    const page = openPage(), { context } = page;
    const picture = { ...context.readPicture(image), colors: context.readPictureColors(image, { same: 60, black: 100 }) };
    context._studioReadSvg = async () => ({ picture, isDrawing: true });
    context.openStudio();
    await page.importSvg('<svg/>');
    const place = () => { const { left, top, right, bottom } = context.joinBounds(page.shapes()); return [left, top, right, bottom].map(Math.round); };
    const black = place();
    assert.deepEqual(colorsOf(page), [null, null], 'yellow is too light to be ink');
    page.notice.action.run();
    assert.deepEqual(colorsOf(page), ['#ffcc4d', '#dd2222', null]);
    assert.deepEqual(place(), [5, 5, 95, 95], 'nothing is cut off');
    const [{ group }] = page.shapes();
    context._studioKeepColors(group, false);
    assert.deepEqual([place(), colorsOf(page)], [black, [null, null]]);
});

test('the parts of a picture in several colours reach under one another', () => {
    const image = paintColors([[box(10, 10, 90, 90), [0, 0, 255]], [box(40, 40, 60, 60), [255, 0, 0]]]);
    const picture = { ...studio.readPicture(image), colors: studio.readPictureColors(image, { same: 60, black: 100 }) };
    const settings = { invert: false, threshold: 0.5, speck: 0.5, detail: 0.25, matrix: null, whole: true };
    const traced = studio.getPictureLayers(picture).map(({ color, picture: layer }) => [color, plain(studio.tracePicture(layer, settings).parts)]);
    assert.deepEqual(plain(traced.map(([color, parts]) => [color, parts.map(part => part.length)])), [['#0000ff', [2]], ['#ff0000', [1]]]);
    const { left: hole } = studio.boundsOfPoints(traced[0][1][0][1]), { left: top } = studio.boundsOfPoints(traced[1][1][0][0]);
    near(top, 40, 0.2, 'the red square');
    assert.ok(hole > top + 0.4 && hole < top + 1.5, `the hole under it is smaller: ${hole}`);
});
