// ============================================
// PRINT
// ============================================
// The dialog that shows what will come out of the printer and downloads it.
// The files themselves are made in exports.js.

const PRINT_BED_KEY = 'infinitygrid_custom_bed';
const PRINT_DONE_KEY = 'infinitygrid_printed';
const PRINT_TIP_KEY = 'infinitygrid_fit_tip';
const PRINT_TIP_ABOVE = 10;
const PRINT_PICTURE_LIMIT = 48;

const _printPicture = paths => `<svg viewBox="0 0 40 32" aria-hidden="true">${paths}</svg>`;
const PRINT_CHOICES = {
    plate: { name: 'Print plate', line: 'Many labels on your printer bed, in colour', picture: _printPicture('<rect x="5" y="2" width="30" height="28" rx="3"/><path d="M10 9h9M23 9h7M10 16h9M23 16h7M10 23h9"/>') },
    '3mf': { name: 'Separate 3MF files', line: 'One print file for each label', picture: _printPicture('<path d="M13 8V3h14l7 7v15h-7M6 8h14l7 7v15H6z"/>') },
    png: { name: 'Label printer pictures', line: 'PNG for a tape or sticker printer', picture: _printPicture('<circle cx="13" cy="16" r="10"/><circle cx="13" cy="16" r="3"/><path d="M13 26h23V15H23"/>') },
    cad: { name: 'CAD and cutting files', line: 'STEP to change, SVG to engrave or cut', picture: _printPicture('<path d="M20 3l13 7v12l-13 7-13-7V10zM7 10l13 7 13-7M20 17v12"/>') }
};
const PRINT_SINGLE_CHOICE = { name: '3D print file', line: '3MF, in colour' };
const PRINT_SURFACES = {
    flush: { name: 'Flush', line: 'Smooth top', picture: '<rect class="print-plate-ink" x="2" y="7" width="44" height="7"/><path class="print-letter-ink" d="M9 7h7v3H9zM21 7h6v3h-6zM32 7h7v3h-7z"/>' },
    raised: { name: 'Raised', line: 'Letters stand up', picture: '<rect class="print-plate-ink" x="2" y="7" width="44" height="7"/><path class="print-letter-ink" d="M9 3h7v4H9zM21 3h6v4h-6zM32 3h7v4h-7z"/>' }
};

const PRINT_CAD_FILES = {
    step: { name: 'STEP for CAD', line: 'A solid model to open and change in a CAD program, such as Fusion or FreeCAD.' },
    svg: { name: 'SVG for cutting', line: 'A flat drawing of the text and icons, for laser engravers and cutting machines.' }
};

/** What to do with the downloaded files. */
function describeNextStep(output, fileCount) {
    const unzip = fileCount > 1 ? 'Unzip the download first. ' : '';
    if (output === 'png') return `${unzip}Print from your label printer's app at actual size (100%).`;
    if (output === 'svg') return `${unzip}Open it in your laser or cutter software. It is drawn at real size.`;
    if (output === 'step') return `${unzip}Open it in your CAD program. The plate and the letters are separate bodies.`;
    return `${unzip}Print with the letters facing up. In PrusaSlicer, choose Yes to keep parts together. Assign different filaments to Base and Content, then check the top layer in Tool view.`;
}

function describeExportError(error) {
    // Only plain errors were written for people to read.
    const reason = error.name === 'Error' && error.message;
    if (error.tag) return `“${error.tag.name}” could not be built. ${reason || 'Try a simpler design, or leave it out.'}`;
    return reason || 'The file could not be built. Try again, or choose fewer labels.';
}

/** The colours used by the plates and their visible artwork. */
function printPalette(tags, colours) {
    return [...new Set(tags.flatMap(tag =>
        [getPrintColors(tag).base, ...getLabelInkColors(tag, colours).map(color => color.toUpperCase())]))];
}

function countFilaments(tags, colours) {
    return printPalette(tags, colours).length;
}

function isSolidOutput(output) {
    return ['plate', '3mf', 'step'].includes(output);
}

/** Keep the actual footprint beside the download action even when Fit is off screen. */
function describePrintSize(ready, { output, fit }) {
    if (!ready.length || !isSolidOutput(output)) return '';
    const sizes = new Set(ready.map(tag => describeFlatSize(tag, fit)));
    const size = sizes.size === 1 ? sizes.values().next().value : `${sizes.size} sizes`;
    return fit ? `Fit ${describeFit(fit)} mm · ${size}` : size;
}

/** Only settings used by the downloaded file become defaults. */
function rememberPrintChoices(draft) {
    const { output, style, fit, colours, bed, tape } = draft;
    const settings = { output };
    if (isSolidOutput(output)) Object.assign(settings, { style, fit, colours });
    if (output === 'plate') {
        settings.bed = bed;
        if (!Object.hasOwn(PRINT_BEDS, bed)) writePrintMemory(PRINT_BED_KEY, bed);
    }
    if (output === 'png') settings.tape = tape;
    updateSettings(settings);
}

function describeTape(tape) {
    if (tape.lengthMm) return 'For 203 dpi printers such as Niimbot or Phomemo. The label sits in the middle of the sticker.';
    if (!tape.dots) return 'For any printer that prints pictures at 300 dpi.';
    return `This tape prints about ${Math.round(tape.dots / tape.dpi * 25.4)} mm high, so the label comes out a little smaller than in the bin.`;
}

/** Which labels can be exported with these choices, and which cannot and why. */
function sortPrintable(tags, { output, bed, fit }) {
    const empty = tags.filter(tag => !hasContent(tag));
    const filled = tags.filter(hasContent);
    const tooBig = output === 'plate' ? filled.filter(tag => !fitsBed(tag, bed, fit)) : [];
    return { ready: filled.filter(tag => !tooBig.includes(tag)), empty, tooBig };
}

/** The label of the one button that downloads. */
function describeDownload(output, count, leftOut) {
    const word = output === 'plate' ? 'plate' : 'file';
    const what = count === 1 ? word : `${count} ${word}s`;
    return `Download ${what}${leftOut ? ` without ${leftOut === 1 ? 'that label' : 'those labels'}` : ''}`;
}

function describeWarnings(warnings) {
    const all = warnings.flatMap(entry => entry.sentences);
    const kind = ['text', 'icon'].find(word => all.every(sentence => sentence.includes(word)));
    const count = warnings.length;
    const what = { text: 'text', icon: 'icons' }[kind] || 'details';
    return `${plural(count, 'label')} ${count === 1 ? 'has' : 'have'} very small ${what}`;
}

function mostCommonShape(tags) {
    const counts = new Map();
    tags.forEach(tag => counts.set(tag.labelShape, (counts.get(tag.labelShape) || 0) + 1));
    return [...counts].sort((a, b) => b[1] - a[1])[0][0];
}

function readPrintMemory(key) {
    try { return localStorage.getItem(key); } catch (error) { return null; }
}

function writePrintMemory(key, value) {
    try { localStorage.setItem(key, value); } catch (error) { /* only a convenience */ }
}

async function downloadExportFiles(files, output, signal) {
    stopIfAborted(signal);
    if (files.length === 1) return triggerBlobDownload(files[0].blob, files[0].filename);
    const zip = new JSZip();
    files.forEach(file => zip.file(file.filename, file.blob));
    // STEP and SVG are plain text; the others are compressed already.
    const compression = output === 'step' || output === 'svg' ? 'DEFLATE' : 'STORE';
    const blob = await zip.generateAsync({ type: 'blob', compression });
    stopIfAborted(signal);
    triggerBlobDownload(blob, `infinitygrid_${output === 'plate' ? 'plates' : 'labels'}.zip`);
}

function openPrintScreen(tags, { single = false } = {}) {
    const draft = getPrintSettings();
    const originalTags = tags;
    let onePalette = false;
    let batch;
    const pendingIcons = new Set();
    let shownRisks;
    let plateIndex = 0;
    let job = null;
    let failedTag = null;
    let controller = null; // set while something is being built
    let previewRun = 0;
    let closed = false;

    const total = tags.reduce((sum, tag) => sum + (tag.copies || 1), 0);
    const showTip = !single && total > PRINT_TIP_ABOVE && !readPrintMemory(PRINT_DONE_KEY) && !readPrintMemory(PRINT_TIP_KEY);

    const dialog = openDialog({
        title: single ? 'Download label' : `Print ${plural(total, 'label')}`,
        className: single ? 'print-dialog print-single' : 'print-dialog dialog-wide',
        body: `<div class="print-layout">
                <section class="print-preview" aria-label="What you will get"></section>
                <div class="print-checks"></div>
                <fieldset class="print-options"></fieldset>
            </div>`,
        footer: `
            <span class="print-size hint" role="status"></span>
            <div class="print-status" role="status"></div>
            <button type="button" class="btn" data-action="cancel">Cancel</button>
            <button type="button" class="btn btn-primary btn-lg" data-action="download"></button>`
    });
    const find = selector => dialog.element.querySelector(selector);
    const preview = find('.print-preview');
    const checks = find('.print-checks');
    const options = find('.print-options');
    const status = find('.print-status');
    const size = find('.print-size');
    const primary = find('[data-action="download"]');
    const cancel = find('[data-action="cancel"]');

    function choices() {
        const output = single && draft.output === 'plate' ? '3mf' : draft.output;
        const colours = !isSolidOutput(output) ? 'all' : onePalette ? 'two' : draft.colours;
        return { ...draft, output, colours, bed: parseBed(draft.bed), bedKey: draft.bed };
    }

    // A batch override affects this preview and export only. Never recolour the collection.
    function prepareBatch(current) {
        const result = sortPrintable(isSolidOutput(current.output) ? tags : originalTags, current);
        const originals = result.ready;
        if (onePalette && isSolidOutput(current.output) && result.ready.length) {
            const { base, content } = getPrintColors(originals[0]);
            result.ready = originals.map(tag => ({ ...tag, backgroundColor: base, contentColor: content }));
        }
        return { ...result, originals };
    }

    // ---------- Choices ----------
    function choiceHtml(current) {
        const active = ['step', 'svg'].includes(current.output) ? 'cad' : current.output;
        const ids = single ? ['3mf', 'png', 'cad'] : Object.keys(PRINT_CHOICES);
        return `<div class="print-choices" role="group" aria-label="What do you need?">
            <p class="field-label">What do you need?</p>
            ${ids.map(id => {
            const choice = { ...PRINT_CHOICES[id], ...(single && id === '3mf' ? PRINT_SINGLE_CHOICE : {}) };
            return `<button type="button" class="print-choice" data-action="output" data-value="${id}" aria-pressed="${id === active}">
                    ${choice.picture}<span><strong>${choice.name}</strong><span class="meta">${choice.line}</span></span></button>`;
        }).join('')}
        </div>`;
    }

    function segmented(label, action, entries, selected) {
        return `<div class="segmented" role="group" aria-label="${label}">${entries.map(([value, content]) =>
            `<button type="button" data-action="${action}" data-value="${value}" aria-pressed="${String(value) === String(selected)}">${content}</button>`).join('')}</div>`;
    }

    function bedHtml({ bedKey, bed }) {
        const custom = !Object.hasOwn(PRINT_BEDS, bedKey);
        const names = Object.fromEntries(Object.entries(PRINT_BEDS).map(([key, value]) => [key, value.label]));
        const size = (side, text) => `<label class="field"><span class="field-label">${text}</span>
            <input type="number" inputmode="numeric" data-bed="${side}" min="${CUSTOM_BED.min}" max="${CUSTOM_BED.max}" value="${bed[side]}"></label>`;
        return `<div class="field"><label class="field-label" for="printBed">Printer bed</label>
                <select id="printBed" data-action="bed">${renderOptions({ ...names, custom: 'Other size…' }, custom ? 'custom' : bedKey)}</select>
            </div>
            ${custom ? `<div class="print-bed-size">${size('width', 'Width in mm')}${size('depth', 'Depth in mm')}</div>` : ''}`;
    }

    function surfaceHtml({ style }) {
        return `<div class="field"><span class="field-label">Surface</span>
            ${segmented('Surface', 'style', Object.entries(PRINT_SURFACES).map(([key, surface]) => [key,
            `<svg class="print-surface" viewBox="0 0 48 16" aria-hidden="true">${surface.picture}</svg><span>${surface.name}<span class="meta">${surface.line}</span></span>`]), style)}
        </div>`;
    }

    /** Nothing at all for the usual two colours. */
    function coloursHtml(current) {
        const { output, colours } = current;
        const { originals, ready } = batch;
        if (!ready.length) return '';
        const mixed = countFilaments(originals, 'two') > 2;
        const colouredIcons = originals.some(tag => getLabelIconColors(tag).length);
        if (!mixed && !colouredIcons && !onePalette) return '';
        const palette = printPalette(ready, colours);
        const count = palette.length;
        return `<div class="field"><span class="field-label">Colours</span>
            ${!onePalette && colouredIcons ? segmented('Colours', 'colours', [['all', 'All colours'], ['two', 'Match icons to text']], colours) : ''}
            ${mixed || onePalette ? `<label class="check"><input type="checkbox" data-action="palette" ${onePalette ? 'checked' : ''}> Use the first label’s two colours for all</label>` : ''}
            <p class="hint print-palette">${palette.map(color => `<span style="background:${color}" title="${color}"></span>`).join('')}
                ${plural(count, output === 'step' ? 'colour' : 'filament')} in total</p>
        </div>`;
    }

    function cadHtml({ output }) {
        return `<div class="field">
            ${segmented('File type', 'format', Object.entries(PRINT_CAD_FILES).map(([key, file]) => [key, file.name]), output)}
            <p class="hint">${PRINT_CAD_FILES[output].line}</p>
        </div>`;
    }

    function fitHtml({ fit }) {
        const steps = FIT_STEPS.map(step => [step, step ? describeFit(step) : 'Standard']);
        return `<div class="field">
            ${showTip ? '<p class="print-tip">First time printing these? Try the fit test before a big batch.</p>' : ''}
            <span class="field-label">Fit in mm, looser to tighter</span>
            ${segmented('Fit', 'fit', steps, fit)}
            <p class="hint">If labels are hard to push in, print looser.</p>
            <button type="button" class="btn btn-sm print-fit-test" data-action="fit-test">Print a fit test</button>
            <p class="hint">Five labels, one per fit. Try them in your bin, then choose the one that fits best.</p>
        </div>`;
    }

    function tapeHtml({ tape }) {
        return `<div class="field"><span class="field-label">Label printer</span>
            <div class="print-tapes" role="group" aria-label="Label printer">${Object.entries(LABEL_TAPES).map(([key, value]) =>
            `<button type="button" class="chip" data-action="tape" data-value="${key}" aria-pressed="${key === tape}">${value.label}</button>`).join('')}</div>
            <p class="hint">${describeTape(LABEL_TAPES[tape])}</p>
        </div>`;
    }

    function renderChoices() {
        const current = choices();
        const { output } = current;
        const solid = isSolidOutput(output);
        const focused = options.contains(document.activeElement) ? { ...document.activeElement.dataset } : null;
        options.innerHTML = `
            ${choiceHtml(current)}
            ${output === 'step' || output === 'svg' ? cadHtml(current) : ''}
            ${output === 'plate' ? bedHtml(current) : ''}
            ${solid ? surfaceHtml(current) + '<div data-palette></div>' + fitHtml(current) : ''}
            ${output === 'png' ? tapeHtml(current) : ''}`;
        if (solid) renderPalette(current);
        if (focused?.action) {
            const value = focused.value === undefined ? '' : `[data-value="${focused.value}"]`;
            options.querySelector(`[data-action="${focused.action}"]${value}`)?.focus();
        }
    }

    // ---------- Preview ----------
    function plateHtml(current, ready) {
        const { bed, fit } = current;
        const plates = packPlates(ready, bed, { fit });
        plateIndex = Math.max(0, Math.min(plateIndex, plates.length - 1));
        const share = (value, of) => `${(value / of * 100).toFixed(3)}%`;
        const plate = plates[plateIndex];
        const arrow = (step, name, label) => `<button type="button" class="icon-btn" data-action="plate" data-value="${step}" aria-label="${label}"
            ${plates[plateIndex + step] ? '' : 'disabled'}>${uiIcon(name)}</button>`;
        return `<div class="print-bed" style="--bed-w:${bed.width};--bed-d:${bed.depth}">
                ${plate.map(({ item, x, y, width, depth }) => `<div class="print-spot" style="left:${share(x, bed.width)};bottom:${share(y, bed.depth)};width:${share(width, bed.width)};height:${share(depth, bed.depth)}">${renderPreviewHtml(item)}</div>`).join('')}
                <span class="print-bed-label">${bed.width} × ${bed.depth} mm</span>
            </div>
            <div class="print-pager">
                ${plates.length > 1 ? arrow(-1, 'back', 'Previous plate') : ''}
                <span>Plate ${plateIndex + 1} of ${plates.length}<span class="meta"> · ${plural(plate.length, 'label')}</span></span>
                ${plates.length > 1 ? arrow(1, 'forward', 'Next plate') : ''}
            </div>`;
    }

    function sheetHtml(ready, output) {
        const shown = ready.slice(0, PRINT_PICTURE_LIMIT);
        const more = ready.length - shown.length;
        return `<div class="print-sheet">${shown.map(tag => `<figure>
                ${output === 'png' ? `<div class="print-dots" data-tag="${escapeHtml(tag.id)}"></div>` : renderPreviewHtml(tag)}
                ${tag.copies > 1 && output !== 'png' ? `<figcaption class="meta">${tag.copies} copies, one file</figcaption>` : ''}
            </figure>`).join('')}</div>
            ${more > 0 ? `<p class="meta">and ${more} more</p>` : ''}`;
    }

    /** Label printer pictures are shown dot for dot, one after the other. */
    async function drawDots(ready, tapeKey) {
        const run = previewRun;
        for (const tag of ready.slice(0, PRINT_PICTURE_LIMIT)) {
            try {
                const canvas = await drawLabelDots(tag, LABEL_TAPES[tapeKey]);
                if (run !== previewRun || closed) return;
                canvas.setAttribute('role', 'img');
                canvas.setAttribute('aria-label', tag.name);
                preview.querySelector(`[data-tag="${tag.id}"]`)?.replaceChildren(canvas);
            } catch (error) {
                console.error('Preview failed for label:', tag.id, error);
            }
        }
    }

    function renderPreview() {
        const current = choices();
        const { ready } = batch;
        previewRun++;
        if (!ready.length) preview.innerHTML = '';
        else preview.innerHTML = current.output === 'plate' ? plateHtml(current, ready) : sheetHtml(ready, current.output);
        hydratePreviews(preview, ready, current.colours === 'two');
        if (current.output === 'png') drawDots(ready, current.tape);
    }

    function renderPalette(current) {
        const field = options.querySelector('[data-palette]');
        const html = coloursHtml(current);
        field.hidden = !html;
        field.innerHTML = html;
    }

    function refreshChecks() {
        const current = choices();
        if (closed || !isSolidOutput(current.output)) return;
        // A shared icon may arrive while the user is typing a custom bed size.
        renderPalette(current);
        renderChecks();
        renderButtons();
    }

    function nozzleHtml(ready, current) {
        pendingIcons.clear();
        shownRisks = new Set();
        if (!isSolidOutput(current.output)) return '';
        const risks = [];
        for (const tag of ready) {
            const risk = getNozzleWarning(tag, current.colours, refreshChecks, pendingIcons);
            if (!risk) continue;
            shownRisks.add(`${tag.id}/${risk.section}/${risk.index}`);
            const action = risk.canEnlarge
                ? `<button type="button" class="btn btn-sm" data-action="enlarge" data-value="${tag.id}" data-section="${risk.section}">Enlarge icon for this print</button>`
                : 'Try a larger label or thicken the drawing in Studio.';
            risks.push(`<li>${single ? '' : `<strong>${escapeHtml(tag.name)}</strong> `}${escapeHtml(risk.message)} ${action}</li>`);
        }
        const enlarged = tags !== originalTags ? `<p class="hint">Icons enlarged for this print only.
            <button type="button" class="btn btn-sm" data-action="restoreIcons">Undo enlargement</button></p>` : '';
        return enlarged + (risks.length ? `<details class="print-problem print-nozzle" ${risks.length === 1 ? 'open' : ''}>
            <summary>${plural(risks.length, 'label')} with thin icon details</summary><ul>${risks.join('')}</ul></details>` : '');
    }

    function renderChecks() {
        const current = choices();
        const { ready, empty, tooBig } = batch;
        const leftOut = (list, reason) => (list.length
            ? `<div class="print-problem"><p>${reason}</p><ul>${list.map(tag => `<li>${escapeHtml(tag.name)}</li>`).join('')}</ul></div>` : '');
        const warnings = ready.map(tag => ({ tag, sentences: getPrintWarnings(tag, current.colours) })).filter(entry => entry.sentences.length);
        const warned = ({ tag, sentences }) => (single
            ? `<li class="meta">${escapeHtml(sentences.join(' '))}</li>`
            : `<li><button type="button" data-action="edit" data-value="${escapeHtml(tag.id)}" title="${escapeHtml(sentences.join(' '))}">
                    ${renderPreviewHtml(tag)}<span class="meta truncate">Edit ${escapeHtml(tag.name)}</span></button></li>`);
        const flat = single && ready[0]?.labelShape === 'plain' && ['3mf', 'step'].includes(current.output);
        checks.innerHTML = `
            ${flat ? `<p class="hint">Finished plate with this fit: ${describeFlatSize(ready[0], current.fit)}</p>` : ''}
            ${ready.length ? '' : '<p class="print-problem">There is nothing to download yet. Add text or an icon to a label, or choose a bigger bed.</p>'}
            ${leftOut(empty, 'Left out because they are empty:')}
            ${leftOut(tooBig, 'Left out because they are larger than this bed:')}
            ${nozzleHtml(ready, current)}
            ${warnings.length ? `<details class="print-warnings"><summary>${describeWarnings(warnings)}</summary>
                <ul>${warnings.map(warned).join('')}</ul></details>` : ''}`;
        hydratePreviews(checks, ready, current.colours === 'two');
    }

    // ---------- Status and buttons ----------
    function renderButtons() {
        const current = choices();
        const { ready, empty, tooBig } = batch;
        const count = current.output === 'plate' && ready.length ? packPlates(ready, current.bed, { fit: current.fit }).length : ready.length;
        const finished = status.classList.contains('is-success');
        primary.hidden = Boolean(controller) || finished || !ready.length || Boolean(status.querySelector('[data-action="retry"]'));
        primary.textContent = describeDownload(current.output, count, empty.length + tooBig.length);
        size.textContent = primary.hidden ? '' : describePrintSize(ready, current);
        size.classList.toggle('is-adjusted', Boolean(current.fit));
        cancel.textContent = finished ? 'Close' : 'Cancel';
        options.disabled = Boolean(controller);
        for (const button of checks.querySelectorAll('button')) button.disabled = Boolean(controller);
    }

    /** `share`, from 0 to 1, is how much of the work is done. */
    function setStatus(message, { tone = '', busy = false, share = null, actions = [] } = {}) {
        status.className = `print-status ${tone}`;
        status.innerHTML = message ? `<p>${escapeHtml(message)}</p>
            ${busy ? `<progress aria-label="Working" ${share === null ? '' : `value="${share}"`}></progress>` : ''}
            ${actions.length ? `<div class="row">${actions.map(([action, label]) => `<button type="button" class="btn btn-sm" data-action="${action}">${escapeHtml(label)}</button>`).join('')}</div>` : ''}` : '';
    }

    /** After a change of mind: whatever was built no longer matches. */
    function render() {
        job = null;
        batch = prepareBatch(choices());
        setStatus('');
        renderChoices();
        renderPreview();
        renderChecks();
        renderButtons();
    }

    function change(settings) {
        Object.assign(draft, settings);
        render();
    }

    /** Run one piece of work with a Cancel button and progress. */
    async function build(work, onError) {
        controller = new AbortController();
        const { signal } = controller;
        renderButtons();
        try {
            await work(signal);
        } catch (error) {
            if (closed) return;
            if (signal.aborted) setStatus('Cancelled.');
            else {
                console.error('Export failed:', error);
                onError(error);
            }
        } finally {
            controller = null;
            if (!closed) renderButtons();
        }
    }

    function succeed(message, actions = []) {
        writePrintMemory(PRINT_DONE_KEY, '1');
        setStatus(message, { tone: 'is-success', actions });
    }

    function download() {
        const current = choices();
        job ||= createExportJob(batch.ready, current);
        const running = job;
        build(async signal => {
            if (pendingIcons.size) {
                const seen = shownRisks;
                setStatus('Checking shared icons…', { busy: true });
                // A catalogue update during startup can replace the pending requests.
                // Let the normal export error offer retry or skip for missing art.
                while (pendingIcons.size) {
                    const waiting = [...pendingIcons];
                    await untilAborted(Promise.allSettled(waiting), signal);
                    waiting.forEach(request => pendingIcons.delete(request));
                }
                if ([...shownRisks].some(key => !seen.has(key))) {
                    return setStatus('Check the thin icon details before downloading.');
                }
            }
            const files = await running.run({ signal, onProgress: (message, share) => setStatus(message, { busy: true, share }) });
            if (closed) return;
            if (!files.length) return setStatus('There is nothing left to download.');
            await downloadExportFiles(files, current.output, signal);
            rememberPrintChoices(draft);
            succeed(`Downloaded. ${describeNextStep(current.output, files.length)}`, [['again', 'Download again']]);
        }, error => {
            failedTag = error.tag;
            const ready = running.files.length;
            const word = current.output === 'plate' ? 'plate' : 'file';
            setStatus(describeExportError(error), {
                tone: 'is-error',
                actions: [
                    ['retry', ready ? 'Try the rest again' : 'Try again'],
                    ...(failedTag ? [['skip', 'Leave it out and continue']] : []),
                    ...(ready ? [['again', `Download the ${plural(ready, word)} already built`]] : [])
                ]
            });
        });
    }

    function fitTest() {
        const { style, bed } = choices();
        const [first] = tags;
        const colors = { contentColor: first.contentColor, backgroundColor: first.backgroundColor };
        job = null;
        build(async signal => {
            setStatus('Building the fit test', { busy: true });
            const file = await exportFitTest({ shape: mostCommonShape(tags), style, colors, bed: bed || PRINT_BEDS['256x256'], signal });
            if (closed) return;
            await downloadExportFiles([file], 'plate', signal);
            if (showTip) writePrintMemory(PRINT_TIP_KEY, '1');
            succeed('Downloaded. Print it, try the five labels in your bin, then pick the number of the best one under Fit.');
        }, error => setStatus(describeExportError(error), { tone: 'is-error' }));
    }

    function applyBedSize() {
        const [width, depth] = ['width', 'depth'].map(side => Math.round(Number(options.querySelector(`[data-bed="${side}"]`).value)));
        const value = `${width}x${depth}`;
        if (!parseBed(value)) {
            setStatus(`Enter a bed size from ${CUSTOM_BED.min} to ${CUSTOM_BED.max} mm.`, { tone: 'is-error' });
            return;
        }
        change({ bed: value });
    }

    onAction(dialog.element, {
        output: button => {
            const { value } = button.dataset;
            const saved = draft.output;
            if (value === 'cad') change({ output: saved === 'svg' ? 'svg' : 'step' });
            // One label's print file is what the plate is for many: keep that choice.
            else change({ output: single && value === '3mf' ? 'plate' : value });
        },
        format: button => change({ output: button.dataset.value }),
        style: button => change({ style: button.dataset.value }),
        colours: button => change({ colours: button.dataset.value }),
        enlarge: button => {
            const { value, section } = button.dataset;
            tags = tags.map(tag => tag.id === value ? withLabelCell(tag, Number(section), { iconSize: 100 }) : tag);
            render();
            checks.querySelector('[data-action="restoreIcons"]')?.focus();
        },
        restoreIcons: () => {
            tags = originalTags;
            render();
            checks.querySelector('[data-action="enlarge"]')?.focus();
        },
        fit: button => change({ fit: Number(button.dataset.value) }),
        tape: button => change({ tape: button.dataset.value }),
        plate: button => {
            const step = button.dataset.value;
            plateIndex += Number(step);
            renderPreview();
            const same = preview.querySelector(`[data-action="plate"][data-value="${step}"]:not(:disabled)`);
            (same || preview.querySelector('[data-action="plate"]:not(:disabled)'))?.focus();
        },
        edit: button => {
            const id = button.dataset.value;
            dialog.close();
            navigate('labels');
            loadLabel(id);
        },
        download,
        'fit-test': fitTest,
        retry: download,
        skip: () => { job.skip(failedTag); download(); },
        again: () => downloadExportFiles(job.files, choices().output),
        cancel: () => (controller ? controller.abort() : dialog.close())
    });
    onAction(dialog.element, {
        palette: input => { onePalette = input.checked; render(); },
        bed: select => {
            const remembered = readPrintMemory(PRINT_BED_KEY);
            const other = parseBed(remembered) ? remembered : '200x200';
            plateIndex = 0;
            change({ bed: select.value === 'custom' ? other : select.value });
            options.querySelector('#printBed')?.focus();
        }
    }, 'change');
    options.addEventListener('change', event => { if (event.target.dataset.bed) applyBedSize(); });
    dialog.closed.then(() => {
        closed = true;
        controller?.abort();
    });

    render();
    if (!primary.hidden) primary.focus({ preventScroll: true });
    return dialog;
}

/** The print dialog for all labels, or for those with the given ids. */
function openPrint(ids = null) {
    const wanted = ids && new Set(ids);
    const tags = state.tags.filter(tag => !wanted || wanted.has(tag.id));
    if (!tags.length) return showNotice('Add a label first, then print it.');
    return openPrintScreen(tags);
}

/** The same choices for one label, which need not be saved yet. */
function openLabelDownload(tag) {
    if (!hasContent(tag)) return showNotice('Add text or an icon first.');
    return openPrintScreen([normalizeTag(tag)], { single: true });
}

/** Nothing to set up: the dialog is built each time it opens. */
function initPrint() {}
