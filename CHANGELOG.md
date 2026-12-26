# Changelog

All notable changes to this project will be documented in this file.

The format is based on Keep a Changelog and this project follows Semantic Versioning where practical.

## [Unreleased]
### Added
- Icon studio: draw icons, or import an SVG, PNG or JPG and edit its parts and outlines. The pen has
  a size, and every shape can have its own print color.
- The studio can show how a 0.2, 0.4, 0.6 or 0.8 mm nozzle prints the icon: its outer line, the parts
  that get lost, and the lines and gaps that are too narrow. The print check goes by the same nozzle.
- Publish icons and label sets to everyone, with groups and a report button. Only the site owner can
  approve, change or delete them, through a second port that is meant for the home network
  (`community.py`).
- Search words for an icon suggested by AI, with the site owner's own OpenRouter key and a daily
  limit (`words.py`).
- Search words for every icon, readable names for the built-in ones, and suggestions while typing.
- Screw labels drawn at real size, metric and inch.
- Labels with up to four compartments, two text columns, one icon above the text.
- A browser that forbids storage can still make and print labels; the page says that nothing is kept.
- Third-unit, half-unit and custom sizes; Pred and flat plates; a fit setting with a fit test.
- Copies per label, a plate preview, and PNG pictures for label printers.
- Device sync with a private code instead of an account.
- Icons for a coin cell, Dupont and JST-SM connectors, heat-set insert, rod end, rod, ball and
  transistor, and the idea for third and half sizes and text columns, from
  [nerif-tafu's fork](https://github.com/nerif-tafu/InfinityGrid-Sticker). Its backups can be imported.
- Cullenect label shape, contributed by @nerif-tafu in
  [10htts/InfinityGrid-Sticker#1](https://github.com/10htts/InfinityGrid-Sticker/pull/1).
- Print plate export: many labels laid out on a chosen print bed in one 3MF. The corner that Bambu Lab
  printers keep for themselves stays free.
- Add labels from a list, with `{a,b}` and `{1..5}` patterns and spreadsheet paste.
- Print colors per label, written to 3MF and STEP.
- Select, duplicate, and undo for deletes. Ctrl+Enter saves in the editor.
- `GET /healthz`; Docker health check.
- Light theme (follows the system setting).
- Public project docs baseline:
  - `README.md`
  - `CONTRIBUTING.md`
  - `SECURITY.md`
  - `CODE_OF_CONDUCT.md`
  - `SUPPORT.md`
  - `LICENSE`
- Community templates:
  - `.github/ISSUE_TEMPLATE/bug_report.md`
  - `.github/ISSUE_TEMPLATE/feature_request.md`
  - `.github/PULL_REQUEST_TEMPLATE.md`
- Repository standards files:
  - `.editorconfig`
  - `.gitattributes`

### Changed
- The list preview recognizes spreadsheet headings, flags matching designs and offers to
  increase their copy counts. A backup shortcut appears when a batch brings the collection
  to ten or more designs.
- The print dialog shows the finished size, selected colors and thin details at actual
  label scale. Icons can be enlarged just for the current print.
- A search with no matches can name a new icon. Saving it reveals the drawing and offers
  to put it on a label.
- Label shapes are traced as smooth outlines instead of hundreds of small
  rectangles. Curves print smoother and exports take seconds.
- 3MF and STEP files are built in the visitor's browser. The server no longer needs any CAD software,
  so its image and its memory use are a fraction of what they were.
- 3MF files are written by the project itself, with one part per color.
- SVG downloads contain outlines instead of text, so no font is needed.
- New interface: type on the label itself, collect labels in a tray, and set print options
  only when printing. Changes to saved labels are saved as you make them.
- Labels with only icons are centered, and a label added without an icon uses its full width.
- Fifteen common icons, such as the hex nut, washers and bearing, are redrawn with clean edges.
- The page no longer allows inline scripts (Content-Security-Policy).

### Fixed
- Owners can review and approve sets containing single-color personal icons.
- Cancelling print settings no longer alters future downloads. Generated screws follow
  valid size changes, and print previews match the chosen icon colors.
- A second quick tap no longer duplicates a shared set. Renaming an icon or changing its
  group clears unaccepted word suggestions.
- Saved-label status stays readable on narrow screens. The labels tray is a named region.
- 3MF export failed or produced duplicate resource IDs with current Build123d versions.
- After an update, a browser behind Cloudflare could mix old and new scripts for up to 4 hours. The
  page now asks for every script and style by version.

### Removed
- The `/api/export_*` endpoints, and Build123d on the server.
- Unused tree view, and deleting a label by long press or right click.
- Legacy scratch/temporary files from repository root.
