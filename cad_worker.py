"""Isolated native CAD worker entry point.

This module deliberately has no build123d import at module scope.  The API
process starts this file as a separate Python process, so OpenCascade memory is
released with the child after every export and a hung/crashed operation can be
terminated without poisoning the ASGI worker.
"""

from __future__ import annotations

import argparse
import json
import os
import tempfile
from pathlib import Path


def build_label_parts_from_svg(svg_path: Path, w, h, sty):
    """Build the two native solids for one validated SVG document."""
    from build123d import BuildPart, BuildSketch, Color, Plane, add, extrude, import_svg

    base_color = Color(0, 0, 0)
    content_color = Color(1, 1, 1)
    base_thickness = 0.8
    svg_width_val = float(w)
    svg_height_val = float(h)

    with BuildPart() as base:
        length = svg_width_val + 1.3
        base_width_val = 11.5
        chamfer_val = 0.2
        corner_radius = 0.9
        with BuildSketch() as _sketch:
            from build123d import RectangleRounded, chamfer, Axis
            RectangleRounded(length, base_width_val, corner_radius)
            RectangleRounded(length + 2, 5.7, 0.2)
        extrude(amount=base_thickness)
        top_edges = base.faces().sort_by(Axis.Z)[-1].outer_wire().edges()
        bottom_edges = base.faces().sort_by(Axis.Z)[0].outer_wire().edges()
        try:
            chamfer(top_edges + bottom_edges, length=chamfer_val)
        except Exception as exc:
            print(f"Warning: Chamfer failed on base: {exc}")
        _set_shape_metadata(base.part, label="Base_Black", material="Base_Black", color=base_color)

    from build123d import Locations

    def build_svg_part(z_offset: float, depth: float):
        with BuildPart() as part:
            with BuildSketch(Plane.XY.offset(z_offset)):
                with Locations((-svg_width_val / 2, -svg_height_val / 2)):
                    add(import_svg(str(svg_path)))
            extrude(amount=depth)
        return part.part

    if sty == "flush":
        inlay_depth = 0.2
        floor_clearance = 0.02
        pocket_depth = inlay_depth + floor_clearance
        cutter_part = build_svg_part(base_thickness - pocket_depth, pocket_depth)
        content_part = build_svg_part(base_thickness - inlay_depth, inlay_depth)
        base.part -= cutter_part
    else:
        raised_height = 0.2
        anchor_depth = 0.04
        floor_clearance = 0.01
        pocket_depth = anchor_depth + floor_clearance
        cutter_part = build_svg_part(base_thickness - pocket_depth, pocket_depth)
        content_part = build_svg_part(base_thickness - anchor_depth, raised_height + anchor_depth)
        base.part -= cutter_part

    _set_shape_metadata(content_part, label="Content_White", material="Content_White", color=content_color)
    for i, solid in enumerate(base.part.solids()):
        _set_shape_metadata(solid, label=f"Base_Black_{i + 1}", material="Base_Black", color=base_color)
    for i, solid in enumerate(content_part.solids()):
        _set_shape_metadata(solid, label=f"Content_White_{i + 1}", material="Content_White", color=content_color)
    return base.part, content_part


def _set_shape_metadata(shape, *, label=None, material=None, color=None):
    if label is not None:
        try:
            shape.label = label
        except Exception:
            pass
    if material is not None:
        try:
            shape.material = material
        except Exception:
            pass
    if color is not None:
        try:
            shape.color = color
        except Exception:
            pass


def build_step_worker(svg_text, w, h, sty, result):
    from build123d import Compound, export_step
    try:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_path = Path(temp_dir)
            svg_path = temp_path / "label_content.svg"
            svg_path.write_text(svg_text, encoding="utf-8")
            base_part, content_part = build_label_parts_from_svg(svg_path, w, h, sty)
            assembly = Compound(label="InfinityGrid_Label", children=base_part.solids() + content_part.solids())
            step_path = temp_path / "multicolor_label.step"
            export_step(assembly, str(step_path))
            result.put(("ok", step_path.read_bytes()))
    except Exception as exc:
        result.put(("err", str(exc)))


def build_3mf_worker(svg_text, w, h, sty, result):
    from build123d import Mesher
    try:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_path = Path(temp_dir)
            svg_path = temp_path / "label_content.svg"
            svg_path.write_text(svg_text, encoding="utf-8")
            base_part, content_part = build_label_parts_from_svg(svg_path, w, h, sty)
            mesh = Mesher()
            mesh.add_shape(base_part)
            mesh.add_shape(content_part)
            three_mf_path = temp_path / "multicolor_label.3mf"
            mesh.write(three_mf_path)
            import server
            server._apply_3mf_materials(
                three_mf_path,
                base_item_count=len(base_part.solids()),
                content_item_count=len(content_part.solids()),
            )
            result.put(("ok", three_mf_path.read_bytes()))
    except Exception as exc:
        result.put(("err", str(exc)))


class _Result:
    def __init__(self, output_path: Path):
        self.output_path = output_path
        self.value = None

    def put(self, value):
        status, payload = value
        self.value = status
        if status == "ok":
            # The CAD bytes never travel through a pipe or stdout.
            fd, tmp_name = tempfile.mkstemp(
                prefix=f"{self.output_path.name}.", suffix=".part",
                dir=str(self.output_path.parent)
            )
            try:
                with os.fdopen(fd, "wb") as output:
                    output.write(payload)
                    output.flush()
                    os.fsync(output.fileno())
                os.replace(tmp_name, self.output_path)
            finally:
                try:
                    os.unlink(tmp_name)
                except FileNotFoundError:
                    pass


def _write_status(status_path: Path, status: str, detail: str = "") -> None:
    payload = json.dumps({"status": status, "detail": detail[:500]}, separators=(",", ":"))
    fd, tmp_name = tempfile.mkstemp(
        prefix=f"{status_path.name}.", suffix=".part",
        dir=str(status_path.parent), text=True
    )
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as output:
            output.write(payload)
            output.flush()
            os.fsync(output.fileno())
        os.replace(tmp_name, status_path)
    finally:
        try:
            os.unlink(tmp_name)
        except FileNotFoundError:
            pass


def run_export(request_path: Path) -> int:
    """Run one export request and write only a small status file."""
    request = json.loads(request_path.read_text(encoding="utf-8"))
    svg_path = Path(request["svg_path"])
    output_path = Path(request["output_path"])
    status_path = Path(request["status_path"])
    format_name = request["format"]
    try:
        # Importing server is cheap; it does not import build123d.  The
        # selected worker loads native CAD only after this child has started.
        import server

        svg_text = svg_path.read_text(encoding="utf-8")
        worker = server.build_step_worker if format_name == "step" else server.build_3mf_worker
        result = _Result(output_path)
        worker(svg_text, float(request["width"]), float(request["height"]), request["style"], result)
        if result.value == "ok" and output_path.is_file():
            _write_status(status_path, "ok")
            return 0
        _write_status(status_path, "error", "CAD worker did not produce an output file")
        return 2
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
