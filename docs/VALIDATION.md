# What was checked

The automated checks are in the [README](../README.md#for-developers). This page lists what was
checked beyond them, and what was not.

## 2026-12-25: public site, owner door, word suggestions

Environment: Linux, Docker 29, Python 3.13 locally and 3.12 in the image.

| Check | Result |
| --- | --- |
| `scripts/qualify_docker.py`: app and gate with the limits of `docker-compose.yml` | 32 of 32 passed. |
| Way out of the app container | None: not to four internet addresses, not to the host by any of its addresses. The same test from a normal network does find the host. |
| Owner door through the gate | Opens on the host; refuses proxy headers, foreign names and requests without the owner's header. |
| Public port | Review, approve, change and delete answer 404, also with forged `Host` and `X-Forwarded-Port` headers. |
| openrouter.ai through the gate | The app checked the real certificate. No request was sent. |
| Owner door with a wrong address (`0.0.0.0`, `::`, other IPv6, a public one) | The gate keeps it closed and says why; word suggestions still pass. Publishing port 3001 of the image alone opens nothing. |
| 800 requests from 60 connections at once: uploads and downloads of 1.9 MB | Answered, or refused with 429, 503 or a closed connection. App at most 109 MiB of 256, gate 25 MiB of 64. |
| 40 readers of one collection of 2 MB, 40 of a set of 1 MB, 380 connections that read nothing | The app keeps running, at most 131 MiB. |
| 160 connections that stop in the middle of an upload or download | Another visitor and the owner can still publish. |
| Filling the room for sync from many networks | New collections are refused; the others stay. |
| Library with 5,000 shared icons | The list takes 75 ms to make and 140 KB to send. |
| Database of the version before | Items and synced devices are kept (`tests/test_community.py`). |

Word suggestions were tested against a stand-in for OpenRouter with its own certificate, also through
the gate.

A separate attempt to break in found weaknesses in an earlier state of this version. They are fixed.
The rows about wrong addresses, big and stopped requests and room for sync repeat those attacks, and
tests in `tests/` cover the rest.

Not covered: a real OpenRouter key and model, `docker compose` itself, a real Cloudflare tunnel,
another device on the home network, a router that forwards port 3001, IPv6 networks, and ARM.

## 2026-12-25: interface, studio, sharing and sync

Environment: Chromium.

| Check | Result |
| --- | --- |
| Two devices in one browser | Edits to the same label and icon at the same time kept both versions; deletions, undo and search words followed. |
| Label face against its print outline | Differences are hairlines over 8 layouts, all sizes, compartments and several scripts. |
| Hostile pictures in the studio | Scripts, external references, entity bombs, huge images and nested `<use>` neither ran, loaded anything, nor froze the page. |
| Screens | 1280, 768 and 390 px wide, light and dark. |

| Print files | 495 3MF files are closed bodies, and 290 STEP files match them in size and volume. An OrcaSlicer build sliced plates with five colors and with 100 labels, without its window. |
| Lines of the nozzle in the studio | The shown line is as wide as the nozzle within 0.02 mm, for all four sizes. Outer corners are as round as the nozzle leaves them, or a tenth less. Not compared with a slicer. About 10 ms for a simple icon, 25 for 60 stars. Saved icons are the same with and without them. |
| Drawing with 5,900 crossing lines on the largest label | Refused after 0.3 seconds; it used to freeze the page for 28. |
| Review page with a set of 100 labels full of text | The card stays about one screen tall, with its buttons in reach. |

Not covered: the window of a slicer, Bambu Studio, a physical print or fit test, a real phone,
Safari and Firefox, and real input methods.

Known limits: Japanese and Arabic text sits about 3% of the label height off on the workbench
(the print is right). Screw head sizes not covered by a standard table are estimates.
