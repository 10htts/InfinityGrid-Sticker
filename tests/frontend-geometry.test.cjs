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

function setLabelState(app, tag) {
    Object.assign(app.state, tag, { currentSize: tag.size });
}

test('every offered layout exports and exposes each configured text slot at all sizes', async () => {
    const app = loadApp();
    for (const size of ['1u', '2u', '3u']) {
        for (const leftLayout of ['0', '1', '2h', '2v', '2t']) {
            for (const rightLayout of ['0', '1', '2']) {
                for (const textSize of [10, 50, 100]) {
                    const tag = label({ size, leftLayout, rightLayout, textSize });
                    const caseName = `${size}/${leftLayout}/${rightLayout}/${textSize}%`;
                    setLabelState(app, tag);
                    const zones = app.context.computeZonePositions();
                    const textZones = zones.filter(zone => zone.type === 'text');
                    const text = textElements(await app.context.generateSVGString(tag));
                    assert.equal(textZones.length, Number(rightLayout), `${caseName}: editable text slots`);
                    assert.equal(text.length, Number(rightLayout), `${caseName}: exported text lines`);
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
