"""Cheap process lifecycle tests for the isolated CAD runner."""

import asyncio
import io
import json
import os
import subprocess
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

import server


_FAKE_WORKER = r'''
import json, os, sys, time
from pathlib import Path
request = json.loads(Path(sys.argv[1]).read_text())
mode = os.environ.get("INFINITYGRID_FAKE_CAD", "ok")
if mode == "crash":
    os._exit(23)
if mode == "hang":
    time.sleep(60)
Path(request["output_path"]).write_bytes(b"fake-cad")
Path(request["status_path"]).write_text(json.dumps({"status": "ok"}))
'''


class IsolatedCadProcessTests(unittest.IsolatedAsyncioTestCase):
    def _fake_start(self, mode, processes):
        def start(request_path):
            env = os.environ.copy()
            env["INFINITYGRID_FAKE_CAD"] = mode
            process = subprocess.Popen(
                [sys.executable, "-c", _FAKE_WORKER, str(request_path)],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                env=env,
                close_fds=(os.name != "nt"),
            )
            processes.append(process)
            return process

        return start

    async def test_timeout_kills_real_child_and_next_export_recovers(self):
        processes = []
        with patch.object(server, "CAD_WORK_TIMEOUT_SECONDS", 0.15), patch.object(
            server, "_start_cad_process", self._fake_start("hang", processes)
        ):
            with self.assertRaises(server.CADWorkerTimeout):
                await server._run_isolated_export("step", "<svg/>", 1, 1, "flush")
        self.assertTrue(processes)
        self.assertIsNotNone(processes[0].poll())

        next_processes = []
        with patch.object(server, "_start_cad_process", self._fake_start("ok", next_processes)):
            self.assertEqual(
                await server._run_isolated_export("step", "<svg/>", 1, 1, "flush"),
                b"fake-cad",
            )
        self.assertIsNotNone(next_processes[0].poll())

    async def test_crashed_child_is_reported_and_next_export_still_runs(self):
        crashed = []
        with patch.object(server, "_start_cad_process", self._fake_start("crash", crashed)):
            with self.assertRaises(server.CADWorkerCrashed):
                await server._run_isolated_export("step", "<svg/>", 1, 1, "flush")
        self.assertEqual(crashed[0].poll(), 23)

        recovered = []
        with patch.object(server, "_start_cad_process", self._fake_start("ok", recovered)):
            self.assertEqual(
                await server._run_isolated_export("step", "<svg/>", 1, 1, "flush"),
                b"fake-cad",
            )
        self.assertIsNotNone(recovered[0].poll())

    async def test_cancellation_kills_child_and_releases_parent_path(self):
        processes = []
        with patch.object(server, "_start_cad_process", self._fake_start("hang", processes)):
            pending = asyncio.create_task(
                server._run_isolated_export("step", "<svg/>", 1, 1, "flush")
            )
            for _ in range(20):
                if processes:
                    break
                await asyncio.sleep(0.01)
            self.assertTrue(processes)
            pending.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await pending
        self.assertIsNotNone(processes[0].poll())

    async def test_http_disconnect_cancels_running_child(self):
        processes = []
        started = asyncio.Event()

        def start(request_path):
            process = self._fake_start("hang", processes)(request_path)
            started.set()
            return process

        lifecycle = server.lifespan(server.app)
        await lifecycle.__aenter__()
        try:
            async def receive():
                await started.wait()
                return {"type": "http.disconnect"}

            request = server.Request({"type": "http", "app": server.app}, receive=receive)
            upload = server.UploadFile(file=io.BytesIO(b"<svg/>"), filename="label.svg")
            with patch.object(server, "_start_cad_process", start):
                pending = asyncio.create_task(
                    server._export_response(
                        request, upload, 1, 1, "flush", None, "step", "application/octet-stream"
                    )
                )
                with self.assertRaises(server.HTTPException) as stopped:
                    await pending
                self.assertEqual(stopped.exception.status_code, 499)
            self.assertTrue(processes)
            self.assertIsNotNone(processes[0].poll())
            self.assertEqual(server.app.state.export_limiter.borrowed_tokens, 0)
            self.assertEqual(server.app.state.export_slots.value, server.MAX_PENDING_EXPORTS)
        finally:
            await lifecycle.__aexit__(None, None, None)


class CadTimeoutConfigurationTests(unittest.TestCase):
    def test_deadline_parser_rejects_nonfinite_and_nonpositive_values(self):
        for value in ("0", "-1", "nan", "inf", "-inf", "oops"):
            with self.subTest(value=value):
                with patch.dict(os.environ, {"CAD_WORK_TIMEOUT_SECONDS": value}):
                    with self.assertRaises(ValueError):
                        server._positive_timeout("CAD_WORK_TIMEOUT_SECONDS", 75.0)


if __name__ == "__main__":
    unittest.main()
