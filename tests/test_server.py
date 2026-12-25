"""The two doors, the headers on every answer, and the files that are served.

Run with `python -m unittest discover -s tests -v`; needs httpx (requirements-dev.txt).
"""

import asyncio
import http.client
import json
import os
import re
import socket
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx
import uvicorn
from uvicorn.server import ServerState

import community
import server

ROOT = Path(server.__file__).parent
SQUARE = "M10 10L90 10L90 90L10 90Z"
ICON = {"name": "Bolt", "group": "Screws", "path": SQUARE, "license": "CC0-1.0"}


class ServerTestCase(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        settings = community.CommunitySettings(directory=Path(temp.name))
        self.addCleanup(setattr, server.app.state, "community", getattr(server.app.state, "community", None))
        server.app.state.community = community.Store(settings.directory, settings)

    async def request(self, method="GET", path="/api/community", *, port=server.OWNER_PORT, peer="192.168.1.20",
                      host=None, headers=None, **options):
        """One request as it would arrive on ``port`` from ``peer``."""
        transport = httpx.ASGITransport(app=server.app, client=(peer, 40000))
        async with httpx.AsyncClient(transport=transport, base_url=f"http://192.168.1.5:{port}") as client:
            headers = {**({"Host": host} if host is not None else {}), **(headers or {})}
            return await client.request(method, path, headers=headers, **options)


class DoorTests(ServerTestCase):
    async def is_owner(self, **options):
        response = await self.request(**options)
        if response.status_code == 403:
            self.assertEqual(response.json(), {"detail": "This door is only for the owner, on the home network."})
            return None
        self.assertEqual(response.status_code, 200)
        return response.json()["owner"]

    async def test_only_the_port_makes_an_owner(self):
        self.assertIs(await self.is_owner(), True)
        for peer in ("127.0.0.1", "192.168.1.20", "8.8.8.8"):
            for host in (None, "localhost:3001", "192.168.1.5:3001"):
                for headers in ({}, {"X-InfinityGrid": "1"}, {"X-Forwarded-Port": "3001"}, {"X-Forwarded-Host": "localhost:3001"}):
                    self.assertIs(await self.is_owner(port=server.PORT, peer=peer, host=host, headers=headers), False)

    async def test_the_peer_must_be_local(self):
        for peer in ("127.0.0.1", "::1", "10.0.0.7", "172.18.0.1", "fe80::1%eth0", "fd12::3", "::ffff:192.168.1.7"):
            self.assertIs(await self.is_owner(peer=peer), True, peer)
        for peer in ("8.8.8.8", "100.64.0.1", "2001:db8::5", "::ffff:8.8.8.8", "172.32.0.1", "nonsense"):
            with self.assertLogs("server", "WARNING"):
                self.assertIsNone(await self.is_owner(peer=peer), peer)

    async def test_nothing_that_came_through_a_proxy(self):
        for name in ("CF-Connecting-IP", "cf-ray", "CF-Visitor", "CDN-Loop", "X-Forwarded-For", "X-Forwarded-Proto",
                     "Forwarded", "X-Real-IP", "Via"):
            for value in ("192.168.1.20", ""):
                with self.assertLogs("server", "WARNING"):
                    self.assertIsNone(await self.is_owner(headers={name: value}), name)

    async def test_the_name_in_the_address_bar_must_be_local(self):
        with patch.object(server, "OWNER_HOSTNAMES", frozenset({"grid.example.org"})):
            for host in ("192.168.1.5:3001", "192.168.1.5", "127.0.0.1:8080", "[::1]:3001", "[fd00::5]", "localhost",
                         "LocalHost:3001", "nas", "nas:3001", "nas.local", "nas.lan", "NAS.Home", "x.y.home.arpa",
                         "nas.internal", "grid.localhost:3001", "grid.example.org:3001", "GRID.example.org"):
                self.assertIs(await self.is_owner(host=host), True, host)
            for host in ("evil.example", "evil.example:3001", "192.168.1.5.nip.io", "local.evil.example", "nas.local.",
                         "nas.lan.evil.example", "www.grid.example.org", "8.8.8.8:3001", "[2001:db8::1]:3001", "",
                         "localhost:3001@evil.example", "nas.local:x", "evil.example#.local", "nas local", "a.xlocal"):
                with self.assertLogs("server", "WARNING"):
                    self.assertIsNone(await self.is_owner(host=host), host)

    async def test_the_refusal_covers_the_whole_site(self):
        for path in ("/", "/api/icons", "/healthz", "/assets/js/app.js", "/favicon.svg", "/nothing"):
            with self.assertLogs("server", "WARNING") as logs:
                response = await self.request(path=path, peer="8.8.8.8", headers={"X-Test": "evil text"})
            self.assertEqual(response.status_code, 403, path)
            self.assertNotIn("evil", str(logs.output))
            self.assertNotIn("8.8.8.8", str(logs.output))

    async def test_writes_from_other_sites(self):
        guard = {"X-InfinityGrid": "1"}
        for origin, status in ((None, 201), ("http://192.168.1.5:3001", 409), ("http://192.168.1.5", 403),
                               ("http://evil.example", 403), ("null", 403), ("", 403), ("http://192.168.1.5:3000", 403)):
            headers = {**guard, **({"Origin": origin} if origin is not None else {})}
            with self.assertNoLogs("server") if status != 403 else self.assertLogs("server"):
                response = await self.request("POST", "/api/community/icons", json=ICON, headers=headers)
            self.assertEqual(response.status_code, status, origin)
        item = (await self.request()).json()["icons"][0]
        url = f"/api/community/icons/{item['id']}"
        for headers in ({}, {"Origin": "http://192.168.1.5:3001"}, {**guard, "Sec-Fetch-Site": "cross-site"}, {**guard, "Sec-Fetch-Site": "same-site"}):
            for method, path in (("DELETE", url), ("PATCH", url), ("POST", f"{url}/approve")):
                response = await self.request(method, path, json={"name": "x"}, headers=headers)
                self.assertEqual(response.status_code, 403, (method, headers))
        # A browser asks first before it sends that header to another site, and gets no permission.
        response = await self.request("OPTIONS", url, headers={
            "Access-Control-Request-Method": "DELETE", "Access-Control-Request-Headers": "x-infinitygrid"})
        self.assertGreaterEqual(response.status_code, 400)
        self.assertFalse([name for name in response.headers if name.startswith("access-control")])
        headers = {**guard, "Origin": "http://192.168.1.5:3001", "Sec-Fetch-Site": "same-origin"}
        self.assertEqual((await self.request("DELETE", url, headers=headers)).status_code, 204)

    async def test_json_must_say_that_it_is_json(self):
        # Otherwise a form on another site could send it without asking first.
        response = await self.request("POST", "/api/community/icons", port=server.PORT, content=json.dumps(ICON),
                                      headers={"Content-Type": "text/plain"})
        self.assertEqual(response.status_code, 422)


class AnswerTests(ServerTestCase):
    async def public(self, path, method="GET", **options):
        return await self.request(method, path, port=server.PORT, peer="172.18.0.3", host="grid.example.org", **options)

    async def test_security_headers_are_everywhere(self):
        icon = server.get_icon_catalog()[0][0]
        for path in ("/", "/api/community", "/api/nothing", "/nothing", "/assets/js/app.js", f"/icons/{icon}", "/favicon.svg"):
            headers = (await self.public(path)).headers
            for name, value in (("x-content-type-options", "nosniff"), ("x-frame-options", "DENY"),
                                ("referrer-policy", "same-origin"), ("cross-origin-opener-policy", "same-origin"),
                                ("cross-origin-resource-policy", "same-origin")):
                self.assertEqual(headers[name], value, path)
            self.assertIn("camera=()", headers["permissions-policy"])
            self.assertFalse([name for name in headers if name.startswith("access-control") or name == "server"], path)
        policy = (await self.public("/")).headers["content-security-policy"]
        for rule in ("default-src 'none'", "script-src 'self';", "frame-ancestors 'none'", "connect-src 'self'"):
            self.assertIn(rule, policy)
        for path in (f"/icons/{icon}", "/favicon.svg", "/api/community"):
            self.assertIn("sandbox", (await self.public(path)).headers["content-security-policy"])
        response = await self.public("/api/words", "POST", content=b" " * 9000)
        self.assertEqual((response.status_code, response.headers["x-content-type-options"]), (413, "nosniff"))

    async def test_what_may_be_cached(self):
        icon = server.get_icon_catalog()[0][0]
        for path, policy in (
                ("/", "no-cache"), ("/assets/js/app.js", "no-cache"), ("/assets/css/base.css", "no-cache"),
                ("/assets/fonts/Bungee-Regular.ttf", "public, max-age=86400"), (f"/icons/{icon}", "no-cache"),
                (f"/icons/{icon}?v=1", "public, max-age=86400, immutable"), ("/api/icons", "no-store"),
                ("/api/community", "no-store"), ("/api/sync", "no-store"), ("/icons/none.svg?v=1", "no-store"),
                ("/assets/js/none.js", "no-store")):
            self.assertEqual((await self.public(path)).headers["cache-control"], policy, path)
        response = await self.public(f"/icons/{icon}?v=1")
        response = await self.public(f"/icons/{icon}?v=1", headers={"If-None-Match": response.headers["etag"]})
        self.assertEqual((response.status_code, response.headers["cache-control"]),
                         (304, "public, max-age=86400, immutable"))
        # A shared icon may be deleted, whatever the address looks like.
        item = (await self.request("POST", "/api/community/icons", json=ICON)).json()
        for path in (f"/icons/{item['filename']}?v=1", f"/icons//{item['filename']}?v=1"):
            response = await self.public(path)
            self.assertEqual((response.status_code, response.headers["cache-control"]), (200, "no-cache"))

    async def test_an_update_never_mixes_old_and_new_scripts(self):
        def files(html):
            return re.findall(r'(?:src|href)="(/assets/(?:js|css)/[^"]+)"', html)

        page = await self.public("/")
        listed = files((server.BASE_DIR / "index.html").read_text(encoding="utf-8"))
        self.assertEqual(files(page.text), [f"{path}?v={server.assets_version()}" for path in listed])
        self.assertGreater(len(listed), 25)
        for path in files(page.text):
            response = await self.public(path)
            self.assertEqual((response.status_code, response.headers["cache-control"]),
                             (200, "public, max-age=86400, immutable"), path)
        head = await self.public("/", "HEAD")
        self.assertEqual((head.status_code, head.headers["cache-control"]), (200, "no-cache"))
        # Nobody can make a proxy keep this file as if it belonged to another version.
        self.assertEqual((await self.public(f"{listed[-1]}?v=next")).headers["cache-control"], "no-cache")

        with tempfile.TemporaryDirectory() as folder, patch.object(server, "BASE_DIR", Path(folder)):
            for kind in ("js", "css"):
                (Path(folder) / "assets" / kind).mkdir(parents=True)
                (Path(folder) / "assets" / kind / f"a.{kind}").write_text("1")
            versions = {server.assets_version()}
            for kind in ("js", "css"):
                (Path(folder) / "assets" / kind / f"a.{kind}").write_text("22")
                versions.add(server.assets_version())
            self.assertEqual(len(versions), 3)

    async def test_the_list_is_made_once_for_each_version(self):
        await self.request("POST", "/api/community/icons", json=ICON)
        with patch.object(community, "_public", side_effect=community._public) as made:
            packed = await self.public("/api/community", headers={"Accept-Encoding": "gzip"})
            plain = await self.public("/api/community", headers={"Accept-Encoding": "identity"})
            self.assertEqual(made.call_count, 1)
            self.assertIs((await self.request()).json()["owner"], True)
            self.assertEqual(made.call_count, 2)
        self.assertEqual((packed.headers["content-encoding"], plain.headers.get("content-encoding")), ("gzip", None))
        self.assertEqual(packed.json(), plain.json())
        self.assertIs(plain.json()["owner"], False)
        for response in (packed, plain):
            self.assertIn("Accept-Encoding", response.headers["vary"])
        await self.request("POST", "/api/community/icons", json={**ICON, "path": "M10 10L90 10L90 80Z"})
        self.assertEqual(len((await self.public("/api/community")).json()["icons"]), 2)

    async def test_only_the_site_is_served(self):
        (server.ICONS_FOLDER / "README.md").stat()
        for path in ("/server.py", "/.env", "/.git/config", "/requirements.txt", "/data/infinitygrid.db", "/docs", "/redoc",
                     "/openapi.json", "/icons/README.md", "/icons/.claude/settings.local.json", "/icons/", "/assets/",
                     "/assets/js", "/icons/..%2f..%2ffavicon.svg", "/icons/%2e%2e/favicon.svg", "/assets/../server.py",
                     "/assets/..%2fserver.py", "/assets/%2e%2e%2fserver.py", "/assets/..%5cserver.py",
                     "/icons//etc/passwd.svg", "/assets//etc/passwd", "/icons/%00.svg", "/icons/" + "a" * 5000 + ".svg",
                     "/icons/community_../../x.svg", "/api/export_3mf", "/api/export_batch"):
            for method in ("GET", "POST"):
                response = await self.public(path, method)
                self.assertIn(response.status_code, {404, 405}, (method, path))
                self.assertNotIn(str(ROOT), response.text)
        for method in ("TRACE", "OPTIONS", "CONNECT", "PROPFIND"):
            for path in ("/", "/api/community", "/icons/x.svg"):
                response = await self.public(path, method, headers={"X-Secret": "echo-me"})
                self.assertEqual(response.status_code, 405, (method, path))
                self.assertNotIn("echo-me", response.text)

    async def test_errors_say_nothing_about_the_machine(self):
        with patch.object(community.Store, "read", side_effect=RuntimeError(f"broken {ROOT}")):
            transport = httpx.ASGITransport(app=server.app, raise_app_exceptions=False)
            async with httpx.AsyncClient(transport=transport, base_url="http://x") as client:
                response = await client.get("/api/community")
        self.assertEqual((response.status_code, response.text), (500, "Internal Server Error"))

    async def test_page_and_icons(self):
        for path, content_type in (("/", "text/html"), ("/favicon.ico", "image/svg+xml"), ("/AppIcon.png", "image/png")):
            for method in ("GET", "HEAD"):
                response = await self.public(path, method)
                self.assertEqual(response.status_code, 200)
                self.assertIn(content_type, response.headers["content-type"])

    def test_catalog_changes_on_rename_or_edit_of_an_older_file(self):
        with tempfile.TemporaryDirectory() as temp_dir, patch.object(server, "ICONS_FOLDER", Path(temp_dir)):
            folder = Path(temp_dir)
            for name, changed in (("a.svg", 100), ("z.svg", 1000)):
                (folder / name).write_bytes(b"<svg/>")
                os.utime(folder / name, ns=(changed, changed))
            (folder / "ignored.svg").mkdir()
            (folder / "notes.md").write_text("no icon")
            files, version = server.get_icon_catalog()
            self.assertEqual(files, ["a.svg", "z.svg"])
            (folder / "a.svg").rename(folder / "renamed.svg")
            renamed = server.get_icon_catalog()[1]
            self.assertNotEqual(version, renamed)
            os.utime(folder / "renamed.svg", ns=(200, 200))
            self.assertNotEqual(renamed, server.get_icon_catalog()[1])


class StuckReaderTests(unittest.IsolatedAsyncioTestCase):
    async def test_a_visitor_who_takes_nothing_is_hung_up_on(self):
        finished = asyncio.Event()

        async def app(scope, receive, send):
            await send({"type": "http.response.start", "status": 200, "headers": []})
            for _ in range(500):
                await send({"type": "http.response.body", "body": b"x" * 32768, "more_body": True})
            await send({"type": "http.response.body", "body": b""})
            finished.set()

        config = uvicorn.Config(app, http=server.Connection, ws="none", lifespan="off", log_level="critical")
        config.load()
        state = ServerState()
        listener = await asyncio.get_running_loop().create_server(
            lambda: server.Connection(config=config, server_state=state, app_state={}), "127.0.0.1", 0)
        self.addCleanup(listener.close)
        port = listener.sockets[0].getsockname()[1]
        with patch.object(server, "STUCK_SECONDS", 0.3):
            reader, writer = await asyncio.open_connection("127.0.0.1", port)
            writer.write(b"GET / HTTP/1.1\r\nHost: a\r\nConnection: close\r\n\r\n")
            body = b""
            while chunk := await reader.read(1_000_000):  # slower than the server, but reading
                body += chunk
                await asyncio.sleep(0.01)
            self.assertGreater(len(body), 500 * 32768)
            writer.close()
            finished.clear()
            stuck = socket.create_connection(("127.0.0.1", port))
            self.addCleanup(stuck.close)
            stuck.sendall(b"GET / HTTP/1.1\r\nHost: a\r\n\r\n")
            await asyncio.sleep(0.1)
            self.assertFalse(finished.is_set())
            self.assertEqual(len(state.connections), 1)
            await asyncio.wait_for(finished.wait(), 5)
            await asyncio.sleep(0.05)
            self.assertEqual(len(state.connections), 0)


def free_port():
    with socket.create_server(("127.0.0.1", 0)) as probe:
        return probe.getsockname()[1]


class RealSocketTests(unittest.TestCase):
    """The server as it is really started, listening on both ports."""

    @classmethod
    def setUpClass(cls):
        temp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(temp.cleanup)
        cls.port, cls.owner_port = free_port(), free_port()
        process = subprocess.Popen(
            [sys.executable, "server.py"], cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            env={**os.environ, "HOST": "127.0.0.1", "PORT": str(cls.port), "INFINITYGRID_OWNER_PORT": str(cls.owner_port),
                 "INFINITYGRID_OWNER_HOST": "", "INFINITYGRID_DATA_DIR": temp.name, "OPENROUTER_API_KEY": ""})
        cls.addClassCleanup(process.wait)
        cls.addClassCleanup(process.terminate)
        for _ in range(100):
            try:
                socket.create_connection(("127.0.0.1", cls.port), 1).close()
                return
            except OSError:
                time.sleep(0.1)
        raise RuntimeError("the server did not start")

    def call(self, method, path, port, body=None, headers=None):
        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
        self.addCleanup(connection.close)
        connection.request(method, path, None if body is None else json.dumps(body),
                           {**({"Content-Type": "application/json"} if body else {}), **(headers or {})})
        response = connection.getresponse()
        data = response.read()
        return response, json.loads(data) if data else None

    def raw(self, text, port=None):
        with socket.create_connection(("127.0.0.1", port or self.port), 10) as connection:
            connection.sendall(text)
            answer = b""
            try:
                while chunk := connection.recv(65536):
                    answer += chunk
            except ConnectionResetError:
                pass
            return answer

    def test_the_port_of_the_socket_decides(self):
        response, listed = self.call("GET", "/api/community", self.port)
        self.assertEqual((response.status, listed["owner"], response.headers["Server"]), (200, False, None))
        self.assertIs(self.call("GET", "/api/community", self.owner_port)[1]["owner"], True)
        item = self.call("POST", "/api/community/icons", self.port, ICON)[1]
        url = f"/api/community/icons/{item['id']}"
        spoofed = {"Host": f"localhost:{self.owner_port}", "X-InfinityGrid": "1", "X-Forwarded-Port": str(self.owner_port)}
        self.assertEqual(self.call("DELETE", url, self.port, headers=spoofed)[0].status, 404)
        # Even when the request line names the other port.
        answer = self.raw(f"DELETE http://localhost:{self.owner_port}{url} HTTP/1.1\r\nHost: localhost:{self.owner_port}\r\n"
                          "X-InfinityGrid: 1\r\nConnection: close\r\n\r\n".encode())
        self.assertIn(b" 404 ", answer.splitlines()[0])
        self.assertEqual(self.call("DELETE", url, self.owner_port)[0].status, 403)
        self.assertEqual(self.call("DELETE", url, self.owner_port, headers={"X-InfinityGrid": "1", "CF-Ray": "x"})[0].status, 403)
        self.assertEqual(self.call("DELETE", url, self.owner_port, headers={"X-InfinityGrid": "1"})[0].status, 204)

    def test_odd_requests(self):
        for text in (b"nonsense\r\n\r\n", b"GET / HTTP/1.1\r\n\r\n", b"GET / HTTP/1.1\r\nHost: a\r\nHost: b\r\n\r\n",
                     b"GET / HTTP/1.1\r\nHost: a\r\nX: " + b"a" * 300_000 + b"\r\n\r\n",
                     b"POST /api/words HTTP/1.1\r\nHost: a\r\nContent-Length: 1\r\nContent-Length: 2\r\n\r\n12"):
            answer = self.raw(text)
            self.assertIn(b" 400 ", answer.splitlines()[0], text[:60])
            self.assertNotIn(b"uvicorn", answer.lower())
        answer = self.raw(b"GET / HTTP/1.0\r\n\r\n", self.owner_port)
        self.assertIn(b" 403 ", answer.splitlines()[0], "without a Host")

    def test_a_rejected_upload_ends_the_connection(self):
        started = time.monotonic()
        answer = self.raw(b"POST /api/sync HTTP/1.1\r\nHost: a\r\nContent-Length: 9000000\r\n\r\n" + b"x" * 1000)
        self.assertIn(b" 413 ", answer.splitlines()[0])
        self.assertLess(time.monotonic() - started, 3)


if __name__ == "__main__":
    unittest.main()
