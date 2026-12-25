"""Real CAD round trips for every export format, using realistic lettering."""

import json
import math
import tempfile
import unittest
import xml.etree.ElementTree as ET
import zipfile
from collections import Counter
from pathlib import Path

from build123d import Mesher, import_step
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont

import cad_worker
from threemf import THREEMF_CORE_NS, LabelModel, Mesh, write_3mf

ROOT = Path(__file__).resolve().parent.parent
FONT = TTFont(ROOT / "assets" / "fonts" / "Bungee-Regular.ttf")
SQUARE = '<path d="M3 2h5v5h-5z"/>'


def lettering(text, x, baseline, size):
    glyphs, cmap, scale = FONT.getGlyphSet(), FONT.getBestCmap(), size / FONT["head"].unitsPerEm
    paths = []
    for character in text:
        glyph = glyphs[cmap[ord(character)]]
        pen = SVGPathPen(glyphs)
        glyph.draw(TransformPen(pen, (scale, 0, 0, -scale, x, baseline)))
        paths.append(f'<path d="{pen.getCommands()}"/>')
        x += glyph.width * scale
    return "".join(paths)


def label(content=SQUARE, width=34.5, **values):
    return {
        "svg": f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}mm" height="10.5mm" '
               f'viewBox="0 0 {width} 10.5">{content}</svg>',
        "width": width, "height": 10.5, **values,
    }


LETTERED = label(lettering("M3X8 B0", 1, 5, 5) + lettering("SOCKET", 1, 9.5, 4), name="M3x8 & <socket>")


class NativeExportTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)

    def export(self, labels, style="flush", format_name="3mf"):
        path = self.folder / f"{style}.{format_name}"
        cad_worker.build_export(labels, style, format_name, path)
        return path

    def read_strict(self, path):
        mesher = Mesher()
        reader = mesher.model.QueryReader("3mf")
        reader.SetStrictModeActive(True)
        reader.ReadFromFile(str(path))
        self.assertEqual(reader.GetWarningCount(), 0)
        meshes, iterator = [], mesher.model.GetMeshObjects()
        while iterator.MoveNext():
            meshes.append(iterator.GetCurrentMeshObject())
        return mesher, meshes

    def test_step_preserves_solids_and_style_height(self):
        for style, height in (("flush", 0.8), ("raised", 1.0)):
            with self.subTest(style=style):
                assembly = import_step(self.export([label()], style, "step"))
                self.assertEqual(len(assembly.solids()), 2)
                self.assertAlmostEqual(assembly.bounding_box().max.Z, height, places=5)
                self.assertTrue(all(solid.volume > 0 for solid in assembly.solids()))

    def test_content_lands_where_the_drawing_puts_it(self):
        path = self.folder / "label.svg"
        path.write_text(label()["svg"])
        base, content = cad_worker.build_label_parts_from_svg(path, 34.5, 10.5, "flush")
        box = content.bounding_box()
        # x: 3..8 from the left edge; y: 2..7 from the top edge.
        for actual, expected in ((box.min.X, -14.25), (box.max.X, -9.25), (box.max.Y, 3.25), (box.min.Y, -1.75)):
            self.assertAlmostEqual(actual, expected, places=3)
        self.assertAlmostEqual(content.volume, 5 * 5 * 0.2, places=3)

    def test_lettering_is_strictly_valid_and_watertight_in_both_styles(self):
        for style in ("flush", "raised"):
            with self.subTest(style=style):
                mesher, meshes = self.read_strict(self.export([LETTERED], style))
                self.assertEqual(len(meshes), 2, "one base part and one content part")
                colors = []
                for mesh in meshes:
                    self.assertTrue(mesh.IsManifoldAndOriented(), mesh.GetName())
                    material_id, index, enabled = mesh.GetObjectLevelProperty()
                    self.assertTrue(enabled)
                    group = mesher.model.GetBaseMaterialGroupByID(material_id)
                    colors.append(tuple(mesher.wrapper.ColorToFloatRGBA(group.GetDisplayColor(index))))
                self.assertEqual(colors, [(0.0, 0.0, 0.0, 1.0), (1.0, 1.0, 1.0, 1.0)])

    def test_cullenect_plate_has_the_published_dimensions(self):
        # Layer areas follow from the original OpenSCAD model: rounded
        # rectangles with 0.5 mm corners, stacked 0.2 + 0.6 + 0.4 mm.
        corner = (4 - math.pi) * 0.5 ** 2
        full = {34.5: 36.0, 76.5: 78.0, 118.5: 120.0}
        for width, length in full.items():
            with self.subTest(width=width):
                base = cad_worker.build_base(width, "cullenect")
                box = base.bounding_box()
                for actual, expected in ((box.size.X, length), (box.size.Y, 11), (box.min.Z, 0), (box.max.Z, 1.2)):
                    self.assertAlmostEqual(actual, expected, places=4)
                if width == 34.5:
                    bottom = 2 * (5.395 + 11.18) * 11 - 4 * corner
                    middle = 2 * (4.695 + 10.18) * 10.6 - 4 * corner
                else:
                    bottom = length * 11 - corner
                    middle = (length - 0.4) * 10.6 - corner
                volume = 0.2 * bottom + 0.6 * middle + 0.4 * (length * 11 - corner)
                self.assertAlmostEqual(base.volume, volume, places=3)
                self.assertEqual(len(base.solids()), 1)

    def test_cullenect_labels_export_watertight_with_content_on_top(self):
        labels = [{**LETTERED, "label_shape": "cullenect"}, {**LETTERED, "y": 20},
                  label(width=76.5, y=40, label_shape="cullenect")]
        for style, height in (("flush", 1.2), ("raised", 1.4)):
            with self.subTest(style=style):
                _, meshes = self.read_strict(self.export(labels, style))
                self.assertEqual(len(meshes), 6)
                self.assertTrue(all(mesh.IsManifoldAndOriented() for mesh in meshes))
                tops = [max(vertex.Coordinates[2] for vertex in mesh.GetVertices()) for mesh in meshes]
                self.assertAlmostEqual(tops[0], 1.2, places=4)
                self.assertAlmostEqual(tops[1], height, places=4)
                self.assertAlmostEqual(tops[2], 0.8, places=4)
                step = import_step(self.export(labels[:1], style, "step"))
                self.assertAlmostEqual(step.bounding_box().max.Z, height, places=4)

    def test_plate_keeps_labels_apart_and_shares_filaments_per_color(self):
        labels = [
            {**LETTERED, "x": 5, "y": 5},
            label(name="", x=50, y=5, base_color="#ffffff", content_color="#D81F45"),
            label(width=76.5, x=5, y=20),
        ]
        path = self.export(labels)
        self.read_strict(path)
        with zipfile.ZipFile(path) as archive:
            root = ET.fromstring(archive.read("3D/3dmodel.model"))
            config = ET.fromstring(archive.read("Metadata/model_settings.config"))
            project = json.loads(archive.read("Metadata/project_settings.config"))
        items = root.findall(f"{{{THREEMF_CORE_NS}}}build/{{{THREEMF_CORE_NS}}}item")
        self.assertEqual(len(items), 3)
        corners = [tuple(float(v) for v in item.attrib["transform"].split()[9:]) for item in items]
        # The base extends half its length left of and half its depth below its origin.
        self.assertAlmostEqual(corners[0][0], 5 + 37.8 / 2, places=4)
        self.assertAlmostEqual(corners[1][0], 50 + 37.8 / 2, places=4)
        self.assertAlmostEqual(corners[2][1], 20 + 11.5 / 2, places=4)
        names = [node.attrib["value"] for node in config.findall("./object/metadata[@key='name']")]
        self.assertEqual(names, ["M3x8 & <socket>", "Label 2", "Label 3"])
        extruders = [node.attrib["value"] for node in config.findall("./object/part/metadata[@key='extruder']")]
        self.assertEqual(project["filament_colour"], ["#000000", "#FFFFFF", "#D81F45"])
        self.assertEqual(extruders, ["1", "2", "2", "3", "1", "2"])

    def test_zip_outputs_hold_one_valid_document_per_label(self):
        labels = [label(name="../M3x8"), label(name="../M3x8")]
        for format_name, extension in (("3mf.zip", "3mf"), ("step.zip", "step")):
            with self.subTest(format=format_name), zipfile.ZipFile(self.export(labels, "flush", format_name)) as archive:
                self.assertEqual(archive.namelist(), [f"01_M3x8.{extension}", f"02_M3x8.{extension}"])
                self.assertIsNone(archive.testzip())
                document = Path(archive.extract(archive.namelist()[1], self.folder))
            if extension == "3mf":
                self.read_strict(document)
            else:
                self.assertEqual(len(import_step(document).solids()), 2)

    def test_failures_name_the_label(self):
        with self.assertRaisesRegex(ValueError, "^Label 2: "):
            self.export([label(), label(content="")])

    def test_mesh_conversion_welds_a_solid_into_a_closed_surface(self):
        mesh = cad_worker.shape_to_mesh(cad_worker.build_base(34.5))
        edges = Counter(edge for a, b, c in mesh.triangles for edge in ((a, b), (b, c), (c, a)))
        self.assertTrue(all(edges[(b, a)] == count == 1 for (a, b), count in edges.items()))

    def test_unprintable_name_characters_do_not_corrupt_the_file(self):
        tetrahedron = Mesh([(0, 0, 0), (1, 0, 0), (0, 1, 0), (0, 0, 1)], [(0, 2, 1), (0, 1, 3), (0, 3, 2), (1, 2, 3)])
        path = self.folder / "names.3mf"
        write_3mf(path, [LabelModel("bad\x00\x0bname", tetrahedron, tetrahedron)])
        self.read_strict(path)


if __name__ == "__main__":
    unittest.main()
