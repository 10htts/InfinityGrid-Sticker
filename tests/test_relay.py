"""The gate: what it forwards, and what it refuses."""

import asyncio
import contextlib
import io
import unittest
from unittest.mock import patch

import relay


class RelayTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.arrived = 0

        async def far(reader, writer):
            # Answers only after the other side has said that it is done.
            self.arrived += 1
            data = await reader.read()
            writer.write(b"got " + data)
            await writer.drain()
            writer.close()

        self.target = await self.serve(far)
        self.port = await self.serve(relay.route(("127.0.0.1", self.target)))

    async def serve(self, handler):
        server = await asyncio.start_server(handler, "127.0.0.1", 0)
        self.addCleanup(server.close)
        return server.sockets[0].getsockname()[1]

    async def connect(self, port=None):
        reader, writer = await asyncio.open_connection("127.0.0.1", port or self.port)
        self.addCleanup(writer.close)
        return reader, writer

    async def read_to_end(self, reader):
        try:
            return await asyncio.wait_for(reader.read(), 5)
        except ConnectionResetError:
            return b""

    async def ask(self, text=b"hello", port=None):
        reader, writer = await self.connect(port)
        writer.write(text)
        writer.write_eof()
        return await self.read_to_end(reader)

    async def test_forwards_both_ways_and_keeps_half_closed_connections(self):
        big = b"x" * 3_000_000
        self.assertEqual(await self.ask(big), b"got " + big)
        self.assertEqual(await asyncio.gather(*(self.ask(b"%d" % n) for n in range(20))),
                         [b"got %d" % n for n in range(20)])

    async def test_refuses_public_peers_before_connecting(self):
        with patch.object(relay, "is_local_address", return_value=False) as check:
            self.assertEqual(await self.ask(), b"")
        check.assert_called_once_with("127.0.0.1")
        self.assertEqual(self.arrived, 0)
        self.assertEqual(await self.ask(), b"got hello")

    async def test_the_number_of_connections_is_limited(self):
        with patch.object(relay, "MAX_CONNECTIONS", 2):
            held = [await self.connect() for _ in range(2)]
            for _ in range(50):
                if self.arrived == 2:
                    break
                await asyncio.sleep(0.02)
            self.assertEqual(await self.ask(), b"")
            for reader, writer in held:
                writer.write_eof()
                self.assertEqual(await self.read_to_end(reader), b"got ")
            await asyncio.sleep(0.05)
            self.assertEqual(await self.ask(), b"got hello", "the places are free again")

    async def test_idle_connections_end(self):
        with patch.object(relay, "IDLE_SECONDS", 0.2):
            reader, writer = await self.connect()
            for _ in range(4):
                writer.write(b".")
                await asyncio.sleep(0.1)
            self.assertFalse(reader.at_eof(), "it was not idle so far")
            self.assertEqual(await self.read_to_end(reader), b"")

    async def test_a_dead_target_just_hangs_up(self):
        gone = await asyncio.start_server(lambda reader, writer: None, "127.0.0.1", 0)
        port = gone.sockets[0].getsockname()[1]
        gone.close()
        await gone.wait_closed()
        door = await self.serve(relay.route(("127.0.0.1", port)))
        self.assertEqual(await self.ask(port=door), b"")

    def test_it_leads_to_two_places_only(self):
        self.assertEqual(relay.ROUTES, {3001: ("app", 3001), 3002: ("openrouter.ai", 443)})

    def test_the_owner_door_opens_on_local_ipv4_addresses_only(self):
        for address in ("127.0.0.1", "192.168.1.10", "10.0.0.3"):
            self.assertEqual(set(relay.open_routes(address)), {3001, 3002}, address)
        for address in ("0.0.0.0", "::", "::1", "fd00::1", "::ffff:192.168.1.1", "[::]", "8.8.8.8", "100.64.0.2",
                        "nas"):
            with contextlib.redirect_stdout(io.StringIO()) as output:
                self.assertEqual(set(relay.open_routes(address)), {3002}, address)
            self.assertIn("The owner door stays closed", output.getvalue())


if __name__ == "__main__":
    unittest.main()
