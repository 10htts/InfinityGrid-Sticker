const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadApp } = require('./frontend-harness.cjs');

const DRAFT = 'infinitygrid_draft';
const plain = value => JSON.parse(JSON.stringify(value ?? null));

/** The workbench without a page: everything but the drawing works the same. */
function start({ tags = [], draft } = {}) {
    const storage = { infinitygrid_tags: JSON.stringify(tags) };
    if (draft !== undefined) storage[DRAFT] = typeof draft === 'string' ? draft : JSON.stringify(draft);
    const app = loadApp({ storage });
    const { context, evaluate } = app;
    evaluate('loadSettings(); loadIcons(); loadFromStorage(); initMaker();');
    const maker = evaluate('_maker');
    return {
        context, evaluate, maker, storage: app.storage,
        get saved() { return app.state.tags; },
        get tags() { return plain(app.state.tags); },
        get shown() { return plain(context.getWorkbenchTag()); },
        get draft() { return JSON.parse(app.storage.get(DRAFT) ?? 'null'); },
        type(value, index = 0, section = 0) {
            context._makerTypeText({ dataset: { section, index, key: `text-${section}-${index}` }, value });
        },
        leaveField() { maker.burst = ''; context._makerSave(); },
        layout(left, right) { context._makerChangeCell(context._makerWithLayout(context._makerCell(), left, right)); }
    };
}

const NUT = 'mechanical_nut_hex.svg';
const label = (id, text, more = {}) => ({ id, leftLayout: '0', rightLayout: '1', texts: [text, ''], ...more });
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
/** What another tab saves, with the message the browser then sends to this one. */
const otherTab = (app, tags) => {
    app.storage.set('infinitygrid_tags', JSON.stringify(tags));
    app.context.refreshFromStorage();
};
/** Fail every save until the returned function is called. */
const fillStorage = app => {
    const { setItem } = app.context.localStorage;
    app.context.localStorage.setItem = () => { throw new Error('Storage is full.'); };
    return () => { app.context.localStorage.setItem = setItem; };
};
const press = (key, more = {}) => ({ key, target: {}, preventDefault() {}, stopPropagation() {}, ...more });

test('before the page is ready there is no workbench label', () => {
    assert.equal(loadApp().context.getWorkbenchTag(), null);
});

test('a layout without room keeps the text and icons for later, and saves only what it shows', () => {
    const app = start();
    app.layout('2h', '2');
    app.type('M3');
    app.type('Washer', 1);
    app.context._makerPickIcon(NUT);

    app.layout('0', '1');
    app.context._makerAdd();
    assert.deepEqual([app.tags[0].texts, app.tags[0].icons, app.tags[0].name], [['M3', ''], [null, null], 'M3']);

    app.layout('1', '2');
    assert.deepEqual(app.shown.texts, ['M3', 'Washer']);
    assert.equal(app.shown.icons[0].filename, NUT);
});

test('with room for one text or icon, the one that is filled in is shown', () => {
    const app = start();
    app.layout('2h', '2');
    app.type('Washer', 1);
    app.maker.iconIndex = 1;
    app.context._makerPickIcon(NUT);
    app.layout('1', '1');
    assert.equal(app.shown.texts[0], 'Washer');
    assert.equal(app.shown.icons[0].filename, NUT);
});

test('compartments stay wide enough and come back when the size has room again', () => {
    const app = start();
    const { context, maker } = app;
    const count = () => context.getCells(maker.label).length;
    context._makerSetSize({ size: '2u' });
    context._makerChange(context._makerWithCells(maker.label, 4));
    app.type('Last', 0, 3);
    assert.equal(count(), 4);

    context._makerSetSize({ size: '1u' });
    assert.equal(count(), 3);
    assert.match(maker.message, /fits 3 compartments/);
    context._makerSetSize({ size: '0.5u' });
    assert.equal(count(), 1);
    assert.equal(app.shown.sections, undefined);
    context._makerSetSize({ size: '3u' });
    assert.equal(count(), 4);
    assert.equal(app.shown.sections[2].texts[0], 'Last');
});

test('adding twice without a change makes one label', () => {
    const app = start();
    app.context._makerAdd();
    assert.equal(app.tags.length, 0, 'an empty label is not added');

    app.type('M3');
    app.context._makerAdd();
    app.context._makerAdd();
    app.type('  M3 ');
    app.context._makerAdd();
    assert.equal(app.tags.length, 1);
    assert.equal(app.maker.message, 'Change the text to add another.');

    app.type('M4');
    app.context._makerAdd();
    assert.deepEqual(app.tags.map(tag => tag.name), ['M4', 'M3']);
    assert.notEqual(app.tags[0].id, app.tags[1].id);

    app.context.removeTags(new Set([app.tags[0].id]));
    app.context._makerAdd();
    assert.equal(app.tags.length, 2, 'a deleted label can be added again');
});

test('the draft survives a reload, also the fact that it was added already', () => {
    const app = start();
    app.type('M3');
    app.leaveField();
    app.context._makerAdd();
    const again = start({ tags: app.tags, draft: app.draft });
    assert.equal(again.shown.texts[0], 'M3');
    again.context._makerAdd();
    assert.equal(again.tags.length, 1);
});

test('a new label without an icon is added without a gap for one', () => {
    const app = start();
    app.type('M3');
    app.context._makerAdd();
    assert.equal(app.tags[0].leftLayout, '0');
    assert.equal(app.shown.leftLayout, '1', 'the workbench stays ready for an icon');
    app.context._makerAdd();
    assert.equal(app.tags.length, 1, 'and still knows this label was added');
    app.context.useIcon('mechanical_nut_hex.svg');
    app.context._makerAdd();
    assert.equal(app.tags[0].leftLayout, '1');
});

test('a damaged or hostile draft is ignored', () => {
    const good = label('a', 'Hi');
    for (const draft of [
        '{', 'null', '[]', '"text"', '{"label":null}',
        { label: { ...good, size: '__proto__' } },
        { label: { ...good, leftLayout: 'constructor' } },
        { label: { ...good, texts: [{}, 1] } },
        { label: { ...good, icons: [{ filename: '../../x.svg"><script>' }, null] } },
        { label: { ...good, sections: Array(50).fill(good) } }
    ]) {
        const app = start({ draft });
        assert.deepEqual(app.shown.texts, ['', ''], JSON.stringify(draft));
        app.type('Works');
        app.context._makerAdd();
        assert.equal(app.tags[0].name, 'Works');
    }
    const app = start({ draft: { label: { ...good, backgroundColor: 'url(javascript:1)', extra: '<b>' }, addedId: { a: 1 } } });
    assert.equal(app.shown.texts[0], 'Hi');
    assert.equal(app.shown.backgroundColor, undefined);
    assert.equal(app.maker.label.extra, undefined);
    assert.equal(app.maker.addedId, null);
});

test('text and icon names are escaped on the stage', () => {
    const app = start({ tags: [label('a', '"><img src=x onerror=alert(1)>', { leftLayout: '1', icons: [{ filename: NUT, name: '"><script>' }, null] })] });
    const html = app.context._makerFaceHtml(app.saved[0]);
    assert.doesNotMatch(html, /<img|<script/i);
    assert.match(html, /&lt;img src=x/);
});

test('new labels take over the size, shape and colours used last', () => {
    const look = { size: '2u', labelShape: 'plain', backgroundColor: '#FFFFFF', contentColor: '#000000' };
    const app = start({ tags: [label('a', 'Old', look)] });
    assert.equal(app.shown.texts[0], '');
    for (const [key, value] of Object.entries(look)) assert.equal(app.shown[key], value);

    const hidden = label('b', 'From a shared set', { ...look, contentColor: '#FEFEFE' });
    assert.equal(start({ tags: [hidden, label('a', 'Old', look)] }).shown.contentColor, '#000000', 'never colours that hide the text');
    assert.equal(start({ tags: [hidden] }).shown.size, '1u');
});

test('changes to a saved label save by themselves, typing after a short pause', async () => {
    const app = start({ tags: [label('a', 'One'), label('b', 'Two')] });
    app.context.loadLabel('b');
    assert.equal(app.context.getEditingId(), 'b');
    app.type('Tw');
    app.type('Twelve');
    assert.equal(app.tags[1].name, 'Two');
    await wait(450);
    assert.deepEqual(app.tags.map(tag => tag.name), ['One', 'Twelve']);
    assert.equal(JSON.parse(app.storage.get('infinitygrid_tags'))[1].texts[0], 'Twelve');

    app.context._makerSetSize({ size: '2u' });
    assert.equal(app.tags[1].size, '2u', 'a choice saves at once');
});

test('looking at a label without changing it saves nothing', () => {
    const app = start({ tags: [label('a', 'One', { name: 'My own name' })] });
    const before = app.saved;
    app.context.loadLabel('a');
    app.type('Other');
    app.type('One');
    app.context._makerDone();
    assert.equal(app.saved, before);
    assert.equal(app.context.getEditingId(), null);
});

test('leaving an edited label saves it, brings the new label back and can be undone', () => {
    const app = start({ tags: [label('a', 'One')] });
    const notices = [];
    app.context.showNotice = (message, tone, action) => notices.push({ message, action });
    app.type('Half typed');
    app.context.loadLabel('a');
    app.type('Oops');
    app.context._makerDone();
    assert.equal(app.tags[0].name, 'Oops');
    assert.equal(app.shown.texts[0], 'Half typed');
    assert.equal(notices[0].action.label, 'Undo changes');
    notices[0].action.run();
    assert.deepEqual(app.tags.map(tag => tag.texts[0]), ['One']);
});

test('emptying a saved label keeps its last version and says so', async () => {
    const app = start({ tags: [label('a', 'One')] });
    const notices = [];
    app.context.showNotice = message => notices.push(message);
    app.context.loadLabel('a');
    app.type('');
    await wait(450);
    app.context._makerDone();
    assert.equal(app.tags[0].texts[0], 'One');
    assert.match(notices[0], /cannot be empty, so “One” was kept/);
});

test('a label deleted elsewhere is not brought back by the workbench', async () => {
    const app = start({ tags: [label('a', 'One'), label('b', 'Two')] });
    app.type('Next');
    app.context.loadLabel('a');
    app.type('One more');
    app.context._makerSave(); // as pressing the delete button does
    app.context.removeTags(new Set(['a']));
    await wait(450);
    assert.deepEqual(app.tags.map(tag => tag.id), ['b']);
    assert.equal(app.context.getEditingId(), null);
    assert.equal(app.shown.texts[0], 'Next');
    assert.match(app.maker.message, /was deleted/);
});

test('changes made elsewhere are taken over while typing goes on', () => {
    const app = start({ tags: [label('a', 'One')] });
    app.context.loadLabel('a');
    app.type('One two');
    app.context.saveTags({ ...app.context.cloneTag(app.saved[0]), copies: 5, labelShape: 'pred' });
    assert.deepEqual([app.shown.texts[0], app.shown.copies], ['One two', 5], 'the typing in progress stays');
    app.type('One two three');
    app.context._makerSave();
    const now = () => [app.tags[0].texts[0], app.tags[0].copies, app.tags[0].labelShape];
    assert.deepEqual(now(), ['One two three', 5, 'pred']);
    app.context._makerUndo();
    assert.deepEqual(now(), ['One', 5, 'pred'], 'undo takes back only what was done here');
});

test('undo steps are whole changes, at most 50, and redo follows', () => {
    const app = start();
    const { context, maker } = app;
    for (const text of ['M', 'M3', 'M3 nut']) app.type(text);
    app.leaveField();
    context._makerSetSize({ size: '2u' });
    app.type('M4');
    const now = () => [app.shown.texts[0], app.shown.size];

    context._makerUndo();
    assert.deepEqual(now(), ['M3 nut', '2u']);
    context._makerUndo();
    assert.deepEqual(now(), ['M3 nut', '1u']);
    context._makerUndo();
    context._makerUndo();
    assert.deepEqual(now(), ['', '1u']);
    context._makerRedo();
    assert.deepEqual(now(), ['M3 nut', '1u']);
    app.type('New way');
    context._makerRedo();
    assert.deepEqual(now(), ['New way', '1u'], 'a new change ends redo');

    for (let i = 0; i < 80; i++) { app.type(`Text ${i}`); app.leaveField(); }
    assert.equal(maker.undo.length, 50);
});

test('undo skips a step the browser already undid inside the text field', () => {
    const app = start();
    app.context._makerSetSize({ size: '2u' });
    app.type('M3');
    app.type('');
    app.context._makerUndo();
    assert.equal(app.shown.size, '1u');
});

test('an icon goes to an empty place, and a text layout makes room for it', () => {
    const app = start({ tags: [label('a', 'One')] });
    const { context } = app;
    const icons = () => app.shown.icons.map(icon => icon?.filename ?? null);
    context.loadLabel('a');
    context.useIcon(NUT);
    assert.deepEqual([app.shown.leftLayout, ...icons()], ['1', NUT, null]);
    app.layout('2h', '1');
    context.useIcon('mechanical_washer_flat.svg');
    assert.deepEqual(icons(), [NUT, 'mechanical_washer_flat.svg']);
    context.useIcon('../../etc/passwd');
    assert.deepEqual(icons(), [NUT, 'mechanical_washer_flat.svg']);
});

test('the pattern for other labels is a copy', () => {
    const app = start();
    app.type('M3');
    const copy = app.context.getWorkbenchTag();
    copy.texts[0] = 'changed';
    copy.icons[0] = {};
    assert.equal(app.shown.texts[0], 'M3');
    assert.equal(app.shown.icons[0], null);
});

test('icons that fit the text are offered next to the label, on a phone only while typing', () => {
    const app = start();
    const small = { matches: false };
    Object.assign(app.context, {
        matchMedia: () => small,
        files: fs.readdirSync(path.join(__dirname, '..', 'Icons_SVG')).filter(file => file.endsWith('.svg')),
        view: { maker: { toggleAttribute() {} }, suggestions: { innerHTML: '', children: [] }, says: {} }
    });
    app.evaluate('ICONS_FILES = [...files]; rebuildIconCatalog();');
    app.type('screw');
    const offered = active => {
        app.context.document.activeElement = active;
        app.evaluate('_makerView = view; _makerRenderSuggestions();');
        const { suggestions, says } = app.context.view;
        const count = suggestions.innerHTML.split('data-action="suggestion"').length - 1;
        assert.equal(suggestions.hidden, count === 0);
        return [count, says.hidden];
    };
    const typing = { matches: selector => selector === '.maker-text' };
    assert.deepEqual(offered(null), [5, false]);
    small.matches = true;
    assert.deepEqual(offered(null), [0, false]);
    assert.deepEqual(offered(typing), [4, true]);
    app.maker.message = 'Added. Type the next one.';
    assert.deepEqual(offered(typing), [0, false]);
});

test('only iPhones and iPads get the limit that stops the zoom on a focused field', () => {
    const { context } = loadApp();
    const content = (userAgent, more) => {
        const viewport = { content: 'width=device-width' };
        context.document.querySelector = () => viewport;
        context.navigator = { userAgent, ...more };
        context._makerStopFocusZoom();
        return viewport.content;
    };
    assert.match(content('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)'), /maximum-scale=1$/);
    assert.match(content('Mozilla/5.0 (Macintosh)', { platform: 'MacIntel', maxTouchPoints: 5 }), /maximum-scale=1$/);
    assert.equal(content('Mozilla/5.0 (Macintosh)', { platform: 'MacIntel', maxTouchPoints: 0 }), 'width=device-width');
    assert.equal(content('Mozilla/5.0 (Linux; Android 15)', { platform: 'Linux armv81', maxTouchPoints: 5 }), 'width=device-width');
});

test('the script and the style sheet agree on the screen sizes', () => {
    const css = fs.readFileSync(path.join(__dirname, '..', 'assets', 'css', 'maker.css'), 'utf8');
    const { evaluate } = loadApp();
    for (const name of ['MAKER_SMALL_SCREEN', 'MAKER_FULL_SCREEN']) assert.ok(css.includes(`@media ${evaluate(name)} {`), name);
});

test('text typed into a label that another tab deletes stays as a new label', async () => {
    const app = start({ tags: [label('a', 'One'), label('b', 'Two')] });
    app.type('Next');
    app.context.loadLabel('a');
    app.type('One more');
    otherTab(app, [label('b', 'Two')]);
    assert.equal(app.context.getEditingId(), null);
    assert.equal(app.shown.texts[0], 'One more');
    assert.match(app.maker.message, /was deleted/);
    await wait(450);
    assert.deepEqual(app.tags.map(tag => tag.id), ['b'], 'it is not saved by itself');
    assert.equal(app.draft.label.texts[0], 'One more');
    app.context._makerUndo();
    assert.equal(app.shown.texts[0], 'Next', 'the label that was there is one step back');

    app.context.loadLabel('b');
    otherTab(app, []);
    assert.equal(app.shown.texts[0], 'Next', 'nothing is kept of a label that was only looked at');
});

test('a change that cannot be saved is never given up', () => {
    const app = start({ tags: [label('a', 'One'), label('b', 'Two')] });
    const { context, maker } = app;
    const notices = [];
    context.showNotice = message => notices.push(message);
    context.loadLabel('a');
    const free = fillStorage(app);
    app.type('One more');
    context._makerDone();
    assert.match(notices[0], /could not be saved/);
    assert.deepEqual([context.getEditingId(), app.shown.texts[0], app.tags[0].texts[0]], ['a', 'One more', 'One']);
    context.loadLabel('b');
    assert.deepEqual([context.getEditingId(), app.shown.texts[0]], ['a', 'One more'], 'other labels wait too');
    assert.match(context._makerStatus(), /^Not saved/);

    free();
    context._makerDone();
    assert.deepEqual([context.getEditingId(), app.tags[0].texts[0], maker.saveFailed], [null, 'One more', false]);
    assert.match(notices.at(-1), /Changes to “One more” saved/);
});

test('after a failed save, taking the change back is a way out', () => {
    const app = start({ tags: [label('a', 'One')] });
    app.context.loadLabel('a');
    fillStorage(app);
    app.type('Two');
    app.context._makerSave();
    app.context._makerUndo();
    assert.equal(app.context._makerStatus(), 'Saves as you go.');
    app.context._makerDone();
    assert.equal(app.context.getEditingId(), null);
});

test('pressing something after a failed save does not repeat the message under the pointer', () => {
    const app = start({ tags: [label('a', 'One')] });
    const notices = [];
    app.context.showNotice = message => notices.push(message);
    app.context.loadLabel('a');
    const free = fillStorage(app);
    app.type('Two');
    app.context._makerSaveNow();
    app.context._makerSaveNow();
    assert.equal(notices.length, 1);
    free();
    app.type('Two and three');
    app.context._makerSave();
    app.type('Four');
    app.context._makerSaveNow();
    assert.equal(app.tags[0].texts[0], 'Four', 'it saves at once again');
});

test('“Undo changes” takes back nothing that was changed later', () => {
    const app = start({ tags: [label('a', 'One')] });
    const notices = [];
    app.context.showNotice = (message, tone, action) => notices.push({ message, action });
    const edit = text => {
        app.context.loadLabel('a');
        app.type(text);
        app.context._makerDone();
        return notices.at(-1).action;
    };
    const first = edit('Two');
    const second = edit('Three');
    first.run();
    assert.equal(app.tags[0].texts[0], 'Three');
    assert.match(notices.at(-1).message, /changed since then/);
    second.run();
    assert.equal(app.tags[0].texts[0], 'Two');

    const third = edit('Four');
    otherTab(app, [{ ...app.tags[0], copies: 3 }]);
    third.run();
    assert.deepEqual([app.tags[0].texts[0], app.tags[0].copies], ['Four', 3]);
});

test('the waiting compartments of a new label survive a reload', () => {
    const app = start();
    const { context, maker } = app;
    context._makerSetSize({ size: '2u' });
    context._makerChange(context._makerWithCells(maker.label, 4));
    ['A', 'B', 'C', 'D'].forEach((text, section) => app.type(text, 0, section));
    context._makerSetSize({ size: '0.5u' });
    assert.match(maker.message, /come back in a bigger size/);

    const again = start({ draft: app.draft });
    assert.equal(again.shown.sections, undefined);
    again.context._makerSetSize({ size: '2u' });
    assert.deepEqual(plain(again.context.getCells(again.shown).map(cell => cell.texts[0])), ['A', 'B', 'C', 'D']);

    const hostile = start({ draft: { label: { ...label('a', 'Hi'), cellCount: 1e9, spareCells: Array(50).fill(label('b', 'x')) } } });
    hostile.context._makerSetSize({ size: '3u' });
    assert.ok(hostile.context.getCells(hostile.maker.label).length + hostile.maker.label.spareCells.length <= 4);
});

test('while a saved label is edited, it says that Done removes what is hidden', () => {
    const app = start({ tags: [label('a', 'One', { size: '2u', sections: [label('x', 'Two')] })] });
    const { context, maker } = app;
    context.loadLabel('a');
    assert.equal(context._makerStatus(), 'Saves as you go.');
    context._makerSetSize({ size: '0.5u' });
    assert.match(maker.message, /Done removes the other/);
    assert.doesNotMatch(maker.message, /come back/);
    maker.message = '';
    assert.match(context._makerStatus(), /Done removes/);
    context._makerSetSize({ size: '2u' });
    assert.equal(context._makerStatus(), 'Saves as you go.');

    app.layout('0', '2');
    app.type('Line two', 1);
    app.layout('0', '1');
    assert.match(maker.message, /Done removes/, 'as a message, which a phone shows instead of the suggestions');
    app.type('Another');
    assert.equal(maker.message, '');
    assert.match(context._makerStatus(), /Done removes/);
    context._makerDone();
    assert.doesNotMatch(context._makerStatus(), /Done/, 'not for the new label, which keeps it');
});

test('a field that is left shows its text as it prints', () => {
    const app = start();
    const { context, maker } = app;
    const field = { value: '  A     B ', dataset: { section: 0, index: 0, key: 'text-0-0' } };
    app.type(field.value);
    app.leaveField();
    context._makerTidyText(field);
    assert.deepEqual([field.value, maker.label.texts[0]], ['A B', 'A B']);
    assert.equal(maker.undo.length, 1, 'it is part of the typing');
    const { label: before } = maker;
    context._makerTidyText(field);
    assert.equal(maker.label, before);

    const spaced = label('a', 'C   D', { sections: [label('x', ' E ')], size: '2u' });
    const again = start({ tags: [spaced], draft: { label: spaced } });
    const texts = () => plain(again.context.getCells(again.maker.label).map(cell => cell.texts[0]));
    assert.deepEqual(texts(), ['C D', 'E'], 'a draft');
    again.context.loadLabel('a');
    assert.deepEqual(texts(), ['C D', 'E'], 'a saved label');
    again.context._makerDone();
    assert.equal(again.tags[0].texts[0], 'C   D', 'which is not changed by looking at it');
});

test('keys that belong to an input method do nothing else', () => {
    const app = start({ tags: [label('a', 'One')] });
    const { context } = app;
    context.document.getElementById = () => ({ hidden: false });
    context.showNotice = () => {};
    context.loadLabel('a');
    app.type('に');
    const target = { matches: selector => selector === '.maker-text', value: 'に' };
    for (const composing of [{ isComposing: true }, { isComposing: false, keyCode: 229 }]) {
        context._makerShortcut(press('Escape', { target, ...composing }));
        context._makerShortcut(press('Enter', { target, ctrlKey: true, ...composing }));
        context._makerFaceKey(press('Enter', { target, ...composing }));
        assert.equal(context.getEditingId(), 'a');
    }
    context._makerShortcut(press('Escape', { target }));
    assert.equal(context.getEditingId(), null);
});

test('a size out of range becomes the nearest one that is allowed', () => {
    const app = start();
    const { context, maker } = app;
    const { min, max } = app.evaluate('CONFIG.customWidth');
    context._makerSetSize({ size: 'custom' });
    const steps = maker.undo.length;
    const type = value => context._makerInput({ target: { dataset: { field: 'customWidth' }, matches: () => false, value: String(value), valueAsNumber: value } });
    const leave = value => context._makerLimitSize({ dataset: { field: 'customWidth' }, valueAsNumber: value });
    [2, 25, 250].forEach(type);
    assert.equal(app.shown.customWidth, 25);
    leave(250);
    assert.equal(app.shown.customWidth, max);
    assert.equal(maker.undo.length, steps + 1, 'typing one number is one step');
    leave(1);
    assert.equal(app.shown.customWidth, min);
    leave(NaN);
    assert.equal(app.shown.customWidth, min);
    app.evaluate('_makerView = { openPanel: "" }');
    assert.match(context._makerSizeHtml(maker.label), new RegExp(`${min} to ${max}`));
});

test('leaving a size field limits the size, and redraws the choices once the focus has moved on', async () => {
    const app = start();
    const { context, evaluate } = app;
    context._makerSetSize({ size: 'custom' });
    context._makerRender = () => {};
    let pressed = null;
    let drawn = 0;
    context.pressedChoice = () => pressed;
    context._makerRenderChoices = () => { drawn++; };
    evaluate('_makerView = { replacing: false, choices: { querySelector: () => pressedChoice() } }');
    const leave = () => context._makerEndBurst({ target: { dataset: { field: 'customWidth' }, valueAsNumber: 250, matches: () => false } });
    leave();
    assert.equal(app.shown.customWidth, evaluate('CONFIG.customWidth.max'));
    assert.equal(drawn, 0, 'the next choice would be gone before it gets the focus');
    await wait(5);
    assert.equal(drawn, 1);
    pressed = {};
    leave();
    await wait(5);
    assert.equal(drawn, 1, 'a button that is being pressed stays');
});

test('typed text sits exactly where it is printed', () => {
    const { context, evaluate } = start();
    context.SCALE = evaluate('SVG_TEXT_SCALE');
    const number = (style, name) => Number(style.match(new RegExp(`--${name}:([^;]+)`))[1]);
    const close = (a, b, message) => assert.ok(Math.abs(a - b) < 1e-6, `${message}: ${a} and ${b}`);
    const layouts = [['1', '1'], ['1', '2'], ['1t', '1'], ['2h', '1'], ['0', '1'], ['0', '2'], ['0', '2c']];
    for (const [leftLayout, rightLayout] of layouts) {
        for (const textAlign of ['center', 'left']) {
            const tag = context.normalizeTag({ size: '2u', leftLayout, rightLayout, textAlign, textSize: 70, sections: [{ leftLayout, rightLayout, textAlign }] });
            for (const slot of context.layoutLabel(tag).filter(({ type }) => type === 'text')) {
                const style = context._makerTextStyle(slot, 'M3 nuts', textAlign);
                const [x, y, bw, bh, font, pt, pb, pl, pr] = ['x', 'y', 'bw', 'bh', 'font', 'pt', 'pb', 'pl', 'pr'].map(name => number(style, name));
                const print = context.fitText('M3 nuts', slot, textAlign);
                const name = `${leftLayout}-${rightLayout} ${textAlign}`;
                close(font, print.fontSize * context.SCALE, `${name} size`);
                close(y + pt + (bh - pt - pb) / 2, print.y, `${name} height`);
                close(textAlign === 'left' ? x + pl : x + pl + (bw - pl - pr) / 2, print.x, `${name} place`);
                assert.ok(Math.min(pt, pb, pl, pr) >= 0, name);
            }
        }
    }
});

test('a print warning is not hidden by the offer to draw a screw', () => {
    const app = start();
    const note = {};
    app.context.view = { note };
    app.context._makerSetSize({ size: '0.3u' });
    app.type('M3x8 countersunk screw');
    app.evaluate('_makerView = view; _makerRenderNote();');
    const warning = note.innerHTML.indexOf('tiny');
    const offer = note.innerHTML.indexOf('Draw this');
    assert.ok(warning >= 0 && offer > warning, note.innerHTML);
});

test('flat sizes edit the outside dimensions while saved labels keep their printable faces', () => {
    const old = label('legacy', 'Café', { size: 'custom', labelShape: 'plain', customWidth: 40, customHeight: 12 });
    const app = start({ tags: [old] });
    const { context } = app;
    assert.equal(context.describeLabelSize(app.saved[0]), '41 × 13 mm');
    context._makerSetSize({ size: 'custom', labelShape: 'plain' });
    for (const [field, valueAsNumber] of [['customWidth', 40], ['customHeight', 12]]) {
        const target = { dataset: { field }, valueAsNumber, matches: () => false };
        context._makerInput({ target });
        context._makerLimitSize(target);
    }
    assert.equal(context._makerStatus(), '40 × 12 mm');
    assert.deepEqual(plain(context.getLabelSize(app.shown)), { width: 39, height: 11 });
    assert.deepEqual(plain(context.getFootprint(app.shown)), { width: 40, depth: 12 });
    assert.equal(context.describeFlatSize(app.shown, -0.2), '39.8 × 11.8 mm');
    assert.equal(context.describeLabelSize(app.saved[0]), '41 × 13 mm');
    context._makerLimitSize({ dataset: { field: 'customWidth' }, valueAsNumber: 1 });
    assert.equal(context.getFootprint(app.shown).width, 9);
    context._makerLimitSize({ dataset: { field: 'customHeight' }, valueAsNumber: 100 });
    assert.equal(context.getFootprint(app.shown).depth, 61);
});
