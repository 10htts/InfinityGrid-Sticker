const assert = require('node:assert/strict');
const test = require('node:test');
const { loadApp } = require('./frontend-harness.cjs');

const plain = value => JSON.parse(JSON.stringify(value));
const HEADS = ['socket', 'button', 'countersunk', 'pan', 'hex', 'low', 'flange', 'set', 'wood'];

test('typed screws are understood', () => {
    const app = loadApp();
    // text: [head, diameter, length, thread, lengthLabel, drive]
    const cases = {
        'M3x8': [null, 3, 8, 'M3', '8'],
        'm3x8': [null, 3, 8, 'M3', '8'],
        'm3 x 8 socket': ['socket', 3, 8, 'M3', '8'],
        'M3X8': [null, 3, 8, 'M3', '8'],
        'M4×12 BHCS': ['button', 4, 12, 'M4', '12'],
        'M5-20 hex': ['hex', 5, 20, 'M5', '20'],
        'M3 8mm countersunk': ['countersunk', 3, 8, 'M3', '8'],
        'M3*8 SHCS': ['socket', 3, 8, 'M3', '8'],
        'M2,5x6': [null, 2.5, 6, 'M2.5', '6'],
        'M2.5 x 6 FHCS': ['countersunk', 2.5, 6, 'M2.5', '6'],
        'M8x1.25x40': [null, 8, 40, 'M8', '40'],
        'M3x8 CSK': ['countersunk', 3, 8, 'M3', '8'],
        'M3 x 8 flat head': ['countersunk', 3, 8, 'M3', '8'],
        'M3x8 allen': [null, 3, 8, 'M3', '8', 'hex'],
        'M3x10 torx': [null, 3, 10, 'M3', '10', 'torx'],
        'M3x10 pan head phillips': ['pan', 3, 10, 'M3', '10', 'phillips'],
        'M5x16 slotted pan': ['pan', 5, 16, 'M5', '16', 'slotted'],
        'M3x8 hex socket head cap screw': ['socket', 3, 8, 'M3', '8', 'hex'],
        'button head M3x8 hex drive': ['button', 3, 8, 'M3', '8', 'hex'],
        'M4x6 grub screw': ['set', 4, 6, 'M4', '6'],
        'M4 x 6 set screw': ['set', 4, 6, 'M4', '6'],
        'M3x8 low profile': ['low', 3, 8, 'M3', '8'],
        'M3x8 flanged button': ['flange', 3, 8, 'M3', '8'],
        'M6x20 hex bolt stainless A2': ['hex', 6, 20, 'M6', '20'],
        'DIN 912 M5x16': ['socket', 5, 16, 'M5', '16'],
        'M3x8 DIN7991': ['countersunk', 3, 8, 'M3', '8'],
        'M3x8mm': [null, 3, 8, 'M3', '8'],
        'M3x8socket': ['socket', 3, 8, 'M3', '8'],
        'M3 screws 8mm': [null, 3, 8, 'M3', '8'],
        '4x40 wood screw': ['wood', 4, 40, '4', '40'],
        '3,5x16 chipboard': ['wood', 3.5, 16, '3.5', '16'],
        '3x8 screw': [null, 3, 8, 'M3', '8'],
        '#8 x 1-1/4 wood': ['wood', 4.17, 31.75, '#8', '1-1/4'],
        '#8 x 1¼" wood': ['wood', 4.17, 31.75, '#8', '1-1/4'],
        '1/4-20 x 3/4 button': ['button', 6.35, 19.05, '1/4-20', '3/4'],
        '1/4"-20 x 3/4" BHCS': ['button', 6.35, 19.05, '1/4-20', '3/4'],
        '¼-20 × ½ socket': ['socket', 6.35, 12.7, '1/4-20', '1/2'],
        '4-40 x 1/4': [null, 2.84, 6.35, '#4-40', '1/4'],
        '8-32 x 1 socket': ['socket', 4.17, 25.4, '#8-32', '1'],
        '#6-32 x 3/8in flat head': ['countersunk', 3.51, 9.53, '#6-32', '3/8'],
        '#10 x 2 inch wood': ['wood', 4.83, 50.8, '#10', '2'],
        '5/16 x 1 1/2 hex': ['hex', 7.94, 38.1, '5/16', '1-1/2'],
        'M3 x 8 torx countersunk screw': ['countersunk', 3, 8, 'M3', '8', 'torx']
    };
    assert.ok(Object.keys(cases).length >= 40);
    for (const [text, [head, diameter, length, thread, lengthLabel, drive]] of Object.entries(cases)) {
        const expected = { head, diameter, length, thread, lengthLabel, ...(drive ? { drive } : {}) };
        assert.deepEqual(plain(app.context.parseScrewText(text)), expected, text);
    }
});

test('things that only look like screws are not', () => {
    const app = loadApp();
    const misses = [
        'M3 nut', 'M3 washer', 'M3x8 washer', 'M3 flat washer 8', '3x8 resistor', 'M3', '8mm', '3x8', 'ESP32 4x4', '608 bearing',
        '5x20 fuse', 'M3 nylock nut', 'M3x8 standoff', 'M3x5.7 heat set insert', '1/4 x 3/4', '#8', '#8-32', '1/4-20', 'M3 x 8 x 2 spacer',
        'M25x8', 'M3x500', 'M3x1', '#8 x 20', 'M3 to M8', 'M3x8 button pan', '12V 5A', 'screw', 'wood', '',
        'M3x8 nut and bolt', 'm'.repeat(5000), `M3x8${' '.repeat(5000)}`
    ];
    for (const text of misses) assert.equal(app.context.parseScrewText(text), null, text.slice(0, 40));
    for (const value of [null, undefined, 8, {}]) assert.equal(app.context.parseScrewText(value), null);
});

test('suggestions default to socket head for metric only', () => {
    const app = loadApp();
    assert.deepEqual(plain(app.context.suggestScrew('M3x8')), {
        filename: 'gen_screw_socket_300_800.svg', label: 'M3 × 8 socket head screw', texts: ['M3×8', 'Socket']
    });
    assert.deepEqual(plain(app.context.suggestScrew('#8 x 1-1/4 wood')), {
        filename: 'gen_screw_wood_417_3175.svg', label: '#8 × 1-1/4" wood screw', texts: ['#8×1-1/4', 'Wood']
    });
    assert.equal(app.context.suggestScrew('4-40 x 1/4'), null);
    assert.equal(app.context.suggestScrew('M3 nut'), null);
    assert.equal(app.context.describeGeneratedIcon('gen_screw_button_635_1905.svg'), '1/4" × 3/4" button head screw');
    assert.equal(app.context.describeGeneratedIcon('gen_screw_wood_400_4000.svg'), '4 × 40 wood screw');
});

test('filenames are stable and survive a round trip', () => {
    const app = loadApp();
    // These names are saved in people's labels: they must never change.
    assert.equal(app.context.screwIconFilename({ head: 'socket', diameter: 3, length: 8 }), 'gen_screw_socket_300_800.svg');
    assert.equal(app.context.screwIconFilename({ head: 'countersunk', diameter: 2.5, length: 12 }), 'gen_screw_countersunk_250_1200.svg');
    for (const head of HEADS) {
        for (const [diameter, length] of [[1, 2], [2.5, 6], [4.17, 31.75], [20, 200]]) {
            const filename = app.context.screwIconFilename({ head, diameter, length });
            assert.match(filename, /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,150}\.svg$/);
            assert.ok(app.context.getIconNaturalSize(filename), filename);
            const tag = app.context.normalizeTag({ icons: [{ filename }, null], texts: ['x', ''] });
            assert.equal(tag.icons[0].filename, filename);
        }
    }
    for (const spec of [{ head: 'socket', diameter: 0.5, length: 8 }, { head: 'socket', diameter: 3, length: 201 }, { head: 'toString', diameter: 3, length: 8 }, {}, null]) {
        assert.equal(app.context.screwIconFilename(spec), null);
    }
});

test('hostile and unknown names give a neutral picture', () => {
    const app = loadApp();
    const neutral = app.context.drawGeneratedIcon('gen_nothing.svg');
    const names = [
        'gen_"><script>alert(1)</script>.svg', 'gen_screw_socket_300_800.svg"onload="x', 'gen_screw_toString_300_800.svg',
        'gen_screw_socket_0300_800.svg', 'gen_screw_socket_99999999_800.svg', 'gen_screw_socket_300_99999.svg',
        'gen_screw_socket_3e2_800.svg', 'gen_screw_socket_300_800.SVG', 'gen_screw_socket_300_800_1.svg', 'gen_'
    ];
    for (const name of names) {
        assert.equal(app.context.isGeneratedIcon(name), true, name);
        assert.equal(app.context.drawGeneratedIcon(name), neutral, name);
        assert.equal(app.context.getIconNaturalSize(name), null, name);
        assert.equal(app.context.describeGeneratedIcon(name), 'Unknown drawing');
    }
    for (const name of [null, undefined, 'mechanical_nut_hex.svg']) {
        assert.equal(app.context.isGeneratedIcon(name), false);
        assert.equal(app.context.getIconNaturalSize(name), null);
    }
});

test('natural sizes follow the standards', () => {
    const app = loadApp();
    const size = (head, diameter, length) => plain(app.context.getIconNaturalSize(app.context.screwIconFilename({ head, diameter, length })));
    assert.deepEqual(size('socket', 3, 8), { width: 11, height: 5.5 });       // ISO 4762: k 3, dk 5.5
    assert.deepEqual(size('socket', 8, 40), { width: 48, height: 13 });
    assert.deepEqual(size('button', 4, 12), { width: 14.2, height: 7.6 });    // ISO 7380-1
    assert.deepEqual(size('countersunk', 3, 8), { width: 8, height: 6 });     // overall length
    assert.deepEqual(size('pan', 3, 8), { width: 10.4, height: 5.6 });        // ISO 7045
    assert.deepEqual(size('hex', 6, 20), { width: 24, height: 11.547 });      // ISO 4017: s 10, across corners
    assert.deepEqual(size('low', 5, 10), { width: 13.5, height: 8.5 });       // DIN 7984
    assert.deepEqual(size('flange', 5, 10), { width: 12.75, height: 11.8 });  // ISO 7380-2: dc 11.8
    assert.deepEqual(size('set', 4, 6), { width: 6, height: 4 });
    assert.deepEqual(size('wood', 4, 40), { width: 40, height: 8 });
    // Between table sizes the head is interpolated.
    assert.equal(size('socket', 3.5, 10).height, 6.25);
});

test('every drawing in the size range is finite and matches its natural size', () => {
    const app = loadApp();
    const diameters = [1, 1.6, 2, 2.5, 3, 3.51, 4, 5, 6, 8, 10, 12, 16, 20];
    const lengths = [2, 2.5, 3, 4, 6, 8, 12, 20, 40, 80, 200];
    for (const head of HEADS) {
        for (const diameter of diameters) {
            for (const length of lengths) {
                const filename = app.context.screwIconFilename({ head, diameter, length });
                const svg = app.context.drawGeneratedIcon(filename);
                const { width, height } = app.context.getIconNaturalSize(filename);
                assert.doesNotMatch(svg, /NaN|Infinity|undefined/, filename);
                assert.ok(svg.includes(`viewBox="0 0 ${width} ${height}"`), filename);
                const points = [...svg.match(/ d="([^"]+)"/)[1].matchAll(/(-?[\d.]+) (-?[\d.]+)/g)];
                for (const [, x, y] of points) {
                    assert.ok(x >= -0.001 && x <= width + 0.001 && y >= -0.001 && y <= height + 0.001, `${filename}: ${x} ${y}`);
                }
            }
        }
    }
});

test('thread notches, ridges and the core are wide enough to print', () => {
    const app = loadApp();
    for (const diameter of [1.6, 2, 3, 4, 5, 6, 8, 10, 12]) {
        for (const thread of [app.context._screwThread(diameter), app.context._screwWoodThread(diameter)]) {
            const label = `M${diameter}`;
            assert.ok(thread.pitch >= 1, label);
            assert.ok(thread.floor >= 0.45 && thread.mouth >= thread.floor - 1e-9, `${label} notch`);
            assert.ok(thread.pitch - thread.mouth >= 0.45 - 1e-9, `${label} ridge`);
            assert.ok(diameter - 2 * thread.depth >= 0.9, `${label} core`);
        }
    }
    // A short small screw still shows a thread on both edges.
    const [upper, lower] = app.context._screwEdges({ head: 'socket', diameter: 2, length: 4 });
    for (const edge of [upper, lower]) assert.ok(edge.filter(point => Math.abs(point[1] - 0.7) < 1e-9).length >= 4);
});

test('the builder makes checked labels, shortest first, and reads typed lengths', () => {
    const app = loadApp();
    const choices = app.context._screwDefaultChoices();
    const typed = (text, overrides = {}) => plain(app.context._screwTypedLengths(text, { ...choices, ...overrides }));
    assert.deepEqual(typed('6, 8, 10-20'), ['6', '8', '10', '12', '14', '16', '18', '20']);
    assert.deepEqual(typed('7 9mm; 500, abc'), ['7', '9']);
    assert.deepEqual(typed('1-1/4, 1/2-1', { system: 'inch' }), ['1-1/4', '1/2', '5/8', '3/4', '7/8', '1']);

    choices.lengths.metric = ['12', '6'];
    choices.drive = 'hex';
    const labels = app.context._screwLabels(choices, '8');
    assert.deepEqual(plain(labels.map(tag => tag.texts)), [['M3×6', 'Socket'], ['M3×8', 'Socket'], ['M3×12', 'Socket']]);
    assert.equal(labels[0].leftLayout, '2h');
    assert.equal(labels[0].icons[0].filename, 'gen_screw_socket_300_600.svg');
    assert.equal(labels[0].icons[1].filename, 'mechanical_screw_drive_hex.svg');
    // Auto picked a size on which every screw is at its real size.
    for (const tag of labels) assert.equal(app.context._screwScaledReason(tag), '');

    choices.drive = '';
    choices.second = 'material';
    choices.material = ' Brass ';
    choices.lengths.metric = ['8'];
    assert.deepEqual(plain(app.context._screwLabels(choices, '')[0].texts), ['M3×8', 'Brass']);
    assert.equal(app.context._screwLabels(choices, '')[0].size, '1u');
    choices.material = '';
    assert.equal(app.context._screwLabels(choices, '')[0].rightLayout, '1');
});

test('screws too large for a label are said to be', () => {
    const app = loadApp();
    const choices = { ...app.context._screwDefaultChoices(), size: '1u' };
    choices.lengths.metric = ['40'];
    assert.match(app.context._screwScaledReason(app.context._screwLabels(choices, '')[0]), /long/);
    choices.threads.metric = 'M8';
    choices.lengths.metric = ['10'];
    assert.match(app.context._screwScaledReason(app.context._screwLabels(choices, '')[0]), /Head/);
});

test('adding skips labels you already have and can be undone', () => {
    const app = loadApp();
    const choices = app.context._screwDefaultChoices();
    choices.lengths.metric = ['8'];
    assert.equal(app.context._screwAddLabels(app.context._screwLabels(choices, '')), true);
    choices.lengths.metric = ['6', '8'];
    assert.equal(app.context._screwAddLabels(app.context._screwLabels(choices, '')), true);
    assert.deepEqual(plain(app.state.tags.map(tag => tag.texts[0])), ['M3×6', 'M3×8']);
    assert.equal(app.context._screwAddLabels(app.context._screwLabels(choices, '')), false);
});

test('stored builder choices are only trusted when offered', () => {
    const app = loadApp({
        storage: { infinitygrid_screw_builder: JSON.stringify({ head: 'constructor', threads: { metric: 'M99' }, lengths: { metric: ['8', '<b>', 5] }, size: 'x', material: 7 }) }
    });
    const choices = plain(app.context._screwLoadChoices());
    assert.equal(choices.head, 'socket');
    assert.equal(choices.threads.metric, 'M3');
    assert.deepEqual(choices.lengths.metric, ['8']);
    assert.equal(choices.size, 'auto');
    assert.equal(choices.material, '');
});
