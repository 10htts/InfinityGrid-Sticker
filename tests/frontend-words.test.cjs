const assert = require('node:assert/strict');
const test = require('node:test');
const { loadApp } = require('./frontend-harness.cjs');

const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers });
const HOSTILE = '"><img src=x onerror=alert(1)>';

/** The container of the button, with the four parts it looks for. */
function fakeContainer() {
    const listeners = {};
    const parts = new Map();
    return {
        innerHTML: '',
        isConnected: true,
        listeners,
        part(selector) {
            if (!parts.has(selector)) parts.set(selector, { textContent: '', innerHTML: '', hidden: false, disabled: false });
            return parts.get(selector);
        },
        querySelector(selector) { return this.part(selector); },
        closest: () => null,
        addEventListener(type, listener) { listeners[type] = listener; }
    };
}

async function suggesting({ words = true, answer = () => json({ words: ['bolt', 'Washer', 'm3'] }), name = 'Nut', have = [] } = {}) {
    const asked = [];
    const app = loadApp({ globals: {
        console: { ...console, warn() {} },
        fetch: async (url, options) => {
            if (url === '/api/community') return json({ mode: 'review', words, version: '1', icons: [], sets: [] });
            asked.push({ url, ...options });
            return answer();
        }
    } });
    await app.context.loadCommunity();
    const form = { name, group: 'Parts', have: [...have] };
    const container = fakeContainer();
    app.context.attachWordSuggestions(container, {
        getName: () => form.name,
        getGroup: () => form.group,
        getWords: () => form.have,
        addWord: word => { if (form.have.length < 3) form.have.push(word); }
    });
    const press = value => container.listeners.click?.({ target: { closest: () => ({ dataset: { suggest: String(value) } }) } });
    const settle = () => new Promise(resolve => setTimeout(resolve, 20));
    return {
        form, container, asked, press, settle,
        button: container.part('button'),
        chips: container.part('.community-suggested'),
        status: container.part('[role="status"]'),
        hint: container.part('.hint')
    };
}

test('nothing at all on a site that cannot suggest', async () => {
    const { container, asked } = await suggesting({ words: false });
    assert.equal(container.innerHTML, '');
    assert.deepEqual([Object.keys(container.listeners).length, asked.length], [0, 0]);
});

test('it waits for a name, never asks on its own, and says where the name goes', async () => {
    const app = await suggesting({ name: '  ' });
    assert.equal(app.button.disabled, true);
    assert.match(app.hint.textContent, /name first/);
    app.press('ask');
    app.form.name = 'Nut';
    app.container.listeners.input();
    assert.equal(app.button.disabled, false);
    assert.match(app.hint.textContent, /sent to an AI service/);
    await app.settle();
    assert.equal(app.asked.length, 0);
});

test('one question at a time; the answer becomes chips to tap', async () => {
    const app = await suggesting({ have: ['m3'] });
    app.press('ask');
    app.press('ask');
    assert.equal(app.button.disabled, true);
    assert.equal(app.button.textContent, 'Thinking…');
    await app.settle();
    assert.equal(app.asked.length, 1);
    assert.equal(app.asked[0].url, '/api/words');
    assert.deepEqual(JSON.parse(app.asked[0].body), { name: 'Nut', group: 'Parts', tags: ['m3'] });
    assert.match(app.chips.innerHTML, /Add bolt[\s\S]*Add washer[\s\S]*Add all/);
    assert.doesNotMatch(app.chips.innerHTML, /Add m3/, 'words it already has are not offered');
    app.press(1);
    assert.deepEqual(app.form.have, ['m3', 'washer']);
    assert.doesNotMatch(app.chips.innerHTML, /washer|Add all/);
    app.press('all');
    assert.equal(app.chips.hidden, true);
    assert.equal(app.status.textContent, '');
});

test('a full list keeps the chip and says so', async () => {
    const app = await suggesting({ have: ['a', 'b', 'c'] });
    app.press('ask');
    await app.settle();
    app.press(0);
    assert.match(app.chips.innerHTML, /Add bolt/);
    assert.match(app.status.textContent, /Remove one first/);
});

test('a new name or group invalidates suggested words without losing accepted words or asking again', async () => {
    for (const key of ['name', 'group']) {
        const app = await suggesting();
        await app.press('ask');
        app.press(0);
        assert.match(app.chips.innerHTML, /Add washer/);
        app.form[key] = 'Switches';
        app.container.listeners.change();
        assert.equal(app.chips.hidden, true);
        app.press('all');
        assert.deepEqual(app.form.have, ['bolt']);
        assert.equal(app.asked.length, 1);
    }
});

test('switching groups while waiting also discards a late answer', async () => {
    const app = await suggesting();
    const pending = app.press('ask');
    app.form.group = 'Other parts';
    app.container.listeners.change();
    await pending;
    assert.equal(app.chips.innerHTML, '');
    assert.equal(app.button.disabled, false);
});

test('what the server sends is escaped', async () => {
    const app = await suggesting({ answer: () => json({ words: [HOSTILE, 5, null] }) });
    app.press('ask');
    await app.settle();
    assert.ok(app.chips.innerHTML.includes('&lt;img'));
    assert.ok(!app.chips.innerHTML.includes('<img'));
});

test('an answer for a closed dialog or an old name is dropped', async () => {
    for (const change of [app => { app.container.isConnected = false; }, app => { app.form.name = 'Screw'; }]) {
        const app = await suggesting();
        app.press('ask');
        change(app);
        await app.settle();
        assert.equal(app.chips.innerHTML, '');
    }
});

test('trouble is one plain line, and the button can be pressed again', async () => {
    for (const [answer, sentence] of [
        [() => json({ detail: 'slow down' }, 429, { 'Retry-After': '60' }), /Too many requests right now\. Try again later\./],
        [() => json({ detail: 'The AI did not answer.' }, 503), /^The AI did not answer\.$/],
        [() => { throw new Error('down'); }, /No connection/],
        [() => json({ words: [] }), /No new words/]
    ]) {
        const app = await suggesting({ answer });
        app.press('ask');
        await app.settle();
        assert.match(app.status.textContent, sentence);
        assert.equal(app.button.disabled, false);
    }
});
