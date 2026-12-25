"""Who is asking, how often they may, and how much they may send.

``RequestLimitsMiddleware`` reads a request body into bounded memory before the
application sees any of it. ``RateLimiter`` is a token bucket held in memory, so
its counts belong to this one process.

``INFINITYGRID_CLIENT_IP_HEADER``
    The header in which a trusted reverse proxy reports the visitor's address,
    such as ``CF-Connecting-IP``. Unset by default. It is used for rate limits
    only. Set it only if visitors cannot reach the app directly, because they
    could otherwise invent addresses.
"""

from __future__ import annotations

import asyncio
import hashlib
import ipaddress
import json
import math
import os
import re
import secrets
import threading
import time
from collections import OrderedDict
from dataclasses import dataclass
from typing import Any, Awaitable, Callable, Iterable, Mapping, MutableMapping


# Request bodies in bytes, for the paths that need more than the last one.
ROUTE_BODY_LIMITS = {
    "/api/community/icons": 320 * 1024,
    "/api/community/sets": 1024 * 1024,
    "/api/sync": 2 * 1024 * 1024,
}
OTHER_BODY_LIMIT = 8 * 1024
# A body has these seconds, and more as it arrives at this speed at least.
BODY_SECONDS = 10.0
BODY_BYTES_PER_SECOND = 32 * 1024
# How many one visitor may send at a time, and how much of all large ones may be in
# memory. Counting what has arrived means that nobody blocks others by stalling.
MAX_VISITOR_BODIES = 4
MAX_ARRIVING_BYTES = 16 * 1024 * 1024
# JSON costs memory per value rather than per byte: 2 MB of "{}," took ten
# concurrent requests past 1 GB. A 2 MB collection of ordinary labels holds
# about 120,000 of "{", "[" and "," outside strings, so this is twice that.
MAX_JSON_STRUCTURE = 250_000
# Only one body above this size is parsed and handled at a time.
LARGE_BODY_BYTES = 64 * 1024
LARGE_BODY_WAIT_SECONDS = 5.0
VISITOR_LARGE_PER_MINUTE = 30
VISITOR_KEYS = 4096
# The scope entry that says a request came through the owner door (server.py).
OWNER = "infinitygrid.owner"

_HEADER_NAME = re.compile(r"[A-Za-z0-9-]{1,64}")
_JSON_STRING = re.compile(rb'"(?:[^"\\]++|\\.)*+"?', re.DOTALL)
_DECIMAL_BYTES = re.compile(rb"[0-9]{1,18}")
# Per process, so that stored client keys cannot be matched to addresses later.
_CLIENT_SALT = secrets.token_bytes(16)
_LOCAL_NETWORKS = tuple(map(ipaddress.ip_network, (
    "127.0.0.0/8", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "169.254.0.0/16",
    "::1/128", "fc00::/7", "fe80::/10")))

Scope = MutableMapping[str, Any]
Message = MutableMapping[str, Any]
Receive = Callable[[], Awaitable[Message]]
Send = Callable[[Message], Awaitable[None]]
ASGIApp = Callable[[Scope, Receive, Send], Awaitable[None]]


# --- Settings -----------------------------------------------------------------

def positive_int(name: str, default: int) -> int:
    value = os.environ.get(name, "").strip() or str(default)
    if not value.isdecimal() or len(value) > 9 or int(value) <= 0:
        raise ValueError(f"{name} must be a whole number above 0")
    return int(value)


def client_ip_header() -> str:
    value = os.environ.get("INFINITYGRID_CLIENT_IP_HEADER", "").strip()
    if value and not _HEADER_NAME.fullmatch(value):
        raise ValueError("INFINITYGRID_CLIENT_IP_HEADER must be a header name")
    return value.lower()


# --- Who is asking ------------------------------------------------------------

def is_local_address(text: str) -> bool:
    """Loopback, private or link-local: nobody on the internet has such an address."""
    try:
        address = ipaddress.ip_address(text)
    except ValueError:
        return False
    address = getattr(address, "ipv4_mapped", None) or address
    return any(address in network for network in _LOCAL_NETWORKS)


def _header_values(headers: Iterable[tuple[bytes, bytes]], name: bytes) -> list[bytes]:
    return [value.strip() for key, value in headers if key.lower() == name]


def client_key(scope: Mapping[str, Any], header: str) -> str | None:
    """A salted hash of the visitor's address, or None for who has no limit of their own.

    That is the owner, and everybody when no header is set: behind a proxy they
    would all look like one visitor. The last entry of the header is used, the one
    added by the nearest proxy. Anybody can have a whole IPv6 /48, so it is one visitor.
    """
    if not header or scope.get(OWNER):
        return None
    address = str((scope.get("client") or ("unknown",))[0])
    values = _header_values(scope.get("headers", ()), header.lower().encode("ascii"))
    if values:
        try:
            parsed = ipaddress.ip_address(values[-1].split(b",")[-1].strip().decode("ascii"))
        except (UnicodeDecodeError, ValueError):
            pass
        else:
            if parsed.version == 6:
                parsed = ipaddress.ip_network((parsed, 48), strict=False).network_address
            address = str(parsed)
    return hashlib.sha256(_CLIENT_SALT + address.encode("utf-8")).hexdigest()


# --- How often ----------------------------------------------------------------

@dataclass
class _Bucket:
    tokens: float
    updated_at: float


class RateLimiter:
    """Token buckets by key; the least recently used one goes at ``max_keys``."""

    def __init__(self, rate_per_minute: float, burst: int, max_keys: int = 1,
                 *, clock: Callable[[], float] = time.monotonic) -> None:
        self.rate_per_second = rate_per_minute / 60.0
        self.burst = burst
        self.max_keys = max_keys
        self._clock = clock
        self._lock = threading.Lock()
        self._buckets: OrderedDict[str, _Bucket] = OrderedDict()

    def admit(self, key: str) -> int | None:
        """Take one token; when there is none, return the seconds to wait."""
        with self._lock:
            now = self._clock()
            bucket = self._buckets.get(key)
            if bucket is None:
                while len(self._buckets) >= self.max_keys:
                    self._buckets.popitem(last=False)
                bucket = self._buckets[key] = _Bucket(tokens=float(self.burst), updated_at=now)
            else:
                elapsed = max(0.0, now - bucket.updated_at)
                bucket.tokens = min(float(self.burst), bucket.tokens + elapsed * self.rate_per_second)
                bucket.updated_at = now
                self._buckets.move_to_end(key)
            if bucket.tokens >= 1.0:
                bucket.tokens -= 1.0
                return None
            return max(1, math.ceil((1.0 - bucket.tokens) / self.rate_per_second))


class DailyLimiter:
    """So many for each key and UTC day; the oldest key goes at ``max_keys``."""

    def __init__(self, per_day: int, max_keys: int) -> None:
        self.per_day = per_day
        self.max_keys = max_keys
        self._lock = threading.Lock()
        self._day = 0
        self._used: OrderedDict[str, int] = OrderedDict()

    def admit(self, key: str) -> int | None:
        """Count one; when the day's share is used up, return the seconds to wait."""
        with self._lock:
            now = int(time.time())
            if now // 86400 != self._day:
                self._day = now // 86400
                self._used.clear()
            used = self._used.get(key, 0)
            if used >= self.per_day:
                return 86400 - now % 86400
            if not used and len(self._used) >= self.max_keys:
                self._used.popitem(last=False)
            self._used[key] = used + 1
            return None


# --- How much -----------------------------------------------------------------

def _declared_length(headers: Iterable[tuple[bytes, bytes]]) -> tuple[int | None, bool]:
    """The Content-Length, and whether the header makes sense."""
    items = {item.strip() for value in _header_values(headers, b"content-length") for item in value.split(b",")}
    if not items:
        return None, True
    if len(items) > 1 or not _DECIMAL_BYTES.fullmatch(next(iter(items))):
        return None, False
    return int(items.pop()), True


def _json_structure(body: bytes) -> int:
    """Count ``{``, ``[`` and ``,`` outside strings, without parsing."""
    def count(data):
        return data.count(b"{") + data.count(b"[") + data.count(b",")

    total = count(body)
    # Strings (icon outlines are full of commas) only matter when it is close.
    return total if total <= MAX_JSON_STRUCTURE else count(_JSON_STRING.sub(b"", body))


class _Rejected(Exception):
    def __init__(self, status: int, detail: str, retry_after: int | None = None) -> None:
        self.status, self.detail, self.retry_after = status, detail, retry_after


def _busy() -> _Rejected:
    return _Rejected(503, "The server is busy. Please try again in a moment.", 2)


async def send_json(send: Send, status: int, detail: str, headers: Iterable[tuple[bytes, bytes]] = ()) -> None:
    """A complete answer from outside the application."""
    body = json.dumps({"detail": detail}).encode("ascii")
    await send({"type": "http.response.start", "status": status, "headers": [
        (b"content-type", b"application/json"), (b"content-length", str(len(body)).encode("ascii")), *headers]})
    await send({"type": "http.response.body", "body": body})


class _LargeBodySlot:
    """The one place for a large body. ``release`` may be called more than once."""

    # A flag rather than an asyncio primitive: those are tied to one loop.
    busy = False

    async def take(self) -> Callable[[], None]:
        deadline = time.monotonic() + LARGE_BODY_WAIT_SECONDS
        while self.busy:
            if time.monotonic() >= deadline:
                raise _busy()
            await asyncio.sleep(0.02)
        self.busy = holding = True

        def release() -> None:
            nonlocal holding
            if holding:
                holding = self.busy = False

        return release


class RequestLimitsMiddleware:
    """Read and check a whole request body before the application sees it."""

    def __init__(self, app: ASGIApp, client_ip_header: str = "") -> None:
        self.app = app
        self.client_ip_header = client_ip_header
        self._arriving: dict[int, tuple[str | None, bytearray]] = {}
        self._large = _LargeBodySlot()
        self._large_limiter = RateLimiter(VISITOR_LARGE_PER_MINUTE, VISITOR_LARGE_PER_MINUTE, VISITOR_KEYS)

    def _arriving_large(self) -> int:
        return sum(len(body) for _, body in self._arriving.values() if len(body) > LARGE_BODY_BYTES)

    async def _read(self, scope: Scope, receive: Receive, body: bytearray, limit: int) -> bool:
        """Fill ``body``. False means that the visitor has gone."""
        started = time.monotonic()
        more = True
        while more:
            deadline = started + BODY_SECONDS + len(body) / BODY_BYTES_PER_SECOND
            try:
                message = await asyncio.wait_for(receive(), max(0.0, deadline - time.monotonic()))
            except asyncio.TimeoutError:
                raise _Rejected(408, "The upload took too long.") from None
            if message["type"] != "http.request":
                return False
            body += message.get("body", b"")
            if len(body) > limit:
                raise _Rejected(413, "The request is too large.")
            # Strangers never keep the owner from sending.
            if len(body) > LARGE_BODY_BYTES and not scope.get(OWNER) and self._arriving_large() > MAX_ARRIVING_BYTES:
                raise _busy()
            more = message.get("more_body", False)
        return True

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        limit = ROUTE_BODY_LIMITS.get(scope["path"].rstrip("/"), OTHER_BODY_LIMIT)
        length, valid = _declared_length(scope["headers"])
        release: Callable[[], None] | None = None

        try:
            if not valid:
                raise _Rejected(400, "Malformed Content-Length header.")
            if length is not None and length > limit:
                raise _Rejected(413, "The request is too large.")
            if not length and not _header_values(scope["headers"], b"transfer-encoding"):
                await self.app(scope, receive, send)  # no body
                return
            visitor = client_key(scope, self.client_ip_header)
            if visitor and sum(other == visitor for other, _ in self._arriving.values()) >= MAX_VISITOR_BODIES:
                raise _Rejected(429, "You are sending too much at once. Please try again in a moment.", 2)
            arriving = bytearray()
            self._arriving[id(arriving)] = visitor, arriving
            try:
                if not await self._read(scope, receive, arriving, limit):
                    return
                if length is not None and length != len(arriving):
                    raise _Rejected(400, "Content-Length does not match the request body.")
                if len(arriving) > LARGE_BODY_BYTES:
                    if visitor and (wait := self._large_limiter.admit(visitor)):
                        raise _Rejected(429, "You are sending a lot. Please try again in a moment.", wait)
                    release = await self._large.take()
            finally:
                del self._arriving[id(arriving)]
            body: bytes | None = bytes(arriving)
            del arriving
            # A NUL means UTF-16 or UTF-32, which would hide the structure.
            if b"\x00" in body:
                raise _Rejected(400, "JSON must be UTF-8.")
            if _json_structure(body) > MAX_JSON_STRUCTURE:
                raise _Rejected(413, "The request has too many items.")

            async def replay() -> Message:
                nonlocal body
                if body is None:
                    # Later calls wait for the visitor to disconnect.
                    return await receive()
                message = {"type": "http.request", "body": body, "more_body": False}
                body = None
                return message

            async def release_and_send(message: Message) -> None:
                # A client that reads slowly must not keep others waiting.
                if release is not None:
                    release()
                await send(message)

            await self.app(scope, replay, release_and_send)
        except _Rejected as problem:
            # The rest of the body is not wanted, so the connection ends here.
            headers = [(b"connection", b"close")]
            if problem.retry_after is not None:
                headers.append((b"retry-after", str(problem.retry_after).encode("ascii")))
            await send_json(send, problem.status, problem.detail, headers)
        finally:
            if release is not None:
                release()
