// ============================================
// STEP FILES
// ============================================
// Writes a label as STEP (AP214) for CAD programs: real faces with holes, true
// arcs around the plate, and one named and coloured part for every body.

/** A decimal number the way STEP wants it: always with a point, never an exponent. */
const _stepNumber = value => value.toFixed(12).replace(/0+$/, '');

function _stepText(text) {
    return `'${Array.from(text, char => {
        const code = char.codePointAt(0);
        if (char === "'" || char === '\\') return char + char;
        if (code >= 0x20 && code < 0x7f) return char;
        const [kind, length] = code > 0xffff ? ['X4', 8] : ['X2', 4];
        return `\\${kind}\\${code.toString(16).toUpperCase().padStart(length, '0')}\\X0\\`;
    }).join('')}'`;
}

/** The numbered lines of a STEP file. shared() writes the same line only once. */
function _createStepLines() {
    const lines = [], known = new Map();
    const add = text => `#${lines.push(text)}`;
    const shared = text => {
        if (!known.has(text)) known.set(text, add(text));
        return known.get(text);
    };
    const triple = values => values.map(_stepNumber).join(',');
    const point = (...at) => shared(`CARTESIAN_POINT('',(${triple(at)}))`);
    const direction = (...way) => shared(`DIRECTION('',(${triple(way)}))`);
    const axes = (origin, z, x) => shared(`AXIS2_PLACEMENT_3D('',${point(...origin)},${direction(...z)},${direction(...x)})`);
    return { lines, add, shared, point, direction, axes };
}

/**
 * One closed body. Corners are { x, y, z, ref, id }, a loop is a list of edges, and
 * every face has its loops counter-clockwise as seen from outside the body.
 */
function _createStepBody({ add, shared, point, direction, axes }) {
    const points = new Map(), edges = new Map();
    const faces = [];
    let count = 0;

    /** Where a body touches itself, two corners share one point but none of their edges. */
    function corner(x, y, z) {
        const at = point(x, y, z);
        if (!points.has(at)) points.set(at, add(`VERTEX_POINT('',${at})`));
        return { x, y, z, ref: points.get(at), id: ++count };
    }

    /** From one corner to another: straight, or an arc { x, y, ccw } around (x, y). */
    function edge(from, to, arc) {
        const back = edges.get(`${to.id} ${from.id}`);
        if (back) return add(`ORIENTED_EDGE('',*,*,${back},.F.)`);
        let curve;
        if (arc) {
            const r = Math.hypot(from.x - arc.x, from.y - arc.y);
            const around = axes([arc.x, arc.y, from.z], [0, 0, arc.ccw ? 1 : -1], [(from.x - arc.x) / r, (from.y - arc.y) / r, 0]);
            curve = add(`CIRCLE('',${around},${_stepNumber(r)})`);
        } else {
            const way = [to.x - from.x, to.y - from.y, to.z - from.z];
            const length = Math.hypot(...way);
            const vector = shared(`VECTOR('',${direction(...way.map(value => value / length))},1.)`);
            curve = add(`LINE('',${point(from.x, from.y, from.z)},${vector})`);
        }
        const ref = add(`EDGE_CURVE('',${from.ref},${to.ref},${curve},.T.)`);
        edges.set(`${from.id} ${to.id}`, ref);
        return add(`ORIENTED_EDGE('',*,*,${ref},.T.)`);
    }

    function face(loops, surface, outward = true) {
        const bounds = loops.map((loop, i) =>
            add(`${i ? 'FACE_BOUND' : 'FACE_OUTER_BOUND'}('',${add(`EDGE_LOOP('',(${loop.join(',')}))`)},.T.)`));
        faces.push(add(`ADVANCED_FACE('',(${bounds.join(',')}),${surface},${outward ? '.T.' : '.F.'})`));
    }

    const flat = (loops, z, up) => face(loops, shared(`PLANE('',${axes([0, 0, z], [0, 0, up ? 1 : -1], [1, 0, 0])})`));

    /** An upright or slanted face over the line from a to b, up to d above a and c above b. */
    function wall(a, b, c, d) {
        const along = [b.x - a.x, b.y - a.y], up = [d.x - a.x, d.y - a.y, d.z - a.z];
        const normal = [along[1] * up[2], -along[0] * up[2], along[0] * up[1] - along[1] * up[0]];
        const unit = vector => vector.map(value => value / Math.hypot(...vector));
        face([[edge(a, b), edge(b, c), edge(c, d), edge(d, a)]],
            add(`PLANE('',${axes([a.x, a.y, a.z], unit(normal), unit([...along, 0]))})`));
    }

    const finish = name => add(`MANIFOLD_SOLID_BREP(${_stepText(name)},${add(`CLOSED_SHELL('',(${faces.join(',')}))`)})`);
    return { corner, edge, face, flat, wall, axes, add, finish };
}

/** A hoop's corners, and its edges as [from, to, arc] in counter-clockwise order. */
function _drawHoop(body, { ring, z }) {
    const corners = new Map();
    const cornerAt = (x, y) => {
        const key = `${toGrid(x)} ${toGrid(y)}`;
        if (!corners.has(key)) corners.set(key, body.corner(x, y, z));
        return corners.get(key);
    };
    // Each quarter circle runs from `from` to `to`; at a sharp corner they are the same.
    const arcs = ring.map(({ x, y, r, quarter }) => {
        const [cos, sin] = r ? [[1, 0], [0, 1], [-1, 0], [0, -1]][quarter] : [0, 0];
        return { x, y, r, z, quarter, from: cornerAt(x + r * cos, y + r * sin), to: cornerAt(x - r * sin, y + r * cos) };
    });
    const steps = arcs.flatMap((arc, i) => [[arcs.at(i - 1).to, arc.from], [arc.from, arc.to, arc]])
        .filter(([from, to]) => from !== to);
    return {
        arcs,
        loop: backwards => (backwards
            ? steps.toReversed().map(([from, to, arc]) => body.edge(to, from, arc && { ...arc, ccw: false }))
            : steps.map(([from, to, arc]) => body.edge(from, to, arc && { ...arc, ccw: true })))
    };
}

/** The part of a cylinder or cone between two quarter circles. */
function _addRoundWall(body, low, high, hole) {
    // Counter-clockwise as seen from outside; a hole is seen from its middle.
    const [a, b] = hole ? ['to', 'from'] : ['from', 'to'];
    const loop = [
        [low[a], low[b], { ...low, ccw: !hole }], [low[b], high[b]],
        [high[b], high[a], { ...high, ccw: Boolean(hole) }], [high[a], low[a]]
    ].filter(([from, to]) => from !== to).map(step => body.edge(...step));
    // A round surface has a seam where its angle starts: keep that on the far side.
    const middle = (low.quarter + 0.5) * Math.PI / 2;
    const seam = [-Math.cos(middle), -Math.sin(middle), 0];
    const wide = low.r > high.r ? low : high, narrow = wide === low ? high : low;
    const surface = low.r === high.r
        ? `CYLINDRICAL_SURFACE('',${body.axes([low.x, low.y, low.z], [0, 0, 1], seam)},${_stepNumber(low.r)})`
        : `CONICAL_SURFACE('',${body.axes([wide.x, wide.y, wide.z], [0, 0, Math.sign(wide.z - narrow.z)], seam)},`
            + `${_stepNumber(wide.r)},${_stepNumber(Math.atan((wide.r - narrow.r) / Math.abs(wide.z - narrow.z)))})`;
    body.face([loop], body.add(surface), !hole);
}

/** The loops around areas without the points on straight lines, unless other lines meet there. */
function _findCorners({ sheet: { start, turn } }, areas) {
    const visits = new Map();
    areas.flat(2).forEach(h => visits.set(start[h], (visits.get(start[h]) || 0) + 1));
    return areas.map(loops => loops.map(loop => loop.filter((h, i) => visits.get(start[h]) > 1
        || turn(start[loop.at(i - 1)], start[h], start[loop[(i + 1) % loop.length]]) !== 0)));
}

/** Upright walls below a loop, whose corners `low` and `high` give by half-edge. */
function _addWalls(body, loop, low, high) {
    loop.forEach((h, i) => {
        const from = loop.at(i - 1);
        body.wall(low(from), low(h), high(h), high(from));
    });
}

/** The straight edges of a loop at one height. */
function _drawLoop(body, loop, cornerOf, backwards = false) {
    const corners = loop.map(cornerOf);
    if (backwards) corners.reverse();
    return corners.map((corner, i) => body.edge(corners.at(i - 1), corner));
}

function _addStepPlate(body, { plate, plan, heights }) {
    const { sheet: { xs, ys, start, twin }, kinds, rims } = plan;
    const drawn = new Map();
    const hoopOf = hoop => {
        if (!drawn.has(hoop)) drawn.set(hoop, _drawHoop(body, hoop));
        return drawn.get(hoop);
    };
    for (const { low, high, hole } of plate.walls) {
        const below = hoopOf(low).arcs, above = hoopOf(high).arcs;
        below.forEach((arc, i) => {
            const { to } = below.at(i - 1);
            if (to !== arc.from) body.wall(to, arc.from, above[i].from, above.at(i - 1).to);
            if (arc.r || above[i].r) _addRoundWall(body, arc, above[i], hole);
        });
    }
    for (const { outer, holes, up } of plate.flats) {
        body.flat([hoopOf(outer).loop(!up), ...holes.map(hoop => hoopOf(hoop).loop(up))], outer.z, up);
    }

    const at = (point, z) => body.corner(xs[point] / GRID, ys[point] / GRID, z);
    const floors = new Map();
    const floorOf = h => {
        if (!floors.has(start[h])) floors.set(start[h], at(start[h], heights.pocket));
        return floors.get(start[h]);
    };
    const tops = numberCorners(plan, kind => kind === 0, point => ({ point }));
    const topOf = h => (tops[h].corner ??= at(tops[h].point, heights.top));
    const hoops = [plate.top.outer, ...plate.top.holes];
    for (const loops of _findCorners(plan, outlineAreas(plan, kind => kind === 0))) {
        body.flat(_sortLoops(plan, loops).map(loop => {
            if (kinds[Math.floor(twin[loop[0]] / 3)] < 0) {
                const rim = rims.findIndex(points => points.includes(start[loop[0]]));
                return hoopOf(hoops[rim]).loop(rim > 0);
            }
            _addWalls(body, loop, floorOf, topOf);
            return _drawLoop(body, loop, topOf);
        }), heights.top, true);
    }
    for (const loops of _findCorners(plan, outlineAreas(plan, kind => kind > 0))) {
        body.flat(_sortLoops(plan, loops).map(loop => _drawLoop(body, loop, floorOf)), heights.pocket, true);
    }
}

/** The outline first, then the holes in it. */
function _sortLoops({ sheet: { xs, ys, start } }, loops) {
    const areaOf = loop => _doubleArea(loop.map(h => [xs[start[h]], ys[start[h]]]));
    return [...loops].sort((a, b) => areaOf(b) - areaOf(a));
}

/** One body for every separate patch of an ink. */
function _createInkBodies(lines, { plan, heights }, kind) {
    const { xs, ys } = plan.sheet;
    const numbers = numberCorners(plan, other => other === kind, point => ({ point }));
    return _findCorners(plan, outlineAreas(plan, other => other === kind)).map(area => {
        const body = _createStepBody(lines);
        const loops = _sortLoops(plan, area);
        const cornerAt = (level, z) => h => (numbers[h][level]
            ??= body.corner(xs[numbers[h].point] / GRID, ys[numbers[h].point] / GRID, z));
        const low = cornerAt('low', heights.inkLow), high = cornerAt('high', heights.inkHigh);
        loops.forEach(loop => _addWalls(body, loop, low, high));
        body.flat(loops.map(loop => _drawLoop(body, loop, low, true)), heights.inkLow, false);
        body.flat(loops.map(loop => _drawLoop(body, loop, high)), heights.inkHigh, true);
        return body;
    });
}

/** The label as the text of a STEP file: one assembly with a part for every body. */
function buildStepFile(name, solid) {
    const lines = _createStepLines();
    const { add, axes } = lines;
    const context = add("APPLICATION_CONTEXT('core data for automotive mechanical design processes')");
    add(`APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,${context})`);
    const millimetre = add('(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))');
    const radian = add('(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))');
    const steradian = add('(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT())');
    const accuracy = add(`UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-05),${millimetre},'distance_accuracy_value','confusion accuracy')`);
    const space = add(`(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((${accuracy}))`
        + `GLOBAL_UNIT_ASSIGNED_CONTEXT((${millimetre},${radian},${steradian}))REPRESENTATION_CONTEXT('Context','3D'))`);
    const origin = axes([0, 0, 0], [0, 0, 1], [1, 0, 0]);

    function addProduct(title, shape) {
        const product = add(`PRODUCT(${_stepText(title)},${_stepText(title)},'',(${add(`PRODUCT_CONTEXT('',${context},'mechanical')`)}))`);
        add(`PRODUCT_RELATED_PRODUCT_CATEGORY('part',$,(${product}))`);
        const definition = add(`PRODUCT_DEFINITION('design','',${add(`PRODUCT_DEFINITION_FORMATION('','',${product})`)},`
            + `${add(`PRODUCT_DEFINITION_CONTEXT('part definition',${context},'design')`)})`);
        add(`SHAPE_DEFINITION_REPRESENTATION(${add(`PRODUCT_DEFINITION_SHAPE('','',${definition})`)},${shape})`);
        return definition;
    }

    const bodies = [];
    const base = _createStepBody(lines);
    _addStepPlate(base, solid);
    bodies.push({ title: 'Base_1', color: solid.baseColor, body: base });
    let count = 0;
    solid.inks.forEach(({ color }, i) => {
        for (const body of _createInkBodies(lines, solid, i + 1)) bodies.push({ title: `Content_${++count}`, color, body });
    });

    const assembly = add(`SHAPE_REPRESENTATION('',(${origin}),${space})`);
    const whole = addProduct(name, assembly);
    const styled = bodies.map(({ title, color, body }, i) => {
        const brep = body.finish(title);
        const shape = add(`ADVANCED_BREP_SHAPE_REPRESENTATION('',(${origin},${brep}),${space})`);
        const part = addProduct(title, shape);
        const usage = add(`NEXT_ASSEMBLY_USAGE_OCCURRENCE('${i + 1}',${_stepText(title)},'',${whole},${part},$)`);
        const relation = add(`(REPRESENTATION_RELATIONSHIP('','',${shape},${assembly})REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(`
            + `${add(`ITEM_DEFINED_TRANSFORMATION('','',${origin},${origin})`)})SHAPE_REPRESENTATION_RELATIONSHIP())`);
        add(`CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(${relation},${add(`PRODUCT_DEFINITION_SHAPE('Placement','Placement of an item',${usage})`)})`);
        const rgb = [1, 3, 5].map(at => _stepNumber(parseInt(color.slice(at, at + 2), 16) / 255)).join(',');
        const fill = lines.shared(`FILL_AREA_STYLE_COLOUR('',${lines.shared(`COLOUR_RGB('',${rgb})`)})`);
        const side = lines.shared(`SURFACE_SIDE_STYLE('',(${lines.shared(`SURFACE_STYLE_FILL_AREA(${lines.shared(`FILL_AREA_STYLE('',(${fill}))`)})`)}))`);
        const style = lines.shared(`PRESENTATION_STYLE_ASSIGNMENT((${lines.shared(`SURFACE_STYLE_USAGE(.BOTH.,${side})`)}))`);
        return add(`STYLED_ITEM('color',(${style}),${brep})`);
    });
    add(`MECHANICAL_DESIGN_GEOMETRIC_PRESENTATION_REPRESENTATION('',(${styled.join(',')}),${space})`);

    return [
        'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION(('InfinityGrid label'),'2;1');",
        `FILE_NAME(${_stepText(name)},'${new Date().toISOString().slice(0, 19)}',(''),(''),'InfinityGrid','InfinityGrid','');`,
        "FILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));", 'ENDSEC;', 'DATA;',
        ...lines.lines.map((line, i) => `#${i + 1}=${line};`),
        'ENDSEC;', 'END-ISO-10303-21;', ''
    ].join('\n');
}
