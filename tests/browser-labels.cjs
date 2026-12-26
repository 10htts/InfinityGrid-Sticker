// Optional real-browser checks. See README for the local server and Playwright setup.
const assert = require('node:assert/strict');
const { test, before, after } = require('node:test');
const { readFile } = require('node:fs/promises');
const playwright = require('playwright-core');
const JSZip = require('../assets/vendor/jszip.min.js');

let browser;
before(async () => {
    const engine = process.env.BROWSER || 'chromium';
    browser = await playwright[engine].launch(engine === 'chromium' ? { channel: 'chrome' } : {});
});
after(async () => browser?.close());

async function open(t, options = {}) {
    const page = await browser.newPage(options);
    t.after(() => page.close());
    page.setDefaultTimeout(6000);
    await page.goto('http://127.0.0.1:' + (process.env.PORT || 3000));
    await page.locator('.maker-text').first().waitFor();
    return page;
}

async function modelFrom(page, button) {
    const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
    const zip = await JSZip.loadAsync(await readFile(await download.path()));
    return zip.file('3D/3dmodel.model').async('string');
}

test('custom flat 3MF has the requested outside dimensions, including after reload', async t => {
    const page = await open(t);
    const choose = text => page.getByText(text, { exact: true }).click();
    await choose('Custom');
    await choose('Shape: InfinityGrid');
    await choose('Flat plate');
    for (const [field, value] of [['customWidth', '40'], ['customHeight', '12']]) {
        await page.locator(`[data-field="${field}"]`).fill(value);
        await page.keyboard.press('Tab');
    }
    await page.locator('.maker-text').first().fill('Café 🔩');
    await choose('Add to labels');
    await page.reload();
    await page.getByRole('button', { name: /Edit Café/ }).click();
    assert.equal(await page.locator('[data-field="customWidth"]').inputValue(), '40');
    assert.equal(await page.locator('[data-field="customHeight"]').inputValue(), '12');
    await page.getByRole('button', { name: 'Download this label' }).click();
    await page.getByText(/Finished plate with this fit: 40 × 12 mm/).waitFor();
    const model = await modelFrom(page, page.getByText('Download file', { exact: true }));
    for (const [axis, size] of [['x', 40], ['y', 12]]) {
        const values = [...model.matchAll(new RegExp(' ' + axis + '="([^"]+)"', 'g'))].map(m => Number(m[1]));
        assert.equal(Math.max(...values) - Math.min(...values), size);
    }
});

test('an existing flat label shows its original footprint without rewriting the saved face', async t => {
    const page = await open(t);
    const legacy = {
        id: 'old', name: 'Legacy', labelShape: 'plain', size: 'custom', customWidth: 40, customHeight: 12,
        leftLayout: '0', rightLayout: '1', texts: ['Legacy', '']
    };
    await page.evaluate(tag => localStorage.setItem('infinitygrid_tags', JSON.stringify([tag])), legacy);
    await page.reload();
    await page.getByRole('button', { name: /Edit Legacy/ }).click();
    assert.equal(await page.locator('[data-field="customWidth"]').inputValue(), '41');
    assert.equal(await page.locator('[data-field="customHeight"]').inputValue(), '13');
    await page.getByRole('button', { name: 'Done', exact: true }).click();
    await page.reload();
    assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('infinitygrid_tags'))), [legacy]);
});

test('the bolt prints as one silhouette alongside letters and by itself', async t => {
    const page = await open(t);
    for (const [text, expected] of [['🔩', 1], ['M4 🔩', 3], ['Café 🔩', 5]]) {
        const count = await page.evaluate(async text => {
            const tag = normalizeTag({ size: 'custom', labelShape: 'plain', customWidth: 39, customHeight: 11, texts: [text] });
            const svg = await (await exportTagSVG(tag)).text();
            return new DOMParser().parseFromString(svg, 'image/svg+xml').querySelectorAll('path').length;
        }, text);
        assert.equal(count, expected, text);
    }
});

test('skip link moves keyboard focus into the workbench on this route and from Icons', async t => {
    const page = await open(t);
    for (const hash of ['#labels', '#icons']) {
        await page.goto(page.url().split('#')[0] + hash);
        await page.locator(hash === '#icons' ? '#iconsView' : '#labels').waitFor();
        await page.locator('.skip-link').focus();
        await page.keyboard.press('Enter');
        await page.waitForFunction(() => document.querySelector('#labels').contains(document.activeElement));
        await page.keyboard.press('Tab');
        assert.ok(await page.locator('#maker :focus').count());
    }
});

test('copies example, preview count and physical plate agree', async t => {
    const page = await open(t, { viewport: { width: 768, height: 850 } });
    await page.getByText('Add from a list', { exact: true }).filter({ visible: true }).click();
    await page.getByText('M3x8 | Socket head | x3', { exact: true }).waitFor();
    await page.locator('#bulkText').fill('M3x{6,8,10} | Socket head | x2');
    await page.getByText('3 designs · 6 labels to print').waitFor();
    await page.getByText('Add 3 labels').click();
    await page.getByRole('button', { name: 'Print', exact: true }).click();
    const model = await modelFrom(page, page.getByText('Download plate', { exact: true }));
    assert.equal(model.match(/<item /g).length, 6);
    await page.getByText(/PrusaSlicer.*Tool view/).waitFor();
});

test('touch users can download directly during suggestions and after adding', async t => {
    const page = await open(t, { viewport: { width: 390, height: 850 }, hasTouch: true, colorScheme: 'dark' });
    const input = page.locator('.maker-text').first();
    await input.tap();
    await page.keyboard.insertText('Socket head');
    const download = page.getByRole('button', { name: 'Download this label' });
    await page.locator('[data-suggesting]').waitFor();
    await download.getByText('Download').waitFor();
    await input.fill('M3x8');
    await page.getByText('Socket head screw', { exact: true }).first().tap();
    await download.getByText('Download').waitFor();
    await page.locator('.maker-bar [data-action="add"]').tap();
    await download.getByText('Download').waitFor();
    assert.ok(await page.locator('.maker-bar').evaluate(el => el.scrollWidth <= el.clientWidth));
    await download.tap();
    await page.locator('dialog [data-action="download"]:focus').waitFor();
    const [file] = await Promise.all([page.waitForEvent('download'), page.getByText('Download file').tap()]);
    assert.match(file.suggestedFilename(), /\.3mf$/);
    await page.getByText(/PrusaSlicer.*Tool view/).waitFor();
});
