// ============================================
// 3MF FILES
// ============================================
// Writes labels as one multi-colour 3MF: core materials, which every slicer
// reads, plus the extruder of every part as Bambu Studio and OrcaSlicer
// understand it. Labels that share their meshes share the text made of them.

const _THREEMF_HEADER = '<?xml version="1.0" encoding="UTF-8"?>\n';
const _THREEMF_CONTENT_TYPES = `${_THREEMF_HEADER}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    + '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>'
    + '<Default Extension="config" ContentType="application/octet-stream"/></Types>';
const _THREEMF_RELATIONSHIPS = `${_THREEMF_HEADER}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
    + '<Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>';
const _THREEMF_SLICE_INFO = `${_THREEMF_HEADER}<config><header><header_item key="X-BBL-Client-Type" value="slicer"/>`
    + '<header_item key="X-BBL-Client-Version" value=""/></header></config>\n';
const _THREEMF_MATERIALS_ID = 1;

/** A UUID attribute. The number only has to be different within the file. */
function _uuidAttribute() {
    const digits = 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () => Math.floor(Math.random() * 16).toString(16));
    return `p:UUID="${digits}"`;
}

function _metadataXml(values) {
    return Object.entries(values).map(([key, value]) => `<metadata key="${key}" value="${value}"/>`).join('');
}

function _meshXml({ vertices, triangles }) {
    const parts = ['<mesh><vertices>'];
    for (let i = 0; i < vertices.length; i += 3) {
        parts.push(`<vertex x="${vertices[i] / GRID}" y="${vertices[i + 1] / GRID}" z="${vertices[i + 2] / GRID}"/>`);
    }
    parts.push('</vertices><triangles>');
    for (let i = 0; i < triangles.length; i += 3) {
        parts.push(`<triangle v1="${triangles[i]}" v2="${triangles[i + 1]}" v3="${triangles[i + 2]}"/>`);
    }
    parts.push('</triangles></mesh>');
    return parts.join('');
}

/**
 * Collects labels for one file: add({ name, x, y, meshes }) places the lower
 * left corner of a label at (x, y) on the bed, finish() gives the file as bytes.
 * Every colour is one filament, in the order in which they first appear: the
 * first plate's colour, then the colour of what is on it.
 */
function createThreemf() {
    const colors = [], materialNames = [];
    const objects = [], items = [], configs = [], instances = [];
    const meshTexts = new Map();
    let lastId = _THREEMF_MATERIALS_ID;

    function filamentOf({ color }, isPlate) {
        if (!colors.includes(color)) {
            colors.push(color);
            materialNames.push(`${isPlate ? 'Base' : 'Content'}_${color.slice(1)}`);
        }
        return colors.indexOf(color);
    }

    function add({ name, x, y, meshes }) {
        // Readers built on lib3mf know the named entities only.
        const title = escapeXml(name).trim().replaceAll('&#39;', '&apos;') || `Label ${instances.length + 1}`;
        const parts = meshes.map((mesh, i) => ({ id: ++lastId, mesh, filament: filamentOf(mesh, i === 0) }));
        const id = ++lastId;
        for (const part of parts) {
            if (!meshTexts.has(part.mesh)) meshTexts.set(part.mesh, _meshXml(part.mesh));
            objects.push(
                `<object id="${part.id}" name="${part.mesh.name}" type="model" pid="${_THREEMF_MATERIALS_ID}" pindex="${part.filament}" ${_uuidAttribute()}>`,
                meshTexts.get(part.mesh), '</object>');
        }
        objects.push(`<object id="${id}" name="${title}" type="model" ${_uuidAttribute()}><components>`,
            ...parts.map(part => `<component objectid="${part.id}" ${_uuidAttribute()}/>`), '</components></object>');

        const { vertices } = meshes[0];
        const corner = axis => {
            let least = Infinity;
            for (let i = axis; i < vertices.length; i += 3) least = Math.min(least, vertices[i]);
            return least / GRID;
        };
        const shift = [x - corner(0), y - corner(1), 0].map(value => Number(value.toFixed(6))).join(' ');
        items.push(`<item objectid="${id}" transform="1 0 0 0 1 0 0 0 1 ${shift}" ${_uuidAttribute()}/>`);
        configs.push(`<object id="${id}">${_metadataXml({ name: title, extruder: parts[0].filament + 1 })}`,
            ...parts.map(part => `<part id="${part.id}" subtype="normal_part">${_metadataXml({
                name: part.mesh.name, matrix: '1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1',
                source_file: 'multicolor_label.3mf', source_object_id: part.id - 1, source_volume_id: 0,
                source_offset_x: 0, source_offset_y: 0, source_offset_z: 0, extruder: part.filament + 1
            })}</part>`), '</object>');
        instances.push(id);
    }

    async function finish() {
        const plate = _metadataXml({
            plater_id: 1, plater_name: '', locked: 'false',
            filament_map_mode: 'Auto For Flush', filament_maps: colors.map((_, i) => i + 1).join(' ')
        }) + instances.map((id, i) => `<model_instance>${_metadataXml({ object_id: id, instance_id: 0, identify_id: i + 1 })}</model_instance>`).join('');
        const project = {
            filament_colour: colors,
            extruder_colour: [colors[0]],
            filament_type: colors.map(() => 'PLA'),
            filament_ids: colors.map(() => ''),
            filament_settings_id: materialNames,
            default_filament_profile: materialNames,
            // Orca/Bambu validate relative extrusion against a layer-change reset.
            before_layer_change_gcode: ';BEFORE_LAYER_CHANGE\n;[layer_z]\nG92 E0\n',
            use_relative_e_distances: '1'
        };
        // The pieces are joined as bytes: a full plate is too long for one text.
        const model = new Blob([
            `${_THREEMF_HEADER}<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"`,
            ' xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06" xmlns:BambuStudio="http://schemas.bambulab.com/package/2021">',
            '<metadata name="Application">OrcaSlicer</metadata><metadata name="BambuStudio:3mfVersion">1</metadata>',
            `<resources><basematerials id="${_THREEMF_MATERIALS_ID}">`,
            ...colors.map((color, i) => `<base name="${materialNames[i]}" displaycolor="${color}"/>`), '</basematerials>',
            ...objects, `</resources><build ${_uuidAttribute()}>`, ...items, '</build></model>'
        ]);
        const zip = new JSZip();
        const addFile = (path, content) => zip.file(path, content, { createFolders: false });
        addFile('[Content_Types].xml', _THREEMF_CONTENT_TYPES);
        addFile('_rels/.rels', _THREEMF_RELATIONSHIPS);
        addFile('3D/3dmodel.model', new Uint8Array(await model.arrayBuffer()));
        addFile('Metadata/model_settings.config', `${_THREEMF_HEADER}<config>${configs.join('')}<plate>${plate}</plate></config>`);
        addFile('Metadata/project_settings.config', JSON.stringify(project, null, 2));
        addFile('Metadata/slice_info.config', _THREEMF_SLICE_INFO);
        return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 3 } });
    }

    return { add, finish };
}
