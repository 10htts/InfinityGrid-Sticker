const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

/** Load the real browser script without dispatching DOMContentLoaded.
 * Canvas metrics are deterministic stand-ins; browser/font rendering still
 * requires a browser check. Override globals for fetch and DOM-dependent tests.
 */
function loadApp({ globals = {}, storage: initialStorage = {}, elements = {} } = {}) {
    const storage = new Map(Object.entries(initialStorage));
    const listeners = new Map();
    const textContext = {
        font: '16px sans-serif',
        measureText(text) {
            const fontSize = Number(this.font.match(/([\d.]+)px/)?.[1] || 16);
            const width = String(text).length * fontSize * 0.6;
            return { width, actualBoundingBoxLeft: 0, actualBoundingBoxRight: width };
        }
    };
    function makeElement(tagName = 'div') {
        const classes = new Set();
        const attributes = new Map();
        return {
            tagName: tagName.toUpperCase(),
            style: { setProperty() {} },
            dataset: {},
            value: '',
            textContent: '',
            innerHTML: '',
            children: [],
            disabled: false,
            classList: {
                add(...values) { values.forEach(value => classes.add(value)); },
                remove(...values) { values.forEach(value => classes.delete(value)); },
                contains(value) { return classes.has(value); },
                toggle(value, force) {
                    const shouldAdd = force === undefined ? !classes.has(value) : force;
                    if (shouldAdd) classes.add(value);
                    else classes.delete(value);
                    return shouldAdd;
                }
            },
            appendChild(child) { this.children.push(child); return child; },
            append(...children) { this.children.push(...children); },
            replaceChildren(...children) { this.children = [...children]; },
            removeChild(child) { this.children = this.children.filter(item => item !== child); },
            addEventListener() {},
            removeEventListener() {},
            setAttribute(name, value) { attributes.set(name, String(value)); },
            getAttribute(name) { return attributes.get(name) ?? null; },
            querySelector() { return null; },
            querySelectorAll() { return []; },
            focus() {},
            click() {},
            remove() {},
            getBoundingClientRect() { return { width: 0, height: 0, top: 0, left: 0 }; },
            getContext: tagName === 'canvas' ? () => textContext : undefined
        };
    }
    const document = {
        fonts: { load: async () => [], check: () => true },
        body: makeElement('body'),
        documentElement: makeElement('html'),
        createElement: makeElement,
        getElementById: id => elements[id] ?? null,
        querySelector: () => null,
        querySelectorAll: () => [],
        addEventListener(name, callback) { listeners.set(name, callback); }
    };
    const context = vm.createContext({
        console,
        document,
        localStorage: {
            getItem: key => storage.get(key) ?? null,
            setItem: (key, value) => storage.set(key, String(value)),
            removeItem: key => storage.delete(key),
            clear: () => storage.clear()
        },
        // Long UI timers (notices) must not keep the test process alive.
        setTimeout: (callback, delay, ...args) => {
            const timer = setTimeout(callback, delay, ...args);
            return delay > 1000 ? timer.unref() : timer;
        },
        clearTimeout,
        setInterval,
        clearInterval,
        performance,
        Blob,
        URL,
        URLSearchParams,
        AbortController,
        TextEncoder,
        TextDecoder,
        Uint8Array,
        Response,
        Request,
        Headers,
        atob,
        btoa,
        navigator: {},
        location: { origin: 'http://localhost', href: 'http://localhost/' },
        requestAnimationFrame: callback => setTimeout(callback, 0),
        cancelAnimationFrame: clearTimeout,
        fetch: async url => {
            if (url === '/assets/fonts/Bungee-Regular.ttf') {
                const font = fs.readFileSync(path.join(__dirname, '..', 'assets', 'fonts', 'Bungee-Regular.ttf'));
                return new Response(font, { headers: { 'Content-Type': 'font/ttf' } });
            }
            throw new Error(`Unexpected fetch ${url}: provide a test stub`);
        },
        alert() {},
        confirm: () => true,
        ...globals
    });
    context.window = context;
    context.addEventListener = (name, callback) => listeners.set(`window:${name}`, callback);
    // Load exactly the scripts the page loads, in the same order.
    const root = path.join(__dirname, '..');
    const page = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    for (const [, file] of page.matchAll(/<script src="\/(assets\/js\/[^"?]+)/g)) {
        vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context, { filename: file });
    }
    return {
        context,
        evaluate: code => vm.runInContext(code, context),
        get state() { return vm.runInContext('state', context); },
        document: context.document,
        storage,
        elements,
        listeners,
        makeElement
    };
}

module.exports = { loadApp };
