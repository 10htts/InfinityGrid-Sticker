// ============================================
// CONFIGURATION
// ============================================
const CONFIG = {
    baseSizes: {
        '1u': { height: 10.5, width: 34.5, label: '1 Unit' },
        '2u': { height: 10.5, width: 76.5, label: '2 Units' },
        '3u': { height: 10.5, width: 118.5, label: '3 Units' }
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

// Build hierarchical structure from flat file list
// Supports both 2-part (category_name) and 3-part (category_subcategory_name) naming
function buildIconTree(files) {
    return buildIconTreeFromCatalog(buildIconCatalog(files));
}

function capitalize(str) {
    return str.charAt(0).toUpperCase() + str.slice(1).toLowerCase();
}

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

function buildIconTreeFromCatalog(catalog) {
    const tree = {};

    catalog.forEach(icon => {
        if (!tree[icon.categoryLabel]) {
            tree[icon.categoryLabel] = {};
        }
        if (!tree[icon.categoryLabel][icon.subcategoryLabel]) {
            tree[icon.categoryLabel][icon.subcategoryLabel] = [];
        }
        tree[icon.categoryLabel][icon.subcategoryLabel].push({
            name: icon.name,
            displayName: icon.displayName,
            filename: icon.filename,
            svg: icon.svg
        });
    });

    return tree;
}

// Build the icon structures from files (will be populated by scanner or localStorage)
let ICONS_CATALOG = buildIconCatalog(ICONS_FILES);
let ICONS_BY_FILENAME = buildIconIndex(ICONS_CATALOG);
let ICONS_DATA = buildIconTreeFromCatalog(ICONS_CATALOG);
let ICON_PICKER_STATE = {};

// ============================================
// STATE
// ============================================
let state = {
    tags: [],
    editingId: null,
    currentSize: '1u',
    leftLayout: '1',
    rightLayout: '1',
    icons: [null, null], // Up to 2 icons
    texts: ['', ''], // Up to 2 text lines
    textAlign: 'center', // left or center
    textSize: 100, // percentage of available space (10-100)
    iconSize: 100, // percentage of available space (10-100)
    selectedZone: null // {type:'icon', index:0}, {type:'text', index:0}, or null
};

const TAG_LONG_PRESS_MS = 550;
let _tagPreviewPressTimer = null;
let _tagPreviewPressTriggered = false;
let _tagPreviewPressTagId = null;
let _jsonExportText = '';
let _jsonExportFilename = '';
let _zoneEditSnapshot = null;
let _zoneEditDirty = false;
let _singleExportBusy = false;
let _batchExportBusy = false;
let _batchExportStatus = { message: '', tone: 'info' };
let _batchExportFormatSelection = '3mf';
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

function showNotice(message, tone = 'info') {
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
    const dismiss = document.createElement('button');
    dismiss.type = 'button';
    dismiss.className = 'notice-dismiss';
    dismiss.setAttribute('aria-label', 'Dismiss notification');
    dismiss.textContent = '×';
    dismiss.onclick = () => { notice.hidden = true; };
    notice.append(text, dismiss);
    notice.dataset.tone = tone;
    notice.hidden = !message;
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
        Promise.resolve().then(() => generateSVGString(job.tag)).then(svgString => {
            if (job.generation !== _previewGeneration) return;
            const currentTag = state.tags.find(tag => tag.id === job.id);
            if (currentTag !== job.tag) return;
            currentTag.preview = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svgString);
            currentTag.previewVersion = PREVIEW_SCHEMA_VERSION;
            const img = document.querySelector(`img[data-tag-id="${job.id}"]`);
            if (img) img.src = currentTag.preview;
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

// Rebuild ICONS_DATA from ICONS_FILES
function rebuildIconTree({ preservePickerState = false } = {}) {
    const pickerStateSnapshot = preservePickerState ? cloneIconPickerState() : null;
    ICONS_CATALOG = buildIconCatalog(ICONS_FILES);
    ICONS_BY_FILENAME = buildIconIndex(ICONS_CATALOG);
    ICON_PICKER_STATE = pickerStateSnapshot || {};
    const tree = buildIconTreeFromCatalog(ICONS_CATALOG);
    // Update the global ICONS_DATA
    Object.keys(ICONS_DATA).forEach(key => delete ICONS_DATA[key]);
    Object.assign(ICONS_DATA, tree);
    // Update icon count display
    updateIconCount();
}

// Update icon count in header
function updateIconCount() {
    const countEl = document.getElementById('iconCount');
    if (countEl) {
        countEl.textContent = ICONS_FILES.length > 0 ? `${ICONS_FILES.length} icons` : '';
    }
}

// ============================================
// UTILITY FUNCTIONS
// ============================================
function generateId() {
    return Date.now().toString(36) + Math.random().toString(36).substr(2);
}

function getAspectRatio(sizeKey) {
    const size = CONFIG.baseSizes[sizeKey];
    return `${size.width} / ${size.height}`;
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

function generateTagName() {
    const parts = [];
    const leftConfig = CONFIG.leftLayouts[state.leftLayout];
    const rightConfig = CONFIG.rightLayouts[state.rightLayout];

    // Add icon names (use display-friendly format)
    for (let i = 0; i < leftConfig.iconCount; i++) {
        if (state.icons[i]) {
            // Convert name like "jst-xh" to "JST XH"
            const displayName = state.icons[i].name.replace(/-/g, ' ').toUpperCase();
            parts.push(displayName);
        }
    }

    // Add text content
    for (let i = 0; i < rightConfig.textCount; i++) {
        if (state.texts[i] && state.texts[i].trim()) {
            parts.push(state.texts[i].trim());
        }
    }

    return parts.length > 0 ? parts.join(' - ') : 'Untitled';
}

function getIconPath(icon) {
    const filename = icon.filename || icon.svg;
    return buildIconUrl(filename);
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
    return icon.name.replace(/-/g, ' ').toUpperCase();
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

function getSelectedBatchExportFormat() {
    const select = document.getElementById('batchExportFormat');
    const value = select ? String(select.value || '').toLowerCase() : _batchExportFormatSelection;
    if (value === 'step' || value === 'svg' || value === '3mf') {
        _batchExportFormatSelection = value;
        return value;
    }
    return _batchExportFormatSelection;
}

function rememberBatchExportFormat(value) {
    const normalized = String(value || '').toLowerCase();
    if (normalized === 'step' || normalized === 'svg' || normalized === '3mf') {
        _batchExportFormatSelection = normalized;
    }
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
    const btn = document.getElementById('exportAllBtn');
    const select = document.getElementById('batchExportFormat');
    const hasTags = state.tags.length > 0;

    if (btn) {
        btn.disabled = _batchExportBusy || !hasTags;
        btn.textContent = _batchExportBusy ? 'Working...' : 'Export All';
        btn.classList.toggle('is-busy', _batchExportBusy);
    }

    if (select) {
        select.disabled = _batchExportBusy || !hasTags;
    }

    const statusEl = document.getElementById('batchExportStatus');
    if (statusEl) {
        statusEl.textContent = _batchExportStatus.message || '';
        statusEl.classList.toggle('visible', Boolean(_batchExportStatus.message));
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
function renderDashboard() {
    const dashboard = document.getElementById('dashboard');
    const hasTags = state.tags.length > 0;
    const { filtered, pageCount, visible } = getVisibleTags();
    const header = `
                <div class="dashboard-header">
                    <h2>Your Tags (${state.tags.length})</h2>
                </div>
                <div class="dashboard-top-dock">
                    <div class="dashboard-top-dock-inner">
                        <div class="dashboard-tools">
                            <button class="btn btn-secondary btn-sm" onclick="importTagsJSON()" title="Import JSON">Import JSON</button>
                            <button class="btn btn-secondary btn-sm" onclick="exportTagsJSON()" title="Export JSON">Export JSON</button>
                            <button class="btn btn-secondary btn-sm" onclick="clearAllTags()" title="Clear all tags from this device" ${hasTags || _unreadStorageData !== null ? '' : 'disabled'}>Clear All</button>
                        </div>
                    </div>
                </div>
            `;
    const batchDock = `
                <div class="batch-export-dock">
                    <div class="batch-export-dock-inner">
                        <div class="batch-export-controls">
                            <div class="batch-format-field">
                                <label for="batchExportFormat" class="batch-format-label">Batch Format</label>
                                <select id="batchExportFormat" class="form-select batch-format-select" title="Batch export format" onchange="rememberBatchExportFormat(this.value)">
                                    <option value="3mf" ${_batchExportFormatSelection === '3mf' ? 'selected' : ''}>3MF</option>
                                    <option value="step" ${_batchExportFormatSelection === 'step' ? 'selected' : ''}>STEP</option>
                                    <option value="svg" ${_batchExportFormatSelection === 'svg' ? 'selected' : ''}>SVG</option>
                                </select>
                            </div>
                        </div>
                        <button class="btn btn-secondary btn-sm" id="exportAllBtn" onclick="exportAllTags()" title="Batch export selected format" ${hasTags ? '' : 'disabled'}>Export All</button>
                    </div>
                    <div id="batchExportStatus" class="batch-export-status batch-export-status-dock" aria-live="polite"></div>
                </div>
            `;

    if (!hasTags) {
        dashboard.innerHTML = header + `
                    <div class="empty-state">
                        <div class="empty-state-icon">◧</div>
                        <h3>No Tags Created Yet</h3>
                        <p>Choose a size, add an icon or text, and export a printable label.</p>
                        <button type="button" class="btn btn-primary" onclick="openEditor()">+ Create your first tag</button>
                    </div>
                ` + batchDock;
        syncBatchExportControls();
        return;
    }

    const collectionTools = `
                <div class="collection-tools" role="search" aria-label="Search and page through your tags">
                    <label class="collection-search-label" for="tagSearch">Search tags</label>
                    <input id="tagSearch" class="form-input collection-search" type="search" value="${escapeHtml(_collectionFilter)}"
                        placeholder="Search by name or text" autocomplete="off" oninput="updateTagSearch(this.value)">
                    <label class="collection-page-size-label" for="tagPageSize">Per page</label>
                    <select id="tagPageSize" class="form-select collection-page-size" onchange="updateTagPageSize(this.value)">
                        ${COLLECTION_PAGE_SIZE_OPTIONS.map(size => `<option value="${size}" ${_collectionPageSize === size ? 'selected' : ''}>${size}</option>`).join('')}
                    </select>
                    <span class="collection-result-count" aria-live="polite">Showing ${filtered.length ? ((_collectionPage - 1) * _collectionPageSize + 1) : 0}–${Math.min(_collectionPage * _collectionPageSize, filtered.length)} of ${filtered.length}</span>
                </div>`;

    if (!filtered.length) {
        dashboard.innerHTML = header + collectionTools + `
                    <div class="empty-state collection-empty-state">
                        <div class="empty-state-icon">⌕</div>
                        <h3>No matching tags</h3>
                        <p>Try a different search or clear the search to view your collection.</p>
                        <button type="button" class="btn btn-secondary" onclick="updateTagSearch('')">Clear search</button>
                    </div>
                ` + batchDock;
        syncBatchExportControls();
        return;
    }

    const rows = visible.map(tag => {
        return `
                <tr data-id="${tag.id}">
                    <td class="table-preview-cell" data-label="Preview">
                        <div class="table-preview table-preview-interactive" role="button" tabindex="0"
                             aria-label="Edit ${escapeHtml(tag.name)}" onkeydown="if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); editTag('${tag.id}'); }"
                             onclick="handleTagPreviewClick(event, '${tag.id}')"
                             onpointerdown="startTagPreviewPress(event, '${tag.id}')"
                             onpointerup="endTagPreviewPress()"
                             onpointercancel="cancelTagPreviewPress()"
                             onpointerleave="cancelTagPreviewPress()"
                             oncontextmenu="handleTagPreviewContext(event, '${tag.id}')">
                            <img data-tag-id="${tag.id}" alt="${escapeHtml(tag.name)}" ${tag.preview ? `src="${tag.preview}"` : ''} loading="lazy" decoding="async" draggable="false">
                        </div>
                    </td>
                    <td class="table-text-cell" data-label="Name">
                        <div class="tag-name">${escapeHtml(tag.name)}</div>
                        <div class="tag-meta">${CONFIG.baseSizes[tag.size].label}</div>
                    </td>
                    <td class="table-actions-cell" data-label="Actions">
                        <button class="btn btn-icon" onclick="editTag('${tag.id}')" title="Edit" aria-label="Edit tag ${escapeHtml(tag.name)}">✏️</button>
                        <button class="btn btn-icon" onclick="deleteTag('${tag.id}')" title="Delete" aria-label="Delete tag ${escapeHtml(tag.name)}">🗑️</button>
                    </td>
                </tr>
                `;
    }).join('');

    dashboard.innerHTML = header + `
                ${collectionTools}
                <table class="tags-table">
                    <thead>
                        <tr>
                            <th>Preview</th>
                            <th>Name</th>
                            <th>Actions</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${rows}
                    </tbody>
                </table>
                <nav class="collection-pagination" aria-label="Tag collection pages">
                    <button type="button" class="btn btn-secondary btn-sm" id="tagPrevPage" onclick="updateTagPage(${_collectionPage - 1})" ${_collectionPage <= 1 ? 'disabled' : ''}>Previous</button>
                    <span aria-live="polite">Page ${_collectionPage} of ${pageCount}</span>
                    <button type="button" class="btn btn-secondary btn-sm" id="tagNextPage" onclick="updateTagPage(${_collectionPage + 1})" ${_collectionPage >= pageCount ? 'disabled' : ''}>Next</button>
                </nav>
            ` + batchDock;
    syncBatchExportControls();

    // Generate previews for tags that don't have one yet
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
                <div class="form-group selector-field">
                    <label for="sizeSelect">Size</label>
                    <select id="sizeSelect" class="form-select editor-dropdown" onchange="selectSize(this.value)">
                        ${Object.entries(CONFIG.baseSizes).map(([key, size]) =>
        `<option value="${key}" ${state.currentSize === key ? 'selected' : ''}>${size.label} (${size.width} × ${size.height} mm)</option>`
    ).join('')}
                    </select>
                </div>
            `;
}

function renderLayoutSelectors() {
    const leftContainer = document.getElementById('leftLayoutSelector');
    const rightContainer = document.getElementById('rightLayoutSelector');

    leftContainer.innerHTML = `
                <div class="form-group selector-field">
                    <label for="leftLayoutSelect">Icons</label>
                    <select id="leftLayoutSelect" class="form-select editor-dropdown" onchange="selectLeftLayout(this.value)">
                        ${Object.entries(CONFIG.leftLayouts).map(([key, layout]) =>
        `<option value="${key}" ${state.leftLayout === key ? 'selected' : ''}>${layout.label}</option>`
    ).join('')}
                    </select>
                </div>
            `;

    rightContainer.innerHTML = `
                <div class="form-group selector-field">
                    <label for="rightLayoutSelect">Text</label>
                    <select id="rightLayoutSelect" class="form-select editor-dropdown" onchange="selectRightLayout(this.value)">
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

function renderZoneEditor() {
    const panel = document.getElementById('zoneInlineEditor');
    if (!panel) return;
    const sel = state.selectedZone;

    if (!sel) {
        panel.innerHTML = `<div class="zone-inline-empty">Select an icon or text slot in the preview to edit it.</div>`;
        return;
    }

    if (sel.type === 'icon') {
        renderInlineIconZonePanel(panel, sel.index);
    } else if (sel.type === 'text') {
        renderInlineTextZonePanel(panel, sel.index);
    }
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
                <div class="zone-editor-header">
                    <span class="zone-editor-title">Select ${label}</span>
                    <button class="zone-editor-close" onclick="cancelZoneEdit()" title="Cancel" aria-label="Close icon picker">&times;</button>
                </div>
                <div class="zone-editor-body icon-picker-body">
                    <div class="icon-search">
                        <input type="text"
                               class="zone-input"
                               placeholder="Search icons..."
                               aria-label="Search icons"
                               value="${escapeHtml(pickerState.query)}"
                               oninput="updateIconSearch(this.value, ${index}, this.selectionStart)">
                    </div>
                    ${renderSelectedIconFilters(index, pickerState)}
                    ${renderCurrentIconPickerPills(index, pickerState)}
                    ${renderIconGallery(index, results)}
                    <button type="button" class="btn btn-secondary" onclick="cancelZoneEdit()">Cancel</button>
                </div>
            `;
}

function renderInlineIconZonePanel(panel, index) {
    const label = getIconZoneLabel(index);
    const selectedIcon = state.icons[index];

    panel.innerHTML = `
                <div class="zone-inline-header">
                    <span class="zone-inline-title">${label}</span>
                    <span class="zone-inline-type">Icon</span>
                </div>
                <div class="zone-inline-row">
                    <div class="zone-inline-current">
                        ${selectedIcon ? `<img class="zone-inline-icon-preview" src="${buildIconUrl(selectedIcon.svg, true)}" alt="${escapeHtml(selectedIcon.name)}">` : '<span class="zone-inline-placeholder">No icon selected</span>'}
                    </div>
                    <div class="zone-inline-actions">
                        <button type="button" class="btn btn-secondary btn-sm" onclick="openIconPicker()">Edit Icon</button>
                        <button type="button" class="btn btn-secondary btn-sm" onclick="clearIcon(${index})" ${selectedIcon ? '' : 'disabled'}>Clear</button>
                    </div>
                </div>
                <div class="text-size-control">
                    <label>
                        <span>Icon Size</span>
                        <span class="text-size-value" id="iconSizeValue">${state.iconSize}%</span>
                    </label>
                    <input type="range" aria-label="Icon size"
                           min="10"
                           max="100"
                           value="${state.iconSize}"
                           oninput="updateIconSize(this.value)">
                </div>
            `;
}

function renderInlineTextZonePanel(panel, index) {
    const label = getTextZoneLabel(index);

    panel.innerHTML = `
                <div class="zone-inline-header">
                    <span class="zone-inline-title">${label}</span>
                    <span class="zone-inline-type">Text</span>
                </div>
                <div class="zone-item">
                    <input type="text"
                           class="zone-input"
                           id="zoneInlineTextInput"
                           aria-label="${label}" maxlength="500"
                           placeholder="Enter text..."
                           value="${escapeHtml(state.texts[index])}"
                           oninput="updateText(${index}, this.value)">
                </div>
                <div class="zone-item">
                    <label class="zone-label">Text Align</label>
                    <div class="text-align-toggle">
                        <button type="button"
                                class="text-align-btn ${state.textAlign === 'left' ? 'active' : ''}"
                                onclick="updateTextAlign('left')"
                                title="Align left"
                                aria-label="Align left" aria-pressed="${state.textAlign === 'left'}">
                            <svg class="text-align-icon" viewBox="0 0 20 14" aria-hidden="true">
                                <line x1="1.5" y1="2" x2="16.5" y2="2"></line>
                                <line x1="1.5" y1="7" x2="12.5" y2="7"></line>
                                <line x1="1.5" y1="12" x2="18.5" y2="12"></line>
                            </svg>
                        </button>
                        <button type="button"
                                class="text-align-btn ${state.textAlign === 'center' ? 'active' : ''}"
                                onclick="updateTextAlign('center')"
                                title="Align center"
                                aria-label="Align center" aria-pressed="${state.textAlign === 'center'}">
                            <svg class="text-align-icon" viewBox="0 0 20 14" aria-hidden="true">
                                <line x1="2.5" y1="2" x2="17.5" y2="2"></line>
                                <line x1="4.5" y1="7" x2="15.5" y2="7"></line>
                                <line x1="1.5" y1="12" x2="18.5" y2="12"></line>
                            </svg>
                        </button>
                    </div>
                </div>
                <div class="text-size-control">
                    <label>
                        <span>Text Size</span>
                        <span class="text-size-value" id="textSizeValue">${state.textSize}%</span>
                    </label>
                    <input type="range" aria-label="Text size"
                           min="10"
                           max="100"
                           value="${state.textSize}"
                           oninput="updateTextSize(this.value)">
                </div>
            `;

    requestAnimationFrame(() => {
        const input = document.getElementById('zoneInlineTextInput');
        if (input) input.focus();
    });
}

function renderTreeview(zoneIndex) {
    const selectedIcon = state.icons[zoneIndex];

    // Check if there are any icons
    if (Object.keys(ICONS_DATA).length === 0) {
        return `<div class="zone-empty" style="padding: 1rem; text-align: center; color: var(--text-secondary);">
                    No icons found.<br>
                    <small>Add PNG filenames to ICONS_FILES array</small>
                </div>`;
    }

    // Count total icons in a category
    function countCategoryIcons(categoryData) {
        return Object.values(categoryData).reduce((sum, items) => sum + items.length, 0);
    }

    return Object.entries(ICONS_DATA).map(([category, subcategories]) => `
                <div class="treeview-folder treeview-category" data-category="${category}">
                    <div class="treeview-header" onclick="toggleFolder(this.parentElement)">
                        <span class="treeview-arrow">▶</span>
                        <span>${category}</span>
                        <span style="color: var(--text-secondary); font-size: 0.7rem; margin-left: auto;">${countCategoryIcons(subcategories)}</span>
                    </div>
                    <div class="treeview-subcategories">
                        ${Object.entries(subcategories).map(([subcategory, icons]) => `
                            <div class="treeview-folder treeview-subcategory" data-subcategory="${subcategory}">
                                <div class="treeview-header treeview-header-sub" onclick="toggleFolder(this.parentElement); event.stopPropagation();">
                                    <span class="treeview-arrow">▶</span>
                                    <span>${subcategory}</span>
                                    <span style="color: var(--text-secondary); font-size: 0.65rem; margin-left: auto;">${icons.length}</span>
                                </div>
                                <div class="treeview-content">
                                    ${icons.map(icon => `
                                        <div class="treeview-item ${selectedIcon && selectedIcon.filename === icon.filename ? 'selected' : ''}"
                                             data-name="${icon.name}"
                                             data-filename="${icon.filename}"
                                             onclick="selectIcon(${zoneIndex}, '${icon.name}', '${icon.svg}', '${icon.filename}'); event.stopPropagation();">
                                            <div class="treeview-icon-preview">
                                                <img src="${buildIconUrl(icon.svg, true)}" alt="${icon.displayName}" onerror="this.style.display='none'; this.parentElement.innerHTML='<span style=\\'font-size:8px;color:#666;\\'>${icon.displayName}</span>'">
                                            </div>
                                            <span class="treeview-icon-name">${icon.displayName}</span>
                                        </div>
                                    `).join('')}
                                </div>
                            </div>
                        `).join('')}
                    </div>
                </div>
            `).join('');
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
        return `<div class="zone-empty">
                    No icons found.<br>
                    <small>Add SVG files to Icons_SVG.</small>
                </div>`;
    }

    if (!icons.length) {
        return `<div class="zone-empty">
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

    // Update aspect ratio and max-width
    canvas.style.aspectRatio = getAspectRatio(state.currentSize);
    const size = CONFIG.baseSizes[state.currentSize];
    canvasWrapper.style.maxWidth = `${size.width * 10}px`;

    // Generate SVG (same pipeline as table preview and export)
    const tagData = buildTagData();
    const svgString = await generateSVGString(tagData);
    if (seq !== _renderSeq) return; // newer render in progress, discard
    const dataUrl = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svgString);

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
    renderZoneEditor();
}

function deselectZone() {
    clearZoneEditSession();
    closeSlotEditorModal();
    state.selectedZone = null;
    renderCanvas();
    renderZoneEditor();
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
            state.leftLayout = tag.leftLayout;
            state.rightLayout = tag.rightLayout;
            state.icons = [...tag.icons];
            state.texts = [...tag.texts];
            state.textAlign = tag.textAlign === 'left' ? 'left' : 'center';
            state.iconSize = tag.iconSize != null ? tag.iconSize : 100;
            state.textSize = tag.textSize != null ? tag.textSize : 100;
            state.contentColor = tag.contentColor;
            state.backgroundColor = tag.backgroundColor;
            document.getElementById('modalTitle').textContent = 'Edit Tag';
        }
    } else {
        // New tag defaults
        state.currentSize = '1u';
        state.leftLayout = '1';
        state.rightLayout = '1';
        state.icons = [null, null];
        state.texts = ['', ''];
        state.textAlign = 'center';
        state.iconSize = 100;
        state.textSize = 100;
        state.contentColor = undefined;
        state.backgroundColor = undefined;
        document.getElementById('modalTitle').textContent = 'Create New Tag';
        const exportFormatSelect = document.getElementById('exportFormatSelect');
        if (exportFormatSelect) exportFormatSelect.value = '3mf';
        const exportStyleSelect = document.getElementById('exportStyleSelect');
        if (exportStyleSelect) exportStyleSelect.value = 'flush';
    }

    renderSizeSelector();
    renderLayoutSelectors();
    renderZoneEditor();
    renderCanvas();

    _editorBaseline = JSON.stringify(buildTagData());
    showModal('editorModal');
}

function closeEditor(force = false) {
    if (!force && _saveBusy) return;
    if (!force && _singleExportBusy) {
        showNotice('Your download is being prepared. Keep the editor open until it finishes.');
        return;
    }
    if (!force && hasUnsavedChanges() && !confirm('Discard unsaved changes to this tag?')) return;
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
        const searchInput = panel.querySelector('.icon-search .zone-input');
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
        showNotice('Add an icon or text before saving a tag.', 'error');
        return false;
    }

    const tagData = {
        id: state.editingId || generateId(),
        name: name,
        size: state.currentSize,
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
        const svgString = await generateSVGString(tagData);
        tagData.preview = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svgString);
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
    state.tags = nextTags;
    state.editingId = tagData.id;
    _editorBaseline = savedSnapshot;
    renderDashboard();
    showNotice('Tag saved on this device.', 'success');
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
    document.getElementById('modalTitle').textContent = 'Create New Tag';
}

function sanitizeFileName(name) {
    return (name || 'tag').replace(/[^a-zA-Z0-9]/g, '_');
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

function getSelectedSTEPGeometryMode() {
    const select = document.getElementById('exportGeometrySelect');
    const value = select ? String(select.value || '').toLowerCase() : 'compat';
    return value === 'vector' ? 'vector' : 'compat';
}

async function downloadCurrentExport() {
    if (_singleExportBusy) return;

    const format = getSelectedExportFormat();
    const styleVal = getSelectedExportStyle();
    try {
        const tagData = buildCurrentTagForExport();
        const upperFormat = format.toUpperCase();
        setSingleExportBusyState(true, `Preparing ${upperFormat} download... this can take a little while.`);

        if (format === 'svg') {
            await downloadTagSVG(tagData);
        } else if (format === '3mf') {
            await downloadTag3MF(tagData, styleVal);
        } else {
            await downloadTagSTEP(tagData, styleVal);
        }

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

function rasterRunsToRects(imageData) {
    const { width, height, data } = imageData;
    const active = new Map();
    const rects = [];

    function finalizeInactive(nextKeys) {
        for (const [key, r] of active.entries()) {
            if (!nextKeys.has(key)) {
                rects.push(r);
                active.delete(key);
            }
        }
    }

    for (let y = 0; y < height; y++) {
        const runs = [];
        let x = 0;
        while (x < width) {
            const idx = (y * width + x) * 4;
            const solid = (data[idx] < 140 && data[idx + 3] > 140);
            if (!solid) {
                x++;
                continue;
            }
            const x0 = x;
            x++;
            while (x < width) {
                const i2 = (y * width + x) * 4;
                const s2 = (data[i2] < 140 && data[i2 + 3] > 140);
                if (!s2) break;
                x++;
            }
            runs.push([x0, x - 1]);
        }

        const nextKeys = new Set();
        for (const [x0, x1] of runs) {
            const key = `${x0}:${x1}`;
            nextKeys.add(key);
            const existing = active.get(key);
            if (existing) {
                existing.h += 1;
            } else {
                active.set(key, { x: x0, y, w: x1 - x0 + 1, h: 1 });
            }
        }
        finalizeInactive(nextKeys);
    }

    for (const r of active.values()) rects.push(r);
    return rects;
}

async function generateContourSVGString(tagData) {
    const contentSvgString = await generateSVGString(tagData, true);
    const size = CONFIG.baseSizes[tagData.size];
    const widthMM = size.width;
    const heightMM = size.height;
    // Higher raster density improves icon/text edge quality for STEP export.
    // Keep bounded to avoid pathological payloads.
    const pxPerMM = 28;

    const imageData = await svgToImageData(contentSvgString, widthMM, heightMM, pxPerMM);
    const rects = rasterRunsToRects(imageData);
    if (rects.length === 0) {
        throw new Error('No visible content to export');
    }
    if (rects.length > 18000) {
        throw new Error(`Contour too complex (${rects.length} regions). Reduce icon/text complexity.`);
    }

    let svgContent = "";
    for (const r of rects) {
        const x0 = (r.x / pxPerMM).toFixed(3);
        const y0 = (r.y / pxPerMM).toFixed(3);
        const x1 = ((r.x + r.w) / pxPerMM).toFixed(3);
        const y1 = ((r.y + r.h) / pxPerMM).toFixed(3);
        svgContent += `<path fill="black" d="M ${x0} ${y0} L ${x1} ${y0} L ${x1} ${y1} L ${x0} ${y1} Z" />\n`;
    }

    return `<svg xmlns="http://www.w3.org/2000/svg" width="${widthMM}mm" height="${heightMM}mm" viewBox="0 0 ${widthMM} ${heightMM}">
                ${svgContent}
            </svg>`;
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
    const error = new Error(message || `HTTP ${response.status}`);
    error.name = 'ExportHttpError';
    error.status = response.status;
    error.noGeometryFallback = EXPORT_RETRY_STATUSES.has(response.status);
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

async function requestSTEPBlob(svgString, size, styleVal) {
    const formData = new FormData();
    const svgBlob = new Blob([svgString], { type: 'image/svg+xml' });
    formData.append('svg_file', svgBlob, 'label.svg');
    formData.append('width', size.width);
    formData.append('height', size.height);
    formData.append('style', styleVal);

    return await fetchExportWithRetry('/api/export_step', {
        method: 'POST',
        body: formData
    }, { consume: response => response.blob() });
}

async function request3MFBlob(svgString, size, styleVal) {
    const formData = new FormData();
    const svgBlob = new Blob([svgString], { type: 'image/svg+xml' });
    formData.append('svg_file', svgBlob, 'label.svg');
    formData.append('width', size.width);
    formData.append('height', size.height);
    formData.append('style', styleVal);

    return await fetchExportWithRetry('/api/export_3mf', {
        method: 'POST',
        body: formData
    }, { consume: response => response.blob() });
}

async function buildSTEPBlobWithFallback(tagData, size, styleVal, preferredMode) {
    const attempts = preferredMode === 'vector'
        ? ['vector', 'compat']
        : ['compat', 'vector'];
    const errors = [];

    for (const mode of attempts) {
        try {
            if (mode === 'vector') {
                const vectorSvg = await generateSVGString(tagData, true);
                return await requestSTEPBlob(vectorSvg, size, styleVal);
            }
            const compatSvg = await generateContourSVGString(tagData);
            return await requestSTEPBlob(compatSvg, size, styleVal);
        } catch (err) {
            if (err?.name === 'AbortError' || err?.noGeometryFallback) throw err;
            errors.push(`${mode}: ${err && err.message ? err.message : String(err)}`);
        }
    }

    throw new Error(`All STEP geometry modes failed. ${errors.join(' | ')}`);
}

async function build3MFBlobWithFallback(tagData, size, styleVal, preferredMode) {
    const attempts = preferredMode === 'vector'
        ? ['vector', 'compat']
        : ['compat', 'vector'];
    const errors = [];

    for (const mode of attempts) {
        try {
            if (mode === 'vector') {
                const vectorSvg = await generateSVGString(tagData, true);
                return await request3MFBlob(vectorSvg, size, styleVal);
            }
            const compatSvg = await generateContourSVGString(tagData);
            return await request3MFBlob(compatSvg, size, styleVal);
        } catch (err) {
            if (err?.name === 'AbortError' || err?.noGeometryFallback) throw err;
            errors.push(`${mode}: ${err && err.message ? err.message : String(err)}`);
        }
    }

    throw new Error(`All 3MF geometry modes failed. ${errors.join(' | ')}`);
}

async function getTagSTEPBlob(tagData, styleVal = 'flush') {
    const size = CONFIG.baseSizes[tagData.size];
    if (!size) throw new Error(`Invalid tag size: ${tagData.size}`);
    const geometryMode = getSelectedSTEPGeometryMode();
    const blob = await buildSTEPBlobWithFallback(tagData, size, styleVal, geometryMode);
    if (!blob || blob.size === 0) throw new Error('Server returned an empty STEP file');
    return blob;
}

async function getTag3MFBlob(tagData, styleVal = 'flush') {
    const size = CONFIG.baseSizes[tagData.size];
    if (!size) throw new Error(`Invalid tag size: ${tagData.size}`);
    const geometryMode = getSelectedSTEPGeometryMode();
    const blob = await build3MFBlobWithFallback(tagData, size, styleVal, geometryMode);
    if (!blob || blob.size === 0) throw new Error('Server returned an empty 3MF file');
    return blob;
}

async function downloadTagSTEP(tagData, styleVal = 'flush') {
    const blob = await getTagSTEPBlob(tagData, styleVal);
    const tagName = sanitizeFileName(tagData.name || 'tag');
    triggerBlobDownload(blob, `${tagName}.step`);
}

async function downloadTag3MF(tagData, styleVal = 'flush') {
    const blob = await getTag3MFBlob(tagData, styleVal);
    const tagName = sanitizeFileName(tagData.name || 'tag');
    triggerBlobDownload(blob, `${tagName}.3mf`);
}

async function getTagBlobForFormat(tagData, format, styleVal = 'flush') {
    if (format === 'svg') return await exportTagSVG(tagData);
    if (format === '3mf') return await getTag3MFBlob(tagData, styleVal);
    return await getTagSTEPBlob(tagData, styleVal);
}

function getBatchConcurrency(format) {
    const hw = Number((typeof navigator !== 'undefined' && navigator.hardwareConcurrency) ? navigator.hardwareConcurrency : 4);
    if (format === 'svg') {
        return Math.max(2, Math.min(8, hw));
    }
    return Math.max(2, Math.min(3, Math.floor(hw / 2) || 2));
}

function buildBatchFileName(tag, index, format) {
    const ext = format === '3mf' ? '3mf' : format;
    const safeName = sanitizeFileName(tag.name || `tag_${index + 1}`);
    return `${index + 1}_${safeName}.${ext}`;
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
    if (_batchExportBusy) return;
    if (state.tags.length === 0) {
        alert('No tags to export.');
        return;
    }

    const format = getSelectedBatchExportFormat();
    const styleVal = 'flush';

    try {
        if (typeof JSZip === 'undefined') {
            throw new Error('JSZip is not loaded. Please ensure the JSZip library is included in index.html.');
        }

        setBatchExportStatus(`Preparing batch ${format.toUpperCase()} export...`, 'info', true);
        const results = await runParallelBatchExport(state.tags, format, styleVal);

        setBatchExportStatus('Creating ZIP archive...', 'info', true);
        const zip = new JSZip();
        for (const result of results) {
            zip.file(result.filename, result.blob);
        }

        const zipBlob = await zip.generateAsync({ type: 'blob' });
        triggerBlobDownload(zipBlob, `infinitygrid_${format}_labels.zip`);
        setBatchExportStatus(`Batch export ready: ${results.length} files (${format.toUpperCase()}).`, 'success', false);
        setTimeout(() => {
            if (!_batchExportBusy) setBatchExportStatus('', 'info', false);
        }, 3000);
    } catch (err) {
        console.error('Batch export failed:', err);
        const msg = err && err.name === 'AbortError'
            ? `Batch ${format.toUpperCase()} export timed out after 90 seconds.`
            : `Batch export failed: ${err && err.message ? err.message : 'Unknown error'}`;
        setBatchExportStatus(msg, 'error', false);
        alert(msg);
    } finally {
        if (_batchExportBusy) setBatchExportStatus(_batchExportStatus.message, _batchExportStatus.tone, false);
        syncBatchExportControls();
    }
}

function startTagPreviewPress(event, tagId) {
    if (event && event.pointerType === 'mouse' && event.button !== 0) return;
    cancelTagPreviewPress();
    _tagPreviewPressTriggered = false;
    _tagPreviewPressTagId = tagId;
    _tagPreviewPressTimer = setTimeout(() => {
        _tagPreviewPressTriggered = true;
        deleteTag(tagId);
    }, TAG_LONG_PRESS_MS);
}

function endTagPreviewPress() {
    if (_tagPreviewPressTimer) {
        clearTimeout(_tagPreviewPressTimer);
        _tagPreviewPressTimer = null;
    }
}

function cancelTagPreviewPress() {
    if (_tagPreviewPressTimer) {
        clearTimeout(_tagPreviewPressTimer);
        _tagPreviewPressTimer = null;
    }
}

function handleTagPreviewClick(event, tagId) {
    if (_tagPreviewPressTriggered && _tagPreviewPressTagId === tagId) {
        event.preventDefault();
        event.stopPropagation();
        _tagPreviewPressTriggered = false;
        _tagPreviewPressTagId = null;
        return;
    }
    editTag(tagId);
}

function handleTagPreviewContext(event, tagId) {
    event.preventDefault();
    cancelTagPreviewPress();
    deleteTag(tagId);
}

function editTag(tagId) {
    openEditor(tagId);
}

function deleteTag(tagId) {
    if (confirm('Are you sure you want to delete this tag?')) {
        const nextTags = state.tags.filter(t => t.id !== tagId);
        if (!saveToStorage(nextTags)) return;
        _collectionRevision++;
        state.tags = nextTags;
        renderDashboard();
    }
}

function clearAllTags() {
    if (state.tags.length === 0 && _unreadStorageData === null) return;
    const modal = document.getElementById('clearConfirmModal');
    if (modal) {
        const message = document.getElementById('clearConfirmMessage');
        if (message) message.textContent = _unreadStorageData !== null && state.tags.length === 0
            ? 'The saved collection is unreadable. Confirming permanently deletes that raw local backup and resets the collection. Export JSON first if you may need to recover it.'
            : `This permanently deletes all ${state.tags.length} tags from this device, including tags outside the current search or page. JSON export is the recovery path after deletion.`;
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
    _collectionFilter = '';
    _collectionPage = 1;
    renderDashboard();
    showNotice('All tags were permanently removed from this device.', 'success');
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
    const svg = await generateSVGString(tagData);
    return new Blob([svg], { type: 'image/svg+xml' });
}

async function downloadTagSVG(tagData) {
    const blob = await exportTagSVG(tagData);
    const tagName = sanitizeFileName(tagData.name || 'tag');
    triggerBlobDownload(blob, `${tagName}.svg`);
}

async function exportSVG() {
    await downloadTagSVG(buildCurrentTagForExport());
}

let _iconIdCounter = 0;

async function createIconSVGElement(svgPath, x, y, w, h) {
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
                return `<svg x="${x}" y="${y}" width="${w}" height="${h}" viewBox="${viewBox}" overflow="hidden">${innerContent}</svg>\n`;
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
    downloadJSONText(_jsonExportText, _jsonExportFilename || `infinitygrid_tags_${new Date().toISOString().slice(0, 10)}.json`);
}

async function shareExportedJSON() {
    if (!_jsonExportText || typeof navigator.share !== 'function') return;

    const fileName = _jsonExportFilename || `infinitygrid_tags_${new Date().toISOString().slice(0, 10)}.json`;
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
            alert('Share failed. Try Copy instead.');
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
        alert('JSON copied. Paste it into a file and save.');
    } else {
        alert('Could not copy automatically. Select the JSON text and copy manually.');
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
        const fileName = `infinitygrid_tags_${new Date().toISOString().slice(0, 10)}.json`;
        openJSONExportModal(jsonText, fileName);
    } catch (e) {
        console.error('JSON export failed:', e);
        alert('Export failed: ' + e.message);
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
                showNotice(`Imported ${result.addedCount} new tags.`, 'success');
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
        showNotice(`Imported ${result.addedCount} new tags.`, 'success');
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
        : modal.querySelector('input:not([type="range"]), textarea, select, button');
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
    else (id === 'slotEditorModal' ? document.querySelector('.zone-inline-actions button') : null)?.focus();
    if (!document.activeElement || document.activeElement === document.body) {
        (_modalStack.at(-1)?.modal.querySelector('button, input, select, textarea') || document.querySelector('.header-actions .btn-primary'))?.focus();
    }
}

document.addEventListener('keydown', event => {
    const modal = _modalStack.at(-1)?.modal;
    if (!modal) return;
    if (event.key === 'Escape') {
        event.preventDefault();
        ({ editorModal: closeEditor, slotEditorModal: cancelZoneEdit, jsonImportModal: closeJSONImportModal, jsonExportModal: closeJSONExportModal, clearConfirmModal: closeClearAllModal })[modal.id]?.();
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
    if (!result.success) showNotice('Icons could not be loaded. You can edit text tags and use Refresh to retry.', 'error');
}

// Start the app
document.addEventListener('DOMContentLoaded', init);
window.addEventListener('resize', updateStickyUIOffsets);

