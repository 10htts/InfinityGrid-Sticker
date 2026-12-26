const assert = require('node:assert/strict');
const test = require('node:test');
const { loadApp } = require('./frontend-harness.cjs');

const id = '1234567890abcdef';
const shape = 'M10 10L90 10L90 90Z';
const ink = { filename: 'my_tipcase1.svg', name: 'Tip Case', path: shape };
const colour = { filename: 'my_printer2.svg', name: 'Printer', path: shape, colors: [{ color: '#ff0000', path: shape }] };

function label(text, icon = ink) {
    return {
        size: '1u', labelShape: 'classic', leftLayout: '1', rightLayout: '1',
        icons: [{ filename: icon.filename }, null], texts: [text, ''], iconSize: 100, textSize: 100
    };
}

function pendingSet(content) {
    const app = loadApp();
    const { context, makeElement } = app;
    const calls = [], notices = [];
    context._ownerApi = async (url, options) => {
        calls.push([url, options?.method || 'GET']);
        return content;
    };
    context._sharedChanged = async () => {};
    context.showNotice = message => notices.push(message);
    app.evaluate(`_review.items = [{ id: '${id}', kind: 'sets', name: 'Nozzle tips' }]`);
    const card = makeElement(), host = makeElement(), button = makeElement('button');
    card.dataset.item = id;
    card.querySelector = selector => selector === '[data-labels]' ? host : host.children.includes(button) ? button : null;
    host.contains = node => host.children.includes(node);
    Object.defineProperty(host, 'innerHTML', {
        set(html) { this.html = html; this.replaceChildren(); }, get() { return this.html; }
    });
    host.append(button);
    const approve = () => context._actOnReviewItem(card, 'approve', makeElement('button'));
    return { ...app, calls, notices, host, button, approve };
}

test('owner sees all labels before approving a set with default-colour personal artwork', async () => {
    for (const last of [ink, colour]) {
        const set = {
            icons: last === ink ? [ink] : [ink, colour],
            labels: [label('Tips A'), label('Tips B'), label('Tips C', last)]
        };
        const { calls, host, notices, approve } = pendingSet(set);
        await Promise.all([approve(), approve()]);
        assert.deepEqual(calls, [[`/api/community/sets/${id}`, 'GET']]);
        assert.deepEqual(notices, []);
        assert.equal(host.innerHTML.match(/data-borrowed=/g).length, 3);
        assert.match(host.innerHTML, /Tips A/);
        assert.match(host.innerHTML, /Tip Case/);
        assert.equal((host.innerHTML.match(/In one colour/g) || []).length, last === colour ? 1 : 0);
        await approve();
        assert.deepEqual(calls.at(-1), [`/api/community/sets/${id}/approve`, 'POST']);
    }
});

test('a failed set preview can be retried before approving and never exposes a raw exception', async () => {
    const { context, calls, host, button, notices, approve } = pendingSet({ icons: [ink], labels: [label('Tips')] });
    const draw = context._drawLabels;
    context._drawLabels = () => { throw new Error('Rendering exception'); };
    await approve();
    assert.match(notices[0], /could not be shown/);
    assert.ok(host.contains(button) && !button.disabled);
    context._drawLabels = draw;
    await approve();
    assert.deepEqual(calls.map(call => call[1]), ['GET', 'GET']);
    assert.match(host.innerHTML, /Tips/);
    await approve();
    assert.equal(calls.at(-1)[1], 'POST');
});

test('a failed borrowed image offers a retry while the other labels stay visible', async () => {
    const { context, host, button, approve, calls } = pendingSet({ icons: [ink], labels: [label('Tips'), label('Spare')] });
    const jobs = [];
    context._whenVisible = (image, job) => jobs.push(job);
    context._labelSvgWithIcons = async () => '<svg/>';
    host.querySelectorAll = selector => selector === 'img[data-borrowed]' ? [{
        isConnected: true, dataset: { borrowed: host.innerHTML.match(/data-borrowed="([^"]+)"/)[1] },
        async decode() { throw new Error('Image failed'); }
    }] : [];
    await approve();
    await jobs[0]();
    assert.match(host.innerHTML, /Spare/);
    assert.ok(host.contains(button) && !button.disabled);
    assert.match(button.textContent, /Try again/);
    await approve();
    assert.deepEqual(calls.map(call => call[1]), ['GET', 'GET']);
});

async function guestSet() {
    const elements = {};
    const app = loadApp({ elements });
    const { context, makeElement, evaluate } = app;
    const root = elements.setsView = makeElement();
    const add = makeElement('button'), again = makeElement('button'), go = makeElement('a'), hint = makeElement();
    root.querySelector = key => ({
        '[data-action="add"]': add, '[data-action="again"]': again, '[data-go]': go, '[data-hint]': hint
    })[key];
    const set = context._cleanSetContent({ icons: [ink], labels: ['A', 'B', 'C'].map(text => label(text)) });
    context._loadSet = async () => ({ ...set, name: 'Tips', group: 'Hardware' });
    context._initSetsView();
    evaluate(`_communityLoadedAt = 1; _setsArgument = '${id}'`);
    const undo = [], timers = [];
    context.showNotice = (message, tone, action) => { if (action?.label === 'Undo') undo.push(action.run); };
    context.setTimeout = callback => timers.push(callback);
    await context._renderSetDetail(root, id);
    const first = makeElement('button');
    first.dataset.id = set.labels[0].id;
    return { app, open: evaluate('_openSet'), add, again, go, first, undo: () => undo.pop()(), wait: () => timers.shift()() };
}

test('a shared set cannot be added twice by a quick repeat, but an explicit new copy and Undo work', async () => {
    const { app, open, add, again, go, undo, wait } = await guestSet();
    assert.equal(add.textContent, 'Add all 3 to my labels');
    assert.ok(go.hidden && again.hidden);
    open.add(add);
    assert.ok(add.hidden && !go.hidden && !again.hidden);
    open.add(add);
    open.add(again);
    assert.equal(app.state.tags.length, 3);
    const stored = app.storage.get('infinitygrid_tags');
    wait();
    open.add(again);
    assert.equal(app.state.tags.length, 6);
    undo();
    assert.equal(app.storage.get('infinitygrid_tags'), stored);
    assert.equal(app.state.icons.length, 1);
    assert.ok(add.hidden && !go.hidden);
});

test('adding the rest of a shared set skips the labels already selected and reflects Undo', async () => {
    const { app, open, add, first, go, undo } = await guestSet();
    open.pick(first);
    open.add(add);
    assert.equal(app.state.tags.length, 1);
    undo();
    assert.ok(!add.hidden && go.hidden);
    assert.equal(app.state.tags.length, 0);
    open.add(add);
    open.pick(first);
    assert.equal(add.textContent, 'Add 2 new labels');
    open.add(add);
    assert.deepEqual([...app.state.tags.map(tag => tag.texts[0])].sort(), ['A', 'B', 'C']);
    assert.ok(add.hidden && !go.hidden);
});
