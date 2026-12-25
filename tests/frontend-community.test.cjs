const assert = require('node:assert/strict');
const test = require('node:test');
const { webcrypto } = require('node:crypto');
const { loadApp } = require('./frontend-harness.cjs');

const PATH = 'M10 10L90 10L90 90Z';
const OTHER_PATH = 'M20 20L80 20L80 80Z';
const ID = '0123456789abcdef';
const HOSTILE = '"><img src=x onerror=alert(1)>';
const plain = value => JSON.parse(JSON.stringify(value));

function tag(id, text = id, overrides = {}) {
    return {
        id, name: text, size: '1u', labelShape: 'classic', leftLayout: '0', rightLayout: '1',
        icons: [null, null], texts: [text, ''], textAlign: 'center', iconSize: 100, textSize: 100, ...overrides
    };
}

function ownIcon(filename = 'my_abc123def.svg', overrides = {}) {
    return { filename, name: 'Bracket', group: 'Parts', path: PATH, createdAt: 1, updatedAt: 1, ...overrides };
}

function sharedApp(options = {}) {
    const notices = [];
    const app = loadApp({
        ...options,
        globals: { console: { ...console, error() {}, warn() {} }, crypto: webcrypto, ...options.globals }
    });
    app.context.showNotice = (...args) => notices.push(args);
    return { ...app, state: app.state, notices };
}

const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers });

// ---------- What strangers wrote ----------

test('published icons and sets are cleaned field by field', () => {
    const { context } = sharedApp();
    const good = { id: ID, filename: `community_${ID}.svg`, name: 'Nut', group: 'A / B', tags: ['Hex'], created_at: 5 };
    assert.deepEqual(plain(context._cleanPublicIcon(good)).tags, ['hex']);
    for (const bad of [null, 'x', { ...good, id: HOSTILE }, { ...good, id: 'ABCDEF0123456789' }, { ...good, filename: '../x.svg' }, { ...good, filename: 'my_abc123.svg' }]) {
        assert.equal(context._cleanPublicIcon(bad), null, JSON.stringify(bad));
    }
    const odd = context._cleanPublicIcon({ ...good, name: { toString: 1 }, group: 'a/b/c', tags: 'x\u202E,' + 'y'.repeat(100), created_at: 'soon' });
    assert.equal(odd.name, 'Shared icon');
    assert.equal(odd.group, 'Shared');
    assert.equal(odd.created_at, 0);
    assert.ok(odd.tags.every(word => word.length <= 40 && !word.includes('\u202E')));
    const set = context._cleanPublicSet({ id: ID, name: `a\u0000\u202Eb${'c'.repeat(200)}`, group: 7, description: ['x'], count: '9' });
    assert.equal(set.name.length, 60);
    assert.ok(set.name.startsWith('a b'));
    assert.deepEqual([set.group, set.description, set.count], ['Other', '', 0]);
    assert.equal(context._cleanPublicSet({ id: '1' }), null);
});

test('a set drops bad labels and icons, says how many, and cannot reach your icons', () => {
    const { context } = sharedApp();
    context.saveMyIcon(ownIcon('my_private1.svg'));
    const content = context._cleanSetContent({
        icons: [
            { filename: 'my_shared1.svg', name: HOSTILE, path: PATH, tags: ['t'] },
            { filename: 'my_shared1.svg', name: 'again', path: PATH },
            { filename: 'my_broken1.svg', name: 'x', path: 'M0 0"/><script>' },
            { filename: '../../x.svg', name: 'x', path: PATH },
            null
        ],
        labels: [
            { ...tag('server-id', 'ok'), leftLayout: '2h', icons: [{ filename: 'my_shared1.svg' }, { filename: 'my_private1.svg' }] },
            tag('a', 'bad size', { size: 'huge' }),
            tag('b', 'x', { icons: [{ filename: 'https://evil.test/a.svg' }, null], leftLayout: '1' }),
            tag('c', '', { leftLayout: '1', icons: [{ filename: 'community_nope.svg' }] }),
            'label', null,
            tag('d', 'screws', { leftLayout: '1', icons: [{ filename: 'gen_screw_a_m3x8.svg' }] })
        ]
    });
    assert.equal(content.labels.length, 2);
    assert.equal(content.droppedLabels, 5);
    assert.equal(content.droppedIcons, 4);
    assert.notEqual(content.labels[0].id, 'server-id');
    assert.equal(content.labels[0].icons[0].filename, 'my_shared1.svg');
    assert.equal(content.labels[0].icons[1], null, 'a name matching your own icon is not followed');
    assert.equal(content.labels[1].icons[0].filename, 'gen_screw_a_m3x8.svg');
    assert.match(context._droppedSentence(content), /5 labels and 4 icons/);
    assert.ok(!context._labelHtml(content.labels[0], content.icons).includes('<img src=x'));
    assert.doesNotThrow(() => context._cleanSetContent({ labels: 'no', icons: 5 }));
    assert.equal(context._cleanSetContent({ labels: [tag('x', 'x', { copies: 99 })] }).labels[0].copies, undefined, 'a stranger does not decide how many are printed');
});

test('colours from strangers are cleaned: hex, a safe outline, at most four', () => {
    const { context } = sharedApp();
    const area = (color, path = PATH) => ({ color, path });
    const colors = [
        area('#FF0000'), area('red'), area('#ff0000" onload="x'), area('#111111', 'M0 0"/><script>Z'), null,
        area('#222222'), area('#222222'), area('#333333'), area('#444444'), area('#555555'), area('#666666')
    ];
    const clean = plain(context._communityColors(colors));
    assert.deepEqual(clean.map(item => item.color), ['#222222', '#333333', '#444444', '#555555']);
    assert.deepEqual(plain(context._communityColors('#222222')), []);
    const icon = context._cleanSharedIcon({ filename: 'my_shared1.svg', name: 'n', path: PATH, colors });
    assert.equal(icon.colors.length, 4);
    assert.equal('colors' in context._cleanSharedIcon({ filename: 'my_shared1.svg', name: 'n', path: PATH, colors: [area('red')] }), false);
    const review = context._cleanReviewItem({ id: ID, kind: 'icons', status: 'pending', name: 'n', group: 'g', path: PATH, colors });
    assert.equal(review.colors.length, 4);
});

test('a borrowed icon keeps its colours on a label, and its ink takes the label colour', async () => {
    const { context } = sharedApp();
    const icons = new Map([['my_shared1.svg', { path: PATH, colors: [{ color: '#ff0000', path: OTHER_PATH }] }]]);
    const label = context.normalizeTag(tag('a', 'x', { leftLayout: '1', icons: [{ filename: 'my_shared1.svg' }, null], contentColor: '#123456' }));
    const svg = await context._labelSvgWithIcons(label, icons);
    assert.match(svg, /<svg x="[^"]+" y="[^"]+" width="[^"]+" height="[^"]+" [^>]*viewBox="0 0 100 100">/);
    assert.ok(svg.includes(`fill="#123456" fill-rule="evenodd" d="${PATH}"`));
    assert.ok(svg.includes('data-color="#ff0000"') && svg.includes(OTHER_PATH));
});

test('review shows the ink of a coloured icon by itself, so that nothing hides under a colour', () => {
    const { context } = loadApp();
    const raw = { id: ID, kind: 'icons', status: 'pending', name: 'n', group: 'g', path: PATH };
    const html = colors => context._reviewItemHtml(context._cleanReviewItem({ ...raw, colors }));
    assert.match(html([{ color: '#ffffff', path: PATH }]), /In one colour/);
    assert.doesNotMatch(html(undefined), /In one colour/);
});

test('review entries are checked before anything is drawn', () => {
    const { context } = sharedApp();
    const icon = { id: ID, kind: 'icons', status: 'pending', name: HOSTILE, group: HOSTILE, tags: [HOSTILE], path: PATH, reports: '3', reasons: [HOSTILE, 5], new_group: 'yes' };
    const clean = context._cleanReviewItem(icon);
    assert.equal(clean.path, PATH);
    assert.deepEqual([clean.reports, clean.newGroup, clean.reasons.length], [0, false, 1]);
    const html = context._reviewItemHtml({ ...clean, reports: 1 });
    assert.ok(!html.includes('<img src=x'), 'text is escaped');
    const broken = context._cleanReviewItem({ ...icon, path: 'M0 0<script>Z' });
    assert.equal(broken.path, '');
    assert.ok(!context._reviewItemHtml(broken).includes('<script'));
    assert.ok(!context._reviewButtons(broken).includes('approve'), 'a broken icon cannot be approved');
    for (const bad of [{ ...icon, id: `${ID}/../x` }, { ...icon, kind: 'users' }, null]) assert.equal(context._cleanReviewItem(bad), null);
    const set = context._cleanReviewItem({ id: ID, kind: 'sets', status: HOSTILE, name: HOSTILE, group: HOSTILE, description: HOSTILE, count: 2 });
    assert.ok(!context._reviewItemHtml(set).includes('<img src=x'));
    assert.equal(set.status, '');
});

// ---------- Publishing and adding ----------

test('publishing a set sends the colours of your own icons', () => {
    const { context } = sharedApp();
    const colors = [{ color: '#ff0000', path: OTHER_PATH }];
    context.saveMyIcon(ownIcon('my_colour01.svg', { colors }));
    const { icons } = context._setPayload([context.normalizeTag(tag('a', 'x', { leftLayout: '1', icons: [{ filename: 'my_colour01.svg' }, null] }))]);
    assert.deepEqual(plain(icons[0].colors), colors);
});

test('publishing a set sends only what labels show, with your own icons alongside', () => {
    const { context } = sharedApp();
    context.saveMyIcon(ownIcon('my_used0001.svg', { name: 'Zed\u200Dgear', published: { id: ID } }));
    const { labels, icons } = context._setPayload([
        context.normalizeTag(tag('a', 'shown', { leftLayout: '1', icons: [{ filename: 'my_used0001.svg' }, { filename: 'my_hidden01.svg' }], texts: ['shown\u0007', 'hidden note'] })),
        context.normalizeTag(tag('b', 'other', { leftLayout: '2h', icons: [{ filename: `community_${ID}.svg` }, { filename: 'gen_screw_a_m3x8.svg' }] }))
    ]);
    assert.deepEqual(plain(icons), [{ filename: 'my_used0001.svg', name: 'Zed gear', path: PATH, tags: [] }]);
    assert.equal(labels[1].icons[0].filename, `community_${ID}.svg`);
    assert.equal(labels[1].icons[1].filename, 'gen_screw_a_m3x8.svg');
    const sent = JSON.stringify({ labels, icons });
    assert.ok(!sent.includes('hidden') && !sent.includes('published'));
    assert.ok(labels.every(label => !('id' in label) && !/[\u0000-\u001f]/.test(label.name + label.texts.join(''))));
    assert.match(context._setLimitSentence({ labels: Array(101).fill({}), icons: [] }), /at most 100/);
    assert.match(context._setLimitSentence({ labels: [{}], icons: Array(31).fill({}) }), /at most 30/);
});

test('adding a set gives new ids, hides its icons, never replaces yours, and undoes', () => {
    const app = sharedApp();
    const { context } = app;
    context.saveMyIcon(ownIcon('my_clash001.svg', { path: OTHER_PATH }));
    context.commitTags([context.normalizeTag(tag('mine'))]);
    const content = context._cleanSetContent({
        icons: [{ filename: 'my_clash001.svg', name: 'Theirs', path: PATH }, { filename: 'my_fresh001.svg', name: 'New', path: OTHER_PATH }],
        labels: [tag('x', 'one', { leftLayout: '1', icons: [{ filename: 'my_clash001.svg' }] }), tag('y', 'two', { leftLayout: '1', icons: [{ filename: 'my_fresh001.svg' }] })]
    });
    assert.equal(context._addSetLabels(content.labels, content.icons), true);
    const [one, two, mine] = app.state.tags;
    assert.equal(mine.id, 'mine');
    assert.ok(one.id !== content.labels[0].id);
    const renamed = one.icons[0].filename;
    assert.notEqual(renamed, 'my_clash001.svg');
    assert.equal(context.findMyIcon(renamed).path, PATH);
    assert.equal(context.findMyIcon(renamed).archived, true);
    assert.equal(context.findMyIcon('my_clash001.svg').path, OTHER_PATH);
    assert.equal(two.icons[0].filename, 'my_fresh001.svg');
    const count = app.state.icons.length;
    context._addSetLabels(content.labels, content.icons);
    assert.equal(app.state.icons.length, count, 'adding again brings no second copy of an icon');
    app.notices.at(-1)[2].run();
    assert.equal(app.state.tags.length, 3);
});

test('a full disk while adding a set changes nothing', () => {
    const app = sharedApp();
    const content = app.context._cleanSetContent({ labels: [tag('x')] });
    app.context.localStorage.setItem = () => { throw new Error('quota'); };
    assert.equal(app.context._addSetLabels(content.labels, content.icons), false);
    assert.equal(app.state.tags.length, 0);
});

test('the app carries on when the shared library cannot be loaded, and errors read plainly', async () => {
    let response = () => { throw new Error('down'); };
    const app = sharedApp({ globals: { fetch: async () => response() } });
    assert.equal(await app.context.loadCommunity(), false);
    assert.equal(app.context.getCommunity().mode, 'off');
    const ask = () => app.context._communityApi('/api/community').then(() => null, error => error);
    assert.equal((await ask()).status, 0);
    response = () => json({ detail: 'Too many requests right now. Please try again later.' }, 429, { 'Retry-After': '120' });
    assert.equal((await ask()).message, 'Too many requests right now. Try again in 2 minutes.');
    for (const [status, words] of [[507, /no room/], [503, /not available/], [502, /problem/]]) {
        response = () => new Response('<html>', { status });
        assert.match((await ask()).message, words);
    }
    response = () => json({ detail: 'This icon has already been published.' }, 409);
    assert.equal((await ask()).message, 'This icon has already been published.');
    response = () => new Response('<html>', { status: 200 });
    assert.ok(await ask(), 'a web page instead of data is an error');
});

// ---------- The owner ----------

const library = (extra = {}) => ({ mode: 'review', sync: true, version: '1', icons: [], sets: [], ...extra });
const sharedIcon = { id: ID, filename: `community_${ID}.svg`, name: 'Nut', group: 'Parts', tags: ['hex'] };

/** An app talking to a server that answers GET /api/community with `answer`. */
async function visiting(answer, respond = () => json({ counts: {} })) {
    const asked = [];
    const view = { innerHTML: '' };
    const host = { children: [], appendChild(child) { this.children.push(child); } };
    const app = sharedApp({
        elements: { reviewView: view, topbarEnd: host },
        globals: { fetch: async (url, options) => {
            asked.push({ url, ...options });
            return url === '/api/community' ? json(answer) : respond(url, options);
        } }
    });
    await app.context.loadCommunity();
    asked.length = 0;
    return { ...app, state: app.state, asked, view, host };
}

test('a visitor gets no review link and one calm sentence, and nothing is asked', async () => {
    for (const answer of [library(), library({ owner: 'yes' })]) {
        const app = await visiting(answer);
        assert.equal(app.context.getCommunity().owner, false);
        await app.context._refreshReviewCount();
        app.evaluate('_reviewShown = true');
        await app.context._loadReview();
        assert.match(app.view.innerHTML, /Reviewing works on the owner’s own network only\./);
        assert.deepEqual([app.asked.length, app.host.children.length], [0, 0]);
    }
});

test('the owner sees the number waiting, with no key to type', async () => {
    const app = await visiting(library({ owner: true }), () => json({ counts: { pending: 2, reported: 1, approved: 9 } }));
    await app.context._refreshReviewCount();
    assert.equal(app.host.children[0].textContent, 'Review 3');
    assert.equal(app.host.children[0].href, '#review');
    assert.equal(app.asked[0].headers.Authorization, undefined);
});

test('deleting asks once, says what is lost, and sends the owner header', async () => {
    let status = 204;
    const app = await visiting(library({ owner: true }),
        (url, options) => (options.method === 'DELETE' ? new Response(status === 204 ? null : '{}', { status }) : json({ counts: {} })));
    const questions = [];
    let answer = false;
    app.context.confirmDialog = async question => { questions.push(question); return answer; };
    const item = { kind: 'icons', id: ID, name: 'Nut' };
    assert.equal(await app.context._deleteShared(item), false);
    assert.equal(app.asked.length, 0, 'nothing is sent without a yes');
    assert.match(questions[0].message, /for everyone.*Labels that already use it will miss the icon/);
    assert.equal(questions[0].danger, true);
    answer = true;
    for (status of [204, 404]) assert.equal(await app.context._deleteShared(item), true);
    status = 500;
    assert.equal(await app.context._deleteShared(item), false);
    const writes = app.asked.filter(request => request.method === 'DELETE');
    assert.equal(writes.length, 3);
    for (const write of writes) {
        assert.equal(write.url, `/api/community/icons/${ID}`);
        assert.equal(write.headers['X-InfinityGrid'], '1');
    }
});

test('review buttons: a shared thing is edited or deleted, a waiting one approved or rejected', async () => {
    const app = await visiting(library({ owner: true }));
    const item = app.context._cleanReviewItem({ id: ID, kind: 'icons', status: 'pending', name: 'n', group: 'g', path: PATH });
    const actions = status => {
        app.evaluate(`_review.status = '${status}'`);
        return [...app.context._reviewButtons(item).matchAll(/data-action="(\w+)"/g)].map(match => match[1]);
    };
    assert.deepEqual(actions('pending'), ['remove', 'edit', 'approve']);
    assert.deepEqual(actions('reported'), ['remove', 'edit', 'approve']);
    assert.deepEqual(actions('approved'), ['remove', 'edit']);
    await app.context._actOnReviewItem({ dataset: { item: ID }, querySelector: () => null }, 'approve', {});
    app.evaluate(`_review.items = [${JSON.stringify(item)}]; _review.status = 'pending'`);
    await app.context._actOnReviewItem({ dataset: { item: ID }, querySelector: () => null }, 'approve', {});
    const [approve] = app.asked.filter(request => request.method === 'POST');
    assert.equal(approve.url, `/api/community/icons/${ID}/approve`);
    assert.equal(approve.headers['X-InfinityGrid'], '1');
});

test('only the owner gets Edit and Delete in the details of a shared icon', async () => {
    const details = app => {
        const added = [];
        let reportRemoved = false;
        const dialog = {
            element: { querySelector: () => ({ remove: () => { reportRemoved = true; } }) },
            body: { appendChild: row => added.push(row) }
        };
        app.context.showOwnerIconActions(dialog, sharedIcon.filename);
        return { added, reportRemoved };
    };
    const visitor = details(await visiting(library({ icons: [sharedIcon] })));
    assert.deepEqual([visitor.added.length, visitor.reportRemoved], [0, false]);
    const owner = details(await visiting(library({ icons: [sharedIcon], owner: true })));
    assert.ok(owner.reportRemoved);
    assert.match(owner.added[0].innerHTML, /data-action="ownerEdit"[\s\S]*data-action="ownerDelete"/);
});

test('publishing says what it means: free, checked or at once, and not to be taken back', async () => {
    const review = (await visiting(library())).context._modeSentence();
    assert.match(review, /free for everyone\. Yours appears after the site owner says OK\..*through Report/);
    const open = (await visiting(library({ mode: 'open' }))).context._modeSentence();
    assert.match(open, /appears at once.*cannot take it back/);
});

test('the lists of the old publishing keys are cleared', () => {
    const app = sharedApp({ storage: { infinitygrid_published_sets: '[]', infinitygrid_withdrawn_icons: '[]' },
        globals: { fetch: async () => json(library()) } });
    app.context._initSetsView = app.context._initReviewView = () => {};
    app.context.initCommunity();
    assert.equal(app.storage.size, 0);
});

// ---------- Sync codes ----------

test('sync codes are 160 random bits and survive being typed', () => {
    const { context } = sharedApp();
    const codes = new Set(Array.from({ length: 200 }, () => context.generateSyncCode()));
    assert.equal(codes.size, 200);
    assert.ok([...codes].every(code => /^[A-Z2-7]{32}$/.test(code)));
    assert.equal(new Set([...codes].join('')).size, 32);
    const [code] = codes;
    for (const typed of [context.formatSyncCode(code), ` ${code.toLowerCase()} `, `http://x.test/#sync=${code}`]) {
        assert.equal(context.parseSyncCode(typed), code);
    }
    for (const bad of ['', null, code.slice(1), `${code}A`, code.replace(/./, '1'), '<script>']) assert.equal(context.parseSyncCode(bad), null);
});

// ---------- Merging ----------

const side = (tags = [], icons = [], iconTags = {}) => ({ tags, icons, iconTags });
const label = (id, text) => tag(id, text);
const texts = list => plain(list.map(item => item.texts[0]));

test('merge table: labels', () => {
    const { context } = sharedApp();
    const base = context.syncFingerprint(side([label('a', 'old')]));
    const old = label('a', 'old'), mine = label('a', 'mine'), theirs = label('a', 'theirs');
    const cases = [
        ['nothing changed', base, [old], [old], ['old']],
        ['changed here', base, [mine], [old], ['mine']],
        ['changed there', base, [old], [theirs], ['theirs']],
        ['changed on both', base, [mine], [theirs], ['theirs', 'mine']],
        ['same change on both', base, [mine], [mine], ['mine']],
        ['deleted here', base, [], [old], []],
        ['deleted there', base, [old], [], []],
        ['deleted here, changed there', base, [], [theirs], ['theirs']],
        ['changed here, deleted there', base, [mine], [], ['mine']],
        ['deleted on both', base, [], [], []],
        ['new here', null, [mine], [], ['mine']],
        ['new there', null, [], [theirs], ['theirs']],
        ['same id, no common history', null, [mine], [theirs], ['theirs', 'mine']],
        ['reset server', null, [old], [], ['old']]
    ];
    for (const [title, common, local, remote, expected] of cases) {
        const result = context.mergeSync(common, side(local), side(remote));
        assert.deepEqual(texts(result.upload.tags), expected, title);
        assert.equal(new Set(result.upload.tags.map(item => item.id)).size, expected.length, `${title}: ids stay unique`);
        assert.equal(result.held, null, title);
    }
    const once = context.mergeSync(base, side([mine]), side([theirs])).upload.tags;
    const twice = context.mergeSync(base, side([mine]), side(plain(once))).upload.tags;
    assert.deepEqual(texts(twice), ['theirs', 'mine'], 'resolving again makes no second copy');
    const later = context.mergeSync(null, side([{ ...old, updatedAt: 9e15 }]), side([{ ...old, createdAt: 1 }]));
    assert.equal(later.upload.tags.length, 1, 'times alone are not a change');
});

test('merge: the label being edited stays put until the workbench moves on', () => {
    const { context } = sharedApp();
    const start = [label('a', 'old'), label('b', 'b')];
    const base = context.syncFingerprint(side(start));
    for (const [remote, after] of [[[label('a', 'theirs'), label('b', 'b')], ['theirs', 'b']], [[label('b', 'b')], ['b']]]) {
        const result = context.mergeSync(base, side(start), side(remote), { editingId: 'a' });
        assert.equal(result.held, 'a');
        assert.deepEqual(texts(result.local.tags), ['old', 'b']);
        assert.deepEqual(texts(result.upload.tags), after);
        const kept = context._heldBase(context.syncFingerprint(result.upload), base, 'a');
        assert.deepEqual(texts(context.mergeSync(kept, result.local, side(remote)).local.tags), after);
    }
    const both = context.mergeSync(base, side([label('a', 'mine'), start[1]]), side([label('a', 'theirs'), start[1]]), { editingId: 'a' });
    assert.deepEqual(texts(both.local.tags), ['mine', 'theirs', 'b']);
    assert.equal(both.local.tags[0].id, 'a');
    assert.equal(both.held, null);
});

test('merge: order follows the side that moved things, and new labels keep their place', () => {
    const { context } = sharedApp();
    const [a, b, c] = ['a', 'b', 'c'].map(id => label(id, id));
    const base = context.syncFingerprint(side([a, b, c]));
    const order = (local, remote) => texts(context.mergeSync(base, side(local), side(remote)).upload.tags);
    assert.deepEqual(order([c, a, b], [a, b, c]), ['c', 'a', 'b']);
    assert.deepEqual(order([a, b, c], [b, c, a]), ['b', 'c', 'a']);
    assert.deepEqual(order([label('n', 'n'), a, b, c], [a, label('m', 'm'), b, c]), ['n', 'a', 'm', 'b', 'c']);
});

test('merge table: icons and icon words', () => {
    const { context } = sharedApp();
    const icon = (path, extra) => ownIcon('my_abc123def.svg', { path, ...extra });
    const base = context.syncFingerprint(side([], [icon(PATH)], { 'x.svg': ['a'] }));
    const paths = (local, remote) => plain(context.mergeSync(base, side([], local), side([], remote)).upload.icons.map(item => item.path));
    assert.deepEqual(paths([icon(PATH)], [icon(OTHER_PATH)]), [OTHER_PATH]);
    assert.deepEqual(paths([icon(OTHER_PATH, { updatedAt: 9e15 })], [icon(PATH, { updatedAt: 1 })]), [OTHER_PATH], 'clocks do not decide');
    assert.deepEqual(paths([], [icon(PATH)]), []);
    assert.deepEqual(paths([], [icon(OTHER_PATH)]), [OTHER_PATH]);
    const published = { id: ID };
    const joined = context.mergeSync(null, side([], [icon(PATH, { archived: true })]), side([], [icon(PATH, { published })])).upload.icons[0];
    assert.deepEqual([joined.archived, plain(joined.published)], [undefined, published], 'a copy from a set does not hide your own icon');
    const words = (local, remote) => plain(context.mergeSync(base, side([], [], local), side([], [], remote)).upload.iconTags);
    assert.deepEqual(words({ 'x.svg': ['a', 'b'] }, { 'x.svg': ['c'] }), { 'x.svg': ['a', 'b', 'c'] });
    assert.deepEqual(words({}, { 'x.svg': ['a'] }), {});
    assert.deepEqual(words({ 'x.svg': ['a'], 'y.svg': ['d'] }, { 'x.svg': ['z'] }), { 'x.svg': ['z'], 'y.svg': ['d'] });
    const used = tag('t', 't', { leftLayout: '1', icons: [{ filename: 'my_abc123def.svg', svg: 'my_abc123def.svg' }, null] });
    const rescued = context.mergeSync(context.syncFingerprint(side([], [icon(PATH)])), side([used], [icon(PATH)]), side([], []));
    assert.equal(rescued.upload.icons[0].archived, true, 'a label keeps its icon');
});

test('merge: a colour travels with its drawing', () => {
    const { context } = sharedApp();
    const colors = [{ color: '#ff0000', path: OTHER_PATH }];
    const icon = extra => ownIcon('my_abc123def.svg', extra);
    const base = context.syncFingerprint(side([], [icon()]));
    const merge = (local, remote) => plain(context.mergeSync(base, side([], [local]), side([], [remote])).upload.icons);
    assert.deepEqual(merge(icon({ colors }), icon())[0].colors, colors, 'recoloured here');
    assert.deepEqual(merge(icon(), icon({ colors }))[0].colors, colors, 'recoloured there');
    assert.deepEqual(merge(icon({ name: 'New' }), icon({ colors })).map(item => [item.name, item.colors]), [['New', colors]]);
    const both = merge(icon({ colors }), icon({ colors: [{ color: '#00ff00', path: OTHER_PATH }] }));
    assert.deepEqual(both.map(item => item.colors[0].color), ['#00ff00', '#ff0000'], 'two colourings, both kept');
});

test('bad synced items are set aside and never deleted from the server', () => {
    const { context } = sharedApp();
    const read = context.readSyncData({ tags: [tag('a'), tag('b', 'b', { size: 'huge' }), { texts: ['no id'] }, tag('a', 'twice'), null], icons: 'x', icon_tags: [{ filename: '../x', tags: ['y'] }, null] });
    assert.deepEqual(plain(read.tags.good.map(item => item.id)), ['a']);
    assert.equal(read.tags.bad.length, 4);
    assert.deepEqual([...read.tags.badKeys], ['b']);
    assert.deepEqual(plain(read.iconTags), {});
    assert.doesNotThrow(() => context.readSyncData(null));
});

// ---------- Two devices and a server ----------

/** The sync part of community.py. */
function fakeServer() {
    const server = { row: null, puts: 0, fail: null, epochs: 0 };
    server.fetch = async (url, options = {}) => {
        const method = options.method || 'GET';
        const fail = server.fail;
        if (fail?.method === method && !fail.afterwards) { server.fail = null; throw new Error('cut'); }
        const since = url.includes('since=') ? Number(url.split('since=')[1]) : null;
        let response;
        const row = server.row;
        if (method === 'GET') {
            if (!row) response = json({ detail: 'none' }, 404);
            else response = json(since === row.revision ? { revision: row.revision, epoch: row.epoch, unchanged: true } : { revision: row.revision, epoch: row.epoch, data: row.data });
        } else {
            const body = JSON.parse(options.body);
            if (!row && body.base_revision) response = json({ detail: 'gone' }, 410);
            else if (row && (row.revision !== body.base_revision || row.epoch !== body.epoch)) response = json({ detail: 'changed', revision: row.revision, epoch: row.epoch, data: row.data }, 409);
            else {
                server.row = { revision: (row?.revision || 0) + 1, epoch: row?.epoch || `e${++server.epochs}`, data: body.data };
                server.puts++;
                response = json({ revision: server.row.revision, epoch: server.row.epoch });
            }
        }
        if (fail?.method === method) { server.fail = null; throw new Error('answer lost'); }
        return response;
    };
    return server;
}

const CODE = 'A'.repeat(32);

function device(server, tags = []) {
    const app = sharedApp({ globals: { fetch: server.fetch } });
    app.context.commitTags(tags.map(app.context.normalizeTag));
    app.context._saveSyncMeta(app.context._newSyncMeta(CODE, false));
    return app;
}

async function sync(app) {
    await app.context._exchange();
}

const textsOf = app => app.state.tags.map(item => item.texts[0]).sort();

test('two devices combine, follow each other, and go quiet', async () => {
    const server = fakeServer();
    const a = device(server, [tag('a1')]);
    const b = device(server, [tag('b1')]);
    await sync(a); await sync(b); await sync(a);
    assert.deepEqual(plain(textsOf(a)), ['a1', 'b1']);
    assert.deepEqual(plain(a.state.tags), plain(b.state.tags).map(item => ({ ...item })));
    const puts = server.puts;
    await sync(a); await sync(b); await sync(a);
    assert.equal(server.puts, puts, 'nothing to say, nothing sent');
    b.context.removeTags(new Set(['a1']));
    b.context.saveMyIcon(ownIcon());
    b.context.setIconTags('mechanical_nut_hex.svg', ['bolt']);
    await sync(b); await sync(a);
    assert.deepEqual(plain(textsOf(a)), ['b1']);
    assert.equal(a.state.icons[0].path, PATH);
    assert.deepEqual(plain(a.state.iconTags), { 'mechanical_nut_hex.svg': ['bolt'] });
    const removal = a.notices.find(([message]) => /removed on another device/.test(message));
    assert.ok(removal, 'the person is told');
    removal[2].run();
    assert.deepEqual(plain(textsOf(a)), ['a1', 'b1'], 'and can bring the label back');
    await sync(a); await sync(b);
    assert.deepEqual(plain(textsOf(b)), ['a1', 'b1']);
});

test('a reset, deleted or emptied server never removes local labels', async () => {
    const server = fakeServer();
    const a = device(server, [tag('a1'), tag('a2')]);
    await sync(a);
    server.row = null;
    await sync(a);
    assert.equal(a.context._syncGone(), true);
    assert.equal(a.storage.has('infinitygrid_sync'), false, 'no code counts as joined');
    assert.equal(a.state.tags.length, 2);
    server.row = { revision: 7, epoch: 'other', data: { tags: [], icons: [] } };
    a.context._saveSyncMeta(a.context._newSyncMeta(CODE, true));
    assert.equal(a.context._syncGone(), false);
    await sync(a);
    assert.equal(a.state.tags.length, 2, 'a new history is only ever added to');
    assert.equal(server.row.data.tags.length, 2);
    server.row = { revision: 0, epoch: server.row.epoch, data: { tags: [], icons: [] } };
    a.context._applyRemote(a.context._syncMeta(), server.row);
    assert.equal(a.state.tags.length, 2);
});

test('a collection deleted between reading and writing stops syncing', async () => {
    const server = fakeServer();
    const a = device(server, [tag('a1')]);
    await sync(a);
    a.context.saveTags(a.context.normalizeTag(tag('a2')));
    const fetch = server.fetch;
    a.context.fetch = async (url, options) => {
        if (options.method === 'PUT') server.row = null;
        return fetch(url, options);
    };
    await sync(a);
    assert.equal(a.context._syncGone(), true);
    assert.equal(a.state.tags.length, 2);
    assert.equal(server.row, null);
});

test('a cut connection or a lost answer neither loses nor repeats a label', async () => {
    for (const afterwards of [false, true]) {
        const server = fakeServer();
        const a = device(server, [tag('a1')]);
        const b = device(server);
        await sync(a); await sync(b);
        a.context.saveTags(a.context.normalizeTag(tag('a2')));
        b.context.saveTags(b.context.normalizeTag(tag('b2')));
        server.fail = { method: 'PUT', afterwards };
        await assert.rejects(sync(a));
        await sync(b); await sync(a); await sync(b);
        assert.deepEqual(plain(textsOf(a)), ['a1', 'a2', 'b2']);
        assert.deepEqual(plain(textsOf(b)), ['a1', 'a2', 'b2']);
    }
});

test('bad data on the server stays there and the local version stays here', async () => {
    const server = fakeServer();
    const a = device(server, [tag('a1'), tag('a2')]);
    await sync(a);
    const bad = { ...server.row.data.tags[0], size: 'from-the-future' };
    server.row = { ...server.row, revision: 2, data: { ...server.row.data, tags: [bad, server.row.data.tags[1]] } };
    a.context.saveTags(a.context.normalizeTag(tag('a3')));
    await sync(a);
    assert.deepEqual(plain(textsOf(a)), ['a1', 'a2', 'a3']);
    assert.ok(server.row.data.tags.some(item => item.size === 'from-the-future'));
    assert.equal(server.row.data.tags.length, 3);
});

test('unreadable local data is never synced away, not even by Remove all or an import', async () => {
    for (const replace of [
        app => app.context.clearAllTags(),
        app => app.context.importBackup(JSON.stringify({ tags: [tag('new')] }))
    ]) {
        const server = fakeServer();
        const a = device(server, [tag('a1'), tag('a2')]);
        await sync(a);
        a.storage.set('infinitygrid_tags', '{broken');
        await assert.rejects(sync(a), /cannot be read/);
        assert.equal(server.row.data.tags.length, 2);
        replace(a);
        assert.equal(a.context._syncMeta().base, null);
        await sync(a);
        const names = server.row.data.tags.map(item => item.id);
        assert.ok(names.includes('a1') && names.includes('a2'), 'the server keeps them');
        assert.ok(textsOf(a).includes('a1') && textsOf(a).includes('a2'), 'and they come back');
    }
});

test('unreadable saved icons stop syncing too', async () => {
    const server = fakeServer();
    const a = device(server, [tag('a1')]);
    a.context.saveMyIcon(ownIcon());
    await sync(a);
    a.storage.set('infinitygrid_icons', '[{"filename":');
    await assert.rejects(sync(a), /cannot be read/);
    await a.context.syncNow();
    assert.equal(a.evaluate('_syncStatus'), 'unreadable');
    assert.equal(server.row.data.icons.length, 1);
});

// ---------- One icon changed in two places ----------

const iconsOf = app => plain(app.state.icons.map(item => ({ filename: item.filename, name: item.name, path: item.path })))
    .sort((a, b) => a.filename.localeCompare(b.filename));

async function pairWithIcon(extra) {
    const server = fakeServer();
    const a = device(server), b = device(server);
    a.context.saveMyIcon(ownIcon('my_abc123def.svg', extra));
    await sync(a); await sync(b);
    const change = (app, fields) => app.context.saveMyIcon({ ...app.context.findMyIcon('my_abc123def.svg'), ...fields });
    const settle = async () => { await sync(a); await sync(b); await sync(a); };
    return { server, a, b, change, settle };
}

test('changes to different parts of one icon are both kept', async () => {
    const { a, b, change, settle } = await pairWithIcon({ tags: ['old'] });
    change(a, { name: 'Renamed', tags: ['old', 'here'] });
    change(b, { path: OTHER_PATH, group: 'Moved', tags: ['old', 'there'] });
    await settle();
    for (const app of [a, b]) {
        const [icon, ...more] = app.state.icons;
        assert.equal(more.length, 0);
        assert.deepEqual([icon.name, icon.group, icon.path], ['Renamed', 'Moved', OTHER_PATH]);
        assert.deepEqual(plain(icon.tags).sort(), ['here', 'old', 'there']);
    }
});

test('an icon redrawn on two devices keeps both drawings, and what was published', async () => {
    const { a, b, change, settle } = await pairWithIcon();
    const published = { id: ID };
    change(a, { path: OTHER_PATH });
    change(b, { path: 'M1 1L9 1L9 9Z', published });
    await settle();
    await sync(b);
    assert.deepEqual(iconsOf(a), iconsOf(b));
    assert.deepEqual(plain(a.state.icons.map(item => item.path).sort()), [OTHER_PATH, 'M1 1L9 1L9 9Z'].sort());
    assert.equal(a.context.findMyIcon('my_abc123def.svg').path, OTHER_PATH, 'the one the server had keeps its name');
    const shared = a.state.icons.filter(item => item.published);
    assert.deepEqual(plain(shared.map(item => item.published)), [published]);
    assert.equal(shared[0].path, 'M1 1L9 1L9 9Z', 'the mark stays with the drawing that was published');
    assert.ok(b.notices.some(([message]) => /Both are kept/.test(message)));
    assert.ok(!a.notices.some(([message]) => /could not be read/.test(message)));
});

test('a drawing that only moves by a hundredth is not a change', () => {
    const { context } = sharedApp();
    const icon = w => ownIcon('my_abc123def.svg', { shapes: [{ kind: 'rect', x: 1, y: 1, w, h: 5 }] });
    assert.equal(context.syncFingerprint(side([], [icon(59.71)])).icons[0][1], context.syncFingerprint(side([], [icon(59.7)])).icons[0][1]);
    const merged = context.mergeSync(context.syncFingerprint(side([], [icon(59.71)])), side([], []), side([], [icon(59.7)]));
    assert.equal(merged.upload.icons.length, 0, 'so a deletion holds');
});

// ---------- Removed elsewhere ----------

async function removedElsewhere() {
    const server = fakeServer();
    const a = device(server, [tag('a1'), tag('a2')]);
    const b = device(server);
    await sync(a); await sync(b);
    b.context.removeTags(new Set(['a1']));
    await sync(b);
    return { server, a, b };
}
const removal = app => app.notices.find(([message]) => /removed on another device/.test(message));

test('undoing a removal brings back what is missing and leaves later edits alone', async () => {
    const { a } = await removedElsewhere();
    await sync(a);
    a.context.saveTags(a.context.normalizeTag(tag('a2', 'edited later')));
    removal(a)[2].run();
    assert.deepEqual(plain(textsOf(a)), ['a1', 'edited later']);
});

test('a published icon removed elsewhere is still published after Undo', async () => {
    const server = fakeServer();
    const a = device(server), b = device(server);
    const published = { id: ID };
    a.context.loadSettings();
    a.context.saveMyIcon(ownIcon('my_abc123def.svg', { published }));
    a.context.commitTags([a.context.normalizeTag(tag('n', 'n', { leftLayout: '1', icons: [{ filename: 'my_abc123def.svg' }, null] }))]);
    await sync(a); await sync(b);
    b.context.removeTags(new Set(['n']));
    b.context.removeMyIcon('my_abc123def.svg');
    await sync(b); await sync(a);
    assert.equal(a.state.icons.length, 0);
    removal(a)[2].run();
    assert.deepEqual(plain(a.state.icons[0].published), published);
});

test('no Undo is offered when the safety copy could not be written', async () => {
    const { a } = await removedElsewhere();
    a.storage.set('infinitygrid_sync_backup', JSON.stringify({ time: 1, text: JSON.stringify({ tags: [tag('ancient')] }) }));
    const write = a.context.localStorage.setItem;
    a.context.localStorage.setItem = (key, value) => {
        if (key === 'infinitygrid_sync_backup') throw new Error('full');
        write(key, value);
    };
    await sync(a);
    assert.equal(removal(a)[2], undefined);
});

// ---------- Too much ----------

const manyIcons = (app, prefix, count) => app.context.commitIcons(Array.from({ length: count },
    (_, i) => app.context.normalizeMyIcon(ownIcon(`my_${prefix}${String(i).padStart(4, '0')}.svg`))));

test('more icons than sync keeps: the rest stays put, is said, and follows when there is room', async () => {
    const server = fakeServer();
    const a = device(server), b = device(server, [tag('b1')]);
    manyIcons(a, 'aaaaaa', 300); manyIcons(b, 'bbbbbb', 300);
    await sync(a); await sync(b); await sync(a);
    assert.equal(server.row.data.icons.length, 500);
    assert.deepEqual([a.state.icons.length, b.state.icons.length], [500, 500]);
    assert.equal(server.row.data.tags.length, 1, 'labels still get through');
    assert.ok(b.notices.some(([message]) => /at most 500 icons/.test(message)));
    assert.match(b.context._syncMeta().over, /500 icons/);
    const all = () => new Set([...a.state.icons, ...b.state.icons].map(item => item.filename)).size;
    await sync(b); await sync(a); await sync(b);
    assert.equal(all(), 600, 'nothing is deleted anywhere');
    for (const item of [...a.state.icons].slice(0, 100)) a.context.removeMyIcon(item.filename);
    await sync(a); await sync(b); await sync(a);
    assert.equal(server.row.data.icons.length, 500);
    assert.equal(b.context._syncMeta().over, '');
});

test('more labels than sync keeps stay on their device', async () => {
    const server = fakeServer();
    const a = device(server, Array.from({ length: 2005 }, (_, i) => tag(`id${i}`)));
    await sync(a); await sync(a);
    assert.equal(server.row.data.tags.length, 2000);
    assert.equal(a.state.tags.length, 2005);
    assert.match(a.context._syncMeta().over, /2000 labels/);
});

test('a refusal from the server names the limits', async () => {
    const app = sharedApp({ globals: { fetch: async (url, options) => (options.method === 'GET'
        ? json({ detail: 'none' }, 404) : json({ detail: 'The request is not valid.' }, 422)) } });
    app.context._saveSyncMeta(app.context._newSyncMeta(CODE, false));
    await app.context.syncNow();
    assert.equal(app.evaluate('_syncStatus'), 'large');
    assert.match(app.evaluate('_syncProblem'), /2000 labels and 500 icons/);
});

// ---------- Two tabs ----------

/** Two tabs of one browser: one storage. */
function tabs(server, fetches, locks) {
    const stored = new Map();
    const localStorage = { getItem: key => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, String(value)), removeItem: key => stored.delete(key) };
    const open = fetch => sharedApp({ globals: { localStorage, fetch, navigator: locks ? { locks } : {} } });
    return fetches.map(open);
}

async function twoTabs(locks) {
    const server = fakeServer();
    let release, busy = 0, most = 0, held = false;
    const gate = new Promise(resolve => { release = resolve; });
    const counted = slow => async (url, options) => {
        most = Math.max(most, ++busy);
        const response = await server.fetch(url, options);
        if (slow && held && options.method === 'GET') await gate;
        busy--;
        return response;
    };
    const [one, two] = tabs(server, [counted(false), counted(true)], locks);
    one.context.commitTags([one.context.normalizeTag(tag('x', 'x0'))]);
    one.context._saveSyncMeta(one.context._newSyncMeta(CODE, false));
    two.context.loadSavedData();
    await sync(one);
    one.context.saveTags(one.context.normalizeTag(tag('x', 'x1')));
    held = true; most = 0;
    const pause = () => new Promise(resolve => setTimeout(resolve, 80));
    const second = sync(two); await pause();
    const first = sync(one); await pause();
    release();
    await Promise.all([first, second]);
    await sync(one);
    return { server, most };
}

test('without browser locks, two tabs still sync one after the other', async () => {
    const { server, most } = await twoTabs();
    assert.equal(most, 1);
    assert.deepEqual(server.row.data.tags.map(item => item.texts[0]), ['x1']);
});

test('an answer that another tab has overtaken makes no duplicate', async () => {
    const { server } = await twoTabs({ request: (name, work) => work() });
    assert.deepEqual(server.row.data.tags.map(item => item.texts[0]), ['x1']);
});

test('a tab that missed what another tab saved does not sync it away', async () => {
    const server = fakeServer();
    const [one, two] = tabs(server, [server.fetch, server.fetch]);
    one.context.commitTags([one.context.normalizeTag(tag('a1'))]);
    one.context._saveSyncMeta(one.context._newSyncMeta(CODE, false));
    two.context.loadSavedData();
    await sync(one);
    two.context.saveTags(two.context.normalizeTag(tag('a2')));
    await sync(two); await sync(one);
    assert.deepEqual(plain(textsOf(one)), ['a1', 'a2']);
    assert.equal(server.row.data.tags.length, 2);
});

// ---------- Review, published things, whole characters ----------

test('the review screen prints what a label says, and marks what cannot be seen', () => {
    const { context } = sharedApp();
    const set = context._cleanSetContent({
        icons: [{ filename: 'my_shared1.svg', name: 'Rude picture', path: PATH }],
        labels: [
            tag('a', '', { leftLayout: '1', rightLayout: '0', icons: [{ filename: 'my_shared1.svg' }, null] }),
            tag('b', 'M3 nut', { leftLayout: '1', icons: [{ filename: 'my_shared1.svg' }, null], sections: [{ leftLayout: '0', rightLayout: '1', textSize: 10, texts: ['tiny words', ''], icons: [null, null] }] }),
            tag('c', 'unseen words', { contentColor: '#000000', backgroundColor: '#080808' })
        ]
    });
    const [icon, both, faint] = set.labels.map(item => context._reviewLabelHtml(item, set.icons).replace(/<[^>]*>/g, ' '));
    assert.match(icon, /Rude picture/);
    assert.match(both, /M3 nut \/ tiny words\. Icons: Rude picture/);
    assert.match(faint, /unseen words/);
    assert.match(faint, /Hard to see/);
    assert.doesNotMatch(icon + both, /Hard to see/);
});

test('only a group that nothing uses yet is marked as new', () => {
    const { context } = sharedApp();
    context.getIconGroups = () => [{ group: 'Fasteners / Screws', count: 9 }];
    const card = group => context._reviewItemHtml(context._cleanReviewItem(
        { id: '0123456789abcdef', kind: 'sets', status: 'pending', name: 'Set', group, count: 1, new_group: true }));
    assert.doesNotMatch(card('Fasteners / Screws'), /New group/);
    assert.match(card('Rude words'), /New group/);
});

test('a label that comes back takes its old place', async () => {
    const server = fakeServer();
    const [a, b] = [device(server, [tag('1'), tag('2'), tag('3')]), device(server)];
    await sync(a);
    await sync(b);
    b.context.removeTags(new Set(['2']));
    await sync(b);
    await sync(a);
    assert.deepEqual(plain(a.state.tags.map(item => item.id)), ['1', '3']);
    removal(a)[2].run();
    assert.deepEqual(plain(a.state.tags.map(item => item.id)), ['1', '2', '3']);
});

test('names and words are cut between characters, never inside one', () => {
    const { context } = sharedApp();
    assert.equal(context._communityText('ab\u{1F529}cd', 3), 'ab\u{1F529}');
    assert.equal(context._communityErrorText(400, `${'x'.repeat(199)}\u{1F529}y`), `${'x'.repeat(199)}\u{1F529}`);
});

// ---------- Everything at once ----------

test('random edits, icons, words, undo and a second tab converge and lose nothing', async () => {
    for (let seed = 1; seed <= 30; seed++) {
        let state = seed * 7;
        const random = limit => { state = (state * 48271) % 2147483647; return state % limit; };
        const server = fakeServer();
        const [first, second] = tabs(server, [server.fetch, server.fetch], { request: (name, work) => work() });
        const other = device(server);
        first.context._saveSyncMeta(first.context._newSyncMeta(CODE, false));
        const apps = [first, second, other];
        const expected = { labels: new Set(), drawings: new Set() };
        const held = app => ({ labels: app.state.tags.map(item => item.texts[0]), drawings: app.state.icons.filter(item => !item.archived).map(item => item.path) });
        let counter = 0;
        for (let step = 0; step < 40; step++) {
            const app = apps[random(3)];
            const { context } = app;
            const action = random(11);
            const fresh = () => `t${seed}-${++counter}`;
            const drawing = () => `M${++counter} ${seed}L90 10L90 90Z`;
            context.refreshFromStorage();
            const before = held(app);
            const list = app.state.tags, mine = app.state.icons.filter(item => !item.archived);
            if (action === 0 || !list.length) context.saveTags(context.normalizeTag(tag(`id${seed}-${++counter}`, fresh())));
            else if (action === 1) context.saveTags(context.normalizeTag(tag(list[random(list.length)].id, fresh())));
            else if (action === 2) context.removeTags(new Set([list[random(list.length)].id]));
            else if (action === 3) context.saveMyIcon(ownIcon(`my_i${seed}x${++counter}abc.svg`, { path: drawing() }));
            else if (action === 4 && mine.length) context.saveMyIcon({ ...mine[random(mine.length)], ...(random(2) ? { path: drawing() } : { name: fresh() }) });
            else if (action === 5 && mine.length) context.removeMyIcon(mine[random(mine.length)].filename);
            else if (action === 6) context.setIconTags('mechanical_nut_hex.svg', [fresh()]);
            else if (action === 7) app.notices.filter(notice => notice[2]?.label === 'Undo' && !/another device/.test(notice[0])).at(-1)?.[2].run();
            else {
                if (random(5) === 0) server.fail = { method: random(2) ? 'PUT' : 'GET', afterwards: random(2) === 1 };
                await sync(app).catch(() => {});
                continue;
            }
            const after = held(app);
            for (const kind of ['labels', 'drawings']) {
                before[kind].filter(item => !after[kind].includes(item)).forEach(item => expected[kind].delete(item));
                // What undo brings back is the old version, which another device may rightly delete.
                if (action !== 7) after[kind].filter(item => !before[kind].includes(item)).forEach(item => expected[kind].add(item));
            }
        }
        server.fail = null;
        for (const app of [first, other, first, other]) await sync(app);
        second.context.refreshFromStorage();
        const view = app => ({
            labels: plain(app.state.tags.map(item => [item.id, item.texts[0]])),
            icons: iconsOf(app).map(item => [item.filename, item.name, item.path]),
            words: plain(app.state.iconTags)
        });
        assert.deepEqual(view(first), view(other), `seed ${seed}: devices agree`);
        assert.deepEqual(view(second), view(first), `seed ${seed}: tabs agree`);
        for (const [kind, has] of [['labels', first.state.tags.map(item => item.texts[0])], ['drawings', first.state.icons.map(item => item.path)]]) {
            assert.deepEqual([...expected[kind]].filter(item => !has.includes(item)), [], `seed ${seed}: no ${kind} lost`);
        }
    }
});
