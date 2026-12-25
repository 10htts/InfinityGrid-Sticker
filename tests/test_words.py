"""AI search words against a local stand-in for OpenRouter; nothing leaves this computer."""

import asyncio
import contextlib
import json
import os
import shutil
import sqlite3
import ssl
import subprocess
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

import httpx

import community
import relay
import server
import words

KEY = "sk-or-test-0123456789"
WORDS = ["Hex Nut", "hex nut", "Mutter", "écrou", "M3", " bolt ", "x" * 41, "a\u202eb", "", 7, None, "nut"]
CLEANED = ["hex nut", "mutter", "écrou", "m3", "bolt", "nut"]


def completion(content, **choice):
    return {"choices": [{"message": {"role": "assistant", "content": content}, "finish_reason": "stop", **choice}]}


class FakeOpenRouter(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, certificate=None):
        self.requests = []
        self.answer = (200, completion(json.dumps({"words": WORDS})))
        self.hold = None
        fake = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                fake.requests.append((self.path, dict(self.headers), body))
                if fake.hold:
                    fake.hold.wait(5)
                status, answer = fake.answer
                data = answer if isinstance(answer, bytes) else json.dumps(answer).encode()
                self.send_response(status)
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def log_message(self, *arguments):
                pass

        super().__init__(("127.0.0.1", 0), Handler)
        if certificate:
            context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            context.load_cert_chain(certificate)
            self.socket = context.wrap_socket(self.socket, server_side=True)
        threading.Thread(target=self.serve_forever, args=(0.02,), daemon=True).start()

    def handle_error(self, request, client_address):
        pass  # refused handshakes are part of the tests


class PlainTls:
    """In place of an SSLContext, for the tests that are not about encryption."""

    def wrap_socket(self, plain, server_hostname):
        assert server_hostname == "openrouter.ai"
        return plain


class WordsTestCase(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.directory = Path(temp.name)
        self.now = 1000.0
        for name in ("community", "words"):
            self.addCleanup(setattr, server.app.state, name, getattr(server.app.state, name, None))
        self.fake = self.start(FakeOpenRouter())
        self.use(self.fake.server_address)

    def start(self, fake):
        self.addCleanup(fake.server_close)
        self.addCleanup(fake.shutdown)
        return fake

    def use(self, address, tls=None, **changes):
        settings = community.CommunitySettings(directory=self.directory, client_ip_header="cf-connecting-ip")
        server.app.state.community = community.Store(self.directory, settings)
        self.words = server.app.state.words = words.Words(
            words.WordSettings(**{"api_key": KEY, "relay": tuple(address), **changes}),
            tls=tls or PlainTls(), clock=lambda: self.now)

    async def ask(self, name="Nut", visitor="203.0.113.1", port=server.PORT, headers=None, **fields):
        transport = httpx.ASGITransport(app=server.app)
        async with httpx.AsyncClient(transport=transport, base_url=f"http://localhost:{port}") as client:
            return await client.post("/api/words", json={"name": name, **fields},
                                     headers={"CF-Connecting-IP": visitor} if headers is None else headers)

    async def refused(self, name, status=503, **options):
        """An answer without words, which must not say why or show the key."""
        with self.assertLogs("words", "WARNING") as logs:
            response = await self.ask(name, **options)
        self.assertEqual(response.status_code, status, response.text)
        self.assertEqual(response.json(), {"detail": "No suggestions right now. Please try again later."})
        self.assertNotIn(KEY, str(logs.output))
        return logs.output[0]

    async def offered(self):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=server.app), base_url="http://x") as client:
            return (await client.get("/api/community")).json()["words"]


class WordsTests(WordsTestCase):
    async def test_words_come_back_clean(self):
        response = await self.ask(" Nut ", group="Fasteners/Metric", tags=["Bolt"])
        self.assertEqual((response.status_code, response.json()), (200, {"words": ["hex nut", "mutter", "écrou", "m3"]}))
        self.assertTrue(await self.offered())
        path, headers, body = self.fake.requests[0]
        self.assertEqual((path, headers["Host"], headers["Authorization"]),
                         ("/api/v1/chat/completions", "openrouter.ai", f"Bearer {KEY}"))
        self.assertEqual(set(headers), {"Host", "Accept-Encoding", "Content-Length", "Authorization", "Content-Type",
                                        "Connection"}, "nothing about this server or the visitor")
        self.assertEqual([message["role"] for message in body["messages"]], ["system", "user"])
        self.assertEqual(json.loads(body["messages"][1]["content"]), {"name": "Nut", "group": "Fasteners / Metric"})
        self.assertEqual(body["provider"]["data_collection"], "deny")
        self.assertEqual((body["model"], body["max_tokens"], body["reasoning"]),
                         ("~anthropic/claude-haiku-latest", 200, {"effort": "none"}))
        self.assertEqual(body["response_format"]["type"], "json_schema")

    async def test_at_most_twelve_words(self):
        self.fake.answer = (200, completion(json.dumps({"words": [f"word {n}" for n in range(50)]})))
        self.assertEqual(len((await self.ask()).json()["words"]), 12)

    async def test_bad_input_costs_nothing(self):
        for fields in ({"name": ""}, {"name": "x" * 61}, {"name": "a\u202eb"}, {"group": "a/b/c"}, {"tags": ["x"] * 21},
                       {"tags": [1]}, {"prompt": "x"}, {"name": 5}):
            self.assertEqual((await self.ask(**fields)).status_code, 422, fields)
        self.assertEqual(self.fake.requests, [])

    async def test_answers_are_remembered(self):
        with patch.object(words, "VISITOR_PER_HOUR", 1):
            self.use(self.fake.server_address, per_day=1)
        first = await self.ask("Nut", group="Fasteners")
        for name, group in (("nut", "FASTENERS"), ("ＮＵＴ", " Fasteners ")):
            again = await self.ask(name, group=group)
            self.assertEqual((again.status_code, again.json()), (200, first.json()), "no budget is needed")
        self.assertEqual(len(self.fake.requests), 1)
        self.use(self.fake.server_address, per_day=1)
        self.assertEqual((await self.ask("Nut", group="Fasteners")).status_code, 200, "also after a restart")
        self.use(self.fake.server_address, model="other/model")
        await self.ask("Nut", group="Fasteners")
        self.assertEqual(self.fake.requests[-1][2]["model"], "other/model")

    async def test_the_memory_is_bounded(self):
        with patch.object(words, "MAX_CACHED", 3):
            for number in range(5):
                await self.ask(f"Nut {number}")
        with contextlib.closing(sqlite3.connect(self.directory / "infinitygrid.db")) as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM words").fetchone()[0], 3)
        await self.ask("Nut 4")
        self.assertEqual(len(self.fake.requests), 5, "the newest are kept")

    async def test_the_daily_budget_survives_a_restart(self):
        day = 20_000 * 86400
        with patch.object(words.time, "time", return_value=day + 80_000):
            self.use(self.fake.server_address, per_day=2)
            self.assertEqual((await self.ask("a")).status_code, 200)
            self.fake.answer = (500, {})
            await self.refused("b", visitor="203.0.113.2")
            for _ in range(2):
                self.use(self.fake.server_address, per_day=2)
                response = await self.ask("c")
                self.assertEqual((response.status_code, response.headers["retry-after"]), (429, "6400"))
                self.assertIn("tomorrow", response.json()["detail"])
        self.assertEqual(len(self.fake.requests), 2, "a failed request counts too")
        self.fake.answer = (200, completion('{"words":["x"]}'))
        with patch.object(words.time, "time", return_value=day + 86400):
            self.assertEqual((await self.ask("c")).status_code, 200)

    async def test_each_visitor_has_a_budget_and_the_owner_none(self):
        with patch.object(words, "VISITOR_PER_HOUR", 2):
            self.use(self.fake.server_address)
        self.assertEqual([(await self.ask(f"n{n}")).status_code for n in range(3)], [200, 200, 429])
        self.assertEqual((await self.ask("n3", visitor="203.0.113.2")).status_code, 200)
        self.assertEqual([(await self.ask(f"o{n}", port=server.OWNER_PORT, headers={})).status_code for n in range(4)],
                         [200] * 4)

    async def test_a_visitor_gets_a_tenth_of_the_day(self):
        self.use(self.fake.server_address, per_day=30)
        self.assertEqual([(await self.ask(f"n{n}")).status_code for n in range(5)], [200] * 3 + [429] * 2)
        self.assertEqual((await self.ask("n3", visitor="203.0.113.2")).status_code, 200)
        self.use(self.fake.server_address, per_day=5)
        self.assertEqual([(await self.ask(f"m{n}", visitor="203.0.113.3")).status_code for n in range(2)], [200, 429])

    async def test_two_requests_at_a_time(self):
        self.fake.hold = threading.Event()
        running = [asyncio.create_task(self.ask(f"n{n}")) for n in range(2)]
        while len(self.fake.requests) < 2:
            await asyncio.sleep(0.01)
        response = await self.ask("n2")
        self.assertEqual((response.status_code, response.headers["retry-after"]), (429, "5"))
        self.fake.hold.set()
        self.assertEqual([task.status_code for task in await asyncio.gather(*running)], [200, 200])
        self.assertEqual((await self.ask("n2")).status_code, 200)

    async def test_a_bad_or_empty_key_pauses_for_an_hour(self):
        for answer in ((401, {"error": {"code": 401, "message": "no"}}), (402, {}), (403, {}),
                       (403, {"error": {"code": 403, "metadata": {"limit_source": "openrouter_key_limit"}}}),
                       (200, {"error": {"code": 402, "message": "empty"}})):
            with self.subTest(answer=answer):
                self.use(self.fake.server_address)
                self.fake.requests.clear()
                self.fake.answer = answer
                self.assertIn("trying again in an hour", await self.refused("a"))
                self.assertFalse(await self.offered())
                self.now += words.PAUSE_SECONDS - 1
                with self.assertNoLogs("words"):
                    self.assertEqual((await self.ask("b")).status_code, 503)
                self.assertEqual(len(self.fake.requests), 1)
                self.now += 1
                self.assertTrue(await self.offered())

    async def test_other_failures_do_not_pause(self):
        flagged = {"error": {"code": 403, "metadata": {"reasons": ["x"], "flagged_input": "a"}}}
        for answer in ((403, flagged), (429, {}), (500, b"<html>"), (404, {"error": "text"}), (200, b"not json"),
                       (200, b"[" * 60_000), (200, b"[]"), (200, {}), (200, {"choices": []}), (200, completion(None)),
                       (200, completion("I cannot help with that.")), (200, completion("[]")), (200, completion('{"x":1}')),
                       (200, completion(json.dumps({"words": ["a"] * 40_000})))):
            with self.subTest(answer=str(answer)[:60]):
                self.fake.answer = answer
                await self.refused("a")
                self.assertTrue(await self.offered())
        for content in ('{"words":"text"}', '{"words":[]}'):
            self.fake.answer = (200, completion(content))
            self.assertEqual((await self.ask(content[:9] + content[-3:])).json(), {"words": []})

    async def test_a_slow_answer_is_given_up(self):
        self.fake.hold = threading.Event()
        self.addCleanup(self.fake.hold.set)
        with patch.object(words, "TIMEOUT_SECONDS", 0.2):
            self.assertIn("TimeoutError", await self.refused("a"))

    async def test_off_without_a_key(self):
        self.use(self.fake.server_address, api_key="")
        self.assertFalse(await self.offered())
        response = await self.ask()
        self.assertEqual((response.status_code, self.fake.requests), (503, []))

    def test_settings(self):
        names = {"OPENROUTER_API_KEY": f" {KEY}\n", "INFINITYGRID_AI_RELAY": "gate:3002", "INFINITYGRID_AI_PER_DAY": "5",
                 "OPENROUTER_MODEL": ""}
        with patch.dict(os.environ, names):
            settings = words.WordSettings.from_env()
        self.assertEqual(settings, words.WordSettings(KEY, words.DEFAULT_MODEL, 5, ("gate", 3002)))
        self.assertNotIn(KEY, repr(settings))
        for name, value in (("OPENROUTER_API_KEY", "sk-secret\r\nX: y"), ("INFINITYGRID_AI_RELAY", "gate"),
                            ("INFINITYGRID_AI_RELAY", "gate:x"), ("INFINITYGRID_AI_PER_DAY", "-1")):
            with patch.dict(os.environ, {name: value}), self.assertRaisesRegex(ValueError, name) as caught:
                words.WordSettings.from_env()
            self.assertNotIn("sk-secret", str(caught.exception))


@unittest.skipUnless(shutil.which("openssl"), "needs openssl to make a test certificate")
class EncryptedTests(WordsTestCase):
    def certificate(self, name):
        path = self.directory / f"{name}.pem"
        subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", f"/CN={name}",
                        "-addext", f"subjectAltName=DNS:{name}", "-keyout", path, "-out", f"{path}.crt"],
                       check=True, capture_output=True)
        with path.open("ab") as handle:
            handle.write(Path(f"{path}.crt").read_bytes())
        return path

    async def through_the_gate(self, name):
        """Use a server with a certificate for ``name``, reached through the gate."""
        path = self.certificate(name)
        self.fake = self.start(FakeOpenRouter(path))
        gate = await asyncio.start_server(relay.route(self.fake.server_address), "127.0.0.1", 0)
        self.addCleanup(gate.close)
        self.use(gate.sockets[0].getsockname(), ssl.create_default_context(cafile=f"{path}.crt"))

    async def test_through_the_gate(self):
        await self.through_the_gate("openrouter.ai")
        self.assertEqual((await self.ask()).json(), {"words": [word for word in CLEANED if word != "nut"]})
        self.assertEqual(self.fake.requests[0][1]["Authorization"], f"Bearer {KEY}")

    async def test_nobody_else_can_pose_as_openrouter(self):
        await self.through_the_gate("openrouter.example")
        self.assertIn("SSLCertVerificationError", await self.refused("a"))
        self.words._tls = ssl.create_default_context()
        self.assertIn("SSLCertVerificationError", await self.refused("a"))
        self.assertEqual(self.fake.requests, [], "the key was never sent")


if __name__ == "__main__":
    unittest.main()
