const assert = require('node:assert/strict');
const test = require('node:test');
const { loadApp } = require('./frontend-harness.cjs');

const STORAGE_KEY = 'infinitygrid_tags';
const PATH = 'M10 10L90 10L90 90Z';

function tag(id = 'existing', overrides = {}) {
    return {
        id, name: 'Existing label', size: '1u', labelShape: 'classic', leftLayout: '0', rightLayout: '1',
        icons: [null, null], texts: ['Existing', ''], textAlign: 'center',
        iconSize: 100, textSize: 100, createdAt: 123, ...overrides
    };
}

function storeApp(options = {}) {
    const notices = [];
    const app = loadApp({ ...options, globals: { console: { ...console, error() {} }, ...options.globals } });
    app.context.showNotice = (...args) => notices.push(args);
    return { ...app, state: app.state, notices };
}

function icon(filename = 'my_abc123def.svg', overrides = {}) {
    return { filename, name: 'Bracket', group: 'Mechanical / Brackets', path: PATH, ...overrides };
}

const plain = value => JSON.parse(JSON.stringify(value));

test('an import with one bad label changes nothing', () => {
    const app = storeApp();
    app.context.commitTags([tag()]);
    const before = app.storage.get(STORAGE_KEY);
    assert.throws(() => app.context.importBackup(JSON.stringify([tag('new-valid'), tag('bad', { size: 'unsupported' })])), /Label 2: Unknown size/);
    assert.throws(() => app.context.importBackup(JSON.stringify({ tags: [tag('x')], icons: [icon('my_abc123def.svg', { path: 'M0 0"/><script>' })] })), /Icon 1/);
    for (const bad of ['null', '{}', '3', '{"tags":5}']) assert.throws(() => app.context.importBackup(bad));
    assert.equal(app.storage.get(STORAGE_KEY), before);
    assert.equal(app.state.tags.length, 1);
    assert.equal(app.state.icons.length, 0);
});

test('an import adds only new labels and icons, and brings icon words along', () => {
    const app = storeApp();
    app.context.commitTags([tag()]);
    const backup = JSON.stringify({ tags: [tag('existing', { name: 'Changed' }), tag('new'), tag('new')], icons: [icon(), icon()], iconTags: { 'mechanical_nut_hex.svg': ['Bolt', 'bolt '], '../x': ['no'] } });
    assert.equal(app.context.importBackup(backup), 1);
    assert.deepEqual(plain(app.state.tags.map(item => item.id)), ['new', 'existing']);
    assert.equal(app.state.tags[1].name, 'Existing label');
    assert.equal(app.state.icons.length, 1);
    assert.deepEqual(plain(app.state.iconTags), { 'mechanical_nut_hex.svg': ['bolt'] });
    const restored = storeApp();
    restored.context.importBackup(JSON.stringify(app.context.buildBackup()));
    assert.deepEqual(plain(restored.state.tags), plain(app.state.tags));
    assert.deepEqual(plain(restored.state.icons), plain(app.state.icons));
    assert.deepEqual(plain(restored.state.iconTags), plain(app.state.iconTags));
});

test('of a published icon only its id is kept, and a backup does not tell', () => {
    const app = storeApp();
    app.context.saveMyIcon(icon(undefined, { published: { id: '0123456789abcdef', ownerKey: 'secret-owner-key' } }));
    assert.deepEqual(plain(app.state.icons[0].published), { id: '0123456789abcdef' });
    assert.ok(![...app.storage.values()].join().includes('secret-owner-key'));
    assert.equal(app.context.buildBackup().icons[0].published, undefined);
    assert.equal(app.context.normalizeMyIcon(icon(undefined, { published: { id: '../x' } })).published, undefined);
});

test('coloured areas are kept when they are well formed, and dropped when not', () => {
    const app = storeApp(), { normalizeMyIcon } = app.context;
    const areas = colors => plain(normalizeMyIcon(icon(undefined, { colors })).colors ?? null);
    const area = (color, path = PATH) => ({ color, path });
    assert.deepEqual(areas([area('#FF8800'), area('#00ff00')]), [area('#ff8800'), area('#00ff00')]);
    for (const bad of [undefined, null, [], 'red', [null, 3], [area('red')], [area('#fff')], [area('#ff0000" onload="x')], [area('#ff0000', 'M0 0<Z')], [{ color: '#ff0000' }]]) {
        assert.equal(areas(bad), null, JSON.stringify(bad));
    }
    assert.equal(areas([area('#ff0000'), area('#FF0000'), area('#ff0001'), area('#ff0002'), area('#ff0003'), area('#ff0004')]).length, 4);
    assert.deepEqual(areas([{ ...area('#ff0000'), extra: '<b>' }]), [area('#ff0000')]);

    app.context.saveMyIcon(icon(undefined, { colors: [area('#ff8800')] }));
    const restored = storeApp();
    restored.context.importBackup(JSON.stringify(app.context.buildBackup()));
    assert.deepEqual(plain(restored.state.icons), plain(app.state.icons));
    assert.deepEqual(plain(restored.state.icons[0].colors), [area('#ff8800')]);
    assert.equal(restored.context.getLocalIconSvg('my_abc123def.svg'),
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><path fill="#000" fill-rule="evenodd" d="${PATH}"/>`
        + `<path data-color="#ff8800" fill="#ff8800" fill-rule="evenodd" d="${PATH}"/></svg>`);
});

test('hostile ids, icon files and values are rejected or cleaned', () => {
    const app = storeApp();
    const { normalizeTag, normalizeMyIcon } = app.context;
    for (const bad of [
        { id: 'x" onerror="alert(1)' }, { icons: [{ svg: 'https://evil.test/a.svg' }] }, { icons: [{ svg: '../secret.svg' }] },
        { sections: [{}, {}, {}, {}] }, { sections: [{ leftLayout: '9' }] }, { copies: 0 }, { copies: 1.5 }, { copies: 1000 },
        { size: 'custom', customWidth: 5000 }, { size: 'custom', customHeight: NaN }, { texts: [{}] }, { iconSize: 0 }, { size: '__proto__' }
    ]) assert.throws(() => normalizeTag(tag('ok', bad)), undefined, JSON.stringify(bad));
    assert.equal(normalizeTag(tag('ok', { contentColor: 'red;}</style>' })).contentColor, undefined);
    for (const bad of [{ filename: 'mechanical_nut_hex.svg' }, { filename: 'my_../../x.svg' }, { path: '' }, { path: 'M0 0L1 1' }, { path: 'M0 0<Z' }]) {
        assert.throws(() => normalizeMyIcon(icon(undefined, bad)), undefined, JSON.stringify(bad));
    }
});

test('every label option survives saving and loading', () => {
    const app = storeApp();
    const full = app.context.normalizeTag(tag('full', {
        size: 'custom', labelShape: 'plain', customWidth: 62.5, customHeight: 20, copies: 7, contentColor: '#ff0000',
        sections: [{ leftLayout: '1t', rightLayout: '2c', icons: [{ svg: 'mechanical_nut_hex.svg' }], texts: ['a', 'b'] }]
    }));
    app.context.commitTags([full]);
    const again = storeApp({ storage: { [STORAGE_KEY]: app.storage.get(STORAGE_KEY) } });
    again.context.loadFromStorage();
    assert.deepEqual(plain(again.state.tags), plain([full]));
    assert.deepEqual(plain(again.context.getLabelSize(full)), { width: 62.5, height: 20 });
    assert.equal(again.context.getLabelSize({ ...full, labelShape: 'classic' }).height, 10.5, 'bin labels keep their height');
});

test('without storage everything works until the page is closed', () => {
    const app = loadApp({ globals: { localStorage: { getItem() { throw new Error('denied'); } } } });
    assert.equal(app.evaluate('STORAGE_BLOCKED'), true);
    app.context.loadFromStorage();
    assert.equal(app.context.commitTags([tag()]), true);
    assert.equal(app.state.tags.length, 1);
    assert.equal(storeApp().evaluate('STORAGE_BLOCKED'), false);
});

test('a full disk loses nothing that was already saved', () => {
    const app = storeApp();
    app.context.commitTags([tag()]);
    const before = app.storage.get(STORAGE_KEY);
    app.context.localStorage.setItem = () => { throw new Error('quota'); };
    assert.equal(app.context.commitTags([]), false);
    assert.equal(app.context.removeTags(new Set(['existing'])), false);
    assert.equal(app.context.clearAllTags(), false);
    assert.equal(app.context.saveMyIcon(icon()), false);
    assert.throws(() => app.context.importBackup(JSON.stringify([tag('new')])), /could not be saved/);
    assert.equal(app.state.tags.length, 1);
    assert.equal(app.state.icons.length, 0);
    assert.equal(app.storage.get(STORAGE_KEY), before);
    assert.ok(app.notices.every(([, tone]) => tone === 'error'));
});

test('unreadable saved labels are kept until a valid backup or an explicit clear replaces them', () => {
    const app = storeApp({ storage: { [STORAGE_KEY]: '{broken' } });
    app.context.loadFromStorage();
    assert.equal(app.context.commitTags([tag()]), false);
    assert.throws(() => app.context.importBackup('nope'));
    assert.equal(app.storage.get(STORAGE_KEY), '{broken');
    assert.equal(app.context.commitTags([tag()]), false, 'a failed import keeps the guard');
    assert.equal(app.context.importBackup(JSON.stringify([tag('restored')])), 1);
    assert.equal(JSON.parse(app.storage.get(STORAGE_KEY))[0].id, 'restored');
    const cleared = storeApp({ storage: { [STORAGE_KEY]: '{broken' } });
    cleared.context.loadFromStorage();
    assert.equal(cleared.context.clearAllTags(), true);
    assert.equal(cleared.storage.get(STORAGE_KEY), '[]');
});

/** Two tabs of one browser: the same storage, each with its own memory. */
function twoTabs(tags = []) {
    const one = storeApp();
    const two = storeApp();
    two.context.localStorage = one.context.localStorage;
    one.context.commitTags(tags);
    two.context.loadSavedData();
    return [one, two];
}

const ids = app => plain(app.state.tags.map(item => item.id));
const undo = app => app.notices.at(-1)[2].run();

test('undo takes back only its own change', () => {
    const app = storeApp();
    app.context.commitTags([tag('a'), tag('b')]);
    const copy = app.context.duplicateTag('a');
    assert.deepEqual(ids(app), ['a', copy.id, 'b']);
    undo(app);
    assert.deepEqual(ids(app), ['a', 'b']);

    app.context.removeTags(new Set(['a']));
    const later = app.notices.at(-1)[2];
    app.context.saveTags(tag('c'));
    app.context.saveTags(tag('b', { texts: ['newer', ''] }));
    later.run();
    assert.deepEqual(ids(app), ['a', 'c', 'b']);
    assert.equal(app.state.tags[2].texts[0], 'newer', 'what was typed since stays');

    const added = app.context.duplicateTag('c');
    const tooLate = app.notices.at(-1)[2];
    app.context.saveTags({ ...added, texts: ['edited', ''] });
    tooLate.run();
    assert.ok(ids(app).includes(added.id), 'an edited copy is not taken away');
    assert.match(app.notices.at(-1)[0], /no longer be undone/);
});

test('a tab that is behind never overwrites what another tab saved', () => {
    const [one, two] = twoTabs([tag('a'), tag('b'), tag('gone')]);
    one.context.saveTags(tag('new'), tag('a', { texts: ['from one', ''] }));
    one.context.removeTags(new Set(['gone']));
    // No storage event has reached the second tab yet.
    two.context.saveTags(tag('b', { texts: ['from two', ''] }));
    const saved = JSON.parse(one.storage.get(STORAGE_KEY));
    assert.deepEqual(saved.map(item => [item.id, item.texts[0]]), [['new', 'Existing'], ['a', 'from one'], ['b', 'from two']]);
    assert.deepEqual(ids(two), ['new', 'a', 'b']);
    assert.equal(one.context.refreshFromStorage(), true);
    assert.equal(one.state.tags[2].texts[0], 'from two');
    assert.equal(one.context.refreshFromStorage(), false);

    one.context.saveMyIcon(icon('my_fromone1.svg'));
    two.context.saveMyIcon(icon('my_fromtwo1.svg'));
    one.context.setIconTags('mechanical_nut_hex.svg', ['one']);
    two.context.setIconTags('mechanical_ball.svg', ['two']);
    one.context.refreshFromStorage();
    assert.deepEqual(plain(one.state.icons.map(item => item.filename)).sort(), ['my_fromone1.svg', 'my_fromtwo1.svg']);
    assert.deepEqual(Object.keys(one.state.iconTags).sort(), ['mechanical_ball.svg', 'mechanical_nut_hex.svg']);

    one.context.updateSettings({ fit: 0.1 });
    two.context.updateSettings({ tape: 'other' });
    assert.equal(two.state.settings.fit, 0.1);
});

test('undoing a deleted icon keeps icons that arrived since', () => {
    const app = storeApp();
    app.context.saveMyIcon(icon('my_first000.svg'));
    app.context.removeMyIcon('my_first000.svg');
    const later = app.notices.at(-1)[2];
    app.context.saveMyIcon(icon('my_second00.svg'));
    later.run();
    assert.deepEqual(plain(app.state.icons.map(item => item.filename)).sort(), ['my_first000.svg', 'my_second00.svg']);
});

test('icons that cannot be read are kept until they are downloaded', () => {
    const stored = JSON.stringify([icon('my_good0000.svg'), icon('my_bad00000.svg', { path: 'broken' })]);
    const app = storeApp({ storage: { infinitygrid_icons: stored } });
    const kinds = [];
    const files = [];
    app.context.triggerBlobDownload = blob => files.push(blob);
    app.context.onStoreChange(kind => kinds.push(kind));
    app.context.loadSavedData();
    assert.equal(app.context.isStorageUnreadable(), true);
    assert.equal(app.state.icons.length, 1, 'the readable ones still work');
    assert.equal(app.context.saveMyIcon(icon('my_new00000.svg')), false);
    assert.equal(app.storage.get('infinitygrid_icons'), stored);
    undo(app); // "Download and repair"
    assert.equal(files.length, 1);
    assert.ok(kinds.includes('replaced'), 'sync learns that nothing was deleted on purpose');
    assert.equal(app.context.isStorageUnreadable(), false);
    assert.equal(app.context.saveMyIcon(icon('my_new00000.svg')), true);
});

test('replacing unreadable labels is announced, clearing readable ones is not', () => {
    for (const [stored, replace, expected] of [
        ['{broken', app => app.context.clearAllTags(), true],
        ['{broken', app => app.context.importBackup(JSON.stringify([tag('restored')])), true],
        ['[]', app => app.context.clearAllTags(), false]
    ]) {
        const app = storeApp({ storage: { [STORAGE_KEY]: stored } });
        const kinds = [];
        app.context.loadSavedData();
        app.context.onStoreChange(kind => kinds.push(kind));
        replace(app);
        assert.equal(kinds.includes('replaced'), expected);
    }
});

test('the app opens in a browser that blocks storage', () => {
    const app = storeApp();
    Object.defineProperty(app.context, 'localStorage', { get() { throw new Error('Access is denied.'); } });
    app.context.loadSavedData();
    app.context.updateSettings({ fit: 0.1 });
    assert.equal(app.state.settings.fit, 0.1);
    assert.equal(app.context.refreshFromStorage(), false);
    assert.equal(app.context.commitTags([tag('a')]), false);
    assert.match(app.notices.at(-1)[0], /could not be saved/);
});

test('a backup without labels never replaces unreadable ones', () => {
    const app = storeApp({ storage: { [STORAGE_KEY]: '{broken' } });
    app.context.loadSavedData();
    app.context.importBackup(JSON.stringify({ tags: [], icons: [icon('my_first000.svg')] }));
    assert.equal(app.storage.get(STORAGE_KEY), '{broken');
    assert.equal(app.context.isStorageUnreadable(), true);
    assert.equal(app.state.icons.length, 1);
});

test('deleting a published icon says that the shared one stays, and can be undone', () => {
    const app = storeApp();
    app.context.saveMyIcon(icon('my_shared00.svg', { published: { id: '0123456789abcdef' } }));
    app.context.removeMyIcon('my_shared00.svg');
    assert.equal(app.state.icons.length, 0);
    assert.match(app.notices.at(-1)[0], /removed from this device\. The shared one stays\./);
    undo(app);
    assert.deepEqual(plain(app.state.icons[0].published), { id: '0123456789abcdef' });
});

test('settings from before keep loading, without what no longer exists', () => {
    const app = storeApp({ storage: { infinitygrid_settings: JSON.stringify({ colours: 'two', style: 3, withdrawable: [{ id: '0123456789abcdef', ownerKey: 'k'.repeat(32) }] }) } });
    app.context.loadSettings();
    assert.deepEqual([app.state.settings.colours, app.state.settings.style, 'withdrawable' in app.state.settings], ['two', 'flush', false]);
    const fresh = storeApp();
    fresh.context.loadSettings();
    assert.equal(fresh.state.settings.colours, 'all');
});

test('names are never cut through an emoji', () => {
    const { normalizeMyIcon, normalizeIconTags, cutText } = storeApp().context;
    const name = normalizeMyIcon(icon(undefined, { name: `${'x'.repeat(59)}🔩🔩` })).name;
    assert.equal(name, `${'x'.repeat(59)}🔩`);
    assert.equal(normalizeIconTags([`${'x'.repeat(39)}🔩🔩`])[0], `${'x'.repeat(39)}🔩`);
    assert.equal(cutText('a\ud83d', 5), 'a');
});

test('a missing icon stops a print and is visible in pictures', async () => {
    const app = storeApp();
    app.context.getIconSource = () => Promise.reject(new Error('HTTP 404'));
    app.context.ensureTextFontLoaded = async () => {};
    app.context.getEmbeddedFontCSS = async () => '';
    const label = app.context.normalizeTag(tag('a', { leftLayout: '1', icons: [{ filename: 'community_0123456789abcdef.svg', name: 'x' }] }));
    await assert.rejects(app.context.generateSVGString(label, true), /could not be loaded/);
    assert.match(await app.context.generateSVGString(label), /<path d="M[^"]+" fill="none"/);
});

test('saving a label keeps its place and never touches the original object', () => {
    const app = storeApp();
    app.context.commitTags([tag('a'), tag('b', { sections: [{ ...tag(), texts: ['x', ''] }] })]);
    const original = app.state.tags[1];
    const edited = app.context.cloneTag(original);
    edited.texts[0] = 'New';
    edited.sections[0].texts[0] = 'y';
    app.context.saveTags(edited);
    assert.deepEqual(plain(app.state.tags.map(item => item.texts[0])), ['Existing', 'New']);
    assert.equal(original.texts[0], 'Existing');
    assert.equal(original.sections[0].texts[0], 'x');
});

test('a personal icon stays available to labels that use it after it is deleted', async () => {
    const app = storeApp();
    app.context.saveMyIcon(icon('my_used00.svg'));
    app.context.saveMyIcon(icon('my_unused.svg'));
    app.context.commitTags([tag('a', { leftLayout: '1', icons: [{ filename: 'my_used00.svg', svg: 'my_used00.svg', name: 'x' }, null] })]);
    app.context.removeMyIcon('my_used00.svg');
    app.context.removeMyIcon('my_unused.svg');
    assert.deepEqual(plain(app.state.icons.map(item => [item.filename, item.archived])), [['my_used00.svg', true]]);
    assert.match(await app.context.getIconSource('my_used00.svg'), /M10 10L90 10L90 90Z/);

    // The next visit reads everything from this device again.
    app.state.tags = [];
    app.state.icons = [];
    app.context.loadSavedData();
    assert.deepEqual(plain(app.state.icons.map(item => item.filename)), ['my_used00.svg']);

    app.context.commitTags([]);
    app.context.loadSavedData();
    assert.equal(app.state.icons.length, 0, 'it goes once no label needs it');
});

test('icons kept for labels survive while the saved labels cannot be read', () => {
    const app = storeApp();
    app.context.commitIcons([app.context.normalizeMyIcon({ ...icon('my_used00.svg'), archived: true })]);
    app.context.localStorage.setItem(STORAGE_KEY, '{broken');
    app.context.loadSavedData();
    assert.deepEqual(plain(app.state.icons.map(item => item.filename)), ['my_used00.svg']);
});

test('search words are cleaned, limited and saved with the right owner', () => {
    const app = storeApp();
    const { setIconTags, normalizeIconTags } = app.context;
    assert.deepEqual([...normalizeIconTags(' Bolt, cap  screw;bolt\nM3,, \u202Eevil')], ['bolt', 'cap screw', 'm3', 'evil']);
    assert.equal(normalizeIconTags(Array.from({ length: 50 }, (_, i) => `w${i}`)).length, 20);
    app.context.saveMyIcon(icon());
    setIconTags('my_abc123def.svg', ['Angle']);
    setIconTags('mechanical_nut_hex.svg', 'bolt');
    assert.deepEqual([...app.state.icons[0].tags], ['angle']);
    assert.deepEqual(plain(app.state.iconTags), { 'mechanical_nut_hex.svg': ['bolt'] });
    setIconTags('mechanical_nut_hex.svg', '');
    assert.deepEqual(plain(app.state.iconTags), {});
});

test('icon files are fetched once, retried after a failure, and refreshed with a new version', async () => {
    let requests = 0, fail = true;
    const app = storeApp({ globals: { fetch: async () => {
        requests++;
        return fail ? new Response('', { status: 503 }) : new Response(`<svg>${requests}</svg>`);
    } } });
    const load = () => app.context.getIconSource('mechanical_nut_hex.svg');
    const failed = await Promise.allSettled([load(), load()]);
    assert.ok(failed.every(result => /HTTP 503/.test(result.reason.message)));
    assert.equal(requests, 1);
    fail = false;
    assert.deepEqual(await Promise.all([load(), load()]), ['<svg>2</svg>', '<svg>2</svg>']);
    app.evaluate("ICONS_CACHE_TOKEN = 'next'");
    assert.equal(await load(), '<svg>3</svg>');
});

test('the drawing embeds the label font once and escapes text', async () => {
    let fonts = 0;
    const app = storeApp({ globals: { fetch: async url => {
        assert.equal(url, '/assets/fonts/Bungee-Regular.ttf');
        fonts++;
        return new Response(new Uint8Array([1, 2, 3]));
    } } });
    const drawn = await Promise.all([1, 2].map(() => app.context.generateSVGString(tag('a', { texts: ['<b> & "x"', ''] }))));
    for (const svg of drawn) {
        assert.match(svg, /data:font\/ttf;base64,AQID/);
        assert.ok(!svg.includes('<b>'));
        assert.match(svg, /&lt;b&gt; &amp; &quot;x&quot;/);
    }
    assert.equal(fonts, 1);
});

test('a drawing is checked when it is read, and always saved the same way', () => {
    const { normalizeMyIcon } = storeApp().context;
    const read = shapes => plain(normalizeMyIcon(icon(undefined, { shapes, createdAt: 1, updatedAt: 1 })));
    const box = { kind: 'rect', x: 10, y: 10, w: 40.123456, h: 20 };
    const once = read([{ ...box, group: 'gabc' }, { ...box, x: 50, group: 'gabc' }, { ...box, group: 'gx' }, { kind: 'script', evil: 1 }, null]);
    assert.equal(once.shapes.length, 3);
    assert.deepEqual(once.shapes.map(shape => shape.group), ['g1', 'g1', 'g2']);
    assert.deepEqual(read(once.shapes), once, 'reading it again changes nothing, so sync sees no change');
    assert.equal(read('junk').shapes, undefined);
});
