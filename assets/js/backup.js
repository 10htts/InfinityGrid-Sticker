// ============================================
// BACKUPS
// ============================================

function _backupDate() {
    const now = new Date();
    const two = number => String(number).padStart(2, '0');
    return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

/** What a backup download holds: { fileName, text }. */
function backupFile() {
    // Unreadable saved data is handed over exactly as it is stored.
    const unreadable = _unreadStorageData !== null;
    return {
        fileName: `infinitygrid-${unreadable ? 'unreadable-data' : 'backup'}-${_backupDate()}.json`,
        text: unreadable ? _unreadStorageData : JSON.stringify(buildBackup())
    };
}

function openBackup() {
    const unreadable = _unreadStorageData !== null;
    if (!unreadable && !state.tags.length && !state.icons.length) {
        showNotice('There is nothing to back up yet.');
        return;
    }
    const { fileName, text } = backupFile();
    triggerBlobDownload(new Blob([text], { type: 'application/json' }), fileName);
    const what = unreadable ? 'Saved data' : `Backup of ${plural(state.tags.length, 'label')}`;
    showNotice(`${what} downloaded.`, 'success', {
        label: 'Copy',
        run: async () => {
            if (await copyText(text)) showNotice('Backup copied.', 'success');
            else showNotice('Your browser did not allow copying. Use the downloaded file.', 'error');
        }
    });
}

/**
 * What a backup holds, checking every label and icon on its own. Throws only
 * when the text is no backup at all.
 */
function inspectBackup(text) {
    if (new Blob([text]).size > MAX_IMPORT_BYTES) throw new Error('Backups must be smaller than 10 MB.');
    let json = null;
    try { json = JSON.parse(text); } catch (error) { /* reported below */ }
    const tags = Array.isArray(json) ? json : json?.tags;
    if (!Array.isArray(tags)) throw new Error('This is not an InfinityGrid backup.');

    const problems = [];
    const check = (items, normalize, kind) => items.flatMap((item, index) => {
        try {
            return [normalize(item)];
        } catch (error) {
            problems.push({ kind, number: index + 1, reason: error.message });
            return [];
        }
    });
    const result = {
        tags: check(tags, normalizeTag, 'Label'),
        icons: check(Array.isArray(json.icons) ? json.icons : [], normalizeMyIcon, 'Icon'),
        iconTags: normalizeIconTagMap(json.iconTags),
        problems
    };
    const knownTags = new Set(state.tags.map(tag => tag.id));
    const knownIcons = new Set(state.icons.filter(icon => !icon.archived).map(icon => icon.filename));
    const ids = new Set(result.tags.map(tag => tag.id));
    result.newTags = [...ids].filter(id => !knownTags.has(id)).length;
    result.newIcons = [...new Set(result.icons.map(icon => icon.filename))].filter(name => !knownIcons.has(name)).length;
    result.newWords = Object.keys(result.iconTags).filter(name => !state.iconTags[name]).length;
    result.repeated = result.tags.length - ids.size;
    return result;
}

/** Add what inspectBackup() read, with one undo for labels, icons and words. */
function addBackup({ tags, icons, iconTags }) {
    const replacing = isStorageUnreadable();
    refreshFromStorage();
    const before = { ...state };
    const count = importBackup(JSON.stringify({ tags, icons, iconTags }));
    const after = { ...state };
    const message = count ? `Added ${plural(count, 'label')}.` : 'Backup added.';
    if (replacing) {
        showNotice(message, 'success');
        return count;
    }
    showNotice(message, 'success', {
        label: 'Undo',
        run: () => {
            refreshFromStorage();
            if (after.tags !== before.tags && !commitTags(applyChange(after.tags, before.tags, state.tags, 'id'))) return;
            // An added icon stays when a label uses it by now.
            const used = after.icons.filter(icon => isIconUsed(icon.filename) && !before.icons.some(other => other.filename === icon.filename));
            if (after.icons !== before.icons) commitIcons(applyChange(after.icons, [...before.icons, ...used], state.icons, 'filename'));
            const words = Object.entries(state.iconTags).filter(([name, list]) => before.iconTags[name] || String(list) !== String(after.iconTags[name]));
            if (words.length < Object.keys(state.iconTags).length) commitIconTags(Object.fromEntries(words));
            showNotice('Undone.', 'success');
        }
    });
    return count;
}

function _backupSummaryHtml(found) {
    const { tags, icons, newTags, newIcons, newWords, repeated, problems } = found;
    const counts = [plural(tags.length, 'label'), icons.length ? plural(icons.length, 'icon') : ''].filter(Boolean).join(', ');
    const fresh = newTags || newIcons
        ? `${[newTags && plural(newTags, 'label'), newIcons && plural(newIcons, 'icon')].filter(Boolean).join(' and ')} ${newTags + newIcons === 1 ? 'is' : 'are'} new.`
        : newWords ? `Only the search words for ${plural(newWords, 'icon')} are new.`
        : tags.length || icons.length ? 'You already have all of these.' : '';
    const lines = [`<p><strong>${counts}.</strong> ${fresh}</p>`];
    if (repeated) lines.push(`<p class="hint">${plural(repeated, 'label')} in the file ${repeated === 1 ? 'repeats' : 'repeat'} another one and will be left out.</p>`);
    if (problems.length) {
        lines.push(`<p class="is-error">${plural(problems.length, 'item')} could not be read:</p>
            <ul class="tray-problems">${problems.slice(0, 50).map(({ kind, number, reason }) =>
                `<li>${kind} ${number}: ${escapeHtml(reason)}</li>`).join('')}</ul>`);
        if (problems.length > 50) lines.push(`<p class="hint">and ${problems.length - 50} more</p>`);
    }
    if (_unreadStorageData !== null) {
        lines.push(`<p class="is-error">The labels saved on this device could not be read. Adding this backup replaces them.</p>
            <button type="button" class="btn" data-action="keep">${uiIcon('download')}Download saved data first</button>`);
    }
    return lines.join('');
}

function openImport() {
    const dialog = openDialog({
        title: 'Import a backup',
        body: `
            <div class="stack" data-part="choose">
                <div class="tray-drop">
                    <button type="button" class="btn btn-primary" data-action="file" autofocus>${uiIcon('upload')}Choose a file</button>
                    <p class="hint">or drop it here</p>
                </div>
                <input type="file" accept=".json,application/json" hidden>
                <details>
                    <summary>Paste the text instead</summary>
                    <div class="stack-s">
                        <textarea class="code" rows="5" aria-label="Backup text" spellcheck="false"></textarea>
                        <button type="button" class="btn" data-action="paste">Read it</button>
                    </div>
                </details>
                <p class="is-error" data-part="error" role="alert" hidden></p>
            </div>
            <div class="stack-s" data-part="found" role="status" hidden></div>`,
        footer: `
            <button type="button" class="btn" data-dialog-close>Cancel</button>
            <button type="button" class="btn btn-primary" data-action="add" hidden></button>`
    });
    const find = selector => dialog.element.querySelector(selector);
    const input = find('input[type="file"]');
    const error = find('[data-part="error"]');
    let found = null;

    const fail = message => {
        error.textContent = message;
        error.hidden = false;
    };

    function read(text) {
        try { found = inspectBackup(text); } catch (problem) { fail(problem.message); return; }
        const add = find('[data-action="add"]');
        const { newTags, newIcons, newWords, problems } = found;
        add.hidden = !(newTags || newIcons || newWords);
        const count = newTags ? plural(newTags, 'label') : newIcons ? plural(newIcons, 'icon') : 'search words';
        add.textContent = problems.length ? `Add the other ${count}` : `Add ${count}`;
        find('[data-part="choose"]').hidden = true;
        find('[data-part="found"]').hidden = false;
        find('[data-part="found"]').innerHTML = _backupSummaryHtml(found);
        if (add.hidden) find('.dialog-footer [data-dialog-close]').textContent = 'Close';
        else add.focus();
    }

    async function readFile(file) {
        if (!file) return;
        if (file.size > MAX_IMPORT_BYTES) return fail('Backups must be smaller than 10 MB.');
        try { read(await file.text()); } catch (problem) { fail('This file could not be read. Try choosing it again.'); }
    }

    input.addEventListener('change', () => { readFile(input.files[0]); input.value = ''; });
    dialog.element.addEventListener('dragover', event => event.preventDefault());
    dialog.element.addEventListener('drop', event => {
        event.preventDefault();
        if (!found) readFile(event.dataTransfer.files[0]);
    });
    onAction(dialog.element, {
        file: () => input.click(),
        paste: () => read(find('textarea').value),
        keep: openBackup,
        add() {
            try {
                addBackup(found);
                dialog.close();
            } catch (problem) {
                showNotice(problem.message, 'error');
            }
        }
    });
}
