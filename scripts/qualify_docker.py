#!/usr/bin/env python3
"""Build the image and check it the way docker-compose.yml runs it.

Needs only Docker and the Python standard library. It starts the app on an
isolated network, the gate on that and a normal one, and a "visitor" that stands
in for cloudflared, then checks that the public site works, that only the owner
door can delete, and that the app reaches neither the internet nor this computer.

Everything it makes carries a label, and only things with that label are removed.
It opens one connection to openrouter.ai to check the certificate through the
gate. It sends nothing there and needs no key.

    python scripts/qualify_docker.py [--port 13001] [--skip-build] [--keep]
"""

from __future__ import annotations

import argparse
import json
import socket
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
IMAGE = "infinitygrid-sticker-validation:local"
NAME = "infinitygrid-validation"
APP, GATE, VISITOR = f"{NAME}-app", f"{NAME}-gate", f"{NAME}-visitor"
APP_NET, EDGE_NET, VOLUME = f"{NAME}-app-net", f"{NAME}-edge-net", f"{NAME}-data"
LABEL = "com.infinitygrid.sticker.validation=qualify-docker"
# Keep these the same as in docker-compose.yml.
HARDENED = ["--read-only", "--security-opt", "no-new-privileges:true", "--cap-drop", "ALL"]
APP_LIMITS = ["--tmpfs", "/tmp:rw,noexec,nosuid,size=16m", "--pids-limit", "64", "--memory", "256m", "--cpus", "1.0"]
GATE_LIMITS = ["--init", "--no-healthcheck", "--pids-limit", "32", "--memory", "64m", "--cpus", "0.25"]
ISOLATED = ["--internal", "--opt", "com.docker.network.bridge.gateway_mode_ipv4=isolated"]

OUTLINE = "M10 10L90 10L90 90Z"
ICON = {"name": "Probe", "group": "Test", "path": OUTLINE, "license": "CC0-1.0",
        "colors": [{"color": "#ff8800", "path": OUTLINE}]}
CODE = "QUALIFY" * 4 + "ABCD"

# Run inside a container: one HTTP request, described on standard input.
REQUEST = """
import http.client, json, sys
host, port, method, path, headers, body = json.load(sys.stdin)
connection = http.client.HTTPConnection(host, port, timeout=30)
connection.request(method, path, body, headers)
response = connection.getresponse()
print(json.dumps([response.status, dict(response.getheaders()), response.read().decode("latin-1")]))
"""
# Which of these can be reached from here?
REACH = """
import json, socket, sys
reached = []
for host, port in json.load(sys.stdin):
    try:
        socket.create_connection((host, port), 3).close()
        reached.append([host, port])
    except OSError:
        pass
print(json.dumps(reached))
"""
CERTIFICATE = """
import json, socket, ssl
with ssl.create_default_context().wrap_socket(
        socket.create_connection(("gate", 3002), 15), server_hostname="openrouter.ai") as secure:
    print(json.dumps(secure.version()))
"""
# Many of the largest uploads and answers at the same time, from 50 visitors.
LOAD = """
import collections, concurrent.futures, http.client, json
labels = json.dumps({"base_revision": 0, "data": {"icons": [], "tags": [{"texts": ["x" * 370] * 2}] * 1900,
                     "icon_tags": [{"a": [1] * 38}] * 4900}}).encode()
assert 1_900_000 < len(labels) < 2_097_152
def work(number):
    connection = http.client.HTTPConnection("app", 3000, timeout=60)
    headers = {"Content-Type": "application/json", "X-Sync-Code": "ABCDEFGH"[number // 4 % 8] * 32,
               "CF-Connecting-IP": f"203.0.{number % 50}.1"}
    try:
        if number % 4 == 0:
            connection.request("GET", "/assets/js/label.js", headers={"Accept-Encoding": "gzip"})
        elif number % 4 == 1:
            connection.request("PUT", "/api/sync", labels, headers)
        else:
            connection.request("GET", "/api/sync", headers=headers)
        response = connection.getresponse()
        response.read()
        return response.status
    except ConnectionError:
        return "hung up"  # it answers and closes without reading the rest of an upload
    finally:
        connection.close()
with concurrent.futures.ThreadPoolExecutor(60) as pool:
    print(json.dumps(collections.Counter(pool.map(work, range(800)))))
"""
# Uploads and downloads that begin and then do nothing. What does somebody else notice?
STALL = """
import http.client, json, socket
def send(port, method, path, body, headers):
    connection = http.client.HTTPConnection("app", port, timeout=10)
    connection.request(method, path, json.dumps(body), {"Content-Type": "application/json", **headers})
    return connection.getresponse().status
def publish(port, headers, path):
    body = {"name": "Second", "group": "Test", "license": "CC0-1.0", "path": path}
    return send(port, "POST", "/api/community/icons", body, headers)
collection = {"base_revision": 0, "data": {"tags": [{"text": "x" * 1_900_000}], "icons": []}}
code = {"X-Sync-Code": "S" * 32, "CF-Connecting-IP": "192.0.2.8"}
answers = [send(3000, "PUT", "/api/sync", collection, code)]
held = []
for number in range(160):
    request = ["PUT /api/sync HTTP/1.1", "Content-Length: 1900000"] if number % 2 else ["GET /api/sync HTTP/1.1"]
    request += ["Host: x", f"CF-Connecting-IP: 198.51.{number // 4}.1", "X-Sync-Code: " + "S" * 32]
    connection = socket.create_connection(("app", 3000), 10)
    connection.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 4096)
    connection.sendall("\\r\\n".join([*request, "", "{" * (number % 2)]).encode())
    held.append(connection)
answers.append(publish(3000, {"CF-Connecting-IP": "192.0.2.7"}, "M10 10L90 10L90 70Z"))
answers.append(publish(3001, {"Host": "localhost"}, "M10 10L90 10L90 60Z"))
print(json.dumps(answers))
"""

results: list[dict[str, Any]] = []


def check(name: str, passed: bool, detail: Any = None) -> None:
    results.append({"check": name, "passed": bool(passed), **({} if detail is None else {"detail": detail})})
    print(f"{'ok  ' if passed else 'FAIL'} {name}" + ("" if detail is None else f": {detail}"), flush=True)


def docker(*arguments: str, data: str | None = None, must: bool = True) -> str:
    done = subprocess.run(["docker", *arguments], cwd=ROOT, input=data, text=True, capture_output=True)
    if must and done.returncode:
        raise RuntimeError(f"docker {' '.join(arguments[:3])} failed: {done.stderr[-2000:]}")
    return done.stdout


def python_in(container: str, code: str, data: Any = None) -> Any:
    return json.loads(docker("exec", "-i", container, "python", "-c", code, data=json.dumps(data)))


def ask(method: str, path: str, body: Any = None, *, host: str = "app", port: int = 3000,
        headers: dict[str, str] | None = None) -> tuple[int, dict[str, str], Any]:
    """A request from the place of cloudflared."""
    headers = {"Host": "labels.example.org", "CF-Connecting-IP": "203.0.113.5", "Content-Type": "application/json",
               **(headers or {})}
    status, answer_headers, text = python_in(
        VISITOR, REQUEST, [host, port, method, path, headers, None if body is None else json.dumps(body)])
    try:
        return status, answer_headers, json.loads(text)
    except ValueError:
        return status, answer_headers, text


def owner(port: int, method: str, path: str, headers: dict[str, str] | None = None) -> tuple[int, Any]:
    """A request from this computer through the published owner door."""
    done = subprocess.run([sys.executable, "-c", REQUEST], text=True, capture_output=True, check=True, input=json.dumps(
        ["127.0.0.1", port, method, path, {"X-InfinityGrid": "1"} if headers is None else headers, None]))
    status, _, text = json.loads(done.stdout)
    try:
        return status, json.loads(text)
    except ValueError:
        return status, text


def clean_up() -> None:
    for listing, remove in ((("ps", "--all"), ("rm", "--force")), (("volume", "ls"), ("volume", "rm")),
                            (("network", "ls"), ("network", "rm"))):
        for name in docker(*listing, "--quiet", "--filter", f"label={LABEL}").split():
            docker(*remove, name, must=False)


def start_app(*extra: str) -> None:
    docker("run", "--detach", "--name", APP, "--label", LABEL, "--network", APP_NET, "--network-alias", "app",
           *HARDENED, *APP_LIMITS, "--env", "INFINITYGRID_CLIENT_IP_HEADER=CF-Connecting-IP",
           "--env", "INFINITYGRID_AI_RELAY=gate:3002", *extra, IMAGE)


def start_gate(address: str, port: int) -> None:
    docker("create", "--name", GATE, "--label", LABEL, "--network", EDGE_NET, "--network-alias", "gate", *HARDENED,
           *GATE_LIMITS, "--env", f"INFINITYGRID_LAN_ADDRESS={address}", "--publish", f"127.0.0.1:{port}:3001",
           IMAGE, "python", "relay.py")
    docker("network", "connect", "--alias", "gate", APP_NET, GATE)
    docker("start", GATE)


def wait_ready() -> None:
    for _ in range(60):
        try:
            if ask("GET", "/healthz")[0] == 200:
                return
        except RuntimeError:
            pass
        time.sleep(0.5)
    raise RuntimeError(f"the app did not start: {docker('logs', APP, must=False)[-2000:]}")


def check_public_site() -> str:
    for path in ("/", "/assets/js/app.js", "/assets/css/base.css", "/favicon.svg", "/api/icons"):
        status, _, body = ask("GET", path)
        check(f"public {path}", status == 200 and body)
    icons = ask("GET", "/api/icons")[2]["files"]
    check("icons are in the image", len(icons) > 50 and ask("GET", f"/icons/{icons[0]}")[0] == 200, len(icons))
    status, headers, listed = ask("GET", "/api/community")
    check("public port has no owner", listed["owner"] is False and listed["mode"] == "review")
    check("no server header", "server" not in {name.lower() for name in headers})
    status, _, item = ask("POST", "/api/community/icons", ICON)
    check("a visitor publishes", status == 201 and item["status"] == "pending", status)
    url = f"/api/community/icons/{item['id']}"
    spoofed = {"Host": "localhost:3001", "X-InfinityGrid": "1"}
    denied = [ask(method, path, headers=headers)[0] for headers in (None, spoofed) for method, path in (
        ("DELETE", url), ("POST", f"{url}/approve"), ("GET", "/api/community/review"))]
    check("the public port cannot review or delete", denied == [404] * 6, denied)
    denied = [ask("DELETE", url, port=3001, host=host, headers=headers)[0] for host in ("app", "gate") for headers in (
        {"X-InfinityGrid": "1"}, {"Host": "localhost:3001", "X-InfinityGrid": "1"})]
    check("a tunnel that points to the owner door gets nothing", denied == [403] * 4, denied)
    return url


def check_owner_door(port: int, url: str) -> None:
    status, listed = owner(port, "GET", "/api/community")
    check("the owner door opens through the gate", status == 200 and listed["owner"] is True, status)
    guard = {"X-InfinityGrid": "1"}
    statuses = [owner(port, "POST", f"{url}/approve", headers)[0] for headers in (
        {}, {**guard, "X-Forwarded-For": "192.168.1.2"}, {**guard, "Host": "evil.example"}, guard)]
    check("approving needs the owner's own page", statuses == [403, 403, 403, 200], statuses)
    svg = f"/icons/community_{url.rsplit('/', 1)[-1]}.svg"
    check("the approved icon is served with its color", "#ff8800" in ask("GET", svg)[2])
    docker("restart", APP)
    wait_ready()
    check("it survives a restart", ask("GET", svg)[0] == 200)
    check("the owner deletes it", owner(port, "DELETE", url)[0] == 204 and ask("GET", svg)[0] == 404)


def check_sync_and_backup() -> None:
    sync = {"X-Sync-Code": CODE}
    data = {"tags": [{"name": "probe"}], "icons": []}
    saved = ask("PUT", "/api/sync", {"base_revision": 0, "data": data}, headers=sync)[2]
    for command in ("backup", "restore"):
        docker("exec", APP, "python", "community.py", command, "/data/backup.db")
    restored = ask("GET", "/api/sync", headers=sync)[2]
    check("backup and restore", restored["data"] == data and restored["epoch"] != saved["epoch"])


def check_isolation() -> None:
    """A program on this computer listens; only the gate's side may reach it."""
    with socket.create_server(("0.0.0.0", 0)) as listener:
        threading.Thread(target=accept_all, args=(listener,), daemon=True).start()
        port = listener.getsockname()[1]
        networks = json.loads(docker("network", "inspect", APP_NET, EDGE_NET, "bridge"))
        addresses = {config["Gateway"] for network in networks for config in network["IPAM"]["Config"] or []
                     if config.get("Gateway")}
        subnet = next(config["Subnet"] for config in networks[0]["IPAM"]["Config"])
        addresses.add(subnet.split("/")[0].rsplit(".", 1)[0] + ".1")
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
            probe.connect(("192.0.2.1", 9))  # sends nothing; shows this computer's own address
            addresses.add(probe.getsockname()[0])
        here = [[address, port] for address in sorted(addresses)]
        outside = [["1.1.1.1", 443], ["8.8.8.8", 53], ["openrouter.ai", 443], ["example.com", 80]]
        reached = python_in(APP, REACH, here + outside)
        check("the app reaches neither the internet nor this computer", reached == [], len(reached))
        control = len(python_in(VISITOR, REACH, here))
        check("the same test finds this computer from the normal network", control > 0, control)
    check("the app reaches openrouter.ai through the gate, end to end", python_in(APP, CERTIFICATE).startswith("TLS"))


def accept_all(listener: socket.socket) -> None:
    while True:
        try:
            listener.accept()[0].close()
        except OSError:
            return


def check_limits() -> None:
    for name in (APP, GATE):
        details = json.loads(docker("inspect", name))[0]
        host = details["HostConfig"]
        check(f"{name} is locked down", host["ReadonlyRootfs"] and host["CapDrop"] == ["ALL"] and host["Memory"]
              and docker("exec", name, "id", "-u").strip() == "10001")
    writing = docker("exec", APP, "sh", "-c", "touch /app/x || touch /app/server.py || echo refused", must=False)
    check("the app cannot change itself", writing.strip() == "refused")
    statuses = python_in(VISITOR, LOAD)
    expected = {"200", "404", "409", "429", "503", "hung up"}
    check("it answers under load", set(statuses) <= expected and statuses["200"] >= 200, statuses)
    statuses = python_in(VISITOR, STALL)
    check("stalled visitors block neither others nor the owner", statuses == [200, 201, 201], statuses)
    peak = int(docker("exec", APP, "cat", "/sys/fs/cgroup/memory.peak"))
    events = dict(line.split() for line in docker("exec", APP, "cat", "/sys/fs/cgroup/memory.events").splitlines())
    running = json.loads(docker("inspect", APP))[0]["State"]
    check("memory stays within the limit", running["Running"] and events["oom_kill"] == "0",
          f"{peak / 2**20:.0f} MiB peak")
    gate_peak = int(docker("exec", GATE, "cat", "/sys/fs/cgroup/memory.peak"))
    check("the gate is small", gate_peak < 48 * 2**20, f"{gate_peak / 2**20:.0f} MiB peak")


def is_open(port: int) -> bool:
    try:
        return owner(port, "GET", "/healthz")[0] == 200
    except subprocess.CalledProcessError:
        return False


def check_closed_doors(port: int) -> None:
    for address in ("0.0.0.0", "::"):
        docker("rm", "--force", GATE)
        start_gate(address, port)
        time.sleep(1)
        check(f"the gate keeps the owner door closed on {address}", not is_open(port) and
              "stays closed" in docker("logs", GATE) and python_in(APP, CERTIFICATE).startswith("TLS"))
    docker("rm", "--force", APP, GATE)
    # The image alone, as with a plain "docker run", and without a data volume.
    docker("run", "--detach", "--name", APP, "--label", LABEL, "--network", EDGE_NET, "--network-alias", "app",
           "--publish", f"127.0.0.1:{port}:3001", IMAGE)
    wait_ready()
    check("publishing port 3001 alone does not open the owner door", not is_open(port))
    docker("rm", "--force", APP)
    start_app()
    wait_ready()
    listed = ask("GET", "/api/community")[2]
    check("without a data volume sharing is off and the site works",
          (listed["mode"], listed["sync"], ask("GET", "/")[0]) == ("off", False, 200))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--port", type=int, default=13001, help="port on 127.0.0.1 for the owner door")
    parser.add_argument("--skip-build", action="store_true", help="use the image of the last run")
    parser.add_argument("--keep", action="store_true", help="leave the containers running")
    options = parser.parse_args()
    clean_up()
    try:
        if not options.skip_build:
            docker("build", "--tag", IMAGE, ".")
        size = int(docker("image", "inspect", "--format", "{{.Size}}", IMAGE))
        check("image", True, f"{size / 1e6:.0f} MB")
        docker("network", "create", "--label", LABEL, *ISOLATED, APP_NET)
        docker("network", "create", "--label", LABEL, EDGE_NET)
        docker("volume", "create", "--label", LABEL, VOLUME)
        start_app("--volume", f"{VOLUME}:/data", "--env", "INFINITYGRID_OWNER_HOST=0.0.0.0")
        start_gate("127.0.0.1", options.port)
        docker("create", "--name", VISITOR, "--label", LABEL, "--network", EDGE_NET, "--no-healthcheck", "--init",
               IMAGE, "sleep", "infinity")
        docker("network", "connect", APP_NET, VISITOR)
        docker("start", VISITOR)
        wait_ready()
        url = check_public_site()
        check_owner_door(options.port, url)
        check_sync_and_backup()
        check_isolation()
        check_limits()
        check_closed_doors(options.port)
    except (RuntimeError, subprocess.SubprocessError, OSError, KeyError, TypeError, ValueError) as problem:
        check("the run finished", False, f"{type(problem).__name__}: {problem}")
    finally:
        if not options.keep:
            clean_up()
    failed = [result["check"] for result in results if not result["passed"]]
    print(f"\n{len(results) - len(failed)} of {len(results)} checks passed")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
