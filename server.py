"""The web server: the page and its files, the community store, sync and words.

One process listens on two ports. The public one is for everybody. The owner
door is for the owner, on the home network: only there can shared items be
approved, changed or deleted. Which door a request came through is the port of
the socket it arrived on; nothing a visitor sends can change that.

Environment:
``PORT``, ``HOST``                 public address (default 3000 on 0.0.0.0)
``INFINITYGRID_OWNER_PORT``        owner door (default 3001)
``INFINITYGRID_OWNER_HOST``        its address (default 127.0.0.1)
``INFINITYGRID_OWNER_HOSTNAMES``   more names the owner door may be opened by
``INFINITYGRID_AI_*``, ``OPENROUTER_*``   see words.py
Everything else is described in community.py and request_limits.py.
"""

import hashlib
import json
import logging
import mimetypes
import os
import re
import socket
from contextlib import asynccontextmanager
from pathlib import Path
from urllib.parse import urlsplit

import anyio
import uvicorn
from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from starlette.datastructures import MutableHeaders
from uvicorn.protocols.http.h11_impl import H11Protocol

import community
import words
from request_limits import OWNER, RequestLimitsMiddleware, is_local_address, positive_int, send_json

BASE_DIR = Path(__file__).parent.resolve()
ICONS_FOLDER = BASE_DIR / "Icons_SVG"
PORT = positive_int("PORT", 3000)
HOST = os.environ.get("HOST", "").strip() or "0.0.0.0"
OWNER_PORT = positive_int("INFINITYGRID_OWNER_PORT", 3001)
OWNER_HOST = os.environ.get("INFINITYGRID_OWNER_HOST", "").strip() or "127.0.0.1"
OWNER_HOSTNAMES = frozenset(
    name.strip().lower() for name in os.environ.get("INFINITYGRID_OWNER_HOSTNAMES", "").split(",") if name.strip())
if PORT == OWNER_PORT:
    raise ValueError("PORT and INFINITYGRID_OWNER_PORT must differ")
# Parsed at import so that a bad value stops startup.
COMMUNITY_SETTINGS = community.CommunitySettings.from_env(BASE_DIR / "data")
WORD_SETTINGS = words.WordSettings.from_env()
MAX_CONNECTIONS = 400
MAX_HEADER_BYTES = 16 * 1024
STUCK_SECONDS = 20

logger = logging.getLogger(__name__)

# Fonts must be served with their own types.
mimetypes.add_type("font/woff2", ".woff2")
mimetypes.add_type("font/ttf", ".ttf")


# --- The two doors ------------------------------------------------------------

# Names that only a home network gives out. Any other name could belong to a
# site that points it at this machine to talk to it through the owner's browser.
_LOCAL_SUFFIXES = (".local", ".lan", ".home", ".home.arpa", ".internal", ".localhost")
_HOST = re.compile(r"(?:\[([0-9a-f:.]+)\]|([a-z0-9._-]+))(?::[0-9]{1,5})?")
# A tunnel or reverse proxy on the same network has a local address too, but it
# leaves one of these behind.
_PROXY_HEADERS = ("cf-", "cdn-loop", "forwarded", "x-forwarded-", "x-real-ip", "via")
_READING = {"GET", "HEAD"}

# The page loads only its own files; icons and previews are data: or blob: images.
_PAGE_CSP = (
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; "
    "font-src 'self' data:; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; "
    "object-src 'none'; frame-ancestors 'none'"
)
# For whoever opens an icon or an API answer as if it were a page.
_FILE_CSP = "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; sandbox"
_SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "same-origin",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Permissions-Policy": "camera=(), geolocation=(), microphone=(), payment=(), usb=()",
}


def _is_local_host(host: str) -> bool:
    match = _HOST.fullmatch(host.lower())
    if match is None:
        return False
    address, name = match.groups()
    return (is_local_address(address or name) or name is not None and
            ("." not in name or name.endswith(_LOCAL_SUFFIXES) or name in OWNER_HOSTNAMES))


def _owner_door_problem(request: Request) -> str | None:
    """Why this request may not use the owner door. The text is for the log."""
    hosts = request.headers.getlist("host")
    if request.client is None or not is_local_address(request.client.host):
        return "the address is not a local one"
    if any(name.startswith(_PROXY_HEADERS) for name in request.headers):
        return "it came through a proxy or tunnel"
    if len(hosts) != 1 or not _is_local_host(hosts[0]):
        return "the name in the address bar is not a local one"
    if request.method not in _READING:
        origins = request.headers.getlist("origin")
        if any(urlsplit(origin).netloc.lower() != hosts[0].lower() for origin in origins):
            return "it was sent by the page of another site"
    return None


def _cache_policy(request: Request, status: int) -> str:
    path = request.url.path
    if status not in {200, 304} or path.startswith("/api/"):
        # Also keeps a proxy from remembering "not found" for a new icon.
        return "no-store"
    if path.startswith("/icons/") and "/community_" not in path:
        # The page changes v whenever the icon catalog changes.
        return "public, max-age=86400, immutable" if request.query_params.get("v") else "no-cache"
    if path.startswith(("/assets/js/", "/assets/css/")):
        # Only for the current v: a proxy must not remember this file as the next version's.
        return "public, max-age=86400, immutable" if request.query_params.get("v") == assets_version() else "no-cache"
    return "public, max-age=86400" if path.startswith("/assets/") else "no-cache"


class Doors:
    """Tell the owner door from the public one, and put the headers on every answer."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        request = Request(scope)
        path = scope["path"]

        async def send_with_headers(message):
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                headers.update(_SECURITY_HEADERS)
                headers["Cache-Control"] = _cache_policy(request, message["status"])
                if path == "/":
                    headers["Content-Security-Policy"] = _PAGE_CSP
                elif not path.startswith("/assets/"):
                    headers["Content-Security-Policy"] = _FILE_CSP
            await send(message)

        # uvicorn asks the socket itself for this address, never a header.
        is_owner_door = (scope.get("server") or (None, None))[1] == OWNER_PORT
        scope[OWNER] = is_owner_door
        if is_owner_door and (problem := _owner_door_problem(request)):
            logger.warning("The owner door refused a request: %s", problem)
            await send_json(send_with_headers, 403, "This door is only for the owner, on the home network.")
        elif (request.method not in _READING
              and request.headers.get("sec-fetch-site", "same-origin").lower() not in {"same-origin", "none"}):
            await send_json(send_with_headers, 403, "Cross-site requests are not allowed.")
        else:
            await self.app(scope, receive, send_with_headers)


# --- The app --------------------------------------------------------------------

@asynccontextmanager
async def lifespan(app: FastAPI):
    # Tests install their own before starting the app.
    if getattr(app.state, "community", None) is None:
        app.state.community = community.Store(COMMUNITY_SETTINGS.directory, COMMUNITY_SETTINGS)
    yield


app = FastAPI(title="InfinityGrid Sticker Designer", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
app.state.words = words.Words(WORD_SETTINGS)
# The last one added is the first to see a request. Icons, scripts and the label
# font compress to a fraction of their size.
app.add_middleware(GZipMiddleware, minimum_size=1024, compresslevel=6)
app.add_middleware(RequestLimitsMiddleware, client_ip_header=COMMUNITY_SETTINGS.client_ip_header)
app.add_middleware(Doors)


@app.exception_handler(RequestValidationError)
async def invalid_request(request: Request, error: RequestValidationError):
    """A sentence, instead of echoing the input back."""
    return JSONResponse(status_code=422, content={"detail": "The request is not valid."})


def _catalog(folder: Path, suffix: str) -> tuple[list[str], str]:
    """The files in a folder and a fingerprint that changes when one is added, edited, renamed or removed."""
    entries = []
    for path in folder.iterdir():
        if path.suffix.lower() != suffix or not path.is_file():
            continue
        try:
            info = path.stat()
        except FileNotFoundError:
            # The folder may be refreshed while it is being read.
            continue
        entries.append((path.name, info.st_size, info.st_mtime_ns))
    entries.sort()
    fingerprint = hashlib.sha256(json.dumps(entries).encode("utf-8")).hexdigest()[:16]
    return [entry[0] for entry in entries], fingerprint


def get_icon_catalog():
    icons, fingerprint = _catalog(ICONS_FOLDER, ".svg")
    return icons, f"{len(icons)}-{fingerprint}"


def assets_version() -> str:
    """One version for all scripts and styles, because they only work together."""
    return "-".join(_catalog(BASE_DIR / "assets" / kind, f".{kind}")[1][:8] for kind in ("js", "css"))


@app.get("/api/icons")
def list_icons():
    icons, version = get_icon_catalog()
    return {"files": icons, "version": version}


@app.get("/healthz")
def health():
    return {"status": "ok"}


app.include_router(community.router)
app.include_router(community.owner_router)
app.include_router(words.router)


class IconFiles(StaticFiles):
    """Serve icons only: the folder also holds notes and editor settings.

    ``community_<id>.svg`` is built from the community database instead."""

    async def get_response(self, path, scope):
        if not path.lower().endswith(".svg"):
            raise HTTPException(status_code=404)
        if path.startswith("community_") and scope["method"] in _READING:
            store = getattr(app.state, "community", None)
            svg = await anyio.to_thread.run_sync(store.icon_svg, path) if store else None
            if svg is None:
                raise HTTPException(status_code=404)
            return Response(svg, media_type="image/svg+xml")
        return await super().get_response(path, scope)


app.mount("/icons", IconFiles(directory=ICONS_FOLDER))
app.mount("/assets", StaticFiles(directory=BASE_DIR / "assets"))


@app.api_route("/", methods=["GET", "HEAD"])
def page():
    """The page asks for each script and style by version. Without it, a browser or
    Cloudflare that keeps files for hours would mix old and new ones after an update."""
    html = (BASE_DIR / "index.html").read_text(encoding="utf-8")
    return HTMLResponse(re.sub(r'(="/assets/(?:js|css)/[^"?]+)"', rf'\1?v={assets_version()}"', html))


def _serve_file(route: str, filename: str) -> None:
    @app.api_route(route, methods=["GET", "HEAD"])
    async def serve():
        return FileResponse(BASE_DIR / filename)


_serve_file("/favicon.ico", "favicon.svg")
_serve_file("/favicon.svg", "favicon.svg")
_serve_file("/AppIcon.png", "AppIcon.png")


class Connection(H11Protocol):
    """Hangs up on a visitor who does not take the answer: it waits in memory."""

    def pause_writing(self) -> None:
        super().pause_writing()
        self.stuck = self.loop.call_later(STUCK_SECONDS, self.transport.abort)

    def resume_writing(self) -> None:
        self.stuck.cancel()
        super().resume_writing()


def _listen(host: str, port: int) -> socket.socket:
    try:
        return socket.create_server((host, port), family=socket.AF_INET6 if ":" in host else socket.AF_INET)
    except OSError as exc:
        raise SystemExit(f"Cannot listen on {host}, port {port}: {exc.strerror}") from None


def main() -> None:
    sockets = [_listen(HOST, PORT), _listen(OWNER_HOST, OWNER_PORT)]
    print(f"InfinityGrid: http://localhost:{PORT}", flush=True)
    print(f"Owner door:   http://localhost:{OWNER_PORT}", flush=True)
    uvicorn.Server(uvicorn.Config(
        app, http=Connection, ws="none", proxy_headers=False, server_header=False, access_log=False,
        limit_concurrency=MAX_CONNECTIONS, h11_max_incomplete_event_size=MAX_HEADER_BYTES,
        timeout_graceful_shutdown=10,
    )).run(sockets=sockets)


if __name__ == "__main__":
    main()
