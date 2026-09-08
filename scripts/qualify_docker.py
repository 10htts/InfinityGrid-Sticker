#!/usr/bin/env python3
"""Build and qualify the InfinityGrid image in an isolated local container.

The script deliberately uses only the Python standard library so it can run
from a checkout before the application dependencies are installed. It owns a
dedicated image tag and container name, and will refuse to remove a pre-existing
container unless that container carries this script's ownership label.

Example:
    python scripts/qualify_docker.py
    python scripts/qualify_docker.py --port 13001 --memory 384m --keep
"""

from __future__ import annotations

import argparse
import base64
import concurrent.futures
import http.client
import io
import json
import os
import re
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
import zipfile
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any


ROOT = Path(__file__).resolve().parents[1]
DEFAULT_IMAGE = "infinitygrid-sticker-validation:local"
DEFAULT_CONTAINER = "infinitygrid-sticker-validation"
OWNERSHIP_LABEL = "com.infinitygrid.sticker.validation"
OWNERSHIP_VALUE = "qualify-docker"
MAX_SVG_BYTES = 2 * 1024 * 1024
MAX_REQUEST_BYTES = MAX_SVG_BYTES + 64 * 1024
CORE_NS = "http://schemas.microsoft.com/3dmanufacturing/core/2015/02"

# A real vector fixture: an icon and two lines of block-letter paths. Keeping
# the glyphs as closed paths exercises the same geometry path as the browser
# export without relying on a native CAD text implementation. There are 14
# visible characters across the two lines.
SVG_LABEL_LINES = ("RACK42", "BINALPHA")
_GLYPHS = {
    "A": ("01110", "10001", "10001", "11111", "10001", "10001", "10001"),
    "B": ("11110", "10001", "10001", "11110", "10001", "10001", "11110"),
    "C": ("01111", "10000", "10000", "10000", "10000", "10000", "01111"),
    "H": ("10001", "10001", "10001", "11111", "10001", "10001", "10001"),
    "I": ("11111", "00100", "00100", "00100", "00100", "00100", "11111"),
    "K": ("10001", "10010", "10100", "11000", "10100", "10010", "10001"),
    "L": ("10000", "10000", "10000", "10000", "10000", "10000", "11111"),
    "N": ("10001", "11001", "11001", "10101", "10011", "10011", "10001"),
    "P": ("11110", "10001", "10001", "11110", "10000", "10000", "10000"),
    "R": ("11110", "10001", "10001", "11110", "10100", "10010", "10001"),
    "2": ("01110", "10001", "00001", "00010", "00100", "01000", "11111"),
    "4": ("00010", "00110", "01010", "10010", "11111", "00010", "00010"),
}


def _block_letter_paths(line: str, origin_x: float, origin_y: float) -> str:
    cell, advance, row_advance = 0.25, 1.55, 0.34
    elements: list[str] = []
    for char_index, char in enumerate(line):
        glyph = _GLYPHS[char]
        x = origin_x + char_index * advance
        subpaths: list[str] = []
        for row, bits in enumerate(glyph):
            for column, bit in enumerate(bits):
                if bit == "1":
                    left = x + column * cell
                    top = origin_y + row * row_advance
                    subpaths.append(f"M{left:g} {top:g}h{cell:g}v{cell:g}h-{cell:g}z")
        elements.append(f'<path d="{"".join(subpaths)}" fill="black" fill-rule="nonzero"/>')
    return "".join(elements)


SVG = (
    '<?xml version="1.0" encoding="UTF-8"?>'
    '<svg xmlns="http://www.w3.org/2000/svg" width="34.5mm" height="10.5mm" viewBox="0 0 34.5 10.5">'
    '<path d="M2 2h3v1h1v3H5v2H2V7H1V4h1z M2.5 3.2h1.3v1.3H2.5z M2.5 5.2h1.3v1.3H2.5z" fill="black" fill-rule="evenodd"/>'
    + _block_letter_paths(SVG_LABEL_LINES[0], 10.5, 1.4)
    + _block_letter_paths(SVG_LABEL_LINES[1], 10.5, 5.5)
    + '</svg>'
).encode("ascii")


class QualificationError(RuntimeError):
    pass


def run_docker(args: list[str], *, check: bool = True) -> subprocess.CompletedProcess[str]:
    """Run Docker without a shell and return text output for evidence/errors."""
    proc = subprocess.run(
        ["docker", *args],
        cwd=ROOT,
        text=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        check=False,
    )
    if check and proc.returncode:
        raise QualificationError(f"docker {' '.join(args)} failed ({proc.returncode}): {proc.stdout[-4000:]}")
    return proc


def parse_size(value: str) -> int:
    """Parse Docker memory sizes for reporting and basic validation."""
    match = re.fullmatch(r"(\d+(?:\.\d+)?)([kmgt]?)i?b?", value.strip().lower())
    if not match:
        raise argparse.ArgumentTypeError("memory must look like 256m, 384MiB, or 1g")
    number, suffix = float(match.group(1)), match.group(2)
    multiplier = {"": 1, "k": 1024, "m": 1024**2, "g": 1024**3, "t": 1024**4}[suffix]
    return int(number * multiplier)


def http_request(base_url: str, path: str, *, timeout: float = 15.0) -> tuple[int, dict[str, str], bytes, float]:
    started = time.monotonic()
    try:
        with urllib.request.urlopen(base_url + path, timeout=timeout) as response:
            body = response.read()
            return response.status, {key.title(): value for key, value in response.headers.items()}, body, time.monotonic() - started
    except urllib.error.HTTPError as exc:
        body = exc.read()
        return exc.code, {key.title(): value for key, value in exc.headers.items()}, body, time.monotonic() - started


def multipart_body(svg: bytes = SVG, *, style: str = "raised", boundary: str | None = None) -> tuple[bytes, str]:
    boundary = boundary or f"----infinitygrid-{uuid.uuid4().hex}"
    chunks = [
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"width\"\r\n\r\n34.5\r\n".encode(),
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"height\"\r\n\r\n10.5\r\n".encode(),
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"style\"\r\n\r\n{style}\r\n".encode(),
        (
            f"--{boundary}\r\nContent-Disposition: form-data; name=\"svg_file\"; filename=\"label.svg\"\r\n"
            "Content-Type: image/svg+xml\r\n\r\n"
        ).encode(),
        svg,
        f"\r\n--{boundary}--\r\n".encode(),
    ]
    return b"".join(chunks), f"multipart/form-data; boundary={boundary}"


def post_export(base_url: str, extension: str, *, svg: bytes = SVG, style: str = "raised", timeout: float = 120.0) -> dict[str, Any]:
    body, content_type = multipart_body(svg, style=style)
    request = urllib.request.Request(
        f"{base_url}/api/export_{extension}",
        data=body,
        method="POST",
        headers={"Content-Type": content_type, "Content-Length": str(len(body))},
    )
    started = time.monotonic()
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            payload = response.read()
            return {
                "status": response.status,
                "headers": {key.title(): value for key, value in response.headers.items()},
                "bytes": payload,
                "elapsed_seconds": round(time.monotonic() - started, 3),
            }
    except urllib.error.HTTPError as exc:
        return {
            "status": exc.code,
            "headers": {key.title(): value for key, value in exc.headers.items()},
            "bytes": exc.read(),
            "elapsed_seconds": round(time.monotonic() - started, 3),
        }


def post_chunked(base_url: str, extension: str = "step", *, svg: bytes = SVG, style: str = "raised") -> dict[str, Any]:
    """Send a multipart request with Transfer-Encoding: chunked."""
    body, content_type = multipart_body(svg, style=style)
    parsed = urllib.parse.urlparse(f"{base_url}/api/export_{extension}")
    connection = http.client.HTTPConnection(parsed.hostname, parsed.port, timeout=120)
    started = time.monotonic()
    try:
        connection.putrequest("POST", parsed.path, skip_host=True)
        connection.putheader("Host", parsed.netloc)
        connection.putheader("Content-Type", content_type)
        connection.putheader("Transfer-Encoding", "chunked")
        connection.endheaders()
        for offset in range(0, len(body), 257):
            chunk = body[offset : offset + 257]
            connection.send(f"{len(chunk):x}\r\n".encode() + chunk + b"\r\n")
        connection.send(b"0\r\n\r\n")
        response = connection.getresponse()
        payload = response.read()
        return {
            "status": response.status,
            "headers": {key: value for key, value in response.getheaders()},
            "bytes": payload,
            "elapsed_seconds": round(time.monotonic() - started, 3),
        }
    finally:
        connection.close()


def inspect_step(payload: bytes) -> dict[str, Any]:
    text = payload.decode("ascii", errors="ignore")
    solids = len(re.findall(r"MANIFOLD_SOLID_BREP", text))
    return {
        "format": "step",
        "bytes": len(payload),
        "iso_10303_header": payload.startswith(b"ISO-10303-21"),
        "manifold_solid_brep_count": solids,
        "geometry_valid": payload.startswith(b"ISO-10303-21") and solids >= 2 and b"END-ISO-10303-21" in payload,
    }


def inspect_3mf(payload: bytes) -> dict[str, Any]:
    evidence: dict[str, Any] = {"format": "3mf", "bytes": len(payload)}
    try:
        with zipfile.ZipFile(io.BytesIO(payload)) as archive:
            names = archive.namelist()
            model_name = next(name for name in names if name.lower().endswith(".model"))
            root = ET.fromstring(archive.read(model_name))
            resources = root.find(f"{{{CORE_NS}}}resources")
            build = root.find(f"{{{CORE_NS}}}build")
            resource_ids = [node.attrib["id"] for node in resources] if resources is not None else []
            objects = resources.findall(f"{{{CORE_NS}}}object") if resources is not None else []
            items = build.findall(f"{{{CORE_NS}}}item") if build is not None else []
            settings = ET.fromstring(archive.read("Metadata/model_settings.config")) if "Metadata/model_settings.config" in names else None
            extruders = [node.attrib.get("value") for node in settings.findall("./object/part/metadata[@key='extruder']")] if settings is not None else []
            material_colors = [node.attrib.get("displaycolor") for node in root.findall(f".//{{{CORE_NS}}}base")]
            evidence.update({
                "entries": len(names),
                "resource_ids_unique": len(resource_ids) == len(set(resource_ids)),
                "mesh_object_count": len(objects),
                "build_item_count": len(items),
                "base_material_group_count": len(root.findall(f".//{{{CORE_NS}}}basematerials")),
                "material_colors": material_colors,
                "extruder_assignments": extruders,
                "geometry_valid": (
                    len(objects) >= 2
                    and len(resource_ids) == len(set(resource_ids))
                    and {"1", "2"}.issubset(set(extruders))
                    and {"#000000", "#FFFFFF"}.issubset(set(material_colors))
                ),
            })
    except (KeyError, ET.ParseError, ValueError, zipfile.BadZipFile) as exc:
        evidence.update({"geometry_valid": False, "parse_error": str(exc)})
    return evidence


def container_state(container: str) -> dict[str, Any]:
    inspect = json.loads(run_docker(["inspect", container]).stdout)[0]
    state = inspect.get("State", {})
    host = inspect.get("HostConfig", {})
    return {
        "status": state.get("Status"),
        "running": state.get("Running"),
        "exit_code": state.get("ExitCode"),
        "oom_killed": state.get("OOMKilled"),
        "memory_limit_bytes": host.get("Memory"),
        "nano_cpus": host.get("NanoCpus"),
        "pids_limit": host.get("PidsLimit"),
        "read_only": host.get("ReadonlyRootfs"),
        "cap_drop": host.get("CapDrop"),
    }


def run_docker_binary(args: list[str], input_data: bytes) -> tuple[int, bytes]:
    """Run docker exec with binary stdin/stdout for native payload inspection."""
    proc = subprocess.run(
        ["docker", *args],
        cwd=ROOT,
        input=input_data,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        check=False,
    )
    return proc.returncode, proc.stdout


def inspect_native_in_container(container: str, extension: str, payload: bytes) -> dict[str, Any]:
    """Ask the image's own build123d stack to parse the returned native bytes."""
    python_code = r'''
import base64, json, pathlib, sys, tempfile
data = base64.b64decode(sys.stdin.buffer.read())
with tempfile.TemporaryDirectory(prefix="qualification-") as directory:
    path = pathlib.Path(directory) / ("payload." + sys.argv[1])
    path.write_bytes(data)
    if sys.argv[1] == "step":
        from build123d import import_step
        assembly = import_step(path)
        solids = assembly.solids()
        print(json.dumps({"parser": "build123d.import_step", "solid_count": len(solids), "positive_volume_count": sum(1 for solid in solids if solid.volume > 0), "valid": len(solids) >= 2 and all(solid.volume > 0 for solid in solids)}))
    else:
        from build123d import Mesher
        mesher = Mesher()
        reader = mesher.model.QueryReader("3mf")
        reader.SetStrictModeActive(True)
        reader.ReadFromFile(str(path))
        meshes = mesher.model.GetMeshObjects()
        print(json.dumps({"parser": "build123d.Mesher.QueryReader", "warning_count": reader.GetWarningCount(), "mesh_object_count": meshes.Count(), "valid": reader.GetWarningCount() == 0 and meshes.Count() >= 2}))
'''
    encoded = base64.b64encode(payload)
    code, output = run_docker_binary(
        ["exec", "-i", container, "python", "-c", python_code, extension], encoded
    )
    result: dict[str, Any] = {"exit_code": code}
    try:
        parsed = json.loads(output.decode("utf-8", errors="replace").strip().splitlines()[-1])
        result.update(parsed)
    except (IndexError, json.JSONDecodeError):
        result["output_tail"] = output.decode("utf-8", errors="replace")[-1000:]
    result["valid"] = bool(result.get("valid")) and code == 0
    return result


def cgroup_memory(container: str) -> dict[str, Any]:
    # cgroup v2 is standard on current Docker Desktop/Linux runners; retain a
    # v1 fallback for older local engines.
    command = (
        "for f in /sys/fs/cgroup/memory.peak /sys/fs/cgroup/memory.current "
        "/sys/fs/cgroup/memory.max_usage_in_bytes /sys/fs/cgroup/memory.usage_in_bytes; do "
        "if [ -r \"$f\" ]; then printf '%s=' \"$f\"; cat \"$f\"; fi; done; "
        "if [ -r /sys/fs/cgroup/memory.events ]; then echo memory.events=; cat /sys/fs/cgroup/memory.events; fi; "
        "if [ -r /sys/fs/cgroup/memory.failcnt ]; then printf 'memory.failcnt='; cat /sys/fs/cgroup/memory.failcnt; fi"
    )
    proc = run_docker(["exec", container, "sh", "-c", command], check=False)
    values: dict[str, Any] = {}
    for line in proc.stdout.splitlines():
        if line == "memory.events=":
            values["memory.events"] = {}
            continue
        if "=" in line:
            key, value = line.split("=", 1)
            try:
                values[Path(key).name] = int(value)
            except ValueError:
                values[Path(key).name] = value
        elif "memory.events" in values and line.strip():
            name, _, value = line.partition(" ")
            try:
                values["memory.events"][name] = int(value)
            except ValueError:
                values["memory.events"][name] = value
    return values


def tmpfs_info(container: str) -> dict[str, Any]:
    proc = run_docker(["exec", container, "sh", "-c", "df -Pk /tmp; printf '\n--mount--\n'; cat /proc/mounts | grep ' /tmp ' || true"], check=False)
    lines = proc.stdout.splitlines()
    evidence: dict[str, Any] = {"raw_tail": proc.stdout[-2000:]}
    for line in lines:
        fields = line.split()
        if len(fields) >= 6 and fields[0] != "Filesystem" and fields[1].isdigit():
            evidence.update({"filesystem": fields[0], "size_kib": int(fields[1]), "used_kib": int(fields[2]), "available_kib": int(fields[3]), "use_percent": fields[4], "mountpoint": fields[5]})
            break
    return evidence


def runtime_gate(state: dict[str, Any], cgroup: dict[str, Any]) -> dict[str, Any]:
    events = cgroup.get("memory.events")
    if isinstance(events, dict):
        oom_values = {name: events.get(name) for name in ("oom", "oom_kill", "oom_group_kill") if name in events}
        oom_clear = bool(oom_values) and all(value == 0 for value in oom_values.values())
        source = "cgroup-v2-memory.events"
    elif "memory.failcnt" in cgroup:
        oom_values = {"memory.failcnt": cgroup["memory.failcnt"]}
        oom_clear = cgroup["memory.failcnt"] == 0
        source = "cgroup-v1-memory.failcnt"
    else:
        oom_values = {}
        oom_clear = False
        source = "unavailable"
    return {
        "container_alive": state.get("running") is True and state.get("status") == "running",
        "container_oom_killed": state.get("oom_killed"),
        "oom_events": oom_values,
        "oom_clear": oom_clear,
        "oom_source": source,
        "passed": state.get("running") is True and state.get("status") == "running" and state.get("oom_killed") is not True and oom_clear,
    }


def ensure_available() -> None:
    if shutil.which("docker") is None:
        raise QualificationError("docker executable was not found")
    run_docker(["version", "--format", "{{.Server.Version}}"])


def existing_container_owned(container: str) -> bool:
    proc = run_docker(["inspect", "--format", "{{index .Config.Labels \"com.infinitygrid.sticker.validation\"}}", container], check=False)
    return proc.returncode == 0 and proc.stdout.strip() == OWNERSHIP_VALUE


def wait_ready(base_url: str, timeout: float = 45.0) -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            status, _, _, _ = http_request(base_url, "/api/icons", timeout=2)
            if status == 200:
                return
        except (urllib.error.URLError, ConnectionError, TimeoutError):
            # docker run returns before Uvicorn has bound its socket.
            pass
        time.sleep(0.5)
    raise QualificationError(f"container at {base_url} did not become ready within {timeout:g} seconds")


def default_rate_probe(opts: argparse.Namespace) -> dict[str, Any]:
    """Run the default 12/minute, burst-8 limiter in a short-lived peer."""
    container = f"{opts.container}-rate-probe"
    port = opts.port + 1
    evidence: dict[str, Any] = {"container": container, "port": port, "expected_rate_per_minute": 12, "expected_burst": 8}
    started = False
    try:
        existing = run_docker(["inspect", container], check=False)
        if existing.returncode == 0:
            if not existing_container_owned(container):
                raise QualificationError(f"container {container!r} already exists without this qualification ownership label")
            run_docker(["rm", "-f", container])
        run_docker([
            "run", "--detach", "--name", container,
            "--label", f"{OWNERSHIP_LABEL}={OWNERSHIP_VALUE}",
            "--publish", f"127.0.0.1:{port}:3000",
            "--read-only", "--tmpfs", f"/tmp:rw,noexec,nosuid,size={opts.tmp_size}",
            "--security-opt", "no-new-privileges:true", "--cap-drop", "ALL",
            "--pids-limit", str(opts.pids_limit), "--memory", opts.memory, "--cpus", str(opts.cpus),
            "--env", "PORT=3000", "--env", "HOST=0.0.0.0",
            "--env", "CAD_WORK_TIMEOUT_SECONDS=75", "--env", "CAD_REQUEST_TIMEOUT_SECONDS=85",
            opts.image,
        ])
        started = True
        base_url = f"http://127.0.0.1:{port}"
        wait_ready(base_url)
        invalid_svg = b"<svg><image href='https://example.invalid/a.png'/></svg>"
        responses = [post_export(base_url, "step", svg=invalid_svg, timeout=15) for _ in range(9)]
        statuses = [response["status"] for response in responses]
        evidence.update({
            "statuses": statuses,
            "retry_after": responses[-1]["headers"].get("Retry-After"),
            "passed": statuses[:8] == [422] * 8 and statuses[8] == 429,
        })
        if not evidence["passed"]:
            raise QualificationError(f"default export rate probe did not observe burst-8 then 429: {statuses}")
    finally:
        if started or existing_container_owned(container):
            run_docker(["rm", "-f", container], check=False)
    return evidence


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image", default=DEFAULT_IMAGE)
    parser.add_argument("--container", default=DEFAULT_CONTAINER)
    parser.add_argument("--port", type=int, default=13000)
    parser.add_argument("--memory", default=os.environ.get("INFINITYGRID_VALIDATION_MEMORY", "768m"))
    parser.add_argument("--tmp-size", default=os.environ.get("INFINITYGRID_VALIDATION_TMP_SIZE", "64m"))
    parser.add_argument("--cpus", default=os.environ.get("INFINITYGRID_VALIDATION_CPUS", "1.0"))
    parser.add_argument("--pids-limit", type=int, default=int(os.environ.get("INFINITYGRID_VALIDATION_PIDS", "128")))
    parser.add_argument("--keep", action="store_true", help="leave the owned container running for inspection")
    parser.add_argument("--skip-build", action="store_true", help="qualify an already built image tag")
    opts = parser.parse_args()
    memory_bytes = parse_size(opts.memory)
    evidence: dict[str, Any] = {
        "image": opts.image,
        "container": opts.container,
        "port": opts.port,
        "limits": {"memory": opts.memory, "memory_bytes": memory_bytes, "tmpfs": opts.tmp_size, "cpus": opts.cpus, "pids": opts.pids_limit},
        "checks": [],
        "exports": {},
    }
    started = time.monotonic()
    container_started = False
    try:
        ensure_available()
        existing = run_docker(["inspect", opts.container], check=False)
        if existing.returncode == 0:
            if not existing_container_owned(opts.container):
                raise QualificationError(f"container {opts.container!r} already exists without this qualification ownership label")
            run_docker(["rm", "-f", opts.container])
        if not opts.skip_build:
            run_docker(["build", "--tag", opts.image, "--file", "Dockerfile", "."])
        run_docker([
            "run", "--detach", "--name", opts.container,
            "--label", f"{OWNERSHIP_LABEL}={OWNERSHIP_VALUE}",
            "--publish", f"127.0.0.1:{opts.port}:3000",
            "--read-only", "--tmpfs", f"/tmp:rw,noexec,nosuid,size={opts.tmp_size}",
            "--security-opt", "no-new-privileges:true", "--cap-drop", "ALL",
            "--pids-limit", str(opts.pids_limit), "--memory", opts.memory, "--cpus", str(opts.cpus),
            "--env", "PORT=3000", "--env", "HOST=0.0.0.0",
            "--env", "CAD_WORK_TIMEOUT_SECONDS=75", "--env", "CAD_REQUEST_TIMEOUT_SECONDS=85",
            # Resource checks can exceed the production burst-8 budget. The
            # separate peer below probes production rate defaults explicitly.
            "--env", "INFINITYGRID_EXPORT_RATE_PER_MINUTE=0",
            opts.image,
        ])
        container_started = True
        base_url = f"http://127.0.0.1:{opts.port}"
        wait_ready(base_url)

        for path in ("/", "/assets/js/app.js", "/assets/css/app.css", "/favicon.svg"):
            status, headers, body, elapsed = http_request(base_url, path)
            passed = status == 200 and bool(body)
            evidence["checks"].append({"name": f"http:{path}", "status": status, "bytes": len(body), "elapsed_seconds": round(elapsed, 3), "content_type": headers.get("Content-Type"), "passed": passed})
            if not passed:
                raise QualificationError(f"HTTP check failed for {path}: {status}")
        status, _, body, elapsed = http_request(base_url, "/api/icons")
        catalog = json.loads(body)
        icon_name = catalog["files"][0]
        icon_status, icon_headers, icon_body, icon_elapsed = http_request(base_url, f"/icons/{icon_name}?v={catalog['version']}")
        icon_passed = icon_status == 200 and bool(icon_body) and "immutable" in icon_headers.get("Cache-Control", "")
        evidence["checks"].append({"name": "http:icons", "status": icon_status, "catalog_count": len(catalog["files"]), "bytes": len(icon_body), "elapsed_seconds": round(icon_elapsed, 3), "passed": icon_passed})
        if status != 200 or not catalog["files"] or not icon_passed:
            raise QualificationError("icon catalog or icon asset check failed")

        for style in ("flush", "raised"):
            for extension in ("step", "3mf"):
                result = post_export(base_url, extension, style=style)
                if result["status"] != 200:
                    raise QualificationError(f"native {style} {extension} export failed: HTTP {result['status']} {result['bytes'][-500:]!r}")
                inspection = inspect_step(result["bytes"]) if extension == "step" else inspect_3mf(result["bytes"])
                inspection["elapsed_seconds"] = result["elapsed_seconds"]
                inspection["container_parser"] = inspect_native_in_container(opts.container, extension, result["bytes"])
                inspection["geometry_valid"] = inspection.get("geometry_valid") and inspection["container_parser"].get("valid", False)
                evidence["exports"][f"{style}_{extension}"] = inspection
                if not inspection.get("geometry_valid"):
                    raise QualificationError(f"native {style} {extension} payload failed geometry inspection: {inspection}")

        # Keep the queue probe fifth so the resource run remains independent of
        # production's default burst-8 limiter.
        with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
            pending_export = pool.submit(post_export, base_url, "3mf", style="flush", timeout=120)
            status, _, _, elapsed = http_request(base_url, "/api/icons", timeout=5)
            responsive = status == 200 and elapsed < 5
            evidence["checks"].append({"name": "queue-http-responsiveness", "status": status, "elapsed_seconds": round(elapsed, 3), "passed": responsive})
            queued_result = pending_export.result()
        if not responsive or queued_result["status"] != 200:
            raise QualificationError("export queue responsiveness gate failed")

        invalid = post_export(base_url, "step", svg=b"<svg><image href='https://example.invalid/a.png'/></svg>")
        oversized = post_export(base_url, "step", svg=b" " * (MAX_SVG_BYTES + 1), timeout=30)
        chunked_oversized = post_chunked(base_url, svg=b"x" * (MAX_REQUEST_BYTES + 4096))
        chunked = post_chunked(base_url)
        evidence["checks"].extend([
            {"name": "invalid-svg", "status": invalid["status"], "passed": invalid["status"] == 422},
            {"name": "oversize-svg", "status": oversized["status"], "passed": oversized["status"] == 413},
            {"name": "chunked-oversize-request", "status": chunked_oversized["status"], "passed": chunked_oversized["status"] == 413},
            {"name": "chunked-export", "status": chunked["status"], "bytes": len(chunked["bytes"]), "passed": chunked["status"] == 200},
        ])
        if invalid["status"] != 422 or oversized["status"] != 413 or chunked_oversized["status"] != 413 or chunked["status"] != 200:
            raise QualificationError("invalid, oversize, or chunked request gate failed")

        evidence["cgroup_memory"] = cgroup_memory(opts.container)
        evidence["tmpfs"] = tmpfs_info(opts.container)
        evidence["container_state"] = container_state(opts.container)
        evidence["runtime_gate"] = runtime_gate(evidence["container_state"], evidence["cgroup_memory"])
        evidence["rate_limiter"] = {
            "resource_qualification": "disabled via INFINITYGRID_EXPORT_RATE_PER_MINUTE=0",
            "default_probe": "separate short-lived container with production defaults",
        }
        evidence["rate_probe"] = default_rate_probe(opts)
        evidence["passed"] = (
            all(check["passed"] for check in evidence["checks"])
            and all(item.get("geometry_valid") for item in evidence["exports"].values())
            and evidence["rate_probe"].get("passed", False)
            and evidence["runtime_gate"].get("passed", False)
        )
    except Exception as exc:
        evidence["passed"] = False
        evidence["error"] = str(exc)
        if container_started:
            evidence["container_state"] = container_state(opts.container)
            evidence["cgroup_memory"] = cgroup_memory(opts.container)
            evidence["tmpfs"] = tmpfs_info(opts.container)
            evidence["runtime_gate"] = runtime_gate(evidence["container_state"], evidence["cgroup_memory"])
    finally:
        if not opts.keep and (container_started or existing_container_owned(opts.container)):
            run_docker(["rm", "-f", opts.container], check=False)
        evidence["elapsed_seconds"] = round(time.monotonic() - started, 3)
    print(json.dumps(evidence, indent=2, sort_keys=True))
    return 0 if evidence.get("passed") else 1


if __name__ == "__main__":
    raise SystemExit(main())
