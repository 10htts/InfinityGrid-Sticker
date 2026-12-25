// ============================================
// DEVICE SYNC
// ============================================
// The same labels and icons on several devices, shared through a secret code.
// Each device remembers what it last had in common with the server, so it can
// tell what changed where. Clocks are never compared.

const SYNC_STORAGE_KEY = 'infinitygrid_sync';
const SYNC_BACKUP_KEY = 'infinitygrid_sync_backup';
const SYNC_GONE_KEY = 'infinitygrid_sync_gone';
const SYNC_LEASE_KEY = 'infinitygrid_sync_lease';
const SYNC_LEASE_MS = 15000;
// The same limits as the server's.
const SYNC_MAX_LABELS = 2000;
const SYNC_MAX_WORDS = 5000;
const SYNC_PUSH_DELAY = 2000;
const SYNC_POLL_MS = 3 * 60 * 1000;
const SYNC_MAX_WAIT = 5 * 60 * 1000;
const _SYNC_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const _SYNC_CODE_PATTERN = /^[A-Z2-7]{32}$/;

// ============================================
// CODES
// ============================================
/** 160 random bits as 32 characters. */
function generateSyncCode() {
    return Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => _SYNC_ALPHABET[byte & 31]).join('');
}

/** The code in typed or pasted text (spaces, dashes, a whole link), or null. */
function parseSyncCode(text) {
    const value = String(text ?? '').split(/#sync=/i).pop().replace(/[\s-]/g, '').toUpperCase();
    return _SYNC_CODE_PATTERN.test(value) ? value : null;
}

function formatSyncCode(code) {
    return code.match(/.{1,4}/g).join('-');
}

// ============================================
// MERGING
// ============================================
/** JSON with sorted keys, so equal content gives equal text. */
function _stableText(value) {
    if (Array.isArray(value)) return `[${value.map(_stableText).join(',')}]`;
    if (value && typeof value === 'object') {
        return `{${Object.keys(value).filter(key => value[key] !== undefined).sort()
            .map(key => `${JSON.stringify(key)}:${_stableText(value[key])}`).join(',')}}`;
    }
    return JSON.stringify(value) ?? 'null';
}

function _hash(value) {
    const text = _stableText(value);
    let a = 0x811c9dc5, b = 0x01000193;
    for (let i = 0; i < text.length; i++) {
        a = Math.imul(a ^ text.charCodeAt(i), 0x01000193);
        b = Math.imul(b ^ text.charCodeAt(i), 0x5bd1e995);
    }
    return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
}

/** Fingerprint of an item's content; when it was touched does not count. */
function _contentHash(item) {
    const { createdAt, updatedAt, ...content } = item;
    return _hash(content);
}

// An icon is compared field by field. `path` stands for the drawing, coloured
// areas included: `shapes` can move by a hundredth each time it is saved, so it
// goes wherever the drawing goes.
const _ICON_FIELDS = ['path', 'name', 'group', 'tags', 'archived', 'published'];

function _drawing(icon) {
    return icon.colors ? [icon.path, icon.colors] : icon.path;
}

function _iconHash(icon) {
    return _ICON_FIELDS.map(field => _hash((field === 'path' ? _drawing(icon) : icon[field]) ?? null).slice(0, 8)).join('.');
}

// Search words for library icons are merged like any other list of items.
function _wordItems(iconTags) {
    return Object.keys(iconTags).sort().map(filename => ({ filename, words: iconTags[filename] }));
}

/** What is kept as the last common state: [[id, hash]] in order. */
function syncFingerprint({ tags, icons, iconTags }) {
    return {
        tags: tags.map(tag => [tag.id, _contentHash(tag)]),
        icons: icons.map(icon => [icon.filename, _iconHash(icon)]),
        iconTags: _wordItems(iconTags).map(item => [item.filename, _contentHash(item)])
    };
}

/**
 * Order of the merged list. The server's order wins unless only this device
 * moved things; what the other side added goes after its neighbour there.
 */
function _mergeOrder(base, local, remote, kept) {
    const movedFrom = list => {
        const inList = new Set(list);
        const before = base.filter(id => inList.has(id));
        const known = new Set(before);
        return list.filter(id => known.has(id)).join('\n') !== before.join('\n');
    };
    const [primary, secondary] = movedFrom(local) && !movedFrom(remote) ? [local, remote] : [remote, local];
    const order = primary.filter(id => kept.has(id));
    const placed = new Set(order);
    let previous = null;
    for (const id of secondary) {
        if (!kept.has(id)) continue;
        if (!placed.has(id)) {
            order.splice(previous === null ? 0 : order.indexOf(previous) + 1, 0, id);
            placed.add(id);
        }
        previous = id;
    }
    return order;
}

/**
 * Three-way merge of one list. A change beats no change, a deletion beats only
 * no change, and `both(local, remote)` settles items changed on both sides.
 */
function _mergeList(baseEntries, local, remote, keyOf, both, hashOf = _contentHash) {
    const base = new Map(baseEntries);
    const mine = new Map(local.map(item => [keyOf(item), item]));
    const theirs = new Map(remote.map(item => [keyOf(item), item]));
    const kept = new Map();
    for (const id of new Set([...theirs.keys(), ...mine.keys()])) {
        const l = mine.get(id), r = theirs.get(id), b = base.get(id);
        if (l && r) {
            const lh = hashOf(l), rh = hashOf(r);
            if (lh === rh || rh === b) kept.set(id, l);
            else if (lh === b) kept.set(id, r);
            else kept.set(id, both(l, r, id, b));
        } else {
            const only = l || r;
            if (b === undefined || hashOf(only) !== b) kept.set(id, only);
        }
    }
    const order = _mergeOrder(baseEntries.map(([id]) => id), [...mine.keys()], [...theirs.keys()], kept);
    return order.map(id => kept.get(id));
}

/**
 * An icon changed on both sides, settled field by field against `base`. If both
 * redrew it, the server's keeps the filename and this device's becomes a copy.
 */
function _mergeIcon(base, mine, theirs, copies) {
    const was = base ? base.split('.') : [];
    const here = _iconHash(mine).split('.'), there = _iconHash(theirs).split('.');
    const redrawn = here[0] !== there[0] && here[0] !== was[0] && there[0] !== was[0];
    const icon = {};
    _ICON_FIELDS.forEach((field, i) => {
        let from = here[i] === was[i] && there[i] !== was[i] ? theirs : mine;
        if (redrawn) from = theirs;
        const bothChanged = here[i] !== there[i] && here[i] !== was[i] && there[i] !== was[i];
        let value = from[field];
        if (bothChanged && field === 'tags') value = normalizeIconTags([...(mine.tags || []), ...(theirs.tags || [])]);
        // Hidden only when both sides hide it, and having published is never forgotten.
        if (bothChanged && field === 'archived') value = undefined;
        if (bothChanged && field === 'published') value = from.published || mine.published || theirs.published;
        if (field === 'path') Object.assign(icon, { filename: from.filename, createdAt: from.createdAt, updatedAt: from.updatedAt, shapes: from.shapes, colors: from.colors });
        if (value !== undefined && !(field === 'tags' && !value.length)) icon[field] = value;
    });
    if (!icon.shapes) delete icon.shapes;
    if (!icon.colors) delete icon.colors;
    if (redrawn) {
        const { published, archived, ...drawing } = mine;
        const copy = { ...drawing, filename: `my_c${_hash(_drawing(mine))}.svg`, name: cutText(`${mine.name} (copy)`, 60) };
        if (published && published.id !== icon.published?.id) copy.published = published;
        copies.push([icon.filename, copy]);
    }
    return icon;
}

/**
 * local and remote: {tags, icons, iconTags}. base: a syncFingerprint() or null
 * for no common history, which only ever adds. `editingId` is the label open in
 * the workbench: it is left alone here until the workbench moves on.
 * Returns what this device should hold, what the server should, and whether
 * a change to the open label is still waiting.
 */
function mergeSync(base, local, remote, { editingId = null } = {}) {
    const common = base || { tags: [], icons: [], iconTags: [] };
    const byId = new Map([...remote.tags, ...local.tags].map(tag => [tag.id, tag]));
    const copies = [];
    // Both versions of a label are kept. The copy's id comes from its content,
    // so doing this twice does not make two copies.
    const keepBoth = (l, r, id) => {
        const [stays, moves] = id === editingId ? [l, r] : [r, l];
        const content = tag => _contentHash({ ...tag, id: undefined });
        const hash = content(moves);
        let copyId = `${id.slice(0, 90)}-c${hash}`;
        while (byId.has(copyId) && content(byId.get(copyId)) !== hash) copyId += 'x';
        copies.push([id, { ...moves, id: copyId }]);
        return stays;
    };
    const tags = _mergeList(common.tags, local.tags, remote.tags, tag => tag.id, keepBoth);
    for (const [after, copy] of copies) {
        if (!tags.some(tag => tag.id === copy.id)) tags.splice(tags.findIndex(tag => tag.id === after) + 1, 0, copy);
    }

    const redrawn = [];
    const icons = _mergeList(common.icons, local.icons, remote.icons, icon => icon.filename,
        (l, r, id, b) => _mergeIcon(b, l, r, redrawn), _iconHash);
    const copiedIcons = [];
    for (const [after, copy] of redrawn) {
        if (icons.some(icon => icon.filename === copy.filename)) continue;
        icons.splice(icons.findIndex(icon => icon.filename === after) + 1, 0, copy);
        copiedIcons.push(copy.name);
    }
    // A label that survived keeps its icon, even if the other side deleted it.
    const have = new Set(icons.map(icon => icon.filename));
    const spare = new Map([...remote.icons, ...local.icons].map(icon => [icon.filename, icon]));
    for (const tag of tags) {
        for (const cell of getCells(tag)) {
            for (const icon of cell.icons) {
                if (!icon || have.has(icon.filename) || !spare.has(icon.filename)) continue;
                icons.push({ ...spare.get(icon.filename), archived: true });
                have.add(icon.filename);
            }
        }
    }

    const words = _mergeList(common.iconTags, _wordItems(local.iconTags), _wordItems(remote.iconTags), item => item.filename,
        (l, r) => ({ filename: l.filename, words: normalizeIconTags([...l.words, ...r.words]) }));
    const iconTags = Object.fromEntries(words.map(item => [item.filename, item.words]));

    const upload = { tags, icons, iconTags };
    const result = { local: upload, upload, held: null, copiedIcons };
    const open = editingId && local.tags.find(tag => tag.id === editingId);
    const settled = open && tags.find(tag => tag.id === editingId);
    if (open && (!settled || _contentHash(settled) !== _contentHash(open))) {
        const kept = settled ? tags.map(tag => (tag.id === editingId ? open : tag)) : [...tags];
        if (!settled) kept.splice(Math.min(local.tags.indexOf(open), kept.length), 0, open);
        result.local = { tags: kept, icons, iconTags };
        result.held = editingId;
    }
    return result;
}

/** Downloaded data, checked like an import. What cannot be read is set aside, untouched. */
function readSyncData(data) {
    const read = (list, key, normalize) => {
        const good = [], bad = [], seen = new Set();
        for (const raw of Array.isArray(list) ? list : []) {
            try {
                if (typeof raw?.[key] !== 'string' || seen.has(raw[key])) throw new Error('No usable name.');
                const item = normalize(raw);
                seen.add(item[key]);
                good.push(item);
            } catch (error) {
                bad.push(raw);
            }
        }
        return { good, bad, badKeys: new Set(bad.map(raw => raw?.[key]).filter(id => typeof id === 'string' && !seen.has(id))) };
    };
    const words = (Array.isArray(data?.icon_tags) ? data.icon_tags : []).map(item => [item?.filename, item?.tags]);
    return {
        tags: read(data?.tags, 'id', normalizeTag),
        icons: read(data?.icons, 'filename', normalizeMyIcon),
        iconTags: normalizeIconTagMap(Object.fromEntries(words))
    };
}

// ============================================
// THIS DEVICE
// ============================================
let _syncTimer = null;
let _syncRunning = null;
let _syncAgain = false;
let _syncRetryAt = 0;
let _syncFailures = 0;
let _syncStatus = '';  // '', 'busy', 'ok', 'offline', 'problem', 'large', 'gone'
let _syncProblem = '';
let _syncWarned = 0;

function _syncMeta() {
    try {
        const meta = JSON.parse(localStorage.getItem(SYNC_STORAGE_KEY) || 'null');
        return meta && _SYNC_CODE_PATTERN.test(meta.code) ? meta : null;
    } catch (error) {
        return null;
    }
}

function _saveSyncMeta(meta) {
    try {
        if (meta) {
            localStorage.setItem(SYNC_STORAGE_KEY, JSON.stringify(meta));
            localStorage.removeItem(SYNC_GONE_KEY);
        } else localStorage.removeItem(SYNC_STORAGE_KEY);
        return true;
    } catch (error) {
        return false;
    }
}

function _newSyncMeta(code, onServer) {
    return { code, onServer, revision: 0, epoch: null, base: null, again: false };
}

/** What is saved here now, including what another tab has just saved. */
function _readDevice() {
    refreshFromStorage();
    if (isStorageUnreadable()) throw new Error('Some labels or icons saved on this device cannot be read, so nothing is synced. Download them, then import a backup or remove them.');
    return { tags: state.tags, icons: state.icons, iconTags: state.iconTags };
}

function _sameSync(a, b) {
    return Boolean(a && b) && _stableText(a) === _stableText(b);
}

/** One safety copy, kept before another device's changes replace anything here. Null when it did not fit. */
function _keepSafetyCopy() {
    try {
        const copy = { time: Date.now(), text: JSON.stringify(buildBackup()) };
        localStorage.setItem(SYNC_BACKUP_KEY, JSON.stringify(copy));
        return copy;
    } catch (error) {
        return null;
    }
}

function _safetyCopy() {
    try {
        const copy = JSON.parse(localStorage.getItem(SYNC_BACKUP_KEY) || 'null');
        return copy && Number.isFinite(copy.time) && typeof copy.text === 'string' ? copy : null;
    } catch (error) {
        return null;
    }
}

/**
 * Bring back the labels and icons of a safety copy that are missing now, and
 * nothing else. `removed` narrows it to what one sync took away, and holds
 * those icons with what a copy leaves out, such as having been published.
 */
function restoreSyncCopy(copy = _safetyCopy(), removed = null) {
    if (!copy) return false;
    try {
        const { tags, icons } = readBackup(copy.text);
        refreshFromStorage();
        const missing = (saved, current, key) => {
            const known = new Set(current.map(item => item[key]));
            return saved.filter(item => !known.has(item[key]) && (!removed || removed.ids.has(item[key])));
        };
        const originals = new Map((removed?.icons || []).map(icon => [icon.filename, icon]));
        const lostIcons = missing(icons, state.icons, 'filename').map(icon => originals.get(icon.filename) || icon);
        const lostTags = missing(tags, state.tags, 'id');
        if (lostIcons.length && !commitIcons([...state.icons, ...lostIcons])) return false;
        if (!lostTags.length) {
            showNotice(lostIcons.length ? 'The missing icons are back.' : 'Nothing from the safety copy is missing.', 'success');
        } else if (commitTags(applyChange(tags.filter(tag => !lostTags.includes(tag)), tags, state.tags, 'id'))) {
            offerUndo(`${plural(lostTags.length, 'label')} brought back.`);
        } else return false;
        return true;
    } catch (error) {
        showNotice(`The safety copy could not be read. ${error.message}`, 'error');
        return false;
    }
}

/** At most `limit` items: all that side already has, then new ones, urgent ones first. */
function _fit(list, already, keyOf, limit, urgent = () => false) {
    if (list.length <= limit) return list;
    const has = new Set(already.map(keyOf));
    let room = limit - list.filter(item => has.has(keyOf(item))).length;
    for (const item of [...list].sort((a, b) => urgent(b) - urgent(a))) {
        if (room > 0 && !has.has(keyOf(item))) {
            has.add(keyOf(item));
            room--;
        }
    }
    return list.filter(item => has.has(keyOf(item)));
}

/** The merge result cut to what each side can take, and a sentence about what was left where it is. */
function _fitToLimits(result, device, server, bad) {
    const used = new Set(result.upload.tags.flatMap(tag => getCells(tag).flatMap(cell => cell.icons.map(icon => icon?.filename))));
    const inUse = icon => used.has(icon.filename);
    const byFile = item => item.filename;
    const words = items => Object.fromEntries(items.map(item => [item.filename, item.words]));
    const side = (from, have, labels, icons) => ({
        tags: _fit(from.tags, have.tags, tag => tag.id, labels),
        icons: _fit(from.icons, have.icons, byFile, icons, inUse),
        iconTags: words(_fit(_wordItems(from.iconTags), _wordItems(have.iconTags), byFile, SYNC_MAX_WORDS))
    });
    const local = side(result.local, device, Infinity, MAX_MY_ICONS - bad.deviceIcons);
    const upload = side(result.upload, server, SYNC_MAX_LABELS - bad.tags, MAX_MY_ICONS - bad.icons);
    const short = kind => local[kind].length < result.local[kind].length || upload[kind].length < result.upload[kind].length;
    const limits = [short('tags') && `${SYNC_MAX_LABELS} labels`, short('icons') && `${MAX_MY_ICONS} icons of your own`].filter(Boolean);
    const over = limits.length
        ? `Sync keeps at most ${limits.join(' and ')}. The rest stays only where it is now. Delete some you no longer need to sync everything.` : '';
    return { local, upload, over };
}

/** Only what both sides hold counts as common, so nothing left out ever reads as deleted. */
function _shared(fingerprint, local) {
    return Object.fromEntries(Object.entries(fingerprint).map(([kind, entries]) => {
        const here = new Set(local[kind].map(([id]) => id));
        return [kind, entries.filter(([id]) => here.has(id))];
    }));
}

/**
 * Merge downloaded data into this device. Returns what the server should now
 * hold. Starts over if another tab saved while merging.
 */
function _applyRemote(meta, remote) {
    const device = _readDevice();
    const theirs = readSyncData(remote.data);
    const sameHistory = meta.base && remote.revision > 0 && remote.epoch === meta.epoch && remote.revision >= meta.revision;
    const base = sameHistory ? meta.base : null;
    // Items the server holds but we cannot read stay as they are on both sides.
    const readable = {
        tags: device.tags.filter(tag => !theirs.tags.badKeys.has(tag.id)),
        icons: device.icons.filter(icon => !theirs.icons.badKeys.has(icon.filename)),
        iconTags: device.iconTags
    };
    const server = { tags: theirs.tags.good, icons: theirs.icons.good, iconTags: theirs.iconTags };
    const editingId = typeof getEditingId === 'function' ? getEditingId() : null;
    const result = mergeSync(base, readable, server, { editingId });

    const onlyHere = icon => theirs.icons.badKeys.has(icon.filename);
    const fitted = _fitToLimits(result, readable, server,
        { tags: theirs.tags.bad.length, icons: theirs.icons.bad.length, deviceIcons: device.icons.filter(onlyHere).length });
    if (refreshFromStorage()) return _applyRemote(meta, remote);

    const local = {
        tags: [...fitted.local.tags, ...device.tags.filter(tag => theirs.tags.badKeys.has(tag.id))],
        icons: [...fitted.local.icons, ...device.icons.filter(onlyHere)],
        iconTags: fitted.local.iconTags
    };
    const before = syncFingerprint(device);
    const after = syncFingerprint(local);
    const next = new Map(after.tags);
    const lost = before.tags.filter(([id, hash]) => next.get(id) !== hash);
    const removedTags = before.tags.filter(([id]) => !next.has(id)).map(([id]) => id);
    const kept = new Set(local.icons.map(icon => icon.filename));
    const removedIcons = device.icons.filter(icon => !kept.has(icon.filename));
    const copy = lost.length || removedIcons.length ? _keepSafetyCopy() : null;

    const fail = () => { throw new Error('The synced labels could not be saved on this device.'); };
    if (!_sameSync(before.icons, after.icons) && !commitIcons(local.icons)) fail();
    if (!_sameSync(before.iconTags, after.iconTags) && !commitIconTags(local.iconTags)) fail();
    if (!_sameSync(before.tags, after.tags)) {
        // Unchanged labels keep their object, so their pictures are not redrawn.
        const current = new Map(state.tags.map(tag => [tag.id, tag]));
        const hashes = new Map(before.tags);
        if (!commitTags(local.tags.map(tag => (hashes.get(tag.id) === next.get(tag.id) && current.get(tag.id)) || tag))) fail();
    }
    for (const name of result.copiedIcons) showNotice(`An icon was drawn differently on two devices. Both are kept, one as “${name}”.`, 'info');
    if (removedTags.length) {
        const removed = { ids: new Set([...removedTags, ...removedIcons.map(icon => icon.filename)]), icons: removedIcons };
        showNotice(`${plural(removedTags.length, 'label')} removed on another device.`, 'info',
            copy ? { label: 'Undo', run: () => restoreSyncCopy(copy, removed) } : undefined);
    }
    if (fitted.over && fitted.over !== meta.over) showNotice(fitted.over, 'error');

    const unreadable = theirs.tags.bad.length + theirs.icons.bad.length;
    if (unreadable && unreadable !== _syncWarned) {
        showNotice(`${unreadable === 1 ? '1 synced item' : `${unreadable} synced items`} could not be read. It stays on the server.`, 'error');
    }
    _syncWarned = unreadable;

    // From here on this device has seen the server's version.
    const seen = _heldBase(_shared(syncFingerprint(server), after), meta.base, result.held);
    Object.assign(meta, { base: seen, revision: remote.revision, epoch: remote.epoch, again: Boolean(result.held), over: fitted.over });
    const upload = fitted.upload;
    return {
        held: result.held,
        changed: !_sameSync(syncFingerprint(upload), syncFingerprint(server)),
        fingerprint: _heldBase(_shared(syncFingerprint(upload), after), seen, result.held),
        data: {
            tags: [...upload.tags, ...theirs.tags.bad],
            icons: [...upload.icons, ...theirs.icons.bad],
            icon_tags: Object.entries(upload.iconTags).map(([filename, tags]) => ({ filename, tags }))
        }
    };
}

/** A change still waiting for the open label must look like a change next time. */
function _heldBase(fingerprint, previous, held) {
    if (!held) return fingerprint;
    const tags = fingerprint.tags.filter(([id]) => id !== held);
    const at = previous ? previous.tags.findIndex(([id]) => id === held) : -1;
    if (at >= 0) tags.splice(at, 0, previous.tags[at]);
    return { ...fingerprint, tags };
}

function _syncRequest(code, options = {}, query = '') {
    return _communityApi(`/api/sync${query}`, { ...options, headers: { 'X-Sync-Code': code } });
}

/** Run `work` while no other tab does. Plain http has no browser locks, hence the lease. */
async function _withSyncLock(work) {
    if (navigator.locks) return navigator.locks.request('infinitygrid-sync', work);
    const owner = generateId();
    const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
    const holder = () => {
        try { return JSON.parse(localStorage.getItem(SYNC_LEASE_KEY)) || {}; } catch (error) { return {}; }
    };
    const take = () => {
        try { localStorage.setItem(SYNC_LEASE_KEY, JSON.stringify({ owner, until: Date.now() + SYNC_LEASE_MS })); } catch (error) { /* a full disk must not stop syncing */ }
    };
    for (;;) {
        const { owner: other, until } = holder();
        if (!other || !(until > Date.now())) {
            take();
            // Another tab may have written at the same moment: the last one wins.
            await pause(10);
            if ((holder().owner || owner) === owner) break;
        }
        await pause(50);
    }
    const renew = setInterval(take, SYNC_LEASE_MS / 3);
    try {
        return await work();
    } finally {
        clearInterval(renew);
        if (holder().owner === owner) localStorage.removeItem(SYNC_LEASE_KEY);
    }
}

/** One full exchange with the server. */
function _exchange() {
    return _withSyncLock(_exchangeNow);
}

async function _exchangeNow() {
    let meta = _syncMeta();
    if (!meta) return;
    const { code } = meta;
    const clean = meta.base && !meta.again && !meta.over && _sameSync(syncFingerprint(_readDevice()), meta.base);
    let remote;
    try {
        remote = await _syncRequest(code, {}, clean ? `?since=${meta.revision}` : '');
        if (remote.unchanged && remote.epoch !== meta.epoch) remote = await _syncRequest(code);
    } catch (error) {
        if (error.status !== 404) throw error;
        if (meta.onServer) return _markGone(code);
        remote = { revision: 0, epoch: null, data: null };
    }
    let askedAgain = false;
    for (let attempt = 0; attempt < 5; attempt++) {
        meta = _syncMeta();
        if (meta?.code !== code || remote.unchanged) return;
        // Another tab got further while this answer was on its way.
        if (!askedAgain && remote.epoch === meta.epoch && remote.revision < meta.revision) {
            askedAgain = true;
            remote = await _syncRequest(code);
            continue;
        }
        const update = _applyRemote(meta, remote);
        meta.onServer = meta.onServer || remote.revision > 0;
        _saveSyncMeta(meta);
        if (remote.revision > 0 && !update.changed) return;
        try {
            const saved = await _syncRequest(code, {
                method: 'PUT',
                body: { epoch: remote.epoch, base_revision: remote.revision, data: update.data }
            });
            const now = _syncMeta();
            if (now?.code !== code) return;
            const base = now.replaced === meta.replaced ? update.fingerprint : null;
            _saveSyncMeta({ ...meta, onServer: true, base, replaced: now.replaced, revision: saved.revision, epoch: saved.epoch });
            return;
        } catch (error) {
            if (error.status === 410) return _markGone(code);
            if (error.status !== 409 || !error.data?.data) throw error;
            remote = error.data;
        }
    }
    throw new Error('Another device keeps changing the collection.');
}

function _syncGone() {
    return localStorage.getItem(SYNC_GONE_KEY) !== null;
}

/** The server no longer has it. That never deletes anything here. */
function _markGone(code) {
    if (_syncMeta()?.code !== code) return;
    _saveSyncMeta(null);
    try { localStorage.setItem(SYNC_GONE_KEY, 'yes'); } catch (error) { /* the notice still says it */ }
    showNotice('Syncing stopped: the copy on the server is gone. Your labels are all still here.', 'error', { label: 'Sync again', run: openSync });
}

// What is missing after giving up unreadable data was not deleted on purpose.
onStoreChange(kind => {
    if (kind !== 'replaced') return;
    const meta = _syncMeta();
    if (meta) _saveSyncMeta({ ...meta, base: null, replaced: generateId() });
});

function scheduleSync(delay = SYNC_PUSH_DELAY) {
    if (!_syncMeta()) return;
    clearTimeout(_syncTimer);
    _syncTimer = setTimeout(syncNow, Math.max(delay, _syncRetryAt - Date.now()));
}

/** Sync once. Never rejects; the outcome is shown as the status. */
function syncNow() {
    if (_syncRunning) {
        _syncAgain = true;
        return _syncRunning;
    }
    const meta = _syncMeta();
    if (!meta) return Promise.resolve();
    _setSyncStatus('busy');
    _syncRunning = _exchange().then(() => {
        _syncFailures = 0;
        _syncRetryAt = 0;
        const over = _syncMeta()?.over;
        if (over) _syncProblem = over;
        _setSyncStatus(_syncGone() ? 'gone' : over ? 'large' : 'ok');
    }, error => {
        console.warn('Sync failed:', error.message);
        _syncProblem = error.message;
        if (isStorageUnreadable()) return _setSyncStatus('unreadable');
        // Trying again cannot help with these; the next change tries anyway.
        if (error.status === 413 || error.status === 422) {
            const limit = error.status === 413 ? '512 KB for one code, packed' : `${SYNC_MAX_LABELS} labels and ${MAX_MY_ICONS} icons of your own`;
            _syncProblem = `The server did not take your changes. It keeps at most ${limit}. Delete icons or labels you no longer need. Changes from other devices still arrive.`;
            return _setSyncStatus('large');
        }
        const backoff = Math.min(SYNC_MAX_WAIT, 5000 * 2 ** _syncFailures++);
        const wait = Math.max(backoff, (error.retryAfter || 0) * 1000);
        _syncRetryAt = Date.now() + wait;
        _setSyncStatus(error.status === 0 ? 'offline' : 'problem');
        _syncAgain = true;
    }).finally(() => {
        _syncRunning = null;
        if (_syncAgain) {
            _syncAgain = false;
            scheduleSync();
        }
    });
    return _syncRunning;
}

// ============================================
// SCREEN
// ============================================
const _SYNC_STATUS_TEXT = {
    '': 'Sync on', busy: 'Syncing', ok: 'Synced', offline: 'Offline, will retry',
    problem: 'Sync problem, will retry', large: 'Not all synced', unreadable: 'Not syncing', gone: 'Sync stopped'
};
const _syncDialogListeners = new Set();

function _setSyncStatus(status) {
    _syncStatus = status;
    _showSyncStatus();
    for (const listener of _syncDialogListeners) listener();
}

/** A quiet button in the top bar, only while syncing is on. */
function _showSyncStatus() {
    const host = document.getElementById('topbarEnd');
    if (!host) return;
    const meta = _syncMeta();
    let button = document.getElementById('syncStatus');
    if (!meta && !_syncGone()) { button?.remove(); return; }
    if (!button) {
        button = document.createElement('button');
        button.type = 'button';
        button.id = 'syncStatus';
        button.className = 'btn btn-sm btn-ghost community-sync';
        button.addEventListener('click', openSync);
        host.appendChild(button);
    }
    const status = meta ? _syncStatus : 'gone';
    const text = _SYNC_STATUS_TEXT[status];
    button.dataset.status = status;
    button.setAttribute('aria-label', `Device sync: ${text}`);
    button.title = text;
    button.innerHTML = `${uiIcon('sync')}<span>${text}</span>`;
}

function openSync() {
    const dialog = openDialog({
        title: 'Sync your devices',
        className: 'dialog-small',
        body: '<div class="stack" data-sync></div>'
    });
    const root = dialog.body.querySelector('[data-sync]');
    let joining = false, shownStatus = null;

    const restore = () => (_safetyCopy()
        ? '<button type="button" class="btn btn-ghost btn-sm" data-action="restore">Restore the labels from before the last sync</button>' : '');
    const intro = '<p>Your labels and icons stay the same on your computer and phone. Anyone who has the code can see and change them, so keep it to yourself.</p>';

    const draw = () => {
        const meta = _syncMeta();
        if (getCommunity().sync === false && _communityLoadedAt && !meta) {
            root.innerHTML = '<p>This site does not offer syncing. Use a backup file to move your labels to another device.</p>';
        } else if (joining) {
            root.innerHTML = `<form class="stack" novalidate>
                <div class="field"><label for="syncCode">Code or link from your other device</label>
                    <input type="text" id="syncCode" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="XXXX-XXXX-…"></div>
                <p class="hint">The labels here and the ones under that code are combined. Nothing is deleted.</p>
                <p class="meta" role="status" data-status></p>
                <div class="row row-between"><button type="button" class="btn btn-ghost" data-action="back">Back</button>
                    <button type="submit" class="btn btn-primary">Connect</button></div>
            </form>`;
            root.querySelector('input').focus();
        } else if (!meta && !_syncGone()) {
            root.innerHTML = `${intro}
                <button type="button" class="btn btn-primary btn-lg" data-action="start">Start on this device</button>
                <button type="button" class="btn" data-action="join">Use a code from another device</button>
                ${restore()}`;
        } else if (!meta) {
            root.innerHTML = `<p>The copy on the server no longer exists. Your labels are all still here.</p>
                <button type="button" class="btn btn-primary" data-action="start">Start again with a new code</button>
                <button type="button" class="btn" data-action="stop">Stop syncing on this device</button>
                ${restore()}`;
        } else {
            const trouble = ['offline', 'problem', 'large', 'unreadable'].includes(_syncStatus);
            root.innerHTML = `
                <p role="status"><span class="badge ${_syncStatus === 'ok' ? 'badge-ok' : trouble ? 'badge-warn' : ''}">${_SYNC_STATUS_TEXT[_syncStatus]}</span></p>
                ${trouble ? `<p class="is-error">${escapeHtml(_syncProblem)}</p>` : ''}
                <p>On your other device, open this link or type this code. Anyone who has it can see and change your labels.</p>
                <code class="community-code">${formatSyncCode(meta.code).split('-').map(group => `<span>${group}</span>`).join('')}</code>
                <div class="row">
                    <button type="button" class="btn btn-primary" data-action="copyLink">Copy link</button>
                    <button type="button" class="btn" data-action="copyCode">${uiIcon('copy')}Copy code</button>
                </div>
                <div class="community-sync-more">
                    <button type="button" class="btn btn-ghost btn-sm" data-action="stop">Stop syncing on this device</button>
                    <button type="button" class="btn btn-ghost btn-sm" data-action="erase">Delete the copy on the server</button>
                    ${restore()}
                </div>`;
        }
        shownStatus = _syncStatus;
    };

    const copy = async text => {
        const copied = await copyText(text);
        showNotice(copied ? 'Copied.' : 'Copying did not work. Select the code and copy it.', copied ? 'success' : 'error');
    };
    const stop = message => {
        clearTimeout(_syncTimer);
        _saveSyncMeta(null);
        localStorage.removeItem(SYNC_GONE_KEY);
        _setSyncStatus('');
        showNotice(message, 'success');
    };
    onAction(root, {
        start: () => {
            _saveSyncMeta(_newSyncMeta(generateSyncCode(), false));
            _syncRetryAt = 0;
            syncNow();
            draw();
        },
        join: () => { joining = true; draw(); },
        back: () => { joining = false; draw(); },
        copyCode: () => copy(formatSyncCode(_syncMeta().code)),
        copyLink: () => copy(`${location.origin}/#sync=${_syncMeta().code}`),
        stop: () => { stop('Syncing is off on this device. Your labels stay.'); draw(); },
        erase: async button => {
            if (!_armed(button, 'Press again to delete it')) return;
            try {
                await _syncRequest(_syncMeta().code, { method: 'DELETE' });
            } catch (error) {
                if (error.status !== 404) return showNotice(error.message, 'error');
            }
            stop('The copy on the server is deleted. Your labels stay on this device.');
            draw();
        },
        restore: () => { if (restoreSyncCopy()) dialog.close(); }
    });
    root.addEventListener('submit', async event => {
        event.preventDefault();
        const status = root.querySelector('[data-status]');
        const code = parseSyncCode(root.querySelector('input').value);
        if (!code) return _showProblem(status, 'That is not a complete code. It has 32 letters and numbers.');
        const button = root.querySelector('[type="submit"]');
        _withButton(button, status, async () => {
            await joinSync(code);
            joining = false;
            draw();
        });
    });
    const listener = () => { if (!joining && _syncStatus !== shownStatus) draw(); };
    _syncDialogListeners.add(listener);
    dialog.closed.then(() => _syncDialogListeners.delete(listener));
    draw();
}

/** Start syncing an existing collection. Throws when there is none under this code. */
async function joinSync(code) {
    try {
        await _syncRequest(code);
    } catch (error) {
        if (error.status === 404) throw new Error('Nothing is saved under this code. Check it and try again.');
        throw error;
    }
    if (!_saveSyncMeta(_newSyncMeta(code, true))) throw new Error('This device could not save the code.');
    _syncRetryAt = 0;
    await syncNow();
}

/** A #sync=CODE link: take the code out of the address bar at once, then ask. */
async function _readSyncLink() {
    const match = /^#sync=(.*)$/i.exec(location.hash || '');
    if (!match) return;
    history.replaceState(null, '', `${location.pathname}${location.search}#labels`);
    const code = parseSyncCode(match[1]);
    if (!code) return showNotice('That sync link is not complete.', 'error');
    if (_syncMeta()?.code === code) return openSync();
    const yes = await confirmDialog({
        title: 'Sync with this code?',
        message: 'The labels on this device are combined with the ones saved under the code, and anyone who has the code can see them. Only continue if the code is your own.',
        confirmLabel: 'Sync'
    });
    if (!yes) return;
    try {
        await joinSync(code);
        openSync();
    } catch (error) {
        showNotice(error.message, 'error');
    }
}

function initSync() {
    _showSyncStatus();
    onStoreChange(kind => {
        if (kind === 'settings') return;
        if (_syncRunning) _syncAgain = true;
        else scheduleSync();
    });
    const wake = () => { if (document.visibilityState !== 'hidden') scheduleSync(100); };
    window.addEventListener('focus', wake);
    window.addEventListener('online', () => { _syncRetryAt = 0; wake(); });
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('hashchange', _readSyncLink);
    setInterval(wake, SYNC_POLL_MS);
    _readSyncLink();
    scheduleSync(0);
}
