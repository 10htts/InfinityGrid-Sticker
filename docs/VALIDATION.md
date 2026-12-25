# Project validation

## 2026-12-24: export engine and interface rewrite

Environment: Linux, Python 3.13 locally and 3.12 in Docker, Node.js 24, Build123d 0.15.

| Check | Result |
| --- | --- |
| Before the rewrite | Native 3MF tests failed (`Duplicate Resource ID`); one of four sample labels hit the 75 s limit. |
| Single exports, same four labels | 3MF 1.1-1.7 s, STEP 1.4-2.3 s. |
| 50-label plate, container with 1 CPU and 768 MB | 47.5 s, 391 MB peak, no OOM. The browser sends at most 40 labels per request. |
| 12 detailed STEP labels, same container | 20.4 s, 17 MB (server limit 24 MB). |
| Cullenect shape | Size and volume match the published OpenSCAD model for 1, 2 and 3 units; meshes are watertight. Fit in a printed socket was not tested. |
| Automated tests | See the commands in the root README. |
| `scripts/qualify_docker.py` | Passed. |
| Browser (Chromium), 1280x800 and 390x844, light and dark | Add from a list, icon picker, delete/undo, and all four collection exports work. |

Not covered: opening files in a slicer, a physical print, Firefox and Safari.

The section below describes the version before this rewrite. Its notes on
raster-to-rectangles geometry and the vector fallback no longer apply.

## 2026-09-07

The local application was reviewed and improved across label correctness, storage,
exports, rendering, and desktop/mobile usability. This report records local
validation; deployment acceptance requires checking the running release separately.
The Clear All workflow now explicitly covers the entire persisted collection.

### Findings addressed

| Area | Confirmed issue | Result |
| --- | --- | --- |
| Label geometry | Two top icons plus two text lines silently omitted line 2. Reduced text sizes moved both lines upward. | Every configured text line has an edit zone and export output. Row centers stay fixed as text size changes. |
| Fonts and colors | Page font measurements differed from standalone SVG rendering; text ignored its configured color. Embedding the original outline font also unintentionally made previously solid exported lettering hollow. | SVGs and previews now use the solid Bungee font, embedded as TTF with its OFL license included. Cached previews regenerate. Geometry extraction uses black on white; 3MF content remains assigned to white material. |
| Rendering | Icon source SVGs were fetched with caching disabled on every preview update; whole collections rendered at once. | Concurrent and later reads share a request per icon/version. Failed requests can retry. Collections offer search and 24/50-item pages with two active preview jobs. Stale jobs cannot overwrite replacement tags. |
| API responsiveness | Both async export routes performed native CAD work on the event loop. | Each export uses an isolated subprocess. Native work has a 75-second deadline and queue/work a shared 85-second deadline. Disconnect/cancellation terminates the child. At most eight exports can be running/waiting, with one active child. |
| 3MF validity | Generated material resources used the wrong namespace, could collide with object IDs, and contained invalid/missing attributes. | Both styles pass strict lib3mf read-back with zero warnings and black/white materials. |
| Input validation | Malformed JSON could partially import or break dashboard rendering. Arbitrary IDs and attribute quotes were unsafe. | Entire backups are normalized and validated before state or storage changes; IDs, local SVG references, and HTML attributes are checked/escaped. |
| Persistence | Storage failures were logged but reported as successful edits. Saved previews inflated storage. Double Save could duplicate a new tag. | Failed saves/imports/deletes keep the existing collection. Derived previews stay in memory. Duplicate saves are guarded. Unreadable storage remains exportable for recovery. |
| Mobile usability | Mobile cards hid tag names and explicit edit/delete actions. Some controls were 27px high. | Names/actions are visible, controls have larger targets, forms wrap, and the editor footer scrolls without obscuring controls. |
| Keyboard/accessibility | Preview slots were mouse-only; dialogs lacked focus management and several inputs lacked names. | Slots are buttons; dialogs trap/restore focus, block background interaction, and support Escape. Inputs are named, selection is announced, focus is visible, and reduced motion is respected. |
| Feedback | Empty-state guidance named a nonexistent button; errors and persistence status were unclear. | Actionable first-tag button, dismissible notices, save feedback, and unsaved-change confirmation. |
| Asset freshness | Unversioned app resources could remain stale after reload; the catalog version missed some edits/renames. | App resources revalidate and the catalog fingerprints every icon's name, size, and modification time. |
| Upload admission | Chunked request bodies could reach the multipart parser before the size check. | ASGI middleware enforces a 2 MiB plus 64 KiB request bound before parsing and limits export admission to a burst of eight with 12/minute refill per direct peer. |
| Export feedback | Busy responses and collection changes could interrupt or alter a batch. | Bounded retries honor Retry-After for 429/503; the 90-second request deadline includes response consumption. Batch inputs are copied and item failures are reported. |
| Release gate | Docker publication was independent of tests. | Publishing now depends on a reusable GitHub Actions validation job. A dedicated Docker qualification script checks formats/styles, request limits, and resource usage. |

### Validation evidence

Lettering correction follow-up: 31 frontend tests and all three native geometry
tests passed. Browser previews now show solid glyphs. The bundled font's H/I/L/M
glyphs each have one contour, while B/O retain their normal counters. A fresh
browser download of the two-line socket-head label passed strict lib3mf import
with zero warnings: all 12 content meshes were white and assigned to extruder 2.
The actual slicer UI warning described during qualification remains a separate
open issue; this check does not claim slicer UI acceptance.

Local runtime: Windows, Python 3.13.14, Node.js 22.18.0, FastAPI 0.115.0,
Build123d 0.10.0, Uvicorn 0.32.1. The repository supports Python 3.12+; the new
CI workflow targets Python 3.12 on Ubuntu and has not run remotely yet.

- 34 frontend tests: complete size/layout/text-scale matrix; colors and embedded
  font bytes; malformed/hostile/duplicate imports; storage quota failures; corrupt
  backup recovery; duplicate Save; icon caching, retry, and invalidation; unsaved
  edits and nested-modal Escape behavior; Clear All; collection pagination;
  preview replacement races; retry/backoff and body-download deadlines.
- 37 Python tests: invalid uploads/dimensions/styles; API responsiveness during
  CAD work; serialized work, overload and cancellation; static-file scope and
  caching; catalog invalidation; native STEP geometry and strict 3MF read-back;
  request-body/rate limits; real child timeout/crash/disconnect cleanup; and
  rejection of invalid deadline configuration.
- JavaScript syntax check, Python compilation, and diff whitespace check.
- Docker qualification on Linux/Python 3.12 passed both styles/formats with a
  149-solid vector fixture, native read-back, chunked-body checks, and a separate
  burst-eight/429 admission probe. Peak cgroup memory was 385.1 MiB under the
  768 MiB limit, with zero OOM events. The 64 MiB tmpfs was empty after export
  cleanup; peak temporary-file occupancy was not measured. A real TCP disconnect
  also terminated the CAD subprocess and left the API responsive.
- Browser inspection at desktop 1280x720 and phone 390x844, including creation,
  keyboard activation of a slot, two-line top layout, icon search/selection,
  save and reload, visible mobile edit/delete actions, invalid JSON rejection,
  valid JSON import/export, and batch SVG completion for two labels.
- A real browser-generated icon/two-line design reached both STEP and 3MF
  endpoints successfully (HTTP 200). No unexpected application console errors
  were observed in the successful editor/export checks.

Browser automation stalled on native confirmation and download-event waiting.
Discard behavior is covered by state tests. CAD HTTP responses and native round
trips were verified, but the browser's final saved download files were not read
  back in the initial pass; the lettering follow-up above did read back its
  downloaded 3MF. File-picker upload, clipboard/share, and batch CAD ZIPs were not exercised
end to end in this pass.

### Remaining qualification

1. **Slicer project settings.** Bambu Studio reported an invalid project-settings
   warning and offered geometry-only import. Strict 3MF validity and white-part
   assignments passed, but this does not establish acceptance of the partial
   vendor project settings. Slicer UI testing was stopped by the user. Preserve
   this distinction when assessing a printable release.
2. **Large designs and production traffic.** CAD still uses the existing
   raster-to-rectangles compatibility path and vector fallback. The native SVG
   importer does not reliably convert text elements; the normal browser path
   rasterizes glyphs first. Qualify additional complex designs and workloads
   against configured memory/time limits. Rate budgets are process-local and
   shared by clients behind a direct reverse-proxy peer.
3. **Additional UI flows.** File-picker upload, clipboard/share, and batch CAD
   ZIP downloads still need complete browser coverage. State tests cover Clear
   All, cancellation, quota failures, corrupt backup recovery, and pending-save
   invalidation; no user collection was deleted for qualification.

Run the commands in the root README to reproduce the automated checks.
