const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { loadApp } = require('./frontend-harness.cjs');

const STORAGE_KEY = 'infinitygrid_tags';
const FONT_URL = '/assets/fonts/Bungee-Regular.ttf';

function tag(id = 'existing', overrides = {}) {
    return {
        id, name: 'Existing label', size: '1u', leftLayout: '0', rightLayout: '1',
        icons: [null, null], texts: ['Existing', ''], textAlign: 'center',
        iconSize: 100, textSize: 100, createdAt: 123, ...overrides
    };
}

function stateApp(options = {}) {
    const errors = [];
    const notices = [];
    const app = loadApp({
        ...options,
        globals: { console: { ...console, error: (...args) => errors.push(args) }, ...options.globals }
    });
    app.context.renderDashboard = () => {};
    app.context.showNotice = (...args) => notices.push(args);
    return { ...app, state: app.state, errors, notices };
}

function deferred() {
    let resolve, reject;
    const promise = new Promise((resolvePromise, rejectPromise) => { resolve = resolvePromise; reject = rejectPromise; });
    return { promise, resolve, reject };
}

function installCollection(app, tags = [tag()]) {
    app.state.tags = tags;
    app.storage.set(STORAGE_KEY, JSON.stringify(tags));
    return { tags, serialized: app.storage.get(STORAGE_KEY) };
}

function assertUnchanged(app, before) {
    assert.equal(app.state.tags, before.tags, 'original collection remains assigned');
    assert.equal(JSON.stringify(app.state.tags), before.serialized, 'collection contents are unchanged');
    assert.equal(app.storage.get(STORAGE_KEY), before.serialized, 'stored backup is unchanged');
}

test('import rejects a later invalid label atomically without writing storage', () => {
    const app = stateApp();
    const before = installCollection(app);
    let writes = 0;
    app.context.localStorage.setItem = () => { writes++; };
    assert.throws(() => app.context.importJSONString(JSON.stringify([
        tag('new-valid'), tag('invalid', { size: 'unsupported' })
    ])), /Tag 2: Unknown size/);
    assert.equal(writes, 0);
    assertUnchanged(app, before);
});

test('import deduplicates existing and repeated IDs without replacing saved labels', () => {
    const app = stateApp();
    const existing = tag();
    installCollection(app, [existing]);
    const result = app.context.importJSONString(JSON.stringify({ tags: [
        tag('existing', { name: 'Attempted overwrite' }),
        tag('new', { name: 'First copy' }), tag('new', { name: 'Second copy' })
    ] }));
    assert.equal(result.addedCount, 1);
    assert.equal(app.state.tags.length, 2);
    assert.equal(app.state.tags[0].name, 'First copy');
    assert.equal(app.state.tags[1], existing);
    assert.deepEqual(JSON.parse(app.storage.get(STORAGE_KEY)).map(item => item.id), ['new', 'existing']);
});

test('null and invalid import roots leave the collection and backup intact', () => {
    const app = stateApp();
    const before = installCollection(app);
    for (const value of [null, {}, { tags: null }, 42, 'tags']) {
        assert.throws(() => app.context.importJSONString(JSON.stringify(value)), /Invalid JSON format/);
        assertUnchanged(app, before);
    }
});

test('hostile tag IDs and nonlocal SVG paths are rejected before persistence', () => {
    const app = stateApp();
    const before = installCollection(app);
    const invalid = [
        tag("x');alert(1);//"), tag('x" onmouseover="alert(1)'), tag('../tag'),
        ...['../icon.svg', '/icon.svg', 'https://example.com/icon.svg', 'javascript:alert(1)', 'icon.svg?x=1', 'x" onerror="alert(1).svg']
            .map(svg => tag('new', { icons: [{ svg }, null] }))
    ];
    for (const candidate of invalid) {
        assert.throws(() => app.context.importJSONString(JSON.stringify([candidate])), /Tag 1:/);
        assertUnchanged(app, before);
    }
});

test('imported names and text remain escaped in rendered HTML attributes and SVG text', async () => {
    const app = loadApp();
    const hostile = `\" onerror=\"alert('x')\"><script>boom&</script>`;
    const normalized = app.context.normalizeTag(tag('safe-id', { name: hostile, texts: [hostile, ''] }));
    app.state.tags = [normalized];
    app.elements.dashboard = app.makeElement();
    app.context.generateMissingPreviews = async () => {};
    app.context.renderDashboard();
    const html = app.elements.dashboard.innerHTML;
    assert.ok(html.includes('alt="&quot; onerror=&quot;alert(&#39;x&#39;)&quot;&gt;&lt;script&gt;boom&amp;&lt;/script&gt;"'));
    assert.ok(!html.includes('<script>'));
    assert.ok(!html.includes(' onerror="'));
    const svg = await app.context.generateSVGString(normalized);
    assert.ok(svg.includes('&quot; onerror=&quot;alert(&apos;x&apos;)&quot;&gt;&lt;script&gt;boom&amp;&lt;/script&gt;'));
    assert.ok(!svg.includes('<script>'));
});

test('storage quota failures preserve labels during save, delete, clear and import', async () => {
    const app = stateApp();
    const before = installCollection(app);
    app.context.localStorage.setItem = () => { throw new Error('QuotaExceededError'); };
    app.context.generateSVGString = async () => '<svg></svg>';
    Object.assign(app.state, { editingId: 'existing', currentSize: '1u', leftLayout: '0', rightLayout: '1', texts: ['Unsaved edit', ''] });
    assert.equal(await app.context.saveTag(false), false);
    assertUnchanged(app, before);
    assert.equal(app.state.editingId, 'existing');
    assert.equal(app.state.texts[0], 'Unsaved edit', 'editor retains unsaved text for recovery');
    app.context.deleteTag('existing');
    assertUnchanged(app, before);
    app.context.clearAllTags();
    assertUnchanged(app, before);
    assert.throws(() => app.context.importJSONString(JSON.stringify([tag('new')])), /No tags were imported/);
    assertUnchanged(app, before);
    assert.ok(app.notices.every(([message, tone]) => message.includes('could not be saved') && tone === 'error'));
    assert.equal(app.evaluate('_saveBusy'), false, 'a failed save releases the save lock');
});

test('double-clicking Save while its preview is pending creates one persisted label', async () => {
    const app = stateApp();
    const preview = deferred();
    let previewCalls = 0;
    let writes = 0;
    const persist = app.context.localStorage.setItem;
    app.context.localStorage.setItem = (...args) => { writes++; persist(...args); };
    app.context.generateSVGString = () => { previewCalls++; return preview.promise; };
    Object.assign(app.state, { editingId: null, currentSize: '1u', leftLayout: '0', rightLayout: '1', texts: ['New label', ''] });
    const firstSave = app.context.saveTag(false);
    assert.equal(await app.context.saveTag(false), false);
    assert.equal(previewCalls, 1);
    assert.equal(writes, 0, 'nothing is persisted before preview completes');
    assert.equal(app.state.tags.length, 0);
    preview.resolve('<svg></svg>');
    assert.equal(await firstSave, true);
    assert.equal(writes, 1);
    assert.equal(app.state.tags.length, 1);
    assert.equal(app.state.editingId, app.state.tags[0].id);
    const saved = JSON.parse(app.storage.get(STORAGE_KEY));
    assert.equal(saved.length, 1);
    assert.equal(saved[0].texts[0], 'New label');
    assert.equal(saved[0].preview, undefined, 'derived preview data does not consume backup storage');
});

test('icon source requests deduplicate concurrent and sequential reads', async () => {
    const response = deferred();
    const requests = [];
    const app = loadApp({ globals: { fetch: url => { requests.push(url); return response.promise; } } });
    const first = app.context.getIconSource('electrical_test_icon.svg');
    const second = app.context.getIconSource('electrical_test_icon.svg');
    assert.equal(requests.length, 1);
    response.resolve(new Response('<svg>icon</svg>'));
    assert.deepEqual(await Promise.all([first, second]), ['<svg>icon</svg>', '<svg>icon</svg>']);
    assert.equal(await app.context.getIconSource('electrical_test_icon.svg'), '<svg>icon</svg>');
    assert.equal(requests.length, 1);
});

test('failed icon requests are shared while pending and retried on the next read', async () => {
    let calls = 0;
    const response = deferred();
    const app = loadApp({ globals: { fetch: () => ++calls === 1 ? response.promise : Promise.resolve(new Response('<svg>retried</svg>')) } });
    const pending = [app.context.getIconSource('electrical_test_icon.svg'), app.context.getIconSource('electrical_test_icon.svg')];
    const completed = Promise.allSettled(pending);
    response.resolve(new Response('Unavailable', { status: 503 }));
    const outcomes = await completed;
    assert.ok(outcomes.every(result => result.status === 'rejected' && /HTTP 503/.test(result.reason.message)));
    assert.equal(calls, 1);
    assert.equal(await app.context.getIconSource('electrical_test_icon.svg'), '<svg>retried</svg>');
    assert.equal(calls, 2);
});

test('catalog versions preserve unchanged icon cache entries and invalidate changed versions', async () => {
    let version = 'catalog-v1';
    const requests = [];
    const app = loadApp({ globals: { fetch: async url => {
        if (url === '/api/icons') return Response.json({ version, files: ['electrical_test_icon.svg'] });
        requests.push(url);
        return new Response(`<svg>${version}</svg>`);
    } } });
    app.elements.editorModal = app.makeElement();
    app.evaluate("ICONS_CACHE_TOKEN = 'catalog-v1'; ICONS_FILES = ['electrical_test_icon.svg'];");
    assert.equal(await app.context.getIconSource('electrical_test_icon.svg'), '<svg>catalog-v1</svg>');
    const same = await app.context.fetchIconsFromBackend({ onlyIfChanged: true });
    assert.equal(same.success, true);
    assert.equal(same.changed, false);
    await app.context.getIconSource('electrical_test_icon.svg');
    assert.equal(requests.length, 1);
    version = 'catalog-v2';
    const changed = await app.context.fetchIconsFromBackend({ onlyIfChanged: true });
    assert.equal(changed.success, true);
    assert.equal(changed.changed, true);
    assert.equal(await app.context.getIconSource('electrical_test_icon.svg'), '<svg>catalog-v2</svg>');
    assert.equal(requests.length, 2);
    assert.ok(requests[1].endsWith('?v=catalog-v2'));
});

test('SVG embeds the actual label font and fetches it once across concurrent and later exports', async () => {
    const font = fs.readFileSync(path.join(__dirname, '..', 'assets', 'fonts', 'Bungee-Regular.ttf'));
    let fetches = 0;
    const app = loadApp({ globals: { fetch: async url => {
        assert.equal(url, FONT_URL);
        fetches++;
        return new Response(font);
    } } });
    const outputs = await Promise.all([1, 2, 3].map(() => app.context.generateSVGString(tag())));
    outputs.push(await app.context.generateSVGString(tag()));
    assert.equal(fetches, 1);
    for (const svg of outputs) {
        assert.match(svg, /@font-face\s*\{\s*font-family:\s*StickerText;/);
        assert.ok(!svg.includes('Bungee Outline'), 'SVG no longer references the outline font');
        const encoded = svg.match(/data:font\/ttf;base64,([A-Za-z0-9+/=]+)/)?.[1];
        assert.ok(encoded, 'SVG has a self-contained font source');
        assert.ok(Buffer.from(encoded, 'base64').equals(font), 'embedded bytes match bundled font');
    }
});

function editorApp(options = {}) {
    const app = stateApp(options);
    for (const id of ['editorModal', 'slotEditorModal', 'slotEditorPanel', 'modalTitle']) {
        app.elements[id] = app.makeElement();
        app.elements[id].id = id;
    }
    for (const name of ['renderSizeSelector', 'renderShapeSelector', 'renderLayoutSelectors', 'renderZoneEditor', 'renderCanvas', 'renderIconZonePanel']) {
        app.context[name] = () => {};
    }
    app.context.generateSVGString = async () => '<svg></svg>';
    installCollection(app);
    return app;
}

test('unchanged editor closes without asking to discard changes', () => {
    let confirmations = 0;
    const app = editorApp({ globals: { confirm: () => { confirmations++; return false; } } });
    app.context.openEditor('existing');
    assert.equal(app.context.hasUnsavedChanges(), false);
    app.context.closeEditor();
    assert.equal(confirmations, 0);
    assert.equal(app.elements.editorModal.classList.contains('active'), false);
    assert.equal(app.state.editingId, null);
    assert.equal(app.evaluate('_modalStack.length'), 0);
});

test('declining discard keeps changed editor open and preserves unsaved text', () => {
    const prompts = [];
    const app = editorApp({ globals: { confirm: message => { prompts.push(message); return false; } } });
    const originalBackup = app.storage.get(STORAGE_KEY);
    app.context.openEditor('existing');
    app.context.updateText(0, 'Keep this edit');
    assert.equal(app.context.hasUnsavedChanges(), true);
    app.context.closeEditor();
    assert.deepEqual(prompts, ['Discard unsaved changes to this label?']);
    assert.equal(app.elements.editorModal.classList.contains('active'), true);
    assert.equal(app.state.editingId, 'existing');
    assert.equal(app.state.texts[0], 'Keep this edit');
    assert.equal(app.state.tags[0].texts[0], 'Existing');
    assert.equal(app.storage.get(STORAGE_KEY), originalBackup);
});

test('confirming discard closes the editor without changing the saved label', () => {
    let confirmations = 0;
    const app = editorApp({ globals: { confirm: () => { confirmations++; return true; } } });
    const originalBackup = app.storage.get(STORAGE_KEY);
    app.context.openEditor('existing');
    app.context.updateText(0, 'Discard this edit');
    app.context.closeEditor();
    assert.equal(confirmations, 1);
    assert.equal(app.elements.editorModal.classList.contains('active'), false);
    assert.equal(app.state.editingId, null);
    assert.equal(app.state.tags[0].texts[0], 'Existing');
    assert.equal(app.storage.get(STORAGE_KEY), originalBackup);
    app.context.openEditor('existing');
    assert.equal(app.state.texts[0], 'Existing', 'reopening loads persisted content');
    assert.equal(app.context.hasUnsavedChanges(), false);
});

test('Save persists edits and closes without a discard prompt', async () => {
    let confirmations = 0;
    const app = editorApp({ globals: { confirm: () => { confirmations++; return false; } } });
    app.context.openEditor('existing');
    app.context.updateText(0, 'Saved edit');
    assert.equal(await app.context.saveTag(), true);
    assert.equal(confirmations, 0);
    assert.equal(app.elements.editorModal.classList.contains('active'), false);
    assert.equal(app.state.editingId, null);
    assert.equal(app.state.tags[0].texts[0], 'Saved edit');
    assert.equal(JSON.parse(app.storage.get(STORAGE_KEY))[0].texts[0], 'Saved edit');
});

test('Escape closes only the nested icon picker, reverting its edits and preserving parent edits', async () => {
    let confirmations = 0;
    let prevented = 0;
    const app = editorApp({ globals: { confirm: () => { confirmations++; return false; } } });
    app.context.openEditor('existing');
    app.context.updateText(0, 'Unsaved parent edit');
    app.state.selectedZone = { type: 'icon', index: 0 };
    await app.context.openIconPicker();
    assert.equal(app.elements.editorModal.inert, true, 'nested picker suspends parent interaction');
    app.state.icons[0] = { name: 'Temporary', svg: 'electrical_temporary.svg', filename: 'electrical_temporary.svg' };
    app.context.markZoneEditDirty();
    app.listeners.get('keydown')({ key: 'Escape', preventDefault: () => { prevented++; } });
    assert.equal(prevented, 1);
    assert.equal(confirmations, 0);
    assert.equal(app.elements.slotEditorModal.classList.contains('active'), false);
    assert.equal(app.elements.editorModal.classList.contains('active'), true);
    assert.equal(app.elements.editorModal.inert, false);
    assert.equal(app.evaluate('_modalStack.length'), 1);
    assert.equal(app.state.editingId, 'existing');
    assert.equal(app.state.icons[0], null, 'cancel restores the icon picker snapshot');
    assert.equal(app.state.texts[0], 'Unsaved parent edit');
    assert.equal(app.context.hasUnsavedChanges(), true);
});

test('corrupt startup storage remains recoverable and blocks writes until a valid restore', async () => {
    const original = '{"incomplete backup":';
    const app = stateApp({ storage: { [STORAGE_KEY]: original } });
    app.context.loadFromStorage();
    assert.equal(app.state.tags.length, 0);
    assert.equal(app.storage.get(STORAGE_KEY), original);
    assert.equal(app.context.saveToStorage([tag('replacement')]), false);
    assert.equal(app.storage.get(STORAGE_KEY), original);
    let exported;
    app.context.openJSONExportModal = (data, filename) => { exported = { data, filename }; };
    await app.context.exportTagsJSON();
    assert.deepEqual(exported, { data: original, filename: 'infinitygrid_recovery.json' });
    assert.equal(app.context.saveToStorage([tag('replacement')]), false, 'exporting does not remove the recovery guard');
    assert.throws(() => app.context.importJSONString('[null]'), /Tag 1:/);
    assert.equal(app.storage.get(STORAGE_KEY), original);
    app.context.confirm = () => false;
    assert.throws(() => app.context.importJSONString(JSON.stringify([tag('replacement')])), /Restore cancelled/);
    assert.equal(app.storage.get(STORAGE_KEY), original);
    assert.equal(app.state.tags.length, 0);
    app.context.confirm = () => true;
    assert.equal(app.context.importJSONString(JSON.stringify([tag('replacement')])).addedCount, 1);
    assert.equal(app.state.tags[0].id, 'replacement');
    assert.equal(JSON.parse(app.storage.get(STORAGE_KEY))[0].id, 'replacement');
    assert.equal(app.evaluate('_unreadStorageData'), null);
});

test('quota failure during recovery preserves the corrupt backup and reinstates its write guard', () => {
    const original = 'not valid JSON';
    const app = stateApp({ storage: { [STORAGE_KEY]: original } });
    app.context.loadFromStorage();
    const persist = app.context.localStorage.setItem;
    app.context.localStorage.setItem = () => { throw new Error('QuotaExceededError'); };
    assert.throws(() => app.context.importJSONString(JSON.stringify([tag('replacement')])), /No tags were imported/);
    assert.equal(app.storage.get(STORAGE_KEY), original);
    assert.equal(app.state.tags.length, 0);
    assert.equal(app.evaluate('_unreadStorageData'), original);
    app.context.localStorage.setItem = persist;
    assert.equal(app.context.saveToStorage([tag('replacement')]), false);
    assert.equal(app.storage.get(STORAGE_KEY), original);
});

test('Clear All removes the entire persisted collection and reloads empty', () => {
    const tags = Array.from({ length: 61 }, (_, index) => tag(`tag-${index}`, { name: `Tag ${index}` }));
    const app = loadApp();
    app.elements.dashboard = app.makeElement();
    app.state.tags = tags;
    app.storage.set(STORAGE_KEY, JSON.stringify(tags));
    assert.equal(app.context.executeClearAllTags(), true);
    assert.equal(app.state.tags.length, 0);
    assert.equal(app.storage.get(STORAGE_KEY), '[]');
    const reloaded = loadApp({ storage: { [STORAGE_KEY]: app.storage.get(STORAGE_KEY) } });
    reloaded.context.loadFromStorage();
    assert.equal(reloaded.state.tags.length, 0);
});

test('Clear All ignores a zero-result filter and clears every stored tag', () => {
    const app = loadApp();
    app.elements.dashboard = app.makeElement();
    app.state.tags = [tag('first', { name: 'Visible' }), tag('second', { name: 'Other' })];
    app.storage.set(STORAGE_KEY, JSON.stringify(app.state.tags));
    app.context.updateTagSearch('does-not-match');
    assert.equal(app.context.getFilteredTags().length, 0);
    app.context.clearAllTags();
    assert.equal(app.state.tags.length, 0);
    assert.equal(app.storage.get(STORAGE_KEY), '[]');
});

test('Clear All can explicitly reset corrupt storage, while cancellation and quota failure preserve raw recovery data', () => {
    const raw = '{corrupt backup';
    const app = loadApp({ storage: { [STORAGE_KEY]: raw } });
    app.elements.dashboard = app.makeElement();
    app.context.loadFromStorage();
    app.elements.clearConfirmModal = app.makeElement();
    app.elements.clearConfirmMessage = app.makeElement();
    app.elements.cancelClearAllBtn = app.makeElement();
    app.elements.confirmClearAllBtn = app.makeElement();
    app.context.clearAllTags();
    assert.equal(app.storage.get(STORAGE_KEY), raw, 'opening the confirmation does not delete recovery data');
    app.context.closeClearAllModal();
    assert.equal(app.storage.get(STORAGE_KEY), raw);
    app.context.clearAllTags();
    app.context.confirmClearAll();
    assert.equal(app.storage.get(STORAGE_KEY), '[]');
    assert.equal(app.evaluate('_unreadStorageData'), null);

    const failed = loadApp({ storage: { [STORAGE_KEY]: raw } });
    failed.elements.dashboard = failed.makeElement();
    failed.context.loadFromStorage();
    failed.context.localStorage.setItem = () => { throw new Error('QuotaExceededError'); };
    assert.equal(failed.context.executeClearAllTags(), false);
    assert.equal(failed.storage.get(STORAGE_KEY), raw);
    assert.equal(failed.evaluate('_unreadStorageData'), raw);
});

test('Clear All invalidates a pending save so it cannot resurrect the collection', async () => {
    const app = loadApp();
    app.elements.dashboard = app.makeElement();
    const existing = tag();
    app.state.tags = [existing];
    app.storage.set(STORAGE_KEY, JSON.stringify([existing]));
    const preview = deferred();
    app.context.generateSVGString = () => preview.promise;
    Object.assign(app.state, { editingId: existing.id, currentSize: '1u', leftLayout: '0', rightLayout: '1', texts: ['Edited', ''] });
    const pendingSave = app.context.saveTag(false);
    assert.equal(app.context.executeClearAllTags(), true);
    preview.resolve('<svg></svg>');
    assert.equal(await pendingSave, false);
    assert.equal(app.state.tags.length, 0);
    assert.equal(app.storage.get(STORAGE_KEY), '[]');
});

test('dashboard renders only one bounded page and resets pagination for a filter', () => {
    const app = loadApp();
    app.elements.dashboard = app.makeElement();
    app.state.tags = Array.from({ length: 51 }, (_, index) => tag(`tag-${index}`, {
        name: `Tag ${index}`, preview: '<svg></svg>', previewVersion: 5
    }));
    app.context.renderDashboard();
    const firstPage = app.elements.dashboard.innerHTML;
    assert.equal((firstPage.match(/data-id="/g) || []).length, 24);
    app.context.updateTagPage(3);
    assert.equal((app.elements.dashboard.innerHTML.match(/data-id="/g) || []).length, 3);
    app.context.updateTagSearch('Tag 5');
    assert.match(app.elements.dashboard.innerHTML, /Page 1 of 1/);
    assert.equal((app.elements.dashboard.innerHTML.match(/data-id="/g) || []).length, 2);
});

test('geometry export retries only 429/503, caps Retry-After, and marks exhausted transport failures', async () => {
    let calls = 0;
    const waits = [];
    const app = loadApp({ globals: {
        fetch: async () => {
            calls += 1;
            return new Response('busy', { status: 503, headers: { 'Retry-After': '60' } });
        }
    } });
    await assert.rejects(
        app.context.fetchExportWithRetry('/api/export_step', {}, {
            timeoutMs: 60000,
            sleep: async (delay, signal) => {
                waits.push(delay);
                assert.equal(signal.aborted, false);
            }
        }),
        error => error.name === 'ExportHttpError' && error.status === 503 && error.message === 'busy'
    );
    assert.equal(calls, 4, 'one initial request plus three retries');
    assert.deepEqual(waits, [15000, 15000, 15000], 'Retry-After is capped at 15 seconds');
});

test('aborting export backoff prevents another request', async () => {
    let calls = 0;
    const controller = new AbortController();
    let backoffStarted;
    const app = loadApp({ globals: {
        fetch: async () => {
            calls += 1;
            return new Response('busy', { status: 429, headers: { 'Retry-After': '15' } });
        }
    } });
    const pending = app.context.fetchExportWithRetry('/api/export_3mf', {}, {
        signal: controller.signal,
        sleep: (delay, signal) => new Promise((resolve, reject) => {
            backoffStarted = () => controller.abort();
            signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
        })
    });
    while (!backoffStarted) await new Promise(resolve => setTimeout(resolve, 0));
    backoffStarted();
    await assert.rejects(pending, error => error.name === 'AbortError');
    assert.equal(calls, 1);
});

test('a CAD export sends the printed colors and never retries with other geometry', async () => {
    const bodies = [];
    let status = 200;
    const app = loadApp({ globals: {
        FormData: class { constructor() { this.fields = {}; } append(key, value) { this.fields[key] = value; } },
        fetch: async (url, options) => {
            bodies.push([url, options.body.fields]);
            return status === 200 ? new Response('file') : Response.json({ detail: 'Label 1 could not be built.' }, { status });
        }
    } });
    let traces = 0;
    app.context.generateContourSVGString = async () => { traces += 1; return '<svg></svg>'; };
    await app.context.getTagCadBlob(tag('x', { contentColor: '#ff3366', labelShape: 'cullenect' }), '3mf', 'raised');
    assert.equal(bodies[0][0], '/api/export_3mf');
    assert.equal(bodies[0][1].base_color, '#000000');
    assert.equal(bodies[0][1].content_color, '#FF3366');
    assert.equal(bodies[0][1].style, 'raised');
    assert.equal(bodies[0][1].label_shape, 'cullenect');
    status = 422;
    await assert.rejects(app.context.getTagCadBlob(tag(), 'step'), { message: 'Label 1 could not be built.' });
    assert.equal(bodies.length, 2);
    assert.equal(traces, 2);
});

test('batch export snapshots inputs and reports every failed item', async () => {
    const app = stateApp();
    const pendingBlob = deferred();
    app.context.getTagBlobForFormat = async () => {
        await pendingBlob.promise;
        return new Blob(['ok']);
    };
    const original = tag('snapshot', { name: 'Original name' });
    const running = app.context.runParallelBatchExport([original], 'step', 'flush');
    original.name = 'Mutated while exporting';
    pendingBlob.resolve();
    const results = await running;
    assert.equal(results[0].filename, '1_Original_name.step');

    app.context.getTagBlobForFormat = async current => {
        if (current.id === 'bad') throw new Error('HTTP 503');
        return new Blob(['ok']);
    };
    await assert.rejects(
        app.context.runParallelBatchExport([tag('good'), tag('bad')], '3mf', 'flush'),
        error => error.failures?.length === 1 && error.failures[0].tag.id === 'bad' && error.partialResults.length === 1
    );
});

test('export retry deadline covers response body consumption', async () => {
    const app = loadApp({ globals: {
        fetch: async (_url, options) => ({
            ok: true,
            blob: () => new Promise((resolve, reject) => {
                options.signal.addEventListener('abort', () => reject(Object.assign(new Error('body aborted'), { name: 'AbortError' })), { once: true });
            })
        })
    } });
    await assert.rejects(
        app.context.fetchExportWithRetry('/api/export_step', {}, {
            timeoutMs: 5,
            consume: response => response.blob()
        }),
        error => error.name === 'AbortError'
    );
});

test('replacing a visible tag object with the same ID reschedules its preview', async () => {
    const app = loadApp();
    const first = tag('same-id', { name: 'First' });
    const replacement = tag('same-id', { name: 'Replacement' });
    const pending = new Map();
    let calls = 0;
    app.context.generateSVGString = current => {
        calls += 1;
        const wait = deferred();
        pending.set(current.name, wait);
        return wait.promise;
    };
    app.state.tags = [first];
    app.context.generateMissingPreviews([first]);
    await Promise.resolve();
    assert.equal(calls, 1);
    app.state.tags = [replacement];
    app.context.generateMissingPreviews([replacement]);
    await Promise.resolve();
    assert.equal(calls, 2);
    pending.get('First').resolve('<svg>old</svg>');
    pending.get('Replacement').resolve('<svg>new</svg>');
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(replacement.previewVersion, 6);
    assert.match(decodeURIComponent(replacement.preview), /new/);
});

test('replacing a queued preview job cannot delete its same-ID replacement', async () => {
    const app = loadApp();
    const first = tag('first', { name: 'First' });
    const second = tag('second', { name: 'Second' });
    const queued = tag('queued', { name: 'Queued old' });
    const replacement = tag('queued', { name: 'Queued replacement' });
    const pending = new Map();
    app.context.generateSVGString = current => {
        const wait = deferred();
        pending.set(current.name, wait);
        return wait.promise;
    };
    app.state.tags = [first, second, queued];
    app.context.generateMissingPreviews([first, second, queued]);
    await Promise.resolve();
    assert.equal(pending.size, 2, 'two jobs occupy the preview slots');
    app.state.tags = [first, second, replacement];
    app.context.generateMissingPreviews([first, second, replacement]);
    pending.get('First').resolve('<svg>first</svg>');
    pending.get('Second').resolve('<svg>second</svg>');
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(pending.has('Queued replacement'), true);
    pending.get('Queued replacement').resolve('<svg>replacement</svg>');
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(replacement.previewVersion, 6);
    assert.match(decodeURIComponent(replacement.preview), /replacement/);
});
