"""Shared community icons and label sets, plus private device sync.

There are no accounts, keys or passwords. Everybody may add something; only the
owner may approve, change or delete, and the owner is whoever comes through the
owner door (see server.py). Sync collections are reached only through a secret
code, of which a hash is stored.

A reverse proxy presents every visitor with one peer address, so the abuse
limits are global unless the operator names the header carrying the visitor's
address. Those addresses are then kept only as salted hashes in memory.

Environment:
``INFINITYGRID_DATA_DIR``          database folder (default ``<repo>/data``)
``INFINITYGRID_PUBLISHING``        ``review`` (default), ``open`` or ``off``
``INFINITYGRID_DATA_MAX_MB``       database size budget (default 256); device
                                   sync gets at most half of it
``INFINITYGRID_PUBLISH_PER_HOUR``  publishing budget of the site (default 60)
``INFINITYGRID_CLIENT_IP_HEADER``  enables per-visitor limits (default unset)

Backups: ``python community.py backup <file>`` and ``python community.py
restore <file>``. Restore only this way: it checks every shared item again, and
it gives each synced collection a new epoch, so that devices merge instead of
deleting each other's newer labels.
"""

from __future__ import annotations

import asyncio
import gzip
import hashlib
import json
import logging
import math
import os
import re
import secrets
import sqlite3
import sys
import threading
import time
import unicodedata
import zlib
from collections import Counter
from contextlib import closing, contextmanager
from dataclasses import dataclass
from itertools import chain
from pathlib import Path
from typing import Annotated, Any, Iterable, Iterator, Literal

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request
from fastapi.responses import JSONResponse, Response, StreamingResponse
from fastapi.routing import APIRoute
from pydantic import BaseModel, ConfigDict, Field

from request_limits import OWNER, DailyLimiter, RateLimiter, client_ip_header, client_key, positive_int

logger = logging.getLogger(__name__)

MODES = ("review", "open", "off")
LICENSE = "CC0-1.0"
MAX_ITEMS = 5000
MAX_PENDING = 200
MAX_PENDING_BYTES = 20 * 1024 * 1024
MAX_SET_LABELS = 100
MAX_SET_ICONS = 30
MAX_SYNC_COLLECTIONS = 2000
MAX_SYNC_STORED_BYTES = 512 * 1024
MAX_TAGS = 20
MAX_REPORT_REASONS = 5
REVIEW_PAGE = 20
SYNC_EXPIRY_SECONDS = 400 * 86400
# New collections leave the rest of the room to those that exist.
NEW_SYNC_SHARE = 0.75
# Bump together with a migration step in _migrate.
SCHEMA_VERSION = 3
PUBLISH_BURST = 20
REPORTS_PER_HOUR = 30
NEW_COLLECTIONS_PER_HOUR = 60
NEW_COLLECTIONS_BURST = 20
SYNC_UPDATES_PER_MINUTE = 600
COLLECTION_UPDATES_PER_MINUTE = 30
COLLECTION_READS_PER_MINUTE = 30
CLIENT_PUBLISHES_PER_HOUR = 10
CLIENT_PUBLISHES_PER_DAY = 20
CLIENT_REPORTS_PER_HOUR = 10
CLIENT_COLLECTIONS_PER_HOUR = 5
CLIENT_COLLECTIONS_PER_DAY = 10
LIMITER_KEYS = 4096
# Big answers are sent in pieces, to a few visitors at a time.
PIECE_BYTES = 32 * 1024
MAX_BIG_ANSWERS = 24
MAX_VISITOR_BIG_ANSWERS = 3
BIG_ANSWER_SECONDS = 60.0
MIN_PATH_AREA = 4.0
MAX_COLORS = 4
# A colored dot may be small: the outline below it is what makes the icon visible.
MIN_COLOR_AREA = 0.1
# How far a colored area may reach beyond the outline, for rounding.
COLOR_MARGIN = 1.0
REOPEN_SECONDS = 30
MAX_PATH_CHARS = 60_000
MAX_PATH_SEGMENTS = 6000
MAX_LABEL_BYTES = 8 * 1024
DROPPED_LABEL_KEYS = frozenset({"preview", "previewVersion", "id", "createdAt", "updatedAt"})
# The same lists and ranges as in assets/js/label.js: the page refuses the rest.
SIZES = ("0.3u", "0.5u", "1u", "2u", "3u", "custom")
LABEL_SHAPES = ("classic", "cullenect", "pred", "plain")
CUSTOM_WIDTH = (8, 200)
CUSTOM_HEIGHT = (6, 60)
PERCENT = (10, 100)
MAX_COPIES = 99
MAX_SECTIONS = 3
MAX_TEXT_UNITS = 500
ICONS_SHOWN = {"0": 0, "1": 1, "1t": 1, "2h": 2, "2v": 2, "2t": 2}
TEXTS_SHOWN = {"0": 0, "1": 1, "2": 2, "2c": 2}
# Characters that draw nothing: joiners, fillers, the blank braille cell, and
# selectors between variants of a character.
_INVISIBLE = re.compile("[\u034f\u115f\u1160\u17b4\u17b5\u180b-\u180f\u2065\u2800\u3164\uffa0\ufe00-\ufe0f"
                        "\ufff0-\ufff8\U000e0080-\U000e0fff]")
MAX_MARKS = 2
_COLOR = re.compile(r"#[0-9a-fA-F]{3,8}|[a-zA-Z]{1,20}")
_ICON_COLOR = re.compile(r"#[0-9a-f]{6}")
_LABEL_ICON = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,150}\.svg", re.IGNORECASE)

_ID = re.compile(r"[0-9a-f]{16}")
_ICON_FILE = re.compile(r"community_([0-9a-f]{16})\.svg")
_SET_ICON_FILE = re.compile(r"my_[a-z0-9]{6,40}\.svg")
_OWN_ICON = re.compile("my_", re.IGNORECASE)
_LABEL_KEY = re.compile(r"[A-Za-z][A-Za-z0-9_]{0,39}")
_SYNC_CODE = re.compile(r"[A-Z2-7]{32}")
# Every alternative starts differently and repeats only one class, so matching
# token by token is linear in the path length.
_PATH_TOKEN = re.compile(
    r"(?P<command>[MLHVCQZ])"
    r"|(?P<number>[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?)"
    r"|(?P<comma>,)|(?P<space>[ \t\r\n]+)"
)
_ARGUMENTS = {"M": 2, "L": 2, "H": 1, "V": 1, "C": 6, "Q": 4, "Z": 0}
_SURROGATE = re.compile("[\\ud800-\\udfff]")
_CONTROL = re.compile("[\\x00-\\x1f\\x7f-\\x9f]")
SYNC_FULL = "This site has no room for more synced labels right now. Your labels stay safe on this device."
_BAD_PATH = "The icon path is not valid. Use closed shapes drawn with M L H V C Q Z inside the 100 by 100 box."

_SCHEMA = """
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
-- Large columns come last so that reading the others never loads them.
CREATE TABLE IF NOT EXISTS items (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, status TEXT NOT NULL,
    name TEXT NOT NULL, grp TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
    tags TEXT NOT NULL DEFAULT '[]', colors TEXT NOT NULL DEFAULT '[]', count INTEGER NOT NULL DEFAULT 0,
    icon_count INTEGER NOT NULL DEFAULT 0, reports INTEGER NOT NULL DEFAULT 0,
    reasons TEXT NOT NULL DEFAULT '[]', size INTEGER NOT NULL,
    created_at INTEGER NOT NULL, path TEXT, data TEXT);
-- path: an icon's outline. data: its colored areas, or the labels of a set.
CREATE INDEX IF NOT EXISTS items_status ON items (status, created_at);
CREATE INDEX IF NOT EXISTS items_group ON items (grp, status);
CREATE INDEX IF NOT EXISTS items_path ON items (path);
CREATE TABLE IF NOT EXISTS sync (
    code_hash TEXT PRIMARY KEY, epoch TEXT NOT NULL, revision INTEGER NOT NULL,
    created_at INTEGER NOT NULL, used_at INTEGER NOT NULL, size INTEGER NOT NULL,
    data BLOB NOT NULL);
-- Answers of the AI (words.py), so that asking again is free.
CREATE TABLE IF NOT EXISTS words (key TEXT PRIMARY KEY, words TEXT NOT NULL)
"""
_V2_COLUMNS = ("id, kind, status, name, grp, description, tags, count, icon_count, reports, reasons, size,"
               " created_at, path, data")


def _sha256(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def _dumps(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":"))


def _invalid(detail: str) -> HTTPException:
    return HTTPException(status_code=422, detail=detail)


@contextmanager
def _transaction(db):
    """All or nothing, and nobody else writes meanwhile."""
    db.execute("BEGIN IMMEDIATE")
    try:
        yield db
        db.execute("COMMIT")
    finally:
        if db.in_transaction:
            db.execute("ROLLBACK")


def _migrate(db, recheck: bool = False) -> int:
    """Create the tables, or bring those of version 2 up to date.

    Items from an old or restored database are checked like new ones. The answer
    is how many of them had to be left out."""
    with _transaction(db):
        version = db.execute("PRAGMA user_version").fetchone()[0]
        if version not in {0, 2, SCHEMA_VERSION}:
            raise sqlite3.DatabaseError("the database was written by another version")
        if version == 2:
            db.execute("ALTER TABLE items RENAME TO items_v2")
            for index in ("items_status", "items_group", "items_path"):
                db.execute(f"DROP INDEX {index}")
        if version != SCHEMA_VERSION:
            for statement in _SCHEMA.split(";"):
                db.execute(statement)
            db.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")
        if version == 2:
            db.execute(f"INSERT INTO items ({_V2_COLUMNS}) SELECT {_V2_COLUMNS} FROM items_v2"
                       " WHERE status IN ('pending', 'approved') ORDER BY rowid")
            db.execute("DROP TABLE items_v2")
        return _drop_bad_items(db) if recheck or version == 2 else 0


def is_owner(request: Request) -> bool:
    return request.scope.get(OWNER) is True


@dataclass(frozen=True)
class CommunitySettings:
    directory: Path
    publishing: str = "review"
    data_max_mb: int = 256
    publish_per_hour: int = 60
    client_ip_header: str = ""

    @classmethod
    def from_env(cls, default_directory: Path) -> "CommunitySettings":
        publishing = os.environ.get("INFINITYGRID_PUBLISHING", "review").strip().lower()
        if publishing not in MODES:
            raise ValueError("INFINITYGRID_PUBLISHING must be review, open or off")
        return cls(
            directory=Path(os.environ.get("INFINITYGRID_DATA_DIR", "").strip() or default_directory),
            publishing=publishing,
            data_max_mb=positive_int("INFINITYGRID_DATA_MAX_MB", 256),
            publish_per_hour=positive_int("INFINITYGRID_PUBLISH_PER_HOUR", 60),
            client_ip_header=client_ip_header(),
        )


class Store:
    """SQLite storage and the process-wide limits that guard it."""

    def __init__(self, directory: Path, settings: CommunitySettings, *, clock=time.monotonic):
        self.directory = Path(directory)
        self.path = self.directory / "infinitygrid.db"
        self.settings = settings
        self.max_bytes = settings.data_max_mb * 1024 * 1024
        self._clock = clock
        self._lock = threading.Lock()

        def hourly(per_hour: float, burst: int, keys: int = 1) -> RateLimiter:
            return RateLimiter(per_hour / 60.0, burst, keys, clock=clock)

        self.publish_limiter = hourly(settings.publish_per_hour, PUBLISH_BURST)
        self.report_limiter = hourly(REPORTS_PER_HOUR, REPORTS_PER_HOUR)
        self.create_limiter = hourly(NEW_COLLECTIONS_PER_HOUR, NEW_COLLECTIONS_BURST)
        self.sync_limiter = hourly(SYNC_UPDATES_PER_MINUTE * 60, SYNC_UPDATES_PER_MINUTE)
        self.collection_limiter = hourly(
            COLLECTION_UPDATES_PER_MINUTE * 60, COLLECTION_UPDATES_PER_MINUTE, LIMITER_KEYS)
        self.read_limiter = hourly(COLLECTION_READS_PER_MINUTE * 60, COLLECTION_READS_PER_MINUTE, LIMITER_KEYS)
        self.client_publish_limiter = hourly(CLIENT_PUBLISHES_PER_HOUR, CLIENT_PUBLISHES_PER_HOUR, LIMITER_KEYS)
        self.client_report_limiter = hourly(CLIENT_REPORTS_PER_HOUR, CLIENT_REPORTS_PER_HOUR, LIMITER_KEYS)
        self.client_create_limiter = hourly(CLIENT_COLLECTIONS_PER_HOUR, CLIENT_COLLECTIONS_PER_HOUR, LIMITER_KEYS)
        self.client_publish_day = DailyLimiter(CLIENT_PUBLISHES_PER_DAY, LIMITER_KEYS)
        self.client_create_day = DailyLimiter(CLIENT_COLLECTIONS_PER_DAY, LIMITER_KEYS)
        # Only the event loop counts these.
        self.big_answers: Counter[str | None] = Counter()
        self._list_lock = threading.Lock()
        self._lists: dict[tuple, bytes] = {}
        self.available = False
        self._open_lock = threading.Lock()
        self._retry_at = 0.0
        self.ready()

    def ready(self) -> bool:
        """Open the database, retrying later if it is locked or unwritable now."""
        if not self.available and self._clock() >= self._retry_at:
            with self._open_lock:
                if not self.available and self._clock() >= self._retry_at:
                    try:
                        self._open()
                        self.available = True
                    except (OSError, sqlite3.Error, UnicodeError) as exc:
                        self._retry_at = self._clock() + REOPEN_SECONDS
                        logger.warning("Publishing and sync are off: %s cannot be used (%s: %s)",
                                       self.directory, type(exc).__name__, exc)
        return self.available

    def _open(self) -> None:
        self.directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        with self._connect() as db:
            if left_out := _migrate(db):
                logger.warning("%d shared items were left out: they are not valid any more", left_out)
            db.execute("INSERT OR IGNORE INTO meta VALUES ('instance', ?)", (secrets.token_hex(4),))
            db.execute("INSERT OR IGNORE INTO meta VALUES ('version', '0')")
            # A real write: an existing database on a read-only volume must fail here.
            db.execute("INSERT OR REPLACE INTO meta VALUES ('opened_at', ?)", (str(int(time.time())),))

    @contextmanager
    def _connect(self):
        db = sqlite3.connect(self.path, timeout=5.0, isolation_level=None)
        try:
            db.row_factory = sqlite3.Row
            yield db
        finally:
            db.close()

    def require(self) -> None:
        if not self.ready():
            raise HTTPException(status_code=503, detail="Sharing and sync are not available on this server.")

    @contextmanager
    def read(self):
        self.require()
        try:
            with self._connect() as db:
                yield db
        except sqlite3.Error as exc:
            logger.error("Community database read failed: %s", exc)
            raise HTTPException(status_code=503, detail="Storage is temporarily unavailable.") from None

    @contextmanager
    def write(self):
        """One serialised transaction; any exception rolls it back."""
        self.require()
        try:
            with self._lock, self._connect() as db, _transaction(db):
                yield db
        except sqlite3.Error as exc:
            logger.error("Community database write failed: %s", exc)
            raise HTTPException(status_code=503, detail="Storage is temporarily unavailable.") from None

    @property
    def sync_budget(self) -> int:
        return self.max_bytes // 2

    @staticmethod
    def used_bytes(db) -> int:
        pages, free, size = (db.execute(f"PRAGMA {name}").fetchone()[0]
                             for name in ("page_count", "freelist_count", "page_size"))
        return (pages - free) * size

    def check_space(self, db) -> None:
        """Refuse new data when full. Sync never counts for more than its half."""
        if self.used_bytes(db) - max(0, self.sync_bytes(db) - self.sync_budget) > self.max_bytes:
            raise HTTPException(status_code=507, detail="The server's storage is full.")

    @staticmethod
    def sync_bytes(db) -> int:
        return db.execute("SELECT COALESCE(SUM(size), 0) FROM sync").fetchone()[0]

    def check_sync_space(self, db, added: int, *, new: bool) -> None:
        """When full, new collections are refused. Nobody's labels make room for another's."""
        if new and db.execute("SELECT COUNT(*) FROM sync").fetchone()[0] >= MAX_SYNC_COLLECTIONS:
            raise HTTPException(status_code=507, detail=SYNC_FULL)
        if self.sync_bytes(db) + added > self.sync_budget * (NEW_SYNC_SHARE if new else 1):
            raise HTTPException(status_code=507, detail=SYNC_FULL if new else "The server's sync storage is full.")
        self.check_space(db)

    def touch_sync(self, db, code_hash: str) -> None:
        """Remember that it is used. Once a day is enough."""
        now = int(time.time())
        db.execute("UPDATE sync SET used_at = ? WHERE code_hash = ? AND used_at <= ?", (now, code_hash, now - 86400))

    @staticmethod
    def take_token(limiter: RateLimiter | DailyLimiter, key: str = "global") -> None:
        retry_after = limiter.admit(key)
        if retry_after is not None:
            raise HTTPException(
                status_code=429, detail="Too many requests right now. Please try again later.",
                headers={"Retry-After": str(retry_after)},
            )

    def visitor(self, request: Request) -> str | None:
        return client_key(request.scope, self.settings.client_ip_header)

    def take_visitor(self, request: Request, *limiters: RateLimiter | DailyLimiter) -> None:
        """The visitor's own budgets, when a proxy says who they are. The owner has none."""
        if visitor := self.visitor(request):
            for limiter in limiters:
                self.take_token(limiter, visitor)

    def take_shared(self, request: Request, limiter: RateLimiter, *per_visitor: RateLimiter | DailyLimiter) -> None:
        """A visitor who is over their own limit costs nobody else a token."""
        self.take_visitor(request, *per_visitor)
        if not is_owner(request):
            self.take_token(limiter)

    @staticmethod
    def bump_version(db) -> None:
        db.execute("UPDATE meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'version'")

    def packed_list(self, owner: bool, words: bool) -> bytes:
        """The library as gzipped JSON, made once for each version of it."""
        with self._list_lock, self.read() as db:
            # One read transaction keeps the version consistent with the items.
            db.execute("BEGIN")
            meta = dict(db.execute("SELECT key, value FROM meta").fetchall())
            version = f"{meta['instance']}-{meta['version']}"
            key = version, owner, words
            if key not in self._lists:
                result = {"mode": self.settings.publishing, "sync": True, "version": version, "license": LICENSE,
                          "owner": owner, "words": words, "icons": [], "sets": []}
                for row in db.execute(
                        "SELECT id, kind, name, grp, description, count, tags, colors, created_at FROM items"
                        " WHERE status = 'approved' ORDER BY created_at DESC, rowid DESC"):
                    result[row["kind"]].append(_public(row, row["kind"]))
                self._lists = {old: packed for old, packed in self._lists.items() if old[0] == version}
                self._lists[key] = gzip.compress(_dumps(result).encode("utf-8"), 6)
            return self._lists[key]

    def icon_svg(self, filename: str) -> bytes | None:
        """The server-built document for ``community_<id>.svg``, once approved."""
        match = _ICON_FILE.fullmatch(filename)
        if match is None or not self.ready():
            return None
        with self.read() as db:
            row = db.execute("SELECT path, data FROM items WHERE id = ? AND kind = 'icons' AND status = 'approved'",
                             (match[1],)).fetchone()
        return None if row is None else _svg(row["path"], json.loads(row["data"] or "[]"))


def _svg(path: str, areas: list[dict[str, str]]) -> bytes:
    """The same text as buildIconSvg in assets/js/label.js."""
    colored = "".join(f'<path data-color="{area["color"]}" fill="{area["color"]}" fill-rule="evenodd"'
                      f' d="{area["path"]}"/>' for area in areas)
    return ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">'
            f'<path fill="#000" fill-rule="evenodd" d="{path}"/>{colored}</svg>').encode("ascii")


# --- Validation -------------------------------------------------------------

def clean_text(value: str, label: str, minimum: int, maximum: int) -> str:
    value = unicodedata.normalize("NFKC", value)
    if any(unicodedata.category(char) in {"Cc", "Cf", "Co", "Cs"} for char in value):
        raise _invalid(f"The {label} contains characters that are not allowed.")
    # Again, because a mark can meet its letter when something between them goes.
    value = " ".join(unicodedata.normalize("NFKC", _INVISIBLE.sub("", value)).split())
    if value and not any(unicodedata.category(char)[0] in "LNPS" for char in value):
        raise _invalid(f"The {label} has no visible characters.")
    if not minimum <= len(value) <= maximum:
        raise _invalid(f"The {label} must be {minimum} to {maximum} characters.")
    marks = 0
    for char in value:
        marks = marks + 1 if unicodedata.category(char) in {"Mn", "Me"} else 0
        if marks > MAX_MARKS:
            raise _invalid(f"The {label} has too many accents on one letter.")
    return value


def clean_group(value: str) -> str:
    parts = [part.strip() for part in clean_text(value, "group", 1, 200).split("/")]
    if len(parts) > 2 or not all(parts):
        raise _invalid("A group is a name, or two names separated by one slash.")
    for part in parts:
        clean_text(part, "group", 1, 200)
    group = " / ".join(parts)
    if len(group) > 60:
        raise _invalid("The group must be 1 to 60 characters.")
    return group


def _look(group: str) -> str:
    """The same for groups that people would take for one another: case and accents aside."""
    letters = unicodedata.normalize("NFKD", unicodedata.normalize("NFKC", group).casefold())
    return "".join(char for char in letters if not unicodedata.combining(char))


def clean_tags(values: list[str]) -> list[str]:
    """Lowercased search words, in the order first given."""
    if len(values) > MAX_TAGS:
        raise _invalid(f"An icon can have at most {MAX_TAGS} tags.")
    return list(dict.fromkeys(clean_text(clean_text(value, "tag", 1, 40).lower(), "tag", 1, 40)
                              for value in values))


def _format_number(value: float) -> str:
    text = f"{value:.2f}".rstrip("0").rstrip(".")
    return "0" if text == "-0" else text


def _turns(start: float, one: float, two: float, end: float) -> list[float]:
    """Where a cubic curve turns back in one direction: it reaches no further than these and its ends."""
    a, b, c = end - 3 * two + 3 * one - start, two - 2 * one + start, one - start
    if abs(a) < 1e-9:
        times = [-c / (2 * b)] if abs(b) > 1e-9 else []
    else:
        root = math.sqrt(max(0.0, b * b - a * c))
        times = [(-b - root) / a, (-b + root) / a]
    return [(1 - t) ** 3 * start + 3 * (1 - t) ** 2 * t * one + 3 * (1 - t) * t * t * two + t ** 3 * end
            for t in times if 0 < t < 1]


def canonical_path(path: str, minimum_area: float = MIN_PATH_AREA) -> tuple[str, tuple[float, ...]]:
    """Parse SVG path data strictly and rebuild it from the parsed numbers.

    Also gives the box around it: left, top, right, bottom."""
    if len(path) > MAX_PATH_CHARS:
        raise _invalid("The icon path is too long.")
    commands: list[tuple[str, list[float]]] = []
    position = 0
    previous = ""
    while position < len(path):
        match = _PATH_TOKEN.match(path, position)
        if match is None:
            raise _invalid(_BAD_PATH)
        position = match.end()
        kind = match.lastgroup
        if kind == "space":
            continue
        # A comma may only stand between two numbers.
        if (kind == "comma" and previous != "number") or (previous == "comma" and kind != "number"):
            raise _invalid(_BAD_PATH)
        previous = kind
        if kind == "command":
            commands.append((match[0], []))
        elif kind == "number":
            number = float(match[0])
            if not commands or not -20 <= number <= 120:  # also rejects infinity
                raise _invalid(_BAD_PATH)
            commands[-1][1].append(number)
    if previous == "comma" or not commands or commands[0][0] != "M":
        raise _invalid(_BAD_PATH)

    output: list[str] = []
    is_open = False
    area = 0.0
    ring: list[tuple[float, float]] = []  # control points of the open subpath
    reach: tuple[list[float], list[float]] = ([], [])  # x and y of everything drawn
    for command, numbers in commands:
        size = _ARGUMENTS[command]
        if command == "M":
            if is_open:
                raise _invalid(_BAD_PATH)
            is_open = True
        elif not is_open:
            raise _invalid(_BAD_PATH)
        if command == "Z":
            if numbers:
                raise _invalid(_BAD_PATH)
            is_open = False
            output.append("Z")
            area += abs(sum(x * next_y - next_x * y
                            for (x, y), (next_x, next_y) in zip(ring, ring[1:] + ring[:1]))) / 2
        else:
            if not numbers or len(numbers) % size:
                raise _invalid(_BAD_PATH)
            if command == "M":
                ring = []
            for start in range(0, len(numbers), size):
                letter = "L" if command == "M" and start else command
                texts = [_format_number(number) for number in numbers[start:start + size]]
                output.append(letter + " ".join(texts))
                values = [float(text) for text in texts]
                if command == "H":
                    ring.append((values[0], ring[-1][1]))
                elif command == "V":
                    ring.append((ring[-1][0], values[0]))
                else:
                    points = list(zip(values[::2], values[1::2]))
                    if len(points) > 1:
                        for axis in (0, 1):
                            begin, *middle, end = (point[axis] for point in (ring[-1], *points))
                            if len(middle) == 1:  # a quadratic curve, written as a cubic one
                                middle = [begin + (middle[0] - begin) * 2 / 3, end + (middle[0] - end) * 2 / 3]
                            reach[axis].extend(_turns(begin, *middle, end))
                    ring.extend(points)
                for axis in (0, 1):
                    reach[axis].append(ring[-1][axis])
        if len(output) > MAX_PATH_SEGMENTS:
            raise _invalid("The icon path has too many segments.")
    result = "".join(output)
    if is_open or len(result) > MAX_PATH_CHARS:
        raise _invalid(_BAD_PATH if is_open else "The icon path is too long.")
    if area < minimum_area:
        raise _invalid("The icon path encloses almost nothing.")
    return result, (min(reach[0]), min(reach[1]), max(reach[0]), max(reach[1]))


def clean_drawing(path: str, areas: list["ColorIn"]) -> tuple[str, list[dict[str, str]]]:
    """The outline of an icon and its colored areas, one for each color."""
    if not all(_ICON_COLOR.fullmatch(area.color) for area in areas):
        raise _invalid("A color must look like #1a2b3c.")
    if len({area.color for area in areas}) < len(areas):
        raise _invalid("Each color of an icon needs one area.")
    outline, (left, top, right, bottom) = canonical_path(path)
    cleaned = []
    for area in areas:
        colored, box = canonical_path(area.path, MIN_COLOR_AREA)
        # Printed in one color, such an icon would look like another one.
        if (box[0] < left - COLOR_MARGIN or box[1] < top - COLOR_MARGIN
                or box[2] > right + COLOR_MARGIN or box[3] > bottom + COLOR_MARGIN):
            raise _invalid("A colored area lies outside the icon.")
        cleaned.append({"color": area.color, "path": colored})
    return outline, cleaned


def _check_json(value: Any, depth: int, *, label: bool) -> None:
    """Bound a parsed JSON value. ``label`` applies the stricter public rules."""
    if value is None or isinstance(value, bool):
        return
    if isinstance(value, (int, float)):
        if isinstance(value, float) and not math.isfinite(value):
            raise _invalid("Numbers must be finite.")
        if label and abs(value) > 2**53:
            raise _invalid("A number in a label is too large.")
        return
    if isinstance(value, str):
        if label and len(value) > 500:
            raise _invalid("A text in a label is too long.")
        # Lone surrogates cannot be stored; public labels also refuse controls.
        if _SURROGATE.search(value) or (label and _CONTROL.search(value)):
            raise _invalid("A text contains characters that are not allowed.")
        return
    if depth > (5 if label else 20):
        raise _invalid("The data is nested too deeply.")
    if isinstance(value, list):
        if label and len(value) > 20:
            raise _invalid("A list in a label is too long.")
        for item in value:
            _check_json(item, depth + 1, label=label)
    elif isinstance(value, dict):
        if label and (len(value) > 40 or not all(_LABEL_KEY.fullmatch(key) for key in value)):
            raise _invalid("A label has too many or unsupported fields.")
        for key, item in value.items():
            if not label:
                _check_json(key, depth, label=False)
            _check_json(item, depth + 1, label=label)
    else:
        raise _invalid("The data is not supported.")


def _without_format_chars(value: Any) -> Any:
    """Zero-width and direction controls are invisible to the reviewer."""
    if isinstance(value, str):
        return "".join(char for char in value if unicodedata.category(char) != "Cf")
    if isinstance(value, list):
        return [_without_format_chars(item) for item in value]
    if isinstance(value, dict):
        return {key: _without_format_chars(item) for key, item in value.items()}
    return value


def _number(holder: dict[str, Any], key: str, limits: tuple[int, int]) -> dict[str, float]:
    """The number as an entry of the result, or nothing when there is none."""
    value = holder.get(key)
    if value is None:
        return {}
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not limits[0] <= value <= limits[1]:
        raise _invalid(f"{key} in a label must be between {limits[0]} and {limits[1]}.")
    return {key: value}


def _shown_cell(cell: Any, own_icons: dict[str, str]) -> dict[str, Any]:
    """One compartment, holding only what its layout draws."""
    if not isinstance(cell, dict):
        raise _invalid("Each compartment of a label must be an object.")
    left, right = cell.get("leftLayout"), cell.get("rightLayout")
    left, right = "1" if left is None else left, "1" if right is None else right
    if not isinstance(left, str) or not isinstance(right, str) or left not in ICONS_SHOWN or right not in TEXTS_SHOWN:
        raise _invalid("A label uses an unknown layout.")
    result = {"leftLayout": left, "rightLayout": right, **_number(cell, "iconSize", PERCENT),
              **_number(cell, "textSize", PERCENT)}
    if cell.get("textAlign") == "left":
        result["textAlign"] = "left"
    texts, icons = cell.get("texts") or [], cell.get("icons") or []
    if not isinstance(texts, list) or not isinstance(icons, list) or not all(isinstance(text, str) for text in texts):
        raise _invalid("The texts and icons of a label must be lists.")
    if any(len(text.encode("utf-16-le")) > 2 * MAX_TEXT_UNITS for text in texts):
        raise _invalid("A text in a label is too long.")
    result["texts"] = [texts[n] if n < min(len(texts), TEXTS_SHOWN[right]) else "" for n in range(2)]
    result["icons"] = [None, None]
    for n, icon in enumerate(icons[:ICONS_SHOWN[left]]):
        if icon is None:
            continue
        filename = (icon.get("svg") or icon.get("filename")) if isinstance(icon, dict) else None
        if not isinstance(filename, str) or not _LABEL_ICON.fullmatch(filename):
            raise _invalid("A label refers to an icon that is not valid.")
        if _OWN_ICON.match(filename) and filename not in own_icons:
            continue  # the page leaves out what did not come along
        shown = {"filename": filename, "svg": filename}
        # The name of an icon that travels with the set; others have their own.
        if filename in own_icons:
            shown["name"] = own_icons[filename]
        result["icons"][n] = shown
    return result


def clean_label(label: dict[str, Any], own_icons: dict[str, str]) -> dict[str, Any]:
    label = {key: value for key, value in label.items() if key not in DROPPED_LABEL_KEYS}
    _check_json(label, 1, label=True)
    if len(_dumps(label).encode("utf-8")) > MAX_LABEL_BYTES:
        raise _invalid("A label is too large.")
    label = _without_format_chars(label)
    sections = label.get("sections") or []
    if not isinstance(sections, list) or len(sections) > MAX_SECTIONS:
        raise _invalid("A label has too many compartments.")
    result: dict[str, Any] = {}
    for key, choices in (("size", SIZES), ("labelShape", LABEL_SHAPES)):
        if label.get(key) is not None:
            if label[key] not in choices:
                raise _invalid(f"A label has an unknown {key}.")
            result[key] = label[key]
    if result.get("size") == "custom":
        result.update({**_number(label, "customWidth", CUSTOM_WIDTH), **_number(label, "customHeight", CUSTOM_HEIGHT)})
    copies = _number(label, "copies", (1, MAX_COPIES))
    if copies and copies["copies"] != int(copies["copies"]):
        raise _invalid("The copies of a label must be a whole number.")
    result.update(copies)
    for key in ("contentColor", "backgroundColor"):
        if isinstance(label.get(key), str) and _COLOR.fullmatch(label[key]):
            result[key] = label[key]
    result.update(_shown_cell(label, own_icons))
    if sections:
        result["sections"] = [_shown_cell(cell, own_icons) for cell in sections]
    return result


def _shows_something(label: dict[str, Any]) -> bool:
    return any(any(cell["icons"]) or any(text.strip() for text in cell["texts"])
               for cell in (label, *label.get("sections", ())))


# --- HTTP API ---------------------------------------------------------------

class _Model(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ColorIn(_Model):
    color: str
    path: str


class IconIn(_Model):
    name: str
    group: str
    license: Any = None
    path: str
    colors: list[ColorIn] = Field(default_factory=list, max_length=MAX_COLORS)
    tags: list[str] = Field(default_factory=list)


class ItemPatch(_Model):
    name: str | None = None
    group: str | None = None
    tags: list[str] | None = None


class SetIconIn(_Model):
    filename: str
    name: str
    path: str
    colors: list[ColorIn] = Field(default_factory=list, max_length=MAX_COLORS)
    tags: list[str] = Field(default_factory=list)


class SetIn(_Model):
    name: str
    description: str = ""
    group: str
    license: Any = None
    labels: list[dict[str, Any]] = Field(min_length=1, max_length=MAX_SET_LABELS)
    icons: list[SetIconIn] = Field(default_factory=list, max_length=MAX_SET_ICONS)


class SyncData(_Model):
    tags: list[dict[str, Any]] = Field(max_length=2000)
    icons: list[dict[str, Any]] = Field(max_length=500)
    icon_tags: list[dict[str, Any]] | None = Field(None, max_length=5000)


class SyncIn(_Model):
    base_revision: int = Field(ge=0, lt=2**53, strict=True)
    data: SyncData
    epoch: str | None = Field(None, max_length=64)


class ReportIn(_Model):
    reason: str = ""


def _columns(**values: Any) -> dict[str, Any]:
    """What is stored about an item, and how much room it takes."""
    columns = {key: value if value is None or isinstance(value, (str, int)) else _dumps(value)
               for key, value in values.items()}
    return {**columns, "size": sum(len(value.encode("utf-8")) for value in columns.values() if isinstance(value, str))}


def _icon_columns(icon: IconIn) -> dict[str, Any]:
    path, areas = clean_drawing(icon.path, icon.colors)
    return _columns(name=clean_text(icon.name, "name", 1, 60), grp=clean_group(icon.group), tags=clean_tags(icon.tags),
                    colors=[area["color"] for area in areas], path=path, data=areas or None)


def _set_columns(item: SetIn) -> dict[str, Any]:
    icons = []
    filenames = set()
    for icon in item.icons:
        if not _SET_ICON_FILE.fullmatch(icon.filename) or icon.filename in filenames:
            raise _invalid("Each icon needs its own valid file name.")
        filenames.add(icon.filename)
        path, areas = clean_drawing(icon.path, icon.colors)
        icons.append({"filename": icon.filename, "name": clean_text(icon.name, "icon name", 1, 60), "path": path,
                      "tags": clean_tags(icon.tags), **({"colors": areas} if areas else {})})
    own_icons = {icon["filename"]: icon["name"] for icon in icons}
    labels = [label for label in (clean_label(label, own_icons) for label in item.labels) if _shows_something(label)]
    if not labels:
        raise _invalid("There is nothing on these labels.")
    # An icon that no label shows would be published without being reviewed.
    used = {icon["filename"] for label in labels for cell in (label, *label.get("sections", ()))
            for icon in cell["icons"] if icon}
    icons = [icon for icon in icons if icon["filename"] in used]
    # A description comes from a multi-line field: line breaks become spaces.
    description = clean_text(re.sub(r"[\t\r\n]+", " ", item.description), "description", 0, 300)
    return _columns(name=clean_text(item.name, "name", 1, 60), grp=clean_group(item.group), description=description,
                    count=len(labels), icon_count=len(icons), data={"labels": labels, "icons": icons})


def _drop_bad_items(db) -> int:
    """Check stored items as if they were published now. How many did not pass?"""
    db.row_factory = sqlite3.Row
    dropped = 0
    for (rowid,) in db.execute("SELECT rowid FROM items").fetchall():
        row = db.execute("SELECT * FROM items WHERE rowid = ?", (rowid,)).fetchone()
        try:
            shared = {"name": row["name"], "group": row["grp"]}
            if row["kind"] == "icons":
                columns = _icon_columns(IconIn(
                    **shared, path=row["path"], tags=json.loads(row["tags"]), colors=json.loads(row["data"] or "[]")))
            else:
                columns = _set_columns(SetIn(**shared, description=row["description"], **json.loads(row["data"])))
            columns["reasons"] = _dumps([clean_text(reason, "reason", 0, 200) for reason in json.loads(row["reasons"])])
            if (row["kind"] not in {"icons", "sets"} or row["status"] not in {"pending", "approved"}
                    or not _ID.fullmatch(row["id"]) or not isinstance(row["reports"], int)
                    or not isinstance(row["created_at"], int)):
                raise ValueError
        except (HTTPException, ValueError, TypeError, RecursionError):
            db.execute("DELETE FROM items WHERE rowid = ?", (rowid,))
            dropped += 1
        else:
            db.execute(f"UPDATE items SET {', '.join(f'{column} = ?' for column in columns)} WHERE rowid = ?",
                       (*columns.values(), rowid))
    return dropped


class _BigAnswer(StreamingResponse):
    """JSON of up to a few megabytes, sent piece by piece and never whole in memory.

    What it is made from does wait in memory, so only a few are sent at a time."""

    def __init__(self, store: Store, request: Request, pieces: Iterable[bytes], status_code: int = 200):
        super().__init__(pieces, status_code, media_type="application/json")
        self.places = store.big_answers
        self.visitor = store.visitor(request)
        self.is_owner = is_owner(request)
        # The upload that this may answer would otherwise wait in memory as well.
        for name in ("_body", "_json"):
            vars(request).pop(name, None)

    async def __call__(self, scope, receive, send):
        busy = None
        if self.visitor and self.places[self.visitor] >= MAX_VISITOR_BIG_ANSWERS:
            busy = 429, "You are loading too much at once. Please try again in a moment."
        elif not self.is_owner and self.places.total() >= MAX_BIG_ANSWERS:
            busy = 503, "The server is busy. Please try again in a moment."
        if busy:
            await JSONResponse({"detail": busy[1]}, busy[0], headers={"Retry-After": "5"})(scope, receive, send)
            return
        self.places[self.visitor] += 1
        try:
            async with asyncio.timeout(BIG_ANSWER_SECONDS):
                await super().__call__(scope, receive, send)
        except TimeoutError:
            pass  # the server hangs up when an answer ends too early
        finally:
            self.places[self.visitor] -= 1
            self.places += Counter()  # forget those at zero


def _unpacked(packed: bytes) -> Iterator[bytes]:
    unpacker = zlib.decompressobj(wbits=47)  # zlib or gzip
    while packed:
        yield unpacker.decompress(packed, PIECE_BYTES)
        packed = unpacker.unconsumed_tail
    yield unpacker.flush()


class _OwnerRoute(APIRoute):
    """Reached only through the owner door; elsewhere there is nothing here."""

    def get_route_handler(self):
        handler = super().get_route_handler()

        async def guarded(request: Request):
            if not is_owner(request):
                raise HTTPException(status_code=404)
            # A page of another site cannot send this header along.
            if request.method != "GET" and request.headers.get("X-InfinityGrid") != "1":
                raise HTTPException(status_code=403, detail="Changes need the header X-InfinityGrid: 1.")
            return await handler(request)

        return guarded


router = APIRouter()
owner_router = APIRouter(route_class=_OwnerRoute)


def _store(request: Request) -> Store:
    store = getattr(request.app.state, "community", None)
    if store is None:
        raise HTTPException(status_code=503, detail="Sharing and sync are not available on this server.")
    return store


StoreDep = Annotated[Store, Depends(_store)]
OptionalHeader = Annotated[str | None, Header()]


def _public(row: sqlite3.Row, kind: str) -> dict[str, Any]:
    item = {"id": row["id"], "name": row["name"], "group": row["grp"], "created_at": row["created_at"]}
    if kind == "icons":
        item.update(filename=f"community_{row['id']}.svg", tags=json.loads(row["tags"]),
                    colors=json.loads(row["colors"]))
    else:
        item.update(description=row["description"], count=row["count"])
    return item


@router.get("/api/community")
def list_community(request: Request, store: StoreDep):
    if not store.ready():
        return {"mode": "off", "sync": False, "version": "0", "license": LICENSE,
                "owner": is_owner(request), "words": False, "icons": [], "sets": []}
    packed = store.packed_list(is_owner(request), request.app.state.words.available())
    if "gzip" in request.headers.get("Accept-Encoding", ""):
        return Response(packed, media_type="application/json",
                        headers={"Content-Encoding": "gzip", "Vary": "Accept-Encoding"})
    return StreamingResponse(_unpacked(packed), media_type="application/json")


def _require_publishing(store: Store, license_id: Any) -> None:
    store.require()
    if store.settings.publishing == "off":
        raise HTTPException(status_code=403, detail="Publishing is turned off on this server.")
    if license_id != LICENSE:
        raise _invalid("Publishing needs your agreement to share it for free use.")


def _stored_spelling(db, group: str, skip_id: str = "") -> str:
    """Reuse an approved group that people would take for this one."""
    look = _look(group)
    approved = db.execute("SELECT DISTINCT grp FROM items WHERE status = 'approved' AND id != ?", (skip_id,))
    return next((row[0] for row in approved if _look(row[0]) == look), group)


def _publish(store: Store, request: Request, kind: str, columns: dict[str, Any]):
    # What the owner adds needs no approval by the owner.
    status = "approved" if store.settings.publishing == "open" or is_owner(request) else "pending"
    columns = {"id": secrets.token_hex(8), "kind": kind, "status": status, "created_at": int(time.time()), **columns}
    with store.write() as db:
        if kind == "icons" and db.execute(
                "SELECT 1 FROM items WHERE path = ? AND kind = 'icons' AND data IS ?",
                (columns["path"], columns["data"])).fetchone():
            raise HTTPException(status_code=409, detail="This icon has already been published.")
        if db.execute("SELECT COUNT(*) FROM items").fetchone()[0] >= MAX_ITEMS:
            raise HTTPException(status_code=507, detail="The community library is full.")
        if status == "pending":
            waiting, waiting_bytes = db.execute(
                "SELECT COUNT(*), COALESCE(SUM(size), 0) FROM items WHERE status = 'pending'").fetchone()
            if waiting >= MAX_PENDING:
                raise HTTPException(
                    status_code=429, detail="Too many items are waiting for review. Please try again later.")
            if waiting_bytes + columns["size"] > MAX_PENDING_BYTES:
                raise HTTPException(
                    status_code=507, detail="The review queue is full. Please try again later.")
        store.check_space(db)
        store.take_shared(request, store.publish_limiter, store.client_publish_limiter, store.client_publish_day)
        columns["grp"] = _stored_spelling(db, columns["grp"])
        # Column names come from the functions above, never from the request.
        db.execute(f"INSERT INTO items ({', '.join(columns)}) VALUES ({', '.join('?' * len(columns))})",
                   (*columns.values(),))
        if status == "approved":
            store.bump_version(db)
    return {"id": columns["id"], "status": status}


@router.post("/api/community/icons", status_code=201)
def publish_icon(icon: IconIn, request: Request, store: StoreDep):
    _require_publishing(store, icon.license)
    result = _publish(store, request, "icons", _icon_columns(icon))
    return {**result, "filename": f"community_{result['id']}.svg"}


@router.post("/api/community/sets", status_code=201)
def publish_set(item: SetIn, request: Request, store: StoreDep):
    _require_publishing(store, item.license)
    return _publish(store, request, "sets", _set_columns(item))


_COLUMNS = "id, kind, status, name, grp, description, tags, colors, count, reasons, created_at"


def _find(db, kind: str, item_id: str) -> sqlite3.Row:
    """Everything about an item except its path and data."""
    row = None
    if kind in {"icons", "sets"} and _ID.fullmatch(item_id):
        row = db.execute(f"SELECT {_COLUMNS} FROM items WHERE id = ? AND kind = ?", (item_id, kind)).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Not found.")
    return row


@router.get("/api/community/sets/{item_id}")
def get_set(item_id: str, request: Request, store: StoreDep):
    with store.read() as db:
        db.execute("BEGIN")
        row = _find(db, "sets", item_id)
        if row["status"] != "approved" and not is_owner(request):
            raise HTTPException(status_code=404, detail="Not found.")
        data = db.execute("SELECT CAST(data AS BLOB) FROM items WHERE id = ?", (item_id,)).fetchone()[0]
    # Both are JSON objects: the second continues the first.
    head = _dumps(_public(row, "sets")).encode("utf-8")[:-1] + b","
    pieces = (data[start:start + PIECE_BYTES] for start in range(1, len(data), PIECE_BYTES))
    return _BigAnswer(store, request, chain([head], pieces))


@owner_router.patch("/api/community/{kind}/{item_id}")
def edit_item(kind: str, item_id: str, patch: ItemPatch, store: StoreDep):
    """Change the name, group or search words. What an item draws never changes."""
    changes: dict[str, str] = {}
    if patch.name is not None:
        changes["name"] = clean_text(patch.name, "name", 1, 60)
    if patch.group is not None:
        changes["grp"] = clean_group(patch.group)
    if patch.tags is not None:
        if kind != "icons":
            raise _invalid("Only icons have search words.")
        changes["tags"] = _dumps(clean_tags(patch.tags))
    if not changes:
        raise _invalid("Give a name, group or tags to change.")
    with store.write() as db:
        row = _find(db, kind, item_id)
        if "grp" in changes:
            changes["grp"] = _stored_spelling(db, changes["grp"], item_id)
        added = sum(len(value.encode("utf-8")) - len(row[column].encode("utf-8"))
                    for column, value in changes.items())
        # Column names come from the fixed keys above, never from the request.
        db.execute(f"UPDATE items SET {', '.join(f'{column} = ?' for column in changes)},"
                   " size = size + ? WHERE id = ?", (*changes.values(), added, item_id))
        if row["status"] == "approved":
            store.bump_version(db)
        row = _find(db, kind, item_id)
    return {**_public(row, kind), "status": row["status"]}


@owner_router.delete("/api/community/{kind}/{item_id}", status_code=204)
def delete_item(kind: str, item_id: str, store: StoreDep):
    with store.write() as db:
        row = _find(db, kind, item_id)
        db.execute("DELETE FROM items WHERE id = ?", (item_id,))
        if row["status"] == "approved":
            store.bump_version(db)
    return Response(status_code=204)


ReviewStatus = Literal["pending", "approved", "reported"]


@owner_router.get("/api/community/review")
def review_queue(store: StoreDep, status: ReviewStatus = "pending",
                 kind: Literal["icons", "sets"] | None = None,
                 offset: Annotated[int, Query(ge=0, lt=2**31)] = 0):
    where = "reports > 0" if status == "reported" else "status = ?"
    values: list[Any] = [] if status == "reported" else [status]
    if kind is not None:
        where += " AND kind = ?"
        values.append(kind)
    order = "ASC" if status in {"pending", "reported"} else "DESC"
    with store.read() as db:
        db.execute("BEGIN")
        total = db.execute(f"SELECT COUNT(*) FROM items WHERE {where}", values).fetchone()[0]
        rows = db.execute(
            "SELECT id, kind, status, name, grp, description, tags, colors, count, icon_count, reports, reasons,"
            " created_at, path, CASE kind WHEN 'icons' THEN data END AS areas,"
            " NOT EXISTS (SELECT 1 FROM items a WHERE a.grp = i.grp AND a.status = 'approved') AS new_group"
            f" FROM items i WHERE {where} ORDER BY created_at {order}, rowid {order} LIMIT ? OFFSET ?",
            (*values, REVIEW_PAGE, offset)).fetchall()
        counts = dict.fromkeys(("pending", "approved", "reported"), 0)
        counts.update(db.execute("SELECT status, COUNT(*) FROM items GROUP BY status").fetchall())
        counts["reported"] = db.execute("SELECT COUNT(*) FROM items WHERE reports > 0").fetchone()[0]
        storage = {
            "used": store.used_bytes(db), "limit": store.max_bytes,
            "sync_used": store.sync_bytes(db), "sync_limit": store.sync_budget,
            "sync_collections": db.execute("SELECT COUNT(*) FROM sync").fetchone()[0],
        }
    items = []
    for row in rows:
        item = {**_public(row, row["kind"]), "kind": row["kind"], "status": row["status"],
                "reports": row["reports"], "reasons": json.loads(row["reasons"]),
                "new_group": bool(row["new_group"])}
        if row["kind"] == "icons":
            item.update(path=row["path"], colors=json.loads(row["areas"] or "[]"))
        else:
            item["icon_count"] = row["icon_count"]
        items.append(item)
    return {"items": items, "total": total, "counts": counts, "storage": storage}


@router.post("/api/community/{kind}/{item_id}/report", status_code=204)
def report_item(kind: str, item_id: str, request: Request, store: StoreDep, report: ReportIn | None = None):
    """Flag an approved item for the owner. It stays visible."""
    reason = ""
    if report is not None:
        reason = clean_text(re.sub(r"[\t\r\n]+", " ", report.reason), "reason", 0, 200)
    with store.write() as db:
        row = _find(db, kind, item_id)
        if row["status"] != "approved":
            raise HTTPException(status_code=404, detail="Not found.")
        store.take_shared(request, store.report_limiter, store.client_report_limiter)
        reasons = json.loads(row["reasons"])
        if reason:
            reasons = [*reasons, reason][-MAX_REPORT_REASONS:]
        db.execute("UPDATE items SET reports = reports + 1, reasons = ? WHERE id = ?", (_dumps(reasons), item_id))
    return Response(status_code=204)


@owner_router.post("/api/community/{kind}/{item_id}/approve")
def approve_item(kind: str, item_id: str, store: StoreDep):
    """List a waiting item, or keep one that was reported."""
    with store.write() as db:
        row = _find(db, kind, item_id)
        group = row["grp"]
        if row["status"] == "pending":
            store.bump_version(db)
            group = _stored_spelling(db, group, item_id)
        db.execute("UPDATE items SET status = 'approved', grp = ?, reports = 0, reasons = '[]' WHERE id = ?",
                   (group, item_id))
    return {"status": "approved"}


def _sync_hash(code: str | None) -> str:
    if code is None or not _SYNC_CODE.fullmatch(code):
        raise _invalid("A valid sync code is required.")
    return _sha256(code)


def _collection(store: Store, request: Request, status: int, fields: dict[str, Any], packed: bytes) -> _BigAnswer:
    """``fields`` plus the stored collection, spliced in without parsing it."""
    head = _dumps(fields).encode("utf-8")[:-1] + b',"data":'
    return _BigAnswer(store, request, chain([head], _unpacked(packed), [b"}"]), status)


@router.get("/api/sync")
def read_sync(request: Request, store: StoreDep, since: int | None = None, x_sync_code: OptionalHeader = None):
    code_hash = _sync_hash(x_sync_code)
    with store.read() as db:
        db.execute("BEGIN")
        row = db.execute("SELECT epoch, revision, used_at FROM sync WHERE code_hash = ?", (code_hash,)).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="No synced collection has this code.")
        store.take_token(store.read_limiter, code_hash)
        unchanged = since == row["revision"]
        packed = None if unchanged else db.execute(
            "SELECT data FROM sync WHERE code_hash = ?", (code_hash,)).fetchone()[0]
    if time.time() - row["used_at"] >= 86400:
        try:
            with store.write() as db:
                store.touch_sync(db, code_hash)
        except HTTPException:
            pass  # A read still succeeds when the timestamp cannot be saved.
    result = {"revision": row["revision"], "epoch": row["epoch"]}
    return {**result, "unchanged": True} if unchanged else _collection(store, request, 200, result, packed)


@router.put("/api/sync")
def write_sync(update: SyncIn, request: Request, store: StoreDep, x_sync_code: OptionalHeader = None):
    code_hash = _sync_hash(x_sync_code)
    data = update.data.model_dump()
    if data["icon_tags"] is None:
        del data["icon_tags"]
    _check_json(data, 1, label=False)
    packed = zlib.compress(_dumps(data).encode("utf-8"))
    size = len(packed)
    if size > MAX_SYNC_STORED_BYTES:
        raise HTTPException(status_code=413, detail="This collection is too large to sync.")
    now = int(time.time())
    with store.write() as db:
        row = db.execute("SELECT epoch, revision, size FROM sync WHERE code_hash = ?", (code_hash,)).fetchone()
        if row is None:
            if update.base_revision:
                raise HTTPException(status_code=410, detail="This synced collection no longer exists on the server.")
            db.execute("DELETE FROM sync WHERE used_at < ?", (now - SYNC_EXPIRY_SECONDS,))
            store.check_sync_space(db, size, new=True)
            store.take_shared(request, store.create_limiter, store.client_create_limiter, store.client_create_day)
            epoch = secrets.token_hex(8)
            db.execute("INSERT INTO sync VALUES (?, ?, 1, ?, ?, ?, ?)", (code_hash, epoch, now, now, size, packed))
            return {"revision": 1, "epoch": epoch}
        # Only a known code reaches the update budgets, its own one first.
        store.take_token(store.collection_limiter, code_hash)
        store.take_token(store.sync_limiter)
        revision, epoch = row["revision"], row["epoch"]
        # A first upload (base 0) has no epoch yet; it conflicts on the revision.
        if update.base_revision != revision or update.epoch != epoch:
            store.touch_sync(db, code_hash)
            current = db.execute("SELECT data FROM sync WHERE code_hash = ?", (code_hash,)).fetchone()[0]
            return _collection(store, request, 409, {"detail": "The collection changed on another device.",
                                                     "revision": revision, "epoch": epoch}, current)
        if size > row["size"]:
            store.check_sync_space(db, size - row["size"], new=False)
        db.execute("UPDATE sync SET revision = ?, used_at = ?, size = ?, data = ? WHERE code_hash = ?",
                   (revision + 1, now, size, packed, code_hash))
    return {"revision": revision + 1, "epoch": epoch}


@router.delete("/api/sync", status_code=204)
def delete_sync(store: StoreDep, x_sync_code: OptionalHeader = None):
    code_hash = _sync_hash(x_sync_code)
    with store.write() as db:
        if not db.execute("DELETE FROM sync WHERE code_hash = ?", (code_hash,)).rowcount:
            raise HTTPException(status_code=404, detail="No synced collection has this code.")
    return Response(status_code=204)


@owner_router.delete("/api/sync/unused")
def delete_unused_sync(store: StoreDep, days: Annotated[int, Query(ge=2, le=400)]):
    """Make room by removing collections that nobody has used for so many days."""
    # A use is saved once a day, so two days is the least that says anything.
    with store.write() as db:
        removed = db.execute("DELETE FROM sync WHERE used_at < ?", (int(time.time()) - days * 86400,)).rowcount
    return {"removed": removed}


# --- Backup and restore -------------------------------------------------------

def _copy_database(source: Path, target: Path) -> None:
    """A consistent copy, safe while the application is running."""
    with closing(sqlite3.connect(f"{source.resolve().as_uri()}?mode=ro", uri=True)) as reading, \
            closing(sqlite3.connect(target, timeout=30.0)) as writing:
        reading.backup(writing)


def backup(directory: Path, target: Path) -> None:
    os.close(os.open(target, os.O_WRONLY | os.O_CREAT, 0o600))
    _copy_database(directory / "infinitygrid.db", target)


def restore(directory: Path, source: Path) -> str:
    """Put a backup in place. The answer says what was left out."""
    temp = directory / "restore.tmp"
    try:
        _copy_database(source, temp)
        with closing(sqlite3.connect(temp, isolation_level=None)) as db:
            tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
            if (not {"meta", "items", "sync"} <= tables
                    or db.execute("PRAGMA integrity_check").fetchone()[0] != "ok"):
                raise sqlite3.DatabaseError("not a usable InfinityGrid backup")
            left_out = _migrate(db, recheck=True)
            # Revisions repeat after a restore: only a new epoch tells devices apart.
            with _transaction(db):
                db.execute("UPDATE sync SET epoch = lower(hex(randomblob(8)))")
                db.execute("UPDATE meta SET value = lower(hex(randomblob(4))) WHERE key = 'instance'")
        _copy_database(temp, directory / "infinitygrid.db")
    finally:
        temp.unlink(missing_ok=True)
    return f"; {left_out} shared items were not valid and were left out" if left_out else ""


def main(arguments: list[str]) -> int:
    commands = {"backup": backup, "restore": restore}
    if len(arguments) != 2 or arguments[0] not in commands:
        print("usage: python community.py backup|restore <file>", file=sys.stderr)
        return 2
    directory = Path(os.environ.get("INFINITYGRID_DATA_DIR", "").strip() or Path(__file__).parent / "data")
    try:
        note = commands[arguments[0]](directory, Path(arguments[1]))
    except (OSError, sqlite3.Error) as exc:
        print(f"{arguments[0]} failed: {exc}", file=sys.stderr)
        return 1
    print(f"{arguments[0]} done: {arguments[1]}{note or ''}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
