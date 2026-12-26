const assert = require('node:assert/strict');
const test = require('node:test');
const { loadApp } = require('./frontend-harness.cjs');

const first = 'gen_screw_socket_300_800.svg';
const next = 'gen_screw_socket_400_2000.svg';

function workbench(tags = []) {
    const app = loadApp({ storage: { infinitygrid_tags: JSON.stringify(tags) } });
    const { context, evaluate } = app;
    evaluate('loadSettings(); loadIcons(); loadFromStorage(); initMaker();');
    return {
        ...app,
        type(value, index = 0, section = 0) {
            context._makerTypeText({ dataset: { section, index, key: `text-${section}-${index}` }, value });
        },
        get label() { return context.getWorkbenchTag(); }
    };
}

test('Draw this previews both lines and the next screw updates during typing as one undo step', () => {
    const app = workbench();
    const { context, evaluate } = app;
    app.type('M3x8');
    // Capture the actual offer without installing a DOM for the rest of the workbench.
    const note = evaluate('_makerView = { note: {} }; _makerRenderNote(); _makerView.note.innerHTML');
    assert.match(note, /Draw this M3 × 8 socket head screw/);
    assert.match(note, /Second line “Socket”/);
    context._makerRender = () => {};
    evaluate('_makerAcceptScrew(); _makerView = null;');
    assert.match(context._makerScrewNote(app.label), /M3 × 8 socket head screw · Real size/);
    context._makerAdd();
    for (const part of ['M', 'M4', 'M4x', 'M4x2', 'M4x20']) app.type(part);
    assert.equal(app.label.icons[0].filename, next);
    assert.equal(app.label.icons[0].svg, next);
    assert.equal(app.label.icons[0].name, 'M4 × 20 socket head screw');
    assert.match(context._makerScrewNote(app.label), /M4 × 20 socket head screw · Scaled to fit/);
    assert.equal(app.label.texts[0], 'M4x20');
    context._makerUndo();
    assert.equal(app.label.icons[0].filename, first);
    assert.equal(app.label.texts[0], 'M3×8');
    context._makerRedo();
    context._makerAdd();
    const saved = JSON.parse(app.storage.get('infinitygrid_tags'));
    assert.deepEqual(saved.map(tag => tag.icons[0].filename), [next, first]);
    assert.ok(context.layoutLabel(saved[0])[0].w > context.layoutLabel(saved[1])[0].w);
});

test('loading a legacy screw never rewrites it and only the edited compartment follows a valid size', () => {
    const button = 'gen_screw_button_300_800.svg';
    const drive = 'mechanical_screw_drive_hex.svg';
    const old = {
        id: 'legacy', texts: ['M4x20', 'Socket'], rightLayout: '2', icons: [{ filename: first }],
        sections: [{ texts: ['M3×8', 'Bin A'], leftLayout: '2h', rightLayout: '2', icons: [{ filename: button }, { filename: drive }] }]
    };
    const app = workbench([old]);
    const { context } = app;
    context.loadLabel(old.id);
    context._makerDone();
    assert.equal(app.storage.get('infinitygrid_tags'), JSON.stringify([old]));
    context.loadLabel(old.id);
    app.type('M4x2', 0, 1);
    app.type('M4x220', 0, 1);
    assert.equal(app.label.sections[0].icons[0].filename, button, 'no partial screw for an invalid size');
    app.type('M4x20', 0, 1);
    context._makerDone();
    const [saved] = JSON.parse(app.storage.get('infinitygrid_tags'));
    assert.equal(saved.icons[0].filename, first);
    assert.equal(saved.sections[0].texts[1], 'Bin A');
    assert.deepEqual(saved.sections[0].icons.map(icon => icon.filename), ['gen_screw_button_400_2000.svg', drive]);
});

test('choosing or removing an icon breaks the link, including drawn and shared art', () => {
    const app = workbench([{ id: 'one', texts: ['M3×8'], icons: [{ filename: first }] }]);
    const { context } = app;
    context.loadLabel('one');
    for (const filename of ['mechanical_screw_socket-head.svg', 'my_probe.svg', 'community_probe.svg', null]) {
        context._makerPickIcon(filename);
        app.type('M4x20');
        assert.equal(app.label.icons[0]?.filename ?? null, filename);
        context._makerUndo();
        context._makerUndo();
        assert.equal(app.label.icons[0].filename, first);
    }
});

test('the chosen head follows explicit changes and survives inch sizes and wood sizes', () => {
    const { updatedScrewFilename } = loadApp().context;
    assert.equal(updatedScrewFilename(first, ['M3×8', 'Pan']), 'gen_screw_pan_300_800.svg');
    assert.equal(updatedScrewFilename('gen_screw_hex_300_800.svg', ['1/4 × 3/4']), 'gen_screw_hex_635_1905.svg');
    assert.equal(updatedScrewFilename('gen_screw_wood_300_800.svg', ['4×40', 'Box A']), 'gen_screw_wood_400_4000.svg');
    assert.equal(updatedScrewFilename('gen_unknown.svg', ['M4x20', 'Socket']), 'gen_unknown.svg');
});

test('editing a text-only layout cannot bring back a hidden screw', () => {
    const app = workbench([{ id: 'one', texts: ['M3×8'], icons: [{ filename: first }] }]);
    app.context.loadLabel('one');
    app.context._makerChangeCell({ leftLayout: '0' });
    app.type('M4x20');
    assert.equal(app.label.leftLayout, '0');
    assert.equal(app.label.icons[0], null);
});
