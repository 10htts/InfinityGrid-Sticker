"""Real CAD round trips for the two supported export styles and formats."""

import tempfile
import unittest
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

from build123d import Mesher, import_step

import server


SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="34.5mm" height="10.5mm" viewBox="0 0 34.5 10.5"><rect x="3" y="2" width="5" height="5"/></svg>'


class Result:
    def put(self, value):
        self.status, self.payload = value


class NativeExportTests(unittest.TestCase):
    def test_step_preserves_two_solids_and_style_height(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            for style, expected_height in (("flush", 0.8), ("raised", 1.0)):
                with self.subTest(style=style):
                    result = Result()
                    server.build_step_worker(SVG, 34.5, 10.5, style, result)
                    self.assertEqual(result.status, "ok", result.payload)
                    path = Path(temp_dir) / f"{style}.step"
                    path.write_bytes(result.payload)
                    assembly = import_step(path)
                    self.assertEqual(len(assembly.solids()), 2)
                    self.assertAlmostEqual(assembly.bounding_box().max.Z, expected_height, places=5)
                    self.assertTrue(all(solid.volume > 0 for solid in assembly.solids()))

    def test_3mf_passes_strict_reader_with_black_and_white_materials(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            for style in ("flush", "raised"):
                with self.subTest(style=style):
                    result = Result()
                    server.build_3mf_worker(SVG, 34.5, 10.5, style, result)
                    self.assertEqual(result.status, "ok", result.payload)
                    path = Path(temp_dir) / f"{style}.3mf"
                    path.write_bytes(result.payload)
                    mesher = Mesher()
                    reader = mesher.model.QueryReader("3mf")
                    reader.SetStrictModeActive(True)
                    reader.ReadFromFile(str(path))
                    self.assertEqual(reader.GetWarningCount(), 0)
                    self.assertEqual(mesher.model.GetBaseMaterialGroups().Count(), 1)
                    meshes = mesher.model.GetMeshObjects()
                    self.assertEqual(meshes.Count(), 2)
                    colors = []
                    while meshes.MoveNext():
                        mesh = meshes.GetCurrentMeshObject()
                        material_id, index, enabled = mesh.GetObjectLevelProperty()
                        self.assertTrue(enabled)
                        group = mesher.model.GetBaseMaterialGroupByID(material_id)
                        color = group.GetDisplayColor(index)
                        colors.append(tuple(mesher.wrapper.ColorToFloatRGBA(color)))
                    self.assertEqual(colors, [(0.0, 0.0, 0.0, 1.0), (1.0, 1.0, 1.0, 1.0)])
                    with zipfile.ZipFile(path) as archive:
                        root = ET.fromstring(archive.read("3D/3dmodel.model"))
                        resources = root.find(f"{{{server.THREEMF_CORE_NS}}}resources")
                        ids = [node.attrib["id"] for node in resources]
                        self.assertEqual(len(ids), len(set(ids)))
                        config = ET.fromstring(archive.read("Metadata/model_settings.config"))
                        extruders = [
                            node.attrib["value"]
                            for node in config.findall("./object/part/metadata[@key='extruder']")
                        ]
                        self.assertEqual(extruders, ["1", "2"])

    def test_minimal_3mf_material_id_does_not_collide_with_assembly(self):
        ns = server.THREEMF_CORE_NS
        xml = f'<model xmlns="{ns}"><resources><object id="1"/><object id="2"/></resources><build><item objectid="1"/><item objectid="2"/></build></model>'
        with tempfile.TemporaryDirectory() as temp_dir:
            path = Path(temp_dir) / "minimal.3mf"
            with zipfile.ZipFile(path, "w") as archive:
                archive.writestr("3D/3dmodel.model", xml)
            server._apply_3mf_materials(path, 1, 1)
            with zipfile.ZipFile(path) as archive:
                resources = ET.fromstring(archive.read("3D/3dmodel.model")).find(f"{{{ns}}}resources")
            ids = [node.attrib["id"] for node in resources]
            self.assertEqual(len(ids), len(set(ids)))
            self.assertIsNotNone(resources.find(f"{{{ns}}}basematerials"))


if __name__ == "__main__":
    unittest.main()
