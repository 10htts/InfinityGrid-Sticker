// ============================================
// CONFIGURATION
// ============================================
const CONFIG = {
    baseSizes: {
        '1u': { height: 10.5, width: 34.5, label: '1 Unit' },
        '2u': { height: 10.5, width: 76.5, label: '2 Units' },
        '3u': { height: 10.5, width: 118.5, label: '3 Units' }
    },
    labelShapes: {
        classic: { label: 'InfinityGrid', hint: 'Slides in by its side tabs.' },
        cullenect: { label: 'Cullenect', hint: 'Clips into bins with a Cullenect label socket.' }
    },
    leftLayouts: {
        '0': { label: 'None', hint: 'No icon', iconKey: 'none', iconCount: 0 },
        '1': { label: '1 Icon', hint: 'Single icon', iconKey: 'single', iconCount: 1 },
        '2h': { label: '2 Side', hint: 'Left + right', iconKey: 'double-side', iconCount: 2, arrangement: 'side' },
        '2v': { label: '2 Stack', hint: 'Top + bottom', iconKey: 'double-stack', iconCount: 2, arrangement: 'stacked' },
        '2t': { label: '2 Top', hint: 'Icons above text', iconKey: 'top', iconCount: 2, arrangement: 'top' }
    },
    rightLayouts: {
        '0': { label: 'None', hint: 'No text', iconKey: 'none', textCount: 0 },
        '1': { label: '1 Line', hint: 'Single text line', iconKey: 'line-1', textCount: 1 },
        '2': { label: '2 Lines', hint: 'Two text lines', iconKey: 'line-2', textCount: 2 }
    },
    iconsBasePath: 'icons/' // Base path for icon files (served from Icons_SVG)
};

// Icon file list - naming convention: category_subcategory_name.svg
// Example: electrical_connector_jst.svg -> Electrical > Connector > jst
// Files are stored flat in the Icons_SVG folder, loaded from backend API
let ICONS_FILES = [];
let ICONS_CACHE_TOKEN = String(Date.now());
const MAX_ICON_PICKER_TOKENS = 5;

function formatDisplayName(name) {
    // Convert underscores and dashes to spaces, then title case
    return name
        .replace(/[-_]/g, ' ')
        .replace(/\b\w/g, c => c.toUpperCase());
}

function parseIconFile(filename) {
    const baseName = filename.replace(/\.svg$/i, '');
    const parts = baseName.split('_').filter(Boolean);

    if (parts.length < 2) return null;

    const normalizedParts = parts.map(part => part.toLowerCase());
    const categoryToken = normalizedParts[0];
    const isTwoPartName = normalizedParts.length === 2;
    const subcategoryToken = isTwoPartName ? 'general' : normalizedParts[1];
    const rawNameSegments = isTwoPartName ? [normalizedParts[1]] : normalizedParts.slice(2);
    const nameTokens = rawNameSegments.flatMap(segment =>
        segment.split('-').filter(Boolean)
    );
    const name = nameTokens.join('-');

    return {
        filename,
        svg: filename,
        name,
        displayName: formatDisplayName(name || subcategoryToken),
        categoryToken,
        categoryLabel: formatDisplayName(categoryToken),
        subcategoryToken,
        subcategoryLabel: formatDisplayName(subcategoryToken),
        nameTokens,
        searchText: [
            baseName.toLowerCase(),
            categoryToken,
            subcategoryToken,
            ...rawNameSegments,
            ...nameTokens
        ].join(' ')
    };
}

function buildIconCatalog(files) {
    return files
        .map(parseIconFile)
        .filter(Boolean)
        .sort((a, b) =>
            a.categoryLabel.localeCompare(b.categoryLabel) ||
            a.subcategoryLabel.localeCompare(b.subcategoryLabel) ||
            a.displayName.localeCompare(b.displayName)
        );
}

function buildIconIndex(catalog) {
    const index = {};
    catalog.forEach(icon => {
        index[icon.filename] = icon;
    });
    return index;
}

// Build the icon structures from files (will be populated by scanner or localStorage)
let ICONS_CATALOG = buildIconCatalog(ICONS_FILES);
let ICONS_BY_FILENAME = buildIconIndex(ICONS_CATALOG);
let ICON_PICKER_STATE = {};

// ============================================
// STATE
// ============================================
let state = {
    tags: [],
    editingId: null,
    currentSize: '1u',
    labelShape: 'classic',
    leftLayout: '1',
    rightLayout: '1',
    icons: [null, null], // Up to 2 icons
    texts: ['', ''], // Up to 2 text lines
    textAlign: 'center', // left or center
    textSize: 100, // percentage of available space (10-100)
    iconSize: 100, // percentage of available space (10-100)
    selectedZone: null // {type:'icon', index:0}, {type:'text', index:0}, or null
};

let _jsonExportText = '';
let _jsonExportFilename = '';
let _zoneEditSnapshot = null;
let _zoneEditDirty = false;
let _singleExportBusy = false;
let _batchExportBusy = false;
let _batchExportStatus = { message: '', tone: 'info' };
let _batchOptions = { output: 'plate', style: 'flush', bed: '256x256' };
let _batchAbort = null;
let _noticeTimer = null;
const _selectedIds = new Set();
let _saveBusy = false;
let _editorBaseline = '';
let _iconSearchTimer = null;
let _unreadStorageData = null;
const _iconSourceCache = new Map();
const _modalStack = [];
const COLLECTION_PAGE_SIZE_OPTIONS = [24, 50];
const PREVIEW_CONCURRENCY = 2;
let _collectionFilter = '';
let _collectionPage = 1;
let _collectionPageSize = COLLECTION_PAGE_SIZE_OPTIONS[0];
let _collectionRevision = 0;
let _previewGeneration = 0;
let _previewActive = 0;
const _previewJobs = new Map();
let _previewQueue = [];

// ============================================
// LOCAL STORAGE
// ============================================
const STORAGE_KEY = 'infinitygrid_tags';
const PREVIEW_SCHEMA_VERSION = 6;
const MAX_IMPORT_BYTES = 10 * 1024 * 1024;

function normalizeTag(tag) {
    if (!tag || typeof tag !== 'object' || Array.isArray(tag)) throw new Error('Each tag must be an object.');
    const normalized = {};
    for (const [key, choices, fallback] of [
        ['size', CONFIG.baseSizes, '1u'],
        ['labelShape', CONFIG.labelShapes, 'classic'],
        ['leftLayout', CONFIG.leftLayouts, '1'],
        ['rightLayout', CONFIG.rightLayouts, '1']
    ]) {
        const value = tag[key] ?? fallback;
        if (!Object.hasOwn(choices, value)) throw new Error(`Unknown ${key}: ${String(value)}`);
        normalized[key] = String(value);
    }
    if (tag.id != null && (typeof tag.id !== 'string' || !/^[a-zA-Z0-9_-]{1,120}$/.test(tag.id))) {
        throw new Error('Tag IDs must contain only letters, numbers, underscores or hyphens.');
    }
    normalized.id = tag.id || generateId();
    for (const key of ['icons', 'texts']) {
        if (tag[key] != null && !Array.isArray(tag[key])) throw new Error(`${key} must be an array.`);
    }
    normalized.icons = [0, 1].map(index => {
        const icon = tag.icons?.[index];
        if (icon == null) return null;
        const filename = icon.svg || icon.filename;
        if (typeof filename !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*\.svg$/i.test(filename)) {
            throw new Error('Icons must refer to a local SVG filename.');
        }
        return { filename, svg: filename, name: typeof icon.name === 'string' ? icon.name : filename.replace(/\.svg$/i, '') };
    });
    normalized.texts = [0, 1].map(index => {
        const text = tag.texts?.[index] ?? '';
        if (typeof text !== 'string' || text.length > 500) throw new Error('Text lines must be strings of at most 500 characters.');
        return text;
    });
    normalized.name = typeof tag.name === 'string' && tag.name.trim() ? tag.name : normalized.texts.filter(Boolean).join(' - ') || 'Untitled';
    normalized.textAlign = tag.textAlign === 'left' ? 'left' : 'center';
    for (const key of ['iconSize', 'textSize']) {
        const value = tag[key] ?? 100;
        if (!Number.isFinite(value) || value < 10 || value > 100) throw new Error(`${key} must be between 10 and 100.`);
        normalized[key] = value;
    }
    for (const key of ['createdAt', 'updatedAt']) {
        if (Number.isFinite(tag[key])) normalized[key] = tag[key];
    }
    for (const key of ['contentColor', 'backgroundColor']) {
        if (typeof tag[key] === 'string' && /^(#[0-9a-f]{3,8}|[a-z]+)$/i.test(tag[key])) normalized[key] = tag[key];
    }
    return normalized;
}

function showNotice(message, tone = 'info', action = null) {
    let notice = document.getElementById('appNotice');
    if (!notice) {
        notice = document.createElement('div');
        notice.id = 'appNotice';
        notice.className = 'app-notice';
        notice.setAttribute('role', 'status');
        notice.setAttribute('aria-live', 'polite');
        document.body.appendChild(notice);
    }
    notice.replaceChildren();
    const text = document.createElement('span');
    text.textContent = message;
    notice.append(text);
    if (action) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'btn btn-sm';
        button.textContent = action.label;
        button.onclick = () => { notice.hidden = true; action.run(); };
        notice.append(button);
    }
    const dismiss = document.createElement('button');
    dismiss.type = 'button';
    dismiss.className = 'btn-icon';
    dismiss.setAttribute('aria-label', 'Dismiss notification');
    dismiss.textContent = '×';
    dismiss.onclick = () => { notice.hidden = true; };
    notice.append(dismiss);
    notice.dataset.tone = tone;
    notice.hidden = !message;
    clearTimeout(_noticeTimer);
    // Errors stay until dismissed; an undo offer stays longer than a confirmation.
    if (tone !== 'error') _noticeTimer = setTimeout(() => { notice.hidden = true; }, action ? 10000 : 5000);
}

/** Persist and show a new collection. Returns false, changing nothing, on failure. */
function commitTags(tags) {
    if (!saveToStorage(tags)) return false;
    _collectionRevision++;
    state.tags = tags;
    renderDashboard();
    return true;
}

function offerUndo(message, previousTags) {
    const revision = _collectionRevision;
    showNotice(message, 'success', {
        label: 'Undo',
        run: () => {
            if (revision !== _collectionRevision) {
                showNotice('Your labels changed since then, so this can no longer be undone.', 'error');
            } else if (commitTags(previousTags)) {
                showNotice('Undone.', 'success');
            }
        }
    });
}

function loadFromStorage() {
    try {
        const data = localStorage.getItem(STORAGE_KEY);
        if (data) {
            _unreadStorageData = data;
            const tags = JSON.parse(data);
            if (!Array.isArray(tags)) throw new Error('Saved tags must be an array.');
            state.tags = tags.map(normalizeTag);
            _unreadStorageData = null;
        } else {
            _unreadStorageData = null;
            state.tags = [];
        }
    } catch (e) {
        console.error('Failed to load from localStorage:', e);
        state.tags = [];
        showNotice('Saved tags could not be read. Export JSON to recover the original data before restoring a backup.', 'error');
    }
}

function saveToStorage(tags = state.tags, { allowUnreadRecoveryReset = false } = {}) {
    try {
        if (_unreadStorageData !== null && !allowUnreadRecoveryReset) throw new Error('Export the unreadable saved data first, then restore a valid backup.');
        // Previews are derived data; keeping them out of storage leaves room for labels.
        const portable = tags.map(({ preview, previewVersion, ...tag }) => tag);
        localStorage.setItem(STORAGE_KEY, JSON.stringify(portable));
        return true;
    } catch (e) {
        console.error('Failed to save to localStorage:', e);
        showNotice(`Changes could not be saved. ${e.message} You can export JSON as a backup.`, 'error');
        return false;
    }
}

function getFilteredTags() {
    const query = _collectionFilter.trim().toLowerCase();
    if (!query) return state.tags;
    return state.tags.filter(tag => [tag.name, ...(tag.texts || [])].some(value =>
        String(value || '').toLowerCase().includes(query)
    ));
}

function getVisibleTags() {
    const filtered = getFilteredTags();
    const pageCount = Math.max(1, Math.ceil(filtered.length / _collectionPageSize));
    _collectionPage = Math.min(Math.max(1, _collectionPage), pageCount);
    const start = (_collectionPage - 1) * _collectionPageSize;
    return { filtered, pageCount, visible: filtered.slice(start, start + _collectionPageSize) };
}

function updateTagSearch(value) {
    _collectionFilter = String(value || '');
    _collectionPage = 1;
    renderDashboard();
    const input = document.getElementById('tagSearch');
    if (input) {
        input.focus();
        input.setSelectionRange?.(input.value.length, input.value.length);
    }
}

function updateTagPage(page) {
    const nextPage = Number(page);
    if (!Number.isFinite(nextPage)) return;
    _collectionPage = Math.max(1, Math.floor(nextPage));
    renderDashboard();
}

function updateTagPageSize(value) {
    const nextSize = Number(value);
    if (!COLLECTION_PAGE_SIZE_OPTIONS.includes(nextSize)) return;
    _collectionPageSize = nextSize;
    _collectionPage = 1;
    renderDashboard();
}

function pumpPreviewQueue() {
    while (_previewActive < PREVIEW_CONCURRENCY && _previewQueue.length) {
        const job = _previewQueue.shift();
        if (!job || _previewJobs.get(job.id) !== job || job.generation !== _previewGeneration) {
            if (job && _previewJobs.get(job.id) === job) _previewJobs.delete(job.id);
            continue;
        }
        job.started = true;
        _previewActive++;
        Promise.resolve().then(() => generateSVGString(withPrintColors(job.tag))).then(svgString => {
            if (job.generation !== _previewGeneration) return;
            const currentTag = state.tags.find(tag => tag.id === job.id);
            if (currentTag !== job.tag) return;
            currentTag.preview = svgToDataUrl(svgString);
            currentTag.previewVersion = PREVIEW_SCHEMA_VERSION;
            const img = document.querySelector(`img[data-tag-id="${job.id}"]`);
            if (img) { img.src = currentTag.preview; img.hidden = false; }
        }).catch(error => {
            if (job.generation === _previewGeneration) console.error('Preview generation failed for tag:', job.id, error);
        }).finally(() => {
            _previewActive--;
            // A replacement with the same ID may already have a newer job.
            // Never let the old job's cleanup remove that replacement.
            if (_previewJobs.get(job.id) === job) _previewJobs.delete(job.id);
            pumpPreviewQueue();
        });
    }
}

// Queue only the currently displayed page. Queued work is discarded when the
// filter/page changes; active work can finish but cannot update stale DOM.
function generateMissingPreviews(tags = getVisibleTags().visible) {
    _previewGeneration++;
    const generation = _previewGeneration;
    const visibleIds = new Set(tags.map(tag => tag.id));
    const visibleById = new Map(tags.map(tag => [tag.id, tag]));
    _previewQueue = _previewQueue.filter(job => visibleIds.has(job.id) && _previewJobs.get(job.id) === job);
    for (const job of _previewJobs.values()) {
        if (visibleIds.has(job.id)) {
            if (visibleById.get(job.id) !== job.tag) {
                // Active work cannot be forcibly cancelled by all browsers,
                // so detach it and enqueue a fresh job for the replacement.
                // Its completion is generation-stale and cleanup is identity guarded.
                if (_previewJobs.get(job.id) === job) _previewJobs.delete(job.id);
            } else {
                job.generation = generation;
            }
        }
        else if (!job.started) _previewJobs.delete(job.id);
    }
    tags.forEach(tag => {
        if (tag.preview && tag.previewVersion === PREVIEW_SCHEMA_VERSION) return;
        if (_previewJobs.has(tag.id)) return;
        const job = { id: tag.id, tag, generation, started: false };
        _previewJobs.set(tag.id, job);
        _previewQueue.push(job);
    });
    pumpPreviewQueue();
}

// ============================================
// BACKEND API
// ============================================

function cloneIconPickerState() {
    const copy = {};

    Object.entries(ICON_PICKER_STATE).forEach(([zoneIndex, pickerState]) => {
        copy[zoneIndex] = {
            ...pickerState,
            activeTokens: Array.isArray(pickerState.activeTokens) ? [...pickerState.activeTokens] : []
        };
    });

    return copy;
}

// Fetch icons list from backend
async function fetchIconsFromBackend({ onlyIfChanged = false, preservePickerState = false } = {}) {
    try {
        const response = await fetch('/api/icons', { cache: 'no-store' });
        if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
        }
        const data = await response.json();
        const nextVersion = data && data.version ? String(data.version) : String(Date.now());
        const nextFiles = (data.files || []).filter(f =>
            f.toLowerCase().endsWith('.svg') && f.includes('_')
        );
        const hasChanged = nextVersion !== ICONS_CACHE_TOKEN ||
            nextFiles.length !== ICONS_FILES.length ||
            nextFiles.some((file, index) => file !== ICONS_FILES[index]);

        if (onlyIfChanged && !hasChanged) {
            return { success: true, changed: false };
        }

        ICONS_CACHE_TOKEN = nextVersion;
        ICONS_FILES = nextFiles;
        if (hasChanged) _iconSourceCache.clear();

        // Rebuild icon tree
        rebuildIconTree({ preservePickerState });

        // Update UI if editor is open
        if (document.getElementById('editorModal').classList.contains('active')) {
            renderZoneEditor();
        }

        const slotEditorModal = document.getElementById('slotEditorModal');
        const slotEditorPanel = document.getElementById('slotEditorPanel');
        if (
            hasChanged &&
            slotEditorModal &&
            slotEditorModal.classList.contains('active') &&
            slotEditorPanel &&
            state.selectedZone &&
            state.selectedZone.type === 'icon'
        ) {
            renderIconZonePanel(slotEditorPanel, state.selectedZone.index);
        }

        return { success: true, changed: hasChanged };
    } catch (e) {
        console.error('Failed to fetch icons from backend:', e);
        return { success: false, changed: false };
    }
}

// Refresh icons from backend
async function refreshIcons() {
    const result = await fetchIconsFromBackend({ onlyIfChanged: true, preservePickerState: true });
    if (result.success) {
        showNotice(`${ICONS_FILES.length} icons available.`, 'success');
        if (result.changed) {
            state.tags.forEach(tag => { delete tag.preview; });
            renderDashboard();
            if (document.getElementById('editorModal').classList.contains('active')) renderCanvas();
        }
    } else {
        showNotice('Could not refresh icons. Check the connection and try again.', 'error');
    }
}

// Rebuild the icon catalog from ICONS_FILES
function rebuildIconTree({ preservePickerState = false } = {}) {
    const pickerStateSnapshot = preservePickerState ? cloneIconPickerState() : null;
    ICONS_CATALOG = buildIconCatalog(ICONS_FILES);
    ICONS_BY_FILENAME = buildIconIndex(ICONS_CATALOG);
    ICON_PICKER_STATE = pickerStateSnapshot || {};
    // Update icon count display
    updateIconCount();
}

// Update icon count in header
function updateIconCount() {
    const countEl = document.getElementById('iconCount');
    if (countEl) {
        countEl.textContent = ICONS_FILES.length || '';
    }
}

// ============================================
// UTILITY FUNCTIONS
// ============================================
function generateId() {
    return Date.now().toString(36) + Math.random().toString(36).substr(2);
}

function escapeHtml(text) {
    return String(text ?? '').replace(/[&<>"']/g, char => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[char]);
}

function escapeInlineJs(text) {
    return String(text || '')
        .replace(/\\/g, '\\\\')
        .replace(/'/g, "\\'");
}

/** Name built from the icons and text a layout actually shows. */
function buildTagName(tag) {
    const icons = tag.icons.slice(0, CONFIG.leftLayouts[tag.leftLayout].iconCount).filter(Boolean).map(getIconDisplayName);
    const texts = tag.texts.slice(0, CONFIG.rightLayouts[tag.rightLayout].textCount).map(text => (text || '').trim()).filter(Boolean);
    const used = new Set(texts.map(text => text.toLowerCase()));
    return [...texts, ...icons.filter(name => !used.has(name.toLowerCase()))].join(' - ') || 'Untitled';
}

function generateTagName() {
    return buildTagName(state);
}

const DEFAULT_PRINT_COLORS = { base: '#000000', content: '#FFFFFF' };

/** #rrggbb for any colour the app accepts (backups may hold names or short hex). */
function toHexColor(color, fallback) {
    if (/^#[0-9a-f]{6}$/i.test(color || '')) return color.toUpperCase();
    if (!color || !_textMeasureCtx) return fallback;
    _textMeasureCtx.fillStyle = fallback;
    _textMeasureCtx.fillStyle = color;
    const parsed = String(_textMeasureCtx.fillStyle);
    return /^#[0-9a-f]{6}$/i.test(parsed) ? parsed.toUpperCase() : fallback;
}

function getPrintColors(tag) {
    return {
        base: toHexColor(tag.backgroundColor, DEFAULT_PRINT_COLORS.base),
        content: toHexColor(tag.contentColor, DEFAULT_PRINT_COLORS.content)
    };
}

/** The same label with the colours it is printed in, for previews. */
function withPrintColors(tag) {
    const { base, content } = getPrintColors(tag);
    return { ...tag, backgroundColor: base, contentColor: content };
}

function svgToDataUrl(svg) {
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

/** Picture of the physical label: base plate with its side tabs around the face. */
function renderPlateHtml(tag, face) {
    return `<div class="label-plate" data-shape="${tag.labelShape || 'classic'}" style="--w:${CONFIG.baseSizes[tag.size].width};--base:${getPrintColors(tag).base}"><div class="label-face">${face}</div></div>`;
}

function buildIconUrl(filename, bustCache = false) {
    const clean = String(filename || '').replace(/^\/+/, '');
    let url = CONFIG.iconsBasePath + encodeURIComponent(clean);
    if (bustCache) {
        const sep = url.includes('?') ? '&' : '?';
        url += `${sep}v=${encodeURIComponent(ICONS_CACHE_TOKEN)}`;
    }
    return url;
}

function getIconDisplayName(icon) {
    if (!icon) return '?';
    return getIconMetadata(icon.filename)?.displayName || formatDisplayName(icon.name);
}

function getIconMetadata(filename) {
    return filename ? (ICONS_BY_FILENAME[filename] || null) : null;
}

function clearIconPickerState(zoneIndex = null) {
    if (typeof zoneIndex === 'number') {
        delete ICON_PICKER_STATE[zoneIndex];
        return;
    }
    ICON_PICKER_STATE = {};
}

function buildDefaultIconPickerState(zoneIndex) {
    const selectedFilename = state.icons[zoneIndex] && state.icons[zoneIndex].filename;
    const selectedIcon = getIconMetadata(selectedFilename);
    return {
        query: '',
        categoryToken: selectedIcon ? selectedIcon.categoryToken : '',
        subcategoryToken: selectedIcon ? selectedIcon.subcategoryToken : '',
        activeTokens: []
    };
}

function getIconPickerState(zoneIndex) {
    if (!ICON_PICKER_STATE[zoneIndex]) {
        ICON_PICKER_STATE[zoneIndex] = buildDefaultIconPickerState(zoneIndex);
    }
    return ICON_PICKER_STATE[zoneIndex];
}

function setIconPickerState(zoneIndex, nextState) {
    ICON_PICKER_STATE[zoneIndex] = {
        query: String(nextState.query || ''),
        categoryToken: String(nextState.categoryToken || '').toLowerCase(),
        subcategoryToken: String(nextState.subcategoryToken || '').toLowerCase(),
        activeTokens: Array.isArray(nextState.activeTokens)
            ? nextState.activeTokens.map(token => String(token || '').toLowerCase()).filter(Boolean)
            : []
    };
    return ICON_PICKER_STATE[zoneIndex];
}

function matchesIconQuery(icon, query) {
    const normalizedQuery = String(query || '').trim().toLowerCase();
    return !normalizedQuery || icon.searchText.includes(normalizedQuery);
}

function getIconCategoryOptions(query = '') {
    const counts = new Map();

    ICONS_CATALOG.forEach(icon => {
        if (!matchesIconQuery(icon, query)) return;
        counts.set(icon.categoryToken, (counts.get(icon.categoryToken) || 0) + 1);
    });

    return Array.from(counts.entries())
        .map(([token, count]) => ({
            token,
            label: formatDisplayName(token),
            count
        }))
        .sort((a, b) => a.label.localeCompare(b.label));
}

function getIconSubcategoryOptions(categoryToken, query = '') {
    if (!categoryToken) return [];

    const counts = new Map();

    ICONS_CATALOG.forEach(icon => {
        if (icon.categoryToken !== categoryToken || !matchesIconQuery(icon, query)) return;
        counts.set(icon.subcategoryToken, (counts.get(icon.subcategoryToken) || 0) + 1);
    });

    return Array.from(counts.entries())
        .map(([token, count]) => ({
            token,
            label: formatDisplayName(token),
            count
        }))
        .sort((a, b) => a.label.localeCompare(b.label));
}

function getFilteredIconResults(pickerState) {
    const activeTokens = Array.isArray(pickerState.activeTokens) ? pickerState.activeTokens : [];

    return ICONS_CATALOG.filter(icon => {
        if (pickerState.categoryToken && icon.categoryToken !== pickerState.categoryToken) return false;
        if (pickerState.subcategoryToken && icon.subcategoryToken !== pickerState.subcategoryToken) return false;
        if (!matchesIconQuery(icon, pickerState.query)) return false;
        return activeTokens.every(token => icon.nameTokens.includes(token));
    });
}

function getIconRefinementOptions(pickerState) {
    const candidates = getFilteredIconResults(pickerState);
    const selectedTokens = new Set(pickerState.activeTokens || []);
    const counts = new Map();

    candidates.forEach(icon => {
        const uniqueTokens = new Set(icon.nameTokens);
        uniqueTokens.forEach(token => {
            if (selectedTokens.has(token)) return;
            counts.set(token, (counts.get(token) || 0) + 1);
        });
    });

    return Array.from(counts.entries())
        .filter(([, count]) => count < candidates.length)
        .map(([token, count]) => ({
            token,
            label: formatDisplayName(token),
            count
        }))
        .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
        .slice(0, MAX_ICON_PICKER_TOKENS);
}

function sortIconResultsForGallery(zoneIndex, icons) {
    const selectedFilename = state.icons[zoneIndex] && state.icons[zoneIndex].filename;
    return [...icons].sort((a, b) => {
        const aSelected = a.filename === selectedFilename ? 1 : 0;
        const bSelected = b.filename === selectedFilename ? 1 : 0;
        if (aSelected !== bSelected) return bSelected - aSelected;
        return a.displayName.localeCompare(b.displayName);
    });
}

function getSelectedExportStyle() {
    const select = document.getElementById('exportStyleSelect');
    const value = select ? String(select.value || '').toLowerCase() : 'flush';
    return value === 'raised' ? 'raised' : 'flush';
}

function updateBatchOption(key, value) {
    _batchOptions = { ..._batchOptions, [key]: value };
    syncBatchExportControls();
}

function getExportTags() {
    return _selectedIds.size ? state.tags.filter(tag => _selectedIds.has(tag.id)) : state.tags;
}

function setSingleExportStatus(message = '', tone = 'info') {
    const statusEl = document.getElementById('singleExportStatus');
    if (!statusEl) return;
    statusEl.textContent = message;
    statusEl.classList.toggle('visible', Boolean(message));
    statusEl.classList.toggle('is-error', tone === 'error');
    statusEl.classList.toggle('is-success', tone === 'success');
}

function setSingleExportBusyState(isBusy, message = '') {
    _singleExportBusy = Boolean(isBusy);

    const btn = document.getElementById('downloadExportBtn');
    if (btn) {
        btn.disabled = _singleExportBusy;
        btn.textContent = _singleExportBusy ? 'Working...' : 'Download';
        btn.classList.toggle('is-busy', _singleExportBusy);
    }

    const formatSelect = document.getElementById('exportFormatSelect');
    if (formatSelect) formatSelect.disabled = _singleExportBusy;

    const styleSelect = document.getElementById('exportStyleSelect');
    if (styleSelect) styleSelect.disabled = _singleExportBusy;

    if (message) {
        setSingleExportStatus(message, 'info');
    }
}

function syncBatchExportControls() {
    const count = getExportTags().length;
    const button = document.getElementById('exportAllBtn');
    if (button) {
        button.disabled = !_batchExportBusy && !count;
        button.textContent = _batchExportBusy ? 'Cancel' : _selectedIds.size ? `Export ${count} selected` : `Export all ${count}`;
        button.classList.toggle('btn-primary', !_batchExportBusy);
    }
    for (const [key, id] of [['output', 'batchOutput'], ['style', 'batchStyle'], ['bed', 'batchBed']]) {
        const select = document.getElementById(id);
        if (!select) continue;
        select.value = _batchOptions[key];
        select.disabled = _batchExportBusy;
    }
    const bedField = document.getElementById('batchBedField');
    if (bedField) bedField.hidden = _batchOptions.output !== 'plate';
    const styleField = document.getElementById('batchStyleField');
    if (styleField) styleField.hidden = _batchOptions.output === 'svg';

    const statusEl = document.getElementById('batchExportStatus');
    if (statusEl) {
        statusEl.textContent = _batchExportStatus.message || '';
        statusEl.classList.toggle('is-error', _batchExportStatus.tone === 'error');
        statusEl.classList.toggle('is-success', _batchExportStatus.tone === 'success');
    }
}

function setBatchExportStatus(message = '', tone = 'info', isBusy = _batchExportBusy) {
    _batchExportStatus = { message, tone };
    _batchExportBusy = Boolean(isBusy);
    syncBatchExportControls();
}

// ============================================
// RENDERING FUNCTIONS
// ============================================
const UI_ICONS = {
    copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h8"/>',
    trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5"/>'
};

function uiIcon(name) {
    return `<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true">${UI_ICONS[name]}</svg>`;
}

function renderOptions(options, selected) {
    return Object.entries(options)
        .map(([value, label]) => `<option value="${value}" ${value === String(selected) ? 'selected' : ''}>${label}</option>`)
        .join('');
}

function renderExportDock() {
    const beds = Object.fromEntries(Object.entries(PRINT_BEDS).map(([key, bed]) => [key, bed.label]));
    return `
        <section class="export-dock" aria-label="Export">
            <div class="export-dock-inner">
                <div class="field">
                    <label for="batchOutput">Export as</label>
                    <select id="batchOutput" onchange="updateBatchOption('output', this.value)">
                        ${renderOptions({ plate: 'Print plate (one 3MF)', '3mf': 'Separate 3MF files', step: 'STEP files (CAD)', svg: 'SVG outlines' }, _batchOptions.output)}
                    </select>
                </div>
                <div class="field" id="batchBedField">
                    <label for="batchBed">Print bed</label>
                    <select id="batchBed" onchange="updateBatchOption('bed', this.value)">${renderOptions(beds, _batchOptions.bed)}</select>
                </div>
                <div class="field" id="batchStyleField">
                    <label for="batchStyle">Surface</label>
                    <select id="batchStyle" onchange="updateBatchOption('style', this.value)">${renderOptions({ flush: 'Flush', raised: 'Raised' }, _batchOptions.style)}</select>
                </div>
                <div id="batchExportStatus" class="status-text" role="status"></div>
                <button type="button" class="btn btn-primary" id="exportAllBtn" onclick="exportAllTags()">Export</button>
            </div>
        </section>`;
}

function renderTagCard(tag) {
    const name = escapeHtml(tag.name);
    const selected = _selectedIds.has(tag.id);
    const image = `<img data-tag-id="${tag.id}" alt="${name}" ${tag.preview ? `src="${tag.preview}"` : 'hidden'} decoding="async" draggable="false">`;
    return `
        <li class="tag-card ${selected ? 'is-selected' : ''}" data-id="${tag.id}">
            <button type="button" class="tag-stage" onclick="editTag('${tag.id}')" aria-label="Edit ${name}">${renderPlateHtml(tag, image)}</button>
            <div class="tag-info">
                <label class="tag-check"><input type="checkbox" class="tag-select" value="${tag.id}" ${selected ? 'checked' : ''}
                    onchange="toggleTagSelection('${tag.id}', this.checked)" aria-label="Select ${name}"></label>
                <div class="tag-text">
                    <div class="tag-name" title="${name}">${name}</div>
                    <div class="tag-meta">${CONFIG.baseSizes[tag.size].label}${tag.labelShape === 'cullenect' ? ' · Cullenect' : ''}</div>
                </div>
                <button type="button" class="btn-icon" onclick="duplicateTag('${tag.id}')" title="Duplicate" aria-label="Duplicate ${name}">${uiIcon('copy')}</button>
                <button type="button" class="btn-icon" onclick="deleteTag('${tag.id}')" title="Delete" aria-label="Delete ${name}">${uiIcon('trash')}</button>
            </div>
        </li>`;
}

function renderDashboard() {
    const dashboard = document.getElementById('dashboard');
    const total = state.tags.length;
    const { filtered, pageCount, visible } = getVisibleTags();
    const known = new Set(state.tags.map(tag => tag.id));
    for (const id of _selectedIds) if (!known.has(id)) _selectedIds.delete(id);

    const header = `
        <div class="dashboard-header">
            <h2>Your labels <span class="count">${total}</span></h2>
            <div class="button-row">
                <button type="button" class="btn btn-quiet" onclick="importTagsJSON()">Import</button>
                <button type="button" class="btn btn-quiet" onclick="exportTagsJSON()" ${total || _unreadStorageData !== null ? '' : 'disabled'}>Back up</button>
                <button type="button" class="btn btn-quiet" onclick="clearAllTags()" ${total || _unreadStorageData !== null ? '' : 'disabled'}>Clear all</button>
            </div>
        </div>`;

    if (!total) {
        dashboard.innerHTML = header + `
            <div class="empty-state">
                ${renderPlateHtml({ size: '1u' }, '<span class="empty-face">M3×8</span>')}
                <h3>Make your first label</h3>
                <p>Design one with an icon and text, or paste a list to create a whole drawer at once.</p>
                <div class="button-row">
                    <button type="button" class="btn btn-primary" onclick="openEditor()">New label</button>
                    <button type="button" class="btn" onclick="openBulkModal()">Add from a list</button>
                </div>
            </div>`;
        return;
    }

    const start = (_collectionPage - 1) * _collectionPageSize;
    const tools = `
        <div class="collection-tools" role="search" aria-label="Search and select labels">
            <label class="select-shown"><input type="checkbox" id="selectShown" onchange="toggleSelectShown(this.checked)">
                <span>Select ${_collectionFilter.trim() ? 'matches' : 'all'}</span></label>
            <input id="tagSearch" type="search" value="${escapeHtml(_collectionFilter)}" aria-label="Search labels"
                placeholder="Search by name or text" autocomplete="off" oninput="updateTagSearch(this.value)">
            <div id="selectionActions" class="button-row" hidden>
                <span id="selectionCount" class="tag-meta"></span>
                <button type="button" class="btn btn-sm" onclick="clearSelection()">Deselect</button>
                <button type="button" class="btn btn-sm" onclick="deleteSelectedTags()">Delete</button>
            </div>
        </div>`;

    const results = filtered.length ? `
        <ul class="tag-grid">${visible.map(renderTagCard).join('')}</ul>
        <nav class="collection-pagination" aria-label="Label pages" ${total <= COLLECTION_PAGE_SIZE_OPTIONS[0] ? 'hidden' : ''}>
            <span aria-live="polite">${start + 1}–${start + visible.length} of ${filtered.length}</span>
            <button type="button" class="btn btn-sm" id="tagPrevPage" onclick="updateTagPage(${_collectionPage - 1})" ${_collectionPage <= 1 ? 'disabled' : ''}>Previous</button>
            <span>Page ${_collectionPage} of ${pageCount}</span>
            <button type="button" class="btn btn-sm" id="tagNextPage" onclick="updateTagPage(${_collectionPage + 1})" ${_collectionPage >= pageCount ? 'disabled' : ''}>Next</button>
            <label>Per page <select id="tagPageSize" onchange="updateTagPageSize(this.value)">
                ${renderOptions(Object.fromEntries(COLLECTION_PAGE_SIZE_OPTIONS.map(size => [size, size])), _collectionPageSize)}</select></label>
        </nav>` : `
        <div class="empty-state">
            <h3>No labels match “${escapeHtml(_collectionFilter)}”</h3>
            <button type="button" class="btn" onclick="updateTagSearch('')">Clear search</button>
        </div>`;

    dashboard.innerHTML = header + tools + results + renderExportDock();
    syncSelection();
    generateMissingPreviews();
}

function updateStickyUIOffsets() {
    const headerEl = document.querySelector('.header');
    const headerHeight = headerEl ? headerEl.offsetHeight : 64;
    document.documentElement.style.setProperty('--app-header-offset', `${headerHeight}px`);
}

function renderSizeSelector() {
    const container = document.getElementById('sizeSelector');
    container.innerHTML = `
                <div class="field">
                    <label for="sizeSelect">Size</label>
                    <select id="sizeSelect" onchange="selectSize(this.value)">
                        ${Object.entries(CONFIG.baseSizes).map(([key, size]) =>
        `<option value="${key}" ${state.currentSize === key ? 'selected' : ''}>${size.label} (${size.width} × ${size.height} mm)</option>`
    ).join('')}
                    </select>
                </div>
            `;
}

function renderShapeSelector() {
    document.getElementById('shapeSelector').innerHTML = `
                <label for="shapeSelect">Shape</label>
                <select id="shapeSelect" onchange="selectLabelShape(this.value)">
                    ${renderOptions(Object.fromEntries(Object.entries(CONFIG.labelShapes).map(([key, shape]) => [key, shape.label])), state.labelShape)}
                </select>`;
    document.getElementById('shapeHint').textContent = CONFIG.labelShapes[state.labelShape].hint;
}

/** Labels for one set of bins share a shape, so new ones follow the latest. */
function defaultLabelShape() {
    return state.tags[0]?.labelShape || 'classic';
}

function renderLayoutSelectors() {
    const leftContainer = document.getElementById('leftLayoutSelector');
    const rightContainer = document.getElementById('rightLayoutSelector');

    leftContainer.innerHTML = `
                <div class="field">
                    <label for="leftLayoutSelect">Icons</label>
                    <select id="leftLayoutSelect" onchange="selectLeftLayout(this.value)">
                        ${Object.entries(CONFIG.leftLayouts).map(([key, layout]) =>
        `<option value="${key}" ${state.leftLayout === key ? 'selected' : ''}>${layout.label}</option>`
    ).join('')}
                    </select>
                </div>
            `;

    rightContainer.innerHTML = `
                <div class="field">
                    <label for="rightLayoutSelect">Text</label>
                    <select id="rightLayoutSelect" onchange="selectRightLayout(this.value)">
                        ${Object.entries(CONFIG.rightLayouts).map(([key, layout]) =>
        `<option value="${key}" ${state.rightLayout === key ? 'selected' : ''}>${layout.label}</option>`
    ).join('')}
                    </select>
                </div>
            `;
}

function getIconZoneLabel(index) {
    const leftConfig = CONFIG.leftLayouts[state.leftLayout];
    let label = 'Icon';
    if (leftConfig.iconCount === 2) {
        if (leftConfig.arrangement === 'stacked') {
            label = ['Top Icon', 'Bottom Icon'][index];
        } else {
            label = ['Left Icon', 'Right Icon'][index];
        }
    }
    return label;
}

function getTextZoneLabel(index) {
    const rightConfig = CONFIG.rightLayouts[state.rightLayout];
    return rightConfig.textCount === 1 ? 'Text' : `Line ${index + 1}`;
}

function renderSizeSlider(id, label, value, handler) {
    return `
        <div class="field">
            <label for="${id}">${label} <output id="${id}Value">${value}%</output></label>
            <input type="range" id="${id}" min="10" max="100" value="${value}" oninput="${handler}(this.value)">
        </div>`;
}

/** All settings of the label at once; clicking the preview jumps to a control. */
function renderZoneEditor() {
    const panel = document.getElementById('zoneInlineEditor');
    if (!panel) return;
    const iconCount = CONFIG.leftLayouts[state.leftLayout].iconCount;
    const textCount = CONFIG.rightLayouts[state.rightLayout].textCount;
    const colors = getPrintColors(state);

    const icons = Array.from({ length: iconCount }, (_, index) => {
        const icon = state.icons[index];
        const label = getIconZoneLabel(index);
        return `
            <div class="slot-row">
                <button type="button" class="slot-icon" onclick="chooseIcon(${index})" aria-label="Choose ${label}">
                    ${icon ? `<img src="${buildIconUrl(icon.svg, true)}" alt="">` : '<span aria-hidden="true">+</span>'}
                </button>
                <div class="tag-text"><div class="tag-meta">${label}</div><div class="tag-name">${icon ? escapeHtml(getIconDisplayName(icon)) : 'None chosen'}</div></div>
                <button type="button" class="btn btn-sm" onclick="chooseIcon(${index})">${icon ? 'Change' : 'Choose'}</button>
                ${icon ? `<button type="button" class="btn-icon" onclick="clearIcon(${index})" title="Remove" aria-label="Remove ${label}">${uiIcon('trash')}</button>` : ''}
            </div>`;
    }).join('');

    const texts = Array.from({ length: textCount }, (_, index) => `
        <div class="field">
            <label for="textInput${index}">${getTextZoneLabel(index)}</label>
            <input type="text" id="textInput${index}" maxlength="500" autocomplete="off" ${index === 0 ? 'data-autofocus' : ''}
                value="${escapeHtml(state.texts[index])}" oninput="updateText(${index}, this.value)">
        </div>`).join('');

    const alignment = [['left', 'Left'], ['center', 'Center']].map(([value, label]) =>
        `<button type="button" aria-pressed="${state.textAlign === value}" onclick="updateTextAlign('${value}')">${label}</button>`).join('');

    panel.innerHTML = `
        ${textCount ? `<fieldset><legend>Text</legend>${texts}
            <div class="field-pair">
                <div class="field"><span class="field-label">Align</span><div class="segmented">${alignment}</div></div>
                ${renderSizeSlider('textSize', 'Size', state.textSize, 'updateTextSize')}
            </div></fieldset>` : ''}
        ${iconCount ? `<fieldset><legend>Icons</legend>${icons}
            ${renderSizeSlider('iconSize', 'Size', state.iconSize, 'updateIconSize')}</fieldset>` : ''}
        ${!iconCount && !textCount ? '<p class="hint">Choose an icon or text layout to add content.</p>' : ''}
        <fieldset><legend>Filament colors</legend>
            <div class="color-row">
                <label><input type="color" value="${colors.base}" oninput="updateColor('backgroundColor', this.value)"> Base</label>
                <label><input type="color" value="${colors.content}" oninput="updateColor('contentColor', this.value)"> Text and icons</label>
                <button type="button" class="btn btn-sm" onclick="swapColors()">Swap</button>
                <button type="button" class="btn btn-sm" onclick="resetColors()">Reset</button>
            </div></fieldset>`;
}

function openSlotEditorModal() {
    showModal('slotEditorModal');
}

function closeSlotEditorModal() {
    clearTimeout(_iconSearchTimer);
    hideModal('slotEditorModal');
}

async function openIconPicker() {
    if (!state.selectedZone || state.selectedZone.type !== 'icon') return;
    const panel = document.getElementById('slotEditorPanel');
    if (!panel) return;
    beginZoneEditSession();
    renderIconZonePanel(panel, state.selectedZone.index);
    openSlotEditorModal();
}

function renderIconZonePanel(panel, index) {
    const label = getIconZoneLabel(index);
    const pickerState = getIconPickerState(index);
    const results = sortIconResultsForGallery(index, getFilteredIconResults(pickerState));

    panel.innerHTML = `
                <div class="modal-header">
                    <h2>Choose ${label.toLowerCase()}</h2>
                    <button type="button" class="btn-icon" onclick="cancelZoneEdit()" title="Cancel" aria-label="Close icon picker">&times;</button>
                </div>
                <div class="modal-body stack">
                    <div class="icon-search">
                        <input type="search"

                               placeholder="Search icons..."
                               aria-label="Search icons"
                               value="${escapeHtml(pickerState.query)}"
                               oninput="updateIconSearch(this.value, ${index}, this.selectionStart)">
                    </div>
                    ${renderSelectedIconFilters(index, pickerState)}
                    ${renderCurrentIconPickerPills(index, pickerState)}
                    ${renderIconGallery(index, results)}
                </div>
            `;
}

function renderIconFilterPill(label, count, isActive, onClick, extraClass = '') {
    const className = ['icon-picker-pill', isActive ? 'active' : '', extraClass].filter(Boolean).join(' ');
    return `
                <button type="button" class="${className}" aria-pressed="${isActive}" onclick="${onClick}">
                    <span>${escapeHtml(label)}</span>
                    ${typeof count === 'number' ? `<span class="icon-picker-pill-count">${count}</span>` : ''}
                </button>
            `;
}

function getCurrentIconPickerLevel(pickerState) {
    if (!pickerState.categoryToken) return 'category';
    if (!pickerState.subcategoryToken) return 'subcategory';
    return 'refinement';
}

function getCurrentIconPickerOptions(pickerState) {
    const level = getCurrentIconPickerLevel(pickerState);

    if (level === 'category') {
        return {
            level,
            options: getIconCategoryOptions(pickerState.query)
        };
    }

    if (level === 'subcategory') {
        return {
            level,
            options: getIconSubcategoryOptions(pickerState.categoryToken, pickerState.query)
        };
    }

    return {
        level,
        options: getIconRefinementOptions(pickerState)
    };
}

function renderSelectedIconFilters(zoneIndex, pickerState) {
    const pills = [];

    if (pickerState.categoryToken) {
        pills.push(`
                <button type="button"
                        class="icon-picker-pill icon-picker-pill-selected"
                        onclick="setIconPickerCategory(${zoneIndex}, '')"
                        title="Remove category filter">
                    <span>${escapeHtml(formatDisplayName(pickerState.categoryToken))}</span>
                    <span class="icon-picker-pill-remove" aria-hidden="true">&times;</span>
                </button>
            `);
    }

    if (pickerState.subcategoryToken) {
        pills.push(`
                <button type="button"
                        class="icon-picker-pill icon-picker-pill-selected"
                        onclick="setIconPickerSubcategory(${zoneIndex}, '')"
                        title="Remove child filter">
                    <span>${escapeHtml(formatDisplayName(pickerState.subcategoryToken))}</span>
                    <span class="icon-picker-pill-remove" aria-hidden="true">&times;</span>
                </button>
            `);
    }

    (pickerState.activeTokens || []).forEach(token => {
        pills.push(`
                <button type="button"
                        class="icon-picker-pill icon-picker-pill-selected"
                        onclick="toggleIconRefinement(${zoneIndex}, '${escapeInlineJs(token)}')"
                        title="Remove filename filter">
                    <span>${escapeHtml(formatDisplayName(token))}</span>
                    <span class="icon-picker-pill-remove" aria-hidden="true">&times;</span>
                </button>
            `);
    });

    if (!pills.length) return '';

    return `
                <div class="icon-picker-pills icon-picker-pills-selected">
                    ${pills.join('')}
                </div>
            `;
}

function renderCurrentIconPickerPills(zoneIndex, pickerState) {
    const { level, options } = getCurrentIconPickerOptions(pickerState);
    if (!options.length) return '';

    const pills = options.map(option => {
        if (level === 'category') {
            return renderIconFilterPill(
                option.label,
                option.count,
                false,
                `setIconPickerCategory(${zoneIndex}, '${escapeInlineJs(option.token)}')`
            );
        }

        if (level === 'subcategory') {
            return renderIconFilterPill(
                option.label,
                option.count,
                false,
                `setIconPickerSubcategory(${zoneIndex}, '${escapeInlineJs(option.token)}')`
            );
        }

        return renderIconFilterPill(
            option.label,
            option.count,
            false,
            `toggleIconRefinement(${zoneIndex}, '${escapeInlineJs(option.token)}')`,
            'icon-picker-pill-filter'
        );
    });

    return `
                <div class="icon-picker-pills icon-picker-pills-current">
                    ${pills.join('')}
                </div>
            `;
}

function renderIconGallery(zoneIndex, icons) {
    if (ICONS_CATALOG.length === 0) {
        return `<div class="empty-state">
                    No icons found.<br>
                    <small>Add SVG files to Icons_SVG.</small>
                </div>`;
    }

    if (!icons.length) {
        return `<div class="empty-state">
                    No icons match the current filters.<br>
                    <small>Clear a pill or search term to widen the gallery.</small>
                </div>`;
    }

    return `
                <div class="icon-gallery">
                    ${icons.map(icon => `
                        <button type="button"
                                class="icon-gallery-item ${state.icons[zoneIndex] && state.icons[zoneIndex].filename === icon.filename ? 'selected' : ''}"
                                data-filename="${escapeHtml(icon.filename)}"
                                aria-pressed="${Boolean(state.icons[zoneIndex] && state.icons[zoneIndex].filename === icon.filename)}"
                                onclick="selectIconByFilename(${zoneIndex}, '${escapeInlineJs(icon.filename)}')">
                            <div class="icon-gallery-preview">
                                <img src="${buildIconUrl(icon.svg, true)}" alt="" loading="lazy" decoding="async" onerror="this.style.display='none';">
                            </div>
                            <span class="icon-gallery-name">${escapeHtml(icon.displayName)}</span>
                        </button>
                    `).join('')}
                </div>
            `;
}

// Build tagData object from current editor state
function buildTagData() {
    return {
        size: state.currentSize,
        labelShape: state.labelShape,
        leftLayout: state.leftLayout,
        rightLayout: state.rightLayout,
        icons: [...state.icons],
        texts: [...state.texts],
        textAlign: state.textAlign,
        iconSize: state.iconSize,
        textSize: state.textSize,
        contentColor: state.contentColor,
        backgroundColor: state.backgroundColor
    };
}

// Compute clickable zone positions (percentages) from layout geometry
function computeZonePositions() {
    const size = CONFIG.baseSizes[state.currentSize];
    const W = size.width, H = size.height;
    const leftConfig = CONFIG.leftLayouts[state.leftLayout];
    const rightConfig = CONFIG.rightLayouts[state.rightLayout];
    const iconScale = (state.iconSize || 100) / 100;

    const margin = 0.6, gapIconText = 0.25, gapBetween = 0.6;
    const availH = H - 2 * margin;
    const hasIcons = leftConfig.iconCount > 0;
    const hasText = rightConfig.textCount > 0;
    const isTopLayout = leftConfig.arrangement === 'top' && hasText;
    const zones = [];

    if (isTopLayout) {
        // Top layout: icons top half, text bottom half
        if (hasIcons) {
            for (let i = 0; i < leftConfig.iconCount; i++) {
                zones.push({
                    type: 'icon', index: i,
                    left: (i * 100 / leftConfig.iconCount), top: 0,
                    width: 100 / leftConfig.iconCount, height: 50
                });
            }
        }
        if (hasText) {
            for (let i = 0; i < rightConfig.textCount; i++) {
                zones.push({ type: 'text', index: i, left: 0, top: 50 + i * 50 / rightConfig.textCount, width: 100, height: 50 / rightConfig.textCount });
            }
        }
    } else {
        // Horizontal layout — compute icon area width
        let iconEndX = margin;
        if (hasIcons) {
            if (leftConfig.arrangement === 'stacked') {
                const iconSize = (availH - gapBetween) / 2 * iconScale;
                iconEndX = margin + iconSize + gapIconText;
            } else {
                const iconSize = availH * iconScale;
                for (let i = 0; i < leftConfig.iconCount; i++)
                    iconEndX += iconSize + (i < leftConfig.iconCount - 1 ? gapBetween : gapIconText);
            }
            const iconPct = iconEndX / W * 100;
            if (leftConfig.arrangement === 'stacked') {
                for (let i = 0; i < leftConfig.iconCount; i++)
                    zones.push({ type: 'icon', index: i, left: 0, top: i * 50, width: iconPct, height: 50 });
            } else if (leftConfig.iconCount === 1) {
                zones.push({ type: 'icon', index: 0, left: 0, top: 0, width: iconPct, height: 100 });
            } else {
                const half = iconPct / leftConfig.iconCount;
                for (let i = 0; i < leftConfig.iconCount; i++)
                    zones.push({ type: 'icon', index: i, left: i * half, top: 0, width: half, height: 100 });
            }
        }
        if (hasText) {
            const textStartPct = hasIcons ? iconEndX / W * 100 : 0;
            const textWidthPct = 100 - textStartPct;
            if (rightConfig.textCount === 1) {
                zones.push({ type: 'text', index: 0, left: textStartPct, top: 0, width: textWidthPct, height: 100 });
            } else {
                for (let i = 0; i < rightConfig.textCount; i++)
                    zones.push({ type: 'text', index: i, left: textStartPct, top: i * 50, width: textWidthPct, height: 50 });
            }
        }
    }
    return zones;
}

let _renderSeq = 0;
async function renderCanvas() {
    const seq = ++_renderSeq;
    const canvas = document.getElementById('canvas');
    const canvasWrapper = document.getElementById('canvasWrapper');

    const size = CONFIG.baseSizes[state.currentSize];
    canvasWrapper.dataset.shape = state.labelShape;
    canvasWrapper.style.setProperty('--w', size.width);
    canvasWrapper.style.setProperty('--base', getPrintColors(state).base);

    // Generate SVG (same pipeline as table preview and export)
    const tagData = buildTagData();
    const svgString = await generateSVGString(withPrintColors(tagData));
    if (seq !== _renderSeq) return; // newer render in progress, discard
    const dataUrl = svgToDataUrl(svgString);

    // Build overlay zones
    const sel = state.selectedZone;
    const zones = computeZonePositions();
    const overlayHtml = zones.map(z => {
        const isSelected = sel && sel.type === z.type && sel.index === z.index;
        const cls = 'canvas-zone' + (isSelected ? ' slot-selected' : '');
        const isEmpty = z.type === 'icon' ? !state.icons[z.index] : !state.texts[z.index];
        const label = z.type === 'icon' ? getIconZoneLabel(z.index) : getTextZoneLabel(z.index);
        const emptyLabel = isEmpty ? `+ ${label}` : '';
        const emptyCls = isEmpty ? ' canvas-zone-empty' : '';
        return `<button type="button" class="${cls}${emptyCls}" aria-label="Edit ${label}" aria-pressed="${Boolean(isSelected)}" style="left:${z.left}%;top:${z.top}%;width:${z.width}%;height:${z.height}%"
                    onclick="selectZone('${z.type}', ${z.index}); event.stopPropagation();">${emptyLabel}</button>`;
    }).join('');

    const focusedSlot = canvas.querySelector(':focus')?.getAttribute('aria-label');
    canvas.innerHTML = `<img src="${dataUrl}" alt="Label preview"><div class="canvas-overlays">${overlayHtml}</div>`;
    if (focusedSlot) Array.from(canvas.querySelectorAll('button')).find(button => button.getAttribute('aria-label') === focusedSlot)?.focus();
    updateAutoName();
}

function updateAutoName() {
    const nameEl = document.getElementById('autoTagName');
    nameEl.textContent = generateTagName();
}

function captureZoneEditSnapshot() {
    return {
        icons: state.icons.map(icon => icon ? { ...icon } : null),
        texts: [...state.texts],
        textAlign: state.textAlign,
        iconSize: state.iconSize,
        textSize: state.textSize
    };
}

function restoreZoneEditSnapshot(snapshot) {
    state.icons = snapshot.icons.map(icon => icon ? { ...icon } : null);
    state.texts = [...snapshot.texts];
    state.textAlign = snapshot.textAlign;
    state.iconSize = snapshot.iconSize;
    state.textSize = snapshot.textSize;
}

function beginZoneEditSession() {
    _zoneEditSnapshot = captureZoneEditSnapshot();
    _zoneEditDirty = false;
}

function clearZoneEditSession() {
    _zoneEditSnapshot = null;
    _zoneEditDirty = false;
}

function markZoneEditDirty() {
    if (_zoneEditSnapshot) {
        _zoneEditDirty = true;
    }
}

// ============================================
// EVENT HANDLERS
// ============================================
function selectZone(type, index) {
    // Validate zone exists in current layout
    if (type === 'icon') {
        const iconCount = CONFIG.leftLayouts[state.leftLayout].iconCount;
        if (index >= iconCount) return;
    } else if (type === 'text') {
        const textCount = CONFIG.rightLayouts[state.rightLayout].textCount;
        if (index >= textCount) return;
    }

    closeSlotEditorModal();
    clearZoneEditSession();
    state.selectedZone = { type, index };
    renderCanvas();
    if (type === 'icon') openIconPicker();
    else document.getElementById(`textInput${index}`)?.focus();
}

function chooseIcon(index) {
    selectZone('icon', index);
}

function updateColor(key, value) {
    state[key] = value;
    renderCanvas();
}

function resetColors() {
    state.contentColor = undefined;
    state.backgroundColor = undefined;
    renderZoneEditor();
    renderCanvas();
}

function swapColors() {
    const { base, content } = getPrintColors(state);
    state.backgroundColor = content;
    state.contentColor = base;
    renderZoneEditor();
    renderCanvas();
}

function cancelZoneEdit() {
    if (_zoneEditSnapshot && _zoneEditDirty) {
        restoreZoneEditSnapshot(_zoneEditSnapshot);
    }
    if (state.selectedZone && state.selectedZone.type === 'icon') {
        clearIconPickerState(state.selectedZone.index);
    }
    clearZoneEditSession();
    closeSlotEditorModal();
    renderCanvas();
    renderZoneEditor();
}

function openEditor(tagId = null) {
    if (_singleExportBusy || _saveBusy) return;
    state.editingId = tagId;
    state.selectedZone = null;
    clearIconPickerState();
    clearZoneEditSession();
    closeSlotEditorModal();
    setSingleExportBusyState(false);
    setSingleExportStatus('');

    if (tagId) {
        // Load existing tag
        const tag = state.tags.find(t => t.id === tagId);
        if (tag) {
            state.currentSize = tag.size;
            state.labelShape = tag.labelShape || 'classic';
            state.leftLayout = tag.leftLayout;
            state.rightLayout = tag.rightLayout;
            state.icons = [...tag.icons];
            state.texts = [...tag.texts];
            state.textAlign = tag.textAlign === 'left' ? 'left' : 'center';
            state.iconSize = tag.iconSize != null ? tag.iconSize : 100;
            state.textSize = tag.textSize != null ? tag.textSize : 100;
            state.contentColor = tag.contentColor;
            state.backgroundColor = tag.backgroundColor;
            document.getElementById('modalTitle').textContent = 'Edit label';
        }
    } else {
        // New tag defaults
        state.currentSize = '1u';
        state.labelShape = defaultLabelShape();
        state.leftLayout = '1';
        state.rightLayout = '1';
        state.icons = [null, null];
        state.texts = ['', ''];
        state.textAlign = 'center';
        state.iconSize = 100;
        state.textSize = 100;
        state.contentColor = undefined;
        state.backgroundColor = undefined;
        document.getElementById('modalTitle').textContent = 'New label';
        const exportFormatSelect = document.getElementById('exportFormatSelect');
        if (exportFormatSelect) exportFormatSelect.value = '3mf';
        const exportStyleSelect = document.getElementById('exportStyleSelect');
        if (exportStyleSelect) exportStyleSelect.value = 'flush';
    }

    renderSizeSelector();
    renderShapeSelector();
    renderLayoutSelectors();
    renderZoneEditor();
    renderCanvas();
    syncExportOptions();

    _editorBaseline = JSON.stringify(buildTagData());
    showModal('editorModal');
}

function closeEditor(force = false) {
    if (!force && _saveBusy) return;
    if (!force && _singleExportBusy) {
        showNotice('Your download is being prepared. Keep the editor open until it finishes.');
        return;
    }
    if (!force && hasUnsavedChanges() && !confirm('Discard unsaved changes to this label?')) return;
    closeSlotEditorModal();
    hideModal('editorModal');
    state.selectedZone = null;
    clearIconPickerState();
    clearZoneEditSession();
    state.editingId = null;
    setSingleExportBusyState(false);
    setSingleExportStatus('');
}

function selectSize(sizeKey) {
    if (!CONFIG.baseSizes[sizeKey]) return;
    state.currentSize = sizeKey;
    renderSizeSelector();
    renderCanvas();
}

function selectLabelShape(shapeKey) {
    if (!CONFIG.labelShapes[shapeKey]) return;
    state.labelShape = shapeKey;
    renderShapeSelector();
    renderCanvas();
}

function selectLeftLayout(layoutKey) {
    if (!CONFIG.leftLayouts[layoutKey]) return;
    state.leftLayout = layoutKey;
    clearIconPickerState();
    closeSlotEditorModal();
    clearZoneEditSession();
    // Clear icons that exceed the new count
    const iconCount = CONFIG.leftLayouts[layoutKey].iconCount;
    for (let i = iconCount; i < state.icons.length; i++) {
        state.icons[i] = null;
    }
    // Clear selectedZone if icon slot no longer exists
    if (state.selectedZone && state.selectedZone.type === 'icon' && state.selectedZone.index >= iconCount) {
        state.selectedZone = null;
    }
    renderLayoutSelectors();
    renderZoneEditor();
    renderCanvas();
}

function selectRightLayout(layoutKey) {
    if (!CONFIG.rightLayouts[layoutKey]) return;
    state.rightLayout = layoutKey;
    clearIconPickerState();
    closeSlotEditorModal();
    clearZoneEditSession();
    // Clear texts that exceed the new count
    const textCount = CONFIG.rightLayouts[layoutKey].textCount;
    for (let i = textCount; i < state.texts.length; i++) {
        state.texts[i] = '';
    }
    // Clear selectedZone if text slot no longer exists
    if (state.selectedZone && state.selectedZone.type === 'text' && state.selectedZone.index >= textCount) {
        state.selectedZone = null;
    }
    renderLayoutSelectors();
    renderZoneEditor();
    renderCanvas();
}

function updateText(index, value) {
    if (state.texts[index] === value) return;
    state.texts[index] = value;
    markZoneEditDirty();
    renderCanvas();
}

function updateIconSize(value) {
    const nextSize = parseInt(value, 10);
    if (Number.isNaN(nextSize) || state.iconSize === nextSize) return;
    state.iconSize = nextSize;
    markZoneEditDirty();
    const label = document.getElementById('iconSizeValue');
    if (label) label.textContent = `${state.iconSize}%`;
    renderCanvas();
}

function updateTextSize(value) {
    const nextSize = parseInt(value, 10);
    if (Number.isNaN(nextSize) || state.textSize === nextSize) return;
    state.textSize = nextSize;
    markZoneEditDirty();
    const label = document.getElementById('textSizeValue');
    if (label) label.textContent = `${state.textSize}%`;
    renderCanvas();
}

function updateTextAlign(value) {
    const nextAlign = value === 'left' ? 'left' : 'center';
    if (state.textAlign === nextAlign) return;
    state.textAlign = nextAlign;
    markZoneEditDirty();
    renderCanvas();
    if (state.selectedZone && state.selectedZone.type === 'text') {
        renderZoneEditor();
    }
}

function rerenderIconPicker(zoneIndex, { focusSearch = false, cursorPosition = null } = {}) {
    const panel = document.getElementById('slotEditorPanel');
    if (!panel) return;

    renderIconZonePanel(panel, zoneIndex);

    if (!focusSearch) return;

    requestAnimationFrame(() => {
        const searchInput = panel.querySelector('.icon-search input');
        if (!searchInput) return;
        searchInput.focus();
        const position = typeof cursorPosition === 'number' ? cursorPosition : searchInput.value.length;
        searchInput.setSelectionRange(position, position);
    });
}

function updateIconSearch(value, zoneIndex, cursorPosition = null) {
    const pickerState = getIconPickerState(zoneIndex);
    setIconPickerState(zoneIndex, {
        ...pickerState,
        query: value
    });
    clearTimeout(_iconSearchTimer);
    _iconSearchTimer = setTimeout(() => {
        if (document.getElementById('slotEditorModal').classList.contains('active')) {
            rerenderIconPicker(zoneIndex, { focusSearch: true, cursorPosition });
        }
    }, 120);
}

function setIconPickerCategory(zoneIndex, categoryToken) {
    const pickerState = getIconPickerState(zoneIndex);
    const nextCategory = categoryToken === pickerState.categoryToken ? '' : categoryToken;

    setIconPickerState(zoneIndex, {
        ...pickerState,
        categoryToken: nextCategory,
        subcategoryToken: '',
        activeTokens: []
    });
    rerenderIconPicker(zoneIndex);
}

function setIconPickerSubcategory(zoneIndex, subcategoryToken) {
    const pickerState = getIconPickerState(zoneIndex);
    const nextSubcategory = subcategoryToken === pickerState.subcategoryToken ? '' : subcategoryToken;

    setIconPickerState(zoneIndex, {
        ...pickerState,
        subcategoryToken: nextSubcategory,
        activeTokens: []
    });
    rerenderIconPicker(zoneIndex);
}

function toggleIconRefinement(zoneIndex, token) {
    const pickerState = getIconPickerState(zoneIndex);
    const activeTokens = Array.isArray(pickerState.activeTokens) ? [...pickerState.activeTokens] : [];
    const tokenIndex = activeTokens.indexOf(token);

    if (tokenIndex >= 0) {
        activeTokens.splice(tokenIndex, 1);
    } else {
        activeTokens.push(token);
    }

    setIconPickerState(zoneIndex, {
        ...pickerState,
        activeTokens
    });
    rerenderIconPicker(zoneIndex);
}

function selectIconByFilename(zoneIndex, filename) {
    const icon = getIconMetadata(filename);
    if (!icon) return;
    selectIcon(zoneIndex, icon.name, icon.svg, icon.filename);
}

function selectIcon(zoneIndex, name, svg, filename) {
    const current = state.icons[zoneIndex];
    if (current && current.filename === filename && current.name === name && current.svg === svg) {
        clearIconPickerState(zoneIndex);
        clearZoneEditSession();
        closeSlotEditorModal();
        return;
    }
    state.icons[zoneIndex] = { name, svg, filename };
    clearIconPickerState(zoneIndex);
    markZoneEditDirty();
    renderCanvas();
    renderZoneEditor();
    clearZoneEditSession();
    closeSlotEditorModal();
}

function clearIcon(index) {
    if (!state.icons[index]) return;
    state.icons[index] = null;
    clearIconPickerState(index);
    markZoneEditDirty();
    renderCanvas();
    renderZoneEditor();
}

async function saveTag(closeAfterSave = true) {
    if (_saveBusy) return false;
    const name = generateTagName();

    if (name === 'Untitled') {
        showNotice('Add an icon or text before saving.', 'error');
        return false;
    }

    const tagData = {
        id: state.editingId || generateId(),
        name: name,
        size: state.currentSize,
        labelShape: state.labelShape,
        leftLayout: state.leftLayout,
        rightLayout: state.rightLayout,
        icons: [...state.icons],
        texts: [...state.texts],
        textAlign: state.textAlign,
        iconSize: state.iconSize,
        textSize: state.textSize,
        contentColor: state.contentColor,
        backgroundColor: state.backgroundColor,
        updatedAt: Date.now()
    };

    _saveBusy = true;
    const saveRevision = _collectionRevision;
    document.querySelectorAll('.modal-primary-actions button').forEach(button => { button.disabled = true; });
    const editingId = state.editingId;
    const savedSnapshot = JSON.stringify(buildTagData());
    const nextTags = [...state.tags];
    // Generate SVG preview image
    try {
        const svgString = await generateSVGString(withPrintColors(tagData));
        tagData.preview = svgToDataUrl(svgString);
        tagData.previewVersion = PREVIEW_SCHEMA_VERSION;
    } catch (e) {
        console.error('Failed to generate preview:', e);
    }

    // Clear All may have been confirmed while preview generation was pending.
    // Never allow that stale save to repopulate the collection.
    if (saveRevision !== _collectionRevision) {
        _saveBusy = false;
        document.querySelectorAll('.modal-primary-actions button').forEach(button => { button.disabled = false; });
        return false;
    }

    if (editingId) {
        // Update existing
        const index = nextTags.findIndex(t => t.id === editingId);
        if (index !== -1) {
            tagData.createdAt = nextTags[index].createdAt;
            nextTags[index] = tagData;
        }
    } else {
        // Add new
        tagData.createdAt = Date.now();
        nextTags.unshift(tagData);
    }

    const persisted = saveToStorage(nextTags);
    _saveBusy = false;
    document.querySelectorAll('.modal-primary-actions button').forEach(button => { button.disabled = false; });
    if (!persisted) return false;
    _collectionRevision++;
    state.tags = nextTags;
    state.editingId = tagData.id;
    _editorBaseline = savedSnapshot;
    renderDashboard();
    showNotice('Label saved on this device.', 'success');
    if (closeAfterSave && !hasUnsavedChanges()) {
        closeEditor(true);
    }
    return true;
}

async function saveAndNew() {
    const saved = await saveTag(false);
    if (!saved) return;

    // Stay in the form and keep the current content as a template for the next tag
    state.editingId = null;
    document.getElementById('modalTitle').textContent = 'New label';
}

function sanitizeFileName(name) {
    return (name || 'label').replace(/[^a-zA-Z0-9]+/g, '_').slice(0, 80) || 'label';
}

function triggerBlobDownload(blob, fileName) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.rel = 'noopener';
    a.style.display = 'none';
    document.body.appendChild(a);
    // Use RAF so the element is in DOM before click dispatch (more reliable on some browsers).
    requestAnimationFrame(() => {
        a.click();
        document.body.removeChild(a);
    });
    // Keep URL alive long enough for browsers that start reading asynchronously.
    setTimeout(() => URL.revokeObjectURL(url), 30000);
}

function buildCurrentTagForExport() {
    return {
        name: generateTagName(),
        ...buildTagData()
    };
}

function getSelectedExportFormat() {
    const select = document.getElementById('exportFormatSelect');
    const value = select ? String(select.value || '').toLowerCase() : '3mf';
    if (value === 'step' || value === 'svg' || value === '3mf') {
        return value;
    }
    return '3mf';
}

function syncExportOptions() {
    const field = document.getElementById('exportStyleField');
    if (field) field.hidden = getSelectedExportFormat() === 'svg';
}

async function downloadCurrentExport() {
    if (_singleExportBusy) return;

    const format = getSelectedExportFormat();
    const styleVal = getSelectedExportStyle();
    try {
        const tagData = buildCurrentTagForExport();
        const upperFormat = format.toUpperCase();
        setSingleExportBusyState(true, `Preparing ${upperFormat} download... this can take a little while.`);

        await downloadTag(tagData, format, styleVal);

        setSingleExportStatus(`${upperFormat} download started.`, 'success');
    } catch (err) {
        console.error('Export failed:', err);
        const isTimeout = err && err.name === 'AbortError';
        const formatLabel = format === '3mf' ? '3MF' : format.toUpperCase();
        const msg = isTimeout
            ? `${formatLabel} export timed out after 90 seconds.`
            : `Failed to export ${formatLabel}: ${err && err.message ? err.message : 'Unknown error'}`;
        setSingleExportStatus(msg, 'error');
    } finally {
        setSingleExportBusyState(false);
    }
}

// ============================================
// CONTOUR EXTRACTION FOR STEP EXPORT
// ============================================

async function svgToImageData(svgString, widthMM, heightMM, pxPerMM) {
    return new Promise((resolve, reject) => {
        const widthPx = widthMM * pxPerMM;
        const heightPx = heightMM * pxPerMM;

        const img = new Image();
        img.onload = () => {
            const canvas = document.createElement('canvas');
            canvas.width = widthPx;
            canvas.height = heightPx;
            const ctx = canvas.getContext('2d');

            // Draw white background
            ctx.fillStyle = 'white';
            ctx.fillRect(0, 0, widthPx, heightPx);

            // Draw the SVG text and icons (assuming they are black)
            ctx.drawImage(img, 0, 0, widthPx, heightPx);

            const imageData = ctx.getImageData(0, 0, widthPx, heightPx);
            resolve(imageData);
        };
        img.onerror = (e) => reject(new Error('Failed to load SVG into Image for contour extraction'));
        img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svgString);
    });
}

/** Label artwork as font-free vector outlines. Geometry exports use black on
 *  white; pass colours to get a finished drawing including the background. */
async function generateContourSVGString(tagData, { contentColor = 'black', backgroundColor = null } = {}) {
    const contentSvgString = await generateSVGString(tagData, true);
    const { width, height } = CONFIG.baseSizes[tagData.size];
    const pxPerMM = 28;

    const imageData = await svgToImageData(contentSvgString, width, height, pxPerMM);
    const shapes = traceShapes(imageData, pxPerMM);
    if (!shapes.length) throw new Error('This label is empty. Add an icon or text first.');

    const paths = shapes
        .map(shape => `<path fill="${escapeXml(contentColor)}" fill-rule="evenodd" d="${shapeToPathData(shape)}"/>`)
        .join('\n');
    const background = backgroundColor ? `<rect width="${width}" height="${height}" fill="${escapeXml(backgroundColor)}"/>\n` : '';
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}mm" height="${height}mm" viewBox="0 0 ${width} ${height}">\n${background}${paths}\n</svg>`;
}

const EXPORT_RETRY_STATUSES = new Set([429, 503]);
const EXPORT_RETRY_AFTER_CAP_MS = 15000;
const EXPORT_TIMEOUT_MS = 90000;

function getRetryAfterDelayMs(value, now = Date.now()) {
    if (value == null || value === '') return 0;
    const seconds = Number(String(value).trim());
    if (Number.isFinite(seconds)) return Math.max(0, Math.min(EXPORT_RETRY_AFTER_CAP_MS, seconds * 1000));
    const timestamp = Date.parse(String(value));
    if (!Number.isFinite(timestamp)) return 0;
    return Math.max(0, Math.min(EXPORT_RETRY_AFTER_CAP_MS, timestamp - now));
}

function createExportAbortError() {
    const error = new Error('The export request was cancelled or timed out.');
    error.name = 'AbortError';
    return error;
}

function waitForExportRetry(delayMs, signal) {
    if (signal.aborted) return Promise.reject(createExportAbortError());
    if (delayMs <= 0) return Promise.resolve();
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            signal.removeEventListener('abort', onAbort);
            resolve();
        }, delayMs);
        const onAbort = () => {
            clearTimeout(timer);
            signal.removeEventListener('abort', onAbort);
            reject(createExportAbortError());
        };
        signal.addEventListener('abort', onAbort, { once: true });
    });
}

async function readExportResponseError(response) {
    let message = '';
    try { message = await response.text(); } catch (error) { /* use the HTTP status below */ }
    try {
        const { detail } = JSON.parse(message);
        message = typeof detail === 'string' ? detail : 'The server rejected this label.';
    } catch (error) { /* not JSON: show the text itself */ }
    const error = new Error(message || `HTTP ${response.status}`);
    error.name = 'ExportHttpError';
    error.status = response.status;
    return error;
}

// Keep retry/backoff policy in one place so single and batch geometry exports
// share the same total timeout and never resubmit a different geometry mode
// just because the server is rate-limiting or unavailable.
async function fetchExportWithRetry(url, options = {}, {
    timeoutMs = EXPORT_TIMEOUT_MS,
    maxRetries = 3,
    signal: externalSignal = null,
    sleep = waitForExportRetry,
    consume = null
} = {}) {
    const controller = new AbortController();
    const abortFromCaller = () => controller.abort();
    if (externalSignal) {
        if (externalSignal.aborted) controller.abort();
        else externalSignal.addEventListener('abort', abortFromCaller, { once: true });
    }
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    const deadline = Date.now() + timeoutMs;
    try {
        for (let attempt = 0; ; attempt++) {
            if (controller.signal.aborted) throw createExportAbortError();
            let response;
            try {
                response = await fetch(url, { ...options, signal: controller.signal });
            } catch (error) {
                if (controller.signal.aborted || error?.name === 'AbortError') throw error;
                throw error;
            }
            if (response.ok) {
                const value = consume ? await consume(response) : response;
                if (controller.signal.aborted) throw createExportAbortError();
                return value;
            }
            if (!EXPORT_RETRY_STATUSES.has(response.status) || attempt >= maxRetries) {
                throw await readExportResponseError(response);
            }
            const remainingMs = Math.max(0, deadline - Date.now());
            if (remainingMs <= 0) throw createExportAbortError();
            const retryAfter = response.headers?.get?.('Retry-After');
            const delayMs = Math.min(getRetryAfterDelayMs(retryAfter), remainingMs);
            await sleep(delayMs, controller.signal);
        }
    } finally {
        clearTimeout(timeoutId);
        externalSignal?.removeEventListener('abort', abortFromCaller);
    }
}

/** Build one CAD file. Outlines always come from the rendered label, so what
 *  is previewed is what gets built; there is no reduced-geometry fallback. */
async function getTagCadBlob(tagData, format, styleVal = 'flush') {
    const size = CONFIG.baseSizes[tagData.size];
    if (!size) throw new Error(`Invalid label size: ${tagData.size}`);
    const colors = getPrintColors(tagData);
    const svgString = await generateContourSVGString(tagData);
    const formData = new FormData();
    formData.append('svg_file', new Blob([svgString], { type: 'image/svg+xml' }), 'label.svg');
    formData.append('width', size.width);
    formData.append('height', size.height);
    formData.append('style', styleVal);
    formData.append('base_color', colors.base);
    formData.append('content_color', colors.content);
    formData.append('label_shape', tagData.labelShape || 'classic');
    const blob = await fetchExportWithRetry(`/api/export_${format}`, {
        method: 'POST',
        body: formData
    }, { consume: response => response.blob() });
    if (!blob || blob.size === 0) throw new Error(`Server returned an empty ${format.toUpperCase()} file`);
    return blob;
}

async function downloadTag(tagData, format, styleVal = 'flush') {
    const blob = await getTagBlobForFormat(tagData, format, styleVal);
    triggerBlobDownload(blob, `${sanitizeFileName(tagData.name)}.${format}`);
}

async function getTagBlobForFormat(tagData, format, styleVal = 'flush') {
    if (format === 'svg') return await exportTagSVG(tagData);
    return await getTagCadBlob(tagData, format, styleVal);
}

function getBatchConcurrency(format) {
    const cores = Number(globalThis.navigator?.hardwareConcurrency) || 4;
    // CAD jobs are serialized by the server; SVGs are rendered in the browser.
    return format === 'svg' ? Math.max(2, Math.min(8, cores)) : 2;
}

function buildBatchFileName(tag, index, format) {
    const safeName = sanitizeFileName(tag.name || `tag_${index + 1}`);
    return `${index + 1}_${safeName}.${format}`;
}

function cloneBatchTag(tag) {
    return {
        ...tag,
        icons: Array.isArray(tag.icons) ? tag.icons.map(icon => icon ? { ...icon } : null) : [null, null],
        texts: Array.isArray(tag.texts) ? [...tag.texts] : ['', '']
    };
}

async function runParallelBatchExport(tags, format, styleVal) {
    // Snapshot before workers start so edits/deletes during a long export do
    // not alter payloads, filenames, or the number of requested files.
    const snapshot = tags.map(cloneBatchTag);
    const total = snapshot.length;
    const results = new Array(total);
    const failures = [];
    const workerCount = Math.max(1, Math.min(total, getBatchConcurrency(format)));
    let nextIndex = 0;
    let completed = 0;

    const worker = async () => {
        while (true) {
            const i = nextIndex++;
            if (i >= total) return;
            const tag = snapshot[i];
            try {
                const blob = await getTagBlobForFormat(tag, format, styleVal);
                results[i] = { filename: buildBatchFileName(tag, i, format), blob };
            } catch (error) {
                failures.push({ index: i, tag, error });
            } finally {
                completed += 1;
                setBatchExportStatus(`Exporting ${format.toUpperCase()} files... (${completed}/${total})`, 'info', true);
            }
        }
    };

    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    if (failures.length) {
        failures.sort((a, b) => a.index - b.index);
        const details = failures.slice(0, 3).map(({ index, tag, error }) =>
            `${index + 1}_${sanitizeFileName(tag.name || 'tag')}: ${error?.message || String(error)}`
        );
        const suffix = failures.length > 3 ? ` (+${failures.length - 3} more)` : '';
        const batchError = new Error(`Batch ${format.toUpperCase()} export failed for ${failures.length} file${failures.length === 1 ? '' : 's'}: ${details.join(' | ')}${suffix}`);
        batchError.failures = failures;
        batchError.partialResults = results.filter(Boolean);
        throw batchError;
    }
    return results;
}

async function exportAllTags() {
    if (_batchExportBusy) {
        _batchAbort?.abort();
        return;
    }
    const tags = getExportTags();
    if (!tags.length) return;
    const { output, style, bed } = _batchOptions;
    _batchAbort = new AbortController();
    setBatchExportStatus('Preparing labels…', 'info', true);
    try {
        const files = await exportCollectionFiles(tags, {
            output, style, bed: PRINT_BEDS[bed], signal: _batchAbort.signal,
            onProgress: message => setBatchExportStatus(message, 'info', true)
        });
        if (_batchAbort.signal.aborted) throw createExportAbortError();
        if (files.length === 1) {
            triggerBlobDownload(files[0].blob, files[0].filename);
        } else {
            setBatchExportStatus('Creating ZIP archive…', 'info', true);
            const zip = new JSZip();
            files.forEach(file => zip.file(file.filename, file.blob));
            const compression = output === 'step' || output === 'svg' ? 'DEFLATE' : 'STORE';
            triggerBlobDownload(await zip.generateAsync({ type: 'blob', compression }), `infinitygrid_${output}_labels.zip`);
        }
        setBatchExportStatus(`Exported ${tags.length} label${tags.length === 1 ? '' : 's'}.`, 'success', false);
    } catch (error) {
        if (_batchAbort.signal.aborted) {
            setBatchExportStatus('Export cancelled.', 'info', false);
        } else {
            console.error('Batch export failed:', error);
            const reason = error?.name === 'AbortError' ? 'it timed out after 90 seconds. Try fewer labels.' : error?.message || 'unknown error';
            setBatchExportStatus(`Export failed: ${reason}`, 'error', false);
        }
    }
}

function toggleTagSelection(tagId, selected) {
    if (selected) _selectedIds.add(tagId);
    else _selectedIds.delete(tagId);
    syncSelection();
}

function toggleSelectShown(selected) {
    // "Select all" follows the search across every page, not just this page.
    for (const tag of getFilteredTags()) {
        if (selected) _selectedIds.add(tag.id);
        else _selectedIds.delete(tag.id);
    }
    syncSelection();
}

function clearSelection() {
    _selectedIds.clear();
    syncSelection();
}

function syncSelection() {
    document.querySelectorAll('.tag-select').forEach(box => {
        box.checked = _selectedIds.has(box.value);
        box.closest('.tag-card')?.classList.toggle('is-selected', box.checked);
    });
    const filtered = getFilteredTags();
    const chosen = filtered.filter(tag => _selectedIds.has(tag.id)).length;
    const all = document.getElementById('selectShown');
    if (all) {
        all.checked = chosen > 0 && chosen === filtered.length;
        all.indeterminate = chosen > 0 && chosen < filtered.length;
    }
    const actions = document.getElementById('selectionActions');
    if (actions) actions.hidden = !_selectedIds.size;
    const count = document.getElementById('selectionCount');
    if (count) count.textContent = `${_selectedIds.size} selected`;
    syncBatchExportControls();
}

function duplicateTag(tagId) {
    const index = state.tags.findIndex(tag => tag.id === tagId);
    if (index < 0) return;
    const { updatedAt, ...original } = cloneBatchTag(state.tags[index]);
    const previous = state.tags;
    const copy = { ...original, id: generateId(), createdAt: Date.now() };
    if (commitTags([...previous.slice(0, index + 1), copy, ...previous.slice(index + 1)])) {
        offerUndo('Label duplicated.', previous);
    }
}

function editTag(tagId) {
    openEditor(tagId);
}

function deleteTag(tagId) {
    removeTags(new Set([tagId]));
}

function deleteSelectedTags() {
    removeTags(new Set(_selectedIds));
}

function removeTags(ids) {
    const previous = state.tags;
    const remaining = previous.filter(tag => !ids.has(tag.id));
    const removed = previous.length - remaining.length;
    if (!removed) return;
    if (commitTags(remaining)) offerUndo(removed === 1 ? 'Label deleted.' : `${removed} labels deleted.`, previous);
}

function clearAllTags() {
    if (state.tags.length === 0 && _unreadStorageData === null) return;
    const modal = document.getElementById('clearConfirmModal');
    if (modal) {
        const message = document.getElementById('clearConfirmMessage');
        if (message) message.textContent = _unreadStorageData !== null && state.tags.length === 0
            ? 'The saved collection is unreadable. Confirming permanently deletes that raw local backup and resets the collection. Export JSON first if you may need to recover it.'
            : `This permanently deletes all ${state.tags.length} labels from this device, including those outside the current search or page. Only a backup can bring them back.`;
        showModal('clearConfirmModal');
        return;
    }
    if (!confirm(`Clear all ${state.tags.length} tags from the list?`)) return;
    executeClearAllTags();
}

function closeClearAllModal() {
    hideModal('clearConfirmModal');
}

function confirmClearAll() {
    closeClearAllModal();
    executeClearAllTags();
}

function executeClearAllTags() {
    // Advance before persistence so any pending Save that captured the old
    // collection revision becomes stale and cannot resurrect labels.
    _collectionRevision++;
    _previewGeneration++;
    _previewQueue = [];
    if (!saveToStorage([], { allowUnreadRecoveryReset: true })) return false;
    _unreadStorageData = null;
    state.tags = [];
    _selectedIds.clear();
    _collectionFilter = '';
    _collectionPage = 1;
    renderDashboard();
    showNotice('All labels were removed from this device.', 'success');
    return true;
}

// ============================================
// SVG EXPORT
// ============================================

async function generateSVGString(tagData, forceBlack = false) {
    await ensureTextFontLoaded();
    const fontCSS = await getEmbeddedFontCSS();

    const size = CONFIG.baseSizes[tagData.size];
    const leftConfig = CONFIG.leftLayouts[tagData.leftLayout];
    const rightConfig = CONFIG.rightLayouts[tagData.rightLayout];

    const contentColor = forceBlack ? 'black' : (tagData.contentColor || 'black');
    const bgColor = forceBlack ? 'white' : (tagData.backgroundColor || 'white');

    // Dimensions in mm
    const width = size.width;
    const height = size.height;

    // Spacing constants (in mm)
    const margin = 0.6;
    const gapIconText = 0.25;
    const gapBetween = 0.6;

    // Calculate available space
    const availableHeight = height - (2 * margin); // 9.3mm for single items
    const iconScale = (tagData.iconSize != null ? tagData.iconSize : 100) / 100;
    const textScale = (tagData.textSize != null ? tagData.textSize : 100) / 100;
    const textAlign = tagData.textAlign === 'left' ? 'left' : 'center';

    // Start building SVG
    let svgContent = `<rect x="0" y="0" width="${width}" height="${height}" fill="${bgColor}" />`;
    let currentX = margin;

    const hasIcons = leftConfig.iconCount > 0;
    const hasText = rightConfig.textCount > 0;
    const isTopLayout = leftConfig.arrangement === 'top' && hasText;

    if (isTopLayout) {
        // Vertical layout: icons on top, text below (tight spacing)
        const topMargin = 0.3;
        const topGap = 0.3;
        const itemHeight = (height - topMargin * 2 - topGap) / 2; // 4.8mm each

        // Icons section (centered at top)
        if (hasIcons) {
            const iconSize = itemHeight * iconScale;
            const iconGap = 0.3;
            const totalIconsWidth = (leftConfig.iconCount * iconSize) + ((leftConfig.iconCount - 1) * iconGap);
            let iconX = (width - totalIconsWidth) / 2;
            const iconY = topMargin + (itemHeight - iconSize) / 2;

            for (let i = 0; i < leftConfig.iconCount; i++) {
                const icon = tagData.icons[i];
                if (icon) {
                    svgContent += await createIconSVGElement(icon.svg, iconX, iconY, iconSize, iconSize, contentColor);
                }
                iconX += iconSize + iconGap;
            }
        }

        // Text section (centered below)
        if (hasText) {
            const textY = topMargin + itemHeight + topGap;
            const rowGap = rightConfig.textCount === 2 ? topGap : 0;
            const rowHeight = (itemHeight - rowGap) / rightConfig.textCount;
            const textHeight = rowHeight * textScale;
            const availableTextWidth = width - (2 * margin);
            for (let i = 0; i < rightConfig.textCount; i++) {
                const text = tagData.texts[i] || '';
                if (!text) continue;
                const rowCenter = textY + i * (rowHeight + rowGap) + rowHeight / 2;
                const fontSize = calculateFontSize(text, availableTextWidth, textHeight);
                if (textAlign === 'left') {
                    const leftTextX = getVisualTextStartX(text, margin, fontSize);
                    svgContent += createTextSVGElement(text, leftTextX, rowCenter, fontSize, 'start', contentColor);
                } else {
                    svgContent += createTextSVGElement(text, width / 2, rowCenter, fontSize, 'middle', contentColor);
                }
            }
        }
    } else {
        // Horizontal layout: icons left, text right

        // Icons section
        if (hasIcons) {
            if (leftConfig.arrangement === 'stacked') {
                // Stacked icons
                const iconHeight = (availableHeight - gapBetween) / 2;
                const iconSize = iconHeight * iconScale;
                const offsetY = (iconHeight - iconSize) / 2;
                let iconY = margin + offsetY;

                for (let i = 0; i < leftConfig.iconCount; i++) {
                    const icon = tagData.icons[i];
                    if (icon) {
                        svgContent += await createIconSVGElement(icon.svg, currentX, iconY, iconSize, iconSize, contentColor);
                    }
                    iconY += iconHeight + gapBetween;
                }
                currentX += iconSize + gapIconText;
            } else {
                // Side by side icons
                const iconSize = availableHeight * iconScale;
                const iconY = margin + (availableHeight - iconSize) / 2;

                for (let i = 0; i < leftConfig.iconCount; i++) {
                    const icon = tagData.icons[i];
                    if (icon) {
                        svgContent += await createIconSVGElement(icon.svg, currentX, iconY, iconSize, iconSize, contentColor);
                    }
                    currentX += iconSize + (i < leftConfig.iconCount - 1 ? gapBetween : gapIconText);
                }
            }
        }

        // Text section
        if (hasText) {
            const textX = currentX;
            const availableTextWidth = width - textX - margin;

            if (rightConfig.textCount === 1) {
                // Single line
                const textHeight = availableHeight * textScale;
                const text = tagData.texts[0] || '';
                if (text) {
                    const fontSize = calculateFontSize(text, availableTextWidth, textHeight);
                    if (textAlign === 'center') {
                        const centerTextX = textX + (availableTextWidth / 2);
                        svgContent += createTextSVGElement(text, centerTextX, height / 2, fontSize, 'middle', contentColor);
                    } else {
                        const visualTextX = getVisualTextStartX(text, textX, fontSize);
                        svgContent += createTextSVGElement(text, visualTextX, height / 2, fontSize, 'start', contentColor);
                    }
                }
            } else {
                // Two lines
                const rowHeight = (availableHeight - gapBetween) / 2;
                const lineHeight = rowHeight * textScale;
                for (let i = 0; i < 2; i++) {
                    const text = tagData.texts[i] || '';
                    if (text) {
                        const textY = margin + (i * (rowHeight + gapBetween)) + rowHeight / 2;
                        const fontSize = calculateFontSize(text, availableTextWidth, lineHeight);
                        if (textAlign === 'center') {
                            const centerTextX = textX + (availableTextWidth / 2);
                            svgContent += createTextSVGElement(text, centerTextX, textY, fontSize, 'middle', contentColor);
                        } else {
                            const visualTextX = getVisualTextStartX(text, textX, fontSize);
                            svgContent += createTextSVGElement(text, visualTextX, textY, fontSize, 'start', contentColor);
                        }
                    }
                }
            }
        }
    }

    // Create final SVG
    return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg"
     width="${width}mm"
     height="${height}mm"
     viewBox="0 0 ${width} ${height}">
  <style>
    ${fontCSS}
    text { font-family: "StickerText", "Bungee", "Arial Black", Arial, sans-serif; font-weight: 400; }
  </style>
  ${svgContent}
</svg>`;
}

async function exportTagSVG(tagData) {
    // Outlines instead of <text>: laser, plotter and CAD tools ignore embedded fonts.
    const svg = await generateContourSVGString(tagData, {
        contentColor: tagData.contentColor || 'black',
        backgroundColor: tagData.backgroundColor || 'white'
    });
    return new Blob([svg], { type: 'image/svg+xml' });
}

let _iconIdCounter = 0;

async function createIconSVGElement(svgPath, x, y, w, h, color = 'black') {
    // Try to fetch and embed the SVG content
    try {
        const svgText = await getIconSource(svgPath);
            const parser = new DOMParser();
            const doc = parser.parseFromString(svgText, 'image/svg+xml');
            const svgEl = doc.querySelector('svg');

            if (svgEl) {
                const viewBox = svgEl.getAttribute('viewBox') || `0 0 ${w} ${h}`;
                let innerContent = svgEl.innerHTML;

                // Make IDs unique to avoid conflicts between multiple icons
                const uid = 'ic' + (++_iconIdCounter);
                innerContent = innerContent.replace(/\bid="([^"]*)"/g, `id="${uid}_$1"`);
                innerContent = innerContent.replace(/url\(#([^)]*)\)/g, `url(#${uid}_$1)`);
                innerContent = innerContent.replace(/href="#([^"]*)"/g, `href="#${uid}_$1"`);

                // Use nested <svg> — the browser handles viewBox mapping natively,
                // including masks, clips, defs, and non-zero viewBox origins.
                const icon = `<svg x="${x}" y="${y}" width="${w}" height="${h}" viewBox="${viewBox}" overflow="hidden">${innerContent}</svg>\n`;
                if (color === 'black') return icon;
                // Icons are drawn black on white or transparent. Turn darkness
                // into opacity and fill it, so white cut-outs show the base.
                return `<filter id="${uid}_tint" x="0" y="0" width="100%" height="100%" color-interpolation-filters="sRGB"><feColorMatrix values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  -0.2126 -0.7152 -0.0722 1 0" result="ink"/><feFlood flood-color="${escapeXml(color)}"/><feComposite operator="in" in2="ink"/></filter><g filter="url(#${uid}_tint)">${icon}</g>\n`;
            }
    } catch (e) {
        console.error('Error loading SVG:', e);
    }

    // Fallback: draw a rectangle placeholder
    return `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="black" />\n`;
}

const TEXT_FONT_WEIGHT = 400;
const TEXT_FONT_FAMILY = '"StickerText", "Bungee", "Arial Black", Arial, sans-serif';
const TEXT_FONT_LOAD_SPEC = '400 16px "StickerText"';
const SVG_TEXT_SCALE = 1.2;
const TEXT_STROKE_RATIO = 0.04;
const TEXT_FIT_WIDTH_RATIO = 0.96;
const TEXT_FIT_HEIGHT_CAP = 0.9;
const _textMeasureCanvas = document.createElement('canvas');
const _textMeasureCtx = _textMeasureCanvas.getContext('2d');
let _textFontLoadPromise = null;
let _embeddedFontPromise = null;

function getEmbeddedFontCSS() {
    if (!_embeddedFontPromise) {
        _embeddedFontPromise = fetch('/assets/fonts/Bungee-Regular.ttf')
            .then(response => {
                if (!response.ok) throw new Error('The label font could not be loaded. Please reload and try again.');
                return response.arrayBuffer();
            }).then(buffer => {
                const bytes = new Uint8Array(buffer);
                let binary = '';
                for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
                return `@font-face { font-family: StickerText; src: url(data:font/ttf;base64,${btoa(binary)}) format('truetype'); font-weight: 400; }`;
            }).catch(error => {
                _embeddedFontPromise = null;
                throw error;
            });
    }
    return _embeddedFontPromise;
}

async function ensureTextFontLoaded() {
    if (!document.fonts || !document.fonts.load) return;
    if (!_textFontLoadPromise) {
        _textFontLoadPromise = document.fonts.load(TEXT_FONT_LOAD_SPEC).catch(() => { });
    }
    await _textFontLoadPromise;
}

function getTextMetrics(text, fontSize) {
    if (!_textMeasureCtx || !text || !fontSize) {
        return { width: 0, left: 0 };
    }

    _textMeasureCtx.font = `${TEXT_FONT_WEIGHT} ${fontSize}px ${TEXT_FONT_FAMILY}`;
    const metrics = _textMeasureCtx.measureText(text);
    const hasBoxMetrics = Number.isFinite(metrics.actualBoundingBoxLeft) && Number.isFinite(metrics.actualBoundingBoxRight);

    if (hasBoxMetrics) {
        return {
            width: metrics.actualBoundingBoxLeft + metrics.actualBoundingBoxRight,
            left: metrics.actualBoundingBoxLeft
        };
    }

    return {
        width: metrics.width,
        left: 0
    };
}

function getVisualTextStartX(text, targetLeftX, fontSize) {
    if (!text || fontSize <= 0) {
        return targetLeftX;
    }

    const svgFontSize = fontSize * SVG_TEXT_SCALE;
    const metrics = getTextMetrics(text, svgFontSize);
    return targetLeftX + metrics.left;
}

function createTextSVGElement(text, x, y, fontSize, anchor, color = 'black') {
    const svgFontSize = fontSize * SVG_TEXT_SCALE;
    const strokeWidth = Math.max(0.04, svgFontSize * TEXT_STROKE_RATIO);
    return `<text x="${x}" y="${y}" font-size="${svgFontSize}" text-anchor="${anchor}" dominant-baseline="central" fill="${escapeXml(color)}" stroke="${escapeXml(color)}" stroke-width="${strokeWidth}" paint-order="stroke fill">${escapeXml(text)}</text>\n`;
}

function calculateFontSize(text, availableWidth, maxHeight) {
    if (!text || availableWidth <= 0 || maxHeight <= 0) {
        return 0;
    }

    const usableWidth = availableWidth * TEXT_FIT_WIDTH_RATIO;
    const cappedMaxHeight = maxHeight * TEXT_FIT_HEIGHT_CAP;

    let min = 0;
    let max = cappedMaxHeight;
    let best = 0;

    for (let i = 0; i < 14; i++) {
        const mid = (min + max) / 2;
        const svgFontSize = mid * SVG_TEXT_SCALE;
        const metrics = getTextMetrics(text, svgFontSize);

        if (metrics.width <= usableWidth) {
            best = mid;
            min = mid;
        } else {
            max = mid;
        }
    }

    return Math.min(cappedMaxHeight, best);
}

function escapeXml(text) {
    return text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

function downloadJSONText(jsonText, fileName) {
    const blob = new Blob([jsonText], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
}

function openJSONExportModal(jsonText, fileName) {
    _jsonExportText = jsonText;
    _jsonExportFilename = fileName;

    const textarea = document.getElementById('jsonExportText');
    const fileNameEl = document.getElementById('jsonExportFilename');
    const shareBtn = document.getElementById('jsonShareBtn');

    if (textarea) textarea.value = jsonText;
    if (fileNameEl) fileNameEl.textContent = fileName;
    if (shareBtn) shareBtn.style.display = typeof navigator.share === 'function' ? '' : 'none';

    showModal('jsonExportModal');
}

function closeJSONExportModal() {
    hideModal('jsonExportModal');
}

function downloadExportedJSON() {
    if (!_jsonExportText) return;
    downloadJSONText(_jsonExportText, _jsonExportFilename || `infinitygrid_labels_${new Date().toISOString().slice(0, 10)}.json`);
}

async function shareExportedJSON() {
    if (!_jsonExportText || typeof navigator.share !== 'function') return;

    const fileName = _jsonExportFilename || `infinitygrid_labels_${new Date().toISOString().slice(0, 10)}.json`;
    const blob = new Blob([_jsonExportText], { type: 'application/json' });
    const file = new File([blob], fileName, { type: 'application/json' });
    const canShareFile = typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] });

    try {
        if (canShareFile) {
            await navigator.share({
                title: 'InfinityGrid Tags Backup',
                text: 'InfinityGrid tags export',
                files: [file]
            });
        } else {
            await navigator.share({
                title: 'InfinityGrid Tags Backup',
                text: _jsonExportText
            });
        }
    } catch (e) {
        if (e && e.name !== 'AbortError') {
            console.error('JSON share failed:', e);
            showNotice('Sharing failed. Try Copy instead.', 'error');
        }
    }
}

async function copyExportedJSON() {
    if (!_jsonExportText) return;

    let copied = false;
    if (navigator.clipboard && navigator.clipboard.writeText) {
        try {
            await navigator.clipboard.writeText(_jsonExportText);
            copied = true;
        } catch (e) {
            console.warn('Clipboard API failed, falling back:', e);
        }
    }

    if (!copied) {
        const textarea = document.getElementById('jsonExportText');
        if (textarea) {
            textarea.focus();
            textarea.select();
            textarea.setSelectionRange(0, textarea.value.length);
            copied = document.execCommand('copy');
        }
    }

    if (copied) {
        showNotice('Copied. Paste it into a file to keep it.', 'success');
    } else {
        showNotice('Could not copy automatically. Select the text and copy it yourself.', 'error');
    }
}

async function exportTagsJSON() {
    try {
        if (_unreadStorageData !== null) {
            openJSONExportModal(_unreadStorageData, 'infinitygrid_recovery.json');
            return;
        }
        const portableTags = state.tags.map(tag => {
            const { preview, previewVersion, ...rest } = tag;
            return rest;
        });

        const data = {
            version: 1,
            timestamp: Date.now(),
            // stlSettings: loadSTLSettings(), // Removed STL settings from export
            tags: portableTags
        };
        const jsonText = JSON.stringify(data, null, 2);
        const fileName = `infinitygrid_labels_${new Date().toISOString().slice(0, 10)}.json`;
        openJSONExportModal(jsonText, fileName);
    } catch (e) {
        console.error('JSON export failed:', e);
        showNotice('Backup failed: ' + e.message, 'error');
    }
}

function openJSONImportModal() {
    const textarea = document.getElementById('jsonImportText');
    if (textarea) textarea.value = '';
    showModal('jsonImportModal');
}

function closeJSONImportModal() {
    hideModal('jsonImportModal');
}

function importJSONString(jsonString) {
    if (new Blob([jsonString]).size > MAX_IMPORT_BYTES) throw new Error('JSON backups must be smaller than 10 MB.');
    const json = JSON.parse(jsonString);

    let newTags = [];

    if (Array.isArray(json)) {
        newTags = json;
    } else if (json && Array.isArray(json.tags)) {
        newTags = json.tags;
    } else {
        throw new Error('Invalid JSON format: missing tags array');
    }

    // Validate the complete backup before mutating or persisting the collection.
    const validated = newTags.map((tag, index) => {
        try { return normalizeTag(tag); }
        catch (error) { throw new Error(`Tag ${index + 1}: ${error.message}`); }
    });
    let addedCount = 0;
    const existingIds = new Set(state.tags.map(t => t.id));
    const additions = [];

    for (const normalizedTag of validated) {
        if (!existingIds.has(normalizedTag.id)) {
            additions.push(normalizedTag);
            existingIds.add(normalizedTag.id);
            addedCount++;
        }
    }

    const nextTags = [...additions, ...state.tags];
    const recoveryData = _unreadStorageData;
    if (recoveryData !== null && !confirm('Replace unreadable saved data with this backup? Export the original JSON first if you need to keep it.')) {
        throw new Error('Restore cancelled. Your original saved data is unchanged.');
    }
    _unreadStorageData = null;
    if (!saveToStorage(nextTags)) {
        _unreadStorageData = recoveryData;
        throw new Error('The backup could not be saved on this device. No tags were imported.');
    }
    _collectionRevision++;
    state.tags = nextTags;
    renderDashboard();
    return { addedCount, restoredSettings: false };
}

function uploadImportJSONFile() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,application/json';

    input.onchange = e => {
        const file = e.target.files[0];
        if (!file) return;
        if (file.size > MAX_IMPORT_BYTES) {
            showNotice('JSON backups must be smaller than 10 MB.', 'error');
            return;
        }

        const reader = new FileReader();
        reader.onload = event => {
            try {
                const text = String(event.target.result || '');
                const textarea = document.getElementById('jsonImportText');
                if (textarea) textarea.value = text;
                const result = importJSONString(text);
                closeJSONImportModal();
                showNotice(`Imported ${result.addedCount} new label${result.addedCount === 1 ? '' : 's'}.`, 'success');
            } catch (err) {
                console.error('Import error:', err);
                showNotice('Failed to import JSON: ' + err.message, 'error');
            }
        };
        reader.onerror = () => showNotice('This file could not be read. Try choosing it again.', 'error');
        reader.readAsText(file);
    };

    input.click();
}

function importPastedJSON() {
    try {
        const textarea = document.getElementById('jsonImportText');
        const text = (textarea ? textarea.value : '').trim();
        if (!text) {
            showNotice('Paste JSON first.', 'error');
            return;
        }

        const result = importJSONString(text);
        closeJSONImportModal();
        showNotice(`Imported ${result.addedCount} new label${result.addedCount === 1 ? '' : 's'}.`, 'success');
    } catch (err) {
        console.error('Import error:', err);
        showNotice('Failed to import JSON: ' + err.message, 'error');
    }
}

async function importTagsJSON() {
    openJSONImportModal();
}

function getIconSource(filename) {
    const url = buildIconUrl(filename, true);
    if (!_iconSourceCache.has(url)) {
        const request = fetch(url).then(response => {
            if (!response.ok) throw new Error(`Icon could not be loaded (HTTP ${response.status}).`);
            return response.text();
        }).catch(error => {
            _iconSourceCache.delete(url);
            throw error;
        });
        _iconSourceCache.set(url, request);
    }
    return _iconSourceCache.get(url);
}

// ============================================
// INITIALIZATION
// ============================================
function hasUnsavedChanges() {
    return document.getElementById('editorModal')?.classList.contains('active') &&
        JSON.stringify(buildTagData()) !== _editorBaseline;
}

function syncModalAccessibility() {
    const top = _modalStack.at(-1)?.modal;
    document.querySelectorAll('body > .header, body > main, body > .skip-link').forEach(element => { element.inert = Boolean(top); });
    _modalStack.forEach(({ modal }) => { modal.inert = modal !== top; });
    document.body.classList.toggle('modal-open', Boolean(top));
    document.body.style.overflow = top ? 'hidden' : '';
}

function showModal(id) {
    const modal = document.getElementById(id);
    if (!modal || _modalStack.some(entry => entry.modal === modal)) return;
    _modalStack.push({ modal, opener: document.activeElement });
    modal.classList.add('active');
    syncModalAccessibility();
    const focusTarget = id === 'clearConfirmModal'
        ? modal.querySelector('#cancelClearAllBtn')
        : modal.querySelector('[data-autofocus]') || modal.querySelector('input:not([type="range"]), textarea, select, button');
    focusTarget?.focus();
}

function hideModal(id) {
    const index = _modalStack.findIndex(entry => entry.modal.id === id);
    if (index < 0) return;
    const [{ modal, opener }] = _modalStack.splice(index, 1);
    modal.classList.remove('active');
    modal.inert = false;
    syncModalAccessibility();
    if (opener?.isConnected && !opener.closest('[inert]')) opener.focus();
    else (id === 'slotEditorModal' ? document.querySelector('.slot-icon') : null)?.focus();
    if (!document.activeElement || document.activeElement === document.body) {
        (_modalStack.at(-1)?.modal.querySelector('button, input, select, textarea') || document.querySelector('.header-actions .btn-primary'))?.focus();
    }
}

document.addEventListener('keydown', event => {
    const modal = _modalStack.at(-1)?.modal;
    if (!modal) return;
    if (event.key === 'Escape') {
        event.preventDefault();
        ({ editorModal: closeEditor, slotEditorModal: cancelZoneEdit, jsonImportModal: closeJSONImportModal, jsonExportModal: closeJSONExportModal, clearConfirmModal: closeClearAllModal, bulkModal: closeBulkModal })[modal.id]?.();
    } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        ({ editorModal: saveTag, bulkModal: createBulkTags })[modal.id]?.();
    } else if (event.key === 'Tab') {
        const focusable = Array.from(modal.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex="0"]'))
            .filter(element => element.getClientRects().length > 0);
        const first = focusable[0], last = focusable.at(-1);
        if (!first) { event.preventDefault(); return; }
        if (event.shiftKey && (document.activeElement === first || !modal.contains(document.activeElement))) {
            event.preventDefault(); last.focus();
        } else if (!event.shiftKey && (document.activeElement === last || !modal.contains(document.activeElement))) {
            event.preventDefault(); first.focus();
        }
    }
});

window.addEventListener('beforeunload', event => {
    if (!hasUnsavedChanges()) return;
    event.preventDefault();
    event.returnValue = '';
});

async function init() {
    loadFromStorage();
    renderDashboard();
    updateStickyUIOffsets();
    const result = await fetchIconsFromBackend();
    if (!result.success) showNotice('Icons could not be loaded. You can still edit text; use Refresh icons to retry.', 'error');
}

// Start the app
document.addEventListener('DOMContentLoaded', init);
window.addEventListener('resize', updateStickyUIOffsets);

