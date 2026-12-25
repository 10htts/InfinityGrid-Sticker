"""Write multi-material 3MF files from plain triangle meshes.

The archive is produced from scratch instead of post-processing the output of a
CAD library, so its structure does not change when that library is upgraded.
It contains core-3MF materials (read by every slicer) plus the per-part
extruder table understood by Bambu Studio and OrcaSlicer.
"""

from __future__ import annotations

import io
import json
import re
import xml.etree.ElementTree as ET
import zipfile
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from pathlib import Path
from uuid import uuid4
from xml.sax.saxutils import quoteattr

THREEMF_CORE_NS = "http://schemas.microsoft.com/3dmanufacturing/core/2015/02"
THREEMF_PRODUCTION_NS = "http://schemas.microsoft.com/3dmanufacturing/production/2015/06"
BAMBU_NS = "http://schemas.bambulab.com/package/2021"

DEFAULT_BASE_COLOR = "#000000"
DEFAULT_CONTENT_COLOR = "#FFFFFF"
# Characters XML 1.0 cannot represent, even when escaped.
_XML_FORBIDDEN = re.compile("[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]")

_CONTENT_TYPES = (
    '<?xml version="1.0" encoding="UTF-8"?>\n'
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>'
    '<Default Extension="config" ContentType="application/octet-stream"/>'
    "</Types>"
)
_RELATIONSHIPS = (
    '<?xml version="1.0" encoding="UTF-8"?>\n'
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    '<Relationship Target="/3D/3dmodel.model" Id="rel0" '
    'Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>'
    "</Relationships>"
)
_SLICE_INFO = (
    '<?xml version="1.0" encoding="UTF-8"?>\n'
    '<config><header><header_item key="X-BBL-Client-Type" value="slicer"/>'
    '<header_item key="X-BBL-Client-Version" value=""/></header></config>\n'
)


@dataclass
class Mesh:
    vertices: list[tuple[float, float, float]]
    triangles: list[tuple[int, int, int]]


@dataclass
class LabelModel:
    """One label: a base mesh and a content mesh, centred on its own origin."""

    name: str
    base: Mesh
    content: Mesh
    base_color: str = DEFAULT_BASE_COLOR
    content_color: str = DEFAULT_CONTENT_COLOR
    # Position of the label's lower-left corner on the print bed (mm).
    x: float = 5.0
    y: float = 5.0


def _number(value: float) -> str:
    text = f"{value:.6f}".rstrip("0").rstrip(".")
    return "0" if text in {"", "-0"} else text


def _uuid() -> str:
    return f'p:UUID="{uuid4()}"'


def _write_mesh_object(out, object_id: int, name: str, mesh: Mesh, material_id: int, color_index: int):
    out.write(f'<object id="{object_id}" name={quoteattr(name)} type="model" '
              f'pid="{material_id}" pindex="{color_index}" {_uuid()}><mesh><vertices>')
    out.writelines(f'<vertex x="{_number(x)}" y="{_number(y)}" z="{_number(z)}"/>' for x, y, z in mesh.vertices)
    out.write("</vertices><triangles>")
    out.writelines(f'<triangle v1="{a}" v2="{b}" v3="{c}"/>' for a, b, c in mesh.triangles)
    out.write("</triangles></mesh></object>")


def _config_metadata(parent, values: dict[str, str]):
    for key, value in values.items():
        ET.SubElement(parent, "metadata", {"key": key, "value": value})


def _xml(root) -> bytes:
    return ET.tostring(root, encoding="utf-8", xml_declaration=True)


def write_3mf(path: Path, labels: Iterable[LabelModel],
              color_pairs: Sequence[tuple[str, str]] | None = None) -> None:
    """Write every label as its own build item, sharing one filament per colour.

    A full plate has millions of vertices, so meshes are streamed to the file.
    Pass a generator together with the (base, content) colours of each label it
    will yield, and only one label is held in memory at a time.
    """
    if color_pairs is None:
        labels = list(labels)
        color_pairs = [(label.base_color, label.content_color) for label in labels]
    if not color_pairs:
        raise ValueError("At least one label is required")

    # Filament 1 is the first base colour, filament 2 the first content colour.
    colors: list[str] = []
    material_names: list[str] = []
    for pair in color_pairs:
        for role, color in zip(("Base", "Content"), pair):
            if color.upper() not in colors:
                colors.append(color.upper())
                material_names.append(f"{role}_{color.upper().lstrip('#')}")

    with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("[Content_Types].xml", _CONTENT_TYPES)
        archive.writestr("_rels/.rels", _RELATIONSHIPS)
        with archive.open("3D/3dmodel.model", "w", force_zip64=True) as entry:
            with io.TextIOWrapper(entry, encoding="utf-8", newline="\n") as out:
                settings = _write_model(out, labels, len(color_pairs), colors, material_names)
        archive.writestr("Metadata/model_settings.config",
                         ET.tostring(settings, encoding="utf-8", xml_declaration=True))
        archive.writestr("Metadata/project_settings.config",
                         json.dumps(_project_settings(colors, material_names), indent=2))
        archive.writestr("Metadata/slice_info.config", _SLICE_INFO)


def _write_model(out, labels: Iterable[LabelModel], label_count: int,
                 colors: list[str], material_names: list[str]) -> ET.Element:
    """Stream the model document and return the matching slicer settings."""
    # Objects are numbered 1..3N; the material group takes the next free ID.
    material_id = label_count * 3 + 1
    out.write('<?xml version="1.0" encoding="UTF-8"?>\n'
              f'<model unit="millimeter" xml:lang="en-US" xmlns="{THREEMF_CORE_NS}" '
              f'xmlns:p="{THREEMF_PRODUCTION_NS}" xmlns:BambuStudio="{BAMBU_NS}">'
              '<metadata name="Application">OrcaSlicer</metadata>'
              '<metadata name="BambuStudio:3mfVersion">1</metadata>'
              f'<resources><basematerials id="{material_id}">')
    for name, color in zip(material_names, colors):
        out.write(f'<base name={quoteattr(name)} displaycolor="{color}"/>')
    out.write("</basematerials>")

    settings = ET.Element("config")
    build_items: list[str] = []
    instances: list[int] = []
    for index, label in enumerate(labels):
        name = _XML_FORBIDDEN.sub("", label.name).strip() or f"Label {index + 1}"
        base_id, content_id, assembly_id = (index * 3 + offset for offset in (1, 2, 3))
        parts = (
            (base_id, "Base", label.base, colors.index(label.base_color.upper())),
            (content_id, "Content", label.content, colors.index(label.content_color.upper())),
        )
        for object_id, part_name, mesh, color_index in parts:
            _write_mesh_object(out, object_id, part_name, mesh, material_id, color_index)
        components = "".join(f'<component objectid="{object_id}" {_uuid()}/>' for object_id, *_ in parts)
        out.write(f'<object id="{assembly_id}" name={quoteattr(name)} type="model" {_uuid()}>'
                  f"<components>{components}</components></object>")

        corner = [min(vertex[axis] for vertex in label.base.vertices) for axis in range(3)]
        shift = (label.x - corner[0], label.y - corner[1], -corner[2])
        build_items.append(f'<item objectid="{assembly_id}" transform="1 0 0 0 1 0 0 0 1 '
                           f'{" ".join(_number(value) for value in shift)}" {_uuid()}/>')

        config = ET.SubElement(settings, "object", {"id": str(assembly_id)})
        _config_metadata(config, {"name": name, "extruder": str(parts[0][3] + 1)})
        for object_id, part_name, _, color_index in parts:
            part = ET.SubElement(config, "part", {"id": str(object_id), "subtype": "normal_part"})
            _config_metadata(part, {
                "name": part_name,
                "matrix": "1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1",
                "source_file": "multicolor_label.3mf",
                "source_object_id": str(object_id - 1),
                "source_volume_id": "0",
                "source_offset_x": "0", "source_offset_y": "0", "source_offset_z": "0",
                "extruder": str(color_index + 1),
            })
        instances.append(assembly_id)
    if len(instances) != label_count:
        raise ValueError("The number of labels does not match their colors")
    out.write(f'</resources><build {_uuid()}>{"".join(build_items)}</build></model>')

    plate = ET.SubElement(settings, "plate")
    _config_metadata(plate, {
        "plater_id": "1", "plater_name": "", "locked": "false",
        "filament_map_mode": "Auto For Flush",
        "filament_maps": " ".join(str(index + 1) for index in range(len(colors))),
    })
    for identify_id, assembly_id in enumerate(instances, start=1):
        instance = ET.SubElement(plate, "model_instance")
        _config_metadata(instance, {
            "object_id": str(assembly_id), "instance_id": "0", "identify_id": str(identify_id),
        })

    return settings


def _project_settings(colors: list[str], material_names: list[str]) -> dict:
    return {
        "filament_colour": colors,
        "extruder_colour": [colors[0]],
        "filament_type": ["PLA"] * len(colors),
        "filament_ids": [""] * len(colors),
        "filament_settings_id": material_names,
        "default_filament_profile": material_names,
        # Orca/Bambu validate relative extrusion against a layer-change reset.
        "before_layer_change_gcode": ";BEFORE_LAYER_CHANGE\n;[layer_z]\nG92 E0\n",
        "use_relative_e_distances": "1",
    }
