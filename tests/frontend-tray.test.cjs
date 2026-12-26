const assert = require('node:assert/strict');
const test = require('node:test');
const { loadApp } = require('./frontend-harness.cjs');

const STORAGE_KEY = 'infinitygrid_tags';
const plain = value => JSON.parse(JSON.stringify(value));

function trayApp(labels = ['a', 'b', 'c'], options = {}) {
    const app = loadApp({ ...options, globals: { console: { ...console, error() {} }, ...options.globals } });
    const { context } = app;
    app.notices = [];
    context.showNotice = (message, tone, action) => app.notices.push({ message, tone, action });
    context.commitTags(labels.map(label => context.normalizeTag(typeof label === 'string'
        ? { id: label, leftLayout: '0', texts: [label, ''] } : label)));
    app.ids = () => app.state.tags.map(tag => tag.id).join(' ');
    app.selected = () => [...context.getSelectedIds()].join(' ');
    return app;
}

test('lists and ranges expand, and lines split into two', () => {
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

test('cells pasted from a spreadsheet, quoted ones included', () => {
    const { context } = loadApp();
    const parse = text => plain(context.parseBulkText(text));
    assert.deepEqual(parse('"1/4"" bolt"\t"coarse"\r\nM3\t"cap\nscrew"\r\n'), [['1/4" bolt', 'coarse'], ['M3', 'cap screw']]);
    assert.deepEqual(parse('"a|b"\tc'), [['a|b', 'c']]);
    assert.deepEqual(parse('"two\nlines"'), [['two', 'lines']]);
    assert.deepEqual(parse('12" rod\n"Odds" and ends\n"open'), [['12" rod', ''], ['"Odds" and ends', ''], ['"open', '']]);
    assert.deepEqual(parse('\t\n\t\t'), []);
});

test('a copies column stays within 1 to 99', () => {
    const { context } = loadApp();
    const copies = text => [...context.parseBulkText(text)].map(row => [...row, row.copies ?? 1]);
    assert.deepEqual(plain(copies('Bearing | 608 | 22')), [['Bearing', '608 22', 1]], 'a number counts copies only in a spreadsheet');
    assert.deepEqual(plain(copies('M3 | x12\nM4\tnut\t3\nR | 100\nx4\nM5 | pan | ×2\nM6\t\t7')),
        [['M3', '', 12], ['M4', 'nut', 3], ['R', '100', 1], ['x4', '', 1], ['M5', 'pan', 2], ['M6', '', 7]]);
    for (const bad of ['a | x0', 'a | x100', 'a\tb\t500']) assert.throws(() => context.parseBulkText(bad), /Copies go from 1 to 99/);
});

test('bulk labels copy a design without sharing its identity', () => {
    const { context } = loadApp();
    const icon = { svg: 'mechanical_nut_hex.svg', name: 'hex' };
    const template = context.normalizeTag({
        id: 'origin', size: '2u', labelShape: 'cullenect', icons: [icon, null], texts: ['old', ''], contentColor: '#ff0000',
        copies: 9, sections: [{ texts: ['other', ''] }]
    });
    const tags = context.buildBulkTags([['M3', ''], ['M4', 'Nyloc']], template);
    assert.deepEqual(plain(tags.map(tag => [tag.size, tag.labelShape, tag.rightLayout, tag.contentColor, tag.copies ?? 1, tag.sections ?? null])),
        [['2u', 'cullenect', '1', '#ff0000', 1, null], ['2u', 'cullenect', '2', '#ff0000', 1, null]]);
    assert.equal(new Set(['origin', ...tags.map(tag => tag.id)]).size, 3);
    assert.notEqual(tags[0].icons[0], tags[1].icons[0]);
    assert.notEqual(tags[0].icons[0], template.icons[0]);
    assert.equal(tags[1].name, 'M4 Nyloc');
});

test('icons are picked only when a line names them, and can be cleared', () => {
    const app = trayApp([{ id: 'nut', leftLayout: '1', icons: [{ svg: 'mechanical_nut_hex.svg' }, null], texts: ['M3', ''] }]);
    const { context } = app;
    context.getIconMetadata = filename => (filename === 'mechanical_washer_flat.svg' ? { displayName: 'Flat washer', tags: [] } : null);
    context.suggestIcons = () => [{ filename: 'mechanical_washer_flat.svg' }];
    context.suggestScrew = text => (text.startsWith('M3x8') ? { filename: 'gen_screw_x.svg', label: 'Screw' } : null);
    const icons = (options = {}) => context.planBulkLabels('M3x8\nWashers M5\nFuses', options).tags.map(tag => tag.icons[0]?.filename ?? tag.leftLayout);
    assert.deepEqual(plain(icons()), ['gen_screw_x.svg', 'mechanical_washer_flat.svg', '0'], 'the workbench icon is not copied');
    assert.deepEqual(plain(icons({ template: app.state.tags[0] })), ['gen_screw_x.svg', 'mechanical_washer_flat.svg', 'mechanical_nut_hex.svg']);
    assert.deepEqual(plain(icons({ pickIcons: false })), Array(3).fill('mechanical_nut_hex.svg'));
    assert.deepEqual(plain(icons({ cleared: new Set(['Washers M5\t']) })), ['gen_screw_x.svg', '0', '0']);
});

test('a list is added on top in order, with one undo', () => {
    const app = trayApp(['old']);
    const { tags } = app.context.planBulkLabels('one\ntwo | x3\none', { pickIcons: false });
    assert.equal(app.context.addBulkLabels(tags), true);
    assert.deepEqual(plain(app.state.tags.map(tag => [tag.texts[0], tag.copies ?? 1])), [['one', 1], ['two', 3], ['one', 1], ['old', 1]]);
    assert.equal(new Set(app.state.tags.map(tag => tag.id)).size, 4);
    app.notices.at(-1).action.run();
    assert.equal(app.ids(), 'old');
});

test('selection follows the search, ranges work and deleted labels are forgotten', () => {
    const app = trayApp(['a1', 'a2', 'b1', 'b2']);
    const { context } = app;
    context.traySetQuery('a');
    context.traySelectShown();
    context.traySetQuery('');
    assert.equal(app.selected(), 'a1 a2');
    context.trayToggle('a1', false);
    context.trayToggle('b2', true, { range: true });
    assert.equal(app.selected(), 'a1 a2 b1 b2', 'from the last click to this one');
    context.trayToggle('b1', false, { range: true });
    assert.equal(app.selected(), 'a1 a2');
    context.removeTags(new Set(['a1']));
    assert.equal(app.selected(), 'a2');
    context.trayDeleteSelected();
    assert.equal(app.ids(), 'b1 b2');
    app.notices.at(-1).action.run();
    assert.equal(app.ids(), 'a2 b1 b2');
});

test('search covers texts, compartments and icon words', () => {
    const app = trayApp([{
        id: 'x', leftLayout: '1', icons: [{ svg: 'mechanical_nut_hex.svg', name: 'Hex nut' }, null], texts: ['M3', 'Zinc'],
        sections: [{ leftLayout: '0', texts: ['Spare', ''] }]
    }]);
    app.context.setIconTags('mechanical_nut_hex.svg', ['sechskant']);
    const found = query => app.context.trayMatches(app.state.tags[0], query);
    for (const query of ['m3 zinc', 'SPARE', 'hex nut', 'sechskant', '']) assert.ok(found(query), query);
    assert.ok(!found('m3 washer'));
});

test('copies and style changes save once and can be undone', () => {
    const app = trayApp(['a', 'b', 'c']);
    const { context } = app;
    const before = plain(app.state.tags);
    context.trayToggle('a', true);
    context.trayToggle('c', true);
    context.trayCopySelected(500);
    assert.deepEqual(plain(app.state.tags.map(tag => tag.copies ?? 1)), [99, 1, 99]);
    app.notices.at(-1).action.run();
    assert.deepEqual(plain(app.state.tags), before);
    context.trayStyleSelected({ size: '2u', labelShape: 'pred', contentColor: '#00ff00' });
    assert.deepEqual(plain(app.state.tags.map(tag => [tag.size, tag.labelShape, tag.texts[0]])),
        [['2u', 'pred', 'a'], ['1u', 'classic', 'b'], ['2u', 'pred', 'c']]);
    app.notices.at(-1).action.run();
    assert.deepEqual(plain(app.state.tags), before);
    assert.equal(context.trayWithCopies(app.state.tags[0], 0).copies, undefined);
});

test('a name is shown only when the picture does not say enough', () => {
    const app = trayApp([]);
    const needs = tag => app.context.trayNeedsName(app.context.normalizeTag(tag));
    assert.equal(needs({ leftLayout: '0', texts: ['M3', ''] }), false);
    assert.equal(needs({ leftLayout: '0', texts: ['A very long description of what is in this small bin', ''] }), true);
    assert.equal(needs({ leftLayout: '1', icons: [{ svg: 'mechanical_nut_hex.svg' }], texts: ['', ''] }), true);
    assert.equal(needs({ leftLayout: '0', texts: ['M3', ''], name: 'Drawer four' }), true);
});

test('1000 labels are searched, sorted, selected and changed together', () => {
    const app = trayApp(Array.from({ length: 1000 }, (_, index) => `t${index}`));
    const { context } = app;
    context.traySetQuery('t99');
    context.traySelectShown();
    assert.equal(context.getSelectedIds().size, 11);
    context.traySetQuery('');
    context.traySelectShown();
    context.trayCopySelected(2);
    assert.ok(app.state.tags.every(tag => tag.copies === 2));
    assert.deepEqual(plain(context.traySortTags(app.state.tags, 'name').slice(0, 3).map(tag => tag.name)), ['t0', 't1', 't2']);
    context.trayDeleteSelected();
    assert.equal(app.state.tags.length, 0);
});

test('an import says what is new, what repeats and what cannot be read', () => {
    const app = trayApp(['have']);
    const { context } = app;
    const icon = { filename: 'my_abc123def.svg', name: 'Bracket', path: 'M10 10L90 10L90 90Z' };
    const label = id => ({ id, texts: [id, ''], leftLayout: '0' });
    const found = context.inspectBackup(JSON.stringify({
        tags: [label('have'), label('new'), label('new'), { size: '9u' }, null, { id: '"><img src=x onerror=1>' }],
        icons: [icon, { filename: 'my_abc123def.svg', path: '<script>' }],
        iconTags: { 'mechanical_nut_hex.svg': ['bolt'] }
    }));
    assert.deepEqual(plain([found.tags.length, found.newTags, found.icons.length, found.newIcons, found.repeated]), [3, 1, 1, 1, 1]);
    assert.deepEqual(plain(found.problems.map(({ kind, number }) => `${kind} ${number}`)), ['Label 4', 'Label 5', 'Label 6', 'Icon 2']);
    assert.equal(app.state.tags.length, 1, 'nothing is added before the person agrees');

    assert.equal(context.addBackup(found), 1);
    assert.equal(app.ids(), 'new have');
    assert.equal(app.state.icons.length, 1);
    app.notices.at(-1).action.run();
    assert.equal(app.ids(), 'have');
    assert.equal(app.state.icons.length, 0);
    assert.deepEqual(plain(app.state.iconTags), {});
});

test('labels from the nerif-tafu fork import', () => {
    const app = trayApp([]);
    const found = app.context.inspectBackup(JSON.stringify({ version: 1, tags: [
        { id: 'a', size: '0.3u', leftLayout: '1', rightLayout: '1', icons: [{ svg: 'mechanical_nut_hex.svg' }, null], texts: ['M3', ''] },
        { id: 'b', size: '0.5u', leftLayout: '0', rightLayout: '2c', texts: ['M3', 'M4'], preview: 'data:x' }
    ] }));
    assert.equal(found.problems.length, 0);
    assert.equal(app.context.addBackup(found), 2);
});

test('text that is no backup is refused', () => {
    const { context } = loadApp();
    for (const bad of ['', 'nope', 'null', '3', '{}', '{"tags":1}']) assert.throws(() => context.inspectBackup(bad), /not an InfinityGrid backup/);
    assert.throws(() => context.inspectBackup(' '.repeat(11 * 1024 * 1024)), /smaller than 10 MB/);
});

test('a backup of unreadable data is the stored text itself', () => {
    const app = loadApp({ storage: { [STORAGE_KEY]: '{broken' }, globals: { console: { ...console, error() {} } } });
    app.context.showNotice = () => {};
    app.context.loadFromStorage();
    const file = app.context.backupFile();
    assert.equal(file.text, '{broken');
    assert.match(file.fileName, /^infinitygrid-unreadable-data-\d{4}-\d\d-\d\d\.json$/);
});

test('list preview distinguishes copies from a literal suffix on the second line', () => {
    const { context } = loadApp();
    const tags = suffix => context.buildBulkTags(context.parseBulkText('M3x{6,8,10} | Socket head' + suffix), context.normalizeTag({}));
    const pair = tags(' | x2');
    assert.equal(context.describeBulkCount(pair), '3 designs · 6 labels to print');
    assert.ok(pair.every(tag => tag.texts[1] === 'Socket head' && tag.copies === 2));
    assert.equal(context.describeBulkCount(tags(' x2')), '3 labels');
    assert.equal(tags(' x2')[0].texts[1], 'Socket head x2');
});
