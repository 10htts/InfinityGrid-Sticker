const assert = require('node:assert/strict');
const test = require('node:test');
const { loadApp } = require('./frontend-harness.cjs');

function label(overrides = {}) {
    return {
        size: '1u',
        leftLayout: '1',
        rightLayout: '2',
        icons: [null, null],
        texts: ['First', 'Second'],
        iconSize: 100,
        textSize: 100,
        textAlign: 'center',
        ...overrides
    };
}

function textElements(svg) {
    return [...svg.matchAll(/<text\b([^>]*)>([^<]*)<\/text>/g)].map(([, attributes, text]) => ({
        text,
        x: Number(attributes.match(/\bx="([^"]+)"/)[1]),
        y: Number(attributes.match(/\by="([^"]+)"/)[1]),
        size: Number(attributes.match(/\bfont-size="([^"]+)"/)[1]),
        attributes
    }));
}

/** Click areas of a label in percent, as the workbench places them. */
function zonesOf(app, tag) {
    const { width, height } = app.context.getLabelSize(tag);
    return app.context.layoutLabel(tag).map(({ type, index, section, zone }) => ({
        type, index, section,
        left: zone.x / width * 100, top: zone.y / height * 100,
        width: zone.w / width * 100, height: zone.h / height * 100
    }));
}

test('every offered layout exports and exposes each configured text slot at all sizes', async () => {
    const app = loadApp();
    for (const size of ['0.3u', '0.5u', '1u', '2u', '3u', 'custom']) {
        for (const leftLayout of ['0', '1', '1t', '2h', '2v', '2t']) {
            for (const rightLayout of ['0', '1', '2', '2c']) {
                for (const textSize of [10, 50, 100]) {
                    const tag = label({ size, leftLayout, rightLayout, textSize });
                    const caseName = `${size}/${leftLayout}/${rightLayout}/${textSize}%`;
                    const lines = Number(rightLayout[0]);
                    const zones = zonesOf(app, tag);
                    const textZones = zones.filter(zone => zone.type === 'text');
                    const text = textElements(await app.context.generateSVGString(tag));
                    assert.equal(textZones.length, lines, `${caseName}: editable text slots`);
                    assert.equal(text.length, lines, `${caseName}: exported text lines`);
                    for (const zone of zones) {
                        assert.ok(zone.left >= 0 && zone.top >= 0, `${caseName}: zone starts inside label`);
                        assert.ok(zone.width > 0 && zone.height > 0, `${caseName}: zone has positive area`);
                        assert.ok(zone.left + zone.width <= 100.000001, `${caseName}: zone fits width`);
                        assert.ok(zone.top + zone.height <= 100.000001, `${caseName}: zone fits height`);
                    }
                    textZones.forEach((zone, index) => {
                        assert.equal(zone.index, index, `${caseName}: sequential slot index`);
                        assert.equal(text[index].text, tag.texts[index], `${caseName}: correct line content`);
                        const centerPercent = text[index].y / 10.5 * 100;
                        assert.ok(centerPercent > zone.top && centerPercent < zone.top + zone.height,
                            `${caseName}: line ${index + 1} stays in its editable zone`);
                    });
                }
            }
        }
    }
});

test('two-line text stays centered in fixed rows when text size changes', async () => {
    const app = loadApp();
    for (const leftLayout of ['0', '1', '2h', '2v', '2t']) {
        for (const textAlign of ['left', 'center']) {
            const variants = [];
            for (const textSize of [10, 50, 100]) {
                variants.push(textElements(await app.context.generateSVGString(label({ leftLayout, textAlign, textSize }))));
            }
            variants.forEach(lines => assert.equal(lines.length, 2, `${leftLayout}/${textAlign}: both rows exported`));
            for (let row = 0; row < 2; row++) {
                assert.equal(variants[0][row].y, variants[2][row].y, `${leftLayout}/${textAlign}: 10% row center`);
                assert.equal(variants[1][row].y, variants[2][row].y, `${leftLayout}/${textAlign}: 50% row center`);
                assert.ok(variants[0][row].size < variants[1][row].size, `${leftLayout}/${textAlign}: 10% shrinks text`);
                assert.ok(variants[1][row].size <= variants[2][row].size, `${leftLayout}/${textAlign}: 50% fits text`);
            }
            if (leftLayout !== '2t') {
                assert.ok(Math.abs(variants[0][0].y + variants[0][1].y - 10.5) < 1e-9,
                    `${leftLayout}/${textAlign}: rows remain symmetric around label center`);
            }
        }
    }
});

test('two top icons preserve a populated second text line when the first is empty', async () => {
    const app = loadApp();
    const text = textElements(await app.context.generateSVGString(label({ leftLayout: '2t', texts: ['', 'Second'] })));
    assert.equal(text.length, 1);
    assert.equal(text[0].text, 'Second');
    assert.ok(text[0].y > 10.5 * 0.75, 'second line remains in the bottom text slot');
});

test('SVG text honors content color, and geometry export forces black on white', async () => {
    const app = loadApp();
    const tag = label({ contentColor: '#ff3366', backgroundColor: '#123456' });
    const display = await app.context.generateSVGString(tag);
    assert.match(display, /<rect\b[^>]*fill="#123456"/);
    for (const text of textElements(display)) {
        assert.match(text.attributes, /\bfill="#ff3366"/);
        assert.match(text.attributes, /\bstroke="#ff3366"/);
    }
    const geometry = await app.context.generateSVGString(tag, true);
    assert.match(geometry, /<rect\b[^>]*fill="white"/);
    for (const text of textElements(geometry)) {
        assert.match(text.attributes, /\bfill="black"/);
        assert.match(text.attributes, /\bstroke="black"/);
    }
});

test('print warnings appear only when text or icons get too small', () => {
    const app = loadApp();
    const warn = overrides => app.context.getPrintWarnings(label(overrides)).length;
    assert.equal(warn({ rightLayout: '1', texts: ['M3x8', ''] }), 0);
    assert.equal(warn({ rightLayout: '2', texts: ['M3x8', 'Socket'] }), 0);
    assert.equal(warn({ rightLayout: '1', texts: ['A very long text that has to shrink a lot to fit', ''] }), 1);
    assert.equal(warn({ rightLayout: '1', texts: ['M3', ''], iconSize: 20, icons: [{ filename: 'a_b.svg' }, null] }), 1);
});

test('compartments share the label width and keep their own content', async () => {
    const app = loadApp();
    const cell = { leftLayout: '0', rightLayout: '1', icons: [null, null], textAlign: 'center', iconSize: 100, textSize: 100 };
    const tag = app.context.normalizeTag(label({
        size: '2u', leftLayout: '0', rightLayout: '1', texts: ['M3', ''],
        sections: [{ ...cell, texts: ['M4', ''] }, { ...cell, texts: ['M5', ''] }]
    }));
    const lines = textElements(await app.context.generateSVGString(tag));
    assert.deepEqual(lines.map(line => line.text), ['M3', 'M4', 'M5']);
    lines.forEach((line, i) => assert.ok(Math.abs(line.x - 76.5 / 3 * (i + 0.5)) < 1e-9, 'text is centred in its compartment'));
    const slots = app.context.layoutLabel(tag);
    assert.deepEqual([...slots.map(slot => slot.section)], [0, 1, 2]);
    assert.equal(tag.name, 'M3 / M4 / M5');
});

test('slots never overlap or leave the label, however narrow it is', () => {
    const app = loadApp();
    for (const size of ['0.3u', '0.5u', '1u', '3u']) {
        for (const leftLayout of ['0', '1', '1t', '2h', '2v', '2t']) {
            for (const rightLayout of ['0', '1', '2', '2c']) {
                const tag = label({ size, leftLayout, rightLayout });
                const { width, height } = app.context.getLabelSize(tag);
                const slots = app.context.layoutLabel(tag);
                for (const a of slots) {
                    assert.ok(a.w > 1 && a.h > 1, `${size}/${leftLayout}/${rightLayout}: usable slot`);
                    assert.ok(a.x >= 0 && a.y >= 0 && a.x + a.w <= width + 1e-9 && a.y + a.h <= height + 1e-9, `${size}/${leftLayout}/${rightLayout}: inside`);
                    for (const b of slots) {
                        if (a === b) continue;
                        const apart = a.x + a.w <= b.x + 1e-9 || b.x + b.w <= a.x + 1e-9 || a.y + a.h <= b.y + 1e-9 || b.y + b.h <= a.y + 1e-9;
                        assert.ok(apart, `${size}/${leftLayout}/${rightLayout}: ${a.type}${a.index} and ${b.type}${b.index} overlap`);
                    }
                }
            }
        }
    }
});

test('a real-size screw keeps its size while the drive picture beside it shrinks', () => {
    const app = loadApp();
    const screw = 'gen_screw_socket_300_800.svg';
    const natural = app.context.getIconNaturalSize(screw);
    const slots = app.context.layoutLabel(label({
        leftLayout: '2h', rightLayout: '1', texts: ['M3x8', ''],
        icons: [{ filename: screw }, { filename: 'mechanical_screw_drive_hex.svg' }]
    }));
    assert.ok(Math.abs(slots[0].w - natural.width) < 1e-9 && Math.abs(slots[0].h - natural.height) < 1e-9);
    assert.ok(slots[1].w >= 9.3 * 0.6 - 1e-9 && slots[1].w < 9.3, 'the drive picture gives way first');
    assert.ok(slots[2].w >= 34.5 * 0.4 - 1e-9, 'the text keeps its share');
});

// ---------- Icons with several colours ----------
const rectangle = (left, top, right, bottom) => `M${left} ${top}L${right} ${top}L${right} ${bottom}L${left} ${bottom}Z`;

/** Reads what buildIconSvg() writes. */
class IconParser {
    parseFromString(text) {
        let paths = [...text.matchAll(/<path ([^>]*)\/>/g)].map(([, markup]) => {
            const attributes = new Map([...markup.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, name, value]) => [name, value]));
            const path = {
                getAttribute: name => attributes.get(name) ?? null, setAttribute: (name, value) => attributes.set(name, value),
                remove: () => { paths = paths.filter(other => other !== path); },
                toString: () => `<path ${[...attributes].map(([name, value]) => `${name}="${value}"`).join(' ')}/>`
            };
            return path;
        });
        return { querySelector: () => ({
            getAttribute: () => '0 0 100 100', get innerHTML() { return paths.join(''); },
            querySelector: () => paths[0], querySelectorAll: () => paths.filter(path => path.getAttribute('data-color') !== null)
        }) };
    }
}

/** The outlines of the icons in a label's SVG, in millimetres. */
function placedOutlines(svg) {
    return [...svg.matchAll(/<svg x="([^"]+)" y="([^"]+)" width="([^"]+)" height="([^"]+)"[^>]*>(.*?)<\/svg>/g)].flatMap(([, ...parts]) => {
        const [x, y, w, h] = parts.slice(0, 4).map(Number), scale = Math.min(w, h) / 100;
        return [...parts[4].matchAll(/<path [^>]*\bd="([^"]*)"/g)].map(([, d]) => d.split('Z').filter(Boolean).map(loop =>
            loop.slice(1).split('L').map(point => point.split(' ').map(Number))
                .map(([px, py]) => [x + w / 2 + (px - 50) * scale, y + h / 2 + (py - 50) * scale])));
    });
}

/** An app whose labels are painted without a browser: only icons made of straight lines. */
function colorApp(...icons) {
    const app = loadApp({ globals: { DOMParser: IconParser } });
    const { context } = app;
    context.getIconSource = async filename => context.getLocalIconSvg(filename);
    context.svgToImageData = async (svg, widthMM, heightMM, px) => {
        const width = Math.floor(widthMM * px), height = Math.floor(heightMM * px), data = new Uint8ClampedArray(width * height * 4).fill(255);
        const outlines = placedOutlines(svg);
        for (let i = 0; i < width * height; i++) {
            const point = [(i % width + 0.5) / px, (Math.floor(i / width) + 0.5) / px];
            const isInk = outlines.some(loops => loops.filter(loop => context.pointInLoop(point, loop)).length % 2 === 1);
            if (isInk) data.set([0, 0, 0], i * 4);
        }
        return { width, height, data };
    };
    icons.forEach((fields, index) => context.saveMyIcon({ filename: `my_icon000${index}.svg`, name: 'Icon', group: 'Mine', ...fields }));
    const filenames = icons.map((_, index) => ({ filename: `my_icon000${index}.svg` }));
    app.label = extra => context.normalizeTag({ leftLayout: icons.length > 1 ? '2h' : '1', rightLayout: '0', icons: filenames, texts: ['', ''], ...extra });
    app.traced = extra => context.traceLabel(app.label(extra));
    app.areas = traced => JSON.parse(JSON.stringify(traced.parts.map(({ color, shapes }) => [color, shapes.reduce((sum, { outer, holes }) =>
        sum + [outer, ...holes].reduce((area, loop) => area + context.signedArea(loop), 0), 0)])));
    return app;
}

const SQUARE = rectangle(10, 10, 90, 90);

test('an icon is tinted in the label colour, and its coloured areas are not', async () => {
    const colors = [{ color: '#ff8800', path: rectangle(10, 10, 50, 90) }];
    const app = colorApp({ path: SQUARE, colors }, { path: SQUARE, colors });
    const svg = await app.context.generateSVGString(app.label({ contentColor: '#ffffff', backgroundColor: '#000000' }));
    const tinted = [...svg.matchAll(/<g filter="url\(#([^)]+)\)">(.*?)<\/g>/gs)];
    assert.equal(tinted.length, 2);
    for (const [, id, inside] of tinted) {
        assert.equal(svg.split(`id="${id}"`).length, 2, 'every filter has its own name');
        assert.ok(!inside.includes('#ff8800'));
        assert.ok(inside.includes(`d="${SQUARE}${colors[0].path}"`), 'the ink ends where the colour begins');
    }
    assert.equal(svg.replace(/<g .*?<\/g>/gs, '').split('fill="#ff8800"').length, 3);

    const black = await app.context.generateSVGString(app.label({ contentColor: '#ffffff' }), true);
    assert.ok(!black.includes('#ff8800') && !black.includes(colors[0].path));
    assert.equal(black.split(`d="${SQUARE}"`).length, 3, 'printing in one colour gets all ink');
});

test('a label is traced colour by colour, without overlaps and with the same colour together', async () => {
    const half = color => ({ path: SQUARE, colors: [{ color, path: rectangle(10, 10, 50, 90) }] });
    const app = colorApp(half('#ff8800'), half('#ff8800'));
    const traced = await app.traced();
    assert.deepEqual([traced.width, traced.height], [34.5, 10.5]);
    const [own, orange, ...others] = app.areas(traced);
    assert.deepEqual([own[0], orange[0], others.length], [null, '#FF8800', 0]);
    assert.equal(traced.parts[1].shapes.length, 2);
    assert.ok(own[1] > 5 && Math.abs(own[1] - orange[1]) < 0.05, `${own[1]} and ${orange[1]}`);
    const [[, all]] = app.areas(await colorApp({ path: SQUARE }, { path: SQUARE }).traced());
    assert.ok(Math.abs(own[1] + orange[1] - all) < 0.05, `together they are all ink, ${all}`);
    for (const { shapes } of traced.parts) {
        for (const { outer, holes } of shapes) {
            assert.ok(app.context.signedArea(outer) > 0 && holes.every(hole => app.context.signedArea(hole) < 0));
        }
    }
    const [same, ...none] = app.areas(await app.traced({ contentColor: '#ff8800' }));
    assert.deepEqual([same[0], none.length], [null, 0], 'the label colour itself is no extra colour');
});

test('an icon that is coloured all over leaves nothing in the label colour, not even hairlines', async () => {
    // The outlines of an icon and of its colours are simplified apart from each other.
    const app = colorApp({ path: SQUARE, colors: [{ color: '#ff8800', path: rectangle(10.15, 10.1, 50, 89.85) }, { color: '#0088ff', path: rectangle(50.2, 10, 89.8, 90) }] });
    const traced = await app.traced();
    assert.deepEqual(app.areas(traced).map(([color]) => color), [null, '#FF8800', '#0088FF']);
    assert.equal(traced.parts[0].shapes.length, 0);
    const line = colorApp({ path: SQUARE, colors: [{ color: '#ff8800', path: rectangle(10, 10, 90, 85) }] });
    assert.equal((await line.traced()).parts[0].shapes.length, 1, 'a real line stays');
    await assert.rejects(app.traced({ icons: [null] }), /This label is empty/);
});

test('ink never runs into the latches of a Pred label', async () => {
    const wide = rectangle(0, 0, 100, 100);
    for (const colors of [undefined, [{ color: '#ff8800', path: wide }]]) {
        const app = colorApp({ path: wide, colors });
        const size = { size: 'custom', customWidth: 10, customHeight: 11 };
        const inHole = traced => {
            const { width, height } = traced, found = [];
            for (const x of [-0.15, width + 0.15]) {
                for (let angle = 0; angle < 360; angle += 5) {
                    const point = [x + 0.8 * Math.cos(angle * Math.PI / 180), height / 2 + 0.8 * Math.sin(angle * Math.PI / 180)];
                    if (traced.parts.some(({ shapes }) => shapes.some(({ outer }) => app.context.pointInLoop(point, outer)))) found.push(point);
                }
            }
            return found.length;
        };
        assert.ok(inHole(await app.traced({ ...size, labelShape: 'classic' })) > 0, 'other labels have ink there');
        assert.equal(inHole(await app.traced({ ...size, labelShape: 'pred' })), 0);
    }
});

test('a colour that is nearly the plate colour is pointed out', () => {
    const app = colorApp({ path: SQUARE, colors: [{ color: '#1a1a1a', path: rectangle(10, 10, 50, 90) }] });
    const { isHardToSee, getPrintWarnings } = app.context;
    const dark = app.label({ backgroundColor: '#000000', contentColor: '#ffffff' }), light = app.label({ backgroundColor: '#ffffff', contentColor: '#0000ff' });
    assert.deepEqual([isHardToSee(dark), isHardToSee(light)], [true, false]);
    assert.match(getPrintWarnings(dark).join(), /almost the same as the plate/);
    assert.deepEqual([...getPrintWarnings(light)], []);
    app.state.settings.colours = 'two';
    assert.deepEqual([...getPrintWarnings(dark)], [], 'then it prints in the label colour');
    assert.equal(isHardToSee(app.label({ backgroundColor: '#000000', contentColor: '#ffffff', leftLayout: '0', rightLayout: '1' })), false, 'an icon that is not shown does not count');
});

test('splitting colours looks only around the area and changes nothing else', () => {
    const { context } = loadApp();
    const w = 60, h = 50;
    const random = (seed => () => (seed = seed * 16807 % 2147483647) / 2147483647)(7);
    // As it is done for the whole picture, one step after the other.
    const spread = (source, pick) => source.map((_, i) => {
        const near = [];
        for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) {
            const column = i % w + x, row = Math.floor(i / w) + y;
            if (column >= 0 && column < w && row >= 0 && row < h) near.push(source[row * w + column]);
        }
        return pick(...near);
    });
    for (const [left, top, right, bottom] of [[20, 15, 35, 30], [0, 0, 8, 9], [50, 40, 60, 50], [0, 0, 60, 50], [5, 5, 5, 5]]) {
        const ink = Float32Array.from({ length: w * h }, () => (random() < 0.6 ? 1 : random()));
        const area = Float32Array.from({ length: w * h }, (_, i) => {
            const x = i % w, y = Math.floor(i / w);
            return x >= left && x < right && y >= top && y < bottom ? random() : 1e-16;
        });
        const near = spread(area, Math.max), rest = ink.map((value, i) => value - Math.min(value, area[i]));
        const wide = spread(spread(rest, Math.min), Math.max);
        const expected = wide.map((value, i) => Math.max(value, rest[i] - near[i]));
        const split = { ink: { field: ink.slice(), w, h }, area: { field: area.slice(), w, h } };
        context.splitField(split.ink, split.area);
        expected.forEach((value, i) => {
            assert.ok(Math.abs(split.ink.field[i] - value) < 1e-6);
            assert.ok(Math.abs(split.ink.field[i] + split.area.field[i] - ink[i]) < 1e-6);
        });
    }
});

test('a drawing with far too many details is refused at once', () => {
    const { context } = loadApp();
    const w = 1200, field = new Float32Array(w * w);
    for (let y = 1; y < w - 1; y++) for (let x = 1; x < w - 1; x++) field[y * w + x] = (x >> 1 ^ y >> 1) & 1;
    const started = Date.now();
    assert.throws(() => context.traceShapes({ field, w, h: w }, 28), /too many details/);
    assert.ok(Date.now() - started < 3000);
});
