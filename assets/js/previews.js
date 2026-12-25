// ============================================
// LABEL PREVIEWS
// ============================================
// Small pictures of saved labels. Each is drawn once, when it first scrolls
// into view, and kept for as long as its label object exists.

const PREVIEW_PX_PER_MM = 10;
const PREVIEW_CONCURRENCY = 3;
const _previewUrls = new WeakMap();
const _previewQueue = [];
let _previewsActive = 0;
let _previewObserver = null;

/** An <img> tag that hydratePreviews() fills in, inside the drawn plate. */
function renderPreviewHtml(tag, { alt = tag.name } = {}) {
    return renderPlateHtml(tag, `<img data-preview="${escapeHtml(tag.id)}" alt="${escapeHtml(alt)}" draggable="false">`);
}

/** Load the previews inside `root`. `tags` are the labels its images refer to. */
function hydratePreviews(root, tags = state.tags) {
    const byId = new Map(tags.map(tag => [tag.id, tag]));
    for (const image of root.querySelectorAll('img[data-preview]')) {
        const tag = byId.get(image.dataset.preview);
        if (!tag) continue;
        const ready = _previewUrls.get(tag);
        if (typeof ready === 'string') { image.src = ready; continue; }
        image._previewTag = tag;
        if (typeof IntersectionObserver !== 'function') { showPreview(image, tag); continue; }
        _previewObserver ||= new IntersectionObserver(entries => {
            for (const entry of entries) {
                if (!entry.isIntersecting) continue;
                _previewObserver.unobserve(entry.target);
                showPreview(entry.target, entry.target._previewTag);
            }
        }, { rootMargin: '300px' });
        _previewObserver.observe(image);
    }
}

async function showPreview(image, tag) {
    try {
        const url = await getPreviewUrl(tag);
        // The image may belong to another version of the label by now.
        if (image._previewTag === tag) image.src = url;
    } catch (error) {
        console.error('Preview failed for label:', tag.id, error);
    }
}

/** URL of a label's picture in its print colours. */
function getPreviewUrl(tag) {
    if (!_previewUrls.has(tag)) {
        const url = new Promise((resolve, reject) => _previewQueue.push({ tag, resolve, reject }));
        _previewUrls.set(tag, url);
        url.then(value => _previewUrls.set(tag, value), () => _previewUrls.delete(tag));
        pumpPreviews();
    }
    return Promise.resolve(_previewUrls.get(tag));
}

/** Redraw everything next time, for example after the icons changed. */
function forgetPreviews(tags = state.tags) {
    tags.forEach(tag => _previewUrls.delete(tag));
}

async function pumpPreviews() {
    if (_previewsActive >= PREVIEW_CONCURRENCY || !_previewQueue.length) return;
    _previewsActive++;
    const { tag, resolve, reject } = _previewQueue.shift();
    pumpPreviews();
    try {
        resolve(await drawPreview(tag));
    } catch (error) {
        reject(error);
    } finally {
        _previewsActive--;
        pumpPreviews();
    }
}

/** A bitmap is tiny next to an SVG, which has to carry the whole font. */
async function drawPreview(tag) {
    const { width, height } = getLabelSize(tag);
    const image = new Image();
    image.src = svgToDataUrl(await generateSVGString(withPrintColors(tag)));
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(width * PREVIEW_PX_PER_MM);
    canvas.height = Math.round(height * PREVIEW_PX_PER_MM);
    canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('The picture could not be created.');
    return URL.createObjectURL(blob);
}
