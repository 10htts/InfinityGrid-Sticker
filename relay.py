"""The gate between the app, which has no way in or out, and the two it needs.

``:3001`` leads to the owner door of the app, for devices on the home network.
``:3002`` leads to openrouter.ai and nowhere else, for the word suggestions. The
encryption runs from the app to OpenRouter, so this process sees no secrets.

It forwards bytes only for peers with a local address. The app checks the rest.

``INFINITYGRID_LAN_ADDRESS`` is the address of this computer that Docker opens
the owner door on. Unless it is a local IPv4 address, the door stays closed: on
every other address, Docker can make visitors from the internet look local.
"""

import asyncio
import os

from request_limits import is_local_address

OWNER_PORT = 3001
ROUTES = {OWNER_PORT: ("app", 3001), 3002: ("openrouter.ai", 443)}
MAX_CONNECTIONS = 64  # on each route
CONNECT_SECONDS = 5
IDLE_SECONDS = 60


async def _copy(reader, writer, timeout) -> None:
    while data := await reader.read(65536):
        timeout.reschedule(asyncio.get_running_loop().time() + IDLE_SECONDS)
        writer.write(data)
        await writer.drain()
    # This side has said everything; the other may still be answering.
    writer.write_eof()


async def _connect(reader, writer, target) -> None:
    async with asyncio.timeout(CONNECT_SECONDS) as timeout:
        far_reader, far_writer = await asyncio.open_connection(*target)
        timeout.reschedule(asyncio.get_running_loop().time() + IDLE_SECONDS)
        try:
            async with asyncio.TaskGroup() as both_ways:
                both_ways.create_task(_copy(reader, far_writer, timeout))
                both_ways.create_task(_copy(far_reader, writer, timeout))
        finally:
            far_writer.close()


def route(target):
    """A connection handler that leads to ``target``, a pair of host and port."""
    connected = 0

    async def handle(reader, writer) -> None:
        nonlocal connected
        peer = writer.get_extra_info("peername")
        try:
            if peer and is_local_address(peer[0]) and connected < MAX_CONNECTIONS:
                connected += 1
                try:
                    await _connect(reader, writer, target)
                finally:
                    connected -= 1
        except* OSError:  # refused, reset or timed out
            writer.transport.abort()
        finally:
            writer.close()

    return handle


def open_routes(lan_address: str) -> dict:
    if ":" not in lan_address and is_local_address(lan_address):
        return ROUTES
    print("The owner door stays closed: INFINITYGRID_LAN_ADDRESS must be this computer's own IPv4 address on the"
          " home network, such as 192.168.1.10.", flush=True)
    return {port: target for port, target in ROUTES.items() if port != OWNER_PORT}


async def main() -> None:
    routes = open_routes(os.environ.get("INFINITYGRID_LAN_ADDRESS", "").strip() or "127.0.0.1")
    servers = [await asyncio.start_server(route(target), "0.0.0.0", port) for port, target in routes.items()]
    await asyncio.gather(*(server.serve_forever() for server in servers))


if __name__ == "__main__":
    asyncio.run(main())
