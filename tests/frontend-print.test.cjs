const assert = require('node:assert/strict');
const test = require('node:test');
const zlib = require('node:zlib');
const JSZip = require('../assets/vendor/jszip.min.js');
const { loadApp } = require('./frontend-harness.cjs');

// Values created inside the vm context have foreign prototypes.
const plain = value => JSON.parse(JSON.stringify(value));
const BED = { width: 256, depth: 256 };

function makeTag(context, fields = {}) {
    return context.normalizeTag({ leftLayout: '0', texts: ['M3', ''], ...fields });
}

const square = (x, y, size) => ({ outer: [[x, y], [x + size, y], [x + size, y + size], [x, y + size]], holes: [] });

/** Loads the app with a stand-in for tracing: one square, and another for every colour in the label's name. */
function exportApp(settings = null, onTrace = () => {}) {
    const app = loadApp({ globals: { JSZip, MessageChannel, onmessage: null } });
    app.traced = [];
    app.context.traceLabel = async tag => {
        app.traced.push(tag.name);
        onTrace(tag, app.traced.length);
        const colors = tag.name.match(/#[0-9a-f]{6}/g) || [];
        return {
            ...app.context.getLabelSize(tag),
            parts: [{ color: null, shapes: [square(1, 2, 3)] }, ...colors.map((color, i) => ({ color, shapes: [square(5 + 3 * i, 2, 2)] }))]
        };
    };
    if (settings) Object.assign(app.state.settings, settings);
    else app.context.loadSettings();
    return app;
}

const PLATE_JOB = { output: 'plate', style: 'flush', colours: 'all', bed: BED, fit: 0 };

/** What a slicer reads from a 3MF: { objects, items, parts, project }. */
async function readThreemf(blob) {
    const zip = await JSZip.loadAsync(Buffer.from(await blob.arrayBuffer()));
    const read = name => zip.file(name).async('string');
    const model = await read('3D/3dmodel.model');
    const settings = await read('Metadata/model_settings.config');
    const attributes = text => Object.fromEntries([...text.matchAll(/([\w:]+)="([^"]*)"/g)].map(([, key, value]) => [key, value]));
    const all = (text, pattern) => [...text.matchAll(pattern)].map(match => ({ ...attributes(match[1]), inner: match[2] }));
    const values = text => Object.fromEntries([...text.matchAll(/<metadata key="([^"]*)" value="([^"]*)"\/>/g)].map(([, key, value]) => [key, value]));
    return {
        files: Object.keys(zip.files),
        materials: all(model, /<base ([^>]*)\/>()/g).map(({ name, displaycolor }) => [name, displaycolor]),
        objects: all(model, /<object ([^>]*)>(.*?)<\/object>/gs),
        items: all(model, /<item ([^>]*)\/>()/g).map(item => ({ id: item.objectid, at: item.transform.split(' ').slice(9).map(Number) })),
        labels: all(settings, /<object ([^>]*)>(.*?)<\/object>/gs).map(object => ({
            id: object.id, name: values(object.inner.split('<part')[0]).name,
            parts: all(object.inner, /<part ([^>]*)>(.*?)<\/part>/gs).map(part => ({ id: part.id, ...values(part.inner) }))
        })),
        instances: all(settings, /<model_instance()>(.*?)<\/model_instance>/gs).map(instance => values(instance.inner).object_id),
        project: JSON.parse(await read('Metadata/project_settings.config'))
    };
}

function assertPlates(plates, bed) {
    for (const plate of plates) {
        plate.forEach((a, i) => {
            assert.ok(a.x >= 5 && a.y >= 5 && a.x + a.width <= bed.width - 5 + 1e-6 && a.y + a.depth <= bed.depth - 5 + 1e-6, 'on the bed');
            for (const b of plate.slice(i + 1)) {
                assert.ok(a.x + a.width + 2.99 <= b.x || b.x + b.width + 2.99 <= a.x || a.y + a.depth + 2.99 <= b.y || b.y + b.depth + 2.99 <= a.y, 'apart');
            }
        });
    }
}

test('plates of mixed sizes never overlap, stay on the bed, hold every copy and keep the order', () => {
    const { context } = loadApp();
    const kinds = [{}, { size: '3u' }, { size: 'custom', labelShape: 'plain', customWidth: 120, customHeight: 60 },
        { labelShape: 'cullenect', size: '2u' }, { size: 'custom', labelShape: 'plain', customWidth: 8, customHeight: 6 }, { labelShape: 'pred' }];
    const tags = Array.from({ length: 60 }, (_, index) => makeTag(context, { ...kinds[index % kinds.length], copies: 1 + index % 4 }));
    for (const bed of [BED, { width: 180, depth: 180 }, { width: 250, depth: 210 }]) {
        for (const fit of [-0.2, 0, 0.2]) {
            const plates = context.packPlates(tags, bed, { fit });
            assertPlates(plates, bed);
            for (const plate of plates) {
                const ordered = [...plate].sort((a, b) => b.depth - a.depth || tags.indexOf(a.item) - tags.indexOf(b.item));
                assert.ok(plate.every((entry, i) => entry === ordered[i]), 'labels of one size stay in order');
            }
            const all = plates.flat().map(entry => tags.indexOf(entry.item)).sort((a, b) => a - b);
            assert.deepEqual(plain(all), tags.flatMap((tag, index) => Array(tag.copies || 1).fill(index)));
        }
    }
});

test('a plate is filled up before another one is needed', () => {
    const { context } = loadApp();
    const large = { size: 'custom', labelShape: 'plain', customWidth: 100, customHeight: 40 };
    const tags = Array.from({ length: 12 }, (_, index) => makeTag(context, index % 2 ? large : { size: '3u' }));
    const plates = context.packPlates(tags, context.parseBed('256x256'));
    assertPlates(plates, BED);
    assert.deepEqual(plain(plates.map(plate => plate.length)), [12]);

    const many = Array.from({ length: 100 }, () => makeTag(context, { ...large, copies: 99 }));
    const started = Date.now();
    assert.equal(context.packPlates(many, BED).flat().length, 9900);
    assert.ok(Date.now() - started < 2000, 'also quick for thousands of labels');
});

test('a single label stays clear of that corner too', async () => {
    const app = exportApp();
    const [file] = await app.context.createExportJob([makeTag(app.context)], { ...PLATE_JOB, output: '3mf', bed: app.context.parseBed('256x256') }).run();
    const { items, objects } = await readThreemf(file.blob);
    const points = [...objects[0].inner.matchAll(/ x="([^"]*)"/g)].map(match => Number(match[1]));
    assert.ok(items[0].at[0] + Math.min(...points) >= 18);
});

test('file names keep the letters of every language', () => {
    const { context } = loadApp();
    assert.deepEqual(['M3 x 12/“A2”', 'Größe', '螺丝钉', 'กุ้ง', '../..\\:*?', ''].map(context.sanitizeFileName), ['M3_x_12_A2_', 'Größe', '螺丝钉', 'กุ้ง', '_', 'label']);
    assert.ok(new TextEncoder().encode(context.sanitizeFileName('𠀀'.repeat(200))).length <= 240);
});

test('the corner that Bambu printers keep for themselves stays free', () => {
    const { context } = loadApp();
    const bed = context.parseBed('256x256');
    const free = plates => plates.flat().every(({ x, y }) => x >= bed.corner.width || y >= bed.corner.depth);
    const small = makeTag(context, { copies: 99 });
    const wide = makeTag(context, { size: 'custom', labelShape: 'plain', customWidth: 200, customHeight: 20 });
    for (const tags of [[small], [wide, small]]) {
        const plates = context.packPlates(tags, bed);
        assertPlates(plates, bed);
        assert.ok(free(plates));
    }
});

test('footprints follow the plate shape and the fit', () => {
    const { context } = loadApp();
    const size = (fields, fit) => {
        const { width, depth } = context.getFootprint(makeTag(context, fields), fit);
        return [+width.toFixed(2), +depth.toFixed(2)];
    };
    assert.deepEqual(plain(size({})), [37.8, 11.5]);
    assert.deepEqual(plain(size({ labelShape: 'pred' }, 0.2)), [38, 11.7]);
    assert.deepEqual(plain(size({ labelShape: 'cullenect' })), [36, 11]);
    assert.deepEqual(plain(size({ size: 'custom', labelShape: 'plain', customWidth: 200, customHeight: 60 }, -0.2)), [200.8, 60.8]);
});

test('a plate takes as many labels as fit on the bed', () => {
    const { context } = loadApp();
    const counts = (tags, bed) => plain(context.packPlates(tags, bed).map(plate => plate.length));
    const many = Array.from({ length: 3 }, () => makeTag(context, { copies: 99 }));
    assert.deepEqual(counts(many, BED), [102, 102, 93]);
    assert.deepEqual(counts(many, { width: 600, depth: 600 }), [297]);
    assert.throws(() => context.packPlates([makeTag(context, { size: 'custom', customWidth: 200 })], { width: 180, depth: 180 }), /larger than the print bed/);
});

test('unknown saved print choices fall back to the defaults', () => {
    const app = exportApp({ output: 'pdf', style: 7, colours: 'red', bed: '9999x10', fit: 0.15, tape: 'constructor' });
    assert.deepEqual(plain(app.context.getPrintSettings()), { output: 'plate', style: 'flush', colours: 'all', bed: '256x256', fit: 0, tape: 'ptouch-12' });
    assert.deepEqual(plain(app.context.parseBed('200x150')), { label: '200 × 150 mm', width: 200, depth: 150 });
    assert.equal(app.context.parseBed('toString'), null);
});

test('a plate holds every label at its place, with one filament for each colour', async () => {
    const app = exportApp();
    const tags = [
        makeTag(app.context, { copies: 2, name: 'M3 <&> "x"' }),
        makeTag(app.context, { name: '#d81f45 #0000ff', backgroundColor: '#ffffff', contentColor: '#000000' }),
        makeTag(app.context, { name: '#0000ff', size: '2u' })
    ];
    const messages = [], shares = [];
    const files = await app.context.createExportJob(tags, PLATE_JOB)
        .run({ onProgress: (message, share) => { messages.push(message); shares.push(share); } });
    assert.deepEqual(plain(files.map(file => file.filename)), ['infinitygrid_plate.3mf']);
    assert.deepEqual([messages[0], messages.at(-1)], ['Building label 1 of 4', 'Building label 4 of 4']);
    assert.deepEqual(shares, [0, 0.25, 0.5, 0.75]);

    const { files: names, materials, objects, items, labels, instances, project } = await readThreemf(files[0].blob);
    assert.deepEqual(names, ['[Content_Types].xml', '_rels/.rels', '3D/3dmodel.model', 'Metadata/model_settings.config',
        'Metadata/project_settings.config', 'Metadata/slice_info.config']);
    assert.deepEqual(project.filament_colour, ['#000000', '#FFFFFF', '#D81F45', '#0000FF']);
    assert.deepEqual(materials, [['Base_000000', '#000000'], ['Content_FFFFFF', '#FFFFFF'], ['Content_D81F45', '#D81F45'], ['Content_0000FF', '#0000FF']]);
    assert.equal(project.filament_type.length, 4);
    assert.deepEqual(labels.map(label => label.name), ['M3 &lt;&amp;&gt; &quot;x&quot;', 'M3 &lt;&amp;&gt; &quot;x&quot;', '#d81f45 #0000ff', '#0000ff']);
    assert.deepEqual(labels.map(label => label.parts.map(part => [part.name, part.extruder].join(' '))),
        [['Base 1', 'Content 2'], ['Base 1', 'Content 2'], ['Base 2', 'Content 1', 'Content 2 3', 'Content 3 4'], ['Base 1', 'Content 2', 'Content 2 4']]);
    // Labels lie 5 mm from the edge and 3 mm apart; their origin is in their middle.
    assert.deepEqual(items.map(item => item.at), [[23.9, 10.75, 0], [64.7, 10.75, 0], [105.5, 10.75, 0], [167.3, 10.75, 0]]);
    assert.deepEqual([items.map(item => item.id), instances], [labels.map(label => label.id), labels.map(label => label.id)]);

    // Every number is used once, parts come before the label they belong to, and copies are equal.
    const ids = objects.map(object => Number(object.id));
    assert.deepEqual(ids, [...new Set(ids)].sort((a, b) => a - b));
    for (const label of labels) {
        const { inner } = objects.find(object => object.id === label.id);
        assert.deepEqual([...inner.matchAll(/objectid="(\d+)"/g)].map(match => match[1]), label.parts.map(part => part.id));
        label.parts.forEach(part => assert.equal(Number(objects.find(object => object.id === part.id).pindex) + 1, Number(part.extruder)));
    }
    assert.equal(objects[0].inner, objects[3].inner);
});

test('labels that look the same are built once for a plate', async () => {
    const app = exportApp();
    const tags = [makeTag(app.context, { copies: 40 }), makeTag(app.context, { name: 'Another name' }), makeTag(app.context, { size: '2u' })];
    await app.context.createExportJob(tags, PLATE_JOB).run();
    assert.equal(app.traced.length, 2);
});

test('surface, fit and two colours reach the file', async () => {
    const app = exportApp();
    const tag = makeTag(app.context, { name: '#d81f45' });
    const build = async options => {
        const [{ blob }] = await app.context.createExportJob([tag], { ...PLATE_JOB, ...options }).run();
        const { objects, project } = await readThreemf(blob);
        const range = (object, axis) => {
            const values = [...object.inner.matchAll(new RegExp(` ${axis}="([^"]*)"`, 'g'))].map(match => Number(match[1]));
            return [Math.min(...values), Math.max(...values)];
        };
        return { colors: project.filament_colour.length, meshes: objects.length - 1, x: range(objects[0], 'x'), z: range(objects[1], 'z') };
    };
    assert.deepEqual(await build({}), { colors: 3, meshes: 3, x: [-18.9, 18.9], z: [0.6, 0.8] });
    assert.deepEqual(await build({ style: 'raised', colours: 'two', fit: -0.2 }), { colors: 2, meshes: 2, x: [-18.8, 18.8], z: [0.76, 1] });
});

test('separate files are made once per label and say how many copies to print', async () => {
    const app = exportApp();
    const tags = Array.from({ length: 14 }, (_, index) => makeTag(app.context, { texts: [`L${index}`, ''], copies: index ? 1 : 3 }));
    const messages = [];
    const files = await app.context.createExportJob(tags, { ...PLATE_JOB, output: '3mf' }).run({ onProgress: message => messages.push(message) });
    assert.deepEqual(plain([files[0].filename, files[13].filename]), ['1_L0_x3.3mf', '14_L13.3mf']);
    assert.deepEqual([messages.length, messages[0], messages[13]], [14, 'Making file 1 of 14', 'Making file 14 of 14']);
    const { items } = await readThreemf(files[0].blob);
    assert.deepEqual(items.map(item => item.at), [[23.9, 10.75, 0]]);
});

test('a STEP file is complete and names and colours every body', async () => {
    const app = exportApp();
    const [{ filename, blob }] = await app.context.createExportJob([makeTag(app.context, { name: "Ø 3' #ff8000" })], { ...PLATE_JOB, output: 'step' }).run();
    assert.equal(filename, '1_Ø_3_ff8000.step');
    const text = await blob.text();
    const lines = new Map([...text.matchAll(/^#(\d+)=(.*);$/gm)].map(([, id, line]) => [id, line]));
    for (const [id, line] of lines) {
        for (const [, reference] of line.replace(/'[^']*'/g, '').matchAll(/#(\d+)/g)) {
            assert.ok(lines.has(reference), `#${id} points to a missing #${reference}`);
        }
        assert.ok(!/NaN|undefined|Infinity|\de[-+]?\d/.test(line), line);
    }
    const all = [...lines.values()];
    const starting = word => all.filter(line => line.startsWith(`${word}(`));
    assert.ok(text.includes("PRODUCT('\\X2\\00D8\\X0\\ 3'' #ff8000'"));
    assert.deepEqual(starting('MANIFOLD_SOLID_BREP').map(line => line.split("'")[1]), ['Base_1', 'Content_1', 'Content_2']);
    assert.deepEqual(starting('COLOUR_RGB').map(line => line.slice(14, -1)), ['0.,0.,0.', '1.,1.,1.', '1.,0.501960784314,0.']);
    // Every edge joins two faces, once in each direction.
    const uses = new Map();
    starting('ORIENTED_EDGE').forEach(line => {
        const [, edge, direction] = /(#\d+),\.(.)\.\)$/.exec(line);
        uses.set(edge, (uses.get(edge) || '') + direction);
    });
    assert.equal(uses.size, starting('EDGE_CURVE').length);
    assert.ok([...uses.values()].every(value => value === 'TF' || value === 'FT'));
});

test('an SVG keeps every colour apart', async () => {
    const app = exportApp();
    const [{ filename, blob }] = await app.context.createExportJob([makeTag(app.context, { name: '#d81f45', contentColor: '#111111', backgroundColor: 'white' })],
        { ...PLATE_JOB, output: 'svg', colours: 'two' }).run();
    assert.equal(filename, '1__d81f45.svg');
    const svg = await blob.text();
    assert.match(svg, /width="34.5mm" height="10.5mm" viewBox="0 0 34.5 10.5"/);
    assert.deepEqual([...svg.matchAll(/fill="([^"]*)"/g)].map(match => match[1]), ['white', '#111111', '#d81f45']);
});

test('a label that fails is named, and the rest can be continued without it', async () => {
    const app = exportApp(null, tag => { if (tag.name === 'Bad') throw new Error('No luck.'); });
    const tags = [['One', 99], ['Two', 5], ['Bad', 1], ['Three', 1]].map(([text, copies]) => makeTag(app.context, { texts: [text, ''], copies }));
    const job = app.context.createExportJob(tags, PLATE_JOB);
    const error = await job.run().then(assert.fail, failure => failure);
    assert.deepEqual([error.tag.id, error.message], [tags[2].id, 'No luck.']);
    assert.equal(job.files.length, 1, 'the first plate is ready');
    const before = app.traced.length;
    await assert.rejects(job.run(), { message: 'No luck.' });
    assert.deepEqual(app.traced.slice(before), ['Bad'], 'nothing that worked is built again');

    job.skip(error.tag);
    const files = await job.run();
    assert.deepEqual(plain(files.map(file => file.filename)), [1, 2].map(n => `infinitygrid_plate_${n}.3mf`));
    assert.deepEqual((await readThreemf(files[1].blob)).labels.map(label => label.name), ['Two', 'Two', 'Three']);
});

test('cancelling stops before the next label, and the export can go on later', async () => {
    const controller = new AbortController();
    const app = exportApp(null, (tag, count) => { if (count === 2) controller.abort(); });
    const tags = Array.from({ length: 4 }, (_, i) => makeTag(app.context, { texts: [`L${i}`, ''] }));
    const job = app.context.createExportJob(tags, PLATE_JOB);
    await assert.rejects(job.run({ signal: controller.signal }), error => error.name === 'AbortError');
    assert.deepEqual(app.traced, ['L0', 'L1']);
    assert.equal((await job.run()).length, 1);
    assert.deepEqual(app.traced, ['L0', 'L1', 'L2', 'L3']);
});

test('the fit test is five labels that say their own fit', async () => {
    const app = exportApp();
    const { filename, blob } = await app.context.exportFitTest({ shape: 'cullenect', style: 'flush', bed: app.context.parseBed('256x256') });
    assert.equal(filename, 'infinitygrid_fit_test.3mf');
    const { labels, items, objects } = await readThreemf(blob);
    assert.deepEqual(labels.map(label => label.name), ['-0.2', '-0.1', '0', '+0.1', '+0.2']);
    const widths = labels.map(label => {
        const { inner } = objects.find(object => object.id === label.parts[0].id);
        return +(2 * Math.max(...[...inner.matchAll(/ x="([^"]*)"/g)].map(match => Number(match[1])))).toFixed(3);
    });
    assert.deepEqual(widths, [35.8, 35.9, 36, 36.1, 36.2]);
    const places = items.map(({ at }) => at);
    assert.ok(places.every(([x, y], i) => places.slice(0, i).every(other => Math.abs(x - other[0]) >= 36.2 + 3 || Math.abs(y - other[1]) >= 11.2 + 3)), 'apart');

    const small = await app.context.exportFitTest({ shape: 'classic', style: 'flush', bed: app.context.parseBed('50x50') });
    assert.equal((await readThreemf(small.blob)).labels.length, 5);
});

test('filaments are counted, and icons can do without their own', () => {
    const { context } = loadApp();
    context.getIconColors = filename => ({ 'my_red.svg': ['#ff0000', '#ffffff'], 'my_blue.svg': ['#0000ff'] }[filename] || []);
    const withIcon = filename => context.normalizeTag({ leftLayout: '1', icons: [{ filename, name: 'x' }], texts: ['M3', ''] });
    const tags = [withIcon('my_red.svg'), withIcon('my_blue.svg'), makeTag(context)];
    assert.equal(context.countFilaments([makeTag(context)], 'all'), 2);
    assert.equal(context.countFilaments(tags, 'all'), 4); // white is the colour of the text already
    assert.equal(context.countFilaments(tags, 'two'), 2);
    assert.equal(context.countFilaments([...tags, makeTag(context, { backgroundColor: '#123456' })], 'two'), 3);
});

test('an icon can cover all the ink, including on a label with hidden text', () => {
    const { context, state } = loadApp();
    const path = 'M10 10H90V90H10Z';
    const icon = { filename: 'my_orange.svg', path, colors: [{ color: '#f77f00', path }] };
    state.icons = [icon];
    const label = context.normalizeTag({ icons: [icon], rightLayout: '0', texts: ['Hidden'] });
    const palette = (tag, mode = 'all') => [...context.printPalette([tag], mode)];
    assert.deepEqual(palette(label), ['#000000', '#F77F00']);
    assert.deepEqual(palette(label, 'two'), ['#000000', '#FFFFFF']);
    assert.deepEqual(palette({ ...label, rightLayout: '1' }), ['#000000', '#FFFFFF', '#F77F00']);
    assert.deepEqual(palette({ ...label, sections: [makeTag(context)] }), ['#000000', '#FFFFFF', '#F77F00']);
    state.icons = [{ ...icon, colors: [{ color: '#f77f00', path: 'M10 10H50V90H10Z' }] }];
    assert.deepEqual(palette(label), ['#000000', '#FFFFFF', '#F77F00']);
});

test('errors say which label and what to do', () => {
    const { context } = loadApp();
    const tag = { name: 'M3' };
    const describe = (error, fields) => context.describeExportError(Object.assign(error, fields));
    assert.equal(describe(new Error('This label is empty.'), { tag }), '“M3” could not be built. This label is empty.');
    assert.equal(describe(new TypeError('x is undefined'), { tag }), '“M3” could not be built. Try a simpler design, or leave it out.');
    assert.equal(describe(new RangeError('Array buffer allocation failed')), 'The file could not be built. Try again, or choose fewer labels.');
});

test('tape pictures fill the printable dots and keep the proportions', () => {
    const { context, evaluate } = loadApp();
    const tapes = evaluate('LABEL_TAPES');
    const tag = makeTag(context);
    const layout = key => plain(context.getTapeLayout(tag, tapes[key]));
    assert.deepEqual([layout('ptouch-12').height, layout('ptouch-12').width], [70, 230]);
    assert.deepEqual([layout('ptouch-9').height, layout('ptouch-9').width], [50, 164]);
    assert.deepEqual([layout('real').width, layout('real').height], [407, 124]);
    for (const size of ['0.3u', '1u', '3u']) {
        const { width, height, art } = context.getTapeLayout(makeTag(context, { size }), tapes['roll-12x40']);
        assert.deepEqual([width, height], [320, 96]);
        assert.ok(art.x >= 8 && art.y >= 0 && art.x + art.width <= 312 && art.y + art.height <= 96);
        assert.ok(Math.abs(width - art.width - 2 * art.x) <= 1 && Math.abs(height - art.height - 2 * art.y) <= 1, 'centred');
    }
});

test('pictures are reduced to pure black and white', () => {
    const { context } = loadApp();
    const gray = value => [value, value, value, 255];
    const data = Uint8ClampedArray.from([0, 0, 255, 255, 100, 100, 200, 200].flatMap(gray));
    const dots = context.reduceToDots({ width: 4, height: 2, data }, 2);
    assert.deepEqual([dots.width, dots.height], [2, 1]);
    assert.deepEqual(Array.from(dots.data), [...gray(0), ...gray(255)]);
});

test('the PNG states its resolution in a valid chunk', () => {
    const { context } = loadApp();
    const chunk = (type, data) => {
        const body = Buffer.concat([Buffer.from(type), data]);
        const length = Buffer.alloc(4), crc = Buffer.alloc(4);
        length.writeUInt32BE(data.length);
        crc.writeUInt32BE(context.crc32(body));
        return Buffer.concat([length, body, crc]);
    };
    assert.equal(context.crc32(Buffer.from('123456789')), 0xcbf43926);
    const old = Buffer.alloc(9, 1);
    const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', Buffer.alloc(13)),
        chunk('pHYs', old), chunk('IDAT', zlib.deflateSync(Buffer.alloc(2))), chunk('IEND', Buffer.alloc(0))]);
    const result = Buffer.from(context.setPngResolution(new Uint8Array(png), 180));
    const types = [];
    for (let at = 8; at < result.length;) {
        const length = result.readUInt32BE(at);
        const body = result.subarray(at + 4, at + 8 + length);
        assert.equal(result.readUInt32BE(at + 8 + length), context.crc32(body));
        types.push(body.subarray(0, 4).toString());
        if (types.at(-1) === 'pHYs') assert.deepEqual([body.readUInt32BE(4), body.readUInt32BE(8), body[12]], [7087, 7087, 1]);
        at += 12 + length;
    }
    assert.deepEqual(types, ['IHDR', 'pHYs', 'IDAT', 'IEND']);
});

test('empty and oversized labels are set aside, and the button says so', () => {
    const { context } = loadApp();
    const tags = [makeTag(context), makeTag(context, { texts: ['', ''] }), makeTag(context, { size: 'custom', customWidth: 200 })];
    const sorted = context.sortPrintable(tags, { output: 'plate', bed: { width: 180, depth: 180 }, fit: 0 });
    assert.deepEqual([sorted.ready.length, sorted.empty.length, sorted.tooBig.length], [1, 1, 1]);
    assert.equal(context.sortPrintable(tags, { output: '3mf', bed: { width: 180, depth: 180 }, fit: 0 }).ready.length, 2);
    assert.equal(context.describeDownload('plate', 3, 0), 'Download 3 plates');
    assert.equal(context.describeDownload('plate', 1, 2), 'Download plate without those labels');
    assert.equal(context.describeDownload('png', 24, 0), 'Download 24 files');
});

test('3MF instructions cover multipart import and tool preview only for slicer files', () => {
    const { context } = loadApp();
    for (const output of ['plate', '3mf']) {
        const message = context.describeNextStep(output, 2);
        assert.match(message, /^Unzip .*PrusaSlicer.*keep parts together.*Base and Content.*Tool view/);
    }
    for (const output of ['png', 'svg', 'step']) assert.doesNotMatch(context.describeNextStep(output, 1), /PrusaSlicer/);
});

test('a print draft is independent, and a picture export never commits an unrelated fit or bed change', () => {
    const { context, storage } = loadApp();
    context.loadSettings();
    const draft = context.getPrintSettings();
    Object.assign(draft, { fit: 0.2, bed: '120x140', style: 'raised', colours: 'two' });
    assert.equal(context.getPrintSettings().fit, 0);
    assert.equal(storage.size, 0);
    context.rememberPrintChoices({ ...draft, output: 'png', tape: 'ptouch-9' });
    assert.deepEqual(plain(context.getPrintSettings()), { output: 'png', tape: 'ptouch-9', fit: 0, bed: '256x256', style: 'flush', colours: 'all' });
    context.rememberPrintChoices(draft);
    assert.deepEqual(plain(context.getPrintSettings()), { ...plain(draft), tape: 'ptouch-9' });
    assert.equal(storage.get('infinitygrid_custom_bed'), '120x140');
});

test('download size reports the whole base, nonstandard fit and mixed dimensions', () => {
    const { context } = loadApp();
    const tags = [makeTag(context), makeTag(context)];
    const size = (output, fit) => context.describePrintSize(tags, { output, fit });
    assert.equal(size('plate', 0.2), 'Fit +0.2 mm · 38 × 11.7 mm');
    assert.equal(size('3mf', 0), '37.8 × 11.5 mm');
    assert.equal(size('svg', 0), '');
    tags.push(makeTag(context, { labelShape: 'cullenect' }));
    assert.equal(size('step', -0.1), 'Fit -0.1 mm · 2 sizes');
});

test('preview cache keeps matched and full-colour artwork distinct across mode changes and invalidation', async () => {
    const { context } = loadApp();
    const tag = makeTag(context);
    let index = 0;
    context.drawPreview = async (item, match) => (match ? 'matched' : 'full') + ++index;
    assert.equal(await context.getPreviewUrl(tag), 'full1');
    assert.equal(await context.getPreviewUrl(tag, true), 'matched2');
    assert.equal(await context.getPreviewUrl(tag), 'full1');
    context.forgetPreviews([tag]);
    assert.equal(await context.getPreviewUrl(tag, true), 'matched3');
    assert.equal(await context.getPreviewUrl(tag), 'full4');
});

test('late previews cannot replace a newer icon or the selected colour mode', async () => {
    const { context } = loadApp();
    const tag = makeTag(context);
    const img = { dataset: { preview: tag.id } };
    const root = { querySelectorAll: () => [img] };
    let finish;
    context.drawPreview = () => new Promise(resolve => { finish = resolve; });
    context.hydratePreviews(root, [tag]);
    const pending = context.getPreviewUrl(tag);
    context.forgetPreviews([tag]);
    context.drawPreview = async (_, match) => match ? 'matched' : 'edited';
    await context.getPreviewUrl(tag);
    await context.getPreviewUrl(tag, true);
    context.hydratePreviews(root, [tag], true);
    finish('outdated');
    await pending;
    assert.equal(img.src, 'matched');
    assert.equal(await context.getPreviewUrl(tag), 'edited');
});

test('cancelling while files are being zipped stops the download', async () => {
    let release;
    const zipped = new Promise(resolve => { release = resolve; });
    const { context } = loadApp({ globals: { JSZip: class {
        file() {}
        generateAsync() { return zipped; }
    } } });
    const abort = new AbortController();
    let downloads = 0;
    context.triggerBlobDownload = () => downloads++;
    const pending = context.downloadExportFiles([{}, {}], 'plate', abort.signal);
    abort.abort();
    release(new Blob());
    await assert.rejects(pending, { name: 'AbortError' });
    assert.equal(downloads, 0);
});
