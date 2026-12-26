// ============================================
// SAVED DATA
// ============================================
// Labels, personal icons and settings on this device. Every change goes
// through commitTags / commitIcons / updateSettings, which save first and then
// tell the screens. Objects in `state` are never modified, only replaced.
// Another tab or sync may save at any moment, so a change is always applied to
// what is stored now, never written over it (applyChange).

/** Some browsers forbid storage. Everything then still works until the page is closed. */
const STORAGE_BLOCKED = (() => {
    try { localStorage.getItem(''); return false; } catch (error) { /* replaced below */ }
    const values = new Map();
    Object.defineProperty(window, 'localStorage', {
        value: {
            getItem: key => values.get(key) ?? null,
            setItem: (key, value) => { values.set(key, String(value)); },
            removeItem: key => { values.delete(key); }
        }
    });
    return true;
})();

const STORAGE_KEY = 'infinitygrid_tags';
const ICONS_STORAGE_KEY = 'infinitygrid_icons';
const ICON_TAGS_STORAGE_KEY = 'infinitygrid_icon_tags';
const SETTINGS_STORAGE_KEY = 'infinitygrid_settings';
const MAX_IMPORT_BYTES = 10 * 1024 * 1024;
const MAX_MY_ICONS = 500;
const MAX_ICON_PATH_LENGTH = 60000;
const MAX_ICON_TAGS = 20;
const MAX_ICON_TAG_LENGTH = 40;
const MAX_ICON_COLORS = 4; // each needs its own filament

const state = {
    tags: [],
    icons: [],
    iconTags: {}, // your own search words for icons you did not draw: { filename: [word] }
    settings: {}
};

const DEFAULT_SETTINGS = Object.freeze({
    output: 'plate', style: 'flush', bed: '256x256', fit: 0, tape: 'ptouch-12',
    colours: 'all', // or 'two': the plate's and the label's own colour only
    nozzle: 0.4, nozzleLines: false // in the icon studio
});

// Saved data that could not be read. It is never overwritten or synced until
// the person has replaced it.
let _unreadStorageData = null;
let _unreadIconData = null;
// What this tab last read or wrote, to notice changes made by another tab.
const _seen = { [STORAGE_KEY]: null, [ICONS_STORAGE_KEY]: null, [ICON_TAGS_STORAGE_KEY]: null };
let _lastTagsChange = { from: [], to: [] };
const _storeListeners = new Set();

/**
 * listener(kind) runs after a saved change: 'tags', 'icons', 'settings',
 * 'editing' (the workbench holds another label) or 'replaced' (unreadable data
 * was given up, so what is missing here was not deleted on purpose).
 */
function onStoreChange(listener) {
    _storeListeners.add(listener);
    return () => _storeListeners.delete(listener);
}

function emitStoreChange(kind) {
    for (const listener of _storeListeners) {
        try { listener(kind); } catch (error) { console.error('A screen failed to update:', error); }
    }
}

function isStorageUnreadable() {
    return _unreadStorageData !== null || _unreadIconData !== null;
}

/** Whether this device shares its labels with others through a sync code. */
function isSyncOn() {
    try { return localStorage.getItem(SYNC_STORAGE_KEY) !== null; } catch (error) { return false; }
}

/** The first `max` characters, never half of an emoji. */
function cutText(text, max) {
    return [...text.replace(/\p{Cs}/gu, '')].slice(0, max).join('');
}

/**
 * Apply the change between two lists to `current`, which may have moved on.
 * Undo is the same change backwards. An item that was changed since stays as
 * it is, unless `overwrite` is set because the person is changing it right now.
 */
function applyChange(from, to, current, key, { overwrite = false } = {}) {
    if (current === from) return to;
    const before = new Map(from.map(item => [item[key], item]));
    const after = new Map(to.map(item => [item[key], item]));
    const same = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);
    const present = new Set(current.map(item => item[key]));
    const result = current.flatMap(item => {
        const was = before.get(item[key]);
        const next = after.get(item[key]);
        if (was === next || (was && next && same(was, next))) return [item];
        if (!overwrite && !(was && same(item, was))) return [item];
        return next ? [next] : [];
    });
    // Put back or add what `current` does not have, next to its old neighbour.
    const placed = new Set(result.map(item => item[key]));
    let neighbour;
    for (const item of to) {
        const was = before.get(item[key]);
        if (!present.has(item[key]) && (!was || (overwrite && !same(was, item)))) {
            result.splice(result.findIndex(other => other[key] === neighbour) + 1, 0, item);
            placed.add(item[key]);
        }
        if (placed.has(item[key])) neighbour = item[key];
    }
    return result;
}

/** Quietly reload what another tab saved. Returns the kinds that changed. */
function _readNewer() {
    const changed = [];
    const differs = key => { try { return localStorage.getItem(key) !== _seen[key]; } catch (error) { return false; } };
    if (differs(STORAGE_KEY)) {
        loadFromStorage();
        changed.push('tags');
    }
    if (differs(ICONS_STORAGE_KEY) || differs(ICON_TAGS_STORAGE_KEY)) {
        loadIcons();
        changed.push('icons');
    }
    return changed;
}

/** Follow what another tab saved. Returns whether there was anything new. */
function refreshFromStorage() {
    const changed = _readNewer();
    changed.forEach(emitStoreChange);
    return changed.length > 0;
}

function _writeStorage(key, value) {
    const text = JSON.stringify(value);
    try {
        localStorage.setItem(key, text);
    } catch (error) {
        throw new Error('This browser has no room left for it. Delete labels or icons you no longer need, or download a backup first.', { cause: error });
    }
    _seen[key] = text;
}

// ============================================
// LABELS
// ============================================
/** Save and show a new list of labels. Returns false, losing nothing, on failure. */
function commitTags(tags) {
    const base = state.tags;
    const newer = _readNewer();
    const from = state.tags;
    const to = newer.includes('tags') ? applyChange(base, tags, from, 'id', { overwrite: true }) : tags;
    const saved = saveToStorage(to);
    if (saved) {
        state.tags = to;
        _lastTagsChange = { from, to };
    }
    if (newer.includes('icons')) emitStoreChange('icons');
    if (saved || newer.includes('tags')) emitStoreChange('tags');
    return saved;
}

/** Add labels at the top, or replace the ones with the same id where they are. */
function saveTags(...tags) {
    const changed = new Map(tags.map(tag => [tag.id, tag]));
    const next = state.tags.map(tag => {
        const replacement = changed.get(tag.id);
        changed.delete(tag.id);
        return replacement || tag;
    });
    return commitTags([...changed.values(), ...next]);
}

function removeTags(ids) {
    const remaining = state.tags.filter(tag => !ids.has(tag.id));
    const removed = state.tags.length - remaining.length;
    if (!removed || !commitTags(remaining)) return false;
    offerUndo(removed === 1 ? 'Label deleted.' : `${removed} labels deleted.`);
    return true;
}

function duplicateTag(id) {
    const index = state.tags.findIndex(tag => tag.id === id);
    if (index < 0) return null;
    const { updatedAt, ...copy } = cloneTag(state.tags[index]);
    Object.assign(copy, { id: generateId(), createdAt: Date.now() });
    if (!commitTags([...state.tags.slice(0, index + 1), copy, ...state.tags.slice(index + 1)])) return null;
    offerUndo('Label duplicated.');
    return copy;
}

/** Offer to take back the last saved change to the labels, and only that change. */
function offerUndo(message) {
    const { from, to } = _lastTagsChange;
    const backup = from.length < 10 && to.length >= 10 ? { label: 'Back up', run: openBackup } : null;
    showNotice(message, 'success', {
        label: 'Undo',
        run: () => {
            refreshFromStorage();
            const undone = applyChange(to, from, state.tags, 'id');
            if (undone.length === state.tags.length && undone.every((tag, index) => tag === state.tags[index])) {
                showNotice('This was changed since then, so it can no longer be undone.', 'error');
            } else if (commitTags(undone)) {
                showNotice('Undone.', 'success');
            }
        }
    }, backup);
}

function loadFromStorage() {
    _unreadStorageData = null;
    try {
        const data = _seen[STORAGE_KEY] = localStorage.getItem(STORAGE_KEY);
        if (!data) { state.tags = []; return; }
        _unreadStorageData = data;
        const tags = JSON.parse(data);
        if (!Array.isArray(tags)) throw new Error('Saved tags must be an array.');
        state.tags = tags.map(normalizeTag);
        _unreadStorageData = null;
    } catch (error) {
        console.error('Failed to load from localStorage:', error);
        state.tags = [];
        showNotice('Your saved labels could not be read. Download a backup of the raw data before you import or clear anything.', 'error');
    }
}

function saveToStorage(tags, { allowUnreadRecoveryReset = false } = {}) {
    try {
        if (_unreadStorageData !== null && !allowUnreadRecoveryReset) throw new Error('Back up the unreadable saved data first, then import a valid backup.');
        _writeStorage(STORAGE_KEY, tags);
        return true;
    } catch (error) {
        console.error('Failed to save to localStorage:', error);
        showNotice(`This change could not be saved. ${error.message}`, 'error');
        return false;
    }
}

/** Remove every label, even when the saved data cannot be read. */
function clearAllTags() {
    const unreadable = _unreadStorageData !== null;
    if (!saveToStorage([], { allowUnreadRecoveryReset: true })) return false;
    _unreadStorageData = null;
    state.tags = [];
    if (unreadable) emitStoreChange('replaced');
    emitStoreChange('tags');
    return true;
}

// ============================================
// PERSONAL ICONS
// ============================================
// { filename: 'my_<id>.svg', name, group, path, colors?: [{ color, path }],
//   shapes?, createdAt, updatedAt, tags?, archived?, published?: { id } }
// `path` is the outline of all ink on a 100 × 100 grid, `colors` are the areas
// of it that have a colour of their own. `shapes` lets the studio reopen the
// drawing. Archived icons are hidden but still used by a label.

const MY_ICON_FILENAME = /^my_[a-z0-9]{6,40}\.svg$/;

/** Outline data with nothing in it but drawing commands and numbers. */
function isValidIconPath(path) {
    return typeof path === 'string' && path.length <= MAX_ICON_PATH_LENGTH && /^M[MLHVCQZ0-9 .,-]*Z$/.test(path);
}

/** The well-formed coloured areas of an icon, one for each colour. */
function normalizeIconColors(colors) {
    const found = new Map();
    for (const { color, path } of Array.isArray(colors) ? colors.filter(Boolean) : []) {
        if (typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color) || !isValidIconPath(path)) continue;
        if (found.size < MAX_ICON_COLORS && !found.has(color.toLowerCase())) found.set(color.toLowerCase(), path);
    }
    return [...found].map(([color, path]) => ({ color, path }));
}

function createMyIconFilename() {
    return `my_${generateId()}.svg`;
}

/** Search words for an icon: a list, or text separated by commas. */
function normalizeIconTags(tags) {
    const words = typeof tags === 'string' ? tags.split(/[,;\n]/) : Array.isArray(tags) ? tags : [];
    const cleaned = words.filter(word => typeof word === 'string')
        .map(word => word.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim().replace(/\s+/g, ' ').toLowerCase())
        .map(word => cutText(word, MAX_ICON_TAG_LENGTH).trim())
        .filter(Boolean);
    return [...new Set(cleaned)].slice(0, MAX_ICON_TAGS);
}

/** Set your own search words. On icons you drew they are part of the icon. */
function setIconTags(filename, tags) {
    refreshFromStorage();
    const cleaned = normalizeIconTags(tags);
    const own = findMyIcon(filename);
    if (own) return saveMyIcon({ ...own, tags: cleaned });
    const next = { ...state.iconTags, [filename]: cleaned };
    if (!cleaned.length) delete next[filename];
    return commitIconTags(next);
}

function commitIconTags(iconTags) {
    if (_unreadIconData !== null) return _offerIconRepair();
    try {
        _writeStorage(ICON_TAGS_STORAGE_KEY, iconTags);
    } catch (error) {
        showNotice(`These words could not be saved. ${error.message}`, 'error');
        return false;
    }
    state.iconTags = iconTags;
    rebuildIconCatalog();
    emitStoreChange('icons');
    return true;
}

/** Only well-formed entries, from storage or a backup. */
function normalizeIconTagMap(map) {
    if (!map || typeof map !== 'object' || Array.isArray(map)) return {};
    return Object.fromEntries(Object.entries(map).slice(0, 5000)
        .map(([filename, tags]) => [filename, normalizeIconTags(tags)])
        .filter(([filename, tags]) => ICON_FILENAME.test(filename) && tags.length));
}

/** A trusted icon from stored, imported or shared data. Throws on bad data. */
function normalizeMyIcon(icon) {
    if (!icon || typeof icon !== 'object') throw new Error('Each icon must be an object.');
    if (!MY_ICON_FILENAME.test(icon.filename)) throw new Error('Unknown icon filename.');
    if (!isValidIconPath(icon.path)) throw new Error('This icon has no valid outline.');
    const text = (value, fallback) => (typeof value === 'string' && value.trim() ? cutText(value.trim().replace(/\s+/g, ' '), 60).trim() || fallback : fallback);
    const normalized = {
        filename: icon.filename, path: icon.path,
        name: text(icon.name, 'My icon'), group: text(icon.group, 'My icons'),
        createdAt: Number.isFinite(icon.createdAt) ? icon.createdAt : Date.now(),
        updatedAt: Number.isFinite(icon.updatedAt) ? icon.updatedAt : Date.now()
    };
    const colors = normalizeIconColors(icon.colors);
    if (colors.length) normalized.colors = colors;
    const tags = normalizeIconTags(icon.tags);
    if (tags.length) normalized.tags = tags;
    const shapes = normalizeStudioShapes(icon.shapes);
    if (shapes.length) normalized.shapes = packStudioShapes(shapes);
    if (icon.archived) normalized.archived = true;
    if (/^[0-9a-f]{16}$/.test(icon.published?.id)) normalized.published = { id: icon.published.id };
    return normalized;
}

function findMyIcon(filename) {
    return state.icons.find(icon => icon.filename === filename) || null;
}

function isIconUsed(filename, tags = state.tags) {
    return tags.some(tag => getCells(tag).some(cell => cell.icons.some(icon => icon?.filename === filename)));
}

function commitIcons(icons) {
    const base = state.icons;
    const newer = _readNewer();
    if (newer.includes('tags')) emitStoreChange('tags');
    if (_unreadIconData !== null) return _offerIconRepair();
    const next = newer.includes('icons') ? applyChange(base, icons, state.icons, 'filename', { overwrite: true }) : icons;
    let saved = false;
    try {
        if (next.length > MAX_MY_ICONS) throw new Error(`You can keep at most ${MAX_MY_ICONS} icons of your own.`);
        _writeStorage(ICONS_STORAGE_KEY, next);
        state.icons = next;
        saved = true;
    } catch (error) {
        console.error('Failed to save icons:', error);
        showNotice(`This icon could not be saved. ${error.message}`, 'error');
    }
    if (saved) rebuildIconCatalog();
    if (saved || newer.includes('icons')) emitStoreChange('icons');
    return saved;
}

/** Add an icon, or replace the one with the same filename. */
function saveMyIcon(icon) {
    const normalized = normalizeMyIcon({ ...icon, updatedAt: Date.now() });
    const exists = findMyIcon(normalized.filename);
    return commitIcons(exists
        ? state.icons.map(item => item.filename === normalized.filename ? normalized : item)
        : [normalized, ...state.icons]);
}

/** Labels that use the icon keep it: then it is only hidden from the library. */
function removeMyIcon(filename) {
    refreshFromStorage();
    const from = state.icons;
    const icon = findMyIcon(filename);
    if (!icon) return false;
    const to = isIconUsed(filename)
        ? from.map(item => item === icon ? { ...icon, archived: true, updatedAt: Date.now() } : item)
        : from.filter(item => item !== icon);
    if (!commitIcons(to)) return false;
    showNotice(icon.published ? `“${icon.name}” removed from this device. The shared one stays.` : `“${icon.name}” deleted.`, 'success', {
        label: 'Undo',
        run: () => {
            refreshFromStorage();
            commitIcons(applyChange(to, from, state.icons, 'filename'));
        }
    });
    return true;
}

/** Saved icons that cannot be read are only replaced after they are downloaded. Returns false. */
function _offerIconRepair() {
    showNotice('Some of your saved icons could not be read. They stay as they are until you download them.', 'error', {
        label: 'Download and repair',
        run: () => {
            if (_unreadIconData === null) return; // another tab was first
            triggerBlobDownload(new Blob([_unreadIconData], { type: 'application/json' }), 'infinitygrid-unreadable-icons.json');
            _unreadIconData = null;
            emitStoreChange('replaced');
            if (commitIcons(state.icons) && commitIconTags(state.iconTags)) showNotice('Your readable icons are saved again.', 'success');
        }
    });
    return false;
}

function loadIcons() {
    const read = key => { try { return localStorage.getItem(key); } catch (error) { return null; } };
    const iconsText = _seen[ICONS_STORAGE_KEY] = read(ICONS_STORAGE_KEY);
    const wordsText = _seen[ICON_TAGS_STORAGE_KEY] = read(ICON_TAGS_STORAGE_KEY);
    state.icons = [];
    state.iconTags = {};
    let problem = null;
    try {
        for (const icon of JSON.parse(iconsText || '[]')) {
            try { state.icons.push(normalizeMyIcon(icon)); } catch (error) { problem = error; }
        }
        state.iconTags = normalizeIconTagMap(JSON.parse(wordsText || '{}'));
    } catch (error) { problem = error; }
    _unreadIconData = problem ? JSON.stringify({ icons: iconsText, iconTags: wordsText }) : null;
    rebuildIconCatalog();
    if (problem) {
        console.error('Failed to load icons:', problem);
        _offerIconRepair();
    }
}

/** Everything saved on this device, read once when the page opens. */
function loadSavedData() {
    loadSettings();
    loadFromStorage();
    loadIcons();
    // Icons kept only for a label go once no label needs them. Not while the
    // labels cannot be read or may still come back from another device.
    if (isStorageUnreadable() || isSyncOn()) return;
    state.icons = state.icons.filter(icon => !icon.archived || isIconUsed(icon.filename));
    rebuildIconCatalog();
}

// ============================================
// SETTINGS
// ============================================
function updateSettings(changes) {
    state.settings = { ...DEFAULT_SETTINGS, ...state.settings, ..._readSettings(), ...changes };
    try { localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(state.settings)); } catch (error) { /* not worth interrupting for */ }
    emitStoreChange('settings');
}

function loadSettings() {
    state.settings = { ...DEFAULT_SETTINGS, ..._readSettings() };
}

/** Only stored values of the expected kind; screens check the choices. */
function _readSettings() {
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) || '{}') || {}; } catch (error) { /* use the defaults */ }
    return Object.fromEntries(Object.entries(DEFAULT_SETTINGS)
        .filter(([key, fallback]) => typeof saved[key] === typeof fallback)
        .map(([key]) => [key, saved[key]]));
}

// ============================================
// BACKUPS
// ============================================
/** Backups get shared, so they do not say what this person has published. */
function buildBackup(tags = state.tags) {
    return {
        version: 2,
        timestamp: Date.now(),
        tags,
        icons: state.icons.filter(icon => tags === state.tags || isIconUsed(icon.filename, tags))
            .map(({ published, ...icon }) => icon),
        iconTags: tags === state.tags ? state.iconTags : {}
    };
}

/** Labels and icons from a backup file's text, fully checked. Throws on bad data. */
function readBackup(jsonString) {
    if (new Blob([jsonString]).size > MAX_IMPORT_BYTES) throw new Error('Backups must be smaller than 10 MB.');
    const json = JSON.parse(jsonString);
    const tags = Array.isArray(json) ? json : json?.tags;
    if (!Array.isArray(tags)) throw new Error('This file is not an InfinityGrid backup.');
    const icons = Array.isArray(json.icons) ? json.icons : [];
    return {
        tags: tags.map((tag, index) => {
            try { return normalizeTag(tag); } catch (error) { throw new Error(`Label ${index + 1}: ${error.message}`); }
        }),
        icons: icons.map((icon, index) => {
            try { return normalizeMyIcon(icon); } catch (error) { throw new Error(`Icon ${index + 1}: ${error.message}`); }
        }),
        iconTags: normalizeIconTagMap(json.iconTags)
    };
}

/** Add what is new; nothing you already have is changed. Returns how many labels were added. */
function mergeCollection({ tags, icons, iconTags = {} }) {
    refreshFromStorage();
    const knownIcons = new Set(state.icons.map(icon => icon.filename));
    const newIcons = icons.filter(icon => !knownIcons.has(icon.filename) && knownIcons.add(icon.filename));
    // An icon you deleted, but that a label still uses, comes back to the library.
    const back = new Set(icons.filter(icon => !icon.archived && findMyIcon(icon.filename)?.archived).map(icon => icon.filename));
    const nextIcons = [...newIcons, ...state.icons.map(icon => {
        if (!back.has(icon.filename)) return icon;
        const { archived, ...rest } = icon;
        return { ...rest, updatedAt: Date.now() };
    })];
    const knownTags = new Set(state.tags.map(tag => tag.id));
    const newTags = tags.filter(tag => !knownTags.has(tag.id) && knownTags.add(tag.id));
    const previousIcons = state.icons;
    const iconsChange = newIcons.length + back.size > 0;
    if (iconsChange && !commitIcons(nextIcons)) throw new Error('The icons could not be saved on this device.');
    if (newTags.length && !commitTags([...newTags, ...state.tags])) {
        if (iconsChange) commitIcons(previousIcons);
        throw new Error('The labels could not be saved on this device. Nothing was added.');
    }
    if (Object.keys(iconTags).some(filename => !state.iconTags[filename])) commitIconTags({ ...iconTags, ...state.iconTags });
    return newTags.length;
}

/** Import a backup file's text. With unreadable saved data this replaces it. */
function importBackup(jsonString) {
    const backup = readBackup(jsonString);
    // A backup without labels replaces nothing.
    if (_unreadStorageData === null || !backup.tags.length) return mergeCollection(backup);
    const unread = _unreadStorageData;
    _unreadStorageData = null;
    try {
        emitStoreChange('replaced');
        return mergeCollection(backup);
    } catch (error) {
        _unreadStorageData = unread;
        throw error;
    }
}

// Another tab saved something: show it here too.
window.addEventListener('storage', refreshFromStorage);
