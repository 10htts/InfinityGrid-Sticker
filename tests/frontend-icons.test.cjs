const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { loadApp } = require('./frontend-harness.cjs');

const FILES = fs.readdirSync(path.join(__dirname, '..', 'Icons_SVG')).filter(file => file.endsWith('.svg')).sort();
const PATH = 'M10 10L90 10L90 90Z';
const plain = value => JSON.parse(JSON.stringify(value));
const shared = (hex, extra = {}) => ({ id: hex, filename: `community_${hex}.svg`, name: 'Shared thing', group: 'Mechanical / Brackets', tags: [], ...extra });
const own = (id, extra = {}) => ({ filename: `my_${id}.svg`, name: 'My bracket', group: 'My icons', path: PATH, ...extra });

function iconsApp({ files = FILES, community = [], icons = [], iconTags = {}, storage } = {}) {
    const app = loadApp({ storage });
    app.context.testData = JSON.stringify({ files, community, icons, iconTags });
    app.evaluate(`{
        const data = JSON.parse(testData);
        ICONS_FILES = data.files;
        COMMUNITY_ICONS = data.community;
        state.icons = data.icons.map(normalizeMyIcon);
        state.iconTags = data.iconTags;
        rebuildIconCatalog();
    }`);
    const search = (query, filter) => plain(app.context.searchIcons(query, filter).map(icon => icon.filename));
    const suggest = (text, limit) => plain(app.context.suggestIcons(text, limit).map(icon => icon.filename));
    return { ...app, search, suggest, catalog: () => app.evaluate('ICONS_CATALOG') };
}

test('every built-in file has a name, and every name and alias points at a file', () => {
    const app = loadApp();
    const info = plain(app.evaluate('BUILTIN_ICON_INFO'));
    assert.deepEqual(Object.keys(info).sort(), FILES);
    for (const [file, { name, group, tags }] of Object.entries(info)) {
        assert.match(group, /^\S[^/]* \/ [^/]+$/, file);
        assert.ok(tags.length >= 1 && tags.length <= 12, file);
        assert.ok(tags.every(tag => tag === tag.toLowerCase().trim() && tag), file);
        assert.ok(name, file);
    }
    const names = Object.values(info).map(item => item.name.toLowerCase());
    assert.equal(new Set(names).size, names.length, 'names must be distinguishable');
    for (const [old, target] of Object.entries(app.evaluate('ICON_ALIASES'))) {
        assert.ok(FILES.includes(target), `${old} -> ${target}`);
        assert.ok(!FILES.includes(old), old);
    }
});

test('a backup from the fork gets the current icon names', () => {
    const app = loadApp();
    const label = app.context.normalizeTag({ icons: [{ svg: 'bearing.svg' }, { svg: '2eyes.svg' }] });
    assert.deepEqual(plain(label.icons.map(icon => icon.filename)), ['mechanical_bearing_balls.svg', 'mechanical_spring_2eyes.svg']);
});

test('hostile shared icons are dropped or cleaned', () => {
    const app = iconsApp({ community: [
        null, 7, 'x', shared('0000000000000001', { filename: '../../etc/passwd.svg' }),
        shared('0000000000000002', { filename: 'mechanical_nut_hex.svg' }),
        shared('0000000000000003', { name: 42 }),
        shared('0000000000000004', { name: '<img src=x onerror=alert(1)>\u202e', group: { a: 1 }, tags: 'not, a, list', author: 'someone' }),
        shared('0000000000000005', { name: 'n'.repeat(500), group: 'a/b/c/d', tags: Array(100).fill(0).map((_, i) => `t${i}`) }),
        shared('0000000000000005', { name: 'twice' })
    ] });
    const found = app.catalog().filter(icon => icon.source === 'community');
    assert.equal(found.length, 2);
    const [nasty, long] = ['4', '5'].map(end => app.context.getIconMetadata(`community_000000000000000${end}.svg`));
    assert.equal(nasty.group, 'Other');
    assert.ok(!nasty.displayName.includes('\u202e'));
    assert.equal(nasty.author, undefined);
    assert.ok(long.displayName.length <= 60 && long.tags.length <= 20);
    assert.equal(long.group, 'A / B');
    assert.equal(app.context.getIconMetadata('mechanical_nut_hex.svg').source, 'builtin');
    assert.equal(app.context.getIconMetadata('__proto__'), null);
    app.evaluate('COMMUNITY_ICONS = { length: 1 }; rebuildIconCatalog()');
    assert.equal(app.catalog().length, FILES.length);
});

test('words come from the file list, the publisher, your own icons and your additions', () => {
    const app = iconsApp({
        community: [shared('00000000000000aa', { tags: ['Zebra'] })],
        icons: [own('abc123def', { tags: ['giraffe'] })],
        iconTags: { 'mechanical_nut_hex.svg': ['okapi'], 'community_00000000000000aa.svg': ['ibex'] }
    });
    assert.deepEqual(app.search('zebra'), ['community_00000000000000aa.svg']);
    assert.deepEqual(app.search('ibex'), ['community_00000000000000aa.svg']);
    assert.deepEqual(app.search('giraffe'), ['my_abc123def.svg']);
    assert.deepEqual(app.search('okapi'), ['mechanical_nut_hex.svg']);
});

test('your published icon is listed once, and a deleted one keeps its name', () => {
    const published = own('abc123def', { published: { id: '00000000000000bb' } });
    const app = iconsApp({
        community: [shared('00000000000000bb', { name: 'My bracket' })],
        icons: [published, own('gone12345', { name: 'Gone', archived: true })]
    });
    assert.deepEqual(app.search('bracket'), ['my_abc123def.svg']);
    assert.deepEqual(app.search('gone'), []);
    assert.equal(app.context.getIconDisplayName({ filename: 'my_gone12345.svg' }), 'Gone');
    assert.equal(app.context.getIconMetadata('community_00000000000000bb.svg').displayName, 'My bracket');
});

test('unknown built-in files fall back to their filename', () => {
    const app = iconsApp({ files: ['garden_hose_quick-release.svg'] });
    const [icon] = app.catalog();
    assert.equal(icon.displayName, 'Quick release');
    assert.equal(icon.group, 'Garden / Hose');
});

test('realistic searches find the right icon first', () => {
    const app = iconsApp();
    const cases = {
        'allen bolt': /socket-head|button_head|cap_socket|countersunk/, 'socket head': /screw_socket-head\.svg/,
        'shcs': /screw_socket-head/, 'grub screw': /setscrew/, 'wood screw': /screw_screw|wood/, 'torx': /drive_torx/,
        'phillips': /drive_phillips/, 'philips': /drive_phillips/, 'allen key': /drive_hex/, 'm3 nut': /nut_/,
        'nyloc': /nut_hex\.svg/, 't nut': /t-nut|tslot/, 'washer': /washer_/, 'washer 5mm': /washer_/,
        'star washer': /washer_lock/, 'o ring': /washer_outline/, 'circlip': /snapring/, 'e clip': /snapring\.svg/,
        'aa battery': /battery_round/, 'batteries': /battery/, 'cr2032': /coin-cell/, '9v': /battery_9v/,
        'ring terminal': /terminal_ring/, 'ferrule': /terminal_crimp/, 'spade': /spade/, 'dupont': /dupont/,
        'usb c': /usbc/, 'type-c': /usbc/, 'ethernet': /rj45/, 'xt60': /xt60/, 'zip tie': /cabletie/,
        'led': /led_5mm/, '5mm led': /led_5mm/, 'resistors': /resistor|potentiometer/, 'mosfet': /transistor/,
        'arduino': /nano/, 'sd card': /sd_card/, 'microswitch': /limitswitch/, 'heim joint': /rod-end/,
        '608': /bearing/, 'heat insert': /insert_heat/, 'lm8uu': /linear/, 'fuse': /fuse/, 'wago': /wago/,
        'spring': /mechanical_spring/, 'fastener countersunk': /countersunk|flat_head|screw_screw/
    };
    for (const [query, expected] of Object.entries(cases)) assert.match(app.search(query)[0] || '', expected, query);
    assert.equal(app.search('ring terminal')[0], 'electrical_terminal_ring.svg');
});

test('search needs every word, forgives one typo only when nothing else matches', () => {
    const app = iconsApp();
    assert.deepEqual(app.search('washer resistor'), []);
    assert.match(app.search('resistr')[0], /resistor/);
    assert.match(app.search('wahser')[0], /washer/);
    assert.match(app.search('capaciter')[0], /capacitor/);
    assert.deepEqual(app.search('nutz'), []);
    assert.deepEqual(app.search('zzzzzz'), []);
    assert.deepEqual(app.search('!!!'), []);
    assert.equal(app.search('').length, FILES.length);
    assert.deepEqual(app.search('rÉsistor'), app.search('resistor'));
    assert.ok(app.search('screw', { group: 'Fasteners / Screw drives' }).every(file => file.includes('drive')));
    assert.deepEqual(app.search('screw', { source: 'mine' }), []);
});

test('suggestions are confident, or there are none', () => {
    const app = iconsApp();
    const cases = {
        'M3x8 socket head': /screw_socket-head/, 'washer 5mm': /washer_/, '9V': /battery_9v/, 'AA': /battery_round/,
        'M3 nuts': /nut_/, '470 ohm resistor': /resistor/, 'USB C cables': /usbc/, 'Zip ties': /cabletie/,
        'M4 grub screws': /setscrew/, 'resis': /resistor/, 'wire nuts': /twist|nut/, 'LEDs': /led_5mm/
    };
    for (const [text, expected] of Object.entries(cases)) assert.match(app.suggest(text)[0] || '', expected, text);
    for (const text of ['', '   ', 'M3', 'M3x8', '5mm', '12', '10 x 20', '100', 'misc stuff', 'kitchen', 'Grandma',
        'head', 'small parts', 'wall plugs', 'M2.5', 'xyz']) {
        assert.deepEqual(app.suggest(text), [], text);
    }
    assert.equal(app.suggest('screw', 3).length, 3);
});

test('shared icons cannot push their way into suggestions with their words', () => {
    const spam = shared('00000000000000cc', { name: 'Buy now', tags: ['washer', 'nut', 'resistor', 'flat washer'] });
    const named = shared('00000000000000dd', { name: 'Flat washer deluxe' });
    const app = iconsApp({ community: [spam, named] });
    const found = app.suggest('flat washer', 20);
    assert.ok(!found.includes(spam.filename));
    assert.ok(found.includes(named.filename));
    assert.match(found[0], /^mechanical_washer/);
    assert.ok(found.indexOf(named.filename) === found.length - 1);
    app.context.commitTags([app.context.normalizeTag({ icons: [{ filename: spam.filename }], texts: ['x'] })]);
    assert.ok(app.suggest('washer', 20).includes(spam.filename));
});

test('search and suggestions stay quick with 3,000 icons', () => {
    const community = Array.from({ length: 3000 }, (_, i) => shared(i.toString(16).padStart(16, '0'),
        { name: `Bracket number ${i}`, tags: ['shelf', `word${i}`, 'corner mount'] }));
    const app = iconsApp({ community });
    const queries = ['b', 'br', 'bra', 'bracket', 'shelf bracket', 'brakcet', 'qqqqqq', 'corner mount 12'];
    app.search('qqqqqq');
    const start = performance.now();
    for (const query of queries) { app.search(query); app.suggest(query); }
    const each = (performance.now() - start) / queries.length;
    assert.ok(each < 100, `${each} ms per keystroke`);
});

/** Just enough of an element to press keys and move the focus in. */
function fakeElement() {
    const listeners = {};
    const parts = {};
    return {
        parts, dataset: {}, style: {}, value: '', innerHTML: '',
        querySelector: selector => parts[selector] ??= fakeElement(),
        querySelectorAll: () => [],
        addEventListener: (type, run) => { (listeners[type] ??= []).push(run); },
        fire(type, event = {}) { (listeners[type] || []).forEach(run => run({ preventDefault() {}, stopPropagation() {}, ...event })); },
        setAttribute() {}, replaceChildren() {}, insertAdjacentHTML() {}, focus() {}, contains: () => false
    };
}

test('Enter that ends a word of an input method picks no icon and adds no search word', () => {
    const app = iconsApp();
    const { context } = app;
    const composing = [{ key: 'Enter', isComposing: true }, { key: 'Enter', isComposing: false, keyCode: 229 }];

    const root = fakeElement();
    const create = context.document.createElement;
    context.document.createElement = () => root;
    const picked = [];
    context.createIconPicker(fakeElement(), { onPick: name => picked.push(name) });
    context.document.createElement = create;
    const search = root.parts.input;
    search.value = 'nut';
    search.fire('input');
    root.parts['.icon-grid'].parts['[data-icon]'] = { dataset: { icon: 'mechanical_nut_hex.svg' } };
    composing.forEach(event => search.fire('keydown', event));
    assert.deepEqual(picked, []);
    search.fire('keydown', { key: 'Enter' });
    assert.deepEqual(picked, ['mechanical_nut_hex.svg']);

    const dialog = fakeElement();
    context.openDialog = () => ({ element: dialog, close() {} });
    context.hydratePreviews = () => {};
    context.openIconDetails('mechanical_nut_hex.svg');
    const words = dialog.parts['#iconWordInput'];
    words.value = 'mutt';
    composing.forEach(event => words.fire('keydown', event));
    assert.deepEqual(plain(app.state.iconTags), {});
    words.fire('keydown', { key: 'Enter' });
    assert.deepEqual(plain(app.state.iconTags), { 'mechanical_nut_hex.svg': ['mutt'] });
});

test('a tile redrawn behind a dialog gets the focus back when the dialog closes', () => {
    const { context } = iconsApp();
    const { document } = context;
    let open = null;
    let tiles = [];
    const body = document.activeElement = document.body;
    const heard = {};
    document.addEventListener = (type, run) => { (heard[type] ??= []).push(run); };
    document.querySelector = selector => selector === 'dialog[open]' ? open : null;
    const grid = fakeElement();
    grid.contains = element => tiles.includes(element);
    grid.querySelectorAll = () => tiles;
    const focus = element => {
        if (grid.contains(document.activeElement)) grid.fire('focusout', { target: document.activeElement });
        document.activeElement = element;
        if (grid.contains(element)) grid.fire('focusin', { target: element });
    };
    grid.replaceChildren = () => { tiles = []; };
    const create = document.createElement;
    document.createElement = () => Object.assign(fakeElement(), {
        insertAdjacentHTML: (place, html) => {
            tiles.push(...html.split(' ').filter(Boolean).map(name => {
                const tile = Object.assign(fakeElement(), { dataset: name === 'draw' ? {} : { icon: name }, getAttribute: () => null });
                tile.focus = () => focus(tile);
                return tile;
            }));
        }
    });
    const pages = context._iconsPagedGrid(grid, null);
    document.createElement = create;
    const show = (...names) => pages.set(names, name => `${name} `);
    /** Open a dialog from a tile, redraw the tiles, and close it: the browser cannot give the focus back. */
    const visit = (index, ...names) => {
        focus(tiles[index]);
        open = {};
        focus({});
        show(...names);
        open = null;
        document.activeElement = body;
        (heard.close || []).forEach(run => run());
        return tiles.indexOf(document.activeElement);
    };
    show('draw', 'a.svg', 'b.svg');
    assert.equal(visit(2, 'draw', 'new.svg', 'a.svg', 'b.svg'), 3, 'the same icon');
    assert.equal(visit(0, 'newer.svg', 'draw', 'new.svg', 'a.svg'), 1, 'the tile for drawing');
    assert.equal(visit(3, 'draw', 'new.svg'), 0, 'a deleted icon leaves the first');

    document.activeElement = body;
    grid.fire('focusout', {});
    heard.close.forEach(run => run());
    assert.equal(document.activeElement, body, 'a dialog that was opened elsewhere changes nothing');
});
