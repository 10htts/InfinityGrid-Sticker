# Changelog

All notable changes to this project will be documented in this file.

The format is based on Keep a Changelog and this project follows Semantic Versioning where practical.

## [Unreleased]
### Added
- Cullenect label shape, contributed by @nerif-tafu in
  [10htts/InfinityGrid-Sticker#1](https://github.com/10htts/InfinityGrid-Sticker/pull/1).
- Print plate export: many labels laid out on a chosen print bed in one 3MF.
- Add labels from a list, with `{a,b}` and `{1..5}` patterns and spreadsheet paste.
- Print colors per label, written to 3MF and STEP.
- Select, duplicate, and undo for deletes. Ctrl+Enter saves in the editor.
- `POST /api/export_batch` and `GET /healthz`; Docker health check.
- Light theme (follows the system setting).
- Public project docs baseline:
  - `README.md`
  - `CONTRIBUTING.md`
  - `SECURITY.md`
  - `CODE_OF_CONDUCT.md`
  - `SUPPORT.md`
  - `LICENSE`
  - `docs/README.md`
- Community templates:
  - `.github/ISSUE_TEMPLATE/bug_report.md`
  - `.github/ISSUE_TEMPLATE/feature_request.md`
  - `.github/PULL_REQUEST_TEMPLATE.md`
- Repository standards files:
  - `.editorconfig`
  - `.gitattributes`

### Changed
- Label shapes are traced as smooth outlines instead of hundreds of small
  rectangles. Curves print smoother and exports take seconds.
- 3MF files are written by the project itself (`threemf.py`), with one base and
  one content part per label.
- SVG downloads contain outlines instead of text, so no font is needed.
- Build123d is pinned to 0.15.
- Redesigned dashboard and editor for desktop and phone.
- Dashboard UX improvements (sticky top action dock + fixed bottom batch export dock).
- Batch export controls and status presentation.
- Tag editor UX improvements (compact selectors, inline zone editor).

### Fixed
- 3MF export failed or produced duplicate resource IDs with current Build123d versions.
- Detailed labels could exceed the export time limit.

### Removed
- Unused tree view, and deleting a label by long press or right click.
- Legacy scratch/temporary files from repository root.
