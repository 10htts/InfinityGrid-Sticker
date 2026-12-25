# 3MF Coloring Notes

How `threemf.py` stores colors, and what to check when a slicer shows them wrong.

## File structure
- One `basematerials` group holds one entry per distinct color in the file.
  With a single color pair, entry 1 is the base and entry 2 the content.
- Each label has two mesh objects, `Base` and `Content`. Each points at its color
  with `pid`/`pindex` (core 3MF, read by most slicers).
- Each label also has an assembly object with those two parts, and one build item
  that places it on the plate. Labels can be moved separately in the slicer.
- `Metadata/model_settings.config` assigns an extruder to each part and
  `Metadata/project_settings.config` lists the filament colors. Bambu Studio and
  OrcaSlicer read these.

The default colors are a black base (`#000000`) with white content (`#FFFFFF`).
Labels that use the same color share a filament.

Meshes are streamed into the file one label at a time. Keep it that way: holding a
full plate in memory exceeds the 768 MB container limit.

## Known variability
Slicers differ in how they read object-level materials, assemblies, and vendor
settings. The automated tests check strict lib3mf read-back, watertight meshes,
and color assignments. They do not open a slicer.

## Debugging
1. Export a label with one icon and one text line.
2. Open the 3MF as a ZIP and inspect `3D/3dmodel.model`.
3. Check that both mesh objects exist and that `pid`/`pindex` match the material group.
4. Compare the import in at least two slicers.
