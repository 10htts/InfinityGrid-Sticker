"""Boundary tests for request body buffering and export admission limits."""

import asyncio
import os
import unittest
from unittest.mock import patch

from request_limits import (
    DEFAULT_MAX_REQUEST_BYTES,
    ExportRateLimiter,
    RequestLimitConfigurationError,
    RequestLimitSettings,
    RequestLimitsMiddleware,
)


class _ASGIHarness:
    def __init__(self, *, client=("198.51.100.7", 4321)):
        self.client = client
        self.calls = 0
        self.received = []

    async def app(self, scope, receive, send):
        self.calls += 1
        chunks = []
        while True:
            message = await receive()
            if message["type"] == "http.disconnect":
                return
            chunks.append(message.get("body", b""))
            if not message.get("more_body", False):
                break
        self.received.append(b"".join(chunks))
        await send({
            "type": "http.response.start",
            "status": 204,
            "headers": [],
        })
        await send({
            "type": "http.response.body",
            "body": b"",
            "more_body": False,
        })

    async def run(self, messages, *, path="/api/icons", method="POST", headers=(), client=None, middleware=None):
        queue = list(messages)

        async def receive():
            if queue:
                return queue.pop(0)
            return {"type": "http.request", "body": b"", "more_body": False}

        sent = []

        async def send(message):
            sent.append(message)

        scope = {
            "type": "http",
            "method": method,
            "path": path,
            "headers": list(headers),
            "client": self.client if client is None else client,
        }
        app = middleware or RequestLimitsMiddleware(self.app)
        await app(scope, receive, send)
        return sent


class RequestBodyLimitTests(unittest.IsolatedAsyncioTestCase):
    async def test_chunked_oversize_never_reaches_downstream(self):
        harness = _ASGIHarness()
        middleware = RequestLimitsMiddleware(harness.app, max_request_bytes=5, export_rate_per_minute=None)
        sent = await harness.run(
            [
                {"type": "http.request", "body": b"123", "more_body": True},
                {"type": "http.request", "body": b"456", "more_body": True},
            ],
            middleware=middleware,
        )
        self.assertEqual(harness.calls, 0)
        self.assertEqual(sent[0]["status"], 413)
        self.assertEqual(sent[1]["body"], b'{"detail":"Request body is too large."}')

    async def test_missing_content_length_is_still_bounded(self):
        harness = _ASGIHarness()
        middleware = RequestLimitsMiddleware(harness.app, max_request_bytes=5, export_rate_per_minute=None)
        sent = await harness.run(
            [{"type": "http.request", "body": b"123456", "more_body": False}],
            middleware=middleware,
        )
        self.assertEqual(harness.calls, 0)
        self.assertEqual(sent[0]["status"], 413)

    async def test_good_multipart_body_is_replayed_as_one_complete_message(self):
        harness = _ASGIHarness()
        body = b"--boundary\r\nfield data\r\n--boundary--\r\n"
        middleware = RequestLimitsMiddleware(harness.app, max_request_bytes=len(body))
        sent = await harness.run(
            [
                {"type": "http.request", "body": body[:7], "more_body": True},
                {"type": "http.request", "body": body[7:], "more_body": False},
            ],
            headers=[
                (b"content-type", b"multipart/form-data; boundary=boundary"),
                (b"content-length", str(len(body)).encode()),
            ],
            middleware=middleware,
        )
        self.assertEqual(harness.calls, 1)
        self.assertEqual(harness.received, [body])
        self.assertEqual(sent[0]["status"], 204)

    async def test_declared_oversize_is_rejected_before_receive(self):
        harness = _ASGIHarness()
        middleware = RequestLimitsMiddleware(harness.app, max_request_bytes=5, export_rate_per_minute=None)
        sent = await harness.run(
            [{"type": "http.request", "body": b"should not be read", "more_body": False}],
            headers=[(b"content-length", b"6")],
            middleware=middleware,
        )
        self.assertEqual(harness.calls, 0)
        self.assertEqual(sent[0]["status"], 413)

    async def test_negative_and_malformed_content_length_are_400(self):
        for value in (b"-1", b"+1", b"abc", b"", b"9" * 5000):
            with self.subTest(value=value):
                harness = _ASGIHarness()
                middleware = RequestLimitsMiddleware(harness.app, export_rate_per_minute=None)
                sent = await harness.run(
                    [{"type": "http.request", "body": b"", "more_body": False}],
                    headers=[(b"content-length", value)],
                    middleware=middleware,
                )
                self.assertEqual(harness.calls, 0)
                self.assertEqual(sent[0]["status"], 400)

    async def test_declared_length_mismatch_is_400(self):
        harness = _ASGIHarness()
        middleware = RequestLimitsMiddleware(harness.app, export_rate_per_minute=None)
        sent = await harness.run(
            [{"type": "http.request", "body": b"123", "more_body": False}],
            headers=[(b"content-length", b"4")],
            middleware=middleware,
        )
        self.assertEqual(harness.calls, 0)
        self.assertEqual(sent[0]["status"], 400)

    async def test_disconnect_never_reaches_downstream_or_writes_response(self):
        harness = _ASGIHarness()
        middleware = RequestLimitsMiddleware(harness.app, export_rate_per_minute=None)
        sent = await harness.run(
            [
                {"type": "http.request", "body": b"partial", "more_body": True},
                {"type": "http.disconnect"},
            ],
            middleware=middleware,
        )
        self.assertEqual(harness.calls, 0)
        self.assertEqual(sent, [])

    async def test_non_export_get_is_not_rate_limited(self):
        harness = _ASGIHarness()
        limiter = ExportRateLimiter(rate_per_minute=1, burst=1, max_keys=4)
        middleware = RequestLimitsMiddleware(harness.app, limiter=limiter)
        for _ in range(3):
            sent = await harness.run(
                [{"type": "http.request", "body": b"", "more_body": False}],
                path="/api/icons",
                method="GET",
                middleware=middleware,
            )
            self.assertEqual(sent[0]["status"], 204)
        self.assertEqual(harness.calls, 3)

    async def test_downstream_post_body_disconnect_uses_original_receive(self):
        events = []

        async def listener_app(scope, receive, send):
            events.append(await receive())
            events.append(await asyncio.wait_for(receive(), timeout=0.1))

        middleware = RequestLimitsMiddleware(listener_app, export_rate_per_minute=None)
        queue = [
            {"type": "http.request", "body": b"complete", "more_body": False},
            {"type": "http.disconnect"},
        ]

        async def receive():
            return queue.pop(0)

        sent = []

        async def send(message):
            sent.append(message)

        await middleware(
            {
                "type": "http",
                "method": "POST",
                "path": "/api/other",
                "headers": [],
                "client": ("198.51.100.7", 4321),
            },
            receive,
            send,
        )
        self.assertEqual(events[0]["type"], "http.request")
        self.assertEqual(events[0]["body"], b"complete")
        self.assertEqual(events[1]["type"], "http.disconnect")
        self.assertEqual(sent, [])


class ExportRateLimiterTests(unittest.TestCase):
    def test_export_paths_are_rate_limited_with_retry_after(self):
        now = [100.0]
        limiter = ExportRateLimiter(rate_per_minute=60, burst=1, max_keys=4, clock=lambda: now[0])
        harness = _ASGIHarness()
        middleware = RequestLimitsMiddleware(harness.app, limiter=limiter)

        async def run(path="/api/export_step", client=("198.51.100.7", 1000), headers=()):
            return await harness.run(
                [{"type": "http.request", "body": b"", "more_body": False}],
                path=path,
                method="POST",
                client=client,
                headers=headers,
                middleware=middleware,
            )

        first = asyncio.run(run())
        second = asyncio.run(run())
        self.assertEqual(first[0]["status"], 204)
        self.assertEqual(second[0]["status"], 429)
        self.assertEqual(dict(second[0]["headers"])[b"retry-after"], b"1")
        self.assertEqual(harness.calls, 1)
        now[0] += 1.0
        self.assertEqual(asyncio.run(run())[0]["status"], 204)

    def test_forwarded_headers_do_not_change_direct_peer_bucket(self):
        limiter = ExportRateLimiter(rate_per_minute=60, burst=1, max_keys=4)
        harness = _ASGIHarness()
        middleware = RequestLimitsMiddleware(harness.app, limiter=limiter)

        async def run(forwarded):
            return await harness.run(
                [{"type": "http.request", "body": b"", "more_body": False}],
                path="/api/export_3mf",
                method="POST",
                headers=[(b"x-forwarded-for", forwarded)],
                middleware=middleware,
            )

        first = asyncio.run(run(b"203.0.113.10"))
        second = asyncio.run(run(b"203.0.113.11"))
        self.assertEqual(first[0]["status"], 204)
        self.assertEqual(second[0]["status"], 429)
        self.assertEqual(limiter.bucket_count, 1)

    def test_bucket_count_is_bounded_by_lru_eviction(self):
        limiter = ExportRateLimiter(rate_per_minute=60, burst=1, max_keys=2)
        self.assertIsNone(limiter.admit("one"))
        self.assertIsNone(limiter.admit("two"))
        self.assertIsNone(limiter.admit("three"))
        self.assertEqual(limiter.bucket_count, 2)
        self.assertIsNone(limiter.admit("one"))
        self.assertEqual(limiter.bucket_count, 2)

    def test_disabled_limiter_has_no_buckets(self):
        limiter = ExportRateLimiter(rate_per_minute=None, burst=1, max_keys=1)
        for peer in ("one", "two", "three"):
            self.assertIsNone(limiter.admit(peer))
        self.assertFalse(limiter.enabled)
        self.assertEqual(limiter.bucket_count, 0)


class RequestLimitSettingsTests(unittest.TestCase):
    def test_defaults_and_explicit_disable(self):
        with patch.dict(os.environ, {}, clear=True):
            settings = RequestLimitSettings.from_env()
        self.assertEqual(settings.max_request_bytes, DEFAULT_MAX_REQUEST_BYTES)
        self.assertEqual(settings.export_rate_per_minute, 12.0)
        with patch.dict(os.environ, {"INFINITYGRID_EXPORT_RATE_PER_MINUTE": "off"}, clear=True):
            settings = RequestLimitSettings.from_env()
        self.assertIsNone(settings.export_rate_per_minute)
        with patch.dict(
            os.environ,
            {
                "INFINITYGRID_EXPORT_RATE_PER_MINUTE": "disabled",
                "INFINITYGRID_EXPORT_BURST": "not-used",
            },
            clear=True,
        ):
            settings = RequestLimitSettings.from_env()
        self.assertIsNone(settings.export_rate_per_minute)

    def test_invalid_positive_configuration_fails_closed(self):
        with patch.dict(os.environ, {"INFINITYGRID_MAX_REQUEST_BYTES": "-1"}, clear=True):
            with self.assertRaises(RequestLimitConfigurationError):
                RequestLimitSettings.from_env()
        with patch.dict(os.environ, {"INFINITYGRID_EXPORT_RATE_PER_MINUTE": "wat"}, clear=True):
            with self.assertRaises(RequestLimitConfigurationError):
                RequestLimitSettings.from_env()


if __name__ == "__main__":
    unittest.main()
