"""Opens the files that the browser code makes with a real CAD library.

The files come from ``node tests/make-exports.cjs``. Without Node, make them
elsewhere and put their folder in INFINITYGRID_SAMPLE_EXPORTS.
"""

import json
import math
import os
import shutil
import subprocess
import tempfile
import unittest
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CORE = "{http://schemas.microsoft.com/3dmanufacturing/core/2015/02}"
INK_HEIGHT = {"flush": 0.2, "raised": 0.24}
POCKET_DEPTH = {"flush": 0.22, "raised": 0.05}

folder: Path
samples: list


def setUpModule():
    global folder, samples
    try:
        import build123d  # noqa: F401
    except ImportError:
        raise unittest.SkipTest("build123d is not installed (requirements-dev.txt)") from None
    ready = os.environ.get("INFINITYGRID_SAMPLE_EXPORTS")
    if ready:
        folder = Path(ready)
    else:
        node = shutil.which("node")
        if not node:
            raise unittest.SkipTest("needs Node.js, or a folder of sample files in INFINITYGRID_SAMPLE_EXPORTS")
        temp = tempfile.TemporaryDirectory()
        unittest.addModuleCleanup(temp.cleanup)
        folder = Path(temp.name)
        subprocess.run([node, str(ROOT / "tests" / "make-exports.cjs"), str(folder)], check=True, timeout=300)
    samples = json.loads((folder / "samples.json").read_text(encoding="utf-8"))


def rounded(width, depth, radius):
    return width * depth - (4 - math.pi) * radius ** 2


def outer_size(label, fit):
    width, height = label["width"], label["height"]
    x, y, z = {
        "cullenect": (width + 1.5, 11, 1.2),
        "plain": (width + 1, height + 1, 0.8),
    }.get(label["shape"], (width + 3.3, 11.5, 0.8))
    return x + fit, y + fit, z


def plate_volume(label, fit):
    """The exact volume of the bare plate, worked out by hand."""
    x, y, z = outer_size(label, fit)
    if label["shape"] == "cullenect":
        cap = rounded(x, y, 0.5)
        if label["width"] == 34.5:  # gaps for the older latches
            foot = (x - 3 * 0.95) * y - 4 * (4 - math.pi) * 0.25
            neck = (x - 0.4 - 3 * 1.95) * (y - 0.4) - 4 * (4 - math.pi) * 0.25
        else:
            foot, neck = cap, rounded(x - 0.4, y - 0.4, 0.5)
        return 0.2 * foot + 0.6 * neck + 0.4 * cap

    def area(inset):
        """Horizontal cut where the edge is chamfered by ``inset``."""
        if label["shape"] == "plain":
            return rounded(x - 2 * inset, y - 2 * inset, 0.9 - inset)
        body, tab = x - 2 - 2 * inset, 5.7 + fit - 2 * inset
        return rounded(body, y - 2 * inset, 0.9 - inset) + rounded(body + 2, tab, 0.2 - inset) - body * tab

    chamfer = 0.2 / 6 * (area(0) + 4 * area(0.1) + area(0.2))  # exact: the area is quadratic in z
    chamfers = 1 if label["shape"] == "plain" else 2
    holes = 2 * math.pi * 0.75 ** 2 * z if label["shape"] == "pred" else 0
    return chamfers * chamfer + (z - 0.2 * chamfers) * area(0) - holes


def as_hex(color):
    return "#" + "".join(f"{round(value * 255):02X}" for value in tuple(color)[:3])


class SampleFileTests(unittest.TestCase):
    def files(self, ending):
        chosen = [sample for sample in samples if sample["file"].endswith(ending)]
        self.assertTrue(chosen)
        return [(folder / sample["file"], sample) for sample in chosen]

    def test_step_files_hold_valid_named_and_coloured_solids_of_the_right_size(self):
        from build123d import import_step

        for path, sample in self.files(".step"):
            with self.subTest(file=path.name):
                [label], style, fit = sample["labels"], sample["style"], sample["fit"]
                assembly = import_step(path)
                self.assertEqual(assembly.label, label["name"])
                base, *inks = assembly.children
                self.assertEqual([part.label for part in assembly.children],
                                 ["Base_1"] + [f"Content_{i + 1}" for i in range(len(inks))])
                for part in assembly.children:
                    self.assertTrue(part.is_valid, part.label)
                    self.assertEqual(len(part.solids()), 1, part.label)
                    self.assertGreater(part.volume, 0, part.label)
                self.assertEqual(as_hex(base.color), label["base"])
                self.assertLessEqual({as_hex(ink.color) for ink in inks}, set(label["inks"]))

                size = base.bounding_box().size
                for actual, expected in zip((size.X, size.Y, size.Z), outer_size(label, fit)):
                    self.assertAlmostEqual(actual, expected, places=4)
                self.assertAlmostEqual(base.bounding_box().min.Z, 0, places=5)
                top = size.Z + (0.2 if style == "raised" else 0)
                for ink in inks:
                    self.assertAlmostEqual(ink.bounding_box().max.Z, top, places=5)
                    self.assertAlmostEqual(ink.bounding_box().size.Z, INK_HEIGHT[style], places=5)

                ink_area = sum(ink.volume for ink in inks) / INK_HEIGHT[style]
                self.assertAlmostEqual(base.volume + ink_area * POCKET_DEPTH[style], plate_volume(label, fit), places=3)

    def test_3mf_files_are_strictly_valid_closed_and_as_large_as_the_step_files(self):
        from build123d import Mesher, import_step

        for path, sample in self.files(".3mf"):
            with self.subTest(file=path.name):
                mesher = Mesher()
                reader = mesher.model.QueryReader("3mf")
                reader.SetStrictModeActive(True)
                reader.ReadFromFile(str(path))
                self.assertEqual(reader.GetWarningCount(), 0)
                meshes, iterator = [], mesher.model.GetMeshObjects()
                while iterator.MoveNext():
                    meshes.append(iterator.GetCurrentMeshObject())
                colors = []
                for mesh in meshes:
                    self.assertTrue(mesh.IsManifoldAndOriented(), mesh.GetName())
                    material_id, index, enabled = mesh.GetObjectLevelProperty()
                    self.assertTrue(enabled)
                    group = mesher.model.GetBaseMaterialGroupByID(material_id)
                    colors.append(as_hex(mesher.wrapper.ColorToFloatRGBA(group.GetDisplayColor(index))))
                expected = [color for label in sample["labels"] for color in [label["base"], *label["inks"]]]
                self.assertEqual(colors, expected)

                step = path.with_suffix(".step")
                if step.exists():
                    solids = sum(part.volume for part in import_step(step).children)
                    # Straight pieces instead of arcs make the plate a little smaller.
                    self.assertAlmostEqual(sum(map(mesh_volume, meshes)), solids, delta=0.03)

    def test_a_plate_keeps_labels_apart_and_shares_filaments_by_colour(self):
        with zipfile.ZipFile(folder / "plate.3mf") as archive:
            self.assertIsNone(archive.testzip())
            root = ET.fromstring(archive.read("3D/3dmodel.model"))
            config = ET.fromstring(archive.read("Metadata/model_settings.config"))
            project = json.loads(archive.read("Metadata/project_settings.config"))
        places = [[float(value) for value in item.attrib["transform"].split()[9:]]
                  for item in root.findall(f"{CORE}build/{CORE}item")]
        # The origin of a label is its middle, and the first one starts 5 mm from the edge.
        for place, x in zip(places, (5 + 18.9, 45.8 + 18.9, 86.6 + 18.9, 127.4 + 39.9, 210.2 + 18), strict=True):
            for actual, expected in zip(place, (x, 5 + (11 if x == 210.2 + 18 else 11.5) / 2, 0)):
                self.assertAlmostEqual(actual, expected, places=4)
        names = [node.attrib["value"] for node in config.findall("./object/metadata[@key='name']")]
        self.assertEqual(names, ["M3x8 & <socket>"] * 3 + ["Wide", "Colours"])
        extruders = [[part.find("metadata[@key='extruder']").attrib["value"] for part in label.findall("part")]
                     for label in config.findall("./object")]
        self.assertEqual(project["filament_colour"], ["#000000", "#FFFFFF", "#FF8000", "#0060C0", "#D81F45"])
        self.assertEqual(extruders, [["1", "2"]] * 3 + [["1", "2", "3", "4"], ["2", "5", "3", "4"]])


def mesh_volume(mesh):
    points = [tuple(vertex.Coordinates) for vertex in mesh.GetVertices()]
    total = 0
    for triangle in mesh.GetTriangleIndices():
        (ax, ay, az), (bx, by, bz), (cx, cy, cz) = (points[i] for i in triangle.Indices)
        total += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)
    return total / 6


if __name__ == "__main__":
    unittest.main()
