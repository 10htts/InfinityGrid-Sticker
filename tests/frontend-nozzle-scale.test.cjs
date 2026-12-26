const assert = require('node:assert/strict');
const test = require('node:test');
const { loadApp } = require('./frontend-harness.cjs');

test('each filament needs room, even when the whole silhouette would print', () => {
    const { hasThinFilaments } = loadApp().context;
    const mask = (left, top, right, bottom) => {
        const ink = new Uint8Array(100 * 100);
        for (let y = top; y < bottom; y++) ink.fill(1, 100 * y + left, 100 * y + right);
        return ink;
    };
    const box = () => mask(15, 15, 85, 85);
    const check = (colors, width = 8) => hasThinFilaments(box(), colors, 100, width);
    assert.equal(check([]), false);
    assert.equal(check([mask(40, 40, 45, 45)]), true, 'an isolated 5-pixel colour inside a broad shape');
    assert.equal(check([mask(40, 40, 45, 45)], 4), false, 'a finer nozzle can draw the same detail');
    assert.equal(check([mask(15, 15, 80, 85)]), true, 'the remaining label-colour strip is too narrow');
    assert.equal(check([mask(15, 15, 50, 85), mask(50, 15, 85, 85)]), false);
    const gap = box();
    const hole = mask(40, 40, 45, 45);
    assert.equal(hasThinFilaments(gap.map((value, i) => value - hole[i]), [], 100, 8), true, 'a small hole can close up');
});

const drawing = { filename: 'my_nozzle.svg', path: 'M10 45H90V55H10Z' };

function setup(globals = {}) {
    const app = loadApp({ globals: { Path2D: class {}, ...globals } });
    app.state.settings = { nozzle: 0.8, nozzleLines: false, colours: 'all' };
    app.state.icons = [drawing];
    // A stroke one tenth of the icon's height. Browser tests cover actual rasterization.
    app.context._nozzleRisk = (icon, side, nozzle) => side / 10 < nozzle;
    return app;
}

test('the chosen nozzle is checked against visible slots, including nested layouts', () => {
    const app = setup();
    const { normalizeTag, getNozzleWarning } = app.context;
    const cell = { icons: [drawing], texts: ['M3'] };
    const warn = fields => getNozzleWarning(normalizeTag({ ...cell, ...fields }));
    assert.equal(warn({}), null, '9.3 mm Studio reference size');
    assert.equal(warn({ leftLayout: '0', iconSize: 40 }), null, 'hidden art');
    assert.equal(warn({ leftLayout: '1t' }).canEnlarge, false, 'above the text, even at full scale');
    assert.equal(warn({ size: 'custom', labelShape: 'plain', customHeight: 7, customWidth: 42 }).section, 0);
    const tag = normalizeTag({ sections: [{ ...cell, iconSize: 45 }] });
    const before = JSON.stringify(tag);
    const risk = getNozzleWarning(tag);
    assert.deepEqual([risk.section, risk.index, risk.nozzle, risk.canEnlarge], [1, 0, 0.8, true]);
    assert.match(risk.message, /compartment 2.*0\.8 mm/);
    app.state.settings.nozzle = 0.2;
    assert.equal(getNozzleWarning(tag), null);
    assert.equal(JSON.stringify(tag), before);
});

test('the check follows the final palette and reuses only unchanged artwork', () => {
    const app = setup();
    const { normalizeTag, getNozzleWarning } = app.context;
    const blue = { ...drawing, colors: [{ color: '#0000ff', path: 'M10 45H11V55H10Z' }] };
    app.state.icons = [blue];
    let runs = 0;
    app.context._nozzleRisk = (icon, side, nozzle, colors) => { runs++; return colors.length > 0; };
    const tag = normalizeTag({ icons: [drawing] });
    assert.ok(getNozzleWarning(tag));
    assert.ok(getNozzleWarning({ ...tag, texts: ['Other'] }));
    assert.equal(runs, 1);
    assert.equal(getNozzleWarning(tag, 'two'), null);
    assert.equal(getNozzleWarning({ ...tag, contentColor: '#0000FF' }), null);
    app.state.icons = [{ ...blue }];
    assert.ok(getNozzleWarning(tag));
    assert.equal(runs, 3, 'new artwork invalidates the result');
});

test('shared artwork rechecks once after loading, without looping when unavailable', async () => {
    let fail = true, requests = 0, refreshed = 0;
    const app = setup({
        fetch: async () => {
            requests++;
            return fail ? new Response('', { status: 404 }) : new Response('<svg/>');
        },
        DOMParser: class {
            parseFromString() {
                return { querySelector: () => ({ getAttribute: () => drawing.path }), querySelectorAll: () => [] };
            }
        }
    });
    const tag = app.context.normalizeTag({ icons: [{ filename: 'community_1234567890abcdef.svg' }], iconSize: 40 });
    const refresh = () => { refreshed++; };
    const check = () => app.context.getNozzleWarning(tag, 'all', refresh);
    assert.equal(check(), null);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual([requests, refreshed], [1, 0]);
    fail = false;
    assert.equal(check(), null);
    assert.equal(check(), null);
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(check()?.canEnlarge);
    assert.deepEqual([requests, refreshed], [2, 1]);
});
