"""Request bodies, rate limits and visitor addresses."""

import asyncio
import os
import unittest
from unittest.mock import patch

import request_limits
from request_limits import OWNER, DailyLimiter, RateLimiter, RequestLimitsMiddleware, client_ip_header, client_key, is_local_address, positive_int


class BodyTests(unittest.IsolatedAsyncioTestCase):
    big = b'{"a":"' + b"x" * 100_000 + b'"}'

    async def asyncSetUp(self):
        self.release = asyncio.Event()
        self.entered = asyncio.Event()
        self.seen = []

        async def app(scope, receive, send):
            body = (await receive()).get("body", b"")
            self.seen.append(body)
            if scope["path"] == "/api/sync" and len(body) > 65536 and not self.release.is_set():
                self.entered.set()
                await self.release.wait()
            await send({"type": "http.response.start", "status": 204, "headers": []})
            await send({"type": "http.response.body", "body": b""})

        self.middleware = RequestLimitsMiddleware(app, "CF-Connecting-IP")

    async def post(self, body=b"", path="/api/sync", chunk=None, length="right", reads=None, method="PUT", visitor="1",
                   owner=False):
        chunk = chunk or max(len(body), 1)
        parts = [body[start:start + chunk] for start in range(0, len(body), chunk)] or [b""]
        sent = []

        async def receive():
            if reads is not None:
                reads.append(1)
            part = parts.pop(0)
            return {"type": "http.request", "body": part, "more_body": bool(parts)}

        async def send(message):
            sent.append(message)

        length = str(len(body)).encode() if length == "right" else length
        headers = [(b"content-length", length)] if length is not None else []
        if length is None and body:
            headers.append((b"transfer-encoding", b"chunked"))
        headers.append((b"cf-connecting-ip", f"203.0.113.{visitor}".encode()))
        await self.middleware({"type": "http", "method": method, "path": path, "headers": headers, OWNER: owner}, receive, send)
        return sent[0]["status"], dict(sent[0]["headers"])

    async def test_size_limits_by_path(self):
        self.release.set()
        for path, limit in (("/api/community/icons", 320 * 1024), ("/api/community/sets/", 1024 * 1024),
                            ("/api/sync", 2 * 1024 * 1024), ("/api/words", 8192), ("/api/community/icons/0", 8192),
                            ("/", 8192), ("/assets/js/app.js", 8192)):
            with self.subTest(path=path):
                self.assertEqual((await self.post(b" " * limit, path))[0], 204)
                reads = []
                self.assertEqual((await self.post(b" " * (limit + 1), path, reads=reads))[0], 413)
                self.assertEqual(reads, [], "nothing is read when the length already says too much")
                status, headers = await self.post(b" " * (limit + 1), path, chunk=4096, length=None)
                self.assertEqual((status, headers[b"connection"]), (413, b"close"))

    async def test_chunks_arrive_as_one_body(self):
        self.assertEqual((await self.post(b'{"a":[1,2]}', chunk=3, length=None))[0], 204)
        self.assertEqual(self.seen, [b'{"a":[1,2]}'])

    async def test_bad_lengths(self):
        for length in (b"-1", b"+1", b"abc", b"", b"9" * 5000, b"3, 4", b"4"):
            with self.subTest(length=length[:10]):
                self.assertEqual((await self.post(b"123", length=length))[0], 400)
                if length != b"4":
                    self.assertEqual((await self.post(length=length, method="GET"))[0], 400)
        self.assertEqual((await self.post(b"123", length=b"3, 3"))[0], 204)
        self.assertEqual(self.seen, [b"123"])

    async def test_requests_without_a_body_pass_through(self):
        for method in ("GET", "POST", "DELETE"):
            for length in (None, b"0"):
                reads = []
                self.assertEqual((await self.post(length=length, method=method, reads=reads))[0], 204)
                self.assertEqual(len(reads), 1, "only the application read")

    async def test_a_visitor_who_leaves_is_forgotten(self):
        messages = [{"type": "http.request", "body": b"part", "more_body": True}, {"type": "http.disconnect"}]
        sent = []

        async def receive():
            return messages.pop(0)

        async def send(message):
            sent.append(message)

        await self.middleware({"type": "http", "method": "POST", "path": "/api/x", "headers": [
            (b"transfer-encoding", b"chunked")]}, receive, send)
        self.assertEqual((self.seen, sent), ([], []))

    async def test_later_reads_reach_the_connection(self):
        events = []

        async def app(scope, receive, send):
            events.extend([await receive(), await receive()])

        messages = [{"type": "http.request", "body": b"all", "more_body": False}, {"type": "http.disconnect"}]

        async def receive():
            return messages.pop(0)

        await RequestLimitsMiddleware(app)(
            {"type": "http", "method": "POST", "path": "/api/x", "headers": [(b"content-length", b"3")]}, receive, None)
        self.assertEqual([event["type"] for event in events], ["http.request", "http.disconnect"])

    async def test_structure_is_bounded_before_parsing(self):
        many = b"[" + b"{}," * 130_000 + b"{}]"
        for path in ("/api/sync", "/api/community/sets"):
            self.assertEqual((await self.post(many, path))[0], 413, path)
        # Commas inside strings, such as icon outlines, are not structure.
        self.release.set()
        self.assertEqual((await self.post(b'{"path":"' + b"1,\\\"[" * 130_000 + b'"}'))[0], 204)
        self.assertEqual(len(self.seen), 1)
        for hidden in ('{"a":[{}]}'.encode("utf-16"), '{"a":1}'.encode("utf-32-le")):
            self.assertEqual((await self.post(hidden))[0], 400)

    async def test_one_large_body_at_a_time(self):
        first = asyncio.create_task(self.post(self.big))
        await asyncio.wait_for(self.entered.wait(), 1)
        with patch.object(request_limits, "LARGE_BODY_WAIT_SECONDS", 0.05):
            status, headers = await self.post(self.big)
            self.assertEqual((status, headers[b"retry-after"]), (503, b"2"))
            self.assertEqual((await self.post(self.big, chunk=4096, length=None))[0], 503)
            self.assertEqual((await self.post(b"{}"))[0], 204, "small requests are not held up")
        waiting = asyncio.create_task(self.post(self.big, "/api/community/sets"))
        await asyncio.sleep(0.05)
        self.assertFalse(waiting.done())
        self.release.set()
        self.assertEqual([(await first)[0], (await waiting)[0]], [204, 204])

    async def slow(self, visitor="1", size=100_000, piece=b"", pause=10.0, owner=False):
        """An upload that arrives in pieces with a pause before each."""
        sent = []

        async def receive():
            await asyncio.sleep(pause)
            return {"type": "http.request", "body": piece, "more_body": True}

        async def send(message):
            sent.append(message)

        headers = [(b"content-length", str(size).encode()), (b"cf-connecting-ip", f"203.0.113.{visitor}".encode())]
        await self.middleware({"type": "http", "method": "PUT", "path": "/api/sync", "headers": headers, OWNER: owner},
                              receive, send)
        return sent[0]["status"]

    async def test_stalled_uploads_block_nobody_else(self):
        self.release.set()
        with patch.object(request_limits, "BODY_SECONDS", 0.3):
            stalled = [asyncio.create_task(self.slow(visitor)) for visitor in range(100, 200) for _ in range(4)]
            await asyncio.sleep(0.1)
            self.assertEqual((await self.post(b"{}", visitor="100"))[0], 429, "four at a time")
            self.assertEqual((await self.post(b"", length=b"0", visitor="100"))[0], 204, "no body, no limit")
            for body in (b"{}", self.big):
                self.assertEqual((await self.post(body, visitor="2"))[0], 204)
                self.assertEqual((await self.post(body, owner=True))[0], 204)
            self.assertEqual(await asyncio.gather(*stalled), [408] * 400)
        self.assertEqual(self.middleware._arriving, {})
        self.assertEqual((await self.post(self.big, visitor="100"))[0], 204)

    async def test_a_slow_phone_has_time_and_a_trickle_has_not(self):
        with patch.object(request_limits, "BODY_SECONDS", 0.2), \
                patch.object(request_limits, "BODY_BYTES_PER_SECOND", 100_000):
            started = asyncio.get_running_loop().time()
            # 200 kB per second: longer than the first seconds, yet never too slow.
            with patch.dict(request_limits.ROUTE_BODY_LIMITS, {"/api/sync": 200_000}):
                self.assertEqual(await self.slow(size=200_000, piece=b"x" * 4000, pause=0.02), 413)
            self.assertGreater(asyncio.get_running_loop().time() - started, 0.8)
            started = asyncio.get_running_loop().time()
            self.assertEqual(await self.slow(size=200_000, piece=b"x", pause=0.02), 408)
            self.assertLess(asyncio.get_running_loop().time() - started, 0.4)

    async def test_what_is_on_its_way_is_bounded(self):
        with patch.object(request_limits, "MAX_ARRIVING_BYTES", 150_000), \
                patch.object(request_limits, "BODY_SECONDS", 0.3):
            slow = [asyncio.create_task(self.slow(visitor, piece=b"x" * 70_000, pause=0.1)) for visitor in "23"]
            await asyncio.sleep(0.15)
            self.assertEqual((await self.post(self.big))[0], 503)
            self.assertEqual((await self.post(b"{}"))[0], 204)
            self.release.set()
            self.assertEqual((await self.post(self.big, owner=True))[0], 204)
            await asyncio.gather(*slow)

    async def test_large_bodies_per_visitor(self):
        self.release.set()
        for _ in range(request_limits.VISITOR_LARGE_PER_MINUTE):
            self.assertEqual((await self.post(self.big))[0], 204)
        status, headers = await self.post(self.big)
        self.assertEqual((status, headers[b"retry-after"]), (429, b"2"))
        for options in ({"visitor": "2"}, {"owner": True}, {"body": b"{}"}):
            self.assertEqual((await self.post(**{"body": self.big, **options}))[0], 204, options)


class RateLimiterTests(unittest.TestCase):
    def test_burst_then_refill(self):
        now = [100.0]
        limiter = RateLimiter(6, 2, 4, clock=lambda: now[0])
        self.assertEqual([limiter.admit("a") for _ in range(3)], [None, None, 10])
        self.assertIsNone(limiter.admit("b"), "each key has its own")
        now[0] += 10
        self.assertEqual([limiter.admit("a"), limiter.admit("a")], [None, 10])

    def test_the_number_of_keys_is_bounded(self):
        limiter = RateLimiter(60, 1, 2)
        for key in ("one", "two", "three", "one"):
            self.assertIsNone(limiter.admit(key))
        self.assertEqual(len(limiter._buckets), 2)


    def test_a_share_of_each_day(self):
        with patch.object(request_limits.time, "time", return_value=86400 * 9 + 80_000) as now:
            limiter = DailyLimiter(2, 2)
            self.assertEqual([limiter.admit("a") for _ in range(4)], [None, None, 6400, 6400])
            self.assertIsNone(limiter.admit("b"))
            now.return_value += 6399
            self.assertEqual(limiter.admit("a"), 1)
            now.return_value += 1
            self.assertEqual([limiter.admit(key) for key in "aabcd"], [None] * 5)
            self.assertEqual(len(limiter._used), 2)


class AddressTests(unittest.TestCase):
    def test_local_addresses(self):
        for address in ("127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.9", "169.254.1.1", "::1",
                        "fd00::1", "fe80::1", "fe80::1%eth0", "::ffff:192.168.1.9", "::ffff:7f00:1"):
            self.assertTrue(is_local_address(address), address)
        for address in ("8.8.8.8", "172.32.0.1", "192.169.0.1", "100.64.0.1", "0.0.0.0", "255.255.255.255", "::",
                        "2001:db8::1", "::ffff:8.8.8.8", "64:ff9b::c0a8:101", "2002:c0a8:101::", "localhost",
                        "testclient", "", "192.168.1", "192.168.1.9:80", "0x7f.1"):
            self.assertFalse(is_local_address(address), address)

    def test_client_key(self):
        def key(value, peer="10.0.0.2"):
            return client_key({"headers": [(b"x-forwarded-for", value)], "client": (peer, 1)}, "X-Forwarded-For")

        # The nearest proxy's entry counts; rubbish falls back to the peer.
        self.assertEqual(key(b"1.2.3.4, 203.0.113.5"), key(b"203.0.113.5"))
        self.assertEqual(key(b"nonsense"), key(b""))
        scope = {"headers": [(b"x-forwarded-for", b"203.0.113.5")], "client": ("10.0.0.2", 1)}
        self.assertIsNone(client_key(scope, ""), "nobody says who they are")
        self.assertIsNone(client_key({**scope, OWNER: True}, "X-Forwarded-For"))
        self.assertNotEqual(key(b""), key(b"", peer="10.0.0.3"))
        self.assertEqual(key(b"2001:db8:1:2::1"), key(b"2001:db8:1:ffff::9"), "one /48 is one visitor")
        self.assertNotEqual(key(b"2001:db8:1::1"), key(b"2001:db8:2::1"))
        self.assertRegex(key(b"203.0.113.5"), "^[0-9a-f]{64}$")

    def test_settings(self):
        with patch.dict(os.environ, {"INFINITYGRID_CLIENT_IP_HEADER": "CF-Connecting-IP", "N": "12", "EMPTY": ""}):
            self.assertEqual(client_ip_header(), "cf-connecting-ip")
            self.assertEqual((positive_int("N", 3), positive_int("EMPTY", 3), positive_int("NONE", 3)), (12, 3, 3))
        with patch.dict(os.environ, {"INFINITYGRID_CLIENT_IP_HEADER": "bad header"}), self.assertRaises(ValueError):
            client_ip_header()
        for value in ("0", "-1", "1.5", "many", "9" * 5000):
            with patch.dict(os.environ, {"N": value}), self.assertRaisesRegex(ValueError, "^N must be"):
                positive_int("N", 3)


if __name__ == "__main__":
    unittest.main()
