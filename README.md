# InfinityGrid Sticker Designer

InfinityGrid Sticker Designer is a self-hosted web app for creating Gridfinity-style label stickers with icon + text layouts and exporting them for printing/CAD workflows.

## Features
- Label editor with icons, one or two text lines, and a preview shown as it prints.
- Two label shapes: the InfinityGrid plate with side tabs, and
  [Cullenect](https://github.com/CullenJWebb/Cullenect-Labels) labels (1.2 mm thick, with the
  V1 latches on one-unit labels).
- **Add from a list**: one label per line, with patterns such as `M{3,4,5}x{8..12} | Socket head`,
  or two columns pasted from a spreadsheet.
- Export formats:
  - **Print plate**: many labels laid out on your print bed in one `3MF`
  - `3MF` (two parts per label, with print colors already assigned)
  - `STEP` (multi-body CAD)
  - `SVG` (outlines only, no font needed)
- Print colors per label, flush or raised surface.
- Select, search, duplicate, and undo deletes.
- JSON backup and import.
- Local icon library from `Icons_SVG/`.
- Labels are saved in the browser. Light and dark themes follow the system.

## Project Status
- Actively maintained.
- Suitable for personal/self-hosted use.
- Contributions are welcome.

## Stack
- Frontend: `index.html`, `assets/js/`, `assets/css/app.css` (no build step)
- Backend: FastAPI + Build123d (`server.py`)
- Packaging: Docker (`Dockerfile`, `docker-compose.yml`)

## Requirements
- Python `3.12+`
- `pip`
- Optional: Docker / Docker Compose

## Local Development
1. Create and activate a virtual environment.
2. Install dependencies:
   - `pip install -r requirements.txt`
3. Run:
   - `python server.py`
4. Open:
   - `http://localhost:3000`

## Validation

Install development dependencies with `python -m pip install -r requirements-dev.txt`.
Run the regression checks (Node.js 22+ and the Python dependencies are required):

```sh
for file in assets/js/*.js; do node --check "$file"; done
node --test tests/frontend-*.test.cjs
python -m unittest discover -s tests -v
```

The Python suite includes native STEP and 3MF round trips. The frontend suite covers
label layouts, import/storage failures, caching, fonts, and editor state. Browser checks
remain necessary for layout, keyboard navigation, and download behavior. GitHub Actions
runs these automated checks on pushes and pull requests.

See [the validation report](docs/VALIDATION.md) for findings, local evidence, and remaining work.
Labels are saved on the current device; use **Back up** for a portable JSON file.
**Clear all** asks for confirmation and removes the entire saved collection,
including hidden pages and search results. Back up first if you may need it.

## Docker
Build and run locally:
1. `docker build -t infinitygrid-sticker:local .`
2. `docker run --rm -p 3000:3000 infinitygrid-sticker:local`
3. Open `http://localhost:3000`

Cloudflared sidecar deployment is available via `docker-compose.yml` and `.env.example`.
Note: `docker-compose.yml` currently references `ghcr.io/10htts/infinitygrid-sticker:latest` by default.
Forks should update the image reference to their own registry/image.
Runtime note: export workers use temporary files. In hardened deployments (`read_only: true`), keep a writable `/tmp` mount (tmpfs is recommended).

The Compose defaults reserve 768 MB of memory and a 64 MB `/tmp` mount. CAD runs
in a separate process for each request, with one active worker and up to eight
active/waiting requests. Default limits are 75 seconds for native work and 85
seconds for the queue plus native work. A client disconnect terminates its work.
Uploads are bounded before multipart parsing, including chunked requests.

The browser splits large collections into requests of up to 40 labels (12 for
STEP), so big exports stay inside those limits. A collection larger than 40 labels
produces more than one print plate.

Export admission defaults to 12 requests/minute per direct peer with a burst of
eight. Forwarded IP headers are not trusted: clients behind the same reverse
proxy share that peer's budget. The browser retries short 429/503 responses.
See `.env.example` for overrides; set `INFINITYGRID_EXPORT_RATE_PER_MINUTE=0` to
disable application rate limiting when an external proxy provides it.

Run the isolated local container checks with:

```sh
python scripts/qualify_docker.py
```

This builds a dedicated image, tests both native formats/styles and chunked
uploads, checks resource usage and rate limits, and removes only containers
carrying its validation ownership label. Publishing to GHCR requires the GitHub
Actions validation job to pass first.

## API
- `GET /healthz`: liveness check, used by the Docker health check.
- `GET /api/icons`
- `POST /api/export_step`, `POST /api/export_3mf`: one label as form data
  (`svg_file`, `width`, `height`, `style`, optional `base_color` and `content_color` as `#rrggbb`,
  optional `label_shape`: `classic` or `cullenect`).
- `POST /api/export_batch`: up to 100 labels as JSON. `output` is `plate` (one 3MF),
  `3mf`, or `step` (both ZIP archives). The request-size and time limits still apply.

  ```json
  {
    "output": "plate",
    "style": "flush",
    "labels": [
      {"name": "M3x8", "svg": "<svg ...>", "width": 34.5, "height": 10.5,
       "x": 5, "y": 5, "base_color": "#000000", "content_color": "#FFFFFF",
       "label_shape": "classic"}
    ]
  }
  ```

SVG input must contain filled paths. Text elements are not converted.

## Repository Layout
- `server.py`: API, validation, and export queue.
- `cad_worker.py`: isolated native geometry generation.
- `threemf.py`: 3MF writer (materials, plate layout, slicer settings).
- `request_limits.py`: request-body and export admission limits.
- `index.html`: UI shell.
- `assets/js/app.js`: editor, label rendering, storage, and single exports.
- `assets/js/contours.js`: traces rendered labels into smooth outlines.
- `assets/js/collection.js`: add from a list, plate layout, and collection exports.
- `assets/css/app.css`: styling.
- `Icons_SVG/`: icon source assets.
- `bases/`: base STL assets used by export routines.
- `docs/`: project notes and technical handoff docs.

## Documentation
- Contributing: `CONTRIBUTING.md`
- Security policy: `SECURITY.md`
- Code of conduct: `CODE_OF_CONDUCT.md`
- Changelog: `CHANGELOG.md`
- Support: `SUPPORT.md`
- Third-party notices: `THIRD_PARTY_NOTICES.md`

## License
This project is licensed under the MIT License. See `LICENSE`.
