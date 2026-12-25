"""Community publishing and device sync; every test uses a temporary data folder."""

import asyncio
import contextlib
import dataclasses
import gc
import gzip
import hashlib
import io
import json
import os
import random
import re
import secrets
import sqlite3
import stat
import tempfile
import time
import tracemalloc
import unittest
import zlib
from pathlib import Path
from unittest.mock import patch

import httpx

import community
import server
from request_limits import RateLimiter

UNLIMITED = 10**9
SQUARE = "M10 10L90 10L90 90L10 90Z"
CODE = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"
SYNC = {"X-Sync-Code": CODE}
LICENSE = "CC0-1.0"
EMPTY = {"tags": [], "icons": []}


def noise(size):
    """Text that stays at about ``size`` bytes after compression."""
    return secrets.token_urlsafe(size)


class Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


def square(offset):
    return f"M{offset} 1L50 1L50 50Z"


class CommunityTestCase(unittest.IsolatedAsyncioTestCase):
    publishing = "review"

    async def asyncSetUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.directory = Path(temp.name) / "data"
        self.clock = Clock()
        previous = getattr(server.app.state, "community", None)
        self.addCleanup(setattr, server.app.state, "community", previous)
        self.use(self.make_store())
        transport = httpx.ASGITransport(app=server.app)
        self.client = httpx.AsyncClient(transport=transport, base_url="http://testserver")
        self.owner = httpx.AsyncClient(
            transport=transport, base_url=f"http://localhost:{server.OWNER_PORT}", headers={"X-InfinityGrid": "1"})
        self.addAsyncCleanup(self.client.aclose)
        self.addAsyncCleanup(self.owner.aclose)

    def make_store(self, **changes):
        settings = community.CommunitySettings(
            directory=self.directory, publishing=self.publishing)
        settings = dataclasses.replace(settings, **changes)
        return community.Store(settings.directory, settings, clock=self.clock)

    def use(self, store):
        self.store = server.app.state.community = store

    async def publish(self, path=SQUARE, **fields):
        body = {"name": "Bolt", "group": "Mechanical / Screws", "path": path, "license": LICENSE, **fields}
        return await self.client.post("/api/community/icons", json=body)

    async def publish_set(self, labels=None, icons=(), **fields):
        body = {"name": "Kit", "group": "Workshop", "labels": labels or [{"texts": ["M3"]}],
                "icons": list(icons), "license": LICENSE, **fields}
        return await self.client.post("/api/community/sets", json=body)

    async def listing(self):
        return (await self.client.get("/api/community")).json()

    async def approve(self, item, kind="icons"):
        response = await self.owner.post(f"/api/community/{kind}/{item['id']}/approve")
        self.assertEqual(response.status_code, 200, response.text)

    async def review(self, query=""):
        response = await self.owner.get(f"/api/community/review{query}")
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def row_count(self):
        with contextlib.closing(sqlite3.connect(self.store.path)) as db:
            return db.execute("SELECT COUNT(*) FROM items").fetchone()[0]

    def database_text(self):
        with contextlib.closing(sqlite3.connect(self.store.path)) as db:
            return "\n".join(db.iterdump())


class ReviewFlowTests(CommunityTestCase):
    async def test_publish_review_approve_serve(self):
        before = await self.listing()
        self.assertEqual((before["mode"], before["sync"], before["icons"]), ("review", True, []))
        self.assertEqual(before["license"], LICENSE)
        response = await self.publish()
        self.assertEqual(response.status_code, 201, response.text)
        item = response.json()
        self.assertEqual(set(item), {"id", "filename", "status"})
        self.assertEqual(item["filename"], f"community_{item['id']}.svg")
        self.assertRegex(item["id"], "^[0-9a-f]{16}$")
        self.assertEqual(item["status"], "pending")
        hidden = await self.listing()
        self.assertEqual((hidden["icons"], hidden["version"]), ([], before["version"]))

        self.assertEqual((await self.client.get(f"/icons/{item['filename']}")).status_code, 404)
        queue = await self.review()
        self.assertEqual(queue["items"][0]["path"], SQUARE)
        approved = await self.owner.post(f"/api/community/icons/{item['id']}/approve")
        self.assertEqual((approved.status_code, approved.json()), (200, {"status": "approved"}))
        svg = await self.client.get(f"/icons/{item['filename']}?v=abc")
        self.assertEqual(svg.status_code, 200)
        self.assertEqual(svg.content, (
            b'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">'
            b'<path fill="#000" fill-rule="evenodd" d="M10 10L90 10L90 90L10 90Z"/></svg>'))
        self.assertEqual(svg.headers["content-type"], "image/svg+xml")
        self.assertIn("default-src 'none'", svg.headers["content-security-policy"])
        self.assertIn("sandbox", svg.headers["content-security-policy"])
        self.assertEqual(svg.headers["cache-control"], "no-cache")
        self.assertEqual(svg.headers["x-content-type-options"], "nosniff")

        listed = await self.client.get("/api/community")
        self.assertEqual(listed.headers["cache-control"], "no-store")
        listed = listed.json()
        self.assertNotEqual(listed["version"], before["version"])
        entry = listed["icons"][0]
        self.assertEqual(set(entry), {"id", "name", "group", "filename", "tags", "colors", "created_at"})
        self.assertEqual((entry["tags"], entry["colors"]), ([], []))
        self.assertIsInstance(entry["created_at"], int)
        for path in ("community_0000000000000000.svg", "community_x.svg", "community_ABCDEF0123456789.svg"):
            self.assertEqual((await self.client.get(f"/icons/{path}")).status_code, 404, path)
        self.assertEqual((await self.client.head(f"/icons/{item['filename']}")).status_code, 200)

    async def test_deleted_is_gone_for_good(self):
        item = (await self.publish()).json()
        url = f"/api/community/icons/{item['id']}"
        await self.approve(item)
        version = (await self.listing())["version"]
        self.assertEqual((await self.owner.delete(url)).status_code, 204)
        listed = await self.listing()
        self.assertEqual(listed["icons"], [])
        self.assertNotEqual(listed["version"], version)
        self.assertEqual((await self.client.get(f"/icons/{item['filename']}")).status_code, 404)
        self.assertEqual(self.row_count(), 0)
        for method, path in (("DELETE", url), ("POST", f"{url}/approve"), ("DELETE", "/api/community/nope/0"),
                             ("POST", "/api/community/sets/0000000000000000/approve")):
            self.assertEqual((await self.owner.request(method, path)).status_code, 404, path)

    async def test_nobody_changes_anything_on_the_public_port(self):
        item = (await self.publish()).json()
        await self.approve(item)
        waiting = (await self.publish(square(1))).json()
        before = self.database_text()
        for headers in ({}, {"X-InfinityGrid": "1"}, {"Host": f"localhost:{server.OWNER_PORT}"},
                        {"X-Owner-Key": "x", "Authorization": "Bearer x", "X-InfinityGrid": "1"}):
            for kind in ("icons", "sets", "nope"):
                for entry in (item, waiting):
                    url = f"/api/community/{kind}/{entry['id']}"
                    for method, path, body in (("DELETE", url, None), ("PATCH", url, {"name": "x"}),
                                               ("POST", f"{url}/approve", None)):
                        response = await self.client.request(method, path, json=body, headers=headers)
                        self.assertEqual((response.status_code, response.json()), (404, {"detail": "Not Found"}))
            response = await self.client.get("/api/community/review", headers=headers)
            self.assertEqual((response.status_code, response.json()), (404, {"detail": "Not Found"}))
            self.assertFalse((await self.client.get("/api/community", headers=headers)).json()["owner"])
        self.assertEqual(self.database_text(), before)

    async def test_owner_changes_need_the_guard_header(self):
        item = (await self.publish()).json()
        url = f"/api/community/icons/{item['id']}"
        for value in ({}, {"X-InfinityGrid": "0"}):
            self.owner.headers.pop("X-InfinityGrid", None)
            for method, path in (("DELETE", url), ("PATCH", url), ("POST", f"{url}/approve")):
                response = await self.owner.request(method, path, json={"name": "x"}, headers=value)
                self.assertEqual(response.status_code, 403, path)
        # Reading, and adding as any visitor can, work without it.
        self.assertEqual((await self.review())["total"], 1)
        response = await self.owner.post("/api/community/icons", json={
            "name": "n", "group": "g", "path": square(1), "license": LICENSE})
        self.assertEqual(response.status_code, 201)

    async def test_what_the_owner_adds_is_listed_at_once_and_without_limits(self):
        self.store.publish_limiter = RateLimiter(1, 1, clock=self.clock)
        for number in range(3):
            response = await self.owner.post("/api/community/icons", json={
                "name": "n", "group": "g", "path": square(number), "license": LICENSE})
            self.assertEqual((response.status_code, response.json()["status"]), (201, "approved"))
        listed = (await self.owner.get("/api/community")).json()
        self.assertEqual((listed["owner"], len(listed["icons"])), (True, 3))

    async def test_sync_codes_are_stored_only_as_hashes(self):
        await self.client.put("/api/sync", headers=SYNC, json={"base_revision": 0, "data": EMPTY})
        dump = self.database_text()
        self.assertNotIn(CODE, dump)
        self.assertIn(hashlib.sha256(CODE.encode()).hexdigest(), dump)

    async def test_hostile_paths(self):
        bad = [
            "", "   ", "Z", "L1 1Z", "10 10Z", "<script>alert(1)</script>", 'M0 0Z"/><script/>',
            "m10 10l20 20z", "M10 10L20 20z", "M10 10A5 5 0 0 1 20 20Z", "M10 10S1 1 2 2Z",
            "M10Z", "M10 10 20Z", "M10 10L20Z", "M10 10LZ", "M10 10H Z", "M10 10C1 2 3 4 5Z",
            "M10 10Q1 2 3Z", "M10 10Z 5", "M10 10L20 20", "M10 10L20 20ZL30 30Z",
            "M10 10L20 20M30 30Z", "M10 10ZZ", "MNaN 1Z", "Minf 1Z", "M1e999 1Z", "M121 1Z",
            "M-21 1Z", "M1,,2Z", "M,1 2Z", "M1 2,Z", "M1 2Z,", "M١ 1Z", "M1 1\u00a0Z",
            "M10 10Z", "M10 10L90 90Z", "M10 10L11 10L11 11Z", "M10 10H90Z", "M1 1L2 2Z" * 2000,
            "M1 1Z" * 3001, "M" + "1" * 60001, "M1 1L" + "2 2 " * 6001 + "Z", "M1 1L" + "." * 50000,
        ]
        for path in bad:
            with self.subTest(path=path[:40]):
                response = await self.publish(path)
                self.assertEqual(response.status_code, 422, response.text)
                self.assertIsInstance(response.json()["detail"], str)
                self.assertNotIn("script", response.text)
        self.assertEqual(len(self.store.publish_limiter._buckets), 0, "rejected input must not cost a token")

    async def test_paths_are_rebuilt(self):
        self.assertEqual(
            community.canonical_path("M 1.234,5 10 10 2e1 2e1 H3 4 V-0.001 C1 2 3 4 5 6 Q1 2,3 4 Z M-20 120Z")[0],
            "M1.23 5L10 10L20 20H3H4V0C1 2 3 4 5 6Q1 2 3 4ZM-20 120Z")
        self.assertEqual(community.canonical_path("M1-2L50.5.5 9 9Z"), ("M1 -2L50.5 0.5L9 9Z", (1, -2, 50.5, 9)))

    async def test_the_box_around_a_path(self):
        for path, box in (("M10 10H60V40Z", (10, 10, 60, 40)), ("M10 10V90L30 5Z", (10, 5, 30, 90)),
                          # A curve stays well within its control points.
                          ("M0 50C0 110 100 110 100 50Z", (0, 50, 100, 95)),
                          ("M0 50Q50 110 100 50Z", (0, 50, 100, 80))):
            for found, expected in zip(community.canonical_path(path)[1], box):
                self.assertAlmostEqual(found, expected, 5, path)
        numbers = random.Random(5)
        for _ in range(200):
            a, b, c, d = points = [(numbers.randint(-20, 120), numbers.randint(-20, 120)) for _ in range(4)]
            path = "M{} {}C{} {} {} {} {} {}Z".format(*sum(points, ()))
            curve = [[(1 - t) ** 3 * a[n] + 3 * (1 - t) ** 2 * t * b[n] + 3 * (1 - t) * t * t * c[n] + t ** 3 * d[n]
                      for t in (step / 500 for step in range(501))] for n in (0, 1)]
            box = min(curve[0]), min(curve[1]), max(curve[0]), max(curve[1])
            for found, expected in zip(community.canonical_path(path, 0)[1], box):
                self.assertAlmostEqual(found, expected, delta=0.01, msg=path)

    async def test_area_counts_every_ring(self):
        # Four rings of 1.21 square units each; curves count by their control points.
        ring = "M{0} 1H{1}V2.1H{0}Z"
        path = "".join(ring.format(x, x + 1.1) for x in (1, 4, 7, 10))
        self.assertEqual((await self.publish(path)).status_code, 201)
        self.assertEqual((await self.publish("M10 10Q20 30 30 10Z")).status_code, 201)

    async def test_colors(self):
        dot = "M20 20H21V21H20Z"
        colors = [{"color": "#ff8800", "path": "M 10,10 40 10 40 40 Z"}, {"color": "#0000ff", "path": dot}]
        response = await self.publish(colors=colors)
        self.assertEqual(response.status_code, 201, response.text)
        item = response.json()
        areas = [{"color": "#ff8800", "path": "M10 10L40 10L40 40Z"}, {"color": "#0000ff", "path": dot}]
        self.assertEqual((await self.review())["items"][0]["colors"], areas)
        await self.approve(item)
        self.assertEqual((await self.listing())["icons"][0]["colors"], ["#ff8800", "#0000ff"])
        self.assertEqual((await self.client.get(f"/icons/{item['filename']}")).text, (
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">'
            f'<path fill="#000" fill-rule="evenodd" d="{SQUARE}"/>'
            '<path data-color="#ff8800" fill="#ff8800" fill-rule="evenodd" d="M10 10L40 10L40 40Z"/>'
            f'<path data-color="#0000ff" fill="#0000ff" fill-rule="evenodd" d="{dot}"/></svg>'))
        # The same outline in other colors is another icon.
        self.assertEqual((await self.publish(colors=colors)).status_code, 409)
        self.assertEqual((await self.publish(colors=colors[:1])).status_code, 201)
        self.assertEqual((await self.publish()).status_code, 201)
        self.assertEqual((await self.publish(colors=[])).status_code, 409)
        for path, status in (("M9 9H91V91H9Z", 201), ("M8 10H50V50Z", 422), ("M50 50H92V60Z", 422),
                             ("M50 50V92H60Z", 422), ("M50 50V8H60Z", 422), ("M120 120H119V119Z", 422)):
            response = await self.publish(colors=[{"color": "#ff8800", "path": path}])
            self.assertEqual(response.status_code, status, path)
        self.assertEqual(response.json()["detail"], "A colored area lies outside the icon.")
        five = [{"color": f"#00000{n}", "path": dot} for n in range(5)]
        for bad in (five, [colors[0], colors[0]], [{"color": "#FF8800", "path": dot}], [{"color": "red", "path": dot}],
                    [{"color": '#ff8800"', "path": dot}], [{"color": "#ff8800", "path": ""}], [{"color": "#ff8800"}],
                    [{"color": "#ff8800", "path": "M1 1L2 2Z"}], [{"color": "#ff8800", "path": '"/><script>'}],
                    [{"color": "#ff8800", "path": dot, "x": 1}], "#ff8800", [None]):
            response = await self.publish(square(2), colors=bad)
            self.assertEqual(response.status_code, 422, bad)
            self.assertNotIn("script", response.text)

    async def test_colors_in_a_set(self):
        icon = {"filename": "my_abc123.svg", "name": "Nut", "path": SQUARE}
        colored = {**icon, "filename": "my_abc456.svg", "colors": [{"color": "#112233", "path": SQUARE}]}
        labels = [{"icons": [{"filename": entry["filename"]}]} for entry in (icon, colored)]
        item = (await self.publish_set(labels, [icon, colored])).json()
        stored = (await self.owner.get(f"/api/community/sets/{item['id']}")).json()["icons"]
        self.assertNotIn("colors", stored[0])
        self.assertEqual(stored[1]["colors"], [{"color": "#112233", "path": SQUARE}])
        bad = {**colored, "colors": [{"color": "#112233", "path": "M1 1Z"}]}
        self.assertEqual((await self.publish_set(labels, [icon, bad])).status_code, 422)

    async def test_the_largest_colored_icon_fits(self):
        def comb(start):
            return f"M{start}.01 1" + "".join(f"L{start + n % 9}.12 {n % 90 + 10}.34" for n in range(4500)) + "Z"

        self.assertGreater(len(comb(10)), 50_000)
        colors = [{"color": f"#00000{n}", "path": comb(10)} for n in range(4)]
        self.assertEqual((await self.publish(comb(10), colors=colors)).status_code, 201)

    async def test_text_is_normalised(self):
        item = (await self.publish(name="\uff22\uff4f\uff4c\uff54", group="\uff21\uff0f\uff22",
                                   tags=["\uff28\uff25\uff38", "hex"])).json()
        entry = (await self.review())["items"][0]
        self.assertEqual((entry["id"], entry["name"], entry["group"], entry["tags"]),
                         (item["id"], "Bolt", "A / B", ["hex"]))

    async def test_license_is_required_and_author_is_gone(self):
        for license_id in (None, "MIT", "cc0-1.0", True):
            for response in (await self.publish(license=license_id), await self.publish_set(license=license_id)):
                self.assertEqual(response.status_code, 422)
                self.assertEqual(response.json()["detail"],
                                 "Publishing needs your agreement to share it for free use.")
        for response in (await self.publish(author="Ann"), await self.publish_set(author="Ann")):
            self.assertEqual(response.status_code, 422)

    async def test_names_and_groups(self):
        for field, value in (("name", "a\x00b"), ("name", "a\nb"), ("name", "a\u202eb"), ("name", "a\u200bb"),
                             ("name", "a\ue000"), ("name", "   "), ("name", "x" * 61),
                             ("group", "a / b / c"), ("group", "a /"), ("group", "/"), ("group", "x" * 61)):
            with self.subTest(field=field, value=value):
                response = await self.publish(**{field: value})
                self.assertEqual(response.status_code, 422, response.text)
                self.assertIsInstance(response.json()["detail"], str)
        # A lone surrogate cannot even be encoded by the test client.
        response = await self.client.post(
            "/api/community/icons", content=b'{"name":"\\ud800","group":"g","path":"M1 1L9 1L9 9Z","license":"CC0-1.0"}',
            headers={"Content-Type": "application/json"})
        self.assertEqual(response.status_code, 422, response.text)
        response = await self.publish(extra="<b>")
        self.assertEqual(response.json(), {"detail": "The request is not valid."})
        await self.publish(square(1), group="Mechanical/Screws")
        await self.publish(square(2), group="  mechanical   /   SCREWS ")
        queue = (await self.review())["items"]
        self.assertEqual([icon["path"] for icon in queue], [square(1), square(2)])

    async def test_only_approved_items_decide_the_spelling_of_a_group(self):
        first = (await self.publish(square(1), group="sCREWS")).json()
        second = (await self.publish(square(2), group="Screws")).json()
        self.assertEqual([item["group"] for item in (await self.review())["items"]], ["sCREWS", "Screws"])
        await self.approve(second)
        await self.publish(square(3), group="SCREWS")
        self.assertEqual((await self.review())["items"][1]["group"], "Screws")
        await self.approve(first)
        self.assertEqual({icon["group"] for icon in (await self.listing())["icons"]}, {"Screws"})
        # Neither accents, wide letters nor invisible characters make a twin.
        twins = "Scr\u00e9ws", "S\u0327crews", "\uff33crews", "Scr\u034fews", "Screws\ufe0f", "\u017fcrews"
        for number, twin in enumerate(twins):
            self.assertEqual((await self.publish(square(10 + number), group=twin)).status_code, 201)
        self.assertEqual({item["group"] for item in (await self.review())["items"]}, {"Screws"})
        await self.publish(square(20), group="Screwz")
        self.assertEqual((await self.review())["items"][-1]["group"], "Screwz")

    async def test_names_need_something_visible(self):
        for value in ("\u3164", "\u2800\u2800", "\u034f", "\ufe0f", "\uffa0 \u115f", "\u0301"):
            for fields in ({"name": value}, {"group": value}, {"group": f"A / {value}"}, {"tags": [value]}):
                with self.subTest(fields=repr(fields)):
                    self.assertEqual((await self.publish(**fields)).status_code, 422)
        self.assertEqual((await self.publish(name="e\u0301 \u2605", tags=["+"])).status_code, 201)

    async def test_accents_and_invisible_characters(self):
        for value in ("a" + "\u0316" * 3, "Bo\u0323\u0316\u0317\u0316lt", "x\u20dd\u20de\u20df",
                      "a\u0316\u034f\u0316\u034f\u0316"):
            for fields in ({"name": value}, {"group": value}, {"tags": [value]}):
                self.assertEqual((await self.publish(**fields)).status_code, 422, repr(fields))
        await self.publish(name="Bo\u034flt \u2764\ufe0f\u3164", group="e\u034f\u0301",
                           tags=["\u0e17\u0e35\u0e48", "a\ufe00b"])
        item = (await self.review())["items"][0]
        self.assertEqual((item["name"], item["group"], item["tags"]),
                         ("Bolt \u2764", "\u00e9", ["\u0e17\u0e35\u0e48", "ab"]))

    async def test_set_labels_hold_only_what_is_seen(self):
        hidden = "buy\u200b at example\u202e"
        label = {
            "name": "secret name", "note": "secret", "leftLayout": "1", "rightLayout": "1",
            "texts": [hidden, "secret second line"],
            "icons": [{"filename": "my_abc123.svg", "name": "secret"}, {"filename": "my_def456.svg"}],
            "contentColor": "white", "backgroundColor": "see secret.example",
            "sections": [{"leftLayout": "0", "rightLayout": "0", "texts": ["secret"],
                          "icons": [{"filename": "my_def456.svg"}], "extra": "secret"}],
        }
        icons = [{"filename": f"my_{suffix}.svg", "name": f"Own {suffix}", "path": SQUARE}
                 for suffix in ("abc123", "def456")]
        item = (await self.publish_set([label], icons)).json()
        body = (await self.owner.get(f"/api/community/sets/{item['id']}")).json()
        self.assertNotIn("secret", json.dumps(body))
        self.assertEqual(body["labels"][0], {
            "leftLayout": "1", "rightLayout": "1", "texts": ["buy at example", ""], "contentColor": "white",
            "icons": [{"filename": "my_abc123.svg", "svg": "my_abc123.svg", "name": "Own abc123"}, None],
            "sections": [{"leftLayout": "0", "rightLayout": "0", "texts": ["", ""], "icons": [None, None]}]})
        self.assertEqual([icon["filename"] for icon in body["icons"]], ["my_abc123.svg"])
        for bad in ({"leftLayout": "9"}, {"rightLayout": []}, {"sections": [{}] * 4}, {"sections": ["x"]},
                    {"texts": "x"}, {"icons": [{"svg": "../x.svg"}]}):
            self.assertEqual((await self.publish_set([bad])).status_code, 422, bad)

    async def test_labels_that_the_page_would_refuse(self):
        fine = {"texts": ["M3"]}
        for bad in ({"size": "4u"}, {"size": 1}, {"size": ["1u"]}, {"labelShape": "round"}, {"leftLayout": "3"},
                    {"rightLayout": "3"}, {"iconSize": 9}, {"iconSize": 101}, {"iconSize": "50"}, {"iconSize": True},
                    {"textSize": 0}, {"copies": 0}, {"copies": 100}, {"copies": 1.5}, {"copies": "2"},
                    {"size": "custom", "customWidth": 7}, {"size": "custom", "customHeight": 61},
                    {"sections": [{"textSize": 9}]}, {"texts": ["\U0001f529" * 251]}):
            self.assertEqual((await self.publish_set([{**fine, **bad}])).status_code, 422, bad)
        label = {**fine, "size": "custom", "customWidth": 8, "customHeight": None, "labelShape": "plain", "copies": 99,
                 "iconSize": 10, "textSize": 99.5, "textAlign": "left", "contentColor": "#ABC", "backgroundColor": "url(x)"}
        other = {**fine, "size": "2u", "customWidth": 9999, "textAlign": "<b>", "copies": None}
        item = (await self.publish_set([label, other, {"texts": [" "]}, {"icons": [{"svg": "my_abc123.svg"}]}])).json()
        stored = (await self.owner.get(f"/api/community/sets/{item['id']}")).json()
        shown = {"leftLayout": "1", "rightLayout": "1", "texts": ["M3", ""], "icons": [None, None]}
        self.assertEqual(stored["labels"], [
            {**shown, "size": "custom", "customWidth": 8, "labelShape": "plain", "copies": 99, "iconSize": 10,
             "textSize": 99.5, "textAlign": "left", "contentColor": "#ABC"}, {**shown, "size": "2u"}])
        self.assertEqual(stored["count"], 2, "labels without anything on them are left out")
        self.assertEqual((await self.publish_set([{}])).status_code, 422)

    def test_the_label_rules_are_those_of_the_page(self):
        source = (Path(server.__file__).parent / "assets/js/label.js").read_text(encoding="utf-8")

        def block(name):
            """The keys and values of one object in CONFIG, with their numbers."""
            body = re.search(rf"\n    {name}: \{{(.*?)\n    \}}", source, re.DOTALL)[1]
            return re.findall(r"\n        '?([\w.]+)'?: \{(.*?)\}", body)

        def count(name, key):
            return {entry: int(re.search(rf"{key}: (\d)", rest)[1]) for entry, rest in block(name)}

        def limits(name):
            return tuple(map(int, re.search(rf"\n    {name}: \{{ min: (\d+), max: (\d+)", source).groups()))

        self.assertEqual(tuple(name for name, _ in block("baseSizes")), community.SIZES)
        self.assertEqual(tuple(name for name, _ in block("labelShapes")), community.LABEL_SHAPES)
        self.assertEqual(count("leftLayouts", "iconCount"), community.ICONS_SHOWN)
        self.assertEqual(count("rightLayouts", "textCount"), community.TEXTS_SHOWN)
        self.assertEqual(limits("customWidth"), community.CUSTOM_WIDTH)
        self.assertEqual(limits("customHeight"), community.CUSTOM_HEIGHT)
        for pattern, value in ((r"maxCopies: (\d+)", community.MAX_COPIES),
                               (r"maxSections: (\d+)", community.MAX_SECTIONS + 1),
                               (r"text\.length > (\d+)", community.MAX_TEXT_UNITS),
                               (r"value < (\d+) \|\| value > 100", community.PERCENT[0]),
                               (r"value < 10 \|\| value > (\d+)", community.PERCENT[1])):
            self.assertEqual(int(re.search(pattern, source)[1]), value, pattern)

    async def test_duplicate_icons(self):
        item = (await self.publish()).json()
        response = await self.publish("M 10,10 90 10 90 90 10 90 Z")
        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.json()["detail"], "This icon has already been published.")
        await self.owner.delete(f"/api/community/icons/{item['id']}")
        self.assertEqual((await self.publish()).status_code, 201)

    async def test_sets(self):
        label = {"id": "x", "preview": "p" * 100_000, "previewVersion": 3, "createdAt": 1, "updatedAt": 2,
                 "size": "1u", "texts": ["M3", ""], "icons": [{"name": "a", "filename": "my_abc123.svg"}],
                 "iconSize": 50.5, "flag": True}
        icon = {"filename": "my_abc123.svg", "name": "Nut", "path": "M 1 1 9 1 9 9 Z", "tags": [" HEX ", "hex"]}
        response = await self.publish_set([label], [icon], description="two\nlines")
        self.assertEqual(response.status_code, 201, response.text)
        item = response.json()
        self.assertEqual(set(item), {"id", "status"})
        url = f"/api/community/sets/{item['id']}"
        self.assertEqual((await self.client.get(url)).status_code, 404)
        owned = await self.owner.get(url)
        self.assertEqual(owned.status_code, 200)
        body = owned.json()
        self.assertEqual(body["description"], "two lines")
        self.assertEqual(body["count"], 1)
        self.assertEqual(sorted(body["labels"][0]),
                         ["iconSize", "icons", "leftLayout", "rightLayout", "size", "texts"])
        self.assertEqual(body["icons"], [{"filename": "my_abc123.svg", "name": "Nut", "path": "M1 1L9 1L9 9Z", "tags": ["hex"]}])
        queued = (await self.review("?kind=sets"))["items"][0]
        self.assertEqual(set(queued), {"id", "kind", "name", "description", "group", "count", "icon_count",
                                       "status", "reports", "reasons", "new_group", "created_at"})
        self.assertEqual((queued["count"], queued["icon_count"], queued["new_group"]), (1, 1, True))
        await self.owner.post(f"{url}/approve")
        self.assertEqual((await self.client.get(url)).status_code, 200)
        entry = (await self.listing())["sets"][0]
        self.assertEqual(set(entry), {"id", "name", "description", "group", "count", "created_at"})
        self.assertEqual((await self.owner.patch(url, json={"tags": ["x"]})).status_code, 422)
        response = await self.owner.patch(url, json={"name": "Renamed", "group": "Shed"})
        self.assertEqual((response.status_code, response.json()["group"]), (200, "Shed"))
        self.assertEqual((await self.listing())["sets"][0]["name"], "Renamed")
        self.assertEqual((await self.owner.delete(url)).status_code, 204)
        self.assertEqual((await self.owner.get(url)).status_code, 404)

    async def test_odd_sets(self):
        deep = "x"
        for _ in range(5):
            deep = [deep]
        bad_labels = [
            "text", ["list"], {f"k{i}": 1 for i in range(41)}, {"1bad": 1}, {"__proto__": 1},
            {"a": {"bad key": 1}}, {"a": "x" * 501}, {"a": "a\x00"}, {"a": [0] * 21}, {"a": deep},
            {"a": 2**60}, {f"k{i}": "y" * 500 for i in range(17)},
        ]
        for label in bad_labels:
            with self.subTest(label=str(label)[:40]):
                response = await self.publish_set([label])
                self.assertEqual(response.status_code, 422, response.text)
        for raw in ('NaN', 'Infinity', '1' + '0' * 400, '"\\ud800"', '[' * 100_000):
            body = '{"name":"n","group":"g","license":"CC0-1.0","labels":[{"a":%s}]}' % raw
            response = await self.client.post(
                "/api/community/sets", content=body.encode(), headers={"Content-Type": "application/json"})
            self.assertIn(response.status_code, {400, 422}, raw[:20])
        icon = {"filename": "my_abc123.svg", "name": "Nut", "path": SQUARE}
        for icons in ([icon, icon], [{**icon, "filename": "../x.svg"}], [{**icon, "path": "<svg>"}]):
            self.assertEqual((await self.publish_set(icons=icons)).status_code, 422)
        self.assertEqual((await self.publish_set([{"a": 1}] * 101)).status_code, 422)
        many = [{**icon, "filename": f"my_abc{n:03}.svg"} for n in range(31)]
        self.assertEqual((await self.publish_set(icons=many)).status_code, 422)
        shown = [{"icons": [{"filename": icon["filename"]}]} for icon in many[:30]]
        self.assertEqual((await self.publish_set(shown + [{"texts": ["x"]}] * 70, many[:30])).status_code, 201)
        self.assertEqual((await self.publish_set(description="x" * 301)).status_code, 422)
        self.assertEqual((await self.publish_set([{"texts": ["x"], "a": deep[0]}])).status_code, 201)

    async def test_cross_site_writes_are_refused(self):
        headers = {"Sec-Fetch-Site": "cross-site", "X-InfinityGrid": "1", **SYNC}
        for method, url in (("POST", "/api/community/icons"), ("POST", "/api/community/sets"),
                            ("DELETE", "/api/community/icons/0000000000000000"),
                            ("POST", "/api/community/icons/0000000000000000/approve"),
                            ("PATCH", "/api/community/icons/0000000000000000"),
                            ("POST", "/api/community/icons/0000000000000000/report"),
                            ("PUT", "/api/sync"), ("DELETE", "/api/sync"), ("POST", "/api/words")):
            for client in (self.client, self.owner):
                for site in ("cross-site", "same-site"):
                    response = await client.request(
                        method, url, headers={**headers, "Sec-Fetch-Site": site}, json={})
                    self.assertEqual(response.status_code, 403, url)
        self.assertEqual((await self.client.get("/api/community", headers=headers)).status_code, 200)
        response = await self.client.post(
            "/api/community/icons", headers={"Sec-Fetch-Site": "same-origin"},
            json={"name": "n", "group": "g", "path": SQUARE, "license": LICENSE})
        self.assertEqual(response.status_code, 201)

    async def test_oversized_and_chunked_bodies(self):
        async def chunks(size):
            for _ in range(size // 1024 + 2):
                yield b" " * 1024

        for method, url, limit in (("POST", "/api/community/icons", 320 * 1024),
                                   ("POST", "/api/community/sets", 1024 * 1024),
                                   ("PUT", "/api/sync", 2 * 1024 * 1024),
                                   ("POST", "/api/community/icons/0/approve", 8192),
                                   ("PATCH", "/api/community/icons/0", 8192)):
            with self.subTest(url=url):
                headers = {"Content-Type": "application/json", **SYNC}
                declared = await self.client.request(method, url, content=b" " * (limit + 1), headers=headers)
                self.assertEqual(declared.status_code, 413)
                chunked = await self.client.request(method, url, content=chunks(limit), headers=headers)
                self.assertEqual(chunked.status_code, 413)

    async def test_publishing_bucket_and_pending_cap(self):
        for number in range(community.PUBLISH_BURST):
            self.assertEqual((await self.publish(square(number))).status_code, 201)
        self.assertEqual((await self.publish(square(0))).status_code, 409)
        response = await self.publish(square(30))
        self.assertEqual(response.status_code, 429)
        self.assertEqual(response.headers["retry-after"], "60")
        # New sync collections have a budget of their own.
        body = {"base_revision": 0, "data": EMPTY}
        self.assertEqual((await self.client.put("/api/sync", headers=SYNC, json=body)).status_code, 200)
        self.clock.now += 60
        self.assertEqual((await self.publish(square(30))).status_code, 201)
        with patch.object(community, "MAX_PENDING", 21):
            response = await self.publish(square(31))
        self.assertEqual(response.status_code, 429)
        self.assertIn("waiting for review", response.json()["detail"])
        self.clock.now += 3600
        with patch.object(community, "MAX_ITEMS", 21):
            self.assertEqual((await self.publish(square(31))).status_code, 507)

    async def patch_icon(self, item, body):
        return await self.owner.patch(f"/api/community/icons/{item['id']}", json=body)

    async def test_tags(self):
        item = (await self.publish(tags=["  Hex   Nut ", "hex nut", "M3"])).json()
        self.assertEqual((await self.review())["items"][0]["tags"], ["hex nut", "m3"])
        await self.owner.post(f"/api/community/icons/{item['id']}/approve")
        self.assertEqual((await self.listing())["icons"][0]["tags"], ["hex nut", "m3"])
        for tags in ([""], ["x" * 41], ["a\u202eb"], ["a\nb"], ["t"] * 21, [1], "nut"):
            response = await self.publish(square(1), tags=tags)
            self.assertEqual(response.status_code, 422, repr(tags))
        self.assertEqual((await self.publish(square(1), tags=[f"{n}" + "\u00e9" * 38 for n in range(20)]))
                         .status_code, 201)

    async def test_edit(self):
        item = (await self.publish()).json()
        for body in ({}, {"path": SQUARE}, {"author": "x"}, {"name": ""}, {"group": "a/b/c"}, {"colors": []}):
            self.assertEqual((await self.patch_icon(item, body)).status_code, 422, body)
        response = await self.patch_icon(item, {"name": " New  name ", "tags": ["B"]})
        self.assertEqual((response.status_code, response.json()["status"]), (200, "pending"))
        self.assertNotIn("path", response.json())
        await self.approve(item)
        version = (await self.listing())["version"]
        self.assertEqual((await self.patch_icon(item, {"group": "Other"})).json()["status"], "approved")
        listed = await self.listing()
        self.assertNotEqual(listed["version"], version)
        entry = listed["icons"][0]
        self.assertEqual((entry["name"], entry["group"], entry["tags"]), ("New name", "Other", ["b"]))
        self.assertEqual((await self.patch_icon({"id": "0" * 16}, {"name": "n"})).status_code, 404)

    async def report(self, item, kind="icons", **kwargs):
        return await self.client.post(f"/api/community/{kind}/{item['id']}/report", **kwargs)

    async def test_review_pages_counts_and_new_groups(self):
        self.store.publish_limiter = RateLimiter(UNLIMITED, UNLIMITED)
        items = [(await self.publish(square(n), name=f"icon {n}")).json() for n in range(23)]
        page = await self.review()
        self.assertEqual(set(page), {"items", "total", "counts", "storage"})
        self.assertEqual((page["total"], len(page["items"])), (23, 20))
        self.assertEqual(page["items"][0]["name"], "icon 0")
        self.assertEqual(set(page["items"][0]), {"id", "kind", "name", "group", "tags", "path", "colors", "filename",
                                                 "status", "reports", "reasons", "new_group", "created_at"})
        self.assertTrue(page["items"][0]["new_group"])
        self.assertEqual([item["name"] for item in (await self.review("?offset=20"))["items"]],
                         ["icon 20", "icon 21", "icon 22"])
        await self.approve(items[0])
        await self.approve(items[1])
        approved = await self.review("?status=approved&kind=icons")
        self.assertEqual([item["name"] for item in approved["items"]], ["icon 1", "icon 0"])
        self.assertFalse((await self.review())["items"][0]["new_group"])
        await self.owner.delete(f"/api/community/icons/{items[1]['id']}")
        page = await self.review()
        self.assertEqual(page["counts"], {"pending": 21, "approved": 1, "reported": 0})
        self.assertEqual((await self.review("?kind=sets"))["total"], 0)
        storage = page["storage"]
        self.assertEqual(set(storage), {"used", "limit", "sync_used", "sync_limit", "sync_collections"})
        self.assertEqual((storage["limit"], storage["sync_limit"]), (256 * 2**20, 128 * 2**20))
        for query in ("?status=withdrawn", "?kind=x", "?offset=-1"):
            response = await self.owner.get(f"/api/community/review{query}")
            self.assertEqual(response.status_code, 422, query)

    async def test_large_pending_queue_is_capped_and_read_in_pages(self):
        data = json.dumps({"labels": [{"a": "x" * 500_000}], "icons": []})
        with contextlib.closing(sqlite3.connect(self.store.path)) as db, db:
            db.executemany(
                "INSERT INTO items (id, kind, status, name, grp, size, created_at, data)"
                " VALUES (?, 'sets', 'pending', 'big', 'g', 1000, ?, ?)",
                [(f"{n:016x}", n, data) for n in range(200)])
        tracemalloc.start()
        try:
            page = await self.review()
            peak = tracemalloc.get_traced_memory()[1]
        finally:
            tracemalloc.stop()
        self.assertEqual((page["total"], len(page["items"])), (200, 20))
        self.assertNotIn("labels", page["items"][0])
        self.assertLess(peak, 2 * 2**20, "100 MB of pending data must not be loaded")
        with contextlib.closing(sqlite3.connect(self.store.path)) as db, db:
            db.execute("DELETE FROM items")
        with patch.object(community, "MAX_PENDING_BYTES", 500):
            self.assertEqual((await self.publish()).status_code, 201)
            response = await self.publish_set([{"texts": ["x" * 500]}])
        self.assertEqual(response.status_code, 507)
        self.assertIn("review queue is full", response.json()["detail"])

    async def test_reports(self):
        item = (await self.publish()).json()
        self.assertEqual((await self.report(item)).status_code, 404, "pending items cannot be reported")
        await self.approve(item)
        for reason in range(7):
            response = await self.report(item, json={"reason": f"reason {reason}"})
            self.assertEqual(response.status_code, 204, response.text)
        self.assertEqual((await self.report(item)).status_code, 204, "the body is optional")
        self.assertEqual((await self.report(item, json={"reason": "x" * 201})).status_code, 422)
        self.assertEqual((await self.report({"id": "0" * 16})).status_code, 404)
        self.assertEqual(len((await self.listing())["icons"]), 1, "reports never hide anything")
        entry = (await self.review("?status=reported"))["items"][0]
        self.assertEqual((entry["reports"], entry["reasons"]), (8, [f"reason {n}" for n in range(2, 7)]))
        await self.approve(item)
        page = await self.review("?status=reported")
        self.assertEqual((page["total"], page["counts"]["reported"]), (0, 0))

    async def test_report_budget(self):
        item = (await self.publish()).json()
        await self.approve(item)
        for _ in range(community.REPORTS_PER_HOUR):
            self.assertEqual((await self.report(item)).status_code, 204)
        response = await self.report(item)
        self.assertEqual((response.status_code, response.headers["retry-after"]), (429, "120"))
        self.assertEqual((await self.publish(square(1))).status_code, 201)

    async def test_per_visitor_limits(self):
        self.use(self.make_store(client_ip_header="cf-connecting-ip"))

        def visitor(address):
            return {"CF-Connecting-IP": address}

        async def publish(number, address):
            return await self.client.post("/api/community/icons", headers=visitor(address), json={
                "name": "n", "group": "g", "path": square(number), "license": LICENSE})

        for number in range(10):
            self.assertEqual((await publish(number, "203.0.113.1")).status_code, 201)
        self.assertEqual((await publish(10, "203.0.113.1")).status_code, 429)
        self.assertEqual((await publish(10, "203.0.113.2")).status_code, 201)
        # One /48 is one visitor.
        self.store.publish_limiter = RateLimiter(UNLIMITED, UNLIMITED)
        for number in range(11, 21):
            self.assertEqual((await publish(number, f"2001:db8:1:{number:x}::1")).status_code, 201)
        self.assertEqual((await publish(21, "2001:db8:1::1")).status_code, 429)
        self.assertEqual((await publish(21, "2001:db8:2::1")).status_code, 201)
        # Twenty a day, however long the wait.
        statuses = []
        for number in range(22, 34):
            self.clock.now += 3600
            statuses.append((await publish(number, "203.0.113.1")).status_code)
        self.assertEqual(statuses, [201] * 10 + [429] * 2)
        response = await publish(40, "203.0.113.1")
        self.assertGreater(int(response.headers["retry-after"]), 0)

        for number in range(6):
            response = await self.client.put(
                "/api/sync", json={"base_revision": 0, "data": EMPTY},
                headers={"X-Sync-Code": "ABCDEFG"[number] * 32, **visitor("203.0.113.3")})
            self.assertEqual(response.status_code, 200 if number < 5 else 429)
        statuses = []
        for number in range(6, 13):
            self.clock.now += 3600
            statuses.append((await self.client.put(
                "/api/sync", json={"base_revision": 0, "data": EMPTY},
                headers={"X-Sync-Code": "ABCDEFGHIJKLMN"[number] * 32, **visitor("203.0.113.3")})).status_code)
        self.assertEqual(statuses, [200] * 5 + [429] * 2, "ten a day")

        item = {"id": (await self.review())["items"][0]["id"]}
        await self.approve(item)
        statuses = [(await self.report(item, headers=visitor("203.0.113.4"))).status_code for _ in range(11)]
        self.assertEqual(statuses, [204] * 10 + [429])
        for address in ("203.0.113.1", "2001:db8"):
            self.assertNotIn(address, self.database_text())
            self.assertNotIn(address, str(self.store.client_publish_limiter._buckets))

    async def test_without_the_setting_the_header_is_ignored(self):
        for number in range(11):
            response = await self.client.post(
                "/api/community/icons", headers={"CF-Connecting-IP": "203.0.113.1"},
                json={"name": "n", "group": "g", "path": square(number), "license": LICENSE})
            self.assertEqual(response.status_code, 201)

    async def test_a_database_of_another_version_is_left_alone(self):
        await self.publish()
        for version in (1, community.SCHEMA_VERSION + 1):
            with contextlib.closing(sqlite3.connect(self.store.path)) as db:
                db.execute(f"PRAGMA user_version = {version}")
            before = self.database_text()
            with self.assertLogs("community", "WARNING") as logs:
                self.assertFalse(self.make_store().available)
            self.assertIn("another version", logs.output[0])
            self.assertEqual(self.database_text(), before)

    async def test_full_storage(self):
        self.store.max_bytes = 1
        self.assertEqual((await self.publish()).status_code, 507)
        body = {"base_revision": 0, "data": EMPTY}
        self.assertEqual((await self.client.put("/api/sync", headers=SYNC, json=body)).status_code, 507)
        self.assertEqual((await self.listing())["mode"], "review")

    async def test_settings_from_environment(self):
        with patch.dict(os.environ, {"INFINITYGRID_PUBLISHING": "sometimes"}):
            with self.assertRaisesRegex(ValueError, "INFINITYGRID_PUBLISHING"):
                community.CommunitySettings.from_env(self.directory)
        for name in ("INFINITYGRID_DATA_MAX_MB", "INFINITYGRID_PUBLISH_PER_HOUR"):
            with patch.dict(os.environ, {name: "-1"}), self.assertRaisesRegex(ValueError, name):
                community.CommunitySettings.from_env(self.directory)


class ModeTests(CommunityTestCase):
    publishing = "open"

    async def test_an_unusable_folder_is_retried(self):
        blocker = self.directory.parent / "later"
        blocker.write_text("in the way")
        with self.assertLogs("community", "WARNING"):
            self.use(self.make_store(directory=blocker))
        self.assertEqual((await self.publish()).status_code, 503)
        blocker.unlink()
        self.clock.now += community.REOPEN_SECONDS - 1
        self.assertEqual((await self.listing())["mode"], "off")
        self.clock.now += 1
        self.assertEqual((await self.listing())["mode"], "open")
        self.assertEqual((await self.publish()).status_code, 201)
        self.assertEqual((await self.owner.get("/api/community/review")).status_code, 200)

    async def test_open_mode_lists_at_once_newest_first(self):
        version = (await self.listing())["version"]
        self.assertEqual((await self.publish(square(1), name="old")).json()["status"], "approved")
        await self.publish(square(2), name="new")
        listed = await self.listing()
        self.assertEqual(listed["mode"], "open")
        self.assertEqual([icon["name"] for icon in listed["icons"]], ["new", "old"])
        self.assertNotEqual(listed["version"], version)

    async def test_off_mode(self):
        await self.publish()
        self.use(self.make_store(publishing="off"))
        listed = await self.listing()
        self.assertEqual((listed["mode"], listed["sync"], len(listed["icons"])), ("off", True, 1))
        self.assertEqual((await self.publish(square(1))).status_code, 403)
        self.assertEqual((await self.publish_set()).status_code, 403)
        body = {"base_revision": 0, "data": EMPTY}
        self.assertEqual((await self.client.put("/api/sync", headers=SYNC, json=body)).status_code, 200)

    async def test_unusable_data_folder(self):
        blocker = self.directory.parent / "file"
        blocker.write_text("not a folder")
        with self.assertLogs("community", "WARNING"):
            self.use(self.make_store(directory=blocker / "data"))
        self.assertEqual(await self.listing(),
                         {"mode": "off", "sync": False, "version": "0", "license": LICENSE, "owner": False,
                          "words": False, "icons": [], "sets": []})
        self.assertEqual((await self.publish()).status_code, 503)
        self.assertEqual((await self.publish_set()).status_code, 503)
        self.assertEqual((await self.client.get("/api/sync", headers=SYNC)).status_code, 503)
        self.assertEqual((await self.client.delete("/api/sync", headers=SYNC)).status_code, 503)
        self.assertEqual((await self.client.post("/api/words", json={"name": "nut"})).status_code, 503)
        self.assertEqual((await self.owner.get("/api/community/review")).status_code, 503)
        self.assertEqual((await self.client.get("/icons/community_0000000000000000.svg")).status_code, 404)
        self.assertEqual((await self.client.get("/api/icons")).status_code, 200)
        self.assertEqual((await self.client.get("/healthz")).status_code, 200)

    @unittest.skipIf(not hasattr(os, "geteuid") or os.geteuid() == 0, "needs an unprivileged POSIX user")
    async def test_read_only_data_folder(self):
        os.chmod(self.directory, 0o500)
        self.addCleanup(os.chmod, self.directory, 0o700)
        with self.assertLogs("community", "WARNING"):
            self.assertFalse(self.make_store().available)


class SyncTests(CommunityTestCase):
    async def put(self, base, tags=(), headers=SYNC, epoch="current", **data):
        """``epoch`` defaults to the one this code was last given."""
        epochs = self.__dict__.setdefault("epochs", {})
        code = headers.get("X-Sync-Code")
        if epoch == "current":
            epoch = epochs.get(code) if base else None
        response = await self.client.put("/api/sync", headers=headers, json={
            "base_revision": base, "epoch": epoch, "data": {"tags": list(tags), "icons": [], **data}})
        if response.status_code == 200:
            epochs[code] = response.json()["epoch"]
        return response

    async def get(self, query="", headers=SYNC):
        return await self.client.get(f"/api/sync{query}", headers=headers)

    async def test_create_update_conflict_unchanged_delete(self):
        self.assertEqual((await self.get()).status_code, 404)
        response = await self.put(0, [{"a": 1}])
        epoch = response.json()["epoch"]
        self.assertRegex(epoch, "^[0-9a-f]{16}$")
        self.assertEqual((response.status_code, response.json()), (200, {"revision": 1, "epoch": epoch}))
        response = await self.get("?since=0")
        self.assertEqual(response.json(),
                         {"revision": 1, "epoch": epoch, "data": {"tags": [{"a": 1}], "icons": []}})
        self.assertEqual((await self.get("?since=1")).json(), {"revision": 1, "epoch": epoch, "unchanged": True})
        self.assertEqual((await self.put(1, [{"a": 2}])).json(), {"revision": 2, "epoch": epoch})
        for base, sent in ((1, epoch), (2, None), (2, "0" * 16), (0, None)):
            response = await self.put(base, [{"a": 3}], epoch=sent)
            self.assertEqual(response.status_code, 409, (base, sent))
            body = response.json()
            self.assertEqual((body["revision"], body["epoch"], body["data"]["tags"]), (2, epoch, [{"a": 2}]))
            self.assertIsInstance(body["detail"], str)
        self.assertEqual((await self.client.delete("/api/sync", headers=SYNC)).status_code, 204)
        self.assertEqual((await self.client.delete("/api/sync", headers=SYNC)).status_code, 404)

    async def test_a_stale_device_cannot_overwrite_a_recreated_collection(self):
        old = (await self.put(0, [{"a": "old"}])).json()["epoch"]
        await self.client.delete("/api/sync", headers=SYNC)
        response = await self.put(1, [{"a": "stale"}], epoch=old)
        self.assertEqual((response.status_code, response.json()),
                         (410, {"detail": "This synced collection no longer exists on the server."}))
        self.assertEqual((await self.get()).status_code, 404)
        new = (await self.put(0, [{"a": "new"}])).json()["epoch"]
        self.assertNotEqual(old, new)
        response = await self.put(1, [{"a": "stale"}], epoch=old)
        self.assertEqual((response.status_code, response.json()["epoch"]), (409, new))
        self.assertEqual((await self.get()).json()["data"]["tags"], [{"a": "new"}])

    async def test_concurrent_update_loses_exactly_once(self):
        await self.put(0)
        responses = await asyncio.gather(self.put(1, [{"a": 1}]), self.put(1, [{"a": 2}]))
        self.assertEqual(sorted(r.status_code for r in responses), [200, 409])

    async def test_unknown_codes_cost_a_real_user_nothing(self):
        await self.put(0)
        self.store.sync_limiter = RateLimiter(1, 1, clock=self.clock)
        for number in range(125):
            code = {"X-Sync-Code": f"{'A' * 29}{number:03}".translate(str.maketrans("0189", "WXYZ"))}
            self.assertEqual((await self.put(5, headers=code, epoch="x")).status_code, 410)
        self.assertEqual(len(self.store.collection_limiter._buckets), 0)
        self.assertEqual((await self.put(1)).status_code, 200)

    async def test_update_budgets(self):
        await self.put(0)
        other = {"X-Sync-Code": "B" * 32}
        await self.put(0, headers=other)
        revision = 1
        for _ in range(community.COLLECTION_UPDATES_PER_MINUTE):
            revision = (await self.put(revision)).json()["revision"]
        response = await self.put(revision)
        self.assertEqual((response.status_code, response.headers["retry-after"]), (429, "2"))
        self.assertEqual((await self.put(1, headers=other)).status_code, 200)
        self.clock.now += 60
        self.store.sync_limiter = RateLimiter(1, 1, clock=self.clock)
        self.assertEqual((await self.put(revision)).status_code, 200)
        self.assertEqual((await self.put(2, headers=other)).status_code, 429)

    async def test_new_collections_have_their_own_budget(self):
        codes = [{"X-Sync-Code": "A" * 30 + a + b} for a in "AB" for b in "ABCDEFGHIJKLMNO"]
        statuses = [(await self.put(0, headers=code)).status_code for code in codes[:21]]
        self.assertEqual(statuses, [200] * community.NEW_COLLECTIONS_BURST + [429])
        response = await self.client.post("/api/community/icons", json={
            "name": "n", "group": "g", "path": SQUARE, "license": LICENSE})
        self.assertEqual(response.status_code, 201)

    async def test_bad_codes_and_data(self):
        for headers in ({}, {"X-Sync-Code": "short"}, {"X-Sync-Code": CODE.lower()}):
            self.assertEqual((await self.put(0, headers=headers)).status_code, 422)
            self.assertEqual((await self.get(headers=headers)).status_code, 422)
        deep = "x"
        for _ in range(30):
            deep = [deep]
        for data in ({"tags": []}, {"tags": [], "icons": [], "x": 1}, {"tags": [1], "icons": []},
                     {"tags": [], "icons": [{}] * 501}, {"tags": [{}] * 2001, "icons": []},
                     {"tags": [{"a": deep}], "icons": []}):
            response = await self.client.put("/api/sync", headers=SYNC, json={"base_revision": 0, "data": data})
            self.assertEqual(response.status_code, 422, str(data)[:40])
        for raw in ("NaN", '"\\ud800"', '{"\\ud800":1}'):
            body = '{"base_revision":0,"data":{"tags":[{"a":%s}],"icons":[]}}' % raw
            response = await self.client.put(
                "/api/sync", content=body.encode(), headers={**SYNC, "Content-Type": "application/json"})
            self.assertEqual(response.status_code, 422, raw)

    async def test_icon_tags_are_optional_and_returned(self):
        icon_tags = [{"filename": "a.svg", "tags": ["x"]}]
        self.assertEqual((await self.put(0, icon_tags=icon_tags)).status_code, 200)
        self.assertEqual((await self.get()).json()["data"], {**EMPTY, "icon_tags": icon_tags})
        await self.put(1)
        self.assertEqual((await self.get()).json()["data"], EMPTY)
        for extra in ([{}] * 5001, [1], {"a": 1}):
            self.assertEqual((await self.put(2, icon_tags=extra)).status_code, 422)

    async def test_stored_compressed_with_a_size_limit(self):
        response = await self.put(0, [{"a": "x" * 1_000_000}])
        self.assertEqual(response.status_code, 200, response.text)
        with contextlib.closing(sqlite3.connect(self.store.path)) as db:
            size, blob = db.execute("SELECT size, data FROM sync").fetchone()
        self.assertEqual(size, len(blob))
        self.assertLess(size, 5000)
        self.assertEqual(len(json.loads(zlib.decompress(blob))["tags"][0]["a"]), 1_000_000)
        self.assertEqual((await self.get()).json()["data"]["tags"][0]["a"], "x" * 1_000_000)
        response = await self.put(1, [{"a": noise(600_000)}])
        self.assertEqual((response.status_code, response.json()["detail"]),
                         (413, "This collection is too large to sync."))

    async def test_sync_has_its_own_budget(self):
        self.assertEqual((await self.put(0)).status_code, 200)
        self.store.max_bytes = 512 * 1024
        big = [{"a": noise(300_000)}]
        response = await self.put(1, big)
        self.assertEqual((response.status_code, response.json()["detail"]),
                         (507, "The server's sync storage is full."))
        self.assertEqual((await self.publish_icon()).status_code, 201)
        self.store.max_bytes = 8 * 1024 * 1024
        self.assertEqual((await self.put(1, big)).status_code, 200)
        # Sync already over its half, after the operator lowered the budget.
        self.store.max_bytes = 200 * 1024
        self.assertEqual((await self.publish_icon(square(3))).status_code, 201)
        self.assertEqual((await self.put(0, headers={"X-Sync-Code": "B" * 32})).status_code, 507)
        self.assertEqual((await self.put(2)).status_code, 200, "shrinking is always allowed")

    async def publish_icon(self, path=SQUARE):
        return await self.client.post(
            "/api/community/icons", json={"name": "n", "group": "g", "path": path, "license": LICENSE})

    def set_times(self, created_days_ago, used_days_ago, code=CODE):
        now = int(time.time())
        with contextlib.closing(sqlite3.connect(self.store.path)) as db, db:
            db.execute("UPDATE sync SET created_at = ?, used_at = ? WHERE code_hash = ?",
                       (now - int(created_days_ago * 86400), now - int(used_days_ago * 86400),
                        hashlib.sha256(code.encode()).hexdigest()))

    def times(self):
        with contextlib.closing(sqlite3.connect(self.store.path)) as db:
            return db.execute("SELECT created_at, used_at FROM sync").fetchone()

    async def test_reads_are_recorded_once_a_day(self):
        await self.put(0)
        for used, saved in ((3, True), (1.01, True), (0.99, False), (0, False)):
            self.set_times(3, used)
            before = self.times()[1]
            self.assertEqual((await self.get("?since=1")).status_code, 200)
            self.assertEqual(self.times()[1] > before, saved, used)

    async def test_unused_collections_expire(self):
        ages = {"A": (15, 15), "B": (500, 399), "C": (500, 401)}
        for letter in ages:
            await self.put(0, headers={"X-Sync-Code": letter * 32})
        for letter, (created, used) in ages.items():
            self.set_times(created, used, letter * 32)
        await self.put(0, headers={"X-Sync-Code": "F" * 32})
        self.assertEqual(await self.present("ABC"), ["A", "B"])

    async def present(self, letters):
        return [letter for letter in letters
                if (await self.get(headers={"X-Sync-Code": letter * 32})).status_code == 200]

    async def test_nobody_makes_room_by_pushing_others_out(self):
        codes = {letter: {"X-Sync-Code": letter * 32} for letter in "ABCDE"}
        await self.put(0, [{"a": noise(100_000)}], headers=codes["A"])
        await self.put(0, headers=codes["B"])
        for letter in "AB":
            self.set_times(300, 300, letter * 32)
        with patch.object(community, "MAX_SYNC_COLLECTIONS", 2):
            response = await self.put(0, headers=codes["C"])
            self.assertEqual((response.status_code, response.json()["detail"]), (507, community.SYNC_FULL))
        # Three quarters are for new ones; those that exist may use the rest.
        self.store.max_bytes = 2 * 220_000
        self.assertEqual((await self.put(0, [{"a": noise(80_000)}], headers=codes["C"])).status_code, 507)
        self.assertEqual((await self.put(1, [{"a": noise(80_000)}], headers=codes["B"])).status_code, 200)
        self.assertEqual((await self.put(0, headers=codes["C"])).status_code, 507)
        self.assertEqual((await self.put(2, [{"a": 1}], headers=codes["B"])).status_code, 200)
        self.assertEqual(await self.present("ABC"), ["A", "B"])

    async def test_the_owner_removes_what_nobody_uses(self):
        owner = httpx.AsyncClient(transport=httpx.ASGITransport(app=server.app), headers={"X-InfinityGrid": "1"},
                                  base_url=f"http://localhost:{server.OWNER_PORT}")
        self.addAsyncCleanup(owner.aclose)
        for letter, used in (("A", 0), ("B", 1.5), ("C", 2.5), ("D", 31)):
            await self.put(0, headers={"X-Sync-Code": letter * 32})
            self.set_times(40, used, letter * 32)
        url = "/api/sync/unused?days="
        self.assertEqual((await self.client.delete(url + "2")).status_code, 404)
        self.assertEqual((await owner.delete(url + "2", headers={"X-InfinityGrid": ""})).status_code, 403)
        for days in ("1", "401", "-5", "x", ""):
            self.assertEqual((await owner.delete(url + days)).status_code, 422, days)
        self.assertEqual((await owner.delete("/api/sync/unused")).status_code, 422)
        self.assertEqual((await owner.delete(url + "30")).json(), {"removed": 1})
        self.assertEqual((await owner.delete(url + "2")).json(), {"removed": 1})
        self.assertEqual((await owner.delete(url + "400")).json(), {"removed": 0})
        self.assertEqual(await self.present("ABCD"), ["A", "B"])

    async def test_one_collection_is_read_so_often(self):
        await self.put(0)
        statuses = [(await self.get()).status_code for _ in range(community.COLLECTION_READS_PER_MINUTE + 1)]
        self.assertEqual(statuses, [200] * community.COLLECTION_READS_PER_MINUTE + [429])
        self.clock.now += 2
        self.assertEqual((await self.get("?since=1")).status_code, 200)
        self.assertEqual((await self.get(headers={"X-Sync-Code": "B" * 32})).status_code, 404)

    def test_unpacking_in_pieces(self):
        for data in (b"", b"x", noise(300_000).encode(), b"abc" * 700_000, b"\0" * 5_000_000,
                     b"y" * community.PIECE_BYTES, b"z" * (3 * community.PIECE_BYTES + 1)):
            for packed in (zlib.compress(data), gzip.compress(data)):
                pieces = list(community._unpacked(packed))
                self.assertEqual(b"".join(pieces), data)
                self.assertLessEqual(max(map(len, pieces)), community.PIECE_BYTES)

    async def test_big_answers_are_sent_in_pieces_to_a_few_at_a_time(self):
        self.use(self.make_store(client_ip_header="cf-connecting-ip"))
        await self.put(0, [{"a": "abc" * 600_000}])
        answers = []

        async def ask(address, method="GET", body=b"", stall=True):
            """The status, once it is known. A visitor who stalls takes no more than a piece."""
            pieces, status = [], asyncio.get_running_loop().create_future()
            incoming = [{"type": "http.request", "body": body}]

            async def receive():
                if not incoming:
                    await asyncio.Event().wait()
                return incoming.pop()

            async def send(message):
                if message["type"] == "http.response.start":
                    status.set_result(message["status"])
                    return
                pieces.append(message["body"])
                if stall and status.result() in {200, 409}:
                    await asyncio.Event().wait()

            headers = {"x-sync-code": CODE, "content-type": "application/json", "content-length": str(len(body)),
                       **({"cf-connecting-ip": address} if address else {"host": "localhost"})}
            answers.append((pieces, asyncio.create_task(server.app({
                "type": "http", "method": method, "path": "/api/sync", "raw_path": b"/api/sync", "query_string": b"",
                "headers": [(name.encode(), value.encode()) for name, value in headers.items()], "scheme": "http",
                "client": ("10.0.0.2", 1), "server": ("x", 3000 if address else server.OWNER_PORT),
                "http_version": "1.1", "asgi": {"spec_version": "2.3"}}, receive, send))))
            return await asyncio.wait_for(status, 5)

        old = json.dumps({"base_revision": 0, "data": {"tags": [{"mark": ["uploaded"]}], "icons": []}}).encode()
        with patch.object(community, "BIG_ANSWER_SECONDS", 1), patch.object(community, "MAX_BIG_ANSWERS", 4):
            self.assertEqual(await ask("203.0.113.1", "PUT", old), 409)
            self.assertEqual([await ask("203.0.113.1") for _ in range(3)], [200, 200, 429])
            gc.collect()
            kept = [value for value in gc.get_objects() if type(value) is dict and value.get("mark") == ["uploaded"]]
            self.assertEqual(kept, [], "an upload is forgotten while its answer is on the way")
            self.assertEqual([await ask(f"203.0.113.{n}") for n in (2, 3)], [200, 503])
            self.assertEqual(await ask("", stall=False), 200, "the owner is always let in")
            await asyncio.gather(*(task for _, task in answers))
            self.assertEqual(await ask("203.0.113.1", stall=False), 200, "the places are free again")
            await answers[-1][1]
        pieces = answers[-1][0]
        self.assertEqual(json.loads(b"".join(pieces))["data"]["tags"], [{"a": "abc" * 600_000}])
        self.assertLessEqual(max(map(len, pieces)), community.PIECE_BYTES)
        self.assertFalse(self.store.big_answers)

    async def test_restore_gives_every_collection_a_new_epoch(self):
        epoch = (await self.put(0, [{"a": "kept"}])).json()["epoch"]
        version = (await self.listing())["version"]
        backup = self.directory.parent / "backup.db"

        def run(*arguments):
            with patch.dict(os.environ, {"INFINITYGRID_DATA_DIR": str(self.directory)}), \
                    contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                return community.main(list(arguments))

        self.assertEqual(run("backup", str(backup)), 0)
        self.assertEqual(stat.S_IMODE(backup.stat().st_mode), 0o600)
        await self.put(1, [{"a": "newer"}])
        self.assertEqual(run("restore", str(backup)), 0)
        response = await self.put(2, [{"a": "from a device"}], epoch=epoch)
        self.assertEqual(response.status_code, 409)
        self.assertNotEqual(response.json()["epoch"], epoch)
        self.assertEqual((response.json()["revision"], response.json()["data"]["tags"]), (1, [{"a": "kept"}]))
        self.assertNotEqual((await self.listing())["version"], version)

        junk = self.directory.parent / "junk.db"
        junk.write_text("not a database")
        empty = self.directory.parent / "empty.db"
        sqlite3.connect(empty).close()
        for bad in (junk, empty, self.directory.parent / "missing.db"):
            self.assertEqual(run("restore", str(bad)), 1, bad)
        self.assertEqual(run("restore"), 2)
        self.assertEqual((await self.get()).json()["data"]["tags"], [{"a": "kept"}])
        self.assertEqual(sorted(path.name for path in self.directory.iterdir()), ["infinitygrid.db"])

    async def listing(self):
        return (await self.client.get("/api/community")).json()

    async def test_collection_cap(self):
        await self.put(0)
        with patch.object(community, "MAX_SYNC_COLLECTIONS", 1):
            self.assertEqual((await self.put(0, headers={"X-Sync-Code": "B" * 32})).status_code, 507)


# What version 2 of the application created.
V2_SCHEMA = """
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE items (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, status TEXT NOT NULL,
    name TEXT NOT NULL, grp TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
    tags TEXT NOT NULL DEFAULT '[]', count INTEGER NOT NULL DEFAULT 0,
    icon_count INTEGER NOT NULL DEFAULT 0, reports INTEGER NOT NULL DEFAULT 0,
    reasons TEXT NOT NULL DEFAULT '[]', size INTEGER NOT NULL, owner_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL, path TEXT, data TEXT);
CREATE INDEX items_status ON items (status, created_at);
CREATE INDEX items_group ON items (grp, status);
CREATE INDEX items_path ON items (path);
CREATE TABLE sync (
    code_hash TEXT PRIMARY KEY, epoch TEXT NOT NULL, revision INTEGER NOT NULL,
    created_at INTEGER NOT NULL, used_at INTEGER NOT NULL, size INTEGER NOT NULL,
    data BLOB NOT NULL);
PRAGMA user_version = 2;
"""


class MigrationTests(CommunityTestCase):
    def write_v2(self, path, bad=()):
        set_data = json.dumps({"labels": [{"texts": ["M3", ""]}], "icons": []})
        items = [
            ("a" * 16, "icons", "approved", "Old", "Nuts", "", '["hex"]', 0, 0, 2, '["why"]', 40, "h", 5, SQUARE, None),
            ("b" * 16, "icons", "approved", "New", "Nuts", "", "[]", 0, 0, 0, "[]", 40, "h", 5, square(1), None),
            ("c" * 16, "icons", "withdrawn", "Gone", "Nuts", "", "[]", 0, 0, 0, "[]", 40, "h", 6, square(2), None),
            ("d" * 16, "icons", "pending", "Waiting", "Bolts", "", "[]", 0, 0, 0, "[]", 40, "h", 7, square(3), None),
            ("e" * 16, "sets", "approved", "Kit", "Sets", "text", "[]", 1, 0, 0, "[]", 40, "h", 8, None, set_data),
            *bad,
        ]
        blob = zlib.compress(b'{"tags":[{"a":1}],"icons":[]}')
        with contextlib.closing(sqlite3.connect(path)) as db:
            db.executescript(V2_SCHEMA)
            with db:
                db.executemany(f"INSERT INTO items VALUES ({', '.join('?' * 16)})", items)
                db.execute("INSERT INTO sync VALUES (?, 'e', 4, 1, ?, ?, ?)",
                           (hashlib.sha256(CODE.encode()).hexdigest(), int(time.time()), len(blob), blob))
                db.executemany("INSERT INTO meta VALUES (?, ?)", [("instance", "abcd"), ("version", "7")])

    async def check(self):
        listed = await self.listing()
        self.assertEqual([(icon["name"], icon["tags"], icon["colors"]) for icon in listed["icons"]],
                         [("New", [], []), ("Old", ["hex"], [])])
        self.assertEqual([entry["description"] for entry in listed["sets"]], ["text"])
        kit = (await self.client.get(f"/api/community/sets/{'e' * 16}")).json()
        self.assertEqual(kit["labels"], [
            {"texts": ["M3", ""], "icons": [None, None], "leftLayout": "1", "rightLayout": "1"}])
        page = await self.review("?status=reported")
        self.assertEqual(page["counts"], {"pending": 1, "approved": 3, "reported": 1})
        self.assertEqual((page["items"][0]["path"], page["items"][0]["colors"], page["items"][0]["reasons"]),
                         (SQUARE, [], ["why"]))
        self.assertEqual((await self.client.get(f"/icons/community_{'c' * 16}.svg")).status_code, 404)
        synced = (await self.client.get("/api/sync", headers=SYNC)).json()
        self.assertEqual((synced["revision"], synced["data"]["tags"]), (4, [{"a": 1}]))
        colors = [{"color": "#aabbcc", "path": "M20 5H40V20Z"}]
        self.assertEqual((await self.publish(square(9), colors=colors)).status_code, 201)
        with contextlib.closing(sqlite3.connect(self.store.path)) as db:
            schema = sorted(row[0] for row in db.execute("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL"))
            self.assertEqual(db.execute("PRAGMA user_version").fetchone()[0], 3)
            self.assertEqual(db.execute("PRAGMA integrity_check").fetchone()[0], "ok")
        self.assertNotIn("owner_hash", "".join(schema))
        return schema

    async def test_version_2_is_brought_up_to_date(self):
        with contextlib.closing(sqlite3.connect(self.store.path)) as db:
            fresh = sorted(row[0] for row in db.execute("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL"))
        self.store.path.unlink()
        self.write_v2(self.store.path)
        self.use(self.make_store())
        self.assertEqual(await self.check(), fresh, "the same tables as in a new database")
        self.assertTrue(self.make_store().available, "a second start changes nothing")

    async def test_a_failed_migration_changes_nothing(self):
        self.store.path.unlink()
        self.write_v2(self.store.path)
        before = self.database_text()
        with patch.object(community, "_SCHEMA", community._SCHEMA + "; NONSENSE"), \
                self.assertLogs("community", "WARNING"):
            self.assertFalse(self.make_store().available)
        self.assertEqual(self.database_text(), before)
        self.use(self.make_store())
        await self.check()

    async def test_a_version_2_backup_can_be_restored(self):
        backup = self.directory.parent / "old.db"
        self.write_v2(backup)
        with contextlib.redirect_stdout(io.StringIO()):
            with patch.dict(os.environ, {"INFINITYGRID_DATA_DIR": str(self.directory)}):
                self.assertEqual(community.main(["restore", str(backup)]), 0)
        await self.check()

    def restore(self, backup):
        with contextlib.redirect_stdout(io.StringIO()) as output, \
                patch.dict(os.environ, {"INFINITYGRID_DATA_DIR": str(self.directory)}):
            self.assertEqual(community.main(["restore", str(backup)]), 0)
        return output.getvalue()

    async def test_bad_items_do_not_come_in(self):
        good = ["f" * 16, "icons", "approved", "Fine", "Nuts", "", "[]", 0, 0, 0, "[]", 40, "h", 9, square(8), None]
        label = '{"labels":[{"texts":["x"],"size":"%s"}],"icons":[]}'
        changes = [{0: "../x"}, {1: "pages"}, {3: "a\u202eb"}, {3: ""}, {4: "a/b/c"}, {6: '["x"'}, {6: "7"}, {9: "many"},
                   {10: '[{"a":1}]'}, {13: "soon"}, {14: 'M1 1"/><script>Z'}, {14: None}, {15: '[{"color":"red","path":"M1 1"}]'},
                   {15: json.dumps([{"color": "#ff0000", "path": "M100 100H120V120Z"}])}, {15: "[" * 100_000},
                   {1: "sets", 14: None, 15: label % "9u"}, {1: "sets", 14: None, 15: None}, {1: "sets", 14: None, 15: "[1]"},
                   {1: "sets", 14: None, 15: '{"labels":[{"texts":["x"]}],"icons":[],"name":"twice"}'}]
        bad = []
        for number, change in enumerate(changes):
            row = [f"{number:016x}", *good[1:]]
            for column, value in change.items():
                row[column] = value
            bad.append(tuple(row))
        backup = self.directory.parent / "old.db"
        self.write_v2(backup, bad)
        self.assertIn(f"{len(bad)} shared items were not valid and were left out", self.restore(backup))
        await self.check()
        # The same in a database of today, with a changed drawing.
        with contextlib.closing(sqlite3.connect(self.store.path)) as db, db:
            db.execute("UPDATE items SET path = 'M1 1Z' WHERE name = 'Old'")
            db.execute("UPDATE items SET colors = '[\"evil\"]', size = 0, count = 99")
        new = self.directory.parent / "new.db"
        community.backup(self.directory, new)
        self.assertIn("1 shared items were", self.restore(new))
        listed = await self.listing()
        self.assertEqual([(icon["name"], icon["colors"]) for icon in listed["icons"]], [("New", [])])
        self.assertEqual(listed["sets"][0]["count"], 1)
        # And when the server itself brings an old database up to date.
        self.store.path.unlink()
        self.write_v2(self.store.path, bad)
        with self.assertLogs("community", "WARNING") as logs:
            self.use(self.make_store())
        self.assertIn(f"{len(bad)} shared items were left out", logs.output[0])
        await self.check()

    async def test_checking_again_changes_nothing_that_is_fine(self):
        icon = {"filename": "my_abc123.svg", "name": "Nut", "path": SQUARE, "tags": ["hex"],
                "colors": [{"color": "#112233", "path": "M10 10C20 20 30 20 40 10L40 40Z"}]}
        label = {"size": "custom", "customWidth": 12.5, "texts": ["M3", "x"], "rightLayout": "2", "copies": 3,
                 "icons": [{"svg": "my_abc123.svg"}], "sections": [{"texts": ["y"], "textAlign": "left"}]}
        await self.publish_set([label], [icon], description="text")
        await self.publish(colors=icon["colors"], tags=["a", "b"], name="e\u0301")
        before = self.database_text()
        with contextlib.closing(sqlite3.connect(self.store.path, isolation_level=None)) as db:
            self.assertEqual(community._migrate(db, recheck=True), 0)
        self.assertEqual(self.database_text(), before)


if __name__ == "__main__":
    unittest.main()
