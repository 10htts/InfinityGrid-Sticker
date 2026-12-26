// ============================================
// ICON LIBRARY
// ============================================
// The catalog of every icon (built in, published, personal), the picker used
// by the workbench, and the Icons screen.

let ICONS_CATALOG = [];
/** Also holds icons that are no longer listed but still used on labels. */
let _iconsByFilename = new Map();
let _iconsRevision = 0;
let _iconsVocabulary = null;
let _iconsGroupOrder = null;

/** Published icons, filled in by community.js. */
let COMMUNITY_ICONS = [];

const COMMUNITY_ICON_FILENAME = /^community_[0-9a-f]{16}\.svg$/;
const RECENT_ICONS_KEY = 'infinitygrid_recent_icons';
const MAX_RECENT_ICONS = 8;
const ICONS_PAGE_SIZE = 120;
const ICONS_FEW = 24;
const _iconsCollator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

function formatDisplayName(name) {
    const words = String(name ?? '').replace(/\.svg$/i, '').replace(/[-_]+/g, ' ').trim();
    return words.charAt(0).toUpperCase() + words.slice(1);
}

// ============================================
// CATALOG
// ============================================
function _iconsCleanText(value, maxLength) {
    if (typeof value !== 'string') return '';
    return value.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim().replace(/\s+/g, ' ').slice(0, maxLength);
}

/** 'Category / Sub' spelled one way, so the same group is not listed twice. */
function _iconsGroupName(group, spellings) {
    const name = _iconsCleanText(group, 60).split('/').map(part => part.trim()).filter(Boolean)
        .slice(0, 2).map(part => part.charAt(0).toUpperCase() + part.slice(1)).join(' / ') || 'Other';
    const key = name.toLowerCase();
    if (!spellings.has(key)) spellings.set(key, name);
    return spellings.get(key);
}

function _iconsBuiltinInfo(filename) {
    if (Object.hasOwn(BUILTIN_ICON_INFO, filename)) return BUILTIN_ICON_INFO[filename];
    const parts = filename.replace(/\.svg$/i, '').split('_').filter(Boolean);
    const name = parts.length > 2 ? parts.slice(2) : parts.slice(-1);
    const group = parts.length > 2 ? parts.slice(0, 2) : parts.slice(0, -1);
    return { name: formatDisplayName(name.join(' ')), group: group.join(' / '), tags: [] };
}

function _iconsEntry({ filename, name, group, tags, source }, spellings) {
    const personal = Object.hasOwn(state.iconTags, filename) ? state.iconTags[filename] : [];
    const entry = {
        filename,
        displayName: name,
        group: _iconsGroupName(group, spellings),
        tags: [...new Set([...tags, ...personal])],
        source
    };
    const foldedTags = entry.tags.map(_iconsFold);
    // What the person typed in themselves is as trustworthy as a name.
    const trusted = source === 'community' ? personal.map(_iconsFold) : foldedTags;
    entry.index = {
        name: _iconsFold(name),
        nameHay: _iconsHaystack([name]),
        tags: foldedTags,
        tagHay: _iconsHaystack(entry.tags),
        trustedTags: trusted,
        trustedHay: _iconsHaystack(trusted),
        groupHay: _iconsHaystack([entry.group])
    };
    entry.searchText = [entry.index.nameHay, entry.index.tagHay, entry.index.groupHay].join(' ').trim();
    return entry;
}

function _iconsSharedEntries(spellings) {
    return (Array.isArray(COMMUNITY_ICONS) ? COMMUNITY_ICONS : []).flatMap(icon => {
        const filename = icon?.filename;
        const name = _iconsCleanText(icon?.name, 60);
        if (typeof filename !== 'string' || !COMMUNITY_ICON_FILENAME.test(filename) || !name) return [];
        return [_iconsEntry({ filename, name, group: icon.group, tags: normalizeIconTags(icon.tags), source: 'community' }, spellings)];
    });
}

function rebuildIconCatalog() {
    const spellings = new Map();
    const builtin = ICONS_FILES.map(filename => {
        const { name, group, tags } = _iconsBuiltinInfo(filename);
        return _iconsEntry({ filename, name, group, tags, source: 'builtin' }, spellings);
    });
    const mine = state.icons.map(icon => _iconsEntry({
        filename: icon.filename, name: icon.name, group: icon.group, tags: icon.tags || [], source: 'mine'
    }, spellings));
    const all = [...builtin, ...mine, ..._iconsSharedEntries(spellings)];

    // Your own published icon must not show up a second time as a shared one.
    const unlisted = new Set(state.icons.flatMap(icon => [
        icon.archived ? icon.filename : null,
        !icon.archived && icon.published ? `community_${icon.published.id}.svg` : null
    ]));
    _iconsByFilename = new Map();
    for (const entry of all) if (!_iconsByFilename.has(entry.filename)) _iconsByFilename.set(entry.filename, entry);
    ICONS_CATALOG = [..._iconsByFilename.values()]
        .filter(entry => !unlisted.has(entry.filename))
        .sort((a, b) => _iconsCompareGroups(a.group, b.group) || _iconsCollator.compare(a.displayName, b.displayName));
    ICONS_CATALOG.forEach((entry, position) => { entry.index.position = position; });
    _iconsVocabulary = null;
    _iconsRevision++;
}

/** Built-in groups in the order the names file lists them, then the rest. */
function _iconsCompareGroups(a, b) {
    _iconsGroupOrder ||= [...new Set(Object.values(BUILTIN_ICON_INFO).map(info => info.group))];
    const rank = group => {
        const index = _iconsGroupOrder.indexOf(group);
        return index < 0 ? _iconsGroupOrder.length : index;
    };
    return rank(a) - rank(b) || _iconsCollator.compare(a, b);
}

function getIconMetadata(filename) {
    return _iconsByFilename.get(filename) || null;
}

function getIconDisplayName(icon) {
    if (!icon) return '?';
    if (isGeneratedIcon(icon.filename) && typeof describeGeneratedIcon === 'function') return describeGeneratedIcon(icon.filename);
    return getIconMetadata(icon.filename)?.displayName || formatDisplayName(icon.name || icon.filename);
}

/** The colours of an icon besides the label's own, as #rrggbb. */
function getIconColors(filename) {
    const drawing = getLoadedDrawing(filename);
    if (drawing) return (drawing.colors || []).map(({ color }) => color);
    return COMMUNITY_ICONS.find(icon => icon.filename === filename)?.colors || [];
}

function getIconGroups() {
    const counts = new Map();
    for (const { group } of ICONS_CATALOG) counts.set(group, (counts.get(group) || 0) + 1);
    return [...counts].map(([group, count]) => ({ group, count }));
}

async function fetchIconsFromBackend() {
    try {
        const response = await fetch('/api/icons', { cache: 'no-store' });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        const version = String(data.version || Date.now());
        const files = (data.files || []).filter(file => /\.svg$/i.test(file) && file.includes('_'));
        const changed = version !== ICONS_CACHE_TOKEN || files.join() !== ICONS_FILES.join();
        if (changed) _iconSourceCache.clear();
        ICONS_CACHE_TOKEN = version;
        ICONS_FILES = files;
        rebuildIconCatalog();
        return { success: true, changed };
    } catch (error) {
        console.error('Failed to fetch icons:', error);
        return { success: false, changed: false };
    }
}

// ============================================
// SEARCH
// ============================================
/** Lower case, no accents, words separated by single spaces; '2.5' stays whole. */
function _iconsFold(text) {
    return String(text ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
        .replace(/(?<!\d)\.|\.(?!\d)/g, ' ')
        .replace(/[^\p{L}\p{N}.]+/gu, ' ').trim();
}

/** ' usb c port usbc cport ' so that word starts are found with includes(' x'). */
function _iconsHaystack(phrases) {
    const words = [];
    for (const phrase of phrases) {
        const parts = _iconsFold(phrase).split(' ');
        words.push(...parts);
        for (let i = 1; i < parts.length; i++) words.push(parts[i - 1] + parts[i]);
    }
    return ` ${words.join(' ')} `;
}

/** The word, and its singular when it looks like a plural. */
function _iconsForms(word) {
    if (word.length > 4 && word.endsWith('ies')) return [word, `${word.slice(0, -3)}y`];
    if (word.length > 4 && /(ch|sh|x|ss)es$/.test(word)) return [word, word.slice(0, -2)];
    if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) return [word, word.slice(0, -1)];
    return [word];
}

/** 'm3', 'm3x8', '5mm', '12': they narrow a search but rarely name an icon. */
function _iconsIsSize(word) {
    return /^(m\d+(\.\d+)?(x\d+(\.\d+)?)?|x\d+|\d+(\.\d+)?(mm|cm)?|\d+x\d+(x\d+)?(mm)?)$/.test(word);
}

function _iconsWordScore(index, forms) {
    let best = 0;
    for (const form of forms) {
        if (index.nameHay.includes(` ${form} `)) return 50;
        if (index.nameHay.includes(` ${form}`)) best = Math.max(best, 40);
        else if (index.tagHay.includes(` ${form} `)) best = Math.max(best, 30);
        else if (index.tagHay.includes(` ${form}`)) best = Math.max(best, 24);
        else if (index.groupHay.includes(` ${form}`)) best = Math.max(best, 10);
    }
    return best;
}

/** True when one letter added, dropped, changed or swapped turns a into b. */
function _iconsOneTypo(a, b) {
    if (Math.abs(a.length - b.length) > 1) return false;
    let i = 0;
    while (i < a.length && a[i] === b[i]) i++;
    if (a.length === b.length) {
        return a.slice(i + 1) === b.slice(i + 1) || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
    }
    return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}

function _iconsCloseWords(word) {
    _iconsVocabulary ||= [...new Set(ICONS_CATALOG.flatMap(entry => `${entry.index.nameHay}${entry.index.tagHay}`.split(' ')))]
        .filter(known => known.length >= 4);
    return _iconsVocabulary.filter(known => _iconsOneTypo(word, known) || _iconsOneTypo(word, known.slice(0, word.length)));
}

function _iconsInFilter(entry, { group, source } = {}) {
    return (!group || entry.group === group) && (!source || entry.source === source);
}

/** Every word must match; alternatives[i] lists the spellings accepted for word i. */
function _iconsRank(pool, query, required, alternatives, sizes) {
    const results = [];
    for (const entry of pool) {
        const { index } = entry;
        let total = 0;
        const matches = required.every((word, i) => {
            const score = _iconsWordScore(index, alternatives[i]);
            total += score;
            return score > 0;
        });
        if (!matches) continue;
        let score = total / required.length;
        if (index.name === query) score += 1000;
        else if (index.name.startsWith(`${query} `) || index.name.startsWith(query)) score += 500;
        else if (index.tags.includes(query)) score += 200;
        for (const size of sizes) if (_iconsWordScore(index, [size])) score += 5;
        results.push({ entry, score });
    }
    const order = { mine: 0, builtin: 1, community: 2 };
    return results.sort((a, b) => b.score - a.score ||
        order[a.entry.source] - order[b.entry.source] ||
        a.entry.displayName.length - b.entry.displayName.length ||
        a.entry.index.position - b.entry.index.position
    ).map(result => result.entry);
}

/** Matching icons, best first. Without words: everything, in group order. */
function searchIcons(query, filter = {}) {
    const pool = ICONS_CATALOG.filter(entry => _iconsInFilter(entry, filter));
    const folded = _iconsFold(query);
    if (!folded) return String(query ?? '').trim() ? [] : pool;
    const words = folded.split(' ');
    const named = words.filter(word => !_iconsIsSize(word));
    const required = named.length ? named : words;
    const sizes = named.length ? words.filter(_iconsIsSize) : [];
    const forms = required.map(_iconsForms);
    const found = _iconsRank(pool, folded, required, forms, sizes);
    if (found.length || !required.some(word => word.length >= 5)) return found;
    const loose = required.map((word, i) => word.length >= 5 ? [...forms[i], ..._iconsCloseWords(word)] : forms[i]);
    return _iconsRank(pool, folded, required, loose, sizes);
}

// ============================================
// SUGGESTIONS
// ============================================
const _iconsFillerWords = new Set(('a an and or for the with of in on to x mm cm misc assorted spare spares ' +
    'storage box bin parts part stuff new old').split(' '));
// These only count next to a word that says what the thing is.
const _iconsVagueWords = new Set(('head male female round square flat lock type drive pin long short wide plain ' +
    'set kit metal black white small large big micro mini plug cap wood wire power car light cell').split(' '));

/** How strongly typed words point at one icon, or 0 when not confidently. */
function _iconsSuggestionScore(entry, words, sentence, nameOnly) {
    const { index } = entry;
    const hay = nameOnly ? index.trustedHay : index.tagHay;
    const tags = nameOnly ? index.trustedTags : index.tags;
    let score = 0;
    let telling = false;
    for (const forms of words) {
        let points = 0;
        if (forms.some(form => index.nameHay.includes(` ${form} `))) points = 3;
        else if (forms.some(form => hay.includes(` ${form} `))) points = 2;
        else if (forms.some(form => form.length >= 4 && index.nameHay.includes(` ${form}`))) points = 1.5;
        else if (forms.some(form => form.length >= 4 && hay.includes(` ${form}`))) points = 1;
        score += points;
        if (points && !forms.some(form => _iconsVagueWords.has(form))) telling = true;
    }
    const nameWords = index.name.split(' ');
    const phrases = [...tags, ...nameWords.slice(1).map((word, i) => `${nameWords[i]} ${word}`)];
    if (phrases.some(phrase => phrase.includes(' ') && sentence.includes(` ${phrase} `))) {
        score += 3;
        telling = true;
    }
    return telling && score >= 1.5 ? score : 0;
}

/**
 * Icons for the text typed on a label, best first; empty unless confident.
 * A shared icon is offered for its name, not for the words its publisher chose,
 * until you have used it on a label.
 */
function suggestIcons(text, limit = 6) {
    const typed = _iconsFold(String(text ?? '').slice(0, 200)).split(' ').filter(Boolean);
    const words = typed.filter(word => word.length > 1 && !_iconsIsSize(word) && !_iconsFillerWords.has(word))
        .map(_iconsForms);
    if (!words.length) return [];
    const sentence = ` ${typed.join(' ')}  ${typed.map(word => _iconsForms(word).at(-1)).join(' ')} `;
    const used = new Set(state.tags.flatMap(tag => getCells(tag).flatMap(cell => cell.icons.map(icon => icon?.filename))));
    const trusted = [];
    const others = [];
    for (const entry of ICONS_CATALOG) {
        const unknown = entry.source === 'community' && !used.has(entry.filename);
        const score = _iconsSuggestionScore(entry, words, sentence, unknown);
        if (score) (unknown ? others : trusted).push({ entry, score });
    }
    const best = list => {
        list.sort((a, b) => b.score - a.score || a.entry.displayName.length - b.entry.displayName.length ||
            a.entry.index.position - b.entry.index.position);
        return list.filter(result => result.score >= list[0].score * 0.6).map(result => result.entry);
    };
    return [...best(trusted), ...best(others)].slice(0, limit);
}

// ============================================
// SHARED PIECES OF THE TWO SCREENS
// ============================================
function getRecentIcons() {
    try {
        const saved = JSON.parse(localStorage.getItem(RECENT_ICONS_KEY) || '[]');
        return Array.isArray(saved) ? saved.filter(name => typeof name === 'string').slice(0, MAX_RECENT_ICONS) : [];
    } catch (error) {
        return [];
    }
}

function _iconsRemember(filename) {
    const recent = [filename, ...getRecentIcons().filter(name => name !== filename)].slice(0, MAX_RECENT_ICONS);
    try { localStorage.setItem(RECENT_ICONS_KEY, JSON.stringify(recent)); } catch (error) { /* only a convenience */ }
}

function _iconsCommunity() {
    return (typeof getCommunity === 'function' && getCommunity()) || {};
}

/** Where one of your own icons stands: private, waiting or shared. */
function _iconsSharing(icon) {
    if (!icon.published) return { label: 'Only on this device', tone: '' };
    const listed = (_iconsCommunity().icons || []).some(item => item.id === icon.published.id);
    return listed ? { label: 'Shared with everyone', tone: 'badge-ok' } : { label: 'Waiting for approval', tone: 'badge-warn' };
}

function _iconsPictureHtml(filename) {
    const isLight = isLightOnWhite(getIconColors(filename));
    return `<span class="tile-picture${isLight ? ' is-light' : ''}"><img src="${escapeHtml(buildIconUrl(filename))}" alt="" loading="lazy" draggable="false"></span>`;
}

function _iconsTileHtml(entry, { pressed = null, note = '' } = {}) {
    return `<button type="button" class="tile icon-tile" data-action="pick" data-icon="${escapeHtml(entry.filename)}" title="${escapeHtml(entry.displayName)}"${pressed === null ? '' : ` aria-pressed="${pressed}"`}>
        ${_iconsPictureHtml(entry.filename)}<span class="icon-tile-name">${escapeHtml(entry.displayName)}</span>${note ? `<span class="icon-tile-note">${escapeHtml(note)}</span>` : ''}
    </button>`;
}

function _iconsNoMatchHtml(query) {
    return `<div class="empty icon-grid-full">
        <p>No icon matches “${escapeHtml(query.trim())}”.</p>
        <div class="row"><button type="button" class="btn btn-sm" data-action="draw">${uiIcon('edit')} Draw it</button>
        <button type="button" class="btn btn-sm btn-ghost" data-action="clear">Clear search</button></div>
    </div>`;
}

/**
 * Fill a grid a page at a time, so thousands of icons stay quick.
 * `root` is the element that scrolls, or null for the page. While the layout
 * lets the page scroll instead of `root`, a few rows and a button for the rest
 * keep what comes after the grid within reach.
 */
function _iconsPagedGrid(grid, root) {
    let items = [];
    let draw = () => '';
    let shown = 0;
    let observer = null;
    const sentinel = document.createElement('div');
    sentinel.className = 'icon-grid-full icon-grid-more';
    sentinel.innerHTML = '<button type="button" class="btn" hidden>Show more icons</button>';
    const more = sentinel.firstElementChild;
    const isFolded = () => Boolean(root && observer) && getComputedStyle(root).overflowY === 'visible';
    const fullRows = count => {
        const columns = getComputedStyle(grid).gridTemplateColumns.split(' ').length;
        return Math.ceil(count / columns) * columns;
    };

    function showMore(count = ICONS_PAGE_SIZE) {
        sentinel.insertAdjacentHTML('beforebegin', items.slice(shown, shown + count).map(draw).join(''));
        shown = Math.min(items.length, shown + count);
        if (!observer) return;
        // Observing again reports a sentinel that is still in sight.
        observer.unobserve(sentinel);
        const folded = isFolded();
        more.hidden = !folded || shown === items.length;
        if (!folded && shown < items.length) observer.observe(sentinel);
    }

    more?.addEventListener('click', () => {
        const next = grid.querySelectorAll('.tile').length;
        showMore();
        grid.querySelectorAll('.tile')[next]?.focus({ preventScroll: true });
    });

    /** Tab goes to one tile: the one of that icon, else the chosen one, else the first. */
    function markCurrent(icon) {
        const tiles = [...grid.querySelectorAll('.tile')];
        const current = tiles.find(tile => (tile.dataset.icon || '') === icon) || tiles.find(tile => tile.getAttribute('aria-pressed') === 'true') || tiles[0];
        tiles.forEach(tile => { tile.tabIndex = tile === current ? 0 : -1; });
        return current;
    }

    // A dialog gives the focus back to the tile it was opened from. When that
    // was redrawn meanwhile, the focus goes to the tile in its place.
    let opener = null; // the icon in focus, '' for another button, also while a dialog is open
    const isDialogOpen = () => Boolean(document.querySelector('dialog[open]'));
    const onDialogClose = () => {
        if (opener !== null && document.activeElement === document.body && !isDialogOpen()) markCurrent(opener)?.focus({ preventScroll: true });
    };
    grid.addEventListener('focusin', ({ target }) => { opener = target.dataset.icon || ''; });
    grid.addEventListener('focusout', () => { if (!isDialogOpen()) opener = null; });
    document.addEventListener('close', onDialogClose, true);

    if (typeof IntersectionObserver === 'function') {
        observer = new IntersectionObserver(entries => {
            if (entries.some(entry => entry.isIntersecting)) showMore();
        }, { root, rootMargin: '300px' });
    }
    return {
        isFolded,
        set(list, drawItem, { keepPlace = false } = {}) {
            const page = isFolded() ? fullRows(ICONS_FEW) : ICONS_PAGE_SIZE;
            const count = keepPlace ? Math.max(page, shown) : page;
            const scrollTop = keepPlace ? root?.scrollTop : 0;
            const focused = grid.contains(document.activeElement) ? document.activeElement.dataset.icon || '' : null;
            items = list;
            draw = drawItem;
            shown = 0;
            grid.replaceChildren(sentinel);
            showMore(observer ? count : items.length);
            if (root) root.scrollTop = scrollTop;
            const current = markCurrent(focused);
            if (focused !== null) current?.focus({ preventScroll: true });
        },
        destroy() {
            observer?.disconnect();
            document.removeEventListener('close', onDialogClose, true);
        }
    };
}

/** Arrow keys walk the tiles; Tab leaves the grid. */
function _iconsArrowKeys(grid, event) {
    const tile = event.target.closest?.('.tile');
    if (!tile || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    const tiles = [...grid.querySelectorAll('.tile')];
    const at = tiles.indexOf(tile);
    let next;
    if (event.key === 'Home') next = tiles[0];
    else if (event.key === 'End') next = tiles.at(-1);
    else if (event.key === 'ArrowLeft') next = tiles[at - 1];
    else if (event.key === 'ArrowRight') next = tiles[at + 1];
    else {
        // The nearest tile in the next row, whatever headings lie between.
        const down = event.key === 'ArrowDown';
        const others = (down ? tiles.slice(at + 1) : tiles.slice(0, at).reverse()).filter(other => other.offsetTop !== tile.offsetTop);
        const row = others.filter(other => other.offsetTop === others[0].offsetTop);
        next = row.sort((a, b) => Math.abs(a.offsetLeft - tile.offsetLeft) - Math.abs(b.offsetLeft - tile.offsetLeft))[0];
    }
    event.preventDefault();
    if (!next) return;
    tile.tabIndex = -1;
    next.tabIndex = 0;
    next.focus();
}

/** Chips for the groups; labels drop the category where that stays unambiguous. */
function _iconsGroupChips(groups) {
    const shortName = group => group.split(' / ').at(-1);
    return groups.map(({ group }) => {
        const short = shortName(group);
        const label = groups.filter(other => shortName(other.group) === short).length > 1 ? group : short;
        return { key: `group:${group}`, label, title: group };
    });
}

/** Redraw the chips only when the set changes, so the row keeps its scroll position. */
function _iconsRenderChips(row, chips, active) {
    const signature = JSON.stringify(chips);
    if (row.dataset.chips === undefined) scrollRowSideways(row);
    if (row.dataset.chips !== signature) {
        row.dataset.chips = signature;
        row.innerHTML = chips.map(chip =>
            `<button type="button" class="chip" data-action="group" data-key="${escapeHtml(chip.key)}" title="${escapeHtml(chip.title || '')}">${escapeHtml(chip.label)}</button>`).join('');
    }
    for (const button of row.querySelectorAll('.chip')) button.setAttribute('aria-pressed', String(button.dataset.key === active));
}

// ============================================
// PICKER
// ============================================
function _iconsPickerItems({ query, group }, suggested) {
    const tile = entry => ({ entry });
    const draw = { draw: true };
    if (query.trim()) {
        const filter = group.startsWith('source:') ? { source: group.slice(7) } : group.startsWith('group:') ? { group: group.slice(6) } : {};
        const found = searchIcons(query, filter);
        return found.length ? found.map(tile) : [{ noMatch: true }];
    }
    if (group === 'source:mine') return [draw, ...searchIcons('', { source: 'mine' }).map(tile)];
    if (group.startsWith('source:')) return searchIcons('', { source: group.slice(7) }).map(tile);
    if (group.startsWith('group:')) return searchIcons('', { group: group.slice(6) }).map(tile);

    const listed = new Map(ICONS_CATALOG.map(entry => [entry.filename, entry]));
    const taken = new Set(suggested.map(entry => entry.filename));
    const recent = getRecentIcons().filter(name => listed.has(name) && !taken.has(name)).map(name => listed.get(name));
    recent.forEach(entry => taken.add(entry.filename));
    const head = suggested.length ? [{ heading: 'Suggested' }, ...suggested.map(tile), { heading: 'All icons' }] : [];
    const rest = [..._iconsNewestOwn(), ...ICONS_CATALOG.filter(entry => entry.source !== 'mine')];
    return [...head, ...recent.map(tile), draw, ...rest.filter(entry => !taken.has(entry.filename)).map(tile)];
}

function _iconsNewestOwn() {
    const changed = entry => findMyIcon(entry.filename)?.updatedAt || 0;
    return ICONS_CATALOG.filter(entry => entry.source === 'mine').sort((a, b) => changed(b) - changed(a));
}

/**
 * The always-visible icon chooser under the label.
 * Its first row holds suggestions for `text`, unless they are shown elsewhere (`suggest: false`).
 */
function createIconPicker(container, { onPick, onRemove }) {
    const view = { query: '', group: 'all', selected: null, text: '', canRemove: false, suggest: true };
    const root = document.createElement('div');
    root.className = 'icon-picker';
    root.innerHTML = `
        <div class="icon-picker-top">
            <div class="search grow">${uiIcon('search')}<input type="search" aria-label="Search icons" placeholder="Search icons" autocomplete="off" enterkeyhint="done"></div>
            <button type="button" class="btn btn-ghost" data-action="remove" hidden>Remove icon</button>
        </div>
        <div class="chip-row" role="group" aria-label="Icon groups"></div>
        <div class="icon-grid" role="group" aria-label="Icons"></div>`;
    container.replaceChildren(root);
    const input = root.querySelector('input');
    const chipRow = root.querySelector('.chip-row');
    const grid = root.querySelector('.icon-grid');
    const remove = root.querySelector('[data-action="remove"]');
    const pages = _iconsPagedGrid(grid, grid);
    let drawn = null;

    const pick = filename => { _iconsRemember(filename); onPick(filename); };
    const draw = () => openStudio({
        suggestedName: view.query,
        onSaved: filename => {
            input.value = view.query = '';
            view.group = 'all';
            pick(filename);
        }
    });
    const drawItem = item => {
        if (item.heading) return `<h3 class="icon-grid-full icon-grid-heading">${escapeHtml(item.heading)}</h3>`;
        if (item.noMatch) return _iconsNoMatchHtml(view.query);
        if (item.draw) return `<button type="button" class="tile icon-tile icon-tile-draw" data-action="draw"><span class="tile-picture">${uiIcon('edit')}</span><span class="icon-tile-name">Draw your own</span></button>`;
        return _iconsTileHtml(item.entry, { pressed: item.entry.filename === view.selected });
    };

    function renderChips() {
        const has = source => ICONS_CATALOG.some(entry => entry.source === source);
        const chips = [
            { key: 'all', label: 'All' },
            ...(has('mine') ? [{ key: 'source:mine', label: 'Yours' }] : []),
            ...(has('community') ? [{ key: 'source:community', label: 'Shared' }] : []),
            ..._iconsGroupChips(getIconGroups())
        ];
        if (!chips.some(chip => chip.key === view.group)) view.group = 'all';
        _iconsRenderChips(chipRow, chips, view.group);
    }

    function render() {
        renderChips();
        remove.hidden = !view.canRemove;
        const suggested = view.suggest && !view.query.trim() && view.group === 'all' ? suggestIcons(view.text) : [];
        const place = JSON.stringify([view.query, view.group, pages.isFolded()]);
        const content = JSON.stringify([place, _iconsRevision, suggested.map(entry => entry.filename)]);
        if (drawn?.content === content) {
            for (const tile of grid.querySelectorAll('[aria-pressed]')) tile.setAttribute('aria-pressed', String(tile.dataset.icon === view.selected));
            return;
        }
        pages.set(_iconsPickerItems(view, suggested), drawItem, { keepPlace: drawn?.place === place });
        drawn = { content, place };
    }

    function clearSearch() {
        input.value = view.query = '';
        view.group = 'all';
        render();
        input.focus();
    }

    input.addEventListener('input', () => { view.query = input.value; render(); });
    input.addEventListener('keydown', event => {
        if (isComposingKey(event)) return;
        if (event.key === 'Enter') {
            event.preventDefault();
            const first = view.query.trim() && grid.querySelector('[data-icon]');
            if (first) pick(first.dataset.icon);
        } else if (event.key === 'ArrowDown') {
            event.preventDefault();
            grid.querySelector('.tile[tabindex="0"]')?.focus();
        } else if (event.key === 'Escape' && input.value) {
            event.preventDefault();
            event.stopPropagation();
            clearSearch();
        }
    });
    grid.addEventListener('keydown', event => _iconsArrowKeys(grid, event));
    onAction(root, {
        pick: tile => pick(tile.dataset.icon),
        draw,
        clear: clearSearch,
        remove: () => onRemove(),
        group: chip => { view.group = chip.dataset.key; render(); }
    });
    const stopListening = onStoreChange(kind => { if (kind === 'icons') render(); });
    render();

    return {
        update({ selected = null, text = '', canRemove = false, suggest = true } = {}) {
            Object.assign(view, { selected, text, canRemove, suggest });
            render();
        },
        focusSearch() { input.focus(); },
        destroy() {
            stopListening();
            pages.destroy();
            root.remove();
        }
    };
}

// ============================================
// ICONS SCREEN
// ============================================
const _iconsScreen = { query: '', source: '', group: 'all', element: null, pages: null, visible: false, place: '' };

function _iconsScreenItems() {
    const { query, source, group } = _iconsScreen;
    const filter = { source: source || undefined, group: group === 'all' ? undefined : group.slice(6) };
    const found = searchIcons(query, filter);
    if (!found.length) return [{ empty: true }];
    if (query.trim()) return found.map(entry => ({ entry }));
    const grouped = entries => entries.flatMap((entry, i) => entry.group === entries[i - 1]?.group ? [{ entry }] : [{ heading: entry.group }, { entry }]);
    if (source || group !== 'all') return grouped(found);
    // Everything: your own icons first, newest on top.
    const mine = _iconsNewestOwn();
    return [
        ...(mine.length ? [{ heading: 'Yours' }, ...mine.map(entry => ({ entry }))] : []),
        ...grouped(found.filter(entry => entry.source !== 'mine'))
    ];
}

function _iconsEmptyHtml() {
    const { query, source } = _iconsScreen;
    if (query.trim()) return _iconsNoMatchHtml(query);
    if (source === 'mine') {
        return `<div class="empty icon-grid-full"><h2>No icons of your own yet</h2>
            <p>Draw a simple shape and use it on any label. It stays on this device until you publish it.</p>
            <button type="button" class="btn" data-action="draw">${uiIcon('edit')} Draw your first icon</button></div>`;
    }
    const message = source !== 'community' ? 'The icons are not here yet.'
        : _iconsCommunity().mode === 'off' ? 'Sharing is turned off on this server.' : 'Nobody has shared an icon yet.';
    return `<div class="empty icon-grid-full"><p>${message}</p></div>`;
}

function _iconsScreenItemHtml(item) {
    if (item.heading) return `<h2 class="icon-grid-full icon-grid-heading">${escapeHtml(item.heading)}</h2>`;
    if (item.empty) return _iconsEmptyHtml();
    const own = item.entry.source === 'mine' ? findMyIcon(item.entry.filename) : null;
    const note = own?.published ? _iconsSharing(own).label.split(' ')[0] : '';
    return _iconsTileHtml(item.entry, { note });
}

function _iconsRenderScreen() {
    const { element, query, source } = _iconsScreen;
    const groups = getIconGroups().filter(({ group }) => !source || ICONS_CATALOG.some(entry => entry.group === group && entry.source === source));
    const chips = [{ key: 'all', label: 'All groups' }, ..._iconsGroupChips(groups)];
    if (!chips.some(chip => chip.key === _iconsScreen.group)) _iconsScreen.group = 'all';
    const row = element.querySelector('.chip-row');
    row.hidden = groups.length < 2;
    _iconsRenderChips(row, chips, _iconsScreen.group);
    for (const button of element.querySelectorAll('[data-action="source"]')) {
        button.setAttribute('aria-pressed', String(button.dataset.source === source));
    }
    const place = JSON.stringify([query, source, _iconsScreen.group]);
    _iconsScreen.pages.set(_iconsScreenItems(), _iconsScreenItemHtml, { keepPlace: place === _iconsScreen.place });
    _iconsScreen.place = place;
}

/** A previous search or group must not hide the drawing just saved. */
function revealSavedIcon(filename) {
    if (!_iconsScreen.visible) return;
    const { element } = _iconsScreen;
    element.querySelector('input').value = _iconsScreen.query = '';
    _iconsScreen.source = '';
    _iconsScreen.group = 'all';
    _iconsRenderScreen();
    element.querySelector(`[data-icon="${filename}"]`)?.focus();
}

function _iconsBuildScreen(element) {
    element.innerHTML = `
        <div class="view-header">
            <div><h1>Icons</h1><p>Pick one for a label, or draw your own.</p></div>
            <button type="button" class="btn btn-primary" data-action="draw">${uiIcon('edit')} Draw an icon</button>
        </div>
        <div class="icon-filters">
            <div class="search grow">${uiIcon('search')}<input type="search" aria-label="Search icons" placeholder="Search icons" autocomplete="off"></div>
            <div class="segmented" role="group" aria-label="Which icons">
                <button type="button" data-action="source" data-source="">All</button>
                <button type="button" data-action="source" data-source="builtin">Built in</button>
                <button type="button" data-action="source" data-source="community"><span>Shared<span class="icon-wide-only"> by people</span></span></button>
                <button type="button" data-action="source" data-source="mine">Yours</button>
            </div>
        </div>
        <div class="chip-row" role="group" aria-label="Icon groups"></div>
        <div class="icon-grid icon-library"></div>`;
    _iconsScreen.element = element;
    const grid = element.querySelector('.icon-library');
    _iconsScreen.pages = _iconsPagedGrid(grid, null);
    const input = element.querySelector('input');
    input.addEventListener('input', () => { _iconsScreen.query = input.value; _iconsRenderScreen(); });
    grid.addEventListener('keydown', event => _iconsArrowKeys(grid, event));
    onAction(element, {
        pick: tile => openIconDetails(tile.dataset.icon),
        draw: () => openStudio({ suggestedName: grid.querySelector('.empty') ? _iconsScreen.query : '' }),
        clear: () => {
            input.value = _iconsScreen.query = '';
            _iconsScreen.group = 'all';
            _iconsRenderScreen();
            input.focus();
        },
        source: button => { _iconsScreen.source = button.dataset.source; _iconsRenderScreen(); },
        group: chip => { _iconsScreen.group = chip.dataset.key; _iconsRenderScreen(); }
    });
}

// ============================================
// ONE ICON
// ============================================
function _iconsOwnWords(filename) {
    const own = findMyIcon(filename);
    if (own) return own.tags || [];
    return Object.hasOwn(state.iconTags, filename) ? state.iconTags[filename] : [];
}

function _iconsDetailHtml(entry, own) {
    const shared = entry.source === 'community';
    const sharingOff = _iconsCommunity().mode === 'off';
    const sharing = own ? _iconsSharing(own) : null;
    const origin = { builtin: 'Built in', community: 'Shared by someone', mine: 'Drawn by you' }[entry.source];
    const builtinWords = own ? [] : entry.tags.filter(word => !_iconsOwnWords(entry.filename).includes(word));
    const action = (name, icon, label) => `<button type="button" class="btn btn-sm" data-action="${name}">${uiIcon(icon)} ${label}</button>`;
    return `
        <div class="icon-detail">
            <div class="icon-detail-pictures">
                ${_iconsPictureHtml(entry.filename)}
                <div class="stage stage-grid icon-detail-label"></div>
            </div>
            <p class="meta">${escapeHtml(entry.group)} · ${origin}
                ${sharing ? `<span class="badge ${sharing.tone}">${sharing.label}</span>` : ''}</p>
            <div class="row">
                ${action('edit', 'edit', own ? 'Edit' : 'Make your own version')}
                ${own?.published ? action('publish', 'share', 'Sharing') : ''}
                ${own && !own.published && !sharingOff ? action('publish', 'share', 'Publish to everyone') : ''}
                ${action('download', 'download', 'Download SVG')}
                ${own ? action('delete', 'trash', 'Delete') : ''}
            </div>
            ${own?.published ? '<p class="hint">Deleting it only removes it from this device. The shared one stays.</p>' : ''}
            <div class="stack-s">
                <label class="field-label" for="iconWordInput">Add your own search words</label>
                <p class="hint">${own ? 'They help you find this icon.' : 'Only you see the words you add here.'}</p>
                <ul class="icon-words" aria-label="Your words"></ul>
                <input type="text" id="iconWordInput" maxlength="200" placeholder="Type a word, then press Enter" autocomplete="off" autocapitalize="none" enterkeyhint="enter">
                ${builtinWords.length ? `<p class="hint">Already found by: ${escapeHtml(builtinWords.join(', '))}</p>` : ''}
            </div>
            ${shared && !sharingOff ? '<button type="button" class="btn btn-sm btn-ghost icon-detail-report" data-action="report">Report</button>' : ''}
        </div>`;
}

function _iconsRenderWords(list, filename) {
    list.innerHTML = _iconsOwnWords(filename).map(word =>
        `<li><button type="button" class="chip" data-action="unword" data-word="${escapeHtml(word)}" aria-label="Remove ${escapeHtml(word)}">${escapeHtml(word)} ${uiIcon('close')}</button></li>`).join('');
}

async function _iconsDownload(entry) {
    try {
        const svg = await getIconSource(entry.filename);
        triggerBlobDownload(new Blob([svg], { type: 'image/svg+xml' }), `${sanitizeFileName(entry.displayName)}.svg`);
    } catch (error) {
        showNotice(`The icon could not be downloaded. ${error.message}`, 'error');
    }
}

function openIconDetails(filename) {
    const entry = getIconMetadata(filename);
    if (!entry) return;
    const own = findMyIcon(filename);
    const dialog = openDialog({
        title: entry.displayName,
        className: 'dialog-small',
        body: _iconsDetailHtml(entry, own),
        footer: '<button type="button" class="btn btn-primary" data-action="use">Use on a label</button>'
    });
    if (entry.source === 'community') showOwnerIconActions(dialog, filename);
    const element = dialog.element;
    const preview = normalizeTag({ leftLayout: '1', rightLayout: '1', icons: [{ filename }], texts: [entry.displayName] });
    const stage = element.querySelector('.icon-detail-label');
    stage.innerHTML = renderPreviewHtml(preview, { alt: `${entry.displayName} on a label` });
    hydratePreviews(stage, [preview]);

    const list = element.querySelector('.icon-words');
    const input = element.querySelector('#iconWordInput');
    _iconsRenderWords(list, filename);
    const addWords = () => {
        if (!input.value.trim()) return;
        const words = normalizeIconTags([..._iconsOwnWords(filename), ...normalizeIconTags(input.value)]);
        const full = _iconsOwnWords(filename).length >= MAX_ICON_TAGS;
        if (full) showNotice(`An icon can have ${MAX_ICON_TAGS} words. Remove one first.`, 'error');
        else if (setIconTags(filename, words)) input.value = '';
        _iconsRenderWords(list, filename);
    };
    input.addEventListener('keydown', event => {
        if (isComposingKey(event) || (event.key !== 'Enter' && event.key !== ',')) return;
        event.preventDefault();
        addWords();
    });
    // Phone keyboards often send no key for the comma.
    input.addEventListener('input', () => { if (input.value.includes(',')) addWords(); });
    input.addEventListener('change', addWords);

    const closeThen = run => { dialog.close(); run(); };
    onAction(element, {
        use: () => closeThen(() => { _iconsRemember(filename); useIcon(filename); }),
        edit: () => closeThen(() => openStudio({ icon: filename })),
        publish: () => closeThen(() => openPublishIcon(filename)),
        report: () => closeThen(() => openReport('icons', filename.slice('community_'.length, -'.svg'.length))),
        delete: () => closeThen(() => removeMyIcon(filename)),
        download: () => _iconsDownload(entry),
        unword: chip => {
            setIconTags(filename, _iconsOwnWords(filename).filter(word => word !== chip.dataset.word));
            _iconsRenderWords(list, filename);
            input.focus();
        }
    });
}

function initIcons() {
    const element = document.getElementById('iconsView');
    registerView('icons', {
        show(argument) {
            if (!element) return;
            if (!_iconsScreen.element) _iconsBuildScreen(element);
            _iconsScreen.visible = true;
            _iconsRenderScreen();
            if (argument === 'draw') {
                history.replaceState(null, '', '#icons');
                openStudio();
            }
        },
        hide() { _iconsScreen.visible = false; }
    });
    onStoreChange(kind => { if (kind === 'icons' && _iconsScreen.visible) _iconsRenderScreen(); });
}
