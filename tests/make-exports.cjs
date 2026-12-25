// Writes sample 3MF and STEP files, made by the code that runs in the browser:
//   node tests/make-exports.cjs <folder>
// test_export_geometry.py opens them with a CAD library. samples.json says what
// is in each file. Only the tracing is replaced, as it needs a real browser.
const fs = require('node:fs');
const path = require('node:path');
const JSZip = require('../assets/vendor/jszip.min.js');
const { loadApp } = require('./frontend-harness.cjs');

const PX_PER_MM = 28;
const { context } = loadApp({ globals: { JSZip, MessageChannel, onmessage: null } });
const drawings = new Map(); // label name: traced parts

/** Outlines of everywhere that isInk(x, y) is true, traced from pixels like a real label. */
function trace(isInk, width, height) {
    const w = Math.round(width * PX_PER_MM), h = Math.round(height * PX_PER_MM);
    const data = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
        let ink = 0;
        for (const [dx, dy] of [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]]) {
            ink += isInk((i % w + dx) / PX_PER_MM, (Math.floor(i / w) + dy) / PX_PER_MM) ? 1 : 0;
        }
        const value = 255 * (1 - ink / 4);
        data.set([value, value, value, 255], 4 * i);
    }
    return context.traceShapes(context.buildDarknessField({ width: w, height: h, data }), PX_PER_MM);
}

const square = (x, y, size) => ({ outer: [[x, y], [x + size, y], [x + size, y + size], [x, y + size]], holes: [] });

// A gear with a coloured ring and hub, a slanted nut outline, bars and small dots.
const polar = (x, y, cx, cy) => [Math.hypot(x - cx, y - cy), Math.atan2(y - cy, x - cx)];
function isGear(x, y) {
    const [r, angle] = polar(x, y, 5.2, 5.2);
    return r < 3.8 + 0.5 * Math.sign(Math.sin(angle * 9)) && r > 1;
}
const isRing = (x, y) => Math.abs(polar(x, y, 5.2, 5.2)[0] - 2.3) < 0.7;
function isRest(x, y) {
    const nut = Math.max(Math.abs(x - 14 + (y - 5) * 0.3), Math.abs((x - 14) * 0.5 + (y - 5)), Math.abs((x - 14) * 0.5 - (y - 5)));
    const dots = y > 7.6 && y < 8.6 && x > 18 && x < 32 && Math.hypot(x % 1.4 - 0.7, y - 8.1) < 0.4;
    return (nut > 1.8 && nut < 2.7) || (y > 2 && y < 3.2 && x > 18 && x < 32) || (y > 4.4 && y < 6 && x > 18 && x < 30 && (x + y) % 2 < 1.1) || dots;
}

function artwork(colored, width) {
    const inside = isInk => (x, y) => x < width - 0.6 && isInk(x, y);
    if (!colored) return [{ color: null, shapes: trace(inside((x, y) => isGear(x, y) || isRest(x, y)), width, 10.5) }];
    return [
        { color: null, shapes: trace(inside((x, y) => (isGear(x, y) && !isRing(x, y)) || isRest(x, y)), width, 10.5) },
        { color: '#ff8000', shapes: trace(isRing, width, 10.5) },
        { color: '#0060c0', shapes: trace((x, y) => polar(x, y, 5.2, 5.2)[0] < 1, width, 10.5) }
    ];
}

/** Colours that overlap at random, on points that often coincide. */
function randomParts(seed) {
    const random = () => (seed = seed * 48271 % 2147483647) / 2147483647;
    return [null, '#ff0000', '#00ff00', '#0000ff'].map(color => ({
        color,
        shapes: Array.from({ length: 3 }, () => {
            const x = 1 + 30 * random(), y = 1 + 6 * random();
            return { outer: Array.from({ length: 7 }, () => [x + 2.5 * random(), y + 2.5 * random()].map(value => Math.round(value * 4) / 4)), holes: [] };
        })
    }));
}

function makeTag(name, parts, fields = {}) {
    drawings.set(name, parts);
    return context.normalizeTag({ name, leftLayout: '0', texts: [name, ''], ...fields });
}

async function main(folder) {
    context.traceLabel = async tag => ({ ...context.getLabelSize(tag), parts: drawings.get(tag.name) });
    const samples = [];
    async function write(file, tags, options) {
        const job = { style: 'flush', colours: 'all', fit: 0, bed: { width: 256, depth: 256 }, ...options };
        const [{ blob }] = await context.createExportJob(tags, job).run();
        fs.writeFileSync(path.join(folder, file), Buffer.from(await blob.arrayBuffer()));
        samples.push({
            file, style: job.style, fit: job.fit,
            labels: tags.flatMap(tag => Array(tag.copies || 1).fill({
                name: tag.name, shape: tag.labelShape, ...context.getLabelSize(tag),
                base: context.getPrintColors(tag).base,
                inks: drawings.get(tag.name).map(part => (part.color || context.getPrintColors(tag).content).toUpperCase())
            }))
        });
    }
    const writeBoth = async (name, tag, options) => {
        await write(`${name}.step`, [tag], { ...options, output: 'step' });
        await write(`${name}.3mf`, [tag], { ...options, output: '3mf' });
    };

    for (const labelShape of ['classic', 'pred', 'plain', 'cullenect']) {
        for (const style of ['flush', 'raised']) {
            await writeBoth(`${labelShape}_${style}`, makeTag(`Größe <${labelShape}> & 'co'`, artwork(true, 34.5), { labelShape }), { style });
        }
        for (const fit of [-0.2, 0.2]) {
            await writeBoth(`${labelShape}_fit${fit}`, makeTag(`Narrow ${labelShape}`, artwork(false, 9), { labelShape, size: '0.3u' }), { fit });
        }
        await writeBoth(`${labelShape}_covered`, makeTag(`Covered ${labelShape}`, [{ color: null, shapes: [square(-20, -20, 200)] }], { labelShape }));
    }
    await writeBoth('plain_large', makeTag('Large', artwork(true, 120), { labelShape: 'plain', size: 'custom', customWidth: 120, customHeight: 60 }));
    // Ink that meets at single points: corner to corner, and holes that touch.
    const touching = [square(3, 2, 2), square(5, 4, 2), { outer: square(10, 2, 6).outer, holes: [square(11, 3, 2), square(13, 5, 2)].map(({ outer }) => outer.toReversed()) }];
    await writeBoth('touching', makeTag('Touching', [{ color: null, shapes: touching }]), { style: 'raised' });
    for (let seed = 1; seed <= 8; seed++) await writeBoth(`random_${seed}`, makeTag(`Random ${seed}`, randomParts(seed)));

    await write('plate.3mf', [
        makeTag('M3x8 & <socket>', artwork(false, 34.5), { copies: 3 }),
        makeTag('Wide', artwork(true, 76.5), { size: '2u', labelShape: 'pred' }),
        makeTag('Colours', artwork(true, 34.5), { labelShape: 'cullenect', backgroundColor: '#ffffff', contentColor: '#d81f45' })
    ], { output: 'plate' });
    fs.writeFileSync(path.join(folder, 'samples.json'), JSON.stringify(samples, null, 1));
}

main(process.argv[2]).catch(error => { console.error(error); process.exitCode = 1; });
