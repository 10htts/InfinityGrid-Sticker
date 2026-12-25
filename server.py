import json
import os
import re
import hashlib
import logging
import math
import subprocess
import sys
import tempfile
import time
import mimetypes
import xml.etree.ElementTree as ET
from contextlib import asynccontextmanager
from dataclasses import asdict
from pathlib import Path
from typing import Annotated, Literal
import anyio
from fastapi import FastAPI, Request, HTTPException, Form, File, UploadFile
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from pydantic import BaseModel, ConfigDict, Field
import uvicorn
from request_limits import EXPORT_PATHS, RequestLimitSettings, RequestLimitsMiddleware
from threemf import DEFAULT_BASE_COLOR, DEFAULT_CONTENT_COLOR

PORT = int(os.environ.get("PORT", "3000"))
HOST = os.environ.get("HOST", "0.0.0.0")
BASE_DIR = Path(__file__).parent.resolve()
ICONS_FOLDER = BASE_DIR / "Icons_SVG"
MAX_SVG_BYTES = 2 * 1024 * 1024
MAX_PENDING_EXPORTS = 8
MAX_BATCH_LABELS = 100
MAX_OUTPUT_BYTES = 24 * 1024 * 1024
HEX_COLOR = r"^#[0-9a-fA-F]{6}$"


def _positive_timeout(name: str, default: float) -> float:
    value = os.environ.get(name, str(default)).strip()
    try:
        parsed = float(value)
    except ValueError:
        raise ValueError(f"{name} must be a finite positive number") from None
    if not math.isfinite(parsed) or parsed <= 0:
        raise ValueError(f"{name} must be a finite positive number")
    return parsed


CAD_WORK_TIMEOUT_SECONDS = _positive_timeout("CAD_WORK_TIMEOUT_SECONDS", 75.0)
CAD_REQUEST_TIMEOUT_SECONDS = _positive_timeout("CAD_REQUEST_TIMEOUT_SECONDS", 85.0)
logger = logging.getLogger(__name__)


class CADWorkerTimeout(TimeoutError):
    """Raised when an isolated CAD process exceeds its work deadline."""


class CADWorkerCrashed(RuntimeError):
    """Raised when an isolated CAD process exits without a result."""


class CADWorkerFailed(RuntimeError):
    """Raised when a worker rejects geometry or cannot write its output."""

# Ensure font files under /assets are served with correct MIME types.
mimetypes.add_type("font/woff2", ".woff2")
mimetypes.add_type("font/ttf", ".ttf")
mimetypes.add_type("font/otf", ".otf")

@asynccontextmanager
async def lifespan(app: FastAPI):
    # Keep CAD operations serial: OpenCascade work is expensive and can retain
    # substantial memory. Waiting exports must not occupy API worker threads.
    app.state.export_limiter = anyio.CapacityLimiter(1)
    app.state.export_slots = anyio.Semaphore(MAX_PENDING_EXPORTS)
    yield


app = FastAPI(title="InfinityGrid Sticker Designer API", lifespan=lifespan)

@app.middleware("http")
async def response_policy(request: Request, call_next):
    if request.url.path in EXPORT_PATHS:
        content_length = request.headers.get("content-length")
        # Allow room for the multipart fields in addition to the SVG itself.
        if content_length and content_length.isdigit() and int(content_length) > MAX_SVG_BYTES + 64 * 1024:
            return JSONResponse(status_code=413, content={"detail": "SVG upload is too large (maximum 2 MB)."})
    response = await call_next(request)
    if request.url.path.startswith("/icons/") and response.status_code in {200, 304}:
        # The frontend changes v whenever the icon catalog changes.
        response.headers["Cache-Control"] = (
            "public, max-age=86400, immutable" if request.query_params.get("v") else "no-cache"
        )
    elif request.url.path in {"/", "/api/icons"} or request.url.path.startswith(("/assets/js/", "/assets/css/")):
        response.headers["Cache-Control"] = "no-cache"
    elif request.url.path.startswith("/assets/") and response.status_code in {200, 304}:
        response.headers["Cache-Control"] = "public, max-age=86400"
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Referrer-Policy"] = "same-origin"
    response.headers["X-Frame-Options"] = "SAMEORIGIN"
    return response


# Setup CORS
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)
# Icons, scripts and the label font compress to a fraction of their size.
app.add_middleware(GZipMiddleware, minimum_size=1024)
app.add_middleware(
    RequestLimitsMiddleware,
    **asdict(RequestLimitSettings.from_env()),
)

def get_icon_catalog():
    """Read one consistent catalog; renames and edits both invalidate its version."""
    if not ICONS_FOLDER.exists():
        return [], "0-0"
    entries = []
    for path in ICONS_FOLDER.iterdir():
        if path.suffix.lower() != ".svg" or not path.is_file():
            continue
        try:
            info = path.stat()
        except FileNotFoundError:
            # A live icon-library refresh may remove a file during enumeration.
            continue
        entries.append((path.name, info.st_size, info.st_mtime_ns))
    entries.sort()
    fingerprint = hashlib.sha256(json.dumps(entries, ensure_ascii=True).encode("utf-8")).hexdigest()[:16]
    return [entry[0] for entry in entries], f"{len(entries)}-{fingerprint}"


def get_icon_files():
    return get_icon_catalog()[0]

def get_icons_version():
    """Version token that changes when icon files are added/updated/removed."""
    return get_icon_catalog()[1]

@app.get("/api/icons")
def list_icons():
    """API endpoint to list available icons."""
    icons, version = get_icon_catalog()
    return JSONResponse(content={"files": icons, "version": version})

async def _read_svg_upload(svg_file: UploadFile):
    try:
        raw = await svg_file.read(MAX_SVG_BYTES + 1)
    finally:
        await svg_file.close()
    if len(raw) > MAX_SVG_BYTES:
        raise HTTPException(status_code=413, detail="SVG upload is too large (maximum 2 MB).")
    try:
        svg_text = raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise HTTPException(status_code=422, detail="SVG must be UTF-8 encoded.") from None
    return _validate_svg(svg_text)


def _validate_svg(svg_text: str) -> str:
    if "<!DOCTYPE" in svg_text.upper() or "<!ENTITY" in svg_text.upper():
        raise HTTPException(status_code=422, detail="SVG document types and entities are not supported.")
    try:
        root = ET.fromstring(svg_text)
    except ET.ParseError:
        raise HTTPException(status_code=422, detail="Upload a valid SVG document.") from None
    if root.tag not in {"svg", "{http://www.w3.org/2000/svg}svg"}:
        raise HTTPException(status_code=422, detail="The uploaded document must have an SVG root element.")
    for node in root.iter():
        if node.tag.rsplit("}", 1)[-1] in {"image", "script", "foreignObject"}:
            raise HTTPException(status_code=422, detail="SVG must contain self-contained vector geometry.")
        for attr, value in node.attrib.items():
            if attr.rsplit("}", 1)[-1] == "href" and not value.startswith("#"):
                raise HTTPException(status_code=422, detail="External SVG references are not supported.")
    return svg_text


def _terminate_cad_process(process):
    """Stop a child and reap it, escalating when terminate is ineffective."""
    if process.poll() is not None:
        return
    try:
        process.terminate()
        process.wait(timeout=1.0)
    except (subprocess.TimeoutExpired, OSError):
        try:
            process.kill()
        except OSError:
            pass
        try:
            process.wait(timeout=1.0)
        except (subprocess.TimeoutExpired, OSError):
            logger.error("CAD worker process could not be reaped (pid=%s)", process.pid)


def _start_cad_process(request_path: Path):
    """Start the worker with no inherited stdio or visible Windows console."""
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
    return subprocess.Popen(
        [sys.executable, str(BASE_DIR / "cad_worker.py"), str(request_path)],
        cwd=str(BASE_DIR),
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        creationflags=flags,
        close_fds=(os.name != "nt"),
    )


async def _run_isolated_export(format_name, labels, style):
    """Build one or more labels in a disposable child process.

    Only a small JSON status file crosses the process boundary. The potentially
    large STEP/3MF payload stays in a private temporary output file.
    """
    with tempfile.TemporaryDirectory(prefix="infinitygrid-cad-") as temp_dir:
        temp_path = Path(temp_dir)
        output_path = temp_path / f"export.{format_name}"
        status_path = temp_path / "status.json"
        request_path = temp_path / "request.json"
        request_path.write_text(
            json.dumps({
                "format": format_name,
                "output_path": str(output_path),
                "status_path": str(status_path),
                "labels": labels,
                "style": style,
            }),
            encoding="utf-8",
        )

        # Start-up is part of the native work budget. This matters on a cold
        # Windows interpreter where importing the CAD stack can take seconds.
        deadline = time.monotonic() + CAD_WORK_TIMEOUT_SECONDS
        try:
            process = _start_cad_process(request_path)
        except OSError as exc:
            raise CADWorkerCrashed("CAD worker could not be started") from exc
        try:
            while True:
                if status_path.is_file():
                    try:
                        status = json.loads(status_path.read_text(encoding="utf-8"))
                    except (OSError, ValueError):
                        status = None
                    if status is not None:
                        if status.get("status") == "ok" and output_path.is_file():
                            # Leave room in the 64 MiB deployment tmpfs for
                            # the validated SVG and the child's transient CAD
                            # file while allowing ordinary STEP assemblies.
                            if output_path.stat().st_size > MAX_OUTPUT_BYTES:
                                raise CADWorkerFailed("CAD output exceeded the server limit")
                            return output_path.read_bytes()
                        raise CADWorkerFailed(status.get("detail") or "CAD worker failed to build this geometry")

                return_code = process.poll()
                if return_code is not None:
                    raise CADWorkerCrashed(
                        f"CAD worker exited without a result (code {return_code})"
                    )
                if time.monotonic() >= deadline:
                    raise CADWorkerTimeout("CAD export exceeded its time limit")
                await anyio.sleep(0.05)
        except BaseException:
            # Cancellation and timeout both terminate the native process before
            # the TemporaryDirectory context removes its input/output files.
            with anyio.CancelScope(shield=True):
                await anyio.to_thread.run_sync(_terminate_cad_process, process)
            raise
        finally:
            if process.poll() is None:
                with anyio.CancelScope(shield=True):
                    await anyio.to_thread.run_sync(_terminate_cad_process, process)


# A module-level seam keeps API tests deterministic without changing the
# production path or teaching it about test doubles.
_cad_process_runner = _run_isolated_export


async def _watch_request_disconnect(request: Request, cancel_scope: anyio.CancelScope, state: dict):
    """Cancel native work when the client closes its HTTP connection."""
    receive = getattr(request, "_receive", None)
    # Direct unit-test Requests may use Starlette's empty receiver. There is no
    # connection to monitor in that case.
    if receive is None or getattr(receive, "__name__", "") == "empty_receive":
        return
    try:
        while True:
            message = await receive()
            if message.get("type") == "http.disconnect":
                state["disconnected"] = True
                cancel_scope.cancel()
                return
    except BaseException as exc:
        if isinstance(exc, anyio.get_cancelled_exc_class()):
            raise
        logger.debug("Request disconnect watcher stopped: %s", exc)


async def _run_with_disconnect_watch(request: Request, operation):
    """Run an operation while watching the request connection."""
    state = {"disconnected": False}
    try:
        with anyio.CancelScope() as disconnect_scope:
            async with anyio.create_task_group() as task_group:
                task_group.start_soon(_watch_request_disconnect, request, disconnect_scope, state)
                try:
                    result = await operation()
                finally:
                    task_group.cancel_scope.cancel()
        if state["disconnected"]:
            # Work has been cancelled and the child reaped. Complete the ASGI
            # response lifecycle so middleware does not report a false 500.
            raise HTTPException(status_code=499, detail="Client disconnected.")
        return result
    except BaseExceptionGroup as group:
        # A parent exception plus the watcher task is represented as a group by
        # AnyIO. Unwrap the common single-error case so FastAPI can render its
        # normal HTTPException response instead of surfacing an exception group.
        if len(group.exceptions) == 1:
            raise group.exceptions[0]
        raise


async def _export_response(request, load_labels, style, format_name, media_type, filename):
    """Queue one export job. ``load_labels`` validates the input inside the job
    deadline, so that a slow upload cannot hold a queue slot forever."""
    slots = request.app.state.export_slots
    limiter = request.app.state.export_limiter
    try:
        slots.acquire_nowait()
    except anyio.WouldBlock:
        raise HTTPException(
            status_code=503,
            detail="The export queue is full. Please try again shortly.",
            headers={"Retry-After": "5"}
        ) from None
    try:
        async def operation():
            # This deadline covers upload parsing, serialized CAD queue wait,
            # child startup, and native work. It remains below common 90s client
            # request limits while leaving cleanup time for the server.
            with anyio.fail_after(CAD_REQUEST_TIMEOUT_SECONDS):
                labels = await load_labels()
                async with limiter:
                    return await _cad_process_runner(format_name, labels, style)

        try:
            payload = await _run_with_disconnect_watch(request, operation)
        except (CADWorkerTimeout, TimeoutError) as exc:
            raise HTTPException(
                status_code=504,
                detail="The export took too long. Try fewer labels or a simpler design.",
            ) from exc
        except CADWorkerFailed as exc:
            # The worker detail can contain private paths: log it, never send it.
            logger.warning("CAD worker rejected a job: %s", exc)
            which = re.match(r"Label \d+", str(exc))
            raise HTTPException(
                status_code=422,
                detail=f"{which.group() if which else 'This label'} could not be built. Try a simpler design.",
            ) from exc
        except CADWorkerCrashed as exc:
            logger.error("CAD worker crashed: %s", exc)
            raise HTTPException(
                status_code=500,
                detail="CAD export worker failed. Please try again.",
            ) from exc
        return Response(
            content=payload,
            media_type=media_type,
            headers={"Content-Disposition": f'attachment; filename="{filename}"'}
        )
    finally:
        slots.release()


Dimension = Annotated[float, Form(gt=0, le=300, allow_inf_nan=False)]
ColorField = Annotated[str, Form(pattern=HEX_COLOR)]
Style = Literal["flush", "raised"]
LabelShape = Literal["classic", "cullenect"]


async def _single_export(request, svg_file, width, height, style, base_color, content_color, label_shape, format_name, media_type):
    async def load_labels():
        return [{
            "svg": await _read_svg_upload(svg_file), "width": width, "height": height,
            "base_color": base_color, "content_color": content_color,
            "label_shape": label_shape,
        }]

    return await _export_response(
        request, load_labels, style, format_name, media_type, f"multicolor_label.{format_name}"
    )


@app.post("/api/export_step")
async def export_step_endpoint(
    request: Request,
    width: Dimension,
    height: Dimension,
    svg_file: UploadFile = File(...),
    style: Annotated[Style, Form()] = "flush",
    base_color: ColorField = DEFAULT_BASE_COLOR,
    content_color: ColorField = DEFAULT_CONTENT_COLOR,
    label_shape: Annotated[LabelShape, Form()] = "classic",
):
    """Create a multi-body STEP assembly without blocking other requests."""
    return await _single_export(
        request, svg_file, width, height, style, base_color, content_color, label_shape, "step", "application/octet-stream"
    )


@app.post("/api/export_3mf")
async def export_3mf_endpoint(
    request: Request,
    width: Dimension,
    height: Dimension,
    svg_file: UploadFile = File(...),
    style: Annotated[Style, Form()] = "flush",
    base_color: ColorField = DEFAULT_BASE_COLOR,
    content_color: ColorField = DEFAULT_CONTENT_COLOR,
    label_shape: Annotated[LabelShape, Form()] = "classic",
):
    """Create a two-material 3MF label."""
    return await _single_export(
        request, svg_file, width, height, style, base_color, content_color, label_shape, "3mf", "model/3mf"
    )


class BatchLabel(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field("", max_length=1200)
    svg: str = Field(min_length=1, max_length=MAX_SVG_BYTES)
    width: float = Field(gt=0, le=300, allow_inf_nan=False)
    height: float = Field(gt=0, le=300, allow_inf_nan=False)
    base_color: str = Field(DEFAULT_BASE_COLOR, pattern=HEX_COLOR)
    content_color: str = Field(DEFAULT_CONTENT_COLOR, pattern=HEX_COLOR)
    label_shape: LabelShape = "classic"
    # Lower-left corner on the print bed; used by the "plate" output only.
    x: float = Field(5, ge=0, le=1000, allow_inf_nan=False)
    y: float = Field(5, ge=0, le=1000, allow_inf_nan=False)


class BatchRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # plate: one 3MF holding every label; 3mf/step: a ZIP with one file each.
    output: Literal["plate", "3mf", "step"] = "plate"
    style: Style = "flush"
    labels: list[BatchLabel] = Field(min_length=1, max_length=MAX_BATCH_LABELS)


@app.post("/api/export_batch")
async def export_batch_endpoint(request: Request, batch: BatchRequest):
    """Build many labels in one CAD process."""
    async def load_labels():
        return [{**label.model_dump(), "svg": _validate_svg(label.svg)} for label in batch.labels]

    if batch.output == "plate":
        return await _export_response(
            request, load_labels, batch.style, "3mf", "model/3mf", "infinitygrid_plate.3mf"
        )
    return await _export_response(
        request, load_labels, batch.style, f"{batch.output}.zip", "application/zip",
        f"infinitygrid_{batch.output}_labels.zip"
    )


@app.get("/healthz", include_in_schema=False)
def health():
    return {"status": "ok"}

# Serve the Icons directory
class IconFiles(StaticFiles):
    """Serve icons only: the folder also holds notes and editor settings."""

    async def get_response(self, path, scope):
        if not path.lower().endswith(".svg"):
            raise HTTPException(status_code=404, detail="File not found")
        return await super().get_response(path, scope)


app.mount("/icons", IconFiles(directory=str(ICONS_FOLDER)), name="icons")

# Serve the 'assets' directory properly
assets_dir = BASE_DIR / "assets"
if assets_dir.exists():
    app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

@app.get("/favicon.ico", include_in_schema=False)
async def favicon_ico():
    favicon_path = BASE_DIR / "favicon.svg"
    if favicon_path.exists():
        return FileResponse(favicon_path, media_type="image/svg+xml")
    app_icon_path = BASE_DIR / "AppIcon.png"
    if app_icon_path.exists():
        return FileResponse(app_icon_path, media_type="image/png")
    return Response(status_code=204)

@app.get("/favicon.svg", include_in_schema=False)
async def favicon_svg():
    file_path = BASE_DIR / "favicon.svg"
    if file_path.exists() and file_path.is_file():
        return FileResponse(file_path, media_type="image/svg+xml")
    raise HTTPException(status_code=404, detail="File not found")

@app.get("/AppIcon.png", include_in_schema=False)
async def app_icon_png():
    file_path = BASE_DIR / "AppIcon.png"
    if file_path.exists() and file_path.is_file():
        return FileResponse(file_path, media_type="image/png")
    raise HTTPException(status_code=404, detail="File not found")

@app.get("/")
async def serve_index():
    index_path = BASE_DIR / "index.html"
    if index_path.exists():
        return FileResponse(index_path)
    raise HTTPException(status_code=404, detail="Index.html not found")


if __name__ == "__main__":
    icons = get_icon_files()
    print()
    print("InfinityGrid Sticker Designer (FastAPI + Build123d)")
    print("-" * 50)
    print(f"Server running at: http://{HOST}:{PORT}")
    print(f"Icons folder: {ICONS_FOLDER}")
    print(f"Icons found: {len(icons)}")

    if len(icons) == 0:
        print()
        print("WARNING: No SVG files found in Icons_SVG folder.")

    print()
    print("Press Ctrl+C to stop.")
    print()

    uvicorn.run("server:app", host=HOST, port=PORT, reload=False, proxy_headers=False)
