"""Isolated native CAD worker entry point.

This module deliberately has no build123d import at module scope.  The API
process starts this file as a separate Python process, so OpenCascade memory is
released with the child after every export and a hung/crashed operation can be
terminated without poisoning the ASGI worker.

A request is a JSON file holding one or more labels.  All labels of a request
share one process, because importing the CAD stack costs more than a label.
"""

from __future__ import annotations

import argparse
import copy
import gc
import json
import os
import re
import tempfile
import zipfile
from pathlib import Path

from threemf import DEFAULT_BASE_COLOR, DEFAULT_CONTENT_COLOR, LabelModel, Mesh, write_3mf

# Physical label dimensions in millimetres. `.label-plate` in
# assets/css/app.css mirrors the outline so that the preview matches the print.
BASE_THICKNESS = 0.8
BASE_DEPTH = 11.5
BASE_SIDE_MARGIN = 1.3
BASE_CORNER_RADIUS = 0.9
TAB_EXTRA_LENGTH = 2.0
TAB_DEPTH = 5.7
EDGE_CHAMFER = 0.2
CONTENT_HEIGHT = 0.2
RAISED_ANCHOR = 0.04
MESH_TOLERANCE = 0.01

# Cullenect labels (https://github.com/CullenJWebb/Cullenect-Labels, MIT).
# Every layer is (z, height, inset, segments); the groove between the bottom
# and top layer clips onto the ribs of the socket. One-unit labels also get the
# gaps of the V1 latches, so that they fit both socket generations.
CULLENECT_THICKNESS = 1.2
CULLENECT_DEPTH = 11.0
CULLENECT_SIDE_MARGIN = 1.5
CULLENECT_CORNER_RADIUS = 0.5
CULLENECT_GROOVE = 0.2
CULLENECT_V1_LENGTH = 36.0
CULLENECT_V1_BOTTOM = ((5.395, 11.18, 11.18, 5.395), 0.95)
CULLENECT_V1_MIDDLE = ((4.695, 10.18, 10.18, 4.695), 1.95)


def build_base(width: float, shape: str = "classic"):
    """The label plate without any content."""
    return build_cullenect_base(width) if shape == "cullenect" else build_classic_base(width)


def build_cullenect_base(width: float):
    """A plate that clips into a Cullenect socket."""
    from build123d import BuildPart, BuildSketch, Locations, Plane, RectangleRounded, extrude

    length = width + CULLENECT_SIDE_MARGIN
    has_v1_latches = abs(length - CULLENECT_V1_LENGTH) < 0.01
    layers = (
        (0.0, 0.2, 0.0, CULLENECT_V1_BOTTOM if has_v1_latches else None),
        (0.2, 0.6, CULLENECT_GROOVE, CULLENECT_V1_MIDDLE if has_v1_latches else None),
        (0.8, CULLENECT_THICKNESS - 0.8, 0.0, None),
    )
    with BuildPart() as base:
        for z, height, inset, segmented in layers:
            segments, gap = segmented or ((length - 2 * inset,), 0.0)
            left = -length / 2 + inset
            with BuildSketch(Plane.XY.offset(z)):
                for segment in segments:
                    with Locations((left + segment / 2, 0)):
                        RectangleRounded(segment, CULLENECT_DEPTH - 2 * inset, CULLENECT_CORNER_RADIUS)
                    left += segment + gap
            extrude(amount=height)
    return base.part


def build_classic_base(width: float):
    """The InfinityGrid plate that slides into the bin by its side tabs."""
    from build123d import Axis, BuildPart, BuildSketch, RectangleRounded, chamfer, extrude

    with BuildPart() as base:
        length = width + BASE_SIDE_MARGIN
        with BuildSketch():
            RectangleRounded(length, BASE_DEPTH, BASE_CORNER_RADIUS)
            RectangleRounded(length + TAB_EXTRA_LENGTH, TAB_DEPTH, 0.2)
        extrude(amount=BASE_THICKNESS)
        faces = base.faces().sort_by(Axis.Z)
        edges = faces[-1].outer_wire().edges() + faces[0].outer_wire().edges()
        try:
            chamfer(edges, length=EDGE_CHAMFER)
        except Exception as exc:
            print(f"Warning: Chamfer failed on base: {exc}")
    return base.part


def build_label_parts_from_svg(svg_path: Path, w, h, sty, base=None, shape="classic"):
    """Build the base and content solids for one validated SVG document."""
    from build123d import BuildSketch, Locations, Part, Solid, Vector, import_svg, insert

    width, height = float(w), float(h)
    with BuildSketch() as sketch:
        with Locations((-width / 2, -height / 2)):
            insert(import_svg(str(svg_path)))
    # The sketch has already merged overlapping shapes, so its faces are
    # disjoint and the extruded solids need no slow 3D union. A face pointing
    # down would extrude to an inside-out solid.
    faces = [face if face.normal_at().Z > 0 else -face for face in sketch.sketch.faces()]

    def extrude_content(z_offset: float, depth: float):
        lift = Vector(0, 0, z_offset)
        # Copy first: OpenCascade stores the triangulation on the shape, so solids
        # sharing edges would be meshed with each other's leftovers and leak.
        return [Solid.extrude(copy.deepcopy(face).translate(lift), Vector(0, 0, depth)) for face in faces]

    top = CULLENECT_THICKNESS if shape == "cullenect" else BASE_THICKNESS
    # The pocket is slightly deeper than the content so that slicers never see
    # two coincident faces.
    if sty == "flush":
        sink, total, clearance = CONTENT_HEIGHT, CONTENT_HEIGHT, 0.02
    else:
        sink, total, clearance = RAISED_ANCHOR, CONTENT_HEIGHT + RAISED_ANCHOR, 0.01
    content = extrude_content(top - sink, total)
    pocket = extrude_content(top - sink - clearance, sink + clearance)
    return (build_base(width, shape) if base is None else base) - pocket, Part(children=content)


def shape_to_mesh(shape) -> Mesh:
    """Tessellate all solids into one mesh, welding vertices shared by faces."""
    vertices: list[tuple[float, float, float]] = []
    triangles: list[tuple[int, int, int]] = []
    for solid in shape.solids():
        # Weld per solid: solids that merely touch must stay separate shells.
        index_of: dict[tuple[int, int, int], int] = {}
        points, faces = solid.tessellate(MESH_TOLERANCE)
        remap = []
        for point in points:
            key = (round(point.X * 1e5), round(point.Y * 1e5), round(point.Z * 1e5))
            if key not in index_of:
                index_of[key] = len(vertices)
                vertices.append((key[0] / 1e5, key[1] / 1e5, key[2] / 1e5))
            remap.append(index_of[key])
        for a, b, c in faces:
            triangle = (remap[a], remap[b], remap[c])
            if len(set(triangle)) == 3:
                triangles.append(triangle)
    if not triangles:
        raise ValueError("The label has no printable geometry")
    return Mesh(vertices, triangles)


def _write_step(path: Path, name: str, base, content, base_color: str, content_color: str) -> None:
    from build123d import Color, Compound, export_step

    children = []
    for part_name, part, color in (("Base", base, base_color), ("Content", content, content_color)):
        solids = part.solids()
        for index, solid in enumerate(solids):
            solid.label = f"{part_name}_{index + 1}"
            solid.color = Color(*(int(color[i:i + 2], 16) / 255 for i in (1, 3, 5)))
            children.append(solid)
    export_step(Compound(label=name, children=children), str(path))


def safe_file_stem(name: str, index: int) -> str:
    return f"{index + 1:02d}_{re.sub(r'[^a-zA-Z0-9]+', '_', name).strip('_')[:80] or 'label'}"


def build_export(labels: list[dict], style: str, format_name: str, output_path: Path) -> None:
    """Build all labels and write one file.

    ``step``/``3mf`` write a single document (3MF accepts many labels);
    ``step.zip``/``3mf.zip`` write one document per label into a ZIP archive.
    """
    file_format, _, container = format_name.partition(".")
    colors = [(label.get("base_color") or DEFAULT_BASE_COLOR,
               label.get("content_color") or DEFAULT_CONTENT_COLOR) for label in labels]
    bases: dict[tuple[float, str], object] = {}
    with tempfile.TemporaryDirectory(dir=output_path.parent) as temp_dir:
        svg_path = Path(temp_dir) / "label.svg"
        document = Path(temp_dir) / f"label.{file_format}"

        def write_document(path: Path, index: int) -> None:
            """Write one label as STEP, or as a 3MF of its own."""
            if file_format == "3mf":
                write_3mf(path, [build_model(index)])
            else:
                _write_step(path, label_name(index), *build_parts(index), *colors[index])

        def label_name(index: int) -> str:
            return labels[index].get("name") or f"Label {index + 1}"

        def build_parts(index: int):
            label = labels[index]
            width = float(label["width"])
            # CAD shapes are few Python objects but many megabytes, so the
            # collector would not free the previous label's cycles in time.
            gc.collect()
            svg_path.write_text(label["svg"], encoding="utf-8")
            shape = label.get("label_shape") or "classic"
            if (width, shape) not in bases:
                bases[width, shape] = build_base(width, shape)
            try:
                return build_label_parts_from_svg(svg_path, width, label["height"], style, bases[width, shape], shape)
            except Exception as exc:
                raise ValueError(f"Label {index + 1}: {exc}") from exc

        def build_model(index: int) -> LabelModel:
            base, content = build_parts(index)
            try:
                meshes = shape_to_mesh(base), shape_to_mesh(content)
            except Exception as exc:
                raise ValueError(f"Label {index + 1}: {exc}") from exc
            label = labels[index]
            return LabelModel(label_name(index), *meshes, *colors[index],
                              x=float(label.get("x", 5.0)), y=float(label.get("y", 5.0)))

        if container:
            for index in range(len(labels)):
                write_document(document, index)
                # Move each file into the archive at once: the deployment only
                # has a small /tmp, and STEP files compress very well.
                with zipfile.ZipFile(output_path, "a", compression=zipfile.ZIP_DEFLATED) as archive:
                    archive.write(document, f"{safe_file_stem(label_name(index), index)}.{file_format}")
                document.unlink()
        elif file_format == "3mf":
            # A generator, so that only one label's meshes are in memory.
            write_3mf(output_path, (build_model(index) for index in range(len(labels))), colors)
        else:
            write_document(output_path, 0)


def _write_status(status_path: Path, status: str, detail: str = "") -> None:
    payload = json.dumps({"status": status, "detail": detail[:500]}, separators=(",", ":"))
    fd, tmp_name = tempfile.mkstemp(
        prefix=f"{status_path.name}.", suffix=".part",
        dir=str(status_path.parent), text=True
    )
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as output:
            output.write(payload)
        os.replace(tmp_name, status_path)
    finally:
        try:
            os.unlink(tmp_name)
        except FileNotFoundError:
            pass


def run_export(request_path: Path) -> int:
    """Run one export request; the parent reads the output once status exists."""
    request = json.loads(request_path.read_text(encoding="utf-8"))
    status_path = Path(request["status_path"])
    try:
        build_export(request["labels"], request["style"], request["format"], Path(request["output_path"]))
        _write_status(status_path, "ok")
        return 0
    except BaseException as exc:
        try:
            _write_status(status_path, "error", str(exc))
        except BaseException:
            pass
        return 2


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("request", type=Path)
    args = parser.parse_args()
    return run_export(args.request)


if __name__ == "__main__":
    raise SystemExit(main())
