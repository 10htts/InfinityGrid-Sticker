const assert = require('node:assert/strict');
const test = require('node:test');
const { loadApp } = require('./frontend-harness.cjs');

const STORAGE_KEY = 'infinitygrid_tags';
// Values created inside the vm context have foreign prototypes.
const plain = value => JSON.parse(JSON.stringify(value));

function collectionApp(ids = ['a', 'b', 'c'], options = {}) {
    const app = loadApp(options);
    app.elements.dashboard = app.makeElement();
    app.context.generateMissingPreviews = () => {};
    app.state.tags = ids.map(id => app.context.normalizeTag({ id, leftLayout: '0', texts: [id, ''] }));
    app.storage.set(STORAGE_KEY, JSON.stringify(app.state.tags));
    app.ids = () => app.state.tags.map(tag => tag.id).join('');
    app.stored = () => JSON.parse(app.storage.get(STORAGE_KEY)).map(tag => tag.id).join('');
    app.notices = [];
    app.context.showNotice = (message, tone, action) => app.notices.push({ message, tone, action });
    return app;
}

/** Antialiased raster of a coverage function (0..1), as canvas image data. */
function raster(width, height, coverage) {
    const data = new Uint8ClampedArray(width * height * 4).fill(255);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        data.fill(255 * (1 - coverage(x + 0.5, y + 0.5)), (y * width + x) * 4, (y * width + x) * 4 + 3);
    }
    return { width, height, data };
}

const disc = (cx, cy, r) => (x, y) => Math.max(0, Math.min(1, r + 0.5 - Math.hypot(x - cx, y - cy)));

test('tracing recovers accurate outlines, holes and islands', () => {
    const { context } = loadApp();
    const ring = disc(100, 100, 50), hole = disc(100, 100, 20), island = disc(100, 100, 8);
    const shapes = context.traceShapes(raster(300, 200, (x, y) =>
        Math.max(Math.min(ring(x, y), 1 - hole(x, y)), island(x, y), x > 200 && x < 240 && y > 50 && y < 90 ? 1 : 0)), 28);
    const areas = shapes.map(shape => [shape.outer, ...shape.holes].map(loop => Math.abs(context.signedArea(loop)) * 28 * 28));
    assert.deepEqual(plain(areas.map(loops => loops.length)), [1, 1, 2], 'island, square, ring with one hole');
    for (const [actual, expected] of [[areas[0][0], Math.PI * 64], [areas[1][0], 1600], [areas[2][0], Math.PI * 2500], [areas[2][1], Math.PI * 400]]) {
        assert.ok(Math.abs(actual - expected) / expected < 0.04, `${actual} is close to ${expected}`);
    }
    const errors = shapes[2].outer.map(([x, y]) => Math.abs(Math.hypot(x * 28 - 100, y * 28 - 100) - 50) / 28);
    assert.ok(Math.max(...errors) < 0.02, 'every point lies within 0.02 mm of the true circle');
    assert.ok(shapes[2].outer.length < 80, 'curves stay compact');
});

test('tracing keeps ink at the image edge, separates diagonal touches and drops specks', () => {
    const { context } = loadApp();
    const full = context.traceShapes(raster(56, 28, () => 1), 28);
    assert.equal(full.length, 1);
    assert.ok(Math.abs(context.signedArea(full[0].outer) - 2) < 0.01, 'a fully inked raster keeps its size');
    const checker = context.traceShapes(raster(56, 56, (x, y) => (x < 28) === (y < 28) ? 1 : 0), 28);
    assert.ok(checker.every(shape => new Set(shape.outer.map(String)).size === shape.outer.length), 'no outline touches itself');
    assert.equal(context.traceShapes(raster(56, 56, (x, y) => x < 2 && y < 2 ? 1 : 0), 28).length, 0);
});

test('bulk text expands lists and ranges and splits lines and spreadsheet cells', () => {
    const { context } = loadApp();
    const parse = text => plain(context.parseBulkText(text));
    assert.deepEqual(parse('M3x{6, 8} | Socket head\n\n  Washers\tM3  \n'), [['M3x6', 'Socket head'], ['M3x8', 'Socket head'], ['Washers', 'M3']]);
    assert.deepEqual(parse('M{3,4}x{1..2}').map(row => row[0]), ['M3x1', 'M3x2', 'M4x1', 'M4x2']);
    assert.deepEqual(parse('{3..1}').map(row => row[0]), ['3', '2', '1']);
    assert.deepEqual(parse('keep {this'), [['keep {this', '']]);
    assert.deepEqual(parse('| second only'), [['', 'second only']]);
    assert.deepEqual(parse(' | \n'), []);
    assert.throws(() => parse('{1..999999999}'), /at most 500 labels/);
    assert.throws(() => parse('{1..100}{1..100}{1..100}'), /at most 500 labels/);
    assert.throws(() => parse('x'.repeat(501)), /at most 500 characters/);
});

test('bulk labels copy a design without sharing its identity', () => {
    const { context } = loadApp();
    const icon = { svg: 'mechanical_nut_hex.svg', name: 'hex' };
    const template = context.normalizeTag({ id: 'origin', size: '2u', icons: [icon, null], texts: ['old', ''], contentColor: '#ff0000' });
    template.preview = 'stale';
    const tags = context.buildBulkTags([['M3', ''], ['M4', 'Nyloc']], template);
    assert.deepEqual(plain(tags.map(tag => [tag.size, tag.rightLayout, tag.contentColor, tag.preview ?? null])),
        [['2u', '1', '#ff0000', null], ['2u', '2', '#ff0000', null]]);
    assert.equal(new Set(['origin', ...tags.map(tag => tag.id)]).size, 3);
    assert.notEqual(tags[0].icons[0], tags[1].icons[0]);
    assert.equal(tags[1].name, 'M4 - Nyloc - Hex');
});

test('plates never overlap, stay on the bed and hold every label once', () => {
    const { context } = loadApp();
    const widths = Array.from({ length: 150 }, (_, index) => [34.5, 76.5, 118.5][index % 3]);
    for (const bed of [{ width: 256, depth: 256 }, { width: 180, depth: 180 }, { width: 250, depth: 210 }]) {
        const plates = context.packPlates(widths.map((width, id) => ({ width, id })), item => item.width, bed);
        const seen = plates.flatMap(plate => plate.map(({ item }) => item.id));
        assert.equal(new Set(seen).size, 150);
        assert.equal(seen.length, 150);
        for (const plate of plates) {
            assert.ok(plate.length <= 40);
            const boxes = plate.map(({ item, x, y }) => [x, y, x + item.width + 3.3, y + 11.5]);
            boxes.forEach((a, i) => {
                assert.ok(a[0] >= 5 && a[1] >= 5 && a[2] <= bed.width - 5 + 1e-6 && a[3] <= bed.depth - 5 + 1e-6);
                boxes.slice(i + 1).forEach(b => assert.ok(a[2] + 2.99 <= b[0] || b[2] + 2.99 <= a[0] || a[3] + 2.99 <= b[1] || b[3] + 2.99 <= a[1]));
            });
        }
    }
    assert.throws(() => context.packPlates([{ width: 300 }], item => item.width, { width: 256, depth: 256 }), /larger than/);
});

test('the label shape survives import, bulk add and batch export', async () => {
    const app = collectionApp();
    const { context } = app;
    assert.equal(context.normalizeTag({}).labelShape, 'classic', 'older backups have no shape');
    assert.throws(() => context.normalizeTag({ labelShape: 'round' }), /Unknown labelShape/);
    app.state.tags[0].labelShape = 'cullenect';
    const [plain1] = context.buildBulkTags([['M3', '']], null);
    assert.equal(plain1.labelShape, 'cullenect', 'new labels follow the latest one');
    const [copy] = context.buildBulkTags([['M3', '']], { ...plain1, labelShape: 'classic' });
    assert.equal(copy.labelShape, 'classic');
    context.generateContourSVGString = async () => '<svg></svg>';
    assert.equal((await context.buildBatchLabel(plain1)).label_shape, 'cullenect');
    assert.match(context.renderPlateHtml(plain1, ''), /data-shape="cullenect"/);
});

test('delete and duplicate persist and can be undone', () => {
    const app = collectionApp();
    app.context.deleteTag('b');
    assert.equal(app.ids(), 'ac');
    assert.equal(app.stored(), 'ac');
    app.notices.at(-1).action.run();
    assert.equal(app.ids(), 'abc');
    assert.equal(app.stored(), 'abc');
    app.context.duplicateTag('a');
    assert.equal(app.state.tags.length, 4);
    assert.equal(app.state.tags[1].texts[0], 'a');
    assert.notEqual(app.state.tags[1].id, 'a');
    app.state.tags[1].texts[0] = 'changed';
    assert.equal(app.state.tags[0].texts[0], 'a', 'the copy shares nothing with the original');
});

test('undo refuses to overwrite newer changes', () => {
    const app = collectionApp();
    app.context.deleteTag('a');
    const undo = app.notices.at(-1).action;
    app.context.deleteTag('b');
    undo.run();
    assert.equal(app.ids(), 'c');
    assert.equal(app.notices.at(-1).tone, 'error');
});

test('undo refuses to discard a label edited afterwards', async () => {
    const app = collectionApp();
    app.context.generateSVGString = async () => '<svg></svg>';
    app.context.deleteTag('a');
    const undo = app.notices.at(-1).action;
    Object.assign(app.state, { editingId: 'b', currentSize: '1u', leftLayout: '0', rightLayout: '1', texts: ['edited', ''] });
    assert.equal(await app.context.saveTag(false), true);
    undo.run();
    assert.equal(app.state.tags[0].texts[0], 'edited');
});

test('selection follows the search, limits exports and forgets deleted labels', () => {
    const app = collectionApp(['a1', 'a2', 'b1']);
    assert.equal(app.context.getExportTags().length, 3);
    app.context.updateTagSearch('a');
    app.context.toggleSelectShown(true);
    app.context.updateTagSearch('');
    assert.deepEqual(plain(app.context.getExportTags().map(tag => tag.id)), ['a1', 'a2']);
    app.context.deleteTag('a1');
    assert.deepEqual(plain(app.context.getExportTags().map(tag => tag.id)), ['a2']);
    app.context.deleteSelectedTags();
    assert.equal(app.ids(), 'b1');
    assert.equal(app.evaluate('_selectedIds.size'), 0);
});

test('a save finishing after a bulk change does not restore the old collection', async () => {
    const app = collectionApp();
    let finish;
    app.context.generateSVGString = () => new Promise(resolve => { finish = resolve; });
    Object.assign(app.state, { editingId: 'a', currentSize: '1u', leftLayout: '0', rightLayout: '1', texts: ['edited', ''] });
    const saving = app.context.saveTag(false);
    app.context.deleteTag('b');
    finish('<svg></svg>');
    assert.equal(await saving, false);
    assert.equal(app.stored(), 'ac');
});

test('plate export sends one positioned, colored request per plate', async () => {
    const requests = [];
    const app = collectionApp(Array.from({ length: 70 }, (_, index) => `t${index}`), { globals: {
        fetch: async (url, options) => { requests.push([url, JSON.parse(options.body)]); return new Response('3mf'); }
    } });
    app.state.tags[0].backgroundColor = '#112233';
    app.context.generateContourSVGString = async () => '<svg/>';
    const files = await app.context.exportCollectionFiles(app.state.tags, { output: 'plate', style: 'raised', bed: { width: 256, depth: 256 } });
    assert.deepEqual(plain(files.map(file => file.filename)), ['infinitygrid_plate_1.3mf', 'infinitygrid_plate_2.3mf']);
    assert.deepEqual(requests.map(([url, body]) => [url, body.output, body.style, body.labels.length]),
        [['/api/export_batch', 'plate', 'raised', 40], ['/api/export_batch', 'plate', 'raised', 30]]);
    const [first, second] = requests[0][1].labels;
    assert.equal(first.base_color, '#112233');
    assert.equal(second.base_color, '#000000');
    assert.equal(second.content_color, '#FFFFFF');
    assert.ok(second.x > first.x);
});

test('icons are tinted for display but stay black for geometry', async () => {
    const app = loadApp({ globals: {
        DOMParser: class { parseFromString() { return { querySelector: () => ({ getAttribute: () => '0 0 10 10', innerHTML: '<path id="p" d="M0 0h9v9z"/>' }) }; } }
    } });
    app.context.getIconSource = async () => '<svg/>';
    const label = app.context.normalizeTag({ icons: [{ svg: 'mechanical_nut_hex.svg' }, null], texts: ['M3', ''] });
    const shown = await app.context.generateSVGString(app.context.withPrintColors(label));
    assert.match(shown, /flood-color="#FFFFFF"/);
    assert.match(shown, /<rect[^>]*fill="#000000"/);
    assert.ok(!(await app.context.generateSVGString(label, true)).includes('<filter'));
});
