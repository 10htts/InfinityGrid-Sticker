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

test('typing the next screw redraws the preview without interrupting typing and backs up both sizes', async t => {
    const page = await open(t, { reducedMotion: 'reduce' });
    const input = page.locator('#maker .maker-text').first();
    const add = page.locator('#maker [data-action="add"]');
    await input.fill('M3x8');
    await page.getByRole('button', { name: /Draw this M3 × 8 socket head screw/ }).click();
    await add.click();
    const drawing = page.locator('#maker .label-face > img').first();
    await drawing.waitFor();
    const before = await drawing.getAttribute('src');
    await input.focus();
    await input.selectText();
    const original = await input.elementHandle();
    await page.keyboard.type('M4x20');
    assert.ok(await original.evaluate(el => document.activeElement === el && el.selectionStart === 5));
    await page.getByRole('button', { name: /Icon: M4 × 20 socket head screw/ }).waitFor();
    await page.waitForFunction(src => document.querySelector('#maker .label-face > img').src !== src, before);
    await add.click();
    await page.getByRole('button', { name: 'More', exact: true }).click();
    const [backup] = await Promise.all([page.waitForEvent('download'), page.getByText('Back up', { exact: true }).click()]);
    const { tags } = JSON.parse(await readFile(await backup.path(), 'utf8'));
    assert.deepEqual(tags.map(tag => tag.icons[0].filename), ['gen_screw_socket_400_2000.svg', 'gen_screw_socket_300_800.svg']);
});

test('dismissed print settings cannot resize a later plate, even across reload', async t => {
    const page = await open(t, { viewport: { width: 390, height: 844 }, hasTouch: true });
    await page.locator('.maker-text').first().fill('M3x8');
    const dialog = page.locator('dialog[open]');
    const tap = text => dialog.getByText(text, { exact: true }).tap();
    for (const dismiss of [() => tap('Cancel'), () => page.keyboard.press('Escape'), () => dialog.locator('[data-dialog-close]').tap()]) {
        await page.getByRole('button', { name: 'Download this label' }).tap();
        await dialog.getByText('Standard', { exact: true }).and(page.locator('[aria-pressed=true]')).waitFor();
        await tap('+0.2');
        await dialog.locator('[data-value="raised"]').tap();
        assert.match(await dialog.locator('.print-size').innerText(), /\+0\.2 mm · 38 × 11\.7 mm/);
        await dismiss();
        await dialog.waitFor({ state: 'hidden' });
    }
    await page.reload();
    await page.getByText('Add from a list', { exact: true }).filter({ visible: true }).tap();
    await page.locator('#bulkText').fill('M3x{6,8,10} | Socket head | x2');
    await tap('Add 3 labels');
    await page.getByRole('button', { name: 'Print', exact: true }).tap();
    assert.equal(await dialog.locator('.print-size').innerText(), '37.8 × 11.5 mm');
    assert.equal(await dialog.locator('[data-value="flush"]').getAttribute('aria-pressed'), 'true');
    const model = await modelFrom(page, dialog.getByText('Download plate'));
    const bases = [...model.matchAll(/<object [^>]*name="Base"[^>]*>(.*?)<\/object>/gs)];
    assert.equal(bases.length, 6);
    for (const [, mesh] of bases) {
        for (const [axis, expected] of [['x', 37.8], ['y', 11.5]]) {
            const points = Array.from(mesh.matchAll(new RegExp(' ' + axis + '="([^"]+)"', 'g')), m => Number(m[1]));
            assert.equal(Math.max(...points) - Math.min(...points), expected);
        }
    }
    await tap('+0.2');
    await modelFrom(page, dialog.getByText('Download plate'));
    await page.reload();
    await page.getByRole('button', { name: 'Print', exact: true }).tap();
    assert.match(await dialog.locator('.print-size').innerText(), /\+0\.2 mm/);
});

test('print preview and 3MF use the chosen palette without changing stored labels', async t => {
    const page = await open(t);
    await page.evaluate(() => {
        const filename = 'my_orange.svg';
        saveMyIcon({ filename, name: 'Orange', path: 'M10 10H90V90H10Z',
            colors: [{ color: '#F77F00', path: 'M10 10H90V90H10Z' }] });
        commitTags([normalizeTag({ texts: ['Ring'], icons: [{ filename }] }),
            normalizeTag({ texts: ['Coil'], backgroundColor: '#F7C600', contentColor: '#000000' })]);
    });
    const saved = () => page.evaluate(() => localStorage.getItem('infinitygrid_tags'));
    const original = await saved();
    await page.getByRole('button', { name: 'Print', exact: true }).click();
    const dialog = page.locator('dialog[open]');
    const orangePixels = () => dialog.locator('.print-preview img').first().evaluate(async img => {
        await img.decode();
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0);
        const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        return pixels.some((red, i) => i % 4 === 0 && red > 220 && pixels[i + 1] > 100 && pixels[i + 2] < 30);
    });
    const checkPreview = async (count, orange) => {
        await dialog.locator('.print-preview img[src]').first().waitFor();
        assert.equal(await orangePixels(), orange);
        assert.equal(await dialog.locator('.print-palette span').count(), count);
    };
    await checkPreview(4, true);
    await dialog.getByText('Match icons to text').click();
    await checkPreview(3, false);
    const file = await modelFrom(page, dialog.getByText('Download plate'));
    assert.doesNotMatch(file, /F77F00/i);
    assert.match(file, /F7C600/i);
    await dialog.locator('[data-action="palette"]').check();
    await checkPreview(2, false);
    assert.doesNotMatch(await modelFrom(page, dialog.getByText('Download plate')), /F77F00|F7C600/i);
    await dialog.locator('[data-action="palette"]').uncheck();
    await dialog.getByText('All colours').click();
    await checkPreview(4, true);
    assert.equal(await saved(), original);
});

test('icon-only plate swatches match the 3MF materials with no unused text filament', async t => {
    const page = await open(t);
    await page.evaluate(() => {
        const filename = 'my_bicolor.svg';
        saveMyIcon({ filename, name: 'Split', path: 'M10 10H90V90H10Z', colors: [
            { color: '#F77F00', path: 'M10 10H50V90H10Z' },
            { color: '#2666FF', path: 'M50 10H90V90H50Z' }
        ] });
        commitTags([normalizeTag({ rightLayout: '0', icons: [{ filename }] })]);
    });
    await page.getByRole('button', { name: 'Print', exact: true }).click();
    const dialog = page.locator('dialog[open]');
    const swatches = await dialog.locator('.print-palette span').evaluateAll(spans => spans.map(s => s.title));
    assert.deepEqual(swatches, ['#000000', '#F77F00', '#2666FF']);
    const file = await modelFrom(page, dialog.getByText('Download plate'));
    assert.deepEqual(Array.from(file.matchAll(/displaycolor="(#[a-f0-9]{6})"/ig), m => m[1].toUpperCase()), swatches);
});

test('the nozzle check uses the final icon size and enlargement for one print keeps the saved size', async t => {
    const page = await open(t);
    await page.evaluate(() => {
        const filename = 'my_nozzle.svg';
        saveMyIcon({ filename, name: 'Probe', path: 'M10 45H90V55H10Z' });
        updateSettings({ nozzle: 0.8 });
        commitTags([normalizeTag({ name: 'Probe', rightLayout: '0', icons: [{ filename }], iconSize: 45 })]);
    });
    await page.reload();
    const saved = () => page.evaluate(() => localStorage.getItem('infinitygrid_tags'));
    const original = await saved();
    await page.getByRole('button', { name: /Edit Probe/ }).click();
    await page.locator('.maker-warning').filter({ hasText: '0.8 mm nozzle' }).waitFor();
    await page.getByRole('button', { name: 'Download this label' }).click();
    const dialog = page.locator('dialog[open]');
    const enlarge = dialog.getByText('Enlarge icon for this print');
    await enlarge.click();
    assert.equal(await dialog.locator('.print-nozzle').count(), 0);
    await dialog.getByText('Undo enlargement').click();
    await dialog.locator('.print-nozzle').filter({ hasText: '0.8 mm nozzle' }).waitFor();
    await enlarge.click();
    const model = await modelFrom(page, dialog.getByText('Download file', { exact: true }));
    const mesh = model.match(/<object [^>]*name="Content"[^>]*>(.*?)<\/object>/s)[1];
    const ys = [...mesh.matchAll(/ y="([^"]+)"/g)].map(m => Number(m[1]));
    assert.ok(Math.max(...ys) - Math.min(...ys) >= 0.8);
    assert.equal(await saved(), original);
});

test('a failed search names the drawing, clears old AI results and reveals the saved tile', async t => {
    const page = await open(t);
    const requests = [];
    // No paid service or key. Exercise the actual suggestion form against two fixed replies.
    await page.route('**/api/community', route => route.fulfill({ json: { mode: 'review', icons: [], sets: [], words: true } }));
    await page.route('**/api/words', route => {
        requests.push(route.request().postDataJSON().name);
        return route.fulfill({ json: { words: requests.length === 1 ? ['probe', 'meter'] : ['ceramic', 'breaker'] } });
    });
    await page.reload();
    await page.waitForFunction(() => getCommunity()?.words);
    await page.locator('[data-nav="icons"]').click();
    const icons = page.locator('#iconsView');
    const search = icons.getByRole('searchbox');
    for (const [query, shape] of [['Field meter', 'Box'], ['Flyback dial', 'Washer']]) {
        await search.fill(query);
        await icons.getByText('Draw it').click();
        await page.locator('.studio-dialog').getByText(shape, { exact: true }).first().click();
        await page.locator('.studio-dialog [data-action="save"]').click();
        const name = page.locator('#studioName');
        assert.equal(await name.inputValue(), query);
        if (!requests.length) {
            const ask = page.getByText('Suggest words', { exact: true });
            await ask.click();
            await page.getByRole('button', { name: 'Add probe', exact: true }).click();
            await name.fill('Ceramic fuse');
            await page.locator('.community-suggested').waitFor({ state: 'hidden' });
            await ask.click();
            await page.getByText('Add all', { exact: true }).waitFor();
            await name.fill(query);
            await page.keyboard.press('Tab');
            assert.equal(await page.locator('.community-suggested button').count(), 0);
            assert.deepEqual(requests, [query, 'Ceramic fuse']);
        }
        await page.locator('.studio-save [data-action="save"]').click();
        await icons.locator('[data-icon]:focus').getByText(query, { exact: true }).waitFor();
        assert.equal(await search.inputValue(), '');
        assert.equal(await icons.getByText(/No icon matches/).count(), 0);
        const result = await page.evaluate(name => state.icons.find(icon => icon.name === name), query);
        assert.equal(await page.evaluate(() => document.activeElement.dataset.icon), result.filename);
        assert.deepEqual(result.tags || [], query === 'Field meter' ? ['probe'] : []);
    }
    await page.locator('#appNotice').getByText('Use on a label').click();
    await page.locator('#labels').waitFor();
    assert.equal(await page.evaluate(() => getWorkbenchTag().icons[0].name), 'Flyback dial');
});

test('spreadsheet headings are reversible and repeat designs can become copies with Undo', async t => {
    const page = await open(t, { viewport: { width: 768, height: 844 } });
    const rows = 'Part\tDescription\tQty\nM3x6\tSocket head\t2\nM3x8\tSocket head\t3';
    const paste = async value => {
        await page.getByText('Add from a list', { exact: true }).filter({ visible: true }).click();
        await page.locator('#bulkText').fill(value);
    };
    const dialog = page.locator('.tray-bulk');
    await paste('Part\tQty\nM3x8\t3\nM3x10\t4');
    await dialog.getByText('2 designs · 7 labels to print').waitFor();
    await dialog.locator('#bulkHeader').uncheck();
    await dialog.locator('[data-part="status"]').getByText('3 labels', { exact: true }).waitFor();
    await dialog.locator('#bulkText').fill(rows);
    await dialog.getByText('2 designs · 5 labels to print').waitFor();
    await dialog.locator('#bulkHeader').uncheck();
    await dialog.getByText('3 designs · 6 labels to print').waitFor();
    await dialog.locator('#bulkHeader').check();
    await dialog.getByText('Add 2 labels').click();
    const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem('infinitygrid_tags')));
    const initial = await stored();
    assert.deepEqual(initial.map(item => item.copies), [2, 3]);
    await paste(rows);
    await dialog.getByText('Add 2 separate labels').waitFor();
    await dialog.getByText(/10 labels in total/).waitFor();
    await dialog.locator('#bulkMerge').check();
    await dialog.getByText('Increase copies', { exact: true }).click();
    assert.deepEqual((await stored()).map(item => item.copies), [4, 6]);
    await page.locator('#appNotice').getByText('Undo').click();
    assert.deepEqual(await stored(), initial);
    await paste('Bin {1..110}');
    await dialog.getByText('Add 110 labels').click();
    const [backup] = await Promise.all([page.waitForEvent('download'), page.locator('#appNotice').getByText('Back up').click()]);
    assert.equal(JSON.parse(await readFile(await backup.path(), 'utf8')).tags.length, 112);
});

test('small screens keep the editing status readable and the tray is a named region', async t => {
    const page = await open(t, { viewport: { width: 320, height: 568 }, hasTouch: true });
    await page.locator('.maker-text').first().fill('Bins');
    await page.locator('#maker [data-action="add"]').tap();
    const tray = page.getByRole('region', { name: 'Your labels', exact: true });
    await tray.getByRole('button', { name: /^Edit Bins/ }).tap();
    for (const width of [320, 390, 768, 1280]) {
        await page.setViewportSize({ width, height: 800 });
        const status = page.getByText('Saves as you go.', { exact: true });
        await status.waitFor();
        assert.ok((await status.boundingBox()).height < 44);
        assert.ok(await page.locator('.maker-bar').evaluate(el => el.scrollWidth <= el.clientWidth));
        assert.equal(await page.locator('#labels aside').count(), 0);
    }
});

test('a late shared icon is checked before downloading and the wait can be cancelled', async t => {
    const page = await open(t);
    let release;
    const waiting = new Promise(resolve => { release = resolve; });
    await page.route('**/community_1234567890abcdef.svg*', async route => {
        await waiting;
        const path = 'M10 45H90V55H10Z';
        await route.fulfill({ contentType: 'image/svg+xml', body: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
            <path d="${path}"/><path data-color="#F77F00" fill="#F77F00" d="${path}"/></svg>` });
    });
    let downloads = 0;
    page.on('download', () => downloads++);
    await page.evaluate(() => {
        updateSettings({ nozzle: 0.8 });
        openLabelDownload(normalizeTag({ texts: ['Probe'], icons: [{ filename: 'community_1234567890abcdef.svg' }], iconSize: 45 }));
    });
    const dialog = page.locator('dialog[open]');
    const download = dialog.getByText('Download file', { exact: true });
    await download.click();
    await dialog.getByText('Checking shared icons…').waitFor();
    await dialog.getByText('Cancel', { exact: true }).click();
    await dialog.getByText('Cancelled.').waitFor();
    await download.click();
    await dialog.getByText('Checking shared icons…').waitFor();
    release();
    await dialog.locator('.print-nozzle').filter({ hasText: '0.8 mm nozzle' }).waitFor();
    await download.waitFor();
    assert.equal(await dialog.locator('.print-palette span[title="#F77F00"]').count(), 1);
    assert.equal(downloads, 0);
    await dialog.getByText('Enlarge icon for this print').click();
    assert.equal(await dialog.locator('.print-nozzle').count(), 0);
    await modelFrom(page, download);
    assert.equal(downloads, 1);
});
