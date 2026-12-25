# Contributing

Thanks for helping improve InfinityGrid Sticker Designer.

## Before You Start
- Check open issues and existing PRs first.
- For substantial changes, open an issue to discuss scope before implementation.

## Setup
1. Create and activate a Python virtual environment.
2. Install dependencies:
   - `pip install -r requirements.txt`
3. Run locally:
   - `python server.py`
4. Open:
   - `http://localhost:3000` (the public site)
   - `http://localhost:3001` (the owner door: approve, change and delete shared items)

## Development Guidelines
- Keep PRs small and focused.
- Do not mix unrelated refactors with feature changes.
- Preserve existing behavior unless the change explicitly targets it.
- Keep frontend structure:
  - markup: `index.html`
  - styles: `assets/css/` (`base.css` holds the shared tokens and controls)
  - logic: `assets/js/` (one file per screen; see the README)
- Prefer readable, maintainable code over clever shortcuts.
- Work belongs in the browser. The server hands out files and keeps shared items, nothing more.
- Only the owner door may approve, change or delete. A new route for the owner goes on `owner_router`
  in `community.py`.

## Validation Checklist
Before opening a PR, run the checks from the README and try:
- Create, edit and delete a label with icons and text.
- Draw an icon, save it, and share it.
- Download a plate, and one label as `3MF`, `STEP` and `SVG`.
- Save a backup file and open it again.
- The changed screens on a phone and a desktop, light and dark.

## Pull Request Content
Include in your PR description:
- Summary of changes.
- Why the change was needed.
- Manual test steps.
- Screenshots or short clips for UI updates.
- Any known limitations/follow-ups.

## Style and Formatting
- Follow `.editorconfig`.
- Keep line endings normalized via `.gitattributes`.
- Avoid introducing non-ASCII text unless required.
