"""API regressions; run with `python -m unittest discover -s tests -v`.

Requires the application dependencies plus httpx for the in-process API client.
CAD is replaced in API tests so concurrency and rejected inputs are deterministic.
"""

import asyncio
import io
import os
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

import anyio
import httpx

import server
from request_limits import ExportRateLimiter, RequestLimitsMiddleware


SVG = b'<svg xmlns="http://www.w3.org/2000/svg" width="34.5mm" height="10.5mm" viewBox="0 0 34.5 10.5"><rect x="2" y="2" width="5" height="5"/></svg>'


class ExportApiTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        stack = server.app.middleware_stack or server.app.build_middleware_stack()
        server.app.middleware_stack = stack
        while stack is not None:
            if isinstance(stack, RequestLimitsMiddleware):
                stack.limiter = ExportRateLimiter(rate_per_minute=None)
                break
            stack = getattr(stack, "app", None)
        self.lifecycle = server.lifespan(server.app)
        await self.lifecycle.__aenter__()
        self.client = httpx.AsyncClient(
            transport=httpx.ASGITransport(app=server.app), base_url="http://testserver"
        )

    async def asyncTearDown(self):
        await self.client.aclose()
        await self.lifecycle.__aexit__(None, None, None)

    async def export(self, extension="step", svg=SVG, **fields):
        return await self.client.post(
            f"/api/export_{extension}",
            data={"width": "34.5", "height": "10.5", "style": "flush", **fields},
            files={"svg_file": ("label.svg", svg, "image/svg+xml")},
        )

    async def test_rejects_bad_dimensions_and_styles_before_cad(self):
        with patch.object(server, "_cad_process_runner") as worker:
            for fields in (
                {"width": "0"}, {"width": "-1"}, {"height": "301"},
                {"width": "nan"}, {"height": "inf"}, {"style": "invalid"},
                {"base_color": "red"}, {"content_color": "#12345"},
            ):
                with self.subTest(fields=fields):
                    response = await self.export(**fields)
                    self.assertEqual(response.status_code, 422, response.text)
            worker.assert_not_called()

    async def test_rejects_invalid_svg_before_cad(self):
        with patch.object(server, "_cad_process_runner") as worker:
            for svg in (
                b"", b"\xff", b"not xml", b"<html/>",
                b'<!DOCTYPE svg [<!ENTITY x "hello">]><svg/>',
                b'<svg><image href="https://example.org/image.png"/></svg>',
                b'<svg><use href="file:///private.svg#shape"/></svg>',
            ):
                with self.subTest(svg=svg):
                    response = await self.export(svg=svg)
                    self.assertEqual(response.status_code, 422, response.text)
            worker.assert_not_called()

    async def test_rejects_large_upload(self):
        with patch.object(server, "_cad_process_runner") as worker:
            response = await self.export(svg=b" " * (server.MAX_SVG_BYTES + 1))
            self.assertEqual(response.status_code, 413, response.text)
            response = await self.export(svg=b" " * (server.MAX_SVG_BYTES + 65537))
            self.assertEqual(response.status_code, 413, response.text)
            worker.assert_not_called()

    async def test_both_export_formats_return_downloads(self):
        async def runner(extension, labels, style):
            self.assertEqual(style, "raised")
            self.assertEqual({key: labels[0][key] for key in ("width", "height", "base_color", "content_color")}, {
                "width": 34.5, "height": 10.5, "base_color": "#112233", "content_color": "#FFFFFF"})
            return b"cad-file"

        for extension, media_type in (("step", "application/octet-stream"), ("3mf", "model/3mf")):
            with self.subTest(extension=extension), patch.object(server, "_cad_process_runner", runner):
                response = await self.export(extension=extension, style="raised", base_color="#112233")
                self.assertEqual(response.status_code, 200, response.text)
                self.assertEqual(response.content, b"cad-file")
                self.assertEqual(response.headers["content-type"], media_type)
                self.assertIn(f"multicolor_label.{extension}", response.headers["content-disposition"])

    async def test_batch_validates_every_label_before_cad(self):
        good = {"name": "ok", "svg": SVG.decode(), "width": 34.5, "height": 10.5}
        with patch.object(server, "_cad_process_runner") as worker:
            for payload in (
                {"labels": []},
                {"labels": [good] * (server.MAX_BATCH_LABELS + 1)},
                {"labels": [good], "output": "exe"},
                {"labels": [good, {**good, "width": 0}]},
                {"labels": [good, {**good, "x": -1}]},
                {"labels": [good, {**good, "base_color": "red"}]},
                {"labels": [good, {**good, "svg": '<svg><image href="file:///x"/></svg>'}]},
                {"labels": [good, {**good, "svg": "not xml"}]},
            ):
                response = await self.client.post("/api/export_batch", json=payload)
                self.assertEqual(response.status_code, 422, response.text)
            worker.assert_not_called()

    async def test_batch_outputs_choose_format_and_download_name(self):
        seen = []

        async def runner(extension, labels, style):
            seen.append((extension, len(labels), labels[1]["x"], labels[1]["label_shape"], style))
            return b"cad-file"

        labels = [{"svg": SVG.decode(), "width": 34.5, "height": 10.5, "x": x, "label_shape": "cullenect"}
                  for x in (5, 50)]
        with patch.object(server, "_cad_process_runner", runner):
            for output, extension, filename in (
                ("plate", "3mf", "infinitygrid_plate.3mf"),
                ("3mf", "3mf.zip", "infinitygrid_3mf_labels.zip"),
                ("step", "step.zip", "infinitygrid_step_labels.zip"),
            ):
                response = await self.client.post(
                    "/api/export_batch", json={"labels": labels, "output": output, "style": "raised"})
                self.assertEqual(response.status_code, 200, response.text)
                self.assertIn(filename, response.headers["content-disposition"])
                self.assertEqual(seen[-1], (extension, 2, 50, "cullenect", "raised"))

    async def test_single_exports_pass_a_known_label_shape(self):
        shapes = []

        async def runner(extension, labels, style):
            shapes.append(labels[0]["label_shape"])
            return b"cad-file"

        with patch.object(server, "_cad_process_runner", runner):
            for extension in ("3mf", "step"):
                for shape, status in ((None, 200), ("cullenect", 200), ("round", 422)):
                    data = {"width": "34.5", "height": "10.5", **({"label_shape": shape} if shape else {})}
                    response = await self.client.post(
                        f"/api/export_{extension}", data=data, files={"svg_file": ("label.svg", SVG, "image/svg+xml")})
                    self.assertEqual(response.status_code, status, response.text)
        self.assertEqual(shapes, ["classic", "cullenect"] * 2)

    async def test_failed_batch_names_the_label_without_leaking_details(self):
        async def runner(extension, labels, style):
            raise server.CADWorkerFailed("Label 2: cannot read /private/secret.svg")

        with patch.object(server, "_cad_process_runner", runner):
            response = await self.export()
        self.assertEqual(response.status_code, 422)
        self.assertIn("Label 2 could not be built", response.text)
        self.assertNotIn("private", response.text)

    async def test_failed_cad_releases_queue_slot_and_hides_internal_paths(self):
        async def runner(extension, labels, style):
            raise server.CADWorkerFailed("Failed reading C:/private/secret.svg")

        with patch.object(server, "_cad_process_runner", runner):
            response = await self.export()
        self.assertEqual(response.status_code, 422, response.text)
        self.assertNotIn("private", response.text)
        self.assertEqual(server.app.state.export_slots.value, server.MAX_PENDING_EXPORTS)
        self.assertEqual(server.app.state.export_limiter.borrowed_tokens, 0)

    async def test_cad_timeout_returns_gateway_timeout_after_watcher(self):
        async def runner(extension, labels, style):
            raise server.CADWorkerTimeout("test timeout")

        with patch.object(server, "_cad_process_runner", runner):
            response = await self.export()
        self.assertEqual(response.status_code, 504, response.text)
        self.assertNotIn("test timeout", response.text)
        self.assertEqual(server.app.state.export_limiter.borrowed_tokens, 0)

    async def test_request_deadline_returns_gateway_timeout_without_exception_group(self):
        async def runner(extension, labels, style):
            await anyio.sleep(1)
            return b"late"

        with patch.object(server, "CAD_REQUEST_TIMEOUT_SECONDS", 0.01), patch.object(
            server, "_cad_process_runner", runner
        ):
            response = await self.export()
        self.assertEqual(response.status_code, 504, response.text)
        self.assertEqual(server.app.state.export_limiter.borrowed_tokens, 0)

    async def test_export_leaves_icon_api_responsive_and_serializes_cad(self):
        entered = threading.Event()
        release = threading.Event()
        active = 0
        max_active = 0

        async def runner(extension, labels, style):
            nonlocal active, max_active
            active += 1
            max_active = max(max_active, active)
            entered.set()
            try:
                await anyio.to_thread.run_sync(release.wait, 3)
                return b"cad-file"
            finally:
                active -= 1

        with patch.object(server, "_cad_process_runner", runner):
            first = asyncio.create_task(self.export())
            second = None
            try:
                self.assertTrue(await anyio.to_thread.run_sync(entered.wait, 1))
                second = asyncio.create_task(self.export())
                response = await asyncio.wait_for(self.client.get("/api/icons"), timeout=0.5)
                self.assertEqual(response.status_code, 200)
                self.assertFalse(first.done())
            finally:
                release.set()
                responses = await asyncio.gather(*[task for task in (first, second) if task is not None])
            self.assertTrue(all(response.status_code == 200 for response in responses))
            self.assertEqual(max_active, 1)

    async def test_queue_is_bounded(self):
        server.app.state.export_slots = anyio.Semaphore(1)
        entered = threading.Event()
        release = threading.Event()

        async def runner(extension, labels, style):
            entered.set()
            await anyio.sleep(3)
            return b"cad-file"

        with patch.object(server, "_cad_process_runner", runner):
            pending = asyncio.create_task(self.export())
            try:
                self.assertTrue(await anyio.to_thread.run_sync(entered.wait, 1))
                response = await self.export()
                self.assertEqual(response.status_code, 503, response.text)
                self.assertEqual(response.headers["retry-after"], "5")
            finally:
                release.set()
                await pending
        self.assertEqual(server.app.state.export_slots.value, 1)

    async def test_cancelled_request_releases_cad_and_queue_slots(self):
        entered = threading.Event()
        release = threading.Event()

        async def runner(extension, labels, style):
            entered.set()
            await anyio.sleep(3)
            return b"cad-file"

        scope = anyio.CancelScope()

        async def export_with_cancellation_scope():
            with scope:
                request = server.Request({"type": "http", "app": server.app})
                upload = server.UploadFile(file=io.BytesIO(SVG), filename="label.svg")
                await server._single_export(
                    request, upload, 34.5, 10.5, "flush", "#000000", "#FFFFFF", "classic", "step", "application/octet-stream"
                )

        with patch.object(server, "_cad_process_runner", runner):
            pending = asyncio.create_task(export_with_cancellation_scope())
            try:
                self.assertTrue(await anyio.to_thread.run_sync(entered.wait, 1))
                scope.cancel()
                await asyncio.sleep(0.05)
                self.assertEqual(server.app.state.export_limiter.borrowed_tokens, 0)
                self.assertTrue(pending.done())
            finally:
                release.set()
                await pending
        self.assertEqual(server.app.state.export_limiter.borrowed_tokens, 0)
        self.assertEqual(server.app.state.export_slots.value, server.MAX_PENDING_EXPORTS)

    async def test_unversioned_app_resources_revalidate(self):
        for path in ("/", "/assets/js/app.js", "/assets/css/app.css", "/api/icons"):
            with self.subTest(path=path):
                response = await self.client.get(path)
                self.assertEqual(response.status_code, 200)
                self.assertEqual(response.headers["cache-control"], "no-cache")

    async def test_versioned_icons_are_cacheable_and_unversioned_revalidate(self):
        icon = server.get_icon_files()[0]
        for suffix, policy in (("?v=example", "public, max-age=86400, immutable"), ("", "no-cache")):
            response = await self.client.get(f"/icons/{icon}{suffix}")
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.headers["cache-control"], policy)
            response = await self.client.get(
                f"/icons/{icon}{suffix}", headers={"If-None-Match": response.headers["etag"]}
            )
            self.assertEqual(response.status_code, 304)
            self.assertEqual(response.headers["cache-control"], policy)

    async def test_private_project_files_are_not_served(self):
        for path in ("/server.py", "/.env", "/.git/config", "/requirements.txt",
                     "/icons/README.md", "/icons/.claude/settings.local.json"):
            with self.subTest(path=path):
                self.assertEqual((await self.client.get(path)).status_code, 404)


class IconCatalogTests(unittest.TestCase):
    def test_catalog_changes_on_rename_or_edit_of_an_older_file(self):
        with tempfile.TemporaryDirectory() as temp_dir, patch.object(server, "ICONS_FOLDER", Path(temp_dir)):
            folder = Path(temp_dir)
            older = folder / "a.svg"
            newer = folder / "z.svg"
            older.write_bytes(SVG)
            newer.write_bytes(SVG)
            (folder / "ignored.svg").mkdir()
            os.utime(older, ns=(100, 100))
            os.utime(newer, ns=(1000, 1000))
            files, original_version = server.get_icon_catalog()
            self.assertEqual(files, ["a.svg", "z.svg"])
            older.rename(folder / "renamed.svg")
            renamed_version = server.get_icons_version()
            self.assertNotEqual(original_version, renamed_version)
            os.utime(folder / "renamed.svg", ns=(200, 200))
            self.assertNotEqual(renamed_version, server.get_icons_version())


if __name__ == "__main__":
    unittest.main()
